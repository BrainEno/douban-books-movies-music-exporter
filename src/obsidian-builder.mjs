// 豆瓣书影音导出工具 - Obsidian 渲染层
//
// 为什么要单独一个模块（而不是继续写在建 export-builder 的合并模板里）：
// 审计（用户实测 2026-12-16，REPORT.md §9 第 9 条）发现"书影音导出到 Obsidian 很丑"
// 不是缺插件，而是这份模板本身的结构问题——
//   1. 698 条条目全塞进 1 个 .md：Bases 的表格视图只能看到**文件列表**（83 个日记），
//      条目既没有属性也没有行，插件装了也白装；
//   2. 每条都无条件打印 `创作者：`（空值）、`抓取状态：pending`（中间态）、
//      `> 来源：豆瓣书影音 | 导出工具：…`（整页重复 698 次）；
//   3. 转义正则把 `[]*_~()#+!{}>.<-\` 全部反斜杠化，中文简评变成 `\寒江独钓\` 式的渣；
//   4. 评分是裸数字 `5`，Notion 里是星级，观感差距就出在这里。
// 结论：**一个条目 = 一个 .md（带 YAML Properties）+ 一个 .base 表格视图**，
// 这才是 Obsidian 1.9+ 原生（Bases/Properties，无需社区插件）的正确形态。
//
// .base 语法依据官方帮助文档 obsidian-help/en/Bases/"Bases syntax.md"（只使用文档
// 明确列出的键：filters / properties.displayName / views[].type,name,limit,groupBy,
// groupOrder,filters,order,summaries）；文档未定义的键（例如 sort）一律不写，
// 避免版本差异导致整个 base 解析失败。
//
// 自定义化约束：导出字段由 profile 决定（`fields` 参数）。用户没勾的字段既不写进
// YAML，也不进 .base 的列顺序——空列比少一列更难看。

import {
  yamlSerializeString,
  yamlSerializeArray,
  normalizeFileBaseName,
} from './note-parser.mjs';
import { resolveItemMediaType, upgradeDoubanCoverUrl } from './export-pure.mjs';

// ============================================================
// 常量
// ============================================================

export const OBSIDIAN_ROOT_FOLDER = 'Douban';

// 目录名用中文：导出包解压进库后 `Douban/书`、`Douban/影` 一眼可辨，
// 且 Bases 的过滤器走 media_type 属性（不依赖目录），解压时改不改名都不影响表格。
export const OBSIDIAN_CATEGORY = {
  book: { folder: '书', label: '书', baseName: '豆瓣书籍' },
  movie: { folder: '影', label: '影', baseName: '豆瓣影视' },
  music: { folder: '音', label: '音', baseName: '豆瓣音乐' },
};

// ============================================================
// 文本处理
// ============================================================

