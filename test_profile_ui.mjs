// ============================================================
// src/profile-ui.mjs 单元测试（在 jsdom 里直接跑，不经过 script.js）
//
// 守的是"定制入口确实存在、且默认路径一次都不用碰"这件事：
//   - 面板里有方案下拉，内置默认排第一且被预选；
//   - 切方案 / 存方案 / 改列名 都真的写进 store（换一个新 store 读得到）；
//   - 内置默认不可删不可改；
//   - 存储被写坏时给出人话提示，而不是把面板渲染成空白或抛异常。
// 接线之后的表现由 test_e2e.mjs 的 E2E.67+ 用真实 bundle 覆盖。
// ============================================================

import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { createProfileUi, PROFILE_UI_IDS } from './src/profile-ui.mjs';
import { createProfileStore, DEFAULT_PROFILE_ID } from './src/export-profile.mjs';

let passed = 0;
let failed = 0;
const results = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${String(error.message).split('\n')[0]}`);
  }
}

const FIELD_OPTIONS = [
  { key: 'title', label: '标题 / Name', required: true },
  { key: 'comment', label: '简评 / Comment' },
  { key: 'year', label: '年份 / Year' },
  { key: 'bodyMarkdown', label: '正文 / Body' },
];
const FORMAT_OPTIONS = [
  { key: 'spreadsheet', label: '表格 CSV' },
  { key: 'notion', label: 'Notion CSV' },
  { key: 'xlsx', label: 'Excel XLSX' },
];
const TASK_KEYS = ['book-collect', 'movie-collect', 'notes', 'broadcasts'];

function createStorageDouble() {
  const store = new Map();
  return {
    store,
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
    key: (i) => [...store.keys()][i] ?? null,
    get length() {
      return store.size;
    },
  };
}

function setup(config = {}) {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', {
    url: 'https://www.douban.com/people/test/',
    runScripts: 'outside-only',
  });
  const doc = dom.window.document;
  const storage = createStorageDouble();
  const notices = [];
  const downloads = [];
  const store = createProfileStore(storage, { key: 'douban_media_export_pref:profiles', now: new Date(Date.UTC(2026, 11, 15)) });
  let autoRun = Boolean(config.autoRun);
  const ui = createProfileUi({
    document: doc,
    store,
    fieldOptions: () => FIELD_OPTIONS,
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => autoRun,
    setAutoRun: (value) => {
      autoRun = value;
    },
    downloadText: (fileName, text) => downloads.push({ fileName, text }),
    onNotice: (message) => notices.push(message),
    onChanged: config.onChanged,
  });
  const body = doc.getElementById('panel-body');
  const reopen = () => createProfileStore(storage, { key: 'douban_media_export_pref:profiles' });
  return { doc, dom, ui, store, storage, body, notices, downloads, reopen, getAutoRun: () => autoRun };
}

function dialogs(doc) {
  return [...doc.querySelectorAll('[role="dialog"]')];
}
function findButton(scope, label) {
  return [...scope.querySelectorAll('button')].find((b) => b.textContent.trim() === label);
}
function click(el) {
  el.dispatchEvent(new el.ownerDocument.defaultView.MouseEvent('click', { bubbles: true, cancelable: true }));
}

console.log('\n--- A. 面板里的方案条 ---');

await test('A.1 默认就有一行方案选择，内置默认排第一并被选中', () => {
  const { ui, body } = setup();
  ui.renderBar(body);
  const select = body.querySelector(`#${PROFILE_UI_IDS.select}`);
  assert.ok(select, '面板里应有方案下拉');
  assert.deepEqual([...select.options].map((o) => o.value), [DEFAULT_PROFILE_ID]);
  assert.equal(select.value, DEFAULT_PROFILE_ID);
  assert.equal(select.options[0].textContent.includes('推荐'), true);
});

await test('A.2 摘要在默认方案下说"全部字段 / 全部格式"，不吓人', () => {
  const { ui, body } = setup();
  ui.renderBar(body);
  const text = body.querySelector(`#${PROFILE_UI_IDS.summary}`).textContent;
  assert.match(text, /全部字段/);
  assert.match(text, /全部格式/);
  assert.match(text, /点导出后仍会弹确认/);
});

await test('A.3 已有自定义方案时全部列出来，且当前激活项被选中', () => {
  const { ui, body, store } = setup();
  store.save({ id: 'light', name: '轻量版', fields: ['title'], formats: ['spreadsheet'] });
  store.setActive('light');
  ui.renderBar(body);
  const select = body.querySelector(`#${PROFILE_UI_IDS.select}`);
  assert.deepEqual([...select.options].map((o) => o.value), [DEFAULT_PROFILE_ID, 'light']);
  assert.equal(select.value, 'light');
  assert.match(body.querySelector(`#${PROFILE_UI_IDS.summary}`).textContent, /1\/4 字段/);
});

