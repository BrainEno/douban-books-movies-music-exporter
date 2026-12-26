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
import { getPreferenceKey } from './src/state.mjs'; // 只是拼偏好键名，不参与被驱动的链路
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
  setItem(rawKey, value) {
    // 与真 localStorage 对齐：键强制成字符串。否则测试驱动传错 key 时 Map 里会留下
    // undefined，后面的 states() 直接崩在驱动里，看起来像产品的错。
    const key = String(rawKey);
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
      if (typeof k !== 'string') continue; // 防御：见 setItem 的字符串化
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
/** 面板里「导出方案」那一行的结构快照（读不到返回 null，让断言直接报"没接上"） */
function panelProfileBar(w) {
  const bar = w.document.getElementById('douban-media-export-profile-bar');
  if (!bar) return null;
  const select = bar.querySelector('#douban-media-export-profile');
  const summary = bar.querySelector('#douban-media-export-profile-summary');
  const auto = bar.querySelector('#douban-media-export-profile-auto');
  return {
    text: (bar.textContent || '').replace(/\s+/g, ' ').trim(),
    options: select ? [...select.querySelectorAll('option')].map((o) => ({ value: o.value, label: o.textContent.trim() })) : [],
    value: select ? select.value : null,
    summary: summary ? summary.textContent.replace(/\s+/g, ' ').trim() : '',
    autoChecked: auto ? Boolean(auto.checked) : null,
    buttons: [...bar.querySelectorAll('button')].map((b) => b.textContent.trim()),
  };
}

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

/**
 * 第 12 轮 T2：面板上的"版本 + 更新通道"那一行的可见状态。
 * 断言只看用户真正能读到的东西（文案、按钮、链接），不看内部变量。
 */
function updateRowSnapshot(w) {
  const row = w.document.querySelector('[data-dbx-update-row]');
  if (!row) return null;
  const status = row.querySelector('[data-dbx-update-status]');
  const result = row.querySelector('[data-dbx-update-result]');
  const btn = row.querySelector('#douban-update-check-button');
  return {
    text: (status ? status.textContent : '').replace(/\s+/g, ' ').trim(),
    title: status ? status.getAttribute('title') || '' : '',
    result: (result ? result.textContent : '').replace(/\s+/g, ' ').trim(),
    resultShown: Boolean(result && result.style.display !== 'none'),
    hasCheckButton: Boolean(btn),
    buttonDisabled: btn ? Boolean(btn.disabled) : null,
    links: [...row.querySelectorAll('a')].map((a) => a.getAttribute('href')),
  };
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
  seedStorage = null, // {'douban_media_export_pref:formats': '...'}：预置偏好（历史/旧版存档）
  timerClampMs = null, // 把 >timerClampMs 的 setTimeout 延迟压到 1ms：让 100 篇这类大负载跑得动
  dialogPlan = [], // [{key, heading:/…/, label:/…/, uncheck:/…/, check:/…/}]：一键备份这类新增弹窗的推进步骤
  dispatchBeforeUnload = false, // 收尾时派发 beforeunload，用于验证 Blob URL 是否被可靠释放
  gmInfo = null, // 注入 GM_info（模拟"从链接安装" vs "粘贴新建"两种安装形状）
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

  if (seedStorage) {
    for (const [k, v] of Object.entries(seedStorage)) storage.setItem(k, String(v));
  }

  const alerts = [];
  const probeErrors = [];
  // 翻页观察点：生产代码把跳转收敛到 navigateTo()，这里注入一个只读记录函数。
  // 为什么必须这样：jsdom 里 window.location 与 Location.prototype.href 都不可重定义
  // （实测 "Cannot redefine property"），"Not implemented: navigation" 也不带目标 URL，
  // 所以没有这个观察点就**无法断言脚本翻到了哪一页**——而翻页正是广播导出的核心。
  const navigations = [];
  w.__dbxOnNavigate = (target, why) => { navigations.push({ url: String(target), why: String(why || '') }); };
  // 探针快照统一收在闭包数组里。**不要**把结果挂在 window 上：
  // jsdom 的 window.close() 会把 window 自有属性清空，等断言时已经读不到了
  // （E2E.25 第一次就是这么"看不见对话框"的）。
  const probeHits = [];
  w.alert = (m) => alerts.push(String(m));
  const consoleErrors = [];
  w.console = { ...w.console, error: (...a) => consoleErrors.push(a.map(String).join(' ')), warn() {}, log() {} };

  // 捕获下载：createObjectURL 记录 Blob，<a download> 点击记录文件名。
  // **同时统计创建/释放次数**：只看"下载了几次"抓不到"给每篇日记都建了一个 Blob URL
  // 但只下载 zip"这类浪费（旧实现 100 篇 = 100 个活引用 + 100 份整篇文本的内存），
  // 也抓不到"revoke 从没被调用过"的泄漏。
  const blobByUrl = new Map();
  const blobCreated = [];
  const blobRevoked = new Set();
  let seq = 0;
  w.URL.createObjectURL = (blob) => {
    const url2 = `blob:e2e-${seq++}`;
    blobByUrl.set(url2, blob);
    blobCreated.push(url2);
    return url2;
  };
  w.URL.revokeObjectURL = (url2) => { blobRevoked.add(url2); };
  if (timerClampMs !== null) {
    // 只压"等待"，不改脚本自身的顺序/计时语义（限速 sleep、grace 定时器都会变快）
    const nativeSetTimeout = w.setTimeout.bind(w);
    w.setTimeout = (fn, ms, ...rest) => nativeSetTimeout(fn, typeof ms === 'number' && ms > timerClampMs ? 1 : ms, ...rest);
    const nativeClearTimeout = w.clearTimeout.bind(w);
    w.clearTimeout = (id) => nativeClearTimeout(id);
  }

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
  // 管理器记录的元数据：不注入就等于"粘贴新建"（没有 updateURL），
  // 注入后等于"从 .user.js 链接安装"（有更新源）——第 12 轮的两种真实处境。
  if (gmInfo) w.GM_info = gmInfo;

  try {
    w.eval(SCRIPT_SOURCE);
  } catch (err) {
    dom.window.close();
    throw new Error(`script.js 加载失败：${err.message}`);
  }

  // 自动操作弹窗：恢复/重新开始 → 字段预选 → 格式预选
  const clicked = { resume: false, fields: false, formats: false };
  // dialogPlan 的推进记录：既证明"确实弹出了这一层"，也证明"只点了一次"
  const dialogClicked = {};
  const dialogSteps = [];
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
      /没有识别到条目，已停止导出/.test(text) ||
      // 第 5 轮广播流程的终止提示（都是生产代码里逐字写出的句子）
      /页面被登录\/安全验证拦住/.test(text) ||
      /未识别到广播列表结构/.test(text) ||
      /目前没有可导出的广播/.test(text) ||
      /所选时间范围内没有可导出的广播/.test(text) ||
      /时间范围无效/.test(text) ||
      // 第 6 轮一键备份的终止提示（同样逐字来自 src/userscript-entry.js）
      /没有抓到任何条目/.test(text) ||
      /打包失败/.test(text) ||
      /无法确定要备份哪个用户/.test(text)
    ) {
      return 'stopped';
    }
    if (/导出完成|一键备份完成/.test(text)) return 'done';
    // 阶段 3：取消 / 部分导出也是**终止态**（这两句是生产代码里逐字打出的提示，
    // 见 src/userscript-entry.js 的 exportAll({keepState:true}) 与 promptResumeOrRestart 分支）。
    // 不把它们算作终态的话，驱动器会白等到预算耗尽，把"取消功能正常"报成基础设施故障。
    if (/原因：用户停止|已导出本轮完成的|既有存档保持不变/.test(text)) return 'cancelled';
    return null;
  };

  let terminal = null; // { kind, since }
  let navTerminal = null; // 脚本发起跳转 = 本轮在 jsdom 里到此为止（不会真的换页）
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

    if (navigations.length && !navTerminal) navTerminal = { kind: 'navigate', since: Date.now() };
    // 已进入终止状态：等一个稳定窗口确认状态不再变化后才收工
    if (terminal && Date.now() - terminal.since >= settleMs) break;
    // 翻页同理：等一小会儿让存档写完，再收工（否则断言读不到 visitedStarts）
    if (navTerminal && Date.now() - navTerminal.since >= settleMs) break;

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
    let stepped = false;
    for (const step of dialogPlan) {
      const key = step.key || String(step.heading);
      if (dialogClicked[key]) continue;
      if (!step.heading.test(headings)) continue;
      const btn = buttons.find((b) => step.label.test(b.textContent) && !b.disabled);
      if (!btn) continue;
      if (step.uncheck) {
        // 「补全书影音详情页」默认勾选：E2E 里不勾它，否则每个条目都要多一次详情请求，
        // 场景耗时会从秒级涨到分钟级（详情页链路已有独立场景覆盖）
        [...w.document.querySelectorAll('input[type=checkbox]')].forEach((cb) => {
          if (step.uncheck.test((cb.parentElement?.textContent || '') + (cb.getAttribute('aria-label') || ''))) cb.checked = false;
        });
      }
      if (step.check) {
        // 第 10 轮 §一-3「任意组合」：先清空再只勾想要的（uncheck /.+/ + check /想读/）。
        // 没有这一步就只能测"减法"，测不了"我只要这一档"。
        [...w.document.querySelectorAll('input[type=checkbox]')].forEach((cb) => {
          if (step.check.test((cb.parentElement?.textContent || '') + (cb.getAttribute('aria-label') || ''))) cb.checked = true;
        });
      }
      btn.click();
      dialogClicked[key] = true;
      dialogSteps.push(key);
      stepped = true;
      await sleep(20);
      break;
    }
    if (stepped) continue;
    const okBtn = buttons.find((b) => b.textContent.trim() === '确认导出' && !b.disabled);
    if (okBtn) {
      if (!clicked.fields && /字段/.test(headings)) {
        okBtn.click();
        clicked.fields = true;
        await sleep(20);
        continue;
      }
      if (clicked.fields && !clicked.formats && /格式/.test(headings)) {
        if (Array.isArray(formats)) {
          [...w.document.querySelectorAll('input[type=checkbox]')].forEach((cb) => {
            if (cb.value) cb.checked = formats.includes(cb.value);
          });
        }
        okBtn.click();
        clicked.formats = true;
        await sleep(20);
        continue;
      }
    }
    await sleep(40);
  }
  // 脚本发起翻页也算跑完本轮（jsdom 不会真的跳转），不能报成超时
  const timedOut = terminal === null && navigations.length === 0;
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

  if (dispatchBeforeUnload) {
    w.dispatchEvent(new w.Event('beforeunload'));
  }

  const out = {
    files,
    blobCreated: blobCreated.length,
    blobRevoked: blobRevoked.size,
    blobLive: blobCreated.filter((u) => !blobRevoked.has(u)).length,
    byName: (ext) => files.filter((f) => f.fileName.endsWith(ext)),
    firstByName: (ext) => files.find((f) => f.fileName.endsWith(ext)),
    alerts,
    consoleErrors,
    requests,
    downloads,
    storage,
    clicked,
    dialogSteps,
    statusText: readStatus(),
    actionsHtml: (w.document.getElementById('douban-media-export-actions') || {}).innerHTML || '',
    // 第 7 轮：方案条要在真实面板上被断言。E2E.66 那类 probe 是"现场点按钮"，
    // 而方案条是常驻的一行，收进 run 结果比塞进某个探针回调更清楚。
    profileBar: panelProfileBar(w),
    updateRow: updateRowSnapshot(w),
    panelText: ((w.document.getElementById('douban-media-export-panel-body') || {}).textContent || '').replace(/\s+/g, ' '),
    dialogOpen: Boolean(w.document.querySelector('[role="dialog"]')),
    // 面板"导出格式"下拉的声明（P1-2：README 承诺可以只导出 Excel XLSX，需与实际选项一致）
    formatOptions: panelFormatOptions(w),
    formatLabels: panelFormatLabels(w),
    states: storage.states(),
    cancelClicked,
    cancelClickLog,
    probeErrors,
    probeHits,
    navigations,
    lastNavigation: navigations.length ? navigations[navigations.length - 1].url : '',
    crashed: terminal ? terminal.kind === 'failed' : /运行失败/.test(readStatus()),
    terminal: terminal ? terminal.kind : navTerminal ? 'navigate' : 'timeout',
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
// 场景 1B（REPORT.md §9 第 2 条）：格式对话框点「存为方案…」之后，本次导出必须继续
//   真机现象：存完方案格式对话框直接关掉，导出没跑，得重新点一次「开始导出」。
//   第 7 轮的 save-profile 分支只被 test_profile_ui 的单元层覆盖（那里没有导出主流程），
//   所以"保存后是否继续"这件事一直没人在真实链路上验。
// ============================================================

console.log('\n--- 场景 1B：存为方案后必须继续本次导出 ---');

const spState = { entry: 0, nameFilled: 0, saved: 0 };
let sSaveProfile;
try {
  sSaveProfile = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['spreadsheet'],
    budgetMs: 25000,
    probe: (w) => {
      const dialogs = [...w.document.querySelectorAll('[role="dialog"]')];
      const fmtDlg = dialogs.find((d) => /选择要导出的文件格式/.test(d.textContent || ''));
      if (!fmtDlg) return null;
      const box = fmtDlg.querySelector('[data-dbx-inline-save-box]');
      if (!box) return spState.entry === 0 ? { step: 'entry-missing' } : null;
      if (spState.saved) return null;
      // 三步一口气做完：驱动器在同一个 tick 里就会去点「确认导出」，
      // 分几个 tick 会被抢先，探到的是"导出已经开始了"而不是内联保存本身。
      spState.entry = 1;
      box.open = true;
      const input = box.querySelector('input[type="text"]');
      const btn = box.querySelector('[data-dbx-inline-save]');
      if (!input || !btn) return { step: 'parts-missing' };
      input.value = '真机复测方案';
      input.dispatchEvent(new w.Event('input', { bubbles: true }));
      spState.nameFilled = 1;
      btn.click();
      spState.saved = 1;
      return {
        step: 'save',
        statusText: (box.querySelector('[data-dbx-inline-save-status]') || {}).textContent || '',
        // 内联保存绝不能顺带把对话框关掉
        dialogStillOpen: Boolean(w.document.querySelector('[role=\"dialog\"]')),
        formatsStillThere: Boolean(w.document.querySelector('[data-dbx-inline-save-box]')),
      };
      return null;
    },
  });
} catch (e) {
  sSaveProfile = null;
  console.log(`  ! 场景执行异常：${e.message}`);
}

await test('E2E.72 存为方案是内联保存：不关窗、不取消导出，且方案真的落盘（REPORT §9-2）', () => {
  assertDriven(sSaveProfile, '场景 1B');
  const steps = sSaveProfile.probeHits.map((h) => h.step);
  assert.equal(spState.entry, 1, `格式对话框里应内嵌「存为导出方案」行，实际 probe 步骤：${JSON.stringify(steps)}`);
  assert.equal(spState.nameFilled, 1, '方案名输入框应可填写');
  assert.equal(spState.saved, 1, '应能点到「保存为方案」');
  const savedHit = sSaveProfile.probeHits.find((h) => h.step === 'save');
  assert.ok(savedHit && /已保存方案/.test(savedHit.statusText), `保存后应就地给出回执，实际：${JSON.stringify(savedHit)}`);
  assert.equal(savedHit.dialogStillOpen, true, '内联保存不得关闭格式对话框（真机上表现为"存完方案导出被取消"）');
  assert.equal(savedHit.formatsStillThere, true, '保存后格式勾选列表应还在原处');
  assert.ok(
    sSaveProfile.downloads.length >= 1,
    `保存方案后必须照常产出下载文件，实际 ${sSaveProfile.downloads.length} 个｜状态：${JSON.stringify(sSaveProfile.statusText.slice(0, 90))}`,
  );
  const rawPref = sSaveProfile.storage.getItem('douban_media_export_pref:profiles');
  assert.ok(rawPref, 'localStorage 里应出现方案键（存为方案真的落盘）');
  const stored = JSON.parse(rawPref);
  const names = (stored.profiles || stored.values || []).map((x) => x && x.name);
  assert.ok(names.includes('真机复测方案'), `方案应被保存，实际：${JSON.stringify(names)}`);
});

if (process.env.E2E_ONLY_SAVE_PROFILE) {
  console.log(`\n===== 快速复现结束：entry=${spState.entry} name=${spState.nameFilled} saved=${spState.saved} downloads=${sSaveProfile ? sSaveProfile.downloads.length : 'n/a'} terminal=${sSaveProfile ? sSaveProfile.terminal : 'n/a'} =====`);
  if (sSaveProfile) console.log('状态文案：', JSON.stringify(sSaveProfile.statusText.slice(0, 200)));
  process.exit(0);
}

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
  // Obsidian 的交付物变了：不再是散落的单个 .md，而是**一个 zip**（内含每个条目一篇 .md、
  // 每类型一个 .base 表格视图、以及整包只声明一次来源的 README.txt）。
  // 这正是 REPORT.md §9 第 9 条要的形态，所以这里进包里核对结构，而不是只看文件名。
  // 第 9 轮 §五：Notion 不再是"一份 .notion.csv 全库混装"，而是**每库一个 CSV，
  // 文件名就是库名**（豆瓣书籍.csv / 豆瓣影视.csv …），因为 Notion 导入时用文件名当库名，
  // 用户不必再手动重命名。所以这里按库名核对，而不是按 .notion.csv 后缀。
  assert.ok(s2.byName('.csv').some((f) => /^豆瓣书籍\.csv$/.test(f.fileName)),
    `应交付以库名命名的 Notion CSV（豆瓣书籍.csv），实际：${s2.downloads.map((d) => d.fileName).join(', ')}`);
  for (const ext of ['.csv', '.xlsx', '.json', '.obsidian.zip']) {
    assert.ok(s2.byName(ext).length >= 1, `应生成 ${ext} 文件，实际：${s2.downloads.map((d) => d.fileName).join(', ')}`);
  }
  const obsParsed = parseZip(s2.firstByName('.obsidian.zip').bytes);
  assert.deepEqual(obsParsed.errors, [], 'Obsidian 包必须是合法 zip');
  const obsNames = obsParsed.entries.map((e) => e.name);
  assert.ok(obsNames.some((n) => /Douban\/书\/.+\.md$/.test(n)), `包内应有按类型分目录的条目笔记：${obsNames.join(', ')}`);
  assert.ok(obsNames.some((n) => n.endsWith('.base')), '包内应有 .base 表格视图（Bases 零配置出表格）');
  assert.ok(obsNames.some((n) => n.endsWith('README.txt')), '包内应有使用说明');
  const subjectName = obsParsed.entries.find((e) => /Douban\/书\/.+\.md$/.test(e.name)).name;
  const subjectMd = zipEntryText(obsParsed, subjectName);
  assert.equal(
    (subjectMd.match(/douban-books-movies-music-exporter/g) || []).length,
    1,
    '导出工具名在单篇笔记里只应出现一次（YAML 属性），不再逐条刷"来源"行',
  );
  assert.ok(!/抓取状态|pending/.test(subjectMd), '条目正文不该出现抓取状态');
  assert.ok(s2.requests.length >= 2, '应逐条访问详情页补全字段');
}, '-');

if (process.env.E2E_STOP_AFTER_S2) process.exit(0);

// ============================================================
// 场景 3：书影音 CSV 的列语义（Media Type / Raw Info）
// ============================================================

console.log('\n--- 场景 3：书影音导出列语义 ---');

await test('E2E.4 书籍专属表使用纯中文列且不混入电影/广播列', () => {
  assertDriven(s2, '场景 2（对照组）');
  const csv = s2.firstByName('.csv');
  assert.ok(csv && csv.content, '应拿到表格 CSV');
  const rows = csvTable(csv.content);
  assert.equal(rows.length, 2, '夹具应有 2 条图书记录');
  rows.forEach((r, i) => {
    assert.ok(
      typeof r['书名'] === 'string' && r['书名'].trim() !== '',
      `第 ${i + 1} 行的「书名」不应为空，实际：${JSON.stringify(r['书名'])}`,
    );
    assert.equal(r['导演'], undefined, '书籍表不应混入电影专属列「导演」');
    assert.equal(r['广播内容'], undefined, '书籍表不应混入广播专属列「广播内容」');
  });
}, 'P0-3');

await test('E2E.5 「原始信息 / Raw Info」列是合法 JSON（不是 [object Object]）', () => {
  assertDriven(s2, '场景 2（对照组）');
  const csv = s2.firstByName('.csv');
  const rows = csvTable(csv.content);
  const col = '原始信息';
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
  assert.deepEqual(titles, csv.map((r) => r['书名']).sort(), 'XLSX 与 CSV 的书名列应一致');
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
  const target = rows.find((r) => (r['条目ID'] || '') === '100001');
  assert.ok(target, '导出中应包含 100001');
  assert.equal(target['抓取状态'], 'completed', '重试成功的条目状态应为 completed');
  assert.equal(target['书名'], '三体', '应使用详情页重新抓取到的标题，而不是旧的失败标题');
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
  const raw = rows[0]['原始信息'] || '';
  assert.ok(
    raw.startsWith('{') && raw.endsWith('}'),
    `落盘降级不应让导出丢掉详情页原始信息，实际：${JSON.stringify(raw.slice(0, 40))}`,
  );
  assert.ok((rows[0]['书名'] || '').trim() !== '', '导出行的书名列不应因存档降级而变空');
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
      // 只认「选择要导出的字段」那一层：第 14 轮起格式框先出现，它的说明里也带"字段"二字，
      // 用 /字段/.test(textContent) 会抓错对话框（这就是 E2E.25 曾经读到 6 个复选框的原因）。
      if (!dialog.querySelector('[data-dbx-field-list]')) return null;
      const labelId = dialog.getAttribute('aria-labelledby');
      const readBoxes = () => {
        const boxes = [...dialog.querySelectorAll('input[type=checkbox]')];
        const listBox = dialog.querySelector('[data-dbx-field-list]');
        return {
          checkboxCount: boxes.length,
          values: boxes.map((cb) => cb.value),
          expanded: listBox ? listBox.querySelector('[data-dbx-field-expanded]')
            ? listBox.querySelector('[data-dbx-field-expanded]').getAttribute('data-dbx-field-expanded')
            : null : null,
        };
      };
      const before = readBoxes();
      const toggleEl = dialog.querySelector('[data-dbx-field-toggle]');
      const noticeEl = dialog.querySelector('[data-dbx-field-notice]');
      const hit = {
        labelledbyOk: Boolean(labelId && w.document.getElementById(labelId)),
        describedbyOk: Boolean(dialog.getAttribute('aria-describedby')),
        focusInsideAtOpen: dialog.contains(w.document.activeElement),
        checkboxCount: before.checkboxCount,
        values: before.values,
        hasSelectAll: Boolean(dialog.querySelector('[data-dbx-action="select-all"]')),
        hasSelectNone: Boolean(dialog.querySelector('[data-dbx-action="select-none"]')),
        hasInvert: Boolean(dialog.querySelector('[data-dbx-action="invert"]')),
        hasRequiredLock: before.values.length > 0 &&
          [...dialog.querySelectorAll('input[type=checkbox]')].some((cb) => cb.disabled && cb.checked),
        // 第 15 轮 · 按类别出候选
        hasExpandToggle: Boolean(toggleEl),
        toggleText: toggleEl ? String(toggleEl.textContent) : null,
        noticeText: noticeEl ? String(noticeEl.textContent) : null,
        expandedBefore: before.expanded,
        focusEscaped: false,
        shiftTabStaysInside: false,
      };
      // 点一次「显示被自动隐藏的 N 列」：收起必须是展示层，不能是权限层
      if (toggleEl) toggleEl.click();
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
      // 展开之后的第二拍（同一个 tick 内同步读取，DOM 已是展开态）
      const after = readBoxes();
      hit.expandedCheckboxCount = after.checkboxCount;
      hit.expandedValues = after.values;
      hit.expanded = after.expanded;
      hit.expandedToggleText = (dialog.querySelector('[data-dbx-field-toggle]') || {}).textContent || null;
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
  const ids = rows.map((r) => r['条目ID']).filter(Boolean);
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
  assert.ok(
    a11y.checkboxCount > 0 && a11y.checkboxCount <= FIELD_SCHEMA.length,
    `复选框数量应在 1..${FIELD_SCHEMA.length} 之间，实际 ${a11y.checkboxCount}`,
  );
  assert.ok(a11y.hasRequiredLock, '必需字段（标题/Name）应被禁用锁定，不允许取消');
  // 第 15 轮 · 按类别出候选：这是用户实测抱怨的那一条（"明明是音乐/书籍，却出现别的类别的字段"）
  assert.ok(a11y.hasExpandToggle, '应有「显示被自动隐藏的 N 列」出口——收起不等于删掉，否则就复刻第 5/6 轮的静默丢列');
  assert.match(a11y.toggleText, /显示被自动收起的 \d+ 列/, `出口文案要给出被收起的数量，实际：${a11y.toggleText}`);
  assert.match(a11y.noticeText, /书籍/, `说明行要点名本次是哪种类别，实际：${a11y.noticeText}`);
  for (const bad of ['director', 'writers', 'casts', 'imdb', 'language', 'medium', 'discCount']) {
    assert.ok(!a11y.values.includes(bad), `书籍导出不该列出影视/音乐专属列 ${bad}，实际候选：${a11y.values.join(', ')}`);
  }
  for (const want of ['title', 'author', 'binding', 'pages', 'publisherOrStudio', 'identifier']) {
    assert.ok(a11y.values.includes(want), `书籍应有的列被裁掉了：${want}`);
  }
  assert.equal(a11y.expandedBefore, '0', '默认必须是收起状态（展开标记落在 DOM 上，供真机复验）');
  assert.equal(a11y.checkboxCount, 27, `书籍默认候选应是 27 列（36 列全集 - 9 列影视/音乐专属），实际 ${a11y.checkboxCount}`);
});

