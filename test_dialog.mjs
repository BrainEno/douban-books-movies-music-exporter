// ============================================================
// src/dialog.mjs 单元测试（阶段 5-a：模态框可访问性）
//
// 直接在 jsdom 里跑（不经过 script.js），测的是对话框工厂本身的行为契约；
// 接线后的端到端表现由 test_e2e.mjs 的 E2E.21+ 覆盖。
// ============================================================

import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { openDialog, createCheckboxList, createSelectionMemory, getFocusableElements, CLOSE_REASON, DIALOG_Z_INDEX, resolveFormatSelection, normalizeLegacyFormatSelection } from './src/dialog.mjs';

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    const r = fn();
    if (r && typeof r.then === 'function') throw new Error('本套件应为同步测试');
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

function makeDoc(html = '<body><button id="opener">打开</button><div id="rest">页面其余内容</div></body>') {
  const dom = new JSDOM(html, { url: 'https://www.douban.com/people/123/' });
  return dom.window.document;
}

function keyEvent(doc, key, opts = {}) {
  const ev = new doc.defaultView.KeyboardEvent('keydown', {
    key,
    code: key,
    bubbles: true,
    cancelable: true,
    ...opts,
  });
  return ev;
}

// ============================================================
// A. 结构与语义
// ============================================================

await test('A.1 对话框带 role/aria-modal/aria-labelledby/aria-describedby 与 tabindex', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: '选择要导出的字段', description: '取消勾选不需要的字段' });
  assert.equal(d.panel.getAttribute('role'), 'dialog');
  assert.equal(d.panel.getAttribute('aria-modal'), 'true');
  assert.equal(d.panel.getAttribute('aria-labelledby'), d.titleId);
  assert.equal(d.panel.getAttribute('aria-describedby'), `${d.panel.getAttribute('aria-labelledby').replace(/-title$/, '')}-desc`);
  assert.equal(d.panel.getAttribute('tabindex'), '-1');
  assert.ok(doc.querySelector('[data-dbx-dialog-backdrop]'), '遮罩应挂在文档上');
  assert.equal(d.overlay.style.zIndex, String(DIALOG_Z_INDEX));
});

await test('A.2 标题渲染为 h3（沿用既有选择器与可见层级）', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: '选择要导出的文件格式' });
  const h3 = d.panel.querySelector('h3');
  assert.ok(h3, '标题必须是 h3');
  assert.equal(h3.textContent, '选择要导出的文件格式');
  assert.equal(h3.id, d.titleId);
});

await test('A.3 contentNodes 插入到正文容器，动作按钮在正文之后', () => {
  const doc = makeDoc();
  const p = doc.createElement('p');
  p.textContent = '已有 12 条条目';
  const d = openDialog(doc, { title: 't', contentNodes: [p], actions: [{ value: 'ok', label: '确认导出' }] });
  assert.equal(d.body.querySelector('p').textContent, '已有 12 条条目');
  const order = [...d.panel.children].map((c) => c.getAttribute('data-dbx-dialog-actions') === '1');
  assert.equal(order[order.length - 1], true, '动作区应是最后一个子节点');
});

await test('A.4 传入 HTML 字符串不会被当成节点插入（不给 innerHTML 留口子）', () => {
  const doc = makeDoc();
  const d = openDialog(doc, {
    title: 't',
    // 故意混入字符串与 null：外部数据一旦被误传成字符串，绝不能变成标记
    contentNodes: ['<img src=x onerror=alert(1)>', null, undefined, doc.createElement('span')],
  });
  assert.equal(d.body.querySelectorAll('img').length, 0, '不得插入 img');
  assert.equal(d.body.childNodes.length, 1, '只有真实节点被插入');
  assert.equal(d.body.textContent, '', '字符串不该以文本形式落地');
});

await test('A.5 close() 后遮罩从文档移除，closed() 为真且重复关闭只回调一次', () => {
  const doc = makeDoc();
  const reasons = [];
  const d = openDialog(doc, { title: 't', onClose: (r) => reasons.push(r) });
  d.close();
  d.close();
  assert.equal(d.closed(), true);
  assert.equal(doc.querySelector('[data-dbx-dialog-backdrop]'), null);
  assert.deepEqual(reasons, [CLOSE_REASON.API], '重复 close 必须幂等，只回调一次');
});

