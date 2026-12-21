// ============================================================
// 一键全量备份：任务编排、翻页游标、进度与备份清单（纯函数层）
//
// 为什么需要它：此前"备份我的豆瓣"要用户点 8 个按钮（书的读过/想读、电影、
// 音乐、日记、广播、豆列），每个按钮各自翻页、各自出一个文件。
// 那不是备份工具，那是 8 个导出器。真正的闭环应该是：
//   选一次范围 → 一次跑完 → 交付**一个**压缩包 → 里面附带一份"这次到底备了什么"的清单。
//
// 本层刻意不碰 DOM、不碰 location、不发请求 —— 全部是可单测的纯计算：
//   · 任务表怎么生成、顺序是什么、哪些可以跳过
//   · 翻页游标如何前进、什么时候必须停（含死循环保护）
//   · 单个任务失败如何隔离（不许把整轮备份带走）
//   · MANIFEST 的形状（这是"备份"与"一堆文件"的区别）
//   · 单包交付的文件布局与命名（重名必须报错，createZip 会拒收）
// 网络、存档、DOM 解析都在 src/userscript-entry.js 的装配层，
// 并且复用既有的 fetchWithRetry / mergeItemsIntoState / createDownloads / createZip。
// ============================================================

import { TIME_FILTER_MODES } from './time-filter.mjs';
import {
  summarizeFetchStatuses,
  summarizeDetailStatuses,
  isDetailEnrichable,
  classifyFetchFailure,
  fetchStatusNote,
  formatFetchSummary,
} from './fetch-status.mjs';
import { statusesOf, statusTaskKey, resolveStatusSelection, labelForCode } from './collection-status.mjs';
import { FIELD_SCHEMA } from './export-pure.mjs';

/** 媒体 → 列表页站点 / 中文名（状态三档由 collection-status 提供） */
const MEDIA_HOST = Object.freeze({ book: 'book.douban.com', movie: 'movie.douban.com', music: 'music.douban.com' });
/** 任务表用的媒体名（下面存档一节另有 MEDIA_LABEL，那份含 mixed/backup 等存档专用桶） */
const TASK_MEDIA_LABEL = Object.freeze({ book: '书籍', movie: '电影', music: '音乐', note: '日记', broadcast: '广播' });

/** 备份任务键：同时用作断点存档里的分片键，改名等于让老存档作废 */
export const BACKUP_TASKS = Object.freeze({
  BOOK_WISH: 'book-wish',
  BOOK_DO: 'book-do',
  BOOK_COLLECT: 'book-collect',
  MOVIE_WISH: 'movie-wish',
  MOVIE_DO: 'movie-do',
  MOVIE_COLLECT: 'movie-collect',
  MUSIC_WISH: 'music-wish',
  MUSIC_DO: 'music-do',
  MUSIC_COLLECT: 'music-collect',
  NOTES: 'notes',
  BROADCASTS: 'broadcasts',
});

/**
 * 任务表（顺序即执行顺序：先小列表后大列表，用户能早点看到东西在动）。
 *
 * 第 10 轮 §一：书影音各有三个收藏状态，`wish / do / collect`
 * 直接对应豆瓣列表页路径 `/people/<user>/<path>`（第三方抓取工具与豆瓣页面自身同构，
 * 见 docs/REPORT-ROUND10.md「URL 依据」一节；音乐站点的 /do 仍需真机复验）。
 * 状态词与内部枚举只在 src/collection-status.mjs 定义一次，这里取用。
 */
const TASK_DEFS = Object.freeze(
  [
    { media: 'book', kind: 'subject' },
    { media: 'movie', kind: 'subject' },
    { media: 'music', kind: 'subject' },
  ]
    .flatMap(({ media, kind }) =>
      statusesOf(media).map((s) =>
        Object.freeze({
          key: statusTaskKey(media, s.code),
          media,
          mode: s.code,
          statusCode: s.code,
          statusLabel: s.label,
          host: MEDIA_HOST[media],
          path: s.path,
          label: `${TASK_MEDIA_LABEL[media]} · ${s.label}`,
          kind,
        }),
      ),
    )
    .concat([
      Object.freeze({ key: BACKUP_TASKS.NOTES, media: 'note', mode: 'note', host: 'www.douban.com', path: 'notes', label: '日记', kind: 'note' }),
      Object.freeze({ key: BACKUP_TASKS.BROADCASTS, media: 'broadcast', mode: 'broadcast', host: 'www.douban.com', path: 'statuses', label: '广播', kind: 'broadcast' }),
    ]),
);

/**
 * 单轮翻页上限：豆瓣的"下一页"链接在末页偶尔会指回自己，没有这道闸就是死循环。
 *
 * 这道闸的口径是**本轮**，不是"这个任务的整个生命周期"：真机上有人 3,140 条广播
 * （约 157 页），旧值 120 一旦撞上，存档里的累计页数就永远 >= 上限，
 * 之后每跑一轮只多翻一页、下一轮又立刻被上限截住——用户看到的是"广播永远备不完"。
 * 累计页数仍然保留在 task.pages 里（清单要用），本轮增量由 pagesAtStart 扣出来。
 */
export const BACKUP_MAX_PAGES_PER_TASK = 300;
/** 单任务条数软上限（同样按**本轮**算：累计条数早就越过这道线的账号不该被永久卡住） */
export const BACKUP_MAX_ITEMS_PER_TASK = 6000;

/**
 * 生成任务表。
 *
 * @param {{include?:Record<string,boolean>, people:string, only?:string[]}} options
 *   include 里显式为 false 的任务被剔除；未出现的任务默认执行。
 *   only 用于"只重跑某几个任务"（续跑/单独重试）。
 * @returns {object[]} 任务数组（浅拷贝，可安全被调用方修改 status 等字段）
 */
export function buildBackupTasks(options = {}) {
  const people = String(options.people || '').trim();
  if (!people) throw new Error('buildBackupTasks 需要一个豆瓣用户名/用户 ID（people）');
  const include = options.include || {};
  const only = Array.isArray(options.only) && options.only.length ? new Set(options.only) : null;
  return TASK_DEFS.filter((def) => (only ? only.has(def.key) : include[def.key] !== false)).map((def) => ({
    ...def,
    people,
    url: buildBackupTaskUrl(def, people, 0),
    status: 'pending',
    pages: 0,
    items: 0,
    // 本轮增量（上限判定用）：跨轮续跑时 pages/items 是累计值，拿它们比上限会把
    // 第二次以后的每一轮都立刻截停（真机：广播永远停在 120 页）
    runPages: 0,
    runItems: 0,
    maxPages: Number(options.maxPages) || BACKUP_MAX_PAGES_PER_TASK,
    maxItems: Number(options.maxItems) || BACKUP_MAX_ITEMS_PER_TASK,
    added: 0,
    duplicates: 0,
    failedPages: 0,
    // 「这一档本来就是空的」由解析层确认（页面结构正常但零条目），与"抓失败"是两回事
    emptyConfirmed: false,
    error: '',
    stoppedBy: '',
    startedAt: null,
    finishedAt: null,
  }));
}

/** 任务首页/后续页 URL：与手工导出用的链接同构，只是不带 dexport（我们是抓取，不是导航） */
export function buildBackupTaskUrl(task, people, start = 0) {
  const url = new URL(`https://${task.host}/people/${encodeURIComponent(people)}/${task.path}`);
  url.searchParams.set('start', String(start));
  if (task.kind === 'subject') {
    // 与 buildPeopleExportLink 保持一致：按时间排序 + 全部评分/全部状态 + 列表视图
    url.searchParams.set('sort', 'time');
    url.searchParams.set('rating', 'all');
    url.searchParams.set('filter', 'all');
    url.searchParams.set('mode', 'list');
  }
  return url.toString();
}

/**
 * 计算任务的下一页。
 *
 * 三条停止规则（顺序即优先级）：
 *   1. 页面没有"下一页"链接 → 正常到底；
 *   2. 目标 URL 与本页相同 / 已经访问过 → **停在原地**，这是死循环保护。
 *      豆瓣的分页组件在末页有时仍渲染 a.next 指回当前页，若只判"有没有链接"就会转到天荒地老；
 *   3. 页数或条数触到硬上限 → 停止并在结果里说明，让清单能诚实交代"没备完"。
 *
 * @returns {{next:string|null, stop:boolean, reason:string}}
 */
