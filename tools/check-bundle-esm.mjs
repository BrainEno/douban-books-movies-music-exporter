// CI 用的构建产物守卫：把"产物里有没有残留 ESM 语句"这件事交回给唯一判定实现
//
// 为什么不用 grep：CI 里原本是
//     grep -qE 'import |from ' script.js
// 这个正则会命中任何普通代码 —— 例如第 5 轮新增的 `const from = params.get('t_from')`
// 里的 "from "，于是**合法产物也会被判定成有 ESM**，红得一塌糊涂。
// 同一套判定在 build.mjs 与 src/build-guard.mjs 里已经存在，
// CI 再抄一份正则就是第三个版本 —— 三处规则迟早漂移。所以这里只 import 那份实现。
//
// 用法：node tools/check-bundle-esm.mjs [产物路径]
// 退出码：0 = 产物可安全作为 Userscript 安装；1 = 有残留 ESM

import * as fs from 'node:fs';
import * as path from 'node:path';
import { checkBundleIsUserscriptSafe } from '../src/build-guard.mjs';

const target = process.argv[2] || path.join(path.resolve(import.meta.dirname, '..'), 'script.js');
if (!fs.existsSync(target)) {
  console.error(`找不到构建产物：${target}（请先 npm run build）`);
  process.exit(1);
}
const code = fs.readFileSync(target, 'utf-8');
const result = checkBundleIsUserscriptSafe(code);
const sizeKb = (Buffer.byteLength(code, 'utf-8') / 1024).toFixed(2);
if (result.ok) {
  console.log(`check-bundle-esm: 通过（${path.basename(target)}，${sizeKb} KB，无 ESM 语句残留）`);
  process.exit(0);
}
console.error(`check-bundle-esm: 失败（${path.basename(target)}，${sizeKb} KB）`);
result.messages.forEach((m) => console.error(`  ✗ ${m}`));
result.esmStatements.slice(0, 10).forEach((h) => console.error(`    第 ${h.line} 行：${h.text}`));
process.exit(1);
