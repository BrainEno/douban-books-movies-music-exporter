// 个人书影音文化档案统计分析与 SVG 可视化引擎（纯模块，零浏览器/外部依赖）
// 聚焦豆瓣核心稳定品类（书籍、电影、音乐、日记、广播），为离线静态 HTML 画廊
// （src/html-gallery-builder.mjs）与备份包文化档案报告（stats/culture-report.md）
// 提供准确、可解释、去重一致的统计指标与离线 SVG 图表。

import { resolveItemMediaType } from './export-pure.mjs';

export const ANALYTICS_MEDIA_ORDER = Object.freeze([
  'book',
  'movie',
  'music',
  'note',
  'broadcast',
]);

export const SCOREABLE_MEDIAS = Object.freeze(new Set(['book', 'movie', 'music']));

export const ANALYTICS_MEDIA_META = Object.freeze({
  book: Object.freeze({ label: '书籍', color: '#2b8a57', short: '书' }),
  movie: Object.freeze({ label: '电影', color: '#2563eb', short: '影' }),
  music: Object.freeze({ label: '音乐', color: '#d97706', short: '音' }),
  note: Object.freeze({ label: '日记', color: '#4f46e5', short: '记' }),
  broadcast: Object.freeze({ label: '广播', color: '#64748b', short: '广' }),
  other: Object.freeze({ label: '其他', color: '#94a3b8', short: '他' }),
});

const STATUS_BUCKET_MAP = Object.freeze({
  wish: 'wish',
  想读: 'wish',
  想看: 'wish',
  想听: 'wish',
  do: 'do',
  在读: 'do',
  在看: 'do',
  在听: 'do',
  collect: 'collect',
  读过: 'collect',
  看过: 'collect',
  听过: 'collect',
});

function toStr(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

function roundTo(num, digits = 2) {
  if (!Number.isFinite(num)) return 0;
  const factor = 10 ** digits;
  return Math.round(num * factor) / factor;
}

function safeFiniteNumber(value, fallback = 0, min = -Infinity, max = Infinity) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

export function sanitizeHexColor(rawColor, fallback = '#1b7f4b') {
  const s = toStr(rawColor);
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)
    ? s
    : fallback;
}

function escapeXml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeMdCell(raw) {
  return toStr(raw)
    .replace(/\|/g, '\\|')
    .replace(/\r?\n+/g, ' ');
}

/**
 * 统一解析条目的核心媒体类型（书籍、电影、音乐、日记、广播）。
 */
export function resolveAnalyticsMedia(item) {
  if (!item || typeof item !== 'object') return 'other';
  const base = resolveItemMediaType(item);
  if (base && ANALYTICS_MEDIA_META[base]) return base;
  const raw = toStr(item.media || item.mediaType).toLowerCase();
  if (raw && ANALYTICS_MEDIA_META[raw]) return raw;
  return 'other';
}

/**
 * 校验公历年月日是否合法（排除 2月30日、13月等非法日期）。
 */
function isValidYmd(y, m, d) {
  if (y < 1900 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/**
 * 解析条目的核心日期（优先标记日期，其次发布时间/日期文本），返回 YYYY-MM-DD / YYYY-MM / YYYY 片段。
 */
export function extractItemDateParts(item) {
  if (!item || typeof item !== 'object') {
    return { isoDate: '', year: null, month: null, ym: '' };
  }
  const candidates = [
    item.markedAt,
    item.publishedAt,
    item.createdAt,
    item.dateText,
    item.date,
  ];
  for (const raw of candidates) {
    const text = toStr(raw);
    if (!text) continue;
    const full = text.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (full) {
      const y = Number(full[1]);
      const m = Number(full[2]);
      const d = Number(full[3]);
      if (isValidYmd(y, m, d)) {
        const mm = String(m).padStart(2, '0');
        const dd = String(d).padStart(2, '0');
        return { isoDate: `${y}-${mm}-${dd}`, year: y, month: m, ym: `${y}-${mm}` };
      }
    }
    const ymMatch = text.match(/(\d{4})[-/.年](\d{1,2})(?!\d)/);
    if (ymMatch) {
      const y = Number(ymMatch[1]);
      const m = Number(ymMatch[2]);
      if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12) {
        const mm = String(m).padStart(2, '0');
        return { isoDate: `${y}-${mm}`, year: y, month: m, ym: `${y}-${mm}` };
      }
    }
    const yOnly = text.match(/\b(19\d{2}|20\d{2})\b/);
    if (yOnly) {
      const y = Number(yOnly[1]);
      return { isoDate: String(y), year: y, month: null, ym: '' };
    }
  }
  return { isoDate: '', year: null, month: null, ym: '' };
}

/**
 * 提取作品发行/出版年份（用于年代分布分析，不与个人标记日期混淆）。
 */
export function extractReleaseYear(item) {
  if (!item || typeof item !== 'object') return null;
  const candidates = [
    item.year,
    item.publishDate,
    item.releaseDate,
    item.pubDate,
  ];
  for (const raw of candidates) {
    const text = toStr(raw);
    if (!text) continue;
    const m = text.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
    if (m) {
      const y = Number(m[1]);
      if (y >= 1800 && y <= 2100) return y;
    }
  }
  return null;
}

/**
 * 归一化我的评分到 1..5 整数（无法识别或未评返回 null）。
 * 严格拒绝 0、负数、超出 5、NaN 与空字符串。
 */
export function parseMyRating(item) {
  if (!item || typeof item !== 'object') return null;
  const raw = item.myRating ?? item.rating;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 1 || raw > 5) return null;
    return Math.round(raw);
  }
  const text = toStr(raw);
  if (!text) return null;
  const stars = (text.match(/★/g) || []).length;
  if (stars >= 1 && stars <= 5) return stars;
  const cleaned = text.replace(/星|分/g, '').trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return null;
  const num = Number(cleaned);
  if (!Number.isFinite(num) || num < 1 || num > 5) return null;
  return Math.round(num);
}

