// ============================================================
// 更新通道测试（第 12 轮 T1/T2）
//
// 自动更新是"看不见的好意"：写错不会报错，只会让已经装了脚本的人永远停在旧版。
// 所以这里的断言分两层——
//   A~D 纯函数行为（判定能不能更新、版本比较、检查结果的文案方向）；
//   E   真实构建产物：头部必须自证"检查更新只拉头部、下载才拉全文，且三处版本同源"。
// 一旦 E 被删，"改了 src 忘记 build"或"meta 与全文漂移"就又变成只有用户才会发现的问题。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {
  RAW_BASE,
  JSDELIVR_BASE,
  compareVersions,
  describeInstallChannel,
  formatUpdateCheck,
  readMetaDirective,
  updateFallbacks,
} from './src/update-channel.mjs';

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

console.log('\n===== 更新通道测试 =====');

const HEADER_SAMPLE = [
  '// ==UserScript==',
  '// @name         豆瓣个人资料备份',
  '// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter',
  '// @version      2.6.0',
  '// @downloadURL  https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js',
  '// @updateURL    https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.meta.js',
  '//   @updateURL  https://evil.example.com/should-not-be-read.js',
  '// @grant        GM_xmlhttpRequest',
  '// ==/UserScript==',
].join('\n');

console.log('\n--- A. 头部解析只认 "// @指令 值" 的单空格写法 ---');

await test('A.1 能取到 @version / @updateURL / @downloadURL', () => {
  assert.equal(readMetaDirective(HEADER_SAMPLE, '@version'), '2.6.0');
  assert.equal(readMetaDirective(HEADER_SAMPLE, '@updateURL'),
    'https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.meta.js');
  assert.equal(readMetaDirective(HEADER_SAMPLE, '@downloadURL'),
    'https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js');
});

await test('A.2 缩进成 "//   @指令" 的注释行不会被当成指令（防说明文字劫持更新源）', () => {
  assert.ok(!readMetaDirective(HEADER_SAMPLE, '@updateURL').includes('evil.example.com'),
    '注释里的伪指令被读出来了：' + readMetaDirective(HEADER_SAMPLE, '@updateURL'));
});

await test('A.3 带空格的值（@name / @description）能整行取出', () => {
  assert.equal(readMetaDirective(HEADER_SAMPLE, '@name'), '豆瓣个人资料备份');
});

await test('A.4 头部块之外的同名文本不算元数据；没有头部块时返回空串', () => {
  assert.equal(readMetaDirective('var x = "// @version 9.9.9";', '@version'), '');
  assert.equal(readMetaDirective('', '@version'), '');
});

console.log('\n--- B. 版本比较：只有更大才触发更新 ---');

await test('B.1 数字段逐项比较，非数字段按 0 处理', () => {
  assert.equal(compareVersions('2.6.0', '2.5.9'), 1);
  assert.equal(compareVersions('2.6.0', '2.6.0'), 0);
  assert.equal(compareVersions('2.6.0', '2.6.1'), -1);
  assert.equal(compareVersions('2.10.0', '2.9.0'), 1, '必须按数字比，不能按字符串比');
  assert.equal(compareVersions('2.6', '2.6.0'), 0);
  assert.equal(compareVersions('v2.6.0', '2.6.0'), 0);
  assert.equal(compareVersions('', ''), 0);
});

await test('B.2 相等不报更新（这是"发了版没升 @version = 用户收不到"的反面教材）', () => {
  assert.ok(compareVersions('2.6.0', '2.6.0') <= 0);
});

console.log('\n--- C. 安装通道判定：粘贴安装必须被识别为"不会自动更新" ---');

await test('C.1 没有 updateURL/downloadURL（新建脚本粘贴）→ canAutoUpdate=false 且文案给出解法', () => {
  const info = describeInstallChannel({ version: '2.5.0', updateUrl: '', downloadUrl: '' });
  assert.equal(info.canAutoUpdate, false);
  assert.equal(info.kind, 'manual');
  assert.match(info.label, /不|未/, '标签要直接说清后果');
  assert.match(info.detail, /安\u88c5\u94fe\u63a5/, '文案要给解法，不只是报问题');
});

