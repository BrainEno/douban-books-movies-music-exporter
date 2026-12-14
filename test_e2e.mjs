// 端到端验收测试（阶段 0：测试安全网）
//
// 被测对象是**已发布的 script.js 产物本体**：用 jsdom 把它加载进一个模拟页面，
// 驱动完整链路：
//   进页面 → 抓列表 → 抓详情页 → 字段预选弹窗 → 格式预选弹窗 → 生成 Blob → 触发下载 → 写回进度
// 夹具（tests/fixtures/e2e/）是按豆瓣线上页面结构手工构造的 HTML，不是抓包快照。
//
// 关于导入：本文件不从 src/*.mjs 导入任何业务实现（导出/解析/排序逻辑都不参与被测路径）。
// 仅复用两个纯工具：src/export-pure.mjs 的 parseCSVRow（RFC4180 行解析，避免在测试里
// 复制一份解析器），以及 devDependency 的 SheetJS 用于回读 XLSX 产物。
//
// 环境边界（务必看清）：jsdom 只是 DOM 模拟，**不等于真实浏览器验证，更不等于线上豆瓣验证**。
// 真实浏览器下的 UA/Cookie/风控行为、豆瓣线上 DOM 结构、以及导入 Notion/Excel/Obsidian 的
// 实际效果，仍需人工验证。
//
// 共 7 个场景 / 15 条断言（含 1 条驱动器基础设施自检）。
// ⚠️ 本套件当前预期为**红灯**：失败断言逐条复现 CODE_REVIEW.md 的 P0-1 ~ P0-6 业务缺陷；
//    对照断言（E2E.3 / E2E.6 / E2E.7 / E2E.15）与自检断言（E2E.11）保持绿色，
//    用于证明夹具与驱动本身可用、异常注入落在预期阶段，
//    即红灯来自产品缺陷而不是测试缺陷。
//    阶段 1 修复业务代码后应转为全绿；届时请把 `npm run test:e2e` 并入 `npm test`，
//    并把 .github/workflows/ci.yml 中 e2e 步骤的 continue-on-error 移除。
//
// 禁止在本文件中复制任何生产逻辑实现；mock 仅限浏览器外部接口
// （GM_xmlhttpRequest / localStorage / URL.createObjectURL / alert / <a>.click）。

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as XLSX from 'xlsx';
import { parseCSVRow } from './src/export-pure.mjs';

// ============================================================
// 夹具
// ============================================================

const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'e2e');
const SCRIPT_PATH = path.join(process.cwd(), 'script.js');

function loadFixture(name) {
  return fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf-8');
}

const SCRIPT_SOURCE = fs.readFileSync(SCRIPT_PATH, 'utf-8');

// 导出模式标记：脚本把 EXPORT_FLAG 当作**查询键名**使用（键名内含 = ），
// 真实链接形如 ?douban_media_export%3D1=1（见 CODE_REVIEW.md P1-15）
const EXPORT_FLAG_PARAM = 'douban_media_export%3D1=1';

// ============================================================
// 测试框架
// ============================================================

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn, finding) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed++;
      results.push({ name, status: 'PASS' });
      console.log(`  ✓ ${name}`);
    })
    .catch((err) => {
      failed++;
      results.push({ name, status: 'FAIL', error: err.message, finding });
      console.log(`  ✗ ${name}${finding ? ` [${finding}]` : ''}: ${String(err.message).split('\n')[0]}`);
    });
}

// ============================================================
// localStorage 模拟（可按需注入配额异常）
// ============================================================

