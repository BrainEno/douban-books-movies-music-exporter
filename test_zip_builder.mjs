// ============================================================
// src/zip-builder.mjs 测试（共享 ZIP/OPC 层）
//
// 这一层是 XLSX、DOCX、Markdown 打包共同的底座，字节级错误会同时毁掉三种产物，
// 所以单独成套件，断言集中在"包结构"而不是内容语义。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { crc32, createZip, parseZip, zipEntryText, utf8Bytes, utf8ToString, cleanXmlControlChars, escapeXmlText, escapeXmlUrl, bytesToDataUrl, base64FromBytes, dataUrlToBytes, encodeDosDateTime, decodeDosDateTime, validateDosDateTime, validateEntryName, DOS_YEAR_MIN, DOS_YEAR_MAX, DEFAULT_ZIP_MTIME_ISO, ZIP_LIMITS } from './src/zip-builder.mjs';
import { buildXlsx } from './src/xlsx-builder.mjs';

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

// ============================================================
// Z.1 CRC32
// ============================================================

console.log('\n--- Z.1 CRC32 ---');

await test('Z.1.1 CRC32 标准已知值（"123456789" → 0xCBF43926）', () => {
  assert.equal(crc32(utf8Bytes('123456789')), 0xcbf43926);
});

await test('Z.1.2 空输入 CRC 为 0，且返回无符号 32 位', () => {
  assert.equal(crc32(new Uint8Array(0)), 0);
  const v = crc32(utf8Bytes('任何非空内容'));
  assert.ok(v >= 0 && v <= 0xffffffff);
});

await test('Z.1.3 单字节差异必须改变 CRC（否则校验形同虚设）', () => {
  assert.notEqual(crc32(utf8Bytes('a')), crc32(utf8Bytes('b')));
  assert.notEqual(crc32(utf8Bytes('abc')), crc32(utf8Bytes('abd')));
});

// ============================================================
// Z.2 写入 / 解析往返
// ============================================================

console.log('\n--- Z.2 写入与解析往返 ---');

await test('Z.2.1 写入后能解析回来：名字、内容、数量逐一对得上', () => {
  const files = [
    { name: 'a.txt', data: '第一份' },
    { name: 'dir/b.xml', data: '<?xml version="1.0"?><root/>' },
  ];
  const parsed = parseZip(createZip(files));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 2);
  assert.equal(zipEntryText(parsed, 'a.txt'), '第一份');
  assert.equal(zipEntryText(parsed, 'dir/b.xml').includes('<root/>'), true);
});

await test('Z.2.2 以 PK\\x03\\x04 开头、以 PK\\x05\\x06 结尾（EOCD）', () => {
  const bytes = createZip([{ name: 'x', data: 'y' }]);
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const eocdAt = bytes.length - 22;
  assert.deepEqual([...bytes.slice(eocdAt, eocdAt + 4)], [0x50, 0x4b, 0x05, 0x06]);
});

await test('Z.2.3 中文与 emoji 文件名带 UTF-8 标志位（bit 11）', () => {
  const bytes = createZip([{ name: '日记-2001-😀.md', data: '正文' }]);
  const parsed = parseZip(bytes);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].name, '日记-2001-😀.md');
  // eslint-disable-next-line no-bitwise
  assert.ok(parsed.entries[0].flags & 0x0800, '未设置 UTF-8 标志位，解压端会按 CP437 解出乱码名');
});

await test('Z.2.4 入口顺序即包内顺序，偏移量单调递增', () => {
  const parsed = parseZip(createZip([
    { name: '1', data: 'aaa' },
    { name: '2', data: 'bb' },
    { name: '3', data: 'c' },
  ]));
  assert.deepEqual(parsed.entries.map((e) => e.name), ['1', '2', '3']);
  const offsets = parsed.entries.map((e) => e.localOffset);
  assert.ok(offsets.every((o, i) => i === 0 || o > offsets[i - 1]), JSON.stringify(offsets));
});

