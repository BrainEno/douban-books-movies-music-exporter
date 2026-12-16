// ============================================================
// 豆瓣广播（Broadcast / 动态）解析层 —— 纯 DOM，无网络、无副作用
//
// 与 src/note-parser.mjs 同一分工：这里只负责"把页面节点变成可序列化的数据"，
// 抓取节奏/存档/导出都在别的模块。**不得**把 DOM 节点或不可序列化对象放进返回值
// （断点存档要 JSON.stringify，节点会让存档炸掉，见 CODE_REVIEW P0-4 同类问题）。
//
// 结构证据（本仓库沙箱无法访问 douban.com，见 CODE_REVIEW.md §10.1 的证据缺口说明；
// 以下选择器来自多个独立实现交叉验证，不是凭空编写的）：
//   [E1] github.com/pieck42/DoubanStatusBackup/status.js（油猴脚本，@match
//        https://www.douban.com/people/*/statuses*）：
//        .stream-items、.status-item、data-sid、data-atype、data-aid、
//        .created_at[title] / [data-time]、.lnk-people、.status-real-wrapper、
//        .status-reshared-wrapper、.status-images img、.card/.subject-card/.card-summary
//   [E2] github.com/dontry42/Douban-Status-Keyword-Filter/1.js：
//        div.new-status.status-wrapper:not([data-checked])、div.status-real-wrapper[data-sid]、
//        span.reshared_by、div.text、div.content p、blockquote p、div.stream-items
//   [E3] github.com/harryhare/userscript/douban_broadcast_search/index.js：
//        div.stream-items div.new-status.status-wrapper、
//        div.status-item div.mod div.bd div.actions span.created_at
//   [E4] douban help（help.douban.com/broadcast）：广播可含纯文本/图片/站外链接/小视频，
//        类型含"说句话/发照片/推荐网页/写日记/标记书影音/加入小组/话题讨论"等
//
// 因此选择器一律"多候选 + 容器内查找"：豆瓣改版或某类广播结构不同时，
// 单条解析失败要让该条标记为 failed，而不是让整个列表解析抛异常（用户已经等了很久）。
// ============================================================

import { normalizeText, PARSE_STATUS } from './note-parser.mjs';

export { PARSE_STATUS };

/** 广播条目根节点候选（越靠前越具体） */
export const BROADCAST_ITEM_SELECTORS = Object.freeze([
  'div.stream-items div.new-status.status-wrapper', // [E2][E3] 当前线上结构
  'div.stream-items .status-item',                   // [E1]
  '.stream-items [data-sid]',
  '[data-sid].status-wrapper',
  '[data-sid].status-item',
]);

/** 列表容器候选（用于"结构不匹配"判定：容器找不到时不猜、直接报结构问题） */
export const BROADCAST_LIST_CONTAINER_SELECTORS = Object.freeze([
  'div.stream-items',
  '.stream-items',
  '#content .article',
]);

/** 正文候选（不同广播类型的文本挂在不同位置） */
const BODY_SELECTORS = [
  '.status-saying',      // 「说句话」
  '.text',               // 通用（[E2]）
  '.content p',          // 推荐网页/标记类（[E2]）
  '.content',
  'blockquote p',
  'blockquote',
  '.status-content',
];

const TIME_SELECTORS = ['.created_at', '.lnk-time', 'a.lnk-time', '.feed-created-time', 'time'];
const AUTHOR_SELECTORS = ['.lnk-people', '.user-name', '.feed-author a', 'a[href*="/people/"]'];
const IMAGE_SELECTORS = ['.status-images img', '.topic-pics img', '.pics-wrapper img', '.photo img', '.mod img'];
const CARD_SELECTORS = ['.subject-card', '.card', '.item-nav', '.recommendation'];
const VIDEO_SELECTORS = ['video', '.video-source', 'a[href*="/movie/"][data-valuelink], .video a'];

/** 转发（re-share）包装：外层是当前用户的按语，内层 .status-real-wrapper 是被转发原文 */
const RESHARE_WRAPPERS = ['.status-real-wrapper', '.reshared-status', '.status-reshared-wrapper'];

/**
 * 广播 activity 类型（data-atype 的值）→ 可读的中文名与语义分类。
 * 未在表里的值一律归入 'other' 并保留原始 atype（豆瓣会加新类型，不能因为没见过就丢条目）。
 */
