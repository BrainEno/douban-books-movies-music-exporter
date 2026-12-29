import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import {
  buildHtmlGallery,
  escapeHtml,
  escapeJsonForScript,
  normalizeGalleryItem,
  sanitizeHttpUrl,
} from './src/html-gallery-builder.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== 离线静态 HTML 个人书影音画廊测试（安全性、交互、可访问性与性能） =====\n');

const GALLERY_FIXTURE = [
  {
    media: 'book',
    subjectId: '1001',
    title: '百年孤独',
    author: '加西亚·马尔克斯',
    publisher: '南海出版公司',
    publishDate: '2011-06',
    isbn: '9787544253994',
    collectionStatus: '读过',
    myRating: 5,
    doubanRating: '9.3',
    markedAt: '2025-03-01',
    tags: ['魔幻现实主义', '拉美'],
    comment: '多年以后，面对行刑队。',
    url: 'https://book.douban.com/subject/6082808/',
    cover: 'https://img2.doubanio.com/view/subject/s/public/s6384944.jpg',
  },
  {
    media: 'movie',
    subjectId: '2001',
    title: '花样年华',
    director: '王家卫',
    actors: '梁朝伟 / 张曼玉',
    releaseDate: '2000-09-29',
    collectionStatus: '看过',
    myRating: 5,
    doubanRating: '8.8',
    markedAt: '2024-08-15',
    tags: ['香港', '爱情'],
    comment: '如果多一张船票。',
    url: 'https://movie.douban.com/subject/1291557/',
  },
  {
    media: 'music',
    subjectId: '3001',
    title: 'Loveless',
    performer: 'My Bloody Valentine',
    releaseDate: '1991-11-04',
    collectionStatus: '听过',
    myRating: 4,
    doubanRating: '9.2',
    markedAt: '2025-01-20',
    tags: ['Shoegaze', '摇滚'],
    comment: '音墙美学教科书。',
    visibility: 'private',
    url: 'https://music.douban.com/subject/1400999/',
  },
  {
    media: 'note',
    id: 'n-5001',
    title: '冬日观影随笔',
    publishedAt: '2025-02-14',
    bodyMarkdown: '今天重看了王家卫的旧作，光影与配乐依然克制动人。',
    tags: ['随笔', '香港'],
    url: 'https://www.douban.com/note/5001/',
  },
  {
    media: 'broadcast',
    id: 'b-6001',
    text: '耳机里循环播放 Loveless，窗外在下雨。',
    createdAt: '2025-04-02',
    url: 'https://www.douban.com/people/demo/status/6001/',
  },
];

await test('escapeHtml / escapeJsonForScript / sanitizeHttpUrl 安全边界', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  const escaped = escapeJsonForScript({ payload: '</script><script>alert(1)</script><!--\u2028\u2029' });
  assert.ok(!escaped.includes('</script>'), 'JSON 载荷不得出现裸 </script>');
  assert.ok(!escaped.includes('<!--'), 'JSON 载荷不得出现裸 <!--');
  assert.ok(escaped.includes('\\u003c/script\\u003e'));

  assert.equal(sanitizeHttpUrl('https://book.douban.com/subject/1/'), 'https://book.douban.com/subject/1/');
  assert.equal(sanitizeHttpUrl('http://example.com/a?b=1'), 'http://example.com/a?b=1');
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeHttpUrl('data:text/html,<script>alert(1)</script>'), '');
  assert.equal(sanitizeHttpUrl('vbscript:msgbox(1)'), '');
  assert.equal(sanitizeHttpUrl('file:///etc/passwd'), '');
});

