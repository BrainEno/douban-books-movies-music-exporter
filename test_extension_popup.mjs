import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';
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

console.log('\n===== Chrome / Edge MV3 扩展 Popup 审计测试（Issue #32） =====\n');

await test('formatExtensionVersion 归一化版本号且不输出过期硬编码', () => {
  assert.equal(formatExtensionVersion('2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('v2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('', '2.10.0'), 'v2.10.0');
  assert.equal(formatExtensionVersion('', ''), '本地版');
});

await test('classifyDoubanTabUrl 精准识别核心稳定页面，拒绝已清理的低价值品类页', () => {
  const cases = [
    ['https://www.douban.com/mine/', 'home', true, true],
    ['https://www.douban.com/people/braineno/', 'home', true, true],
    ['https://book.douban.com/people/braineno/collect', 'book', true, true],
    ['https://movie.douban.com/people/braineno/wish', 'movie', true, true],
    ['https://music.douban.com/people/braineno/do', 'music', true, true],
    ['https://www.douban.com/people/braineno/notes', 'note', true, true],
    ['https://www.douban.com/people/braineno/statuses', 'broadcast', true, true],
    ['https://www.douban.com/doulist/123456/', 'doulist', true, true],
    // 已移除的长评/游戏/舞台剧页自然归类为 douban-other（不承诺支持）
    ['https://www.douban.com/people/braineno/reviews', 'douban-other', true, false],
    ['https://www.douban.com/people/braineno/games?action=collect', 'douban-other', true, false],
    ['https://www.douban.com/people/braineno/drama?action=wish', 'douban-other', true, false],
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

await test('POPUP_QUICK_LINKS 与 extension/popup.html 仅保留核心书影音/日记/广播入口且无硬编码版本', () => {
  const ids = POPUP_QUICK_LINKS.map((x) => x.id);
  assert.deepEqual(ids, ['mine', 'book', 'movie', 'music', 'note', 'broadcast']);
  assert.equal(EXT_OPEN_PANEL_MESSAGE_TYPE, 'DBX_OPEN_PANEL');

  const srcHtml = fs.readFileSync('extension/popup.html', 'utf-8');
  assert.ok(!srcHtml.includes('v2.9.0'), 'popup.html 不得残留过期硬编码 v2.9.0');
  assert.ok(srcHtml.includes('{{EXT_VERSION}}'), 'popup.html 应使用 {{EXT_VERSION}} 构建占位符');
  assert.ok(!srcHtml.includes('我的长评') && !srcHtml.includes('我的游戏') && !srcHtml.includes('我的舞台剧'));
  assert.ok(srcHtml.includes('btn-open-panel'));
});

await test('真实 MV3 构建产物完整性、最小权限原则与脚本运行反馈验证', () => {
  const distDir = path.resolve('dist/extension');
  if (!fs.existsSync(distDir)) return;

  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const requiredFiles = [
    'manifest.json',
    'popup.html',
    'popup.js',
    'content.js',
    'background.js',
    'icons/icon16.png',
    'icons/icon48.png',
    'icons/icon128.png',
  ];
  for (const rel of requiredFiles) {
    const full = path.join(distDir, rel);
    assert.ok(fs.existsSync(full), `构建产物缺少 ${rel}`);
    assert.ok(fs.statSync(full).size > 0, `构建产物 ${rel} 不得为空`);
  }

  const manifest = JSON.parse(fs.readFileSync(path.join(distDir, 'manifest.json'), 'utf-8'));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.permissions, undefined, '不得无故新增 tabs 等敏感权限');

  const builtPopupHtml = fs.readFileSync(path.join(distDir, 'popup.html'), 'utf-8');
  const builtPopupJs = fs.readFileSync(path.join(distDir, 'popup.js'), 'utf-8');
  assert.ok(!builtPopupHtml.includes('{{EXT_VERSION}}'));
  assert.ok(builtPopupHtml.includes(`v${pkg.version}`));

  // 在 jsdom 中真实执行构建后的 popup.js：场景 1 = 豆瓣读书页但内容脚本尚未注入（lastError 反馈）
  const dom = new JSDOM(builtPopupHtml, { runScripts: 'outside-only', url: 'chrome-extension://test/popup.html' });
  let sentMsg = null;
  dom.window.chrome = {
    runtime: {
      getManifest: () => ({ version: pkg.version }),
      lastError: null,
    },
    tabs: {
      query: (_q, cb) => cb([{ id: 42, url: 'https://book.douban.com/people/demo/collect' }]),
      sendMessage: (tabId, msg, cb) => {
        sentMsg = { tabId, msg };
        dom.window.chrome.runtime.lastError = { message: 'Could not establish connection.' };
        cb(undefined);
        dom.window.chrome.runtime.lastError = null;
      },
    },
  };
  dom.window.eval(builtPopupJs);
  assert.equal(dom.window.document.getElementById('status-badge').textContent, '豆瓣读书列表页');
  const openBtn = dom.window.document.getElementById('btn-open-panel');
  assert.ok(!openBtn.classList.contains('hidden'));
  openBtn.click();
  assert.equal(sentMsg.tabId, 42);
  assert.equal(sentMsg.msg && sentMsg.msg.type, 'DBX_OPEN_PANEL');
  const msgEl = dom.window.document.getElementById('action-msg');
  assert.ok(!msgEl.classList.contains('hidden'));
  assert.ok(msgEl.classList.contains('err'));
  assert.ok(msgEl.textContent.includes('刷新'), '内容脚本未注入时应提示刷新当前豆瓣页面');
  dom.window.close();
});

await test('内容脚本 DBX_OPEN_PANEL 监听目标与真实面板 ID 一致（支持收起态自动展开）', () => {
  const entry = fs.readFileSync('src/userscript-entry.js', 'utf-8');
  assert.ok(
    entry.includes('document.getElementById("douban-media-export-panel")'),
    'DBX_OPEN_PANEL 必须定位真实面板 ID #douban-media-export-panel'
  );
  assert.ok(
    entry.includes('douban-media-export-panel-toggle'),
    '面板收起时应通过真实 toggle 按钮自动展开'
  );
});

await test('Issue #37 回归：/mine 入口同时被 @match、manifest content_scripts 与页面识别逻辑覆盖', () => {
  const entry = fs.readFileSync('src/userscript-entry.js', 'utf-8');
  for (const host of ['book', 'movie', 'music']) {
    assert.ok(
      entry.includes(`// @match        https://${host}.douban.com/mine*`),
      `缺少 @match: https://${host}.douban.com/mine*`
    );
  }
  assert.ok(entry.includes('/^\\/mine(\\/|$)/.test(location.pathname)'), 'isMediaListPage / getPeopleIdFromUrl / getListModeFromUrl 应覆盖 /mine');
  assert.ok(entry.includes('new URLSearchParams(location.search).get("status")'), 'getListModeFromUrl 应读取 /mine?status= 参数');
  assert.ok(entry.includes("'#db-global-nav a[href*=\"/people/\"]'"), 'getPeopleIdFromUrl 应优先从全局顶栏提取当前登录用户 peopleId');
  assert.ok(entry.includes('href.match(/\\/people\\/([^/?#]+)(?:\\/|$|\\?|#)/)'), 'getPeopleIdFromUrl 应兼容不带尾斜杠的 /people/ 链接');
  const manifestPath = 'dist/extension/manifest.json';
  if (fs.existsSync(manifestPath)) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    const matches = manifest.content_scripts?.[0]?.matches || [];
    for (const host of ['book', 'movie', 'music']) {
      assert.ok(
        matches.includes(`https://${host}.douban.com/mine*`),
        `manifest.json content_scripts.matches 缺少 https://${host}.douban.com/mine*`
      );
    }
  }
});

console.log(`\n===== 扩展 Popup 审计测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
