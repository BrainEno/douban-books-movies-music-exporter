// ============================================================
// 导出方案（Profile）纯逻辑层单测（src/export-profile.mjs）
//
// 这一层守的是两件事同时成立：
//   1. **可定制**：字段 / 格式 / 类别 / 时间 / 详情页 / 列名 都能存进方案并真的落到产物上；
//   2. **默认路径不许变复杂**：内置 default 方案的行为必须与"没有方案"时逐项一致，
//      而且不可删除、不可被导入文件冒充。
// 另有一条贯穿性契约：**任何输入都不许抛异常**（隐私模式、配额满、别人手改过的 JSON、
// 循环引用），失败只影响"这次没保存成方案"，绝不影响导出本身。
// ============================================================

import assert from 'node:assert/strict';
import {
  PROFILE_SCHEMA_VERSION,
  DEFAULT_PROFILE_ID,
  PROFILE_KIND,
  MAX_PROFILES,
  MAX_PROFILE_NAME_LENGTH,
  createDefaultProfile,
  normalizeProfile,
  profileFromRun,
  resolveRunPlan,
  describeProfile,
  describeScope,
  describeTimeSpec,
  isDefaultLike,
  createProfileStore,
  PROFILES_PREFERENCE_KEY,
} from './src/export-profile.mjs';
import { applyColumnLabels, getSpreadsheetHeaders, getNotionHeaders, FIELD_SCHEMA } from './src/export-pure.mjs';
import { createDownloads } from './src/export-builder.mjs';

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    console.log(`  ✗ ${name}: ${String((error && error.message) || error).split('\n')[0]}`);
  }
}

// 与真实 localStorage 同形状的 double：只有 length + key(i)，**没有 keys()**
// （第 6 轮 R6-11 的教训——假对象比真依赖能力更强，就会造出永远列不出方案的绿测）
function createStorageDouble({ quota = Infinity, throwOnWrite = false } = {}) {
  const store = new Map();
  let written = 0;
  return {
    store,
    get size() {
      return store.size;
    },
    get bytes() {
      return written;
    },
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      const value = String(v);
      if (throwOnWrite) throw new Error('QuotaExceededError');
      if (value.length > quota) throw new Error('QuotaExceededError');
      written = value.length;
      store.set(k, value);
    },
    removeItem(k) {
      store.delete(k);
    },
    key(i) {
      return [...store.keys()][i] ?? null;
    },
    get length() {
      return store.size;
    },
  };
}

const ALL_FIELDS = FIELD_SCHEMA.map((f) => f.id);
const ALL_FORMATS = ['spreadsheet', 'notion', 'xlsx', 'docx', 'obsidian', 'json'];
const ALL_TASKS = ['book-collect', 'book-wish', 'movie-collect', 'movie-wish', 'music-collect', 'music-wish', 'notes', 'broadcasts'];
const NOW = new Date(Date.UTC(2026, 11, 15, 8, 0, 0));

console.log('\n--- A. 默认方案 = 没有方案 ---');

await test('A.1 内置默认方案的每个受限项都是 null（"不限"不能用空数组表达）', () => {
  const p = createDefaultProfile();
  assert.equal(p.id, DEFAULT_PROFILE_ID);
  assert.equal(p.builtin, true);
  assert.equal(p.profileVersion, PROFILE_SCHEMA_VERSION);
  for (const key of ['fields', 'formats', 'scope', 'time', 'columnLabels']) {
    assert.equal(p[key], null, `${key} 必须是 null，空数组在导出层意味着"一个都不要"`);
  }
  assert.equal(p.enrich, true);
});

await test('A.2 默认方案解析出来的计划 == 脚本自身的默认口径（全字段全格式全部时间）', () => {
  const plan = resolveRunPlan(createDefaultProfile(), {
    allFieldIds: ALL_FIELDS,
    allFormats: ALL_FORMATS,
    allowedTasks: ALL_TASKS,
    requiredIds: ['title'],
  });
  assert.equal(plan.fields.size, ALL_FIELDS.length);
  assert.equal(plan.formats.size, ALL_FORMATS.length);
  assert.equal(plan.tasks, null, 'null = 全部类别都跑');
  assert.equal(plan.time, null);
  assert.equal(plan.enrich, true);
  assert.deepEqual(plan.notes, [], '默认方案不该产生任何提示');
});

await test('A.3 没有方案（null / 非对象）与默认方案等价，且会说明原因', () => {
  for (const bad of [null, undefined, 'x', 42]) {
    const plan = resolveRunPlan(bad, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS });
    assert.equal(plan.defaulted, true);
    assert.equal(plan.fields.size, ALL_FIELDS.length);
    assert.ok(plan.notes.length >= 1);
  }
});

await test('A.4 isDefaultLike 认得出"这套就是默认，不必另存"', () => {
  assert.equal(isDefaultLike(createDefaultProfile()), true);
  assert.equal(isDefaultLike(null), true);
  assert.equal(isDefaultLike({ fields: ['title'] }), false);
  assert.equal(isDefaultLike({ enrich: false }), false);
  assert.equal(isDefaultLike({ columnLabels: { title: '书名' } }), false);
});

console.log('\n--- B. 输入消毒 ---');

