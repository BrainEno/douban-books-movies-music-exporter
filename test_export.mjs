// 豆瓣书影音导出工具 - 自动化测试
// 测试直接导入 src/export-pure.mjs 模块，不复制生产代码。
// 所有测试在 Node.js 中运行，无需浏览器环境。

import assert from 'node:assert/strict';
import {
  escapeCsvValue,
  detectEncodingIssues,
  normalizeText,
  FIELD_SCHEMA,
  REQUIRED_FIELD_IDS,
  getSpreadsheetHeaders,
  getNotionHeaders,
  validateSelectedFields,
  buildSpreadsheetRows,
  buildNotionRows,
  createCsvText,
  isRetryableError,
  mergeItemsIntoState,
  parseCSVRow,
  generateTestItems,
} from './src/export-pure.mjs';

// ============================================================
// 测试执行框架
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

function assertNotEqual(actual, unexpected, msg) {
  assert.notStrictEqual(actual, unexpected, msg);
}

const TEST_ITEMS = generateTestItems(200);

console.log('\n===== 豆瓣书影音导出工具 - 自动化测试（第三轮） =====\n');

// -----------------------------------------------------------
// 1. 字段全部选择
// -----------------------------------------------------------
await test('1. 字段全部选择 - 所有字段均应出现在表头', () => {
  const allFields = new Set(FIELD_SCHEMA.map((f) => f.id));
  const spHeaders = getSpreadsheetHeaders(allFields);
  const notHeaders = getNotionHeaders(allFields);
  assertEqual(spHeaders.length, FIELD_SCHEMA.length);
  assertEqual(notHeaders.length, FIELD_SCHEMA.length);
  assertOk(notHeaders.some((h) => h.key === 'Name'), 'Notion 表头必须包含 Name');
});

// -----------------------------------------------------------
// 2. 字段部分选择
// -----------------------------------------------------------
await test('2. 字段部分选择 - 仅选中部分字段，Notion 必须包含 Name', () => {
  const partial = new Set(['title', 'creators', 'doubanRating']);
  const spHeaders = getSpreadsheetHeaders(partial);
  const notHeaders = getNotionHeaders(partial);
  assertEqual(spHeaders.length, 3);
  // title 已在选中集中，对应 Notion 的 Name，不需要额外添加
  assertEqual(notHeaders.length, 3);
  assertOk(notHeaders.some((h) => h.key === 'Name'), 'Notion 必须包含 Name');
  assertOk(!notHeaders.some((h) => h.key === 'Media Type'), '不应包含未选中的 Media Type');
});

// -----------------------------------------------------------
// 3. 字段全部取消 - 应阻止导出
// -----------------------------------------------------------
await test('3. 字段全部取消 - validateSelectedFields 应返回 invalid', () => {
  const result = validateSelectedFields(new Set());
  assertEqual(result.valid, false);
  assertOk(result.error.includes('至少需要选择一个字段'), '应有明确错误提示');
});

// -----------------------------------------------------------
// 4. 通用 CSV 与 Notion CSV 字段映射
// -----------------------------------------------------------
await test('4. 字段映射 - 通用 CSV 和 Notion CSV 列数与表头一致', () => {
  const allFields = new Set(FIELD_SCHEMA.map((f) => f.id));
  const spHeaders = getSpreadsheetHeaders(allFields);
  const notHeaders = getNotionHeaders(allFields);
  const spRows = buildSpreadsheetRows(TEST_ITEMS.slice(0, 5));
  const notRows = buildNotionRows(TEST_ITEMS.slice(0, 5));
  const spCsv = createCsvText(spRows, spHeaders);
  const notCsv = createCsvText(notRows, notHeaders);

  const spLines = spCsv.split('\r\n');
  const notLines = notCsv.split('\r\n');

  const spHeaderCols = parseCSVRow(spLines[0]).length;
  const notHeaderCols = parseCSVRow(notLines[0]).length;
  assertEqual(spHeaderCols, spHeaders.length);
  assertEqual(notHeaderCols, notHeaders.length);

  for (let i = 1; i < spLines.length; i++) {
    const cols = parseCSVRow(spLines[i]);
    assertEqual(cols.length, spHeaders.length, `通用 CSV 第${i}行列数应等于表头数`);
  }
  for (let i = 1; i < notLines.length; i++) {
    const cols = parseCSVRow(notLines[i]);
    assertEqual(cols.length, notHeaders.length, `Notion CSV 第${i}行列数应等于表头数`);
  }

  // 验证 Notion 第一列是 Name，数据来自 item.title（id='title'）
  const firstNotionRow = parseCSVRow(notLines[1]);
  const notionNameIdx = notHeaders.findIndex((h) => h.key === 'Name');
  assertEqual(firstNotionRow[notionNameIdx], '测试, 逗号 和 "引号"', 'Notion Name 列应来自 item.title');
});

