// ============================================================
// 广播流程层单测（src/broadcast-flow.mjs）+ 构建守卫单测（src/build-guard.mjs）
//
// 覆盖任务书第 6/7/10 条的边界：
//   - 去重必须在合并之前，且按稳定 id
//   - 更旧的抓取结果不得覆盖已成功的结果（陈旧数据回写）
//   - 时间筛选发生在数据层（导出集合本身就是筛过的）
//   - 早停只在证据充分时发生，判定唯一入口是 decideStopPaging
//   - 范围参数必须随翻页带走（否则第二页用错范围，静默导出错误区间）
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  encodeTimeFilterParams,
  readTimeFilterParams,
  applyTimeFilterParams,
  dedupeBroadcastPage,
  summarizeBroadcastPage,
  mergeBroadcastPage,
  selectBroadcastExportItems,
  broadcastProgressLine,
  decideBroadcastStop,
  broadcastItemKey,
  TIME_FILTER_PARAMS,
} from './src/broadcast-flow.mjs';
import { checkBundleIsUserscriptSafe, findEsmStatements, findDynamicImports } from './src/build-guard.mjs';
import { createDateFilter, TIME_FILTER_MODES } from './src/time-filter.mjs';
import { broadcastStateKey } from './src/broadcast-parser.mjs';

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

const NOW = new Date(Date.UTC(2026, 10, 5, 12, 0, 0));
function bc(sid, publishedAt, extra = {}) {
  return {
    media: 'broadcast',
    mediaType: 'broadcast',
    subjectId: sid,
    broadcastId: sid,
    title: `广播 ${sid}`,
    bodyMarkdown: `正文 ${sid}`,
    publishedAt,
    fetchStatus: 'completed',
    ...extra,
  };
}

console.log('\n--- A. 范围参数的 URL 往返 ---');

await test('A.1 全部时间不写任何参数（用户手写的链接保持干净）', () => {
  assert.deepEqual(encodeTimeFilterParams({ mode: 'all' }), {});
  assert.deepEqual(encodeTimeFilterParams(null), {});
});

await test('A.2 年份/自定义范围编解码往返一致', () => {
  const year = encodeTimeFilterParams({ mode: 'year', year: 2024 });
  assert.deepEqual(year, { [TIME_FILTER_PARAMS.MODE]: 'year', [TIME_FILTER_PARAMS.YEAR]: '2024' });
  const p = new URLSearchParams(year);
  assert.deepEqual(readTimeFilterParams(p), { mode: 'year', year: 2024, includeUndated: false });

  const custom = encodeTimeFilterParams({ mode: 'custom', from: '2024-05-01', to: '2024-05-31' });
  assert.deepEqual(readTimeFilterParams(new URLSearchParams(custom)), {
    mode: 'custom', from: '2024-05-01', to: '2024-05-31', includeUndated: false,
  });
});

await test('A.3 非法年份/缺字段被丢弃，不写出半成品参数', () => {
  assert.deepEqual(encodeTimeFilterParams({ mode: 'year', year: 'abc' }), { [TIME_FILTER_PARAMS.MODE]: 'year' });
  assert.deepEqual(encodeTimeFilterParams({ mode: 'year', year: 1800 }), { [TIME_FILTER_PARAMS.MODE]: 'year' });
  // 自定义范围只填一端也合法（单边范围），另一端就是不写
  const oneSide = encodeTimeFilterParams({ mode: 'custom', from: '2024-05-01', to: '' });
  assert.equal(oneSide[TIME_FILTER_PARAMS.TO], undefined);
});

await test('A.4 未知 mode 读回 null（区分"没带参数"与"选了全部时间"）', () => {
  assert.equal(readTimeFilterParams(new URLSearchParams('')), null);
  assert.equal(readTimeFilterParams(null), null);
  const spec = readTimeFilterParams(new URLSearchParams(`${TIME_FILTER_PARAMS.MODE}=weird`));
  assert.equal(spec.mode, 'weird', '模式值原样透传，由 createDateFilter 负责判定合法性');
});

await test('A.5 applyTimeFilterParams 覆盖旧值且清掉多余键（翻页不得残留上次的范围）', () => {
  const url = new URL('https://www.douban.com/people/test/statuses?start=30&t_mode=year&t_year=2019&t_to=2019-12-31');
  applyTimeFilterParams(url, { mode: 'custom', from: '2024-01-01' });
  assert.equal(url.searchParams.get('t_mode'), 'custom');
  assert.equal(url.searchParams.get('t_year'), null, '上一档的 year 必须删掉');
  assert.equal(url.searchParams.get('t_to'), null, '上一档的 to 必须删掉');
  assert.equal(url.searchParams.get('t_from'), '2024-01-01');
  assert.equal(url.searchParams.get('start'), '30', '翻页位置不受影响');
});

