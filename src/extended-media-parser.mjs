// 扩展品类解析与多格式导出模块（Issue #31：长评正文、游戏、舞台剧/剧集）
// 纯 ES Module，零浏览器全局依赖，可直接在 Node + jsdom 中进行完备单元测试，
// 并与全量备份 zip、离线 HTML 画廊及统计引擎无缝衔接。

import { escapeCsvValue } from './export-pure.mjs';
import {
  PARSE_STATUS,
  elementToMarkdown,
  isBlockedResponse,
  normalizeFileBaseName,
  normalizeText,
  visibleText,
  withoutNonContentNodes,
  yamlSerializeArray,
  yamlSerializeString,
} from './note-parser.mjs';
import { buildMultiSheetXlsx } from './xlsx-builder.mjs';
import { createZip, utf8Bytes } from './zip-builder.mjs';

export const EXTENDED_MEDIA_TYPES = Object.freeze({
  REVIEW: 'review',
  GAME: 'game',
  DRAMA: 'drama',
});

export const EXTENDED_STATUS_LABELS = Object.freeze({
  game: Object.freeze({ collect: '玩过', do: '在玩', wish: '想玩' }),
  drama: Object.freeze({ collect: '看过', do: '在看', wish: '想看' }),
});

export const EXTENDED_TASK_DEFS = Object.freeze([
  Object.freeze({ key: 'review', media: 'review', mode: 'all', label: '长评（书评/影评/乐评）', path: 'reviews', action: '' }),
  Object.freeze({ key: 'game-collect', media: 'game', mode: 'collect', label: '玩过的游戏', path: 'games', action: 'collect' }),
  Object.freeze({ key: 'game-do', media: 'game', mode: 'do', label: '在玩的游戏', path: 'games', action: 'do' }),
  Object.freeze({ key: 'game-wish', media: 'game', mode: 'wish', label: '想玩的游戏', path: 'games', action: 'wish' }),
  Object.freeze({ key: 'drama-collect', media: 'drama', mode: 'collect', label: '看过的舞台剧', path: 'drama', action: 'collect' }),
  Object.freeze({ key: 'drama-do', media: 'drama', mode: 'do', label: '在看的舞台剧', path: 'drama', action: 'do' }),
  Object.freeze({ key: 'drama-wish', media: 'drama', mode: 'wish', label: '想看的舞台剧', path: 'drama', action: 'wish' }),
]);

const UTF8_BOM = '\uFEFF';

function toStr(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function cleanText(raw) {
  return normalizeText(toStr(raw));
}

function normalizeIsoDate(raw) {
  const s = toStr(raw);
  if (!s) return '';
  const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    }
  }
  const ym = s.match(/(\d{4})[-/.年](\d{1,2})/);
  if (ym) {
    const y = Number(ym[1]);
    const mo = Number(ym[2]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }
  return s;
}

function parseRatingFromNode(node) {
  if (!node || typeof node.querySelectorAll !== 'function') return '';
  const candidates = node.querySelectorAll('[class*="allstar"], [class*="rating"]');
  for (const starEl of candidates) {
    const cls = String(starEl.className || '');
    const mAll = cls.match(/allstar([1-5])0\b/);
    if (mAll) return Number(mAll[1]);
    const mRat = cls.match(/rating([1-5])-t\b/);
    if (mRat) return Number(mRat[1]);
  }
  return '';
}

