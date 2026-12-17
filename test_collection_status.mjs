// ============================================================
// 收藏状态模型测试（第 10 轮 §一-7 + §五 状态测试矩阵）
//
// 守的三条红线：
//   1. 三档状态（想/在/完成）与豆瓣 URL 路径、中文标签、内部枚举**一一对应且只有一个来源**；
//   2. 认不出的状态绝不默认成"已完成"或"未知"——要能被上层如实报出来；
//   3. 筛选是"选择哪些抓/哪些导"，不是"抓完悄悄丢数据"：
//      无状态的条目与无法识别的状态一律放行 + 回报，绝不静默删。
// ============================================================

import assert from 'node:assert/strict';
import {
  STATUS_CODES,
  STATUS_MEDIA,
  MEDIA_STATUSES,
  isStatusMedia,
  statusesOf,
  statusCodesOf,
  statusLabelsOf,
  labelForCode,
  codeForLabel,
  normalizeCollectionStatus,
  statusFromListUrl,
  statusTaskKey,
  mediaCodeFromTaskKey,
  resolveStatusSelection,
  itemMatchesStatusSelection,
  describeStatusDistribution,
  pushStatusHistory,
  filterItemsByCollectionStatus,
  describeStatusFilter,
} from './src/collection-status.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

console.log('\n--- A. 三媒体 × 三状态的映射表（§八 要求给出 3×3 表） ---');

await test('A.1 每类媒体恰好三档：wish / do / collect', () => {
  assert.deepEqual(STATUS_MEDIA, ['book', 'movie', 'music']);
  assert.deepEqual(STATUS_CODES, ['wish', 'do', 'collect']);
  for (const media of STATUS_MEDIA) {
    assert.deepEqual(statusCodesOf(media), ['wish', 'do', 'collect'], media);
    assert.equal(statusesOf(media).length, 3, media);
  }
});

await test('A.2 中文标签与豆瓣页面用词一致', () => {
  assert.deepEqual(statusLabelsOf('book'), ['想读', '在读', '读过']);
  assert.deepEqual(statusLabelsOf('movie'), ['想看', '在看', '看过']);
  assert.deepEqual(statusLabelsOf('music'), ['想听', '在听', '听过']);
  // 大小写与空值都要稳（调用点从 DOM/存档里拿到的东西不可信）
  assert.deepEqual(statusLabelsOf('BOOK'), ['想读', '在读', '读过']);
  assert.deepEqual(statusLabelsOf(''), []);
  assert.deepEqual(statusLabelsOf(undefined), []);
});

await test('A.3 路径就是豆瓣列表页的状态段（抓取入口用它拼 URL）', () => {
  assert.deepEqual(
    statusesOf('book').map((s) => s.path),
    ['wish', 'do', 'collect']
  );
  assert.deepEqual(
    statusesOf('music').map((s) => s.path),
    ['wish', 'do', 'collect']
  );
  for (const media of STATUS_MEDIA) {
    for (const s of MEDIA_STATUSES[media]) {
      assert.equal(labelForCode(media, s.code), s.label);
      assert.equal(codeForLabel(media, s.label), s.code);
    }
  }
});

await test('A.4 非书影音媒体没有收藏状态（日记/广播不能被状态筛掉）', () => {
  assert.equal(isStatusMedia('note'), false);
  assert.equal(isStatusMedia('broadcast'), false);
  assert.equal(isStatusMedia('book'), true);
  assert.equal(labelForCode('note', 'wish'), '');
});

console.log('\n--- B. 历史/别名/脏值兼容（§一-7 不许默认成已完成或未知） ---');

await test('B.1 英文旧写法认得，并且换算成该媒体自己的中文词', () => {
  assert.equal(codeForLabel('book', 'reading'), 'do');
  assert.equal(codeForLabel('movie', 'watching'), 'do');
  assert.equal(codeForLabel('music', 'listening'), 'do');
  assert.equal(codeForLabel('book', 'to-read'), 'wish');
  assert.equal(codeForLabel('movie', 'finished'), 'collect');
  assert.equal(labelForCode('movie', codeForLabel('movie', 'watching')), '在看');
});

await test('B.2 枚举名本身也能读进来（存档里存的是 code 而不是中文）', () => {
  for (const media of STATUS_MEDIA) {
    for (const code of STATUS_CODES) {
      assert.equal(codeForLabel(media, code), code, `${media}/${code}`);
      assert.equal(codeForLabel(media, code.toUpperCase()), code, `${media}/${code} 大写`);
    }
  }
});