await test('A.4 切方案会写盘（换一个 store 也读得到），并触发 onChanged', () => {
  const events = [];
  const { ui, body, store, doc, reopen } = setup({ onChanged: () => events.push('changed') });
  store.save({ id: 'light', name: '轻量版' });
  ui.renderBar(body);
  const select = body.querySelector(`#${PROFILE_UI_IDS.select}`);
  select.value = 'light';
  select.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
  assert.equal(store.read().activeId, 'light');
  // 真正证明"落盘了"：拿同一份 storage 重新开一个 store
  assert.equal(reopen().read().activeId, 'light');
  assert.deepEqual(events, ['changed']);
});

await test('A.5 勾上"按方案直接导出"会写偏好并换措辞', () => {
  const { ui, body, doc, getAutoRun, store } = setup();
  ui.renderBar(body);
  store.save({ id: 'light', name: '轻量版' });
  const box = body.querySelector(`#${PROFILE_UI_IDS.auto}`);
  assert.equal(box.checked, false);
  box.checked = true;
  box.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
  assert.equal(getAutoRun(), true);
  assert.match(body.querySelector(`#${PROFILE_UI_IDS.summary}`).textContent, /不会再弹字段与格式确认/);
});

await test('A.6 renderBar 必须在 innerHTML 之后调用——先渲染会被整段冲掉（R6-12 同族）', () => {
  const { ui, body, doc } = setup();
  const wrap = ui.renderBar(body).wrap;
  assert.ok(body.contains(wrap), '先渲染时节点在');
  body.innerHTML = '<div>面板重建</div>';
  assert.equal(body.contains(wrap), false, 'innerHTML 会连方案条一起删掉');
  assert.equal(doc.getElementById(PROFILE_UI_IDS.select), null);
});

console.log('\n--- B. 方案 → 这一次怎么跑 ---');

await test('B.1 planForRun 把方案翻成 Set/数组，并补回必需字段', () => {
  const { ui, store } = setup();
  store.save({ id: 'light', name: '轻量版', fields: ['comment'], formats: ['notion'] }, { allowedFieldIds: FIELD_OPTIONS.map((f) => f.key), allowedFormats: FORMAT_OPTIONS.map((f) => f.key) });
  store.setActive('light');
  const plan = ui.planForRun();
  assert.equal(plan.fields.has('title'), true, '缺 Name 列 Notion 会导入失败');
  assert.equal(plan.fields.has('comment'), true);
  assert.deepEqual([...plan.formats], ['notion']);
  assert.ok(plan.notes.some((n) => n.includes('必需字段')));
});

await test('B.2 默认方案的 plan 等于"全都要"，且不带任何提示', () => {
  const { ui } = setup();
  const plan = ui.planForRun();
  assert.equal(plan.fields.size, FIELD_OPTIONS.length);
  assert.equal(plan.formats.size, FORMAT_OPTIONS.length);
  assert.equal(plan.tasks, null);
  assert.deepEqual(plan.notes, []);
});

console.log('\n--- C. 管理对话框 ---');

await test('C.1 每套方案一行，内置那行没有删除/改名/复制按钮', () => {
  const { ui, body, store } = setup();
  store.save({ id: 'light', name: '轻量版' });
  ui.openManager();
  const panel = dialogs(body.ownerDocument)[0];
  const rows = [...panel.querySelectorAll('input[type="radio"]')];
  assert.equal(rows.length, 2);
  const text = panel.textContent;
  assert.match(text, /默认方案（内置）/);
  assert.match(text, /轻量版/);
  assert.equal([...panel.querySelectorAll('button')].filter((b) => b.textContent.trim() === '删除').length, 1, '只有自定义方案能被删');
});

await test('C.2 删除自定义方案要二次确认，确认后真的落盘', () => {
  const { ui, body, store, doc } = setup();
  store.save({ id: 'light', name: '轻量版' });
  ui.openManager();
  const manager = dialogs(doc)[0];
  click(findButton(manager, '删除'));
  const confirm = dialogs(doc)[1];
  assert.ok(confirm, '删除应二次确认');
  click(findButton(confirm, '保留'));
  assert.equal(store.get('light') !== null, true, '点保留不许删');
  ui.openManager();
  const manager2 = dialogs(doc)[dialogs(doc).length - 1];
  click(findButton(manager2, '删除'));
  const confirm2 = dialogs(doc)[dialogs(doc).length - 1];
  click(findButton(confirm2, '删除'));
  assert.equal(store.get('light'), null);
});

await test('C.3 单选按钮切换激活方案', () => {
  const { ui, body, store, doc } = setup();
  store.save({ id: 'light', name: '轻量版' });
  ui.openManager();
  const panel = dialogs(doc)[0];
  const radios = [...panel.querySelectorAll('input[type="radio"]')];
  radios[1].checked = true;
  radios[1].dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
  assert.equal(store.read().activeId, 'light');
});

