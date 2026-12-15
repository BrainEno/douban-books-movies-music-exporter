// ============================================================
// Word 文档（.docx / OOXML wordprocessingml）构建模块
//
// 为什么要有这个文件：用户问的是"日志能不能导出 md / Word / Notion"。
// 审计结论（见 CODE_REVIEW.md §9）是：Markdown 每篇独立文件 ✓、JSON 全字段 ✓，
// 但 **Word 这个格式根本不存在** —— 而"把一段日子的日记打成一份可以打印、
// 可以发给别人、可以粘进公众号后台的文档"恰恰是日记导出最常见的需求。
//
// 实现约束：
//   1. 零依赖：DOCX 就是"一个 ZIP 里装几个 XML"，ZIP 层复用 src/zip-builder.mjs。
//   2. 返回 **Uint8Array 字节**（与 buildXlsx 同一教训：一旦下游按字符串写 Blob，
//      下载下来的 .docx 就是一段 base64 文本，Word 报"文件已损坏"）。
//   3. 不做"把 Markdown 渲染成花哨排版"，只做**结构**：标题层级、段落、粗斜体、
//      行内代码、列表、引用、链接、图片转链接。列表用悬挂缩进 + 项目符号字符，
//      不引入 numbering.xml（少一个部件就少一种打不开的方式）。
//   4. 外部图片**只留链接不下载**：油猴脚本再发一轮图片请求会显著提高风控概率，
//      而这个需求本来也只是"别把图片信息弄丢"。这一点必须写进 stats 让 UI 如实说明。
//   5. 所有文本都要过 escapeXmlText：豆瓣正文里出现过 U+0000-U+001F 的控制字符
//      与孤立代理项，任何一个漏网都会让整份文档被判损坏（不是"显示不对"）。
// ============================================================

import { createZip, escapeXmlText, escapeXmlUrl, parseZip, utf8Bytes } from './zip-builder.mjs';
import { isNoteItem, resolveItemMediaType } from './export-pure.mjs';
import { buildNoteFileName } from './note-parser.mjs';

export const DOCX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const NS_W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

// Word 对孤立代理项（emoji 被截断的半边）同样是"文档损坏"级别的处理，
// 而 String.prototype.replace 用 /[\uD800-\uDFFF]/ 单独匹配即可识别（合法代理对成对出现）。
function stripLoneSurrogates(text) {
  return String(text).replace(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
    '',
  );
}

/** XML 文本安全输出：先清孤立代理项，再走 zip-builder 的转义（含控制字符清理） */
export function docxEscape(text) {
  return escapeXmlText(stripLoneSurrogates(text == null ? '' : String(text)));
}

// ============================================================
// 2. Markdown 子集 → 块结构
// ============================================================

const BLOCK_TYPES = ['title', 'heading1', 'heading2', 'heading3', 'para', 'meta', 'quote', 'code', 'bullet', 'numbered', 'pageBreak'];
export { BLOCK_TYPES };

function run(text, opts = {}) {
  return {
    text: stripLoneSurrogates(String(text == null ? '' : text)),
    bold: Boolean(opts.bold),
    italic: Boolean(opts.italic),
    strike: Boolean(opts.strike),
    code: Boolean(opts.code),
    link: opts.link ? String(opts.link) : '',
  };
}

/**
 * 行内 Markdown 解析：`**粗体**`、`*斜体*`/`_斜体_`、`` `代码` ``、`[文字](链接)`、`![替代](图片)`。
 * 返回 run 数组。不支持嵌套（豆瓣日记几乎没有嵌套强调，代价/收益比很差），
 * 但**必须**保证：任何输入都不会把 Markdown 标记字符原样漏进文档正文里。
 */
