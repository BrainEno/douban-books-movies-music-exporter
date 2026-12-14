// 豆瓣书影音导出工具 - 集成测试（第九轮重构）
// 直接调用生产代码 src/export-builder.mjs、src/note-parser.mjs、src/xlsx-builder.mjs
// 禁止在测试文件中重新复制生产函数的实现。
// 仅 mock 外部浏览器接口（Blob、URL.createObjectURL），不 mock 业务逻辑。

import assert from 'node:assert/strict';
import * as XLSX from 'xlsx';
import {
  buildObsidianMd,
  createDownloads,
  EXPORT_FORMATS,
} from './src/export-builder.mjs';
import { buildXlsx } from './src/xlsx-builder.mjs';
import { validateXlsxZip, dataUrlToBytes } from './src/xlsx-builder.mjs';
import { buildSpreadsheetRows, buildNotionRows } from './src/export-pure.mjs';

// Mock Blob 和 URL.createObjectURL（仅供测试使用，不影响业务逻辑）
globalThis.Blob = class Blob {
  constructor(parts, options) {
    this.parts = parts;
    this.options = options;
    this.size = parts.reduce((acc, p) => acc + (typeof p === 'string' ? p.length : p.byteLength || 0), 0);
    this.type = options && options.type ? options.type : '';
  }
};
globalThis.URL = globalThis.URL || {};
globalThis.URL.createObjectURL = (blob) => `blob:mock://${blob.size}`;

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

function assertThrows(fn, msg) {
  assert.throws(fn, msg);
}

function assertNotEqual(actual, unexpected, msg) {
  assert.notStrictEqual(actual, unexpected, msg);
}

// 将 data URL 转换为 Uint8Array
function dataUrlToBytesLocal(input) {
  // buildXlsx 现在返回 Uint8Array（ZIP 字节）；保留 data URL 兼容以策安全
  if (input instanceof Uint8Array) return input;
  const base64 = input.split(',')[1];
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

// 解析 XLSX data URL 并返回工作表数据
function parseXlsxDataUrl(dataUrl) {
  const bytes = dataUrlToBytesLocal(dataUrl);
  const workbook = XLSX.read(bytes, { type: 'array' });
  const sheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[sheetName];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
}

// ============================================================
// 测试数据：包含书影音和日记条目
// ============================================================

const testItems = [
  {
    title: '平凡的世界',
    media: 'book',
    mediaType: 'book',
    status: '读过',
    creators: '路遥',
    countryOrRegion: '中国',
    doubanRating: 4.5,
    myRating: 5,
    markedAt: '2024-01-15',
    dateText: '2008-01',
    year: '2008',
    publisherOrStudio: '北京十月文艺出版社',
    identifier: '9787530211439',
    price: '¥45.00',
    genre: '小说',
    comment: '一部伟大的作品',
    summary: '讲述了孙少安、孙少平兄弟俩的生活故事',
    cover: 'https://img.douban.com/pic1.jpg',
    link: 'https://book.douban.com/subject/1234567/',
    subjectId: '1234567',
    rawInfo: {},
    fetchStatus: 'completed',
    fetchError: '',
    publishedAt: '',
    bodyMarkdown: '',
    bodyText: '',
    images: [],
    videos: [],
    embeddedLinks: [],
    tags: [],
  },
  {
    title: '吾輩は猫である',
    media: 'book',
    mediaType: 'book',
    status: '想读',
    creators: '夏目漱石',
    countryOrRegion: '日本',
    doubanRating: 4.2,
    myRating: 0,
    markedAt: '',
    dateText: '1905-01',
    year: '1905',
    publisherOrStudio: '',
    identifier: '',
    price: '',
    genre: '小说',
    comment: '',
    summary: '夏目漱石的代表作',
    cover: '',
    link: 'https://book.douban.com/subject/7654321/',
    subjectId: '7654321',
    rawInfo: {},
    fetchStatus: 'completed',
    fetchError: '',
    publishedAt: '',
    bodyMarkdown: '',
    bodyText: '',
    images: [],
    videos: [],
    embeddedLinks: [],
    tags: [],
  },
  {
    title: '春天的日记',
    media: 'note',
    mediaType: 'note',
    status: '日记',
    creators: '',
    author: '测试用户',
    countryOrRegion: '',
    doubanRating: '',
    myRating: '',
    markedAt: '2024-03-15',
    dateText: '',
    year: '',
    publisherOrStudio: '',
    identifier: '',
    price: '',
    genre: '生活',
    comment: '',
    summary: '春天来了，万物复苏。',
    cover: '',
    link: 'https://www.douban.com/note/1001/',
    subjectId: '1001',
    rawInfo: {},
    fetchStatus: 'completed',
    fetchError: '',
    publishedAt: '2024-03-15',
    bodyMarkdown: '# 春天的日记\n\n春天来了，万物复苏。\n\n公园里的樱花开了，今天的心情很好。',
    bodyText: '春天来了，万物复苏。公园里的樱花开了，今天的心情很好。',
    images: [{ url: 'https://img.douban.com/pic1.jpg', alt: '樱花照片' }],
    videos: [],
    embeddedLinks: [{ url: 'https://book.douban.com/subject/1234567/', text: '平凡的世界' }],
    tags: ['生活', '春天'],
  },
  {
    title: '春天的日记', // 重复标题，测试文件名不覆盖
    media: 'note',
    mediaType: 'note',
    status: '日记',
    creators: '',
    author: '测试用户',
    countryOrRegion: '',
    doubanRating: '',
    myRating: '',
    markedAt: '2024-03-20',
    dateText: '',
    year: '',
    publisherOrStudio: '',
    identifier: '',
    price: '',
    genre: '生活',
    comment: '',
    summary: '另一天的日记',
    cover: '',
    link: 'https://www.douban.com/note/1002/',
    subjectId: '1002',
    rawInfo: {},
    fetchStatus: 'completed',
    fetchError: '',
    publishedAt: '2024-03-20',
    bodyMarkdown: '# 春天的日记（二）\n\n今天下雨了。',
    bodyText: '今天下雨了。',
    images: [],
    videos: [],
    embeddedLinks: [],
    tags: ['生活'],
  },
];

const allHeaders = [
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

// ============================================================
// I.1 只选择 CSV (spreadsheet)
// ============================================================
test('I.1 只选择 CSV 格式导出不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.SPREADSHEET]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  // 只有 spreadsheet 应该被构造
  assertOk(downloads.spreadsheet, 'spreadsheet 应存在');
  assertOk(!downloads.notion, 'notion 不应被构造');
  assertOk(!downloads.xlsx, 'xlsx 不应被构造');
  assertOk(!downloads.json, 'json 不应被构造');
  assertOk(!downloads.obsidian, 'obsidian 不应被构造');

  assertOk(downloads.spreadsheet.content.includes('平凡的世界'), 'CSV 应包含书名');
  assertOk(downloads.spreadsheet.content.includes('吾輩は猫である'), 'CSV 应包含日文书名');
});

// ============================================================
// I.2 只选择 Notion CSV
// ============================================================
test('I.2 只选择 Notion CSV 格式导出不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.NOTION]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.notion, 'notion 应存在');
  assertOk(!downloads.spreadsheet, 'spreadsheet 不应被构造');
  assertEqual(downloads.notion.content.includes('平凡的世界'), true, 'Notion CSV 应包含书名');
});

