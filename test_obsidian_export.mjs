// ============================================================
// Obsidian 渲染层测试（REPORT.md §9 第 9 条：书影音导出到 Obsidian "格式丑"）
//
// 用户实测现象（698 条书影音全在 1 个 .md 里，装了 Bases/Dataview/Properties 仍然看不到表格）
// 的根因是**导出结构**，不是插件缺失，所以这里守的是结构契约：
//   A. 一个条目 = 一个 .md（可被 Bases 当成一行）+ 每类型一个 .base
//   B. 用户点名的冗余不复发：抓取状态/pending、每行重复的来源行、空字段
//   C. 可读性：评分变星级、简评不再被反斜杠淹没、frontmatter 是真 YAML
//   D. 自定义化：profile 勾了哪些字段，Obsidian 里就只出现哪些字段
//   E. 交付：zip 里 .base 与 README 齐备，来源声明整包只说一次
//
// .base 只允许出现官方文档（obsidian-help/en/Bases/"Bases syntax.md"）列出的键，
// 这条用白名单断言钉住 —— 文档没写的键（例如 sort）在不同版本里可能让整份 base 解析失败。
// ============================================================

import assert from 'node:assert/strict';
import * as YAML from 'yaml';
import {
  buildObsidianMd,
  buildMarkdownBundle,
  createDownloads,
  EXPORT_FORMATS,
} from './src/export-builder.mjs';
import { FIELD_SCHEMA } from './src/export-pure.mjs';
import {
  escapeObsidianInline,
  renderStarRating,
  toNumberOrNull,
  toListOrNull,
  obsidianSafeFileBase,
  buildSubjectObsidianFile,
  OBSIDIAN_ROOT_FOLDER,
} from './src/obsidian-builder.mjs';
import { parseZip, zipEntryText } from './src/zip-builder.mjs';

let passed = 0;
let failed = 0;
const results = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    results.push(`  ✗ ${name}: ${err && err.message}`);
  }
}

const ALL_FIELDS = new Set(FIELD_SCHEMA.map((f) => f.id));

const BOOK = {
  media: 'book',
  mediaType: 'book',
  subjectId: '30284524',
  title: '白夜行',
  status: '已读',
  creators: '东野圭吾',
  doubanRating: '8.6',
  myRating: '5',
  markedAt: '2011-05-08',
  publisherOrStudio: '南海出版公司',
  year: '2011',
  identifier: '9787544248778',
  // 用户真实样本：以 "- " 开头、带中文括号与感叹号，旧转义器会把它写成 \- 寒江独钓\(...
  comment: '- 一口气读完（非常精彩）! 东野圭吾*[神作]*_巅峰_',
  summary: '《白夜行》是东野圭吾于 2003 年创作的长篇小说，1973 年 11 月 1 日，大阪一栋废弃建筑被发现...',
  cover: 'https://img3.doubanio.com/view/subject/s/public/s3412345.jpg',
  link: 'https://book.douban.com/subject/30284524/',
  // 列表页条目在补详情之前就是这个中间态 —— 用户点名的 "抓取状态：pending" 就是从这儿冒出来的
  fetchStatus: 'pending',
  rawInfo: { book: { pub: '南海出版公司' } },
};

const MOVIE = {
  media: 'movie',
  mediaType: 'movie',
  subjectId: '1292052',
  title: '肖申克的救赎',
  status: '看过',
  creators: '弗兰克·德拉邦特',
  doubanRating: '9.7',
  myRating: '5',
  year: '1994',
  countryOrRegion: '美国',
  genre: '剧情/犯罪',
  markedAt: '2019-03-01',
  comment: '',
  summary: '一场跨越二十年的自救。',
  link: 'https://movie.douban.com/subject/1292052/',
  fetchStatus: 'pending',
};

const MUSIC = {
  media: 'music',
  mediaType: 'music',
  subjectId: '26396424',
  title: '范特西',
  status: '已听',
  creators: '周杰伦',
  doubanRating: '9.3',
  myRating: '4',
  dateText: '2001-09-01',
  genre: '流行',
  link: 'https://music.douban.com/subject/26396424/',
  fetchStatus: 'ok',
};

// 标题重名（同名书、同名专辑很常见）：createZip 对重名是抛错的，必须去重
const BOOK_DUP = { media: 'book', subjectId: '99999999', title: '白夜行', status: '想读', creators: '佚名' };

