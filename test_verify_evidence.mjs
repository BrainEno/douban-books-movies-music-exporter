// ============================================================
// tools/verify-evidence.mjs 的自检测试
//
// 为什么要给"验证据的工具"写测试：这个工具是验收链路的裁判。
// 裁判自己有 bug 时最坏的后果不是"报错"，而是**把不合格的证据判成合格**，
// 于是我又会拿假数据去改代码（第 9 轮反复遇到的正是这类问题）。
// 所以这里既验"该绿的绿"，也逐条验"该红的红"。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import process from 'node:process';
import { execFileSync } from 'node:child_process';

import { createZip } from './src/zip-builder.mjs';

const TOOL = path.join(process.cwd(), 'tools', 'verify-evidence.mjs');
const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

/** 运行裁判：返回 { code, out } */
function run(dir) {
  try {
    const out = execFileSync(process.execPath, [TOOL, dir], { encoding: 'utf-8' });
    return { code: 0, out };
  } catch (e) {
    return { code: e.status, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}
const failedCodes = (out) =>
  [...out.matchAll(/✗ \[FAIL\] ([A-Z]+)/g)].map((m) => m[1]);

// ------------------------------------------------------------
// 造一份"完全成立"的证据目录
// ------------------------------------------------------------

const PAD = 'x'.repeat(4200); // 让 DOM 文件过 4KB 门槛

function backupZipBytes() {
  const csv = ['标题,阅读状态,作者', '活着,读过,余华', '许三观卖血记,想读,余华', '兄弟,读中,余华'].join('\r\n');
  const files = [
    { name: 'douban-backup-braineno/books/MANIFEST.json', data: JSON.stringify({
      fetchStatus: { scope: 'subject-detail', counts: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 8 } },
      totals: { byDir: { books: 3 } },
    }) },
    { name: 'douban-backup-braineno/reports/dedupe-report.md', data: '# 去重报告\n\n输入 4 条 → 输出 3 条；同 ID 合并 1 次；同名不同 ID 保留 0 组；待人工裁定 0 项。\n' },
    { name: 'douban-backup-braineno/books/tables/豆瓣书籍.csv', data: '\uFEFF' + csv + '\r\n' },
    { name: 'douban-backup-braineno/notion/notion-views.json', data: '{}' },
    { name: 'douban-backup-braineno/NOTION-导入指南.md', data: '# 导入指南\n' },
    { name: 'douban-backup-braineno/notes/豆瓣日记/活着-2001.md', data: '# 活着\n\n正文。\n' },
  ];
  return Buffer.from(createZip(files));
}

function diagnosticZipBytes() {
  const page = (id) => `<!DOCTYPE html><html><head><title>t${id}</title></head><body>${PAD}<div id="info"><span class="pl">导演:</span> 宫崎骏<strong property="v:average">9.4</strong></div>douban.com</body></html>`;
  const files = [
    { name: 'README.txt', data: '版本：2.4.0\n' },
    { name: 'summary.json', data: JSON.stringify({ samples: [], byKind: {} }) },
    { name: 'this-page.html', data: page('self') },
    { name: 'samples/01-book-detail.html', data: page('100001') },
    { name: 'samples/02-movie-detail.html', data: page('300001') },
    { name: 'samples/03-music-detail.html', data: page('600001') },
  ];
  return Buffer.from(createZip(files));
}

function domPage() {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>条目</title></head><body>https://book.douban.com${PAD}<div id="info"><span class="pl">作者:</span> 余华</div><strong property="v:average">9.4</strong></body></html>`;
}

function writeEvidence(mutate) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'douban-evidence-'));
  fs.mkdirSync(path.join(root, 'zips'), { recursive: true });
  fs.mkdirSync(path.join(root, 'dom'), { recursive: true });
  fs.mkdirSync(path.join(root, 'shots'), { recursive: true });
  fs.mkdirSync(path.join(root, 'logs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'zips/run-a.backup.zip'), backupZipBytes());
  fs.writeFileSync(path.join(root, 'zips/run-a.diagnostic.zip'), diagnosticZipBytes());
  fs.writeFileSync(path.join(root, 'shots/run-a-01-done.png'), Buffer.alloc(30000, 7));
  const dom = {};
  for (const m of ['book', 'movie', 'music']) {
    dom[m] = `dom/${m}-detail.html`;
    fs.writeFileSync(path.join(root, dom[m]), domPage());
  }
  const ev = {
    schemaVersion: 1,
    case: 'unit-selftest',
    collectedAt: new Date().toISOString(),
    environment: {
      os: 'Windows 11',
      browser: 'Chrome',
      scriptManager: { name: '脚本猫', version: '0.6.9' },
      scriptVersion: '2.4.0',
      installedFrom: 'https://github.com/BrainEno/douban-books-movies-music-exporter/raw/main/script.user.js',
    },
    repo: {
      checks: [
        { cmd: 'npm run build', result: 'pass' },
        { cmd: 'npm run test:unit', result: 'pass' },
        { cmd: 'node test_e2e.mjs', result: 'pass' },
        { cmd: 'npm run lint', result: 'pass' },
      ],
    },
    runs: [
      {
        id: 'run-a',
        kind: 'backup',
        startedAt: new Date().toISOString(),
        durationSec: 400,
        options: { formats: ['notion', 'json'], enrichDetails: false, scope: ['book-collect', 'notes'], limit: null },
        requests: { list: 11, detail: 0, blocked: false },
        counts: {
          rows: { book: 3, movie: 0, music: 0, note: 0, broadcast: 0 },
          fetchStatus: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 8 },
        },
        artifacts: [
          { path: 'zips/run-a.backup.zip', type: 'backup-zip', bytes: fs.statSync(path.join(root, 'zips/run-a.backup.zip')).size },
          { path: 'zips/run-a.diagnostic.zip', type: 'diagnostic-zip' },
          { path: 'shots/run-a-01-done.png', type: 'screenshot' },
        ],
        fieldFillRate: [
          { media: 'movie', field: 'writers', filled: 0, total: 10, note: '真机 0 填充 → 应报 WARN 而不是 FAIL' },
          { media: 'book', field: 'summary', filled: 3, total: 3 },
        ],
        observations: [
          { id: 'o1', severity: 'info', summary: '关补详情时 pending=0', artifact: 'zips/run-a.backup.zip' },
        ],
        unknowns: [],
      },
    ],
    dom: {
      saved: ['book', 'movie', 'music'].map((m) => ({
        media: m,
        subjectId: '1',
        url: `https://www.douban.com/${m}/1/`,
        path: dom[m],
        bytes: fs.statSync(path.join(root, dom[m])).size,
        capturedBy: 'devtools-eval',
      })),
    },
    notion: {
      sharedWithIntegration: true,
      databases: [
        { media: 'book', name: '豆瓣书籍', rowsBefore: 337, rowsAfter: 337, rowCountVerifiedBy: 'api', fields: ['标题', '作者'], views: ['全部书籍'], screenshot: 'shots/run-a-01-done.png' },
      ],
      spotChecks: [{ media: 'book', id: '100001', field: '我的评分', before: '5', after: '5', changedByScript: false }],
    },
  };
  if (mutate) mutate(ev, root);
  fs.writeFileSync(path.join(root, 'evidence.json'), JSON.stringify(ev, null, 2));
  return root;
}

