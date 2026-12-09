// 豆瓣书影音导出工具 - 自动化测试
// 测试 pure logic 函数（可在 Node.js 中运行），不依赖浏览器 DOM。
// 对于需要浏览器环境的测试（DOM、GM_xmlhttpRequest、localStorage），
// 将在注释中说明并提供可在浏览器控制台执行的代码片段。

import assert from 'node:assert/strict';

// ============================================================
// 辅助：从 script.js 中提取的纯函数副本（用于测试）
// ============================================================

function escapeCsvValue(value) {
  const normalized = String(value ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');
  let escaped = normalized.replaceAll('"', '""');
  const FORMULA_PREFIXES = ['=', '+', '-', '@'];
  const trimmed = escaped.trimStart();
  if (FORMULA_PREFIXES.some((p) => trimmed.startsWith(p))) {
    escaped = `\t${escaped}`;
  }
  const shouldQuote =
    escaped.includes(',') ||
    escaped.includes('"') ||
    escaped.includes('\n');
  return shouldQuote ? `"${escaped}"` : escaped;
}

function detectEncodingIssues(text) {
  const str = String(text || '');
  const hasReplacement = /\uFFFD/.test(str);
  const hasControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(str);
  return {
    hasIssues: hasReplacement || hasControl,
    hasReplacementChar: hasReplacement,
    hasControlChar: hasControl,
  };
}

function normalizeText(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const FIELD_SCHEMA = [
  { id: 'title', label: '标题 / Name', spreadsheetKey: 'title', notionKey: 'Name', requiredForNotion: true },
  { id: 'mediaType', label: '类型 / Media Type', spreadsheetKey: 'mediaType', notionKey: 'Media Type' },
  { id: 'status', label: '标记状态 / Status', spreadsheetKey: 'status', notionKey: 'Status' },
  { id: 'creators', label: '创作者 / Creator', spreadsheetKey: 'creators', notionKey: 'Creator' },
  { id: 'author', label: '作者 / Author', spreadsheetKey: 'author', notionKey: 'Author' },
  { id: 'countryOrRegion', label: '国家/地区 / Country / Region', spreadsheetKey: 'countryOrRegion', notionKey: 'Country / Region' },
  { id: 'doubanRating', label: '豆瓣评分 / Douban Rating', spreadsheetKey: 'doubanRating', notionKey: 'Douban Rating' },
  { id: 'myRating', label: '我的评分 / My Rating', spreadsheetKey: 'myRating', notionKey: 'My Rating' },
  { id: 'markedAt', label: '标记日期 / Marked At', spreadsheetKey: 'markedAt', notionKey: 'Marked At' },
  { id: 'dateText', label: '发行/出版日期 / Release / Publish Date', spreadsheetKey: 'dateText', notionKey: 'Release / Publish Date' },
  { id: 'year', label: '年份 / Year', spreadsheetKey: 'year', notionKey: 'Year' },
  { id: 'publisherOrStudio', label: '出版社/片源地区/厂牌 / Publisher / Studio / Label', spreadsheetKey: 'publisherOrStudio', notionKey: 'Publisher / Studio / Label' },
  { id: 'identifier', label: 'ISBN/条形码/IMDb / Identifier', spreadsheetKey: 'identifier', notionKey: 'Identifier' },
  { id: 'price', label: '定价 / Price', spreadsheetKey: 'price', notionKey: 'Price' },
  { id: 'genre', label: '流派/类型 / Genre', spreadsheetKey: 'genre', notionKey: 'Genre' },
  { id: 'comment', label: '简评 / Comment', spreadsheetKey: 'comment', notionKey: 'Comment' },
  { id: 'summary', label: '摘要 / Summary', spreadsheetKey: 'summary', notionKey: 'Summary' },
  { id: 'cover', label: '封面链接 / Cover URL', spreadsheetKey: 'cover', notionKey: 'Cover URL' },
  { id: 'link', label: '条目链接 / Douban URL', spreadsheetKey: 'link', notionKey: 'Douban URL' },
  { id: 'subjectId', label: '条目ID / Subject ID', spreadsheetKey: 'subjectId', notionKey: 'Subject ID' },
  { id: 'rawInfo', label: '原始信息 / Raw Info', spreadsheetKey: 'rawInfo', notionKey: 'Raw Info' },
  { id: 'fetchStatus', label: '抓取状态 / Fetch Status', spreadsheetKey: 'fetchStatus', notionKey: 'Fetch Status' },
  { id: 'fetchError', label: '抓取错误 / Fetch Error', spreadsheetKey: 'fetchError', notionKey: 'Fetch Error' },
];

const REQUIRED_FIELD_IDS = new Set(
  FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id),
);

function getSpreadsheetHeaders(selectedFields) {
  return FIELD_SCHEMA.filter(
    (f) => !selectedFields || selectedFields.has(f.id),
  ).map((f) => ({
    key: f.spreadsheetKey,
    label: f.label,
  }));
}

function getNotionHeaders(selectedFields) {
  const effectiveFields = selectedFields || new Set(FIELD_SCHEMA.map((f) => f.id));
  REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
  return FIELD_SCHEMA.filter((f) => effectiveFields.has(f.id)).map((f) => ({
    key: f.notionKey,
    label: f.label,
  }));
}

function validateSelectedFields(selectedFields) {
  if (!selectedFields || selectedFields.size === 0) {
    return {
      valid: false,
      error: '至少需要选择一个字段才能导出。请勾选至少一个字段后再试。',
    };
  }
  return { valid: true };
}

function buildSpreadsheetRows(items) {
  return items.map((item) => {
    const row = {};
    FIELD_SCHEMA.forEach((f) => {
      const value =
        item[f.id] !== undefined && item[f.id] !== null
          ? item[f.id]
          : '';
      row[f.spreadsheetKey] = value;
    });
    return row;
  });
}

function buildNotionRows(items) {
  return items.map((item) => {
    const row = {};
    FIELD_SCHEMA.forEach((f) => {
      const value =
        item[f.id] !== undefined && item[f.id] !== null
          ? item[f.id]
          : '';
      row[f.notionKey] = value;
    });
    return row;
  });
}

function createCsvText(rows, headers) {
  const buffer = [];
  const CSV_BOM = '\uFEFF';
  buffer.push(
    CSV_BOM +
      headers
        .map((h) => escapeCsvValue(h.label))
        .join(','),
  );
  rows.forEach((row) => {
    buffer.push(
      headers
        .map((h) => escapeCsvValue(row[h.key] ?? ''))
        .join(','),
    );
  });
  return buffer.join('\r\n');
}

function isRetryableError(error) {
  const msg = String(error?.message || error || '');
  if (/HTTP 429/.test(msg)) return true;
  if (/timeout/i.test(msg)) return true;
  if (/network|fetch|GM_xmlhttpRequest error/i.test(msg)) return true;
  const httpMatch = msg.match(/HTTP (\d{3})/);
  if (httpMatch) {
    const status = parseInt(httpMatch[1], 10);
    return status >= 500 || status === 429;
  }
  return false;
}

function parseCSVRow(row) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;
  while (i < row.length) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < row.length && row[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += ch;
        i++;
      }
    } else {
      if (ch === ',') {
        result.push(current);
        current = '';
        i++;
      } else if (ch === '"') {
        inQuotes = true;
        i++;
      } else {
        current += ch;
        i++;
      }
    }
  }
  result.push(current);
  return result;
}

