// 豆瓣书影音导出工具 - 纯逻辑模块
// 所有函数均不依赖浏览器 DOM / GM_xmlhttpRequest / localStorage，
// 可直接在 Node.js 中导入测试，不需要复制生产代码。

// ============================================================
// CSV 转义与公式注入防护
// ============================================================

const FORMULA_PREFIXES = ['=', '+', '-', '@'];

export function startsWithFormulaTrigger(value) {
  const trimmed = String(value ?? '').trimStart();
  return FORMULA_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

export function escapeCsvValue(value) {
  const normalized = String(value ?? '')
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n');

  let escaped = normalized.replaceAll('"', '""');

  // 公式注入防护：前置制表符，防止电子表格将其解释为公式
  if (startsWithFormulaTrigger(escaped)) {
    escaped = `\t${escaped}`;
  }

  const shouldQuote =
    escaped.includes(',') ||
    escaped.includes('"') ||
    escaped.includes('\n');

  return shouldQuote ? `"${escaped}"` : escaped;
}

// ============================================================
// 编码检测
// ============================================================

export function detectEncodingIssues(text) {
  const str = String(text || '');
  const hasReplacement = /\uFFFD/.test(str);
  const hasControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(str);
  return {
    hasIssues: hasReplacement || hasControl,
    hasReplacementChar: hasReplacement,
    hasControlChar: hasControl,
  };
}

export function normalizeText(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================
// 统一字段 Schema
// ============================================================

export const FIELD_SCHEMA = [
  { id: 'title', label: '标题 / Name', spreadsheetKey: 'title', notionKey: 'Name', requiredForNotion: true },
  { id: 'mediaType', label: '类型 / Media Type', spreadsheetKey: 'mediaType', notionKey: 'Media Type' },
  { id: 'status', label: '标记状态 / Status', spreadsheetKey: 'status', notionKey: 'Status' },
  { id: 'creators', label: '创作者 / Creator', spreadsheetKey: 'creators', notionKey: 'Creator' },
  { id: 'author', label: '作者 / Author', spreadsheetKey: 'author', notionKey: 'Author' },
  { id: 'countryOrRegion', label: '国家/地区 / Country / Region', spreadsheetKey: 'countryOrRegion', notionKey: 'Country / Region' },
  { id: 'doubanRating', label: '豆瓣评分 / Douban Rating', spreadsheetKey: 'doubanRating', notionKey: 'Douban Rating' },
  { id: 'myRating', label: '我的评分 / My Rating', spreadsheetKey: 'myRating', notionKey: 'My Rating' },
  { id: 'markedAt', label: '标记日期 / Marked At', spreadsheetKey: 'markedAt', notionKey: 'Marked At' },
  { id: 'dateText', label: '发行/出版日期 / Release / Publish Date', spreadsheetKey: 'dateText', notionKey: 'Release / Publish Date' },
  { id: 'year', label: '年份 / Year', spreadsheetKey: 'year', notionKey: 'Year' },
  { id: 'publisherOrStudio', label: '出版社/片源地区/厂牌 / Publisher / Studio / Label', spreadsheetKey: 'publisherOrStudio', notionKey: 'Publisher / Studio / Label' },
  { id: 'identifier', label: 'ISBN/条形码/IMDb / Identifier', spreadsheetKey: 'identifier', notionKey: 'Identifier' },
  { id: 'price', label: '定价 / Price', spreadsheetKey: 'price', notionKey: 'Price' },
  { id: 'genre', label: '流派/类型 / Genre', spreadsheetKey: 'genre', notionKey: 'Genre' },
  { id: 'comment', label: '简评 / Comment', spreadsheetKey: 'comment', notionKey: 'Comment' },
  { id: 'summary', label: '摘要 / Summary', spreadsheetKey: 'summary', notionKey: 'Summary' },
  { id: 'cover', label: '封面链接 / Cover URL', spreadsheetKey: 'cover', notionKey: 'Cover URL' },
  { id: 'link', label: '条目链接 / Douban URL', spreadsheetKey: 'link', notionKey: 'Douban URL' },
  { id: 'subjectId', label: '条目ID / Subject ID', spreadsheetKey: 'subjectId', notionKey: 'Subject ID' },
  { id: 'rawInfo', label: '原始信息 / Raw Info', spreadsheetKey: 'rawInfo', notionKey: 'Raw Info' },
  { id: 'fetchStatus', label: '抓取状态 / Fetch Status', spreadsheetKey: 'fetchStatus', notionKey: 'Fetch Status' },
  { id: 'fetchError', label: '抓取错误 / Fetch Error', spreadsheetKey: 'fetchError', notionKey: 'Fetch Error' },
];

export const REQUIRED_FIELD_IDS = new Set(
  FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id),
);

export function getSpreadsheetHeaders(selectedFields) {
  return FIELD_SCHEMA.filter(
    (f) => !selectedFields || selectedFields.has(f.id),
  ).map((f) => ({
    key: f.spreadsheetKey,
    label: f.label,
  }));
}

export function getNotionHeaders(selectedFields) {
  const effectiveFields =
    selectedFields || new Set(FIELD_SCHEMA.map((f) => f.id));
  REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
  return FIELD_SCHEMA.filter((f) => effectiveFields.has(f.id)).map((f) => ({
    key: f.notionKey,
    label: f.label,
  }));
}

export function validateSelectedFields(selectedFields) {
  if (!selectedFields || selectedFields.size === 0) {
    return {
      valid: false,
      error: '至少需要选择一个字段才能导出。请勾选至少一个字段后再试。',
    };
  }
  return { valid: true };
}

// ============================================================
// 构建 CSV 行数据
// ============================================================

export function buildSpreadsheetRows(items) {
  return items.map((item) => {
    const row = {};
    FIELD_SCHEMA.forEach((f) => {
      const value =
        item[f.id] !== undefined && item[f.id] !== null
          ? item[f.id]
          : '';
      row[f.spreadsheetKey] = value;
    });
    return row;
  });
}

export function buildNotionRows(items) {
  return items.map((item) => {
    const row = {};
    FIELD_SCHEMA.forEach((f) => {
      const value =
        item[f.id] !== undefined && item[f.id] !== null
          ? item[f.id]
          : '';
      row[f.notionKey] = value;
    });
    return row;
  });
}

// ============================================================
// CSV 生成
// ============================================================

const CSV_BOM = '\uFEFF';

export function createCsvText(rows, headers) {
  const buffer = [];
  buffer.push(
    CSV_BOM +
      headers
        .map((h) => escapeCsvValue(h.label))
        .join(','),
  );
  rows.forEach((row) => {
    buffer.push(
      headers
        .map((h) => escapeCsvValue(row[h.key] ?? ''))
        .join(','),
    );
  });
  return buffer.join('\r\n');
}

// ============================================================
// 重试策略
// ============================================================

export function isRetryableError(error) {
  const msg = String(error?.message || error || '');
  if (/HTTP 429/.test(msg)) return true;
  if (/timeout/i.test(msg)) return true;
  if (/network|fetch|GM_xmlhttpRequest error/i.test(msg)) return true;
  const httpMatch = msg.match(/HTTP (\d{3})/);
  if (httpMatch) {
    const status = parseInt(httpMatch[1], 10);
    return status >= 500 || status === 429;
  }
  return false;
}

// ============================================================
// 状态合并（去重）
// ============================================================

// 按 media + subjectId 去重合并新条目到状态。
// 已存在的键不会被覆盖，确保不丢失已抓取的详情数据。
export function mergeItemsIntoState(state, newItems) {
  const existingKeys = new Set(
    state.items.map((item) => `${item.media}:${item.subjectId}`),
  );

  newItems.forEach((item) => {
    const key = `${item.media}:${item.subjectId}`;
    if (!existingKeys.has(key)) {
      state.items.push(item);
      existingKeys.add(key);
    }
  });
}

// ============================================================
// CSV 行解析（用于测试验证列数）
// ============================================================

export function parseCSVRow(row) {
  const result = [];
  let current = '';
  let inQuotes = false;
  let i = 0;
  while (i < row.length) {
    const ch = row[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < row.length && row[i + 1] === '"') {
          current += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        current += ch;
        i++;
      }
    } else {
      if (ch === ',') {
        result.push(current);
        current = '';
        i++;
      } else if (ch === '"') {
        inQuotes = true;
        i++;
      } else {
        current += ch;
        i++;
      }
    }
  }
  result.push(current);
  return result;
}

