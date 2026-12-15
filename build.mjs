import esbuild from 'esbuild';
import * as fs from 'node:fs';

const SOURCE = 'src/userscript-entry.js';
const OUTPUT = 'script.js';

async function build() {
  // 读取源文件的 UserScript 头部
  const sourceContent = fs.readFileSync(SOURCE, 'utf-8');
  const userScriptMatch = sourceContent.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/);

  if (!userScriptMatch) {
    console.error('错误：未找到 UserScript 头部');
    process.exit(1);
  }

  const header = userScriptMatch[0];

  // 临时创建一个不含 UserScript 头部的文件供 esbuild 处理
  const bodyStart = userScriptMatch.index + userScriptMatch[0].length;
  const bodyContent = sourceContent.slice(bodyStart);

  const tempEntry = 'src/.temp_entry.js';
  fs.writeFileSync(tempEntry, bodyContent, 'utf-8');

  try {
    const result = await esbuild.build({
      entryPoints: [tempEntry],
      outfile: '.temp_output.js',
      bundle: true,
      platform: 'browser',
      format: 'iife',
      globalName: 'doubanExporter',
      legalComments: 'none',
      minify: false,
      sourcemap: false,
      define: {
        'process.env.NODE_ENV': '"production"',
      },
    });

    if (result.errors.length > 0) {
      console.error('构建错误:');
      for (const err of result.errors) {
        console.error(err.text);
      }
      process.exit(1);
    }

    let bundled = fs.readFileSync('.temp_output.js', 'utf-8');

    // 组合：UserScript 头部 + 打包后的代码
    const finalContent = header + '\n' + bundled + '\n';

    fs.writeFileSync(OUTPUT, finalContent, 'utf-8');

    console.log(`构建完成: ${OUTPUT}`);
    console.log(`文件大小: ${(fs.statSync(OUTPUT).size / 1024).toFixed(2)} KB`);

    // 验证构建产物不包含 ESM import（判定逻辑在 src/build-guard.mjs，可单测）
    // 旧写法是 includes('from ')，会被 `const from = ...` 这类普通代码误触发，
    // 每次构建都报警 → 真正的 ESM 泄漏反而没人看。
    const { checkBundleIsUserscriptSafe } = await import('./src/build-guard.mjs');
    const guard = checkBundleIsUserscriptSafe(finalContent);
    if (guard.ok) {
      console.log('验证通过：构建产物不包含 ESM import 语句');
    } else {
      guard.messages.forEach((m) => console.warn(`警告：${m}`));
      process.exitCode = 1;
    }
  } finally {
    // 清理临时文件
    try { fs.unlinkSync(tempEntry); } catch {}
    try { fs.unlinkSync('.temp_output.js'); } catch {}
  }
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
