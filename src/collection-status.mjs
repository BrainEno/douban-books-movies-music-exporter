// ============================================================
// 豆瓣收藏状态模型（第 10 轮 §一-7）
//
// 为什么单独一个模块：状态这个词在三处被用到，而它们的取值并不相同 ——
//   1. 豆瓣 URL 里的路径/参数（/people/x/wish | /do | /collect，电影音乐另有 ?status=）；
//   2. 条目上给人看的中文（想读/在读/读过、想看/在看/看过、想听/在听/听过）；
//   3. 内部枚举（wish / do / collect，与豆瓣路径同名，稳定、可存档）。
// 旧实现只有 wish/collect 两档（`statusTextForItem` 里 mode!=='collect' 一律当"想"），
// 于是"在读/在看/在听"根本没有对应的抓取任务，抓到的条目状态也可能被写错一档。
// 现在这三层只在本模块里定义一次，其余代码都从这里取值。
//
// 兼容性是硬要求：老存档与真实豆瓣页面里可能出现空值、旧写法、跨媒体的词。
// 认不出来的一律标 `known:false` 交回上层**如实报告**，绝不默认成"已完成"或"未知"。
// ============================================================

/** 内部枚举：与豆瓣列表页路径同名，进存档、进筛选参数都用它 */
export const STATUS_CODES = Object.freeze(['wish', 'do', 'collect']);

/** 媒体类型（书影音才有收藏状态；日记/广播没有） */
export const STATUS_MEDIA = Object.freeze(['book', 'movie', 'music']);

/**
 * 每类媒体自己的三档状态。
 * doubanStatusParam：豆瓣在 /do 与 /collect 页上用 `?status=` 细分时用到的值（真实页面待验证）；
 * legacy：历史写法/别名，只用于**读入兼容**，不再作为写出值。
 */
export const MEDIA_STATUSES = Object.freeze({
  book: Object.freeze([
    Object.freeze({ code: 'wish', label: '想读', path: 'wish', legacy: ['mark', 'want', 'to-read', '想読'] }),
    Object.freeze({ code: 'do', label: '在读', path: 'do', legacy: ['reading', '在读中', '正在读'] }),
    Object.freeze({ code: 'collect', label: '读过', path: 'collect', legacy: ['finished', '读过了', '已读'] }),
  ]),
  movie: Object.freeze([
    Object.freeze({ code: 'wish', label: '想看', path: 'wish', legacy: ['mark', 'want', '想看的'] }),
    Object.freeze({ code: 'do', label: '在看', path: 'do', legacy: ['watching', '正在看', '在看中'] }),
    Object.freeze({ code: 'collect', label: '看过', path: 'collect', legacy: ['finished', '看过了', '已看'] }),
  ]),
  music: Object.freeze([
    Object.freeze({ code: 'wish', label: '想听', path: 'wish', legacy: ['mark', 'want', '想听的'] }),
    Object.freeze({ code: 'do', label: '在听', path: 'do', legacy: ['listening', '正在听', '在听中'] }),
    Object.freeze({ code: 'collect', label: '听过', path: 'collect', legacy: ['finished', '听过了', '已听'] }),
  ]),
});

/** 状态提示里给用户看的媒体名（各处再写一份中文媒体名就会与这里漂移） */
export const STATUS_MEDIA_LABEL = Object.freeze({ book: '书籍', movie: '电影', music: '音乐' });

/** 豆列不是收藏状态，但历史条目里会出现"豆列"这个状态词：认得它，且不算脏数据 */
export const SPECIAL_STATUS_LABELS = Object.freeze({ 豆列: 'doulist' });

export function isStatusMedia(media) {
  return Object.prototype.hasOwnProperty.call(MEDIA_STATUSES, String(media || '').toLowerCase());
}

export function statusesOf(media) {
  return MEDIA_STATUSES[String(media || '').toLowerCase()] || [];
}

export function statusCodesOf(media) {
  return statusesOf(media).map((s) => s.code);
}

export function statusLabelsOf(media) {
  return statusesOf(media).map((s) => s.label);
}

/** code → 中文标签（写产物用） */
export function labelForCode(media, code) {
  const hit = statusesOf(media).find((s) => s.code === code);
  return hit ? hit.label : '';
}