// ============================================================
// 测试数据生成器
// ============================================================

export function generateTestItems(count = 200) {
  const items = [];
  const mediaTypes = ['book', 'movie', 'music'];
  const statuses = ['collect', 'wish'];
  const japaneseTitles = [
    '東のエデン',
    '機動戦士ガンダム',
    '君の名は。',
    '東京喰種',
    '鬼滅の刃',
  ];
  const chineseTitles = [
    '三体',
    '活着',
    '平凡的世界',
    '围城',
    '小王子',
  ];
  let id = 1;
  for (let i = 0; i < count; i++) {
    const media = mediaTypes[i % 3];
    const status = statuses[i % 2];
    const titlePool =
      media === 'book' ? chineseTitles : japaneseTitles;
    const title = `${titlePool[i % titlePool.length]} ${i + 1}`;
    items.push({
      media,
      status,
      title,
      creators: `作者${i % 10}`,
      author: i % 3 === 0 ? `作者${i % 10}` : '',
      countryOrRegion: i % 2 === 0 ? '中国' : '日本',
      doubanRating: String((7 + (i % 3)) + '.' + (i % 10)),
      myRating: String((i % 5) + 1),
      markedAt: `2024-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')}`,
      dateText: `202${i % 5}-0${i % 9 + 1}-1${i % 9}`,
      year: String(2020 + (i % 5)),
      publisherOrStudio: `出版社${i % 5}`,
      identifier: `ISBN-${100000 + i}`,
      price: `¥${i % 100 + 10}`,
      genre: i % 2 === 0 ? '小说' : '动画',
      comment: `这是第 ${i + 1} 条的简评`,
      summary: `这是第 ${i + 1} 条的详细摘要，包含中文、日文（東のエデン）和特殊字符。`,
      cover: `https://img.doubanio.com/subject/${100000 + i}.jpg`,
      link: `https://book.douban.com/subject/${100000 + i}/`,
      subjectId: String(100000 + i),
      fetchStatus: 'completed',
      fetchError: '',
      encodingStatus: 'ok',
      rawInfo: { key: 'value', index: i },
    });
  }
  // 注入特殊字符条目
  items[0].title = '测试, 逗号 和 "引号"';
  items[1].title = '=CMD|\'/C calc\'!A0';
  items[2].title = '测试换行\n第二行';
  items[3].title = '日文：東のエデン、繁体：繁體中文、特殊：©®™';
  items[4].title = '';
  items[5].title = null;
  return items;
}

