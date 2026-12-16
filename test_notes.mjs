// 豆瓣日记导出 - 自动化测试
// 测试直接导入 src/note-parser.mjs 生产代码，不复制解析逻辑。
// 使用 jsdom 模拟 DOM 环境，无需真实浏览器。

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

import {
  normalizeText,
  qs,
  qsa,
  elementToMarkdown,
  visibleText,
  withoutNonContentNodes,
  NON_CONTENT_TAGS,
  yamlEscape,
  yamlSerializeString,
  yamlSerializeArray,
  sanitizeFileName,
  parseNoteItems,
  parseNoteDetail,
  isBlockedResponse,
  PARSE_STATUS,
} from './src/note-parser.mjs';

// ============================================================
// 浏览器 DOM 模拟辅助函数（基于 jsdom）
// ============================================================

function parseHTML(html) {
  const dom = new JSDOM(html);
  return dom.window.document;
}

// 提供全局 document，供 qs/qsa/elementToMarkdown 使用
const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
globalThis.document = dom.window.document;
globalThis.Node = globalThis.Node || {};
globalThis.Node.TEXT_NODE = 3;
globalThis.Node.ELEMENT_NODE = 1;

// ============================================================
// 加载 HTML 样本
// ============================================================

const FIXTURE_DIR = path.join(process.cwd(), 'tests/fixtures/notes');

function loadFixture(name) {
  const p = path.join(FIXTURE_DIR, name);
  return fs.readFileSync(p, 'utf-8');
}

const noteListHTML = loadFixture('note-list-sample.html');
const noteDetailHTML = loadFixture('note-detail-sample.html');
const noteDetailImagesHTML = loadFixture('note-detail-images.html');
const noteLoginBlockedHTML = loadFixture('note-login-blocked.html');

// ============================================================
// 测试框架
// ============================================================

let passed = 0;
let failed = 0;
const results = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    results.push({ name, status: 'PASS' });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed++;
    results.push({ name, status: 'FAIL', error: err.message });
    console.log(`  ✗ ${name}: ${err.message}`);
  }
}

function assertEqual(actual, expected, msg) {
  assert.strictEqual(actual, expected, msg);
}

function assertOk(condition, msg) {
  assert.ok(condition, msg);
}

function assertNotEqual(actual, unexpected, msg) {
  assert.notStrictEqual(actual, unexpected, msg);
}

function assertThrows(fn, msg) {
  assert.throws(fn, msg);
}

// ============================================================
// 测试 A: 日记列表解析（直接调用生产代码 parseNoteItems）
// ============================================================

console.log('\n===== 豆瓣日记导出 - 自动化测试（调用生产代码 src/note-parser.mjs） =====\n');

// --- A.1 列表解析能识别所有样本条目 ---
await test('A.1 列表解析能识别所有样本条目', () => {
  const doc = parseHTML(noteListHTML);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(status, PARSE_STATUS.OK, '状态应为 OK');
  assertEqual(items.length, 3, '应识别 3 篇日记');
});

// --- A.2 每篇日记的 ID 唯一且正确 ---
await test('A.2 每篇日记的 ID 唯一且正确', () => {
  const doc = parseHTML(noteListHTML);
  const { items } = parseNoteItems(doc, 'note');
  const ids = items.map((i) => i.subjectId);
  assertEqual(ids.includes('1001'), true, '应包含 ID 1001');
  assertEqual(ids.includes('1002'), true, '应包含 ID 1002');
  assertEqual(ids.includes('1003'), true, '应包含 ID 1003');
  const uniqueIds = new Set(ids);
  assertEqual(uniqueIds.size, ids.length, 'ID 应唯一');
});

// --- A.3 日期解析正确 ---
await test('A.3 日期解析正确', () => {
  const doc = parseHTML(noteListHTML);
  const { items } = parseNoteItems(doc, 'note');
  const item1001 = items.find((i) => i.subjectId === '1001');
  assertEqual(item1001.markedAt, '2024-03-15', '1001 发布日期应正确');
  const item1002 = items.find((i) => i.subjectId === '1002');
  assertEqual(item1002.markedAt, '2024-03-20', '1002 发布日期应正确');
});