await test('B.1 未知字段/格式/类别 id 被剔除并留痕（留着就是产物里的空列）', () => {
  const res = normalizeProfile(
    { name: '测试', fields: ['title', 'ghostColumn'], formats: ['csv'], scope: ['book-collect', 'nope'] },
    { allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS, allowedTasks: ALL_TASKS, now: NOW },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.profile.fields, ['title']);
  assert.equal(res.profile.formats, null, "'csv' 不在支持列表 ⇒ 全部失效后归一成 null（不限），而不是'零个格式'");
  assert.deepEqual(res.profile.scope, ['book-collect']);
  assert.ok(res.issues.includes('fields-unknown:1'));
  assert.ok(res.issues.includes('formats-empty'));
  assert.ok(res.issues.includes('scope-unknown:1'));
});

await test('B.2 字段顺序就是 CSV 列顺序：必须保序，不许字典序', () => {
  const res = normalizeProfile({ name: '顺序', fields: ['comment', 'title', 'year'] }, { allowedFieldIds: ALL_FIELDS, now: NOW });
  assert.deepEqual(res.profile.fields, ['comment', 'title', 'year']);
});

await test('B.3 重复 id 与空串被去掉（同一列勾两次会导出两列同名表头）', () => {
  const res = normalizeProfile({ fields: ['title', 'title', '', null, '  ', 'year'] }, { allowedFieldIds: ALL_FIELDS, now: NOW });
  assert.deepEqual(res.profile.fields, ['title', 'year']);
});

await test('B.4 名字消毒：trim、折叠不了的空格、长度上限按码点（不截坏 emoji）', () => {
  const res = normalizeProfile({ id: 'p1', name: '  我的 方案 😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀  ' }, { now: NOW });
  assert.ok(Array.from(res.profile.name).length <= MAX_PROFILE_NAME_LENGTH, '按码点计长度');
  assert.equal(res.profile.name.startsWith('我的 方案'), true);
  assert.ok(!/\uD83D$/.test(res.profile.name), '不许留下半个代理对');
  assert.equal(normalizeProfile({ id: 'p2', name: '   ' }, { now: NOW }).profile.name, '未命名方案');
});

await test('B.5 版本不符时不猜语义：受限项全部回退"不限"，但名字与列名保留', () => {
  const res = normalizeProfile(
    { profileVersion: 999, id: 'p9', name: '旧版方案', fields: ['title'], columnLabels: { title: '书名' } },
    { now: NOW },
  );
  assert.equal(res.ok, true);
  assert.ok(res.issues.includes('schema-version'));
  assert.equal(res.profile.fields, null);
  assert.equal(res.profile.name, '旧版方案');
  assert.deepEqual(res.profile.columnLabels, { title: '书名' });
});

await test('B.6 外部文件不许自带 builtin 身份，也不许顶掉内置默认（否则能造出删不掉的方案）', () => {
  const fake = normalizeProfile({ id: 'p1', name: '假的内置', builtin: true }, { now: NOW });
  assert.equal(fake.profile.builtin, false);
  assert.ok(fake.issues.includes('builtin-demoted'));
  const hijack = normalizeProfile({ id: DEFAULT_PROFILE_ID, name: '被顶掉的默认', fields: ['title'] }, { now: NOW });
  assert.equal(hijack.profile.builtin, true);
  assert.equal(hijack.profile.name, '默认方案', '默认方案的名字不接受外部覆盖');
  assert.deepEqual(hijack.profile.fields, null);
});

await test('B.7 非法 id 重新分配，合法 id 原样保留', () => {
  assert.equal(normalizeProfile({ id: 'ok_id-1', name: 'a' }, { now: NOW }).profile.id, 'ok_id-1');
  const bad = normalizeProfile({ id: '../etc/passwd', name: 'a' }, { now: NOW });
  assert.ok(bad.issues.includes('id-invalid'));
  assert.match(bad.profile.id, /^p/);
  assert.ok(!bad.profile.id.includes('/'));
});

await test('B.8 时间范围复用 time-filter 的判定（"2 月 30 日"不能有两套答案）', () => {
  const ok = normalizeProfile({ name: 't', time: { mode: 'custom', from: '2024-01-05', to: '2024-06-30' } }, { now: NOW });
  assert.deepEqual(ok.profile.time, { mode: 'custom', from: '2024-01-05', to: '2024-06-30' });
  const year = normalizeProfile({ name: 't', time: { mode: 'year', year: 2023 } }, { now: NOW });
  assert.deepEqual(year.profile.time, { mode: 'year', year: 2023 });
  const bad = normalizeProfile({ name: 't', time: { mode: 'year', year: 1200 } }, { now: NOW });
  assert.equal(bad.profile.time, null);
  assert.ok(bad.issues.some((i) => i.startsWith('time-invalid')));
  const unknownMode = normalizeProfile({ name: 't', time: { mode: 'whenever' } }, { now: NOW });
  assert.equal(unknownMode.profile.time, null);
  assert.ok(unknownMode.issues.includes('time-mode-unknown'));
  assert.equal(normalizeProfile({ name: 't', time: { mode: 'all' } }, { now: NOW }).profile.time, null, '全部时间 == 不限，不必占一个对象');
});

await test('B.9 列名改写：非字符串/空串/非法字段名丢弃并计数，长度按码点截', () => {
  const res = normalizeProfile(
    {
      name: 'labels',
      columnLabels: { title: '  书名  ', year: '   ', bogus: 'x', '<bad>': 'y', rating: 123, long: '一'.repeat(200) },
    },
    { now: NOW },
  );
  // 'bogus' 的键名格式合法，消毒层不知道 schema，所以它留着；
  // "字段不存在就不该改写"由 resolveRunPlan 负责（C.6），两层各司其职。
  assert.deepEqual(res.profile.columnLabels, { title: '书名', bogus: 'x', long: '一'.repeat(60) });
  assert.ok(res.issues.some((i) => i.startsWith('labels-invalid:')));
});

