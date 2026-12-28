// 豆瓣书影音导出工具 - 增量备份与早停策略纯模块（Issue #29）
// 零浏览器 DOM 依赖，可直接导入 Node.js 单元测试。
//
// 设计目标（参考 zx2592/douban_backup & zcyoung2000/douban-backup）：
//   1. 支持导入上一次导出的 JSON 备份作为增量基线；
//   2. 按条目稳定键（dedupeKey）对比状态/评分/简评/标记日期/标签/可见性等可变字段；
//   3. 列表页倒序抓取时，若连续 N 页（默认 1 整页）全部未变化，触发早停以减少请求与风控；
//   4. 合并时保留基线里已完成的详情页元数据（避免重复抓详情页），字段变化记录到 history。

import { dedupeKey } from './dedupe.mjs';
import { resolveItemMediaType } from './export-pure.mjs';

export const INCREMENTAL_MUTABLE_FIELDS = Object.freeze([
  'status',
  'myRating',
  'comment',
  'markedAt',
  'tags',
  'visibility',
  'publishedAt',
  'bodyMarkdown',
]);

// 基线中已抓全的详情页元数据字段（新列表页条目通常为空，不得用空值覆盖）
const PRESERVABLE_DETAIL_FIELDS = Object.freeze([
  'summary',
  'doubanRating',
  'creators',
  'author',
  'director',
  'writers',
  'casts',
  'countryOrRegion',
  'language',
  'dateText',
  'year',
  'publisherOrStudio',
  'publisher',
  'identifier',
  'isbn',
  'imdb',
  'price',
  'priceValue',
  'genre',
  'originalTitle',
  'binding',
  'pages',
  'series',
  'edition',
  'medium',
  'discCount',
  'cover',
  'rawInfo',
  'images',
  'videos',
  'embeddedLinks',
  'fetchStatus',
  'fetchError',
  'encodingStatus',
]);

function normalizeFieldValue(field, value) {
  if (field === 'tags') {
    if (!Array.isArray(value)) return '';
    return [...new Set(value.map((t) => String(t ?? '').trim()).filter(Boolean))].sort().join('|');
  }
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (field === 'markedAt' && text) {
    // 兼容旧版 JSON 备份里的斜杠日期（如 2026/1/5 → 2026-01-05），避免误判为变更而破坏早停
    return text.replace(/(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?/g, (_m, y, mo, d) => {
      const mm = String(mo).padStart(2, '0');
      return d ? `${y}-${mm}-${String(d).padStart(2, '0')}` : `${y}-${mm}`;
    });
  }
  return text;
}

/**
 * 解析条目用于增量比对的稳定键。
 * 优先级：dedupeKey（media + subjectId/规范链接）→ 广播 broadcastId。
 * @param {object} item
 * @returns {string}
 */
export function incrementalItemKey(item) {
  if (!item || typeof item !== 'object') return '';
  const key = dedupeKey(item);
  if (key) return key;
  const media = resolveItemMediaType(item);
  const broadcastId = String(item.broadcastId || '').trim();
  if (media === 'broadcast' && broadcastId) return `broadcast#bid:${broadcastId}`;
  return '';
}

/**
 * 将上一次导出的 JSON 文本解析为条目数组。
 * 兼容：
 *   - 顶层数组 `[...]`
 *   - `{ items: [...] }`
 *   - `{ data: [...] }`
 *   - `{ itemsByMedia: { book: [...], movie: [...], ... } }`
 * @param {string|object|Array} raw
 * @returns {{ok: boolean, items: object[], count: number, error: string}}
 */
export function parseBaselineJson(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return { ok: false, items: [], count: 0, error: '基线 JSON 内容为空' };
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      return { ok: false, items: [], count: 0, error: `JSON 解析失败：${err.message}` };
    }
  }

  let items = null;
  if (Array.isArray(parsed)) {
    items = parsed;
  } else if (parsed && typeof parsed === 'object') {
    if (Array.isArray(parsed.items)) {
      items = parsed.items;
    } else if (Array.isArray(parsed.data)) {
      items = parsed.data;
    } else if (parsed.itemsByMedia && typeof parsed.itemsByMedia === 'object') {
      items = [];
      for (const list of Object.values(parsed.itemsByMedia)) {
        if (Array.isArray(list)) items.push(...list);
      }
    }
  }

  if (!Array.isArray(items)) {
    return { ok: false, items: [], count: 0, error: '未在 JSON 中找到条目数组（支持顶层数组或 items 字段）' };
  }

  const valid = items.filter((item) => item && typeof item === 'object');
  return { ok: true, items: valid, count: valid.length, error: '' };
}

/**
 * 从历史条目数组构建内存索引（Map<key, item>）。
 * 同键存在多条时，优先保留 fetchStatus === 'completed' 的记录。
 * @param {object[]} items
 * @returns {Map<string, object>}
 */
