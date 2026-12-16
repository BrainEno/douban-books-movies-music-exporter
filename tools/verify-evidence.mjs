#!/usr/bin/env node
// ============================================================
// 真机证据自检（skills/douban-live-evidence）
//
// 为什么需要这个工具：验收靠的是真机产出的 evidence 目录，而"agent 说它跑过了"
// 与"证据真的成立"是两件事。本工具把证据变成可机验的契约：
//   FAIL = 证据本身不成立（文件缺失 / 账目自相矛盾 / 声明与 zip 不符 / 线上行数变少）
//   WARN = 证据成立但暴露产品缺陷（某列填充率 0%、双语表头还在、抓取失败）
// 两者必须分开：**绝不允许为了让 WARN 消失去改数据**，那正是我们反复踩的坑。
//
// 用法：node tools/verify-evidence.mjs <evidence 目录> [--json]
// 退出码：0 = 无 FAIL；1 = 有 FAIL；2 = 用法/读取错误
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { parseZip, zipEntryText } from '../src/zip-builder.mjs';

const SCRIPT_MANAGER_NAMES = ['tampermonkey', 'violontmonkey', 'violentmonkey', 'userscript', 'camora', '脚本猫', '油猴'];
const RUN_KINDS = ['backup', 'single-media', 'resume', 'diagnostic', 'notion-import', 'obsidian', 'manual-review'];
const SEVERITIES = ['blocker', 'major', 'minor', 'info'];
const ROW_MEDIAS = ['book', 'movie', 'music', 'note', 'broadcast'];
// 第 9 轮新接上的真字段：真机上填不出来就是要改选择器，必须显式出现在报告里
const WATCH_FIELDS = {
  movie: ['director', 'writers', 'casts', 'imdb', 'language', 'genre', 'summary'],
  music: ['identifier', 'publisherOrStudio', 'medium', 'discCount', 'genre', 'summary'],
  book: ['originalTitle', 'binding', 'pages', 'series', 'summary'],
  note: ['bodyMarkdown', 'publishedAt'],
  broadcast: ['bodyMarkdown', 'publishedAt'],
};

const results = [];
function add(level, code, message, extra) {
  results.push({ level, code, message, ...(extra ? { extra } : {}) });
}
const PASS = (c, m, e) => add('PASS', c, m, e);
const FAIL = (c, m, e) => add('FAIL', c, m, e);
const WARN = (c, m, e) => add('WARN', c, m, e);

function asArray(v) {
  return Array.isArray(v) ? v : [];
}
function isObj(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}
function num(v) {
  return typeof v === 'number' && Number.isFinite(v);
}
function iso(v, where) {
  if (typeof v !== 'string' || Number.isNaN(Date.parse(v))) {
    FAIL('TIME', `${where} 需要 ISO 时间，实际：${JSON.stringify(v)}`);
    return false;
  }
  return true;
}

/** 逐层取值，缺了就以 FAIL 记录（而不是静默跳过，静默跳过等于"没验"） */
function need(cond, where, what) {
  if (!cond) FAIL('SHAPE', `${where} 缺少${what}`);
  return !!cond;
}

