// ============================================================
// 一键全量备份的纯逻辑层单测（src/backup-plan.mjs）
//
// 这一层是"备份"这个词的全部承诺：
//   1. 任务表覆盖得全（11 项：3 类媒体 × 3 档收藏状态 + 日记 + 广播，且顺序确定）；
//   2. 翻页游标不会转圈（自指/回访/上限三种停法都要有账）；
//   3. 单任务失败必须被隔离并如实写进清单 —— incomplete 位为真时，
//      用户看到的必须是"部分完成"，而不是一个看起来很像全量的 zip；
//   4. 包内布局稳定（ASCII 目录、重名报错、清单自身体积不自相矛盾）。
// 网络与 DOM 在装配层，由 test_e2e.mjs 用真实 bundle 驱动。
// ============================================================

import assert from 'node:assert/strict';
import {
  BACKUP_TASKS,
  backupIncludeFromStatuses,
  backupTasksByMedia,
  BACKUP_GROUP_DIRS,
  BACKUP_MAX_PAGES_PER_TASK,
  BACKUP_MAX_ITEMS_PER_TASK,
  buildBackupTasks,
  buildBackupTaskUrl,
  nextBackupPage,
  recordBackupPage,
  backupTaskOutcome,
  settleBackupTask,
  isBackupPlanSettled,
  backupProgress,
  buildBackupManifest,
  buildBackupReadme,
  attachManifestFiles,
  assembleBackupEntries,
  stabilizeManifestFiles,
  backupEntriesFromDownloads,
  backupTaskDefinitions,
  defaultBackupInclude,
  restoreBackupTasks,
  parseArchiveKey,
  archiveTypeLabel,
  describeArchives,
  archiveRowSummary,
  buildBackupCountAudit,
  describeFieldAudit,
  describeBackupPlan,
  scopeLabelMap,
  detailOnlyShortLabels,
} from './src/backup-plan.mjs';
import { utf8Bytes } from './src/zip-builder.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${String(error.message).split('\n')[0]}`);
  }
}
const byteLen = (data) => (data instanceof Uint8Array ? data.length : utf8Bytes(String(data ?? '')).length);

console.log('\n--- A. 任务表：覆盖范围与顺序 ---');

await test('A.1 任务表覆盖 11 类内容（书影音各 3 个收藏状态 + 日记 + 广播）', () => {
  // 第 10 轮 §一：在读/在看/在听以前根本不存在，抓不到也就导不出。
  // 现在每类媒体三档状态各是一个独立任务（独立翻页、独立失败隔离）。
  const tasks = buildBackupTasks({ people: 'braineno' });
  assert.equal(tasks.length, 11);
  assert.deepEqual(
    tasks.map((t) => t.key),
    [
      BACKUP_TASKS.BOOK_WISH,
      BACKUP_TASKS.BOOK_DO,
      BACKUP_TASKS.BOOK_COLLECT,
      BACKUP_TASKS.MOVIE_WISH,
      BACKUP_TASKS.MOVIE_DO,
      BACKUP_TASKS.MOVIE_COLLECT,
      BACKUP_TASKS.MUSIC_WISH,
      BACKUP_TASKS.MUSIC_DO,
      BACKUP_TASKS.MUSIC_COLLECT,
      BACKUP_TASKS.NOTES,
      BACKUP_TASKS.BROADCASTS,
    ]
  );
});

await test('A.2 每个任务都带 host/path/kind/media/mode（装配层不再自己猜）', () => {
  const tasks = buildBackupTasks({ people: 'x' });
  for (const t of tasks) {
    assert.ok(t.host.endsWith('douban.com'), `${t.key} host`);
    assert.ok(t.path && t.label && t.kind && t.media && t.mode, `${t.key} 字段齐全`);
    assert.equal(t.status, 'pending');
    assert.equal(t.pages, 0);
    assert.equal(t.items, 0);
    assert.equal(t.failedPages, 0);
  }
  assert.deepEqual(
    tasks.filter((t) => t.kind === 'subject').map((t) => t.media),
    ['book', 'book', 'book', 'movie', 'movie', 'movie', 'music', 'music', 'music']
  );
  // 状态三元组齐全，且 statusCode/label 是 UI 与清单唯一的取值来源（不再各处写死中文）
  for (const t of tasks.filter((x) => x.kind === 'subject')) {
    assert.ok(['wish', 'do', 'collect'].includes(t.statusCode), `${t.key} statusCode`);
    assert.ok(t.statusLabel && t.label.includes(t.statusLabel), `${t.key} label 要带上状态词：${t.label}`);
  }
  assert.deepEqual(
    tasks.filter((t) => t.media === 'book').map((t) => t.statusLabel),
    ['想读', '在读', '读过']
  );
});

await test('A.3 缺 people 直接报错：宁可不跑也不要抓出一个匿名空包', () => {
  assert.throws(() => buildBackupTasks({ people: '' }), /people/);
  assert.throws(() => buildBackupTasks({}), /people/);
});

await test('A.4 include=false 剔除任务；only 用于单独重试某几类', () => {
  const minus = buildBackupTasks({ people: 'x', include: { [BACKUP_TASKS.MOVIE_WISH]: false } });
  assert.equal(minus.length, 10);
  assert.ok(!minus.some((t) => t.key === BACKUP_TASKS.MOVIE_WISH));
  const only = buildBackupTasks({ people: 'x', only: [BACKUP_TASKS.NOTES, BACKUP_TASKS.BROADCASTS] });
  assert.deepEqual(only.map((t) => t.key), [BACKUP_TASKS.NOTES, BACKUP_TASKS.BROADCASTS]);
  // only 为空数组等于没限定（否则一次误传会让整轮备份一个任务都不跑）
  assert.equal(buildBackupTasks({ people: 'x', only: [] }).length, 11);
  // 只勾某一档状态：其余两档不能留下任务（否则"只想备份想读"仍然会去抓在读/读过）
  const onlyWish = buildBackupTasks({
    people: 'x',
    include: backupIncludeFromStatuses({ book: ['wish'], movie: ['collect'], music: ['do'] }).include,
  });
  assert.deepEqual(
    onlyWish.filter((t) => t.kind === 'subject').map((t) => t.key),
    ['book-wish', 'music-do', 'movie-collect'].sort(),
    undefined,
    JSON.stringify(onlyWish.map((t) => t.key))
  );
});

await test('A.5 任务表是深一层的新对象：改一份不污染下一份', () => {
  const a = buildBackupTasks({ people: 'x' });
  a[0].status = 'done';
  a[0].items = 99;
  const b = buildBackupTasks({ people: 'x' });
  assert.equal(b[0].status, 'pending');
  assert.equal(b[0].items, 0);
});

await test('A.6 类别目录名覆盖所有任务的 media（备份包不许有没名字的类别）', () => {
  const dirs = new Set(BACKUP_GROUP_DIRS.map(([media]) => media));
  for (const def of backupTaskDefinitions()) {
    assert.ok(dirs.has(def.media), `${def.media} 缺目录映射`);
  }
  // ASCII：zip 内非 ASCII 路径在部分解压工具/老版 Windows 上会乱码
  for (const [, dir] of BACKUP_GROUP_DIRS) assert.match(dir, /^[a-z]+$/);
});

console.log('\n--- B. 任务 URL ---');

await test('B.1 书影音首页带豆瓣自己的排序/视图参数（与手工导出同构）', () => {
  const subjectTasks = buildBackupTasks({ people: 'x' }).filter((t) => t.kind === 'subject');
  assert.equal(subjectTasks.length, 9, '三媒体 × 三状态');
  for (const task of subjectTasks) {
    const url = new URL(buildBackupTaskUrl(task, 'x', 0));
    assert.equal(url.origin, `https://${task.host}`, `${task.key} 站点`);
    // 状态就是路径：/wish、/do、/collect —— 过滤发生在抓取入口，不是抓完再筛
    assert.equal(url.pathname, `/people/x/${task.statusCode}`, `${task.key} 路径要用豆瓣自己的状态名`);
  }
  const task = subjectTasks.find((t) => t.key === BACKUP_TASKS.BOOK_COLLECT);
  const url = new URL(buildBackupTaskUrl(task, 'x', 0));
  assert.equal(url.origin, 'https://book.douban.com');
  assert.equal(url.pathname, '/people/x/collect');
  assert.equal(url.searchParams.get('start'), '0');
  assert.equal(url.searchParams.get('sort'), 'time');
  assert.equal(url.searchParams.get('rating'), 'all');
  assert.equal(url.searchParams.get('filter'), 'all');
  assert.equal(url.searchParams.get('mode'), 'list');
});

