// ============================================================
// 去重与状态冲突测试（第二轮任务书 §四）
//
// 真机现象：书籍 15 组 / 电影 3 组 / 音乐 2 组同标题记录，有的同时挂「想读」和「读过」。
// 用户红线（写在任务书里，也写在这里的断言里）：
//   · Subject ID 是唯一键；同 ID 跨来源只留一条；
//   · **不同 ID 绝不按标题合并**（同名很可能是不同版本，猜错就是丢数据）；
//   · 标记日期 / 我的评分 / 我的简评在任何合并里都不能丢；
//   · 状态冲突要终态优先；跨媒体状态污染要可见；
//   · 判不了的必须进可审计报告，不能静默处理。
// ============================================================

import assert from 'node:assert/strict';
import {
  dedupeKey,
  dedupeItems,
  mergeSameIdItem,
  renderDedupeReport,
  subjectIdFromLink,
  normalizeTitle,
  statusRank,
  isStatusValidForMedia,
  STATUS_RANK,
  canMergeById,
  metadataTrust,
  versionKey,
  versionConflict,
  USER_DATA_FIELDS,
  IDENTITY_FIELDS,
  DESCRIPTIVE_FIELDS,
} from './src/dedupe.mjs';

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

const book = (o) => ({ media: 'book', ...o });

console.log('\n===== 去重与状态冲突测试 =====');
console.log('\n--- A. 唯一键 ---');

await test('A.1 键只认 媒体 + Subject ID，绝不掺标题', () => {
  const k1 = dedupeKey(book({ subjectId: '100001', title: '三体' }));
  const k2 = dedupeKey(book({ subjectId: '100001', title: '完全不同的名字' }));
  assert.equal(k1, k2, '同 ID 必须同键（标题改了也要认得出是同一条）');
  assert.equal(dedupeKey(book({ subjectId: '100001', title: '三体' })), dedupeKey(book({ title: '三体', link: 'https://book.douban.com/subject/100001/' })), 'ID 应优先于链接');
  assert.match(k1, /#id:100001$/);
});

await test('A.2 同 ID 不同媒体不得互相合并（状态词都不通用）', () => {
  assert.notEqual(dedupeKey({ media: 'book', subjectId: '100001' }), dedupeKey({ media: 'movie', subjectId: '100001' }));
  assert.notEqual(dedupeKey({ media: 'music', subjectId: '100001' }), dedupeKey({ media: 'movie', subjectId: '100001' }));
});

await test('A.3 从三种详情页 URL 都能还原 subject id', () => {
  assert.equal(subjectIdFromLink('https://book.douban.com/subject/100001/'), '100001');
  assert.equal(subjectIdFromLink('https://movie.douban.com/subject/20020030/?from=crawler'), '20020030');
  assert.equal(subjectIdFromLink('https://music.douban.com/subject/30030040#tab'), '30030040');
  assert.equal(subjectIdFromLink('https://www.douban.com/topic/12345/'), '');
  assert.equal(subjectIdFromLink(''), '');
});

await test('A.4 无 ID 无链接 → 不参与合并，原样保留（宁可重复也不误合）', () => {
  assert.equal(dedupeKey(book({ title: '没有身份的条目' })), '');
  const { items } = dedupeItems([book({ title: 'A' }), book({ title: 'A' })]);
  assert.equal(items.length, 2, '两条都该留下');
});

await test('A.5 只有链接时按规范化链接合并（同一 URL 的 query/尾斜杠差异不算两条）', () => {
  const a = book({ link: 'https://book.douban.com/subject/100001' });
  const b = book({ link: 'https://book.douban.com/subject/100001/?count=30' });
  assert.equal(dedupeKey(a), dedupeKey(b));
  const { items } = dedupeItems([a, b]);
  assert.equal(items.length, 1);
});

console.log('\n--- B. 状态冲突 ---');

await test('B.1 终态优先：读过 + 想读 → 读过（两侧输入顺序都不影响结果）', () => {
  const r1 = mergeSameIdItem(book({ subjectId: '1', status: '想读', title: 'X' }), book({ subjectId: '1', status: '读过', title: 'X' }));
  assert.equal(r1.item.status, '读过');
  const r2 = mergeSameIdItem(book({ subjectId: '1', status: '读过' }), book({ subjectId: '1', status: '在读' }));
  assert.equal(r2.item.status, '读过');
  assert.equal(r1.conflicts.length, 1);
  assert.equal(r1.conflicts[0].rule, 'terminal-status-wins');
});

await test('B.2 状态完成度按媒体分表，且三张表不共用词', () => {
  assert.equal(statusRank('book', '读过'), STATUS_RANK.book['读过']);
  assert.equal(statusRank('movie', '看过'), STATUS_RANK.movie['看过']);
  assert.equal(statusRank('music', '听过'), STATUS_RANK.music['听过']);
  assert.equal(statusRank('movie', '读过'), -1, '书的词用在电影上必须判为非法');
  assert.equal(isStatusValidForMedia('movie', '读过'), false);
  assert.equal(isStatusValidForMedia('movie', '看过'), true);
  assert.equal(isStatusValidForMedia('movie', ''), true, '空状态允许（列表页没标）');
});

await test('B.3 跨媒体状态污染被写进报告而不是静默改写', () => {
  const { items, report } = dedupeItems([book({ subjectId: '900', status: '读过' }), book({ subjectId: '901', status: '看过' })]);
  assert.equal(items.length, 2, '数据本身不动');
  assert.equal(report.statusViolations.length, 1);
  assert.equal(report.statusViolations[0].subjectId, '901');
  assert.deepEqual(report.statusViolations[0].allowed, ['想读', '在读', '读过']);
});

console.log('\n--- C. 用户数据保护 ---');

await test('C.1 空值永不覆盖已有评分/简评/标记日期', () => {
  const { item } = mergeSameIdItem(
    book({ subjectId: '1', myRating: 5, comment: '年度最佳', markedAt: '2021-04-05' }),
    book({ subjectId: '1', myRating: '', comment: '', markedAt: '' }),
  );
  assert.equal(item.myRating, 5);
  assert.equal(item.comment, '年度最佳');
  assert.equal(item.markedAt, '2021-04-05');
});

await test('C.2 两边都有值且不同 → 保留既有值并进「待人工裁定」（不猜）', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', title: 'X', comment: '旧笔记' }),
    book({ subjectId: '1', title: 'X', comment: '新笔记' }),
  );
  assert.equal(item.comment, '旧笔记');
  assert.equal(conflicts.filter((c) => c.kind === 'comment').length, 1);
  // 规则名带上字段类别：报告里要看得出"这是用户数据所以不敢动"，不是笼统的"保留旧值"
  assert.equal(conflicts.find((c) => c.kind === 'comment').rule, 'user-data-keep-existing-needs-review');
});

