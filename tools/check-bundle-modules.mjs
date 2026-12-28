// 模块接线检查：确认生产模块真的进了构建产物
//
// 为什么换掉 CI 里那段 `grep <模块名> src/userscript-entry.js`：
// 本轮我往那个列表里加了 zip-builder / docx-builder / build-guard，CI 立刻报红 ——
// 因为它们**本来就不该**由入口直接 import（zip-builder 与 docx-builder 经 export-builder
// 间接进入，build-guard 只在构建期用、根本不该进产物）。也就是说旧检查的语义是错的：
// 它把"间接依赖"当成缺陷，又抓不到"符号被 tree-shake 掉了"这种真问题。
//
// 现在分两层检查：
//   1. 入口必须**直接**导入的模块（装配层自己要用的那些）；
//   2. 每个生产模块的代表符号必须出现在 script.js 里（证明确实被打进产物）。
// 第二层才是真正要保证的事：源码里有 import 但产物里没有，等于功能没上线。
//
// 用法：node tools/check-bundle-modules.mjs
// 退出码：0 = 接线完整；1 = 有缺失

import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ENTRY = path.join(ROOT, 'src', 'userscript-entry.js');
const BUNDLE = path.join(ROOT, 'script.js');

// 每个源文件必须**直接**导入的生产模块。
// 分两层写是因为旧检查把这两件事混成一句话（grep 入口文件名），
// 于是 zip-builder / docx-builder 这种"经 export-builder 间接进入"的合法接线被当成缺陷，
// 而真正的故障（入口没接上模块、或符号被摇掉了）反而看不见。
const REQUIRED_IMPORTS = {
  'src/userscript-entry.js': [
    'note-parser',
    'collection-status',
    'export-builder',
    'export-pure',
    'state',
    'fetch-scheduler',
    'dialog',
    'list-scope',
    'time-filter',
    'broadcast-parser',
    'broadcast-flow',
    'backup-plan',
    // 第 7 轮：导出方案。两个都必须直接接上——profile-ui 不在入口被调一次，
    // 面板上就没有方案条，用户看得到功能没接线和没实现长得一模一样。
    'export-profile',
    'profile-ui',
    // 第 9 轮：抓取状态词表 / 去重 / Notion 交付层都必须在入口真的接上。
    // 少了这三行，"代码写了但没接"和"根本没写"在面板上长得一模一样。
    'fetch-status',
    'dedupe',
    'notion-builder',
    'diagnostic-privacy',
    // 第 12 轮：更新通道判定必须在入口接上——没接的话面板就没有版本号与更新状态，
    // 用户照样能用，只是永远不会知道自己那份能不能自动更新（看不见的缺陷）。
    'update-channel',
    'progress-ui',
    'platform-bridge',
    'text-encoding',
  ],
  'src/backup-plan.mjs': ['collection-status'],
  'src/export-builder.mjs': [
    'xlsx-builder',
    'docx-builder',
    'zip-builder',
    'export-pure',
    'note-parser',
    'notion-builder',
    'notion-schema',
  ],
};

// 模块 → 一个只有它自己导出的代表性符号（用来证明"确实进了 bundle"）
const BUNDLE_SYMBOLS = {
  'note-parser': 'parseNoteItems',
  'export-builder': 'buildBroadcastMarkdown',
  // 第 11 轮加的交付层助手：它们没接上，包里的审计块就只是"看起来生成了"
  'export-pure': ['effectiveSchema', 'reconcileFieldsForGroup', 'groupAllowedFieldIds',
    // 第 14 轮 P1：抓取点的日期归一。它一旦被断线，esbuild 就把整个函数 tree-shake 掉
    // （本机实测：去掉调用点 → 产物里 0 次；接回来 → 2 次），所以查符号名等于查接线。
    'normalizeMarkedAtText',
    // 第 15 轮 · 体验：字段对话框的按类别候选。断线就等于对话框又回到"音乐也列出版社"。
    'mediaFieldPlan'],
  'fetch-status-extra': null,
  'xlsx-builder': 'buildXlsx',
  'progress-ui': ['summarizeBackupStages', 'buildCompletionSummaryData'],
  'platform-bridge': ['isExtensionRuntime', 'sendExtensionFetch'],
  'text-encoding': ['decodeHtmlBytes', 'extractDetailTitle', 'extractListItemTitle', 'repairUtf8AsLatin1Mojibake', 'decodeHtmlEntities'],
  'zip-builder': 'createZip',
  'docx-builder': 'buildNotesDocx',
  'state': 'createSerializedTask',
  'fetch-scheduler': 'createRateGate',
  'dialog': 'resolveFormatSelection',
  'fetch-status': ['summarizeFetchStatuses', 'classifyFetchFailure'],
  'backup-plan-audit': null,
  'dedupe': 'renderDedupeReport',
  'notion-builder': 'buildNotionCsv',
  'notion-schema': 'buildNotionMigrationPlan',
  'list-scope': ['pickListScope', 'findItemContainer'],
  'time-filter': 'decideStopPaging',
  'broadcast-parser': 'parseBroadcastItems',
  'broadcast-flow': 'mergeBroadcastPage',
  // 一个模块只查一个符号是不够的：第 10 轮就出现过"接了 backup-plan 但没接
  // restoreBackupTasks（于是走的是内联旧逻辑）"这种半接线状态。
  'backup-plan': ['stabilizeManifestFiles', 'restoreBackupTasks', 'backupIncludeFromStatuses',
    // 第 11 轮的交付层审计：没接上就等于"包里的计数解释只存在于代码里"
    'buildBackupCountAudit', 'describeFieldAudit',
    // 第 15 轮 · 透明度：「这次到底会导出什么」的摘要真源，没接上预览框就是空壳
    'describeBackupPlan',
    // 第 15 轮补：方案摘要要点名类别，标签表断线就退回「N 个类别」
    'scopeLabelMap'],
  'collection-status': ['resolveStatusSelection', 'statusesOf', 'statusLabelsOf', 'normalizeCollectionStatus'],
  'diagnostic-privacy': 'buildDiagnosticDisclosure',
  'update-channel': ['describeInstallChannel', 'formatUpdateCheck', 'readMetaDirective', 'compareVersions'],
  'export-profile': ['resolveRunPlan',
    // 第 15 轮补：把「2 个类别」换成点名的类别（面板那一行的可见处）
    'describeScope'],
  'profile-ui': 'createProfileUi',
  'build-guard': null, // 只在构建期使用，**不该**进产物
};

