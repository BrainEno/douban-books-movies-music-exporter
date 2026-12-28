// 增量备份与早停策略单元测试（Issue #29）
// 用法：node test_incremental_sync.mjs

import assert from 'node:assert/strict';
import {
  parseBaselineJson,
  buildBaselineIndex,
  compareWithBaseline,
  decideIncrementalStop,
  mergeIncrementalItem,
  mergeBaselineItems,
} from './src/incremental-sync.mjs';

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

console.log('\n===== 增量备份与早停策略测试 =====\n');

await test('parseBaselineJson 支持数组、{items}、{itemsByMedia} 与错误输入', () => {
  const r1 = parseBaselineJson(JSON.stringify([{ media: 'book', subjectId: '1', title: 'A' }]));
  assert.equal(r1.ok, true);
  assert.equal(r1.count, 1);

  const r2 = parseBaselineJson(JSON.stringify({ items: [{ media: 'movie', subjectId: '2' }] }));
  assert.equal(r2.ok, true);
  assert.equal(r2.count, 1);

  const r3 = parseBaselineJson(JSON.stringify({
    itemsByMedia: {
      book: [{ media: 'book', subjectId: '1' }],
      music: [{ media: 'music', subjectId: '3' }],
    },
  }));
  assert.equal(r3.ok, true);
  assert.equal(r3.count, 2);

  const rBad = parseBaselineJson('{not valid json');
  assert.equal(rBad.ok, false);
  assert.ok(rBad.error.length > 0);
});

await test('buildBaselineIndex 同键优先保留 completed 详情记录', () => {
  const idx = buildBaselineIndex([
    { media: 'book', subjectId: '101', fetchStatus: 'pending', summary: '' },
    { media: 'book', subjectId: '101', fetchStatus: 'completed', summary: '完整简介' },
  ]);
  assert.equal(idx.size, 1);
  assert.equal(idx.get('book#id:101').summary, '完整简介');
});

await test('compareWithBaseline 精准区分新增 / 未变化 / 字段变更', () => {
  const idx = buildBaselineIndex([
    {
      media: 'music',
      subjectId: '2001',
      status: '听过',
      myRating: '4',
      comment: '不错',
      markedAt: '2026-01-10',
      tags: ['后摇', '日本'],
      visibility: '',
    },
  ]);

  assert.equal(
    compareWithBaseline({ media: 'music', subjectId: '9999', status: '听过' }, idx).status,
    'new'
  );

  // 标签顺序不同但集合一致，应判 unchanged
  assert.equal(
    compareWithBaseline({
      media: 'music',
      subjectId: '2001',
      status: '听过',
      myRating: '4',
      comment: '不错',
      markedAt: '2026-01-10',
      tags: ['日本', '后摇'],
      visibility: '',
    }, idx).status,
    'unchanged'
  );

  // 评分与简评改变，应准确报出 changedFields
  const changed = compareWithBaseline({
    media: 'music',
    subjectId: '2001',
    status: '听过',
    myRating: '5',
    comment: '太棒了',
    markedAt: '2026-01-10',
    tags: ['日本', '后摇'],
    visibility: '',
  }, idx);
  assert.equal(changed.status, 'changed');
  assert.deepEqual(changed.changedFields, ['myRating', 'comment']);
});

await test('compareWithBaseline 不会因列表页缺少日记正文误判为变更', () => {
  const idx = buildBaselineIndex([
    {
      media: 'note',
      subjectId: '555',
      title: '一篇日记',
      publishedAt: '2025-12-01 10:00:00',
      bodyMarkdown: '这是完整的日记正文',
    },
  ]);
  const cmp = compareWithBaseline({
    media: 'note',
    subjectId: '555',
    title: '一篇日记',
    publishedAt: '',
    bodyMarkdown: '',
  }, idx);
  assert.equal(cmp.status, 'unchanged');
});

await test('decideIncrementalStop 整页未变化时触发早停，含新增或变更时清零', () => {
  const idx = buildBaselineIndex([
    { media: 'book', subjectId: '1', status: '读过', myRating: '5', comment: 'A', markedAt: '2026-01-01' },
    { media: 'book', subjectId: '2', status: '读过', myRating: '4', comment: 'B', markedAt: '2026-01-02' },
  ]);

  // 有新增 → 不停
  const d1 = decideIncrementalStop({
    pageItems: [
      { media: 'book', subjectId: '3', status: '读过', myRating: '5', comment: 'New', markedAt: '2026-02-01' },
      { media: 'book', subjectId: '1', status: '读过', myRating: '5', comment: 'A', markedAt: '2026-01-01' },
    ],
    baselineIndex: idx,
    consecutiveUnchangedPages: 0,
    requiredUnchangedPages: 1,
  });
  assert.equal(d1.stop, false);
  assert.equal(d1.stats.fresh, 1);
  assert.equal(d1.stats.unchanged, 1);

  // 整页未变化 → 早停
  const d2 = decideIncrementalStop({
    pageItems: [
      { media: 'book', subjectId: '1', status: '读过', myRating: '5', comment: 'A', markedAt: '2026-01-01' },
      { media: 'book', subjectId: '2', status: '读过', myRating: '4', comment: 'B', markedAt: '2026-01-02' },
    ],
    baselineIndex: idx,
    consecutiveUnchangedPages: 0,
    requiredUnchangedPages: 1,
  });
  assert.equal(d2.stop, true);
  assert.equal(d2.consecutiveUnchangedPages, 1);

  // 要求连续 2 页未变化时，第 1 页仅累计 streak
  const d3 = decideIncrementalStop({
    pageItems: [
      { media: 'book', subjectId: '1', status: '读过', myRating: '5', comment: 'A', markedAt: '2026-01-01' },
    ],
    baselineIndex: idx,
    consecutiveUnchangedPages: 0,
    requiredUnchangedPages: 2,
  });
  assert.equal(d3.stop, false);
  assert.equal(d3.consecutiveUnchangedPages, 1);
});