export const BROADCAST_ACTIVITY = Object.freeze({
  'status': { label: '说句话', kind: 'text' },
  'status/photo': { label: '发照片', kind: 'photo' },
  'sharing_url': { label: '推荐网页', kind: 'link' },
  'miniblog': { label: '写日记', kind: 'note' },
  'note': { label: '写日记', kind: 'note' },
  'photo': { label: '上传照片', kind: 'photo' },
  'book': { label: '标记图书', kind: 'subject' },
  'movie': { label: '标记电影', kind: 'subject' },
  'music': { label: '标记音乐', kind: 'subject' },
  'book_review': { label: '书评', kind: 'review' },
  'movie_review': { label: '影评', kind: 'review' },
  'music_review': { label: '乐评', kind: 'review' },
  'group/join': { label: '加入小组', kind: 'group' },
  'group/topic': { label: '话题讨论', kind: 'group' },
  'personal/topic': { label: '个人话题', kind: 'group' },
  'follow': { label: '关注了成员', kind: 'social' },
  'ebook_purchase': { label: '购买电子书', kind: 'subject' },
  'reshare': { label: '转播', kind: 'reshare' },
});

/** 解析结果的字段定义（导出层与测试都以此为准） */
export const BROADCAST_FIELDS = Object.freeze([
  'media', 'mediaType', 'subjectId', 'broadcastId', 'title', 'bodyText', 'bodyMarkdown',
  'activity', 'activityLabel', 'activityKind', 'author', 'authorUrl', 'publishedAt',
  'publishedAtRaw', 'publishedAtSource', 'link', 'images', 'videos', 'embeddedLinks',
  'repost', 'subjectRef', 'stats', 'fetchStatus', 'fetchError',
]);

// ============================================================
// 日期解析
// ============================================================

/**
 * 把广播时间解析成统一的 ISO 字符串。
 *
 * 为什么不能只用页面上的可见文字：豆瓣列表里的 .created_at 显示的是
 * 「7月26日」「昨天」「3天前」这类相对文本，绝对时间藏在 title 或 data-time 里
 * （[E1] 与 [E4] 都是这么读的）。只读 textContent 会得到无法比较的字符串，
 * 时间筛选就会把全部广播判成"范围外"（静默导出空表）。
 *
 * @param {{text?:string, title?:string, dataTime?:string|number, iso?:string}} parts
 *        各来源的时间字段（调用方从 DOM 里取）
 * @param {Date} [now] 相对时间计算基准（测试注入用，默认当前时刻）
 * @returns {{iso:string|null, raw:string, source:string, precision:string, error:string|null}}
 *   iso      统一的 ISO（UTC，带 Z）；无法确定时为 null
 *   raw      **页面上原本写的是什么**（排错必需，不能丢）
 *   source   'iso' | 'title' | 'timestamp' | 'text' | 'none'
 *   precision 'second'（有具体时分秒）| 'day'（只到日期）
 *   error    异常时间的说明（例如 title 写了"未知"）—— 有值不代表解析失败，只是留痕
 */
export function parseBroadcastTime(parts = {}, now = new Date()) {
  const raw = String(parts.title || parts.text || parts.iso || '').trim();
  const out = { iso: null, raw, source: 'none', precision: 'day', error: null };

  // 1) 已经标准化过的 ISO（从断点存档恢复时会走这里）
  if (parts.iso) {
    const t = Date.parse(String(parts.iso));
    if (!Number.isNaN(t)) {
      out.iso = new Date(t).toISOString();
      out.source = 'iso';
      out.precision = /\d{2}:\d{2}/.test(String(parts.iso)) ? 'second' : 'day';
      return out;
    }
  }

  // 2) Unix 时间戳（data-time，[E1]）—— 最可靠，没有文本歧义
  const tsRaw = parts.dataTime === undefined || parts.dataTime === null ? '' : String(parts.dataTime).trim();
  if (tsRaw && /^\d{9,13}$/.test(tsRaw)) {
    const ms = tsRaw.length <= 10 ? Number(tsRaw) * 1000 : Number(tsRaw);
    if (Number.isFinite(ms) && ms > 0) {
      out.iso = new Date(ms).toISOString();
      out.source = 'timestamp';
      out.precision = 'second';
      return out;
    }
    out.error = `data-time 数值异常: ${tsRaw}`;
  }

  // 3) title / 文本里的绝对时间
  for (const candidate of [parts.title, parts.text]) {
    const parsed = parseAbsoluteDateText(candidate);
    if (parsed) {
      out.iso = parsed.iso;
      out.source = candidate === parts.title ? 'title' : 'text';
      out.precision = parsed.precision;
      return out;
    }
  }

  // 4) 相对时间（「今天」「昨天」「3天前」「2小时前」「2023-05-23」之外的写法）
  const rel = parseRelativeDateText(parts.text, now);
  if (rel) {
    out.iso = rel.iso;
    out.source = 'text';
    out.precision = rel.precision;
    out.error = rel.approximated ? '相对时间，按小时级近似' : null;
    return out;
  }

  if (raw) out.error = out.error || `无法识别的时间文本: ${raw.slice(0, 40)}`;
  return out;
}

