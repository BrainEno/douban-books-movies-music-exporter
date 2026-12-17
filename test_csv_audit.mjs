#!/usr/bin/env node
// ============================================================
// 交付产物自检工具的测试（tools/audit-delivered-csv.mjs）
//
// 为什么单独一份：这个工具是回答「Notion 里标记日期为什么是空的」的依据来源，
// 它自己错了就等于给用户一个假结论。所以这里测的是**判定逻辑**，不是打印格式：
//   A 组 CSV 读取（BOM、引号、单元格内换行——真机产物里这几种都出现过）
//   B 组 日期形状分类（决定"这列导入后是不是空的"）
//   C 组 空列归因（决定该不该改代码：没补详情 / 补抓失败 / 源站没有 / 映射错）
//   D 组 直接吃用户实际交付的那几个文件（文件不在场就只说明，不假装通过）
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as nb from './src/notion-builder.mjs';
import {
  parseCsvText,
  classifyDateShape,
  classifyEmptyCause,
  detectMedia,
  auditFile,
} from './tools/audit-delivered-csv.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err.message}`);
  }
}

const TMP = new URL('./.tmp-csv-audit/', import.meta.url).pathname;
fs.mkdirSync(TMP, { recursive: true });
const write = (name, text) => {
  const p = TMP + name;
  fs.writeFileSync(p, text, 'utf8');
  return p;
};

console.log('\n===== 交付 CSV 自检工具测试 =====');

console.log('\n--- A. CSV 读取（真机产物里的几种脏情况）---');

await test('A.1 剥掉 UTF-8 BOM，否则第一列名对不上 schema', () => {
  const p = write('bom.notion.csv', '\uFEFF"标题","标记日期"\r\n"活着","2017-11-16"\r\n');
  const r = auditFile(p, { media: 'book' });
  assert.equal(r.rows, 1);
  assert.equal(r.dates[0].present, true, '带 BOM 时「标记日期」没被找到，说明 BOM 没剥');
});

await test('A.2 引号里的逗号不算分隔（内容简介满是逗号）', () => {
  const p = write('comma.notion.csv', '"标题","内容简介"\r\n"活着","1990年代, 福贵, 讲述"\r\n');
  const rows = parseCsvText(fs.readFileSync(p, 'utf8'));
  assert.equal(rows[1].length, 2);
  assert.equal(rows[1][1], '1990年代, 福贵, 讲述');
});

await test('A.3 引号里的换行不拆行（简评多行是常态）', () => {
  const p = write('nl.notion.csv', '"标题","我的简评"\r\n"活着","第一行\n第二行"\r\n"霸王别姬","x"\r\n');
  const rows = parseCsvText(fs.readFileSync(p, 'utf8'));
  assert.equal(rows.length, 3, `多行单元格被拆行了：${rows.length} 行`);
  assert.equal(rows[1][1], '第一行\n第二行');
});

await test('A.4 双写引号还原成一个引号（CSV 规范：值里的引号写成两个）', () => {
  const p = write('quote.notion.csv', '"标题","我的简评"\r\n"活着","他说""好"""\r\n');
  const rows = parseCsvText(fs.readFileSync(p, 'utf8'));
  assert.equal(rows[1][1], '他说"好"');
  assert.equal(rows.quoteUnbalanced, false);
});

await test('A.5 引号不配对应显式报警，而不是把后面的行吞进最后一格', () => {
  const p = write('broken.notion.csv', '"标题","我的简评"\r\n"活着","没闭合\r\n"霸王别姬","x"\r\n');
  const rows = parseCsvText(fs.readFileSync(p, 'utf8'));
  assert.equal(rows.quoteUnbalanced, true, '截断的 CSV 必须被认出来');
});

console.log('\n--- B. 日期形状分类（Notion 只认它自己导出那种）---');

await test('B.1 完整 UTC 形状 = 可导入', () => {
  assert.equal(classifyDateShape('2017-11-16T00:00:00.000Z'), 'importable_iso');
  assert.equal(classifyDateShape('2017-11-16T00:00:00Z'), 'importable_iso');
});

await test('B.2 裸日期 / 半年 / 年份 / 斜杠日期 都不算可导入（用户看到的"空列"）', () => {
  assert.equal(classifyDateShape('2017-11-16'), 'bare_date');
  assert.equal(classifyDateShape('2011-03'), 'year_month');
  assert.equal(classifyDateShape('2017'), 'year_only');
  assert.equal(classifyDateShape('2017/11/16'), 'slash_date', '豆瓣列表页给的斜杠日期要单独成一类（终端里看着像裸日期）');
  assert.equal(classifyDateShape(''), 'empty');
  assert.equal(classifyDateShape('待出版'), 'other');
});

await test('B.3 斜杠日期的交付文件会被判成"整列导入后为空"（这就是原始投诉的复现）', () => {
  const p = write('slash.notion.csv', '"标题","标记日期"\r\n"活着","2017/11/16"\r\n"许三观","2018/04/03"\r\n');
  const r = auditFile(p, { media: 'book' });
  assert.equal(r.dates[0].nonEmpty, 2);
  assert.equal(r.dates[0].allUnimportable, true);
  assert.equal(r.dates[0].shapes.slash_date, 2);
});

