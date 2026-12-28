// ==UserScript==
// @name         豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）
// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter
// @version      2.10.0
// @description  一键备份豆瓣的书籍、电影、音乐、日记与广播：自动翻页、详情页补抓、断点续抓，打包成单个 zip（内含 MANIFEST.json 清单）；也可按类别导出 CSV / Notion CSV / Excel XLSX / Word DOCX / Obsidian Markdown / JSON。全程本地运行，不上传数据。
// @author       BrainEno
// @license      MIT
// @icon         https://www.douban.com/favicon.ico
// @tag          douban
// @tag          backup
// @tag          export
// @tag          notion
// @tag          obsidian
// @homepageURL  https://github.com/BrainEno/douban-books-movies-music-exporter
// @supportURL   https://github.com/BrainEno/douban-books-movies-music-exporter/issues
// 更新通道（REPORT.md §9 第 4 条）：没有 @updateURL 时，脚本猫/Tampermonkey 只会停在
// 安装那一刻的版本 —— 用户永远收不到修复，README 里的新版本特性也就成了空话。
// 这里指向仓库 main 分支的 raw 产物：URL 不随版本变化，脚本管理器拉回来后靠
// @version（由 build.mjs 与 package.json 强制对齐）判断是否真的有新版。
// 注：安装链接需要 .user.js 后缀才会被脚本猫识别（见 README「安装」一节），
// 但**更新检查**走的是已安装脚本记录的这条 URL，不受该限制影响。
//
// 第 12 轮 T1 改成「两截式」通道（ScriptCat 官方文档：只设 updateURL 而不设 downloadURL
// 时更新源会被整个忽略，所以两条必须成对出现）：
// updateURL 指向 script.meta.js —— **只有头部块**的几百字节产物（build.mjs 生成），
// 管理器每 24h 拉一次也几乎不花流量，靠其中的 version 字段判断有没有新版；
// downloadURL 指向 script.user.js —— 确认有新版之后才下载全文。
// 域名用 raw.githubusercontent.com 而不是 github.com/…/raw/：后者每次要多一次 302，
// 而更新检查在弱网环境下本来就容易失败，少一跳就少一次失败机会。
// （写这段说明时注意：本仓库的构建脚本按 "// 空格 @指令 值" 的行式解析头部，
//  注释里不要出现那种缩进形式，否则会被当成真指令 —— 已由正则收紧为只认单空格。）
// @downloadURL  https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js
// @updateURL    https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.meta.js
// @noframes
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://www.douban.com/note/*
// @match        https://www.douban.com/people/*/notes*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://book.douban.com/people/*/do*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/do*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/do*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      douban.com
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// 面板里「检查更新」要跨域拉自己仓库的头部产物，不加这两条 @connect 的话
// GM_xmlhttpRequest 会被管理器直接拒绝（第 12 轮 T2）。
// @connect      raw.githubusercontent.com
// @connect      cdn.jsdelivr.net
// @connect      github.com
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
import {
  decodeHtmlBytes,
  extractListItemTitle,
  extractDetailTitle,
  extractListItemTags,
  extractListItemVisibility,
} from './text-encoding.mjs';
import {
  parseBaselineJson,
  buildBaselineIndex,
  decideIncrementalStop,
  mergeBaselineItems,
} from './incremental-sync.mjs';
import { buildMigrationBundle } from './migration-adapters.mjs';
import { buildHtmlGallery } from './html-gallery-builder.mjs';
import { generateCultureReportMarkdown } from './archive-analytics.mjs';
import {
  buildExtendedMediaBundle,
  buildExtendedMediaTasks,
  parseReviewListPage,
  parseGameListPage,
  parseDramaListPage,
} from './extended-media-parser.mjs';
import { EXT_OPEN_PANEL_MESSAGE_TYPE } from './extension-popup-logic.mjs';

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
  filterItemsByTime,
  decideStopPaging,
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
import {
  formatDurationClock,
  summarizeBackupStages,
  buildCompletionSummaryData,
} from './progress-ui.mjs';

// 第 6 轮：一键全量备份。任务编排/翻页游标/清单都是纯函数，装配层只负责
// "抓一页 → 交给解析层 → 记账 → 决定下一页"。
import {
  BACKUP_GROUP_DIRS,
  BACKUP_MAX_PAGES_PER_TASK,
  buildBackupTasks,
  buildBackupTaskUrl,
  nextBackupPage,
  recordBackupPage,
  settleBackupTask,
  isBackupPlanSettled,
  backupProgress,
  buildBackupManifest,
  buildBackupReadme,
  assembleBackupEntries,
  describeArchives,
  archiveRowSummary,
  stabilizeManifestFiles,
  backupEntriesFromDownloads,
  backupTaskDefinitions,
  buildBackupCountAudit,
  describeFieldAudit,
  describeBackupPlan,
  scopeLabelMap,
  detailOnlyShortLabels,
  defaultBackupInclude,
  backupIncludeFromStatuses,
  backupTasksByMedia,
  restoreBackupTasks,
} from './backup-plan.mjs';
// 第 10 轮 §一-7：收藏状态的三档模型（内部枚举 ↔ 中文标签 ↔ 豆瓣路径）只有一个来源，
// UI、抓取、导出筛选、去重报告都从这里取值，避免"在读"在三处写成三种词。
import {
  STATUS_CODES,
  isStatusMedia,
  statusesOf,
  labelForCode,
  codeForLabel,
  normalizeCollectionStatus,
  resolveStatusSelection,
  itemMatchesStatusSelection,
  describeStatusDistribution,
  filterItemsByCollectionStatus,
  describeStatusFilter,
  statusTaskKey,
  STATUS_MEDIA,
} from './collection-status.mjs';
import { createZip, utf8Bytes } from './zip-builder.mjs';
import {
  BACKUP_DIR_NAMES,
  classifyEmptySubjectList as classifyEmptySubjectListPure,
  readStartFromUrl,
  applyStatusFilterToGroups,
  byteLengthOfBackupData,
} from './entry-backup-helpers.mjs';
// 第 7 轮：导出方案（Profile）。纯逻辑与界面各自成模块，装配层只做接线——
// 这样"方案存了什么、怎么落到这一次导出"能被单元测试独立守住，而不是只能靠端到端。
import {
  createProfileStore,
  resolveRunPlan,
  isDefaultLike,
  DEFAULT_PROFILE_ID,
  PROFILE_SCHEMA_VERSION,
  describeScope,
} from './export-profile.mjs';
import { createProfileUi } from './profile-ui.mjs';
// 第二阶段（任务书 §一/§四/§五）：抓取状态语义、去重合并、Notion 分库交付各自成模块。
// 放在入口层接线而不是塞进 export-pure，是因为这三件事的口径要能被独立单测钉住，
// 而入口层只负责"把结果如实带到产物与 UI 上"。
import {
  markEnrichmentSkipped,
  markEnrichmentRunning,
  summarizeFetchStatuses,
  fetchStatusNote,
  formatFetchSummary,
  isDetailFetched,
  isDetailEnrichable,
} from './fetch-status.mjs';
import { dedupeItems, renderDedupeReport } from './dedupe.mjs';
import {
  redactSensitive,
  stripPersonalBodies,
  looksLikePersonalBodyPage,
  buildDiagnosticDisclosure,
  buildPrivacyStamp,
} from './diagnostic-privacy.mjs';
import { buildNotionBundle, assertNotionBundleIntegrity } from './notion-builder.mjs';

// 入口只做装配：导出内容的构造全部在 export-builder / export-pure / xlsx-builder 里，
// 本文件不再自带第二份实现（P0-7），因此这里只导入真正会用到的东西。
import {
  createDownloads as createDownloadsPure,
  buildBackupWorkbook,
  EXPORT_FORMATS,
  XLSX_MIME_TYPE,
} from './export-builder.mjs';

// 阶段 1/2 修复：以下逻辑**只有 src 里的一份实现**。
// 过去这个文件里还留着一份从 esbuild 产物回粘出来的副本（FIELD_SCHEMA2 / buildObsidianMd2 …），
// 字段对话框读的是那份、CSV/XLSX 生成读的是这份，两者已经漂移。现在对话框与导出层共用同一 schema。
import {
  // 第 14 轮 P1：列表页 .date 的形状归一（旧实现随后把 `-` 换成 `/`，见函数注释）
  normalizeMarkedAtText,
  // 第 15 轮 · 体验：字段对话框按类别出候选（真源在 export-pure.mjs，装配层不再自己判断）
  mediaFieldPlan,
  SUBJECT_MEDIA,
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
  NOTE_FIELD_IDS,
  BROADCAST_FIELD_IDS,
  reconcileProfileFields,
  reconcileFieldsForGroup,
  parseListIntroFallback,
  DEFAULT_CORE_FIELD_IDS,
  PER_MEDIA_TABLE_SCHEMAS,
} from './export-pure.mjs';
import {
  STORAGE_PREFIX,
  listStateKeys,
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
  findItemContainer,
  describeListScope,
  LIST_CONTAINER_SELECTORS,
} from './list-scope.mjs';

