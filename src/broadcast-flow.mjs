// ============================================================
// 广播导出流程层（纯函数，无 DOM、无 location）
//
// 为什么单独一层：广播的抓取是**按页导航**驱动的（和书影音/日记一样，
// 每页一次 location.href，存档落在 localStorage），而"这一页之后要不要继续翻、
// 存档怎么合、导出前套哪一遍筛选"这些判断是纯计算。放进 IIFE 里就只能靠
// E2E 间接覆盖，边界条件（翻页去重 / 陈旧数据回写 / 早停证据）很难逐个验证。
//
// 三条硬约束都落在这一层：
//   1) 去重发生在合并**之前**，且按稳定 id（data-sid）而不是数组下标；
//   2) 已 completed 的记录不会被后到的 pending/失败记录覆盖
//      —— 复用 src/export-pure.mjs 的 shouldReplaceStateItem 判定，不自建第二套；
//   3) 时间筛选在数据层执行（导出集合本身就是筛选后的），不是"表格里留空"。
// ============================================================

import { broadcastStateKey } from './broadcast-parser.mjs';
import { mergeItemsIntoState, itemStateKey } from './export-pure.mjs';
import { filterItemsByTime, decideStopPaging } from './time-filter.mjs';

/** URL 上承载时间筛选的查询参数名（跨页导航时必须带着它，否则第二页换了范围） */
export const TIME_FILTER_PARAMS = {
  MODE: 't_mode',
  YEAR: 't_year',
  FROM: 't_from',
  TO: 't_to',
  UNDATED: 't_undated',
};

/**
 * 把筛选 spec 编码成查询参数。
 * 只写**非默认值**：全量导出时 URL 不该拖着一串空参数，
 * 用户手动复制的链接也就自然回到"全部时间"。
 *
 * @param {{mode?:string, year?:number|string, from?:string, to?:string, includeUndated?:boolean}} spec
 * @returns {Record<string,string>}
 */
export function encodeTimeFilterParams(spec) {
  const out = {};
  const mode = String((spec && spec.mode) || 'all').trim().toLowerCase();
  if (!mode || mode === 'all') return out;
  out[TIME_FILTER_PARAMS.MODE] = mode;
  if (mode === 'year') {
    const year = Number(spec.year);
    if (Number.isInteger(year) && year >= 1900 && year <= 2999) {
      out[TIME_FILTER_PARAMS.YEAR] = String(year);
    }
  }
  if (mode === 'custom') {
    if (spec && spec.from) out[TIME_FILTER_PARAMS.FROM] = String(spec.from);
    if (spec && spec.to) out[TIME_FILTER_PARAMS.TO] = String(spec.to);
  }
  if (spec && spec.includeUndated) out[TIME_FILTER_PARAMS.UNDATED] = '1';
  return out;
}

/**
 * 从查询参数还原筛选 spec。
 *
 * 缺 mode 时返回 null（表示"没有指定"），由调用方决定回退到哪份存档值——
 * 这里不猜，是为了让"URL 参数丢了"和"用户选了全部时间"这两种情况可区分。
 *
 * @param {{get:(k:string)=>string|null}} params URLSearchParams 兼容对象
 * @returns {{mode:string, year?:number, from?:string, to?:string, includeUndated?:boolean}|null}
 */
export function readTimeFilterParams(params) {
  if (!params || typeof params.get !== 'function') return null;
  const mode = String(params.get(TIME_FILTER_PARAMS.MODE) || '').trim().toLowerCase();
  if (!mode) return null;
  const spec = { mode, includeUndated: params.get(TIME_FILTER_PARAMS.UNDATED) === '1' };
  const yearRaw = params.get(TIME_FILTER_PARAMS.YEAR);
  if (yearRaw) {
    const year = Number(yearRaw);
    if (Number.isInteger(year) && year >= 1900 && year <= 2999) spec.year = year;
  }
  const from = params.get(TIME_FILTER_PARAMS.FROM);
  const to = params.get(TIME_FILTER_PARAMS.TO);
  if (from) spec.from = from;
  if (to) spec.to = to;
  return spec;
}

/** 写入 URL（就地修改），返回同一个 URL 对象便于链式调用 */
export function applyTimeFilterParams(url, spec) {
  const encoded = encodeTimeFilterParams(spec);
  const keys = Object.values(TIME_FILTER_PARAMS);
  keys.forEach((key) => url.searchParams.delete(key));
  Object.keys(encoded).forEach((key) => url.searchParams.set(key, encoded[key]));
  return url;
}

