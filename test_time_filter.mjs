// ============================================================
// src/time-filter.mjs 单元测试 —— 年份筛选 / 自定义时间范围
//
// 重点全在"边界"上，因为时间筛选的 bug 从来不是"完全不能用"，
// 而是"边界那天的数据不见了"（跨时区漂移、开闭区间搞反、只填一个日期）。
// ============================================================

import assert from 'node:assert/strict';
import {
  TIME_FILTER_MODES,
  TIME_FILTER_OPTIONS,
  createDateFilter,
  filterItemsByTime,
  decideStopPaging,
  normalizeDateInput,
  toCivilDateCn,
  toCivilYearCn,
  cnDayStartMs,
  lastDayOfMonth,
} from './src/time-filter.mjs';

let passed = 0;
let failed = 0;
const results = [];
function test(name, fn) {
  try {
    fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${String(error.message).split('\n')[0]}`);
  }
}

const item = (iso, extra) => Object.assign({ media: 'broadcast', publishedAt: iso, fetchStatus: 'completed' }, extra || {});

// ============================================================
// A. 日历日换算（时区口径的地基）
// ============================================================
console.log('\n--- A. 北京时间日历日 ---');

await test('A.1 UTC 跨日的凌晨时刻仍属于北京的"第二天"（这条最容易被写成 slice(0,10)）', () => {
  assert.equal(toCivilDateCn('2023-12-31T16:30:00.000Z'), '2024-01-01');
  assert.equal(toCivilYearCn('2023-12-31T16:30:00.000Z'), 2024);
  assert.equal(toCivilDateCn('2024-01-01T15:59:59.000Z'), '2024-01-01');
  assert.equal(toCivilDateCn('2024-01-01T16:00:00.000Z'), '2024-01-02');
});

await test('A.2 无法识别的时间返回 null，而不是 NaN-NaN-NaN', () => {
  assert.equal(toCivilDateCn(null), null);
  assert.equal(toCivilDateCn(''), null);
  assert.equal(toCivilDateCn('未知'), null);
  assert.equal(toCivilDateCn(new Date('nope')), null);
});

await test('A.3 北京时间零点/末秒的换算与反算闭合', () => {
  assert.equal(cnDayStartMs('2024-02-29'), Date.parse('2024-02-28T16:00:00.000Z'));
  assert.equal(toCivilDateCn(cnDayStartMs('2024-02-29')), '2024-02-29');
  assert.equal(cnDayStartMs('2023-02-29'), null, '非闰年 2 月 29 日必须判非法');
  assert.equal(cnDayStartMs('2024-13-01'), null);
  assert.equal(cnDayStartMs('2024-01-32'), null);
});

await test('A.4 月末计算交给日历而不是手写 30/31', () => {
  assert.equal(lastDayOfMonth(2024, 2), '2024-02-29');
  assert.equal(lastDayOfMonth(2023, 2), '2023-02-28');
  assert.equal(lastDayOfMonth(2024, 12), '2024-12-31');
});

// ============================================================
// B. 输入归一化
// ============================================================
console.log('\n--- B. 日期输入归一化 ---');

await test('B.1 常见写法都能吃下（人打字不会按 ISO 打）', () => {
  assert.deepEqual(normalizeDateInput('2024-05-01'), { ok: true, day: '2024-05-01' });
  assert.deepEqual(normalizeDateInput('2024/5/1'), { ok: true, day: '2024-05-01' });
  assert.deepEqual(normalizeDateInput('2024.5.1'), { ok: true, day: '2024-05-01' });
  assert.deepEqual(normalizeDateInput('2024年5月1日'), { ok: true, day: '2024-05-01' });
  assert.deepEqual(normalizeDateInput('20240501'), { ok: true, day: '2024-05-01' });
});

await test('B.2 只到月份/年份时给出 endOfMonth 标记，由调用方决定区间端点', () => {
  assert.deepEqual(normalizeDateInput('2024-05'), { ok: true, day: '2024-05-01', endOfMonth: true });
  assert.deepEqual(normalizeDateInput('2024'), { ok: true, day: '2024-01-01', endOfMonth: true, yearOnly: true });
});

await test('B.3 无效日期明确报错（不能静默当成"没填"）', () => {
  for (const bad of ['', '   ', 'not-a-date', '2024-02-30', '2024-13-01', '12/31', '2024050']) {
    const r = normalizeDateInput(bad);
    assert.equal(r.ok, false, `${JSON.stringify(bad)} 应判无效`);
    if (bad !== '' && bad !== '   ') assert.ok(r.error, `${bad} 应有说明`);
  }
});

// ============================================================
// C. 筛选语义
// ============================================================
console.log('\n--- C. 筛选语义 ---');

await test('C.1 全部时间：任何条目都通过（包括没时间的）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.ALL });
  assert.equal(f.ok, true);
  assert.equal(f.active, false);
  assert.equal(f.accepts(item(null)), true);
  assert.equal(f.accepts(item('2000-01-01T00:00:00.000Z')), true);
  assert.equal(f.label, '全部时间');
});

await test('C.2 指定年份：边界日包含，跨年排除', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  assert.deepEqual([f.fromDay, f.toDay], ['2024-01-01', '2024-12-31']);
  assert.equal(f.accepts(item('2024-01-01T02:00:00.000Z')), true, '1 月 1 日必须含');
  // 2024-12-31T10:00Z = 北京时间 12-31 18:00（写成 22:00Z 其实已经是北京时间的 1-1 凌晨了）
  assert.equal(f.accepts(item('2024-12-31T10:00:00.000Z')), true, '12 月 31 日必须含');
  assert.equal(f.accepts(item('2025-01-01T02:00:00.000Z')), false, '北京时间的 2025-01-01 不属于 2024');
  assert.equal(f.accepts(item('2023-12-31T15:00:00.000Z')), false);
  assert.equal(f.accepts(item('2025-01-01T02:00:00.000Z')), false);
});

await test('C.3 元旦凌晨的广播不会掉出年份（跨时区漂移的实战形态）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  // 2024-01-01 00:30 北京时间 = 2023-12-31T16:30Z：naive 的 slice(0,10) 会把它算成 2023
  assert.equal(f.accepts(item('2023-12-31T16:30:00.000Z')), true);
  const g = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2023 });
  assert.equal(g.accepts(item('2023-12-31T16:30:00.000Z')), false);
  // 对称方向：2023-12-31 23:30 北京时间 = 2023-12-31T15:30Z，属于 2023
  assert.equal(g.accepts(item('2023-12-31T15:30:00.000Z')), true);
});

await test('C.4 起止相同也能正确筛选（单日常见需求：只导某一天）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2024-05-01', to: '2024-05-01' });
  assert.equal(f.ok, true);
  assert.equal(f.accepts(item('2024-05-01T00:10:00.000Z')), true);
  // 15:59Z = 北京时间 23:59，当天的最后一条
  assert.equal(f.accepts(item('2024-05-01T15:59:59.000Z')), true, '当天 23:59 的也要在');
  assert.equal(f.accepts(item('2024-05-01T16:00:00.000Z')), false, '再往后一秒就是北京时间的 5-02');
  // 2024-04-30T16:30Z 其实是北京时间 5-01 00:30 → 属于单日范围（上面刚说过）；真正的 4 月要用 15:00Z
  assert.equal(f.accepts(item('2024-04-30T15:00:00.000Z')), false);
  assert.equal(f.accepts(item('2024-04-30T16:30:00.000Z')), true, '北京时间已是 5-01 凌晨，必须算进来');
});

await test('C.5 只填开始或只填结束是合法输入（"从某天到现在"）', () => {
  const fromOnly = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2024-05-01' });
  assert.equal(fromOnly.ok, true);
  assert.equal(fromOnly.fromDay, '2024-05-01');
  assert.equal(fromOnly.toDay, null);
  assert.equal(fromOnly.accepts(item('2099-01-01T00:00:00.000Z')), true);
  assert.equal(fromOnly.accepts(item('2024-04-30T00:00:00.000Z')), false);

  const toOnly = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, to: '2024-05-01' });
  assert.equal(toOnly.accepts(item('2010-01-01T00:00:00.000Z')), true);
  assert.equal(toOnly.accepts(item('2024-05-02T00:00:00.000Z')), false);
});

await test('C.6 自定义到"某月"时结束点取月末（含 2 月闰年）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2024-02', to: '2024-02' });
  assert.deepEqual([f.fromDay, f.toDay], ['2024-02-01', '2024-02-29']);
  assert.equal(f.accepts(item('2024-02-29T10:00:00.000Z')), true);
  assert.equal(f.accepts(item('2024-03-01T02:00:00.000Z')), false);
});

await test('C.7 起止填反 → 明确报错，且不筛掉任何东西（坏筛选器不能吃掉用户数据）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2024-06-01', to: '2024-05-01' });
  assert.equal(f.ok, false);
  assert.match(String(f.error), /晚于/);
  assert.equal(f.active, false);
  assert.equal(f.accepts(item('2020-01-01T00:00:00.000Z')), true);
});

await test('C.8 无效年份 / 未知模式同样降级为"不过滤"并带错误说明', () => {
  const bad = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 'abc' });
  assert.equal(bad.ok, false);
  assert.equal(bad.active, false);
  assert.equal(bad.accepts(item('2024-06-06T00:00:00.000Z')), true);
  const unknown = createDateFilter({ mode: 'decade' });
  assert.equal(unknown.ok, false);
  assert.match(String(unknown.error), /未知/);
});

await test('C.9 最近一年 / 最近三年以注入的 now 为基准（可重复，不看运行机器时间）', () => {
  const now = new Date(Date.UTC(2026, 4, 20, 4, 0, 0)); // 2026-05-20 12:00 北京时间
  const y1 = createDateFilter({ mode: TIME_FILTER_MODES.LAST_YEAR }, { now });
  assert.equal(y1.fromDay, '2025-05-20');
  assert.equal(y1.toDay, '2026-05-20');
  // 2025-05-19T20:00Z = 北京时间 05-20 04:00，落在窗口内；真正在外面的是 05-19 的白天
  assert.equal(y1.accepts(item('2025-05-19T20:00:00.000Z')), true);
  assert.equal(y1.accepts(item('2025-05-19T10:00:00.000Z')), false);
  assert.equal(y1.accepts(item('2025-05-20T00:00:00.000Z')), true);
  const y3 = createDateFilter({ mode: TIME_FILTER_MODES.LAST_3YEARS }, { now });
  assert.equal(y3.fromDay, '2023-05-20');
  assert.equal(y3.accepts(item('2023-06-01T00:00:00.000Z')), true);
});

await test('C.10 无发布时间的广播：默认排除，但必须被计数（UI 要告诉用户）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const r = filterItemsByTime([item(null), item('2024-03-03T00:00:00.000Z')], f);
  assert.equal(r.kept.length, 1);
  assert.equal(r.dropped.length, 1);
  assert.equal(r.undated.length, 1);
  assert.deepEqual(r.counts, { kept: 1, dropped: 1, undated: 1 });
  // 显式选择"含无时间条目"时它们要回来
  const g = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024, includeUndated: true });
  assert.equal(g.accepts(item(null)), true);
});

await test('C.11 decide() 给出原因字符串（排查"为什么这条没进导出"必需）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, from: '2024-01-01', to: '2024-06-30' });
  assert.equal(f.decide(item('2023-12-31T00:00:00.000Z')).reason, 'before');
  assert.equal(f.decide(item('2024-07-01T00:00:00.000Z')).reason, 'after');
  assert.equal(f.decide(item('2024-03-01T00:00:00.000Z')).reason, 'in-range');
  assert.equal(f.decide(item(null)).reason, 'undated');
});

// ============================================================
// D. 停止翻页判定（顺序异常时不能瞎停）
// ============================================================
console.log('\n--- D. 停止翻页判定 ---');

const olderPage = (start) => Array.from({ length: 3 }, (_, i) => item(`2020-0${1 + (i % 5)}-10T04:00:00.000Z`, { broadcastId: `${start}${i}` }));

await test('D.1 没有下界（全部时间/只填结束）时永远不提前停', () => {
  assert.equal(decideStopPaging({ filter: createDateFilter({ mode: 'all' }), pages: [olderPage(1), olderPage(2)] }).stop, false);
  const toOnly = createDateFilter({ mode: TIME_FILTER_MODES.CUSTOM, to: '2024-06-01' });
  assert.equal(decideStopPaging({ filter: toOnly, pages: [olderPage(1), olderPage(2)] }).stop, false);
});

await test('D.2 需要连续两页全部早于开始日期才停（一页就停会把置顶的新广播丢掉）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const onePage = decideStopPaging({ filter: f, pages: [olderPage(1)] });
  assert.equal(onePage.stop, false);
  assert.equal(onePage.reason, 'not-enough-pages');
  const twoPages = decideStopPaging({ filter: f, pages: [olderPage(1), olderPage(2)] });
  assert.equal(twoPages.stop, true, twoPages.evidence);
  assert.equal(twoPages.reason, 'all-pages-older');
});

await test('D.3 页里只要有一条不早于开始日期，就继续翻（时间顺序异常的保护）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const mixed = [olderPage(1), olderPage(2).concat([item('2024-06-01T04:00:00.000Z')])];
  const d = decideStopPaging({ filter: f, pages: mixed });
  assert.equal(d.stop, false);
  assert.equal(d.reason, 'newer-item-present');
});

await test('D.4 无时间条目（已删除/时间异常）会阻止停止 —— 不能因为读不到时间就当它早于范围', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const withUndated = [olderPage(1), olderPage(2).concat([item(null)])];
  assert.equal(decideStopPaging({ filter: f, pages: withUndated }).reason, 'undated-item-present');
  const withFailed = [olderPage(1), olderPage(2).concat([item('2020-01-01T00:00:00.000Z', { fetchStatus: 'failed' })])];
  assert.equal(decideStopPaging({ filter: f, pages: withFailed }).reason, 'failed-item-present');
});

await test('D.5 空页不下停止结论（交给"未识别到条目"的分支处理）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  assert.equal(decideStopPaging({ filter: f, pages: [olderPage(1), []] }).reason, 'empty-page');
});

await test('D.6 边界日当天不早于 fromDay → 继续翻（含边界必须包含）', () => {
  const f = createDateFilter({ mode: TIME_FILTER_MODES.YEAR, year: 2024 });
  const onBoundary = [olderPage(1), [item('2024-01-01T02:00:00.000Z')]];
  assert.equal(decideStopPaging({ filter: f, pages: onBoundary }).stop, false);
});

await test('D.7 UI 选项表与模式常量一致（加模式时不会漏一个下拉项）', () => {
  const keys = TIME_FILTER_OPTIONS.map((p) => p[0]);
  for (const mode of Object.values(TIME_FILTER_MODES)) assert.ok(keys.includes(mode), `下拉缺少 ${mode}`);
  for (const k of keys) assert.ok(Object.values(TIME_FILTER_MODES).includes(k), `下拉有未知模式 ${k}`);
});

console.log(`\n===== 时间筛选测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有时间筛选测试通过。\n');
}