export function nextBackupPage({ task, nextHref, visitedUrls, pageItems, totalItems }) {
  const visited = new Set(visitedUrls || []);
  // 上限只看**本轮**翻了多少页 / 抓了多少条。老存档没有 runPages 时退回累计值，
  // 宁可保守（照旧判 partial）也不要让一个已经跑了几百页的任务突然变成"上不封顶"。
  const pageCount = Number.isFinite(Number(task.runPages)) && task.runPages !== undefined && task.runPages !== null
    ? Number(task.runPages)
    : Number(task.pages) || 0;
  const collected = Number(totalItems) || 0;
  const itemsThisRun = task.runItems !== undefined && task.runItems !== null ? Number(task.runItems) || 0 : collected;
  const maxPages = Number(task.maxPages) || BACKUP_MAX_PAGES_PER_TASK;
  const maxItems = Number(task.maxItems) || BACKUP_MAX_ITEMS_PER_TASK;
  if (pageCount >= maxPages) {
    return {
      next: null,
      stop: true,
      reason: `本轮已翻满 ${pageCount} 页（单轮上限 ${maxPages} 页），这一档可能还没备完：再点一次「一键全量备份」会从下一页接着抓，已抓到的条目不会重抓`,
    };
  }
  if (itemsThisRun >= maxItems) {
    return {
      next: null,
      stop: true,
      reason: `本轮已抓满 ${itemsThisRun} 条（单轮条数上限 ${maxItems}），这一档可能还没备完：再跑一次会从断点继续`,
    };
  }
  const href = String(nextHref || '').trim();
  if (!href) return { next: null, stop: true, reason: '没有下一页链接（已到末页）' };
  let absolute;
  try {
    absolute = new URL(href, task.url).href;
  } catch (_) {
    return { next: null, stop: true, reason: '下一页链接无法解析' };
  }
  let targetOrigin;
  let baseOrigin;
  try {
    targetOrigin = new URL(absolute).origin;
    baseOrigin = new URL(task.url).origin;
  } catch (_) {
    return { next: null, stop: true, reason: '下一页 URL 无法解析' };
  }
  if (targetOrigin !== baseOrigin) {
    // 跨站点跟随分页链接 = 把别人的域名当成"下一页"抓进自己的备份
    return { next: null, stop: true, reason: `下一页指向其它站点（${targetOrigin}）` };
  }
  const basePerson = (new URL(task.url).pathname.match(/\/people\/([^/]+)/) || [])[1] || '';
  const nextPerson = (new URL(absolute).pathname.match(/\/people\/([^/]+)/) || [])[1] || '';
  if (basePerson && nextPerson && basePerson !== nextPerson) {
    // 同理，抓的是"我的"资料：分页链接里的用户名和我不符就是污染数据
    return { next: null, stop: true, reason: `下一页指向其它用户（${nextPerson}）` };
  }
  if (absolute === task.url) {
    return { next: null, stop: true, reason: '下一页指向本页（分页组件回指）' };
  }
  if (visited.has(absolute)) {
    return { next: null, stop: true, reason: '下一页已经访问过（防重复抓取）' };
  }
  return { next: absolute, stop: false, reason: '' };
}

/**
 * 把一页的结果记账到任务上。
 * 纯记账，不判定业务；失败与停止原因都在这里落账，供清单与进度使用。
 */
export function recordBackupPage(task, { url, items, added = 0, duplicates = 0, error = '' }) {
  task.url = url || task.url;
  task.pages = (Number(task.pages) || 0) + 1;
  const count = Array.isArray(items) ? items.length : 0;
  task.items = (Number(task.items) || 0) + count;
  // 本轮增量（上限判定只看这个，不看累计值；见 BACKUP_MAX_PAGES_PER_TASK 的注释）
  task.runPages = (Number(task.runPages) || 0) + 1;
  task.runItems = (Number(task.runItems) || 0) + count;
  task.added = (Number(task.added) || 0) + Number(added || 0);
  task.duplicates = (Number(task.duplicates) || 0) + Number(duplicates || 0);
  if (error) {
    task.failedPages = (Number(task.failedPages) || 0) + 1;
    task.error = String(error);
  }
  return task;
}

const SETTLED_STATUSES = new Set(['done', 'partial', 'failed', 'skipped']);

/**
 * 单个任务的终态判定（唯一的判定口，装配层不许自己再推一遍）。
 *
 * - failed  ：一页都没抓到东西且报错 → 这个任务等于没跑
 * - partial ：抓到过但有失败页 / 触到硬上限 → **没备完**，必须进清单
 * - done    ：正常到底
 * - skipped ：用户没勾这项
 * - pending ：还没跑或正在跑
 *
 * @param {object} task
 * @returns {'done'|'partial'|'failed'|'skipped'|'pending'}
 */
export function backupTaskOutcome(task) {
  if (!task) return 'pending';
  if (task.status === 'skipped') return 'skipped';
  const pages = Number(task.pages) || 0;
  const items = Number(task.items) || 0;
  if (pages === 0) return task.error ? 'failed' : 'pending';
  const failedPages = Number(task.failedPages) || 0;
  // 抓了 N 页却**一条都没有**、而且每页都报错 → 这个任务等于没跑，必须叫 failed。
  // 判成 partial 的后果很实在：清单上写着"部分完成"，用户以为包里有这一类的残料，
  // 实际一个条目都没有（第 6 轮 E2E.61 第一次跑就撞出来了）。
  if (items === 0 && failedPages >= pages) return failedPages ? 'failed' : 'partial';
  if (failedPages > 0) return 'partial';
  // 与 nextBackupPage 同口径：只看本轮增量撞没撞上上限（撞上了=没备完，要进清单）
  const runPages = task.runPages === undefined || task.runPages === null ? pages : Number(task.runPages) || 0;
  const runItems = task.runItems === undefined || task.runItems === null ? items : Number(task.runItems) || 0;
  if (runPages >= (Number(task.maxPages) || BACKUP_MAX_PAGES_PER_TASK) || runItems >= (Number(task.maxItems) || BACKUP_MAX_ITEMS_PER_TASK)) return 'partial';
  // 抓到了页面、每页都没报错、却一条条目都没有：**这是"这个状态本来就是空的"**，不是失败。
  // 第 10 轮 §一 把收藏状态做成三档以后这种组合很常见（很多人根本没有"在听"的专辑），
  // 判成 failed 会让用户去重跑一个本来就没东西的状态，也会让清单谎称"备份不完整"。
  // 只有解析层确认过"页面结构正常、确实没有条目"（emptyConfirmed）才走这一支；
  // 认不出列表容器时 parseBackupPageItems 会给 STRUCTURE_MISMATCH + 原因，落回 failed。
  if (items === 0 && failedPages === 0 && task.emptyConfirmed) return 'done';
  if (task.status === 'running' || task.status === 'pending') return items > 0 ? 'done' : 'failed';
  if (SETTLED_STATUSES.has(task.status)) return task.status;
  return items > 0 ? 'done' : 'failed';
}

/** 把终态写回任务（装配层每页结束后调用，保证 status 与计数不打架） */
export function settleBackupTask(task) {
  task.status = backupTaskOutcome(task);
  if (task.status !== 'running' && task.status !== 'pending' && !task.finishedAt) {
    task.finishedAt = new Date().toISOString();
  }
  return task;
}

/** 任务表是否全部走完（走完 ≠ 全部成功；成功与否要逐条看 status） */
export function isBackupPlanSettled(tasks) {
  return (tasks || []).every((t) => SETTLED_STATUSES.has(t.status));
}

/** 进度摘要（浮层文案与清单都用它，避免两处各写一套措辞） */
export function backupProgress(tasks, session = {}) {
  const list = tasks || [];
  const finished = list.filter((t) => ['done', 'partial', 'failed', 'skipped'].includes(t.status));
  const items = list.reduce((n, t) => n + (Number(t.items) || 0), 0);
  const pages = list.reduce((n, t) => n + (Number(t.pages) || 0), 0);
  const running = list.find((t) => t.status === 'running');
  const parts = [`任务 ${finished.length}/${list.length}`];
  if (running) parts.push(`正在抓：${running.label}`);
  parts.push(`条目 ${items}`);
  parts.push(`页 ${pages}`);
  if (session.skippedByFilter) parts.push(`按时间范围跳过 ${session.skippedByFilter}`);
  const bad = list.filter((t) => t.status === 'failed' || t.status === 'partial');
  if (bad.length) parts.push(`异常任务 ${bad.length}（详见 MANIFEST）`);
  return parts.join(' · ');
}