await test('B.3 空值 / 空白 / null / undefined：known=false 且原因是 empty-status，绝不给个默认状态', () => {
  for (const raw of ['', '   ', null, undefined]) {
    const n = normalizeCollectionStatus('book', raw);
    assert.equal(n.known, false, JSON.stringify(raw));
    assert.equal(n.code, '');
    assert.equal(n.label, '');
    assert.equal(n.reason, 'empty-status');
  }
});

await test('B.4 跨媒体的状态词不换算：标出来属于谁，交回上层报告', () => {
  const n = normalizeCollectionStatus('movie', '读过');
  assert.equal(n.known, false);
  assert.equal(n.raw, '读过');
  assert.equal(n.reason, 'status-belongs-to-book', n.reason);
  const n2 = normalizeCollectionStatus('book', '听过');
  assert.equal(n2.reason, 'status-belongs-to-music');
  const n3 = normalizeCollectionStatus('music', '想看');
  assert.equal(n3.reason, 'status-belongs-to-movie');
});

await test('B.5 完全陌生的值：unrecognized-status，不是 unknown、更不是 completed', () => {
  const n = normalizeCollectionStatus('book', '已完成');
  assert.equal(n.known, false);
  assert.equal(n.code, '');
  assert.equal(n.reason, 'unrecognized-status', n.reason);
  assert.ok(!/unknown|completed/.test(n.reason), '不许把脏值偷偷归类成"未知/已完成"');
});

await test('B.6 豆列是合法来源，不是脏状态', () => {
  const n = normalizeCollectionStatus('movie', '豆列');
  assert.equal(n.known, false);
  assert.equal(n.reason, 'doulist-status', n.reason);
});

await test('B.7 日记/广播带状态也不算污染（媒体本身没有状态维度）', () => {
  assert.equal(normalizeCollectionStatus('note', '').reason, 'media-without-status');
  assert.equal(normalizeCollectionStatus('broadcast', '读过').reason, 'media-without-status');
});

console.log('\n--- C. URL → 状态（抓取入口的解析） ---');

await test('C.1 从收藏页 URL 反推媒体与状态', () => {
  assert.deepEqual(statusFromListUrl('https://book.douban.com/people/x/wish?start=0'), { media: 'book', code: 'wish', path: 'wish' });
  assert.deepEqual(statusFromListUrl('https://book.douban.com/people/x/do'), { media: 'book', code: 'do', path: 'do' });
  assert.deepEqual(statusFromListUrl('https://movie.douban.com/people/x/collect?start=30'), { media: 'movie', code: 'collect', path: 'collect' });
  assert.deepEqual(statusFromListUrl('https://music.douban.com/people/x/doing').code, '', '没这个状态路径就不猜');
});

await test('C.2 status 查询参数能覆盖路径；参数认不出时退回路径，不猜', () => {
  assert.deepEqual(statusFromListUrl('https://movie.douban.com/people/x/collect?status=%E5%9C%A8%E7%9C%8B'), {
    media: 'movie',
    code: 'do',
    path: 'collect',
  });
  // 豆瓣历史上还有 status=V 这种单字母值：本脚本没在真机上验证过它，
  // 所以不换算，但也不能因此把整条 URL 判成"没有状态"——路径 collect 是看得见的。
  assert.equal(statusFromListUrl('https://movie.douban.com/people/x/collect?status=V').code, 'collect');
});

await test('C.3 坏 URL / 空串不炸', () => {
  assert.deepEqual(statusFromListUrl(''), { media: '', code: '', path: '' });
  // 相对路径被 URL 编码成 not%20a%20url：它不属于任何状态段，code 必须是空（不能猜成 wish）
  assert.deepEqual(statusFromListUrl('not a url', 'book'), { media: 'book', code: '', path: 'not%20a%20url' });
  assert.equal(statusFromListUrl('https://www.douban.com/people/x/', 'movie').code, '', '个人主页不是状态列表页');
});

console.log('\n--- D. 任务键与状态键互转 ---');

await test('D.1 statusTaskKey / mediaCodeFromTaskKey 往返一致', () => {
  for (const media of STATUS_MEDIA) {
    for (const code of STATUS_CODES) {
      const key = statusTaskKey(media, code);
      assert.equal(key, `${media}-${code}`);
      assert.deepEqual(mediaCodeFromTaskKey(key), { media, code });
    }
  }
});

await test('D.2 认不出的任务键返回空而不是硬套一个媒体', () => {
  assert.deepEqual(mediaCodeFromTaskKey('notes'), { media: '', code: '' });
  assert.deepEqual(mediaCodeFromTaskKey('book-done'), { media: '', code: '' }, '旧写法 done 不能冒充 collect');
  assert.deepEqual(mediaCodeFromTaskKey(''), { media: '', code: '' });
  assert.deepEqual(mediaCodeFromTaskKey(null), { media: '', code: '' });
});