/**
 * 页内去重：同一页里同一个 data-sid 出现两次（豆瓣的"置顶/推荐"会把同一条渲染两遍）。
 *
 * 返回去重后的条目与重复计数。**没有 id 的条目一律保留**：
 * 宁可在导出里多一条无法定位的记录，也不要在计数对不上时静默丢内容。
 *
 * @param {Array<object>} items
 * @returns {{items: Array<object>, duplicates: number, missingId: number}}
 */
export function dedupeBroadcastPage(items) {
  const seen = new Set();
  const out = [];
  let duplicates = 0;
  let missingId = 0;
  (items || []).forEach((item) => {
    if (!item) return;
    if (!item.broadcastId && !item.subjectId) {
      // 没有稳定 id：保留并在计数里说明，交给上层决定是否可疑
      missingId += 1;
      out.push(item);
      return;
    }
    // 注意：broadcastStateKey 收的是**条目对象**（内部再取 broadcastId/subjectId/link 兜底）。
    // 这里曾误传 id 字符串 —— 对象判定失败后所有条目都返回同一个空键，
    // 于是"9 条广播去重成 1 条"，E2E.43 直接把它抓了出来。
    const key = broadcastStateKey(item);
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    out.push(item);
  });
  return { items: out, duplicates, missingId };
}

/**
 * 记录"这一页给早停判断提供了什么证据"。
 *
 * 只存判断所需的布尔与小计数，不存正文——存档要写进 localStorage，
 * 每页再抄一份全文会在几百条广播时把 5MB 配额吃光（P1-14 的降级链就是这么被触发的）。
 *
 * @param {{items:Array<object>, filter:{accepts:Function}, start:number|undefined, pageType?:string}} args
 */
export function summarizeBroadcastPage({ items, filter, start, pageType }) {
  const list = Array.isArray(items) ? items : [];
  const counts = { inRange: 0, before: 0, after: 0, undated: 0, failed: 0 };
  list.forEach((item) => {
    if (!item) return;
    if (item.fetchStatus === 'failed') counts.failed += 1;
    // 没有可用时间时 decide 给 'undated'；无时间 = 无法证明它在范围内
    const reason = filter && typeof filter.decide === 'function' ? filter.decide(item).reason : 'all';
    if (reason === 'undated') counts.undated += 1;
    else if (reason === 'before') counts.before += 1;
    else if (reason === 'after') counts.after += 1;
    else counts.inRange += 1; // 'in-range' 与 'all'（未开筛选）
  });
  const dated = list.length - counts.undated;
  return {
    start: typeof start === 'number' ? start : null,
    items: list.length,
    inRange: counts.inRange,
    before: counts.before,
    after: counts.after,
    undated: counts.undated,
    failed: counts.failed,
    // 早停证据用 summaryPage 的字段名喂给 decideStopPaging（那里要求 allOlder / hasUndated / hasFailed）
    allOlder: Boolean(filter && filter.active === true) && list.length > 0 && dated === list.length && counts.before === list.length && counts.failed === 0,
    older: counts.before,
    hasUndated: counts.undated > 0,
    hasFailed: counts.failed > 0,
    // 紧凑时间索引：decideStopPaging 只读 publishedAt / fetchStatus 两个字段，
    // 所以这里只存这两个（每页 ~20 条 × 2 字段）。整条正文另存在 state.items 里，
    // 若把全文再抄一份进 pages，几百条广播就会顶满 localStorage 配额（P1-14 降级链的触发点）。
    rows: list.map((item) => (item ? { publishedAt: item.publishedAt || null, fetchStatus: item.fetchStatus || '' } : null)).filter(Boolean),
    pageType: pageType || 'broadcast-list',
    at: new Date().toISOString(),
  };
}

/**
 * 把一页广播并入断点存档。
 *
 * 顺序很关键（任务书第 6、10 条）：
 *   1. 先页内去重；
 *   2. 再与存档里已有的同 id 记录比"新鲜度"——用 mergeItemsIntoState
 *      （内部 isFresherItem：completed > failed > pending），
 *      所以"更旧的抓取结果盖掉更新的成功结果"不可能发生；
 *   3. 页摘要单独存到 state.broadcast.pages，供早停判断使用。
 *
 * 本函数**不写 localStorage**（存档持久化由宿主 saveState 负责，保持单一写入点）。
 *
 * @param {{items:Array<object>, broadcast?:{pages?:Array<object>}}} state 存档对象
 * @param {{items:Array<object>}} page
 * @returns {{added:number, replaced:number, skipped:number, duplicates:number, summary:object|null}}
 */