/**
 * 归一化豆瓣大众评分到 0.1..10 浮点数（无效或无评分返回 null）。
 */
export function parseDoubanRating(item) {
  if (!item || typeof item !== 'object') return null;
  const raw = item.doubanRating ?? item.averageRating;
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const num = Number(String(raw).trim());
  if (!Number.isFinite(num) || num <= 0 || num > 10) return null;
  return roundTo(num, 1);
}

/**
 * 提取条目的标签列表（兼容数组与空格/斜杠分隔字符串，按大小写归一化去重）。
 */
export function extractItemTags(item) {
  if (!item || typeof item !== 'object') return [];
  const raw = item.tags;
  const out = [];
  const seen = new Set();
  const push = (val) => {
    const cleaned = toStr(val).replace(/^#+/, '').trim();
    if (!cleaned) return;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.push(cleaned);
  };
  if (Array.isArray(raw)) {
    for (const t of raw) push(t);
  } else if (typeof raw === 'string' && raw.trim()) {
    for (const part of raw.split(/[\s,，、/|]+/)) push(part);
  }
  return out;
}

/**
 * 提取创作者名称列表（作者 / 导演 / 表演者），剥离国籍括号前缀并规范化去重。
 */
export function extractItemCreators(item) {
  if (!item || typeof item !== 'object') return [];
  const fields = [
    item.author,
    item.director,
    item.performer,
    item.creator,
  ];
  const out = [];
  const seen = new Set();
  for (const field of fields) {
    const list = Array.isArray(field) ? field : [field];
    for (const entry of list) {
      const text = toStr(entry);
      if (!text) continue;
      for (const part of text.split(/\s*[/、,，;；]\s*/)) {
        const cleaned = part
          .replace(/^(?:\[[^\]]+\]|【[^】]+】|\([^)]+\)|（[^）]+）)\s*/g, '')
          .replace(/\s+/g, ' ')
          .trim();
        if (!cleaned || cleaned.length > 60) continue;
        const key = cleaned.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(cleaned);
      }
    }
  }
  return out;
}

function resolveStatusBucket(item) {
  const raw = toStr(item && (item.collectionStatus || item.status || item.mode)).toLowerCase();
  if (!raw) return 'other';
  return STATUS_BUCKET_MAP[raw] || STATUS_BUCKET_MAP[toStr(item.collectionStatus || item.status)] || 'other';
}

function getReviewBodyText(item) {
  if (!item || typeof item !== 'object') return '';
  return toStr(item.bodyMarkdown || item.bodyText || item.content || item.comment || item.shortComment || item.review);
}

function computeItemRichness(item) {
  let score = 0;
  if (parseMyRating(item) !== null) score += 4;
  if (parseDoubanRating(item) !== null) score += 2;
  if (extractItemDateParts(item).isoDate) score += 2;
  if (getReviewBodyText(item)) score += 3;
  if (extractItemTags(item).length) score += 2;
  if (extractItemCreators(item).length) score += 2;
  if (toStr(item.cover || item.coverUrl)) score += 1;
  if (toStr(item.isbn || item.imdb || item.publisher || item.summary)) score += 2;
  return score;
}

function buildDedupeKey(item, media) {
  const sid = toStr(item.subjectId || item.id);
  if (sid) return `${media}::id::${sid}`;
  const rawUrl = toStr(item.url || item.doubanUrl || item.permalink);
  if (rawUrl) {
    const normalized = rawUrl.replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
    if (normalized) return `${media}::url::${normalized}`;
  }
  return '';
}

/**
 * 对输入条目执行保守去重（仅针对同媒体且同 ID 或同规范化 URL 的明确重复记录），
 * 冲突时保留信息更完整的一条，避免重复备份记录扭曲统计指标与画廊条数。
 */