const problems = [];

/** 取出某个文件里 `from './x.mjs'` 形式的模块名 */
function directImports(file) {
  const src = fs.readFileSync(path.join(ROOT, file), 'utf-8');
  return [...src.matchAll(/from\s+['"]\.\/([^'.]+)\.mjs['"]/g)].map((m) => m[1]);
}
for (const [file, mods] of Object.entries(REQUIRED_IMPORTS)) {
  const got = directImports(file);
  for (const mod of mods) {
    if (!got.includes(mod)) problems.push(`${file} 未直接导入 src/${mod}.mjs`);
  }
}

if (!fs.existsSync(BUNDLE)) {
  problems.push('找不到 script.js，请先 npm run build');
} else {
  const bundle = fs.readFileSync(BUNDLE, 'utf-8');
  for (const [mod, symbol] of Object.entries(BUNDLE_SYMBOLS)) {
    if (symbol === null) {
      // build-guard 只被 build.mjs 与 CI 用，进产物等于把开发期工具塞给用户
      if (bundle.includes('checkBundleIsUserscriptSafe')) {
        problems.push('src/build-guard.mjs 不该被打进产物（它是构建期工具）');
      }
      continue;
    }
    for (const name of Array.isArray(symbol) ? symbol : [symbol]) {
      if (!bundle.includes(name)) problems.push(`产物里找不到 ${mod} 的导出符号 ${name}（可能被 tree-shake 或接线断了）`);
    }
  }
  // 广播相关的用户可见字符串必须在产物里（比"符号名在"更接近"功能真的在"）：
  // 中文界面文案、Markdown 落盘目录、列表页路径
  // 方案条的 DOM id 必须在产物里：它比符号名更接近"面板上真的有这一行"
  for (const needle of ['douban-media-export-profile-bar', 'douban-media-export-profile', 'renderProfileBar']) {
    if (!bundle.includes(needle)) problems.push(`产物里找不到导出方案接线标记：${needle}`);
  }
  // 第 15 轮 · 体验改动的 DOM 标记：符号在不代表按钮在（innerHTML 冲掉过一次方案条，
  // 那次的教训就是"只查函数名会放行一个看不见的功能"）。
  for (const needle of [
    'data-dbx-field-toggle',
    'data-dbx-field-notice',
    'data-dbx-backup-preview',
    'data-dbx-scope-presets',
    'data-dbx-enrich-input',
  ]) {
    if (!bundle.includes(needle)) problems.push(`产物里找不到第 15 轮的体验接线标记：${needle}`);
  }
  for (const needle of ['\u5E7F\u64AD', 'broadcasts/', '/statuses']) {
    const label = needle === '\u5E7F\u64AD' ? '「广播」文案' : needle;
    if (!bundle.includes(needle) && !new RegExp(needle).test(bundle)) {
      problems.push(`产物里找不到广播接线标记：${label}`);
    }
  }
}

const directTotal = Object.values(REQUIRED_IMPORTS).reduce((n, list) => n + list.length, 0);
console.log(`check-bundle-modules: 接线声明 ${directTotal} 项（${Object.keys(REQUIRED_IMPORTS).length} 个文件），产物符号核对 ${Object.keys(BUNDLE_SYMBOLS).length} 项`);
if (problems.length) {
  problems.forEach((p) => console.error(`  ✗ ${p}`));
  process.exit(1);
}
console.log('check-bundle-modules: 接线完整');
