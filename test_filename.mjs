// 文件名清理与日记导出命名（阶段 1 附带修复 P1-8）
//
// P1-8 的原始问题：
//   1. `sanitizeFileName` 用 `.slice(0, 80)` 按 UTF-16 码元截断 → 标题含 emoji 时会切出
//      **孤立代理项**，文件名在部分系统上直接损坏；
//   2. 未处理 Windows 保留名（CON/PRN/NUL/COM1…）与结尾的点号/空格；
//   3. `export-builder.mjs` 里另写了一份 `slice(0, 60)`，两处规则不一致（同一篇日记
//      在 Obsidian 单文件与日记独立文件两条路径上可能得到不同文件名）。
// 现在全仓库只有 note-parser 里的一个实现，导出层调用它。

import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

import {
  normalizeFileBaseName,
  buildNoteFileName,
  sanitizeFileName,
  parseNoteItems,
  parseNoteDetail,
  PARSE_STATUS,
} from './src/note-parser.mjs';
import { buildObsidianMd } from './src/export-builder.mjs';

const results = [];

function test(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.log(`  ✗ ${name}: ${error.message}`);
  }
}

// 判断字符串里是否存在孤立代理项（文件名损坏的根因）
function hasLoneSurrogate(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = str.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

const EMOJI_TITLE = '🌸 春天的第一次搬家 🎉 很长很长很长很长很长很长很长很长很长很长' +
  '很长很长很长很长很长很长很长很长很长很长很长很长很长🐣🐥🐤 结束';

// ============================================================
// A. normalizeFileBaseName
// ============================================================

console.log('\n--- A. 文件名主干清理 ---');

await test('A.1 非法字符被替换，空白被压缩', () => {
  const out = normalizeFileBaseName('a/b:c*d?e"f<g>h|i   j');
  assert.ok(!/[\\/:*?"<>|]/.test(out), `仍含非法字符：${out}`);
  assert.ok(!out.includes('  '), '连续空白应压缩');
});

await test('A.2 控制字符被剥掉（详情页标题里可能出现 \\u0000-\\u001f）', () => {
  const out = normalizeFileBaseName('标题\u0000\u0007\u001f尾巴');
  assert.ok(!/[\u0000-\u001f]/.test(out), `仍含控制字符：${JSON.stringify(out)}`);
});

await test('A.3 按码点截断，绝不产生孤立代理项（P1-8 主问题）', () => {
  const out = normalizeFileBaseName(EMOJI_TITLE, { maxLen: 12 });
  assert.ok(!hasLoneSurrogate(out), `出现孤立代理项：${JSON.stringify(out)}`);
  assert.equal(Array.from(out).length <= 12, true, '应按码点计数截断');
  // 恰好落在代理对中间的位置也要安全
  const tricky = '🐣'.repeat(50);
  for (let max = 1; max <= 10; max++) {
    const cut = normalizeFileBaseName(tricky, { maxLen: max });
    assert.ok(!hasLoneSurrogate(cut), `maxLen=${max} 时损坏：${JSON.stringify(cut)}`);
  }
});

await test('A.4 结尾的点号与空格被去掉（Windows 不允许）', () => {
  assert.equal(normalizeFileBaseName('标题...   '), '标题');
  assert.equal(normalizeFileBaseName('a. . '), 'a');
});

await test('A.5 Windows 保留名被加前缀（CON → _CON，含带后缀形式）', () => {
  ['CON', 'con', 'PRN.txt', 'nul', 'COM1', 'lpt9.zip'].forEach((name) => {
    const out = normalizeFileBaseName(name);
    assert.notEqual(out, name, `${name} 不应原样输出`);
    assert.ok(out.startsWith('_'), `${name} 应加下划线前缀，实际 ${out}`);
  });
  assert.equal(normalizeFileBaseName('content'), 'content', '普通词不能被误伤');
});

await test('A.6 空/纯空白/异常输入退回 fallback', () => {
  assert.equal(normalizeFileBaseName('', { fallback: 'fb' }), 'fb');
  assert.equal(normalizeFileBaseName('   ', { fallback: 'fb' }), 'fb');
  assert.equal(normalizeFileBaseName('...', { fallback: 'fb' }), 'fb');
  assert.equal(normalizeFileBaseName(null, { fallback: 'fb' }), 'fb');
  assert.equal(normalizeFileBaseName(undefined, { fallback: 'fb' }), 'fb');
  assert.equal(normalizeFileBaseName(12345, { fallback: 'fb' }), '12345');
});

// ============================================================
// B. buildNoteFileName
// ============================================================

console.log('\n--- B. 日记文件名 ---');

await test('B.1 有标题时 = 标题主干 + 日记 ID（E2E.7 依赖 ID 后缀）', () => {
  assert.equal(buildNoteFileName({ title: '春天的第一次搬家', subjectId: '2001' }), '春天的第一次搬家-2001.md');
});

await test('B.2 无标题时退化为 日记-<ID>，且 ID 不会被追加两次', () => {
  assert.equal(buildNoteFileName({ title: '', subjectId: '1003' }, 2), '日记-1003.md');
  assert.equal(buildNoteFileName({ title: '   ', subjectId: '1003' }, 2), '日记-1003.md');
});

await test('B.3 同标题不同 ID 不重名，同 ID 不同标题也不混淆', () => {
  const a = buildNoteFileName({ title: '同名标题', subjectId: '2001' });
  const b = buildNoteFileName({ title: '同名标题', subjectId: '2002' });
  assert.notEqual(a, b);
});

await test('B.4 emoji 长标题生成的文件名完整可用', () => {
  const name = buildNoteFileName({ title: EMOJI_TITLE, subjectId: '9001' });
  assert.ok(!hasLoneSurrogate(name), `文件名含孤立代理项：${JSON.stringify(name)}`);
  assert.ok(name.endsWith('-9001.md'), `应保留 ID 后缀：${name}`);
});

await test('B.5 sanitizeFileName 保持向后兼容（旧调用点/旧测试仍可用）', () => {
  assert.equal(sanitizeFileName('正常标题', '1001', 0), '正常标题-1001.md');
  assert.equal(sanitizeFileName('', '1003', 2), '日记-1003.md');
  assert.ok(!/[\\/:*?"<>|]/.test(sanitizeFileName('非法/字符:*?"<>|', '1002', 1)));
});

// ============================================================
// C. 导出层与命名实现同源（P1-8 的"两处不一致"）
// ============================================================

console.log('\n--- C. 导出层共用同一实现 ---');

await test('C.1 buildObsidianMd 生成的日记文件名等于 buildNoteFileName', () => {
  const items = [
    { media: 'note', mediaType: 'note', subjectId: '2001', title: EMOJI_TITLE, fetchStatus: 'completed' },
    { media: 'note', mediaType: 'note', subjectId: '2002', title: '普通标题', fetchStatus: 'completed' },
  ];
  const files = buildObsidianMd(items);
  const expected = items.map((item, index) => buildNoteFileName(item, index));
  assert.deepEqual(files.map((f) => f.fileName), expected, '文件名应出自唯一实现');
});

await test('C.2 只有 media（没有 mediaType）的日记条目也会被拆成独立文件', () => {
  const files = buildObsidianMd([
    { media: 'note', subjectId: '3001', title: '仅 media 字段的日记', fetchStatus: 'completed' },
    { media: 'book', subjectId: '3002', title: '一本书', fetchStatus: 'completed' },
  ]);
  // 2026-12-16 起书影音不再合并成一个文件：一条 = 一篇 .md，外加每类型一个 .base 视图，
  // 所以 1 条日记 + 1 本书 = 3 个文件（日记、Douban/书/一本书.md、Douban/豆瓣书籍.base）。
  assert.equal(files.length, 3, JSON.stringify(files.map((f) => f.fileName)));
  assert.ok(files.some((f) => f.fileName === '仅 media 字段的日记-3001.md'), JSON.stringify(files.map((f) => f.fileName)));
  assert.ok(files.some((f) => f.fileName === 'Douban/书/一本书.md'), '条目应独立成篇并可预测路径');
});

// ============================================================
// D. 日记解析产出 media 真源（P0-2 的解析侧）
// ============================================================

console.log('\n--- D. 解析层写出 media ---');

function domOf(html) {
  return new JSDOM(html).window.document;
}

const LIST_HTML = `<!DOCTYPE html><html><body>
  <div class="note-container" id="note-4001">
    <div class="note-header-container">
      <h3><a href="https://www.douban.com/note/4001/">第一篇日记</a></h3>
      <span class="pub-date">2023-01-05</span>
    </div>
    <div class="note-summary">开头几句摘要</div>
  </div>
</body></html>`;

await test('D.1 parseNoteItems 产出的条目同时带 media 与 mediaType', () => {
  const doc = domOf(LIST_HTML);
  const result = parseNoteItems(doc, 'note');
  assert.equal(result.status, PARSE_STATUS.OK, `解析状态：${result.status}`);
  const item = result.items[0];
  assert.equal(item.media, 'note', 'P0-2：列表条目必须写 media，否则详情页分派永远走不到 parseNoteDetail');
  assert.equal(item.mediaType, 'note');
});

await test('D.2 parseNoteDetail 的三条返回路径都带 media', () => {
  const baseItem = { media: 'note', mediaType: 'note', subjectId: '4001', link: 'https://www.douban.com/note/4001/' };
  // 正常路径
  const okDoc = domOf(`<!DOCTYPE html><html><body>
    <div class="note-header-container"><h1>第一篇日记</h1><span class="pub-date">2023-01-05</span></div>
    <div id="note_full"><div class="note"><p>正文第一段</p></div></div>
  </body></html>`);
  const okItem = parseNoteDetail(okDoc, baseItem);
  assert.equal(okItem.media, 'note');
  assert.equal(okItem.fetchStatus, 'completed');
  assert.ok(okItem.bodyMarkdown.includes('正文第一段'), '正文必须被解析出来');
  // 标题缺失路径（failed）
  const noTitleDoc = domOf('<!DOCTYPE html><html><body><div id="note_full"><div class="note"><p>x</p></div></div></body></html>');
  const noTitle = parseNoteDetail(noTitleDoc, baseItem);
  assert.equal(noTitle.fetchStatus, 'failed', '标题缺失必须标 failed');
  assert.equal(noTitle.media, 'note');
  // 正文容器缺失路径（failed）
  const noBodyDoc = domOf('<!DOCTYPE html><html><body><h1>有标题</h1></body></html>');
  const noBody = parseNoteDetail(noBodyDoc, baseItem);
  assert.equal(noBody.fetchStatus, 'failed', '正文容器缺失必须标 failed');
  assert.equal(noBody.media, 'note');
});

// ============================================================
// 汇总
// ============================================================

const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;

console.log(`\n===== 文件名与日记命名测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  results
    .filter((r) => !r.ok)
    .forEach((r) => {
      console.log(`  ✗ ${r.name}`);
      console.log(`    ${String(r.error.message).split('\n').join('\n    ')}`);
    });
  process.exit(1);
}
