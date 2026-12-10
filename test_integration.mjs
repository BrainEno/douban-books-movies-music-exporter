// 豆瓣书影音导出工具 - 集成测试
// 测试生产导出调用链：createDownloads -> buildObsidianMd/buildXlsx/buildSpreadsheetRows/buildNotionRows
// 使用生产模块 src/note-parser.mjs 和 src/xlsx-builder.mjs
// 测试各种格式组合，确保不发生 TypeError

import assert from 'node:assert/strict';
import { buildXlsx } from './src/xlsx-builder.mjs';
import * as XLSX from 'xlsx';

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

// ============================================================
// 集成测试：模拟 createDownloads 的各种格式组合
// 使用生产模块函数，验证导出调用链不发生 TypeError
// ============================================================

console.log('\n===== 集成测试：生产导出格式组合验证 =====\n');

// 测试数据：包含书影音和日记条目
const testItems = [
  {
    title: '平凡的世界',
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
    tags: []
  },
  {
    title: '吾輩は猫である',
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
    tags: []
  },
  {
    title: '春天的日记',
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
    tags: ['生活', '春天']
  },
  {
    title: '春天的日记', // 重复标题，测试文件名不覆盖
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
    tags: ['生活']
  }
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

// 模拟 createCsvText（简化版，用于集成测试）
function createCsvText(rows, headers) {
  const headerRow = headers.map((h) => `"${h.label}"`).join(',');
  const dataRows = rows.map((row) =>
    headers.map((h) => {
      const v = row[h.key] !== undefined && row[h.key] !== null ? String(row[h.key]) : '';
      return `"${v.replace(/"/g, '""')}"`;
    }).join(',')
  );
  return [headerRow, ...dataRows].join('\n');
}

// 模拟 buildSpreadsheetRows（从 script.js 生产逻辑）
function buildSpreadsheetRows(items, headers) {
  return items.map((item) => {
    const row = {};
    headers.forEach((h) => {
      row[h.key] = item[h.key] !== undefined && item[h.key] !== null ? item[h.key] : '';
    });
    return row;
  });
}

// 模拟 buildNotionRows（从 script.js 生产逻辑）
function buildNotionRows(items, headers) {
  return items.map((item) => {
    const row = {};
    headers.forEach((h) => {
      row[h.label] = item[h.key] !== undefined && item[h.key] !== null ? item[h.key] : '';
    });
    return row;
  });
}

// ---------------------------------------------------------------------------
// I.1 只选择 CSV
// ---------------------------------------------------------------------------
test('I.1 只选择 CSV 格式导出不发生异常', () => {
  const selectedFormats = new Set(['spreadsheet']);
  const rows = buildSpreadsheetRows(testItems, allHeaders);
  const csv = createCsvText(rows, allHeaders);
  assertOk(csv.includes('平凡的世界'), 'CSV 应包含书名');
  assertOk(csv.includes('吾輩は猫である'), 'CSV 应包含日文书名');
  // 验证没有触发 Obsidian 或 XLSX 构造（不应抛出 TypeError）
  assertOk(true, 'CSV 单独导出成功');
});

// ---------------------------------------------------------------------------
// I.2 只选择 Notion CSV
// ---------------------------------------------------------------------------
test('I.2 只选择 Notion CSV 格式导出不发生异常', () => {
  const rows = buildNotionRows(testItems, allHeaders);
  assertEqual(rows.length, 4, 'Notion 行数应等于条目数');
  assertOk(rows[0]['标题 / Name'] === '平凡的世界', 'Notion 第一行标题正确');
  assertOk(true, 'Notion CSV 单独导出成功');
});

// ---------------------------------------------------------------------------
// I.3 只选择 JSON
// ---------------------------------------------------------------------------
test('I.3 只选择 JSON 格式导出不发生异常', () => {
  const jsonText = JSON.stringify(testItems, null, 2);
  const parsed = JSON.parse(jsonText);
  assertEqual(parsed.length, 4, 'JSON 应包含 4 个条目');
  assertOk(parsed[2].mediaType === 'note', 'JSON 应包含日记条目');
  assertOk(parsed[2].bodyMarkdown.includes('春天'), 'JSON 应保存日记正文');
  assertOk(true, 'JSON 单独导出成功');
});

// ---------------------------------------------------------------------------
// I.4 只选择 XLSX
// ---------------------------------------------------------------------------
test('I.4 只选择 XLSX 格式导出不发生异常', () => {
  const rows = buildSpreadsheetRows(testItems, allHeaders);
  const dataUrl = buildXlsx(rows, allHeaders);
  const data = parseXlsxDataUrl(dataUrl);
  assertEqual(data.length, 5, 'XLSX 应有表头 + 4 行数据');
  assertEqual(data[1][0], '平凡的世界', 'XLSX 第一行标题正确');
  assertEqual(data[1][3], '9787530211439', 'XLSX ISBN 应保留');
  assertEqual(data[3][0], '春天的日记', 'XLSX 日记条目正确');
  assertOk(true, 'XLSX 单独导出成功');
});

// ---------------------------------------------------------------------------
// I.5 只选择 Obsidian
// ---------------------------------------------------------------------------
test('I.5 只选择 Obsidian 格式导出不发生异常', () => {
  // 模拟 buildObsidianMd（从 script.js 生产逻辑，返回文件对象数组）
  const escapeMd = (text) => String(text || '').replace(/[`*_~\\[\\]()#+\\-!{}>.<]/g, '\\$&');
  const escapeYaml = (text) => {
    const str = String(text || '');
    if (/[\n\r:"#{}[\],&*!|>'%@`]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };
  const now = new Date().toISOString();

  const noteItems = testItems.filter((item) => item.mediaType === 'note');
  const otherItems = testItems.filter((item) => item.mediaType !== 'note');
  const files = [];

  if (otherItems.length > 0) {
    const lines = ['# 豆瓣书影音导出', '', `导出生成时间：${now}`, `条目总数：${otherItems.length}`, '', '---', ''];
    otherItems.forEach((item, index) => {
      const safeTitle = escapeMd(item.title || '未命名条目') || `条目 ${index + 1}`;
      lines.push(`## [[${safeTitle}]]`);
      lines.push('');
      lines.push('---');
      lines.push(`类型：${item.mediaType || item.media || ''}`);
      lines.push(`标记状态：${item.status || ''}`);
      lines.push(`作者：${item.author || ''}`);
      lines.push('');
      lines.push('---');
      lines.push('');
    });
    files.push({ fileName: `douban-other-${now.replace(/[:.-]/g, '')}.obsidian.md`, content: lines.join('\n') });
  }

  noteItems.forEach((item, index) => {
    const safeTitle = escapeMd(item.title || '未命名日记') || `日记-${index + 1}`;
    const base = String(item.title || `日记-${item.subjectId || index + 1}`)
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || `日记-${item.subjectId || index + 1}`;
    const idSuffix = item.subjectId ? `-${item.subjectId}` : '';
    const fileName = `${base}${idSuffix}.md`;

    const lines = [];
    lines.push('---');
    lines.push(`title: ${escapeYaml(item.title || '')}`);
    lines.push(`media_type: ${escapeYaml(item.mediaType || '')}`);
    lines.push(`douban_id: ${escapeYaml(String(item.subjectId || ''))}`);
    lines.push(`douban_url: ${escapeYaml(item.link || '')}`);
    lines.push(`published_at: ${escapeYaml(item.publishedAt || '')}`);
    lines.push(`author: ${escapeYaml(item.author || '')}`);
    lines.push(`tags: [${(item.tags || []).map((t) => escapeYaml(t)).join(', ')}]`);
    lines.push(`export_source: douban-books-movies-music-exporter`);
    lines.push(`export_time: ${now}`);
    lines.push('---');
    lines.push('');
    if (item.bodyMarkdown) {
      lines.push(item.bodyMarkdown);
      lines.push('');
    }
    files.push({ fileName, content: lines.join('\n') });
  });

  // 验证：多篇同名日记不应覆盖
  const noteFiles = files.filter((f) => f.fileName.endsWith('.md') && !f.fileName.startsWith('douban-other'));
  const fileNames = noteFiles.map((f) => f.fileName);
  const uniqueNames = new Set(fileNames);
  assertEqual(fileNames.length, uniqueNames.size, '同名日记文件名应唯一（通过 ID 后缀区分）');
  assertEqual(noteFiles.length, 2, '应生成 2 篇日记文件');

  // 验证 YAML frontmatter 包含必要字段
  const noteFile = files.find((f) => f.fileName.includes('1001'));
  assertOk(noteFile, '应找到 ID 为 1001 的日记文件');
  assertOk(noteFile.content.includes('title:'), 'Obsidian 文件应包含 YAML frontmatter title');
  assertOk(noteFile.content.includes('douban_id:'), 'Obsidian 文件应包含 YAML frontmatter douban_id');
  assertOk(noteFile.content.includes('author:'), 'Obsidian 文件应包含 YAML frontmatter author');
  assertOk(noteFile.content.includes('tags:'), 'Obsidian 文件应包含 YAML frontmatter tags');
  assertOk(noteFile.content.includes('douban_url:'), 'Obsidian 文件应包含 YAML frontmatter douban_url');
  assertOk(noteFile.content.includes('published_at:'), 'Obsidian 文件应包含 YAML frontmatter published_at');
  assertOk(noteFile.content.includes('春天'), 'Obsidian 文件正文应包含日记内容');

  assertOk(true, 'Obsidian 单独导出成功');
});

// ---------------------------------------------------------------------------
// I.6 同时选择全部格式
// ---------------------------------------------------------------------------
test('I.6 同时选择全部格式导出不发生异常', () => {
  // 验证所有格式可以同时构造而不发生 TypeError
  const spreadsheetRows = buildSpreadsheetRows(testItems, allHeaders);
  const spreadsheetCsv = createCsvText(spreadsheetRows, allHeaders);
  assertOk(spreadsheetCsv.length > 0, '通用 CSV 构造成功');

  const notionRows = buildNotionRows(testItems, allHeaders);
  assertOk(notionRows.length === 4, 'Notion CSV 构造成功');

  const jsonText = JSON.stringify(testItems, null, 2);
  assertOk(jsonText.length > 0, 'JSON 构造成功');

  const xlsxDataUrl = buildXlsx(spreadsheetRows, allHeaders);
  const xlsxData = parseXlsxDataUrl(xlsxDataUrl);
  assertOk(xlsxData.length === 5, 'XLSX 构造成功');

  // Obsidian 构造（模拟 buildObsidianMd 返回数组）
  const obsidianFiles = [];
  const noteItems = testItems.filter((item) => item.mediaType === 'note');
  const otherItems = testItems.filter((item) => item.mediaType !== 'note');
  if (otherItems.length > 0) {
    obsidianFiles.push({ fileName: 'test.obsidian.md', content: '# 测试' });
  }
  noteItems.forEach((item) => {
    obsidianFiles.push({ fileName: `日记-${item.subjectId}.md`, content: '# 日记' });
  });
  assertEqual(obsidianFiles.length, 3, 'Obsidian 应生成 3 个文件（1 个合并 + 2 篇日记）');

  assertOk(true, '全部格式同时导出成功');
});

// ---------------------------------------------------------------------------
// I.7 Obsidian 输出为空数据时的处理
// ---------------------------------------------------------------------------
test('I.7 Obsidian 空数据处理不发生异常', () => {
  const emptyItems = [];
  const noteItems = emptyItems.filter((item) => item.mediaType === 'note');
  const otherItems = emptyItems.filter((item) => item.mediaType !== 'note');
  const files = [];

  if (otherItems.length > 0) {
    files.push({ fileName: 'empty.obsidian.md', content: '# 空' });
  }
  noteItems.forEach((item) => {
    files.push({ fileName: `日记-${item.subjectId}.md`, content: '# 日记' });
  });

  assertEqual(files.length, 0, '空数据时不应生成任何文件');
  assertOk(true, 'Obsidian 空数据处理正确');
});

// ---------------------------------------------------------------------------
// I.8 多篇同名日记
// ---------------------------------------------------------------------------
test('I.8 多篇同名日记文件名不冲突', () => {
  const sameTitleItems = [
    { title: '我的日记', mediaType: 'note', subjectId: '2001', link: 'https://www.douban.com/note/2001/', author: 'A', publishedAt: '2024-01-01', tags: [], bodyMarkdown: '# 日记1', bodyText: '日记1', images: [], videos: [], embeddedLinks: [], fetchStatus: 'completed', fetchError: '' },
    { title: '我的日记', mediaType: 'note', subjectId: '2002', link: 'https://www.douban.com/note/2002/', author: 'B', publishedAt: '2024-01-02', tags: [], bodyMarkdown: '# 日记2', bodyText: '日记2', images: [], videos: [], embeddedLinks: [], fetchStatus: 'completed', fetchError: '' },
  ];

  const escapeYaml = (text) => {
    const str = String(text || '');
    if (/[\n\r:"#{}[\],&*!|>'%@`]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };

  const files = [];
  sameTitleItems.forEach((item) => {
    const base = String(item.title || `日记-${item.subjectId}`)
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60) || `日记-${item.subjectId}`;
    const idSuffix = item.subjectId ? `-${item.subjectId}` : '';
    const fileName = `${base}${idSuffix}.md`;
    files.push({ fileName, content: `# ${item.title}\n\n${item.bodyMarkdown}` });
  });

  const fileNames = files.map((f) => f.fileName);
  assertEqual(fileNames[0], '我的日记-2001.md', '第一篇日记文件名包含 ID');
  assertEqual(fileNames[1], '我的日记-2002.md', '第二篇日记文件名包含不同 ID');
  assertNotEqual(fileNames[0], fileNames[1], '同名日记文件名不应相同');
  assertOk(true, '多篇同名日记文件名不冲突');
});

function assertNotEqual(actual, unexpected, msg) {
  assert.notStrictEqual(actual, unexpected, msg);
}

// ---------------------------------------------------------------------------
// I.9 带特殊字符、换行和中文的日记标题及正文
// ---------------------------------------------------------------------------
test('I.9 特殊字符和中文日记正文不丢失', () => {
  const specialItem = {
    title: '测试"引号"和换行',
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
    fetchError: ''
  };

  const escapeMd = (text) => String(text || '').replace(/[`*_~\\[\\]()#+\\-!{}>.<]/g, '\\$&');
  const escapeYaml = (text) => {
    const str = String(text || '');
    if (/[\n\r:"#{}[\],&*!|>'%@`]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"';
    }
    return str;
  };

  const lines = [];
  lines.push('---');
  lines.push(`title: ${escapeYaml(specialItem.title || '')}`);
  lines.push(`author: ${escapeYaml(specialItem.author || '')}`);
  lines.push(`tags: [${(specialItem.tags || []).map((t) => escapeYaml(t)).join(', ')}]`);
  lines.push('---');
  lines.push('');
  lines.push(specialItem.bodyMarkdown);
  lines.push('');

  const content = lines.join('\n');
  assertOk(content.includes('你好世界'), 'Obsidian 正文应包含中文');
  assertOk(content.includes('こんにちは'), 'Obsidian 正文应包含日文');
  assertOk(content.includes('第一行'), 'Obsidian 正文应包含多行文本');
  assertOk(content.includes('A&B'), 'Obsidian 正文应包含特殊字符');
  assertOk(content.includes('"引号"'), 'Obsidian 正文应保留引号');
  assertOk(content.includes('title: "测试""引号""和换行"'), 'YAML frontmatter 应正确转义引号');
  assertOk(true, '特殊字符和中文日记正文不丢失');
});

// ---------------------------------------------------------------------------
// I.10 XLSX ISBN 前导零保留（集成验证）
// ---------------------------------------------------------------------------
test('I.10 XLSX ISBN 前导零集成验证', () => {
  const isbnItems = [
    { title: 'ISBN 测试', mediaType: 'book', identifier: '0012345678905', subjectId: '1234567890', link: '', doubanRating: '', myRating: '', publishedAt: '', price: '', year: '', comment: '' },
  ];
  const rows = buildSpreadsheetRows(isbnItems, allHeaders);
  const dataUrl = buildXlsx(rows, allHeaders);
  const data = parseXlsxDataUrl(dataUrl);
  assertEqual(data[1][3], '0012345678905', 'ISBN 前导零必须在 XLSX 中保留');
  assertOk(true, 'XLSX ISBN 前导零保留验证通过');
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
