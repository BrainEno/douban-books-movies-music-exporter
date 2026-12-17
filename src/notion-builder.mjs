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
import { getFieldValue, resolveItemMediaType } from './export-pure.mjs';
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
export function normalizeNotionValue(field, item) {
  let raw = getFieldValue(item, field.id);
  // 年份列：详情页抓到的是「2020-01」这种串而 year 可能空着。
  // 从**同一条记录已抓到的日期串**里取年份属于规范化，不是造值（任务书 §一-10 禁的是按标题猜）；
  // 两处都拿不到就交空。
  if (field.id === 'year' && isEmptyValue(raw)) raw = item.dateText || '';
  if (field.id === 'publishedAt' && isEmptyValue(raw)) raw = item.dateText || '';
  if (field.id === 'fetchStatus') return fetchStatusLabel(raw);
  if (field.type === 'number') return toNumberOrEmpty(raw);
  if (field.type === 'date') return toIsoDateOrEmpty(raw || item.dateText);
  if (field.type === 'url') return /^https?:\/\//i.test(String(raw || '').trim()) ? String(raw).trim() : '';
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
 * 日期列 → Notion Date 属性认得的写法。
 *
 * 第 12 轮真机发现的缺陷：这个函数以前返回的是 **裸日期**（`2017-11-16`）甚至
 * **半年 / 整年**（`2011-03`、`2017`），而 Notion 把 CSV 列的 Date 属性建成之后，
 * 这些值一个都没落进去 —— 用户表里的 `标记日期` 整列为 null（CSV 侧 343/343 有值）。
 * 静默丢一整列比"少几个字段"严重得多：日期恰恰是最想拿来排序、筛时间段的维度。
 *
 * 现在统一输出 Notion **自己导出 CSV 时用的形状**：`YYYY-MM-DDT00:00:00.000Z`。
 * 只精确到月的（豆瓣偶尔给 `2011-03`）补 01 日 —— Date 属性没有"仅月份"这一档；
 * 只精确到年的**不进 Date 列**（交空），因为补成 01-01 等于凭空造一个精确到日的假日期，
 * 而年份信息本来就在 `出版年份` / `年份` 列里。拿不出"年+月"的一律交空。
 */
export function toIsoDateOrEmpty(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  // 三种分隔符都要吃：详情页给 `2011-03-18`，豆瓣也写 `2011/3/18` 与 `2011年3月18日`
  //（书页初版日期、影视上映日期都见过）。只认一种 = 那些条目的日期列静默变空。
  const m = raw.match(/(\d{4})\s*[-/.年]\s*(\d{1,2})?(?:\s*[-/.月]\s*(\d{1,2}))?/);
  if (!m) return '';
  const year = m[1];
  const month = m[2] ? pad(m[2]) : '';
  const day = m[3] ? pad(m[3]) : '';
  // 只有年份的不进 Date 列：Notion 的日期没有"仅年份"粒度，补成 01-01 就是在造一个
  // 看起来精确到日的假日期。那一年的信息本来就在 出版年份 / 年份 列里，不必两写。
  if (!month) return '';
  if (month && (Number(month) < 1 || Number(month) > 12)) return '';
  if (day && (Number(day) < 1 || Number(day) > 31)) return '';
  return `${year}-${month || '01'}-${day || '01'}T00:00:00.000Z`;
}

/**
 * Markdown frontmatter / Obsidian 用的日期：**保持原样精度**（`2023-05-06`、`2011-03`、`2017`）。
 * 与 toIsoDateOrEmpty 的分工：那边服务 Notion 的 Date 属性（必须补到日、带时间形状），
 * 这边服务文本型 YAML，写进 `T00:00:00.000Z` 会让 Obsidian 不再把它当日期。
 */
export function toPlainDateOrEmpty(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const cn = raw.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (cn) return `${cn[1]}-${pad(cn[2])}-${pad(cn[3])}`;
  const ym = raw.match(/(\d{4})\s*[年.\-/]\s*(\d{1,2})/);
  if (ym) return `${ym[1]}-${pad(ym[2])}`;
  const y = raw.match(/(\d{4})/);
  return y ? y[1] : '';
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
      out.push(csvCell(normalizeNotionValue(col, item)));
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