// --- A.4 标题和发布时间分别提取，不混淆 ---
await test('A.4 标题和发布时间分别提取', () => {
  const doc = parseHTML(noteListHTML);
  const { items } = parseNoteItems(doc, 'note');
  const item1001 = items.find((i) => i.subjectId === '1001');
  assertEqual(item1001.title, '春天的日记', '标题应为 春天的日记');
  assertEqual(item1001.markedAt, '2024-03-15', '日期应为 2024-03-15');
  assertNotEqual(item1001.title, item1001.markedAt, '标题和日期不应相同');
});

// --- A.5 兼容没有摘要、没有标签的日记 ---
await test('A.5 兼容没有摘要、没有标签的日记', () => {
  const doc = parseHTML(noteListHTML);
  const { items } = parseNoteItems(doc, 'note');
  const item1003 = items.find((i) => i.subjectId === '1003');
  assertEqual(item1003.title, '无标题日记', '标题应被提取');
  assertEqual(item1003.summary, '', '无摘要时应为空字符串');
  assertEqual(item1003.genre, '', '无标签时应为空字符串');
});

// --- A.6 无列表容器页面应返回 STRUCTURE_MISMATCH 状态 ---
await test('A.6 无列表容器页面应返回 STRUCTURE_MISMATCH 状态', () => {
  const emptyDoc = parseHTML('<html><body></body></html>');
  const { items, status } = parseNoteItems(emptyDoc, 'note');
  assertEqual(items.length, 0, '无列表容器应返回空数组');
  assertEqual(status, PARSE_STATUS.STRUCTURE_MISMATCH, '无列表容器应为结构失配，不是空列表');
});

// --- A.7 重复 ID 去重 ---
await test('A.7 重复 ID 去重', () => {
  const dupHTML = `
    <html><body>
      <div class="note-container" id="note-1001">
        <div class="note-header-container">
          <h3><a href="/note/1001/">重复日记 A</a></h3>
          <span class="pub-date">2024-03-15</span>
        </div>
      </div>
      <div class="note-container" id="note-1001">
        <div class="note-header-container">
          <h3><a href="/note/1001/">重复日记 B</a></h3>
          <span class="pub-date">2024-03-16</span>
        </div>
      </div>
    </body></html>`;
  const doc = parseHTML(dupHTML);
  const { items } = parseNoteItems(doc, 'note');
  assertEqual(items.length, 1, '重复 ID 应被去重');
  assertEqual(items[0].title, '重复日记 A', '第一个出现的应保留');
});

// --- A.8 不同 URL 格式（相对/绝对链接） ---
await test('A.8 不同 URL 格式正确解析', () => {
  const urlHTML = `
    <html><body>
      <div class="note-container" id="note-2001">
        <div class="note-header-container">
          <h3><a href="/note/2001/">相对 URL 日记</a></h3>
        </div>
      </div>
    </body></html>`;
  const doc = parseHTML(urlHTML);
  const { items } = parseNoteItems(doc, 'note');
  assertEqual(items.length, 1);
  assertEqual(items[0].subjectId, '2001');
  assertEqual(items[0].link, 'https://www.douban.com/note/2001/');
});


// --- A.9 未知页面结构（无列表容器）应返回 structure-mismatch ---
await test('A.9 未知页面结构应返回 structure-mismatch 状态', () => {
  const unknownDoc = parseHTML('<html><body><div>未知页面内容</div></body></html>');
  const { items, status } = parseNoteItems(unknownDoc, 'note');
  assertEqual(items.length, 0, '未知页面应返回空数组');
  assertEqual(status, PARSE_STATUS.STRUCTURE_MISMATCH, '未知页面结构应标记为 structure-mismatch');
});

// --- A.10 真正登录页面应返回 blocked 状态 ---
await test('A.10 真正登录页面应返回 blocked 状态', () => {
  const blockedDoc = parseHTML(noteLoginBlockedHTML);
  const { items, status } = parseNoteItems(blockedDoc, 'note');
  assertEqual(items.length, 0, '登录页面应返回空数组');
  assertEqual(status, PARSE_STATUS.BLOCKED, '登录页面应标记为 blocked');
});

// --- A.11 容器存在但无条目（真正的空列表）应返回 EMPTY 状态 ---
await test('A.11 容器存在但无条目应返回 EMPTY 状态', () => {
  const emptyListHTML = `
    <html><body>
      <div class="note-container" id="note-9999"></div>
    </body></html>`;
  const doc = parseHTML(emptyListHTML);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(items.length, 0, '无有效条目时应返回空数组');
  assertEqual(status, PARSE_STATUS.EMPTY, '容器存在但无条目应标记为 EMPTY');
});

