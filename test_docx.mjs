// ============================================================
// src/docx-builder.mjs 测试（Word 导出）
//
// 两层验证，缺一不可：
//   1. 结构层：ZIP/OPC 包（部件齐全、CRC 一致、document.xml 是 well-formed XML）；
//   2. 读取层：用 **mammoth**（一个真实的 docx 解析库，与 SheetJS 之于 xlsx 同理）
//      把字节读回来，断言标题层级/粗斜体/超链接/列表/段落确实还原了。
// 只看第 1 层是不够的：上一轮的 .xlsx 就是"包结构自洽但 Excel 打不开"。
//
// 依赖说明：mammoth 只出现在 devDependencies（测试用），不进入打包产物。
// 它有公开公告（GHSA-rmjr-87wv-gf87，目录穿越）：本仓库只解析**自己生成**的 docx，
// 且不使用 convertImage / 不落盘解压，因此该公告对本用法无影响；详见 PR 说明。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import mammoth from 'mammoth';
import {
  buildNotesDocx,
  buildDocxBytes,
  inspectDocx,
  markdownToBlocks,
  parseInlineMarkdown,
  noteItemToBlocks,
  subjectItemToBlocks,
  docxEscape,
  DOCX_MIME_TYPE,
} from './src/docx-builder.mjs';
import { parseZip, zipEntryText, crc32 } from './src/zip-builder.mjs';
import { JSDOM } from 'jsdom';

/**
 * 用独立的 XML 解析器判"良构"，而不是拿本模块自己的字符串逻辑自证。
 *
 * 为什么必须有这一步：docx 的每个部件都是 XML，`&` 忘记转义在字符串断言里看起来
 * 人畜无害（`?a=1&b=2`），按 XML 规范却是非法实体引用 —— Word 会直接报"文档已损坏"。
 * jsdom 的 DOMParser 是浏览器同款实现，解析失败时给出 <parsererror>。
 */
const XML_DOM = new JSDOM('');

function xmlParseError(xml) {
  try {
    const DOMParser = XML_DOM.window.DOMParser;
    const parsed = new DOMParser().parseFromString(xml, 'application/xml');
    const err = parsed.getElementsByTagName('parsererror');
    return err.length ? err[0].textContent.slice(0, 140) : null;
  } catch (e) {
    return String((e && e.message) || e);
  }
}

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

const NOTE = {
  media: 'note',
  mediaType: 'note',
  subjectId: '2001',
  title: '春天的第一次搬家',
  link: 'https://www.douban.com/note/2001/',
  publishedAt: '2023-01-05 12:30',
  author: '我',
  tags: ['搬家', '阅读'],
  images: [{ url: 'https://img3.doubanio.com/pic1.jpg', alt: '纸箱' }],
  videos: [{ url: 'https://video.douban.com/v1' }],
  embeddedLinks: [{ text: '《三体》', url: 'https://book.douban.com/subject/100001/' }],
  bodyMarkdown:
    '今天把**箱子**全拆了。\n\n- 第一件：笔记本\n- 第二件：便签\n\n1. 计划一\n2. 计划二\n\n> 要读 100 本书\n\n```js\nconst a = 1;\n```\n\n看图 ![纸箱](https://img3.doubanio.com/pic1.jpg) 与 [参数链接](https://example.com/a?x=1&y=2)。',
  fetchStatus: 'completed',
};

const BOOK = {
  media: 'book',
  subjectId: '100001',
  title: '三体',
  status: '读过',
  creators: '刘慈欣',
  myRating: '5',
  doubanRating: '8.8',
  markedAt: '2020/01/01',
  dateText: '2008-1',
  comment: '史诗级的硬科幻',
  summary: '地球往事三部曲之一。',
  link: 'https://book.douban.com/subject/100001/',
  cover: 'https://img3.doubanio.com/l/100001.jpg',
  fetchStatus: 'completed',
};

const docxOf = (items, options) => buildNotesDocx(items, options || { title: '测试文档' });

// ============================================================
// A. Markdown → 块结构
// ============================================================