console.log('\n--- E. 选择解析（UI 与导出层共用） ---');

await test('E.1 单个状态：只勾一个就只有一个', () => {
  const r = resolveStatusSelection('book', ['想读']);
  assert.deepEqual(r.codes, ['wish']);
  assert.deepEqual(r.labels, ['想读']);
  assert.deepEqual(r.unknown, []);
});

await test('E.2 两个 / 三个组合，且顺序按媒体自己的状态顺序（不是用户点击顺序）', () => {
  assert.deepEqual(resolveStatusSelection('book', ['读过', '想读']).codes, ['wish', 'collect']);
  assert.deepEqual(resolveStatusSelection('movie', ['看过', '在看', '想看']).codes, ['wish', 'do', 'collect']);
  assert.deepEqual(resolveStatusSelection('music', ['在听']).codes, ['do']);
});

await test('E.3 布尔表与 all 都支持（调用点三种形状都有）', () => {
  assert.deepEqual(resolveStatusSelection('book', { wish: true, do: false, collect: true }).codes, ['wish', 'collect']);
  assert.deepEqual(resolveStatusSelection('movie', 'all').codes, ['wish', 'do', 'collect']);
  assert.deepEqual(resolveStatusSelection('movie', undefined).codes, ['wish', 'do', 'collect'], '缺省 = 全要（默认零配置要拿到完整结果）');
});

await test('E.4 空数组 = 一个都没勾（不是全选）：UI 要据此拦住开始', () => {
  assert.deepEqual(resolveStatusSelection('book', []).codes, []);
  assert.deepEqual(resolveStatusSelection('book', {}).codes, []);
});

await test('E.5 混入陌生词：认得出的照常生效，认不出的单独回报', () => {
  const r = resolveStatusSelection('book', ['想读', '已读完', '  ', '在读']);
  assert.deepEqual(r.codes, ['wish', 'do']);
  assert.deepEqual(r.unknown, ['已读完'], `陌生状态词必须被点名：${JSON.stringify(r.unknown)}`);
});

await test('E.6 别的媒体的状态词在本媒体里算陌生词（不跨媒体换算）', () => {
  const r = resolveStatusSelection('music', ['在看']);
  assert.deepEqual(r.codes, []);
  assert.deepEqual(r.unknown, ['在看']);
});

console.log('\n--- F. 条目级筛选（导出阶段复用，§一-6） ---');

function book(status, over = {}) {
  return { media: 'book', title: '书', status, ...over };
}

await test('F.1 命中/未命中都按状态判定', () => {
  const sel = { book: resolveStatusSelection('book', ['想读', '读过']) };
  assert.equal(itemMatchesStatusSelection(book('想读'), sel).keep, true);
  assert.equal(itemMatchesStatusSelection(book('在读'), sel).keep, false);
  assert.equal(itemMatchesStatusSelection(book('读过'), sel).keep, true);
});

await test('F.2 空选择 = 不过滤（不是全删）', () => {
  assert.deepEqual(itemMatchesStatusSelection(book('读过'), {}), { keep: true, note: '' });
  assert.equal(itemMatchesStatusSelection(book('读过'), { book: resolveStatusSelection('book', []) }).keep, true);
});

await test('F.3 无状态的条目不被状态筛选删掉（豆列/日记/广播）', () => {
  const sel = { book: resolveStatusSelection('book', ['读过']) };
  assert.equal(itemMatchesStatusSelection({ media: 'note', title: '日记' }, sel).keep, true);
  assert.equal(itemMatchesStatusSelection({ media: 'book', title: '无状态条目', status: '' }, sel).keep, true, '列表页没标状态的条目不能被静默丢掉');
  assert.match(itemMatchesStatusSelection({ media: 'book', title: 'x', status: '' }, sel).note, /empty-status/);
});

await test('F.4 无法识别的状态默认放行并回报（宁可多留也不误删）', () => {
  const sel = { book: resolveStatusSelection('book', ['读过']) };
  const r = itemMatchesStatusSelection(book('已读完'), sel);
  assert.equal(r.keep, true);
  assert.match(r.note, /unrecognized-status/);
});

await test('F.5 历史英文值也能筛（用户旧存档里的状态可能是英文）', () => {
  const sel = { movie: resolveStatusSelection('movie', ['在看']) };
  assert.equal(itemMatchesStatusSelection({ media: 'movie', status: 'watching' }, sel).keep, true);
  assert.equal(itemMatchesStatusSelection({ media: 'movie', status: '看过' }, sel).keep, false);
});