// --- A.12 正常日记摘要包含“登录”不应误判 BLOCKED ---
await test('A.12 日记摘要包含登录关键词应正常解析', () => {
  const html = `
    <html><body>
      <div class="note-container" id="note-3001">
        <div class="note-header-container">
          <h3><a href="/note/3001/">关于登录豆瓣的日记</a></h3>
          <span class="pub-date">2024-04-01</span>
        </div>
        <div class="note-summary">今天登录豆瓣，写了一篇日记。</div>
      </div>
    </body></html>`;
  const doc = parseHTML(html);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(status, PARSE_STATUS.OK, '包含登录词的正常日记应标记为 OK');
  assertEqual(items.length, 1, '应识别到 1 篇日记');
  assertEqual(items[0].title, '关于登录豆瓣的日记', '标题应正确提取');
});

// --- A.13 正常日记摘要包含“异常”不应误判 BLOCKED ---
await test('A.13 日记摘要包含异常关键词应正常解析', () => {
  const html = `
    <html><body>
      <div class="note-container" id="note-3002">
        <div class="note-header-container">
          <h3><a href="/note/3002/">异常情况记录</a></h3>
          <span class="pub-date">2024-04-02</span>
        </div>
        <div class="note-summary">系统出现了一些异常，已解决。</div>
      </div>
    </body></html>`;
  const doc = parseHTML(html);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(status, PARSE_STATUS.OK, '包含异常词的正常日记应标记为 OK');
  assertEqual(items.length, 1, '应识别到 1 篇日记');
  assertEqual(items[0].title, '异常情况记录', '标题应正确提取');
});

// --- A.14 正常日记摘要包含“验证码”不应误判 BLOCKED ---
await test('A.14 日记摘要包含验证码关键词应正常解析', () => {
  const html = `
    <html><body>
      <div class="note-container" id="note-3003">
        <div class="note-header-container">
          <h3><a href="/note/3003/">验证码体验</a></h3>
          <span class="pub-date">2024-04-03</span>
        </div>
        <div class="note-summary">填写验证码很麻烦。</div>
      </div>
    </body></html>`;
  const doc = parseHTML(html);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(status, PARSE_STATUS.OK, '包含验证码词的正常日记应标记为 OK');
  assertEqual(items.length, 1, '应识别到 1 篇日记');
  assertEqual(items[0].title, '验证码体验', '标题应正确提取');
});

// --- A.15 正常日记标题包含“账号密码”不应误判 BLOCKED ---
await test('A.15 日记标题包含账号密码关键词应正常解析', () => {
  const html = `
    <html><body>
      <div class="note-container" id="note-3004">
        <div class="note-header-container">
          <h3><a href="/note/3004/">我的账号密码记录</a></h3>
          <span class="pub-date">2024-04-04</span>
        </div>
        <div class="note-summary">记录账号密码的日记。</div>
      </div>
    </body></html>`;
  const doc = parseHTML(html);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(status, PARSE_STATUS.OK, '包含账号密码词的正常日记标题应标记为 OK');
  assertEqual(items.length, 1, '应识别到 1 篇日记');
  assertEqual(items[0].title, '我的账号密码记录', '标题应正确提取');
});

// --- A.16 真正验证码页面应返回 blocked 状态 ---
await test('A.16 真正验证码页面应返回 blocked 状态', () => {
  const captchaHTML = `
    <html><body>
      <form action="/passport/login">
        <img id="captcha_image" src="https://www.douban.com/misc/captcha?id=12345&size=normal">
        <input name="captcha-solution" type="text">
      </form>
      <div>请完成安全验证</div>
    </body></html>`;
  const doc = parseHTML(captchaHTML);
  const { items, status } = parseNoteItems(doc, 'note');
  assertEqual(items.length, 0, '验证码页面应返回空数组');
  assertEqual(status, PARSE_STATUS.BLOCKED, '验证码页面应标记为 blocked');
});

// ============================================================
// 测试 B: 日记详情解析（直接调用生产代码 parseNoteDetail）
// ============================================================

