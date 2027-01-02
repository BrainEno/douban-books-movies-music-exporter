// 豆瓣书影音导出工具 - Notion 分库交付层（任务书 §二 / §五 / §三-4 / §七）
//
// 把 src/notion-schema.mjs 的**口径**变成 Notion 真正能吃的东西。
//
// 两条必须写下来的 Notion 事实（它们决定了交付形态，不是实现细节）：
//   1. **CSV 导入只能建新库，不能按 key upsert 进已有库。**
//      所以 1,810 条已导入记录不能靠"再导一次 CSV"更新——要么走 Notion API（本脚本不联网写库），
//      要么"新建库 + 按「条目ID」迁移 + 删旧库"。本模块因此同时产出
//      差异报告（旧列→新列、无法映射项）与幂等键，让用户能核对而不是盲导。
//   2. **CSV 的一个单元格进 Notion 是页面属性，不是页面正文**，
//      而富文本属性有长度上限（约 2000 字符）——长日记会被截断。
//      任务书 §三-4 明确禁止静默截断，所以日记正文改为**每篇一个 Markdown 文件**
//      （Notion 支持导入 .md 成页面，正文进内容块），CSV 里只留摘要 + 原文链接。
//
// 本模块是纯函数（不碰 DOM、不发请求），因此能被单元测试完整覆盖。

import { NOTION_SCHEMAS, notionSchemaOf, TECHNICAL_NAMES, LEGACY_HEADER_MAP, DIARY_BANNED_FIELD_IDS, buildNotionMigrationPlan } from './notion-schema.mjs';
import { getFieldValue, resolveItemMediaType, upgradeDoubanCoverUrl } from './export-pure.mjs';
import { fetchStatusLabel, summarizeFetchStatuses, fetchStatusNote, normalizeFetchStatus } from './fetch-status.mjs';

/** Notion 富文本属性的长度上限（留 200 余量给转义与换行折叠） */
export const NOTION_TEXT_PROPERTY_LIMIT = 1800;
/** Notion 单次导入的单元格软上限：超过就换路（写文件），不硬塞 */
export const NOTION_PAGE_BODY_SOFT_LIMIT = 90000;

/** 正文类字段的页面目录（Notion 里"导入 Markdown"就是按目录建页面） */
export const PAGE_DIRS = { note: '豆瓣日记', broadcast: '豆瓣广播' };
export const NOTION_CELL_SUMMARY_LIMIT = 1200;

/** 把正文压成"明确标注了截断与去处"的单元格文本（§三-3：不得为了清理而丢内容） */
export function summarizeForCell(body, col, item) {
  const text = collapseCellText(body);
  if (!text) return '';
  if (text.length <= NOTION_CELL_SUMMARY_LIMIT) return text;
  const pointer = col.pageDir ? `（完整${col.name.replace('摘要', '')}见同包 ${col.pageDir}/${pageFileBase(item)}.md）` : '';
  return `${text.slice(0, NOTION_CELL_SUMMARY_LIMIT)}…已截断${pointer}`;
}

/** 媒体类型 → 输出文件名（中文库名，导入后就是数据库名） */
const MEDIA_OF_GROUP = {
  book: 'book',
  movie: 'movie',
  music: 'music',
  note: 'note',
  broadcast: 'broadcast',
};

/**
 * 值规范化：把"能填进 Notion 的正确类型"从条目里抠出来。
 * - number 列：抓不到数字就交空字符串，**绝不填 0**（0 是一条真实的豆瓣评分）
 * - date 列：ISO 日期（Notion 认），拿不到日期交空
 * - url 列：必须是 http(s)，其它一律交空（Notion 会把非 URL 文本存成坏链接）
 */
const MULTI_VALUE_FIELD_IDS = new Set(['creators', 'author', 'genre', 'tags', 'director', 'writers', 'casts']);
const PURE_YEAR_RE = /^(19|20)\d{2}$/;

/**
 * 把多值字段（数组、JSON 数组字符串、或分隔符串联字符串）整理成 Notion CSV 友好的纯文本逗号分隔串。
 * - `["坂本慎太郎"]` → `坂本慎太郎`
 * - `Peter Brötzmann,Shoji Hano,Haruhiko Gotsu` → `Peter Brötzmann, Shoji Hano, Haruhiko Gotsu`
 * - 流派（`filterYears: true`）自动过滤纯 4 位年份，避免 `2001`/`1977`/`1987` 污染流派列。
 */
