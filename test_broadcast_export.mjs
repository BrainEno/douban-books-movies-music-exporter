// ============================================================
// 广播导出链路集成测试（解析结果 → 六种格式的真实产物）
//
// 与 test_broadcast_parser.mjs 的分工：那边验"解析出来的数据对不对"，
// 这里验"这些数据经过真实导出层之后，正文与元数据是否还活着"。
// 任务书里点名的失败模式——"只在某个格式里保留广播正文，其他格式静默丢失"
// ——只有在这一层才能抓到，因为每一列都要经过 schema + 取值函数 + 序列化三道关。
//
// 输入用的是**真实夹具解析出来的条目**（不是手写假对象），
// 这样字段名一旦与解析层脱节（例如 bodyText/bodyMarkdown 拼错），测试立刻变红。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import { parseBroadcastItems } from './src/broadcast-parser.mjs';
import { parseCSVRow } from './src/export-pure.mjs';
import {
  createDownloads,
  buildBroadcastMarkdown,
  buildBroadcastMdFileName,
} from './src/export-builder.mjs';
import {
  BROADCAST_FIELD_SCHEMA,
  FIELD_SCHEMA,
  NOTE_FIELD_SCHEMA,
  effectiveSchema,
  isBroadcastItem,
  getFieldValue,
  getNotionHeaders,
  buildNotionRows,
  createCsvText,
} from './src/export-pure.mjs';
import { parseZip, zipEntryText } from './src/zip-builder.mjs';
import { broadcastItemToBlocks, groupBroadcastsByMonth, inspectDocx } from './src/docx-builder.mjs';
import { createDateFilter, filterItemsByTime, TIME_FILTER_MODES } from './src/time-filter.mjs';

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
    console.log(`  ✗ ${name}: ${String(error.message).split('\n')[0]}`);
  }
}

const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'e2e');
const NOW = new Date(Date.UTC(2026, 10, 5, 12, 0, 0));
function doc(name) {
  return new JSDOM(fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf-8'), {
    url: 'https://www.douban.com/people/test/statuses?start=0',
  }).window.document;
}
const parsed = parseBroadcastItems(doc('broadcast-list.html'), { now: NOW });
const ITEMS = parsed.items;
const ALL_FORMATS = new Set(['spreadsheet', 'notion', 'obsidian', 'json', 'xlsx', 'docx']);
const ALL_FIELDS = new Set(effectiveSchema({ includeBroadcastFields: true }).map((f) => f.id));

function run(formats = ALL_FORMATS, fields = ALL_FIELDS, items = ITEMS) {
  return createDownloads(items, 'broadcast', 'statuses', fields, formats);
}

console.log('\n--- A. 进入统一导出链路 ---');

await test('A.1 广播条目被识别为 broadcast（media 是唯一真源）', () => {
  assert.equal(ITEMS.length, 9);
  assert.ok(ITEMS.every(isBroadcastItem), '每条都应是 broadcast');
  assert.ok(!ITEMS.some((i) => i.media === 'book' || i.media === 'movie'), '广播不应被误判成书影音条目');
});

await test('A.2 广播列只在含广播的导出里出现；书影音导出不带这些列', () => {
  const withBroadcast = getNotionHeaders(null, { includeBroadcastFields: true }).map((h) => h.label);
  assert.ok(withBroadcast.includes('广播内容 / Body'), '应有广播正文列');
  assert.ok(withBroadcast.includes('转播来源 / Repost Of'), '应有转发关系列');
  const plain = getNotionHeaders(null, {}).map((h) => h.label);
  assert.ok(!plain.some((l) => /广播内容|转播来源/.test(l)), '纯书影音导出不应多出广播列');
  assert.equal(plain.length, FIELD_SCHEMA.length);
});

await test('A.3 日记列与广播列同时开启时不产生重复表头（共用 publishedAt/images 等 id）', () => {
  const headers = getNotionHeaders(null, { includeNoteFields: true, includeBroadcastFields: true });
  const labels = headers.map((h) => h.label);
  assert.equal(new Set(labels).size, labels.length, `表头有重复：${labels.filter((l, i) => labels.indexOf(l) !== i).join(',')}`);
  // 去重后仍是全字段（10 广播列里 5 个与日记同名，另 5 个是广播独有）
  assert.equal(labels.length, FIELD_SCHEMA.length + NOTE_FIELD_SCHEMA.length + (BROADCAST_FIELD_SCHEMA.length - 5));
});

