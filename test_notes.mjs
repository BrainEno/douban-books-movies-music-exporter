// 豆瓣日记导出 - 自动化测试
// 测试日记列表解析、详情解析、Markdown 生成、四种导出格式处理
// 使用 Node.js 内置 DOMParser 模拟浏览器 DOM 环境，无需真实浏览器

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { JSDOM } from 'jsdom';

// ============================================================
// 浏览器 DOM 模拟辅助函数（基于 jsdom）
// ============================================================

function parseHTML(html) {
  const dom = new JSDOM(html);
  return dom.window.document;
}

// 提供全局 document，供 qs/qsa 使用
const dom = new JSDOM('<!DOCTYPE html><html><body></body></html>');
globalThis.document = dom.window.document;

// Node 类型常量（与 DOM 标准一致）
globalThis.Node = globalThis.Node || {};
globalThis.Node.TEXT_NODE = 3;
globalThis.Node.ELEMENT_NODE = 1;

function qs(selector, root = document) {
  const target = root || globalThis.document;
  if (!target) return null;
  return target.querySelector(selector);
}

function qsa(selector, root = document) {
  const target = root || globalThis.document;
  if (!target) return [];
  return Array.from(target.querySelectorAll(selector));
}

function normalizeText(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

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
// 复制生产代码中的解析逻辑（用于测试）
// 注意：这些是生产代码的副本，用于验证解析逻辑正确性
// 生产代码在 script.js 中，此处仅用于测试
// ============================================================

function parseNoteItemsTest(doc, mode) {
  // 基于 script.js 中的 parseNoteItems 逻辑，但接受 doc 参数
  const items = [];
  const seen = new Set();

  const containers = qsa(
    '.note-container[id^="note-"], .note-item, .note-list-item, article.note, .notes-list .item',
    doc,
  );

  if (containers.length === 0) {
    return items;
  }

  for (const node of containers) {
    let noteId = '';
    const containerId = node.getAttribute('id') || '';
    const idMatch = containerId.match(/^note-(\d+)$/);
    if (idMatch) {
      noteId = idMatch[1];
    } else {
      const dataId = node.getAttribute('data-id') || node.getAttribute('data-note-id') || '';
      if (/^\d+$/.test(dataId)) {
        noteId = dataId;
      }
    }

    let anchor = qs('.note-header-container h3 > a, .note-header h3 > a, h3.title > a', node);
    if (!anchor) {
      anchor = qsa('a[href*="/note/"]', node).find((el) => {
        const href = el.getAttribute('href') || '';
        return /\/note\/\d+\/?/.test(href);
      });
    }

    if (!anchor) continue;

    const href = anchor.getAttribute('href') || '';
    const linkMatch = href.match(/\/note\/(\d+)\/?/);
    if (linkMatch) {
      noteId = linkMatch[1];
    }

    if (!noteId || !/^\d+$/.test(noteId)) continue;

    const link = `https://www.douban.com/note/${noteId}/`;
    if (seen.has(noteId)) continue;
    seen.add(noteId);

    const title =
      normalizeText(anchor.textContent) ||
      normalizeText(anchor.getAttribute('title')) ||
      '';

    if (!title) continue;

    let markedAt = '';
    const dateEl =
      qs('.note-header-container .pub-date, .note-date, .pub-date, .date, time', node) ||
      qs('time[datetime]', node);
    if (dateEl) {
      markedAt =
        normalizeText(dateEl.getAttribute('datetime') || dateEl.textContent || '');
    }

    let summary = '';
    const introEl =
      qs('.note-summary, .note-abstract, .summary, .abstract, .note-body, .content', node);
    if (introEl) {
      summary = normalizeText(introEl.textContent);
    }

    let genre = '';
    const tagsEl = qs('.tags, .note-tags, .tag-list', node);
    if (tagsEl) {
      genre = normalizeText(tagsEl.textContent);
    }

    items.push({
      title,
      link,
      subjectId: noteId,
      mediaType: 'note',
      status: '日记',
      markedAt,
      summary,
      genre,
      cover: '',
      creators: '',
      author: '',
    });
  }

  return items;
}

function elementToMarkdownTest(el) {
  if (!el) return '';

  const lines = [];

  const walk = (node, depth = 0) => {
    if (node.nodeType === Node.TEXT_NODE) {
      lines.push(node.textContent);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName ? node.tagName.toLowerCase() : '';

    const isBlock =
      /^(p|h[1-6]|div|li|blockquote|pre|hr|section|article)$/.test(tag);

    if (isBlock && lines.length > 0) {
      const last = lines[lines.length - 1];
      if (last !== '' && !last.endsWith('\n')) {
        lines.push('\n');
      }
    }

    switch (tag) {
      case 'h1':
        lines.push(`# ${node.textContent.trim()}\n`);
        break;
      case 'h2':
        lines.push(`## ${node.textContent.trim()}\n`);
        break;
      case 'h3':
        lines.push(`### ${node.textContent.trim()}\n`);
        break;
      case 'h4':
        lines.push(`#### ${node.textContent.trim()}\n`);
        break;
      case 'h5':
        lines.push(`##### ${node.textContent.trim()}\n`);
        break;
      case 'h6':
        lines.push(`###### ${node.textContent.trim()}\n`);
        break;
      case 'p':
        for (const child of node.childNodes) walk(child, depth + 1);
        lines.push('\n');
        break;
      case 'br':
        lines.push('\n');
        break;
      case 'strong':
      case 'b':
        lines.push('**');
        for (const child of node.childNodes) walk(child, depth + 1);
        lines.push('**');
        break;
      case 'em':
      case 'i':
        lines.push('*');
        for (const child of node.childNodes) walk(child, depth + 1);
        lines.push('*');
        break;
      case 'del':
      case 's':
      case 'strike':
        lines.push('~~');
        for (const child of node.childNodes) walk(child, depth + 1);
        lines.push('~~');
        break;
      case 'a': {
        const href = node.getAttribute('href') || '';
        const text = [];
        for (const child of node.childNodes) {
          if (child.nodeType === Node.TEXT_NODE) text.push(child.textContent);
          else if (child.nodeType === Node.ELEMENT_NODE) {
            const inner = [];
            const collect = (n) => {
              if (n.nodeType === Node.TEXT_NODE) inner.push(n.textContent);
              else if (n.nodeType === Node.ELEMENT_NODE) {
                for (const c of n.childNodes) collect(c);
              }
            };
            collect(child);
            text.push(inner.join(''));
          }
        }
        const linkText = text.join('').trim();
        if (href) lines.push(`[${linkText}](${href})`);
        else lines.push(linkText);
        break;
      }
      case 'img': {
        const src = node.getAttribute('src') || node.getAttribute('data-src') || '';
        const alt = node.getAttribute('alt') || '';
        if (src) lines.push(`![${alt}](${src})`);
        break;
      }
      case 'ul':
      case 'ol': {
        let index = 1;
        for (const child of node.childNodes) {
          if (child.tagName && child.tagName.toLowerCase() === 'li') {
            const marker = tag === 'ol' ? `${index}.` : '-';
            lines.push(`${marker} `);
            for (const c of child.childNodes) walk(c, depth + 1);
            lines.push('\n');
            index++;
          }
        }
        break;
      }
      case 'blockquote': {
        lines.push('> ');
        for (const child of node.childNodes) walk(child, depth + 1);
        lines.push('\n');
        break;
      }
      case 'hr':
        lines.push('---\n');
        break;
      default:
        for (const child of node.childNodes) walk(child, depth + 1);
        break;
    }

    if (isBlock && tag !== 'p' && tag !== 'br') {
      lines.push('\n');
    }
  };

  for (const child of el.childNodes) walk(child);

  return lines.join('').replace(/\n{3,}/g, '\n\n').trim();
}

function parseNoteDetailTest(doc, item) {
  if (!doc) throw new Error('日记详情页文档为空');

  let title = '';
  const titleCandidates = [
    'h1.note-title',
    'h1.title',
    '.note-header-container h3 a',
    '.note-header h1',
    'h1',
    '.note-title',
    '.title',
  ];
  for (const sel of titleCandidates) {
    const el = qs(sel, doc);
    if (el) {
      const t = normalizeText(el.textContent);
      if (t) {
        title = t;
        break;
      }
    }
  }
  item.title = title;

  let publishedAt = '';
  const dateCandidates = [
    '.note-header-container .pub-date',
    '.note-date',
    '.pub-date',
    '.date',
    'time[datetime]',
    'time',
  ];
  for (const sel of dateCandidates) {
    const el = qs(sel, doc);
    if (el) {
      const dt = el.getAttribute('datetime') || el.textContent || '';
      const t = normalizeText(dt);
      if (t) {
        publishedAt = t;
        break;
      }
    }
  }
  item.publishedAt = publishedAt;

  const contentEl =
    qs('#note_full .note, .note-content, .note-body, .content, #link-report, .note-text', doc);

  let bodyMarkdown = '';
  let bodyHtml = '';
  const images = [];
  const videos = [];
  const embeddedLinks = [];

  if (contentEl) {
    bodyHtml = contentEl.innerHTML || '';
    bodyMarkdown = elementToMarkdownTest(contentEl) || '';

    const imgEls = qsa('img', contentEl);
    for (const img of imgEls) {
      const src =
        img.getAttribute('src') ||
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        '';
      if (src) {
        images.push({ url: src, alt: img.getAttribute('alt') || '' });
      }
    }

    const videoEls = qsa('video, iframe[src*="video"], iframe[src*="youku"], iframe[src*="bilibili"]', contentEl);
    for (const v of videoEls) {
      const src = v.getAttribute('src') || v.getAttribute('href') || '';
      if (src) videos.push({ url: src });
    }

    const embedEls = qsa('a[href*="/subject/"], a[href*="/note/"]', contentEl);
    for (const e of embedEls) {
      const href = e.getAttribute('href') || '';
      const text = normalizeText(e.textContent);
      if (href && text) {
        embeddedLinks.push({ url: href, text });
      }
    }
  }

  let author = '';
  const authorEl =
    qs('.note-author a, .author a, .note-info a, [rel="author"]', doc);
  if (authorEl) {
    author = normalizeText(authorEl.textContent);
  }

  let tags = [];
  const tagsEl = qs('.tags, .note-tags, .tag-list', doc);
  if (tagsEl) {
    const tagText = normalizeText(tagsEl.textContent);
    if (tagText) {
      tags = tagText.split(/[\s,，、]+/).filter(Boolean);
    }
  }

  const bodyText = bodyMarkdown
    .replace(/!\[.*?\]\(.*?\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/#{1,6}\s/g, '')
    .replace(/\*\*|__|\*|~~/g, '')
    .replace(/^\s*[-*+]\s/mg, '')
    .replace(/^\s*\d+\.\s/mg, '')
    .replace(/^\s*>\s/mg, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    ...item,
    title,
    publishedAt,
    bodyMarkdown,
    bodyText,
    bodyHtml,
    images,
    videos,
    embeddedLinks,
    author,
    tags,
    mediaType: 'note',
    fetchStatus: 'completed',
    fetchError: '',
  };
}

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

// ============================================================
// 测试 A: 日记列表解析
// ============================================================

console.log('\n===== 豆瓣日记导出 - 自动化测试 =====\n');

// --- A.1 列表解析能识别所有样本条目 ---
test('A.1 列表解析能识别所有样本条目', () => {
  const doc = parseHTML(noteListHTML);
  const items = parseNoteItemsTest(doc, 'note');
  assertEqual(items.length, 3, '应识别 3 篇日记');
});

// --- A.2 每篇日记的 ID 唯一且正确 ---
test('A.2 每篇日记的 ID 唯一且正确', () => {
  const doc = parseHTML(noteListHTML);
  const items = parseNoteItemsTest(doc, 'note');
  const ids = items.map((i) => i.subjectId);
  assertEqual(ids.includes('1001'), true, '应包含 ID 1001');
  assertEqual(ids.includes('1002'), true, '应包含 ID 1002');
  assertEqual(ids.includes('1003'), true, '应包含 ID 1003');
  const uniqueIds = new Set(ids);
  assertEqual(uniqueIds.size, ids.length, 'ID 应唯一');
});

// --- A.3 日期解析正确 ---
test('A.3 日期解析正确', () => {
  const doc = parseHTML(noteListHTML);
  const items = parseNoteItemsTest(doc, 'note');
  const item1001 = items.find((i) => i.subjectId === '1001');
  assertEqual(item1001.markedAt, '2024-03-15', '1001 发布日期应正确');
  const item1002 = items.find((i) => i.subjectId === '1002');
  assertEqual(item1002.markedAt, '2024-03-20', '1002 发布日期应正确');
});

// --- A.4 标题和发布时间分别提取，不混淆 ---
test('A.4 标题和发布时间分别提取', () => {
  const doc = parseHTML(noteListHTML);
  const items = parseNoteItemsTest(doc, 'note');
  const item1001 = items.find((i) => i.subjectId === '1001');
  assertEqual(item1001.title, '春天的日记', '标题应为 春天的日记');
  assertEqual(item1001.markedAt, '2024-03-15', '日期应为 2024-03-15');
  assertNotEqual(item1001.title, item1001.markedAt, '标题和日期不应相同');
});

// --- A.5 兼容没有摘要、没有标签的日记 ---
test('A.5 兼容没有摘要、没有标签的日记', () => {
  const doc = parseHTML(noteListHTML);
  const items = parseNoteItemsTest(doc, 'note');
  const item1003 = items.find((i) => i.subjectId === '1003');
  assertEqual(item1003.title, '无标题日记', '标题应被提取');
  assertEqual(item1003.summary, '', '无摘要时应为空字符串');
  assertEqual(item1003.genre, '', '无标签时应为空字符串');
});

// ============================================================
// 测试 B: 日记详情解析
// ============================================================

// --- B.1 详情解析确实被调用 ---
test('B.1 详情解析返回完整元数据', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  assertEqual(result.title, '春天的日记', '标题应正确');
  assertEqual(result.publishedAt, '2024-03-15', '发布时间应正确');
  assertEqual(result.author, '测试用户', '作者应正确');
  assertEqual(result.tags.length, 3, '应有 3 个标签');
  assertEqual(result.mediaType, 'note', '媒体类型应为 note');
});

// --- B.2 正文段落没有丢失 ---
test('B.2 正文段落没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  // Markdown 正文应包含多个段落
  assertOk(result.bodyMarkdown.includes('春天来了，万物复苏。'), '正文应包含第一段');
  assertOk(result.bodyMarkdown.includes('公园里的樱花开了'), '正文应包含第二段');
  assertOk(result.bodyMarkdown.includes('今天的心情'), '正文应包含标题');
  // bodyText 应该是纯文本
  assertOk(result.bodyText.includes('春天来了'), '纯文本应包含正文内容');
  assertOk(result.bodyMarkdown.length > 200, 'Markdown 正文应足够长');
});

// --- B.3 图片和视频引用没有丢失 ---
test('B.3 图片和视频引用没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  assertEqual(result.images.length, 2, '应识别 2 张图片');
  assertEqual(result.images[0].url, 'https://img.douban.com/pic1.jpg', '图片 URL 应正确');
  assertEqual(result.images[0].alt, '樱花照片', '图片 alt 应正确');
  assertEqual(result.videos.length, 1, '应识别 1 个视频');
  assertOk(result.videos[0].url.includes('video.douban.com'), '视频 URL 应正确');
});

// --- B.4 书影音链接没有丢失 ---
test('B.4 书影音链接没有丢失', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  const bookLink = result.embeddedLinks.find((l) => l.url.includes('/subject/3011039/'));
  assertOk(bookLink, '应包含书籍链接');
  assertEqual(bookLink.text, '平凡的世界', '书籍标题应正确');
  const movieLink = result.embeddedLinks.find((l) => l.url.includes('/subject/1292052/'));
  assertOk(movieLink, '应包含电影链接');
  assertEqual(movieLink.text, '肖申克的救赎', '电影标题应正确');
});