/**
 * 备份清单（MANIFEST.json）。
 *
 * "备份"与"随手导出一堆文件"的差别就在这份清单：它要能回答
 * 什么时候备的、备了哪些类别、每类多少条、有没有没抓完的、有没有内容不可读的条目。
 * 没有清单的备份在半年后就是一堆无法自证的废文件。
 *
 * @param {{tasks:object[], items:object[], filterLabel?:string, version?:string, startedAt?:string, durationMs?:number, storageLevel?:string, errors?:string[]}} input
 */
export function buildBackupManifest(input = {}) {
  const tasks = input.tasks || [];
  const items = input.items || [];
  const byMedia = {};
  for (const item of items) {
    const media = String((item && (item.media || item.mediaType)) || 'unknown');
    byMedia[media] = (byMedia[media] || 0) + 1;
  }
  const failedItems = items.filter((i) => i && i.fetchStatus === 'failed').length;
  // 抓取账目（任务书 §九-10）：光有一个 fetchFailed 数字不够 ——
  // 用户必须能一眼看出"元数据为空是因为这轮就没抓详情页"，而不是以为失败了 1,797 条。
  // 这本账只算书/影/音（见 fetch-status 的 summarizeDetailStatuses 注释）；
  // 日记与广播的行数在 totals.byMedia 里照常计，不混进"详情页补抓"的账
  const fetchAccounting = summarizeDetailStatuses(items);
  const fetchSubjects = items.filter((i) => i && i.media !== 'note' && i.media !== 'broadcast' && i.mediaType !== 'note' && i.mediaType !== 'broadcast');
  const fetchByMediaType = {};
  for (const media of ['book', 'movie', 'music']) {
    const list = fetchSubjects.filter((i) => (i.media || i.mediaType) === media);
    if (!list.length) continue;
    const acc = summarizeFetchStatuses(list);
    fetchByMediaType[media] = { ...acc.counts, total: acc.total, successRate: acc.successRate, note: fetchStatusNote(acc) };
  }
  const undatedItems = items.filter((i) => i && !i.publishedAt && (i.media === 'broadcast' || i.media === 'note')).length;
  // 失败里分出"重抓能补回来"与"原帖已经没了"。真机证据：totals.fetchFailed=90 全是广播的
  // 已删除/仅作者可见条目，而清单只有这一个数字 → 用户会为一堆根本抓不回来的帖子反复重跑。
  const failedItemsList = items.filter((i) => i && i.fetchStatus === 'failed');
  const permanentFailures = failedItemsList.filter((i) => classifyFetchFailure(i) === 'permanent').length;
  return {
    kind: 'douban-personal-export',
    manifestVersion: 1,
    scriptVersion: input.version || '',
    // 用的是哪套导出方案（第 7 轮）。回溯时用：半年后看见一份只有 4 列的备份，
    // 第一反应应该是"当时用了轻量方案"，而不是"脚本把我数据弄丢了"。
    profile: input.profile || null,
    createdAt: new Date().toISOString(),
    startedAt: input.startedAt || null,
    durationMs: Number(input.durationMs) || 0,
    source: input.source || '',
    timeRange: input.filterLabel || TIME_FILTER_MODES.ALL,
    storageLevel: input.storageLevel || 'full',
    totals: {
      items: items.length,
      byMedia,
      // 按打包目录统计：清单读起来要和 zip 里的目录对得上，
      // 用户核对"我的书到底备了没"时不该自己去猜 books/ 是什么
      byDir: input.countsByDir || {},
      fetchFailed: failedItems,
      // 同一批失败按"能不能靠重跑补回来"拆开：permanent 条数不是没备完，是原帖没了
      // 抓不到内容、但**重跑也带不回来**的条数（原帖已删/仅作者可见/空壳）
      unreadable: permanentFailures,
      fetchFailedKinds: {
        permanent: permanentFailures,
        retryable: failedItemsList.length - permanentFailures,
      },
      undated: undatedItems,
    },
    // 详情页补抓的账：五值互斥计数 + 成功率 + 一句人话说明
    fetchStatus: {
      counts: fetchAccounting.counts,
      scope: 'subject-detail',
      excludedRows: (input.items || []).length - fetchAccounting.total,
      total: fetchAccounting.total,
      attempted: fetchAccounting.attempted,
      successRate: fetchAccounting.successRate,
      summaryLine: formatFetchSummary(fetchAccounting),
      note: fetchStatusNote(fetchAccounting),
      byMedia: fetchByMediaType,
      topFailureReasons: fetchAccounting.topReasons.map(([reason, count]) => ({ reason, count })),
    },
    // 本轮是否根本没补详情页。写进清单是为了让"为什么这些列是空的"有权威答案，
    // 而不是半年后靠猜（任务书 §七-3）。
    // 日记 / 广播的内容账（它们不走 subject 详情页，所以 fetchStatus 那本账里没有它们；
    // 但 totals.fetchFailed 是把它们算进去的——真机上 90 条"失败"全是广播的原帖不可访问，
    // 全靠这一段才能看出"这不是抓取坏了"）
    contentFetch: (() => {
      const rows = (input.items || []).filter((i) => i && !isDetailEnrichable(i));
      if (!rows.length) return null;
      const acc = summarizeFetchStatuses(rows);
      return {
        scope: 'content-direct',
        counts: acc.counts,
        total: acc.total,
        failureKinds: acc.failureKinds,
        topFailureReasons: acc.topReasons.map(([reason, count]) => ({ reason, count })),
        note: fetchStatusNote(acc),
      };
    })(),
    enrichment: input.enrichment || null,
    dedupe: input.dedupe || null,
    // 收藏状态的两道筛选（第 10 轮 §一）：抓取时选了哪些状态、交付时又筛了哪些。
    // 没有这一段，半年后打开 zip 无法分辨"书籍 CSV 里没有在读"是**当时没勾**还是**抓漏了**。
    statusFilter: normalizeStatusFilterStamp(input.statusFilter),
    // 字段对账：方案是在别的媒体场景下建的时，这一类别真正有的专属列有没有被补回来。
    // 没有这一段，用户只能自己发现"广播表怎么没有广播ID"，然后怀疑脚本偷了他的数据。
    fieldAudit: input.fieldAudit || null,
    // 计数对账：parsed / stored / delivered 三段差额分开列，让"少掉的行去哪了"有权威答案
    countAudit: buildBackupCountAudit(tasks, input.countsByDir || {}),
    tasks: tasks.map((t) => ({
      key: t.key,
      label: t.label,
      kind: t.kind,
      // media/mode 也写进清单：核对"books/ 目录里到底是不是书"时，
      // 只靠 key 字符串（book-collect）需要读代码才能对上，media+mode 是自解释的
      media: t.media || '',
      mode: t.mode || '',
      // 收藏状态（第 10 轮 §一-5）：清单必须说得出"这一行是哪一个状态"，
      // 否则三档任务并排摆着，半年后没人能分辨 movie-do 与 movie-collect 的差别
      statusCode: t.statusCode || (t.kind === 'subject' ? t.mode : ''),
      statusLabel: t.statusLabel || (t.kind === 'subject' ? labelForCode(t.media, t.statusCode || t.mode) : ''),
      status: t.status,
      pages: Number(t.pages) || 0,
      items: Number(t.items) || 0,
      // 累计 vs 本轮：续跑第 N 次的清单要能说明"这轮只新翻了 12 页"，
      // 而不是让人以为 300 页是这一轮跑的
      runPages: Number(t.runPages) || 0,
      runItems: Number(t.runItems) || 0,
      maxPages: Number(t.maxPages) || BACKUP_MAX_PAGES_PER_TASK,
      maxItems: Number(t.maxItems) || BACKUP_MAX_ITEMS_PER_TASK,
      added: Number(t.added) || 0,
      duplicates: Number(t.duplicates) || 0,
      failedPages: Number(t.failedPages) || 0,
      stoppedBy: t.stoppedBy || '',
      emptyConfirmed: Boolean(t.emptyConfirmed),
      error: t.error || '',
      url: t.url || '',
      startedAt: t.startedAt || null,
      finishedAt: t.finishedAt || null,
    })),
    // incomplete 是这份清单最重要的一位：true 就意味着"这不是全量"，用户不该拿它当完整备份
    // 任务级 skipped（这轮故意没勾这一档）算 incomplete：清单要如实说"这不是全量"。
    // 而**条目级**的 fetchStatus=skipped（只备列表页、没补详情）不算 incomplete ——
    // 那是这轮的选择，不是没备完；把它算进去会让每次正常导出都挂警告，真正的失败反而被噪声盖住。
    // 两者的区别写在 fetchStatus.note 里。
    // 判据是"有没有任何一行不是 done"，而不是"有没有行看起来像失败"：
    // 撞上登录墙/用户中途停止时，后面的类别**根本没轮到跑**，status 停在 pending/running。
    // 旧写法只盯 failed/partial/skipped，于是"11 档里只备了 3 档"的清单会自称完整备份，
    // 用户拿到的 zip 少了一大截却没有任何地方说破（第 10 轮自查发现）。
    repackOnly: input.repackOnly === true,
    // 失败项里**只有还能靠重跑补回来的**才算"没备完"：原帖已删除 / 仅作者可见的条目
    // 无论重跑多少次都是同一个结果，把它们算进 incomplete 等于永久挂着一条"⚠ 不是完整备份"，
    // 用户反而看不见真正没跑完的那一档（真机 90 条广播失败全属此类）。
    incomplete: tasks.some((t) => t.status !== 'done') || (failedItemsList.length - permanentFailures) > 0 || fetchAccounting.counts.pending > 0 || fetchAccounting.counts.running > 0,
    warnings: input.errors || [],
    files: [],
  };
}