class MockStorage {
  // failFromCall:       第 N 次写入起抛 QuotaExceededError（按调用序号，用于粗粒度控制）
  // failOnFirstCheckpoint: 凡是"带条目的进度存档"（即抓取详情页之后的 checkpoint 写入）
  //                        一律抛错；初始建单（items 为空）仍写成功。
  //                        这样能保证异常正好落在 checkpoint 阶段，而不是过早落在建单阶段。
  // probe():            由驱动器注入，返回该次写入时刻已发出的详情页请求数，用于证明
  //                      "至少一次详情页请求与数据处理已经发生"。
  constructor({ failFromCall = Infinity, failOnFirstCheckpoint = false, probe = () => -1 } = {}) {
    this.store = new Map();
    this.calls = 0;
    this.failFromCall = failFromCall;
    this.failOnFirstCheckpoint = failOnFirstCheckpoint;
    this.probe = probe;
    this.thrown = 0;
    this.writes = []; // { n, at, key, itemsLen, visitedLen, detailRequests, threw }
    this.t0 = Date.now();
  }
  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }
  setItem(key, value) {
    this.calls += 1;
    let itemsLen = -1;
    let visitedLen = -1;
    try {
      const parsed = JSON.parse(value);
      if (parsed && Array.isArray(parsed.items)) {
        itemsLen = parsed.items.length;
        visitedLen = Array.isArray(parsed.visitedStarts) ? parsed.visitedStarts.length : -1;
      }
    } catch {
      /* 非 JSON 值（面板折叠状态等）不参与判定 */
    }
    const isCheckpoint = itemsLen >= 1;
    const shouldThrow = this.calls >= this.failFromCall || (this.failOnFirstCheckpoint && isCheckpoint);
    const record = {
      n: this.calls,
      at: Date.now() - this.t0,
      key,
      itemsLen,
      visitedLen,
      detailRequests: this.probe(),
      threw: shouldThrow,
    };
    this.writes.push(record);
    if (isCheckpoint && this.firstCheckpointWrite === undefined) {
      this.firstCheckpointWrite = record;
    }
    if (shouldThrow) {
      this.thrown += 1;
      if (this.firstThrow === undefined) this.firstThrow = record;
      const err = new Error('The quota has been exceeded.');
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.store.set(key, String(value));
  }
  // 统计摘要：写入总次数 / checkpoint 写入次数 / 抛错次数
  writeSummary() {
    return {
      total: this.calls,
      checkpoints: this.writes.filter((x) => x.itemsLen >= 1).length,
      thrown: this.thrown,
      firstThrow: this.firstThrow || null,
    };
  }
  removeItem(key) {
    this.store.delete(key);
  }
  key(i) {
    return [...this.store.keys()][i] ?? null;
  }
  get length() {
    return this.store.size;
  }
  states() {
    const out = [];
    for (const [k, v] of this.store) {
      if (k.startsWith('douban_media_export_state:')) {
        try {
          out.push({ key: k, state: JSON.parse(v) });
        } catch {
          /* 忽略非 JSON 值 */
        }
      }
    }
    return out;
  }
}