await test('B.2 翻页只推进 start，其余参数保持不变（少带一个参数等于换了一页口径）', () => {
  for (const index of [0, 1, 2, 3, 4, 5]) {
    const task = buildBackupTasks({ people: 'x' })[index];
    const url = new URL(buildBackupTaskUrl(task, 'x', 100));
    assert.equal(url.searchParams.get('start'), '100', `${task.key} start`);
    assert.equal(url.searchParams.get('sort'), 'time', `${task.key} sort`);
    assert.ok(url.pathname.endsWith(`/${task.statusCode}`), `${task.key} 翻页不能丢掉状态路径：${url.pathname}`);
  }
  assert.equal(new URL(buildBackupTaskUrl(buildBackupTasks({ people: 'x' })[5], 'x', 100)).host, 'movie.douban.com');
});

await test('B.3 日记/广播走 www.douban.com，且不被塞进书影音的视图参数', () => {
  const [notes, broadcasts] = buildBackupTasks({ people: 'x' }).slice(9);
  const n = new URL(buildBackupTaskUrl(notes, 'x', 0));
  const b = new URL(buildBackupTaskUrl(broadcasts, 'x', 0));
  assert.equal(n.pathname, '/people/x/notes');
  assert.equal(b.pathname, '/people/x/statuses');
  assert.equal(n.searchParams.get('sort'), null);
  assert.equal(b.searchParams.get('mode'), null);
});

await test('B.4 用户名里的特殊字符被编码（中文 ID / 空格不能拼出坏 URL）', () => {
  const task = buildBackupTasks({ people: '张三 p' })[0];
  const raw = buildBackupTaskUrl(task, '张三 p', 0);
  assert.ok(!raw.includes(' '), `URL 里不能有空格：${raw}`);
  const url = new URL(raw);
  assert.ok(decodeURIComponent(url.pathname).includes('张三 p'));
});

await test('B.5 任务 URL 不夹带本脚本的 dexport 标记（我们抓的是豆瓣原生页）', () => {
  for (const t of buildBackupTasks({ people: 'x' })) {
    const url = buildBackupTaskUrl(t, 'x', 0);
    assert.ok(!/dexport|export_mode|source_id/.test(url), url);
  }
});

console.log('\n--- C. 翻页游标与死循环保护 ---');

function pageTask(over = {}) {
  return { key: 'book-collect', url: 'https://book.douban.com/people/x/collect?start=30', pages: 1, items: 30, ...over };
}

await test('C.1 没有下一页链接 = 正常到底（stop 且不带原因外的错误）', () => {
  const d = nextBackupPage({ task: pageTask(), nextHref: '', visitedUrls: [], totalItems: 30 });
  assert.equal(d.stop, true);
  assert.equal(d.next, null);
  assert.match(d.reason, /末页/);
});

await test('C.2 相对链接按任务当前页解析（豆瓣分页给的是 ?start=60 这种相对串）', () => {
  const d = nextBackupPage({ task: pageTask(), nextHref: '?start=60', visitedUrls: [], totalItems: 30 });
  assert.equal(d.stop, false);
  assert.equal(d.next, 'https://book.douban.com/people/x/collect?start=60');
});

await test('C.3 下一页指回本页必须停（豆瓣末页的 a.next 有时指回自己）', () => {
  const same = pageTask();
  const d = nextBackupPage({ task: same, nextHref: same.url, visitedUrls: [], totalItems: 30 });
  assert.equal(d.stop, true);
  assert.match(d.reason, /回指/);
});

await test('C.4 已访问过的 URL 不再抓（防 A→B→A 无限往返）', () => {
  const d = nextBackupPage({
    task: pageTask(),
    nextHref: 'https://book.douban.com/people/x/collect?start=0',
    visitedUrls: ['https://book.douban.com/people/x/collect?start=0'],
    totalItems: 30,
  });
  assert.equal(d.stop, true);
  assert.match(d.reason, /访问过/);
});

await test('C.5 无法解析的下一页链接被停下而不是抛错', () => {
  const d = nextBackupPage({ task: pageTask(), nextHref: 'javascript:void(0)', visitedUrls: [], totalItems: 1 });
  // javascript: 伪链接能 new URL 成功，但换不了域 → 靠后续 visited 保护；这里测真正不可解析的串
  assert.ok(d.stop === true || d.next);
  const bad = nextBackupPage({ task: { ...pageTask(), url: 'not a url' }, nextHref: 'x?start=1', visitedUrls: [], totalItems: 1 });
  assert.equal(bad.stop, true);
  assert.match(bad.reason, /无法解析/);
});

await test('C.6 页数上限：触顶即停并说明（清单要能交代"没备完"）', () => {
  const d = nextBackupPage({
    task: pageTask({ pages: BACKUP_MAX_PAGES_PER_TASK }),
    nextHref: '?start=9999',
    visitedUrls: [],
    totalItems: 10,
  });
  assert.equal(d.stop, true);
  assert.match(d.reason, new RegExp(String(BACKUP_MAX_PAGES_PER_TASK)));
});

await test('C.7 条数上限同样刹车，且优先级在"有没有下一页链接"之前', () => {
  const d = nextBackupPage({
    task: pageTask({ items: BACKUP_MAX_ITEMS_PER_TASK }),
    nextHref: '',
    visitedUrls: [],
    totalItems: BACKUP_MAX_ITEMS_PER_TASK,
  });
  assert.equal(d.stop, true);
  assert.match(d.reason, /条数上限/);
});

await test('C.8 下一页指向别的站点：必须停下（跨域跟随分页 = 把别人的域名当成我的第 2 页）', () => {
  const d = nextBackupPage({
    task: pageTask(),
    nextHref: 'https://www.douban.com/people/braineno/book-collect?start=60',
    visitedUrls: [],
    totalItems: 30,
  });
  assert.equal(d.stop, true);
  assert.match(d.reason, /其它站点/);
});

await test('C.9 下一页指向别的用户：必须停下（备份的是"我的"资料）', () => {
  const d = nextBackupPage({
    task: { ...pageTask(), url: 'https://www.douban.com/people/braineno/statuses?start=0' },
    nextHref: 'https://www.douban.com/people/test/statuses?start=30',
    visitedUrls: [],
    totalItems: 9,
  });
  assert.equal(d.stop, true);
  assert.match(d.reason, /其它用户/);
  // 同一用户、只是参数变化 → 正常放行
  const ok = nextBackupPage({
    task: { ...pageTask(), url: 'https://www.douban.com/people/braineno/statuses?start=0' },
    nextHref: 'https://www.douban.com/people/braineno/statuses?start=30',
    visitedUrls: [],
    totalItems: 9,
  });
  assert.equal(ok.stop, false);
});

console.log('\n--- D. 记账 ---');

await test('D.1 每页累加 pages/items/added/duplicates', () => {
  const t = buildBackupTasks({ people: 'x' })[0];
  recordBackupPage(t, { url: 'u1', items: [1, 2, 3], added: 3, duplicates: 0 });
  recordBackupPage(t, { url: 'u2', items: [4, 5], added: 1, duplicates: 1 });
  assert.equal(t.pages, 2);
  assert.equal(t.items, 5);
  assert.equal(t.added, 4);
  assert.equal(t.duplicates, 1);
  assert.equal(t.url, 'u2');
  assert.equal(t.failedPages, 0);
});

await test('D.2 失败页计入 failedPages 并留下错误文本', () => {
  const t = buildBackupTasks({ people: 'x' })[0];
  recordBackupPage(t, { url: 'u1', items: [], error: 'HTTP 403' });
  assert.equal(t.failedPages, 1);
  assert.equal(t.error, 'HTTP 403');
  assert.equal(t.items, 0);
});

await test('D.3 items 非数组时按 0 计（不能让 undefined 变成 NaN 传染整张表）', () => {
  const t = buildBackupTasks({ people: 'x' })[0];
  recordBackupPage(t, { url: 'u', items: undefined });
  recordBackupPage(t, { url: 'u', items: null });
  assert.equal(t.items, 0);
  assert.equal(t.pages, 2);
});

await test('D.4 记账不覆盖已有 URL（传空 url 时保持上一页的值）', () => {
  const t = buildBackupTasks({ people: 'x' })[0];
  const first = t.url;
  recordBackupPage(t, { url: '', items: [1] });
  assert.equal(t.url, first);
});

console.log('\n--- E. 终态判定（唯一判定口） ---');

await test('E.1 一页没抓到且报错 = failed', () => {
  const t = { status: 'running', pages: 0, items: 0, failedPages: 0, error: 'HTTP 500' };
  assert.equal(backupTaskOutcome(t), 'failed');
});

await test('E.2 一页没抓到也没报错 = pending（还没开始 ≠ 失败）', () => {
  assert.equal(backupTaskOutcome({ status: 'pending', pages: 0, items: 0 }), 'pending');
});

await test('E.2b 每页都失败且一条没抓到 = failed，不能粉饰成 partial', () => {
  // 判成 partial 的实际后果：清单写"部分完成"，用户以为包里有这一类的残料，其实一个条目都没有
  assert.equal(backupTaskOutcome({ status: 'running', pages: 1, items: 0, failedPages: 1, error: 'HTTP 404' }), 'failed');
  assert.equal(backupTaskOutcome({ status: 'running', pages: 3, items: 0, failedPages: 3, error: 'timeout' }), 'failed');
  // 抓到过东西就不算 failed：有 1 条也是"部分完成"
  assert.equal(backupTaskOutcome({ status: 'running', pages: 3, items: 1, failedPages: 2, error: 'timeout' }), 'partial');
});