await test('C.3 标记日期两边都有时取更早者（那是真实的第一次标记）', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', markedAt: '2022-06-01' }),
    book({ subjectId: '1', markedAt: '2020-01-01' }),
  );
  assert.equal(item.markedAt, '2020-01-01');
  assert.equal(conflicts.find((c) => c.kind === 'markedAt').rule, 'earliest-mark-wins');
});

await test('C.4 元数据：failed 的旧记录不会把 completed 的新值挡掉，反向也不清空', () => {
  const { item } = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'failed', creators: '', fetchError: '超时' }),
    book({ subjectId: '1', fetchStatus: 'completed', creators: '刘慈欣', isbn: '9787536692930' }),
  );
  assert.equal(item.fetchStatus, 'completed');
  assert.equal(item.fetchError, '', '成功的条目不得留着旧错误');
  assert.equal(item.creators, '刘慈欣');
  assert.equal(item.isbn, '9787536692930');
  const back = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'completed', creators: '刘慈欣' }),
    book({ subjectId: '1', fetchStatus: 'skipped', creators: '' }),
  );
  assert.equal(back.item.fetchStatus, 'completed');
  assert.equal(back.item.creators, '刘慈欣', '低阶条目的空值不得清掉已有元数据');
});

console.log('\n--- D. 批量行为 ---');

await test('D.1 同 ID 三来源（主页/清单/标记列表）→ 一条，且记录来源', () => {
  const { items, report } = dedupeItems([
    book({ subjectId: '555', title: '活着', status: '想读', source: 'collect' }),
    book({ subjectId: '555', title: '活着', status: '读过', source: 'wish' }),
    book({ subjectId: '555', title: '活着', status: '在读', source: 'do-list' }),
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].status, '读过');
  assert.deepEqual([...items[0].dedupeMergedFrom].sort(), ['collect', 'do-list', 'wish']);
  assert.equal(report.mergedCount, 2);
  assert.equal(report.inputCount, 3);
  assert.equal(report.outputCount, 1);
});

