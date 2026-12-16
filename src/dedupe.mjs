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

/** 每类媒体的状态词与"完成度"。跨库共用一套状态词是 §四-3 明确禁止的。 */
export const STATUS_RANK = Object.freeze({
  book: Object.freeze({ 想读: 1, 在读: 2, 读过: 3 }),
  movie: Object.freeze({ 想看: 1, 看过: 2 }),
  music: Object.freeze({ 想听: 1, 听过: 2 }),
});

/** 状态词按媒体校验：电影出现"读过"属于脏数据，要在报告里可见 */
export function isStatusValidForMedia(media, status) {
  const table = STATUS_RANK[String(media || '').toLowerCase()];
  const value = String(status || '').trim();
  if (!value) return true; // 空状态允许（列表页没标）
  if (!table) return true; // 日记/广播没有媒体状态，不适用此校验
  return Object.prototype.hasOwnProperty.call(table, value);
}

export function statusRank(media, status) {
  const table = STATUS_RANK[String(media || '').toLowerCase()];
  const value = String(status || '').trim();
  if (!table) return -1;
  return Object.prototype.hasOwnProperty.call(table, value) ? table[value] : -1;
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

const USER_DATA_FIELDS = ['myRating', 'comment', 'markedAt'];
const METADATA_FIELDS = [
  'creators', 'author', 'countryOrRegion', 'doubanRating', 'dateText', 'year',
  'publisherOrStudio', 'identifier', 'price', 'genre', 'summary', 'cover', 'intro',
  'rawInfo', 'title', 'link', 'isbn', 'binding', 'edition', 'originalTitle', 'subtitle',
];

function isEmpty(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

/**
 * 合并两条同 ID 记录。规则严格有序，任何一条都可被单测指名：
 *   1. 抓取状态高阶者胜（completed > failed > skipped > pending）；
 *   2. 媒体状态取"完成度"更高者（读过 > 在读 > 想读），并记录冲突；
 *   3. 用户数据永不被空值覆盖；两边都有值且不同时**保留既有值**并记入冲突清单
 *      （用户在 Notion/豆瓣侧手改的东西，不能被一轮重抓抹掉）；
 *   4. 元数据：谁抓得完整用谁，空值不得覆盖已有值；
 *   5. markedAt 两边都有时取更早者（"第一次标记"才是真实历史）。
 *
 * @returns {{item: object, conflicts: Array<object>}}
 */
export function mergeSameIdItem(existing, incoming) {
  const media = String(resolveItemMediaType(existing) || resolveItemMediaType(incoming) || '').toLowerCase();
  const conflicts = [];
  const keepRank = fetchStatusRank(existing.fetchStatus);
  const inRank = fetchStatusRank(incoming.fetchStatus);
  const winner = inRank > keepRank ? incoming : existing;
  const loser = winner === incoming ? existing : incoming;

  const merged = { ...loser, ...pruneEmpty(winner) };
  merged.media = media || merged.media;

  // 抓取状态：取高阶者。失败原因必须跟着走 —— 一条 completed 的合并结果
  // 若还挂着旧的 fetchError，用户会以为"成功但其实有错"（§一-8 的反向要求）。
  merged.fetchStatus = normalizeFetchStatus(winner.fetchStatus);
  if (merged.fetchStatus === 'completed') {
    merged.fetchError = '';
  } else {
    merged.fetchError = winner.fetchError || loser.fetchError || merged.fetchError || '';
  }
  merged.fetchAttempts = Math.max(Number(existing.fetchAttempts) || 0, Number(incoming.fetchAttempts) || 0);

  // 媒体状态：终态优先
  const rankA = statusRank(media, existing.status);
  const rankB = statusRank(media, incoming.status);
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

  // 用户数据
  for (const field of USER_DATA_FIELDS) {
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
    if (String(a).trim() === String(b).trim()) {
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
      rule: 'keep-existing-needs-review',
    });
  }

  // 元数据：空值永不覆盖已有值
  for (const field of METADATA_FIELDS) {
    const a = existing[field];
    const b = incoming[field];
    if (isEmpty(a) && !isEmpty(b)) merged[field] = b;
    else if (!isEmpty(a)) merged[field] = a;
    if (isEmpty(merged[field])) merged[field] = winner[field] ?? '';
  }
  if (isEmpty(merged.cover)) merged.cover = existing.cover || incoming.cover || '';
  if (isEmpty(merged.link)) merged.link = existing.link || incoming.link || '';
  if (isEmpty(merged.title)) merged.title = existing.title || incoming.title || '';

  const sources = [
    ...asArray(existing.dedupeMergedFrom),
    ...asArray(incoming.dedupeMergedFrom),
    existing.source,
    incoming.source,
  ].filter(Boolean);
  merged.dedupeMergedFrom = [...new Set(sources)];
  return { item: merged, conflicts };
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
        allowed: Object.keys(STATUS_RANK[media] || {}),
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
  lines.push('- 用户数据（我的评分 / 我的简评 / 标记日期）在任何合并里都不会被空值覆盖；两边都有值且不一致时保留既有值并列入「待人工裁定」。');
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
    lines.push('| 媒体 | Subject ID | 标题 | 合并次数 | 见过的状态 | 结果状态 | 抓取状态 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- |');
    for (const g of report.mergedGroups) {
      lines.push(
        `| ${g.media} | ${g.subjectId} | ${cell(g.title)} | ${g.mergedTimes} | ${(g.seenStatuses || []).join(' / ') || '—'} | ${cell(g.status)} | ${g.fetchStatus} |`,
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
    lines.push('| 媒体 | 标题 | Subject ID | 状态 | 处理 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const g of report.sameTitleGroups) {
      lines.push(
        `| ${g.media} | ${cell(g.title)} | ${g.subjectIds.join(' / ')} | ${(g.statuses || []).join(' / ')} | ${g.action} |`,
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
