// 更新通道门禁（第 12 轮 T1）。
//
// 为什么要有这个文件：自动更新是"看不见的好意"——通道写错不会报错，只会让老用户
// 永远停在安装那一刻的版本，而我们这边完全察觉不到（修了 bug 也送不出去）。
// 所以把下面这几条钉成硬性检查，任何一条不成立就直接红：
//   ① 三处版本同源：package.json == 头部 @version == 产物里的 SCRIPT_VERSION 字面量
//   ② script.meta.js 的头部块与 script.user.js 逐字节一致（否则"查到的版本"和
//      "下载到的脚本"对不上，管理器会反复提示更新却永远装不完）
//   ③ @updateURL 指向 …/script.meta.js，@downloadURL 指向 …/script.user.js，成对出现
//   ④ @name / @namespace 不许动（ScriptCat/Tampermonkey 按这两项认脚本：
//      改名 = 老用户装成第二个脚本、两份同时注入，不是升级）
//   ⑤ script.meta.js 必须"只含头部"（几百字节），检查更新不能再搬全文
//   ⑥ 跨域拉更新源所需的 @connect 齐备
//
// 用法：node tools/check-update-channel.mjs

import * as fs from 'node:fs';
import { readMetaDirective } from '../src/update-channel.mjs';

const errors = [];
const fail = (msg) => errors.push(msg);

const PKG = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
const FILES = {
  js: 'script.js',
  user: 'script.user.js',
  meta: 'script.meta.js',
};

const EXPECTED_IDENTITY = {
  // 改这两个值之前先想清楚：老用户不会因此升级，而是会多装一份同名脚本。
  '@name': '豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）',
  '@namespace': 'https://github.com/BrainEno/douban-books-movies-music-exporter',
};

const HEADER_RE = /\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/;

function readOr(file) {
  if (!fs.existsSync(file)) {
    fail(`缺少产物 ${file}（先跑 npm run build）`);
    return '';
  }
  return fs.readFileSync(file, 'utf-8').replace(/\r\n/g, '\n');
}

const js = readOr(FILES.js);
const user = readOr(FILES.user);
const meta = readOr(FILES.meta);

if (js && user && js !== user) {
  fail('script.js 与 script.user.js 内容不一致（两者应是同一份构建产物的两个文件名）');
}

const headerUser = (user.match(HEADER_RE) || [])[0] || '';
const headerMeta = (meta.match(HEADER_RE) || [])[0] || '';
if (!headerUser) fail('script.user.js 里找不到 UserScript 头部块');
if (!headerMeta) fail('script.meta.js 里找不到 UserScript 头部块');
if (headerUser && headerMeta && headerUser !== headerMeta) {
  fail('script.meta.js 的头部块与 script.user.js 不是逐字节一致 —— 更新检查会拿到与全文不同的 @version');
}

// ① 版本同源
const version = readMetaDirective(headerUser, '@version');
if (!version) {
  fail('头部缺少 @version');
} else if (version !== PKG.version) {
  fail(`@version (${version}) 与 package.json version (${PKG.version}) 不一致`);
}
const metaVersion = readMetaDirective(headerMeta, '@version');
if (version && metaVersion && metaVersion !== version) {
  fail(`script.meta.js 的 @version (${metaVersion}) 与全文产物 (${version}) 不一致`);
}
if (version && js) {
  const runtimeLine = js.match(/const SCRIPT_VERSION = [^;]+;/);
  if (!runtimeLine) {
    fail('产物里找不到 SCRIPT_VERSION（__DBX_VERSION__ 注入是否被改动？）');
  } else if (!runtimeLine[0].includes(`"${version}"`)) {
    fail(`产物里的 SCRIPT_VERSION 不是 ${version}：${runtimeLine[0]}`);
  }
}

// ③ 两截式通道
const updateUrl = readMetaDirective(headerUser, '@updateURL');
const downloadUrl = readMetaDirective(headerUser, '@downloadURL');
if (!updateUrl) fail('头部缺少 @updateURL');
if (!downloadUrl) fail('头部缺少 @downloadURL（ScriptCat：只设 updateURL 会被整个忽略）');
for (const [label, url, suffix] of [
  ['@updateURL', updateUrl, '/script.meta.js'],
  ['@downloadURL', downloadUrl, '/script.user.js'],
]) {
  if (!url) continue;
  let parsed = null;
  try {
    parsed = new URL(url);
  } catch (_) {
    fail(`${label} 不是合法 URL：${url}`);
  }
  if (!parsed) continue;
  if (parsed.protocol !== 'https:') fail(`${label} 必须是 https：${url}`);
  if (!parsed.pathname.endsWith(suffix)) fail(`${label} 应指向 ${suffix}，实际：${parsed.pathname}`);
}
if (updateUrl && downloadUrl) {
  const prefixOf = (u) => u.slice(0, u.lastIndexOf('/'));
  if (prefixOf(updateUrl) !== prefixOf(downloadUrl)) {
    fail('@updateURL 与 @downloadURL 不在同一路径下（多半是一个指 main、一个指 tag）');
  }
}

// ④ 脚本身份
for (const [directive, expected] of Object.entries(EXPECTED_IDENTITY)) {
  const actual = readMetaDirective(headerUser, directive);
  if (!actual) fail(`头部缺少 ${directive}`);
  else if (actual !== expected) {
    fail(`${directive} 被改动了：管理器按 @name+@namespace 认脚本，改名会让老用户装成第二个脚本`
      + `（两份同时注入），不是升级。实际值：${actual}`
      + '（确实要改请同步更新 EXPECTED_IDENTITY，并在 PR 里说明理由）');
  }
}

// ⑤ meta 只含头部
if (meta) {
  const size = Buffer.byteLength(meta);
  if (size > 8 * 1024) fail(`script.meta.js 有 ${(size / 1024).toFixed(2)} KB，超过 8 KB（它应该只有头部）`);
  const after = meta.slice((headerMeta.length || 0));
  const stray = after.split('\n').filter((line) => line.trim() && !line.trim().startsWith('//'));
  if (stray.length) fail(`script.meta.js 头部块之外还有非注释内容：${stray.slice(0, 2).join(' / ')}`);
  const full = Buffer.byteLength(user);
  const ratio = full ? Math.round(full / size) : 0;
  if (ratio < 20) fail(`script.meta.js 相对全文只小了 ${ratio} 倍，更新检查没省下什么流量`);
}

// ⑥ @connect（GM_xmlhttpRequest 跨域白名单）
const connects = [...headerUser.matchAll(/^\/\/ @connect\s+(\S+)\s*$/gm)].map((m) => m[1]);
for (const host of ['raw.githubusercontent.com', 'cdn.jsdelivr.net']) {
  if (!connects.includes(host)) fail(`头部缺少 @connect ${host}（面板里的「检查更新」会被管理器拒绝）`);
}

if (errors.length) {
  console.error('check-update-channel: 更新通道有问题');
  errors.forEach((e) => console.error('  ✗ ' + e));
  process.exit(1);
}

console.log(`check-update-channel: 通过 —— v${version}，meta 产物 ${(Buffer.byteLength(meta) / 1024).toFixed(2)} KB`
  + `（全文的 1/${Math.round(Buffer.byteLength(user) / Buffer.byteLength(meta))}），`
  + `updateURL→.meta.js / downloadURL→.user.js 成对，@name+@namespace 未变动`);