console.log('\n===== 证据自检工具测试 =====\n');

await test('V.1 完整成立的证据：退出码 0，且给出 PASS 结论', () => {
  const { code, out } = run(writeEvidence());
  assert.equal(code, 0, out);
  assert.match(out, /证据成立/);
  assert.ok(!/✗ \[FAIL\]/.test(out), out);
});

await test('V.2 关着补详情却记 pending>0：必须 FAIL（这就是真机报告里那个假象）', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.runs[0].counts.fetchStatus.pending = 1797; }));
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('CONTRACT'), out);
});

await test('V.3 声明的产物文件不存在：FAIL（"我跑过了"不算证据）', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.runs[0].artifacts.push({ path: 'zips/nope.zip', type: 'backup-zip' }); }));
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('ARTIFACT'), out);
});

await test('V.4 备份包里缺去重报告：FAIL', () => {
  const files = [];
  const root = writeEvidence();
  // 重建一个缺 reports/dedupe-report.md 的包
  const broken = Buffer.from(createZip([
    { name: 'douban-backup-braineno/books/MANIFEST.json', data: JSON.stringify({ fetchStatus: { scope: 'subject-detail', counts: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 8 } } }) },
    { name: 'douban-backup-braineno/books/tables/豆瓣书籍.csv', data: '\uFEFF标题,阅读状态,作者\r\n活着,读过,余华\r\n许三观卖血记,想读,余华\r\n兄弟,读中,余华\r\n' },
  ]));
  fs.writeFileSync(path.join(root, 'zips/run-a.backup.zip'), broken);
  const { code, out } = run(root);
  assert.equal(code, 1);
  assert.ok(out.includes('reports/dedupe-report.md'), out);
  assert.ok(files.length === 0);
});