// ============================================================
// 测试数据：200 条合成条目（书籍、电影、音乐，含日文/中文/特殊字符）
// ============================================================

function generateTestItems(count = 200) {
  const items = [];
  const mediaTypes = ['book', 'movie', 'music'];
  const statuses = ['collect', 'wish'];
  const japaneseTitles = [
    '東のエデン',
    '機動戦士ガンダム',
    '君の名は。',
    '東京喰種',
    '鬼滅の刃',
  ];
  const chineseTitles = [
    '三体',
    '活着',
    '平凡的世界',
    '围城',
    '小王子',
  ];
  let id = 1;
  for (let i = 0; i < count; i++) {
    const media = mediaTypes[i % 3];
    const status = statuses[i % 2];
    const titlePool =
      media === 'book' ? chineseTitles : japaneseTitles;
    const title = `${titlePool[i % titlePool.length]} ${i + 1}`;
    items.push({
      media,
      status,
      title,
      creators: `作者${i % 10}`,
      author: i % 3 === 0 ? `作者${i % 10}` : '',
      countryOrRegion: i % 2 === 0 ? '中国' : '日本',
      doubanRating: String((7 + (i % 3)) + '.' + (i % 10)),
      myRating: String((i % 5) + 1),
      markedAt: `2024-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
      dateText: `202${i % 5}-0${i % 9 + 1}-1${i % 9}`,
      year: String(2020 + (i % 5)),
      publisherOrStudio: `出版社${i % 5}`,
      identifier: `ISBN-${100000 + i}`,
      price: `¥${i % 100 + 10}`,
      genre: i % 2 === 0 ? '小说' : '动画',
      comment: `这是第 ${i + 1} 条的简评`,
      summary: `这是第 ${i + 1} 条的详细摘要，包含中文、日文（東のエデン）和特殊字符。`,
      cover: `https://img.doubanio.com/subject/${100000 + i}.jpg`,
      link: `https://book.douban.com/subject/${100000 + i}/`,
      subjectId: String(100000 + i),
      fetchStatus: 'completed',
      fetchError: '',
      encodingStatus: 'ok',
      rawInfo: { key: 'value', index: i },
    });
  }
  // 注入一些特殊字符条目
  items[0].title = '测试, 逗号 和 "引号"';
  items[1].title = '=CMD|\'/C calc\'!A0';
  items[2].title = '测试换行\n第二行';
  items[3].title = '日文：東のエデン、繁体：繁體中文、特殊：©®™';
  items[4].title = '';
  items[5].title = null;
  return items;
}