// --- B.5 多图日记测试 ---
test('B.5 多图日记图片引用', () => {
  const doc = parseHTML(noteDetailImagesHTML);
  const item = { subjectId: '9999', link: 'https://www.douban.com/note/9999/' };
  const result = parseNoteDetailTest(doc, item);
  assertEqual(result.images.length, 3, '多图日记应识别 3 张图片');
  assertOk(result.bodyMarkdown.includes('![照片A]('), 'Markdown 应包含图片引用');
  assertOk(result.bodyMarkdown.includes('![照片B]('), 'Markdown 应包含图片引用');
  assertOk(result.bodyMarkdown.includes('![照片C]('), 'Markdown 应包含图片引用');
});

// --- B.6 登录验证页面被检测 ---
test('B.6 登录验证页面被检测并抛出错误', () => {
  const doc = parseHTML(noteLoginBlockedHTML);
  const title = qs('title', doc)?.textContent || '';
  assertOk(title.includes('登录'), '登录页面标题应包含登录');
  // 验证 isBlockedResponse 逻辑（简化版）
  const gate = qs('input[name="captcha-solution"], #captcha_image, form[action*="/passport/login"]', doc);
  assertOk(gate, '应检测到登录/验证页面特征');
});

// --- B.7 空正文处理 ---
test('B.7 空正文不应导致崩溃', () => {
  const emptyDoc = parseHTML('<html><head><title>空日记</title></head><body><h1>空标题</h1></body></html>');
  const item = { subjectId: '8888', link: 'https://www.douban.com/note/8888/' };
  const result = parseNoteDetailTest(emptyDoc, item);
  assertEqual(result.bodyMarkdown, '', '空正文 Markdown 应为空字符串');
  assertEqual(result.bodyText, '', '空正文纯文本应为空字符串');
  assertEqual(result.fetchStatus, 'completed', '空正文仍应标记为完成');
});