await test('mergeIncrementalItem 保留已完成详情页元数据并记录变更历史', () => {
  const baseline = {
    media: 'movie',
    subjectId: '777',
    title: '花样年华',
    status: '想看',
    myRating: '',
    comment: '',
    markedAt: '2024-05-01',
    director: '王家卫',
    imdb: 'tt0118694',
    summary: '1962年的香港...',
    fetchStatus: 'completed',
  };
  const incoming = {
    media: 'movie',
    subjectId: '777',
    title: '花样年华',
    status: '看过',
    myRating: '5',
    comment: '神作',
    markedAt: '2026-12-20',
    director: '',
    imdb: '',
    summary: '',
    fetchStatus: 'pending',
  };
  const res = mergeIncrementalItem(baseline, incoming, { now: '2026-12-28T12:00:00Z' });
  assert.equal(res.status, 'changed');
  assert.equal(res.item.status, '看过');
  assert.equal(res.item.myRating, '5');
  assert.equal(res.item.comment, '神作');
  // 详情页字段必须完整保留，fetchStatus 保持 completed
  assert.equal(res.item.director, '王家卫');
  assert.equal(res.item.imdb, 'tt0118694');
  assert.equal(res.item.summary, '1962年的香港...');
  assert.equal(res.item.fetchStatus, 'completed');
  // 变更历史记录完整
  assert.equal(res.item.history.length, 1);
  assert.deepEqual(res.item.history[0].changedFields, ['status', 'myRating', 'comment', 'markedAt']);
  assert.equal(res.item.history[0].previous.status, '想看');
});

await test('mergeBaselineItems 融合新增/变更/未变与未翻到的基线旧条目', () => {
  const idx = buildBaselineIndex([
    { media: 'book', subjectId: '1', status: '读过', myRating: '4', comment: 'old', markedAt: '2026-01-01', fetchStatus: 'completed', summary: 'S1' },
    { media: 'book', subjectId: '2', status: '读过', myRating: '5', comment: 'keep', markedAt: '2025-01-01', fetchStatus: 'completed', summary: 'S2' },
  ]);
  const res = mergeBaselineItems([
    { media: 'book', subjectId: '3', status: '读过', myRating: '5', comment: 'new', markedAt: '2026-12-01', fetchStatus: 'pending' },
    { media: 'book', subjectId: '1', status: '读过', myRating: '5', comment: 'updated', markedAt: '2026-01-01', fetchStatus: 'pending' },
  ], idx, { now: '2026-12-28T12:00:00Z' });

  assert.equal(res.stats.added, 1);
  assert.equal(res.stats.updated, 1);
  assert.equal(res.stats.unchanged, 0);
  assert.equal(res.stats.carriedOver, 1);
  assert.equal(res.stats.total, 3);
  const b2 = res.items.find((x) => x.subjectId === '2');
  assert.equal(b2.summary, 'S2');
});

await test('兼容旧版斜杠 markedAt 格式，不误判变更且不破坏早停', () => {
  const idx = buildBaselineIndex([
    { media: 'book', subjectId: '88', status: '读过', myRating: '5', comment: '好书', markedAt: '2026/1/5' },
  ]);
  const cmp = compareWithBaseline(
    { media: 'book', subjectId: '88', status: '读过', myRating: '5', comment: '好书', markedAt: '2026-01-05' },
    idx
  );
  assert.equal(cmp.status, 'unchanged');
});

await test('mergeIncrementalItem 重复合并同一变更不产生重复 history 快照', () => {
  const baseline = {
    media: 'music',
    subjectId: '301',
    status: '听过',
    myRating: '4',
    comment: 'old',
    markedAt: '2026-01-01',
    tags: [],
    visibility: '',
    fetchStatus: 'completed',
    summary: 'Album info',
  };
  const incoming = {
    media: 'music',
    subjectId: '301',
    status: '听过',
    myRating: '4',
    comment: 'old',
    markedAt: '2026-01-01',
    tags: ['后摇'],
    visibility: 'private',
    fetchStatus: 'pending',
  };
  const r1 = mergeIncrementalItem(baseline, incoming, { now: '2026-12-28T13:00:00Z' });
  assert.equal(r1.status, 'changed');
  assert.deepEqual(r1.changedFields, ['tags', 'visibility']);
  assert.equal(r1.item.summary, 'Album info');
  assert.equal(r1.item.fetchStatus, 'completed');
  assert.equal(r1.item.history.length, 1);

  // 模拟重翻页再次用相同 incoming 合并带 history 的 baseline
  const baselineWithHistory = Object.assign({}, baseline, { history: r1.item.history });
  const r2 = mergeIncrementalItem(baselineWithHistory, incoming, { now: '2026-12-28T13:05:00Z' });
  assert.equal(r2.item.history.length, 1);
});

console.log(`\n===== 增量备份与早停策略测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
