// ============================================================
// src/zip-builder.mjs 测试（共享 ZIP/OPC 层）
//
// 这一层是 XLSX、DOCX、Markdown 打包共同的底座，字节级错误会同时毁掉三种产物，
// 所以单独成套件，断言集中在"包结构"而不是内容语义。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  crc32,
  createZip,
  parseZip,
  zipEntryText,
  utf8Bytes,
  utf8ToString,
  cleanXmlControlChars,
  escapeXmlText,
  escapeXmlUrl,
  bytesToDataUrl,
  base64FromBytes,
  dataUrlToBytes,
} from './src/zip-builder.mjs';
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

test('Z.1.1 CRC32 标准已知值（"123456789" → 0xCBF43926）', () => {
  assert.equal(crc32(utf8Bytes('123456789')), 0xcbf43926);
});

test('Z.1.2 空输入 CRC 为 0，且返回无符号 32 位', () => {
  assert.equal(crc32(new Uint8Array(0)), 0);
  const v = crc32(utf8Bytes('任何非空内容'));
  assert.ok(v >= 0 && v <= 0xffffffff);
});

test('Z.1.3 单字节差异必须改变 CRC（否则校验形同虚设）', () => {
  assert.notEqual(crc32(utf8Bytes('a')), crc32(utf8Bytes('b')));
  assert.notEqual(crc32(utf8Bytes('abc')), crc32(utf8Bytes('abd')));
});

// ============================================================
// Z.2 写入 / 解析往返
// ============================================================

console.log('\n--- Z.2 写入与解析往返 ---');

