// ============================================================
// src/broadcast-parser.mjs 单元测试
//
// 被测对象是**纯解析层**：输入是 jsdom 加载的真实 HTML 夹具
// （tests/fixtures/e2e/broadcast-list.html，结构出处见该文件头注释与
// src/broadcast-parser.mjs 的 [E1]–[E4]），输出是可 JSON 序列化的记录。
//
// 三条硬要求来自任务书，逐条有断言守着：
//   1. 不得把 DOM 节点或不可序列化对象放进结果   → B.6 用 JSON 往返证明
//   2. 单个字段缺失不能让整条解析失败            → B.7/B.8
//   3. 已删除/不可见/异常时间要有明确状态        → B.9/B.10
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';
import {
  parseBroadcastItems,
  parseBroadcastItem,
  parseBroadcastTime,
  detectBroadcastListPage,
  findBroadcastItems,
  broadcastStateKey,
  upgradeImageUrl,
  BROADCAST_ITEM_SELECTORS,
  BROADCAST_ACTIVITY,
  PARSE_STATUS,
} from './src/broadcast-parser.mjs';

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

const FIXTURE_DIR = path.join(process.cwd(), 'tests', 'fixtures', 'e2e');
function loadDoc(name, url) {
  const html = fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf-8');
  return new JSDOM(html, { url: url || 'https://www.douban.com/people/test/statuses?start=0' }).window.document;
}

// 固定"现在"，相对时间的断言才可重复（2026-11-05 12:00 UTC = 北京时间 20:00）
const NOW = new Date(Date.UTC(2026, 10, 5, 12, 0, 0));

const doc = loadDoc('broadcast-list.html');
const parsed = parseBroadcastItems(doc, { now: NOW });
const byId = (id) => parsed.items.find((i) => i.broadcastId === String(id));

// ============================================================
// A. 页面识别与列表结构
// ============================================================
console.log('\n--- A. 页面识别 ---');

await test('A.1 正常广播页识别为 OK，并找到 .stream-items 容器', () => {
  const d = detectBroadcastListPage(doc);
  assert.equal(d.status, PARSE_STATUS.OK, d.reason);
  assert.ok(d.container, '应找到列表容器');
  assert.equal(d.container.className.includes('stream-items'), true);
});

await test('A.2 条目数与去重后数量都对（夹具 9 条，无重复）', () => {
  assert.equal(findBroadcastItems(doc).length, 9, 'DOM 里应有 9 个条目节点');
  assert.equal(parsed.items.length, 9, `解析结果应有 9 条，实际 ${parsed.items.length}`);
  assert.deepEqual(parsed.duplicateIds, []);
});

await test('A.3 选择器候选必须包含线上结构与旧结构两套（改版不至于全线失效）', () => {
  assert.ok(BROADCAST_ITEM_SELECTORS.some((s) => s.includes('new-status')), '缺少当前结构选择器');
  assert.ok(BROADCAST_ITEM_SELECTORS.some((s) => s.includes('status-item')), '缺少旧结构选择器');
  assert.ok(BROADCAST_ITEM_SELECTORS.some((s) => s.includes('data-sid')), '缺少按属性兜底的选择器');
});

await test('A.4 登录墙不能被当成"没有广播"（BLOCKED）', () => {
  const loginDoc = loadDoc('broadcast-login.html');
  const d = detectBroadcastListPage(loginDoc);
  assert.equal(d.status, PARSE_STATUS.BLOCKED, `登录页应判为 BLOCKED，实际 ${d.status}/${d.reason}`);
  const r = parseBroadcastItems(loginDoc);
  assert.equal(r.blocked, true);
  assert.equal(r.items.length, 0, '被挡住时不应产出任何条目');
});

await test('A.5 正常但空的广播页判为 EMPTY 语义（结构在、条目 0），与结构不匹配区分开', () => {
  const emptyDoc = loadDoc('broadcast-empty.html');
  const d = detectBroadcastListPage(emptyDoc);
  assert.equal(d.status, PARSE_STATUS.OK, `有容器就该算识别成功：${d.reason}`);
  const r = parseBroadcastItems(emptyDoc);
  assert.equal(r.items.length, 0);
  assert.equal(r.structureMismatch, false, '空列表不是结构不匹配');
});

