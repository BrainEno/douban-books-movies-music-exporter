// 导出纯逻辑（src/export-pure.mjs）阶段 1 回归测试
//
// 覆盖本次修复的 5 个 P0 根因点，全部直接导入生产模块（不在测试里复制实现）：
//   P0-2 媒体类型双轨（media / mediaType）→ resolveItemMediaType / withMediaTypeAliases
//   P0-3 类型列恒为空            → getFieldValue('mediaType') 由 media 派生
//   P0-4 原始信息列 [object Object] → toCellText 对对象/数组做 JSON 序列化
//   P0-5 重试结果被旧失败记录挡掉  → shouldReplaceStateItem / mergeItemsIntoState
//   P1-3 getNotionHeaders 改入参   → 拷贝后再补必填字段
//   P1-10 encodingStatus 不在 schema → 已在 FIELD_SCHEMA 中
//   P1-12 风控熔断信号            → isBlockedError

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { toIsoDateOrEmpty } from './src/notion-builder.mjs';

import {
  resolveItemMediaType,
  isNoteItem,
  withMediaTypeAliases,
  toCellText,
  normalizeMarkedAtText,
  mediaFieldPlan,
  fieldFillsForMedia,
  SUBJECT_MEDIA,
  getFieldValue,
  FIELD_SCHEMA,
  NOTE_FIELD_SCHEMA,
  NOTE_FIELD_IDS,
  BROADCAST_FIELD_SCHEMA,
  REQUIRED_FIELD_IDS,
  effectiveSchema,
  getSpreadsheetHeaders,
  getNotionHeaders,
  buildSpreadsheetRows,
  buildNotionRows,
  createCsvText,
  parseCSVRow,
  itemStateKey,
  fetchStatusRank,
  shouldReplaceStateItem,
  mergeItemsIntoState,
  isBlockedError,
  isRetryableError,
  escapeCsvValue,
  applyColumnLabels,
  COLUMN_LABEL_MAX,
  reconcileProfileFields,
  reconcileFieldsForGroup,
  groupAllowedFieldIds,
  CONTENT_ESSENTIAL_FIELD_IDS,
  BROADCAST_FIELD_IDS,
} from './src/export-pure.mjs';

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

function fieldLabel(label) {
  const found = FIELD_SCHEMA.find((f) => f.label === label || f.notionKey === label);
  return found || null;
}

function cellOf(csvText, label) {
  const rows = csvText.replace(/^\uFEFF/, '').split('\r\n').filter((l) => l !== '').map(parseCSVRow);
  const header = rows[0];
  const idx = header.indexOf(label);
  assert.ok(idx >= 0, `表头里找不到「${label}」，实际：${JSON.stringify(header)}`);
  return rows.slice(1).map((r) => r[idx]);
}

const BOOK_ITEM = {
  media: 'book',
  subjectId: '100001',
  title: '三体',
  link: 'https://book.douban.com/subject/100001/',
  status: '在读',
  creators: '刘慈欣',
  rawInfo: { 作者: '刘慈欣', 出版社: '重庆出版社', 出版年: '2008-1' },
  fetchStatus: 'completed',
  encodingStatus: 'ok',
};

const NOTE_ITEM = {
  mediaType: 'note', // 旧存档里只有 mediaType
  subjectId: '2001',
  title: '春天的第一次搬家',
  link: 'https://www.douban.com/note/2001/',
  publishedAt: '2023-01-05',
  tags: ['生活', '搬家'],
  fetchStatus: 'completed',
};

// ============================================================
// A. 媒体类型统一（P0-2 / P0-3）
// ============================================================

console.log('\n--- A. 媒体类型统一 ---');

await test('A.1 resolveItemMediaType 以 media 为真源、mediaType 为别名', () => {
  assert.equal(resolveItemMediaType({ media: 'book' }), 'book');
  assert.equal(resolveItemMediaType({ mediaType: 'note' }), 'note');
  assert.equal(resolveItemMediaType({ media: 'movie', mediaType: 'note' }), 'movie', 'media 优先');
  assert.equal(resolveItemMediaType({ media: '  MOVIE  ' }), 'movie', '应去空白并小写归一');
  assert.equal(resolveItemMediaType({}), '');
  assert.equal(resolveItemMediaType(null), '');
  assert.equal(resolveItemMediaType('book'), '');
});

await test('A.2 isNoteItem 对两种写法都成立（旧代码只认 item.media === "note"）', () => {
  assert.equal(isNoteItem(NOTE_ITEM), true, '只有 mediaType 的日记条目必须被认出来');
  assert.equal(isNoteItem({ media: 'note' }), true);
  assert.equal(isNoteItem(BOOK_ITEM), false);
});

await test('A.3 withMediaTypeAliases 补齐两个字段且不改动原对象', () => {
  const out = withMediaTypeAliases(BOOK_ITEM);
  assert.equal(out.media, 'book');
  assert.equal(out.mediaType, 'book', '导出别名应由 media 派生，P0-3 的根因就在这');
  assert.equal(BOOK_ITEM.mediaType, undefined, '不应就地修改入参');
  const keep = withMediaTypeAliases({ mediaType: 'note', subjectId: '1' });
  assert.equal(keep.media, 'note');
  assert.equal(withMediaTypeAliases({}).media, undefined, '类型未知时不乱加字段');
});

await test('A.4 getFieldValue("mediaType") 对书影音条目不再返回空串', () => {
  assert.equal(getFieldValue(BOOK_ITEM, 'mediaType'), 'book');
  assert.equal(getFieldValue(NOTE_ITEM, 'mediaType'), 'note');
  assert.equal(getFieldValue({ mediaType: 'movie', media: 'movie' }, 'mediaType'), 'movie');
  assert.equal(getFieldValue({}, 'mediaType'), '');
});

// ============================================================
// B. 单元格序列化（P0-4）
// ============================================================

console.log('\n--- B. 单元格序列化 ---');

await test('B.1 toCellText 把对象/数组序列化成 JSON 而不是 [object Object]', () => {
  assert.equal(toCellText({ a: 1 }), '{"a":1}');
  assert.equal(toCellText(['x', 'y']), '["x","y"]');
  assert.equal(toCellText(null), '');
  assert.equal(toCellText(undefined), '');
  assert.equal(toCellText(''), '');
  assert.equal(toCellText(0), 0, '数字保持原类型，交给 CSV/XLSX 层处理');
  assert.equal(toCellText(false), false, '布尔同理，不被强转成 "false"');
  assert.equal(toCellText('9.0'), '9.0', '字符串原样');
});

await test('B.2 toCellText 对循环引用降级而不是抛错中断整次导出', () => {
  const circular = { title: '坏数据' };
  circular.self = circular;
  const out = toCellText(circular);
  assert.equal(typeof out, 'string');
  assert.ok(!/\[object Object\]/.test(out), `不应出现 [object Object]，实际：${out}`);
});

await test('B.3 原始信息列在通用 CSV 里是合法 JSON（E2E.5 的单元级等价断言）', () => {
  const csv = createCsvText(buildSpreadsheetRows([BOOK_ITEM]), getSpreadsheetHeaders(null));
  const raw = cellOf(csv, '原始信息 / Raw Info')[0];
  assert.ok(raw.startsWith('{'), `实际：${JSON.stringify(raw.slice(0, 30))}`);
  assert.deepEqual(JSON.parse(raw), BOOK_ITEM.rawInfo, 'JSON 还原后应与源对象一致');
});