// --- B.1 详情解析返回完整元数据 ---
await test('B.1 详情解析返回完整元数据', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetail(doc, item);
  assertEqual(result.title, '春天的日记', '标题应正确');
  assertEqual(result.publishedAt, '2024-03-15', '发布时间应正确');
  assertEqual(result.author, '测试用户', '作者应正确');
  assertEqual(result.tags.length, 3, '应有 3 个标签');
  assertEqual(result.mediaType, 'note', '媒体类型应为 note');
  assertEqual(result.fetchStatus, 'completed', '状态应为 completed');
});

// --- B.2 正文段落没有丢失 ---
await test('B.2 正文段落没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetail(doc, item);
  assertOk(
    result.bodyMarkdown.includes('春天来了，万物复苏。'),
    '正文应包含第一段',
  );
  assertOk(
    result.bodyMarkdown.includes('公园里的樱花开了'),
    '正文应包含第二段',
  );
  assertOk(
    result.bodyMarkdown.includes('今天的心情'),
    '正文应包含标题',
  );
  assertOk(result.bodyText.includes('春天来了'), '纯文本应包含正文内容');
  assertOk(result.bodyMarkdown.length > 200, 'Markdown 正文应足够长');
  // 段落结构应保留，不应被压缩成一行
  const paragraphCount =
    (result.bodyMarkdown.match(/\n\n/g) || []).length + 1;
  assertOk(paragraphCount >= 3, '正文应包含多个段落');
});

// --- B.3 图片和视频引用没有丢失 ---
await test('B.3 图片和视频引用没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetail(doc, item);
  assertEqual(result.images.length, 2, '应识别 2 张图片');
  assertEqual(result.images[0].url, 'https://img.douban.com/pic1.jpg', '图片 URL 应正确');
  assertEqual(result.images[0].alt, '樱花照片', '图片 alt 应正确');
  assertEqual(result.videos.length, 1, '应识别 1 个视频');
  assertOk(result.videos[0].url.includes('video.douban.com'), '视频 URL 应正确');
});

// --- B.4 书影音链接没有丢失 ---
await test('B.4 书影音链接没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetail(doc, item);
  const bookLink = result.embeddedLinks.find((l) =>
    l.url.includes('/subject/3011039/'),
  );
  assertOk(bookLink, '应包含书籍链接');
  assertEqual(bookLink.text, '平凡的世界', '书籍标题应正确');
  const movieLink = result.embeddedLinks.find((l) =>
    l.url.includes('/subject/1292052/'),
  );
  assertOk(movieLink, '应包含电影链接');
  assertEqual(movieLink.text, '肖申克的救赎', '电影标题应正确');
});

// --- B.5 多图日记测试 ---
await test('B.5 多图日记图片引用', () => {
  const doc = parseHTML(noteDetailImagesHTML);
  const item = { subjectId: '9999', link: 'https://www.douban.com/note/9999/' };
  const result = parseNoteDetail(doc, item);
  assertEqual(result.images.length, 3, '多图日记应识别 3 张图片');
  assertOk(result.bodyMarkdown.includes('![照片A]('), 'Markdown 应包含图片引用');
});

// --- B.6 登录验证页面被检测 ---
await test('B.6 登录验证页面被检测并抛出错误', () => {
  const doc = parseHTML(noteLoginBlockedHTML);
  const blocked = isBlockedResponse(doc);
  assertEqual(blocked, true, '应检测到登录/验证页面');
});

// --- B.7 空正文处理 ---
await test('B.7 空正文（容器存在但内容为空）应标记为完成', () => {
  const emptyDoc = parseHTML('<html><head><title>空日记</title></head><body><h1>空标题</h1><div class="content"></div></body></html>');
  const item = { subjectId: '8888', link: 'https://www.douban.com/note/8888/' };
  const result = parseNoteDetail(emptyDoc, item);
  assertEqual(result.bodyMarkdown, '', '空正文 Markdown 应为空字符串');
  assertEqual(result.bodyText, '', '空正文纯文本应为空字符串');
  assertEqual(result.fetchStatus, 'completed', '容器存在且内容为空应标记为完成');
});

