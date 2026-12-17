import esbuild from 'esbuild';
import * as fs from 'node:fs';

const SOURCE = 'src/userscript-entry.js';
const OUTPUT = 'script.js';
const OUTPUT_USER_JS = 'script.user.js';
// 更新检查专用的「只头部」产物（第 12 轮 T1）：管理器每 24h 拉一次它来判断有没有新版，
// 只有 @version 更大时才去 @downloadURL 取全文。没有它，检查一次就要搬 550 KB。
const OUTPUT_META_JS = 'script.meta.js';

async function build() {
  // 读取源文件的 UserScript 头部
  const sourceContent = fs.readFileSync(SOURCE, 'utf-8');
  const userScriptMatch = sourceContent.match(/\/\/ ==UserScript==[\s\S]*?\/\/ ==\/UserScript==\n/);

  if (!userScriptMatch) {
    console.error('错误：未找到 UserScript 头部');
    process.exit(1);
  }

  const header = userScriptMatch[0];

  // 版本号唯一真源 = package.json。GreasyFork / Tampermonkey 都靠 @version 判断
  // "要不要更新"，头部与 package.json 不一致时：脚本管理器以为最新，而清单里的
  // scriptVersion 说的是另一套 —— 出问题时用户报的版本号会指错。所以这里直接失败。
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf-8'));
  const headerVersion = (header.match(/^\/\/ @version\s+(.+)$/m) || [])[1];
  if (!headerVersion) {
    console.error('错误：UserScript 头部缺少 @version');
    process.exit(1);
  }
  if (headerVersion.trim() !== pkg.version) {
    console.error(`错误：@version (${headerVersion.trim()}) 与 package.json version (${pkg.version}) 不一致`);
    console.error('      发布前请把两者对齐（GreasyFork 以 @version 判断是否有更新）。');
    process.exit(1);
  }

  // 更新通道（REPORT.md §9 第 4 条）：缺 @updateURL 时脚本管理器根本不会去查新版，
  // 用户永远停在安装那一刻的版本 —— 修了 bug 也送不出去。构建期守住，防止改头部时手滑删掉。
  const channelUrls = {};
  for (const directive of ['@updateURL', '@downloadURL']) {
    // 恰好一个空格：头部里所有指令都是 "// @xxx" 的写法，收紧后注释里的
    // "//   @updateURL ..."（带缩进的说明）不会被误认成指令。
    const line = (header.match(new RegExp(`^\\/\\/ ${directive}\\s+(\\S+)`, 'm')) || [])[1];
    if (!line) {
      console.error(`错误：UserScript 头部缺少 ${directive}（没有它，已安装的用户收不到任何更新）`);
      process.exit(1);
    }
    if (!/^https:\/\/.+\.js$/.test(line)) {
      console.error(`错误：${directive} 应指向 https 的 .js 产物，实际：${line}`);
      process.exit(1);
    }
    channelUrls[directive] = line;
  }
  // 两截式通道（第 12 轮 T1）：检查更新只该拉几百字节的头部产物，取全文才用 .user.js。
  // 指错不会报错、只会静默变慢或（对 .meta.js 而言）把整份脚本当更新源，所以在这里钉住。
  if (!/\.meta\.js$/.test(channelUrls['@updateURL'])) {
    console.error('错误：@updateURL 应指向 script.meta.js（只含头部的更新检查产物），实际：'
      + channelUrls['@updateURL']);
    process.exit(1);
  }
  if (!/\.user\.js$/.test(channelUrls['@downloadURL'])) {
    console.error('错误：@downloadURL 必须以 .user.js 结尾（无后缀时脚本猫不认它是安装地址），实际：'
      + channelUrls['@downloadURL']);
    process.exit(1);
  }
  const metaRaw = (header.match(/^\/\/ @name\s+(.+)$/m) || [])[1];
  const metaNamespace = (header.match(/^\/\/ @namespace\s+(.+)$/m) || [])[1];
  if (!metaRaw || !metaNamespace) {
    console.error('错误：缺少 @name / @namespace（脚本管理器按这两项认脚本，改动会让用户装成第二份）');
    process.exit(1);
  }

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
        '__DBX_VERSION__': JSON.stringify(pkg.version),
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

    // 同一份产物再落一个 .user.js 后缀的别名（真机实测，REPORT.md §9 第 6 条）：
    // 脚本猫只把 **URL 以 .user.js 结尾** 的页面当成"可安装脚本"，
    // 打开 raw 的 script.js 直链不会弹安装页（Tampermonkey 会弹，所以这条容易被忽略）。
    // 与其让用户手动另存改名，不如直接把可点的链接放进 README 与 @downloadURL。
    fs.writeFileSync(OUTPUT_USER_JS, finalContent, 'utf-8');

    // script.meta.js = 头部块原样 + 两行说明。**必须与 script.user.js 的头部逐字节一致**：
    // 否则「查到的版本」和「下载到的脚本」对不上（meta 说 2.6.0、脚本头还是 2.5.0），
    // 管理器会反复提示更新却永远装不完。这条不变量由 tools/check-update-channel.mjs 守住。
    const metaContent = header + '\n'
      + '// \u8fd9\u4efd\u4ea7\u7269\u53ea\u6709 UserScript \u5934\u90e8\uff0c\u4f9b\u811a\u672c\u7ba1\u7406\u5668\u505a\u66f4\u65b0\u68c0\u67e5\uff1b\n'
      + '// \u5b83\u4e0d\u662f\u5b89\u88c5\u5165\u53e3\uff08\u4e0d\u542b\u4ee3\u7801\uff09\uff0c\u8981\u88c5\u811a\u672c\u8bf7\u7528 script.user.js\u3002\n';
    fs.writeFileSync(OUTPUT_META_JS, metaContent, 'utf-8');

    console.log(`构建完成: ${OUTPUT}`);
    console.log(`文件大小: ${(fs.statSync(OUTPUT).size / 1024).toFixed(2)} KB`);
    console.log(`别名产物: ${OUTPUT_USER_JS}（脚本猫 / 只认 .user.js 的管理器用它安装与更新）`);
    console.log(`更新通道: ${OUTPUT_META_JS}（${(fs.statSync(OUTPUT_META_JS).size / 1024).toFixed(2)} KB，只含头部 → 检查更新不再搬全文）`);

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