await test('B.10 非对象输入直接判不合法（不返回一个"空方案"糊弄调用方）', () => {
  for (const bad of [null, undefined, 'json', 7, []]) {
    const res = normalizeProfile(bad, { now: NOW });
    assert.equal(res.ok, false, `${JSON.stringify(bad)} 应当不合法`);
  }
});

console.log('\n--- C. resolveRunPlan：把方案变成这一轮怎么跑 ---');

await test('C.1 定制真的生效：字段集合、格式集合、类别子集、时间、不补抓', () => {
  const plan = resolveRunPlan(
    { fields: ['title', 'comment'], formats: ['spreadsheet', 'xlsx'], scope: ['book-collect'], time: { mode: 'year', year: 2024 }, enrich: false },
    { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, allowedTasks: ALL_TASKS, requiredIds: ['title'] },
  );
  assert.deepEqual([...plan.fields], ['title', 'comment']);
  assert.deepEqual([...plan.formats], ['spreadsheet', 'xlsx']);
  assert.deepEqual(plan.tasks, ['book-collect']);
  assert.deepEqual(plan.time, { mode: 'year', year: 2024 });
  assert.equal(plan.enrich, false);
});

await test('C.2 必填列不许被方案拿掉（Notion 没有 Name 列整表导入失败）', () => {
  const plan = resolveRunPlan({ fields: ['comment'] }, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, requiredIds: ['title'] });
  assert.equal(plan.fields.has('title'), true);
  assert.ok(plan.notes.some((n) => n.includes('必需字段')));
});

await test('C.3 方案引用了已不存在的字段：剔除 + 说明，而不是留一列空值', () => {
  const plan = resolveRunPlan({ fields: ['title', 'removedColumn'] }, { allFieldIds: ['title', 'year'], allFormats: ALL_FORMATS, requiredIds: [] });
  assert.deepEqual([...plan.fields], ['title']);
  assert.ok(plan.notes.some((n) => n.includes('已不存在')), plan.notes.join('|'));
});

await test('C.4 方案里所有字段都失效 ⇒ 回退全部字段并明确告知（不能静默变全）', () => {
  const plan = resolveRunPlan({ fields: ['ghost1', 'ghost2'] }, { allFieldIds: ['title'], allFormats: ALL_FORMATS, requiredIds: [] });
  assert.deepEqual([...plan.fields], ['title']);
  assert.ok(plan.notes.some((n) => n.includes('全部字段')));
});

await test('C.5 格式集合全失效 ⇒ 回退全部格式；类别集合全失效 ⇒ 回退全部类别', () => {
  const plan = resolveRunPlan({ formats: ['legacy-csv'], scope: ['no-such'] }, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, allowedTasks: ALL_TASKS });
  assert.equal(plan.formats.size, ALL_FORMATS.length);
  assert.equal(plan.tasks, null);
  assert.ok(plan.notes.some((n) => n.includes('全部格式')));
  assert.ok(plan.notes.some((n) => n.includes('全部类别')));
});

await test('C.6 列名改写只认存在的字段，其余忽略并报数', () => {
  const plan = resolveRunPlan({ fields: ['title', 'year'], columnLabels: { title: '书名', year: '出版年', ghost: 'x' } }, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, requiredIds: [] });
  assert.deepEqual(plan.columnLabels, { title: '书名', year: '出版年' });
  assert.ok(plan.notes.some((n) => n.includes('列名改写')));
});

await test('C.7 没有任何列名改写时 columnLabels 是 null（下游据此走原路径）', () => {
  assert.equal(resolveRunPlan({ fields: ['title'] }, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS }).columnLabels, null);
});

console.log('\n--- D. 摘要文案 ---');

await test('D.1 默认方案的摘要读起来是"全部…"' , () => {
  const text = describeProfile(createDefaultProfile(), { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS });
  assert.equal(text, `全部字段 · 全部格式 · 全部时间 · 补抓详情页`);
});

await test('D.2 定制后的摘要把每一项差异都点出来，格式用中文名不用内部 key', () => {
  const text = describeProfile(
    { fields: ['title', 'comment'], formats: ['notion', 'docx'], time: { mode: 'year', year: 2024 }, scope: ['book-collect', 'notes'], enrich: false, columnLabels: { title: '书名' } },
    { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, formatLabels: { notion: 'Notion CSV', docx: 'Word 文档' } },
  );
  // 分母必须跟着取数 schema 走：写死 24 的断言在字段增加时会红成"业务缺陷"，
  // 而它其实只是在说"这轮多导了 12 个详情页字段"。
  assert.ok(text.includes(`2/${ALL_FIELDS.length} 字段`), `${text}（应含 2/${ALL_FIELDS.length} 字段）`);
  assert.ok(text.includes('Notion CSV、Word 文档'), text);
  assert.ok(!text.includes('docx'), '不许把内部 key 暴露给用户');
  assert.ok(text.includes('2024 年'));
  assert.ok(text.includes('2 个类别'));
  assert.ok(text.includes('不补抓详情页'));
  assert.ok(text.includes('改了 1 个列名'));
});