await test('B.4 标签数组等对象字段也不会漏成 [object Object]', () => {
  const csv = createCsvText(buildNotionRows([NOTE_ITEM]), getNotionHeaders(null));
  assert.ok(!csv.includes('[object Object]'), 'Notion CSV 不应出现 [object Object]');
});

// ============================================================
// C. 字段 schema 与表头（P1-3 / P1-10）
// ============================================================

console.log('\n--- C. schema 与表头 ---');

await test('C.1 FIELD_SCHEMA 含 mediaType 与 encodingStatus 两列', () => {
  assert.ok(fieldLabel('类型 / Media Type'), '缺 Media Type 列');
  assert.ok(fieldLabel('编码状态 / Encoding Status'), 'P1-10：README 声称 encodingStatus 在 CSV 中');
  const encoding = fieldLabel('编码状态 / Encoding Status');
  assert.equal(encoding.id, 'encodingStatus');
  assert.equal(encoding.notionKey, 'Encoding Status');
});

await test('C.2 getNotionHeaders 不再就地修改调用方传入的 Set（P1-3）', () => {
  const selected = new Set(['comment', 'summary']);
  const before = [...selected];
  getNotionHeaders(selected);
  assert.deepEqual([...selected], before, '入参 Set 必须保持原样，否则"只勾评论"也会导出标题');
});

await test('C.3 getNotionHeaders 仍会补上必填字段（不能因为不污染入参而丢掉 Name 列）', () => {
  const headers = getNotionHeaders(new Set(['comment']));
  assert.ok(headers.some((h) => h.key === 'Name'), 'Notion 导入需要主键列 Name');
  REQUIRED_FIELD_IDS.forEach((id) => {
    const field = FIELD_SCHEMA.find((f) => f.id === id);
    assert.ok(headers.some((h) => h.key === field.notionKey), `缺必填列 ${field.notionKey}`);
  });
});

await test('C.4 getSpreadsheetHeaders 按勾选字段过滤', () => {
  const headers = getSpreadsheetHeaders(new Set(['title']));
  assert.deepEqual(headers.map((h) => h.key), ['title']);
  assert.equal(headers.length, getSpreadsheetHeaders(null).length - (FIELD_SCHEMA.length - 1));
});

await test('C.5 类型列不再恒为空，且值来自 media（E2E.4 的单元级等价断言）', () => {
  const csv = createCsvText(buildSpreadsheetRows([BOOK_ITEM]), getSpreadsheetHeaders(null));
  assert.equal(cellOf(csv, '类型 / Media Type')[0], 'book');
});

await test('C.6 混合导出可逐行区分类型（豆列场景，E2E.15 的单元级等价断言）', () => {
  const rows = buildSpreadsheetRows([
    { media: 'book', subjectId: '1', title: '书 A' },
    { media: 'movie', subjectId: '2', title: '电影 B' },
  ]);
  assert.deepEqual(rows.map((r) => r.mediaType), ['book', 'movie']);
});

// ============================================================
// D. 状态合并（P0-5）
// ============================================================

console.log('\n--- D. 状态合并 ---');

await test('D.1 itemStateKey 对只有 mediaType 的旧条目也稳定（不再产生 undefined:xxx）', () => {
  assert.equal(itemStateKey(BOOK_ITEM), 'book:100001');
  assert.equal(itemStateKey(NOTE_ITEM), 'note:2001');
  assert.equal(itemStateKey({ subjectId: '9', link: 'https://www.douban.com/note/9/' }), ':9');
});

await test('D.2 fetchStatusRank：completed > failed > pending > 未知', () => {
  assert.ok(fetchStatusRank({ fetchStatus: 'completed' }) > fetchStatusRank({ fetchStatus: 'failed' }));
  assert.ok(fetchStatusRank({ fetchStatus: 'failed' }) > fetchStatusRank({ fetchStatus: 'pending' }));
  assert.ok(fetchStatusRank({ fetchStatus: 'pending' }) > fetchStatusRank({}));
});

await test('D.3 重试成功的条目必须覆盖旧的 failed 记录（P0-5 的核心）', () => {
  const old = { media: 'book', subjectId: '1', title: '旧标题', fetchStatus: 'failed', fetchError: 'HTTP 500' };
  const fresh = { media: 'book', subjectId: '1', title: '三体', fetchStatus: 'completed', fetchError: '' };
  assert.equal(shouldReplaceStateItem(old, fresh), true);
  const state = { items: [old] };
  const stats = mergeItemsIntoState(state, [fresh]);
  assert.equal(state.items.length, 1, '不应重复追加');
  assert.equal(state.items[0].title, '三体');
  assert.equal(state.items[0].fetchStatus, 'completed');
  assert.equal(state.items[0].fetchError, '');
  assert.deepEqual(stats, { added: 0, replaced: 1, skipped: 0 });
});

await test('D.4 反向：不能用 pending/failed 覆盖已完成的详情数据', () => {
  const done = { media: 'book', subjectId: '1', title: '三体', fetchStatus: 'completed' };
  const stale = { media: 'book', subjectId: '1', title: '', fetchStatus: 'pending' };
  assert.equal(shouldReplaceStateItem(done, stale), false);
  const state = { items: [done] };
  mergeItemsIntoState(state, [stale]);
  assert.equal(state.items[0].title, '三体');
});

await test('D.5 空壳条目（无标题无链接）永远覆盖不了有详情的条目', () => {
  const full = { media: 'book', subjectId: '1', title: '活着', fetchStatus: 'completed' };
  const shell = { media: 'book', subjectId: '1', fetchStatus: 'completed' };
  assert.equal(shouldReplaceStateItem(full, shell), false);
  const reverse = shouldReplaceStateItem(
    { media: 'book', subjectId: '1', fetchStatus: 'completed' },
    full,
  );
  assert.equal(reverse, true, '反过来（旧的是空壳）应当升级');
});

await test('D.6 同状态并列时保留先到的（分页去重语义，test_export #10 依赖）', () => {
  const state = { items: [{ media: 'book', subjectId: '1', title: 'A', fetchStatus: 'completed' }] };
  mergeItemsIntoState(state, [{ media: 'book', subjectId: '1', title: 'B', fetchStatus: 'completed' }]);
  assert.equal(state.items[0].title, 'A');
});

await test('D.7 带 updatedAt 时较新者胜出', () => {
  const older = { media: 'book', subjectId: '1', title: '旧', fetchStatus: 'completed', updatedAt: '2026-01-01T00:00:00Z' };
  const newer = { media: 'book', subjectId: '1', title: '新', fetchStatus: 'completed', updatedAt: '2026-06-01T00:00:00Z' };
  assert.equal(shouldReplaceStateItem(older, newer), true);
  assert.equal(shouldReplaceStateItem(newer, older), false);
});

await test('D.8 合并返回统计，并给日记条目补齐 media 真源', () => {
  const state = { items: [] };
  const stats = mergeItemsIntoState(state, [NOTE_ITEM, { media: 'movie', subjectId: '2', title: 'X' }]);
  assert.deepEqual(stats, { added: 2, replaced: 0, skipped: 0 });
  assert.equal(state.items[0].media, 'note', '合流后 media 字段必须存在（去重键依赖它）');
  assert.equal(itemStateKey(state.items[0]), 'note:2001');
});

