// ============================================================
// 抓取状态语义测试（第二轮任务书 §一-6/7/8、§七-3）
//
// 存在的理由是一个很具体的真机误判：书/影/音 1,797 条全显示 pending，
// 用户据此认为"元数据抓取完全没工作"。实际是那一轮按选择只备份了列表页。
// 所以这里守的是**口径**：
//   · pending 与 skipped 必须是两个不同的值（"还没轮到我" ≠ "这轮就不抓"）；
//   · 失败永远不能被写成成功，成功也不能被降级；
//   · 续传判定只认 completed，skipped/failed/pending/running 都要能被增量补上；
//   · 产物里出现 skipped 时必须给出一句可执行的下一步说明。
// ============================================================

import assert from 'node:assert/strict';
import {
  FETCH_STATUSES,
  FETCH_STATUS_MEANING,
  FETCH_STATUS_LABELS,
  FETCH_STATUS_RANK,
  normalizeFetchStatus,
  fetchStatusLabel,
  fetchStatusRank,
  isDetailFetched,
  isDetailPending,
  isDetailEnrichable,
  markEnrichmentSkipped,
  markEnrichmentRunning,
  summarizeFetchStatuses,
  classifyFetchFailure,
  PERMANENT_VISIBILITIES,
  fetchStatusNote,
  formatFetchSummary,
} from './src/fetch-status.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${error && error.message}`);
  }
}

console.log('\n===== 抓取状态语义测试 =====');
console.log('\n--- A. 状态定义 ---');

await test('A.1 五个状态齐备，每个都有含义说明与中文口径', () => {
  assert.deepEqual([...FETCH_STATUSES].sort(), ['completed', 'failed', 'pending', 'running', 'skipped']);
  for (const s of FETCH_STATUSES) {
    assert.ok(FETCH_STATUS_MEANING[s], `${s} 缺少含义说明`);
    assert.ok(FETCH_STATUS_LABELS[s], `${s} 缺少中文口径`);
    assert.ok(s in FETCH_STATUS_RANK, `${s} 缺少排序`);
  }
});

await test('A.2 pending 与 skipped 不得同义（本轮误判的正源）', () => {
  assert.notEqual(FETCH_STATUS_LABELS.pending, FETCH_STATUS_LABELS.skipped);
  assert.match(FETCH_STATUS_LABELS.skipped, /仅列表页|未补详情/);
  assert.match(FETCH_STATUS_MEANING.skipped, /未发起详情页请求/);
  assert.match(FETCH_STATUS_MEANING.pending, /尚未发起/);
});

await test('A.3 脏值/旧值降级为 pending，绝不凭空升级成 completed', () => {
  assert.equal(normalizeFetchStatus('OK'), 'pending');
  assert.equal(normalizeFetchStatus('done'), 'pending');
  assert.equal(normalizeFetchStatus('completed'), 'completed');
  assert.equal(normalizeFetchStatus(undefined), 'pending');
  assert.equal(normalizeFetchStatus(''), 'pending');
  assert.equal(normalizeFetchStatus('COMPLETED'), 'completed');
  assert.ok(fetchStatusRank('OK') < fetchStatusRank('completed'));
});

await test('A.4 排序：completed 最高，skipped 高于 pending 但低于 failed', () => {
  assert.ok(fetchStatusRank('completed') > fetchStatusRank('failed'));
  assert.ok(fetchStatusRank('failed') > fetchStatusRank('skipped'));
  assert.ok(fetchStatusRank('skipped') > fetchStatusRank('pending'));
  assert.equal(fetchStatusRank('running'), fetchStatusRank('pending'));
});

console.log('\n--- B. 续传与增量 ---');

await test('B.1 只有 completed 算"抓过"，其余都能被增量补抓覆盖', () => {
  assert.equal(isDetailFetched({ fetchStatus: 'completed' }), true);
  for (const s of ['pending', 'running', 'failed', 'skipped', '垃圾值']) {
    assert.equal(isDetailFetched({ fetchStatus: s }), false, `${s} 不该算抓过`);
    assert.equal(isDetailPending({ fetchStatus: s }), true, `${s} 应仍在待补队列`);
  }
});

await test('B.2 日记/广播不走 subject 详情页补抓，不得被标 skipped（那是假信息）', () => {
  assert.equal(isDetailEnrichable({ media: 'note' }), false);
  assert.equal(isDetailEnrichable({ mediaType: 'broadcast' }), false);
  assert.equal(isDetailEnrichable({ media: 'book' }), true);
  assert.equal(isDetailEnrichable({}), true);
});