export function formatNotionMultiValue(value, { filterYears = false } = {}) {
  if (value === undefined || value === null || value === '') return '';
  let items;
  if (Array.isArray(value)) {
    items = value;
  } else {
    const str = String(value).trim();
    if (!str) return '';
    if (str.startsWith('[') && str.endsWith(']')) {
      try {
        const parsed = JSON.parse(str);
        items = Array.isArray(parsed) ? parsed : [str];
      } catch (_) {
        items = [str];
      }
    } else {
      items = [str];
    }
  }
  const out = [];
  const seen = new Set();
  for (const entry of items) {
    const raw = entry && typeof entry === 'object' ? (entry.name || entry.title || '') : String(entry ?? '');
    for (const part of raw.split(/[/;；、|,，]/)) {
      const cleaned = collapseCellText(part);
      if (!cleaned) continue;
      if (filterYears && PURE_YEAR_RE.test(cleaned)) continue;
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  return out.join(', ');
}

export function normalizeNotionValue(field, item, options = {}) {
  let raw = getFieldValue(item, field.id);
  // 年份列：详情页抓到的是「2020-01」这种串而 year 可能空着。
  // 从**同一条记录已抓到的日期串**里取年份属于规范化，不是造值（任务书 §一-10 禁的是按标题猜）；
  // 两处都拿不到就交空。
  if (field.id === 'year' && isEmptyValue(raw)) raw = item.dateText || '';
  if (field.id === 'publishedAt' && isEmptyValue(raw)) raw = item.dateText || '';
  if (field.id === 'fetchStatus') return fetchStatusLabel(raw);
  if (field.type === 'number') return toNumberOrEmpty(raw);
  if (field.type === 'date') return toIsoDateOrEmpty(raw || item.dateText);
  if (field.type === 'url') {
    const trimmed = String(raw || '').trim();
    if (!/^https?:\/\//i.test(trimmed)) return '';
    if (field.id === 'cover' && options && options.coverQuality) {
      return upgradeDoubanCoverUrl(trimmed, options.coverQuality);
    }
    return trimmed;
  }
  if (MULTI_VALUE_FIELD_IDS.has(field.id)) {
    const sourceVal = item[field.id] !== undefined ? item[field.id] : raw;
    return formatNotionMultiValue(sourceVal, { filterYears: field.id === 'genre' });
  }
  const text = typeof raw === 'string' ? raw : String(raw ?? '');
  if (field.asPageContent) return text;
  return collapseCellText(text);
}

export function isEmptyValue(value) {
  return value === undefined || value === null || String(value).trim() === '';
}

/** 数字列：抓不到数字交空字符串。**绝不写 0**——豆瓣没有 0 分条目，0 会被当成真实差评 */
export function toNumberOrEmpty(value) {
  const m = String(value ?? '').replace(/,/g, '').match(/-?\d+(?:\.\d+)?/);
  if (!m) return '';
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : '';
}

/**
 * 从任意页面文本里抽出一个**真实存在的日历日期**。
 *
 * 第 13 轮重写。上一版只做数值范围检查（月 1~12、日 1~31），于是四个真问题：
 *   ① `2024-02-31` / `2023-02-29` / `2024-04-31` 全被当成合法日期写进 CSV ——
 *      这些天不存在，Notion 的 Date 属性收进去要么整列丢弃要么错位，
 *      比留空更糟：用户以为备份到了，其实是个假日期。
 *   ② `978-7-02-004258-1`（带连字符的 ISBN）被解析成 **`4258-01-01`** ——
 *      从一串数字里掐出四位当"年"、后面两位当"月"，凭空造出一个公元 4258 年。
 *   ③ `12345-6-7` 取到长数字的尾巴 `2345` 当年份，同一类问题。
 *   ④ `0001-01-01` / `3025-05-05` 这种荒谬年份照收。
 *
 * 现在的规则（每一条都有对应单测）：
 *   · 分隔符三种：`-` `/` `.` 与中文 `年` `月`（`2011-03-18`、`2011/3/18`、`2011年3月18日`）；
 *   · 候选必须是**独立的四位数字**：前后都不许紧邻数字（挡掉 ISBN / 长编号的尾巴）；
 *   · 年份必须在 [1000, 2100]（古籍初版到将来几年，够用且能挡掉 `4258` 之外的绝大多数噪声；
 *     上限不用"当前年份"是为了不让测试结果随时间漂移）；
 *   · 日期必须**真实存在**：按月取天数，二月按闰年规则（4 年一闰、百年不闰、四百年再闰）；
 *   · 一个候选不合法就**继续往后找**（豆瓣的上映日期一格常写成
 *     `2010-09-10(威尼斯电影节)\n2011-03-18(中国大陆)`，前一个不合法时后一个仍应拿到）；
 *     多个候选并存时取**最精确、最靠左**的（先要精确到日，再要精确到月）；
 *   · 精度原样交出去：`day` / `month` / `year` 三档，由调用方决定怎么落地。
 *
 * 时区：这里**不构造 Date 对象**，纯字符串与整数运算 —— `new Date('2011-03-18')` 会被按 UTC
 * 解析而 `new Date('2011/03/18')` 按本地时区解析，差一天；把日期交给运行时去猜正是这类 bug 的来源。
 *
 * @returns {{year:number, month:number|null, day:number|null,
 *            precision:'day'|'month'|'year', dayRejected:boolean}|null}
 *   `dayRejected=true` 表示串里出现过"年-月-日"但那个日子在真实日历上不存在。
 */
export function extractCalendarDate(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const hasDigit = (ch) => ch !== undefined && ch !== '' && ch >= '0' && ch <= '9';

  // 候选按"越精确越优先"收集：一个字段里常写着多个日期
  // （`2010-09-10(威尼斯电影节)` 换行 `2011-03-18(中国大陆)`），
  // 也可能先出现只到月份的串；取最精确、最靠左的那个才不辜负原始数据。
  let bestMonth = null;   // 年+月（日非法或本来没有日）
  let bestYear = null;    // 只有独立年份

  const re = /(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?/g;
  let m;
  while ((m = re.exec(raw)) !== null) {
    // 候选前后不许紧邻数字：否则 ISBN / 长编号里的片段会被当成"年-月"
    if (hasDigit(raw[m.index - 1])) continue;
    if (hasDigit(raw[m.index + m[0].length])) continue;

    const year = Number(m[1]);
    if (year < MIN_DATE_YEAR || year > MAX_DATE_YEAR) continue;
    const month = Number(m[2]);
    if (month < 1 || month > 12) continue;
    if (m[3] === undefined) {
      if (!bestMonth) bestMonth = { year, month, day: null, precision: 'month', dayRejected: false };
      continue;
    }
    const day = Number(m[3]);
    if (day >= 1 && day <= daysInMonth(year, month)) {
      return { year, month, day, precision: 'day', dayRejected: false };
    }
    // 日子不存在（2024-02-31）：降一级记成"年月"，并标出"曾经有个非法日"，
    // 让 Notion 那侧干脆留空、Obsidian 那侧至少保住月份
    if (!bestMonth) bestMonth = { year, month, day: null, precision: 'month', dayRejected: true };
  }

  if (bestMonth) return bestMonth;

  const yre = /\d{4}/g;
  let y;
  while ((y = yre.exec(raw)) !== null) {
    if (hasDigit(raw[y.index - 1]) || hasDigit(raw[y.index + 4])) continue;
    const year = Number(y[0]);
    if (year < MIN_DATE_YEAR || year > MAX_DATE_YEAR) continue;
    bestYear = year;
    break;
  }
  return bestYear === null ? null : { year: bestYear, month: null, day: null, precision: 'year', dayRejected: false };
}

export const MIN_DATE_YEAR = 1000;
export const MAX_DATE_YEAR = 2100;

/** 闰年：4 年一闰，百年不闰，四百年再闰（不用 Date，避免任何时区/解析差异） */
export function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** 该年该月有多少天（month 从 1 起） */
export function daysInMonth(year, month) {
  if (month < 1 || month > 12) return 0;
  return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1];
}

/**
 * 日期列 → Notion Date 属性认得的写法。
 *
 * 第 12 轮真机发现的缺陷：这个函数以前返回的是**裸日期**（`2017-11-16`），
 * Notion 把 CSV 列建成 Date 属性后一个值都没落进去（用户表 `标记日期` 整列 null，
 * 而 CSV 侧 343/343 有值）。第 13 轮又发现它会给不存在的日期与 ISBN 造出假日期。
 *
 * 现在：统一输出 Notion **自己导出 CSV 时用的形状** `YYYY-MM-DDT00:00:00.000Z`
 * （`Z` 不是时区声明，而是那个形状的一部分；Notion 的日期属性本身不带时刻，
 * 用它的导出形状才能保证往返一致）。三条落地规则：
 *   · 精确到日 → 原样；
 *   · 只到月份（豆瓣偶尔给 `2011-03`）→ **补 01 日**，这是刻意的精度补全：
 *     Date 属性没有"仅月份"这一档，宁可落到该月第一天也不整列留空，
 *     补全行为由 `extractCalendarDate().precision` 显式暴露并有单测钉住；
 *   · 只到年份 / 不合法 / 无法识别 → **交空**。不把 `2017` 补成 `2017-01-01`，
 *     那是造一个精确到日的假日期；年份信息本来就在 `出版年份` / `年份` 列里。
 *
 * 已知的精度取舍（不是疏漏）：源串里的时刻（`2023-05-06 12:34`）会被丢弃。
 * Notion 的日期属性默认不含时间，带上时间戳反而会让工作区时区把日期挪到前一天/后一天
 * （`23:30` 在 UTC+8 与 UTC-5 下不是同一天）。完整原文仍留在 `.md` 页面与按类别导出的表格里。
 */
export function toIsoDateOrEmpty(value) {
  const parsed = extractCalendarDate(value);
  if (!parsed || parsed.precision === 'year' || parsed.month === null) return '';
  // 那个日子本来不存在（2024-02-31）→ 不许降级补成"该月 01 日"，那是另一个假日期
  if (parsed.dayRejected) return '';
  return `${parsed.year}-${pad(parsed.month)}-${pad(parsed.day || 1)}T00:00:00.000Z`;
}

/**
 * Markdown frontmatter / Obsidian 用的日期：**保持原样精度，且行为与第 12 轮一致**。
 *
 * 与 toIsoDateOrEmpty 的分工（第 12 轮刻意拆开的两个下游）：
 *   · Notion 要 Date 属性认得的完整 ISO 形状，且不合法必须留空（否则整列被丢）；
 *   · Obsidian 的 frontmatter 是文本型属性，写 `T00:00:00.000Z` 会让 Dataview
 *     不再把它当日期，所以这里只归一形状、按原始精度落（日 / 年月 / 年）。
 * 第 13 轮的口径：这里**不做真实日历否决**——`2024-02-31` 这种形状合法但日子不存在的串
 * 原样保留（用户看得见、也能改），因为 Markdown 侧把一格变空才是丢数据；
 * 但它绝不进 Notion 的 Date 列（见 toIsoDateOrEmpty）。
 * 唯一的收紧：认不出日期形状的串一律交空，**不再从 ISBN / 长编号里掐四位当年份**
 * （旧实现会把 `978-7-02-004258-1` 写成 `4258-01`，那是造值）。
 */
export function toPlainDateOrEmpty(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  // 以标准日期形状开头的（含 `1995-07-19(法国)`）按原精度照录，与旧实现完全一致
  const shape = raw.match(/^(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2}))?\s*日?/);
  if (shape) {
    const year = Number(shape[1]);
    const month = Number(shape[2]);
    const day = shape[3] === undefined ? null : Number(shape[3]);
    if (year >= MIN_DATE_YEAR && year <= MAX_DATE_YEAR) {
      if (month >= 1 && month <= 12 && (day === null || (day >= 1 && day <= 31))) {
        return day === null ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`;
      }
      // 月份越界（`2024-13-01`）时保住年份，而不是把已经有值的一格清空：
      // Markdown 侧是文本，精度降级看得见；清空才是丢数据。Notion 侧同一个值仍然留空。
      return String(year);
    }
  }
  const parsed = extractCalendarDate(raw);
  if (!parsed) return '';
  if (parsed.precision === 'day') return `${parsed.year}-${pad(parsed.month)}-${pad(parsed.day)}`;
  if (parsed.precision === 'month') return `${parsed.year}-${pad(parsed.month)}`;
  return String(parsed.year);
}

function pad(v) {
  return String(v).padStart(2, '0');
}

/** 单元格文本：折叠多余空白但保留段落分隔（换行转成 Notion 认得的 \\n） */
export function collapseCellText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * CSV 单元格转义（RFC4180：双引号成对，换行**原样保留**在引号内）。
 * 曾经在这里把换行替换成字面量 "\n" —— 那会让 Notion 里出现可见的反斜杠 n，
 * 而且和 export-pure.createCsvText 的行为不一致（同一份数据两种产物）。
 */
function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

/**
 * 生成一个库的 CSV。
 * 列顺序 = schema 声明顺序（核心字段在前，任务书 §五-4），
 * 末尾追加技术列（条目ID / 抓取状态 / 抓取错误），按 §五-5 它们在默认视图里隐藏。
 *
 * @param {'book'|'movie'|'music'|'note'|'broadcast'} media
 * @param {Array<object>} items 该媒体的条目
 * @param {{selectedFields?: Set<string>, hideTechnical?: boolean}} [options]
 */
export function buildNotionCsv(media, items, options = {}) {
  const schema = notionSchemaOf(media);
  if (!schema) throw new Error(`未知的 Notion 库：${media}`);
  const selected = options.selectedFields;
  const display = schema.exportable.filter((f) => !f.asPageContent && (!selected || selected.has(f.id)));
  // 正文类字段（日记正文、广播内容）**不进属性**：Notion 富文本属性约 2000 字符上限，
  // 塞进去就是静默截断（§三-4 明确禁止）。它们走同包的 `豆瓣日记/*.md`、`豆瓣广播/*.md`。
  // 但只留一个"没有正文"的库更糟——用户会以为脚本把内容弄丢了。
  // 所以这里给一列**显式标注了截断与去处**的摘要列：CSV 单独可用，全文也不丢。
  const pageFields = schema.exportable.filter((f) => f.asPageContent && (!selected || selected.has(f.id)));
  const technical = options.hideTechnical
    ? []
    : [schema.primaryKey, 'fetchStatus', 'fetchError'].map((id) => ({ id, name: TECHNICAL_NAMES[id] || id }));
  const summaryColumns = pageFields.map((f) => ({
    id: f.id,
    name: `${f.name}摘要`,
    asSummaryOf: f.id,
    pageDir: PAGE_DIRS[media] || '',
  }));
  const columns = [...display, ...summaryColumns, ...technical];
  const rows = (items || []).map((item) => {
    const out = [];
    for (const col of columns) {
      if (col.asSummaryOf) {
        out.push(csvCell(summarizeForCell(item[col.asSummaryOf], col, item)));
        continue;
      }
      if (col.id && !col.name) {
        // 技术列
        const v = col.id === 'fetchStatus' ? fetchStatusLabel(item.fetchStatus) : String(item[col.id] ?? '');
        out.push(csvCell(v));
        continue;
      }
      out.push(csvCell(normalizeNotionValue(col, item, options)));
    }
    return out;
  });
  const header = columns.map((c) => csvCell(c.name)).join(',');
  return {
    fileName: `${schema.database}.csv`,
    content: '\uFEFF' + [header, ...rows.map((r) => r.join(','))].join('\r\n') + '\r\n',
    columns: columns.map((c) => c.name),
    columnIds: columns.map((c) => c.id),
    rowCount: rows.length,
  };
}

/** 文件名安全化：Notion/文件系统都能吃的字符集（Windows 也不炸） */
export function safePageBase(title) {
  const cleaned = String(title || '')
    .replace(/[\\/:*?"<>|#^\[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || '未命名').slice(0, 60).replace(/\s/g, '-');
}

/** 与 buildDiaryPageFiles 共用同一命名规则——摘要列里的"去哪找全文"必须真指得到文件 */
export function pageFileBase(item) {
  const title = String(item.title || item.activityLabel || '未命名');
  const id = String(item.subjectId || item.broadcastId || item.link || safePageBase(title)).slice(-14);
  return `${safePageBase(title)}-${id}`;
}

/**
 * 日记正文 → 每篇一个 Markdown 文件（§三-4/5：不静默截断、一篇日记一个页面）。
 * frontmatter 只放可核对的元数据，正文原样（已由 note-parser 去掉脚本/样式与页面外壳）。
 */
export function buildDiaryPageFiles(items, options = {}) {
  const dir = options.dir || PAGE_DIRS.note;
  const files = [];
  for (const item of items || []) {
    const body = String(item.bodyMarkdown || item.bodyText || '').trim();
    // 正文为空的条目**也要成页**（§三-3 不得为了清理而丢内容）：
    // 一条只有转发/图片/关联条目的广播仍然有内容，跳过它就等于悄悄少几条记录。
    const hasOtherContent = Boolean(
      item.repost
        || (Array.isArray(item.images) && item.images.length)
        || (Array.isArray(item.videos) && item.videos.length)
        || item.subjectRef,
    );
    if (!body && !hasOtherContent) continue;
    const title = String(item.title || item.activityLabel || '未命名');
    const slug = safePageBase(title);
    const id = String(item.subjectId || item.broadcastId || item.link || slug).slice(-14);
    // 这里**不能**用 Notion 那套带 T00:00:00.000Z 的形状：Obsidian / Dataview 认的是
    // `published_at: 2023-05-06`，加了时间后缀反而读不出日期类型。两份交付各有各的下游，
    // 所以各用各的归一函数（第 12 轮：Notion 侧改 ISO 时特意没有顺手改这里）。
    const published = toPlainDateOrEmpty(item.publishedAt || item.dateText);
    const front = [
      '---',
      `title: ${yaml(title)}`,
      // 广播的身份证是 broadcastId（它没有 subjectId），两种都要能在文件里核对回去
      `douban_id: ${yaml(String(item.subjectId || item.broadcastId || ''))}`,
      `published_at: ${yaml(published)}`,
      `source: ${yaml(item.link || '')}`,
      `exported_by: ${yaml(`douban-exporter ${options.version || ''}`.trim())}`,
      body.length > NOTION_PAGE_BODY_SOFT_LIMIT ? `body_note: ${yaml('正文超出软上限，已完整保留在本文件内')}` : null,
      '---',
      '',
    ].filter((l) => l !== null);
    // 正文之外的一切也必须进页面文件（§三-3「不得为了清理而丢失内容」）：
    // 转发原文、关联条目、图片、视频、内嵌链接。只把 bodyMarkdown 抄过去，
    // 一条"只有转发的广播"就会在 Notion 里变成空页。
    const sections = [];
    if (item.repost && typeof item.repost === 'object') {
      const who = item.repost.author ? `@${item.repost.author}` : (item.repost.id ? `广播 ${item.repost.id}` : '原文');
      sections.push('## 转播来源', '', `转播自 ${who}`, '', String(item.repost.text || '').trim(), '');
      if (item.repost.link) sections.push(`[原文](${item.repost.link})`, '');
    }
    if (item.subjectRef && typeof item.subjectRef === 'object') {
      const r = item.subjectRef;
      sections.push('## 关联条目', '', `- ${r.title || ''}${r.rating ? `（${r.rating} 星）` : ''}`, r.url ? `- ${r.url}` : '', '');
    }
    if (Array.isArray(item.images) && item.images.length) {
      sections.push('## 图片', '', ...item.images.map((im) => `![${im.alt || ''}](${im.url})`), '');
    }
    if (Array.isArray(item.videos) && item.videos.length) {
      sections.push('## 视频', '', ...item.videos.map((v) => `- ${v.title || ''} ${v.url || ''}`.trim()), '');
    }
    if (Array.isArray(item.embeddedLinks) && item.embeddedLinks.length) {
      sections.push('## 内嵌链接', '', ...item.embeddedLinks.map((l) => `- [${l.text || l.title || l.url}](${l.url})`), '');
    }
    files.push({
      fileName: `${dir}/${pageFileBase(item)}.md`,
      // 注意这里不能用 filter(Boolean)：它会把"段落之间的空行"一起吃掉，
      // 于是标题/时间/正文挤成一行，Markdown 导入 Notion 后是一坨。
      content: [
        ...front,
        `# ${title}`,
        '',
        ...(published ? [`发布时间：${published}`, ''] : []),
        // 空正文要说明原因，不能让页面文件看起来像"抓取失败"
        body || '（本条没有文字内容：仅有转发 / 图片 / 关联条目。）',
        '',
        ...sections,
      ].join('\n'),
      bodyLength: body.length,
    });
  }
  return files;
}

function yaml(text) {
  const s = String(text ?? '');
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/**
 * 视图配置（任务书 §五-1..5）。Notion 无法用 CSV 建视图，
 * 所以这份 JSON 是**可执行清单**：人工照着点，或将来接 Notion API 时直接喂给它。
 * 库里没有的列一律不写进配置，避免"视图指向不存在的属性"。
 */
export function buildNotionViewConfig(media) {
  const schema = notionSchemaOf(media);
  if (!schema) return null;
  const available = new Set([
    ...schema.exportable.map((f) => f.id),
    schema.primaryKey,
    'fetchStatus',
    'fetchError',
    'encodingStatus',
  ]);
  const views = schema.views.map((view) => ({
    name: view.name,
    type: view.type,
    technical: Boolean(view.technical),
    visibleProperties: (view.fields || []).filter((id) => available.has(id)).map((id) => nameOf(schema, id)),
    hiddenProperties: [...available]
      .filter((id) => !(view.fields || []).includes(id))
      .map((id) => nameOf(schema, id)),
    coverProperty: view.cover ? nameOf(schema, view.cover) : null,
    filter: view.filter ? { property: nameOf(schema, view.filter.field), equals: view.filter.equals } : null,
    groupBy: view.group ? nameOf(schema, view.group) : null,
    sorts: (view.sorts || []).map((s) => ({ property: nameOf(schema, s.field), direction: s.direction })),
  }));
  return { database: schema.database, primaryKey: nameOf(schema, schema.primaryKey), views };
}

function nameOf(schema, id) {
  const field = schema.fields.find((f) => f.id === id);
  if (field) return field.name;
  return TECHNICAL_NAMES[id] || id;
}

/**
 * 差异报告（§七-4/5）：旧列 → 新列、拿不到的字段、无法映射的旧数据。
 * 这是"先给方案再动库"的那份方案，必须能被用户逐条核对。
 */
export function buildNotionDiffReport(byMedia, options = {}) {
  const lines = [];
  lines.push('# Notion 迁移差异报告');
  lines.push('');
  lines.push('## 0. 先说清楚 Notion 的限制（决定了下面的做法）');
  lines.push('');
  lines.push('- Notion 的 CSV 导入**只会新建数据库**，不会按某个列去更新已有记录。');
  lines.push('  所以已导入的记录不能靠"再导一次 CSV"覆盖，只能：新建库 → 按「条目ID」核对 → 删旧库。');
  lines.push('  脚本不会替你删库；本报告就是核对清单。');
  lines.push('- 页面**正文**不是 CSV 能表达的东西：CSV 的每一格都会变成页面属性，');
  lines.push('  而富文本属性有长度上限。因此日记正文走 `豆瓣日记/*.md`（导入后是真正的页面内容），');
  lines.push('  CSV 只保留标题/发布时间/原文链接等元数据。**没有任何正文被截断。**');
  lines.push('');
  lines.push('## 1. 列名映射（旧双语表头 → 新中文列）');
  lines.push('');
  lines.push('| 旧列名（≤ v2.4.0 导出） | 取数字段 | 新库中的列 |');
  lines.push('| --- | --- | --- |');
  for (const [legacy, id] of Object.entries(LEGACY_HEADER_MAP)) {
    const found = [];
    for (const media of Object.keys(NOTION_SCHEMAS)) {
      const schema = notionSchemaOf(media);
      const field = schema.exportable.find((f) => f.id === id);
      if (field) found.push(`${schema.database}·${field.name}`);
    }
    lines.push(`| ${legacy} | ${id} | ${found.length ? found.join('、') : '（该库不再展示）'} |`);
  }
  lines.push('');
  lines.push('## 2. 各库本次数据量');
  lines.push('');
  lines.push('| 库 | 条目 | 已补详情 | 仅列表页 | 补抓失败 | 待补抓 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const [media, items] of Object.entries(byMedia || {})) {
    const schema = notionSchemaOf(media);
    if (!schema || !items || !items.length) continue;
    const s = summarizeFetchStatuses(items);
    lines.push(
      `| ${schema.database} | ${s.total} | ${s.counts.completed} | ${s.counts.skipped} | ${s.counts.failed} | ${s.counts.pending + s.counts.running} |`,
    );
  }
  lines.push('');
  lines.push('## 3. 本次拿不到、且**不会用占位值填**的字段');
  lines.push('');
  for (const media of Object.keys(NOTION_SCHEMAS)) {
    const schema = notionSchemaOf(media);
    if (!schema.planned.length) continue;
    lines.push(`- ${schema.database}：${schema.planned.map((f) => f.name).join('、')}（解析器当前取不到，待真实页面样本确认选择器后启用）`);
  }
  lines.push('');
  lines.push('## 4. 建议导入顺序');
  lines.push('');
  lines.push('1. 先新建一个空库（名字用 CSV 文件名），导入 CSV；');
  lines.push('2. 日记库另用「导入 Markdown」把 `豆瓣日记/*.md` 灌进正文（一篇一个页面）；');
  lines.push('3. 按 `notion-views.json` 建视图：Gallery 用封面列，浏览视图隐藏「条目ID / 抓取状态 / 抓取错误」；');
  lines.push('4. 核对新库行数与本报告第 2 节一致后，再删旧库。');
  // §5 只在真有话要说时出现：口径来自 fetch-status，与面板/MANIFEST 同一句
  const note = fetchStatusNote(options.summary || summarizeFetchStatuses(Object.values(byMedia || {}).flat()));
  if (note) {
    lines.push('');
    lines.push('## 5. 本轮抓取账目');
    lines.push('');
    lines.push(note);
  }
  return lines.join('\n');
}

/**
 * 一次 Notion 交付的全部文件。
 * @param {Record<'book'|'movie'|'music'|'note'|'broadcast', Array<object>>} byMedia 已按媒体分组的条目
 * @param {{selectedFields?: Set<string>, version?: string}} [options]
 */
export function buildNotionBundle(byMedia, options = {}) {
  const medias = Object.keys(MEDIA_OF_GROUP).filter((m) => Array.isArray(byMedia?.[m]) && byMedia[m].length);
  const files = [];
  const views = {};
  for (const media of medias) {
    const csv = buildNotionCsv(media, byMedia[media], options);
    files.push({ fileName: csv.fileName, content: csv.content });
    views[media] = buildNotionViewConfig(media);
    // 正文类媒体（日记、广播）：每篇一个 .md，Notion「导入 Markdown」后是真正的页面内容
    if (PAGE_DIRS[media]) {
      for (const page of buildDiaryPageFiles(byMedia[media], { ...options, dir: PAGE_DIRS[media] })) {
        files.push({ fileName: page.fileName, content: page.content });
      }
    }
  }
  const allItems = medias.flatMap((m) => byMedia[m]);
  const summary = summarizeFetchStatuses(allItems);
  files.push({
    fileName: 'notion-views.json',
    content: JSON.stringify(
      { schemaNote: 'Notion 无法用 CSV 建视图；这份配置是照着点/或交给 Notion API 的清单', databases: views },
      null,
      2,
    ),
  });
  files.push({ fileName: 'NOTION-导入指南.md', content: buildNotionDiffReport(pick(byMedia, medias), { note: true, summary, version: options.version }) });
  files.push({ fileName: 'NOTION-字段白名单.md', content: buildNotionMigrationPlan(medias) });
  return { files, summary, medias };
}

function pick(byMedia, medias) {
  const out = {};
  for (const m of medias) out[m] = byMedia[m];
  return out;
}

/** 校验器：交付前自我检查，宁可抛错也不交付一张会被 Notion 静默改名的表 */
export function assertNotionBundleIntegrity(bundle) {
  const problems = [];
  const seen = new Set();
  for (const file of bundle.files) {
    if (seen.has(file.fileName)) problems.push(`重名文件：${file.fileName}`);
    seen.add(file.fileName);
  }
  for (const media of bundle.medias) {
    const schema = notionSchemaOf(media);
    const names = schema.exportable.map((f) => f.name);
    if (new Set(names).size !== names.length) problems.push(`${schema.database} 列名重复`);
    for (const name of names) {
      if (name.includes(' / ')) problems.push(`${schema.database} 列名仍是双语表头：${name}`);
    }
    if (media === 'note') {
      const ids = schema.fields.map((f) => f.id);
      for (const banned of DIARY_BANNED_FIELD_IDS) {
        if (ids.includes(banned)) problems.push(`日记库出现媒体字段：${banned}`);
      }
    }
  }
  if (problems.length) throw new Error(`Notion 交付自检失败：\n- ${problems.join('\n- ')}`);
  return true;
}

export { resolveItemMediaType, normalizeFetchStatus };