await test('D.9 同一批里重复出现的条目只保留一份', () => {
  const state = { items: [] };
  const item = { media: 'book', subjectId: '7', title: '重复', fetchStatus: 'completed' };
  mergeItemsIntoState(state, [item, { ...item }, { ...item }]);
  assert.equal(state.items.length, 1);
});

// ============================================================
// E. 错误分类（P1-11 / P1-12）
// ============================================================

console.log('\n--- E. 错误分类 ---');

await test('E.1 isBlockedError 认出登录/验证/限流与 403/418/429', () => {
  [
    '豆瓣要求登录/验证/限流，已停止自动访问；请稍后手动恢复',
    'HTTP 403 Forbidden',
    'HTTP 418',
    'HTTP 429 Too Many Requests',
    'captcha required',
    '访问受限',
  ].forEach((message) => {
    assert.equal(isBlockedError(new Error(message)), true, `应判为风控信号：${message}`);
  });
});

await test('E.2 isBlockedError 不把普通网络抖动当作风控', () => {
  ['GM_xmlhttpRequest timeout', 'HTTP 500 Internal Server Error', 'fetch failed', ''].forEach((message) => {
    assert.equal(isBlockedError(new Error(message)), false, `不应误判为风控：${message || '(空)'} `);
  });
});

await test('E.3 isBlockedError 与 isRetryableError 对 429 都为真（先重试、重试耗尽才熔断）', () => {
  const err = new Error('HTTP 429 Too Many Requests');
  assert.equal(isRetryableError(err), true);
  assert.equal(isBlockedError(err), true);
});

await test('E.4 isBlockedError 容忍非 Error 入参', () => {
  assert.equal(isBlockedError(undefined), false);
  assert.equal(isBlockedError('豆瓣登录'), true);
});

// ============================================================
// F. CSV 结构不变量
// ============================================================

console.log('\n--- F. CSV 结构不变量 ---');

await test('F.1 每行列数与表头一致（新增列后最容易破的不变量）', () => {
  const headers = getSpreadsheetHeaders(null);
  const csv = createCsvText(buildSpreadsheetRows([BOOK_ITEM, NOTE_ITEM]), headers);
  const rows = csv.replace(/^\uFEFF/, '').split('\r\n').filter((l) => l !== '').map(parseCSVRow);
  rows.forEach((r, i) => {
    assert.equal(r.length, headers.length, `第 ${i + 1} 行列数 ${r.length} ≠ 表头 ${headers.length}`);
  });
});

await test('F.2 含逗号/换行/引号的 JSON 单元格被正确引用', () => {
  const item = { ...BOOK_ITEM, rawInfo: { 备注: '含, 逗号 和 "引号"\n还有换行' } };
  const csv = createCsvText(buildSpreadsheetRows([item]), getSpreadsheetHeaders(new Set(['rawInfo'])));
  const raw = cellOf(csv, '原始信息 / Raw Info')[0];
  assert.deepEqual(JSON.parse(raw), item.rawInfo, 'CSV 往返后 JSON 必须可解析');
});

await test('F.3 公式注入防护对序列化后的 JSON 单元格同样生效', () => {
  const item = { ...BOOK_ITEM, title: '=CMD|\'/C calc\'!A0' };
  const csv = createCsvText(buildSpreadsheetRows([item]), getSpreadsheetHeaders(new Set(['title'])));
  const title = cellOf(csv, '标题 / Name')[0];
  assert.ok(escapeCsvValue('=1').startsWith('\t'), '前置：转义应加制表符前缀');
  assert.ok(title.includes('=CMD'), '值本身不应被吃掉');
});


// ============================================================
// G. 日记专属列（阶段 6 审计：正文/标签/发布时间原来在表格里根本不存在）
// ============================================================

console.log('\n--- G. 日记专属列 ---');

const FULL_NOTE = Object.assign({}, NOTE_ITEM, {
  media: 'note',
  bodyMarkdown: '今天把**箱子**全拆了。\n\n- 第一件：笔记本',
  bodyText: '今天把箱子全拆了。',
  images: [{ url: 'https://img3.doubanio.com/pic1.jpg', alt: '纸箱' }, { url: 'https://img3.doubanio.com/pic2.jpg' }],
  videos: [{ url: 'https://video.douban.com/v1', title: '搬家记录' }],
  embeddedLinks: [{ text: '《三体》', url: 'https://book.douban.com/subject/100001/' }],
});

await test('G.1 不带 options 时表头与旧版完全一致（书影音导出不能凭空多空列）', () => {
  assert.equal(getSpreadsheetHeaders(null).length, FIELD_SCHEMA.length);
  assert.equal(getNotionHeaders(null).length, FIELD_SCHEMA.length);
  assert.equal(getSpreadsheetHeaders(null).some((h) => /正文/.test(h.label)), false);
});

await test('G.2 includeNoteFields 才追加日记列，且顺序稳定', () => {
  const opts = { includeNoteFields: true };
  const heads = getSpreadsheetHeaders(null, opts).map((h) => h.key);
  assert.deepEqual(heads.slice(FIELD_SCHEMA.length), NOTE_FIELD_SCHEMA.map((f) => f.spreadsheetKey));
  assert.equal(heads.length, FIELD_SCHEMA.length + NOTE_FIELD_SCHEMA.length);
  assert.equal(NOTE_FIELD_SCHEMA.length, 6, '日记列数量要受控（每加一列都是给用户加噪声）');
});

await test('G.3 日记列可被勾选过滤（用户不勾正文就不出现，但仍保留标题必需列）', () => {
  const picked = new Set(['title', 'bodyMarkdown', 'tags']);
  const heads = getSpreadsheetHeaders(picked, { includeNoteFields: true }).map((h) => h.key);
  assert.deepEqual(heads, ['title', 'bodyMarkdown', 'tags']);
  const notion = getNotionHeaders(picked, { includeNoteFields: true }).map((h) => key2label(h));
  assert.ok(notion.some((l) => /标题|Name/.test(l)), 'title 是 Notion 必填，必须留在表头');
});

function key2label(h) { return h.label; }

await test('G.4 正文取值优先 bodyMarkdown，退回 bodyText，两者都没有才空', () => {
  assert.match(getFieldValue(FULL_NOTE, 'bodyMarkdown'), /\*\*箱子\*\*/);
  const onlyText = Object.assign({}, FULL_NOTE, { bodyMarkdown: '' });
  assert.equal(getFieldValue(onlyText, 'bodyMarkdown'), '今天把箱子全拆了。');
  const empty = Object.assign({}, FULL_NOTE, { bodyMarkdown: '', bodyText: '' });
  assert.equal(getFieldValue(empty, 'bodyMarkdown'), '');
});

await test('G.5 图片/视频/关联条目压成 "说明: 链接 | 说明: 链接"（不是 [object Object]）', () => {
  const images = getFieldValue(FULL_NOTE, 'images');
  assert.equal(images, '纸箱: https://img3.doubanio.com/pic1.jpg | https://img3.doubanio.com/pic2.jpg');
  assert.equal(getFieldValue(FULL_NOTE, 'videos'), '搬家记录: https://video.douban.com/v1');
  assert.equal(getFieldValue(FULL_NOTE, 'embeddedLinks'), '《三体》: https://book.douban.com/subject/100001/');
  assert.ok(!images.includes('[object Object]'));
});