function parseTagsFromNode(node) {
  if (!node || typeof node.querySelector !== 'function') return [];
  const tags = [];
  const seen = new Set();
  const addTag = (raw) => {
    const t = cleanText(raw).replace(/^标签[:：]\s*/, '').replace(/^#+/, '').trim();
    if (!t || seen.has(t)) return;
    seen.add(t);
    tags.push(t);
  };
  const tagEl = node.querySelector('.tags, .tag-list');
  if (tagEl) {
    const text = cleanText(tagEl.textContent || '').replace(/^标签[:：]\s*/, '');
    for (const part of text.split(/[\s,，、/]+/)) {
      addTag(part);
    }
  }
  return tags;
}

function parseVisibilityFromNode(node) {
  if (!node || typeof node.querySelector !== 'function') return 'public';
  const privBadge = node.querySelector('.private, .only-self, .lock-icon, [data-visibility="private"]');
  if (privBadge) return 'private';
  const metaEls = node.querySelectorAll('.date, .status, .meta, .info-meta, header');
  for (const el of metaEls) {
    const txt = cleanText(el.textContent || '');
    if (/仅自己可见/.test(txt)) return 'private';
  }
  return 'public';
}

function parseCountNumber(raw) {
  const m = toStr(raw).match(/(\d+)/);
  return m ? Number(m[1]) : 0;
}

function inferSubjectMediaFromUrl(url) {
  const s = toStr(url).toLowerCase();
  if (s.includes('book.douban.com')) return { code: 'book', label: '书评' };
  if (s.includes('movie.douban.com')) return { code: 'movie', label: '影评' };
  if (s.includes('music.douban.com')) return { code: 'music', label: '乐评' };
  if (s.includes('/game/')) return { code: 'game', label: '游戏评论' };
  if (s.includes('/drama/')) return { code: 'drama', label: '剧评' };
  return { code: 'other', label: '评论' };
}

function parseInfoKeyValues(infoNode) {
  const map = new Map();
  if (!infoNode) return map;
  const clone = withoutNonContentNodes(infoNode);
  if (!clone) return map;
  const dts = typeof clone.querySelectorAll === 'function' ? Array.from(clone.querySelectorAll('dt')) : [];
  if (dts.length) {
    for (const dt of dts) {
      const dd = dt.nextElementSibling;
      if (!dd || dd.tagName.toLowerCase() !== 'dd') continue;
      const key = cleanText(dt.textContent || '').replace(/[:：]\s*$/, '').trim();
      const val = cleanText(dd.textContent || '');
      if (key && val) {
        map.set(key, map.has(key) ? `${map.get(key)} / ${val}` : val);
      }
    }
    if (map.size) return map;
  }
  const rawHtml = String(clone.innerHTML || '');
  const lines = rawHtml
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|dd)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .split('\n');
  for (const line of lines) {
    const cleaned = cleanText(line);
    const idx = cleaned.search(/[:：]/);
    if (idx <= 0) continue;
    const key = cleaned.slice(0, idx).trim();
    const val = cleaned.slice(idx + 1).trim();
    if (key && val) {
      map.set(key, map.has(key) ? `${map.get(key)} / ${val}` : val);
    }
  }
  return map;
}

/**
 * 为指定豆瓣用户构建扩展品类抓取任务列表（长评 / 游戏 / 舞台剧）。
 * @param {string} peopleId
 * @param {{ includeReviews?: boolean, includeGames?: boolean, includeDramas?: boolean }} [options]
 */
export function buildExtendedMediaTasks(peopleId, options = {}) {
  const pid = toStr(peopleId);
  if (!pid) {
    throw new Error('缺少豆瓣用户标识 peopleId，无法构建扩展品类任务');
  }
  const incReviews = options.includeReviews !== false;
  const incGames = options.includeGames !== false;
  const incDramas = options.includeDramas !== false;
  const encodedId = encodeURIComponent(pid);

  const tasks = [];
  for (const def of EXTENDED_TASK_DEFS) {
    if (def.media === 'review' && !incReviews) continue;
    if (def.media === 'game' && !incGames) continue;
    if (def.media === 'drama' && !incDramas) continue;
    const query = def.action ? `?action=${encodeURIComponent(def.action)}` : '';
    const url = `https://www.douban.com/people/${encodedId}/${def.path}${query}`;
    tasks.push({
      key: def.key,
      media: def.media,
      mode: def.mode,
      label: def.label,
      url,
      status: 'pending',
      pages: 0,
      items: 0,
    });
  }
  return tasks;
}

/**
 * 提取扩展品类列表页的下一页链接，严格限制同源与同用户，防止越域或死循环。
 */
export function extractExtendedNextPageUrl(doc, currentUrl, peopleId) {
  if (!doc || typeof doc.querySelector !== 'function' || !currentUrl) return '';
  const nextLink = doc.querySelector('.paginator .next a[href], a[rel="next"][href]');
  if (!nextLink) return '';
  const rawHref = toStr(nextLink.getAttribute('href'));
  if (!rawHref) return '';
  try {
    const base = new URL(currentUrl);
    const resolved = new URL(rawHref, base);
    if (resolved.origin !== base.origin) return '';
    if (resolved.href === base.href) return '';
    if (peopleId && !resolved.pathname.includes(`/people/${encodeURIComponent(peopleId)}/`)) {
      if (!resolved.pathname.includes(`/people/${peopleId}/`)) return '';
    }
    return resolved.href;
  } catch (_) {
    return '';
  }
}

// ============================================================================
// 一、长评解析（/people/<id>/reviews & /review/<id>/）
// ============================================================================

/**
 * 解析豆瓣个人长评列表页。
 */
