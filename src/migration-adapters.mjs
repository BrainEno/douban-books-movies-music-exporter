// 豆瓣书影音导出工具 - 跨平台迁移导出适配器（Issue #28）
// 零浏览器 DOM 依赖，可直接导入 Node.js 单元测试。
// 参考 Doubak（doubak-export-adapters）的纯函数零依赖设计：
// 将豆瓣统一条目模型转换为以下平台可直接导入的标准 CSV：
//   1. Letterboxd（电影）：Title,Year,Rating,WatchedDate,Review,Tags,Rewatch,imdbID
//   2. Goodreads（书籍）：Title,Author,ISBN,ISBN13,My Rating,Average Rating,Publisher,Binding,Number of Pages,Year Published,Date Read,Bookshelves,Exclusive Shelf,My Review
//   3. NeoDB / 通用迁移（书影音）：media_type,title,year,status,rating,marked_at,comment,tags,visibility,douban_url,isbn,imdb

import { escapeCsvValue, resolveItemMediaType } from './export-pure.mjs';
import { createZip, utf8Bytes } from './zip-builder.mjs';

export const LETTERBOXD_HEADERS = Object.freeze([
  'Title',
  'Year',
  'Rating',
  'WatchedDate',
  'Review',
  'Tags',
  'Rewatch',
  'imdbID',
]);

export const GOODREADS_HEADERS = Object.freeze([
  'Title',
  'Author',
  'ISBN',
  'ISBN13',
  'My Rating',
  'Average Rating',
  'Publisher',
  'Binding',
  'Number of Pages',
  'Year Published',
  'Date Read',
  'Bookshelves',
  'Exclusive Shelf',
  'My Review',
]);

export const NEODB_HEADERS = Object.freeze([
  'media_type',
  'title',
  'year',
  'status',
  'rating',
  'marked_at',
  'comment',
  'tags',
  'visibility',
  'douban_url',
  'isbn',
  'imdb',
]);

/**
 * 将常见日期文本归一为 ISO 日期 YYYY-MM-DD（无法识别时返回空串）。
 * @param {string|number|null|undefined} value
 * @returns {string}
 */
export function toIsoDate(value) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  const m = text.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * 提取合法的 4 位年份（1000..2100）。
 * @param {object} item
 * @returns {string}
 */
function extractYear(item) {
  const raw = String((item && (item.year || item.dateText)) || '').trim();
  const m = raw.match(/\b(1\d{3}|20\d{2}|2100)\b/);
  return m ? m[1] : '';
}

/**
 * 豆瓣 1–5 星评分校验归一化。
 * @param {string|number|null|undefined} value
 * @returns {string}
 */
export function normalizeRating5(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 5) return '';
  return String(num);
}

/**
 * 豆瓣 10 分制大众评分按比例换算为 5 分制（Goodreads Average Rating）。
 * @param {string|number|null|undefined} value
 * @returns {string}
 */
export function scaleRating10To5(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0 || num > 10) return '';
  return (num / 2).toFixed(2);
}

/**
 * 提取并拆分 ISBN-10 / ISBN-13。
 * @param {object} item
 * @returns {{isbn10: string, isbn13: string}}
 */
export function extractIsbnPair(item) {
  const raw = String((item && (item.isbn || item.identifier)) || '')
    .toUpperCase()
    .replace(/[^0-9X]/g, '');
  if (raw.length === 13 && /^(978|979)/.test(raw)) {
    return { isbn10: '', isbn13: raw };
  }
  if (raw.length === 10) {
    return { isbn10: raw, isbn13: '' };
  }
  return { isbn10: '', isbn13: '' };
}