export function parseInlineMarkdown(text) {
  const src = stripLoneSurrogates(String(text == null ? '' : text));
  const runs = [];
  let i = 0;
  let plain = '';

  const flushPlain = () => {
    if (plain) {
      runs.push(run(plain));
      plain = '';
    }
  };

  while (i < src.length) {
    const ch = src[i];

    // 图片：![alt](url) —— Word 里没有本地图片，降级成带链接的说明文字
    if (ch === '!' && src[i + 1] === '[') {
      const closeAlt = src.indexOf(']', i + 2);
      const openParen = closeAlt > -1 ? src.indexOf('(', closeAlt) : -1;
      const closeParen = openParen > -1 ? src.indexOf(')', openParen) : -1;
      if (closeAlt > -1 && openParen === closeAlt + 1 && closeParen > -1) {
        flushPlain();
        const alt = src.slice(i + 2, closeAlt).trim();
        const url = src.slice(openParen + 1, closeParen).trim();
        runs.push(run(`[图片] ${alt || url}`, { link: /^https?:\/\//i.test(url) ? url : '' }));
        i = closeParen + 1;
        continue;
      }
    }

    // 链接：[text](url)
    if (ch === '[') {
      const closeBracket = src.indexOf(']', i + 1);
      const openParen = closeBracket > -1 ? src.indexOf('(', closeBracket) : -1;
      const closeParen = openParen > -1 ? src.indexOf(')', openParen) : -1;
      if (closeBracket > -1 && openParen === closeBracket + 1 && closeParen > -1) {
        const label = src.slice(i + 1, closeBracket);
        const url = src.slice(openParen + 1, closeParen).trim();
        flushPlain();
        if (/^https?:\/\//i.test(url)) {
          runs.push(run(label || url, { link: url }));
        } else {
          // 不是 http(s) 的"链接"（站内锚点、坏数据）就老实当普通文字，
          // 不要生成一个 Word 打不开的 relationship target
          plain += `[${label}](${url})`;
        }
        i = closeParen + 1;
        continue;
      }
    }

    // 行内代码
    if (ch === '`') {
      const close = src.indexOf('`', i + 1);
      if (close > i + 1) {
        flushPlain();
        runs.push(run(src.slice(i + 1, close), { code: true }));
        i = close + 1;
        continue;
      }
    }

    // 粗体 / 斜体 / 删除线
    // 三条硬规则，否则正文里的星号会被误吞（豆瓣日记里"2 * 3 * 4"、"要点*"很常见）：
    //   1. 双字符标记优先，且单字符标记后面不能紧跟同种字符；
    //   2. 开标记后一位不能是空白，闭标记前一位不能是空白；
    //   3. 内部不能含裸换行（Markdown 强调不跨段）。
    // 三星号（***x*** / ___x___）单独一条规则：它成对出现时直接吃掉两端，
    // 否则按"** 吃掉两个星号 + 剩一个裸星号"处理，正文里会留下一个没用的 '*'。
    const threeChar = src.slice(i, i + 3);
    if (threeChar === '***' || threeChar === '___') {
      const close = src.indexOf(threeChar, i + 3);
      const inner = src.slice(i + 3, close);
      if (close > i + 3 && inner.trim() && !/\s/.test(inner[0]) && !/\s/.test(inner[inner.length - 1])) {
        flushPlain();
        for (const r of parseInlineMarkdown(inner)) {
          runs.push(run(r.text, { bold: true, italic: true, strike: r.strike, code: r.code, link: r.link }));
        }
        i = close + 3;
        continue;
      }
    }

    const twoChar = src.slice(i, i + 2);
    let marker = '';
    if (twoChar === '**' || twoChar === '__' || twoChar === '~~') marker = twoChar;
    else if ((ch === '*' || ch === '_') && src[i + 1] !== ch) marker = ch;
    if (marker) {
      const opened = !/\s/.test(src[i + marker.length] || '');
      const close = src.indexOf(marker, i + marker.length);
      if (opened && close > i + marker.length && !/\s/.test(src[close - 1] || '')) {
        const inner = src.slice(i + marker.length, close);
        if (inner.trim()) {
          flushPlain();
          // ***三标记*** 这类写法：外层吃掉 '**' 后，内层只剩 '*xxx' / 'xxx*'，
          // 递归解析会因为不成对而退回原文。这里显式剥掉紧贴的单星号并强制斜体，
          // 而不是留下一个裸 '*' 在正文里（豆瓣日记里 "***重点***" 用得不少）。
          let forceItalic = false;
          let body = inner;
          if (marker === '**' && body.startsWith('*') && body.endsWith('*') && body.length > 2) {
            body = body.slice(1, -1);
            forceItalic = true;
          } else if (marker === '**' && body.startsWith('*') && body.length > 1 && !/^\s/.test(body[1])) {
            body = body.slice(1);
            forceItalic = true;
          }
          const nested = parseInlineMarkdown(body);
          for (const r of nested) {
            runs.push(run(r.text, {
              bold: marker === '**' ? true : r.bold,
              italic: marker === '*' || marker === '_' || forceItalic ? true : r.italic,
              strike: marker === '~~',
              code: r.code,
              link: r.link,
            }));
          }
          i = close + marker.length;
          continue;
        }
      }
    }

    plain += ch;
    i += 1;
  }
  flushPlain();
  return runs;
}

/** 块级 Markdown 解析：返回 [{type, runs}] 与统计信息 */
export function markdownToBlocks(markdown) {
  const lines = stripLoneSurrogates(String(markdown == null ? '' : markdown)).split(/\r?\n/);
  const blocks = [];
  let para = [];
  let inCode = false;
  let codeLines = [];

  const flushPara = () => {
    if (!para.length) return;
    const text = para.join(' ').trim();
    para = [];
    if (!text) return;
    blocks.push({ type: 'para', runs: parseInlineMarkdown(text) });
  };
  const pushCode = (text) => {
    if (!String(text).trim()) return;
    blocks.push({ type: 'code', runs: [run(text, { code: true })] });
  };

  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();

    if (trimmed.startsWith('```')) {
      if (inCode) {
        pushCode(codeLines.join('\n'));
        codeLines = [];
        inCode = false;
      } else {
        flushPara();
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(rawLine);
      continue;
    }
    if (!trimmed) {
      flushPara();
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      flushPara();
      const level = Math.min(heading[1].length, 3);
      blocks.push({ type: `heading${level}`, runs: parseInlineMarkdown(heading[2]) });
      continue;
    }
    if (/^(---+|\*\*\*+|___+)$/.test(trimmed)) {
      flushPara();
      blocks.push({ type: 'para', runs: [run('＊ ＊ ＊')] });
      continue;
    }
    const bullet = /^[-*+•]\s+(.*)$/.exec(trimmed);
    if (bullet) {
      flushPara();
      blocks.push({ type: 'bullet', runs: parseInlineMarkdown(bullet[1]) });
      continue;
    }
    const numbered = /^\d{1,3}[.)、]\s*(.*)$/.exec(trimmed);
    if (numbered) {
      flushPara();
      // marker 只要序号本身（"1." / "2)" / "3、"）。
      // 早前写成 numbered[0]（整行），渲染时会输出 "1. 第一 第一" 这种重复文字。
      blocks.push({
        type: 'numbered',
        runs: parseInlineMarkdown(numbered[1]),
        marker: /^\d{1,3}[.)、]?/.exec(trimmed)[0],
      });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(trimmed);
    if (quote) {
      flushPara();
      blocks.push({ type: 'quote', runs: parseInlineMarkdown(quote[1]) });
      continue;
    }
    para.push(trimmed);
  }
  if (inCode && codeLines.length) pushCode(codeLines.join('\n'));
  flushPara();
  return blocks;
}

// ============================================================
// 3. 块结构 → WordprocessingML
// ============================================================

function runXml(r) {
  const props = [];
  if (r.bold) props.push('<w:b/><w:bCs/>');
  if (r.italic) props.push('<w:i/><w:iCs/>');
  if (r.strike) props.push('<w:strike/>');
  if (r.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/><w:sz w:val="20"/>');
  const styleForRun = [];
  if (r.link) styleForRun.push('<w:rStyle w:val="Hyperlink"/>');
  const rPr = styleForRun.length || props.length ? `<w:rPr>${styleForRun.join('')}${props.join('')}</w:rPr>` : '';
  const text = `<w:t xml:space="preserve">${docxEscape(r.text)}</w:t>`;
  return { runXml: `<w:r>${rPr}${text}</w:r>` };
}

/**
 * 生成 document.xml 与文档级 rels（超链接必须是 rels，且 rId 不能冲突）。
 * @param {Array} blocks
 * @param {object} opts { styles: {heading1:{styleId:'Heading1', size, bold}, ...} }
 */
export function renderBody(blocks, opts = {}) {
  const rels = [];
  let nextRid = 100; // 从 100 起，避开 styles/numbering 等固定 rId
  const ridForUrl = new Map();
  const mapping = opts.styleMap || {
    title: 'Title',
    heading1: 'Heading1',
    heading2: 'Heading2',
    heading3: 'Heading3',
    para: 'BodyText',
    meta: 'Meta',
    quote: 'Quote',
    code: 'Code',
    bullet: 'ListBullet',
    numbered: 'ListNumber',
  };

  const paragraphs = [];
  let counters = { items: 0, paragraphs: 0, characters: 0, links: 0 };

  for (const block of blocks) {
    if (block.type === 'pageBreak') {
      paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      continue;
    }
    const styleId = mapping[block.type] || 'BodyText';
    const runsXml = [];
    for (const r of block.runs || []) {
      if (!r.text) continue;
      counters.characters += r.text.length;
      if (!r.link) {
        runsXml.push(runXml(r).runXml);
        continue;
      }
      let rid = ridForUrl.get(r.link);
      if (!rid) {
        rid = `rId${nextRid++}`;
        ridForUrl.set(r.link, rid);
        rels.push({ id: rid, url: r.link });
        counters.links += 1;
      }
      const base = runXml(r).runXml;
      // 把 <w:r>…</w:r> 包进 <w:hyperlink r:id="…">
      runsXml.push(`<w:hyperlink r:id="${rid}">${base}</w:hyperlink>`);
    }
    if (!runsXml.length && block.type !== 'para') continue;
    counters.paragraphs += 1;
    let ind = '';
    if (block.type === 'bullet') ind = '<w:ind w:left="420" w:hanging="220"/>';
    if (block.type === 'numbered') ind = '<w:ind w:left="420" w:hanging="340"/>';
    if (block.type === 'quote') ind = '<w:ind w:left="420"/>';
    // 项目符号用"悬挂缩进 + 字符"而不是 numbering.xml：少一个部件就少一种打不开的方式，
    // 而且在 Word 里复制出去仍然是一个正常的项目符号视觉效果。
    const prefix = block.type === 'bullet' ? '<w:r><w:t xml:space="preserve">• </w:t></w:r>'
      : block.type === 'numbered' ? `<w:r><w:t xml:space="preserve">${docxEscape(block.marker || '')} </w:t></w:r>`
      : '';
    paragraphs.push(
      `<w:p><w:pPr><w:pStyle w:val="${styleId}"/>${ind}</w:pPr>${prefix}${runsXml.join('')}</w:p>`,
    );
  }

  const body =
    '<w:body>' +
    paragraphs.join('') +
    // A4 + 中文文档常见页边距（上下 2.54cm，左右 3.17cm，单位 twip）
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>' +
    '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>' +
    '</w:sectPr></w:body>';

  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}">` + body + '</w:document>';

  return { documentXml, rels, counters };
}

// ============================================================
// 4. 部件（styles / content types / rels / docProps）
// ============================================================

const STYLES_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  `<w:styles xmlns:w="${NS_W}">` +
  '<w:docDefaults><w:rPrDefault><w:rPr>' +
  '<w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="SimSun" w:cs="Times New Roman"/>' +
  '<w:sz w:val="22"/><w:szCs w:val="22"/>' +
  '<w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/>' +
  '</w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
  '</w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:after="160"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:before="240" w:after="120"/><w:jc w:val="center"/></w:pPr>' +
  '<w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>' +
  '<w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>' +
  '<w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr>' +
  '<w:rPr><w:b/><w:i/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:after="120"/></w:pPr>' +
  '<w:rPr><w:color w:val="808080"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:after="160"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr></w:pPr>' +
  '<w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/>' +
  '<w:pPr><w:spacing w:after="160"/><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/></w:pPr>' +
  '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/><w:sz w:val="20"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="BodyText"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="BodyText"/></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/>' +
  '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style>' +
  '</w:styles>';

function contentTypesXml() {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="' + DOCX_MIME_TYPE + '"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    '</Types>'
  );
}

const ROOT_RELS_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
  '<Relationship Id="rId2" Target="docProps/core.xml" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"/>' +
  '<Relationship Id="rId3" Target="docProps/app.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties"/>' +
  '</Relationships>';

function documentRelsXml(rels) {
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    rels.map((r) =>
      `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXmlUrl(r.url)}" TargetMode="External"/>`,
    ).join('') +
    '</Relationships>'
  );
}

