// ============================================================
// 变异检验（mutation check）
//
// 目的：证明测试真的在守行为，而不是"恰好为绿"。
// 做法：把生产代码里的某个关键实现改回它有缺陷的版本，跑对应测试，
//       要求它**必须变红**（并且是预期的那条断言变红）。改完立刻还原。
//
// 为什么要有这个工具，而不是只在文档里写"我们做了变异测试"：
// 上一轮 PR 的教训就是"每个结论都必须能重跑"。这里把变异步骤固化成脚本，
// 任何人 `node tools/mutation-check.mjs` 都能重新得到同一份证据。
//
// 用法：
//   node tools/mutation-check.mjs            # 跑全部（慢的那几条会重新构建产物）
//   node tools/mutation-check.mjs --fast     # 只跑不依赖构建产物的（秒级）
//   node tools/mutation-check.mjs --only=M3  # 只跑某一条
//
// 退出码：0 = 每条预期缺陷都被对应测试抓到；1 = 有测试没能抓到（说明断言是假的）
// ============================================================

import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');

/**
 * @typedef {object} Mutation
 * @property {string} id
 * @property {string} file 相对仓库根
 * @property {string} from 原文片段（必须**唯一**出现，否则拒绝执行）
 * @property {string} to   改坏后的片段
 * @property {string} cmd  要跑的测试命令
 * @property {RegExp} expectMustFail  期望变红的测试名（证明是这条断言在守门）
 * @property {boolean} [needsBuild]   是否需要先 npm run build（E2E 跑的是 script.js）
 * @property {string} why  这条变异在模拟什么缺陷
 */