/** 中文标签/历史写法 → code（读入用）。认不出返回 ''，绝不猜 */
export function codeForLabel(media, raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  const list = statusesOf(media);
  const exact = list.find((s) => s.label === value);
  if (exact) return exact.code;
  const alias = list.find((s) => (s.legacy || []).includes(value) || s.code === value);
  if (alias) return alias.code;
  const folded = value.toLowerCase();
  const byCode = list.find((s) => s.code === folded);
  return byCode ? byCode.code : '';
}

/**
 * 把一个来源不明的状态值规范化。
 *
 * @returns {{media:string, code:string, label:string, known:boolean, raw:string, reason:string}}
 */
export function normalizeCollectionStatus(media, raw) {
  const m = String(media || '').toLowerCase();
  const value = String(raw === undefined || raw === null ? '' : raw).trim();
  const base = { media: m, code: '', label: '', known: false, raw: value, reason: '' };
  if (!isStatusMedia(m)) {
    // 日记/广播/豆列：没有媒体收藏状态这回事，不算脏数据
    return { ...base, reason: SPECIAL_STATUS_LABELS[value] ? 'not-media-media-status' : 'media-without-status' };
  }
  if (!value) return { ...base, reason: 'empty-status' };
  if (SPECIAL_STATUS_LABELS[value]) return { ...base, reason: 'doulist-status' };
  const code = codeForLabel(m, value);
  if (code) {
    return { ...base, code, label: labelForCode(m, code), known: true, reason: '' };
  }
  // 跨媒体的词（电影行挂着"读过"）：不换算、不兜底，交给去重报告与导出说明
  const other = STATUS_MEDIA.filter((x) => x !== m).find((x) => codeForLabel(x, value));
  return { ...base, reason: other ? `status-belongs-to-${other}` : 'unrecognized-status' };
}

/** 从豆瓣列表 URL 反推媒体与状态码（抓取入口用） */
export function statusFromListUrl(url, fallbackMedia = '') {
  let parsed;
  try {
    parsed = new URL(String(url), 'https://www.douban.com');
  } catch (_) {
    return { media: String(fallbackMedia || '').toLowerCase(), code: '', path: '' };
  }
  const host = String(parsed.hostname || '');
  const media = /(^|\.)book\./.test(host) ? 'book' : /(^|\.)movie\./.test(host) ? 'movie' : /(^|\.)music\./.test(host) ? 'music' : String(fallbackMedia || '').toLowerCase();
  const segs = parsed.pathname.split('/').filter(Boolean);
  // /people/<id>/<path>
  const tail = segs[segs.length - 1] || '';
  let code = '';
  if (media && isStatusMedia(media)) {
    const byPath = statusesOf(media).find((s) => s.path === tail);
    if (byPath) code = byPath.code;
    // 豆瓣也支持 /people/x/collect?status= 这种细分；status 参数优先于路径
    const statusParam = (parsed.searchParams.get('status') || '').trim();
    const byParam = statusParam ? codeForLabel(media, statusParam) : '';
    if (byParam) code = byParam;
  }
  return { media, code, path: tail };
}

/** 备份任务键：`book-collect` / `book-do` …（键名进存档，改名等于让老存档作废） */
export function statusTaskKey(media, code) {
  return `${media}-${code}`;
}

export function mediaCodeFromTaskKey(key) {
  const raw = String(key || '');
  const i = raw.lastIndexOf('-');
  if (i <= 0) return { media: '', code: '' };
  const media = raw.slice(0, i);
  const code = raw.slice(i + 1);
  return isStatusMedia(media) && statusCodesOf(media).includes(code) ? { media, code } : { media: '', code: '' };
}

/**
 * 解析用户对某一媒体选中的状态集合。
 *
 * 允许的形状（真实调用点三种都有）：
 *   ['想读','读过'] / ['wish','collect'] / {wish:true, do:false, collect:true} / 'all'
 *
 * @returns {{codes:string[], labels:string[], unknown:string[]}}
 *   unknown 非空必须由调用方**报给用户**，不能静默丢掉（"我明明勾了在读"这类投诉的根源）。
 */