function coreXml({ title, createdAt, author }) {
  const created = (createdAt || new Date().toISOString()).slice(0, 19) + 'Z';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
    `<dc:title>${docxEscape(title)}</dc:title>` +
    `<dc:creator>${docxEscape(author)}</dc:creator>` +
    `<cp:lastModifiedBy>${docxEscape(author)}</cp:lastModifiedBy>` +
    `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>` +
    `<dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified>` +
    '</cp:coreProperties>'
  );
}

const APP_XML =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
  'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
  '<Application>douban-books-movies-music-exporter</Application>' +
  '<AppVersion>2.1.0</AppVersion>' +
  '</Properties>';

/**
 * 块结构 → .docx 字节。
 * @param {Array} blocks renderBody 能吃的块列表
 * @param {object} meta { title, author, createdAt }
 */
export function buildDocxBytes(blocks, meta = {}) {
  if (!Array.isArray(blocks)) throw new TypeError('buildDocxBytes 需要块数组');
  const { documentXml, rels, counters } = renderBody(blocks, meta);
  const title = meta.title || '豆瓣导出';
  const files = [
    { name: '[Content_Types].xml', data: utf8Bytes(contentTypesXml()) },
    { name: '_rels/.rels', data: utf8Bytes(ROOT_RELS_XML) },
    { name: 'docProps/core.xml', data: utf8Bytes(coreXml({ title, createdAt: meta.createdAt, author: meta.author || 'douban-exporter' })) },
    { name: 'docProps/app.xml', data: utf8Bytes(APP_XML) },
    { name: 'word/document.xml', data: utf8Bytes(documentXml) },
    { name: 'word/_rels/document.xml.rels', data: utf8Bytes(documentRelsXml(rels)) },
    { name: 'word/styles.xml', data: utf8Bytes(STYLES_XML) },
  ];
  return { bytes: createZip(files), rels, counters };
}