// ============================================================
// 在 jsdom 中驱动一次真实导出
// ============================================================

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function runBrowserExport({
  url,
  listHtml,
  routes = {},
  formats = ['spreadsheet'],
  seedState = null,
  storageOptions = {},
  budgetMs = 30000,
  settleMs = 400,
}) {
  const virtualConsole = new VirtualConsole(); // 静默 jsdom 的 "Not implemented: navigation" 等噪音
  const dom = new JSDOM(listHtml, {
    url,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
    virtualConsole,
  });
  const w = dom.window;

  // GM_xmlhttpRequest 请求记录（声明在此，供 MockStorage 记录写入时机时取用）
  const requests = [];

  const storage = new MockStorage({
    ...storageOptions,
    probe: () => requests.length, // 记录"第 N 次写入时已经发出过几次详情页请求"
  });
  Object.defineProperty(w, 'localStorage', { value: storage, configurable: true });
  if (seedState) {
    storage.setItem(seedState.key, JSON.stringify(seedState.value));
  }

  const alerts = [];
  w.alert = (m) => alerts.push(String(m));
  const consoleErrors = [];
  w.console = { ...w.console, error: (...a) => consoleErrors.push(a.map(String).join(' ')), warn() {}, log() {} };

  // 捕获下载：createObjectURL 记录 Blob，<a download> 点击记录文件名
  const blobByUrl = new Map();
  let seq = 0;
  w.URL.createObjectURL = (blob) => {
    const url2 = `blob:e2e-${seq++}`;
    blobByUrl.set(url2, blob);
    return url2;
  };
  w.URL.revokeObjectURL = () => {};

  const downloads = [];
  const nativeClick = w.HTMLElement.prototype.click;
  w.HTMLElement.prototype.click = function patched() {
    if (this.tagName === 'A' && this.getAttribute('download')) {
      downloads.push({ fileName: this.getAttribute('download'), href: this.getAttribute('href') });
    }
    return nativeClick.apply(this, arguments);
  };

  // GM_xmlhttpRequest：按 URL 路由到详情页夹具
  w.GM_xmlhttpRequest = (opts) => {
    requests.push(opts.url);
    setTimeout(() => {
      const hit = Object.keys(routes).find((needle) => opts.url.includes(needle));
      if (!hit) {
        opts.onerror && opts.onerror(new Error('E2E: 没有匹配的详情页夹具 ' + opts.url));
        return;
      }
      opts.onload({ status: 200, responseText: routes[hit], responseHeaders: '' });
    }, 1);
  };
  w.GM_getValue = (_k, d) => d;
  w.GM_setValue = () => {};

  try {
    w.eval(SCRIPT_SOURCE);
  } catch (err) {
    dom.window.close();
    throw new Error(`script.js 加载失败：${err.message}`);
  }

  // 自动操作弹窗：恢复/重新开始 → 字段预选 → 格式预选
  const clicked = { resume: false, fields: false, formats: false };
  const deadline = Date.now() + budgetMs;
  const t0 = Date.now();
  const timeline = [];
  const readStatus = () => {
    const el = w.document.getElementById('douban-media-export-status');
    return el ? el.textContent || '' : '';
  };

  // 终止状态判定。注意区分"真正终止"与"看起来像终止"：
  //   「当前页未识别到条目，但前面已累计 N 条…停止继续翻页，直接导出已有数据」
  //   并不是终止状态，它随后还会继续走到导出，不能被当作终态提前退出。
  const classifyTerminal = (text) => {
    if (/运行失败/.test(text)) return 'failed';
    if (
      /已取消导出/.test(text) ||
      /导出被阻止/.test(text) ||
      /页面被防止/.test(text) ||
      /未识别到日记列表组构/.test(text) ||
      /第一页未识别到任何条目/.test(text) ||
      /没有识别到条目，已停止导出/.test(text)
    ) {
      return 'stopped';
    }
    if (/导出完成/.test(text)) return 'done';
    return null;
  };

  let terminal = null; // { kind, since }
  let lastStatus = '';
  while (Date.now() < deadline) {
    const buttons = [...w.document.querySelectorAll('button')];
    const headings = [...w.document.querySelectorAll('h3')].map((h) => h.textContent).join('|');
    const status = readStatus();

    if (status !== lastStatus) {
      const kind = classifyTerminal(status);
      // 状态一变就重新判定：例如「导出完成」之后同步抛出 TypeError，
      // 会被改写为「运行失败」，此时必须重置稳定窗口，否则可能采到假阳性。
      terminal = kind ? { kind, since: Date.now() } : null;
      timeline.push({
        at: Date.now() - t0,
        status: status.replace(/\s+/g, ' ').slice(0, 60),
        terminal: kind,
        downloads: downloads.length,
        detailRequests: requests.length,
      });
      lastStatus = status;
    }

    // 已进入终止状态：等一个稳定窗口确认状态不再变化后才收工
    if (terminal && Date.now() - terminal.since >= settleMs) break;

    const resumeBtn = buttons.find((b) => /恢复导出/.test(b.textContent));
    if (resumeBtn && !clicked.resume) {
      resumeBtn.click();
      clicked.resume = true;
      await sleep(20);
      continue;
    }
    const okBtn = buttons.find((b) => b.textContent.trim() === '确认导出' && !b.disabled);
    if (okBtn) {
      if (!clicked.fields && /字段/.test(headings)) {
        okBtn.click();
        clicked.fields = true;
        await sleep(20);
        continue;
      }
      if (clicked.fields && !clicked.formats && /格式/.test(headings)) {
        [...w.document.querySelectorAll('input[type=checkbox]')].forEach((cb) => {
          if (cb.value) cb.checked = formats.includes(cb.value);
        });
        okBtn.click();
        clicked.formats = true;
        await sleep(20);
        continue;
      }
    }
    await sleep(40);
  }
  const timedOut = terminal === null;
  const elapsedMs = Date.now() - t0;

  // 驱动器自检输出：明确记录耗时、终止状态、弹窗推进、详情页请求数、下载数、localStorage 写入时机
  const ws = storage.writeSummary();
  console.log(
    `  [驱动] 耗时 ${(elapsedMs / 1000).toFixed(1)}s | 终止=${terminal ? terminal.kind : '超时(未观察到终态)'}` +
      ` | 弹窗 resume=${clicked.resume ? 'y' : '-'} fields=${clicked.fields ? 'y' : '-'} formats=${clicked.formats ? 'y' : '-'}` +
      ` | 详情页请求=${requests.length} | 下载=${downloads.length}` +
      ` | localStorage 写入=${ws.total}(其中 checkpoint=${ws.checkpoints}, 抛错=${ws.thrown})`,
  );
  if (ws.firstThrow) {
    console.log(
      `  [驱动] 首次抛错发生在第 ${ws.firstThrow.n} 次写入（+${ws.firstThrow.at}ms，` +
        `该存档含 ${ws.firstThrow.itemsLen} 条已抓取条目，此前已发出 ${ws.firstThrow.detailRequests} 次详情页请求）`,
    );
  }

  // 读取产物内容
  const files = [];
  for (const d of downloads) {
    const blob = blobByUrl.get(d.href);
    files.push({ fileName: d.fileName, content: blob ? await blob.text() : null });
  }

  const out = {
    files,
    byName: (ext) => files.filter((f) => f.fileName.endsWith(ext)),
    firstByName: (ext) => files.find((f) => f.fileName.endsWith(ext)),
    alerts,
    consoleErrors,
    requests,
    downloads,
    storage,
    clicked,
    statusText: readStatus(),
    actionsHtml: (w.document.getElementById('douban-media-export-actions') || {}).innerHTML || '',
    states: storage.states(),
    crashed: terminal ? terminal.kind === 'failed' : /运行失败/.test(readStatus()),
    terminal: terminal ? terminal.kind : 'timeout',
    timedOut,
    elapsedMs,
    timeline,
    writeSummary: ws,
  };

  dom.window.close();
  return out;
}