await test('normalizeGalleryItem 统一清洗字段、过滤恶意链接并校验颜色白名单', () => {
  const item = normalizeGalleryItem({
    media: 'book',
    title: '测试书',
    url: 'javascript:alert(1)',
    cover: 'data:image/svg+xml,<svg onload=alert(1)>',
    myRating: '5',
    doubanRating: '8.6',
    tags: '小说 科幻 小说',
    visibility: 'private',
  });
  assert.equal(item.url, '');
  assert.equal(item.cover, '');
  assert.equal(item.myRating, 5);
  assert.equal(item.doubanRating, 8.6);
  assert.deepEqual(item.tags, ['小说', '科幻']);
  assert.equal(item.visibility, 'private');
  assert.match(item.mediaColor, /^#[0-9a-fA-F]{6}$/);
});

await test('buildHtmlGallery 产出零外部依赖单文件 HTML 且去重后记录数与看板完全一致', () => {
  const withDup = [
    ...GALLERY_FIXTURE,
    { ...GALLERY_FIXTURE[0], comment: '' }, // 重复 book 1001
  ];
  const res = buildHtmlGallery(withDup, { ownerName: 'BrainEno', generatedAt: '2026-12-29' });
  assert.equal(res.fileName, 'douban-archive.html');
  assert.equal(res.itemCount, 5, '去重后应为 5 条');
  assert.equal(res.stats.overview.total, 5, '统计看板总数必须与画廊记录数严格一致');
  assert.ok(res.html.startsWith('<!doctype html>'));
  assert.ok(res.html.includes('BrainEno 的豆瓣书影音离线画廊'));
  assert.ok(!/<script[^>]+src=/i.test(res.html), '不得引入任何外部 JS');
  assert.ok(!/<link[^>]+rel=["']stylesheet["']/i.test(res.html), '不得引入任何外部 CSS');
  assert.ok(!res.html.includes('玩过'), '筛选文案不得残留已删除的游戏状态');
  assert.ok(res.html.includes('referrerpolicy="no-referrer"'), '豆瓣外链封面需携带 no-referrer');
});

await test('红队 XSS / HTML / SVG / URL 注入防御：真实 jsdom 执行零脚本泄漏', () => {
  const maliciousItems = [
    {
      media: 'book',
      subjectId: 'xss-1',
      title: '"><img src=x onerror="window.__xss=1">',
      author: '</script><script>window.__xss=2</script>',
      comment: '<svg onload="window.__xss=3"></svg><b>恶意短评</b>',
      summary: '<iframe src="javascript:window.__xss=8"></iframe>',
      tags: ['<script>window.__xss=4</script>', '" onclick="window.__xss=9'],
      url: 'javascript:window.__xss=5',
      cover: 'javascript:window.__xss=6',
      myRating: 5,
      markedAt: '2025-06-01',
    },
  ];
  const { html } = buildHtmlGallery(maliciousItems, {
    title: '<script>window.__xss=7</script>我的画廊',
    generatedAt: '2026-12-29',
  });

  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'file:///douban-archive.html' });
  const { window } = dom;
  const { document } = window;

  assert.equal(window.__xss, undefined, '任何 XSS 载荷都不得被执行');
  const card = document.querySelector('.card');
  assert.ok(card, '恶意条目仍应安全渲染为卡片');
  assert.ok(card.textContent.includes('"><img src=x onerror="window.__xss=1">'), '标题应按纯文本安全展示');
  assert.equal(document.querySelectorAll('a[href^="javascript:"]').length, 0, '不得渲染 javascript: 链接');
  assert.equal(document.querySelectorAll('iframe').length, 0, '简介中的 iframe 不得被解析为真实 DOM');

  // 打开详情弹窗再次验证 XSS 防御
  card.click();
  const modal = document.getElementById('detail-modal');
  assert.ok(modal.classList.contains('open'));
  assert.equal(window.__xss, undefined);
  assert.equal(modal.querySelectorAll('a[href^="javascript:"]').length, 0);
  assert.equal(modal.querySelectorAll('iframe').length, 0);
  dom.window.close();
});

await test('jsdom 真实交互：组合筛选、封面加载失败保留徽章、键盘可访问性与弹窗导航', async () => {
  const { html } = buildHtmlGallery(GALLERY_FIXTURE, { generatedAt: '2026-12-29' });
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'file:///douban-archive.html' });
  const { window } = dom;
  const { document } = window;

  assert.equal(document.querySelectorAll('.card').length, 5);
  assert.ok(document.getElementById('result-count').textContent.includes('5 / 5'));

  // 触发封面图 error 事件：应降级为占位封面，且 .card-badges 徽章必须保留
  const coverImg = document.querySelector('img[data-fallback-idx]');
  assert.ok(coverImg, '百年孤独应渲染封面 img');
  const cardCover = coverImg.closest('.card-cover');
  coverImg.dispatchEvent(new window.Event('error'));
  assert.ok(cardCover.querySelector('.cover-fallback'), '图片失败后应展示纯 CSS 降级封面');
  assert.ok(cardCover.querySelector('.card-badges'), '图片降级不得抹掉卡片媒体/状态徽章');

  // 键盘可访问性：卡片聚焦后按 Enter 打开详情弹窗，按 Escape 关闭
  const firstCard = document.querySelector('.card');
  firstCard.focus();
  firstCard.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  const modal = document.getElementById('detail-modal');
  assert.ok(modal.classList.contains('open'), '按 Enter 应打开详情弹窗');
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.ok(!modal.classList.contains('open'), '按 Escape 应关闭详情弹窗');

  // 组合筛选：媒体=电影 + 评分=5星 + 年份=2024
  document.querySelector('[data-media="movie"]').click();
  const rateSel = document.getElementById('filter-rating');
  rateSel.value = '5';
  rateSel.dispatchEvent(new window.Event('change'));
  const yearSel = document.getElementById('filter-year');
  yearSel.value = '2024';
  yearSel.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelectorAll('.card').length, 1);
  assert.ok(document.querySelector('.card-title').textContent.includes('花样年华'));

  // 重置并切换列表视图，验证列表视图封面失败降级
  document.getElementById('btn-reset-filters').click();
  document.getElementById('btn-view-toggle').click();
  assert.equal(document.querySelectorAll('.list-row').length, 5);
  const listImg = document.querySelector('img[data-list-fallback-idx]');
  assert.ok(listImg, '列表视图有封面的条目应带降级索引');
  const thumbWrap = listImg.parentNode;
  listImg.dispatchEvent(new window.Event('error'));
  assert.equal(thumbWrap.querySelector('img'), null, '列表封面失败后应移除破损 img 并降级为文字首字');
  assert.equal(thumbWrap.textContent.trim(), '百');

  // 统计看板标签点击跳回画廊并筛选
  document.getElementById('btn-mode-analytics').click();
  assert.ok(document.getElementById('view-analytics').querySelectorAll('svg').length >= 3);
  document.querySelector('[data-analytics-tag="香港"]').click();
  assert.ok(!document.getElementById('view-gallery').classList.contains('hidden'));
  assert.equal(document.querySelectorAll('.list-row').length, 2, '花样年华与冬日观影随笔均含香港标签');

  // 深色模式切换
  document.getElementById('btn-theme').click();
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');

  dom.window.close();
});