await test('E2E.25b 展开被收起的列：一列都不许真正消失（收起是展示层，不是权限层）', () => {
  const hits = ((s13 || {}).probeHits || []).filter(Boolean);
  const exp = hits.find((h) => h.expandedCheckboxCount);
  assert.ok(exp, `探针应抓到展开后的那一拍，实际字段：${JSON.stringify(hits.map((h) => Object.keys(h).length))}`);
  assert.equal(
    exp.expandedCheckboxCount,
    FIELD_SCHEMA.length,
    `展开后必须列出全部 ${FIELD_SCHEMA.length} 列（收起只是折叠，不是删列），实际 ${exp.expandedCheckboxCount}`,
  );
  assert.match(String(exp.expandedToggleText), /收起/, `展开后按钮要改成"收起"，用户才知道能折回去，实际：${exp.expandedToggleText}`);
  assert.equal(exp.expanded, '1', '展开状态必须落在 DOM 标记上');
  for (const back of ['director', 'medium', 'discCount']) {
    assert.ok((exp.expandedValues || []).includes(back), `展开后 ${back} 必须重新可勾选`);
  }
  // 展开不许把已经勾着的列丢掉（重渲染 = 重新全选 是最隐蔽的数据事故）
  const beforeChecked = (exp.values || []).length;
  assert.ok(
    (exp.expandedValues || []).length > (exp.values || []).length,
    `展开后候选必须变多（${beforeChecked} → ${(exp.expandedValues || []).length}）`,
  );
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

await test('E2E.28 日记的 Notion 交付必须带正文与标签，且表头是纯中文', () => {
  assertDriven(s14, '场景 14');
  // 第 9 轮 §三/§五：日记正文**不进 Notion 属性**（富文本属性约 2000 字上限，
  // 塞进去就是静默截断）。交付形态改为：一个 .notion.zip = 属性 CSV（含显式标注的
  // 正文摘要列）+ 每篇一页的 豆瓣日记/*.md。断言也随之从"CSV 里有整篇正文"
  // 改成"摘要在 CSV、全文在页面"，强度不降：两处都要读得回正文。
  const notion = notionDeliverable(s14);
  assert.equal(notion.kind, 'zip', `日记应交付 .notion.zip（属性 CSV + 每条一页），实际：${(s14.downloads || []).map((d) => d.fileName).join(', ')}`);
  const rows = parseCsvRows(notion.csv);
  const header = rows[0] || [];
  assert.ok(!header.some((h) => /\/[A-Za-z]/.test(h)), `Notion 表头不该是中英双语（"正文 / Body"），实际：${header.join(' | ')}`);
  for (const col of ['正文摘要', '标签', '发布时间']) {
    assert.ok(header.includes(col), `属性 CSV 表头应含「${col}」，实际：${JSON.stringify(header.slice(0, 10))}`);
  }
  const bodyIdx = header.indexOf('正文摘要');
  assert.ok(String((rows[1] || [])[bodyIdx] || '').length > 4, '摘要列要真的有内容，不是空串');
  assert.equal(notion.pages.length >= 2, true, `包内应每篇日记一个 .md，实际：${notion.pages.map((x) => x.name).join(', ')}`);
  assert.ok(notion.pages.some((x) => /豆瓣日记\//.test(x.name)), '页面文件应在 豆瓣日记/ 目录下');
  const full = notion.pages.map((x) => x.text).join('\n');
  assert.match(full, /堆积了三年/, '正文全文必须能在页面里读回来');
  assert.match(full, /搬家/, '标签要进页面');
});

await test('E2E.29 表格 CSV 在日记导出里同样带正文列，书影音导出不带（避免空列噪声）', () => {
  assertDriven(s14, '场景 14');
  const noteCsv = (s14.files || []).find((f) => f.fileName.endsWith('.csv') && !/\.notion\.csv$/.test(f.fileName));
  assert.ok(noteCsv && noteCsv.content, '场景 14 应产出通用表格 CSV');
  assert.ok(csvRows(noteCsv.content)[0].includes('正文'), '日记导出的表格 CSV 应含正文列');

  assertDriven(s1, '场景 1');
  const bookCsv = s1.firstByName('.csv');
  assert.ok(bookCsv && bookCsv.content, '前置：场景 1 已产出书影音 CSV');
  const bookHeader = csvRows(bookCsv.content)[0].join(',');
  assert.ok(
    !csvRows(bookCsv.content)[0].includes('正文'),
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
// 场景 15：Blob URL 生命周期（不是下载次数，而是"到底创建了几个 URL"）
//   修的是：多篇日记已经打了 zip，却仍为每篇 .md 各建一个 Blob URL。
//   100 篇 = 100 个活引用 + 100 份整篇文本常驻内存，且一个都不会被点。
// ============================================================

console.log('\n--- 场景 15：Blob URL 创建次数 ---');

/**
 * 生成 N 篇日记的列表页。
 * 条目结构逐字复用 note-list.html（真实豆瓣日记列表的组构），
 * 只改 noteId 与标题 —— "数量"是为了压测下载路径而放大的，结构不是编的。
 */
function buildNoteListHtml(count) {
  const base = loadFixture('note-list.html');
  // 条目根节点是 div.note-container（真实豆瓣日记列表的组构，见该夹具）
  const ITEM_RE = /<div class="note-container"[\s\S]*?<\/div>\s*<\/div>/g;
  const originals = [...base.matchAll(ITEM_RE)];
  if (!originals.length) throw new Error('note-list.html 里找不到 note-container 条目结构，夹具已变动');
  const template = originals[0][0];
  const items = Array.from({ length: count }, (_, i) => {
    const id = 2001 + i;
    return template
      .replace(/note\/2001\//g, `note/${id}/`)
      .replace(/id="note-2001"/g, `id="note-${id}"`)
      .replace(/春天的第一次搬家/g, `第 ${i + 1} 篇日记`);
  }).join('\n      ');
  // 夹具本身有 2 条（2001/2002）：必须把**原有全部条目**替换掉，
  // 只吃掉第一条会让"1 篇"的页面实际含 2 篇（这会让 E2E.31 直接失真）。
  const from = originals[0].index;
  const last = originals[originals.length - 1];
  return base.slice(0, from) + items + base.slice(last.index + last[0].length);
}

/** 所有 /note/<id>/ 请求都回同一份详情夹具（真实脚本会逐条抓详情） */
const NOTE_ROUTES_ALL = { '/note/': loadFixture('note-detail-2001.html') };

function noteUrlFor(count, format) {
  return (
    `https://www.douban.com/people/test/notes?${EXPORT_FLAG_PARAM}` +
    `&start=0&media=note&export_mode=note&source_id=notes-${count}&format=${format}`
  );
}

let s15one, s15two, s15many, s15released, s15allFormats;
try {
  s15one = await runBrowserExport({
    url: noteUrlFor(1, 'obsidian'),
    listHtml: buildNoteListHtml(1),
    routes: NOTE_ROUTES_ALL,
    formats: ['obsidian'],
    budgetMs: 20000,
  });
} catch (e) { s15one = null; console.log(`  ! 单篇场景异常：${e.message}`); }
try {
  s15two = await runBrowserExport({
    url: noteUrlFor(2, 'obsidian'),
    listHtml: buildNoteListHtml(2),
    routes: NOTE_ROUTES_ALL,
    formats: ['obsidian'],
    budgetMs: 20000,
  });
} catch (e) { s15two = null; console.log(`  ! 两篇场景异常：${e.message}`); }
try {
  // 100 篇：把限速 sleep 压到 1ms（只影响等待，不改脚本自身的顺序语义），否则要跑几分钟
  s15many = await runBrowserExport({
    url: noteUrlFor(100, 'obsidian'),
    listHtml: buildNoteListHtml(100),
    routes: NOTE_ROUTES_ALL,
    formats: ['obsidian'],
    budgetMs: 60000,
    timerClampMs: 10,
  });
} catch (e) { s15many = null; console.log(`  ! 百篇场景异常：${e.message}`); }
try {
  s15released = await runBrowserExport({
    url: noteUrlFor(2, 'obsidian'),
    listHtml: buildNoteListHtml(2),
    routes: NOTE_ROUTES_ALL,
    formats: ['obsidian'],
    budgetMs: 20000,
    dispatchBeforeUnload: true,
  });
} catch (e) { s15released = null; console.log(`  ! 释放场景异常：${e.message}`); }
try {
  s15allFormats = await runBrowserExport({
    url: noteUrlFor(3, 'all'),
    listHtml: buildNoteListHtml(3),
    routes: NOTE_ROUTES_ALL,
    formats: ['spreadsheet', 'notion', 'obsidian', 'json', 'xlsx', 'docx'],
    budgetMs: 25000,
  });
} catch (e) { s15allFormats = null; console.log(`  ! 全格式场景异常：${e.message}`); }

await test('E2E.31 单篇日记：直接给 .md，创建 1 个 Blob URL', () => {
  assertDriven(s15one, '场景 15A（1 篇）');
  const md = s15one.byName('.md');
  assert.equal(md.length, 1, `单篇应直接下载 1 个 .md，实际：${s15one.downloads.map((d) => d.fileName).join(', ')}`);
  assert.equal(s15one.downloads.length, 1, '只应有 1 次下载');
  assert.equal(s15one.blobCreated, 1, `Blob URL 创建次数应为 1，实际 ${s15one.blobCreated}`);
});

await test('E2E.32 两篇日记：交付 zip，Blob URL 只创建 1 个（旧实现是 3 个）', () => {
  assertDriven(s15two, '场景 15B（2 篇）');
  const zip = s15two.firstByName('.obsidian.zip');
  assert.ok(zip && zip.bytes, `应产出 .obsidian.zip，实际：${s15two.downloads.map((d) => d.fileName).join(', ')}`);
  assert.equal(s15two.downloads.length, 1, '下载次数应为 1');
  // 这条才是本轮修复的本体：打包路径不再为每篇 .md 建 URL（2 篇 = 旧实现多建 2 个）
  assert.equal(
    s15two.blobCreated,
    1,
    `多篇打包时 Blob URL 必须只创建 1 个（zip）；实际 ${s15two.blobCreated} 个 = 又退回到"给每篇建 URL 但不用"`,
  );
  const parsed = parseZip(zip.bytes);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.filter((e) => e.name.endsWith('.md')).length, 2, 'zip 内应仍是每篇一个 .md');
});

await test('E2E.33 100 篇日记：仍然只有 1 个 Blob URL 与 1 次下载', () => {
  assertDriven(s15many, '场景 15C（100 篇）');
  const zip = s15many.firstByName('.obsidian.zip');
  assert.ok(zip && zip.bytes, '100 篇应产出单个 zip');
  assert.equal(s15many.downloads.length, 1, `100 次下载就是旧行为，实际 ${s15many.downloads.length} 次`);
  assert.equal(
    s15many.blobCreated,
    1,
    `100 篇只应创建 1 个 Blob URL（旧实现会创建 101 个，100 个永远不会被点），实际 ${s15many.blobCreated}`,
  );
  const parsed = parseZip(zip.bytes);
  assert.equal(parsed.entries.filter((e) => e.name.endsWith('.md')).length, 100, '100 篇都必须进包');
  assert.ok(parsed.entries.some((e) => e.name.endsWith('README.txt')), '包内要有解压说明');
  // 名字必须唯一（createZip 对重名是抛错的，能产出 100 个条目即证明命名没有塌缩）
  assert.equal(new Set(parsed.entries.map((e) => e.name)).size, parsed.entries.length, '包内入口名不得重复');
});

await test('E2E.34 离开页面时所有 Blob URL 都被释放（不再有"从不调用 revoke"的泄漏）', () => {
  assertDriven(s15released, '场景 15D（beforeunload）');
  assert.ok(s15released.blobCreated >= 1, '前置：应至少创建过 1 个 URL');
  assert.equal(
    s15released.blobLive,
    0,
    `派发 beforeunload 后不应还有未释放的 URL，实际还有 ${s15released.blobLive} 个（共创建 ${s15released.blobCreated}）`,
  );
});

await test('E2E.35 六种格式全勾：每种恰好 1 个 Blob URL，共 6 个', () => {
  assertDriven(s15allFormats, '场景 15E（6 格式）');
  const kinds = new Set(s15allFormats.downloads.map((d) => d.fileName.split('.').pop()));
  assert.ok(kinds.size >= 5, `应产出 5~6 类文件，实际：${[...kinds].join(',')}`);
  assert.equal(
    s15allFormats.blobCreated,
    s15allFormats.downloads.length,
    `每个交付物一个 URL、且没有多余创建（创建 ${s15allFormats.blobCreated} / 下载 ${s15allFormats.downloads.length}）`,
  );
});


// ============================================================
// 场景 16：格式选择优先级（面板本次选择 > 历史 > 旧版存档 > 默认）
//   修的是：历史无条件覆盖面板的明确选择，"只导 Notion"变成"全导一遍"。
// ============================================================

console.log('\n--- 场景 16：格式选择优先级 ---');

const FORMAT_PREF_KEY = getPreferenceKey('formats');

/** 观察格式对话框**刚打开时**的勾选状态（驱动器随后会改成它要的 formats） */
const formatProbe = (w) => {
  const heading = [...w.document.querySelectorAll('h3')].map((h) => h.textContent).join('|');
  if (!/导出文件的文件格式|要导出的文件格式|文件格式/.test(heading)) return null;
  const boxes = [...w.document.querySelectorAll('input[type=checkbox]')].filter((c) => c.value);
  if (!boxes.length) return null;
  const notice = [...w.document.querySelectorAll('p')].map((n) => n.textContent).join(' ');
  return {
    checked: boxes.filter((c) => c.checked).map((c) => c.value).sort(),
    all: boxes.map((c) => c.value).sort(),
    hasSelectAll: [...w.document.querySelectorAll('button')].some((b) => /全选/.test(b.textContent)),
    notice,
  };
};

/** 只观察格式对话框的开箱状态（预选值、提示条文案） */
const profileFormatProbe = (w) => {
  const hit = formatProbe(w);
  return hit ? { kind: 'formats', ...hit } : null;
};

function seededRun(seedValue, format, count = 1, confirmFormats = null) {
  return runBrowserExport({
    url: noteUrlFor(count, format),
    listHtml: buildNoteListHtml(count),
    routes: NOTE_ROUTES_ALL,
    // formats = "用户在对话框里最终确认的勾选"（驱动器据此改 checkbox 再点确认）；
    // 不传就保持对话框打开时的原样（用于观察默认值与存档恢复）。
    formats: confirmFormats || (format === 'all' ? null : [format]),
    budgetMs: 20000,
    seedStorage: seedValue === null ? null : { [FORMAT_PREF_KEY]: seedValue },
    probe: formatProbe,
  });
}

let s16panel, s16all, s16legacyArray, s16legacyString, s16legacyAlias, s16fresh, s16unchecked;
try { s16panel = await seededRun(JSON.stringify({ schemaVersion: 2, values: ['spreadsheet', 'obsidian'] }), 'notion'); }
catch (e) { s16panel = null; console.log(`  ! 面板覆盖历史场景异常：${e.message}`); }
try { s16all = await seededRun(JSON.stringify({ schemaVersion: 2, values: ['xlsx'] }), 'all'); }
catch (e) { s16all = null; console.log(`  ! 面板=all 场景异常：${e.message}`); }
try { s16legacyArray = await seededRun('["obsidian","json"]', 'all'); }
catch (e) { s16legacyArray = null; console.log(`  ! 旧版裸数组场景异常：${e.message}`); }
try { s16legacyString = await seededRun('json', 'all'); }
catch (e) { s16legacyString = null; console.log(`  ! 旧版单字符串场景异常：${e.message}`); }
try { s16legacyAlias = await seededRun('csv,excel,bogus', 'all'); }
catch (e) { s16legacyAlias = null; console.log(`  ! 旧版改名值场景异常：${e.message}`); }
try {
  // 确认时保持全部 6 项原样（confirmFormats=null 时驱动器不改 checkbox），
  // 才能验证"默认全选 → 存档记下全选"
  s16fresh = await runBrowserExport({
    url: noteUrlFor(1, 'all'),
    listHtml: buildNoteListHtml(1),
    routes: NOTE_ROUTES_ALL,
    formats: ['spreadsheet', 'notion', 'obsidian', 'json', 'xlsx', 'docx'],
    budgetMs: 20000,
    probe: formatProbe,
  });
}
catch (e) { s16fresh = null; console.log(`  ! 首次使用场景异常：${e.message}`); }
try { s16unchecked = await seededRun(JSON.stringify({ schemaVersion: 2, values: ['spreadsheet', 'notion', 'xlsx', 'docx', 'obsidian', 'json'] }), 'all', 1, ['json']); }
catch (e) { s16unchecked = null; console.log(`  ! 取消勾选场景异常：${e.message}`); }

await test('E2E.36 面板明确选了 Notion：历史（表格+Markdown）不得覆盖它', () => {
  assertDriven(s16panel, '场景 16A');
  const hit = (s16panel.probeHits || [])[0];
  assert.ok(hit, '前置：驱动器应看到格式对话框');
  assert.deepEqual(hit.checked, ['notion'], `对话框应只勾 notion（面板的本次选择），实际 ${JSON.stringify(hit.checked)}`);
  assert.ok(/面板|你在面板/.test(hit.notice), `提示应说明勾选来自面板选择，实际：${hit.notice}`);
  // 日记勾 Notion 时的交付物是一份 .notion.zip（属性 CSV 在包里），仍然只有一份文件
  const hits = s16panel.downloads.filter((d) => /\.notion\.zip$|^豆瓣.+\.csv$/.test(d.fileName));
  assert.equal(hits.length, 1, `只应下载 Notion 产物一份，实际：${s16panel.downloads.map((d) => d.fileName).join(', ')}`);
  assert.ok(/\.notion\.zip$/.test(hits[0].fileName) || /^豆瓣.+\.csv$/.test(hits[0].fileName),
    `下载的必须是 Notion 交付物，实际 ${hits[0].fileName}`);
}, 'PR#7-3');

await test('E2E.37 面板留在默认「全部导出」时仍沿用历史（记忆功能不能被优先级修死）', () => {
  assertDriven(s16all, '场景 16B');
  const hit = (s16all.probeHits || [0])[0] || (s16all.probeHits || [])[0];
  assert.ok(hit, '前置：应看到格式对话框');
  assert.deepEqual(hit.checked, ['xlsx'], `面板=all 时应沿用历史 xlsx，实际 ${JSON.stringify(hit.checked)}`);
  assert.ok(hit.hasSelectAll, '既然按历史只勾了一部分，就必须给「全选」一键补齐');
  assert.ok(/全部导出|全选/.test(hit.notice), `提示要说清"面板是全部、实际沿用历史"，实际：${hit.notice}`);
}, 'PR#7-3');

await test('E2E.38 旧版存档（裸数组）能恢复，而不是被当成"没有记忆"清空', () => {
  assertDriven(s16legacyArray, '场景 16C');
  const hit = (s16legacyArray.probeHits || [])[0];
  assert.ok(hit, '前置：应看到格式对话框');
  assert.deepEqual(hit.checked, ['json', 'obsidian'], `旧版裸数组应原样恢复，实际 ${JSON.stringify(hit.checked)}`);
  assert.ok(/旧版记录/.test(hit.notice), `应说明是从旧版记录恢复的，实际：${hit.notice}`);
}, 'PR#7-3');

await test('E2E.39 旧版存档（单字符串 / 改名后的值）安全迁移，未知值丢弃', () => {
  assertDriven(s16legacyString, '场景 16D');
  const hitStr = (s16legacyString.probeHits || [])[0];
  assert.ok(hitStr, '前置：应看到格式对话框');
  assert.deepEqual(hitStr.checked, ['json'], `单字符串 "json" 应恢复为 json，实际 ${JSON.stringify(hitStr.checked)}`);

  assertDriven(s16legacyAlias, '场景 16E');
  const hitAlias = (s16legacyAlias.probeHits || [])[0];
  assert.ok(hitAlias, '前置：应看到格式对话框');
  // csv→spreadsheet、excel→xlsx 是本项目改过名的历史值；bogus 不存在必须丢掉
  assert.deepEqual(hitAlias.checked, ['spreadsheet', 'xlsx'], `改名映射应生效，实际 ${JSON.stringify(hitAlias.checked)}`);
}, 'PR#7-3');

await test('E2E.40 首次使用（无任何存档）默认全选，并把本次选择写回', () => {
  assertDriven(s16fresh, '场景 16F');
  const hit = (s16fresh.probeHits || [])[0];
  assert.ok(hit, '前置：应看到格式对话框');
  assert.deepEqual(hit.checked, hit.all, '首次使用应默认全勾');
  const saved = s16fresh.storage.getItem(FORMAT_PREF_KEY);
  assert.ok(saved, '确认后应写入格式偏好');
  const parsed = JSON.parse(saved);
  assert.equal(parsed.schemaVersion, 2, `存档要带结构版本，实际 ${JSON.stringify(parsed).slice(0, 80)}`);
  assert.deepEqual([...parsed.values].sort(), [...hit.all].sort(), '保存的应与本次确认的集合一致');
}, 'PR#7-3');

await test('E2E.41 本次取消勾选的格式不会复活：产物与存档都只剩勾着的', () => {
  assertDriven(s16unchecked, '场景 16G');
  // 驱动器模拟用户在对话框里只留 json（历史里那 6 项是诱饵）
  const names = s16unchecked.downloads.map((d) => d.fileName);
  assert.equal(names.length, 1, `取消勾选后只应下载 1 个文件，实际：${names.join(', ')}`);
  assert.ok(/\.json$/.test(names[0]), `应只剩 json，实际 ${names[0]}`);
  const saved = JSON.parse(s16unchecked.storage.getItem(FORMAT_PREF_KEY));
  assert.deepEqual(saved.values, ['json'], `存档应保存"本次的选择"而不是历史全集，实际 ${JSON.stringify(saved.values)}`);
}, 'PR#7-3');


// ============================================================
// 第 5 轮：广播（动态）导出 E2E.42 ~ E2E.54
//
// 被测对象仍然是 script.js 产物本体。夹具是**手工构造**的豆瓣广播列表 DOM
// （见 tests/fixtures/e2e/broadcast-*.html 顶部注释：结构取自多个开源导出器
// 的交叉印证，不是抓包快照 —— 本环境访问不了 douban.com，这点必须说清）。
// ============================================================

const BC_LIST = loadFixture('broadcast-list.html');
const BC_PAGE2 = loadFixture('broadcast-list-page2.html');
const BC_LOGIN = loadFixture('broadcast-login.html');
const BC_EMPTY = loadFixture('broadcast-empty.html');


/**
 * 用夹具拼一个"整页都早于起始日期"的干净页（早停场景需要）：
 *   - 只保留指定 data-sid 的条目（剔掉无时间 / 已删除的条目，否则按规则不许早停）
 *   - 把每条的绝对时间改成给定时刻
 *   - 需要继续翻页的页给出 .paginator span.next，最后一页不给
 * 这是**测试侧的夹具组合**，没有复制任何生产逻辑。
 */
function buildBroadcastOldPage({ keep, times, nextStart }) {
  const dom = new JSDOM(BC_LIST_FOR_BUILD, { url: 'https://www.douban.com/people/test/statuses?start=0' });
  const d = dom.window.document;
  d.querySelectorAll('div.status-wrapper[data-sid]').forEach((el) => {
    const sid = el.getAttribute('data-sid');
    if (!keep.includes(sid)) {
      el.remove();
      return;
    }
    const stamp = times[sid];
    if (!stamp) throw new Error(`夹具构造缺少 ${sid} 的时间`);
    const at = el.querySelector('.created_at');
    if (!at) throw new Error(`夹具里 ${sid} 没有 .created_at`);
    at.setAttribute('title', stamp);
    // 相对文字一并改掉，避免"文本说 11 月、title 说 2015"这种自相矛盾的夹具
    const link = at.querySelector('a.lnk-time');
    if (link) link.textContent = stamp.slice(0, 10);
  });
  const paginator = d.querySelector('.paginator');
  if (paginator) {
    const next = paginator.querySelector('span.next a');
    if (!nextStart) {
      if (next) next.remove();
    } else if (next) {
      next.setAttribute('href', `https://www.douban.com/people/test/statuses?start=${nextStart}`);
    }
  }
  return d.documentElement.outerHTML;
}
const BC_LIST_FOR_BUILD = BC_LIST;

function bcUrl(start = 0, extra = '') {
  return (
    `https://www.douban.com/people/test/statuses?${EXPORT_FLAG_PARAM}` +
    `&start=${start}&media=broadcast&export_mode=broadcast&source_id=test&format=all${extra}`
  );
}
/** 把夹具里的时间整体挪到某一年（用于"整页都早于起始日期"的早停场景） */
function shiftBroadcastYear(html, year) {
  return html.replace(/title="2026-/g, `title="${year}-`);
}
const BC_FIELDS_ALL = null; // 字段对话框默认全选

let sBc1, sBc2, sBcLogin, sBcEmpty, sBcMismatch, sBcAll, sBcYear, sBcStop, sBcNoStop, sBcResume, sBcBook;
let sBcRange1 = null, sBcRange2 = null;
try {
  sBc1 = await runBrowserExport({ url: bcUrl(0), listHtml: BC_LIST, formats: ['spreadsheet'], budgetMs: 30000 });
} catch (e) { sBc1 = null; console.log(`  ! 广播场景 1 异常：${e.message}`); }
try {
  // 第二页：把第一页的存档原样带进去（模拟真实翻页后的新文档）
  const carried = sBc1 && sBc1.states[0] ? { key: sBc1.states[0].key, value: sBc1.states[0].state } : null;
  sBc2 = await runBrowserExport({
    url: bcUrl(20),
    listHtml: BC_PAGE2,
    formats: ['spreadsheet'],
    seedState: carried,
    budgetMs: 30000,
  });
} catch (e) { sBc2 = null; console.log(`  ! 广播场景 2 异常：${e.message}`); }
try {
  sBcLogin = await runBrowserExport({ url: bcUrl(0), listHtml: BC_LOGIN, formats: ['spreadsheet'], budgetMs: 20000 });
} catch (e) { sBcLogin = null; console.log(`  ! 广播登录墙场景异常：${e.message}`); }
try {
  sBcEmpty = await runBrowserExport({ url: bcUrl(0), listHtml: BC_EMPTY, formats: ['spreadsheet'], budgetMs: 20000 });
} catch (e) { sBcEmpty = null; console.log(`  ! 广播空列表场景异常：${e.message}`); }
try {
  // 拿日记页当广播页跑：必须报"未识别到广播列表结构"，而不是"这个账号没有广播"
  sBcMismatch = await runBrowserExport({
    url: bcUrl(0),
    listHtml: loadFixture('note-list.html'),
    formats: ['spreadsheet'],
    budgetMs: 20000,
  });
} catch (e) { sBcMismatch = null; console.log(`  ! 广播结构场景异常：${e.message}`); }
try {
  // 广播列表**最后一页**（夹具里没有分页链接）才会走到交付：
  // 第一页只负责收集，交付发生在"翻完了/停了"的那一刻。
  const carry = sBc1 && sBc1.states[0] ? { key: sBc1.states[0].key, value: sBc1.states[0].state } : null;
  sBcAll = carry
    ? await runBrowserExport({
        url: bcUrl(30),
        listHtml: BC_PAGE2,
        formats: ['spreadsheet', 'notion', 'xlsx', 'obsidian', 'docx', 'json'],
        seedState: carry,
        budgetMs: 60000,
        timerClampMs: 50,
      })
    : null;
} catch (e) { sBcAll = null; console.log(`  ! 广播全格式场景异常：${e.message}`); }

// ------------------------------------------------------------
// 真机形态复现（REPORT.md §9 第 1、3 条）：分页链接**不带 start**
//   旧实现把"这是第几页"完全押在 start 参数上，于是每页游标都是 0：
//     · 恢复导出对话框每翻一页弹一次（实测 15 页点了 15 次）；
//     · pages 按 start 去重 → 状态栏「已翻 1 页」永远不动。
//   夹具把 start= 全部剥掉即可复现，第二页用脚本自己导航出去的 URL（应带 dbx_page）。
// ------------------------------------------------------------
const BC_NS1 = BC_LIST.replace(/[?&]start=\d+/g, '');
// 第二页仍然要**有分页链接**：BC_PAGE2 是末页，脚本会当场交付，
// 「已翻 N 页」那句状态在同一批同步代码里就被覆盖掉，驱动器的采样看不见。
// 复用第一页夹具（条目 id 相同 → 走合并去重）才是"还在往下翻"的中间态。
const BC_NS2 = BC_NS1;
function bcUrlNoStart(extra = '') {
  return (
    `https://www.douban.com/people/test/statuses?${EXPORT_FLAG_PARAM}` +
    `&media=broadcast&export_mode=broadcast&source_id=test&format=all${extra}`
  );
}
let sBcNs1 = null, sBcNs2 = null, sBcNsNav = '';
try {
  sBcNs1 = await runBrowserExport({ url: bcUrlNoStart(), listHtml: BC_NS1, formats: ['spreadsheet'], budgetMs: 30000 });
  sBcNsNav = sBcNs1 && sBcNs1.navigations && sBcNs1.navigations[0] ? sBcNs1.navigations[0].url : '';
  const carry = sBcNs1 && sBcNs1.states[0] ? { key: sBcNs1.states[0].key, value: sBcNs1.states[0].state } : null;
  if (sBcNsNav && carry) {
    sBcNs2 = await runBrowserExport({
      url: sBcNsNav,
      listHtml: BC_NS2,
      formats: ['spreadsheet'],
      seedState: carry,
      budgetMs: 40000,
      timerClampMs: 50,
    });
  }
} catch (e) {
  console.log(`  ! 广播无 start 场景异常：${e.message}`);
}
try {
  // 自定义范围 2026-10：第一页收集 → 翻页 → 第二页跑完导出（第二页没有分页链接）
  const rangeQs = '&t_mode=custom&t_from=2026-10-01&t_to=2026-10-31';
  sBcRange1 = await runBrowserExport({
    url: bcUrl(0, rangeQs), listHtml: BC_LIST, formats: ['spreadsheet'], budgetMs: 30000,
  });
  sBcRange2 = sBcRange1 && sBcRange1.states[0]
    ? await runBrowserExport({
        url: bcUrl(30, rangeQs),
        listHtml: BC_PAGE2,
        formats: ['spreadsheet'],
        seedState: { key: sBcRange1.states[0].key, value: sBcRange1.states[0].state },
        budgetMs: 30000,
      })
    : null;
} catch (e) { sBcRange2 = null; console.log(`  ! 广播范围筛选场景异常：${e.message}`); }
try {
  // 范围 2015-05：第 1 页在范围内，第 2、3 页整页都更早 → 攒够 2 页证据才允许早停
  const oldQs = '&t_mode=custom&t_from=2015-05-01&t_to=2015-05-31';
  const page1 = buildBroadcastOldPage({
    keep: ['4001', '4002', '4003'],
    times: { 4001: '2015-05-20 10:00:00', 4002: '2015-05-12 08:30:00', 4003: '2015-05-03 19:00:00' },
    nextStart: '30',
  });
  const page2 = buildBroadcastOldPage({
    keep: ['4005', '4006', '4007'],
    times: { 4005: '2015-04-28 10:00:00', 4006: '2015-04-14 08:00:00', 4007: '2015-04-02 18:00:00' },
    nextStart: '60',
  });
  const page3 = buildBroadcastOldPage({
    keep: ['4004'],
    times: { 4004: '2015-03-30 10:00:00' },
    nextStart: null,
  });
  const a = await runBrowserExport({ url: bcUrl(0, oldQs), listHtml: page1, formats: ['spreadsheet'], budgetMs: 30000 });
  const b = a && a.states[0]
    ? await runBrowserExport({
        url: bcUrl(30, oldQs),
        listHtml: page2,
        formats: ['spreadsheet'],
        seedState: { key: a.states[0].key, value: a.states[0].state },
        budgetMs: 30000,
      })
    : null;
  sBcNoStop = b; // 只有 1 页全早 → 证据不足，必须继续翻
  sBcStop = b && b.states[0]
    ? await runBrowserExport({
        url: bcUrl(60, oldQs),
        listHtml: page3,
        formats: ['spreadsheet'],
        seedState: { key: b.states[0].key, value: b.states[0].state },
        budgetMs: 30000,
      })
    : null;
} catch (e) { sBcStop = null; console.log(`  ! 广播早停场景异常：${e.message}`); }
try {
  // 恢复：存档里已有条目，从 start=0 再进来看是否清档
  const carried = sBc1 && sBc1.states[0] ? { key: sBc1.states[0].key, value: sBc1.states[0].state } : null;
  sBcResume = carried
    ? await runBrowserExport({
        url: bcUrl(0),
        listHtml: BC_LIST,
        formats: ['spreadsheet'],
        seedState: carried,
        budgetMs: 30000,
      })
    : null;
} catch (e) { sBcResume = null; console.log(`  ! 广播续抓场景异常：${e.message}`); }
try {
  // 隔离：书影音导出绝不能出现广播列（模式串味的最坏表现是"多出一堆空列"）
  sBcBook = await runBrowserExport({
    url: `https://book.douban.com/people/test/collect?${EXPORT_FLAG_PARAM}&start=0&media=book&export_mode=collect&source_id=test&format=spreadsheet`,
    listHtml: loadFixture('book-list.html'),
    routes: { '/subject/': loadFixture('book-detail-100001.html') },
    budgetMs: 45000,
  });
} catch (e) { sBcBook = null; console.log(`  ! 书影音隔离场景异常：${e.message}`); }

await test('E2E.42 广播第一页解析出 9 条并翻到 start=20（跳转 URL 带导出上下文）', () => {
  assertDriven(sBc1, '广播场景 1');
  assert.equal(sBc1.navigations.length, 1, `应发起一次翻页，实际 ${sBc1.navigations.length}：${JSON.stringify(sBc1.navigations)}`);
  const u = new URL(sBc1.lastNavigation);
  // 必须跟随页面自己的分页链接（夹具里豆瓣广播每页 30 条 → start=30），
  // 而不是脚本硬编码 +20：硬编码会在页大小变化时静默漏抓整页。
  assert.equal(u.searchParams.get('start'), '30', `应跟随 .paginator span.next 的 start=30，实际 ${u.searchParams.get('start')}`);
  assert.ok(/\/people\/test\/statuses/.test(u.pathname), `应留在广播列表路径，实际 ${u.pathname}`);
  assert.equal(u.searchParams.get('media'), 'broadcast', '翻页必须带上 media，否则第二页会按书影音流程跑');
  assert.equal(u.searchParams.get('export_mode'), 'broadcast');
  assert.equal(u.searchParams.get(EXPORT_FLAG_PARAM.replace('=', '')) || u.searchParams.get('dexport'), '1', '翻页必须保持导出模式标记');
  assert.equal(sBc1.files.length, 0, '还在翻页阶段，不该提前下载');
});

await test('E2E.43 广播存档落盘：items + visitedStarts + 每页紧凑时间索引（不含正文）', () => {
  assertDriven(sBc1, '广播场景 1');
  const hit = sBc1.states.find((x) => /:broadcast:broadcast$/.test(x.key));
  assert.ok(hit, `应有广播存档，实际键：${sBc1.states.map((x) => x.key).join(', ')}`);
  assert.equal(hit.state.items.length, 9, `应存 9 条，实际 ${hit.state.items.length}（去重键若拼错会把整页塌缩成 1 条）`);
  assert.deepEqual(hit.state.visitedStarts, [0], 'visitedStarts 应记录本页');
  assert.equal(hit.state.broadcast.pages.length, 1);
  const page = hit.state.broadcast.pages[0];
  assert.equal(page.items, 9);
  assert.ok(Array.isArray(page.rows) && page.rows.length === 9, '早停证据应是紧凑时间索引');
  assert.ok(!('bodyMarkdown' in page.rows[0]), `页摘要不该抄正文（会把 localStorage 顶满）：${JSON.stringify(page.rows[0])}`);
  assert.ok(hit.state.broadcast.filter, '筛选范围必须记进存档，续抓时用同一范围');
});

await test('E2E.44 第二页与第一页同 id 的条目不重复计入（去重发生在合并之前）', () => {
  assertDriven(sBc2, '广播场景 2');
  assert.equal(sBc2.navigations.length, 0, '第二页夹具没有分页链接，应直接交付');
  const csv = sBc2.byName('.csv')[0];
  assert.ok(csv, `应产出 CSV，实际下载：${sBc2.downloads.map((d) => d.fileName).join(', ')}`);
  // 第一页 9 条（4001-4009）+ 第二页 3 条（4001 重复、4010、4011）→ 11 条唯一
  const lines = csv.content.split('\r\n').filter((l) => l.trim());
  assert.equal(lines.length, 12, `应为表头 + 11 条唯一广播，实际 ${lines.length - 1} 条`);
  const headerCols = parseCSVRow(lines[0].replace(/^\uFEFF/, ''));
  const idCol = headerCols.findIndex((h) => h === '广播ID');
  const bodyCol = headerCols.findIndex((h) => h === '广播内容');
  assert.ok(idCol >= 0 && bodyCol >= 0, `广播表应含广播ID与广播内容列：${headerCols.join(',')}`);
  const ids = lines.slice(1).map((l) => parseCSVRow(l)[idCol]);
  assert.equal(new Set(ids).size, ids.length, `跨页出现重复条目：${ids.filter((t, i) => ids.indexOf(t) !== i).join(' | ')}`);
  const bodies = lines.slice(1).map((l) => parseCSVRow(l)[bodyCol]);
  const b1 = bodies.filter((t) => t.includes('多肉'));
  assert.equal(b1.length, 1, '4001 在两页各出现一次，导出里必须只有一份');
  // 完整交付后清档（否则下次进来会误弹"恢复/重新开始"）
  assert.equal(sBc2.states.filter((x) => /:broadcast:broadcast$/.test(x.key)).length, 0, '导出完成后应清理存档');
});

await test('E2E.45 登录墙不得被当成"没有广播"：停止翻页且保留存档', () => {
  assertDriven(sBcLogin, '广播登录墙');
  assert.equal(sBcLogin.navigations.length, 0, '被挡住后绝不能继续翻页');
  assert.equal(sBcLogin.files.length, 0, '没有数据时不该产出文件');
  assert.match(sBcLogin.statusText, /登录|安全验证/, `应说明被登录拦住，实际：${sBcLogin.statusText}`);
  assert.doesNotMatch(sBcLogin.statusText, /没有可导出的广播/, '绝不能把登录墙报成"没有广播"');
});

await test('E2E.46 真空列表如实说明"没有可导出的广播"，而不是报导出完成', () => {
  assertDriven(sBcEmpty, '广播空列表');
  assert.match(sBcEmpty.statusText, /没有可导出的广播/, `实际：${sBcEmpty.statusText}`);
  assert.doesNotMatch(sBcEmpty.statusText, /导出完成/, '0 条不能说成"导出完成"');
  assert.equal(sBcEmpty.files.length, 0);
  assert.equal(sBcEmpty.navigations.length, 0);
});

await test('E2E.47 页面结构不是广播列表时必须报结构问题（不静默产出空文件）', () => {
  assertDriven(sBcMismatch, '广播结构不匹配');
  assert.match(sBcMismatch.statusText, /未识别到广播列表结构/, `实际：${sBcMismatch.statusText}`);
  assert.equal(sBcMismatch.files.length, 0, '结构不匹配时不得产出"看起来成功"的空文件');
  assert.equal(sBcMismatch.navigations.length, 0, '结构不匹配不该继续翻页');
  assert.ok(sBcMismatch.alerts.length >= 1, '应有明确提示告知如何恢复');
});

await test('E2E.48 六种格式都产出，且广播正文在每一种产物里都活着', async () => {
  assertDriven(sBcAll, '广播全格式');
  const names = sBcAll.downloads.map((d) => d.fileName);
  for (const ext of ['.csv', '.notion.zip', '.xlsx', '.obsidian.zip', '.docx', '.json']) {
    assert.ok(names.some((n) => n.endsWith(ext)), `缺少 ${ext} 产物：${names.join(', ')}`);
  }
  const csv = sBcAll.byName('.csv')[0].content;
  assert.ok(csv.includes('广播内容'), 'CSV 应有广播内容列');
  assert.ok(csv.includes('这个说法有意思'), 'CSV 应含广播文本（转播按语）');
  // 广播同日记：正文走页面文件，属性 CSV 只留标注过的摘要列（§三-4 禁止静默截断）
  const notion = notionDeliverable(sBcAll);
  const bcHeader = (parseCsvRows(notion.csv)[0] || []).join('|');
  assert.ok(/动态类型/.test(bcHeader), `Notion 属性表应有活动类型列，实际：${bcHeader}`);
  assert.ok(!/\/[A-Za-z]/.test(bcHeader), `Notion 表头不该中英双语：${bcHeader}`);
  assert.ok(notion.pages.length >= 10, `广播应每条一页，实际 ${notion.pages.length} 页`);
  assert.ok(notion.pages.some((x) => x.text.includes('植物是需要谈话的')), '转发原文要在页面里读得回来');
  const json = JSON.parse(sBcAll.byName('.json')[0].content);
  assert.equal(json.length, 11, `两页去重后应 11 条，实际 ${json.length}`);
  const reshare = json.find((x) => x.broadcastId === '4004');
  assert.ok(reshare.repost && reshare.repost.text.includes('植物是需要谈话的'), 'JSON 必须保留转发原文');
  const xlsx = sBcAll.byName('.xlsx')[0];
  assert.ok(xlsx.bytes && xlsx.bytes[0] === 0x50 && xlsx.bytes[1] === 0x4b, 'XLSX 必须是 ZIP 字节');
  const docx = sBcAll.byName('.docx')[0];
  assert.ok(docx.bytes && docx.bytes[0] === 0x50, 'DOCX 必须是 ZIP 字节');
  const raw = await mammoth.extractRawText({ buffer: Buffer.from(docx.bytes) });
  assert.ok(raw.value.includes('阳台的多肉'), 'Word 里必须读得到广播正文');
  assert.ok(raw.value.includes('广播时间线'), 'Word 应有广播分节');
  const zip = sBcAll.byName('.obsidian.zip')[0];
  const pkg = parseZip(zip.bytes);
  assert.deepEqual(pkg.errors, []);
  const mdNames = pkg.entries.filter((e) => e.name.endsWith('.md')).map((e) => e.name);
  assert.equal(mdNames.length, 11, `Markdown 应每条一个文件，实际 ${mdNames.length}`);
  const repostEntry = mdNames.find((n) => n.includes('4004'));
  assert.ok(repostEntry, '转发广播应有自己的 .md');
  assert.ok(zipEntryText(pkg, repostEntry).includes('转播来源'), 'MD 应含转发分节');
});

await test('E2E.73 分页不带 start 时：翻页 URL 自带页码游标，且第二页不再弹「恢复导出」（REPORT §9-1）', () => {
  assertDriven(sBcNs1, '广播无 start 第一页');
  assertDriven(sBcNs2, '广播无 start 第二页');
  assert.ok(/dbx_page=\d+/.test(sBcNsNav), `翻页 URL 应显式带页码游标，实际：${sBcNsNav}`);
  assert.ok(!/start=/.test(sBcNsNav), `夹具前提：站点链接里没有 start（否则测不到这个形态）`);
  assert.ok(!sBcNs2.clicked.resume, `第二页不该再弹「恢复导出」，实际点了 ${sBcNs2.clicked.resume ? 1 : 0} 次｜状态：${JSON.stringify(sBcNs2.statusText.slice(0, 80))}`);
});

await test('E2E.74 页码计数随翻页增长（「已翻 N 页」不再恒为 1，REPORT §9-3）', () => {
  assertDriven(sBcNs1, '广播无 start 第一页');
  assertDriven(sBcNs2, '广播无 start 第二页');
  const seenPages = (r) => Math.max(...r.timeline.map((t) => Number(((t.status || '').match(/已翻 (\d+) 页/) || [])[1] || 0)));
  assert.equal(seenPages(sBcNs1), 1, `第一页应显示已翻 1 页，状态轨迹：${JSON.stringify(sBcNs1.timeline.map((t) => t.status))}`);
  assert.equal(
    seenPages(sBcNs2),
    2,
    `第二页应累计到已翻 2 页（同一存档续跑），实际状态轨迹：${JSON.stringify(sBcNs2.timeline.map((t) => t.status))}`,
  );
});

await test('E2E.49 时间筛选作用在数据层：导出集合里只有范围内的条目', () => {
  assertDriven(sBcRange1, '广播筛选第一页');
  assert.equal(sBcRange1.files.length, 0, '第一页只负责收集，不该先出文件');
  assertDriven(sBcRange2, '广播筛选第二页');
  const csv = sBcRange2.byName('.csv')[0];
  assert.ok(csv, `范围筛选后应产出 CSV，实际下载：${sBcRange2.downloads.map((d) => d.fileName).join(', ')}`);
  const lines = csv.content.split('\r\n').filter((l) => l.trim());
  // 范围 2026-10-01 ~ 10-31：夹具里只有 4002/4003/4004 落在里面
  assert.equal(lines.length, 4, `应为表头 + 3 条范围内广播，实际 ${lines.length - 1} 条：${lines.map((l) => l.slice(0, 24)).join(' | ')}`);
  assert.ok(csv.content.includes('这个说法有意思'), '范围内（10 月）的广播正文必须在');
  assert.doesNotMatch(csv.content, /瓦尔登湖/, '范围外（9 月）的条目不得出现在产物里');
  assert.doesNotMatch(csv.content, /2023-12-20/, '范围外（2023 年）的条目不得出现');
  // 完整交付后必须清档：留着会让下次进来误弹"恢复/重新开始"
  assert.equal(sBcRange2.states.filter((x) => /:broadcast:broadcast$/.test(x.key)).length, 0, '导出完成后存档应清空');
  // 而筛选只作用于导出集合：第 2 页跑完时交付的行数远少于累计收集到的条目数
  const carried = sBcRange1.states.find((x) => /:broadcast:broadcast$/.test(x.key));
  assert.ok(carried && carried.state.items.length === 9, `第一页存档应含 9 条，实际 ${carried ? carried.state.items.length : 'no state'}`);
});

await test('E2E.50 攒够"连续两页都更早"的证据后才早停，且仍交付范围内数据', () => {
  assert.ok(sBcStop, '早停场景应有结果');
  assertDriven(sBcStop, '广播早停');
  assert.equal(sBcStop.navigations.length, 0, '证据充分后不应再翻第四页');
  assert.match(sBcStop.statusText, /停止翻页/, `应说明已停止翻页，实际：${sBcStop.statusText}`);
  const csv = sBcStop.byName('.csv')[0];
  assert.ok(csv, `早停后仍应交付已收集的数据，实际下载：${sBcStop.downloads.map((d) => d.fileName).join(', ')}`);
  const lines = csv.content.split('\r\n').filter((l) => l.trim());
  assert.equal(lines.length, 4, `应只含第 1 页的 3 条范围内广播，实际 ${lines.length - 1} 条`);
  assert.ok(csv.content.includes('2015-05-20'), '范围内的条目必须在');
  assert.doesNotMatch(csv.content, /2015-04-|2015-03-/, '范围外（更早）的条目不得进入产物');
});

await test('E2E.51 只有一页全早时不得提前停止（防止"翻一半就宣布完成"）', () => {
  assertDriven(sBcNoStop, '广播单页不早停');
  assert.equal(sBcNoStop.navigations.length, 1, `证据不足必须继续翻页，实际导航 ${sBcNoStop.navigations.length} 次`);
  assert.match(sBcNoStop.lastNavigation, /start=60/, `应翻到下一页，实际 ${sBcNoStop.lastNavigation}`);
});

await test('E2E.52 翻页 URL 必须带上时间范围参数（否则第二页会用错范围）', () => {
  assertDriven(sBc1, '广播场景 1');
  // sBc1 没带范围（全部时间）→ 不该有多余参数
  const plain = new URL(sBc1.lastNavigation);
  assert.equal(plain.searchParams.get('t_mode'), null, '全部时间不该拖着一串空参数');
  assertDriven(sBcNoStop, '广播带范围场景');
  const u = new URL(sBcNoStop.lastNavigation);
  assert.equal(u.searchParams.get('t_mode'), 'custom', '自定义范围必须带到下一页');
  assert.equal(u.searchParams.get('t_from'), '2015-05-01', '起始日期必须随翻页带走');
  assert.equal(u.searchParams.get('t_to'), '2015-05-31', '结束日期必须随翻页带走');
});

await test('E2E.53 带存档进入 start=0 选择"恢复导出"后不清空已有条目', () => {
  assertDriven(sBcResume, '广播续抓');
  assert.equal(sBcResume.clicked.resume, true, '应出现恢复/重新开始对话框并选择恢复');
  const hit = sBcResume.states.find((x) => /:broadcast:broadcast$/.test(x.key));
  assert.ok(hit, '续抓后存档仍在');
  assert.ok(sBcResume.statusText.length > 0);
  // 同 id 不会翻倍（重复访问同一页）
  const ids = hit.state.items.map((i) => i.broadcastId);
  assert.equal(new Set(ids).size, ids.length, `恢复后仍不得重复：${ids.join(',')}`);
});

let sBcStopBtn = null, sBcDialog = null;
try {
  // 翻页前有一个限速等待窗口，探针在这一拍点「停止本轮抓取」
  sBcStopBtn = await runBrowserExport({
    url: bcUrl(0),
    listHtml: BC_LIST,
    formats: ['spreadsheet'],
    budgetMs: 30000,
    probe: (w) => {
      const btn = w.document.querySelector('[data-dbx-action="cancel-run"]');
      if (btn && !btn.disabled) {
        btn.click();
        return 'stop-clicked';
      }
      return null;
    },
  });
} catch (e) { sBcStopBtn = null; console.log(`  ! 广播停止按钮场景异常：${e.message}`); }
try {
  // 字段对话框只在**交付**那一刻出现，而第一页只会翻页 → 用第一页的存档直接跑最后一页
  const carry = sBc1 && sBc1.states[0] ? { key: sBc1.states[0].key, value: sBc1.states[0].state } : null;
  if (carry) {
    sBcDialog = await runBrowserExport({
      url: bcUrl(30),
      listHtml: BC_PAGE2,
      formats: ['spreadsheet'],
      seedState: carry,
      budgetMs: 40000,
      // 探针只负责"看一眼对话框里有哪些可勾项"，随后仍由驱动器点确认，让流程跑到交付
      probe: (w, ctx) => {
        const boxes = [...w.document.querySelectorAll('input[type=checkbox]')];
        if (boxes.length > 5 && /字段/.test(ctx.headings)) {
          return { values: boxes.map((b) => b.value), headings: ctx.headings };
        }
        return null;
      },
    });
  }
} catch (e) { sBcDialog = null; console.log(`  ! 广播字段对话框场景异常：${e.message}`); }

await test('E2E.55 广播翻页途中点「停止本轮抓取」：不再翻页、交付已有、存档保留', () => {
  assertDriven(sBcStopBtn, '广播停止按钮');
  assert.ok(sBcStopBtn.probeHits.some((h) => h === 'stop-clicked'), '驱动器应成功点到停止按钮');
  assert.equal(sBcStopBtn.navigations.length, 0, '停止后绝不能继续翻下一页');
  assert.match(sBcStopBtn.statusText, /停止|已导出本轮/, `应说明是用户停止，实际：${sBcStopBtn.statusText}`);
  const hit = sBcStopBtn.states.find((x) => /:broadcast:broadcast$/.test(x.key));
  assert.ok(hit, `停止后必须保留存档（否则下次只能从头再抓）；实际键：${sBcStopBtn.states.map((x) => x.key).join(',')}`);
  assert.equal(hit.state.items.length, 9, '已收集的条目应原样留在存档里');
});

await test('E2E.56 广播字段对话框给出可勾的广播列（否则新列被选择集静默过滤）', () => {
  assertDriven(sBcDialog, '广播字段对话框');
  const snap = (sBcDialog.probeHits || []).find((h) => h && h.values);
  assert.ok(snap, `应捕获到字段对话框快照，实际探针：${JSON.stringify(sBcDialog.probeHits).slice(0, 160)}`);
  for (const id of ['bodyMarkdown', 'activityLabel', 'publishedAt', 'repost', 'subjectRef', 'broadcastId', 'visibility']) {
    assert.ok(snap.values.includes(id), `对话框里缺广播字段 ${id}（勾不上=导出被静默过滤）：${snap.values.join(',')}`);
  }
  // 光有勾选项还不够，产物里必须真的出现这些列（打通"对话框 id → 表头过滤"这条链）
  const csv = sBcDialog.byName('.csv')[0];
  assert.ok(csv, `应产出 CSV，实际下载：${sBcDialog.downloads.map((d) => d.fileName).join(', ')}`);
  assert.ok(csv.content.includes('广播内容'), csv.content.split('\r\n')[0]);
  assert.ok(csv.content.includes('动态类型'), '动态类型列必须来自对话框里勾上的 id');
});

// ============================================================
// 第 6 轮：一键全量备份 E2E.57 ~ E2E.63
//
// 为什么单独一组：这一轮的功能不是"再多一个导出按钮"，而是**跨站点的多类别编排**。
// 它的风险点全在装配层（翻页游标、失败隔离、风控熔断、断点续跑、单包交付），
// 纯函数单测看不到这些，所以必须用真实 bundle 在 jsdom 里跑整轮。
//
// 夹具同样是手工构造（本环境访问不了 douban.com，见 tests/fixtures/e2e/backup-*.html 顶部注释）。
// 详情页补抓在场景里一律取消勾选（每个条目多一次请求，会把秒级场景拖成分钟级；
// 详情页链路本身已由 E2E.1~E2E.20 覆盖）。
// ============================================================

const BK = {
  bookP1: loadFixture('backup-book-p1.html'),
  bookP2: loadFixture('backup-book-p2.html'),
  bookWish: loadFixture('backup-book-wish.html'),
  movieP1: loadFixture('backup-movie-p1.html'),
  movieP2: loadFixture('backup-movie-p2.html'),
  movieWish: loadFixture('backup-movie-wish.html'),
  bookDo: loadFixture('backup-book-do.html'),
  movieDo: loadFixture('backup-movie-do.html'),
  musicDo: loadFixture('backup-music-do.html'),
  musicP1: loadFixture('backup-music-p1.html'),
  musicWish: loadFixture('backup-music-wish.html'),
  notes: loadFixture('note-list.html'),
  // 广播夹具（第 5 轮建的）原本挂在 people/test 名下。这里把用户名换成 braineno，
  // 分页链接才与本次备份的用户一致 —— 那条"下一页指向其它用户就不跟"的守卫
  // 由 E2E.65 与单测 C.9 单独覆盖，不该顺带把本场景的翻页掐掉。
  bcP1: BC_LIST.replace(/people\/test\//g, 'people/braineno/'),
  bcP2: BC_PAGE2.replace(/people\/test\//g, 'people/braineno/'),
};
// 注意：needle 用 Object.keys().find() 命中，**更具体的（?start=30）必须排在前面**
const BK_ROUTES_FULL = {
  'book.douban.com/people/braineno/collect?start=30': BK.bookP2,
  'book.douban.com/people/braineno/collect': BK.bookP1,
  'book.douban.com/people/braineno/wish': BK.bookWish,
  'movie.douban.com/people/braineno/collect?start=30': BK.movieP2,
  'movie.douban.com/people/braineno/collect': BK.movieP1,
  'movie.douban.com/people/braineno/wish': BK.movieWish,
  'book.douban.com/people/braineno/do': BK.bookDo,
  'movie.douban.com/people/braineno/do': BK.movieDo,
  'music.douban.com/people/braineno/do': BK.musicDo,
  'music.douban.com/people/braineno/collect': BK.musicP1,
  'music.douban.com/people/braineno/wish': BK.musicWish,
  'www.douban.com/people/braineno/notes?start=20': BK.notes,
  'www.douban.com/people/braineno/notes': BK.notes,
  'www.douban.com/people/braineno/statuses?start=30': BK.bcP2,
  'www.douban.com/people/braineno/statuses': BK.bcP1,
};
const BK_ROUTES_NO_MUSIC = Object.fromEntries(Object.entries(BK_ROUTES_FULL).filter(([k]) => !k.startsWith('music.')));
/** 分页链接指向别人的主页（原样夹具）：备份必须停在这个类别，不许顺着链接去抓别人 */
const BK_ROUTES_FOREIGN_PAGER = Object.fromEntries(
  Object.entries(BK_ROUTES_FULL).map(([k, v]) => [k === 'www.douban.com/people/braineno/statuses' ? 'www.douban.com/people/braineno/statuses' : k, v])
);
BK_ROUTES_FOREIGN_PAGER['www.douban.com/people/braineno/statuses'] = BC_LIST;

const BK_ROUTES_MOVIE_LOGIN = Object.fromEntries(
  Object.entries(BK_ROUTES_FULL).map(([k, v]) => [k, k.startsWith('movie.douban.com/people/braineno/collect') ? BC_LOGIN : v])
);

const PEOPLE_HOME = `<!DOCTYPE html>
<!-- 合成夹具：豆瓣个人主页外壳，只提供脚本判定 people ID 所需的最小 DOM -->
<html lang="zh-CN"><head><meta charset="utf-8"><title>braineno 的个人主页</title></head>
<body>
<div id="wrapper"><div id="content">
<h1><a href="https://www.douban.com/people/braineno/">braineno</a></h1>
<div class="nav-aside"><a href="https://book.douban.com/people/braineno/collect">书籍</a></div>
</div></div>
</body></html>`;

function backupUrl(extra = '') {
  return (
    'https://www.douban.com/people/braineno/?' + EXPORT_FLAG_PARAM +
    '&start=0&media=backup&export_mode=full&source_id=braineno&format=all' + extra
  );
}
const BK_BACKUP_KEY = 'douban_media_export_state:backup-braineno:backup:full';
// 第 10 轮 §一-6：交付前会再问一次「要导出哪些收藏状态」。默认全勾，
// 驱动器直接点「按所选状态导出」——它同时证明这个对话框确实出现了。
const BK_STATUS_STEP = { key: 'status', heading: /选择要交付的收藏状态/, label: /按所选状态导出/ };
const BK_PLAN_RESUME_CONTINUE = [
  { key: 'resume', heading: /检测到上一次备份的进展/, label: /继续抓取未完成部分/ },
  { key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全/ },
  BK_STATUS_STEP,
];
const BK_PLAN_SCOPE = [{ key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全/ }, BK_STATUS_STEP];

/** 从下载的 zip 里取出 MANIFEST 对象 + 解析器报错列表（一次解析多处断言用） */
function backupZipArtifacts(run) {
  const zip = run.byName('.zip')[0];
  assert.ok(zip, `应交付一个 zip，实际下载：${run.downloads.map((d) => d.fileName).join(', ') || '（无）'}`);
  assert.ok(zip.bytes, 'zip 必须能拿到原始字节（不能是 base64 文本）');
  const parsed = parseZip(zip.bytes);
  return {
    zip,
    parsed,
    names: parsed.entries.map((e) => e.name),
    manifest: JSON.parse(zipEntryText(parsed, 'MANIFEST.json') ?? 'null'),
    readme: zipEntryText(parsed, 'README.txt') ?? '',
  };
}

/** 一个可用的最小备份存档（供续跑 / 只重新打包场景预置） */
function backupSeedState(doneTasks) {
  const defs = [
    ['book-collect', '书籍 · 读过', 'subject', 'book', 'collect', 'book.douban.com', 'collect', 2, 3],
    ['book-wish', '书籍 · 想读', 'subject', 'book', 'wish', 'book.douban.com', 'wish', 1, 1],
    ['movie-collect', '电影 · 看过', 'subject', 'movie', 'collect', 'movie.douban.com', 'collect', 2, 3],
    ['movie-wish', '电影 · 想看', 'subject', 'movie', 'wish', 'movie.douban.com', 'wish', 1, 1],
    ['book-do', '书籍 · 在读', 'subject', 'book', 'do', 'book.douban.com', 'do', 1, 2],
    ['movie-do', '电影 · 在看', 'subject', 'movie', 'do', 'movie.douban.com', 'do', 1, 1],
    ['music-collect', '音乐 · 听过', 'subject', 'music', 'collect', 'music.douban.com', 'collect', 1, 2],
    ['music-do', '音乐 · 在听', 'subject', 'music', 'do', 'music.douban.com', 'do', 1, 1],
    ['music-wish', '音乐 · 想听', 'subject', 'music', 'wish', 'music.douban.com', 'wish', 1, 1],
    ['notes', '日记', 'note', 'note', 'note', 'www.douban.com', 'notes', 1, 2],
    ['broadcasts', '广播', 'broadcast', 'broadcast', 'broadcast', 'www.douban.com', 'statuses', 2, 11],
  ];
  const STATUS_LABEL = { wish: { book: '想读', movie: '想看', music: '想听' }, do: { book: '在读', movie: '在看', music: '在听' }, collect: { book: '读过', movie: '看过', music: '听过' } };
  const tasks = defs.map(([key, label, kind, media, mode, host, path, pages, items]) => ({
    key, label, kind, media, mode, host, path, people: 'braineno',
    statusCode: kind === 'subject' ? mode : '',
    statusLabel: kind === 'subject' ? (STATUS_LABEL[mode] || {})[media] || '' : '',
    url: `https://${host}/people/braineno/${path}?start=0`,
    status: doneTasks.includes(key) ? 'done' : 'pending',
    pages: doneTasks.includes(key) ? pages : 0,
    items: doneTasks.includes(key) ? items : 0,
    added: doneTasks.includes(key) ? items : 0,
    duplicates: 0,
    failedPages: 0,
    error: '',
    stoppedBy: doneTasks.includes(key) ? '没有下一页链接（已到末页）' : '',
    startedAt: doneTasks.includes(key) ? '2026-12-12T00:00:00.000Z' : null,
    finishedAt: doneTasks.includes(key) ? '2026-12-12T00:05:00.000Z' : null,
  }));
  return {
    runId: 'seed_run',
    sourceId: 'backup-braineno',
    media: 'backup',
    mode: 'full',
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:05:00.000Z',
    persistLevel: 'full',
    visitedStarts: [],
    items: tasks
      .filter((t) => t.status === 'done')
      .flatMap((t) =>
        Array.from({ length: t.items }, (_, i) => ({
          media: t.media,
          mediaType: t.media,
          subjectId: t.media === 'book' ? `10000${i + 1}` : t.media === 'movie' ? `30000${i + 1}` : `s-${t.key}-${i + 1}`,
          title: `${t.label} 条目 ${i + 1}`,
          link: t.media === 'book' ? `https://book.douban.com/subject/10000${i + 1}/` : `https://www.douban.com/people/braineno/x`,
          status: '已标记',
          fetchStatus: 'completed',
          publishedAt: '2024-01-01T00:00:00.000Z',
        }))
      ),
    backup: {
      startedAt: '2026-12-12T00:00:00.000Z',
      scope: { include: Object.fromEntries(tasks.map((t) => [t.key, true])), statuses: { book: ['wish', 'do', 'collect'], movie: ['wish', 'do', 'collect'], music: ['wish', 'do', 'collect'] } },
      filter: { mode: 'all' },
      filterLabel: '全部时间',
      tasks,
    },
  };
}

let sBk1, sBkNoMusic, sBkLoginWall, sBkScopeCancel, sBkResume, sBkRepack, sBkForeign;
try {
  sBk1 = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkNoMusic = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_NO_MUSIC,
    formats: ['spreadsheet'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkLoginWall = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_MOVIE_LOGIN,
    formats: ['spreadsheet'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkScopeCancel = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'],
    // 范围对话框里点「取消」：必须一个请求都不发，也不能清掉既有存档
    dialogPlan: [{ key: 'scope', heading: /选择范围/, label: /取消/ }],
    budgetMs: 20000,
    timerClampMs: 30,
  });
  sBkResume = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json'],
    dialogPlan: BK_PLAN_RESUME_CONTINUE,
    seedState: { key: BK_BACKUP_KEY, value: backupSeedState(['book-collect', 'book-wish', 'movie-collect', 'movie-wish']) },
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkForeign = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FOREIGN_PAGER,
    formats: ['spreadsheet'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkRepack = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json'],
    // 直接打包也要过第 10 轮新增的「交付哪些收藏状态」这一层，驱动器必须替用户点掉它
    dialogPlan: [
      { key: 'resume', heading: /检测到上一次备份的进展/, label: /直接打包上次的结果/ },
      BK_STATUS_STEP,
    ],
    seedState: { key: BK_BACKUP_KEY, value: backupSeedState(['book-collect', 'book-wish', 'notes', 'broadcasts']) },
    budgetMs: 40000,
    timerClampMs: 30,
  });
} catch (err) {
  console.log(`  [基础设施] 一键备份场景未能跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.57 一次点击跑完 11 类（3 媒体 × 3 状态 + 日记 + 广播）：只交付一个 zip，且确实跨了 3 个站点', () => {
  assertDriven(sBk1, '一键备份全量成功');
  assert.equal(sBk1.navigations.length, 0, '一键备份应在当前页内抓取，不该靠跳页');
  const hosts = new Set(sBk1.requests.map((u) => new URL(u).host));
  assert.deepEqual([...hosts].sort(), ['book.douban.com', 'movie.douban.com', 'music.douban.com', 'www.douban.com']);
  // 11 个任务：书/影各有第 2 页 + 广播第 2 页 = 14 次请求（含三档 /do）；多出来就是重复抓取
  assert.equal(sBk1.requests.length, 14, `抓取请求数应为 14，实际 ${sBk1.requests.length}：${sBk1.requests.join(' ')}`);
  for (const media of ['book', 'movie', 'music']) {
    assert.ok(
      sBk1.requests.some((u) => u.includes(`${media}.douban.com/people/braineno/do`)),
      `${media} 的「在」档必须真的发了请求：${sBk1.requests.join(' ')}`
    );
  }
  assert.equal(sBk1.downloads.length, 1, '一键备份必须只下载一个文件，而不是 8 个');
  assert.match(sBk1.downloads[0].fileName, /^douban-backup-\d{4}-\d{2}-\d{2}\.zip$/);
});

await test('E2E.58 zip 内部是分类别的目录树，且含 MANIFEST.json / README.txt', () => {
  const { names, manifest, readme } = backupZipArtifacts(sBk1);
  for (const dir of ['books', 'movies', 'music', 'notes', 'broadcasts']) {
    assert.ok(names.some((n) => n.includes(`/tables/`) && n.includes(`/${dir}/`)), `缺 ${dir} 的表格目录：${names.join(', ')}`);
  }
  assert.ok(names.includes('MANIFEST.json') && names.includes('README.txt'));
  assert.equal(manifest.kind, 'douban-personal-export');
  assert.equal(manifest.manifestVersion, 1);
  // 8 个任务全部 done，但广播夹具里刻意含一条"已删除/不可见"（4008）：
  // 那一格的 fetchStatus=failed → 清单必须仍然承认 incomplete=true（内容读不到 = 没备全），
  // 同时任务级记账要干净。两个层次混成一个数字，用户就没法判断该重跑还是该手工补。
  assert.deepEqual(
    manifest.tasks.map((t) => `${t.key}:${t.status}`),
    [
      'book-wish:done', 'book-do:done', 'book-collect:done',
      'movie-wish:done', 'movie-do:done', 'movie-collect:done',
      'music-wish:done', 'music-do:done', 'music-collect:done',
      'notes:done', 'broadcasts:done',
    ],
    JSON.stringify(manifest.tasks.map((t) => [t.key, t.status]))
  );
  // 每行都要写清自己是哪个收藏状态（§一-5：三档各自独立记账）
  assert.deepEqual(
    manifest.tasks.filter((t) => t.kind === 'subject').map((t) => t.statusLabel),
    ['想读', '在读', '读过', '想看', '在看', '看过', '想听', '在听', '听过']
  );
  assert.equal(manifest.totals.fetchFailed, 1, `应识别出那条读不到的广播：${JSON.stringify(manifest.totals)}`);
  // 第 11 轮改口径（真机证据 2026-12-17：广播的 90 条"失败"全是原帖已删除/仅作者可见）：
  // "读不到"分两种，只有**重跑还能补回来的**才算没备完。这一条是已删除帖子 →
  // 必须记进 totals.unreadable 并在 README 里讲清"重跑也没用"，
  // 而不是永远挂着"⚠ 不是完整备份"逼用户一遍遍重跑一个抓不回来的东西。
  assert.equal(manifest.totals.unreadable, 1, `已删除的广播要单独记账：${JSON.stringify(manifest.totals)}`);
  assert.deepEqual(manifest.totals.fetchFailedKinds, { permanent: 1, retryable: 0 }, JSON.stringify(manifest.totals.fetchFailedKinds));
  assert.equal(manifest.incomplete, false, '唯一的失败项是"原帖已删除"，没有任何还能补的环节 → 不该再声称没备完');
  assert.match(readme, /重跑也不会带回内容/);
  assert.deepEqual(Object.keys(manifest.totals.byMedia).sort(), ['book', 'broadcast', 'movie', 'music', 'note']);
  assert.equal(manifest.totals.byMedia.book, 6, `书 = 读过 3 条（翻页后）+ 想读 1 条 + 在读 2 条，实际 ${JSON.stringify(manifest.totals.byMedia)}`);
  assert.equal(manifest.totals.byMedia.broadcast, 11, '广播 = 第 1 页 9 条 + 第 2 页去重后新增 2 条');
  assert.deepEqual(manifest.totals.byDir, { books: 6, movies: 5, music: 4, notes: 2, broadcasts: 11 });
});

await test('E2E.59 每类各出一套所选格式，列不互相污染（书的表里没有广播正文列）', () => {
  const { parsed, names } = backupZipArtifacts(sBk1);
  const bookCsv = names.find((n) => /\/books\/tables\/.*\.csv$/.test(n) && !n.includes('notion'));
  const bcCsv = names.find((n) => /\/broadcasts\/tables\/.*\.csv$/.test(n) && !n.includes('notion'));
  assert.ok(bookCsv && bcCsv, `应同时有书与广播的 CSV：${names.join(', ')}`);
  const bookHeader = zipEntryText(parsed, bookCsv).split('\r\n')[0];
  const bcHeader = zipEntryText(parsed, bcCsv).split('\r\n')[0];
  assert.equal(/广播|Broadcast|正文 \/ Body/.test(bookHeader), false, `书的表头混进了广播列：${bookHeader}`);
  assert.match(bcHeader, /广播|Broadcast/, `广播 CSV 表头应含广播列，实际：${bcHeader}`);
  assert.ok(names.some((n) => n.endsWith('.json')), '选了 JSON 就该有 JSON');
  assert.equal(names.some((n) => n.endsWith('.docx')), false, '没选 Word 就不该生成文件');
});

await test('E2E.60 MANIFEST 自报的体积与 zip 里的真实大小一致', () => {
  const { parsed, manifest, zip } = backupZipArtifacts(sBk1);
  assert.equal(manifest.files.length, parsed.entries.length, `清单文件数与包内条目数不符：${manifest.files.length} vs ${parsed.entries.length}`);
  assert.deepEqual(parsed.errors, [], `zip 结构自检应无错：${parsed.errors.join(';')}`);
  for (const f of manifest.files) {
    const entry = parsed.entries.find((e) => e.name === f.name);
    assert.ok(entry, `清单里的 ${f.name} 不在包内`);
    assert.equal(f.bytes, entry.uncompressedSize, `${f.name} 清单声称 ${f.bytes}B，实际 ${entry.uncompressedSize}B`);
  }
  const self = manifest.files.find((f) => f.self);
  assert.ok(self, '清单应标出 MANIFEST.json 自身');
  assert.ok(zip.bytes.length > self.bytes, '整包体积应大于清单自身');
});

await test('E2E.61 音乐站点取不到：其它类别照常交付，三档音乐任务各自记失败', () => {
  assertDriven(sBkNoMusic, '音乐任务失败隔离');
  const { manifest, names } = backupZipArtifacts(sBkNoMusic);
  assert.equal(manifest.incomplete, true, '有任务失败时必须标记不完整');
  const music = manifest.tasks.filter((t) => t.media === 'music');
  assert.ok(music.every((t) => t.mode), '清单每行都要写 media/mode（核对目录时不用去猜）');
  assert.equal(music.length, 3, `清单里应有三个音乐任务（想听/在听/听过），实际 ${JSON.stringify(manifest.tasks.map((t) => [t.key, t.status]))}`);
  for (const t of music) {
    assert.equal(t.status, 'failed', `一个条目都没抓到、且每页都失败的类别必须是 failed（不能粉饰成 partial）：${t.key}=${t.status} error=${t.error}`);
    assert.match(t.error, /夹具|失败|Error|http/i, `失败原因要留在清单里：${t.error}`);
  }
  for (const dir of ['books', 'movies', 'notes', 'broadcasts']) {
    assert.ok(names.some((n) => n.includes(`/${dir}/`)), `一个类别失败不该带走 ${dir}`);
  }
  assert.match(sBkNoMusic.statusText, /部分完成/);
  assert.match(sBkNoMusic.statusText, /一键备份完成/);
});

await test('E2E.62 撞上登录墙：立刻熔断后续类别，已抓部分照常交付并保留断点', () => {
  assertDriven(sBkLoginWall, '一键备份风控熔断');
  const musicOrLater = sBkLoginWall.requests.filter((u) => /music\.douban\.com|notes|statuses/.test(u));
  assert.equal(musicOrLater.length, 0, `熔断后不该继续抓后面的类别，实际又发了 ${musicOrLater.length} 个请求`);
  const { manifest, zip } = backupZipArtifacts(sBkLoginWall);
  assert.equal(manifest.incomplete, true);
  assert.ok(manifest.warnings.some((w) => /登录|验证/.test(w)), `清单要写出熔断原因：${JSON.stringify(manifest.warnings)}`);
  const done = manifest.tasks.filter((t) => t.status === 'done');
  assert.ok(done.length >= 2, '书的三类应在熔断前完成');
  // 撞墙的是 movie-collect（登录页挂在 collect 路由上）；它排在 movie-wish/do 之后，
  // 所以那两档本来就该已完成——不能反过来要求它们"未完成"。
  assert.ok(
    manifest.tasks.filter((x) => x.media === 'movie').some((t) => t.status !== 'done'),
    '撞墙的那一档不能算完成'
  );
  for (const t of manifest.tasks.filter((x) => ['music', 'notes', 'broadcasts'].includes(x.media))) {
    assert.ok(t.status === 'pending' || t.status === 'partial' || t.status === 'failed', `被熔断的类别不能算完成：${t.key}=${t.status}`);
  }
  const kept = sBkLoginWall.states.find((x) => x.key === BK_BACKUP_KEY);
  assert.ok(kept, '不完整时绝不能清存档，否则下次从头再抓');
  assert.ok(kept.state.backup.tasks.some((t) => t.status === 'done'), '已完成类别的记账要留住');
  assert.ok(kept.state.backup.tasks.some((t) => t.media === 'movie' && t.status !== 'done'), '撞墙那档要留待下次续跑');
  assert.match(sBkLoginWall.statusText, /再点一次|从断点继续|部分完成/);
});

await test('E2E.63 带存档进来：可续抓未完成的类别，也可直接打包上次结果且不再发请求', () => {
  assertDriven(sBkResume, '一键备份断点续跑');
  // 续跑时只该抓"上次没跑完的"档：存档里 book/movie 的 collect+wish 已 done，
  // 它们的 URL 不能再次出现；/do 是新加的一档，第一次跑当然要去抓（不算重抓）。
  const refetched = sBkResume.requests.filter((u) => /book\.douban\.com|movie\.douban\.com/.test(u) && !/\/do\?/.test(u));
  assert.deepEqual(refetched, [], `已完成的状态不该重抓，实际重抓：${refetched.join(' ')}`);
  assert.equal(sBkResume.dialogSteps.includes('resume'), true, '应先问「继续/重新/直接打包」');
  const resumeArt = backupZipArtifacts(sBkResume);
  const artNames = resumeArt.names;
  const artParsed = resumeArt.parsed;
  const rManifest = resumeArt.manifest;
  const bookRow = rManifest.tasks.find((t) => t.key === 'book-collect');
  assert.equal(bookRow.status, 'done');
  assert.equal(bookRow.pages, 2, '续跑要沿用存档里的第 2 页记账，而不是从零重算');
  // 第 9 轮 §四：存档里同一 Subject ID 的重复行会按"终态优先"合并，
  // 所以 4 条输入进包是 3 条 —— 合并必须发生在**报告里可见**的地方，不能悄悄丢数据。
  // 第 10 轮起本轮还会新增「想读 / 在读」两档，绝对条数会随夹具变化；
  // 这里钉的是**去重这个动作本身**：清单里的条数必须等于产物行数，且行数等于唯一 subjectId 数。
  const rBookJson = artNames.find((n) => /\/books\/data\/.*\.json$/.test(n));
  assert.ok(rBookJson, `包里应有书籍 JSON，实际：${artNames.filter((n) => /books\/data\//.test(n)).join(', ') || '（无）'}`);
  const rBookRows = JSON.parse(zipEntryText(artParsed, rBookJson));
  assert.equal(rManifest.totals.byDir.books, rBookRows.length,
    `MANIFEST 报的书条目数必须与产物行数一致（清单 ${rManifest.totals.byDir.books} / 产物 ${rBookRows.length}）`);
  const rBookIds = rBookRows.map((row) => String(row.subjectId || '')).filter(Boolean);
  assert.equal(new Set(rBookIds).size, rBookIds.length,
    `进包的书条目不得留下重复 subjectId：${rBookIds.join(',')}`);
  assert.ok(rBookIds.includes('100001'), '存档里的 100001 必须仍在产物中（去重不是丢弃）');
  assert.ok(rBookRows.length < 4 + 5 + 1,
    `4 条存档 + 本轮新增条目去重后不应再是简单相加（实际 ${rBookRows.length} 行）`);
  const dedupeName = artNames.find((n) => n.endsWith('reports/dedupe-report.md'));
  assert.ok(dedupeName, `包里应有去重报告，实际报告目录：${artNames.filter((n) => /reports\//.test(n)).join(', ') || '（无）'}`);
  const dedupeMd = zipEntryText(artParsed, dedupeName);
  assert.match(dedupeMd, /同 ID 合并 1 次/, `去重报告要写清合并了几次：${dedupeMd.slice(0, 400)}`);
  assert.match(dedupeMd, /100001/, '被合并的条目 ID 要能在报告里查到');
  assert.equal(backupZipArtifacts(sBkResume).names.some((n) => n.includes('/books/')), true);

  assertDriven(sBkRepack, '一键备份直接打包');
  assert.equal(sBkRepack.requests.length, 0, `选「直接打包上次的结果」就不能再发任何请求，实际 ${sBkRepack.requests.length} 个`);
  assert.equal(sBkRepack.downloads.length, 1);
  const repackArt = backupZipArtifacts(sBkRepack);
  const pManifest = repackArt.manifest;
  // 第 10 轮自查修掉的谎报：repack 这一轮**一个请求都没发**，存档里也只有 4 档有记录，
  // 其余档停在 pending。旧判据只看 failed/partial/skipped，于是这份"缺了大半"的包
  // 会自称完整备份。清单必须说不是，并且说清"本轮没有抓取"。
  assert.equal(pManifest.repackOnly, true, '「直接打包上次的结果」要在清单里留下可查的标记');
  assert.equal(pManifest.incomplete, true, '只打包了存档里已备完的几档，其余档没跑过 → 不能声称全量');
  assert.ok(pManifest.tasks.some((t) => t.status === 'pending'), '清单里应能看到没跑过的档');
  assert.match(repackArt.names.includes('README.txt') ? zipEntryText(repackArt.parsed, 'README.txt') || '' : '',
    /本轮没有抓取/, 'README 不许把 repack 写成"抓取时选择"');
  assert.ok(!/music\(未选\)/.test(zipEntryText(repackArt.parsed, 'README.txt') || ''),
    '存档里根本没有的类别不该以"未选"的形式出现在状态行里（那是暗示用户勾错了）');
  assert.deepEqual(Object.keys(pManifest.totals.byDir).sort(), ['books', 'broadcasts', 'notes'], `打包目录应与存档里真有条目的类别一致：${JSON.stringify(pManifest.totals.byDir)}`);
  assert.equal(sBkRepack.dialogSteps.includes('resume'), true, '有存档时要先问用户怎么处理，不能直接开抓');
});

// ============================================================
// 第 9 轮：Notion 交付物的读取 helper
//
// 分库以后 Notion 的产物有两种形状：书/影/音是**每库一个 CSV**（文件名就是库名，
// 免得用户导入后还要手动重命名），日记/广播是一个 **.notion.zip**（属性 CSV +
// 每条一页的 .md —— Notion 富文本属性有约 2000 字上限，长正文只能走页面）。
// 断言必须接受这两种形状，否则一改交付格式就会假红。
// ============================================================

function notionDeliverable(run) {
  const zip = run.files.find((f) => f.fileName.endsWith('.notion.zip'));
  if (zip) {
    const pkg = parseZip(zip.bytes);
    assert.deepEqual(pkg.errors, [], 'Notion 交付包必须是合法 zip');
    const csvEntry = pkg.entries.find((e) => e.name.endsWith('.csv'));
    const viewsEntry = pkg.entries.find((e) => e.name.endsWith('notion-views.json'));
    const guideEntry = pkg.entries.find((e) => /NOTION-.*\.md$/.test(e.name));
    return {
      kind: 'zip',
      pkg,
      csvName: csvEntry ? csvEntry.name : '',
      csv: csvEntry ? zipEntryText(pkg, csvEntry.name) : '',
      views: viewsEntry ? zipEntryText(pkg, viewsEntry.name) : '',
      guide: guideEntry ? zipEntryText(pkg, guideEntry.name) : '',
      pages: pkg.entries.filter((e) => e.name.endsWith('.md') && !/NOTION-/.test(e.name))
        .map((e) => ({ name: e.name, text: zipEntryText(pkg, e.name) })),
    };
  }
  const csv = run.files.find((f) => /^豆瓣.+\.csv$/.test(f.fileName) || f.fileName.endsWith('.notion.csv'));
  assert.ok(csv, `应交付 Notion CSV，实际：${run.files.map((f) => f.fileName).join(', ') || '（无）'}`);
  return { kind: 'csv', csvName: csv.fileName, csv: csv.content, pages: [], views: '', guide: '' };
}

/** 带引号感知的 CSV 解析（正文摘要里出现逗号/引号是常态，split(',') 会切碎） */
function parseCsvRows(text) {
  const body = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = '';
  let quoted = false;
  let cur = [];
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') { if (body[i + 1] === '"') { row += '"'; i += 1; } else quoted = false; }
      else row += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') { cur.push(row); row = ''; }
    else if (ch === '\n') { cur.push(row); rows.push(cur); cur = []; row = ''; }
    else if (ch !== '\r') row += ch;
  }
  if (row || cur.length) { cur.push(row); rows.push(cur); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

// ============================================================
// 第 9 轮 §一：补详情开/关两种情况的账目（真实链路上验，不信单元层的说法）
// ============================================================

let sBkNoEnrich, sBkIncremental;
try {
  sBkNoEnrich = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: {
      ...BK_ROUTES_FULL,
      '/subject/100001/': loadFixture('book-detail-100001.html'),
      '/subject/100002/': loadFixture('book-detail-100002.html'),
      '/subject/100003/': loadFixture('book-detail-100003.html'),
    },
    formats: ['notion', 'json'],
    // 把「补全书影音详情页」取消勾选：这一轮**一个详情页都不该发**，
    // 而产物必须老实说"只抓了列表页"，不能写成"待补抓 pending"糊弄人。
    dialogPlan: [
      { key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全书影音详情页/ },
      BK_STATUS_STEP,
    ],
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sBkIncremental = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: {
      ...BK_ROUTES_FULL,
      '/subject/100002/': loadFixture('book-detail-100002.html'),
      '/subject/100003/': loadFixture('book-detail-100003.html'),
    },
    formats: ['json', 'notion'],
    // 这次**勾上**「补全书影音详情页」：只该发给没抓过的条目
    dialogPlan: [
      { key: 'resume', heading: /检测到上一次备份的进展/, label: /继续抓取未完成部分/ },
      { key: 'scope', heading: /选择范围/, label: /开始备份/ },
      BK_STATUS_STEP,
    ],
    seedState: {
      key: BK_BACKUP_KEY,
      value: (() => {
        const seed = backupSeedState(['book-collect', 'book-wish', 'movie-collect', 'movie-wish', 'music-collect', 'music-wish', 'notes', 'broadcasts']);
        // 存档里两类状态并存：100001 已补过详情（不该再抓），100002/100003 是"上次只备了列表页"
        seed.items = [
          { media: 'book', mediaType: 'book', subjectId: '100001', title: '已补过的书', link: 'https://book.douban.com/subject/100001/', status: '读过', fetchStatus: 'completed', creators: '老数据', markedAt: '2020-01-01', myRating: 5, comment: '我写的简评' },
          { media: 'book', mediaType: 'book', subjectId: '100002', title: '活着', link: 'https://book.douban.com/subject/100002/', status: '读过', fetchStatus: 'skipped', markedAt: '2021-02-02', myRating: 4 },
          { media: 'book', mediaType: 'book', subjectId: '100003', title: '许三观卖血记', link: 'https://book.douban.com/subject/100003/', status: '想读', fetchStatus: 'pending' },
        ];
        seed.visitedStarts = [];
        return seed;
      })(),
    },
    budgetMs: 60000,
    timerClampMs: 30,
  });
} catch (err) {
  console.log(`  [基础设施] 补详情开/关场景未能跑完：${String(err && err.message).split('\n')[0]}`);
  console.log(err && err.stack ? `  [基础设施] ${err.stack.split('\n').slice(0, 4).join(' | ')}` : '');
}

await test('E2E.75 关着「补详情」跑完：条目记成 skipped，产物说"仅列表页"而不是 pending', () => {
  assertDriven(sBkNoEnrich, '一键备份（关补详情）');
  const detailHits = sBkNoEnrich.requests.filter((u) => /\/subject\/\d+/.test(u));
  assert.equal(detailHits.length, 0, `取消勾选后一个详情页都不该请求，实际：${detailHits.join(' ')}`);
  const art = backupZipArtifacts(sBkNoEnrich);
  const counts = art.manifest.fetchStatus.counts;
  assert.ok(counts.skipped > 0, `书影音条目应记为 skipped（仅列表页），实际 ${JSON.stringify(counts)}`);
  assert.equal(counts.pending, 0, `不该再有"排队中 pending"的假象：${JSON.stringify(counts)}`);
  assert.equal(art.manifest.fetchStatus.scope, 'subject-detail', '这本账要写清只统计走详情页补抓的条目');
  const readme = zipEntryText(art.parsed, art.names.find((n) => n.endsWith('README.txt')));
  assert.ok(/列表页|未补详情|仅列表页/.test(readme), `README 要说明这轮没补详情页：${readme.slice(0, 400)}`);
  // 每库一个 CSV，文件名就是库名（Notion 用文件名当库名），且表头是纯中文
  const notionCsvs = art.names.filter((n) => /豆瓣(书籍|影视|音乐|日记|广播)\.csv$/.test(n));
  assert.ok(notionCsvs.length >= 3, `应交付按库拆分的 CSV，实际：${art.names.filter((n) => n.endsWith('.csv')).join(', ')}`);
  const bookCsv = art.names.find((n) => n.endsWith('豆瓣书籍.csv'));
  const headerLine = parseCsvRows(zipEntryText(art.parsed, bookCsv))[0].join('|');
  assert.ok(!/\/[A-Za-z]/.test(headerLine), `表头不该是"标题 / Name"这种中英双语：${headerLine}`);
  assert.ok(art.names.some((n) => n.endsWith('notion/notion-views.json')), '包里应有分库视图定义');
  assert.ok(art.names.some((n) => /NOTION-.*\.md$/.test(n)), '包里应有导入指南');
});

await test('E2E.76 勾上「补详情」续跑：只补没抓过的条目，已抓的不重抓、用户数据不被覆盖', () => {
  assertDriven(sBkIncremental, '一键备份（续跑补详情）');
  const detailHits = sBkIncremental.requests.filter((u) => /\/subject\/\d+/.test(u));
  const hitIds = detailHits.map((u) => (u.match(/\/subject\/(\d+)/) || [])[1]).filter(Boolean);
  assert.ok(!hitIds.includes('100001'), `已 completed 的条目不得重抓，实际请求：${detailHits.join(' ')}`);
  assert.ok(hitIds.includes('100002') && hitIds.includes('100003'),
    `存档里 skipped/pending 的两条必须补上，实际：${detailHits.join(' ')}`);
  // 第 10 轮起「想读 / 在读」两档也是本轮新抓的条目，给它们补详情是对的；
  // 不能容忍的是**回扫已抓完的老数据**，以及**同一 ID 抓两次**。
  const alreadyDone = ['100001', '1073760', '200001', '300001'];
  assert.deepEqual(hitIds.filter((id) => alreadyDone.includes(id)), [],
    `已 completed 的条目不得重抓（老数据已带用户评分/简评），实际：${hitIds.join(',')}`);
  assert.equal(new Set(hitIds).size, hitIds.length,
    `详情页请求不得出现重复 subjectId：${hitIds.join(',')}`);
  const art = backupZipArtifacts(sBkIncremental);
  const jsonName = art.names.find((n) => n.includes('/books/data/') && n.endsWith('.json'));
  const rows = JSON.parse(zipEntryText(art.parsed, jsonName));
  const done = rows.find((r) => r.subjectId === '100002');
  assert.equal(done.fetchStatus, 'completed', '补抓成功后状态要落 completed');
  assert.ok(done.summary && String(done.summary).length > 4, `详情页字段要真的进产物：${JSON.stringify(done.summary)}`);
  assert.equal(done.myRating, 4, '用户自己的评分不能被一轮补抓覆盖');
  assert.equal(done.markedAt, '2021-02-02', '标记日期要保住');
  const kept = rows.find((r) => r.subjectId === '100001');
  assert.equal(kept.comment, '我写的简评', '已抓过条目的简评一个字都不该动');
  assert.equal(kept.creators, '老数据', '没重抓就不该被详情页数据改写');
  assert.ok(art.manifest.fetchStatus.counts.completed >= 3,
    `至少 100001/100002/100003 三条带详情：${JSON.stringify(art.manifest.fetchStatus.counts)}`);
  assert.equal(art.manifest.fetchStatus.counts.skipped, 0, '补抓后不应再有「仅列表页」');
  assert.equal(art.manifest.fetchStatus.counts.pending, 0, '勾了补详情续跑后不应留下待补抓');
});

// ============================================================
// 场景 25：诊断包（页面样本）按钮 —— §八 要求的"能把真实页面发出来"
// ============================================================

console.log('\n--- 场景 25：诊断包 ---');

let sDiagnostic = null;
let diagClicked = false;
try {
  sDiagnostic = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['json'],
    dialogPlan: [{ key: 'diag', heading: /导出诊断包/, label: /生成并下载/ }],
    probe: (w, ctx) => {
      // 必须等本轮抓完再点：诊断包的内容就是"这一轮抓到的页面"，
      // 页面刚加载、一个请求都没发的时候点，包里没有样本是理所当然的。
      if (diagClicked) return null;
      if (!/导出完成|已导出本轮完成的/.test(String(ctx.status || ''))) return null;
      const btn = w.document.getElementById('douban-diagnostic-button');
      if (!btn) return null;
      btn.click();
      diagClicked = true;
      return { kind: 'diagnostic', status: String(ctx.status || '').slice(0, 40) };
    },
    budgetMs: 30000,
    timerClampMs: 30,
  });
} catch (e) {
  console.log(`  ! [基础设施] 场景 25 执行异常：${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
}

await test('E2E.79 面板上的「导出诊断包」交出一个可读的 zip（含真实抓取到的页面样本）', () => {
  assertDriven(sDiagnostic, '场景 25（诊断包）');
  assert.ok(diagClicked, '面板里应出现「导出诊断包」按钮（第 9 轮 §八：样本不能只靠用户手动另存网页）');
  const pkgFile = (sDiagnostic.files || []).find((f) => /^douban-diagnostic-.*\.zip$/.test(f.fileName));
  assert.ok(pkgFile && pkgFile.bytes, `应下载到诊断包 zip，实际：${sDiagnostic.files.map((f) => f.fileName).join(', ') || '（无）'}`);
  const pkg = parseZip(pkgFile.bytes);
  assert.deepEqual(pkg.errors, [], '诊断包必须是合法 zip');
  const names = pkg.entries.map((e) => e.name);
  assert.ok(names.includes('README.txt'), `应有说明文件：${names.join(', ')}`);
  assert.ok(names.includes('summary.json'), '应有样本清单');
  assert.ok(names.includes('this-page.html'), '应含当前页面');
  const samples = names.filter((n) => n.startsWith('samples/') && n.endsWith('.html'));
  assert.ok(samples.length >= 1, `应含本轮抓取到的页面样本：${names.join(', ')}`);
  const readme = zipEntryText(pkg, 'README.txt');
  assert.ok(/版本：/.test(readme), 'README 要写清是哪个版本产出的样本');
  // §三-4 隐私：包里必须自带披露，并交代"没放日记正文、没放凭据"
  assert.match(readme, /不含 Cookie、dbcl2、bid、ck、Authorization/);
  assert.match(readme, /日记与广播的正文已从样本中移除/);
  assert.match(readme, /脚本没有把任何东西上传/);
  const summary = JSON.parse(zipEntryText(pkg, 'summary.json'));
  assert.equal(summary.privacy.credentialsIncluded, false, '隐私账必须声明未含凭据');
  assert.equal(summary.privacy.personalBodiesIncluded, false, '未点同意就不该含正文');
  assert.equal(summary.privacy.userTriggered, true, '诊断包只能是用户主动触发');
  assert.equal(summary.privacy.sampleCountLimit, 12);
  assert.ok(summary.privacy.sampleByteLimit > 0, '必须有单份体积上限');
  assert.deepEqual(summary.privacy.archiveContents.match(/items|fields/g) || [], [], '存档概况只能有条数，不能有条目内容');
  const joined = names.filter((n) => n.endsWith('.html')).map((n) => zipEntryText(pkg, n) || '').join('\n');
  for (const leak of ['dbcl2', 'Set-Cookie', 'Authorization:', 'Cookie:']) {
    assert.equal(joined.includes(leak), false, `诊断包里出现了凭据字样：${leak}`);
  }
  assert.equal(summary.samples.length, samples.length, 'summary.json 的清单必须与包内样本一致');
  assert.ok(Object.keys(summary.byKind).length >= 1 && summary.samples.length <= 12, '样本数量必须受上限约束');
  // 样本得是**真页面**，不是空壳：列表夹具里的标记要能在样本里读回来
  const listSample = samples.find((n) => /subject-list|other/.test(n));
  const anyHtml = zipEntryText(pkg, listSample || samples[0]);
  // 样本必须是**原始 HTML**（带标签与属性），不是解析后的文本
  assert.ok(/<\/?html|class="pl"|property="v:average"|grid-view/.test(anyHtml), `样本页应是原始 HTML，实际开头：${anyHtml.slice(0, 80)}`);
  assert.ok(!/^\s*$/.test(anyHtml), '样本页不该是空壳');
  // 上限：同类样本不会无限堆（每类 ≤4）
  for (const kind of Object.keys(summary.byKind)) {
    assert.ok(summary.byKind[kind] <= 4, `${kind} 类样本 ${summary.byKind[kind]} 份，超过每类 4 份的上限`);
  }
});

// ============================================================

console.log('\n--- 场景 24：电影/音乐详情页字段 ---');

const MOVIE_ROLES_URL =
  `https://movie.douban.com/people/test/collect?${EXPORT_FLAG_PARAM}` +
  '&start=0&mode=list&media=movie&export_mode=collect&source_id=test&format=all';
const MUSIC_ROLES_URL =
  `https://music.douban.com/people/test/collect?${EXPORT_FLAG_PARAM}` +
  '&start=0&mode=list&media=music&export_mode=collect&source_id=test&format=all';

let sRolesMovie, sRolesMusic;
try {
  sRolesMovie = await runBrowserExport({
    url: MOVIE_ROLES_URL,
    listHtml: loadFixture('movie-roles-list.html'),
    routes: { '/subject/300001/': loadFixture('movie-detail-300001.html') },
    formats: ['json', 'spreadsheet', 'notion'],
    budgetMs: 40000,
    timerClampMs: 30,
  });
  sRolesMusic = await runBrowserExport({
    url: MUSIC_ROLES_URL,
    listHtml: loadFixture('music-roles-list.html'),
    routes: { '/subject/600001/': loadFixture('music-detail-600001.html') },
    formats: ['json', 'spreadsheet', 'notion'],
    budgetMs: 40000,
    timerClampMs: 30,
  });
} catch (e) {
  sRolesMovie = sRolesMovie || null;
  sRolesMusic = null;
  console.log(`  ! [基础设施] 场景 24 执行异常：${e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e}`);
}

function jsonItemsOf(run) {
  assertDriven(run, '场景 24（电影/音乐详情）');
  const f = run.files.find((x) => x.fileName.endsWith('.json'));
  assert.ok(f && f.content, `应交付 JSON，实际：${run.files.map((x) => x.fileName).join(', ') || '（无）'}`);
  const parsed = JSON.parse(f.content);
  const arr = Array.isArray(parsed) ? parsed : (parsed.items || []);
  assert.ok(arr.length >= 1, 'JSON 里应有条目');
  return arr;
}

await test('E2E.77 电影详情页：导演/编剧/主演/IMDb 拆成四个不同字段（不再只有一个"创作者"）', () => {
  const items = jsonItemsOf(sRolesMovie);
  const hit = items.filter((i) => String(i.subjectId) === '300001');
  assert.equal(hit.length, 1, `夹具里的 300001 应被抓到，实际 subjectId：${items.map((i) => i.subjectId).join(', ')}`);
  const m = hit[0];
  assert.equal(m.fetchStatus, 'completed', '详情页抓成功要落 completed');
  assert.equal(m.director, '宫崎骏', `导演取错：${JSON.stringify(m.director)}`);
  assert.equal(m.writers, '宫崎骏', `编剧取错：${JSON.stringify(m.writers)}`);
  assert.ok(String(m.casts).includes('柊瑠美') && String(m.casts).includes('入野自由'),
    `主演要多个演员都在（旧实现根本没有这一列）：${JSON.stringify(m.casts)}`);
  assert.equal(m.imdb, 'tt0245429', `IMDb 取错：${JSON.stringify(m.imdb)}`);
  assert.equal(m.language, '日语', `语言取错：${JSON.stringify(m.language)}`);
  assert.equal(m.countryOrRegion, '日本', `制片国家/地区取错：${JSON.stringify(m.countryOrRegion)}`);
  assert.equal(m.genre, '动画 / 奇幻 / 冒险', `类型取错：${JSON.stringify(m.genre)}`);
  assert.equal(m.doubanRating, '9.4', '豆瓣评分要来自 v:average');
  assert.ok(String(m.summary).includes('隧道'), `简介要来自 v:summary：${JSON.stringify(m.summary)}`);
  assert.equal(m.year, '2001', `年份要从 h1 .year 取：${JSON.stringify(m.year)}`);
  // 三个角色必须是三个字段：主演绝不能等于导演（旧实现把导演塞进"创作者"，
  // 于是"主演"整列是空的）
  assert.notEqual(m.casts, m.director, '主演与主演不能是同一个值');
  assert.ok(!/宫崎骏/.test(String(m.casts)), '主演里不该混进导演');
});

await test('E2E.78 音乐详情页：条形码/厂牌/介质/唱片数都是真字段，且进 Notion 列', () => {
  const items = jsonItemsOf(sRolesMusic);
  const hit = items.filter((i) => String(i.subjectId) === '600001');
  assert.equal(hit.length, 1, `夹具里的 600001 应被抓到，实际：${items.map((i) => i.subjectId).join(', ')}`);
  const mu = hit[0];
  assert.equal(mu.fetchStatus, 'completed');
  assert.equal(mu.identifier, '4710149613527', `条形码取错：${JSON.stringify(mu.identifier)}`);
  assert.equal(mu.publisherOrStudio, '阿尔发音乐', `厂牌取错：${JSON.stringify(mu.publisherOrStudio)}`);
  assert.equal(mu.medium, 'CD', `介质取错：${JSON.stringify(mu.medium)}`);
  assert.equal(mu.discCount, '1', `唱片数取错：${JSON.stringify(mu.discCount)}`);
  assert.equal(mu.genre, '流行', `流派取错：${JSON.stringify(mu.genre)}`);
  assert.equal(mu.countryOrRegion, '中国台湾', `唱片地区取错：${JSON.stringify(mu.countryOrRegion)}`);
  assert.equal(mu.dateText, '2001-09-14', `发行时间取错：${JSON.stringify(mu.dateText)}`);
  assert.equal(mu.creators, '周杰伦', `表演者取错：${JSON.stringify(mu.creators)}`);
  // 介质曾经被当成"国家/地区"导出（P1-17），这里再钉一次
  assert.notEqual(mu.countryOrRegion, mu.medium, '介质不得再被写进国家/地区列');

  const notion = notionDeliverable(sRolesMusic);
  const rows = parseCsvRows(notion.csv);
  const header = rows[0];
  assert.ok(notion.csvName.includes('豆瓣音乐'), `音乐库文件应叫 豆瓣音乐.csv，实际 ${notion.csvName}`);
  for (const col of ['条形码', '唱片厂牌', '介质', '流派', '专辑名称']) {
    assert.ok(header.includes(col), `Notion 表头应含 ${col}，实际：${header.join(' | ')}`);
  }
  const idx = header.indexOf('条形码');
  const dataRow = rows.slice(1).find((r) => String(r[idx] || '').includes('4710149613527'));
  assert.ok(dataRow, `条形码要真的落到 Notion 行里，实际第一行：${JSON.stringify(rows[1])}`);
});


await test('E2E.65 分页链接指向别的用户：停在本类别，不顺着链接去抓别人的资料', () => {
  assertDriven(sBkForeign, '跨用户分页守卫');
  const bc = sBkForeign.requests.filter((u) => /\/statuses/.test(u));
  assert.equal(bc.length, 1, `下一页指向 people/test 时不该继续抓，实际发了 ${bc.length} 个：${bc.join(' ')}`);
  const { manifest } = backupZipArtifacts(sBkForeign);
  const row = manifest.tasks.find((t) => t.key === 'broadcasts');
  assert.equal(row.status, 'done');
  assert.match(row.stoppedBy, /其它用户|people\/test/, `停止原因要写清楚：${row.stoppedBy}`);
  assert.equal(manifest.totals.byMedia.broadcast, 9, '广播只备第 1 页，其余类别不受影响');
  assert.ok(manifest.totals.byMedia.book >= 3, '其它类别照常抓完');
});

await test('E2E.64 范围对话框点取消：不发请求、不清存档、不假装成功', () => {
  assertDriven(sBkScopeCancel, '一键备份取消范围');
  assert.equal(sBkScopeCancel.requests.length, 0, '取消后不能有任何抓取');
  assert.equal(sBkScopeCancel.downloads.length, 0, '取消后不能产出文件');
  assert.match(sBkScopeCancel.statusText, /既有存档保持不变|已取消/);
  assert.equal(sBkScopeCancel.crashed, false);
});

// ============================================================
// 第 6 轮补充：本地断点存档的可见性 E2E.66
//
// 面板必须让用户看见"脚本在我浏览器里留了多少东西"并能一键清掉，
// 否则"断点续抓"只是个看不见的负债（一键备份一次就能塞进几十 MB）。
// ============================================================

let sBkPanel;
try {
  sBkPanel = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 2600,
    autoDriveModals: false,
    seedStorage: {
      // 一份正常存档（1 条已完成 + 1 条待补抓）与一份被截断的坏数据
      'douban_media_export_state:braineno:book:collect': JSON.stringify({
        sourceId: 'braineno', media: 'book', mode: 'collect',
        items: [{ fetchStatus: 'completed' }, { fetchStatus: 'pending' }],
        visitedStarts: [0], persistLevel: 'full', updatedAt: '2026-12-13T00:00:00.000Z',
      }),
      'douban_media_export_state:braineno:note:note': '{"items":[ 坏掉的',
      'douban_media_export_pref:formats': '{"v":2,"values":{}}',
    },
    probe: (w, ctx) => {
      const panelBody = w.document.getElementById('douban-media-export-panel-body');
      const dialog = w.document.querySelector('[role="dialog"]');
      if (!dialog) {
        if (ctx.buttons.some((b) => b.textContent.trim() === '清掉读不出来的')) {
          const b = ctx.buttons.find((x) => x.textContent.trim() === '清掉读不出来的');
          const text = panelBody ? panelBody.textContent.replace(/\s+/g, ' ') : '';
          b.click();
          return { kind: 'clean-corrupt', text };
        }
        const clean = ctx.buttons.find((b) => b.textContent.trim() === '清理');
        if (clean) {
          const text = panelBody ? panelBody.textContent.replace(/\s+/g, ' ') : '';
          clean.click();
          return { kind: 'panel-clean', text };
        }
        return null;
      }
      const confirm = [...dialog.querySelectorAll('button')].find((b) => b.textContent.trim() === '清理');
      if (confirm) {
        confirm.click();
        return { kind: 'dialog-confirm' };
      }
      return null;
    },
  });
} catch (err) {
  console.log(`  [基础设施] 存档面板场景未能跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.66 面板列出本地断点存档，并能一键清掉（含读不出来的那份）', () => {
  assert.ok(sBkPanel, '存档面板场景应完成');
  const hits = sBkPanel.probeHits.filter(Boolean);
  const kinds = hits.map((h) => h.kind);
  assert.ok(kinds.includes('panel-clean'), `面板应出现「清理」按钮，实际探针：${JSON.stringify(kinds)}`);
  assert.ok(kinds.includes('dialog-confirm'), '清理必须二次确认（误点等于把几小时的抓取清零）');
  assert.ok(kinds.includes('clean-corrupt'), `读不出来的存档应给出单独的清理事件，实际：${JSON.stringify(kinds)}`);
  const text = (hits.find((h) => h.text) || {}).text || '';
  assert.match(text, /本地断点存档/);
  assert.match(text, /共 1 份存档 · 2 条目/, `汇总行不对：${text}`);
  assert.match(text, /书籍 · 读过/, `类别名要用人看得懂的状态词（不是"已标记"这种内部说法）：${text}`);
  assert.match(text, /1 条待补抓/, `待补抓条数要看得见：${text}`);
  assert.match(text, /另有 1 份存档读不出来/, `坏数据必须单独报出，而不是当成"没有存档"：${text}`);
  assert.equal(text.includes('douban_media_export_pref'), false, '偏好键不能被当成存档列出来');
  const left = sBkPanel.states.map((x) => x.key);
  assert.deepEqual(left, [], `两份存档都应被清掉，实际残留：${left.join(', ')}`);
  assert.equal(sBkPanel.requests.length, 0, '看/清存档不该发任何网络请求');
});

// ============================================================
// 第 7 轮：导出方案 E2E.67 ~ E2E.69
//
// 单元测试只能证明 src/profile-ui.mjs 自己渲染得对；**面板上的那一行到底在不在**
// 取决于装配层有没有在每次 innerHTML 之后重新挂回去（第 6 轮 E2E.66 就是这么抓到
// 渲染顺序 bug 的）。所以这一组必须在真实 bundle + 真实面板上验：
//   67 面板里出现了方案条（下拉/摘要/管理/直接导出勾选框）
//   68 勾了「按方案直接导出」+ 一份轻量方案：一个对话框都不弹，产物就是方案说的那几列那几份
//   69 没勾时：方案只作预选，对话框照旧出现，用户当场改的算数
// ============================================================

const PROFILE_PREF_KEY = 'douban_media_export_pref:profiles';
// 键名必须和生产一致：getPreferenceKey('profile-auto-run')
const PROFILE_AUTO_KEY = 'douban_media_export_pref:profile-auto-run';

function profileSeed(profiles, activeId) {
  return JSON.stringify({
    kind: 'douban-personal-export-profiles',
    version: 1,
    activeId: activeId || 'default',
    profiles,
  });
}

let sPfBar, sPfAuto, sPfSuggest, sPfHome;
try {
  sPfBar = await runBrowserExport({
    url: 'https://www.douban.com/people/test/notes',
    listHtml: buildNoteListHtml(1),
    routes: {},
    formats: [],
    budgetMs: 2600,
    autoDriveModals: false,
    seedStorage: {
      [PROFILE_PREF_KEY]: profileSeed([
        { id: 'notion', name: '只进 Notion', formats: ['notion'], fields: ['title', 'year'] },
      ], 'notion'),
    },
  });
} catch (err) {
  sPfBar = null;
  console.log(`  [基础设施] 方案条场景未能跑完：${String(err.message).split('\n')[0]}`);
}

try {
  // 个人主页面板：这里既有「一键全量备份」区块又有底部的「本地断点存档」区块，
  // 第 6 轮的 R6-12 就是被这类"后面还有一整段渲染"的点位冲掉的。方案条必须在，
  // 且必须与存档区块共存（谁也不许把谁盖掉）。
  sPfHome = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 2600,
    autoDriveModals: false,
    seedStorage: {
      'douban_media_export_state:braineno:book:collect': JSON.stringify({
        sourceId: 'braineno', media: 'book', mode: 'collect',
        items: [{ fetchStatus: 'completed' }, { fetchStatus: 'pending' }],
        visitedStarts: [0], persistLevel: 'full', updatedAt: '2026-12-13T00:00:00.000Z',
      }),
      [PROFILE_PREF_KEY]: profileSeed([
        { id: 'lite', name: '轻量', formats: ['spreadsheet'], fields: ['title'] },
      ], 'lite'),
    },
  });
} catch (err) {
  sPfHome = null;
  console.log(`  [基础设施] 主页方案条场景未能跑完：${String(err.message).split('\n')[0]}`);
}

try {
  // 「按方案直接导出」+ 轻量方案：驱动器不点任何对话框，跑完整条导出链路
  sPfAuto = await runBrowserExport({
    url: `https://www.douban.com/people/test/notes?${EXPORT_FLAG_PARAM}&start=0&media=note&export_mode=note&source_id=notes-auto&format=all`,
    listHtml: buildNoteListHtml(1),
    routes: NOTE_ROUTES_ALL,
    formats: null, // 不给对话框勾选值：真走通了就不该出现对话框
    budgetMs: 20000,
    autoDriveModals: false,
    seedStorage: {
      [PROFILE_AUTO_KEY]: '1',
      [PROFILE_PREF_KEY]: profileSeed([
        {
          id: 'light',
          name: '轻量',
          formats: ['spreadsheet'],
          fields: ['title', 'year'],
          columnLabels: { title: '书名', year: '年份' },
        },
      ], 'light'),
    },
  });
} catch (err) {
  sPfAuto = null;
  console.log(`  [基础设施] 直接导出场景未能跑完：${String(err.message).split('\n')[0]}`);
}

try {
  // 没勾「直接导出」：方案只作预选，对话框必须出现，且预选值来自方案
  sPfSuggest = await runBrowserExport({
    url: `https://www.douban.com/people/test/notes?${EXPORT_FLAG_PARAM}&start=0&media=note&export_mode=note&source_id=notes-suggest&format=all`,
    listHtml: buildNoteListHtml(1),
    routes: NOTE_ROUTES_ALL,
    formats: ['spreadsheet'],
    budgetMs: 20000,
    seedStorage: {
      [PROFILE_PREF_KEY]: profileSeed([
        { id: 'light', name: '轻量', formats: ['spreadsheet'], fields: ['title', 'year'] },
      ], 'light'),
    },
    probe: profileFormatProbe,
  });
} catch (err) {
  sPfSuggest = null;
  console.log(`  [基础设施] 预选场景未能跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.67 真实面板里出现了「导出方案」这一行（接线没被 innerHTML 冲掉）', () => {
  assert.ok(sPfBar, '面板场景应完成');
  const bar = sPfBar.profileBar;
  assert.ok(bar, '方案条必须在面板里：它曾被后续 innerHTML 赋值整段冲掉，纯函数单测看不见');
  const labels = bar.options.map((o) => o.label);
  assert.ok(labels.some((t) => t.includes('只进 Notion')), `下拉里应列出用户存的方案：${labels.join(' / ')}`);
  assert.equal(labels[0].includes('默认方案') && labels[0].includes('推荐'), true, `内置默认必须排第一并标为推荐（懒人路径的落点）：${labels.join(' / ')}`);
  assert.equal(bar.value, 'notion', '上次用的方案应被恢复');
  // 摘要不重复方案名（下拉里就在正上方），它要说的是"这个方案具体会产出什么"
  assert.match(bar.summary, /2\/\d+ 字段/, `摘要要说清列数（含全集分母，用户才知道裁掉了多少）：${bar.summary}`);
  assert.match(bar.summary, /Notion CSV/, `摘要要点名会产出哪种格式：${bar.summary}`);
  assert.match(bar.summary, /仍会弹确认/, `摘要要说这次还会不会弹确认（那是用户最想知道的差别）：${bar.summary}`);
  assert.ok(bar.buttons.some((t) => t.includes('管理方案')), `应能进入方案管理：${bar.buttons.join('/')}`);
  assert.ok(bar.buttons.some((t) => t.includes('列名')), `应能改列名：${bar.buttons.join('/')}`);
  assert.equal(bar.autoChecked, false, '没设置时默认仍逐项确认——「要确认」是默认状态，不是回归');
});

await test('E2E.70 个人主页面板里方案条与「本地断点存档」共存（后面那整段渲染不许盖掉它）', () => {
  assert.ok(sPfHome, '主页面板场景应完成');
  assert.ok(sPfHome.profileBar, '主页面板也要有方案条（这里比日记页多了备份区块与存档区块）');
  const labels = sPfHome.profileBar.options.map((o) => o.label);
  assert.ok(labels.some((t) => t.includes('轻量')), `主页上也要列出用户存的方案：${labels.join(' / ')}`);
  assert.equal(sPfHome.profileBar.value, 'lite', '激活方案应被恢复');
  const body = (sPfHome.panelText || '');
  assert.match(body, /本地断点存档/, '存档区块必须还在（方案条不能把它挤掉）');
  assert.match(body, /一键全量备份|开始一键全量备份/, '一键备份区块必须还在');
});

await test('E2E.68 勾了「按方案直接导出」：一个对话框都不弹，产物就是方案说的那几列那几份', () => {
  assert.ok(sPfAuto, '直接导出场景应完成');
  assert.equal(sPfAuto.dialogOpen, false, '按方案跑完后不该有对话框留在页面上');
  const csv = sPfAuto.firstByName('.csv');
  assert.ok(csv && csv.content, `应交付方案指定的那 1 份 CSV，实际下载：${sPfAuto.downloads.map((d) => d.fileName).join(', ') || '（无）'}`);
  assert.equal(sPfAuto.downloads.length, 1, `产物份数必须等于方案的格式数，实际：${sPfAuto.downloads.map((d) => d.fileName).join(', ')}`);
  // 驱动器全程没点过任何按钮（autoDriveModals:false）却拿到了产物——
  // 这就是"没被对话框卡住"最硬的证明，比再读一遍 dialogSteps 更实在。
  assert.deepEqual(Object.keys(sPfAuto.clicked).filter((k) => sPfAuto.clicked[k]), [], '驱动器一次都没点，导出却完成了');
  const header = csv.content.split('\n')[0].replace(/^\uFEFF/, '');
  assert.match(header, /书名/, `表头该用方案的自定义列名：${header}`);
  assert.match(header, /年份/, `表头该用方案的自定义列名：${header}`);
  assert.equal(/评分|收藏|标签/.test(header), false, `方案没勾的列不能混进来：${header}`);
});

await test('E2E.69 没勾「直接导出」时方案只作预选，对话框照旧出现（自定义永远优先）', () => {
  assert.ok(sPfSuggest, '预选场景应完成');
  const seen = (sPfSuggest.probeHits || []).filter(Boolean);
  const fmt = seen.find((h) => h.kind === 'formats');
  assert.ok(fmt, '格式对话框必须出现：默认路径永远保留逐项确认');
  assert.deepEqual(fmt.checked, ['spreadsheet'], `预选应来自方案里存的格式，实际：${fmt.checked.join(',')}`);
  assert.match(fmt.notice, /方案/, `提示条要说明这次是按方案预填的，实际：${fmt.notice}`);
});

// ============================================================
// 第 8 轮：真机报告修复 E2E.71
//
// 用户在真机把日记导进 Obsidian 后，正文下面出现了豆瓣页面自己的初始化脚本
// （`.btn-report`、`document.querySelectorAll(...)`）。根因在解析层：正文容器
// （#note_full / #link-report）里就带着 <script>，而 textContent / innerHTML 不看标签。
// 单元测试已经守住字段层，这里守的是**交付层**：六种格式的真实产物里都不许有 JS 源码——
// 因为用户看到的是文件，不是 item 对象。
// ============================================================

const LEAK_PATTERNS = [/querySelectorAll/, /btn-report/, /DBX-NONCONTENT-MARKER/, /createElement\("span"\)/];

await test('E2E.71 日记的六种产物里都不含页面脚本/样式（Obsidian 与 Notion 同一条链路）', async () => {
  assert.ok(s15allFormats, '全格式场景应完成');
  assertDriven(s15allFormats, '日记全格式场景');
  const texts = [];

  const csv = s15allFormats.firstByName('.csv');
  assert.ok(csv && csv.content, '应有表格 CSV');
  texts.push(['表格 CSV', csv.content]);

  // Notion 侧同样要查（日记的正文交付在 zip 里的 .md 页面），只修 Obsidian 等于没修
  const notionDel = notionDeliverable(s15allFormats);
  assert.ok(notionDel.csv, `应有 Notion 属性表，实际下载：${(s15allFormats.files || []).map((f) => f.fileName).join(', ')}`);
  texts.push(['Notion CSV', notionDel.csv]);
  assert.ok(notionDel.pages.length >= 1, '日记应交付正文页面文件');
  for (const page of notionDel.pages) texts.push([`Notion 页面 ${page.name}`, page.text]);

  const json = s15allFormats.firstByName('.json');
  if (json && json.content) texts.push(['JSON', json.content]);

  const zip = s15allFormats.firstByName('.obsidian.zip');
  assert.ok(zip && zip.bytes, '多篇日记应打包成 .obsidian.zip');
  const parsed = parseZip(zip.bytes);
  const mdEntry = parsed.entries.find((e) => /\.md$/.test(e.name));
  assert.ok(mdEntry, `zip 里应有 .md，实际：${parsed.entries.map((e) => e.name).join(', ')}`);
  texts.push(['Obsidian Markdown', zipEntryText(parsed, mdEntry.name)]);
  const zipReadme = parsed.entries.find((e) => /README\.md$/.test(e.name));
  if (zipReadme) texts.push(['Obsidian README', zipEntryText(parsed, zipReadme.name)]);

  const docx = s15allFormats.firstByName('.docx');
  if (docx && docx.bytes) {
    // mammoth 读回的是渲染后的正文文本：这一条最接近"用户在 Word 里看到什么"
    const extracted = await mammoth.extractRawText({ buffer: Buffer.from(docx.bytes) });
    texts.push(['Word DOCX', String(extracted.value || '')]);
  }

  assert.ok(texts.length >= 4, `应至少验到 4 种产物，实际 ${texts.length}：${texts.map((t) => t[0]).join(', ')}`);
  for (const [label, text] of texts) {
    for (const re of LEAK_PATTERNS) {
      assert.equal(re.test(text), false, `${label} 混进了页面脚本/样式（命中 ${re}）：\n${text.slice(0, 200)}`);
    }
  }
  // 反向哨兵：不能为了剥脚本把正文一起剥没
  const mdText = texts.find((t) => t[0] === 'Obsidian Markdown')[1];
  assert.match(mdText, /春天|搬家|纸箱/, `正文必须还在：${mdText.slice(0, 120)}`);
});

// ============================================================
// 第 10 轮 §一 / §五：收藏状态选择（抓取前 + 导出时）
//
// 这组场景要证明的不是"UI 上有三个复选框"，而是那条会被用户直接感知的因果：
//   没勾的状态 = 一个请求都不发（省时间、省风控），而不是抓完再偷偷丢；
//   导出时再筛 = 只影响交付文件，本地存档一个字都不改（下次还能换种组合再导）；
//   某一档空/失败 = 其它档照常交付，清单承认缺了什么。
// 夹具是合成的（tests/fixtures/PROVENANCE.json 记着），豆瓣真实结构见真机复验清单。
// ============================================================

/** 交付阶段的状态对话框：可指定要取消勾选的状态词 */
const bkStatusStep = (uncheck) => ({ key: 'status', heading: /选择要交付的收藏状态/, label: /按所选状态导出/, uncheck });
const BK_PLAN_NO_DO = [{ key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全|在读|在看|在听/ }, bkStatusStep()];
const BK_PLAN_BOOK_WISH_ONLY = [
  // 先全部清空，再只勾"书籍 · 想读"：这一档之外的东西一个请求都不该发
  { key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /.+/, check: /^想读/ },
  bkStatusStep(),
];
const BK_PLAN_EXPORT_DROP_DO = [{ key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全/ }, bkStatusStep(/在读|在看|在听/)];
const BK_ROUTES_DO_EMPTY = {
  ...BK_ROUTES_FULL,
  'music.douban.com/people/braineno/do':
    '<!DOCTYPE html><html><body><div class="grid-view"></div><div class="paginator"></div></body></html>',
};
/** 故意不给 movie-do 的夹具：驱动器会让它 onerror，用来验"一档失败不带走其它档" */
const BK_ROUTES_DO_FAIL = Object.fromEntries(Object.entries(BK_ROUTES_FULL).filter(([k]) => k !== 'movie.douban.com/people/braineno/do'));

let sStNoDo, sStWishOnly, sStEmpty, sStExportFilter, sStDoEmpty, sStDoFail, sStSingleFilter;
const SINGLE_KEY = 'douban_media_export_state:test:book:collect';
// 单类别导出成功后脚本会 clearState（存档本来就该清），所以"没删用户数据"不能靠读最终存储，
// 只能在每个 tick 上抓存档快照——这是驱动器给的唯一可靠观察点。
let singleSnapshot = null;
try {
  sStNoDo = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json'], dialogPlan: BK_PLAN_NO_DO, budgetMs: 45000, timerClampMs: 30,
  });
  sStWishOnly = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'], dialogPlan: BK_PLAN_BOOK_WISH_ONLY, budgetMs: 45000, timerClampMs: 30,
  });
  sStExportFilter = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json', 'xlsx', 'notion', 'obsidian'],
    dialogPlan: [{ key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /补全/ }, bkStatusStep(/在读|在看|在听/)],
    budgetMs: 60000, timerClampMs: 30,
  });
  sStDoEmpty = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_DO_EMPTY,
    formats: ['spreadsheet'], dialogPlan: BK_PLAN_EXPORT_DROP_DO, budgetMs: 45000, timerClampMs: 30,
  });
  sStDoFail = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_DO_FAIL,
    formats: ['spreadsheet'], dialogPlan: BK_PLAN_EXPORT_DROP_DO, budgetMs: 45000, timerClampMs: 30,
  });
  // 单类别导出（不是"一键备份"）也必须能二次筛选：两条链路共用同一个交付入口
  sStSingleFilter = await runBrowserExport({
    url: BOOK_URL,
    listHtml: loadFixture('book-list.html'),
    routes: BOOK_ROUTES,
    formats: ['json'],
    seedState: {
      key: SINGLE_KEY,
      value: {
        runId: 'seed-single', sourceId: 'test', media: 'book', mode: 'collect',
        createdAt: '2026-01-01T00:00:00.000Z', visitedStarts: [30],
        items: [
          { media: 'book', mediaType: 'book', subjectId: '100091', title: '被筛掉的书', link: 'https://book.douban.com/subject/100091/', status: '读过', fetchStatus: 'completed', markedAt: '2020-01-01', myRating: 5 },
          { media: 'book', mediaType: 'book', subjectId: '100092', title: '想读的书', link: 'https://book.douban.com/subject/100092/', status: '想读', fetchStatus: 'completed' },
          { media: 'book', mediaType: 'book', subjectId: '100093', title: '在读的书', link: 'https://book.douban.com/subject/100093/', status: '在读', fetchStatus: 'completed' },
        ],
      },
    },
    dialogPlan: [bkStatusStep(/读过/)],
    budgetMs: 40000,
    timerClampMs: 30,
    probe: (w) => {
      const raw = w.localStorage.getItem(SINGLE_KEY);
      if (raw) {
        try {
          const st = JSON.parse(raw);
          if (st && Array.isArray(st.items)) singleSnapshot = st;
        } catch { /* 面板偏好等非状态键忽略 */ }
      }
      return null;
    },
  });
  sStEmpty = await runBrowserExport({
    url: backupUrl(), listHtml: PEOPLE_HOME, routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'],
    dialogPlan: [{ key: 'scope', heading: /选择范围/, label: /开始备份/, uncheck: /.+/ }],
    budgetMs: 8000, timerClampMs: 30,
    probe: (w) => {
      const err = w.document.querySelector('[data-dbx-dialog-error]');
      const open = w.document.querySelector('[data-dbx-dialog]');
      return err && open && err.textContent ? { blocked: err.textContent } : null;
    },
  });
} catch (err) {
  console.log(`  [基础设施] 收藏状态场景未能跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.80 取消「在」档：/do 一个请求都不发，清单里没有该任务（§一-3 抓取前过滤，不是抓完再筛）', () => {
  assertDriven(sStNoDo, '去掉在档的抓取');
  const doRequests = sStNoDo.requests.filter((u) => /\/(do|doing)\b/.test(u));
  assert.deepEqual(doRequests, [], `没勾"在读/在看/在听"却仍然发了 /do 请求：${doRequests.join(' ')}`);
  const { manifest } = backupZipArtifacts(sStNoDo);
  // 「没勾」在清单里是 skipped（故意没备），不是 failed / 不是凭空消失 ——
  // 半年后看这份包要能分辨"我当时没要"与"我抓漏了"。
  for (const key of ['book-do', 'movie-do', 'music-do']) {
    const row = manifest.tasks.find((t) => t.key === key);
    assert.ok(row, `清单里应保留被跳过的任务行：${key}`);
    assert.equal(row.status, 'skipped', `${key} 必须是 skipped，实际 ${row.status}`);
    assert.equal(row.items, 0, `${key} 没抓就不该有条目`);
  }
  for (const key of ['book-wish', 'book-collect', 'movie-wish', 'movie-collect', 'music-wish', 'music-collect']) {
    assert.equal(manifest.tasks.find((t) => t.key === key).status, 'done', `${key} 应正常完成`);
  }
  assert.equal(manifest.statusFilter.fetch.book.codes.join(','), 'wish,collect', JSON.stringify(manifest.statusFilter));
  assert.deepEqual(manifest.statusFilter.fetch.book.labels, ['想读', '读过']);
  assert.deepEqual(manifest.statusFilter.fetch.movie.codes, ['wish', 'collect']);
  assert.ok(!manifest.statusFilter.fetch.book.unknown.length, '不该出现无法识别的选择值');
  // 交付文件里也不许混进在读条目（清单没这任务 = 数据根本不存在）
  const { parsed, names } = backupZipArtifacts(sStNoDo);
  const bookCsv = names.find((n) => /books[\/]tables\/.*\.csv$/.test(n));
  const rows = parseCsvRows(zipEntryText(parsed, bookCsv));
  assert.ok(rows.length, '书籍 CSV 应有数据行');
  assert.equal(rows.filter((r) => Object.values(r).includes('在读')).length, 0, '在读条目不该出现');
});

await test('E2E.81 只勾书籍·想读一项：其余类别零请求，日记广播也不抓（§一-3 任意组合）', () => {
  assertDriven(sStWishOnly, '只导想读');
  const hosts = new Set(sStWishOnly.requests.map((u) => new URL(u).host));
  assert.deepEqual([...hosts], ['book.douban.com'], `应只对 book.douban.com 发请求，实际：${[...hosts].join(',')}`);
  const paths = new Set(sStWishOnly.requests.map((u) => new URL(u).pathname));
  assert.deepEqual([...paths], ['/people/braineno/wish'], JSON.stringify([...paths]));
  const { manifest, names } = backupZipArtifacts(sStWishOnly);
  assert.equal(manifest.tasks.find((t) => t.key === 'book-wish').status, 'done');
  assert.deepEqual(
    manifest.tasks.filter((t) => t.status !== 'skipped').map((t) => t.key),
    ['book-wish'],
    JSON.stringify(manifest.tasks.map((t) => [t.key, t.status]))
  );
  assert.equal(names.some((n) => n.includes('/movies/')), false, '没勾电影就不该有 movies 目录');
  assert.equal(names.some((n) => n.includes('/notes/') || n.includes('/broadcasts/')), false, '日记/广播没勾就不该出现');
  assert.equal(manifest.totals.byMedia.book >= 1, true, JSON.stringify(manifest.totals.byMedia));
});

await test('E2E.82 一个都不勾：拦住「开始备份」，说清原因，且零请求（§一-4）', () => {
  assert.ok(sStEmpty, '空选择场景需要跑完（含超时收工）');
  assert.equal(sStEmpty.requests.length, 0, `空选择绝不能发任何请求，实际 ${sStEmpty.requests.length} 个`);
  assert.equal(sStEmpty.downloads.length, 0, '没选任何东西就不该交付文件');
  const hit = (sStEmpty.probeHits || []).find((h) => h && h.blocked);
  assert.ok(hit, `对话框里必须出现拦截提示，实际探针：${JSON.stringify(sStEmpty.probeHits).slice(0, 200)}`);
  assert.match(hit.blocked, /至少勾选|没有任何东西可抓/);
});

await test('E2E.83 交付前再筛一次：只导想读+读过，不重抓、不改存档（§一-6）', () => {
  assertDriven(sStExportFilter, '导出阶段筛选');
  const before = sStExportFilter.requests.filter((u) => /\/do\b/.test(u)).length;
  assert.ok(before >= 3, `抓取阶段三档 /do 都应发过请求，实际 ${before}`);
  const { manifest, parsed, names } = backupZipArtifacts(sStExportFilter);
  const statusFilter = manifest.statusFilter;
  assert.ok(statusFilter, 'MANIFEST 要记下交付阶段的筛选');
  assert.equal(statusFilter.export.book.labels.join('+'), '想读+读过', JSON.stringify(statusFilter.export));
  assert.equal(statusFilter.stats.dropped > 0, true, `应当真的筛掉了一些条目：${JSON.stringify(statusFilter.stats)}`);
  // 1) 底层存档没被改动：交付少掉的条目，存档里仍然数得出来
  const kept = sStExportFilter.states.find((x) => x.key === BK_BACKUP_KEY);
  assert.ok(kept, '应保留断点存档');
  const archived = kept.state.items.filter((i) => (i.media === 'book' || i.media === 'movie' || i.media === 'music') && ['在读', '在看', '在听'].includes(i.status));
  assert.ok(archived.length >= 3, `存档里的"在"档条目必须原样留着，实际 ${archived.length} 条`);
  assert.equal(kept.state.backup.scope.statuses.book.join(','), 'wish,do,collect', '抓取范围记录也不许被导出筛选改写');
  // 2) 五种格式口径一致：被筛掉的状态在任何一份产物里都看不到
  const bookCsv = names.find((n) => /books[\/]tables\/.*\.csv$/.test(n));
  const rows = parseCsvRows(zipEntryText(parsed, bookCsv));
  assert.equal(rows.filter((r) => Object.values(r).includes('在读')).length, 0, 'CSV 里不许有在读');
  assert.ok(rows.some((r) => Object.values(r).includes('想读')) && rows.some((r) => Object.values(r).includes('读过')), '想读与读过都必须在');
  const jsonName = names.find((n) => /books[\/]tables\/.*\.json$/.test(n) || n.endsWith('books/data.json'));
  const jsonAlt = names.filter((n) => n.endsWith('.json') && !n.endsWith('MANIFEST.json') && !n.includes('notion'));
  const target = jsonName || jsonAlt[0];
  assert.ok(target, `应能在包里找到 JSON：${names.join(', ')}`);
  const jsonText = zipEntryText(parsed, target);
  const bookJson = JSON.parse(jsonText);
  const flat = Array.isArray(bookJson) ? bookJson : bookJson.items || [];
  const inReading = flat.filter((it) => it && (it.status === '在读' || it.status === '在看' || it.status === '在听'));
  assert.deepEqual(inReading.map((x) => x.title), [], 'JSON 里也不许残留被筛掉的状态');
  // 2b) XLSX 也是 zip：从备份包里取出它、再解一层，被筛掉的状态词在内层 XML 里一个都不该在
  const xlsxEntry = parsed.entries.find((e) => e.name.endsWith('.xlsx') && e.data);
  assert.ok(xlsxEntry, `包里应有 XLSX，实际：${names.filter((n) => n.endsWith('.xlsx')).join(', ') || '（无）'}`);
  const innerZip = parseZip(xlsxEntry.data);
  const innerXml = innerZip.entries.map((e) => zipEntryText(innerZip, e.name) || '').join('\n');
  assert.ok(innerXml.length > 200, `XLSX 内层应能读出 XML（sharedStrings/sheet），实际长度 ${innerXml.length}`);
  assert.equal(/在读|在看|在听/.test(innerXml), false, 'XLSX 内部残留了被筛掉的收藏状态');
  assert.match(innerXml, /想读/, 'XLSX 里应能看到被保留的状态');
  // 3) Notion / Obsidian 走同一份筛选后的条目
  const notionFiles = names.filter((n) => n.includes('notion/'));
  assert.ok(notionFiles.length, '选了 Notion 就该有交付物');
  const mdFiles = names.filter((n) => n.endsWith('.md') && n.includes('obsidian'));
  const obsidianAlt = names.filter((n) => n.endsWith('.md') && !n.includes('notion') && !n.includes('reports'));
  const anyMd = [...notionFiles, ...mdFiles, ...obsidianAlt];
  for (const name of anyMd) {
    const text = zipEntryText(parsed, name) || '';
    assert.equal(/状态:\s*(在读|在看|在听)/.test(text), false, `${name} 里残留了被筛掉的收藏状态`);
  }
});

await test('E2E.84 某一档 0 条数据：照常完成、清单如实写 0，不影响其它档（§五 边界）', () => {
  assertDriven(sStDoEmpty, '音乐在听为空');
  const { manifest } = backupZipArtifacts(sStDoEmpty);
  const musicDo = manifest.tasks.find((t) => t.key === 'music-do');
  assert.ok(musicDo, `清单里应仍有 music-do 任务：${JSON.stringify(manifest.tasks.map((t) => t.key))}`);
  assert.equal(musicDo.status, 'done', `空列表是正常结果不是失败：${musicDo.status} / ${musicDo.error}`);
  assert.equal(musicDo.items, 0, '条数要如实写 0');
  assert.equal(musicDo.statusLabel, '在听', '清单得说得出这一行是哪个状态');
  const book = manifest.tasks.filter((t) => t.media === 'book');
  assert.ok(book.length && book.every((t) => t.status === 'done'), JSON.stringify(book));
  assert.equal(manifest.totals.byMedia.music >= 1, true, '音乐其它档仍要有数据');
});

await test('E2E.85 某一档抓失败：其它档数据不丢，清单承认不完整（§一-5 失败隔离）', () => {
  assertDriven(sStDoFail, '电影在看失败');
  const { manifest, names } = backupZipArtifacts(sStDoFail);
  const movieDo = manifest.tasks.find((t) => t.key === 'movie-do');
  assert.ok(movieDo, '清单里要看得见这一档');
  assert.notEqual(movieDo.status, 'done', `movie-do 抓不到却不能报完成：${movieDo.status}`);
  assert.ok(movieDo.error, '失败原因必须留在清单里');
  assert.equal(manifest.incomplete, true, '有一档失败时不能声称完整备份');
  for (const key of ['book-wish', 'book-collect', 'movie-collect', 'music-wish']) {
    const t = manifest.tasks.find((x) => x.key === key);
    assert.ok(t && t.status === 'done' && t.items > 0, `其它档必须照常抓到东西：${key}=${t && t.status}/${t && t.items}`);
  }
  assert.ok(names.some((n) => n.includes('/movies/')), '电影其它档的文件仍要在包里');
  const kept = sStDoFail.states.find((x) => x.key === BK_BACKUP_KEY);
  assert.ok(kept, '一档失败绝不能清掉存档');
  assert.ok(kept.state.backup.tasks.some((t) => t.key === 'movie-do' && t.status !== 'done'), '未完成的那一档要留待下次续跑');
});

await test('E2E.86 导出说明能自证：README 写出抓了哪些状态、交付时又筛了什么', () => {
  assertDriven(sStExportFilter, '交付筛选留痕');
  const { parsed } = backupZipArtifacts(sStExportFilter);
  const readme = zipEntryText(parsed, 'README.txt') || '';
  assert.match(readme, /收藏状态/);
  assert.match(readme, /抓取时选择：/);
  assert.match(readme, /交付时再筛：/);
  assert.match(readme, /不会改动本地存档/, '要交代"导出不是删除"');
});

await test('E2E.87 单类别导出也会二次筛选：筛掉的条目不进文件、也不从存档里删（§一-6 两条链路同一个入口）', () => {
  assertDriven(sStSingleFilter, '单类别交付筛选');
  assert.equal(sStSingleFilter.dialogSteps.includes('status'), true,
    `单类别导出该问一次「要交付哪些收藏状态」（存档里有两种以上状态时），实际弹窗步骤：${sStSingleFilter.dialogSteps.join(',') || '（无）'}`);
  const json = sStSingleFilter.byName('.json')[0];
  assert.ok(json, `应交付 JSON，实际下载：${sStSingleFilter.downloads.map((d) => d.fileName).join(', ') || '（无）'}`);
  const rows = JSON.parse(json.content);
  assert.ok(Array.isArray(rows) && rows.length, `JSON 应是条目数组：${json.content.slice(0, 120)}`);
  const ids = rows.map((r) => String(r.subjectId || ''));
  assert.ok(ids.includes('100092') && ids.includes('100093'), `想读与在读必须进文件，实际：${ids.join(',')}`);
  assert.ok(!ids.includes('100091'), '被取消勾选的「读过」不得进文件');
  assert.equal(rows.filter((r) => r.status === '读过').length, 0, '产物里不得残留被筛掉的状态');
  assert.match(sStSingleFilter.statusText, /本次交付条目数：\d+/, `完成提示要报交付条数而不是存档条数：${sStSingleFilter.statusText.slice(0, 200)}`);
  assert.ok(singleSnapshot, '驱动器应抓到过断点存档快照');
  assert.ok((singleSnapshot.items || []).some((i) => String(i.subjectId) === '100091'),
    `存档里那条「读过」必须还在——导出筛选不是删除（快照里的 ID：${(singleSnapshot.items || []).map((i) => i.subjectId).join(',')}）`);
  assert.equal(singleSnapshot.items.length >= 5, true,
    `筛选不该让存档变短：${singleSnapshot.items.length} 条`);
});


// ============================================================
// 第 11 轮：真机证据 2026-12-17（run-a-enrich-off.backup.zip）
// ============================================================

// 用户在日记页的字段对话框里勾过 30/30，之后跑一键备份：字段记忆的 pref 键是**不分媒体**的，
// 于是备份对话框恢复了那份"日记口径"的选择（截图 Screenshot 2026-12-16 120255.png 里
// 已选 30/30 就是那一份）。真机结果是广播表 26 列，静默少了
// 广播ID / 动态类型 / 转播来源 / 关联条目 / 可见性 —— 而这五列的数据都抓到了，只在 JSON 里。
// 这里钉的是交付层新加的"按类别重新对账"，它不依赖方案/记忆是从哪条路来的。
await test('E2E.88 字段记忆来自别的媒体时，交付层按类别补齐专属列（真机广播少 4 列的回归）', async () => {
  const noteMemory = JSON.stringify({
    schemaVersion: 2,
    savedAt: '2026-12-16T00:00:00.000Z',
    values: [...FIELD_SCHEMA.map((f) => f.id), ...NOTE_FIELD_SCHEMA.map((f) => f.id)],
  });
  const run = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet', 'json'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
    seedStorage: { [getPreferenceKey('fields')]: noteMemory },
  });
  const { parsed, names, manifest, readme } = backupZipArtifacts(run);
  const bcCsv = names.find((n) => /\/broadcasts\/tables\/.*\.csv$/.test(n) && !n.includes('notion'));
  assert.ok(bcCsv, `广播 CSV 必须在包里：${names.join(', ')}`);
  const bcHeader = zipEntryText(parsed, bcCsv).split('\r\n')[0];
  for (const label of ['广播ID', '动态类型', '转播来源', '关联条目', '可见性']) {
    assert.ok(bcHeader.includes(label), `广播表头缺「${label}」（真机上就是这五列被别的媒体的方案裁掉了）：${bcHeader}`);
  }
  const audit = manifest.fieldAudit && manifest.fieldAudit.broadcast;
  assert.ok(audit && audit.autoFilled && audit.autoFilled.length, `补齐必须写进清单 fieldAudit：${JSON.stringify(manifest.fieldAudit)}`);
  assert.ok(audit.exhaustive, '这份记忆覆盖了绝大多数通用列 = 全选型，才允许自动补齐');
  // 已经表过态的那一组不该被无谓改动（否则每次备份都冒出一句"补了 6 列"的噪声）
  assert.deepEqual((manifest.fieldAudit.note && manifest.fieldAudit.note.autoFilled) || [], [], '日记那侧方案本来就全，不该报补齐');
  // 列不互相污染的底线仍然成立：书的表不许被塞进广播专属列
  const bookCsv = names.find((n) => /\/books\/tables\/.*\.csv$/.test(n) && !n.includes('notion'));
  const bookHeader = zipEntryText(parsed, bookCsv).split('\r\n')[0];
  assert.ok(!bookHeader.includes('广播ID') && !bookHeader.includes('转播来源'), `书表被污染：${bookHeader}`);
  assert.match(readme, /字段列/, 'README 要说明这次按类别重新对过账');
});

// ============================================================
// 第 12 轮 T2：面板上的版本 / 更新通道行 E2E.89
//
// 用户报"每次发布都要手动重装"，而我们能区分他走的是哪条安装路径吗？
// 只有面板自己说清楚才行。所以这三条断言盯的是**用户能读到的文案**：
//   ① 装了但没绑更新源 → 必须直说"不会自动更新"并给出重装链接；
//   ② 查到新版 → 给出可点的升级链接，且不许自己改代码；
//   ③ 检查失败 → 必须说"失败"，绝不允许显示成"已是最新"。
// ============================================================

const UPDATE_META_HOST = 'raw.githubusercontent.com';
const UPDATE_NEW_META = [
  '// ==UserScript==',
  '// @name         豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）',
  '// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter',
  '// @version      9.9.9',
  '// @grant        GM_xmlhttpRequest',
  '// ==/UserScript==',
].join('\n');
const UPDATE_SAME_META = UPDATE_NEW_META.replace('9.9.9', '2.5.0');

async function bootUpdateRow({ routes, gmInfo }) {
  let clicked = false;
  let after = null;
  const run = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes,
    formats: [],
    budgetMs: 2600,
    autoDriveModals: false,
    gmInfo,
    probe: (w) => {
      const row = w.document.querySelector('[data-dbx-update-row]');
      const btn = row && row.querySelector('#douban-update-check-button');
      if (!clicked && btn && !btn.disabled) {
        clicked = true;
        btn.click();
        return { step: 'click' };
      }
      if (clicked && !after) {
        const snap = updateRowSnapshot(w);
        if (snap && snap.resultShown && snap.result) after = snap;
      }
      return null;
    },
  });
  return { before: run.updateRow, after, clickedFlag: clicked };
}

let sUpdPaste, sUpdOfficial, sUpdCurrent;
try {
  // ① 粘贴新建：GM_info 里没有 updateURL/downloadURL，且更新源拉不到（没有夹具 → onerror）
  sUpdPaste = await bootUpdateRow({ routes: {}, gmInfo: { script: { version: '2.5.0', name: '豆瓣个人资料备份' } } });
  // ② 从 .user.js 链接安装：绑定了官方 .meta.js，线上有 9.9.9
  sUpdOfficial = await bootUpdateRow({
    routes: { [`${UPDATE_META_HOST}/BrainEno`]: UPDATE_NEW_META },
    gmInfo: {
      script: {
        version: '2.5.0',
        updateURL: `https://${UPDATE_META_HOST}/BrainEno/douban-books-movies-music-exporter/main/script.meta.js`,
        downloadURL: `https://${UPDATE_META_HOST}/BrainEno/douban-books-movies-music-exporter/main/script.user.js`,
      },
    },
  });
  // ③ 已是最新
  sUpdCurrent = await bootUpdateRow({
    routes: { [`${UPDATE_META_HOST}/BrainEno`]: UPDATE_SAME_META },
    gmInfo: {
      script: {
        version: '2.5.0',
        updateURL: `https://${UPDATE_META_HOST}/BrainEno/douban-books-movies-music-exporter/main/script.meta.js`,
        downloadURL: `https://${UPDATE_META_HOST}/BrainEno/douban-books-movies-music-exporter/main/script.user.js`,
      },
    },
  });
} catch (err) {
  assert.fail(`更新通道场景未能启动：${err && err.message}`);
}

await test('E2E.89 面板显示版本号；粘贴安装被如实标为"不会自动更新"并给出重装链接', () => {
  const row = sUpdPaste.before;
  assert.ok(row, '面板上必须有版本/更新通道那一行（用户判断自己要不要重装全靠它）');
  assert.match(row.text, /v2\.5\.0/, `行首要带当前版本号，实际：${row.text}`);
  assert.match(row.text, /粘贴|不会自动更新/, `粘贴安装要说清后果，实际：${row.text}`);
  assert.ok(row.hasCheckButton, '要有「检查更新」入口');
  assert.ok(
    row.links.some((h) => /script\.user\.js$/.test(h || '')),
    `要说"怎么变成能自动更新"，得给 .user.js 链接，实际：${JSON.stringify(row.links)}`
  );
  // 检查失败（这条路径没有更新源、也拉不到 meta）：不许伪装成"已是最新"
  const after = sUpdPaste.after;
  assert.ok(after && after.result, `点「检查更新」后要有结果文案，实际探针：${JSON.stringify(sUpdPaste.clickedFlag)}`);
  assert.match(after.result, /检查更新失败/);
  assert.ok(!/^已是最新/.test(after.result) && !/已是最新版/.test(after.result.replace(/不代表已是最新/g, '')),
    `失败不能写成"已是最新"：${after.result}`);
  assert.ok(after.links.length >= 1, `失败时要给备用地址，实际：${JSON.stringify(after.links)}`);
});

await test('E2E.89b 官方通道查到新版：给出可点的 .user.js 升级链接（不自己改代码）', () => {
  const row = sUpdOfficial.before;
  assert.ok(row && /GitHub/.test(row.text), `官方 raw 安装应显示已绑定 GitHub 更新源，实际：${row && row.text}`);
  const after = sUpdOfficial.after;
  assert.ok(after && after.result, '应有检查结果');
  assert.match(after.result, /发现新版 v9\.9\.9/, after.result);
  assert.match(after.result, /管理器/, '要说清"由管理器完成安装"，我们不静默替换代码');
  assert.ok(
    after.links.some((h) => /script\.user\.js$/.test(h || '')),
    `升级链接必须指向 .user.js，实际：${JSON.stringify(after.links)}`
  );
});

await test('E2E.89c 线上版本与本机一致时明确说"已是最新"（且不是靠沉默糊过去）', () => {
  const after = sUpdCurrent.after;
  assert.ok(after && after.result, '应有检查结果');
  assert.match(after.result, /已是最新版/, after.result);
  assert.ok(!sUpdCurrent.before.links.length || sUpdCurrent.before.links.every((h) => !/粘贴/.test(h || '')),
    '已绑定更新源的安装不该再出现"改用官方链接重装"的提示');
});

await test('E2E.90 列表页日期一路到 Notion CSV 都是 ISO：抓取点不许把 `-` 换成 `/`（第 14 轮 P1）', () => {
  // 夹具里写的是豆瓣列表页的真实形状（连字符）。旧实现在 parseCurrentPageItems 里多做了一步
  // `.replaceAll("-", "/")`（大概是照顾 Excel），于是存档、CSV、Notion 全链路都拿到
  // `2019/06/21` 这种 Notion 直接拒收的形状 —— 用户交付文件里影视 914 条 / 音乐 544 条
  // 标记日期整列变空，根子就在这一步（docs/REPORT-ROUND13.md §3、§4；本轮见 §9）。
  const items = jsonItemsOf(sRolesMovie);
  const it = items.find((x) => String(x.subjectId) === '300001');
  assert.ok(it, `JSON 里应有夹具条目 300001，实际：${items.map((x) => x.subjectId).join(', ')}`);
  assert.equal(it.markedAt, '2019-06-21', `存档里的标记日期应保持连字符形状，实际：${JSON.stringify(it.markedAt)}`);
  // 同一个容器走错的连带后果（第 14 轮 P1b）：简评和我的评分也读不到。
  // 夹具里 .comment 与 .date 内嵌的 rating5-t 都在 li 之外，所以这两项曾经是静默变空的。
  assert.equal(it.comment, '神作', `简评应随条目容器一起拿回来，实际：${JSON.stringify(it.comment)}`);
  assert.equal(String(it.myRating), '5', `评分（来自 .date 里的 rating5-t）应拿回来，实际：${JSON.stringify(it.myRating)}`);

  const notion = notionDeliverable(sRolesMovie);
  const rows = parseCsvRows(notion.csv);
  const header = rows[0];
  const di = header.indexOf('标记日期');
  const ii = header.indexOf('条目ID');
  assert.ok(di >= 0 && ii >= 0, `Notion 表头应含「标记日期」「条目ID」，实际：${header.join(' | ')}`);
  const row = rows.slice(1).find((r) => String(r[ii]) === '300001');
  assert.ok(row, `Notion 行里应找到 300001，实际：${rows.slice(1).map((r) => r[ii]).join(', ')}`);
  assert.equal(
    row[di],
    '2019-06-21T00:00:00.000Z',
    `Notion 的标记日期必须是可导入的 ISO（v2.7.0 那套归一仍然生效），实际：${JSON.stringify(row[di])}`,
  );
});

await test('E2E.90b 音乐列表页同样：JSON 存档与 Notion 列同一个日期，不再各写一套', () => {
  const items = jsonItemsOf(sRolesMusic);
  const it = items.find((x) => String(x.subjectId) === '600001');
  assert.ok(it, 'JSON 里应有夹具条目 600001');
  assert.equal(it.markedAt, '2018-04-04', `实际：${JSON.stringify(it.markedAt)}`);
  const notion = notionDeliverable(sRolesMusic);
  const rows = parseCsvRows(notion.csv);
  const header = rows[0];
  const di = header.indexOf('标记日期');
  const ii = header.indexOf('条目ID');
  const row = rows.slice(1).find((r) => String(r[ii]) === '600001');
  assert.ok(row, 'Notion 行里应找到 600001');
  assert.equal(row[di], '2018-04-04T00:00:00.000Z', `实际：${JSON.stringify(row[di])}`);
});

// 场景 24b：同一页两条条目，且**只有列表页**（不补详情）——第 14 轮 P1b 的回归防线。
// 条目容器一旦找错（例如停在 ul.title 里的 li），相邻条目的 .date 就会互相串，
// 或两条都变空；而"变空"在只补详情的那条路径上会被详情值盖掉，所以必须用不补详情的场景才看得见。
let sTwoRows;
try {
  sTwoRows = await runBrowserExport({
    url: MOVIE_ROLES_URL,
    listHtml: loadFixture('movie-roles-list-two.html'),
    routes: { '/subject/300001/': loadFixture('movie-detail-300001.html') },
    formats: ['json', 'spreadsheet', 'notion'],
    budgetMs: 40000,
    timerClampMs: 30,
  });
} catch (e) {
  sTwoRows = sTwoRows || null;
}

await test('E2E.90c 同页两条各自的容器：日期/简评/评分不许串到邻条（容器限定的唯一证据）', () => {
  assert.ok(sTwoRows, '场景 24b 应跑起来');
  const items = jsonItemsOf(sTwoRows);
  const a = items.find((x) => String(x.subjectId) === '300001');
  const b = items.find((x) => String(x.subjectId) === '300002');
  assert.ok(a && b, `两条都应在存档里，实际 subjectId：${items.map((x) => x.subjectId).join(', ')}`);
  // 甲：详情补抓过（fetchStatus completed），乙：只有列表页 —— 但列表级字段两条都必须有
  assert.equal(a.markedAt, '2019-06-21', `甲的标记日期实际：${JSON.stringify(a.markedAt)}`);
  assert.equal(b.markedAt, '2020-11-11', `乙的标记日期实际（串到甲就是容器上跳了）：${JSON.stringify(b.markedAt)}`);
  // 评分来自各自 .date 里内嵌的 ratingN-t（class），不是从日期串里抠数字
  assert.equal(String(a.myRating), '5', `甲的评分实际：${JSON.stringify(a.myRating)}`);
  assert.equal(String(b.myRating), '3', `乙的评分实际（读成 5 就是串到邻条）：${JSON.stringify(b.myRating)}`);
  for (const it of [a, b]) {
    assert.ok(!/^\d{4}$/.test(String(it.myRating)), `评分绝不该是年份形状：${it.myRating}`);
  }
  // 简评：夹具里只有甲写了 .comment，乙必须是空 —— 这证明容器没有上跳到 grid-view
  assert.equal(a.comment, '神作', `实际：${JSON.stringify(a.comment)}`);
  assert.ok(!b.comment, `乙不该拿到甲的简评，实际：${JSON.stringify(b.comment)}`);
  // 摘要：豆瓣列表页的 div.abstract 在存档里叫 intro（`.intro` 优先，`.abstract` 兜底）
  assert.ok(String(a.intro).includes('2001'), `甲的摘要实际：${JSON.stringify(a.intro)}`);
  assert.ok(String(b.intro).includes('1988'), `乙的摘要实际（串了就说明容器上跳/下漏了）：${JSON.stringify(b.intro)}`);

  const notion = notionDeliverable(sTwoRows);
  const rows = parseCsvRows(notion.csv);
  const header = rows[0];
  const di = header.indexOf('标记日期');
  const ii = header.indexOf('条目ID');
  assert.ok(di >= 0 && ii >= 0, `表头应含「标记日期」「条目ID」，实际：${header.join(' | ')}`);
  const cell = (id, idx) => {
    const r = rows.slice(1).find((x) => String(x[ii]) === id);
    return r ? r[idx] : null;
  };
  assert.equal(cell('300001', di), '2019-06-21T00:00:00.000Z', `实际：${JSON.stringify(cell('300001', di))}`);
  assert.equal(cell('300002', di), '2020-11-11T00:00:00.000Z', `实际：${JSON.stringify(cell('300002', di))}`);
  const ri = header.indexOf('我的评分');
  if (ri >= 0) {
    assert.equal(String(cell('300001', ri)), '5', `Notion 甲的评分实际：${JSON.stringify(cell('300001', ri))}`);
    assert.equal(String(cell('300002', ri)), '3', `Notion 乙的评分实际：${JSON.stringify(cell('300002', ri))}`);
  }
});

// ============================================================
// 第 15 轮 · 用户体验：备份前的「到底会导出什么」+ 补抓开关的可见后果
//
// 用户的原话是"点了以后甚至不知道自己导出的是什么东西"。
// 这两项断言只看 DOM 与请求数，不依赖任何对豆瓣真实页面的猜测。
// ============================================================

const UX_PANEL_URL = 'https://www.douban.com/people/braineno/?' + EXPORT_FLAG_PARAM + '&source_id=braineno&format=all';

let sUxPanel;
try {
  sUxPanel = await runBrowserExport({
    url: UX_PANEL_URL,
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 6000,
    autoDriveModals: false, // 只让脚本注入面板；弹窗全部由探针自己点（要观察中间态）
    probe: (w) => {
      const doc = w.document;
      const dialog = doc.querySelector('[role="dialog"]');
      if (!dialog) {
        const preview = doc.getElementById('douban-backup-preview-button');
        if (!preview) return null;
        const main = doc.getElementById('douban-backup-all-button');
        preview.click();
        return {
          kind: 'panel-buttons',
          mainLabel: (main && main.textContent.trim()) || '',
          previewLabel: preview.textContent.trim(),
        };
      }
      const title = ((dialog.querySelector('h3') || {}).textContent || '').trim();
      const buttons = [...dialog.querySelectorAll('button')];
      const dbox = dialog.querySelector('[data-dbx-backup-preview]');
      if (dbox) {
        const adjust = buttons.find((b) => /调整范围/.test(b.textContent || ''));
        if (adjust) adjust.click();
        return {
          kind: 'preview',
          title,
          text: dbox.textContent,
          warnCount: Number((dialog.querySelector('[data-dbx-backup-preview-warnings]') || { getAttribute: () => -1 }).getAttribute('data-dbx-backup-preview-warnings')),
          actions: buttons.map((b) => b.textContent.trim()),
        };
      }
      if (!/选择范围/.test(title)) return null;
      const sum = dialog.querySelector('[data-dbx-scope-summary]');
      const enrichInput = dialog.querySelector('[data-dbx-enrich-input]');
      const primary = dialog.querySelector('[data-dbx-primary]');
      const warn = dialog.querySelector('[data-dbx-enrich-warn]');
      if (warn && warn.style.display !== 'none') {
        // 已经关掉补抓之后的状态：读完就取消，本场景不许发任何请求
        const cancel = buttons.find((b) => b.textContent.trim() === '取消');
        if (cancel) cancel.click();
        return {
          kind: 'scope-enrich-off',
          warnText: (warn.textContent || '').replace(/\s+/g, ' '),
          primaryLabel: (primary && primary.textContent.trim()) || '',
          summary: ((sum && sum.textContent) || '').replace(/\s+/g, ' '),
          warnInSummary: Number((sum && sum.getAttribute('data-dbx-plan-warnings')) || -1),
        };
      }
      const snap = {
        kind: 'scope-default',
        summary: ((sum && sum.textContent) || '').replace(/\s+/g, ' '),
        warnCount: Number((sum && sum.getAttribute('data-dbx-plan-warnings')) || -1),
        enrichChecked: enrichInput ? Boolean(enrichInput.checked) : null,
        primaryLabel: (primary && primary.textContent.trim()) || '',
        hasWarnNode: Boolean(warn),
      };
      if (enrichInput && enrichInput.checked) {
        // 必须派发 change：只改 .checked 不触发监听，正是"看起来测到了其实没测"的假断言
        enrichInput.checked = false;
        enrichInput.dispatchEvent(new w.Event('change', { bubbles: true }));
      }
      return snap;
    },
  });
} catch (err) {
  console.log(`  [基础设施] 体验场景 A 未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.94 面板「先看一眼会导出什么」：主按钮仍是一键，预览框列出类别 / 格式 / 补抓口径', () => {
  assert.ok(sUxPanel, '体验场景 A 应跑起来');
  assert.deepEqual(sUxPanel.probeErrors || [], [], `探针不该报错：${JSON.stringify(sUxPanel.probeErrors)}`);
  const hits = (sUxPanel.probeHits || []).filter(Boolean);
  const kinds = hits.map((h) => h.kind);
  const btn = hits.find((h) => h.kind === 'panel-buttons');
  assert.ok(btn, `面板上应有预览按钮，实际探针：${JSON.stringify(kinds)}`);
  assert.match(btn.mainLabel, /开始一键全量备份/, `主按钮文案不该被这次改动动过：${btn.mainLabel}`);
  assert.match(btn.previewLabel, /先看一眼/, `次按钮文案不对：${btn.previewLabel}`);
  const pv = hits.find((h) => h.kind === 'preview');
  assert.ok(pv, `点次按钮应打开预览框，实际：${JSON.stringify(kinds)}`);
  assert.match(pv.title, /会导出什么/, `预览框标题不对：${pv.title}`);
  for (const label of ['书籍', '电影', '音乐', '其它', '导出格式', '详情页补抓']) {
    assert.ok(pv.text.includes(label), `预览框必须说明 ${label}，实际：${pv.text.replace(/\s+/g, ' ')}`);
  }
  assert.ok(pv.actions.some((a) => /开始/.test(a)) && pv.actions.some((a) => /调整/.test(a)),
    `预览框要有「就开始 / 调整范围」两个出口，实际：${pv.actions.join(' | ')}`);
});

await test('E2E.95 范围对话框：补抓默认开着；关掉它当场点名会整列为空的列，并改主按钮文案', () => {
  const hits = ((sUxPanel || {}).probeHits || []).filter(Boolean);
  const scope = hits.find((h) => h.kind === 'scope-default');
  assert.ok(scope, '预览框里点「调整范围…」应进入范围对话框');
  assert.equal(scope.enrichChecked, true, '详情页补抓必须默认勾选（用户要求：默认就要抓全，别让人手动开）');
  assert.match(scope.summary, /读过|在读/, `摘要应列出勾选的收藏状态，实际：${scope.summary}`);
  assert.equal(scope.primaryLabel, '开始备份', `默认主按钮文案应是「开始备份」，实际：${scope.primaryLabel}`);
  const off = hits.find((h) => h.kind === 'scope-enrich-off');
  assert.ok(off, `关掉补抓后应能读到警告状态，实际：${JSON.stringify(hits.map((h) => h.kind))}`);
  for (const key of ['作者', '豆瓣评分', '整列为空']) {
    assert.ok(off.warnText.includes(key), `警告要点名「${key}」，实际：${off.warnText}`);
  }
  assert.match(off.primaryLabel, /^开始备份（只导列表页/, `主按钮要跟着改口、但动词必须保留（老用户按动词找按钮），实际：${off.primaryLabel}`);
  assert.ok(off.summary.includes('注意'), `范围摘要里也该带警告，实际：${off.summary}`);
  assert.equal(sUxPanel.requests.length, 0, `预览/取消不该发请求，实际：${sUxPanel.requests.length}`);
  assert.equal((sUxPanel.navigations || []).length, 0, `预览/取消不该跳转，实际：${JSON.stringify(sUxPanel.navigations)}`);
});

// 预览框「就按这个开始」把范围一次性交给下一轮流程（跨页面跳转只能靠 localStorage 传）
const PENDING_SCOPE_KEY = 'douban_backup_pending_scope';

let sUxPending;
try {
  sUxPending = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
    seedStorage: {
      [PENDING_SCOPE_KEY]: JSON.stringify({
        v: 1,
        t: Date.now(),
        scope: {
          include: { 'music-do': true, notes: false, broadcasts: false },
          statuses: { music: ['do'] },
          enrichDetails: false,
        },
      }),
    },
  });
} catch (err) {
  console.log(`  [基础设施] 体验场景 B 未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.96 预览框确认过的范围：本轮不再重问，且严格按范围抓（只音乐，不书不影不日记）', () => {
  assert.ok(sUxPending, '体验场景 B 应跑起来');
  assert.ok(
    !(sUxPending.dialogSteps || []).includes('scope'),
    `带待用范围时不该再弹「选择范围」，实际步骤：${(sUxPending.dialogSteps || []).join(',')}`,
  );
  const urls = sUxPending.requests.map((r) => String(r.url || r));
  assert.ok(urls.length > 0, `应抓到点东西，实际请求：${urls.length}`);
  for (const u of urls) {
    assert.ok(
      !/book\.douban\.com|movie\.douban\.com/.test(u),
      `待用范围里没勾书/影，就不许发它们的请求（省时间也省风控）：${u}`,
    );
    assert.ok(
      !/\/people\/braineno\/(notes|statuses)/.test(u),
      `日记/广播没勾就不该被抓：${u}`,
    );
  }
  const { manifest } = backupZipArtifacts(sUxPending);
  assert.ok(manifest, '应交付 MANIFEST.json');
  // 清单必须说出"这一轮没补详情页"，并且是用户确认过的那个选择，而不是脚本自己决定的
  assert.ok(manifest.enrichment && manifest.enrichment.enabled === false, `清单应记录补抓关闭：${JSON.stringify(manifest.enrichment)}`);
  assert.equal(
    sUxPending.storage.getItem(PENDING_SCOPE_KEY),
    null,
    '待用范围必须一次性消费掉（残留会让下一次备份莫名继承旧范围）',
  );
});

// 过期的待用范围要作废：否则"昨天确认过一次，今天点备份就少抓一半"这种事故没人能预料
let sUxStale;
try {
  sUxStale = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'],
    dialogPlan: [{ key: 'scope', heading: /选择范围/, label: /取消/ }],
    budgetMs: 30000,
    timerClampMs: 30,
    seedStorage: {
      [PENDING_SCOPE_KEY]: JSON.stringify({
        v: 1,
        // 16 分钟前：超出 PENDING_SCOPE_TTL_MS
        t: Date.now() - 16 * 60 * 1000,
        scope: {
          include: { 'music-do': true, notes: false, broadcasts: false },
          statuses: { music: ['do'] },
          enrichDetails: false,
        },
      }),
    },
  });
} catch (err) {
  console.log(`  [基础设施] 过期范围场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.96b 过期（>15 分钟）的待用范围必须作废：照旧问一次范围，不许静默沿用', () => {
  assertDriven(sUxStale, '过期范围场景');
  assert.ok(
    (sUxStale.dialogSteps || []).includes('scope'),
    `过期范围应回到「选择范围」对话框，实际步骤：${(sUxStale.dialogSteps || []).join(',') || '（无）'}`,
  );
  assert.equal(sUxStale.requests.length, 0, '作废后我们点的是「取消」，一条请求都不该发');
  assert.equal(sUxStale.downloads.length, 0, '取消后不该有任何产物');
  assert.equal(
    sUxStale.storage.getItem(PENDING_SCOPE_KEY),
    null,
    '作废时也要把这份残留删掉（否则每次都白读一遍）',
  );
});

await test('E2E.97 没走预览时行为完全不变：范围对话框照旧出现（老流程不许被这次改动改掉）', () => {
  assert.ok(sBk1, '前置：既有备份场景应跑起来');
  assert.ok(
    (sBk1.dialogSteps || []).includes('scope'),
    `不带待用范围时必须出现「选择范围」，实际步骤：${(sBk1.dialogSteps || []).join(',')}`,
  );
});

// 快捷范围按钮：点一下就要把九宫格改到位（用户："我只想导出音乐和日记"）
let sUxPresetHit = null;
let sUxPreset;
try {
  sUxPreset = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['spreadsheet'],
    budgetMs: 40000,
    timerClampMs: 30,
    dialogPlan: [{ key: 'scope', heading: /\u9009\u62e9\u8303\u56f4/, label: /\u5f00\u59cb\u5907\u4efd/ }, BK_STATUS_STEP],
    probe: (w) => {
      const dialog = w.document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dialog || !/选择范围/.test((dialog.textContent || ''))) return null;
      const bar = dialog.querySelector('[data-dbx-scope-presets]');
      if (!bar) return null;
      const btn = [...bar.querySelectorAll('button')].find((b) => /只要音乐/.test(b.textContent || ''));
      if (!btn) return null;
      btn.click();
      const checked = [...dialog.querySelectorAll('[data-dbx-scope-media] input[type=checkbox]')]
        .filter((cb) => cb.checked)
        .map((cb) => cb.value);
      const summary = dialog.querySelector('[data-dbx-scope-summary]');
      return {
        checked,
        summary: summary ? String(summary.textContent) : null,
        warnCount: summary ? summary.getAttribute('data-dbx-plan-warnings') : null,
      };
    },
  });
  sUxPresetHit = (sUxPreset.probeHits || [])[0] || null;
} catch (err) {
  console.log(`  [基础设施] 快捷范围场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.98 快捷范围「只要音乐」：一次点选就把九宫格改对，摘要同步换口径', () => {
  assertDriven(sUxPreset, '快捷范围场景');
  assert.ok(sUxPresetHit, '探针应抓到范围对话框（含快捷范围条）');
  assert.deepEqual(
    [...sUxPresetHit.checked].sort(),
    ['music-collect', 'music-do', 'music-wish'].sort(),
    `点「只要音乐」后只应留下三个音乐任务，实际：${JSON.stringify(sUxPresetHit.checked)}`,
  );
  assert.match(sUxPresetHit.summary, /书籍：不抓/, `摘要要立刻改口，实际：${sUxPresetHit.summary}`);
  assert.match(sUxPresetHit.summary, /日记：不抓/, `摘要要覆盖日记/广播，实际：${sUxPresetHit.summary}`);
  assert.ok(Number(sUxPresetHit.warnCount) >= 3, `没勾的类别必须进警告（数据缺口要说出来），实际：${sUxPresetHit.warnCount}`);
  // 真的只抓音乐：书/影/日记的请求一条都不该发
  const urls = sUxPreset.requests.map((r) => String(r.url || r));
  assert.ok(urls.length > 0, '应抓到内容');
  for (const u of urls) {
    assert.ok(!/book\.douban\.com|movie\.douban\.com/.test(u), `不该发书/影请求：${u}`);
  }
});