await test('A.6 编解码闭合：编码后读回的对象能构造出同一个筛选器', () => {
  const spec = { mode: TIME_FILTER_MODES.CUSTOM, from: '2024-03-01', to: '2024-03-31' };
  const back = readTimeFilterParams(new URLSearchParams(encodeTimeFilterParams(spec)));
  const a = createDateFilter(spec, { now: NOW });
  const b = createDateFilter(back, { now: NOW });
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.deepEqual([b.fromDay, b.toDay], [a.fromDay, a.toDay]);
});

console.log('\n--- B. 页内去重 ---');

await test('B.1 同 data-sid 出现两次只保留一条（置顶/推荐会重复渲染）', () => {
  const out = dedupeBroadcastPage([bc('4001', '2026-11-02T13:14:03.000Z'), bc('4001', '2026-11-02T13:14:03.000Z'), bc('4002', '2026-10-28T01:02:11.000Z')]);
  assert.equal(out.items.length, 2);
  assert.equal(out.duplicates, 1);
});

await test('B.2 去重键与解析层的 broadcastStateKey 完全一致', () => {
  // 曾经把 id 字符串传给了接收对象的函数 ⇒ 所有条目同一个键 ⇒ 整页塌成 1 条
  const one = bc('4001', '2026-11-02T13:14:03.000Z');
  assert.equal(broadcastItemKey(one), broadcastStateKey(one));
  const out = dedupeBroadcastPage([one, bc('4002', '2026-10-28T01:02:11.000Z'), bc('4003', '2026-10-20T10:40:00.000Z')]);
  assert.equal(out.items.length, 3, '三条不同 id 绝不能被去重掉');
  assert.equal(out.duplicates, 0);
});

await test('B.3 没有 id 的条目保留并单独计数（宁可多一条也不静默丢内容）', () => {
  const noId = { media: 'broadcast', title: '无 id', publishedAt: null };
  const out = dedupeBroadcastPage([noId, noId, bc('4001', '2026-11-02T13:14:03.000Z')]);
  assert.equal(out.items.length, 3);
  assert.equal(out.missingId, 2);
});

await test('B.4 空值/非数组输入不崩', () => {
  assert.deepEqual(dedupeBroadcastPage(null).items, []);
  assert.deepEqual(dedupeBroadcastPage([null, undefined]).items, []);
});

console.log('\n--- C. 与断点存档合并 ---');

await test('C.1 新页条目并入空存档', () => {
  const state = { items: [], visitedStarts: [] };
  const stats = mergeBroadcastPage(state, { items: [bc('4001', '2026-11-02T13:14:03.000Z'), bc('4002', '2026-10-28T01:02:11.000Z')] });
  assert.equal(stats.added, 2);
  assert.equal(state.items.length, 2);
});

await test('C.2 陈旧数据不得覆盖已成功记录（重试回来的是 pending 时保留 completed）', () => {
  const state = { items: [bc('4001', '2026-11-02T13:14:03.000Z', { bodyMarkdown: '已抓到的全文' })], visitedStarts: [] };
  const stale = { media: 'broadcast', mediaType: 'broadcast', subjectId: '4001', broadcastId: '4001', title: '广播 4001', fetchStatus: 'pending', bodyMarkdown: '' };
  mergeBroadcastPage(state, { items: [stale] });
  assert.equal(state.items.length, 1, '同一条不应变成两份');
  assert.equal(state.items[0].fetchStatus, 'completed', 'pending 不得盖掉 completed');
  assert.equal(state.items[0].bodyMarkdown, '已抓到的全文', '正文不得被陈旧回写清空');
});

await test('C.3 重试成功的结果必须覆盖旧的失败记录（反向也不能漏）', () => {
  const state = { items: [bc('4001', null, { fetchStatus: 'failed', fetchError: '超时' })], visitedStarts: [] };
  mergeBroadcastPage(state, { items: [bc('4001', '2026-11-02T13:14:03.000Z')] });
  assert.equal(state.items[0].fetchStatus, 'completed', 'failed → completed 必须生效，否则重试永远白跑');
  assert.equal(state.items.length, 1);
});

