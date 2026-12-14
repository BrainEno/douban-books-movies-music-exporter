// 语法自检：对 src/ 与 tools/ 下所有 JS/MJS 跑 node --check
//
// 为什么需要它：仓库原来的 `npm run lint` 只检查构建产物 script.js，
// 于是 src/*.mjs 里的语法错误要等到 `npm run build` 才暴露；
// 更糟的是**测试直接 import src/*.mjs**，某些人只跑单测时会先看到
// 一个令人困惑的 SyntaxError 而不是"某个文件第几行括号没闭合"。
// 这个脚本把检查前移，并且一次报全（不是遇到第一个就退出），
// 这样一次修改多个文件时不用来回跑三遍才知道还剩几个错。
//
// 用法：node tools/lint-src.mjs [-v]      （-v 打印每个通过的文件）
// 退出码：0 = 全部通过；1 = 有文件语法不通过

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const VERBOSE = process.argv.includes('-v');
const ROOTS = ['src', 'tools'];
const EXTENSIONS = ['.js', '.mjs'];
// 夹具/临时产物不当作源码
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.temp']);

function collect(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      out.push(...collect(path.join(dir, entry.name)));
      continue;
    }
    if (!EXTENSIONS.includes(path.extname(entry.name))) continue;
    out.push(path.join(dir, entry.name));
  }
  return out.sort();
}

const files = ROOTS.flatMap((root) => collect(root));
if (!files.length) {
  console.error('lint-src: 没有找到任何待检查文件（当前目录不对？）');
  process.exit(1);
}

const failures = [];
for (const file of files) {
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf-8' });
  if (r.status === 0) {
    if (VERBOSE) console.log(`  ✓ ${file}`);
    continue;
  }
  // node --check 的报错里带 "file:line"，压成一行方便和 CI 日志对齐
  const firstError = String(r.stderr || '')
    .split('\n')
    .find((line) => /SyntaxError|Error:/.test(line)) || 'node --check 失败';
  failures.push({ file, message: firstError.trim() });
}

console.log(`lint-src: 检查 ${files.length} 个文件，${failures.length} 个不通过`);
for (const f of failures) console.error(`  ✗ ${f.file}: ${f.message}`);
if (failures.length) {
  console.error('\n修复后再提交：构建脚本只在语法正确时才会更新 script.js。');
  process.exit(1);
}
console.log('lint-src: 全部通过');