test('Z.2.1 写入后能解析回来：名字、内容、数量逐一对得上', () => {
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

test('Z.2.2 以 PK\\x03\\x04 开头、以 PK\\x05\\x06 结尾（EOCD）', () => {
  const bytes = createZip([{ name: 'x', data: 'y' }]);
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const eocdAt = bytes.length - 22;
  assert.deepEqual([...bytes.slice(eocdAt, eocdAt + 4)], [0x50, 0x4b, 0x05, 0x06]);
});

test('Z.2.3 中文与 emoji 文件名带 UTF-8 标志位（bit 11）', () => {
  const bytes = createZip([{ name: '日记-2001-😀.md', data: '正文' }]);
  const parsed = parseZip(bytes);
  assert.equal(parsed.entries.length, 1);
  assert.equal(parsed.entries[0].name, '日记-2001-😀.md');
  // eslint-disable-next-line no-bitwise
  assert.ok(parsed.entries[0].flags & 0x0800, '未设置 UTF-8 标志位，解压端会按 CP437 解出乱码名');
});

test('Z.2.4 入口顺序即包内顺序，偏移量单调递增', () => {
  const parsed = parseZip(createZip([
    { name: '1', data: 'aaa' },
    { name: '2', data: 'bb' },
    { name: '3', data: 'c' },
  ]));
  assert.deepEqual(parsed.entries.map((e) => e.name), ['1', '2', '3']);
  const offsets = parsed.entries.map((e) => e.localOffset);
  assert.ok(offsets.every((o, i) => i === 0 || o > offsets[i - 1]), JSON.stringify(offsets));
});

test('Z.2.5 同名入口直接抛错（静默覆盖会表现为"文件少了一半"）', () => {
  assert.throws(
    () => createZip([{ name: 'same.md', data: 'a' }, { name: 'same.md', data: 'b' }]),
    /重复/,
  );
});

test('Z.2.6 空文件与空文件名边界：空内容合法，空名字非法', () => {
  const parsed = parseZip(createZip([{ name: 'empty.txt', data: '' }]));
  assert.equal(zipEntryText(parsed, 'empty.txt'), '');
  assert.throws(() => createZip([{ name: '', data: 'x' }]), /缺少文件名/);
});

test('Z.2.7 传非数组直接 TypeError（而不是产出一个坏包）', () => {
  assert.throws(() => createZip(null), TypeError);
  assert.throws(() => createZip('a.zip'), TypeError);
});

// ============================================================
// Z.3 解析器的负向识别能力
// ============================================================

console.log('\n--- Z.3 解析负向 ---');

test('Z.3.1 字节被截断 → 报"找不到 EOCD"而不是抛异常', () => {
  const bytes = createZip([{ name: 'a', data: 'hello world hello world' }]);
  const parsed = parseZip(bytes.slice(0, bytes.length - 30));
  assert.ok(parsed.errors.length > 0, '截断包必须报错');
});

test('Z.3.2 篡改数据字节 → CRC32 校验必须失败', () => {
  const bytes = createZip([{ name: 'a.txt', data: 'original' }]);
  const at = bytes.indexOf(utf8Bytes('original')[0], 30); // 找到数据区起点
  bytes[at + 2] = bytes[at + 2] ^ 0xff;
  const parsed = parseZip(bytes);
  assert.ok(parsed.errors.some((e) => /CRC32/.test(e)), JSON.stringify(parsed.errors));
});

test('Z.3.3 非 Uint8Array 输入返回错误列表而不是崩溃', () => {
  const parsed = parseZip('not bytes');
  assert.deepEqual(parsed.entries, []);
  assert.ok(parsed.errors.length === 1);
});

test('Z.3.4 空包（0 个入口）能正常写出与解析', () => {
  const parsed = parseZip(createZip([]));
  assert.equal(parsed.entries.length, 0);
  assert.deepEqual(parsed.errors, []);
});

// ============================================================
// Z.4 文本工具
// ============================================================

console.log('\n--- Z.4 XML 与文本工具 ---');

test('Z.4.1 cleanXmlControlChars 去掉非法控制字符但保留 \\t \\n \\r', () => {
  assert.equal(cleanXmlControlChars('a\x00b\x08c\x0bd\x1fe'), 'abcde');
  assert.equal(cleanXmlControlChars('a\tb\nc\rd'), 'a\tb\nc\rd');
  assert.equal(cleanXmlControlChars(null), '');
  assert.equal(cleanXmlControlChars(undefined), '');
});

test('Z.4.2 escapeXmlText 转义五个保留字符且 & 优先', () => {
  assert.equal(escapeXmlText('a<b>&"c\'d'), 'a&lt;b&gt;&amp;&quot;c&apos;d');
  assert.equal(escapeXmlText('&amp;'), '&amp;amp;', '已转义内容不能被二次解释');
});

test('Z.4.3 escapeXmlUrl 处理查询串里的 & 与引号', () => {
  assert.equal(escapeXmlUrl('https://x.com/?a=1&b=2'), 'https://x.com/?a=1&amp;b=2');
  assert.equal(escapeXmlUrl('https://x.com/?q="a"'), 'https://x.com/?q=&quot;a&quot;');
  assert.equal(escapeXmlUrl(null), '');
});

test('Z.4.4 utf8 往返一致（含多字节与代理对）', () => {
  for (const src of ['纯中文', 'English', '日本語テキスト', 'emoji 😀 混排', 'symbol ©®']) {
    assert.equal(utf8ToString(utf8Bytes(src)), src);
  }
});

test('Z.4.5 base64 / data URL 与字节可往返', () => {
  const bytes = utf8Bytes('要转成 base64 的内容 😀');
  const url = bytesToDataUrl(bytes, 'application/zip');
  assert.ok(url.startsWith('data:application/zip;base64,'));
  assert.deepEqual([...dataUrlToBytes(url)], [...bytes]);
  assert.equal(base64FromBytes(bytes), Buffer.from(bytes).toString('base64'));
});

test('Z.4.6 dataUrlToBytes 接受 Uint8Array 原样返回（幂等归一化）', () => {
  const bytes = utf8Bytes('x');
  assert.equal(dataUrlToBytes(bytes), bytes);
  assert.throws(() => dataUrlToBytes('不是 data url'), /data URL/);
});

// ============================================================
// Z.5 与既有产物互操作
// ============================================================

console.log('\n--- Z.5 互操作 ---');

test('Z.5.1 buildXlsx 的产物能被本模块解析（同一套 ZIP 实现，不是两份）', () => {
  const rows = [{ A: '甲', B: 1 }, { A: '乙', B: 2 }];
  const headers = [{ key: 'A', label: 'A' }, { key: 'B', label: 'B' }];
  const parsed = parseZip(buildXlsx(rows, headers));
  assert.deepEqual(parsed.errors, []);
  const names = parsed.entries.map((e) => e.name);
  for (const need of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml']) {
    assert.ok(names.includes(need), `缺部件 ${need}`);
  }
});

test('Z.5.2 用外部工具同款方式校验：SheetJS 仍能读我们写的包', async () => {
  const XLSX = await import('xlsx');
  const rows = [{ 列: '含 & 与 <尖括号> 的值' }];
  const bytes = buildXlsx(rows, [{ key: '列', label: '列' }]);
  const wb = XLSX.default.read(bytes, { type: 'array' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const back = XLSX.default.utils.sheet_to_json(sheet);
  assert.equal(back[0]['列'], '含 & 与 <尖括号> 的值');
});

test('Z.5.3 大文件（>64KB）不被当成流式压缩：STORED 大小字段必须准确', () => {
  const big = 'x'.repeat(200000);
  const parsed = parseZip(createZip([{ name: 'big.txt', data: big }]));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries[0].compressedSize, big.length);
  assert.equal(zipEntryText(parsed, 'big.txt').length, big.length);
});

test('Z.5.4 200 个入口的包（100 篇日记场景）仍能一次写出并解回', () => {
  const files = Array.from({ length: 200 }, (_, i) => ({ name: `d/日记-${i}.md`, data: `第 ${i} 篇正文` }));
  const parsed = parseZip(createZip(files));
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 200);
  assert.equal(zipEntryText(parsed, 'd/日记-199.md'), '第 199 篇正文');
});

test('Z.5.5 真实夹具文本（含 BOM 与 CRLF）原样保留，不被"顺手规范化"', () => {
  const raw = fs.readFileSync(path.join('tests', 'fixtures', 'e2e', 'note-detail-2001.html'), 'utf-8');
  const parsed = parseZip(createZip([{ name: 'raw.html', data: raw }]));
  assert.equal(zipEntryText(parsed, 'raw.html'), raw);
});

console.log(`\n===== ZIP 层测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有 ZIP 层测试通过。\n');
}