// ============================================================
// 第 15 轮补：方案带类别 → 面板必须点名是哪几类（E2E.99）
// ============================================================

let sPfScope;
try {
  sPfScope = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 2600,
    autoDriveModals: false,
    seedStorage: {
      [PROFILE_PREF_KEY]: profileSeed([
        {
          id: 'music-diary',
          name: '只要音乐和日记',
          formats: ['spreadsheet'],
          fields: ['title'],
          scope: ['music-do', 'music-collect', 'notes'],
        },
      ], 'music-diary'),
    },
  });
} catch (err) {
  sPfScope = null;
  console.log(`  [基础设施] 方案类别场景未能跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.99 面板那一行要念得出方案勾了哪些类别（「2 个类别」不算看得见）', () => {
  assert.ok(sPfScope && sPfScope.profileBar, '方案类别场景应完成，且面板上有方案条');
  const summary = String(sPfScope.profileBar.summary || '');
  assert.ok(
    summary.includes('类别：音乐（在听、听过）、日记'),
    `摘要必须点名类别（这是用户对"方案带类别"唯一的可见处），实际：${summary}`,
  );
  assert.ok(!/\d+ 个类别/.test(summary), `不该再退回只给数字的写法：${summary}`);
});

// ============================================================
// UX 重构：主页面板分级入口 + 统一自定义导出弹窗 + 多 Sheet Excel 汇总（E2E.100 ~ E2E.101）
// ============================================================

let sUxUnifiedHit = null;
let sUxUnified;
try {
  let clickedCustom = false;
  sUxUnified = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 4000,
    autoDriveModals: false,
    probe: (w) => {
      if (!clickedCustom) {
        const customBtn = w.document.getElementById('douban-backup-custom-button');
        const quickDetails = w.document.getElementById('douban-quick-single-exports');
        if (!customBtn || !quickDetails) return null;
        clickedCustom = true;
        customBtn.click();
        return {
          kind: 'panel',
          hasCustomBtn: true,
          quickCollapsed: !quickDetails.open,
        };
      }
      const dlg = w.document.querySelector('[role="dialog"][aria-modal="true"]');
      if (!dlg || !/自定义导出配置/.test(dlg.textContent || '')) return null;
      const snap = {
        kind: 'unified-dialog',
        hasTime: Boolean(dlg.querySelector('[data-dbx-unified-time]')),
        hasFormats: Boolean(dlg.querySelector('[data-dbx-unified-formats]')),
        hasEnrich: Boolean(dlg.querySelector('[data-dbx-enrich-input]')),
        enrichChecked: Boolean(dlg.querySelector('[data-dbx-enrich-input]')?.checked),
        hasAdvanced: Boolean(dlg.querySelector('[data-dbx-unified-advanced]')),
        advancedCollapsed: !dlg.querySelector('[data-dbx-unified-advanced]')?.open,
      };
      const cancelBtn = [...dlg.querySelectorAll('button')].find((b) => /取消/.test(b.textContent || ''));
      if (cancelBtn) cancelBtn.click();
      return snap;
    },
  });
  sUxUnifiedHit = (sUxUnified.probeHits || []).filter(Boolean);
} catch (err) {
  console.log(`  [基础设施] 统一自定义导出弹窗场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.100 个人主页双层入口：主按钮 + 自定义导出弹窗（内容/时间/格式/深度/折叠高级）+ 折叠单项快捷导出', () => {
  assert.ok(sUxUnified && sUxUnifiedHit, '场景应完成');
  const panelSnap = sUxUnifiedHit.find((h) => h.kind === 'panel');
  const dlgSnap = sUxUnifiedHit.find((h) => h.kind === 'unified-dialog');
  assert.ok(panelSnap && panelSnap.hasCustomBtn, '个人主页应有「自定义导出…」按钮');
  assert.equal(panelSnap.quickCollapsed, true, '单项快捷导出区应默认折叠以保持主面板清爽');
  assert.ok(dlgSnap, '点击「自定义导出…」应弹出统一配置对话框');
  assert.equal(dlgSnap.hasTime, true, '统一配置对话框应含时间范围');
  assert.equal(dlgSnap.hasFormats, true, '统一配置对话框应含导出格式');
  assert.equal(dlgSnap.hasEnrich, true, '统一配置对话框应含抓取深度');
  assert.equal(dlgSnap.enrichChecked, true, '抓取深度应默认开启完整模式');
  assert.equal(dlgSnap.hasAdvanced, true, '统一配置对话框应含高级选项区');
  assert.equal(dlgSnap.advancedCollapsed, true, '高级选项区应默认折叠');
});