await test('Z.2.5 同名入口直接抛错（静默覆盖会表现为"文件少了一半"）', () => {
  assert.throws(
    () => createZip([{ name: 'same.md', data: 'a' }, { name: 'same.md', data: 'b' }]),
    /重复/,
  );
});

await test('Z.2.6 空文件与空文件名边界：空内容合法，空名字非法', () => {
  const parsed = parseZip(createZip([{ name: 'empty.txt', data: '' }]));
  assert.equal(zipEntryText(parsed, 'empty.txt'), '');
  assert.throws(() => createZip([{ name: '', data: 'x' }]), /缺少文件名/);
});

await test('Z.2.7 传非数组直接 TypeError（而不是产出一个坏包）', () => {
  assert.throws(() => createZip(null), TypeError);
  assert.throws(() => createZip('a.zip'), TypeError);
});

// ============================================================
// Z.3 解析器的负向识别能力
// ============================================================

console.log('\n--- Z.3 解析负向 ---');

await test('Z.3.1 字节被截断 → 报"找不到 EOCD"而不是抛异常', () => {
  const bytes = createZip([{ name: 'a', data: 'hello world hello world' }]);
  const parsed = parseZip(bytes.slice(0, bytes.length - 30));
  assert.ok(parsed.errors.length > 0, '截断包必须报错');
});

await test('Z.3.2 篡改数据字节 → CRC32 校验必须失败', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'original' }]);
  const at = bytes.indexOf(utf8Bytes('original')[0], 30); // 找到数据区起点
  bytes[at + 2] = bytes[at + 2] ^ 0xff;
  const parsed = parseZip(bytes);
  assert.ok(parsed.errors.some((e) => /CRC32/.test(e)), JSON.stringify(parsed.errors));
});

await test('Z.3.3 非 Uint8Array 输入返回错误列表而不是崩溃', () => {
  const parsed = parseZip('not bytes');
  assert.deepEqual(parsed.entries, []);
  assert.ok(parsed.errors.length === 1);
});

await test('Z.3.4 空包（0 个入口）能正常写出与解析', () => {
  const parsed = parseZip(createZip([]));
  assert.equal(parsed.entries.length, 0);
  assert.deepEqual(parsed.errors, []);
});

// ============================================================
// Z.4 文本工具
// ============================================================

console.log('\n--- Z.4 XML 与文本工具 ---');

await test('Z.4.1 cleanXmlControlChars 去掉非法控制字符但保留 \\t \\n \\r', () => {
  assert.equal(cleanXmlControlChars('a\x00b\x08c\x0bd\x1fe'), 'abcde');
  assert.equal(cleanXmlControlChars('a\tb\nc\rd'), 'a\tb\nc\rd');
  assert.equal(cleanXmlControlChars(null), '');
  assert.equal(cleanXmlControlChars(undefined), '');
});

await test('Z.4.2 escapeXmlText 转义五个保留字符且 & 优先', () => {
  assert.equal(escapeXmlText('a<b>&"c\'d'), 'a&lt;b&gt;&amp;&quot;c&apos;d');
  assert.equal(escapeXmlText('&amp;'), '&amp;amp;', '已转义内容不能被二次解释');
});

await test('Z.4.3 escapeXmlUrl 处理查询串里的 & 与引号', () => {
  assert.equal(escapeXmlUrl('https://x.com/?a=1&b=2'), 'https://x.com/?a=1&amp;b=2');
  assert.equal(escapeXmlUrl('https://x.com/?q="a"'), 'https://x.com/?q=&quot;a&quot;');
  assert.equal(escapeXmlUrl(null), '');
});

await test('Z.4.4 utf8 往返一致（含多字节与代理对）', () => {
  for (const src of ['纯中文', 'English', '日本語テキスト', 'emoji 😀 混排', 'symbol ©®']) {
    assert.equal(utf8ToString(utf8Bytes(src)), src);
  }
});

