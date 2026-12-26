// 豆瓣书影音导出工具 - 生产导出构建模块
// 提取自 script.js 的纯数据构造逻辑，供 Userscript 生产代码和测试共同导入。
// 禁止在测试文件中重新复制此处的业务实现。

import { buildXlsx, buildMultiSheetXlsx, XLSX_MIME_TYPE } from './xlsx-builder.mjs';
import { buildNotesDocx, DOCX_MIME_TYPE } from './docx-builder.mjs';
import { createZip, utf8Bytes } from './zip-builder.mjs';

// 入口层直接引用这个常量，避免两处写死同一串 MIME（旧代码里还多带了个无效的 ;charset=utf-8）。
export { XLSX_MIME_TYPE }; // eslint-disable-line no-redeclare
import {
  escapeCsvValue,
  createCsvText,
  sortItemsForArchive,
  getSpreadsheetHeaders,
  getNotionHeaders,
  validateSelectedFields,
  buildSpreadsheetRows,
  buildNotionRows,
  isNoteItem,
  isBroadcastItem,
  resolveItemMediaType,
  PER_MEDIA_TABLE_SCHEMAS,
  MEDIA_SHEET_NAMES,
  getMediaTableHeaders,
  buildMediaTableRows,
} from './export-pure.mjs';

export { buildSpreadsheetRows, buildNotionRows, resolveItemMediaType };
import {
  yamlSerializeString,
  yamlSerializeArray,
  buildNoteFileName,
  normalizeFileBaseName,
} from './note-parser.mjs';
import { buildNotionCsv, buildNotionBundle, assertNotionBundleIntegrity, PAGE_DIRS } from './notion-builder.mjs';
import { notionSchemaOf, NOTION_SCHEMAS } from './notion-schema.mjs';
import { summarizeFetchStatuses, fetchStatusNote } from './fetch-status.mjs';
import { dedupeItems, renderDedupeReport } from './dedupe.mjs';

export { buildNotionCsv, notionSchemaOf, summarizeFetchStatuses, fetchStatusNote, dedupeItems, renderDedupeReport };

import {
  escapeObsidianInline,
  toSingleLine,
  renderStarRating,
  buildSubjectObsidianFile,
  buildObsidianBaseFile,
  OBSIDIAN_CATEGORY,
  OBSIDIAN_ROOT_FOLDER,
} from './obsidian-builder.mjs';

export { DOCX_MIME_TYPE };

const EXPORT_FORMATS = {
  ALL: 'all',
  SPREADSHEET: 'spreadsheet',
  NOTION: 'notion',
  OBSIDIAN: 'obsidian',
  JSON: 'json',
  XLSX: 'xlsx',
  // 新增：Word 文档。审计结论（CODE_REVIEW.md §9）是"日记导出最常见的
  // 交付需求（打印、发给别人、粘进公众号/飞书后台）在原来的 5 种格式里没人做"。
  DOCX: 'docx',
};