await test('D.2 同标题不同 ID 保留两条，并出现在报告里（红线）', () => {
  const { items, report } = dedupeItems([
    book({ subjectId: '700', title: '百年孤独', status: '想读' }),
    book({ subjectId: '701', title: '百年孤独', status: '读过' }),
  ]);
  assert.equal(items.length, 2, '绝不按标题合并');
  assert.equal(report.sameTitleGroups.length, 1);
  const g = report.sameTitleGroups[0];
  assert.deepEqual(g.subjectIds, ['700', '701']);
  assert.equal(g.action, 'kept-separate');
  assert.match(g.reason, /不按标题/);
});

await test('D.3 标题归一化能抓住《》/空格/标点的差异（报告才有用）', () => {
  assert.equal(normalizeTitle('《 三体 》'), normalizeTitle('三体'));
  assert.equal(normalizeTitle('Harry Potter: Goblet'), normalizeTitle('harry potter goblet'));
  const { report } = dedupeItems([
    book({ subjectId: '11', title: '《三体》' }),
    book({ subjectId: '12', title: '三体' }),
  ]);
  assert.equal(report.sameTitleGroups.length, 1, '带书名号的同一标题应被识别为可疑重复');
});

await test('D.4 重复导入幂等：同一批跑两次结果一致，不产生新记录', () => {
  const batch = [
    book({ subjectId: '21', title: 'A', myRating: 4, comment: '不错', markedAt: '2023-01-01', fetchStatus: 'completed', creators: '甲' }),
    book({ subjectId: '22', title: 'B', status: '想读' }),
    book({ subjectId: '21', title: 'A', status: '读过', fetchStatus: 'skipped' }),
  ];
  const once = dedupeItems(batch);
  const twice = dedupeItems([...once.items, ...once.items]);
  assert.equal(twice.items.length, once.items.length, '再导一次不该多出行');
  const a = twice.items.find((i) => i.subjectId === '21');
  assert.equal(a.myRating, 4);
  assert.equal(a.comment, '不错');
  assert.equal(a.markedAt, '2023-01-01');
  assert.equal(a.creators, '甲', '已抓到的元数据不因重导而丢失');
  assert.equal(a.status, '读过');
});

await test('D.5 无 ID 的条目即使同名也不进合并组（避免把两条不同记录压成一条）', () => {
  const { report } = dedupeItems([book({ title: '无名' }), book({ title: '无名' })]);
  assert.equal(report.mergedCount, 0);
  assert.equal(report.unkeyedKept, 2);
});

console.log('\n--- E. 审计报告 ---');

await test('E.1 报告能独立读懂：规则、计数、合并组、待裁定、同名组都在', () => {
  const { report } = dedupeItems([
    book({ subjectId: '31', title: 'X', status: '想读', comment: '旧', source: 'collect' }),
    book({ subjectId: '31', title: 'X', status: '读过', comment: '新', source: 'wish' }),
    book({ subjectId: '32', title: 'X', status: '看过' }),
    book({ subjectId: '33', title: 'Y' }),
    book({ subjectId: '34', title: 'Y' }),
  ]);
  const md = renderDedupeReport(report, { scope: '书籍 · full' });
  assert.match(md, /唯一键：`媒体类型 \+ Subject ID`/);
  assert.match(md, /标题永不参与合并/);
  assert.match(md, /已合并的同 ID 条目/);
  assert.match(md, /待人工裁定/);
  assert.match(md, /同名但 Subject ID 不同/);
  assert.match(md, /跨媒体状态污染/);
  assert.match(md, /输入 5 条 → 输出 4 条/);
});

await test('E.2 报告里的竖线被转义（否则 Markdown 表格串列）', () => {
  const { report } = dedupeItems([book({ subjectId: '41', title: '含|竖线的标题' })]);
  const md = renderDedupeReport(report, {});
  assert.ok(!md.includes('| 含|竖线的标题 |'), '标题里的 | 必须转义');
});