await test('Z.4.5 base64 / data URL 与字节可往返', () => {
  const bytes = utf8Bytes('要转成 base64 的内容 😀');
  const url = bytesToDataUrl(bytes, 'application/zip');
  assert.ok(url.startsWith('data:application/zip;base64,'));
  assert.deepEqual([...dataUrlToBytes(url)], [...bytes]);
  assert.equal(base64FromBytes(bytes), Buffer.from(bytes).toString('base64'));
});

await test('Z.4.6 dataUrlToBytes 接受 Uint8Array 原样返回（幂等归一化）', () => {
  const bytes = utf8Bytes('x');
  assert.equal(dataUrlToBytes(bytes), bytes);
  assert.throws(() => dataUrlToBytes('不是 data url'), /data URL/);
});

// ============================================================
// Z.5 与既有产物互操作
// ============================================================

console.log('\n--- Z.5 互操作 ---');

await test('Z.5.1 buildXlsx 的产物能被本模块解析（同一套 ZIP 实现，不是两份）', () => {
  const rows = [{ A: '甲', B: 1 }, { A: '乙', B: 2 }];
  const headers = [{ key: 'A', label: 'A' }, { key: 'B', label: 'B' }];
  const parsed = parseZip(buildXlsx(rows, headers));
  assert.deepEqual(parsed.errors, []);
  const names = parsed.entries.map((e) => e.name);
  for (const need of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']) {
    assert.ok(names.includes(need), `缺部件 ${need}`);
  }
});

await test('Z.5.2 用外部工具同款方式校验：SheetJS 仍能读我们写的包', async () => {
  const XLSX = await import('xlsx');
  const rows = [{ 列: '含 & 与 <尖括号> 的值' }];
  const bytes = buildXlsx(rows, [{ key: '列', label: '列' }]);
  const wb = XLSX.default.read(bytes, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const back = XLSX.default.utils.sheet_to_json(sheet);
  assert.equal(back[0]['列'], '含 & 与 <尖括号> 的值');
});

await test('Z.5.3 大文件（>64KB）不被当成流式压缩：STORED 大小字段必须准确', () => {
  const big = 'x'.repeat(200000);
  const parsed = parseZip(createZip([{ name: 'big.txt', data: big }]));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries[0].compressedSize, big.length);
  assert.equal(zipEntryText(parsed, 'big.txt').length, big.length);
});

await test('Z.5.4 200 个入口的包（100 篇日记场景）仍能一次写出并解回', () => {
  const files = Array.from({ length: 200 }, (_, i) => ({ name: `d/日记-${i}.md`, data: `第 ${i} 篇正文` }));
  const parsed = parseZip(createZip(files));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 200);
  assert.equal(zipEntryText(parsed, 'd/日记-199.md'), '第 199 篇正文');
});

await test('Z.5.5 真实夹具文本（含 BOM 与 CRLF）原样保留，不被"顺手规范化"', () => {
  const raw = fs.readFileSync(path.join('tests', 'fixtures', 'e2e', 'note-detail-2001.html'), 'utf-8');
  const parsed = parseZip(createZip([{ name: 'raw.html', data: raw }]));
  assert.equal(zipEntryText(parsed, 'raw.html'), raw);
});


function writeU16Into(bytes, off, value) { bytes[off] = value & 0xFF; bytes[off + 1] = (value >>> 8) & 0xFF; }
function writeU32Into(bytes, off, value) {
  bytes[off] = value & 0xFF;
  bytes[off + 1] = (value >>> 8) & 0xFF;
  bytes[off + 2] = (value >>> 16) & 0xFF;
  bytes[off + 3] = (value >>> 24) & 0xFF;
}