export function dedupeArchiveItems(rawItems) {
  const list = Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === 'object') : [];
  const keyToIndex = new Map();
  const result = [];
  let duplicateRemoved = 0;

  for (const item of list) {
    const media = resolveAnalyticsMedia(item);
    const key = buildDedupeKey(item, media);
    if (!key) {
      result.push(item);
      continue;
    }
    if (!keyToIndex.has(key)) {
      keyToIndex.set(key, result.length);
      result.push(item);
      continue;
    }
    duplicateRemoved += 1;
    const prevIdx = keyToIndex.get(key);
    if (computeItemRichness(item) > computeItemRichness(result[prevIdx])) {
      result[prevIdx] = item;
    }
  }

  return {
    items: result,
    rawCount: list.length,
    duplicateRemoved,
  };
}

function computeMedian(sortedNums) {
  if (!sortedNums.length) return 0;
  const mid = Math.floor(sortedNums.length / 2);
  if (sortedNums.length % 2 === 1) return sortedNums[mid];
  return roundTo((sortedNums[mid - 1] + sortedNums[mid]) / 2, 2);
}

/**
 * 计算连续活跃月数峰值（输入为 YYYY-MM 列表，严格过滤非法月份）。
 */
export function computeLongestMonthStreak(ymList) {
  if (!Array.isArray(ymList) || !ymList.length) {
    return { months: 0, startMonth: '', endMonth: '' };
  }
  const valid = [];
  for (const raw of ymList) {
    const m = toStr(raw).match(/^(\d{4})-(\d{2})$/);
    if (!m) continue;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12) {
      valid.push(`${y}-${String(mo).padStart(2, '0')}`);
    }
  }
  const unique = Array.from(new Set(valid)).sort();
  if (!unique.length) return { months: 0, startMonth: '', endMonth: '' };

  const toMonthIndex = (ym) => {
    const [y, m] = ym.split('-').map(Number);
    return y * 12 + (m - 1);
  };

  let bestLen = 1;
  let bestStart = unique[0];
  let bestEnd = unique[0];
  let curLen = 1;
  let curStart = unique[0];
  let prevIdx = toMonthIndex(unique[0]);

  for (let i = 1; i < unique.length; i++) {
    const idx = toMonthIndex(unique[i]);
    if (idx === prevIdx + 1) {
      curLen += 1;
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
        bestEnd = unique[i];
      }
    } else {
      curLen = 1;
      curStart = unique[i];
    }
    prevIdx = idx;
  }
  return { months: bestLen, startMonth: bestStart, endMonth: bestEnd };
}

function classifyRatingStyle(avgRating, ratedCount) {
  if (ratedCount < 3) return '样本较少';
  if (avgRating >= 4.4) return '热情赞赏型';
  if (avgRating >= 3.8) return '温和偏高型';
  if (avgRating >= 3.2) return '均衡客观型';
  if (avgRating >= 2.6) return '审慎挑剔型';
  return '严苛审慎型';
}

/**
 * 对全量或指定年份的豆瓣备份条目执行多维度统计分析。
 * @param {Array<object>} rawItems
 * @param {{ year?: number|string|null, topN?: number, dedupe?: boolean }} [options]
 */