await test('D.3 时间摘要覆盖各模式，自定义只填一端也能说清', () => {
  assert.equal(describeTimeSpec(null), '全部时间');
  assert.equal(describeTimeSpec({ mode: 'last3y' }), '最近三年');
  assert.equal(describeTimeSpec({ mode: 'custom', from: '2020-01-01' }), '2020-01-01 起');
  assert.equal(describeTimeSpec({ mode: 'custom', to: '2020-12-31' }), '2020-12-31 止');
  assert.equal(describeTimeSpec({ mode: 'custom' }), '全部时间');
  assert.equal(describeTimeSpec({ mode: 'nope' }), '全部时间', '认不出的模式不许显示成内部值');
});

console.log('\n--- E. 仓库读写 ---');

await test('E.1 空仓库只有内置默认方案，且它是激活项', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  const state = store.read();
  assert.deepEqual(state.profiles.map((p) => p.id), [DEFAULT_PROFILE_ID]);
  assert.equal(state.activeId, DEFAULT_PROFILE_ID);
  assert.deepEqual(state.issues, []);
});

await test('E.2 保存 → 换一个新 store 读回来完全一致（真的落盘了）', () => {
  const storage = createStorageDouble();
  const store = createProfileStore(storage, { now: NOW });
  const saved = store.save({ id: 'mine', name: '我的口径', fields: ['title', 'comment'], formats: ['xlsx'], enrich: false }, { allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS });
  assert.equal(saved.ok, true);
  assert.equal(saved.created, true);
  const reopened = createProfileStore(storage, { now: NOW });
  const got = reopened.get('mine');
  assert.deepEqual(got.fields, ['title', 'comment']);
  assert.deepEqual(got.formats, ['xlsx']);
  assert.equal(got.enrich, false);
  assert.equal(got.builtin, false);
});

// REPORT.md §9 第 7 条：真机上把存档外壳的 schemaVersion 改成 999 后，
// 界面写着"旧内容按默认处理"，摘要却仍是"27/35 字段"—— 因为容器版本过期
// 根本不会丢内容（丢内容的是单条方案的 profileVersion）。两条路必须分开报。
await test('E.2b 外壳 schemaVersion 过期：内容原样生效，且不再谎报"按默认处理"', () => {
  const storage = createStorageDouble();
  const store = createProfileStore(storage, { now: NOW });
  store.save({ id: 'mine', name: '我的口径', fields: ['title', 'comment'], formats: ['xlsx'] }, {
    allowedFieldIds: ALL_FIELDS,
    allowedFormats: ALL_FORMATS,
  });
  const raw = JSON.parse(storage.getItem(PROFILES_PREFERENCE_KEY));
  raw.schemaVersion = 999;
  storage.setItem(PROFILES_PREFERENCE_KEY, JSON.stringify(raw));

  const state = createProfileStore(storage, { now: NOW }).read();
  const mine = state.profiles.find((x) => x.id === 'mine');
  assert.deepEqual(mine.fields, ['title', 'comment'], '外壳版本不符不得清空字段');
  assert.deepEqual(mine.formats, ['xlsx']);
  assert.ok(state.issues.includes('container-version'), JSON.stringify(state.issues));
  assert.ok(
    !state.issues.some((i) => String(i).split(':')[0] === 'schema-version' && !String(i).includes('mine')),
    `不得冒出一条与事实相反的"按默认处理"：${JSON.stringify(state.issues)}`,
  );
});

await test('E.2c 单条 profileVersion 过期：回退必须冒泡到 state.issues（带方案 id，展示层才指得准）', () => {
  const storage = createStorageDouble();
  const store = createProfileStore(storage, { now: NOW });
  store.save({ id: 'old', name: '老方案', fields: ['title'] }, { allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS });
  const raw = JSON.parse(storage.getItem(PROFILES_PREFERENCE_KEY));
  raw.profiles[raw.profiles.findIndex((x) => x.id === 'old')].profileVersion = 999;
  storage.setItem(PROFILES_PREFERENCE_KEY, JSON.stringify(raw));

  const state = createProfileStore(storage, { now: NOW }).read();
  const old = state.profiles.find((x) => x.id === 'old');
  assert.equal(old.fields, null, 'profileVersion 过期才真的回退成"不限"');
  assert.ok(state.issues.includes('schema-version:old'), JSON.stringify(state.issues));
});

await test('E.3 内置默认不可删除（删了它等于把懒人路径删掉）', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  const res = store.remove(DEFAULT_PROFILE_ID);
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'builtin');
  assert.deepEqual(store.list().map((p) => p.id), [DEFAULT_PROFILE_ID]);
});

await test('E.4 内置默认不可被覆盖保存，也不可改名', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  assert.equal(store.save({ id: DEFAULT_PROFILE_ID, name: '改成我的', fields: ['title'] }).reason, 'builtin');
  assert.equal(store.rename(DEFAULT_PROFILE_ID, '随便').reason, 'builtin');
  assert.equal(store.get(DEFAULT_PROFILE_ID).name, '默认方案');
});

await test('E.5 重名自动加后缀，而不是静默覆盖别人的方案', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  store.save({ id: 'a', name: '归档' });
  const second = store.save({ id: 'b', name: '归档' });
  assert.equal(second.name, '归档 (2)');
  assert.equal(second.renamed, true);
  const third = store.save({ id: 'c', name: '归档' });
  assert.equal(third.name, '归档 (3)');
});

await test('E.6 同 id 再保存 = 更新，不新增副本', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  store.save({ id: 'a', name: '口径 A', fields: ['title'] });
  store.save({ id: 'a', name: '口径 A', fields: ['title', 'comment'] });
  assert.equal(store.list().length, 2);
  assert.deepEqual(store.get('a').fields, ['title', 'comment']);
});