/**
 * 单包交付的文件布局。
 *
 * 目录名一律 ASCII：压缩包里的中文目录名在不同解压工具/系统上编码不一致（CP437/GBK/UTF-8 之争），
 * 用户遇到的是"文件名乱码"这种最容易被当成工具不可靠的问题。
 * 中文说明放 README.txt 里（那是文本内容，不受文件系统编码影响）。
 *
 * @param {{entries:Array<{name:string,data:string|Uint8Array}>}} args entries 由装配层从 createDownloads 结果转来
 * @returns {{files:Array<{name:string,data:*,kind:string}>, manifestName:string}}
 */
export function assembleBackupEntries({ entries = [], manifest, manifestText, readmeText }) {
  const files = [];
  const seen = new Set();
  const push = (name, data, kind) => {
    if (!name || data === undefined || data === null) return;
    if (seen.has(name)) {
      // createZip 会因重名抛错；在这里先撞一次就把冲突报出来，错误信息才有可读性
      throw new Error(`备份包内文件重名：${name}`);
    }
    seen.add(name);
    files.push({ name, data, kind });
  };
  for (const entry of entries) push(entry.name, entry.data, entry.kind || 'file');
  const manifestName = 'MANIFEST.json';
  // manifestText 优先：清单里要写自己这个文件有多大，只能先算好再序列化（见 stabilizeManifestFiles）
  push(manifestName, manifestText || JSON.stringify(manifest, null, 2), 'manifest');
  if (readmeText) push('README.txt', readmeText, 'readme');
  return { files, manifestName };
}

/** 清单里回填实际打进包的文件（大小用 UTF-8 字节数，和 zip 里的口径一致） */
export function attachManifestFiles(manifest, files, byteLengthOf) {
  manifest.files = (files || []).map((f) => ({
    name: f.name,
    bytes: Number(byteLengthOf ? byteLengthOf(f.data) : String(f.data ?? '').length) || 0,
    kind: f.kind || 'file',
  }));
  return manifest;
}

/**
 * 把 createDownloads 的产物（字符串或字节）整理成 zip 条目。
 * 只做名字与顺序的编排，不复制任何格式实现。
 *
 * @param {Record<string,object>} pureDownloads export-builder.createDownloads 的返回值
 * @param {{base?:string, formats?:string[]}} opts
 */
/** 包内文件名消毒：只取 basename，剥掉路径分隔符（否则导出器给的名字能穿出目录） */
function safeBackupName(fileName, fallback) {
  const raw = String(fileName || '').split(/[\\/]/).filter(Boolean).pop() || '';
  return raw || fallback;
}

export function backupEntriesFromDownloads(pureDownloads, opts = {}) {
  const base = (opts.base || 'douban-backup').replace(/\/+$/, '');
  const entries = [];
  // [纯导出产物的键, 包内子目录, 缺文件名时的兜底名, 记账类型]
  const order = [
    ['spreadsheet', 'tables', 'spreadsheet.csv', 'csv'],
    ['notion', 'tables', 'notion.csv', 'csv'],
    ['xlsx', 'tables', 'spreadsheet.xlsx', 'binary'],
    ['docx', 'documents', 'documents.docx', 'binary'],
    ['json', 'data', 'archive.json', 'json'],
  ];
  for (const [key, dir, fallback, kind] of order) {
    const artifact = pureDownloads && pureDownloads[key];
    if (!artifact || artifact.content === undefined) continue;
    entries.push({ name: `${base}/${dir}/${safeBackupName(artifact.fileName, fallback)}`, data: artifact.content, kind });
  }
  const obsidian = pureDownloads && pureDownloads.obsidian;
  if (obsidian) {
    const bundle = obsidian.bundle;
    if (bundle && bundle.content) {
      // 内层已经是 zip：不再拆包重打（拆开会把 zip 里已经算好的 CRC 白费一遍，
      // 而且嵌套 zip 的兼容性问题比看起来多）
      entries.push({ name: `${base}/markdown/${safeBackupName(bundle.fileName, 'obsidian.zip')}`, data: bundle.content, kind: 'archive' });
    } else if (Array.isArray(obsidian.files)) {
      for (const file of obsidian.files) {
        if (file && file.fileName && file.content !== undefined) {
          entries.push({ name: `${base}/markdown/${file.fileName}`, data: file.content, kind: 'markdown' });
        }
      }
    }
  }
  return entries;
}

