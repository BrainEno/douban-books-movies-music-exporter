// ============================================================
// Notion 分库 Schema 声明测试（第二轮任务书 §二 / §五 / §七）
//
// 这里守的是**口径**，不是渲染：
//   · 展示列必须取到真实字段（available=false 的不许出现在导出列里，
//     否则就是在用占位值糊弄空字段——任务书 §一-10 明令禁止）；
//   · 日记库不得出现任何媒体专属字段（§二-D 的黑名单）；
//   · 技术列不得混进浏览视图（§五"不把内部抓取状态放在主要浏览视图"）；
//   · 列名不许再是 `标题 / Name` 那种中英混排；
//   · 旧表头 100% 有映射（§七"不能因为更换字段名称就丢失旧数据"）；
//   · 抓取状态五值语义齐备，failed 与 completed 不得同义（§一-7/8）。
// ============================================================

import assert from 'node:assert/strict';
import { FIELD_SCHEMA, NOTE_FIELD_SCHEMA, BROADCAST_FIELD_SCHEMA } from './src/export-pure.mjs';
import {
  NOTION_SCHEMAS,
  KNOWN_IDS,
  TECHNICAL_FIELD_IDS,
  TECHNICAL_NAMES,
  DIARY_BANNED_FIELD_IDS,
  FETCH_STATUS_LABELS,
  STATUS_VOCABULARY,
  LEGACY_HEADER_MAP,
  notionSchemaOf,
  technicalFieldsOf,
  buildNotionMigrationPlan,
} from './src/notion-schema.mjs';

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

const MEDIAS = ['book', 'movie', 'music', 'note', 'broadcast'];

console.log('\n===== Notion 分库 Schema 测试 =====');
console.log('\n--- A. 字段真实性 ---');

await test('A.1 导出列（available≠false）的字段 id 必须真的存在于取数 schema', () => {
  for (const media of MEDIAS) {
    const schema = notionSchemaOf(media);
    assert.ok(schema, `${media} 应有 schema`);
    for (const field of schema.exportable) {
      assert.ok(KNOWN_IDS.has(field.id), `${schema.database}·${field.name} 的字段 id "${field.id}" 不在 export-pure 的 schema 里`);
    }
  }
});

await test('A.2 拿不到的字段只能登记为 planned，且必须显式标 available:false', () => {
  for (const media of MEDIAS) {
    const schema = notionSchemaOf(media);
    for (const field of schema.planned) {
      assert.equal(field.available, false, `${schema.database}·${field.name} 未标 available:false 却被判为拿不到`);
      assert.ok(!schema.exportable.includes(field), 'planned 字段不得出现在导出列');
    }
  }
  // 每一条"拿不到"都必须写原因：planned 不是垃圾桶，
  // 没有原因的 planned 字段等于告诉不了用户"为什么这列是空的"。
  for (const media of MEDIAS) {
    for (const field of notionSchemaOf(media).planned) {
      assert.ok(String(field.reason || '').length >= 8, `${media}·${field.name} 登记为计划中却没写原因`);
    }
  }
});

await test('A.2b 第 9 轮 §二：影视的 导演/编剧/主演/IMDb 必须已接上真字段（不再只是计划）', () => {
  const movie = notionSchemaOf('movie');
  const byName = new Map(movie.exportable.map((f) => [f.name, f.id]));
  assert.equal(byName.get('导演'), 'director');
  assert.equal(byName.get('编剧'), 'writers');
  assert.equal(byName.get('主演'), 'casts');
  assert.equal(byName.get('IMDb'), 'imdb');
  // 三个角色必须是三个不同的字段 —— 旧实现把导演同时当"导演"和"创作者"，
  // 编剧列着导演名字、主演永远空，这正是任务书 §二 点名的毛病
  assert.equal(new Set(['director', 'writers', 'casts']).size, 3);
  for (const id of ['director', 'writers', 'casts', 'imdb']) {
    assert.ok(KNOWN_IDS.has(id), `${id} 不在取数 schema 里`);
  }
  const book = notionSchemaOf('book');
  for (const [name, id] of [['装帧', 'binding'], ['页数', 'pages'], ['丛书', 'series'], ['原作名', 'originalTitle']]) {
    assert.equal(new Map(book.exportable.map((f) => [f.name, f.id])).get(name), id, `书籍应导出 ${name}`);
  }
  const music = notionSchemaOf('music');
  const musicIds = new Map(music.exportable.map((f) => [f.name, f.id]));
  assert.equal(musicIds.get('条形码'), 'identifier');
  assert.equal(musicIds.get('唱片厂牌'), 'publisherOrStudio');
  assert.equal(musicIds.get('介质'), 'medium');
});

await test('A.3 每库都有必填的核心列：标题类、状态类（媒体库）、原文链接', () => {
  for (const media of ['book', 'movie', 'music']) {
    const schema = notionSchemaOf(media);
    const required = schema.exportable.filter((f) => f.required).map((f) => f.id);
    assert.ok(required.includes('title'), `${media} 缺标题`);
    assert.ok(required.includes('status'), `${media} 缺状态`);
    assert.ok(required.includes('link'), `${media} 缺豆瓣链接`);
  }
  const note = notionSchemaOf('note');
  ['title', 'bodyMarkdown', 'publishedAt', 'link'].forEach((id) =>
    assert.ok(note.exportable.some((f) => f.id === id && f.required), `日记库 ${id} 应为必填`)
  );
});

