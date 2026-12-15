// YAML frontmatter 真正 YAML Parser 验证测试
// 使用 yaml 库解析 buildObsidianMd 生成的 frontmatter，断言字段值与原始数据一致
// 禁止把字符串包含某个字符当作 YAML 正确性的充分证据

import assert from 'node:assert/strict';
import { parse as yamlParse } from 'yaml';
import { buildObsidianMd } from './src/export-builder.mjs';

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

function extractFrontmatter(markdown) {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n/);
  if (!match) throw new Error('未找到 YAML frontmatter');
  return yamlParse(match[1]);
}

// 构造测试用的日记条目，包含各种特殊字符
const noteItem = {
  mediaType: 'note',
  title: '包含"双引号"和\'单引号\'的标题',
  subjectId: '9999',
  link: 'https://www.douban.com/note/9999/',
  publishedAt: '2024-01-15',
  author: '测试作者',
  tags: ['生活', '春天', 'C++'],
  bodyMarkdown: '这是日记正文。',
  images: [],
  videos: [],
  embeddedLinks: [],
  fetchStatus: 'completed',
  fetchError: '',
};

console.log('\n===== YAML Frontmatter 真正 YAML Parser 验证测试 =====\n');

// --- Y.1 双引号字段值 ---
await test('Y.1 双引号字段值能被 YAML Parser 正确解析', () => {
  const files = buildObsidianMd([noteItem]);
  assertEqual(files.length, 1, '应生成 1 个文件');
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '包含"双引号"和\'单引号\'的标题', '双引号和单引号应保留');
});

// --- Y.2 单引号字段值 ---
await test('Y.2 单引号字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: "It's a test" };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, "It's a test", '单引号应保留');
});

// --- Y.3 冒号字段值 ---
await test('Y.3 冒号字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '标题: 副标题' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '标题: 副标题', '冒号应保留');
});

// --- Y.4 # 号字段值 ---
await test('Y.4 # 号字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '# 热门话题' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '# 热门话题', '# 号应保留');
});

// --- Y.5 方括号和花括号 ---
await test('Y.5 方括号和花括号字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '测试 [括号] 和 {花括号}' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '测试 [括号] 和 {花括号}', '方括号和花括号应保留');
});

// --- Y.6 换行与回车 ---
await test('Y.6 换行字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '第一行\n第二行' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '第一行\n第二行', '换行应保留');
});

// --- Y.7 中文和日文 ---
await test('Y.7 中文和日文字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '春天の日記 测试中文' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '春天の日記 测试中文', '中文和日文应保留');
});

// --- Y.8 空字符串 ---
await test('Y.8 空字符串字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, author: '' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.author, '', '空字符串应保留');
});

// --- Y.9 看起来像数字的字符串 ---
await test('Y.9 看起来像数字的字符串能被 YAML Parser 正确解析为字符串', () => {
  const item = { ...noteItem, subjectId: '12345' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.douban_id, '12345', '看起来像数字的字符串应保留为字符串');
});

// --- Y.10 布尔字面量作为字符串 ---
await test('Y.10 true/false 字符串能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: 'true' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, 'true', 'true 字符串应保留为字符串');
});

// --- Y.11 数组标签 ---
await test('Y.11 包含特殊字符的数组标签能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, tags: ['生活', 'C++', 'A&B'] };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(Array.isArray(fm.tags), true, 'tags 应为数组');
  assertEqual(fm.tags.length, 3, '应有 3 个标签');
  assertEqual(fm.tags[0], '生活', '第一个标签应正确');
  assertEqual(fm.tags[1], 'C++', '第二个标签应正确');
  assertEqual(fm.tags[2], 'A&B', '第三个标签应正确');
});

// --- Y.12 前后空格 ---
await test('Y.12 前后空格字段值能被 YAML Parser 正确解析', () => {
  const item = { ...noteItem, title: '  带空格的标题  ' };
  const files = buildObsidianMd([item]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, '  带空格的标题  ', '前后空格应保留');
});

// --- Y.13 所有字段一致性验证 ---
await test('Y.13 所有 frontmatter 字段与原始数据一致', () => {
  const files = buildObsidianMd([noteItem]);
  const fm = extractFrontmatter(files[0].content);
  assertEqual(fm.title, noteItem.title, 'title 应一致');
  assertEqual(fm.media_type, noteItem.mediaType, 'media_type 应一致');
  assertEqual(fm.douban_id, noteItem.subjectId, 'douban_id 应一致');
  assertEqual(fm.douban_url, noteItem.link, 'douban_url 应一致');
  assertEqual(fm.published_at, noteItem.publishedAt, 'published_at 应一致');
  assertEqual(fm.author, noteItem.author, 'author 应一致');
  assertEqual(Array.isArray(fm.tags), true, 'tags 应为数组');
  assertEqual(fm.tags.length, noteItem.tags.length, 'tags 长度应一致');
  for (let i = 0; i < noteItem.tags.length; i++) {
    assertEqual(fm.tags[i], noteItem.tags[i], `tags[${i}] 应一致`);
  }
  assertEqual(fm.export_source, 'douban-books-movies-music-exporter', 'export_source 应一致');
});

function assertEqual(actual, expected, msg) {
  assert.strictEqual(actual, expected, msg);
}

console.log(`\n===== YAML Frontmatter 测试结果: ${passed} 通过, ${failed} 失败 =====\n`);
if (failed > 0) process.exit(1);