await test('B.3 markEnrichmentSkipped 只动"确实没抓"的条目', () => {
  const items = [
    { media: 'book', fetchStatus: 'pending' },
    { media: 'book', fetchStatus: 'completed', creators: '张三' },
    { media: 'book', fetchStatus: 'failed', fetchError: '超时' },
    { media: 'book', fetchStatus: 'running' },
    { media: 'note', fetchStatus: 'pending' },
    { media: 'broadcast', fetchStatus: 'pending' },
  ];
  const changed = markEnrichmentSkipped(items, 'enrich_off');
  assert.equal(changed, 2, '应只改写 pending + running 两条');
  assert.equal(items[0].fetchStatus, 'skipped');
  assert.equal(items[0].fetchSkipReason, 'enrich_off');
  assert.equal(items[1].fetchStatus, 'completed', '已抓成的不能退回 skipped');
  assert.equal(items[2].fetchStatus, 'failed', '失败原因比"没尝试"更有信息，不能覆盖');
  assert.equal(items[2].fetchError, '超时');
  assert.equal(items[3].fetchStatus, 'skipped');
  assert.equal(items[4].fetchStatus, 'pending', '日记不受影响');
  assert.equal(items[5].fetchStatus, 'pending', '广播不受影响');
});

await test('B.4 markEnrichmentRunning 不覆盖已完成条目', () => {
  assert.equal(markEnrichmentRunning({ media: 'book', fetchStatus: 'pending' }), true);
  const done = { media: 'book', fetchStatus: 'completed' };
  assert.equal(markEnrichmentRunning(done), false);
  assert.equal(done.fetchStatus, 'completed');
  assert.equal(markEnrichmentRunning({ media: 'note', fetchStatus: 'pending' }), false);
});

console.log('\n--- C. 账目与用户说明 ---');

await test('C.1 分桶互斥且穷尽，成功率只对发过请求的条目算', () => {
  const items = [
    ...Array(3).fill({ media: 'book', fetchStatus: 'completed' }),
    { media: 'book', fetchStatus: 'failed', fetchError: '豆瓣要求登录/验证/限流，已停止自动访问；请稍后手动恢复' },
    { media: 'book', fetchStatus: 'failed', fetchError: '详情页标题为空，页面结构已变更' },
    { media: 'book', fetchStatus: 'failed', fetchError: '豆瓣要求登录/验证/限流，已停止自动访问；请稍后手动恢复' },
    { media: 'book', fetchStatus: 'skipped' },
    { media: 'book', fetchStatus: 'pending' },
    { media: 'book', fetchStatus: 'running' },
    { media: 'book', fetchStatus: '乱码' },
  ];
  const s = summarizeFetchStatuses(items);
  assert.equal(s.total, 10, '样本共 3+3+1+1+1+1 条');
  assert.equal(s.balanced, true, '分桶之和必须等于总数');
  assert.equal(s.counts.completed, 3);
  assert.equal(s.counts.failed, 3);
  assert.equal(s.counts.skipped, 1);
  assert.equal(s.counts.pending + s.counts.running, 2);
  assert.equal(s.counts.unknown, 1);
  // 分母 = 真的发过请求的（completed + failed + 中断在 running 的），
  // 把 skipped/pending 算进分母会让"只备列表"的那轮看起来像大面积失败
  assert.equal(s.attempted, 7);
  assert.equal(Math.round(s.successRate * 100), 43, JSON.stringify(s.counts));
  // 失败原因聚合排序（§九-10 要"失败条目与原因清单"）
  assert.equal(s.topReasons[0][1], 2, '相同原因应合并计数');
  assert.equal(s.listOnly, 1);
});

await test('C.2 一条都没发请求时成功率是 null 而不是 0%（不谎报失败率）', () => {
  const s = summarizeFetchStatuses([{ media: 'book', fetchStatus: 'skipped' }]);
  assert.equal(s.attempted, 0);
  assert.equal(s.successRate, null);
});

await test('C.3 三种"元数据为空"的原因给出不同的下一步说明', () => {
  const skipNote = fetchStatusNote(summarizeFetchStatuses([{ media: 'book', fetchStatus: 'skipped' }]));
  assert.match(skipNote, /只备份了列表页/);
  assert.match(skipNote, /不是抓取失败/);
  assert.match(skipNote, /补全书影音详情页/);
  assert.match(skipNote, /不会重抓/);
  const failNote = fetchStatusNote(summarizeFetchStatuses([{ media: 'book', fetchStatus: 'failed', fetchError: '超时' }]));
  assert.match(failNote, /抓取失败/);
  assert.match(failNote, /只补这些条目/);
  const pendNote = fetchStatusNote(summarizeFetchStatuses([{ media: 'book', fetchStatus: 'pending' }]));
  assert.match(pendNote, /从断点继续/);
  // 全成功就不该对用户唠叨
  assert.equal(fetchStatusNote(summarizeFetchStatuses([{ media: 'book', fetchStatus: 'completed' }])), '');
});