/** @type {Mutation[]} */
const MUTATIONS = [
  {
    id: 'M1',
    file: 'src/broadcast-flow.mjs',
    from: 'const key = broadcastStateKey(item);',
    to: "const key = broadcastStateKey(String(sid));",
    why: '把 id 字符串传给接收对象的去重键函数（本轮真实踩到的缺陷：整页塌成 1 条）',
    cmd: 'node test_broadcast_flow.mjs',
    expectMustFail: /B\.2|B\.1/,
  },
  {
    id: 'M2',
    file: 'src/broadcast-flow.mjs',
    from: 'export function selectBroadcastExportItems(state, filter) {\n  const all = state && Array.isArray(state.items) ? state.items : [];\n  const result = filterItemsByTime(all, filter);',
    to: 'export function selectBroadcastExportItems(state, filter) {\n  const all = state && Array.isArray(state.items) ? state.items : [];\n  const result = { kept: all, dropped: [], undated: [], counts: { kept: all.length, dropped: 0, undated: 0 } };',
    why: '时间筛选只在 UI 提示、没有落到数据层（导出集合仍是全量）',
    cmd: 'node test_broadcast_flow.mjs',
    expectMustFail: /E\.1|E\.2/,
  },
  {
    id: 'M3',
    file: 'src/time-filter.mjs',
    from: '  const required = Number.isInteger(input.consecutivePages) && input.consecutivePages > 0 ? input.consecutivePages : 2;',
    to: '  const required = 1;',
    why: '只看一页就宣布"到达时间下界"（会漏掉后面仍在范围内的页）',
    cmd: 'node test_time_filter.mjs',
    expectMustFail: /D\./,
  },
  {
    id: 'M4',
    file: 'src/time-filter.mjs',
    from: '    const day = toCivilDateCn(iso);',
    to: '    const day = iso ? String(iso).slice(0, 10) : null;',
    why: '用 UTC 字符串前缀代替北京时区日历日（跨时区边界日会被误删/误留）',
    cmd: 'node test_time_filter.mjs',
    expectMustFail: /A\.|C\.|D\./,
  },
  {
    id: 'M5',
    file: 'src/broadcast-parser.mjs',
    from: "  if (/请输入验证码|安全验证|请重新登录/.test(text) && !findBroadcastItems(doc).length) {",
    to: "  if (false && /请输入验证码|安全验证|请重新登录/.test(text) && !findBroadcastItems(doc).length) {",
    why: '取消登录墙识别（于是登录页会被当成"结构不匹配"甚至"没有广播"）',
    cmd: 'node test_broadcast_parser.mjs',
    expectMustFail: /A\./,
  },
  {
    id: 'M6',
    file: 'src/export-pure.mjs',
    from: "    return [who, snippet, link].filter(Boolean).join(' — ');",
    to: '    return JSON.stringify(r);',
    why: '表格单元格里塞整段 JSON（Notion/Excel 里读不出转发关系）',
    cmd: 'node test_broadcast_export.mjs',
    expectMustFail: /C\.1|B\.1/,
  },
  {
    id: 'M7',
    file: 'src/export-pure.mjs',
    from: '    if (seen.has(field.id)) continue;',
    to: '    if (false && seen.has(field.id)) continue;',
    why: '字段表不去重（日记列与广播列同名时会产出重复表头，Notion 变成 "… (1)"）',
    cmd: 'node test_broadcast_export.mjs',
    expectMustFail: /A\.3/,
  },
  {
    id: 'M8',
    file: 'src/docx-builder.mjs',
    from: "  const broadcastItems = list.filter((item) => resolveItemMediaType(item) === 'broadcast');",
    to: '  const broadcastItems = []; // 变异：Word 不再收广播',
    why: 'Word 导出漏掉广播（只有 CSV 有正文，其余格式静默丢失）',
    cmd: 'node test_broadcast_export.mjs',
    expectMustFail: /B\.9/,
  },
  {
    id: 'M11',
    file: 'src/export-pure.mjs',
    from: 'export function isBroadcastItem(item) {',
    to: 'export function isBroadcastItem() {\n  return false;',
    why: '广播条目识别失效 ⇒ 表头不带广播列、DOCX 时间线也空了（一处判定被多处复用）',
    cmd: 'node test_broadcast_export.mjs',
    expectMustFail: /A\.2|B\.1/,
  },
  {
    id: 'M12',
    file: 'src/state.mjs',
    from: "  const isBroadcast = resolveItemMediaType(item) === 'broadcast';",
    to: '  const isBroadcast = false; // 变异：广播按普通条目剥离正文',
    why: 'lite 档把广播正文整段剥掉（备份出来是空白正文，且原帖可能已删除）',
    cmd: 'node test_state.mjs',
    expectMustFail: /H\.4|H\.5|H\.6/,
  },
  {
    id: 'M13',
    file: 'src/state.mjs',
    from: "    ...(flow ? { broadcast: flow } : {}),",
    to: '    // 变异：不落盘流程元数据',
    why: '筛选范围与早停证据不落盘 ⇒ 续抓时第二页重新开始计数、范围丢失',
    cmd: 'node test_state.mjs',
    expectMustFail: /H\.1|H\.3/,
  },
  {
    id: 'M9',
    file: 'src/userscript-entry.js',
    from: '      applyTimeFilterParams(url, spec);\n      return url.toString();',
    to: '      return url.toString();',
    why: '翻页不带时间范围（第二页用错范围收集，最后导出的是混合区间）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.52/,
  },
  {
    id: 'M10',
    file: 'src/userscript-entry.js',
    from: '      const selected = selectBroadcastExportItems(state, filter);',
    to: '      const selected = { items: state.items, dropped: [], undated: [], counts: {}, storedTotal: state.items.length };',
    why: '交付前不套时间筛选（与 M2 同族，但这一条打在装配层：证明 E2E 也能抓到）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.49/,
  },

  // ---------- 第 6 轮：一键全量备份 ----------
  {
    id: 'M14',
    file: 'src/state.mjs',
    from: '    ...(backup ? { backup } : {}),',
    to: '    ...(false ? { backup } : {}),',
    why: '断点任务表不落盘（R5-3 同族缺陷）：存档回来时"哪一类抓到第几页"全丢，续跑变成从头再抓几小时',
    cmd: 'node test_state.mjs',
    expectMustFail: /I\.1|I\.2/,
  },
  {
    id: 'M15',
    file: 'src/backup-plan.mjs',
    from: "  if (items === 0 && failedPages >= pages) return failedPages ? 'failed' : 'partial';",
    to: "  if (items === 0 && failedPages >= pages) return 'partial';",
    why: '每页都失败、一条没抓到的类别被粉饰成"部分完成"：清单与状态栏一起骗人',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /E\.2b/,
  },
  {
    id: 'M16',
    file: 'src/backup-plan.mjs',
    from: '  if (targetOrigin !== baseOrigin) {',
    to: '  if (false) {',
    why: '取消跨站点守卫：页面里被污染的分页链接会把备份带到别的域名上去',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /C\.8/,
  },
  {
    id: 'M17',
    file: 'src/backup-plan.mjs',
    from: '  if (basePerson && nextPerson && basePerson !== nextPerson) {',
    to: '  if (false) {',
    why: '取消跨用户守卫：顺着"下一页"抓到别人的主页，把别人的条目当成我的备份',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /C\.9/,
  },
  {
    id: 'M18',
    file: 'src/backup-plan.mjs',
    from: '    if (actual === claimed) return { text, bytes: actual, stable: true, passes: pass };',
    to: '    return { text, bytes: actual, stable: true, passes: pass };',
    why: 'MANIFEST 只跑一轮就自称收敛：清单里 MANIFEST.json 自己的体积是个假数字',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /I\.1/,
  },
  {
    id: 'M19',
    file: 'src/userscript-entry.js',
    from: '      if (selectedMedia === "backup") {',
    to: '      if (false) {',
    why: '备份的字段对话框不给日记/广播列 ⇒ 表头过滤把正文列静默吃掉（单测全选看不到，只有真实弹窗能暴露）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.59/,
  },
  {
    id: 'M20',
    file: 'src/userscript-entry.js',
    from: '        if (abortAll) break;',
    to: '        if (false) break;',
    why: '撞上登录墙后不熔断后续类别：每个类别都再撞一次墙，加深风控还把"部分备份"拖成整轮卡死',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.62/,
  },
  {
    id: 'M21',
    file: 'src/userscript-entry.js',
    from: '      for (const [group, dirName] of [...BACKUP_GROUP_DIRS, ["misc", "misc"]]) {',
    to: '      for (const [group, dirName] of [["misc", "misc"]]) {',
    why: '不做分类别拆分：全部混进一张表，书/影/音/日记/广播互相污染列（Notion 里几十列空值）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.58|E2E\.59/,
  },
  {
    id: 'M22',
    file: 'src/state.mjs',
    from: "  if (typeof storage.key === 'function' && typeof storage.length === 'number') {",
    to: '  if (false) {',
    why: 'listStateKeys 只认 storage.keys()：真实 localStorage 没有 keys()，只有 length + key(i)，浏览器里永远列不出存档（测试注入的 Map 型假对象却有 keys()）',
    cmd: 'node test_state.mjs',
    expectMustFail: /D\.8/,
  },
  {
    id: 'M23',
    file: 'src/backup-plan.mjs',
    from: '      corrupt.push(entry.key);',
    to: '      void entry;',
    why: '存档汇总把读不出来的键悄悄丢掉：用户看到"没有存档"，实际有一堆坏数据占着配额，也没法清理',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /L\.5/,
  },
  // ---------- 第 7 轮：导出方案 ----------
  {
    id: 'M25',
    file: 'src/export-profile.mjs',
    from: "          issues.push('default-demoted');\n          profile.id = newProfileId(now().getTime() + imported.length + 1, Math.random());",
    to: "          issues.push('default-demoted');",
    why: '导入的方案保留 id=default：伪造的"内置默认"顶掉真的那份，用户从此删不掉也恢复不回来',
    cmd: 'node test_export_profile.mjs',
    expectMustFail: /E\.14|B\.6|F\.3/,
  },
  {
    id: 'M26',
    file: 'src/export-profile.mjs',
    from: 'enrich: parseBoolFlag(input.enrich, true),',
    to: 'enrich: input.enrich != null,',
    why: 'enrich:0 被读成 true：方案明明说不补详情页，实际照样逐条请求（几百次多余请求 + 更容易撞风控）',
    cmd: 'node test_export_profile.mjs',
    expectMustFail: /H\.1|C\.1/,
  },
  {
    id: 'M27',
    file: 'src/export-pure.mjs',
    from: "  const map = columnLabels && typeof columnLabels === 'object' ? columnLabels : null;",
    to: '  const map = null;',
    why: '自定义列名不再落到表头（方案里改的名字只在输入框里活着，下载下来还是默认列名）',
    cmd: 'node test_export_pure.mjs',
    expectMustFail: /H\.1|H\.2|H\.3|H\.4/,
  },
  {
    id: 'M28',
    file: 'src/userscript-entry.js',
    from: '      const auto = autoSelectionFor(selectedMedia);',
    to: '      const auto = null;',
    why: '装配层没把方案接上单类导出（面板有方案条、导出却照旧全量）：纯函数单测全绿，只有真实 bundle 能发现',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.68/,
  },
  {
    id: 'M24',
    file: 'src/userscript-entry.js',
    from: '        keys = listStateKeys(storage);',
    to: '        keys = [];',
    why: '面板不再枚举存档（collectArchiveEntries 直接给空表）：必须跑真实 bundle 才能发现的接线缺陷',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.66/,
  },

  // ---------- 第 15 轮：按类别出候选 / 备份范围透明化 ----------
  {
    id: 'M29',
    file: 'src/export-pure.mjs',
    from: '    if (!known || fieldFillsForMedia(f, media)) {',
    to: '    if (true) {',
    why: '字段候选不再按媒体过滤（回到"音乐导出也列出装帧/页数/导演"的老问题，用户实测抱怨的那一条）',
    cmd: 'node test_export_pure.mjs',
    expectMustFail: /M\.1|M\.2|M\.3|M\.9/,
  },
  {
    id: 'M30',
    file: 'src/backup-plan.mjs',
    from: '  if (input.enrichDetails === false) {',
    to: '  if (false) {',
    why: '关掉补抓时不再点名哪些列会整列为空：只说"更快"，用户拿到空表才知道被骗（第 13 轮空列事故的 UX 版）',
    cmd: 'node test_backup_plan.mjs',
    expectMustFail: /O\.4/,
  },
  {
    id: 'M31',
    file: 'src/userscript-entry.js',
    from: '        const options = dialogPlan.shown;\n        const hiddenOptions = dialogPlan.hidden;',
    to: '        const options = universe;\n        const hiddenOptions = [];',
    why: '对话框没接上按类别的候选（纯函数层过滤正确、UI 却照旧全量铺开：只有真实 bundle 能发现）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.25/,
  },
  {
    id: 'M32',
    file: 'src/userscript-entry.js',
    from: '      const pendingScope = takePendingBackupScope();',
    to: '      const pendingScope = null;',
    why: '预览框点「就按这个开始」之后范围丢失：用户确认完还得再选一次，等于这个入口白做',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.96/,
  },
  {
    id: 'M33',
    file: 'src/userscript-entry.js',
    from: '        if (typeof parsed.t !== "number" || Date.now() - parsed.t > PENDING_SCOPE_TTL_MS) return null;',
    to: '        if (false) return null;',
    why: '待用范围没有时效：昨天确认的一半范围今天照样生效，用户看到的是"我没这么选过"',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.96b/,
  },
  {
    id: 'M34',
    file: 'src/userscript-entry.js',
    from: '        contentNodes.push(presetBar, summary, enrich, enrichWarn);',
    to: '        contentNodes.push(summary, enrich, enrichWarn);',
    why: '快捷范围条没进对话框（代码写了、按钮看不见：innerHTML 时代最常见的"接了但没接"）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.98/,
  },
  {
    id: 'M35',
    file: 'src/userscript-entry.js',
    from: '        const enrichChecked = !profile || profile.enrich !== false;',
    to: '        const enrichChecked = false;',
    why: '补抓详情页不是默认开（"只有书名没有作者"的根因就在这一个布尔上）',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.95/,
  },
  {
    id: 'M36',
    file: 'src/userscript-entry.js',
    from: '        scopeLabels: scopeLabelMap,',
    to: '        // 变异：装配层没把标签表交给方案 UI',
    why: '方案类别标签断线（describeProfile 退回「2 个类别」）：函数都在、单测全绿，面板上却看不见类别',
    cmd: 'node test_e2e.mjs',
    needsBuild: true,
    slow: true,
    expectMustFail: /E2E\.99/,
  },
  {
    id: 'M37',
    file: 'src/export-profile.mjs',
    from: '  if (scope) bits.push(describeScope(scope, ctx));',
    to: '  if (scope) bits.push(`${scope.length} 个类别`);',
    why: '摘要又只报数字不点名类别（用户明确说过"选择要看得见"）',
    cmd: 'node test_export_profile.mjs',
    expectMustFail: /I\.1|I\.8/,
  },
];