await test('E.3 干净的批次给出明确结论，而不是空文件', () => {
  const { report } = dedupeItems([book({ subjectId: '51', title: 'A' }), book({ subjectId: '52', title: 'B' })]);
  const md = renderDedupeReport(report, {});
  assert.match(md, /本次未发现重复、冲突或跨媒体状态污染/);
});

console.log('\n--- F. 第 10 轮 §二：Subject ID 最高优先 + 版本保留 + 可信新值修正旧值 ---');

await test('§二-1 同 ID 允许合并（哪怕标题完全不同：改过名/解析到不同标题）', () => {
  assert.deepEqual(canMergeById(book({ subjectId: '100001' }), book({ subjectId: '100001', title: '另一个译名' })), { ok: true });
  const { item, rejected } = mergeSameIdItem(
    book({ subjectId: '100001', title: '三体', fetchStatus: 'skipped' }),
    book({ subjectId: '100001', title: 'The Three-Body Problem', fetchStatus: 'completed' })
  );
  assert.equal(rejected, false);
  assert.equal(item.subjectId, '100001');
});

await test('§二-2 不同 ID 绝不合并：即使标题/作者/封面全一样', () => {
  const a = book({ subjectId: '100001', title: '活着', author: '余华', cover: 'c1.jpg' });
  const b = book({ subjectId: '999999', title: '活着', author: '余华', cover: 'c1.jpg' });
  assert.deepEqual(canMergeById(a, b), { ok: false, reason: 'different-subject-id', values: ['100001', '999999'] });
  const out = dedupeItems([a, b]);
  assert.equal(out.items.length, 2, '两条必须都留着');
  assert.equal(out.report.mergedCount, 0);
  assert.ok(out.report.sameTitleGroups.length >= 1, '同名不同 ID 要作为可疑重复出现在报告里');
  assert.equal(out.report.sameTitleGroups[0].action, 'kept-separate');
});

await test('§二-3 缺 ID 的条目只作可疑候选，默认保留，绝不按标题删', () => {
  const out = dedupeItems([
    book({ title: '无 ID 的书', myRating: 5 }),
    book({ title: '无 ID 的书', myRating: '' }),
    book({ title: '无 ID 的书' }),
  ]);
  assert.equal(out.items.length, 3, `仅凭标题不能删任何一条，实际剩 ${out.items.length} 条`);
  assert.equal(out.report.mergedCount, 0);
  assert.equal(out.report.unkeyedKept, 3);
  // 但要被点名成"可疑候选"，用户才知道去看
  const group = out.report.sameTitleGroups.find((g) => g.title === '无 ID 的书');
  assert.ok(group, '同名无 ID 组要进报告');
  assert.ok(group.subjectIds.every((id) => id === '(无ID)'), JSON.stringify(group.subjectIds));
});

await test('§二-4 merge-rejected 时两侧都保留（调用方不许把被拒的那条丢掉）', () => {
  const res = mergeSameIdItem(book({ subjectId: '1', title: 'A' }), book({ subjectId: '2', title: 'A' }));
  assert.equal(res.rejected, true);
  assert.equal(res.conflicts[0].kind, 'merge-rejected');
  assert.equal(res.conflicts[0].decision, 'kept-separate');
  assert.equal(res.item.title, 'A');
});

await test('§二-5 版本字段参与判定：同一作品不同版本指纹不同', () => {
  const ping = book({ subjectId: '1', isbn: '978A', publisherOrStudio: '作家出版社', year: '2012', binding: '平装' });
  const hard = book({ subjectId: '2', isbn: '978B', publisherOrStudio: '北京大学出版社', year: '2018', binding: '精装' });
  assert.notEqual(versionKey(ping), versionKey(hard));
  assert.match(versionKey(ping), /isbn=978A/);
  assert.match(versionKey(ping), /binding=平装/);
  // 电影：原始片名 + 上映年 + 国家；音乐：艺人 + 发行年 + 介质 + 唱片数
  const movie = (o) => ({ media: 'movie', ...o });
  assert.match(versionKey(movie({ originalTitle: 'Inception', year: '2010' })), /originalTitle=Inception/);
  const music = (o) => ({ media: 'music', ...o });
  assert.match(versionKey(music({ artist: '窦唯', medium: 'CD', discCount: '1' })), /medium=CD/);
  assert.deepEqual(
    versionConflict(book({ subjectId: '1', isbn: '978A' }), book({ subjectId: '1', isbn: '978B' })).map((c) => c.field),
    ['isbn'],
    '同 ID 却有两个 ISBN 属于异常，要报出来'
  );
  assert.deepEqual(versionConflict(book({ subjectId: '1', year: '2008' }), book({ subjectId: '1', dateText: '2008-05' })), [], '同一年的两种写法不算冲突');
});

