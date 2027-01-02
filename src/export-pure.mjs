// 豆瓣书影音导出工具 - 纯逻辑模块
import { cleanDoubanText, hasMojibakePattern } from './text-encoding.mjs';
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
  const hasMojibake = hasMojibakePattern(str);
  return {
    hasIssues: hasReplacement || hasControl || hasMojibake,
    hasReplacementChar: hasReplacement,
    hasControlChar: hasControl,
    hasMojibakePattern: hasMojibake,
  };
}

export function normalizeText(text) {
  return cleanDoubanText(text);
}

/**
 * 列表页 `.date` 单元格里读到的文本 → 存档里的 `markedAt`（第 14 轮 P1）
 *
 * 旧实现是 `normalizeText(text).replaceAll('-', '/')`：把豆瓣本来写的 `2017-11-16`
 * **主动**改成 `2017/11/16`（多半是照顾 Excel 的区域设置）。代价是每一种下游都要再归一一次，
 * 而 Notion 会直接拒收斜杠形状——用户交付文件里影视 914 条、音乐 544 条标记日期整列变空，
 * 根子就在这一行（`docs/REPORT-ROUND13.md` §3/§4：v2.7.0 是在导出层补救，这里是把源头改对）。
 *
 * 现在的规则（**只统一形状，不判断合法性、不丢信息**）：
 *   - `2017/11/16`      → `2017-11-16`（只在「年/月[日]」确实成形状时才转，
 *                          普通文本里的斜杠——比如 `C+/-.`、`A/B 版`——一字不动）
 *   - `2017/11`         → `2017-11`（只到月就留着只到月，补 01 是 Notion 交付层的事）
 *   - `2017/11/16 22:20:20` → `2017-11-16 22:20:20`（时间部分保留，各交付层自己决定要不要）
 *   - `待出版` / `978-7-02-004258-1` / 空串 → 原样返回
 * 「这是不是一个真实存在的日子」仍由 `notion-builder` 的 `extractCalendarDate` 判定，
 * 两处各司其职：抓取点负责形状一致，交付层负责能不能写出去。
 */
export function normalizeMarkedAtText(value) {
  const text = normalizeText(value);
  if (!text) return '';
  return text.replace(/(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?/g, (_match, year, month, day) => {
    const mm = String(month).padStart(2, '0');
    return day ? `${year}-${mm}-${String(day).padStart(2, '0')}` : `${year}-${mm}`;
  });
}

// ============================================================
// 媒体类型统一（P0-2 / P0-3 的共同根因：字段命名双轨）
// ============================================================

// 历史原因导致条目对象同时存在两种写法：
//   - 书影音链路（parseCurrentPageItems / parseDetailByMedia / buildEmptyItem）写 `media`
//   - 日记链路（parseNoteItems / parseNoteDetail）写 `mediaType`
// 约定：**`media` 是唯一真源**，`mediaType` 只作为导出列别名存在，
// 由本模块在生成行数据时派生，任何新增生产者都必须写 `media`。
export const NOTE_MEDIA = 'note';

export function resolveItemMediaType(item) {
  if (!item || typeof item !== 'object') return '';
  const primary = item.media;
  const alias = item.mediaType;
  const raw = primary !== undefined && primary !== null && String(primary).trim() !== ''
    ? primary
    : alias;
  return String(raw || '').trim().toLowerCase();
}

export function isNoteItem(item) {
  return resolveItemMediaType(item) === NOTE_MEDIA;
}

// 给条目补齐 media / mediaType 两个字段（不改动其它字段），用于状态归一化与持久化。
export function withMediaTypeAliases(item) {
  const media = resolveItemMediaType(item);
  if (!media) return item;
  return Object.assign({}, item, { media, mediaType: media });
}

// ============================================================
// 单元格取值与序列化（P0-3 / P0-4）
// ============================================================

// 表格类导出（CSV / Notion CSV / XLSX）里不能出现 [object Object]：
// 对象与数组统一序列化为 JSON 字符串，保持数据可被下游重新解析；
// 字符串/数字/布尔原样透传。
// 注意：只影响"导出的单元格值"，JSON 备份仍保留原始对象形态（不改数据源）。
export function toCellText(value) {
  if (value === undefined || value === null) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch (_) {
      // 循环引用等极端情况：退化为可读标记而不是抛错中断整次导出
      return '[unserializable]';
    }
  }
  // 原始类型保持原样：数字/布尔交给 CSV 与 XLSX 层自行处理，
  // 免得把 0 变成 "0" 之后下游（如 Excel 数值列）反而失去类型。
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value;
  }
  if (typeof value === 'function' || typeof value === 'symbol') return String(value);
  return String(value);
}

// 统一的字段取值入口：mediaType 由 media 派生，其它字段直接读取并按类型序列化。
// 把"图片 / 视频 / 关联条目"这类对象数组压成一个人类可读、表格可粘的字符串。
// 用 ' | ' 而不是 ','：豆瓣 alt 文本里逗号很多，拆列会毁掉 Notion 的 multi-select。
function linkArrayToText(list, labelKeys) {
  if (!Array.isArray(list) || !list.length) return '';
  return list
    .map((entry) => {
      if (!entry) return '';
      if (typeof entry === 'string') return entry;
      const label = labelKeys.map((k) => entry[k]).find((v) => v && String(v).trim());
      const url = entry.url || entry.link || entry.href || '';
      if (!url) return label ? String(label) : '';
      return label && String(label) !== String(url) ? `${label}: ${url}` : String(url);
    })
    .filter(Boolean)
    .join(' | ');
}