console.log('\n--- A. Markdown 解析 ---');

await test('A.1 标题层级 #/##/### 映射为 heading1/2/3', () => {
  const blocks = markdownToBlocks('# 一\n## 二\n### 三');
  assert.deepEqual(blocks.map((b) => b.type), ['heading1', 'heading2', 'heading3']);
});

await test('A.2 空行分段：两段不会粘成一段', () => {
  const blocks = markdownToBlocks('第一段。\n还是第一段。\n\n第二段。');
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].runs.map((r) => r.text).join(''), '第一段。 还是第一段。');
});

await test('A.3 粗体/斜体/删除线/行内代码解析正确', () => {
  const runs = parseInlineMarkdown('**粗** *斜* ~~删~~ `码`');
  assert.deepEqual(runs.map((r) => [r.text, r.bold, r.italic, r.strike, r.code]), [
    ['粗', true, false, false, false],
    [' ', false, false, false, false],
    ['斜', false, true, false, false],
    [' ', false, false, false, false],
    ['删', false, false, true, false],
    [' ', false, false, false, false],
    ['码', false, false, false, true],
  ]);
});

await test('A.4 正文里的裸星号不得被误当成强调（"2 * 3 * 4"）', () => {
  const runs = parseInlineMarkdown('系数 2 * 3 * 4 相乘');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].text, '系数 2 * 3 * 4 相乘');
  assert.equal(runs[0].italic, false);
});

await test('A.5 未闭合的强调标记保留原文，不吃掉后面的文字', () => {
  const runs = parseInlineMarkdown('这里 **没闭合 后面还有字');
  assert.equal(runs.map((r) => r.text).join(''), '这里 **没闭合 后面还有字');
});

await test('A.6 ***三标记*** 既粗又斜且不残留裸星号', () => {
  const runs = parseInlineMarkdown('前言 ***重点*** 结尾');
  assert.deepEqual(runs.map((r) => [r.text, r.bold, r.italic]), [
    ['前言 ', false, false],
    ['重点', true, true],
    [' 结尾', false, false],
  ]);
});

await test('A.7 无序列表与有序列表分别成块（不引入 numbering.xml 也能读出条目）', () => {
  const blocks = markdownToBlocks('- 甲\n- 乙\n\n1. 第一\n2. 第二');
  const bullets = blocks.filter((b) => b.type === 'bullet');
  const numbered = blocks.filter((b) => b.type === 'numbered');
  assert.equal(bullets.length, 2);
  assert.equal(numbered.length, 2);
  assert.equal(numbered[0].marker, '1.', '序号前缀只能包含序号，否则正文会被重复一次');
  assert.equal(numbered[0].runs.map((r) => r.text).join(''), '第一');
});

await test('A.8 引用块与代码围栏：代码内容原样保留（含缩进）', () => {
  const blocks = markdownToBlocks('> 引用一句\n\n```\n  缩进保留\n第二行\n```');
  const quote = blocks.find((b) => b.type === 'quote');
  const code = blocks.find((b) => b.type === 'code');
  assert.ok(quote && code, `应有引用与代码块，实际：${blocks.map((b) => b.type)}`);
  assert.equal(code.runs[0].text, '  缩进保留\n第二行');
});

await test('A.9 图片语法降级为可点击的"[图片] 说明"，而不是丢掉', () => {
  const runs = parseInlineMarkdown('![纸箱](https://img3.doubanio.com/pic1.jpg)');
  assert.equal(runs.length, 1);
  assert.equal(runs[0].link, 'https://img3.doubanio.com/pic1.jpg');
  assert.match(runs[0].text, /\[图片\]/);
});

await test('A.10 非 http(s) 的"链接"不生成超链接（避免坏 relationship target）', () => {
  const runs = parseInlineMarkdown('[锚点](#sec-1) [协议相对](//cdn/x.png)');
  assert.ok(runs.every((r) => !r.link), JSON.stringify(runs.map((r) => r.link)));
});