// ============================================================
// B. 焦点管理
// ============================================================

await test('B.1 打开后聚焦第一个可聚焦控件', () => {
  const doc = makeDoc();
  const btn = doc.getElementById('opener');
  btn.focus();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] });
  assert.equal(doc.activeElement, d.buttons[0], '焦点应进入对话框');
});

await test('B.2 焦点在最后一个控件时 Tab 绕回第一个（焦点陷阱）', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] });
  const last = d.buttons[d.buttons.length - 1];
  last.focus();
  const ev = keyEvent(doc, 'Tab');
  last.dispatchEvent(ev);
  assert.equal(doc.activeElement, d.buttons[0], 'Tab 不该跑到对话框外面');
});

await test('B.3 焦点在第一个控件时 Shift+Tab 绕到最后一个', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] });
  d.buttons[0].focus();
  const ev = keyEvent(doc, 'Tab', { shiftKey: true });
  d.buttons[0].dispatchEvent(ev);
  assert.equal(doc.activeElement, d.buttons[d.buttons.length - 1]);
});

await test('B.4 焦点漏到页面背后时，Tab 会把它抓回对话框内', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }], initialFocusFirst: false });
  doc.getElementById('opener').focus();
  assert.notEqual(doc.activeElement, d.panel);
  const ev = keyEvent(doc, 'Tab');
  d.panel.dispatchEvent(ev);
  assert.equal(doc.activeElement, d.buttons[0], '绝不能让 Tab 停留在页面背后');
});

await test('B.5 关闭后焦点归还给触发元素', () => {
  const doc = makeDoc();
  const opener = doc.getElementById('opener');
  opener.focus();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }] });
  assert.equal(doc.activeElement, d.buttons[0]);
  d.close(CLOSE_REASON.API);
  assert.equal(doc.activeElement, opener, '键盘用户不该掉回页面顶部');
});

await test('B.6 触发元素已被移除时关闭不崩（焦点回退到 body）', () => {
  const doc = makeDoc();
  const opener = doc.getElementById('opener');
  opener.focus();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }] });
  opener.remove();
  assert.doesNotThrow(() => d.close());
  assert.equal(d.closed(), true);
});

await test('B.7 getFocusableElements 跳过 disabled 与 aria-hidden 元素', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: 't' });
  const box = doc.createElement('div');
  box.innerHTML = '<button id="ok1">ok</button><button id="dis" disabled>x</button><span aria-hidden="true" tabindex="0">hidden</span><a id="lnk" href="#x">l</a>';
  d.body.appendChild(box);
  const ids = getFocusableElements(d.panel).map((el) => el.id).filter(Boolean);
  assert.ok(ids.includes('ok1'));
  assert.ok(!ids.includes('dis'), 'disabled 按钮不可聚焦');
  assert.ok(!ids.includes('hidden'), 'aria-hidden 元素不该参与焦点循环');
  assert.ok(ids.includes('lnk'));
});

// ============================================================
// C. ESC 与遮罩
// ============================================================

await test('C.1 ESC 关闭并回报 reason=escape', () => {
  const doc = makeDoc();
  let got = null;
  const d = openDialog(doc, { title: 't', onClose: (r) => (got = r) });
  d.panel.dispatchEvent(keyEvent(doc, 'Escape'));
  assert.equal(got, CLOSE_REASON.ESCAPE);
  assert.equal(d.closed(), true);
});

await test('C.2 escapable=false 时 ESC 不关闭（避免误按丢掉已勾好的字段）', () => {
  const doc = makeDoc();
  let closed = false;
  const d = openDialog(doc, { title: 't', escapable: false, onClose: () => (closed = true) });
  d.panel.dispatchEvent(keyEvent(doc, 'Escape'));
  assert.equal(closed, false);
  assert.equal(d.closed(), false);
});

await test('C.3 backdrop=close：点遮罩关闭，点面板内部不关闭', () => {
  const doc = makeDoc();
  const reasons = [];
  const d = openDialog(doc, { title: 't', onClose: (r) => reasons.push(r) });
  d.panel.dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: true }));
  assert.deepEqual(reasons, [], '点面板内部不该关闭');
  d.overlay.dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: false }));
  assert.deepEqual(reasons, [CLOSE_REASON.BACKDROP]);
});

