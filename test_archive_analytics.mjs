import assert from 'node:assert/strict';
import {
  analyzeArchive,
  computeLongestMonthStreak,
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
} from './src/archive-analytics.mjs';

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
    title: '如果在冬夜，一个旅人',
    author: '伊塔洛·卡尔维诺',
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
    media: 'movie',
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
    title: 'Music for Airports',
    performer: 'Brian Eno',
    collectionStatus: '听过',
    myRating: 5,
    doubanRating: '9.1',
    markedAt: '2024-12-20',
    releaseDate: '1978-03',
    tags: ['Ambient', '电子'],
    comment: '环境音乐的奠基之作，百听不厌。',
    url: 'https://music.douban.com/subject/1400001/',
  },
  {
    media: 'game',
    title: '极乐迪斯科',
    developer: 'ZA/UM',
    collectionStatus: '玩过',
    myRating: 5,
    doubanRating: '9.4',
    markedAt: '2025-05-10',
    releaseDate: '2019-10-15',
    tags: ['RPG', '文学'],
    comment: '文本量与文学性巅峰，对话树设计堪称艺术品，每一个技能声音都活灵活现。',
    url: 'https://www.douban.com/game/34857351/',
  },
  {
    media: 'drama',
    title: '暗恋桃花源',
    director: '赖声川',
    collectionStatus: '想看',
    markedAt: '2025-05-20',
    premiereDate: '1986-03-03',
    tags: ['话剧'],
    url: 'https://www.douban.com/location/drama/10786473/',
  },
  {
    media: 'review',
    title: '论卡尔维诺的轻逸与精确',
    subjectTitle: '看不见的城市',
    myRating: 5,
    publishedAt: '2025-01-15',
    bodyMarkdown: '这是一篇较长的书评正文，用于验证长评字数统计与最长评论榜单排序逻辑，确保正文长度准确计入文字沉淀。',
    url: 'https://book.douban.com/review/12345678/',
  },
];

await test('基础提取器：媒体识别、日期解析、评分归一化与标签/创作者拆分', () => {
  assert.equal(resolveAnalyticsMedia({ media: 'game' }), 'game');
  assert.equal(resolveAnalyticsMedia({ url: 'https://www.douban.com/location/drama/123/' }), 'drama');
  assert.equal(resolveAnalyticsMedia({ url: 'https://movie.douban.com/review/888/' }), 'review');

  assert.deepEqual(extractItemDateParts({ markedAt: '2025/3/5' }), {
    isoDate: '2025-03-05',
    year: 2025,
    month: 3,
    ym: '2025-03',
  });
  assert.deepEqual(extractItemDateParts({ publishedAt: '2024年11月' }), {
    isoDate: '2024-11',
    year: 2024,
    month: 11,
    ym: '2024-11',
  });
  assert.equal(extractReleaseYear({ publishDate: '1979-06' }), 1979);

  assert.equal(parseMyRating({ myRating: '★★★★☆' }), 4);
  assert.equal(parseMyRating({ myRating: '5星' }), 5);
  assert.equal(parseMyRating({ myRating: 0 }), null);
  assert.equal(parseDoubanRating({ doubanRating: '8.9' }), 8.9);
  assert.equal(parseDoubanRating({ doubanRating: '12.5' }), null);

  assert.deepEqual(extractItemTags({ tags: '#文学 科幻 / 文学' }), ['文学', '科幻']);
  assert.deepEqual(extractItemCreators({ author: '[意] 伊塔洛·卡尔维诺 / 译者A' }), ['伊塔洛·卡尔维诺', '译者A']);
});

await test('computeLongestMonthStreak 准确计算跨年连续活跃月份', () => {
  const res = computeLongestMonthStreak(['2024-11', '2024-12', '2025-01', '2025-02', '2025-05', '2025-06']);
  assert.equal(res.months, 4);
  assert.equal(res.startMonth, '2024-11');
  assert.equal(res.endMonth, '2025-02');
  assert.deepEqual(computeLongestMonthStreak([]), { months: 0, startMonth: '', endMonth: '' });
});