function normalizeTagsArray(item) {
  if (!item || !Array.isArray(item.tags)) return [];
  const seen = new Set();
  const out = [];
  for (const t of item.tags) {
    const clean = String(t ?? '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
  }
  return out;
}

function mapGoodreadsShelf(status) {
  const s = String(status ?? '').trim().toLowerCase();
  if (s === '读过' || s === 'collect' || s === 'read') return 'read';
  if (s === '在读' || s === 'do' || s === 'currently-reading' || s === 'reading') return 'currently-reading';
  if (s === '想读' || s === 'wish' || s === 'to-read' || s === 'toread') return 'to-read';
  return 'read';
}

function mapNeoDbStatus(status) {
  const s = String(status ?? '').trim().toLowerCase();
  if (['读过', '看过', '听过', 'collect', 'complete', 'done', 'finished'].includes(s)) return 'complete';
  if (['在读', '在看', '在听', 'do', 'progress', 'doing', 'reading', 'watching', 'listening'].includes(s)) return 'progress';
  if (['想读', '想看', '想听', 'wish', 'wishlist', 'want', 'to-read'].includes(s)) return 'wishlist';
  return '';
}

function rowsToCsv(headers, rows) {
  const lines = [headers.map(escapeCsvValue).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsvValue).join(','));
  }
  return `\uFEFF${lines.join('\r\n')}`;
}

/**
 * 构造 Letterboxd 官方标准导入 CSV（仅处理 movie 条目）。
 * @param {object[]} items
 * @returns {{csv: string, count: number}}
 */
export function buildLetterboxdCsv(items) {
  const movies = (Array.isArray(items) ? items : []).filter((i) => resolveItemMediaType(i) === 'movie');
  const rows = movies.map((item) => {
    const tags = normalizeTagsArray(item).join(', ');
    const imdb = String(item.imdb || '').trim();
    return [
      String(item.title || '').trim(),
      extractYear(item),
      normalizeRating5(item.myRating),
      toIsoDate(item.markedAt),
      String(item.comment || '').trim(),
      tags,
      'false',
      /^tt\d+$/i.test(imdb) ? imdb : '',
    ];
  });
  return {
    csv: rowsToCsv(LETTERBOXD_HEADERS, rows),
    count: rows.length,
  };
}

/**
 * 构造 Goodreads 官方标准导入 CSV（仅处理 book 条目）。
 * @param {object[]} items
 * @returns {{csv: string, count: number}}
 */
export function buildGoodreadsCsv(items) {
  const books = (Array.isArray(items) ? items : []).filter((i) => resolveItemMediaType(i) === 'book');
  const rows = books.map((item) => {
    const { isbn10, isbn13 } = extractIsbnPair(item);
    const author = String(item.author || item.creators || '').trim();
    const shelf = mapGoodreadsShelf(item.status);
    const tags = normalizeTagsArray(item);
    const bookshelves = tags.join(', ');
    const pages = String(item.pages || '').replace(/[^\d]/g, '');
    return [
      String(item.title || '').trim(),
      author,
      isbn10,
      isbn13,
      normalizeRating5(item.myRating),
      scaleRating10To5(item.doubanRating),
      String(item.publisherOrStudio || item.publisher || '').trim(),
      String(item.binding || '').trim(),
      pages,
      extractYear(item),
      shelf === 'read' ? toIsoDate(item.markedAt) : '',
      bookshelves,
      shelf,
      String(item.comment || '').trim(),
    ];
  });
  return {
    csv: rowsToCsv(GOODREADS_HEADERS, rows),
    count: rows.length,
  };
}

/**
 * 构造 NeoDB / 通用跨平台迁移 CSV（支持 book / movie / music）。
 * @param {object[]} items
 * @returns {{csv: string, count: number}}
 */