await test('C.4 backdrop=none：点遮罩不关闭（断点恢复框必须如此，误点等于继续抓取）', () => {
  const doc = makeDoc();
  let closed = false;
  const d = openDialog(doc, { title: 't', backdrop: 'none', onClose: () => (closed = true) });
  d.overlay.dispatchEvent(new doc.defaultView.MouseEvent('click', { bubbles: false }));
  assert.equal(closed, false);
  assert.equal(d.closed(), false);
});

// ============================================================
// D. 动作按钮与 busy 态
// ============================================================

await test('D.1 点击动作按钮携带 value 关闭', () => {
  const doc = makeDoc();
  const seen = [];
  const d = openDialog(doc, {
    title: 't',
    actions: [
      { value: 'cancel', label: '取消导出' },
      { value: 'ok', label: '确认导出', kind: 'primary' },
    ],
    onClose: (reason, action) => seen.push([reason, action && action.value]),
  });
  d.buttons[1].click();
  assert.deepEqual(seen, [[CLOSE_REASON.ACTION, 'ok']]);
});

await test('D.2 primary 动作带 data-dbx-primary 标记（样式与"默认动作"可被测试/屏幕阅读器识别）', () => {
  const doc = makeDoc();
  const d = openDialog(doc, {
    title: 't',
    actions: [
      { value: 'a', label: 'A' },
      { value: 'b', label: 'B', kind: 'primary' },
    ],
  });
  assert.equal(d.buttons[0].hasAttribute('data-dbx-primary'), false);
  assert.equal(d.buttons[1].getAttribute('data-dbx-primary'), '1');
});

await test('D.3 setBusy 禁用全部按钮并标 aria-busy，恢复时不动原本就禁用的按钮', () => {
  const doc = makeDoc();
  const d = openDialog(doc, { title: 't', actions: [{ value: 'a', label: 'A' }] });
  const extra = doc.createElement('button');
  extra.disabled = true;
  extra.id = 'was-disabled';
  d.footer.appendChild(extra);
  d.setBusy(true);
  assert.equal(d.panel.getAttribute('aria-busy'), 'true');
  assert.equal(d.buttons[0].disabled, true);
  d.setBusy(false);
  assert.equal(d.buttons[0].disabled, false, '可点的按钮要恢复');
  assert.equal(extra.disabled, true, '原本禁用的必须保持禁用');
  assert.equal(d.panel.getAttribute('aria-busy'), 'false');
});

// ============================================================
// E. 复选组
// ============================================================

const fieldOptions = [
  { key: 'title', label: '标题 / Name', required: true },
  { key: 'link', label: '链接 / Link', required: true },
  { key: 'year', label: '年份 / Year' },
  { key: 'tags', label: '标签 / Tags' },
  { key: 'intro', label: '简介 / Intro' },
];

await test('E.1 默认全选，selectedValues 与 options 顺序一致', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions });
  assert.deepEqual(cbl.selectedValues(), fieldOptions.map((o) => o.key));
});

await test('E.2 传入 checked 时按指定集合初始化，required 仍强制勾选', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions, checked: ['year'] });
  assert.deepEqual(cbl.selectedValues(), ['title', 'link', 'year'], '必需项不能被初始集合漏掉');
});

await test('E.3 全不选 / 反选都不会清掉必需项（否则 Notion 导入缺关键列）', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions });
  cbl.setAll(false);
  assert.deepEqual(cbl.selectedValues(), ['title', 'link']);
  cbl.invert();
  assert.deepEqual(cbl.selectedValues(), ['title', 'link', 'year', 'tags', 'intro'], '反选后必需项仍在');
  cbl.setAll(true);
  assert.equal(cbl.count().selected, 5);
});

await test('E.4 required 项渲染为 disabled + 文案标注 (必需)', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions });
  const titleInput = cbl.inputs.find((i) => i.value === 'title');
  assert.equal(titleInput.disabled, true);
  assert.equal(titleInput.getAttribute('data-dbx-required'), '1');
  assert.match(cbl.labels.get('title').textContent, /标题 \/ Name \(必需\)/);
  const yearInput = cbl.inputs.find((i) => i.value === 'year');
  assert.equal(yearInput.disabled, false);
});