// ============================================================
// 5. 条目 → 块（日记 / 书影音两种版式）
// ============================================================

function metaLine(pairs) {
  const text = pairs.filter((p) => p && p[1]).map((p) => `${p[0]}：${p[1]}`).join('　|　');
  return text ? [{ type: 'meta', runs: parseInlineMarkdown(text) }] : [];
}

export function noteItemToBlocks(item, index) {
  const blocks = [];
  const title = item.title || `未命名日记 ${index + 1}`;
  blocks.push({ type: 'heading1', runs: item.link ? [run(title, { link: item.link })] : [run(title)] });
  blocks.push(...metaLine([
    ['发布时间', item.publishedAt],
    ['作者', item.author],
    ['标签', (item.tags || []).join(' / ')],
    ['豆瓣地址', item.link],
  ]));

  const body = item.bodyMarkdown || item.bodyText || item.summary || '';
  if (body) {
    blocks.push(...markdownToBlocks(body));
  } else {
    blocks.push({ type: 'para', runs: [run('（正文为空：可能是抓取失败或该日记本身无正文）')] });
  }

  const media = [];
  for (const img of item.images || []) {
    media.push(run(`[图片] ${img.alt || ''}`.trim(), { link: img.url }));
  }
  for (const v of item.videos || []) {
    media.push(run('[视频]', { link: v.url }));
  }
  if (media.length) {
    blocks.push({ type: 'heading3', runs: [run('图片 / 视频')] });
    for (const m of media) blocks.push({ type: 'bullet', runs: [m] });
  }
  if ((item.embeddedLinks || []).length) {
    blocks.push({ type: 'heading3', runs: [run('关联条目')] });
    for (const l of item.embeddedLinks) blocks.push({ type: 'bullet', runs: [run(l.text || l.url, { link: l.url })] });
  }
  if (item.fetchStatus && item.fetchStatus !== 'completed') {
    blocks.push(...metaLine([['抓取状态', item.fetchStatus], ['抓取错误', item.fetchError]]));
  }
  return blocks;
}

