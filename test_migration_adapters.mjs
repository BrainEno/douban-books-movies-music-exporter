// 跨平台迁移导出适配器单元测试（Issue #28：Letterboxd / Goodreads / NeoDB）
// 用法：node test_migration_adapters.mjs

import assert from 'node:assert/strict';
import {
  LETTERBOXD_HEADERS,
  GOODREADS_HEADERS,
  NEODB_HEADERS,
  toIsoDate,
  normalizeRating5,
  scaleRating10To5,
  extractIsbnPair,
  buildLetterboxdCsv,
  buildGoodreadsCsv,
  buildNeoDbCsv,
  buildMigrationBundle,
  buildMigrationZip,
} from './src/migration-adapters.mjs';
import { parseZip } from './src/zip-builder.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== 跨平台迁移导出适配器测试 =====\n');

await test('toIsoDate 支持斜杠、连字符与中文日期并过滤非法值', () => {
  assert.equal(toIsoDate('2026/1/5'), '2026-01-05');
  assert.equal(toIsoDate('2025-12-31 20:30:00'), '2025-12-31');
  assert.equal(toIsoDate('2024年3月9日'), '2024-03-09');
  assert.equal(toIsoDate('无效日期'), '');
  assert.equal(toIsoDate('2026-13-01'), '');
});

await test('评分归一化与 10→5 比例换算', () => {
  assert.equal(normalizeRating5('5'), '5');
  assert.equal(normalizeRating5(4), '4');
  assert.equal(normalizeRating5('6'), '');
  assert.equal(normalizeRating5(''), '');
  assert.equal(scaleRating10To5('8.6'), '4.30');
  assert.equal(scaleRating10To5('10'), '5.00');
  assert.equal(scaleRating10To5('0'), '');
});

await test('extractIsbnPair 区分 ISBN-10 与 ISBN-13', () => {
  assert.deepEqual(extractIsbnPair({ identifier: '978-7-02-004258-6' }), {
    isbn10: '',
    isbn13: '9787020042586',
  });
  assert.deepEqual(extractIsbnPair({ isbn: '0-306-40615-X' }), {
    isbn10: '030640615X',
    isbn13: '',
  });
  assert.deepEqual(extractIsbnPair({ identifier: 'tt0118694' }), {
    isbn10: '',
    isbn13: '',
  });
});

await test('buildLetterboxdCsv 正确输出电影列、IMDb 与标签', () => {
  const { csv, count } = buildLetterboxdCsv([
    {
      media: 'movie',
      title: '花样年华',
      year: '2000',
      myRating: '5',
      markedAt: '2026/12/20',
      comment: '=cmd() 光影绝美',
      tags: ['王家卫', '香港'],
      imdb: 'tt0118694',
    },
    {
      media: 'book',
      title: '无关书籍',
    },
  ]);
  assert.equal(count, 1);
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(lines[0], LETTERBOXD_HEADERS.join(','));
  assert.ok(lines[1].includes('花样年华'));
  assert.ok(lines[1].includes('2026-12-20'));
  assert.ok(lines[1].includes('tt0118694'));
  assert.ok(lines[1].includes('\t=cmd() 光影绝美'), '公式触发字符应被制表符前置防护');
});

await test('buildGoodreadsCsv 映射书架状态、ISBN13 与大众评分', () => {
  const { csv, count } = buildGoodreadsCsv([
    {
      media: 'book',
      title: '百年孤独',
      author: '加西亚·马尔克斯',
      identifier: '9787544253994',
      myRating: '5',
      doubanRating: '9.3',
      publisherOrStudio: '南海出版公司',
      binding: '精装',
      pages: '360页',
      year: '2011',
      status: '读过',
      markedAt: '2025-05-01',
      tags: ['拉美文学', '经典'],
      comment: '神作',
    },
    {
      media: 'book',
      title: '待读的书',
      status: '想读',
      markedAt: '2026-01-01',
    },
  ]);
  assert.equal(count, 2);
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(lines[0], GOODREADS_HEADERS.join(','));
  assert.ok(lines[1].includes('9787544253994'));
  assert.ok(lines[1].includes('4.65'));
  assert.ok(lines[1].includes(',read,'));
  assert.ok(lines[2].includes(',to-read,'));
});

await test('buildNeoDbCsv 覆盖书影音并保留标签与可见性字段', () => {
  const { csv, count } = buildNeoDbCsv([
    {
      media: 'music',
      title: 'OK Computer',
      year: '1997',
      status: '听过',
      myRating: '5',
      markedAt: '2026-08-01',
      comment: '经典',
      tags: ['摇滚', '另类'],
      visibility: 'private',
      link: 'https://music.douban.com/subject/1401856/',
    },
    {
      media: 'note',
      title: '日记不进 NeoDB',
    },
  ]);
  assert.equal(count, 1);
  const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
  assert.equal(lines[0], NEODB_HEADERS.join(','));
  assert.ok(lines[1].includes('music,OK Computer,1997,complete,5,2026-08-01,经典,摇滚 / 另类,private,https://music.douban.com/subject/1401856/'));
});

await test('buildMigrationBundle 与 buildMigrationZip 可打包并完整解包', () => {
  const sample = [
    { media: 'movie', title: '重庆森林', year: '1994', status: '看过', myRating: '5' },
    { media: 'book', title: '挪威的森林', year: '1987', status: '读过', myRating: '4' },
    { media: 'music', title: 'Kid A', year: '2000', status: '听过', myRating: '5' },
  ];
  const bundle = buildMigrationBundle(sample, { datePart: '2026-12-28' });
  assert.deepEqual(bundle.stats, { letterboxd: 1, goodreads: 1, neodb: 3 });
  assert.equal(bundle.files.length, 4);

  const zip = buildMigrationZip(sample, { datePart: '2026-12-28' });
  assert.ok(zip && zip.content instanceof Uint8Array);
  const parsed = parseZip(zip.content);
  assert.equal(parsed.errors.length, 0);
  const names = parsed.entries.map((e) => e.name).sort();
  assert.deepEqual(names, [
    'README-migration.txt',
    'goodreads-books.csv',
    'letterboxd-movies.csv',
    'neodb-migration.csv',
  ]);

  assert.equal(buildMigrationZip([]), null);
});

console.log(`\n===== 跨平台迁移导出适配器测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