export function analyzeArchive(rawItems, options = {}) {
  const shouldDedupe = options.dedupe !== false;
  const deduped = shouldDedupe
    ? dedupeArchiveItems(rawItems)
    : {
        items: Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === 'object') : [],
        rawCount: Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === 'object').length : 0,
        duplicateRemoved: 0,
      };

  const filterYear = options.year ? Number(options.year) : null;
  const topN = Math.max(3, Math.min(50, Number(options.topN) || 15));

  const items = filterYear
    ? deduped.items.filter((item) => extractItemDateParts(item).year === filterYear)
    : deduped.items;

  const byMediaMap = new Map();
  const ratingHist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const myRatings = [];
  const doubanRatings = [];
  const yearlyMap = new Map();
  const monthlyMap = new Map();
  const calendarMonthCounts = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: 0 }));
  const tagMap = new Map();
  const creatorMap = new Map();
  const decadeMap = new Map();
  const contrasts = [];
  const longTexts = [];

  let scoreableCount = 0;
  let commentedCount = 0;
  let totalCommentChars = 0;
  let privateCount = 0;
  let firstDate = '';
  let lastDate = '';

  const ensureMediaBucket = (media) => {
    if (!byMediaMap.has(media)) {
      const meta = ANALYTICS_MEDIA_META[media] || ANALYTICS_MEDIA_META.other;
      byMediaMap.set(media, {
        media,
        label: meta.label,
        color: meta.color,
        count: 0,
        share: 0,
        status: { wish: 0, do: 0, collect: 0, other: 0 },
        ratedCount: 0,
        unratedCount: 0,
        ratingSum: 0,
        avgRating: 0,
        doubanRatedCount: 0,
        doubanRatingSum: 0,
        avgDoubanRating: 0,
        commentedCount: 0,
      });
    }
    return byMediaMap.get(media);
  };

  for (const item of items) {
    const media = resolveAnalyticsMedia(item);
    const isScoreable = SCOREABLE_MEDIAS.has(media);
    const bucket = ensureMediaBucket(media);
    bucket.count += 1;
    if (isScoreable) scoreableCount += 1;

    const statusBucket = resolveStatusBucket(item);
    bucket.status[statusBucket] = (bucket.status[statusBucket] || 0) + 1;

    if (item.visibility === 'private' || item.isPrivate === true) {
      privateCount += 1;
    }

    const myRating = isScoreable ? parseMyRating(item) : null;
    if (myRating !== null) {
      ratingHist[myRating] += 1;
      myRatings.push(myRating);
      bucket.ratedCount += 1;
      bucket.ratingSum += myRating;
    } else if (isScoreable) {
      bucket.unratedCount += 1;
    }

    const dbRating = isScoreable ? parseDoubanRating(item) : null;
    if (dbRating !== null) {
      doubanRatings.push(dbRating);
      bucket.doubanRatedCount += 1;
      bucket.doubanRatingSum += dbRating;
    }

    const dateParts = extractItemDateParts(item);
    const bodyText = getReviewBodyText(item);
    if (bodyText) {
      commentedCount += 1;
      bucket.commentedCount += 1;
      totalCommentChars += bodyText.length;
      if (bodyText.length >= 40) {
        longTexts.push({
          title: toStr(item.title || item.subjectTitle) || '（无标题）',
          media,
          mediaLabel: bucket.label,
          chars: bodyText.length,
          myRating,
          date: dateParts.isoDate,
          url: toStr(item.url || item.doubanUrl),
          excerpt: bodyText.slice(0, 120).replace(/\s+/g, ' '),
        });
      }
    }

    if (isScoreable && myRating !== null && dbRating !== null) {
      const scaledMy = myRating * 2;
      const delta = roundTo(scaledMy - dbRating, 1);
      contrasts.push({
        title: toStr(item.title) || '（无标题）',
        media,
        mediaLabel: bucket.label,
        myRating,
        doubanRating: dbRating,
        delta,
        date: dateParts.isoDate,
        url: toStr(item.url || item.doubanUrl),
        comment: toStr(item.comment || item.shortComment).slice(0, 100),
      });
    }

    if (dateParts.isoDate) {
      if (!firstDate || dateParts.isoDate < firstDate) firstDate = dateParts.isoDate;
      if (!lastDate || dateParts.isoDate > lastDate) lastDate = dateParts.isoDate;
    }
    if (dateParts.year) {
      if (!yearlyMap.has(dateParts.year)) {
        yearlyMap.set(dateParts.year, {
          year: dateParts.year,
          total: 0,
          byMedia: {},
          ratedCount: 0,
          ratingSum: 0,
          avgRating: 0,
          commentedCount: 0,
        });
      }
      const yRow = yearlyMap.get(dateParts.year);
      yRow.total += 1;
      yRow.byMedia[media] = (yRow.byMedia[media] || 0) + 1;
      if (myRating !== null) {
        yRow.ratedCount += 1;
        yRow.ratingSum += myRating;
      }
      if (bodyText) yRow.commentedCount += 1;
    }
    if (dateParts.ym) {
      if (!monthlyMap.has(dateParts.ym)) {
        monthlyMap.set(dateParts.ym, {
          month: dateParts.ym,
          year: dateParts.year,
          monthNum: dateParts.month,
          count: 0,
          byMedia: {},
        });
      }
      const mRow = monthlyMap.get(dateParts.ym);
      mRow.count += 1;
      mRow.byMedia[media] = (mRow.byMedia[media] || 0) + 1;
    }
    if (dateParts.month && dateParts.month >= 1 && dateParts.month <= 12) {
      calendarMonthCounts[dateParts.month - 1].count += 1;
    }

    for (const tag of extractItemTags(item)) {
      const key = tag.toLowerCase();
      if (!tagMap.has(key)) {
        tagMap.set(key, { tag, count: 0, byMedia: {}, ratedCount: 0, ratingSum: 0, avgRating: 0, weight: 0 });
      }
      const tRow = tagMap.get(key);
      tRow.count += 1;
      tRow.byMedia[media] = (tRow.byMedia[media] || 0) + 1;
      if (myRating !== null) {
        tRow.ratedCount += 1;
        tRow.ratingSum += myRating;
      }
    }

    for (const creator of extractItemCreators(item)) {
      const key = creator.toLowerCase();
      if (!creatorMap.has(key)) {
        creatorMap.set(key, {
          name: creator,
          count: 0,
          medias: new Set(),
          ratedCount: 0,
          ratingSum: 0,
          avgRating: 0,
          titles: [],
        });
      }
      const cRow = creatorMap.get(key);
      cRow.count += 1;
      cRow.medias.add(media);
      if (myRating !== null) {
        cRow.ratedCount += 1;
        cRow.ratingSum += myRating;
      }
      const title = toStr(item.title);
      if (title && cRow.titles.length < 5 && !cRow.titles.includes(title)) {
        cRow.titles.push(title);
      }
    }

    if (isScoreable) {
      const releaseYear = extractReleaseYear(item);
      if (releaseYear) {
        const decadeStart = Math.floor(releaseYear / 10) * 10;
        const key = `${decadeStart}s`;
        if (!decadeMap.has(key)) {
          decadeMap.set(key, { decade: key, decadeStart, count: 0, ratedCount: 0, ratingSum: 0, avgRating: 0 });
        }
        const dRow = decadeMap.get(key);
        dRow.count += 1;
        if (myRating !== null) {
          dRow.ratedCount += 1;
          dRow.ratingSum += myRating;
        }
      }
    }
  }

  const total = items.length;
  const byMedia = [];
  for (const media of [...ANALYTICS_MEDIA_ORDER, 'other']) {
    const b = byMediaMap.get(media);
    if (!b || b.count === 0) continue;
    b.share = total > 0 ? roundTo((b.count / total) * 100, 1) : 0;
    b.avgRating = b.ratedCount > 0 ? roundTo(b.ratingSum / b.ratedCount, 2) : 0;
    b.avgDoubanRating = b.doubanRatedCount > 0 ? roundTo(b.doubanRatingSum / b.doubanRatedCount, 2) : 0;
    delete b.ratingSum;
    delete b.doubanRatingSum;
    byMedia.push(b);
  }

  myRatings.sort((a, b) => a - b);
  const avgMyRating = myRatings.length
    ? roundTo(myRatings.reduce((s, n) => s + n, 0) / myRatings.length, 2)
    : 0;
  const medianMyRating = computeMedian(myRatings);
  const avgDoubanRating = doubanRatings.length
    ? roundTo(doubanRatings.reduce((s, n) => s + n, 0) / doubanRatings.length, 2)
    : 0;

  const ratingDistribution = [5, 4, 3, 2, 1].map((star) => ({
    star,
    count: ratingHist[star],
    percent: myRatings.length ? roundTo((ratingHist[star] / myRatings.length) * 100, 1) : 0,
  }));

  const yearlyTimeline = Array.from(yearlyMap.values())
    .sort((a, b) => a.year - b.year)
    .map((y) => ({
      year: y.year,
      total: y.total,
      byMedia: y.byMedia,
      ratedCount: y.ratedCount,
      avgRating: y.ratedCount > 0 ? roundTo(y.ratingSum / y.ratedCount, 2) : 0,
      commentedCount: y.commentedCount,
    }));

  const monthlyHeatmap = Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month));
  const peakYear = yearlyTimeline.reduce((best, cur) => (!best || cur.total > best.total ? cur : best), null);
  const peakMonth = monthlyHeatmap.reduce((best, cur) => (!best || cur.count > best.count ? cur : best), null);
  const streak = computeLongestMonthStreak(monthlyHeatmap.map((m) => m.month));

  const sortedTags = Array.from(tagMap.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag, 'zh-Hans-CN'));
  const maxTagCount = sortedTags.length ? sortedTags[0].count : 1;
  const topTags = sortedTags.slice(0, topN).map((t) => ({
    tag: t.tag,
    count: t.count,
    byMedia: t.byMedia,
    avgRating: t.ratedCount > 0 ? roundTo(t.ratingSum / t.ratedCount, 2) : 0,
    weight: roundTo(t.count / maxTagCount, 2),
  }));

  const topCreators = Array.from(creatorMap.values())
    .map((c) => ({
      name: c.name,
      count: c.count,
      medias: Array.from(c.medias),
      avgRating: c.ratedCount > 0 ? roundTo(c.ratingSum / c.ratedCount, 2) : 0,
      titles: c.titles,
    }))
    .sort((a, b) => b.count - a.count || b.avgRating - a.avgRating || a.name.localeCompare(b.name, 'zh-Hans-CN'))
    .slice(0, topN);

  const decadesDistribution = Array.from(decadeMap.values())
    .sort((a, b) => a.decadeStart - b.decadeStart)
    .map((d) => ({
      decade: d.decade,
      decadeStart: d.decadeStart,
      count: d.count,
      avgRating: d.ratedCount > 0 ? roundTo(d.ratingSum / d.ratedCount, 2) : 0,
    }));

  const underratedGems = contrasts
    .filter((c) => c.myRating >= 4 && c.delta >= 1.0)
    .sort((a, b) => b.delta - a.delta || b.myRating - a.myRating || a.title.localeCompare(b.title, 'zh-Hans-CN'))
    .slice(0, 10);

  const overratedDissent = contrasts
    .filter((c) => c.myRating <= 3 && c.delta <= -1.5)
    .sort((a, b) => a.delta - b.delta || a.myRating - b.myRating || a.title.localeCompare(b.title, 'zh-Hans-CN'))
    .slice(0, 10);

  const consensusFavorites = contrasts
    .filter((c) => c.myRating === 5 && c.doubanRating >= 8.5)
    .sort((a, b) => b.doubanRating - a.doubanRating || a.title.localeCompare(b.title, 'zh-Hans-CN'))
    .slice(0, 10);

  const topLongestReviews = longTexts
    .sort((a, b) => b.chars - a.chars)
    .slice(0, 10);

  const ratingBase = scoreableCount > 0 ? scoreableCount : total;

  return {
    filterYear,
    overview: {
      total,
      rawCount: deduped.rawCount,
      duplicateRemoved: deduped.duplicateRemoved,
      scoreableCount,
      ratedCount: myRatings.length,
      unratedScoreableCount: Math.max(0, scoreableCount - myRatings.length),
      ratedRate: ratingBase > 0 ? roundTo((myRatings.length / ratingBase) * 100, 1) : 0,
      commentedCount,
      commentedRate: total > 0 ? roundTo((commentedCount / total) * 100, 1) : 0,
      totalCommentChars,
      privateCount,
      avgMyRating,
      medianMyRating,
      avgDoubanRating,
      ratingStyle: classifyRatingStyle(avgMyRating, myRatings.length),
      firstDate,
      lastDate,
      activeYears: yearlyTimeline.length,
      activeMonths: monthlyHeatmap.length,
      longestStreak: streak,
      peakYear: peakYear ? { year: peakYear.year, total: peakYear.total } : null,
      peakMonth: peakMonth ? { month: peakMonth.month, count: peakMonth.count } : null,
    },
    byMedia,
    ratingDistribution,
    yearlyTimeline,
    monthlyHeatmap,
    calendarMonthCounts,
    topTags,
    topCreators,
    decadesDistribution,
    ratingContrasts: {
      comparedCount: contrasts.length,
      underratedGems,
      overratedDissent,
      consensusFavorites,
    },
    topLongestReviews,
  };
}