const ABS_PATTERNS = [
  // 2023-05-23 20:09:17 / 2023-05-23 20:09 / 2023-05-23
  { re: /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/, secondGroups: [4, 5, 6] },
  // 2023年5月23日 20:09
  { re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/, secondGroups: [4, 5, 6] },
];

/** 公历某月天数（闰年 2 月 29 天）；独立函数，方便单测覆盖边界 */
export function daysInCivilMonth(year, month) {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] || 0;
}

function parseAbsoluteDateText(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  for (const { re, secondGroups } of ABS_PATTERNS) {
    const m = s.match(re);
    if (!m) continue;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    // 逐条判合法：不能把 "2023-13-45" 交给 Date 自己，它会**悄悄变成另一天**
    // （2023-02-31 → 2023-03-03）。这类漂移在时间筛选里表现为"边界那天的广播不见了"，
    // 几乎无法从产物上排查，所以在这里就拒掉。
    if (month < 1 || month > 12 || day < 1) return null;
    if (day > daysInCivilMonth(year, month)) return null;
    const hour = m[secondGroups[0]] ? Number(m[secondGroups[0]]) : 0;
    const minute = m[secondGroups[1]] ? Number(m[secondGroups[1]]) : 0;
    const second = m[secondGroups[2]] ? Number(m[secondGroups[2]]) : 0;
    if (hour > 23 || minute > 59 || second > 59) return null;
    // 豆瓣时间一律是北京时间（UTC+8，无夏令时）。这里**显式**按 +08:00 换算，
    // 不依赖运行机器的时区 —— 否则同一个夹具在 UTC 机器与 CST 机器上会差一天，
    // 而"边界日被判成范围外"正是时间筛选最难查的 bug。
    const ms = Date.UTC(year, month - 1, day, hour - 8, minute, second);
    if (Number.isNaN(ms)) return null;
    return {
      iso: new Date(ms).toISOString(),
      precision: m[secondGroups[0]] ? 'second' : 'day',
    };
  }
  return null;
}