// ============================================================
// 排序辅助函数（从 script.js IIFE 提取，供 export-builder.mjs 使用）
// ============================================================

export function normalizeSortText(value) {
  return normalizeText(value).toLowerCase();
}

export function normalizeSortYear(value) {
  const year = Number(
    (String(value || '').match(/\d{4}/) || ['0'])[0]
  );
  return Number.isFinite(year) ? year : 0;
}

export function sortItemsForArchive(items) {
  return [...items].sort((a, b) => {
    const mediaCompare = normalizeSortText(
      a.media
    ).localeCompare(
      normalizeSortText(
        b.media
      ),
      'zh'
    );
    if (mediaCompare !== 0) {
      return mediaCompare;
    }
    const creatorCompare = normalizeSortText(
      a.creators
    ).localeCompare(
      normalizeSortText(
        b.creators
      ),
      'zh'
    );
    if (creatorCompare !== 0) {
      return creatorCompare;
    }
    const countryCompare = normalizeSortText(
      a.countryOrRegion
    ).localeCompare(
      normalizeSortText(
        b.countryOrRegion
      ),
      'zh'
    );
    if (countryCompare !== 0) {
      return countryCompare;
    }
    const yearCompare = normalizeSortYear(
      a.year
    ) - normalizeSortYear(
      b.year
    );
    if (yearCompare !== 0) {
      return yearCompare;
    }
    return normalizeSortText(
      a.title
    ).localeCompare(
      normalizeSortText(
        b.title
      ),
      'zh'
    );
  });
}