function main() {
  const args = process.argv.slice(2);
  const jsonOnly = args.includes('--json');
  const dir = args.find((a) => !a.startsWith('--'));
  if (!dir) {
    console.error('用法：node tools/verify-evidence.mjs <evidence 目录> [--json]');
    return 2;
  }
  const root = path.resolve(dir);
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    console.error(`证据目录不存在或不是目录：${root}`);
    return 2;
  }
  const manifestPath = path.join(root, 'evidence.json');
  if (!fs.existsSync(manifestPath)) {
    console.error(`缺少入口文件：${manifestPath}`);
    return 2;
  }
  let ev;
  try {
    ev = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  } catch (e) {
    console.error(`evidence.json 解析失败：${e.message}`);
    return 2;
  }

  verifyTop(ev);
  verifyEnvironment(ev);
  verifyRepo(ev);
  verifyRuns(ev, root);
  verifyDom(ev, root);
  verifyNotion(ev);

  const fails = results.filter((r) => r.level === 'FAIL');
  const warns = results.filter((r) => r.level === 'WARN');

  if (jsonOnly) {
    console.log(JSON.stringify({ root, fails: fails.length, warns: warns.length, results }, null, 2));
  } else {
    console.log(`\n===== 真机证据自检 · ${path.basename(root)} =====\n`);
    for (const r of results) {
      const tag = r.level === 'PASS' ? '✓' : r.level === 'WARN' ? '! ' : '✗';
      console.log(`  ${tag} [${r.level}] ${r.code} · ${r.message}${r.extra ? `  → ${r.extra}` : ''}`);
    }
    console.log(
      `\n结论：${fails.length === 0 ? '证据成立' : '证据不成立（必须先补齐再交付）'}` +
        ` · FAIL ${fails.length} · WARN ${warns.length} · PASS ${results.length - fails.length - warns.length}`,
    );
    if (warns.length) {
      console.log('WARN 是产品缺陷清单，不是证据问题 —— 不要为了让它消失去改数据：');
      warns.forEach((w) => console.log(`  - ${w.message}`));
    }
    console.log('');
  }
  return fails.length === 0 ? 0 : 1;
}

function verifyTop(ev) {
  if (ev.schemaVersion !== 1) FAIL('VERSION', `schemaVersion 应为 1，实际 ${JSON.stringify(ev.schemaVersion)}`);
  need(typeof ev.case === 'string' && ev.case.trim(), 'evidence', ' case（本轮 case id）');
  iso(ev.collectedAt, 'collectedAt');
  asArray(ev.runs).length ? PASS('SHAPE', `runs ${asArray(ev.runs).length} 轮`) : FAIL('SHAPE', 'evidence 没有任何 run（一轮真机运行都没记录）');
}

function verifyEnvironment(ev) {
  const env = isObj(ev.environment) ? ev.environment : null;
  if (!env) {
    FAIL('ENV', '缺少 environment');
    return;
  }
  for (const k of ['os', 'browser', 'scriptVersion']) {
    if (!env[k]) FAIL('ENV', `environment.${k} 必填`);
  }
  const manager = isObj(env.scriptManager) ? String(env.scriptManager.name || '').toLowerCase() : '';
  if (!manager) FAIL('ENV', 'environment.scriptManager.name 必填（Tampermonkey / 脚本猫 / Violentmonkey）');
  else if (!SCRIPT_MANAGER_NAMES.some((n) => manager.includes(n))) WARN('ENV', `脚本管理器名称不认识：${env.scriptManager.name}`);
  // 真机事实：脚本猫只认 .user.js 结尾的链接，裸 .js 不触发安装
  const url = String(env.installedFrom || '');
  if (!url) FAIL('ENV', 'environment.installedFrom 必填（要能证明装的是哪份字节）');
  else if (!/\.user\.js$/.test(url)) FAIL('ENV', `安装地址必须以 .user.js 结尾，实际：${url}`);
  else if (!url.includes('/raw/')) WARN('ENV', `安装地址不是分支/标签固定 raw 链接：${url}`);
  if (!/^\d+\.\d+\.\d+/.test(String(env.scriptVersion || ''))) FAIL('ENV', `scriptVersion 形如 2.4.0，实际 ${JSON.stringify(env.scriptVersion)}`);
}

function verifyRepo(ev) {
  const checks = asArray(isObj(ev.repo) ? ev.repo.checks : null);
  if (!checks.length) {
    FAIL('REPO', 'repo.checks 为空：本仓的 build / test:unit / e2e / lint 结果没有记录');
    return;
  }
  const need4 = ['npm run build', 'npm run test:unit', 'node test_e2e.mjs', 'npm run lint'];
  for (const cmd of need4) {
    const hit = checks.find((c) => String(c.cmd || '').includes(cmd.replace('npm run ', '')));
    if (!hit) FAIL('REPO', `repo.checks 缺 ${cmd}`);
    else if (hit.result !== 'pass' && hit.result !== 'fail') FAIL('REPO', `${cmd} 的 result 只能是 pass/fail，实际 ${JSON.stringify(hit.result)}`);
    else if (hit.result === 'fail') WARN('REPO', `仓库自检失败：${cmd}（下一轮开发要先修它）`);
  }
}