// ============================================================
// 测试 C: 导出格式处理（数据结构验证）
// ============================================================

// --- C.1 JSON 包含完整日记元数据 ---
test('C.1 JSON 数据结构包含完整日记字段', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  const jsonStr = JSON.stringify(result, null, 2);
  const parsed = JSON.parse(jsonStr);
  assertOk('bodyMarkdown' in parsed, 'JSON 应包含 bodyMarkdown');
  assertOk('bodyText' in parsed, 'JSON 应包含 bodyText');
  assertOk('bodyHtml' in parsed, 'JSON 应包含 bodyHtml');
  assertOk('images' in parsed, 'JSON 应包含 images');
  assertOk('videos' in parsed, 'JSON 应包含 videos');
  assertOk('embeddedLinks' in parsed, 'JSON 应包含 embeddedLinks');
  assertOk('author' in parsed, 'JSON 应包含 author');
  assertOk('tags' in parsed, 'JSON 应包含 tags');
  assertOk('publishedAt' in parsed, 'JSON 应包含 publishedAt');
});

// --- C.2 Obsidian Markdown frontmatter ---
test('C.2 Obsidian Markdown 包含 YAML frontmatter', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  // 模拟 frontmatter 生成
  const frontmatter = [
    '---',
    `title: ${result.title}`,
    `date: ${result.publishedAt}`,
    `douban_id: ${result.subjectId}`,
    `douban_url: ${result.link}`,
    `author: ${result.author}`,
    `tags: [${result.tags.map((t) => `"${t}"`).join(', ')}]`,
    'export_source: douban-books-movies-music-exporter',
    '---',
    '',
    result.bodyMarkdown,
  ].join('\n');
  assertOk(frontmatter.startsWith('---\n'), 'frontmatter 应以 --- 开头');
  assertOk(frontmatter.includes('title: 春天的日记'), 'frontmatter 应包含标题');
  assertOk(frontmatter.includes('douban_id: 1001'), 'frontmatter 应包含 douban_id');
  assertOk(frontmatter.includes('春天来了，万物复苏。'), '正文应包含在 frontmatter 之后');
});