const NOTE = {
  media: 'note',
  mediaType: 'note',
  subjectId: '2001',
  title: '周末读了点书',
  link: 'https://book.douban.com/review/2001/',
  publishedAt: '2024-01-02 10:00',
  author: '我',
  tags: ['读书'],
  bodyMarkdown: '第一段（非常精彩）—— 有 - 号开头与 # 井号。\n\n- 列表项',
  fetchStatus: 'pending',
};

const filesOf = (items, fields) => buildObsidianMd(items, { fields, now: '2026-12-16T00:00:00.000Z' });
const byName = (files, needle) => files.filter((f) => f.fileName.includes(needle));
const frontmatterOf = (content) => {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(content);
  assert.ok(m, '文件应以 YAML frontmatter 开头');
  return YAML.parse(m[1]);
};

console.log('\n===== Obsidian 导出格式测试 =====');

// ============================================================
// A. 结构：一个条目一个文件 + 每类型一个 .base
// ============================================================
console.log('\n--- A. 结构：条目独立成篇 + .base 视图 ---');

await test('A.1 书影音按类型分目录，一条一个 .md（不再合并成一个巨大文件）', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC, NOTE]);
  const md = files.filter((f) => f.fileName.endsWith('.md'));
  assert.ok(md.some((f) => f.fileName === `${OBSIDIAN_ROOT_FOLDER}/书/白夜行.md`), JSON.stringify(md.map((f) => f.fileName)));
  assert.ok(md.some((f) => f.fileName === `${OBSIDIAN_ROOT_FOLDER}/影/肖申克的救赎.md`));
  assert.ok(md.some((f) => f.fileName === `${OBSIDIAN_ROOT_FOLDER}/音/范特西.md`));
  assert.ok(md.some((f) => f.fileName === '周末读了点书-2001.md'), '日记仍走原有命名');
});

await test('A.2 不再产出 douban-other-*.obsidian.md 合并文件', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC]);
  assert.equal(files.filter((f) => f.fileName.startsWith('douban-other')).length, 0);
});

await test('A.3 每种类型产出一个 .base，且是合法 YAML', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC, NOTE]);
  const bases = files.filter((f) => f.fileName.endsWith('.base'));
  assert.equal(bases.length, 3, JSON.stringify(bases.map((f) => f.fileName)));
  bases.forEach((b) => {
    assert.ok(b.fileName.startsWith(`${OBSIDIAN_ROOT_FOLDER}/`), '.base 应与条目同目录');
    const parsed = YAML.parse(b.content);
    assert.ok(parsed && parsed.views && parsed.views.length >= 1, `${b.fileName} 应至少有一个视图`);
    assert.equal(parsed.filters.and.length, 1, '筛选条件应只有一条 media_type 判定');
    const type = /media_type == "(\w+)"/.exec(parsed.filters.and[0]);
    assert.ok(type, parsed.filters.and[0]);
    assert.ok(b.fileName.includes(type[1] === 'book' ? '书籍' : type[1] === 'movie' ? '影视' : '音乐'), `${b.fileName} 与 ${type[1]} 对不上`);
  });
});

await test('A.4 .base 只用官方文档列出的键（文档没写的键一律不写）', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC]);
  const TOP = new Set(['filters', 'formulas', 'properties', 'summaries', 'views']);
  const VIEW = new Set(['type', 'name', 'limit', 'groupBy', 'groupOrder', 'filters', 'order', 'summaries', 'image']);
  const LAYOUTS = new Set(['table', 'cards', 'list', 'kanban', 'map']);
  files.filter((f) => f.fileName.endsWith('.base')).forEach((f) => {
    const parsed = YAML.parse(f.content);
    Object.keys(parsed).forEach((k) => assert.ok(TOP.has(k), `${f.fileName} 出现未文档化的顶层键 ${k}`));
    (parsed.views || []).forEach((v) => {
      Object.keys(v).forEach((k) => assert.ok(VIEW.has(k), `${f.fileName} 视图出现未文档化的键 ${k}`));
      assert.ok(LAYOUTS.has(v.type), `未知布局 ${v.type}`);
      if (v.groupBy) {
        assert.deepEqual(Object.keys(v.groupBy).sort(), ['direction', 'property']);
      }
    });
  });
});