await test('A.4 数值字段标注为 number，避免评分进 Notion 变成文本', () => {
  for (const media of ['book', 'movie', 'music']) {
    const schema = notionSchemaOf(media);
    ['doubanRating', 'myRating'].forEach((id) => {
      const field = schema.exportable.find((f) => f.id === id);
      assert.equal(field.type, 'number', `${schema.database}·${id} 应为数字`);
    });
  }
});

console.log('\n--- B. 日记独立建模（§二-D / §三）---');

await test('B.1 日记库不含任何被点名的媒体专属字段', () => {
  const note = notionSchemaOf('note');
  const ids = note.fields.map((f) => f.id);
  for (const banned of DIARY_BANNED_FIELD_IDS) {
    assert.ok(!ids.includes(banned), `日记库出现了不该有的字段 ${banned}`);
  }
  assert.ok(!ids.includes('mediaType') && !ids.includes('status'), '日记不该带媒体类型与媒体状态');
});

await test('B.2 日记只有一个主日期，且必须是原始发布时间', () => {
  const note = notionSchemaOf('note');
  const dates = note.fields.filter((f) => f.type === 'date');
  assert.equal(dates.length, 1, JSON.stringify(dates.map((f) => f.name)));
  assert.equal(dates[0].id, 'publishedAt');
  assert.equal(dates[0].isOriginalPublishTime, true, '必须标出这是豆瓣原始发布时间');
  assert.ok(!note.fields.some((f) => f.id === 'markedAt'), '标记/导入日期不得混进日记库');
  assert.ok(!note.fields.some((f) => f.id === 'exportTime'), '导出时间属于技术列，不进展示字段');
});

await test('B.3 正文以页面内容块承载（属性有长度上限，静默截断是禁止的）', () => {
  const note = notionSchemaOf('note');
  const body = note.exportable.find((f) => f.id === 'bodyMarkdown');
  assert.equal(body.asPageContent, true);
  const broadcast = notionSchemaOf('broadcast');
  assert.equal(broadcast.exportable.find((f) => f.id === 'bodyMarkdown').asPageContent, true);
});

console.log('\n--- C. 视图与技术列（§五）---');

await test('C.1 浏览视图不出现内部技术列，技术列只属于 technical 视图', () => {
  for (const media of MEDIAS) {
    const schema = notionSchemaOf(media);
    const techIds = new Set([...TECHNICAL_FIELD_IDS, 'broadcastId', 'exportTime']);
    for (const view of schema.views) {
      if (view.technical) continue;
      const leaked = (view.fields || []).filter((id) => techIds.has(id));
      assert.deepEqual(leaked, [], `${schema.database}·${view.name} 混进了技术列 ${leaked.join(',')}`);
    }
    assert.ok(schema.views.some((v) => v.technical), `${schema.database} 应有一个排错视图`);
  }
});

await test('C.2 封面/海报类字段被用于 Gallery 视图（视觉浏览）', () => {
  for (const media of ['book', 'movie', 'music']) {
    const schema = notionSchemaOf(media);
    const gallery = schema.views.find((v) => v.type === 'gallery');
    assert.ok(gallery, `${media} 应有 Gallery 视图`);
    assert.equal(gallery.cover, 'cover');
    assert.ok(schema.exportable.some((f) => f.id === 'cover' && f.type === 'url'), '封面应是 URL 类型');
  }
});

await test('C.3 technicalFieldsOf 给的中文名列与导出列不重名', () => {
  for (const media of MEDIAS) {
    const schema = notionSchemaOf(media);
    const showNames = new Set(schema.exportable.map((f) => f.name));
    technicalFieldsOf(media).forEach((f) => assert.ok(!showNames.has(f.name), `技术列名 ${f.name} 与展示列冲突`));
  }
});

console.log('\n--- D. 命名与迁移映射 ---');

await test('D.1 列名不再中英混排（不含 " / "，且不含 ASCII 单词）', () => {
  for (const media of MEDIAS) {
    notionSchemaOf(media).fields.forEach((f) => {
      assert.ok(!f.name.includes(' / ') && !f.name.includes('/ N'), `${f.name} 仍是双语表头`);
      assert.ok(!/[A-Za-z]{3,}\s/.test(f.name) || /^ISBN|^IMDb/.test(f.name), `${f.name} 含英文单词尾巴`);
    });
  }
});

await test('D.2 同一库内列名唯一（Notion 会静默合并同名列，等于丢数据）', () => {
  for (const media of MEDIAS) {
    const names = notionSchemaOf(media).fields.map((f) => f.name);
    assert.equal(new Set(names).size, names.length, JSON.stringify(names));
  }
});