// ============================================================
// I.3 只选择 JSON
// ============================================================
test('I.3 只选择 JSON 格式导出不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.JSON]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.json, 'json 应存在');
  const parsed = JSON.parse(downloads.json.content);
  assertEqual(parsed.length, 4, 'JSON 应包含 4 个条目');
  assertOk(parsed[2].mediaType === 'note', 'JSON 应包含日记条目');
});

// ============================================================
// I.4 只选择 XLSX
// ============================================================
test('I.4 只选择 XLSX 格式导出不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.XLSX]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.xlsx, 'xlsx 应存在');
  const data = parseXlsxDataUrl(downloads.xlsx.content);
  assertOk(downloads.xlsx.content instanceof Uint8Array, 'XLSX 产物必须是二进制字节，不是字符串');
  assertOk(
    downloads.xlsx.content[0] === 0x50 && downloads.xlsx.content[1] === 0x4b,
    'XLSX 产物应以 ZIP 魔数 PK 开头',
  );
  assertEqual(data.length, 5, 'XLSX 应有表头 + 4 行数据');
  assertEqual(data[1][0], '平凡的世界', 'XLSX 第一行标题正确');
  // 查找 identifier 列的索引
  const headerRow = data[0];
  const identifierIdx = headerRow.indexOf('ISBN/条形码/IMDb / Identifier');
  assertOk(identifierIdx >= 0, '应找到 identifier 列');
  assertEqual(data[1][identifierIdx], '9787530211439', 'XLSX ISBN 应保留');

  // 严格 ZIP 校验
  const zipBytes = dataUrlToBytesLocal(downloads.xlsx.content);
  const zipValidation = validateXlsxZip(zipBytes);
  assertOk(zipValidation.valid, `XLSX ZIP 结构应合法：${zipValidation.errors.join(', ')}`);
});