// ============================================================
// Obsidian Markdown 构造（每篇日记独立文件，带 YAML frontmatter）
// ============================================================
export function buildObsidianMd(items, options = {}) {
  // 之前这里是"什么都转义"的 escapeMd：`- ( ) . > # 数字` 全被加上反斜杠，
  // 中文简评读起来像 `\寒江独钓\` —— 观感比 Notion 差的第一主因。
  // 现在只转义真正会破坏 Markdown 结构的字符。
  const escapeMd = escapeObsidianInline;
  // 导出字段集合（profile 的 field id）：没勾的字段既不写 YAML 也不进 .base 列表
  const fields = options.fields instanceof Set ? options.fields : null;
  const now = options.now || new Date().toISOString();

  // 将条目分组：日记条目需要独立文件，非日记条目合并到一个文件。
  // 统一走 isNoteItem（media 为真源、mediaType 为别名），
  // 避免旧实现只认 mediaType 导致的"日记被当成普通条目合并导出"。
  const noteItems = items.filter(isNoteItem);
  // 广播必须独立分支：走 otherItems 的话会被并进"书影音合并文件"，
  // 那份模板只写 豆瓣评分/发行日期 等字段，广播的正文/转发/关联条目会**静默丢失**。
  const broadcastItems = items.filter(isBroadcastItem);
  const otherItems = items.filter((item) => !isNoteItem(item) && !isBroadcastItem(item));

  const files = [];

  // 书影音条目：**每个条目一个 .md**（YAML Properties + 可读正文）+ 每种类型一个 .base。
  //
  // 为什么不再合并成一个文件（旧行为）：
  //   1. Obsidian 1.9+ 的 Bases/Dataview 表格视图的数据源是"文件的 frontmatter"，
  //      合并成 1 个文件 = 表格里只有 1 行，698 条记录全看不到；
  //   2. 单文件里每条重复一遍 `抓取状态：pending` 和 `> 来源：…导出工具…`（用户点名的问题），
  //      空字段（`创作者：`）也无条件打印；
  //   3. 合并文件没法双链：[[书名]] 指向的是一个 698 条的大文件，点开等于没点开。
  // 一个条目一个文件之后：Bases 直接出表格、封面进 Cards 视图、简评可以反链到日记。
  if (otherItems.length > 0) {
    const usedNames = new Map();
    const propsByMedia = new Map();
    otherItems.forEach((item, index) => {
      const file = buildSubjectObsidianFile(item, { index, now, fields, usedNames });
      files.push({
        fileName: file.fileName,
        content: file.content,
        mimeType: 'text/markdown;charset=utf-8;',
      });
      const merged = propsByMedia.get(file.mediaType) || [];
      file.props.forEach((prop) => {
        if (!merged.includes(prop)) merged.push(prop);
      });
      propsByMedia.set(file.mediaType, merged);
    });
    // .base：装了 Bases（Obsidian 1.9+ 内置）就是表格界面，零额外配置。
    // 过滤器走 media_type 属性而不是目录，解压时改名/拍平都不会让表格变空。
    propsByMedia.forEach((props, mediaType) => {
      const category = OBSIDIAN_CATEGORY[mediaType];
      if (!category) return;
      const content = buildObsidianBaseFile(mediaType, { props });
      if (!content) return;
      files.push({
        // .base 与条目目录同级，解压后天然在一起
        fileName: `${OBSIDIAN_ROOT_FOLDER}/${category.baseName}.base`,
        content,
        mimeType: 'text/plain;charset=utf-8;',
      });
    });
  }

  // 日记条目：每篇生成独立的 Markdown 文件
  noteItems.forEach((item, index) => {
    const safeTitle = escapeMd(item.title || '未命名日记') || `日记-${index + 1}`;
    // 文件名生成已收敛到 note-parser 的单一实现（旧实现在这里另写了一份 slice(0,60)，
    // 与 sanitizeFileName 的 slice(0,80) 不一致，且都可能切坏 emoji 代理对）。
    const fileName = buildNoteFileName(item, index);

    const lines = [];
    // YAML frontmatter —— 使用正确的 YAML 字符串序列化
    lines.push('---');
    lines.push(`title: ${yamlSerializeString(item.title || '')}`);
    lines.push(`media_type: ${yamlSerializeString(resolveItemMediaType(item))}`);
    lines.push(`douban_id: ${yamlSerializeString(String(item.subjectId || ''))}`);
    lines.push(`douban_url: ${yamlSerializeString(item.link || '')}`);
    lines.push(`published_at: ${yamlSerializeString(item.publishedAt || '')}`);
    lines.push(`author: ${yamlSerializeString(item.author || '')}`);
    lines.push(`tags: ${yamlSerializeArray(item.tags || [])}`);
    lines.push('export_source: douban-books-movies-music-exporter');
    lines.push(`export_time: ${yamlSerializeString(now)}`);
    lines.push('---');
    lines.push('');

    // 正文：使用完整的 bodyMarkdown，保留段落结构
    if (item.bodyMarkdown) {
      lines.push(item.bodyMarkdown);
      lines.push('');
    } else if (item.summary) {
      lines.push('### 正文');
      lines.push('');
      lines.push(escapeMd(item.summary));
      lines.push('');
    }

    // 图片
    if (item.images && item.images.length > 0) {
      lines.push('## 图片');
      lines.push('');
      item.images.forEach((img) => {
        lines.push(`![${escapeMd(img.alt || '')}](${img.url})`);
      });
      lines.push('');
    }

    // 视频
    if (item.videos && item.videos.length > 0) {
      lines.push('## 视频');
      lines.push('');
      item.videos.forEach((v) => {
        lines.push(`[视频链接](${v.url})`);
      });
      lines.push('');
    }

    // 嵌入链接（书影音卡片等）
    if (item.embeddedLinks && item.embeddedLinks.length > 0) {
      lines.push('## 关联条目');
      lines.push('');
      item.embeddedLinks.forEach((link) => {
        lines.push(`- [${escapeMd(link.text)}](${link.url})`);
      });
      lines.push('');
    }

    // 标签与作者不再重复出现在正文里：它们已经在 YAML frontmatter 的
    // tags / author 属性里（Obsidian 阅读页顶部会自动显示属性），
    // 正文再抄一遍就是用户抱怨的那种冗余。

    // 结尾只留一条**有用**的溯源：指向豆瓣原文。
    // 导出工具名/导出时间在 frontmatter 与 README.txt 各说一次，不再每篇刷一行；
    // 抓取状态（pending/ok）是过程指标，只对失败有意义 —— 失败才提示。
    lines.push('---');
    lines.push('');
    if (item.fetchStatus === 'failed') {
      lines.push(`> [!warning] 详情页抓取失败`);
      if (item.fetchError) lines.push(`> ${escapeMd(item.fetchError)}`);
      lines.push('');
    }
    lines.push(item.link ? `📖 [在豆瓣查看这篇日记](${item.link})` : '📖 本文件由「豆瓣书影音导出工具」生成');
    lines.push('');

    files.push({ fileName, content: lines.join('\n'), mimeType: 'text/markdown;charset=utf-8;' });
  });

  // 广播条目：每条一个 .md（与日记一致的 Obsidian 习惯：一条 = 一个可双链的笔记）。
  broadcastItems.forEach((item, index) => {
    const fileName = buildBroadcastMdFileName(item, index);
    files.push({
      fileName,
      content: buildBroadcastMarkdown(item, { now, escapeMd }),
      mimeType: 'text/markdown;charset=utf-8;',
    });
  });

  return files;
}