await test('大型档案性能与分页验证：3,000 条记录构建与首次渲染在合理耗时内完成', () => {
  const bigItems = [];
  const medias = ['book', 'movie', 'music'];
  for (let i = 0; i < 3000; i++) {
    const media = medias[i % 3];
    bigItems.push({
      media,
      subjectId: String(100000 + i),
      title: `大型档案测试条目 ${i}`,
      author: `创作者 ${(i % 50) + 1}`,
      collectionStatus: media === 'book' ? '读过' : media === 'movie' ? '看过' : '听过',
      myRating: (i % 5) + 1,
      doubanRating: String((6 + (i % 35) * 0.1).toFixed(1)),
      markedAt: `202${i % 6}-${String((i % 12) + 1).padStart(2, '0')}-15`,
      tags: [`标签${i % 20}`, '性能测试'],
      comment: `第 ${i} 条短评记录`,
    });
  }

  const t0 = Date.now();
  const res = buildHtmlGallery(bigItems, { generatedAt: '2026-12-29' });
  const buildMs = Date.now() - t0;
  assert.equal(res.itemCount, 3000);
  assert.ok(buildMs < 5000, `3,000 条构建耗时应 < 5000ms，实际 ${buildMs}ms`);

  const t1 = Date.now();
  const dom = new JSDOM(res.html, { runScripts: 'dangerously', url: 'file:///douban-archive.html' });
  const initMs = Date.now() - t1;
  const { document } = dom.window;

  // 首批仅渲染 PAGE_SIZE=48 张卡片，避免一次性塞入 3,000 个 DOM 节点卡顿
  assert.equal(document.querySelectorAll('.card').length, 48);
  assert.ok(document.getElementById('result-count').textContent.includes('3000 / 3000'));
  assert.ok(!document.getElementById('load-more-wrap').classList.contains('hidden'));
  assert.ok(initMs < 8000, `3,000 条画廊初始化耗时应 < 8000ms，实际 ${initMs}ms`);

  // 点击加载更多应增量渲染到 96 张
  document.getElementById('btn-load-more').click();
  assert.equal(document.querySelectorAll('.card').length, 96);

  dom.window.close();
});

console.log(`\n===== 离线静态 HTML 画廊测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