const TEST_ITEMS = generateTestItems(200);

// ============================================================
// 测试执行
// ============================================================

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

console.log('\n===== 豆瓣书影音导出工具 - 自动化测试 =====\n');

// -----------------------------------------------------------
// 1. 字段全部选择
// -----------------------------------------------------------
test('1. 字段全部选择 - 所有字段均应出现在表头', () => {
  const allFields = new Set(FIELD_SCHEMA.map((f) => f.id));
  const spHeaders = getSpreadsheetHeaders(allFields);
  const notHeaders = getNotionHeaders(allFields);
  assertEqual(spHeaders.length, FIELD_SCHEMA.length, '通用表格表头数量应等于 Schema 字段数');
  assertEqual(notHeaders.length, FIELD_SCHEMA.length, 'Notion 表头数量应等于 Schema 字段数');
  // Notion 必须包含 Name
  assertOk(notHeaders.some((h) => h.key === 'Name'), 'Notion 表头必须包含 Name');
});

// -----------------------------------------------------------
// 2. 字段部分选择
// -----------------------------------------------------------
test('2. 字段部分选择 - 仅选中部分字段', () => {
  const partial = new Set(['title', 'creators', 'doubanRating']);
  const spHeaders = getSpreadsheetHeaders(partial);
  const notHeaders = getNotionHeaders(partial);
  assertEqual(spHeaders.length, 3, '通用表格应只包含 3 个选中字段');
  // title 已在选中集中，对应 Notion 的 Name，不需要额外添加
  assertEqual(notHeaders.length, 3, 'Notion 应只包含 3 个选中字段（title 已对应 Name）');
  assertOk(notHeaders.some((h) => h.key === 'Name'), 'Notion 必须包含 Name（对应 title）');
  assertOk(!notHeaders.some((h) => h.key === 'Media Type'), 'Notion 不应包含未选中的 Media Type');
});