export function mergeBroadcastPage(state, page) {
  if (!state || !Array.isArray(state.items)) {
    throw new Error('mergeBroadcastPage 需要一个带 items 数组的存档对象');
  }
  const raw = page && Array.isArray(page.items) ? page.items : [];
  const deduped = dedupeBroadcastPage(raw);
  const merged = mergeItemsIntoState(state, deduped.items);
  if (!state.broadcast || typeof state.broadcast !== 'object') state.broadcast = {};
  if (!Array.isArray(state.broadcast.pages)) state.broadcast.pages = [];
  if (page && page.summary) {
    // 同一 start 只保留最后一次记录：重复访问（重试）不应让证据翻倍
    const idx = state.broadcast.pages.findIndex((p) => p && p.start === page.summary.start);
    if (idx >= 0) state.broadcast.pages[idx] = page.summary;
    else state.broadcast.pages.push(page.summary);
  }
  return {
    added: merged.added,
    replaced: merged.replaced,
    skipped: merged.skipped,
    duplicates: deduped.duplicates,
    missingId: deduped.missingId,
    summary: page && page.summary ? page.summary : null,
  };
}

/**
 * 导出用的最终集合：**在这里**套时间筛选（数据层，不是 UI 隐藏）。
 *
 * 存档保留全部抓到的条目（换范围时无需重抓），
 * 但交给导出构造器的数组已经筛过 —— 于是 CSV/Notion/XLSX/JSON/MD/DOCX
 * 六种产物**天然一致**，不存在"某个格式漏了筛"。
 *
 * @param {{items:Array<object>}} state
 * @param {{ok:boolean, active:boolean}} filter
 * @returns {{items:Array<object>, dropped:Array<object>, stats:object}}
 */
export function selectBroadcastExportItems(state, filter) {
  const all = state && Array.isArray(state.items) ? state.items : [];
  const result = filterItemsByTime(all, filter);
  return {
    items: result.kept,
    dropped: result.dropped,
    undated: result.undated,
    counts: result.counts,
    storedTotal: all.length,
  };
}

/**
 * 进度文案（覆盖任务书要求的 progress 反馈）。
 * 只说事实：累计多少条、其中多少在范围内、多少条抓失败、翻了几页。
 */
export function broadcastProgressLine(state, filter) {
  const stored = state && Array.isArray(state.items) ? state.items.length : 0;
  const pages = (state && state.broadcast && Array.isArray(state.broadcast.pages)) ? state.broadcast.pages.length : 0;
  const failed = state && Array.isArray(state.items) ? state.items.filter((i) => i && i.fetchStatus === 'failed').length : 0;
  let inRange = stored;
  if (filter && filter.active === true) {
    inRange = filterItemsByTime(state.items, filter).kept.length;
  }
  const parts = [`已收集 ${stored} 条广播`];
  if (filter && filter.active === true) parts.push(`其中 ${inRange} 条在「${filter.label}」范围内`);
  parts.push(`已翻 ${pages} 页`);
  if (failed) parts.push(`${failed} 条内容不可读（已保留并标注）`);
  return parts.join('，');
}

/**
 * 是否停止翻页（把存档里的各页时间索引喂给 decideStopPaging）。
 *
 * decideStopPaging 需要"条目形状"的数据，而 pages 里存的就是它的紧凑投影，
 * 这里只做解包，不做第二套判定逻辑 —— 判定仍然只有 src/time-filter.mjs 一处。
 *
 * @param {{broadcast?:{pages?:Array<object>}}} state
 * @param {object} filter createDateFilter 的结果
 */
export function decideBroadcastStop(state, filter, options = {}) {
  const pages = (state && state.broadcast && Array.isArray(state.broadcast.pages)) ? state.broadcast.pages : [];
  return decideStopPaging({
    filter,
    pages: pages.map((p) => (p && Array.isArray(p.rows) ? p.rows : [])),
    consecutivePages: options.consecutivePages,
  });
}

/** 状态键（供宿主构造 itemStateKey 之外的广播专用索引时使用） */
export function broadcastItemKey(item) {
  if (!item) return '';
  // 同样必须传**对象**：broadcastStateKey 从 item 上取 broadcastId/subjectId/link 兜底
  return item.broadcastId || item.subjectId ? broadcastStateKey(item) : itemStateKey(item);
}