await test('C.4 同一 start 重跑只留一份页证据（否则证据条数虚增会误判早停）', () => {
  const state = { items: [], visitedStarts: [] };
  const summary = { start: 30, items: 2, allOlder: true };
  mergeBroadcastPage(state, { items: [], summary });
  mergeBroadcastPage(state, { items: [], summary: { start: 30, items: 5, allOlder: false } });
  assert.equal(state.broadcast.pages.length, 1);
  assert.equal(state.broadcast.pages[0].items, 5, '应保留最后一次观测');
});

await test('C.5 缺少 items 的存档直接抛错（不静默造出第二套状态形状）', () => {
  assert.throws(() => mergeBroadcastPage({}, { items: [] }), /items/);
  assert.throws(() => mergeBroadcastPage(null, { items: [] }), /items/);
});

console.log('\n--- D. 每页证据摘要 ---');

await test('D.1 范围内 / 更早 / 更晚 / 无时间 / 失败 分开计数', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01', to: '2026-10-31' }, { now: NOW });
  const items = [
    bc('a', '2026-10-15T10:00:00.000Z'),
    bc('b', '2026-09-30T23:59:59.000Z'), // 北京时间 10-01 → 实际在范围内，用来验证按日历日判定
    bc('c', '2026-11-02T10:00:00.000Z'),
    { ...bc('d', null), fetchStatus: 'failed' },
  ];
  const sum = summarizeBroadcastPage({ items, filter: f, start: 0 });
  assert.equal(sum.items, 4);
  assert.equal(sum.inRange, 2, `应为 2 条（含 10-01 边界日），实际 ${sum.inRange}`);
  // b 的 UTC 时刻是 9/30 深夜，但北京时间已是 10-01 → 落在范围内（判定按日历日，不按 UTC 前缀）
  assert.equal(sum.before, 0, `不应有"更早"条目，实际 ${sum.before}`);
  assert.equal(sum.after, 1);
  assert.equal(sum.failed, 1);
  assert.equal(sum.allOlder, false, '含失败条目时不允许宣告"整页都更早"');
});

await test('D.2 无时间条目让 allOlder 失效（不能靠"看不见"来提前停止）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01' }, { now: NOW });
  const sum = summarizeBroadcastPage({ items: [bc('a', '2020-01-01T00:00:00.000Z'), bc('b', null)], filter: f, start: 0 });
  assert.equal(sum.undated, 1);
  assert.equal(sum.allOlder, false);
  assert.equal(sum.hasUndated, true);
});

await test('D.3 整页都早于下界时 allOlder 为真', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01' }, { now: NOW });
  const sum = summarizeBroadcastPage({ items: [bc('a', '2026-09-30T15:00:00.000Z'), bc('b', '2025-01-01T00:00:00.000Z')], filter: f, start: 30 });
  assert.equal(sum.before, 2);
  assert.equal(sum.allOlder, true);
});

await test('D.4 紧凑时间索引只含判定所需字段（不抄正文）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.ALL }, { now: NOW });
  const sum = summarizeBroadcastPage({ items: [bc('a', '2026-10-15T10:00:00.000Z')], filter: f, start: 0 });
  assert.equal(sum.rows.length, 1);
  assert.deepEqual(Object.keys(sum.rows[0]).sort(), ['fetchStatus', 'publishedAt']);
  assert.equal(sum.rows[0].bodyMarkdown, undefined, '页证据里绝不能有正文');
});

console.log('\n--- E. 导出集合与进度 ---');

await test('E.1 导出集合是筛过的，存档保持全量', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01', to: '2026-10-31' }, { now: NOW });
  const state = {
    items: [
      bc('4001', '2026-11-02T13:14:03.000Z'),
      bc('4002', '2026-10-28T01:02:11.000Z'),
      bc('4003', '2026-10-20T10:40:00.000Z'),
      bc('4004', null),
    ],
  };
  const out = selectBroadcastExportItems(state, f);
  assert.deepEqual(out.items.map((i) => i.broadcastId), ['4002', '4003']);
  assert.equal(out.storedTotal, 4, '存档本身不受筛选影响');
  assert.equal(out.counts.undated, 1, '无时间条数必须报出来，不能静默丢');
});

await test('E.2 includeUndated 时无法判定日期的条目回到导出集合', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01', to: '2026-10-31', includeUndated: true }, { now: NOW });
  const out = selectBroadcastExportItems({ items: [bc('4001', '2026-11-02T13:14:03.000Z'), bc('4004', null)] }, f);
  assert.deepEqual(out.items.map((i) => i.broadcastId), ['4004']);
});

