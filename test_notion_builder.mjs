// ============================================================
// Notion 交付层测试（第二轮任务书 §二 / §三-4 / §五 / §七）
//
// 这些断言对应的是"用户在 Notion 里看到什么"，不是内部结构：
//   · 每库一个 CSV，列名是自然中文、没有 `标题 / Name` 那种双语墙；
//   · 日记库一个媒体字段都没有，且正文走 .md 页面而不是被截断塞进属性；
//   · 拿不到的字段不产出列、不填占位值；数字/日期是真类型；
//   · 技术列被排到最后并可用配置隐藏，浏览视图看不见抓取状态；
//   · 交付前自检会拦住重复列名/双语表头/日记串字段（§七-2「字段改名不得丢数据」的护栏）。
// ============================================================

import assert from 'node:assert/strict';
import {
  buildNotionCsv,
  buildNotionBundle,
  buildNotionViewConfig,
  buildNotionDiffReport,
  buildDiaryPageFiles,
  assertNotionBundleIntegrity,
  normalizeNotionValue,
  toNumberOrEmpty,
  toIsoDateOrEmpty,
  toPlainDateOrEmpty,
  extractCalendarDate,
  isLeapYear,
  daysInMonth,
  NOTION_TEXT_PROPERTY_LIMIT,
} from './src/notion-builder.mjs';
import { NOTION_SCHEMAS, notionSchemaOf, DIARY_BANNED_FIELD_IDS } from './src/notion-schema.mjs';
import { upgradeDoubanCoverUrl } from './src/export-pure.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${error && error.message}`);
  }
}

/** 一条"已补详情"的书：字段齐全，用来验证映射真的落到列上 */
const BOOK_FULL = {
  media: 'book',
  subjectId: '100001',
  title: '活着',
  status: '读过',
  creators: '余华',
  author: '余华',
  doubanRating: '9.4',
  myRating: 5,
  publisherOrStudio: '作家出版社',
  dateText: '2012-08',
  year: '2012',
  identifier: '9787506365437',
  genre: '小说',
  summary: '讲述一个人和他命运之间的友情…',
  cover: 'https://img9.doubanio.com/view/subject/s/public/s100001.jpg',
  link: 'https://book.douban.com/subject/100001/',
  comment: '看得很慢',
  markedAt: '2021-04-05',
  fetchStatus: 'completed',
};

/** 一条"只备列表"的书：元数据本就该是空的（不得造值） */
const BOOK_LIST_ONLY = {
  media: 'book',
  subjectId: '100002',
  title: '许三观卖血记',
  status: '想读',
  link: 'https://book.douban.com/subject/100002/',
  markedAt: '2020-01-01',
  fetchStatus: 'skipped',
  fetchSkipReason: 'enrich_off',
};

const MOVIE = {
  media: 'movie',
  subjectId: '300001',
  title: '非常嫌疑犯',
  status: '看过',
  creators: '布莱恩·辛格',
  director: '布莱恩·辛格',
  writers: '克里斯托夫·迈考利',
  casts: '凯文·史派西 / 盖·皮尔斯',
  imdb: 'tt0114814',
  countryOrRegion: '美国 / 德国',
  doubanRating: '8.6',
  myRating: 4,
  dateText: '1995-07-19(法国)',
  year: '1995',
  genre: '剧情 / 悬疑',
  cover: 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p300001.jpg',
  link: 'https://movie.douban.com/subject/300001/',
  comment: '结尾反转',
  markedAt: '2022-11-20',
  fetchStatus: 'completed',
};

const MUSIC = {
  media: 'music',
  subjectId: '400001',
  title: '范特西',
  status: '听过',
  creators: '周杰伦',
  publisherOrStudio: '阿尔法音乐',
  dateText: '2001-09-01',
  year: '2001',
  genre: '流行',
  identifier: '9787799623559',
  cover: 'https://img9.doubanio.com/view/subject/s/public/s400001.jpg',
  link: 'https://music.douban.com/subject/400001/',
  markedAt: '2019-05-05',
  fetchStatus: 'completed',
};

const NOTE = {
  media: 'note',
  subjectId: '2001',
  title: '在山中的三天',
  link: 'https://www.douban.com/note/2001/',
  publishedAt: '2023-05-06 12:34',
  tags: ['山野', '散步'],
  bodyMarkdown: '## 第一天\n\n上山路上下雨。\n\n![雾](https://img.doubanio.com/i/1.jpg)\n\n[某本书](https://book.douban.com/subject/100001/)\n',
  images: [{ url: 'https://img.doubanio.com/i/1.jpg', alt: '雾' }],
  embeddedLinks: [{ text: '某本书', url: 'https://book.douban.com/subject/100001/' }],
  fetchStatus: 'completed',
};