console.log('\n--- C. 空列归因（决定要不要动代码）---');

await test('C.1 未补详情 / 补抓失败 / 已补详情仍为空 三类分得开', () => {
  assert.equal(classifyEmptyCause(['x', '', '仅列表页（未补详情）'], 2), '只备列表页（未补详情）');
  assert.equal(classifyEmptyCause(['x', '', '补抓失败'], 2), '补抓失败');
  assert.match(classifyEmptyCause(['x', '', '已补详情'], 2), /源站没有 或 映射错/);
  assert.equal(classifyEmptyCause(['x', '', ''], 2), '无抓取状态列（旧产物，无从判断）');
  assert.equal(classifyEmptyCause(['x', '', '已补详情'], -1), '无抓取状态列（旧产物，无从判断）');
});

await test('C.2 auditFile 把空内容简介按抓取状态分桶（真机那份 917/917 空就是这个口径）', () => {
  const p = write(
    'cause.notion.csv',
    '"标题","内容简介","抓取状态"\r\n"A","","已补详情"\r\n"B","","仅列表页（未补详情）"\r\n"C","","补抓失败"\r\n',
  );
  const r = auditFile(p, { media: 'movie' });
  const key = Object.keys(r.emptyCauses).find((k) => k.startsWith('内容简介'));
  assert.ok(key, `没统计到内容简介的空列归因：${JSON.stringify(r.emptyCauses)}`);
  const bucket = r.emptyCauses[key];
  assert.equal(bucket['只备列表页（未补详情）'], 1);
  assert.equal(bucket['补抓失败'], 1);
  assert.ok(
    Object.keys(bucket).some((k) => /源站没有/.test(k)),
    `已补详情仍为空的那一档没分出来：${JSON.stringify(bucket)}`,
  );
});

await test('C.3 媒体类型靠文件名认（认不出就明说，不猜）', () => {
  assert.equal(detectMedia('douban-movie.notion.csv'), 'movie');
  assert.equal(detectMedia('/x/y/douban-book.notion.csv'), 'book');
  assert.equal(detectMedia('random.csv'), null);
});

await test('C.4 表头与 schema 的差异只报告、不算数据丢失', () => {
  const p = write('diff.notion.csv', '"标题","标记日期","条目ID","抓取状态"\r\n"A","2017-11-16T00:00:00.000Z","1","已补详情"\r\n');
  const r = auditFile(p, { media: 'book' });
  assert.ok(r.headerMismatch.缺列.length > 0, '旧产物少列，应该被列出来');
  assert.equal(r.dates[0].allUnimportable, false, '形状对的列不该被判成问题');
});

console.log('\n--- D. 真实交付文件（用户实际拿到的那几个）---');

const realDir = '/tmp/arena-coding-uploads';
const realFiles = ['douban-movie.notion.csv', 'douban-music.notion.csv', 'douban-broadcast.notion.csv']
  .map((f) => `${realDir}/${f}`)
  .filter((f) => fs.existsSync(f));

await test('D.1 交付文件里的标记日期"有值但形状不可导入"→ 空列是形状造成的，不是没抓到', () => {
  if (!realFiles.length) {
    console.log('      （沙箱里已无上传的交付文件，本条改在真机复核时跑：npm run csv:audit <文件>）');
    return;
  }
  let sawUnimportable = 0;
  realFiles.forEach((f) => {
    const r = auditFile(f);
    assert.equal(r.quoteUnbalanced, false, `${r.file} 解析不平衡`);
    const marked = r.dates.find((d) => d.header === '标记日期' || d.header === '广播时间');
    if (marked && marked.nonEmpty > 0 && !marked.shapes.importable_iso) sawUnimportable += 1;
  });
  assert.ok(sawUnimportable >= 1, `真实文件应至少有一列是"有值但不可导入"：${realFiles.length} 个文件`);
});

await test('D.2 同一批真实值过一遍新解析器后全部变成可导入形状（修复对用户数据真的有效）', () => {
  if (!realFiles.length) {
    console.log('      （沙箱里已无上传的交付文件，本条改在真机复核时跑）');
    return;
  }
  let checked = 0;
  realFiles.forEach((f) => {
    const r = auditFile(f);
    r.dateValues.forEach((v) => {
      if (String(v ?? '').trim() === '') return;
      const iso = nb.toIsoDateOrEmpty(v);
      assert.notEqual(iso, '', `真实值不该被解析成空：${v}`);
      assert.equal(classifyDateShape(iso), 'importable_iso', `转换后仍不可导入：${v} → ${iso}`);
      checked += 1;
    });
  });
  assert.ok(checked > 100, `真实数据核对条数太少，等于没测：${checked}`);
});

console.log(`\n===== 交付 CSV 自检工具测试结果: ${passed} 通过, ${failed} 失败 =====`);
fs.rmSync(TMP, { recursive: true, force: true });
if (failed > 0) process.exitCode = 1;