export function subjectItemToBlocks(item, index) {
  const title = item.title || `未命名条目 ${index + 1}`;
  const blocks = [];
  blocks.push({ type: 'heading2', runs: item.link ? [run(title, { link: item.link })] : [run(title)] });
  blocks.push(...metaLine([
    ['类型', resolveItemMediaType(item)],
    ['标记状态', item.status],
    ['创作者', item.creators || item.author],
    ['我的评分', item.myRating],
    ['豆瓣评分', item.doubanRating],
    ['标记日期', item.markedAt],
    ['出版/发行', item.dateText || item.year],
    ['条目 ID', item.subjectId],
  ]));
  if (item.comment) blocks.push({ type: 'para', runs: parseInlineMarkdown(item.comment) });
  if (item.summary) blocks.push({ type: 'quote', runs: parseInlineMarkdown(item.summary) });
  if (item.link) blocks.push(...metaLine([['豆瓣链接', item.link]]));
  return blocks;
}

/**
 * 一次导出的完整 Word 文档。
 * @param {Array} items 已合并/排序好的条目
 * @param {object} options { sourceLabel, mediaLabel, modeLabel, createdAt, pageBreakBetweenItems }
 * @returns {{fileName:string, content:Uint8Array, stats:object}}
 */
/**
 * 一条广播 → Word 块。
 *
 * 时间线布局的取舍：广播本质是"按时间流水"，不像日记那样每篇值得起一页。
 * 所以这里是 **heading2 = 日期 + 活动类型**，同月的条目连排，跨月才插入月份分隔；
 * 每条内部用一段正文 + 少量元信息行，避免 1000 条广播生成 1000 页的文档
 * （旧实现给每条日记都插分页符，日记几十篇没问题，广播上千条就变成一本"每条一页"的空书）。
 *
 * @param {object} item parseBroadcastItem 产物
 * @param {{index:number, monthLabel?:string}} ctx
 * @returns {Array<object>} 块数组
 */