await test('C.4 导出按钮把方案交给注入的下载器（不含内置默认）', () => {
  const { ui, body, store, downloads, doc } = setup();
  store.save({ id: 'light', name: '轻量版', fields: ['title'] });
  ui.openManager();
  click(findButton(dialogs(doc)[0], '导出为 JSON 文件'));
  assert.equal(downloads.length, 1);
  assert.equal(downloads[0].fileName, 'douban-export-profiles.json');
  const parsed = JSON.parse(downloads[0].text);
  assert.equal(parsed.kind, 'douban-personal-export-profile');
  assert.deepEqual(parsed.profiles.map((p) => p.id), ['light']);
});

await test('C.5 恢复默认会二次确认，之后只剩内置方案', () => {
  const { ui, body, store, doc } = setup();
  store.save({ id: 'light', name: '轻量版' });
  ui.openManager();
  click(findButton(dialogs(doc)[0], '恢复为只有默认方案'));
  const confirm = dialogs(doc)[dialogs(doc).length - 1];
  click(findButton(confirm, '清掉'));
  assert.deepEqual(store.list().map((p) => p.id), [DEFAULT_PROFILE_ID]);
});

await test('C.6 存储内容坏了：管理面板用内置默认渲染，并给出人话提示', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', { url: 'https://www.douban.com/people/test/' });
  const doc = dom.window.document;
  const storage = createStorageDouble();
  storage.setItem('douban_media_export_pref:profiles', '{ 坏掉的');
  const notices = [];
  const ui = createProfileUi({
    document: doc,
    store: createProfileStore(storage, { key: 'douban_media_export_pref:profiles' }),
    fieldOptions: () => FIELD_OPTIONS,
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => false,
    setAutoRun: () => {},
    onNotice: (m) => notices.push(m),
  });
  ui.renderBar(doc.getElementById('panel-body'));
  assert.match(doc.getElementById(PROFILE_UI_IDS.summary).textContent, /读不出来/);
  ui.openManager();
  assert.match(dialogs(doc)[0].textContent, /按内置默认执行/);
});

// REPORT.md §9 第 7 条：真机上"提示说按默认处理、摘要仍显示 27/35 字段"，
// 展示层与真正生效的口径必须一致 —— 回退了要说清，没回退不许乱说。
await test('C.8 单条方案 profileVersion 过期：摘要直说"已回退为默认口径"', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', { url: 'https://www.douban.com/people/test/' });
  const doc = dom.window.document;
  const storage = createStorageDouble();
  const key = 'douban_media_export_pref:profiles';
  storage.setItem(
    key,
    JSON.stringify({
      schemaVersion: 1,
      activeId: 'old',
      profiles: [
        { id: 'old', name: '老方案', profileVersion: 999, fields: ['title'], formats: ['xlsx'], enrich: true },
      ],
    }),
  );
  const ui = createProfileUi({
    document: doc,
    store: createProfileStore(storage, { key }),
    fieldOptions: () => FIELD_OPTIONS,
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => false,
    setAutoRun: () => {},
  });
  ui.renderBar(doc.getElementById('panel-body'));
  const summary = doc.getElementById(PROFILE_UI_IDS.summary).textContent;
  assert.match(summary, /本方案已回退为默认口径/, summary);
  assert.match(summary, /全部字段 · 全部格式/, summary);
  assert.doesNotMatch(summary, /1\/4 字段/, '回退后不许再显示存档里的字段数');
});

await test('C.9 只是存档外壳版本不同：内容照旧生效，摘要不许假报警', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', { url: 'https://www.douban.com/people/test/' });
  const doc = dom.window.document;
  const storage = createStorageDouble();
  const key = 'douban_media_export_pref:profiles';
  storage.setItem(
    key,
    JSON.stringify({
      schemaVersion: 999,
      activeId: 'keep',
      profiles: [{ id: 'keep', name: '正常方案', profileVersion: 1, fields: ['title'], formats: ['xlsx'] }],
    }),
  );
  const ui = createProfileUi({
    document: doc,
    store: createProfileStore(storage, { key }),
    fieldOptions: () => FIELD_OPTIONS,
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => false,
    setAutoRun: () => {},
  });
  ui.renderBar(doc.getElementById('panel-body'));
  const summary = doc.getElementById(PROFILE_UI_IDS.summary).textContent;
  assert.doesNotMatch(summary, /已回退/, summary);
  assert.match(summary, /1\/4 字段/, '字段数应如实反映仍然生效的口径');
  assert.match(summary, /存档版本与当前脚本不同/, summary);
});

console.log('\n--- D. 存为方案 / 改列名 ---');