export function buildNeoDbCsv(items) {
  const supported = new Set(['book', 'movie', 'music']);
  const targets = (Array.isArray(items) ? items : []).filter((i) => supported.has(resolveItemMediaType(i)));
  const rows = targets.map((item) => {
    const media = resolveItemMediaType(item);
    const { isbn10, isbn13 } = extractIsbnPair(item);
    const imdb = String(item.imdb || '').trim();
    return [
      media,
      String(item.title || '').trim(),
      extractYear(item),
      mapNeoDbStatus(item.status),
      normalizeRating5(item.myRating),
      toIsoDate(item.markedAt),
      String(item.comment || '').trim(),
      normalizeTagsArray(item).join(' / '),
      String(item.visibility || '').trim(),
      String(item.link || '').trim(),
      isbn13 || isbn10,
      /^tt\d+$/i.test(imdb) ? imdb : '',
    ];
  });
  return {
    csv: rowsToCsv(NEODB_HEADERS, rows),
    count: rows.length,
  };
}

/**
 * 生成跨平台迁移文件集合（仅输出有数据的目标平台文件 + 说明文档）。
 * @param {object[]} items
 * @param {{datePart?: string}} [options]
 * @returns {{files: Array<{fileName: string, content: string, mimeType: string}>, stats: {letterboxd: number, goodreads: number, neodb: number}}}
 */
export function buildMigrationBundle(items, options = {}) {
  const files = [];
  const lb = buildLetterboxdCsv(items);
  const gr = buildGoodreadsCsv(items);
  const nd = buildNeoDbCsv(items);

  if (lb.count > 0) {
    files.push({
      fileName: 'letterboxd-movies.csv',
      content: lb.csv,
      mimeType: 'text/csv;charset=utf-8;',
    });
  }
  if (gr.count > 0) {
    files.push({
      fileName: 'goodreads-books.csv',
      content: gr.csv,
      mimeType: 'text/csv;charset=utf-8;',
    });
  }
  if (nd.count > 0) {
    files.push({
      fileName: 'neodb-migration.csv',
      content: nd.csv,
      mimeType: 'text/csv;charset=utf-8;',
    });
  }

  const dateLabel = options.datePart || new Date().toISOString().slice(0, 10);
  const readme = [
    `豆瓣跨平台迁移导出包（生成日期：${dateLabel}）`,
    '',
    '包含文件与统计：',
    `- letterboxd-movies.csv：${lb.count} 部电影（适用于 Letterboxd -> Settings -> Import & Export）`,
    `- goodreads-books.csv：${gr.count} 本书籍（适用于 Goodreads -> My Books -> Import and export）`,
    `- neodb-migration.csv：${nd.count} 条书影音记录（含豆瓣原链、评分、状态、标签与可见性，适用于 NeoDB 或自建迁移脚本）`,
    '',
    '说明：',
    '- 所有 CSV 均使用 UTF-8 BOM 编码，并启用电子表格公式注入防护。',
    '- 日期已统一归一为 YYYY-MM-DD；Goodreads 的 Average Rating 已按 10 分制 -> 5 分制比例换算。',
  ].join('\n');

  files.push({
    fileName: 'README-migration.txt',
    content: readme,
    mimeType: 'text/plain;charset=utf-8;',
  });

  return {
    files,
    stats: {
      letterboxd: lb.count,
      goodreads: gr.count,
      neodb: nd.count,
    },
  };
}

/**
 * 将跨平台迁移包打成单个 zip（Uint8Array）。
 * @param {object[]} items
 * @param {{baseName?: string, datePart?: string}} [options]
 * @returns {{fileName: string, content: Uint8Array, mimeType: string, stats: {letterboxd: number, goodreads: number, neodb: number}}|null}
 */
export function buildMigrationZip(items, options = {}) {
  const bundle = buildMigrationBundle(items, options);
  if (bundle.stats.letterboxd === 0 && bundle.stats.goodreads === 0 && bundle.stats.neodb === 0) {
    return null;
  }
  const datePart = options.datePart || new Date().toISOString().slice(0, 10);
  const baseName = options.baseName || `douban-migration-${datePart}`;
  const entries = bundle.files.map((f) => ({
    name: f.fileName,
    data: utf8Bytes(f.content),
  }));
  return {
    fileName: `${baseName}.zip`,
    content: createZip(entries),
    mimeType: 'application/zip',
    stats: bundle.stats,
  };
}
