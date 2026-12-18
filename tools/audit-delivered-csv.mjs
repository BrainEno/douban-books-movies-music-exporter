#!/usr/bin/env node
// ============================================================
// 交付产物自检：读回用户实际拿到的 *.notion.csv，回答两个被反复追问的问题
//
//   ① 「标记日期是空的」——是导出写错形状，还是根本没值？
//      对 schema 里声明为 date 的列逐个统计形状：Notion 的 CSV 导入只认它自己
//      导出的那一种完整 UTC 形状（YYYY-MM-DDT00:00:00.000Z）；裸日期 `2017-11-16`、
//      半年值 `2011-03`、纯年份 `2017` 都会让那一列**建成 Date 却整列留空**，
//      而且不报错。所以"空"有两种成因，必须分得开。
//   ② 「作者 / ISBN / 出版社 / 简介 / 封面 为什么是空的」——按抓取状态分成四类：
//      没补详情（只备列表页）/ 补抓失败 / 源站本来就没有 / 导出映射错。
//      前三类不是 bug，第四类才是；混在一起说成"数据丢了"就会去改不该改的东西。
//
// 用法：node tools/audit-delivered-csv.mjs <a.notion.csv|a.md> [...] [--json]
// （.md 走 Obsidian frontmatter 那套判据：裸日期才是对的，斜杠日期与离谱年份才是 bug）
// 退出码：0 = 只报告；1 = 发现 date 列里全是不可导入的形状（真 bug，值得拦一下）
// ============================================================

import * as fs from 'node:fs';
import * as path from 'node:path';
import process from 'node:process';
import { NOTION_SCHEMAS } from '../src/notion-schema.mjs';

// ── RFC4180 子集的 CSV 读取（双引号包裹、"" 转义、单元格内可有换行）──────────
export function parseCsvText(text) {
  const rows = [];
  let field = '';
  let row = [];
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else { field += ch; }
      continue;
    }
    if (ch === '"') { inQuotes = true; continue; }
    if (ch === ',') { row.push(field); field = ''; continue; }
    if (ch === '\r') { continue; }
    if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  const out = rows.filter((r) => r.some((c) => c !== ''));
  // 引号没闭合会一路读到文件尾、把后面的行吞进最后一个单元格 —— 宁可报警也不静默
  out.quoteUnbalanced = inQuotes;
  return out;
}

// ── 日期形状分类：只认 Notion 自己导出的那一种形状为"可导入" ────────────────
export function classifyDateShape(value) {
  const v = String(value ?? '').trim();
  if (!v) return 'empty';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:?\d{2})$/.test(v)) return 'importable_iso';
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return 'bare_date';           // 旧版写的形状：Date 列整列丢
  // 豆瓣列表页的标记日期常见 `2017/11/16`（斜杠），终端里它与连字符几乎看不出差别，
  // 所以单独成一类，报告里不给人"看着像日期啊"的错觉
  if (/^\d{4}\/\d{1,2}\/\d{1,2}$/.test(v)) return 'slash_date';
  if (/^\d{4}-\d{2}$/.test(v)) return 'year_month';
  if (/^\d{4}$/.test(v)) return 'year_only';
  return 'other';
}

const ENRICH_DONE = /已补详情|completed/;
const ENRICH_FAIL = /失败|failed/i;
const ENRICH_SKIP = /仅列表页|未补详情|skipped/i;

// 空列归因：把"这格为什么是空的"分成可行动的几类
export function classifyEmptyCause(row, statusIdx) {
  const status = statusIdx >= 0 ? String(row[statusIdx] ?? '') : '';
  if (!status) return '无抓取状态列（旧产物，无从判断）';
  if (ENRICH_FAIL.test(status)) return '补抓失败';
  if (ENRICH_SKIP.test(status)) return '只备列表页（未补详情）';
  if (ENRICH_DONE.test(status)) return '已补详情仍为空 → 源站没有 或 映射错';
  return `其它状态：${status}`;
}