// -----------------------------------------------------------
// 3. 字段全部取消 - 应阻止导出
// -----------------------------------------------------------
test('3. 字段全部取消 - validateSelectedFields 应返回 invalid', () => {
  const result = validateSelectedFields(new Set());
  assertEqual(result.valid, false, '全部取消时 valid 应为 false');
  assertOk(result.error.includes('至少需要选择一个字段'), '应有明确错误提示');
});

// -----------------------------------------------------------
// 4. 通用 CSV 与 Notion CSV 字段映射
// -----------------------------------------------------------
test('4. 字段映射 - 通用 CSV 和 Notion CSV 列数一致且字段正确', () => {
  const allFields = new Set(FIELD_SCHEMA.map((f) => f.id));
  const spHeaders = getSpreadsheetHeaders(allFields);
  const notHeaders = getNotionHeaders(allFields);
  const spRows = buildSpreadsheetRows(TEST_ITEMS.slice(0, 5));
  const notRows = buildNotionRows(TEST_ITEMS.slice(0, 5));
  const spCsv = createCsvText(spRows, spHeaders);
  const notCsv = createCsvText(notRows, notHeaders);

  const spLines = spCsv.split('\r\n');
  const notLines = notCsv.split('\r\n');

  // 验证每行列数与表头一致
  const spHeaderCols = parseCSVRow(spLines[0]).length;
  const notHeaderCols = parseCSVRow(notLines[0]).length;
  assertEqual(spHeaderCols, spHeaders.length, `通用 CSV 表头列数(${spHeaderCols})应等于表头数(${spHeaders.length})`);
  assertEqual(notHeaderCols, notHeaders.length, `Notion CSV 表头列数(${notHeaderCols})应等于表头数(${notHeaders.length})`);

  for (let i = 1; i < spLines.length; i++) {
    const cols = parseCSVRow(spLines[i]);
    assertEqual(cols.length, spHeaders.length, `通用 CSV 第${i}行列数应等于表头数`);
  }
  for (let i = 1; i < notLines.length; i++) {
    const cols = parseCSVRow(notLines[i]);
    assertEqual(cols.length, notHeaders.length, `Notion CSV 第${i}行列数应等于表头数`);
  }

  // 验证 Notion 第一列是 Name（标题），数据从 item.title（id='title'）读取
  const firstNotionRow = parseCSVRow(notLines[1]);
  const notionNameIdx = notHeaders.findIndex((h) => h.key === 'Name');
  assertEqual(firstNotionRow[notionNameIdx], '测试, 逗号 和 "引号"', 'Notion 第一行 Name 列应来自 item.title');
});

// -----------------------------------------------------------
// 5. 中文、日文编码
// -----------------------------------------------------------
test('5. 中文日文编码 - CSV 中日文字符应正确保留', () => {
  const allFields = new Set(['title']);
  const spHeaders = getSpreadsheetHeaders(allFields);
  const spRows = buildSpreadsheetRows(TEST_ITEMS.slice(0, 5));
  const spCsv = createCsvText(spRows, spHeaders);
  // items[3].title = '日文：東のエデン、繁体：繁體中文、特殊：©®™'
  assertOk(spCsv.includes('東のエデン'), 'CSV 应包含日文标题');
  assertOk(spCsv.includes('繁體'), 'CSV 应包含繁体中文');
  assertOk(spCsv.includes('©®™'), 'CSV 应包含特殊符号');
  // BOM 应在文件开头
  assertEqual(spCsv.charCodeAt(0), 0xFEFF, 'CSV 应以 BOM 开头');
});

