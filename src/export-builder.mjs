// 豆瓣书影音导出工具 - 生产导出构建模块
// 提取自 script.js 的纯数据构造逻辑，供 Userscript 生产代码和测试共同导入。
// 禁止在测试文件中重新复制此处的业务实现。

import { buildXlsx, XLSX_MIME_TYPE } from './xlsx-builder.mjs';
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
  resolveItemMediaType,
} from './export-pure.mjs';

export { buildSpreadsheetRows, buildNotionRows, resolveItemMediaType };
import {
  yamlSerializeString,
  yamlSerializeArray,
  buildNoteFileName,
} from './note-parser.mjs';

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
export function buildObsidianMd(items) {
  const escapeMd = (text) =>
    String(text || '').replace(/[`*_~\[\]()#+!{}>.<\\-]/g, '\\$&');

  const now = new Date().toISOString();

  // 将条目分组：日记条目需要独立文件，非日记条目合并到一个文件。
  // 统一走 isNoteItem（media 为真源、mediaType 为别名），
  // 避免旧实现只认 mediaType 导致的"日记被当成普通条目合并导出"。
  const noteItems = items.filter(isNoteItem);
  const otherItems = items.filter((item) => !isNoteItem(item));

  const files = [];

  // 非日记条目：保持原有合并单文件行为
  if (otherItems.length > 0) {
    const lines = [
      '# 豆瓣书影音导出',
      '',
      `导出生成时间：${now}`,
      `条目总数：${otherItems.length}`,
      '',
      '---',
      '',
    ];
    otherItems.forEach((item, index) => {
      const safeTitle = escapeMd(item.title || '未命名条目') || `条目 ${index + 1}`;
      lines.push(`## [[${safeTitle}]]`);
      lines.push('');
      lines.push('---');
      lines.push(`类型：${resolveItemMediaType(item)}`);
      lines.push(`标记状态：${item.status || ''}`);
      lines.push(`创作者：${item.creators || item.author || ''}`);
      if (item.author) lines.push(`作者：${item.author}`);
      if (item.countryOrRegion) lines.push(`国家/地区：${item.countryOrRegion}`);
      if (item.doubanRating) lines.push(`豆瓣评分：${item.doubanRating}`);
      if (item.myRating) lines.push(`我的评分：${item.myRating}`);
      if (item.markedAt) lines.push(`标记日期：${item.markedAt}`);
      if (item.dateText) lines.push(`发行/出版日期：${item.dateText}`);
      if (item.year) lines.push(`年份：${item.year}`);
      if (item.publisherOrStudio) lines.push(`出版社/制片地区/厂牌：${item.publisherOrStudio}`);
      if (item.identifier) lines.push(`ISBN/条形码/IMDb：${item.identifier}`);
      if (item.isbn) lines.push(`ISBN：${item.isbn}`);
      if (item.genre) lines.push(`流派/类型：${item.genre}`);
      if (item.price) lines.push(`定价：${item.price}`);
      if (item.subjectId) lines.push(`豆瓣条目 ID：${item.subjectId}`);
      if (item.link) lines.push(`豆瓣链接：${item.link}`);
      if (item.cover) lines.push(`封面：![${safeTitle}](${item.cover})`);
      if (item.fetchStatus) lines.push(`抓取状态：${item.fetchStatus}`);
      if (item.fetchError) lines.push(`抓取错误：${item.fetchError}`);
      lines.push('');
      lines.push('---');
      lines.push('');
      if (item.comment) {
        lines.push('### 简评');
        lines.push('');
        lines.push(escapeMd(item.comment));
        lines.push('');
      }
      if (item.summary) {
        lines.push('### 摘要');
        lines.push('');
        lines.push(escapeMd(item.summary));
        lines.push('');
      }
      if (item.rawInfo && Object.keys(item.rawInfo).length > 0) {
        lines.push('### 原始信息');
        lines.push('');
        lines.push('```json');
        lines.push(JSON.stringify(item.rawInfo, null, 2));
        lines.push('```');
        lines.push('');
      }
      lines.push('> 来源：豆瓣书影音 | 导出工具：douban-books-movies-music-exporter');
      lines.push('');
      lines.push('---');
      lines.push('');
    });
    const fileName = `douban-other-${now.replace(/[:.-]/g, '')}.obsidian.md`;
    files.push({ fileName, content: lines.join('\n') });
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

    // 标签
    if (item.tags && item.tags.length > 0) {
      lines.push('## 标签');
      lines.push('');
      lines.push(item.tags.map((t) => `#${escapeMd(t)}`).join(' '));
      lines.push('');
    }

    // 作者
    if (item.author) {
      lines.push('## 作者');
      lines.push('');
      lines.push(item.author);
      lines.push('');
    }

    lines.push('---');
    lines.push('');
    lines.push(`> 抓取状态：${item.fetchStatus || '未知'}`);
    if (item.fetchError) {
      lines.push(`> 抓取错误：${escapeMd(item.fetchError)}`);
    }
    lines.push('> 来源：豆瓣日记 | 导出工具：douban-books-movies-music-exporter');

    files.push({ fileName, content: lines.join('\n') });
  });

  return files;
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
  const noteCount = meta.noteCount == null ? files.length : meta.noteCount;
  entries.unshift({
    name: 'douban-markdown/README.txt',
    data: utf8Bytes(
      [
        '豆瓣导出 · Markdown 文件包',
        `生成时间：${meta.createdAt || new Date().toISOString()}`,
        `文件数：${files.length}（其中日记 ${noteCount} 篇）`,
        '',
        '用法：',
        '  1) 解压后把 douban-markdown 文件夹整体拖进 Obsidian 的 vault 目录即可；',
        '  2) 每个 .md 顶部都有 YAML frontmatter（标题 / 豆瓣 ID / 发布时间 / 标签），',
        '     可以直接被 Obsidian、Logseq、Hugo 等工具索引；',
        '  3) 图片与外链保留为可点击链接，包内不含图片文件（避免再发一轮请求触发风控）。',
      ].join('\n'),
    ),
  });
  return { fileName: `${baseName}.obsidian.zip`, content: createZip(entries), mimeType: 'application/zip' };
}