// ── Obsidian 交付：.md 的 frontmatter 日期同样会"看着有值其实没用" ─────────────
//
// Obsidian / Dataview 认的是 `published_at: 2023-05-06`（裸日期），
// 不需要也不能带 Notion 那套 `T00:00:00.000Z`。所以这里的判据与 CSV 不同：
//   bare_date / year_month / year_only → 正常（后两种是第 13 轮定下的"精度降级"）
//   slash_date                          → Dataview 不会把它当日期
//   年份超出 [1000, 2100]                → 假日期。第 13 轮实测到旧实现把
//                                          ISBN `978-7-02-004258-1` 写成 `4258-01`，
//                                          导入后是一个公元 4258 年的"标记时间"
export const PLAUSIBLE_YEAR_RANGE = [1000, 2100];

/** 读 YAML frontmatter 的顶层 `key: value`（只到这里需要的程度，不实现 YAML） */
export function parseFrontmatter(text) {
  const clean = String(text ?? '').replace(/^\uFEFF/, '');
  if (!clean.startsWith('---')) return { fields: [], hasFrontmatter: false };
  const end = clean.indexOf('\n---', 3);
  if (end < 0) return { fields: [], hasFrontmatter: true, unterminated: true };
  const block = clean.slice(clean.indexOf('\n') + 1, end);
  const fields = [];
  for (const line of block.split('\n')) {
    if (!line.trim() || /^\s/.test(line) || line.trimStart().startsWith('#')) continue; // 缩进行属于嵌套结构
    const m = line.match(/^([^:]+):[ \t]*(.*)$/);
    if (!m) continue;
    let value = m[2].trim();
    if ((value.startsWith('"') && value.endsWith('"') && value.length >= 2)
      || (value.startsWith("'") && value.endsWith("'") && value.length >= 2)) {
      value = value.slice(1, -1);
    }
    fields.push({ key: m[1].trim(), value });
  }
  return { fields, hasFrontmatter: true };
}

const DATEISH_KEY = /(_at$|date|时间|日期|year$)/i;

/** 挑出年份离谱的值（`4258-01` 那一类）：形状像日期，但根本不是一个可能的日子 */
export function findSuspiciousDate(value) {
  const v = String(value ?? '').trim();
  const m = v.match(/^(\d{3,4})(?:[-\/]\d{1,2})?(?:[-\/]\d{1,2})?/);
  if (!m) return '';
  const year = Number(m[1]);
  if (!Number.isFinite(year)) return '';
  if (year < PLAUSIBLE_YEAR_RANGE[0] || year > PLAUSIBLE_YEAR_RANGE[1]) {
    return `年份 ${year} 超出合理区间 ${PLAUSIBLE_YEAR_RANGE.join('–')}`;
  }
  return '';
}

export function auditMarkdownText(text, file = '<inline>') {
  const { fields, hasFrontmatter, unterminated } = parseFrontmatter(text);
  const keys = {};
  for (const { key, value } of fields) {
    if (!DATEISH_KEY.test(key)) continue;
    const shape = classifyDateShape(value);
    const entry = keys[key] || (keys[key] = { key, shapes: {}, samples: [], suspicious: [] });
    entry.shapes[shape] = (entry.shapes[shape] || 0) + 1;
    if (shape !== 'empty' && entry.samples.length < 3) entry.samples.push(value.slice(0, 40));
    const why = shape === 'empty' ? '' : findSuspiciousDate(value);
    if (why && entry.suspicious.length < 3) entry.suspicious.push({ value, why });
  }
  return {
    kind: 'markdown',
    file,
    hasFrontmatter: Boolean(hasFrontmatter),
    unterminated: Boolean(unterminated),
    fieldCount: fields.length,
    dateKeys: Object.values(keys),
  };
}

export function auditMarkdownFile(file) {
  return auditMarkdownText(fs.readFileSync(file, 'utf8'), file);
}

// 文件名 → 媒体类型（决定该看哪份 schema）
export function detectMedia(file) {
  const base = path.basename(file).toLowerCase();
  const hit = ['book', 'movie', 'music', 'note', 'broadcast'].find((m) => base.includes(m));
  return hit || null;
}