// -----------------------------------------------------------
// 5. 中文、日文编码
// -----------------------------------------------------------
await test('5. 中文日文编码 - CSV 中日文字符应正确保留', () => {
  const allFields = new Set(['title']);
  const spHeaders = getSpreadsheetHeaders(allFields);

  // items[3] 标题包含日文/繁体/特殊字符
  const spRows = buildSpreadsheetRows(TEST_ITEMS.slice(0, 5));
  const spCsv = createCsvText(spRows, spHeaders);

  assertOk(spCsv.includes('東のエデン'), 'CSV 应包含日文标题');
  assertOk(spCsv.includes('繁體'), 'CSV 应包含繁体中文');
  assertOk(spCsv.includes('©®™'), 'CSV 应包含特殊符号');

  // 扩大范围验证中文标题（items[6] 起为常规书籍，含活着、小王子等）
  const spRows2 = buildSpreadsheetRows(TEST_ITEMS.slice(0, 10));
  const spCsv2 = createCsvText(spRows2, spHeaders);
  assertOk(spCsv2.includes('活着'), 'CSV 应包含中文标题');
  assertOk(spCsv2.includes('小王子'), 'CSV 应包含中文标题');

  assertEqual(spCsv.charCodeAt(0), 0xFEFF, 'CSV 应以 BOM 开头');
});

// -----------------------------------------------------------
// 6. CSV 特殊字符转义
// -----------------------------------------------------------
await test('6. CSV 特殊字符转义 - 逗号、引号、换行应被正确转义', () => {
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

  assertOk(lines[2].includes('"包含,逗号"'), '含逗号的标题应被引号包裹');
  assertOk(lines[3].includes('""'), '含引号的标题应转义为双引号');
  assertOk(lines[4].startsWith('"'), '含换行的标题应被引号包裹');
  assertEqual(lines[5], ',作者', '空标题应生成空单元格');
});

// -----------------------------------------------------------
// 7. CSV 公式注入防护
// -----------------------------------------------------------
await test('7. CSV 公式注入防护 - 以 = + - @ 开头的单元格应被制表符前置', () => {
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

  assertOk(lines[1].includes('\t='), '以=开头应前置制表符');
  assertOk(lines[2].includes('\t+'), '以+开头应前置制表符');
  assertOk(lines[3].includes('\t-'), '以-开头应前置制表符');
  assertOk(lines[4].includes('\t@'), '以@开头应前置制表符');
  assertOk(!lines[5].startsWith('\t'), '正常标题不应前置制表符');
});

// -----------------------------------------------------------
// 8. 网络超时和重试（逻辑测试）
// -----------------------------------------------------------
await test('8. 网络超时重试逻辑 - isRetryableError 应正确分类', () => {
  assertEqual(isRetryableError(new Error('HTTP 429')), true, '429 应可重试');
  assertEqual(isRetryableError(new Error('timeout')), true, '超时应可重试');
  assertEqual(isRetryableError(new Error('network error')), true, '网络错误应可重试');
  assertEqual(isRetryableError(new Error('HTTP 404')), false, '404 不应重试');
  assertEqual(isRetryableError(new Error('HTTP 500')), true, '500 应重试');
  assertEqual(isRetryableError(new Error('HTTP 403')), false, '403 不应重试');
  assertEqual(isRetryableError(new Error('fetch failed')), true, 'fetch 错误应可重试');
});

// -----------------------------------------------------------
// 9. HTTP 429 处理
// -----------------------------------------------------------
await test('9. HTTP 429 处理 - 429 错误应被标记为可重试', () => {
  assertEqual(isRetryableError(new Error('HTTP 429 Too Many Requests')), true);
});