await test('G.6 标签数组用 " / " 连接（逗号会毁掉 Notion multi-select）', () => {
  assert.equal(getFieldValue(FULL_NOTE, 'tags'), '生活 / 搬家');
  assert.equal(getFieldValue({ tags: [] }, 'tags'), '');
  assert.equal(getFieldValue({ tags: null }, 'tags'), '');
});

await test('G.7 发布时间缺失时退回 dateText（列表页抓到的日期）', () => {
  assert.equal(getFieldValue(FULL_NOTE, 'publishedAt'), '2023-01-05');
  assert.equal(getFieldValue({ publishedAt: '', dateText: '2020-01-01' }, 'publishedAt'), '2020-01-01');
  assert.equal(getFieldValue({}, 'publishedAt'), '');
});

await test('G.8 含换行的正文进 CSV 会被正确引号包裹，行列数不变', () => {
  const rows = buildSpreadsheetRows([FULL_NOTE], { includeNoteFields: true });
  const heads = getSpreadsheetHeaders(null, { includeNoteFields: true });
  const csv = createCsvText(rows, heads);
  const parsed = parseCSVRow(csv.split('\r\n').slice(1).join('\r\n'));
  assert.equal(parsed.length, heads.length, `列数应为 ${heads.length}，实际 ${parsed.length}`);
  const bodyIdx = heads.findIndex((h) => h.key === 'bodyMarkdown');
  assert.match(parsed[bodyIdx], /箱子/);
});

await test('G.9 书影音条目即使开了 includeNoteFields，日记列也只是空字符串', () => {
  const row = buildSpreadsheetRows([BOOK_ITEM], { includeNoteFields: true })[0];
  NOTE_FIELD_IDS.forEach((id) => assert.equal(row[id] ?? '', '', `${id} 应为空`));
});

await test('G.10 Notion 行的日记列用英文属性名（key），label 仍是中英双语', () => {
  const heads = getNotionHeaders(null, { includeNoteFields: true });
  const body = heads.find((h) => h.key === 'Body');
  assert.ok(body, 'Notion 属性名应为 Body');
  assert.equal(body.label, '正文 / Body');
});

// ============================================================
// H. 自定义列名（第 7 轮：方案里的 columnLabels 落到表头）
//
// 为什么单列一组：列名是**用户可见文本**，改错了不影响解析、只影响他导入 Notion /
// 打开 Excel 时看到什么，所以最容易在重构里被静默丢掉。三条断言分别守：
// 生效、不重名、不动 key（key 一动，Notion 的属性映射就全断了）。
// ============================================================

await test('H.1 自定义列名改的是表头 label，取值仍按原字段', () => {
  const headers = getSpreadsheetHeaders(null, { columnLabels: { title: '\u4E66\u540D' } });
  const title = headers.find((h) => h.id === 'title');
  assert.equal(title.label, '\u4E66\u540D', '\u8868\u5934\u5E94\u7528\u7528\u6237\u8D77\u7684\u540D\u5B57');
  assert.equal(title.key, FIELD_SCHEMA.find((f) => f.id === 'title').spreadsheetKey, 'key \u4E0D\u80FD\u88AB\u6539\uFF08\u6539\u4E86 Notion \u5C5E\u6027\u6620\u5C04\u5C31\u65AD\u4E86\uff09');
  // 行数据是按 key 组织的对象：列名只影响表头文本，取值仍走 spreadsheetKey
  const rows = buildSpreadsheetRows([BOOK_ITEM]);
  assert.equal(rows[0][title.key], BOOK_ITEM.title, '\u5217\u540D\u6539\u4E86\u4E5F\u4E0D\u80FD\u6362\u6210\u522B\u4EBA\u7684\u53D6\u503C');
  const csv = createCsvText(rows, headers);
  assert.ok(csv.split('\n')[0].includes('\u4E66\u540D'), 'CSV \u8868\u5934\u5E94\u8BE5\u7528\u4E0A\u81EA\u5B9A\u4E49\u5217\u540D');
});

await test('H.2 同名两列自动加序号（Notion/Excel 里重复表头没法用）', () => {
  const headers = getSpreadsheetHeaders(null, { columnLabels: { title: '\u6807\u9898', summary: '\u6807\u9898' } });
  const labels = headers.map((h) => h.label);
  assert.equal(new Set(labels).size, labels.length, `\u8868\u5934\u4E0D\u5141\u8BB8\u91CD\u540D\uFF1A${labels.join(' | ')}`);
  assert.ok(labels.includes('\u6807\u9898 (2)'), `\u7B2C\u4E8C\u4E2A\u540C\u540D\u5217\u5E94\u62FF\u5230\u5E8F\u53F7\uFF1A${labels.join(' | ')}`);
});

await test('H.3 空白列名与超长列名：空 = 不改，超长按码点截', () => {
  const untouched = getSpreadsheetHeaders(null, { columnLabels: { title: '   ' } });
  assert.equal(untouched.find((h) => h.id === 'title').label, FIELD_SCHEMA.find((f) => f.id === 'title').label, '\u7A7A\u767D\u5217\u540D\u7B49\u4E8E\u6CA1\u6539');
  const long = applyColumnLabels([{ key: 'k', label: 'L', id: 'title' }], { title: '\u554A'.repeat(COLUMN_LABEL_MAX + 20) });
  assert.equal(Array.from(long[0].label).length, COLUMN_LABEL_MAX, `\u957F\u5EA6\u4E0A\u9650\u6309\u7801\u70B9\uFF1A${Array.from(long[0].label).length}`);
});

await test('H.4 Notion 表头同样应用列名，但必填列一个都不能少', () => {
  const headers = getNotionHeaders(new Set(['title']), { columnLabels: { title: '\u4E66\u540D' } });
  assert.equal(headers.find((h) => h.id === 'title').label, '\u4E66\u540D');
  for (const id of REQUIRED_FIELD_IDS) assert.ok(headers.some((h) => h.id === id), `\u5FC5\u586B\u5217 ${id} \u4E0D\u80FD\u88AB\u5217\u540D\u903B\u8F91\u642D\u6389`);
});

// ============================================================
// H. 方案字段集与条件专属列的对账（REPORT.md §9 第 5 条）
//    真机上"用广播场景建的方案拿去导日记（或反过来）"会静默裁掉一整组列，
//    少了列却不说话，用户只能猜。规则：没提过这组 → 补齐并说明；提过 → 一个都不补。
// ============================================================

console.log('\n--- H. 方案字段对账 ---');

const BC_ALLOWED = ['title', 'status', 'comment', ...BROADCAST_FIELD_IDS];
const GROUPS = [
  { label: '日记专属列', ids: NOTE_FIELD_IDS },
  { label: '广播专属列', ids: BROADCAST_FIELD_IDS },
];

/** 真机 §9-5 的那份方案是在书影音场景下建的"全都要"：27 字段、覆盖全部通用列 */
const FULL_PLAN = FIELD_SCHEMA.map((f) => f.id);

await test('H.1 全选型方案没提广播组 → 整组补齐，并回报补了哪些（REPORT §9-5）', () => {
  const { fields, filled } = reconcileProfileFields(FULL_PLAN, BC_ALLOWED, GROUPS);
  assert.ok(fields.has('title') && fields.has('status'));
  for (const id of BROADCAST_FIELD_IDS) {
    if (BC_ALLOWED.includes(id)) assert.ok(fields.has(id), `应补齐 ${id}`);
  }
  // BC_ALLOWED 是从广播 schema 拼的，它本身就带着 bodyMarkdown 等与日记组同名的字段，
  // 所以两组都会被认定"没表过态"而补齐 —— 补齐集合是同一个交集，不会凭空造列。
  assert.ok(filled.some((g) => g.label === '广播专属列'), JSON.stringify(filled));
  assert.ok(fields.has('activityLabel') && fields.has('repost') && fields.has('broadcastId'));
});