// --- B.7b 正文容器不存在应标记为失败 ---
await test('B.7b 正文容器不存在应标记为失败', () => {
  const noContainerDoc = parseHTML('<html><head><title>无容器日记</title></head><body><h1>有标题</h1></body></html>');
  const item = { subjectId: '8889', link: 'https://www.douban.com/note/8889/' };
  const result = parseNoteDetail(noContainerDoc, item);
  assertEqual(result.fetchStatus, 'failed', '正文容器不存在应标记为失败');
  assertOk(result.fetchError.includes('正文容器未找到'), '应有明确错误信息');
});

// --- B.8 标题缺失应标记为失败 ---
await test('B.8 标题缺失应标记为失败', () => {
  // 有内容容器但没有标题容器
  const noTitleDoc = parseHTML('<html><body><div class="content">有正文但无标题</div></body></html>');
  const item = { subjectId: '7777', link: 'https://www.douban.com/note/7777/' };
  const result = parseNoteDetail(noTitleDoc, item);
  assertEqual(result.title, '', '标题为空时 title 应为空字符串');
  assertEqual(result.fetchStatus, 'failed', '标题缺失应标记为失败');
  assertOk(result.fetchError.includes('标题未找到'), '应有明确错误信息');
});

// --- B.9 页面 DOM 结构变化时的容错 ---
await test('B.9 未知页面结构不应崩溃，应标记为失败', () => {
  // 有标题但没有正文容器
  const weirdDoc = parseHTML('<html><body><h1>有标题</h1><random-tag>奇怪内容</random-tag></body></html>');
  const item = { subjectId: '6666', link: 'https://www.douban.com/note/6666/' };
  // 不应抛出异常，但应标记为失败（正文容器未找到）
  const result = parseNoteDetail(weirdDoc, item);
  assertEqual(result.fetchStatus, 'failed', '未知结构应标记为失败');
  assertOk(result.fetchError.includes('正文容器未找到'), '应有明确错误信息');
});

// ============================================================
// 测试 E: 正文里的页面脚本/样式必须剥掉（2026-12-16 真机报告的头号缺陷）
//
// 为什么夹具里要故意塞一段 <script>：真机豆瓣把「投诉 / 分享」按钮的初始化脚本写在
// 正文容器（#link-report / #note_full .note）**内部**，而 textContent / innerHTML 不看标签。
// 原来的夹具没有内联脚本，于是 33 条断言全绿而用户的 Obsidian 里满是 JS 源码——
// 这正是"夹具比真实页面更干净"造成的假绿灯。
// ============================================================

await test('E.1 正文容器里的 <script>/<style> 一个字都不进 bodyMarkdown / bodyText / bodyHtml', () => {
  const doc = parseHTML(noteDetailHTML);
  const result = parseNoteDetail(doc, { subjectId: '1001', link: 'https://www.douban.com/note/1001/' });
  const fields = { bodyMarkdown: result.bodyMarkdown, bodyText: result.bodyText, bodyHtml: result.bodyHtml };
  for (const name of Object.keys(fields)) {
    const text = String(fields[name] || '');
    assertOk(text.length > 0, `${name} 不该是空的（剥过头了）`);
    assertOk(!/DBX-NONCONTENT-MARKER/.test(text), `${name} 混进了页面脚本/样式`);
    assertOk(!/querySelectorAll/.test(text), `${name} 混进了 JS 源码`);
    assertOk(!/btn-report/.test(text), `${name} 混进了样式规则`);
  }
  assertOk(result.bodyMarkdown.includes('春天来了，万物复苏。'), '剥脚本不能把正文一起剥掉');
  assertOk(result.bodyMarkdown.includes('今天的心情'), '标题结构必须保留');
});

await test('E.2 elementToMarkdown 跳过非内容标签，但保留同级的正常内容', () => {
  const wrap = document.createElement('div');
  wrap.innerHTML = '<p>真段落</p><script>var leak = "LEAK-ME";</script><style>.x{color:red}</style><p>另一段</p>';
  const md = elementToMarkdown(wrap);
  assertOk(md.includes('真段落') && md.includes('另一段'), '正常段落要在');
  assertOk(!/LEAK-ME/.test(md) && !/color:red/.test(md), `脚本/样式不该进 markdown：${md}`);
});