await test('A.5 同名条目文件名去重，不会互相覆盖', () => {
  const files = filesOf([BOOK, BOOK_DUP]);
  const names = files.map((f) => f.fileName);
  assert.equal(new Set(names).size, names.length, JSON.stringify(names));
  const second = files.find((f) => f.fileName.includes('99999999'));
  assert.ok(second, '重名条目应带 ID 后缀');
});

await test('A.6 Obsidian 非法文件名字符（# ^ [ ] |）被清掉', () => {
  const files = filesOf([{ media: 'book', subjectId: '1', title: 'a#b[c]^d|e' }]);
  const md = files.find((f) => f.fileName.endsWith('.md'));
  assert.ok(!/[#^[\]|]/.test(md.fileName), md.fileName);
  assert.equal(obsidianSafeFileBase('x[y]#z^w|v', 'fb'), 'x y z w v');
});

// ============================================================
// B. 冗余：用户点名的每行重复信息
// ============================================================
console.log('\n--- B. 冗余信息清零 ---');

await test('B.1 正文里不再出现"抓取状态/pending/抓取错误"（失败才提示，且用 callout）', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC, NOTE]);
  files.forEach((f) => {
    assert.ok(!/抓取状态/.test(f.content), `${f.fileName} 仍有抓取状态`);
    assert.ok(!/pending/.test(f.content), `${f.fileName} 仍有 pending`);
  });
  const failed = filesOf([{ media: 'book', subjectId: '7', title: '抓不到的书', fetchStatus: 'failed', fetchError: '该条目已被删除' }]);
  const md = failed.find((f) => f.fileName.endsWith('.md'));
  assert.ok(md.content.includes('[!warning]'), '抓取失败要显眼但只出现一次');
  assert.ok(md.content.includes('该条目已被删除'));
});

await test('B.2 "来源：…导出工具…"整页归零，每文件溯源行恰好一条', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC, NOTE]);
  files.filter((f) => f.fileName.endsWith('.md')).forEach((f) => {
    assert.ok(!/来源：豆瓣/.test(f.content), `${f.fileName} 仍有来源行`);
    assert.ok(!/导出工具：douban/.test(f.content), `${f.fileName} 仍有导出工具行`);
    const traces = (f.content.match(/^📖 /gm) || []).length;
    assert.equal(traces, 1, `${f.fileName} 溯源行应恰好 1 条，实际 ${traces}`);
  });
});

await test('B.3 导出工具/导出时间在 YAML 里各出现一次（机器可查、阅读不干扰）', () => {
  const files = filesOf([BOOK]);
  const md = files.find((f) => f.fileName.endsWith('.md'));
  const fm = frontmatterOf(md.content);
  assert.equal(fm.export_source, 'douban-books-movies-music-exporter');
  assert.ok(fm.export_time);
  assert.equal((md.content.match(/export_source:/g) || []).length, 1);
  assert.equal((md.content.match(/douban-books-movies-music-exporter/g) || []).length, 1, '整篇文件只该出现一次工具名');
});

await test('B.4 空字段不打印（旧实现无条件输出"创作者："空行）', () => {
  const files = filesOf([{ media: 'movie', subjectId: '55', title: '没有元数据的片子', link: 'https://movie.douban.com/subject/55/' }]);
  const md = files.find((f) => f.fileName.endsWith('.md'));
  assert.ok(!/创作者：\s*$/m.test(md.content), md.content);
  assert.ok(!/标记状态：/.test(md.content));
  const fm = frontmatterOf(md.content);
  assert.equal(fm.status, undefined, '空值不应写进 YAML');
});

// ============================================================
// C. 可读性
// ============================================================
console.log('\n--- C. 可读性 ---');

await test('C.1 星级评分：我的评分 5 → ★★★★★，豆瓣 8.6/10', () => {
  const md = filesOf([BOOK]).find((f) => f.fileName.endsWith('.md'));
  assert.ok(md.content.includes('★★★★★ 5/5'), md.content);
  assert.ok(md.content.includes('8.6/10'));
  assert.ok(md.content.includes('★★★★☆'));
});

await test('C.2 renderStarRating 边界：空值/0/超界/10 分制', () => {
  assert.equal(renderStarRating(''), '');
  assert.equal(renderStarRating(0), '');
  assert.equal(renderStarRating('4'), '★★★★☆');
  assert.equal(renderStarRating('3.6'), '★★★★☆');
  assert.equal(renderStarRating('9.7', { scale: 10 }), '★★★★★');
  assert.equal(renderStarRating('1', { scale: 10 }), '★☆☆☆☆');
  assert.equal(renderStarRating('99'), '★★★★★');
});