await test('A.11 分隔线不产生空的 heading，正文里给出可见替代', () => {
  const blocks = markdownToBlocks('上\n\n---\n\n下');
  assert.ok(!blocks.some((b) => String(b.type).startsWith('heading')));
  assert.ok(blocks.some((b) => (b.runs || []).some((r) => r.text.includes('＊'))));
});

// ============================================================
// B. OPC 包结构
// ============================================================

console.log('\n--- B. DOCX 包结构 ---');

await test('B.1 七个必需部件齐全（含 docProps，Word 的属性面板靠它）', () => {
  const out = docxOf([NOTE]);
  const insp = inspectDocx(out.content);
  assert.deepEqual(insp.errors, [], `包结构错误：${JSON.stringify(insp.errors)}`);
  for (const name of [
    '[Content_Types].xml',
    '_rels/.rels',
    'word/document.xml',
    'word/_rels/document.xml.rels',
    'word/styles.xml',
    'docProps/core.xml',
    'docProps/app.xml',
  ]) {
    assert.ok(insp.names.includes(name), `缺部件 ${name}`);
  }
});

await test('B.2 Content Types 为 document.xml/styles.xml 声明了正确 ContentType', () => {
  const raw = Buffer.from(parseZip(docxOf([NOTE]).content).entries.find((e) => e.name === '[Content_Types].xml').data).toString();
  assert.ok(raw.includes(DOCX_MIME_TYPE), 'document 主部件 MIME 未声明');
  assert.ok(raw.includes('wordprocessingml.styles+xml'), 'styles 部件 MIME 未声明');
  assert.ok(raw.includes('core-properties+xml'), 'docProps/core.xml 未声明');
});

await test('B.3 每个 r:id 引用的 relationship 都真实存在（缺一 Word 就报损坏）', () => {
  const out = docxOf([NOTE, BOOK]);
  const parsed = parseZip(out.content);
  const doc = Buffer.from(parsed.entries.find((e) => e.name === 'word/document.xml').data).toString();
  const rels = Buffer.from(parsed.entries.find((e) => e.name === 'word/_rels/document.xml.rels').data).toString();
  const used = [...doc.matchAll(/r:id="(rId\d+)"/g)].map((m) => m[1]);
  const defined = [...rels.matchAll(/Id="(rId\d+)"/g)].map((m) => m[1]);
  assert.ok(used.length >= 4, `文档里应有多个超链接引用，实际 ${used.length}`);
  for (const id of used) assert.ok(defined.includes(id), `r:id=${id} 在 rels 里没有定义`);
  assert.equal(new Set(defined).size, defined.length, `rels 里有重复 Id：${defined.join(',')}`);
});