// ============================================================
// I.5 只选择 Obsidian
// ============================================================
test('I.5 只选择 Obsidian 格式导出不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.OBSIDIAN]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.obsidian, 'obsidian 应存在');
  assertEqual(downloads.obsidian.files.length, 3, '应生成 3 个文件（1 个合并 + 2 篇日记）');

  // 验证：多篇同名日记不应覆盖
  const noteFiles = downloads.obsidian.files.filter((f) => f.fileName.endsWith('.md') && !f.fileName.startsWith('douban-other'));
  const fileNames = noteFiles.map((f) => f.fileName);
  const uniqueNames = new Set(fileNames);
  assertEqual(fileNames.length, uniqueNames.size, '同名日记文件名应唯一（通过 ID 后缀区分）');
  assertEqual(noteFiles.length, 2, '应生成 2 篇日记文件');

  // 验证 YAML frontmatter 包含必要字段
  const noteFile = downloads.obsidian.files.find((f) => f.fileName.includes('1001'));
  assertOk(noteFile, '应找到 ID 为 1001 的日记文件');
  assertOk(noteFile.content.includes('title:'), 'Obsidian 文件应包含 YAML frontmatter title');
  assertOk(noteFile.content.includes('douban_id:'), 'Obsidian 文件应包含 YAML frontmatter douban_id');
  assertOk(noteFile.content.includes('author:'), 'Obsidian 文件应包含 YAML frontmatter author');
  assertOk(noteFile.content.includes('tags:'), 'Obsidian 文件应包含 YAML frontmatter tags');
  assertOk(noteFile.content.includes('douban_url:'), 'Obsidian 文件应包含 YAML frontmatter douban_url');
  assertOk(noteFile.content.includes('published_at:'), 'Obsidian 文件应包含 YAML frontmatter published_at');
  assertOk(noteFile.content.includes('春天'), 'Obsidian 文件正文应包含日记内容');
});

// ============================================================
// I.6 同时选择全部格式
// ============================================================
test('I.6 同时选择全部格式导出不发生异常', () => {
  const selectedFormats = new Set([
    EXPORT_FORMATS.SPREADSHEET,
    EXPORT_FORMATS.NOTION,
    EXPORT_FORMATS.OBSIDIAN,
    EXPORT_FORMATS.XLSX,
    EXPORT_FORMATS.JSON,
  ]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.spreadsheet, 'spreadsheet 应存在');
  assertOk(downloads.notion, 'notion 应存在');
  assertOk(downloads.xlsx, 'xlsx 应存在');
  assertOk(downloads.json, 'json 应存在');
  assertOk(downloads.obsidian, 'obsidian 应存在');
});

// ============================================================
// I.7 空格式选择必须阻止导出
// ============================================================
test('I.7 空格式选择必须阻止导出', () => {
  const selectedFormats = new Set([]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  assertThrows(
    () => createDownloads(testItems, 'book', 'collect', selectedFields, selectedFormats),
    '空格式选择应抛出错误'
  );
});

// ============================================================
// I.8 Obsidian 输出为空数据时的处理
// ============================================================
test('I.8 Obsidian 空数据处理不发生异常', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.OBSIDIAN]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    [],
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.obsidian, 'obsidian 应存在');
  assertEqual(downloads.obsidian.files.length, 0, '空数据时不应生成任何日记文件');
});

// ============================================================
// I.9 多篇同名日记文件名不冲突
// ============================================================
test('I.9 多篇同名日记文件名不冲突', () => {
  const sameTitleItems = [
    { title: '我的日记', media: 'note', mediaType: 'note', subjectId: '2001', link: 'https://www.douban.com/note/2001/', author: 'A', publishedAt: '2024-01-01', tags: [], bodyMarkdown: '# 日记1', bodyText: '日记1', images: [], videos: [], embeddedLinks: [], fetchStatus: 'completed', fetchError: '' },
    { title: '我的日记', media: 'note', mediaType: 'note', subjectId: '2002', link: 'https://www.douban.com/note/2002/', author: 'B', publishedAt: '2024-01-02', tags: [], bodyMarkdown: '# 日记2', bodyText: '日记2', images: [], videos: [], embeddedLinks: [], fetchStatus: 'completed', fetchError: '' },
  ];

  const selectedFormats = new Set([EXPORT_FORMATS.OBSIDIAN]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    sameTitleItems,
    'note',
    'note',
    selectedFields,
    selectedFormats
  );

  const noteFiles = downloads.obsidian.files.filter((f) => f.fileName.endsWith('.md'));
  const fileNames = noteFiles.map((f) => f.fileName);
  assertEqual(fileNames[0], '我的日记-2001.md', '第一篇日记文件名包含 ID');
  assertEqual(fileNames[1], '我的日记-2002.md', '第二篇日记文件名包含不同 ID');
  assertNotEqual(fileNames[0], fileNames[1], '同名日记文件名不应相同');
});

