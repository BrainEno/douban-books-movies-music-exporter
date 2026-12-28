// 豆瓣书影音导出工具 - 文本编码、乱码检测/修复与标题提取纯函数模块
// 零 DOM 强依赖（DOM 相关函数仅使用标准 Element/Document 接口，可在 jsdom 与浏览器中运行）。

const CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
const CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// Windows-1252 中 0x80–0x9F 对应的 Unicode 码点 → 原始字节值
const WIN1252_CHAR_TO_BYTE = new Map([
  [0x20AC, 0x80], // €
  [0x201A, 0x82], // ‚
  [0x0192, 0x83], // ƒ
  [0x201E, 0x84], // „
  [0x2026, 0x85], // …
  [0x2020, 0x86], // †
  [0x2021, 0x87], // ‡
  [0x02C6, 0x88], // ˆ
  [0x2030, 0x89], // ‰
  [0x0160, 0x8A], // Š
  [0x2039, 0x8B], // ‹
  [0x0152, 0x8C], // Œ
  [0x017D, 0x8E], // Ž
  [0x2018, 0x91], // ‘
  [0x2019, 0x92], // ’
  [0x201C, 0x93], // “
  [0x201D, 0x94], // ”
  [0x2022, 0x95], // •
  [0x2013, 0x96], // –
  [0x2014, 0x97], // —
  [0x02DC, 0x98], // ˜
  [0x2122, 0x99], // ™
  [0x0161, 0x9A], // š
  [0x203A, 0x9B], // ›
  [0x0153, 0x9C], // œ
  [0x017E, 0x9E], // ž
  [0x0178, 0x9F], // Ÿ
]);

const TYPOGRAPHIC_PUNCT_SET = new Set([0x2018, 0x2019, 0x201C, 0x201D, 0x2013, 0x2014, 0x2026]);

const NAMED_HTML_ENTITIES = Object.freeze({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201C',
  rdquo: '\u201D',
  middot: '\u00B7',
  copy: '\u00A9',
  reg: '\u00AE',
  trade: '\u2122',
});

const HTML_ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]{2,10}));/g;

// 典型未修复乱码特征：
//   1. UTF-8 字节被按 Latin-1/Win1252 解码（如 MystÃ¨re, CafÃ©, â€™, ä¸­æ–‡, ã‚）
//   2. GBK/UTF-8 互转产生的典型乱码词（锟斤拷, 烫烫烫）
const MOJIBAKE_LATIN1_RE = /(?:Ã[\u0080-\u00BF\u2018-\u2026\u20AC\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC]|Â[\u00A0-\u00BF]|â[\u0080-\u009F\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018-\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178][\u0080-\u00BF\u2018-\u2026\u20AC\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2122]|锟斤拷|烫烫烫)/;

function toWin1252Byte(code) {
  if (code >= 0 && code <= 0xFF) return code;
  const mapped = WIN1252_CHAR_TO_BYTE.get(code);
  return mapped === undefined ? -1 : mapped;
}

function isContinuationByte(b) {
  return b >= 0x80 && b <= 0xBF;
}

/**
 * 安全解码残余 HTML 实体（豆瓣旧音乐条目常见二次转义，如 &amp;amp; → &amp;、&lt;、&#39;）。
 * 最多执行 2 轮，过滤非法控制字符与代理项码点。
 */
export function decodeHtmlEntities(text) {
  let str = String(text ?? '');
  if (!str || !str.includes('&')) return str;
  for (let pass = 0; pass < 2; pass += 1) {
    const next = str.replace(HTML_ENTITY_RE, (full, dec, hex, named) => {
      if (named) {
        const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
        return mapped !== undefined ? mapped : full;
      }
      const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10FFFF) return full;
      if (code >= 0xD800 && code <= 0xDFFF) return full;
      if ((code >= 0x00 && code <= 0x08) || code === 0x0B || code === 0x0C || (code >= 0x0E && code <= 0x1F) || (code >= 0x7F && code <= 0x9F)) {
        return full;
      }
      try {
        return String.fromCodePoint(code);
      } catch (_) {
        return full;
      }
    });
    if (next === str) break;
    str = next;
  }
  return str;
}