console.log('\n--- B. 六种格式都保留正文与元数据 ---');

await test('B.1 CSV：广播正文列有值，转发关系与卡片也能读回', () => {
  const d = run(new Set(['spreadsheet']));
  const csv = d.spreadsheet.content;
  const lines = csv.split('\r\n');
  assert.ok(lines[0].includes('广播内容'), '表头缺广播正文列');
  assert.ok(!lines[0].includes('ISBN'), '广播专属 CSV 不应混入书籍 ISBN 列');
  assert.ok(csv.includes('阳台的多肉换完了盆'), '正文必须出现在 CSV 里');
  assert.ok(csv.includes('转播自 @友邻甲'), `转发关系应进表格，实际：${csv.slice(0, 200)}`);
  assert.ok(csv.includes('瓦尔登湖 | https://book.douban.com/subject/100001/ | 5 星'), '关联条目应可读地序列化');
  assert.ok(csv.includes('2026-11-02T13:14:03.000Z'), '发布时间应为统一 ISO');
});

await test('B.2 CSV 不出现 [object Object]，也没有把整个对象 JSON 塞进单元格', () => {
  const csv = run(new Set(['spreadsheet'])).spreadsheet.content;
  assert.ok(!csv.includes('[object Object]'), '存在未序列化的对象');
  assert.ok(!/"repost":"\{/.test(csv) && !csv.includes('"bodyMarkdown"'), `单元格不应是整段 JSON：${csv.slice(0, 160)}`);
});

await test('B.3 Notion CSV：广播独立成库，中文列名 + 内容仍可读回', () => {
  // 表头口径改了（任务书 §五-5：不该再是「动态类型 / Activity」这种中英混排）。
  // 断言跟着换成新契约，并且**加严**：既要证明双语尾巴没了，也要证明内容没被丢掉。
  const d = run(new Set(['notion']));
  const head = d.notion.content.replace(/^\uFEFF/, '').split('\r\n')[0];
  assert.equal(d.notion.perDatabase, true, '整批都是广播时必须分库出表');
  assert.equal(d.notion.fileName, '豆瓣广播.csv');
  assert.ok(head.includes('"动态类型"'), head.slice(0, 240));
  assert.ok(head.includes('"内容摘要"'), '正文走摘要列 + 页面文件，不进会被截断的属性');
  assert.ok(!head.includes(' / '), `列名不该再有双语尾巴：${head}`);
  assert.ok(d.notion.content.includes('推荐网页'), '活动类型名应出现在数据行里');
  assert.ok(d.notion.content.includes('阳台的多肉换完了盆'), '广播内容必须能在 Notion 交付里读回来');
});

await test('B.3b 广播 CSV 不被塞进日记专属列，也不带媒体字段', () => {
  const d = run(new Set(['notion']));
  const head = d.notion.content.replace(/^\uFEFF/, '').split('\r\n')[0];
  for (const absent of ['标签', 'ISBN', '出版社', '豆瓣评分', '媒体类型', '正文']) {
    assert.ok(!head.includes(`"${absent}"`), `广播库不该有列 ${absent}：${head}`);
  }
});

await test('B.4 XLSX：SheetJS 读回来仍有广播正文', async () => {
  const d = run(new Set(['xlsx']));
  const bytes = d.xlsx.content;
  assert.ok(bytes instanceof Uint8Array, 'XLSX 必须是字节，不是字符串');
  const wb = XLSX.read(bytes, { type: 'array' });
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1 });
  const header = rows[0].map(String);
  const bodyIdx = header.findIndex((h) => /广播内容/.test(h));
  assert.ok(bodyIdx >= 0, `表头里找不到广播正文列：${header.join(',')}`);
  const repostIdx = header.findIndex((h) => /转播来源/.test(h));
  assert.ok(repostIdx >= 0, `表头缺转播来源列：${header.join(',')}`);
  const bodies = rows.slice(1).map((r) => String(r[bodyIdx] || ''));
  const reposts = rows.slice(1).map((r) => String(r[repostIdx] || ''));
  assert.ok(bodies.some((b) => b.includes('阳台的多肉换完了盆')), 'XLSX 里必须能读到广播正文');
  assert.ok(reposts.some((b) => b.includes('转播自 @友邻甲')), '转发关系应落在自己的列（不是混进正文列）');
  assert.ok(!bodies.some((b) => b.includes('转播自 @友邻甲')), '正文列里不应混入转发说明');
});