export function getFieldValue(item, fieldId) {
  if (!item || typeof item !== 'object') return '';
  if (fieldId === 'mediaType') {
    const alias = toCellText(item.mediaType);
    return alias !== '' ? alias : resolveItemMediaType(item);
  }
  // 日记专属字段。审计发现（CODE_REVIEW.md §9）：FIELD_SCHEMA 原来**完全没有这几列**，
  // 于是"导出日记到 CSV / Notion / XLSX"拿到的只有标题和链接 —— 正文、标签、
  // 发布时间、图片全部丢失，导入 Notion 后是一堆空页。
  if (fieldId === 'bodyMarkdown') {
    const body = item.bodyMarkdown || item.bodyText || '';
    return typeof body === 'string' ? body : toCellText(body);
  }
  if (fieldId === 'tags') {
    return Array.isArray(item.tags) ? item.tags.filter(Boolean).join(' / ') : toCellText(item.tags);
  }
  if (fieldId === 'images') return linkArrayToText(item.images, ['alt', 'title']);
  if (fieldId === 'videos') return linkArrayToText(item.videos, ['title', 'alt']);
  if (fieldId === 'embeddedLinks') return linkArrayToText(item.embeddedLinks, ['text', 'title']);
  if (fieldId === 'publishedAt') {
    // 日记的发布时间字段名历史上叫 publishedAt；缺失时退回 dateText（列表页可能抓到）
    return toCellText(item.publishedAt || item.dateText || '');
  }
  // ---- 广播专属 ----
  if (fieldId === 'repost') {
    const r = item.repost;
    if (!r || typeof r !== 'object') return '';
    // 表格单元格里要的是"转播自谁 + 原文摘要"，不是整个 JSON
    const who = r.author ? `转播自 @${r.author}` : (r.id ? `转播自广播 ${r.id}` : '转播自原文');
    const text = typeof r.text === 'string' ? r.text.replace(/\s+/g, ' ').trim() : '';
    const snippet = text.length > 80 ? `${text.slice(0, 80)}…` : text;
    const link = r.link || '';
    return [who, snippet, link].filter(Boolean).join(' — ');
  }
  if (fieldId === 'subjectRef') {
    const s = item.subjectRef;
    if (!s || typeof s !== 'object') return '';
    const parts = [s.title, s.url, s.rating ? `${s.rating} 星` : ''].filter(Boolean);
    return parts.join(' | ');
  }
  if (fieldId === 'activityLabel') return toCellText(item.activityLabel || item.activity || '');
  if (fieldId === 'visibility') {
    if (item.visibility) return toCellText(item.visibility);
    // 抓取失败/内容为空的广播要在表格里看得见"为什么这行是空的"，
    // 否则用户以为脚本漏抓了（审计里 CSV 版日记就是这个问题）
    return item.fetchStatus === 'failed' ? 'unavailable' : '';
  }
  return toCellText(item[fieldId]);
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
  // 第 9 轮 §二：详情页真正能拿到、但原来根本没进模型的字段。
  // 电影拆成 导演 / 编剧 / 主演 三个角色（旧实现只有笼统「创作者」，
  // 于是"编剧"列着导演的名字、"主演"永远空）；书页有 装帧/页数/丛书；
  // 音乐页有 介质/唱片数；IMDb 单列，不再和 ISBN/条形码挤在「identifier」里。
  { id: 'originalTitle', appliesTo: ['book'], label: '原作名 / Original Title', spreadsheetKey: 'originalTitle', notionKey: 'Original Title' },
  { id: 'language', appliesTo: ['movie'], label: '语言 / Language', spreadsheetKey: 'language', notionKey: 'Language' },
  { id: 'director', appliesTo: ['movie'], label: '导演 / Director', spreadsheetKey: 'director', notionKey: 'Director' },
  { id: 'writers', appliesTo: ['movie'], label: '编剧 / Writer', spreadsheetKey: 'writers', notionKey: 'Writer' },
  { id: 'casts', appliesTo: ['movie'], label: '主演 / Cast', spreadsheetKey: 'casts', notionKey: 'Cast' },
  { id: 'imdb', appliesTo: ['movie'], label: 'IMDb 编号 / IMDb ID', spreadsheetKey: 'imdb', notionKey: 'IMDb ID' },
  { id: 'binding', appliesTo: ['book'], label: '装帧 / Binding', spreadsheetKey: 'binding', notionKey: 'Binding' },
  { id: 'pages', appliesTo: ['book'], label: '页数 / Pages', spreadsheetKey: 'pages', notionKey: 'Pages' },
  { id: 'series', appliesTo: ['book'], label: '丛书 / Series', spreadsheetKey: 'series', notionKey: 'Series' },
  { id: 'edition', appliesTo: ['book'], label: '版次 / Edition', spreadsheetKey: 'edition', notionKey: 'Edition' },
  { id: 'medium', appliesTo: ['music'], label: '介质 / Format', spreadsheetKey: 'medium', notionKey: 'Format' },
  { id: 'discCount', appliesTo: ['music'], label: '唱片数 / Discs', spreadsheetKey: 'discCount', notionKey: 'Discs' },
  { id: 'subjectId', label: '条目ID / Subject ID', spreadsheetKey: 'subjectId', notionKey: 'Subject ID' },
  { id: 'rawInfo', label: '原始信息 / Raw Info', spreadsheetKey: 'rawInfo', notionKey: 'Raw Info' },
  { id: 'encodingStatus', label: '编码状态 / Encoding Status', spreadsheetKey: 'encodingStatus', notionKey: 'Encoding Status' },
  { id: 'fetchStatus', label: '抓取状态 / Fetch Status', spreadsheetKey: 'fetchStatus', notionKey: 'Fetch Status' },
  { id: 'fetchError', label: '抓取错误 / Fetch Error', spreadsheetKey: 'fetchError', notionKey: 'Fetch Error' },
];

// ============================================================
// 日记专属字段（只在本次导出的条目里真的存在日记时才加入表头）
//
// 为什么不塞进 FIELD_SCHEMA 常驻：书影音条目这些列 100% 是空的，
// 24 列里凭空多出 6 列空值，无论是 Excel 筛选还是 Notion 属性表都只会添乱。
// 所以由 getSpreadsheetHeaders/getNotionHeaders 根据 includeNoteFields 决定是否出现。
// ============================================================
export const NOTE_FIELD_SCHEMA = [
  { id: 'bodyMarkdown', label: '正文 / Body', spreadsheetKey: 'bodyMarkdown', notionKey: 'Body' },
  { id: 'publishedAt', label: '发布时间 / Published At', spreadsheetKey: 'publishedAt', notionKey: 'Published At' },
  { id: 'tags', label: '标签 / Tags', spreadsheetKey: 'tags', notionKey: 'Tags' },
  { id: 'images', label: '图片链接 / Image URLs', spreadsheetKey: 'images', notionKey: 'Image URLs' },
  { id: 'videos', label: '视频链接 / Video URLs', spreadsheetKey: 'videos', notionKey: 'Video URLs' },
  { id: 'embeddedLinks', label: '关联条目 / Linked Subjects', spreadsheetKey: 'embeddedLinks', notionKey: 'Linked Subjects' },
];

export const NOTE_FIELD_IDS = new Set(NOTE_FIELD_SCHEMA.map((f) => f.id));

// ============================================================
// 广播专属字段（与日记同一套"按需出现"规则）
//
// 广播没有"豆瓣评分/发行日期"这些书影音列，但有活动时间、转发关系、
// 卡片条目等自己的结构。仍然不塞进 FIELD_SCHEMA 常驻：书影音导出
// 多出 8 列空值只会让表更难用。
// ============================================================
export const BROADCAST_MEDIA = 'broadcast';

export function isBroadcastItem(item) {
  return resolveItemMediaType(item) === BROADCAST_MEDIA;
}

export const BROADCAST_FIELD_SCHEMA = [
  { id: 'activityLabel', label: '动态类型 / Activity', spreadsheetKey: 'activityLabel', notionKey: 'Activity' },
  { id: 'publishedAt', label: '发布时间 / Published At', spreadsheetKey: 'publishedAt', notionKey: 'Published At' },
  { id: 'bodyMarkdown', label: '广播内容 / Body', spreadsheetKey: 'bodyMarkdown', notionKey: 'Body' },
  { id: 'repost', label: '转播来源 / Repost Of', spreadsheetKey: 'repost', notionKey: 'Repost Of' },
  { id: 'subjectRef', label: '关联条目 / Linked Subject', spreadsheetKey: 'subjectRef', notionKey: 'Linked Subject' },
  { id: 'images', label: '图片链接 / Image URLs', spreadsheetKey: 'images', notionKey: 'Image URLs' },
  { id: 'videos', label: '视频链接 / Video URLs', spreadsheetKey: 'videos', notionKey: 'Video URLs' },
  { id: 'embeddedLinks', label: '内嵌链接 / Links', spreadsheetKey: 'embeddedLinks', notionKey: 'Links' },
  { id: 'broadcastId', label: '广播ID / Broadcast ID', spreadsheetKey: 'broadcastId', notionKey: 'Broadcast ID' },
  { id: 'visibility', label: '可见性 / Visibility', spreadsheetKey: 'visibility', notionKey: 'Visibility' },
];

export const BROADCAST_FIELD_IDS = new Set(BROADCAST_FIELD_SCHEMA.map((f) => f.id));