/** 广播 Markdown 文件名：日期 + 活动类型 + 广播 ID（ID 保证同一天多条不重名，createZip 对重名是抛错的） */
export function buildBroadcastMdFileName(item, index = 0) {
  const day = String((item && item.publishedAt) || '').slice(0, 10) || 'unknown-date';
  const id = String((item && item.broadcastId) || (item && item.subjectId) || index + 1);
  const base = normalizeFileBaseName(item && item.title, { maxLen: 48, fallback: `${item && item.activityLabel ? item.activityLabel : '广播'}` });
  const safe = base.replace(/[\\/:*?\"<>|]/g, '-').slice(0, 48) || `broadcast-${index + 1}`;
  return `broadcasts/${day}-${safe}-${id}.md`;
}

/**
 * 一条广播 → 一个 Markdown 文档（含 YAML frontmatter）。
 * @param {object} item parseBroadcastItem 的产物
 * @param {{now?:string, escapeMd?:(string)=>string}} [options]
 * @returns {string}
 */
export function buildBroadcastMarkdown(item, options = {}) {
  const now = options.now || new Date().toISOString();
  const escapeMd = options.escapeMd || ((t) => String(t || ''));
  const lines = [];
  lines.push('---');
  lines.push(`title: ${yamlSerializeString(item.title || (item.activityLabel || '广播'))}`);
  lines.push('media_type: broadcast');
  lines.push(`broadcast_id: ${yamlSerializeString(String(item.broadcastId || ''))}`);
  lines.push(`douban_url: ${yamlSerializeString(item.link || '')}`);
  lines.push(`activity: ${yamlSerializeString(item.activity || '')}`);
  lines.push(`activity_label: ${yamlSerializeString(item.activityLabel || '')}`);
  lines.push(`published_at: ${yamlSerializeString(item.publishedAt || '')}`);
  // 页面原文一并保留：时间解析有近似（相对时间）时，这是唯一能对账的线索
  lines.push(`published_at_raw: ${yamlSerializeString(item.publishedAtRaw || '')}`);
  lines.push(`author: ${yamlSerializeString(item.author || '')}`);
  if (item.visibility) lines.push(`visibility: ${yamlSerializeString(item.visibility)}`);
  lines.push('export_source: douban-books-movies-music-exporter');
  lines.push(`export_time: ${yamlSerializeString(now)}`);
  lines.push('---');
  lines.push('');
  lines.push(`# ${item.activityLabel || '广播'} · ${String(item.publishedAt || '').slice(0, 10) || '时间未知'}`);
  lines.push('');

  if (item.bodyMarkdown || item.bodyText) {
    lines.push(item.bodyMarkdown || item.bodyText);
    lines.push('');
  } else if (item.fetchStatus === 'failed') {
    lines.push(`> ${item.fetchError || '该条广播没有可导出的内容（已删除或仅特定人群可见）。'}`);
    lines.push('');
  }

  if (item.subjectRef && (item.subjectRef.title || item.subjectRef.url)) {
    const sr = item.subjectRef;
    const head = sr.url ? `[${escapeMd(sr.title || '关联条目')}](${sr.url})` : escapeMd(sr.title || '关联条目');
    lines.push(`## 关联条目`);
    lines.push('');
    lines.push(`- ${head}${sr.rating ? ` · 我的评分 ${renderStarRating(sr.rating)}` : ''}`);
    if (sr.summary) lines.push(`- 摘要：${escapeMd(sr.summary)}`);
    lines.push('');
  }

  if (item.repost) {
    const r = item.repost;
    lines.push('## 转播来源');
    lines.push('');
    const who = r.author ? escapeMd(r.author) : '未知作者';
    const link = r.link ? ` — [原文](${r.link})` : '';
    lines.push(`> 转播自 ${who}${r.id ? `（广播 ${r.id}）` : ''}${link}`);
    if (r.text) lines.push(`> ${escapeMd(r.text).replace(/\n/g, ' ')}`);
    if (Array.isArray(r.images) && r.images.length) {
      lines.push('>');
      r.images.forEach((img) => lines.push(`> ![${escapeMd(img.alt || '')}](${img.url})`));
    }
    if (r.card && (r.card.title || r.card.url)) {
      lines.push('>');
      lines.push(`> 关联条目：${r.card.url ? `[${escapeMd(r.card.title || '')}](${r.card.url})` : escapeMd(r.card.title || '')}`);
    }
    lines.push('');
  }

  if (item.images && item.images.length) {
    lines.push('## 图片');
    lines.push('');
    item.images.forEach((img) => lines.push(`![${escapeMd(img.alt || '')}](${img.url})`));
    lines.push('');
  }
  if (item.videos && item.videos.length) {
    lines.push('## 视频');
    lines.push('');
    item.videos.forEach((v) => lines.push(`[视频链接](${v.url})`));
    lines.push('');
  }
  if (item.embeddedLinks && item.embeddedLinks.length) {
    lines.push('## 内嵌链接');
    lines.push('');
    item.embeddedLinks.forEach((l) => lines.push(`- [${escapeMd(l.text || l.url)}](${l.url})`));
    lines.push('');
  }
  if (item.stats && (item.stats.likes || item.stats.comments)) {
    lines.push(`> 互动：赞 ${item.stats.likes || 0} · 回应 ${item.stats.comments || 0}`);
    lines.push('');
  }
  // 来源行整篇只剩这一条，且做成有用的一次：点回豆瓣原广播
  lines.push(item.link ? `📖 [在豆瓣查看这条广播](${item.link})` : '📖 本文件由「豆瓣书影音导出工具」生成');
  lines.push('');
  return lines.join('\n');
}

// ============================================================
// 按需生成下载对象（仅构造被选中的格式）
// ============================================================
/**
 * Markdown 多文件 → 单个 ZIP。
 *
 * 为什么必须打包：Obsidian 是"每篇日记一个 .md"，100 篇就是 100 次下载。
 * 旧实现每篇之间 sleep(800ms)，也就是**要 80 秒**，而且 Chrome/Edge 会弹出
 * "该网站想要下载多个文件"的权限询问 —— 用户点错一次就只剩前几个文件，
 * 事后完全不知道自己少拿了什么。打成一个 .zip 才是能用的体验。
 *
 * 返回 null 表示只有一篇（那时直接下 .md 更好，没必要让用户多解一层 zip）。
 */
export function buildMarkdownBundle(files, baseName, meta = {}) {
  if (!Array.isArray(files) || files.length <= 1) return null;
  const entries = files.map((f) => ({ name: `douban-markdown/${f.fileName}`, data: utf8Bytes(String(f.content == null ? '' : f.content)) }));
  const isSub = (f) => String(f.fileName).startsWith(`${OBSIDIAN_ROOT_FOLDER}/`);
  const isBroad = (f) => String(f.fileName).startsWith('broadcasts/');
  const noteCount = meta.noteCount == null
    ? files.filter((f) => String(f.fileName).endsWith('.md') && !isSub(f) && !isBroad(f)).length
    : meta.noteCount;
  const subjectCount = meta.subjectCount == null ? files.filter(isSub).length : meta.subjectCount;
  const broadcastCount = meta.broadcastCount == null ? files.filter(isBroad).length : meta.broadcastCount;
  const baseFiles = files.filter((f) => String(f.fileName).endsWith('.base')).map((f) => f.fileName);
  const readme = [
    '豆瓣书影音导出 · Obsidian 文件包',
    '',
    '本包由「豆瓣书影音导出工具」douban-books-movies-music-exporter 生成',
    `导出时间：${meta.createdAt || new Date().toISOString()}`,
    `内容：书影音条目 ${subjectCount} 篇 · 日记 ${noteCount} 篇 · 广播 ${broadcastCount} 条 · 视图文件 ${baseFiles.length} 个`,
    '',
    '怎么用（30 秒）：',
    '  1) 解压后把 douban-markdown 目录里的**全部内容**复制进 vault 根目录，再重开 Obsidian',
    '     （目录结构：Douban/书·影·音 每个条目一篇、Douban/*.base 视图、broadcasts/ 每条广播一篇，',
    '      日记 .md 平铺在包根目录）；',
    '  2) 双击 .base 文件（如 豆瓣书籍.base）就是表格界面 —— Obsidian 1.9+ 内置 Bases，',
    '     不需要装任何插件；每个视图顶部可切换「全部 / 按状态分组 / 封面墙」；',
    '  3) 封面墙：进 Cards 视图 → 右上角设置 → Image property 选 cover；',
    '  4) 装了 Dataview 的话，属性同样可用（status / my_rating / douban_rating / creators …）。',
    '',
    '说明：',
    '  · 一个条目 = 一个 .md，因此可以 [[双链]]、按属性筛选；日记与广播同理；',
    '  · 正文里不再逐条重复「抓取状态 / 来源 / 导出工具」，需要的过程字段（含 pending 状态）',
    '    完整保留在同批 .json / .csv 产物里；',
    '  · 包内不含图片文件（避免再发一轮请求触发风控），图片与外链保持可点击。',
    '',
  ].join('\n');
  entries.unshift({ name: 'douban-markdown/README.txt', data: utf8Bytes(readme) });
  return { fileName: `${baseName}.obsidian.zip`, content: createZip(entries), mimeType: 'application/zip' };
}

/**
 * 判断这批条目能不能按 Notion 分库出表。
 * 规则：selectedMedia 是已知媒体，**且**这批条目实际都属于它，才分库。
 * 只满足前者不行——备份的 misc 组、清单页导出的混合结果都会假分成"某一类"，
 * 然后导出一堆空列（这正是任务书要修的现象）。
 */
function resolveNotionMediaKind(selectedMedia, items) {
  const want = String(selectedMedia || '').toLowerCase();
  if (!NOTION_SCHEMAS[want]) return '';
  const kinds = new Set((items || []).map((it) => String(resolveItemMediaType(it) || '').toLowerCase()));
  if (kinds.size !== 1 || !kinds.has(want)) return '';
  return want;
}

function resolveNotionGroupMedia(items) {
  const kinds = new Set((items || []).map((it) => String(resolveItemMediaType(it) || '').toLowerCase()));
  if (kinds.size !== 1) return '';
  const only = [...kinds][0];
  return NOTION_SCHEMAS[only] ? only : '';
}

/**
 * @param {object} [options]
 *   - columnLabels: {fieldId: 新列名} —— 来自导出方案（profile）。
 *     只改表头文字，不改取数键（rows 仍按 spreadsheetKey / notionKey 取值），
 *     所以改名不会让任何一列变空。
 */
export function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats, options = {}) {
  const validation = validateSelectedFields(selectedFields);
  if (!validation.valid) {
    throw new Error(validation.error);
  }

  if (!selectedFormats || selectedFormats.size === 0) {
    throw new Error('至少需要选择一个导出格式，请勾选要生成的文件格式。');
  }

  const sortedItems = sortItemsForArchive(items);
  const nowIso = new Date().toISOString();
  const datePart = nowIso.split('T')[0].replaceAll('-', '');
  const base = `douban-${selectedMedia}-${mode}-${datePart}`;
  // 只有当这批条目里真的存在日记时，才加"正文 / 标签 / 发布时间"这几列。
  // 书影音导出多出一整列空值，比少一列更烦人（表头噪声、Notion 里多一个空属性）。
  const includeNoteFields = sortedItems.some(isNoteItem);
  // 广播同理：只有本次条目里真的有广播时才加那 10 列
  const includeBroadcastFields = sortedItems.some(isBroadcastItem);
  const medias = [...new Set(sortedItems.map((i) => resolveItemMediaType(i)))];
  const headerOptions = {
    includeNoteFields,
    includeBroadcastFields,
    medias,
    columnLabels: options && options.columnLabels ? options.columnLabels : null,
  };
  const tableMedia = (() => {
    const want = String(selectedMedia || '').toLowerCase();
    if (PER_MEDIA_TABLE_SCHEMAS[want] && (sortedItems.length === 0 || (medias.length === 1 && medias[0] === want))) {
      return want;
    }
    if (medias.length === 1 && PER_MEDIA_TABLE_SCHEMAS[medias[0]]) return medias[0];
    return '';
  })();
  const tableOptions = {
    ...headerOptions,
    includeTechnicalFields: options && options.includeTechnicalFields,
    legacyBilingualHeaders: Boolean(options && options.legacyBilingualHeaders),
  };
  const spreadsheetHeaders = tableMedia && !tableOptions.legacyBilingualHeaders
    ? getMediaTableHeaders(tableMedia, selectedFields, tableOptions)
    : getSpreadsheetHeaders(selectedFields, headerOptions);
  const notionHeaders = getNotionHeaders(selectedFields, headerOptions);

  const downloads = {};

  // 仅构造被选中的格式，未选中的格式不创建 Blob、data URL 或额外大型字符串
  if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET)) {
    const spreadsheetRows = tableMedia && !tableOptions.legacyBilingualHeaders
      ? buildMediaTableRows(tableMedia, sortedItems, tableOptions)
      : buildSpreadsheetRows(sortedItems, headerOptions);
    const spreadsheetCsv = createCsvText(spreadsheetRows, spreadsheetHeaders);
    downloads.spreadsheet = {
      fileName: `${base}.csv`,
      content: spreadsheetCsv,
      mimeType: 'text/csv;charset=utf-8;',
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
    // 分库交付（任务书 §二/§五）：这批条目只属于一种媒体时，用它**自己那套字段白名单**
    // 出表——中文列名、数值/日期归一、技术列排到最后。
    // 混装批次（selectedMedia='all'/'mixed'）仍走通用双语表头：Notion 一次导入只建一个库，
    // 把书和日记塞进同一张表正是用户要摆脱的东西，所以这里绝不分库假装成功。
    const groupMedia = resolveNotionMediaKind(selectedMedia, sortedItems);
    if (groupMedia) {
      const csv = buildNotionCsv(groupMedia, sortedItems, {
        selectedFields: selectedFields && selectedFields.size ? selectedFields : null,
      });
      assertNotionBundleIntegrity({ files: [{ fileName: csv.fileName, content: csv.content }], medias: [groupMedia] });
      downloads.notion = {
        fileName: csv.fileName,
        content: csv.content,
        mimeType: 'text/csv;charset=utf-8;',
        perDatabase: true,
        database: NOTION_SCHEMAS[groupMedia].database,
        columns: csv.columns,
      };
      // 日记/广播的正文不是 CSV 能表达的东西（属性有长度上限，塞进去就是静默截断）。
      // 所以这两种类型的 Notion 交付是一个 zip：CSV + 每篇一个 .md 页面 + 视图配置 + 导入指南。
      // 书影音仍是单文件 CSV —— 能一文件解决就别让用户多解压一层（零配置也要好用）。
      if (PAGE_DIRS[groupMedia]) {
        const bundle = buildNotionBundle({ [groupMedia]: sortedItems }, { columnLabels: headerOptions.columnLabels });
        assertNotionBundleIntegrity(bundle);
        downloads.notion.bundle = {
          fileName: `${base}.notion.zip`,
          content: createZip(bundle.files.map((f) => ({ name: f.fileName, data: f.content }))),
          mimeType: 'application/zip',
          fileCount: bundle.files.length,
        };
      }
    } else {
      const notionRows = buildNotionRows(sortedItems, headerOptions);
      const notionCsv = createCsvText(notionRows, notionHeaders);
      downloads.notion = {
        fileName: `${base}.notion.csv`,
        content: notionCsv,
        mimeType: 'text/csv;charset=utf-8;',
        perDatabase: false,
        mixedBatch: true,
      };
    }
  }

  if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN)) {
    // 字段选择必须对 Obsidian 同样生效（"导出什么内容由用户决定"是硬要求）：
    // 没勾的字段不写 YAML 属性、不进正文小节、也不出现在 .base 的列里。
    const obsidianFiles = buildObsidianMd(sortedItems, { fields: selectedFields, now: nowIso });
    downloads.obsidian = {
      files: obsidianFiles.map((f) => ({
        fileName: f.fileName,
        content: f.content,
        mimeType: 'text/markdown;charset=utf-8;',
      })),
      bundle: buildMarkdownBundle(obsidianFiles, base, {
        createdAt: nowIso,
        noteCount: sortedItems.filter(isNoteItem).length,
        broadcastCount: sortedItems.filter(isBroadcastItem).length,
        subjectCount: sortedItems.filter((it) => !isNoteItem(it) && !isBroadcastItem(it)).length,
      }),
      count: obsidianFiles.length,
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.DOCX)) {
    const docx = buildNotesDocx(sortedItems, {
      title: `豆瓣${mode || '导出'}备份`,
      mediaLabel: selectedMedia,
      modeLabel: mode,
      createdAt: nowIso,
    });
    // content 是 **Uint8Array**：下游必须 new Blob([bytes]) 原样写出。
    // 走 base64/data URL 字符串会得到一段"看起来像文件"的纯文本，Word 报损坏（P0 同源教训）。
    downloads.docx = {
      fileName: docx.fileName,
      content: docx.content,
      mimeType: DOCX_MIME_TYPE,
      stats: docx.stats,
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.XLSX)) {
    const spreadsheetRows = tableMedia && !tableOptions.legacyBilingualHeaders
      ? buildMediaTableRows(tableMedia, sortedItems, tableOptions)
      : buildSpreadsheetRows(sortedItems, headerOptions);
    // 注意：这里是 **Uint8Array 二进制内容**，下游必须用 new Blob([bytes]) 原样写出。
    // 一旦把它当字符串处理（或退回成 data URL），下载下来的 .xlsx 就打不开。
    let spreadsheetXlsx;
    if (tableMedia && !tableOptions.legacyBilingualHeaders) {
      spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders, {
        sheetName: MEDIA_SHEET_NAMES[tableMedia] || 'Sheet1',
      });
    } else if (!tableOptions.legacyBilingualHeaders && medias.length > 1 && medias.some((m) => PER_MEDIA_TABLE_SCHEMAS[m])) {
      const groupedByMedia = new Map();
      for (const it of sortedItems) {
        const m = resolveItemMediaType(it);
        const key = PER_MEDIA_TABLE_SCHEMAS[m] ? m : 'other';
        if (!groupedByMedia.has(key)) groupedByMedia.set(key, []);
        groupedByMedia.get(key).push(it);
      }
      const sheets = [];
      for (const m of ['book', 'movie', 'music', 'note', 'broadcast']) {
        const list = groupedByMedia.get(m);
        if (!list || !list.length) continue;
        sheets.push({
          name: MEDIA_SHEET_NAMES[m],
          headers: getMediaTableHeaders(m, selectedFields, tableOptions),
          rows: buildMediaTableRows(m, list, tableOptions),
        });
      }
      const otherList = groupedByMedia.get('other');
      if (otherList && otherList.length) {
        sheets.push({
          name: '其他',
          headers: spreadsheetHeaders,
          rows: buildSpreadsheetRows(otherList, headerOptions),
        });
      }
      spreadsheetXlsx = buildMultiSheetXlsx(sheets);
    } else {
      spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders);
    }
    downloads.xlsx = {
      fileName: `${base}.xlsx`,
      content: spreadsheetXlsx,
      mimeType: XLSX_MIME_TYPE,
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.JSON)) {
    const rawJsonText = JSON.stringify(sortedItems, null, 2);
    downloads.json = {
      fileName: `${base}.json`,
      content: rawJsonText,
      mimeType: 'application/json;charset=utf-8;',
    };
  }

  return downloads;
}