export function buildBaselineIndex(items) {
  const index = new Map();
  if (!Array.isArray(items)) return index;
  for (const item of items) {
    const key = incrementalItemKey(item);
    if (!key) continue;
    const prev = index.get(key);
    if (!prev || (prev.fetchStatus !== 'completed' && item.fetchStatus === 'completed')) {
      index.set(key, item);
    }
  }
  return index;
}

/**
 * 提取条目的可变字段签名，用于判断用户记录是否发生变化。
 * @param {object} item
 * @returns {Record<string, string>}
 */
export function extractSyncSignature(item) {
  const sig = {};
  for (const field of INCREMENTAL_MUTABLE_FIELDS) {
    sig[field] = normalizeFieldValue(field, item ? item[field] : '');
  }
  return sig;
}

/**
 * 对比单条新抓列表条目与基线记录。
 * 注意：只有在新抓取条目确实携带某字段非空值（或列表页必然存在的 status/myRating/markedAt）
 * 且与基线不一致时才判为变更，避免因列表页不含正文/详情导致误判为变更。
 * @param {object} item
 * @param {Map<string, object>|null} baselineIndex
 * @returns {{status: 'new'|'unchanged'|'changed', changedFields: string[], baselineItem: object|null}}
 */
export function compareWithBaseline(item, baselineIndex) {
  if (!baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
    return { status: 'new', changedFields: [], baselineItem: null };
  }
  const key = incrementalItemKey(item);
  if (!key || !baselineIndex.has(key)) {
    return { status: 'new', changedFields: [], baselineItem: null };
  }

  const baselineItem = baselineIndex.get(key);
  const oldSig = extractSyncSignature(baselineItem);
  const newSig = extractSyncSignature(item);
  const changedFields = [];

  for (const field of INCREMENTAL_MUTABLE_FIELDS) {
    // 列表页不包含日记正文，避免用空 bodyMarkdown 误判旧日记已变更
    if (field === 'bodyMarkdown' && !newSig[field] && oldSig[field]) continue;
    // 列表页可能暂缺 publishedAt / visibility
    if ((field === 'publishedAt' || field === 'visibility') && !newSig[field] && oldSig[field]) continue;
    // 若基线没有 tags 且新抓取也没有 tags，则均为空串不触发变更
    if (oldSig[field] !== newSig[field]) {
      changedFields.push(field);
    }
  }

  if (changedFields.length === 0) {
    return { status: 'unchanged', changedFields: [], baselineItem };
  }
  return { status: 'changed', changedFields, baselineItem };
}

/**
 * 决定增量同步时是否提前停止翻页。
 * 豆瓣书影音/日记/广播列表默认按标记/发布时间倒序排列：
 * 当整页所有条目在基线中都已存在且未发生变化时，累计连续未变更页数；
 * 达到 requiredUnchangedPages（默认 1 页）即停止后续翻页。
 * @param {{
 *   pageItems: object[],
 *   baselineIndex: Map<string, object>|null,
 *   consecutiveUnchangedPages?: number,
 *   requiredUnchangedPages?: number,
 *   enabled?: boolean,
 * }} input
 */
export function decideIncrementalStop(input = {}) {
  const {
    pageItems = [],
    baselineIndex = null,
    consecutiveUnchangedPages = 0,
    requiredUnchangedPages = 1,
    enabled = true,
  } = input;

  const stats = { total: 0, fresh: 0, changed: 0, unchanged: 0 };
  if (!enabled || !baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
    return { stop: false, consecutiveUnchangedPages: 0, reason: 'disabled-or-empty', stats };
  }
  if (!Array.isArray(pageItems) || pageItems.length === 0) {
    return { stop: false, consecutiveUnchangedPages, reason: 'empty-page', stats };
  }

  for (const item of pageItems) {
    stats.total += 1;
    const cmp = compareWithBaseline(item, baselineIndex);
    if (cmp.status === 'new') stats.fresh += 1;
    else if (cmp.status === 'changed') stats.changed += 1;
    else stats.unchanged += 1;
  }

  const allUnchanged = stats.total > 0 && stats.fresh === 0 && stats.changed === 0 && stats.unchanged === stats.total;
  const nextStreak = allUnchanged ? consecutiveUnchangedPages + 1 : 0;
  const threshold = Math.max(1, Number(requiredUnchangedPages) || 1);

  if (nextStreak >= threshold) {
    return {
      stop: true,
      consecutiveUnchangedPages: nextStreak,
      reason: `all-unchanged-${nextStreak}-page`,
      stats,
    };
  }

  return {
    stop: false,
    consecutiveUnchangedPages: nextStreak,
    reason: allUnchanged ? 'streak-building' : 'has-new-or-changed',
    stats,
  };
}

/**
 * 合并单条基线记录与新抓记录：
 *   - 保留基线中已抓全的详情页元数据（不触发重复抓详情页）；
 *   - 若可变字段发生变更，将旧值快照追加到 `history` 数组并应用新值。
 * @param {object} baselineItem
 * @param {object} incomingItem
 * @param {{now?: string}} [options]
 * @returns {{item: object, status: 'unchanged'|'changed', changedFields: string[]}}
 */