await test('C.3 frontmatter 是真 YAML：类型正确（数字/数组/字符串）', () => {
  const md = filesOf([BOOK, MOVIE]).find((f) => f.fileName === `${OBSIDIAN_ROOT_FOLDER}/书/白夜行.md`);
  const fm = frontmatterOf(md.content);
  assert.equal(fm.title, '白夜行');
  assert.equal(fm.media_type, 'book');
  assert.equal(fm.douban_id, '30284524');
  assert.equal(fm.status, '已读');
  assert.equal(fm.my_rating, 5, '我的评分必须是数字，Bases 才能排序/求平均');
  assert.equal(fm.douban_rating, 8.6);
  assert.equal(fm.year, 2011);
  assert.deepEqual(fm.creators, ['东野圭吾']);
  assert.ok(Array.isArray(fm.tags) && fm.tags.includes('douban/书') && fm.tags.includes('douban/已读'), JSON.stringify(fm.tags));
  assert.equal(fm.douban_url, 'https://book.douban.com/subject/30284524/');
  const movie = frontmatterOf(filesOf([MOVIE]).find((f) => f.fileName.endsWith('肖申克的救赎.md')).content);
  assert.deepEqual(movie.genre, ['剧情', '犯罪']);
});

await test('C.4 简评不再被反斜杠淹没（旧实现：整段全是 \\- \\( \\) \\[ \\]）', () => {
  const md = filesOf([BOOK]).find((f) => f.fileName.endsWith('.md'));
  assert.ok(md.content.includes('一口气读完（非常精彩）!'), '括号与感叹号不该被转义');
  assert.ok(md.content.includes('东野圭吾'), '不该出现 \\东野圭吾\\');
  assert.ok(md.content.split('\n').filter((l) => /\\[a-z]/.test(l)).length <= 1, '整篇文件里反斜杠转义应罕见');
});

await test('C.5 escapeObsidianInline 只转义会破坏排版的字符', () => {
  // 句中（非行首）的 # 不会变成标题，因此不该被转义；行首的 # 才必须转义
  assert.equal(escapeObsidianInline('正常中文（含标点）- 以及破折号 . > #'), '正常中文（含标点）- 以及破折号 . > #');
  assert.equal(escapeObsidianInline('a[b]c'), 'a\\[b\\]c');
  assert.equal(escapeObsidianInline('a*b*c'), 'a\\*b\\*c');
  assert.equal(escapeObsidianInline('a|b'), 'a\\|b');
  assert.equal(escapeObsidianInline('<div>x</div>'), '&lt;div>x&lt;/div>');
  assert.equal(escapeObsidianInline('行首标题\n# 二级'), '行首标题\n\\# 二级');
});

await test('C.6 数值/列表归一化辅助函数', () => {
  assert.equal(toNumberOrNull('8.6'), 8.6);
  assert.equal(toNumberOrNull('8.6 分'), 8.6);
  assert.equal(toNumberOrNull(''), null);
  assert.deepEqual(toListOrNull('周杰伦/Jay'), ['周杰伦', 'Jay']);
  assert.equal(toListOrNull(''), null);
});

await test('C.7 条目正文有分层：我的记录 callout + 条目信息 + 我的简评 + 内容简介', () => {
  const md = filesOf([BOOK]).find((f) => f.fileName.endsWith('.md'));
  assert.ok(md.content.includes('> [!note] 我的记录'));
  assert.ok(md.content.includes('## 条目信息'));
  assert.ok(md.content.includes('## 我的简评'));
  assert.ok(md.content.includes('## 内容简介'));
  assert.ok(md.content.includes('![封面](https://img3.doubanio.com'), '封面应进正文');
  assert.ok(!md.content.includes('"pub"'), 'rawInfo JSON 不该再倒进 Obsidian 正文（.json 产物才是它的家）');
});

// ============================================================
// D. 自定义化：字段选择对 Obsidian 同样生效
// ============================================================
console.log('\n--- D. 字段选择生效 ---');

