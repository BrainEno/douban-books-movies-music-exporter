// ==UserScript==
// @name         豆瓣书影音目录导出（Notion CSV 版）
// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter
// @version      2.1.0
// @description  批量导出豆瓣书籍、电影、音乐、日记与豆列；自动翻页并抓取详情页；导出通用表格 CSV、Notion 专用 CSV、Excel XLSX、Obsidian Markdown、JSON 备份；支持多语言条目（含日语）、字段预选与断点续抓
// @author       BrainEno
// @license      MIT
// @homepageURL  https://github.com/BrainEno/douban-books-movies-music-exporter
// @supportURL   https://github.com/BrainEno/douban-books-movies-music-exporter/issues
// @noframes
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://www.douban.com/note/*
// @match        https://www.douban.com/people/*/notes*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      douban.com
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// ==/UserScript==

import {
  normalizeText,
  qs,
  qsa,
  parseNoteItems,
  parseNoteDetail,
  isBlockedResponse,
  PARSE_STATUS,
} from './note-parser.mjs';

// 第 5 轮：广播（Broadcast / 动态）导出。
// 解析与时间筛选都是纯模块，本文件只做装配 —— 与 note-parser / time-filter 同一分层理由：
// 有 DOM 参与的逻辑要能脱离浏览器测试，否则"改版了"只能靠人肉打开页面发现。
import {
  parseBroadcastItems,
  detectBroadcastListPage,
  broadcastStateKey,
} from './broadcast-parser.mjs';
import {
  TIME_FILTER_MODES,
  TIME_FILTER_OPTIONS,
  createDateFilter,
} from './time-filter.mjs';
import {
  readTimeFilterParams,
  applyTimeFilterParams,
  summarizeBroadcastPage,
  mergeBroadcastPage,
  selectBroadcastExportItems,
  broadcastProgressLine,
  decideBroadcastStop,
} from './broadcast-flow.mjs';

// 入口只做装配：导出内容的构造全部在 export-builder / export-pure / xlsx-builder 里，
// 本文件不再自带第二份实现（P0-7），因此这里只导入真正会用到的东西。
import {
  createDownloads as createDownloadsPure,
  EXPORT_FORMATS,
  XLSX_MIME_TYPE,
} from './export-builder.mjs';

// 阶段 1/2 修复：以下逻辑**只有 src 里的一份实现**。
// 过去这个文件里还留着一份从 esbuild 产物回粘出来的副本（FIELD_SCHEMA2 / buildObsidianMd2 …），
// 字段对话框读的是那份、CSV/XLSX 生成读的是这份，两者已经漂移。现在对话框与导出层共用同一 schema。
import {
  FIELD_SCHEMA,
  NOTE_FIELD_SCHEMA,
  validateSelectedFields,
  mergeItemsIntoState,
  detectEncodingIssues,
  resolveItemMediaType,
  isNoteItem,
  isRetryableError,
  isBlockedError,
  itemStateKey,
  withMediaTypeAliases,
  BROADCAST_FIELD_SCHEMA,
} from './export-pure.mjs';
import {
  STORAGE_PREFIX,
  getStorageKey,
  readState as readStateFromStorage,
  persistState,
  removeState,
  getPreferenceKey,
  createCheckpointPolicy,
  createSerializedTask,
  CHECKPOINT_ITEM_INTERVAL,
  CHECKPOINT_TIME_INTERVAL_MS,
} from './state.mjs';

// 阶段 3 / P1-16：列表容器限定 —— 把侧栏推荐、页脚、评论里的 subject 链接挡在导出之外
import {
  pickListScope,
  describeListScope,
} from './list-scope.mjs';

// 阶段 3+5：详情页补抓不再是"一条一条干等"，交给调度器（并发 + 限速闸门 + 取消 + 熔断）
import {
  SCHEDULER_DEFAULTS,
  ITEM_STATUS,
  createRateGate,
  createCancellationToken,
  createProgress,
  runPool,
  poolResultsToItems,
} from './fetch-scheduler.mjs';