await test('E.3 有数据但中间有失败页 = partial，不能算 done', () => {
  const t = { status: 'running', pages: 3, items: 60, failedPages: 1, error: 'timeout' };
  assert.equal(backupTaskOutcome(t), 'partial');
});

await test('E.4 抓到过数据且跑完 = done', () => {
  assert.equal(backupTaskOutcome({ status: 'running', pages: 2, items: 40, failedPages: 0 }), 'done');
});

await test('E.5 跑完但一条都没有 = failed（空类别要显式承认，不要伪装成"备份完成"）', () => {
  assert.equal(backupTaskOutcome({ status: 'running', pages: 1, items: 0, failedPages: 0 }), 'failed');
});

await test('E.6 触到页数上限 = partial', () => {
  assert.equal(backupTaskOutcome({ status: 'running', pages: BACKUP_MAX_PAGES_PER_TASK, items: 10, failedPages: 0 }), 'partial');
});

await test('E.7 skipped 优先于一切计数', () => {
  assert.equal(backupTaskOutcome({ status: 'skipped', pages: 5, items: 100 }), 'skipped');
});

await test('E.8 settleBackupTask 写回状态并盖完成时间（重复调用不刷新时间）', () => {
  const t = { status: 'running', pages: 1, items: 9, failedPages: 0 };
  settleBackupTask(t);
  assert.equal(t.status, 'done');
  const stamp = t.finishedAt;
  assert.ok(stamp);
  t.finishedAt = 'fixed';
  settleBackupTask(t);
  assert.equal(t.finishedAt, 'fixed');
});

await test('E.9 isBackupPlanSettled：running/pending 视为未走完', () => {
  assert.equal(isBackupPlanSettled([{ status: 'done' }, { status: 'skipped' }]), true);
  assert.equal(isBackupPlanSettled([{ status: 'done' }, { status: 'running' }]), false);
  assert.equal(isBackupPlanSettled([]), true);
});

console.log('\n--- F. 进度文案 ---');

await test('F.1 进度包含任务数/条目/页数', () => {
  const tasks = buildBackupTasks({ people: 'x' }).slice(0, 3);
  tasks[0].status = 'done';
  tasks[0].pages = 2;
  tasks[0].items = 50;
  tasks[1].status = 'running';
  tasks[1].pages = 1;
  tasks[1].items = 25;
  tasks[2].status = 'pending';
  const line = backupProgress(tasks);
  assert.match(line, /任务 1\/3/);
  assert.match(line, /条目 75/);
  assert.match(line, /页 3/);
  assert.match(line, /正在抓：/);
});

await test('F.2 异常任务单独报数并指向 MANIFEST（不在进度里糊弄）', () => {
  const tasks = [{ status: 'failed', label: 'x', pages: 0, items: 0 }, { status: 'partial', label: 'y', pages: 1, items: 5 }];
  const line = backupProgress(tasks);
  assert.match(line, /异常任务 2/);
  assert.match(line, /MANIFEST/);
});

await test('F.3 时间范围跳过的条数会出现在进度里', () => {
  const line = backupProgress([{ status: 'done', label: 'x', pages: 1, items: 1 }], { skippedByFilter: 7 });
  assert.match(line, /跳过 7/);
  assert.equal(backupProgress([{ status: 'done', label: 'x', pages: 1, items: 1 }], { skippedByFilter: 0 }).includes('跳过'), false);
});

console.log('\n--- G. 备份清单 MANIFEST ---');

function sampleTasks() {
  return buildBackupTasks({ people: 'braineno' }).slice(0, 3).map((t, i) => ({
    ...t,
    status: ['done', 'partial', 'failed'][i],
    pages: [2, 1, 1][i],
    items: [40, 12, 0][i],
    added: [40, 12, 0][i],
    duplicates: [0, 3, 0][i],
    failedPages: [0, 1, 1][i],
    stoppedBy: ['', '达到上限', ''][i],
    error: ['', 'timeout', 'HTTP 403'][i],
  }));
}

await test('G.1 清单身份字段：kind / manifestVersion / 来源 / 版本 / 时间范围', () => {
  const m = buildBackupManifest({
    tasks: sampleTasks(),
    items: [],
    version: '2.1.0',
    source: 'braineno',
    filterLabel: '2024 年',
  });
  assert.equal(m.kind, 'douban-personal-export');
  assert.equal(m.manifestVersion, 1);
  assert.equal(m.scriptVersion, '2.1.0');
  assert.equal(m.source, 'braineno');
  assert.equal(m.timeRange, '2024 年');
  assert.ok(!Number.isNaN(Date.parse(m.createdAt)));
});

await test('G.2 totals.byMedia 与 byDir 同时给出（清单要和 zip 目录对得上）', () => {
  const items = [
    { media: 'book' },
    { media: 'book' },
    { mediaType: 'movie' },
    { media: 'note' },
    { media: 'broadcast' },
  ];
  const m = buildBackupManifest({ tasks: sampleTasks(), items, countsByDir: { books: 2, movies: 1, notes: 1, broadcasts: 1 } });
  assert.deepEqual(m.totals.byMedia, { book: 2, movie: 1, note: 1, broadcast: 1 });
  assert.deepEqual(m.totals.byDir, { books: 2, movies: 1, notes: 1, broadcasts: 1 });
  assert.equal(m.totals.items, 5);
});

await test('G.3 incomplete：任一任务 partial/failed/skipped 或有失败条目都为真', () => {
  assert.equal(buildBackupManifest({ tasks: sampleTasks(), items: [] }).incomplete, true);
  assert.equal(
    buildBackupManifest({ tasks: [{ status: 'done', pages: 1, items: 3 }], items: [{ media: 'book' }] }).incomplete,
    false
  );
  assert.equal(
    buildBackupManifest({ tasks: [{ status: 'done', pages: 1, items: 3 }], items: [{ media: 'book', fetchStatus: 'failed' }] }).incomplete,
    true
  );
  assert.equal(
    buildBackupManifest({ tasks: [{ status: 'skipped', pages: 0, items: 0 }], items: [] }).incomplete,
    true
  );
});

await test('G.4 fetchFailed / undated 计数如实（详情页抓不到不能算备份完好）', () => {
  const items = [
    { media: 'book', fetchStatus: 'failed' },
    { media: 'book', fetchStatus: 'completed' },
    { media: 'note' },
    { media: 'broadcast', publishedAt: '2024-01-01' },
    { media: 'broadcast' },
  ];
  const m = buildBackupManifest({ tasks: [], items });
  assert.equal(m.totals.fetchFailed, 1);
  assert.equal(m.totals.undated, 2);
});

await test('G.5 任务行是完整快照（含 url/计数/停止原因/时间戳）', () => {
  const m = buildBackupManifest({ tasks: sampleTasks(), items: [] });
  assert.equal(m.tasks.length, 3);
  const row = m.tasks[1];
  assert.equal(row.status, 'partial');
  // 清单行要能自证"这一行是哪个收藏状态"：只有 mode=do 而没状态词，半年后没人知道它是什么
  assert.ok('statusCode' in row && 'statusLabel' in row, JSON.stringify(Object.keys(row)));
  assert.equal(row.pages, 1);
  assert.equal(row.duplicates, 3);
  assert.equal(row.failedPages, 1);
  assert.equal(row.stoppedBy, '达到上限');
  assert.equal(row.error, 'timeout');
  assert.ok(row.url.startsWith('https://book.douban.com/'));
  assert.equal(row.media, 'book', '清单行要自带 media，核对目录时不用去猜 key 的含义');
  assert.equal(row.mode, row.statusCode, 'mode 与收藏状态码同源（读过/在读/想读是三个不同的集合，混了就分不清）');
  assert.ok(['wish', 'do', 'collect'].includes(row.statusCode), `mode 必须是三档状态之一：${row.mode}`);
  assert.ok(row.statusLabel, '清单行要有中文状态词');
  // 清单里每一行必须能被拿去核对 zip 内容：少一个字段（尤其 failedPages）
  // 就等于"这份备份声称自己完整，但没人能验证"
  // 第 11 轮加的四位：runPages/runItems 是"本轮增量"，maxPages/maxItems 是当时生效的上限。
  // 没有它们，续跑第 N 次的清单只有累计值，用户分不清这次到底新抓了多少、
  // 也看不出"停在 120 页"是脚本的上限还是豆瓣真的到底了。
  assert.deepEqual(Object.keys(row).sort(), [
    'added', 'duplicates', 'error', 'failedPages', 'finishedAt', 'items', 'key', 'kind',
    'emptyConfirmed', 'label', 'media', 'mode', 'pages', 'startedAt', 'status', 'statusCode',
    'statusLabel', 'stoppedBy', 'url', 'runPages', 'runItems', 'maxPages', 'maxItems',
  ].sort());
  assert.equal(row.maxPages, 300, '上限要写进清单：核对"这一档为什么停"不该去读源码');
});

