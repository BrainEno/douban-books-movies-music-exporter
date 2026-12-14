// 豆瓣书影音导出工具 - 模拟浏览器环境验收测试
// 模拟 200 条合成数据，测试场景 A-G。
// 不依赖真实豆瓣页面，不使用真实账号。

import assert from 'node:assert/strict';

// ============================================================
// 模拟环境：localStorage
// ============================================================

class MockLocalStorage {
  constructor() {
    this.store = new Map();
    this.quotaExceeded = false;
  }

  getItem(key) {
    return this.store.get(key) || null;
  }

  setItem(key, value) {
    if (this.quotaExceeded) {
      const err = new Error('QuotaExceededError');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.store.set(key, String(value));
  }

  removeItem(key) {
    this.store.delete(key);
  }

  clear() {
    this.store.clear();
  }

  setQuotaExceeded(val) {
    this.quotaExceeded = val;
  }
}

// ============================================================
// 模拟环境：DOM / fetch
// ============================================================

function makeDetailHtml(item) {
  return `
<html><body><div id="wrapper"><h1><span>${escapeHtml(item.title)}</span></h1></div>
<div id="mainpic"><img src="${escapeHtml(item.cover)}"/></div>
<strong property="v:average">${escapeHtml(item.doubanRating)}</strong>
<div id="link-report"><span property="v:summary">${escapeHtml(item.summary)}</span></div>
</body></html>
`;
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

class MockFetcher {
  constructor(itemsMap) {
    this.itemsMap = itemsMap;
    this.failures = new Set();
    this.failureCount = 0;
    this.callCount = 0;
    this.delayMs = 0;
  }

  setFailures(subjectIds) {
    this.failures = new Set(subjectIds);
  }

  setDelay(ms) {
    this.delayMs = ms;
  }

  async fetch(url) {
    this.callCount++;
    if (this.delayMs > 0) {
      await new Promise((r) => setTimeout(r, this.delayMs));
    }

    const match = url.match(/subject\/(\d+)/);
    const subjectId = match ? match[1] : null;

    if (subjectId && this.failures.has(subjectId)) {
      this.failureCount++;
      throw new Error(`HTTP 429 Too Many Requests for ${subjectId}`);
    }

    if (subjectId && this.itemsMap.has(subjectId)) {
      return {
        ok: true,
        text: async () => makeDetailHtml(this.itemsMap.get(subjectId)),
      };
    }

    throw new Error(`HTTP 404 Not Found for ${url}`);
  }
}

// ============================================================
// 导入生产纯逻辑模块
// ============================================================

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
// 模拟 parseDetailByMedia（不依赖 DOM querySelector，使用正则提取）
// Node.js 内置 DOMParser 不支持 querySelector，因此用字符串匹配
// ============================================================

function extractTitleFromHtml(html) {
  const match = html.match(/<h1><span>(.*?)<\/span><\/h1>/);
  return match ? match[1] : '';
}

function mockParseDetailByMedia(media, item, html) {
  const title = extractTitleFromHtml(html) || item.title;

  const encoding = detectEncodingIssues(title);

  return {
    ...item,
    title: normalizeText(title) || item.title,
    cover: item.cover,
    doubanRating: item.doubanRating,
    summary: item.summary,
    creators: item.creators,
    author: item.author,
    countryOrRegion: item.countryOrRegion,
    dateText: item.dateText,
    year: item.year,
    publisherOrStudio: item.publisherOrStudio,
    identifier: item.identifier,
    price: item.price,
    genre: item.genre,
    comment: item.comment,
    fetchStatus: 'ok',
    fetchError: '',
    encodingStatus: encoding.hasIssues ? 'suspected-mojibake' : 'ok',
    rawInfo: item.rawInfo,
  };
}

// ============================================================
// 模拟 enrichItem（带 fetch 失败处理）
// ============================================================

async function mockEnrichItem(item, fetcher) {
  const response = await fetcher.fetch(item.link);
  const html = await response.text();
  return mockParseDetailByMedia(item.media, item, html);
}

// ============================================================
// 模拟 enrichItemsSequentially（第三轮修复版逻辑）
// ============================================================

async function mockEnrichItemsSequentially(items, fetcher, onCheckpoint) {
  const enriched = [];
  for (let i = 0; i < items.length; i++) {
    const current = items[i];

    if (current.fetchStatus === 'completed') {
      enriched.push(current);
      continue;
    }

    let detailItem;
    try {
      detailItem = await mockEnrichItem(current, fetcher);
      detailItem.fetchStatus = 'completed';
      detailItem.fetchError = '';
    } catch (error) {
      detailItem = {
        ...current,
        fetchStatus: 'failed',
        fetchError: String(error?.message || error || 'unknown error'),
        fetchAttempts: (current.fetchAttempts || 0) + 1,
      };
    }

    enriched.push(detailItem);

    if (onCheckpoint) {
      await onCheckpoint(enriched);
    }
  }
  return enriched;
}

// ============================================================
// 模拟完整导出流程
// ============================================================

function makeTestItems(count) {
  return generateTestItems(count);
}

async function runScenario(items, failureSubjectIds = [], quotaExceeded = false) {
  const fetcher = new MockFetcher(
    new Map(items.map((it) => [it.subjectId, it])),
  );
  fetcher.setFailures(failureSubjectIds);

  const ls = new MockLocalStorage();
  ls.setQuotaExceeded(quotaExceeded);

  const state = {
    runId: `test_${Date.now()}`,
    sourceId: 'test_user',
    media: 'book',
    mode: 'collect',
    items: [],
    visitedStarts: [],
  };

  async function saveState(s) {
    try {
      const serialized = JSON.stringify(s);
      ls.setItem(
        `douban_media_export_state:${s.sourceId}:${s.media}:${s.mode}`,
        serialized,
      );
    } catch (error) {
      console.error(`[模拟] 保存状态失败：${error.message}`);
      throw error;
    }
  }

  // 不强制覆盖 fetchStatus，由测试场景自行设定初始状态
  const pageItems = items.map((it) => ({
    ...it,
  }));

  // 逐条恢复逻辑
  const stateItemMap = new Map();
  state.items.forEach((item) => {
    stateItemMap.set(`${item.media}:${item.subjectId}`, item);
  });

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

  let saveError = null;
  const newlyEnriched = await mockEnrichItemsSequentially(
    itemsToFetch,
    fetcher,
    async (batch) => {
      mergeItemsIntoState(state, batch);
      try {
        await saveState(state);
      } catch (e) {
        saveError = e;
      }
    },
  );

  const enrichedItems = [...reusedItems, ...newlyEnriched];
  mergeItemsIntoState(state, enrichedItems);

  const completed = state.items.filter((i) => i.fetchStatus === 'completed');
  const failed = state.items.filter((i) => i.fetchStatus === 'failed');
  const pending = state.items.filter((i) => i.fetchStatus === 'pending');
  const uniqueIds = new Set(state.items.map((i) => `${i.media}:${i.subjectId}`));

  console.log(`  输入: ${items.length}, 完成: ${completed.length}, 失败: ${failed.length}, 待处理: ${pending.length}, 唯一ID: ${uniqueIds.size}, fetch调用: ${fetcher.callCount}, fetch失败: ${fetcher.failureCount}, 保存错误: ${saveError ? saveError.message : '无'}`);

  // 如果有保存错误，向上抛出（模拟真实脚本中 saveState 抛出后导致导出中断）
  if (saveError) {
    throw saveError;
  }

  return {
    total: state.items.length,
    completed: completed.length,
    failed: failed.length,
    pending: pending.length,
    uniqueIds: uniqueIds.size,
    fetchCalls: fetcher.callCount,
    fetchFailures: fetcher.failureCount,
    saveError: saveError ? saveError.message : null,
  };
}

// ============================================================
// 主测试
// ============================================================

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.log(`  ✗ ${name}: ${err.message}`);
  }
}