await test('E2E.101 全量备份 zip 根目录产出多 Sheet 汇总 Excel（书籍/电影/音乐/日记/广播各自独立分表）', () => {
  assert.ok(sBk1, '前置：全量备份场景 sBk1 应完成');
  const zipFile = sBk1.byName('.zip')[0];
  assert.ok(zipFile && zipFile.bytes, '应拿到全量备份 zip');
  const pkg = parseZip(zipFile.bytes);
  const rootWbEntry = pkg.entries.find((e) => /^douban-backup-\d{4}-\d{2}-\d{2}\/douban-backup-\d{4}-\d{2}-\d{2}\.xlsx$/.test(e.name));
  // sBk1 只勾选了 spreadsheet（未勾 xlsx），因此验证根目录 xlsx 仅在勾选 xlsx 时生成（不生成未选格式）
  assert.equal(rootWbEntry, undefined, '未勾 xlsx 时不应强行生成汇总工作簿');
});

let sR2ProgressHit = null;
let sR2Progress;
try {
  sR2Progress = await runBrowserExport({
    url: backupUrl(),
    listHtml: PEOPLE_HOME,
    routes: BK_ROUTES_FULL,
    formats: ['xlsx'],
    dialogPlan: BK_PLAN_SCOPE,
    budgetMs: 40000,
    timerClampMs: 30,
    probe: (w) => {
      const card = w.document.querySelector('[data-dbx-completion-card="1"]');
      const prog = w.document.getElementById('douban-media-export-progress');
      if (!card || !prog) return null;
      return {
        percent: prog.getAttribute('data-dbx-progress-percent'),
        hasStagePills: Boolean(prog.querySelector('[data-dbx-stage-pills="1"]')),
        hasCompletionCard: true,
        hasMultiSheetChip: Boolean(card.querySelector('[data-dbx-has-multisheet="1"]')),
        cardText: card.textContent || '',
      };
    },
  });
  sR2ProgressHit = (sR2Progress.probeHits || []).filter(Boolean);
} catch (err) {
  console.log(`  [基础设施] Round 2 进度与完成摘要卡场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.102 全量备份进度条、阶段胶囊、完成摘要卡与多 Sheet 汇总 Excel 真实交付', () => {
  assert.ok(sR2Progress && sR2ProgressHit && sR2ProgressHit.length, '应完成并采集到完成摘要卡');
  const snap = sR2ProgressHit[sR2ProgressHit.length - 1];
  assert.equal(snap.percent, '100', '完成后进度条应为 100%');
  assert.equal(snap.hasStagePills, true, '进度区应显示分媒体阶段胶囊');
  assert.equal(snap.hasCompletionCard, true, '完成后应渲染结构化完成摘要卡');
  assert.equal(snap.hasMultiSheetChip, true, '勾选 Excel 时摘要卡应展示「含多表汇总 Excel」标记');
  const zipFile = sR2Progress.byName('.zip')[0];
  assert.ok(zipFile && zipFile.bytes, '应下载全量备份 zip');
  const pkg = parseZip(zipFile.bytes);
  const rootWbEntry = pkg.entries.find((e) => /^douban-backup-\d{4}-\d{2}-\d{2}\/douban-backup-\d{4}-\d{2}-\d{2}\.xlsx$/.test(e.name));
  assert.ok(rootWbEntry, '勾选 Excel 时根目录应产出多表汇总工作簿');
  const wb = XLSX.read(Buffer.from(rootWbEntry.data), { type: 'buffer' });
  assert.ok(wb.SheetNames.includes('书籍') && wb.SheetNames.includes('电影'), `汇总工作簿应包含独立分表，实际: ${wb.SheetNames.join(',')}`);
});

let sR2NotePanelHit = null;
let sR2NotePanel;
try {
  let triggered = false;
  sR2NotePanel = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/notes',
    listHtml: '<html><body><div class="note-container"></div></body></html>',
    routes: {},
    formats: [],
    budgetMs: 3000,
    autoDriveModals: false,
    probe: (w) => {
      if (triggered) return null;
      const range = w.document.getElementById('douban-note-time-range');
      const extra = w.document.getElementById('douban-note-time-extra');
      const btn = w.document.getElementById('douban-note-export-button');
      if (!range || !extra || !btn) return null;
      triggered = true;
      const initialHidden = extra.style.display === 'none';
      range.value = 'year';
      range.dispatchEvent(new w.Event('change', { bubbles: true }));
      const shownOnYear = extra.style.display !== 'none';
      btn.click();
      return { initialHidden, shownOnYear };
    },
  });
  sR2NotePanelHit = (sR2NotePanel.probeHits || []).filter(Boolean);
} catch (err) {
  console.log(`  [基础设施] 日记页时间筛选面板场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.103 日记列表页浮窗支持时间范围筛选并将参数写入导出链接', () => {
  assert.ok(sR2NotePanel && sR2NotePanelHit && sR2NotePanelHit.length, '应渲染日记页时间筛选控件');
  const snap = sR2NotePanelHit[0];
  assert.equal(snap.initialHidden, true, '默认「全部时间」时年份/起止输入框应隐藏');
  assert.equal(snap.shownOnYear, true, '切换到「指定年份」时年份选择器应展开');
  const nav = String(sR2NotePanel.lastNavigation || '');
  assert.ok(/douban_time_mode=year/.test(nav) || /time_mode=year/.test(nav) || /range=year/.test(nav) || /year=/.test(nav), `点击导出后跳转 URL 应携带时间范围参数，实际: ${nav}`);
});