export function auditFile(file, { media } = {}) {
  // 交付文件带 UTF-8 BOM（Excel / Notion 都要求或不报错），不剥掉第一列名就对不上
  const text = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const rows = parseCsvText(text);
  const header = rows[0] || [];
  const body = rows.slice(1);
  const mediaKey = media || detectMedia(file);
  const schema = mediaKey ? NOTION_SCHEMAS[mediaKey] : null;
  const dateCols = schema ? schema.fields.filter((f) => f.type === 'date').map((f) => f.name) : [];
  const statusIdx = header.findIndex((h) => String(h).includes('抓取状态'));

  const perColumn = header.map((h, idx) => {
    const filled = body.filter((r) => String(r[idx] ?? '').trim() !== '').length;
    return { header: h, index: idx, filled, total: body.length, rate: body.length ? filled / body.length : 0 };
  });

  const dates = dateCols.map((h) => {
    const idx = header.indexOf(h);
    const shapes = {};
    const samples = [];
    if (idx < 0) return { header: h, present: false, shapes, samples };
    body.forEach((r) => {
      const shape = classifyDateShape(r[idx]);
      shapes[shape] = (shapes[shape] || 0) + 1;
      if (shape !== 'empty' && samples.length < 3) samples.push(String(r[idx]).slice(0, 40));
    });
    const nonEmpty = body.length - (shapes.empty || 0);
    return {
      header: h,
      present: true,
      shapes,
      samples,
      nonEmpty,
      // 全是有值但没有一条是可导入形状 → Notion 里这一列会是空的
      allUnimportable: nonEmpty > 0 && (shapes.importable_iso || 0) === 0,
    };
  });

  const emptyCauses = {};
  if (schema) {
    const watch = ['作者', 'ISBN', '出版社', '内容简介', '封面', '导演', '主演', '唱片厂牌', '专辑简介']
      .filter((h) => header.includes(h));
    watch.forEach((h) => {
      const idx = header.indexOf(h);
      const empties = body.filter((r) => String(r[idx] ?? '').trim() === '').length;
      const key = `${h}（空 ${empties}/${body.length}）`;
      const bucket = {};
      body.forEach((r) => {
        if (String(r[idx] ?? '').trim() !== '') return;
        const cause = classifyEmptyCause(r, statusIdx);
        bucket[cause] = (bucket[cause] || 0) + 1;
      });
      if (Object.keys(bucket).length) emptyCauses[key] = bucket;
    });
  }

  return {
    file: path.basename(file),
    // 原样带出表头与日期列取值，方便上层（测试 / 报告）再核对而不必重复解析一遍 CSV
    headerCols: header,
    dateValues: (() => {
      const i = header.indexOf('标记日期') >= 0 ? header.indexOf('标记日期') : header.indexOf('广播时间');
      return i < 0 ? [] : body.map((r) => r[i]);
    })(),
    media: mediaKey,
    schemaColumns: schema ? schema.fields.length : null,
    headerCount: header.length,
    rows: body.length,
    bytes: Buffer.byteLength(text),
    lineCountNaive: text.split('\n').length,
    statusColumnFound: statusIdx >= 0,
    quoteUnbalanced: Boolean(rows.quoteUnbalanced),
    columnsBelow50: perColumn.filter((c) => c.rate < 0.5).map((c) => `${c.header} ${(c.rate * 100).toFixed(0)}%`),
    dates,
    emptyCauses,
    headerMismatch: schema
      ? { 缺列: schema.fields.map((f) => f.name).filter((h) => !header.includes(h)), 多出: header.filter((h) => !schema.fields.some((f) => f.name === h)) }
      : null,
  };
}