export function parseReviewListPage(doc, options = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: 'invalid document' };
  }
  if (isBlockedResponse(doc)) {
    return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: '', reason: '需要登录或触发豆瓣验证' };
  }

  const container = doc.querySelector('.review-list, #content .article .main-review-list, #reviews, .tlst');
  const cards = Array.from(doc.querySelectorAll('.review-list .review-item, .main.review-item, .tlst'));

  if (!cards.length) {
    if (container) {
      return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: '', reason: '长评列表为空' };
    }
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: '未识别到长评列表容器' };
  }

  const items = [];
  const seen = new Set();

  for (const card of cards) {
    const reviewLink = card.querySelector('h2 a[href*="/review/"], .title a[href*="/review/"], a[href*="/review/"]');
    const reviewHref = toStr(reviewLink && reviewLink.getAttribute('href'));
    const idMatch = reviewHref.match(/\/review\/(\d+)/);
    const subjectId = idMatch ? idMatch[1] : toStr(card.getAttribute('data-cid') || card.getAttribute('id')).replace(/\D+/g, '');
    if (!subjectId || seen.has(subjectId)) continue;
    seen.add(subjectId);

    const url = reviewHref
      ? (reviewHref.startsWith('http') ? reviewHref : `https://www.douban.com${reviewHref.startsWith('/') ? '' : '/'}${reviewHref}`)
      : `https://www.douban.com/review/${subjectId}/`;
    const title = cleanText(reviewLink ? reviewLink.textContent : '') || `长评 ${subjectId}`;

    const subjectLink = card.querySelector('.subject-img, a[href*="/subject/"], a[href*="/game/"], a[href*="/drama/"]');
    const subjectUrl = toStr(subjectLink && subjectLink.getAttribute('href'));
    const subjectImg = card.querySelector('.subject-img img, img.subject-cover');
    const subjectTitle = cleanText(
      (subjectLink && (subjectLink.getAttribute('title') || subjectLink.textContent))
      || (subjectImg && subjectImg.getAttribute('alt'))
      || ''
    );
    const subjectMediaInfo = inferSubjectMediaFromUrl(subjectUrl || url);

    const dateEl = card.querySelector('.main-meta, .date, .pubtime');
    const publishedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ''));
    const myRating = parseRatingFromNode(card);

    const shortEl = card.querySelector('.short-content, .review-short, .clst');
    const summary = shortEl
      ? cleanText(visibleText(shortEl)).replace(/\s*\(展开\)\s*$/, '').replace(/\s*这篇[书影乐]评可能有剧透\s*/g, '')
      : '';
    const hasSpoiler = Boolean(card.querySelector('.spoiler-tip')) || /可能有剧透/.test(cleanText(card.textContent || ''));

    const usefulEl = card.querySelector('.action-btn.up span, .useful_count');
    const replyEl = card.querySelector('.reply, a[href*="#comments"]');
    const cover = toStr(subjectImg && subjectImg.getAttribute('src'));
    const visibility = parseVisibilityFromNode(card);

    items.push({
      media: EXTENDED_MEDIA_TYPES.REVIEW,
      mediaType: EXTENDED_MEDIA_TYPES.REVIEW,
      subjectId,
      title,
      url,
      subjectTitle,
      subjectUrl,
      subjectMedia: subjectMediaInfo.code,
      subjectMediaLabel: subjectMediaInfo.label,
      myRating,
      publishedAt,
      markedAt: publishedAt,
      summary,
      bodyMarkdown: '',
      bodyText: '',
      usefulCount: parseCountNumber(usefulEl ? usefulEl.textContent : ''),
      replyCount: parseCountNumber(replyEl ? replyEl.textContent : ''),
      hasSpoiler,
      cover,
      visibility,
      images: [],
      fetchStatus: 'pending',
    });
  }

  const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || '', options.peopleId || '');
  return {
    status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
    items,
    nextUrl,
    reason: '',
  };
}

/**
 * 解析豆瓣单篇长评详情页（/review/<id>/），提取完整正文 Markdown 与内嵌图片。
 */