await test('analyzeArchive 全维度指标：总览、媒体构成、评分分布与连续打卡', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  assert.equal(stats.overview.total, 9);
  assert.equal(stats.overview.ratedCount, 8);
  assert.equal(stats.overview.privateCount, 1);
  assert.equal(stats.overview.firstDate, '2024-11-11');
  assert.equal(stats.overview.lastDate, '2025-05-20');
  assert.equal(stats.overview.longestStreak.months, 7);
  assert.equal(stats.overview.peakYear.year, 2025);
  assert.equal(stats.overview.peakYear.total, 7);

  const bookBucket = stats.byMedia.find((m) => m.media === 'book');
  assert.ok(bookBucket);
  assert.equal(bookBucket.count, 2);
  assert.equal(bookBucket.status.collect, 2);
  assert.equal(bookBucket.avgRating, 5);

  const fiveStar = stats.ratingDistribution.find((r) => r.star === 5);
  const twoStar = stats.ratingDistribution.find((r) => r.star === 2);
  assert.equal(fiveStar.count, 7);
  assert.equal(twoStar.count, 1);
});

await test('analyzeArchive 评分反差洞察：私藏宝藏、逆风拔草与神作共识', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  const rc = stats.ratingContrasts;
  assert.ok(rc.underratedGems.some((x) => x.title === '某部冷门实验片' && x.delta === 3.2));
  assert.ok(rc.overratedDissent.some((x) => x.title === '某部高分商业大片' && x.delta === -4.9));
  assert.ok(rc.consensusFavorites.some((x) => x.title === '极乐迪斯科'));
  assert.ok(rc.consensusFavorites.some((x) => x.title === 'Music for Airports'));
});

await test('analyzeArchive 高频标签、高频创作者与作品年代分布', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  assert.equal(stats.topTags[0].tag, '文学');
  assert.equal(stats.topTags[0].count, 3);
  assert.equal(stats.topTags[0].weight, 1);

  assert.equal(stats.topCreators[0].name, '伊塔洛·卡尔维诺');
  assert.equal(stats.topCreators[0].count, 2);

  const d70 = stats.decadesDistribution.find((d) => d.decade === '1970s');
  assert.ok(d70 && d70.count === 3);
});

await test('analyzeArchive 支持按年份筛选（年度报告模式）', () => {
  const stats2024 = analyzeArchive(SAMPLE_ITEMS, { year: 2024 });
  assert.equal(stats2024.filterYear, 2024);
  assert.equal(stats2024.overview.total, 2);
  assert.equal(stats2024.yearlyTimeline.length, 1);
  assert.equal(stats2024.yearlyTimeline[0].year, 2024);
});

await test('SVG 图表生成器输出良构无外部依赖的 SVG 标记', () => {
  const stats = analyzeArchive(SAMPLE_ITEMS);
  const charts = renderAnalyticsSvgCharts(stats);
  for (const svg of [charts.ratingBarSvg, charts.yearlyTrendSvg, charts.mediaDonutSvg]) {
    assert.ok(svg.startsWith('<svg '), '应以 <svg 开头');
    assert.ok(svg.endsWith('</svg>'), '应以 </svg> 闭合');
    assert.ok(!/<script/i.test(svg), 'SVG 不得包含 script');
  }
  assert.ok(renderYearlyTrendSvg([]).includes('暂无带日期的年度记录'));
  assert.ok(renderMediaDonutSvg([]).includes('>0<'));
  assert.ok(renderRatingBarChartSvg(stats.ratingDistribution).includes('★★★★★'));
});

await test('generateCultureReportMarkdown 生成完整结构化中文年度/全量报告', () => {
  const md = generateCultureReportMarkdown(SAMPLE_ITEMS, { generatedAt: '2026-12-29' });
  assert.ok(md.includes('# 个人豆瓣书影音文化档案统计报告'));
  assert.ok(md.includes('生成时间：2026-12-29'));
  assert.ok(md.includes('## 一、媒体构成与状态分布'));
  assert.ok(md.includes('## 六、评分洞察'));
  assert.ok(md.includes('某部冷门实验片'));
  assert.ok(md.includes('某部高分商业大片'));
  assert.ok(md.includes('伊塔洛·卡尔维诺'));
});

await test('空输入与脏数据防御：analyzeArchive 永不抛错', () => {
  const empty = analyzeArchive([null, undefined, 'bad', {}]);
  assert.equal(empty.overview.total, 1);
  const zero = analyzeArchive([]);
  assert.equal(zero.overview.total, 0);
  assert.equal(zero.overview.avgMyRating, 0);
});

console.log(`\n===== 统计分析引擎测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