await test('E.3 进度文案包含条数、范围名与失败提示', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2026 }, { now: NOW });
  const state = {
    items: [bc('a', '2026-05-01T00:00:00.000Z'), bc('b', '2025-05-01T00:00:00.000Z'), bc('c', '2026-06-01T00:00:00.000Z', { fetchStatus: 'failed' })],
    broadcast: { pages: [{ start: 0 }, { start: 30 }] },
  };
  const line = broadcastProgressLine(state, f);
  assert.match(line, /已收集 3 条/);
  assert.match(line, /其中 2 条在「2026 年」范围内/, line);
  assert.match(line, /已翻 2 页/);
  assert.match(line, /1 条内容不可读/);
});

await test('E.4 早停判定只走 decideStopPaging 一个入口（证据不足时继续翻）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2026-10-01' }, { now: NOW });
  const older = (s) => ({ start: s, rows: [bc('x', '2026-09-01T00:00:00.000Z')] });
  const onePage = { broadcast: { pages: [older(0)] }, items: [] };
  assert.equal(decideBroadcastStop(onePage, f).stop, false, '一页证据不足以停止');
  assert.equal(decideBroadcastStop(onePage, f).reason, 'not-enough-pages');
  const twoPages = { broadcast: { pages: [older(0), older(30)] }, items: [] };
  const d = decideBroadcastStop(twoPages, f);
  assert.equal(d.stop, true, `两页全早应停止，实际 ${d.reason}`);
  assert.equal(d.reason, 'all-pages-older');
});

await test('E.5 未开筛选时永不早停（全部时间必须翻到底）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.ALL }, { now: NOW });
  const state = {
    broadcast: { pages: [
      { start: 0, rows: [bc('x', '1999-01-01T00:00:00.000Z')] },
      { start: 30, rows: [bc('y', '1998-01-01T00:00:00.000Z')] },
    ] },
    items: [],
  };
  assert.equal(decideBroadcastStop(state, f).stop, false);
});

console.log('\n--- F. 构建守卫 ---');

await test('F.1 真实 ESM 语句会被抓到', () => {
  const bad = "// ==UserScript==\n// @name x\n// ==/UserScript==\nimport { foo } from './foo.mjs';\nexport const a = 1;\n";
  const r = checkBundleIsUserscriptSafe(bad);
  assert.equal(r.ok, false, '有 ESM 语句时必须报');
  assert.equal(r.esmStatements.length, 2, JSON.stringify(r.esmStatements));
});

await test('F.2 普通代码里的 from / import 字样不再误报（旧实现每次都报警）', () => {
  const ok = [
    "const from = params.get('t_from');",
    'if (spec.from && !spec.to) { run(); }',
    "let msg = 'see below: import and from are just words';",
    'function navigateTo(url) { location.href = url; }',
  ].join('\n');
  assert.deepEqual(findEsmStatements(ok), [], `误报：${JSON.stringify(findEsmStatements(ok))}`);
  assert.equal(checkBundleIsUserscriptSafe(ok).ok, true);
});

await test('F.3 多行 import 与 export * 形式都能抓到', () => {
  const code = "import {\n  a,\n} from './b.mjs';\nexport * from './c.mjs';\n";
  const hits = findEsmStatements(code);
  assert.equal(hits.length, 2, JSON.stringify(hits));
  assert.equal(hits[0].line, 1);
});

await test('F.4 动态 import 单独报告（裸模块名在非 module 环境会失败）', () => {
  const hits = findDynamicImports("const m = await import('./x.mjs');\nconst n = await import('lodash');");
  assert.deepEqual(hits.map((h) => h.specifier), ['./x.mjs', 'lodash']);
  assert.equal(checkBundleIsUserscriptSafe("await import('./x.mjs');").ok, false);
});

await test('F.5 UserScript 头部注释不参与判定（注释里出现 import 字样是正常的）', () => {
  const header = "// ==UserScript==\n// @description 支持 import 与 from 关键字说明\n// ==/UserScript==\nvar a = 1;\n";
  assert.equal(checkBundleIsUserscriptSafe(header).ok, true);
});

await test('F.6 当前构建产物本体通过守卫', () => {
  const src = fs.readFileSync(path.join(process.cwd(), 'script.js'), 'utf-8');
  const r = checkBundleIsUserscriptSafe(src);
  assert.equal(r.ok, true, `script.js 里残留 ESM：${JSON.stringify(r.esmStatements.slice(0, 3))}`);
});

console.log(`\n===== 广播流程层测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有广播流程层测试通过。\n');
}