export function parseReviewDetailPage(doc, baseItem = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    throw new Error('长评详情页 DOM 无效');
  }
  if (isBlockedResponse(doc)) {
    throw new Error('长评详情页触发登录或验证码拦截');
  }

  const titleEl = doc.querySelector('h1 span[property="v:summary"], #content h1, .article h1');
  const bodyEl = doc.querySelector('.review-content, #link-report .review-content, #link-report [property="v:description"]');
  if (!bodyEl) {
    throw new Error('未找到长评正文容器（页面结构可能变更）');
  }

  const title = cleanText(titleEl ? titleEl.textContent : '') || toStr(baseItem.title);
  if (!title) {
    throw new Error('长评标题缺失');
  }

  const bodyMarkdown = elementToMarkdown(bodyEl);
  const bodyText = cleanText(visibleText(bodyEl));
  const images = Array.from(bodyEl.querySelectorAll('img[src]'))
    .map((img) => ({
      src: toStr(img.getAttribute('src')),
      alt: cleanText(img.getAttribute('alt') || ''),
    }))
    .filter((img) => /^https?:\/\//i.test(img.src));

  const dateEl = doc.querySelector('.main-meta[content], .main-meta, [property="v:dtreviewed"]');
  const publishedAt = normalizeIsoDate(
    toStr(dateEl && (dateEl.getAttribute('content') || dateEl.textContent))
  ) || toStr(baseItem.publishedAt);

  const myRating = parseRatingFromNode(doc.querySelector('.main-hd, header') || doc) || baseItem.myRating || '';
  const hasSpoiler = Boolean(doc.querySelector('.main-title-tip, .spoiler-tip')) || Boolean(baseItem.hasSpoiler);
  const subjectLink = doc.querySelector('.main-hd a[href*="/subject/"], .side-back a[href*="/subject/"], .subject-title a');
  const subjectUrl = toStr(subjectLink && subjectLink.getAttribute('href')) || toStr(baseItem.subjectUrl);
  const subjectTitle = cleanText(subjectLink ? subjectLink.textContent : '') || toStr(baseItem.subjectTitle);
  const subjectMediaInfo = inferSubjectMediaFromUrl(subjectUrl || baseItem.url);
  const usefulEl = doc.querySelector('.main-panel-useful .useful_count, button[class*="useful"] span');

  return {
    ...baseItem,
    media: EXTENDED_MEDIA_TYPES.REVIEW,
    mediaType: EXTENDED_MEDIA_TYPES.REVIEW,
    title,
    subjectTitle,
    subjectUrl,
    subjectMedia: subjectMediaInfo.code,
    subjectMediaLabel: subjectMediaInfo.label,
    myRating,
    publishedAt,
    markedAt: publishedAt,
    bodyMarkdown,
    bodyText,
    images,
    hasSpoiler,
    usefulCount: usefulEl ? parseCountNumber(usefulEl.textContent) : (baseItem.usefulCount || 0),
    fetchStatus: 'completed',
    fetchError: '',
  };
}

// ============================================================================
// 二、游戏解析（/people/<id>/games & /game/<id>/）
// ============================================================================

/**
 * 解析豆瓣个人游戏列表页（玩过 / 在玩 / 想玩）。
 */
export function parseGameListPage(doc, options = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: 'invalid document' };
  }
  if (isBlockedResponse(doc)) {
    return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: '', reason: '需要登录或触发豆瓣验证' };
  }

  const container = doc.querySelector('.game-list, .common-list, #content .article');
  const cards = Array.from(doc.querySelectorAll('.game-list .common-item, .game-item, .common-list .common-item'));
  if (!cards.length) {
    if (container && doc.querySelector('.game-list, .common-list')) {
      return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: '', reason: '游戏列表为空' };
    }
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: '未识别到游戏列表容器' };
  }

  const mode = toStr(options.mode || 'collect').toLowerCase();
  const statusLabel = EXTENDED_STATUS_LABELS.game[mode] || '玩过';
  const items = [];
  const seen = new Set();

  for (const card of cards) {
    const link = card.querySelector('.title a[href*="/game/"], a[href*="/game/"]');
    const href = toStr(link && link.getAttribute('href'));
    const idMatch = href.match(/\/game\/(\d+)/);
    const subjectId = idMatch ? idMatch[1] : '';
    if (!subjectId || seen.has(subjectId)) continue;
    seen.add(subjectId);

    const url = href.startsWith('http') ? href : `https://www.douban.com${href.startsWith('/') ? '' : '/'}${href}`;
    const title = cleanText(link ? link.textContent : '') || `游戏 ${subjectId}`;
    const img = card.querySelector('img[src]');
    const cover = toStr(img && img.getAttribute('src'));

    const descEl = card.querySelector('.desc, .meta-desc');
    const descText = cleanText(descEl ? descEl.textContent : '');
    const descParts = descText ? descText.split(/\s*\/\s*/).filter(Boolean) : [];
    const releaseDate = descParts.find((p) => /\d{4}-\d{2}-\d{2}|\d{4}年|\b(19|20)\d{2}\b/.test(p)) || '';
    const platforms = descParts.filter((p) => p !== releaseDate && /PC|PS\d|Switch|Xbox|iOS|Android|Steam|Mac|Linux|3DS|Vita|Wii|GBA/i.test(p));
    const genres = descParts.filter((p) => p !== releaseDate && !platforms.includes(p));

    const dateEl = card.querySelector('.rating-info .date, .date');
    const markedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ''));
    const myRating = parseRatingFromNode(card);
    const commentEl = card.querySelector('.comment, .user-comment, p.quote');
    const comment = commentEl ? cleanText(visibleText(commentEl)) : '';
    const tags = parseTagsFromNode(card);
    const visibility = parseVisibilityFromNode(card);

    items.push({
      media: EXTENDED_MEDIA_TYPES.GAME,
      mediaType: EXTENDED_MEDIA_TYPES.GAME,
      subjectId,
      title,
      url,
      cover,
      collectionStatus: statusLabel,
      status: statusLabel,
      mode,
      myRating,
      doubanRating: '',
      markedAt,
      releaseDate,
      platforms: platforms.join(' / '),
      genres: genres.join(' / '),
      developer: '',
      publisher: '',
      aliases: '',
      summary: '',
      comment,
      tags,
      visibility,
      fetchStatus: 'pending',
    });
  }

  const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || '', options.peopleId || '');
  return {
    status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
    items,
    nextUrl,
    reason: '',
  };
}