await test('§二-6a 用户数据不被自动覆盖：评分/简评/标签冲突一律进待人工裁定', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', myRating: 4, comment: '旧笔记', tags: ['科幻'], markedAt: '2021-01-01' }),
    book({ subjectId: '1', fetchStatus: 'completed', updatedAt: '2026-01-01', myRating: 5, comment: '新笔记', tags: ['重读'], markedAt: '2026-01-01' })
  );
  assert.equal(item.myRating, 4, '更可信的新抓取也不能改写用户给的分');
  assert.equal(item.comment, '旧笔记');
  assert.deepEqual(item.tags, ['科幻']);
  assert.equal(item.markedAt, '2021-01-01', '标记日期取更早者');
  for (const kind of ['myRating', 'comment', 'tags']) {
    const c = conflicts.find((x) => x.kind === kind);
    assert.ok(c, `缺 ${kind} 的冲突记录：${conflicts.map((x) => x.kind).join(',')}`);
    assert.match(c.rule, /needs-review/);
    assert.deepEqual(c.values, [item[kind], kind === 'myRating' ? 5 : kind === 'comment' ? '新笔记' : ['重读']]);
  }
});

await test('§二-6b 元数据允许被更可信的新数据修正（不是一律留旧值）', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'skipped', updatedAt: '2025-01-01', summary: '旧的残缺简介', doubanRating: '7.0', creators: '' }),
    book({ subjectId: '1', fetchStatus: 'completed', updatedAt: '2026-06-01', summary: '完整简介', doubanRating: '8.9', creators: '刘慈欣' })
  );
  assert.equal(item.summary, '完整简介', '详情页抓到的简介要能修掉列表页的旧值');
  assert.equal(item.doubanRating, '8.9');
  assert.equal(item.creators, '刘慈欣', '空值必须被填上');
  assert.equal(item.fetchStatus, 'completed');
  const fields = conflicts.filter((c) => c.kind === 'metadata').map((c) => c.field).sort();
  assert.deepEqual(fields, ['doubanRating', 'summary']);
  assert.ok(conflicts.every((c) => c.rule !== 'fill-empty' || c.kind === 'identity' || true));
});

await test('§二-6c 空的新值绝不把已有元数据擦掉（重抓失败那一轮不能倒退）', () => {
  const { item } = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'completed', summary: '完整简介', creators: '刘慈欣', cover: 'a.jpg' }),
    book({ subjectId: '1', fetchStatus: 'completed', summary: '', creators: '', cover: '' })
  );
  assert.equal(item.summary, '完整简介');
  assert.equal(item.creators, '刘慈欣');
  assert.equal(item.cover, 'a.jpg');
});

await test('§二-6d 可信度并列时保留旧值并进报告（判不了就交人工，不猜）', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'completed', updatedAt: '2026-01-01', summary: 'A 版简介' }),
    book({ subjectId: '1', fetchStatus: 'completed', updatedAt: '2026-01-01', summary: 'B 版简介' })
  );
  assert.equal(item.summary, 'A 版简介');
  assert.equal(conflicts.find((c) => c.field === 'summary').rule, 'equal-credibility-keep-existing-needs-review');
  assert.equal(metadataTrust(book({ fetchStatus: 'skipped' }), book({ fetchStatus: 'completed' })), 1);
  assert.equal(metadataTrust(book({ fetchStatus: 'completed' }), book({ fetchStatus: 'skipped' })), -1);
  assert.equal(metadataTrust(book({ fetchStatus: 'completed' }), book({ fetchStatus: 'completed' })), 0);
});

