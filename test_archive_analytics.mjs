import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import {
  ANALYTICS_MEDIA_ORDER,
  analyzeArchive,
  computeLongestMonthStreak,
  dedupeArchiveItems,
  extractItemCreators,
  extractItemDateParts,
  extractItemTags,
  extractReleaseYear,
  generateCultureReportMarkdown,
  parseDoubanRating,
  parseMyRating,
  renderAnalyticsSvgCharts,
  renderMediaDonutSvg,
  renderRatingBarChartSvg,
  renderYearlyTrendSvg,
  resolveAnalyticsMedia,
  sanitizeHexColor,
} from './src/archive-analytics.mjs';
import { buildMultiSheetXlsx } from './src/xlsx-builder.mjs';
import { createCsvText } from './src/export-pure.mjs';
import { createZip, parseZip } from './src/zip-builder.mjs';

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}: ${err.message}`);
  }
}

console.log('\n===== 个人书影音统计分析与 SVG 图表引擎测试 =====\n');

const SAMPLE_ITEMS = [
  {
    media: 'book',
    subjectId: '10554308',
    title: '看不见的城市',
    author: '[意] 伊塔洛·卡尔维诺',
    collectionStatus: '读过',
    myRating: 5,
    doubanRating: '8.9',
    markedAt: '2025-01-12',
    publishDate: '1972-11',
    tags: ['文学', '意大利', '城市'],
    comment: '每一座城市都是一面镜子，结构精妙到令人屏息的幻想之书。',
    url: 'https://book.douban.com/subject/10554308/',
  },
  {
    media: 'book',
    subjectId: '1000001',
    title: '如果在冬夜，一个旅人',
    author: '（意）伊塔洛·卡尔维诺',
    collectionStatus: '读过',
    myRating: 5,
    doubanRating: '8.7',
    markedAt: '2025-02-05',
    publishDate: '1979',
    tags: ['文学', '元小说'],
    comment: '关于阅读本身的迷宫。',
    url: 'https://book.douban.com/subject/1000001/',
  },
  {
    media: 'book',
    subjectId: '1000002',
    title: '想读但未评分的书',
    author: '博尔赫斯',
    collectionStatus: '想读',
    markedAt: '2025-02-18',
    publishDate: '1944',
    tags: ['文学'],
    url: 'https://book.douban.com/subject/1000002/',
  },
  {
    media: 'movie',
    subjectId: '1293456',
    title: '双峰：与火同行',
    director: '大卫·林奇',
    collectionStatus: '看过',
    myRating: 5,
    doubanRating: '8.2',
    markedAt: '2025-03-19',
    releaseDate: '1992-08-28',
    tags: ['悬疑', '林奇'],
    comment: '比剧集更黑暗、更绝望，音画压迫感拉满。',
    url: 'https://movie.douban.com/subject/1293456/',
  },
  {
    media: 'movie',
    subjectId: '9990001',
    title: '某部冷门实验片',
    director: '实验导演A / 实验导演B',
    collectionStatus: '看过',
    myRating: 5,
    doubanRating: '6.8',
    markedAt: '2025-04-02',
    releaseDate: '2021-05-01',
    tags: ['实验电影'],
    comment: '大众评分偏低但我非常喜欢的私藏宝藏。',
    url: 'https://movie.douban.com/subject/9990001/',
  },
  {
    media: 'movie',
    subjectId: '9990002',
    title: '某部高分商业大片',
    director: '商业导演',
    collectionStatus: '看过',
    myRating: 2,
    doubanRating: '8.9',
    markedAt: '2024-11-11',
    releaseDate: '2024-03-01',
    tags: ['院线'],
    comment: '个人觉得节奏拖沓，不太对胃口。',
    visibility: 'private',
    url: 'https://movie.douban.com/subject/9990002/',
  },
  {
    media: 'music',
    subjectId: '1400001',
    title: 'Music for Airports',
    performer: 'Brian Eno',
    collectionStatus: '听过',
    myRating: 5,
    doubanRating: '9.1',
    markedAt: '2024-12-20',
    releaseDate: '1978-03',
    tags: ['Ambient', '电子', 'ambient'],
    comment: '环境音乐的奠基之作，百听不厌。',
    url: 'https://music.douban.com/subject/1400001/',
  },
  {
    media: 'note',
    id: 'note-888',
    title: '冬日读书笔记',
    publishedAt: '2025-01-25',
    bodyMarkdown: '这是一篇较长的豆瓣日记正文，用于验证日记不会拉低书影音评分覆盖率，且正文长度准确计入文字沉淀统计。',
    tags: ['随笔'],
    url: 'https://www.douban.com/note/888/',
  },
  {
    media: 'broadcast',
    id: 'bc-999',
    text: '今晚重温了一遍卡尔维诺，真好。',
    createdAt: '2025-04-15',
    url: 'https://www.douban.com/people/demo/status/999/',
  },
];

await test('核心品类范围收口：仅包含书/影/音/日记/广播，不含游戏/舞台剧/长评', () => {
  assert.deepEqual(ANALYTICS_MEDIA_ORDER, ['book', 'movie', 'music', 'note', 'broadcast']);
  assert.equal(resolveAnalyticsMedia({ media: 'book' }), 'book');
  assert.equal(resolveAnalyticsMedia({ media: 'movie' }), 'movie');
  assert.equal(resolveAnalyticsMedia({ media: 'music' }), 'music');
  assert.equal(resolveAnalyticsMedia({ media: 'note' }), 'note');
  assert.equal(resolveAnalyticsMedia({ media: 'broadcast' }), 'broadcast');
  assert.equal(resolveAnalyticsMedia({ media: 'game' }), 'other');
  assert.equal(resolveAnalyticsMedia({ media: 'drama' }), 'other');
  assert.equal(resolveAnalyticsMedia({ media: 'review' }), 'other');
});

await test('基础提取器：日期合法性、评分边界、标签大小写去重与创作者国籍剥离', () => {
  assert.deepEqual(extractItemDateParts({ markedAt: '2025/3/5' }), {
    isoDate: '2025-03-05',
    year: 2025,
    month: 3,
    ym: '2025-03',
  });
  // 非法日期（2月30日）不得被当成有效完整日期
  const invalidFeb = extractItemDateParts({ markedAt: '2025-02-30' });
  assert.notEqual(invalidFeb.isoDate, '2025-02-30');

  assert.equal(extractReleaseYear({ publishDate: '1979-06' }), 1979);

  assert.equal(parseMyRating({ myRating: '★★★★☆' }), 4);
  assert.equal(parseMyRating({ myRating: '5星' }), 5);
  assert.equal(parseMyRating({ myRating: 0 }), null);
  assert.equal(parseMyRating({ myRating: -2 }), null);
  assert.equal(parseMyRating({ myRating: 6 }), null);
  assert.equal(parseMyRating({ myRating: true }), null);
  assert.equal(parseMyRating({ myRating: '未评分' }), null);
  assert.equal(parseDoubanRating({ doubanRating: '8.9' }), 8.9);
  assert.equal(parseDoubanRating({ doubanRating: '0' }), null);
  assert.equal(parseDoubanRating({ doubanRating: '12.5' }), null);

  assert.deepEqual(extractItemTags({ tags: '#文学 Ambient / ambient 科幻' }), ['文学', 'Ambient', '科幻']);
  assert.deepEqual(
    extractItemCreators({ author: '[意] 伊塔洛·卡尔维诺 / （意）伊塔洛·卡尔维诺 / 【美】译者A' }),
    ['伊塔洛·卡尔维诺', '译者A']
  );
});

await test('computeLongestMonthStreak 准确计算跨年连续月份并拒绝非法月份', () => {
  const res = computeLongestMonthStreak([
    '2024-11',
    '2024-12',
    '2024-13',
    '2025-00',
    '2025-01',
    '2025-02',
    '2025-05',
    '2025-06',
  ]);
  assert.equal(res.months, 4);
  assert.equal(res.startMonth, '2024-11');
  assert.equal(res.endMonth, '2025-02');
  assert.deepEqual(computeLongestMonthStreak([]), { months: 0, startMonth: '', endMonth: '' });
});

await test('重复记录去重：dedupeArchiveItems 保留信息更完整记录，防止统计失真', () => {
  const duplicated = [
    ...SAMPLE_ITEMS,
    {
      media: 'book',
      subjectId: '10554308',
      title: '看不见的城市',
      collectionStatus: '读过',
      // 缺少评分与短评的简版重复记录
      url: 'https://book.douban.com/subject/10554308/',
    },
    {
      media: 'movie',
      subjectId: '1293456',
      title: '双峰：与火同行',
      myRating: 5,
      url: 'https://movie.douban.com/subject/1293456/',
    },
  ];
  const deduped = dedupeArchiveItems(duplicated);
  assert.equal(deduped.rawCount, 11);
  assert.equal(deduped.duplicateRemoved, 2);
  assert.equal(deduped.items.length, 9);

  const stats = analyzeArchive(duplicated);
  assert.equal(stats.overview.total, 9);
  assert.equal(stats.overview.duplicateRemoved, 2);
  const bookBucket = stats.byMedia.find((m) => m.media === 'book');
  assert.equal(bookBucket.count, 3);
  assert.equal(bookBucket.ratedCount, 2);
  assert.equal(bookBucket.unratedCount, 1);
  assert.equal(bookBucket.avgRating, 5);
});

await test('三大核心媒体统计准确性与未评分/非评分品类隔离', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  assert.equal(stats.overview.total, 9);
  assert.equal(stats.overview.scoreableCount, 7, '书(3)+影(3)+音(1)=7 条可评分作品');
  assert.equal(stats.overview.ratedCount, 6, '其中 6 条已评分，1 条想读未评分');
  assert.equal(stats.overview.unratedScoreableCount, 1);
  assert.equal(stats.overview.ratedRate, 85.7, '评分率应以 7 条书影音为分母，不被日记/广播稀释');
  assert.equal(stats.overview.privateCount, 1);
  assert.equal(stats.overview.longestStreak.months, 6);

  const movieBucket = stats.byMedia.find((m) => m.media === 'movie');
  assert.equal(movieBucket.count, 3);
  assert.equal(movieBucket.avgRating, 4);

  const musicBucket = stats.byMedia.find((m) => m.media === 'music');
  assert.equal(musicBucket.count, 1);
  assert.equal(musicBucket.avgRating, 5);
  assert.equal(musicBucket.avgDoubanRating, 9.1);

  const noteBucket = stats.byMedia.find((m) => m.media === 'note');
  assert.equal(noteBucket.ratedCount, 0);
});

await test('评分反差洞察、高频标签大小写合并、高频创作者归一化', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  const rc = stats.ratingContrasts;
  assert.equal(rc.comparedCount, 6);
  assert.ok(rc.underratedGems.some((x) => x.title === '某部冷门实验片' && x.delta === 3.2));
  assert.ok(rc.overratedDissent.some((x) => x.title === '某部高分商业大片' && x.delta === -4.9));
  assert.ok(rc.consensusFavorites.some((x) => x.title === 'Music for Airports'));

  assert.equal(stats.topTags[0].tag, '文学');
  assert.equal(stats.topTags[0].count, 3);
  const ambientTags = stats.topTags.filter((t) => t.tag.toLowerCase() === 'ambient');
  assert.equal(ambientTags.length, 1, 'Ambient 与 ambient 应合并为同一个标签');

  assert.equal(stats.topCreators[0].name, '伊塔洛·卡尔维诺');
  assert.equal(stats.topCreators[0].count, 2);

  const d70 = stats.decadesDistribution.find((d) => d.decade === '1970s');
  assert.ok(d70 && d70.count === 3);
});

await test('SVG 图表 XSS 防御：恶意标签/色值/非数字参数均被严格过滤转义', () => {
  assert.equal(sanitizeHexColor('#2b8a57'), '#2b8a57');
  assert.equal(sanitizeHexColor('red;background:url(javascript:alert(1))'), '#1b7f4b');

  const maliciousDonut = renderMediaDonutSvg([
    { label: '<script>alert(1)</script>', color: '"><script>alert(2)</script>', count: 5, share: 100 },
  ]);
  assert.ok(!/<script/i.test(maliciousDonut), '环形图不得包含未转义 script 标签');
  assert.ok(maliciousDonut.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(maliciousDonut.includes('stroke="#94a3b8"'), '非法色值应回退安全色');

  const maliciousTrend = renderYearlyTrendSvg([
    { year: '2025"><svg onload=alert(1)>', total: 3 },
  ]);
  assert.ok(!/onload=/i.test(maliciousTrend));

  const charts = renderAnalyticsSvgCharts(analyzeArchive(SAMPLE_ITEMS));
  for (const svg of [charts.ratingBarSvg, charts.yearlyTrendSvg, charts.mediaDonutSvg]) {
    assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'));
  }
  assert.ok(renderYearlyTrendSvg([]).includes('暂无带日期的年度记录'));
  assert.ok(renderRatingBarChartSvg([]).startsWith('<svg '));
});

await test('Markdown 文化报告：表格特殊字符转义、空档案友好提示与无废弃品类文案', () => {
  const md = generateCultureReportMarkdown(
    [
      ...SAMPLE_ITEMS,
      {
        media: 'book',
        subjectId: 'pipe-1',
        title: '带竖线 | 的书名\n换行',
        author: '作者 | B',
        myRating: 5,
        doubanRating: '9.0',
        markedAt: '2025-05-01',
      },
    ],
    { generatedAt: '2026-12-29' }
  );
  assert.ok(md.includes('生成时间：2026-12-29'));
  assert.ok(!md.includes('开发商'), '报告文案不得残留已删除的游戏开发商文案');
  assert.ok(md.includes('带竖线 \\| 的书名 换行'), 'Markdown 表格单元格中的 | 与换行应被转义');
  assert.ok(md.includes('口径说明'));

  const emptyMd = generateCultureReportMarkdown([], { generatedAt: '2026-12-29' });
  assert.ok(emptyMd.includes('收录总计：**0** 条'));
  assert.ok(!emptyMd.includes('## 一、媒体构成'), '空档案不应输出空表格');
});

await test('CSV / XLSX / ZIP 导出数据一致性、公式注入防护与真实读回校验', () => {
  const rows = [
    { title: '=CMD("calc")', media: '书籍', rating: '5', date: '2025-01-12' },
    { title: '看不见的城市', media: '书籍', rating: '5', date: '2025-01-12' },
    { title: '双峰：与火同行', media: '电影', rating: '5', date: '2025-03-19' },
  ];
  const headers = [
    { key: 'title', label: '标题' },
    { key: 'media', label: '媒体' },
    { key: 'rating', label: '我的评分' },
    { key: 'date', label: '标记日期' },
  ];

  // CSV 公式注入防护与 UTF-8 兼容
  const csv = createCsvText(rows, headers);
  assert.ok(csv.includes('标题,媒体,我的评分,标记日期'));
  assert.ok(!csv.includes('\n=CMD('), 'CSV 应防公式注入（不得以裸 = 开头）');
  assert.ok(csv.includes('看不见的城市'));

  // XLSX 真实构建与 SheetJS 读回一致
  const xlsxBytes = buildMultiSheetXlsx([
    { name: '书籍', headers, rows: rows.slice(0, 2) },
    { name: '电影', headers, rows: rows.slice(2) },
  ]);
  const wb = XLSX.read(Buffer.from(xlsxBytes), { type: 'buffer' });
  assert.deepEqual(wb.SheetNames, ['书籍', '电影']);
  const bookSheet = XLSX.utils.sheet_to_json(wb.Sheets['书籍']);
  assert.equal(bookSheet.length, 2);
  assert.equal(bookSheet[1]['标题'], '看不见的城市');

  // ZIP 往返打包校验
  const reportMd = generateCultureReportMarkdown(SAMPLE_ITEMS, { generatedAt: '2026-12-29' });
  const zipBytes = createZip([
    { name: 'douban-backup/books.csv', data: '\uFEFF' + csv },
    { name: 'douban-backup/summary.xlsx', data: xlsxBytes },
    { name: 'douban-backup/stats/culture-report.md', data: reportMd },
  ]);
  const parsed = parseZip(zipBytes);
  assert.equal(parsed.errors.length, 0);
  assert.equal(parsed.entries.length, 3);
  const mdEntry = parsed.entries.find((e) => e.name.endsWith('culture-report.md'));
  assert.ok(mdEntry && new TextDecoder().decode(mdEntry.data).includes('伊塔洛·卡尔维诺'));
});

await test('空输入与极少数据边界：analyzeArchive 永不抛错', () => {
  const zero = analyzeArchive([]);
  assert.equal(zero.overview.total, 0);
  assert.equal(zero.overview.avgMyRating, 0);
  assert.equal(zero.overview.ratedRate, 0);

  const single = analyzeArchive([{ media: 'book', title: '唯一的一本书' }]);
  assert.equal(single.overview.total, 1);
  assert.equal(single.overview.ratingStyle, '样本较少');
});

console.log(`\n===== 统计分析引擎测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