/**
 * 解析豆瓣游戏详情页（/game/<id>/）。
 */
export function parseGameDetailPage(doc, baseItem = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    throw new Error('游戏详情页 DOM 无效');
  }
  if (isBlockedResponse(doc)) {
    throw new Error('游戏详情页触发登录或验证码拦截');
  }

  const titleEl = doc.querySelector('#content h1, .game-title h1, h1');
  const title = cleanText(titleEl ? titleEl.textContent : '') || toStr(baseItem.title);
  if (!title) {
    throw new Error('游戏标题缺失');
  }

  const infoNode = doc.querySelector('.game-attr, #info, dl.game-attr');
  const kv = parseInfoKeyValues(infoNode);
  const ratingEl = doc.querySelector('.rating_num, strong.ll.rating_num');
  const ratingPeopleEl = doc.querySelector('.rating_people span, .rating_sum a span');
  const summaryEl = doc.querySelector('.mod.item-desc p, #link-report, .game-desc');
  const coverEl = doc.querySelector('.pic img, #mainpic img');

  return {
    ...baseItem,
    media: EXTENDED_MEDIA_TYPES.GAME,
    mediaType: EXTENDED_MEDIA_TYPES.GAME,
    title,
    platforms: kv.get('平台') || toStr(baseItem.platforms),
    genres: kv.get('类型') || toStr(baseItem.genres),
    developer: kv.get('开发商') || kv.get('制作') || toStr(baseItem.developer),
    publisher: kv.get('发行商') || kv.get('发行') || toStr(baseItem.publisher),
    releaseDate: normalizeIsoDate(kv.get('发行日期') || kv.get('发售日期') || toStr(baseItem.releaseDate)),
    aliases: kv.get('别名') || toStr(baseItem.aliases),
    doubanRating: cleanText(ratingEl ? ratingEl.textContent : '') || toStr(baseItem.doubanRating),
    ratingCount: parseCountNumber(ratingPeopleEl ? ratingPeopleEl.textContent : '') || baseItem.ratingCount || 0,
    summary: summaryEl ? cleanText(visibleText(summaryEl)) : toStr(baseItem.summary),
    cover: toStr(coverEl && coverEl.getAttribute('src')) || toStr(baseItem.cover),
    fetchStatus: 'completed',
    fetchError: '',
  };
}

// ============================================================================
// 三、舞台剧解析（/people/<id>/drama & /location/drama/<id>/）
// ============================================================================

/**
 * 解析豆瓣个人舞台剧列表页（看过 / 在看 / 想看）。
 */
export function parseDramaListPage(doc, options = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: 'invalid document' };
  }
  if (isBlockedResponse(doc)) {
    return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: '', reason: '需要登录或触发豆瓣验证' };
  }

  const container = doc.querySelector('.drama-list, .grid-view, .common-list');
  const cards = Array.from(doc.querySelectorAll('.drama-list .item, .grid-view .item, .drama-item, .common-list .common-item'));
  if (!cards.length) {
    if (container) {
      return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: '', reason: '舞台剧列表为空' };
    }
    return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: '', reason: '未识别到舞台剧列表容器' };
  }

  const mode = toStr(options.mode || 'collect').toLowerCase();
  const statusLabel = EXTENDED_STATUS_LABELS.drama[mode] || '看过';
  const items = [];
  const seen = new Set();

  for (const card of cards) {
    const link = card.querySelector('.title a[href*="/drama/"], a[href*="/location/drama/"], a[href*="/drama/"]');
    const href = toStr(link && link.getAttribute('href'));
    const idMatch = href.match(/\/drama\/(\d+)/);
    const subjectId = idMatch ? idMatch[1] : '';
    if (!subjectId || seen.has(subjectId)) continue;
    seen.add(subjectId);

    const url = href.startsWith('http') ? href : `https://www.douban.com${href.startsWith('/') ? '' : '/'}${href}`;
    const title = cleanText(link ? link.textContent : '') || `舞台剧 ${subjectId}`;
    const img = card.querySelector('img[src]');
    const cover = toStr(img && img.getAttribute('src'));
    const introEl = card.querySelector('.intro, .desc');
    const introText = cleanText(introEl ? introEl.textContent : '');
    const dateEl = card.querySelector('.date');
    const markedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ''));
    const myRating = parseRatingFromNode(card);
    const commentEl = card.querySelector('.comment, .user-comment');
    const comment = commentEl ? cleanText(visibleText(commentEl)) : '';
    const tags = parseTagsFromNode(card);
    const visibility = parseVisibilityFromNode(card);

    items.push({
      media: EXTENDED_MEDIA_TYPES.DRAMA,
      mediaType: EXTENDED_MEDIA_TYPES.DRAMA,
      subjectId,
      title,
      url,
      cover,
      collectionStatus: statusLabel,
      status: statusLabel,
      mode,
      myRating,
      doubanRating: '',
      markedAt,
      director: '',
      writer: '',
      actors: '',
      troupe: '',
      venue: '',
      genres: introText,
      premiereDate: '',
      duration: '',
      summary: '',
      comment,
      tags,
      visibility,
      fetchStatus: 'pending',
    });
  }

  const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || '', options.peopleId || '');
  return {
    status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
    items,
    nextUrl,
    reason: '',
  };
}

