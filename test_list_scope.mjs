// ============================================================
// src/list-scope.mjs 单元测试（P1-16 列表容器限定）
//
// 用真实的 e2e 夹具 + 内联构造的 DOM 两种输入，确保既有"线上结构"也有"边界结构"。
// 端到端接线（parseCurrentPageItems 真的用上了它）由 test_e2e.mjs 的 E2E.25 覆盖。
// ============================================================

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';
import { pickListScope, describeListScope, LIST_CONTAINER_SELECTORS, SUBJECT_ANCHOR_SELECTOR } from './src/list-scope.mjs';

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed += 1;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed += 1;
    results.push({ name, status: 'FAIL', error: error.message });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

const FIXTURE_DIR = path.join('tests', 'fixtures', 'e2e');
const loadFixture = (name) => fs.readFileSync(path.join(FIXTURE_DIR, name), 'utf-8');
const docOf = (html) => new JSDOM(html, { url: 'https://book.douban.com/people/123/collect' }).window.document;
const docFile = (name) => docOf(loadFixture(name));

function hrefs(anchors) {
  return anchors.map((a) => a.getAttribute('href'));
}

// ============================================================
// A. 已知结构：限定到列表容器
// ============================================================

await test('A.1 污染页只保留 .grid-view 内的条目链接，侧栏/页脚/评论链接被忽略', () => {
  const doc = docFile('book-list-polluted.html');
  const scope = pickListScope(doc);
  assert.equal(scope.scoped, true, '应命中已知容器而不是退回全页');
  assert.equal(scope.selector, '.grid-view');
  // 每条条目有封面 + 标题两个 subject 链接
  assert.equal(scope.anchors.length, 4, `容器内应有 4 个锚点，实际 ${scope.anchors.length}`);
  assert.equal(scope.scannedTotal, 9, '全篇共 9 个 subject 链接');
  assert.equal(scope.droppedOutside, 5, '侧栏 3 + 页脚 1 + 评论 1 = 5 个应被忽略');
});

await test('A.2 被忽略的确实是容器外那些链接（不是随便砍掉 N 个）', () => {
  const doc = docFile('book-list-polluted.html');
  const scope = pickListScope(doc);
  const kept = hrefs(scope.anchors);
  assert.ok(kept.every((h) => /10000[12]/.test(h)), `保留的都应是列表内条目，实际 ${kept.join(' ')}`);
  const all = hrefs(Array.from(doc.querySelectorAll(SUBJECT_ANCHOR_SELECTOR)));
  const dropped = all.filter((h) => !kept.includes(h));
  assert.equal(dropped.length, 5);
  assert.ok(dropped.some((h) => h.includes('900001')), '侧栏推荐 A 必须被忽略');
  assert.ok(dropped.some((h) => h.includes('900009')), '页脚条目必须被忽略');
  assert.ok(dropped.some((h) => h.includes('800001')), '评论里的电影链接必须被忽略');
});

await test('A.3 结果按文档顺序输出（同一选择器命中多个元素也不会乱序）', () => {
  const doc = docFile('book-list-many.html');
  const scope = pickListScope(doc);
  const ids = hrefs(scope.anchors)
    .map((h) => (h.match(/subject\/(\d+)/) || [])[1])
    .filter(Boolean);
  // 封面链接先于标题链接，条目按 100001..100008 排列
  assert.deepEqual(ids.slice(0, 4), ['100001', '100001', '100002', '100002']);
  assert.equal(new Set(ids).size, 8, '8 条都应在');
});

await test('A.4 干净页（无侧栏污染）不丢任何条目', () => {
  const doc = docFile('book-list.html');
  const scope = pickListScope(doc);
  assert.equal(scope.scoped, true);
  assert.equal(scope.droppedOutside, 0);
  assert.equal(scope.anchors.length, 4);
});

// ============================================================
// B. 未知结构：必须退回全页扫描
// ============================================================

await test('B.1 豆瓣改版（候选容器全部失效）→ 退回整篇扫描，一条都不丢', () => {
  const doc = docFile('book-list-unknown-structure.html');
  const scope = pickListScope(doc);
  assert.equal(scope.scoped, false, '没命中任何候选容器时必须走兜底');
  assert.equal(scope.container, null);
  assert.equal(scope.selector, null);
  assert.equal(scope.anchors.length, 3, '兜底要拿到全页 3 条，而不是 0 条');
  assert.equal(scope.droppedOutside, 0, '兜底不做任何过滤');
});

await test('B.2 兜底路径可被 UI 文案识别（不能让用户以为已经限定过容器）', () => {
  const doc = docFile('book-list-unknown-structure.html');
  const text = describeListScope(pickListScope(doc));
  assert.match(text, /未识别到列表容器/);
  assert.match(text, /全页/);
});