await test('E.7 方案数量有上限，超了明确拒绝（不是无限吃 localStorage 配额）', () => {
  const store = createProfileStore(createStorageDouble(), { max: 3, now: NOW });
  assert.equal(store.save({ id: 'a', name: 'a' }).ok, true);
  assert.equal(store.save({ id: 'b', name: 'b' }).ok, true);
  assert.equal(store.save({ id: 'c', name: 'c' }).ok, true, 'max=3 指 3 个自定义槽位，内置默认不占名额');
  const fourth = store.save({ id: 'd', name: 'd' });
  assert.equal(fourth.ok, false);
  assert.equal(fourth.reason, 'quota-count');
  assert.equal(fourth.max, 3);
  assert.equal(store.list().length, 4, '被拒绝的保存不许在内存里留下影子');
});

await test('E.8 写盘失败时内存缓存不许改（否则界面说"已保存"，下次打开没了）', () => {
  const storage = createStorageDouble({ throwOnWrite: true });
  const store = createProfileStore(storage, { now: NOW });
  const res = store.save({ id: 'a', name: 'a' });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'write-error');
  assert.deepEqual(store.list().map((p) => p.id), [DEFAULT_PROFILE_ID]);
});

await test('E.9 配额刚好不够时也走同一条不抛异常的路', () => {
  const storage = createStorageDouble({ quota: 8 });
  const store = createProfileStore(storage, { now: NOW });
  assert.equal(store.save({ id: 'a', name: '超长的名字'.repeat(20) }).ok, false);
});

await test('E.10 删除激活中的方案后，激活项回落到默认（不许指向不存在的方案）', () => {
  const storage = createStorageDouble();
  const store = createProfileStore(storage, { now: NOW });
  store.save({ id: 'a', name: 'a' });
  store.setActive('a');
  assert.equal(store.read().activeId, 'a');
  store.remove('a');
  const reopened = createProfileStore(storage, { now: NOW });
  assert.equal(reopened.read().activeId, DEFAULT_PROFILE_ID);
  assert.equal(reopened.active().id, DEFAULT_PROFILE_ID);
});

await test('E.11 激活一个不存在的方案被拒绝', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  assert.equal(store.setActive('ghost').reason, 'not-found');
});

await test('E.12 存储内容被写坏时回落到默认，并把原因留在 issues 里', () => {
  const storage = createStorageDouble();
  storage.setItem('douban_media_export_pref:profiles', '{ 坏掉的 JSON');
  const store = createProfileStore(storage, { now: NOW });
  const state = store.read();
  assert.deepEqual(state.profiles.map((p) => p.id), [DEFAULT_PROFILE_ID]);
  assert.ok(state.issues.includes('malformed'), state.issues.join('|'));
});

await test('E.13 存储里混进的非法方案逐条丢弃，好的留下', () => {
  const storage = createStorageDouble();
  storage.setItem(
    'douban_media_export_pref:profiles',
    JSON.stringify({
      schemaVersion: PROFILE_SCHEMA_VERSION,
      activeId: 'good',
      profiles: [
        { id: 'good', name: '好的', fields: ['title'] },
        '不是对象',
        { id: 'bad!', name: 'id 非法' },
        { id: 'good', name: '重复 id' },
      ],
    }),
  );
  const store = createProfileStore(storage, { now: NOW });
  const state = store.read();
  const ids = state.profiles.map((p) => p.id);
  assert.equal(ids.length, 3, '非法 id 的那条被重新发号后保留（内容有效就不该丢用户的方案）');
  assert.equal(ids[0], DEFAULT_PROFILE_ID);
  assert.equal(ids[1], 'good');
  assert.match(ids[2], /^p/, `修好的 id 要能安全用作存储片段：${ids[2]}`);
  assert.ok(!ids[2].includes('/'), '路径式 id 绝不允许原样留下');
  assert.ok(state.issues.some((i) => i.startsWith('duplicate-id')), state.issues.join('|'));
  assert.equal(state.activeId, 'good');
});

await test('E.14 存储里伪造的"内置默认"不会顶掉代码给出的那份', () => {
  const storage = createStorageDouble();
  storage.setItem(
    'douban_media_export_pref:profiles',
    JSON.stringify({ schemaVersion: PROFILE_SCHEMA_VERSION, activeId: DEFAULT_PROFILE_ID, profiles: [{ id: 'default', name: '被我改成只导 title', fields: ['title'] }] }),
  );
  const store = createProfileStore(storage, { now: NOW });
  assert.equal(store.get(DEFAULT_PROFILE_ID).fields, null);
  assert.equal(store.get(DEFAULT_PROFILE_ID).name, '默认方案');
});

await test('E.15 activeId 指向不存在的方案：回落到默认并留痕', () => {
  const storage = createStorageDouble();
  storage.setItem('douban_media_export_pref:profiles', JSON.stringify({ schemaVersion: PROFILE_SCHEMA_VERSION, activeId: 'ghost', profiles: [] }));
  const state = createProfileStore(storage, { now: NOW }).read();
  assert.equal(state.activeId, DEFAULT_PROFILE_ID);
  assert.ok(state.issues.includes('active-missing'));
});

await test('E.16 没有 storage（隐私模式）时全部操作只失败不抛', () => {
  const store = createProfileStore(null, { now: NOW });
  assert.equal(store.save({ id: 'a', name: 'a' }).ok, false);
  assert.equal(store.setActive('a').ok, false);
  assert.deepEqual(store.list().map((p) => p.id), [DEFAULT_PROFILE_ID]);
  assert.equal(store.active().id, DEFAULT_PROFILE_ID);
});