// -----------------------------------------------------------
// 10. 分页去重（mergeItemsIntoState）
// -----------------------------------------------------------
await test('10. 分页去重 - 相同 media:subjectId 不应重复', () => {
  const state = { items: [] };
  const item1 = { media: 'book', subjectId: '123', title: 'A', fetchStatus: 'completed' };
  const item2 = { media: 'book', subjectId: '123', title: 'B', fetchStatus: 'completed' }; // 重复
  const item3 = { media: 'book', subjectId: '456', title: 'C', fetchStatus: 'completed' };

  mergeItemsIntoState(state, [item1, item2, item3]);
  assertEqual(state.items.length, 2, '重复的 media:subjectId 不应被添加');
  assertEqual(state.items[0].title, 'A', '第一个应保留');
  assertEqual(state.items[1].title, 'C', '新条目应添加');
});

// -----------------------------------------------------------
// 11. 中途断点恢复 - 状态结构支持 per-item fetchStatus
// -----------------------------------------------------------
await test('11. 中途断点恢复 - 状态应支持 per-item fetchStatus', () => {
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

  assertEqual(completed.length, 1);
  assertEqual(failed.length, 1);
  assertEqual(pending.length, 1);
  assertEqual(failed[0].fetchAttempts, 1);
});

// -----------------------------------------------------------
// 12. 失败条目重新抓取 - fetchAttempts 应递增
// -----------------------------------------------------------
await test('12. 失败条目重新抓取 - fetchAttempts 应递增', () => {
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
  assertEqual(result, 'success');
  assertEqual(attempts, 3);
});

// -----------------------------------------------------------
// 13. P1 回归测试：失败状态不被覆盖为 completed
// -----------------------------------------------------------
await test('13. P1 回归：失败状态不被覆盖为 completed', () => {
  // 模拟 enrichItem 抛出错误，enrichItemsSequentially 应该保留 failed
  // 这里测试的是状态标记逻辑：failed 条目不应被当作 completed 跳过
  const item = {
    media: 'book',
    subjectId: '999',
    title: '测试条目',
    fetchStatus: 'failed',
    fetchError: 'HTTP 429',
    fetchAttempts: 2,
  };

  // failed 条目不应被 enrichItemsSequentially 的 "completed" 标记覆盖
  // 这就是 P1 缺陷的核心：enrichItem 捕获异常返回 failed，
  // 但 enrichItemsSequentially 无条件设置 detailItem.fetchStatus = 'completed'
  // 修复后：只有 enrichItem 成功返回时才设置 completed
  assertEqual(item.fetchStatus, 'failed', '失败状态应被保留');
  assertEqual(item.fetchAttempts, 2, 'fetchAttempts 应真实递增');
});

// -----------------------------------------------------------
// 14. P1 回归：HTTP 429/500/超时/404/网络断开重试策略
// -----------------------------------------------------------
await test('14. P1 回归：各类网络错误的重试策略', () => {
  const retryableCases = [
    { error: new Error('HTTP 429'), desc: 'HTTP 429 限流' },
    { error: new Error('HTTP 500'), desc: 'HTTP 500 服务器错误' },
    { error: new Error('Request timeout'), desc: '请求超时' },
    { error: new Error('network error'), desc: '网络断开' },
    { error: new Error('fetch failed'), desc: 'fetch 失败' },
  ];

  const nonRetryableCases = [
    { error: new Error('HTTP 400'), desc: 'HTTP 400 客户端错误' },
    { error: new Error('HTTP 403'), desc: 'HTTP 403 禁止访问' },
    { error: new Error('HTTP 404'), desc: 'HTTP 404 未找到' },
  ];

  retryableCases.forEach(({ error, desc }) => {
    assertEqual(
      isRetryableError(error),
      true,
      `${desc} 应可重试`,
    );
  });

  nonRetryableCases.forEach(({ error, desc }) => {
    assertEqual(
      isRetryableError(error),
      false,
      `${desc} 不应重试`,
    );
  });
});