await test('B.5 JSON：完整结构（repost/images/subjectRef/stats）一个不少', () => {
  const d = run(new Set(['json']));
  const data = JSON.parse(d.json.content);
  assert.equal(data.length, 9);
  const reshare = data.find((x) => x.broadcastId === '4004');
  assert.ok(reshare.repost && reshare.repost.id === '4000', '转发对象必须完整');
  assert.equal(reshare.repost.images.length, 1, '原文图片也要留');
  const marked = data.find((x) => x.broadcastId === '4005');
  assert.equal(marked.subjectRef.rating, 5, '卡片评分要保真');
  assert.ok(Array.isArray(marked.embeddedLinks) && marked.embeddedLinks.length >= 1);
  const deleted = data.find((x) => x.broadcastId === '4008');
  assert.equal(deleted.fetchStatus, 'failed');
  assert.equal(deleted.visibility, 'deleted');
});

await test('B.6 Markdown：每条一个文件，正文/时间/图片/转发/内嵌链接都在', () => {
  const d = run(new Set(['obsidian']));
  const files = d.obsidian.files;
  assert.equal(files.length, 9, `应有 9 个 .md，实际 ${files.length}`);
  const one = files.find((f) => f.fileName.includes('4004'));
  assert.ok(one, '转发条应有独立文件');
  assert.match(one.content, /^---\ntitle: /, '缺 YAML frontmatter');
  assert.match(one.content, /media_type: broadcast/);
  assert.match(one.content, /## 转播来源/);
  assert.match(one.content, /转播自 友邻甲/);
  assert.match(one.content, /https:\/\/www\.douban\.com\/status\/4000\//, '原文直链要能点');
  const photo = files.find((f) => f.fileName.includes('4002'));
  assert.match(photo.content, /## 图片/);
  assert.match(photo.content, /!\[换盆的土\]\(https:\/\/img3\.doubanio\.com\/view\/photo\/albumpublic\/small\/p10001\.jpg\)/, '图片应为 Markdown 图片语法');
});

await test('B.7 Markdown 文件名含日期与广播 ID，同一天多条也不重名', () => {
  const names = ITEMS.map((it, i) => buildBroadcastMdFileName(it, i));
  assert.equal(new Set(names).size, names.length, `文件名重复：${names.filter((n, i) => names.indexOf(n) !== i).join(', ')}`);
  assert.ok(names.every((n) => n.startsWith('broadcasts/')), names.join(','));
  assert.ok(names.some((n) => /2026-11-02/.test(n)), '文件名应含北京时间日期');
});

await test('B.8 多篇 Markdown 打成一个 zip（复用日记那套打包，不再各自下载）', () => {
  const d = run(new Set(['obsidian']));
  assert.ok(d.obsidian.bundle, '应产出 bundle');
  const parsedZip = parseZip(d.obsidian.bundle.content);
  assert.deepEqual(parsedZip.errors, []);
  const mdEntries = parsedZip.entries.filter((e) => e.name.endsWith('.md'));
  assert.equal(mdEntries.length, 9);
  const text = zipEntryText(parsedZip, mdEntries.find((e) => e.name.includes('4004')).name);
  assert.ok(text.includes('这个说法有意思'), '包内正文必须还在');
});

await test('B.9 DOCX：广播正文与转发进入文档，且 mammoth 读得回来', async () => {
  const d = run(new Set(['docx']));
  assert.ok(d.docx.content instanceof Uint8Array, 'DOCX 必须是字节');
  const insp = inspectDocx(d.docx.content);
  assert.deepEqual(insp.errors, []);
  assert.ok(insp.documentXml.includes('阳台的多肉换完了盆'), 'document.xml 应含广播正文');
  assert.ok(insp.documentXml.includes('广播时间线'), '应有广播分节标题');
  const raw = await mammoth.extractRawText({ buffer: Buffer.from(d.docx.content) });
  assert.ok(raw.value.includes('这个说法有意思'), 'mammoth 应能读回按语');
  assert.ok(raw.value.includes('转播自 友邻甲'), 'mammoth 应能读回转发关系');
  assert.ok(d.docx.stats.broadcastItems === 9, `stats 应记录广播数，实际 ${JSON.stringify(d.docx.stats)}`);
});

await test('B.10 DOCX 时间线按月份分组，跨月才起新节（不是每条一页）', async () => {
  const groups = groupBroadcastsByMonth(ITEMS);
  const months = groups.map((g) => g.month);
  assert.ok(months.includes('2026-11') && months.includes('2026-10'), JSON.stringify(months));
  assert.equal(months.filter((m) => m === '时间未知').length, 1, '无时间的应单独归一组');
  const d = run(new Set(['docx']));
  const insp = inspectDocx(d.docx.content);
  const styleRefs = (insp.documentXml.match(/w:val="Heading1"/g) || []).length;
  // 9 条广播若"每条一页"会有 9 个二级以上标题堆在时间线里；月份节数应远小于条数
  const monthHeads = months.length;
  assert.ok(styleRefs < 9 + monthHeads + 6, `Heading1 数量异常（${styleRefs}），疑似又给每条广播插分页`);
});

await test('B.11 混合导出（广播 + 日记 + 书影音）字段不错位', () => {
  const note = { media: 'note', mediaType: 'note', subjectId: '2001', title: '春天的第一次搬家', bodyMarkdown: '日记正文', publishedAt: '2023-01-05 12:30', tags: ['搬家'], fetchStatus: 'completed' };
  const book = { media: 'book', mediaType: 'book', subjectId: '100001', title: '三体', author: '刘慈欣', status: 'read', link: 'https://book.douban.com/subject/100001/', fetchStatus: 'completed' };
  const mixed = [ITEMS[0], note, book];
  const d = createDownloads(mixed, 'mixed', 'all', ALL_FIELDS, new Set(['spreadsheet', 'notion', 'docx', 'json', 'obsidian']));
  const lines = d.spreadsheet.content.split('\r\n');
  const header = lines[0];
  // 广播正文与日记正文共用 bodyMarkdown 这个 id，去重后保留先出现的日记列名「正文 / Body」。
  // 这是**故意**的：混合导出里一个 Text 属性装两类正文，比开两列（每类各空一半）更好用。
  assert.ok(header.includes('正文 / Body'), `共用正文列缺失：${header}`);
  assert.ok(!header.includes('广播内容 / Body'), '同 id 的两列不能同时出现（Notion 会重命名成 "... (1)"）');
  assert.ok(lines.slice(1).some((l) => l.includes('阳台的多肉换完了盆')), '广播正文必须落在共用正文列里');
  assert.ok(lines.slice(1).some((l) => l.includes('日记正文')), '日记正文也必须在同一列');

  // 每行的"标题"列必须对应各自条目的标题，不能串
  // 逐行按表头对齐取值（不用位置假设：sortItemsForArchive 会按抓取状态重排行）
  const labels = header.replace(/^\uFEFF/, '').split(',');
  const idx = (re) => labels.findIndex((l) => re.test(l));
  const titleCol = idx(/标题 \/ Name/);
  const bodyCol = idx(/正文 \/ Body/);
  const linkCol = idx(/条目链接/);
  assert.ok(titleCol >= 0 && bodyCol >= 0 && linkCol >= 0, `关键列缺失：${labels.join('|')}`);
  const byTitle = new Map();
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const cells = parseCSVRow(line);
    if (cells.length) byTitle.set(String(cells[titleCol]), cells);
  }
  const bc = byTitle.get('今天把阳台的多肉换完了盆，土里挖出两只西瓜虫。');
  assert.ok(bc, `广播行缺失，实际标题：${[...byTitle.keys()].join(' / ').slice(0, 120)}`);
  assert.match(bc[bodyCol], /阳台的多肉/, '广播正文应落在共用正文列');
  const nc = byTitle.get('春天的第一次搬家');
  assert.ok(nc && nc[bodyCol].includes('日记正文'), '日记正文应落在同一列');
  const bk = byTitle.get('三体');
  assert.ok(bk && bk[bodyCol] === '', `书影音行不该有正文串进来：${JSON.stringify(bk[bodyCol])}`);
  assert.ok(bk && bk[linkCol].includes('douban'), '书影音行的链接列应在自己的列上');
  const insp = inspectDocx(d.docx.content);
  assert.ok(insp.documentXml.includes('春天的第一次搬家') && insp.documentXml.includes('三体') && insp.documentXml.includes('阳台的多肉'), 'Word 里三类都要在');
  assert.equal(d.docx.stats.broadcastItems, 1);
  assert.equal(d.docx.stats.noteItems, 1);
  assert.equal(d.docx.stats.subjectItems, 1);

});

console.log('\n--- C. 筛选与取值细节 ---');

await test('C.1 getFieldValue 对广播字段给出人类可读文本（不是 JSON 串）', () => {
  const reshare = ITEMS.find((i) => i.broadcastId === '4004');
  const text = getFieldValue(reshare, 'repost');
  assert.match(text, /^转播自 @友邻甲 — /);
  assert.ok(!text.startsWith('{'), 'repost 不应序列化成 JSON');
  const marked = ITEMS.find((i) => i.broadcastId === '4005');
  assert.match(getFieldValue(marked, 'subjectRef'), /瓦尔登湖/);
  const deleted = ITEMS.find((i) => i.broadcastId === '4008');
  assert.equal(getFieldValue(deleted, 'visibility'), 'deleted');
  assert.equal(getFieldValue({ media: 'broadcast', fetchStatus: 'failed' }, 'visibility'), 'unavailable');
  assert.equal(getFieldValue({}, 'repost'), '');
});

await test('C.2 时间筛选发生在数据层：导出行数随范围变化，而不是 UI 隐藏', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2026 }, { now: NOW });
  const { kept, dropped } = filterItemsByTime(ITEMS, f);
  // 夹具 9 条里 8 条有 2026 年时间，第 9 条（4009）时间无法识别 → 被计入 undated
  assert.equal(kept.length, 8, `2026 年应有 8 条，实际 ${kept.length}（dropped=${dropped.length}）`);
  assert.equal(dropped.length, 1, '只应丢掉无时间的那条');
  assert.ok(dropped.every((d) => !d.publishedAt || d.publishedAt < '2025-12-31T16:00:00.000Z'), '被丢的确实都在范围外');
  const d = run(new Set(['spreadsheet']), ALL_FIELDS, kept);
  assert.equal(d.spreadsheet.content.split('\r\n').length, kept.length + 1, 'CSV 行数应等于筛选后的条目数');
});