export function effectiveSchema(options) {
  // 日记列与广播列互不干扰：混合导出（一次跑完 广播+日记）时两组都出现，
  // 各自只在对应类型的行上有值——这比"为了少两列而丢掉正文"要好。
  const includeNote = Boolean(options && options.includeNoteFields);
  const includeBroadcast = Boolean(options && options.includeBroadcastFields);
  // 媒体专属列（导演 / 装帧 / 介质 …）只在批次里真有那种条目时出现。
  // 不这么做的话，"只导出书"的 CSV 会挂着 导演/编剧/主演/介质 四列永久空白 ——
  // 正是这一轮要消掉的"空列墙"。options.medias 缺省时一律保留（宁可多列也不悄悄丢字段）。
  const medias = options && options.medias ? new Set(options.medias) : null;
  const scoped = medias
    ? FIELD_SCHEMA.filter((f) => !f.appliesTo || f.appliesTo.some((m) => medias.has(m)))
    : FIELD_SCHEMA;
  if (!includeNote && !includeBroadcast) return scoped;
  const merged = scoped.concat(
    includeNote ? NOTE_FIELD_SCHEMA : [],
    includeBroadcast ? BROADCAST_FIELD_SCHEMA : []
  );
  // 两组扩展字段有同名 id（publishedAt / bodyMarkdown / images / videos / embeddedLinks）。
  // 不去重的后果很具体：CSV 出现两个「发布时间 / Published At」表头，
  // 导入 Notion 时第二列会被改名成 "... (1)"，用户以为数据错乱。
  const seen = new Set();
  const out = [];
  for (const field of merged) {
    if (seen.has(field.id)) continue;
    seen.add(field.id);
    out.push(field);
  }
  return out;
}

// ============================================================
// 按类别的字段候选（第 15 轮 · 用户体验）
//
// 用户实测反馈：导出「我听过的音乐」时，字段对话框里仍然挂着
// 装帧 / 页数 / 丛书 / 原作名 / 出版社 这些**书籍才有**的列，得手动一个个取消。
// 根因有两层：
//   1. `appliesTo` 只标了 12 个字段（导演/装帧/介质…），剩下 20 个"通用"列里
//      有一批其实**只有一种媒体会填**（如 author 只有书页会填、
//      price 只有书页与唱片会填、genre 书页根本不填）；
//   2. 字段对话框（`collectFieldOptions`）当时是把整个 FIELD_SCHEMA 原样列出来，
//      连已有的 `appliesTo` 都没看。
// 这份表把"哪些列在这个类别下永远为空"写成一个真源（依据：详情页解析分支
// `if (media === 'book'/'movie'/'music')` 里实际赋值的字段），
// 对话框与列名注释都读它，不再各写一套。
// ============================================================

export const SUBJECT_MEDIA = Object.freeze(['book', 'movie', 'music']);

/** 同一个 id 在不同媒体下的中文叫法（只影响对话框里的说明，不改导出列名） */
export const MEDIA_FIELD_LABELS = Object.freeze({
  book: Object.freeze({
    mediaType: `\u5a92\u4f53\u7c7b\u578b\uff08\u672c\u6b21\u56fa\u5b9a\u4e3a \u4e66\u7c4d\uff09`,
    title: '\u4e66\u540d / Title',
    status: '\u9605\u8bfb\u72b6\u6001 / Status',
    creators: '\u4f5c\u8005\uff08\u4e0e\u300c\u4f5c\u8005 / Author\u300d\u540c\u503c\uff09',
    author: '\u4f5c\u8005 / Author',
    publisherOrStudio: '\u51fa\u7248\u793e / Publisher',
    identifier: 'ISBN',
    dateText: '\u51fa\u7248\u65e5\u671f / Publication Date',
    year: '\u51fa\u7248\u5e74\u4efd / Publication Year',
    cover: '\u5c01\u9762 / Cover',
    summary: '\u5185\u5bb9\u7b80\u4ecb / Summary',
    price: '\u5b9a\u4ef7 / Price',
  }),
  movie: Object.freeze({
    mediaType: `\u5a92\u4f53\u7c7b\u578b\uff08\u672c\u6b21\u56fa\u5b9a\u4e3a \u5f71\u89c6\uff09`,
    title: '\u7247\u540d / Title',
    status: '\u89c2\u770b\u72b6\u6001 / Status',
    creators: '\u5bfc\u6f14\uff08\u4e3b\u521b\u515c\u5e95\uff09 / Creator',
    publisherOrStudio: '\u5236\u7247\u56fd\u5bb6/\u5730\u533a\uff08\u4e0e\u4e0b\u5217\u540c\u503c\uff09',
    identifier: 'IMDb \u7f16\u53f7\uff08\u4e0e IMDb \u540c\u503c\uff09',
    dateText: '\u4e0a\u6620\u65e5\u671f / Release Date',
    year: '\u4e0a\u6620\u5e74\u4efd / Year',
    genre: '\u7c7b\u578b / Genre',
    cover: '\u6d77\u62a5 / Cover',
    summary: '\u5267\u60c5\u7b80\u4ecb / Summary',
    countryOrRegion: '\u5236\u7247\u56fd\u5bb6/\u5730\u533a',
  }),
  music: Object.freeze({
    mediaType: `\u5a92\u4f53\u7c7b\u578b\uff08\u672c\u6b21\u56fa\u5b9a\u4e3a \u97f3\u4e50\uff09`,
    title: '\u4e13\u8f91\u540d\u79f0 / Title',
    status: '\u6536\u542c\u72b6\u6001 / Status',
    creators: '\u827a\u672f\u5bb6/\u8868\u6f14\u8005 / Artist',
    publisherOrStudio: '\u53d1\u884c\u5382\u724c / Label',
    identifier: '\u6761\u5f62\u7801 / Barcode',
    dateText: '\u53d1\u884c\u65e5\u671f / Release Date',
    year: '\u53d1\u884c\u5e74\u4efd / Year',
    genre: '\u6d41\u6d3e / Genre',
    countryOrRegion: '\u5531\u7247\u5730\u533a / Country',
    cover: '\u5c01\u9762 / Cover',
    summary: '\u4e13\u8f91\u7b80\u4ecb / Summary',
    price: '\u5b9a\u4ef7 / Price',
  }),
});

/**
 * 这个类别**永远不会填**的列（详情页解析分支里没有对应赋值，或被显式置空）。
 * 依据 src/userscript-entry.js 的 `if (media === 'book' | 'movie' | 'music')` 分支：
 *   · 书页把 countryOrRegion / genre 显式写成 ""；
 *   · 电影页没有 author（导演进 creators/director）、没有 定价/装帧/页数/丛书/版次；
 *   · 唱片页没有 author（表演者进 creators）、没有 装帧/页数/丛书/版次/导演/编剧/主演/IMDb/语言。
 * 注意：这里只决定**对话框默认给不给这一列**，不改导出列名，也不删字段
 * （老存档与手工勾选仍然拿得到，见 mediaFieldPlan().hidden 的"显示被隐藏的列"）。
 */
export const MEDIA_UNFILLED_FIELD_IDS = Object.freeze({
  book: Object.freeze(['countryOrRegion', 'genre', 'director', 'writers', 'casts', 'imdb', 'language', 'medium', 'discCount']),
  movie: Object.freeze(['author', 'price', 'binding', 'pages', 'series', 'edition', 'medium', 'discCount', 'originalTitle']),
  music: Object.freeze(['author', 'binding', 'pages', 'series', 'edition', 'originalTitle', 'director', 'writers', 'casts', 'imdb', 'language']),
});