await test('E.5 apply() 按集合设置勾选，未知 key 被忽略', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions, checked: [] });
  cbl.apply(['tags', 'nope-not-exist']);
  assert.deepEqual(cbl.selectedValues(), ['title', 'link', 'tags']);
});

await test('E.6 工具栏计数随用户勾选变化更新', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions });
  const counter = cbl.container.querySelector('[data-dbx-count]');
  assert.match(counter.textContent, /已选 5\/5/);
  const year = cbl.inputs.find((i) => i.value === 'year');
  year.checked = false;
  year.dispatchEvent(new doc.defaultView.Event('change', { bubbles: true }));
  assert.match(counter.textContent, /已选 4\/5/, 'change 后计数必须刷新');
});

await test('E.7 工具栏按钮通过 data-dbx-action 暴露语义（测试与自动化都靠它，不靠中文文案）', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions });
  const btns = [...cbl.container.querySelectorAll('[data-dbx-action]')].map((b) => b.getAttribute('data-dbx-action'));
  assert.deepEqual(btns, ['select-all', 'select-none', 'invert']);
  const invert = cbl.container.querySelector('[data-dbx-action="invert"]');
  invert.click();
  assert.deepEqual(cbl.selectedValues(), ['title', 'link'], '点"反选"后只剩必需项');
});

await test('E.8 单个复选框可被直接点击（label 包裹，鼠标点文字也生效）', () => {
  const doc = makeDoc();
  const cbl = createCheckboxList(doc, { options: fieldOptions, checked: [] });
  const row = cbl.labels.get('intro');
  assert.equal(row.tagName, 'LABEL', '必须用 label 包裹 input，否则点文字不勾选');
  const input = row.querySelector('input');
  assert.equal(input.checked, false);
  input.click();
  assert.equal(input.checked, true);
});

// ============================================================
// F. 记住上次选择
// ============================================================

class FakeStorage {
  constructor(options = {}) {
    this.map = new Map();
    this.throwOnSet = !!options.throwOnSet;
    this.throwOnGet = !!options.throwOnGet;
    this.throwOnRemove = !!options.throwOnRemove;
  }
  getItem(k) {
    if (this.throwOnGet) throw new Error('SecurityError: storage disabled');
    return this.map.has(k) ? this.map.get(k) : null;
  }
  setItem(k, v) {
    if (this.throwOnSet) {
      const e = new Error('QuotaExceededError');
      e.name = 'QuotaExceededError';
      throw e;
    }
    this.map.set(k, String(v));
  }
  removeItem(k) {
    if (this.throwOnRemove) throw new Error('remove failed');
    this.map.delete(k);
  }
}

await test('F.1 没有存档时返回 ok:false / values:null（回落默认全选）', () => {
  const mem = createSelectionMemory(new FakeStorage(), { key: 'k', schemaVersion: 1, requiredIds: ['title'] });
  const r = mem.load(['title', 'year']);
  assert.equal(r.ok, false);
  assert.equal(r.values, null);
  assert.equal(r.reason, 'empty');
});

await test('F.2 保存后读取一致，且 savedAt/schemaVersion 落盘', () => {
  const storage = new FakeStorage();
  const mem = createSelectionMemory(storage, { key: 'prefs', schemaVersion: 3 });
  const res = mem.save(['title', 'year']);
  assert.equal(res.ok, true);
  const raw = JSON.parse(storage.getItem('prefs'));
  assert.equal(raw.schemaVersion, 3);
  assert.ok(typeof raw.savedAt === 'string' && raw.savedAt.length > 0);
  const back = mem.load(['title', 'year', 'tags']);
  assert.equal(back.ok, true);
  assert.deepEqual([...back.values].sort(), ['title', 'year']);
});

await test('F.3 schemaVersion 变化时整份丢弃（字段表改了，老选择没有意义）', () => {
  const storage = new FakeStorage();
  const v1 = createSelectionMemory(storage, { key: 'p', schemaVersion: 1 });
  v1.save(['year']);
  const notices = [];
  const v2 = createSelectionMemory(storage, { key: 'p', schemaVersion: 2, onNotice: (m) => notices.push(m) });
  const r = v2.load(['year']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'schema-version');
  assert.equal(notices.length, 1, '要给用户可见提示，不能静默换默认值');
});