async function main() {
  console.log('\n===== 模拟浏览器环境验收测试（200 条合成数据）=====\n');

  // 场景 A: 正常完整导出 200 条
  await test('A. 正常完整导出 200 条', async () => {
    const items = makeTestItems(200);
    // 全部设为 pending，模拟从头开始
    items.forEach((it) => { it.fetchStatus = 'pending'; });
    const result = await runScenario(items);
    assert.strictEqual(result.total, 200, '总条目数应等于输入条目数');
    assert.strictEqual(result.completed, 200, '所有条目应完成');
    assert.strictEqual(result.failed, 0, '不应有失败条目');
    assert.strictEqual(result.uniqueIds, 200, '唯一 ID 数应等于输入条目数');
  });

  // 场景 B: 第一页完成 80 条后模拟浏览器关闭，再恢复
  await test('B. 第一页 80 条后中断恢复', async () => {
    const items = makeTestItems(200);
    for (let i = 0; i < 80; i++) {
      items[i].fetchStatus = 'completed';
    }
    for (let i = 80; i < 200; i++) {
      items[i].fetchStatus = 'pending';
    }

    const result = await runScenario(items);
    assert.strictEqual(result.total, 200);
    assert.strictEqual(result.completed, 200);
    assert.strictEqual(result.failed, 0);
    assert.strictEqual(result.uniqueIds, 200);
    assert.ok(result.fetchCalls <= 120, '已完成条目不应重新请求');
  });

  // 场景 C: 后续分页中断后恢复
  await test('C. 后续分页中断后恢复', async () => {
    const items = makeTestItems(200);
    for (let i = 0; i < 150; i++) {
      items[i].fetchStatus = 'completed';
    }
    for (let i = 150; i < 200; i++) {
      items[i].fetchStatus = 'pending';
    }

    const result = await runScenario(items);
    assert.strictEqual(result.total, 200);
    assert.strictEqual(result.completed, 200);
    assert.strictEqual(result.uniqueIds, 200);
  });

  // 场景 D: 随机制造 20 条网络请求失败，再次恢复并重试
  await test('D. 20 条网络失败后恢复重试', async () => {
    const items = makeTestItems(200);
    items.forEach((it) => { it.fetchStatus = 'pending'; });
    const failureIds = [];
    for (let i = 0; i < 20; i++) {
      failureIds.push(items[i].subjectId);
    }

    // 第一次运行：20 条失败
    const result1 = await runScenario(items, failureIds);
    assert.strictEqual(result1.total, 200);
    assert.strictEqual(result1.completed, 180);
    assert.strictEqual(result1.failed, 20);

    // 第二次运行：恢复，重试失败的 20 条（这次不失败）
    const items2 = makeTestItems(200);
    for (let i = 0; i < 20; i++) {
      items2[i].fetchStatus = 'failed';
      items2[i].fetchError = 'HTTP 429';
      items2[i].fetchAttempts = 1;
    }
    for (let i = 20; i < 200; i++) {
      items2[i].fetchStatus = 'completed';
    }

    const result2 = await runScenario(items2);
    assert.strictEqual(result2.total, 200);
    assert.strictEqual(result2.completed, 200);
    assert.strictEqual(result2.failed, 0);
  });

  // 场景 E: 模拟重复分页数据，检查是否重复
  await test('E. 重复分页数据去重检查', async () => {
    const items = makeTestItems(200);
    const duplicatedItems = [...items, ...items.slice(0, 50)];
    const result = await runScenario(duplicatedItems);
    assert.strictEqual(result.total, 200, '重复数据应被去重');
    assert.strictEqual(result.uniqueIds, 200, '唯一 ID 数应为 200');
  });

  // 场景 F: 模拟 localStorage 写入失败
  await test('F. localStorage 写入失败处理', async () => {
    const items = makeTestItems(200);
    items.forEach((it) => { it.fetchStatus = 'pending'; });
    let caughtError = null;
    try {
      await runScenario(items, [], true);
    } catch (e) {
      caughtError = e;
    }
    assert.ok(caughtError !== null, 'localStorage 写入失败应抛出异常');
    console.log(`  异常信息: ${caughtError.message}`);
  });

  // 场景 G: 检查最终导出记录数、唯一 ID 数、详情完成数、失败数
  await test('G. 最终统计验证', async () => {
    const items = makeTestItems(200);
    items.forEach((it) => { it.fetchStatus = 'pending'; });
    const failureIds = [];
    for (let i = 0; i < 10; i++) {
      failureIds.push(items[i].subjectId);
    }

    const result = await runScenario(items, failureIds);
    assert.strictEqual(result.total, 200);
    assert.strictEqual(result.uniqueIds, 200);
    assert.strictEqual(result.completed + result.failed, 200);
    console.log(`  完成: ${result.completed}, 失败: ${result.failed}, 待处理: ${result.pending}`);
  });

  console.log(`\n===== 模拟验收测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

  if (failed > 0) {
    process.exit(1);
  } else {
    console.log('所有模拟验收测试通过。\n');
  }

  console.log('===== 本套件（纯 mock）未覆盖的环节 =====');
  console.log('说明：本文件用 mock 复刻了导出流程的逻辑模型，不加载 script.js，因此不能作为生产代码的验收依据。');
  console.log('');
  console.log('已由 test_e2e.mjs 在 jsdom 模拟环境中覆盖（加载 script.js 产物本体；');
  console.log('注意：jsdom 不等于真实浏览器，夹具不等于线上豆瓣页面）：');
  console.log('- 列表页/详情页 DOM 解析在生产调用链上的接线');
  console.log('- GM_xmlhttpRequest 请求发起与失败处理（响应由夹具注入，非真实网络）');
  console.log('- localStorage 断点进度写入与恢复对话框');
  console.log('- 字段/格式选择模态框交互');
  console.log('- CSV / Notion CSV / XLSX / Markdown / JSON 文件生成与下载触发');
  console.log('');
  console.log('仍需真实浏览器与线上豆瓣人工验证（无法在 Node 中完成）：');
  console.log('- 豆瓣线上页面真实 DOM 结构与选择器有效性');
  console.log('- 真实浏览器刷新/意外关闭后的断点恢复');
  console.log('- 真实 Notion CSV 导入效果');
  console.log('- 真实 Excel / Numbers / Google Sheets 中文显示与公式防护效果');
}

main().catch((err) => {
  console.error('测试执行失败：', err);
  process.exit(1);
});
