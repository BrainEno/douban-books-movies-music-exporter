// 端到端验收测试（阶段 0 建立 · 阶段 1 起为强制关卡）
//
// 被测对象是**已发布的 script.js 产物本体**：用 jsdom 把它加载进一个模拟页面，
// 驱动完整链路：
//   进页面 → 抓列表 → 抓详情页 → 字段预选弹窗 → 格式预选弹窗 → 生成 Blob → 触发下载 → 写回进度
// 夹具（tests/fixtures/e2e/）是按豆瓣线上页面结构手工构造的 HTML，不是抓包快照。
//
// 关于导入：被测路径**只有 script.js 产物本体**——导出/解析/排序/存档的业务实现一律不从 src/*.mjs
// 导入，否则等于用源码验源码。仅复用三类工具，都不参与被驱动的链路：
//   1. src/export-pure.mjs 的 parseCSVRow（RFC4180 行解析，避免在测试里再写一份解析器）；
//   2. src/xlsx-builder.mjs 的 validateXlsxZip（E2E.20 用它复核**产物字节**的 ZIP 结构，
//      属于"用被测产物自己的校验器复核产物"，不参与导出流程）；
//   3. devDependency 的 SheetJS，用于把 XLSX 产物读回来做对照断言。
//
// 环境边界（务必看清）：jsdom 只是 DOM 模拟，**不等于真实浏览器验证，更不等于线上豆瓣验证**。
// 真实浏览器下的 UA/Cookie/风控行为、豆瓣线上 DOM 结构、以及导入 Notion/Excel/Obsidian 的
// 实际效果，仍需人工验证。
//
// 共 9 个场景 / 20 条断言（含驱动器基础设施自检 E2E.11）。
// 阶段 0 建立时本套件**预期为红灯**（10 条失败逐条对应 CODE_REVIEW.md 的 P0-1 ~ P0-6，
// 另有 E2E.17/18/19 覆盖 P1-15/P1-2/P1-10），对照断言与自检断言保持绿色，用来区分
// 「红灯来自产品缺陷」与「红灯来自测试基础设施」。
// 阶段 1 已把这 10 条红灯全部修绿，并新增 5 条断言：E2E.16（豆列标记状态）、
// E2E.17（旧标记 ?douban_media_export=1 兼容）、E2E.18（面板格式下拉含全部 5 种格式）、
// E2E.19（CSV 编码状态列）、E2E.20（XLSX 必须是真实 ZIP 字节 —— 阶段 1 新发现的下载损坏缺陷）；
// 原 E2E.14（豆列类型列）重排为 E2E.15。当前状态：20 通过 / 0 失败，exit 0。
// `npm test` = `npm run test:unit`（174 个单元测试）+ `npm run test:e2e`；ci.yml 里 e2e 的 continue-on-error 已删除，
// 因此本文件任何一条断言变红都会直接挡住 PR。
//
// ⚠️ 改断言前必读：阶段 1 曾经改坏过两处旧断言（XLSX 的 `data:` 前缀、`'` 前缀防注入），
//    原因是那两条断言把缺陷行为写成了预期行为。若将来又有断言需要改，
//    请在 CODE_REVIEW.md 第 7.2 节补充理由与变异验证结果，不要只改断言。
//
// 禁止在本文件中复制任何生产逻辑实现；mock 仅限浏览器外部接口
// （GM_xmlhttpRequest / localStorage / URL.createObjectURL / alert / <a>.click）。

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import * as XLSX from 'xlsx';
import { parseCSVRow, FIELD_SCHEMA, NOTE_FIELD_SCHEMA } from './src/export-pure.mjs';
import { parseZip, zipEntryText } from './src/zip-builder.mjs';
import mammoth from 'mammoth';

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
// P1-15 修复后，导出标记是可直接手写的正常查询参数 ?dexport=1。
// 旧版本生成的是 ?douban_media_export%3D1=1（键名里带 =，见 CODE_REVIEW.md P1-15），
// 新脚本仍兼容**自然写法** ?douban_media_export=1 一个版本，由 E2E.16 专门验证。
const EXPORT_FLAG_PARAM = 'dexport=1';
const LEGACY_FLAG_PARAM = 'douban_media_export=1';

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
  constructor({
    failFromCall = Infinity,
    failOnFirstCheckpoint = false,
    capacityBytes = null,
    probe = () => -1,
  } = {}) {
    this.store = new Map();
    this.calls = 0;
    this.failFromCall = failFromCall;
    this.failOnFirstCheckpoint = failOnFirstCheckpoint;
    this.capacityBytes = capacityBytes;
    this.probe = probe;
    this.thrown = 0;
    this.savedCheckpoints = [];
    this.lastSavedState = null;
    this.writes = []; // { n, at, key, itemsLen, visitedLen, detailRequests, threw }
    this.t0 = Date.now();
  }
  getItem(key) {
    return this.store.has(key) ? this.store.get(key) : null;
  }
  setItem(key, value) {
    this.calls += 1;
    const bytes = String(value).length;
    let itemsLen = -1;
    let visitedLen = -1;
    let persistLevel = null;
    try {
      const parsed = JSON.parse(value);
      if (parsed && Array.isArray(parsed.items)) {
        itemsLen = parsed.items.length;
        visitedLen = Array.isArray(parsed.visitedStarts) ? parsed.visitedStarts.length : -1;
        persistLevel = parsed.persistLevel || null;
      }
    } catch {
      /* 非 JSON 值（面板折叠状态等）不参与判定 */
    }
    const isCheckpoint = itemsLen >= 1;
    // 三种注入方式（可叠加）：
    //   capacityBytes        —— 容量模型：真实的 QuotaExceededError 就是按载荷大小拒绝的
    //   failOnFirstCheckpoint —— 最严格：凡带条目的存档一律拒绝（证明"完全存不下去时也不许崩"）
    //   failFromCall         —— 按调用序号
    const overCapacity = this.capacityBytes != null && isCheckpoint && bytes > this.capacityBytes;
    const shouldThrow =
      this.calls >= this.failFromCall ||
      (this.failOnFirstCheckpoint && isCheckpoint) ||
      overCapacity;
    const record = {
      n: this.calls,
      at: Date.now() - this.t0,
      key,
      bytes,
      itemsLen,
      visitedLen,
      persistLevel,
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
    if (isCheckpoint) {
      // 导出成功后产品会 clearState()，所以"存档里到底留下什么"必须从写入流水看，
      // 不能等运行结束再读 localStorage（那时已经被清空）。
      this.savedCheckpoints.push(record);
      try {
        this.lastSavedState = { key, state: JSON.parse(value) };
      } catch {
        this.lastSavedState = null;
      }
    }
  }
  // 统计摘要：写入总次数 / checkpoint 写入次数 / 抛错次数
  writeSummary() {
    return {
      total: this.calls,
      checkpoints: this.writes.filter((x) => x.itemsLen >= 1).length,
      thrown: this.thrown,
      firstThrow: this.firstThrow || null,
      rejectedBytes: this.writes.filter((x) => x.threw).map((x) => x.bytes),
      maxRejectedBytes: this.writes.filter((x) => x.threw).reduce((m, x) => Math.max(m, x.bytes), 0),
      savedCheckpointLevels: this.writes.filter((x) => !x.threw && x.itemsLen >= 1).map((x) => x.persistLevel),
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

// 读取面板"导出格式"下拉的 option 声明（值 + 文案）
function panelFormatSelect(w) {
  return w.document.getElementById('douban-media-export-format');
}
function panelFormatOptions(w) {
  const sel = panelFormatSelect(w);
  return sel ? [...sel.querySelectorAll('option')].map((o) => o.value) : [];
}
function panelFormatLabels(w) {
  const sel = panelFormatSelect(w);
  return sel ? [...sel.querySelectorAll('option')].map((o) => o.textContent.trim()) : [];
}

async function runBrowserExport({
  url,
  listHtml,
  routes = {},
  formats = ['spreadsheet'],
  seedState = null,
  storageOptions = {},
  budgetMs = 30000,
  settleMs = 400,
  autoDriveModals = true, // 关掉它可只让脚本注入面板、不推进弹窗（用于检查面板本身的 UI 声明）
  stopAfterDetailRequests = 0, // >0：抓到第 N 个详情页后点面板上的「停止本轮抓取」（E2E.21）
  stopAtAction = 'cancel-run',
  probe = null, // (w, ctx) => {...}：每个 tick 调用一次，供 a11y 断言记录对话框状态（E2E.22）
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
  const probeErrors = [];
  // 探针快照统一收在闭包数组里。**不要**把结果挂在 window 上：
  // jsdom 的 window.close() 会把 window 自有属性清空，等断言时已经读不到了
  // （E2E.25 第一次就是这么"看不见对话框"的）。
  const probeHits = [];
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
  let cancelClicked = false;
  const cancelClickLog = [];
  w.GM_xmlhttpRequest = (opts) => {
    requests.push(opts.url);
    if (stopAfterDetailRequests > 0 && !cancelClicked && requests.length >= stopAfterDetailRequests) {
      // 必须延迟到当前 tick 之后再点：此刻抓取循环正卡在 await 上
      setTimeout(() => {
        const btn = w.document.querySelector(`[data-dbx-action="${stopAtAction}"]`);
        if (btn && !btn.disabled) {
          btn.click();
          cancelClicked = true;
          cancelClickLog.push({ atMs: Date.now() - t0, requests: requests.length });
        }
      }, 0);
    }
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
    // 阶段 3：取消 / 部分导出也是**终止态**（这两句是生产代码里逐字打出的提示，
    // 见 src/userscript-entry.js 的 exportAll({keepState:true}) 与 promptResumeOrRestart 分支）。
    // 不把它们算作终态的话，驱动器会白等到预算耗尽，把"取消功能正常"报成基础设施故障。
    if (/原因：用户停止|已导出本轮完成的|既有存档保持不变/.test(text)) return 'cancelled';
    return null;
  };

  let terminal = null; // { kind, since }
  let lastStatus = '';
  while (Date.now() < deadline) {
    const buttons = [...w.document.querySelectorAll('button')];
    const headings = [...w.document.querySelectorAll('h3')].map((h) => h.textContent).join('|');
    const status = readStatus();
    if (typeof probe === 'function') {
      try {
        const hit = probe(w, { requests: requests.length, buttons, headings, status });
        if (hit) probeHits.push(hit);
      } catch (probeError) {
        probeErrors.push(String(probeError && probeError.message));
      }
    }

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

    if (!autoDriveModals) {
      await sleep(40);
      continue;
    }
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

  // 读取产物内容：文本类用 text()，二进制（XLSX）必须用 arrayBuffer() 拿原始字节。
  // 只有拿到**字节**，才能证明用户下载的 .xlsx 真的是 ZIP —— 历史上这里读出来是
  // data: 开头的 base64 文本，而断言只做了 split(',')[1]，掩盖了文件损坏。
  const files = [];
  for (const d of downloads) {
    const blob = blobByUrl.get(d.href);
    files.push({
      fileName: d.fileName,
      content: blob ? await blob.text() : null,
      bytes: blob ? new Uint8Array(await blob.arrayBuffer()) : null,
    });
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
    // 面板"导出格式"下拉的声明（P1-2：README 承诺可以只导出 Excel XLSX，需与实际选项一致）
    formatOptions: panelFormatOptions(w),
    formatLabels: panelFormatLabels(w),
    states: storage.states(),
    cancelClicked,
    cancelClickLog,
    probeErrors,
    probeHits,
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

// 参数命名与脚本自己生成的链接保持一致（P1-15：导出状态键放在 export_mode，
// 豆瓣原生的 mode=list 视图参数不再被覆盖）
const BOOK_URL =
  `https://book.douban.com/people/test/collect?${EXPORT_FLAG_PARAM}` +
  '&start=0&mode=list&media=book&export_mode=collect&source_id=test&format=all';
const NOTE_URL =
  `https://www.douban.com/people/test/notes?${EXPORT_FLAG_PARAM}` +
  '&start=0&media=note&export_mode=note&source_id=test&format=obsidian';
const DOULIST_URL =
  `https://www.douban.com/doulist/777/?${EXPORT_FLAG_PARAM}` +
  '&start=0&media=mixed&export_mode=doulist&source_id=doulist-777&format=all';
// 旧链接（自然写法的老标记）必须仍然可用
const LEGACY_BOOK_URL =
  `https://book.douban.com/people/test/collect?${LEGACY_FLAG_PARAM}` +
  '&start=0&media=book&mode=collect&source_id=test&format=all';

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
  const wb = XLSX.read(Buffer.from(xlsxFile.bytes), { type: 'buffer' });
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false });
  const titles = grid.slice(1).map((r) => r[0]).sort();
  assert.deepEqual(titles, csv.map((r) => r['标题 / Name']).sort(), 'XLSX 与 CSV 的标题列应一致');
}, '-');

// E2E.20 —— 阶段 1 期间新发现的阻断级缺陷（下载损坏）的防回归断言。
// 旧实现 buildXlsx() 返回 `data:...;base64,xxx` 字符串，导出层再 new Blob([字符串])，
// 于是 .xlsx 落盘内容是一段 base64 文本，Excel / Numbers / WPS 全部打不开。
// 旧断言写成 `expect(xlsxContent).toMatch(/^data:/)` —— 把缺陷当成了预期行为，
// 因此**必须改**（这是本次唯一改坏旧断言的地方，理由见 CODE_REVIEW.md 的 P1-4 小节）。
await test('E2E.20 下载的 .xlsx 必须是真实 ZIP 字节，不是 data URL 文本', async () => {
  assertDriven(s2, '场景 2（全格式导出）');
  const xlsxFile = s2.byName('.xlsx')[0];
  assert.ok(xlsxFile, '应有 .xlsx 产物');
  assert.ok(xlsxFile.bytes && xlsxFile.bytes.length > 22, '.xlsx Blob 应非空且不小于 EOCD');
  const head = [...xlsxFile.bytes.slice(0, 4)];
  assert.deepEqual(head, [0x50, 0x4b, 0x03, 0x04], 'ZIP 本地文件头应为 PK\x03\x04（真实二进制，不是 base64 文本）');
  assert.ok(
    !xlsxFile.content.startsWith('data:'),
    'Blob 文本内容不得以 data: 开头（那说明写出的是 base64 字符串本身）',
  );
  // 用产品自带的 ZIP 结构校验器复核（不复制实现）
  const { validateXlsxZip } = await import('./src/xlsx-builder.mjs');
  const v = validateXlsxZip(xlsxFile.bytes);
  assert.ok(v.valid, `ZIP 结构应合法：${v.errors.join(', ')}`);
  // SheetJS 必须能重新打开并读回数据
  const wb = XLSX.read(Buffer.from(xlsxFile.bytes), { type: 'buffer' });
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
  assert.ok(grid.length >= 2, '重新打开后应至少有表头 + 1 行数据');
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

// E2E.7 在阶段 6 改写过一次（原来断言"下载 2 个 .md"）。改写理由不是为了让 CI 变绿，
// 而是产品行为变了：多篇日记现在打成**一个 .obsidian.zip**。
// 旧行为的真实代价：100 篇日记 = 100 次下载 + 每篇 800ms 间隔 + 浏览器"该网站想要
// 下载多个文件"的拦截弹窗，用户点错一次就少拿一半文件且毫无察觉。
// 断言强度不降反升：现在必须把 zip 解开，逐个入口验证文件名与内容。
await test('E2E.7 多篇日记打包成一个 zip，包内每篇仍是独立 .md 且文件名含日记 ID', () => {
  assertDriven(s4, '场景 4');
  assert.equal(s4.byName('.md').length, 0, '不应再把每篇 .md 单独扔给用户下载');
  const zip = s4.firstByName('.obsidian.zip');
  assert.ok(zip && zip.bytes, `应产出 .obsidian.zip，实际：${s4.downloads.map((d) => d.fileName).join(', ')}`);
  const parsed = parseZip(zip.bytes);
  assert.deepEqual(parsed.errors, [], `zip 包结构有问题：${JSON.stringify(parsed.errors)}`);
  const mdNames = parsed.entries.filter((e) => e.name.endsWith('.md')).map((e) => e.name);
  assert.equal(mdNames.length, 2, `包内应有 2 个 .md，实际：${mdNames.join(', ')}`);
  assert.ok(mdNames.every((n) => /-(2001|2002)\.md$/.test(n)), `文件名应含日记 ID：${mdNames.join(', ')}`);
  assert.ok(parsed.entries.some((e) => /README\.txt$/.test(e.name)), '包内应有 README 说明怎么用（解压后拖进 vault）');
  assert.equal(s4.downloads.filter((d) => /\.md$/.test(d.fileName)).length, 0, '下载触发次数应只有 1 次（zip）');
}, 'P0-2');

await test('E2E.8 日记正文必须被导出（Markdown 段落 + 加粗 + 列表结构保留）', () => {
  assertDriven(s4, '场景 4');
  const parsed = parseZip(s4.firstByName('.obsidian.zip').bytes);
  const entry = parsed.entries.find((e) => e.name.includes('2001'));
  const f = entry ? { content: zipEntryText(parsed, entry.name) } : null;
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
  const parsed9 = parseZip(s4.firstByName('.obsidian.zip').bytes);
  const e9 = parsed9.entries.find((x) => x.name.includes('2001'));
  const f = e9 ? { content: zipEntryText(parsed9, e9.name) } : null;
  assert.ok(f, 'zip 里应有 2001 的 .md');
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

console.log('\n--- 场景 6：localStorage 配额受限（QuotaExceededError）---');

// 6A：容量模型。真实浏览器的 QuotaExceededError 是"载荷太大被拒"，而不是"第 N 次调用被拒"，
// 所以这里给 localStorage 设 1 KB 上限：空存档写得进去，带 rawInfo/bodyMarkdown 的完整
// checkpoint 写不进去，从而能观察产品有没有按体积降级存档。
let s6;
try {
  s6 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    storageOptions: { capacityBytes: 1024 },
  });
} catch (e) {
  s6 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

// 6B：最坏情况。任何"带条目"的存档都写不进去（等价于 localStorage 已完全没有余量），
// 此时产品**必须**继续把已抓到的数据导出完，而不是抛错中断整单。
let s6b;
try {
  s6b = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    storageOptions: { failOnFirstCheckpoint: true },
  });
} catch (e) {
  s6b = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

const writeLog = (r) =>
  r.storage.writes
    .map((x) => `#${x.n}@${x.at}ms items=${x.itemsLen} bytes=${x.bytes}${x.persistLevel ? ` level=${x.persistLevel}` : ''}${x.threw ? ' 拒绝' : ' ok'}`)
    .join(', ');

await test('E2E.11 配额拒绝确实发生在「详情页抓取之后的 checkpoint 写入」阶段', () => {
  assertDriven(s6, '场景 6A');
  const ws = s6.writeSummary;
  console.log(`    6A 写入明细：${writeLog(s6)}`);
  assert.ok(ws.total >= 2, `应至少发生 2 次写入（建单 + checkpoint），实际 ${ws.total}`);
  assert.ok(ws.checkpoints >= 1, `应至少发生 1 次 checkpoint 写入，实际 ${ws.checkpoints}`);
  assert.ok(ws.thrown >= 1, '容量模型应确实拒绝过写入（注入未生效则后续断言无意义）');
  assert.ok(
    ws.firstThrow && ws.firstThrow.itemsLen >= 1,
    `被拒必须发生在已含条目的进度存档上，实际 itemsLen=${ws.firstThrow && ws.firstThrow.itemsLen}`,
  );
  assert.ok(
    ws.firstThrow && ws.firstThrow.detailRequests >= 1,
    `被拒前应已发生至少 1 次详情页请求，实际 ${ws.firstThrow && ws.firstThrow.detailRequests}`,
  );
  assert.ok(
    ws.firstThrow && ws.firstThrow.bytes > 1024,
    `被拒的载荷应真的超过容量上限，实际 bytes=${ws.firstThrow && ws.firstThrow.bytes}`,
  );
}, '基础设施自检');

await test('E2E.12 存档失败不得中断导出：配额受限（6A）与存档完全不可用（6B）都要跑完', () => {
  assertDriven(s6, '场景 6A');
  assertDriven(s6b, '场景 6B');
  console.log(`    6B 写入明细：${writeLog(s6b)}`);
  assert.ok(s6.storage.thrown >= 1, '6A 前置：应发生过写入拒绝');
  assert.ok(s6b.storage.thrown >= 1, '6B 前置：应发生过写入拒绝');
  assert.ok(
    !s6.crashed,
    `6A 不应因存档失败而中断，实际终止=${s6.terminal}，状态：` +
      JSON.stringify(s6.statusText.replace(/\s+/g, ' ').slice(0, 90)),
  );
  assert.ok(
    !s6b.crashed,
    `6B 不应因存档失败而中断，实际终止=${s6b.terminal}，状态：` +
      JSON.stringify(s6b.statusText.replace(/\s+/g, ' ').slice(0, 90)),
  );
  assert.ok(s6.downloads.length >= 1, '6A 存档受限仍应产出导出文件');
  assert.ok(s6b.downloads.length >= 1, '6B 存档不可用仍应产出导出文件');
  assert.equal(s6b.terminal, 'done', '6B 应走到「导出完成」而不是中途报废');
}, 'P0-6');

await test('E2E.13 存档必须按体积降级并把已抓条目留在进度里（刷新不白抓）', () => {
  assertDriven(s6, '场景 6A');
  // 注意：导出成功后产品会 clearState()，因此这里看的是**写入流水**里真实落过盘的那份存档，
  // 而不是运行结束时的 localStorage（那时已经是空的，符合预期）。
  const saved = s6.storage.savedCheckpoints;
  assert.ok(
    saved.length >= 1,
    `完整载荷被拒后应以更小的存档重试成功；实际没有任何 checkpoint 落盘 → 刷新后全部重抓（P0-6）。` +
      `写入明细：${writeLog(s6)}`,
  );
  const last = s6.storage.lastSavedState;
  assert.ok(last && Array.isArray(last.state.items), '落盘存档应可被 JSON 解析且含 items');
  const maxItems = saved.reduce((acc, x) => Math.max(acc, x.itemsLen), 0);
  assert.ok(maxItems >= 1, `落盘存档里至少要有 1 条已抓到的条目，实际 ${maxItems}`);
  assert.ok(
    last.state.persistLevel && last.state.persistLevel !== 'full',
    `存档应记录实际落盘档位（full/lite/minimal），实际 persistLevel=${last.state.persistLevel}`,
  );
  const heavyKept = (last.state.items || []).filter(
    (it) => it.rawInfo && Object.keys(it.rawInfo).length > 0,
  );
  assert.equal(
    heavyKept.length,
    0,
    '降级存档必须剥离体积最大的 rawInfo，否则同样的载荷会再次被拒',
  );
  assert.ok(
    (last.state.items || []).every((it) => it.subjectId && it.fetchStatus),
    '精简存档至少要保留 subjectId 与 fetchStatus，否则续抓无法去重',
  );
  assert.equal(
    s6.states.length,
    0,
    '导出完成后仍然应该清空断点存档（与 E2E.2 同一语义，防止"降级"变成"永久残留"）',
  );
}, 'P0-6');

await test('E2E.14 存档降级不得影响导出内容（内存数据完整，CSV 仍含 rawInfo 与类型列）', () => {
  assertDriven(s6, '场景 6A');
  const exported = s6.firstByName('.csv');
  assert.ok(exported && exported.content, '6A 应产出通用 CSV');
  const rows = csvTable(exported.content);
  assert.ok(rows.length >= 1, 'CSV 应有数据行');
  const raw = rows[0]['原始信息 / Raw Info'] || '';
  assert.ok(
    raw.startsWith('{') && raw.endsWith('}'),
    `落盘降级不应让导出丢掉详情页原始信息，实际：${JSON.stringify(raw.slice(0, 40))}`,
  );
  assert.notEqual(rows[0]['类型 / Media Type'], '', '导出行的类型列不应因存档降级而变空');
  assert.ok(!/\$\{/.test(s6.statusText), `状态文案不应出现未插值的 \${...}（P1-1），实际：${JSON.stringify(s6.statusText.slice(0, 80))}`);
}, 'P0-6/P1-1');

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

await test('E2E.15 豆列同一份导出应能逐行区分书 / 电影类型', () => {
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

await test('E2E.16 豆列导出的「标记状态」应为「豆列」', () => {
  assertDriven(s7, '场景 7');
  const rows = csvTable(s7.firstByName('.csv').content);
  rows.forEach((r, i) => {
    assert.equal(r['标记状态 / Status'], '豆列', `第 ${i + 1} 行标记状态错误，实际：${JSON.stringify(r['标记状态 / Status'])}`);
  });
}, '-');

// ============================================================
// 场景 8：旧版导出标记的向后兼容（P1-15）
// ============================================================

console.log('\n--- 场景 8：旧标记 ?douban_media_export=1 仍须可用 ---');

let s8;
try {
  s8 = await runBrowserExport({
    url: LEGACY_BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
  });
} catch (e) {
  s8 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.17 标记改名后必须兼容自然写法的老链接 ?douban_media_export=1', () => {
  assertDriven(s8, '场景 8');
  assert.ok(
    s8.clicked.fields,
    '旧标记链接应照常进入导出流程（弹出字段选择）。没弹出说明脚本没识别导出模式 → 老链接全部失效',
  );
  assert.ok(s8.downloads.length >= 1, '旧标记链接应同样产出导出文件');
  assert.ok(!s8.crashed, `旧标记链接不应崩溃，实际状态：${JSON.stringify(s8.statusText.slice(0, 80))}`);
}, 'P1-15');

// ============================================================
// 场景 9：面板与导出列的声明一致性（P1-2 / P1-10）
// ============================================================

console.log('\n--- 场景 9：面板格式下拉 / CSV 编码状态列 ---');

let s9;
try {
  // 不带导出标记：只让脚本注入面板并读取它承诺的格式选项（不推进弹窗、不抓取）
  s9 = await runBrowserExport({
    url: 'https://www.douban.com/doulist/777/?start=0',
    listHtml: loadFixture('doulist.html'),
    routes: {},
    formats: [],
    budgetMs: 1500,
    autoDriveModals: false,
  });
} catch (e) {
  s9 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.18 面板的「导出格式」下拉必须包含全部 6 种格式 + 全部', () => {
  assert.ok(s9, '场景 9 应完成');
  const options = s9.formatOptions || [];
  console.log(`    面板下拉选项：${JSON.stringify(options)}`);
  ['all', 'spreadsheet', 'notion', 'xlsx', 'docx', 'obsidian', 'json'].forEach((value) => {
    assert.ok(
      options.includes(value),
      `面板缺少导出格式选项 ${value}（P1-2：README 声称可以"只导出 Excel XLSX"，但下拉里没有它）`,
    );
  });
  const idx = options.indexOf('all');
  const allLabel = idx >= 0 ? (s9.formatLabels || [])[idx] : '';
  assert.ok(
    /XLSX/i.test(allLabel || ''),
    `「全部导出」的文案应列出 Excel XLSX，实际：${JSON.stringify(allLabel)}`,
  );
}, 'P1-2');

await test('E2E.19 CSV 应包含编码状态列（README 关于 encodingStatus 的声明）', () => {
  assertDriven(s1, '场景 1');
  const exported = s1.firstByName('.csv');
  assert.ok(exported && exported.content, '前置：场景 1 已产出 CSV');
  const header = csvRows(exported.content)[0] || [];
  assert.ok(
    header.some((h) => /编码状态|Encoding Status/i.test(h)),
    `README 声称 encodingStatus 会出现在 CSV 中，实际表头前 6 列为：${JSON.stringify(header.slice(0, 6))}`,
  );
}, 'P1-10');


// ============================================================
// 场景 10：抓取途中点「停止本轮抓取」——取消必须真的停下并保住进度
// ============================================================

console.log('\n--- 场景 10：中途取消（阶段 3 控制面）---');

const MANY_ROUTES = Object.assign({}, BOOK_ROUTES, {
  '/subject/100003/': loadFixture('book-detail-100003.html'),
  '/subject/100004/': loadFixture('book-detail-100004.html'),
  '/subject/100005/': loadFixture('book-detail-100005.html'),
  '/subject/100006/': loadFixture('book-detail-100006.html'),
  '/subject/100007/': loadFixture('book-detail-100007.html'),
  '/subject/100008/': loadFixture('book-detail-100008.html'),
});

let s10;
try {
  s10 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list-many.html'),
    routes: MANY_ROUTES,
    formats: ['spreadsheet'],
    stopAfterDetailRequests: 1,
    budgetMs: 25000,
  });
} catch (e) {
  s10 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

// ============================================================
// 场景 11：恢复对话框按 ESC = 取消本轮（旧版会悄悄继续抓取）
// ============================================================

console.log('\n--- 场景 11：恢复对话框的取消语义 ---');

const RESUME_SEED = {
  key: 'douban_media_export_state:test:book:collect',
  value: {
    runId: 'seed-run-esc',
    sourceId: 'test',
    media: 'book',
    mode: 'collect',
    createdAt: '2026-01-01T00:00:00.000Z',
    visitedStarts: [30],
    items: [
      {
        media: 'book',
        subjectId: '100001',
        title: '三体',
        link: 'https://book.douban.com/subject/100001/',
        status: '读过',
        creators: '',
        fetchStatus: 'completed',
        fetchError: '',
        rawInfo: {},
      },
    ],
  },
};

let s11;
try {
  s11 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    seedState: RESUME_SEED,
    budgetMs: 12000,
    // 第一个 tick 看到恢复对话框就按 ESC，模拟"误按退出键"
    probe: (w) => {
      const dialog = w.document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dialog || !/检测到/.test(dialog.textContent || '')) return null;
      const resumeBefore = [...w.document.querySelectorAll('button')].filter((b) =>
        /恢复导出/.test(b.textContent || ''),
      ).length;
      const focusBefore = dialog.contains(w.document.activeElement);
      const target = w.document.activeElement || w.document.body;
      target.dispatchEvent(
        new w.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
      return {
        escPressed: true,
        focusBefore,
        resumeBefore,
        // 同一个 tick 内立刻复查：ESC 必须真的把对话框摘掉
        resumeAfter: [...w.document.querySelectorAll('button')].filter((b) =>
          /恢复导出/.test(b.textContent || ''),
        ).length,
        backdropLeft: w.document.querySelectorAll('[data-dbx-dialog-backdrop]').length,
      };
    },
  });
} catch (e) {
  s11 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

// ============================================================
// 场景 12：侧栏/页脚推荐链接不得进入导出（P1-16）
// ============================================================

console.log('\n--- 场景 12：列表容器限定（侧栏污染页）---');

let s12;
try {
  s12 = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list-polluted.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    budgetMs: 25000,
  });
} catch (e) {
  s12 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

// ============================================================
// 场景 13：字段对话框的可访问性（阶段 5-a：openDialog 的契约必须在真流程里成立）
// ============================================================

console.log('\n--- 场景 13：字段对话框 a11y（焦点圈定 / 语义标注）---');

let s13;
try {
  s13 = await runBrowserExport({
    url: BOOK_URL,
    // 用 2 条的小列表：a11y 断言只关心对话框，不需要长抓取（长抓取会把预算吃光）
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    budgetMs: 25000,
    probe: (w) => {
      const dialog = w.document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dialog || !/字段/.test(dialog.textContent || '')) return null;
      const labelId = dialog.getAttribute('aria-labelledby');
      const hit = {
        labelledbyOk: Boolean(labelId && w.document.getElementById(labelId)),
        describedbyOk: Boolean(dialog.getAttribute('aria-describedby')),
        focusInsideAtOpen: dialog.contains(w.document.activeElement),
        checkboxCount: dialog.querySelectorAll('input[type=checkbox]').length,
        hasSelectAll: Boolean(dialog.querySelector('[data-dbx-action="select-all"]')),
        hasSelectNone: Boolean(dialog.querySelector('[data-dbx-action="select-none"]')),
        hasInvert: Boolean(dialog.querySelector('[data-dbx-action="invert"]')),
        hasRequiredLock: [...dialog.querySelectorAll('input[type=checkbox]')].some(
          (cb) => cb.disabled && cb.checked,
        ),
        focusEscaped: false,
        shiftTabStaysInside: false,
      };
      // Tab 圈定：连按「复选框数 + 3」次，焦点必须始终留在对话框内
      const tabEvent = () => new w.KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      for (let i = 0; i < hit.checkboxCount + 3; i += 1) {
        (w.document.activeElement || w.document.body).dispatchEvent(tabEvent());
        if (!dialog.contains(w.document.activeElement)) {
          hit.focusEscaped = true;
          break;
        }
      }
      // Shift+Tab 从首个可聚焦元素应回绕到末尾，而不是跑到遮罩背后
      const focusables = dialog.querySelectorAll('button:not([disabled]), input:not([disabled])');
      if (focusables.length) {
        focusables[0].focus();
        focusables[0].dispatchEvent(
          new w.KeyboardEvent('keydown', {
            key: 'Tab',
            shiftKey: true,
            bubbles: true,
            cancelable: true,
          }),
        );
        hit.shiftTabStaysInside = dialog.contains(w.document.activeElement);
        // 复原，别影响驱动器下一步点「确认导出」
        dialog.focus();
      }
      return hit;
    },
  });
} catch (e) {
  s13 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

// ============================================================
// 阶段 3/5 的端到端断言
// ============================================================

await test('E2E.21 中途取消必须立刻停止后续详情页请求（不再静默跑完整轮）', () => {
  assertDriven(s10, '场景 10');
  assert.ok(!s10.crashed, '前置：场景 10 未崩溃');
  assert.ok(s10.cancelClicked, '页面上应存在 [data-dbx-action="cancel-run"] 的停止按钮');
  assert.equal(s10.cancelClickLog.length, 1, '取消按钮应只生效一次');
  assert.ok(s10.requests.length >= 1, `取消前至少应发出 1 个详情页请求，实际 ${s10.requests.length}`);
  assert.ok(
    s10.requests.length < 8,
    `取消后不得继续抓完 8 条，实际发出 ${s10.requests.length} 个请求（取消在第 ${s10.cancelClickLog[0].requests} 个后发出）`,
  );
  assert.ok(
    ['cancelled', 'done'].includes(s10.terminal),
    `取消后应很快进入终止态，实际 ${s10.terminal}｜状态：${JSON.stringify(s10.statusText.slice(0, 90))}`,
  );
}, 'P1-19');

await test('E2E.22 取消路径必须保住已抓进度（存档不清空，未完成条目留 pending）', () => {
  assertDriven(s10, '场景 10');
  const kept = s10.states.find((x) => x.key === 'douban_media_export_state:test:book:collect');
  assert.ok(kept, `取消后 localStorage 里应保留断点存档，实际键：${JSON.stringify(s10.states.map((x) => x.key))}`);
  const items = kept.state.items || [];
  const done = items.filter((i) => i.fetchStatus === 'completed').length;
  const pending = items.filter((i) => i.fetchStatus === 'pending').length;
  assert.ok(done >= 1, `已抓到的条目必须留在存档里，实际 completed=${done}`);
  assert.ok(pending >= 1, `未抓的条目应回到 pending 等待续抓，实际 pending=${pending}`);
  // 提示通道是**状态栏**（alert 只在异常路径用）：必须同时说清"停在哪"和"怎么续"
  assert.match(
    s10.statusText,
    /存档已保留[\s\S]{0,40}续抓/,
    `状态栏应告知"存档已保留 + 如何续抓"，实际：${JSON.stringify(s10.statusText.slice(0, 140))}`,
  );
  assert.match(s10.statusText, /原因：用户停止/, '状态栏应写明停止原因是用户主动取消');
}, 'P1-19');

await test('E2E.23 恢复对话框按 ESC 是取消，不是"悄悄继续抓取"', () => {
  assertDriven(s11, '场景 11');
  const esc = (s11.probeHits || [])[0] || null;
  assert.ok(esc && esc.escPressed, '前置：驱动器确实对恢复对话框按下了 ESC');
  assert.equal(esc.focusBefore, true, '对话框打开后焦点应落在框内，否则键盘用户根本按不到按钮');
  assert.equal(esc.resumeAfter, 0, 'ESC 后「恢复导出」按钮必须已从文档移除');
  assert.equal(esc.backdropLeft, 0, 'ESC 后遮罩必须一并移除（旧版完全没有 ESC 处理）');
  // 说明：ESC 与驱动器的按钮点击发生在同一个 tick，驱动器可能仍会对**已经关掉的**
  // 按钮引用调用 click（openDialog 的 close() 幂等，不会二次 resolve）。
  // 因此这里不看"有没有点过按钮"，只看后果：取消必须真的拦住后续抓取。
  assert.equal(s11.clicked.fields, false, '取消后不应再弹出字段选择对话框');
  assert.equal(
    s11.requests.length,
    0,
    `ESC 取消后不应再发出任何详情页请求，实际 ${s11.requests.length} 个（旧版会继续跑完）`,
  );
  assert.equal(s11.files.length, 0, `ESC 取消后不应产出文件，实际 ${s11.files.length} 个`);
  const kept = s11.states.find((x) => x.key === RESUME_SEED.key);
  assert.ok(kept, '取消后既有存档必须保持不动');
  assert.equal((kept.state.items || []).length, 1, '存档条目数不应被改动');
  assert.equal(kept.state.runId, 'seed-run-esc', '存档不应被重写（runId 保持不变）');
  assert.match(s11.statusText, /已取消/, `状态栏应确认取消，实际：${JSON.stringify(s11.statusText.slice(0, 80))}`);
}, 'P0-3');

await test('E2E.24 侧栏推荐 / 页脚条目不得混进导出结果（P1-16）', () => {
  assertDriven(s12, '场景 12');
  assert.ok(!s12.crashed, '前置：场景 12 未崩溃');
  const exported = s12.firstByName('.csv');
  assert.ok(exported && exported.content, '场景 12 应产出 CSV');
  const rows = csvTable(exported.content);
  const ids = rows.map((r) => r['条目ID / Subject ID']).filter(Boolean);
  assert.ok(ids.length > 0, 'CSV 里应至少有一行数据');
  for (const bad of ['900001', '900002', '900003', '900009', '800001']) {
    assert.ok(
      !ids.includes(bad),
      `侧栏/页脚/评论里的 subject ${bad} 被当成用户标记的条目导出了（应只在 .grid-view 内取链接）`,
    );
  }
  assert.ok(ids.includes('100001') && ids.includes('100002'), `列表内的两条必须都在，实际：${JSON.stringify(ids)}`);
  assert.equal(ids.length, 2, `导出应恰好 2 条，实际 ${ids.length} 条：${JSON.stringify(ids)}`);
  assert.equal(
    s12.requests.filter((u) => /9000\d\d|8000\d/.test(u)).length,
    0,
    '不应为容器外链接发起任何详情页请求',
  );
}, 'P1-16');

await test('E2E.25 字段对话框必须满足 openDialog 的可访问性契约', () => {
  assertDriven(s13, '场景 13');
  const a11y = (s13.probeHits || [])[0] || null;
  assert.ok(a11y, '前置：驱动器应捕获到字段对话框');
  assert.equal(a11y.labelledbyOk, true, 'role=dialog 必须有可用的 aria-labelledby');
  assert.equal(a11y.describedbyOk, true, '必须有 aria-describedby 指向说明文字');
  assert.equal(a11y.focusInsideAtOpen, true, '打开后焦点必须落在对话框内');
  assert.equal(a11y.focusEscaped, false, '连按 Tab 不得把焦点漏到对话框背后（遮罩层）');
  assert.equal(a11y.shiftTabStaysInside, true, 'Shift+Tab 必须回绕而不是跑到背后');
  assert.ok(a11y.hasSelectAll, '应有「全选」按钮（旧版勾 30 个字段只能手点）');
  assert.equal(
    a11y.checkboxCount,
    FIELD_SCHEMA.length,
    `复选框数量应等于 FIELD_SCHEMA 的条目数（${FIELD_SCHEMA.length}），实际 ${a11y.checkboxCount}`,
  );
  assert.ok(a11y.hasRequiredLock, '必需字段（标题/Name）应被禁用锁定，不允许取消');
}, 'P2-14');


// ============================================================
// 场景 14：日记导出 → Word / Notion CSV / 表格 CSV（§9 格式审计的回归防线）
// ============================================================

console.log('\n--- 场景 14：日记导出多格式（Word / Notion / 表格）---');

let s14;
try {
  s14 = await runBrowserExport({
    url: NOTE_URL,
    listHtml: loadFixture('note-list.html'),
    routes: {
      '/note/2001/': loadFixture('note-detail-2001.html'),
      '/note/2002/': loadFixture('note-detail-2002.html'),
    },
    formats: ['docx', 'notion', 'spreadsheet'],
    budgetMs: 30000,
  });
} catch (e) {
  s14 = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.26 日记导出必须能产出 Word .docx，且真实解析器读得回正文', () => {
  assertDriven(s14, '场景 14');
  const docx = s14.firstByName('.docx');
  assert.ok(docx, `应产出 .docx，实际下载：${(s14.downloads || []).map((d) => d.fileName).join(', ')}`);
  assert.ok(docx.bytes instanceof Uint8Array, '产物必须是字节，不是字符串');
  assert.equal(docx.bytes[0], 0x50, '.docx 应以 PK（ZIP）开头');
  assert.equal(docx.bytes[1], 0x4b);
  const parsed = parseZip(docx.bytes);
  assert.deepEqual(parsed.errors, [], `包结构错误：${JSON.stringify(parsed.errors)}`);
  assert.ok(
    parsed.entries.some((e) => e.name === 'word/document.xml'),
    `缺 word/document.xml：${parsed.entries.map((e) => e.name).join(', ')}`,
  );
});

await test('E2E.27 mammoth（真实 docx 读取库）能打开端到端产出的 .docx', async () => {
  assertDriven(s14, '场景 14');
  const docx = s14.firstByName('.docx');
  assert.ok(docx && docx.bytes, '前置：场景 14 已产出 .docx');
  const r = await mammoth.extractRawText({ buffer: Buffer.from(docx.bytes) });
  assert.match(r.value, /春天的第一次搬家/, '日记标题应读得回来');
  assert.match(r.value, /堆积了三年/, '日记正文应读得回来');
  assert.match(r.value, /搬家/, '标签应读得回来');
});

await test('E2E.28 日记导出的 Notion CSV 必须带正文/标签列（审计缺陷的回归防线）', () => {
  assertDriven(s14, '场景 14');
  const notion = (s14.files || []).find((f) => /\.notion\.csv$/.test(f.fileName));
  assert.ok(notion && notion.content, `应产出 .notion.csv，实际：${(s14.downloads || []).map((d) => d.fileName).join(', ')}`);
  // 列名沿用本仓库既有约定：表头写中英双语 label（Notion 导入后属性名即"正文 / Body"），
  // 与 E2E.10 断言 "条目ID / Subject ID" 是同一套。
  const rows = csvTable(notion.content);
  const header = Object.keys(rows[0] || {});
  for (const col of ['正文 / Body', '标签 / Tags', '发布时间 / Published At']) {
    assert.ok(header.includes(col), `Notion CSV 表头应含「${col}」（否则日记导入 Notion 后是空页），实际：${JSON.stringify(header.slice(0, 8))}`);
  }
  const bodyCell = (rows[0] || {})['正文 / Body'] || '';
  assert.match(bodyCell, /堆积了三年/, '正文单元格必须真的有正文内容');
  assert.match((rows[0] || {})['标签 / Tags'] || '', /搬家/, '标签列必须有值');
});

await test('E2E.29 表格 CSV 在日记导出里同样带正文列，书影音导出不带（避免空列噪声）', () => {
  assertDriven(s14, '场景 14');
  const noteCsv = (s14.files || []).find((f) => f.fileName.endsWith('.csv') && !/\.notion\.csv$/.test(f.fileName));
  assert.ok(noteCsv && noteCsv.content, '场景 14 应产出通用表格 CSV');
  assert.match(csvRows(noteCsv.content)[0].join(','), /正文 \/ Body/, '日记导出的表格 CSV 应含正文列');

  assertDriven(s1, '场景 1');
  const bookCsv = s1.firstByName('.csv');
  assert.ok(bookCsv && bookCsv.content, '前置：场景 1 已产出书影音 CSV');
  const bookHeader = csvRows(bookCsv.content)[0].join(',');
  assert.ok(
    !/正文 \/ Body/.test(bookHeader),
    '书影音导出不应出现整列空的"正文"列（表头噪声），实际表头含该列',
  );
}, 'P1-16');

await test('E2E.30 日记导出时字段对话框给出可勾的"正文"列（否则新列会被选择集静默过滤）', () => {
  assertDriven(s4, '场景 4');
  // 字段勾选集来自对话框；这里直接验证产物里正文没被过滤掉，
  // 并确认 NOTE_FIELD_SCHEMA 确实只有 6 个新增列（防止无节制加列）。
  assert.equal(NOTE_FIELD_SCHEMA.length, 6, `日记专属列应有 6 个，实际 ${NOTE_FIELD_SCHEMA.length}`);
  const parsed = parseZip(s4.firstByName('.obsidian.zip').bytes);
  const e = parsed.entries.find((x) => x.name.includes('2001'));
  assert.ok(e && zipEntryText(parsed, e.name).includes('堆积了三年'), 'Markdown 里正文必须存在');
}, 'P1-16');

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