await test('F.4 只剔除 schema 里已不存在的字段，其余保留；requiredIds 强制并回', () => {
  const storage = new FakeStorage();
  const mem = createSelectionMemory(storage, { key: 'p', schemaVersion: 1, requiredIds: ['title'] });
  mem.save(['gone-field', 'year', 'tags']);
  const r = mem.load(['title', 'year', 'tags']);
  assert.equal(r.ok, true);
  assert.deepEqual([...r.values].sort(), ['tags', 'title', 'year'], 'title 虽未存档也要并回');
  assert.deepEqual(r.dropped, ['gone-field']);
});

await test('F.5 剔除后什么都不剩 → 视为无记忆（不能给用户一份只剩必需列的空选择）', () => {
  const storage = new FakeStorage();
  const mem = createSelectionMemory(storage, { key: 'p', schemaVersion: 1 });
  mem.save(['deleted-a', 'deleted-b']);
  const r = mem.load(['title']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty-after-filter');
  assert.equal(r.values, null);
});

await test('F.6 存档损坏（非 JSON / 非对象）不抛异常，只报告 malformed', () => {
  const storage = new FakeStorage();
  storage.setItem('p', '{坏掉的 JSON');
  const mem = createSelectionMemory(storage, { key: 'p', schemaVersion: 1 });
  assert.doesNotThrow(() => {
    const r = mem.load(['title']);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'malformed');
  });
  storage.setItem('p', JSON.stringify({ schemaVersion: 1, values: '不是数组' }));
  const r2 = mem.load(['title']);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'malformed');
});

await test('F.7 配额写不进去只降级为提示，绝不抛异常打断导出', () => {
  const notices = [];
  const mem = createSelectionMemory(new FakeStorage({ throwOnSet: true }), {
    key: 'p',
    schemaVersion: 1,
    onNotice: (m) => notices.push(m),
  });
  let res;
  assert.doesNotThrow(() => {
    res = mem.save(['title']);
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'write-error');
  assert.equal(notices.length, 1);
});

await test('F.8 读取抛错（隐私模式 / SecurityError）安全降级', () => {
  const mem = createSelectionMemory(new FakeStorage({ throwOnGet: true }), { key: 'p' });
  const r = mem.load(['title']);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'read-error');
  assert.ok(r.error.includes('SecurityError'));
});

await test('F.9 storage 为 null/undefined 时 load/save/clear 全部安全', () => {
  for (const storage of [null, undefined, {}]) {
    const mem = createSelectionMemory(storage, { key: 'p' });
    assert.equal(mem.load(['a']).ok, false);
    assert.equal(mem.save(['a']).ok, false);
    assert.equal(mem.clear().ok === true || mem.clear().ok === false, true);
  }
});

await test('F.10 clear() 移除键；removeItem 抛错也不崩', () => {
  const storage = new FakeStorage();
  const mem = createSelectionMemory(storage, { key: 'p', schemaVersion: 1 });
  mem.save(['title']);
  assert.equal(mem.clear().ok, true);
  assert.equal(storage.getItem('p'), null);
  const mem2 = createSelectionMemory(new FakeStorage({ throwOnRemove: true }), { key: 'p' });
  assert.doesNotThrow(() => assert.equal(mem2.clear().ok, false));
});

// ============================================================
// G. 格式选择优先级与旧版存档兼容（PR #7 遗留问题 3）
//    旧行为：只要 localStorage 有历史就无条件用历史 → 面板里明确选了「只导出 Notion」
//    也会被改回上次的 6 个格式，等于"点一个格式结果下了一堆文件"。
// ============================================================
console.log('\n--- G. 格式选择优先级 ---');

const KEYS = ['spreadsheet', 'notion', 'obsidian', 'json', 'xlsx', 'docx'];

await test('G.1 明确选择优先于历史（这是本轮修的主案）', () => {
  const r = resolveFormatSelection({
    allKeys: KEYS,
    explicit: 'notion',
    remembered: new Set(['spreadsheet', 'obsidian', 'json']),
  });
  assert.deepEqual([...r.values], ['notion']);
  assert.equal(r.source, 'explicit');
});