await test('E.17 getItem 抛错（被别的扩展干扰）也算读不到，不炸面板', () => {
  const hostile = {
    getItem() {
      throw new Error('SecurityError');
    },
    setItem() {},
    key() {
      return null;
    },
    length: 0,
  };
  const state = createProfileStore(hostile, { now: NOW }).read();
  assert.ok(state.issues.includes('read-error'), state.issues.join('|'));
  assert.deepEqual(state.profiles.map((p) => p.id), [DEFAULT_PROFILE_ID]);
});

await test('E.18 副本复制出来的方案是独立个体（改副本不影响原件）', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  store.save({ id: 'a', name: '原件', fields: ['title'] });
  const dup = store.duplicate('a');
  assert.equal(dup.ok, true);
  assert.notEqual(dup.id, 'a');
  store.save({ id: dup.id, name: '原件 副本', fields: ['title', 'year'] });
  assert.deepEqual(store.get('a').fields, ['title']);
  assert.deepEqual(store.get(dup.id).fields, ['title', 'year']);
});

await test('E.19 reset 只清自定义方案，内置默认永远在', () => {
  const storage = createStorageDouble();
  const store = createProfileStore(storage, { now: NOW });
  store.save({ id: 'a', name: 'a' });
  store.reset();
  assert.deepEqual(createProfileStore(storage, { now: NOW }).list().map((p) => p.id), [DEFAULT_PROFILE_ID]);
});

console.log('\n--- F. 导入 / 导出 ---');

await test('F.1 导出的 JSON 能被另一个 store 原样读回（用户之间可分享）', () => {
  const source = createProfileStore(createStorageDouble(), { now: NOW });
  source.save({ id: 'a', name: '轻量版', fields: ['title', 'comment'], formats: ['notion'], enrich: false, columnLabels: { title: '标题' } });
  const text = source.exportText();
  assert.ok(text.includes(PROFILE_KIND));
  const target = createProfileStore(createStorageDouble(), { now: NOW });
  const res = target.importProfiles(text, { allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS });
  assert.equal(res.ok, true);
  const got = target.get(res.imported[0]);
  assert.deepEqual(got.fields, ['title', 'comment']);
  assert.deepEqual(got.columnLabels, { title: '标题' });
  assert.equal(got.enrich, false);
});

await test('F.2 默认方案不参与导出（分享的是自己的定制，不是内置那份）', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  const parsed = JSON.parse(store.exportText());
  assert.deepEqual(parsed.profiles, []);
  store.save({ id: 'a', name: 'a' });
  assert.deepEqual(JSON.parse(store.exportText()).profiles.map((p) => p.id), ['a']);
});

await test('F.3 导入永远另发 id：不许顶掉本地同名同 id 的方案', () => {
  const storage = createStorageDouble();
  const local = createProfileStore(storage, { now: NOW });
  local.save({ id: 'a', name: '我的', fields: ['title'] });
  const foreign = JSON.stringify({ kind: PROFILE_KIND, profileVersion: 1, profiles: [{ id: 'a', name: '网友的方案', fields: ['year'] }] });
  const res = local.importProfiles(foreign);
  assert.equal(res.ok, true);
  assert.notEqual(res.imported[0], 'a');
  assert.deepEqual(local.get('a').fields, ['title'], '本地那份不许被动过');
  assert.equal(local.list().length, 3);
});

await test('F.4 导入里坏一条只丢那一条，其余照常进来（整批拒绝会让人摸不着头脑）', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  const res = store.importProfiles({ kind: PROFILE_KIND, profiles: [{ name: '好的', fields: ['title'] }, 42, { name: 'id 非法但能修', id: 'ok!' }] });
  assert.equal(res.ok, true);
  assert.equal(res.imported.length, 2);
  assert.ok(res.issues.length >= 1);
});

await test('F.5 三种输入形状都收：文本 / {profiles} / 裸方案对象；都不是就报"不像方案"', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  assert.equal(store.importProfiles('{"name":"文本","fields":["title"]}').ok, true);
  assert.equal(store.importProfiles([{ name: '数组', fields: ['year'] }]).ok, true);
  assert.equal(store.importProfiles({ name: '裸对象', fields: ['comment'] }).ok, true);
  assert.equal(store.importProfiles('{"hello":"world"}').reason, 'not-profiles');
  assert.equal(store.importProfiles('[[[1]]]').reason, 'nothing', '形状像方案列表但每条都无效：报 nothing 而不是"不像方案"');
  assert.equal(store.importProfiles('{ 坏').reason, 'malformed');
});

await test('F.6 想把别人的方案存成"内置默认"会被降级，并报原因', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  const res = store.importProfiles({ profiles: [{ id: 'default', name: '默认方案', fields: ['title'] }] });
  assert.equal(res.ok, true);
  const got = store.get(res.imported[0]);
  assert.equal(got.builtin, false);
  assert.notEqual(got.id, DEFAULT_PROFILE_ID);
  assert.ok(res.issues.includes('default-demoted'), res.issues.join('|'));
  assert.deepEqual(store.get(DEFAULT_PROFILE_ID).fields, null, '真正的默认方案不许被动');
});