// ============================================================
// G. DOS 时间字段（上一轮写死 0x21C1 → 解码是"1996 年第 14 月"，非法）
//    这里刻意**直接读字节**，不信 parseZip，避免"用自研解析器验自研写入器"。
// ============================================================
console.log('\n--- G. DOS 时间字段 ---');

function readU16LE(bytes, off) { return bytes[off] | (bytes[off + 1] << 8); }
function readU32LE(bytes, off) { return (bytes[off] | (bytes[off + 1] << 8) | (bytes[off + 2] << 16) | (bytes[off + 3] << 24)) >>> 0; }

/** 从原始字节里取出本地头与中央目录的 (dosTime, dosDate) */
function rawDosFields(bytes) {
  // 本地文件头：sig(4) ver(2) flag(2) method(2) time(2) date(2) ...
  assert.equal(readU32LE(bytes, 0), 0x04034b50, '首个 4 字节应是本地文件头签名');
  const local = { time: readU16LE(bytes, 10), date: readU16LE(bytes, 12), method: readU16LE(bytes, 8) };
  // 中央目录：从尾部 EOCD 拿 offset
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (readU32LE(bytes, i) === 0x06054b50) { eocd = i; break; }
  }
  assert.ok(eocd >= 0, '应能找到 EOCD');
  const cdOffset = readU32LE(bytes, eocd + 16);
  assert.equal(readU32LE(bytes, cdOffset), 0x02014b50, '中央目录首条签名应为 0x02014b50');
  const central = { time: readU16LE(bytes, cdOffset + 12), date: readU16LE(bytes, cdOffset + 14), method: readU16LE(bytes, cdOffset + 10) };
  return { local, central };
}

await test('G.1 写入的 DOS 日期解码后是合法年月日（不再是 0x21C1 的第 14 月）', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'hello' }]);
  const { local, central } = rawDosFields(bytes);
  for (const [label, f] of [['local', local], ['central', central]]) {
    const err = validateDosDateTime(f.date, f.time);
    const dt = decodeDosDateTime(f.date, f.time);
    assert.equal(err, null, `${label} DOS 时间非法：${err} → ${JSON.stringify(dt)}（原始 date=0x${f.date.toString(16)}）`);
    assert.ok(dt.month >= 1 && dt.month <= 12, `${label} 月份必须落在 1-12，实际 ${dt.month}`);
    assert.ok(dt.day >= 1 && dt.day <= 31, `${label} 日必须落在 1-31，实际 ${dt.day}`);
  }
  assert.notEqual(local.date, 0x21c1, '0x21C1 是上一轮的非法固定值，必须不再出现');
});

await test('G.2 本地头与中央目录的时间字段完全一致（否则不同解压器给出的 mtime 会不一样）', () => {
  const mtime = Date.parse('2026-03-07T14:22:06.000Z');
  const bytes = createZip([
    { name: 'one.txt', data: '1' },
    { name: 'dir/two.txt', data: '2' },
  ], { mtime });
  const parsed = parseZip(bytes);
  assert.deepEqual(parsed.errors, []);
  const { local, central } = rawDosFields(bytes);
  assert.deepEqual({ time: local.time, date: local.date }, { time: central.time, date: central.date });
  for (const e of parsed.entries) {
    assert.equal(e.dosTime, local.time, `${e.name} 本地头时间与中央目录不一致`);
    assert.equal(e.dosDate, local.date, `${e.name} 日期不一致`);
    assert.equal(e.dateError, null, `${e.name} DOS 时间应合法：${e.dateError}`);
  }
});