/**
 * 渲染纯 SVG 评分分布横向柱状图（零外部库，严格转义防 XSS）。
 */
export function renderRatingBarChartSvg(ratingDistribution, options = {}) {
  const rows = Array.isArray(ratingDistribution) ? ratingDistribution : [];
  const width = safeFiniteNumber(options.width, 360, 200, 1200);
  const barH = 22;
  const gap = 10;
  const padTop = 14;
  const padBottom = 14;
  const labelW = 64;
  const valueW = 74;
  const trackW = Math.max(80, width - labelW - valueW - 16);
  const height = Math.max(40, padTop + rows.length * (barH + gap) - (rows.length ? gap : 0) + padBottom);
  const maxCount = Math.max(1, ...rows.map((r) => safeFiniteNumber(r && r.count, 0, 0)));
  const colors = { 5: '#16a34a', 4: '#22c55e', 3: '#eab308', 2: '#f97316', 1: '#ef4444' };

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="评分分布图">`,
  ];
  rows.forEach((row, idx) => {
    const y = padTop + idx * (barH + gap);
    const count = safeFiniteNumber(row && row.count, 0, 0);
    const pct = safeFiniteNumber(row && row.percent, 0, 0, 100);
    const w = count > 0 ? Math.max(4, Math.round((count / maxCount) * trackW)) : 0;
    const starNum = Math.round(safeFiniteNumber(row && row.star, 1, 1, 5));
    const color = sanitizeHexColor(colors[starNum], '#3b82f6');
    const stars = '★'.repeat(starNum);
    parts.push(
      `<text x="4" y="${y + 15}" font-size="12" fill="currentColor" opacity="0.85">${escapeXml(stars)}</text>`,
      `<rect x="${labelW}" y="${y + 2}" width="${trackW}" height="${barH - 4}" rx="4" fill="currentColor" opacity="0.08"/>`,
      w > 0 ? `<rect x="${labelW}" y="${y + 2}" width="${w}" height="${barH - 4}" rx="4" fill="${color}"/>` : '',
      `<text x="${labelW + trackW + 8}" y="${y + 15}" font-size="11" fill="currentColor" opacity="0.75">${escapeXml(`${count} (${pct}%)`)}</text>`
    );
  });
  parts.push('</svg>');
  return parts.join('');
}

/**
 * 渲染纯 SVG 年度活跃趋势柱状图（严格校验数值与转义防 XSS）。
 */
export function renderYearlyTrendSvg(yearlyTimeline, options = {}) {
  const rows = Array.isArray(yearlyTimeline) ? yearlyTimeline.slice(-14) : [];
  const width = safeFiniteNumber(options.width, 480, 240, 1200);
  const height = safeFiniteNumber(options.height, 190, 120, 600);
  if (!rows.length) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="年度趋势图"><text x="${width / 2}" y="${height / 2}" text-anchor="middle" font-size="13" fill="currentColor" opacity="0.5">暂无带日期的年度记录</text></svg>`;
  }

  const padX = 20;
  const padTop = 26;
  const padBottom = 30;
  const plotW = width - padX * 2;
  const plotH = height - padTop - padBottom;
  const maxVal = Math.max(1, ...rows.map((r) => safeFiniteNumber(r && r.total, 0, 0)));
  const slotW = plotW / rows.length;
  const barW = Math.max(10, Math.min(34, Math.floor(slotW * 0.62)));

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="年度活跃趋势图">`,
    `<line x1="${padX}" y1="${padTop + plotH}" x2="${width - padX}" y2="${padTop + plotH}" stroke="currentColor" stroke-opacity="0.18"/>`,
  ];

  rows.forEach((row, idx) => {
    const val = safeFiniteNumber(row && row.total, 0, 0);
    const h = val > 0 ? Math.max(4, Math.round((val / maxVal) * plotH)) : 0;
    const cx = roundTo(padX + idx * slotW + slotW / 2, 2);
    const x = Math.round(cx - barW / 2);
    const y = padTop + plotH - h;
    const rawYear = toStr(row && row.year);
    const yearMatch = rawYear.match(/^(\d{4})$/) || rawYear.match(/(\d{4})/);
    const yearStr = yearMatch ? yearMatch[1] : '----';
    parts.push(
      `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="4" fill="#1b7f4b" opacity="0.88"><title>${escapeXml(yearStr)} 年：${val} 条</title></rect>`,
      `<text x="${cx}" y="${Math.max(14, y - 6)}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.8">${val}</text>`,
      `<text x="${cx}" y="${padTop + plotH + 16}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.7">${escapeXml(yearStr.slice(-2))}</text>`
    );
  });
  parts.push('</svg>');
  return parts.join('');
}

/**
 * 渲染纯 SVG 媒体构成环形图（严格色值白名单与转义防 XSS）。
 */
export function renderMediaDonutSvg(byMedia, options = {}) {
  const rows = Array.isArray(byMedia)
    ? byMedia.filter((r) => r && safeFiniteNumber(r.count, 0, 0) > 0)
    : [];
  const size = safeFiniteNumber(options.size, 176, 100, 480);
  const cx = size / 2;
  const cy = size / 2;
  const r = size * 0.36;
  const strokeW = size * 0.14;
  const circumference = 2 * Math.PI * r;
  const total = rows.reduce((s, item) => s + safeFiniteNumber(item.count, 0, 0), 0);

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="媒体占比环形图">`,
    `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.08" stroke-width="${strokeW}"/>`,
  ];

  let offset = 0;
  for (const row of rows) {
    const count = safeFiniteNumber(row.count, 0, 0);
    const share = safeFiniteNumber(row.share, 0, 0, 100);
    const frac = total > 0 ? count / total : 0;
    const segLen = frac * circumference;
    const color = sanitizeHexColor(row.color, '#94a3b8');
    parts.push(
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="${strokeW}" stroke-dasharray="${roundTo(segLen, 2)} ${roundTo(circumference - segLen, 2)}" stroke-dashoffset="${roundTo(-offset, 2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeXml(row.label)}：${count} 条 (${share}%)</title></circle>`
    );
    offset += segLen;
  }

  parts.push(
    `<text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="20" font-weight="700" fill="currentColor">${total}</text>`,
    `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.65">总条目</text>`,
    '</svg>'
  );
  return parts.join('');
}