export function resolveStatusSelection(media, selection) {
  const m = String(media || '').toLowerCase();
  const all = statusCodesOf(m);
  const unknown = [];
  let codes = [];
  // 'all' / 缺省 / 空串 = 三档全要；**空数组 = 一个都没勾**（§一-4 要求空选择必须拦下来，
  // 绝不能在这里悄悄变成"全选"，否则用户清空勾选后拿到的是全量数据）
  if (selection === 'all' || selection === null || selection === undefined || selection === '') {
    codes = [...all];
  } else if (Array.isArray(selection)) {
    for (const v of selection) {
      const code = codeForLabel(m, v);
      if (code) codes.push(code);
      else if (String(v).trim()) unknown.push(String(v));
    }
  } else if (typeof selection === 'object') {
    for (const [k, on] of Object.entries(selection)) {
      if (!on) continue;
      const code = codeForLabel(m, k);
      if (code) codes.push(code);
      else unknown.push(String(k));
    }
  } else {
    const code = codeForLabel(m, selection);
    if (code) codes.push(code);
    else unknown.push(String(selection));
  }
  const ordered = all.filter((c) => codes.includes(c));
  return { codes: [...new Set(ordered)], labels: ordered.map((c) => labelForCode(m, c)), unknown };
}

/**
 * 条目是否落在给定的状态选择里。
 *
 * 三条真实约束：
 *   - 没有状态的条目（豆列、日记、广播）不参与状态筛选 —— 直接放行，
 *     否则"我只导读过"会把整批豆列条目静默清空，比筛多了更糟；
 *   - 认不出的状态默认**放行**并回报 unknown，绝不静默丢弃用户的数据；
 *   - 空集合表示"没筛选"（不过滤），不是"全部排除"。
 *
 * @returns {{keep:boolean, note:string}}
 */
export function itemMatchesStatusSelection(item, selectionByMedia) {
  const media = String((item && (item.media || item.mediaType)) || '').toLowerCase();
  if (!isStatusMedia(media)) return { keep: true, note: '' };
  const selection = selectionByMedia && selectionByMedia[media];
  if (!selection || !selection.codes || !selection.codes.length) return { keep: true, note: '' };
  const norm = normalizeCollectionStatus(media, item.status);
  if (!norm.known) {
    return { keep: true, note: norm.reason ? `${media}:${norm.raw || '(空)'}:${norm.reason}` : '' };
  }
  return { keep: selection.codes.includes(norm.code), note: '' };
}

/** 给报告用的状态分布（含无法识别项） */
export function describeStatusDistribution(items) {
  const out = {};
  const unknown = [];
  for (const item of items || []) {
    const media = String((item && (item.media || item.mediaType)) || '').toLowerCase();
    if (!isStatusMedia(media)) continue;
    const norm = normalizeCollectionStatus(media, item.status);
    const bucket = norm.known ? norm.code : '(无法识别)';
    if (!norm.known) unknown.push({ media, raw: norm.raw, reason: norm.reason, subjectId: String((item && item.subjectId) || '') });
    out[media] = out[media] || {};
    out[media][bucket] = (out[media][bucket] || 0) + 1;
  }
  return { distribution: out, unknown };
}

/** 状态变化历史：同一 Subject ID 在不同时间被标成不同状态时，压缩掉就是丢用户历史 */
export function pushStatusHistory(item, status, at) {
  if (!item || !status) return item;
  const history = Array.isArray(item.statusHistory) ? item.statusHistory.slice() : [];
  const stamp = at || new Date().toISOString();
  if (!history.some((h) => h && h.status === status)) history.push({ status, seenAt: stamp });
  return { ...item, statusHistory: history };
}

/**
 * 导出阶段的状态筛选（§一-6）：**只返回新数组，绝不改动传入的条目或存档**。
 *
 * 用户的场景是"我已经全抓完了，这次只想导想读+读过"。所以这里做的是视图层的筛，
 * 不是删数据；同时把被放行/被筛掉的条数与无法识别的状态一起交回上层，
 * 让导出说明能写清"少掉的那些去哪了"。
 *
 * @param {Array<object>} items
 * @param {Record<string, string[]|Record<string,boolean>|'all'>} statusesByMedia
 * @returns {{items:Array<object>, keptCount:number, droppedCount:number,
 *            unknown:Array<object>, byMedia:Record<string,object>, applied:boolean}}
 */