function parseRelativeDateText(text, now) {
  const s = String(text || '').trim();
  if (!s) return null;
  const base = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  // 同样按北京时间解释"今天/昨天"，再换算成 UTC
  const cn = new Date(base.getTime() + 8 * 3600 * 1000);
  if (/^\s*(刚刚|现在)\s*$/.test(s)) return { iso: base.toISOString(), precision: 'second', approximated: true };
  const days = s.match(/^(\d{1,2})\s*天前$/);
  if (days) {
    const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() - Number(days[1]), 0, 0, 0) - 8 * 3600 * 1000);
    return { iso: d.toISOString(), precision: 'day', approximated: false };
  }
  if (/^今天/.test(s)) {
    const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate(), 0, 0, 0) - 8 * 3600 * 1000);
    return { iso: d.toISOString(), precision: 'day', approximated: false };
  }
  if (/^昨天/.test(s)) {
    const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() - 1, 0, 0, 0) - 8 * 3600 * 1000);
    return { iso: d.toISOString(), precision: 'day', approximated: false };
  }
  const hours = s.match(/^(\d{1,3})\s*小时前$/);
  if (hours) return { iso: new Date(base.getTime() - Number(hours[1]) * 3600 * 1000).toISOString(), precision: 'second', approximated: true };
  const mins = s.match(/^(\d{1,3})\s*分钟前$/);
  if (mins) return { iso: new Date(base.getTime() - Number(mins[1]) * 60 * 1000).toISOString(), precision: 'second', approximated: true };
  // 「7月26日」这种没有年份的写法：按北京时间当前年份补，跨年时回退一年
  const md = s.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
  if (md) {
    const month = Number(md[2]);
    const day = Number(md[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    const year = md[1] ? Number(md[1]) : cn.getUTCFullYear();
    let ms = Date.UTC(year, month - 1, day, 0, 0, 0) - 8 * 3600 * 1000;
    if (!md[1] && ms > base.getTime() + 31 * 86400 * 1000) ms = Date.UTC(year - 1, month - 1, day, 0, 0, 0) - 8 * 3600 * 1000;
    return { iso: new Date(ms).toISOString(), precision: 'day', approximated: !md[1] };
  }
  return null;
}

// ============================================================
// 单条广播解析
// ============================================================

function queryFirst(selectors, root) {
  if (!root || typeof root.querySelector !== 'function') return null;
  for (const sel of selectors) {
    try {
      const el = root.querySelector(sel);
      if (el) return el;
    } catch (_) {
      // 非法选择器（极端 DOM / jsdom 差异）不能让整条解析崩掉
    }
  }
  return null;
}

function queryAllFlat(selectors, root) {
  const out = [];
  if (!root || typeof root.querySelectorAll !== 'function') return out;
  for (const sel of selectors) {
    let list = [];
    try {
      list = Array.from(root.querySelectorAll(sel));
    } catch (_) {
      continue;
    }
    for (const el of list) if (!out.includes(el)) out.push(el);
  }
  return out;
}

function absUrl(href, baseUrl) {
  if (!href) return '';
  const s = String(href).trim();
  if (!s || s === '#' || /^(javascript|data):/i.test(s)) return '';
  try {
    return new URL(s, baseUrl || 'https://www.douban.com/').href;
  } catch (_) {
    return s;
  }
}

/** 豆瓣缩略图 → 原图（[E1] 同款 /small/ → /large/；拿不到就是原 URL） */
export function upgradeImageUrl(url) {
  const s = String(url || '');
  if (!s) return '';
  return s.replace(/\/(small|square|thumb|icon|medium)\//, '/large/');
}

/**
 * 取文本前剥掉与内容无关的子节点。
 * 两类：
 *   1. 豆瓣自己的元信息（活动标签、时间、操作按钮、评论计数）；
 *   2. **脚本与样式**——真机报告（2026-12-16）里日记正文混进了页面内联 JS，广播条目同样
 *      可能带（转播卡片里 douban 会塞初始化脚本）。textContent 不看标签，照单全收。
 */
const META_NODE_SELECTORS = ['.activity', '.reshared_by', '.created_at', '.lnk-time', 'time', '.actions', '.operate', '.share-status', '.lite-comment', 'script', 'style', 'noscript', 'template'];
function stripMetaNodes(el) {
  if (!el || typeof el.cloneNode !== 'function') return el ? String(el.textContent || '') : '';
  const clone = el.cloneNode(true);
  for (const sel of META_NODE_SELECTORS) {
    let list = [];
    try {
      list = Array.from(clone.querySelectorAll(sel));
    } catch (_) {
      continue;
    }
    for (const bad of list) {
      try {
        bad.parentNode && bad.parentNode.removeChild(bad);
      } catch (_) { /* 已经不在树上了，忽略 */ }
    }
  }
  return String(clone.textContent || '');
}

function readImages(root, baseUrl) {
  const seen = new Set();
  const images = [];
  for (const img of queryAllFlat(IMAGE_SELECTORS, root)) {
    const small = absUrl(img.getAttribute('src') || img.getAttribute('data-src') || img.getAttribute('data-original'), baseUrl);
    if (!small) continue;
    // 装饰图/头像不是内容：豆瓣头像是 /icon/ 或 people 下的 uXXXX.jpg
    if (/\/icon\//.test(small) || /u\d{4,}\.jpg/i.test(small)) continue;
    const key = small;
    if (seen.has(key)) continue;
    seen.add(key);
    images.push({ url: small, large: upgradeImageUrl(small), alt: normalizeText(img.getAttribute('alt') || '') });
  }
  return images;
}

function readVideos(root, baseUrl) {
  const videos = [];
  for (const el of queryAllFlat(VIDEO_SELECTORS, root)) {
    const url = absUrl(el.getAttribute('src') || el.getAttribute('href') || el.getAttribute('data-valuelink'), baseUrl);
    if (!url) continue;
    videos.push({ url, title: normalizeText(el.getAttribute('title') || el.textContent || '') });
  }
  return videos;
}

/** 正文里出现的外链（排除作者页/本条广播自己的 permalink） */
function readEmbeddedLinks(root, selfLink, baseUrl) {
  const out = [];
  const seen = new Set();
  if (!root || typeof root.querySelectorAll !== 'function') return out;
  let anchors = [];
  try {
    anchors = Array.from(root.querySelectorAll('a[href]'));
  } catch (_) {
    return out;
  }
  for (const a of anchors) {
    const href = absUrl(a.getAttribute('href'), baseUrl);
    if (!href || seen.has(href)) continue;
    if (selfLink && href === selfLink) continue;
    if (/\/people\/[^/]+\/?$/.test(href) && /lnk-people|user-name/.test(a.className || '')) continue;
    const text = normalizeText(a.textContent || a.getAttribute('title') || '');
    if (!text) continue;
    seen.add(href);
    out.push({ url: href, text });
  }
  return out.slice(0, 50);
}

function readCard(root, baseUrl) {
  const card = queryFirst(CARD_SELECTORS, root);
  if (!card) return null;
  const titleEl = queryFirst(['.title a', '.title', 'h3 a', 'a[href*="/subject/"]', 'a[href]'], card);
  const img = queryFirst(['img'], card);
  const summaryEl = queryFirst(['.card-summary', '.summary', '.desc', 'p'], card);
  const ratingEl = queryFirst(['.rating-stars', '[class*="rating"]'], card);
  const url = absUrl(titleEl && titleEl.getAttribute ? titleEl.getAttribute('href') : '', baseUrl);
  const title = normalizeText(titleEl ? titleEl.textContent : '');
  // 星级来自**可见文本**（豆瓣写「5星」「力荐」）；title 里的数字（如「力荐 10.0」）
  // 是条目总分，误读它会导出一个根本不存在的评分。
  const starsText = ratingEl ? normalizeText(ratingEl.textContent) : '';
  const starMatch = starsText.match(/([1-5])\s*星/);
  const ratingText = starMatch ? starMatch[1] : '';
  const stars = ratingText ? Number(ratingText) : null;
  if (!title && !url) return null;
  return {
    title,
    url,
    summary: summaryEl ? normalizeText(summaryEl.textContent) : '',
    cover: img ? absUrl(img.getAttribute('src'), baseUrl) : '',
    rating: Number.isFinite(stars) ? stars : null,
  };
}

function readActivity(root, atype, atypecn) {
  const el = queryFirst(['.activity', '.feed-aty-name', '.action-type'], root);
  const fromDom = el ? normalizeText(el.textContent) : '';
  const known = BROADCAST_ACTIVITY[atype];
  const label = normalizeText(atypecn) || fromDom || (known ? known.label : '');
  return {
    label: label || (atype ? atype : '广播'),
    kind: known ? known.kind : atype ? 'other' : 'text',
  };
}

/** 把纯文本正文转成 Markdown：只做安全的最小加工，不猜结构 */
function textToMarkdown(text) {
  const s = String(text || '');
  if (!s) return '';
  return s.replace(/\r\n?/g, '\n').trim();
}

/**
 * 解析一条广播。
 *
 * @param {Element} el 广播条目根节点（.status-wrapper / .status-item）
 * @param {{baseUrl?:string, index?:number, now?:Date}} [options]
 * @returns {object} 可 JSON 序列化的广播记录；单条字段缺失不会抛异常
 *   约定：subjectId === broadcastId（字符串），media === 'broadcast'，
 *   fetchStatus ∈ 'completed' | 'failed'，fetchError 为可读原因。
 */
export function parseBroadcastItem(el, options = {}) {
  const index = Number.isFinite(options.index) ? options.index : 0;
  const baseUrl = options.baseUrl || 'https://www.douban.com/';
  const errors = [];

  const attr = (name) => {
    try {
      return el && typeof el.getAttribute === 'function' ? el.getAttribute(name) || '' : '';
    } catch (_) {
      return '';
    }
  };

  const broadcastId = String(attr('data-sid') || (el && el.id ? String(el.id).replace(/^status-/, '') : '')).trim();

  // 正文区域：转发条的外层是按语，内层 .status-real-wrapper 才是原文（[E2]）
  const repostWrapper = queryFirst(RESHARE_WRAPPERS, el);
  const ownRoot = repostWrapper && repostWrapper !== el ? el : el;
  const originalRoot = repostWrapper && repostWrapper !== el ? repostWrapper : null;

  const bodyEl = queryFirst(BODY_SELECTORS, ownRoot);
  // .text 里通常混着 <span class="activity">说句话：</span>、<span class="reshared_by">转播了 X 的广播：</span>
  // 这些是"类型标签"而不是用户内容，已经单独放在 activityLabel 里；
  // 直接取 textContent 会让导出变成「说句话：说句话：正文」（Markdown/Word 里尤其明显）。
  let bodyText = bodyEl ? normalizeText(stripMetaNodes(bodyEl)) : '';
  // 兜底：有些类型（关注/加组）没有正文节点，只有活动说明
  if (!bodyText) {
    const fallback = queryFirst(['.mod .bd', '.mod', '.status-item'], ownRoot);
    if (fallback) bodyText = normalizeText(stripMetaNodes(fallback)).slice(0, 500);
  }

  const images = readImages(ownRoot, baseUrl);
  const videos = readVideos(ownRoot, baseUrl);

  const timeEl = queryFirst(TIME_SELECTORS, el);
  const time = parseBroadcastTime({
    text: timeEl ? normalizeText(timeEl.textContent) : '',
    title: timeEl ? timeEl.getAttribute('title') || '' : '',
    dataTime: timeEl ? timeEl.getAttribute('data-time') || '' : '',
  }, options.now || new Date());

  // permalink 在 .created_at **里面的 <a>** 上（豆瓣把绝对时间写在 span[title]、
  // 把链接写在子 a 上）。只读 span.href 会得到空串，后果有两个：
  // item.link 退化成拼出来的 URL（丢掉 ?_i= 参数），以及"本条自己的链接"
  // 被当成一条外部链接塞进 embeddedLinks。
  const linkAnchor =
    (typeof timeEl && timeEl) ? (queryFirst(['a[href]'], timeEl) || (timeEl.tagName === 'A' ? timeEl : null)) : null;
  const permalink = absUrl(linkAnchor ? linkAnchor.getAttribute('href') : '', baseUrl);
  const authorEl = queryFirst(AUTHOR_SELECTORS, ownRoot);
  const authorUrl = absUrl(authorEl && authorEl.getAttribute ? authorEl.getAttribute('href') : '', baseUrl);
  const author = authorEl ? normalizeText(authorEl.textContent) : '';

  const atype = attr('data-atype');
  const activity = readActivity(ownRoot, atype, attr('data-atypecn'));

  const card = readCard(ownRoot, baseUrl);
  const embeddedLinks = readEmbeddedLinks(ownRoot, permalink, baseUrl);

  // ---- 转发信息 ----
  let repost = null;
  if (originalRoot) {
    // 注意：不能用外层的 attr()（它绑的是整条广播的根节点），
    // 否则 origId 会等于自己的 data-sid，去重时把原文与自己当成同一条。
    const origId = (originalRoot.getAttribute && originalRoot.getAttribute('data-sid')) || '';
    const origBody = queryFirst(BODY_SELECTORS, originalRoot);
    const origAuthorEl = queryFirst(AUTHOR_SELECTORS, originalRoot);
    repost = {
      id: String(origId || '').trim(),
      author: origAuthorEl ? normalizeText(origAuthorEl.textContent) : '',
      authorUrl: origAuthorEl ? absUrl(origAuthorEl.getAttribute('href'), baseUrl) : '',
      text: origBody ? normalizeText(stripMetaNodes(origBody)) : '',
      images: readImages(originalRoot, baseUrl),
      card: readCard(originalRoot, baseUrl),
      link: (() => {
        const t = queryFirst(TIME_SELECTORS, originalRoot);
        const a = t ? (queryFirst(['a[href]'], t) || (t.tagName === 'A' ? t : null)) : null;
        const direct = a ? absUrl(a.getAttribute('href'), baseUrl) : '';
        const sid = String(origId || '').trim();
        // 原文节点里常常没有 permalink（列表页只给外层的时间），
        // 但豆瓣状态有稳定的 /status/<id>/ 直链，能拼就拼，别留空。
        return direct || (sid ? `https://www.douban.com/status/${sid}/` : '');
      })(),
    };
  }

  const stats = {};
  const likeEl = queryFirst(['.like-count', '[class*="like"] .count', '.share-count'], el);
  if (likeEl) {
    const n = Number(normalizeText(likeEl.textContent).replace(/\D/g, ''));
    if (Number.isFinite(n)) stats.likes = n;
  }
  const commentEl = queryFirst(['.comment-count', '[data-count]'], el);
  if (commentEl) {
    const n = Number((commentEl.getAttribute('data-count') || normalizeText(commentEl.textContent)).replace(/\D/g, ''));
    if (Number.isFinite(n)) stats.comments = n;
  }

  // ---- 内容摘要（title 字段）----
  // 广播没有"标题"概念，但导出表格里必须有一列能认人：
  // 优先正文首行（截断），其次卡片标题，最后活动名 + 时间。
  const placeholderEl = queryFirst(['.unavailable', '.deleted', '.status-unavailable'], el);
  const collapsed = placeholderEl ? normalizeText(placeholderEl.textContent) : '';
  const isEmptyShell = !bodyText && !images.length && !videos.length && !card && !repost;
  // 已删除/不可见的广播：占位文案（"该条广播已被删除…"）**不能**当成用户的广播内容
  // 写进 title/body，否则导出文件里会混进豆瓣的系统文案，看起来像是我自己写的。
  const titleSource = collapsed ? { bodyText: '', card: null, activity, time } : { bodyText, card, activity, time };
  const title = buildBroadcastTitle(titleSource);

  if (!broadcastId) errors.push('缺少 data-sid（无法去重）');
  if (!time.iso) errors.push(time.error || '无法确定发布时间');

  // 已删除/不可见判定见上面 collapsed（提前到 title 计算之前，避免系统文案冒充内容）

  const item = {
    media: 'broadcast',
    mediaType: 'broadcast',
    subjectId: broadcastId || `broadcast-${index}`,
    broadcastId: broadcastId || '',
    title,
    bodyText,
    bodyMarkdown: textToMarkdown(bodyText),
    activity: atype,
    activityLabel: activity.label,
    activityKind: activity.kind,
    author,
    authorUrl,
    publishedAt: time.iso,
    publishedAtRaw: time.raw,
    publishedAtSource: time.source,
    publishedAtPrecision: time.precision,
    link: permalink || (broadcastId ? `https://www.douban.com/status/${broadcastId}/` : ''),
    images,
    videos,
    embeddedLinks,
    repost,
    subjectRef: card
      ? { title: card.title, url: card.url, rating: card.rating, cover: card.cover, summary: card.summary }
      : null,
    stats,
    fetchStatus: collapsed || isEmptyShell ? 'failed' : 'completed',
    fetchError: collapsed ? `内容已删除或不可见：${collapsed}` : (isEmptyShell ? '该条广播没有可提取的内容（可能是已删除/仅权限可见）' : ''),
  };
  if (collapsed) {
    item.visibility = 'deleted';
    item.bodyText = '';
    item.bodyMarkdown = '';
    item.images = [];
  } else if (isEmptyShell) {
    item.visibility = 'empty';
  }
  if (errors.length) item.parseNotes = errors;
  return item;
}

export function buildBroadcastTitle({ bodyText, card, activity, time }) {
  const firstLine = normalizeText(String(bodyText || '').split('\n')[0]);
  if (firstLine) return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
  if (card && card.title) return normalizeText(card.title);
  const stamp = (time && (time.raw || time.iso)) || '';
  return normalizeText(`${(activity && activity.label) || '广播'} ${stamp}`.trim()) || '（无内容广播）';
}

// ============================================================
// 列表页解析
// ============================================================

/**
 * 判断一个页面是不是"真的广播列表"。
 *
 * 必须区分三种失败，否则用户会把登录墙当成"我没有广播"：
 *   BLOCKED            被登录/验证/限流页挡住（可恢复：登录后再来）
 *   STRUCTURE_MISMATCH 页面正常但找不到条目容器（豆瓣改版或走错页面）
 *   EMPTY              结构在、条目为 0（账号确实没有广播）
 *
 * @param {Document} doc
 * @returns {{status:string, container:Element|null, reason:string}}
 */
export function detectBroadcastListPage(doc) {
  const result = { status: PARSE_STATUS.OK, container: null, reason: '' };
  if (!doc || !doc.body || typeof doc.querySelector !== 'function') {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: '没有 document.body' };
  }
  const text = String(doc.body.textContent || '');
  // 登录墙/验证码特征（与 note-parser 的 isBlockedResponse 同一思路，但广播页
  // 未登录时是"跳到登录页"，正文里出现的是账号密码表单而不是 .stream-items）
  if (/请输入验证码|安全验证|请重新登录/.test(text) && !findBroadcastItems(doc).length) {
    return { status: PARSE_STATUS.BLOCKED, container: null, reason: '页面要求登录/安全验证' };
  }
  if (/找不到.*(页面|内容)|404|页面不存在/i.test(text.slice(0, 400)) && !findBroadcastItems(doc).length) {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: '页面不存在或已迁移' };
  }
  let container = null;
  for (const sel of BROADCAST_LIST_CONTAINER_SELECTORS) {
    try {
      container = doc.querySelector(sel);
      if (container) break;
    } catch (_) { /* 继续试下一个候选 */ }
  }
  const items = findBroadcastItems(doc);
  if (!container && !items.length) {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: '找不到 .stream-items 或任何带 data-sid 的条目' };
  }
  result.container = container;
  return result;
}