export function broadcastItemToBlocks(item, ctx = {}) {
  const index = Number.isFinite(ctx.index) ? ctx.index : 0;
  const blocks = [];
  const day = String(item.publishedAt || '').slice(0, 10) || '时间未知';
  const label = item.activityLabel || item.activity || '广播';
  blocks.push({
    type: 'heading2',
    runs: item.link ? [run(`${day} · ${label}`, { link: item.link })] : [run(`${day} · ${label}`)],
  });
  blocks.push(...metaLine([
    ['广播 ID', item.broadcastId],
    ['发布人', item.author],
    ['原始时间文本', item.publishedAtRaw],
    ['链接', item.link],
  ]));

  const body = item.bodyMarkdown || item.bodyText || '';
  if (body) {
    blocks.push(...markdownToBlocks(body));
  } else if (item.fetchStatus === 'failed' || item.visibility) {
    blocks.push({
      type: 'para',
      runs: [run(item.fetchError || `该条广播内容不可用（${item.visibility || '未知原因'}）`, { italic: true })],
    });
  } else {
    blocks.push({ type: 'para', runs: [run('（该条广播没有文字内容，可能只有图片或卡片）')] });
  }

  if (item.subjectRef && (item.subjectRef.title || item.subjectRef.url)) {
    const sr = item.subjectRef;
    blocks.push({
      type: 'bullet',
      runs: [
        run('关联条目：'),
        sr.url ? run(sr.title || sr.url, { link: sr.url }) : run(sr.title || ''),
        ...(sr.rating ? [run(` · 我的评分 ${sr.rating} 星`)] : []),
      ],
    });
    if (sr.summary) blocks.push({ type: 'bullet', runs: [run(`摘要：${sr.summary}`)] });
  }

  if (item.repost) {
    const r = item.repost;
    blocks.push({
      type: 'quote',
      runs: [
        run(`转播自 ${r.author || '未知用户'}${r.id ? `（广播 ${r.id}）` : ''}：`),
        run(r.text || '（原文无文字内容）'),
        ...(r.link ? [run(' 原文地址', { link: r.link })] : []),
      ],
    });
    for (const img of r.images || []) blocks.push({ type: 'bullet', runs: [run(`[原文图片] ${img.alt || ''}`.trim(), { link: img.url })] });
  }

  const media = [];
  for (const img of item.images || []) media.push(run(`[图片] ${img.alt || ''}`.trim(), { link: img.url }));
  for (const v of item.videos || []) media.push(run('[视频]', { link: v.url }));
  for (const l of item.embeddedLinks || []) media.push(run(l.text || l.url, { link: l.url }));
  if (media.length) {
    blocks.push({ type: 'heading3', runs: [run('图片 / 链接')] });
    for (const m of media) blocks.push({ type: 'bullet', runs: [m] });
  }
  if (index === 0 && !blocks.length) blocks.push({ type: 'para', runs: [run('（空）')] });
  return blocks;
}