await test('D.1 只勾 status：正文与 YAML 里不出现未勾选字段', () => {
  const files = filesOf([BOOK], new Set(['status', 'title', 'link']));
  const md = files.find((f) => f.fileName.endsWith('.md'));
  assert.ok(md.content.includes('标记状态：已读'));
  assert.ok(!/豆瓣评分/.test(md.content), '未勾选的字段不该出现在正文');
  const fm = frontmatterOf(md.content);
  assert.equal(fm.douban_rating, undefined);
  assert.equal(fm.my_rating, undefined);
  assert.equal(fm.creators, undefined);
  assert.ok(!md.content.includes('## 我的简评'), '简评没勾就不写');
});

await test('D.2 .base 的列顺序只包含真实出现的属性', () => {
  const files = filesOf([BOOK], new Set(['status', 'title', 'link', 'markedAt']));
  const base = files.find((f) => f.fileName.endsWith('.base'));
  const parsed = YAML.parse(base.content);
  const order = parsed.views[0].order;
  assert.deepEqual(order, ['file.name', 'status', 'marked_at'], JSON.stringify(order));
  assert.ok(!order.includes('my_rating'), '整批都没有"我的评分"时不应留空列');
  assert.equal(parsed.views[0].summaries, undefined, '没有 my_rating 列时不要挂 Average 汇总');
});

await test('D.3 不传 fields（默认全字段）时列齐备', () => {
  const files = filesOf([BOOK, MOVIE]);
  const base = files.find((f) => f.fileName.endsWith('豆瓣书籍.base'));
  const order = YAML.parse(base.content).views[0].order;
  ['file.name', 'status', 'my_rating', 'douban_rating', 'creators', 'year', 'marked_at'].forEach((c) =>
    assert.ok(order.includes(c), `缺列 ${c}`)
  );
});

// ============================================================
// E. 交付：zip 打包与 README
// ============================================================
console.log('\n--- E. 交付物 ---');

await test('E.1 zip 内含条目 .md、.base 与 README.txt', () => {
  const bundle = buildMarkdownBundle(filesOf([BOOK, MOVIE, MUSIC, NOTE]), 'douban-test', {
    createdAt: '2026-12-16T00:00:00.000Z',
    noteCount: 1,
    subjectCount: 3,
    broadcastCount: 0,
  });
  assert.ok(bundle, '多篇应打包成一个 zip');
  assert.match(bundle.fileName, /\.obsidian\.zip$/);
  const parsed = parseZip(bundle.content);
  assert.deepEqual(parsed.errors, []);
  const names = parsed.entries.map((e) => e.name);
  assert.ok(names.some((n) => n.endsWith(`${OBSIDIAN_ROOT_FOLDER}/书/白夜行.md`)), names.join(','));
  assert.ok(names.some((n) => n.endsWith('.base')), '包内要有 .base 视图文件');
  const readme = zipEntryText(parsed, names.find((n) => n.endsWith('README.txt')));
  assert.ok(/Bases/.test(readme), 'README 要告诉用户 .base 就是表格');
  assert.ok(/不需要装任何插件/.test(readme), '用户已经装了插件也没用 —— 要说清零配置');
  assert.ok(/日记 1 篇/.test(readme) && /书影音条目 3 篇/.test(readme), readme);
  assert.equal((readme.match(/douban-books-movies-music-exporter/g) || []).length, 1, '来源声明整包只说一次');
});

await test('E.2 createDownloads 把 profile 字段集合交给 Obsidian 渲染层', () => {
  const out = createDownloads([BOOK, NOTE], 'mixed', 'collect', new Set(['title', 'status', 'link', 'bodyMarkdown']), new Set([EXPORT_FORMATS.OBSIDIAN]));
  const md = out.obsidian.files.find((f) => f.fileName.endsWith('白夜行.md'));
  assert.ok(md, '应产出条目文件');
  assert.ok(!/豆瓣评分/.test(md.content), '未勾选字段不得出现在 Obsidian 里');
  assert.ok(out.obsidian.count >= 2);
});

await test('E.3 全字段时导出层不因新结构丢字段（每个条目文件都能被 YAML 解析）', () => {
  const out = createDownloads([BOOK, MOVIE, MUSIC, NOTE], 'mixed', 'collect', ALL_FIELDS, new Set([EXPORT_FORMATS.OBSIDIAN]));
  const mds = out.obsidian.files.filter((f) => f.fileName.endsWith('.md'));
  assert.equal(mds.length, 4);
  mds.forEach((f) => {
    const fm = frontmatterOf(f.content);
    assert.ok(fm.title, `${f.fileName} 应有 title 属性`);
    assert.ok(fm.media_type, `${f.fileName} 应有 media_type 属性`);
    assert.ok(fm.export_source);
  });
});