await test('B.4 同一个 URL 复用同一个 rId（一百篇日记引用同一个站点不会膨胀 rels）', () => {
  const dup = [NOTE, Object.assign({}, NOTE, { subjectId: '2002', title: '第二篇' })];
  const out = docxOf(dup);
  const rels = Buffer.from(parseZip(out.content).entries.find((e) => e.name === 'word/_rels/document.xml.rels').data).toString();
  const hits = (rels.match(/https:\/\/www\.douban\.com\/note\/2001\//g) || []).length;
  assert.equal(hits, 1, `同一 URL 应只出现一次 relationship，实际 ${hits} 次`);
});

await test('B.5 外部链接一律 TargetMode="External"（少了它 Word 会把 URL 当包内路径）', () => {
  const rels = Buffer.from(parseZip(docxOf([NOTE]).content).entries.find((e) => e.name === 'word/_rels/document.xml.rels').data).toString();
  const links = rels.match(/<Relationship [^>]*hyperlink[^>]*>/g) || [];
  assert.ok(links.length >= 3, `应有至少 3 个 hyperlink 关系，实际 ${links.length}`);
  assert.ok(links.every((l) => l.includes('TargetMode="External"')), JSON.stringify(links[0]));
});

await test('B.6 URL 里的 & 与引号必须转义（豆瓣链接常见 ?a=1&b=2）', () => {
  const item = Object.assign({}, NOTE, {
    link: 'https://www.douban.com/note/2001/?type=1&count=25#x',
    bodyMarkdown: '[带 & 的链接](https://example.com/?a=1&b=2&c="3")',
  });
  const rels = Buffer.from(parseZip(docxOf([item]).content).entries.find((e) => e.name === 'word/_rels/document.xml.rels').data).toString();
  assert.ok(rels.includes('&amp;'), 'URL 中的 & 未转义 → 整个 rels 会解析失败');
  assert.ok(!/&a=1&b/.test(rels), '仍有裸 & 未转义');
  assert.ok(rels.includes('%22') || rels.includes('&quot;'), '引号未处理');
});

await test('B.7 ZIP 字节自洽：CRC32 与大小逐项复核（复用 zip-builder 解析器）', () => {
  const bytes = docxOf([NOTE, BOOK]).content;
  const parsed = parseZip(bytes);
  assert.deepEqual(parsed.errors, []);
  assert.equal(parsed.entries.length, 7);
  for (const e of parsed.entries) {
    assert.equal(e.method, 0, `${e.name} 不是 STORED`);
    assert.equal(crc32(e.data), e.crc32);
    assert.equal(e.compressedSize, e.uncompressedSize);
  }
});

await test('B.8 返回的是 Uint8Array 字节，不是 data URL / 字符串（P0 教训）', () => {
  const out = docxOf([NOTE]);
  assert.ok(out.content instanceof Uint8Array, `类型是 ${typeof out.content}`);
  assert.equal(out.content[0], 0x50, '不是 ZIP（应以 PK 开头）');
  assert.equal(out.content[1], 0x4b);
});

// ============================================================
// C. XML 安全
// ============================================================

console.log('\n--- C. XML 安全 ---');

await test('C.1 正文里的尖括号/与号被转义，不会注入标签', () => {
  const evil = Object.assign({}, NOTE, {
    title: 'a<b>&c"d',
    bodyMarkdown: '<script>alert(1)</script> & <w:bookmarkStart w:id="9"/>',
  });
  const doc = inspectDocx(docxOf([evil]).content).documentXml;
  assert.ok(!/<script>/i.test(doc), '原始 <script> 泄漏进 XML');
  assert.ok(doc.includes('&lt;script&gt;'));
  // 伪造 OOXML 标签：注入的 <w:bookmarkStart .../> 必须以 &lt; 形式出现，
  // 否则等于让豆瓣正文往文档结构里塞标签（Word 会当成真书签）
  assert.ok(!/<w:bookmarkStart/.test(doc), '伪造的 w:bookmarkStart 标签泄漏进文档结构');
  assert.ok(doc.includes('&lt;w:bookmarkStart'));
});

await test('C.2 XML 非法控制字符被清掉（这类字符会让 Word 判"文件已损坏"）', () => {
  const dirty = Object.assign({}, NOTE, { bodyMarkdown: '好字\x00\x08\x0B\x0C\x1F坏字\x07', title: '标题\x01' });
  const doc = inspectDocx(docxOf([dirty]).content).documentXml;
  // 注意消息要惰性构造：assert.ok 的第二个参数是**先求值再调用**的，
  // 直接写 doc.match(...).slice() 会在断言本该通过时先抛 TypeError。
  const leftover = doc.match(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g);
  assert.equal(leftover, null, `残留控制字符：${JSON.stringify(leftover)}`);
  assert.ok(doc.includes('好字') && doc.includes('坏字'), '清理时不能把合法文字一起删掉');
});

await test('C.3 制表符与代码块内的换行是合法 XML 字符，必须原样保留', () => {
  const doc = inspectDocx(docxOf([Object.assign({}, NOTE, { bodyMarkdown: 'a\tb\n\n```\n行1\n行2\n```' })]).content).documentXml;
  assert.ok(doc.includes('a\tb'), '制表符被误删');
  assert.ok(doc.includes('行1\n行2'), '代码块换行被误删（会破坏代码可读性）');
});

await test('C.4 孤立代理项（emoji 被截断的半边）必须剔除', () => {
  const broken = Object.assign({}, NOTE, { title: '标题\uD83D', bodyMarkdown: '正文\uD83D尾\uDE00' });
  const doc = inspectDocx(docxOf([broken]).content).documentXml;
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(doc), '残留高位孤立代理项');
  assert.ok(!/(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(doc), '残留低位孤立代理项');
  assert.ok(doc.includes('标题') && doc.includes('正文'));
});

await test('C.5 docxEscape 处理 null/undefined/数字而不抛异常', () => {
  assert.equal(docxEscape(null), '');
  assert.equal(docxEscape(undefined), '');
  assert.equal(docxEscape(0), '0');
  assert.equal(docxEscape('a&b'), 'a&amp;b');
});

await test('C.6 document.xml 与 styles.xml 都能被真正的 XML 解析器接受', async () => {
  const { JSDOM } = await import('jsdom');
  const insp = inspectDocx(docxOf([NOTE, BOOK]).content);
  const dom = new JSDOM('<!doctype html><html></html>');
  for (const [label, xml] of [['document', insp.documentXml], ['styles', insp.stylesXml], ['rels', insp.relsXml]]) {
    const parsed = new dom.window.DOMParser().parseFromString(xml, 'application/xml');
    const err = parsed.querySelector('parsererror');
    assert.ok(!err, `${label}.xml XML 解析失败：${err ? err.textContent.slice(0, 120) : ''}`);
  }
});

await test('C.7 buildDocxBytes 传非数组直接 TypeError（编程错误不静默）', () => {
  assert.throws(() => buildDocxBytes(null), TypeError);
  assert.throws(() => buildDocxBytes('x'), TypeError);
});

// ============================================================
// D. 条目版式
// ============================================================

console.log('\n--- D. 日记 / 书影音版式 ---');

await test('D.1 日记块顺序：标题 → 元信息 → 正文 → 图片/视频 → 关联条目', () => {
  const types = noteItemToBlocks(NOTE, 0).map((b) => b.type);
  assert.deepEqual(types.slice(0, 3), ['heading1', 'meta', 'para']);
  assert.ok(types.indexOf('heading3') > types.indexOf('para'), '媒体小节应在正文之后');
  const h3 = types.filter((t) => t === 'heading3').length;
  assert.equal(h3, 2, `应有"图片 / 视频"与"关联条目"两个小节，实际 ${h3}`);
});

await test('D.2 正文为空的日记给出可见说明，而不是产出一个空节', () => {
  const blocks = noteItemToBlocks(Object.assign({}, NOTE, { bodyMarkdown: '', bodyText: '', summary: '' }), 3);
  const text = blocks.flatMap((b) => (b.runs || []).map((r) => r.text)).join('');
  assert.match(text, /正文为空/);
});

await test('D.3 抓取失败的日记把 fetchStatus/错误写进文档（不能假装内容完整）', () => {
  const blocks = noteItemToBlocks(Object.assign({}, NOTE, { fetchStatus: 'failed', fetchError: 'HTTP 500' }), 0);
  const text = blocks.flatMap((b) => (b.runs || []).map((r) => r.text)).join(' ');
  assert.match(text, /failed/);
  assert.match(text, /HTTP 500/);
});

await test('D.4 书影音条目导出创作者/评分/标记日期/简评，且没有正文小节', () => {
  const blocks = subjectItemToBlocks(BOOK, 0);
  const text = blocks.flatMap((b) => (b.runs || []).map((r) => r.text)).join(' ');
  assert.match(text, /刘慈欣/);
  assert.match(text, /我的评分：5/);
  assert.match(text, /史诗级的硬科幻/);
  assert.equal(blocks[0].type, 'heading2', '书影音用二级标题，与日记一级标题区分');
});

await test('D.5 日记与书影音混排时分节，且统计数量正确', () => {
  const out = docxOf([NOTE, BOOK]);
  assert.equal(out.stats.noteItems, 1);
  assert.equal(out.stats.subjectItems, 1);
  const doc = inspectDocx(out.content).documentXml;
  assert.match(doc, /书影音条目/);
});

await test('D.6 文件名格式为 douban-<media>-<mode>-<yyyymmdd>.docx', () => {
  const out = buildNotesDocx([NOTE], { title: 'x', mediaLabel: 'note', modeLabel: 'note', createdAt: '2026-05-06T07:08:09.000Z' });
  assert.equal(out.fileName, 'douban-note-note-20260506.docx');
});

await test('D.7 每篇日记前插入分页符（打印/阅读时的分节，不是软换行）', () => {
  const doc = inspectDocx(docxOf([NOTE, Object.assign({}, NOTE, { subjectId: '2002' })]).content).documentXml;
  const breaks = (doc.match(/<w:br w:type="page"\/>/g) || []).length;
  assert.equal(breaks, 2, `两篇日记应有 2 个分页符，实际 ${breaks}`);
});

await test('D.8 空列表不崩，仍产出可打开的文档（导出链路可能拿到 0 条）', () => {
  const out = docxOf([]);
  assert.equal(out.stats.items, 0);
  assert.ok(out.content.length > 2000, '空文档也应包含完整部件');
  assert.deepEqual(inspectDocx(out.content).errors, []);
});

await test('D.9 items 里混入 null/非对象时被过滤掉而不是抛错', () => {
  const out = docxOf([null, undefined, 42, NOTE]);
  assert.equal(out.stats.items, 1);
});

await test('D.10 stats 如实报告图片数量（图片是链接，不是内嵌）', () => {
  const out = docxOf([NOTE, Object.assign({}, NOTE, { images: [{ url: 'a' }, { url: 'b' }] })]);
  assert.equal(out.stats.imageLinks, 3);
});

// ============================================================
// E. 用真实 docx 解析器（mammoth）读回来
// ============================================================

console.log('\n--- E. mammoth 读取验收 ---');

const bytesOf = (items, options) => Buffer.from(docxOf(items, options).content);

await test('E.1 mammoth 能打开并取回日记正文（这是"Word 打得开"的等价证据）', async () => {
  const r = await mammoth.extractRawText({ buffer: bytesOf([NOTE]) });
  assert.match(r.value, /春天的第一次搬家/);
  assert.match(r.value, /今天把箱子全拆了/);
  assert.match(r.value, /要读 100 本书/);
  assert.match(r.value, /搬家 \/ 阅读/, '标签应出现在文档里');
});

await test('E.2 mammoth 无错误信息（只允许样式提示类 warning）', async () => {
  const r = await mammoth.convertToHtml({ buffer: bytesOf([NOTE, BOOK]) });
  const bad = (r.messages || []).filter((m) => m.type === 'error');
  assert.deepEqual(bad, [], JSON.stringify(bad));
});

await test('E.3 标题映射成 <h1>/<h2>，Word 导航窗格与目录才有层级', async () => {
  const r = await mammoth.convertToHtml({ buffer: bytesOf([NOTE, BOOK]) });
  assert.match(r.value, /<h1[^>]*>.*春天的第一次搬家/s);
  assert.match(r.value, /<h2[^>]*>.*三体/s);
});

await test('E.4 粗体/斜体/删除线读回来仍然是粗体/斜体', async () => {
  const r = await mammoth.convertToHtml({
    buffer: bytesOf([Object.assign({}, NOTE, { bodyMarkdown: '**粗字** *斜字* ~~删字~~ `码字`' })]),
  });
  assert.match(r.value, /<strong>粗字<\/strong>/);
  assert.match(r.value, /<em>斜字<\/em>/);
  // mammoth 把 w:strike 映射成 <s>（HTML5），Word/Google Docs 侧都是删除线
  assert.match(r.value, /<(s|strike)>删字<\/(s|strike)>/);
  assert.ok(!/\*\*|~~/.test(r.value), `标记字符漏进正文：${r.value}`);
});

await test('E.5 超链接可读回，且 URL 带 & 参数没有被截断', async () => {
  const r = await mammoth.convertToHtml({
    buffer: bytesOf([Object.assign({}, NOTE, { bodyMarkdown: '[参数链接](https://example.com/a?x=1&y=2)' })]),
  });
  // 文档里第一个 <a> 是日记标题的豆瓣链接，所以要在**所有**链接里找目标 URL。
  // mammoth 输出 HTML 时会把 & 再转义成 &amp;，两种形态都接受。
  const hrefs = [...r.value.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
  const hit = hrefs.find((h) => h.replace(/&amp;/g, '&') === 'https://example.com/a?x=1&y=2');
  assert.ok(hit, `带 & 的 URL 没被完整读回，实际链接：${JSON.stringify(hrefs)}`);
});

await test('E.6 列表条目读回来是列表（不是散落的段落）', async () => {
  const r = await mammoth.convertToHtml({ buffer: bytesOf([NOTE]) });
  assert.match(r.value, /第一件：笔记本/);
  assert.match(r.value, /计划二/);
});

await test('E.7 正文完整：200 段长文本逐段回读不丢字', async () => {
  const long = { media: 'note', mediaType: 'note', subjectId: '9', title: '长文', link: '', bodyMarkdown: Array.from({ length: 200 }, (_, i) => `第 ${i} 段正文内容。`).join('\n\n'), fetchStatus: 'completed' };
  const r = await mammoth.extractRawText({ buffer: bytesOf([long]) });
  for (const i of [0, 37, 99, 199]) assert.ok(r.value.includes(`第 ${i} 段正文内容。`), `第 ${i} 段丢失`);
  assert.equal((r.value.match(/段正文内容/g) || []).length, 200);
});

await test('E.8 属性面板里的标题与来源写进 docProps/core.xml', async () => {
  const built = buildNotesDocx([NOTE], { title: '我的 2023 年日记', createdAt: '2026-01-02T03:04:05.000Z' });
  const core = Buffer.from(parseZip(built.content).entries.find((e) => e.name === 'docProps/core.xml').data).toString();
  assert.match(core, /<dc:title>我的 2023 年日记<\/dc:title>/);
  assert.match(core, /2026-01-02T03:04:05Z/);
});

await test('E.9 50 篇日记的合成负载：包结构无错且体积/段落数在合理范围', async () => {
  const many = Array.from({ length: 50 }, (_, i) => Object.assign({}, NOTE, {
    subjectId: String(2000 + i),
    title: `第 ${i} 篇`,
    bodyMarkdown: `这是第 ${i} 篇的正文。\n\n- 要点一\n- 要点二`,
  }));
  const out = docxOf(many);
  const insp = inspectDocx(out.content);
  assert.deepEqual(insp.errors, []);
  assert.equal(out.stats.noteItems, 50);
  assert.ok(out.stats.paragraphs > 150, `段落数异常：${out.stats.paragraphs}`);
  const r = await mammoth.extractRawText({ buffer: Buffer.from(out.content) });
  assert.ok(r.value.includes('第 0 篇') && r.value.includes('第 49 篇'), '首尾篇章都应读得回来');
  assert.ok(out.content.length < 4 * 1024 * 1024, `体积异常：${out.content.length}`);
});

await test('E.10 buildNotesDocx 的字节直接喂给 mammoth 也能读（证明导出链路没有二次编码）', async () => {
  const out = docxOf([NOTE]);
  const blobLike = new Uint8Array(out.content);
  const r = await mammoth.extractRawText({ buffer: Buffer.from(blobLike) });
  assert.match(r.value, /春天的第一次搬家/);
});

console.log('\n--- F. 严格良构性（独立解析器）---');

/** 带 & < > " 的极端夹具：真实豆瓣 URL 普遍带查询参数，正文里出现尖括号也常见 */
const TRICKY_ITEMS = [
  {
    media: 'note',
    mediaType: 'note',
    subjectId: '3001',
    title: '带 & 与 <尖括号> 的标题',
    bodyMarkdown: 'A & B <tag> "quoted" 引号',
    publishedAt: '2024-01-01T00:00:00.000Z',
    tags: ['a&b'],
    link: 'https://www.douban.com/note/2001/?from=app&icn=1',
  },
  {
    media: 'note',
    mediaType: 'note',
    subjectId: '3002',
    title: '链接测试',
    bodyMarkdown:
      '[站内](https://book.douban.com/subject/1/?query=1&fmt=text) 与 ![图](https://img.example.com/a.png?w=1&h=2)',
    images: [{ url: 'https://img.example.com/b.jpg?s=1&t=2', alt: '带 & 的图' }],
    embeddedLinks: [{ url: 'https://www.douban.com/people/x/?type=note&from=rss', text: '带参链接' }],
    link: 'https://www.douban.com/note/2002/?a=1&b=2',
  },
];

await test('F.1 包内每个 XML 部件都能被浏览器 XML 解析器接受', () => {
  const parsed = parseZip(buildNotesDocx(TRICKY_ITEMS, { kind: 'note', heading: 'Word 测试', meta: { total: 2 } }).content);
  assert.deepEqual(parsed.errors, []);
  const xmlParts = parsed.entries.filter((e) => /\.(xml|rels)$/.test(e.name));
  assert.ok(xmlParts.length >= 6, `应至少 6 个 XML 部件，实际 ${xmlParts.length}`);
  for (const entry of xmlParts) {
    const xml = zipEntryText(parsed, entry.name);
    assert.ok(xml, `${entry.name} 应可读`);
    const err = xmlParseError(xml);
    assert.strictEqual(err, null, `${entry.name} 不是良构 XML：${err}`);
  }
});

await test('F.2 URL 查询串里的 & 在关系表里写成 &amp;（漏转义会让 Word 判定文档损坏）', () => {
  const parsed = parseZip(buildNotesDocx(TRICKY_ITEMS, { kind: 'note', heading: 't', meta: {} }).content);
  const rels = zipEntryText(parsed, 'word/_rels/document.xml.rels');
  // OPC 把外部 URL 放在 relationship 的 Target 上（document.xml 里只有 r:id），所以断言必须打在关系表
  assert.ok(/Target="https:\/\/book\.douban\.com\/subject\/1\/\?query=1&amp;fmt=text"/.test(rels),
    `正文超链接 Target 里的 & 应写成 &amp;，实际：${(rels.match(/Target="[^"]*query=1[^"]*"/) || ['<无>'])[0]}`);
  assert.ok(rels.includes('https://www.douban.com/note/2001/?from=app&amp;icn=1'), '条目链接的 & 也要转义');
  assert.strictEqual(xmlParseError(rels), null);
  const doc = zipEntryText(parsed, 'word/document.xml');
  assert.doesNotMatch(doc.replace(/&(amp|lt|gt|quot|apos|#\d+);/g, ''), /&[A-Za-z#]/, 'document.xml 存在未转义的 &');
});

await test('F.3 特殊字符标题/正文经 mammoth 读回保持原样', async () => {
  const bytes = buildNotesDocx(TRICKY_ITEMS, { kind: 'note', heading: 't', meta: {} }).content;
  const r = await mammoth.extractRawText({ buffer: Buffer.from(bytes) });
  assert.ok(r.value.includes('带 & 与 <尖括号> 的标题'), '标题特殊字符应原样');
  assert.ok(r.value.includes('A & B <tag> "quoted" 引号'), `正文特殊字符应原样，实际：${r.value.slice(0, 200)}`);
});

await test('F.4 不联网取图：包里不含 media 部件，只留可点击链接', () => {
  const parsed = parseZip(buildNotesDocx(TRICKY_ITEMS, { kind: 'note', heading: 't', meta: {} }).content);
  assert.ok(!parsed.entries.some((e) => e.name.startsWith('word/media/')), '不应内嵌图片二进制（油猴脚本受豆瓣 CSP 限制）');
  const doc = zipEntryText(parsed, 'word/document.xml');
  assert.ok((doc.match(/<w:hyperlink/g) || []).length >= 4, '外链/内嵌链接都应成为可点击超链接');
});

console.log(`\n===== Word 导出测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有 Word 导出测试通过。\n');
}