await test('A.6 结构完全不符（没有 stream-items 也没有 data-sid）判 STRUCTURE_MISMATCH', () => {
  const badDoc = new JSDOM('<html><body><div id="content"><p>这里是小组首页</p></div></body></html>', {
    url: 'https://www.douban.com/group/',
  }).window.document;
  const r = parseBroadcastItems(badDoc);
  assert.equal(r.structureMismatch, true);
  assert.equal(r.items.length, 0);
});

// ============================================================
// B. 各类广播的数据结构
// ============================================================
console.log('\n--- B. 广播条目解析 ---');

await test('B.1 「说句话」：正文/活动名/绝对时间/permalink 都齐', () => {
  const it = byId(4001);
  assert.ok(it, '4001 应被解析');
  assert.equal(it.media, 'broadcast');
  assert.equal(it.mediaType, 'broadcast');
  assert.equal(it.activityKind, 'text');
  assert.match(it.bodyText, /阳台的多肉换完了盆/);
  assert.equal(it.publishedAt, '2026-11-02T13:14:03.000Z', 'title 里的北京时间 21:14 应换算成 UTC 13:14');
  assert.equal(it.publishedAtSource, 'title');
  assert.equal(it.link, 'https://www.douban.com/people/test/status/4001/');
  assert.equal(it.author, '我自己');
  assert.equal(it.fetchStatus, 'completed');
});

await test('B.2 只有图片、没有正文的广播：图片进 images，title 用活动名兜底', () => {
  const it = byId(4002);
  assert.ok(it);
  assert.equal(it.bodyText, '', '无正文就是无正文，不能编造');
  assert.equal(it.images.length, 2);
  assert.equal(it.images[0].url, 'https://img3.doubanio.com/view/photo/albumpublic/small/p10001.jpg');
  assert.equal(it.images[0].large, 'https://img3.doubanio.com/view/photo/albumpublic/large/p10001.jpg', 'small → large');
  assert.equal(it.images[0].alt, '换盆的土');
  assert.equal(it.activityKind, 'photo');
  assert.ok(it.title.length > 0, '必须有可辨认的 title');
});

await test('B.3 「推荐网页」：卡片标题/摘要与站外链接都保留为可访问链接', () => {
  const it = byId(4003);
  assert.ok(it);
  assert.equal(it.activityKind, 'link');
  assert.equal(it.subjectRef.title, '多肉配土的几个误区');
  assert.equal(it.subjectRef.url, 'https://www.someblog.com/soil-mix');
  assert.match(it.subjectRef.summary, /颗粒土/);
  const urls = it.embeddedLinks.map((l) => l.url);
  assert.ok(urls.includes('https://www.someblog.com/soil-mix'), `外链应进 embeddedLinks，实际 ${JSON.stringify(urls)}`);
});

await test('B.4 转播：自己的按语与原文分开，原文作者/正文/图片都在 repost 里', () => {
  const it = byId(4004);
  assert.ok(it);
  assert.ok(it.repost, '转发条必须有 repost');
  assert.match(it.bodyText, /这个说法有意思/, '按语必须留在 bodyText');
  assert.equal(it.repost.id, '4000');
  assert.equal(it.repost.author, '友邻甲');
  assert.match(it.repost.text, /植物是需要谈话的/);
  assert.equal(it.repost.images.length, 1);
  // 原文节点里没有 permalink（列表页只给外层时间），应由原文自己的 data-sid 拼出
  // 稳定的 /status/<id>/ 直链 —— 拼成作者主页是错的（那是人不是广播）。
  assert.equal(it.repost.link, 'https://www.douban.com/status/4000/');
  assert.equal(it.repost.authorUrl, 'https://www.douban.com/people/friend_a/');
});

await test('B.5 标记书影音：subjectRef 带条目 URL 与评分，且不被当成新的书影音条目', () => {
  const it = byId(4005);
  assert.ok(it);
  assert.equal(it.media, 'broadcast', '广播里的"读过《瓦尔登湖》"是一条广播，不是图书记录');
  assert.equal(it.subjectRef.url, 'https://book.douban.com/subject/100001/');
  assert.equal(it.subjectRef.rating, 5);
  assert.equal(it.activityKind, 'subject');
});