await test('C.4 摘要行包含四个桶与总数（MANIFEST / 面板都要能用同一句）', () => {
  const line = formatFetchSummary(summarizeFetchStatuses([
    { media: 'book', fetchStatus: 'completed' },
    { media: 'book', fetchStatus: 'failed', fetchError: 'x' },
    { media: 'book', fetchStatus: 'skipped' },
    { media: 'book', fetchStatus: 'pending' },
  ]));
  assert.match(line, /已补详情 1/);
  assert.match(line, /补抓失败 1/);
  assert.match(line, /仅列表页 1/);
  assert.match(line, /待补抓 1/);
  assert.match(line, /成功率 50%/); // 1 completed / (1 completed + 1 failed)
  assert.match(line, /共 4 条/);
});

await test('C.5 中文口径里没有裸英文状态词（Notion 列显示用）', () => {
  for (const s of FETCH_STATUSES) {
    const label = fetchStatusLabel(s);
    assert.ok(label && !/^(pending|running|completed|failed|skipped)$/.test(label), `${s} 的口径不能还是裸英文`);
  }
  assert.equal(fetchStatusLabel('垃圾'), '待补抓详情');
});


console.log('\n--- D. 失败分类：重抓有用的与重抓没用的 ---');

// 真机证据（2026-12-17 run-a-enrich-off）：广播的 90 条"补抓失败"全部属于
// 原帖已删除 / 仅作者本人可见 / 空壳，旧口径却写成"重新运行只补这些条目"，
// 用户于是为一堆永远抓不回来的帖子反复重跑。这里钉住分类与措辞。
await test('D.1 visibility 标了 deleted/empty 的失败 = permanent（重跑没用）', () => {
  for (const v of PERMANENT_VISIBILITIES) {
    assert.equal(classifyFetchFailure({ fetchStatus: 'failed', visibility: v, fetchError: '' }), 'permanent', v);
  }
});

await test('D.2 豆瓣原话的错误文案也判 permanent（老存档没有 visibility 字段）', () => {
  const texts = [
    '该条广播没有可提取的内容（可能是已删除/仅权限可见）',
    '内容已删除或不可见：[ 该广播仅作者本人可见 ]',
    '内容已删除或不可见：[ 该广播已被删除 ]',
    '内容已删除或不可见：[ 该广播已被作者删除 ]',
  ];
  for (const t of texts) assert.equal(classifyFetchFailure({ fetchStatus: 'failed', fetchError: t }), 'permanent', t);
});

await test('D.3 网络/风控类失败仍是 retryable：不能让增量补抓从此跳过它们', () => {
  for (const t of ['请求超时', 'HTTP 429', '详情页结构不完整', '']) {
    assert.equal(classifyFetchFailure({ fetchStatus: 'failed', fetchError: t }), 'retryable', t);
  }
});

await test('D.4 非 failed 的条目不参与这本账（成功/跳过/待抓都不该被分类）', () => {
  for (const st of ['completed', 'skipped', 'pending', 'running']) {
    assert.equal(classifyFetchFailure({ fetchStatus: st, fetchError: '该广播已被删除', visibility: 'deleted' }), '', st);
  }
});

await test('D.5 分桶账给出 permanent/retryable 两个数', () => {
  const s = summarizeFetchStatuses([
    { fetchStatus: 'failed', visibility: 'deleted', fetchError: '内容已删除或不可见：[ 该广播已被删除 ]' },
    { fetchStatus: 'failed', fetchError: '该条广播没有可提取的内容（可能是已删除/仅权限可见）' },
    { fetchStatus: 'failed', fetchError: '请求超时' },
    { fetchStatus: 'completed' },
  ]);
  assert.deepEqual(s.failureKinds, { permanent: 2, retryable: 1 });
  assert.equal(s.counts.failed, 3);
  assert.ok(s.balanced, '新增分桶不能破坏"合计==总数"的不变量');
});

await test('D.6 全是 permanent 时，说明文字不许再叫用户重跑', () => {
  const s = summarizeFetchStatuses([
    { fetchStatus: 'failed', visibility: 'empty', fetchError: '该条广播没有可提取的内容' },
    { fetchStatus: 'failed', visibility: 'deleted', fetchError: '内容已删除或不可见：[ 该广播已被删除 ]' },
  ]);
  const note = fetchStatusNote(s);
  assert.match(note, /重抓不会带回内容/);
  assert.doesNotMatch(note, /重新运行只补这些条目/);
  // 混合情形要两个数都给，不能只说"失败了 3 条"
  const mix = fetchStatusNote(summarizeFetchStatuses([
    { fetchStatus: 'failed', visibility: 'deleted' },
    { fetchStatus: 'failed', fetchError: '请求超时' },
  ]));
  assert.match(mix, /1 条是原帖已删除/);
  assert.match(mix, /1 条可以重新运行补抓/);
});

console.log(`\n===== 抓取状态语义测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed > 0) process.exitCode = 1;