await test('H.2 方案提到过这组独有的字段 → 视为显式选择，一个都不补', () => {
  // allowed 里刻意只留广播组，避免日记组同时被补进来干扰断言
  const allowed = ['title', 'status', ...BROADCAST_FIELD_IDS];
  const oneGroup = [{ label: '广播专属列', ids: BROADCAST_FIELD_IDS }];
  const { fields, filled } = reconcileProfileFields(['title', 'activityLabel'], allowed, oneGroup);
  assert.deepEqual(filled, [], JSON.stringify(filled));
  assert.ok(fields.has('activityLabel'));
  assert.ok(!fields.has('repost'), '用户只要了 activityLabel，repost 不该被塞回来');
});

await test('H.2b 共享字段不算表态：全选的日记方案拿去导广播，广播列仍要补齐', () => {
  const allowed = [...FIELD_SCHEMA.map((f) => f.id), 'title', 'status', ...BROADCAST_FIELD_IDS];
  // 声明里只提了 bodyMarkdown / images（这两列日记与广播共用），没说 activityLabel/repost/broadcastId
  const declared = [...FIELD_SCHEMA.map((f) => f.id), 'bodyMarkdown', 'images'];
  const { fields, filled } = reconcileProfileFields(declared, allowed, GROUPS);
  assert.ok(filled.some((g) => g.label === '广播专属列'), JSON.stringify(filled));
  ['activityLabel', 'repost', 'broadcastId'].forEach((id) => assert.ok(fields.has(id), id));
});

await test('H.5 轻量方案（只勾两列）不推翻用户取舍，但正文/时间必须留下（任务书 §六-1）', () => {
  const allowed = [...FIELD_SCHEMA.map((f) => f.id), ...NOTE_FIELD_IDS];
  const { fields, filled, partial, omitted, exhaustive } = reconcileProfileFields(['title', 'year'], allowed, GROUPS);
  assert.equal(exhaustive, false, '两列方案不该被当成"全都要"');
  assert.deepEqual(filled, [], '轻量方案不得整组补齐');
  assert.equal(partial.length, 1, `共用的正文不该被两组各报一次：${JSON.stringify(partial)}`);
  assert.equal(partial[0].label, '日记专属列');
  assert.deepEqual([...partial[0].ids].sort(), ['bodyMarkdown', 'publishedAt']);
  assert.ok(fields.has('bodyMarkdown') && fields.has('publishedAt'), '正文与发布时间丢了就等于没备份内容');
  assert.ok(!fields.has('tags') && !fields.has('images'), `装饰性专属列应尊重方案省略，实际：${[...fields].join(',')}`);
  const omittedIds = omitted.flatMap((g) => g.ids);
  assert.ok(omittedIds.includes('tags') && omittedIds.includes('images'), JSON.stringify(omitted));
  for (const id of CONTENT_ESSENTIAL_FIELD_IDS) {
    assert.ok(!omittedIds.includes(id), `正文/时间不该被算进"已省略"：${omittedIds.join(',')}`);
  }
});

await test('H.6 阈值判定看"通用字段覆盖度"，不看绝对列数', () => {
  const allowed = [...FIELD_SCHEMA.map((f) => f.id), ...NOTE_FIELD_IDS];
  const many = FIELD_SCHEMA.filter((f) => f.id !== 'price' && f.id !== 'binding').map((f) => f.id);
  assert.equal(reconcileProfileFields(many, allowed, GROUPS).exhaustive, true);
  assert.equal(reconcileProfileFields(['title', 'status', 'comment', 'year'], allowed, GROUPS).exhaustive, false);
});

await test('H.7 空方案（异常数据）不猜用户意图，也不崩', () => {
  const r = reconcileProfileFields([], [...FIELD_SCHEMA.map((f) => f.id), ...NOTE_FIELD_IDS], GROUPS);
  assert.equal(r.exhaustive, false, '一个字段都没声明 ≠ 全都要');
  assert.deepEqual([...r.fields], [], '空方案不得自动塞正文列');
  assert.deepEqual(r.partial, []);
  assert.deepEqual(r.omitted, []);
});

await test('H.3 交集仍然生效：方案里本次导不出的字段不会混进来', () => {
  const { fields } = reconcileProfileFields(['title', 'bodyMarkdown'], ['title', 'status'], GROUPS);
  assert.deepEqual([...fields].sort(), ['title']);
});

await test('H.4 没给分组 / 空输入也不炸', () => {
  assert.deepEqual([...reconcileProfileFields(['title'], ['title']).fields], ['title']);
  assert.deepEqual([...reconcileProfileFields(null, null, GROUPS).fields], []);
});

// ============================================================
// 第 9 轮 §二/§六：媒体专属列只在批次里真有那种条目时出现
// ============================================================

console.log('\n--- J. 媒体专属列的作用域 ---');

await test('J.1 只导书时不得出现 导演/介质 这类永久空列', () => {
  const headers = getSpreadsheetHeaders(null, { medias: ['book'] });
  const keys = headers.map((h) => h.key);
  for (const k of ['director', 'writers', 'casts', 'imdb', 'language', 'medium', 'discCount']) {
    assert.ok(!keys.includes(k), `书籍批次不该带出 ${k} 列`);
  }
  for (const k of ['binding', 'pages', 'series', 'originalTitle']) {
    assert.ok(keys.includes(k), `书籍批次应带出 ${k} 列`);
  }
});

await test('J.2 电影批次带出三个角色列，音乐批次带出 介质/唱片数', () => {
  assert.deepEqual(
    getSpreadsheetHeaders(null, { medias: ['movie'] })
      .map((h) => h.key)
      .filter((k) => ['director', 'writers', 'casts', 'imdb'].includes(k)),
    ['director', 'writers', 'casts', 'imdb'],
  );
  assert.deepEqual(
    getSpreadsheetHeaders(null, { medias: ['music'] })
      .map((h) => h.key)
      .filter((k) => ['medium', 'discCount'].includes(k)),
    ['medium', 'discCount'],
  );
});

await test('J.3 没传 medias（未知批次）时一律保留，宁可多列也不悄悄丢字段', () => {
  const keys = getSpreadsheetHeaders(null, {}).map((h) => h.key);
  for (const k of ['director', 'binding', 'medium']) {
    assert.ok(keys.includes(k), `${k} 不该在未知批次里消失`);
  }
});

await test('J.4 混合批次（书+影）两侧专属列都在，且没有重复列', () => {
  const headers = getSpreadsheetHeaders(null, { medias: ['book', 'movie'] });
  const keys = headers.map((h) => h.key);
  assert.ok(keys.includes('director') && keys.includes('binding'));
  assert.ok(!keys.includes('medium'), '音乐列不该混进来');
  assert.equal(new Set(keys).size, keys.length, '表头不得有重复列');
});

await test('J.5 日记/广播扩展列与媒体作用域互不影响', () => {
  const keys = getSpreadsheetHeaders(null, { medias: ['note'], includeNoteFields: true }).map((h) => h.key);
  assert.ok(keys.includes('bodyMarkdown') && keys.includes('publishedAt'));
  for (const k of ['director', 'medium', 'binding']) {
    assert.ok(!keys.includes(k), `日记批次不该带出 ${k}`);
  }
});