// 驱动器前置校验：若驱动器没能在预算内观察到终止状态，属于测试基础设施问题，
// 必须显式报错，而不是让后续断言停在一个半完成的状态上给出误导性的红/绿。
function assertDriven(r, label) {
  assert.ok(r, `${label}: 场景应执行完成`);
  if (r.timedOut) {
    const trace = (r.timeline || []).map((x) => `+${x.at}ms ${x.status}`).join(' / ');
    assert.fail(
      `${label}: 驱动器超时（${(r.elapsedMs / 1000).toFixed(1)}s 内未观察到终止状态），` +
        `属于测试基础设施问题而非业务缺陷。状态轨迹：${trace}`,
    );
  }
}

// ============================================================
// CSV 读取辅助（复用生产模块 parseCSVRow，不在测试里复制解析器）
// ============================================================

function csvRows(csvText) {
  const withoutBom = csvText.replace(/^\uFEFF/, '');
  return withoutBom
    .split('\r\n')
    .filter((line) => line !== '')
    .map((line) => parseCSVRow(line));
}

function csvTable(csvText) {
  const rows = csvRows(csvText);
  const header = rows[0] || [];
  return rows.slice(1).map((cells) => {
    const obj = {};
    header.forEach((h, i) => {
      obj[h] = cells[i];
    });
    return obj;
  });
}