await test('G.3 指定 mtime 能被原样往返（秒精度 2 秒，是 ZIP 规范的限制，不是我们的 bug）', () => {
  const iso = '2026-12-13T08:30:24.000Z';
  const { dosTime, dosDate } = encodeDosDateTime(iso);
  const dt = decodeDosDateTime(dosDate, dosTime);
  assert.deepEqual(
    [dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second],
    [2026, 12, 13, 8, 30, 24],
    JSON.stringify(dt)
  );
  // mtime 传 ISO 字符串 / Date / 毫秒 三种形态都必须等价（调用方各有习惯，不能只支持一种）
  const asString = encodeDosDateTime(iso);
  const asDate = encodeDosDateTime(new Date(iso));
  const asMillis = encodeDosDateTime(Date.parse(iso));
  assert.deepEqual([asDate.dosDate, asDate.dosTime], [asString.dosDate, asString.dosTime]);
  assert.deepEqual([asMillis.dosDate, asMillis.dosTime], [asString.dosDate, asString.dosTime]);
  assert.equal(asString.clamped, false, '正常时间不应被标记为 clamp');
  // 无法识别的输入必须回落到默认合法值，而不是写出 NaN（NaN 打包会静默变成 0 → 1980-00-00）
  const garbage = encodeDosDateTime('不是日期');
  assert.equal(garbage.clamped, true);
  assert.equal(validateDosDateTime(garbage.dosDate, garbage.dosTime), null);
  const def = decodeDosDateTime(garbage.dosDate, garbage.dosTime);
  assert.deepEqual([def.year, def.month, def.day], [2020, 1, 1], `应回落到 ${DEFAULT_ZIP_MTIME_ISO}，实际 ${JSON.stringify(def)}`);

  const bytes = createZip([{ name: 'x', data: '' }], { mtime: iso });
  const { local, central } = rawDosFields(bytes);
  assert.equal(validateDosDateTime(central.date, central.time), null);
  assert.deepEqual(decodeDosDateTime(central.date, central.time).hour, 8);
  assert.deepEqual(local.date, central.date);
});

await test('G.4 越界年份被 clamp 到 DOS 可表示范围，而不是写出非法值', () => {
  for (const [year] of [[1979], [1969], [2200], [2108]]) {
    const { dosDate } = encodeDosDateTime(Date.UTC(year, 5, 15, 1, 2, 3));
    const dt = decodeDosDateTime(dosDate, 0);
    assert.ok(dt.year >= DOS_YEAR_MIN && dt.year <= DOS_YEAR_MAX, `${year} 应被夹到 ${DOS_YEAR_MIN}-${DOS_YEAR_MAX}，实际 ${dt.year}`);
    assert.equal(validateDosDateTime(dosDate, 0), null, `${year} clamp 后仍须合法`);
  }
});

await test('G.5 解码器与校验器能各抓一种非法组合（防止"两个自研函数一起错"）', () => {
  // 手工造：月=14（正是上一轮 0x21C1 的形态）
  const badMonth = ((1996 - DOS_YEAR_MIN) << 9) | (14 << 5) | 1;
  assert.equal(badMonth, 0x21c1, '夹具应还原出上一轮那个值');
  assert.match(String(validateDosDateTime(badMonth, 0)), /月份非法: 14/);
  // 手工造：日=0（"1980-01-00"，写这条注释的原始动机）
  assert.match(String(validateDosDateTime(((1980 - DOS_YEAR_MIN) << 9) | (1 << 5) | 0, 0)), /日期非法: 0/);
  // 手工造：2 月 31 日
  assert.match(String(validateDosDateTime(((2023 - DOS_YEAR_MIN) << 9) | (2 << 5) | 31, 0)), /2023-2 没有 31 日/);
  // 闰年 2 月 29 日必须合法（否则就是在错误地拒绝真实输入）
  assert.equal(validateDosDateTime(((2024 - DOS_YEAR_MIN) << 9) | (2 << 5) | 29, 0), null);
  assert.match(String(validateDosDateTime(((2023 - DOS_YEAR_MIN) << 9) | (2 << 5) | 29, 0)), /2023-2 没有 29 日/);
  // 小时 24（5 bit 允许，真实时钟不允许）
  assert.match(String(validateDosDateTime(((2024 - DOS_YEAR_MIN) << 9) | (1 << 5) | 1, 24 << 11)), /小时非法: 24/);
});