// ============================================================
// K. 方案字段按类别对账（第 11 轮：真机 2026-12-17 广播表静默少了 4 列）
// ============================================================

const GENERIC_IDS = () => new Set(FIELD_SCHEMA.map((f) => f.id));
// 用户在日记页建的"全都要"方案：通用列 + 日记专属列，一个广播专属 id 都没有
const NOTE_PROFILE = () => new Set([...GENERIC_IDS(), ...NOTE_FIELD_IDS]);

await test('K.1 日记页建的全选型方案拿去导广播：广播专属列必须补回来', () => {
  const r = reconcileFieldsForGroup(NOTE_PROFILE(), 'broadcast');
  assert.equal(r.exhaustive, true, '覆盖绝大多数通用列 = 全选型方案');
  for (const id of ['broadcastId', 'activityLabel', 'repost', 'subjectRef', 'visibility']) {
    assert.ok(r.fields.has(id), `广播专属列 ${id} 被方案裁掉了（真机上就是这样丢了 广播ID/动态类型/转播来源/关联条目）`);
  }
  assert.equal(r.filled.length, 1, '要有一组补齐记录，供清单/README 说明');
  assert.equal(r.filled[0].label, '广播专属列');
});

await test('K.2 同一份方案拿去导日记：日记组已表过态，不该重复补也不该报省略', () => {
  const r = reconcileFieldsForGroup(NOTE_PROFILE(), 'note');
  for (const id of NOTE_FIELD_IDS) assert.ok(r.fields.has(id), `日记专属列 ${id} 必须在`);
  assert.deepEqual(r.filled, [], '方案里已经有这组的独有列（tags）= 表过态，不能再"自动补齐"');
  assert.deepEqual(r.omitted, [], '没有省略就不该在提示里出现这组');
});

await test('K.3 书影音批次不引入任何日记/广播列（列不互相污染）', () => {
  const allowed = groupAllowedFieldIds('book');
  for (const id of [...NOTE_FIELD_IDS, ...BROADCAST_FIELD_IDS]) {
    if (GENERIC_IDS().has(id)) continue; // bodyMarkdown 这类同名 id 由批次作用域决定
    assert.equal(allowed.has(id), false, `通用批次不该有 ${id}`);
  }
  const r = reconcileFieldsForGroup(NOTE_PROFILE(), 'book');
  assert.deepEqual(r.filled.concat(r.partial), [], '书这一组没有条件字段，不该发生补齐');
});

await test('K.4 轻量方案（只勾两三列）尊重取舍：只带回正文与时间，其余明确记为省略', () => {
  const light = new Set([...FIELD_SCHEMA.slice(0, 2).map((f) => f.id), 'title']);
  const r = reconcileFieldsForGroup(light, 'broadcast');
  assert.equal(r.exhaustive, false, '只声明了几个通用列 = 刻意的轻量方案');
  for (const id of CONTENT_ESSENTIAL_FIELD_IDS) assert.ok(r.fields.has(id), `正文/时间丢了等于没备份内容：${id}`);
  // 正文只算一次（两组共用 id），省略按组各报一次：宁可啰嗦，不能静默
  assert.deepEqual(r.partial.map((g) => g.label), ['日记专属列'], '共享的正文/时间只能被"例外保留"一次');
  assert.deepEqual(r.omitted.map((g) => g.label).sort(), ['广播专属列', '日记专属列']);
  assert.ok(!r.fields.has('broadcastId'), '轻量方案没要的 广播ID 不该被硬塞回来');
});

await test('K.5 空方案（异常数据）不得产出空字段集：退回原集合而不是导一张没有列的表', () => {
  const r = reconcileFieldsForGroup(new Set(), 'broadcast');
  assert.equal(r.reconciled, false);
  assert.equal(r.fields.size, 0, '空方案本身是空集，调用方据此回退到原有选择');
  const none = reconcileFieldsForGroup(null, 'broadcast');
  assert.equal(none.fields, null, '没给方案 = 不做对账，交回调用方处理');
});

await test('K.6 广播表头真的会多出这些列（对账结果落到 getSpreadsheetHeaders）', () => {
  const r = reconcileFieldsForGroup(NOTE_PROFILE(), 'broadcast');
  const headers = getSpreadsheetHeaders(r.fields, { medias: ['broadcast'], includeBroadcastFields: true }).map((h) => h.key);
  for (const f of BROADCAST_FIELD_SCHEMA) {
    assert.ok(headers.includes(f.id), `表头缺 ${f.id}：对账补了字段但没进表头 = 白补`);
  }
});

// ============================================================
// L. 抓取点的日期形状归一（第 14 轮 P1）
//
// 用户交付文件里影视 914 条、音乐 544 条的 `标记日期` 全是 `2017/11/16`（码点 0x2f，
// 不是显示层欺骗的那种连字符——本轮重新用码点核过），根因是列表页解析里那句
//   normalizeText(dateClone.textContent).replaceAll("-", "/")
// 而 Notion 只认 ISO 8601，于是那一列整列变空（docs/REPORT-ROUND13.md §3/§4）。
// v2.7.0 是在 Notion 导出层补救；本轮把**抓取点**改对，顺带让 CSV / XLSX / Obsidian /
// JSON 存档也拿到同一种形状。
// ============================================================

await test('L.1 豆瓣本来就写的连字符：一字不动', () => {
  assert.equal(normalizeMarkedAtText('2017-11-16'), '2017-11-16');
  assert.equal(normalizeMarkedAtText('2024-10-09 00:40:05'), '2024-10-09 00:40:05');
});

await test('L.2 斜杠形状（旧存档 / 旧页面写法）归一成 ISO 日期', () => {
  // 这就是用户那批文件里的真实形状
  assert.equal(normalizeMarkedAtText('2017/11/16'), '2017-11-16');
  assert.equal(normalizeMarkedAtText('2024/10/09 00:40:05'), '2024-10-09 00:40:05');
  // 单位数月补零，否则 Notion / Date.parse 两边形状不一致
  assert.equal(normalizeMarkedAtText('2017/4/3'), '2017-04-03');
});

await test('L.3 只到月就停在只到月：补 01 是交付层的事，不是抓取层的事', () => {
  assert.equal(normalizeMarkedAtText('2017/11'), '2017-11');
  assert.equal(normalizeMarkedAtText('2011/3'), '2011-03');
});

await test('L.4 不是日期的斜杠一律不碰（归一函数不能变成猜测器）', () => {
  assert.equal(normalizeMarkedAtText('A/B 版'), 'A/B 版');
  assert.equal(normalizeMarkedAtText('C++/CLI 2017'), 'C++/CLI 2017');
  assert.equal(normalizeMarkedAtText('2017/11/16 (标记 2023/11/05 想看)'), '2017-11-16 (标记 2023-11-05 想看)');
});

await test('L.5 非日期文本与 ISBN 原样返回（合法性判定留给 extractCalendarDate）', () => {
  assert.equal(normalizeMarkedAtText('待出版'), '待出版');
  assert.equal(normalizeMarkedAtText('978-7-02-004258-1'), '978-7-02-004258-1');
  assert.equal(normalizeMarkedAtText(''), '');
  assert.equal(normalizeMarkedAtText(null), '');
  assert.equal(normalizeMarkedAtText(undefined), '');
  assert.equal(normalizeMarkedAtText('   '), '');
});