const BOOK_URL =
  `https://book.douban.com/people/test/collect?${EXPORT_FLAG_PARAM}` +
  '&start=0&media=book&mode=collect&source_id=test&format=all';
const NOTE_URL =
  `https://www.douban.com/people/test/notes?${EXPORT_FLAG_PARAM}` +
  '&start=0&media=note&mode=note&source_id=test&format=obsidian';
const DOULIST_URL =
  `https://www.douban.com/doulist/777/?${EXPORT_FLAG_PARAM}` +
  '&start=0&media=mixed&mode=doulist&source_id=doulist-777&format=all';

const BOOK_ROUTES = {
  '/subject/100001/': loadFixture('book-detail-100001.html'),
  '/subject/100002/': loadFixture('book-detail-100002.html'),
};

// ============================================================
// 场景 1：仅勾选一种格式（README 主打的"格式预选"）
// ============================================================

console.log('\n===== E2E 端到端验收测试（加载真实 script.js）=====\n');
console.log('--- 场景 1：只勾选「通用表格 CSV」导出 ---');

let s1;
try {
  s1 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
  });
} catch (e) {
  s1 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test(
  'E2E.1 单选格式导出不发生 TypeError（重下载链接正常渲染）',
  () => {
    assertDriven(s1, '场景 1');
    assert.ok(
      !s1.crashed,
      `导出收尾不应崩溃，实际状态：${JSON.stringify(s1.statusText.slice(0, 80))}；控制台：${s1.consoleErrors[0] || '无'}`,
    );
    assert.ok(s1.downloads.length >= 1, '应至少触发 1 次下载');
    assert.ok(/重新下载/.test(s1.actionsHtml), '应渲染「重新下载」按钮区');
  },
  'P0-1',
);

await test(
  'E2E.2 导出成功后清除断点进度（不残留 visitedStarts）',
  () => {
    assertDriven(s1, '场景 1');
    assert.ok(!s1.crashed, '前置：场景 1 未崩溃');
    assert.equal(s1.states.length, 0, `导出完成后 localStorage 不应残留进度，实际残留 ${s1.states.length} 份`);
  },
  'P0-1',
);

// ============================================================
// 场景 2：全格式导出（对照组，证明夹具与驱动本身可用）
// ============================================================

console.log('\n--- 场景 2：全部 5 种格式一起导出（对照组）---');

let s2;
try {
  s2 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet', 'notion', 'obsidian', 'xlsx', 'json'],
  });
} catch (e) {
  s2 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.3 全格式导出：5 类文件均成功产生下载', () => {
  assertDriven(s2, '场景 2（对照组）');
  assert.ok(!s2.crashed, `不应崩溃，实际状态：${JSON.stringify(s2.statusText.slice(0, 80))}`);
  for (const ext of ['.csv', '.notion.csv', '.xlsx', '.json', '.md']) {
    assert.ok(s2.byName(ext).length >= 1, `应生成 ${ext} 文件，实际：${s2.downloads.map((d) => d.fileName).join(', ')}`);
  }
  assert.ok(s2.requests.length >= 2, '应逐条访问详情页补全字段');
}, '-');

// ============================================================
// 场景 3：书影音 CSV 的列语义（Media Type / Raw Info）
// ============================================================

console.log('\n--- 场景 3：书影音导出列语义 ---');