const TECHNICAL_FIELD_ID_SET = new Set([
  'subjectId', 'rawInfo', 'encodingStatus', 'fetchStatus', 'fetchError',
]);

/** 这个列在这一类别下能不能有值 */
export function fieldFillsForMedia(field, media) {
  if (!field) return false;
  if (Array.isArray(field.appliesTo) && field.appliesTo.length && !field.appliesTo.includes(media)) return false;
  const unfilled = MEDIA_UNFILLED_FIELD_IDS[media];
  if (unfilled && unfilled.includes(field.id)) return false;
  return true;
}

/**
 * 某个类别的字段对话框候选。
 * @returns {{shown: Array<{key,label,required,group}>, hidden: Array<{key,label,reason}>, media: string}}
 *   options = 该类别真的能拿到值的列（对话框默认列出）；
 *   hidden  = 被自动收起的列 + 人话原因（**必须仍然可以在界面上展开勾选**，
 *             否则就复刻了第 5/6 轮那个"对话框里没有 ⇒ 永远勾不上 ⇒ 列被静默吃掉"的坑）。
 */
export function mediaFieldPlan(media, extraGroups = {}) {
  const known = SUBJECT_MEDIA.includes(media);
  const labels = MEDIA_FIELD_LABELS[media] || {};
  const shown = [];
  const hidden = [];
  for (const f of FIELD_SCHEMA) {
    const group = TECHNICAL_FIELD_ID_SET.has(f.id) ? 'tech' : 'core';
    const item = { key: f.id, label: labels[f.id] || f.label, required: Boolean(f.requiredForNotion), group };
    if (!known || fieldFillsForMedia(f, media)) {
      shown.push(item);
    } else {
      hidden.push({ key: f.id, label: f.label, reason: `${media} \u7c7b\u522b\u4e0d\u4f1a\u51fa\u73b0\u8fd9\u4e00\u5217` });
    }
  }
  // 核心列排前、诊断列排后：音乐导出时"标题/收听状态/艺术家/专辑名"要一眼看见，
  // 而不是被 rawInfo / 编码状态 挤到中间。
  const order = { core: 0, tech: 1 };
  shown.sort((a, b) => (order[a.group] - order[b.group]) || (a.required === b.required ? 0 : a.required ? -1 : 1));
  for (const [groupName, list] of Object.entries(extraGroups)) {
    for (const f of list) {
      shown.push({ key: f.id, label: `${f.label}\uff08${groupName}\uff09`, required: f.id === 'bodyMarkdown', group: 'core' });
    }
  }
  return { shown, hidden, media };
}

export const REQUIRED_FIELD_IDS = new Set(
  FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id),
);

/** 列名长度上限（一个中文列名用不到 60 字，超了基本是粘贴出错） */
export const COLUMN_LABEL_MAX = 60;

/**
 * 应用用户的自定义列名，并保证表头**不会出现同名列**。
 *
 * 为什么要在这里兜重名：改列名是用户手动做的，两个字段填同一个名字太常见了
 * （比如都想叫"评分"）。重复表头进 Notion 会被自动改名成 "评分 (1)"，
 * 用户以为是数据错乱；Excel 里两列同名也没法用。所以在本层就把冲突消掉，
 * 让 CSV / Notion CSV / XLSX 三个产物拿到的是同一套已经唯一的表头。
 *
 * @param {Array<{key:string,label:string,id?:string}>} headers
 * @param {Record<string,string>|null} columnLabels  fieldId → 新列名
 * @returns {Array<{key:string,label:string,id:string|null}>}
 */
export function applyColumnLabels(headers, columnLabels) {
  const map = columnLabels && typeof columnLabels === 'object' ? columnLabels : null;
  const used = new Set();
  const out = [];
  for (const header of headers || []) {
    let label = String(header.label == null ? '' : header.label);
    const custom = map ? map[header.id] : undefined;
    if (typeof custom === 'string' && custom.trim()) {
      // 代理对安全截断：Array.from 按码点切，避免把 emoji 截成半个
      label = Array.from(custom.trim()).slice(0, COLUMN_LABEL_MAX).join('');
    }
    let final = label;
    if (used.has(final)) {
      let n = 2;
      while (used.has(`${label} (${n})`)) n += 1;
      final = `${label} (${n})`;
    }
    used.add(final);
    out.push({ key: header.key, label: final, id: header.id == null ? null : header.id });
  }
  return out;
}

export function getSpreadsheetHeaders(selectedFields, options) {
  return applyColumnLabels(
    effectiveSchema(options).filter(
      (f) => !selectedFields || selectedFields.has(f.id),
    ).map((f) => ({
      key: f.spreadsheetKey,
      label: f.label,
      id: f.id,
    })),
    options && options.columnLabels,
  );
}

export function getNotionHeaders(selectedFields, options) {
  // 必须拷贝：早期实现把必填字段 add 进调用方传入的 Set，
  // 导致用户"只勾选 Comment"也会导出 title/summary（实测 P1-3）。
  const schema = effectiveSchema(options);
  const effectiveFields =
    selectedFields ? new Set(selectedFields) : new Set(schema.map((f) => f.id));
  REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
  return applyColumnLabels(
    schema.filter((f) => effectiveFields.has(f.id)).map((f) => ({
      key: f.notionKey,
      label: f.label,
      id: f.id,
    })),
    options && options.columnLabels,
  );
}

/**
 * 方案字段集合与"这一批才存在的专属列"对账（REPORT.md §9 第 5 条）。
 *
 * 真机现象：在书影音场景下建的方案（27 字段）拿去导广播，
 * 广播专属列（活动类型 / 转播来源 / 关联条目 / 广播 ID…）被静默裁掉，
 * 用户只看到"少了 4 列"，完全不知道是方案干的。
 *
 * 规则（刻意保守，绝不覆盖用户的显式选择）：
 *   · 方案里**提到过**这一组的任意一个字段 → 说明用户对着这组表过态，
 *     他不要的就是不要，一个都不补；
 *   · 方案对这一组**只字未提** → 极可能是建方案时这组字段还不存在
 *     （日记/广播专属列是按本次条目动态加入表头的），于是整组补齐，
 *     并把补齐了哪些告诉调用方去显示。
 *
 * @param {Iterable<string>} profileFields 方案里的字段 id
 * @param {Iterable<string>} allowedIds 本次真的能导出的字段 id
 * @param {Array<{label:string, ids:Iterable<string>}>} groups 条件字段组
 * @returns {{fields:Set<string>, filled:Array<{label:string, ids:string[]}>}}
 */
/** 判断"方案是不是全选型"的阈值：方案声明的通用字段数 ÷ 通用字段总数 */
export const EXHAUSTIVE_PLAN_RATIO = 0.6;

/**
 * "内容本身"的字段：日记/广播的正文与发布时间。
 * 它们和"多一列元数据"不是一个量级 —— 少了 ISBN 只是少一列，
 * 少了正文就是这份备份没有内容（任务书 §六-1 要求正文在所有格式里都在）。
 * 所以即便用户用的是轻量方案，这两个字段也会被带回来，并在提示里说明。
 */
export const CONTENT_ESSENTIAL_FIELD_IDS = ['bodyMarkdown', 'publishedAt'];