await test('V.5 CSV 行数与 evidence 声明不符：FAIL（以产物为准）', () => {
  const root = writeEvidence();
  const csv = '\uFEFF标题,阅读状态,作者\r\n活着,读过,余华\r\n';
  const pkg = createZip([
    { name: 'douban-backup-braineno/books/MANIFEST.json', data: JSON.stringify({ fetchStatus: { scope: 'subject-detail', counts: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 8 } } }) },
    { name: 'douban-backup-braineno/reports/dedupe-report.md', data: '输入 4 条 → 输出 3 条\n' },
    { name: 'douban-backup-braineno/books/tables/豆瓣书籍.csv', data: csv },
  ]);
  fs.writeFileSync(path.join(root, 'zips/run-a.backup.zip'), Buffer.from(pkg));
  const { code, out } = run(root);
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('ACCOUNT'), out);
});

await test('V.6 线上 Notion 行数变少：FAIL（禁止删除用户数据）', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.notion.databases[0].rowsAfter = 12; }));
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('NOTION'), out);
});

await test('V.7 用户手改的值被脚本改写：FAIL', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.notion.spotChecks[0].changedByScript = true; ev.notion.spotChecks[0].after = '0'; }));
  assert.equal(code, 1);
  assert.ok(/被脚本改写/.test(out), out);
});

await test('V.8 没抓真实豆瓣 DOM：FAIL（开发侧看不到线上结构就是白跑）', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.dom.saved = []; }));
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('DOM'), out);
});

await test('V.9 安装地址不是 .user.js：FAIL（脚本猫只认这个后缀）', () => {
  const { code, out } = run(writeEvidence((ev) => { ev.environment.installedFrom = 'https://github.com/x/y/raw/main/script.js'; }));
  assert.equal(code, 1);
  assert.ok(failedCodes(out).includes('ENV'), out);
});

await test('V.10 某列真机填充率 0%：只 WARN，不 FAIL（缺陷清单 ≠ 证据问题）', () => {
  const { code, out } = run(writeEvidence());
  assert.equal(code, 0, out);
  assert.ok(/WARN.*writers 真机填充率 0\/10/.test(out), out);
  assert.ok(/WARN 是产品缺陷清单/.test(out), out);
});

await test('V.11 缺 fieldFillRate / unknowns / observations 形状不合法都要 FAIL', () => {
  const a = run(writeEvidence((ev) => { ev.runs[0].fieldFillRate = []; }));
  assert.equal(a.code, 1);
  assert.ok(failedCodes(a.out).includes('FILLRATE'), a.out);
  const b = run(writeEvidence((ev) => { delete ev.runs[0].unknowns; }));
  assert.equal(b.code, 1);
  assert.ok(failedCodes(b.out).includes('HONESTY'), b.out);
  const c = run(writeEvidence((ev) => { ev.runs[0].observations = [{ severity: 'fatal', summary: 'x' }]; }));
  assert.equal(c.code, 1);
  assert.ok(failedCodes(c.out).includes('OBS'), c.out);
});

await test('V.12 有 failed 条目却不贴 fetchError 原文：FAIL（不许把失败含糊带过）', () => {
  const { code, out } = run(writeEvidence((ev) => {
    ev.runs[0].options.enrichDetails = true;
    ev.runs[0].requests.detail = 28;
    ev.runs[0].counts.fetchStatus = { pending: 0, running: 0, completed: 6, failed: 2, skipped: 0 };
  }));
  assert.equal(code, 1);
  assert.ok(/fetchError 原文/.test(out), out);
});

await test('V.13 --json 输出可被解析（供下一轮程序化对比）', () => {
  const root = writeEvidence();
  const out = execFileSync(process.execPath, [TOOL, root, '--json'], { encoding: 'utf-8' });
  const parsed = JSON.parse(out);
  assert.equal(typeof parsed.fails, 'number');
  assert.ok(Array.isArray(parsed.results) && parsed.results.length > 0);
});

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;
console.log(`\n===== 证据自检工具测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed) {
  results.filter((r) => !r.ok).forEach((r) => console.log(`  ✗ ${r.name}`));
  process.exit(1);
}