/**
 * 解析豆瓣舞台剧详情页（/location/drama/<id>/）。
 */
export function parseDramaDetailPage(doc, baseItem = {}) {
  if (!doc || typeof doc.querySelector !== 'function') {
    throw new Error('舞台剧详情页 DOM 无效');
  }
  if (isBlockedResponse(doc)) {
    throw new Error('舞台剧详情页触发登录或验证码拦截');
  }

  const titleEl = doc.querySelector('.drama-info h1, #content h1, h1');
  const title = cleanText(titleEl ? titleEl.textContent : '') || toStr(baseItem.title);
  if (!title) {
    throw new Error('舞台剧标题缺失');
  }

  const infoNode = doc.querySelector('.drama-info .meta, #info, .drama-meta');
  const kv = parseInfoKeyValues(infoNode);
  const ratingEl = doc.querySelector('.rating_num, strong.ll.rating_num');
  const ratingPeopleEl = doc.querySelector('.rating_people span, .rating_sum a span');
  const summaryEl = doc.querySelector('#link-report, .drama-desc, .related-info .indent');
  const coverEl = doc.querySelector('.pic img, #mainpic img');

  return {
    ...baseItem,
    media: EXTENDED_MEDIA_TYPES.DRAMA,
    mediaType: EXTENDED_MEDIA_TYPES.DRAMA,
    title,
    director: kv.get('导演') || toStr(baseItem.director),
    writer: kv.get('编剧') || toStr(baseItem.writer),
    actors: kv.get('主演') || kv.get('演员') || toStr(baseItem.actors),
    troupe: kv.get('出品方') || kv.get('剧团') || kv.get('制作') || toStr(baseItem.troupe),
    venue: kv.get('演出场馆') || kv.get('剧场') || toStr(baseItem.venue),
    genres: kv.get('类型') || toStr(baseItem.genres),
    premiereDate: normalizeIsoDate(kv.get('首演日期') || kv.get('演出时间') || toStr(baseItem.premiereDate)),
    duration: kv.get('时长') || kv.get('演出时长') || toStr(baseItem.duration),
    doubanRating: cleanText(ratingEl ? ratingEl.textContent : '') || toStr(baseItem.doubanRating),
    ratingCount: parseCountNumber(ratingPeopleEl ? ratingPeopleEl.textContent : '') || baseItem.ratingCount || 0,
    summary: summaryEl ? cleanText(visibleText(summaryEl)) : toStr(baseItem.summary),
    cover: toStr(coverEl && coverEl.getAttribute('src')) || toStr(baseItem.cover),
    fetchStatus: 'completed',
    fetchError: '',
  };
}

// ============================================================================
// 四、扩展品类独立导出（CSV / Multi-Sheet XLSX / Obsidian Markdown + .base）
// ============================================================================