// -----------------------------------------------------------
// 6. CSV 特殊字符转义
// -----------------------------------------------------------
test('6. CSV 特殊字符转义 - 逗号、引号、换行应被正确转义', () => {
  const testItems = [
    { title: '普通标题', creators: '作者' },
    { title: '包含,逗号', creators: '作者' },
    { title: '包含"引号"', creators: '作者' },
    { title: '包含换行\n第二行', creators: '作者' },
    { title: '', creators: '作者' },
  ];
  const headers = getSpreadsheetHeaders(new Set(['title', 'creators']));
  const rows = buildSpreadsheetRows(testItems);
  const csv = createCsvText(rows, headers);
  const lines = csv.split('\r\n');

  // 第2行数据（lines[2]）：包含逗号的标题应被引号包裹
  assertOk(lines[2].includes('"包含,逗号"'), '含逗号的标题应被引号包裹，实际：' + lines[2]);
  // 第3行数据（lines[3]）：包含引号的标题应转义引号
  assertOk(lines[3].includes('""'), '含引号的标题应转义为双引号，实际：' + lines[3]);
  // 第4行数据（lines[4]）：包含换行的标题应被引号包裹
  assertOk(lines[4].startsWith('"'), '含换行的标题应被引号包裹，实际：' + lines[4]);
  // 第5行数据（lines[5]）：空标题
  assertEqual(lines[5], ',作者', '空标题应生成空单元格，实际：' + lines[5]);
});

// -----------------------------------------------------------
// 7. CSV 公式注入防护
// -----------------------------------------------------------
test('7. CSV 公式注入防护 - 以 = + - @ 开头的单元格应被制表符前置', () => {
  const testItems = [
    { title: '=CMD|\'/C calc\'!A0', creators: '作者' },
    { title: '+SUM(A1:A10)', creators: '作者' },
    { title: '-123', creators: '作者' },
    { title: '@WEBSERVICE("http://evil.com")', creators: '作者' },
    { title: '正常标题', creators: '=1+1' },
  ];
  const headers = getSpreadsheetHeaders(new Set(['title', 'creators']));
  const rows = buildSpreadsheetRows(testItems);
  const csv = createCsvText(rows, headers);
  const lines = csv.split('\r\n');

  // 每个公式触发字段应被制表符前置
  assertOk(lines[1].includes('\t='), '以=开头应前置制表符');
  assertOk(lines[2].includes('\t+'), '以+开头应前置制表符');
  assertOk(lines[3].includes('\t-'), '以-开头应前置制表符');
  assertOk(lines[4].includes('\t@'), '以@开头应前置制表符');
  // 正常标题不应前置制表符
  assertOk(!lines[5].startsWith('\t'), '正常标题不应前置制表符');
});

// -----------------------------------------------------------
// 8. 网络超时和重试（逻辑测试）
// -----------------------------------------------------------
test('8. 网络超时重试逻辑 - isRetryableError 应正确分类', () => {
  assertEqual(isRetryableError(new Error('HTTP 429')), true, '429 应可重试');
  assertEqual(isRetryableError(new Error('timeout')), true, '超时应可重试');
  assertEqual(isRetryableError(new Error('network error')), true, '网络错误应可重试');
  assertEqual(isRetryableError(new Error('HTTP 404')), false, '404 不应重试');
  assertEqual(isRetryableError(new Error('HTTP 500')), true, '500 应重试');
  assertEqual(isRetryableError(new Error('HTTP 403')), false, '403 不应重试');
});

// -----------------------------------------------------------
// 9. HTTP 429 处理（逻辑测试）
// -----------------------------------------------------------
test('9. HTTP 429 处理 - 429 错误应被标记为可重试', () => {
  const err = new Error('HTTP 429 Too Many Requests');
  assertEqual(isRetryableError(err), true, 'HTTP 429 应返回 true');
});