export { EXPORT_FORMATS };


/**
 * 为全量备份/多类别导出构建单个多 Sheet Excel 工作簿（书籍 / 电影 / 音乐 / 日记 / 广播）。
 * 每个 Sheet 使用各自媒体的专属中文表头，零跨媒体空列。
 *
 * @param {Map<string, object[]> | Record<string, object[]>} groupedItems
 * @param {{
 *   baseName?: string,
 *   fieldsForGroup?: ((group: string) => Set<string>|null) | Set<string> | null,
 *   columnLabels?: Record<string,string>|null,
 *   includeTechnicalFields?: boolean,
 *   legacyBilingualHeaders?: boolean,
 * }} [options]
 * @returns {{fileName: string, content: Uint8Array, mimeType: string, sheetNames: string[]}|null}
 */
export function buildBackupWorkbook(groupedItems, options = {}) {
  const entries = groupedItems instanceof Map ? [...groupedItems.entries()] : Object.entries(groupedItems || {});
  const byGroup = new Map(entries);
  const order = ['book', 'movie', 'music', 'note', 'broadcast'];
  const sheets = [];
  const sheetNames = [];

  for (const media of order) {
    const list = byGroup.get(media);
    if (!Array.isArray(list) || !list.length) continue;
    const sorted = sortItemsForArchive(list);
    const fields =
      typeof options.fieldsForGroup === 'function'
        ? options.fieldsForGroup(media)
        : options.fieldsForGroup instanceof Set
          ? options.fieldsForGroup
          : null;
    const opts = {
      columnLabels: options.columnLabels || null,
      includeTechnicalFields: options.includeTechnicalFields,
      legacyBilingualHeaders: Boolean(options.legacyBilingualHeaders),
    };
    const name = MEDIA_SHEET_NAMES[media] || media;
    sheets.push({
      name,
      headers: getMediaTableHeaders(media, fields, opts),
      rows: buildMediaTableRows(media, sorted, opts),
    });
    sheetNames.push(name);
  }

  if (!sheets.length) return null;
  const baseName = options.baseName || `douban-backup-${new Date().toISOString().slice(0, 10)}`;
  return {
    fileName: `${baseName}.xlsx`,
    content: buildMultiSheetXlsx(sheets),
    mimeType: XLSX_MIME_TYPE,
    sheetNames,
  };
}
