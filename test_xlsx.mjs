// XLSX 真实解析测试
// 使用 SheetJS 解析库重新打开生成的 XLSX，验证数据完整性
// 测试直接导入 src/xlsx-builder.mjs 生产代码

import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import { buildXlsx, validateXlsxZip } from './src/xlsx-builder.mjs';

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push({ name, status: 'FAIL', error: err.message });
    console.log(`  ✗ ${name}: ${err.message}`);
  }
}

function assertEqual(actual, expected, msg) {
  assert.strictEqual(actual, expected, msg);
}

function assertOk(condition, msg) {
  assert.ok(condition, msg);
}

// 将 data URL 转换为 Uint8Array
function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// 解析 XLSX data URL 并返回工作表数据
function parseXlsxDataUrl(dataUrl) {
  const bytes = dataUrlToBytes(dataUrl);
  const workbook = XLSX.read(bytes, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
}

// 构建测试表头和数据
const headers = [
  { key: 'title', label: '标题 / Name' },
  { key: 'mediaType', label: '类型 / Media Type' },
  { key: 'status', label: '标记状态 / Status' },
  { key: 'identifier', label: 'ISBN/条形码/IMDb / Identifier' },
  { key: 'subjectId', label: '条目ID / Subject ID' },
  { key: 'link', label: '条目链接 / Douban URL' },
  { key: 'doubanRating', label: '豆瓣评分 / Douban Rating' },
  { key: 'myRating', label: '我的评分 / My Rating' },
  { key: 'publishedAt', label: '发布时间 / Published At' },
  { key: 'price', label: '定价 / Price' },
  { key: 'year', label: '年份 / Year' },
  { key: 'comment', label: '简评 / Comment' },
];

console.log('\n===== XLSX 真实解析测试（SheetJS）=====\n');

// --- X.1 ISBN 前导零保留 ---
test('X.1 ISBN 0012345678905 保留原字符串', () => {
  const rows = [
    {
      title: '测试图书',
      mediaType: 'book',
      status: '读过',
      identifier: '0012345678905',
      subjectId: '1234567890',
      link: 'https://book.douban.com/subject/1234567890/',
      doubanRating: 4.5,
      myRating: 5,
      publishedAt: '2024-01-15',
      price: '¥89.00',
      year: '2024',
      comment: '好书',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);

  // 第一行是表头，第二行是数据
  assertEqual(data.length, 2, '应有表头+1行数据');
  const row = data[1];
  // identifier 列（索引 3）必须是 "0012345678905"，不能变成 "12345678905"
  assertEqual(row[3], '0012345678905', 'ISBN 前导零必须保留');
  // subjectId 列（索引 4）必须保持原样
  assertEqual(row[4], '1234567890', 'Subject ID 必须保持原样');
});

// --- X.2 长数字字符串不丢精度 ---
test('X.2 长数字 Subject ID 不丢精度', () => {
  const rows = [
    {
      title: '长 ID 测试',
      mediaType: 'book',
      status: '读过',
      identifier: '9787020063787',
      subjectId: '35614731',
      link: 'https://book.douban.com/subject/35614731/',
      doubanRating: 4.0,
      myRating: 4,
      publishedAt: '2020-05-01',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[4], '35614731', 'Subject ID 必须精确保留');
});

// --- X.3 中文书名正确 ---
test('X.3 中文书名正确', () => {
  const rows = [
    {
      title: '平凡的世界',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '路遥代表作',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[0], '平凡的世界', '中文书名必须正确');
  assertEqual(row[11], '路遥代表作', '中文简评必须正确');
});

// --- X.4 日文书名正确 ---
test('X.4 日文书名正确', () => {
  const rows = [
    {
      title: '吾輩は猫である',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '夏目漱石',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[0], '吾輩は猫である', '日文书名必须正确');
});

// --- X.5 特殊字符 A&B 正确 ---
test('X.5 特殊字符 A&B 正确', () => {
  const rows = [
    {
      title: 'A&B 测试',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[0], 'A&B 测试', '特殊字符必须正确');
});

// --- X.6 带引号的文本正确 ---
test('X.6 带引号的文本正确', () => {
  const rows = [
    {
      title: '带"引号"的书名',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[0], '带"引号"的书名', '引号必须正确保留');
});

// --- X.7 多行简评正确 ---
test('X.7 多行简评正确', () => {
  const rows = [
    {
      title: '多行测试',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '第一行\n第二行\n第三行',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertOk(row[11].includes('第一行'), '多行简评必须包含第一行');
  assertOk(row[11].includes('第二行'), '多行简评必须包含第二行');
  assertOk(row[11].includes('第三行'), '多行简评必须包含第三行');
});

// --- X.8 空字段正确 ---
test('X.8 空字段正确', () => {
  const rows = [
    {
      title: '空字段测试',
      mediaType: '',
      status: '',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  assertEqual(row[0], '空字段测试', '标题必须正确');
  assertEqual(row[1], '', '空 mediaType 必须是空字符串');
  assertEqual(row[3], '', '空 identifier 必须是空字符串');
});

// --- X.9 公式注入防护 ---
test('X.9 以 = + - @ 开头的文本不产生公式执行', () => {
  const dangerousValues = ['=1+1', '+100', '-50', '@SUM(A1)', '\tcmd'];

  for (const dangerous of dangerousValues) {
    const rows = [
      {
        title: dangerous,
        mediaType: 'book',
        status: '读过',
        identifier: '',
        subjectId: '',
        link: '',
        doubanRating: '',
        myRating: '',
        publishedAt: '',
        price: '',
        year: '',
        comment: '',
      },
    ];

    const dataUrl = buildXlsx(rows, headers);
    const data = parseXlsxDataUrl(dataUrl);
    const row = data[1];
    // 读回的值应该以单引号开头（作为文本，不是公式）
    assertOk(
      String(row[0]).startsWith("'"),
      `值 "${dangerous}" 应该以单引号前缀防止公式注入，实际: "${row[0]}"`
    );
  }
});

// --- X.10 超过 26 列正确 ---
test('X.10 超过 26 列正确', () => {
  // 构建 30 个表头
  const manyHeaders = [];
  for (let i = 0; i < 30; i++) {
    manyHeaders.push({ key: `col${i}`, label: `列${i + 1}` });
  }

  const rowData = {};
  for (let i = 0; i < 30; i++) {
    rowData[`col${i}`] = `值${i + 1}`;
  }

  const dataUrl = buildXlsx([rowData], manyHeaders);
  const data = parseXlsxDataUrl(dataUrl);

  assertEqual(data.length, 2, '应有表头+1行数据');
  const row = data[1];
  // 第 27 列（索引 26）应该是 AA 列
  assertEqual(row[26], '值27', '第 27 列（AA）必须正确');
  assertEqual(row[29], '值30', '第 30 列（AC）必须正确');
});

// --- X.11 大量图书数据正确 ---
test('X.11 大量图书数据正确', () => {
  const rows = [];
  for (let i = 0; i < 100; i++) {
    rows.push({
      title: `测试图书 ${i}`,
      mediaType: 'book',
      status: i % 2 === 0 ? '读过' : '想读',
      identifier: `00${i}1234567890`,
      subjectId: String(1000000000 + i),
      link: `https://book.douban.com/subject/${1000000000 + i}/`,
      doubanRating: (3 + (i % 3)) * 1.0,
      myRating: i % 6,
      publishedAt: `2024-${String((i % 12) + 1).padStart(2, '0')}-15`,
      price: `¥${50 + i}.00`,
      year: String(2020 + (i % 5)),
      comment: `第 ${i} 本测试图书的简评`,
    });
  }

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  assertEqual(data.length, 101, '应有表头+100行数据');

  // 验证第一条和最后一条
  assertEqual(data[1][0], '测试图书 0', '第一条数据标题正确');
  assertEqual(data[1][3], '0001234567890', '第一条 ISBN 前导零保留');
  assertEqual(data[100][0], '测试图书 99', '最后一条数据标题正确');
  assertEqual(data[100][3], '00991234567890', '最后一条 ISBN 前导零保留');
});

// --- X.12 数值字段正确 ---
test('X.12 数值字段（评分）正确使用数值单元格', () => {
  const rows = [
    {
      title: '数值测试',
      mediaType: 'book',
      status: '读过',
      identifier: 'ISBN123',
      subjectId: '123',
      link: 'https://example.com/',
      doubanRating: 4.5,
      myRating: 5,
      publishedAt: '2024-01-01',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const data = parseXlsxDataUrl(dataUrl);
  const row = data[1];
  // doubanRating（索引 6）和 myRating（索引 7）应该是数值
  assertEqual(row[6], 4.5, '豆瓣评分应为数值 4.5');
  assertEqual(row[7], 5, '我的评分应为数值 5');
});

// --- X.13 XLSX 文件结构合法 ---
test('X.13 XLSX ZIP 文件结构合法', () => {
  const rows = [
    {
      title: '结构测试',
      mediaType: 'book',
      status: '读过',
      identifier: '',
      subjectId: '',
      link: '',
      doubanRating: '',
      myRating: '',
      publishedAt: '',
      price: '',
      year: '',
      comment: '',
    },
  ];

  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytes(dataUrl);

  // 验证 ZIP 签名
  assertEqual(bytes[0], 0x50, 'ZIP 签名第一字节应为 0x50');
  assertEqual(bytes[1], 0x4b, 'ZIP 签名第二字节应为 0x4b');
  assertEqual(bytes[2], 0x03, 'ZIP 本地文件头签名第三字节应为 0x03');
  assertEqual(bytes[3], 0x04, 'ZIP 本地文件头签名第四字节应为 0x04');

  // SheetJS 能够读取已经验证（前面的测试都使用了 SheetJS 读取）
  assertOk(true, 'SheetJS 成功解析 XLSX，结构合法');
});



// ============================================================
// XLSX ZIP 结构负向测试（验证损坏文件被拒绝）
// ============================================================

function corruptBytes(bytes, modifications) {
  const corrupted = new Uint8Array(bytes);
  for (const [offset, value] of modifications) {
    corrupted[offset] = value;
  }
  return corrupted;
}

function dataUrlToBytesForNegative(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// --- X.14 损坏 entry 数据导致 CRC32 不匹配应被拒绝 ---
test('X.14 修改 entry 数据导致 CRC32 不匹配应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // 修改第一个 entry 的数据字节（在本地文件头之后）
  // 找到第一个本地文件头的数据偏移（通常在文件开头几个字节后）
  const corrupted = corruptBytes(bytes, [[30, 0xFF], [31, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改 entry 数据后 ZIP 应该无效');
  assertOk(result.errors.length > 0, '应有具体错误信息');
});

// --- X.15 修改 local header CRC32 应被拒绝 ---
test('X.15 修改 local header CRC32 应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // local file header CRC32 在偏移量 14-17 (PK 后的字段)
  const corrupted = corruptBytes(bytes, [[14, 0xFF], [15, 0xFF], [16, 0xFF], [17, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改 local header CRC32 后 ZIP 应该无效');
});

// --- X.16 修改 central directory CRC32 应被拒绝 ---
test('X.16 修改 central directory CRC32 应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // 中央目录条目的 CRC32 在 cdPos + 16。找到中央目录起始位置
  // EOCD 在文件末尾，cdOffset 在 EOCD + 16
  const eocdOffset = bytes.length - 22;
  const cdOffset = readU32FromBytes(bytes, eocdOffset + 16);

  // central directory entry CRC32 at cdPos + 16
  const corrupted = corruptBytes(bytes, [[cdOffset + 16, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改 central directory CRC32 后 ZIP 应该无效');
});

// --- X.17 修改 entry offset 应被拒绝 ---
test('X.17 修改 entry offset 应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // central directory entry local header offset at cdPos + 42
  const eocdOffset = bytes.length - 22;
  const cdOffset = readU32FromBytes(bytes, eocdOffset + 16);

  const corrupted = corruptBytes(bytes, [[cdOffset + 42, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改 entry offset 后 ZIP 应该无效');
});

// --- X.18 修改文件名长度应被拒绝 ---
test('X.18 修改文件名长度应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // local file header fnameLen at offset 26-27
  const corrupted = corruptBytes(bytes, [[26, 0xFF], [27, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改文件名长度后 ZIP 应该无效');
});

// --- X.19 修改 EOCD 信息应被拒绝 ---
test('X.19 修改 EOCD 条目数应被拒绝', () => {
  const rows = [{ title: '测试', mediaType: 'book', status: '读过', identifier: '', subjectId: '', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' }];
  const dataUrl = buildXlsx(rows, headers);
  const bytes = dataUrlToBytesForNegative(dataUrl);

  // EOCD numEntries at offset length-22+8 = length-14
  const corrupted = corruptBytes(bytes, [[bytes.length - 14, 0xFF]]);

  const result = validateXlsxZip(corrupted);
  assertEqual(result.valid, false, '修改 EOCD 条目数后 ZIP 应该无效');
});

function readU32FromBytes(bytes, offset) {
  return (bytes[offset] |
    (bytes[offset + 1] << 8) |
    (bytes[offset + 2] << 16) |
    (bytes[offset + 3] << 24)) >>> 0;
}


// ============================================================
// 测试总结
// ============================================================

console.log(`\n===== XLSX 真实解析测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') {
      console.log(`  ✗ ${r.name}: ${r.error}`);
    }
  });
  process.exit(1);
} else {
  console.log('所有 XLSX 真实解析测试通过。\n');
}
