import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  EXT_OPEN_PANEL_MESSAGE_TYPE,
  POPUP_QUICK_LINKS,
  classifyDoubanTabUrl,
  formatExtensionVersion,
} from './src/extension-popup-logic.mjs';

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

console.log('\n===== Chrome / Edge MV3 扩展 Popup 增强测试（Issue #32） =====\n');

await test('formatExtensionVersion 归一化版本号且不输出过期硬编码', () => {
  assert.equal(formatExtensionVersion('2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('v2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('', '2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('', ''), '本地版');
});

await test('classifyDoubanTabUrl 精准识别 12 种豆瓣与非豆瓣页面场景', () => {
  const cases = [
    ['https://www.douban.com/mine/', 'home', true, true],
    ['https://www.douban.com/people/braineno/', 'home', true, true],
    ['https://book.douban.com/people/braineno/collect', 'book', true, true],
    ['https://movie.douban.com/people/braineno/wish', 'movie', true, true],
    ['https://music.douban.com/people/braineno/do', 'music', true, true],
    ['https://www.douban.com/people/braineno/notes', 'note', true, true],
    ['https://www.douban.com/people/braineno/statuses', 'broadcast', true, true],
    ['https://www.douban.com/people/braineno/reviews', 'review', true, true],
    ['https://www.douban.com/people/braineno/games?action=collect', 'game', true, true],
    ['https://www.douban.com/people/braineno/drama?action=wish', 'drama', true, true],
    ['https://www.douban.com/doulist/123456/', 'doulist', true, true],
    ['https://movie.douban.com/subject/1291557/', 'douban-other', true, false],
    ['https://github.com/BrainEno', 'non-douban', false, false],
    ['', 'non-douban', false, false],
    ['not-a-valid-url', 'non-douban', false, false],
  ];

  for (const [url, expectedType, expectedDouban, expectedPanel] of cases) {
    const info = classifyDoubanTabUrl(url);
    assert.equal(info.pageType, expectedType, `URL ${url} 应识别为 ${expectedType}`);
    assert.equal(info.isDouban, expectedDouban);
    assert.equal(info.canOpenPanel, expectedPanel);
    assert.ok(info.badge.length > 0);
    assert.ok(info.hint.length > 0);
  }
});

await test('POPUP_QUICK_LINKS 覆盖主页、书影音、日记、广播与扩展品类', () => {
  const ids = POPUP_QUICK_LINKS.map((x) => x.id);
  for (const required of ['mine', 'book', 'movie', 'music', 'note', 'broadcast', 'review', 'game', 'drama']) {
    assert.ok(ids.includes(required), `快捷入口应包含 ${required}`);
  }
  assert.equal(EXT_OPEN_PANEL_MESSAGE_TYPE, 'DBX_OPEN_PANEL');
});

await test('extension/popup.html 源码不再包含硬编码 v2.9.0 且使用构建占位符', () => {
  const srcHtml = fs.readFileSync('extension/popup.html', 'utf-8');
  assert.ok(!srcHtml.includes('v2.9.0'), 'popup.html 不得残留过期硬编码 v2.9.0');
  assert.ok(srcHtml.includes('{{EXT_VERSION}}'), 'popup.html 应使用 {{EXT_VERSION}} 构建占位符');
  assert.ok(srcHtml.includes('btn-open-panel'), '应包含展开页面浮窗按钮');
  assert.ok(srcHtml.includes('我的日记') && srcHtml.includes('我的广播'), '应包含日记与广播快捷入口');
});

await test('已构建的 dist/extension/popup.html 与 package.json 版本严格同步', () => {
  const builtPopup = path.resolve('dist/extension/popup.html');
  if (!fs.existsSync(builtPopup)) return;
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const html = fs.readFileSync(builtPopup, 'utf-8');
  assert.ok(!html.includes('{{EXT_VERSION}}'), '构建产物不得残留占位符');
  assert.ok(!html.includes('v2.9.0'), '构建产物不得出现旧版本号');
  assert.ok(html.includes(`v${pkg.version}`), `构建产物应注入当前版本 v${pkg.version}`);
});

console.log(`\n===== 扩展 Popup 增强测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