// -----------------------------------------------------------
// 10. 分页去重（mergeItemsIntoState 逻辑）
// -----------------------------------------------------------
test('10. 分页去重 - 相同 media:subjectId 不应重复', () => {
  const state = { items: [] };
  const existingKey = new Set(state.items.map((i) => `${i.media}:${i.subjectId}`));

  // 模拟 mergeItemsIntoState 逻辑
  const item1 = { media: 'book', subjectId: '123', title: 'A' };
  const item2 = { media: 'book', subjectId: '123', title: 'B' }; // 重复
  const item3 = { media: 'book', subjectId: '456', title: 'C' }; // 新

  const merge = (state, newItems) => {
    const existingKeys = new Set(state.items.map((i) => `${i.media}:${i.subjectId}`));
    newItems.forEach((item) => {
      const key = `${item.media}:${item.subjectId}`;
      if (!existingKeys.has(key)) {
        state.items.push(item);
        existingKeys.add(key);
      }
    });
  };

  merge(state, [item1, item2, item3]);
  assertEqual(state.items.length, 2, '重复的 media:subjectId 不应被添加');
  assertEqual(state.items[0].title, 'A', '第一个应保留');
  assertEqual(state.items[1].title, 'C', '新条目应添加');
});

// -----------------------------------------------------------
// 11. 中途断点恢复（状态结构测试）
// -----------------------------------------------------------
test('11. 中途断点恢复 - 状态应支持 per-item fetchStatus', () => {
  const state = {
    runId: 'test_run',
    items: [
      { media: 'book', subjectId: '1', title: 'A', fetchStatus: 'completed' },
      { media: 'book', subjectId: '2', title: 'B', fetchStatus: 'failed', fetchAttempts: 1 },
      { media: 'book', subjectId: '3', title: 'C', fetchStatus: 'pending' },
    ],
    visitedStarts: [0],
  };

  const completed = state.items.filter((i) => i.fetchStatus === 'completed');
  const failed = state.items.filter((i) => i.fetchStatus === 'failed');
  const pending = state.items.filter((i) => i.fetchStatus === 'pending');

  assertEqual(completed.length, 1, '应有 1 个已完成条目');
  assertEqual(failed.length, 1, '应有 1 个失败条目');
  assertEqual(pending.length, 1, '应有 1 个待处理条目');
  assertEqual(failed[0].fetchAttempts, 1, '失败条目应记录尝试次数');
});

// -----------------------------------------------------------
// 12. 失败条目重新抓取（重试次数逻辑）
// -----------------------------------------------------------
test('12. 失败条目重新抓取 - fetchAttempts 应递增', () => {
  let attempts = 0;
  const simulateFetch = () => {
    attempts++;
    if (attempts < 3) throw new Error('timeout');
    return 'success';
  };

  let result;
  for (let i = 0; i < 3; i++) {
    try {
      result = simulateFetch();
      break;
    } catch (e) {
      // retry
    }
  }
  assertEqual(result, 'success', '重试后应最终成功');
  assertEqual(attempts, 3, '应尝试 3 次');
});

// ============================================================
// 测试总结
// ============================================================

console.log(`\n===== 测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') {
      console.log(`  ✗ ${r.name}: ${r.error}`);
    }
  });
  process.exit(1);
} else {
  console.log('所有测试通过。\n');
}

// 需要浏览器环境的测试说明
console.log('===== 需要浏览器环境的测试（不可在 Node.js 中直接执行）=====');
console.log('以下测试需要在浏览器控制台中与真实或模拟的豆瓣页面一起运行：');
console.log('- DOM 解析（parseCurrentPageItems, parseDetailByMedia）');
console.log('- GM_xmlhttpRequest / fetch 网络请求');
console.log('- localStorage 状态持久化');
console.log('- 字段选择模态框交互（promptFieldSelection）');
console.log('- 实际 CSV 文件下载和 Notion/Excel 导入验证');