await test('E2E.4 「类型 / Media Type」列不为空', () => {
  assertDriven(s2, '场景 2（对照组）');
  const csv = s2.firstByName('.csv');
  assert.ok(csv && csv.content, '应拿到表格 CSV');
  const rows = csvTable(csv.content);
  assert.equal(rows.length, 2, '夹具应有 2 条图书记录');
  const col = '类型 / Media Type';
  rows.forEach((r, i) => {
    assert.ok(
      typeof r[col] === 'string' && r[col].trim() !== '',
      `第 ${i + 1} 行的「类型 / Media Type」不应为空，实际：${JSON.stringify(r[col])}`,
    );
  });
}, 'P0-3');

await test('E2E.5 「原始信息 / Raw Info」列是合法 JSON（不是 [object Object]）', () => {
  assertDriven(s2, '场景 2（对照组）');
  const csv = s2.firstByName('.csv');
  const rows = csvTable(csv.content);
  const col = '原始信息 / Raw Info';
  rows.forEach((r, i) => {
    const raw = r[col] || '';
    assert.notEqual(raw, '[object Object]', `第 ${i + 1} 行的原始信息被序列化成 [object Object]`);
    let parsed;
    assert.doesNotThrow(() => {
      parsed = JSON.parse(raw);
    }, `第 ${i + 1} 行的原始信息不是合法 JSON：${JSON.stringify(raw.slice(0, 60))}`);
    assert.ok(parsed && typeof parsed === 'object', '原始信息应解析为对象');
  });
}, 'P0-4');

await test('E2E.6 XLSX 与 CSV 的关键字段一致（用 SheetJS 真实解析产物）', async () => {
  assertDriven(s2, '场景 2（对照组）');
  const csv = csvTable(s2.firstByName('.csv').content);
  const xlsxFile = s2.byName('.xlsx')[0];
  assert.ok(xlsxFile && xlsxFile.content, '应拿到 XLSX');
  const buf = Buffer.from(xlsxFile.content.split(',')[1], 'base64');
  const wb = XLSX.read(buf, { type: 'buffer' });
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
  const titles = grid.slice(1).map((r) => r[0]).sort();
  assert.deepEqual(titles, csv.map((r) => r['标题 / Name']).sort(), 'XLSX 与 CSV 的标题列应一致');
}, '-');

// ============================================================
// 场景 4：日记导出必须含正文
// ============================================================

console.log('\n--- 场景 4：日记导出（正文 / 图片 / 发布时间 / 标签）---');

let s4;
try {
  s4 = await runBrowserExport({
    url: NOTE_URL,
    listHtml: loadFixture('note-list.html'),
    routes: {
      '/note/2001/': loadFixture('note-detail-2001.html'),
      '/note/2002/': loadFixture('note-detail-2002.html'),
    },
    formats: ['obsidian'],
  });
} catch (e) {
  s4 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.7 每篇日记生成独立 Markdown 文件且文件名含日记 ID', () => {
  assertDriven(s4, '场景 4');
  const mdFiles = s4.byName('.md');
  assert.equal(mdFiles.length, 2, `应生成 2 个日记 .md 文件，实际 ${mdFiles.length}：${s4.downloads.map((d) => d.fileName).join(', ')}`);
  assert.ok(mdFiles.every((f) => /-(2001|2002)\.md$/.test(f.fileName)), '文件名应包含日记 ID');
}, 'P0-2');

await test('E2E.8 日记正文必须被导出（Markdown 段落 + 加粗 + 列表结构保留）', () => {
  assertDriven(s4, '场景 4');
  const f = s4.byName('.md').find((x) => x.fileName.includes('2001'));
  assert.ok(f, '应有 2001 的文件');
  assert.ok(
    f.content.includes('堆积了三年'),
    '正文丢失（parseNoteDetail 在生产链路上不可达）。实际 .md 内容：' +
      JSON.stringify(f.content.slice(0, 160).replace(/\n/g, ' | ')),
  );
  assert.ok(/\*\*最先掉出来\*\*/.test(f.content), '加粗等富文本结构应保留');
  assert.ok(/- 旧书捐赠：3 箱/.test(f.content), '列表结构应保留');
}, 'P0-2');