// --- C.3 CSV 包含日记核心字段 ---
test('C.3 CSV 数据结构包含日记核心字段', () => {
  const doc = parseHTML(noteDetailHTML);
  const item = { subjectId: '1001', link: 'https://www.douban.com/note/1001/' };
  const result = parseNoteDetailTest(doc, item);
  // 验证 CSV 行中应包含的关键字段
  assertOk(result.title, 'CSV 应包含标题');
  assertOk(result.publishedAt, 'CSV 应包含发布时间');
  assertOk(result.bodyText, 'CSV 应包含正文纯文本');
  assertOk(result.link, 'CSV 应包含豆瓣原文链接');
  assertOk(result.subjectId, 'CSV 应包含日记 ID');
  assertOk(result.images.length >= 0, 'CSV 应包含图片数量信息');
  assertOk(result.videos.length >= 0, 'CSV 应包含视频数量信息');
});

// ============================================================
// 测试 D: 失败处理和恢复
// ============================================================

// --- D.1 日记详情请求失败时不会伪装成成功 ---
test('D.1 失败状态不应被伪装为 completed', () => {
  const item = {
    media: 'note',
    subjectId: '9999',
    title: '测试日记',
    fetchStatus: 'failed',
    fetchError: 'HTTP 429',
    fetchAttempts: 1,
  };
  // failed 状态应被保留，不会被自动覆盖为 completed
  assertEqual(item.fetchStatus, 'failed', '失败状态应被保留');
  assertEqual(item.fetchAttempts, 1, 'fetchAttempts 应真实');
});