/** 按"北京时间日历月"分组（与 time-filter 同一时区口径，避免 1 号凌晨的广播被归到上个月） */
export function groupBroadcastsByMonth(items) {
  const groups = [];
  const index = new Map();
  for (const item of items || []) {
    const raw = String(item.publishedAt || '');
    let month = '时间未知';
    if (raw) {
      const d = new Date(new Date(raw).getTime() + 8 * 3600 * 1000);
      if (!Number.isNaN(d.getTime())) month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
    if (!index.has(month)) {
      const g = { month, items: [] };
      index.set(month, g);
      groups.push(g);
    }
    index.get(month).items.push(item);
  }
  return groups;
}

export function buildNotesDocx(items, options = {}) {
  const list = Array.isArray(items) ? items.filter((x) => x && typeof x === 'object') : [];
  const noteItems = list.filter(isNoteItem);
  // 广播是第三种形态：既不是日记也不是书影音。漏掉这一步的话
  // 广播会被 subjectItemToBlocks 当成"书影音条目"渲染，正文与转发关系全丢。
  const broadcastItems = list.filter((item) => resolveItemMediaType(item) === 'broadcast');
  const subjectItems = list.filter((item) => !isNoteItem(item) && resolveItemMediaType(item) !== 'broadcast');
  const createdAt = options.createdAt || new Date().toISOString();

  const blocks = [];
  blocks.push({ type: 'title', runs: [run(options.title || '豆瓣导出')] });
  blocks.push(...metaLine([
    ['导出时间', createdAt.replace('T', ' ').slice(0, 19)],
    ['范围', options.sourceLabel || ''],
    ['条目总数', String(list.length)],
    ['其中日记', String(noteItems.length)],
    ['其中广播', String(broadcastItems.length)],
    ['其中书影音', String(subjectItems.length)],
  ]));
  blocks.push({ type: 'para', runs: [run('本文档由 douban-books-movies-music-exporter 生成；图片与外部链接以可点击链接形式保留，不内嵌图片文件。')] });

  noteItems.forEach((item, i) => {
    blocks.push({ type: 'pageBreak' });
    blocks.push(...noteItemToBlocks(item, i));
  });
  // 广播分节：按月份分组的时间线，条内不分页（见 broadcastItemToBlocks 的说明）
  if (broadcastItems.length) {
    blocks.push({ type: 'pageBreak' });
    blocks.push({ type: 'heading1', runs: [run(`广播时间线（${broadcastItems.length} 条）`)] });
    let seq = 0;
    let firstMonth = true;
    for (const group of groupBroadcastsByMonth(broadcastItems)) {
      blocks.push(firstMonth ? { type: 'heading2', runs: [run(group.month)] } : { type: 'heading1', runs: [run(group.month)] });
      firstMonth = false;
      for (const item of group.items) {
        blocks.push(...broadcastItemToBlocks(item, { index: seq }));
        seq += 1;
      }
    }
  }
  if (subjectItems.length) {
    blocks.push({ type: 'pageBreak' });
    blocks.push({ type: 'heading1', runs: [run('书影音条目')] });
    subjectItems.forEach((item, i) => {
      blocks.push(...subjectItemToBlocks(item, i));
    });
  }

  const baseName = `douban-${options.mediaLabel || 'export'}-${options.modeLabel || 'all'}-${createdAt.slice(0, 10).replaceAll('-', '')}`;
  const built = buildDocxBytes(blocks, {
    title: options.title || '豆瓣导出',
    createdAt,
    author: 'douban-books-movies-music-exporter',
  });

  return {
    fileName: `${baseName}.docx`,
    content: built.bytes,
    stats: Object.assign({}, built.counters, {
      items: list.length,
      noteItems: noteItems.length,
      subjectItems: subjectItems.length,
      broadcastItems: broadcastItems.length,
      bytes: built.bytes.length,
      // 图片是链接而非内嵌 —— UI 要能如实说明这一点
      imageLinks: noteItems.reduce((n, it) => n + (it.images || []).length, 0),
      sizeWarn: built.bytes.length > 8 * 1024 * 1024,
    }),
  };
}

/**
 * 供测试与"导出后自检"使用：把 .docx 拆成包内部件（含 document.xml 文本）。
 * errors 非空即代表这份包结构有问题（CRC/大小/签名不一致），UI 可以据此提示而不是骗用户成功。
 */
export function inspectDocx(bytes) {
  const parsed = parseZip(bytes);
  const doc = parsed.entries.find((e) => e.name === 'word/document.xml');
  const styles = parsed.entries.find((e) => e.name === 'word/styles.xml');
  const relsPart = parsed.entries.find((e) => e.name === 'word/_rels/document.xml.rels');
  return {
    errors: parsed.errors,
    names: parsed.entries.map((e) => e.name),
    documentXml: doc ? Buffer.from(doc.data).toString('utf-8') : null,
    stylesXml: styles ? Buffer.from(styles.data).toString('utf-8') : null,
    relsXml: relsPart ? Buffer.from(relsPart.data).toString('utf-8') : null,
    entryCount: parsed.entries.length,
  };
}