await test('E.4 日记文件的 YAML 仍然合法且保留原字段', () => {
  const files = filesOf([NOTE], ALL_FIELDS);
  const md = files.find((f) => f.fileName === '周末读了点书-2001.md');
  const fm = frontmatterOf(md.content);
  assert.equal(fm.media_type, 'note');
  assert.deepEqual(fm.tags, ['读书']);
  assert.ok(md.content.includes('第一段'), '正文必须原样保留');
  assert.ok(!md.content.includes('## 标签'), '标签已在 frontmatter，正文不再重复一遍');
  assert.ok(!md.content.includes('## 作者\n'), '作者已在 frontmatter，正文不再重复一遍');
});

await test('E.5 Issue #38/#39 回归：日文假名/符号歌名无乱码、多艺术家拆分、过滤流派年份、music 去重 author 与 cards image', () => {
  const items = [
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '26973671',
      title: 'Darkness - Darkness 浅川マキ作品集',
      status: '听过',
      creators: '越美晴 Miharu Koshi,細野晴臣 Haruomi Hosono',
      author: '越美晴 Miharu Koshi,細野晴臣 Haruomi Hosono',
      genre: '2001/摇滚/1977',
      cover: 'https://img3.doubanio.com/view/subject/s/public/s123.jpg',
      link: 'https://music.douban.com/subject/26973671/',
    },
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '6871598',
      title: 'INU - メシ喰うな',
      status: '听过',
      creators: 'Peter Brötzmann,Shoji Hano,Haruhiko Gotsu,Tetsu Yamauchi',
      genre: '1987',
      link: 'https://music.douban.com/subject/6871598/',
    },
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '20375919',
      title: 'Ginparis Session = 銀巴里セッション',
      status: '听过',
      creators: 'Gatsby In A Daze,晕盖',
      link: 'https://music.douban.com/subject/20375919/',
    },
    {
      media: 'music',
      mediaType: 'music',
      subjectId: '10000001',
      title: '(((',
      status: '听过',
      creators: 'Sunn O)))',
      link: 'https://music.douban.com/subject/10000001/',
    },
  ];
  const files = filesOf(items, ALL_FIELDS);
  const mds = files.filter((f) => f.fileName.endsWith('.md'));
  assert.equal(mds.length, 4);
  for (const md of mds) {
    assert.ok(!md.content.includes('\ufffd'), `${md.fileName} 不应含替换字符`);
    assert.ok(!/Ã|ã€/.test(md.content), `${md.fileName} 不应含 mojibake`);
  }
  const fm1 = frontmatterOf(mds[0].content);
  assert.equal(fm1.title, 'Darkness - Darkness 浅川マキ作品集');
  assert.deepEqual(fm1.creators, ['越美晴 Miharu Koshi', '細野晴臣 Haruomi Hosono']);
  assert.equal(fm1.author, undefined, '音乐条目 author 与 creators 相同时应去重');
  assert.deepEqual(fm1.genre, ['摇滚'], '流派应过滤纯 4 位年份');
  const fm2 = frontmatterOf(mds[1].content);
  assert.deepEqual(fm2.creators, ['Peter Brötzmann', 'Shoji Hano', 'Haruhiko Gotsu', 'Tetsu Yamauchi']);
  assert.equal(fm2.genre, undefined, '仅有年份的流派过滤后不应输出空数组');
  const base = files.find((f) => f.fileName.endsWith('.base'));
  const parsed = YAML.parse(base.content);
  const cardsView = parsed.views.find((v) => v.type === 'cards');
  assert.equal(cardsView.image, 'note.cover', 'cards 视图应绑定 image: note.cover');
});