export const EXTENDED_CSV_SCHEMAS = Object.freeze({
  review: Object.freeze([
    { key: 'title', label: '长评标题' },
    { key: 'subjectTitle', label: '关联条目' },
    { key: 'subjectMediaLabel', label: '分类' },
    { key: 'myRating', label: '我的评分' },
    { key: 'publishedAt', label: '发布时间' },
    { key: 'usefulCount', label: '有用数' },
    { key: 'replyCount', label: '回应数' },
    { key: 'hasSpoiler', label: '含剧透' },
    { key: 'visibility', label: '可见性' },
    { key: 'summary', label: '摘要' },
    { key: 'bodyMarkdown', label: '长评正文' },
    { key: 'url', label: '长评链接' },
    { key: 'subjectUrl', label: '条目链接' },
  ]),
  game: Object.freeze([
    { key: 'title', label: '游戏名' },
    { key: 'collectionStatus', label: '状态' },
    { key: 'myRating', label: '我的评分' },
    { key: 'doubanRating', label: '豆瓣评分' },
    { key: 'markedAt', label: '标记日期' },
    { key: 'platforms', label: '平台' },
    { key: 'genres', label: '类型' },
    { key: 'developer', label: '开发商' },
    { key: 'publisher', label: '发行商' },
    { key: 'releaseDate', label: '发行日期' },
    { key: 'tags', label: '我的标签' },
    { key: 'comment', label: '我的短评' },
    { key: 'visibility', label: '可见性' },
    { key: 'url', label: '豆瓣链接' },
  ]),
  drama: Object.freeze([
    { key: 'title', label: '舞台剧名' },
    { key: 'collectionStatus', label: '状态' },
    { key: 'myRating', label: '我的评分' },
    { key: 'doubanRating', label: '豆瓣评分' },
    { key: 'markedAt', label: '标记日期' },
    { key: 'director', label: '导演' },
    { key: 'writer', label: '编剧' },
    { key: 'actors', label: '主演' },
    { key: 'troupe', label: '剧团/出品方' },
    { key: 'venue', label: '剧场' },
    { key: 'genres', label: '类型' },
    { key: 'premiereDate', label: '首演日期' },
    { key: 'tags', label: '我的标签' },
    { key: 'comment', label: '我的短评' },
    { key: 'visibility', label: '可见性' },
    { key: 'url', label: '豆瓣链接' },
  ]),
});

function formatCellValue(item, key) {
  const val = item && item[key];
  if (val === null || val === undefined) return '';
  if (key === 'tags') return Array.isArray(val) ? val.join(' / ') : toStr(val);
  if (key === 'hasSpoiler') return val ? '是' : '否';
  if (key === 'visibility') return val === 'private' ? '仅自己可见' : '公开';
  return toStr(val);
}

/**
 * 为指定扩展品类（review / game / drama）构建带 UTF-8 BOM 与公式注入防护的 CSV。
 */
export function buildExtendedMediaCsv(items, media) {
  const schema = EXTENDED_CSV_SCHEMAS[media];
  if (!schema) throw new Error(`未知扩展品类: ${media}`);
  const rows = (Array.isArray(items) ? items : []).filter((x) => x && (x.media === media || x.mediaType === media));
  const headerLine = schema.map((col) => escapeCsvValue(col.label)).join(',');
  const dataLines = rows.map((item) =>
    schema.map((col) => escapeCsvValue(formatCellValue(item, col.key))).join(',')
  );
  return UTF8_BOM + [headerLine, ...dataLines].join('\r\n') + '\r\n';
}

/**
 * 将扩展品类（长评 / 游戏 / 舞台剧）合并为多工作表 Excel 工作簿。
 */
export function buildExtendedMediaXlsx(items) {
  const list = Array.isArray(items) ? items : [];
  const sheetDefs = [
    { media: 'review', name: '长评' },
    { media: 'game', name: '游戏' },
    { media: 'drama', name: '舞台剧' },
  ];
  const sheets = [];
  for (const def of sheetDefs) {
    const sub = list.filter((x) => x && (x.media === def.media || x.mediaType === def.media));
    if (!sub.length) continue;
    const schema = EXTENDED_CSV_SCHEMAS[def.media];
    const headers = schema.map((c) => ({ key: c.key, label: c.label }));
    const rows = sub.map((item) => {
      const obj = {};
      for (const col of schema) {
        obj[col.key] = formatCellValue(item, col.key);
      }
      return obj;
    });
    sheets.push({ name: def.name, headers, rows });
  }
  if (!sheets.length) return null;
  return buildMultiSheetXlsx(sheets);
}

/**
 * 将单条扩展品类条目渲染为带合法 YAML frontmatter 的 Obsidian Markdown。
 */