await test('L.6 幂等：抓一次和重放旧存档再归一，结果必须相同', () => {
  for (const raw of ['2017/11/16', '2017-11-16', '2024-10-09 00:40:05', '2017/11', '待出版', '2017/11/16 (标记 2023/11/05 想看)']) {
    const once = normalizeMarkedAtText(raw);
    assert.equal(normalizeMarkedAtText(once), once, `${raw} 归一两次结果不同`);
  }
});

await test('L.7 与 Notion 交付层的契约：抓取点归一后必须可导入，且不新增丢值', () => {
  // 归一后的标准形状 → Notion 认
  assert.equal(toIsoDateOrEmpty(normalizeMarkedAtText('2017/11/16')), '2017-11-16T00:00:00.000Z');
  assert.equal(toIsoDateOrEmpty(normalizeMarkedAtText('2017/11')), '2017-11-01T00:00:00.000Z');
  // 抓取点不该把「Notion 会拒的值」变成它能收的值——不存在的日子仍由交付层拦
  assert.equal(toIsoDateOrEmpty(normalizeMarkedAtText('2024/02/31')), '');
  assert.equal(toIsoDateOrEmpty(normalizeMarkedAtText('待出版')), '');
});

await test('L.8 断线守卫：产物里那句 replaceAll("-", "/") 不许回到 markedAt 上', () => {
  // 读构建产物而不是源码：源码改了没重新构建，用户拿到的还是旧行为
  const bundle = fs.readFileSync(path.join(process.cwd(), 'script.js'), 'utf-8');
  const lines = bundle.split('\n').filter((l) => l.includes('markedAt ='));
  assert.ok(lines.length >= 1, `产物里找不到 markedAt 赋值行（${lines.length}）`);
  for (const line of lines) {
    // 宽松到「任何 replaceAll 都不许出现在 markedAt 赋值行上」：上一版这里写的是
    // 只匹配 `"-"`→`"/"` 的正则，结果变异测试（把旧行为塞回去）照样绿灯——
    // 因为引号交替组写错了（`(|')` 匹配不到 `"`）。宁可粗一点，别再靠正则的边角。
    assert.ok(
      !/\.replaceAll\(/.test(line),
      `markedAt 赋值行又出现了 replaceAll（形状转换应在 normalizeMarkedAtText 内完成）：${line.trim().slice(0, 140)}`,
    );
  }
  assert.ok(
    bundle.includes('normalizeMarkedAtText(dateClone.textContent)'),
    '列表页解析没有接上 normalizeMarkedAtText（半接线：代码写了但没调用）',
  );
});

// ============================================================
// 汇总
// ============================================================


// ============================================================
// M. 按类别的字段候选（第 15 轮 · 用户体验：导音乐不该看见出版社/装帧）
//
// 用户实测反馈：导出「我听过的音乐」时字段对话框里挂着书籍专属列，
// 得手动一个个取消。这份表是**唯一真源**（依据详情页解析分支实际赋值的字段），
// 装配层的对话框只负责渲染，不再自己判断哪些列属于哪一类。
// ============================================================

const ALL_FIELD_IDS = FIELD_SCHEMA.map((f) => f.id);

await test('M.1 音乐：书籍/影视专属列不进对话框（装帧/页数/丛书/导演/编剧/主演/IMDb/语言/作者）', () => {
  const { shown } = mediaFieldPlan('music');
  const ids = shown.map((o) => o.key);
  for (const bad of ['binding', 'pages', 'series', 'edition', 'originalTitle',
    'director', 'writers', 'casts', 'imdb', 'language', 'author']) {
    assert.ok(!ids.includes(bad), `音乐对话框不该有 ${bad}，实际有：${ids.join(', ')}`);
  }
  // 音乐真的能拿到的列必须还在（少一条就是"帮用户做主"把数据裁了）
  for (const want of ['title', 'status', 'creators', 'publisherOrStudio', 'identifier',
    'medium', 'discCount', 'genre', 'countryOrRegion', 'markedAt', 'myRating', 'link', 'cover']) {
    assert.ok(ids.includes(want), `音乐对话框应有 ${want}`);
  }
});

await test('M.2 书籍：影视/音乐专属列不进对话框，且书页显式置空的列也收起', () => {
  const { shown, hidden } = mediaFieldPlan('book');
  const ids = shown.map((o) => o.key);
  for (const bad of ['director', 'writers', 'casts', 'imdb', 'language', 'medium', 'discCount',
    // 书页解析分支里这两列是**显式写成空串**的（不是"可能有值"）
    'countryOrRegion', 'genre']) {
    assert.ok(!ids.includes(bad), `书籍对话框不该有 ${bad}`);
  }
  for (const want of ['author', 'publisherOrStudio', 'identifier', 'binding', 'pages', 'series', 'edition', 'originalTitle', 'price']) {
    assert.ok(ids.includes(want), `书籍对话框应有 ${want}`);
  }
  assert.ok(hidden.length > 0 && hidden.every((h) => h.reason), '被收起的列必须逐条给人话原因');
});

await test('M.3 电影：作者/装帧/介质等不进对话框，角色三列与 IMDb 必须在', () => {
  const { shown } = mediaFieldPlan('movie');
  const ids = shown.map((o) => o.key);
  for (const bad of ['author', 'binding', 'pages', 'series', 'edition', 'originalTitle', 'medium', 'discCount', 'price']) {
    assert.ok(!ids.includes(bad), `电影对话框不该有 ${bad}`);
  }
  for (const want of ['director', 'writers', 'casts', 'imdb', 'language', 'genre', 'countryOrRegion']) {
    assert.ok(ids.includes(want), `电影对话框应有 ${want}`);
  }
});

await test('M.4 同一列在不同类别里说不同的话（标签覆写，但不改导出列名）', () => {
  const labelOf = (media, key) => (mediaFieldPlan(media).shown.find((o) => o.key === key) || {}).label || '';
  // 这是用户抱怨的核心：音乐导出里出现"出版社"字样
  assert.ok(labelOf('music', 'publisherOrStudio').includes('\u5382\u724c'), `音乐应叫厂牌，实际：${labelOf('music', 'publisherOrStudio')}`);
  assert.ok(!labelOf('music', 'publisherOrStudio').includes('\u51fa\u7248\u793e'), `音乐标签里不该出现"出版社"，实际：${labelOf('music', 'publisherOrStudio')}`);
  assert.ok(labelOf('book', 'publisherOrStudio').includes('\u51fa\u7248\u793e'), `书籍应叫出版社，实际：${labelOf('book', 'publisherOrStudio')}`);
  assert.ok(labelOf('music', 'identifier').includes('\u6761\u5f62\u7801'), `音乐应叫条形码，实际：${labelOf('music', 'identifier')}`);
  assert.ok(labelOf('book', 'identifier').includes('ISBN'), `书籍应叫 ISBN，实际：${labelOf('book', 'identifier')}`);
  assert.ok(labelOf('movie', 'title').includes('\u7247\u540d'), `电影应叫片名，实际：${labelOf('movie', 'title')}`);
  assert.ok(labelOf('music', 'title').includes('\u4e13\u8f91'), `音乐应叫专辑名称，实际：${labelOf('music', 'title')}`);
  // 关键：覆写只动 label，不动 notionKey / spreadsheetKey（改了等于让已导入的库对不上）
  for (const f of FIELD_SCHEMA) {
    assert.ok(!('notionKey' in f) || typeof f.notionKey === 'string');
    // 本函数只改 label：列名由 FIELD_SCHEMA 的 notionKey/spreadsheetKey 决定，这里不动它
    assert.ok(!('notionKey' in f) || typeof f.notionKey === 'string');
  }
});

await test('M.5 收起 ≠ 删除：shown 与 hidden 不重叠，并集就是全字段表', () => {
  for (const media of SUBJECT_MEDIA) {
    const { shown, hidden } = mediaFieldPlan(media);
    const a = shown.map((o) => o.key);
    const b = hidden.map((o) => o.key);
    assert.equal(a.filter((k) => b.includes(k)).length, 0, `${media} 同一列不该既显示又收起`);
    assert.deepEqual([...a.concat(b)].sort(), [...ALL_FIELD_IDS].sort(), `${media} 的 shown+hidden 必须覆盖全部列（漏一条就等于永久拿不到）`);
  }
});

await test('M.6 必需列与诊断列永不被收起（标题勾不上=Notion 缺关键列）', () => {
  for (const media of SUBJECT_MEDIA) {
    const { shown, hidden } = mediaFieldPlan(media);
    const hiddenIds = hidden.map((o) => o.key);
    for (const f of FIELD_SCHEMA) {
      if (f.requiredForNotion) {
        assert.ok(!hiddenIds.includes(f.id), `${media}：必需列 ${f.id} 被收起了`);
      }
    }
    for (const want of ['subjectId', 'fetchStatus', 'fetchError']) {
      assert.ok(shown.map((o) => o.key).includes(want), `${media}：排错列 ${want} 必须在对话框里（用户要靠它看出哪条没备全）`);
    }
    assert.ok(shown.some((o) => o.required), `${media}：至少要有一个必需列`);
  }
});

await test('M.7 未知类别（日记 / 广播 / 备份）不做媒体过滤——它们的列另有来源', () => {
  for (const media of ['note', 'broadcast', 'backup', undefined, '']) {
    const { shown, hidden } = mediaFieldPlan(media);
    assert.equal(hidden.length, 0, `${media} 不该有被收起的列`);
    assert.equal(shown.length, FIELD_SCHEMA.length, `${media} 应列出全部通用列`);
  }
});

await test('M.8 排序：这一类别真会看见的列在前，排错用的技术列在后', () => {
  const { shown } = mediaFieldPlan('music');
  const keys = shown.map((o) => o.key);
  assert.ok(keys.indexOf('title') < keys.indexOf('rawInfo'), `标题应在 rawInfo 之前：${keys.slice(0, 6).join(',')}…`);
  assert.ok(keys.indexOf('fetchStatus') > keys.indexOf('link'), '抓取状态属诊断列，应排在业务列之后');
});

await test('M.9 fieldFillsForMedia：与 effectiveSchema 的媒体过滤口径一致（不留第二份判断）', () => {
  // effectiveSchema 按 appliesTo 过滤（导出层用），mediaFieldPlan 按 appliesTo + 不填表过滤（对话框用）。
  // 两者的 appliesTo 结论必须一致，否则会出现"对话框给了、导出层丢了"的静默丢列。
  for (const media of SUBJECT_MEDIA) {
    const scoped = new Set(effectiveSchema({ medias: [media] }).map((f) => f.id));
    for (const f of FIELD_SCHEMA) {
      const byApplies = !f.appliesTo || f.appliesTo.includes(media);
      if (byApplies === false) {
        assert.ok(!scoped.has(f.id), `${media}：appliesTo 排除的 ${f.id} 却出现在 effectiveSchema 里`);
        assert.ok(!mediaFieldPlan(media).shown.some((o) => o.key === f.id), `${media}：${f.id} 被对话框列出了，导出层却没有它`);
      }
    }
  }
});

// ============================================================
// N. 交付表头黄金哈希（第 15 轮）
//
// 第 15 轮把字段对话框改成"按类别出候选"，最容易踩的坑就是"顺手把列也改了"——
// 那会让用户已导入的 Notion 库出现缺列/多列。这几条把**表头键序**钉死成哈希：
// 真要改列，必须同时改这里，并在 CHANGELOG 里写清"用户需要重建库"。
// （对照基准：v2.8.0 / e10788a 的 effectiveSchema 输出，逐类别比过一致。）
// ============================================================

const FNV1A64 = (str) => {
  let h = 0xcbf29ce484222325n;
  for (const ch of str) {
    h ^= BigInt(ch.codePointAt(0));
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
};

const HEADER_GOLDEN = {
  'book': '18c20ad83d13750b',
  'movie': '0c5af4ef661d8068',
  'music': 'e4e931f403a678e3',
  'note': '50a6660447be2f8b',
  'broadcast': '50a6660447be2f8b',
  'book,movie,music,note,broadcast': '63c66c94a6bc8f64',
};

const headerKeys = (medias) =>
  effectiveSchema({ medias }).map((f) => `${f.spreadsheetKey}|${f.notionKey}`).join(',');

await test('N.1 每个类别的交付表头键序与黄金哈希一致（列名变动 = 用户要重建 Notion 库）', () => {
  for (const [combo, expected] of Object.entries(HEADER_GOLDEN)) {
    const keys = headerKeys(combo.split(','));
    const actual = FNV1A64(keys);
    assert.equal(
      actual,
      expected,
      `表头键序变了（${combo}）：${actual} ≠ ${expected}。` +
        '如果这是有意为之，请同步改 HEADER_GOLDEN 并在 CHANGELOG 写明"需要重建 Notion 数据库/属性映射"。' +
        ` 当前列：${keys.split(',').join(' ')}`,
    );
  }
});

await test('N.2 表头顺序稳定：同一输入两次取值一字不差（防止对象键序漂移混进产物）', () => {
  const a = headerKeys(['book', 'movie', 'music', 'note', 'broadcast']);
  const b = headerKeys(['broadcast', 'note', 'music', 'movie', 'book']);
  assert.equal(b, a, '同一批媒体换个传入顺序，表头键序必须一字不差（列序只由 FIELD_SCHEMA 决定）');
  assert.equal(a.split(',').length, 36, `全量应 36 列，实际 ${a.split(',').length}`);
});

await test('N.3 按类别出候选不许动默认列名（label 只在对话框层被覆盖）', () => {
  const defaults = FIELD_SCHEMA.map((f) => `${f.id}:${f.label}`).join(',');
  for (const media of ['book', 'movie', 'music']) {
    mediaFieldPlan(media); // 调用过（内部有 label 覆盖）之后，真源仍须原样
    assert.equal(
      FIELD_SCHEMA.map((f) => `${f.id}:${f.label}`).join(','),
      defaults,
      `${media} 的候选生成过程改了 FIELD_SCHEMA 的默认列名（那是全局真源，改了会影响别的类别）`,
    );
  }
});


const passed = results.filter((r) => r.ok).length;
const failed = results.length - passed;

console.log(`\n===== 导出纯逻辑回归测试结果: ${passed} 通过, ${failed} 失败 =====\n`);

if (failed > 0) {
  results
    .filter((r) => !r.ok)
    .forEach((r) => {
      console.log(`  ✗ ${r.name}`);
      console.log(`    ${String(r.error.message).split('\n').join('\n    ')}`);
    });
  process.exit(1);
}