await test('E.6 Issue #39 第二轮：.base properties 使用 note.<prop> + file.name 中文显示名与评分/年份/流派分组视图', () => {
  const files = filesOf([BOOK, MOVIE, MUSIC], ALL_FIELDS);
  const musicBase = files.find((f) => f.fileName.endsWith('豆瓣音乐.base'));
  assert.ok(musicBase, '应产出豆瓣音乐.base');
  const parsed = YAML.parse(musicBase.content);
  assert.equal(parsed.properties['file.name']?.displayName, '标题');
  assert.equal(parsed.properties['note.status']?.displayName, '标记状态');
  assert.equal(parsed.properties['note.my_rating']?.displayName, '我的评分');
  assert.equal(parsed.properties['note.creators']?.displayName, '创作者');
  assert.equal(parsed.properties.status, undefined, '不应再输出不带 note. 前缀的裸属性键');

  const viewNames = (parsed.views || []).map((v) => v.name);
  assert.ok(viewNames.includes('按评分分组'), `缺少按评分分组视图: ${JSON.stringify(viewNames)}`);
  assert.ok(viewNames.includes('按流派分组'), `缺少按流派分组视图: ${JSON.stringify(viewNames)}`);
  const ratingView = parsed.views.find((v) => v.name === '按评分分组');
  assert.deepEqual(ratingView.groupBy, { property: 'my_rating', direction: 'DESC' });
  const genreView = parsed.views.find((v) => v.name === '按流派分组');
  assert.deepEqual(genreView.groupBy, { property: 'genre', direction: 'ASC' });

  const bookBase = files.find((f) => f.fileName.endsWith('豆瓣书籍.base'));
  const bookParsed = YAML.parse(bookBase.content);
  const yearView = bookParsed.views.find((v) => v.name === '按年份分组');
  assert.ok(yearView, '包含 year 属性时应生成按年份分组视图');
  assert.deepEqual(yearView.groupBy, { property: 'year', direction: 'DESC' });
});

await test('E.7 Issue #39 第二轮：obsidianSafeFileBase 剥离前导点号防隐藏文件（457 vs 456 防护）', () => {
  assert.equal(obsidianSafeFileBase('...And Justice for All', '音条目'), 'And Justice for All');
  assert.equal(obsidianSafeFileBase('.hack//SIGN', '音条目'), 'hack--SIGN');
  assert.equal(obsidianSafeFileBase('...', '音条目'), '音条目');
  assert.equal(obsidianSafeFileBase('. . .', '音条目'), '音条目');
  assert.equal(obsidianSafeFileBase('\u0001.hidden', '音条目'), 'hidden');
  const file = buildSubjectObsidianFile({
    media: 'music',
    subjectId: '123456',
    title: '...And Justice for All',
    status: '听过',
  });
  const baseName = file.fileName.split('/').pop();
  assert.ok(!baseName.startsWith('.'), `生成的文件名不得以点号开头: ${file.fileName}`);
});

await test('E.8 Issue #39 第二轮：可选 yamlBlockList、linkCreators ([[艺术家]]) 与 coverQuality 升级', () => {
  const file = buildSubjectObsidianFile(
    {
      media: 'music',
      subjectId: '26973671',
      title: 'Darkness - Darkness 浅川マキ作品集',
      status: '听过',
      creators: '越美晴 Miharu Koshi,細野晴臣 Haruomi Hosono',
      genre: '摇滚/爵士',
      cover: 'https://img3.doubanio.com/view/subject/s/public/s123.jpg',
      link: 'https://music.douban.com/subject/26973671/',
    },
    { yamlBlockList: true, linkCreators: true, coverQuality: 'l' }
  );
  assert.ok(file.content.includes('creators:\n  - "[[越美晴 Miharu Koshi]]"\n  - "[[細野晴臣 Haruomi Hosono]]"'), file.content);
  assert.ok(file.content.includes('- 创作者：[[越美晴 Miharu Koshi]]、[[細野晴臣 Haruomi Hosono]]'), file.content);
  assert.ok(file.content.includes('![封面](https://img3.doubanio.com/view/subject/l/public/s123.jpg)'), file.content);
  const fm = frontmatterOf(file.content);
  assert.deepEqual(fm.creators, ['[[越美晴 Miharu Koshi]]', '[[細野晴臣 Haruomi Hosono]]']);
  assert.equal(fm.cover, 'https://img3.doubanio.com/view/subject/l/public/s123.jpg');
});

// ============================================================
// 汇总
// ============================================================
console.log('');
results.forEach((r) => console.log(r));
console.log(`\n===== Obsidian 导出测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed > 0) {
  process.exitCode = 1;
} else {
  console.log('所有 Obsidian 导出测试通过。');
}