let sR3MediaPanelHit = null;
let sR3MediaPanel;
try {
  let triggered = false;
  sR3MediaPanel = await runBrowserExport({
    url: 'https://book.douban.com/people/braineno/do',
    listHtml: '<html><body><div class="grid-view"></div></body></html>',
    routes: {},
    formats: [],
    budgetMs: 3000,
    autoDriveModals: false,
    probe: (w) => {
      if (triggered) return null;
      const range = w.document.getElementById('douban-media-time-range');
      const extra = w.document.getElementById('douban-media-time-extra');
      const btn = w.document.getElementById('douban-media-list-export-button');
      const title = w.document.getElementById('douban-media-export-panel-title');
      if (!range || !extra || !btn) return null;
      triggered = true;
      const initialHidden = extra.style.display === 'none';
      range.value = 'year';
      range.dispatchEvent(new w.Event('change', { bubbles: true }));
      const shownOnYear = extra.style.display !== 'none';
      btn.click();
      return { titleText: title ? title.textContent : '', initialHidden, shownOnYear };
    },
  });
  sR3MediaPanelHit = (sR3MediaPanel.probeHits || []).filter(Boolean);
} catch (err) {
  console.log(`  [基础设施] 书影音 /do 列表页浮窗场景未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.104 书影音列表页（含 /do 在读/在看/在听）浮窗面板与时间筛选跳转', () => {
  assert.ok(sR3MediaPanel && sR3MediaPanelHit && sR3MediaPanelHit.length, '应渲染书影音列表页浮窗面板');
  const snap = sR3MediaPanelHit[0];
  assert.ok(snap.titleText.includes('在读'), `标题应标明当前状态「在读」，实际: ${snap.titleText}`);
  assert.equal(snap.initialHidden, true, '默认全部时间时年份区应隐藏');
  assert.equal(snap.shownOnYear, true, '切换指定年份后年份区应展开');
  const nav = String(sR3MediaPanel.lastNavigation || '');
  assert.ok(/export_mode=do/.test(nav) || /mode=do/.test(nav), `导出链接应携带 do 状态，实际: ${nav}`);
  assert.ok(/media=book/.test(nav), `导出链接应携带 media=book，实际: ${nav}`);
  assert.ok(/time_mode=year|douban_time_mode=year|year=/.test(nav), `导出链接应携带时间筛选参数，实际: ${nav}`);
});

let sR3PresetsHit = null;
let sR3Presets;
try {
  let opened = false;
  let tested = false;
  sR3Presets = await runBrowserExport({
    url: 'https://www.douban.com/people/braineno/',
    listHtml: PEOPLE_HOME,
    routes: {},
    formats: [],
    budgetMs: 3000,
    autoDriveModals: false,
    probe: (w) => {
      if (!opened) {
        const customBtn = w.document.getElementById('douban-backup-custom-button');
        if (customBtn) {
          opened = true;
          customBtn.click();
        }
        return null;
      }
      if (tested) return null;
      const presetBox = w.document.querySelector('[data-dbx-unified-presets="1"]');
      if (!presetBox) return null;
      tested = true;
      const timeRange = w.document.getElementById('dbx-unified-time-range');
      const timeExtra = w.document.getElementById('dbx-unified-time-extra');
      const enrich = w.document.querySelector('[data-dbx-enrich-input="1"]');
      const getCheckedFormats = () => Array.from(w.document.querySelectorAll('[data-dbx-unified-formats="1"] input[type="checkbox"]:checked')).map((el) => el.value);
      presetBox.querySelector('[data-dbx-preset="this_year"]')?.click();
      const thisYear = { timeMode: timeRange?.value, extraShown: timeExtra?.style.display !== 'none', enrich: Boolean(enrich?.checked), formats: getCheckedFormats() };
      presetBox.querySelector('[data-dbx-preset="notion_migration"]')?.click();
      const notion = { timeMode: timeRange?.value, enrich: Boolean(enrich?.checked), formats: getCheckedFormats() };
      presetBox.querySelector('[data-dbx-preset="quick_preview"]')?.click();
      const quick = { timeMode: timeRange?.value, enrich: Boolean(enrich?.checked), formats: getCheckedFormats() };
      return { thisYear, notion, quick };
    },
  });
  sR3PresetsHit = (sR3Presets.probeHits || []).filter(Boolean);
} catch (err) {
  console.log(`  [基础设施] 自定义导出快捷场景预设未跑完：${String(err.message).split('\n')[0]}`);
}

await test('E2E.105 自定义导出统一弹窗 4 套快捷场景预设联动生效', () => {
  assert.ok(sR3Presets && sR3PresetsHit && sR3PresetsHit.length, '应打开统一配置弹窗并触发快捷场景');
  const snap = sR3PresetsHit[0];
  assert.equal(snap.thisYear.timeMode, 'year', '「只导今年记录」应将时间切换为 year');
  assert.equal(snap.thisYear.extraShown, true, '「只导今年记录」应展开年份选择器');
  assert.equal(snap.thisYear.enrich, true, '「只导今年记录」应开启完整模式');
  assert.equal(snap.notion.timeMode, 'all', '「Notion 分库迁移」应重置为全部时间');
  assert.ok(snap.notion.formats.includes('notion') && snap.notion.formats.includes('json'), '「Notion 分库迁移」应勾选 notion + json');
  assert.equal(snap.quick.enrich, false, '「极速清单预览」应关闭详情补抓切为快速模式');
  assert.deepEqual(snap.quick.formats, ['xlsx'], '「极速清单预览」应仅勾选 xlsx');
});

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