export function filterItemsByCollectionStatus(items, statusesByMedia) {
  const list = Array.isArray(items) ? items : [];
  const selection = {};
  const unknown = [];
  let applied = false;
  for (const media of STATUS_MEDIA) {
    if (!statusesByMedia || !(media in statusesByMedia)) continue;
    const picked = resolveStatusSelection(media, statusesByMedia[media]);
    selection[media] = picked;
    for (const raw of picked.unknown) unknown.push({ media, raw });
    if (picked.codes.length) applied = true;
  }
  const byMedia = {};
  const kept = [];
  const itemStatusUnknown = [];
  for (const item of list) {
    const media = String((item && (item.media || item.mediaType)) || '').toLowerCase();
    const bucket = (byMedia[media] = byMedia[media] || { total: 0, kept: 0, dropped: 0, byStatus: {} });
    bucket.total += 1;
    const norm = normalizeCollectionStatus(media, item && item.status);
    const slot = norm.known ? norm.code : '(无法识别)';
    if (!norm.known && norm.raw) {
      itemStatusUnknown.push({ media, raw: norm.raw, reason: norm.reason, subjectId: String((item && item.subjectId) || '') });
    }
    bucket.byStatus[slot] = (bucket.byStatus[slot] || 0) + 1;
    if (!isStatusMedia(media)) {
      // 日记/广播/豆列没有收藏状态维度：一律保留，并在报告里说明它们不受状态筛选影响
      kept.push(item);
      bucket.kept += 1;
      continue;
    }
    const verdict = itemMatchesStatusSelection(item, selection);
    if (verdict.keep) {
      kept.push(item);
      bucket.kept += 1;
    } else {
      bucket.dropped += 1;
    }
  }
  const droppedCount = list.length - kept.length;
  // 陌生状态既包括"选择表里写了个认不出的词"，也包括"条目本身的状态认不出"：
  // 后者更要紧 —— 用户得知道有多少条是带着看不懂的状态被保留/被筛掉的。
  for (const u of itemStatusUnknown) {
    if (!unknown.some((x) => x.media === u.media && x.raw === u.raw)) unknown.push(u);
  }
  return { items: kept, keptCount: kept.length, droppedCount, unknown, itemStatusUnknown, byMedia, applied };
}

/** 给导出说明/清单用的一句话：筛了什么、留下多少、哪些格式没受影响 */
export function describeStatusFilter(selection, stats) {
  const parts = [];
  for (const media of STATUS_MEDIA) {
    const raw = selection && selection[media];
    if (raw === undefined || raw === null) continue;
    // 两种调用形状都要接住：装配层传的是用户当场选的 `{book:['wish','collect']}`（代码数组），
    // 清单戳记里存的是 normalizeStatusFilterStamp 产出的 `{codes, labels}`。
    // 只认后一种会让单类别导出在"筛完那一刻"直接 TypeError（第 10 轮自查由 E2E.87 抓到）。
    const picked = Array.isArray(raw) || typeof raw === 'string' ? resolveStatusSelection(media, raw) : raw;
    const labels = picked.labels && picked.labels.length
      ? picked.labels
      : (picked.codes || []).map((code) => labelForCode(media, code) || code).filter(Boolean);
    const nothingDropped = !stats || !(Number(stats.droppedCount ?? stats.dropped) > 0);
    if (!labels.length) parts.push(`${STATUS_MEDIA_LABEL[media] || media}：未选（该类不筛）`);
    // 该类三档全勾、且整批一条都没筛掉 = 实际上没筛。
    // 写成"按收藏状态筛选 书籍：想读+在读+读过"会让用户以为少拿了东西，而真相是"全给"。
    else if (labels.length >= statusCodesOf(media).length && nothingDropped) continue;
    else parts.push(`${STATUS_MEDIA_LABEL[media] || media}：${labels.join('+')}`);
  }
  if (!parts.length) return '未按收藏状态筛选（全部导出）';
  const kept = stats ? (stats.keptCount !== undefined ? stats.keptCount : stats.kept) : '?';
  const droppedCount = stats ? (stats.droppedCount !== undefined ? stats.droppedCount : stats.dropped) : 0;
  const dropped = droppedCount ? `，筛掉 ${droppedCount} 条` : '';
  return `按收藏状态筛选 ${parts.join(' / ')}，保留 ${kept} 条${dropped}`;
}

export const COLLECTION_STATUS_VERSION = 1;