// ============================================================
// I.10 带特殊字符、换行和中文的日记标题及正文
// ============================================================
test('I.10 特殊字符和中文日记正文不丢失', () => {
  const specialItem = {
    title: '测试"引号"和换行',
    media: 'note',
    mediaType: 'note',
    subjectId: '3001',
    link: 'https://www.douban.com/note/3001/',
    author: '作者&A',
    publishedAt: '2024-06-01',
    tags: ['中文', '标签'],
    bodyMarkdown: '# 测试标题\n\n这是正文，包含中文：你好世界，以及日文：こんにちは。\n\n多行文本：\n第一行\n第二行\n第三行。\n\n特殊字符：A&B, <tag>, "引号"',
    bodyText: '测试标题 这是正文，包含中文：你好世界，以及日文：こんにちは。 多行文本： 第一行 第二行 第三行。 特殊字符：A&B, <tag>, "引号"',
    images: [],
    videos: [],
    embeddedLinks: [],
    fetchStatus: 'completed',
    fetchError: '',
  };

  const selectedFormats = new Set([EXPORT_FORMATS.OBSIDIAN]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    [specialItem],
    'note',
    'note',
    selectedFields,
    selectedFormats
  );

  const noteFile = downloads.obsidian.files[0];
  const content = noteFile.content;
  assertOk(content.includes('你好世界'), 'Obsidian 正文应包含中文');
  assertOk(content.includes('こんにちは'), 'Obsidian 正文应包含日文');
  assertOk(content.includes('第一行'), 'Obsidian 正文应包含多行文本');
  assertOk(content.includes('A&B'), 'Obsidian 正文应包含特殊字符');
  assertOk(content.includes('"引号"'), 'Obsidian 正文应保留引号');
});

// ============================================================
// I.11 XLSX ISBN 前导零保留（集成验证）
// ============================================================
test('I.11 XLSX ISBN 前导零集成验证', () => {
  const isbnItems = [
    { title: 'ISBN 测试', media: 'book', mediaType: 'book', identifier: '0012345678905', subjectId: '1234567890', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' },
  ];

  const selectedFormats = new Set([EXPORT_FORMATS.XLSX]);
  const selectedFields = new Set(['title', 'mediaType', 'status', 'identifier', 'subjectId', 'link', 'doubanRating', 'myRating', 'publishedAt', 'price', 'year', 'comment']);
  const headers = allHeaders.filter((h) => selectedFields.has(h.key));
  const downloads = createDownloads(
    isbnItems,
    'book',
    'collect',
    selectedFields,
    selectedFormats
  );

  const data = parseXlsxDataUrl(downloads.xlsx.content);
  const headerRow = data[0];
  const identifierIdx = headerRow.indexOf('ISBN/条形码/IMDb / Identifier');
  assertOk(identifierIdx >= 0, '应找到 identifier 列');
  assertEqual(data[1][identifierIdx], '0012345678905', 'ISBN 前导零必须在 XLSX 中保留');
});

// ============================================================
// I.12 混合书影音和日记数据导出
// ============================================================
test('I.12 混合书影音和日记数据导出', () => {
  const selectedFormats = new Set([EXPORT_FORMATS.SPREADSHEET, EXPORT_FORMATS.OBSIDIAN]);
  const selectedFields = new Set(allHeaders.map((h) => h.key));
  const downloads = createDownloads(
    testItems,
    'mixed',
    'collect',
    selectedFields,
    selectedFormats
  );

  assertOk(downloads.spreadsheet, 'spreadsheet 应存在');
  assertOk(downloads.obsidian, 'obsidian 应存在');

  const csvContent = downloads.spreadsheet.content;
  assertOk(csvContent.includes('平凡的世界'), '混合数据 CSV 应包含图书');
  assertOk(csvContent.includes('春天的日记'), '混合数据 CSV 应包含日记');

  const obsidianFiles = downloads.obsidian.files;
  const noteFiles = obsidianFiles.filter((f) => f.fileName.endsWith('.md') && !f.fileName.startsWith('douban-other'));
  assertEqual(noteFiles.length, 2, '应生成 2 篇日记文件');
});

// ============================================================
// 测试总结
// ============================================================

console.log(`\n===== 集成测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') {
      console.log(`  ✗ ${r.name}: ${r.error}`);
    }
  });
  process.exit(1);
} else {
  console.log('所有集成测试通过。\n');
}