/** 备份包里的 README：把"怎么看这份备份"写在一起，半年后不用回来翻文档 */
export function buildBackupReadme(manifest) {
  const lines = [];
  lines.push('豆瓣个人资料备份');
  lines.push('==================');
  lines.push('');
  lines.push(`生成时间：${manifest.createdAt}`);
  lines.push(`脚本版本：${manifest.scriptVersion || '(未知)'}`);
  lines.push(`时间范围：${manifest.timeRange}`);
  // 方案名从清单里读，不在这里重新判断——README 与 MANIFEST 说法不一致最坑人
  if (manifest.profile && manifest.profile.name) {
    const tail = manifest.profile.builtin ? '（内置默认，未做定制）' : manifest.profile.customised === false ? '（未做定制）' : '';
    lines.push(`导出方案：${manifest.profile.name}${tail}`);
  }
  lines.push('');
  // 目录说明以**实际打包出来的路径**为准（类别目录名来自文件清单）。
  // 写死一份结构说明迟早和代码不一致——不一致的 README 比没有 README 更糟。
  lines.push('目录结构');
  // 从实际文件清单反推目录树：写死的说明迟早和代码不一致，
  // 而不一致的 README 比没有 README 更误导人。
  const dirs = new Set();
  for (const f of manifest.files || []) {
    const parts = String(f.name || '').split('/');
    for (let i = 1; i < parts.length - 1; i += 1) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  const shown = [...dirs].sort();
  for (const dir of shown.slice(0, 30)) lines.push(`  ${dir}`);
  if (shown.length > 30) lines.push(`  ……另有 ${shown.length - 30} 个子目录`);
  lines.push('  tables/    表格 CSV（Excel 可直接打开）、Notion 专用 CSV、XLSX');
  lines.push('  documents/ Word 文档（长文阅读版）');
  lines.push('  markdown/  Obsidian 兼容的 Markdown（每篇一个文件，另附打包 zip）');
  lines.push('  data/      原始 JSON（完整结构，含图片/转发/关联条目等嵌套字段）');
  lines.push('  MANIFEST.json  本次备份的清单：备了什么、每类多少条、有没有没抓完的部分');
  lines.push('');
  lines.push('条目总数');
  for (const [media, count] of Object.entries(manifest.totals.byMedia || {})) {
    lines.push(`  ${media}: ${count}`);
  }
  lines.push('');
  lines.push('抓取情况');
  for (const t of manifest.tasks || []) {
    // skipped = 这次没勾；done + 0 条 = 这一档你本来就没标东西。
    // 两种都要跟"抓坏了"分开写清楚，否则用户会去重跑一个空状态。
    const tail =
      t.status === 'skipped'
        ? Number(t.items) > 0
          ? ' — 本次未勾选；上面的条目是上一次备份已抓到的（没有重新抓取）'
          : ' — 本次未勾选，没有抓取'
        : t.emptyConfirmed || (t.status === 'done' && !t.items)
          ? ' — 该收藏状态下没有条目（不是抓取失败）'
          : '';
    // 续跑过多轮时"累计"与"本轮"必须分开写：只报累计会让第二轮看起来又翻了几百页，
    // 用户没法判断这次到底新抓了多少
    const round = t.runItems && t.runItems !== t.items ? `（本轮 +${t.runItems} 条 / ${t.runPages} 页）` : '';
    lines.push(`  ${t.label}：${t.status}（${t.items} 条 / ${t.pages} 页）${round}${t.error ? ` — ${t.error}` : ''}${t.stoppedBy ? ` — 停止原因：${t.stoppedBy}` : ''}${tail}`);
  }
  const acct = manifest.fetchStatus;
  if (acct) {
    lines.push('详情页补抓');
    lines.push(`  ${acct.summaryLine}`);
    for (const [media, c] of Object.entries(acct.byMedia || {})) {
      lines.push(`  ${media}: 已补 ${c.completed} / 失败 ${c.failed} / 仅列表页 ${c.skipped} / 待补 ${c.pending + c.running}（共 ${c.total}）`);
    }
    if (acct.note) lines.push(`  说明：${acct.note}`);
    if ((acct.topFailureReasons || []).length) {
      lines.push('  失败原因：');
      for (const r of acct.topFailureReasons) lines.push(`    · ${r.count} × ${r.reason}`);
    }
    lines.push('');
  }
  if (manifest.contentFetch) {
    const cf = manifest.contentFetch;
    lines.push('内容抓取（日记 / 广播：正文来自列表页或各自的分享页，不走书影音详情页）');
    lines.push(`  共 ${cf.total} 行：有内容 ${cf.counts.completed} / 抓不到 ${cf.counts.failed} / 其它 ${cf.counts.pending + cf.counts.running + cf.counts.skipped + cf.counts.unknown}`);
    if (cf.failureKinds) {
      if (cf.failureKinds.permanent) {
        lines.push(`  其中 ${cf.failureKinds.permanent} 条是原帖已删除 / 仅作者本人可见 / 本来就是空壳：重跑也拿不回来，不必为此重抓`);
      }
      if (cf.failureKinds.retryable) {
        lines.push(`  可以再抓一次的有 ${cf.failureKinds.retryable} 条（网络/风控/解析问题），详见「抓取错误」列`);
      }
    }
    for (const r of cf.topFailureReasons || []) lines.push(`    · ${r.count} × ${r.reason}`);
    if (cf.note) lines.push(`  说明：${cf.note}`);
    lines.push('');
  }
  if (manifest.enrichment && manifest.enrichment.enabled === false) {
    lines.push(`注意：本轮按选择**没有请求详情页**（原因：${manifest.enrichment.reason || '未勾选补抓'}）。`);
    lines.push('     所以「作者 / 出版社 / ISBN / 国家 / 评分 / 封面 / 摘要」等元数据为空是预期行为，不是抓取失败。');
    lines.push('     要补齐：再点一次「一键全量备份」并勾选「补全书影音详情页」，已补过的条目不会重抓。');
    lines.push('');
  }
  if (manifest.dedupe) {
    const d = manifest.dedupe;
    lines.push('去重与冲突');
    lines.push(`  同 ID 合并 ${d.mergedCount} 次；同名不同 ID 保留 ${d.sameTitleGroups} 组；待人工裁定 ${d.conflicts} 项（详见 reports/dedupe-report.md）`);
    lines.push('');
  }
  // 计数对账（真机 2026-12-17：广播任务写着 1304 条、CSV 只有 1301 行，包内没人解释这 3 条）
  // "读不到的内容"要单独说，而且要说清重跑没用：真机上 90 条广播全是这一类，
  // 而旧措辞叫用户"重新运行只补这些条目"——那是让人白等一小时假承诺。
  if (manifest.totals && manifest.totals.unreadable) {
    lines.push(`有 ${manifest.totals.unreadable} 条抓不到内容：原帖已被删除 / 仅作者本人可见 / 帖子本来就是空壳`);
    lines.push('     （逐条见表格的「抓取错误」与「可见性」列）。这部分不是脚本没抓好，重跑也不会带回内容；');
    lines.push('     真要留档只能回豆瓣原页手工复制，或直接以本包 JSON 里的链接为准。');
    lines.push('');
  }
  const ca = manifest.countAudit;
  if (ca && (ca.storedVsParsed.length || ca.storedVsDelivered.length)) {
    lines.push('计数对账');
    for (const row of ca.rows) {
      if (row.parsed === row.stored && !row.storedMinusDelivered) continue;
      const bits = [`解析 ${row.parsed}`, `入库 ${row.stored}`];
      if (row.delivered !== null) bits.push(`本次交付 ${row.delivered}`);
      lines.push(`  ${row.dir}：${bits.join(' → ')}`);
      if (row.parsedMinusStored) {
        lines.push(`    解析与入库差 ${row.parsedMinusStored} 条：翻页重叠的同 ID 条目（豆瓣会把上一批末尾再给一次），已去重，不是丢数据`);
      }
      if (row.unaccounted) {
        lines.push(`    ⚠ 有 ${row.unaccounted} 条既没入库也没被记成重复，请看 ${row.dir}/data/*.json 核对`);
      }
      if (row.storedMinusDelivered) {
        lines.push(`    入库与交付差 ${row.storedMinusDelivered} 条：本次的同 ID 合并与收藏状态筛选（条目仍在存档里，换一种筛选可再导）`);
      }
    }
    lines.push('');
  }
  if (manifest.fieldAudit) {
    const text = describeFieldAudit(manifest.fieldAudit);
    if (text) {
      lines.push('字段列');
      lines.push(`  导出方案是在别的媒体页面建的，列是按本次内容逐类别重新对账的：${text}`);
      lines.push('  明细见 MANIFEST.json 的 fieldAudit；没被补回的列仍然完整存在 data/*.json 里。');
      lines.push('');
    }
  }
  const sf = manifest.statusFilter;
  if (manifest.repackOnly || (sf && (sf.fetch || sf.export))) {
    lines.push('收藏状态');
    if (manifest.repackOnly) lines.push('  本轮没有抓取：包内就是上一次备份存档里已有的条目（没重新发请求）。');
    const fmt = (map) =>
      map
        ? Object.entries(map)
            .filter(([, v]) => v && v.labels)
            .map(([media, v]) => `${media}(${v.labels.join('+') || '未选'})`)
            .join(' ')
        : '';
    lines.push(
      manifest.repackOnly
        ? `  存档里的收藏状态：${sf && sf.fetch ? fmt(sf.fetch) || '（无记录）' : '（无记录）'}`
        : `  抓取时选择：${sf && sf.fetch ? fmt(sf.fetch) || '（无记录）' : '（无记录）'}`
    );
    if (sf && sf.export && Object.keys(sf.export).length) {
      lines.push(`  交付时再筛：${fmt(sf.export)}（保留 ${sf.stats ? sf.stats.kept : '?'} 条 / 未交付 ${sf.stats ? sf.stats.dropped : '?'} 条）`);
      lines.push('  说明：交付筛选不会改动本地存档，也没重新抓取；被筛掉的条目仍在浏览器存档里，可换一种状态再导。');
    } else {
      lines.push('  交付时未再按状态筛：包内就是本次抓到的全部条目。');
    }
    if (sf && sf.stats && sf.stats.unknown && sf.stats.unknown.length) {
      lines.push(`  ⚠ ${sf.stats.unknown.length} 条的收藏状态无法识别（已保留，详见 MANIFEST.json 的 statusFilter.stats.unknown）`);
    }
    lines.push('');
  }
  lines.push('');
  if (manifest.incomplete) {
    lines.push('⚠ 这份备份**不是完整的**：上面有任务没跑完，或有条目内容不可读。');
    lines.push('  请在同一个页面再点一次「一键全量备份」，未完成的条目会从断点继续。');
  } else {
    lines.push('本次备份没有发现未完成的环节。');
  }
  lines.push('');
  lines.push('提示：JSON 是唯一保留全部嵌套结构（转播关系、关联条目、图片与内嵌链接）的格式；');
  lines.push('     表格与 Word 为了可读性会把这些字段压成一行文本。要长期归档请留 JSON。');
  return `${lines.join('\n')}\n`;
}

/**
 * 清单里的状态筛选戳：把 {book:['wish']} 这类内部枚举同时翻成人话，
 * 让 MANIFEST.json 既能被程序断言，也能被人直接读懂。
 */
export function normalizeStatusFilterStamp(stamp) {
  if (!stamp) return null;
  const translate = (map) => {
    if (!map || typeof map !== 'object') return null;
    const out = {};
    for (const [media, value] of Object.entries(map)) {
      const picked = resolveStatusSelection(media, value);
      out[media] = { codes: picked.codes, labels: picked.labels, unknown: picked.unknown };
    }
    return out;
  };
  const stats = stamp.stats
    ? {
        kept: Number(stamp.stats.kept) || 0,
        dropped: Number(stamp.stats.dropped) || 0,
        applied: Boolean(stamp.stats.applied),
        unknown: (stamp.stats.unknown || []).map((u) => ({ media: u.media, raw: u.raw, reason: u.reason || '', subjectId: u.subjectId || '' })),
        byMedia: stamp.stats.byMedia || {},
      }
    : null;
  return {
    version: 1,
    fetch: translate(stamp.fetch),
    export: translate(stamp.export),
    exportSkipped: stamp.skipped || '',
    stats,
    note:
      stamp.export && Object.keys(stamp.export).length
        ? '交付副本按 export 筛过；本地断点存档与 fetch 记录不受影响（导出不是删除）。'
        : '交付未按收藏状态再筛：包内就是本次抓到的全部条目。',
  };
}

/**
 * 「这次到底会导出什么」的一句话级摘要（第 15 轮 · 用户体验）。
 *
 * 用户反馈：点了「一键全量备份」之后，尤其是存过方案并开了「按方案直接导出」时，
 * 整个流程**跳过了范围对话框**，用户完全不知道自己备了什么、没备什么。
 * 这份摘要同时供三处使用（一处真源，避免三处漂移）：
 *   1. 面板上「先看一眼会导出什么」的预览框；
 *   2. 范围对话框里随勾选实时刷新的那段；
 *   3. 自动直导时在运行状态里打出的那一行。
 *
 * @param {object} input
 *   include        任务键 → 是否抓取（`{'book-collect':true, notes:false, ...}`）
 *   statuses       媒体 → 选中的状态码数组（用于列每档名字）
 *   enrichDetails  是否补抓书影音详情页
 *   formats        导出格式键数组（空 = 全部）
 *   columns        媒体 → {shown:number, hidden:number}（字段对话框的按类别结果）
 *   timeLabel      日记/广播的时间范围文案
 * @returns {{lines:string[], warnings:string[], fetched:string[]}}
 */
export function describeBackupPlan(input = {}) {
  const include = input.include || {};
  const statuses = input.statuses || {};
  const columns = input.columns || {};
  const lines = [];
  const warnings = [];
  const fetched = [];

  for (const media of ['book', 'movie', 'music']) {
    const codes = Array.isArray(statuses[media]) ? statuses[media] : [];
    const picked = codes.map((c) => labelForCode(media, c));
    const label = TASK_MEDIA_LABEL[media];
    if (picked.length) {
      fetched.push(`${label}(${picked.join('/')})`);
      let tail = '';
      const col = columns[media];
      if (col && typeof col.shown === 'number') {
        tail = ` · 列 ${col.shown}${col.hidden ? `（另收起 ${col.hidden} 列本类别不会出值的）` : ''}`;
      }
      lines.push(`\u00b7 ${label}\uff1a${picked.join('\u3001')}${tail}`);
    } else {
      // 一个状态都没勾 = 这一类根本不发请求。必须写明"不抓"，
      // 不能省略这一行——省略等于让用户以为备了。
      warnings.push(`${label}\uff1a\u672c\u6b21\u4e0d\u6293`);
      lines.push(`\u00b7 ${label}\uff1a\u4e0d\u6293`);
    }
  }
  for (const [key, label] of [['notes', '\u65e5\u8bb0'], ['broadcasts', '\u5e7f\u64ad']]) {
    // 没出现过 = 沿用默认（抓）；显式 false 才是"不抓"。写错这一行的代价是摘要骗人。
    const on = include[key] === undefined ? true : Boolean(include[key]);
    if (on) fetched.push(label);
    else warnings.push(`${label}\uff1a\u672c\u6b21\u4e0d\u6293`);
  }
  const extras = [
    include.notes !== false ? '\u65e5\u8bb0' : null,
    include.broadcasts !== false ? '\u5e7f\u64ad' : null,
  ].filter(Boolean);
  lines.push(`\u00b7 \u5176\u5b83\uff1a${extras.length ? extras.join('\u3001') : '\u65e0'}`);

  const formats = Array.isArray(input.formats) && input.formats.length ? input.formats : null;
  lines.push(`\u00b7 \u5bfc\u51fa\u683c\u5f0f\uff1a${formats ? formats.join(' / ') : '\u5168\u90e8\uff08CSV / Notion CSV / Excel / Word / Obsidian / JSON\uff09'}`);
  if (input.timeLabel) lines.push(`\u00b7 \u65e5\u8bb0/\u5e7f\u64ad\u65f6\u95f4\u8303\u56f4\uff1a${input.timeLabel}`);

  if (input.enrichDetails === false) {
    lines.push('\u00b7 \u8be6\u60c5\u9875\u8865\u6293\uff1a\u5173');
    warnings.push(`\u672a\u8865\u6293\u8be6\u60c5\u9875 \u2192 ${shortDetailOnlyLabels(6)} \u7b49 ${DETAIL_ONLY_FIELD_IDS.length} \u5217\u4f1a\u6574\u5217\u4e3a\u7a7a`);
  } else {
    lines.push(`\u00b7 \u8be6\u60c5\u9875\u8865\u6293\uff1a\u5f00\uff08${shortDetailOnlyLabels(5)} \u7b49\u624d\u4f1a\u6709\u503c\uff09`);
  }
  return { lines, warnings, fetched };
}

/** 只有详情页才拿得到的列（列表页看不到）——用 FIELD_SCHEMA 的 label，别自己另写一份 */
const DETAIL_ONLY_FIELD_IDS = ['author', 'publisherOrStudio', 'identifier', 'doubanRating', 'summary', 'cover', 'price', 'genre', 'countryOrRegion', 'binding', 'pages', 'series', 'edition', 'medium', 'discCount', 'originalTitle', 'director', 'writers', 'casts', 'imdb', 'language'];

export function detailOnlyFieldLabels() {
  const byId = new Map(FIELD_SCHEMA.map((f) => [f.id, f.label]));
  return DETAIL_ONLY_FIELD_IDS.map((id) => byId.get(id)).filter(Boolean);
}

/** 中文短名（去掉 FIELD_SCHEMA label 里的英文半边），给摘要用 */
export function detailOnlyShortLabels() {
  return detailOnlyFieldLabels().map((label) => String(label).split(' / ')[0]);
}

function shortDetailOnlyLabels(n) {
  return detailOnlyShortLabels().slice(0, n).join(' / ');
}

/** 默认勾选：书影音 3×3 + 日记 + 广播（全部） */
export function defaultBackupInclude() {
  // 不另写一遍"每档都勾"的循环：默认值 = 三档全选的推导结果，
  // 这样加第四种状态 / 改任务键时只有一处会错（第 10 轮自查）。
  return backupIncludeFromStatuses({ book: 'all', movie: 'all', music: 'all' }).include;
}

/**
 * 收藏状态选择 → 任务勾选表（第 10 轮 §一-3）。
 *
 * 这是"抓取前就按状态过滤"的唯一入口：选中的状态才生成任务，
 * 没选中的状态**根本不发请求**（而不是全抓回来再筛）。
 *
 * @param {Record<string, string[]|Record<string,boolean>|'all'>} statusesByMedia
 *   例：`{book:['wish','collect'], movie:'all'}`；某媒体未出现在表里 = 该媒体不抓（由调用方决定）
 * @param {{note?:boolean, broadcast?:boolean, medias?:string[]}} options
 *   medias 决定哪些媒体参与（没参与的媒体即使有状态选择也不生成任务）
 * @returns {{include:Record<string,boolean>, unknown:Array<object>, empty:Array<string>}}
 *   unknown：认不出的状态词（必须回报给用户，绝不静默丢）
 *   empty：勾了这个媒体但一个状态都没选（调用方要拦下"开始备份"）
 */
export function backupIncludeFromStatuses(statusesByMedia = {}, options = {}) {
  const include = {};
  const unknown = [];
  const empty = [];
  const medias = Array.isArray(options.medias) && options.medias.length ? options.medias.map((m) => String(m).toLowerCase()) : null;
  for (const def of TASK_DEFS) {
    if (def.kind !== 'subject') {
      const on = def.kind === 'note' ? options.note !== false : options.broadcast !== false;
      include[def.key] = Boolean(on);
      continue;
    }
    if (medias && !medias.includes(def.media)) {
      include[def.key] = false;
      continue;
    }
    const picked = resolveStatusSelection(def.media, statusesByMedia[def.media]);
    // 同一媒体三个状态任务都会撞上同一个陌生词，回报一次就够（清单里重复三遍是噪音）
    for (const code of picked.unknown) {
      if (!unknown.some((u) => u.media === def.media && u.raw === code)) unknown.push({ media: def.media, raw: code });
    }
    include[def.key] = picked.codes.includes(def.statusCode);
    if (!picked.codes.length && !empty.includes(def.media)) empty.push(def.media);
  }
  return { include, unknown, empty };
}

/** 两个 URL 是否同一站点同一路径（解析不了就判"不同"，宁可重抓也不跨账号抓） */
function sameRoute(a, b) {
  if (!a) return true;
  try {
    const ua = new URL(String(a));
    const ub = new URL(String(b));
    return ua.origin === ub.origin && ua.pathname === ub.pathname;
  } catch (_) {
    return false;
  }
}

/**
 * 断点存档里的任务表 → 当前定义的任务表（老版本少几项、字段缺失都要接得住）。
 *
 * 这段逻辑原本内联在油猴脚本里，结果是**存档往返丢字段**这种问题没有任何测试能发现。
 * 第 10 轮自查把它搬出来：白名单必须显式列出每个要随存档往返的字段，
 * 尤其 `emptyConfirmed`——丢了它，下一轮续跑会把"这一档本来就是空的"重判成抓取失败。
 *
 * @param {object[]} storedTasks state.backup.tasks（可能是旧版本的 8 项表）
 * @param {{people:string}} options 当前主页用户名，用于重建 URL
 * @returns {object[]} 与 TASK_DEFS 同序、同长度；新增的档保持 pending（第一次跑当然要去抓）
 */
export function restoreBackupTasks(storedTasks, options = {}) {
  const fresh = buildBackupTasks({ people: options.people || '' });
  const previous = new Map(
    (Array.isArray(storedTasks) ? storedTasks : [])
      .filter((t) => t && t.key)
      .map((t) => [String(t.key), t])
  );
  return fresh.map((task) => {
    const old = previous.get(task.key);
    if (!old) return task;
    return {
      ...task,
      status: old.status || task.status,
      pages: Number(old.pages) || 0,
      items: Number(old.items) || 0,
      // 本轮计数一律清零：续跑要拿到一整轮的新预算（累计值照旧保留，清单要用）
      runPages: 0,
      runItems: 0,
      maxPages: task.maxPages,
      maxItems: task.maxItems,
      added: Number(old.added) || 0,
      duplicates: Number(old.duplicates) || 0,
      failedPages: Number(old.failedPages) || 0,
      error: String(old.error || ''),
      stoppedBy: String(old.stoppedBy || ''),
      startedAt: old.startedAt || null,
      finishedAt: old.finishedAt || null,
      // 续跑时 running 任务会直接拿 task.url 再发一次（见装配层），
      // 所以只继承"同一站点同一路径"的 URL；跨账号或模板变旧的必须用当前定义重建，
      // 否则一次改版就让备份悄悄抓到了别人的清单。
      url: sameRoute(old.url, task.url) ? String(old.url) : task.url,
      emptyConfirmed: old.emptyConfirmed === true,
    };
  });
}

/** 任务表按媒体分组（UI 用：每类媒体显示它自己的三个状态） */
export function backupTasksByMedia() {
  const out = [];
  for (const media of ['book', 'movie', 'music']) {
    out.push({ media, label: TASK_MEDIA_LABEL[media], tasks: TASK_DEFS.filter((d) => d.media === media).map((d) => ({ ...d })) });
  }
  out.push({ media: 'note', label: TASK_MEDIA_LABEL.note, tasks: TASK_DEFS.filter((d) => d.kind === 'note').map((d) => ({ ...d })) });
  out.push({ media: 'broadcast', label: TASK_MEDIA_LABEL.broadcast, tasks: TASK_DEFS.filter((d) => d.kind === 'broadcast').map((d) => ({ ...d })) });
  return out;
}

/** 供 UI 列清单用的静态定义（只读） */
export function backupTaskDefinitions() {
  return TASK_DEFS.map((def) => ({ ...def }));
}

/** 类别的中文名（方案摘要与预览框共用，别再各写一份） */
export const SUBJECT_LABEL_CN = Object.freeze({ book: '书籍', movie: '电影', music: '音乐' });

/**
 * 备份任务键 → 人话短标签。
 *
 * 用在「导出方案」那一行：以前只写「2 个类别」，用户看见数字也不知道方案到底勾了哪两类，
 * 于是"方案带类别"这件事变成隐性设置。这里只出标签，怎么拼句子是 describeProfile 的事。
 *
 * @returns {Record<string, {media:string,label:string,subject:boolean}>}
 */
export function scopeLabelMap() {
  const map = {};
  for (const def of TASK_DEFS) {
    const subject = def.kind === 'subject';
    map[def.key] = {
      media: subject ? SUBJECT_LABEL_CN[def.media] || def.media : '',
      label: subject ? def.statusLabel : def.label,
      subject,
    };
  }
  return map;
}

/**
 * 让 MANIFEST.json 里"自己的字节数"和实际大小一致。
 *
 * 清单要列出包内每个文件的大小，包括它自己。可它自己的大小取决于清单内容
 * ——写进去的数字每多一位，文件就长一点，于是先写 4 位数再测出 5 位数……
 * 这是个不动点问题：不断把"上一轮实测长度"填进去重算，通常 2~3 轮就稳定。
 * 稳定不了就把 stable:false 交回调用方，绝不悄悄给出一个说谎的数字。
 *
 * @returns {{text:string, bytes:number, stable:boolean, passes:number}}
 */
export function stabilizeManifestFiles(manifest, files, byteLengthOf, options = {}) {
  const maxPasses = Number(options.maxPasses) || 6;
  const ownName = options.ownName || 'MANIFEST.json';
  const others = (files || [])
    .filter((f) => f && f.name && f.name !== ownName)
    .map((f) => ({ name: f.name, bytes: Number(f.bytes) || 0, kind: f.kind || 'file' }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  let claimed = 0;
  for (let pass = 1; pass <= maxPasses; pass += 1) {
    manifest.files = [...others, { name: ownName, bytes: claimed, kind: 'manifest', self: true }];
    const text = JSON.stringify(manifest, null, 2);
    const actual = Number(byteLengthOf(text)) || 0;
    if (actual === claimed) return { text, bytes: actual, stable: true, passes: pass };
    claimed = actual;
  }
  manifest.files = [...others, { name: ownName, bytes: claimed, kind: 'manifest', self: true }];
  return { text: JSON.stringify(manifest, null, 2), bytes: claimed, stable: false, passes: maxPasses };
}

/** 备份包内的类别目录名（ASCII：zip 里的非 ASCII 路径在部分解压工具/Windows 上会乱码） */
export const BACKUP_GROUP_DIRS = Object.freeze([
  ['book', 'books'],
  ['movie', 'movies'],
  ['music', 'music'],
  ['note', 'notes'],
  ['broadcast', 'broadcasts'],
]);

/**
 * 计数对账（真机证据 2026-12-17：任务记 1304 条、包内只有 1301 行，差额没写在任何地方）。
 *
 * 一条广播从页面到 CSV 要过三道手，每一道都可能让数字变小，而它们**不是同一件事**：
 *   parsed    解析到的条目数（recordBackupPage 记的 items：每页解析出多少条）
 *   stored    真正进本地存档的条数（added：跨页重复的 data-sid 被丢掉）
 *   delivered 本次交付 CSV 的行数（交付阶段的同 ID 合并 + 收藏状态筛选还会再减）
 * 只看其中一个就会误判：parsed > stored 是**翻页重叠**（正常去重），
 * stored > delivered 是**这次没要**（筛选/合并），两者都不等于"脚本弄丢了我的数据"。
 * 所以这里把三段差额分开列出来，让 MANIFEST 能自证"少掉的行去哪了"。
 *
 * @param {object[]} tasks 已记账的任务表
 * @param {Record<string,number>} countsByDir 交付时每个类别目录的行数
 * @returns {{rows:object[], storedVsParsed:number[], storedVsDelivered:number[]}}
 */
export function buildBackupCountAudit(tasks = [], countsByDir = {}) {
  const dirByMedia = new Map(BACKUP_GROUP_DIRS);
  const acc = {};
  for (const task of tasks || []) {
    const media = String(task.media || (task.kind === 'note' ? 'note' : task.kind === 'broadcast' ? 'broadcast' : ''));
    if (!media) continue;
    const dir = dirByMedia.get(media) || media;
    const row = acc[dir] || (acc[dir] = { dir, media, labels: [], parsed: 0, stored: 0, duplicates: 0, failedPages: 0, pages: 0 });
    row.labels.push(task.label || task.key);
    row.parsed += Number(task.items) || 0;
    row.stored += Number(task.added) || 0;
    row.duplicates += Number(task.duplicates) || 0;
    row.failedPages += Number(task.failedPages) || 0;
    row.pages += Number(task.pages) || 0;
  }
  const rows = [];
  const storedVsParsed = [];
  const storedVsDelivered = [];
  for (const row of Object.values(acc)) {
    const hasDelivered = Object.prototype.hasOwnProperty.call(countsByDir || {}, row.dir);
    row.delivered = hasDelivered ? Number(countsByDir[row.dir]) || 0 : null;
    row.parsedMinusStored = row.parsed - row.stored;
    row.storedMinusDelivered = row.delivered === null ? null : row.stored - row.delivered;
    // parsed 与 stored 的差额应当**恰好**等于去重数；对不上就是有一批条目既没入库也没被记成重复
    row.unaccounted = row.parsed - row.stored - row.duplicates;
    if (row.parsed !== row.stored) storedVsParsed.push(row);
    if (row.storedMinusDelivered) storedVsDelivered.push(row);
    rows.push(row);
  }
  rows.sort((a, b) => a.dir.localeCompare(b.dir));
  return { rows, storedVsParsed, storedVsDelivered };
}

/** 字段对账结果 → 一句人话（清单、README、浮层共用，避免三处各写一套措辞） */
export function describeFieldAudit(fieldAudit) {
  const parts = [];
  for (const [group, audit] of Object.entries(fieldAudit || {})) {
    const filled = (audit.autoFilled || []).reduce((n, g) => n + (g.ids || []).length, 0);
    const kept = (audit.keptEssentials || []).reduce((n, g) => n + (g.ids || []).length, 0);
    const omitted = (audit.omitted || []).reduce((n, g) => n + (g.ids || []).length, 0);
    const bits = [];
    if (filled) bits.push(`补回 ${filled} 列`);
    if (kept) bits.push(`保留正文/时间 ${kept} 列`);
    if (omitted) bits.push(`按方案省略 ${omitted} 列`);
    if (bits.length) parts.push(`${group}：${bits.join('、')}`);
  }
  return parts.join('；');
}


// ============================================================
// 本地断点存档的可见性（第 6 轮补的闭环缺口）
//
// 脚本对用户承诺"中途关掉浏览器也能从断点继续"，但此前**没有任何地方能看到这些断点**：
// 它们躺在 localStorage 里，用户想知道"上次备份存了多少、占多大、要不要清掉"只能开控制台。
// 承诺了机制却不给出口，等于把用户的浏览器存储变成看不见的负债——
// 尤其是一键备份这种一次能塞进几十 MB 的场景。
// 本层是纯计算：给它 (key → 原始字符串) 的条目，它给出可展示的表格行。
// ============================================================

const ARCHIVE_PREFIX = 'douban_media_export_state:';

/** 存档键 → {sourceId, media, mode}；不是存档键就返回 null */
export function parseArchiveKey(key) {
  const raw = String(key || '');
  if (!raw.startsWith(ARCHIVE_PREFIX)) return null;
  const parts = raw.slice(ARCHIVE_PREFIX.length).split(':');
  if (parts.length < 3) return null;
  const mode = parts.pop();
  const media = parts.pop();
  const sourceId = parts.join(':'); // sourceId 自身可能含冒号（历史格式），不能按段切丢
  if (!sourceId || !media || !mode) return null;
  return { sourceId, media, mode };
}

const MEDIA_LABEL = {
  book: '书籍',
  movie: '电影',
  music: '音乐',
  note: '日记',
  broadcast: '广播',
  mixed: '混合（豆列）',
  backup: '一键备份',
  unknown: '未知',
};
const MODE_LABEL = {
  collect: '已完成',
  do: '进行中',
  wish: '意向',
  note: '日记',
  broadcast: '广播',
  doulist: '豆列',
  full: '全量',
};

/**
 * 给用户看的类别名（认不出的原样显示，绝不显示成"未知"骗人）。
 *
 * 书影音的存档键带收藏状态（mode=wish/do/collect），这里直接翻译成豆瓣的中文状态词
 * （想读/在读/读过…），比"已标记/想标"更贴近用户在豆瓣页面上看到的字。
 */
export function archiveTypeLabel(media, mode) {
  const m = MEDIA_LABEL[media] || media;
  const label = labelForCode(media, mode) || MODE_LABEL[mode];
  // 日记 / 广播的"状态"就是它自己（存档键里 mode 与 media 同义），
  // 拼成「日记 · 日记」是把内部结构端给用户看。
  if (!label || label === m) return String(m);
  return `${m} · ${label}`;
}

/**
 * 把 localStorage 里的条目汇总成可展示的存档表。
 *
 * @param {Array<{key:string, raw:string|null}>} entries 只传存档键即可；raw 为原始字符串
 * @returns {{rows:object[], totals:{count:number, items:number, bytes:number}, skipped:number, corrupt:string[]}}
 *   解析失败的键**列出来但不计入 rows**（不能因为一条坏数据就报"没有存档"，
 *   也不能把它当成 0 条——用户会以为没东西可清）
 */
export function describeArchives(entries, opts = {}) {
  const nowMs = opts.now instanceof Date ? opts.now.getTime() : Date.now();
  const rows = [];
  const corrupt = [];
  let skipped = 0;
  for (const entry of entries || []) {
    const parsed = parseArchiveKey(entry && entry.key);
    if (!parsed) {
      skipped += 1;
      continue;
    }
    let state = null;
    if (entry.raw) {
      try {
        state = JSON.parse(entry.raw);
      } catch (_) {
        state = null;
      }
    }
    if (!state || !Array.isArray(state.items)) {
      corrupt.push(entry.key);
      continue;
    }
    const items = state.items.length;
    const pending = state.items.filter((i) => i && i.fetchStatus && i.fetchStatus !== 'completed').length;
    const bytes = Number(entry.bytes != null ? entry.bytes : (entry.raw ? entry.raw.length : 0)) || 0;
    const updatedAt = String(state.updatedAt || state.createdAt || '');
    const ageMs = Date.parse(updatedAt) ? nowMs - Date.parse(updatedAt) : null;
    rows.push({
      ...parsed,
      label: archiveTypeLabel(parsed.media, parsed.mode),
      items,
      pending,
      pages: Array.isArray(state.visitedStarts) ? state.visitedStarts.length : 0,
      backupTasks: state.backup && Array.isArray(state.backup.tasks) ? state.backup.tasks.filter((t) => t && t.status !== 'done' && t.status !== 'skipped').length : 0,
      persistLevel: state.persistLevel || 'full',
      updatedAt: updatedAt || '(无时间戳)',
      ageMs,
      stale: ageMs != null && ageMs > 7 * 24 * 3600 * 1000,
      bytes,
    });
  }
  rows.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  return {
    rows,
    skipped,
    corrupt,
    totals: {
      count: rows.length,
      items: rows.reduce((n, r) => n + r.items, 0),
      bytes: rows.reduce((n, r) => n + r.bytes, 0),
    },
  };
}

/** 存档表的一行摘要（面板与对话框共用，避免两处各写一套措辞） */
export function archiveRowSummary(row) {
  const mb = (row.bytes / 1024 / 1024).toFixed(row.bytes > 1024 * 1024 ? 2 : 0);
  const bits = [`${row.label}`, `${row.items} 条`];
  if (row.pending) bits.push(`${row.pending} 条待补抓`);
  if (row.backupTasks) bits.push(`${row.backupTasks} 个备份任务未完成`);
  if (row.persistLevel && row.persistLevel !== 'full') bits.push(`存档档位 ${row.persistLevel}`);
  if (row.stale) bits.push('超过 7 天');
  bits.push(`${mb} KB`);
  return bits.join(' · ');
}
