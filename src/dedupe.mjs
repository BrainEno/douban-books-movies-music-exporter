// 豆瓣书影音导出工具 - 去重与状态冲突合并（任务书 §四）
//
// 真机数据里存在 书籍 15 组 / 电影 3 组 / 音乐 2 组同名记录，其中有的同时挂着「想读」和「读过」。
// 用户要求：
//   · 以 Subject ID 为唯一键；同 ID 的多来源（书影音主页 / 清单 / 标记列表）**绝不重复入库**，
//     要合并成一条；
//   · 不同 ID 即使同名也**必须保留两条**（同一作品的不同版本/不同译名），不许按标题猜；
//   · 状态冲突时终态优先（读过 > 在读 > 想读）；
//   · 用户数据（标记日期、我的评分、我的简评）在任何合并里都不能丢；
//   · 无法判定的重复要输出**可审计的处理报告**，而不是静默处理。

import { resolveItemMediaType } from './export-pure.mjs';
import { normalizeFetchStatus, fetchStatusRank } from './fetch-status.mjs';
import { statusesOf, statusLabelsOf, pushStatusHistory, normalizeCollectionStatus } from './collection-status.mjs';

/**
 * 每类媒体的状态词与"完成度"。跨库共用一套状态词是 §四-3 明确禁止的。
 *
 * 第 10 轮 §一：以前电影/音乐只有两档（想看/看过），于是"在看/在听"要么进不来，
 * 要么被当成脏数据。现在这张表由 src/collection-status.mjs 的三档模型生成，
 * 顺序 = 豆瓣状态路径 wish → do → collect（意向 → 进行中 → 完成），终态排最后=最大。
 */
function buildStatusRank() {
  const out = {};
  for (const media of ['book', 'movie', 'music']) {
    const table = {};
    statusesOf(media).forEach((s, i) => {
      table[s.label] = i + 1;
      // 只收标准状态词。历史写法（reading/finished/…）由 statusRank() 先换算再查表 ——
      // 别名塞进这张表会让"允许值"清单长出十几个词，报告没法看（test_dedupe B.3 守着）。
    });
    out[media] = Object.freeze(table);
  }
  return Object.freeze(out);
}

export const STATUS_RANK = buildStatusRank();

/** 状态词按媒体校验：电影出现"读过"属于脏数据，要在报告里可见 */
export function isStatusValidForMedia(media, status) {
  const table = STATUS_RANK[String(media || '').toLowerCase()];
  const value = String(status || '').trim();
  if (!value) return true; // 空状态允许（列表页没标）
  if (!table) return true; // 日记/广播没有媒体状态，不适用此校验
  return statusRank(media, value) > 0;
}

export function statusRank(media, status) {
  const m = String(media || '').toLowerCase();
  const table = STATUS_RANK[m];
  const value = String(status || '').trim();
  if (!table) return -1;
  if (Object.prototype.hasOwnProperty.call(table, value)) return table[value];
  // 历史写法（英文/别名）换算成标准档后再比，认不出的仍然是 -1（不猜）
  const norm = normalizeCollectionStatus(m, value);
  if (!norm.known) return -1;
  return Object.prototype.hasOwnProperty.call(table, norm.label) ? table[norm.label] : -1;
}