export function findBroadcastItems(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  for (const sel of BROADCAST_ITEM_SELECTORS) {
    let list = [];
    try {
      list = Array.from(root.querySelectorAll(sel));
    } catch (_) {
      continue;
    }
    if (list.length) return list;
  }
  // 最后兜底：任何带 data-sid 的元素（豆瓣换 class 名时不至于全线失效）
  try {
    return Array.from(root.querySelectorAll('[data-sid]'));
  } catch (_) {
    return [];
  }
}

/**
 * 解析广播列表页。
 *
 * @param {Document} doc 已加载的列表页 document
 * @param {{baseUrl?:string, mode?:string, now?:Date}} [options]
 * @returns {{items:object[], status:string, reason:string, duplicateIds:string[],
 *            withoutId:number, blocked:boolean, structureMismatch:boolean}}
 *   items 已按出现顺序去重（同一 data-sid 只留第一条：翻页边界重叠时
 *   豆瓣会重复给出条目，不去重会让导出行数虚高、断点存档也被污染）。
 */
export function parseBroadcastItems(doc, options = {}) {
  const detected = detectBroadcastListPage(doc);
  const out = {
    items: [],
    status: detected.status,
    reason: detected.reason,
    duplicateIds: [],
    withoutId: 0,
    blocked: detected.status === PARSE_STATUS.BLOCKED,
    structureMismatch: detected.status === PARSE_STATUS.STRUCTURE_MISMATCH,
  };
  if (detected.status !== PARSE_STATUS.OK) return out;

  const baseUrl = options.baseUrl || (doc && doc.location ? doc.location.href : 'https://www.douban.com/');
  const seen = new Set();
  const nodes = findBroadcastItems(doc);
  nodes.forEach((el, index) => {
    let item;
    try {
      item = parseBroadcastItem(el, { baseUrl, index, now: options.now });
    } catch (error) {
      // 单条崩掉不能带走整页（用户已经等了一轮抓取）
      out.items.push({
        media: 'broadcast',
        mediaType: 'broadcast',
        subjectId: `broadcast-broken-${index}`,
        broadcastId: '',
        title: `（解析失败的条目 #${index + 1}）`,
        bodyText: '',
        bodyMarkdown: '',
        publishedAt: null,
        publishedAtRaw: '',
        link: '',
        images: [],
        videos: [],
        embeddedLinks: [],
        repost: null,
        fetchStatus: 'failed',
        fetchError: `解析异常：${String((error && error.message) || error)}`,
      });
      return;
    }
    if (!item.broadcastId) {
      out.withoutId += 1;
      out.items.push(item);
      return;
    }
    if (seen.has(item.broadcastId)) {
      out.duplicateIds.push(item.broadcastId);
      return;
    }
    seen.add(item.broadcastId);
    out.items.push(item);
  });
  return out;
}

/**
 * 广播的稳定去重键（与 state.mjs 的 itemStateKey 语义对齐）。
 * @returns {string}
 */
export function broadcastStateKey(item) {
  if (!item || typeof item !== 'object') return '';
  const id = String(item.broadcastId || item.subjectId || '').trim();
  return id ? `broadcast:${id}` : `broadcast:link:${String(item.link || item.title || '')}`;
}

/** 广播的详情页 URL（本模块只负责拼，不请求 —— 网络在 userscript 入口层） */
export function broadcastDetailUrl(item) {
  const link = String((item && item.link) || '');
  if (link) return link;
  const id = String((item && item.broadcastId) || '');
  return id ? `https://www.douban.com/status/${id}/` : '';
}