/**
 * 方案字段集合与"这一批才存在的专属列"对账（REPORT.md §9 第 5 条 + 第二轮任务书 §五）。
 *
 * 真机现象有两种，方向相反，都必须成立：
 *   · 在书影音场景下建的**全选型**方案（27 字段）拿去导广播，
 *     广播专属列被静默裁掉 —— 用户只看到"少了 4 列"，不知道是方案干的。→ 该补。
 *   · 用户故意建的**轻量**方案（只勾 书名/年份）拿去导日记，
 *     如果为了"内容完整"硬塞回 6 列，就等于推翻了他的显式选择。→ 不该补，但要说。
 *
 * 区分这两者的不是字段组，而是**方案自己像不像"全都要"**：
 * 声明的字段覆盖了通用字段的绝大多数 → 它没提这一组，只是因为当时这组还不存在/没看见；
 * 只声明了很少字段 → 那是刻意的取舍，尊重它，但必须把省略说出来（绝不静默）。
 *
 * @param {Iterable<string>} profileFields 方案里的字段 id
 * @param {Iterable<string>} allowedIds 本次真的能导出的字段 id
 * @param {Array<{label:string, ids:Iterable<string>}>} groups 条件字段组
 * @param {{baselineIds?: Iterable<string>, ratio?: number}} [options]
 *        baselineIds = 判断"全选型"的分母（默认通用 FIELD_SCHEMA 的 id）
 * @returns {{fields:Set<string>, filled:Array<{label:string, ids:string[]}>,
 *            omitted:Array<{label:string, ids:string[]}>, exhaustive:boolean}}
 */
export function reconcileProfileFields(profileFields, allowedIds, groups = [], options = {}) {
  const allowed = new Set(allowedIds || []);
  // declared = 方案自己选的；result = 加上补齐之后的。
  // 两者必须分开判断：日记组与广播组共用 bodyMarkdown / images 这类 id，
  // 拿"补齐后"的集合去问"方案提没提过这组"，会让前一组补齐把后一组误判成已表态。
  const declared = new Set([...(profileFields || [])].filter((id) => allowed.has(id)));
  // 一个字段都没声明 = 这不是一份方案（损坏/异常数据），不替用户猜他想要什么
  if (!declared.size) return { fields: new Set(), filled: [], partial: [], omitted: [], exhaustive: false };
  const result = new Set(declared);
  // 已经处理过的字段（跨组共享时用，避免同一条正文被两组各报一次）
  const covered = new Set();
  const filled = [];
  const omitted = [];
  let filledPartial;
  const baseline = new Set(options.baselineIds || FIELD_SCHEMA.map((f) => f.id));
  const baselineKnown = [...baseline].filter((id) => allowed.has(id) || declared.has(id));
  const hit = [...declared].filter((id) => baseline.has(id)).length;
  const exhaustive = baseline.size > 0 && declared.size > 0 && hit / Math.max(1, baselineKnown.length || baseline.size) >= (options.ratio || EXHAUSTIVE_PLAN_RATIO);
  const idSets = groups.map((g) => new Set((g && g.ids) || []));
  groups.forEach((group, index) => {
    const ids = [...(group && group.ids ? group.ids : [])].filter((id) => allowed.has(id));
    if (!ids.length) return;
    // "有没有表过态"只能看这组**独有**的字段：日记组与广播组共用 bodyMarkdown / images，
    // 用共享字段判断会让一份日记方案被误读成"用户对广播列也表过态"，
    // 于是广播列又被静默裁掉 —— 正是要修的那个毛病。
    const shared = new Set();
    idSets.forEach((other, j) => {
      if (j === index) return;
      for (const id of other) shared.add(id);
    });
    const exclusive = ids.filter((id) => !shared.has(id));
    const probe = exclusive.length ? exclusive : ids;
    if (probe.some((id) => declared.has(id))) return; // 方案对这组表过态 → 尊重它
    if (!exhaustive) {
      // 轻量方案：整组尊重它的取舍，但**正文与发布时间例外**（丢了就等于没备份内容）。
      // 例外也要说出来，不然用户仍然是在猜"这列哪来的"。
      // 只处理**还没被前面那组带进来**的字段：日记组与广播组共用 bodyMarkdown/publishedAt，
      // 不去重就会出现"广播专属列也被补了正文"这种重复又误导的提示。
      const fresh = ids.filter((id) => !covered.has(id));
      const essential = fresh.filter((id) => CONTENT_ESSENTIAL_FIELD_IDS.includes(id));
      const rest = fresh.filter((id) => !essential.includes(id));
      for (const id of essential) { result.add(id); covered.add(id); }
      if (essential.length) (filledPartial ||= []).push({ label: group.label || '专属字段', ids: essential });
      if (rest.length) omitted.push({ label: group.label || '专属字段', ids: rest });
      return;
    }
    for (const id of ids) { result.add(id); covered.add(id); }
    filled.push({ label: group.label || '专属字段', ids });
  });
  return { fields: result, filled, partial: filledPartial || [], omitted, exhaustive };
}

/**
 * 备份包里"这一个类别能导出哪些列"（真机证据 2026-12-17 run-a-enrich-off）。
 *
 * 用户在一键备份里拿到 26 列的广播表，而 JSON 行对象里明明有
 * broadcastId / activityLabel / repost / subjectRef —— 那 5 列（还有 可见性）被静默吃掉了。
 * 根因是"这一次要导哪些列"这份集合**不分媒体**，而它有两条来路：
 *   · 方案（profile）在日记页的字段对话框里建的，那份目录只有 通用列 + 日记专属列，
 *     广播专属 id 从没见过，也就永远不会被勾上；
 *   · 字段记忆 `douban_media_export_pref:fields` 是同一个键跨媒体共用（真机截图里
 *     日记页勾的 30/30 就是它），备份对话框把它原样恢复成初始勾选。
 * 两条路都会在交付时把这一类别真正有的列裁掉，所以补齐要落在交付层，不能只修对话框。
 *
 * 所以按类别交付时必须逐类别重新对账，而不是把一份 id 集合套到五个类别上。
 * 这里给出每个类别的"可用列全集"，reconcileFieldsForGroup 拿它去补。
 */
export function groupAllowedFieldIds(group) {
  const allowed = new Set(FIELD_SCHEMA.map((f) => f.id));
  const g = String(group || '');
  const hasNote = g === 'note' || g === 'mixed' || g === 'misc';
  const hasBroadcast = g === 'broadcast' || g === 'mixed' || g === 'misc';
  if (hasNote) for (const id of NOTE_FIELD_IDS) allowed.add(id);
  if (hasBroadcast) for (const id of BROADCAST_FIELD_IDS) allowed.add(id);
  return allowed;
}

/**
 * 条件字段组（日记 / 广播）——**永远把两组都交给对账逻辑**，即便本次只导其中一类。
 *
 * 看起来该只给当前那一组，但"方案对这组表过态没有"的判定依赖两组的**重叠部分**：
 * 日记与广播共用 bodyMarkdown / publishedAt / images / videos / embeddedLinks，
 * 只交一组时这些共享 id 会被算成"该组独有"，于是任何带正文的方案
 * 都会被误读成"用户对广播专属列也表过态"→ 广播专属列又被静默裁掉（真机那个毛病）。
 * 真正限制"能补哪些列"的是 allowedIds（按类别给），两组同时在场只影响判定的分母。
 */
export function groupConditionalFieldGroups() {
  return [
    { label: '日记专属列', ids: [...NOTE_FIELD_IDS] },
    { label: '广播专属列', ids: [...BROADCAST_FIELD_IDS] },
  ];
}

