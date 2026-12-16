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
  fetchStatusNote,
  formatFetchSummary,
} from './fetch-status.mjs';

/** 备份任务键：同时用作断点存档里的分片键，改名等于让老存档作废 */
export const BACKUP_TASKS = Object.freeze({
  BOOK_COLLECT: 'book-collect',
  BOOK_WISH: 'book-wish',
  MOVIE_COLLECT: 'movie-collect',
  MOVIE_WISH: 'movie-wish',
  MUSIC_COLLECT: 'music-collect',
  MUSIC_WISH: 'music-wish',
  NOTES: 'notes',
  BROADCASTS: 'broadcasts',
});

/** 任务表（顺序即执行顺序：先小列表后大列表，用户能早点看到东西在动） */
const TASK_DEFS = Object.freeze([
  { key: BACKUP_TASKS.BOOK_COLLECT, media: 'book', mode: 'collect', host: 'book.douban.com', path: 'collect', label: '书籍 · 读过', kind: 'subject' },
  { key: BACKUP_TASKS.BOOK_WISH, media: 'book', mode: 'wish', host: 'book.douban.com', path: 'wish', label: '书籍 · 想读', kind: 'subject' },
  { key: BACKUP_TASKS.MOVIE_COLLECT, media: 'movie', mode: 'collect', host: 'movie.douban.com', path: 'collect', label: '电影 · 看过', kind: 'subject' },
  { key: BACKUP_TASKS.MOVIE_WISH, media: 'movie', mode: 'wish', host: 'movie.douban.com', path: 'wish', label: '电影 · 想看', kind: 'subject' },
  { key: BACKUP_TASKS.MUSIC_COLLECT, media: 'music', mode: 'collect', host: 'music.douban.com', path: 'collect', label: '音乐 · 听过', kind: 'subject' },
  { key: BACKUP_TASKS.MUSIC_WISH, media: 'music', mode: 'wish', host: 'music.douban.com', path: 'wish', label: '音乐 · 想听', kind: 'subject' },
  { key: BACKUP_TASKS.NOTES, media: 'note', mode: 'note', host: 'www.douban.com', path: 'notes', label: '日记', kind: 'note' },
  { key: BACKUP_TASKS.BROADCASTS, media: 'broadcast', mode: 'broadcast', host: 'www.douban.com', path: 'statuses', label: '广播', kind: 'broadcast' },
]);

/** 翻页硬上限：豆瓣的"下一页"链接在末页偶尔会指回自己，没有这道闸就是死循环 */
export const BACKUP_MAX_PAGES_PER_TASK = 120;
/** 单任务条数软上限（120 页 × 每页 ~30 条 = 3600），超限也要停并写进清单 */
export const BACKUP_MAX_ITEMS_PER_TASK = 3600;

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
    added: 0,
    duplicates: 0,
    failedPages: 0,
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
  const pageCount = Number(task.pages) || 0;
  const collected = Number(totalItems) || 0;
  if (pageCount >= BACKUP_MAX_PAGES_PER_TASK) {
    return { next: null, stop: true, reason: `达到单任务页数上限 ${BACKUP_MAX_PAGES_PER_TASK}` };
  }
  if (collected >= BACKUP_MAX_ITEMS_PER_TASK) {
    return { next: null, stop: true, reason: `达到单任务条数上限 ${BACKUP_MAX_ITEMS_PER_TASK}` };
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
  if (pages >= BACKUP_MAX_PAGES_PER_TASK || items >= BACKUP_MAX_ITEMS_PER_TASK) return 'partial';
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
    enrichment: input.enrichment || null,
    dedupe: input.dedupe || null,
    tasks: tasks.map((t) => ({
      key: t.key,
      label: t.label,
      kind: t.kind,
      // media/mode 也写进清单：核对"books/ 目录里到底是不是书"时，
      // 只靠 key 字符串（book-collect）需要读代码才能对上，media+mode 是自解释的
      media: t.media || '',
      mode: t.mode || '',
      status: t.status,
      pages: Number(t.pages) || 0,
      items: Number(t.items) || 0,
      added: Number(t.added) || 0,
      duplicates: Number(t.duplicates) || 0,
      failedPages: Number(t.failedPages) || 0,
      stoppedBy: t.stoppedBy || '',
      error: t.error || '',
      url: t.url || '',
      startedAt: t.startedAt || null,
      finishedAt: t.finishedAt || null,
    })),
    // incomplete 是这份清单最重要的一位：true 就意味着"这不是全量"，用户不该拿它当完整备份
    // 注意这里"任务 skipped = 用户这轮故意没备这一类"仍算 incomplete：
    // 清单要如实说"这不是全量"。而**条目级**的 fetchStatus=skipped（只备列表页）
    // 不算 incomplete —— 那是这轮的选择，不是没备完；把它算进去会让每次正常导出都挂警告，
    // 真正的失败反而被噪声盖住。两者的区别写在 fetchStatus.note 里。
    incomplete: tasks.some((t) => t.status === 'failed' || t.status === 'partial' || t.status === 'skipped') || failedItems > 0 || fetchAccounting.counts.pending > 0 || fetchAccounting.counts.running > 0,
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
    lines.push(`  ${t.label}：${t.status}（${t.items} 条 / ${t.pages} 页）${t.error ? ` — ${t.error}` : ''}${t.stoppedBy ? ` — 停止原因：${t.stoppedBy}` : ''}`);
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

/** 默认勾选：书影音六项 + 日记 + 广播（全部） */
export function defaultBackupInclude() {
  const out = {};
  for (const def of TASK_DEFS) out[def.key] = true;
  return out;
}

/** 供 UI 列清单用的静态定义（只读） */
export function backupTaskDefinitions() {
  return TASK_DEFS.map((def) => ({ ...def }));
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
  collect: '已标记',
  wish: '想标',
  note: '日记',
  broadcast: '广播',
  doulist: '豆列',
  full: '全量',
};

/** 给用户看的类别名（认不出的原样显示，绝不显示成"未知"骗人） */
export function archiveTypeLabel(media, mode) {
  const m = MEDIA_LABEL[media] || media;
  const d = MODE_LABEL[mode];
  return d ? `${m} · ${d}` : String(m);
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