// ============================================================
// H. 传统 ZIP 上限与损坏输入（本模块不写 ZIP64/DEFLATE：必须明确拒绝，不能静默溢出）
// ============================================================
console.log('\n--- H. 边界与损坏输入 ---');

await test('H.1 非法入口名逐个给出可理解的原因（绝对路径/上跳/反斜杠/盘符/控制字符/空段/目录）', () => {
  const cases = [
    ['/etc/passwd', '绝对路径'],
    ['../evil.txt', '..'],
    ['a/../../b.txt', '..'],
    ['a\\b.txt', '反斜杠'],
    ['C:/x.txt', '盘符'],
    ['a\u0000b.txt', '控制字符'],
    ['a//b.txt', '空路径段'],
    ['dir/', '目录入口'],
    ['', '空'],
  ];
  for (const [name, keyword] of cases) {
    const err = validateEntryName(name);
    assert.ok(err, `应拒绝 ${JSON.stringify(name)}`);
    assert.ok(
      String(name).includes(keyword) || String(err).includes(keyword) || keyword === '空' || keyword === '..',
      `拒绝原因应能对上 ${JSON.stringify(name)}：${err}`
    );
    assert.throws(() => createZip([{ name, data: 'x' }]), new RegExp('ZIP 入口'), `createZip 应拒绝 ${JSON.stringify(name)}`);
  }
  // 合法名不能被误杀（中文与空格在日记标题里很常见）
  for (const ok of ['日记/2024-01-01 春天.md', 'README.txt', '_rels/.rels', '[Content_Types].xml', 'a b/你好.txt']) {
    assert.equal(validateEntryName(ok), null, `${ok} 应合法`);
  }
});

await test('H.2 入口名超过 65535 字节被拒绝（16 位长度字段装不下，静默写入会得到错位包）', () => {
  const long = 'x'.repeat(ZIP_LIMITS.maxNameBytes + 1);
  assert.match(String(validateEntryName(long)), /入口名过长/);
  assert.throws(() => createZip([{ name: `${long}.txt`, data: 'a' }]), /入口名过长|ZIP 入口非法/);
  // 中文字符按 UTF-8 是 3 字节：长度必须按字节算，不能按字符数算
  const cjk = '长'.repeat(Math.ceil(ZIP_LIMITS.maxNameBytes / 3) + 1);
  assert.ok(utf8Bytes(cjk).length > ZIP_LIMITS.maxNameBytes, '夹具本身要超过上限才有意义');
  assert.match(String(validateEntryName(cjk)), /入口名过长/);
});

await test('H.3 入口数超过 65535 明确报错，而不是写一个"看起来成功"的包', () => {
  const many = Array.from({ length: ZIP_LIMITS.maxEntries + 1 }, (_, i) => ({ name: `f${i}.txt`, data: '' }));
  assert.throws(() => createZip(many), /入口数超过传统 ZIP 上限/);
  // 刚好卡在上限内必须能写出（否则就是过度拒绝）
  const fits = Array.from({ length: ZIP_LIMITS.maxEntries }, (_, i) => ({ name: `f${i}.txt`, data: '' }));
  const bytes = createZip(fits);
  const parsed = parseZip(bytes);
  assert.equal(parsed.entries.length, ZIP_LIMITS.maxEntries);
  assert.deepEqual(parsed.errors, []);
});

await test('H.4 data 为 null/undefined 视作空内容，而不是字符串 "null"', () => {
  const parsed = parseZip(createZip([
    { name: 'a', data: null },
    { name: 'b', data: undefined },
    { name: 'c', data: 'null' },
  ]));
  assert.deepEqual(parsed.errors, []);
  assert.equal(zipEntryText(parsed, 'a'), '');
  assert.equal(zipEntryText(parsed, 'b'), '');
  assert.equal(zipEntryText(parsed, 'c'), 'null', '真字符串 null 不能被吞掉');
});