function verifyRuns(ev, root) {
  for (const run of asArray(ev.runs)) {
    const id = String(run.id || '(无 id)');
    if (!RUN_KINDS.includes(run.kind)) FAIL('RUN', `${id}.kind 非法：${JSON.stringify(run.kind)}（可用：${RUN_KINDS.join('/')}）`);
    iso(run.startedAt, `${id}.startedAt`);
    if (!num(run.durationSec) || run.durationSec < 0) FAIL('RUN', `${id}.durationSec 需要非负数字`);

    const options = isObj(run.options) ? run.options : null;
    if (!options) {
      FAIL('RUN', `${id}.options 必填（formats / enrichDetails / scope / limit）`);
    } else if (typeof options.enrichDetails !== 'boolean') {
      FAIL('RUN', `${id}.options.enrichDetails 必须是布尔值 —— 第 9 轮的全部争议就在这一个开关上`);
    }

    const counts = isObj(run.counts) ? run.counts : {};
    const fs2 = isObj(counts.fetchStatus) ? counts.fetchStatus : {};
    for (const k of ['pending', 'running', 'completed', 'failed', 'skipped']) {
      if (!num(fs2[k])) FAIL('RUN', `${id}.counts.fetchStatus.${k} 必须是数字（不许留空糊过去）`);
    }
    const rows = isObj(counts.rows) ? counts.rows : {};
    const declaredRows = ROW_MEDIAS.reduce((a, m) => a + (num(rows[m]) ? rows[m] : 0), 0);
    const declaredStatus = ['pending', 'running', 'completed', 'failed', 'skipped'].reduce((a, k) => a + (num(fs2[k]) ? fs2[k] : 0), 0);

    // §一 契约：关补详情不该有 pending、不该发详情页请求
    if (options && options.enrichDetails === false) {
      if (num(fs2.pending) && fs2.pending > 0) {
        FAIL('CONTRACT', `${id}：关着「补详情」却记了 pending=${fs2.pending} —— 真机报告里的"1,797 行待补抓"就是这个假象`, 'pending 必须为 0；只备列表页应记 skipped');
      } else PASS('CONTRACT', `${id}：关补详情时 pending=0`);
      const detail = isObj(run.requests) ? run.requests.detail : null;
      if (num(detail) && detail > 0) WARN('CONTRACT', `${id}：关着补详情却发了 ${detail} 个详情页请求（除非是续跑带进来的旧请求）`);
      if (!num(fs2.skipped) || fs2.skipped === 0) {
        if (declaredRows > 0) WARN('CONTRACT', `${id}：关补详情却有 ${declaredStatus} 条不落在 skipped 上，检查状态词表是否漏写`, `skipped=${fs2.skipped}`);
      } else PASS('CONTRACT', `${id}：仅列表页如实记为 skipped=${fs2.skipped}`);
    }
    if (options && options.enrichDetails === true) {
      const detail = isObj(run.requests) ? run.requests.detail : 0;
      if (num(detail) && detail === 0) FAIL('CONTRACT', `${id}：开着补详情却一个详情页请求都没发`);
      if (num(fs2.completed) && fs2.completed === 0 && num(fs2.failed) && fs2.failed === 0) {
        FAIL('CONTRACT', `${id}：开着补详情，completed 与 failed 全为 0 —— 等于没抓，或状态没落`, JSON.stringify(fs2));
      }
      if (num(fs2.failed) && fs2.failed > 0) {
        const hasErrorText = asArray(run.observations).some((o) => /fetchError|失败/.test(String(o.detail || '') + String(o.summary || '')));
        if (!hasErrorText) FAIL('HONESTY', `${id}：有 ${fs2.failed} 条 failed 却没贴任何 fetchError 原文`);
        else WARN('PRODUCT', `${id}：${fs2.failed} 条详情页抓取失败（把 fetchError 原文留在 observations 里）`);
      }
    }
    if (declaredStatus > 0 && declaredRows > 0 && Math.abs(declaredStatus - declaredRows) > Math.max(2, declaredRows * 0.2)) {
      WARN('ACCOUNT', `${id}：fetchStatus 合计 ${declaredStatus} 与 rows 合计 ${declaredRows} 差得较多（可能只补抓了部分类别）`, JSON.stringify({ fs2, rows }));
    }

    // artifacts 必须真实存在
    const arts = asArray(run.artifacts);
    if (!arts.length) FAIL('ARTIFACT', `${id}.artifacts 为空：没有任何可核对的产物`);
    const byType = {};
    for (const a of arts) {
      const p = path.join(root, String(a.path || ''));
      if (!a.path || !fs.existsSync(p)) {
        FAIL('ARTIFACT', `${id} 声明的产物不存在：${a.path}`);
        continue;
      }
      byType[a.type] = (byType[a.type] || []).concat(p);
      const st = fs.statSync(p);
      if (num(a.bytes) && Math.abs(st.size - a.bytes) > 64) WARN('ARTIFACT', `${id}：${a.path} 声明 ${a.bytes} 字节，实际 ${st.size}`);
      if (st.size === 0) FAIL('ARTIFACT', `${id}：${a.path} 是 0 字节`);
    }
    for (const p of byType['backup-zip'] || []) inspectBackupZip(id, p, run, options);
    for (const p of byType['diagnostic-zip'] || []) inspectDiagnosticZip(id, p);
    if ((byType['screenshot'] || []).length) PASS('ARTIFACT', `${id}：截图 ${(byType['screenshot'] || []).length} 张`);
    else if (['notion-import', 'obsidian'].includes(run.kind)) FAIL('ARTIFACT', `${id}：kind=${run.kind} 却没有截图佐证（观感类结论必须有图）`);

    // 填充率： WATCH_FIELDS 里的列 0% = 产品缺陷（WARN），不是证据问题
    const fill = asArray(run.fieldFillRate);
    if (!fill.length) {
      FAIL('FILLRATE', `${id}：fieldFillRate 为空 —— 真机验收的核心就是逐列填充率，别只给行数`);
    } else {
      for (const f of fill) {
        if (!num(f.filled) || !num(f.total)) {
          FAIL('FILLRATE', `${id} 的 ${f.media}.${f.field} 填充率必须是数字（filled/total），实际 ${JSON.stringify(f)}`);
          continue;
        }
        if (f.filled > f.total) FAIL('FILLRATE', `${id} 的 ${f.media}.${f.field}：filled(${f.filled}) > total(${f.total})`);
        if ((WATCH_FIELDS[f.media] || []).includes(f.field) && f.total > 0 && f.filled === 0) {
          WARN('PRODUCT', `${f.media}.${f.field} 真机填充率 0/${f.total} —— 选择器需要按 dom/*.html 修正`, String(f.note || ''));
        }
      }
      PASS('FILLRATE', `${id}：登记了 ${fill.length} 列的填充率`);
    }

    for (const o of asArray(run.observations)) {
      if (!SEVERITIES.includes(o.severity)) FAIL('OBS', `${id} 的观察项 ${o.id || ''} severity 非法：${JSON.stringify(o.severity)}`);
      if (!String(o.summary || '').trim()) FAIL('OBS', `${id} 的观察项缺 summary`);
      if (o.artifact && !fs.existsSync(path.join(root, String(o.artifact)))) FAIL('OBS', `${id} 的观察项引用了不存在的证据：${o.artifact}`);
      if (o.severity === 'blocker') WARN('PRODUCT', `${id} blocker：${String(o.summary).slice(0, 90)}`);
    }
    if (!Array.isArray(run.unknowns)) FAIL('HONESTY', `${id}.unknowns 必须是数组（读不到就写在这里，不要留空糊过去）`);
  }
}