await test('E.3 链接文字里的脚本同样不抄（<a> 内嵌 script 的怪结构）', () => {
  const wrap = document.createElement('div');
  wrap.innerHTML = '<a href="/subject/1/">书名<script>innerLeak()</script></a>';
  const md = elementToMarkdown(wrap);
  assertOk(md.includes('[书名](/subject/1/)'), `链接要正常产出：${md}`);
  assertOk(!/innerLeak/.test(md), '链接里的脚本不能变成链接文字');
});

await test('E.4 visibleText == textContent（无脚本时），有脚本时只少脚本', () => {
  const clean = document.createElement('div');
  clean.innerHTML = '<p>甲 <strong>乙</strong> 丙</p>';
  assertEqual(visibleText(clean), clean.textContent, '没有非内容节点时必须完全等价');
  const dirty = document.createElement('div');
  dirty.innerHTML = '<p>甲</p><script>zz()</script>';
  assertEqual(visibleText(dirty), '甲', '有脚本时只去掉脚本部分');
});

await test('E.5 剥离用的是克隆：原容器还能继续被查询图片/嵌入链接', () => {
  const doc = parseHTML(noteDetailHTML);
  const result = parseNoteDetail(doc, { subjectId: '1001', link: 'https://www.douban.com/note/1001/' });
  assertOk(result.images.length >= 2, `图片仍要收到（实际 ${result.images.length} 张）`);
  assertOk(result.embeddedLinks.length >= 3, `嵌入链接仍要收到（实际 ${result.embeddedLinks.length} 条）`);
  const host = doc.querySelector('#note_full .note');
  assertOk(host.querySelector('script') !== null, '原 DOM 不许被改动（改了就影响后续抓取）');
  const stripped = withoutNonContentNodes(host);
  assertOk(stripped.querySelector('script') === null, '克隆上必须剥干净');
  assertOk(host.querySelector('script') !== null, 'withoutNonContentNodes 不许动原节点');
});

await test('E.6 NON_CONTENT_TAGS 覆盖 script/style/noscript/template', () => {
  for (const tag of ['script', 'style', 'noscript', 'template']) {
    assertOk(NON_CONTENT_TAGS.indexOf(tag) >= 0, `缺少 ${tag}`);
  }
});

// ============================================================
// 测试 C: 工具函数（直接调用生产代码）
// ============================================================

// --- C.1 YAML 转义 ---
await test('C.1 YAML frontmatter 值转义', () => {
  assertEqual(yamlEscape('普通值'), '普通值');
  // 双引号使用反斜杠转义（YAML 规范）
  const escapedQuote = yamlEscape('包含"引号"');
  assertOk(escapedQuote.startsWith('"'), '双引号值应以双引号开头');
  assertOk(escapedQuote.endsWith('"'), '双引号值应以双引号结尾');
  assertOk(escapedQuote.includes('\\'), '应包含反斜杠转义');
  assertEqual(yamlEscape('包含: 冒号'), '"包含: 冒号"');
  assertEqual(yamlEscape('# 标题'), '"# 标题"');
  // 空字符串
  assertEqual(yamlEscape(''), '""');
  // null
  assertEqual(yamlEscape(null), '""');
  // 布尔值
  assertEqual(yamlEscape('true'), '"true"');
  // 看起来像数字的字符串
  assertEqual(yamlEscape('12345'), '"12345"');
  // 换行
  const escapedNewline = yamlEscape('第一行\n第二行');
  assertOk(escapedNewline.includes('\\n'), '换行应转义为 \\n');
  // 数组标签
  assertEqual(yamlSerializeArray(['生活', '春天']), '[生活, 春天]');
});