function findEOCD(bytes) {
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (readU32LE(bytes, i) === 0x06054b50) return i;
  }
  return -1;
}

await test('H.5 伪造 EOCD 里的越界偏移量：报告越界，不抛异常也不读出脏数据', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'hello' }]);
  const eocd = findEOCD(bytes);
  // 把中央目录偏移改成"文件末尾之后"
  const tampered = Uint8Array.from(bytes);
  const o = eocd + 16;
  tampered[o] = 0xff; tampered[o + 1] = 0xff; tampered[o + 2] = 0xff; tampered[o + 3] = 0xff;
  const parsed = parseZip(tampered);
  assert.ok(parsed.errors.some((e) => /中央目录范围越界/.test(e)), JSON.stringify(parsed.errors));
  assert.equal(parsed.entries.length, 0, '越界时不应产出任何入口');
});

await test('H.6 截断包（数据区中间砍掉）不会触发未处理异常', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'x'.repeat(500) }, { name: 'b.txt', data: 'y' }]);
  for (const keep of [10, 30, 45, 60, 100, Math.floor(bytes.length / 2), bytes.length - 1]) {
    const parsed = parseZip(bytes.slice(0, keep));
    assert.ok(Array.isArray(parsed.errors), `切片 ${keep} 应返回错误列表`);
    assert.ok(parsed.errors.length > 0, `切片 ${keep} 应至少报一个错（静默成功就是假绿）`);
  }
  assert.deepEqual(parseZip(bytes.slice(0, 4)).errors, ['找不到 EOCD（结束中央目录记录）']);
});

await test('H.7 篡改 CRC 必须被发现（重下/自检依赖这一点）', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'hello world' }]);
  const idx = bytes.indexOf(0x68); // 'h'
  const tampered = Uint8Array.from(bytes);
  tampered[idx] = 0x69; // h → i
  const parsed = parseZip(tampered);
  assert.ok(
    parsed.errors.some((e) => /CRC32 校验失败/.test(e)),
    JSON.stringify(parsed.errors)
  );
});

await test('H.8 不支持的压缩方法必须明确报告（本模块只写/读 STORED）', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'hello' }]);
  const eocd = findEOCD(bytes);
  const cdOffset = readU32LE(bytes, eocd + 16);
  const tampered = Uint8Array.from(bytes);
  // 中央目录 method 字段（offset 10）与本地头 method（offset 8）都改成 DEFLATE
  tampered[cdOffset + 10] = 8;
  tampered[8] = 8;
  const parsed = parseZip(tampered);
  assert.ok(parsed.errors.some((e) => /不支持的压缩方法 8（DEFLATE）/.test(e)), JSON.stringify(parsed.errors));
});

await test('H.9 真 ZIP64 包被识别并拒绝（有 ZIP64 定位器才算；只有哨兵值不算）', async () => {
  const { buildXlsx } = await import('./src/xlsx-builder.mjs');
  const bytes = createZip([{ name: 'a.txt', data: 'hello' }]);
  const eocd = findEOCD(bytes);

  // (1) 只有哨兵值、没有 ZIP64 定位器 = 合法的 65535 入口包，不能误判
  const sentinelOnly = Uint8Array.from(bytes);
  writeU16Into(sentinelOnly, eocd + 10, 0xffff);
  const asLegacy = parseZip(sentinelOnly);
  assert.equal(asLegacy.zip64, false, '没有 ZIP64 定位器时不应判定为 ZIP64');

  // (2) 真 ZIP64：EOCD 前 20 字节放"ZIP64 端到端记录定位器"（签名 0x07064b50）
  const withLocator = Uint8Array.from(bytes);
  const loc = eocd - 20;
  assert.ok(loc >= 0, '夹具需要留出定位器空间');
  writeU32Into(withLocator, loc, 0x07064b50);
  const flagged = parseZip(withLocator);
  assert.equal(flagged.zip64, true);
  assert.ok(flagged.errors.some((e) => /ZIP64/.test(e)), JSON.stringify(flagged.errors));
  assert.equal(flagged.entries.length, 0, '拒绝解析时不应产出半吊子条目');

  // (3) 我们自己写的包永远不该带 ZIP64 定位器（否则说明上限判断形同虚设）
  const real = parseZip(buildXlsx([{ a: 1 }], [{ key: 'a', label: 'A' }]));
  assert.equal(real.zip64, false);
});