await test('F.6 状态筛选只作用于书影音：日记广播整批放行', () => {
  const sel = { book: resolveStatusSelection('book', ['读过']), movie: resolveStatusSelection('movie', ['看过']) };
  for (const item of [
    { media: 'note', status: '' },
    { media: 'broadcast', status: '' },
    { media: 'mixed', status: '豆列' },
  ]) {
    assert.equal(itemMatchesStatusSelection(item, sel).keep, true, JSON.stringify(item));
  }
});

console.log('\n--- G. 分布统计与状态历史（导出说明与去重报告都靠它） ---');

await test('G.1 分布给出每档条数，脏值单列且不并进任何一档', () => {
  const out = describeStatusDistribution([
    book('读过'),
    book('读过'),
    book('想读'),
    book('在读'),
    book(''),
    book('已读完'),
    { media: 'movie', status: '在看' },
    { media: 'note', status: '' },
  ]);
  assert.deepEqual(out.distribution.book, { collect: 2, wish: 1, do: 1, '(无法识别)': 2 });
  assert.deepEqual(out.distribution.movie, { do: 1 });
  assert.equal(out.distribution.note, undefined, '日记不参与状态统计');
  assert.equal(out.unknown.length, 2, JSON.stringify(out.unknown));
  assert.deepEqual(
    out.unknown.map((u) => u.reason).sort(),
    ['empty-status', 'unrecognized-status']
  );
});

await test('G.2 状态历史只追加不覆盖：同一 ID 的三次变化都留得下', () => {
  let item = book('想读');
  item = pushStatusHistory(item, '想读', '2024-01-01T00:00:00.000Z');
  item = pushStatusHistory(item, '在读', '2024-02-01T00:00:00.000Z');
  item = pushStatusHistory(item, '在读', '2024-02-02T00:00:00.000Z');
  item = pushStatusHistory(item, '读过', '2024-03-01T00:00:00.000Z');
  assert.deepEqual(
    item.statusHistory.map((h) => h.status),
    ['想读', '在读', '读过']
  );
  assert.equal(item.statusHistory[0].seenAt, '2024-01-01T00:00:00.000Z');
  assert.equal(book('想读').statusHistory, undefined, '不推就不该凭空长出来');
});

await test('G.3 模型表是冻结的：UI 改一处不会污染下一次备份', () => {
  assert.ok(Object.isFrozen(MEDIA_STATUSES));
  assert.ok(Object.isFrozen(MEDIA_STATUSES.book));
  assert.ok(Object.isFrozen(MEDIA_STATUSES.book[0]));
  assert.throws(() => {
    'use strict';
    MEDIA_STATUSES.book[0].label = '被我改坏了';
  }, TypeError);
  assert.equal(statusLabelsOf('book')[2], '读过');
});

console.log('\n--- H. 导出阶段筛选（§一-6：不改动存档、格式一致） ---');

await test('H.1 从全量存档里只导两档：想读 + 读过，在读被留在存档里', () => {
  const archive = [
    book('想读', { subjectId: '1' }),
    book('在读', { subjectId: '2' }),
    book('读过', { subjectId: '3' }),
    { media: 'movie', status: '看过', subjectId: 'm1' },
  ];
  const snapshot = JSON.stringify(archive);
  const out = filterItemsByCollectionStatus(archive, { book: ['想读', '读过'] });
  assert.deepEqual(out.items.map((i) => i.subjectId), ['1', '3', 'm1'], JSON.stringify(out.items.map((i) => i.subjectId)));
  assert.equal(out.droppedCount, 1);
  assert.equal(out.keptCount, 3);
  assert.equal(JSON.stringify(archive), snapshot, '筛选绝不能改动/删除底层存档条目');
  assert.notEqual(out.items, archive, '必须返回新数组，不能原地改存档的数组');
  assert.equal(out.items[0], archive[0], '条目对象本身保持原引用（不做无谓深拷贝，也证明没有改写它）');
  assert.equal(out.byMedia.book.total, 3);
  assert.deepEqual(out.byMedia.book.byStatus, { wish: 1, do: 1, collect: 1 });
});

await test('H.2 每类媒体各选各的：movie/music 的选择互不影响', () => {
  const out = filterItemsByCollectionStatus(
    [
      book('在读', { subjectId: 'b1' }),
      { media: 'movie', status: '在看', subjectId: 'm1' },
      { media: 'movie', status: '看过', subjectId: 'm2' },
      { media: 'music', status: '在听', subjectId: 's1' },
      { media: 'music', status: '想听', subjectId: 's2' },
    ],
    { book: ['do'], movie: ['do'], music: ['wish'] }
  );
  assert.deepEqual(out.items.map((i) => i.subjectId).sort(), ['b1', 'm1', 's2']);
});

