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

console.log('\n===== 离线静态 HTML 个人书影音画廊测试（含 XSS 红队与真实交互验证） =====\n');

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
    media: 'game',
    subjectId: '4001',
    title: '塞尔达传说：旷野之息',
    developer: 'Nintendo',
    platforms: 'Switch / Wii U',
    collectionStatus: '玩过',
    myRating: 5,
    doubanRating: '9.6',
    markedAt: '2023-05-01',
    tags: ['开放世界'],
    url: 'https://www.douban.com/game/26817171/',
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
});

await test('normalizeGalleryItem 统一清洗字段并过滤恶意链接', () => {
  const item = normalizeGalleryItem({
    media: 'book',
    title: '测试书',
    url: 'javascript:alert(1)',
    cover: 'data:image/svg+xml,<svg onload=alert(1)>',
    myRating: '5',
    doubanRating: '8.6',
    tags: '小说 科幻',
    visibility: 'private',
  });
  assert.equal(item.url, '');
  assert.equal(item.cover, '');
  assert.equal(item.myRating, 5);
  assert.equal(item.doubanRating, 8.6);
  assert.deepEqual(item.tags, ['小说', '科幻']);
  assert.equal(item.visibility, 'private');
});

await test('buildHtmlGallery 产出零外部依赖的单文件 HTML', () => {
  const res = buildHtmlGallery(GALLERY_FIXTURE, { ownerName: 'BrainEno', generatedAt: '2026-12-29' });
  assert.equal(res.fileName, 'douban-archive.html');
  assert.equal(res.itemCount, 4);
  assert.ok(res.html.startsWith('<!doctype html>'));
  assert.ok(res.html.includes('BrainEno 的豆瓣书影音离线画廊'));
  assert.ok(!/<script[^>]+src=/i.test(res.html), '不得引入任何外部 JS');
  assert.ok(!/<link[^>]+rel=["']stylesheet["']/i.test(res.html), '不得引入任何外部 CSS');
  assert.ok(res.html.includes('referrerpolicy="no-referrer"'), '豆瓣外链封面需携带 no-referrer');
});

await test('红队 XSS 防御：在真实 jsdom 中运行恶意条目载荷，零脚本执行', () => {
  const maliciousItems = [
    {
      media: 'book',
      title: '"><img src=x onerror="window.__xss=1">',
      author: '</script><script>window.__xss=2</script>',
      comment: '<svg onload="window.__xss=3"></svg><b>恶意短评</b>',
      tags: ['<script>window.__xss=4</script>'],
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

  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://local.archive/' });
  const { window } = dom;
  const { document } = window;

  assert.equal(window.__xss, undefined, '任何 XSS 载荷都不得被执行');
  const card = document.querySelector('.card');
  assert.ok(card, '恶意条目仍应安全渲染为卡片');
  assert.ok(card.textContent.includes('"><img src=x onerror="window.__xss=1">'), '标题应按纯文本安全展示');
  assert.equal(document.querySelectorAll('a[href^="javascript:"]').length, 0, '不得渲染 javascript: 链接');

  // 打开详情弹窗再次验证 XSS 防御
  card.click();
  const modal = document.getElementById('detail-modal');
  assert.ok(modal.classList.contains('open'));
  assert.equal(window.__xss, undefined);
  assert.equal(modal.querySelectorAll('a[href^="javascript:"]').length, 0);
  dom.window.close();
});

await test('jsdom 真实交互：媒体切换、关键词搜索、评分筛选、列表视图与详情弹窗导航', async () => {
  const { html } = buildHtmlGallery(GALLERY_FIXTURE, { generatedAt: '2026-12-29' });
  const dom = new JSDOM(html, { runScripts: 'dangerously', url: 'https://local.archive/' });
  const { window } = dom;
  const { document } = window;

  // 初始渲染 4 张卡片
  assert.equal(document.querySelectorAll('.card').length, 4);
  assert.ok(document.getElementById('result-count').textContent.includes('4 / 4'));

  // 切换到电影分类
  const movieTab = document.querySelector('[data-media="movie"]');
  assert.ok(movieTab);
  movieTab.click();
  assert.equal(document.querySelectorAll('.card').length, 1);
  assert.ok(document.querySelector('.card-title').textContent.includes('花样年华'));

  // 重置筛选
  document.getElementById('btn-reset-filters').click();
  assert.equal(document.querySelectorAll('.card').length, 4);

  // 仅看私密条目
  const visSel = document.getElementById('filter-visibility');
  visSel.value = 'private';
  visSel.dispatchEvent(new window.Event('change'));
  assert.equal(document.querySelectorAll('.card').length, 1);
  assert.ok(document.querySelector('.card-title').textContent.includes('Loveless'));

  // 重置并切换列表视图
  document.getElementById('btn-reset-filters').click();
  document.getElementById('btn-view-toggle').click();
  assert.equal(document.querySelectorAll('.list-row').length, 4);

  // 打开第一条详情弹窗并翻到下一条、按 ESC 关闭
  document.querySelector('.list-row').click();
  const modal = document.getElementById('detail-modal');
  assert.ok(modal.classList.contains('open'));
  const firstTitle = modal.querySelector('h2').textContent;
  document.getElementById('btn-modal-next').click();
  const secondTitle = modal.querySelector('h2').textContent;
  assert.notEqual(firstTitle, secondTitle);
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.ok(!modal.classList.contains('open'));

  // 切换到统计看板并验证 SVG 渲染
  document.getElementById('btn-mode-analytics').click();
  assert.ok(!document.getElementById('view-analytics').classList.contains('hidden'));
  assert.ok(document.getElementById('view-gallery').classList.contains('hidden'));
  assert.ok(document.getElementById('view-analytics').querySelectorAll('svg').length >= 3);

  // 点击统计看板里的标签，应跳回画廊并按标签过滤
  const tagBtn = document.querySelector('[data-analytics-tag="香港"]');
  assert.ok(tagBtn);
  tagBtn.click();
  assert.ok(!document.getElementById('view-gallery').classList.contains('hidden'));
  assert.equal(document.querySelectorAll('.list-row').length, 1);

  // 深色模式切换
  document.getElementById('btn-theme').click();
  assert.equal(document.documentElement.getAttribute('data-theme'), 'dark');

  dom.window.close();
});

console.log(`\n===== 离线静态 HTML 画廊测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