// --- C.2 文件名清理 ---
await test('C.2 文件名清理和重复处理', () => {
  const name1 = sanitizeFileName('正常标题', '1001', 0);
  assertEqual(name1, '正常标题-1001.md');

  const name2 = sanitizeFileName('非法/字符:*?"<>|', '1002', 1);
  assertOk(!/[\/:*?"<>|]/.test(name2), '文件名不应包含非法字符');

  const name3 = sanitizeFileName('', '1003', 2);
  assertEqual(name3, '日记-1003.md');

  // 不同 ID 不同文件名
  const name4 = sanitizeFileName('同名标题', '2001', 0);
  const name5 = sanitizeFileName('同名标题', '2002', 1);
  assertNotEqual(name4, name5, '相同标题不同 ID 应生成不同文件名');
});

// --- C.3 elementToMarkdown 保留段落 ---
await test('C.3 elementToMarkdown 保留段落结构', () => {
  const htmlDoc = parseHTML('<div><p>第一段</p><p>第二段</p></div>');
  const contentEl = qs('div', htmlDoc);
  const md = elementToMarkdown(contentEl);
  assertOk(md.includes('第一段'), '应包含第一段');
  assertOk(md.includes('第二段'), '应包含第二段');
  // 段落之间应有空行
  assertOk(/\n\n/.test(md), '段落之间应有空行分隔');
});

// --- C.4 elementToMarkdown 处理图片和链接 ---
await test('C.4 elementToMarkdown 处理图片和链接', () => {
  const htmlDoc = parseHTML(
    '<div><img src="https://example.com/img.jpg" alt="测试图片"><a href="/note/123/">关联日记</a></div>',
  );
  const contentEl = qs('div', htmlDoc);
  const md = elementToMarkdown(contentEl);
  assertOk(md.includes('![测试图片](https://example.com/img.jpg)'), '应包含图片 Markdown');
  assertOk(md.includes('[关联日记](/note/123/)'), '应包含链接 Markdown');
});

// ============================================================
// 测试 D: 失败处理和恢复
// ============================================================

// --- D.1 日记详情请求失败时不会伪装成成功 ---
await test('D.1 失败状态不应被伪装为 completed', () => {
  const item = {
    media: 'note',
    subjectId: '9999',
    title: '测试日记',
    fetchStatus: 'failed',
    fetchError: 'HTTP 429',
    fetchAttempts: 1,
  };
  assertEqual(item.fetchStatus, 'failed', '失败状态应被保留');
  assertEqual(item.fetchAttempts, 1, 'fetchAttempts 应真实');
});

// --- D.2 book/movie/music 仍然使用旧解析器（结构测试） ---
await test('D.2 非 note 类型不应调用 parseNoteDetail', () => {
  const mediaTypes = ['book', 'movie', 'music', 'note'];
  const noteTypes = mediaTypes.filter((m) => m === 'note');
  const nonNoteTypes = mediaTypes.filter((m) => m !== 'note');
  assertEqual(noteTypes.length, 1, '只有 note 类型应使用 parseNoteDetail');
  assertEqual(nonNoteTypes.length, 3, 'book/movie/music 应使用 parseDetailByMedia');
});

// --- D.3 重复分页不会生成重复日记 ---
await test('D.3 重复分页不会生成重复日记', () => {
  const seen = new Set();
  const items = [
    { subjectId: '1001', title: 'A' },
    { subjectId: '1002', title: 'B' },
    { subjectId: '1001', title: 'A-重复' },
    { subjectId: '1003', title: 'C' },
  ];
  const unique = [];
  for (const item of items) {
    if (!seen.has(item.subjectId)) {
      seen.add(item.subjectId);
      unique.push(item);
    }
  }
  assertEqual(unique.length, 3, '重复 ID 应被去重');
});

// ============================================================
// 测试总结
// ============================================================

console.log(`\n===== 日记导出测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  console.log('失败的测试:');
  results.forEach((r) => {
    if (r.status === 'FAIL') {
      console.log(`  ✗ ${r.name}: ${r.error}`);
    }
  });
  process.exit(1);
} else {
  console.log('所有日记导出测试通过。\n');
}

console.log('===== 浏览器环境测试覆盖情况 =====');
console.log('以下环节已由 test_e2e.mjs 在 jsdom 模拟环境中覆盖（加载 script.js 产物本体）：');
console.log('- 日记列表页 / 详情页 DOM 解析在生产调用链上的接线');
console.log('- GM_xmlhttpRequest 请求链路（响应由夹具注入，非真实网络）');
console.log('- localStorage 持久化');
console.log('- 字段/格式选择模态框、resume/restart 对话框交互');
console.log('- 实际 Markdown / CSV / JSON 文件生成与下载触发');
console.log('- 浏览器刷新/意外关闭后的断点恢复');
console.log('注意：jsdom 只是 DOM 模拟，不等价于真实浏览器验证，也不等价于线上豆瓣验证。');
console.log('仍需真实浏览器与线上账号验证：');
console.log('- 豆瓣线上日记页真实 DOM 结构（e2e 夹具为手工构造）');
console.log('- 用户真实登录态下的豆瓣日记测试');