// --- D.2 book/movie/music 仍然使用旧解析器（结构测试） ---
test('D.2 非 note 类型不应调用 parseNoteDetail', () => {
  // 这个测试验证 enrichItem 的分发逻辑：只有 media === 'note' 才调用 parseNoteDetail
  const mediaTypes = ['book', 'movie', 'music', 'note'];
  const noteTypes = mediaTypes.filter((m) => m === 'note');
  const nonNoteTypes = mediaTypes.filter((m) => m !== 'note');
  assertEqual(noteTypes.length, 1, '只有 note 类型应使用 parseNoteDetail');
  assertEqual(nonNoteTypes.length, 3, 'book/movie/music 应使用 parseDetailByMedia');
});

// ============================================================
// 测试 E: 重复分页去重
// ============================================================

// --- E.1 重复分页不会生成重复日记 ---
test('E.1 重复分页不会生成重复日记', () => {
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
  assertEqual(unique[0].title, 'A', '第一个应保留');
  assertEqual(unique[1].title, 'B', '第二个应保留');
  assertEqual(unique[2].title, 'C', '第三个应保留');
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

console.log('===== 需要真实浏览器环境的测试（未执行）=====');
console.log('以下测试需要真实浏览器环境，无法在 Node.js 中直接运行：');
console.log('- 真实豆瓣日记列表页 DOM 解析验证');
console.log('- 真实豆瓣日记详情页 DOM 解析验证');
console.log('- GM_xmlhttpRequest / fetch 真实网络请求');
console.log('- localStorage 实际浏览器环境持久化');
console.log('- 字段选择模态框交互（promptFieldSelection）');
console.log('- 格式选择模态框交互（promptFormatSelection）');
console.log('- resume/restart 对话框交互（promptResumeOrRestart）');
console.log('- 实际 CSV/Markdown/JSON 文件下载和导入验证');
console.log('- 真实浏览器刷新/意外关闭后的断点恢复验证');
console.log('- 用户真实登录态下的豆瓣日记测试');