await test('B.6 结果必须可 JSON 序列化（断点存档要 stringify，塞 DOM 节点会让存档炸掉）', () => {
  const round = JSON.parse(JSON.stringify(parsed.items));
  assert.equal(round.length, parsed.items.length);
  const probe = (obj, keyPath) => {
    if (obj === null || typeof obj !== 'object') return;
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object') {
        // jsdom 节点/DOMTokenList 的特征键
        assert.ok(!('nodeType' in v) || typeof v.nodeType === 'number', `${keyPath}.${k} 疑似 DOM 节点`);
        assert.ok(!(v instanceof Object && v.toString && v.toString() === '[object SVGAnimatedString]'), `${keyPath}.${k} 是 SVG 对象`);
        assert.ok(!('className' in v && 'setAttribute' in v), `${keyPath}.${k} 带 setAttribute，是 DOM 节点`);
        probe(v, `${keyPath}.${k}`);
      }
    }
  };
  probe(round, 'item');
  // 日期也必须是字符串（Date 对象 stringify 后能读回，但排序/比较语义会变，统一 ISO）
  for (const it of round) {
    if (it.publishedAt !== null) assert.equal(typeof it.publishedAt, 'string', 'publishedAt 应为 ISO 字符串');
  }
});

await test('B.7 字段大量缺失（只有一个 .text）也不抛异常，缺什么留空', () => {
  const frag = new JSDOM(
    '<div class="stream-items"><div class="new-status status-wrapper" data-sid="5001"><div class="text">只有一行字</div></div></div>',
    { url: 'https://www.douban.com/people/test/statuses' }
  ).window.document;
  const r = parseBroadcastItems(frag, { now: NOW });
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.bodyText, '只有一行字');
  assert.equal(it.publishedAt, null, '没有时间就是没有，不能拿"现在"顶替（会被时间筛选误判）');
  assert.deepEqual(it.parseNotes || [], ['无法确定发布时间']);
  assert.deepEqual(it.images, []);
  assert.equal(it.repost, null);
});

await test('B.8 没有 data-sid 的条目不丢，但没有 ID 就无法去重 → 记 parseNotes', () => {
  const frag = new JSDOM(
    '<div class="stream-items"><div class="new-status status-wrapper"><div class="bd"><div class="text">无 ID 广播</div></div></div></div>',
    { url: 'https://www.douban.com/people/test/statuses' }
  ).window.document;
  const r = parseBroadcastItems(frag, { now: NOW });
  assert.equal(r.items.length, 1, '不应静默丢弃');
  assert.equal(r.withoutId, 1);
  assert.match(r.items[0].parseNotes.join('|'), /data-sid/);
});

await test('B.9 已删除/不可见的广播状态明确，不被当成"内容为空的正常广播"', () => {
  const it = byId(4008);
  assert.ok(it);
  assert.equal(it.fetchStatus, 'failed', '删除条必须标 failed，否则导出里会出现"成功但空白"的行');
  assert.equal(it.visibility, 'deleted');
  assert.match(it.fetchError, /删除|不可见/);
  assert.match(it.fetchError, /已被删除/, '原始占位文字要留在错误原因里，方便排错');
});

await test('B.10 异常时间（data-time 非数字、title=未知）：内容照常导出，时间留空并说明', () => {
  const it = byId(4009);
  assert.ok(it);
  assert.match(it.bodyText, /时间字段坏掉/);
  assert.equal(it.publishedAt, null);
  assert.equal(it.publishedAtRaw, '未知', '页面原文要保留，便于人工排查');
  assert.match(it.parseNotes.join('|'), /无法识别|无法确定/);  // 实现给出的是「无法识别的时间文本: 未知」，比泛化文案更可排错
  assert.equal(it.fetchStatus, 'completed', '时间坏掉不影响这条广播本身可导出');
});