await test('H.3 未出现在选择表里的媒体 = 不筛（绝不能凭空清掉用户的电影）', () => {
  const out = filterItemsByCollectionStatus(
    [book('读过'), { media: 'movie', status: '想看' }, { media: 'music', status: '听过' }],
    { book: ['collect'] }
  );
  assert.equal(out.items.length, 3, JSON.stringify(out.items.map((i) => i.media)));
  assert.equal(out.applied, true);
});

await test('H.4 空选择表 = 完全不过滤（applied=false，导出全量）', () => {
  const out = filterItemsByCollectionStatus([book('读过'), book('在读')], {});
  assert.equal(out.applied, false);
  assert.equal(out.items.length, 2);
  assert.equal(out.droppedCount, 0);
});

await test('H.5 日记/广播不参与状态筛选（选了什么状态都不该少一条日记）', () => {
  const out = filterItemsByCollectionStatus(
    [book('读过'), { media: 'note', title: '一篇日记' }, { media: 'broadcast', title: '一条广播' }],
    { book: ['collect'] }
  );
  assert.equal(out.items.length, 3);
  assert.equal(out.droppedCount, 0);
});

await test('H.6 某个状态 0 条数据：不报错，报告里如实给出 0', () => {
  const out = filterItemsByCollectionStatus([book('读过')], { book: ['想读'] });
  assert.equal(out.items.length, 0);
  assert.equal(out.droppedCount, 1);
  assert.deepEqual(out.byMedia.book.byStatus, { collect: 1 });
  assert.equal(out.byMedia.book.kept, 0);
});

await test('H.7 无法识别的状态保留并回报（宁可多导也不误删）', () => {
  const out = filterItemsByCollectionStatus([book('已读完', { subjectId: '1' }), book('读过', { subjectId: '2' })], { book: ['collect'] });
  assert.deepEqual(out.items.map((i) => i.subjectId), ['1', '2']);
  assert.equal(out.unknown.length, 1, JSON.stringify(out.unknown));
});

await test('H.8 一句话说明：筛了什么、留了多少、没筛时说清楚', () => {
  const out = filterItemsByCollectionStatus([book('读过'), book('在读')], { book: ['collect'] });
  assert.equal(describeStatusFilter({ book: resolveStatusSelection('book', ['collect']) }, out), '按收藏状态筛选 书籍：读过，保留 1 条，筛掉 1 条');
  const all = filterItemsByCollectionStatus([book('读过')], {});
  assert.equal(describeStatusFilter({}, all), '未按收藏状态筛选（全部导出）');
});


await test('H.9 两种调用形状都要接住：装配层传的是代码数组，不是戳记对象（第 10 轮自查）', () => {
  // 生产代码里 describeStatusFilter 收到的就是 `{book:['wish','collect']}` 这种当场勾选结果。
  // 旧实现只认 `{codes,labels}`，于是单类别导出在筛完那一刻抛
  // "Cannot read properties of undefined (reading 'length')"——整次导出报"运行失败"。
  const out = filterItemsByCollectionStatus([book('读过'), book('想读'), book('在读')], { book: ['wish', 'collect'] });
  assert.equal(
    describeStatusFilter({ book: ['wish', 'collect'] }, out),
    '按收藏状态筛选 书籍：想读+读过，保留 2 条，筛掉 1 条',
    '数组形状（真实调用形状）必须能出文案，不能抛'
  );
  const stamped = filterItemsByCollectionStatus([book('读过')], { book: ['collect'] });
  assert.equal(
    describeStatusFilter({ book: resolveStatusSelection('book', ['collect']) }, stamped),
    '按收藏状态筛选 书籍：读过，保留 1 条'
  );
  // 空数组 = 该类不筛（不是"全删"），文案要说清楚，别让用户以为数据没了
  assert.match(describeStatusFilter({ movie: [] }, null), /电影：未选（该类不筛）/);
  for (const bad of [null, undefined, {}, { book: null }, { book: 'all' }]) {
    assert.doesNotThrow(() => describeStatusFilter(bad, null), `输入 ${JSON.stringify(bad)} 不许抛`);
  }
  assert.equal(describeStatusFilter({ book: 'all' }, null), '未按收藏状态筛选（全部导出）', '全选＝没筛，别写成筛过');
});

console.log(`\n===== 收藏状态模型测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed) process.exit(1);