await test('C.2 官方 raw 域名的 .meta.js → 已绑定，且知道自己是"只查头部"的便宜通道', () => {
  const info = describeInstallChannel({
    version: '2.5.0',
    updateUrl: RAW_BASE + 'main/script.meta.js',
    downloadUrl: RAW_BASE + 'main/script.user.js',
  });
  assert.equal(info.canAutoUpdate, true);
  assert.equal(info.kind, 'official');
  assert.equal(info.host, 'raw.githubusercontent.com');
  assert.equal(info.metaChannel, true);
});

await test('C.3 updateURL 指向全文也能更新，但要如实说明更费流量', () => {
  const info = describeInstallChannel({
    version: '2.5.0',
    updateUrl: RAW_BASE + 'main/script.user.js',
    downloadUrl: RAW_BASE + 'main/script.user.js',
  });
  assert.equal(info.canAutoUpdate, true);
  assert.equal(info.metaChannel, false);
  assert.match(info.detail, /全文|头部/, '应说明这条通道拉的是全文');
});

await test('C.4 第三方托管（GreasyFork 等）不算官方通道，但仍可自动更新', () => {
  const info = describeInstallChannel({
    version: '2.5.0',
    updateUrl: 'https://update.greasyfork.org/scripts/12345/%E8%B1%86%E7%93%A3.meta.js',
    downloadUrl: 'https://update.greasyfork.org/scripts/12345/%E8%B1%86%E7%93%A3.user.js',
  });
  assert.equal(info.canAutoUpdate, true);
  assert.equal(info.kind, 'third-party');
  assert.match(info.label, /GreasyFork|第三方/);
});

await test('C.5 脏输入不炸（缺字段 / 非法 URL / null）', () => {
  assert.equal(describeInstallChannel(null).canAutoUpdate, false);
  assert.equal(describeInstallChannel({}).canAutoUpdate, false);
  const bad = describeInstallChannel({ version: '1', updateUrl: 'not a url', downloadUrl: '' });
  assert.equal(bad.kind, 'third-party');
  assert.equal(bad.host, '');
});

console.log('\n--- D. 检查结果文案：失败绝不允许写成"已是最新" ---');

await test('D.1 current / available / ahead 三种是不同语气（且没有"同号不同内容"这种猜出来的态）', () => {
  assert.equal(formatUpdateCheck({ status: 'current', version: '2.6.0' }).tone, 'ok');
  const avail = formatUpdateCheck({
    status: 'available', version: '2.5.0', latest: '2.6.0', downloadUrl: RAW_BASE + 'main/script.user.js',
  });
  assert.equal(avail.tone, 'new');
  assert.match(avail.text, /2\.6\.0/);
  assert.equal(avail.downloadUrl, RAW_BASE + 'main/script.user.js');
  assert.match(avail.text, /管理器/, '要说清"由管理器安装，我们不自己改代码"');
  assert.equal(formatUpdateCheck({ status: 'ahead', version: '2.6.0', latest: '2.5.0' }).tone, 'warn');
  // 未知 status 一律落到 error 分支（见 D.3），不许有"沉默的第四态"
});

await test('D.2 失败：tone=error + failed=true，文案里不得出现"已是最新"', () => {
  const r = formatUpdateCheck({ status: 'failed', version: '2.6.0', httpStatus: 404, fallbacks: updateFallbacks() });
  assert.equal(r.tone, 'error');
  assert.equal(r.failed, true);
  assert.match(r.text, /失败/);
  // 「已是最新」这四个字只允许出现在否定句里：失败时把话说成"看起来是最新"，
  // 用户就会安心停在旧版，这正是本项目最忌讳的静默谎。
  const idx = [];
  let at = r.text.indexOf('已是最新');
  while (at !== -1) { idx.push(at); at = r.text.indexOf('已是最新', at + 1); }
  idx.forEach((pos) => assert.ok(
    r.text.slice(Math.max(0, pos - 4), pos).includes('不代表') || r.text.slice(Math.max(0, pos - 3), pos).includes('不是'),
    `失败文案里的"已是最新"没有否定前缀：${r.text}`
  ));
  assert.ok(idx.length > 0, '至少要明说"这不代表已是最新"');
  assert.equal(r.fallbacks.length >= 1, true, '失败时必须给备用地址');
  assert.match(r.text, /HTTP 404|404/);
});