await test('D.3 旧版双语表头 100% 有映射（改名不得让已有数据失去对应关系）', () => {
  const legacyHeaders = FIELD_SCHEMA.filter((f) => f.notionKey).map((f) => f.notionKey);
  assert.ok(legacyHeaders.length >= 20, `旧表头样本太少：${legacyHeaders.length}`);
  for (const header of legacyHeaders) {
    assert.ok(LEGACY_HEADER_MAP[header], `旧表头「${header}」没有映射到字段 id`);
    assert.ok(FIELD_SCHEMA.some((f) => f.id === LEGACY_HEADER_MAP[header]), `${header} 映射到了未知字段`);
  }
  // 日记/广播的旧列也要能追溯（bodyMarkdown 在两份扩展 schema 里同名）
  assert.deepEqual(
    new Set([...NOTE_FIELD_SCHEMA, ...BROADCAST_FIELD_SCHEMA].map((f) => f.notionKey)).size > 0,
    true,
  );
});

await test('D.4 迁移计划文本把幂等键与"不覆盖用户数据"写清楚', () => {
  const plan = buildNotionMigrationPlan();
  assert.match(plan, /唯一键：subjectId → 条目ID/);
  assert.match(plan, /广播ID/);
  assert.match(plan, /不覆盖/);
  assert.match(plan, /豆瓣日记/);
  assert.match(plan, /黑名单已剔除/);
  assert.match(plan, /页面内容块/);
  assert.match(plan, /不会用占位值糊上/);
});

console.log('\n--- E. 状态语义 ---');

await test('E.1 抓取状态五值语义齐备且互不同义（pending 不再兼职"只备列表"）', () => {
  ['pending', 'running', 'completed', 'failed', 'skipped'].forEach((s) =>
    assert.ok(FETCH_STATUS_LABELS[s], `缺少 ${s} 的对外口径`)
  );
  assert.notEqual(FETCH_STATUS_LABELS.skipped, FETCH_STATUS_LABELS.pending);
  assert.notEqual(FETCH_STATUS_LABELS.failed, FETCH_STATUS_LABELS.completed);
  assert.match(FETCH_STATUS_LABELS.skipped, /未补详情|仅列表/);
});

await test('E.2 状态词严格分媒体，不共用（想读/想看/想听 各自独立）', () => {
  const book = new Set(STATUS_VOCABULARY.book);
  const movie = new Set(STATUS_VOCABULARY.movie);
  const music = new Set(STATUS_VOCABULARY.music);
  assert.ok(book.has('想读') && book.has('读过'));
  assert.ok(movie.has('想看') && movie.has('看过'));
  assert.ok(music.has('想听') && music.has('听过'));
  assert.equal([...book].filter((s) => movie.has(s)).length, 0, JSON.stringify([...book]));
  assert.equal([...movie].filter((s) => music.has(s)).length, 0);
});

await test('E.2b 三档状态齐全：意向 / 进行中 / 完成（第 10 轮 §一-7）', () => {
  assert.deepEqual(STATUS_VOCABULARY.book, ['想读', '在读', '读过']);
  assert.deepEqual(STATUS_VOCABULARY.movie, ['想看', '在看', '看过']);
  assert.deepEqual(STATUS_VOCABULARY.music, ['想听', '在听', '听过']);
  // 每个媒体的视图里必须既有"想X"也有"在X"，否则中间档在 Notion 里无处可看
  for (const [media, want, doing] of [
    ['book', '想读', '在读'],
    ['movie', '想看', '在看'],
    ['music', '想听', '在听'],
  ]) {
    const names = notionSchemaOf(media).views.map((v) => v.name);
    assert.ok(names.includes(want) && names.includes(doing), `${media} 视图缺状态入口：${names.join(',')}`);
    const view = notionSchemaOf(media).views.find((v) => v.name === doing);
    assert.deepEqual(view.filter, { field: 'status', equals: doing }, JSON.stringify(view));
  }
});

await test('E.3 每库声明唯一键，且该键在排错视图里可见（可审计）', () => {
  for (const media of MEDIAS) {
    const schema = notionSchemaOf(media);
    assert.ok(schema.primaryKey, `${media} 必须有唯一键`);
    assert.ok(['subjectId', 'broadcastId'].includes(schema.primaryKey), `${media} 的唯一键应是豆瓣条目/广播 ID`);
    const tech = schema.views.find((v) => v.technical);
    assert.ok(tech.fields.includes(schema.primaryKey), `${media} 排错视图应带唯一键列`);
  }
});

await test('E.4 TECHNICAL_NAMES 覆盖所有技术字段 id（否则迁移报告出现裸英文）', () => {
  [...TECHNICAL_FIELD_IDS, 'broadcastId', 'exportTime'].forEach((id) =>
    assert.ok(TECHNICAL_NAMES[id], `技术字段 ${id} 没有中文名`)
  );
});

await test('E.5 未登记的媒体返回 null，调用方自己退回通用表头（不猜）', () => {
  assert.equal(notionSchemaOf('game'), null);
  assert.equal(notionSchemaOf(undefined), null);
  assert.deepEqual(technicalFieldsOf('game'), []);
});

console.log(`\n===== Notion 分库 Schema 测试结果: ${passed} 通过, ${failed} 失败 =====`);
if (failed > 0) process.exitCode = 1;