await test('B.11 同一 data-sid 在页面里重复出现时只留一条（翻页重叠）', () => {
  const frag = new JSDOM(
    '<div class="stream-items">' +
    '<div class="new-status status-wrapper" data-sid="6001"><div class="text">第一条</div></div>' +
    '<div class="new-status status-wrapper" data-sid="6001"><div class="text">重复的第一条</div></div>' +
    '<div class="new-status status-wrapper" data-sid="6002"><div class="text">第二条</div></div>' +
    '</div>',
    { url: 'https://www.douban.com/people/test/statuses' }
  ).window.document;
  const r = parseBroadcastItems(frag, { now: NOW });
  assert.equal(r.items.length, 2);
  assert.deepEqual(r.duplicateIds, ['6001']);
  assert.equal(r.items[0].bodyText, '第一条', '重复时应保留先出现的那条');
});

await test('B.12 广播状态键稳定：同一条在两次解析里键相同（断点续抓靠它判重）', () => {
  const a = byId(4003);
  const b = parseBroadcastItem(findBroadcastItems(doc)[2], { now: NOW });
  assert.equal(broadcastStateKey(a), broadcastStateKey(b));
  assert.equal(broadcastStateKey(a), 'broadcast:4003');
  assert.equal(broadcastStateKey(null), '');
});

await test('B.13 头像/装饰图不进 images（避免导出里出现一堆用户头像）', () => {
  const frag = new JSDOM(
    '<div class="stream-items"><div class="new-status status-wrapper" data-sid="7001">' +
    '<div class="hd"><img src="https://img1.doubanio.com/icon/u12345678-8.jpg"></div>' +
    '<div class="status-images"><img src="https://img3.doubanio.com/view/photo/albumpublic/small/p1.jpg"></div>' +
    '</div></div>',
    { url: 'https://www.douban.com/people/test/statuses' }
  ).window.document;
  const it = parseBroadcastItems(frag, { now: NOW }).items[0];
  assert.equal(it.images.length, 1, `应只留内容图，实际 ${JSON.stringify(it.images)}`);
  assert.match(it.images[0].url, /p1\.jpg/);
});

await test('B.14 upgradeImageUrl 只改缩略图标记，其他 URL 原样返回', () => {
  assert.equal(upgradeImageUrl('https://x/small/a.jpg'), 'https://x/large/a.jpg');
  assert.equal(upgradeImageUrl('https://x/square/a.jpg'), 'https://x/large/a.jpg');
  assert.equal(upgradeImageUrl('https://x/a.jpg'), 'https://x/a.jpg');
  assert.equal(upgradeImageUrl(''), '');
});

// ============================================================
// C. 时间解析（时间筛选的地基）
// ============================================================
console.log('\n--- C. 时间解析 ---');

await test('C.1 绝对时间按北京时间换算 UTC，不受运行机器时区影响', () => {
  const r = parseBroadcastTime({ title: '2024-01-01 00:30:00' }, NOW);
  // 2024-01-01 00:30 CST = 2023-12-31 16:30 UTC —— 这正是"跨日"最容易踩的形态
  assert.equal(r.iso, '2023-12-31T16:30:00.000Z');
  assert.equal(r.source, 'title');
  assert.equal(r.precision, 'second');
});

await test('C.2 data-time（秒/毫秒）优先于文本，且都能解析', () => {
  const sec = parseBroadcastTime({ dataTime: '1700000000', text: '3天前' }, NOW);
  assert.equal(sec.iso, new Date(1700000000 * 1000).toISOString());
  assert.equal(sec.source, 'timestamp');
  const ms = parseBroadcastTime({ dataTime: '1700000000000' }, NOW);
  assert.equal(ms.iso, new Date(1700000000000).toISOString());
});

await test('C.3 相对时间（今天/昨天/N天前）以注入的 now 为基准，可重复', () => {
  const today = parseBroadcastTime({ text: '今天 10:00' }, NOW);
  // 今天 = 北京时间的日历日 0 点 → UTC 是前一天 16:00（这条断言就是把时区口径钉死）
  assert.equal(today.iso, '2026-11-04T16:00:00.000Z');
  const yest = parseBroadcastTime({ text: '昨天' }, NOW);
  assert.equal(yest.iso, '2026-11-03T16:00:00.000Z');
  const n = parseBroadcastTime({ text: '3天前' }, NOW);
  assert.equal(n.iso, '2026-11-01T16:00:00.000Z');
  assert.equal(n.precision, 'day');
});