await test('D.3 未知状态兜底成 error（宁可吵也不能沉默）', () => {
  const r = formatUpdateCheck({ version: '2.6.0' });
  assert.equal(r.tone, 'error');
  assert.equal(r.failed, true);
});

await test('D.4 备用地址是可直接点的 https 链接（jsDelivr 镜像 + Release 页）', () => {
  const list = updateFallbacks();
  assert.equal(list.length, 2);
  list.forEach((f) => {
    assert.match(f.url, /^https:\/\//);
    assert.ok(f.label.length > 0);
  });
  assert.ok(list.some((f) => f.url.startsWith(JSDELIVR_BASE)));
});

console.log('\n--- E. 真实构建产物：头部必须自证两截式通道 ---');

const USER_JS = 'script.user.js';
const META_JS = 'script.meta.js';

await test('E.1 script.meta.js 存在且只含头部（比全文小一个数量级）', () => {
  assert.ok(fs.existsSync(USER_JS), '缺少 script.user.js，先跑 npm run build');
  assert.ok(fs.existsSync(META_JS), '缺少 script.meta.js —— 构建没产出更新检查用的头部文件');
  const userSize = fs.statSync(USER_JS).size;
  const metaSize = fs.statSync(META_JS).size;
  assert.ok(metaSize < 8 * 1024, `script.meta.js 有 ${metaSize} B，不该这么大`);
  assert.ok(userSize / metaSize > 20, `只小了 ${Math.round(userSize / metaSize)} 倍，检查更新没省下流量`);
});

await test('E.2 meta 与全文的头部块逐字节一致（否则"查到的版本"和"装上的脚本"对不上）', () => {
  const re = /\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/;
  const hu = (fs.readFileSync(USER_JS, 'utf-8').match(re) || [])[0];
  const hm = (fs.readFileSync(META_JS, 'utf-8').match(re) || [])[0];
  assert.ok(hu && hm, '产物里找不到 UserScript 头部块');
  assert.equal(hm, hu);
});

await test('E.3 @version == package.json == meta 里的 @version', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const header = fs.readFileSync(USER_JS, 'utf-8');
  const v = readMetaDirective(header, '@version');
  assert.equal(v, pkg.version, `@version (${v}) 与 package.json (${pkg.version}) 不一致`);
  assert.equal(readMetaDirective(fs.readFileSync(META_JS, 'utf-8'), '@version'), v);
});

await test('E.4 @updateURL 指 .meta.js、@downloadURL 指 .user.js，同一目录且都是 https raw', () => {
  const header = fs.readFileSync(USER_JS, 'utf-8');
  const upd = readMetaDirective(header, '@updateURL');
  const down = readMetaDirective(header, '@downloadURL');
  assert.match(upd, /^https:\/\/raw\.githubusercontent\.com\/.+\/script\.meta\.js$/);
  assert.match(down, /^https:\/\/raw\.githubusercontent\.com\/.+\/script\.user\.js$/);
  assert.equal(upd.slice(0, upd.lastIndexOf('/')), down.slice(0, down.lastIndexOf('/')),
    '两条更新通道不在同一目录（一个 main 一个 tag？）');
});

await test('E.5 跨域白名单齐备（否则「检查更新」在管理器里被直接拒绝）', () => {
  const header = fs.readFileSync(USER_JS, 'utf-8');
  const connects = [...header.matchAll(/^\/\/ @connect\s+(\S+)\s*$/gm)].map((m) => m[1]);
  assert.ok(connects.includes('raw.githubusercontent.com'), '缺 @connect raw.githubusercontent.com');
  assert.ok(connects.includes('cdn.jsdelivr.net'), '缺 @connect cdn.jsdelivr.net');
});

await test('E.6 脚本身份没被改动（改 @name/@namespace = 让老用户双装而不是升级）', () => {
  const header = fs.readFileSync(USER_JS, 'utf-8');
  assert.equal(
    readMetaDirective(header, '@namespace'),
    'https://github.com/BrainEno/douban-books-movies-music-exporter'
  );
  const name = readMetaDirective(header, '@name');
  assert.ok(name.includes('\u8c46\u74e3'), '@name 里应当含「豆瓣」，实际：' + name);
  assert.ok(!/\d+\.\d+\.\d+/.test(name), '@name 里不许嵌版本号（会导致每次升级都装成新脚本）');
});

console.log(`\n===== 更新通道测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed) process.exit(1);