/**
 * 定向修复“UTF-8 字节被误按 Latin-1 / Windows-1252 解码”的乱码片段
 * （例如实测豆瓣音乐简介中的 MystÃ¨re → Mystère、CafÃ© → Café、â€™ → ’、ä¸­æ–‡ → 中文）。
 *
 * 严格约束：
 *   - 仅当局部字节序列符合合法 UTF-8 多字节编码且 fatal 解码无报错时才替换；
 *   - 保护正常欧洲语言重音字母（如 São Paulo、Švehlík、La Prisonnière、Café、Björk）。
 */
export function repairUtf8AsLatin1Mojibake(text) {
  const str = String(text ?? '');
  if (!str) return '';
  // 快速跳过：纯 ASCII 或不含任何可能的 UTF-8 首字节字符（0xC2–0xF4）
  let hasCandidate = false;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    if (c >= 0xC2 && c <= 0xF4) {
      hasCandidate = true;
      break;
    }
  }
  if (!hasCandidate) return str;

  const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-8', { fatal: true }) : null;
  if (!decoder) return str;

  let out = '';
  let i = 0;
  let changed = false;

  while (i < str.length) {
    const c0 = str.charCodeAt(i);
    const b0 = toWin1252Byte(c0);

    // 2 字节序列：仅处理 0xC2 (Â + 0xA0..0xBF) 与 0xC3 (Ã + 0x80..0xBF)，覆盖西欧重音与符号
    if ((b0 === 0xC2 || b0 === 0xC3) && i + 1 < str.length) {
      const b1 = toWin1252Byte(str.charCodeAt(i + 1));
      if (isContinuationByte(b1) && (b0 === 0xC3 || b1 >= 0xA0)) {
        try {
          const decoded = decoder.decode(Uint8Array.of(b0, b1));
          if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes('\uFFFD')) {
            out += decoded;
            i += 2;
            changed = true;
            continue;
          }
        } catch (_) {}
      }
    }

    // 3 字节序列：覆盖中文/日文/韩文/全角标点/弯引号等（0xE0–0xEF）
    if (b0 >= 0xE0 && b0 <= 0xEF && i + 2 < str.length) {
      const c1 = str.charCodeAt(i + 1);
      const c2 = str.charCodeAt(i + 2);
      const b1 = toWin1252Byte(c1);
      const b2 = toWin1252Byte(c2);
      if (isContinuationByte(b1) && isContinuationByte(b2)) {
        // 防误伤：正常西文重音字母（ä/å/æ/ç/è/é）后紧跟两个弯引号/破折号时不视为 3 字节 CJK
        const isAccentedLetter = b0 >= 0xE4 && b0 <= 0xE9;
        const bothTypoPunct = TYPOGRAPHIC_PUNCT_SET.has(c1) && TYPOGRAPHIC_PUNCT_SET.has(c2);
        if (!(isAccentedLetter && bothTypoPunct)) {
          try {
            const decoded = decoder.decode(Uint8Array.of(b0, b1, b2));
            if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes('\uFFFD')) {
              out += decoded;
              i += 3;
              changed = true;
              continue;
            }
          } catch (_) {}
        }
      }
    }

    // 4 字节序列：覆盖 Emoji 与 CJK 扩展区（0xF0–0xF4）
    if (b0 >= 0xF0 && b0 <= 0xF4 && i + 3 < str.length) {
      const b1 = toWin1252Byte(str.charCodeAt(i + 1));
      const b2 = toWin1252Byte(str.charCodeAt(i + 2));
      const b3 = toWin1252Byte(str.charCodeAt(i + 3));
      if (isContinuationByte(b1) && isContinuationByte(b2) && isContinuationByte(b3)) {
        try {
          const decoded = decoder.decode(Uint8Array.of(b0, b1, b2, b3));
          if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes('\uFFFD')) {
            out += decoded;
            i += 4;
            changed = true;
            continue;
          }
        } catch (_) {}
      }
    }

    out += str[i];
    i += 1;
  }

  return changed ? out : str;
}

/**
 * 检测文本中是否存在明显乱码特征（UTF-8-as-Latin1 / 锟斤拷 / 烫烫烫）。
 */