export function mergeIncrementalItem(baselineItem, incomingItem, options = {}) {
  const now = options.now || new Date().toISOString();
  const tempIndex = new Map();
  const key = incrementalItemKey(baselineItem);
  if (key) tempIndex.set(key, baselineItem);
  const cmp = compareWithBaseline(incomingItem, tempIndex);

  // 基础对象：以新对象为底，保留基线中已完成的详情元数据
  const merged = Object.assign({}, baselineItem, incomingItem);

  for (const field of PRESERVABLE_DETAIL_FIELDS) {
    const oldVal = baselineItem[field];
    const newVal = incomingItem[field];
    const oldHas = oldVal !== undefined && oldVal !== null && oldVal !== '' &&
      !(Array.isArray(oldVal) && oldVal.length === 0) &&
      !(typeof oldVal === 'object' && !Array.isArray(oldVal) && Object.keys(oldVal).length === 0);
    const newHas = newVal !== undefined && newVal !== null && newVal !== '' &&
      !(Array.isArray(newVal) && newVal.length === 0) &&
      !(typeof newVal === 'object' && !Array.isArray(newVal) && Object.keys(newVal).length === 0);

    if (field === 'fetchStatus') {
      if (baselineItem.fetchStatus === 'completed' && incomingItem.fetchStatus !== 'completed') {
        merged.fetchStatus = 'completed';
      }
      continue;
    }

    if (oldHas && !newHas) {
      merged[field] = oldVal;
    }
  }

  // 保护正文/发布时间等列表页缺失字段
  if (!merged.bodyMarkdown && baselineItem.bodyMarkdown) {
    merged.bodyMarkdown = baselineItem.bodyMarkdown;
  }
  if (!merged.publishedAt && baselineItem.publishedAt) {
    merged.publishedAt = baselineItem.publishedAt;
  }
  if (!merged.visibility && baselineItem.visibility) {
    merged.visibility = baselineItem.visibility;
  }

  // 变更历史记录（与上一条快照完全一致时不重复追加，保证重翻页/重试幂等）
  const existingHistory = Array.isArray(baselineItem.history) ? baselineItem.history.slice() : [];
  if (cmp.status === 'changed' && cmp.changedFields.length > 0) {
    const previous = {};
    for (const field of cmp.changedFields) {
      previous[field] = baselineItem[field] ?? '';
    }
    const last = existingHistory[existingHistory.length - 1];
    const nextSig = JSON.stringify({ changedFields: cmp.changedFields, previous });
    const lastSig = last ? JSON.stringify({ changedFields: last.changedFields, previous: last.previous }) : '';
    if (nextSig !== lastSig) {
      existingHistory.push({
        at: now,
        changedFields: cmp.changedFields.slice(),
        previous,
      });
    }
    merged.history = existingHistory;
    merged.updatedAt = now;
  } else if (existingHistory.length > 0) {
    merged.history = existingHistory;
  }

  return {
    item: merged,
    status: cmp.status === 'changed' ? 'changed' : 'unchanged',
    changedFields: cmp.changedFields,
  };
}

/**
 * 将本次增量抓取的条目与基线全集融合，产出完整的归档数组（新增 + 变更 + 未变沿用）。
 * @param {object[]} currentItems
 * @param {Map<string, object>|null} baselineIndex
 * @param {{now?: string}} [options]
 * @returns {{items: object[], stats: {added: number, updated: number, unchanged: number, carriedOver: number, total: number}}}
 */
export function mergeBaselineItems(currentItems, baselineIndex, options = {}) {
  const stats = { added: 0, updated: 0, unchanged: 0, carriedOver: 0, total: 0 };
  const safeCurrent = Array.isArray(currentItems) ? currentItems : [];
  if (!baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
    stats.added = safeCurrent.length;
    stats.total = safeCurrent.length;
    return { items: safeCurrent.slice(), stats };
  }

  const out = [];
  const seenKeys = new Set();

  for (const item of safeCurrent) {
    const key = incrementalItemKey(item);
    if (key && baselineIndex.has(key)) {
      seenKeys.add(key);
      const merged = mergeIncrementalItem(baselineIndex.get(key), item, options);
      out.push(merged.item);
      if (merged.status === 'changed') stats.updated += 1;
      else stats.unchanged += 1;
    } else {
      if (key) seenKeys.add(key);
      out.push(item);
      stats.added += 1;
    }
  }

  // 把本次因早停而未再翻到的基线旧条目原样保留下来
  for (const [key, baselineItem] of baselineIndex.entries()) {
    if (seenKeys.has(key)) continue;
    out.push(baselineItem);
    stats.carriedOver += 1;
  }

  stats.total = out.length;
  return { items: out, stats };
}