await test('G.6 warnings 原样进清单（中断原因/类别失败都要留痕）', () => {
  const m = buildBackupManifest({ tasks: [], items: [], errors: ['遇到登录验证', 'broadcasts 导出失败：x'] });
  assert.deepEqual(m.warnings, ['遇到登录验证', 'broadcasts 导出失败：x']);
  assert.deepEqual(buildBackupManifest({ tasks: [], items: [] }).warnings, []);
});

await test('G.7 清单不会把 items 对象本体写进去（体积与隐私：只留统计）', () => {
  const m = buildBackupManifest({ tasks: [], items: [{ media: 'book', title: '保密书名', body: 'x'.repeat(200) }] });
  const text = JSON.stringify(m);
  assert.equal(text.includes('保密书名'), false);
  assert.equal(text.includes('body'), false);
});

console.log('\n--- H. 包内布局 ---');

const fakeDownloads = {
  spreadsheet: { fileName: 'douban-book-full-20261213.csv', content: '标题,评分\n', mimeType: 'text/csv' },
  notion: { fileName: 'douban-book-full-20261213.notion.csv', content: 'Name\n', mimeType: 'text/csv' },
  xlsx: { fileName: 'douban-book-full-20261213.xlsx', content: new Uint8Array([80, 75, 3, 4]) },
  docx: { fileName: 'douban-book-full-20261213.docx', content: new Uint8Array([80, 75, 3, 4]) },
  json: { fileName: 'douban-book-full-20261213.json', content: '{"items":[]}' },
  obsidian: {
    files: [{ fileName: 'a.md', content: '# a\n' }],
    bundle: { fileName: 'douban-book-full-20261213.obsidian.zip', content: new Uint8Array([80, 75, 3, 4]) },
    count: 1,
  },
};

await test('H.1 五种单文件按类别目录落位（保留导出器给的原文件名）', () => {
  const names = backupEntriesFromDownloads(fakeDownloads, { base: 'bk/books' }).map((e) => e.name);
  assert.deepEqual(names, [
    'bk/books/tables/douban-book-full-20261213.csv',
    'bk/books/tables/douban-book-full-20261213.notion.csv',
    'bk/books/tables/douban-book-full-20261213.xlsx',
    'bk/books/documents/douban-book-full-20261213.docx',
    'bk/books/data/douban-book-full-20261213.json',
    'bk/books/markdown/douban-book-full-20261213.obsidian.zip',
  ]);
  // 套娃路径（bk/books/tables/bk/books.csv）是可读性事故，也是重名的来源
  assert.equal(names.some((n) => n.includes('/tables/bk/')), false);
});

await test('H.1b 缺 fileName 时用稳定的兜底名；带路径分隔符的名字被消毒', () => {
  const entries = backupEntriesFromDownloads({ spreadsheet: { content: 'a' }, json: { fileName: '../../etc/passwd', content: '{}' } }, { base: 'b' });
  assert.deepEqual(entries.map((e) => e.name), ['b/tables/spreadsheet.csv', 'b/data/passwd']);
});

await test('H.2 Obsidian 内层 zip 原样保留，不拆包重打', () => {
  const entries = backupEntriesFromDownloads(fakeDownloads, { base: 'bk/books' });
  const md = entries.filter((e) => e.name.includes('/markdown/'));
  assert.equal(md.length, 1);
  assert.match(md[0].name, /\.obsidian\.zip$/);
  assert.equal(md[0].kind, 'archive');
  assert.equal(md[0].data, fakeDownloads.obsidian.bundle.content);
});

await test('H.3 没选中的格式不生成空文件', () => {
  const entries = backupEntriesFromDownloads({ spreadsheet: fakeDownloads.spreadsheet }, { base: 'b' });
  assert.equal(entries.length, 1);
  assert.equal(backupEntriesFromDownloads({}, { base: 'b' }).length, 0);
  assert.equal(backupEntriesFromDownloads(null, { base: 'b' }).length, 0);
});

await test('H.4 无 bundle 时才展开成逐篇 md（老结构不至于丢文件）', () => {
  const entries = backupEntriesFromDownloads({ obsidian: { files: fakeDownloads.obsidian.files } }, { base: 'b/notes' });
  assert.deepEqual(entries.map((e) => e.name), ['b/notes/markdown/a.md']);
});

await test('H.5 装配：重名必须报错，且报的是那个名字', () => {
  assert.throws(
    () => assembleBackupEntries({ entries: [{ name: 'a.csv', data: 'x' }, { name: 'a.csv', data: 'y' }], manifest: { files: [] } }),
    /a\.csv/
  );
});

await test('H.6 装配：MANIFEST.json 与 README.txt 必定在包内', () => {
  const packed = assembleBackupEntries({
    entries: [{ name: 'bk/books/tables/bk/books.csv', data: '标题\n' }],
    manifest: { kind: 'douban-personal-export', files: [] },
    readmeText: 'hello',
  });
  const names = packed.files.map((f) => f.name);
  assert.ok(names.includes('MANIFEST.json'), names.join(','));
  assert.ok(names.includes('README.txt'));
  assert.equal(packed.files.find((f) => f.name === 'MANIFEST.json').kind, 'manifest');
});

await test('H.7 装配：data 为空/undefined 的条目被跳过（不给 zip 塞 0 字节幽灵）', () => {
  const packed = assembleBackupEntries({
    entries: [{ name: 'x.csv' }, { name: '', data: 'a' }, { name: 'ok.md', data: '' }],
    manifest: {},
  });
  assert.deepEqual(packed.files.map((f) => f.name).filter((n) => n !== 'MANIFEST.json'), ['ok.md']);
});

await test('H.8 manifestText 优先于 manifest 序列化（自身体积先算好再入包）', () => {
  const packed = assembleBackupEntries({ entries: [], manifest: { a: 1 }, manifestText: '{"pre":true}' });
  assert.equal(packed.files.find((f) => f.name === 'MANIFEST.json').data, '{"pre":true}');
});

await test('H.9 attachManifestFiles 记录真实字节数（文本按 UTF-8 计，不是字符数）', () => {
  const manifest = { files: [] };
  attachManifestFiles(manifest, [
    { name: 'a.csv', data: '中文标题\n' },
    { name: 'b.bin', data: new Uint8Array([1, 2, 3, 4, 5]) },
  ], byteLen);
  const a = manifest.files.find((f) => f.name === 'a.csv');
  assert.equal(a.bytes, utf8Bytes('中文标题\n').length);
  assert.ok(a.bytes > '中文标题\n'.length, 'UTF-8 中文比字符数长');
  assert.equal(manifest.files.find((f) => f.name === 'b.bin').bytes, 5);
});

console.log('\n--- I. 清单自身体积的不动点 ---');

await test('I.1 MANIFEST.json 声称的大小 == 实际序列化大小', () => {
  const manifest = buildBackupManifest({ tasks: sampleTasks(), items: [{ media: 'book' }], version: '2.1.0' });
  const listed = [
    { name: 'bk/books/tables/bk/books.csv', bytes: 4096, kind: 'csv' },
    { name: 'bk/books/data/bk/books.json', bytes: 102400, kind: 'json' },
    { name: 'README.txt', bytes: 512, kind: 'readme' },
  ];
  const out = stabilizeManifestFiles(manifest, listed, byteLen);
  assert.equal(out.stable, true);
  assert.equal(out.bytes, byteLen(out.text));
  const self = JSON.parse(out.text).files.find((f) => f.self);
  assert.equal(self.name, 'MANIFEST.json');
  assert.equal(self.bytes, out.bytes);
  assert.ok(out.passes <= 4, `轮数应个位数：${out.passes}`);
});

await test('I.2 文件列表按名字排序（同一份数据两次打包清单可 diff）', () => {
  const manifest = buildBackupManifest({ tasks: [], items: [] });
  const a = stabilizeManifestFiles(manifest, [
    { name: 'z.md', bytes: 1 },
    { name: 'a.md', bytes: 2 },
  ], byteLen).text;
  const b = stabilizeManifestFiles(buildBackupManifest({ tasks: [], items: [] }), [
    { name: 'a.md', bytes: 2 },
    { name: 'z.md', bytes: 1 },
  ], byteLen).text;
  assert.deepEqual(JSON.parse(a).files.map((f) => f.name), JSON.parse(b).files.map((f) => f.name));
  assert.deepEqual(JSON.parse(a).files.map((f) => f.name), ['a.md', 'z.md', 'MANIFEST.json']);
});

await test('I.3 自己那条不会被写两遍（即便调用方把它混进文件列表）', () => {
  const manifest = buildBackupManifest({ tasks: [], items: [] });
  const text = stabilizeManifestFiles(manifest, [
    { name: 'MANIFEST.json', bytes: 999999 },
    { name: 'a.md', bytes: 1 },
  ], byteLen).text;
  const files = JSON.parse(text).files;
  assert.equal(files.filter((f) => f.name === 'MANIFEST.json').length, 1);
  assert.ok(files.find((f) => f.self).bytes < 999999);
});