/**
 * 把方案字段集合按**类别**重新对账（reconcileProfileFields 的按类别包装）。
 *
 * 与 reconcileProfileFields 的分工：那个函数只管"这一批的专属列该不该补"，
 * 调用方要自己准备 allowedIds 与 groups；这里把"备份一次跑五个类别"这件事
 * 固化下来，免得装配层每处各写一套（写漏一处就是这次的 4 列丢失）。
 *
 * 保底规则：方案里的 id 一个都不在这个类别的可用列里（异常数据/跨媒体乱套方案）
 * → 退回原集合，绝不返回空表头——空表头等于交付一张没有列的 CSV。
 *
 * @param {Iterable<string>|null} profileFields 方案勾选的字段 id（null = 没方案，原样返回）
 * @param {string} group 类别键（book/movie/music/note/broadcast/mixed/misc）
 * @returns {{fields:Set<string>, filled:Array, partial:Array, omitted:Array, exhaustive:boolean, reconciled:boolean}}
 */
export function reconcileFieldsForGroup(profileFields, group) {
  if (!profileFields || typeof profileFields[Symbol.iterator] !== 'function') {
    return { fields: null, filled: [], partial: [], omitted: [], exhaustive: false, reconciled: false };
  }
  const allowed = groupAllowedFieldIds(group);
  const result = reconcileProfileFields(profileFields, allowed, groupConditionalFieldGroups());
  if (!result.fields || !result.fields.size) {
    return {
      fields: new Set(profileFields),
      filled: [],
      partial: [],
      omitted: [],
      exhaustive: false,
      reconciled: false,
    };
  }
  return { ...result, reconciled: true };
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

export function buildSpreadsheetRows(items, options) {
  const schema = effectiveSchema(options);
  return items.map((item) => {
    const row = {};
    schema.forEach((f) => {
      row[f.spreadsheetKey] = getFieldValue(item, f.id);
    });
    return row;
  });
}

export function buildNotionRows(items, options) {
  const schema = effectiveSchema(options);
  return items.map((item) => {
    const row = {};
    schema.forEach((f) => {
      row[f.notionKey] = getFieldValue(item, f.id);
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

// 被风控 / 需要登录 / 限流一类的"别再打了"信号（P1-12）。
// 与 isRetryableError 互斥：这类错误重试没有意义，应当停止整轮并保留进度。
const BLOCKED_PATTERNS = [
  /\u767B\u5F55/, /\u9A8C\u8BC1/, /\u9650\u6D41/, /\u98CE\u63A7/, /\u8BBF\u95EE\u53D7\u9650/, /\u5F02\u5E38\u8BF7\u6C42/,
  /captcha/i, /login/i, /verif/i, /robot/i, /blocked/i,
  /HTTP 403/, /HTTP 401/, /HTTP 418/, /HTTP 429/,
];

export function isBlockedError(error) {
  const msg = String((error && error.message) || error || '');
  return BLOCKED_PATTERNS.some((re) => re.test(msg));
}

// ============================================================
// 状态合并（去重）
// ============================================================

// 条目唯一键：媒体类型 + 条目 ID（日记同样走这条键，media='note'）。
export function itemStateKey(item) {
  return `${resolveItemMediaType(item)}:${item && item.subjectId ? item.subjectId : item && item.link ? item.link : ''}`;
}

// 抓取状态的"新旧"排序：completed > failed > pending > 未知。
const FETCH_STATUS_RANK = { pending: 0, failed: 1, completed: 2 };

/**
 * 合并用的"谁的抓取状态更可信"排序（参数是**条目**）。
 * 注意：src/fetch-status.mjs 里有个同名函数，参数是**状态值**，两者不是一回事，
 * 读代码时极易拿错。这里改名 itemFetchRank，旧名留作别名以防外部引用断掉。
 */
export function itemFetchRank(item) {
  const status = String((item && item.fetchStatus) || '').toLowerCase();
  return status in FETCH_STATUS_RANK ? FETCH_STATUS_RANK[status] : -1;
}

/** @deprecated 条目用 itemFetchRank；状态值用 fetch-status.mjs 的 fetchStatusRank */
export { itemFetchRank as fetchStatusRank };

// 是否应当用 newItem 覆盖已存在的 oldItem，判定顺序（自上而下短路）：
//   1) 抓取状态等级：completed > failed > pending > 未知
//      —— 修复 P0-5「重试成功的结果被 state 里旧的 failed 记录挡掉」；
//   2) 详情完整度：绝不允许用空壳（无 title 且无 link）覆盖已有详情；
//      反过来旧条目是空壳、新条目有详情时，新条目胜出；
//   3) 时间戳：带 updatedAt / timestamp 时，较新者胜出；
//   4) 以上全部并列 → 保留已在 state 中的条目（分页去重语义，同一页出现两次同一条目
//      不应来回覆盖；test_export.mjs #10 依赖该行为）。
export function shouldReplaceStateItem(oldItem, newItem) {
  const rankOld = itemFetchRank(oldItem);
  const rankNew = itemFetchRank(newItem);
  if (rankNew !== rankOld) return rankNew > rankOld;

  const hasDetailOld = String((oldItem && (oldItem.title || oldItem.link)) || '') !== '';
  const hasDetailNew = String((newItem && (newItem.title || newItem.link)) || '') !== '';
  if (!hasDetailNew && hasDetailOld) return false;
  if (hasDetailNew && !hasDetailOld) return true;

  const timeOld = Date.parse((oldItem && (oldItem.updatedAt || oldItem.timestamp)) || '') || 0;
  const timeNew = Date.parse((newItem && (newItem.updatedAt || newItem.timestamp)) || '') || 0;
  if (timeOld && timeNew && timeOld !== timeNew) return timeNew > timeOld;

  return false;
}

// 返回 { added, replaced, skipped } 便于上层记录与测试断言。
export function mergeItemsIntoState(state, newItems) {
  const indexByKey = new Map();
  state.items.forEach((item, index) => {
    indexByKey.set(itemStateKey(item), index);
  });

  const stats = { added: 0, replaced: 0, skipped: 0 };

  (newItems || []).forEach((item) => {
    const normalized = withMediaTypeAliases(item);
    const key = itemStateKey(normalized);
    if (!indexByKey.has(key)) {
      state.items.push(normalized);
      indexByKey.set(key, state.items.length - 1);
      stats.added += 1;
      return;
    }
    const index = indexByKey.get(key);
    const existing = state.items[index];
    if (shouldReplaceStateItem(existing, normalized)) {
      state.items[index] = normalized;
      stats.replaced += 1;
    } else {
      stats.skipped += 1;
    }
  });

  return stats;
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


// ============================================================
// 按媒体分表的专属表格 Schema（CSV & Excel 共用）
//
// 解决用户痛点：电影、书籍、音乐、日记、广播不再共用一张 30+ 列的混合大表，
// 每种类型都有自己干净的中文表头，零跨媒体空列污染，技术诊断列默认收起。
// 保留 legacyBilingualHeaders 选项供需要旧版双语表头的脚本兼容。
// ============================================================

export const MEDIA_SHEET_NAMES = Object.freeze({
  book: '书籍',
  movie: '电影',
  music: '音乐',
  note: '日记',
  broadcast: '广播',
});

const TABLE_TECHNICAL_COLUMNS = Object.freeze([
  { id: 'subjectId', label: '条目ID', spreadsheetKey: 'subjectId', technical: true },
  { id: 'fetchStatus', label: '抓取状态', spreadsheetKey: 'fetchStatus', technical: true },
  { id: 'fetchError', label: '抓取错误', spreadsheetKey: 'fetchError', technical: true },
  { id: 'encodingStatus', label: '编码状态', spreadsheetKey: 'encodingStatus', technical: true },
  { id: 'rawInfo', label: '原始信息', spreadsheetKey: 'rawInfo', technical: true },
]);

export const PER_MEDIA_TABLE_SCHEMAS = Object.freeze({
  book: Object.freeze([
    { id: 'title', label: '书名', spreadsheetKey: 'title' },
    { id: 'author', label: '作者', spreadsheetKey: 'author' },
    { id: 'status', label: '阅读状态', spreadsheetKey: 'status' },
    { id: 'myRating', label: '我的评分', spreadsheetKey: 'myRating' },
    { id: 'doubanRating', label: '豆瓣评分', spreadsheetKey: 'doubanRating' },
    { id: 'markedAt', label: '标记日期', spreadsheetKey: 'markedAt' },
    { id: 'comment', label: '简评', spreadsheetKey: 'comment' },
    { id: 'tags', label: '标签', spreadsheetKey: 'tags' },
    { id: 'publisherOrStudio', label: '出版社', spreadsheetKey: 'publisherOrStudio' },
    { id: 'dateText', label: '出版日期', spreadsheetKey: 'dateText' },
    { id: 'year', label: '出版年份', spreadsheetKey: 'year' },
    { id: 'identifier', label: 'ISBN', spreadsheetKey: 'identifier' },
    { id: 'price', label: '定价', spreadsheetKey: 'price' },
    { id: 'originalTitle', label: '原作名', spreadsheetKey: 'originalTitle' },
    { id: 'binding', label: '装帧', spreadsheetKey: 'binding' },
    { id: 'pages', label: '页数', spreadsheetKey: 'pages' },
    { id: 'series', label: '丛书', spreadsheetKey: 'series' },
    { id: 'edition', label: '版次', spreadsheetKey: 'edition' },
    { id: 'summary', label: '内容简介', spreadsheetKey: 'summary' },
    { id: 'visibility', label: '可见性', spreadsheetKey: 'visibility' },
    { id: 'cover', label: '封面链接', spreadsheetKey: 'cover' },
    { id: 'link', label: '豆瓣链接', spreadsheetKey: 'link' },
    ...TABLE_TECHNICAL_COLUMNS,
  ]),
  movie: Object.freeze([
    { id: 'title', label: '片名', spreadsheetKey: 'title' },
    { id: 'director', label: '导演', spreadsheetKey: 'director' },
    { id: 'writers', label: '编剧', spreadsheetKey: 'writers' },
    { id: 'casts', label: '主演', spreadsheetKey: 'casts' },
    { id: 'status', label: '观看状态', spreadsheetKey: 'status' },
    { id: 'myRating', label: '我的评分', spreadsheetKey: 'myRating' },
    { id: 'doubanRating', label: '豆瓣评分', spreadsheetKey: 'doubanRating' },
    { id: 'markedAt', label: '标记日期', spreadsheetKey: 'markedAt' },
    { id: 'comment', label: '简评', spreadsheetKey: 'comment' },
    { id: 'tags', label: '标签', spreadsheetKey: 'tags' },
    { id: 'genre', label: '类型', spreadsheetKey: 'genre' },
    { id: 'countryOrRegion', label: '制片国家/地区', spreadsheetKey: 'countryOrRegion' },
    { id: 'language', label: '语言', spreadsheetKey: 'language' },
    { id: 'dateText', label: '上映日期', spreadsheetKey: 'dateText' },
    { id: 'year', label: '上映年份', spreadsheetKey: 'year' },
    { id: 'imdb', label: 'IMDb', spreadsheetKey: 'imdb' },
    { id: 'summary', label: '剧情简介', spreadsheetKey: 'summary' },
    { id: 'visibility', label: '可见性', spreadsheetKey: 'visibility' },
    { id: 'cover', label: '海报链接', spreadsheetKey: 'cover' },
    { id: 'link', label: '豆瓣链接', spreadsheetKey: 'link' },
    ...TABLE_TECHNICAL_COLUMNS,
  ]),
  music: Object.freeze([
    { id: 'title', label: '专辑名', spreadsheetKey: 'title' },
    { id: 'creators', label: '表演者', spreadsheetKey: 'creators' },
    { id: 'status', label: '收听状态', spreadsheetKey: 'status' },
    { id: 'myRating', label: '我的评分', spreadsheetKey: 'myRating' },
    { id: 'doubanRating', label: '豆瓣评分', spreadsheetKey: 'doubanRating' },
    { id: 'markedAt', label: '标记日期', spreadsheetKey: 'markedAt' },
    { id: 'comment', label: '简评', spreadsheetKey: 'comment' },
    { id: 'tags', label: '标签', spreadsheetKey: 'tags' },
    { id: 'genre', label: '流派', spreadsheetKey: 'genre' },
    { id: 'publisherOrStudio', label: '发行厂牌', spreadsheetKey: 'publisherOrStudio' },
    { id: 'dateText', label: '发行日期', spreadsheetKey: 'dateText' },
    { id: 'year', label: '发行年份', spreadsheetKey: 'year' },
    { id: 'medium', label: '介质', spreadsheetKey: 'medium' },
    { id: 'discCount', label: '唱片数', spreadsheetKey: 'discCount' },
    { id: 'identifier', label: '条形码', spreadsheetKey: 'identifier' },
    { id: 'price', label: '定价', spreadsheetKey: 'price' },
    { id: 'countryOrRegion', label: '唱片地区', spreadsheetKey: 'countryOrRegion' },
    { id: 'summary', label: '专辑简介', spreadsheetKey: 'summary' },
    { id: 'visibility', label: '可见性', spreadsheetKey: 'visibility' },
    { id: 'cover', label: '封面链接', spreadsheetKey: 'cover' },
    { id: 'link', label: '豆瓣链接', spreadsheetKey: 'link' },
    ...TABLE_TECHNICAL_COLUMNS,
  ]),
  note: Object.freeze([
    { id: 'title', label: '标题', spreadsheetKey: 'title' },
    { id: 'publishedAt', label: '发布时间', spreadsheetKey: 'publishedAt' },
    { id: 'tags', label: '标签', spreadsheetKey: 'tags' },
    { id: 'bodyMarkdown', label: '正文', spreadsheetKey: 'bodyMarkdown' },
    { id: 'author', label: '作者', spreadsheetKey: 'author' },
    { id: 'images', label: '图片链接', spreadsheetKey: 'images' },
    { id: 'videos', label: '视频链接', spreadsheetKey: 'videos' },
    { id: 'embeddedLinks', label: '关联条目', spreadsheetKey: 'embeddedLinks' },
    { id: 'link', label: '豆瓣链接', spreadsheetKey: 'link' },
    ...TABLE_TECHNICAL_COLUMNS,
  ]),
  broadcast: Object.freeze([
    { id: 'publishedAt', label: '发布时间', spreadsheetKey: 'publishedAt' },
    { id: 'activityLabel', label: '动态类型', spreadsheetKey: 'activityLabel' },
    { id: 'bodyMarkdown', label: '广播内容', spreadsheetKey: 'bodyMarkdown' },
    { id: 'subjectRef', label: '关联条目', spreadsheetKey: 'subjectRef' },
    { id: 'repost', label: '转播来源', spreadsheetKey: 'repost' },
    { id: 'images', label: '图片链接', spreadsheetKey: 'images' },
    { id: 'videos', label: '视频链接', spreadsheetKey: 'videos' },
    { id: 'embeddedLinks', label: '内嵌链接', spreadsheetKey: 'embeddedLinks' },
    { id: 'visibility', label: '可见性', spreadsheetKey: 'visibility' },
    { id: 'broadcastId', label: '广播ID', spreadsheetKey: 'broadcastId' },
    { id: 'link', label: '豆瓣链接', spreadsheetKey: 'link' },
    ...TABLE_TECHNICAL_COLUMNS,
  ]),
});

/** 默认核心字段集合（不含技术诊断列），作为新手与自定义导出的清爽默认勾选 */
export const DEFAULT_CORE_FIELD_IDS = Object.freeze(
  new Set([
    ...FIELD_SCHEMA.filter((f) => !TECHNICAL_FIELD_ID_SET.has(f.id)).map((f) => f.id),
    ...NOTE_FIELD_SCHEMA.map((f) => f.id),
    ...BROADCAST_FIELD_SCHEMA.map((f) => f.id),
  ])
);

export function getFieldValueForMedia(item, fieldId, media) {
  const val = getFieldValue(item, fieldId);
  if (val !== '' && val !== null && val !== undefined) return val;
  if (media === 'book' && fieldId === 'author') return getFieldValue(item, 'creators');
  if (media === 'movie' && fieldId === 'director') return getFieldValue(item, 'creators');
  if (media === 'movie' && fieldId === 'imdb') return getFieldValue(item, 'identifier');
  if (media === 'music' && fieldId === 'creators') return getFieldValue(item, 'author');
  return val;
}

/**
 * 获取指定媒体的专属表格表头。
 * @param {string} media  book / movie / music / note / broadcast
 * @param {Set<string>|null} selectedFields
 * @param {{columnLabels?: Record<string,string>|null, includeTechnicalFields?: boolean, legacyBilingualHeaders?: boolean}} [options]
 */
export function getMediaTableHeaders(media, selectedFields, options = {}) {
  const kind = String(media || '').toLowerCase();
  const schema = PER_MEDIA_TABLE_SCHEMAS[kind];
  if (!schema || (options && options.legacyBilingualHeaders)) {
    return getSpreadsheetHeaders(selectedFields, options);
  }
  const includeTech = options && options.includeTechnicalFields === true;
  const hideTech = options && options.includeTechnicalFields === false;
  let cols;
  if (!selectedFields) {
    cols = schema.filter((f) => includeTech || !f.technical);
  } else {
    cols = schema.filter((f) => {
      if (!selectedFields.has(f.id)) return false;
      if (hideTech && f.technical) return false;
      return true;
    });
    // 若用户在方案里对 schema 外的字段配置了自定义列名并显式勾选，保留该列以尊重显式定制
    const customLabels = options && options.columnLabels && typeof options.columnLabels === 'object' ? options.columnLabels : null;
    if (customLabels) {
      const seen = new Set(cols.map((f) => f.id));
      for (const f of FIELD_SCHEMA) {
        if (!seen.has(f.id) && selectedFields.has(f.id) && customLabels[f.id]) {
          cols.push({ id: f.id, label: f.label, spreadsheetKey: f.spreadsheetKey });
          seen.add(f.id);
        }
      }
    }
    if (!cols.length && hideTech) {
      cols = schema.filter((f) => selectedFields.has(f.id));
    }
    if (!cols.length) {
      cols = schema.filter((f) => !f.technical);
    }
  }
  return applyColumnLabels(
    cols.map((f) => ({ key: f.spreadsheetKey, label: f.label, id: f.id })),
    options && options.columnLabels
  );
}

/**
 * 构建指定媒体的专属表格行数据。
 */
export function buildMediaTableRows(media, items, options = {}) {
  const kind = String(media || '').toLowerCase();
  const schema = PER_MEDIA_TABLE_SCHEMAS[kind];
  if (!schema || (options && options.legacyBilingualHeaders)) {
    return buildSpreadsheetRows(items, options);
  }
  return (items || []).map((item) => {
    const row = {};
    schema.forEach((f) => {
      row[f.spreadsheetKey] = getFieldValueForMedia(item, f.id, kind);
    });
    return row;
  });
}

/**
 * 列表页 `.intro` 文本的轻量兜底解析（用于“快速模式”未抓详情页时补齐基础元数据）。
 * 绝不覆盖已有字段；所有结果均为可选兜底。
 * @param {string} media  'book' | 'movie' | 'music'
 * @param {string} introText
 * @returns {{author?:string, creators?:string, publisherOrStudio?:string, dateText?:string, year?:string, price?:string}}
 */
export function parseListIntroFallback(media, introText) {
  const text = normalizeText(introText);
  if (!text) return {};
  const parts = text.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
  if (!parts.length) return {};
  const out = {};

  if (media === 'book') {
    if (parts[0] && !/^\d{4}/.test(parts[0]) && !/元|CNY|USD|\$/.test(parts[0])) {
      out.author = parts[0];
      out.creators = parts[0];
    }
    for (let i = parts.length - 1; i >= 0; i -= 1) {
      const p = parts[i];
      if (!out.price && /(?:元|CNY|USD|HK\$|NT\$|£|€|\$)\s*[\d.]*|[\d.]+\s*元/.test(p)) {
        out.price = p;
        continue;
      }
      if (!out.dateText && /^(19|20)\d{2}(?:[-./年]\d{1,2}(?:[-./月]\d{1,2}日?)?)?$/.test(p)) {
        out.dateText = p;
        const ym = p.match(/(19|20)\d{2}/);
        if (ym) out.year = ym[0];
        continue;
      }
      if (!out.publisherOrStudio && i > 0 && /出版|书局|书店|Press|Books|社$/.test(p)) {
        out.publisherOrStudio = p;
      }
    }
    if (!out.year) {
      const ym = text.match(/\b((?:19|20)\d{2})\b/);
      if (ym) out.year = ym[1];
    }
  } else if (media === 'movie') {
    const dm = text.match(/((?:19|20)\d{2}(?:-\d{1,2}(?:-\d{1,2})?)?)/);
    if (dm) {
      out.dateText = dm[1];
      out.year = dm[1].slice(0, 4);
    }
  } else if (media === 'music') {
    if (parts[0] && !/^\d{4}/.test(parts[0])) {
      out.creators = parts[0];
    }
    for (const p of parts.slice(1)) {
      if (!out.dateText && /^(19|20)\d{2}(?:[-./]\d{1,2}(?:[-./]\d{1,2})?)?$/.test(p)) {
        out.dateText = p;
        out.year = p.slice(0, 4);
        break;
      }
    }
  }

  return out;
}

const DOUBAN_COVER_SIZE_RE = /^(https?:\/\/img\d+\.doubanio\.com\/view\/subject\/)[sml](\/public\/.+)$/i;

/**
 * 可选升级豆瓣封面图分辨率（s 小图 → m 中图 / l 大图）。
 * 仅重写符合 `img*.doubanio.com/view/subject/{s,m,l}/public/...` 模式的 URL；
 * 非豆瓣链接、空值或 size 为 'original'/空时原样返回。
 * @param {string} url
 * @param {'s'|'m'|'l'|'original'|''} [size='l']
 * @returns {string}
 */
export function upgradeDoubanCoverUrl(url, size = 'l') {
  const raw = String(url || '').trim();
  if (!raw) return '';
  const target = String(size || '').trim().toLowerCase();
  if (!target || target === 'original' || !['s', 'm', 'l'].includes(target)) return raw;
  return raw.replace(DOUBAN_COVER_SIZE_RE, `$1${target}$2`);
}