await test('C.4 「7月26日」这类缺年份写法按当前年补，跨年时回退一年', () => {
  // now=2026-04-01 时看到「7月26日」：广播不可能在未来，只能是**去年**的 7 月 26 日
  const same = parseBroadcastTime({ text: '7月26日' }, new Date(Date.UTC(2026, 3, 1)));
  assert.equal(same.iso, '2025-07-25T16:00:00.000Z');
  const wrapped = parseBroadcastTime({ text: '1月3日' }, new Date(Date.UTC(2026, 0, 20)));
  assert.equal(wrapped.iso, '2026-01-02T16:00:00.000Z', '1月3日 在 1月20日 之前，应取当年');
  const future = parseBroadcastTime({ text: '12月28日' }, new Date(Date.UTC(2026, 0, 20)));
  assert.equal(future.iso, '2025-12-27T16:00:00.000Z', '12月28日 相对 1月20日 是未来 → 应是去年');
});

await test('C.5 非法日期不能悄悄变成另一天（2023-13-45、25 点）', () => {
  for (const bad of ['2023-13-45 10:00', '2023-02-31 08:00', '2023-05-10 25:70']) {
    const r = parseBroadcastTime({ title: bad }, NOW);
    assert.equal(r.iso, null, `${bad} 应判为无法解析，实际 ${r.iso}`);
    assert.ok(r.error, `${bad} 应留下错误说明`);
  }
});

await test('C.6 完全无法识别时 iso=null、raw 保留原文（排错必需），且不抛异常', () => {
  for (const raw of ['', '未知', '最近', null, undefined, 12345, '%%%', '  ']) {
    assert.doesNotThrow(() => parseBroadcastTime({ title: raw, text: raw }, NOW));
  }
  const r = parseBroadcastTime({ text: '未知' }, NOW);
  assert.equal(r.iso, null);
  assert.equal(r.raw, '未知');
  assert.equal(r.source, 'none');
});

await test('C.7 存档恢复用的 ISO 字段优先，且精度可判', () => {
  const r = parseBroadcastTime({ iso: '2026-05-01T10:00:00.000Z', title: '2026-05-01 18:00:00' }, NOW);
  assert.equal(r.iso, '2026-05-01T10:00:00.000Z');
  assert.equal(r.source, 'iso');
  assert.equal(r.precision, 'second');
  const dayOnly = parseBroadcastTime({ iso: '2026-05-01' }, NOW);
  assert.equal(dayOnly.precision, 'day');
});

await test('C.8 中文年月日格式（2026年5月1日 08:20）也能解析', () => {
  const r = parseBroadcastTime({ title: '2026年5月1日 08:20' }, NOW);
  assert.equal(r.iso, '2026-05-01T00:20:00.000Z');
});

await test('C.9 活动类型表覆盖帮助中心列出的主要类型，未知类型归 other 且不丢', () => {
  for (const key of ['status', 'sharing_url', 'miniblog', 'book', 'movie', 'music', 'group/topic', 'follow', 'reshare']) {
    assert.ok(BROADCAST_ACTIVITY[key], `缺少 ${key} 的类型定义`);
    assert.ok(BROADCAST_ACTIVITY[key].label, `${key} 应有中文名`);
  }
  const frag = new JSDOM(
    '<div class="stream-items"><div class="new-status status-wrapper" data-sid="8001" data-atype="audio/unknown_new_type">' +
    '<div class="text">新类型广播</div></div></div>',
    { url: 'https://www.douban.com/people/test/statuses' }
  ).window.document;
  const it = parseBroadcastItems(frag, { now: NOW }).items[0];
  assert.equal(it.activity, 'audio/unknown_new_type', '原始 atype 必须保留');
  assert.equal(it.activityKind, 'other');
  assert.equal(it.fetchStatus, 'completed', '没见过的类型不能被判成失败');
});

// ============================================================
// 运行
// ============================================================
console.log(`\n===== 广播解析测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.filter((r) => r.status === 'FAIL').forEach((r) => console.log(`  ✗ ${r.name}: ${r.error}`));
  process.exit(1);
} else {
  console.log('所有广播解析测试通过。\n');
}