await test('I.4 不收敛时 stable=false（宁可承认不精确，也不给一个假装对的数）', () => {
  const manifest = buildBackupManifest({ tasks: [], items: [] });
  // 长度每次 +1 的假测量函数：不动点不存在
  let n = 0;
  const out = stabilizeManifestFiles(manifest, [{ name: 'a.md', bytes: 1 }], () => (n += 1), { maxPasses: 3 });
  assert.equal(out.stable, false);
  assert.equal(out.passes, 3);
});

console.log('\n--- J. README ---');

await test('J.1 不完整时在 README 顶部给出显式警告', () => {
  const manifest = buildBackupManifest({ tasks: sampleTasks(), items: [{ media: 'book' }] });
  const text = buildBackupReadme(manifest);
  assert.match(text, /不是完整的/);
  assert.match(text, /断点继续/);
  assert.match(text, /MANIFEST\.json/);
});

await test('J.2 完整时不吓人，且逐任务列出条数/页数', () => {
  const manifest = buildBackupManifest({ tasks: [{ key: 'notes', label: '日记', status: 'done', pages: 4, items: 88 }], items: [] });
  const text = buildBackupReadme(manifest);
  assert.equal(/不是完整的/.test(text), false);
  assert.match(text, /日记：done（88 条 \/ 4 页）/);
});