function main() {
  const args = process.argv.slice(2).filter((a) => a !== '--json');
  const asJson = process.argv.includes('--json');
  if (!args.length) {
    console.error('用法：node tools/audit-delivered-csv.mjs <a.notion.csv> [...] [--json]');
    process.exit(2);
  }
  const csvFiles = args.filter((f) => !/\.md$/i.test(f));
  const mdFiles = args.filter((f) => /\.md$/i.test(f));
  const results = csvFiles.map((f) => auditFile(f));
  const mdResults = mdFiles.map((f) => auditMarkdownFile(f));
  if (asJson) { console.log(JSON.stringify(results, null, 2)); return results; }
  let bad = 0;
  results.forEach((r) => {
    console.log(`\n===== ${r.file}（媒体类型 ${r.media || '未知'}，${r.rows} 行 / ${r.bytes} 字节，表头 ${r.headerCount} 列）=====`);
    if (!r.statusColumnFound) console.log('  ⚠ 没有「抓取状态」列 → 无法把空列归因到抓取环节');
    if (r.quoteUnbalanced) console.log('  ✗ 引号不配对：这份 CSV 本身被截断过，下面的统计不可信');
    if (r.headerMismatch && (r.headerMismatch.缺列.length || r.headerMismatch.多出.length)) {
      console.log(`  表头与当前 schema 差异：缺 [${r.headerMismatch.缺列.join(', ') || '无'}] 多出 [${r.headerMismatch.多出.join(', ') || '无'}]`);
      console.log('  （旧版本产物的正常现象，只说明这份文件出自哪一版，不代表数据丢了）');
    }
    r.dates.forEach((d) => {
      if (!d.present) { console.log(`  ✗ Date 列「${d.header}」在这份文件里根本没有 → 该版本的导出没写它`); bad += 1; return; }
      const shapeText = Object.entries(d.shapes).map(([k, v]) => `${k}=${v}`).join(' ');
      const verdict = d.allUnimportable
        ? `✗ 有值但没有一条是 Notion 可导入的完整 UTC 形状 —— 导入后这一列会是空的（斜杠日期 ${d.shapes.slash_date || 0} 条、裸日期 ${d.shapes.bare_date || 0} 条）`
        : (d.nonEmpty ? '✓ 形状可导入' : '· 整列本来就没有值');
      console.log(`  Date 列「${d.header}」：${shapeText} → ${verdict}`);
      if (d.allUnimportable) bad += 1;
      if (d.samples.length) console.log(`      样例：${d.samples.join(' | ')}`);
    });
    if (r.columnsBelow50.length) console.log(`  填充率 <50% 的列：${r.columnsBelow50.join('、')}`);
    Object.entries(r.emptyCauses).forEach(([k, v]) => {
      console.log(`  空列归因 ${k}：`);
      Object.entries(v).forEach(([cause, n]) => console.log(`      ${cause}: ${n}`));
    });
  });
  if (asJson && mdResults.length) { console.log(JSON.stringify(mdResults, null, 2)); }
  mdResults.forEach((r) => {
    console.log(`\n===== ${r.file}（Markdown，frontmatter ${r.fieldCount} 个字段）=====`);
    if (!r.hasFrontmatter) { console.log('  · 没有 frontmatter（可能是正文页而非条目页），跳过'); return; }
    if (r.unterminated) { console.log('  ✗ frontmatter 没有闭合的 --- ——这个文件的元数据不可信'); bad += 1; return; }
    if (!r.dateKeys.length) { console.log('  · 没有日期类字段'); return; }
    r.dateKeys.forEach((k) => {
      const shapeText = Object.entries(k.shapes).map(([a, b]) => `${a}=${b}`).join(' ');
      const badShape = (k.shapes.slash_date || 0) > 0;
      const verdict = badShape
        ? '✗ 出现斜杠日期：Obsidian / Dataview 不会把它当日期'
        : (k.suspicious.length ? '✗ 形状对但年份离谱（见下）' : '✓ 形状可用');
      console.log(`  ${k.key}：${shapeText} → ${verdict}`);
      if (badShape || k.suspicious.length) bad += 1;
      if (k.samples.length) console.log(`      样例：${k.samples.join(' | ')}`);
      k.suspicious.forEach((x) => console.log(`      ⚠ ${x.value} —— ${x.why}`));
    });
  });
  console.log(bad ? `\n结论：${bad} 处 Date 列/字段的形状或取值问题（这就是「标记日期是空的」的直接原因）` : '\n结论：所有日期形状均可用');
  if (bad) process.exitCode = 1;
  return mdResults.length ? results.concat(mdResults) : results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) main();