// 行内 Markdown 只需要"真正会破坏排版"的字符被转义。
// 旧实现的转义集覆盖了中文文本里高频出现的 - ( ) . > # 等，结果整段简评全是反斜杠。
export function escapeObsidianInline(text) {
  const str = String(text || '');
  return str
    .replace(/\\/g, '\\\\')
    // 方括号会凭空造出链接语法
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    // 成对的 * _ ` 会变成强调/代码；单个也可能与下一行的同类符号配对，一律转义
    .replace(/[*_`~]/g, '\\$&')
    // 管道符会撕碎表格/引用块
    .replace(/\|/g, '\\|')
    // 行首的 # 会变成标题（字号突变，最难看的一种）；> 保持原样即可
    .replace(/^([ \t]*)#/gm, '$1\\#')
    // 行首的 - * 数字. 不转义：那是作者自己写的列表符号，照原样渲染才叫忠实
    // HTML 标签在 Obsidian 里按真 HTML 渲染，会吞掉后续文字
    .replace(/<(?=[A-Za-z/!])/g, '&lt;');
}

// 单行化：YAML 与 callout 里都不能出现裸换行
export function toSingleLine(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

// 评分 → 星级。这是"Obsidian 不如 Notion 好看"最直观的一处。
// 支持 0–5（我的评分）与 0–10（豆瓣评分）两种刻度。
export function renderStarRating(value, { scale = 5 } = {}) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return '';
  const onScale = scale === 10 ? num / 2 : num;
  // 只用 ★☆：半星字形（⯨/½）在 Windows 默认字体里多半是豆腐块，反而更丑
  const filled = Math.max(1, Math.min(5, Math.round(onScale)));
  return '★'.repeat(filled) + '☆'.repeat(5 - filled);
}

// 数字归一化：YAML 里写数字而不是字符串，Bases 才能排序/求平均
export function toNumberOrNull(value) {
  if (value === undefined || value === null || value === '') return null;
  const num = Number(String(value).replace(/[^\d.]/g, ''));
  return Number.isFinite(num) ? num : null;
}

export function toYearOrNull(value) {
  const match = String(value || '').match(/\d{4}/);
  return match ? Number(match[0]) : null;
}

const PURE_YEAR_RE = /^(19|20)\d{2}$/;

// 创作者/流派这类"列表或分隔符串"的字段 → 数组，Obsidian Properties 里是列表属性
export function toListOrNull(value, { filterYears = false, splitComma = false } = {}) {
  if (value === undefined || value === null || value === '') return null;
  const splitter = splitComma ? /[;/；、|,，]/ : /[;/；、|]/;
  const rawList = Array.isArray(value) ? value : [value];
  const arr = [];
  const seen = new Set();
  for (const entry of rawList) {
    const raw = entry && typeof entry === 'object' && entry.name ? entry.name : entry;
    const str = toSingleLine(raw);
    if (!str) continue;
    for (const part of str.split(splitter)) {
      const cleaned = toSingleLine(part);
      if (!cleaned) continue;
      if (filterYears && PURE_YEAR_RE.test(cleaned)) continue;
      if (seen.has(cleaned)) continue;
      seen.add(cleaned);
      arr.push(cleaned);
    }
  }
  return arr.length ? arr : null;
}

// ============================================================
// 字段映射：profile 的 field id → Obsidian 属性名 + 中文显示名
// ============================================================

// 属性名沿用日记 frontmatter 已有的 snake_case 约定（media_type / douban_id / douban_url），
// 书影音与日记共用一套命名，Bases 里才能混着筛。
// body: 该字段进正文哪一段（meta=条目信息，mine=我的记录，text=长文本小节）
export const OBSIDIAN_FIELD_MAP = [
  { id: 'status', prop: 'status', label: '标记状态', group: 'mine' },
  { id: 'myRating', prop: 'my_rating', label: '我的评分', group: 'mine', kind: 'rating5' },
  { id: 'markedAt', prop: 'marked_at', label: '标记日期', group: 'mine', kind: 'dateish' },
  { id: 'doubanRating', prop: 'douban_rating', label: '豆瓣评分', group: 'meta', kind: 'rating10' },
  { id: 'creators', prop: 'creators', label: '创作者', group: 'meta', kind: 'list' },
  { id: 'author', prop: 'author', label: '作者', group: 'meta', kind: 'list' },
  { id: 'countryOrRegion', prop: 'country_or_region', label: '国家/地区', group: 'meta' },
  { id: 'year', prop: 'year', label: '年份', group: 'meta', kind: 'year' },
  { id: 'dateText', prop: 'date_text', label: '发行/出版日期', group: 'meta' },
  { id: 'publisherOrStudio', prop: 'publisher_or_studio', label: '出版社/制片/厂牌', group: 'meta' },
  { id: 'genre', prop: 'genre', label: '流派/类型', group: 'meta', kind: 'list' },
  { id: 'identifier', prop: 'identifier', label: 'ISBN/条形码/IMDb', group: 'meta' },
  { id: 'price', prop: 'price', label: '定价', group: 'meta' },
  { id: 'comment', prop: 'my_comment', label: '简评', group: 'section', kind: 'section' },
  { id: 'summary', prop: 'summary', label: '内容简介', group: 'section', kind: 'section' },
  // title / mediaType / subjectId / link / rawInfo / fetchStatus / fetchError / encodingStatus
  // 不进这张表：它们分别由文件名、目录、douban_id、douban_url、正文、
  // 以及 .json 产物承担，重复写进 YAML 只会变成用户抱怨的那种冗余。
];

export const OBSIDIAN_PROP_LABELS = (() => {
  const map = {};
  OBSIDIAN_FIELD_MAP.forEach((f) => {
    map[f.prop] = f.label;
  });
  map.file_name = '标题';
  map.douban_id = '豆瓣条目 ID';
  map.douban_url = '豆瓣链接';
  return map;
})();

// ============================================================
// 单个条目 → 一个 .md
// ============================================================

// Obsidian 不允许文件名里出现 # ^ [ ] |，且以点号 `.` 开头的文件会被 Obsidian / Bases 视为隐藏文件而忽略
export function obsidianSafeFileBase(title, fallback) {
  const fb = fallback || '未命名条目';
  const cleaned = String(title || '')
    .replace(/[\u0000-\u001F\u007F-\u009F]/g, '')
    .replace(/[#^[\]|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '');
  return normalizeFileBaseName(cleaned, { maxLen: 60, fallback: fb });
}

function serializeYamlList(prop, list, { blockList = false } = {}) {
  if (!blockList) return `${prop}: ${yamlSerializeArray(list)}`;
  if (!Array.isArray(list) || list.length === 0) return `${prop}: []`;
  return `${prop}:\n${list.map((item) => `  - ${yamlSerializeString(String(item))}`).join('\n')}`;
}

/**
 * 一个书影音条目 → 一个 Obsidian 笔记文件。
 * @param {object} item 归一化后的条目
 * @param {{index?:number, now?:string, fields?:Set<string>|null, usedNames?:Map<string,number>, yamlBlockList?:boolean, linkCreators?:boolean, coverQuality?:'s'|'m'|'l'|'original'}} options
 * @returns {{fileName:string, content:string, mediaType:string, props:Object}}
 */
export function buildSubjectObsidianFile(item, options = {}) {
  const now = options.now || new Date().toISOString();
  const fields = options.fields instanceof Set ? options.fields : null;
  const yamlBlockList = Boolean(options.yamlBlockList);
  const linkCreators = Boolean(options.linkCreators);
  const coverQuality = options.coverQuality || '';
  const mediaType = resolveItemMediaType(item) || 'other';
  const category = OBSIDIAN_CATEGORY[mediaType];
  const title = toSingleLine(item.title) || `未命名条目${options.index !== undefined ? ` ${options.index + 1}` : ''}`;

  const base = obsidianSafeFileBase(title, category ? `${category.label}条目` : '条目');
  // 同名条目（重名书/同名专辑很常见）必须去重，否则后一个会覆盖前一个
  const used = options.usedNames || null;
  let unique = base;
  if (used) {
    const key = `${category ? category.folder : '其他'}/${base.toLowerCase()}`;
    const seen = used.get(key) || 0;
    used.set(key, seen + 1);
    if (seen > 0) unique = `${base}-${String(item.subjectId || seen + 1)}`;
  }
  const folder = `${OBSIDIAN_ROOT_FOLDER}/${category ? category.folder : '其他'}`;
  const fileName = `${folder}/${unique}.md`;

  // ---------- YAML Properties ----------
  const props = []; // {line, prop, value} 保序
  const push = (prop, value, raw) => {
    if (value === null || value === undefined || value === '') return;
    props.push({ prop, line: raw || `${prop}: ${yamlSerializeString(String(value))}` });
  };

  push('title', title);
  push('media_type', mediaType);
  push('douban_id', String(item.subjectId || ''));
  push('douban_url', item.link || '');

  const usedProps = [];
  const want = (id) => !fields || fields.has(id);

  const addNumber = (prop, value) => {
    const num = toNumberOrNull(value);
    if (num === null) return;
    props.push({ prop, line: `${prop}: ${num}` });
    usedProps.push(prop);
  };
  const addList = (prop, value, opts) => {
    const list = toListOrNull(value, opts);
    if (!list) return;
    const formatted = opts && opts.wikilink ? list.map((entry) => `[[${entry}]]`) : list;
    props.push({ prop, line: serializeYamlList(prop, formatted, { blockList: yamlBlockList }) });
    usedProps.push(prop);
  };
  const addText = (prop, value) => {
    const text = toSingleLine(value);
    if (!text) return;
    props.push({ prop, line: `${prop}: ${yamlSerializeString(text)}` });
    usedProps.push(prop);
  };

  const creatorsNorm = toSingleLine(Array.isArray(item.creators) ? item.creators.join(',') : item.creators);
  const authorNorm = toSingleLine(Array.isArray(item.author) ? item.author.join(',') : item.author);
  const skipDuplicateMusicAuthor = mediaType === 'music' && Boolean(creatorsNorm) && authorNorm === creatorsNorm;

  OBSIDIAN_FIELD_MAP.forEach((f) => {
    if (!want(f.id) || f.kind === 'section') return;
    if (f.id === 'author' && skipDuplicateMusicAuthor) return;
    const value = item[f.id];
    if (value === undefined || value === null || value === '') return;
    if (f.kind === 'list') {
      const isCreatorField = f.id === 'creators' || f.id === 'author';
      addList(f.prop, value, {
        filterYears: f.id === 'genre',
        splitComma: isCreatorField || f.id === 'genre',
        wikilink: linkCreators && isCreatorField,
      });
    } else if (f.kind === 'rating5' || f.kind === 'rating10') addNumber(f.prop, value);
    else if (f.kind === 'year') {
      const y = toYearOrNull(value);
      if (y === null) return;
      props.push({ prop: f.prop, line: `${f.prop}: ${y}` });
      usedProps.push(f.prop);
    } else addText(f.prop, value);
  });

  // cover 同时进 YAML（Cards 视图的封面图属性要选它）和正文（阅读页直接显示）
  const resolvedCover = item.cover ? (coverQuality ? upgradeDoubanCoverUrl(item.cover, coverQuality) : String(item.cover)) : '';
  if (want('cover') && resolvedCover) {
    push('cover', resolvedCover);
    usedProps.push('cover');
  }

  // 标签：状态直接做成嵌套 tag，Obsidian 侧栏/搜索能一键聚合，
  // 与日记的 douban/note 共用同一套标签体系。
  const tags = ['douban'];
  if (category) tags.push(`douban/${category.folder}`);
  const statusTag = toSingleLine(item.status || '').replace(/\s+/g, '');
  if (statusTag) tags.push(`douban/${statusTag}`);
  if (Array.isArray(item.tags)) {
    item.tags.forEach((rawTag) => {
      const cleaned = toSingleLine(rawTag || '').replace(/\s+/g, '-');
      if (cleaned && !tags.includes(cleaned)) tags.push(cleaned);
    });
  }
  props.push({ prop: 'tags', line: serializeYamlList('tags', tags, { blockList: yamlBlockList }) });
  usedProps.push('tags');

  if (want('visibility') && item.visibility) {
    push('visibility', String(item.visibility));
    usedProps.push('visibility');
  }

  push('export_source', 'douban-books-movies-music-exporter');
  push('export_time', now);

  // ---------- 正文 ----------
  const lines = [];
  lines.push('---');
  props.forEach((p) => lines.push(p.line));
  lines.push('---');
  lines.push('');
  lines.push(`# ${escapeObsidianInline(title)}`);
  lines.push('');

  if (want('cover') && resolvedCover) {
    lines.push(`![封面](${resolvedCover})`);
    lines.push('');
  }

  // 抓取失败是"要告诉用户"的，但只在正文里以 callout 出现一次，
  // 不再把 pending 这种中间态撒得到处都是（用户点名的噪音）。
  if (item.fetchStatus === 'failed') {
    lines.push(`> [!warning] 详情页抓取失败`);
    if (item.fetchError) lines.push(`> ${escapeObsidianInline(toSingleLine(item.fetchError))}`);
    lines.push('');
  }

  const mine = [];
  const meta = [];
  OBSIDIAN_FIELD_MAP.forEach((f) => {
    if (!want(f.id) || f.kind === 'section') return;
    if (f.id === 'author' && skipDuplicateMusicAuthor) return;
    const value = item[f.id];
    if (value === undefined || value === null || value === '') return;
    let display = '';
    if (f.kind === 'rating5') {
      const num = toNumberOrNull(value);
      display = num === null ? escapeObsidianInline(toSingleLine(value)) : `${renderStarRating(num)} ${num}/5`;
    } else if (f.kind === 'rating10') {
      const num = toNumberOrNull(value);
      display = num === null ? escapeObsidianInline(toSingleLine(value)) : `${renderStarRating(num, { scale: 10 })} ${num}/10`;
    } else if (f.kind === 'list') {
      const isCreatorField = f.id === 'creators' || f.id === 'author';
      if (linkCreators && isCreatorField) {
        const list = toListOrNull(value, { splitComma: true });
        display = list ? list.map((entry) => `[[${entry}]]`).join('、') : '';
      } else {
        display = escapeObsidianInline(toSingleLine(Array.isArray(value) ? value.join('、') : value));
      }
    } else if (f.kind === 'year' || f.kind === 'dateish') {
      display = escapeObsidianInline(toSingleLine(Array.isArray(value) ? value.join('、') : value));
    } else {
      display = escapeObsidianInline(toSingleLine(value));
    }
    if (!display) return;
    const row = `> - ${f.label}：${display}`;
    if (f.group === 'mine') mine.push(row);
    else if (f.group === 'meta') meta.push(row);
  });

  if (mine.length) {
    lines.push('> [!note] 我的记录');
    mine.forEach((l) => lines.push(l));
    lines.push('');
  }
  if (meta.length) {
    lines.push('## 条目信息');
    lines.push('');
    meta.forEach((l) => lines.push(l.replace(/^> - /, '- ')));
    lines.push('');
  }

  if (want('comment') && toSingleLine(item.comment)) {
    lines.push('## 我的简评');
    lines.push('');
    lines.push(`> ${escapeObsidianInline(item.comment).replace(/\n/g, '\n> ')}`);
    lines.push('');
  }
  if (want('summary') && toSingleLine(item.summary)) {
    lines.push('## 内容简介');
    lines.push('');
    lines.push(escapeObsidianInline(item.summary));
    lines.push('');
  }

  // 来源整份文件只出现一次，并且是"有用的一次"：指向豆瓣原页。
  // 导出工具/导出时间已经在 YAML 里，README.txt 里再统一声明一次。
  lines.push('---');
  lines.push('');
  lines.push(item.link ? `📖 [在豆瓣查看这条记录](${item.link})` : `📖 本文件由「豆瓣书影音导出工具」生成`);
  lines.push('');

  return { fileName, content: lines.join('\n'), mediaType, props: usedProps };
}

// ============================================================
// .base：Bases 表格视图
// ============================================================

// 每种类型的主表列顺序（只放该批数据里真的出现过的属性）
const BASE_COLUMN_ORDER = [
  'file.name',
  'status',
  'my_rating',
  'douban_rating',
  'creators',
  'author',
  'year',
  'country_or_region',
  'publisher_or_studio',
  'genre',
  'marked_at',
  'date_text',
];

/**
 * 生成 .base 文件内容（Obsidian Bases，1.9+ 原生功能，不需要社区插件）。
 * @param {string} mediaType book|movie|music
 * @param {{props?:string[], count?:number}} info
 * @returns {string}
 */
export function buildObsidianBaseFile(mediaType, info = {}) {
  const category = OBSIDIAN_CATEGORY[mediaType];
  if (!category) return '';
  const seen = new Set(info.props || []);
  const columns = BASE_COLUMN_ORDER.filter((c) => c === 'file.name' || seen.has(c));
  const displayNames = {};
  columns.forEach((c) => {
    if (c === 'file.name') {
      displayNames['file.name'] = OBSIDIAN_PROP_LABELS.file_name || '标题';
      return;
    }
    const label = OBSIDIAN_PROP_LABELS[c];
    // Obsidian Bases (1.9–1.15+) 对 frontmatter 属性必须用 note.<prop> 键，否则表头仍显示英文原键名
    if (label) displayNames[`note.${c}`] = label;
  });

  const coverOk = (info.props || []).includes('cover');
  const lines = [];
  lines.push('# 由「豆瓣书影音导出工具」自动生成 —— Obsidian 1.9+ 的 Bases 视图');
  lines.push('# 放在 vault 里任意位置都能用：下面的筛选走 media_type 属性，不依赖目录名。');
  lines.push(`# 双击本文件就是「豆瓣${category.label}」的表格界面。`);
  lines.push('');
  lines.push('filters:');
  lines.push('  and:');
  lines.push(`    - 'media_type == "${mediaType}"'`);
  if (Object.keys(displayNames).length) {
    lines.push('properties:');
    Object.entries(displayNames).forEach(([prop, label]) => {
      lines.push(`  ${prop}:`);
      lines.push(`    displayName: ${yamlSerializeString(label)}`);
    });
  }
  lines.push('views:');
  lines.push('  - type: table');
  lines.push('    name: 全部');
  lines.push('    order:');
  columns.forEach((c) => lines.push(`      - ${c}`));
  if (seen.has('my_rating')) {
    lines.push('    summaries:');
    lines.push('      my_rating: Average');
  }
  if (seen.has('status')) {
    lines.push('  - type: table');
    lines.push('    name: 按状态分组');
    lines.push('    groupBy:');
    lines.push('      property: status');
    lines.push('      direction: ASC');
    lines.push('    order:');
    columns.forEach((c) => lines.push(`      - ${c}`));
  }
  if (seen.has('my_rating')) {
    lines.push('  - type: table');
    lines.push('    name: 按评分分组');
    lines.push('    groupBy:');
    lines.push('      property: my_rating');
    lines.push('      direction: DESC');
    lines.push('    order:');
    columns.forEach((c) => lines.push(`      - ${c}`));
  }
  if (seen.has('year')) {
    lines.push('  - type: table');
    lines.push('    name: 按年份分组');
    lines.push('    groupBy:');
    lines.push('      property: year');
    lines.push('      direction: DESC');
    lines.push('    order:');
    columns.forEach((c) => lines.push(`      - ${c}`));
  }
  if (seen.has('genre')) {
    lines.push('  - type: table');
    lines.push('    name: 按流派分组');
    lines.push('    groupBy:');
    lines.push('      property: genre');
    lines.push('      direction: ASC');
    lines.push('    order:');
    columns.forEach((c) => lines.push(`      - ${c}`));
  }
  // Cards 视图：把封面变成海报墙。Obsidian 1.9+ 内置布局，自动绑定 image: note.cover。
  lines.push('  - type: cards');
  lines.push('    name: 封面墙');
  if (coverOk) lines.push('    image: note.cover');
  lines.push('    order:');
  lines.push('      - file.name');
  if (coverOk) lines.push('      - cover');
  ['my_rating', 'douban_rating', 'status'].forEach((c) => {
    if (columns.includes(c)) lines.push(`      - ${c}`);
  });
  lines.push('');
  return lines.join('\n');
}