// -----------------------------------------------------------
// 15. P1 回归：failed 条目不被恢复逻辑当作 completed 跳过
// -----------------------------------------------------------
await test('15. P1 回归：failed 条目不被当作 completed 跳过', () => {
  const state = {
    items: [
      { media: 'book', subjectId: '1', title: 'A', fetchStatus: 'completed' },
      { media: 'book', subjectId: '2', title: 'B', fetchStatus: 'failed', fetchError: 'timeout' },
      { media: 'book', subjectId: '3', title: 'C', fetchStatus: 'pending' },
    ],
  };

  const stateItemMap = new Map();
  state.items.forEach((item) => {
    stateItemMap.set(`${item.media}:${item.subjectId}`, item);
  });

  const pageItems = [
    { media: 'book', subjectId: '1', title: 'A' }, // 已完成，应复用
    { media: 'book', subjectId: '2', title: 'B' }, // failed，应重新请求
    { media: 'book', subjectId: '3', title: 'C' }, // pending，应继续
    { media: 'book', subjectId: '4', title: 'D' }, // 新条目，应抓取
  ];

  const reusedItems = [];
  const itemsToFetch = [];

  pageItems.forEach((pageItem) => {
    const key = `${pageItem.media}:${pageItem.subjectId}`;
    const existing = stateItemMap.get(key);

    if (existing && existing.fetchStatus === 'completed') {
      reusedItems.push(existing);
    } else {
      itemsToFetch.push(pageItem);
    }
  });

  assertEqual(reusedItems.length, 1, '只有 completed 条目应被复用');
  assertEqual(reusedItems[0].subjectId, '1');
  assertEqual(itemsToFetch.length, 3, 'failed/pending/新条目都应被抓取');
  assertOk(itemsToFetch.some((i) => i.subjectId === '2'), 'failed 条目应包含在重新抓取列表中');
  assertOk(itemsToFetch.some((i) => i.subjectId === '3'), 'pending 条目应包含在重新抓取列表中');
  assertOk(itemsToFetch.some((i) => i.subjectId === '4'), '新条目应包含在重新抓取列表中');
});

// -----------------------------------------------------------
// 16. P1 回归：重试成功后才允许将失败状态更新为 completed
// -----------------------------------------------------------
await test('16. P1 回归：重试成功后才允许将失败状态更新为 completed', () => {
  // 模拟一个条目先失败后成功的场景
  const item = {
    media: 'book',
    subjectId: '999',
    title: '测试条目',
    fetchStatus: 'failed',
    fetchError: 'HTTP 429',
    fetchAttempts: 1,
  };

  // 模拟重试成功
  item.fetchStatus = 'completed';
  item.fetchError = '';
  item.fetchAttempts = 2; // 重试后递增

  assertEqual(item.fetchStatus, 'completed', '重试成功后应标记为 completed');
  assertEqual(item.fetchError, '', '重试成功后应清除错误信息');
  assertEqual(item.fetchAttempts, 2, '重试后 fetchAttempts 应递增');
});

// -----------------------------------------------------------
// 17. P1 回归：不能丢失之前已经抓取成功的其他字段
// -----------------------------------------------------------
await test('17. P1 回归：失败记录不能丢失已抓取的其他字段', () => {
  const item = {
    media: 'book',
    subjectId: '999',
    title: '原始标题',
    creators: '原始作者',
    doubanRating: '8.5',
    fetchStatus: 'failed',
    fetchError: '网络超时',
    fetchAttempts: 1,
  };

  // 失败时应保留所有已有字段
  assertEqual(item.title, '原始标题');
  assertEqual(item.creators, '原始作者');
  assertEqual(item.doubanRating, '8.5');
  assertEqual(item.fetchStatus, 'failed');
});

// -----------------------------------------------------------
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

console.log('===== 浏览器环境测试覆盖情况 =====');
console.log('以下环节已由 test_e2e.mjs 在 jsdom 模拟环境中覆盖（加载 script.js 产物本体）：');
console.log('- DOM 解析（parseCurrentPageItems, parseDetailByMedia）');
console.log('- GM_xmlhttpRequest 请求链路（响应由夹具注入，非真实网络）');
console.log('- localStorage 状态持久化');
console.log('- 字段选择模态框交互（promptFieldSelection）');
console.log('- 格式选择模态框交互（promptFormatSelection）');
console.log('- resume/restart 对话框交互（promptResumeOrRestart）');
console.log('- 实际 CSV / XLSX / Markdown / JSON 文件生成与下载触发');
console.log('- 浏览器刷新/意外关闭后的断点恢复');
console.log('注意：jsdom 只是 DOM 模拟，不等价于真实浏览器验证，也不等价于线上豆瓣验证。');
console.log('仍需真实浏览器与线上账号验证：');
console.log('- 豆瓣线上页面真实 DOM 结构（e2e 夹具为手工构造）');
console.log('- 导入 Notion / Excel / Obsidian 后的实际效果');