await test('H.10 中央目录实际长度与 EOCD 声明不符时要报告', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'hello' }, { name: 'b.txt', data: 'world' }]);
  const eocd = findEOCD(bytes);
  const tampered = Uint8Array.from(bytes);
  writeU32Into(tampered, eocd + 12, readU32LE(bytes, eocd + 12) - 10); // 少报 10 字节
  const parsed = parseZip(tampered);
  assert.ok(parsed.errors.some((e) => /中央目录实际长度.*不符|中央目录条目总长度超出/.test(e)), JSON.stringify(parsed.errors));
});

await test('H.11 三类真实产物（XLSX / DOCX / Markdown 包）在收紧后的解析器下仍无错', async () => {
  const { buildXlsx } = await import('./src/xlsx-builder.mjs');
  // buildXlsx(rows, headers)：第二参数必须是表头数组（写成 options 会直接 TypeError）
  const xlsx = buildXlsx([{ '标题': '三体', '作者': '刘慈欣' }], [
    { key: '标题', label: '标题' },
    { key: '作者', label: '作者' },
  ]);
  assert.deepEqual(parseZip(xlsx).errors, [], 'XLSX 包应无错');
  const { buildNotesDocx } = await import('./src/docx-builder.mjs');
  const docx = buildNotesDocx([{ media: 'note', mediaType: 'note', subjectId: '1', title: '标题', bodyMarkdown: '正文' }], { kind: 'note', meta: {} });
  assert.deepEqual(parseZip(docx.content).errors, [], 'DOCX 包应无错');
  const bundle = createZip([
    { name: 'README.txt', data: '解压说明' },
    { name: '日记/春天.md', data: '# 春天\n\n正文' },
  ]);
  assert.deepEqual(parseZip(bundle).errors, [], 'Markdown 包应无错');
});

await test('H.12 Issue #38 回归：日语假名/汉字/符号混排文件名写入 UTF-8 标志位(0x0800)且逐字符往返无乱码', () => {
  const names = [
    'Douban/音/Darkness - Darkness 浅川マキ作品集.md',
    'Douban/音/INU - メシ喰うな.md',
    'Douban/音/Ginparis Session = 銀巴里セッション.md',
    'Douban/音/(((.md',
  ];
  const entries = names.map((name) => ({ name, data: `# ${name}\n\n日本語と中文の混排テスト` }));
  const zip = createZip(entries);
  const parsed = parseZip(zip);
  assert.deepEqual(parsed.errors, [], '含日文假名与符号的 ZIP 应无结构错误');
  assert.equal(parsed.entries.length, names.length);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (let i = 0; i < names.length; i++) {
    const entry = parsed.entries[i];
    assert.equal(entry.name, names[i], `文件名应逐字符一致: ${entry.name}`);
    const localFlags = view.getUint16(entry.localOffset + 6, true);
    assert.ok((localFlags & 0x0800) !== 0, `${entry.name} 必须设置 UTF-8 文件名标志位 0x0800`);
    const decoded = new TextDecoder('utf-8').decode(entry.data);
    assert.ok(decoded.includes(names[i]), '文件内容应逐字符无乱码');
    assert.ok(!decoded.includes('\ufffd'));
    assert.ok(!/Ã|ã€/.test(decoded));
  }
});

console.log(`\n===== ZIP 层测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有 ZIP 层测试通过。\n');
}