export function buildExtendedObsidianMarkdown(item) {
  const media = toStr(item.media || item.mediaType);
  const fm = ['---'];
  fm.push(`title: ${yamlSerializeString(toStr(item.title))}`);
  fm.push(`media: ${yamlSerializeString(media)}`);
  if (item.collectionStatus) fm.push(`status: ${yamlSerializeString(item.collectionStatus)}`);
  if (item.myRating) fm.push(`my_rating: ${Number(item.myRating)}`);
  if (item.doubanRating) fm.push(`douban_rating: ${Number(item.doubanRating) || yamlSerializeString(item.doubanRating)}`);
  if (item.markedAt || item.publishedAt) fm.push(`date: ${yamlSerializeString(item.markedAt || item.publishedAt)}`);
  if (media === 'review' && item.subjectTitle) fm.push(`subject: ${yamlSerializeString(item.subjectTitle)}`);
  if (media === 'game' && item.platforms) fm.push(`platforms: ${yamlSerializeString(item.platforms)}`);
  if (media === 'drama' && item.director) fm.push(`director: ${yamlSerializeString(item.director)}`);
  if (Array.isArray(item.tags) && item.tags.length) fm.push(`tags: ${yamlSerializeArray(item.tags)}`);
  if (item.visibility === 'private') fm.push('visibility: "private"');
  if (item.url) fm.push(`douban_url: ${yamlSerializeString(item.url)}`);
  fm.push('---', '');

  const body = [];
  body.push(`# ${toStr(item.title) || '未命名条目'}`);
  body.push('');
  if (media === 'review') {
    if (item.subjectTitle) body.push(`> 关联条目：${item.subjectTitle}${item.subjectUrl ? `（${item.subjectUrl}）` : ''}`);
    if (item.hasSpoiler) body.push('> 剧透提示：本篇长评包含剧透');
    body.push('');
    body.push(toStr(item.bodyMarkdown || item.bodyText || item.summary || '（正文未抓取）'));
  } else {
    if (item.comment) {
      body.push('## 我的短评', '', toStr(item.comment), '');
    }
    if (item.summary) {
      body.push('## 简介', '', toStr(item.summary), '');
    }
  }
  return fm.join('\n') + body.join('\n') + '\n';
}

/**
 * 打包扩展品类所有非空产物（独立 CSV、多 Sheet Excel、Obsidian Markdown 笔记与说明文件）。
 */
export function buildExtendedMediaBundle(items, options = {}) {
  const list = Array.isArray(items) ? items.filter((x) => x && typeof x === 'object') : [];
  const reviews = list.filter((x) => x.media === 'review' || x.mediaType === 'review');
  const games = list.filter((x) => x.media === 'game' || x.mediaType === 'game');
  const dramas = list.filter((x) => x.media === 'drama' || x.mediaType === 'drama');

  const files = [];
  if (reviews.length) {
    files.push({ fileName: 'reviews.csv', content: buildExtendedMediaCsv(reviews, 'review') });
  }
  if (games.length) {
    files.push({ fileName: 'games.csv', content: buildExtendedMediaCsv(games, 'game') });
  }
  if (dramas.length) {
    files.push({ fileName: 'dramas.csv', content: buildExtendedMediaCsv(dramas, 'drama') });
  }

  const xlsxBytes = buildExtendedMediaXlsx(list);
  if (xlsxBytes) {
    files.push({ fileName: 'douban-extended-media.xlsx', content: xlsxBytes });
  }

  const usedMdPaths = new Set();
  const addObsidianMd = (folder, arr) => {
    arr.forEach((item, idx) => {
      const base = normalizeFileBaseName(item.title || `${folder}-${item.subjectId || idx + 1}`, { maxLen: 64 });
      let rel = `obsidian/${folder}/${base}.md`;
      if (usedMdPaths.has(rel)) {
        rel = `obsidian/${folder}/${base}-${item.subjectId || idx + 1}.md`;
      }
      usedMdPaths.add(rel);
      files.push({ fileName: rel, content: buildExtendedObsidianMarkdown(item) });
    });
  };
  addObsidianMd('reviews', reviews);
  addObsidianMd('games', games);
  addObsidianMd('dramas', dramas);

  if (files.length) {
    const readme = [
      '豆瓣扩展品类备份说明（长评 / 游戏 / 舞台剧）',
      `生成日期：${options.datePart || new Date().toISOString().slice(0, 10)}`,
      '',
      `统计：长评 ${reviews.length} 篇 | 游戏 ${games.length} 条 | 舞台剧 ${dramas.length} 条`,
      '',
      '目录包含：',
      '- reviews.csv / games.csv / dramas.csv：分品类 UTF-8 CSV（可直接导入 Excel / Notion）',
      '- douban-extended-media.xlsx：多工作表汇总 Excel',
      '- obsidian/<品类>/*.md：带 YAML Frontmatter 的 Obsidian 独立笔记',
      '',
    ].join('\n');
    files.push({ fileName: 'README-extended.txt', content: readme });
  }

  return {
    files,
    counts: {
      review: reviews.length,
      game: games.length,
      drama: dramas.length,
      total: reviews.length + games.length + dramas.length,
    },
  };
}

/**
 * 将扩展品类产物打包为 ZIP 字节流。
 */
export function buildExtendedMediaZip(items, options = {}) {
  const bundle = buildExtendedMediaBundle(items, options);
  const zipEntries = bundle.files.map((f) => ({
    name: f.fileName,
    data: f.content instanceof Uint8Array ? f.content : utf8Bytes(String(f.content || '')),
  }));
  return {
    bytes: createZip(zipEntries),
    files: bundle.files,
    counts: bundle.counts,
  };
}