/** 豆瓣条目链接 → subject id（书影音三种详情页形态都认） */
export function subjectIdFromLink(link) {
  const raw = String(link || '').trim();
  if (!raw) return '';
  // 只认三种条目路径。曾经还有一条"取 URL 末尾任意 5 位以上数字"的兜底，
  // 它会把 /topic/12345/、/photo/12345/ 这类**不是条目**的 ID 也当成 subjectId，
  // 于是两条无关记录被并成一条 —— 违反 §四-2 的红线。宁可退回链接键，也不猜。
  const m = raw.match(/\/(?:subject|movie|music|book)\/(\d{5,})(?=[/?#]|$)/);
  return m ? m[1] : '';
}

/** 规范化链接：去 query/hash/尾斜杠，用于没有 subjectId 时的兜底键 */
export function normalizeSubjectLink(link) {
  const raw = String(link || '').trim();
  if (!raw) return '';
  return raw.split('#')[0].split('?')[0].replace(/\/+$/, '');
}

/**
 * 稳定去重键。优先级：media + subjectId → media + 规范链接 → 空（不参与合并）。
 * **绝不含标题**：同名不同 ID 是两条真实条目（§四-2 的红线）。
 */
export function dedupeKey(item) {
  if (!item) return '';
  const media = String(resolveItemMediaType(item) || '').toLowerCase();
  const id = String(item.subjectId || subjectIdFromLink(item.link) || '').trim();
  if (id) return `${media}#id:${id}`;
  const link = normalizeSubjectLink(item.link);
  if (link) return `${media}#url:${link}`;
  return '';
}

/** 标题归一（只用于**发现**可疑重复并写进报告，不用于合并） */
export function normalizeTitle(title) {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/[《》【】\[\]()（）"'’‘“”，,。．·、!！?？:：;;\s\-—_~]/g, '');
}

/**
 * 字段分成三类，规则完全不同（第 10 轮 §二-6）。以前只有"用户数据 / 元数据"两类，
 * 且元数据一律"非空就保留旧值"——结果详情页抓回来的修正永远盖不掉列表页的残缺旧值。
 *
 *   USER_DATA   用户自己写的东西：任何情况下都不被自动覆盖，冲突只进「待人工裁定」。
 *   IDENTITY    条目的身份/版本特征：同 ID 两侧都非空且不同时也**不自动改**，
 *               因为这通常意味着解析串了条目（宁可留旧值 + 报告，也不要把 ISBN 换掉）。
 *   DESCRIPTIVE 详情页能修正的可变描述：允许"更可信的一方"覆盖旧值（并留审计记录）。
 */
export const USER_DATA_FIELDS = Object.freeze(['myRating', 'comment', 'markedAt', 'tags', 'labels', 'privateNote', 'status', 'statusHistory']);
export const IDENTITY_FIELDS = Object.freeze([
  'subjectId', 'title', 'originalTitle', 'link', 'isbn', 'identifier', 'publisherOrStudio',
  'binding', 'edition', 'year', 'dateText', 'medium', 'discCount', 'media',
]);
export const DESCRIPTIVE_FIELDS = Object.freeze([
  'creators', 'author', 'director', 'writers', 'casts', 'artist', 'album', 'label',
  'countryOrRegion', 'doubanRating', 'ratingCount', 'price', 'pages', 'series', 'subtitle',
  'genre', 'summary', 'intro', 'cover', 'language', 'imdb', 'awards', 'trackList', 'rawInfo', 'fetchError',
]);

/** 每类媒体判定"是不是同一个版本"要看的字段（§二-5：版本必须被保留） */
export const VERSION_FIELDS = Object.freeze({
  book: Object.freeze(['subjectId', 'isbn', 'publisherOrStudio', 'year', 'dateText', 'edition', 'binding', 'author', 'creators', 'originalTitle']),
  movie: Object.freeze(['subjectId', 'originalTitle', 'title', 'director', 'year', 'dateText', 'countryOrRegion']),
  music: Object.freeze(['subjectId', 'artist', 'creators', 'album', 'title', 'year', 'dateText', 'label', 'publisherOrStudio', 'medium', 'discCount']),
});

/**
 * 版本指纹：只取该媒体**存在且非空**的版本字段。
 * 用途是"报告里说清两条为什么是不同版本"，绝不参与合并键 —— 合并键永远是 Subject ID。
 */
export function versionKey(item) {
  const media = String(resolveItemMediaType(item) || '').toLowerCase();
  const fields = VERSION_FIELDS[media] || [];
  const parts = [];
  for (const field of fields) {
    const raw = item && item[field];
    const value = Array.isArray(raw) ? raw.join('|') : String(raw === undefined || raw === null ? '' : raw).trim();
    if (value) parts.push(`${field}=${value.slice(0, 80)}`);
  }
  return parts.join(';');
}

/** 两条同 ID 记录的版本字段是否互相矛盾（矛盾=可能有解析串条目，要进报告） */
export function versionConflict(a, b) {
  const media = String(resolveItemMediaType(a) || resolveItemMediaType(b) || '').toLowerCase();
  const out = [];
  for (const field of VERSION_FIELDS[media] || []) {
    if (field === 'subjectId') continue;
    const x = String((a && a[field]) || '').trim();
    const y = String((b && b[field]) || '').trim();
    if (x && y && x !== y && !isVersionFieldCompatible(field, x, y)) out.push({ field, values: [x.slice(0, 80), y.slice(0, 80)] });
  }
  return out;
}

/** 年份/日期一类的写法差异（2001 vs 2001-05）不算矛盾，别报一堆假警报 */
function isVersionFieldCompatible(field, a, b) {
  if (field === 'year' || field === 'dateText') {
    const ya = String(a).match(/\d{4}/);
    const yb = String(b).match(/\d{4}/);
    return !!(ya && yb && ya[0] === yb[0]);
  }
  return false;
}

function isEmpty(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

/**
 * 只有 Subject ID 支持才允许合并（第 10 轮 §二-4 的最高优先级键）。
 * 两侧都有 ID 且不同 → **绝不合**，哪怕标题、封面、作者完全一样：
 * 豆瓣上那本来就是两条不同的条目（不同版本/不同译名/不同年份）。
 */
export function canMergeById(a, b) {
  const idA = String((a && a.subjectId) || '').trim();
  const idB = String((b && b.subjectId) || '').trim();
  if (idA && idB) return idA === idB ? { ok: true } : { ok: false, reason: 'different-subject-id', values: [idA, idB] };
  const linkA = normalizeSubjectLink((a && a.link) || '');
  const linkB = normalizeSubjectLink((b && b.link) || '');
  if (linkA && linkB) return linkA === linkB ? { ok: true } : { ok: false, reason: 'different-link', values: [linkA, linkB] };
  // 有一侧既没 ID 也没链接：无从判定，不当成同一条目（§二-4：缺 ID 只能当可疑候选）
  if (!idA && !linkA) return { ok: false, reason: 'missing-key-left' };
  if (!idB && !linkB) return { ok: false, reason: 'missing-key-right' };
  return { ok: true };
}

/** 时间戳（详情页补抓完会写 updatedAt）；拿不到就算 0，绝不拿"现在"充数 */
function stampOf(item) {
  return Date.parse(String((item && (item.updatedAt || item.timestamp || item.markedAt)) || '')) || 0;
}

/**
 * 谁的元数据更可信：抓取状态等级优先（completed > failed > skipped > pending），
 * 同级比时间戳（较新的一次抓取更可能修对了旧值），还是并列就返回 0（交给保守规则）。
 */
export function metadataTrust(existing, incoming) {
  const rankA = fetchStatusRank(existing && existing.fetchStatus);
  const rankB = fetchStatusRank(incoming && incoming.fetchStatus);
  if (rankA !== rankB) return rankB > rankA ? 1 : -1;
  const tA = stampOf(existing);
  const tB = stampOf(incoming);
  if (tA !== tB) return tB > tA ? 1 : -1;
  return 0;
}

/**
 * 合并两条同 ID 记录。规则严格有序，任何一条都可被单测指名：
 *   0. Subject ID 不同一律拒绝合并（`rejected:true`，调用方必须把两条都留下）；
 *   1. 抓取状态高阶者胜（completed > failed > skipped > pending）；
 *   2. 媒体状态取"完成度"更高者（读过 > 在读 > 想读），两侧状态都进 statusHistory；
 *   3. **用户数据**（我的评分/简评/标记日期/标签）永不被自动覆盖：
 *      两边都有值且不同 → 保留既有值 + 进「待人工裁定」（用户在豆瓣/Notion 侧手改的东西，
 *      不能被一轮重抓抹掉）；markedAt 两边都有时取更早者（第一次标记才是真实历史）；
 *   4. **身份/版本字段**（ISBN、出版社、装帧、版次、原作名、年份…）只填空，不覆盖，
 *      冲突时保留旧值并进报告 —— 同一条目两侧版本字段打架，多半是解析串了条目；
 *   5. **描述性元数据**（简介/评分人数/封面/导演主演/类型…）允许"更可信的一方"覆盖旧值，
 *      空值永不覆盖已有值，每一次覆盖都留审计记录（§二-6 要求能修正陈旧值）。
 *
 * @returns {{item: object, conflicts: Array<object>, rejected:boolean}}
 */
export function mergeSameIdItem(existing, incoming) {
  const guard = canMergeById(existing, incoming);
  if (!guard.ok) {
    return {
      item: existing,
      rejected: true,
      conflicts: [
        {
          kind: 'merge-rejected',
          media: String(resolveItemMediaType(existing) || resolveItemMediaType(incoming) || '').toLowerCase(),
          subjectId: existing.subjectId || incoming.subjectId || '',
          title: existing.title || incoming.title || '',
          values: [existing.subjectId || existing.link || '(无ID)', incoming.subjectId || incoming.link || '(无ID)'],
          decision: 'kept-separate',
          rule: guard.reason,
        },
      ],
    };
  }

  const media = String(resolveItemMediaType(existing) || resolveItemMediaType(incoming) || '').toLowerCase();
  const conflicts = [];
  const keepRank = fetchStatusRank(existing.fetchStatus);
  const inRank = fetchStatusRank(incoming.fetchStatus);
  const winner = inRank > keepRank ? incoming : existing;
  const loser = winner === incoming ? existing : incoming;
  const trust = metadataTrust(existing, incoming);

  const merged = { ...loser, ...pruneEmpty(winner) };
  merged.media = media || merged.media;
  for (const violation of versionConflict(existing, incoming)) {
    conflicts.push({
      kind: 'version',
      media,
      subjectId: merged.subjectId || '',
      title: merged.title || '',
      values: violation.values,
      decision: String(existing[violation.field] ?? incoming[violation.field] ?? ''),
      rule: 'identity-keep-existing-needs-review',
      field: violation.field,
    });
  }

  // 抓取状态：取高阶者。失败原因必须跟着走 —— 一条 completed 的合并结果
  // 若还挂着旧的 fetchError，用户会以为"成功但其实有错"（§一-8 的反向要求）。
  merged.fetchStatus = normalizeFetchStatus(winner.fetchStatus);
  if (merged.fetchStatus === 'completed') {
    merged.fetchError = '';
  } else {
    merged.fetchError = winner.fetchError || loser.fetchError || merged.fetchError || '';
  }
  merged.fetchAttempts = Math.max(Number(existing.fetchAttempts) || 0, Number(incoming.fetchAttempts) || 0);

  // 媒体状态：终态优先，并把两侧状态都记进历史（用户"什么时候改成在读"是有价值的数据）
  const rankA = statusRank(media, existing.status);
  const rankB = statusRank(media, incoming.status);
  const normA = normalizeCollectionStatus(media, existing.status);
  const normB = normalizeCollectionStatus(media, incoming.status);
  if (!normA.known && String(existing.status || '').trim()) {
    conflicts.push({ kind: 'status-unknown', media, subjectId: existing.subjectId || '', title: existing.title || '', values: [existing.status, ''], decision: existing.status, rule: 'keep-as-is-unrecognized' });
  }
  if (!normB.known && String(incoming.status || '').trim()) {
    conflicts.push({ kind: 'status-unknown', media, subjectId: incoming.subjectId || '', title: incoming.title || '', values: ['', incoming.status], decision: incoming.status, rule: 'keep-as-is-unrecognized' });
  }
  if (rankA >= 0 && rankB >= 0 && existing.status !== incoming.status) {
    merged.status = rankB > rankA ? incoming.status : existing.status;
    conflicts.push({
      kind: 'status',
      media,
      subjectId: existing.subjectId || incoming.subjectId || '',
      title: existing.title || incoming.title || '',
      values: [existing.status, incoming.status],
      decision: merged.status,
      rule: 'terminal-status-wins',
    });
  } else if (rankB > rankA && !isEmpty(incoming.status)) {
    merged.status = incoming.status;
  } else if (isEmpty(merged.status)) {
    merged.status = existing.status || incoming.status || '';
  }
  let history = [];
  for (const h of [...asArray(existing.statusHistory), ...asArray(incoming.statusHistory)]) {
    if (h && h.status && !history.some((x) => x.status === h.status)) history.push(h);
  }
  history = history.sort((x, y) => (stampFromString(x.seenAt) || 0) - (stampFromString(y.seenAt) || 0));
  for (const st of [existing.status, incoming.status]) {
    if (String(st || '').trim() && !history.some((h) => h.status === st)) history.push({ status: st, seenAt: existing.markedAt || incoming.markedAt || '' });
  }
  if (history.length) merged.statusHistory = history;

  // 用户数据
  for (const field of USER_DATA_FIELDS) {
    if (field === 'status' || field === 'statusHistory') continue; // 上面单独处理
    const a = existing[field];
    const b = incoming[field];
    if (isEmpty(a) && !isEmpty(b)) {
      merged[field] = b;
      continue;
    }
    if (!isEmpty(a) && isEmpty(b)) {
      merged[field] = a;
      continue;
    }
    if (isEmpty(a) && isEmpty(b)) continue;
    if (sameValue(a, b)) {
      merged[field] = a;
      continue;
    }
    if (field === 'markedAt') {
      const ta = Date.parse(String(a)) || Infinity;
      const tb = Date.parse(String(b)) || Infinity;
      merged[field] = tb < ta ? b : a;
      conflicts.push({
        kind: 'markedAt',
        media,
        subjectId: merged.subjectId || '',
        title: merged.title || '',
        values: [a, b],
        decision: merged[field],
        rule: 'earliest-mark-wins',
      });
      continue;
    }
    // 评分/简评冲突：不动既有值，交人工裁定（宁缺毋滥）
    merged[field] = a;
    conflicts.push({
      kind: field,
      media,
      subjectId: merged.subjectId || '',
      title: merged.title || '',
      values: [a, b],
      decision: a,
      rule: 'user-data-keep-existing-needs-review',
    });
  }

  // 身份/版本字段：只填空，不覆盖
  for (const field of IDENTITY_FIELDS) {
    const a = existing[field];
    const b = incoming[field];
    if (isEmpty(a) && !isEmpty(b)) {
      merged[field] = b;
      conflicts.push({ kind: 'identity', field, media, subjectId: merged.subjectId || '', title: merged.title || '', values: ['', b], decision: b, rule: 'fill-empty' });
      continue;
    }
    if (!isEmpty(a)) merged[field] = a; // 包括"新值不同"的情况：不改，冲突已在 versionConflict 里报过
    if (isEmpty(merged[field])) merged[field] = winner[field] ?? '';
  }

  // 描述性元数据：空值永不覆盖已有值；两侧都有值时更可信的一方胜（并留审计记录）
  for (const field of DESCRIPTIVE_FIELDS) {
    if (field === 'fetchError') continue; // 上面按抓取状态单独处理过了
    const a = existing[field];
    const b = incoming[field];
    if (isEmpty(a) && !isEmpty(b)) {
      merged[field] = b;
      continue;
    }
    if (!isEmpty(a) && isEmpty(b)) {
      merged[field] = a;
      continue;
    }
    if (isEmpty(a) && isEmpty(b)) continue;
    if (sameValue(a, b)) {
      merged[field] = a;
      continue;
    }
    if (trust > 0) {
      merged[field] = b;
      conflicts.push({ kind: 'metadata', field, media, subjectId: merged.subjectId || '', title: merged.title || '', values: [a, b], decision: b, rule: 'fresher-more-credible-wins' });
    } else if (trust < 0) {
      merged[field] = a;
      conflicts.push({ kind: 'metadata', field, media, subjectId: merged.subjectId || '', title: merged.title || '', values: [a, b], decision: a, rule: 'fresher-more-credible-wins' });
    } else {
      merged[field] = a;
      conflicts.push({ kind: 'metadata', field, media, subjectId: merged.subjectId || '', title: merged.title || '', values: [a, b], decision: a, rule: 'equal-credibility-keep-existing-needs-review' });
    }
  }
  if (isEmpty(merged.cover)) merged.cover = existing.cover || incoming.cover || '';
  if (isEmpty(merged.link)) merged.link = existing.link || incoming.link || '';
  if (merged.link) merged.link = String(merged.link).split('#')[0]; // 历史存档里带 # 的条目链接会绕开 ID 识别
  if (isEmpty(merged.title)) merged.title = existing.title || incoming.title || '';

  const sources = [
    ...asArray(existing.dedupeMergedFrom),
    ...asArray(incoming.dedupeMergedFrom),
    existing.source,
    incoming.source,
  ].filter(Boolean);
  merged.dedupeMergedFrom = [...new Set(sources)];
  return { item: merged, conflicts, rejected: false };
}

function stampFromString(value) {
  return Date.parse(String(value || '')) || 0;
}

/** 数组/对象字段（creators、tags）要比内容，不能只比字符串（["A"] vs ["A"] 会被判成不同） */
function sameValue(a, b) {
  if (Array.isArray(a) || Array.isArray(b)) {
    return asArray(a).map(String).join('|') === asArray(b).map(String).join('|');
  }
  if (a && typeof a === 'object') return JSON.stringify(a) === JSON.stringify(b);
  return String(a).trim() === String(b).trim();
}

function asArray(v) {
  return Array.isArray(v) ? v : v ? [v] : [];
}

function pruneEmpty(obj) {
  const out = {};
  for (const [k, v] of Object.entries(obj || {})) if (!isEmpty(v)) out[k] = v;
  return out;
}

/**
 * 按 dedupeKey 合并整批条目。
 * @param {Array<object>} items 同类媒体的条目
 * @returns {{items: Array<object>, report: object}}
 */
export function dedupeItems(items) {
  const byKey = new Map();
  const anon = [];
  const conflicts = [];
  const mergeTally = new Map();
  let mergedCount = 0;

  for (const raw of items || []) {
    if (!raw) continue;
    const item = { ...raw };
    if (!item.subjectId && item.link) {
      const id = subjectIdFromLink(item.link);
      if (id) item.subjectId = id; // 从链接回填 ID：让"同一条目"能被认出来
    }
    const key = dedupeKey(item);
    if (!key) {
      anon.push(item); // 没 ID 没链接 → 不参与合并，原样保留（宁可重复也不误合）
      continue;
    }
    if (!byKey.has(key)) {
      byKey.set(key, item);
      continue;
    }
    const prev = byKey.get(key);
    const { item: merged, conflicts: c } = mergeSameIdItem(prev, item);
    byKey.set(key, merged);
    conflicts.push(...c);
    mergedCount += 1;
    // 合并账本按 key 累计（不依赖条目上的 source 字段：真实存档里
    // 一条记录未必带来源标记，靠它会把"确实合并过"漏报成"没有重复"）
    const tally = mergeTally.get(key) || { count: 1, media: '', title: '', subjectId: '', statuses: [], sources: [] };
    tally.count += 1;
    tally.media = merged.media || tally.media;
    tally.title = merged.title || tally.title;
    tally.subjectId = merged.subjectId || tally.subjectId;
    tally.statuses.push(prev.status, item.status);
    tally.sources.push(...(merged.dedupeMergedFrom || []));
    tally.versionKey = versionKey(merged);
    mergeTally.set(key, tally);
  }

  const kept = [...byKey.values(), ...anon];

  // 同标题不同 ID：**只报告不合并**
  const titleGroups = new Map();
  for (const item of kept) {
    const t = normalizeTitle(item.title);
    if (!t) continue;
    const media = String(resolveItemMediaType(item) || '').toLowerCase();
    const gk = `${media}|${t}`;
    if (!titleGroups.has(gk)) titleGroups.set(gk, []);
    titleGroups.get(gk).push(item);
  }
  const sameTitleGroups = [...titleGroups.values()]
    .filter((g) => g.length > 1)
    .map((g) => ({
      media: String(resolveItemMediaType(g[0]) || '').toLowerCase(),
      title: g[0].title,
      subjectIds: g.map((x) => x.subjectId || '(无ID)'),
      links: g.map((x) => x.link || ''),
      statuses: g.map((x) => x.status || ''),
      fetchStatuses: g.map((x) => normalizeFetchStatus(x.fetchStatus)),
      markedAt: g.map((x) => x.markedAt || ''),
      action: 'kept-separate',
      reason: 'Subject ID 不同：可能是不同版本/译名，脚本不按标题猜测合并',
    }));

  const statusViolations = [];
  for (const item of kept) {
    const media = String(resolveItemMediaType(item) || '').toLowerCase();
    if (!isStatusValidForMedia(media, item.status)) {
      statusViolations.push({
        media,
        subjectId: item.subjectId || '',
        title: item.title || '',
        status: item.status,
        // 报告只列标准状态词（别名不算"允许值"，否则清单看不懂）
        allowed: statusLabelsOf(media),
      });
    }
  }

  const mergedGroups = [...mergeTally.entries()].map(([key, t]) => ({
    key,
    subjectId: t.subjectId,
    title: t.title,
    media: t.media,
    mergedTimes: t.count - 1,
    sources: [...new Set(t.sources.filter(Boolean))],
    seenStatuses: [...new Set(t.statuses.filter(Boolean))],
    status: t.statuses[t.statuses.length - 1] || '',
    fetchStatus: normalizeFetchStatus(byKey.get(key) && byKey.get(key).fetchStatus),
  }));

  return {
    items: kept,
    report: {
      inputCount: (items || []).length,
      outputCount: kept.length,
      mergedCount,
      mergedGroups,
      conflicts,
      sameTitleGroups,
      statusViolations,
      unkeyedKept: anon.length,
    },
  };
}

/** 可审计报告（Markdown）：§四-4 / §九-10 要求"处理报告"，不是终端里滚过去的一行日志 */
export function renderDedupeReport(report, options = {}) {
  const lines = [];
  lines.push(`# 去重与冲突处理报告 · ${options.scope || '本次导出'}`);
  lines.push('');
  lines.push('- 唯一键：`媒体类型 + Subject ID`（无 ID 时退到规范化的豆瓣链接）；**标题永不参与合并**。');
  lines.push('- 用户数据（我的评分 / 我的简评 / 标记日期 / 标签）在任何合并里都不会被空值覆盖，也不会被"更新的一次抓取"改写；两边都有值且不一致时保留既有值并列入「待人工裁定」。');
  lines.push('- 身份/版本字段（ISBN / 出版社 / 装帧 / 版次 / 原作名 / 年份 / 介质 / 唱片数）只填空、不覆盖：同一条目两侧打架，通常是解析串了条目，宁可留旧值也要报警。');
  lines.push('- 描述性元数据（简介 / 豆瓣评分 / 封面 / 导演主演 / 类型…）允许被**更可信的一次抓取**修正：抓取状态更高、或同级但时间更新的一方胜出，每次覆盖都记进下表。');
  lines.push('');
  lines.push(
    `输入 ${report.inputCount} 条 → 输出 ${report.outputCount} 条；` +
      `同 ID 合并 ${report.mergedCount} 次；同名不同 ID 保留 ${report.sameTitleGroups.length} 组；` +
      `待人工裁定 ${report.conflicts.length} 项；跨媒体状态污染 ${report.statusViolations.length} 条；无 ID 无链接（原样保留）${report.unkeyedKept} 条。`,
  );
  lines.push('');
  if (report.mergedGroups.length) {
    lines.push('## 已合并的同 ID 条目');
    lines.push('');
    lines.push('| 媒体 | Subject ID | 标题 | 合并次数 | 见过的状态 | 结果状态 | 抓取状态 | 版本指纹 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const g of report.mergedGroups) {
      lines.push(
        `| ${g.media} | ${g.subjectId} | ${cell(g.title)} | ${g.mergedTimes} | ${(g.seenStatuses || []).join(' / ') || '—'} | ${cell(g.status)} | ${g.fetchStatus} | ${cell(g.versionKey)} |`,
      );
    }
    lines.push('');
  }
  if (report.conflicts.length) {
    lines.push('## 待人工裁定（两边都有值且不同）');
    lines.push('');
    lines.push('| 字段 | 媒体 | 标题 | 冲突值 | 本次采用 | 规则 |');
    lines.push('| --- | --- | --- | --- | --- | --- |');
    for (const c of report.conflicts) {
      lines.push(
        `| ${c.kind} | ${c.media} | ${cell(c.title)} | ${cell((c.values || []).join(' ↔ '))} | ${cell(String(c.decision ?? ''))} | ${c.rule} |`,
      );
    }
    lines.push('');
  }
  if (report.sameTitleGroups.length) {
    lines.push('## 同名但 Subject ID 不同（**按设计保留多条**）');
    lines.push('');
    lines.push('| 媒体 | 标题 | Subject ID | 状态 | 处理（为什么留多条） |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const g of report.sameTitleGroups) {
      lines.push(
        `| ${g.media} | ${cell(g.title)} | ${g.subjectIds.join(' / ')} | ${(g.statuses || []).join(' / ')} | ${g.action}：${cell(g.reason)} |`,
      );
    }
    lines.push('');
    lines.push('豆瓣上同名条目往往是不同版本（精装/平装/不同年代表述/不同译名）。脚本不会替你猜，' + '确认是同一部作品请在 Notion 里手动合并，或告诉我按你的规则加一条白名单。');
    lines.push('');
  }
  if (report.statusViolations.length) {
    lines.push('## 跨媒体状态污染（状态词不属于该媒体，已原样保留并列出）');
    lines.push('');
    for (const v of report.statusViolations) {
      lines.push(`- ${v.media}·${cell(v.title)}（${v.subjectId}）状态「${v.status}」不在 ${v.allowed.join('/')} 之内`);
    }
    lines.push('');
  }
  if (!report.mergedGroups.length && !report.conflicts.length && !report.sameTitleGroups.length && !report.statusViolations.length) {
    lines.push('本次未发现重复、冲突或跨媒体状态污染。');
  }
  return lines.join('\n');
}

function cell(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .slice(0, 160);
}