/**
 * 一次性生成全部统计 SVG 图表，便于直接嵌入 HTML 画廊。
 */
export function renderAnalyticsSvgCharts(stats) {
  const safe = stats && typeof stats === 'object' ? stats : analyzeArchive([]);
  return {
    ratingBarSvg: renderRatingBarChartSvg(safe.ratingDistribution),
    yearlyTrendSvg: renderYearlyTrendSvg(safe.yearlyTimeline),
    mediaDonutSvg: renderMediaDonutSvg(safe.byMedia),
  };
}

/**
 * 生成结构化的个人书影音文化档案 Markdown 报告（可用于全量备份包 stats/culture-report.md 或年度总结）。
 */
export function generateCultureReportMarkdown(rawItems, options = {}) {
  const stats = analyzeArchive(rawItems, options);
  const ov = stats.overview;
  const title = toStr(options.title)
    || (stats.filterYear ? `${stats.filterYear} 年豆瓣书影音年度文化档案` : '个人豆瓣书影音文化档案统计报告');
  const lines = [];

  lines.push(`# ${title}`);
  lines.push('');
  lines.push(`- 生成时间：${options.generatedAt || new Date().toISOString().slice(0, 10)}`);

  if (ov.total === 0) {
    lines.push('- 收录总计：**0** 条（当前筛选范围内暂无书影音、日记或广播记录）');
    lines.push('');
    return lines.join('\n');
  }

  const dedupeHint = ov.duplicateRemoved > 0 ? `（已自动去重 ${ov.duplicateRemoved} 条重复记录）` : '';
  const ratingRateHint = ov.scoreableCount > 0
    ? `书影音已评分 ${ov.ratedCount} / ${ov.scoreableCount} 条（覆盖率 ${ov.ratedRate}%）`
    : `已评分 ${ov.ratedCount} 条`;
  lines.push(`- 收录总计：**${ov.total}** 条${dedupeHint}；${ratingRateHint}；含短评或正文 ${ov.commentedCount} 条（累计 ${ov.totalCommentChars} 字）`);
  if (ov.firstDate && ov.lastDate) {
    lines.push(`- 时间跨度：${ov.firstDate} 至 ${ov.lastDate}（覆盖 ${ov.activeYears} 个年份 / ${ov.activeMonths} 个活跃月份）`);
  }
  if (ov.ratedCount > 0) {
    lines.push(`- 评分画像：我的均分 **${ov.avgMyRating} / 5**（中位数 ${ov.medianMyRating}，${ov.ratingStyle}）；同期豆瓣均分 ${ov.avgDoubanRating || '—'} / 10`);
  }
  if (ov.longestStreak && ov.longestStreak.months > 1) {
    lines.push(`- 最长连续打卡：**${ov.longestStreak.months} 个月**（${ov.longestStreak.startMonth} ~ ${ov.longestStreak.endMonth}）`);
  }
  if (ov.peakYear) {
    lines.push(`- 最活跃年份：**${ov.peakYear.year} 年**（${ov.peakYear.total} 条）`);
  }
  if (ov.privateCount > 0) {
    lines.push(`- 私密条目（仅自己可见）：${ov.privateCount} 条`);
  }
  lines.push('');

  if (stats.byMedia.length) {
    lines.push('## 一、媒体构成与状态分布');
    lines.push('');
    lines.push('| 媒体 | 总数 | 占比 | 已完成 | 进行中 | 意向 | 我的均分 | 豆瓣均分 |');
    lines.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
    for (const m of stats.byMedia) {
      lines.push(
        `| ${escapeMdCell(m.label)} | ${m.count} | ${m.share}% | ${m.status.collect} | ${m.status.do} | ${m.status.wish} | ${m.avgRating || '—'} | ${m.avgDoubanRating || '—'} |`
      );
    }
    lines.push('');
  }

  if (ov.ratedCount > 0) {
    lines.push('## 二、评分分布');
    lines.push('');
    for (const r of stats.ratingDistribution) {
      const bar = '█'.repeat(Math.round(r.percent / 5));
      lines.push(`- ${'★'.repeat(r.star)}${'☆'.repeat(5 - r.star)}：${r.count} 条（${r.percent}%） ${bar}`);
    }
    lines.push('');
  }

  if (stats.yearlyTimeline.length) {
    lines.push('## 三、年度活跃趋势');
    lines.push('');
    lines.push('| 年份 | 条数 | 已评分 | 我的均分 | 含评论/正文 |');
    lines.push('| --- | ---: | ---: | ---: | ---: |');
    for (const y of stats.yearlyTimeline) {
      lines.push(`| ${y.year} | ${y.total} | ${y.ratedCount} | ${y.avgRating || '—'} | ${y.commentedCount} |`);
    }
    lines.push('');
  }

  if (stats.topTags.length) {
    lines.push('## 四、高频个人标签');
    lines.push('');
    lines.push(stats.topTags.map((t) => `\`#${escapeMdCell(t.tag)}\` (${t.count})`).join(' · '));
    lines.push('');
  }

  if (stats.topCreators.length) {
    lines.push('## 五、高频创作者（作者 / 导演 / 音乐人）');
    lines.push('');
    lines.push('| 创作者 | 作品数 | 我的均分 | 代表作品 |');
    lines.push('| --- | ---: | ---: | --- |');
    for (const c of stats.topCreators.slice(0, 12)) {
      lines.push(`| ${escapeMdCell(c.name)} | ${c.count} | ${c.avgRating || '—'} | ${escapeMdCell(c.titles.slice(0, 3).join(' / '))} |`);
    }
    lines.push('');
  }

  const rc = stats.ratingContrasts;
  if (rc.consensusFavorites.length || rc.underratedGems.length || rc.overratedDissent.length) {
    lines.push('## 六、评分洞察');
    lines.push('');
    lines.push(`> 口径说明：基于同时具备个人星级与豆瓣评分的 **${rc.comparedCount}** 部书影音作品，将 5 星制折算为 10 分制（星级 × 2）与豆瓣评分对比。`);
    lines.push('');
    if (rc.consensusFavorites.length) {
      lines.push('### 神作共识（我打 5 星 & 豆瓣 ≥ 8.5）');
      for (const x of rc.consensusFavorites.slice(0, 5)) {
        lines.push(`- **${escapeMdCell(x.title)}**（${x.mediaLabel}，豆瓣 ${x.doubanRating}）`);
      }
      lines.push('');
    }
    if (rc.underratedGems.length) {
      lines.push('### 私藏宝藏（我的评分显著高于豆瓣大众均分）');
      for (const x of rc.underratedGems.slice(0, 5)) {
        lines.push(`- **${escapeMdCell(x.title)}**（${x.mediaLabel}，我 ${x.myRating}★ / 豆瓣 ${x.doubanRating}，差值 +${x.delta}）`);
      }
      lines.push('');
    }
    if (rc.overratedDissent.length) {
      lines.push('### 逆风拔草（豆瓣高分但我给分克制）');
      for (const x of rc.overratedDissent.slice(0, 5)) {
        lines.push(`- **${escapeMdCell(x.title)}**（${x.mediaLabel}，我 ${x.myRating}★ / 豆瓣 ${x.doubanRating}，差值 ${x.delta}）`);
      }
      lines.push('');
    }
  }

  if (stats.decadesDistribution.length) {
    lines.push('## 七、作品年代分布');
    lines.push('');
    lines.push(stats.decadesDistribution.map((d) => `${d.decade}：${d.count} 部`).join(' | '));
    lines.push('');
  }

  return lines.join('\n');
}