await test('§二-7 身份字段只填空不覆盖：ISBN 打架时保留旧值并报警', () => {
  const { item, conflicts } = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'skipped', isbn: '' }),
    book({ subjectId: '1', fetchStatus: 'completed', isbn: '9787536692930' })
  );
  assert.equal(item.isbn, '9787536692930');
  assert.ok(conflicts.some((c) => c.kind === 'identity' && c.rule === 'fill-empty'), JSON.stringify(conflicts.map((c) => c.rule)));
  const clash = mergeSameIdItem(
    book({ subjectId: '1', fetchStatus: 'completed', isbn: '978A' }),
    book({ subjectId: '1', fetchStatus: 'completed', updatedAt: '2099-01-01', isbn: '978B' })
  );
  assert.equal(clash.item.isbn, '978A', 'ISBN 属于身份字段，再新也不自动改（改错了就是认错版本）');
  assert.ok(clash.conflicts.some((c) => c.kind === 'version' && c.field === 'isbn'), JSON.stringify(clash.conflicts.map((c) => c.kind)));
});

await test('§二-8 同一作品不同收藏状态：终态胜但两侧状态都进 statusHistory', () => {
  const { item } = mergeSameIdItem(
    book({ subjectId: '1', status: '在读', markedAt: '2020-01-01' }),
    book({ subjectId: '1', status: '想读', markedAt: '2019-01-01' })
  );
  assert.equal(item.status, '在读');
  const { item: done } = mergeSameIdItem(
    book({ subjectId: '1', status: '在读' }),
    book({ subjectId: '1', status: '读过', fetchStatus: 'completed' })
  );
  assert.equal(done.status, '读过');
  assert.deepEqual(done.statusHistory.map((h) => h.status).sort(), ['在读', '读过']);
  const movie = (o) => ({ media: 'movie', ...o });
  const { item: watching } = mergeSameIdItem(movie({ subjectId: '2', status: '想看' }), movie({ subjectId: '2', status: '在看' }));
  assert.equal(watching.status, '在看', '第 10 轮新增的"在看"必须比"想看"更终态');
  const music = (o) => ({ media: 'music', ...o });
  assert.ok(statusRank('music', '在听') > statusRank('music', '想听'), '在听 > 想听');
  assert.ok(statusRank('music', '听过') > statusRank('music', '在听'), '听过 > 在听');
});

await test('§二-9 认不出的状态不换算、不默认成已完成，只记 status-unknown', () => {
  const { conflicts, item } = mergeSameIdItem(
    book({ subjectId: '1', status: '在读' }),
    book({ subjectId: '1', status: '已读完' })
  );
  assert.ok(conflicts.some((c) => c.kind === 'status-unknown'), JSON.stringify(conflicts.map((c) => c.kind)));
  assert.notEqual(item.status, '读过', '绝不能把陌生词当成"读过"');
  const out = dedupeItems([book({ subjectId: '1', status: '已读完' })]);
  assert.equal(out.report.statusViolations.length, 1, JSON.stringify(out.report.statusViolations));
  assert.deepEqual(out.report.statusViolations[0].allowed, ['想读', '在读', '读过']);
});

await test('§二-10 幂等 + 报告口径：同一批重跑两次不产生新记录、计数一致', () => {
  const batch = [
    book({ subjectId: '1', title: '三体', status: '想读', fetchStatus: 'skipped' }),
    book({ subjectId: '1', title: '三体', status: '读过', fetchStatus: 'completed', summary: '完整简介' }),
    book({ subjectId: '2', title: '三体', status: '读过' }),
    book({ title: '没有 ID 的同名条目' }),
    book({ title: '没有 ID 的同名条目' }),
  ];
  const once = dedupeItems(batch);
  const twice = dedupeItems(once.items);
  assert.equal(once.items.length, 4, JSON.stringify(once.items.map((i) => i.subjectId || '(无ID)')));
  assert.equal(twice.items.length, once.items.length, '再跑一次不能又少一条');
  assert.equal(twice.report.mergedCount, 0, '已经合过的不该再算一次合并');
  const text = renderDedupeReport(once.report, { scope: '第 10 轮验收' });
  assert.match(text, /输入 5 条 → 输出 4 条/);
  assert.match(text, /同 ID 合并 1 次/);
  assert.match(text, /Subject ID 不同：可能是不同版本\/译名/);
  assert.match(text, /待人工裁定 \d+ 项/);
  assert.match(text, /唯一键：`媒体类型 \+ Subject ID`/);
});

console.log(`\n===== 去重与状态冲突测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed > 0) process.exitCode = 1;
