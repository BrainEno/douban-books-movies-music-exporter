// Round 2 单元测试：进度条时钟、分阶段胶囊聚合与完成摘要卡数据构造
import assert from 'node:assert/strict';
import {
  formatDurationClock,
  formatFileSize,
  summarizeBackupStages,
  buildCompletionSummaryData,
} from './src/progress-ui.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${err.stack || err.message}`);
  }
}

console.log('\n===== test_progress_ui.mjs =====');

await test('formatDurationClock 正确格式化秒/分/小时与边界值', () => {
  assert.equal(formatDurationClock(0), '00:00');
  assert.equal(formatDurationClock(-500), '00:00');
  assert.equal(formatDurationClock(NaN), '00:00');
  assert.equal(formatDurationClock(5400), '00:05');
  assert.equal(formatDurationClock(84000), '01:24');
  assert.equal(formatDurationClock(3900000), '1h 05m');
});

await test('formatFileSize 正确格式化 B / KB / MB', () => {
  assert.equal(formatFileSize(0), '0 B');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(1024), '1 KB');
  assert.equal(formatFileSize(25600), '25 KB');
  assert.equal(formatFileSize(2 * 1024 * 1024 + 512 * 1024), '2.5 MB');
});

await test('summarizeBackupStages 将 11 个任务聚合为 5 个媒体阶段并计算百分比', () => {
  const tasks = [
    { key: 'book-collect', media: 'book', status: 'done', items: 20, pages: 2 },
    { key: 'book-wish', media: 'book', status: 'done', items: 10, pages: 1 },
    { key: 'book-do', media: 'book', status: 'skipped', items: 0, pages: 0 },
    { key: 'movie-collect', media: 'movie', status: 'running', items: 15, pages: 1 },
    { key: 'movie-wish', media: 'movie', status: 'pending', items: 0, pages: 0 },
    { key: 'music-collect', media: 'music', status: 'failed', items: 0, pages: 0 },
    { key: 'note', media: 'note', status: 'pending', items: 0, pages: 0 },
    { key: 'broadcast', media: 'broadcast', status: 'skipped', items: 0, pages: 0 },
  ];
  const res = summarizeBackupStages(tasks);
  assert.equal(res.activeTasks, 6);
  assert.equal(res.settledTasks, 3); // 2 book done + 1 music failed
  assert.equal(res.percent, 50);

  const byKey = Object.fromEntries(res.stages.map((s) => [s.key, s]));
  assert.equal(byKey.book.state, 'done');
  assert.equal(byKey.book.items, 30);
  assert.equal(byKey.movie.state, 'running');
  assert.equal(byKey.music.state, 'failed');
  assert.equal(byKey.note.state, 'pending');
  assert.equal(byKey.broadcast.state, 'skipped');
});

await test('summarizeBackupStages 区分 partial 与 failed', () => {
  const tasks = [
    { key: 'music-collect', media: 'music', status: 'done', items: 5, pages: 1 },
    { key: 'music-wish', media: 'music', status: 'failed', items: 0, pages: 0 },
  ];
  const res = summarizeBackupStages(tasks);
  const music = res.stages.find((s) => s.key === 'music');
  assert.equal(music.state, 'partial');
  assert.equal(res.percent, 100);
});

await test('buildCompletionSummaryData 产出结构化摘要与多表 Excel 标记', () => {
  const summary = buildCompletionSummaryData({
    items: new Array(42).fill({}),
    manifestTotals: { books: 12, movies: 15, notes: 10, broadcasts: 5, music: 0 },
    zipBytes: 153600,
    fileCount: 18,
    durationMs: 65000,
    incomplete: false,
    hasMultiSheetXlsx: true,
    warnings: [],
  });
  assert.equal(summary.incomplete, false);
  assert.equal(summary.statusLabel, '备份完成');
  assert.equal(summary.totalItems, 42);
  assert.equal(summary.elapsedLabel, '01:05');
  assert.equal(summary.sizeLabel, '150 KB');
  assert.equal(summary.hasMultiSheetXlsx, true);
  assert.deepEqual(
    summary.categories.map((c) => `${c.label}:${c.count}`),
    ['书籍:12', '电影:15', '日记:10', '广播:5'],
  );
});

await test('buildCompletionSummaryData 在部分完成时标记可续传并提取失败与警告明细', () => {
  const summary = buildCompletionSummaryData({
    items: new Array(10).fill({}),
    manifestTotals: { books: 10 },
    zipBytes: 20480,
    fileCount: 4,
    durationMs: 12000,
    incomplete: true,
    hasMultiSheetXlsx: false,
    warnings: ['音乐抓取失败'],
    tasks: [
      { key: 'book-collect', label: '书籍·读过', status: 'done' },
      { key: 'music-collect', label: '音乐·听过', status: 'failed', error: 'HTTP 403' },
      { key: 'broadcast', label: '广播', status: 'partial', stoppedBy: '页数上限' },
    ],
  });
  assert.equal(summary.incomplete, true);
  assert.equal(summary.statusLabel, '部分完成（可断点续传）');
  assert.equal(summary.warningCount, 1);
  assert.equal(summary.hasMultiSheetXlsx, false);
  assert.equal(summary.issueDetails.length, 3);
  assert.ok(summary.issueDetails.includes('音乐·听过：HTTP 403'));
  assert.ok(summary.issueDetails.includes('广播：页数上限'));
  assert.ok(summary.issueDetails.includes('音乐抓取失败'));
});

console.log(`\n===== test_progress_ui 结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