await test('B.3 空文档 / 无 subject 链接的文档不崩', () => {
  const empty = docOf('<html><body><div id="content">什么都没有</div></body></html>');
  const scope = pickListScope(empty);
  assert.equal(scope.scoped, false);
  assert.deepEqual(scope.anchors, []);
  assert.equal(scope.scannedTotal, 0);
});

await test('B.4 root 为 null / 非 DOM 对象时安全返回空结果', () => {
  for (const bad of [null, undefined, {}, 'string', 0]) {
    const scope = pickListScope(bad);
    assert.equal(scope.scoped, false);
    assert.deepEqual(scope.anchors, []);
    assert.equal(scope.droppedOutside, 0);
  }
});

// ============================================================
// C. 选择器策略
// ============================================================

await test('C.1 同选择器命中多个元素时合并计数（多个 li 才是真正的列表）', () => {
  const doc = docOf(`
    <div id="content">
      <ul class="item-list">
        <li><a href="https://book.douban.com/subject/11/">一</a></li>
        <li><a href="https://book.douban.com/subject/12/">二</a></li>
        <li><a href="https://book.douban.com/subject/13/">三</a></li>
      </ul>
      <div class="grid-view"><a href="https://book.douban.com/subject/21/">单条推荐</a></div>
    </div>`);
  const scope = pickListScope(doc);
  assert.equal(scope.selector, 'ul.item-list', '应选条目更多的那组容器');
  assert.equal(scope.anchors.length, 3);
  assert.equal(scope.containers.length, 1);
});

await test('C.2 多个同类容器（分页块）全部纳入，而不是只取第一个', () => {
  const doc = docOf(`
    <div class="grid-view">
      <a href="https://book.douban.com/subject/31/">a</a>
      <a href="https://book.douban.com/subject/32/">b</a>
    </div>
    <div class="grid-view">
      <a href="https://book.douban.com/subject/33/">c</a>
    </div>`);
  const scope = pickListScope(doc);
  assert.equal(scope.containers.length, 2);
  assert.equal(scope.anchors.length, 3);
});

await test('C.3 嵌套容器不会重复计数（同一锚点只出现一次）', () => {
  const doc = docOf(`
    <div class="grid-view">
      <div class="item"><a href="https://book.douban.com/subject/41/">a</a></div>
      <div class="item"><a href="https://book.douban.com/subject/42/">b</a></div>
    </div>`);
  const byGridView = pickListScope(doc);
  assert.equal(byGridView.anchors.length, 2);
  assert.equal(new Set(byGridView.anchors).size, 2);
});

await test('C.4 自定义 selectors 优先于默认列表（留给后续适配新结构，不必改生产代码）', () => {
  const doc = docFile('book-list-unknown-structure.html');
  const scope = pickListScope(doc, { selectors: ['.new-douban-cards-2027'] });
  assert.equal(scope.scoped, true);
  assert.equal(scope.selector, '.new-douban-cards-2027');
  assert.equal(scope.anchors.length, 3);
});

await test('C.5 页面级元素（body / #aside / #footer）即使匹配选择器也不会被当成列表容器', () => {
  const doc = docOf(`
    <body><div id="aside"><a href="https://book.douban.com/subject/51/">侧栏</a></div>
    <div class="items"><a href="https://book.douban.com/subject/52/">列表</a></div></body>`);
  const scope = pickListScope(doc, { selectors: ['#aside', 'body', '.items'] });
  assert.equal(scope.selector, '.items', '侧栏与 body 必须被排除');
  assert.equal(scope.droppedOutside, 1);
});

await test('C.6 默认候选列表是只读的（Object.freeze，防止运行时被别处改写）', () => {
  assert.equal(Object.isFrozen(LIST_CONTAINER_SELECTORS), true);
  assert.ok(LIST_CONTAINER_SELECTORS.includes('ul.item-list'));
});

// ============================================================
// D. 文案
// ============================================================

await test('D.1 限定成功且忽略过外部链接时，文案如实报告数量', () => {
  const doc = docFile('book-list-polluted.html');
  const text = describeListScope(pickListScope(doc));
  assert.match(text, /列表容器：\.grid-view/);
  assert.match(text, /忽略容器外 5 个/);
});

await test('D.2 限定成功且没有忽略任何链接时，不出现"忽略"字样（避免误导）', () => {
  const doc = docFile('book-list.html');
  const text = describeListScope(pickListScope(doc));
  assert.match(text, /列表容器/);
  assert.doesNotMatch(text, /忽略/);
});

await test('D.3 describeListScope 接收 null 不崩', () => {
  assert.equal(typeof describeListScope(null), 'string');
  assert.equal(typeof describeListScope(undefined), 'string');
});

console.log(`\n===== 列表容器限定测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') console.log(`  ✗ ${r.name}: ${r.error}`);
  });
  process.exit(1);
} else {
  console.log('所有列表容器限定测试通过。\n');
}
