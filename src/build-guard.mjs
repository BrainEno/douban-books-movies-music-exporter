// ============================================================
// 构建产物守卫：确认 bundle 里没有残留 ESM 语法
//
// 起因（本轮真实踩到）：build.mjs 原来用
//     finalContent.includes('import ') || finalContent.includes('from ')
// 来判断"有没有 ESM import"。这个判断是错的 —— 普通 JS 里的
//     const from = params.get('t_from')
//     `结束日期无效：${toInput.error}`
// 都会命中 'from '，于是每次构建都打印一条"产物可能无法安装"的警告。
// 一个永远在叫的警报等于没有警报：真的漏进一句 `import ... from '...'`
// 时（Tampermonkey 非 module 环境会直接 SyntaxError），没人再看它。
//
// 所以判定必须**看语法位置**而不是子串：ESM 语句总是出现在行首，
// 关键字后紧跟空白 / `{` / `*` / 引号 / `(`。字符串内部的 from / import
// 不再是误报源。
// ============================================================

// 行首的 import/export 语句（含多行 `import {\n` 形式）
const ESM_STATEMENT = /^[ \t]*(?:import|export)[ \t]*(?:[{*'"(\s]|async[\s]|default[\s])/gm;
// 顶部 UserScript 元数据块（@grant 之类）里出现 import 字样是正常的，必须先剥掉
const USERSCRIPT_HEADER = /^\/\/ ==UserScript==[\s\S]*?^\/\/ ==\/UserScript==/m;
// 源码地图注释与合法的非 ESM 用法
const ALLOWED_LINES = [
  // CommonJS 风格（本项目产物不该有，但历史脚本里 require 不算 ESM）
  /^[ \t]*\/\//,
];

/**
 * 找出 bundle 里所有"疑似 ESM 语句"的行。
 * @param {string} code bundle 全文
 * @returns {{line:number, text:string}[]}
 */
export function findEsmStatements(code) {
  const text = String(code || '').replace(USERSCRIPT_HEADER, '');
  const hits = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ALLOWED_LINES.some((re) => re.test(line))) continue;
    ESM_STATEMENT.lastIndex = 0;
    // 逐行判定：把多行标志退回成"行首关键字"检查，避免 lastIndex 跨行漂移
    if (/^[ \t]*(?:import|export)[ \t]*(?:[{*'"(\s]|async\s|default\s)/.test(line)) {
      hits.push({ line: i + 1, text: line.trim().slice(0, 120) });
    }
  }
  return hits;
}

/**
 * 动态 import() 也算 ESM 依赖：非 module 环境里 `import()` 仍可用，
 * 但解析裸模块名会失败，所以单独报出来让人看一眼。
 */
export function findDynamicImports(code) {
  const text = String(code || '').replace(USERSCRIPT_HEADER, '');
  const hits = [];
  const re = /\bimport\s*\(\s*(['"])([^'"]+)\1/g;
  let m;
  while ((m = re.exec(text)) !== null) hits.push({ specifier: m[2] });
  return hits;
}

/**
 * 构建后置校验的主入口。
 * @param {string} code
 * @returns {{ok:boolean, esmStatements:object[], dynamicImports:object[], messages:string[]}}
 */
export function checkBundleIsUserscriptSafe(code) {
  const esmStatements = findEsmStatements(code);
  const dynamicImports = findDynamicImports(code);
  const messages = [];
  if (esmStatements.length) {
    messages.push(
      `产物里发现 ${esmStatements.length} 处 ESM 语句（首个在第 ${esmStatements[0].line} 行：${esmStatements[0].text}）。`
        + '非 module 环境会直接 SyntaxError，脚本装不上。'
    );
  }
  if (dynamicImports.length) {
    messages.push(
      `产物里发现 ${dynamicImports.length} 处动态 import()：${dynamicImports.map((d) => d.specifier).join(', ')}。`
        + '浏览器无法解析裸模块名，请改为静态内联。'
    );
  }
  return { ok: messages.length === 0, esmStatements, dynamicImports, messages };
}