await test('G.2 没有明确选择时才用历史', () => {
  const r = resolveFormatSelection({
    allKeys: KEYS,
    explicit: null,
    remembered: new Set(['xlsx']),
    legacy: ['json'],
  });
  assert.deepEqual([...r.values], ['xlsx']);
  assert.equal(r.source, 'history');
});

await test('G.3 历史里残留的已删除格式被剔除（不能勾出一个不存在的选项）', () => {
  const r = resolveFormatSelection({
    allKeys: KEYS,
    remembered: new Set(['xlsx', 'ftp', 'csv']),
  });
  assert.deepEqual([...r.values], ['xlsx']);
});

await test('G.4 历史是空集时不算"有记忆"，要落到默认而不是产出一份空勾选', () => {
  const r = resolveFormatSelection({ allKeys: KEYS, remembered: new Set(), defaults: () => new Set(KEYS) });
  assert.equal(r.source, 'default');
  assert.equal(r.values.size, KEYS.length);
});

await test('G.5 默认值支持函数形态（"面板选了全部"时给全部）', () => {
  const r = resolveFormatSelection({
    allKeys: KEYS,
    defaults: (all) => new Set(all),
  });
  assert.equal(r.source, 'default');
  assert.deepEqual([...r.values], KEYS);
});

await test('G.6 未知/非法的 explicit 值不覆盖任何东西', () => {
  const r = resolveFormatSelection({ allKeys: KEYS, explicit: 'ftp', remembered: new Set(['json']) });
  assert.deepEqual([...r.values], ['json']);
  assert.equal(r.source, 'history');
  const r2 = resolveFormatSelection({ allKeys: KEYS, explicit: undefined, remembered: null });
  assert.equal(r2.source, 'default');
});

// ---------- 旧版 localStorage 兼容 ----------
await test('G.7 旧版裸数组 / 逗号串 / 单字符串 / 字符串套 JSON 都能读出来', () => {
  assert.deepEqual(normalizeLegacyFormatSelection('["obsidian","json"]', KEYS), ['obsidian', 'json']);
  assert.deepEqual(normalizeLegacyFormatSelection('json', KEYS), ['json']);
  assert.deepEqual(normalizeLegacyFormatSelection('json,xlsx', KEYS), ['json', 'xlsx']);
  assert.deepEqual(normalizeLegacyFormatSelection(['notion'], KEYS), ['notion']);
});

await test('G.8 旧值改名映射（csv→spreadsheet、excel→xlsx），未知值丢弃', () => {
  const aliases = { csv: 'spreadsheet', excel: 'xlsx' };
  assert.deepEqual(normalizeLegacyFormatSelection('csv,excel,bogus', KEYS, aliases), ['spreadsheet', 'xlsx']);
  // 去重：'csv,spreadsheet' 映射后是同一个键，不能出现两次
  assert.deepEqual(normalizeLegacyFormatSelection('csv,spreadsheet', KEYS, aliases), ['spreadsheet']);
});

await test('G.9 脏输入一律安全降级为空（不能抛异常把导出流程带崩）', () => {
  for (const raw of [null, undefined, 0, 42, true, {}, [], '', '   ', '[]', '{}', '"json"', ['a', 1, null], { values: 'nope' }]) {
    assert.doesNotThrow(() => normalizeLegacyFormatSelection(raw, KEYS), `不应抛异常：${JSON.stringify(raw)}`);
  }
  assert.deepEqual(normalizeLegacyFormatSelection({ schemaVersion: 1, values: ['json'] }, KEYS), ['json']);
});

await test('G.10 v2 存档与 legacy 存档同时存在时以 v2 为准（迁移不能反向覆盖新数据）', () => {
  const r = resolveFormatSelection({
    allKeys: KEYS,
    remembered: new Set(['docx']),
    legacy: ['json', 'xlsx'],
  });
  assert.equal(r.source, 'history');
  assert.deepEqual([...r.values], ['docx']);
});

await test('G.11 allKeys 为空时不得凭空造出勾选（防止把空列表当"全选"）', () => {
  const r = resolveFormatSelection({ allKeys: [], remembered: new Set(['json']), defaults: () => new Set(['json']) });
  assert.equal(r.values.size, 0);
});

console.log('\n--- H. 提交前校验（第 10 轮 §一-4：空选择必须拦住开始） ---');

