// test-await 检查：确保每个套件里的 test() 调用都被 await
//
// 这条检查是本轮（第 5 轮）踩坑之后加的，坑本身很严重：
// 12 个套件的 runner 写成 `async function test(name, fn) { try { await fn(); ... } }`，
// 而调用点是顶层的 `test('...', async () => {...})`（**没有 await**）。后果：
//   - 汇总行在所有异步断言跑完之前就被打印出来（"全绿"是假的）；
//   - 断言失败变成 unhandledRejection，进程在打印完全绿之后才以 exit 1 崩掉；
//   - `npm run test:unit` 用的是 `&&` 链，于是崩溃点**后面所有套件根本没跑**
//     （test_docx 的 50 条断言就这样被静默跳过了很久）。
// 单靠约定挡不住，所以做成一条 lint：顶层 test() 调用必须以 await 开头。
//
// 用法：node tools/check-test-await.mjs
// 退出码：0 = 全部合规；1 = 有未 await 的顶层 test() 调用

import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const files = fs
  .readdirSync(ROOT)
  .filter((f) => /^test_.*\.mjs$/.test(f))
  .sort();

const CALL = /^(?:await\s+)?test\s*\(/;
const UNAWAITED = /^test\s*\(/;
// runner 自己定义的那一行不算调用点
const RUNNER = /^(?:async\s+)?function\s+test\s*\(/;

const problems = [];
let calls = 0;
for (const file of files) {
  const lines = fs.readFileSync(path.join(ROOT, file), 'utf-8').split('\n');
  lines.forEach((line, i) => {
    if (RUNNER.test(line)) return;
    if (!CALL.test(line)) return;
    calls += 1;
    if (UNAWAITED.test(line)) {
      problems.push(`${file}:${i + 1}: ${line.trim().slice(0, 80)}`);
    }
  });
}

console.log(`check-test-await: 扫了 ${files.length} 个套件，共 ${calls} 处顶层 test() 调用`);
if (problems.length) {
  console.error(`\n✗ 有 ${problems.length} 处没有 await（异步断言会跑在汇总之后，绿是假的）：`);
  problems.forEach((p) => console.error(`  ${p}`));
  console.error('\n修法：调用点写成 await test(...)；若是 forEach 循环里注册用例，改成顺序 for...of + await。');
  process.exit(1);
}
console.log('check-test-await: 全部合规');