await test('E2E.9 日记图片、关联条目、发布时间、标签必须进入导出', () => {
  assertDriven(s4, '场景 4');
  const f = s4.byName('.md').find((x) => x.fileName.includes('2001'));
  assert.ok(/2023-01-05/.test(f.content), 'frontmatter 的 published_at 不应为空');
  assert.ok(/img3\.doubanio\.com\/view\/note\/l\/2001-1\.jpg/.test(f.content), '正文图片应被导出');
  assert.ok(/## 标签/.test(f.content) || /tags: \[/.test(f.content), '标签应被导出');
}, 'P0-2');

// ============================================================
// 场景 5：断点恢复必须覆盖旧的失败记录
// ============================================================

console.log('\n--- 场景 5：断点恢复重试失败的条目 ---');

const SEED_KEY = 'douban_media_export_state:test:book:collect';
let s5;
try {
  s5 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    seedState: {
      key: SEED_KEY,
      value: {
        runId: 'seed-run',
        sourceId: 'test',
        media: 'book',
        mode: 'collect',
        createdAt: '2026-01-01T00:00:00.000Z',
        visitedStarts: [30],
        items: [
          {
            media: 'book',
            subjectId: '100001',
            title: '旧标题',
            link: 'https://book.douban.com/subject/100001/',
            status: '读过',
            creators: '',
            fetchStatus: 'failed',
            fetchError: 'HTTP 500',
            rawInfo: {},
          },
        ],
      },
    },
  });
} catch (e) {
  s5 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.10 重新抓取成功的条目必须覆盖 state 中的旧失败记录', () => {
  assertDriven(s5, '场景 5');
  assert.ok(s5.clicked.resume, '应触发「恢复导出」对话框并选择恢复');
  const exported = s5.firstByName('.csv');
  assert.ok(exported && exported.content, `应导出 CSV，实际状态：${JSON.stringify(s5.statusText.slice(0, 80))}`);
  const rows = csvTable(exported.content);
  const target = rows.find((r) => (r['条目ID / Subject ID'] || '') === '100001');
  assert.ok(target, '导出中应包含 100001');
  assert.equal(target['抓取状态 / Fetch Status'], 'completed', '重试成功的条目状态应为 completed');
  assert.equal(target['标题 / Name'], '三体', '应使用详情页重新抓取到的标题，而不是旧的失败标题');
}, 'P0-5');

// ============================================================
// 场景 6：localStorage 配额异常不得中断整次导出
// ============================================================

console.log('\n--- 场景 6：localStorage 写满（QuotaExceededError）---');

let s6;
try {
  s6 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    // 只在「带条目的进度存档」（详情页抓取完成后的 checkpoint 写入）时抛配额错误，
    // 建单写入（items 为空）仍然成功 —— 保证异常确实落在 checkpoint 阶段，不会过早触发。
    storageOptions: { failOnFirstCheckpoint: true },
  });
} catch (e) {
  s6 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.11 配额异常确实发生在「详情页抓取之后的 checkpoint 写入」阶段', () => {
  assertDriven(s6, '场景 6');
  const ws = s6.writeSummary;
  console.log(
    '    localStorage 写入明细：' +
      s6.storage.writes.map((x) => `#${x.n}@${x.at}ms items=${x.itemsLen}${x.threw ? ' 抛错' : ' ok'}`).join(', '),
  );
  assert.ok(ws.total >= 2, `应至少发生 2 次写入（建单 + checkpoint），实际 ${ws.total}`);
  assert.ok(ws.checkpoints >= 1, `应至少发生 1 次 checkpoint 写入，实际 ${ws.checkpoints}`);
  assert.ok(ws.thrown >= 1, '应确实注入过 QuotaExceededError');
  assert.ok(
    ws.firstThrow && ws.firstThrow.itemsLen >= 1,
    `抛错必须发生在已含条目的进度存档上，实际 itemsLen=${ws.firstThrow && ws.firstThrow.itemsLen}`,
  );
  assert.ok(
    ws.firstThrow && ws.firstThrow.detailRequests >= 1,
    `抛错前应已发生至少 1 次详情页请求，实际 ${ws.firstThrow && ws.firstThrow.detailRequests}`,
  );
}, '基础设施自检');