await test('H.1 validate 返回文案时对话框不关闭、按钮回调不触发、错误可见', () => {
  const doc = makeDoc();
  let closed = 0;
  const handle = openDialog(doc, {
    title: '选择范围',
    actions: [
      { value: 'cancel', label: '取消', kind: 'secondary' },
      { value: 'ok', label: '开始备份', kind: 'primary' },
    ],
    validate: () => '至少选一个收藏状态',
    onClose: () => {
      closed += 1;
    },
  });
  const primary = handle.panel.querySelector('[data-dbx-action="ok"]');
  primary.click();
  assert.equal(closed, 0, '校验不通过却关闭了对话框 = 用户以为开始了');
  assert.ok(doc.querySelector('[data-dbx-dialog-backdrop]'), '遮罩必须还在');
  const err = handle.panel.querySelector('[data-dbx-dialog-error]');
  assert.ok(err, '错误提示节点必须存在');
  assert.equal(err.textContent, '至少选一个收藏状态');
  assert.equal(err.getAttribute('role'), 'alert');
  assert.equal(err.style.display, 'block');
});

await test('H.2 校验通过后照常关闭，错误提示清空', () => {
  const doc = makeDoc();
  let reason = null;
  let action = null;
  const handle = openDialog(doc, {
    title: 't',
    contentNodes: [doc.createElement('div')],
    actions: [{ value: 'ok', label: '开始', kind: 'primary' }],
    validate: () => '',
    onClose: (r, a) => {
      reason = r;
      action = a;
    },
  });
  handle.showError('先制造一条错误');
  assert.equal(handle.errorEl.style.display, 'block');
  handle.panel.querySelector('[data-dbx-action="ok"]').click();
  assert.equal(reason, CLOSE_REASON.ACTION);
  assert.equal(action.value, 'ok');
  assert.equal(handle.closed(), true);
});

await test('H.3 取消/ESC/背景点击不受校验影响（拦住"开始"不能顺手拦住"退出"）', () => {
  const doc = makeDoc();
  const seen = [];
  const handle = openDialog(doc, {
    title: 't',
    actions: [
      { value: 'cancel', label: '取消', kind: 'secondary' },
      { value: 'ok', label: '开始', kind: 'primary' },
    ],
    validate: () => '不许开始',
    onClose: (r, a) => seen.push(a ? a.value : r),
  });
  handle.panel.querySelector('[data-dbx-action="cancel"]').click();
  assert.deepEqual(seen, ['cancel'], JSON.stringify(seen));
  assert.equal(handle.closed(), true);
});

await test('H.4 validate 抛异常也当成"不许提交"（宁可拦住也不能带着坏选择开跑）', () => {
  const doc = makeDoc();
  let closed = false;
  const handle = openDialog(doc, {
    title: 't',
    actions: [{ value: 'ok', label: '开始', kind: 'primary' }],
    validate: () => {
      throw new Error('装配层算错了');
    },
    onClose: () => {
      closed = true;
    },
  });
  handle.panel.querySelector('[data-dbx-action="ok"]').click();
  assert.equal(closed, false);
  assert.match(handle.errorEl.textContent, /装配层算错了/);
});

await test('H.5 复选组工具条给出 全选 / 全不选（清空）两个入口', () => {
  const doc = makeDoc();
  const group = createCheckboxList(doc, {
    options: ['想读', '在读', '读过'].map((label, i) => ({ key: `b${i}`, label })),
    checked: ['b0', 'b1', 'b2'],
  });
  const bar = group.container.querySelector('[data-dbx-toolbar]');
  const texts = [...bar.querySelectorAll('button')].map((b) => b.textContent);
  assert.deepEqual(texts, ['全选', '全不选', '反选']);
  bar.querySelector('button:nth-child(2)').click();
  assert.deepEqual(group.selectedValues(), [], '「全不选」就是清空');
  bar.querySelector('button:nth-child(1)').click();
  assert.deepEqual(group.selectedValues(), ['b0', 'b1', 'b2']);
});

console.log(`\n===== 模态框可访问性测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') console.log(`  ✗ ${r.name}: ${r.error}`);
  });
  process.exit(1);
} else {
  console.log('所有模态框测试通过。\n');
}