await test('D.1 「存为方案」把这一次的勾选落盘，并选不覆盖默认', () => {
  const { ui, body, store, doc, notices } = setup();
  ui.promptSaveAs({ fields: ['title', 'comment'], formats: ['xlsx'], enrich: false, scope: ['book-collect'] }, () => {});
  const panel = dialogs(doc)[0];
  panel.querySelector('input[type="text"]').value = '我的口径';
  click(findButton(panel, '保存方案'));
  assert.equal(store.list().length, 2);
  const saved = store.list()[1];
  assert.equal(saved.name, '我的口径');
  assert.deepEqual(saved.fields, ['title', 'comment']);
  assert.deepEqual(saved.formats, ['xlsx']);
  assert.equal(saved.enrich, false);
  assert.ok(notices.some((n) => n.includes('已保存方案')));
  assert.equal(store.get(DEFAULT_PROFILE_ID).fields, null, '默认方案一行都不许被改');
});

await test('D.2 取消「存为方案」什么都不写', () => {
  const { ui, store, doc } = setup();
  ui.promptSaveAs({ fields: ['title'] }, () => {});
  click(findButton(dialogs(doc)[0], '取消'));
  assert.equal(store.list().length, 1);
});

await test('D.3 改列名对话框：填了就存进当前方案', () => {
  const { ui, store, doc } = setup();
  store.save({ id: 'light', name: '轻量版' });
  store.setActive('light');
  ui.openLabels();
  const panel = dialogs(doc)[0];
  const inputs = [...panel.querySelectorAll('input[type="text"]')];
  assert.equal(inputs.length, FIELD_OPTIONS.length, '每个字段一个输入框');
  inputs[0].value = '书名';
  inputs[3].value = '正文全文';
  click(findButton(panel, '保存'));
  assert.deepEqual(store.get('light').columnLabels, { title: '书名', bodyMarkdown: '正文全文' });
});

await test('D.4 默认方案不许改列名（改了会连"开箱即用"那套一起被污染）', () => {
  const { ui, store, doc, notices } = setup();
  ui.openLabels();
  const panel = dialogs(doc)[0];
  panel.querySelectorAll('input[type="text"]')[0].value = '乱来';
  click(findButton(panel, '保存'));
  assert.equal(store.get(DEFAULT_PROFILE_ID).columnLabels, null);
  assert.ok(notices.some((n) => n.includes('内置默认方案不可修改')), notices.join('|'));
});

await test('D.5 「全部清空」把列名恢复成原名', () => {
  const { ui, store, doc } = setup();
  store.save({ id: 'light', name: '轻量版', columnLabels: { title: '书名' } });
  store.setActive('light');
  ui.openLabels();
  click(findButton(dialogs(doc)[0], '全部清空'));
  assert.equal(store.get('light').columnLabels, null);
});

await test('D.6 通知器自己抛错也不能把界面搞崩', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', { url: 'https://www.douban.com/people/test/' });
  const doc = dom.window.document;
  const ui = createProfileUi({
    document: doc,
    store: createProfileStore(createStorageDouble(), { key: 'k' }),
    fieldOptions: () => FIELD_OPTIONS,
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => false,
    setAutoRun: () => {},
    onNotice: () => {
      throw new Error('boom');
    },
    onChanged: () => {
      throw new Error('boom');
    },
  });
  ui.renderBar(doc.getElementById('panel-body'));
  ui.openManager();
  assert.ok(dialogs(doc).length >= 1);
});

await test('D.7 fieldOptions 抛错时 renderBar 仍然画得出来（面板宁缺不崩）', () => {
  const dom = new JSDOM('<!doctype html><html><body><div id="panel-body"></div></body></html>', { url: 'https://www.douban.com/people/test/' });
  const doc = dom.window.document;
  const ui = createProfileUi({
    document: doc,
    store: createProfileStore(createStorageDouble(), { key: 'k' }),
    fieldOptions: () => {
      throw new Error('schema 还没准备好');
    },
    formatOptions: () => FORMAT_OPTIONS,
    taskKeys: () => TASK_KEYS,
    isAutoRun: () => false,
    setAutoRun: () => {},
  });
  ui.renderBar(doc.getElementById('panel-body'));
  const bar = doc.getElementById(PROFILE_UI_IDS.bar);
  assert.ok(bar, '字段表取不到时也要把方案条画出来（可以只有默认方案）');
  assert.match(doc.getElementById(PROFILE_UI_IDS.summary).textContent, /全部字段 · 全部格式/);
  const ui2 = ui;
  assert.deepEqual([...ui2.planForRun().fields], [], '字段全集为空时计划里也不该凭空造列');
});

console.log('\n===== 方案界面测试结果: ' + passed + ' 通过, ' + failed + ' 失败 =====');
results.forEach((r) => {
  if (r.status === 'FAIL') console.log(`  ✗ ${r.name}  →  ${r.error}`);
});
if (failed) process.exit(1);