function run(cmd, opts = {}) {
  return spawnSync(cmd, { cwd: ROOT, encoding: 'utf-8', shell: true, maxBuffer: 64 * 1024 * 1024, ...opts });
}

const args = process.argv.slice(2);
const fastOnly = args.includes('--fast');
const only = (args.find((a) => a.startsWith('--only=')) || '').split('=')[1];

let targets = MUTATIONS.filter((m) => (only ? m.id === only : true)).filter((m) => (fastOnly ? !m.needsBuild : true));
if (!targets.length) {
  console.error('没有匹配的变异项');
  process.exit(1);
}

let caught = 0;
let escaped = 0;
const lines = [];
for (const m of targets) {
  const abs = path.join(ROOT, m.file);
  const original = fs.readFileSync(abs, 'utf-8');
  const occurrences = original.split(m.from).length - 1;
  if (occurrences !== 1) {
    console.error(`✗ ${m.id}: 目标片段在 ${m.file} 里出现 ${occurrences} 次（需要恰好 1 次），跳过以免误改`);
    escaped += 1;
    continue;
  }
  console.log(`\n[${m.id}] ${m.why}`);
  try {
    fs.writeFileSync(abs, original.replace(m.from, m.to), 'utf-8');
    if (m.needsBuild) {
      const b = run('npm run build');
      if (b.status !== 0) {
        console.log(`  ! 构建失败（变异本身语法不合法？）：${String(b.stderr || b.stdout).split('\n').slice(0, 3).join(' / ')}`);
      }
    }
    const r = run(m.cmd, { timeout: m.slow ? 1800000 : 300000 });
    const out = `${r.stdout || ''}${r.stderr || ''}`;
    const failedNames = [...out.matchAll(/✗\s+([^\n:：]+)[:：\n]/g)].map((x) => x[1].trim());
    const killed = r.status !== 0 && failedNames.some((n) => m.expectMustFail.test(n));
    if (killed) {
      caught += 1;
      console.log(`  ✓ 测试变红并被预期断言抓住：${failedNames.filter((n) => m.expectMustFail.test(n)).join(', ')}`);
      lines.push(`| ${m.id} | ${m.why} | \`m.expectMustFail\` | ${failedNames.slice(0, 3).join('、')} |`);
    } else if (r.status !== 0) {
      caught += 1;
      console.log(`  ~ 测试变红，但失败的断言不是预期的那条：${failedNames.slice(0, 4).join(', ') || '(未解析出测试名)'}`);
      lines.push(`| ${m.id} | ${m.why} | 期望 ${m.expectMustFail} | ${failedNames.slice(0, 3).join('、') || '未解析'} |`);
    } else {
      escaped += 1;
      console.log('  ✗ 未被抓住：这条缺陷改回去测试仍然是绿的 ⇒ 相应断言没有实际守门');
      lines.push(`| ${m.id} | ${m.why} | — | **未被抓住** |`);
    }
  } finally {
    fs.writeFileSync(abs, original, 'utf-8');
    if (m.needsBuild) run('npm run build');
  }
}

console.log('\n===== 变异检验汇总 =====');
lines.forEach((l) => console.log(l));
console.log(`\n共 ${targets.length} 条变异：${caught} 条被测试抓住，${escaped} 条逃逸`);
process.exit(escaped ? 1 : 0);
