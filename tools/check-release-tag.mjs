// 发版前的"tag == 版本"校验（第 12 轮 T3，供 .github/workflows/release.yml 调用）。
//
// 为什么单独成文件而不是写在 workflow 的 node -e 里：那段逻辑要同时在 YAML + shell +
// JS 正则三层转义里活着，本地没法跑，就等于把"发版是否会静默失效"押在一个没人验证过的
// 字符串上。写成脚本就能在这里直接跑正反例。
//
// 用法：node tools/check-release-tag.mjs v2.6.0
//      （不传参数时读 $GITHUB_REF_NAME，方便 CI 直接调用）

import * as fs from 'node:fs';
import { readMetaDirective } from '../src/update-channel.mjs';

const HEADER_RE = /\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/;

const tagArg = process.argv[2] || process.env.GITHUB_REF_NAME || '';
const problems = [];

if (!/^v\d+\.\d+\.\d+$/.test(tagArg)) {
  problems.push(`tag 名不合规：「${tagArg || '(空)'}」，必须形如 v2.6.0`);
}
const tagVersion = tagArg.replace(/^v/, '');

const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8')).version;
if (tagVersion && pkg !== tagVersion) {
  problems.push(`package.json version (${pkg}) 与 tag (${tagArg}) 不一致`);
}

const sourceHeader = fs.readFileSync('src/userscript-entry.js', 'utf-8').match(HEADER_RE);
const srcVersion = sourceHeader ? readMetaDirective(sourceHeader[0], '@version') : '';
if (!srcVersion) {
  problems.push('src/userscript-entry.js 头部读不到 @version');
} else if (tagVersion && srcVersion !== tagVersion) {
  problems.push(`源码头部 @version (${srcVersion}) 与 tag (${tagArg}) 不一致`);
}

for (const file of ['script.user.js', 'script.meta.js']) {
  if (!fs.existsSync(file)) {
    problems.push(`缺少构建产物 ${file}（workflow 里要先 npm run build）`);
    continue;
  }
  const block = fs.readFileSync(file, 'utf-8').match(HEADER_RE);
  const v = block ? readMetaDirective(block[0], '@version') : '';
  if (v !== (srcVersion || tagVersion)) {
    problems.push(`${file} 的 @version (${v || '读不到'}) 与源码 (${srcVersion}) 不一致 —— 提交里的产物是旧的`);
  }
}

if (problems.length) {
  console.error('check-release-tag: 版本不同源，不能发版');
  problems.forEach((p) => console.error('  ✗ ' + p));
  console.error('  提示：版本号唯一真源是 package.json；改完要同步 src/userscript-entry.js 头部 @version，');
  console.error('        再 npm run build 把三个产物一起提交（忘升 @version = 已安装用户永远收不到这次更新）。');
  process.exit(1);
}

console.log(`check-release-tag: 通过 —— ${tagArg}（package.json / 源码 @version / 两个产物 全部一致）`);