await test('J.3 目录结构来自实际文件清单，不写死', () => {
  const manifest = buildBackupManifest({ tasks: [], items: [] });
  stabilizeManifestFiles(manifest, [
    { name: 'bk/books/tables/bk/books.csv', bytes: 10, kind: 'csv' },
    { name: 'bk/notes/data/bk/notes.json', bytes: 10, kind: 'json' },
  ], byteLen);
  const text = buildBackupReadme(manifest);
  assert.match(text, /  bk\/books\/tables\//);
  assert.match(text, /  bk\/notes\/data\//);
  assert.match(text, /  bk\//);
});

await test('J.4 抓取失败原因会写进 README（用户不必解压就能知道缺了什么）', () => {
  const manifest = buildBackupManifest({ tasks: sampleTasks(), items: [], errors: ['遇到登录验证'] });
  const text = buildBackupReadme(manifest);
  assert.match(text, /HTTP 403|遇到登录验证/);
});

await test('D.6 某一档本来就是空的：done + items 0，不能谎报失败（第 10 轮 §五）', () => {
  const empty = { key: 'music-do', status: 'running', pages: 1, items: 0, failedPages: 0, error: '', emptyConfirmed: true };
  assert.equal(backupTaskOutcome(empty), 'done');
  const settled = settleBackupTask({ ...empty });
  assert.equal(settled.status, 'done');
  assert.equal(settled.items, 0, '条数如实写 0，清单不粉饰');
});

await test('D.7 零条目但没有"确认是空页"的标记：仍按失败处理（不能把解析改版当成没数据）', () => {
  const suspicious = { key: 'movie-do', status: 'running', pages: 2, items: 0, failedPages: 0, error: '', emptyConfirmed: false };
  assert.equal(backupTaskOutcome(suspicious), 'failed', JSON.stringify(backupTaskOutcome(suspicious)));
  const allFailed = { key: 'movie-do', status: 'running', pages: 2, items: 0, failedPages: 2, error: 'HTTP 403' };
  assert.equal(backupTaskOutcome(allFailed), 'failed');
});

console.log('\n--- K. 默认范围与定义只读 ---');

await test('K.1 默认全选 11 类（备份工具的默认值必须是"备全"）', () => {
  // §一-4：默认 = 该类媒体全部状态。零配置也要拿到完整结果，勾选是为了"更少"，不是"更多"。
  const inc = defaultBackupInclude();
  assert.equal(Object.keys(inc).length, 11);
  assert.equal(Object.values(inc).every(Boolean), true);
});

await test('K.1b 状态选择 → 任务勾选表：认不出的状态词必须回报，空勾选的媒体要能被拦下', () => {
  const picked = backupIncludeFromStatuses({ book: ['想读', '读过'], movie: ['watching'], music: [] }, { medias: ['book', 'movie', 'music'] });
  assert.deepEqual(picked.include['book-wish'], true);
  assert.deepEqual(picked.include['book-do'], false, '没勾在读就不该有在读任务');
  assert.deepEqual(picked.include['book-collect'], true);
  assert.deepEqual(picked.include['movie-do'], true, 'movie 的 watching 是"在看"的历史写法，要认');
  assert.deepEqual(
    Object.keys(picked.include).filter((k) => k.startsWith('music-')),
    ['music-wish', 'music-do', 'music-collect'],
    '音乐三档都在表里，但都是 false'
  );
  assert.equal(picked.include['music-wish'], false);
  assert.deepEqual(picked.empty, ['music'], '一个状态都没勾的媒体要被点名（UI 要据此拦住"开始备份"）');
  assert.deepEqual(picked.unknown, [], 'watching 属于历史别名，不该被当成脏值');
  const dirty = backupIncludeFromStatuses({ book: ['已完成'] });
  assert.equal(dirty.unknown.length, 1, `认不出的状态要回报，不能静默丢：${JSON.stringify(dirty.unknown)}`);
  assert.equal(dirty.unknown[0].raw, '已完成');
  // 日记/广播开关照旧生效
  const quiet = backupIncludeFromStatuses({ book: 'all' }, { note: false, broadcast: false });
  assert.equal(quiet.include.notes, false);
  assert.equal(quiet.include.broadcasts, false);
});

await test('K.1c 备份任务按媒体分组（UI 要能按选中的媒体动态显示对应状态选项）', () => {
  const groups = backupTasksByMedia();
  assert.deepEqual(groups.map((g) => g.media), ['book', 'movie', 'music', 'note', 'broadcast']);
  assert.deepEqual(groups[0].tasks.map((t) => t.label), ['书籍 · 想读', '书籍 · 在读', '书籍 · 读过']);
  assert.deepEqual(groups[1].tasks.map((t) => t.statusLabel), ['想看', '在看', '看过']);
  assert.deepEqual(groups[2].tasks.map((t) => t.statusLabel), ['想听', '在听', '听过']);
  assert.equal(groups[3].tasks.length, 1);
  assert.equal(groups[4].tasks.length, 1);
});

await test('K.2 任务定义返回副本：UI 改 label 不会污染下一次备份', () => {
  const defs = backupTaskDefinitions();
  defs[0].label = '被我改坏了';
  defs[0].status = 'done';
  assert.notEqual(backupTaskDefinitions()[0].label, '被我改坏了');
  assert.equal(backupTaskDefinitions()[0].key, BACKUP_TASKS.BOOK_WISH);
});

await test('K.3 BACKUP_TASKS 冻结：拼错键名会在写的时候报错而不是静默新增', () => {
  assert.throws(() => {
    BACKUP_TASKS.BOOK_COLLECT = 'oops';
  }, TypeError);
});

console.log('\n--- L. 本地断点存档的可见性 ---');

function st(items, over = {}) {
  return JSON.stringify({ items, visitedStarts: [], updatedAt: '2026-12-13T00:00:00.000Z', persistLevel: 'full', ...over });
}

await test('L.1 存档键解析出 sourceId / media / mode', () => {
  assert.deepEqual(parseArchiveKey('douban_media_export_state:braineno:book:collect'), { sourceId: 'braineno', media: 'book', mode: 'collect' });
  assert.deepEqual(parseArchiveKey('douban_media_export_state:backup-braineno:backup:full'), { sourceId: 'backup-braineno', media: 'backup', mode: 'full' });
});

await test('L.2 sourceId 自身含冒号时不能切错（历史格式），非存档键返回 null', () => {
  assert.deepEqual(parseArchiveKey('douban_media_export_state:doulist:12345:mixed:doulist'), { sourceId: 'doulist:12345', media: 'mixed', mode: 'doulist' });
  assert.equal(parseArchiveKey('douban_media_export_pref:field-prefs'), null);
  assert.equal(parseArchiveKey('douban_media_export_state:onlyid:book'), null);
  assert.equal(parseArchiveKey(''), null);
});

await test('L.3 类别名给人看得懂的话（而不是 backup / collect 这种内部标识）', () => {
  assert.equal(archiveTypeLabel('book', 'collect'), '书籍 · 读过', '存档名要用豆瓣的状态词，不要用"已标记"这种内部说法');
  assert.equal(archiveTypeLabel('movie', 'do'), '电影 · 在看');
  assert.equal(archiveTypeLabel('music', 'wish'), '音乐 · 想听');
  assert.equal(archiveTypeLabel('backup', 'full'), '一键备份 · 全量');
  // 日记/广播的"状态"就是它自己，拼成「日记 · 日记」是把内部结构端给用户看
  assert.equal(archiveTypeLabel('note', 'note'), '日记');
  assert.equal(archiveTypeLabel('broadcast', 'broadcast'), '广播');
  assert.equal(archiveTypeLabel('mixed', 'doulist'), '混合（豆列） · 豆列');
  assert.equal(archiveTypeLabel('weird', 'x'), 'weird', '认不出的类别原样显示，不许冒充"未知"');
});

await test('L.4 汇总表给出条数/待补抓/未完成备份任务/体积', () => {
  const out = describeArchives([
    { key: 'douban_media_export_state:braineno:book:collect', raw: st([{ fetchStatus: 'completed' }, { fetchStatus: 'pending' }]), bytes: 2048 },
    { key: 'douban_media_export_state:backup-braineno:backup:full', raw: st([{ fetchStatus: 'completed' }], { backup: { tasks: [{ key: 'notes', status: 'partial' }, { key: 'broadcasts', status: 'done' }, { key: 'movies', status: 'skipped' }] } }), bytes: 4096 },
  ], { now: new Date(Date.UTC(2026, 11, 14, 0, 0, 0)) });
  assert.equal(out.rows.length, 2);
  assert.deepEqual(out.totals, { count: 2, items: 3, bytes: 6144 });
  const bk = out.rows.find((r) => r.media === 'book');
  assert.equal(bk.pending, 1);
  assert.equal(bk.ageMs, 86400000, '按传入 now 计算年龄（可重复，不看机器时间）');
  assert.equal(bk.stale, false);
  const backup = out.rows.find((r) => r.media === 'backup');
  assert.equal(backup.backupTasks, 1, '只数没跑完的任务（done/skipped 不算欠账）');
});

await test('L.5 坏数据列出来但不计入 rows（不能报"没有存档"）', () => {
  const out = describeArchives([
    { key: 'douban_media_export_state:braineno:book:collect', raw: '{ 坏掉的 JSON' },
    { key: 'douban_media_export_state:braineno:music:wish', raw: JSON.stringify({ items: '不是数组' }) },
    { key: 'douban_media_export_state:braineno:note:note', raw: st([{ fetchStatus: 'completed' }]) },
    { key: 'douban_media_export_pref:formats', raw: '{}' },
  ]);
  assert.equal(out.rows.length, 1);
  assert.deepEqual(out.corrupt, ['douban_media_export_state:braineno:book:collect', 'douban_media_export_state:braineno:music:wish']);
  assert.equal(out.skipped, 1, '非存档键被跳过（不计为坏数据）');
  assert.equal(out.totals.count, 1);
});

await test('L.6 空 raw / 缺时间戳也不炸，并按更新时间倒序', () => {
  const out = describeArchives([
    { key: 'douban_media_export_state:a:book:collect', raw: JSON.stringify({ items: [], updatedAt: '2026-01-01T00:00:00.000Z' }) },
    { key: 'douban_media_export_state:b:book:collect', raw: JSON.stringify({ items: [] }) },
    { key: 'douban_media_export_state:c:book:wish', raw: null },
  ]);
  assert.equal(out.rows.length, 2, 'raw 为 null 的存档算坏数据，不算 0 条的正常存档');
  // 排序：有时间的按新→旧，没时间戳的排最后（面板一眼就能看到"上次是哪次"）
  assert.deepEqual(out.rows.map((r) => r.sourceId), ['a', 'b']);
  assert.equal(out.rows[1].updatedAt, '(无时间戳)');
  assert.equal(out.rows[1].stale, false, '没时间戳就不许判定为过期');
  assert.equal(out.rows[1].items, 0);
});

await test('L.7 一行摘要包含体积与欠账，超过 7 天要标出来', () => {
  const row = describeArchives([
    { key: 'douban_media_export_state:x:backup:full', raw: st(new Array(3).fill({ fetchStatus: 'pending' }), { persistLevel: 'lite', updatedAt: '2020-01-01T00:00:00.000Z' }) },
  ], { now: new Date(Date.UTC(2026, 11, 14)) }).rows[0];
  assert.equal(row.stale, true);
  const text = archiveRowSummary(row);
  assert.match(text, /一键备份 · 全量/);
  assert.match(text, /3 条待补抓/);
  assert.match(text, /存档档位 lite/);
  assert.match(text, /超过 7 天/);
  assert.match(text, /KB/);
});

await test('L.8 清理存档的候选集合：只挑得出真实存在的存档键', () => {
  const out = describeArchives([
    { key: 'douban_media_export_state:x:book:collect', raw: st([{ fetchStatus: 'completed' }]) },
    { key: 'douban_media_export_pref:formats', raw: '{}' },
  ]);
  const keys = out.rows.map((r) => `douban_media_export_state:${r.sourceId}:${r.media}:${r.mode}`);
  assert.deepEqual(keys, ['douban_media_export_state:x:book:collect'], '拼回去必须等于原键，否则删除会删错对象');
});


// ============================================================
// R. 断点存档往返（第 10 轮自查新增：这段合并逻辑原本内联在油猴脚本里，
//    没有任何测试能发现"升级后丢字段/丢记账"）
// ============================================================

const TASK_KEYS = backupTaskDefinitions().map((d) => d.key);

await test('R.1 v2.3 老存档（没有 -do 三行）：补齐成 11 项，老行记账原样保留', () => {
  const stored = buildBackupTasks({ people: 'braineno' })
    .filter((t) => !t.key.endsWith('-do'))
    .map((t) => ({ ...t, status: 'done', pages: 3, items: 12, added: 12, duplicates: 1, startedAt: '2025-01-01T00:00:00.000Z', finishedAt: '2025-01-01T00:05:00.000Z' }));
  const out = restoreBackupTasks(stored, { people: 'braineno' });
  assert.equal(out.length, TASK_KEYS.length, '恢复后的任务表必须与当前定义同长同序');
  assert.deepEqual(out.map((t) => t.key), TASK_KEYS, '顺序就是执行顺序，不能乱');
  const kept = out.find((t) => t.key === 'book-collect');
  assert.equal(kept.status, 'done');
  assert.deepEqual([kept.pages, kept.items, kept.added, kept.duplicates], [3, 12, 1, 0].map((_, i) => [3, 12, 12, 1][i]), '已完成任务的记账不能因升级而清零');
  assert.equal(kept.finishedAt, '2025-01-01T00:05:00.000Z');
  const fresh = out.find((t) => t.key === 'book-do');
  assert.equal(fresh.status, 'pending', '老存档里根本没有的档 = 第一次跑，必须待抓而不是 skipped');
  assert.equal(fresh.pages, 0);
  assert.match(fresh.url, /book\.douban\.com\/people\/braineno\/do\?/);
});

await test('R.2 emptyConfirmed 必须随存档往返：否则下一轮把空档重判成抓取失败', () => {
  const stored = [{ key: 'music-do', status: 'done', pages: 1, items: 0, failedPages: 0, emptyConfirmed: true }];
  const out = restoreBackupTasks(stored, { people: 'me' });
  const row = out.find((t) => t.key === 'music-do');
  assert.equal(row.emptyConfirmed, true, '这个字段掉了，"这一档本来就是空的"就没人记得了');
  assert.equal(backupTaskOutcome(row), 'done');
  const without = { ...row, emptyConfirmed: false, status: 'running' };
  assert.equal(backupTaskOutcome(without), 'failed', '对照：没有确认标记时确实会掉回 failed（所以必须继承）');
});

await test('R.3 存档里的 URL 指向别的账号/别的站点时不得继承', () => {
  const out = restoreBackupTasks(
    [{ key: 'book-collect', status: 'running', pages: 2, items: 9, url: 'https://book.douban.com/people/EVIL/collect?start=2' }],
    { people: 'me' }
  );
  const row = out.find((t) => t.key === 'book-collect');
  assert.equal(row.pages, 2, '记账仍然保留');
  assert.doesNotMatch(row.url, /EVIL/, 'running 任务会直接拿这个 URL 再发一次，跨账号就是抓别人的清单');
  assert.match(row.url, /people\/me\/collect/);
  const junk = restoreBackupTasks([{ key: 'movie-wish', status: 'running', pages: 'x', url: 'not a url' }], { people: 'me' });
  const m = junk.find((t) => t.key === 'movie-wish');
  assert.equal(m.pages, 0, '脏计数收敛成 0，不能带出 NaN');
  assert.match(m.url, /movie\.douban\.com\/people\/me\/wish/);
});

await test('R.4 垃圾输入不炸：null / 非数组 / 缺 key 的行一律忽略', () => {
  for (const bad of [null, undefined, 'x', {}, [null], [{ status: 'done' }]]) {
    const out = restoreBackupTasks(bad, { people: 'me' });
    assert.deepEqual(out.map((t) => t.key), TASK_KEYS, `输入 ${JSON.stringify(bad)} 也要得到完整任务表`);
    assert.ok(out.every((t) => t.key && t.label && t.url));
  }
});

await test('R.5 恢复后的表喂给清单：incomplete 位与升级前一致（不把老存档说成没备完）', () => {
  const stored = buildBackupTasks({ people: 'me' }).map((t) => ({ ...t, status: 'done', pages: 1, items: t.kind === 'subject' ? 4 : 2 }));
  const out = restoreBackupTasks(stored.filter((t) => !t.key.endsWith('-do')), { people: 'me' });
  for (const t of out) if (t.status !== 'done') settleBackupTask(t);
  const manifest = buildBackupManifest({ people: 'me', tasks: out, totals: {}, files: [] });
  const rows = new Map(manifest.tasks.map((r) => [r.key, r]));
  assert.equal(rows.get('book-collect').status, 'done', '升级前备完的档不能变成未完成');
  assert.equal(rows.get('book-do').status, 'pending', '新加的档确实没跑，incomplete 必须为真');
  assert.equal(manifest.incomplete, true, '诚实交代：这一轮确实还欠着新状态');
});


await test('R.6 有档没轮到（pending/running）：清单必须自称不完整，不能报"没有未完成的环节"', () => {
  // 这是第 10 轮自查找到的谎报：撞上登录墙 / 用户中途停止时后面的类别根本没跑，
  // status 停在 pending，而旧判据只看 failed/partial/skipped → MANIFEST 会写 incomplete:false。
  const rows = [{ key: 'book-collect', label: '书籍 · 读过', status: 'done', pages: 1, items: 3 }];
  for (const st of ['pending', 'running']) {
    const m = buildBackupManifest({ people: 'me', tasks: [...rows, { key: 'movie-do', label: '电影 · 在看', status: st, pages: 0, items: 0 }], items: [] });
    assert.equal(m.incomplete, true, `status=${st} 时不能声称完整备份`);
    assert.match(buildBackupReadme(m), /不是\*\*完整的\*\*|请在同一个页面再点一次/, 'README 也要跟着说破');
  }
  const full = buildBackupManifest({ people: 'me', tasks: rows, items: [], repackOnly: true });
  assert.equal(full.repackOnly, true, '「直接打包上次的结果」要能在清单里查出来');
  assert.match(buildBackupReadme(full), /本轮没有抓取/, 'README 不许把 repack 写成"抓取时选择"');
});


console.log('\n--- M. 计数对账（真机 2026-12-17：任务 1304 条 / 包内 1301 行没人解释）---');

await test('M.1 解析比入库多的部分归因到去重，且不谎称丢数据', () => {
  const tasks = [{ media: 'broadcast', label: '广播', items: 1304, added: 1301, duplicates: 3, pages: 120 }];
  const a = buildBackupCountAudit(tasks, { broadcasts: 1301 });
  assert.equal(a.rows.length, 1);
  const row = a.rows[0];
  assert.deepEqual([row.parsed, row.stored, row.delivered], [1304, 1301, 1301]);
  assert.equal(row.unaccounted, 0, '差额 3 条已被 duplicates 解释 = 没有来路不明的丢失');
  assert.equal(a.storedVsParsed.length, 1, 'parsed != stored 要进对账结果');
  assert.equal(a.storedVsDelivered.length, 0, '入库与交付一致，不该报这一项');
});

await test('M.2 来路不明的差额必须被点名（不能一句"已去重"糊过去）', () => {
  const a = buildBackupCountAudit([{ media: 'note', label: '日记', items: 82, added: 80, duplicates: 1, pages: 4 }], { notes: 80 });
  assert.equal(a.rows[0].unaccounted, 1, '82 = 80 入库 + 1 重复 → 还有 1 条没人解释');
  const text = buildBackupReadme(buildBackupManifest({ tasks: [{ media: 'note', label: '日记', status: 'done', items: 82, added: 80, duplicates: 1, pages: 4 }], items: [], countsByDir: { notes: 80 } }));
  assert.match(text, /既没入库也没被记成重复/);
});

await test('M.3 交付筛选造成的减少单独一栏：那是"这次没要"，不是"抓丢了"', () => {
  const a = buildBackupCountAudit([{ media: 'book', label: '书籍 · 读过', items: 170, added: 170, duplicates: 0, pages: 6 }], { books: 158 });
  assert.equal(a.rows[0].storedMinusDelivered, 12);
  assert.equal(a.storedVsDelivered.length, 1);
  assert.equal(a.storedVsParsed.length, 0, '解析与入库一致时不该报第一条那类差额');
});

await test('M.4 同一类别的三档任务合并成一行的账（book-wish/do/collect → books/）', () => {
  const a = buildBackupCountAudit(
    [
      { media: 'book', label: '书籍 · 想读', items: 167, added: 167, duplicates: 0 },
      { media: 'book', label: '书籍 · 在读', items: 6, added: 6, duplicates: 0 },
      { media: 'book', label: '书籍 · 读过', items: 170, added: 170, duplicates: 0 },
    ],
    { books: 343 }
  );
  assert.equal(a.rows.length, 1);
  assert.equal(a.rows[0].parsed, 343);
  assert.equal(a.rows[0].delivered, 343);
  assert.equal(a.rows[0].unaccounted, 0);
});

await test('M.5 清单带 countAudit，README 与清单同一份账（两处口径不能各写一套）', () => {
  const m = buildBackupManifest({
    tasks: [{ media: 'broadcast', label: '广播', status: 'partial', items: 1304, added: 1301, duplicates: 3, pages: 120 }],
    items: [],
    countsByDir: { broadcasts: 1301 },
  });
  assert.ok(m.countAudit, '清单必须有 countAudit');
  assert.equal(m.countAudit.rows[0].parsed, 1304);
  const text = buildBackupReadme(m);
  assert.match(text, /计数对账/);
  assert.match(text, /解析 1304 → 入库 1301 → 本次交付 1301/);
  assert.match(text, /翻页重叠的同 ID 条目/);
});

await test('M.6 字段对账的话术：补了多少列、省略了多少列（清单/README/浮层共用）', () => {
  assert.equal(
    describeFieldAudit({ broadcast: { autoFilled: [{ ids: ['broadcastId', 'activityLabel', 'repost', 'subjectRef', 'visibility'] }] } }),
    'broadcast：补回 5 列'
  );
  assert.equal(describeFieldAudit({ note: { omitted: [{ ids: ['tags', 'images'] }] } }), 'note：按方案省略 2 列');
  assert.equal(describeFieldAudit({ book: {} }), '', '什么都没改就不该出一句话（别制造噪声）');
});

console.log('\n--- N. 单轮上限：续跑要拿到新预算（真机：广播永远停在 120 页）---');

await test('N.1 上限只看本轮：累计 120 页的老存档第二次跑不会被立刻截停', () => {
  const t = { url: 'https://www.douban.com/people/1/statuses?start=1200', pages: 120, items: 1304, runPages: 1, runItems: 11 };
  const d = nextBackupPage({ task: t, nextHref: '?start=1210', visitedUrls: [], pageItems: [1], totalItems: 1315 });
  assert.equal(d.stop, false, JSON.stringify(d));
  assert.match(d.next, /start=1210/);
});

await test('N.2 本轮翻满才刹车，且停止原因写得能执行（从下一页接着抓、不重抓）', () => {
  const t = { url: 'https://www.douban.com/people/1/statuses?start=0', pages: 300, items: 3000, runPages: 300, runItems: 3000, maxPages: 300 };
  const d = nextBackupPage({ task: t, nextHref: '?start=3000', visitedUrls: [], pageItems: [1], totalItems: 3000 });
  assert.equal(d.stop, true);
  assert.match(d.reason, /本轮已翻满 300 页/);
  assert.match(d.reason, /会从下一页接着抓/);
  assert.doesNotMatch(d.reason, /达到单任务页数上限/, '旧文案把"上限"说成终点，用户以为已经备完了');
});

await test('N.3 条数上限同样按本轮算', () => {
  const t = { url: 'https://www.douban.com/people/1/statuses?start=0', pages: 40, items: 6100, runPages: 5, runItems: 6000, maxItems: 6000 };
  const d = nextBackupPage({ task: t, nextHref: '?start=6100', visitedUrls: [], pageItems: [1], totalItems: 6100 });
  assert.equal(d.stop, true);
  assert.match(d.reason, /条数上限/);
});

await test('N.4 记账同时累计数与本轮数（清单两个都要能报）', () => {
  const t = { pages: 0, items: 0, added: 0, duplicates: 0, runPages: 0, runItems: 0 };
  recordBackupPage(t, { url: 'u1', items: [1, 2, 3], added: 3 });
  recordBackupPage(t, { url: 'u2', items: [4, 5], added: 2, duplicates: 1 });
  assert.deepEqual([t.pages, t.items, t.runPages, t.runItems], [2, 5, 2, 5]);
});

await test('N.5 续跑恢复：累计账保留、本轮预算清零', () => {
  const stored = [{ key: BACKUP_TASKS.BROADCASTS, status: 'partial', pages: 300, items: 3000, added: 2990, duplicates: 10, runPages: 300, runItems: 3000 }];
  const restored = restoreBackupTasks(stored, { people: 'hapmoniym' });
  const b = restored.find((t) => t.key === BACKUP_TASKS.BROADCASTS);
  assert.deepEqual([b.pages, b.items, b.runPages, b.runItems], [300, 3000, 0, 0], '本轮计数不清零 = 第二轮一页都翻不动');
  assert.equal(b.status, 'partial', '上一轮没备完的事实要留着');
  assert.ok(b.maxPages >= BACKUP_MAX_PAGES_PER_TASK, '任务要带上生效中的上限');
});

await test('N.6 终态判定按本轮：到底（无下一页）就是 done，不受累计页数影响', () => {
  const done = { status: 'running', pages: 400, items: 4000, runPages: 100, runItems: 1000, maxPages: 300, emptyConfirmed: false };
  assert.equal(backupTaskOutcome(done), 'done', '本轮没撞上上限、也没失败页 → 不该被判 partial');
  const capped = { status: 'running', pages: 400, items: 4000, runPages: 300, runItems: 1000, maxPages: 300, emptyConfirmed: false };
  assert.equal(backupTaskOutcome(capped), 'partial', '本轮翻满上限 = 还没备完，必须进清单');
});

await test('N.7 老存档没有 runPages：保守退回累计口径（宁可多说没备完）', () => {
  const legacy = { status: 'running', pages: BACKUP_MAX_PAGES_PER_TASK, items: 10, failedPages: 0 };
  assert.equal(backupTaskOutcome(legacy), 'partial');
});

console.log('\n--- O. 范围摘要：让用户知道"这次到底会导出什么"（第 15 轮 · 体验）---');

await test('O.1 一个类别都没勾时，摘要必须逐行写"不抓"，而不是留白', () => {
  const r = describeBackupPlan({
    include: { notes: false, broadcasts: false },
    statuses: { book: [], movie: [], music: [] },
  });
  for (const label of ['\u4e66\u7c4d', '\u7535\u5f71', '\u97f3\u4e50']) {
    assert.ok(r.lines.some((l) => l.includes(label) && l.includes('\u4e0d\u6293')), `${label} 应写明不抓：${r.lines.join(' / ')}`);
    assert.ok(r.warnings.some((w) => w.startsWith(label)), `${label} 应进警告（否则用户看不到自己漏备了）`);
  }
});

await test('O.2 只勾书籍"读过"时，其它类别仍然出现在摘要里（省略=暗示备了）', () => {
  const r = describeBackupPlan({
    include: { notes: false, broadcasts: false },
    statuses: { book: ['collect'], movie: [], music: [] },
  });
  assert.ok(r.lines.some((l) => l.includes('\u8bfb\u8fc7')), `书籍行应列出"已读"：${r.lines.join(' / ')}`);
  assert.deepEqual(r.fetched.filter((x) => x.includes('\u7535\u5f71')), [], '没勾的类别不许出现在 fetched');
  assert.ok(!r.fetched.some((x) => x.includes('\u65e5\u8bb0')), 'include.notes:false 时 fetched 不该含日记');
});

await test('O.3 fetched 与 include 完全一致（曾经 include 判定写反，摘要把没勾的算成抓了）', () => {
  const r = describeBackupPlan({
    include: { notes: true, broadcasts: false },
    statuses: { book: ['collect'], movie: ['wish'], music: ['do'] },
  });
  assert.ok(r.fetched.some((x) => x.includes('\u65e5\u8bb0')), '勾了日记就该在 fetched');
  assert.ok(!r.fetched.some((x) => x.includes('\u5e7f\u64ad')), '没勾广播就不该在 fetched');
  assert.ok(r.warnings.some((w) => w.includes('\u5e7f\u64ad')), '没勾的要在警告里');
});

await test('O.4 关掉详情页补抓 → 必须点名哪些列会整列为空（不许只说"更快一点"）', () => {
  const r = describeBackupPlan({
    include: { notes: true, broadcasts: true },
    statuses: { book: ['do'] },
    enrichDetails: false,
  });
  assert.ok(r.lines.some((l) => l.includes('\u8be6\u60c5\u9875\u8865\u6293\uff1a\u5173')), `摘要应写明补抓关闭：${r.lines.join(' / ')}`);
  const w = r.warnings.find((x) => x.includes('\u6574\u5217\u4e3a\u7a7a'));
  assert.ok(w, `应有"整列为空"警告：${r.warnings.join(' | ')}`);
  for (const key of ['\u4f5c\u8005', '\u8c46\u74e3\u8bc4\u5206', '\u5c01\u9762']) {
    assert.ok(w.includes(key), `警告里应点名 ${key}：${w}`);
  }
  assert.ok(w.includes(String(detailOnlyShortLabels().length)), '应给出受影响列的总数');
});

await test('O.5 默认（没传 enrichDetails）等于开：数据全才是默认期望', () => {
  const r = describeBackupPlan({ include: {}, statuses: { book: ['do'] } });
  assert.ok(r.lines.some((l) => l.includes('\u8be6\u60c5\u9875\u8865\u6293\uff1a\u5f00')), r.lines.join(' / '));
  assert.ok(!r.warnings.some((w) => w.includes('\u6574\u5217\u4e3a\u7a7a')), '默认不该出现"会空列"的警告');
});

await test('O.6 格式与列数进入摘要：预览框与范围对话框共用这一份口径', () => {
  const r = describeBackupPlan({
    include: { notes: true, broadcasts: true },
    statuses: { music: ['do'] },
    formats: ['notion', 'csv'],
    columns: { music: { shown: 25, hidden: 11 } },
    timeLabel: '\u6700\u8fd1\u4e00\u5e74',
  });
  const text = r.lines.join('\n');
  assert.ok(text.includes('notion'), `格式应出现在摘要里：${text}`);
  assert.ok(text.includes('\u5217 25'), `列数应出现在摘要里：${text}`);
  assert.ok(text.includes('11'), '被收起的列数也要说出来');
  assert.ok(text.includes('\u6700\u8fd1\u4e00\u5e74'), `时间范围要说出来：${text}`);
});

await test('O.7 摘要里不出现"未验证的估计值"（不说预计多少分钟/多少条）', () => {
  const r = describeBackupPlan({ include: {}, statuses: { book: ['do', 'wish', 'collect'] } });
  const text = r.lines.join('\n') + r.warnings.join('\n');
  assert.ok(!/\u9884\u8ba1|\u5927\u7ea6\s*\d|\u4f30\u7b97/.test(text), `摘要不许凭空估计：${text}`);
});



// ============================================================
// P. scopeLabelMap：任务键 → 人话标签（第 15 轮 · 方案类别要看得见）
//
// 这段的意义是"只有一个真源"：面板摘要、预览框、范围对话框里的类别名
// 都必须来自同一张表，否则迟早出现"同一个任务在三处写成三种词"。
// ============================================================

await test('P.1 每个备份任务键都有短标签，且 subject 任务带媒体名', () => {
  const map = scopeLabelMap();
  const defs = backupTaskDefinitions();
  for (const def of defs) {
    const info = map[def.key];
    assert.ok(info, `任务 ${def.key} 没有短标签`);
    assert.ok(info.label, `${def.key} 标签为空`);
    if (def.kind === 'subject') {
      assert.equal(info.subject, true, `${def.key} 必须标成 subject`);
      assert.ok(['书籍', '电影', '音乐'].includes(info.media), `${def.key} 媒体名不对：${info.media}`);
      assert.equal(info.label, def.statusLabel, `${def.key} 标签应与状态词一致（在读/看过/听过…）`);
    } else {
      assert.equal(info.subject, false, `${def.key} 不是收藏状态任务`);
      assert.equal(info.media, '', `${def.key} 不该有媒体名`);
    }
  }
});

await test('P.2 日记/广播用页面语言（日记、广播），不是内部 key', () => {
  const map = scopeLabelMap();
  assert.equal(map.notes.label, '日记');
  assert.equal(map.broadcasts.label, '广播');
});

await test('P.3 三档状态词与收藏状态模型一致（防止"已读/读过"两套说法）', () => {
  const map = scopeLabelMap();
  assert.equal(map['book-collect'].label, '读过');
  assert.equal(map['movie-collect'].label, '看过');
  assert.equal(map['music-collect'].label, '听过');
  assert.equal(map['book-do'].label, '在读');
});

await test('P.4 返回的是新对象：调用方改它不许污染下一次的标签', () => {
  const a = scopeLabelMap();
  a['book-wish'] = { media: 'X', label: 'Y', subject: true };
  const b = scopeLabelMap();
  assert.equal(b['book-wish'].label, '想读', `标签表被写坏了：${JSON.stringify(b['book-wish'])}`);
});

console.log('\n===== 一键备份逻辑测试结果: ' + passed + ' 通过, ' + failed + ' 失败 =====\n');
if (!Number.isNaN(Number(process.exitCode))) {
  process.exitCode = Number(process.exitCode);
}
process.exitCode = failed > 0 ? 1 : 0;