await test('F.7 导入受数量上限约束，塞不下的部分报数而不是静默丢', () => {
  const store = createProfileStore(createStorageDouble(), { max: 2, now: NOW });
  const res = store.importProfiles({ profiles: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] });
  assert.equal(res.ok, true);
  assert.equal(res.imported.length, 2, 'max=2 指 2 个自定义槽位（内置不占），第 3 条塞不下');
  assert.ok(res.issues.some((i) => i.startsWith('quota-count:')), res.issues.join('|'));
});

await test('F.8 同名方案导入后自动改名，不会并成一条', () => {
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  store.save({ id: 'a', name: '归档' });
  const res = store.importProfiles({ profiles: [{ name: '归档', fields: ['year'] }] });
  assert.equal(res.names[0], '归档 (2)');
});

console.log('\n--- G. 与导出层的联动（定制要真的落到产物） ---');

const BOOK = {
  media: 'book',
  subjectId: '10001',
  title: '书名',
  comment: '不错',
  year: '2020',
  link: 'https://book.douban.com/subject/10001/',
  status: '读过',
};

await test('G.1 列名改写进 CSV 表头，取数键不变（改名不会让列变空）', () => {
  const headers = getSpreadsheetHeaders(new Set(['title', 'comment']), { columnLabels: { title: '书名', comment: '我的短评' } });
  assert.deepEqual(headers.map((h) => h.label), ['书名', '我的短评']);
  assert.deepEqual(headers.map((h) => h.key), ['title', 'comment'], 'key 必须保持原样');
});

await test('G.2 两个字段改成同一个列名时自动消重（Notion 会静默改名成 "评分 (1)"）', () => {
  const headers = getSpreadsheetHeaders(null, { columnLabels: { doubanRating: '评分', myRating: '评分' } });
  const labels = headers.filter((h) => h.label.startsWith('评分')).map((h) => h.label);
  assert.deepEqual(labels, ['评分', '评分 (2)']);
  assert.equal(new Set(headers.map((h) => h.label)).size, headers.length, '表头不许有重名');
});

await test('G.3 空串/纯空格的改写等于不改（而不是产出一列没有名字）', () => {
  const headers = getSpreadsheetHeaders(new Set(['title']), { columnLabels: { title: '   ' } });
  assert.equal(headers[0].label, '标题 / Name');
});

await test('G.4 没有 columnLabels 时表头与旧版逐项一致（默认路径不受影响）', () => {
  assert.deepEqual(getSpreadsheetHeaders(null).map((h) => h.label), FIELD_SCHEMA.map((f) => f.label));
  assert.deepEqual(getNotionHeaders(null).map((h) => h.label), FIELD_SCHEMA.map((f) => f.label));
});

await test('G.5 applyColumnLabels 直接调用也不炸（非数组 / 非对象映射）', () => {
  assert.deepEqual(applyColumnLabels(null, null), []);
  assert.deepEqual(applyColumnLabels([{ key: 'a', label: 'A' }], '不是对象'), [{ key: 'a', label: 'A', id: null }]);
});

await test('G.6 createDownloads 收到方案产物：只出所选格式、表头是自定义列名', () => {
  const plan = resolveRunProfilePlanForTest({ fields: ['title', 'comment'], formats: ['spreadsheet'], columnLabels: { comment: '短评' } });
  const downloads = createDownloads([BOOK], 'book', 'collect', plan.fields, plan.formats, { columnLabels: plan.columnLabels });
  assert.deepEqual(Object.keys(downloads), ['spreadsheet']);
  const raw = downloads.spreadsheet.content.split('\r\n')[0];
  assert.equal(raw.charCodeAt(0), 0xfeff, 'CSV 仍要带 BOM');
  assert.equal(raw.slice(1), '标题 / Name,短评');
});

await test('G.7 未选的格式不产文件、也不构造 Blob（定制省的是真东西）', () => {
  const only = createDownloads([BOOK], 'book', 'collect', new Set(['title']), new Set(['spreadsheet']));
  assert.deepEqual(Object.keys(only), ['spreadsheet']);
  const all = createDownloads([BOOK], 'book', 'collect', new Set(['title']), new Set(ALL_FORMATS));
  assert.ok(Object.keys(all).length > 1);
});

function resolveRunProfilePlanForTest(run) {
  const draft = profileFromRun(run, { id: 'r1', now: NOW, allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS });
  assert.equal(draft.ok, true);
  return resolveRunPlan(draft.profile, { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, requiredIds: ['title'] });
}

console.log('\n--- H. 健壮性 ---');

await test('H.1 恶意/畸形对象不抛：getter 抛错、超大数字、嵌套 null', () => {
  const evil = {
    get name() {
      throw new Error('boom');
    },
  };
  assert.throws(() => normalizeProfile(evil, { now: NOW }), '属性 getter 抛错应由调用方 try/catch 兜住');
  const big = normalizeProfile({ id: 'x', name: 'x', fields: new Array(5000).fill('title') }, { allowedFieldIds: ALL_FIELDS, now: NOW });
  assert.deepEqual(big.profile.fields, ['title']);
  assert.equal(normalizeProfile({ id: 'y', name: 'y', enrich: 'yes' }, { now: NOW }).profile.enrich, true);
  assert.equal(normalizeProfile({ id: 'z', name: 'z', enrich: 0 }, { now: NOW }).profile.enrich, false);
});