const BROADCAST = {
  media: 'broadcast',
  broadcastId: 'b_9001',
  subjectId: '',
  activityLabel: '标记为读过',
  publishedAt: '2024-02-03 08:00',
  bodyMarkdown: '刚读完，久久不能平静。',
  subjectRef: { title: '活着', url: 'https://book.douban.com/subject/100001/', rating: 5 },
  link: 'https://www.douban.com/people/x/buzz?start=0',
  visibility: '公开',
  fetchStatus: 'completed',
};

/**
 * 把 CSV 解析成 [[单元格]]。写在这儿是为了**独立于生产代码的转义实现**：
 * 直接 split(',') 会被正文里的逗号骗过，那样"列对了"其实什么都没验。
 */
function parseCsv(text) {
  const body = text.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quoted) {
      if (ch === '"') {
        if (body[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; }
      } else cell += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\r' && body[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i += 1; }
    else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

function cellsOf(csvText) {
  return parseCsv(csvText);
}

console.log('\n===== Notion 交付层测试 =====');
console.log('\n--- A. 每库一份 CSV（§二 / §五）---');

await test('A.1 四种媒体各出一个 CSV，文件名就是 Notion 库名', () => {
  const bundle = buildNotionBundle({ book: [BOOK_FULL, BOOK_LIST_ONLY], movie: [MOVIE], music: [MUSIC], note: [NOTE], broadcast: [BROADCAST] });
  const names = bundle.files.map((f) => f.fileName);
  for (const media of Object.keys(NOTION_SCHEMAS)) {
    assert.ok(names.includes(`${NOTION_SCHEMAS[media].database}.csv`), `缺 ${media} 的 CSV：${names.join(', ')}`);
  }
  assert.notEqual(bundle.medias.length, 1, '不能还是一个大表');
});

await test('A.2 列名纯中文、无 " / " 双语墙，且核心字段在前', () => {
  const csv = buildNotionCsv('book', [BOOK_FULL]);
  assert.ok(csv.columns.every((c) => !c.includes(' / ')), JSON.stringify(csv.columns));
  assert.deepEqual(csv.columns.slice(0, 4), ['标题', '阅读状态', '作者', '豆瓣评分']);
  assert.equal(csv.columns[0], '标题');
});

await test('A.3 字段值真的落到对应列（不是列名对了值串位）', () => {
  const csv = buildNotionCsv('book', [BOOK_FULL]);
  const [header, row] = cellsOf(csv.content);
  const at = (name) => row[header.indexOf(name)];
  assert.equal(at('标题'), '活着');
  assert.equal(at('阅读状态'), '读过');
  assert.equal(at('作者'), '余华');
  assert.equal(at('豆瓣评分'), '9.4');
  assert.equal(at('我的评分'), '5');
  assert.equal(at('出版社'), '作家出版社');
  assert.equal(at('ISBN'), '9787506365437');
  assert.equal(at('出版年份'), '2012');
  assert.equal(at('封面'), BOOK_FULL.cover);
  assert.equal(at('豆瓣链接'), BOOK_FULL.link);
  assert.equal(at('我的简评'), '看得很慢');
  // 第 12 轮改断言（完整理由见下面 D.2 的注释）：真机 Notion 表里 标记日期 整列为 null，
  // 而 CSV 侧 343/343 有值 —— 裸日期进不了 Notion 的 Date 属性。
  assert.equal(at('标记日期'), '2021-04-05T00:00:00.000Z');
  assert.equal(at('条目ID'), '100001');
  assert.equal(at('抓取状态'), '已补详情');
});

await test('A.4 未补抓的条目留空而不是编造（§一-10 禁占位值）', () => {
  const csv = buildNotionCsv('book', [BOOK_LIST_ONLY]);
  const [header, row] = cellsOf(csv.content);
  const at = (name) => row[header.indexOf(name)];
  for (const name of ['作者', '出版社', 'ISBN', '内容简介', '封面', '国家/地区', '流派/类型']) {
    if (header.includes(name)) assert.equal(at(name), '', `${name} 必须是空，不能编`);
  }
  assert.equal(at('抓取状态'), '仅列表页（未补详情）');
  assert.equal(at('标题'), '许三观卖血记', '标题本身仍要保住');
});

await test('A.5 电影/音乐字段是各自那套，不共用媒体模板', () => {
  const movieCsv = buildNotionCsv('movie', [MOVIE]);
  const musicCsv = buildNotionCsv('music', [MUSIC]);
  assert.ok(movieCsv.columns.includes('制片国家/地区') && movieCsv.columns.includes('上映日期'));
  assert.ok(!movieCsv.columns.includes('ISBN') && !movieCsv.columns.includes('出版社'));
  assert.ok(musicCsv.columns.includes('唱片厂牌') && musicCsv.columns.includes('条形码') && musicCsv.columns.includes('艺术家/表演者'));
  assert.ok(!musicCsv.columns.includes('导演'));
  const mRow = cellsOf(movieCsv.content)[1];
  assert.equal(mRow[movieCsv.columns.indexOf('我的评分')], '4');
  const uRow = cellsOf(musicCsv.content)[1];
  assert.equal(uRow[musicCsv.columns.indexOf('专辑名称')], '范特西');
});

await test('A.6 拿得到的角色列要真的产出，拿不到的只进计划清单', () => {
  const movieCsv = buildNotionCsv('movie', [MOVIE]);
  // 第 9 轮 §二：导演/编剧/主演/IMDb 已经能从详情页拆开，必须出现在 CSV 里
  for (const name of ['导演', '编剧', '主演', 'IMDb']) {
    assert.ok(movieCsv.columns.includes(name), `${name} 应作为列导出`);
  }
  const row = movieCsv.content.split('\r\n')[1];
  for (const v of ['布莱恩·辛格', '克里斯托夫·迈考利', '凯文·史派西', 'tt0114814']) {
    assert.ok(row.includes(v), `${v} 要真的落到行里（不能只有列名没有值）`);
  }
  // 导演与编剧必须是**两个不同的格子**：旧实现把导演写进两个列，看不出差别
  const at = (name) => movieCsv.columns.indexOf(name);
  const cells = row.split(',');
  assert.notEqual(cells[at('导演')], cells[at('编剧')], '导演/编剧 不能是同一个值');
  const bookCsv = buildNotionCsv('book', [BOOK_FULL]);
  assert.ok(!bookCsv.columns.includes('国家/地区'), '书籍国家/地区取不到，不产出空列墙');
  assert.ok(!bookCsv.columns.includes('流派/类型'), '书页没有类型字段，宁可不建这列');
  for (const media of ['book', 'movie', 'music']) {
    for (const f of notionSchemaOf(media).planned) {
      assert.ok(!buildNotionCsv(media, []).columns.includes(f.name), `${f.name} 是计划中字段，不该产出列`);
    }
  }
});

console.log('\n--- B. 日记库（§二-D / §三-4）---');

await test('B.1 日记 CSV 一个媒体字段都没有', () => {
  const csv = buildNotionCsv('note', [NOTE]);
  const names = notionSchemaOf('note').exportable.map((f) => f.name);
  for (const banned of DIARY_BANNED_FIELD_IDS) {
    const label = notionSchemaOf('book').fields.find((f) => f.id === banned)?.name;
    assert.ok(!names.includes(banned), `列里出现了媒体字段 id ${banned}`);
    if (label) assert.ok(!csv.columns.includes(label), `列里出现了媒体字段名 ${label}`);
  }
  assert.deepEqual(
    csv.columns,
    // 顺序即"核心字段在前"（§五-4），正文摘要紧跟元数据，技术列压轴（§五-5）
    ['标题', '发布时间', '豆瓣原文链接', '标签', '图片链接', '视频链接', '关联条目', '正文摘要', '条目ID', '抓取状态', '抓取错误'],
  );
});

await test('B.2 正文不进 CSV 属性，而是每篇一个 .md（长文不被截断）', () => {
  const csv = buildNotionCsv('note', [NOTE]);
  assert.ok(!csv.columns.includes('正文'), '正文若进了属性，长日记会被 Notion 静默截断');
  assert.ok(csv.columns.includes('正文摘要'), '但也不能什么都读不到：给出明确标注的摘要列');
  const shortRow = parseCsv(csv.content)[1][csv.columns.indexOf('正文摘要')];
  assert.equal(shortRow, NOTE.bodyMarkdown.replace(/\n{3,}/g, '\n\n').trim(), '不超上限时摘要列就是全文（不硬截）');
  const long = { ...NOTE, subjectId: '9001', bodyMarkdown: '很长的正文。'.repeat(2000) };
  const longCsv = buildNotionCsv('note', [long]);
  const longCell = parseCsv(longCsv.content)[1][longCsv.columns.indexOf('正文摘要')];
  // 截断必须**说出来**并指路，否则用户只知道"少了字"（§三-3/4）
  assert.match(longCell, /…已截断/);
  assert.match(longCell, /豆瓣日记\//);
  const files = buildDiaryPageFiles([long], { version: '2.5.0' });
  assert.equal(files.length, 1);
  assert.ok(files[0].content.includes('很长的正文。'.repeat(2000)), '正文必须完整保留');
  assert.ok(files[0].content.length > NOTION_TEXT_PROPERTY_LIMIT, '长度本身就该超过属性上限，正好证明必须走页面');
  assert.match(files[0].content, /^---\n/);
  assert.match(files[0].content, /published_at: "2023-05-06"/);
  assert.match(files[0].content, /# 在山中的三天/);
});

await test('B.3 一篇日记一个文件，文件名带条目 ID 且可核对', () => {
  const files = buildDiaryPageFiles([NOTE, { ...NOTE, subjectId: '2002', title: '另一篇' }]);
  assert.equal(files.length, 2);
  assert.ok(files.every((f) => /^豆瓣日记\/.+\.md$/.test(f.fileName)));
  assert.ok(files.some((f) => f.fileName.includes('2001')));
  assert.ok(files.some((f) => f.fileName.includes('2002')));
});

await test('B.4 发布时间是唯一日期列，且取的是豆瓣原始时间', () => {
  const csv = buildNotionCsv('note', [NOTE]);
  assert.ok(csv.columns.includes('发布时间'));
  assert.ok(!csv.columns.some((c) => /标记|导入|导出时间/.test(c)), JSON.stringify(csv.columns));
  const row = cellsOf(csv.content)[1];
  assert.equal(row[csv.columns.indexOf('发布时间')], '2023-05-06T00:00:00.000Z');
});

await test('B.5 既无正文也无其它内容的条目不产页；只有转发/图片的仍要成页', () => {
  // 前半：真正什么都没有的条目不给 Notion 造空页
  assert.deepEqual(buildDiaryPageFiles([{ ...NOTE, bodyMarkdown: '   ', images: [], embeddedLinks: [] }]), []);
  // 后半（§三-3「不得为了清理而丢失内容」）：没有文字但有转发/图片的广播必须有页面，
  // 否则 11 条广播只交付 9 个文件，用户看到的就是"少了两条"。
  const onlyMedia = { ...NOTE, subjectId: '2002', bodyMarkdown: '', images: [{ url: 'https://img/x.jpg' }] };
  const files = buildDiaryPageFiles([onlyMedia]);
  assert.equal(files.length, 1, '有图片就该成页');
  assert.match(files[0].content, /本条没有文字内容/);
  const bc = buildDiaryPageFiles([{ media: 'broadcast', broadcastId: 'b7', activityLabel: '推荐网页', bodyMarkdown: '', repost: { author: '友邻甲', text: '原文' } }], { dir: '豆瓣广播' });
  assert.equal(bc.length, 1);
  assert.match(bc[0].fileName, /^豆瓣广播\//, `广播页面必须在广播目录：${bc[0].fileName}`);
});

console.log('\n--- C. 技术列与视图配置（§五-5）---');

await test('C.1 技术列排在最后，浏览视图配置里不出现', () => {
  const csv = buildNotionCsv('book', [BOOK_FULL]);
  assert.deepEqual(csv.columns.slice(-3), ['条目ID', '抓取状态', '抓取错误']);
  const cfg = buildNotionViewConfig('book');
  const browse = cfg.views.find((v) => v.name === '全部书籍');
  assert.ok(!browse.visibleProperties.some((p) => /抓取|条目ID/.test(p)), JSON.stringify(browse.visibleProperties));
  assert.ok(browse.hiddenProperties.includes('抓取状态'), '抓取状态必须在隐藏清单里');
  assert.ok(cfg.views.some((v) => v.technical && v.visibleProperties.includes('抓取状态')));
});

await test('C.2 Gallery 视图绑封面，想读/想看/想听视图带筛选', () => {
  const book = buildNotionViewConfig('book');
  const gallery = book.views.find((v) => v.type === 'gallery');
  assert.equal(gallery.coverProperty, '封面');
  const want = book.views.find((v) => v.name === '想读');
  assert.deepEqual(want.filter, { property: '阅读状态', equals: '想读' });
  const movie = buildNotionViewConfig('movie');
  assert.deepEqual(movie.views.find((v) => v.name === '想看').filter, { property: '观看状态', equals: '想看' });
  const music = buildNotionViewConfig('music');
  assert.deepEqual(music.views.find((v) => v.name === '想听').filter, { property: '收听状态', equals: '想听' });
});

await test('C.3 视图不引用不存在的列（Notion 会静默忽略，等于视图空掉）', () => {
  for (const media of Object.keys(NOTION_SCHEMAS)) {
    const cfg = buildNotionViewConfig(media);
    const available = new Set([...cfg.views.flatMap((v) => [...v.visibleProperties, ...v.hiddenProperties])]);
    for (const view of cfg.views) {
      for (const p of view.visibleProperties) assert.ok(available.has(p), `${media}·${view.name} 引用未知列 ${p}`);
      if (view.coverProperty) assert.ok(available.has(view.coverProperty), `${media} 封面列 ${view.coverProperty} 不存在`);
    }
  }
});

await test('C.4 hideTechnical 可以彻底不出技术列（给只想看内容的用户）', () => {
  const csv = buildNotionCsv('book', [BOOK_FULL], { hideTechnical: true });
  assert.ok(!csv.columns.some((c) => /条目ID|抓取/.test(c)), JSON.stringify(csv.columns));
});

console.log('\n--- D. 类型正确性与迁移报告 ---');

await test('D.1 数字列是真数字，抓不到时留空而不是 0', () => {
  assert.equal(toNumberOrEmpty('9.4'), 9.4);
  assert.equal(toNumberOrEmpty('5 星'), 5);
  assert.equal(toNumberOrEmpty(''), '');
  assert.equal(toNumberOrEmpty('暂无'), '');
  assert.equal(toNumberOrEmpty(0), 0, '用户真打了 0 分要保留，不能被当成空');
  const csv = buildNotionCsv('book', [{ ...BOOK_FULL, doubanRating: '', myRating: '' }]);
  const row = cellsOf(csv.content)[1];
  assert.equal(row[csv.columns.indexOf('豆瓣评分')], '');
  assert.equal(row[csv.columns.indexOf('我的评分')], '');
});

// 第 12 轮：这一组断言原来**是按旧缺陷写的**（期望裸日期 2023-05-06）。改的理由有真机证据：
// 用户导入的 Notion 书籍表里 标记日期 属性类型是 Date、343 行却全部 `date: null`
// （Notion API 直读），而 CSV 侧该列 343/343 有值 —— 即"裸日期建得出 Date 属性、却装不进值"。
// Notion 自己导出 CSV 写的就是 `2023-01-15T00:00:00.000Z`，所以我们改成与它的往返格式一致。
// 这是可核对的依据，不等于"已证明 Notion 认这个格式"：真机导入回读仍要做（见 §4 待办）。
await test('D.2 日期归一成 Notion Date 认得的形状（中文/斜杠年月也吃）', () => {
  assert.equal(toIsoDateOrEmpty('2023-05-06 12:34'), '2023-05-06T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2012年8月'), '2012-08-01T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('1995-07-19(法国)'), '1995-07-19T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2011/3/18'), '2011-03-18T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2020.1.5'), '2020-01-05T00:00:00.000Z');
  // 只到年份的不进 Date 列：Notion 没有"仅年份"粒度，补 01-01 等于造一个精确到日的假日期，
  // 而年份本来就在 出版年份 / 年份 列里，不必两写。
  assert.equal(toIsoDateOrEmpty('2001'), '');
  assert.equal(toIsoDateOrEmpty('待出版'), '');
  assert.equal(toIsoDateOrEmpty(''), '');
  assert.equal(toIsoDateOrEmpty('2011-13-05'), '', '越界月份不许写成假日期');
  assert.equal(toIsoDateOrEmpty('9787544253283'), '', 'ISBN 不许被当成日期');
});

await test('D.2b 完整日期不许静默变空（真机那个缺陷的反面：宁可少一列也不能整列丢值）', () => {
  ['2017-11-16', '2017/11/16', '2017年11月16日', '2017-11-16 08:30',
   '2017.11.16', '2017-11-16(中国大陆)', ' 2017-11-16 '].forEach((v) => assert.ok(
    /^\d{4}-\d{2}-\d{2}T00:00:00\.000Z$/.test(toIsoDateOrEmpty(v)),
    `完整日期被丢成空：${JSON.stringify(v)} → ${JSON.stringify(toIsoDateOrEmpty(v))}`
  ));
});

await test('D.2c Obsidian 的 frontmatter 保持原样精度（Notion 改形状时不许顺手改它）', () => {
  assert.equal(toPlainDateOrEmpty('2023-05-06 12:34'), '2023-05-06');
  assert.equal(toPlainDateOrEmpty('2012年8月'), '2012-08');
  assert.equal(toPlainDateOrEmpty('2001'), '2001');
  assert.equal(toPlainDateOrEmpty('待出版'), '');
});

await test('D.3 非 http 链接不进 URL 列（否则 Notion 存成坏链接属性）', () => {
  const value = normalizeNotionValue({ id: 'cover', name: '封面', type: 'url' }, { cover: 'javascript:void(0)' });
  assert.equal(value, '');
  assert.equal(normalizeNotionValue({ id: 'link', name: '豆瓣链接', type: 'url' }, { link: 'https://book.douban.com/subject/1/' }), 'https://book.douban.com/subject/1/');
});

await test('D.4 差异报告先给方案再动库：映射表、数据量、拿不到的字段、导入顺序都在', () => {
  const md = buildNotionDiffReport({ book: [BOOK_FULL, BOOK_LIST_ONLY], note: [NOTE] }, {});
  assert.match(md, /CSV 导入\*\*只会新建数据库\*\*/);
  assert.match(md, /列名映射/);
  assert.match(md, /豆瓣书籍/);
  assert.match(md, /任何正文被截断/);
  assert.match(md, /本次拿不到、且\*\*不会用占位值填\*\*/);
  assert.match(md, /建议导入顺序/);
  assert.match(md, /条目ID/);
  assert.match(md, /待人工核对|新建库|删旧库/);
});

await test('D.5 报告里的数据量账目与实际一致（含"仅列表页"那批）', () => {
  const md = buildNotionDiffReport({ book: [BOOK_FULL, BOOK_LIST_ONLY] }, {});
  assert.match(md, /\| 豆瓣书籍 \| 2 \| 1 \| 1 \| 0 \| 0 \|/);
});

await test('D.6 本轮没补抓时报告直接给出下一步（§七-3）', () => {
  const summary = { counts: { pending: 0, running: 0, completed: 0, failed: 0, skipped: 349, unknown: 0 }, total: 349, attempted: 0, successRate: null, listOnly: 349 };
  const md = buildNotionDiffReport({ book: [BOOK_LIST_ONLY] }, { summary });
  assert.match(md, /本轮抓取账目/);
  assert.match(md, /补全书影音详情页/);
});

console.log('\n--- E. 自检与选择生效 ---');

await test('E.1a 交付自检拦住重名文件（createZip 会直接抛错，等于整包失败）', () => {
  assert.throws(
    () => assertNotionBundleIntegrity({ files: [{ fileName: '豆瓣书籍.csv', content: '' }, { fileName: '豆瓣书籍.csv', content: '' }], medias: [] }),
    /重名文件/,
  );
});

await test('E.1b 交付自检拦住双语表头回潮（把列名改回 "标题 / Name" 就该变红）', () => {
  const schema = NOTION_SCHEMAS.book;
  const original = schema.fields[0].name;
  schema.fields[0].name = '标题 / Name';
  try {
    const bundle = { files: [{ fileName: '豆瓣书籍.csv', content: 'x' }], medias: ['book'] };
    assert.throws(() => assertNotionBundleIntegrity(bundle), /双语表头/);
  } finally {
    schema.fields[0].name = original;
  }
  // 恢复后必须重新通过，证明守卫看的是当前状态而不是缓存
  assert.equal(assertNotionBundleIntegrity({ files: [{ fileName: '豆瓣书籍.csv', content: 'x' }], medias: ['book'] }), true);
});

await test('E.1c 交付自检拦住同库重复列名（Notion 会把第二列静默改名）', () => {
  const schema = NOTION_SCHEMAS.music;
  const original = schema.fields[2].name;
  schema.fields[2].name = schema.fields[1].name;
  let err = null;
  try {
    assertNotionBundleIntegrity({ files: [{ fileName: '豆瓣音乐.csv', content: 'x' }], medias: ['music'] });
  } catch (e) {
    err = e;
  } finally {
    schema.fields[2].name = original;
  }
  assert.ok(err, '重复列名必须被拦住');
  assert.match(err.message, /列名重复/);
});

await test('E.1d 交付自检拦住日记库混入媒体字段', () => {
  const schema = NOTION_SCHEMAS.note;
  // 只改 fields：exportable 是 notionSchemaOf() 现算的派生视图（避免两份真源漂移）
  schema.fields.push({ name: '豆瓣评分', id: 'doubanRating', type: 'number' });
  let err = null;
  try {
    assertNotionBundleIntegrity({ files: [{ fileName: '豆瓣日记.csv', content: 'x' }], medias: ['note'] });
  } catch (e) {
    err = e;
  } finally {
    schema.fields.pop();
  }
  assert.ok(err, '日记混入媒体字段必须被拦住');
  assert.match(err.message, /媒体字段/);
});

await test('E.2 方案里取消勾选的字段不进 CSV（自定义仍是硬要求）', () => {
  const fields = new Set(['title', 'status', 'link', 'myRating', 'markedAt', 'subjectId', 'fetchStatus', 'fetchError']);
  const csv = buildNotionCsv('book', [BOOK_FULL], { selectedFields: fields });
  assert.ok(!csv.columns.includes('ISBN'));
  assert.ok(csv.columns.includes('我的评分'));
});

await test('E.3 空库不产出 CSV，也不报错（用户只勾了日记时不该出现空的书库）', () => {
  const bundle = buildNotionBundle({ book: [], note: [NOTE] });
  assert.ok(!bundle.files.some((f) => f.fileName === '豆瓣书籍.csv'));
  assert.ok(bundle.files.some((f) => f.fileName === '豆瓣日记.csv'));
  assert.equal(bundle.medias.length, 1);
});

await test('E.4 同一批条目重复生成结果一致（幂等，§七-3 可重复执行）', () => {
  const a = buildNotionCsv('book', [BOOK_FULL, BOOK_LIST_ONLY]).content;
  const b = buildNotionCsv('book', [BOOK_FULL, BOOK_LIST_ONLY]).content;
  assert.equal(a, b);
});

console.log('\n--- F. 真实日历校验与精度（第 13 轮）---');

await test('F.1 不存在的日期不许进 Notion 的 Date 属性（补成 01 日是造第二个假日期）', () => {
  ['2024-02-31', '2023-02-29', '2024-04-31', '2024-06-31', '2024-00-10', '2024-1-32', '2024-13-01']
    .forEach((v) => assert.equal(toIsoDateOrEmpty(v), '', `非法日期被写进了 Notion：${v}`));
});

await test('F.2 闰年规则正确（4 年一闰、百年不闰、四百年再闰）', () => {
  assert.equal(toIsoDateOrEmpty('2024-02-29'), '2024-02-29T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2020-02-29'), '2020-02-29T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2000-02-29'), '2000-02-29T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('1900-02-29'), '', '1900 不是闰年');
  assert.equal(toIsoDateOrEmpty('2100-02-29'), '', '2100 不是闰年');
  assert.equal(toIsoDateOrEmpty('2023-02-28'), '2023-02-28T00:00:00.000Z');
  assert.equal(isLeapYear(2024) && !isLeapYear(1900) && isLeapYear(2000), true);
  assert.equal(daysInMonth(2024, 2), 29);
  assert.equal(daysInMonth(2023, 2), 28);
  assert.equal(daysInMonth(2024, 4), 30);
  assert.equal(daysInMonth(2024, 12), 31);
});

await test('F.3 长数字里的四位片段不许被当成"年"（带连字符的 ISBN 会被解析成公元 4258 年）', () => {
  assert.equal(toIsoDateOrEmpty('978-7-02-004258-1'), '', 'ISBN 被当成日期：' + toIsoDateOrEmpty('978-7-02-004258-1'));
  assert.equal(toIsoDateOrEmpty('12345-6-7'), '');
  assert.equal(toIsoDateOrEmpty('9787544253283'), '');
  assert.equal(toIsoDateOrEmpty('ISSN 1000-0054'), '');
  assert.equal(toIsoDateOrEmpty('第2011期'), '');
});

await test('F.4 年份区间守卫（1000~2100）', () => {
  assert.equal(toIsoDateOrEmpty('0001-01-01'), '');
  assert.equal(toIsoDateOrEmpty('3025-05-05'), '');
  assert.equal(toIsoDateOrEmpty('1500-01-01'), '1500-01-01T00:00:00.000Z', '古籍初版日期要留得住');
});

await test('F.5 一格多个日期时取"最精确、最靠左"的那个', () => {
  assert.equal(toIsoDateOrEmpty('2010-09-10(威尼斯电影节)\n2011-03-18(中国大陆)'),
    '2010-09-10T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty('2011-03 与 2011-06-20'), '2011-06-20T00:00:00.000Z',
    '先出现只到月的串时，不许放弃后面精确到日的那个');
  assert.equal(toIsoDateOrEmpty('2023-02-30 应为 2023-03-01'), '2023-03-01T00:00:00.000Z',
    '前面那个日期不存在时应该继续往后找');
});

await test('F.6 精度补全是显式的（precision / dayRejected 可查，不是隐式行为）', () => {
  assert.deepEqual(extractCalendarDate('2011-03'),
    { year: 2011, month: 3, day: null, precision: 'month', dayRejected: false });
  assert.deepEqual(extractCalendarDate('2024-02-31'),
    { year: 2024, month: 2, day: null, precision: 'month', dayRejected: true });
  assert.deepEqual(extractCalendarDate('2011-03-18'),
    { year: 2011, month: 3, day: 18, precision: 'day', dayRejected: false });
  assert.deepEqual(extractCalendarDate('2017'),
    { year: 2017, month: null, day: null, precision: 'year', dayRejected: false });
  assert.equal(extractCalendarDate('待出版'), null);
  assert.equal(extractCalendarDate(''), null);
});

await test('F.7 输出的非空值必须是能被解析回同一个年月的合法 UTC 时刻（防形状漂移）', () => {
  const samples = ['2011-03-18', '2011/3/18', '2011年3月18日', '1995-07-19(法国)', '2011-03', '2024-02-29'];
  samples.forEach((v) => {
    const iso = toIsoDateOrEmpty(v);
    assert.ok(iso, `样本不该变空：${v}`);
    const t = Date.parse(iso);
    assert.ok(!Number.isNaN(t), `Date.parse 不认我们的输出：${iso}`);
    const d = new Date(t);
    const p = extractCalendarDate(v);
    assert.equal(d.getUTCFullYear(), p.year);
    assert.equal(d.getUTCMonth() + 1, p.month);
    assert.equal(d.getUTCDate(), p.day || 1, 'UTC 读回的日子必须与我们的补全一致（不能有 8 小时偏移）');
  });
});

await test('F.8 Obsidian 侧不回归：合法日期的归一结果与第 12 轮完全一致', () => {
  // 这一条是"不许因为修 Notion 而把 Markdown 那边改坏"的直接防线
  assert.equal(toPlainDateOrEmpty('2023-05-06 12:34'), '2023-05-06');
  assert.equal(toPlainDateOrEmpty('2012年8月'), '2012-08');
  assert.equal(toPlainDateOrEmpty('1995-07-19(法国)'), '1995-07-19');
  assert.equal(toPlainDateOrEmpty('2001'), '2001');
  assert.equal(toPlainDateOrEmpty('2011-03-18'), '2011-03-18');
});

await test('F.9 Obsidian 侧口径：形状合法就照录（不把有值的一格变空），认不出的一律交空', () => {
  // 日子不存在但形状合法 → Markdown 侧原样留着（用户看得见也能改），Notion 侧才否决
  assert.equal(toPlainDateOrEmpty('2024-02-31'), '2024-02-31');
  assert.equal(toIsoDateOrEmpty('2024-02-31'), '', '同一个值在 Notion 侧必须留空');
  // 收紧的那一类：旧实现会从 ISBN 里掐四位当"年-月"，那是造值
  assert.equal(toPlainDateOrEmpty('2024-13-01'), '2024', '月份越界时保住年份，不把有值的一格变空');
  assert.equal(toIsoDateOrEmpty('2024-13-01'), '', '同一个值在 Notion 侧仍然留空');
  assert.equal(toPlainDateOrEmpty('978-7-02-004258-1'), '', 'ISBN 不许再被写成 4258-01');
  assert.equal(toPlainDateOrEmpty('待出版'), '');
  assert.equal(toPlainDateOrEmpty(''), '');
});

await test('F.10 走真实列：markedAt 非法时该列为空，其余列不受牵连', () => {
  const bad = buildNotionCsv('book', [{ ...BOOK_FULL, markedAt: '2024-02-31' }]);
  const header = bad.content.split('\r\n')[0];
  const idx = bad.columns.indexOf('标记日期');
  const row = bad.content.split('\r\n')[1];
  const cells = row.match(/"[^"]*"/g);
  assert.equal(cells[idx].replace(/^"|"$/g, ''), '', `非法日期被写进 CSV 列：${row.slice(0, 80)}`);
  // 同一行的其它列照常（标题、链接、状态）
  assert.ok(row.includes('活着'), '不该因为一个日期非法就丢掉整行：' + row.slice(0, 120));
  assert.ok(header.includes('标记日期'));
});

await test('F.11 Issue #39 回归：Notion CSV 将数组/JSON 数组转为纯文本逗号分隔、拆分多艺术家并过滤流派年份', () => {
  const musicItems = [
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '26973671',
      title: 'Darkness - Darkness 浅川マキ作品集',
      status: '听过',
      creators: ['越美晴 Miharu Koshi,細野晴臣 Haruomi Hosono'],
      genre: ['2001', '摇滚', '1977'],
      link: 'https://music.douban.com/subject/26973671/',
    },
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '6871598',
      title: 'INU - メシ喰うな',
      status: '听过',
      creators: '["坂本慎太郎"]',
      genre: '["1987"]',
      link: 'https://music.douban.com/subject/6871598/',
    },
  ];
  const csv = buildNotionCsv('music', musicItems);
  const lines = csv.content.replace(/^\uFEFF/, '').trim().split('\r\n');
  const parseRow = (line) => line.match(/"(?:[^"]|"")*"/g).map((c) => c.slice(1, -1).replace(/""/g, '"'));
  const artistIdx = csv.columns.indexOf('艺术家/表演者');
  const genreIdx = csv.columns.indexOf('流派');
  const row1 = parseRow(lines[1]);
  const row2 = parseRow(lines[2]);
  assert.equal(row1[artistIdx], '越美晴 Miharu Koshi, 細野晴臣 Haruomi Hosono');
  assert.equal(row1[genreIdx], '摇滚');
  assert.equal(row2[artistIdx], '坂本慎太郎');
  assert.equal(row2[genreIdx], '');
  assert.ok(!csv.content.includes('["'), 'Notion CSV 不得输出 JSON 数组方括号');
  assert.ok(!csv.content.includes('\ufffd'));
});

await test('F.12 Issue #39 第二轮：upgradeDoubanCoverUrl 与 Notion CSV 可选 coverQuality 封面分辨率升级', () => {
  assert.equal(
    upgradeDoubanCoverUrl('https://img3.doubanio.com/view/subject/s/public/s123.jpg', 'l'),
    'https://img3.doubanio.com/view/subject/l/public/s123.jpg'
  );
  assert.equal(
    upgradeDoubanCoverUrl('https://img9.doubanio.com/view/subject/s/public/s999.jpg', 'm'),
    'https://img9.doubanio.com/view/subject/m/public/s999.jpg'
  );
  assert.equal(
    upgradeDoubanCoverUrl('https://img3.doubanio.com/view/subject/s/public/s123.jpg', 'original'),
    'https://img3.doubanio.com/view/subject/s/public/s123.jpg'
  );
  assert.equal(
    upgradeDoubanCoverUrl('https://example.com/view/subject/s/public/a.jpg', 'l'),
    'https://example.com/view/subject/s/public/a.jpg',
    '非豆瓣域名不应被改写'
  );

  const item = {
    media: 'music',
    mediaType: 'music',
    subjectId: '26973671',
    title: '浅川マキ',
    status: '听过',
    cover: 'https://img3.doubanio.com/view/subject/s/public/s123.jpg',
    link: 'https://music.douban.com/subject/26973671/',
  };
  const csvDefault = buildNotionCsv('music', [item]);
  assert.ok(csvDefault.content.includes('/view/subject/s/public/s123.jpg'), '默认保持原始封面 URL');
  const csvLarge = buildNotionCsv('music', [item], { coverQuality: 'l' });
  assert.ok(csvLarge.content.includes('/view/subject/l/public/s123.jpg'), '指定 coverQuality=l 应升级封面为大图');
});

console.log(`\n===== Notion 交付层测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed > 0) process.exitCode = 1;