export function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats) {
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
  const headerOptions = { includeNoteFields };
  const spreadsheetHeaders = getSpreadsheetHeaders(selectedFields, headerOptions);
  const notionHeaders = getNotionHeaders(selectedFields, headerOptions);

  const downloads = {};

  // 仅构造被选中的格式，未选中的格式不创建 Blob、data URL 或额外大型字符串
  if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET)) {
    const spreadsheetRows = buildSpreadsheetRows(sortedItems, headerOptions);
    const spreadsheetCsv = createCsvText(spreadsheetRows, spreadsheetHeaders);
    downloads.spreadsheet = {
      fileName: `${base}.csv`,
      content: spreadsheetCsv,
      mimeType: 'text/csv;charset=utf-8;',
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
    const notionRows = buildNotionRows(sortedItems, headerOptions);
    const notionCsv = createCsvText(notionRows, notionHeaders);
    downloads.notion = {
      fileName: `${base}.notion.csv`,
      content: notionCsv,
      mimeType: 'text/csv;charset=utf-8;',
    };
  }

  if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN)) {
    const obsidianFiles = buildObsidianMd(sortedItems);
    downloads.obsidian = {
      files: obsidianFiles.map((f) => ({
        fileName: f.fileName,
        content: f.content,
        mimeType: 'text/markdown;charset=utf-8;',
      })),
      bundle: buildMarkdownBundle(obsidianFiles, base, {
        createdAt: nowIso,
        noteCount: sortedItems.filter(isNoteItem).length,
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
    const spreadsheetRows = buildSpreadsheetRows(sortedItems, headerOptions);
    // 注意：这里是 **Uint8Array 二进制内容**，下游必须用 new Blob([bytes]) 原样写出。
    // 一旦把它当字符串处理（或退回成 data URL），下载下来的 .xlsx 就打不开。
    const spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders);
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