await test('E2E.12 存档失败应降级为警告，而不是中断整次导出', () => {
  assertDriven(s6, '场景 6');
  assert.ok(
    !s6.crashed,
    `导出不应因存档失败而中断，实际终止状态=${s6.terminal}，状态：` +
      JSON.stringify(s6.statusText.replace(/\s+/g, ' ').slice(0, 90)),
  );
  assert.ok(s6.downloads.length >= 1, '存档失败后仍应完成剩余详情页抓取并产出文件');
}, 'P0-6');

await test('E2E.13 已抓取到的条目必须保留在断点进度里（刷新后不白抓）', () => {
  assertDriven(s6, '场景 6');
  const maxItems = s6.states.reduce((acc, x) => Math.max(acc, (x.state.items || []).length), 0);
  assert.ok(
    maxItems >= 1,
    `第 1 条详情页已抓取并处理完成，但 localStorage 里的进度仍为空（items=${maxItems}），` +
      '刷新后这条记录需要重抓。写入明细见上一断言日志。',
  );
}, 'P0-6');

// ============================================================
// 场景 7：豆列（混合媒介，同一份导出里既有书又有电影）
// ============================================================

console.log('\n--- 场景 7：豆列 / 书单（混合媒介）---');

let s7;
try {
  s7 = await runBrowserExport({
    url: DOULIST_URL,
    listHtml: loadFixture('doulist.html'),
    routes: {
      '/subject/100001/': loadFixture('book-detail-100001.html'),
      '/subject/300001/': loadFixture('doulist-detail-movie-300001.html'),
    },
    // 全格式：避免 P0-1 的崩溃掩盖本场景要验证的列语义问题
    formats: ['spreadsheet', 'notion', 'obsidian', 'xlsx', 'json'],
  });
} catch (e) {
  s7 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.14 豆列同一份导出应能逐行区分书 / 电影类型', () => {
  assertDriven(s7, '场景 7');
  assert.ok(!s7.crashed, `导出不应崩溃，实际状态：${JSON.stringify(s7.statusText.slice(0, 80))}`);
  const csv = s7.firstByName('.csv');
  assert.ok(csv && csv.content, '应拿到表格 CSV');
  const rows = csvTable(csv.content);
  assert.equal(rows.length, 2, `豆列夹具应有书 + 电影两条记录，实际 ${rows.length}`);
  const types = rows.map((r) => (r['类型 / Media Type'] || '').trim());
  assert.ok(
    types.every((t) => t !== ''),
    `混合导出必须逐行给出类型（不能只靠整次导出的 media 参数），实际：${JSON.stringify(types)}`,
  );
  assert.notEqual(types[0], types[1], '两条记录的类型不应相同');
}, 'P0-3');

await test('E2E.15 豆列导出的「标记状态」应为「豆列」', () => {
  assertDriven(s7, '场景 7');
  const rows = csvTable(s7.firstByName('.csv').content);
  rows.forEach((r, i) => {
    assert.equal(r['标记状态 / Status'], '豆列', `第 ${i + 1} 行标记状态错误，实际：${JSON.stringify(r['标记状态 / Status'])}`);
  });
}, '-');

// ============================================================
// 汇总
// ============================================================

console.log(`\n===== E2E 测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  console.log('失败的测试（对应 CODE_REVIEW.md 条目）：');
  results
    .filter((r) => r.status === 'FAIL')
    .forEach((r) => console.log(`  ✗ ${r.name}  →  ${r.finding || '-'}`));
  console.log('');
  process.exit(1);
} else {
  console.log('所有端到端测试通过。\n');
}