function readZip(file) {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const parsed = parseZip(bytes);
  return { parsed, bytes };
}
function namesOf(parsed) {
  return parsed.entries.map((e) => String(e.name).replace(/^\.\//, '')).filter((n) => n && !n.endsWith('/'));
}

function inspectBackupZip(runId, file, run, options) {
  const { parsed } = readZip(file);
  if (parsed.errors.length) {
    FAIL('ZIP', `${runId}：备份包不是合法 zip`, parsed.errors.slice(0, 3).join(' | '));
    return;
  }
  const names = namesOf(parsed);
  PASS('ZIP', `${runId}：包内 ${names.length} 个条目`);
  const manifestName = names.find((n) => n.endsWith('MANIFEST.json'));
  if (!manifestName) {
    FAIL('ZIP', `${runId}：包里找不到 MANIFEST.json（无法核对账目）`);
    return;
  }
  let manifest;
  try {
    manifest = JSON.parse(zipEntryText(parsed, manifestName));
  } catch (e) {
    FAIL('ZIP', `${runId}：MANIFEST.json 解析失败`, e.message);
    return;
  }
  const zf = isObj(manifest.fetchStatus) ? manifest.fetchStatus : null;
  if (!zf) {
    FAIL('CONTRACT', `${runId}：MANIFEST 没有 fetchStatus 账目（第 9 轮要求的口径）`);
  } else {
    const mine = isObj(run.counts) ? run.counts.fetchStatus : {};
    for (const k of ['pending', 'completed', 'failed', 'skipped']) {
      if (num(zf.counts?.[k]) && num(mine[k]) && zf.counts[k] !== mine[k]) {
        FAIL('ACCOUNT', `${runId}：MANIFEST.fetchStatus.${k}=${zf.counts[k]} 与 evidence 声明的 ${mine[k]} 不一致`);
      }
    }
    if (options && options.enrichDetails === false) {
      if (num(zf.counts?.pending) && zf.counts.pending > 0) FAIL('CONTRACT', `${runId}：包里 pending=${zf.counts.pending}，关补详情应为 0`);
      else PASS('CONTRACT', `${runId}：包内账目同样是 skipped 而非 pending`);
    }
    if (zf.scope && zf.scope !== 'subject-detail') WARN('ACCOUNT', `${runId}：fetchStatus.scope=${zf.scope}（期望 subject-detail）`);
  }
  const dedupeName = names.find((n) => n.endsWith('reports/dedupe-report.md'));
  if (!dedupeName) FAIL('CONTRACT', `${runId}：包里没有 reports/dedupe-report.md（去重必须留得下审计报告）`);
  else {
    const txt = zipEntryText(parsed, dedupeName) || '';
    if (!/输入 \d+ 条 → 输出 \d+ 条/.test(txt)) FAIL('CONTRACT', `${runId}：去重报告缺少"输入 N 条 → 输出 M 条"这一行`);
    else PASS('CONTRACT', `${runId}：去重报告可读回`, (txt.match(/输入 \d+ 条 → 输出 \d+ 条[^\n]*/) || [''])[0]);
  }
  const csvs = names.filter((n) => /豆瓣(书籍|影视|音乐|日记|广播)\.csv$/.test(n));
  const formats = asArray(options && options.formats);
  if (formats.includes('notion')) {
    if (!csvs.length) FAIL('CONTRACT', `${runId}：勾了 Notion 但包里没有任何 豆瓣*.csv`, names.filter((n) => n.endsWith('.csv')).join(', '));
    else {
      PASS('CONTRACT', `${runId}：按库 CSV ${csvs.length} 份：${csvs.map((c) => path.basename(c)).join(' ')}`);
      for (const c of csvs) {
        const head = (zipEntryText(parsed, c) || '').replace(/^\uFEFF/, '').split(/\r?\n/)[0] || '';
        if (/\/[A-Za-z]/.test(head)) WARN('PRODUCT', `${path.basename(c)} 表头仍是中英双语`, head.slice(0, 60));
        const rows = (zipEntryText(parsed, c) || '').trim().split(/\r?\n/).length - 1;
        const media = { 书籍: 'book', 影视: 'movie', 音乐: 'music', 日记: 'note', 广播: 'broadcast' }[path.basename(c).replace(/^豆瓣/, '').replace(/\.csv$/, '')];
        const declared = isObj(run.counts) && isObj(run.counts.rows) ? run.counts.rows[media] : null;
        if (num(declared) && declared !== rows) FAIL('ACCOUNT', `${path.basename(c)} 实际 ${rows} 行，evidence 声明 ${declared} 行`);
      }
    }
    const pageDirs = names.filter((n) => /豆瓣(日记|广播)\/.+\.md$/.test(n));
    const hasDiary = formats.length && asArray(options.scope).some((s) => /notes|note/.test(s));
    if (hasDiary && !pageDirs.length) WARN('CONTRACT', `${runId}：勾了日记却看不到 豆瓣日记/*.md 页面文件（长正文只能走页面）`);
    if (!names.some((n) => /notion-views\.json$/.test(n))) WARN('CONTRACT', `${runId}：包里应有 notion/notion-views.json（视图定义）`);
    if (!names.some((n) => /NOTION-.*\.md$/.test(n))) WARN('CONTRACT', `${runId}：包里应有 NOTION-导入指南.md`);
  }
}

function inspectDiagnosticZip(runId, file) {
  const { parsed } = readZip(file);
  if (parsed.errors.length) {
    FAIL('DIAG', `${runId}：诊断包不是合法 zip`, parsed.errors.slice(0, 3).join(' | '));
    return;
  }
  const names = namesOf(parsed);
  const samples = names.filter((n) => n.startsWith('samples/') && n.endsWith('.html'));
  if (!names.includes('this-page.html')) FAIL('DIAG', `${runId}：诊断包缺 this-page.html`);
  if (!names.includes('summary.json')) FAIL('DIAG', `${runId}：诊断包缺 summary.json`);
  if (!samples.length) {
    FAIL('DIAG', `${runId}：诊断包里没有页面样本（真机 DOM 是本轮最需要的东西）`, names.slice(0, 6).join(', '));
    return;
  }
  PASS('DIAG', `${runId}：诊断包含 ${samples.length} 份真实页面样本`);
  if (samples.length > 12) WARN('DIAG', `${runId}：样本 ${samples.length} 份，超过设计上限 12（说明上限没生效）`);
  let suspicious = 0;
  for (const s of samples) {
    const txt = zipEntryText(parsed, s) || '';
    if (!/<html|<!DOCTYPE|class="pl"|property="v:/.test(txt)) suspicious += 1;
  }
  if (suspicious) WARN('DIAG', `${runId}：${suspicious} 份样本不像原始 HTML（可能是空壳或被截断）`);
}

function verifyDom(ev, root) {
  const saved = asArray(isObj(ev.dom) ? ev.dom.saved : null);
  if (!saved.length) {
    FAIL('DOM', 'dom.saved 为空：没有保存任何真实豆瓣页面 —— 这一轮等于没验（开发侧看不到线上 DOM）');
    return;
  }
  const perMedia = {};
  for (const d of saved) {
    const p = path.join(root, String(d.path || ''));
    if (!d.path || !fs.existsSync(p)) {
      FAIL('DOM', `声明的真实页面不存在：${d.path}`);
      continue;
    }
    const size = fs.statSync(p).size;
    if (size < 4096) FAIL('DOM', `${d.path} 只有 ${size} 字节，不像完整页面`);
    else if (!/^\d+$/.test(String(d.bytes || '')) && !num(d.bytes)) WARN('DOM', `${d.path} 未登记 bytes`);
    else if (num(d.bytes) && Math.abs(size - d.bytes) > 64) WARN('DOM', `${d.path} bytes 声明 ${d.bytes}，实际 ${size}`);
    const txt = fs.readFileSync(p, 'utf-8').slice(0, 200000);
    if (!/douban/i.test(txt)) FAIL('DOM', `${d.path} 里查不到 douban 痕迹，可能存错页面`);
    if (d.media !== 'note' && d.media !== 'broadcast' && !/id="info"|class="pl"|property="v:/.test(txt)) {
      WARN('DOM', `${d.path}（${d.media}）里看不到 #info / .pl / v: 属性，可能存的是登录墙或跳转页`);
    }
    if (!['devtools-eval', 'diagnostic-zip'].includes(d.capturedBy)) WARN('DOM', `${d.path} 的 capturedBy=${JSON.stringify(d.capturedBy)}（应为 devtools-eval 或 diagnostic-zip）`);
    perMedia[d.media] = (perMedia[d.media] || 0) + 1;
  }
  PASS('DOM', `真实页面样本 ${saved.length} 份：${Object.entries(perMedia).map(([k, v]) => `${k}×${v}`).join(' ')}`);
  for (const m of ['book', 'movie', 'music']) {
    if (!perMedia[m]) FAIL('DOM', `缺 ${m} 详情页样本（第 9 轮的字段争议都集中在这一类上）`);
    else if (perMedia[m] < 3) WARN('DOM', `${m} 详情页只有 ${perMedia[m]} 份，建议 ≥3（含缺失字段的条目）`);
  }
}

function verifyNotion(ev) {
  const n = isObj(ev.notion) ? ev.notion : null;
  if (!n) {
    FAIL('NOTION', '缺少 notion 段（任务书的验收口径就是线上数据）');
    return;
  }
  if (typeof n.sharedWithIntegration !== 'boolean') FAIL('NOTION', 'notion.sharedWithIntegration 必须是布尔值');
  const dbs = asArray(n.databases);
  if (!dbs.length) {
    FAIL('NOTION', 'notion.databases 为空：没有线上库的行数与列名，就无法证明"没删用户数据"');
    return;
  }
  for (const d of dbs) {
    const label = `notion.${d.media || d.name}`;
    if (!num(d.rowsBefore) || !num(d.rowsAfter)) {
      FAIL('NOTION', `${label} 的 rowsBefore / rowsAfter 必须是数字`);
      continue;
    }
    if (d.rowsAfter < d.rowsBefore) {
      FAIL('NOTION', `${label} 行数从 ${d.rowsBefore} 变成 ${d.rowsAfter} —— 线上数据被删了`, d.rowCountVerifiedBy || '');
    } else PASS('NOTION', `${label} 行数 ${d.rowsBefore} → ${d.rowsAfter}`);
    if (!['api', 'screenshot', 'export-csv'].includes(d.rowCountVerifiedBy)) WARN('NOTION', `${label} 的行数来源不明（rowCountVerifiedBy 应为 api/screenshot/export-csv）`);
    if (!asArray(d.fields).length) FAIL('NOTION', `${label} 没记录列名清单（要核对纯中文表头与白名单）`);
    if (!asArray(d.views).length) WARN('NOTION', `${label} 没记录视图清单`);
    if (!d.screenshot) WARN('NOTION', `${label} 没有截图佐证`);
  }
  const spots = asArray(n.spotChecks);
  if (!spots.length) FAIL('NOTION', 'notion.spotChecks 为空：没抽查你手改过的评分/简评/标记日期，就无法证明"未覆盖用户数据"');
  for (const s of spots) {
    if (s.changedByScript === true) FAIL('NOTION', `spotCheck ${s.media}#${s.id} 的「${s.field}」被脚本改写了：${s.before} → ${s.after}`, '任务书禁止覆盖用户数据');
    if (typeof s.before === 'string' && typeof s.after === 'string' && s.before !== s.after && s.changedByScript === false) {
      WARN('NOTION', `spotCheck ${s.media}#${s.id}「${s.field}」值不同（${s.before} → ${s.after}）却标 changedByScript=false，请核对`);
    }
  }
  if (spots.length && spots.every((s) => s.changedByScript === false)) PASS('NOTION', `抽查 ${spots.length} 条用户数据未被覆盖`);
}

process.exit(main());