// 第 12 轮 T1/T2：更新通道的判定与文案。和 list-scope / fetch-status 一样是纯模块，
// 因为"这份安装到底会不会自动更新""检查失败该说什么"必须在 Node 里断言 ——
// 这类文案一旦写进 DOM 装配层就没人测，而它恰恰是用户决定要不要重装的依据。
import {
  RAW_BASE,
  compareVersions,
  describeInstallChannel,
  formatUpdateCheck,
  readMetaDirective,
  updateFallbacks,
} from './update-channel.mjs';
import {
  isExtensionRuntime,
  getExtensionVersion,
  sendExtensionFetch,
} from './platform-bridge.mjs';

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
    const SCRIPT_VERSION = typeof __DBX_VERSION__ !== "undefined" ? __DBX_VERSION__ : "0.0.0+dev";
    const FIELD_PREF_VERSION = 2;
    const FIELD_PREF_KEY = getPreferenceKey("fields");
    const FORMAT_PREF_KEY = getPreferenceKey("formats");
    // 格式偏好的结构版本（与字段偏好分开算）：v2 起用 {schemaVersion, values} 存
    const FORMAT_PREF_VERSION = 2;
    // 方案存在 pref 命名空间下：listStateKeys() 只列 state 前缀，
    // 混进 state 前缀会让方案被当成"未完成的断点存档"列出来（第 5 轮踩过这个坑）。
    const PROFILES_PREF_KEY = getPreferenceKey("profiles");
    const PROFILE_AUTO_RUN_KEY = getPreferenceKey("profile-auto-run");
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
      backup: {
        key: "backup",
        host: "www.douban.com",
        collectText: "\u4E00\u952E\u5168\u91CF\u5907\u4EFD",
        wishText: "\u4E00\u952E\u5168\u91CF\u5907\u4EFD",
        statusCollect: "\u5168\u91CF\u5907\u4EFD",
        statusWish: "\u5168\u91CF\u5907\u4EFD",
        iconColor: "#2c7be5"
      },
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
      return /^(book|movie|music)\.douban\.com$/.test(location.hostname) && /^\/people\/[^/]+\/(collect|wish|do)/.test(location.pathname);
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
      return isMediaListPage() || isDoulistPage() || isNoteListPage() || isBroadcastListPage() || isBackupRequest();
    }
    // 一键全量备份是**在一个人主页/列表页里跨站抓取**，不需要落在某个特定列表页上，
    // 所以它的准入条件是"带备份标记 + 能拿到 people id"，而不是"这是支持的列表页"。
    function isBackupRequest() {
      const params = new URLSearchParams(location.search);
      return params.get("media") === "backup" && Boolean(getPeopleIdFromUrl() || params.get("source_id"));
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
    /**
     * 广播流程的"这是第几页"游标。
     *
     * 为什么不能只用 start（REPORT.md §9 第 1、3 条的根因）：
     *   真机上有些账号的广播分页链接不带 `start=`（豆瓣用过 p= / 纯相对链接 /
     *   甚至 javascript: 触发），于是 getCurrentStart() 每一页都返回 0，导致
     *     · `currentStart === 0 && state.items.length > 0` 每页都成立 → 「恢复导出」
     *       对话框每翻一页弹一次（实测 15 页点了 15 次）；
     *     · 每页的 page.summary.start 都是 0 → mergeBroadcastPage 按 start 去重，
     *       pages 数组永远只有一项 → 状态栏「已翻 1 页」全程不动。
     *   解法：翻页 URL 由我们自己追加一个显式页码游标 dbx_page，
     *   读的时候按 start → p/page/pn/offset → dbx_page 的优先级取，最后一个都没有才算第一页。
     */
    function getBroadcastPageCursor() {
      const params = new URLSearchParams(location.search);
      const rawStart = params.get("start");
      if (rawStart !== null && rawStart !== "") return Number(rawStart) || 0;
      for (const key of ["p", "page", "pn", "offset"]) {
        const value = params.get(key);
        if (value !== null && /^\d+$/.test(value)) return Number(value);
      }
      const dbx = params.get("dbx_page");
      if (dbx !== null && /^\d+$/.test(dbx)) return Number(dbx);
      return 0;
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
      if (isBackupRequest()) return "full";
      if (isNoteListPage() || isNotePage()) return "note";
      if (isBroadcastListPage()) return "broadcast";
      if (location.pathname.includes("/wish")) return "wish";
      if (location.pathname.includes("/do")) return "do";
      return "collect";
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
      <div id="douban-media-export-panel-foot" data-dbx-diag-foot style="margin-top:10px;border-top:1px solid #eee;padding-top:8px;font-size:12px;color:#666;"></div>
    `;
      document.body.appendChild(panel);
      // 诊断包入口挂在**面板外壳**上，而不是某个会被 innerHTML 重画的正文区里：
      // 换页面、切视图、抓取结束后重画控制面，这个出口都得一直在 —— 排错时最怕的就是
      // "刚才那个按钮没了"。
      mountDiagnosticRow(panel);
      mountUpdateRow(panel);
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
        <div id="douban-media-export-progress" data-dbx-progress-wrap="1" style="display:none;margin-bottom:10px;"></div>
        <div id="douban-media-export-status" style="white-space:pre-wrap;color:#444;"></div>
        <div id="douban-media-export-actions" style="margin-top:10px;"></div>
      </div>
      <div id="douban-media-export-overlay-foot" data-dbx-diag-foot style="margin-top:10px;border-top:1px solid #eee;padding-top:8px;font-size:12px;color:#666;"></div>
    `;
      document.body.appendChild(overlay);
      // 单页导出跑完时用户看到的是这个浮层，不是左侧面板 —— 诊断入口两边都得有，
      // 否则"抓完发现某列空了"的那一刻正好是唯一需要它的时刻。
      mountDiagnosticRow(overlay);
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
    const STAGE_PILL_STYLE = {
      done: "background:#e8f8ec;color:#1b7a38;border-color:#b7ebc6;",
      running: "background:#e6f4ff;color:#0958d9;border-color:#91caff;font-weight:600;",
      pending: "background:#f5f5f5;color:#777;border-color:#e5e5e5;",
      partial: "background:#fff7e6;color:#b45309;border-color:#ffd591;",
      failed: "background:#fff1f0;color:#cf1322;border-color:#ffa39e;",
    };
    const STAGE_PILL_MARK = {
      done: "\u2713",
      running: "\u25CF",
      pending: "\u25CB",
      partial: "\u26A0",
      failed: "\u2715",
    };
    function renderOverlayProgress({ phase = "", percent = 0, stages = null, elapsedMs = 0, etaMs = 0, tone = "active" } = {}) {
      const overlay = ensureOverlay();
      const wrap = qs("#douban-media-export-progress", overlay);
      if (!wrap) return;
      const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      wrap.style.display = "block";
      wrap.setAttribute("data-dbx-progress-percent", String(clamped));
      wrap.textContent = "";

      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:5px;";
      const left = document.createElement("span");
      left.style.cssText = "font-weight:600;color:#222;";
      left.textContent = phase || "\u6B63\u5728\u5904\u7406";
      const right = document.createElement("span");
      right.style.cssText = "color:#666;font-variant-numeric:tabular-nums;";
      const metaParts = [`${clamped}%`];
      if (elapsedMs > 0) metaParts.push(`\u5DF2\u7528 ${formatDurationClock(elapsedMs)}`);
      if (etaMs > 0) metaParts.push(`\u9884\u8BA1\u5269\u4F59 ${formatDurationClock(etaMs)}`);
      right.textContent = metaParts.join(" \u00B7 ");
      head.appendChild(left);
      head.appendChild(right);
      wrap.appendChild(head);

      const track = document.createElement("div");
      track.style.cssText = "width:100%;height:7px;background:#eceff1;border-radius:999px;overflow:hidden;";
      const bar = document.createElement("div");
      const barColor = tone === "warn" ? "#d97706" : tone === "done" ? "#16a34a" : "#00b51d";
      bar.style.cssText = `height:100%;width:${clamped}%;background:${barColor};border-radius:999px;transition:width .2s ease;`;
      track.appendChild(bar);
      wrap.appendChild(track);

      if (Array.isArray(stages) && stages.length) {
        const activeStages = stages.filter((s) => s && s.state !== "skipped");
        if (activeStages.length) {
          const pills = document.createElement("div");
          pills.setAttribute("data-dbx-stage-pills", "1");
          pills.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;";
          for (const st of activeStages) {
            const pill = document.createElement("span");
            pill.setAttribute("data-dbx-stage", st.key);
            pill.setAttribute("data-dbx-stage-state", st.state);
            const style = STAGE_PILL_STYLE[st.state] || STAGE_PILL_STYLE.pending;
            pill.style.cssText = `display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border:1px solid;border-radius:999px;font-size:11px;line-height:1.4;${style}`;
            const mark = STAGE_PILL_MARK[st.state] || "";
            const countSuffix = st.items > 0 ? ` ${st.items}` : "";
            pill.textContent = `${st.icon || ""}${st.label} ${mark}${countSuffix}`;
            pills.appendChild(pill);
          }
          wrap.appendChild(pills);
        }
      }
    }
    function renderCompletionSummaryCard(summaryData, { onResume } = {}) {
      const card = document.createElement("div");
      card.setAttribute("data-dbx-completion-card", "1");
      const bg = summaryData.incomplete ? "#fffbeb" : "#f0fdf4";
      const border = summaryData.incomplete ? "#fcd34d" : "#bbf7d0";
      const titleColor = summaryData.incomplete ? "#b45309" : "#15803d";
      card.style.cssText = `padding:10px 12px;border:1px solid ${border};background:${bg};border-radius:8px;margin-bottom:8px;font-size:12px;color:#333;`;

      const top = document.createElement("div");
      top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;";
      const badge = document.createElement("span");
      badge.style.cssText = `font-weight:700;color:${titleColor};`;
      badge.textContent = `${summaryData.incomplete ? "\u26A0 " : "\u2713 "}${summaryData.statusLabel}`;
      const meta = document.createElement("span");
      meta.style.cssText = "color:#666;font-size:11px;";
      meta.textContent = `\u5171 ${summaryData.totalItems} \u6761 \u00B7 ${summaryData.sizeLabel} \u00B7 ${summaryData.elapsedLabel}`;
      top.appendChild(badge);
      top.appendChild(meta);
      card.appendChild(top);

      if (summaryData.categories.length || summaryData.hasMultiSheetXlsx) {
        const chips = document.createElement("div");
        chips.setAttribute("data-dbx-completion-cats", "1");
        chips.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;";
        for (const cat of summaryData.categories) {
          const chip = document.createElement("span");
          chip.style.cssText = "padding:2px 7px;background:#fff;border:1px solid #e5e7eb;border-radius:999px;font-size:11px;color:#374151;";
          chip.textContent = `${cat.icon} ${cat.label} ${cat.count}`;
          chips.appendChild(chip);
        }
        if (summaryData.hasMultiSheetXlsx) {
          const wbChip = document.createElement("span");
          wbChip.setAttribute("data-dbx-has-multisheet", "1");
          wbChip.style.cssText = "padding:2px 7px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:999px;font-size:11px;color:#1d4ed8;font-weight:600;";
          wbChip.textContent = "\uD83D\uDCCA \u542B\u591A\u8868\u6C47\u603B Excel";
          chips.appendChild(wbChip);
        }
        card.appendChild(chips);
      }

      if (Array.isArray(summaryData.issueDetails) && summaryData.issueDetails.length) {
        const details = document.createElement("details");
        details.setAttribute("data-dbx-completion-issues", "1");
        details.style.cssText = "margin-top:8px;padding:6px 8px;background:#fff;border:1px solid #fde68a;border-radius:6px;font-size:11px;color:#78350f;";
        const sumEl = document.createElement("summary");
        sumEl.style.cssText = "cursor:pointer;font-weight:600;";
        sumEl.textContent = `\u67E5\u770B ${summaryData.issueDetails.length} \u6761\u5931\u8D25/\u6CE8\u610F\u4E8B\u9879`;
        details.appendChild(sumEl);
        const ul = document.createElement("ul");
        ul.style.cssText = "margin:6px 0 0 16px;padding:0;line-height:1.5;";
        for (const msg of summaryData.issueDetails.slice(0, 12)) {
          const li = document.createElement("li");
          li.textContent = msg;
          ul.appendChild(li);
        }
        details.appendChild(ul);
        card.appendChild(details);
      }

      if (summaryData.incomplete && typeof onResume === "function") {
        const resumeBtn = document.createElement("button");
        resumeBtn.type = "button";
        resumeBtn.setAttribute("data-dbx-action", "resume-backup");
        resumeBtn.style.cssText = "margin-top:8px;width:100%;padding:7px 10px;border:1px solid #d97706;background:#fff;color:#b45309;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;";
        resumeBtn.textContent = "\u7EE7\u7EED\u65AD\u70B9\u8865\u6293";
        resumeBtn.addEventListener("click", () => onResume());
        card.appendChild(resumeBtn);
      }
      return card;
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
      if (panelTitle) panelTitle.textContent = "豆瓣数据备份与导出";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="border:1px solid #d6e4ff;background:#f5f9ff;border-radius:10px;padding:12px;margin-bottom:10px;">
        <div style="font-weight:600;font-size:14px;color:#1a3a6c;margin-bottom:4px;">一键全量备份</div>
        <div style="color:#556;font-size:12px;line-height:1.5;margin-bottom:10px;">
          自动抓取书 / 影 / 音 / 日记 / 广播全部详情与正文，按类型分表导出（含多 Sheet Excel + JSON + Markdown）。中途可停，断点继续。
        </div>
        <button id="douban-backup-all-button" type="button"
                style="width:100%;border:none;background:#2c7be5;color:#fff;padding:10px 12px;border-radius:7px;cursor:pointer;font-weight:600;font-size:13px;">
          开始一键全量备份
        </button>
        <button id="douban-backup-custom-button" type="button"
                style="width:100%;margin-top:8px;border:1px solid #2c7be5;background:#fff;color:#2c7be5;padding:8px 10px;border-radius:7px;cursor:pointer;font-size:12px;font-weight:500;">
          自定义导出…（自选内容 / 时间 / 格式 / 模式）
        </button>
        <div style="margin-top:6px;text-align:right;">
          <button id="douban-backup-preview-button" type="button"
                  style="border:none;background:transparent;color:#5b7bb2;padding:2px 0;cursor:pointer;font-size:11px;text-decoration:underline;">
            先看一眼会导出什么
          </button>
        </div>
      </div>

      <details id="douban-quick-single-exports" style="border:1px solid #eee;border-radius:8px;padding:8px 10px;margin-bottom:10px;background:#fafafa;">
        <summary style="cursor:pointer;font-size:12px;font-weight:600;color:#444;list-style:none;display:flex;justify-content:space-between;align-items:center;">
          <span>单项快捷导出（书 / 影 / 音 / 日记 / 广播）</span>
          <span style="font-size:11px;color:#888;">展开 ▾</span>
        </summary>
        <div style="margin-top:10px;">
          <label style="display:block;margin-bottom:4px;font-size:12px;font-weight:600;color:#555;">单项导出格式</label>
          <select id="douban-media-export-format"
                  style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;margin-bottom:10px;font-size:12px;">
            ${formatSelectOptions()}
          </select>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;" id="douban-media-export-buttons"></div>
        </div>
      </details>
    `;
      renderProfileBar(panelBody);
      const buttonsWrap = qs("#douban-media-export-buttons", panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const startBackup = (timeSpec = null) => {
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/`);
        url.searchParams.set("start", "0");
        applyExportParams(url, {
          sourceId: people,
          media: "backup",
          mode: BACKUP_STATE_MODE,
          format: EXPORT_FORMATS.ALL
        });
        applyTimeFilterParams(url, timeSpec || { mode: TIME_FILTER_MODES.ALL });
        navigateTo(url.toString(), "面板按钮");
      };
      // 主按钮「一键完整备份」：零弹窗直接开跑（全 5 类 + 全状态 + 完整详情页含日记正文 + 干净推荐格式）
      qs("#douban-backup-all-button", panelBody)?.addEventListener("click", () => {
        const autoPlan = profileAutoPlan();
        if (autoPlan) {
          takePendingBackupScope();
          startBackup(autoPlan.time || null);
          return;
        }
        const include = defaultBackupInclude();
        const oneClickScope = {
          include,
          statuses: statusesFromInclude(include),
          enrichDetails: true,
          formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.SPREADSHEET, EXPORT_FORMATS.JSON, EXPORT_FORMATS.OBSIDIAN],
          timeSpec: { mode: TIME_FILTER_MODES.ALL },
          legacyBilingualHeaders: false,
          preconfigured: true,
        };
        savePendingBackupScope(oneClickScope);
        startBackup(oneClickScope.timeSpec);
      });
      // 次按钮「自定义导出…」：弹出统一导出配置对话框（一次选完内容/时间/格式/深度，抓完自动下载）
      qs("#douban-backup-custom-button", panelBody)?.addEventListener("click", async () => {
        const config = await promptUnifiedBackupConfig(people);
        if (!config) return;
        savePendingBackupScope(config);
        startBackup(config.timeSpec || null);
      });
      // 透明度入口：先看一眼本次默认会导出什么
      qs("#douban-backup-preview-button", panelBody)?.addEventListener("click", async () => {
        const result = await promptBackupPreview(people, { timeLabel: "" });
        if (!result || result.action === "cancel") return;
        if (result.action === "go") {
          savePendingBackupScope(result.scope);
          startBackup();
          return;
        }
        const scope = await promptBackupScope(people);
        if (!scope) return;
        savePendingBackupScope(scope);
        startBackup();
      });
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
        padding:7px 8px;
        border-radius:6px;
        cursor:pointer;
        font-size:12px;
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
      padding:7px 8px;
      border-radius:6px;
      cursor:pointer;
      font-size:12px;
    `;
      noteBtn.textContent = noteConf.collectText;
      noteBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const people2 = getPeopleIdFromUrl();
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people2)}/notes`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people2, media: "note", mode: "note", format });
        navigateTo(url.toString(), "面板按钮");
      });
      buttonsWrap.appendChild(noteBtn);
      const broadcastConf = MEDIA.broadcast;
      const broadcastBtn = document.createElement("button");
      broadcastBtn.type = "button";
      broadcastBtn.style.cssText = `
      border:none;
      background:${broadcastConf.iconColor};
      color:#fff;
      padding:7px 8px;
      border-radius:6px;
      cursor:pointer;
      font-size:12px;
    `;
      broadcastBtn.textContent = broadcastConf.collectText;
      broadcastBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/statuses`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "broadcast", mode: "broadcast", format });
        navigateTo(url.toString(), "面板按钮");
      });
      buttonsWrap.appendChild(broadcastBtn);
      try {
        renderArchiveSection(panelBody);
      } catch (error) {
        console.warn("[豆瓣备份] archive-section-failed: " + String((error && error.message) || error));
      }
    }
    function injectMediaListLinks() {
      const people = getPeopleIdFromUrl();
      const media = getMediaTypeFromHost();
      const mode = getListModeFromUrl();
      if (!people || !["book", "movie", "music"].includes(media)) return;
      const MEDIA_META = {
        book: { label: "书籍", color: "#1b7f4b" },
        movie: { label: "电影", color: "#2c7be5" },
        music: { label: "音乐", color: "#d9534f" },
      };
      const meta = MEDIA_META[media];
      const statusLabel = labelForCode(media, mode);
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = `豆瓣${meta.label}导出（${statusLabel}）`;
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;font-size:12px;line-height:1.5;">
        导出当前「<b>${statusLabel}</b>」列表，使用${meta.label}专属干净表格，并自动补抓详情页字段。
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">时间范围</label>
      <select id="douban-media-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-media-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">年份</label>
        <select id="douban-media-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">起始日期（可留空）</label>
        <input id="douban-media-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">结束日期（可留空）</label>
        <input id="douban-media-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">导出格式</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-media-list-export-button"
              style="width:100%;border:none;background:${meta.color};color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;font-weight:600;">
        导出当前「${statusLabel}」列表
      </button>
      <div style="margin-top:8px;text-align:center;">
        <a href="https://www.douban.com/people/${people}/" style="font-size:12px;color:#2c7be5;text-decoration:none;">需要跨类别汇总？前往个人主页一键全量备份 →</a>
      </div>
    `;
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-media-time-range", panelBody);
      const extra = qs("#douban-media-time-extra", panelBody);
      const syncMediaTime = () => {
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", syncMediaTime);
      syncMediaTime();
      const button = qs("#douban-media-list-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media, mode, format });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-media-year", panelBody)?.value || "",
          from: qs("#douban-media-from", panelBody)?.value || "",
          to: qs("#douban-media-to", panelBody)?.value || "",
        });
        navigateTo(url.toString(), "面板按钮");
      });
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
      renderProfileBar(panelBody);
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
        \u5BFC\u51FA\u4F60\u7684\u8C46\u74E3\u65E5\u8BB0\uFF08\u81EA\u52A8\u8865\u6293\u5B8C\u6574\u6B63\u6587\u3001\u56FE\u7247\u4E0E\u6807\u7B7E\uFF09\u3002<br>\u652F\u6301\u4E13\u5C5E\u65E5\u8BB0\u8868\u683C\uFF08Excel / CSV\uFF09\u3001Word\u3001Obsidian Markdown \u4E0E JSON\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u65F6\u95F4\u8303\u56F4</label>
      <select id="douban-note-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-note-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u5E74\u4EFD</label>
        <select id="douban-note-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u8D77\u59CB\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-note-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u7ED3\u675F\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-note-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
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
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-note-time-range", panelBody);
      const extra = qs("#douban-note-time-extra", panelBody);
      const syncNoteTime = () => {
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", syncNoteTime);
      syncNoteTime();
      const button = qs("#douban-note-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "note", mode: "note", format });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-note-year", panelBody)?.value || "",
          from: qs("#douban-note-from", panelBody)?.value || "",
          to: qs("#douban-note-to", panelBody)?.value || "",
        });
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
      renderProfileBar(panelBody);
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
        tags: [],
        visibility: "",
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
      // 第 10 轮 §一：以前 mode!=="collect" 一律写"想 X"，于是 /do 页（在读·在看·在听）
      // 抓回来的条目状态是错的。现在按状态码查模型，查不到才退回媒体默认词。
      const code = codeForLabel(actualMedia || selectedMedia, mode) || (MODE_ALIAS_TO_CODE[mode] || "");
      const label = labelForCode(actualMedia || selectedMedia, code);
      if (label) return label;
      return mode === "collect" ? media.statusCollect : media.statusWish;
    }
    // 历史 mode 写法（done/finished/reading/watching/list…）→ 状态码
    const MODE_ALIAS_TO_CODE = {
      done: "collect",
      finished: "collect",
      marking: "do",
      doing: "do",
      reading: "do",
      watching: "do",
      listening: "do",
      want: "wish",
      mark: "wish",
      toread: "wish",
    };
    // 最近一次扫描的容器限定结果，供状态栏/日志如实报告"忽略了列表外 N 个链接"
    let lastListScope = null;
    function getListScopeNotice() {
      return lastListScope ? describeListScope(lastListScope) : "";
    }
    // doc / baseUrl 可注入：一键全量备份是在**当前页面里**用 GM_xmlhttpRequest
    // 抓其它站点（book/movie/music.douban.com）的列表页，抓回来的是字符串。
    // 若解析器写死全局 document，就只能"跳过去再抓一次"，用户要点 6 次按钮。
    // 保持默认值不变，现有调用点（当前页解析）行为完全一致。
    function parseCurrentPageItems(selectedMedia, mode, doc = document, baseUrl = location.href) {
      const items = [];
      const seen = /* @__PURE__ */ new Set();
      // P1-16 修复点：旧版整篇文档扫 a[href*="/subject/"]，豆瓣侧栏「推荐」「相似条目」
      // 与页脚的链接会被一并导出（凭空多出条目 + 一堆缺日期缺评分的半成品行）。
      // 现在只在识别到的列表容器内取锚点；识别失败时 pickListScope 自己退回全页扫描，
      // 不会因为限定过度而一条都导不出来（test_list_scope B.1 守着这条兜底）。
      const scope = pickListScope(doc);
      lastListScope = scope;
      const anchors = scope.anchors;
      anchors.forEach((anchor) => {
        const href = anchor.getAttribute("href");
        if (!href || !/subject\/\d+/.test(href)) return;
        const link = new URL(href, baseUrl).href;
        const subjectId = extractSubjectId(link);
        if (!subjectId || seen.has(subjectId)) return;
        if (!mediaAcceptsLink(selectedMedia, link)) return;
        const actualMedia = detectMediaFromSubjectUrl(link);
        // 第 14 轮 P1b：旧代码在这里「命中任意选择器就 break」，而选择器里有 li——
        // 豆瓣书/影/音列表是 div.item > div.info > ul.title > li > a，于是停在 li，
        // 而 .date（标记日期 + 评分）和 .comment（简评）是 ul.title 的兄弟，读不到。
        // 现在交给 findItemContainer：优先就近的条目级强容器，li 只作兜底。
        const node = findItemContainer(anchor, doc) || anchor;
        const title = extractListItemTitle(anchor, node);
        if (!title) return;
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
          // 第 14 轮 P1：旧实现在这里把 `-` 换成 `/`（照顾 Excel），结果 Notion 整列拒收。
          // 抓取点只统一形状、不判断合法性——判断仍由导出层的 extractCalendarDate 负责。
          item.markedAt = normalizeMarkedAtText(dateClone.textContent);
        }
        const commentEl = qs(".comment", node) || qs(".doulist-subject-comment", node);
        if (commentEl) {
          item.comment = normalizeText(commentEl.textContent);
        }
        const itemTags = extractListItemTags(node);
        if (itemTags.length > 0) {
          item.tags = itemTags;
        }
        const itemVisibility = extractListItemVisibility(node);
        if (itemVisibility) {
          item.visibility = itemVisibility;
        }
        const introEl = qs(".intro", node) || qs(".abstract", node);
        if (introEl) {
          item.intro = normalizeText(introEl.textContent);
          const fallback = parseListIntroFallback(actualMedia, item.intro);
          if (fallback.author && !item.author) item.author = fallback.author;
          if (fallback.creators && !item.creators) item.creators = fallback.creators;
          if (fallback.publisherOrStudio && !item.publisherOrStudio) item.publisherOrStudio = fallback.publisherOrStudio;
          if (fallback.dateText && !item.dateText) item.dateText = fallback.dateText;
          if (fallback.year && !item.year) item.year = fallback.year;
          if (fallback.price && !item.price) item.price = fallback.price;
        }
        seen.add(subjectId);
        items.push(item);
      });
      return items;
    }
    // P1-13：不再伪装 UA。GM_xmlhttpRequest 用真实浏览器指纹请求才最不容易被风控。
    function httpGetText(url) {
      return httpGetTextRaw(url).then((html) => {
        // 样本采集放在**唯一的取数出口**上：列表页、下一页、详情页、日记页都从这里过，
        // 只挂在 fetchWithRetry 上会漏掉第一页与翻页（那些正是"改版"最先暴露的地方）。
        recordPageSample(url, html);
        return html;
      });
    }
    function httpGetTextRaw(url) {
      if (isExtensionRuntime()) {
        return sendExtensionFetch({
          url,
          timeoutMs: REQUEST_TIMEOUT_MS,
          anonymous: false,
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          },
        }).then((res) => {
          if (res.text) return res.text;
          throw new Error(`HTTP ${res.status || 0}`);
        });
      }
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
          const contentType = resp.headers.get("content-type") || "";
          return resp.arrayBuffer().then((buf) => decodeHtmlBytes(new Uint8Array(buf), contentType).text);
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
    // ---------- 页面样本与诊断包（第 9 轮 §八） ----------
    //
    // 为什么脚本自己要做这件事：豆瓣一改版，"某一列抓不到"就只有一份真实页面能说明白。
    // 让用户 F12 → Copy outerHTML 是不现实的（他们已经在自动化环境里被 chrome-extension
    // 与"另存网页"折腾过一轮了），所以把样本采集放在抓取链路上，面板上一个按钮打包带走。
    // 上限是硬要求：样本**绝不无界增长**，宁少不多。
    const DIAGNOSTIC_SAMPLE_LIMIT = 12;
    const DIAGNOSTIC_SAMPLE_BYTES = 300000;
    const diagnosticSamples = [];
    function classifySampleUrl(url) {
      const u = String(url || '');
      if (/\/subject\/\d+/.test(u)) {
        if (/book\.douban/.test(u)) return 'book-detail';
        if (/movie\.douban/.test(u)) return 'movie-detail';
        if (/music\.douban/.test(u)) return 'music-detail';
        return 'subject-detail';
      }
      if (/\/note\/\d+/.test(u)) return 'note-detail';
      if (/\/status\/\d+/.test(u)) return 'broadcast-detail';
      if (/\/statuses/.test(u)) return 'broadcast-list';
      if (/\/notes/.test(u)) return 'note-list';
      if (/\/collect|\/do|\/wish/.test(u)) return 'subject-list';
      return 'other';
    }
    function recordPageSample(url, html) {
      try {
        const text = String(html || '');
        if (!text) return;
        const kind = classifySampleUrl(url);
        // 同类样本只留最近几份，不同类之间互不挤占（否则详情页会把列表页全顶掉）
        const sameKind = diagnosticSamples.filter((x) => x.kind === kind);
        if (sameKind.length >= 4) {
          const oldest = sameKind[0];
          const i = diagnosticSamples.indexOf(oldest);
          if (i >= 0) diagnosticSamples.splice(i, 1);
        }
        while (diagnosticSamples.length >= DIAGNOSTIC_SAMPLE_LIMIT) diagnosticSamples.shift();
        const existing = diagnosticSamples.findIndex((x) => x.url === url);
        if (existing >= 0) diagnosticSamples.splice(existing, 1);
        diagnosticSamples.push({
          url,
          kind,
          capturedAt: new Date().toISOString(),
          bytes: text.length,
          truncated: text.length > DIAGNOSTIC_SAMPLE_BYTES,
          html: text.slice(0, DIAGNOSTIC_SAMPLE_BYTES),
        });
      } catch (_) {
        // 采集失败绝不能影响抓取本身
      }
    }
    function diagnosticSummary() {
      const byKind = {};
      for (const x of diagnosticSamples) byKind[x.kind] = (byKind[x.kind] || 0) + 1;
      return {
        version: SCRIPT_VERSION,
        collectedAt: new Date().toISOString(),
        userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
        pageUrl: typeof location !== 'undefined' ? location.href : '',
        samples: diagnosticSamples.map((x) => ({ url: x.url, kind: x.kind, bytes: x.bytes, truncated: x.truncated, capturedAt: x.capturedAt })),
        byKind,
        archives: (() => {
          try {
            const info = collectArchiveEntries();
            return { count: info.totals.count, items: info.totals.items, bytes: info.totals.bytes, corrupt: info.corrupt.length, storageUnavailable: Boolean(info.storageUnavailable) };
          } catch (_) {
            return { error: '读不出存档' };
          }
        })(),
      };
    }
    function buildDiagnosticZip(options = {}) {
      const includePersonalBodies = Boolean(options.includePersonalBodies);
      const allRedactions = [];
      // 每一段要进包的 HTML 都必须先过隐私层：凭据/手机号/邮箱/个人评分恒定脱敏，
      // 日记与广播正文默认移除（§三-4「未经同意不得包含日记正文」）。
      const prepare = (html) => {
        let text = String(html === undefined || html === null ? '' : html);
        if (!includePersonalBodies && looksLikePersonalBodyPage(text)) {
          text = stripPersonalBodies(text).text;
        }
        const red = redactSensitive(text);
        for (const r of red.redactions) {
          const hit = allRedactions.find((x) => x.type === r.type);
          if (hit) hit.count += r.count;
          else allRedactions.push({ ...r });
        }
        return red.text;
      };
      const summary = diagnosticSummary();
      summary.privacy = buildPrivacyStamp({
        redactions: allRedactions,
        includePersonalBodies,
        samples: summary.samples,
        limits: { count: DIAGNOSTIC_SAMPLE_LIMIT, bytes: DIAGNOSTIC_SAMPLE_BYTES },
      });
      const entries = [
        {
          name: 'README.txt',
          data: buildDiagnosticDisclosure({
            version: summary.version,
            collectedAt: summary.collectedAt,
            pageUrl: summary.pageUrl,
            userAgent: summary.userAgent,
            samples: summary.samples,
            sampleLimit: DIAGNOSTIC_SAMPLE_LIMIT,
            sampleByteLimit: DIAGNOSTIC_SAMPLE_BYTES,
            includePersonalBodies,
          }),
          // 旧版把说明直接写在代码里（含"样本里含你自己的 Cookie 无关内容"这种误导性说法），
          // 现在收敛到 src/diagnostic-privacy.mjs，让隐私口径能被单测指名验证。
          /* eslint-disable */
          /* legacy: [
            '豆瓣导出工具 · 诊断包',
            '',
            `版本：${summary.version}`,
            `生成时间：${summary.collectedAt}`,
            `当前页面：${summary.pageUrl}`,
            `浏览器：${summary.userAgent}`,
            '',
            '这个包是用来定位「某一列抓不到」的：',
            '· this-page.html     —— 你点按钮时所在页面的原始 HTML',
            '· samples/NN-*.html  —— 本轮抓取实际拿到的豆瓣页面（列表页 / 详情页各留几份）',
            '· summary.json       —— 样本清单与本地断点存档概况',
            '',
            `本轮共留了 ${summary.samples.length} 份页面样本（上限 ${DIAGNOSTIC_SAMPLE_LIMIT} 份，单份上限 ${DIAGNOSTIC_SAMPLE_BYTES} 字符，超出会截断并在 summary.json 里标 truncated）。`,
            '样本里含你自己的 Cookie 无关内容，但会带用户名与条目链接 —— 只发给要帮你排错的人。',
          ].join('\n'),
          */
        },
        { name: 'summary.json', data: JSON.stringify(summary, null, 2) },
        {
          name: 'this-page.html',
          data: (() => {
            try {
              return prepare(String(document.documentElement?.outerHTML || '')).slice(0, DIAGNOSTIC_SAMPLE_BYTES);
            } catch (_) {
              return '（读不到当前页面 DOM）';
            }
          })(),
        },
      ];
      diagnosticSamples.forEach((x, i) => {
        const slug = String(x.url).replace(/^https?:\/\//, '').replace(/[^\w.\/-]+/g, '_').slice(-90);
        entries.push({ name: `samples/${String(i + 1).padStart(2, '0')}-${x.kind}-${slug}.html`, data: prepare(x.html) });
      });
      const seen = new Set();
      const safe = entries.filter((e) => {
        if (seen.has(e.name)) return false;
        seen.add(e.name);
        return true;
      });
      return { fileName: `douban-diagnostic-${SCRIPT_VERSION}.zip`, mimeType: 'application/zip', files: safe };
    }
    function mountDiagnosticRow(panel) {
      const foot = panel.querySelector('[data-dbx-diag-foot]');
      if (!foot || foot.dataset.mounted) return;
      foot.dataset.mounted = '1';
      const line = document.createElement('div');
      line.style.cssText = 'display:flex;gap:6px;align-items:center;';
      const hint = document.createElement('span');
      hint.style.cssText = 'flex:1;';
      hint.textContent = '\u67d0\u5217\u6293\u4e0d\u5230\uff1f\u5148\u628a\u771f\u5b9e\u9875\u9762\u6837\u672c\u53d1\u7ed9\u5e2e\u4f60\u6392\u9519\u7684\u4eba';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'douban-diagnostic-button';
      btn.textContent = '\u5bfc\u51fa\u8bca\u65ad\u5305';
      btn.style.cssText = 'border:1px solid #bcd;background:#f4f8ff;color:#2b6cb0;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;';
      btn.addEventListener('click', () => downloadDiagnosticPackage());
      line.appendChild(hint);
      line.appendChild(btn);
      foot.appendChild(line);
    }

    // ── 第 12 轮 T2：更新状态要看得见 ────────────────────────────────────
    // 用户报"每次都要手动重装"时，我们其实无从分辨他走的是哪条安装路径：
    // 从 .user.js 直链装的会自动跟进，新建脚本粘贴装的永远不会。
    // 所以这一行必须自己回答"我这版是多少、能不能自动更新"，否则光靠 README 讲不清。
    // 挂在面板外壳（[data-dbx-diag-foot]）上而不是会被重画的正文里，理由同诊断包出口。
    const UPDATE_META_URL = RAW_BASE + 'main/script.meta.js';
    const UPDATE_DOWNLOAD_URL = RAW_BASE + 'main/script.user.js';
    let updateCheckInFlight = false;

    function currentInstallChannel() {
      if (isExtensionRuntime()) {
        return {
          version: getExtensionVersion(SCRIPT_VERSION),
          canAutoUpdate: true,
          kind: 'extension',
          label: '浏览器扩展（Chrome / Edge）',
          detail: '当前以独立浏览器扩展模式运行，不依赖油猴/脚本猫等脚本管理器。',
          updateUrl: '',
          downloadUrl: ''
        };
      }
      let script = {};
      try {
        script = (typeof GM_info === 'object' && GM_info && GM_info.script) || {};
      } catch (_) {
        script = {};
      }
      return describeInstallChannel({
        version: script.version || SCRIPT_VERSION,
        // 管理器字段名不统一：Tampermonkey 是 updateURL，Violentmonkey 走 camelCase
        updateUrl: script.updateURL || script.updateUrl || '',
        downloadUrl: script.downloadURL || script.downloadUrl || ''
      });
    }

    // 更新检查是一次纯读操作：不带 cookie（anonymous）、不动用户数据、失败也不影响导出。
    // 不复用 httpGetTextRaw —— 那条会把 GitHub 的响应记成"页面样本"，污染改版检测。
    function fetchUpdateMeta(url) {
      if (isExtensionRuntime()) {
        return sendExtensionFetch({
          url,
          timeoutMs: 15000,
          anonymous: true,
          headers: { 'Cache-Control': 'no-cache' }
        }).then((res) => {
          if (res.text) return res.text;
          throw Object.assign(new Error('HTTP ' + (res.status || 0)), { httpStatus: res.status || 0 });
        });
      }
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === 'function') {
          GM_xmlhttpRequest({
            method: 'GET',
            url,
            timeout: 15000,
            anonymous: true,
            headers: { 'Cache-Control': 'no-cache' },
            onload(res) {
              if (res && res.status >= 200 && res.status < 400 && res.responseText) {
                resolve(res.responseText);
              } else {
                reject(Object.assign(new Error('HTTP ' + ((res && res.status) || 0)), {
                  httpStatus: (res && res.status) || 0
                }));
              }
            },
            onerror(err) {
              reject(err || new Error('network error'));
            },
            ontimeout() {
              reject(new Error('\u8D85\u65F6'));
            }
          });
          return;
        }
        fetch(url, { cache: 'no-store', credentials: 'omit' })
          .then((resp) => {
            if (!resp.ok) {
              reject(Object.assign(new Error('HTTP ' + resp.status), { httpStatus: resp.status }));
              return;
            }
            return resp.text().then((text) => resolve(text));
          })
          .catch((err) => reject(err));
      });
    }

    function checkForScriptUpdate() {
      const channel = currentInstallChannel();
      const target = channel.updateUrl && /\.meta\.js/.test(channel.updateUrl)
        ? channel.updateUrl
        : UPDATE_META_URL;
      updateCheckInFlight = true;
      return fetchUpdateMeta(target)
        .then((text) => {
          const latest = readMetaDirective(text, '@version');
          if (!latest) {
            // 拉到了内容却没有 @version：多半是 CDN/代理返回了一段错误页，
            // 这仍然算"检查失败"，不能当成"没有新版"。
            throw Object.assign(new Error('\u8fd4\u56de\u5185\u5bb9\u91cc\u6ca1\u6709 @version'), {
              reason: '\u8fd4\u56de\u5185\u5bb9\u91cc\u6ca1\u6709 @version'
            });
          }
          const cmp = compareVersions(latest, channel.version);
          if (cmp > 0) {
            return {
              status: 'available',
              version: channel.version,
              latest,
              downloadUrl: channel.downloadUrl || UPDATE_DOWNLOAD_URL
            };
          }
          if (cmp < 0) {
            return { status: 'ahead', version: channel.version, latest };
          }
          return { status: 'current', version: channel.version, latest };
        })
        .catch((err) => ({
          status: 'failed',
          version: channel.version,
          reason: (err && (err.reason || err.message)) || String(err || ''),
          httpStatus: (err && err.httpStatus) || 0,
          fallbacks: updateFallbacks()
        }))
        .then((result) => {
          updateCheckInFlight = false;
          return result;
        });
    }

    function mountUpdateRow(panel) {
      const foot = panel.querySelector('[data-dbx-diag-foot]');
      if (!foot || foot.dataset.updateMounted) return;
      foot.dataset.updateMounted = '1';

      const channel = currentInstallChannel();
      const row = document.createElement('div');
      row.setAttribute('data-dbx-update-row', '1');
      row.style.cssText = 'margin-bottom:6px;';

      const line = document.createElement('div');
      line.style.cssText = 'display:flex;gap:6px;align-items:center;';

      const badge = document.createElement('span');
      badge.setAttribute('data-dbx-update-status', '1');
      badge.style.cssText = 'flex:1;color:#666;';
      badge.textContent = 'v' + channel.version + ' \u00b7 ' + channel.label;
      badge.title = channel.detail;

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'douban-update-check-button';
      btn.textContent = '\u68c0\u67e5\u66f4\u65b0';
      btn.style.cssText = 'flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;';
      line.appendChild(badge);
      line.appendChild(btn);
      row.appendChild(line);

      const resultBox = document.createElement('div');
      resultBox.setAttribute('data-dbx-update-result', '1');
      resultBox.style.cssText = 'display:none;margin-top:5px;font-size:11px;line-height:1.5;';
      row.appendChild(resultBox);

      // 手动粘贴装的这份没有更新源，所以直接把"改成能自动更新"的那条链接放到眼前。
      if (!channel.canAutoUpdate) {
        const fix = document.createElement('a');
        fix.href = UPDATE_DOWNLOAD_URL;
        fix.target = '_blank';
        fix.rel = 'noopener';
        fix.textContent = '\u6539\u7528\u5b98\u65b9\u94fe\u63a5\u91cd\u88c5\uff08\u4ee5\u540e\u81ea\u52a8\u8ddf\u8fdb\uff09';
        fix.style.cssText = 'display:inline-block;margin-top:5px;font-size:11px;color:#2b6cb0;';
        row.appendChild(fix);
      }

      const render = (r) => {
        resultBox.style.display = 'block';
        resultBox.textContent = '';
        const text = document.createElement('span');
        // 带上时刻：用户需要知道这条结论是刚查的还是几分钟前的（面板会一直开着）
        const now = new Date();
        const pad = (n) => (n < 10 ? '0' + n : String(n));
        text.textContent = r.text + ' \uff08' + pad(now.getHours()) + ':' + pad(now.getMinutes()) + '\uff09';
        const toneColor = { ok: '#2f7d32', new: '#2b6cb0', warn: '#b7791f', error: '#c53030' };
        text.style.color = toneColor[r.tone] || '#666';
        resultBox.appendChild(text);
        if (r.downloadUrl) {
          const go = document.createElement('a');
          go.href = r.downloadUrl;
          go.target = '_blank';
          go.rel = 'noopener';
          go.textContent = ' \u5347\u7ea7';
          go.style.cssText = 'color:#2b6cb0;text-decoration:underline;';
          resultBox.appendChild(go);
        }
        if (r.fallbacks && r.fallbacks.length) {
          r.fallbacks.forEach((f) => {
            const a = document.createElement('a');
            a.href = f.url;
            a.target = '_blank';
            a.rel = 'noopener';
            a.textContent = '\u5907\u7528\uff1a' + f.label + '  ';
            a.style.cssText = 'display:inline-block;margin-top:3px;margin-right:8px;color:#2b6cb0;';
            resultBox.appendChild(a);
          });
        }
      };

      btn.addEventListener('click', () => {
        if (updateCheckInFlight) return;
        updateCheckInFlight = true;
        btn.disabled = true;
        const prev = btn.textContent;
        btn.textContent = '\u68c0\u67e5\u4e2d\u2026';
        checkForScriptUpdate().then((result) => {
          const shown = formatUpdateCheck(result);
          render(shown);
          btn.disabled = false;
          btn.textContent = prev;
        });
      });

      foot.appendChild(row);
    }

    function setDiagnosticNote(text) {
      try {
        const host = document.querySelector('[data-dbx-diag-foot]');
        if (!host) return;
        let note = host.querySelector('[data-dbx-diag-note]');
        if (!note) {
          note = document.createElement('div');
          note.setAttribute('data-dbx-diag-note', '1');
          note.style.cssText = 'margin-top:6px;color:#2b6cb0;';
          host.appendChild(note);
        }
        note.textContent = text;
      } catch (_) {
        // 反馈失败不影响下载本身
      }
    }
    // 诊断包由用户当场点按钮触发（这条已经满足"不得自动上传/自动生成"），
    // 但"日记正文要不要放进去"必须当场问一句：默认不含，勾选才含（§三-4）。
    function downloadDiagnosticPackage() {
      return new Promise((resolve) => {
        const consent = document.createElement("label");
        consent.style.cssText = "display:flex;gap:6px;align-items:flex-start;margin:8px 0 0 0;font-size:13px;";
        consent.innerHTML = '<input type="checkbox" style="margin-top:3px;">';
        const consentText = document.createElement("span");
        consentText.textContent = "把日记 / 广播的正文原样放进诊断包（默认不放）。凭据、手机号、邮箱、个人评分与短评无论勾不勾都会被脱敏。";
        consent.appendChild(consentText);
        openDialog(document, {
          title: "导出诊断包",
          description: "诊断包只在你本地生成，不会上传。里面是当前页面与本轮抓取到的豆瓣页面样本，用于定位「某一列抓不到」。",
          contentNodes: [consent],
          actions: [
            { value: "cancel", label: "取消", kind: "secondary" },
            { value: "ok", label: "生成并下载", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              setDiagnosticNote("已取消：没有生成诊断包。");
              resolve(false);
              return;
            }
            resolve(deliverDiagnosticZip(consent.querySelector("input")?.checked));
          },
        });
      });
    }

    function deliverDiagnosticZip(includePersonalBodies) {
      try {
        const pkg = buildDiagnosticZip({ includePersonalBodies });
        const url = createBlobUrl(createZip(pkg.files.map((f) => ({ name: f.name, data: f.data }))), 'application/zip');
        triggerDownload(url, pkg.fileName);
        // 反馈写在诊断入口那一行，**不要覆盖状态区**：那里正显示着"导出完成 / 抓了多少条"，
        // 用户点诊断包往往就在导出完之后，把结论冲掉等于毁掉刚拿到的信息。
        setDiagnosticNote(
          `已导出 ${pkg.fileName}（含 ${Math.max(0, pkg.files.length - 3)} 份页面样本，${includePersonalBodies ? "含日记/广播正文" : "未含日记与广播正文"}）`
        );
        return true;
      } catch (error) {
        console.warn('[豆瓣备份] 诊断包导出失败：', error);
        alert(`诊断包导出失败：${error?.message || error}`);
        return false;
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
      const titleResult = extractDetailTitle(doc, item.title || "");
      const title = titleResult.title || item.title;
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
      const pickSafeIndentSummary = () => {
        const candidates = qsa(".related_info .indent", doc);
        for (const el of candidates) {
          if (el.closest && el.closest("#comments-section, .comment-list, .track-list, #reviews")) continue;
          if (el.querySelector && el.querySelector(".comment-item, .comment-info, .comment-vote")) continue;
          const hiddenAll = qs("span.all.hidden", el);
          const raw = (hiddenAll || el).textContent || "";
          // 防护：豆瓣音乐无官方简介时，.related_info .indent 可能落到短评区（含“N 有用 昵称 YYYY-MM-DD”）
          if (/\d+\s+有用\s+\S+\s+\d{4}-\d{2}-\d{2}/.test(raw)) continue;
          const cleaned = normalizeText(raw);
          if (cleaned) return cleaned;
        }
        return "";
      };
      const summary = normalizeText(
        qs(
          "#link-report-intra span.all.hidden",
          doc
        )?.textContent || qs(
          '#link-report span[property="v:summary"]',
          doc
        )?.textContent || qs(
          '#link-report [property="v:summary"]',
          doc
        )?.textContent || qs(
          '[property="v:summary"]',
          doc
        )?.textContent
      ) || pickSafeIndentSummary();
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
      let pages = "";
      let series = "";
      let medium = "";
      let discCount = "";
      let originalTitle = "";
      let language = "";
      let director = "";
      let writers = "";
      let casts = "";
      let imdb = "";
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
        // 第 9 轮：页数与丛书是 #info 里真实存在的标签（`<span class="pl">页数:</span>`
        // / `丛书:`），以前根本没取，导出模型却列着「流派/类型」这种书页拿不到的字段。
        pages = getInfoValue(
          infoMap,
          [
            "\u9875\u6570",
            "Pages"
          ]
        );
        series = getInfoValue(
          infoMap,
          [
            "\u4E66\u7CFB",
            "\u4ECE\u4E66"
          ]
        );
        originalTitle = getInfoValue(
          infoMap,
          [
            "\u539F\u4F5C\u540D",
            "\u539F\u6587\u540D"
          ]
        );
        // 豆瓣书页没有「类型/流派」字段。宁可留空，也不要拿丛书名或标签去冒充类型。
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
        // 第 9 轮：导演 / 编剧 / 主演 是三个不同的角色，旧实现只取了导演塞进「创作者」，
        // 于是 Notion 里「主演」永远是空的、编剧列着导演名字。豆瓣电影页 #info 里
        // 就是三个独立的 `<span class="pl">`，逐个取即可（多个链接由 extractInfoMap 拼成 "A / B"）。
        director = getInfoValue(
          infoMap,
          ["\u5BFC\u6F14", "Director"]
        );
        writers = getInfoValue(
          infoMap,
          ["\u7F16\u5267", "Writer", "Writers"]
        );
        casts = getInfoValue(
          infoMap,
          ["\u4E3B\u6F14", "Actor", "Actors", "\u6F14\u5458"]
        );
        // creators 保留给旧格式（表格/JSON 的「创作者」列）——等于导演，不是三种人混一锅
        creators = director || writers || casts || item.intro || "";
        imdb = getInfoValue(
          infoMap,
          ["IMDb"]
        );
        language = getInfoValue(
          infoMap,
          [
            "\u8BED\u8A00",
            "Language"
          ]
        );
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
        identifier = imdb;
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
        ) || parseListIntroFallback("music", item.intro).creators || item.intro || "";
        originalTitle = getInfoValue(
          infoMap,
          [
            "\u53C8\u540D",
            "\u522B\u540D",
            "\u526F\u6807\u9898",
            "\u539F\u4F5C\u540D"
          ]
        );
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
        medium = getInfoValue(
          infoMap,
          [
            "\u4ECB\u8D28",
            "Format"
          ]
        );
        discCount = getInfoValue(
          infoMap,
          [
            "\u5531\u7247\u6570",
            "\u789F\u7247\u6570"
          ]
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
        pages: normalizeText(pages),
        series: normalizeText(series),
        medium: normalizeText(medium),
        discCount: normalizeText(discCount),
        director: normalizeText(director),
        writers: normalizeText(writers),
        casts: normalizeText(casts),
        imdb: normalizeText(imdb),
        originalTitle: normalizeText(originalTitle),
        language: normalizeText(language),
        rawInfo: infoMap,
        // 状态词表只有 pending/running/completed/failed/skipped；写 "ok" 会被
        // normalizeFetchStatus 归到 pending，看起来就像"没抓过"。真正的 completed
        // 由 enrichItem 落，这里只是别让解析结果带着词表外的值出去。
        fetchStatus: "skipped",
        fetchError: "",
        encodingStatus: titleResult.encodingStatus === "ok" && detectEncodingIssues(`${creators} ${summary}`).hasIssues
          ? "suspected-mojibake"
          : titleResult.encodingStatus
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
        renderOverlayProgress({
          phase: `\u8865\u5168\u8BE6\u60C5\u9875 (${snap.done}/${snap.total})`,
          percent: snap.percent,
          etaMs: snap.etaMs,
          tone: "active",
        });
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
            // 发请求之前先写 running 并落盘一次。
            // 差别很具体：旧代码在"请求发出但没返回"时条目仍是 pending，
            // 用户中途关页面再回来，看不出这条是"没轮到"还是"抓到一半断了"；
            // 现在 running 会被存档记住，续传时它仍是待补（不是 completed），
            // 而账目里能区分"排队中"与"上一轮被中断"。
            if (markEnrichmentRunning(item)) await flushCheckpoint(false);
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
    function getRawNextPageHref(root = document) {
      const selectors = [
        ".paginator span.next a",
        ".paginator .next a",
        "span.next a",
        "a.next",
        ".next a"
      ];
      for (const selector of selectors) {
        const anchor = qs(selector, root);
        if (anchor && anchor.getAttribute("href")) {
          return anchor.getAttribute("href");
        }
      }
      return "";
    }
    function buildNextPageUrl(nextHref, runId, media, mode, format, sourceId, timeSpec = null) {
      const nextUrl = new URL(
        nextHref,
        location.href
      );
      applyExportParams(nextUrl, { sourceId, media, mode, format, runId });
      if (timeSpec && timeSpec.mode && timeSpec.mode !== TIME_FILTER_MODES.ALL) {
        applyTimeFilterParams(nextUrl, timeSpec);
      }
      return nextUrl.toString();
    }
    function getNextPageUrl(runId, media, mode, format, sourceId, timeSpec = null) {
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
        sourceId,
        timeSpec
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
    function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats, options) {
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
        selectedFormats,
        // 方案里的自定义列名从这里进产物：只改表头文字，取数键不变
        options || {}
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
        // 分库时用库名当文件名（豆瓣书籍.csv / 豆瓣日记.csv）：
        // Notion 的 CSV 导入拿文件名当数据库名，用 douban-book-collect-….notion.csv
        // 就得每次导入后手动改名——一个 3 秒的动作，做 5 次就很烦。
        const bundle = pureDownloads.notion.bundle;
        if (bundle) {
          downloads.notion = {
            fileName: bundle.fileName,
            url: createBlobUrl(bundle.content, "application/zip"),
            perDatabase: pureDownloads.notion.perDatabase,
            database: pureDownloads.notion.database,
            // zip 形态：正文走 .md 页面，CSV 只是属性表
            bundle,
            // 不再为 zip 里已经装着的那份 CSV 额外建一个 Blob URL：
            // 多建等于白占内存，也会被 E2E 的"每个交付物恰好一个 URL"抓到（E2E.35）。
            csvFileName: pureDownloads.notion.fileName,
          };
        } else {
          downloads.notion = {
            fileName: pureDownloads.notion.fileName || `${base}.notion.csv`,
            url: createBlobUrl(
              pureDownloads.notion.content,
              "text/csv;charset=utf-8;"
            ),
            perDatabase: pureDownloads.notion.perDatabase,
            database: pureDownloads.notion.database,
          };
        }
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
    const SUBJECT_MEDIA_CN = { book: "\u4e66\u7c4d", movie: "\u7535\u5f71", music: "\u97f3\u4e50" };

    /**
     * 字段对话框**该展示哪些勾选**（第 15 轮 · 用户体验）。
     *
     * 与 collectFieldOptions 的分工是刻意的，别合并：
     *   · collectFieldOptions = 「这一批允许出现哪些列」——权限全集，导出层与方案对账都读它；
     *   · 本函数 = 「对话框默认列出哪些勾选」——纯展示层，把这一类别永远不会出值的列收起来。
     * 若把过滤做到权限层，用户方案里存过的列会被 reconcile 静默裁掉，
     * 正是第 5 / 6 轮那个「对话框里没有 ⇒ 永远勾不上 ⇒ 列被悄悄吃掉」的坑。
     * 所以：被收起的列仍然算 allowed，且界面上可以一键展开。
     */
    /** 各类别"默认列出 / 自动收起"的列数，供范围摘要与预览框共用 */
    function dialogColumnCounts() {
      const out = {};
      for (const media of SUBJECT_MEDIA) {
        const plan = collectFieldDialogPlan(media);
        out[media] = { shown: plan.shown.length, hidden: plan.hidden.length };
      }
      return out;
    }

    function collectFieldDialogPlan(selectedMedia) {
      if (!SUBJECT_MEDIA.includes(selectedMedia)) {
        return { shown: collectFieldOptions(selectedMedia), hidden: [] };
      }
      const plan = mediaFieldPlan(selectedMedia);
      return { shown: plan.shown, hidden: plan.hidden };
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
      if (selectedMedia === "backup") {
        // 一键备份的字段对话框必须一次覆盖**全部三类列**（通用 + 日记 + 广播）。
        // 少给一个 id 的后果和第 5 轮 E2E.56、第 6 轮 E2E.59 撞到的一样：
        // 表头过滤是 selectedFields.has(id)，对话框里没有 ⇒ 永远勾不上 ⇒
        // 那一列在真实产物里被静默吃掉，而单测（selectedFields=null）全绿。
        const byKey = new Map(options.map((o) => [o.key, o]));
        const addOrMerge = (f, suffix, required) => {
          const hit = byKey.get(f.id);
          if (hit) {
            // 日记与广播共用同一个 id（bodyMarkdown / publishedAt / images...），
            // 一个勾选控制两处表头，标签里说清楚，别摆两个长得一样的复选框
            hit.label = `${hit.label}${suffix}`;
            hit.required = hit.required || required;
            return;
          }
          const opt = { key: f.id, label: `${f.label}${suffix}`, required };
          options.push(opt);
          byKey.set(f.id, opt);
        };
        NOTE_FIELD_SCHEMA.forEach((f) => addOrMerge(f, "\uFF08\u65E5\u8BB0\uFF09", f.id === "bodyMarkdown"));
        BROADCAST_FIELD_SCHEMA.forEach((f) =>
          addOrMerge(f, byKey.get(f.id) && String(byKey.get(f.id).label).includes("\uFF08") ? "/\u5E7F\u64AD\uFF09" : "\uFF08\u5E7F\u64AD\uFF09", f.id === "bodyMarkdown")
        );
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
    // ---------- 第 7 轮：导出方案（Profile）接线 ----------
    // 这一层只做三件事：把 store/UI 建起来、把面板上的方案条挂上去、把方案翻译成
    // "这一次导出要怎么跑"。字段/格式/时间/详情页/列名的语义全在 export-profile.mjs，
    // 渲染细节全在 profile-ui.mjs，装配层不留第二份判断（否则迟早两边不一致）。
    const profileBars = [];
    let profileUiHandle = null;
    function profileFieldUniverse() {
      // 字段全集取 backup 的并集（含日记 / 广播列）：同一份方案要同时管单类导出和
      // 一键备份，若按入口分别取集合，切个入口列就会莫名其妙变了。
      return collectFieldOptions("backup");
    }
    function profileTaskUniverse() {
      return backupTaskDefinitions().map((task) => task.key);
    }
    function isProfileAutoRun() {
      try {
        const storage = prefStorage();
        return storage ? storage.getItem(PROFILE_AUTO_RUN_KEY) === "1" : false;
      } catch (error) {
        return false;
      }
    }
    function setProfileAutoRun(value) {
      try {
        const storage = prefStorage();
        if (!storage) return false;
        if (value) storage.setItem(PROFILE_AUTO_RUN_KEY, "1");
        else storage.removeItem(PROFILE_AUTO_RUN_KEY);
        return true;
      } catch (error) {
        // 写不进偏好只是"下次还要弹确认"，不该打扰导出
        return false;
      }
    }
    function activeProfile() {
      try {
        return profileUi().storeActive();
      } catch (error) {
        return null;
      }
    }
    function profileUi() {
      if (profileUiHandle) return profileUiHandle;
      const store = createProfileStore(prefStorage(), {
        key: PROFILES_PREF_KEY,
        logger: (kind, detail) => console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-${kind}: ${detail}`),
      });
      profileUiHandle = createProfileUi({
        scopeLabels: scopeLabelMap,
        document,
        store,
        fieldOptions: profileFieldUniverse,
        formatOptions: () => FORMAT_OPTIONS,
        taskKeys: profileTaskUniverse,
        isAutoRun: isProfileAutoRun,
        setAutoRun: setProfileAutoRun,
        downloadText: (fileName, text, mimeType) => {
          const url = createBlobUrl(text, mimeType || "application/json;charset=utf-8;");
          triggerDownload(url, fileName);
        },
        onNotice: (message) => {
          console.log(`[\u8C46\u74E3\u5907\u4EFD] ${message}`);
          try {
            setOverlayStatus(message);
          } catch (error) {
            /* 状态栏不可用时只留控制台 */
          }
        },
        onChanged: () => {
          for (const bar of profileBars) {
            try {
              bar.refresh();
            } catch (error) {
              /* 某个面板已卸载 */
            }
          }
        },
      });
      // 装配层需要一个不依赖 UI 的入口拿当前方案（UI 只暴露 planForRun）
      profileUiHandle.storeActive = () => store.active();
      profileUiHandle.storeRef = store;
      return profileUiHandle;
    }
    /** 在面板里插入"导出方案"行。必须在 panelBody.innerHTML 赋值之后调用。 */
    function renderProfileBar(panelBody) {
      if (!panelBody) return;
      try {
        const bar = profileUi().renderBar(panelBody);
        if (bar) profileBars.push(bar);
      } catch (error) {
        console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-bar-failed: ${String((error && error.message) || error)}`);
      }
    }
    /**
     * 方案 → 这一轮的计划。取不到方案时返回 null，调用方退回原有的"逐项弹确认"路径，
     * 绝不让方案层的故障把导出本身带崩。
     */
    function profileRunPlan() {
      try {
        return profileUi().planForRun();
      } catch (error) {
        console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-plan-failed: ${String((error && error.message) || error)}`);
        return null;
      }
    }
    /** 面板勾了"直接导出"才跳过确认对话框；其它情况一律照旧弹窗 */
    function profileAutoPlan() {
      if (!isProfileAutoRun()) return null;
      return profileRunPlan();
    }
    /**
     * "按方案直接导出"打开时算出这一轮的选择；任何一项凑不齐就返回 null，
     * 让调用方退回逐项确认——静默导出一张空表比多弹一个对话框严重得多。
     */
    /** 日记 / 广播专属列的分组：这两组只在本次真有条目时才进表头，所以最容易被方案"漏掉" */
    function conditionalFieldGroups() {
      return [
        { label: "\u65e5\u8bb0\u4e13\u5c5e\u5217", ids: NOTE_FIELD_IDS },
        { label: "\u5e7f\u64ad\u4e13\u5c5e\u5217", ids: BROADCAST_FIELD_IDS },
      ];
    }
    /** 补齐说明 → 一句人话（自动直导走 overlay 状态，字段对话框走 notice） */
    function filledFieldsNote(reconcile) {
      const filled = (reconcile && reconcile.filled) || [];
      const partial = (reconcile && reconcile.partial) || [];
      const omitted = (reconcile && reconcile.omitted) || [];
      const parts = [];
      if (filled.length) {
        parts.push(
          `\u65b9\u6848\u91cc\u6ca1\u63d0\u53ca${filled.map((g) => `${g.label}\uff08${g.ids.length} \u5217\uff09`).join("\u3001")}\uff0c\u5df2\u6309\u672c\u6b21\u5185\u5bb9\u81ea\u52a8\u8865\u9f50`,
        );
      }
      if (partial.length) {
        // 轻量方案下唯一被破例带回来的东西：正文与时间。必须说明，不然像脚本自作主张
        parts.push(
          `\u65b9\u6848\u6ca1\u6709\u63d0\u53ca${partial.map((g) => g.label).join("\u3001")}\uff0c\u4f46\u6b63\u6587\u4e0e\u53d1\u5e03\u65f6\u95f4\u4e22\u4e86\u5c31\u7b49\u4e8e\u6ca1\u5907\u4efd\u5185\u5bb9\uff0c\u5df2\u4fdd\u7559\uff1b\u5176\u4f59\u4e13\u5c5e\u5217\u6309\u65b9\u6848\u7701\u7565`,
        );
      } else if (omitted.length) {
        parts.push(`\u65b9\u6848\u672a\u5305\u542b${omitted.map((g) => `${g.label}\uff08${g.ids.length} \u5217\uff09`).join("\u3001")}\uff0c\u672c\u6b21\u5df2\u7701\u7565`);
      }
      return parts.join("\uff1b");
    }
    function autoSelectionFor(selectedMedia) {
      const plan = profileAutoPlan();
      if (!plan) return null;
      const options = collectFieldOptions(selectedMedia);
      const allowed = new Set(options.map((o) => o.key));
      // 不是简单取交集：方案可能是在别的媒体场景下建的，交集会把这一批的专属列裁光
      const reconcile = reconcileProfileFields(plan.fields, allowed, conditionalFieldGroups());
      const fields = reconcile.fields;
      for (const o of options) {
        if (o.required) fields.add(o.key);
      }
      if (!fields.size || !plan.formats || plan.formats.size === 0) return null;
      const note = filledFieldsNote(reconcile);
      return {
        fields,
        formats: plan.formats,
        notes: note ? [...(plan.notes || []), note] : plan.notes,
        columnLabels: plan.columnLabels,
      };
    }
    /**
     * 列名与"要不要跳过确认"是两件事：列名属于方案本身，用户没勾那个复选框不该改变它。
     * 两条路都取方案列名，但只解析一次（resolveRunPlan 不是免费的，导出主路径上别白跑）。
     */
    function autoRunColumnLabels(auto) {
      if (auto && auto.columnLabels) return auto.columnLabels;
      return (profileRunPlan() || {}).columnLabels || null;
    }
    /** 方案信息进备份清单（回溯"这次是用哪套口径备的"） */
    function profileStamp() {
      const profile = activeProfile();
      if (!profile) return null;
      return {
        id: profile.id,
        name: profile.name,
        builtin: profile.id === DEFAULT_PROFILE_ID,
        customised: !isDefaultLike(profile),
        schemaVersion: PROFILE_SCHEMA_VERSION,
      };
    }
    function promptFieldSelection(selectedMedia) {
      return new Promise((resolve) => {
        const universe = collectFieldOptions(selectedMedia);
        const dialogPlan = collectFieldDialogPlan(selectedMedia);
        const options = dialogPlan.shown;
        const hiddenOptions = dialogPlan.hidden;
        // 权限全集仍然是 universe（含被收起的列）：记忆与方案对账都按全集算，
        // 否则"隐藏"就变成"删掉"，用户方案里存过的列会被静默裁掉。
        const allIds = universe.map((o) => o.key);
        const requiredIds = universe.filter((o) => o.required).map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FIELD_PREF_KEY,
          schemaVersion: FIELD_PREF_VERSION,
          requiredIds,
        });
        const remembered = memory.load(allIds);
        // 方案优先于"上次碰巧勾的"：方案是用户显式存下来的口径，记忆只是操作残留。
        const profile = activeProfile();
        const plan = profileRunPlan();
        let initialChecked = remembered.ok ? remembered.values : null;
        let noticeText = remembered.ok
          ? "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u5B57\u6BB5\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002"
          : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002";
        if (profile && Array.isArray(profile.fields) && plan && plan.fields) {
          const allowed = new Set(allIds);
          // REPORT.md §9 第 5 条：交集会把"建方案时还不存在的那组专属列"静默裁掉。
          // 补齐之后必须说出来，否则用户看到的是"方案生效了、列却莫名其妙少了"。
          const reconcile = reconcileProfileFields(plan.fields, allowed, conditionalFieldGroups());
          const picked = reconcile.fields;
          for (const id of requiredIds) picked.add(id);
          if (picked.size) {
            initialChecked = picked;
            const fillNote = filledFieldsNote(reconcile);
            noticeText = `\u5DF2\u6309\u65B9\u6848\u300C${profile.name}\u300D\u9884\u7F6E ${picked.size} \u5217\uFF1B\u8FD9\u91CC\u6539\u52A8\u53EA\u5F71\u54CD\u672C\u6B21\uFF0C\u4E0D\u4F1A\u52A8\u65B9\u6848\u3002`
              + (fillNote ? `\uff08${fillNote}\uff09` : "");
          }
        }
        // 上一次/方案里已经勾了被收起的列 → 自动展开，绝不出现"勾了但看不见、取消不掉"
        let expanded = hiddenOptions.some((h) => initialChecked && initialChecked.has(h.key));
        const listBox = document.createElement("div");
        listBox.setAttribute("data-dbx-field-list", "1");
        let group = null;
        const currentOptions = () => (expanded ? options.concat(hiddenOptions) : options);
        const renderList = () => {
          group && group.container && group.container.remove();
          group = createCheckboxList(document, {
            options: currentOptions(),
            // 无记忆也无方案时 null → 组件默认全选（保持旧行为：第一次导出就是全列）
            checked: initialChecked,
          });
          group.container.setAttribute("data-dbx-field-expanded", expanded ? "1" : "0");
          listBox.appendChild(group.container);
          toggleLabel.textContent = expanded
            ? `收起这一类别用不到的 ${hiddenOptions.length} 列`
            : `\u663E\u793A\u88AB\u81EA\u52A8\u6536\u8D77\u7684 ${hiddenOptions.length} \u5217\uff08\u5176\u5B83\u7C7B\u522B\u624D\u4F1A\u6709\u503C\uff09`;
        };
        const toggleLabel = document.createElement("button");
        toggleLabel.type = "button";
        toggleLabel.style.cssText = "border:1px solid #ccc;background:#fff;color:#2c7be5;border-radius:6px;padding:6px 10px;font-size:12px;cursor:pointer;margin:0 0 8px 0;";
        toggleLabel.setAttribute("data-dbx-field-toggle", "1");
        toggleLabel.addEventListener("click", () => {
          // 展开前把当前勾选固化下来，避免"重新渲染=重新全选"抹掉用户已经改过的选择
          initialChecked = new Set(group.selectedValues());
          expanded = !expanded;
          renderList();
        });
        renderList();
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = hiddenOptions.length
          ? `${noticeText} 本次是${SUBJECT_MEDIA_CN[selectedMedia] || selectedMedia}\u5bfc\u51fa\uff0c\u5df2\u81ea\u52a8\u6536\u8d77 ${hiddenOptions.length} \u4e2a\u8fd9\u4e00\u7c7b\u522b\u4e0d\u4f1a\u51fa\u73b0\u7684\u5b57\u6bb5\uff08\u5bfc\u51fa\u5217\u540d\u4e0e\u4ee5\u524d\u4e00\u81f4\uff0c\u4e0d\u5f71\u54cd\u5df2\u5bfc\u5165\u7684 Notion \u5e93\uff09\u3002`
          : noticeText;
        notice.setAttribute("data-dbx-field-notice", "1");
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B57\u6BB5",
          description:
            "\u53D6\u6D88\u52FE\u9009\u4E0D\u9700\u8981\u7684\u5B57\u6BB5\uFF0C\u53EF\u8BA9\u5BFC\u51FA\u7684 CSV \u66F4\u7B80\u6D01\u3002\u5E26 \u201C\u5FC5\u9700\u201D \u6807\u8BB0\u7684\u5B57\u6BB5\uFF08\u5982\u6807\u9898/Name\uFF09\u4E0D\u53EF\u53D6\u6D88\uFF0C\u5426\u5219 Notion \u5BFC\u5165\u4F1A\u7F3A\u5C11\u5173\u952E\u5217\u3002",
          contentNodes: [notice, toggleLabel, listBox],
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
            lastFieldSelection = [...selected];
            resolve(selected);
          },
        });
      });
    }
    // 「存为方案」需要知道刚才的字段勾选；对话框是分两步的，这里做一次窄范围传递。
    let lastFieldSelection = null;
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
        let initial = resolved.values;
        // 方案优先于历史记忆（方案是用户显式存的口径），但**输给面板里这次的明确选择**：
        // 下拉框选了"只导出 Notion CSV"就是当下的意图，不能被上次存的方案盖掉。
        const activeProfileForFormats = activeProfile();
        let profileFormatNote = "";
        if (
          activeProfileForFormats &&
          Array.isArray(activeProfileForFormats.formats) &&
          resolved.source !== "explicit"
        ) {
          const allowed = new Set(allKeys);
          const picked = new Set(activeProfileForFormats.formats.filter((key) => allowed.has(key)));
          if (picked.size) {
            initial = picked;
            profileFormatNote = `\u5DF2\u6309\u65B9\u6848\u300C${activeProfileForFormats.name}\u300D\u9884\u7F6E ${picked.size} \u790D\u683C\u5F0F\uFF1B\u8FD9\u91CC\u6539\u52A8\u53EA\u5F71\u54CD\u672C\u6B21\uFF0C\u4E0D\u4F1A\u52A8\u65B9\u6848\u3002`;
          }
        }
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = profileFormatNote || (
          resolved.source === "explicit"
            ? `\u5DF2\u6309\u4F60\u5728\u9762\u677F\u91CC\u7684\u9009\u62E9\uFF1A${labelForFormat(explicitFormat)}\u3002\u8FD9\u91CC\u53EF\u4EE5\u518D\u52A0\u5176\u4ED6\u683C\u5F0F\u3002`
            : resolved.source === "history"
            ? explicitFormat === EXPORT_FORMATS.ALL
              ? `\u9762\u677F\u9009\u4E86\u300C\u5168\u90E8\u5BFC\u51FA\u300D\uFF0C\u4F46\u6CBF\u7528\u4E0A\u6B21\u8BB0\u5F55\u7684 ${resolved.values.size} \u9879\uFF1B\u9700\u8981\u5168\u90E8\u8BF7\u70B9\u300C\u5168\u9009\u300D\u3002`
              : "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u683C\u5F0F\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002"
            : resolved.source === "legacy"
            ? "\u5DF2\u4ECE\u65E7\u7248\u8BB0\u5F55\u6062\u590D\u683C\u5F0F\u9009\u62E9\uFF08\u65B0\u7248\u683C\u5F0F\u5217\u8868\u5DF2\u66F4\u65B0\uFF0C\u65E0\u6548\u9879\u5DF2\u5FFD\u7565\uFF09\u3002"
            : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002");
        const group = createCheckboxList(document, {
          options: FORMAT_OPTIONS,
          checked: [...initial],
          // 开「全选/反选」工具条：面板选了「全部导出」而这里按记忆只勾了一部分时，
          // 用户可以一键补齐，而不是逐个点。
          showToolbar: true,
        });
        // REPORT.md §9 第 2 条：原来这里是一个 data-dbx-action="save-profile" 按钮，
        // 点它等于关闭本对话框，再在关闭回调里开第二个对话框 —— 真机上表现为
        // "存完方案本次导出被取消"。改成对话框**内部**的内联折叠行：
        // 保存动作不关窗，存完直接点「确认导出」，一趟走完。
        let inlineSave = null;
        try {
          inlineSave = profileUi().createInlineSaveRow({
            getRun: () => {
              const base = activeProfile() || {};
              return {
                fields: lastFieldSelection || base.fields || null,
                formats: [...group.selectedValues()],
                scope: (options && options.profileScope) || base.scope || null,
                time: (options && options.profileTime) || base.time || null,
                enrich: base.enrich !== false,
                columnLabels: base.columnLabels || null,
              };
            },
          });
        } catch (error) {
          console.warn(`[\u8C46\u74E3\u5907\u4EFD] inline-save-row-failed: ${String((error && error.message) || error)}`);
          inlineSave = null;
        }
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u6587\u4EF6\u683C\u5F0F",
          description:
            FORMAT_HINT + " \u53EF\u591A\u9009\uFF1B\u53EA\u52FE\u4E00\u79CD\u4E5F\u80FD\u6B63\u5E38\u5BFC\u51FA\u3002",
          contentNodes: inlineSave ? [notice, group.container, inlineSave.container] : [notice, group.container],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88\u5BFC\u51FA", kind: "secondary" },
            { value: "ok", label: "\u786E\u8BA4\u5BFC\u51FA", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || (action.value !== "ok" && action.value !== "save-profile")) {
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
      const auto = autoSelectionFor(selectedMedia);
      const selectedFields = auto ? auto.fields : await promptFieldSelection(selectedMedia);
      if (selectedFields === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      // §一-6 导出阶段的收藏状态筛选。只在"这份存档里确实存在两种以上状态"时才问：
      // 单类别导出通常整个存档就是同一个状态，多问一句纯属消耗用户点击。
      let exportItems = items;
      const statusStamp = { fetch: null, export: null, stats: null, skipped: "" };
      {
        // 判据是"这份存档里有**两种以上可识别的**收藏状态"。豆列条目挂的「豆列」、
        // 列表页没标状态的空值都不算——否则一个本来就只有一种状态的导出会被多问一句。
        const distinct = new Set(
          items
            .filter((i) => isStatusMedia(i && (i.media || i.mediaType)))
            .map((i) => normalizeCollectionStatus(i.media || i.mediaType, i.status))
            .filter((n) => n.known)
            .map((n) => `${n.media}|${n.code}`)
        );
        if (!auto && distinct.size > 1) {
          const picked = await promptExportStatusFilter("导出：选择要交付的收藏状态", {
            items,
            description: "只影响本次导出的文件，不会重新抓取，也不会删改本地断点存档。",
          });
          if (!picked) {
            setOverlayStatus("已取消导出。存档保持不变，下次可继续或换一种状态重新导出。");
            return;
          }
          if (picked.skipped) {
            statusStamp.skipped = picked.skipped;
          } else {
            const result = filterItemsByCollectionStatus(items, picked.statuses);
            exportItems = result.items;
            statusStamp.export = picked.statuses;
            statusStamp.stats = { kept: result.keptCount, dropped: result.droppedCount, unknown: result.unknown, byMedia: result.byMedia, applied: result.applied };
            if (!exportItems.length) {
              setOverlayStatus("按所选收藏状态筛完没有条目可导出（存档未改动）。");
              return;
            }
            if (result.unknown.length) {
              console.log(`[豆瓣备份] ${result.unknown.length} 条收藏状态无法识别，已保留：${result.unknown.map((u) => `${u.media}:${u.raw || "(空)"}(${u.reason})`).join(", ")}`);
            }
            setOverlayStatus(describeStatusFilter(picked.statuses, result));
          }
        }
      }
      const selectedFormats = auto ? auto.formats : await promptFormatSelection(format);
      if (selectedFormats === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      if (auto && auto.notes && auto.notes.length) {
        // 方案被裁剪过（字段被删、格式不再支持…）必须说，不能默默少几列
        console.log(`[\u8C46\u74E3\u5907\u4EFD] ${auto.notes.join(' / ')}`);
        setOverlayStatus(`\u6309\u65B9\u6848\u76F4\u63A5\u5BFC\u51FA\uFF1A${auto.notes.join(' / ')}`);
      }
      let downloads;
      try {
        downloads = createDownloads(
          exportItems,
          selectedMedia,
          mode,
          selectedFields,
          selectedFormats,
          // 方案的自定义列名对"直接导出"和"逐项确认"两条路都生效：列名属于方案，
          // 用户没勾那个复选框不该改变它。
          { columnLabels: autoRunColumnLabels(auto) }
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
          if (fmt === EXPORT_FORMATS.NOTION && entry.bundle && entry.bundle.url) {
            // 日记/广播：一个 zip（CSV + 正文页面 + 视图配置 + 导入指南）
            triggerDownload(entry.bundle.url, entry.bundle.fileName);
            delivered.push({
              format: fmt,
              fileName: entry.bundle.fileName,
              url: entry.bundle.url,
              note: `${entry.database || "Notion"} 分库 / ${entry.bundle.fileCount || 0} 个文件`,
            });
            releaseObjectUrl(entry.bundle.url, OBJECT_URL_RELEASE_GRACE_MS);
            await sleep(600);
            continue;
          }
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
本次交付条目数：${exportItems.length}${statusStamp.stats ? `（按收藏状态筛掉 ${statusStamp.stats.dropped} 条，存档未改动）` : ""}\n原始条目数：${items.length}${failedCount ? `（其中 ${failedCount} 条抓取失败，可从断点继续）` : ""}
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
    function broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec, cursor) {
      const nextHref = getRawNextPageHref();
      if (!nextHref) return "";
      const url = new URL(nextHref, location.href);
      if (!/[?&](start|p|page|pn|offset)=/.test(url.search || "")) {
        // 下一分钟的自己得能认出"我在第几页"：把游标写进 URL，而不是靠内存
        //（导航是整页刷新，内存里的计数会随文档一起没了）。
        url.searchParams.set("dbx_page", String((Number(cursor) || 0) + 1));
      }
      applyExportParams(url, { sourceId, media: selectedMedia, mode, format, runId: state.runId });
      // 不带过去的话，第二页的存档就会用默认范围 —— 用户看到的选择和实际抓的范围不一致
      applyTimeFilterParams(url, spec);
      return url.toString();
    }
    async function runBroadcastExportFlow(payload) {
      // 见 getBroadcastPageCursor()：这里绝不能退回 getCurrentStart()，
      // 否则不带 start 的广播分页会把「恢复导出」变成每页一问。
      const currentStart = getBroadcastPageCursor();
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
      const nextPageUrl = broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec, currentStart);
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
    // ============================================================
    // 一键全量备份（第 6 轮主功能）
    //
    // 交互闭环：一次确认范围 → 在当前页面里把 6 类书影音 + 日记 + 广播
    // 全部翻完 → **只交付一个 zip**，里面带 MANIFEST.json 说明这次到底备了什么。
    //
    // 三条不可妥协的规则：
    //   1. 单个任务失败不得带走整轮备份（记账 + 清单里如实交代 incomplete）；
    //   2. 遇到登录/验证墙立刻停止后续任务，已抓部分照常交付并保留断点；
    //   3. 详情页补抓复用同一个限速闸门与取消令牌（不新建第二套并发）。
    // ============================================================
    const BACKUP_STATE_MEDIA = "backup";
    const BACKUP_STATE_MODE = "full";
    function backupPeopleOf(payload) {
      return String(getPeopleIdFromUrl() || (payload && payload.sourceId) || "").trim();
    }
    function normalizeBackupTasks(state, people) {
      // 合并规则本身在 src/backup-plan.mjs 的 restoreBackupTasks 里（纯函数、有单测）：
      // 这段逻辑以前内联在脚本里，"存档往返丢字段"没有任何测试抓得到。
      return restoreBackupTasks((state && state.backup && state.backup.tasks) || [], { people });
    }
    // 续跑对话框按**任务**说话（哪一类备完、哪一类断在第几页），
    // 而不是复用列表页那个"已完成/未抓取条目"文案 —— 备份的续跑单位是类别，不是详情页。
    function promptBackupResume(tasks, state) {
      return new Promise((resolve) => {
        const rows = (tasks || []).map((t) => {
          const mark = t.status === "done" ? "\u5DF2\u5B8C\u6210" : t.status === "skipped" ? "\u672C\u6B21\u4E0D\u5907" : t.status === "failed" ? `\u5931\u8D25\uff08${t.error || "\u672A\u77E5"}\uff09` : t.pages ? `\u4E2D\u65AD\u4E8E\u7B2C ${t.pages} \u9875` : "\u672A\u5F00\u59CB";
          return `\u00b7 ${t.label}\uff1a${mark}\uff0C${t.items} \u6761`;
        });
        openDialog(document, {
          title: "\u68C0\u6D4B\u5230\u4E0A\u4E00\u6B21\u5907\u4EFD\u7684\u8FDB\u5C55",
          description: `\u5DF2\u6709 ${state.items.length} \u6761\u6761\u76EE\u3002\n${rows.join("\n")}`,
          // 遮罩点击/ESC 一律算取消：误点"重新开始"等于把几小时的抓取清零
          backdrop: "none",
          contentNodes: [],
          actions: [
            { value: "cancel", label: "\u5148\u4E0D\u5904\u7406", kind: "secondary" },
            { value: "restart", label: "\u6E05\u96F6\u91CD\u65B0\u5907\u4EFD", kind: "secondary" },
            { value: "repack", label: "\u76F4\u63A5\u6253\u5305\u4E0A\u6B21\u7684\u7ED3\u679C", kind: "secondary" },
            { value: "resume", label: "\u7EE7\u7EED\u6293\u53D6\u672A\u5B8C\u6210\u90E8\u5206", kind: "primary" },
          ],
          onClose: (reason, action) => {
            const value = action && action.value;
            resolve(value === "restart" || value === "repack" || value === "resume" ? value : null);
          },
        });
      });
    }
    /** 三档全选的状态表（重打包时按存档里已有的东西原样交付，不额外缩小范围） */
    function statusesOfAll() {
      return { book: [...STATUS_CODES], movie: [...STATUS_CODES], music: [...STATUS_CODES] };
    }
    /** 任务勾选表 → 状态选择：让"方案/续跑/重打包"三条路径都拿得到同一份口径 */
    function statusesFromInclude(include) {
      const out = {};
      for (const media of ["book", "movie", "music"]) {
        out[media] = statusesOf(media)
          .filter((st) => include && include[statusTaskKey(media, st.code)])
          .map((st) => st.code);
      }
      return out;
    }
    function promptBackupScope(people) {
      return new Promise((resolve) => {
        const defs = backupTaskDefinitions();
        // 方案的 scope / enrich 作为初始勾选：显式存过的口径优先于"全选"的通用默认，
        // 但对话框照旧出现——用户当场想改就能改，改动不回写方案。
        const profile = activeProfile();
        const scoped = profile && Array.isArray(profile.scope) ? new Set(profile.scope) : null;
        const initialKeys = scoped ? defs.map((d) => d.key).filter((key) => scoped.has(key)) : Object.keys(defaultBackupInclude());
        const initial = new Set(initialKeys);
        // §一-1/§一-3：收藏状态按媒体分组呈现，每组给出自己的三档（书籍 想读/在读/读过、
        // 电影 想看/在看/看过、音乐 想听/在听/听过），组内自带 全选/全不选/反选。
        // 键仍然是任务键（book-do 等），所以 include 的形状与老存档、方案 scope 完全兼容。
        const sections = [];
        for (const group of backupTasksByMedia()) {
          const subject = group.tasks.some((t) => t.kind === "subject");
          const title = document.createElement("div");
          title.style.cssText = "font-weight:600;font-size:13px;margin:12px 0 6px 0;color:#333;";
          title.setAttribute("data-dbx-scope-group", group.media);
          title.textContent = subject
            ? `${group.label} · 选择收藏状态（可只勾一个，也可任意组合）`
            : group.label;
          const list = createCheckboxList(document, {
            options: group.tasks.map((t) => ({ key: t.key, label: subject ? t.statusLabel : t.label, required: false })),
            checked: group.tasks.map((t) => t.key).filter((key) => initial.has(key)),
          });
          list.container.setAttribute("data-dbx-scope-media", group.media);
          sections.push({ media: group.media, subject, tasks: group.tasks, list, title });
        }
        // 快捷范围（第 15 轮 · 用户："我只想导出音乐和日记"）：
        // 逐项取消 9 个复选框太累，但也不许做成"只能全有或全无"。
        const PRESETS = [
          { label: "\u5168\u90e8", pick: null },
          { label: "\u53ea\u8981\u4e66\u5f71\u97f3", pick: (k) => /^(book|movie|music)-/.test(k) },
          { label: "\u53ea\u8981\u97f3\u4e50", pick: (k) => /^music-/.test(k) },
          { label: "\u53ea\u8981\u65e5\u8bb0 + \u5e7f\u64ad", pick: (k) => /^(notes|broadcasts)$/.test(k) },
        ];
        const presetBar = document.createElement("div");
        presetBar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0 0;";
        presetBar.setAttribute("data-dbx-scope-presets", "1");
        for (const preset2 of PRESETS) {
          const btnP = document.createElement("button");
          btnP.type = "button";
          btnP.style.cssText = "border:1px solid #ccc;background:#fff;color:#2c7be5;border-radius:6px;padding:4px 8px;font-size:12px;cursor:pointer;";
          btnP.textContent = preset2.label;
          btnP.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks
                .map((t) => t.key)
                .filter((key) => !preset2.pick || preset2.pick(key));
              section.list.setAll(false);
              section.list.apply(keys);
              // setAll/apply 不派发 change：不补这一刀，分组工具条上的「已选 N/M」
              // 会停在旧数字，用户点完快捷范围看到的还是 9/9（自相矛盾）。
              for (const input of section.list.inputs) {
                input.dispatchEvent(new Event("change", { bubbles: true }));
              }
            }
            renderSummary();
          });
          presetBar.appendChild(btnP);
        }
        const summary = document.createElement("p");
        summary.style.cssText = "margin:12px 0 0 0;font-size:12px;color:#666;line-height:1.6;white-space:pre-line;";
        summary.setAttribute("data-dbx-scope-summary", "1");
        const readSelection = () => {
          const statuses = {};
          const include = {};
          for (const section of sections) {
            const picked = new Set(section.list.selectedValues());
            for (const task of section.tasks) include[task.key] = picked.has(task.key);
            if (section.subject) {
              statuses[section.media] = section.tasks.filter((t) => picked.has(t.key)).map((t) => t.statusCode);
            }
          }
          return { statuses, include };
        };
        const MEDIA_CN = { book: "\u4e66\u7c4d", movie: "\u7535\u5f71", music: "\u97f3\u4e50" };
        // 补抓开关在下面才创建，这里先占位：renderSummary 会在创建之前被调用一次，
        // 直接引用 const 会踩暂时性死区（TDZ）报错，整个对话框就打不开了。
        let enrichInput = null;
        const renderSummary = () => {
          const { statuses, include } = readSelection();
          const lines = [];
          for (const media of ["book", "movie", "music"]) {
            const codes = statuses[media] || [];
            lines.push(codes.length ? `· ${MEDIA_CN[media]}：${codes.map((c) => labelForCode(media, c)).join("、")}` : `· ${MEDIA_CN[media]}：不抓`);
          }
          lines.push(`· 日记：${include.notes ? "\u6293" : "\u4e0d\u6293"} / \u5e7f\u64ad：${include.broadcasts ? "\u6293" : "\u4e0d\u6293"}`);
          // 与「先看一眼会导出什么」共用同一个纯函数摘要（第 15 轮）：两处口径必须一致，
          // 否则用户在预览里看到的和真跑时看到的会漂移。
          const plan = describeBackupPlan({
            include,
            statuses,
            enrichDetails: enrichInput ? enrichInput.checked : true,
            formats: null,
            columns: dialogColumnCounts(),
          });
          summary.textContent = `本次将抓取：\n${lines.join("\n")}${plan.warnings.length ? `\n\u6ce8\u610f\uff1a${plan.warnings.join("\n      ")}` : ""}`;
          summary.setAttribute("data-dbx-plan-warnings", String(plan.warnings.length));
          return { statuses, include };
        };
        for (const section of sections) {
          for (const input of section.list.inputs) input.addEventListener("change", renderSummary);
        }
        renderSummary();
        const enrich = document.createElement("label");
        enrich.style.cssText = "display:flex;gap:6px;align-items:flex-start;margin:10px 0 0 0;font-size:13px;";
        // 默认永远勾着（第 15 轮 · 用户要求"默认就要抓详情页"）：
        // 只有用户显式存过 enrich:false 的方案才默认不勾，但仍然看得见、改得回。
        const enrichChecked = !profile || profile.enrich !== false;
        enrich.innerHTML = `<input type="checkbox"${enrichChecked ? " checked" : ""} style="margin-top:3px;" data-dbx-enrich-input="1">`;
        enrichInput = enrich.querySelector("input");
        const enrichText = document.createElement("span");
        enrichText.textContent = "\u8865\u5168\u4e66\u5f71\u97f3\u8be6\u60c5\u9875\uff08\u9ed8\u8ba4\u5f00\u542f\uff09\u3002\u6bcf\u4e2a\u6761\u76ee\u591a\u4e00\u6b21\u8bf7\u6c42\uff0c\u51e0\u767e\u6761\u8981\u7b49\u5341\u51e0\u5230\u51e0\u5341\u5206\u949f\uff1b\u4e2d\u9014\u53ef\u505c\uff0c\u4e0b\u6b21\u4ece\u65ad\u70b9\u7ee7\u7eed\u3002";
        enrich.appendChild(enrichText);
        const enrichWarn = document.createElement("p");
        enrichWarn.style.cssText = "display:none;margin:6px 0 0 0;padding:8px 10px;font-size:12px;line-height:1.6;border-radius:6px;background:#fff4e6;color:#b35c00;border:1px solid #ffd8a8;white-space:pre-line;";
        enrichWarn.setAttribute("data-dbx-enrich-warn", "1");
        const syncEnrichNotice = (doc) => {
          const on = enrichInput.checked;
          enrichWarn.style.display = on ? "none" : "block";
          if (!on) {
            enrichWarn.textContent = `\u53ea\u5907\u5217\u8868\u9875\u7684\u8bdd\uff0c\u8fd9\u4e9b\u5217\u4f1a\u6574\u5217\u4e3a\u7a7a\uff1a${detailOnlyShortLabels().slice(0, 8).join(" / ")} \u7b49 ${detailOnlyShortLabels().length} \u5217\u3002\u5bfc\u51fa\u7ed3\u679c\u4f1a\u660e\u663e\u4e0d\u5168\uff08\u771f\u673a\u7edf\u8ba1\u8fc7\uff1a\u7528\u6237\u62ff\u5230\u7684\u7a7a\u5217\u51e0\u4e4e\u5168\u90e8\u6765\u81ea\u8fd9\u4e00\u9009\u62e9\uff09\u3002`;
          }
          // 主按钮文案跟着选择走：让"少抓一半数据"这件事在点击那一刻就说出口
          const root = doc || document;
          const primary = root.querySelector("[data-dbx-primary]");
          if (primary) primary.textContent = on ? "\u5f00\u59cb\u5907\u4efd" : "\u5f00\u59cb\u5907\u4efd\uff08\u53ea\u5bfc\u5217\u8868\u9875\uff0c\u4f1a\u6709\u7a7a\u5217\uff09";
        };
        enrichInput.addEventListener("change", () => { syncEnrichNotice(); renderSummary(); });
        const note = document.createElement("p");
        note.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        note.textContent = `将在当前页面里以只读方式抓取 ${people} 的公开资料，全部在你本地浏览器内完成，不上传任何数据。${
          scoped ? `\n\uff08\u5df2\u6309\u65b9\u6848\u300c${profile.name}\u300d\u9884\u7f6e ${scoped.size} \u4e2a\u7c7b\u522b\uff0c\u6539\u52a8\u53ea\u5f71\u54cd\u672c\u6b21\uff09` : ''
        }`;
        const contentNodes = [note];
        for (const section of sections) contentNodes.push(section.title, section.list.container);
        contentNodes.push(presetBar, summary, enrich, enrichWarn);
        const dlg = openDialog(document, {
          title: "\u4e00\u952e\u5168\u91cf\u5907\u4efd\uff1a\u9009\u62e9\u8303\u56f4",
          description: "勾选要备份的内容与豆瓣收藏状态。中途可以点「停止本轮抓取」，已抓到的部分会保留并可以打包交付。",
          contentNodes,
          // §一-4：一个都没勾就不许开始 —— 空选择不是"抓全部"的暗号，
          // 悄悄抓全量会让用户以为备份做完了，实际多花了半小时请求。
          validate: () => {
            const { include } = readSelection();
            const any = Object.values(include).some(Boolean);
            return any ? "" : "请至少勾选一项内容或收藏状态再开始备份：全都没勾的话没有任何东西可抓。";
          },
          actions: [
            { value: "cancel", label: "取消", kind: "secondary" },
            { value: "ok", label: "开始备份", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const { statuses, include } = renderSummary();
            resolve({
              include,
              statuses,
              enrichDetails: Boolean(enrich.querySelector("input")?.checked),
            });
          },
        });
        // 主按钮此刻才存在：默认就没勾补抓时，一进对话框就该看见空列警告
        syncEnrichNotice(dlg.panel);
      });
    }
    /**
     * 统一自定义导出配置对话框：
     * 把内容范围、时间范围、场景分组格式、抓取深度（完整/快速）和高级选项收拢到一个窗口，
     * 选完直接开始抓取并在完成后自动下载 zip，消除 4~5 个连环阻塞弹窗。
     */
    function promptUnifiedBackupConfig(people) {
      return new Promise((resolve) => {
        const defs = backupTaskDefinitions();
        const profile = activeProfile();
        const scoped = profile && Array.isArray(profile.scope) ? new Set(profile.scope) : null;
        const initialKeys = scoped
          ? defs.map((d) => d.key).filter((key) => scoped.has(key))
          : Object.keys(defaultBackupInclude());
        const initialScope = new Set(initialKeys);

        const makeSectionHeading = (step, textLabel) => {
          const el = document.createElement("div");
          el.style.cssText = "font-weight:600;font-size:13px;color:#1a3a6c;margin:14px 0 6px 0;padding-top:10px;border-top:1px solid #eee;";
          el.textContent = `${step} ${textLabel}`;
          return el;
        };

        // ---- 1. 内容范围 ----
        const h1 = makeSectionHeading("①", "选择要导出的内容与状态");
        h1.style.marginTop = "4px";
        h1.style.borderTop = "none";
        h1.style.paddingTop = "0";

        const sections = [];
        for (const group of backupTasksByMedia()) {
          const subject = group.tasks.some((t) => t.kind === "subject");
          const title = document.createElement("div");
          title.style.cssText = "font-weight:600;font-size:12px;margin:8px 0 4px 0;color:#444;";
          title.setAttribute("data-dbx-scope-group", group.media);
          title.textContent = group.label;
          const list = createCheckboxList(document, {
            options: group.tasks.map((t) => ({ key: t.key, label: subject ? t.statusLabel : t.label, required: false })),
            checked: group.tasks.map((t) => t.key).filter((key) => initialScope.has(key)),
          });
          list.container.setAttribute("data-dbx-scope-media", group.media);
          sections.push({ media: group.media, subject, tasks: group.tasks, list, title });
        }

        const PRESETS = [
          { label: "全部", pick: null },
          { label: "只要书影音", pick: (k) => /^(book|movie|music)-/.test(k) },
          { label: "只要书籍", pick: (k) => /^book-/.test(k) },
          { label: "只要电影", pick: (k) => /^movie-/.test(k) },
          { label: "只要音乐", pick: (k) => /^music-/.test(k) },
          { label: "只要日记 + 广播", pick: (k) => /^(notes|broadcasts)$/.test(k) },
        ];
        const presetBar = document.createElement("div");
        presetBar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px 0;";
        presetBar.setAttribute("data-dbx-scope-presets", "1");
        for (const preset of PRESETS) {
          const btnP = document.createElement("button");
          btnP.type = "button";
          btnP.style.cssText = "border:1px solid #c9daf8;background:#f5f9ff;color:#2c7be5;border-radius:14px;padding:3px 10px;font-size:12px;cursor:pointer;";
          btnP.textContent = preset.label;
          btnP.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks.map((t) => t.key).filter((key) => !preset.pick || preset.pick(key));
              section.list.setAll(false);
              section.list.apply(keys);
              for (const input of section.list.inputs) input.dispatchEvent(new Event("change", { bubbles: true }));
            }
            renderSummary();
          });
          presetBar.appendChild(btnP);
        }

        // ---- 2. 时间范围 ----
        const h2 = makeSectionHeading("②", "时间范围（作用于书影音标记日期、日记与广播）");
        const timeWrap = document.createElement("div");
        timeWrap.setAttribute("data-dbx-unified-time", "1");
        timeWrap.innerHTML = `
          <select id="dbx-unified-time-range" style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;">
            ${timeRangeSelectOptions()}
          </select>
          <div id="dbx-unified-time-extra" style="display:none;margin-top:8px;display:none;">
            <select id="dbx-unified-time-year" style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;margin-bottom:6px;font-size:12px;">
              ${yearOptions()}
            </select>
            <div style="display:flex;gap:6px;">
              <input id="dbx-unified-time-from" type="text" placeholder="起始 2024-01-01" style="flex:1;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;box-sizing:border-box;">
              <input id="dbx-unified-time-to" type="text" placeholder="结束 2024-12-31" style="flex:1;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;box-sizing:border-box;">
            </div>
          </div>
        `;
        const timeRangeEl = timeWrap.querySelector("#dbx-unified-time-range");
        const timeExtraEl = timeWrap.querySelector("#dbx-unified-time-extra");
        const timeYearEl = timeWrap.querySelector("#dbx-unified-time-year");
        const timeFromEl = timeWrap.querySelector("#dbx-unified-time-from");
        const timeToEl = timeWrap.querySelector("#dbx-unified-time-to");
        if (profile && profile.time && profile.time.mode) {
          timeRangeEl.value = profile.time.mode;
          if (profile.time.year && timeYearEl) timeYearEl.value = String(profile.time.year);
          if (profile.time.from && timeFromEl) timeFromEl.value = String(profile.time.from);
          if (profile.time.to && timeToEl) timeToEl.value = String(profile.time.to);
        }
        const syncTimeExtra = () => {
          const mode = timeRangeEl.value;
          const showYear = mode === TIME_FILTER_MODES.YEAR;
          const showCustom = mode === TIME_FILTER_MODES.CUSTOM;
          timeExtraEl.style.display = showYear || showCustom ? "block" : "none";
          if (timeYearEl) timeYearEl.style.display = showYear ? "block" : "none";
          if (timeFromEl && timeFromEl.parentElement) timeFromEl.parentElement.style.display = showCustom ? "flex" : "none";
        };
        timeRangeEl.addEventListener("change", syncTimeExtra);
        syncTimeExtra();

        const readTimeSpec = () => ({
          mode: timeRangeEl.value || TIME_FILTER_MODES.ALL,
          year: timeYearEl ? timeYearEl.value : "",
          from: timeFromEl ? timeFromEl.value.trim() : "",
          to: timeToEl ? timeToEl.value.trim() : "",
        });

        // ---- 3. 导出格式（按场景分组，默认推荐 Excel + JSON） ----
        const h3 = makeSectionHeading("③", "导出格式（按类型独立分表）");
        const defaultFormats = profile && Array.isArray(profile.formats) && profile.formats.length
          ? profile.formats
          : [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON];
        const formatGroup = createCheckboxList(document, {
          options: [
            { key: EXPORT_FORMATS.XLSX, label: "Excel 工作簿 (.xlsx，含多 Sheet 汇总总表 · 推荐)" },
            { key: EXPORT_FORMATS.JSON, label: "原始 JSON 备份（完整数据归档 · 推荐）" },
            { key: EXPORT_FORMATS.SPREADSHEET, label: "通用表格 CSV（各类型独立干净表头）" },
            { key: EXPORT_FORMATS.OBSIDIAN, label: "Markdown / Obsidian 笔记" },
            { key: EXPORT_FORMATS.NOTION, label: "Notion 分库包（CSV + 视图配置 + 指南）" },
            { key: EXPORT_FORMATS.DOCX, label: "Word 文档 (.docx，适合日记打印阅读)" },
          ],
          checked: defaultFormats,
          showToolbar: true,
        });
        formatGroup.container.setAttribute("data-dbx-unified-formats", "1");

        // ---- 4. 抓取深度（完整模式 vs 快速模式） ----
        const h4 = makeSectionHeading("④", "抓取深度");
        const enrichChecked = !profile || profile.enrich !== false;
        const depthWrap = document.createElement("div");
        depthWrap.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
        depthWrap.innerHTML = `
          <label style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid #d6e4ff;border-radius:6px;background:#f8fbff;cursor:pointer;">
            <input type="checkbox" data-dbx-enrich-input="1" ${enrichChecked ? "checked" : ""} style="margin-top:2px;">
            <span><b>完整模式（推荐默认）</b>：逐条抓取书影音详情页（作者、导演、出版社、ISBN、豆瓣评分等）及日记全文与图片。取消勾选则切为<b>快速模式（仅列表页）</b>，速度更快但详情列会留空。</span>
          </label>
        `;
        const enrichInput = depthWrap.querySelector("[data-dbx-enrich-input]");

        // ---- 5. 高级选项（默认折叠） ----
        const advancedDetails = document.createElement("details");
        advancedDetails.style.cssText = "margin-top:12px;border:1px solid #eee;border-radius:6px;padding:8px 10px;background:#fafafa;font-size:12px;";
        advancedDetails.setAttribute("data-dbx-unified-advanced", "1");
        advancedDetails.innerHTML = `
          <summary style="cursor:pointer;font-weight:600;color:#555;">高级选项（表头兼容 / 保存为导出方案）</summary>
          <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
            <label style="display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;">
              <input type="checkbox" id="dbx-unified-legacy-headers">
              <span>使用旧版中英双语表头（兼容已建好的旧 Notion / Excel 模板）</span>
            </label>
          </div>
        `;
        const legacyHeadersInput = advancedDetails.querySelector("#dbx-unified-legacy-headers");
        const migrationWrap = document.createElement("label");
        migrationWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        migrationWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-migration-pack">
          <span>附带跨平台迁移包（Letterboxd / Goodreads / NeoDB CSV，打包到 <code>migration/</code>）</span>
        `;
        advancedDetails.querySelector("div").appendChild(migrationWrap);
        const migrationPackInput = migrationWrap.querySelector("#dbx-unified-migration-pack");

        const htmlGalleryWrap = document.createElement("label");
        htmlGalleryWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        htmlGalleryWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-html-gallery">
          <span>附带离线静态 HTML 书影音画廊与年度统计看板（<code>douban-archive.html</code> + <code>stats/culture-report.md</code>）</span>
        `;
        advancedDetails.querySelector("div").appendChild(htmlGalleryWrap);
        const htmlGalleryInput = htmlGalleryWrap.querySelector("#dbx-unified-html-gallery");

        const extendedMediaWrap = document.createElement("label");
        extendedMediaWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        extendedMediaWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-extended-media">
          <span>附带扩展品类抓取（长评 / 游戏 / 舞台剧，输出到 <code>extended/</code>）</span>
        `;
        advancedDetails.querySelector("div").appendChild(extendedMediaWrap);
        const extendedMediaInput = extendedMediaWrap.querySelector("#dbx-unified-extended-media");

        // 增量同步：可选导入上次 JSON 备份作为基线，仅存内存（不占用 localStorage 配额）
        const baselineWrap = document.createElement("div");
        baselineWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px dashed #e2e8f0;";
        baselineWrap.setAttribute("data-dbx-incremental-wrap", "1");
        baselineWrap.innerHTML = `
          <label style="font-weight:600;color:#444;">增量同步（可选：导入上次导出的 JSON 备份）</label>
          <input type="file" id="dbx-unified-baseline-file" accept=".json,application/json" style="font-size:11px;">
          <div id="dbx-unified-baseline-status" style="font-size:11px;color:#666;">未导入基线（按全量/时间范围抓取）</div>
        `;
        advancedDetails.querySelector("div").appendChild(baselineWrap);
        const baselineFileInput = baselineWrap.querySelector("#dbx-unified-baseline-file");
        const baselineStatusEl = baselineWrap.querySelector("#dbx-unified-baseline-status");
        let selectedBaselineItems = null;
        if (baselineFileInput) {
          baselineFileInput.addEventListener("change", () => {
            const file = baselineFileInput.files && baselineFileInput.files[0];
            if (!file) {
              selectedBaselineItems = null;
              if (baselineStatusEl) baselineStatusEl.textContent = "未导入基线（按全量/时间范围抓取）";
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const parsed = parseBaselineJson(String(reader.result || ""));
              if (!parsed.ok) {
                selectedBaselineItems = null;
                if (baselineStatusEl) {
                  baselineStatusEl.style.color = "#c0392b";
                  baselineStatusEl.textContent = `基线无效：${parsed.error}`;
                }
                return;
              }
              selectedBaselineItems = parsed.items;
              if (baselineStatusEl) {
                baselineStatusEl.style.color = "#1b7f4b";
                baselineStatusEl.textContent = `已载入 ${parsed.count} 条历史基线：遇到整页未变化将自动早停，并保留已有详情页数据。`;
              }
            };
            reader.readAsText(file, "utf-8");
          });
        }

        const readSelection = () => {
          const statuses = {};
          const include = {};
          for (const section of sections) {
            const picked = new Set(section.list.selectedValues());
            for (const task of section.tasks) include[task.key] = picked.has(task.key);
            if (section.subject) {
              statuses[section.media] = section.tasks.filter((t) => picked.has(t.key)).map((t) => t.statusCode);
            }
          }
          return { statuses, include };
        };

        try {
          const inlineSave = profileUi().createInlineSaveRow({
            getRun: () => {
              const { include } = readSelection();
              const base = activeProfile() || {};
              return {
                fields: base.fields || null,
                formats: [...formatGroup.selectedValues()],
                scope: Object.entries(include).filter(([, v]) => v).map(([k]) => k),
                time: readTimeSpec(),
                enrich: Boolean(enrichInput && enrichInput.checked),
                columnLabels: base.columnLabels || null,
              };
            },
          });
          if (inlineSave && inlineSave.node) {
            advancedDetails.querySelector("div").appendChild(inlineSave.node);
          }
        } catch (_) {
          // 方案条初始化失败不影响自定义导出对话框
        }

        // 实时摘要
        const summary = document.createElement("p");
        summary.style.cssText = "margin:10px 0 0 0;padding:8px 10px;border-radius:6px;background:#f6f8fa;font-size:12px;color:#555;line-height:1.6;white-space:pre-line;";
        summary.setAttribute("data-dbx-scope-summary", "1");
        const MEDIA_CN = { book: "书籍", movie: "电影", music: "音乐" };
        const renderSummary = () => {
          const { statuses, include } = readSelection();
          const pickedFormats = formatGroup.selectedValues();
          const lines = [];
          for (const media of ["book", "movie", "music"]) {
            const codes = statuses[media] || [];
            lines.push(codes.length ? `· ${MEDIA_CN[media]}：${codes.map((c) => labelForCode(media, c)).join("、")}` : `· ${MEDIA_CN[media]}：不抓`);
          }
          lines.push(`· 日记：${include.notes ? "抓" : "不抓"} / 广播：${include.broadcasts ? "抓" : "不抓"}`);
          lines.push(`· 模式：${enrichInput && enrichInput.checked ? "完整模式（含详情页与日记正文）" : "快速模式（仅列表页）"} · 格式：${pickedFormats.length} 种`);
          summary.textContent = `本次导出预览：\n${lines.join("\n")}`;
          return { statuses, include, formats: pickedFormats };
        };
        for (const section of sections) {
          for (const input of section.list.inputs) input.addEventListener("change", renderSummary);
        }
        for (const input of formatGroup.inputs) input.addEventListener("change", renderSummary);
        enrichInput?.addEventListener("change", renderSummary);
        renderSummary();

        const contentNodes = [];
        // 顶部一键场景预设：让新手和有明确目标的用户点一下就同时配好范围、时间、格式与抓取深度
        const scenarioWrap = document.createElement("div");
        scenarioWrap.style.cssText = "margin:0 0 10px 0;padding:8px 10px;border-radius:8px;background:#f4f8ff;border:1px solid #d6e4ff;";
        scenarioWrap.setAttribute("data-dbx-unified-presets", "1");
        const scenarioTitle = document.createElement("div");
        scenarioTitle.style.cssText = "font-size:12px;font-weight:600;color:#1a3a6c;margin-bottom:6px;";
        scenarioTitle.textContent = "快捷场景（一键套用范围、时间、格式与抓取深度）";
        scenarioWrap.appendChild(scenarioTitle);
        const scenarioRow = document.createElement("div");
        scenarioRow.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
        const SCENARIO_PRESETS = [
          {
            key: "full_archive",
            label: "📦 完整全量归档",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null,
          },
          {
            key: "this_year",
            label: "📅 只导今年记录",
            timeMode: TIME_FILTER_MODES.YEAR,
            year: String(new Date().getFullYear()),
            formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null,
          },
          {
            key: "notion_migration",
            label: "🧩 Notion 分库迁移",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.NOTION, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null,
          },
          {
            key: "quick_preview",
            label: "⚡ 极速清单预览",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.XLSX],
            enrich: false,
            pickScope: null,
          },
        ];
        for (const sp of SCENARIO_PRESETS) {
          const btnS = document.createElement("button");
          btnS.type = "button";
          btnS.setAttribute("data-dbx-preset", sp.key);
          btnS.style.cssText = "border:1px solid #bcd4ff;background:#fff;color:#1a3a6c;border-radius:6px;padding:4px 9px;font-size:12px;cursor:pointer;";
          btnS.textContent = sp.label;
          btnS.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks.map((t) => t.key).filter((key) => !sp.pickScope || sp.pickScope(key));
              section.list.setAll(false);
              section.list.apply(keys);
            }
            if (timeRangeEl) {
              timeRangeEl.value = sp.timeMode;
              if (sp.year && timeYearEl) timeYearEl.value = sp.year;
              syncTimeExtra();
            }
            formatGroup.setAll(false);
            formatGroup.apply(sp.formats);
            if (enrichInput) enrichInput.checked = Boolean(sp.enrich);
            renderSummary();
          });
          scenarioRow.appendChild(btnS);
        }
        scenarioWrap.appendChild(scenarioRow);

        contentNodes.push(scenarioWrap, h1, presetBar);
        for (const section of sections) contentNodes.push(section.title, section.list.container);
        contentNodes.push(h2, timeWrap, h3, formatGroup.container, h4, depthWrap, advancedDetails, summary);

        openDialog(document, {
          title: "自定义导出配置",
          description: `将从 ${people} 的公开主页本地只读抓取并打包下载，一次配置即可自动完成，无需中途反复确认。`,
          contentNodes,
          validate: () => {
            const { include } = readSelection();
            if (!Object.values(include).some(Boolean)) {
              return "请至少勾选一项要导出的内容或收藏状态。";
            }
            if (!formatGroup.selectedValues().length) {
              return "请至少勾选一种导出格式。";
            }
            const tCheck = createDateFilter(readTimeSpec(), { now: new Date() });
            if (!tCheck.ok) {
              return `时间范围无效：${tCheck.error}`;
            }
            return "";
          },
          actions: [
            { value: "cancel", label: "取消", kind: "secondary" },
            { value: "ok", label: "开始自定义导出", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const { statuses, include, formats } = renderSummary();
            if (Array.isArray(selectedBaselineItems) && selectedBaselineItems.length) {
              setPendingBaselineItems(selectedBaselineItems);
            } else {
              setPendingBaselineItems(null);
            }
            setPendingMigrationPack(Boolean(migrationPackInput && migrationPackInput.checked));
            setPendingHtmlGallery(Boolean(htmlGalleryInput && htmlGalleryInput.checked));
            setPendingExtendedMedia(Boolean(extendedMediaInput && extendedMediaInput.checked));
            resolve({
              include,
              statuses,
              enrichDetails: Boolean(enrichInput && enrichInput.checked),
              formats,
              timeSpec: readTimeSpec(),
              legacyBilingualHeaders: Boolean(legacyHeadersInput && legacyHeadersInput.checked),
              preconfigured: true,
            });
          },
        });
      });
    }

    /** 把一页抓回来的 HTML 交给对应媒介的解析器（三种 kind 共用一条出口） */
    function parseBackupPageItems(task, doc, url, filter) {
      if (task.kind === "note") {
        const result = parseNoteItems(doc, "note");
        let items = result.items;
        let skipped = 0;
        if (result.status === PARSE_STATUS.OK && filter && filter.active) {
          const filtered = filterItemsByTime(items, filter);
          skipped = filtered.dropped.length;
          items = filtered.kept;
        }
        return { items, rawItems: result.items, status: result.status, reason: result.reason, skippedByFilter: skipped };
      }
      if (task.kind === "broadcast") {
        const result = parseBroadcastItems(doc, { now: new Date(), baseUrl: url });
        let items = result.items;
        let skipped = 0;
        if (result.status === PARSE_STATUS.OK && filter && filter.active) {
          const filtered = filterItemsByTime(items, filter);
          skipped = filtered.dropped.length;
          items = filtered.kept;
        }
        return { items, rawItems: result.items, status: result.status, reason: result.reason, skippedByFilter: skipped, page: summarizeBroadcastPage({ items: result.items, filter, start: readStartFromUrl(url), pageType: result.status }) };
      }
      const rawItems = parseCurrentPageItems(task.media, task.mode, doc, url);
      if (rawItems.length) {
        let items = rawItems;
        let skipped = 0;
        if (filter && filter.active) {
          const filtered = filterItemsByTime(rawItems, filter);
          skipped = filtered.dropped.length;
          items = filtered.kept;
        }
        return { items, rawItems, status: PARSE_STATUS.OK, reason: "", skippedByFilter: skipped };
      }
      const items = rawItems;
      // 零条目有两种完全不同的原因（§一-5 要求"某档没数据"不能和"抓坏了"混成一个状态）：
      //   A. 页面结构正常，用户这一档确实没东西 —— 例如从来不标「在听」的人；
      //   B. 豆瓣改版 / 容器认不出来 —— 必须报结构问题，不能假装"你就是没数据"。
      const empty = classifyEmptySubjectList(doc);
      return {
        items,
        status: empty.confirmedEmpty ? PARSE_STATUS.EMPTY : PARSE_STATUS.STRUCTURE_MISMATCH,
        reason: empty.confirmedEmpty ? "" : empty.reason,
        emptyConfirmed: empty.confirmedEmpty,
      };
    }
    /** 判定"这一页是真空列表"还是"结构不认识了" */
    function classifyEmptySubjectList(doc) {
      return classifyEmptySubjectListPure(doc, LIST_CONTAINER_SELECTORS);
    }
    // ---------- 本地断点存档的可见性（闭环的最后一环） ----------
    // 脚本承诺"中途关掉浏览器也能继续"，那就必须让用户看得见这些断点：
    // 存在哪几类、各多少条、占多大、哪份是七天前留下的。否则等于把用户的浏览器存储
    // 变成看不见的负债——一键备份一次就能塞进去几十 MB，而用户唯一的查看方式是开控制台。
    function collectArchiveEntries() {
      const storage = prefStorage();
      if (!storage) return { rows: [], corrupt: [], totals: { count: 0, items: 0, bytes: 0 }, storageUnavailable: true };
      let keys = [];
      try {
        keys = listStateKeys(storage);
      } catch (error) {
        return { rows: [], corrupt: [], totals: { count: 0, items: 0, bytes: 0 }, storageUnavailable: true };
      }
      const entries = keys.map((key) => {
        let raw = null;
        let bytes = 0;
        try {
          raw = storage.getItem(key);
          // localStorage 的配额按 UTF-16 码元计，不是按字符数
          bytes = raw ? raw.length * 2 : 0;
        } catch (_) {
          raw = null;
        }
        return { key, raw, bytes };
      });
      return describeArchives(entries, { now: new Date() });
    }
    function renderArchiveSection(panelBody) {
      const wrap = document.createElement("div");
      wrap.style.cssText = "border-top:1px solid #eee;margin-top:12px;padding-top:10px;";
      const title = document.createElement("div");
      title.style.cssText = "font-weight:600;margin-bottom:6px;";
      title.textContent = "\u672C\u5730\u65AD\u70B9\u5B58\u6863";
      wrap.appendChild(title);
      const body = document.createElement("div");
      body.style.cssText = "font-size:12px;color:#666;";
      wrap.appendChild(body);
      const makeButton = (label, color) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText = `border:1px solid #ddd;background:#fff;color:${color};border-radius:4px;padding:2px 6px;cursor:pointer;font-size:11px;`;
        return b;
      };
      const refresh = () => {
        const info = collectArchiveEntries();
        body.textContent = "";
        if (info.storageUnavailable) {
          const line = document.createElement("div");
          line.textContent = "\u6D4F\u89C8\u5668\u5B58\u50A8\u4E0D\u53EF\u7528\uFF08\u9690\u79C1\u6A21\u5F0F\u6216\u88AB\u7981\u7528\uFF09\uFF0C\u672C\u6B21\u65E0\u6CD5\u65AD\u70B9\u7EED\u6293\u3002";
          body.appendChild(line);
          return;
        }
        if (!info.rows.length && !info.corrupt.length) {
          const line = document.createElement("div");
          line.textContent = "\u76EE\u524D\u6CA1\u6709\u672A\u5B8C\u6210\u7684\u5B58\u6863\uFF1B\u5907\u4EFD\u5168\u90E8\u5B8C\u6210\u540E\u4F1A\u81EA\u52A8\u6E05\u7A7A\u3002";
          body.appendChild(line);
          return;
        }
        const sum = document.createElement("div");
        sum.style.cssText = "margin-bottom:6px;";
        sum.textContent = `\u5171 ${info.totals.count} \u4EFD\u5B58\u6863 \u00b7 ${info.totals.items} \u6761\u76EE \u00b7 \u7ea6 ${(info.totals.bytes / 1024 / 1024).toFixed(2)} MB`;
        body.appendChild(sum);
        for (const row of info.rows) {
          const line = document.createElement("div");
          line.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:4px;";
          const text = document.createElement("span");
          text.style.cssText = "flex:1;";
          text.textContent = archiveRowSummary(row);
          const del = makeButton("\u6E05\u7406", "#666");
          del.addEventListener("click", () => {
            const key = `${STORAGE_PREFIX}:${row.sourceId}:${row.media}:${row.mode}`;
            openDialog(document, {
              title: "\u6E05\u7406\u8FD9\u4EFD\u5B58\u6863\uFF1F",
              description: `${archiveRowSummary(row)}\n\u6E05\u6389\u4E4B\u540E\u8FD9\u4E00\u7C7B\u7684\u6293\u53D6\u8FDB\u5EA6\u5C31\u6CA1\u4E86\uFF0C\u53EA\u80FD\u4ECE\u5934\u518D\u6293\u3002\u5DF2\u4E0B\u8F7D\u7684\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\u3002`,
              contentNodes: [],
              backdrop: "none",
              actions: [
                { value: "cancel", label: "\u4FDD\u7559", kind: "secondary" },
                { value: "ok", label: "\u6E05\u7406", kind: "primary" }
              ],
              onClose: (reason, action) => {
                if (!action || action.value !== "ok") return;
                removeState(localStorage, key, {
                  logger: (kind, detail) => console.warn(`[\u8C46\u74E3\u5907\u4EFD] ${kind}: ${detail}`)
                });
                refresh();
              }
            });
          });
          line.appendChild(text);
          line.appendChild(del);
          body.appendChild(line);
        }
        if (info.corrupt.length) {
          const bad = document.createElement("div");
          bad.style.cssText = "color:#c0392b;margin-top:6px;";
          bad.textContent = `\u53E6\u6709 ${info.corrupt.length} \u4EFD\u5B58\u6863\u8BFB\u4E0D\u51FA\u6765\uFF08\u53EF\u80FD\u662F\u5199\u5165\u65f6\u88AB\u6D4F\u89C8\u5668\u622A\u65AD\uFF09\u3002`;
          const cleanBad = makeButton("\u6E05\u6389\u8BFB\u4E0D\u51FA\u6765\u7684", "#c0392b");
          cleanBad.addEventListener("click", () => {
            for (const key of info.corrupt) removeState(localStorage, key);
            refresh();
          });
          bad.appendChild(cleanBad);
          body.appendChild(bad);
        }
      };
      refresh();
      panelBody.appendChild(wrap);
    }
    const PENDING_SCOPE_KEY = "douban_backup_pending_scope";
    const PENDING_SCOPE_VERSION = 1;
    let pendingBaselineItems = null;
    function setPendingBaselineItems(items) {
      pendingBaselineItems = Array.isArray(items) && items.length ? items : null;
    }
    function takePendingBaselineItems() {
      const items = pendingBaselineItems;
      pendingBaselineItems = null;
      return items;
    }
    let pendingMigrationPack = false;
    function setPendingMigrationPack(enabled) {
      pendingMigrationPack = Boolean(enabled);
    }
    function takePendingMigrationPack() {
      const flag = pendingMigrationPack;
      pendingMigrationPack = false;
      return flag;
    }
    let pendingHtmlGallery = false;
    function setPendingHtmlGallery(enabled) {
      pendingHtmlGallery = Boolean(enabled);
    }
    function takePendingHtmlGallery() {
      const flag = pendingHtmlGallery;
      pendingHtmlGallery = false;
      return flag;
    }
    let pendingExtendedMedia = false;
    function setPendingExtendedMedia(enabled) {
      pendingExtendedMedia = Boolean(enabled);
    }
    function takePendingExtendedMedia() {
      const flag = pendingExtendedMedia;
      pendingExtendedMedia = false;
      return flag;
    }
    // 只给"刚刚在预览框里点过开始"这一轮用。超过 15 分钟就当没发生过：
    // 用户可能关掉标签页、跳转被拦、或者第二天重新打开豆瓣——那时他要的范围
    // 与昨天确认的那份没有任何关系，静默沿用旧范围比多问一次危险得多。
    const PENDING_SCOPE_TTL_MS = 15 * 60 * 1000;
    /** 预览框里"改好了"的范围：写一次、用一次就删（残留会让下一轮莫名继承旧范围） */
    function savePendingBackupScope(scope) {
      try {
        const storage = prefStorage();
        if (!storage) return false;
        storage.setItem(PENDING_SCOPE_KEY, JSON.stringify({
          v: PENDING_SCOPE_VERSION,
          t: Date.now(),
          scope,
        }));
        return true;
      } catch (_) {
        return false; // 隐私模式 / 配额满：退回正常对话框即可，绝不能因此崩掉
      }
    }
    function takePendingBackupScope() {
      try {
        const storage = prefStorage();
        if (!storage) return null;
        const raw = storage.getItem(PENDING_SCOPE_KEY);
        if (!raw) return null;
        storage.removeItem(PENDING_SCOPE_KEY);
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== PENDING_SCOPE_VERSION || !parsed.scope || !parsed.scope.include) return null;
        if (typeof parsed.t !== "number" || Date.now() - parsed.t > PENDING_SCOPE_TTL_MS) return null;
        return parsed.scope;
      } catch (_) {
        return null;
      }
    }
    /**
     * 「先看一眼会导出什么」（第 15 轮 · 用户要求：一键全量导出太不透明）。
     * 只读摘要 + 两个出口：直接按这个范围开始，或进范围对话框细调。
     * 它不改变任何默认行为——不点它，流程与以前完全一致。
     */
    function promptBackupPreview(people, opts = {}) {
      return new Promise((resolve) => {
        const autoPlan = profileAutoPlan();
        const defs = backupTaskDefinitions();
        const include = {};
        for (const def of defs) {
          include[def.key] = autoPlan && Array.isArray(autoPlan.tasks)
            ? autoPlan.tasks.includes(def.key)
            : defaultBackupInclude()[def.key] !== false;
        }
        const statuses = statusesFromInclude(include);
        const plan = describeBackupPlan({
          include,
          statuses,
          enrichDetails: !autoPlan || autoPlan.enrich !== false,
          formats: autoPlan && autoPlan.formats ? [...autoPlan.formats] : null,
          columns: dialogColumnCounts(),
          timeLabel: opts.timeLabel || '',
        });
        const box = document.createElement("div");
        box.setAttribute("data-dbx-backup-preview", "1");
        box.style.cssText = "font-size:13px;line-height:1.8;color:#333;white-space:pre-line;";
        box.textContent = plan.lines.join("\n");
        const sub = document.createElement("p");
        sub.style.cssText = "margin:8px 0 0 0;font-size:12px;color:#888;white-space:pre-line;";
        // 范围是从哪来的必须说出来：「方案勾的类别」与「用户自己没勾」在产物里长得一模一样，
        // 不点明原因就只能靠猜（第 15 轮 · 用户：方案可以带类别，但选择要看得见）。
        const chosenKeys = defs.filter((d) => include[d.key]).map((d) => d.key);
        const scopeCtx = { scopeLabels: scopeLabelMap(), allowedTasks: defs.map((d) => d.key) };
        const fromPlan = Boolean(autoPlan && Array.isArray(autoPlan.tasks) && autoPlan.tasks.length);
        const sourceLine = fromPlan
          ? `\u65b9\u6848\u300c${(activeProfile() || {}).name || ""}\u300d\u9650\u5b9a\u4e86\u8303\u56f4\uff1a${describeScope(chosenKeys, scopeCtx)}`
          : `\u9ed8\u8ba4\u5168\u9009\uff1a${describeScope(chosenKeys, scopeCtx)}`;
        sub.textContent = `${sourceLine}\n`
          + (plan.warnings.length ? `\u6ce8\u610f\uff1a\n${plan.warnings.map((w) => `  \u00b7 ${w}`).join("\n")}` : "");
        sub.setAttribute("data-dbx-backup-preview-warnings", String(plan.warnings.length));
        const tip = document.createElement("p");
        tip.style.cssText = "margin:10px 0 0 0;font-size:12px;color:#666;";
        tip.textContent = "\u5404\u5A92\u4ECB\u5C06\u6309\u4E13\u5C5E\u6E05\u723D\u4E2D\u6587\u8868\u5934\u72EC\u7ACB\u5206\u8868\uFF08\u52FE\u9009 Excel \u65F6\u9644\u591A\u8868\u6C47\u603B\u5DE5\u4F5C\u7C3F\uFF0C\u65E5\u8BB0\u81EA\u52A8\u8865\u6293\u5B8C\u6574\u6B63\u6587\uFF09\u3002\u5168\u7A0B\u5728\u672C\u5730\u6D4F\u89C8\u5668\u53EA\u8BFB\u5B8C\u6210\uFF0C\u4E0D\u4E0A\u4F20\u4EFB\u4F55\u6570\u636E\u3002\u4E2D\u9014\u53EF\u505C\uFF0C\u4E0B\u6B21\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002";
        const scope = { include, statuses, enrichDetails: !autoPlan || autoPlan.enrich !== false };
        openDialog(document, {
          title: "\u8fd9\u6b21\u4e00\u952e\u5168\u91cf\u5907\u4efd\u4f1a\u5bfc\u51fa\u4ec0\u4e48",
          description: `\u7528\u6237 ${people || ""}\u3002\u4e0b\u9762\u662f\u672c\u6b21\u7684\u8303\u56f4\u4e0e\u53e3\u5f84\uff0c\u968f\u65f6\u53ef\u4ee5\u6539\u3002`,
          contentNodes: [box, sub, tip],
          actions: [
            { value: "cancel", label: "\u5148\u4e0d\u5bfc", kind: "secondary" },
            { value: "adjust", label: "\u8c03\u6574\u8303\u56f4\u2026", kind: "secondary" },
            { value: "go", label: "\u5c31\u6309\u8fd9\u4e2a\u5f00\u59cb", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => resolve({ action: action ? action.value : "cancel", scope }),
        });
      });
    }
    async function runBackupFlow(payload) {
      const people = backupPeopleOf(payload);
      if (!people) {
        alert("无法确定要备份哪个用户。请打开自己的豆瓣个人主页（https://www.douban.com/people/你的ID/）再点「一键全量备份」。");
        return;
      }
      const sourceId = `backup-${people}`;
      let state = loadState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      if (!state) state = createNewState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      let tasks = normalizeBackupTasks(state, people);
      let repackOnly = false;
      if (state.items.length) {
        const choice = await promptBackupResume(tasks, state);
        if (!choice) {
          setOverlayStatus("\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uff0C\u4E0B\u6B21\u4ECD\u53EF\u7EE7\u7EED\u3002");
          return;
        }
        if (choice === "restart") {
          state = createNewState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
          tasks = buildBackupTasks({ people });
        } else if (choice === "repack") {
          repackOnly = true;
        }
      }
      // 开了「按方案直接导出」时连范围对话框也跳过：这就是"懒人路径"——
      // 存好方案，之后每次一键备份只有点一下、等一个 zip。
      const autoPlan = profileAutoPlan();
      // 预览框（面板上「先看一眼会导出什么」）已经让用户确认过范围 → 这一轮不再重问。
      // 只读一次即删，避免下一次点主按钮时还套着上一轮的选择。
      const pendingScope = takePendingBackupScope();
      const scope = repackOnly
        ? (() => {
            // 「直接打包上次的结果」没有发过任何请求：抓取状态只能按**存档里真正备完的档**写，
            // 用 statusesOfAll() 会让清单声称"三档都抓过"，而 v2.3 的存档根本没有 /do 记录。
            const doneInclude = Object.fromEntries(tasks.map((t) => [t.key, t.status === "done"]));
            // 只写真正有记录的媒体：给出 music(未选) 这种行等于暗示用户"你什么都没勾"，
            // 而 repack 的真相是"这一类的档根本不在存档里"。
            const all = statusesFromInclude(doneInclude);
            const statuses = Object.fromEntries(Object.entries(all).filter(([, codes]) => codes.length));
            return { include: Object.fromEntries(tasks.map((t) => [t.key, true])), statuses, enrichDetails: false };
          })()
        : pendingScope
        ? pendingScope
        : autoPlan
        ? (() => {
            const include = Object.fromEntries(
              tasks.map((t) => [
                t.key,
                autoPlan.tasks ? autoPlan.tasks.includes(t.key) : defaultBackupInclude()[t.key] !== false,
              ]),
            );
            return { include, statuses: statusesFromInclude(include), enrichDetails: autoPlan.enrich !== false };
          })()
        : await promptBackupScope(people);
      if (!scope) {
        setOverlayStatus("已取消。既有存档保持不变，下次仍可继续。");
        return;
      }
      if (!pendingScope && autoPlan && !repackOnly) {
        // 方案自动直导跳过了范围对话框：把"到底备了什么"回显在状态里，
        // 并告诉用户去哪儿改（第 15 轮 · 用户明确抱怨这一步是黑箱）。
        const preview = describeBackupPlan({
          include: scope.include,
          statuses: scope.statuses,
          enrichDetails: scope.enrichDetails,
          columns: dialogColumnCounts(),
        });
        setOverlayStatus(
          `\u6309\u65b9\u6848\u81ea\u52a8\u5f00\u59cb\uff1a${preview.fetched.join(" \u00b7 ")}`
          + `\uff1b\u8be6\u60c5\u9875\u8865\u6293${scope.enrichDetails ? "\u5f00" : "\u5173"}\u3002`
          + (preview.warnings.length ? ` \u6ce8\u610f\uff1a${preview.warnings.join("\uff1b")}` : "")
          + ` \u60f3\u6539\u8303\u56f4\uff1a\u9762\u677f\u4e0a\u70b9\u300c\u5148\u770b\u4e00\u773c\u4f1a\u5bfc\u51fa\u4ec0\u4e48\u300d\u3002`
        );
      }
      // 没勾的类别标成 skipped：清单里要看得见"这次故意没备"，
      // 而不是悄悄少一个任务（半年后没人记得自己当时勾了什么）。
      for (const task of tasks) {
        if (!scope.include[task.key]) task.status = "skipped";
      }
      tasks = tasks.filter((t) => scope.include[t.key] || t.status === "skipped");
      // 直接导出时时间范围也来自方案（否则"按方案跑"会漏掉这一维，产出比预期多一倍东西）
      const spec =
        (scope && scope.timeSpec) ||
        (autoPlan && autoPlan.time) ||
        readTimeFilterParams(new URLSearchParams(location.search)) || { mode: TIME_FILTER_MODES.ALL };
      const filter = createDateFilter(spec, { now: new Date() });
      if (!filter.ok) {
        setOverlayStatus(`时间范围无效：${filter.error}`);
        alert(`时间范围无效：${filter.error}\n请回到页面重新选择范围（广播与日记会按这个范围筛）。`);
        return;
      }
      if (!state.backup || typeof state.backup !== "object") state.backup = {};
      state.backup.scope = scope;
      state.backup.filter = spec;
      state.backup.filterLabel = filter.label;
      state.backup.tasks = tasks;
      state.backup.startedAt = state.backup.startedAt || new Date().toISOString();
      const startedAtMs = Date.now();

      runToken = createCancellationToken();
      currentRateGate = createRateGate({ minStartIntervalMs: RATE_LIMIT_MS, jitterRatio: DETAIL_JITTER_RATIO });
      renderCancelButton();

      let abortAll = "";
      const updateBackupVisualProgress = (phaseLabel) => {
        const snap = summarizeBackupStages(tasks);
        renderOverlayProgress({
          phase: phaseLabel || "\u6B63\u5728\u6293\u53D6\u5217\u8868",
          percent: snap.percent,
          stages: snap.stages,
          elapsedMs: Date.now() - startedAtMs,
          tone: "active",
        });
      };
      const baselineItems = repackOnly ? null : takePendingBaselineItems();
      const baselineIndex = baselineItems && baselineItems.length ? buildBaselineIndex(baselineItems) : null;
      if (!repackOnly) updateBackupVisualProgress("\u6B63\u5728\u51C6\u5907\u5168\u91CF\u5907\u4EFD");
      for (const task of repackOnly ? [] : tasks) {
        if (task.status === "skipped" || task.status === "done") continue;
        if (runToken.cancelled) { abortAll = "用户停止"; break; }
        task.status = "running";
        task.startedAt = task.startedAt || new Date().toISOString();
        updateBackupVisualProgress(`\u6B63\u5728\u6293\u53D6\uFF1A${task.label}`);
        // 续跑从**上一轮最后记账的那一页**接着翻（task.url 由 recordBackupPage 写入），
        // 已抓到的条目靠 data-sid / Subject ID 去重，所以重翻一页不会变成两条记录。
        // 注意 visited 只装本轮访问过的 URL：跨轮记住它们会让续跑在第一页就
        // 撞上"下一页已经访问过"而停住（防死循环的闸不该拦住合法的续抓）。
        let url = task.status === "running" && task.pages > 0 ? task.url : buildBackupTaskUrl(task, people, 0);
        const visited = new Set();
        const rawPages = [];
        let incrementalStreak = 0;
        visited.add(url);
        while (true) {
          if (runToken.cancelled) { abortAll = "用户停止"; break; }
          setOverlayStatus(`${backupProgress(tasks, { skippedByFilter: 0 })}\n${task.label}：正在抓 ${url.replace(/^https:\/\//, "")}`);
          let text = "";
          let pageError = "";
          try {
            text = await fetchWithRetry(url);
          } catch (error) {
            pageError = String(error?.message || error || "抓取失败");
          }
          if (pageError) {
            recordBackupPage(task, { url, items: [], error: pageError });
            settleBackupTask(task);
            break;
          }
          const doc = new DOMParser().parseFromString(text, "text/html");
          if (isBlockedResponse(doc)) {
            // 登录/验证墙：这不是"这一页没数据"，而是整轮都不能再往下走
            task.error = "遇到登录/验证/限流页面";
            settleBackupTask(task);
            abortAll = "遇到登录/安全验证，已停止后续任务";
            break;
          }
          let parsed;
          try {
            parsed = parseBackupPageItems(task, doc, url, filter);
          } catch (error) {
            // 单页解析崩掉不能带走整个任务：记账后停在这里，已抓到的部分保留
            recordBackupPage(task, { url, items: [], error: `解析失败：${String(error?.message || error)}` });
            settleBackupPageSafe(task);
            break;
          }
          if (parsed.status === PARSE_STATUS.BLOCKED) {
            task.error = parsed.reason || "页面要求登录/安全验证";
            settleBackupTask(task);
            abortAll = "遇到登录/安全验证，已停止后续任务";
            break;
          }
          if (parsed.status === PARSE_STATUS.STRUCTURE_MISMATCH && !parsed.items.length) {
            // 认不出结构：这一档判 failed 并写清原因，绝不让用户以为"我就是没标这些东西"
            task.error = parsed.reason || "页面结构无法识别";
            recordBackupPage(task, { url, items: [], error: task.error });
            settleBackupTask(task);
            break;
          }
          if (!parsed.items.length && parsed.emptyConfirmed) task.emptyConfirmed = true;
          // mergeItemsIntoState 内部已做 withMediaTypeAliases + 去重键（itemStateKey），
          // 这里再 map 一次等于把同一件事做两遍；replaced 也算重复，不能算新增。
          const merged = mergeItemsIntoState(state, parsed.items);
          recordBackupPage(task, {
            url,
            items: parsed.items,
            added: merged.added,
            duplicates: merged.skipped + merged.replaced,
          });
          state.backup.skippedByFilter = (state.backup.skippedByFilter || 0) + (parsed.skippedByFilter || 0);
          saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
          if (filter && filter.active && Array.isArray(parsed.rawItems)) {
            rawPages.push(parsed.rawItems);
            const stopDecision = decideStopPaging({ filter, pages: rawPages });
            if (stopDecision.stop) {
              task.stoppedBy = `time-filter:${stopDecision.reason}`;
              settleBackupTask(task);
              break;
            }
          }
          if (baselineIndex && baselineIndex.size > 0) {
            const pageForInc = Array.isArray(parsed.rawItems) ? parsed.rawItems : parsed.items;
            const incDecision = decideIncrementalStop({
              pageItems: pageForInc,
              baselineIndex,
              consecutiveUnchangedPages: incrementalStreak,
              requiredUnchangedPages: 1,
              enabled: true,
            });
            incrementalStreak = incDecision.consecutiveUnchangedPages;
            if (incDecision.stop) {
              task.stoppedBy = `incremental:${incDecision.reason}`;
              setOverlayStatus(`${task.label}：增量早停（整页 ${incDecision.stats.total} 条均未变化），跳过后续翻页`);
              settleBackupTask(task);
              break;
            }
          }
          const decision = nextBackupPage({
            task,
            nextHref: getRawNextPageHref(doc),
            visitedUrls: [...visited],
            pageItems: parsed.items,
            totalItems: task.items,
          });
          if (decision.stop) {
            task.stoppedBy = decision.reason;
            settleBackupTask(task);
            break;
          }
          url = decision.next;
          visited.add(url);
          task.url = url;
        }
        settleBackupTask(task);
        updateBackupVisualProgress(`\u5DF2\u5B8C\u6210\uFF1A${task.label}`);
        saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
        // 风控/取消之后**不许再去抓后面的类别**：继续抓只会加深封禁，
        // 而且每一类都会再撞一次墙，把"部分备份"拖成"整轮卡死"
        if (abortAll) break;
      }

      // 若本轮启用了增量基线，先将本次抓到的条目与基线融合：
      //   1. 保留已完成详情页元数据（避免重复请求详情页）；
      //   2. 未再翻到的基线旧条目完整带入本次导出包。
      if (baselineIndex && baselineIndex.size > 0 && !repackOnly) {
        const synced = mergeBaselineItems(state.items, baselineIndex);
        state.items = synced.items;
        state.backup.incremental = synced.stats;
        setOverlayStatus(
          `增量同步已合并：新增 ${synced.stats.added} / 变更 ${synced.stats.updated} / 未变 ${synced.stats.unchanged} / 沿用基线 ${synced.stats.carriedOver}`
        );
        saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
      }

      // 详情页补抓（可选）：复用同一个闸门与令牌，不新建并发系统
      let enrichment;
      if (scope.enrichDetails && !abortAll && !repackOnly) {
        // 待补清单的口径来自 fetch-status：只要不是 completed 就还要抓
        //（旧代码写死 !== "completed" 但没排除"本轮决定不抓"的语义，两者在这里等价，
        //  区别是现在 skipped 条目也会被这轮增量补上，正是任务书 §七-3 要的行为）
        // 书影音 + 日记都需要抓详情页：书影音拿作者/导演/出版社/ISBN，日记拿完整正文/图片/标签
        const pendingSubjects = state.items.filter(
          (item) => item && (isDetailEnrichable(item) || (isNoteItem(item) && Boolean(item.link))) && !isDetailFetched(item)
        );
        enrichment = { enabled: true, requested: pendingSubjects.length };
        if (pendingSubjects.length) {
          setOverlayStatus(`列表抓取完成，开始补全 ${pendingSubjects.length} 个条目的详情页（含日记正文，每条 ≥2 秒）...`);
          const { blocked, cancelled } = await enrichItemsSequentially(pendingSubjects, (batch) => {
            mergeItemsIntoState(state, batch);
            saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
          });
          if (blocked) abortAll = abortAll || `遇到风控：${blocked}`;
          if (cancelled) abortAll = abortAll || "用户停止";
        }
      } else {
        // 关键修复（真机误判的直接来源）：这一轮根本没发详情页请求，
        // 却把 1,797 条留在 pending，Notion 里看起来就像"抓取全坏了"。
        const changed = markEnrichmentSkipped(state.items, repackOnly ? "repack_only" : "enrich_off");
        enrichment = {
          enabled: false,
          reason: repackOnly ? "只重新打包（沿用已有存档）" : "本轮未勾选「补全书影音详情页」",
          marked: changed,
        };
        if (changed) {
          saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
        }
      }

      await deliverBackup({ state, tasks, people, filter, startedAtMs, abortAll, sourceId, enrichment, repackOnly });
    }
    function settleBackupPageSafe(task) {
      try {
        settleBackupTask(task);
      } catch (_) {
        task.status = "partial";
      }
    }
    function backupGroupOf(item) {
      const media = resolveItemMediaType(item);
      return media === "book" || media === "movie" || media === "music" || media === "note" || media === "broadcast" ? media : "";
    }
    // ---------- 导出阶段的收藏状态筛选（第 10 轮 §一-6） ----------
    // 与抓取阶段的筛选是两件不同的事：抓取决定"发不发那个状态的请求"，
    // 这里决定"已经躺在存档里的东西这次要交多少"。用户已经全量抓完，
    // 只想再导一份"想读+读过"，不该为此重跑一小时请求。
    // 红线：只产出**新数组**，state.items 一个字节都不改（存档是续抓的依据）。
    function promptExportStatusFilter(title, options = {}) {
      const items = options.items || [];
      const medias = STATUS_MEDIA.filter((media) => items.some((item) => (item && (item.media || item.mediaType)) === media));
      return new Promise((resolve) => {
        if (!medias.length) {
          // 本次数据里没有书影音条目（只有日记/广播）：状态筛选无从谈起，
          // 明确告知而不是弹一个空对话框让用户对着三行假选项发呆
          setOverlayStatus("本次条目里没有书影音记录，收藏状态筛选跳过（日记/广播不受影响）。");
          resolve({ statuses: {}, stats: null, skipped: "no-status-media" });
          return;
        }
        const distribution = describeStatusDistribution(items);
        const groups = [];
        for (const media of medias) {
          const options2 = statusesOf(media).map((st) => {
            const count = (distribution.distribution[media] || {})[st.code] || 0;
            const unknown = (distribution.distribution[media] || {})["(无法识别)"] || 0;
            return { key: st.code, label: `${st.label}（${count} 条）`, required: false, count };
          });
          const list = createCheckboxList(document, { options: options2, checked: options2.map((o) => o.key) });
          list.container.setAttribute("data-dbx-export-media", media);
          const head = document.createElement("div");
          head.style.cssText = "font-weight:600;font-size:13px;margin:12px 0 6px 0;color:#333;";
          head.textContent = `${({ book: "书籍", movie: "电影", music: "音乐" })[media]} · 要导出哪些收藏状态？`;
          groups.push({ media, list, head });
        }
        const unknownCount = distribution.unknown.length;
        const note = document.createElement("p");
        note.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;line-height:1.6;white-space:pre-line;";
        note.textContent = `从已有存档里挑选本次要交付的条目，不会重新抓取，也不会删改本地存档。${
          unknownCount ? `\n注意：有 ${unknownCount} 条的收藏状态无法识别，它们会被**保留**并写进导出说明（脚本不猜状态，也不静默丢数据）。` : ""
        }`;
        const readSelection = () => {
          const statuses = {};
          for (const group of groups) statuses[group.media] = group.list.selectedValues();
          return statuses;
        };
        openDialog(document, {
          title,
          description: options.description || "",
          contentNodes: [note, ...groups.flatMap((g) => [g.head, g.list.container])],
          validate: () => {
            const statuses = readSelection();
            const empty = Object.entries(statuses).filter(([, codes]) => !codes || !codes.length).map(([media]) => media);
            if (!empty.length) return "";
            const cn = { book: "书籍", movie: "电影", music: "音乐" };
            return `${empty.map((m) => cn[m]).join(" / ")}一个状态都没勾。要么勾至少一个，要么把该类从本次交付里整类取消（改回上一步的类别勾选）。`;
          },
          actions: [
            { value: "cancel", label: "取消", kind: "secondary" },
            { value: "ok", label: options.okLabel || "按所选状态导出", kind: "primary" },
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            resolve({ statuses: readSelection(), skipped: "" });
          },
        });
      });
    }

    // applyStatusFilterToGroups / BACKUP_DIR_NAMES / byteLengthOfBackupData 已抽离至 ./entry-backup-helpers.mjs
    async function deliverBackup({ state, tasks, people, filter, startedAtMs, abortAll, sourceId, enrichment, repackOnly }) {
      const items = state.items || [];
      if (!items.length) {
        setOverlayStatus(`没有抓到任何条目${abortAll ? `（${abortAll}）` : ""}。可以稍后重试；若页面提示需要登录，请先在浏览器里登录豆瓣，再点一次「一键全量备份」从断点继续。`);
        return;
      }
      const auto = autoSelectionFor("backup");
      const plan = profileRunPlan() || {};
      const backupScope = (state.backup && state.backup.scope) || {};
      const isPreconfigured = Boolean(backupScope.preconfigured);
      const legacyBilingualHeaders = Boolean(backupScope.legacyBilingualHeaders);
      const selectedFields = auto
        ? auto.fields
        : isPreconfigured
        ? null
        : await promptFieldSelection("backup");
      if (!isPreconfigured && !selectedFields) {
        setOverlayStatus("已取消导出。存档保持不变，下次可继续。");
        return;
      }
      const selectedFormats = auto
        ? auto.formats
        : isPreconfigured && Array.isArray(backupScope.formats) && backupScope.formats.length
        ? new Set(backupScope.formats)
        : await promptFormatSelection(EXPORT_FORMATS.ALL, {
            profileScope: tasks.map((task) => task.key),
            scopeNotice: "\u5168\u91CF\u5907\u4EFD\uff1A\u6BCF\u4E2A\u7C7B\u522B\u5404\u51FA\u4E00\u5957\u6240\u9009\u683C\u5F0F\u7684\u6587\u4EF6\uff0C\u6253\u8FDB\u540C\u4E00\u4E2A zip\u3002",
          });
      if (!selectedFormats || !selectedFormats.size) {
        setOverlayStatus("已取消导出。存档保持不变，下次可继续。");
        return;
      }
      if (auto && auto.notes && auto.notes.length) {
        console.log(`[\u8C46\u74E3\u5907\u4EFD] ${auto.notes.join(' / ')}`);
      }
      setOverlayStatus("正在打包备份文件...");
      const warnings = [];
      if (abortAll) warnings.push(String(abortAll));
      // 字段对账（真机证据 2026-12-17 run-a-enrich-off）：方案存的是**一份不分媒体的字段 id 集合**，
      // 而它常常是在别的媒体页面上建的（这一份就是在日记页勾的 30/30）。直接套到每个类别，
      // 那个类别真正有的专属列就被静默裁掉——广播表少了 广播ID / 动态类型 / 转播来源 / 关联条目，
      // 而这四列的数据其实抓到了（只留在 JSON 里）。所以按类别交付前逐类别重新对账：
      // 方案像"全都要"的，把这一类别的专属列补回来；方案明显是轻量取舍的，只留正文与时间并说明。
      const fieldAudit = {};
      const groupFields = new Map();
      const fieldsForGroup = (group) => {
        if (!groupFields.has(group)) {
          const rec = reconcileFieldsForGroup(selectedFields, group);
          if (selectedFields && selectedFields.size) {
            fieldAudit[group] = {
              declared: selectedFields.size,
              exhaustive: rec.exhaustive,
              reconciled: rec.reconciled,
              autoFilled: (rec.filled || []).map((g) => ({ label: g.label, ids: [...g.ids] })),
              keptEssentials: (rec.partial || []).map((g) => ({ label: g.label, ids: [...g.ids] })),
              omitted: (rec.omitted || []).map((g) => ({ label: g.label, ids: [...g.ids] })),
            };
          }
          groupFields.set(group, rec.fields && rec.fields.size ? rec.fields : selectedFields);
        }
        return groupFields.get(group);
      };
      try {
        // 分类别出文件，而不是把书/影/音/日记/广播塞进同一张表：
        // 合表会让 Notion 多出一整排永远为空的列（一本书不会有"广播正文"），
        // 分开出表每个 CSV 的列都是那一类真正有的字段。
        const baseName = `douban-backup-${new Date().toISOString().slice(0, 10)}`;
        const entries = [];
        const taken = new Set();
        let grouped = new Map(); // 后面按收藏状态筛交付副本时会整体替换（state.items 始终不动）
        for (const item of items) {
          const group = backupGroupOf(item) || "misc";
          if (!grouped.has(group)) grouped.set(group, []);
          grouped.get(group).push(item);
        }
        // 去重（任务书 §四）：每个类别内部按 Subject ID 合并同一条目的多来源记录。
        // 合并只发生在**交付副本**上，state 不动 —— 存档是续抓的依据，
        // 在这里改它会连带影响下次运行的断点判定。
        const dedupeReports = {};
        for (const [group, list] of grouped) {
          const { items: deduped, report } = dedupeItems(list);
          grouped.set(group, deduped);
          dedupeReports[group] = report;
        }
        // §一-6 导出阶段的收藏状态筛选。放在去重**之后**：
        // 先合同 ID 记录再看状态，否则"想读的一条 + 读过的一条"会被当成两条分别判定，
        // 用户勾了读过却拿不到那条其实读过的书。
        // 「按方案直接导出」（auto）时不弹这个框：懒人路径零配置 = 交出全部已抓到的。
        const fetchStatuses = (state.backup && state.backup.scope && state.backup.scope.statuses) || null;
        let statusFilter = { fetch: fetchStatuses, export: null, stats: null, skipped: "" };
        if (!auto && !isPreconfigured) {
          const picked = await promptExportStatusFilter("导出备份：选择要交付的收藏状态", {
            items: [...grouped.values()].flat(),
            description: "只影响这一次交付的文件，不会重新抓取，也不会改动本地断点存档。",
          });
          if (!picked) {
            setOverlayStatus("已取消导出。存档保持不变，下次仍可继续或换一种状态重新导出。");
            return;
          }
          if (picked.skipped) {
            statusFilter.skipped = picked.skipped;
          } else {
            const filtered = applyStatusFilterToGroups(grouped, picked.statuses);
            grouped = filtered.grouped;
            statusFilter.export = picked.statuses;
            statusFilter.stats = filtered.stats;
            if (filtered.stats.unknown.length) {
              warnings.push(`${filtered.stats.unknown.length} 条的收藏状态无法识别，已保留并写进清单 statusFilter.unknown（脚本不猜状态、不静默删）`);
            }
            if (!filtered.stats.kept) {
              warnings.push("按所选收藏状态筛完没有剩余条目：请确认勾的状态与存档里的实际状态分布");
            }
          }
        }
        const dedupeCombined = {
          mergedCount: 0,
          sameTitleGroups: 0,
          conflicts: 0,
          statusViolations: 0,
        };
        const dedupeDoc = [];
        for (const [group, report] of Object.entries(dedupeReports)) {
          if (!report) continue;
          dedupeCombined.mergedCount += report.mergedCount;
          dedupeCombined.sameTitleGroups += report.sameTitleGroups.length;
          dedupeCombined.conflicts += report.conflicts.length;
          dedupeCombined.statusViolations += report.statusViolations.length;
          if (report.mergedCount || report.conflicts.length || report.sameTitleGroups.length || report.statusViolations.length) {
            dedupeDoc.push(renderDedupeReport(report, { scope: group }));
          }
        }
        const manifestTotals = {};
        for (const [group, dirName] of [...BACKUP_GROUP_DIRS, ["misc", "misc"]]) {
          const groupItems = grouped.get(group) || [];
          if (!groupItems.length) continue;
          let groupPure;
          try {
            groupPure = createDownloadsPure(
              groupItems,
              group === "misc" ? "mixed" : group,
              "full",
              fieldsForGroup(group),
              selectedFormats,
              // 备份包里的表头也跟着方案走：给 Notion 用的列名，备份里也该是他要的那套
              { columnLabels: (auto && auto.columnLabels) || plan.columnLabels || null, legacyBilingualHeaders }
            );
          } catch (error) {
            // 单个类别构造失败不能带走整包（例如该类别对某格式不适用）
            warnings.push(`${dirName} 导出失败：${String(error?.message || error)}`);
            continue;
          }
          for (const entry of backupEntriesFromDownloads(groupPure, { base: `${baseName}/${dirName}` })) {
            if (taken.has(entry.name)) {
              // 同名只会来自不同类别的 Obsidian 笔记标题，撞了就加序号：
              // createZip 对重名是**抛错**，宁可文件名难看也不能整包失败
              let i = 2;
              while (entry.name.includes("/") && taken.has(entry.name.replace(/(\.[^.]+)$/, `-${i}$1`))) i += 1;
              entry.name = entry.name.replace(/(\.[^.]+)$/, `-${i}$1`);
            }
            taken.add(entry.name);
            entries.push(entry);
          }
          manifestTotals[dirName] = groupItems.length;
        }
        // 多 Sheet 汇总工作簿：选了 Excel 时在压缩包根目录放一份按类型分 Sheet 的总表（书籍 / 电影 / 音乐 / 日记 / 广播）
        let hasMultiSheetXlsx = false;
        if (selectedFormats.has(EXPORT_FORMATS.XLSX)) {
          try {
            const wb = buildBackupWorkbook(grouped, {
              baseName,
              fieldsForGroup,
              columnLabels: (auto && auto.columnLabels) || plan.columnLabels || null,
              legacyBilingualHeaders,
            });
            if (wb) {
              const wbName = `${baseName}/${wb.fileName}`;
              if (!taken.has(wbName)) {
                taken.add(wbName);
                entries.push({ name: wbName, data: wb.content, kind: "xlsx" });
                hasMultiSheetXlsx = true;
              }
            }
          } catch (error) {
            warnings.push(`多工作表 Excel 汇总生成失败：${String(error?.message || error)}`);
          }
        }
        // 可选跨平台迁移包（Letterboxd / Goodreads / NeoDB CSV）
        if (takePendingMigrationPack()) {
          try {
            const allExportItems = [];
            for (const list of grouped.values()) {
              if (Array.isArray(list)) allExportItems.push(...list);
            }
            const migBundle = buildMigrationBundle(allExportItems, { datePart: new Date().toISOString().slice(0, 10) });
            for (const mf of migBundle.files) {
              const mName = `${baseName}/migration/${mf.fileName}`;
              if (!taken.has(mName)) {
                taken.add(mName);
                entries.push({ name: mName, data: mf.content, kind: "migration" });
              }
            }
          } catch (error) {
            warnings.push(`跨平台迁移包生成失败：${String(error?.message || error)}`);
          }
        }
        // 可选离线静态 HTML 书影音画廊 + 文化档案统计报告（Issue #30）与扩展品类（Issue #31）
        const wantHtmlGallery = takePendingHtmlGallery();
        const wantExtendedMedia = takePendingExtendedMedia();
        const extItemsCollected = [];
        if (wantExtendedMedia && people) {
          try {
            const extTasks = buildExtendedMediaTasks(people, {
              includeReviews: true,
              includeGames: true,
              includeDramas: true,
            });
            for (const extTask of extTasks) {
              try {
                const htmlText = await fetchWithRetry(extTask.url);
                const doc = new DOMParser().parseFromString(htmlText, "text/html");
                const parsed = extTask.media === "review"
                  ? parseReviewListPage(doc, { currentUrl: extTask.url, peopleId: people })
                  : extTask.media === "game"
                    ? parseGameListPage(doc, { currentUrl: extTask.url, peopleId: people, mode: extTask.mode })
                    : parseDramaListPage(doc, { currentUrl: extTask.url, peopleId: people, mode: extTask.mode });
                if (parsed && Array.isArray(parsed.items) && parsed.items.length) {
                  extItemsCollected.push(...parsed.items);
                }
              } catch (extErr) {
                warnings.push(`扩展品类 ${extTask.label} 抓取跳过：${String(extErr?.message || extErr)}`);
              }
            }
            if (extItemsCollected.length) {
              const extBundle = buildExtendedMediaBundle(extItemsCollected, { datePart: new Date().toISOString().slice(0, 10) });
              for (const ef of extBundle.files) {
                const eName = `${baseName}/extended/${ef.fileName}`;
                if (!taken.has(eName)) {
                  taken.add(eName);
                  entries.push({ name: eName, data: ef.content, kind: "extended" });
                }
              }
            }
          } catch (error) {
            warnings.push(`扩展品类打包失败：${String(error?.message || error)}`);
          }
        }
        if (wantHtmlGallery) {
          try {
            const allExportItems = [];
            for (const list of grouped.values()) {
              if (Array.isArray(list)) allExportItems.push(...list);
            }
            if (extItemsCollected.length) {
              allExportItems.push(...extItemsCollected);
            }
            const todayStr = new Date().toISOString().slice(0, 10);
            const gallery = buildHtmlGallery(allExportItems, {
              ownerName: people || "",
              generatedAt: todayStr,
            });
            const galleryName = `${baseName}/${gallery.fileName}`;
            if (!taken.has(galleryName)) {
              taken.add(galleryName);
              entries.push({ name: galleryName, data: gallery.html, kind: "html-gallery" });
            }
            const reportMd = generateCultureReportMarkdown(allExportItems, { generatedAt: todayStr });
            const reportName = `${baseName}/stats/culture-report.md`;
            if (!taken.has(reportName)) {
              taken.add(reportName);
              entries.push({ name: reportName, data: reportMd, kind: "report" });
            }
          } catch (error) {
            warnings.push(`离线 HTML 画廊生成失败：${String(error?.message || error)}`);
          }
        }
        if (!entries.length) {
          throw new Error("所选格式没有生成任何文件");
        }
        // 去重报告必须落在包里（§四-4「对无法判定的重复条目输出可审计的处理报告」），
        // 而不是只在控制台滚一行。
        entries.push({
          name: `${baseName}/reports/dedupe-report.md`,
          data: dedupeDoc.length
            ? dedupeDoc.join("\n\n---\n\n")
            : "# 去重与冲突处理报告\n\n各类别均未发现同 ID 重复、同名冲突或跨媒体状态污染。\n",
          kind: "report",
        });
        // Notion 分库交付（任务书 §五/§七）：视图配置 + 导入指南 + 正文页面文件。
        if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
          const notionBundle = buildNotionBundle(Object.fromEntries(grouped), {
            version: SCRIPT_VERSION,
            selectedFields: selectedFields && selectedFields.size ? selectedFields : null,
          });
          assertNotionBundleIntegrity(notionBundle);
          for (const file of notionBundle.files) {
            // CSV 本身由上面的分类别产物给出（同一套列口径），这里只补它做不到的部分
            if (file.fileName.endsWith(".csv")) continue;
            const name = `${baseName}/notion/${file.fileName}`;
            if (taken.has(name)) continue;
            taken.add(name);
            entries.push({ name, data: file.content, kind: file.fileName.endsWith(".json") ? "config" : "report" });
          }
          for (const file of notionBundle.files.filter((f) => f.fileName.endsWith(".md") && !f.fileName.startsWith("NOTION"))) {
            const name = `${baseName}/notion/${file.fileName}`;
            if (taken.has(name)) continue;
            taken.add(name);
            entries.push({ name, data: file.content, kind: "markdown" });
          }
        }
        // 说明与警告分开装：警告会让这次交付被判成"部分完成"，
        // 而"补回了 4 列""解析比入库多 3 条（翻页重叠）"是**账目说明**，不是没备完。
        const notes = [];
        const auditLine = describeFieldAudit(fieldAudit);
        if (auditLine) notes.push(`列按类别重新对账：${auditLine}`);
        const countAudit = buildBackupCountAudit(tasks, manifestTotals);
        for (const row of countAudit.storedVsParsed) {
          if (row.unaccounted) {
            warnings.push(`${row.dir} 有 ${row.unaccounted} 条既没进存档也没记成重复：请看 ${row.dir}/data/*.json 核对`);
          } else {
            notes.push(`${row.dir} 解析 ${row.parsed} 条、入库 ${row.stored} 条：差的 ${row.parsedMinusStored} 条是翻页重叠的同 ID 条目（已去重，不是丢数据）`);
          }
        }
        const manifest = buildBackupManifest({
          repackOnly: Boolean(repackOnly),
          profile: profileStamp(),
          statusFilter,
          tasks,
          items,
          version: SCRIPT_VERSION,
          startedAt: state.backup && state.backup.startedAt,
          durationMs: Date.now() - startedAtMs,
          source: people,
          filterLabel: filter && filter.active ? filter.label : "全部时间",
          storageLevel: state.persistLevel || "full",
          errors: warnings,
          countsByDir: manifestTotals,
          fieldAudit,
          enrichment: enrichment || null,
          dedupe: dedupeCombined,
        });
        const readme = buildBackupReadme(manifest);
        const listed = [
          ...entries.map((e) => ({ name: e.name, bytes: byteLengthOfBackupData(e.data), kind: e.kind || "file" })),
          { name: "README.txt", bytes: byteLengthOfBackupData(readme), kind: "readme" },
        ];
        const finalized = stabilizeManifestFiles(manifest, listed, byteLengthOfBackupData);
        if (!finalized.stable) {
          warnings.push("清单内 MANIFEST.json 自身体积未能收敛，该数值仅供参考");
        }
        const packed = assembleBackupEntries({ entries, manifest, manifestText: finalized.text, readmeText: readme });
        const zipBytes = createZip(packed.files.map((f) => ({ name: f.name, data: f.data })));
        const fileName = `${baseName}.zip`;
        const url = createBlobUrl(zipBytes, "application/zip");
        triggerDownload(url, fileName);
        const delivered = [{ format: "bundle", fileName, url, note: `${packed.files.length} 个文件 / ${(zipBytes.length / 1024).toFixed(0)} KB` }];
        const incomplete = manifest.incomplete || Boolean(abortAll) || warnings.length > 0;
        const durationMs = Date.now() - startedAtMs;
        const stageSnap = summarizeBackupStages(tasks);
        renderOverlayProgress({
          phase: incomplete ? "\u5907\u4EFD\u90E8\u5206\u5B8C\u6210" : "\u5168\u91CF\u5907\u4EFD\u5DF2\u5B8C\u6210",
          percent: incomplete ? stageSnap.percent : 100,
          stages: stageSnap.stages,
          elapsedMs: durationMs,
          tone: incomplete ? "warn" : "done",
        });
        renderRedownloadLinks(delivered);
        const summaryData = buildCompletionSummaryData({
          items,
          manifestTotals,
          zipBytes: zipBytes.length,
          fileCount: packed.files.length,
          durationMs,
          incomplete,
          hasMultiSheetXlsx,
          warnings,
          tasks,
        });
        const actionsWrap = qs("#douban-media-export-actions");
        if (actionsWrap) {
          const card = renderCompletionSummaryCard(summaryData, {
            onResume: incomplete
              ? () => {
                  const resumeUrl = new URL(location.href);
                  resumeUrl.searchParams.set(BACKUP_FLAG, "1");
                  resumeUrl.searchParams.set("douban_backup_people", people);
                  navigateTo(resumeUrl.toString(), "\u65AD\u70B9\u7EED\u6293");
                }
              : null,
          });
          actionsWrap.insertBefore(card, actionsWrap.firstChild);
        }
        releaseObjectUrl(url, OBJECT_URL_RELEASE_GRACE_MS);
        setOverlayStatus(
          `一键备份完成${incomplete ? "（部分完成）" : ""}。\n` +
          `条目：${items.length}（${Object.entries(manifestTotals).map(([d, n]) => `${d} ${n}`).join("、")}）\n` +
          `${formatFetchSummary(summarizeFetchStatuses(items))}\n` +
          `压缩包：${fileName}\n内含 ${packed.files.length} 个文件，另有 MANIFEST.json / README.txt\n` +
          (fetchStatusNote(manifest.fetchStatus) ? `说明：${fetchStatusNote(manifest.fetchStatus)}\n` : "") +
          (manifest.contentFetch && manifest.contentFetch.note ? `说明：${manifest.contentFetch.note}\n` : "") +
          (notes.length ? `说明：\n${notes.map((w) => `· ${w}`).join("\n")}\n` : "") +
          (warnings.length ? `注意事项：\n${warnings.map((w) => `· ${w}`).join("\n")}\n` : "") +
          (incomplete ? "若有类别没跑完，再点一次「一键全量备份」会从断点继续。\n" : "") +
          (storageNotice ? `${storageNotice}\n` : "")
        );
        if (!incomplete) clearState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      } catch (error) {
        setOverlayStatus(`打包失败：${String(error?.message || error)}`);
        alert(`打包失败：${String(error?.message || error)}\n已抓取的数据仍在存档里：可以改成只导出单个类别（书/电影/音乐/日记/广播），或减少勾选的格式后重试。`);
      }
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
      // 一键全量备份同样自成流程：它跨 3 个站点抓 8 类内容，
      // 与"当前这一页"的翻页模型无关（页内 fetch，不 reload）
      if (selectedMedia === "backup" && sourceId) {
        return runBackupFlow(payload);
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
      const pageTimeSpec = readTimeFilterParams(new URLSearchParams(location.search));
      const pageTimeFilter =
        pageTimeSpec && pageTimeSpec.mode && pageTimeSpec.mode !== TIME_FILTER_MODES.ALL
          ? createDateFilter(pageTimeSpec, { now: new Date() })
          : null;
      const activeTimeFilter = pageTimeFilter && pageTimeFilter.ok && pageTimeFilter.active ? pageTimeFilter : null;

      setOverlayStatus(
        `\u6B63\u5728\u6293\u53D6\u5217\u8868\u9875...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u5F53\u524D start=${currentStart}${activeTimeFilter ? `\n\u65F6\u95F4\u8303\u56F4\uFF1A${activeTimeFilter.label}` : ""}`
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
      const filteredPageItems = activeTimeFilter ? filterItemsByTime(pageItems, activeTimeFilter).kept : pageItems;
      const stateItemMap = /* @__PURE__ */ new Map();
      state.items.forEach((item) => {
        stateItemMap.set(
          itemStateKey(item),
          item
        );
      });
      const reusedItems = [];
      const itemsToFetch = [];
      filteredPageItems.forEach((pageItem) => {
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
        sourceId,
        activeTimeFilter ? pageTimeSpec : null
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
    // Chrome / Edge MV3 扩展 Popup 唤醒当前页面导出浮窗（Issue #32）
    if (
      typeof chrome !== "undefined" &&
      chrome &&
      chrome.runtime &&
      chrome.runtime.onMessage &&
      typeof chrome.runtime.onMessage.addListener === "function"
    ) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.type !== EXT_OPEN_PANEL_MESSAGE_TYPE) return false;
        const panel =
          document.querySelector("[data-dbx-panel]") ||
          document.getElementById("dbx-export-panel") ||
          document.getElementById("douban-exporter-panel") ||
          document.querySelector(".dbx-panel, .douban-export-panel");
        if (panel) {
          panel.style.display = "";
          if (typeof panel.scrollIntoView === "function") {
            panel.scrollIntoView({ behavior: "smooth", block: "center" });
          }
          const prevShadow = panel.style.boxShadow;
          panel.style.boxShadow = "0 0 0 3px #1b7f4b, 0 8px 24px rgba(27,127,75,0.28)";
          setTimeout(() => {
            panel.style.boxShadow = prevShadow;
          }, 1600);
          sendResponse({ ok: true });
          return false;
        }
        sendResponse({ ok: false, reason: "panel-not-found" });
        return false;
      });
    }
    if (isHomepage()) {
      injectHomepageLinks();
    }
    if (isMediaListPage() && !isExportMode()) {
      injectMediaListLinks();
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