await test('C.3 边界日的广播不被筛选误删（跨时区那两条正好在 2026 年初/年末边界内侧）', () => {
  const edge = [
    { media: 'broadcast', publishedAt: '2025-12-31T16:00:00.000Z', fetchStatus: 'completed' }, // 北京时间 2026-01-01 00:00
    { media: 'broadcast', publishedAt: '2027-01-01T15:59:59.000Z', fetchStatus: 'completed' }, // 北京时间 2027-01-01 23:59
  ];
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2026 }, { now: NOW });
  assert.equal(f.accepts(edge[0]), true, '元旦零点的广播属于 2026');
  assert.equal(f.accepts(edge[1]), false);
});

await test('C.4 broadcastItemToBlocks 对空内容/失败条也产出块（不会返回 undefined）', () => {
  const blocks = broadcastItemToBlocks({ broadcastId: 'x', fetchStatus: 'failed', fetchError: '已删除' }, { index: 0 });
  assert.ok(Array.isArray(blocks) && blocks.length >= 2);
  assert.ok(blocks.some((b) => b.type === 'heading2'));
  assert.ok(blocks.some((b) => (b.runs || []).some((r) => String(r.text).includes('已删除'))));
});

await test('C.5 buildBroadcastMarkdown 对已删除广播不输出系统文案冒充正文', () => {
  const deleted = ITEMS.find((i) => i.broadcastId === '4008');
  const md = buildBroadcastMarkdown(deleted, { now: '2026-11-05T12:00:00.000Z' });
  assert.match(md, /visibility: deleted/);
  assert.match(md, /该条广播已被删除/, '占位说明应以引用形式出现（明确是状态说明）');
  assert.ok(!/^# .*该条广播已被删除/m.test(md), '系统文案不应成为条目标题');
});

console.log(`\n===== 广播导出集成测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有广播导出集成测试通过。\n');
}