// 阶段 5-a：三个模态框收敛到同一套可访问实现（role/焦点陷阱/ESC/全选反选/记住上次选择）
import {
  openDialog,
  createCheckboxList,
  createSelectionMemory,
  resolveFormatSelection,
  normalizeLegacyFormatSelection,
  CLOSE_REASON,
} from './dialog.mjs';


  // .temp_entry.js
  (function() {
    "use strict";
    // P1-15：导出标记改成正常可手写的查询参数 ?dexport=1。
    // 旧键 douban_media_export=1（历史链接/已存档页面仍可能带）继续识别一个版本。
    const EXPORT_FLAG_PARAM = "dexport";
    const EXPORT_FLAG_LEGACY_PARAM = "douban_media_export";
    const RATE_LIMIT_MS = 2e3;
    const RETRY_TIMES = 2;
    // 阶段 3：并发补抓详情页。
    // 限速闸门约束的是「请求发起时刻」的最小间隔（沿用 RATE_LIMIT_MS），
    // 并发只是让多个请求的**响应等待时间**重叠 —— 对站点的请求频率不变，
    // 省掉的是旧实现里"每条再 sleep(RATE_LIMIT_MS)"的干等（旧行为约 4s/条 → 现在约 2s/条）。
    const DETAIL_CONCURRENCY = SCHEDULER_DEFAULTS.concurrency;
    const DETAIL_JITTER_RATIO = SCHEDULER_DEFAULTS.jitterRatio;
    // 偏好记忆的 schema 版本：字段表增删时 +1，旧选择整体作废（见 dialog.mjs 的失效规则）
    // 偏好结构版本：v2 起字段表多了「正文 / 标签 / 发布时间 / 图片 / 视频 / 关联条目」
    // 六列（仅当本次导出含日记时出现）。老用户存下的勾选里没有这些 id，
    // 继续沿用会把新增内容静默过滤掉 —— 所以 bump 版本让记忆作废一次。
    const FIELD_PREF_VERSION = 2;
    const FIELD_PREF_KEY = getPreferenceKey("fields");
    const FORMAT_PREF_KEY = getPreferenceKey("formats");
    // 格式偏好的结构版本（与字段偏好分开算）：v2 起用 {schemaVersion, values} 存
    const FORMAT_PREF_VERSION = 2;
    // 旧版写进 localStorage 的格式值 → 现在的键。改名不迁移就等于偷偷丢掉用户偏好。
    const FORMAT_VALUE_ALIASES = {
      csv: EXPORT_FORMATS.SPREADSHEET,
      excel: EXPORT_FORMATS.XLSX,
      markdown: EXPORT_FORMATS.OBSIDIAN,
      md: EXPORT_FORMATS.OBSIDIAN,
      word: EXPORT_FORMATS.DOCX,
      all: EXPORT_FORMATS.ALL,
    };
    const REQUEST_TIMEOUT_MS = 2e4;
    const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1e3;
    // 交付完成后的回收宽限：blob: URL 在 a.click() 时已交给浏览器下载管理器，
    // 但"点击后立刻 revoke"在部分浏览器上会让下载静默失败 —— 留 15 秒，
    // 既不像 5 分钟那样长期占着整篇文本，也不会把下载掐断。
    const OBJECT_URL_RELEASE_GRACE_MS = 15e3;
    let lastRequestAt = 0;
    // 本轮抓取的控制面：runExport 开始时创建，结束时清空。
    // 之所以放模块作用域，是因为"取消"必须由面板上的按钮（在抓取循环之外）触发。
    let runToken = null;
    let currentRateGate = null;
    let fetchProgress = null;
    // 偏好（折叠状态、上次勾选）与断点存档分前缀，见 state.mjs 的 PREF_PREFIX 注释
    const PANEL_COLLAPSED_KEY = getPreferenceKey("panel-collapsed");
    const OVERLAY_COLLAPSED_KEY = getPreferenceKey("overlay-collapsed");
    const DEFAULT_OPTION = "\u4E0D\u533A\u5206"; // 只用于 UI 下拉项，绝不写进数据（P1-9）
    const MEDIA = {
      book: {
        key: "book",
        host: "book.douban.com",
        collectText: "\u5BFC\u51FA\u8BFB\u8FC7\u7684\u4E66",
        wishText: "\u5BFC\u51FA\u60F3\u8BFB",
        statusCollect: "\u8BFB\u8FC7",
        statusWish: "\u60F3\u8BFB",
        iconColor: "#42bd56"
      },
      movie: {
        key: "movie",
        host: "movie.douban.com",
        collectText: "\u5BFC\u51FA\u770B\u8FC7\u7684\u7247",
        wishText: "\u5BFC\u51FA\u60F3\u770B",
        statusCollect: "\u770B\u8FC7",
        statusWish: "\u60F3\u770B",
        iconColor: "#f59f00"
      },
      music: {
        key: "music",
        host: "music.douban.com",
        collectText: "\u5BFC\u51FA\u542C\u8FC7\u7684\u789F",
        wishText: "\u5BFC\u51FA\u60F3\u542C",
        statusCollect: "\u542C\u8FC7",
        statusWish: "\u60F3\u542C",
        iconColor: "#2d8cf0"
      },
      mixed: {
        key: "mixed",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355",
        wishText: "\u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355",
        statusCollect: "\u8C46\u5217",
        statusWish: "\u8C46\u5217",
        iconColor: "#8a5a2b"
      },
      note: {
        key: "note",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u6211\u7684\u65E5\u8BB0",
        wishText: "\u5BFC\u51FA\u6211\u7684\u65E5\u8BB0",
        statusCollect: "\u65E5\u8BB0",
        statusWish: "\u65E5\u8BB0",
        iconColor: "#9b59b6"
      },
      // 广播 = 豆瓣「动态」时间线（/people/<user>/statuses）。
      // 它没有"想读/读过"这类状态，所以 collectText 与 wishText 同值，
      // 与 note 一致地占位，避免调用方再写一套分支。
      broadcast: {
        key: "broadcast",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u6211\u7684\u5E7F\u64AD",
        wishText: "\u5BFC\u51FA\u6211\u7684\u5E7F\u64AD",
        statusCollect: "\u5E7F\u64AD",
        statusWish: "\u5E7F\u64AD",
        iconColor: "#41ad6c"
      }
    };
    const ACTIVE_OBJECT_URLS = [];
    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    // ---------- 导航收敛点 ----------
    // 旧代码有 9 处散落的 location.href = ...，实际代价有两个：
    //   1. "跳转前先落盘 / 用户已停止就不该再跳"这类保护要改 9 个地方，
    //      漏一处就变成"点了停止却还是翻到下一页"；
    //   2. 测试里看不见脚本准备跳去第几页 —— jsdom 的 window.location 与
    //      Location.prototype.href 都不可重定义（实测抛 Cannot redefine property），
    //      于是翻页链路只能靠状态文案猜。
    // 现在统一走 navigateTo()：跳转行为完全不变，只多一个只读观察点
    // （宿主可注入 window.__dbxOnNavigate 记录目标；未注入时零副作用）。
    let lastNavigation = "";
    function navigateTo(url, why = "") {
      lastNavigation = url;
      if (typeof window !== "undefined" && typeof window.__dbxOnNavigate === "function") {
        try {
          window.__dbxOnNavigate(url, why);
        } catch (_) {
          // 观察点抛错绝不能拦住跳转：那是用户的正常操作路径
        }
      }
      location.href = url;
    }
    function isHomepage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/?$/.test(location.pathname);
    }
    function isMediaListPage() {
      return /^(book|movie|music)\.douban\.com$/.test(location.hostname) && /^\/people\/[^/]+\/(collect|wish)/.test(location.pathname);
    }
    function isDoulistPage() {
      return location.hostname === "www.douban.com" && /^\/doulist\/\d+\/?/.test(location.pathname);
    }
    function isNoteListPage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/notes\/?/.test(location.pathname);
    }
    function isNotePage() {
      return location.hostname === "www.douban.com" && /^\/note\/\d+\/?/.test(location.pathname);
    }
    function isBroadcastListPage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/statuses\/?/.test(location.pathname);
    }
    function isSupportedExportPage() {
      return isMediaListPage() || isDoulistPage() || isNoteListPage() || isBroadcastListPage();
    }
    function isExportMode() {
      const params = new URLSearchParams(location.search);
      return (
        params.get(EXPORT_FLAG_PARAM) === "1" ||
        params.get(EXPORT_FLAG_LEGACY_PARAM) === "1"
      );
    }
    function getPeopleIdFromUrl() {
      const match = location.pathname.match(/\/people\/([^/]+)\//);
      return match ? match[1] : "";
    }
    function getDoulistIdFromUrl() {
      const match = location.pathname.match(/\/doulist\/(\d+)\/?/);
      return match ? match[1] : "";
    }
    function getCurrentStart() {
      const params = new URLSearchParams(location.search);
      return Number(params.get("start") || "0");
    }
    function getMediaTypeFromHost() {
      if (location.hostname.startsWith("book.")) return "book";
      if (location.hostname.startsWith("movie.")) return "movie";
      if (location.hostname.startsWith("music.")) return "music";
      if (isNoteListPage() || isNotePage()) return "note";
      if (isBroadcastListPage()) return "broadcast";
      return "mixed";
    }
    function getListModeFromUrl() {
      if (isDoulistPage()) return "doulist";
      if (isNoteListPage() || isNotePage()) return "note";
      if (isBroadcastListPage()) return "broadcast";
      return location.pathname.includes("/wish") ? "wish" : "collect";
    }
    function getSourceIdFromUrl() {
      if (isDoulistPage()) return `doulist-${getDoulistIdFromUrl()}`;
      return getPeopleIdFromUrl();
    }
    function getExportPayloadFromUrl() {
      const params = new URLSearchParams(location.search);
      return {
        sourceId: params.get("source_id") || getSourceIdFromUrl(),
        media: params.get("media") || getMediaTypeFromHost(),
        // P1-15：本脚本的状态键放在 export_mode，保留豆瓣原生的 mode=list 视图参数
        mode: params.get("export_mode") || params.get("mode") || getListModeFromUrl(),
        format: params.get("format") || EXPORT_FORMATS.ALL
      };
    }
    // ---------- 断点存档（P0-6：实现已收敛到 src/state.mjs，本文件不再自带一份） ----------
    // 旧实现的问题：saveState 在 catch 里 `throw error`，而 checkpoint 调用不在 try/catch 内，
    // 于是 localStorage 写满会让整次导出（已抓完的几千条详情页）一起报废。
    // 新契约：写失败**永不抛错**，按 full → lite → minimal 降级重试，把"还能续抓"的索引尽量留住，
    // 同时把降级/失败信息记进 storageNotice，由状态区显示，导出结束时统一提示一次。
    let storageNotice = "";
    let storageFailureReported = false;
    function logStorage(kind, detail) {
      console.warn(
        "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] " + (kind === "persist-degraded" ? "\u8FDB\u5EA6\u964D\u7EA7\u4FDD\u5B58\uFF1A" : "\u8FDB\u5EA6\u65E0\u6CD5\u4FDD\u5B58\uFF1A") + detail
      );
    }
    function createNewState(sourceId, media, mode) {
      return {
        runId: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        sourceId,
        media,
        mode,
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        items: [],
        visitedStarts: [],
        persistLevel: "full",
        storageWarning: ""
      };
    }
    function loadState(sourceId, media, mode) {
      return readStateFromStorage(
        localStorage,
        getStorageKey(sourceId, media, mode),
        {
          onCorrupted: (info) => {
            if (info && info.reason && info.reason !== "empty") {
              console.error(
                "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u5B58\u6863\u4E0D\u53EF\u7528\uFF08" + info.reason + "\uFF09\uFF0C\u5C06\u91CD\u65B0\u5F00\u59CB\u3002",
                info.error || ""
              );
            }
          }
        }
      );
    }
    function saveState(sourceId, media, mode, state) {
      const result = persistState(
        localStorage,
        getStorageKey(sourceId, media, mode),
        state,
        { logger: logStorage }
      );
      if (result.ok && result.level === "full") {
        storageNotice = "";
        state.storageWarning = "";
        return result;
      }
      if (result.ok) {
        storageNotice = `\u63D0\u793A\uFF1A\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8FDB\u5EA6\u5DF2\u4EE5 ${result.level} \u6863\u4FDD\u5B58\uFF08\u5BFC\u51FA\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\uFF09\u3002`;
        state.storageWarning = storageNotice;
      } else {
        storageNotice = "\u63D0\u793A\uFF1A\u6D4F\u89C8\u5668\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u672C\u6B21\u5BFC\u51FA\u65E0\u6CD5\u65AD\u70B9\u7EED\u6293\uFF1B\u5DF2\u6293\u5230\u7684\u6570\u636E\u4ECD\u4F1A\u5B8C\u6574\u5BFC\u51FA\u3002";
        state.storageWarning = storageNotice;
      }
      if (!result.ok && !storageFailureReported) {
        storageFailureReported = true;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u5B58\u6863\u5931\u8D25\uFF08\u5DF2\u7EE7\u7EED\u5BFC\u51FA\uFF0C\u4E0D\u518D\u4E2D\u65AD\uFF09\uFF1A",
          result.error
        );
      }
      return result;
    }
    function clearState(sourceId, media, mode) {
      return removeState(
        localStorage,
        getStorageKey(sourceId, media, mode),
        {
          logger: (kind, detail) => console.error(
            "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u6E05\u9664\u5B58\u6863\u5931\u8D25\uFF1A" + detail
          )
        }
      );
    }
    // Blob URL 的生命周期集中在这里，原因有两个：
    //   1. 一篇日记一个 URL 的做法在 100 篇时会留下 100 个活引用（每篇都持有整份文本），
    //      而打成交付包时**根本用不到**它们；
    //   2. 定时器必须可撤销，否则"下载完 → 立刻 revoke"会让用户在 5 分钟内
    //      无法用 delivered[] 里的链接重新点一次保存。
    // 释放策略：创建时挂一个兜底定时器（DOWNLOAD_URL_KEEP_MS），
    // 交付完成后用 releaseObjectUrl(宽限) 提前回收。两个定时器都幂等。
    const OBJECT_URL_TIMERS = new Map();
    let objectUrlSeq = 0;
    function registerObjectUrl(url, keepMs) {
      ACTIVE_OBJECT_URLS.push(url);
      const timer = setTimeout(() => releaseObjectUrl(url), keepMs || DOWNLOAD_URL_KEEP_MS);
      OBJECT_URL_TIMERS.set(url, timer);
      return url;
    }
    /**
     * 释放一个 Blob URL。重复调用安全（已释放的 URL 再 revoke 不会报错，
     * 但注册表必须只有一份，否则 beforeunload 会翻找空位）。
     * @param {string} url @param {number} [graceMs] 延迟释放，给浏览器把下载接走的时间
     */
    function releaseObjectUrl(url, graceMs) {
      if (graceMs > 0) {
        // 已排队的释放不重复排队
        if (PENDING_RELEASES.has(url)) return;
        PENDING_RELEASES.add(url);
        setTimeout(() => {
          PENDING_RELEASES.delete(url);
          releaseObjectUrl(url);
        }, graceMs);
        return;
      }
      const timer = OBJECT_URL_TIMERS.get(url);
      if (timer !== undefined) {
        clearTimeout(timer);
        OBJECT_URL_TIMERS.delete(url);
      }
      PENDING_RELEASES.delete(url);
      const index = ACTIVE_OBJECT_URLS.indexOf(url);
      if (index >= 0) ACTIVE_OBJECT_URLS.splice(index, 1);
      try {
        URL.revokeObjectURL(url);
      } catch (_) {
        // 隐私模式/已失效：不影响导出结果，只是回收失败
      }
    }
    const PENDING_RELEASES = new Set();
    window.addEventListener("beforeunload", () => {
      // 页面要走了：把所有还活着的 URL 一次性回收（含已排队的兜底定时器）
      ACTIVE_OBJECT_URLS.slice().forEach((url) => releaseObjectUrl(url));
      ACTIVE_OBJECT_URLS.length = 0;
    });
    function loadCollapsedState(storageKey, defaultCollapsed = false) {
      try {
        if (typeof GM_getValue === "function") {
          return Boolean(GM_getValue(storageKey, defaultCollapsed));
        }
        const value = localStorage.getItem(storageKey);
        if (value === null) return defaultCollapsed;
        return value === "1";
      } catch (_) {
        return defaultCollapsed;
      }
    }
    function saveCollapsedState(storageKey, collapsed) {
      try {
        if (typeof GM_setValue === "function") {
          GM_setValue(storageKey, Boolean(collapsed));
          return;
        }
        localStorage.setItem(storageKey, collapsed ? "1" : "0");
      } catch (_) {
      }
    }
    function setupCollapsibleBox(container, options) {
      const {
        bodySelector,
        toggleSelector,
        storageKey,
        expandedWidth,
        expandedPadding,
        defaultCollapsed = false
      } = options;
      const body = qs(bodySelector, container);
      const toggle = qs(toggleSelector, container);
      if (!body || !toggle) return;
      const applyState = (collapsed, persist = true) => {
        body.style.display = collapsed ? "none" : "";
        container.style.width = collapsed ? "auto" : expandedWidth;
        container.style.padding = collapsed ? "7px 9px" : expandedPadding;
        container.style.boxShadow = collapsed ? "0 3px 10px rgba(0,0,0,.12)" : container.dataset.expandedShadow;
        toggle.textContent = collapsed ? "\u5C55\u5F00" : "\u6536\u8D77";
        toggle.title = collapsed ? "\u5C55\u5F00\u8C46\u74E3\u5BFC\u51FA\u5DE5\u5177" : "\u6536\u8D77\u8C46\u74E3\u5BFC\u51FA\u5DE5\u5177";
        toggle.setAttribute("aria-expanded", String(!collapsed));
        container.dataset.collapsed = collapsed ? "1" : "0";
        if (persist) saveCollapsedState(storageKey, collapsed);
      };
      toggle.addEventListener("click", () => {
        applyState(container.dataset.collapsed !== "1");
      });
      applyState(loadCollapsedState(storageKey, defaultCollapsed), false);
    }
    // 面板「导出格式」下拉的唯一选项来源。
    // 原来这段 <option> HTML 在三个面板构建函数（书影音 / 豆列 / 日记）里各贴了一份，
    // 加一种格式要改三处 —— 正是 CODE_REVIEW.md P0-7 那类"重复实现各自演化"。
    const PANEL_FORMAT_OPTIONS = [
      ["all", "\u5168\u90E8\u5BFC\u51FA\uFF08\u8868\u683C CSV + Notion CSV + Excel XLSX + Word DOCX + Obsidian Markdown + JSON\uFF09"],
      ["spreadsheet", "\u53EA\u5BFC\u51FA\u901A\u7528\u8868\u683C CSV"],
      ["notion", "\u53EA\u5BFC\u51FA Notion CSV"],
      ["xlsx", "\u53EA\u5BFC\u51FA Excel XLSX"],
      ["docx", "\u53EA\u5BFC\u51FA Word \u6587\u6863\uFF08\u65E5\u8BB0\u542B\u6B63\u6587\uFF0C\u9002\u5408\u6253\u5370/\u4EA4\u4ED8\uFF09"],
      ["obsidian", "\u53EA\u5BFC\u51FA Obsidian Markdown"],
      ["json", "\u53EA\u5BFC\u51FA\u539F\u59CB JSON"],
    ];
    /** 面板选项 value → 中文标签（提示文案用，别让提示里出现 "spreadsheet"） */
    function labelForFormat(key) {
      const hit = PANEL_FORMAT_OPTIONS.find((pair) => pair[0] === key);
      return hit ? hit[1] : String(key || "");
    }
    function formatSelectOptions() {
      return PANEL_FORMAT_OPTIONS.map(
        (pair) =>
          `        <option value="${pair[0]}"${pair[0] === "all" ? " selected" : ""}>${pair[1]}</option>`
      ).join("\n");
    }

    function createFloatingPanel() {
      let panel = document.getElementById("douban-media-export-panel");
      if (panel) return panel;
      panel = document.createElement("div");
      panel.id = "douban-media-export-panel";
      panel.dataset.expandedShadow = "0 8px 24px rgba(0,0,0,.15)";
      panel.style.cssText = [
        "position:fixed",
        "right:20px",
        "bottom:20px",
        "z-index:999999",
        "background:#fff",
        "border:1px solid #d9d9d9",
        "border-radius:10px",
        `box-shadow:${panel.dataset.expandedShadow}`,
        "padding:12px",
        "width:350px",
        "font-size:13px",
        "line-height:1.5",
        "color:#333",
        "box-sizing:border-box",
        "transition:width .16s ease,padding .16s ease,box-shadow .16s ease"
      ].join(";");
      panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div id="douban-media-export-panel-title" style="font-weight:700;white-space:nowrap;">\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA</div>
        <button id="douban-media-export-panel-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          \u6536\u8D77
        </button>
      </div>
      <div id="douban-media-export-panel-body" style="margin-top:8px;"></div>
    `;
      document.body.appendChild(panel);
      setupCollapsibleBox(panel, {
        bodySelector: "#douban-media-export-panel-body",
        toggleSelector: "#douban-media-export-panel-toggle",
        storageKey: PANEL_COLLAPSED_KEY,
        expandedWidth: "350px",
        expandedPadding: "12px",
        defaultCollapsed: true
      });
      return panel;
    }
    function ensureOverlay() {
      let overlay = document.getElementById("douban-media-export-overlay");
      if (overlay) return overlay;
      overlay = document.createElement("div");
      overlay.id = "douban-media-export-overlay";
      overlay.dataset.expandedShadow = "0 8px 24px rgba(0,0,0,.18)";
      overlay.style.cssText = [
        "position:fixed",
        "right:20px",
        "bottom:20px",
        "z-index:1000000",
        "width:410px",
        "background:#fff",
        "border:1px solid #d9d9d9",
        "border-radius:12px",
        `box-shadow:${overlay.dataset.expandedShadow}`,
        "padding:14px",
        "font-size:13px",
        "line-height:1.6",
        "color:#333",
        "box-sizing:border-box",
        "transition:width .16s ease,padding .16s ease,box-shadow .16s ease"
      ].join(";");
      overlay.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div style="font-weight:700;white-space:nowrap;">\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA</div>
        <button id="douban-media-export-overlay-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          \u6536\u8D77
        </button>
      </div>
      <div id="douban-media-export-overlay-body" style="margin-top:8px;">
        <div id="douban-media-export-status" style="white-space:pre-wrap;color:#444;"></div>
        <div id="douban-media-export-actions" style="margin-top:10px;"></div>
      </div>
    `;
      document.body.appendChild(overlay);
      setupCollapsibleBox(overlay, {
        bodySelector: "#douban-media-export-overlay-body",
        toggleSelector: "#douban-media-export-overlay-toggle",
        storageKey: OVERLAY_COLLAPSED_KEY,
        expandedWidth: "410px",
        expandedPadding: "14px"
      });
      return overlay;
    }
    function readOverlayStatus() {
      const el = qs("#douban-media-export-status");
      return el ? String(el.textContent || "") : "";
    }
    function setOverlayStatus(message) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-status", overlay);
      // P0-6：存档降级/失败不再用 alert 打断抓取，改为常驻在状态区
      if (el) el.textContent = storageNotice ? `${message}\n${storageNotice}` : message;
    }
    function setOverlayActions(html) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-actions", overlay);
      if (el) el.innerHTML = html;
    }
    // P1-9 同一取向：动作区一律用 DOM API 装配，不把任何字符串当标记插入。
    function setOverlayActionNodes(nodes) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-actions", overlay);
      if (!el) return null;
      el.textContent = "";
      for (const node of nodes || []) {
        if (node && node.nodeType) el.appendChild(node);
      }
      return el;
    }
    /**
     * 抓取期间在动作区挂一个"停止本轮"按钮（阶段 5-b）。
     * 取消的语义要写清楚，因为它决定用户能不能信任这个按钮：
     *   - 在途请求自然结束（不 abort，避免半成品条目被当成完成写进存档）；
     *   - 未派发的条目保持 fetchStatus=pending，存档保留 → 下次进来可续抓；
     *   - 已抓到的数据照常导出（用户点停止多半是"等太久了"，不是"我不要了"）。
     */
    function renderCancelButton() {
      if (!runToken) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "\u505C\u6B62\u672C\u8F6E\u6293\u53D6";
      btn.setAttribute("data-dbx-action", "cancel-run");
      btn.style.cssText = "padding:6px 12px;font-size:12px;border:1px solid #d9534f;border-radius:4px;background:#fff;color:#d9534f;cursor:pointer;";
      btn.addEventListener("click", () => {
        if (!runToken) return;
        runToken.cancel("\u7528\u6237\u70B9\u51FB\u505C\u6B62");
        btn.disabled = true;
        btn.textContent = "\u6B63\u5728\u505C\u6B62\u2026";
      });
      const hint = document.createElement("span");
      hint.textContent = `\u5DF2\u5B8C\u6210\u7684\u6761\u76EE\u4F1A\u4FDD\u7559\u5728\u5B58\u6863\u91CC\uFF0C\u4E0B\u6B21\u53EF\u7EED\u6293\u3002`;
      hint.style.cssText = "display:block;margin-top:6px;font-size:11px;color:#888;";
      setOverlayActionNodes([btn, hint]);
    }
    function clearRunControls() {
      // 只回收控制面，**不动动作区**：抓取结束后那里要放"重新下载"按钮，
      // 在这里清空会把刚渲染好的重下载链接一起抹掉（E2E.1 就是被这行打红的）。
      runToken = null;
      currentRateGate = null;
      fetchProgress = null;
    }
    const REDOWNLOAD_COLORS = {
      spreadsheet: "#42bd56",
      notion: "#111",
      obsidian: "#4a3728",
      xlsx: "#0078d4",
      json: "#2d8cf0"
    };
    const REDOWNLOAD_LABELS = {
      spreadsheet: "\u91CD\u65B0\u4E0B\u8F7D\u901A\u7528 CSV",
      notion: "\u91CD\u65B0\u4E0B\u8F7D Notion CSV",
      obsidian: "\u91CD\u65B0\u4E0B\u8F7D Obsidian",
      xlsx: "\u91CD\u65B0\u4E0B\u8F7D Excel XLSX",
      json: "\u91CD\u65B0\u4E0B\u8F7D\u539F\u59CB JSON"
    };
    // P1-18：文件名/URL 一律走 setAttribute + textContent，不再把外部数据拼进 innerHTML。
    function createRedownloadAnchor(entry) {
      const a = document.createElement("a");
      a.href = entry.url;
      a.setAttribute("download", entry.fileName || "douban-export");
      a.rel = "noopener";
      a.style.cssText = "display:inline-block;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;font-size:13px;margin:4px;";
      a.style.background = REDOWNLOAD_COLORS[entry.format] || "#2d8cf0";
      const label = REDOWNLOAD_LABELS[entry.format] || "\u91CD\u65B0\u4E0B\u8F7D";
      a.textContent = entry.format === EXPORT_FORMATS.OBSIDIAN && entry.fileName
        ? `${label}\uFF1A${entry.fileName}`
        : label;
      return a;
    }
    function renderRedownloadLinks(delivered) {
      const overlay = ensureOverlay();
      const wrap = qs("#douban-media-export-actions", overlay);
      if (!wrap) return;
      wrap.textContent = "";
      if (!delivered.length) {
        const hint = document.createElement("div");
        hint.style.cssText = "color:#666;font-size:12px;";
        hint.textContent = "\u672C\u6B21\u6CA1\u6709\u751F\u6210\u53EF\u4E0B\u8F7D\u7684\u6587\u4EF6\u3002";
        wrap.appendChild(hint);
        return;
      }
      const group = document.createElement("div");
      group.style.cssText = "display:flex;flex-direction:column;gap:8px;";
      delivered.forEach((entry) => group.appendChild(createRedownloadAnchor(entry)));
      const hint = document.createElement("div");
      hint.style.cssText = "color:#999;font-size:11px;margin-top:6px;";
      hint.textContent = "\u91CD\u4E0B\u8F7D\u94FE\u63A5\u5728\u5237\u65B0\u9875\u9762\u540E\u5931\u6548\uFF08\u6D4F\u89C8\u5668\u4F1A\u56DE\u6536\u4E34\u65F6\u5730\u5740\uFF09\u3002";
      group.appendChild(hint);
      wrap.appendChild(group);
    }
    // 统一的导出参数写入（P1-15：标记键可手写、mode 不再被 set 两次）
    function applyExportParams(url, { sourceId, media, mode, format, runId }) {
      url.searchParams.set(EXPORT_FLAG_PARAM, "1");
      url.searchParams.set("source_id", sourceId);
      url.searchParams.set("media", media);
      url.searchParams.set("export_mode", mode);
      url.searchParams.set("format", format);
      if (runId) url.searchParams.set("run_id", runId);
      return url;
    }
    function buildPeopleExportLink(media, people, mode, format) {
      const host = MEDIA[media].host;
      const url = new URL(`https://${host}/people/${people}/${mode}`);
      url.searchParams.set("start", "0");
      url.searchParams.set("sort", "time");
      url.searchParams.set("rating", "all");
      url.searchParams.set("filter", "all");
      url.searchParams.set("mode", "list"); // 豆瓣原生的列表视图参数，保持不被覆盖
      applyExportParams(url, { sourceId: people, media, mode, format });
      return url.toString();
    }
    function buildDoulistExportLink(format) {
      const doulistId = getDoulistIdFromUrl();
      const url = new URL(`https://www.douban.com/doulist/${doulistId}/`);
      url.searchParams.set("start", "0");
      applyExportParams(url, {
        sourceId: `doulist-${doulistId}`,
        media: "mixed",
        mode: "doulist",
        format
      });
      return url.toString();
    }
    function injectHomepageLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5BFC\u51FA\u4E66\u7C4D\u3001\u7535\u5F71\u3001\u97F3\u4E50\u76EE\u5F55\u3002
        <br>Notion \u8BF7\u7528 <b>*.notion.csv</b>\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <div style="display:flex;flex-direction:column;gap:8px;" id="douban-media-export-buttons"></div>
    `;
      const buttonsWrap = qs("#douban-media-export-buttons", panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      [
        ["book", "collect"],
        ["book", "wish"],
        ["movie", "collect"],
        ["movie", "wish"],
        ["music", "collect"],
        ["music", "wish"]
      ].forEach(([media, mode]) => {
        const conf = MEDIA[media];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.cssText = `
        border:none;
        background:${conf.iconColor};
        color:#fff;
        padding:8px 10px;
        border-radius:6px;
        cursor:pointer;
      `;
        btn.textContent = mode === "collect" ? conf.collectText : conf.wishText;
        btn.addEventListener("click", () => {
          const format = select?.value || EXPORT_FORMATS.ALL;
          location.href = buildPeopleExportLink(
            media,
            people,
            mode,
            format
          );
        });
        buttonsWrap.appendChild(btn);
      });
      const noteConf = MEDIA.note;
      const noteBtn = document.createElement("button");
      noteBtn.type = "button";
      noteBtn.style.cssText = `
      border:none;
      background:${noteConf.iconColor};
      color:#fff;
      padding:8px 10px;
      border-radius:6px;
      cursor:pointer;
      margin-top:4px;
    `;
      noteBtn.textContent = noteConf.collectText;
      noteBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const people2 = getPeopleIdFromUrl();
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people2)}/notes`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people2, media: "note", mode: "note", format });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
      buttonsWrap.appendChild(noteBtn);
      // 广播入口与日记并列：同一张人主页，两类内容各自成流程
      const broadcastConf = MEDIA.broadcast;
      const broadcastBtn = document.createElement("button");
      broadcastBtn.type = "button";
      broadcastBtn.style.cssText = `
      border:none;
      background:${broadcastConf.iconColor};
      color:#fff;
      padding:8px 10px;
      border-radius:6px;
      cursor:pointer;
      margin-top:4px;
    `;
      broadcastBtn.textContent = broadcastConf.collectText;
      broadcastBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/statuses`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "broadcast", mode: "broadcast", format });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
      buttonsWrap.appendChild(broadcastBtn);
    }
    function injectDoulistLinks() {
      const doulistId = getDoulistIdFromUrl();
      if (!doulistId) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u5217 / \u4E66\u5355\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5F53\u524D\u8C46\u5217 ID\uFF1A${doulistId}
        <br>\u4F1A\u6293\u53D6\u5F53\u524D\u8C46\u5217\u91CC\u7684\u4E66/\u7535\u5F71/\u97F3\u4E50\u6761\u76EE\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-doulist-export-button"
              style="width:100%;border:none;background:#8a5a2b;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355
      </button>
    `;
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-doulist-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        navigateTo(buildDoulistExportLink(format), "\u9762\u677F\u6309\u94AE");
      });
    }
    function injectNoteLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u65E5\u8BB0\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5BFC\u51FA\u4F60\u7684\u8C46\u74E3\u65E5\u8BB0\u3002<br>\u65E5\u8BB0\u5185\u5BB9\u5C06\u4EE5 Markdown / JSON \u5F62\u5F0F\u4FDD\u5B58\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-note-export-button"
              style="width:100%;border:none;background:#9b59b6;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u6211\u7684\u65E5\u8BB0
      </button>
    `;
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-note-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "note", mode: "note", format });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
    }
    // 时间范围选项来自 src/time-filter.mjs 的 TIME_FILTER_OPTIONS —— UI 与数据层共用一份，
    // 否则加了新模式却忘了加选项，用户永远选不到（或反过来选了个数据层不认的值）。
    function timeRangeSelectOptions() {
      return TIME_FILTER_OPTIONS.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
    }
    function yearOptions() {
      const nowYear = new Date().getFullYear();
      const list = [];
      for (let y = nowYear; y >= 2005; y -= 1) list.push(`<option value="${y}">${y}</option>`);
      return list.join("");
    }
    function injectBroadcastLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "豆瓣广播导出";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        导出你的豆瓣广播（动态时间线）。<br>正文、图片、转播、关联的书影音条目与内嵌链接都会保留。
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">时间范围</label>
      <select id="douban-broadcast-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-broadcast-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">年份</label>
        <select id="douban-broadcast-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">起始日期（可留空）</label>
        <input id="douban-broadcast-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">结束日期（可留空）</label>
        <input id="douban-broadcast-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;box-sizing:border-box;">
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">导出格式</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-broadcast-export-button"
              style="width:100%;border:none;background:#41ad6c;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        导出我的广播
      </button>
    `;
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-broadcast-time-range", panelBody);
      const extra = qs("#douban-broadcast-time-extra", panelBody);
      const sync = () => {
        // 「最近一年 / 最近三年」不需要额外输入，其余模式才展开子控件
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", sync);
      sync();
      qs("#douban-broadcast-export-button", panelBody)?.addEventListener("click", () => {
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, {
          sourceId: people,
          media: "broadcast",
          mode: "broadcast",
          format: select?.value || EXPORT_FORMATS.ALL,
        });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-broadcast-year", panelBody)?.value,
          from: qs("#douban-broadcast-from", panelBody)?.value,
          to: qs("#douban-broadcast-to", panelBody)?.value,
        });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
    }
    function buildEmptyItem(media, mode, statusText, overrides = {}) {
      return Object.assign({
        media,
        status: statusText,
        title: "",
        link: "",
        subjectId: "",
        myRating: "",
        markedAt: "",
        comment: "",
        intro: "",
        cover: "",
        doubanRating: "",
        summary: "",
        creators: "",
        author: "",
        countryOrRegion: "",
        dateText: "",
        year: "",
        publisherOrStudio: "",
        publisher: "",
        identifier: "",
        isbn: "",
        price: "",
        priceValue: "",
        genre: "",
        binding: "",
        edition: "",
        rawInfo: {},
        fetchStatus: "pending",
        fetchError: "",
        mode
      }, overrides);
    }
    function extractSubjectId(link) {
      const match = String(link || "").match(/subject\/(\d+)/);
      return match ? match[1] : "";
    }
    function detectMediaFromSubjectUrl(link) {
      if (/book\.douban\.com\/subject\//.test(link)) return "book";
      if (/movie\.douban\.com\/subject\//.test(link)) return "movie";
      if (/music\.douban\.com\/subject\//.test(link)) return "music";
      return "";
    }
    function mediaAcceptsLink(selectedMedia, link) {
      const actual = detectMediaFromSubjectUrl(link);
      if (!actual) return false;
      if (selectedMedia === "mixed") return true;
      return selectedMedia === actual;
    }
    function statusTextForItem(selectedMedia, actualMedia, mode) {
      const media = MEDIA[actualMedia] || MEDIA[selectedMedia] || MEDIA.mixed;
      if (mode === "doulist") return "\u8C46\u5217";
      return mode === "collect" ? media.statusCollect : media.statusWish;
    }
    // 最近一次扫描的容器限定结果，供状态栏/日志如实报告"忽略了列表外 N 个链接"
    let lastListScope = null;
    function getListScopeNotice() {
      return lastListScope ? describeListScope(lastListScope) : "";
    }
    function parseCurrentPageItems(selectedMedia, mode) {
      const items = [];
      const seen = /* @__PURE__ */ new Set();
      // P1-16 修复点：旧版整篇文档扫 a[href*="/subject/"]，豆瓣侧栏「推荐」「相似条目」
      // 与页脚的链接会被一并导出（凭空多出条目 + 一堆缺日期缺评分的半成品行）。
      // 现在只在识别到的列表容器内取锚点；识别失败时 pickListScope 自己退回全页扫描，
      // 不会因为限定过度而一条都导不出来（test_list_scope B.1 守着这条兜底）。
      const scope = pickListScope(document);
      lastListScope = scope;
      const anchors = scope.anchors;
      anchors.forEach((anchor) => {
        const href = anchor.getAttribute("href");
        if (!href || !/subject\/\d+/.test(href)) return;
        const link = new URL(href, location.href).href;
        const subjectId = extractSubjectId(link);
        if (!subjectId || seen.has(subjectId)) return;
        if (!mediaAcceptsLink(selectedMedia, link)) return;
        const actualMedia = detectMediaFromSubjectUrl(link);
        const title = normalizeText(
          anchor.textContent || anchor.getAttribute("title")
        );
        if (!title) return;
        let container = anchor;
        while (container && container !== document.body) {
          if (container.matches && (container.matches(".item") || container.matches("li") || container.matches(".grid-view > div") || container.matches(".article > div") || container.matches(".doulist-item") || container.matches(".subject-item"))) {
            break;
          }
          container = container.parentElement;
        }
        const node = container || anchor;
        const item = buildEmptyItem(
          actualMedia,
          mode,
          statusTextForItem(
            selectedMedia,
            actualMedia,
            mode
          ),
          {
            title,
            link,
            subjectId,
            cover: qs(".pic img", node)?.getAttribute("src") || qs("img", node)?.getAttribute("src") || ""
          }
        );
        const dateEl = qs(".date", node);
        if (dateEl) {
          const dateClone = dateEl.cloneNode(true);
          const ratingSpan = qs("span", dateClone);
          if (ratingSpan) {
            const className = ratingSpan.getAttribute("class") || "";
            const ratingMatch = className.match(/rating(\d)-t/);
            item.myRating = ratingMatch ? ratingMatch[1] : "";
            ratingSpan.remove();
          }
          item.markedAt = normalizeText(dateClone.textContent).replaceAll("-", "/");
        }
        const commentEl = qs(".comment", node) || qs(".doulist-subject-comment", node);
        if (commentEl) {
          item.comment = normalizeText(commentEl.textContent);
        }
        const introEl = qs(".intro", node) || qs(".abstract", node);
        if (introEl) {
          item.intro = normalizeText(introEl.textContent);
        }
        seen.add(subjectId);
        items.push(item);
      });
      return items;
    }
    // P1-13：不再伪装 UA。GM_xmlhttpRequest 用真实浏览器指纹请求才最不容易被风控。
    function httpGetText(url) {
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "GET",
            url,
            timeout: REQUEST_TIMEOUT_MS,
            anonymous: false,
            headers: {
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
              "Referer": location.origin + "/" 
            },
            // 强制 UTF-8 解码，防止日语等多语言条目出现乱码
            overrideMimeType: "text/html; charset=utf-8",
            onload(response) {
              if (response.status >= 200 && response.status < 400 && response.responseText) {
                resolve(response.responseText);
              } else {
                const retryAfter = response.responseHeaders && response.responseHeaders.match(/retry-after:\s*(\S+)/i);
                reject(
                  new Error(
                    `HTTP ${response.status}${retryAfter ? ` retry-after:${retryAfter[1]}` : ""}`
                  )
                );
              }
            },
            onerror(err) {
              reject(
                err || new Error("GM_xmlhttpRequest error")
              );
            },
            ontimeout() {
              reject(
                new Error("GM_xmlhttpRequest timeout")
              );
            }
          });
          return;
        }
        fetch(url, {
          credentials: "include",
          headers: {
            // P1-13：fetch 兜底不再设置 UA/Referer（浏览器会忽略，写了只是自欺）
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
          }
        }).then((resp) => {
          if (!resp.ok) {
            const retryAfter = resp.headers.get("Retry-After");
            throw new Error(
              `HTTP ${resp.status}${retryAfter ? ` retry-after:${retryAfter}` : ""}`
            );
          }
          return resp.text();
        }).then((text) => {
          try {
            const doc = new DOMParser().parseFromString(text, "text/html");
            if (isBlockedResponse(doc)) {
              reject(
                new Error(
                  "\u8C46\u74E3\u8981\u6C42\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\uFF1B\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D"
                )
              );
              return;
            }
          } catch (_) {
          }
          resolve(text);
        }).catch(reject);
      });
    }
    async function waitRateLimit() {
      const now = Date.now();
      const elapsed = now - lastRequestAt;
      const waitMs = Math.max(0, RATE_LIMIT_MS - elapsed);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      lastRequestAt = Date.now();
    }
    function parseRetryAfterMs(retryAfter) {
      if (!retryAfter) return 0;
      const raw = String(retryAfter).trim();
      if (/^\d+$/.test(raw)) return Number(raw) * 1e3;
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? Math.max(0, parsed - Date.now()) : 0;
    }
    async function fetchWithRetry(url, attempt = 0) {
      try {
        // 阶段 3：抓取期间由调度器的限速闸门统一排期（并发泳道共享同一个闸门），
        // 没有闸门时（例如模态框之后的单发请求）才退回旧的 waitRateLimit。
        if (currentRateGate) {
          await currentRateGate.acquire();
        } else {
          await waitRateLimit();
        }
        return await httpGetText(url);
      } catch (error) {
        if (attempt >= RETRY_TIMES || !isRetryableError(error)) {
          throw error;
        }
        const msg = String(error?.message || error || "");
        // P1-11 修复：Retry-After 用 parseRetryAfterMs 解析（旧实现只认纯数字，
        // HTTP-date 形式的响应头被完全忽略），且只在退避处等待一次；
        // 旧代码先 sleep(max(base, retryAfter)) 又把 retryAfter 传进递归再睡一遍，等于白等两倍。
        const retryAfterMatch = msg.match(/retry-after[:=]\s*([^\s,]+)/i);
        const retryAfterMs = retryAfterMatch ? parseRetryAfterMs(retryAfterMatch[1]) : 0;
        const baseBackoff = RATE_LIMIT_MS * Math.pow(2, attempt);
        const backoffMs = Math.max(baseBackoff, retryAfterMs);
        setOverlayStatus(
          `\u8BF7\u6C42\u88AB\u9650\u6D41\uFF0C\u9000\u907F\u91CD\u8BD5\u4E2D\uFF08\u7B2C ${attempt + 1}/${RETRY_TIMES} \u6B21\uFF0C\u7B49\u5F85 ${Math.round(backoffMs / 1000)}s\uFF09...`
        );
        await sleep(backoffMs);
        return fetchWithRetry(url, attempt + 1);
      }
    }
    function cleanInfoLabel(label) {
      return normalizeText(label).replace(/[：:]\s*$/, "").replace(/\s+/g, "").trim();
    }
    function cleanInfoValue(value, label = "") {
      let text = normalizeText(value).replace(/^[:：]\s*/, "").replace(/\s*\/\s*/g, " / ").trim();
      if (label) {
        const escaped = label.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );
        text = text.replace(
          new RegExp(
            `^${escaped}\\s*[:\uFF1A]?\\s*`
          ),
          ""
        ).trim();
      }
      return text;
    }
    function extractInfoMap(doc) {
      const infoEl = qs("#info", doc);
      const infoMap = {};
      if (!infoEl) return infoMap;
      const lines = String(
        infoEl.innerText || infoEl.textContent || ""
      ).split(/\n+/).map((line) => normalizeText(line)).filter(Boolean);
      let currentLabel = "";
      for (const line of lines) {
        const match = line.match(
          /^([^:：]{1,20})\s*[:：]\s*(.*)$/
        );
        if (match) {
          currentLabel = cleanInfoLabel(match[1]);
          const value = cleanInfoValue(
            match[2],
            currentLabel
          );
          if (currentLabel && value) {
            infoMap[currentLabel] = infoMap[currentLabel] ? `${infoMap[currentLabel]} / ${value}` : value;
          } else if (currentLabel && !(currentLabel in infoMap)) {
            infoMap[currentLabel] = "";
          }
        } else if (currentLabel && line) {
          const previous = infoMap[currentLabel] || "";
          infoMap[currentLabel] = previous ? `${previous} ${line}` : line;
        }
      }
      qsa("#info .pl", doc).forEach((pl) => {
        const label = cleanInfoLabel(pl.textContent);
        if (!label) return;
        let value = "";
        if (pl.parentElement && pl.parentElement !== infoEl) {
          value = cleanInfoValue(
            pl.parentElement.textContent.replace(pl.textContent, ""),
            label
          );
        }
        if (!value) {
          const parts = [];
          let node = pl.nextSibling;
          let guard = 0;
          while (node && guard < 30) {
            guard += 1;
            if (node.nodeType === 1 && node.tagName === "BR") {
              break;
            }
            if (node.nodeType === 1 && node.classList?.contains("pl")) {
              break;
            }
            parts.push(
              node.textContent || ""
            );
            node = node.nextSibling;
          }
          value = cleanInfoValue(
            parts.join(" "),
            label
          );
        }
        if (value && !infoMap[label]) {
          infoMap[label] = value;
        }
      });
      return infoMap;
    }
    function getInfoValue(infoMap, labels) {
      for (const label of labels) {
        const key = cleanInfoLabel(label);
        const value = normalizeText(
          infoMap[key] || infoMap[label] || ""
        );
        if (value) return value;
      }
      return "";
    }
    function extractJsonLdObjects(doc) {
      const objects = [];
      qsa(
        'script[type="application/ld+json"]',
        doc
      ).forEach((script) => {
        const raw = script.textContent?.trim();
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            objects.push(...parsed);
          } else {
            objects.push(parsed);
          }
        } catch (_) {
        }
      });
      return objects;
    }
    function extractAuthorFromJsonLd(doc) {
      const objects = extractJsonLdObjects(doc);
      for (const object of objects) {
        const author = object?.author;
        if (!author) continue;
        if (typeof author === "string") {
          return normalizeText(author);
        }
        if (Array.isArray(author)) {
          const text = author.map(
            (entry) => typeof entry === "string" ? entry : entry?.name
          ).filter(Boolean).join(" / ");
          if (normalizeText(text)) {
            return normalizeText(text);
          }
        }
        if (author?.name) {
          return normalizeText(
            author.name
          );
        }
      }
      return "";
    }
    function parseAuthorFromIntro(intro) {
      const text = normalizeText(intro);
      if (!text) return "";
      const parts = text.split(/\s*\/\s*/).map(
        (part) => normalizeText(part)
      ).filter(Boolean);
      const first = parts[0] || "";
      if (!first) return "";
      if (/出版社|出版|发行|\d{4}|ISBN|定价|平装|精装|Paperback|Hardcover/i.test(first)) {
        return "";
      }
      return first;
    }
    function cleanBookAuthor(value) {
      let text = cleanInfoValue(
        value,
        "\u4F5C\u8005"
      );
      text = text.replace(
        /^(作者|作者\/译者|编者|译者|绘者)\s*[:：]?\s*/,
        ""
      ).replace(
        /\s*(出版社|出品方|原作名|译者|出版年|页数|定价|装帧|ISBN)\s*[:：].*$/g,
        ""
      ).replace(
        /\s*\/\s*/g,
        " / "
      ).trim();
      return text;
    }
    function extractBookAuthor(infoMap, doc, item) {
      const fromInfo = getInfoValue(
        infoMap,
        [
          "\u4F5C\u8005",
          "\u4F5C\u8005/\u8BD1\u8005",
          "\u4F5C\u8005\uFF0F\u8BD1\u8005",
          "\u7F16\u8005",
          "\u8457\u8005",
          "\u7ED8\u8005"
        ]
      );
      const cleaned = cleanBookAuthor(fromInfo);
      if (cleaned) return cleaned;
      const jsonLdAuthor = cleanBookAuthor(
        extractAuthorFromJsonLd(doc)
      );
      if (jsonLdAuthor) {
        return jsonLdAuthor;
      }
      const propertyAuthor = cleanBookAuthor(
        qsa(
          '[property="book:author"], [rel="v:author"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean).join(" / ")
      );
      if (propertyAuthor) {
        return propertyAuthor;
      }
      const introAuthor = cleanBookAuthor(
        parseAuthorFromIntro(
          item?.intro || ""
        )
      );
      if (introAuthor) {
        return introAuthor;
      }
      return "";
    }
    function parsePriceNumber(raw) {
      const match = String(raw || "").replace(/,/g, "").match(
        /(\d+(?:\.\d+)?)/
      );
      return match ? Number(match[1]) : 0;
    }
    // P1-13：HTTP 层说明 —— GM_xmlhttpRequest 是唯一可靠的请求通道。
    // 旧实现还留了一份 window.fetch 兜底，但豆瓣不给跨域 CORS，且 User-Agent / Referer
    // 属于 forbidden header（浏览器直接忽略），所以那条路径在线上永远拿不到详情页；
    // 伪装 Chrome/120 的 UA 反而让指纹与真实浏览器不符。这里只保留同站 fetch 的
    // 最小兜底（用于 GM API 缺失的场景），不再伪装 UA。
    function extractBookPublisher(infoMap) {
      return getInfoValue(
        infoMap,
        [
          "\u51FA\u7248\u793E",
          "\u51FA\u7248\u8005",
          "Publisher"
        ]
      );
      // P1-9：抓不到就留空。旧实现回退成下拉项文案「不区分」，
      // 于是"出版社"列里会出现根本不是出版社的脏值，Notion 分组时被当成一个真实分类。
      
    }
    function extractBookPublicationYear(infoMap) {
      return getInfoValue(
        infoMap,
        [
          "\u51FA\u7248\u5E74",
          "\u51FA\u7248\u65E5\u671F",
          "\u51FA\u7248\u65F6\u95F4",
          "Published"
        ]
      ) || null;
    }
    function parseDetailByMedia(media, item, doc) {
      const infoMap = extractInfoMap(doc);
      const rawTitleEl = qs(
        "#wrapper h1 span",
        doc
      ) || qs(
        "h1 span",
        doc
      ) || qs(
        "h1",
        doc
      ) || // 音乐/条目页面备选：尝试从 h1 中的链接文本提取
      qs(
        "h1 a",
        doc
      );
      const rawTitleText = rawTitleEl?.textContent || item.title || "";
      const titleEncoding = detectEncodingIssues(rawTitleText);
      const title = normalizeText(rawTitleText) || item.title;
      const cover = qs(
        "#mainpic img",
        doc
      )?.getAttribute("src") || qs(
        ".nbg img",
        doc
      )?.getAttribute("src") || item.cover || "";
      const doubanRating = normalizeText(
        qs(
          'strong[property="v:average"]',
          doc
        )?.textContent
      ) || normalizeText(
        qs(
          "strong.rating_num",
          doc
        )?.textContent
      ) || "";
      const summary = normalizeText(
        qs(
          "#link-report-intra span.all.hidden",
          doc
        )?.textContent || qs(
          '#link-report span[property="v:summary"]',
          doc
        )?.textContent || qs(
          ".related_info .indent span.all.hidden",
          doc
        )?.textContent || qs(
          ".related_info .indent",
          doc
        )?.textContent
      ) || "";
      let creators = "";
      let author = "";
      let countryOrRegion = "";
      let dateText = "";
      let year = "";
      let publisherOrStudio = "";
      let publisher = "";
      let identifier = "";
      let isbn = "";
      let price = "";
      let priceValue = "";
      let genre = "";
      let binding = "";
      let edition = "";
      if (media === "book") {
        author = extractBookAuthor(
          infoMap,
          doc,
          item
        );
        creators = author;
        countryOrRegion = "";
        dateText = extractBookPublicationYear(
          infoMap
        ) || "";
        year = (dateText.match(/\d{4}/) || [""])[0];
        publisher = extractBookPublisher(
          infoMap
        );
        publisherOrStudio = publisher;
        identifier = getInfoValue(
          infoMap,
          [
            "ISBN",
            "isbn"
          ]
        );
        isbn = identifier;
        price = getInfoValue(
          infoMap,
          [
            "\u5B9A\u4EF7",
            "\u4EF7\u683C",
            "Price"
          ]
        );
        priceValue = String(
          parsePriceNumber(price) || ""
        );
        binding = getInfoValue(
          infoMap,
          [
            "\u88C5\u5E27",
            "Binding"
          ]
        ); // P1-9：同上，装帧抓不到时留空而不是写「不区分」
        edition = getInfoValue(
          infoMap,
          [
            "\u7248\u6B21",
            "Edition"
          ]
        );
        genre = "";
      }
      if (media === "movie") {
        const genres = qsa(
          '[property="v:genre"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean);
        const releaseDates = qsa(
          '[property="v:initialReleaseDate"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean);
        const yearText = normalizeText(
          qs(
            "#content h1 .year",
            doc
          )?.textContent
        ).replace(
          /[()]/g,
          ""
        ) || "";
        creators = getInfoValue(
          infoMap,
          ["\u5BFC\u6F14"]
        ) || item.intro || "";
        countryOrRegion = getInfoValue(
          infoMap,
          [
            "\u5236\u7247\u56FD\u5BB6/\u5730\u533A",
            "\u56FD\u5BB6/\u5730\u533A"
          ]
        );
        dateText = releaseDates.join(" / ") || yearText || "";
        year = (yearText.match(/\d{4}/) || [""])[0] || (dateText.match(/\d{4}/) || [""])[0];
        publisherOrStudio = countryOrRegion;
        identifier = getInfoValue(
          infoMap,
          ["IMDb"]
        );
        genre = genres.join(" / ");
      }
      if (media === "music") {
        creators = getInfoValue(
          infoMap,
          [
            "\u8868\u6F14\u8005",
            "\u827A\u672F\u5BB6",
            "\u4F5C\u8005"
          ]
        ) || item.intro || "";
        // P1-17：旧实现把「介质」当国家/地区，导出里该列会变成 "CD"/"磁带"。
        countryOrRegion = getInfoValue(
          infoMap,
          [
            "\u5531\u7247\u5730\u533A",
            "\u53D1\u884C\u5730\u533A",
            "\u56FD\u5BB6/\u5730\u533A",
            "\u5236\u7247\u56FD\u5BB6/\u5730\u533A"
          ]
        );
        dateText = getInfoValue(
          infoMap,
          [
            "\u53D1\u884C\u65F6\u95F4",
            "\u51FA\u7248\u65F6\u95F4"
          ]
        );
        year = (dateText.match(/\d{4}/) || [""])[0];
        publisherOrStudio = getInfoValue(
          infoMap,
          [
            "\u51FA\u7248\u8005",
            "\u5382\u724C",
            "\u53D1\u884C\u8005"
          ]
        );
        identifier = getInfoValue(
          infoMap,
          [
            "\u6761\u5F62\u7801",
            "ISBN"
          ]
        );
        price = getInfoValue(
          infoMap,
          [
            "\u5B9A\u4EF7",
            "\u4EF7\u683C"
          ]
        );
        genre = getInfoValue(
          infoMap,
          ["\u6D41\u6D3E"]
        );
      }
      return {
        ...item,
        title,
        cover,
        doubanRating,
        summary,
        creators: normalizeText(creators),
        author: normalizeText(author),
        countryOrRegion: normalizeText(
          countryOrRegion
        ),
        dateText: normalizeText(dateText),
        year: normalizeText(year),
        publisherOrStudio: normalizeText(
          publisherOrStudio
        ),
        publisher: normalizeText(publisher),
        identifier: normalizeText(identifier),
        isbn: normalizeText(isbn),
        price: normalizeText(price),
        priceValue: normalizeText(priceValue),
        genre: normalizeText(genre),
        binding: normalizeText(binding),
        edition: normalizeText(edition),
        rawInfo: infoMap,
        fetchStatus: "ok",
        fetchError: "",
        encodingStatus: titleEncoding.hasIssues ? "suspected-mojibake" : "ok"
      };
    }
    async function enrichItem(item) {
      const html = await fetchWithRetry(
        item.link
      );
      const doc = new DOMParser().parseFromString(
        html,
        "text/html"
      );
      if (isBlockedResponse(doc)) {
        throw new Error(
          "\u8C46\u74E3\u8981\u6C42\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\uFF1B\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D"
        );
      }
      const media = resolveItemMediaType(item);
      let parsed;
      // P0-2 修复：旧代码判断 item.media === "note"，而日记条目（parseNoteItems）
      // 只写 mediaType 不写 media，于是日记永远走书影音分支，
      // parseNoteDetail / elementToMarkdown / 图片 / 标签 / 发布时间一行都没执行。
      // 现在 media 是真源（note-parser 已补齐），分派也统一走 resolveItemMediaType。
      if (media === "note") {
        parsed = parseNoteDetail(
          doc,
          item
        );
      } else {
        parsed = parseDetailByMedia(
          media,
          item,
          doc
        );
      }
      if (!parsed || typeof parsed !== "object") {
        throw new Error(
          `\u8BE6\u60C5\u9875\u89E3\u6790\u5668\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C\uFF1A${media}:${item.subjectId || item.link}`
        );
      }
      if (media !== "note" && (!parsed.title || String(parsed.title).trim() === "")) {
        throw new Error(
          `\u8BE6\u60C5\u9875\u6807\u9898\u4E3A\u7A7A\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\uFF1A${media}:${item.subjectId || item.link}`
        );
      }
      // 解析器自己判定为 failed 时（例如日记正文容器缺失）必须保留失败状态，
      // 旧代码在这里无条件写 completed，属于"静默丢数据"的帮凶。
      if (parsed.fetchStatus === "failed") {
        return {
          ...parsed,
          media,
          fetchStatus: "failed",
          fetchError: String(parsed.fetchError || "\u8BE6\u60C5\u9875\u7ED3\u6784\u4E0D\u5B8C\u6574")
        };
      }
      return {
        ...parsed,
        media,
        mediaType: media,
        fetchStatus: "completed",
        fetchError: "",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
    }
    // 被风控/需要登录时的熔断标记（P1-12）：一旦置位，剩余条目不再发起请求，
    // 但已抓到的数据照常导出，进度也已落盘，用户处理后可以从断点继续。
    let blockedSignal = null;

    // ============================================================
    // 详情页补抓（阶段 3 重写：并发 + 限速闸门 + 可取消 + 熔断停发）
    //
    // 旧实现是一条串行 for 循环，每轮额外 `await sleep(RATE_LIMIT_MS)`：
    //   1000 条 ≈ (限速 2s + 往返 + 收尾 sleep 2s) × 1000 ≈ 60 min，且中途无法停下 ——
    //   用户只能关页面，靠断点存档补救。
    // 现在由 src/fetch-scheduler.mjs 负责调度，本函数只管三件事：
    //   1. 把 enrichItem 交给泳道（错误原样抛出，由调度器记为 failed）；
    //   2. 命中风控 → 置 blockedSignal，调度器下一轮检查时立刻停发（不再像旧代码那样把剩下的全打一遍）；
    //   3. checkpoint 写入串行化（并发泳道同时"读 state → 合并 → 写回"会整档互相覆盖，见 createSerializedTask）。
    // ============================================================
    async function enrichItemsWithScheduler(items, onCheckpoint) {
      const gate =
        currentRateGate ||
        createRateGate({
          minStartIntervalMs: RATE_LIMIT_MS,
          jitterRatio: DETAIL_JITTER_RATIO,
        });
      const token = runToken || createCancellationToken();
      const progress = createProgress(items.length);
      fetchProgress = progress;
      const settled = [];
      const checkpoint = createCheckpointPolicy({
        itemInterval: CHECKPOINT_ITEM_INTERVAL,
        timeIntervalMs: CHECKPOINT_TIME_INTERVAL_MS,
      });
      // 并发泳道会交错触发存档 → 串行化 + 合并相邻写
      const writeTask = createSerializedTask(async (snapshot) => {
        if (typeof onCheckpoint === "function") {
          await onCheckpoint(snapshot || []);
        }
      });
      const flushCheckpoint = async (force) => {
        if (!onCheckpoint) return;
        if (!force && !checkpoint.shouldWrite(settled.length)) return;
        checkpoint.markWritten(settled.length);
        await writeTask.run(settled.slice());
      };
      const renderStatus = (lastTitle) => {
        const snap = progress.snapshot();
        const eta = snap.etaMs > 0 ? `\u9884\u8BA1\u5269\u4F59\uFF1A${Math.max(1, Math.round(snap.etaMs / 1000))}s\n` : "";
        setOverlayStatus(
          `\u6B63\u5728\u6293\u53D6\u8BE6\u60C5\u9875\u2026\uFF08\u5E76\u53D1 ${DETAIL_CONCURRENCY}\uFF09\n` +
            `\u672C\u9875\u8FDB\u5EA6\uFF1A${snap.done}/${snap.total}\uFF08${snap.percent}%\uFF09\n` +
            eta +
            `\u6210\u529F ${snap.succeeded} / \u5931\u8D25 ${snap.failed}\n` +
            `\u6700\u8FD1\uFF1A${lastTitle || "-"}`
        );
      };
      renderStatus("");
      const { results, stats } = await runPool({
        items,
        worker: async (item) => {
          try {
            const out = await enrichItem(item);
            settled.push(out);
            await flushCheckpoint(false);
            return out;
          } catch (error) {
            if (isBlockedError(error)) {
              // P1-12：登录/验证/限流属于"再打也没用"的信号
              blockedSignal = String(error?.message || error || "blocked");
              await flushCheckpoint(true);
            }
            settled.push({
              ...item,
              fetchStatus: "failed",
              fetchError: String(error?.message || error || "unknown error"),
            });
            await flushCheckpoint(false);
            throw error;
          }
        },
        concurrency: DETAIL_CONCURRENCY,
        rateGate: gate,
        token,
        isBlocked: () => Boolean(blockedSignal),
        blockedReason: () => blockedSignal || "blocked",
        shouldSkip: (item) => item.fetchStatus === "completed",
        onDispatch: ({ item }) => {
          renderStatus(truncateForStatus(item.title || item.subjectId));
        },
        // 进度计数交给调度器的 settle 回调：状态由调度器判定，
        // worker 自己猜（成功/失败/未派发）一定会和实际结果漂移。
        onItemSettled: (result) => {
          progress.tick(result.status);
        },
      });
      // 收尾强制落盘一次，保证"关掉页面也不丢已完成的部分"
      await flushCheckpoint(true);
      const enriched = poolResultsToItems(results, {
        failedTransformer: (base, r) => ({
          ...base,
          fetchAttempts: (r.item.fetchAttempts || 0) + 1,
          updatedAt: new Date().toISOString(),
        }),
        notStartedError: (r) =>
          token.cancelled
            ? `\u5DF2\u53D6\u6D88\u672C\u8F6E\uFF0C\u672A\u5C1D\u8BD5\u6293\u53D6\uFF1A${token.reason}`
            : `\u5DF2\u89E6\u53D1\u98CE\u63A7\u7194\u65AD\uFF0C\u672A\u5C1D\u8BD5\u6293\u53D6\uFF1A${r.reason || blockedSignal}`,
      });
      fetchProgress = null;
      return { enriched, blocked: blockedSignal, cancelled: token.cancelled, stats };
    }
    function truncateForStatus(value, max = 40) {
      const text = normalizeText(String(value || ""));
      if (!text) return "-";
      const chars = Array.from(text);
      return chars.length > max ? `${chars.slice(0, max).join("")}\u2026` : text;
    }
    const enrichItemsSequentially = enrichItemsWithScheduler;
    function getRawNextPageHref() {
      const selectors = [
        ".paginator span.next a",
        ".paginator .next a",
        "span.next a",
        "a.next",
        ".next a"
      ];
      for (const selector of selectors) {
        const anchor = qs(selector);
        if (anchor && anchor.getAttribute("href")) {
          return anchor.getAttribute("href");
        }
      }
      return "";
    }
    function buildNextPageUrl(nextHref, runId, media, mode, format, sourceId) {
      const nextUrl = new URL(
        nextHref,
        location.href
      );
      applyExportParams(nextUrl, { sourceId, media, mode, format, runId });
      return nextUrl.toString();
    }
    function getNextPageUrl(runId, media, mode, format, sourceId) {
      const nextHref = getRawNextPageHref();
      if (!nextHref) {
        return "";
      }
      return buildNextPageUrl(
        nextHref,
        runId,
        media,
        mode,
        format,
        sourceId
      );
    }
    function createBlobUrl(content, mimeType) {
      objectUrlSeq += 1;
      const blob = new Blob(
        [content],
        {
          type: mimeType
        }
      );
      const url = URL.createObjectURL(
        blob
      );
      registerObjectUrl(url);
      return url;
    }
    function triggerDownload(url, fileName) {
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = url;
      a.download = fileName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats) {
      const validation = validateSelectedFields(selectedFields);
      if (!validation.valid) {
        throw new Error(validation.error);
      }

      if (!selectedFormats || selectedFormats.size === 0) {
        throw new Error("至少需要选择一个导出格式，请勾选要生成的文件格式。");
      }

      // 仅构造被选中的格式，未选中的格式不创建 Blob、data URL 或额外大型字符串
      const pureDownloads = createDownloadsPure(
        items,
        selectedMedia,
        mode,
        selectedFields,
        selectedFormats
      );

      const datePart = (/* @__PURE__ */ new Date()).toISOString().split("T")[0].replaceAll("-", "");
      const base = `douban-${selectedMedia}-${mode}-${datePart}`;

      const downloads = {};

      if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET) && pureDownloads.spreadsheet) {
        downloads.spreadsheet = {
          fileName: `${base}.csv`,
          url: createBlobUrl(
            pureDownloads.spreadsheet.content,
            "text/csv;charset=utf-8;"
          ),
        };
      }

      if (selectedFormats.has(EXPORT_FORMATS.NOTION) && pureDownloads.notion) {
        downloads.notion = {
          fileName: `${base}.notion.csv`,
          url: createBlobUrl(
            pureDownloads.notion.content,
            "text/csv;charset=utf-8;"
          ),
        };
      }

      if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN) && pureDownloads.obsidian) {
        // bundle 存在（>1 篇）时优先给**一个 zip**：
        // 逐篇下载在 100 篇的日记上要发 100 次请求、耗 80 秒，还会被
        // 浏览器的"该网站想要下载多个文件"拦下来 —— 用户根本不知道少了什么。
        const bundle = pureDownloads.obsidian.bundle;
        const looseFiles = pureDownloads.obsidian.files || [];
        if (bundle) {
          // 多篇 → 只有一个交付物（zip）。
          // 旧实现在这里**照样**给每篇 .md 建一个 Blob URL：100 篇就是 100 个
          // 活引用、100 份整篇文本的内存，而一个都不会被点。
          // E2E 现在统计 URL 创建次数（不是下载次数），所以这种"顺手多建"会被抓。
          downloads.obsidian = {
            bundle: {
              fileName: bundle.fileName,
              url: createBlobUrl(bundle.content, "application/zip"),
            },
            files: [],
            fileCount: looseFiles.length,
            count: pureDownloads.obsidian.count || looseFiles.length,
          };
        } else {
          // 单篇 → 直接下载那个 .md，不套 zip（用户拿到就能用，多一层解压是负体验）
          downloads.obsidian = {
            bundle: null,
            files: looseFiles.map((f) => ({
              fileName: f.fileName,
              url: createBlobUrl(f.content, "text/markdown;charset=utf-8;"),
            })),
            fileCount: looseFiles.length,
            count: pureDownloads.obsidian.count || looseFiles.length,
          };
        }
      }

      if (selectedFormats.has(EXPORT_FORMATS.DOCX) && pureDownloads.docx) {
        // content 是 Uint8Array：必须原样进 Blob，不能走字符串（否则 Word 报"文件已损坏"）
        downloads.docx = {
          fileName: pureDownloads.docx.fileName,
          url: createBlobUrl(pureDownloads.docx.content, pureDownloads.docx.mimeType),
          stats: pureDownloads.docx.stats,
        };
      }

      if (selectedFormats.has(EXPORT_FORMATS.JSON) && pureDownloads.json) {
        downloads.json = {
          fileName: `${base}.json`,
          url: createBlobUrl(
            pureDownloads.json.content,
            "application/json;charset=utf-8;"
          ),
        };
      }

      if (selectedFormats.has(EXPORT_FORMATS.XLSX) && pureDownloads.xlsx) {
        downloads.xlsx = {
          fileName: `${base}.xlsx`,
          url: createBlobUrl(pureDownloads.xlsx.content, XLSX_MIME_TYPE),
        };
      }

      return downloads;
    }
    function collectFieldOptions(selectedMedia) {
      const options = FIELD_SCHEMA.map((f) => ({
        key: f.id,
        label: f.label,
        required: f.requiredForNotion
      }));
      // 日记导出必须能勾"正文 / 标签 / 发布时间"这几列。
      // 漏掉这一步的后果很隐蔽：表头过滤是 selectedFields.has(id)，
      // 对话框里没有这个 id ⇒ 永远勾不上 ⇒ 新增的正文列在真实流程里被静默过滤掉，
      // 单元测试（selectedFields=null）全绿而线上等于没修。
      if (selectedMedia === "broadcast") {
        // 与日记同样的教训：对话框里没有这个 id ⇒ 永远勾不上 ⇒ 广播正文列
        // 在真实流程里被表头过滤静默吃掉，而单测（selectedFields=null）全绿。
        BROADCAST_FIELD_SCHEMA.forEach((f) => {
          options.push({
            key: f.id,
            label: `${f.label}（广播）`,
            required: f.id === "bodyMarkdown",
          });
        });
      }
      if (selectedMedia === "note") {
        NOTE_FIELD_SCHEMA.forEach((f) => {
          options.push({
            key: f.id,
            label: `${f.label}\uFF08\u65E5\u8BB0\uFF09`,
            required: f.id === "bodyMarkdown",
          });
        });
      }
      return options;
    }
    // ============================================================
    // 三个模态框（阶段 5-a：收敛到 src/dialog.mjs）
    //
    // 旧版是三段各 ~70 行的手写 DOM，问题都在这几点（P2-14）：
    //   无 role/aria、Tab 会跑到对话框背后、ESC 无效、
    //   遮罩点击的含义不一致（字段框=取消，恢复框=恢复，后者误点等于白等一小时）、
    //   没有全选/反选，勾 30 个字段要点 30 次；每次导出都要重新勾一遍。
    // 现在统一由 openDialog() 提供语义与焦点行为，本层只负责"选完之后怎么办"。
    // ============================================================
    // 选错格式的代价是"导出来的东西用不上"，所以把每种格式的适用场景直接写进对话框。
    const FORMAT_HINT =
      "\u9009\u62E9\u53C2\u8003\uFF1A\u65E5\u8BB0\u8981\u6253\u5370/\u53D1\u7ED9\u522B\u4EBA \u2192 Word\uFF1B\u8981\u5165\u77E5\u8BC6\u5E93 \u2192 Markdown\uFF1B\u8981\u7B5B\u9009\u7EDF\u8BA1 \u2192 CSV / XLSX / Notion\uFF1B\u8981\u957F\u671F\u5907\u4EFD \u2192 JSON\u3002";
    const FORMAT_OPTIONS = [
      { key: EXPORT_FORMATS.SPREADSHEET, label: "\u901A\u7528\u8868\u683C CSV" },
      { key: EXPORT_FORMATS.NOTION, label: "Notion CSV" },
      { key: EXPORT_FORMATS.OBSIDIAN, label: "Obsidian Markdown" },
      { key: EXPORT_FORMATS.XLSX, label: "Excel XLSX" },
      { key: EXPORT_FORMATS.DOCX, label: "Word \u6587\u6863 DOCX" },
      { key: EXPORT_FORMATS.JSON, label: "\u539F\u59CB JSON \u5907\u4EFD" },
    ];
    function prefStorage() {
      // 偏好读写失败不影响导出（createSelectionMemory 内部已吞异常）
      return typeof localStorage === "undefined" ? null : localStorage;
    }
    function promptFieldSelection(selectedMedia) {
      return new Promise((resolve) => {
        const options = collectFieldOptions(selectedMedia);
        const allIds = options.map((o) => o.key);
        const requiredIds = options.filter((o) => o.required).map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FIELD_PREF_KEY,
          schemaVersion: FIELD_PREF_VERSION,
          requiredIds,
        });
        const remembered = memory.load(allIds);
        const group = createCheckboxList(document, {
          options,
          // 无记忆时 null → 组件默认全选（保持旧行为：第一次导出就是全列）
          checked: remembered.ok ? remembered.values : null,
        });
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = remembered.ok
          ? "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u5B57\u6BB5\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002"
          : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002";
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B57\u6BB5",
          description:
            "\u53D6\u6D88\u52FE\u9009\u4E0D\u9700\u8981\u7684\u5B57\u6BB5\uFF0C\u53EF\u8BA9\u5BFC\u51FA\u7684 CSV \u66F4\u7B80\u6D01\u3002\u5E26 \u201C\u5FC5\u9709\u201D \u6807\u8BB0\u7684\u5B57\u6BB5\uFF08\u5982\u6807\u9898/Name\uFF09\u4E0D\u53EF\u53D6\u6D88\uFF0C\u5426\u5219 Notion \u5BFC\u5165\u4F1A\u7F3A\u5C11\u5173\u952E\u5217\u3002",
          contentNodes: [notice, group.container],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88\u5BFC\u51FA", kind: "secondary" },
            { value: "ok", label: "\u786E\u8BA4\u5BFC\u51FA", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const selected = new Set(group.selectedValues());
            if (selected.size === 0) {
              resolve(null);
              return;
            }
            memory.save([...selected]);
            resolve(selected);
          },
        });
      });
    }
    function promptFormatSelection(explicitFormat, options = {}) {
      return new Promise((resolve) => {
        const allKeys = FORMAT_OPTIONS.map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FORMAT_PREF_KEY,
          // 格式偏好独立计版本：加一种格式（如 docx）不该把用户的字段勾选一起作废
          schemaVersion: FORMAT_PREF_VERSION,
        });
        const remembered = memory.load(allKeys);
        // 旧版在这个 key 里写过裸数组/逗号串/单字符串/已改名的格式值。
        // 只认 v2 结构的话，升级后用户会发现"我上次只勾 Notion，这次又变成全勾了"。
        let legacy = [];
        if (!remembered.ok && remembered.reason !== "no-storage") {
          try {
            const raw = prefStorage() && prefStorage().getItem(FORMAT_PREF_KEY);
            legacy = normalizeLegacyFormatSelection(raw, allKeys, FORMAT_VALUE_ALIASES);
          } catch (_) {
            legacy = [];
          }
        }
        // 面板下拉传进来的值是**用户本次的明确意图**，优先级高于历史。
        // 旧实现反过来（有历史就无条件用历史）：选「只导出 Notion CSV」却按上次记录
        // 勾上 6 个格式，等于"点一个格式结果下了一堆文件"。
        // 例外：面板的 "all" 是下拉框的**初始默认值**（多数人根本没碰过它），
        // 把它当成明确意图会让"记住上次格式"永远失效 —— 所以 all 不覆盖历史，
        // 但提示语必须说清楚现在勾的是上次的集合（并给「全选」入口，见下面的 toolbar）。
        const panelChoice = explicitFormat === EXPORT_FORMATS.ALL ? null : explicitFormat;
        const resolved = resolveFormatSelection({
          allKeys,
          explicit: panelChoice,
          remembered: remembered.ok ? remembered.values : null,
          legacy,
          defaults: () => (explicitFormat === EXPORT_FORMATS.ALL ? new Set(allKeys) : new Set(allKeys)),
        });
        const initial = resolved.values;
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent =
          resolved.source === "explicit"
            ? `\u5DF2\u6309\u4F60\u5728\u9762\u677F\u91CC\u7684\u9009\u62E9\uFF1A${labelForFormat(explicitFormat)}\u3002\u8FD9\u91CC\u53EF\u4EE5\u518D\u52A0\u5176\u4ED6\u683C\u5F0F\u3002`
            : resolved.source === "history"
            ? explicitFormat === EXPORT_FORMATS.ALL
              ? `\u9762\u677F\u9009\u4E86\u300C\u5168\u90E8\u5BFC\u51FA\u300D\uFF0C\u4F46\u6CBF\u7528\u4E0A\u6B21\u8BB0\u5F55\u7684 ${resolved.values.size} \u9879\uFF1B\u9700\u8981\u5168\u90E8\u8BF7\u70B9\u300C\u5168\u9009\u300D\u3002`
              : "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u683C\u5F0F\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002"
            : resolved.source === "legacy"
            ? "\u5DF2\u4ECE\u65E7\u7248\u8BB0\u5F55\u6062\u590D\u683C\u5F0F\u9009\u62E9\uFF08\u65B0\u7248\u683C\u5F0F\u5217\u8868\u5DF2\u66F4\u65B0\uFF0C\u65E0\u6548\u9879\u5DF2\u5FFD\u7565\uFF09\u3002"
            : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002";
        const group = createCheckboxList(document, {
          options: FORMAT_OPTIONS,
          checked: [...initial],
          // 开「全选/反选」工具条：面板选了「全部导出」而这里按记忆只勾了一部分时，
          // 用户可以一键补齐，而不是逐个点。
          showToolbar: true,
        });
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u6587\u4EF6\u683C\u5F0F",
          description:
            FORMAT_HINT + " \u53EF\u591A\u9009\uFF1B\u53EA\u52FE\u4E00\u79CD\u4E5F\u80FD\u6B63\u5E38\u5BFC\u51FA\u3002",
          contentNodes: [notice, group.container],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88\u5BFC\u51FA", kind: "secondary" },
            { value: "ok", label: "\u786E\u8BA4\u5BFC\u51FA", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            // selectedValues() 只反映**当前勾选项**：用户在本次取消勾选的格式
            // 不会被历史重新塞回来（旧实现里 initial 来自历史，用户清空后又被 save 回去，
            // 表现是"勾不掉"）。
            const selected = new Set(group.selectedValues());
            if (selected.size === 0) {
              // 一个都没勾 = 没有可生成的文件，按"取消"处理并给状态提示
              setOverlayStatus("\u672A\u9009\u62E9\u4EFB\u4F55\u683C\u5F0F\uFF0C\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
              resolve(null);
              return;
            }
            memory.save([...selected]);
            resolve(selected);
          },
        });
      });
    }
    function promptResumeOrRestart(state) {
      return new Promise((resolve) => {
        const completedCount = state.items.filter((item) => item.fetchStatus === "completed").length;
        const failedCount = state.items.filter((item) => item.fetchStatus === "failed").length;
        const pendingCount = state.items.filter((item) => item.fetchStatus === "pending").length;
        const totalCount = state.items.length;
        openDialog(document, {
          title: "\u68C0\u6D4B\u5230\u5DF2\u6709\u672A\u5B8C\u6210\u7684\u5BFC\u51FA\u4EFB\u52A1",
          description: `\u5DF2\u6709 ${totalCount} \u6761\u6761\u76EE\uFF08\u5DF2\u5B8C\u6210 ${completedCount}\uFF0C\u5931\u8D25 ${failedCount}\uFF0C\u672A\u6293\u53D6 ${pendingCount}\uFF09\u3002\n\u300C\u6062\u590D\u300D\u53EA\u8865\u6293\u672A\u5B8C\u6210\u7684\u90E8\u5206\uFF1B\u300C\u91CD\u65B0\u5F00\u59CB\u300D\u4F1A\u6E05\u6389\u5168\u90E8\u8FDB\u5EA6\u91CD\u65B0\u6293\u3002`,
          // 遮罩点击与 ESC 一律按"取消"处理：误点继续抓取 = 白跑一小时，比误点取消危险得多
          backdrop: "none",
          contentNodes: [],
          actions: [
            { value: "cancel", label: "\u5148\u4E0D\u5BFC\u51FA", kind: "secondary" },
            { value: "restart", label: "\u91CD\u65B0\u5F00\u59CB", kind: "secondary" },
            { value: "resume", label: "\u6062\u590D\u5BFC\u51FA", kind: "primary" },
          ],
          onClose: (reason, action) => {
            const value = action && action.value;
            resolve(value === "restart" ? "restart" : value === "resume" ? "resume" : null);
          },
        });
      });
    }
    async function exportAll(sourceId, selectedMedia, mode, state, format, options) {
      // 阶段 3 新发现（P1-19）：风控 / 用户取消时也会走到这里，
      // 而旧代码结尾无条件 clearState() —— 等于把"可从断点继续"的承诺当场吃掉：
      // 剩下的条目还是 pending，存档却没了，下次进来只能从第 0 页重抓。
      // 所以 partial（本轮没抓完）时必须保留存档，并在状态里说明怎么续。
      const partial = Boolean(options && options.keepState);
      const items = state.items;
      setOverlayStatus(
        `\u51C6\u5907\u5BFC\u51FA...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u603B\u6761\u76EE\u6570\uFF1A${items.length}`
      );
      if (!items.length) {
        alert(
          "\u5F53\u524D\u9875\u6761\u76EE\u672A\u88AB\u8BC6\u522B\u3002\u8BF7\u91CD\u65B0\u4ECE\u7B2C\u4E00\u9875\u5BFC\u51FA\uFF0C\u6216\u628A\u9875\u9762\u7ED3\u6784\u622A\u56FE\u53D1\u7ED9\u6211\u7EE7\u7EED\u9002\u914D\u3002"
        );
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
        return;
      }
      const selectedFields = await promptFieldSelection(selectedMedia);
      if (selectedFields === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      const selectedFormats = await promptFormatSelection(format);
      if (selectedFormats === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      let downloads;
      try {
        downloads = createDownloads(
          items,
          selectedMedia,
          mode,
          selectedFields,
          selectedFormats
        );
      } catch (error) {
        setOverlayStatus(
          `\u5BFC\u51FA\u88AB\u963B\u6B62\uFF1A${String(error?.message || error)}`
        );
        alert(
          String(error?.message || error)
        );
        return;
      }
      const downloadOrder = [
        EXPORT_FORMATS.SPREADSHEET,
        EXPORT_FORMATS.NOTION,
        EXPORT_FORMATS.XLSX,
        EXPORT_FORMATS.DOCX,
        EXPORT_FORMATS.OBSIDIAN,
        EXPORT_FORMATS.JSON
      ];
      // P0-1 修复：createDownloads 只为"被勾选的格式"建对象（这是第十轮的优化），
      // 旧代码却无条件访问 downloads.spreadsheet / notion / obsidian / xlsx / json，
      // 于是"只勾一种格式"（README 主打的用法）必定 TypeError: Cannot read properties of
      // undefined —— 文件已下载，但崩在渲染阶段，导致 clearState 走不到、断点残留。
      // 现在：只遍历被勾选且真实存在的格式，重下载按钮按实际产物动态生成。
      const delivered = [];
      let downloadError = null;
      try {
        for (const fmt of downloadOrder) {
          if (!selectedFormats.has(fmt)) continue;
          const entry = downloads[fmt];
          if (!entry) continue;
          if (fmt === EXPORT_FORMATS.OBSIDIAN) {
            if (entry.bundle && entry.bundle.url) {
              triggerDownload(entry.bundle.url, entry.bundle.fileName);
              delivered.push({
                format: fmt,
                fileName: entry.bundle.fileName,
                url: entry.bundle.url,
                note: `${entry.count || entry.fileCount || 0} \u7BC7\u5DF2\u6253\u5305`,
              });
              releaseObjectUrl(entry.bundle.url, OBJECT_URL_RELEASE_GRACE_MS);
              await sleep(600);
              continue;
            }
            const obsidianFiles = entry.files || [];
            for (const file of obsidianFiles) {
              if (!file || !file.url) continue;
              triggerDownload(file.url, file.fileName);
              delivered.push({ format: fmt, fileName: file.fileName, url: file.url });
              releaseObjectUrl(file.url, OBJECT_URL_RELEASE_GRACE_MS);
              // 只有一篇时这里不会循环多次；多篇且无 zip 是异常兜底路径
              await sleep(400);
            }
            continue;
          }
          if (!entry.url) continue;
          triggerDownload(entry.url, entry.fileName);
          delivered.push({ format: fmt, fileName: entry.fileName, url: entry.url });
          releaseObjectUrl(entry.url, OBJECT_URL_RELEASE_GRACE_MS);
          await sleep(1200);
        }
      } catch (error) {
        downloadError = error;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u4E0B\u8F7D\u89E6\u53D1\u5F02\u5E38\uFF1A",
          error
        );
      }
      const failedCount = items.filter((item) => item && item.fetchStatus === "failed").length;
      setOverlayStatus(
        `\u5BFC\u51FA\u5B8C\u6210\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u539F\u59CB\u6761\u76EE\u6570\uFF1A${items.length}${failedCount ? `\uFF08\u5176\u4E2D ${failedCount} \u6761\u6293\u53D6\u5931\u8D25\uFF0C\u53EF\u4ECE\u65AD\u70B9\u7EE7\u7EED\uFF09` : ""}
\u751F\u6210\u6587\u4EF6\u6570\uFF1A${delivered.length}${storageNotice ? "\n" + storageNotice : ""}`
      );
      // 完成态也要说明"为什么到这里就停了"：早停（时间范围下界）与翻到底
      // 对用户的含义完全不同，只写"导出完成"会让人以为拿到了整条时间线。
      if (!partial && options && options.reason) {
        setOverlayStatus(
          `${readOverlayStatus()}\n说明：${options.reason}`
        );
      }
      let renderError = null;
      try {
        renderRedownloadLinks(delivered);
      } catch (error) {
        renderError = error;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u91CD\u4E0B\u8F7D\u5165\u53E3\u6E32\u67D3\u5F02\u5E38\uFF1A",
          error
        );
      }
      // 完整导出：进度已落盘，断点存档不再需要 → 清理，避免下次进入误弹"恢复/重新开始"。
      // 部分导出（风控/取消）：保留存档，pending 条目留待下轮续抓。
      if (partial) {
        const pendingCount = items.filter(
          (item) => item && (item.fetchStatus === "pending" || item.fetchStatus === "failed")
        ).length;
        setOverlayStatus(
          `\u5DF2\u5BFC\u51FA\u672C\u8F6E\u5B8C\u6210\u7684 ${items.length - pendingCount} \u6761\uFF08\u5171 ${items.length} \u6761\uFF09\u3002\n` +
            `\u672C\u8F6E\u672A\u6293\u5B8C\uFF0C\u5B58\u6863\u5DF2\u4FDD\u7559\uFF1A\u4E0B\u6B21\u6253\u5F00\u540C\u4E00\u9875\u9762\u70B9\u51FB\u5BFC\u51FA\u5373\u53EF\u7EED\u6293\u3002\n` +
            (options.reason ? `\u539F\u56E0\uFF1A${options.reason}\n` : "") +
            (storageNotice ? `${storageNotice}` : "")
        );
      } else {
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
      }
      if (renderError || downloadError) {
        const reason = String((downloadError || renderError)?.message || downloadError || renderError);
        setOverlayStatus(
          `\u6587\u4EF6\u5DF2\u751F\u6210 ${delivered.length} \u4E2A\uFF0C\u4F46\u9875\u9762\u4EA4\u4E92\u51FA\u9519\uFF1A${reason}
\u53EF\u4EE5\u76F4\u63A5\u5728\u6D4F\u89C8\u5668\u4E0B\u8F7D\u5217\u8868\u91CC\u67E5\u770B\u6587\u4EF6\u3002`
        );
      }
    }
    // ============================================================
    // 广播（动态）导出流程
    //
    // 为什么独立成一条流程：广播列表页**自带全文**，不需要像书影音那样
    // 逐条补抓详情页。所以这里没有 fetch 池、没有第二套并发闸门 ——
    // 翻页沿用既有的"每页一次导航 + localStorage 断点存档"模型
    // （与日记/书影音完全一致），复用 loadState/saveState/visitedStarts/
    // promptResumeOrRestart/exportAll/renderCancelButton。
    //
    // 三个安全阀（任务书第 6/7/10 条）：
    //   1. 页面类型先判定再解析：登录墙 / 改版 / 真空列表是三种不同结论，
    //      绝不能把登录墙说成"你没有广播"（那会让用户以为数据没了）。
    //   2. 早停只看证据：必须连续 2 页每条都有可解析时间且都早于起始日期，
    //      判定唯一入口是 src/time-filter.mjs 的 decideStopPaging()。
    //   3. 时间筛选作用在数据层：交给导出构造器的数组已经筛过，
    //      六种格式不可能出现"只有某一种漏了筛"。
    // ============================================================
    function resolveBroadcastFilterSpec(payload, state) {
      // URL 上的范围参数优先（每次点按钮/翻页都会带），
      // 缺省时回退到存档里记过的范围（resume 场景：老存档 + 手敲链接不带参数）。
      const fromUrl = readTimeFilterParams(new URLSearchParams(location.search));
      const spec = fromUrl || (state && state.broadcast && state.broadcast.filter) || { mode: TIME_FILTER_MODES.ALL };
      return spec;
    }
    function broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec) {
      const nextHref = getRawNextPageHref();
      if (!nextHref) return "";
      const url = new URL(nextHref, location.href);
      applyExportParams(url, { sourceId, media: selectedMedia, mode, format, runId: state.runId });
      // 不带过去的话，第二页的存档就会用默认范围 —— 用户看到的选择和实际抓的范围不一致
      applyTimeFilterParams(url, spec);
      return url.toString();
    }
    async function runBroadcastExportFlow(payload) {
      const currentStart = getCurrentStart();
      const { sourceId, media: selectedMedia, mode, format } = payload;
      let state = loadState(sourceId, selectedMedia, mode);
      if (!state || !Array.isArray(state.items) || !Array.isArray(state.visitedStarts)) {
        state = createNewState(sourceId, selectedMedia, mode);
      } else if (currentStart === 0 && state.items.length > 0) {
        const choice = await promptResumeOrRestart(state);
        if (choice === "restart") {
          clearState(sourceId, selectedMedia, mode);
          state = createNewState(sourceId, selectedMedia, mode);
        } else if (choice !== "resume") {
          setOverlayStatus("已取消。既有存档保持不变，下次进入本页面仍可继续。");
          return;
        }
      }
      const spec = resolveBroadcastFilterSpec(payload, state);
      const filter = createDateFilter(spec, { now: new Date() });
      if (!filter.ok) {
        // 范围本身不合法（例如 2023-02-31、起 > 止）：**先停住问用户**，
        // 而不是带着一个"什么都不筛"的过滤器跑完几百页再告诉用户范围没生效。
        setOverlayStatus(`时间范围无效：${filter.error}`);
        alert(`时间范围无效：${filter.error}\n请回到广播页面重新选择范围。已抓取的数据仍在存档里。`);
        return;
      }
      if (!state.broadcast || typeof state.broadcast !== "object") state.broadcast = {};
      state.broadcast.filter = spec;
      state.broadcast.filterLabel = filter.label;

      runToken = createCancellationToken();
      currentRateGate = createRateGate({ minStartIntervalMs: RATE_LIMIT_MS, jitterRatio: DETAIL_JITTER_RATIO });
      renderCancelButton();

      const detected = detectBroadcastListPage(document);
      if (detected.status === PARSE_STATUS.BLOCKED) {
        // 登录/验证墙：停止自动访问，但**保留存档**，已抓到的先交付
        setOverlayStatus("页面被登录/安全验证拦住，已停止翻页。已有的广播仍在存档里，登录后从同一页继续即可。");
        if (state.items.length) {
          await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
            keepState: true,
            reason: detected.reason,
          });
        }
        return;
      }
      if (detected.status === PARSE_STATUS.STRUCTURE_MISMATCH) {
        setOverlayStatus(`未识别到广播列表结构（${detected.reason}）。已停止导出，存档保持不变。`);
        alert("未识别到广播列表结构：可能页面已改版，或当前不是广播列表页。\n已抓取的数据仍在存档里，可从断点继续。");
        return;
      }
      const parsed = parseBroadcastItems(document, { now: new Date() });
      const page = summarizeBroadcastPage({ items: parsed.items, filter, start: currentStart, pageType: parsed.status });
      const mergeStats = mergeBroadcastPage(state, { items: parsed.items, summary: page });
      state.visitedStarts = Array.isArray(state.visitedStarts) ? state.visitedStarts : [];
      if (!state.visitedStarts.includes(currentStart)) state.visitedStarts.push(currentStart);
      saveState(sourceId, selectedMedia, mode, state);

      const progress = broadcastProgressLine(state, filter);
      if (parsed.items.length === 0) {
        // 结构判定为 OK 却没有条目 = 这一页确实没有广播（EMPTY），不是解析器瞎了
        if (currentStart === 0 && state.items.length === 0) {
          setOverlayStatus("这个账号目前没有可导出的广播（列表结构正常，条目为 0）。");
          return;
        }
        setOverlayStatus(`翻页到第 ${currentStart} 条位置结束。${progress}`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {});
        return;
      }
      if (runToken && runToken.cancelled) {
        setOverlayStatus(`已停止本轮抓取，正在导出已收集的 ${state.items.length} 条。\n存档已保留，下次可继续。`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
          keepState: true,
          reason: "用户停止",
        });
        return;
      }
      const stopDecision = decideBroadcastStop(state, filter);
      const nextPageUrl = broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec);
      setOverlayStatus(
        `${progress}\n本页 ${parsed.items.length} 条（范围内 ${page.inRange}，更早 ${page.before}，更晚 ${page.after}，无时间 ${page.undated}）`
          + (mergeStats.duplicates ? `，页内重复 ${mergeStats.duplicates} 条已合并` : "")
          + (parsed.duplicateIds.length ? `，与存档同 id ${parsed.duplicateIds.length} 条` : "")
      );
      if (stopDecision.stop) {
        // 早停必须留下证据文案，否则用户无法判断"是没抓完还是抓完了"。
        // 同一句话要传进导出层：交付为空时它还得出现在最终提示里（否则"停止原因"会被
        // "范围内没有条目"顶掉，用户分不清是筛没了还是漏抓了）。
        const stopWhy = `已到达所选时间范围的下界，停止翻页（证据：${stopDecision.reason} ${stopDecision.evidence}）`;
        setOverlayStatus(`${stopWhy}。${progress}`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, { reason: stopWhy });
        return;
      }
      if (nextPageUrl) {
        await sleep(RATE_LIMIT_MS);
        if (runToken && runToken.cancelled) {
          setOverlayStatus(`已停止本轮抓取，正在导出已收集的 ${state.items.length} 条。`);
          await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
            keepState: true,
            reason: "用户停止",
          });
          return;
        }
        setOverlayStatus(`${progress}\n正在翻页继续收集...`);
        navigateTo(nextPageUrl, "\u7FFB\u9875");
        return;
      }
      await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {});
    }
    /** 广播的交付入口：筛选后的集合交给共用的 exportAll（同一套字段选择 + 六种格式 + 重下载） */
    async function exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, options) {
      const selected = selectBroadcastExportItems(state, filter);
      if (!selected.items.length) {
        const why = selected.counts && selected.counts.dropped
          ? `（范围内 0 条，存档里有 ${selected.storedTotal} 条被时间范围排除）`
          : `（存档 ${selected.storedTotal} 条）`;
        // 停止原因必须一起说：否则"两页都早于起始日期所以停了"与"账号里就是没东西"
        // 会显示成同一句话，用户不知道该放宽范围还是该怀疑漏抓。
        const stopWhy = options && options.reason ? `停止原因：${options.reason}。` : "";
        setOverlayStatus(`${stopWhy}所选时间范围内没有可导出的广播${why}。放宽范围或回到本页选择"全部时间"。`);
        return;
      }
      // 存档保留全量（换范围不必重抓），导出集合只是筛选视图
      await exportAll(sourceId, selectedMedia, mode, { ...state, items: selected.items }, format, {
        ...options,
        // 早停/正常结束说明"范围之外的没再翻"；partial 说明"没抓完，可续"
        reason: options && options.reason ? options.reason : (filter.active ? `时间范围：${filter.label}` : ""),
      });
    }
    async function runExportFlow() {
      const currentStart = getCurrentStart();
      const payload = getExportPayloadFromUrl();
      const sourceId = payload.sourceId;
      const selectedMedia = payload.media;
      const mode = payload.mode;
      const format = payload.format;
      // 广播走自己的流程（无详情页补抓），其余保持原路径不动
      if (selectedMedia === "broadcast" && sourceId) {
        return runBroadcastExportFlow(payload);
      }
      if (!sourceId || !selectedMedia || !mode) {
        alert(
          "\u65E0\u6CD5\u8BC6\u522B\u5F53\u524D\u5BFC\u51FA\u4E0A\u4E0B\u6587"
        );
        return;
      }
      let state = loadState(
        sourceId,
        selectedMedia,
        mode
      );
      if (!state) {
        state = createNewState(
          sourceId,
          selectedMedia,
          mode
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
      } else if (currentStart === 0 && state.items.length > 0) {
        const choice = await promptResumeOrRestart(
          state
        );
        if (choice === "restart") {
          clearState(
            sourceId,
            selectedMedia,
            mode
          );
          state = createNewState(
            sourceId,
            selectedMedia,
            mode
          );
          saveState(
            sourceId,
            selectedMedia,
            mode,
            state
          );
        } else if (choice !== "resume") {
          // 旧代码只判 restart，于是 ESC / 点遮罩 / 「先不导出」都会**悄悄继续抓取**，
          // 与按钮文案的承诺相反（点"取消"却开始跑一小时）。现在尊重取消意图，存档保持不动。
          setOverlayStatus(
            "\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u8FDB\u5165\u672C\u9875\u9762\u4ECD\u53EF\u7EE7\u7EED\u3002"
          );
          return;
        }
      }
      if (!Array.isArray(
        state.visitedStarts
      ) || !Array.isArray(
        state.items
      )) {
        state = createNewState(
          sourceId,
          selectedMedia,
          mode
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
      }
      if (state.visitedStarts.includes(currentStart)) {
        const nextPageUrl2 = getNextPageUrl(
          state.runId,
          selectedMedia,
          mode,
          format,
          sourceId
        );
        if (nextPageUrl2) {
          setOverlayStatus(
            `\u68C0\u6D4B\u5230\u5F53\u524D\u9875\u5DF2\u5904\u7406\u8FC7\uFF0C\u51C6\u5907\u8DF3\u5230\u4E0B\u4E00\u9875...
\u5F53\u524D start=${currentStart}`
          );
          navigateTo(nextPageUrl2, "\u7FFB\u9875");
          return;
        }
        await exportAll(
          sourceId,
          selectedMedia,
          mode,
          state,
          format
        );
        return;
      }
      setOverlayStatus(
        `\u6B63\u5728\u6293\u53D6\u5217\u8868\u9875...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u5F53\u524D start=${currentStart}`
      );
      let pageItems;
      let noteParseStatus = null;
      if (selectedMedia === "note") {
        const result = parseNoteItems(document, mode);
        pageItems = result.items;
        noteParseStatus = result.status;
      } else {
        pageItems = parseCurrentPageItems(selectedMedia, mode);
        // 把限定情况留痕：真机排查"为什么少了 N 条"时第一眼就能看到
        console.info(`[\u8C46\u74E3\u5BFC\u51FA] ${getListScopeNotice()}`);
      }

      // 日记列表解析状态处理
      if (noteParseStatus === PARSE_STATUS.BLOCKED) {
        setOverlayStatus(
          `\u9875\u9762\u88ab\u9632\u6B62\u3002\u53EF\u80FD\u9700\u8981\u767B\u5F55\u6216\u9A8C\u8BC1\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002\n\u6765\u6E90\uFF1A${sourceId}\n\u72B6\u6001\uFF1A${mode}`
        );
        alert(
          "\u68C0\u6D4B\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\u9875\u9762\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D\u3002"
        );
        return;
      }
      if (noteParseStatus === PARSE_STATUS.STRUCTURE_MISMATCH) {
        setOverlayStatus(
          `\u672A\u8BC6\u522B\u5230\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9002\u914D\u5668\u5931\u6548\u3002\n\u6765\u6E90\uFF1A${sourceId}\n\u72B6\u6001\uFF1A${mode}`
        );
        alert(
          "\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u9762\u7684\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\u3002\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u8BF7\u68C0\u67E5\u9875\u9762\u540E\u91CD\u8BD5\u3002"
        );
        return;
      }

      // 阶段 3/5：本轮抓取的控制面（取消令牌 + 共享限速闸门 + 并发数）。
      // 必须在任何 fetchWithRetry 之前建立，才能让列表页与详情页共用同一个闸门。
      runToken = createCancellationToken();
      currentRateGate = createRateGate({
        minStartIntervalMs: RATE_LIMIT_MS,
        jitterRatio: DETAIL_JITTER_RATIO,
      });
      renderCancelButton();
      if (!pageItems.length) {
        if (currentStart === 0) {
          setOverlayStatus(
            `\u7B2C\u4E00\u9875\u672A\u8BC6\u522B\u5230\u4EFB\u4F55\u6761\u76EE\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}`
          );
          alert(
            `\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u6761\u76EE\uFF1A${selectedMedia}/${mode}/start=${currentStart}.
\u53EF\u80FD\u539F\u56E0\uFF1A\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u3001\u9700\u8981\u767B\u5F55\u3001\u6216\u5F53\u524D\u6CA1\u6709\u65E5\u8BB0\u3002
\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u8BF7\u68C0\u67E5\u9875\u9762\u540E\u91CD\u8BD5\u3002`
          );
          return;
        }
        if (Array.isArray(state.items) && state.items.length > 0) {
          setOverlayStatus(
            `\u5F53\u524D\u9875\u672A\u8BC6\u522B\u5230\u6761\u76EE\uFF0C\u4F46\u524D\u9762\u5DF2\u7D2F\u8BA1 ${state.items.length} \u6761\u3002
\u505C\u6B62\u7EE7\u7EED\u7FFB\u9875\uFF0C\u76F4\u63A5\u5BFC\u51FA\u5DF2\u6709\u6570\u636E\u3002`
          );
          await exportAll(
            sourceId,
            selectedMedia,
            mode,
            state,
            format
          );
          return;
        }
        setOverlayStatus(
          `\u5F53\u524D\u9875\u6CA1\u6709\u8BC6\u522B\u5230\u6761\u76EE\uFF0C\u5DF2\u505C\u6B62\u5BFC\u51FA\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
start=${currentStart}`
        );
        alert(
          `\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u6761\u76EE\uFF1A${selectedMedia}/${mode}/start=${currentStart}\u3002\u5DF2\u505C\u6B62\u7EE7\u7EED\u7FFB\u9875\u3002`
        );
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
        return;
      }
      const stateItemMap = /* @__PURE__ */ new Map();
      state.items.forEach((item) => {
        stateItemMap.set(
          itemStateKey(item),
          item
        );
      });
      const reusedItems = [];
      const itemsToFetch = [];
      pageItems.forEach((pageItem) => {
        const normalized = withMediaTypeAliases(pageItem);
        const key = itemStateKey(normalized);
        const existing = stateItemMap.get(key);
        if (existing && existing.fetchStatus === "completed") {
          reusedItems.push(existing);
        } else {
          itemsToFetch.push(normalized);
        }
      });
      const { enriched: newlyEnriched, blocked, cancelled } = await enrichItemsSequentially(
        itemsToFetch,
        async (currentBatch) => {
          mergeItemsIntoState(
            state,
            currentBatch
          );
          saveState(
            sourceId,
            selectedMedia,
            mode,
            state
          );
        }
      );
      if (blocked) {
        // P1-12：被风控时不再翻页，直接把已抓到的数据导出（进度已落盘，可稍后续抓）
        mergeItemsIntoState(
          state,
          [...reusedItems, ...newlyEnriched]
        );
        state.visitedStarts.push(
          currentStart
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
        setOverlayStatus(
          `\u9047\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u7FFB\u9875\u5E76\u5BFC\u51FA\u5DF2\u6709 ${state.items.length} \u6761\u6570\u636e\u3002
\u539F\u56E0\uFF1A${blocked}`
        );
        await exportAll(sourceId, selectedMedia, mode, state, format, {
          keepState: true,
          reason: blocked,
        });
        return;
      }
      if (cancelled) {
        // 阶段 5-b：用户主动停止 → 导出已有数据 + 保留存档 + 不再翻页
        mergeItemsIntoState(
          state,
          [...reusedItems, ...newlyEnriched]
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
        setOverlayStatus(
          `\u5DF2\u505C\u6B62\u672C\u8F6E\u6293\u53D6\uFF0C\u6B63\u5728\u5BFC\u51FA\u5DF2\u5B8C\u6210\u7684 ${state.items.length} \u6761\u6570\u636e\u3002\n\u5B58\u6863\u5DF2\u4FDD\u7559\uFF0C\u4E0B\u6B21\u53EF\u7EED\u6293\u3002`
        );
        await exportAll(sourceId, selectedMedia, mode, state, format, {
          keepState: true,
          reason: `\u7528\u6237\u505C\u6B62`,
        });
        return;
      }
      const enrichedItems = [
        ...reusedItems,
        ...newlyEnriched
      ];
      state.visitedStarts.push(
        currentStart
      );
      mergeItemsIntoState(
        state,
        enrichedItems
      );
      saveState(
        sourceId,
        selectedMedia,
        mode,
        state
      );
      const nextPageUrl = getNextPageUrl(
        state.runId,
        selectedMedia,
        mode,
        format,
        sourceId
      );
      if (nextPageUrl) {
        setOverlayStatus(
          `\u5F53\u524D\u9875\u5B8C\u6210\u3002
\u5DF2\u7D2F\u8BA1\u6761\u76EE\uFF1A${state.items.length}
\u51C6\u5907\u8DF3\u8F6C\u4E0B\u4E00\u9875...`
        );
        navigateTo(nextPageUrl, "\u7FFB\u9875");
        return;
      }
      await exportAll(
        sourceId,
        selectedMedia,
        mode,
        state,
        format
      );
    }
    /**
     * runExport 的唯一职责：保证本轮的控制面（取消令牌 / 限速闸门 / 停止按钮）
     * 在任何退出路径下都被回收 —— 包括 throw 与 location.href 翻页。
     * 留着旧令牌会让下一次导出立刻被上一次的 cancelled 状态误判为"已取消"。
     */
    async function runExport() {
      try {
        await runExportFlow();
      } finally {
        clearRunControls();
      }
    }
    if (isHomepage()) {
      injectHomepageLinks();
    }
    if (isDoulistPage() && !isExportMode()) {
      injectDoulistLinks();
    }
    if (isNoteListPage() && !isExportMode()) {
      injectNoteLinks();
    }
    if (isBroadcastListPage() && !isExportMode()) {
      injectBroadcastLinks();
    }
    if (isSupportedExportPage() && isExportMode()) {
      runExport().catch((error) => {
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA] \u8FD0\u884C\u5931\u8D25\uFF1A",
          error
        );
        setOverlayStatus(
          `\u8FD0\u884C\u5931\u8D25\uFF1A
${String(
            error?.message || error
          )}`
        );
        alert(
          "\u811A\u672C\u8FD0\u884C\u5931\u8D25\uFF0C\u8BF7\u6253\u5F00\u63A7\u5236\u53F0\u67E5\u770B\u9519\u8BEF"
        );
      });
    }
  })();


