// UX 重构与分媒体独立表头 / 多 Sheet Excel / 快速模式兜底 / 书影音时间筛选 单元测试
// 用法：node test_ux_redesign.mjs

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as XLSX from 'xlsx';
import {
  PER_MEDIA_TABLE_SCHEMAS,
  MEDIA_SHEET_NAMES,
  getMediaTableHeaders,
  buildMediaTableRows,
  parseListIntroFallback,
} from './src/export-pure.mjs';
import { buildMultiSheetXlsx, validateXlsxZip } from './src/xlsx-builder.mjs';
import { createDownloads, buildBackupWorkbook, EXPORT_FORMATS } from './src/export-builder.mjs';
import { createDateFilter, decideStopPaging, TIME_FILTER_MODES } from './src/time-filter.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== UX 重构与分媒体独立表测试 =====\n');

console.log('--- A. 分媒体独立干净表头（绝不跨媒体污染） ---');

await test('A.1 书籍表头纯中文且不含电影/音乐/日记/广播列', () => {
  const headers = getMediaTableHeaders('book');
  const labels = headers.map((h) => h.label);
  assert.ok(labels.includes('书名'), `应含书名: ${labels}`);
  assert.ok(labels.includes('作者'), `应含作者: ${labels}`);
  assert.ok(labels.includes('出版社'), `应含出版社: ${labels}`);
  assert.ok(labels.includes('ISBN'), `应含ISBN: ${labels}`);
  assert.ok(labels.includes('标签'), `应含标签: ${labels}`);
  assert.ok(labels.includes('可见性'), `应含可见性: ${labels}`);
  for (const forbidden of ['导演', '编剧', '主演', 'IMDb', '发行厂牌', '介质', '广播内容']) {
    assert.ok(!labels.includes(forbidden), `书籍表不应出现 ${forbidden}`);
  }
});

await test('A.2 电影表头纯中文且不含书籍/音乐列', () => {
  const headers = getMediaTableHeaders('movie');
  const labels = headers.map((h) => h.label);
  assert.ok(labels.includes('片名') && labels.includes('导演') && labels.includes('主演') && labels.includes('IMDb'));
  for (const forbidden of ['出版社', 'ISBN', '装帧', '页数', '发行厂牌', '唱片数']) {
    assert.ok(!labels.includes(forbidden), `电影表不应出现 ${forbidden}`);
  }
});

await test('A.3 音乐表头纯中文且不含书籍/电影列', () => {
  const headers = getMediaTableHeaders('music');
  const labels = headers.map((h) => h.label);
  assert.ok(labels.includes('专辑名') && labels.includes('表演者') && labels.includes('发行厂牌') && labels.includes('介质'));
  for (const forbidden of ['导演', '主演', '出版社', 'ISBN', '页数']) {
    assert.ok(!labels.includes(forbidden), `音乐表不应出现 ${forbidden}`);
  }
});

await test('A.4 日记与广播表头各自独立，不含书影音列', () => {
  const noteLabels = getMediaTableHeaders('note').map((h) => h.label);
  const bcLabels = getMediaTableHeaders('broadcast').map((h) => h.label);
  assert.ok(noteLabels.includes('标题') && noteLabels.includes('正文') && noteLabels.includes('发布时间'));
  assert.ok(!noteLabels.includes('ISBN') && !noteLabels.includes('导演') && !noteLabels.includes('广播内容'));
  assert.ok(bcLabels.includes('发布时间') && bcLabels.includes('广播内容') && bcLabels.includes('动态类型'));
  assert.ok(!bcLabels.includes('书名') && !bcLabels.includes('ISBN'));
});

await test('A.5 默认隐藏技术列，显式开启 includeTechnicalFields 才出现', () => {
  const defaultIds = getMediaTableHeaders('book').map((h) => h.id);
  assert.ok(!defaultIds.includes('rawInfo') && !defaultIds.includes('fetchStatus'));
  const withTechIds = getMediaTableHeaders('book', null, { includeTechnicalFields: true }).map((h) => h.id);
  assert.ok(withTechIds.includes('rawInfo') && withTechIds.includes('fetchStatus'));
});

await test('A.6 legacyBilingualHeaders: true 保持旧版双语表头兼容', () => {
  const items = [{ media: 'book', title: '测试书', status: '读过', subjectId: '1001' }];
  const dl = createDownloads(items, 'book', 'collect', new Set(['title', 'status']), new Set([EXPORT_FORMATS.SPREADSHEET]), {
    legacyBilingualHeaders: true,
  });
  const firstLine = dl.spreadsheet.content.replace(/^\uFEFF/, '').split(/\r?\n/)[0];
  assert.ok(firstLine.includes('标题 / Name'), `旧版兼容表头应含双语列: ${firstLine}`);
});

console.log('\n--- B. 多 Sheet Excel 汇总工作簿 ---');