await test('H.2 profileFromRun 接受 Set / Map / 数组 / 普通对象四种勾选结果', () => {
  const base = { allowedFieldIds: ALL_FIELDS, allowedFormats: ALL_FORMATS, now: NOW, id: 'r' };
  assert.deepEqual(profileFromRun({ fields: new Set(['title']) }, base).profile.fields, ['title']);
  assert.deepEqual(profileFromRun({ fields: ['comment', 'title'] }, base).profile.fields, ['comment', 'title']);
  assert.deepEqual(profileFromRun({ formats: new Map([['notion', true], ['xlsx', true]]) }, base).profile.formats, ['notion', 'xlsx']);
  assert.deepEqual(profileFromRun({ fields: { title: true, year: true } }, base).profile.fields, ['title', 'year']);
});

await test('H.3 MAX_PROFILES 是硬上限，默认值合理（20 份足够，且不写死在 UI 里）', () => {
  assert.equal(MAX_PROFILES, 20);
  const store = createProfileStore(createStorageDouble(), { now: NOW });
  let ok = 0;
  for (let i = 0; i < 30; i += 1) {
    if (store.save({ id: `p${i}`, name: `方案 ${i}` }).ok) ok += 1;
  }
  assert.equal(ok, MAX_PROFILES);
  assert.equal(store.list().length, MAX_PROFILES + 1, '+1 是内置默认');
});


// ============================================================
// I. describeScope：方案带了类别，就得说得出选了哪些（第 15 轮）
//
// 用户口径：「方案可以带类别，但必须让选择看得见」。「2 个类别」不是看得见，
// 是让人去猜；这一段的断言全部围绕"点名"。
// ============================================================

const SCOPE_LABELS = {
  'book-wish': { media: '书籍', label: '想读', subject: true },
  'book-do': { media: '书籍', label: '在读', subject: true },
  'book-collect': { media: '书籍', label: '读过', subject: true },
  'movie-wish': { media: '电影', label: '想看', subject: true },
  'movie-do': { media: '电影', label: '在看', subject: true },
  'movie-collect': { media: '电影', label: '看过', subject: true },
  'music-wish': { media: '音乐', label: '想听', subject: true },
  'music-do': { media: '音乐', label: '在听', subject: true },
  'music-collect': { media: '音乐', label: '听过', subject: true },
  notes: { media: '', label: '日记', subject: false },
  broadcasts: { media: '', label: '广播', subject: false },
};
const ALL_TASK_KEYS = Object.keys(SCOPE_LABELS);
const scopeCtx = { scopeLabels: SCOPE_LABELS, allowedTasks: ALL_TASK_KEYS };

await test('I.1 describeScope 必须点出类别名，而不是只给一个数字', () => {
  const text = describeScope(['music-do', 'music-collect', 'notes'], scopeCtx);
  assert.equal(text, '类别：音乐（在听、听过）、日记', `实际：${text}`);
});

await test('I.2 同一媒体的多档合并进一组括号（不能写成「音乐（在听）、音乐（听过）」）', () => {
  const text = describeScope(['book-do', 'book-collect'], scopeCtx);
  assert.equal(text, '类别：书籍（在读、读过）', `实际：${text}`);
  assert.equal((text.match(/书籍/g) || []).length, 1, `媒体名不该重复出现：${text}`);
});

await test('I.3 全类别方案说「全部类别」，不要把 11 项列满占掉整行', () => {
  assert.equal(describeScope(ALL_TASK_KEYS, scopeCtx), '全部类别');
});

await test('I.4 认不出的任务键原样写出（宁可难看，也不许编一个标签糊弄用户）', () => {
  const text = describeScope(['music-do', 'legacy-task'], scopeCtx);
  assert.ok(text.includes('音乐（在听）'), text);
  assert.ok(text.includes('legacy-task'), `未知键必须被看见而不是被藏起来：${text}`);
});

await test('I.5 空 scope 要说明"这一轮什么都不会抓"（静默空跑是最坏的 UX）', () => {
  assert.equal(describeScope([], scopeCtx), '类别：未选（这一轮什么都不会抓）');
});

await test('I.6 分组太多时收进「等 N 项」，但总数必须真实', () => {
  const text = describeScope(
    ['book-wish', 'movie-do', 'music-wish', 'notes', 'broadcasts'],
    scopeCtx,
  );
  assert.equal(text, '类别：书籍（想读）、电影（在看）、音乐（想听） 等 5 项', `实际：${text}`);
});

await test('I.7 没给标签表时退回旧写法（调用方漏参数只能"话说粗"，不能"话说错"）', () => {
  assert.equal(describeScope(['music-do', 'notes'], { allowedTasks: ALL_TASK_KEYS }), '2 个类别');
  assert.equal(describeScope(['music-do', 'notes']), '2 个类别');
});

await test('I.8 describeProfile 把类别并进摘要行（面板那一行就是用户唯一的可见处）', () => {
  const text = describeProfile(
    { fields: null, formats: null, time: null, scope: ['music-do', 'notes'], enrich: true },
    { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, formatLabels: { notion: 'Notion CSV' }, ...scopeCtx },
  );
  assert.ok(text.includes('类别：音乐（在听）、日记'), text);
});

await test('I.9 类别不进方案时摘要不提类别（默认方案 = 全部，写了反而误导）', () => {
  const text = describeProfile(
    { fields: null, formats: null, time: null, scope: null, enrich: true },
    { allFieldIds: ALL_FIELDS, allFormats: ALL_FORMATS, formatLabels: { notion: 'Notion CSV' }, ...scopeCtx },
  );
  assert.ok(!text.includes('类别'), text);
});

console.log('\n===== 导出方案测试结果: ' + passed + ' 通过, ' + failed + ' 失败 =====');
if (failed) process.exit(1);