export function hasMojibakePattern(text) {
  const str = String(text || '');
  if (!str) return false;
  return MOJIBAKE_LATIN1_RE.test(str);
}

/**
 * 清洗豆瓣文本：
 *   1. 可选修复 UTF-8-as-Latin1 乱码；
 *   2. 可选解码二次转义 HTML 实体；
 *   3. Unicode NFC 归一化（修复日文 NFD 浊音/半浊音如「花びら」→「花びら」及西文分解重音）；
 *   4. 清除控制字符、残余 BOM (\uFEFF) 与软连字符 (\u00AD)；
 *   5. 合并多余空白并去首尾空格。
 */
export function cleanDoubanText(text, options = {}) {
  const { repairMojibake = true, decodeEntities = true } = options;
  let str = String(text ?? '');
  if (!str) return '';
  if (repairMojibake) str = repairUtf8AsLatin1Mojibake(str);
  if (decodeEntities) str = decodeHtmlEntities(str);
  if (typeof str.normalize === 'function') {
    str = str.normalize('NFC');
  }
  return str
    .replace(CONTROL_CHAR_GLOBAL_RE, '')
    .replace(/[\uFEFF\u00AD]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================
// HTTP 字节流智能解码（解决扩展 background.js / fetch 兜底的编码错误）
// ============================================================

function normalizeCharsetLabel(raw) {
  const label = String(raw || '').trim().toLowerCase().replace(/^['"]|['"]$/g, '');
  if (!label) return '';
  if (label === 'utf8' || label === 'utf-8') return 'utf-8';
  if (label === 'gb2312' || label === 'gbk' || label === 'gb_2312' || label === 'gb_2312-80' || label === 'x-gbk' || label === 'gb18030') {
    return 'gb18030';
  }
  if (label === 'shift_jis' || label === 'shift-jis' || label === 'sjis' || label === 'x-sjis' || label === 'ms932' || label === 'windows-31j') {
    return 'shift_jis';
  }
  if (label === 'euc-jp' || label === 'euc_jp') return 'euc-jp';
  if (label === 'big5' || label === 'big5-hkscs') return 'big5';
  if (label === 'euc-kr' || label === 'ks_c_5601-1987') return 'euc-kr';
  if (label === 'iso-8859-1' || label === 'latin1' || label === 'latin-1' || label === 'windows-1252' || label === 'cp1252') {
    return 'windows-1252';
  }
  return label;
}

function extractCharsetFromContentType(contentType) {
  const match = String(contentType || '').match(/charset\s*=\s*["']?([a-zA-Z0-9._-]+)["']?/i);
  return match ? normalizeCharsetLabel(match[1]) : '';
}

function sniffCharsetFromHtmlHead(bytes) {
  const limit = Math.min(bytes.length, 4096);
  let head = '';
  for (let i = 0; i < limit; i += 1) {
    head += String.fromCharCode(bytes[i] < 0x80 ? bytes[i] : 0x20);
  }
  const m1 = head.match(/<meta\s+[^>]*charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i);
  if (m1) return normalizeCharsetLabel(m1[1]);
  const m2 = head.match(/<meta\s+[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i);
  if (m2) return normalizeCharsetLabel(m2[1]);
  return '';
}

function tryDecode(bytes, charset, fatal) {
  try {
    return new TextDecoder(charset, { fatal }).decode(bytes);
  } catch (_) {
    return null;
  }
}

/**
 * 根据 BOM、Content-Type 与 HTML <meta charset> 智能解码响应字节。
 * 核心防乱码策略：
 *   - 若未声明编码或错误声明为 iso-8859-1/windows-1252，先用严格 UTF-8 (fatal: true) 尝试，
 *     只要字节流是合法 UTF-8 就按 UTF-8 解码，避免代理/网关漏配编码头导致整页变乱码；
 *   - 若字节流不是合法 UTF-8（如旧页面或代理返回 GBK/GB18030/Shift_JIS/Big5），
 *     依次按声明编码、gb18030、shift_jis、big5 尝试严格解码，最后非严格 UTF-8 兜底。
 *
 * @param {Uint8Array|ArrayBuffer} input
 * @param {string} [contentType]
 * @returns {{text: string, charset: string, fallbackUsed: boolean}}
 */
export function decodeHtmlBytes(input, contentType = '') {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  if (!bytes.length) return { text: '', charset: 'utf-8', fallbackUsed: false };

  // 1. BOM 优先
  if (bytes.length >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
    const text = tryDecode(bytes.subarray(3), 'utf-8', false) || '';
    return { text, charset: 'utf-8', fallbackUsed: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
    const text = tryDecode(bytes.subarray(2), 'utf-16le', false) || '';
    return { text, charset: 'utf-16le', fallbackUsed: false };
  }
  if (bytes.length >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
    const text = tryDecode(bytes.subarray(2), 'utf-16be', false) || '';
    return { text, charset: 'utf-16be', fallbackUsed: false };
  }

  const headerCharset = extractCharsetFromContentType(contentType);
  const metaCharset = sniffCharsetFromHtmlHead(bytes);
  const declared = headerCharset || metaCharset;

  // 2. 显式声明了非 UTF-8 的 CJK 编码时，优先尝试该编码（先严格后宽松）
  const explicitNonUtf8Cjk = declared && declared !== 'utf-8' && declared !== 'windows-1252';
  if (explicitNonUtf8Cjk) {
    const strictDeclared = tryDecode(bytes, declared, true);
    if (strictDeclared !== null) {
      return { text: strictDeclared, charset: declared, fallbackUsed: false };
    }
  }

  // 3. 严格 UTF-8 优先（对无声明、utf-8 或误标 iso-8859-1 的页面彻底避免乱码）
  const strictUtf8 = tryDecode(bytes, 'utf-8', true);
  if (strictUtf8 !== null) {
    return { text: strictUtf8, charset: 'utf-8', fallbackUsed: Boolean(declared && declared !== 'utf-8') };
  }

  // 4. 字节流不是合法 UTF-8：依次尝试声明编码 → gb18030 → shift_jis → big5
  const fallbacks = [];
  if (declared && declared !== 'utf-8') fallbacks.push(declared);
  for (const cand of ['gb18030', 'shift_jis', 'big5']) {
    if (!fallbacks.includes(cand)) fallbacks.push(cand);
  }
  for (const cs of fallbacks) {
    const strict = tryDecode(bytes, cs, true);
    if (strict !== null) {
      return { text: strict, charset: cs, fallbackUsed: true };
    }
  }

  // 5. 宽松兜底
  const loose = (declared && tryDecode(bytes, declared, false)) || tryDecode(bytes, 'utf-8', false) || '';
  return { text: loose, charset: declared || 'utf-8', fallbackUsed: true };
}

// ============================================================
// 豆瓣书影音标题提取（列表页 + 详情页）
// ============================================================

const TITLE_NOISE_SELECTOR = '.year, .pl, .badge, .tag, .playable, .new, .edit, a.edit, small, sup, script, style';
const DOUBAN_TITLE_SUFFIX_RE = /\s*(?:[（(]\s*豆瓣\s*[)）]|[-–—|]\s*豆瓣(?:音乐|读书|电影|书影音)?)\s*$/;

function stripDoubanSiteSuffix(text) {
  return String(text || '').replace(DOUBAN_TITLE_SUFFIX_RE, '').trim();
}

function extractCleanElementText(el) {
  if (!el) return '';
  if (typeof el.cloneNode === 'function') {
    const clone = el.cloneNode(true);
    if (typeof clone.querySelectorAll === 'function') {
      clone.querySelectorAll(TITLE_NOISE_SELECTOR).forEach((n) => n.remove());
    }
    return String(clone.textContent || '');
  }
  return String(el.textContent || '');
}

function extractJsonLdTitle(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return '';
  const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'));
  for (const script of scripts) {
    const raw = String(script.textContent || '').trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      for (const obj of list) {
        if (obj && typeof obj.name === 'string' && obj.name.trim()) {
          return obj.name;
        }
      }
    } catch (_) {}
  }
  return '';
}

/**
 * 列表页条目标题提取：
 *   - 若当前锚点是封面图链接（仅含 <img>，无直接正文），优先在同一条目容器中找 `li.title a` / `.title a`；
 *   - 剔除 `[可播放]` 等角标节点，再做乱码修复、实体解码与 NFC 归一化；
 *   - 兜底顺序：正文文本 → title 属性 → img[alt]。
 */
export function extractListItemTitle(anchor, itemContainer = null) {
  if (!anchor) return '';
  const href = anchor.getAttribute ? anchor.getAttribute('href') : '';
  const subjectMatch = String(href || '').match(/subject\/(\d+)/);
  const subjectId = subjectMatch ? subjectMatch[1] : '';

  let targetAnchor = anchor;
  const rawAnchorText = String(anchor.textContent || '').trim();
  if (!rawAnchorText && itemContainer && typeof itemContainer.querySelectorAll === 'function') {
    const titleAnchors = Array.from(
      itemContainer.querySelectorAll('li.title a[href*="/subject/"], .title a[href*="/subject/"], h2 a[href*="/subject/"], h3 a[href*="/subject/"]')
    );
    const matched = titleAnchors.find((a) => {
      if (!subjectId) return true;
      const h = a.getAttribute ? a.getAttribute('href') : '';
      return String(h || '').includes(`subject/${subjectId}`);
    });
    if (matched) targetAnchor = matched;
  }

  let raw = extractCleanElementText(targetAnchor);
  if (!cleanDoubanText(raw)) {
    raw = (targetAnchor.getAttribute && targetAnchor.getAttribute('title')) || '';
  }
  if (!cleanDoubanText(raw) && typeof targetAnchor.querySelector === 'function') {
    const img = targetAnchor.querySelector('img[alt]');
    raw = (img && img.getAttribute && img.getAttribute('alt')) || '';
  }
  if (!cleanDoubanText(raw) && anchor !== targetAnchor) {
    raw = (anchor.getAttribute && anchor.getAttribute('title')) || '';
  }
  return cleanDoubanText(raw);
}

function hasUnresolvedEncodingProblem(text) {
  const str = String(text || '');
  return /\uFFFD/.test(str) || CONTROL_CHAR_RE.test(str) || hasMojibakePattern(str);
}

/**
 * 详情页标题稳健提取（专治音乐/书/影详情页标题误识别与编码损坏）：
 *   1. 优先 `#wrapper h1 span[property="v:itemreviewed"]` / `h1 span[property="v:itemreviewed"]`；
 *   2. 遍历 `#wrapper h1 > span` 与 `h1 > span`，跳过空 span、年份 `.year`、角标 `.badge/.tag/.pl/.playable`；
 *   3. 退回 `#wrapper h1` / `h1`（剔除 `.year` / 角标等噪声子节点）；
 *   4. 退回 JSON-LD `name`、`meta[property="og:title"]`、`document.title`（剥离 `(豆瓣)` 后缀）；
 *   5. 对候选执行乱码修复 + HTML 实体解码 + NFC 归一化；
 *   6. 若详情页标题仍含无法修复的 `\uFFFD`/乱码，而列表页 `fallbackTitle` 完整无乱码，则保留列表页干净标题，避免覆盖损坏！
 *
 * @param {Document} doc
 * @param {string} [fallbackTitle]
 * @returns {{title: string, rawTitleText: string, encodingStatus: 'ok'|'repaired'|'suspected-mojibake', source: string}}
 */
export function extractDetailTitle(doc, fallbackTitle = '') {
  const cleanFallback = cleanDoubanText(fallbackTitle);
  const candidates = [];

  const pushCandidate = (source, rawText) => {
    const raw = String(rawText || '');
    if (!raw.trim()) return;
    candidates.push({ source, raw });
  };

  if (doc && typeof doc.querySelector === 'function') {
    // 1. 权威 RDFa 标题节点
    const itemReviewed = doc.querySelector('#wrapper h1 span[property="v:itemreviewed"]') ||
      doc.querySelector('h1 span[property="v:itemreviewed"]');
    if (itemReviewed) pushCandidate('h1-itemreviewed', itemReviewed.textContent);

    // 2. #wrapper h1 > span / h1 > span（跳过年份与角标 span）
    const spans = [
      ...Array.from(doc.querySelectorAll('#wrapper h1 > span')),
      ...Array.from(doc.querySelectorAll('h1 > span')),
    ];
    for (const sp of spans) {
      if (typeof sp.matches === 'function' && sp.matches(TITLE_NOISE_SELECTOR)) continue;
      const txt = extractCleanElementText(sp);
      if (txt.trim()) {
        pushCandidate('h1-span', txt);
        break;
      }
    }

    // 3. #wrapper h1 / h1（剔除噪声子节点后取文本）
    const h1 = doc.querySelector('#wrapper h1') || doc.querySelector('h1');
    if (h1) pushCandidate('h1', extractCleanElementText(h1));

    // 4. JSON-LD name
    const ldTitle = extractJsonLdTitle(doc);
    if (ldTitle) pushCandidate('json-ld', ldTitle);

    // 5. og:title
    const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute('content') || '';
    if (ogTitle) pushCandidate('og-title', stripDoubanSiteSuffix(ogTitle));

    // 6. <title>
    if (doc.title) pushCandidate('doc-title', stripDoubanSiteSuffix(doc.title));
  }

  let bestBroken = null;
  for (const cand of candidates) {
    const rawHasIssue = hasUnresolvedEncodingProblem(cand.raw);
    const cleaned = cleanDoubanText(cand.raw);
    if (!cleaned) continue;
    const cleanedHasIssue = hasUnresolvedEncodingProblem(cleaned);

    if (!cleanedHasIssue) {
      return {
        title: cleaned,
        rawTitleText: cand.raw,
        encodingStatus: rawHasIssue ? 'repaired' : 'ok',
        source: cand.source,
      };
    }
    if (!bestBroken) {
      bestBroken = { title: cleaned, rawTitleText: cand.raw, source: cand.source };
    }
  }

  // 所有详情页候选都存在无法修复的编码问题时，若列表页标题干净，优先保住干净标题
  if (cleanFallback && !hasUnresolvedEncodingProblem(cleanFallback)) {
    return {
      title: cleanFallback,
      rawTitleText: bestBroken ? bestBroken.rawTitleText : fallbackTitle,
      encodingStatus: bestBroken ? 'suspected-mojibake' : 'ok',
      source: 'list-fallback',
    };
  }

  if (bestBroken) {
    return {
      title: bestBroken.title,
      rawTitleText: bestBroken.rawTitleText,
      encodingStatus: 'suspected-mojibake',
      source: bestBroken.source,
    };
  }

  return {
    title: cleanFallback,
    rawTitleText: String(fallbackTitle || ''),
    encodingStatus: hasUnresolvedEncodingProblem(cleanFallback) ? 'suspected-mojibake' : 'ok',
    source: 'fallback',
  };
}

/**
 * 从豆瓣书影音列表页条目容器中提取用户个人标签（`.tags`）。
 * 支持 `标签: 摇滚 后摇`、`标签：科幻/经典` 以及嵌套 `<a>` 标签节点，自动去重保序。
 * @param {Element|null} container
 * @returns {string[]}
 */
export function extractListItemTags(container) {
  if (!container || typeof container.querySelector !== 'function') return [];
  const tagsEl = container.querySelector('.tags');
  if (!tagsEl) return [];

  const rawText = cleanDoubanText(tagsEl.textContent || '');
  if (!rawText) return [];

  const stripped = rawText.replace(/^标签\s*[:：]\s*/i, '').trim();
  if (!stripped) return [];

  const seen = new Set();
  const result = [];
  for (const part of stripped.split(/[\s,，、/]+/)) {
    const tag = cleanDoubanText(part);
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    result.push(tag);
  }
  return result;
}

/**
 * 从豆瓣书影音列表页条目容器中识别私密状态（仅自己可见）。
 * 为避免误伤用户在简评（`.comment`）里写的文字，只检查元数据节点（`.date` / `.opt` / `.pl` / `.item-status` / `.private`）。
 * @param {Element|null} container
 * @returns {'private'|''}
 */
export function extractListItemVisibility(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return '';
  const metaNodes = container.querySelectorAll('.date, .opt, .pl, .item-status, .private, .is-private');
  for (const el of metaNodes) {
    if (!el) continue;
    const text = cleanDoubanText(el.textContent || '');
    if (!text) continue;
    if (/仅自己可见|仅自己|私密/.test(text)) return 'private';
  }
  return '';
}