await test('B.1 buildBackupWorkbook 生成 5 个独立 Sheet 且 SheetJS 真实可读', () => {
  const grouped = new Map([
    ['book', [{ media: 'book', subjectId: '1', title: '挪威的森林', author: '村上春树', identifier: '0012345678905', myRating: '5', status: '读过' }]],
    ['movie', [{ media: 'movie', subjectId: '2', title: '奥本海默', director: '克里斯托弗·诺兰', imdb: 'tt15398776', myRating: '5', status: '看过' }]],
    ['music', [{ media: 'music', subjectId: '3', title: 'OK Computer', creators: 'Radiohead', medium: 'CD', status: '听过' }]],
    ['note', [{ media: 'note', subjectId: '4', title: '读书笔记', publishedAt: '2024-05-01 10:00:00', bodyMarkdown: '=1+1 正文内容' }]],
    ['broadcast', [{ media: 'broadcast', subjectId: '5', publishedAt: '2024-06-01 09:00:00', activityLabel: '说句话', bodyMarkdown: '今天天气不错' }]],
  ]);
  const wbFile = buildBackupWorkbook(grouped, { baseName: 'douban-backup-2026-12-26' });
  assert.ok(wbFile && wbFile.content instanceof Uint8Array);
  assert.equal(wbFile.fileName, 'douban-backup-2026-12-26.xlsx');

  const check = validateXlsxZip(wbFile.content);
  assert.ok(check.valid, `多 Sheet XLSX ZIP 结构应合法: ${JSON.stringify(check.errors)}`);

  const wb = XLSX.read(wbFile.content, { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['书籍', '电影', '音乐', '日记', '广播']);

  const bookRows = XLSX.utils.sheet_to_json(wb.Sheets['书籍'], { header: 1 });
  assert.ok(bookRows[0].includes('书名') && bookRows[0].includes('ISBN'));
  assert.ok(!bookRows[0].includes('导演'));
  assert.equal(bookRows[1][bookRows[0].indexOf('ISBN')], '0012345678905', '前导零 ISBN 必须保持字符串');

  const movieRows = XLSX.utils.sheet_to_json(wb.Sheets['电影'], { header: 1 });
  assert.ok(movieRows[0].includes('片名') && movieRows[0].includes('导演'));
  assert.equal(movieRows[1][movieRows[0].indexOf('导演')], '克里斯托弗·诺兰');

  const noteRows = XLSX.utils.sheet_to_json(wb.Sheets['日记'], { header: 1 });
  assert.equal(noteRows[1][noteRows[0].indexOf('正文')], '=1+1 正文内容', '以 = 开头的正文应原样存为文本而非公式');
});

await test('B.2 buildMultiSheetXlsx 清理非法 Sheet 名称与重名去重', () => {
  const bytes = buildMultiSheetXlsx([
    { name: '书/影:测*试?', headers: ['A'], rows: [['1']] },
    { name: '书/影:测*试?', headers: ['B'], rows: [['2']] },
  ]);
  const wb = XLSX.read(bytes, { type: 'buffer' });
  assert.equal(wb.SheetNames.length, 2);
  assert.notEqual(wb.SheetNames[0], wb.SheetNames[1]);
});

console.log('\n--- C. 快速模式列表页 .intro 兜底解析 ---');

await test('C.1 书籍 intro 解析出作者/出版社/出版年/定价', () => {
  const parsed = parseListIntroFallback('book', '[日] 村上春树 / 林少华 / 南海出版公司 / 2010-7 / 39.50元');
  assert.equal(parsed.author, '[日] 村上春树');
  assert.equal(parsed.publisherOrStudio, '南海出版公司');
  assert.equal(parsed.dateText, '2010-7');
  assert.equal(parsed.year, '2010');
  assert.equal(parsed.price, '39.50元');
});

await test('C.2 电影 intro 解析出上映日期与年份', () => {
  const parsed = parseListIntroFallback('movie', '2023-07-21(美国) / 克里斯托弗·诺兰 / 基里安·墨菲');
  assert.equal(parsed.dateText, '2023-07-21');
  assert.equal(parsed.year, '2023');
});

await test('C.3 音乐 intro 解析出表演者与发行日期', () => {
  const parsed = parseListIntroFallback('music', 'Radiohead / 1997-05-21 / 专辑 / CD / 摇滚');
  assert.equal(parsed.creators, 'Radiohead');
  assert.equal(parsed.dateText, '1997-05-21');
  assert.equal(parsed.year, '1997');
});

await test('C.4 空字符串与非字符串 intro 安全返回空对象', () => {
  assert.deepEqual(parseListIntroFallback('book', ''), {});
  assert.deepEqual(parseListIntroFallback('movie', null), {});
});

console.log('\n--- D. 书影音 markedAt 时间筛选与早停 ---');

await test('D.1 createDateFilter 支持书影音 markedAt 字段按年筛选', () => {
  const filter = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  assert.ok(filter.ok);
  assert.equal(filter.decide({ media: 'book', markedAt: '2024-06-15' }).in, true);
  assert.equal(filter.decide({ media: 'book', markedAt: '2023-12-31' }).in, false);
  assert.equal(filter.decide({ media: 'movie', markedAt: '2025-01-01' }).in, false);
});

await test('D.2 decideStopPaging 对书影音连续两页早于下界触发早停', () => {
  const filter = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const pages = [
    [{ media: 'book', markedAt: '2023-11-01' }],
    [{ media: 'book', markedAt: '2023-08-10' }],
  ];
  const decision = decideStopPaging({ filter, pages });
  assert.equal(decision.stop, true);
});

console.log('\n--- E. 构建产物 UX 接线检查 ---');

await test('E.1 script.js 完整包含一键完整备份、统一自定义导出弹窗与日记详情补抓', () => {
  const bundle = fs.readFileSync(path.join(process.cwd(), 'script.js'), 'utf-8');
  for (const needle of [
    'douban-backup-custom-button',
    'douban-quick-single-exports',
    'promptUnifiedBackupConfig',
    'buildBackupWorkbook',
    'parseListIntroFallback',
    'legacyBilingualHeaders',
  ]) {
    assert.ok(bundle.includes(needle), `构建产物 script.js 应包含 ${needle}`);
  }
});

console.log(`\n===== UX 重构测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
