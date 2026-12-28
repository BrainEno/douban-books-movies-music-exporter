// ==UserScript==
// @name         豆瓣个人资料备份（一键全量导出 CSV / Notion / Obsidian / Excel / Word）
// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter
// @version      2.10.0
// @description  一键备份豆瓣的书籍、电影、音乐、日记与广播：自动翻页、详情页补抓、断点续抓，打包成单个 zip（内含 MANIFEST.json 清单）；也可按类别导出 CSV / Notion CSV / Excel XLSX / Word DOCX / Obsidian Markdown / JSON。全程本地运行，不上传数据。
// @author       BrainEno
// @license      MIT
// @icon         https://www.douban.com/favicon.ico
// @tag          douban
// @tag          backup
// @tag          export
// @tag          notion
// @tag          obsidian
// @homepageURL  https://github.com/BrainEno/douban-books-movies-music-exporter
// @supportURL   https://github.com/BrainEno/douban-books-movies-music-exporter/issues
// 更新通道（REPORT.md §9 第 4 条）：没有 @updateURL 时，脚本猫/Tampermonkey 只会停在
// 安装那一刻的版本 —— 用户永远收不到修复，README 里的新版本特性也就成了空话。
// 这里指向仓库 main 分支的 raw 产物：URL 不随版本变化，脚本管理器拉回来后靠
// @version（由 build.mjs 与 package.json 强制对齐）判断是否真的有新版。
// 注：安装链接需要 .user.js 后缀才会被脚本猫识别（见 README「安装」一节），
// 但**更新检查**走的是已安装脚本记录的这条 URL，不受该限制影响。
//
// 第 12 轮 T1 改成「两截式」通道（ScriptCat 官方文档：只设 updateURL 而不设 downloadURL
// 时更新源会被整个忽略，所以两条必须成对出现）：
// updateURL 指向 script.meta.js —— **只有头部块**的几百字节产物（build.mjs 生成），
// 管理器每 24h 拉一次也几乎不花流量，靠其中的 version 字段判断有没有新版；
// downloadURL 指向 script.user.js —— 确认有新版之后才下载全文。
// 域名用 raw.githubusercontent.com 而不是 github.com/…/raw/：后者每次要多一次 302，
// 而更新检查在弱网环境下本来就容易失败，少一跳就少一次失败机会。
// （写这段说明时注意：本仓库的构建脚本按 "// 空格 @指令 值" 的行式解析头部，
//  注释里不要出现那种缩进形式，否则会被当成真指令 —— 已由正则收紧为只认单空格。）
// @downloadURL  https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.user.js
// @updateURL    https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/main/script.meta.js
// @noframes
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://www.douban.com/note/*
// @match        https://www.douban.com/people/*/notes*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://book.douban.com/people/*/do*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/do*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/do*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      douban.com
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// 面板里「检查更新」要跨域拉自己仓库的头部产物，不加这两条 @connect 的话
// GM_xmlhttpRequest 会被管理器直接拒绝（第 12 轮 T2）。
// @connect      raw.githubusercontent.com
// @connect      cdn.jsdelivr.net
// @connect      github.com
// ==/UserScript==

var doubanExporter = (() => {
  // src/text-encoding.mjs
  var CONTROL_CHAR_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;
  var CONTROL_CHAR_GLOBAL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
  var WIN1252_CHAR_TO_BYTE = /* @__PURE__ */ new Map([
    [8364, 128],
    // €
    [8218, 130],
    // ‚
    [402, 131],
    // ƒ
    [8222, 132],
    // „
    [8230, 133],
    // …
    [8224, 134],
    // †
    [8225, 135],
    // ‡
    [710, 136],
    // ˆ
    [8240, 137],
    // ‰
    [352, 138],
    // Š
    [8249, 139],
    // ‹
    [338, 140],
    // Œ
    [381, 142],
    // Ž
    [8216, 145],
    // ‘
    [8217, 146],
    // ’
    [8220, 147],
    // “
    [8221, 148],
    // ”
    [8226, 149],
    // •
    [8211, 150],
    // –
    [8212, 151],
    // —
    [732, 152],
    // ˜
    [8482, 153],
    // ™
    [353, 154],
    // š
    [8250, 155],
    // ›
    [339, 156],
    // œ
    [382, 158],
    // ž
    [376, 159]
    // Ÿ
  ]);
  var TYPOGRAPHIC_PUNCT_SET = /* @__PURE__ */ new Set([8216, 8217, 8220, 8221, 8211, 8212, 8230]);
  var NAMED_HTML_ENTITIES = Object.freeze({
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "\u2013",
    mdash: "\u2014",
    hellip: "\u2026",
    lsquo: "\u2018",
    rsquo: "\u2019",
    ldquo: "\u201C",
    rdquo: "\u201D",
    middot: "\xB7",
    copy: "\xA9",
    reg: "\xAE",
    trade: "\u2122"
  });
  var HTML_ENTITY_RE = /&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z]{2,10}));/g;
  var MOJIBAKE_LATIN1_RE = /(?:Ã[\u0080-\u00BF\u2018-\u2026\u20AC\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC]|Â[\u00A0-\u00BF]|â[\u0080-\u009F\u20AC\u201A\u0192\u201E\u2026\u2020\u2021\u02C6\u2030\u0160\u2039\u0152\u017D\u2018-\u201D\u2022\u2013\u2014\u02DC\u2122\u0161\u203A\u0153\u017E\u0178][\u0080-\u00BF\u2018-\u2026\u20AC\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2122]|锟斤拷|烫烫烫)/;
  function toWin1252Byte(code) {
    if (code >= 0 && code <= 255) return code;
    const mapped = WIN1252_CHAR_TO_BYTE.get(code);
    return mapped === void 0 ? -1 : mapped;
  }
  function isContinuationByte(b) {
    return b >= 128 && b <= 191;
  }
  function decodeHtmlEntities(text) {
    let str = String(text ?? "");
    if (!str || !str.includes("&")) return str;
    for (let pass = 0; pass < 2; pass += 1) {
      const next = str.replace(HTML_ENTITY_RE, (full, dec, hex, named) => {
        if (named) {
          const mapped = NAMED_HTML_ENTITIES[named.toLowerCase()];
          return mapped !== void 0 ? mapped : full;
        }
        const code = dec ? parseInt(dec, 10) : parseInt(hex, 16);
        if (!Number.isFinite(code) || code <= 0 || code > 1114111) return full;
        if (code >= 55296 && code <= 57343) return full;
        if (code >= 0 && code <= 8 || code === 11 || code === 12 || code >= 14 && code <= 31 || code >= 127 && code <= 159) {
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
  function repairUtf8AsLatin1Mojibake(text) {
    const str = String(text ?? "");
    if (!str) return "";
    let hasCandidate = false;
    for (let i2 = 0; i2 < str.length; i2 += 1) {
      const c = str.charCodeAt(i2);
      if (c >= 194 && c <= 244) {
        hasCandidate = true;
        break;
      }
    }
    if (!hasCandidate) return str;
    const decoder = typeof TextDecoder !== "undefined" ? new TextDecoder("utf-8", { fatal: true }) : null;
    if (!decoder) return str;
    let out = "";
    let i = 0;
    let changed = false;
    while (i < str.length) {
      const c0 = str.charCodeAt(i);
      const b0 = toWin1252Byte(c0);
      if ((b0 === 194 || b0 === 195) && i + 1 < str.length) {
        const b1 = toWin1252Byte(str.charCodeAt(i + 1));
        if (isContinuationByte(b1) && (b0 === 195 || b1 >= 160)) {
          try {
            const decoded = decoder.decode(Uint8Array.of(b0, b1));
            if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes("\uFFFD")) {
              out += decoded;
              i += 2;
              changed = true;
              continue;
            }
          } catch (_) {
          }
        }
      }
      if (b0 >= 224 && b0 <= 239 && i + 2 < str.length) {
        const c1 = str.charCodeAt(i + 1);
        const c2 = str.charCodeAt(i + 2);
        const b1 = toWin1252Byte(c1);
        const b2 = toWin1252Byte(c2);
        if (isContinuationByte(b1) && isContinuationByte(b2)) {
          const isAccentedLetter = b0 >= 228 && b0 <= 233;
          const bothTypoPunct = TYPOGRAPHIC_PUNCT_SET.has(c1) && TYPOGRAPHIC_PUNCT_SET.has(c2);
          if (!(isAccentedLetter && bothTypoPunct)) {
            try {
              const decoded = decoder.decode(Uint8Array.of(b0, b1, b2));
              if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes("\uFFFD")) {
                out += decoded;
                i += 3;
                changed = true;
                continue;
              }
            } catch (_) {
            }
          }
        }
      }
      if (b0 >= 240 && b0 <= 244 && i + 3 < str.length) {
        const b1 = toWin1252Byte(str.charCodeAt(i + 1));
        const b2 = toWin1252Byte(str.charCodeAt(i + 2));
        const b3 = toWin1252Byte(str.charCodeAt(i + 3));
        if (isContinuationByte(b1) && isContinuationByte(b2) && isContinuationByte(b3)) {
          try {
            const decoded = decoder.decode(Uint8Array.of(b0, b1, b2, b3));
            if (decoded && !CONTROL_CHAR_RE.test(decoded) && !decoded.includes("\uFFFD")) {
              out += decoded;
              i += 4;
              changed = true;
              continue;
            }
          } catch (_) {
          }
        }
      }
      out += str[i];
      i += 1;
    }
    return changed ? out : str;
  }
  function hasMojibakePattern(text) {
    const str = String(text || "");
    if (!str) return false;
    return MOJIBAKE_LATIN1_RE.test(str);
  }
  function cleanDoubanText(text, options = {}) {
    const { repairMojibake = true, decodeEntities = true } = options;
    let str = String(text ?? "");
    if (!str) return "";
    if (repairMojibake) str = repairUtf8AsLatin1Mojibake(str);
    if (decodeEntities) str = decodeHtmlEntities(str);
    if (typeof str.normalize === "function") {
      str = str.normalize("NFC");
    }
    return str.replace(CONTROL_CHAR_GLOBAL_RE, "").replace(/[\uFEFF\u00AD]/g, "").replace(/\s+/g, " ").trim();
  }
  function normalizeCharsetLabel(raw) {
    const label = String(raw || "").trim().toLowerCase().replace(/^['"]|['"]$/g, "");
    if (!label) return "";
    if (label === "utf8" || label === "utf-8") return "utf-8";
    if (label === "gb2312" || label === "gbk" || label === "gb_2312" || label === "gb_2312-80" || label === "x-gbk" || label === "gb18030") {
      return "gb18030";
    }
    if (label === "shift_jis" || label === "shift-jis" || label === "sjis" || label === "x-sjis" || label === "ms932" || label === "windows-31j") {
      return "shift_jis";
    }
    if (label === "euc-jp" || label === "euc_jp") return "euc-jp";
    if (label === "big5" || label === "big5-hkscs") return "big5";
    if (label === "euc-kr" || label === "ks_c_5601-1987") return "euc-kr";
    if (label === "iso-8859-1" || label === "latin1" || label === "latin-1" || label === "windows-1252" || label === "cp1252") {
      return "windows-1252";
    }
    return label;
  }
  function extractCharsetFromContentType(contentType) {
    const match = String(contentType || "").match(/charset\s*=\s*["']?([a-zA-Z0-9._-]+)["']?/i);
    return match ? normalizeCharsetLabel(match[1]) : "";
  }
  function sniffCharsetFromHtmlHead(bytes) {
    const limit = Math.min(bytes.length, 4096);
    let head = "";
    for (let i = 0; i < limit; i += 1) {
      head += String.fromCharCode(bytes[i] < 128 ? bytes[i] : 32);
    }
    const m1 = head.match(/<meta\s+[^>]*charset\s*=\s*["']?\s*([a-zA-Z0-9._-]+)/i);
    if (m1) return normalizeCharsetLabel(m1[1]);
    const m2 = head.match(/<meta\s+[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([a-zA-Z0-9._-]+)/i);
    if (m2) return normalizeCharsetLabel(m2[1]);
    return "";
  }
  function tryDecode(bytes, charset, fatal) {
    try {
      return new TextDecoder(charset, { fatal }).decode(bytes);
    } catch (_) {
      return null;
    }
  }
  function decodeHtmlBytes(input, contentType = "") {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
    if (!bytes.length) return { text: "", charset: "utf-8", fallbackUsed: false };
    if (bytes.length >= 3 && bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) {
      const text = tryDecode(bytes.subarray(3), "utf-8", false) || "";
      return { text, charset: "utf-8", fallbackUsed: false };
    }
    if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 254) {
      const text = tryDecode(bytes.subarray(2), "utf-16le", false) || "";
      return { text, charset: "utf-16le", fallbackUsed: false };
    }
    if (bytes.length >= 2 && bytes[0] === 254 && bytes[1] === 255) {
      const text = tryDecode(bytes.subarray(2), "utf-16be", false) || "";
      return { text, charset: "utf-16be", fallbackUsed: false };
    }
    const headerCharset = extractCharsetFromContentType(contentType);
    const metaCharset = sniffCharsetFromHtmlHead(bytes);
    const declared = headerCharset || metaCharset;
    const explicitNonUtf8Cjk = declared && declared !== "utf-8" && declared !== "windows-1252";
    if (explicitNonUtf8Cjk) {
      const strictDeclared = tryDecode(bytes, declared, true);
      if (strictDeclared !== null) {
        return { text: strictDeclared, charset: declared, fallbackUsed: false };
      }
    }
    const strictUtf8 = tryDecode(bytes, "utf-8", true);
    if (strictUtf8 !== null) {
      return { text: strictUtf8, charset: "utf-8", fallbackUsed: Boolean(declared && declared !== "utf-8") };
    }
    const fallbacks = [];
    if (declared && declared !== "utf-8") fallbacks.push(declared);
    for (const cand of ["gb18030", "shift_jis", "big5"]) {
      if (!fallbacks.includes(cand)) fallbacks.push(cand);
    }
    for (const cs of fallbacks) {
      const strict = tryDecode(bytes, cs, true);
      if (strict !== null) {
        return { text: strict, charset: cs, fallbackUsed: true };
      }
    }
    const loose = declared && tryDecode(bytes, declared, false) || tryDecode(bytes, "utf-8", false) || "";
    return { text: loose, charset: declared || "utf-8", fallbackUsed: true };
  }
  var TITLE_NOISE_SELECTOR = ".year, .pl, .badge, .tag, .playable, .new, .edit, a.edit, small, sup, script, style";
  var DOUBAN_TITLE_SUFFIX_RE = /\s*(?:[（(]\s*豆瓣\s*[)）]|[-–—|]\s*豆瓣(?:音乐|读书|电影|书影音)?)\s*$/;
  function stripDoubanSiteSuffix(text) {
    return String(text || "").replace(DOUBAN_TITLE_SUFFIX_RE, "").trim();
  }
  function extractCleanElementText(el) {
    if (!el) return "";
    if (typeof el.cloneNode === "function") {
      const clone = el.cloneNode(true);
      if (typeof clone.querySelectorAll === "function") {
        clone.querySelectorAll(TITLE_NOISE_SELECTOR).forEach((n) => n.remove());
      }
      return String(clone.textContent || "");
    }
    return String(el.textContent || "");
  }
  function extractJsonLdTitle(doc) {
    if (!doc || typeof doc.querySelectorAll !== "function") return "";
    const scripts = Array.from(doc.querySelectorAll('script[type="application/ld+json"]'));
    for (const script of scripts) {
      const raw = String(script.textContent || "").trim();
      if (!raw) continue;
      try {
        const parsed = JSON.parse(raw);
        const list = Array.isArray(parsed) ? parsed : [parsed];
        for (const obj of list) {
          if (obj && typeof obj.name === "string" && obj.name.trim()) {
            return obj.name;
          }
        }
      } catch (_) {
      }
    }
    return "";
  }
  function extractListItemTitle(anchor, itemContainer = null) {
    if (!anchor) return "";
    const href = anchor.getAttribute ? anchor.getAttribute("href") : "";
    const subjectMatch = String(href || "").match(/subject\/(\d+)/);
    const subjectId = subjectMatch ? subjectMatch[1] : "";
    let targetAnchor = anchor;
    const rawAnchorText = String(anchor.textContent || "").trim();
    if (!rawAnchorText && itemContainer && typeof itemContainer.querySelectorAll === "function") {
      const titleAnchors = Array.from(
        itemContainer.querySelectorAll('li.title a[href*="/subject/"], .title a[href*="/subject/"], h2 a[href*="/subject/"], h3 a[href*="/subject/"]')
      );
      const matched = titleAnchors.find((a) => {
        if (!subjectId) return true;
        const h = a.getAttribute ? a.getAttribute("href") : "";
        return String(h || "").includes(`subject/${subjectId}`);
      });
      if (matched) targetAnchor = matched;
    }
    let raw = extractCleanElementText(targetAnchor);
    if (!cleanDoubanText(raw)) {
      raw = targetAnchor.getAttribute && targetAnchor.getAttribute("title") || "";
    }
    if (!cleanDoubanText(raw) && typeof targetAnchor.querySelector === "function") {
      const img = targetAnchor.querySelector("img[alt]");
      raw = img && img.getAttribute && img.getAttribute("alt") || "";
    }
    if (!cleanDoubanText(raw) && anchor !== targetAnchor) {
      raw = anchor.getAttribute && anchor.getAttribute("title") || "";
    }
    return cleanDoubanText(raw);
  }
  function hasUnresolvedEncodingProblem(text) {
    const str = String(text || "");
    return /\uFFFD/.test(str) || CONTROL_CHAR_RE.test(str) || hasMojibakePattern(str);
  }
  function extractDetailTitle(doc, fallbackTitle = "") {
    const cleanFallback = cleanDoubanText(fallbackTitle);
    const candidates = [];
    const pushCandidate = (source, rawText) => {
      const raw = String(rawText || "");
      if (!raw.trim()) return;
      candidates.push({ source, raw });
    };
    if (doc && typeof doc.querySelector === "function") {
      const itemReviewed = doc.querySelector('#wrapper h1 span[property="v:itemreviewed"]') || doc.querySelector('h1 span[property="v:itemreviewed"]');
      if (itemReviewed) pushCandidate("h1-itemreviewed", itemReviewed.textContent);
      const spans = [
        ...Array.from(doc.querySelectorAll("#wrapper h1 > span")),
        ...Array.from(doc.querySelectorAll("h1 > span"))
      ];
      for (const sp of spans) {
        if (typeof sp.matches === "function" && sp.matches(TITLE_NOISE_SELECTOR)) continue;
        const txt = extractCleanElementText(sp);
        if (txt.trim()) {
          pushCandidate("h1-span", txt);
          break;
        }
      }
      const h1 = doc.querySelector("#wrapper h1") || doc.querySelector("h1");
      if (h1) pushCandidate("h1", extractCleanElementText(h1));
      const ldTitle = extractJsonLdTitle(doc);
      if (ldTitle) pushCandidate("json-ld", ldTitle);
      const ogTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
      if (ogTitle) pushCandidate("og-title", stripDoubanSiteSuffix(ogTitle));
      if (doc.title) pushCandidate("doc-title", stripDoubanSiteSuffix(doc.title));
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
          encodingStatus: rawHasIssue ? "repaired" : "ok",
          source: cand.source
        };
      }
      if (!bestBroken) {
        bestBroken = { title: cleaned, rawTitleText: cand.raw, source: cand.source };
      }
    }
    if (cleanFallback && !hasUnresolvedEncodingProblem(cleanFallback)) {
      return {
        title: cleanFallback,
        rawTitleText: bestBroken ? bestBroken.rawTitleText : fallbackTitle,
        encodingStatus: bestBroken ? "suspected-mojibake" : "ok",
        source: "list-fallback"
      };
    }
    if (bestBroken) {
      return {
        title: bestBroken.title,
        rawTitleText: bestBroken.rawTitleText,
        encodingStatus: "suspected-mojibake",
        source: bestBroken.source
      };
    }
    return {
      title: cleanFallback,
      rawTitleText: String(fallbackTitle || ""),
      encodingStatus: hasUnresolvedEncodingProblem(cleanFallback) ? "suspected-mojibake" : "ok",
      source: "fallback"
    };
  }
  function extractListItemTags(container) {
    if (!container || typeof container.querySelector !== "function") return [];
    const tagsEl = container.querySelector(".tags");
    if (!tagsEl) return [];
    const rawText = cleanDoubanText(tagsEl.textContent || "");
    if (!rawText) return [];
    const stripped = rawText.replace(/^标签\s*[:：]\s*/i, "").trim();
    if (!stripped) return [];
    const seen = /* @__PURE__ */ new Set();
    const result = [];
    for (const part of stripped.split(/[\s,，、/]+/)) {
      const tag = cleanDoubanText(part);
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      result.push(tag);
    }
    return result;
  }
  function extractListItemVisibility(container) {
    if (!container || typeof container.querySelectorAll !== "function") return "";
    const metaNodes = container.querySelectorAll(".date, .opt, .pl, .item-status, .private, .is-private");
    for (const el of metaNodes) {
      if (!el) continue;
      const text = cleanDoubanText(el.textContent || "");
      if (!text) continue;
      if (/仅自己可见|仅自己|私密/.test(text)) return "private";
    }
    return "";
  }

  // src/export-pure.mjs
  var FORMULA_PREFIXES = ["=", "+", "-", "@"];
  function startsWithFormulaTrigger(value) {
    const trimmed = String(value ?? "").trimStart();
    return FORMULA_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
  }
  function escapeCsvValue(value) {
    const normalized = String(value ?? "").replaceAll("\r\n", "\n").replaceAll("\r", "\n");
    let escaped = normalized.replaceAll('"', '""');
    if (startsWithFormulaTrigger(escaped)) {
      escaped = `	${escaped}`;
    }
    const shouldQuote = escaped.includes(",") || escaped.includes('"') || escaped.includes("\n");
    return shouldQuote ? `"${escaped}"` : escaped;
  }
  function detectEncodingIssues(text) {
    const str = String(text || "");
    const hasReplacement = /\uFFFD/.test(str);
    const hasControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(str);
    const hasMojibake = hasMojibakePattern(str);
    return {
      hasIssues: hasReplacement || hasControl || hasMojibake,
      hasReplacementChar: hasReplacement,
      hasControlChar: hasControl,
      hasMojibakePattern: hasMojibake
    };
  }
  function normalizeText(text) {
    return cleanDoubanText(text);
  }
  function normalizeMarkedAtText(value) {
    const text = normalizeText(value);
    if (!text) return "";
    return text.replace(/(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?/g, (_match, year, month, day) => {
      const mm = String(month).padStart(2, "0");
      return day ? `${year}-${mm}-${String(day).padStart(2, "0")}` : `${year}-${mm}`;
    });
  }
  var NOTE_MEDIA = "note";
  function resolveItemMediaType(item) {
    if (!item || typeof item !== "object") return "";
    const primary = item.media;
    const alias = item.mediaType;
    const raw = primary !== void 0 && primary !== null && String(primary).trim() !== "" ? primary : alias;
    return String(raw || "").trim().toLowerCase();
  }
  function isNoteItem(item) {
    return resolveItemMediaType(item) === NOTE_MEDIA;
  }
  function withMediaTypeAliases(item) {
    const media = resolveItemMediaType(item);
    if (!media) return item;
    return Object.assign({}, item, { media, mediaType: media });
  }
  function toCellText(value) {
    if (value === void 0 || value === null) return "";
    if (typeof value === "string") return value;
    if (typeof value === "object") {
      try {
        return JSON.stringify(value);
      } catch (_) {
        return "[unserializable]";
      }
    }
    if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
      return value;
    }
    if (typeof value === "function" || typeof value === "symbol") return String(value);
    return String(value);
  }
  function linkArrayToText(list, labelKeys) {
    if (!Array.isArray(list) || !list.length) return "";
    return list.map((entry) => {
      if (!entry) return "";
      if (typeof entry === "string") return entry;
      const label = labelKeys.map((k) => entry[k]).find((v) => v && String(v).trim());
      const url = entry.url || entry.link || entry.href || "";
      if (!url) return label ? String(label) : "";
      return label && String(label) !== String(url) ? `${label}: ${url}` : String(url);
    }).filter(Boolean).join(" | ");
  }
  function getFieldValue(item, fieldId) {
    if (!item || typeof item !== "object") return "";
    if (fieldId === "mediaType") {
      const alias = toCellText(item.mediaType);
      return alias !== "" ? alias : resolveItemMediaType(item);
    }
    if (fieldId === "bodyMarkdown") {
      const body = item.bodyMarkdown || item.bodyText || "";
      return typeof body === "string" ? body : toCellText(body);
    }
    if (fieldId === "tags") {
      return Array.isArray(item.tags) ? item.tags.filter(Boolean).join(" / ") : toCellText(item.tags);
    }
    if (fieldId === "images") return linkArrayToText(item.images, ["alt", "title"]);
    if (fieldId === "videos") return linkArrayToText(item.videos, ["title", "alt"]);
    if (fieldId === "embeddedLinks") return linkArrayToText(item.embeddedLinks, ["text", "title"]);
    if (fieldId === "publishedAt") {
      return toCellText(item.publishedAt || item.dateText || "");
    }
    if (fieldId === "repost") {
      const r = item.repost;
      if (!r || typeof r !== "object") return "";
      const who = r.author ? `\u8F6C\u64AD\u81EA @${r.author}` : r.id ? `\u8F6C\u64AD\u81EA\u5E7F\u64AD ${r.id}` : "\u8F6C\u64AD\u81EA\u539F\u6587";
      const text = typeof r.text === "string" ? r.text.replace(/\s+/g, " ").trim() : "";
      const snippet = text.length > 80 ? `${text.slice(0, 80)}\u2026` : text;
      const link = r.link || "";
      return [who, snippet, link].filter(Boolean).join(" \u2014 ");
    }
    if (fieldId === "subjectRef") {
      const s = item.subjectRef;
      if (!s || typeof s !== "object") return "";
      const parts = [s.title, s.url, s.rating ? `${s.rating} \u661F` : ""].filter(Boolean);
      return parts.join(" | ");
    }
    if (fieldId === "activityLabel") return toCellText(item.activityLabel || item.activity || "");
    if (fieldId === "visibility") {
      if (item.visibility) return toCellText(item.visibility);
      return item.fetchStatus === "failed" ? "unavailable" : "";
    }
    return toCellText(item[fieldId]);
  }
  var FIELD_SCHEMA = [
    { id: "title", label: "\u6807\u9898 / Name", spreadsheetKey: "title", notionKey: "Name", requiredForNotion: true },
    { id: "mediaType", label: "\u7C7B\u578B / Media Type", spreadsheetKey: "mediaType", notionKey: "Media Type" },
    { id: "status", label: "\u6807\u8BB0\u72B6\u6001 / Status", spreadsheetKey: "status", notionKey: "Status" },
    { id: "creators", label: "\u521B\u4F5C\u8005 / Creator", spreadsheetKey: "creators", notionKey: "Creator" },
    { id: "author", label: "\u4F5C\u8005 / Author", spreadsheetKey: "author", notionKey: "Author" },
    { id: "countryOrRegion", label: "\u56FD\u5BB6/\u5730\u533A / Country / Region", spreadsheetKey: "countryOrRegion", notionKey: "Country / Region" },
    { id: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206 / Douban Rating", spreadsheetKey: "doubanRating", notionKey: "Douban Rating" },
    { id: "myRating", label: "\u6211\u7684\u8BC4\u5206 / My Rating", spreadsheetKey: "myRating", notionKey: "My Rating" },
    { id: "markedAt", label: "\u6807\u8BB0\u65E5\u671F / Marked At", spreadsheetKey: "markedAt", notionKey: "Marked At" },
    { id: "dateText", label: "\u53D1\u884C/\u51FA\u7248\u65E5\u671F / Release / Publish Date", spreadsheetKey: "dateText", notionKey: "Release / Publish Date" },
    { id: "year", label: "\u5E74\u4EFD / Year", spreadsheetKey: "year", notionKey: "Year" },
    { id: "publisherOrStudio", label: "\u51FA\u7248\u793E/\u7247\u6E90\u5730\u533A/\u5382\u724C / Publisher / Studio / Label", spreadsheetKey: "publisherOrStudio", notionKey: "Publisher / Studio / Label" },
    { id: "identifier", label: "ISBN/\u6761\u5F62\u7801/IMDb / Identifier", spreadsheetKey: "identifier", notionKey: "Identifier" },
    { id: "price", label: "\u5B9A\u4EF7 / Price", spreadsheetKey: "price", notionKey: "Price" },
    { id: "genre", label: "\u6D41\u6D3E/\u7C7B\u578B / Genre", spreadsheetKey: "genre", notionKey: "Genre" },
    { id: "comment", label: "\u7B80\u8BC4 / Comment", spreadsheetKey: "comment", notionKey: "Comment" },
    { id: "summary", label: "\u6458\u8981 / Summary", spreadsheetKey: "summary", notionKey: "Summary" },
    { id: "cover", label: "\u5C01\u9762\u94FE\u63A5 / Cover URL", spreadsheetKey: "cover", notionKey: "Cover URL" },
    { id: "link", label: "\u6761\u76EE\u94FE\u63A5 / Douban URL", spreadsheetKey: "link", notionKey: "Douban URL" },
    // 第 9 轮 §二：详情页真正能拿到、但原来根本没进模型的字段。
    // 电影拆成 导演 / 编剧 / 主演 三个角色（旧实现只有笼统「创作者」，
    // 于是"编剧"列着导演的名字、"主演"永远空）；书页有 装帧/页数/丛书；
    // 音乐页有 介质/唱片数；IMDb 单列，不再和 ISBN/条形码挤在「identifier」里。
    { id: "originalTitle", appliesTo: ["book"], label: "\u539F\u4F5C\u540D / Original Title", spreadsheetKey: "originalTitle", notionKey: "Original Title" },
    { id: "language", appliesTo: ["movie"], label: "\u8BED\u8A00 / Language", spreadsheetKey: "language", notionKey: "Language" },
    { id: "director", appliesTo: ["movie"], label: "\u5BFC\u6F14 / Director", spreadsheetKey: "director", notionKey: "Director" },
    { id: "writers", appliesTo: ["movie"], label: "\u7F16\u5267 / Writer", spreadsheetKey: "writers", notionKey: "Writer" },
    { id: "casts", appliesTo: ["movie"], label: "\u4E3B\u6F14 / Cast", spreadsheetKey: "casts", notionKey: "Cast" },
    { id: "imdb", appliesTo: ["movie"], label: "IMDb \u7F16\u53F7 / IMDb ID", spreadsheetKey: "imdb", notionKey: "IMDb ID" },
    { id: "binding", appliesTo: ["book"], label: "\u88C5\u5E27 / Binding", spreadsheetKey: "binding", notionKey: "Binding" },
    { id: "pages", appliesTo: ["book"], label: "\u9875\u6570 / Pages", spreadsheetKey: "pages", notionKey: "Pages" },
    { id: "series", appliesTo: ["book"], label: "\u4E1B\u4E66 / Series", spreadsheetKey: "series", notionKey: "Series" },
    { id: "edition", appliesTo: ["book"], label: "\u7248\u6B21 / Edition", spreadsheetKey: "edition", notionKey: "Edition" },
    { id: "medium", appliesTo: ["music"], label: "\u4ECB\u8D28 / Format", spreadsheetKey: "medium", notionKey: "Format" },
    { id: "discCount", appliesTo: ["music"], label: "\u5531\u7247\u6570 / Discs", spreadsheetKey: "discCount", notionKey: "Discs" },
    { id: "subjectId", label: "\u6761\u76EEID / Subject ID", spreadsheetKey: "subjectId", notionKey: "Subject ID" },
    { id: "rawInfo", label: "\u539F\u59CB\u4FE1\u606F / Raw Info", spreadsheetKey: "rawInfo", notionKey: "Raw Info" },
    { id: "encodingStatus", label: "\u7F16\u7801\u72B6\u6001 / Encoding Status", spreadsheetKey: "encodingStatus", notionKey: "Encoding Status" },
    { id: "fetchStatus", label: "\u6293\u53D6\u72B6\u6001 / Fetch Status", spreadsheetKey: "fetchStatus", notionKey: "Fetch Status" },
    { id: "fetchError", label: "\u6293\u53D6\u9519\u8BEF / Fetch Error", spreadsheetKey: "fetchError", notionKey: "Fetch Error" }
  ];
  var NOTE_FIELD_SCHEMA = [
    { id: "bodyMarkdown", label: "\u6B63\u6587 / Body", spreadsheetKey: "bodyMarkdown", notionKey: "Body" },
    { id: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4 / Published At", spreadsheetKey: "publishedAt", notionKey: "Published At" },
    { id: "tags", label: "\u6807\u7B7E / Tags", spreadsheetKey: "tags", notionKey: "Tags" },
    { id: "images", label: "\u56FE\u7247\u94FE\u63A5 / Image URLs", spreadsheetKey: "images", notionKey: "Image URLs" },
    { id: "videos", label: "\u89C6\u9891\u94FE\u63A5 / Video URLs", spreadsheetKey: "videos", notionKey: "Video URLs" },
    { id: "embeddedLinks", label: "\u5173\u8054\u6761\u76EE / Linked Subjects", spreadsheetKey: "embeddedLinks", notionKey: "Linked Subjects" }
  ];
  var NOTE_FIELD_IDS = new Set(NOTE_FIELD_SCHEMA.map((f) => f.id));
  var BROADCAST_MEDIA = "broadcast";
  function isBroadcastItem(item) {
    return resolveItemMediaType(item) === BROADCAST_MEDIA;
  }
  var BROADCAST_FIELD_SCHEMA = [
    { id: "activityLabel", label: "\u52A8\u6001\u7C7B\u578B / Activity", spreadsheetKey: "activityLabel", notionKey: "Activity" },
    { id: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4 / Published At", spreadsheetKey: "publishedAt", notionKey: "Published At" },
    { id: "bodyMarkdown", label: "\u5E7F\u64AD\u5185\u5BB9 / Body", spreadsheetKey: "bodyMarkdown", notionKey: "Body" },
    { id: "repost", label: "\u8F6C\u64AD\u6765\u6E90 / Repost Of", spreadsheetKey: "repost", notionKey: "Repost Of" },
    { id: "subjectRef", label: "\u5173\u8054\u6761\u76EE / Linked Subject", spreadsheetKey: "subjectRef", notionKey: "Linked Subject" },
    { id: "images", label: "\u56FE\u7247\u94FE\u63A5 / Image URLs", spreadsheetKey: "images", notionKey: "Image URLs" },
    { id: "videos", label: "\u89C6\u9891\u94FE\u63A5 / Video URLs", spreadsheetKey: "videos", notionKey: "Video URLs" },
    { id: "embeddedLinks", label: "\u5185\u5D4C\u94FE\u63A5 / Links", spreadsheetKey: "embeddedLinks", notionKey: "Links" },
    { id: "broadcastId", label: "\u5E7F\u64ADID / Broadcast ID", spreadsheetKey: "broadcastId", notionKey: "Broadcast ID" },
    { id: "visibility", label: "\u53EF\u89C1\u6027 / Visibility", spreadsheetKey: "visibility", notionKey: "Visibility" }
  ];
  var BROADCAST_FIELD_IDS = new Set(BROADCAST_FIELD_SCHEMA.map((f) => f.id));
  function effectiveSchema(options) {
    const includeNote = Boolean(options && options.includeNoteFields);
    const includeBroadcast = Boolean(options && options.includeBroadcastFields);
    const medias = options && options.medias ? new Set(options.medias) : null;
    const scoped = medias ? FIELD_SCHEMA.filter((f) => !f.appliesTo || f.appliesTo.some((m) => medias.has(m))) : FIELD_SCHEMA;
    if (!includeNote && !includeBroadcast) return scoped;
    const merged = scoped.concat(
      includeNote ? NOTE_FIELD_SCHEMA : [],
      includeBroadcast ? BROADCAST_FIELD_SCHEMA : []
    );
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const field of merged) {
      if (seen.has(field.id)) continue;
      seen.add(field.id);
      out.push(field);
    }
    return out;
  }
  var SUBJECT_MEDIA = Object.freeze(["book", "movie", "music"]);
  var MEDIA_FIELD_LABELS = Object.freeze({
    book: Object.freeze({
      mediaType: `\u5A92\u4F53\u7C7B\u578B\uFF08\u672C\u6B21\u56FA\u5B9A\u4E3A \u4E66\u7C4D\uFF09`,
      title: "\u4E66\u540D / Title",
      status: "\u9605\u8BFB\u72B6\u6001 / Status",
      creators: "\u4F5C\u8005\uFF08\u4E0E\u300C\u4F5C\u8005 / Author\u300D\u540C\u503C\uFF09",
      author: "\u4F5C\u8005 / Author",
      publisherOrStudio: "\u51FA\u7248\u793E / Publisher",
      identifier: "ISBN",
      dateText: "\u51FA\u7248\u65E5\u671F / Publication Date",
      year: "\u51FA\u7248\u5E74\u4EFD / Publication Year",
      cover: "\u5C01\u9762 / Cover",
      summary: "\u5185\u5BB9\u7B80\u4ECB / Summary",
      price: "\u5B9A\u4EF7 / Price"
    }),
    movie: Object.freeze({
      mediaType: `\u5A92\u4F53\u7C7B\u578B\uFF08\u672C\u6B21\u56FA\u5B9A\u4E3A \u5F71\u89C6\uFF09`,
      title: "\u7247\u540D / Title",
      status: "\u89C2\u770B\u72B6\u6001 / Status",
      creators: "\u5BFC\u6F14\uFF08\u4E3B\u521B\u515C\u5E95\uFF09 / Creator",
      publisherOrStudio: "\u5236\u7247\u56FD\u5BB6/\u5730\u533A\uFF08\u4E0E\u4E0B\u5217\u540C\u503C\uFF09",
      identifier: "IMDb \u7F16\u53F7\uFF08\u4E0E IMDb \u540C\u503C\uFF09",
      dateText: "\u4E0A\u6620\u65E5\u671F / Release Date",
      year: "\u4E0A\u6620\u5E74\u4EFD / Year",
      genre: "\u7C7B\u578B / Genre",
      cover: "\u6D77\u62A5 / Cover",
      summary: "\u5267\u60C5\u7B80\u4ECB / Summary",
      countryOrRegion: "\u5236\u7247\u56FD\u5BB6/\u5730\u533A"
    }),
    music: Object.freeze({
      mediaType: `\u5A92\u4F53\u7C7B\u578B\uFF08\u672C\u6B21\u56FA\u5B9A\u4E3A \u97F3\u4E50\uFF09`,
      title: "\u4E13\u8F91\u540D\u79F0 / Title",
      status: "\u6536\u542C\u72B6\u6001 / Status",
      creators: "\u827A\u672F\u5BB6/\u8868\u6F14\u8005 / Artist",
      publisherOrStudio: "\u53D1\u884C\u5382\u724C / Label",
      identifier: "\u6761\u5F62\u7801 / Barcode",
      dateText: "\u53D1\u884C\u65E5\u671F / Release Date",
      year: "\u53D1\u884C\u5E74\u4EFD / Year",
      genre: "\u6D41\u6D3E / Genre",
      countryOrRegion: "\u5531\u7247\u5730\u533A / Country",
      cover: "\u5C01\u9762 / Cover",
      summary: "\u4E13\u8F91\u7B80\u4ECB / Summary",
      price: "\u5B9A\u4EF7 / Price"
    })
  });
  var MEDIA_UNFILLED_FIELD_IDS = Object.freeze({
    book: Object.freeze(["countryOrRegion", "genre", "director", "writers", "casts", "imdb", "language", "medium", "discCount"]),
    movie: Object.freeze(["author", "price", "binding", "pages", "series", "edition", "medium", "discCount", "originalTitle"]),
    music: Object.freeze(["author", "binding", "pages", "series", "edition", "originalTitle", "director", "writers", "casts", "imdb", "language"])
  });
  var TECHNICAL_FIELD_ID_SET = /* @__PURE__ */ new Set([
    "subjectId",
    "rawInfo",
    "encodingStatus",
    "fetchStatus",
    "fetchError"
  ]);
  function fieldFillsForMedia(field, media) {
    if (!field) return false;
    if (Array.isArray(field.appliesTo) && field.appliesTo.length && !field.appliesTo.includes(media)) return false;
    const unfilled = MEDIA_UNFILLED_FIELD_IDS[media];
    if (unfilled && unfilled.includes(field.id)) return false;
    return true;
  }
  function mediaFieldPlan(media, extraGroups = {}) {
    const known = SUBJECT_MEDIA.includes(media);
    const labels = MEDIA_FIELD_LABELS[media] || {};
    const shown = [];
    const hidden = [];
    for (const f of FIELD_SCHEMA) {
      const group = TECHNICAL_FIELD_ID_SET.has(f.id) ? "tech" : "core";
      const item = { key: f.id, label: labels[f.id] || f.label, required: Boolean(f.requiredForNotion), group };
      if (!known || fieldFillsForMedia(f, media)) {
        shown.push(item);
      } else {
        hidden.push({ key: f.id, label: f.label, reason: `${media} \u7C7B\u522B\u4E0D\u4F1A\u51FA\u73B0\u8FD9\u4E00\u5217` });
      }
    }
    const order = { core: 0, tech: 1 };
    shown.sort((a, b) => order[a.group] - order[b.group] || (a.required === b.required ? 0 : a.required ? -1 : 1));
    for (const [groupName, list] of Object.entries(extraGroups)) {
      for (const f of list) {
        shown.push({ key: f.id, label: `${f.label}\uFF08${groupName}\uFF09`, required: f.id === "bodyMarkdown", group: "core" });
      }
    }
    return { shown, hidden, media };
  }
  var REQUIRED_FIELD_IDS = new Set(
    FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id)
  );
  var COLUMN_LABEL_MAX = 60;
  function applyColumnLabels(headers, columnLabels) {
    const map = columnLabels && typeof columnLabels === "object" ? columnLabels : null;
    const used = /* @__PURE__ */ new Set();
    const out = [];
    for (const header of headers || []) {
      let label = String(header.label == null ? "" : header.label);
      const custom = map ? map[header.id] : void 0;
      if (typeof custom === "string" && custom.trim()) {
        label = Array.from(custom.trim()).slice(0, COLUMN_LABEL_MAX).join("");
      }
      let final = label;
      if (used.has(final)) {
        let n = 2;
        while (used.has(`${label} (${n})`)) n += 1;
        final = `${label} (${n})`;
      }
      used.add(final);
      out.push({ key: header.key, label: final, id: header.id == null ? null : header.id });
    }
    return out;
  }
  function getSpreadsheetHeaders(selectedFields, options) {
    return applyColumnLabels(
      effectiveSchema(options).filter(
        (f) => !selectedFields || selectedFields.has(f.id)
      ).map((f) => ({
        key: f.spreadsheetKey,
        label: f.label,
        id: f.id
      })),
      options && options.columnLabels
    );
  }
  function getNotionHeaders(selectedFields, options) {
    const schema = effectiveSchema(options);
    const effectiveFields = selectedFields ? new Set(selectedFields) : new Set(schema.map((f) => f.id));
    REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
    return applyColumnLabels(
      schema.filter((f) => effectiveFields.has(f.id)).map((f) => ({
        key: f.notionKey,
        label: f.label,
        id: f.id
      })),
      options && options.columnLabels
    );
  }
  var EXHAUSTIVE_PLAN_RATIO = 0.6;
  var CONTENT_ESSENTIAL_FIELD_IDS = ["bodyMarkdown", "publishedAt"];
  function reconcileProfileFields(profileFields, allowedIds, groups = [], options = {}) {
    const allowed = new Set(allowedIds || []);
    const declared = new Set([...profileFields || []].filter((id) => allowed.has(id)));
    if (!declared.size) return { fields: /* @__PURE__ */ new Set(), filled: [], partial: [], omitted: [], exhaustive: false };
    const result = new Set(declared);
    const covered = /* @__PURE__ */ new Set();
    const filled = [];
    const omitted = [];
    let filledPartial;
    const baseline = new Set(options.baselineIds || FIELD_SCHEMA.map((f) => f.id));
    const baselineKnown = [...baseline].filter((id) => allowed.has(id) || declared.has(id));
    const hit = [...declared].filter((id) => baseline.has(id)).length;
    const exhaustive = baseline.size > 0 && declared.size > 0 && hit / Math.max(1, baselineKnown.length || baseline.size) >= (options.ratio || EXHAUSTIVE_PLAN_RATIO);
    const idSets = groups.map((g) => new Set(g && g.ids || []));
    groups.forEach((group, index) => {
      const ids = [...group && group.ids ? group.ids : []].filter((id) => allowed.has(id));
      if (!ids.length) return;
      const shared = /* @__PURE__ */ new Set();
      idSets.forEach((other, j) => {
        if (j === index) return;
        for (const id of other) shared.add(id);
      });
      const exclusive = ids.filter((id) => !shared.has(id));
      const probe = exclusive.length ? exclusive : ids;
      if (probe.some((id) => declared.has(id))) return;
      if (!exhaustive) {
        const fresh = ids.filter((id) => !covered.has(id));
        const essential = fresh.filter((id) => CONTENT_ESSENTIAL_FIELD_IDS.includes(id));
        const rest = fresh.filter((id) => !essential.includes(id));
        for (const id of essential) {
          result.add(id);
          covered.add(id);
        }
        if (essential.length) (filledPartial ||= []).push({ label: group.label || "\u4E13\u5C5E\u5B57\u6BB5", ids: essential });
        if (rest.length) omitted.push({ label: group.label || "\u4E13\u5C5E\u5B57\u6BB5", ids: rest });
        return;
      }
      for (const id of ids) {
        result.add(id);
        covered.add(id);
      }
      filled.push({ label: group.label || "\u4E13\u5C5E\u5B57\u6BB5", ids });
    });
    return { fields: result, filled, partial: filledPartial || [], omitted, exhaustive };
  }
  function groupAllowedFieldIds(group) {
    const allowed = new Set(FIELD_SCHEMA.map((f) => f.id));
    const g = String(group || "");
    const hasNote = g === "note" || g === "mixed" || g === "misc";
    const hasBroadcast = g === "broadcast" || g === "mixed" || g === "misc";
    if (hasNote) for (const id of NOTE_FIELD_IDS) allowed.add(id);
    if (hasBroadcast) for (const id of BROADCAST_FIELD_IDS) allowed.add(id);
    return allowed;
  }
  function groupConditionalFieldGroups() {
    return [
      { label: "\u65E5\u8BB0\u4E13\u5C5E\u5217", ids: [...NOTE_FIELD_IDS] },
      { label: "\u5E7F\u64AD\u4E13\u5C5E\u5217", ids: [...BROADCAST_FIELD_IDS] }
    ];
  }
  function reconcileFieldsForGroup(profileFields, group) {
    if (!profileFields || typeof profileFields[Symbol.iterator] !== "function") {
      return { fields: null, filled: [], partial: [], omitted: [], exhaustive: false, reconciled: false };
    }
    const allowed = groupAllowedFieldIds(group);
    const result = reconcileProfileFields(profileFields, allowed, groupConditionalFieldGroups());
    if (!result.fields || !result.fields.size) {
      return {
        fields: new Set(profileFields),
        filled: [],
        partial: [],
        omitted: [],
        exhaustive: false,
        reconciled: false
      };
    }
    return { ...result, reconciled: true };
  }
  function validateSelectedFields(selectedFields) {
    if (!selectedFields || selectedFields.size === 0) {
      return {
        valid: false,
        error: "\u81F3\u5C11\u9700\u8981\u9009\u62E9\u4E00\u4E2A\u5B57\u6BB5\u624D\u80FD\u5BFC\u51FA\u3002\u8BF7\u52FE\u9009\u81F3\u5C11\u4E00\u4E2A\u5B57\u6BB5\u540E\u518D\u8BD5\u3002"
      };
    }
    return { valid: true };
  }
  function buildSpreadsheetRows(items, options) {
    const schema = effectiveSchema(options);
    return items.map((item) => {
      const row = {};
      schema.forEach((f) => {
        row[f.spreadsheetKey] = getFieldValue(item, f.id);
      });
      return row;
    });
  }
  function buildNotionRows(items, options) {
    const schema = effectiveSchema(options);
    return items.map((item) => {
      const row = {};
      schema.forEach((f) => {
        row[f.notionKey] = getFieldValue(item, f.id);
      });
      return row;
    });
  }
  var CSV_BOM = "\uFEFF";
  function createCsvText(rows, headers) {
    const buffer = [];
    buffer.push(
      CSV_BOM + headers.map((h) => escapeCsvValue(h.label)).join(",")
    );
    rows.forEach((row) => {
      buffer.push(
        headers.map((h) => escapeCsvValue(row[h.key] ?? "")).join(",")
      );
    });
    return buffer.join("\r\n");
  }
  function isRetryableError(error) {
    const msg = String(error?.message || error || "");
    if (/HTTP 429/.test(msg)) return true;
    if (/timeout/i.test(msg)) return true;
    if (/network|fetch|GM_xmlhttpRequest error/i.test(msg)) return true;
    const httpMatch = msg.match(/HTTP (\d{3})/);
    if (httpMatch) {
      const status = parseInt(httpMatch[1], 10);
      return status >= 500 || status === 429;
    }
    return false;
  }
  var BLOCKED_PATTERNS = [
    /\u767B\u5F55/,
    /\u9A8C\u8BC1/,
    /\u9650\u6D41/,
    /\u98CE\u63A7/,
    /\u8BBF\u95EE\u53D7\u9650/,
    /\u5F02\u5E38\u8BF7\u6C42/,
    /captcha/i,
    /login/i,
    /verif/i,
    /robot/i,
    /blocked/i,
    /HTTP 403/,
    /HTTP 401/,
    /HTTP 418/,
    /HTTP 429/
  ];
  function isBlockedError(error) {
    const msg = String(error && error.message || error || "");
    return BLOCKED_PATTERNS.some((re) => re.test(msg));
  }
  function itemStateKey(item) {
    return `${resolveItemMediaType(item)}:${item && item.subjectId ? item.subjectId : item && item.link ? item.link : ""}`;
  }
  var FETCH_STATUS_RANK = { pending: 0, failed: 1, completed: 2 };
  function itemFetchRank(item) {
    const status = String(item && item.fetchStatus || "").toLowerCase();
    return status in FETCH_STATUS_RANK ? FETCH_STATUS_RANK[status] : -1;
  }
  function shouldReplaceStateItem(oldItem, newItem) {
    const rankOld = itemFetchRank(oldItem);
    const rankNew = itemFetchRank(newItem);
    if (rankNew !== rankOld) return rankNew > rankOld;
    const hasDetailOld = String(oldItem && (oldItem.title || oldItem.link) || "") !== "";
    const hasDetailNew = String(newItem && (newItem.title || newItem.link) || "") !== "";
    if (!hasDetailNew && hasDetailOld) return false;
    if (hasDetailNew && !hasDetailOld) return true;
    const timeOld = Date.parse(oldItem && (oldItem.updatedAt || oldItem.timestamp) || "") || 0;
    const timeNew = Date.parse(newItem && (newItem.updatedAt || newItem.timestamp) || "") || 0;
    if (timeOld && timeNew && timeOld !== timeNew) return timeNew > timeOld;
    return false;
  }
  function mergeItemsIntoState(state, newItems) {
    const indexByKey = /* @__PURE__ */ new Map();
    state.items.forEach((item, index) => {
      indexByKey.set(itemStateKey(item), index);
    });
    const stats = { added: 0, replaced: 0, skipped: 0 };
    (newItems || []).forEach((item) => {
      const normalized = withMediaTypeAliases(item);
      const key = itemStateKey(normalized);
      if (!indexByKey.has(key)) {
        state.items.push(normalized);
        indexByKey.set(key, state.items.length - 1);
        stats.added += 1;
        return;
      }
      const index = indexByKey.get(key);
      const existing = state.items[index];
      if (shouldReplaceStateItem(existing, normalized)) {
        state.items[index] = normalized;
        stats.replaced += 1;
      } else {
        stats.skipped += 1;
      }
    });
    return stats;
  }
  function normalizeSortText(value) {
    return normalizeText(value).toLowerCase();
  }
  function normalizeSortYear(value) {
    const year = Number(
      (String(value || "").match(/\d{4}/) || ["0"])[0]
    );
    return Number.isFinite(year) ? year : 0;
  }
  function sortItemsForArchive(items) {
    return [...items].sort((a, b) => {
      const mediaCompare = normalizeSortText(
        a.media
      ).localeCompare(
        normalizeSortText(
          b.media
        ),
        "zh"
      );
      if (mediaCompare !== 0) {
        return mediaCompare;
      }
      const creatorCompare = normalizeSortText(
        a.creators
      ).localeCompare(
        normalizeSortText(
          b.creators
        ),
        "zh"
      );
      if (creatorCompare !== 0) {
        return creatorCompare;
      }
      const countryCompare = normalizeSortText(
        a.countryOrRegion
      ).localeCompare(
        normalizeSortText(
          b.countryOrRegion
        ),
        "zh"
      );
      if (countryCompare !== 0) {
        return countryCompare;
      }
      const yearCompare = normalizeSortYear(
        a.year
      ) - normalizeSortYear(
        b.year
      );
      if (yearCompare !== 0) {
        return yearCompare;
      }
      return normalizeSortText(
        a.title
      ).localeCompare(
        normalizeSortText(
          b.title
        ),
        "zh"
      );
    });
  }
  var MEDIA_SHEET_NAMES = Object.freeze({
    book: "\u4E66\u7C4D",
    movie: "\u7535\u5F71",
    music: "\u97F3\u4E50",
    note: "\u65E5\u8BB0",
    broadcast: "\u5E7F\u64AD"
  });
  var TABLE_TECHNICAL_COLUMNS = Object.freeze([
    { id: "subjectId", label: "\u6761\u76EEID", spreadsheetKey: "subjectId", technical: true },
    { id: "fetchStatus", label: "\u6293\u53D6\u72B6\u6001", spreadsheetKey: "fetchStatus", technical: true },
    { id: "fetchError", label: "\u6293\u53D6\u9519\u8BEF", spreadsheetKey: "fetchError", technical: true },
    { id: "encodingStatus", label: "\u7F16\u7801\u72B6\u6001", spreadsheetKey: "encodingStatus", technical: true },
    { id: "rawInfo", label: "\u539F\u59CB\u4FE1\u606F", spreadsheetKey: "rawInfo", technical: true }
  ]);
  var PER_MEDIA_TABLE_SCHEMAS = Object.freeze({
    book: Object.freeze([
      { id: "title", label: "\u4E66\u540D", spreadsheetKey: "title" },
      { id: "author", label: "\u4F5C\u8005", spreadsheetKey: "author" },
      { id: "status", label: "\u9605\u8BFB\u72B6\u6001", spreadsheetKey: "status" },
      { id: "myRating", label: "\u6211\u7684\u8BC4\u5206", spreadsheetKey: "myRating" },
      { id: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206", spreadsheetKey: "doubanRating" },
      { id: "markedAt", label: "\u6807\u8BB0\u65E5\u671F", spreadsheetKey: "markedAt" },
      { id: "comment", label: "\u7B80\u8BC4", spreadsheetKey: "comment" },
      { id: "tags", label: "\u6807\u7B7E", spreadsheetKey: "tags" },
      { id: "publisherOrStudio", label: "\u51FA\u7248\u793E", spreadsheetKey: "publisherOrStudio" },
      { id: "dateText", label: "\u51FA\u7248\u65E5\u671F", spreadsheetKey: "dateText" },
      { id: "year", label: "\u51FA\u7248\u5E74\u4EFD", spreadsheetKey: "year" },
      { id: "identifier", label: "ISBN", spreadsheetKey: "identifier" },
      { id: "price", label: "\u5B9A\u4EF7", spreadsheetKey: "price" },
      { id: "originalTitle", label: "\u539F\u4F5C\u540D", spreadsheetKey: "originalTitle" },
      { id: "binding", label: "\u88C5\u5E27", spreadsheetKey: "binding" },
      { id: "pages", label: "\u9875\u6570", spreadsheetKey: "pages" },
      { id: "series", label: "\u4E1B\u4E66", spreadsheetKey: "series" },
      { id: "edition", label: "\u7248\u6B21", spreadsheetKey: "edition" },
      { id: "summary", label: "\u5185\u5BB9\u7B80\u4ECB", spreadsheetKey: "summary" },
      { id: "visibility", label: "\u53EF\u89C1\u6027", spreadsheetKey: "visibility" },
      { id: "cover", label: "\u5C01\u9762\u94FE\u63A5", spreadsheetKey: "cover" },
      { id: "link", label: "\u8C46\u74E3\u94FE\u63A5", spreadsheetKey: "link" },
      ...TABLE_TECHNICAL_COLUMNS
    ]),
    movie: Object.freeze([
      { id: "title", label: "\u7247\u540D", spreadsheetKey: "title" },
      { id: "director", label: "\u5BFC\u6F14", spreadsheetKey: "director" },
      { id: "writers", label: "\u7F16\u5267", spreadsheetKey: "writers" },
      { id: "casts", label: "\u4E3B\u6F14", spreadsheetKey: "casts" },
      { id: "status", label: "\u89C2\u770B\u72B6\u6001", spreadsheetKey: "status" },
      { id: "myRating", label: "\u6211\u7684\u8BC4\u5206", spreadsheetKey: "myRating" },
      { id: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206", spreadsheetKey: "doubanRating" },
      { id: "markedAt", label: "\u6807\u8BB0\u65E5\u671F", spreadsheetKey: "markedAt" },
      { id: "comment", label: "\u7B80\u8BC4", spreadsheetKey: "comment" },
      { id: "tags", label: "\u6807\u7B7E", spreadsheetKey: "tags" },
      { id: "genre", label: "\u7C7B\u578B", spreadsheetKey: "genre" },
      { id: "countryOrRegion", label: "\u5236\u7247\u56FD\u5BB6/\u5730\u533A", spreadsheetKey: "countryOrRegion" },
      { id: "language", label: "\u8BED\u8A00", spreadsheetKey: "language" },
      { id: "dateText", label: "\u4E0A\u6620\u65E5\u671F", spreadsheetKey: "dateText" },
      { id: "year", label: "\u4E0A\u6620\u5E74\u4EFD", spreadsheetKey: "year" },
      { id: "imdb", label: "IMDb", spreadsheetKey: "imdb" },
      { id: "summary", label: "\u5267\u60C5\u7B80\u4ECB", spreadsheetKey: "summary" },
      { id: "visibility", label: "\u53EF\u89C1\u6027", spreadsheetKey: "visibility" },
      { id: "cover", label: "\u6D77\u62A5\u94FE\u63A5", spreadsheetKey: "cover" },
      { id: "link", label: "\u8C46\u74E3\u94FE\u63A5", spreadsheetKey: "link" },
      ...TABLE_TECHNICAL_COLUMNS
    ]),
    music: Object.freeze([
      { id: "title", label: "\u4E13\u8F91\u540D", spreadsheetKey: "title" },
      { id: "creators", label: "\u8868\u6F14\u8005", spreadsheetKey: "creators" },
      { id: "status", label: "\u6536\u542C\u72B6\u6001", spreadsheetKey: "status" },
      { id: "myRating", label: "\u6211\u7684\u8BC4\u5206", spreadsheetKey: "myRating" },
      { id: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206", spreadsheetKey: "doubanRating" },
      { id: "markedAt", label: "\u6807\u8BB0\u65E5\u671F", spreadsheetKey: "markedAt" },
      { id: "comment", label: "\u7B80\u8BC4", spreadsheetKey: "comment" },
      { id: "tags", label: "\u6807\u7B7E", spreadsheetKey: "tags" },
      { id: "genre", label: "\u6D41\u6D3E", spreadsheetKey: "genre" },
      { id: "publisherOrStudio", label: "\u53D1\u884C\u5382\u724C", spreadsheetKey: "publisherOrStudio" },
      { id: "dateText", label: "\u53D1\u884C\u65E5\u671F", spreadsheetKey: "dateText" },
      { id: "year", label: "\u53D1\u884C\u5E74\u4EFD", spreadsheetKey: "year" },
      { id: "medium", label: "\u4ECB\u8D28", spreadsheetKey: "medium" },
      { id: "discCount", label: "\u5531\u7247\u6570", spreadsheetKey: "discCount" },
      { id: "identifier", label: "\u6761\u5F62\u7801", spreadsheetKey: "identifier" },
      { id: "price", label: "\u5B9A\u4EF7", spreadsheetKey: "price" },
      { id: "countryOrRegion", label: "\u5531\u7247\u5730\u533A", spreadsheetKey: "countryOrRegion" },
      { id: "summary", label: "\u4E13\u8F91\u7B80\u4ECB", spreadsheetKey: "summary" },
      { id: "visibility", label: "\u53EF\u89C1\u6027", spreadsheetKey: "visibility" },
      { id: "cover", label: "\u5C01\u9762\u94FE\u63A5", spreadsheetKey: "cover" },
      { id: "link", label: "\u8C46\u74E3\u94FE\u63A5", spreadsheetKey: "link" },
      ...TABLE_TECHNICAL_COLUMNS
    ]),
    note: Object.freeze([
      { id: "title", label: "\u6807\u9898", spreadsheetKey: "title" },
      { id: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4", spreadsheetKey: "publishedAt" },
      { id: "tags", label: "\u6807\u7B7E", spreadsheetKey: "tags" },
      { id: "bodyMarkdown", label: "\u6B63\u6587", spreadsheetKey: "bodyMarkdown" },
      { id: "author", label: "\u4F5C\u8005", spreadsheetKey: "author" },
      { id: "images", label: "\u56FE\u7247\u94FE\u63A5", spreadsheetKey: "images" },
      { id: "videos", label: "\u89C6\u9891\u94FE\u63A5", spreadsheetKey: "videos" },
      { id: "embeddedLinks", label: "\u5173\u8054\u6761\u76EE", spreadsheetKey: "embeddedLinks" },
      { id: "link", label: "\u8C46\u74E3\u94FE\u63A5", spreadsheetKey: "link" },
      ...TABLE_TECHNICAL_COLUMNS
    ]),
    broadcast: Object.freeze([
      { id: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4", spreadsheetKey: "publishedAt" },
      { id: "activityLabel", label: "\u52A8\u6001\u7C7B\u578B", spreadsheetKey: "activityLabel" },
      { id: "bodyMarkdown", label: "\u5E7F\u64AD\u5185\u5BB9", spreadsheetKey: "bodyMarkdown" },
      { id: "subjectRef", label: "\u5173\u8054\u6761\u76EE", spreadsheetKey: "subjectRef" },
      { id: "repost", label: "\u8F6C\u64AD\u6765\u6E90", spreadsheetKey: "repost" },
      { id: "images", label: "\u56FE\u7247\u94FE\u63A5", spreadsheetKey: "images" },
      { id: "videos", label: "\u89C6\u9891\u94FE\u63A5", spreadsheetKey: "videos" },
      { id: "embeddedLinks", label: "\u5185\u5D4C\u94FE\u63A5", spreadsheetKey: "embeddedLinks" },
      { id: "visibility", label: "\u53EF\u89C1\u6027", spreadsheetKey: "visibility" },
      { id: "broadcastId", label: "\u5E7F\u64ADID", spreadsheetKey: "broadcastId" },
      { id: "link", label: "\u8C46\u74E3\u94FE\u63A5", spreadsheetKey: "link" },
      ...TABLE_TECHNICAL_COLUMNS
    ])
  });
  var DEFAULT_CORE_FIELD_IDS = Object.freeze(
    /* @__PURE__ */ new Set([
      ...FIELD_SCHEMA.filter((f) => !TECHNICAL_FIELD_ID_SET.has(f.id)).map((f) => f.id),
      ...NOTE_FIELD_SCHEMA.map((f) => f.id),
      ...BROADCAST_FIELD_SCHEMA.map((f) => f.id)
    ])
  );
  function getFieldValueForMedia(item, fieldId, media) {
    const val = getFieldValue(item, fieldId);
    if (val !== "" && val !== null && val !== void 0) return val;
    if (media === "book" && fieldId === "author") return getFieldValue(item, "creators");
    if (media === "movie" && fieldId === "director") return getFieldValue(item, "creators");
    if (media === "movie" && fieldId === "imdb") return getFieldValue(item, "identifier");
    if (media === "music" && fieldId === "creators") return getFieldValue(item, "author");
    return val;
  }
  function getMediaTableHeaders(media, selectedFields, options = {}) {
    const kind = String(media || "").toLowerCase();
    const schema = PER_MEDIA_TABLE_SCHEMAS[kind];
    if (!schema || options && options.legacyBilingualHeaders) {
      return getSpreadsheetHeaders(selectedFields, options);
    }
    const includeTech = options && options.includeTechnicalFields === true;
    const hideTech = options && options.includeTechnicalFields === false;
    let cols;
    if (!selectedFields) {
      cols = schema.filter((f) => includeTech || !f.technical);
    } else {
      cols = schema.filter((f) => {
        if (!selectedFields.has(f.id)) return false;
        if (hideTech && f.technical) return false;
        return true;
      });
      const customLabels = options && options.columnLabels && typeof options.columnLabels === "object" ? options.columnLabels : null;
      if (customLabels) {
        const seen = new Set(cols.map((f) => f.id));
        for (const f of FIELD_SCHEMA) {
          if (!seen.has(f.id) && selectedFields.has(f.id) && customLabels[f.id]) {
            cols.push({ id: f.id, label: f.label, spreadsheetKey: f.spreadsheetKey });
            seen.add(f.id);
          }
        }
      }
      if (!cols.length && hideTech) {
        cols = schema.filter((f) => selectedFields.has(f.id));
      }
      if (!cols.length) {
        cols = schema.filter((f) => !f.technical);
      }
    }
    return applyColumnLabels(
      cols.map((f) => ({ key: f.spreadsheetKey, label: f.label, id: f.id })),
      options && options.columnLabels
    );
  }
  function buildMediaTableRows(media, items, options = {}) {
    const kind = String(media || "").toLowerCase();
    const schema = PER_MEDIA_TABLE_SCHEMAS[kind];
    if (!schema || options && options.legacyBilingualHeaders) {
      return buildSpreadsheetRows(items, options);
    }
    return (items || []).map((item) => {
      const row = {};
      schema.forEach((f) => {
        row[f.spreadsheetKey] = getFieldValueForMedia(item, f.id, kind);
      });
      return row;
    });
  }
  function parseListIntroFallback(media, introText) {
    const text = normalizeText(introText);
    if (!text) return {};
    const parts = text.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
    if (!parts.length) return {};
    const out = {};
    if (media === "book") {
      if (parts[0] && !/^\d{4}/.test(parts[0]) && !/元|CNY|USD|\$/.test(parts[0])) {
        out.author = parts[0];
        out.creators = parts[0];
      }
      for (let i = parts.length - 1; i >= 0; i -= 1) {
        const p = parts[i];
        if (!out.price && /(?:元|CNY|USD|HK\$|NT\$|£|€|\$)\s*[\d.]*|[\d.]+\s*元/.test(p)) {
          out.price = p;
          continue;
        }
        if (!out.dateText && /^(19|20)\d{2}(?:[-./年]\d{1,2}(?:[-./月]\d{1,2}日?)?)?$/.test(p)) {
          out.dateText = p;
          const ym = p.match(/(19|20)\d{2}/);
          if (ym) out.year = ym[0];
          continue;
        }
        if (!out.publisherOrStudio && i > 0 && /出版|书局|书店|Press|Books|社$/.test(p)) {
          out.publisherOrStudio = p;
        }
      }
      if (!out.year) {
        const ym = text.match(/\b((?:19|20)\d{2})\b/);
        if (ym) out.year = ym[1];
      }
    } else if (media === "movie") {
      const dm = text.match(/((?:19|20)\d{2}(?:-\d{1,2}(?:-\d{1,2})?)?)/);
      if (dm) {
        out.dateText = dm[1];
        out.year = dm[1].slice(0, 4);
      }
    } else if (media === "music") {
      if (parts[0] && !/^\d{4}/.test(parts[0])) {
        out.creators = parts[0];
      }
      for (const p of parts.slice(1)) {
        if (!out.dateText && /^(19|20)\d{2}(?:[-./]\d{1,2}(?:[-./]\d{1,2})?)?$/.test(p)) {
          out.dateText = p;
          out.year = p.slice(0, 4);
          break;
        }
      }
    }
    return out;
  }

  // src/note-parser.mjs
  var NODE_TYPE_ELEMENT = 1;
  var NODE_TYPE_TEXT = 3;
  var NON_CONTENT_TAGS = ["script", "style", "noscript", "template"];
  var NON_CONTENT_SELECTOR = NON_CONTENT_TAGS.join(", ");
  function visibleText(node) {
    if (!node) return "";
    if (node.nodeType === NODE_TYPE_TEXT) return node.textContent || "";
    if (node.nodeType !== NODE_TYPE_ELEMENT) return "";
    const tag = node.tagName ? node.tagName.toLowerCase() : "";
    if (NON_CONTENT_TAGS.indexOf(tag) >= 0) return "";
    let out = "";
    const kids = node.childNodes || [];
    for (let i = 0; i < kids.length; i += 1) out += visibleText(kids[i]);
    return out;
  }
  function withoutNonContentNodes(el) {
    if (!el || typeof el.cloneNode !== "function") return el;
    let clone;
    try {
      clone = el.cloneNode(true);
    } catch (_) {
      return el;
    }
    try {
      const bad = clone.querySelectorAll(NON_CONTENT_SELECTOR);
      for (let i = 0; i < bad.length; i += 1) {
        const node = bad[i];
        if (node.parentNode) node.parentNode.removeChild(node);
      }
    } catch (_) {
    }
    return clone;
  }
  function qs(selector, root = globalThis.document) {
    return root.querySelector(selector);
  }
  function qsa(selector, root = globalThis.document) {
    return Array.from(root.querySelectorAll(selector));
  }
  function elementToMarkdown(el) {
    if (!el) return "";
    const lines = [];
    const paraTags = /* @__PURE__ */ new Set([
      "p",
      "div",
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "blockquote",
      "section",
      "article"
    ]);
    const walk = (node, depth = 0) => {
      if (node.nodeType === NODE_TYPE_TEXT) {
        lines.push(node.textContent);
        return;
      }
      if (node.nodeType !== NODE_TYPE_ELEMENT) return;
      const tag = node.tagName ? node.tagName.toLowerCase() : "";
      if (NON_CONTENT_TAGS.indexOf(tag) >= 0) return;
      const isBlock = /^(p|h[1-6]|div|li|blockquote|pre|hr|section|article)$/.test(tag);
      if (paraTags.has(tag) && lines.length > 0) {
        const last = lines[lines.length - 1];
        if (last !== "") {
          if (!last.endsWith("\n")) {
            lines.push("\n");
          }
          lines.push("\n");
        }
      }
      switch (tag) {
        case "h1":
          lines.push(`# ${visibleText(node).trim()}
`);
          break;
        case "h2":
          lines.push(`## ${visibleText(node).trim()}
`);
          break;
        case "h3":
          lines.push(`### ${visibleText(node).trim()}
`);
          break;
        case "h4":
          lines.push(`#### ${visibleText(node).trim()}
`);
          break;
        case "h5":
          lines.push(`##### ${visibleText(node).trim()}
`);
          break;
        case "h6":
          lines.push(`###### ${visibleText(node).trim()}
`);
          break;
        case "p":
          for (const child of node.childNodes) walk(child, depth + 1);
          lines.push("\n");
          break;
        case "br":
          lines.push("\n");
          break;
        case "strong":
        case "b":
          lines.push("**");
          for (const child of node.childNodes) walk(child, depth + 1);
          lines.push("**");
          break;
        case "em":
        case "i":
          lines.push("*");
          for (const child of node.childNodes) walk(child, depth + 1);
          lines.push("*");
          break;
        case "del":
        case "s":
        case "strike":
          lines.push("~~");
          for (const child of node.childNodes) walk(child, depth + 1);
          lines.push("~~");
          break;
        case "a": {
          const href = node.getAttribute("href") || "";
          const text = [];
          for (const child of node.childNodes) {
            if (child.nodeType === NODE_TYPE_TEXT) text.push(child.textContent);
            else if (child.nodeType === NODE_TYPE_ELEMENT) {
              const inner = [];
              const collect = (n) => {
                if (n.nodeType === NODE_TYPE_TEXT) inner.push(n.textContent);
                else if (n.nodeType === NODE_TYPE_ELEMENT) {
                  const t = n.tagName ? n.tagName.toLowerCase() : "";
                  if (NON_CONTENT_TAGS.indexOf(t) >= 0) return;
                  for (const c of n.childNodes) collect(c);
                }
              };
              collect(child);
              text.push(inner.join(""));
            }
          }
          const linkText = text.join("").trim();
          if (href) lines.push(`[${linkText}](${href})`);
          else lines.push(linkText);
          break;
        }
        case "img": {
          const src = node.getAttribute("src") || node.getAttribute("data-src") || node.getAttribute("data-original") || "";
          const alt = node.getAttribute("alt") || "";
          if (src) lines.push(`![${alt}](${src})`);
          break;
        }
        case "ul":
        case "ol": {
          let index = 1;
          for (const child of node.childNodes) {
            if (child.tagName && child.tagName.toLowerCase() === "li") {
              const marker = tag === "ol" ? `${index}.` : "-";
              lines.push(`${marker} `);
              for (const c of child.childNodes) walk(c, depth + 1);
              lines.push("\n");
              index++;
            }
          }
          break;
        }
        case "blockquote": {
          lines.push("> ");
          for (const child of node.childNodes) walk(child, depth + 1);
          lines.push("\n");
          break;
        }
        case "hr":
          lines.push("---\n");
          break;
        default:
          for (const child of node.childNodes) walk(child, depth + 1);
          break;
      }
      if (paraTags.has(tag)) {
        lines.push("\n");
      }
    };
    for (const child of el.childNodes) walk(child);
    return lines.join("").replace(/\n{3,}/g, "\n\n").trim();
  }
  function escapeYamlDoubleQuoted(str) {
    return str.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t").replace(/\0/g, "\\0").replace(/\u001B/g, "\\e");
  }
  var UNQUOTED_SAFE_CHARS = /^[A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\u3400-\u4dbf\uac00-\ud7af\s\+\-\.\/_,;><=]*$/;
  function isYamlSpecialLiteral(str) {
    return /^(true|false|null|~|\d+(\.\d+)?)$/.test(str) || /^[+-]?\d/.test(str);
  }
  function canBeUnquoted(str) {
    if (str === "") return false;
    if (isYamlSpecialLiteral(str)) return false;
    if (/[\n\r]/.test(str)) return false;
    if (/^[:"'{}[\]&*!|>'%@`\s-?]/.test(str)) return false;
    if (/[:\"\'{}[\\]&*!|>'%@`\\s]$/.test(str)) return false;
    if (/:\s/.test(str)) return false;
    return UNQUOTED_SAFE_CHARS.test(str);
  }
  function yamlSerializeString(value) {
    if (value === null || value === void 0) return '""';
    const str = String(value);
    if (str === "") return '""';
    if (canBeUnquoted(str)) return str;
    return `"${escapeYamlDoubleQuoted(str)}"`;
  }
  function yamlSerializeArray(arr) {
    if (!Array.isArray(arr)) return "[]";
    if (arr.length === 0) return "[]";
    return "[" + arr.map((item) => yamlSerializeString(String(item))).join(", ") + "]";
  }
  var RESERVED_BASENAMES = /* @__PURE__ */ new Set([
    "con",
    "prn",
    "aux",
    "nul",
    "com1",
    "com2",
    "com3",
    "com4",
    "com5",
    "com6",
    "com7",
    "com8",
    "com9",
    "lpt1",
    "lpt2",
    "lpt3",
    "lpt4",
    "lpt5",
    "lpt6",
    "lpt7",
    "lpt8",
    "lpt9"
  ]);
  function normalizeFileBaseName(title, { maxLen = 80, fallback = "untitled" } = {}) {
    const raw = String(title ?? "");
    let cleaned = raw.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim();
    if (!cleaned) return fallback;
    const chars = Array.from(cleaned).slice(0, maxLen);
    let base = chars.join("");
    base = base.replace(/[\uD800-\uDBFF]$/, "").replace(/^[\uDC00-\uDFFF]$/, "");
    base = base.replace(/[.\s]+$/, "");
    if (!base) return fallback;
    const head = base.split(".")[0].toLowerCase();
    if (RESERVED_BASENAMES.has(head)) base = `_${base}`;
    return base;
  }
  function buildNoteFileName(item, index = 0, { maxLen = 80 } = {}) {
    const subjectId = String(item && item.subjectId || "");
    const title = item && item.title ? String(item.title) : "";
    const idAlreadyInBase = !title.trim();
    const base = normalizeFileBaseName(title, {
      maxLen,
      fallback: `\u65E5\u8BB0-${subjectId || index + 1}`
    });
    if (idAlreadyInBase) return `${base}.md`;
    const idSuffix = subjectId ? `-${subjectId}` : "";
    return `${base}${idSuffix}.md`;
  }
  var PARSE_STATUS = {
    OK: "ok",
    EMPTY: "empty",
    STRUCTURE_MISMATCH: "structure-mismatch",
    BLOCKED: "blocked"
  };
  function isBlockedPage(doc) {
    const loginSelectors = [
      'form[action*="/passport/login"]',
      'form[action*="/login"]',
      "#input-email",
      "#input-password",
      ".douban-passport-login"
    ];
    for (const sel of loginSelectors) {
      if (qs(sel, doc)) return true;
    }
    const captchaSelectors = [
      "#captcha_image",
      "#captcha-image",
      'img[src*="captcha"]',
      '[class*="captcha-image"]',
      '[id*="captcha-image"]',
      'input[name="captcha-solution"]'
    ];
    for (const sel of captchaSelectors) {
      if (qs(sel, doc)) return true;
    }
    const blockedSelectors = [
      "#blocked-reason",
      "#error-container",
      ".rate-limit-page",
      "#rate-limit-page",
      ".blocked-page"
    ];
    for (const sel of blockedSelectors) {
      if (qs(sel, doc)) return true;
    }
    const titleEl = qs("title", doc);
    if (titleEl) {
      const titleText = normalizeText(titleEl.textContent);
      if (/登录|登录豆瓣|captcha|验证码/i.test(titleText)) return true;
    }
    return false;
  }
  function parseNoteItems(doc, mode) {
    if (!doc) {
      return { items: [], status: PARSE_STATUS.STRUCTURE_MISMATCH };
    }
    if (isBlockedPage(doc)) {
      return { items: [], status: PARSE_STATUS.BLOCKED };
    }
    const items = [];
    const seen = /* @__PURE__ */ new Set();
    const containers = qsa(
      '.note-container[id^="note-"], .note-item, .note-list-item, article.note, .notes-list .item',
      doc
    );
    if (containers.length === 0) {
      return { items: [], status: PARSE_STATUS.STRUCTURE_MISMATCH };
    }
    for (const node of containers) {
      let noteId = "";
      const containerId = node.getAttribute("id") || "";
      const idMatch = containerId.match(/^note-(\d+)$/);
      if (idMatch) {
        noteId = idMatch[1];
      } else {
        const dataId = node.getAttribute("data-id") || node.getAttribute("data-note-id") || "";
        if (/^\d+$/.test(dataId)) {
          noteId = dataId;
        }
      }
      let anchor = qs(
        ".note-header-container h3 > a, .note-header h3 > a, h3.title > a",
        node
      );
      if (!anchor) {
        anchor = qsa('a[href*="/note/"]', node).find((el) => {
          const href2 = el.getAttribute("href") || "";
          return /\/note\/\d+\/?/.test(href2);
        });
      }
      if (!anchor) continue;
      const href = anchor.getAttribute("href") || "";
      const linkMatch = href.match(/\/note\/(\d+)\/?/);
      if (linkMatch) {
        noteId = linkMatch[1];
      }
      if (!noteId || !/^\d+$/.test(noteId)) continue;
      const link = `https://www.douban.com/note/${noteId}/`;
      if (seen.has(noteId)) continue;
      seen.add(noteId);
      const title = normalizeText(anchor.textContent) || normalizeText(anchor.getAttribute("title")) || "";
      if (!title) continue;
      let markedAt = "";
      const dateEl = qs(
        ".note-header-container .pub-date, .note-date, .pub-date, .date, time",
        node
      ) || qs("time[datetime]", node);
      if (dateEl) {
        markedAt = normalizeMarkedAtText(
          dateEl.getAttribute("datetime") || dateEl.textContent || ""
        );
      }
      let summary = "";
      const introEl = qs(
        ".note-summary, .note-abstract, .summary, .abstract, .note-body, .content",
        node
      );
      if (introEl) {
        summary = normalizeText(introEl.textContent);
      }
      let genre = "";
      const tagsEl = qs(".tags, .note-tags, .tag-list", node);
      if (tagsEl) {
        genre = normalizeText(tagsEl.textContent);
      }
      items.push({
        title,
        link,
        subjectId: noteId,
        media: "note",
        mediaType: "note",
        status: "\u65E5\u8BB0",
        markedAt,
        summary,
        genre,
        cover: "",
        creators: "",
        author: "",
        fetchStatus: "pending",
        fetchError: ""
      });
    }
    if (items.length > 0) {
      return { items, status: PARSE_STATUS.OK };
    }
    return { items, status: PARSE_STATUS.EMPTY };
  }
  function parseNoteDetail(doc, item) {
    if (!doc) throw new Error("\u65E5\u8BB0\u8BE6\u60C5\u9875\u6587\u6863\u4E3A\u7A7A");
    const warnings = [];
    let title = "";
    const titleCandidates = [
      "h1.note-title",
      "h1.title",
      ".note-header-container h3 a",
      ".note-header h1",
      "h1",
      ".note-title",
      ".title"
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
    if (!title) {
      return {
        ...item,
        title: "",
        publishedAt: "",
        bodyMarkdown: "",
        bodyText: "",
        bodyHtml: "",
        images: [],
        videos: [],
        embeddedLinks: [],
        author: "",
        tags: [],
        media: "note",
        mediaType: "note",
        fetchStatus: "failed",
        fetchError: "\u65E5\u8BB0\u8BE6\u60C5\u9875\u6807\u9898\u672A\u627E\u5230\uFF1ADOM \u9009\u62E9\u5668\u5931\u6548\u6216\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4",
        parseWarnings: warnings
      };
    }
    let publishedAt = "";
    const dateCandidates = [
      ".note-header-container .pub-date",
      ".note-date",
      ".pub-date",
      ".date",
      "time[datetime]",
      "time"
    ];
    for (const sel of dateCandidates) {
      const el = qs(sel, doc);
      if (el) {
        const dt = el.getAttribute("datetime") || el.textContent || "";
        const t = normalizeText(dt);
        if (t) {
          publishedAt = t;
          break;
        }
      }
    }
    item.publishedAt = publishedAt;
    const contentEl = qs(
      "#note_full .note, .note-content, .note-body, .content, #link-report, .note-text",
      doc
    );
    let contentContainerFound = false;
    let bodyMarkdown = "";
    let bodyHtml = "";
    const images = [];
    const videos = [];
    const embeddedLinks = [];
    if (contentEl) {
      contentContainerFound = true;
      bodyHtml = withoutNonContentNodes(contentEl).innerHTML || "";
      bodyMarkdown = elementToMarkdown(withoutNonContentNodes(contentEl)) || "";
      const imgEls = qsa("img", contentEl);
      for (const img of imgEls) {
        const src = img.getAttribute("src") || img.getAttribute("data-src") || img.getAttribute("data-original") || "";
        if (src) {
          images.push({
            url: src,
            alt: img.getAttribute("alt") || ""
          });
        }
      }
      const videoEls = qsa(
        'video, iframe[src*="video"], iframe[src*="youku"], iframe[src*="bilibili"]',
        contentEl
      );
      for (const v of videoEls) {
        const src = v.getAttribute("src") || v.getAttribute("href") || "";
        if (src) videos.push({ url: src });
      }
      const embedEls = qsa(
        'a[href*="/subject/"], a[href*="/note/"]',
        contentEl
      );
      for (const e of embedEls) {
        const href = e.getAttribute("href") || "";
        const text = normalizeText(e.textContent);
        if (href && text) {
          embeddedLinks.push({ url: href, text });
        }
      }
    }
    if (!contentContainerFound) {
      return {
        ...item,
        title,
        publishedAt,
        bodyMarkdown: "",
        bodyText: "",
        bodyHtml: "",
        images: [],
        videos: [],
        embeddedLinks: [],
        author: "",
        tags: [],
        media: "note",
        mediaType: "note",
        fetchStatus: "failed",
        fetchError: "\u65E5\u8BB0\u6B63\u6587\u5BB9\u5668\u672A\u627E\u5230\uFF1ADOM \u9009\u62E9\u5668\u5931\u6548\u3001\u767B\u5F55\u9875\u3001\u9A8C\u8BC1\u7801\u9875\u6216\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4",
        parseWarnings: warnings
      };
    }
    let author = "";
    const authorEl = qs('.note-author a, .author a, .note-info a, [rel="author"]', doc);
    if (authorEl) {
      author = normalizeText(authorEl.textContent);
    }
    let tags = [];
    const tagsEl = qs(".tags, .note-tags, .tag-list", doc);
    if (tagsEl) {
      const tagText = normalizeText(tagsEl.textContent);
      if (tagText) {
        tags = tagText.split(/[\s,，、]+/).filter(Boolean);
      }
    }
    const bodyText = bodyMarkdown.replace(/!\[.*?\]\(.*?\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/#{1,6}\s/g, "").replace(/\*\*|__|\*|~~/g, "").replace(/^\s*[-*+]\s/mg, "").replace(/^\s*\d+\.\s/mg, "").replace(/^\s*>\s/mg, "").replace(/\n{3,}/g, "\n\n").trim();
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
      mediaType: "note",
      // 容器存在且标题存在 = 合法（空正文也是合法的）
      fetchStatus: "completed",
      fetchError: "",
      parseWarnings: warnings
    };
  }
  function isBlockedResponse(doc) {
    if (!doc) return true;
    const title = normalizeText(
      qs("title", doc)?.textContent || qs("h1", doc)?.textContent || ""
    );
    const gate = qs(
      'input[name="captcha-solution"], input[name="captcha"], #captcha_image, form[action*="/passport/login"], .account-form',
      doc
    ) || /^(?:安全验证|登录豆瓣|豆瓣登录|异常请求|访问过于频繁)|检测到有异常请求|机器人验证|访问受限/.test(
      title
    );
    return Boolean(gate);
  }

  // src/fetch-status.mjs
  var FETCH_STATUSES = Object.freeze(["pending", "running", "completed", "failed", "skipped"]);
  var FETCH_STATUS_MEANING = Object.freeze({
    pending: "\u5DF2\u767B\u8BB0\uFF0C\u5C1A\u672A\u53D1\u8D77\u8BE6\u60C5\u9875\u8BF7\u6C42\uFF08\u6392\u961F\u4E2D\u6216\u672C\u8F6E\u672A\u5F00\u59CB\uFF09",
    running: "\u8BE6\u60C5\u9875\u8BF7\u6C42\u5DF2\u53D1\u51FA\u4F46\u672C\u8F6E\u672A\u7ED3\u675F\uFF08\u5237\u65B0/\u5173\u95ED\u540E\u89C6\u4E3A\u672A\u5B8C\u6210\uFF0C\u7EED\u6293\u4F1A\u91CD\u6765\uFF09",
    completed: "\u8BE6\u60C5\u9875\u5DF2\u6293\u53D6\u4E14\u89E3\u6790\u6210\u529F\uFF0C\u5143\u6570\u636E\u53EF\u4FE1",
    failed: "\u8BE6\u60C5\u9875\u6293\u53D6\u6216\u89E3\u6790\u5931\u8D25\uFF0C\u539F\u56E0\u89C1\u300C\u6293\u53D6\u9519\u8BEF\u300D\u5217\uFF1B\u7EDD\u4E0D\u7528\u7A7A\u503C\u5192\u5145\u6210\u529F",
    skipped: "\u672C\u8F6E\u6309\u7528\u6237\u9009\u62E9\u53EA\u5907\u4EFD\u5217\u8868\u9875\uFF0C\u672A\u53D1\u8D77\u8BE6\u60C5\u9875\u8BF7\u6C42\uFF1B\u5143\u6570\u636E\u4E3A\u7A7A\u662F\u9884\u671F\uFF0C\u4E0D\u662F\u6545\u969C"
  });
  var FETCH_STATUS_LABELS = Object.freeze({
    pending: "\u5F85\u8865\u6293\u8BE6\u60C5",
    running: "\u8865\u6293\u4E2D",
    completed: "\u5DF2\u8865\u8BE6\u60C5",
    failed: "\u8865\u6293\u5931\u8D25",
    skipped: "\u4EC5\u5217\u8868\u9875\uFF08\u672A\u8865\u8BE6\u60C5\uFF09"
  });
  var FETCH_STATUS_RANK2 = Object.freeze({
    unknown: -1,
    running: 0,
    pending: 0,
    skipped: 1,
    failed: 2,
    completed: 3
  });
  function normalizeFetchStatus(value) {
    const v = String(value || "").trim().toLowerCase();
    return FETCH_STATUSES.includes(v) ? v : "pending";
  }
  function fetchStatusLabel(value) {
    return FETCH_STATUS_LABELS[normalizeFetchStatus(value)];
  }
  function fetchStatusRank(value) {
    const v = normalizeFetchStatus(value);
    return FETCH_STATUS_RANK2[v] ?? -1;
  }
  function isDetailFetched(item) {
    return normalizeFetchStatus(item && item.fetchStatus) === "completed";
  }
  function isDetailEnrichable(item) {
    const media = String(item && (item.media || item.mediaType) || "").toLowerCase();
    return media !== "note" && media !== "broadcast";
  }
  function markEnrichmentSkipped(items, reason = "enrich_off") {
    let changed = 0;
    for (const item of items || []) {
      if (!item || !isDetailEnrichable(item)) continue;
      const status = normalizeFetchStatus(item.fetchStatus);
      if (status === "completed" || status === "failed") continue;
      item.fetchStatus = "skipped";
      item.fetchSkipReason = reason;
      changed += 1;
    }
    return changed;
  }
  function markEnrichmentRunning(item) {
    if (!item || !isDetailEnrichable(item)) return false;
    if (isDetailFetched(item)) return false;
    item.fetchStatus = "running";
    return true;
  }
  function summarizeDetailStatuses(items) {
    return summarizeFetchStatuses((items || []).filter(isDetailEnrichable));
  }
  var PERMANENT_VISIBILITIES = Object.freeze(["deleted", "empty", "unavailable"]);
  var PERMANENT_ERROR_PATTERN = /(已删除|已被删除|已被作者删除|不可见|仅作者|仅.*可见|没有可提取的内容|无权访问|需要登录才能查看|原帖不存)/;
  function classifyFetchFailure(item) {
    if (!item) return "";
    if (normalizeFetchStatus(item.fetchStatus) !== "failed") return "";
    if (item.fetchFailureKind === "permanent" || item.fetchFailureKind === "retryable") return item.fetchFailureKind;
    const visibility = String(item.visibility || "").trim().toLowerCase();
    if (PERMANENT_VISIBILITIES.includes(visibility)) return "permanent";
    return PERMANENT_ERROR_PATTERN.test(String(item.fetchError || "")) ? "permanent" : "retryable";
  }
  function summarizeFetchStatuses(items) {
    const counts = { pending: 0, running: 0, completed: 0, failed: 0, skipped: 0, unknown: 0 };
    const reasons = /* @__PURE__ */ new Map();
    const failureKinds = { permanent: 0, retryable: 0 };
    let total = 0;
    for (const item of items || []) {
      if (!item) continue;
      total += 1;
      const raw = String(item.fetchStatus || "").trim().toLowerCase();
      const key = FETCH_STATUSES.includes(raw) ? raw : "unknown";
      counts[key] += 1;
      if (key === "failed") {
        const reason = String(item.fetchError || "\u672A\u8BB0\u5F55\u539F\u56E0").replace(/\s+/g, " ").slice(0, 120);
        reasons.set(reason, (reasons.get(reason) || 0) + 1);
        const kind = classifyFetchFailure(item);
        if (kind) failureKinds[kind] += 1;
      }
    }
    const attempted = counts.completed + counts.failed + counts.running;
    return {
      counts,
      total,
      attempted,
      // 成功率只对"真的发过请求"的条目算；把没抓的算进分母等于自证失败
      successRate: attempted ? counts.completed / attempted : null,
      listOnly: counts.skipped,
      topReasons: [...reasons.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8),
      // 失败里"重抓能补回来"与"重抓也没用"各多少条；没有失败时都是 0
      failureKinds,
      // 不变量：分桶之和必须等于总数（测试会钉住，任何漏桶的改动都会变红）
      balanced: counts.pending + counts.running + counts.completed + counts.failed + counts.skipped + counts.unknown === total
    };
  }
  function fetchStatusNote(summary) {
    if (!summary) return "";
    const parts = [];
    if (summary.listOnly) {
      parts.push(
        `${summary.listOnly} \u4E2A\u6761\u76EE\u7684\u5143\u6570\u636E\u4E3A\u7A7A\uFF0C\u662F\u56E0\u4E3A\u672C\u8F6E\u53EA\u5907\u4EFD\u4E86\u5217\u8868\u9875\uFF08\u672A\u53D1\u8D77\u8BE6\u60C5\u9875\u8BF7\u6C42\uFF09\uFF0C\u4E0D\u662F\u6293\u53D6\u5931\u8D25\u3002\u518D\u8DD1\u4E00\u6B21\u5E76\u52FE\u9009\u300C\u8865\u5168\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\u300D\u5373\u53EF\u589E\u91CF\u8865\u9F50\uFF0C\u5DF2\u8865\u8FC7\u7684\u6761\u76EE\u4E0D\u4F1A\u91CD\u6293\u3002`
      );
    }
    if (summary.counts.failed) {
      const kinds = summary.failureKinds || null;
      const permanent = kinds ? kinds.permanent : 0;
      const retryable = kinds ? kinds.retryable : 0;
      if (permanent && permanent === summary.counts.failed) {
        parts.push(
          `${summary.counts.failed} \u4E2A\u6761\u76EE\u6293\u4E0D\u5230\u5185\u5BB9\uFF0C\u662F\u539F\u5E16\u5DF2\u88AB\u5220\u9664 / \u4EC5\u4F5C\u8005\u672C\u4EBA\u53EF\u89C1 / \u9875\u9762\u672C\u8EAB\u5C31\u662F\u7A7A\u58F3\uFF08\u89C1\u300C\u6293\u53D6\u9519\u8BEF\u300D\u5217\u4E0E\u300C\u53EF\u89C1\u6027\u300D\u5217\uFF09\uFF0C\u91CD\u6293\u4E0D\u4F1A\u5E26\u56DE\u5185\u5BB9\uFF0C\u4E0D\u5FC5\u4E3A\u6B64\u91CD\u8DD1\u3002`
        );
      } else if (permanent && retryable) {
        parts.push(
          `${summary.counts.failed} \u4E2A\u6761\u76EE\u6293\u53D6\u5931\u8D25\uFF1A\u5176\u4E2D ${permanent} \u6761\u662F\u539F\u5E16\u5DF2\u5220\u9664\u6216\u4EC5\u6743\u9650\u53EF\u89C1\uFF08\u91CD\u6293\u4E5F\u6CA1\u7528\uFF09\uFF0C${retryable} \u6761\u53EF\u4EE5\u91CD\u65B0\u8FD0\u884C\u8865\u6293\u3002`
        );
      } else {
        parts.push(
          `${summary.counts.failed} \u4E2A\u6761\u76EE\u7684\u8BE6\u60C5\u9875\u6293\u53D6\u5931\u8D25\uFF08\u539F\u56E0\u89C1\u300C\u6293\u53D6\u9519\u8BEF\u300D\u5217\uFF09\uFF0C\u91CD\u65B0\u8FD0\u884C\u53EA\u8865\u8FD9\u4E9B\u6761\u76EE\u3002`
        );
      }
    }
    if (summary.counts.pending || summary.counts.running) {
      parts.push(
        `${summary.counts.pending + summary.counts.running} \u4E2A\u6761\u76EE\u8FD8\u6CA1\u6293\u5B8C\uFF08\u6392\u961F\u4E2D\u6216\u88AB\u4E2D\u65AD\uFF09\uFF0C\u4E0B\u6B21\u8FD0\u884C\u4F1A\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002`
      );
    }
    return parts.join(" ");
  }
  function formatFetchSummary(summary) {
    if (!summary) return "";
    const c = summary.counts;
    const rate = summary.successRate === null ? "\u2014" : `${Math.round(summary.successRate * 100)}%`;
    return `\u5DF2\u8865\u8BE6\u60C5 ${c.completed} / \u8865\u6293\u5931\u8D25 ${c.failed} / \u4EC5\u5217\u8868\u9875 ${c.skipped} / \u5F85\u8865\u6293 ${c.pending + c.running}\uFF08\u53D1\u8FC7\u8BF7\u6C42\u7684\u6761\u76EE\u6210\u529F\u7387 ${rate}\uFF0C\u5171 ${summary.total} \u6761\uFF09`;
  }

  // src/collection-status.mjs
  var STATUS_CODES = Object.freeze(["wish", "do", "collect"]);
  var STATUS_MEDIA = Object.freeze(["book", "movie", "music"]);
  var MEDIA_STATUSES = Object.freeze({
    book: Object.freeze([
      Object.freeze({ code: "wish", label: "\u60F3\u8BFB", path: "wish", legacy: ["mark", "want", "to-read", "\u60F3\u8AAD"] }),
      Object.freeze({ code: "do", label: "\u5728\u8BFB", path: "do", legacy: ["reading", "\u5728\u8BFB\u4E2D", "\u6B63\u5728\u8BFB"] }),
      Object.freeze({ code: "collect", label: "\u8BFB\u8FC7", path: "collect", legacy: ["finished", "\u8BFB\u8FC7\u4E86", "\u5DF2\u8BFB"] })
    ]),
    movie: Object.freeze([
      Object.freeze({ code: "wish", label: "\u60F3\u770B", path: "wish", legacy: ["mark", "want", "\u60F3\u770B\u7684"] }),
      Object.freeze({ code: "do", label: "\u5728\u770B", path: "do", legacy: ["watching", "\u6B63\u5728\u770B", "\u5728\u770B\u4E2D"] }),
      Object.freeze({ code: "collect", label: "\u770B\u8FC7", path: "collect", legacy: ["finished", "\u770B\u8FC7\u4E86", "\u5DF2\u770B"] })
    ]),
    music: Object.freeze([
      Object.freeze({ code: "wish", label: "\u60F3\u542C", path: "wish", legacy: ["mark", "want", "\u60F3\u542C\u7684"] }),
      Object.freeze({ code: "do", label: "\u5728\u542C", path: "do", legacy: ["listening", "\u6B63\u5728\u542C", "\u5728\u542C\u4E2D"] }),
      Object.freeze({ code: "collect", label: "\u542C\u8FC7", path: "collect", legacy: ["finished", "\u542C\u8FC7\u4E86", "\u5DF2\u542C"] })
    ])
  });
  var STATUS_MEDIA_LABEL = Object.freeze({ book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" });
  var SPECIAL_STATUS_LABELS = Object.freeze({ \u8C46\u5217: "doulist" });
  function isStatusMedia(media) {
    return Object.prototype.hasOwnProperty.call(MEDIA_STATUSES, String(media || "").toLowerCase());
  }
  function statusesOf(media) {
    return MEDIA_STATUSES[String(media || "").toLowerCase()] || [];
  }
  function statusCodesOf(media) {
    return statusesOf(media).map((s) => s.code);
  }
  function statusLabelsOf(media) {
    return statusesOf(media).map((s) => s.label);
  }
  function labelForCode(media, code) {
    const hit = statusesOf(media).find((s) => s.code === code);
    return hit ? hit.label : "";
  }
  function codeForLabel(media, raw) {
    const value = String(raw || "").trim();
    if (!value) return "";
    const list = statusesOf(media);
    const exact = list.find((s) => s.label === value);
    if (exact) return exact.code;
    const alias = list.find((s) => (s.legacy || []).includes(value) || s.code === value);
    if (alias) return alias.code;
    const folded = value.toLowerCase();
    const byCode = list.find((s) => s.code === folded);
    return byCode ? byCode.code : "";
  }
  function normalizeCollectionStatus(media, raw) {
    const m = String(media || "").toLowerCase();
    const value = String(raw === void 0 || raw === null ? "" : raw).trim();
    const base = { media: m, code: "", label: "", known: false, raw: value, reason: "" };
    if (!isStatusMedia(m)) {
      return { ...base, reason: SPECIAL_STATUS_LABELS[value] ? "not-media-media-status" : "media-without-status" };
    }
    if (!value) return { ...base, reason: "empty-status" };
    if (SPECIAL_STATUS_LABELS[value]) return { ...base, reason: "doulist-status" };
    const code = codeForLabel(m, value);
    if (code) {
      return { ...base, code, label: labelForCode(m, code), known: true, reason: "" };
    }
    const other = STATUS_MEDIA.filter((x) => x !== m).find((x) => codeForLabel(x, value));
    return { ...base, reason: other ? `status-belongs-to-${other}` : "unrecognized-status" };
  }
  function statusTaskKey(media, code) {
    return `${media}-${code}`;
  }
  function resolveStatusSelection(media, selection) {
    const m = String(media || "").toLowerCase();
    const all = statusCodesOf(m);
    const unknown = [];
    let codes = [];
    if (selection === "all" || selection === null || selection === void 0 || selection === "") {
      codes = [...all];
    } else if (Array.isArray(selection)) {
      for (const v of selection) {
        const code = codeForLabel(m, v);
        if (code) codes.push(code);
        else if (String(v).trim()) unknown.push(String(v));
      }
    } else if (typeof selection === "object") {
      for (const [k, on] of Object.entries(selection)) {
        if (!on) continue;
        const code = codeForLabel(m, k);
        if (code) codes.push(code);
        else unknown.push(String(k));
      }
    } else {
      const code = codeForLabel(m, selection);
      if (code) codes.push(code);
      else unknown.push(String(selection));
    }
    const ordered = all.filter((c) => codes.includes(c));
    return { codes: [...new Set(ordered)], labels: ordered.map((c) => labelForCode(m, c)), unknown };
  }
  function itemMatchesStatusSelection(item, selectionByMedia) {
    const media = String(item && (item.media || item.mediaType) || "").toLowerCase();
    if (!isStatusMedia(media)) return { keep: true, note: "" };
    const selection = selectionByMedia && selectionByMedia[media];
    if (!selection || !selection.codes || !selection.codes.length) return { keep: true, note: "" };
    const norm = normalizeCollectionStatus(media, item.status);
    if (!norm.known) {
      return { keep: true, note: norm.reason ? `${media}:${norm.raw || "(\u7A7A)"}:${norm.reason}` : "" };
    }
    return { keep: selection.codes.includes(norm.code), note: "" };
  }
  function describeStatusDistribution(items) {
    const out = {};
    const unknown = [];
    for (const item of items || []) {
      const media = String(item && (item.media || item.mediaType) || "").toLowerCase();
      if (!isStatusMedia(media)) continue;
      const norm = normalizeCollectionStatus(media, item.status);
      const bucket = norm.known ? norm.code : "(\u65E0\u6CD5\u8BC6\u522B)";
      if (!norm.known) unknown.push({ media, raw: norm.raw, reason: norm.reason, subjectId: String(item && item.subjectId || "") });
      out[media] = out[media] || {};
      out[media][bucket] = (out[media][bucket] || 0) + 1;
    }
    return { distribution: out, unknown };
  }
  function filterItemsByCollectionStatus(items, statusesByMedia) {
    const list = Array.isArray(items) ? items : [];
    const selection = {};
    const unknown = [];
    let applied = false;
    for (const media of STATUS_MEDIA) {
      if (!statusesByMedia || !(media in statusesByMedia)) continue;
      const picked = resolveStatusSelection(media, statusesByMedia[media]);
      selection[media] = picked;
      for (const raw of picked.unknown) unknown.push({ media, raw });
      if (picked.codes.length) applied = true;
    }
    const byMedia = {};
    const kept = [];
    const itemStatusUnknown = [];
    for (const item of list) {
      const media = String(item && (item.media || item.mediaType) || "").toLowerCase();
      const bucket = byMedia[media] = byMedia[media] || { total: 0, kept: 0, dropped: 0, byStatus: {} };
      bucket.total += 1;
      const norm = normalizeCollectionStatus(media, item && item.status);
      const slot = norm.known ? norm.code : "(\u65E0\u6CD5\u8BC6\u522B)";
      if (!norm.known && norm.raw) {
        itemStatusUnknown.push({ media, raw: norm.raw, reason: norm.reason, subjectId: String(item && item.subjectId || "") });
      }
      bucket.byStatus[slot] = (bucket.byStatus[slot] || 0) + 1;
      if (!isStatusMedia(media)) {
        kept.push(item);
        bucket.kept += 1;
        continue;
      }
      const verdict = itemMatchesStatusSelection(item, selection);
      if (verdict.keep) {
        kept.push(item);
        bucket.kept += 1;
      } else {
        bucket.dropped += 1;
      }
    }
    const droppedCount = list.length - kept.length;
    for (const u of itemStatusUnknown) {
      if (!unknown.some((x) => x.media === u.media && x.raw === u.raw)) unknown.push(u);
    }
    return { items: kept, keptCount: kept.length, droppedCount, unknown, itemStatusUnknown, byMedia, applied };
  }
  function describeStatusFilter(selection, stats) {
    const parts = [];
    for (const media of STATUS_MEDIA) {
      const raw = selection && selection[media];
      if (raw === void 0 || raw === null) continue;
      const picked = Array.isArray(raw) || typeof raw === "string" ? resolveStatusSelection(media, raw) : raw;
      const labels = picked.labels && picked.labels.length ? picked.labels : (picked.codes || []).map((code) => labelForCode(media, code) || code).filter(Boolean);
      const nothingDropped = !stats || !(Number(stats.droppedCount ?? stats.dropped) > 0);
      if (!labels.length) parts.push(`${STATUS_MEDIA_LABEL[media] || media}\uFF1A\u672A\u9009\uFF08\u8BE5\u7C7B\u4E0D\u7B5B\uFF09`);
      else if (labels.length >= statusCodesOf(media).length && nothingDropped) continue;
      else parts.push(`${STATUS_MEDIA_LABEL[media] || media}\uFF1A${labels.join("+")}`);
    }
    if (!parts.length) return "\u672A\u6309\u6536\u85CF\u72B6\u6001\u7B5B\u9009\uFF08\u5168\u90E8\u5BFC\u51FA\uFF09";
    const kept = stats ? stats.keptCount !== void 0 ? stats.keptCount : stats.kept : "?";
    const droppedCount = stats ? stats.droppedCount !== void 0 ? stats.droppedCount : stats.dropped : 0;
    const dropped = droppedCount ? `\uFF0C\u7B5B\u6389 ${droppedCount} \u6761` : "";
    return `\u6309\u6536\u85CF\u72B6\u6001\u7B5B\u9009 ${parts.join(" / ")}\uFF0C\u4FDD\u7559 ${kept} \u6761${dropped}`;
  }

  // src/dedupe.mjs
  function buildStatusRank() {
    const out = {};
    for (const media of ["book", "movie", "music"]) {
      const table = {};
      statusesOf(media).forEach((s, i) => {
        table[s.label] = i + 1;
      });
      out[media] = Object.freeze(table);
    }
    return Object.freeze(out);
  }
  var STATUS_RANK = buildStatusRank();
  function isStatusValidForMedia(media, status) {
    const table = STATUS_RANK[String(media || "").toLowerCase()];
    const value = String(status || "").trim();
    if (!value) return true;
    if (!table) return true;
    return statusRank(media, value) > 0;
  }
  function statusRank(media, status) {
    const m = String(media || "").toLowerCase();
    const table = STATUS_RANK[m];
    const value = String(status || "").trim();
    if (!table) return -1;
    if (Object.prototype.hasOwnProperty.call(table, value)) return table[value];
    const norm = normalizeCollectionStatus(m, value);
    if (!norm.known) return -1;
    return Object.prototype.hasOwnProperty.call(table, norm.label) ? table[norm.label] : -1;
  }
  function subjectIdFromLink(link) {
    const raw = String(link || "").trim();
    if (!raw) return "";
    const m = raw.match(/\/(?:subject|movie|music|book)\/(\d{5,})(?=[/?#]|$)/);
    return m ? m[1] : "";
  }
  function normalizeSubjectLink(link) {
    const raw = String(link || "").trim();
    if (!raw) return "";
    return raw.split("#")[0].split("?")[0].replace(/\/+$/, "");
  }
  function dedupeKey(item) {
    if (!item) return "";
    const media = String(resolveItemMediaType(item) || "").toLowerCase();
    const id = String(item.subjectId || subjectIdFromLink(item.link) || "").trim();
    if (id) return `${media}#id:${id}`;
    const link = normalizeSubjectLink(item.link);
    if (link) return `${media}#url:${link}`;
    return "";
  }
  function normalizeTitle(title) {
    return String(title || "").trim().toLowerCase().replace(/[《》【】\[\]()（）"'’‘“”，,。．·、!！?？:：;;\s\-—_~]/g, "");
  }
  var USER_DATA_FIELDS = Object.freeze(["myRating", "comment", "markedAt", "tags", "labels", "privateNote", "status", "statusHistory"]);
  var IDENTITY_FIELDS = Object.freeze([
    "subjectId",
    "title",
    "originalTitle",
    "link",
    "isbn",
    "identifier",
    "publisherOrStudio",
    "binding",
    "edition",
    "year",
    "dateText",
    "medium",
    "discCount",
    "media"
  ]);
  var DESCRIPTIVE_FIELDS = Object.freeze([
    "creators",
    "author",
    "director",
    "writers",
    "casts",
    "artist",
    "album",
    "label",
    "countryOrRegion",
    "doubanRating",
    "ratingCount",
    "price",
    "pages",
    "series",
    "subtitle",
    "genre",
    "summary",
    "intro",
    "cover",
    "language",
    "imdb",
    "awards",
    "trackList",
    "rawInfo",
    "fetchError"
  ]);
  var VERSION_FIELDS = Object.freeze({
    book: Object.freeze(["subjectId", "isbn", "publisherOrStudio", "year", "dateText", "edition", "binding", "author", "creators", "originalTitle"]),
    movie: Object.freeze(["subjectId", "originalTitle", "title", "director", "year", "dateText", "countryOrRegion"]),
    music: Object.freeze(["subjectId", "artist", "creators", "album", "title", "year", "dateText", "label", "publisherOrStudio", "medium", "discCount"])
  });
  function versionKey(item) {
    const media = String(resolveItemMediaType(item) || "").toLowerCase();
    const fields = VERSION_FIELDS[media] || [];
    const parts = [];
    for (const field of fields) {
      const raw = item && item[field];
      const value = Array.isArray(raw) ? raw.join("|") : String(raw === void 0 || raw === null ? "" : raw).trim();
      if (value) parts.push(`${field}=${value.slice(0, 80)}`);
    }
    return parts.join(";");
  }
  function versionConflict(a, b) {
    const media = String(resolveItemMediaType(a) || resolveItemMediaType(b) || "").toLowerCase();
    const out = [];
    for (const field of VERSION_FIELDS[media] || []) {
      if (field === "subjectId") continue;
      const x = String(a && a[field] || "").trim();
      const y = String(b && b[field] || "").trim();
      if (x && y && x !== y && !isVersionFieldCompatible(field, x, y)) out.push({ field, values: [x.slice(0, 80), y.slice(0, 80)] });
    }
    return out;
  }
  function isVersionFieldCompatible(field, a, b) {
    if (field === "year" || field === "dateText") {
      const ya = String(a).match(/\d{4}/);
      const yb = String(b).match(/\d{4}/);
      return !!(ya && yb && ya[0] === yb[0]);
    }
    return false;
  }
  function isEmpty(value) {
    return value === void 0 || value === null || String(value).trim() === "";
  }
  function canMergeById(a, b) {
    const idA = String(a && a.subjectId || "").trim();
    const idB = String(b && b.subjectId || "").trim();
    if (idA && idB) return idA === idB ? { ok: true } : { ok: false, reason: "different-subject-id", values: [idA, idB] };
    const linkA = normalizeSubjectLink(a && a.link || "");
    const linkB = normalizeSubjectLink(b && b.link || "");
    if (linkA && linkB) return linkA === linkB ? { ok: true } : { ok: false, reason: "different-link", values: [linkA, linkB] };
    if (!idA && !linkA) return { ok: false, reason: "missing-key-left" };
    if (!idB && !linkB) return { ok: false, reason: "missing-key-right" };
    return { ok: true };
  }
  function stampOf(item) {
    return Date.parse(String(item && (item.updatedAt || item.timestamp || item.markedAt) || "")) || 0;
  }
  function metadataTrust(existing, incoming) {
    const rankA = fetchStatusRank(existing && existing.fetchStatus);
    const rankB = fetchStatusRank(incoming && incoming.fetchStatus);
    if (rankA !== rankB) return rankB > rankA ? 1 : -1;
    const tA = stampOf(existing);
    const tB = stampOf(incoming);
    if (tA !== tB) return tB > tA ? 1 : -1;
    return 0;
  }
  function mergeSameIdItem(existing, incoming) {
    const guard = canMergeById(existing, incoming);
    if (!guard.ok) {
      return {
        item: existing,
        rejected: true,
        conflicts: [
          {
            kind: "merge-rejected",
            media: String(resolveItemMediaType(existing) || resolveItemMediaType(incoming) || "").toLowerCase(),
            subjectId: existing.subjectId || incoming.subjectId || "",
            title: existing.title || incoming.title || "",
            values: [existing.subjectId || existing.link || "(\u65E0ID)", incoming.subjectId || incoming.link || "(\u65E0ID)"],
            decision: "kept-separate",
            rule: guard.reason
          }
        ]
      };
    }
    const media = String(resolveItemMediaType(existing) || resolveItemMediaType(incoming) || "").toLowerCase();
    const conflicts = [];
    const keepRank = fetchStatusRank(existing.fetchStatus);
    const inRank = fetchStatusRank(incoming.fetchStatus);
    const winner = inRank > keepRank ? incoming : existing;
    const loser = winner === incoming ? existing : incoming;
    const trust = metadataTrust(existing, incoming);
    const merged = { ...loser, ...pruneEmpty(winner) };
    merged.media = media || merged.media;
    for (const violation of versionConflict(existing, incoming)) {
      conflicts.push({
        kind: "version",
        media,
        subjectId: merged.subjectId || "",
        title: merged.title || "",
        values: violation.values,
        decision: String(existing[violation.field] ?? incoming[violation.field] ?? ""),
        rule: "identity-keep-existing-needs-review",
        field: violation.field
      });
    }
    merged.fetchStatus = normalizeFetchStatus(winner.fetchStatus);
    if (merged.fetchStatus === "completed") {
      merged.fetchError = "";
    } else {
      merged.fetchError = winner.fetchError || loser.fetchError || merged.fetchError || "";
    }
    merged.fetchAttempts = Math.max(Number(existing.fetchAttempts) || 0, Number(incoming.fetchAttempts) || 0);
    const rankA = statusRank(media, existing.status);
    const rankB = statusRank(media, incoming.status);
    const normA = normalizeCollectionStatus(media, existing.status);
    const normB = normalizeCollectionStatus(media, incoming.status);
    if (!normA.known && String(existing.status || "").trim()) {
      conflicts.push({ kind: "status-unknown", media, subjectId: existing.subjectId || "", title: existing.title || "", values: [existing.status, ""], decision: existing.status, rule: "keep-as-is-unrecognized" });
    }
    if (!normB.known && String(incoming.status || "").trim()) {
      conflicts.push({ kind: "status-unknown", media, subjectId: incoming.subjectId || "", title: incoming.title || "", values: ["", incoming.status], decision: incoming.status, rule: "keep-as-is-unrecognized" });
    }
    if (rankA >= 0 && rankB >= 0 && existing.status !== incoming.status) {
      merged.status = rankB > rankA ? incoming.status : existing.status;
      conflicts.push({
        kind: "status",
        media,
        subjectId: existing.subjectId || incoming.subjectId || "",
        title: existing.title || incoming.title || "",
        values: [existing.status, incoming.status],
        decision: merged.status,
        rule: "terminal-status-wins"
      });
    } else if (rankB > rankA && !isEmpty(incoming.status)) {
      merged.status = incoming.status;
    } else if (isEmpty(merged.status)) {
      merged.status = existing.status || incoming.status || "";
    }
    let history = [];
    for (const h of [...asArray(existing.statusHistory), ...asArray(incoming.statusHistory)]) {
      if (h && h.status && !history.some((x) => x.status === h.status)) history.push(h);
    }
    history = history.sort((x, y) => (stampFromString(x.seenAt) || 0) - (stampFromString(y.seenAt) || 0));
    for (const st of [existing.status, incoming.status]) {
      if (String(st || "").trim() && !history.some((h) => h.status === st)) history.push({ status: st, seenAt: existing.markedAt || incoming.markedAt || "" });
    }
    if (history.length) merged.statusHistory = history;
    for (const field of USER_DATA_FIELDS) {
      if (field === "status" || field === "statusHistory") continue;
      const a = existing[field];
      const b = incoming[field];
      if (isEmpty(a) && !isEmpty(b)) {
        merged[field] = b;
        continue;
      }
      if (!isEmpty(a) && isEmpty(b)) {
        merged[field] = a;
        continue;
      }
      if (isEmpty(a) && isEmpty(b)) continue;
      if (sameValue(a, b)) {
        merged[field] = a;
        continue;
      }
      if (field === "markedAt") {
        const ta = Date.parse(String(a)) || Infinity;
        const tb = Date.parse(String(b)) || Infinity;
        merged[field] = tb < ta ? b : a;
        conflicts.push({
          kind: "markedAt",
          media,
          subjectId: merged.subjectId || "",
          title: merged.title || "",
          values: [a, b],
          decision: merged[field],
          rule: "earliest-mark-wins"
        });
        continue;
      }
      merged[field] = a;
      conflicts.push({
        kind: field,
        media,
        subjectId: merged.subjectId || "",
        title: merged.title || "",
        values: [a, b],
        decision: a,
        rule: "user-data-keep-existing-needs-review"
      });
    }
    for (const field of IDENTITY_FIELDS) {
      const a = existing[field];
      const b = incoming[field];
      if (isEmpty(a) && !isEmpty(b)) {
        merged[field] = b;
        conflicts.push({ kind: "identity", field, media, subjectId: merged.subjectId || "", title: merged.title || "", values: ["", b], decision: b, rule: "fill-empty" });
        continue;
      }
      if (!isEmpty(a)) merged[field] = a;
      if (isEmpty(merged[field])) merged[field] = winner[field] ?? "";
    }
    for (const field of DESCRIPTIVE_FIELDS) {
      if (field === "fetchError") continue;
      const a = existing[field];
      const b = incoming[field];
      if (isEmpty(a) && !isEmpty(b)) {
        merged[field] = b;
        continue;
      }
      if (!isEmpty(a) && isEmpty(b)) {
        merged[field] = a;
        continue;
      }
      if (isEmpty(a) && isEmpty(b)) continue;
      if (sameValue(a, b)) {
        merged[field] = a;
        continue;
      }
      if (trust > 0) {
        merged[field] = b;
        conflicts.push({ kind: "metadata", field, media, subjectId: merged.subjectId || "", title: merged.title || "", values: [a, b], decision: b, rule: "fresher-more-credible-wins" });
      } else if (trust < 0) {
        merged[field] = a;
        conflicts.push({ kind: "metadata", field, media, subjectId: merged.subjectId || "", title: merged.title || "", values: [a, b], decision: a, rule: "fresher-more-credible-wins" });
      } else {
        merged[field] = a;
        conflicts.push({ kind: "metadata", field, media, subjectId: merged.subjectId || "", title: merged.title || "", values: [a, b], decision: a, rule: "equal-credibility-keep-existing-needs-review" });
      }
    }
    if (isEmpty(merged.cover)) merged.cover = existing.cover || incoming.cover || "";
    if (isEmpty(merged.link)) merged.link = existing.link || incoming.link || "";
    if (merged.link) merged.link = String(merged.link).split("#")[0];
    if (isEmpty(merged.title)) merged.title = existing.title || incoming.title || "";
    const sources = [
      ...asArray(existing.dedupeMergedFrom),
      ...asArray(incoming.dedupeMergedFrom),
      existing.source,
      incoming.source
    ].filter(Boolean);
    merged.dedupeMergedFrom = [...new Set(sources)];
    return { item: merged, conflicts, rejected: false };
  }
  function stampFromString(value) {
    return Date.parse(String(value || "")) || 0;
  }
  function sameValue(a, b) {
    if (Array.isArray(a) || Array.isArray(b)) {
      return asArray(a).map(String).join("|") === asArray(b).map(String).join("|");
    }
    if (a && typeof a === "object") return JSON.stringify(a) === JSON.stringify(b);
    return String(a).trim() === String(b).trim();
  }
  function asArray(v) {
    return Array.isArray(v) ? v : v ? [v] : [];
  }
  function pruneEmpty(obj) {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) if (!isEmpty(v)) out[k] = v;
    return out;
  }
  function dedupeItems(items) {
    const byKey = /* @__PURE__ */ new Map();
    const anon = [];
    const conflicts = [];
    const mergeTally = /* @__PURE__ */ new Map();
    let mergedCount = 0;
    for (const raw of items || []) {
      if (!raw) continue;
      const item = { ...raw };
      if (!item.subjectId && item.link) {
        const id = subjectIdFromLink(item.link);
        if (id) item.subjectId = id;
      }
      const key = dedupeKey(item);
      if (!key) {
        anon.push(item);
        continue;
      }
      if (!byKey.has(key)) {
        byKey.set(key, item);
        continue;
      }
      const prev = byKey.get(key);
      const { item: merged, conflicts: c } = mergeSameIdItem(prev, item);
      byKey.set(key, merged);
      conflicts.push(...c);
      mergedCount += 1;
      const tally = mergeTally.get(key) || { count: 1, media: "", title: "", subjectId: "", statuses: [], sources: [] };
      tally.count += 1;
      tally.media = merged.media || tally.media;
      tally.title = merged.title || tally.title;
      tally.subjectId = merged.subjectId || tally.subjectId;
      tally.statuses.push(prev.status, item.status);
      tally.sources.push(...merged.dedupeMergedFrom || []);
      tally.versionKey = versionKey(merged);
      mergeTally.set(key, tally);
    }
    const kept = [...byKey.values(), ...anon];
    const titleGroups = /* @__PURE__ */ new Map();
    for (const item of kept) {
      const t = normalizeTitle(item.title);
      if (!t) continue;
      const media = String(resolveItemMediaType(item) || "").toLowerCase();
      const gk = `${media}|${t}`;
      if (!titleGroups.has(gk)) titleGroups.set(gk, []);
      titleGroups.get(gk).push(item);
    }
    const sameTitleGroups = [...titleGroups.values()].filter((g) => g.length > 1).map((g) => ({
      media: String(resolveItemMediaType(g[0]) || "").toLowerCase(),
      title: g[0].title,
      subjectIds: g.map((x) => x.subjectId || "(\u65E0ID)"),
      links: g.map((x) => x.link || ""),
      statuses: g.map((x) => x.status || ""),
      fetchStatuses: g.map((x) => normalizeFetchStatus(x.fetchStatus)),
      markedAt: g.map((x) => x.markedAt || ""),
      action: "kept-separate",
      reason: "Subject ID \u4E0D\u540C\uFF1A\u53EF\u80FD\u662F\u4E0D\u540C\u7248\u672C/\u8BD1\u540D\uFF0C\u811A\u672C\u4E0D\u6309\u6807\u9898\u731C\u6D4B\u5408\u5E76"
    }));
    const statusViolations = [];
    for (const item of kept) {
      const media = String(resolveItemMediaType(item) || "").toLowerCase();
      if (!isStatusValidForMedia(media, item.status)) {
        statusViolations.push({
          media,
          subjectId: item.subjectId || "",
          title: item.title || "",
          status: item.status,
          // 报告只列标准状态词（别名不算"允许值"，否则清单看不懂）
          allowed: statusLabelsOf(media)
        });
      }
    }
    const mergedGroups = [...mergeTally.entries()].map(([key, t]) => ({
      key,
      subjectId: t.subjectId,
      title: t.title,
      media: t.media,
      mergedTimes: t.count - 1,
      sources: [...new Set(t.sources.filter(Boolean))],
      seenStatuses: [...new Set(t.statuses.filter(Boolean))],
      status: t.statuses[t.statuses.length - 1] || "",
      fetchStatus: normalizeFetchStatus(byKey.get(key) && byKey.get(key).fetchStatus)
    }));
    return {
      items: kept,
      report: {
        inputCount: (items || []).length,
        outputCount: kept.length,
        mergedCount,
        mergedGroups,
        conflicts,
        sameTitleGroups,
        statusViolations,
        unkeyedKept: anon.length
      }
    };
  }
  function renderDedupeReport(report, options = {}) {
    const lines = [];
    lines.push(`# \u53BB\u91CD\u4E0E\u51B2\u7A81\u5904\u7406\u62A5\u544A \xB7 ${options.scope || "\u672C\u6B21\u5BFC\u51FA"}`);
    lines.push("");
    lines.push("- \u552F\u4E00\u952E\uFF1A`\u5A92\u4F53\u7C7B\u578B + Subject ID`\uFF08\u65E0 ID \u65F6\u9000\u5230\u89C4\u8303\u5316\u7684\u8C46\u74E3\u94FE\u63A5\uFF09\uFF1B**\u6807\u9898\u6C38\u4E0D\u53C2\u4E0E\u5408\u5E76**\u3002");
    lines.push('- \u7528\u6237\u6570\u636E\uFF08\u6211\u7684\u8BC4\u5206 / \u6211\u7684\u7B80\u8BC4 / \u6807\u8BB0\u65E5\u671F / \u6807\u7B7E\uFF09\u5728\u4EFB\u4F55\u5408\u5E76\u91CC\u90FD\u4E0D\u4F1A\u88AB\u7A7A\u503C\u8986\u76D6\uFF0C\u4E5F\u4E0D\u4F1A\u88AB"\u66F4\u65B0\u7684\u4E00\u6B21\u6293\u53D6"\u6539\u5199\uFF1B\u4E24\u8FB9\u90FD\u6709\u503C\u4E14\u4E0D\u4E00\u81F4\u65F6\u4FDD\u7559\u65E2\u6709\u503C\u5E76\u5217\u5165\u300C\u5F85\u4EBA\u5DE5\u88C1\u5B9A\u300D\u3002');
    lines.push("- \u8EAB\u4EFD/\u7248\u672C\u5B57\u6BB5\uFF08ISBN / \u51FA\u7248\u793E / \u88C5\u5E27 / \u7248\u6B21 / \u539F\u4F5C\u540D / \u5E74\u4EFD / \u4ECB\u8D28 / \u5531\u7247\u6570\uFF09\u53EA\u586B\u7A7A\u3001\u4E0D\u8986\u76D6\uFF1A\u540C\u4E00\u6761\u76EE\u4E24\u4FA7\u6253\u67B6\uFF0C\u901A\u5E38\u662F\u89E3\u6790\u4E32\u4E86\u6761\u76EE\uFF0C\u5B81\u53EF\u7559\u65E7\u503C\u4E5F\u8981\u62A5\u8B66\u3002");
    lines.push("- \u63CF\u8FF0\u6027\u5143\u6570\u636E\uFF08\u7B80\u4ECB / \u8C46\u74E3\u8BC4\u5206 / \u5C01\u9762 / \u5BFC\u6F14\u4E3B\u6F14 / \u7C7B\u578B\u2026\uFF09\u5141\u8BB8\u88AB**\u66F4\u53EF\u4FE1\u7684\u4E00\u6B21\u6293\u53D6**\u4FEE\u6B63\uFF1A\u6293\u53D6\u72B6\u6001\u66F4\u9AD8\u3001\u6216\u540C\u7EA7\u4F46\u65F6\u95F4\u66F4\u65B0\u7684\u4E00\u65B9\u80DC\u51FA\uFF0C\u6BCF\u6B21\u8986\u76D6\u90FD\u8BB0\u8FDB\u4E0B\u8868\u3002");
    lines.push("");
    lines.push(
      `\u8F93\u5165 ${report.inputCount} \u6761 \u2192 \u8F93\u51FA ${report.outputCount} \u6761\uFF1B\u540C ID \u5408\u5E76 ${report.mergedCount} \u6B21\uFF1B\u540C\u540D\u4E0D\u540C ID \u4FDD\u7559 ${report.sameTitleGroups.length} \u7EC4\uFF1B\u5F85\u4EBA\u5DE5\u88C1\u5B9A ${report.conflicts.length} \u9879\uFF1B\u8DE8\u5A92\u4F53\u72B6\u6001\u6C61\u67D3 ${report.statusViolations.length} \u6761\uFF1B\u65E0 ID \u65E0\u94FE\u63A5\uFF08\u539F\u6837\u4FDD\u7559\uFF09${report.unkeyedKept} \u6761\u3002`
    );
    lines.push("");
    if (report.mergedGroups.length) {
      lines.push("## \u5DF2\u5408\u5E76\u7684\u540C ID \u6761\u76EE");
      lines.push("");
      lines.push("| \u5A92\u4F53 | Subject ID | \u6807\u9898 | \u5408\u5E76\u6B21\u6570 | \u89C1\u8FC7\u7684\u72B6\u6001 | \u7ED3\u679C\u72B6\u6001 | \u6293\u53D6\u72B6\u6001 | \u7248\u672C\u6307\u7EB9 |");
      lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
      for (const g of report.mergedGroups) {
        lines.push(
          `| ${g.media} | ${g.subjectId} | ${cell(g.title)} | ${g.mergedTimes} | ${(g.seenStatuses || []).join(" / ") || "\u2014"} | ${cell(g.status)} | ${g.fetchStatus} | ${cell(g.versionKey)} |`
        );
      }
      lines.push("");
    }
    if (report.conflicts.length) {
      lines.push("## \u5F85\u4EBA\u5DE5\u88C1\u5B9A\uFF08\u4E24\u8FB9\u90FD\u6709\u503C\u4E14\u4E0D\u540C\uFF09");
      lines.push("");
      lines.push("| \u5B57\u6BB5 | \u5A92\u4F53 | \u6807\u9898 | \u51B2\u7A81\u503C | \u672C\u6B21\u91C7\u7528 | \u89C4\u5219 |");
      lines.push("| --- | --- | --- | --- | --- | --- |");
      for (const c of report.conflicts) {
        lines.push(
          `| ${c.kind} | ${c.media} | ${cell(c.title)} | ${cell((c.values || []).join(" \u2194 "))} | ${cell(String(c.decision ?? ""))} | ${c.rule} |`
        );
      }
      lines.push("");
    }
    if (report.sameTitleGroups.length) {
      lines.push("## \u540C\u540D\u4F46 Subject ID \u4E0D\u540C\uFF08**\u6309\u8BBE\u8BA1\u4FDD\u7559\u591A\u6761**\uFF09");
      lines.push("");
      lines.push("| \u5A92\u4F53 | \u6807\u9898 | Subject ID | \u72B6\u6001 | \u5904\u7406\uFF08\u4E3A\u4EC0\u4E48\u7559\u591A\u6761\uFF09 |");
      lines.push("| --- | --- | --- | --- | --- |");
      for (const g of report.sameTitleGroups) {
        lines.push(
          `| ${g.media} | ${cell(g.title)} | ${g.subjectIds.join(" / ")} | ${(g.statuses || []).join(" / ")} | ${g.action}\uFF1A${cell(g.reason)} |`
        );
      }
      lines.push("");
      lines.push("\u8C46\u74E3\u4E0A\u540C\u540D\u6761\u76EE\u5F80\u5F80\u662F\u4E0D\u540C\u7248\u672C\uFF08\u7CBE\u88C5/\u5E73\u88C5/\u4E0D\u540C\u5E74\u4EE3\u8868\u8FF0/\u4E0D\u540C\u8BD1\u540D\uFF09\u3002\u811A\u672C\u4E0D\u4F1A\u66FF\u4F60\u731C\uFF0C\u786E\u8BA4\u662F\u540C\u4E00\u90E8\u4F5C\u54C1\u8BF7\u5728 Notion \u91CC\u624B\u52A8\u5408\u5E76\uFF0C\u6216\u544A\u8BC9\u6211\u6309\u4F60\u7684\u89C4\u5219\u52A0\u4E00\u6761\u767D\u540D\u5355\u3002");
      lines.push("");
    }
    if (report.statusViolations.length) {
      lines.push("## \u8DE8\u5A92\u4F53\u72B6\u6001\u6C61\u67D3\uFF08\u72B6\u6001\u8BCD\u4E0D\u5C5E\u4E8E\u8BE5\u5A92\u4F53\uFF0C\u5DF2\u539F\u6837\u4FDD\u7559\u5E76\u5217\u51FA\uFF09");
      lines.push("");
      for (const v of report.statusViolations) {
        lines.push(`- ${v.media}\xB7${cell(v.title)}\uFF08${v.subjectId}\uFF09\u72B6\u6001\u300C${v.status}\u300D\u4E0D\u5728 ${v.allowed.join("/")} \u4E4B\u5185`);
      }
      lines.push("");
    }
    if (!report.mergedGroups.length && !report.conflicts.length && !report.sameTitleGroups.length && !report.statusViolations.length) {
      lines.push("\u672C\u6B21\u672A\u53D1\u73B0\u91CD\u590D\u3001\u51B2\u7A81\u6216\u8DE8\u5A92\u4F53\u72B6\u6001\u6C61\u67D3\u3002");
    }
    return lines.join("\n");
  }
  function cell(text) {
    return String(text === void 0 || text === null ? "" : text).replace(/\|/g, "\\|").replace(/\r?\n/g, " ").slice(0, 160);
  }

  // src/incremental-sync.mjs
  var INCREMENTAL_MUTABLE_FIELDS = Object.freeze([
    "status",
    "myRating",
    "comment",
    "markedAt",
    "tags",
    "visibility",
    "publishedAt",
    "bodyMarkdown"
  ]);
  var PRESERVABLE_DETAIL_FIELDS = Object.freeze([
    "summary",
    "doubanRating",
    "creators",
    "author",
    "director",
    "writers",
    "casts",
    "countryOrRegion",
    "language",
    "dateText",
    "year",
    "publisherOrStudio",
    "publisher",
    "identifier",
    "isbn",
    "imdb",
    "price",
    "priceValue",
    "genre",
    "originalTitle",
    "binding",
    "pages",
    "series",
    "edition",
    "medium",
    "discCount",
    "cover",
    "rawInfo",
    "images",
    "videos",
    "embeddedLinks",
    "fetchStatus",
    "fetchError",
    "encodingStatus"
  ]);
  function normalizeFieldValue(field, value) {
    if (field === "tags") {
      if (!Array.isArray(value)) return "";
      return [...new Set(value.map((t) => String(t ?? "").trim()).filter(Boolean))].sort().join("|");
    }
    const text = String(value ?? "").replace(/\s+/g, " ").trim();
    if (field === "markedAt" && text) {
      return text.replace(/(\d{4})\/(\d{1,2})(?:\/(\d{1,2}))?/g, (_m, y, mo, d) => {
        const mm = String(mo).padStart(2, "0");
        return d ? `${y}-${mm}-${String(d).padStart(2, "0")}` : `${y}-${mm}`;
      });
    }
    return text;
  }
  function incrementalItemKey(item) {
    if (!item || typeof item !== "object") return "";
    const key = dedupeKey(item);
    if (key) return key;
    const media = resolveItemMediaType(item);
    const broadcastId = String(item.broadcastId || "").trim();
    if (media === "broadcast" && broadcastId) return `broadcast#bid:${broadcastId}`;
    return "";
  }
  function parseBaselineJson(raw) {
    let parsed = raw;
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (!trimmed) {
        return { ok: false, items: [], count: 0, error: "\u57FA\u7EBF JSON \u5185\u5BB9\u4E3A\u7A7A" };
      }
      try {
        parsed = JSON.parse(trimmed);
      } catch (err) {
        return { ok: false, items: [], count: 0, error: `JSON \u89E3\u6790\u5931\u8D25\uFF1A${err.message}` };
      }
    }
    let items = null;
    if (Array.isArray(parsed)) {
      items = parsed;
    } else if (parsed && typeof parsed === "object") {
      if (Array.isArray(parsed.items)) {
        items = parsed.items;
      } else if (Array.isArray(parsed.data)) {
        items = parsed.data;
      } else if (parsed.itemsByMedia && typeof parsed.itemsByMedia === "object") {
        items = [];
        for (const list of Object.values(parsed.itemsByMedia)) {
          if (Array.isArray(list)) items.push(...list);
        }
      }
    }
    if (!Array.isArray(items)) {
      return { ok: false, items: [], count: 0, error: "\u672A\u5728 JSON \u4E2D\u627E\u5230\u6761\u76EE\u6570\u7EC4\uFF08\u652F\u6301\u9876\u5C42\u6570\u7EC4\u6216 items \u5B57\u6BB5\uFF09" };
    }
    const valid = items.filter((item) => item && typeof item === "object");
    return { ok: true, items: valid, count: valid.length, error: "" };
  }
  function buildBaselineIndex(items) {
    const index = /* @__PURE__ */ new Map();
    if (!Array.isArray(items)) return index;
    for (const item of items) {
      const key = incrementalItemKey(item);
      if (!key) continue;
      const prev = index.get(key);
      if (!prev || prev.fetchStatus !== "completed" && item.fetchStatus === "completed") {
        index.set(key, item);
      }
    }
    return index;
  }
  function extractSyncSignature(item) {
    const sig = {};
    for (const field of INCREMENTAL_MUTABLE_FIELDS) {
      sig[field] = normalizeFieldValue(field, item ? item[field] : "");
    }
    return sig;
  }
  function compareWithBaseline(item, baselineIndex) {
    if (!baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
      return { status: "new", changedFields: [], baselineItem: null };
    }
    const key = incrementalItemKey(item);
    if (!key || !baselineIndex.has(key)) {
      return { status: "new", changedFields: [], baselineItem: null };
    }
    const baselineItem = baselineIndex.get(key);
    const oldSig = extractSyncSignature(baselineItem);
    const newSig = extractSyncSignature(item);
    const changedFields = [];
    for (const field of INCREMENTAL_MUTABLE_FIELDS) {
      if (field === "bodyMarkdown" && !newSig[field] && oldSig[field]) continue;
      if ((field === "publishedAt" || field === "visibility") && !newSig[field] && oldSig[field]) continue;
      if (oldSig[field] !== newSig[field]) {
        changedFields.push(field);
      }
    }
    if (changedFields.length === 0) {
      return { status: "unchanged", changedFields: [], baselineItem };
    }
    return { status: "changed", changedFields, baselineItem };
  }
  function decideIncrementalStop(input = {}) {
    const {
      pageItems = [],
      baselineIndex = null,
      consecutiveUnchangedPages = 0,
      requiredUnchangedPages = 1,
      enabled = true
    } = input;
    const stats = { total: 0, fresh: 0, changed: 0, unchanged: 0 };
    if (!enabled || !baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
      return { stop: false, consecutiveUnchangedPages: 0, reason: "disabled-or-empty", stats };
    }
    if (!Array.isArray(pageItems) || pageItems.length === 0) {
      return { stop: false, consecutiveUnchangedPages, reason: "empty-page", stats };
    }
    for (const item of pageItems) {
      stats.total += 1;
      const cmp = compareWithBaseline(item, baselineIndex);
      if (cmp.status === "new") stats.fresh += 1;
      else if (cmp.status === "changed") stats.changed += 1;
      else stats.unchanged += 1;
    }
    const allUnchanged = stats.total > 0 && stats.fresh === 0 && stats.changed === 0 && stats.unchanged === stats.total;
    const nextStreak = allUnchanged ? consecutiveUnchangedPages + 1 : 0;
    const threshold = Math.max(1, Number(requiredUnchangedPages) || 1);
    if (nextStreak >= threshold) {
      return {
        stop: true,
        consecutiveUnchangedPages: nextStreak,
        reason: `all-unchanged-${nextStreak}-page`,
        stats
      };
    }
    return {
      stop: false,
      consecutiveUnchangedPages: nextStreak,
      reason: allUnchanged ? "streak-building" : "has-new-or-changed",
      stats
    };
  }
  function mergeIncrementalItem(baselineItem, incomingItem, options = {}) {
    const now = options.now || (/* @__PURE__ */ new Date()).toISOString();
    const tempIndex = /* @__PURE__ */ new Map();
    const key = incrementalItemKey(baselineItem);
    if (key) tempIndex.set(key, baselineItem);
    const cmp = compareWithBaseline(incomingItem, tempIndex);
    const merged = Object.assign({}, baselineItem, incomingItem);
    for (const field of PRESERVABLE_DETAIL_FIELDS) {
      const oldVal = baselineItem[field];
      const newVal = incomingItem[field];
      const oldHas = oldVal !== void 0 && oldVal !== null && oldVal !== "" && !(Array.isArray(oldVal) && oldVal.length === 0) && !(typeof oldVal === "object" && !Array.isArray(oldVal) && Object.keys(oldVal).length === 0);
      const newHas = newVal !== void 0 && newVal !== null && newVal !== "" && !(Array.isArray(newVal) && newVal.length === 0) && !(typeof newVal === "object" && !Array.isArray(newVal) && Object.keys(newVal).length === 0);
      if (field === "fetchStatus") {
        if (baselineItem.fetchStatus === "completed" && incomingItem.fetchStatus !== "completed") {
          merged.fetchStatus = "completed";
        }
        continue;
      }
      if (oldHas && !newHas) {
        merged[field] = oldVal;
      }
    }
    if (!merged.bodyMarkdown && baselineItem.bodyMarkdown) {
      merged.bodyMarkdown = baselineItem.bodyMarkdown;
    }
    if (!merged.publishedAt && baselineItem.publishedAt) {
      merged.publishedAt = baselineItem.publishedAt;
    }
    if (!merged.visibility && baselineItem.visibility) {
      merged.visibility = baselineItem.visibility;
    }
    const existingHistory = Array.isArray(baselineItem.history) ? baselineItem.history.slice() : [];
    if (cmp.status === "changed" && cmp.changedFields.length > 0) {
      const previous = {};
      for (const field of cmp.changedFields) {
        previous[field] = baselineItem[field] ?? "";
      }
      const last = existingHistory[existingHistory.length - 1];
      const nextSig = JSON.stringify({ changedFields: cmp.changedFields, previous });
      const lastSig = last ? JSON.stringify({ changedFields: last.changedFields, previous: last.previous }) : "";
      if (nextSig !== lastSig) {
        existingHistory.push({
          at: now,
          changedFields: cmp.changedFields.slice(),
          previous
        });
      }
      merged.history = existingHistory;
      merged.updatedAt = now;
    } else if (existingHistory.length > 0) {
      merged.history = existingHistory;
    }
    return {
      item: merged,
      status: cmp.status === "changed" ? "changed" : "unchanged",
      changedFields: cmp.changedFields
    };
  }
  function mergeBaselineItems(currentItems, baselineIndex, options = {}) {
    const stats = { added: 0, updated: 0, unchanged: 0, carriedOver: 0, total: 0 };
    const safeCurrent = Array.isArray(currentItems) ? currentItems : [];
    if (!baselineIndex || !(baselineIndex instanceof Map) || baselineIndex.size === 0) {
      stats.added = safeCurrent.length;
      stats.total = safeCurrent.length;
      return { items: safeCurrent.slice(), stats };
    }
    const out = [];
    const seenKeys = /* @__PURE__ */ new Set();
    for (const item of safeCurrent) {
      const key = incrementalItemKey(item);
      if (key && baselineIndex.has(key)) {
        seenKeys.add(key);
        const merged = mergeIncrementalItem(baselineIndex.get(key), item, options);
        out.push(merged.item);
        if (merged.status === "changed") stats.updated += 1;
        else stats.unchanged += 1;
      } else {
        if (key) seenKeys.add(key);
        out.push(item);
        stats.added += 1;
      }
    }
    for (const [key, baselineItem] of baselineIndex.entries()) {
      if (seenKeys.has(key)) continue;
      out.push(baselineItem);
      stats.carriedOver += 1;
    }
    stats.total = out.length;
    return { items: out, stats };
  }

  // src/zip-builder.mjs
  var crc32Table = (() => {
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let c = i;
      for (let j = 0; j < 8; j++) {
        c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
      }
      table[i] = c;
    }
    return table;
  })();
  function crc32(data) {
    let crc = 4294967295;
    for (let i = 0; i < data.length; i++) {
      crc = crc32Table[(crc ^ data[i]) & 255] ^ crc >>> 8;
    }
    return (crc ^ 4294967295) >>> 0;
  }
  var XML_ILLEGAL_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
  function cleanXmlControlChars(text) {
    if (text === null || text === void 0) return "";
    return String(text).replace(XML_ILLEGAL_CONTROL_RE, "");
  }
  function escapeXmlText(text) {
    return cleanXmlControlChars(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  function escapeXmlUrl(url) {
    return cleanXmlControlChars(String(url || "")).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
  }
  var DOS_YEAR_MIN = 1980;
  var DOS_YEAR_MAX = 1980 + 127;
  var DEFAULT_ZIP_MTIME_ISO = "2020-01-01T00:00:00.000Z";
  function toTimestamp(value) {
    if (value === null || value === void 0) return null;
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    if (value instanceof Date) {
      const t2 = value.getTime();
      return Number.isNaN(t2) ? null : t2;
    }
    const t = Date.parse(String(value));
    return Number.isNaN(t) ? null : t;
  }
  function encodeDosDateTime(value) {
    let ts = toTimestamp(value);
    let clamped = false;
    if (ts === null) {
      ts = Date.parse(DEFAULT_ZIP_MTIME_ISO);
      clamped = true;
    }
    const d = new Date(ts);
    let year = d.getUTCFullYear();
    let month = d.getUTCMonth() + 1;
    let day = d.getUTCDate();
    if (year < DOS_YEAR_MIN || year > DOS_YEAR_MAX) {
      clamped = true;
      year = Math.min(Math.max(year, DOS_YEAR_MIN), DOS_YEAR_MAX);
      month = Math.min(Math.max(month, 1), 12);
      day = 1;
    }
    const dosDate = year - DOS_YEAR_MIN << 9 | month << 5 | day;
    const second = Math.min(58, Math.floor(d.getUTCSeconds() / 2) * 2);
    const dosTime = d.getUTCHours() << 11 | d.getUTCMinutes() << 5 | second / 2;
    return { dosTime, dosDate, clamped };
  }
  var ZIP_LIMITS = Object.freeze({
    maxEntries: 65535,
    // 中央目录条目数是 16 位
    maxNameBytes: 65535,
    // 文件名字段长度是 16 位
    maxEntryBytes: 4294967295,
    // 单个入口的压缩/未压缩大小是 32 位
    maxTotalBytes: 4294967295,
    // 中央目录偏移量是 32 位
    maxCentralDirectoryBytes: 4294967295
  });
  var NAME_CONTROL_RE = /[\u0000-\u001f\u007f]/;
  function validateEntryName(name) {
    if (typeof name !== "string" || name === "") return "\u5165\u53E3\u540D\u4E3A\u7A7A";
    if (NAME_CONTROL_RE.test(name)) return "\u5165\u53E3\u540D\u542B\u63A7\u5236\u5B57\u7B26";
    const bytes = utf8Bytes(name).length;
    if (bytes > ZIP_LIMITS.maxNameBytes) return `\u5165\u53E3\u540D\u8FC7\u957F\uFF08${bytes} \u5B57\u8282 > ${ZIP_LIMITS.maxNameBytes}\uFF09`;
    if (name.startsWith("/") || name.startsWith("\\")) return `\u5165\u53E3\u540D\u4E0D\u80FD\u662F\u7EDD\u5BF9\u8DEF\u5F84: ${name}`;
    if (/^[a-zA-Z]:/.test(name)) return `\u5165\u53E3\u540D\u4E0D\u80FD\u5E26\u76D8\u7B26: ${name}`;
    if (name.includes("\\")) return `\u5165\u53E3\u540D\u4E0D\u80FD\u542B\u53CD\u659C\u6760\uFF08\u5404\u89E3\u538B\u5668\u8BED\u4E49\u4E0D\u4E00\u81F4\uFF09: ${name}`;
    if (name.includes(":")) return `\u5165\u53E3\u540D\u4E0D\u80FD\u542B\u5192\u53F7: ${name}`;
    if (name.endsWith("/")) return `\u76EE\u5F55\u5165\u53E3\u6682\u4E0D\u652F\u6301\uFF08\u672C\u6A21\u5757\u53EA\u6253\u5305\u6587\u4EF6\uFF09: ${name}`;
    const segments = name.split("/");
    for (const seg of segments) {
      if (seg === "") return `\u5165\u53E3\u540D\u542B\u7A7A\u8DEF\u5F84\u6BB5: ${name}`;
      if (seg === "." || seg === "..") return `\u5165\u53E3\u540D\u4E0D\u80FD\u542B . \u6216 ..\uFF08\u9632\u6B62\u89E3\u538B\u8D8A\u754C\uFF09: ${name}`;
    }
    return null;
  }
  function writeU16(buf, off, value) {
    buf[off] = value & 255;
    buf[off + 1] = value >>> 8 & 255;
  }
  function writeU32(buf, off, value) {
    buf[off] = value & 255;
    buf[off + 1] = value >>> 8 & 255;
    buf[off + 2] = value >>> 16 & 255;
    buf[off + 3] = value >>> 24 & 255;
  }
  var textEncoder = typeof TextEncoder !== "undefined" ? new TextEncoder() : null;
  function utf8Bytes(str) {
    if (textEncoder) return textEncoder.encode(str);
    const out = [];
    const s = String(str);
    for (let i = 0; i < s.length; i++) {
      let c = s.codePointAt(i);
      if (c > 65535) i++;
      if (c < 128) out.push(c);
      else if (c < 2048) out.push(192 | c >> 6, 128 | c & 63);
      else if (c < 65536) out.push(224 | c >> 12, 128 | c >> 6 & 63, 128 | c & 63);
      else out.push(240 | c >> 18, 128 | c >> 12 & 63, 128 | c >> 6 & 63, 128 | c & 63);
    }
    return Uint8Array.from(out);
  }
  function createZip(files, options = {}) {
    if (!Array.isArray(files)) throw new TypeError("createZip \u9700\u8981\u4E00\u4E2A\u6587\u4EF6\u6570\u7EC4");
    const { dosTime, dosDate } = encodeDosDateTime(options.mtime || DEFAULT_ZIP_MTIME_ISO);
    const prepared = [];
    const seen = /* @__PURE__ */ new Set();
    let totalBytes = 0;
    let centralBytes = 0;
    for (const file of files) {
      const rawName = file && file.name;
      if (typeof rawName !== "string" || rawName === "") {
        throw new Error(`ZIP \u5165\u53E3\u7F3A\u5C11\u6587\u4EF6\u540D\uFF08\u7B2C ${prepared.length + 1} \u4E2A\uFF09`);
      }
      const nameError = validateEntryName(rawName);
      if (nameError) throw new Error(`ZIP \u5165\u53E3\u975E\u6CD5\uFF1A${nameError}`);
      if (seen.has(rawName)) throw new Error(`ZIP \u5165\u53E3\u540D\u91CD\u590D\uFF1A${rawName}`);
      seen.add(rawName);
      const data = file.data instanceof Uint8Array ? file.data : utf8Bytes(String(file.data == null ? "" : file.data));
      const nameBytes = utf8Bytes(rawName);
      if (data.length > ZIP_LIMITS.maxEntryBytes) {
        throw new Error(`ZIP \u5355\u6587\u4EF6\u8D85\u8FC7\u4F20\u7EDF ZIP \u4E0A\u9650\uFF08${data.length} > ${ZIP_LIMITS.maxEntryBytes}\uFF09\uFF1A${rawName}`);
      }
      prepared.push({ rawName, nameBytes, data, fileCrc: crc32(data) });
      totalBytes += 30 + nameBytes.length + data.length;
      centralBytes += 46 + nameBytes.length;
      if (prepared.length > ZIP_LIMITS.maxEntries) {
        throw new Error(`ZIP \u5165\u53E3\u6570\u8D85\u8FC7\u4F20\u7EDF ZIP \u4E0A\u9650 ${ZIP_LIMITS.maxEntries}\uFF08\u672C\u9879\u76EE\u4E0D\u5199 ZIP64\uFF09`);
      }
    }
    if (files.length > ZIP_LIMITS.maxEntries) {
      throw new Error(`ZIP \u5165\u53E3\u6570\u8D85\u8FC7\u4F20\u7EDF ZIP \u4E0A\u9650 ${ZIP_LIMITS.maxEntries}\uFF08\u672C\u9879\u76EE\u4E0D\u5199 ZIP64\uFF09`);
    }
    if (totalBytes + centralBytes + 22 > ZIP_LIMITS.maxTotalBytes) {
      throw new Error(
        `ZIP \u5305\u603B\u5927\u5C0F\u8D85\u8FC7\u4F20\u7EDF ZIP \u4E0A\u9650 4GB\uFF08\u7EA6 ${(totalBytes / 1024 / 1024).toFixed(0)}MB\uFF09\uFF0C\u8BF7\u5206\u6279\u5BFC\u51FA\uFF08\u672C\u9879\u76EE\u4E0D\u5199 ZIP64\uFF09`
      );
    }
    if (centralBytes > ZIP_LIMITS.maxCentralDirectoryBytes) {
      throw new Error("ZIP \u4E2D\u592E\u76EE\u5F55\u8D85\u8FC7 4GB\uFF0C\u65E0\u6CD5\u5199\u5165\uFF08\u672C\u9879\u76EE\u4E0D\u5199 ZIP64\uFF09");
    }
    const entries = [];
    let offset = 0;
    for (const { rawName, nameBytes, data, fileCrc } of prepared) {
      const localHeader = new Uint8Array(30 + nameBytes.length);
      let lv = 0;
      localHeader[lv++] = 80;
      localHeader[lv++] = 75;
      localHeader[lv++] = 3;
      localHeader[lv++] = 4;
      writeU16(localHeader, lv, 20);
      lv += 2;
      writeU16(localHeader, lv, 2048);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      writeU16(localHeader, lv, dosTime);
      lv += 2;
      writeU16(localHeader, lv, dosDate);
      lv += 2;
      writeU32(localHeader, lv, fileCrc);
      lv += 4;
      writeU32(localHeader, lv, data.length);
      lv += 4;
      writeU32(localHeader, lv, data.length);
      lv += 4;
      writeU16(localHeader, lv, nameBytes.length);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      localHeader.set(nameBytes, lv);
      const cdEntry = new Uint8Array(46 + nameBytes.length);
      let cv = 0;
      cdEntry[cv++] = 80;
      cdEntry[cv++] = 75;
      cdEntry[cv++] = 1;
      cdEntry[cv++] = 2;
      writeU16(cdEntry, cv, 20);
      cv += 2;
      writeU16(cdEntry, cv, 20);
      cv += 2;
      writeU16(cdEntry, cv, 2048);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, dosTime);
      cv += 2;
      writeU16(cdEntry, cv, dosDate);
      cv += 2;
      writeU32(cdEntry, cv, fileCrc);
      cv += 4;
      writeU32(cdEntry, cv, data.length);
      cv += 4;
      writeU32(cdEntry, cv, data.length);
      cv += 4;
      writeU16(cdEntry, cv, nameBytes.length);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU32(cdEntry, cv, 0);
      cv += 4;
      writeU32(cdEntry, cv, offset);
      cv += 4;
      cdEntry.set(nameBytes, cv);
      entries.push({ localHeader, data, cdEntry });
      offset += localHeader.length + data.length;
    }
    let cdTotalSize = 0;
    for (const e of entries) cdTotalSize += e.cdEntry.length;
    const cdStart = offset;
    if (cdStart > ZIP_LIMITS.maxTotalBytes) {
      throw new Error("ZIP \u4E2D\u592E\u76EE\u5F55\u504F\u79FB\u91CF\u8D85\u51FA 32 \u4F4D\u8303\u56F4\uFF0C\u62D2\u7EDD\u5199\u51FA\uFF08\u672C\u9879\u76EE\u4E0D\u5199 ZIP64\uFF09");
    }
    const eocd = new Uint8Array(22);
    let ev = 0;
    eocd[ev++] = 80;
    eocd[ev++] = 75;
    eocd[ev++] = 5;
    eocd[ev++] = 6;
    writeU16(eocd, ev, 0);
    ev += 2;
    writeU16(eocd, ev, 0);
    ev += 2;
    writeU16(eocd, ev, entries.length);
    ev += 2;
    writeU16(eocd, ev, entries.length);
    ev += 2;
    writeU32(eocd, ev, cdTotalSize);
    ev += 4;
    writeU32(eocd, ev, cdStart);
    ev += 4;
    writeU16(eocd, ev, 0);
    ev += 2;
    const zipBytes = new Uint8Array(cdStart + cdTotalSize + eocd.length);
    let pos = 0;
    for (const e of entries) {
      zipBytes.set(e.localHeader, pos);
      pos += e.localHeader.length;
      zipBytes.set(e.data, pos);
      pos += e.data.length;
    }
    for (const e of entries) {
      zipBytes.set(e.cdEntry, pos);
      pos += e.cdEntry.length;
    }
    zipBytes.set(eocd, pos);
    return zipBytes;
  }

  // src/migration-adapters.mjs
  var LETTERBOXD_HEADERS = Object.freeze([
    "Title",
    "Year",
    "Rating",
    "WatchedDate",
    "Review",
    "Tags",
    "Rewatch",
    "imdbID"
  ]);
  var GOODREADS_HEADERS = Object.freeze([
    "Title",
    "Author",
    "ISBN",
    "ISBN13",
    "My Rating",
    "Average Rating",
    "Publisher",
    "Binding",
    "Number of Pages",
    "Year Published",
    "Date Read",
    "Bookshelves",
    "Exclusive Shelf",
    "My Review"
  ]);
  var NEODB_HEADERS = Object.freeze([
    "media_type",
    "title",
    "year",
    "status",
    "rating",
    "marked_at",
    "comment",
    "tags",
    "visibility",
    "douban_url",
    "isbn",
    "imdb"
  ]);
  function toIsoDate(value) {
    const text = String(value ?? "").trim();
    if (!text) return "";
    const m = text.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})/);
    if (!m) return "";
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (year < 1e3 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return "";
    return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  }
  function extractYear(item) {
    const raw = String(item && (item.year || item.dateText) || "").trim();
    const m = raw.match(/\b(1\d{3}|20\d{2}|2100)\b/);
    return m ? m[1] : "";
  }
  function normalizeRating5(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return "";
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0 || num > 5) return "";
    return String(num);
  }
  function scaleRating10To5(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return "";
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0 || num > 10) return "";
    return (num / 2).toFixed(2);
  }
  function extractIsbnPair(item) {
    const raw = String(item && (item.isbn || item.identifier) || "").toUpperCase().replace(/[^0-9X]/g, "");
    if (raw.length === 13 && /^(978|979)/.test(raw)) {
      return { isbn10: "", isbn13: raw };
    }
    if (raw.length === 10) {
      return { isbn10: raw, isbn13: "" };
    }
    return { isbn10: "", isbn13: "" };
  }
  function normalizeTagsArray(item) {
    if (!item || !Array.isArray(item.tags)) return [];
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const t of item.tags) {
      const clean = String(t ?? "").trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
    return out;
  }
  function mapGoodreadsShelf(status) {
    const s = String(status ?? "").trim().toLowerCase();
    if (s === "\u8BFB\u8FC7" || s === "collect" || s === "read") return "read";
    if (s === "\u5728\u8BFB" || s === "do" || s === "currently-reading" || s === "reading") return "currently-reading";
    if (s === "\u60F3\u8BFB" || s === "wish" || s === "to-read" || s === "toread") return "to-read";
    return "read";
  }
  function mapNeoDbStatus(status) {
    const s = String(status ?? "").trim().toLowerCase();
    if (["\u8BFB\u8FC7", "\u770B\u8FC7", "\u542C\u8FC7", "collect", "complete", "done", "finished"].includes(s)) return "complete";
    if (["\u5728\u8BFB", "\u5728\u770B", "\u5728\u542C", "do", "progress", "doing", "reading", "watching", "listening"].includes(s)) return "progress";
    if (["\u60F3\u8BFB", "\u60F3\u770B", "\u60F3\u542C", "wish", "wishlist", "want", "to-read"].includes(s)) return "wishlist";
    return "";
  }
  function rowsToCsv(headers, rows) {
    const lines = [headers.map(escapeCsvValue).join(",")];
    for (const row of rows) {
      lines.push(row.map(escapeCsvValue).join(","));
    }
    return `\uFEFF${lines.join("\r\n")}`;
  }
  function buildLetterboxdCsv(items) {
    const movies = (Array.isArray(items) ? items : []).filter((i) => resolveItemMediaType(i) === "movie");
    const rows = movies.map((item) => {
      const tags = normalizeTagsArray(item).join(", ");
      const imdb = String(item.imdb || "").trim();
      return [
        String(item.title || "").trim(),
        extractYear(item),
        normalizeRating5(item.myRating),
        toIsoDate(item.markedAt),
        String(item.comment || "").trim(),
        tags,
        "false",
        /^tt\d+$/i.test(imdb) ? imdb : ""
      ];
    });
    return {
      csv: rowsToCsv(LETTERBOXD_HEADERS, rows),
      count: rows.length
    };
  }
  function buildGoodreadsCsv(items) {
    const books = (Array.isArray(items) ? items : []).filter((i) => resolveItemMediaType(i) === "book");
    const rows = books.map((item) => {
      const { isbn10, isbn13 } = extractIsbnPair(item);
      const author = String(item.author || item.creators || "").trim();
      const shelf = mapGoodreadsShelf(item.status);
      const tags = normalizeTagsArray(item);
      const bookshelves = tags.join(", ");
      const pages = String(item.pages || "").replace(/[^\d]/g, "");
      return [
        String(item.title || "").trim(),
        author,
        isbn10,
        isbn13,
        normalizeRating5(item.myRating),
        scaleRating10To5(item.doubanRating),
        String(item.publisherOrStudio || item.publisher || "").trim(),
        String(item.binding || "").trim(),
        pages,
        extractYear(item),
        shelf === "read" ? toIsoDate(item.markedAt) : "",
        bookshelves,
        shelf,
        String(item.comment || "").trim()
      ];
    });
    return {
      csv: rowsToCsv(GOODREADS_HEADERS, rows),
      count: rows.length
    };
  }
  function buildNeoDbCsv(items) {
    const supported = /* @__PURE__ */ new Set(["book", "movie", "music"]);
    const targets = (Array.isArray(items) ? items : []).filter((i) => supported.has(resolveItemMediaType(i)));
    const rows = targets.map((item) => {
      const media = resolveItemMediaType(item);
      const { isbn10, isbn13 } = extractIsbnPair(item);
      const imdb = String(item.imdb || "").trim();
      return [
        media,
        String(item.title || "").trim(),
        extractYear(item),
        mapNeoDbStatus(item.status),
        normalizeRating5(item.myRating),
        toIsoDate(item.markedAt),
        String(item.comment || "").trim(),
        normalizeTagsArray(item).join(" / "),
        String(item.visibility || "").trim(),
        String(item.link || "").trim(),
        isbn13 || isbn10,
        /^tt\d+$/i.test(imdb) ? imdb : ""
      ];
    });
    return {
      csv: rowsToCsv(NEODB_HEADERS, rows),
      count: rows.length
    };
  }
  function buildMigrationBundle(items, options = {}) {
    const files = [];
    const lb = buildLetterboxdCsv(items);
    const gr = buildGoodreadsCsv(items);
    const nd = buildNeoDbCsv(items);
    if (lb.count > 0) {
      files.push({
        fileName: "letterboxd-movies.csv",
        content: lb.csv,
        mimeType: "text/csv;charset=utf-8;"
      });
    }
    if (gr.count > 0) {
      files.push({
        fileName: "goodreads-books.csv",
        content: gr.csv,
        mimeType: "text/csv;charset=utf-8;"
      });
    }
    if (nd.count > 0) {
      files.push({
        fileName: "neodb-migration.csv",
        content: nd.csv,
        mimeType: "text/csv;charset=utf-8;"
      });
    }
    const dateLabel = options.datePart || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const readme = [
      `\u8C46\u74E3\u8DE8\u5E73\u53F0\u8FC1\u79FB\u5BFC\u51FA\u5305\uFF08\u751F\u6210\u65E5\u671F\uFF1A${dateLabel}\uFF09`,
      "",
      "\u5305\u542B\u6587\u4EF6\u4E0E\u7EDF\u8BA1\uFF1A",
      `- letterboxd-movies.csv\uFF1A${lb.count} \u90E8\u7535\u5F71\uFF08\u9002\u7528\u4E8E Letterboxd -> Settings -> Import & Export\uFF09`,
      `- goodreads-books.csv\uFF1A${gr.count} \u672C\u4E66\u7C4D\uFF08\u9002\u7528\u4E8E Goodreads -> My Books -> Import and export\uFF09`,
      `- neodb-migration.csv\uFF1A${nd.count} \u6761\u4E66\u5F71\u97F3\u8BB0\u5F55\uFF08\u542B\u8C46\u74E3\u539F\u94FE\u3001\u8BC4\u5206\u3001\u72B6\u6001\u3001\u6807\u7B7E\u4E0E\u53EF\u89C1\u6027\uFF0C\u9002\u7528\u4E8E NeoDB \u6216\u81EA\u5EFA\u8FC1\u79FB\u811A\u672C\uFF09`,
      "",
      "\u8BF4\u660E\uFF1A",
      "- \u6240\u6709 CSV \u5747\u4F7F\u7528 UTF-8 BOM \u7F16\u7801\uFF0C\u5E76\u542F\u7528\u7535\u5B50\u8868\u683C\u516C\u5F0F\u6CE8\u5165\u9632\u62A4\u3002",
      "- \u65E5\u671F\u5DF2\u7EDF\u4E00\u5F52\u4E00\u4E3A YYYY-MM-DD\uFF1BGoodreads \u7684 Average Rating \u5DF2\u6309 10 \u5206\u5236 -> 5 \u5206\u5236\u6BD4\u4F8B\u6362\u7B97\u3002"
    ].join("\n");
    files.push({
      fileName: "README-migration.txt",
      content: readme,
      mimeType: "text/plain;charset=utf-8;"
    });
    return {
      files,
      stats: {
        letterboxd: lb.count,
        goodreads: gr.count,
        neodb: nd.count
      }
    };
  }

  // src/archive-analytics.mjs
  var ANALYTICS_MEDIA_ORDER = Object.freeze([
    "book",
    "movie",
    "music",
    "game",
    "drama",
    "review",
    "note",
    "broadcast"
  ]);
  var ANALYTICS_MEDIA_META = Object.freeze({
    book: Object.freeze({ label: "\u4E66\u7C4D", color: "#2b8a57", short: "\u4E66" }),
    movie: Object.freeze({ label: "\u7535\u5F71", color: "#2563eb", short: "\u5F71" }),
    music: Object.freeze({ label: "\u97F3\u4E50", color: "#d97706", short: "\u97F3" }),
    game: Object.freeze({ label: "\u6E38\u620F", color: "#7c3aed", short: "\u6E38" }),
    drama: Object.freeze({ label: "\u821E\u53F0\u5267", color: "#db2777", short: "\u5267" }),
    review: Object.freeze({ label: "\u957F\u8BC4", color: "#0891b2", short: "\u8BC4" }),
    note: Object.freeze({ label: "\u65E5\u8BB0", color: "#4f46e5", short: "\u8BB0" }),
    broadcast: Object.freeze({ label: "\u5E7F\u64AD", color: "#64748b", short: "\u5E7F" }),
    other: Object.freeze({ label: "\u5176\u4ED6", color: "#94a3b8", short: "\u4ED6" })
  });
  var STATUS_BUCKET_MAP = Object.freeze({
    wish: "wish",
    \u60F3\u8BFB: "wish",
    \u60F3\u770B: "wish",
    \u60F3\u542C: "wish",
    \u60F3\u73A9: "wish",
    do: "do",
    \u5728\u8BFB: "do",
    \u5728\u770B: "do",
    \u5728\u542C: "do",
    \u5728\u73A9: "do",
    collect: "collect",
    \u8BFB\u8FC7: "collect",
    \u770B\u8FC7: "collect",
    \u542C\u8FC7: "collect",
    \u73A9\u8FC7: "collect"
  });
  function toStr(value) {
    if (value === null || value === void 0) return "";
    return String(value).trim();
  }
  function roundTo(num, digits = 2) {
    if (!Number.isFinite(num)) return 0;
    const factor = 10 ** digits;
    return Math.round(num * factor) / factor;
  }
  function escapeXml(raw) {
    return String(raw ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function resolveAnalyticsMedia(item) {
    if (!item || typeof item !== "object") return "other";
    const raw = toStr(item.media || item.mediaType).toLowerCase();
    if (raw === "review" || raw === "game" || raw === "drama") return raw;
    const base = resolveItemMediaType(item);
    if (base && ANALYTICS_MEDIA_META[base]) return base;
    const url = toStr(item.url || item.doubanUrl);
    if (/\/review\/\d+/i.test(url)) return "review";
    if (/\/game\/\d+/i.test(url)) return "game";
    if (/\/location\/drama\/\d+/i.test(url)) return "drama";
    return "other";
  }
  function extractItemDateParts(item) {
    if (!item || typeof item !== "object") {
      return { isoDate: "", year: null, month: null, ym: "" };
    }
    const candidates = [
      item.markedAt,
      item.publishedAt,
      item.createdAt,
      item.dateText,
      item.date
    ];
    for (const raw of candidates) {
      const text = toStr(raw);
      if (!text) continue;
      const full = text.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
      if (full) {
        const y = Number(full[1]);
        const m = Number(full[2]);
        const d = Number(full[3]);
        if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
          const mm = String(m).padStart(2, "0");
          const dd = String(d).padStart(2, "0");
          return { isoDate: `${y}-${mm}-${dd}`, year: y, month: m, ym: `${y}-${mm}` };
        }
      }
      const ymMatch = text.match(/(\d{4})[-/.年](\d{1,2})/);
      if (ymMatch) {
        const y = Number(ymMatch[1]);
        const m = Number(ymMatch[2]);
        if (y >= 1900 && y <= 2100 && m >= 1 && m <= 12) {
          const mm = String(m).padStart(2, "0");
          return { isoDate: `${y}-${mm}`, year: y, month: m, ym: `${y}-${mm}` };
        }
      }
      const yOnly = text.match(/\b(19\d{2}|20\d{2})\b/);
      if (yOnly) {
        const y = Number(yOnly[1]);
        return { isoDate: String(y), year: y, month: null, ym: "" };
      }
    }
    return { isoDate: "", year: null, month: null, ym: "" };
  }
  function extractReleaseYear(item) {
    if (!item || typeof item !== "object") return null;
    const candidates = [
      item.year,
      item.publishDate,
      item.releaseDate,
      item.premiereDate,
      item.pubDate
    ];
    for (const raw of candidates) {
      const text = toStr(raw);
      if (!text) continue;
      const m = text.match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
      if (m) {
        const y = Number(m[1]);
        if (y >= 1800 && y <= 2100) return y;
      }
    }
    return null;
  }
  function parseMyRating(item) {
    if (!item || typeof item !== "object") return null;
    const raw = item.myRating ?? item.rating;
    if (raw === null || raw === void 0 || raw === "") return null;
    if (typeof raw === "number" && Number.isFinite(raw)) {
      const rounded = Math.round(raw);
      return rounded >= 1 && rounded <= 5 ? rounded : null;
    }
    const text = toStr(raw);
    if (!text) return null;
    const stars = (text.match(/★/g) || []).length;
    if (stars >= 1 && stars <= 5) return stars;
    const num = Number(text.replace(/星|分/g, "").trim());
    if (Number.isFinite(num)) {
      const rounded = Math.round(num);
      if (rounded >= 1 && rounded <= 5) return rounded;
    }
    return null;
  }
  function parseDoubanRating(item) {
    if (!item || typeof item !== "object") return null;
    const raw = item.doubanRating ?? item.averageRating;
    if (raw === null || raw === void 0 || raw === "") return null;
    const num = Number(String(raw).trim());
    if (!Number.isFinite(num) || num <= 0 || num > 10) return null;
    return roundTo(num, 1);
  }
  function extractItemTags(item) {
    if (!item || typeof item !== "object") return [];
    const raw = item.tags;
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    const push = (val) => {
      const cleaned = toStr(val).replace(/^#+/, "").trim();
      if (!cleaned || seen.has(cleaned)) return;
      seen.add(cleaned);
      out.push(cleaned);
    };
    if (Array.isArray(raw)) {
      for (const t of raw) push(t);
    } else if (typeof raw === "string" && raw.trim()) {
      for (const part of raw.split(/[\s,，、/|]+/)) push(part);
    }
    return out;
  }
  function extractItemCreators(item) {
    if (!item || typeof item !== "object") return [];
    const fields = [
      item.author,
      item.director,
      item.performer,
      item.creator,
      item.developer,
      item.troupe
    ];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const field of fields) {
      const list = Array.isArray(field) ? field : [field];
      for (const entry of list) {
        const text = toStr(entry);
        if (!text) continue;
        for (const part of text.split(/\s*[/、,，;；]\s*/)) {
          const cleaned = part.replace(/^\[[^\]]+\]\s*/, "").replace(/^（[^）]+）\s*/, "").trim();
          if (!cleaned || cleaned.length > 60 || seen.has(cleaned)) continue;
          seen.add(cleaned);
          out.push(cleaned);
        }
      }
    }
    return out;
  }
  function resolveStatusBucket(item) {
    const raw = toStr(item && (item.collectionStatus || item.status || item.mode)).toLowerCase();
    if (!raw) return "other";
    return STATUS_BUCKET_MAP[raw] || STATUS_BUCKET_MAP[toStr(item.collectionStatus || item.status)] || "other";
  }
  function getReviewBodyText(item) {
    if (!item || typeof item !== "object") return "";
    return toStr(item.bodyMarkdown || item.bodyText || item.content || item.comment || item.shortComment || item.review);
  }
  function computeMedian(sortedNums) {
    if (!sortedNums.length) return 0;
    const mid = Math.floor(sortedNums.length / 2);
    if (sortedNums.length % 2 === 1) return sortedNums[mid];
    return roundTo((sortedNums[mid - 1] + sortedNums[mid]) / 2, 2);
  }
  function computeLongestMonthStreak(ymList) {
    if (!Array.isArray(ymList) || !ymList.length) {
      return { months: 0, startMonth: "", endMonth: "" };
    }
    const unique = Array.from(new Set(ymList.filter((s) => /^\d{4}-\d{2}$/.test(s)))).sort();
    if (!unique.length) return { months: 0, startMonth: "", endMonth: "" };
    const toMonthIndex = (ym) => {
      const [y, m] = ym.split("-").map(Number);
      return y * 12 + (m - 1);
    };
    let bestLen = 1;
    let bestStart = unique[0];
    let bestEnd = unique[0];
    let curLen = 1;
    let curStart = unique[0];
    let prevIdx = toMonthIndex(unique[0]);
    for (let i = 1; i < unique.length; i++) {
      const idx = toMonthIndex(unique[i]);
      if (idx === prevIdx + 1) {
        curLen += 1;
        if (curLen > bestLen) {
          bestLen = curLen;
          bestStart = curStart;
          bestEnd = unique[i];
        }
      } else {
        curLen = 1;
        curStart = unique[i];
      }
      prevIdx = idx;
    }
    return { months: bestLen, startMonth: bestStart, endMonth: bestEnd };
  }
  function classifyRatingStyle(avgRating, ratedCount) {
    if (ratedCount < 3) return "\u6837\u672C\u8F83\u5C11";
    if (avgRating >= 4.4) return "\u70ED\u60C5\u8D5E\u8D4F\u578B";
    if (avgRating >= 3.8) return "\u6E29\u548C\u504F\u9AD8\u578B";
    if (avgRating >= 3.2) return "\u5747\u8861\u5BA2\u89C2\u578B";
    if (avgRating >= 2.6) return "\u5BA1\u614E\u6311\u5254\u578B";
    return "\u4E25\u82DB\u5F71\u8BC4\u578B";
  }
  function analyzeArchive(rawItems, options = {}) {
    const list = Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === "object") : [];
    const filterYear = options.year ? Number(options.year) : null;
    const topN = Math.max(3, Math.min(50, Number(options.topN) || 15));
    const items = filterYear ? list.filter((item) => extractItemDateParts(item).year === filterYear) : list;
    const byMediaMap = /* @__PURE__ */ new Map();
    const ratingHist = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
    const myRatings = [];
    const doubanRatings = [];
    const yearlyMap = /* @__PURE__ */ new Map();
    const monthlyMap = /* @__PURE__ */ new Map();
    const calendarMonthCounts = Array.from({ length: 12 }, (_, i) => ({ month: i + 1, count: 0 }));
    const tagMap = /* @__PURE__ */ new Map();
    const creatorMap = /* @__PURE__ */ new Map();
    const decadeMap = /* @__PURE__ */ new Map();
    const contrasts = [];
    const longTexts = [];
    let commentedCount = 0;
    let totalCommentChars = 0;
    let privateCount = 0;
    let firstDate = "";
    let lastDate = "";
    const ensureMediaBucket = (media) => {
      if (!byMediaMap.has(media)) {
        const meta = ANALYTICS_MEDIA_META[media] || ANALYTICS_MEDIA_META.other;
        byMediaMap.set(media, {
          media,
          label: meta.label,
          color: meta.color,
          count: 0,
          share: 0,
          status: { wish: 0, do: 0, collect: 0, other: 0 },
          ratedCount: 0,
          ratingSum: 0,
          avgRating: 0,
          doubanRatedCount: 0,
          doubanRatingSum: 0,
          avgDoubanRating: 0,
          commentedCount: 0
        });
      }
      return byMediaMap.get(media);
    };
    for (const item of items) {
      const media = resolveAnalyticsMedia(item);
      const bucket = ensureMediaBucket(media);
      bucket.count += 1;
      const statusBucket = resolveStatusBucket(item);
      bucket.status[statusBucket] = (bucket.status[statusBucket] || 0) + 1;
      if (item.visibility === "private" || item.isPrivate === true) {
        privateCount += 1;
      }
      const myRating = parseMyRating(item);
      if (myRating !== null) {
        ratingHist[myRating] += 1;
        myRatings.push(myRating);
        bucket.ratedCount += 1;
        bucket.ratingSum += myRating;
      }
      const dbRating = parseDoubanRating(item);
      if (dbRating !== null) {
        doubanRatings.push(dbRating);
        bucket.doubanRatedCount += 1;
        bucket.doubanRatingSum += dbRating;
      }
      const bodyText = getReviewBodyText(item);
      if (bodyText) {
        commentedCount += 1;
        bucket.commentedCount += 1;
        totalCommentChars += bodyText.length;
        if (bodyText.length >= 40) {
          longTexts.push({
            title: toStr(item.title || item.subjectTitle) || "\uFF08\u65E0\u6807\u9898\uFF09",
            media,
            mediaLabel: bucket.label,
            chars: bodyText.length,
            myRating,
            date: extractItemDateParts(item).isoDate,
            url: toStr(item.url || item.doubanUrl),
            excerpt: bodyText.slice(0, 120).replace(/\s+/g, " ")
          });
        }
      }
      if (myRating !== null && dbRating !== null) {
        const scaledMy = myRating * 2;
        const delta = roundTo(scaledMy - dbRating, 1);
        contrasts.push({
          title: toStr(item.title) || "\uFF08\u65E0\u6807\u9898\uFF09",
          media,
          mediaLabel: bucket.label,
          myRating,
          doubanRating: dbRating,
          delta,
          date: extractItemDateParts(item).isoDate,
          url: toStr(item.url || item.doubanUrl),
          comment: toStr(item.comment || item.shortComment).slice(0, 100)
        });
      }
      const dateParts = extractItemDateParts(item);
      if (dateParts.isoDate) {
        if (!firstDate || dateParts.isoDate < firstDate) firstDate = dateParts.isoDate;
        if (!lastDate || dateParts.isoDate > lastDate) lastDate = dateParts.isoDate;
      }
      if (dateParts.year) {
        if (!yearlyMap.has(dateParts.year)) {
          yearlyMap.set(dateParts.year, {
            year: dateParts.year,
            total: 0,
            byMedia: {},
            ratedCount: 0,
            ratingSum: 0,
            avgRating: 0,
            commentedCount: 0
          });
        }
        const yRow = yearlyMap.get(dateParts.year);
        yRow.total += 1;
        yRow.byMedia[media] = (yRow.byMedia[media] || 0) + 1;
        if (myRating !== null) {
          yRow.ratedCount += 1;
          yRow.ratingSum += myRating;
        }
        if (bodyText) yRow.commentedCount += 1;
      }
      if (dateParts.ym) {
        if (!monthlyMap.has(dateParts.ym)) {
          monthlyMap.set(dateParts.ym, {
            month: dateParts.ym,
            year: dateParts.year,
            monthNum: dateParts.month,
            count: 0,
            byMedia: {}
          });
        }
        const mRow = monthlyMap.get(dateParts.ym);
        mRow.count += 1;
        mRow.byMedia[media] = (mRow.byMedia[media] || 0) + 1;
      }
      if (dateParts.month && dateParts.month >= 1 && dateParts.month <= 12) {
        calendarMonthCounts[dateParts.month - 1].count += 1;
      }
      for (const tag of extractItemTags(item)) {
        if (!tagMap.has(tag)) {
          tagMap.set(tag, { tag, count: 0, byMedia: {}, ratedCount: 0, ratingSum: 0, avgRating: 0, weight: 0 });
        }
        const tRow = tagMap.get(tag);
        tRow.count += 1;
        tRow.byMedia[media] = (tRow.byMedia[media] || 0) + 1;
        if (myRating !== null) {
          tRow.ratedCount += 1;
          tRow.ratingSum += myRating;
        }
      }
      for (const creator of extractItemCreators(item)) {
        if (!creatorMap.has(creator)) {
          creatorMap.set(creator, {
            name: creator,
            count: 0,
            medias: /* @__PURE__ */ new Set(),
            ratedCount: 0,
            ratingSum: 0,
            avgRating: 0,
            titles: []
          });
        }
        const cRow = creatorMap.get(creator);
        cRow.count += 1;
        cRow.medias.add(media);
        if (myRating !== null) {
          cRow.ratedCount += 1;
          cRow.ratingSum += myRating;
        }
        const title = toStr(item.title);
        if (title && cRow.titles.length < 5 && !cRow.titles.includes(title)) {
          cRow.titles.push(title);
        }
      }
      const releaseYear = extractReleaseYear(item);
      if (releaseYear) {
        const decadeStart = Math.floor(releaseYear / 10) * 10;
        const key = `${decadeStart}s`;
        if (!decadeMap.has(key)) {
          decadeMap.set(key, { decade: key, decadeStart, count: 0, ratedCount: 0, ratingSum: 0, avgRating: 0 });
        }
        const dRow = decadeMap.get(key);
        dRow.count += 1;
        if (myRating !== null) {
          dRow.ratedCount += 1;
          dRow.ratingSum += myRating;
        }
      }
    }
    const total = items.length;
    const byMedia = [];
    for (const media of [...ANALYTICS_MEDIA_ORDER, "other"]) {
      const b = byMediaMap.get(media);
      if (!b || b.count === 0) continue;
      b.share = total > 0 ? roundTo(b.count / total * 100, 1) : 0;
      b.avgRating = b.ratedCount > 0 ? roundTo(b.ratingSum / b.ratedCount, 2) : 0;
      b.avgDoubanRating = b.doubanRatedCount > 0 ? roundTo(b.doubanRatingSum / b.doubanRatedCount, 2) : 0;
      delete b.ratingSum;
      delete b.doubanRatingSum;
      byMedia.push(b);
    }
    myRatings.sort((a, b) => a - b);
    const avgMyRating = myRatings.length ? roundTo(myRatings.reduce((s, n) => s + n, 0) / myRatings.length, 2) : 0;
    const medianMyRating = computeMedian(myRatings);
    const avgDoubanRating = doubanRatings.length ? roundTo(doubanRatings.reduce((s, n) => s + n, 0) / doubanRatings.length, 2) : 0;
    const ratingDistribution = [5, 4, 3, 2, 1].map((star) => ({
      star,
      count: ratingHist[star],
      percent: myRatings.length ? roundTo(ratingHist[star] / myRatings.length * 100, 1) : 0
    }));
    const yearlyTimeline = Array.from(yearlyMap.values()).sort((a, b) => a.year - b.year).map((y) => ({
      year: y.year,
      total: y.total,
      byMedia: y.byMedia,
      ratedCount: y.ratedCount,
      avgRating: y.ratedCount > 0 ? roundTo(y.ratingSum / y.ratedCount, 2) : 0,
      commentedCount: y.commentedCount
    }));
    const monthlyHeatmap = Array.from(monthlyMap.values()).sort((a, b) => a.month.localeCompare(b.month));
    const peakYear = yearlyTimeline.reduce((best, cur) => !best || cur.total > best.total ? cur : best, null);
    const peakMonth = monthlyHeatmap.reduce((best, cur) => !best || cur.count > best.count ? cur : best, null);
    const streak = computeLongestMonthStreak(monthlyHeatmap.map((m) => m.month));
    const sortedTags = Array.from(tagMap.values()).sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
    const maxTagCount = sortedTags.length ? sortedTags[0].count : 1;
    const topTags = sortedTags.slice(0, topN).map((t) => ({
      tag: t.tag,
      count: t.count,
      byMedia: t.byMedia,
      avgRating: t.ratedCount > 0 ? roundTo(t.ratingSum / t.ratedCount, 2) : 0,
      weight: roundTo(t.count / maxTagCount, 2)
    }));
    const topCreators = Array.from(creatorMap.values()).sort((a, b) => b.count - a.count || b.ratingSum - a.ratingSum || a.name.localeCompare(b.name)).slice(0, topN).map((c) => ({
      name: c.name,
      count: c.count,
      medias: Array.from(c.medias),
      avgRating: c.ratedCount > 0 ? roundTo(c.ratingSum / c.ratedCount, 2) : 0,
      titles: c.titles
    }));
    const decadesDistribution = Array.from(decadeMap.values()).sort((a, b) => a.decadeStart - b.decadeStart).map((d) => ({
      decade: d.decade,
      decadeStart: d.decadeStart,
      count: d.count,
      avgRating: d.ratedCount > 0 ? roundTo(d.ratingSum / d.ratedCount, 2) : 0
    }));
    const underratedGems = contrasts.filter((c) => c.myRating >= 4 && c.delta >= 1).sort((a, b) => b.delta - a.delta || b.myRating - a.myRating).slice(0, 10);
    const overratedDissent = contrasts.filter((c) => c.myRating <= 3 && c.delta <= -1.5).sort((a, b) => a.delta - b.delta || a.myRating - b.myRating).slice(0, 10);
    const consensusFavorites = contrasts.filter((c) => c.myRating === 5 && c.doubanRating >= 8.5).sort((a, b) => b.doubanRating - a.doubanRating).slice(0, 10);
    const topLongestReviews = longTexts.sort((a, b) => b.chars - a.chars).slice(0, 10);
    return {
      filterYear,
      overview: {
        total,
        ratedCount: myRatings.length,
        ratedRate: total > 0 ? roundTo(myRatings.length / total * 100, 1) : 0,
        commentedCount,
        commentedRate: total > 0 ? roundTo(commentedCount / total * 100, 1) : 0,
        totalCommentChars,
        privateCount,
        avgMyRating,
        medianMyRating,
        avgDoubanRating,
        ratingStyle: classifyRatingStyle(avgMyRating, myRatings.length),
        firstDate,
        lastDate,
        activeYears: yearlyTimeline.length,
        activeMonths: monthlyHeatmap.length,
        longestStreak: streak,
        peakYear: peakYear ? { year: peakYear.year, total: peakYear.total } : null,
        peakMonth: peakMonth ? { month: peakMonth.month, count: peakMonth.count } : null
      },
      byMedia,
      ratingDistribution,
      yearlyTimeline,
      monthlyHeatmap,
      calendarMonthCounts,
      topTags,
      topCreators,
      decadesDistribution,
      ratingContrasts: {
        comparedCount: contrasts.length,
        underratedGems,
        overratedDissent,
        consensusFavorites
      },
      topLongestReviews
    };
  }
  function renderRatingBarChartSvg(ratingDistribution, options = {}) {
    const rows = Array.isArray(ratingDistribution) ? ratingDistribution : [];
    const width = Number(options.width) || 360;
    const barH = 22;
    const gap = 10;
    const padTop = 14;
    const padBottom = 14;
    const labelW = 64;
    const valueW = 74;
    const trackW = Math.max(80, width - labelW - valueW - 16);
    const height = padTop + rows.length * (barH + gap) - gap + padBottom;
    const maxCount = Math.max(1, ...rows.map((r) => Number(r.count) || 0));
    const colors = { 5: "#16a34a", 4: "#22c55e", 3: "#eab308", 2: "#f97316", 1: "#ef4444" };
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="\u8BC4\u5206\u5206\u5E03\u56FE">`
    ];
    rows.forEach((row, idx) => {
      const y = padTop + idx * (barH + gap);
      const count = Number(row.count) || 0;
      const pct = Number(row.percent) || 0;
      const w = count > 0 ? Math.max(4, Math.round(count / maxCount * trackW)) : 0;
      const color = colors[row.star] || "#3b82f6";
      const stars = "\u2605".repeat(Math.max(1, Math.min(5, Number(row.star) || 1)));
      parts.push(
        `<text x="4" y="${y + 15}" font-size="12" fill="currentColor" opacity="0.85">${escapeXml(stars)}</text>`,
        `<rect x="${labelW}" y="${y + 2}" width="${trackW}" height="${barH - 4}" rx="4" fill="currentColor" opacity="0.08"/>`,
        w > 0 ? `<rect x="${labelW}" y="${y + 2}" width="${w}" height="${barH - 4}" rx="4" fill="${color}"/>` : "",
        `<text x="${labelW + trackW + 8}" y="${y + 15}" font-size="11" fill="currentColor" opacity="0.75">${count} (${pct}%)</text>`
      );
    });
    parts.push("</svg>");
    return parts.join("");
  }
  function renderYearlyTrendSvg(yearlyTimeline, options = {}) {
    const rows = Array.isArray(yearlyTimeline) ? yearlyTimeline.slice(-14) : [];
    const width = Number(options.width) || 480;
    const height = Number(options.height) || 190;
    if (!rows.length) {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="\u5E74\u5EA6\u8D8B\u52BF\u56FE"><text x="${width / 2}" y="${height / 2}" text-anchor="middle" font-size="13" fill="currentColor" opacity="0.5">\u6682\u65E0\u5E26\u65E5\u671F\u7684\u5E74\u5EA6\u8BB0\u5F55</text></svg>`;
    }
    const padX = 20;
    const padTop = 26;
    const padBottom = 30;
    const plotW = width - padX * 2;
    const plotH = height - padTop - padBottom;
    const maxVal = Math.max(1, ...rows.map((r) => Number(r.total) || 0));
    const slotW = plotW / rows.length;
    const barW = Math.max(10, Math.min(34, Math.floor(slotW * 0.62)));
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="100%" role="img" aria-label="\u5E74\u5EA6\u6D3B\u8DC3\u8D8B\u52BF\u56FE">`,
      `<line x1="${padX}" y1="${padTop + plotH}" x2="${width - padX}" y2="${padTop + plotH}" stroke="currentColor" stroke-opacity="0.18"/>`
    ];
    rows.forEach((row, idx) => {
      const val = Number(row.total) || 0;
      const h = val > 0 ? Math.max(4, Math.round(val / maxVal * plotH)) : 0;
      const cx = padX + idx * slotW + slotW / 2;
      const x = Math.round(cx - barW / 2);
      const y = padTop + plotH - h;
      parts.push(
        `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="4" fill="#1b7f4b" opacity="0.88"><title>${escapeXml(row.year)} \u5E74\uFF1A${val} \u6761</title></rect>`,
        `<text x="${cx}" y="${Math.max(14, y - 6)}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.8">${val}</text>`,
        `<text x="${cx}" y="${padTop + plotH + 16}" text-anchor="middle" font-size="10" fill="currentColor" opacity="0.7">${escapeXml(String(row.year).slice(-2))}</text>`
      );
    });
    parts.push("</svg>");
    return parts.join("");
  }
  function renderMediaDonutSvg(byMedia, options = {}) {
    const rows = Array.isArray(byMedia) ? byMedia.filter((r2) => r2.count > 0) : [];
    const size = Number(options.size) || 176;
    const cx = size / 2;
    const cy = size / 2;
    const r = size * 0.36;
    const strokeW = size * 0.14;
    const circumference = 2 * Math.PI * r;
    const total = rows.reduce((s, item) => s + item.count, 0);
    const parts = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="\u5A92\u4F53\u5360\u6BD4\u73AF\u5F62\u56FE">`,
      `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-opacity="0.08" stroke-width="${strokeW}"/>`
    ];
    let offset = 0;
    for (const row of rows) {
      const frac = total > 0 ? row.count / total : 0;
      const segLen = frac * circumference;
      parts.push(
        `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${escapeXml(row.color)}" stroke-width="${strokeW}" stroke-dasharray="${roundTo(segLen, 2)} ${roundTo(circumference - segLen, 2)}" stroke-dashoffset="${roundTo(-offset, 2)}" transform="rotate(-90 ${cx} ${cy})"><title>${escapeXml(row.label)}\uFF1A${row.count} \u6761 (${row.share}%)</title></circle>`
      );
      offset += segLen;
    }
    parts.push(
      `<text x="${cx}" y="${cy - 2}" text-anchor="middle" font-size="20" font-weight="700" fill="currentColor">${total}</text>`,
      `<text x="${cx}" y="${cy + 16}" text-anchor="middle" font-size="11" fill="currentColor" opacity="0.65">\u603B\u6761\u76EE</text>`,
      "</svg>"
    );
    return parts.join("");
  }
  function renderAnalyticsSvgCharts(stats) {
    const safe = stats && typeof stats === "object" ? stats : analyzeArchive([]);
    return {
      ratingBarSvg: renderRatingBarChartSvg(safe.ratingDistribution),
      yearlyTrendSvg: renderYearlyTrendSvg(safe.yearlyTimeline),
      mediaDonutSvg: renderMediaDonutSvg(safe.byMedia)
    };
  }
  function generateCultureReportMarkdown(rawItems, options = {}) {
    const stats = analyzeArchive(rawItems, options);
    const ov = stats.overview;
    const title = options.title || (stats.filterYear ? `${stats.filterYear} \u5E74\u8C46\u74E3\u4E66\u5F71\u97F3\u5E74\u5EA6\u6587\u5316\u6863\u6848` : "\u4E2A\u4EBA\u8C46\u74E3\u4E66\u5F71\u97F3\u6587\u5316\u6863\u6848\u7EDF\u8BA1\u62A5\u544A");
    const lines = [];
    lines.push(`# ${title}`);
    lines.push("");
    lines.push(`- \u751F\u6210\u65F6\u95F4\uFF1A${options.generatedAt || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`);
    lines.push(`- \u6536\u5F55\u603B\u8BA1\uFF1A**${ov.total}** \u6761\uFF08\u5DF2\u8BC4\u5206 ${ov.ratedCount} \u6761 / \u5360\u6BD4 ${ov.ratedRate}%\uFF0C\u542B\u77ED\u8BC4\u6216\u6B63\u6587 ${ov.commentedCount} \u6761 / \u7D2F\u8BA1 ${ov.totalCommentChars} \u5B57\uFF09`);
    if (ov.firstDate && ov.lastDate) {
      lines.push(`- \u65F6\u95F4\u8DE8\u5EA6\uFF1A${ov.firstDate} \u81F3 ${ov.lastDate}\uFF08\u8986\u76D6 ${ov.activeYears} \u4E2A\u5E74\u4EFD / ${ov.activeMonths} \u4E2A\u6D3B\u8DC3\u6708\u4EFD\uFF09`);
    }
    if (ov.ratedCount > 0) {
      lines.push(`- \u8BC4\u5206\u753B\u50CF\uFF1A\u6211\u7684\u5747\u5206 **${ov.avgMyRating} / 5**\uFF08\u4E2D\u4F4D\u6570 ${ov.medianMyRating}\uFF0C${ov.ratingStyle}\uFF09\uFF1B\u540C\u671F\u8C46\u74E3\u5747\u5206 ${ov.avgDoubanRating || "\u2014"} / 10`);
    }
    if (ov.longestStreak && ov.longestStreak.months > 1) {
      lines.push(`- \u6700\u957F\u8FDE\u7EED\u6253\u5361\uFF1A**${ov.longestStreak.months} \u4E2A\u6708**\uFF08${ov.longestStreak.startMonth} ~ ${ov.longestStreak.endMonth}\uFF09`);
    }
    if (ov.peakYear) {
      lines.push(`- \u6700\u6D3B\u8DC3\u5E74\u4EFD\uFF1A**${ov.peakYear.year} \u5E74**\uFF08${ov.peakYear.total} \u6761\uFF09`);
    }
    if (ov.privateCount > 0) {
      lines.push(`- \u79C1\u5BC6\u6761\u76EE\uFF08\u4EC5\u81EA\u5DF1\u53EF\u89C1\uFF09\uFF1A${ov.privateCount} \u6761`);
    }
    lines.push("");
    if (stats.byMedia.length) {
      lines.push("## \u4E00\u3001\u5A92\u4F53\u6784\u6210\u4E0E\u72B6\u6001\u5206\u5E03");
      lines.push("");
      lines.push("| \u5A92\u4F53 | \u603B\u6570 | \u5360\u6BD4 | \u5DF2\u5B8C\u6210 | \u8FDB\u884C\u4E2D | \u610F\u5411 | \u6211\u7684\u5747\u5206 | \u8C46\u74E3\u5747\u5206 |");
      lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
      for (const m of stats.byMedia) {
        lines.push(
          `| ${m.label} | ${m.count} | ${m.share}% | ${m.status.collect} | ${m.status.do} | ${m.status.wish} | ${m.avgRating || "\u2014"} | ${m.avgDoubanRating || "\u2014"} |`
        );
      }
      lines.push("");
    }
    if (ov.ratedCount > 0) {
      lines.push("## \u4E8C\u3001\u8BC4\u5206\u5206\u5E03");
      lines.push("");
      for (const r of stats.ratingDistribution) {
        const bar = "\u2588".repeat(Math.round(r.percent / 5));
        lines.push(`- ${"\u2605".repeat(r.star)}${"\u2606".repeat(5 - r.star)}\uFF1A${r.count} \u6761\uFF08${r.percent}%\uFF09 ${bar}`);
      }
      lines.push("");
    }
    if (stats.yearlyTimeline.length) {
      lines.push("## \u4E09\u3001\u5E74\u5EA6\u6D3B\u8DC3\u8D8B\u52BF");
      lines.push("");
      lines.push("| \u5E74\u4EFD | \u6761\u6570 | \u5DF2\u8BC4\u5206 | \u6211\u7684\u5747\u5206 | \u542B\u8BC4\u8BBA/\u6B63\u6587 |");
      lines.push("| --- | ---: | ---: | ---: | ---: |");
      for (const y of stats.yearlyTimeline) {
        lines.push(`| ${y.year} | ${y.total} | ${y.ratedCount} | ${y.avgRating || "\u2014"} | ${y.commentedCount} |`);
      }
      lines.push("");
    }
    if (stats.topTags.length) {
      lines.push("## \u56DB\u3001\u9AD8\u9891\u4E2A\u4EBA\u6807\u7B7E");
      lines.push("");
      lines.push(stats.topTags.map((t) => `\`#${t.tag}\` (${t.count})`).join(" \xB7 "));
      lines.push("");
    }
    if (stats.topCreators.length) {
      lines.push("## \u4E94\u3001\u9AD8\u9891\u521B\u4F5C\u8005\uFF08\u4F5C\u8005 / \u5BFC\u6F14 / \u97F3\u4E50\u4EBA / \u5F00\u53D1\u5546\uFF09");
      lines.push("");
      lines.push("| \u521B\u4F5C\u8005 | \u4F5C\u54C1\u6570 | \u6211\u7684\u5747\u5206 | \u4EE3\u8868\u4F5C\u54C1 |");
      lines.push("| --- | ---: | ---: | --- |");
      for (const c of stats.topCreators.slice(0, 12)) {
        lines.push(`| ${c.name} | ${c.count} | ${c.avgRating || "\u2014"} | ${c.titles.slice(0, 3).join(" / ")} |`);
      }
      lines.push("");
    }
    const rc = stats.ratingContrasts;
    if (rc.consensusFavorites.length || rc.underratedGems.length || rc.overratedDissent.length) {
      lines.push("## \u516D\u3001\u8BC4\u5206\u6D1E\u5BDF");
      lines.push("");
      if (rc.consensusFavorites.length) {
        lines.push("### \u795E\u4F5C\u5171\u8BC6\uFF08\u6211\u6253 5 \u661F & \u8C46\u74E3 \u2265 8.5\uFF09");
        for (const x of rc.consensusFavorites.slice(0, 5)) {
          lines.push(`- **${x.title}**\uFF08${x.mediaLabel}\uFF0C\u8C46\u74E3 ${x.doubanRating}\uFF09`);
        }
        lines.push("");
      }
      if (rc.underratedGems.length) {
        lines.push("### \u79C1\u85CF\u5B9D\u85CF\uFF08\u6211\u7684\u8BC4\u5206\u663E\u8457\u9AD8\u4E8E\u8C46\u74E3\u5927\u4F17\u5747\u5206\uFF09");
        for (const x of rc.underratedGems.slice(0, 5)) {
          lines.push(`- **${x.title}**\uFF08${x.mediaLabel}\uFF0C\u6211 ${x.myRating}\u2605 / \u8C46\u74E3 ${x.doubanRating}\uFF0C\u5DEE\u503C +${x.delta}\uFF09`);
        }
        lines.push("");
      }
      if (rc.overratedDissent.length) {
        lines.push("### \u9006\u98CE\u62D4\u8349\uFF08\u8C46\u74E3\u9AD8\u5206\u4F46\u6211\u7ED9\u5206\u514B\u5236\uFF09");
        for (const x of rc.overratedDissent.slice(0, 5)) {
          lines.push(`- **${x.title}**\uFF08${x.mediaLabel}\uFF0C\u6211 ${x.myRating}\u2605 / \u8C46\u74E3 ${x.doubanRating}\uFF0C\u5DEE\u503C ${x.delta}\uFF09`);
        }
        lines.push("");
      }
    }
    if (stats.decadesDistribution.length) {
      lines.push("## \u4E03\u3001\u4F5C\u54C1\u5E74\u4EE3\u5206\u5E03");
      lines.push("");
      lines.push(stats.decadesDistribution.map((d) => `${d.decade}\uFF1A${d.count} \u90E8`).join(" | "));
      lines.push("");
    }
    return lines.join("\n");
  }

  // src/html-gallery-builder.mjs
  var STATUS_LABEL_MAP = Object.freeze({
    book: { wish: "\u60F3\u8BFB", do: "\u5728\u8BFB", collect: "\u8BFB\u8FC7" },
    movie: { wish: "\u60F3\u770B", do: "\u5728\u770B", collect: "\u770B\u8FC7" },
    music: { wish: "\u60F3\u542C", do: "\u5728\u542C", collect: "\u542C\u8FC7" },
    game: { wish: "\u60F3\u73A9", do: "\u5728\u73A9", collect: "\u73A9\u8FC7" },
    drama: { wish: "\u60F3\u770B", do: "\u5728\u770B", collect: "\u770B\u8FC7" }
  });
  var STATUS_CODE_ALIASES = Object.freeze({
    wish: "wish",
    \u60F3\u8BFB: "wish",
    \u60F3\u770B: "wish",
    \u60F3\u542C: "wish",
    \u60F3\u73A9: "wish",
    do: "do",
    \u5728\u8BFB: "do",
    \u5728\u770B: "do",
    \u5728\u542C: "do",
    \u5728\u73A9: "do",
    collect: "collect",
    \u8BFB\u8FC7: "collect",
    \u770B\u8FC7: "collect",
    \u542C\u8FC7: "collect",
    \u73A9\u8FC7: "collect"
  });
  function toStr2(value) {
    if (value === null || value === void 0) return "";
    return String(value).trim();
  }
  function escapeHtml(raw) {
    return String(raw ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function escapeJsonForScript(data) {
    return JSON.stringify(data).replace(/</g, "\\u003c").replace(/>/g, "\\u003e").replace(/&/g, "\\u0026").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  }
  function sanitizeHttpUrl(rawUrl) {
    const s = toStr2(rawUrl);
    if (!s) return "";
    try {
      const u = new URL(s);
      if (u.protocol === "https:" || u.protocol === "http:") {
        return u.href;
      }
      return "";
    } catch (_) {
      return "";
    }
  }
  function resolveStatusInfo(item, media) {
    const raw = toStr2(item.collectionStatus || item.status || item.mode);
    const code = STATUS_CODE_ALIASES[raw.toLowerCase()] || STATUS_CODE_ALIASES[raw] || "";
    const table = STATUS_LABEL_MAP[media];
    if (code && table && table[code]) {
      return { code, label: table[code] };
    }
    if (raw && !["pending", "completed", "failed", "skipped"].includes(raw.toLowerCase())) {
      return { code: code || "other", label: raw };
    }
    return { code: "", label: "" };
  }
  function collectExtraMeta(item, media) {
    const pairs = [];
    const push = (label, val) => {
      const s = Array.isArray(val) ? val.filter(Boolean).join(" / ") : toStr2(val);
      if (s) pairs.push([label, s]);
    };
    if (media === "book") {
      push("\u51FA\u7248\u793E", item.publisher);
      push("\u51FA\u7248\u5E74", item.publishDate || item.year);
      push("\u9875\u6570", item.pages);
      push("\u5B9A\u4EF7", item.price);
      push("\u88C5\u5E27", item.binding);
      push("ISBN", item.isbn);
      push("\u8BD1\u8005", item.translator);
    } else if (media === "movie") {
      push("\u5BFC\u6F14", item.director);
      push("\u7F16\u5267", item.writer);
      push("\u4E3B\u6F14", item.actors || item.cast);
      push("\u7C7B\u578B", item.genres || item.genre);
      push("\u5730\u533A", item.region || item.country);
      push("\u4E0A\u6620", item.releaseDate || item.year);
      push("\u7247\u957F", item.runtime || item.duration);
      push("IMDb", item.imdb);
    } else if (media === "music") {
      push("\u8868\u6F14\u8005", item.performer || item.author);
      push("\u6D41\u6D3E", item.genre || item.genres);
      push("\u53D1\u884C\u65F6\u95F4", item.releaseDate || item.publishDate || item.year);
      push("\u51FA\u7248\u8005", item.publisher);
      push("\u4ECB\u8D28", item.medium);
      push("\u5531\u7247\u6570", item.discCount);
    } else if (media === "game") {
      push("\u5E73\u53F0", item.platforms || item.platform);
      push("\u7C7B\u578B", item.genres || item.genre);
      push("\u5F00\u53D1\u5546", item.developer);
      push("\u53D1\u884C\u5546", item.publisher);
      push("\u53D1\u884C\u65E5\u671F", item.releaseDate || item.year);
      push("\u522B\u540D", item.aliases);
    } else if (media === "drama") {
      push("\u5BFC\u6F14", item.director);
      push("\u7F16\u5267", item.writer);
      push("\u4E3B\u6F14", item.actors || item.cast);
      push("\u5267\u56E2", item.troupe || item.producer);
      push("\u5267\u573A", item.venue);
      push("\u7C7B\u578B", item.genres || item.genre);
      push("\u9996\u6F14\u65E5\u671F", item.premiereDate || item.releaseDate || item.year);
    } else if (media === "review") {
      push("\u5173\u8054\u6761\u76EE", item.subjectTitle);
      push("\u6761\u76EE\u5206\u7C7B", item.subjectMediaLabel || item.subjectMedia);
      push("\u6709\u7528\u6570", item.usefulCount);
      push("\u56DE\u5E94\u6570", item.replyCount);
      if (item.hasSpoiler) push("\u5267\u900F\u63D0\u793A", "\u542B\u5267\u900F");
    } else if (media === "note") {
      push("\u53D1\u5E03\u65F6\u95F4", item.publishedAt || item.dateText);
      push("\u5206\u7C7B", item.category);
    } else if (media === "broadcast") {
      push("\u52A8\u6001\u7C7B\u578B", item.activityLabel || item.activity);
      if (item.repost && item.repost.author) {
        push("\u8F6C\u64AD\u81EA", item.repost.author);
      }
    }
    return pairs;
  }
  function normalizeGalleryItem(item, index = 0) {
    const safe = item && typeof item === "object" ? item : {};
    const media = resolveAnalyticsMedia(safe);
    const meta = ANALYTICS_MEDIA_META[media] || ANALYTICS_MEDIA_META.other;
    const dateParts = extractItemDateParts(safe);
    const statusInfo = resolveStatusInfo(safe, media);
    const creators = extractItemCreators(safe);
    const tags = extractItemTags(safe);
    const myRating = parseMyRating(safe);
    const doubanRating = parseDoubanRating(safe);
    const releaseYear = extractReleaseYear(safe);
    let title = toStr2(safe.title || safe.subjectTitle);
    if (!title && media === "broadcast") {
      const snippet = toStr2(safe.text || safe.bodyText || safe.content).replace(/\s+/g, " ");
      title = snippet ? snippet.length > 48 ? `${snippet.slice(0, 48)}\u2026` : snippet : "\u8C46\u74E3\u5E7F\u64AD";
    }
    if (!title) title = `\u672A\u547D\u540D${meta.label} #${index + 1}`;
    const comment = toStr2(safe.comment || safe.shortComment || safe.review);
    const body = toStr2(safe.bodyMarkdown || safe.bodyText || safe.text || safe.content);
    const summary = toStr2(safe.summary || safe.intro || safe.description);
    const cover = sanitizeHttpUrl(safe.cover || safe.coverUrl || safe.image || (Array.isArray(safe.images) ? safe.images[0] : ""));
    const url = sanitizeHttpUrl(safe.url || safe.doubanUrl || safe.permalink);
    const visibility = safe.visibility === "private" || safe.isPrivate === true ? "private" : "public";
    return {
      id: toStr2(safe.subjectId || safe.id || `${media}-${index + 1}`),
      media,
      mediaLabel: meta.label,
      mediaColor: meta.color,
      mediaShort: meta.short,
      title,
      subtitle: toStr2(safe.subtitle || safe.originalTitle || safe.subjectTitle),
      creators,
      status: statusInfo.code,
      statusLabel: statusInfo.label,
      myRating,
      doubanRating,
      date: dateParts.isoDate,
      year: dateParts.year,
      releaseYear,
      tags,
      comment,
      body: body && body !== comment ? body : "",
      summary,
      cover,
      url,
      visibility,
      extra: collectExtraMeta(safe, media)
    };
  }
  function buildCssStyles() {
    return `
:root {
  --bg: #f6f7f9;
  --surface: #ffffff;
  --surface-alt: #f1f5f9;
  --text: #182230;
  --text-muted: #5b6778;
  --border: #e2e8f0;
  --accent: #1b7f4b;
  --accent-soft: #e6f4ec;
  --star: #f59e0b;
  --shadow: 0 2px 10px rgba(15, 23, 42, 0.06);
  --shadow-lg: 0 18px 40px rgba(15, 23, 42, 0.18);
  --radius: 12px;
}
[data-theme="dark"] {
  --bg: #0f141c;
  --surface: #171f2b;
  --surface-alt: #1f2a3a;
  --text: #edf2f7;
  --text-muted: #9aa7b8;
  --border: #2a374b;
  --accent: #34d399;
  --accent-soft: rgba(52, 211, 153, 0.14);
  --star: #fbbf24;
  --shadow: 0 2px 12px rgba(0, 0, 0, 0.35);
  --shadow-lg: 0 20px 50px rgba(0, 0, 0, 0.55);
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  background: var(--bg);
  color: var(--text);
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif;
  line-height: 1.55;
  -webkit-font-smoothing: antialiased;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
button, input, select { font: inherit; color: inherit; }

.topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
  backdrop-filter: blur(8px);
}
.topbar-inner {
  max-width: 1280px;
  margin: 0 auto;
  padding: 14px 20px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.brand {
  display: flex;
  align-items: center;
  gap: 10px;
}
.brand-badge {
  width: 34px;
  height: 34px;
  border-radius: 9px;
  background: var(--accent);
  color: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-weight: 800;
  font-size: 16px;
}
.brand-title {
  margin: 0;
  font-size: 17px;
  font-weight: 700;
}
.brand-sub {
  font-size: 12px;
  color: var(--text-muted);
}
.top-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.mode-switch {
  display: inline-flex;
  background: var(--surface-alt);
  border: 1px solid var(--border);
  border-radius: 9px;
  padding: 3px;
}
.mode-btn {
  border: none;
  background: transparent;
  padding: 6px 14px;
  border-radius: 7px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-muted);
}
.mode-btn.active {
  background: var(--surface);
  color: var(--accent);
  box-shadow: var(--shadow);
}
.icon-btn {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 8px;
  padding: 7px 12px;
  cursor: pointer;
  font-size: 13px;
  font-weight: 500;
}
.icon-btn:hover { background: var(--surface-alt); }

.container {
  max-width: 1280px;
  margin: 0 auto;
  padding: 20px;
}
.summary-strip {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 12px;
  margin-bottom: 18px;
}
.kpi-card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 14px 16px;
  box-shadow: var(--shadow);
}
.kpi-label {
  font-size: 12px;
  color: var(--text-muted);
}
.kpi-value {
  font-size: 24px;
  font-weight: 800;
  margin-top: 2px;
  letter-spacing: -0.02em;
}
.kpi-hint {
  font-size: 11px;
  color: var(--text-muted);
  margin-top: 2px;
}

.media-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 14px;
}
.tab-pill {
  border: 1px solid var(--border);
  background: var(--surface);
  padding: 6px 13px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.tab-pill.active {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
}
.tab-count {
  font-size: 11px;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(127, 127, 127, 0.14);
}
.tab-pill.active .tab-count {
  background: rgba(255, 255, 255, 0.24);
}

.toolbar {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: center;
  margin-bottom: 14px;
  box-shadow: var(--shadow);
}
.search-input {
  flex: 1 1 220px;
  border: 1px solid var(--border);
  background: var(--bg);
  border-radius: 8px;
  padding: 8px 12px;
  font-size: 13px;
  outline: none;
}
.search-input:focus { border-color: var(--accent); }
.filter-select {
  border: 1px solid var(--border);
  background: var(--bg);
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 13px;
}
.toolbar-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 12px;
  font-size: 13px;
  color: var(--text-muted);
}
.active-tag-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  margin-bottom: 14px;
}
.tag-chip {
  border: 1px solid var(--border);
  background: var(--surface);
  border-radius: 999px;
  padding: 3px 10px;
  font-size: 12px;
  cursor: pointer;
  color: var(--text-muted);
}
.tag-chip.active {
  background: var(--accent-soft);
  color: var(--accent);
  border-color: var(--accent);
  font-weight: 600;
}

.gallery-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 16px;
}
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  overflow: hidden;
  display: flex;
  flex-direction: column;
  cursor: pointer;
  box-shadow: var(--shadow);
  transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
}
.card:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-lg);
  border-color: var(--accent);
}
.card-cover {
  position: relative;
  height: 180px;
  background: var(--surface-alt);
  overflow: hidden;
  display: flex;
  align-items: center;
  justify-content: center;
}
.card-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.cover-fallback {
  width: 100%;
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  padding: 16px;
  text-align: center;
  color: #fff;
  font-weight: 700;
}
.cover-fallback-char {
  font-size: 40px;
  line-height: 1;
  opacity: 0.92;
  margin-bottom: 8px;
}
.cover-fallback-sub {
  font-size: 12px;
  opacity: 0.85;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.card-badges {
  position: absolute;
  top: 8px;
  left: 8px;
  right: 8px;
  display: flex;
  justify-content: space-between;
  gap: 6px;
  pointer-events: none;
}
.badge {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: 999px;
  color: #fff;
  background: rgba(15, 23, 42, 0.72);
  backdrop-filter: blur(4px);
}
.card-body {
  padding: 12px 14px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
}
.card-title {
  margin: 0;
  font-size: 15px;
  font-weight: 700;
  line-height: 1.35;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-creator {
  font-size: 12px;
  color: var(--text-muted);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.card-rating-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
}
.stars { color: var(--star); letter-spacing: 1px; font-weight: 700; }
.db-score { color: var(--text-muted); font-size: 11px; }
.card-comment {
  margin: 0;
  font-size: 12.5px;
  color: var(--text-muted);
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.card-footer {
  margin-top: auto;
  padding-top: 6px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--text-muted);
}
.card-tags {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.mini-tag {
  background: var(--surface-alt);
  border-radius: 4px;
  padding: 1px 6px;
  font-size: 11px;
  color: var(--text-muted);
}

.gallery-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.list-row {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 12px 16px;
  display: grid;
  grid-template-columns: 56px 1fr auto;
  gap: 14px;
  align-items: center;
  cursor: pointer;
  box-shadow: var(--shadow);
}
.list-row:hover { border-color: var(--accent); }
.list-thumb {
  width: 56px;
  height: 74px;
  border-radius: 7px;
  overflow: hidden;
  background: var(--surface-alt);
  display: flex;
  align-items: center;
  justify-content: center;
  color: #fff;
  font-weight: 700;
  font-size: 18px;
}
.list-thumb img { width: 100%; height: 100%; object-fit: cover; }

.load-more-wrap {
  text-align: center;
  margin: 24px 0 12px;
}
.load-more-btn {
  border: 1px solid var(--accent);
  background: var(--surface);
  color: var(--accent);
  font-weight: 600;
  padding: 9px 26px;
  border-radius: 999px;
  cursor: pointer;
}
.load-more-btn:hover { background: var(--accent-soft); }
.empty-state {
  text-align: center;
  padding: 56px 20px;
  background: var(--surface);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  color: var(--text-muted);
}

.analytics-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
  gap: 16px;
}
.panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 18px;
  box-shadow: var(--shadow);
}
.panel h3 {
  margin: 0 0 12px;
  font-size: 15px;
  font-weight: 700;
}
.donut-wrap {
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
}
.legend-list {
  flex: 1;
  min-width: 150px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}
.legend-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.legend-dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  display: inline-block;
  margin-right: 6px;
}
.rank-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  font-size: 13px;
}
.rank-item {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--border);
}
.rank-item:last-child { border-bottom: none; padding-bottom: 0; }

.modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(15, 23, 42, 0.62);
  display: none;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.modal-backdrop.open { display: flex; }
.modal-dialog {
  width: 100%;
  max-width: 720px;
  max-height: 88vh;
  overflow-y: auto;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 16px;
  box-shadow: var(--shadow-lg);
  padding: 22px;
}
.modal-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 14px;
  margin-bottom: 14px;
}
.modal-meta-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(190px, 1fr));
  gap: 8px 14px;
  background: var(--surface-alt);
  border-radius: 10px;
  padding: 12px 14px;
  margin: 14px 0;
  font-size: 12.5px;
}
.modal-body-text {
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 14px;
  line-height: 1.7;
  background: var(--bg);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin-top: 12px;
}
.modal-nav {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
}
.hidden { display: none !important; }

@media (max-width: 640px) {
  .topbar-inner { padding: 12px 14px; }
  .container { padding: 14px; }
  .gallery-grid { grid-template-columns: repeat(auto-fill, minmax(160px, 1fr)); gap: 12px; }
  .list-row { grid-template-columns: 46px 1fr; }
}
@media print {
  .topbar, .toolbar, .media-tabs, .active-tag-bar, .load-more-wrap, .modal-backdrop { display: none !important; }
  body { background: #fff; color: #000; }
  .card { break-inside: avoid; box-shadow: none; }
}
`;
  }
  function buildAnalyticsSectionHtml(stats) {
    const charts = renderAnalyticsSvgCharts(stats);
    const ov = stats.overview;
    const legendRows = stats.byMedia.map((m) => `
    <div class="legend-item">
      <span><span class="legend-dot" style="background:${escapeHtml(m.color)}"></span>${escapeHtml(m.label)}</span>
      <span><b>${m.count}</b> (${m.share}%)</span>
    </div>`).join("");
    const creatorRows = stats.topCreators.slice(0, 10).map((c) => `
    <li class="rank-item">
      <span><b>${escapeHtml(c.name)}</b> <span style="color:var(--text-muted);font-size:12px;">${escapeHtml(c.titles.slice(0, 2).join(" / "))}</span></span>
      <span>${c.count} \u90E8${c.avgRating ? ` \xB7 ${c.avgRating}\u2605` : ""}</span>
    </li>`).join("") || '<li style="color:var(--text-muted);">\u6682\u65E0\u521B\u4F5C\u8005\u7EDF\u8BA1</li>';
    const tagCloud = stats.topTags.slice(0, 24).map((t) => `
    <button type="button" class="tag-chip" data-analytics-tag="${escapeHtml(t.tag)}">#${escapeHtml(t.tag)} (${t.count})</button>
  `).join("") || '<span style="color:var(--text-muted);font-size:13px;">\u6682\u65E0\u4E2A\u4EBA\u6807\u7B7E</span>';
    const rc = stats.ratingContrasts;
    const gemsHtml = rc.underratedGems.slice(0, 6).map((x) => `
    <li class="rank-item">
      <span><b>${escapeHtml(x.title)}</b> (${escapeHtml(x.mediaLabel)})</span>
      <span>\u6211 ${x.myRating}\u2605 / \u8C46\u74E3 ${x.doubanRating} (+${x.delta})</span>
    </li>`).join("") || '<li style="color:var(--text-muted);">\u6682\u65E0\u9AD8\u53CD\u5DEE\u79C1\u85CF\u4F5C\u54C1</li>';
    const dissentHtml = rc.overratedDissent.slice(0, 6).map((x) => `
    <li class="rank-item">
      <span><b>${escapeHtml(x.title)}</b> (${escapeHtml(x.mediaLabel)})</span>
      <span>\u6211 ${x.myRating}\u2605 / \u8C46\u74E3 ${x.doubanRating} (${x.delta})</span>
    </li>`).join("") || '<li style="color:var(--text-muted);">\u6682\u65E0\u9006\u98CE\u62D4\u8349\u8BB0\u5F55</li>';
    const decadeHtml = stats.decadesDistribution.map((d) => `
    <li class="rank-item">
      <span><b>${escapeHtml(d.decade)}</b></span>
      <span>${d.count} \u90E8${d.avgRating ? ` \xB7 \u5747\u5206 ${d.avgRating}\u2605` : ""}</span>
    </li>`).join("") || '<li style="color:var(--text-muted);">\u6682\u65E0\u53D1\u884C\u5E74\u4EE3\u4FE1\u606F</li>';
    return `
    <section id="view-analytics" class="hidden" aria-label="\u4E2A\u4EBA\u6587\u5316\u6863\u6848\u7EDF\u8BA1\u770B\u677F">
      <div class="summary-strip">
        <div class="kpi-card">
          <div class="kpi-label">\u8BC4\u5206\u753B\u50CF</div>
          <div class="kpi-value">${ov.avgMyRating ? `${ov.avgMyRating}\u2605` : "\u2014"}</div>
          <div class="kpi-hint">${escapeHtml(ov.ratingStyle)} \xB7 \u5DF2\u8BC4 ${ov.ratedCount} \u6761</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u6587\u5B57\u6C89\u6DC0</div>
          <div class="kpi-value">${ov.totalCommentChars.toLocaleString("en-US")}</div>
          <div class="kpi-hint">${ov.commentedCount} \u6761\u542B\u77ED\u8BC4\u6216\u6B63\u6587</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u6700\u957F\u8FDE\u7EED\u6D3B\u8DC3</div>
          <div class="kpi-value">${ov.longestStreak && ov.longestStreak.months ? `${ov.longestStreak.months} \u6708` : "\u2014"}</div>
          <div class="kpi-hint">${ov.longestStreak && ov.longestStreak.startMonth ? `${escapeHtml(ov.longestStreak.startMonth)} ~ ${escapeHtml(ov.longestStreak.endMonth)}` : "\u6682\u65E0\u6708\u5EA6\u8FDE\u7EED\u8BB0\u5F55"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u6700\u6D3B\u8DC3\u5E74\u4EFD</div>
          <div class="kpi-value">${ov.peakYear ? `${ov.peakYear.year}` : "\u2014"}</div>
          <div class="kpi-hint">${ov.peakYear ? `\u5168\u5E74 ${ov.peakYear.total} \u6761\u8BB0\u5F55` : "\u6682\u65E0\u5E74\u4EFD\u6570\u636E"}</div>
        </div>
      </div>
      <div class="analytics-grid">
        <div class="panel">
          <h3>\u5A92\u4F53\u6784\u6210</h3>
          <div class="donut-wrap">
            <div>${charts.mediaDonutSvg}</div>
            <div class="legend-list">${legendRows}</div>
          </div>
        </div>
        <div class="panel">
          <h3>\u6211\u7684\u8BC4\u5206\u5206\u5E03</h3>
          <div>${charts.ratingBarSvg}</div>
        </div>
        <div class="panel">
          <h3>\u5E74\u5EA6\u6D3B\u8DC3\u8D8B\u52BF</h3>
          <div>${charts.yearlyTrendSvg}</div>
        </div>
        <div class="panel">
          <h3>\u9AD8\u9891\u4E2A\u4EBA\u6807\u7B7E\uFF08\u70B9\u51FB\u8DF3\u56DE\u753B\u5ECA\u7B5B\u9009\uFF09</h3>
          <div style="display:flex;flex-wrap:wrap;gap:6px;">${tagCloud}</div>
        </div>
        <div class="panel">
          <h3>\u9AD8\u9891\u521B\u4F5C\u8005 Top 10</h3>
          <ul class="rank-list">${creatorRows}</ul>
        </div>
        <div class="panel">
          <h3>\u4F5C\u54C1\u5E74\u4EE3\u5206\u5E03</h3>
          <ul class="rank-list">${decadeHtml}</ul>
        </div>
        <div class="panel">
          <h3>\u79C1\u85CF\u5B9D\u85CF\uFF08\u6211\u7ED9\u9AD8\u5206 \xB7 \u5927\u4F17\u504F\u4F4E\uFF09</h3>
          <ul class="rank-list">${gemsHtml}</ul>
        </div>
        <div class="panel">
          <h3>\u9006\u98CE\u62D4\u8349\uFF08\u5927\u4F17\u9AD8\u5206 \xB7 \u6211\u7ED9\u5206\u514B\u5236\uFF09</h3>
          <ul class="rank-list">${dissentHtml}</ul>
        </div>
      </div>
    </section>
  `;
  }
  function buildClientScript() {
    return `
(function () {
  var rawEl = document.getElementById('dbx-archive-data');
  if (!rawEl) return;
  var payload;
  try {
    payload = JSON.parse(rawEl.textContent || '{}');
  } catch (e) {
    return;
  }
  var ALL_ITEMS = Array.isArray(payload.items) ? payload.items : [];
  var MEDIA_ORDER = Array.isArray(payload.mediaOrder) ? payload.mediaOrder : [];
  var MEDIA_LABELS = payload.mediaLabels || {};
  var PAGE_SIZE = 48;

  var state = {
    mode: 'gallery',
    media: 'all',
    status: 'all',
    rating: 'all',
    year: 'all',
    visibility: 'all',
    tag: '',
    query: '',
    sort: 'date_desc',
    view: 'grid',
    limit: PAGE_SIZE,
    filtered: [],
    modalIndex: -1
  };

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeUrl(u) {
    var str = String(u || '').trim();
    return /^https?:\\/\\//i.test(str) ? str : '';
  }

  function starsText(n) {
    if (!n || n < 1) return '';
    var k = Math.max(1, Math.min(5, Math.round(n)));
    return '\u2605'.repeat(k) + '\u2606'.repeat(5 - k);
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    var btn = document.getElementById('btn-theme');
    if (btn) btn.textContent = theme === 'dark' ? '\u6D45\u8272\u6A21\u5F0F' : '\u6DF1\u8272\u6A21\u5F0F';
    try { localStorage.setItem('dbx_gallery_theme', theme); } catch (_) {}
  }

  try {
    var savedTheme = localStorage.getItem('dbx_gallery_theme');
    if (savedTheme === 'dark' || savedTheme === 'light') applyTheme(savedTheme);
  } catch (_) {}

  function initFilterOptions() {
    var yearSel = document.getElementById('filter-year');
    if (!yearSel) return;
    var years = {};
    for (var i = 0; i < ALL_ITEMS.length; i++) {
      if (ALL_ITEMS[i].year) years[ALL_ITEMS[i].year] = true;
    }
    var sortedYears = Object.keys(years).map(Number).sort(function (a, b) { return b - a; });
    for (var j = 0; j < sortedYears.length; j++) {
      var opt = document.createElement('option');
      opt.value = String(sortedYears[j]);
      opt.textContent = sortedYears[j] + ' \u5E74';
      yearSel.appendChild(opt);
    }
  }

  function renderMediaTabs() {
    var wrap = document.getElementById('media-tabs');
    if (!wrap) return;
    var counts = { all: ALL_ITEMS.length };
    for (var i = 0; i < ALL_ITEMS.length; i++) {
      var m = ALL_ITEMS[i].media;
      counts[m] = (counts[m] || 0) + 1;
    }
    var tabs = [['all', '\u5168\u90E8', counts.all]];
    for (var k = 0; k < MEDIA_ORDER.length; k++) {
      var code = MEDIA_ORDER[k];
      if (counts[code]) tabs.push([code, MEDIA_LABELS[code] || code, counts[code]]);
    }
    if (counts.other) tabs.push(['other', '\u5176\u4ED6', counts.other]);

    wrap.innerHTML = tabs.map(function (t) {
      var active = state.media === t[0] ? ' active' : '';
      return '<button type="button" class="tab-pill' + active + '" data-media="' + esc(t[0]) + '">' +
        esc(t[1]) + '<span class="tab-count">' + t[2] + '</span></button>';
    }).join('');
  }

  function computeFiltered() {
    var q = state.query.trim().toLowerCase();
    var out = ALL_ITEMS.filter(function (item) {
      if (state.media !== 'all' && item.media !== state.media) return false;
      if (state.status !== 'all' && item.status !== state.status) return false;
      if (state.year !== 'all' && String(item.year || '') !== state.year) return false;
      if (state.visibility === 'private' && item.visibility !== 'private') return false;
      if (state.tag && (!Array.isArray(item.tags) || item.tags.indexOf(state.tag) === -1)) return false;
      if (state.rating === 'rated' && !item.myRating) return false;
      if (state.rating === 'unrated' && item.myRating) return false;
      if (/^[1-5]$/.test(state.rating)) {
        var minR = Number(state.rating);
        if (!item.myRating || item.myRating < minR) return false;
      }
      if (q) {
        var hay = [
          item.title,
          item.subtitle,
          (item.creators || []).join(' '),
          item.comment,
          item.body,
          item.summary,
          (item.tags || []).join(' ')
        ].join(' ').toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });

    out.sort(function (a, b) {
      if (state.sort === 'date_asc') return (a.date || '9999').localeCompare(b.date || '9999');
      if (state.sort === 'my_rating_desc') return (b.myRating || 0) - (a.myRating || 0) || (b.date || '').localeCompare(a.date || '');
      if (state.sort === 'douban_rating_desc') return (b.doubanRating || 0) - (a.doubanRating || 0) || (b.date || '').localeCompare(a.date || '');
      if (state.sort === 'release_desc') return (b.releaseYear || 0) - (a.releaseYear || 0);
      if (state.sort === 'title_asc') return (a.title || '').localeCompare(b.title || '', 'zh-Hans-CN');
      return (b.date || '').localeCompare(a.date || '');
    });

    state.filtered = out;
  }

  function renderFallbackCover(item) {
    var ch = (item.title || item.mediaShort || '\u8C46').slice(0, 1);
    return '<div class="cover-fallback" style="background:' + esc(item.mediaColor || '#1b7f4b') + '">' +
      '<div class="cover-fallback-char">' + esc(ch) + '</div>' +
      '<div class="cover-fallback-sub">' + esc(item.title) + '</div></div>';
  }

  function renderCard(item, idx) {
    var coverUrl = safeUrl(item.cover);
    var coverHtml = coverUrl
      ? '<img src="' + esc(coverUrl) + '" alt="' + esc(item.title) + '" loading="lazy" referrerpolicy="no-referrer" data-fallback-idx="' + idx + '">'
      : renderFallbackCover(item);
    var statusBadge = item.statusLabel ? '<span class="badge">' + esc(item.statusLabel) + '</span>' : '';
    var privBadge = item.visibility === 'private' ? '<span class="badge">\u4EC5\u81EA\u5DF1\u53EF\u89C1</span>' : '';
    var creators = (item.creators || []).slice(0, 2).join(' / ');
    var snippet = item.comment || item.body || item.summary || '';
    var tagsHtml = (item.tags || []).slice(0, 3).map(function (t) {
      return '<span class="mini-tag">#' + esc(t) + '</span>';
    }).join('');

    return '<article class="card" data-open-idx="' + idx + '" tabindex="0">' +
      '<div class="card-cover">' + coverHtml +
        '<div class="card-badges"><span class="badge" style="background:' + esc(item.mediaColor) + '">' + esc(item.mediaLabel) + '</span>' +
        '<span>' + statusBadge + ' ' + privBadge + '</span></div>' +
      '</div>' +
      '<div class="card-body">' +
        '<h4 class="card-title">' + esc(item.title) + '</h4>' +
        (creators ? '<div class="card-creator">' + esc(creators) + '</div>' : '') +
        '<div class="card-rating-row">' +
          '<span class="stars">' + esc(starsText(item.myRating)) + '</span>' +
          (item.doubanRating ? '<span class="db-score">\u8C46\u74E3 ' + esc(item.doubanRating) + '</span>' : '') +
        '</div>' +
        (snippet ? '<p class="card-comment">' + esc(snippet.slice(0, 110)) + '</p>' : '') +
        '<div class="card-footer">' +
          '<div class="card-tags">' + tagsHtml + '</div>' +
          '<span>' + esc(item.date || (item.releaseYear ? String(item.releaseYear) : '')) + '</span>' +
        '</div>' +
      '</div>' +
    '</article>';
  }

  function renderListRow(item, idx) {
    var coverUrl = safeUrl(item.cover);
    var thumb = coverUrl
      ? '<div class="list-thumb"><img src="' + esc(coverUrl) + '" alt="" loading="lazy" referrerpolicy="no-referrer"></div>'
      : '<div class="list-thumb" style="background:' + esc(item.mediaColor) + '">' + esc((item.title || '\u8C46').slice(0, 1)) + '</div>';
    var creators = (item.creators || []).slice(0, 3).join(' / ');
    var snippet = (item.comment || item.body || '').slice(0, 90);
    return '<article class="list-row" data-open-idx="' + idx + '" tabindex="0">' +
      thumb +
      '<div>' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
          '<span class="badge" style="background:' + esc(item.mediaColor) + '">' + esc(item.mediaLabel) + '</span>' +
          (item.statusLabel ? '<span class="mini-tag">' + esc(item.statusLabel) + '</span>' : '') +
          '<strong>' + esc(item.title) + '</strong>' +
        '</div>' +
        (creators ? '<div class="card-creator" style="margin-top:3px;">' + esc(creators) + '</div>' : '') +
        (snippet ? '<div style="font-size:12.5px;color:var(--text-muted);margin-top:4px;">' + esc(snippet) + '</div>' : '') +
      '</div>' +
      '<div style="text-align:right;font-size:12px;">' +
        '<div class="stars">' + esc(starsText(item.myRating)) + '</div>' +
        '<div style="color:var(--text-muted);">' + esc(item.date || '') + '</div>' +
      '</div>' +
    '</article>';
  }

  function renderActiveTagBar() {
    var bar = document.getElementById('active-tag-bar');
    if (!bar) return;
    if (!state.tag) {
      bar.classList.add('hidden');
      bar.innerHTML = '';
      return;
    }
    bar.classList.remove('hidden');
    bar.innerHTML = '<span style="font-size:12px;color:var(--text-muted);">\u5F53\u524D\u6807\u7B7E\u7B5B\u9009\uFF1A</span>' +
      '<button type="button" class="tag-chip active" id="btn-clear-tag">#' + esc(state.tag) + ' \xD7</button>';
  }

  function renderGallery() {
    computeFiltered();
    renderMediaTabs();
    renderActiveTagBar();

    var container = document.getElementById('gallery-items');
    var countEl = document.getElementById('result-count');
    var moreWrap = document.getElementById('load-more-wrap');
    if (!container) return;

    if (countEl) {
      countEl.textContent = '\u5171\u5339\u914D ' + state.filtered.length + ' / ' + ALL_ITEMS.length + ' \u6761\u8BB0\u5F55';
    }

    if (!state.filtered.length) {
      container.className = '';
      container.innerHTML = '<div class="empty-state">\u6CA1\u6709\u627E\u5230\u7B26\u5408\u5F53\u524D\u7B5B\u9009\u6761\u4EF6\u7684\u8BB0\u5F55\uFF0C\u8BD5\u8BD5\u6E05\u7A7A\u5173\u952E\u8BCD\u6216\u5207\u6362\u5A92\u4F53\u5206\u7C7B\u3002</div>';
      if (moreWrap) moreWrap.classList.add('hidden');
      return;
    }

    var slice = state.filtered.slice(0, state.limit);
    container.className = state.view === 'list' ? 'gallery-list' : 'gallery-grid';
    container.innerHTML = slice.map(function (item, i) {
      return state.view === 'list' ? renderListRow(item, i) : renderCard(item, i);
    }).join('');

    var imgs = container.querySelectorAll('img[data-fallback-idx]');
    for (var i = 0; i < imgs.length; i++) {
      imgs[i].addEventListener('error', function () {
        var idx = Number(this.getAttribute('data-fallback-idx'));
        var target = state.filtered[idx];
        if (target && this.parentNode) {
          this.parentNode.innerHTML = renderFallbackCover(target);
        }
      });
    }

    if (moreWrap) {
      if (state.filtered.length > slice.length) {
        moreWrap.classList.remove('hidden');
        var btn = document.getElementById('btn-load-more');
        if (btn) btn.textContent = '\u52A0\u8F7D\u66F4\u591A\uFF08\u5269\u4F59 ' + (state.filtered.length - slice.length) + ' \u6761\uFF09';
      } else {
        moreWrap.classList.add('hidden');
      }
    }
  }

  function openModal(idx) {
    if (idx < 0 || idx >= state.filtered.length) return;
    state.modalIndex = idx;
    var item = state.filtered[idx];
    var backdrop = document.getElementById('detail-modal');
    var content = document.getElementById('modal-content');
    if (!backdrop || !content) return;

    var linkUrl = safeUrl(item.url);
    var extraHtml = (item.extra || []).map(function (pair) {
      return '<div><span style="color:var(--text-muted);">' + esc(pair[0]) + '\uFF1A</span><b>' + esc(pair[1]) + '</b></div>';
    }).join('');
    var tagsHtml = (item.tags || []).map(function (t) {
      return '<button type="button" class="tag-chip" data-modal-tag="' + esc(t) + '">#' + esc(t) + '</button>';
    }).join('');

    content.innerHTML =
      '<div class="modal-head">' +
        '<div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">' +
            '<span class="badge" style="background:' + esc(item.mediaColor) + '">' + esc(item.mediaLabel) + '</span>' +
            (item.statusLabel ? '<span class="mini-tag">' + esc(item.statusLabel) + '</span>' : '') +
            (item.visibility === 'private' ? '<span class="mini-tag">\u4EC5\u81EA\u5DF1\u53EF\u89C1</span>' : '') +
          '</div>' +
          '<h2 style="margin:0;font-size:20px;">' + esc(item.title) + '</h2>' +
          (item.creators && item.creators.length ? '<div style="color:var(--text-muted);font-size:13px;margin-top:4px;">' + esc(item.creators.join(' / ')) + '</div>' : '') +
        '</div>' +
        '<button type="button" class="icon-btn" id="btn-modal-close">\u5173\u95ED</button>' +
      '</div>' +
      '<div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap;font-size:13px;">' +
        (item.myRating ? '<span class="stars" style="font-size:15px;">' + esc(starsText(item.myRating)) + ' (' + item.myRating + '/5)</span>' : '<span style="color:var(--text-muted);">\u672A\u8BC4\u5206</span>') +
        (item.doubanRating ? '<span>\u8C46\u74E3\u8BC4\u5206\uFF1A<b>' + esc(item.doubanRating) + '</b></span>' : '') +
        (item.date ? '<span>\u6807\u8BB0/\u53D1\u5E03\uFF1A<b>' + esc(item.date) + '</b></span>' : '') +
        (linkUrl ? '<a href="' + esc(linkUrl) + '" target="_blank" rel="noopener noreferrer">\u5728\u8C46\u74E3\u67E5\u770B\u539F\u6587 \u2197</a>' : '') +
      '</div>' +
      (extraHtml ? '<div class="modal-meta-grid">' + extraHtml + '</div>' : '') +
      (tagsHtml ? '<div style="display:flex;flex-wrap:wrap;gap:6px;margin:10px 0;">' + tagsHtml + '</div>' : '') +
      (item.comment ? '<div class="modal-body-text"><b>\u6211\u7684\u77ED\u8BC4\uFF1A</b>\\n' + esc(item.comment) + '</div>' : '') +
      (item.body ? '<div class="modal-body-text">' + esc(item.body) + '</div>' : '') +
      (item.summary ? '<div class="modal-body-text" style="color:var(--text-muted);"><b>\u7B80\u4ECB\uFF1A</b>\\n' + esc(item.summary) + '</div>' : '') +
      '<div class="modal-nav">' +
        '<button type="button" class="icon-btn" id="btn-modal-prev"' + (idx <= 0 ? ' disabled' : '') + '>\u2190 \u4E0A\u4E00\u6761</button>' +
        '<span style="font-size:12px;color:var(--text-muted);">' + (idx + 1) + ' / ' + state.filtered.length + '</span>' +
        '<button type="button" class="icon-btn" id="btn-modal-next"' + (idx >= state.filtered.length - 1 ? ' disabled' : '') + '>\u4E0B\u4E00\u6761 \u2192</button>' +
      '</div>';

    backdrop.classList.add('open');
  }

  function closeModal() {
    var backdrop = document.getElementById('detail-modal');
    if (backdrop) backdrop.classList.remove('open');
    state.modalIndex = -1;
  }

  function switchMode(mode) {
    state.mode = mode;
    var gView = document.getElementById('view-gallery');
    var aView = document.getElementById('view-analytics');
    var gBtn = document.getElementById('btn-mode-gallery');
    var aBtn = document.getElementById('btn-mode-analytics');
    if (gView) gView.classList.toggle('hidden', mode !== 'gallery');
    if (aView) aView.classList.toggle('hidden', mode !== 'analytics');
    if (gBtn) gBtn.classList.toggle('active', mode === 'gallery');
    if (aBtn) aBtn.classList.toggle('active', mode === 'analytics');
  }

  document.addEventListener('click', function (ev) {
    var target = ev.target;
    if (!target || !target.closest) return;

    var tabBtn = target.closest('[data-media]');
    if (tabBtn) {
      state.media = tabBtn.getAttribute('data-media') || 'all';
      state.limit = PAGE_SIZE;
      renderGallery();
      return;
    }

    var openCard = target.closest('[data-open-idx]');
    if (openCard) {
      openModal(Number(openCard.getAttribute('data-open-idx')));
      return;
    }

    var aTag = target.closest('[data-analytics-tag]');
    if (aTag) {
      state.tag = aTag.getAttribute('data-analytics-tag') || '';
      state.limit = PAGE_SIZE;
      switchMode('gallery');
      renderGallery();
      return;
    }

    var mTag = target.closest('[data-modal-tag]');
    if (mTag) {
      state.tag = mTag.getAttribute('data-modal-tag') || '';
      state.limit = PAGE_SIZE;
      closeModal();
      renderGallery();
      return;
    }

    if (target.id === 'btn-clear-tag') {
      state.tag = '';
      state.limit = PAGE_SIZE;
      renderGallery();
      return;
    }
    if (target.id === 'btn-load-more') {
      state.limit += PAGE_SIZE;
      renderGallery();
      return;
    }
    if (target.id === 'btn-modal-close' || target.id === 'detail-modal') {
      closeModal();
      return;
    }
    if (target.id === 'btn-modal-prev') {
      openModal(state.modalIndex - 1);
      return;
    }
    if (target.id === 'btn-modal-next') {
      openModal(state.modalIndex + 1);
      return;
    }
    if (target.id === 'btn-mode-gallery') {
      switchMode('gallery');
      return;
    }
    if (target.id === 'btn-mode-analytics') {
      switchMode('analytics');
      return;
    }
    if (target.id === 'btn-theme') {
      var cur = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(cur);
      return;
    }
    if (target.id === 'btn-view-toggle') {
      state.view = state.view === 'grid' ? 'list' : 'grid';
      target.textContent = state.view === 'grid' ? '\u5207\u6362\u5217\u8868\u89C6\u56FE' : '\u5207\u6362\u5361\u7247\u89C6\u56FE';
      renderGallery();
      return;
    }
    if (target.id === 'btn-reset-filters') {
      state.media = 'all';
      state.status = 'all';
      state.rating = 'all';
      state.year = 'all';
      state.visibility = 'all';
      state.tag = '';
      state.query = '';
      state.sort = 'date_desc';
      state.limit = PAGE_SIZE;
      var sEl = document.getElementById('search-input'); if (sEl) sEl.value = '';
      var stEl = document.getElementById('filter-status'); if (stEl) stEl.value = 'all';
      var rEl = document.getElementById('filter-rating'); if (rEl) rEl.value = 'all';
      var yEl = document.getElementById('filter-year'); if (yEl) yEl.value = 'all';
      var vEl = document.getElementById('filter-visibility'); if (vEl) vEl.value = 'all';
      var soEl = document.getElementById('sort-select'); if (soEl) soEl.value = 'date_desc';
      renderGallery();
    }
  });

  document.addEventListener('keydown', function (ev) {
    if (state.modalIndex < 0) return;
    if (ev.key === 'Escape') closeModal();
    if (ev.key === 'ArrowLeft' && state.modalIndex > 0) openModal(state.modalIndex - 1);
    if (ev.key === 'ArrowRight' && state.modalIndex < state.filtered.length - 1) openModal(state.modalIndex + 1);
  });

  function bindChange(id, prop) {
    var el = document.getElementById(id);
    if (!el) return;
    el.addEventListener('change', function () {
      state[prop] = el.value;
      state.limit = PAGE_SIZE;
      renderGallery();
    });
  }

  var searchTimer = null;
  var searchEl = document.getElementById('search-input');
  if (searchEl) {
    searchEl.addEventListener('input', function () {
      var val = searchEl.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        state.query = val;
        state.limit = PAGE_SIZE;
        renderGallery();
      }, 120);
    });
  }

  bindChange('filter-status', 'status');
  bindChange('filter-rating', 'rating');
  bindChange('filter-year', 'year');
  bindChange('filter-visibility', 'visibility');
  bindChange('sort-select', 'sort');

  initFilterOptions();
  renderGallery();
})();
`;
  }
  function buildHtmlGallery(rawItems, options = {}) {
    const list = Array.isArray(rawItems) ? rawItems.filter((x) => x && typeof x === "object") : [];
    const normalized = list.map((item, idx) => normalizeGalleryItem(item, idx));
    const stats = analyzeArchive(list);
    const ov = stats.overview;
    const generatedAt = toStr2(options.generatedAt) || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
    const ownerName = toStr2(options.ownerName);
    const pageTitle = toStr2(options.title) || (ownerName ? `${ownerName} \u7684\u8C46\u74E3\u4E66\u5F71\u97F3\u79BB\u7EBF\u753B\u5ECA` : "\u6211\u7684\u8C46\u74E3\u4E66\u5F71\u97F3\u79BB\u7EBF\u753B\u5ECA");
    const fileName = toStr2(options.fileName) || "douban-archive.html";
    const mediaLabels = {};
    for (const key of Object.keys(ANALYTICS_MEDIA_META)) {
      mediaLabels[key] = ANALYTICS_MEDIA_META[key].label;
    }
    const embeddedPayload = {
      generatedAt,
      ownerName,
      mediaOrder: ANALYTICS_MEDIA_ORDER,
      mediaLabels,
      items: normalized
    };
    const html = `<!doctype html>
<html lang="zh-CN" data-theme="light">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageTitle)}</title>
  <style>${buildCssStyles()}</style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand">
        <span class="brand-badge" aria-hidden="true">\u8C46</span>
        <div>
          <h1 class="brand-title">${escapeHtml(pageTitle)}</h1>
          <div class="brand-sub">\u79BB\u7EBF\u5355\u6587\u4EF6\u5F52\u6863 \xB7 \u751F\u6210\u4E8E ${escapeHtml(generatedAt)} \xB7 \u5171 ${ov.total} \u6761\u8BB0\u5F55</div>
        </div>
      </div>
      <div class="top-actions">
        <div class="mode-switch" role="tablist" aria-label="\u89C6\u56FE\u5207\u6362">
          <button type="button" class="mode-btn active" id="btn-mode-gallery">\u753B\u5ECA\u6D4F\u89C8</button>
          <button type="button" class="mode-btn" id="btn-mode-analytics">\u7EDF\u8BA1\u770B\u677F</button>
        </div>
        <button type="button" class="icon-btn" id="btn-theme">\u6DF1\u8272\u6A21\u5F0F</button>
      </div>
    </div>
  </header>

  <main class="container">
    <section id="view-gallery">
      <div class="summary-strip">
        <div class="kpi-card">
          <div class="kpi-label">\u6536\u5F55\u603B\u8BA1</div>
          <div class="kpi-value">${ov.total}</div>
          <div class="kpi-hint">${ov.firstDate && ov.lastDate ? `${escapeHtml(ov.firstDate)} ~ ${escapeHtml(ov.lastDate)}` : "\u4E2A\u4EBA\u4E66\u5F71\u97F3\u6863\u6848"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u5DF2\u8BC4\u5206\u6761\u76EE</div>
          <div class="kpi-value">${ov.ratedCount}</div>
          <div class="kpi-hint">\u5747\u5206 ${ov.avgMyRating ? `${ov.avgMyRating} / 5` : "\u2014"}</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u542B\u77ED\u8BC4 / \u6B63\u6587</div>
          <div class="kpi-value">${ov.commentedCount}</div>
          <div class="kpi-hint">\u7D2F\u8BA1 ${ov.totalCommentChars.toLocaleString("en-US")} \u5B57</div>
        </div>
        <div class="kpi-card">
          <div class="kpi-label">\u8986\u76D6\u54C1\u7C7B</div>
          <div class="kpi-value">${stats.byMedia.length}</div>
          <div class="kpi-hint">${escapeHtml(stats.byMedia.map((m) => m.label).join(" / ") || "\u6682\u65E0")}</div>
        </div>
      </div>

      <nav class="media-tabs" id="media-tabs" aria-label="\u5A92\u4F53\u5206\u7C7B"></nav>

      <div class="toolbar">
        <input type="search" id="search-input" class="search-input" placeholder="\u641C\u7D22\u6807\u9898\u3001\u4F5C\u8005/\u5BFC\u6F14\u3001\u77ED\u8BC4\u3001\u6B63\u6587\u6216\u6807\u7B7E\u2026" aria-label="\u641C\u7D22\u6761\u76EE">
        <select id="filter-status" class="filter-select" aria-label="\u6309\u72B6\u6001\u7B5B\u9009">
          <option value="all">\u5168\u90E8\u72B6\u6001</option>
          <option value="collect">\u5DF2\u5B8C\u6210\uFF08\u8BFB/\u770B/\u542C/\u73A9\u8FC7\uFF09</option>
          <option value="do">\u8FDB\u884C\u4E2D\uFF08\u5728\u8BFB/\u770B/\u542C/\u73A9\uFF09</option>
          <option value="wish">\u610F\u5411\uFF08\u60F3\u8BFB/\u770B/\u542C/\u73A9\uFF09</option>
        </select>
        <select id="filter-rating" class="filter-select" aria-label="\u6309\u8BC4\u5206\u7B5B\u9009">
          <option value="all">\u5168\u90E8\u8BC4\u5206</option>
          <option value="5">\u4EC5 5 \u661F</option>
          <option value="4">4 \u661F\u53CA\u4EE5\u4E0A</option>
          <option value="3">3 \u661F\u53CA\u4EE5\u4E0A</option>
          <option value="rated">\u5DF2\u8BC4\u5206</option>
          <option value="unrated">\u672A\u8BC4\u5206</option>
        </select>
        <select id="filter-year" class="filter-select" aria-label="\u6309\u5E74\u4EFD\u7B5B\u9009">
          <option value="all">\u5168\u90E8\u5E74\u4EFD</option>
        </select>
        <select id="filter-visibility" class="filter-select" aria-label="\u6309\u53EF\u89C1\u6027\u7B5B\u9009">
          <option value="all">\u5168\u90E8\u53EF\u89C1\u6027</option>
          <option value="private">\u4EC5\u81EA\u5DF1\u53EF\u89C1</option>
        </select>
        <select id="sort-select" class="filter-select" aria-label="\u6392\u5E8F\u65B9\u5F0F">
          <option value="date_desc">\u6807\u8BB0\u65F6\u95F4\uFF1A\u65B0 \u2192 \u65E7</option>
          <option value="date_asc">\u6807\u8BB0\u65F6\u95F4\uFF1A\u65E7 \u2192 \u65B0</option>
          <option value="my_rating_desc">\u6211\u7684\u8BC4\u5206\uFF1A\u9AD8 \u2192 \u4F4E</option>
          <option value="douban_rating_desc">\u8C46\u74E3\u8BC4\u5206\uFF1A\u9AD8 \u2192 \u4F4E</option>
          <option value="release_desc">\u53D1\u884C\u5E74\u4EFD\uFF1A\u65B0 \u2192 \u65E7</option>
          <option value="title_asc">\u6807\u9898\uFF1AA \u2192 Z</option>
        </select>
        <button type="button" class="icon-btn" id="btn-view-toggle">\u5207\u6362\u5217\u8868\u89C6\u56FE</button>
        <button type="button" class="icon-btn" id="btn-reset-filters">\u91CD\u7F6E</button>
      </div>

      <div id="active-tag-bar" class="active-tag-bar hidden"></div>
      <div class="toolbar-meta">
        <span id="result-count"></span>
        <span>\u70B9\u51FB\u4EFB\u610F\u5361\u7247\u67E5\u770B\u5B8C\u6574\u8BE6\u60C5 \xB7 \u652F\u6301\u952E\u76D8 \u2190 / \u2192 \u5207\u6362</span>
      </div>

      <div id="gallery-items"></div>
      <div id="load-more-wrap" class="load-more-wrap hidden">
        <button type="button" class="load-more-btn" id="btn-load-more">\u52A0\u8F7D\u66F4\u591A</button>
      </div>
    </section>

    ${buildAnalyticsSectionHtml(stats)}
  </main>

  <div class="modal-backdrop" id="detail-modal" role="dialog" aria-modal="true" aria-label="\u6761\u76EE\u8BE6\u60C5">
    <div class="modal-dialog" id="modal-content"></div>
  </div>

  <script id="dbx-archive-data" type="application/json">${escapeJsonForScript(embeddedPayload)}<\/script>
  <script>${buildClientScript()}<\/script>
</body>
</html>
`;
    return {
      fileName,
      html,
      stats,
      itemCount: normalized.length
    };
  }

  // src/xlsx-builder.mjs
  var TEXT_FIELDS = /* @__PURE__ */ new Set([
    "identifier",
    "subjectId",
    "link",
    "cover",
    "publishedAt",
    "markedAt",
    "dateText",
    "mediaType",
    "status",
    "fetchStatus",
    "fetchError",
    "year",
    "price",
    "genre",
    "bodyMarkdown",
    "bodyText",
    "rawInfo",
    "imdb",
    "broadcastId"
  ]);
  var NUMERIC_FIELDS = /* @__PURE__ */ new Set([
    "doubanRating",
    "myRating"
  ]);
  var WIDE_FIELDS = /* @__PURE__ */ new Set(["title", "comment", "summary", "bodyMarkdown", "repost", "link", "cover"]);
  var NARROW_FIELDS = /* @__PURE__ */ new Set(["status", "myRating", "doubanRating", "year", "pages", "discCount", "price"]);
  function escapeXml2(text) {
    return cleanXmlControlChars(
      String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")
    );
  }
  function toCellString(value) {
    if (value === null || value === void 0) return "";
    return String(value);
  }
  function colName(n) {
    let result = "";
    let idx = n;
    while (idx >= 0) {
      result = String.fromCharCode(65 + idx % 26) + result;
      idx = Math.floor(idx / 26) - 1;
    }
    return result;
  }
  function isNumericCell(key, rawValue) {
    if (TEXT_FIELDS.has(key)) return false;
    if (NUMERIC_FIELDS.has(key)) {
      const n = Number(rawValue);
      return Number.isFinite(n) && String(rawValue).trim() !== "";
    }
    return false;
  }
  function sanitizeSheetName(rawName, usedNames = /* @__PURE__ */ new Set()) {
    const cleaned = String(rawName || "").replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim();
    const base = Array.from(cleaned || "Sheet").slice(0, 31).join("") || "Sheet";
    let candidate = base;
    let seq = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const suffix = ` (${seq})`;
      candidate = Array.from(base).slice(0, Math.max(1, 31 - suffix.length)).join("") + suffix;
      seq += 1;
    }
    usedNames.add(candidate.toLowerCase());
    return candidate;
  }
  function buildMultiSheetXlsx(sheets) {
    const list = Array.isArray(sheets) && sheets.length ? sheets.filter((s) => s && Array.isArray(s.headers) && s.headers.length > 0) : [];
    if (!list.length) {
      throw new Error("buildMultiSheetXlsx \u81F3\u5C11\u9700\u8981\u4E00\u4E2A\u542B\u8868\u5934\u7684\u5DE5\u4F5C\u8868");
    }
    const sharedStrings = [];
    const sharedStringIndex = /* @__PURE__ */ new Map();
    let stringCellRefs = 0;
    const getStringIndex = (text) => {
      const cached = sharedStringIndex.get(text);
      if (cached !== void 0) {
        stringCellRefs += 1;
        return cached;
      }
      const idx = sharedStrings.length;
      sharedStrings.push(text);
      sharedStringIndex.set(text, idx);
      stringCellRefs += 1;
      return idx;
    };
    const usedSheetNames = /* @__PURE__ */ new Set();
    const sheetEntries = [];
    list.forEach((sheet, idx) => {
      const sheetNum = idx + 1;
      const sheetName = sanitizeSheetName(sheet.name || `Sheet${sheetNum}`, usedSheetNames);
      const headers = sheet.headers;
      const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
      const colKeys = headers.map((h) => h.key);
      const colLabels = headers.map((h) => h.label);
      const colCount = colKeys.length;
      const lastCol = colName(colCount - 1);
      const lastRow = rows.length + 1;
      let sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' + lastCol + lastRow + '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
      for (let ci = 0; ci < colCount; ci++) {
        const c = ci + 1;
        const key = colKeys[ci];
        const width = WIDE_FIELDS.has(key) ? 32 : NARROW_FIELDS.has(key) ? 12 : 20;
        sheetXml += `<col min="${c}" max="${c}" width="${width}" customWidth="1"/>`;
      }
      sheetXml += '</cols><sheetData><row r="1">';
      for (let ci = 0; ci < colCount; ci++) {
        const colChar = colName(ci);
        sheetXml += `<c r="${colChar}1" t="s"><v>${getStringIndex(colLabels[ci])}</v></c>`;
      }
      sheetXml += "</row>";
      rows.forEach((row, ri) => {
        const r = ri + 2;
        sheetXml += `<row r="${r}">`;
        colKeys.forEach((key, ci) => {
          const colChar = colName(ci);
          const rawVal = row && row[key] !== void 0 && row[key] !== null ? row[key] : "";
          if (isNumericCell(key, rawVal)) {
            sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml2(String(rawVal))}</v></c>`;
          } else {
            const si = getStringIndex(toCellString(rawVal));
            sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
          }
        });
        sheetXml += "</row>";
      });
      sheetXml += "</sheetData></worksheet>";
      sheetEntries.push({
        sheetNum,
        sheetName,
        relId: `rId${sheetNum}`,
        partPath: `xl/worksheets/sheet${sheetNum}.xml`,
        target: `worksheets/sheet${sheetNum}.xml`,
        xml: sheetXml
      });
    });
    const sstXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + stringCellRefs + '" uniqueCount="' + sharedStrings.length + '">' + sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml2(s)}</t></si>`).join("") + "</sst>";
    const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheetEntries.map((s) => `<sheet name="${escapeXml2(s.sheetName)}" sheetId="${s.sheetNum}" r:id="${s.relId}"/>`).join("") + "</sheets></workbook>";
    const contentTypesXml2 = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + sheetEntries.map(
      (s) => `<Override PartName="/${s.partPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    ).join("") + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
    const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const sstRelId = `rId${sheetEntries.length + 1}`;
    const workbookRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheetEntries.map(
      (s) => `<Relationship Id="${s.relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${s.target}"/>`
    ).join("") + `<Relationship Id="${sstRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>`;
    const files = [
      { name: "[Content_Types].xml", content: contentTypesXml2 },
      { name: "_rels/.rels", content: relsXml },
      { name: "xl/workbook.xml", content: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
      ...sheetEntries.map((s) => ({ name: s.partPath, content: s.xml })),
      { name: "xl/sharedStrings.xml", content: sstXml }
    ];
    return createZip(files.map((f) => ({ name: f.name, data: utf8Bytes(f.content) })));
  }
  function buildXlsx(rows, headers, options = {}) {
    return buildMultiSheetXlsx([
      {
        name: options && options.sheetName || "Sheet1",
        rows,
        headers
      }
    ]);
  }
  var XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

  // src/extended-media-parser.mjs
  var EXTENDED_MEDIA_TYPES = Object.freeze({
    REVIEW: "review",
    GAME: "game",
    DRAMA: "drama"
  });
  var EXTENDED_STATUS_LABELS = Object.freeze({
    game: Object.freeze({ collect: "\u73A9\u8FC7", do: "\u5728\u73A9", wish: "\u60F3\u73A9" }),
    drama: Object.freeze({ collect: "\u770B\u8FC7", do: "\u5728\u770B", wish: "\u60F3\u770B" })
  });
  var EXTENDED_TASK_DEFS = Object.freeze([
    Object.freeze({ key: "review", media: "review", mode: "all", label: "\u957F\u8BC4\uFF08\u4E66\u8BC4/\u5F71\u8BC4/\u4E50\u8BC4\uFF09", path: "reviews", action: "" }),
    Object.freeze({ key: "game-collect", media: "game", mode: "collect", label: "\u73A9\u8FC7\u7684\u6E38\u620F", path: "games", action: "collect" }),
    Object.freeze({ key: "game-do", media: "game", mode: "do", label: "\u5728\u73A9\u7684\u6E38\u620F", path: "games", action: "do" }),
    Object.freeze({ key: "game-wish", media: "game", mode: "wish", label: "\u60F3\u73A9\u7684\u6E38\u620F", path: "games", action: "wish" }),
    Object.freeze({ key: "drama-collect", media: "drama", mode: "collect", label: "\u770B\u8FC7\u7684\u821E\u53F0\u5267", path: "drama", action: "collect" }),
    Object.freeze({ key: "drama-do", media: "drama", mode: "do", label: "\u5728\u770B\u7684\u821E\u53F0\u5267", path: "drama", action: "do" }),
    Object.freeze({ key: "drama-wish", media: "drama", mode: "wish", label: "\u60F3\u770B\u7684\u821E\u53F0\u5267", path: "drama", action: "wish" })
  ]);
  var UTF8_BOM = "\uFEFF";
  function toStr3(value) {
    if (value === null || value === void 0) return "";
    return String(value).trim();
  }
  function cleanText(raw) {
    return normalizeText(toStr3(raw));
  }
  function normalizeIsoDate(raw) {
    const s = toStr3(raw);
    if (!s) return "";
    const m = s.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (m) {
      const y = Number(m[1]);
      const mo = Number(m[2]);
      const d = Number(m[3]);
      if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
        return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
      }
    }
    const ym = s.match(/(\d{4})[-/.年](\d{1,2})/);
    if (ym) {
      const y = Number(ym[1]);
      const mo = Number(ym[2]);
      if (y >= 1900 && y <= 2100 && mo >= 1 && mo <= 12) {
        return `${y}-${String(mo).padStart(2, "0")}`;
      }
    }
    return s;
  }
  function parseRatingFromNode(node) {
    if (!node || typeof node.querySelectorAll !== "function") return "";
    const candidates = node.querySelectorAll('[class*="allstar"], [class*="rating"]');
    for (const starEl of candidates) {
      const cls = String(starEl.className || "");
      const mAll = cls.match(/allstar([1-5])0\b/);
      if (mAll) return Number(mAll[1]);
      const mRat = cls.match(/rating([1-5])-t\b/);
      if (mRat) return Number(mRat[1]);
    }
    return "";
  }
  function parseTagsFromNode(node) {
    if (!node || typeof node.querySelector !== "function") return [];
    const tags = [];
    const seen = /* @__PURE__ */ new Set();
    const addTag = (raw) => {
      const t = cleanText(raw).replace(/^标签[:：]\s*/, "").replace(/^#+/, "").trim();
      if (!t || seen.has(t)) return;
      seen.add(t);
      tags.push(t);
    };
    const tagEl = node.querySelector(".tags, .tag-list");
    if (tagEl) {
      const text = cleanText(tagEl.textContent || "").replace(/^标签[:：]\s*/, "");
      for (const part of text.split(/[\s,，、/]+/)) {
        addTag(part);
      }
    }
    return tags;
  }
  function parseVisibilityFromNode(node) {
    if (!node || typeof node.querySelector !== "function") return "public";
    const privBadge = node.querySelector('.private, .only-self, .lock-icon, [data-visibility="private"]');
    if (privBadge) return "private";
    const metaEls = node.querySelectorAll(".date, .status, .meta, .info-meta, header");
    for (const el of metaEls) {
      const txt = cleanText(el.textContent || "");
      if (/仅自己可见/.test(txt)) return "private";
    }
    return "public";
  }
  function parseCountNumber(raw) {
    const m = toStr3(raw).match(/(\d+)/);
    return m ? Number(m[1]) : 0;
  }
  function inferSubjectMediaFromUrl(url) {
    const s = toStr3(url).toLowerCase();
    if (s.includes("book.douban.com")) return { code: "book", label: "\u4E66\u8BC4" };
    if (s.includes("movie.douban.com")) return { code: "movie", label: "\u5F71\u8BC4" };
    if (s.includes("music.douban.com")) return { code: "music", label: "\u4E50\u8BC4" };
    if (s.includes("/game/")) return { code: "game", label: "\u6E38\u620F\u8BC4\u8BBA" };
    if (s.includes("/drama/")) return { code: "drama", label: "\u5267\u8BC4" };
    return { code: "other", label: "\u8BC4\u8BBA" };
  }
  function buildExtendedMediaTasks(peopleId, options = {}) {
    const pid = toStr3(peopleId);
    if (!pid) {
      throw new Error("\u7F3A\u5C11\u8C46\u74E3\u7528\u6237\u6807\u8BC6 peopleId\uFF0C\u65E0\u6CD5\u6784\u5EFA\u6269\u5C55\u54C1\u7C7B\u4EFB\u52A1");
    }
    const incReviews = options.includeReviews !== false;
    const incGames = options.includeGames !== false;
    const incDramas = options.includeDramas !== false;
    const encodedId = encodeURIComponent(pid);
    const tasks = [];
    for (const def of EXTENDED_TASK_DEFS) {
      if (def.media === "review" && !incReviews) continue;
      if (def.media === "game" && !incGames) continue;
      if (def.media === "drama" && !incDramas) continue;
      const query = def.action ? `?action=${encodeURIComponent(def.action)}` : "";
      const url = `https://www.douban.com/people/${encodedId}/${def.path}${query}`;
      tasks.push({
        key: def.key,
        media: def.media,
        mode: def.mode,
        label: def.label,
        url,
        status: "pending",
        pages: 0,
        items: 0
      });
    }
    return tasks;
  }
  function extractExtendedNextPageUrl(doc, currentUrl, peopleId) {
    if (!doc || typeof doc.querySelector !== "function" || !currentUrl) return "";
    const nextLink = doc.querySelector('.paginator .next a[href], a[rel="next"][href]');
    if (!nextLink) return "";
    const rawHref = toStr3(nextLink.getAttribute("href"));
    if (!rawHref) return "";
    try {
      const base = new URL(currentUrl);
      const resolved = new URL(rawHref, base);
      if (resolved.origin !== base.origin) return "";
      if (resolved.href === base.href) return "";
      if (peopleId && !resolved.pathname.includes(`/people/${encodeURIComponent(peopleId)}/`)) {
        if (!resolved.pathname.includes(`/people/${peopleId}/`)) return "";
      }
      return resolved.href;
    } catch (_) {
      return "";
    }
  }
  function parseReviewListPage(doc, options = {}) {
    if (!doc || typeof doc.querySelector !== "function") {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "invalid document" };
    }
    if (isBlockedResponse(doc)) {
      return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: "", reason: "\u9700\u8981\u767B\u5F55\u6216\u89E6\u53D1\u8C46\u74E3\u9A8C\u8BC1" };
    }
    const container = doc.querySelector(".review-list, #content .article .main-review-list, #reviews, .tlst");
    const cards = Array.from(doc.querySelectorAll(".review-list .review-item, .main.review-item, .tlst"));
    if (!cards.length) {
      if (container) {
        return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: "", reason: "\u957F\u8BC4\u5217\u8868\u4E3A\u7A7A" };
      }
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "\u672A\u8BC6\u522B\u5230\u957F\u8BC4\u5217\u8868\u5BB9\u5668" };
    }
    const items = [];
    const seen = /* @__PURE__ */ new Set();
    for (const card of cards) {
      const reviewLink = card.querySelector('h2 a[href*="/review/"], .title a[href*="/review/"], a[href*="/review/"]');
      const reviewHref = toStr3(reviewLink && reviewLink.getAttribute("href"));
      const idMatch = reviewHref.match(/\/review\/(\d+)/);
      const subjectId = idMatch ? idMatch[1] : toStr3(card.getAttribute("data-cid") || card.getAttribute("id")).replace(/\D+/g, "");
      if (!subjectId || seen.has(subjectId)) continue;
      seen.add(subjectId);
      const url = reviewHref ? reviewHref.startsWith("http") ? reviewHref : `https://www.douban.com${reviewHref.startsWith("/") ? "" : "/"}${reviewHref}` : `https://www.douban.com/review/${subjectId}/`;
      const title = cleanText(reviewLink ? reviewLink.textContent : "") || `\u957F\u8BC4 ${subjectId}`;
      const subjectLink = card.querySelector('.subject-img, a[href*="/subject/"], a[href*="/game/"], a[href*="/drama/"]');
      const subjectUrl = toStr3(subjectLink && subjectLink.getAttribute("href"));
      const subjectImg = card.querySelector(".subject-img img, img.subject-cover");
      const subjectTitle = cleanText(
        subjectLink && (subjectLink.getAttribute("title") || subjectLink.textContent) || subjectImg && subjectImg.getAttribute("alt") || ""
      );
      const subjectMediaInfo = inferSubjectMediaFromUrl(subjectUrl || url);
      const dateEl = card.querySelector(".main-meta, .date, .pubtime");
      const publishedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ""));
      const myRating = parseRatingFromNode(card);
      const shortEl = card.querySelector(".short-content, .review-short, .clst");
      const summary = shortEl ? cleanText(visibleText(shortEl)).replace(/\s*\(展开\)\s*$/, "").replace(/\s*这篇[书影乐]评可能有剧透\s*/g, "") : "";
      const hasSpoiler = Boolean(card.querySelector(".spoiler-tip")) || /可能有剧透/.test(cleanText(card.textContent || ""));
      const usefulEl = card.querySelector(".action-btn.up span, .useful_count");
      const replyEl = card.querySelector('.reply, a[href*="#comments"]');
      const cover = toStr3(subjectImg && subjectImg.getAttribute("src"));
      const visibility = parseVisibilityFromNode(card);
      items.push({
        media: EXTENDED_MEDIA_TYPES.REVIEW,
        mediaType: EXTENDED_MEDIA_TYPES.REVIEW,
        subjectId,
        title,
        url,
        subjectTitle,
        subjectUrl,
        subjectMedia: subjectMediaInfo.code,
        subjectMediaLabel: subjectMediaInfo.label,
        myRating,
        publishedAt,
        markedAt: publishedAt,
        summary,
        bodyMarkdown: "",
        bodyText: "",
        usefulCount: parseCountNumber(usefulEl ? usefulEl.textContent : ""),
        replyCount: parseCountNumber(replyEl ? replyEl.textContent : ""),
        hasSpoiler,
        cover,
        visibility,
        images: [],
        fetchStatus: "pending"
      });
    }
    const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || "", options.peopleId || "");
    return {
      status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
      items,
      nextUrl,
      reason: ""
    };
  }
  function parseGameListPage(doc, options = {}) {
    if (!doc || typeof doc.querySelector !== "function") {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "invalid document" };
    }
    if (isBlockedResponse(doc)) {
      return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: "", reason: "\u9700\u8981\u767B\u5F55\u6216\u89E6\u53D1\u8C46\u74E3\u9A8C\u8BC1" };
    }
    const container = doc.querySelector(".game-list, .common-list, #content .article");
    const cards = Array.from(doc.querySelectorAll(".game-list .common-item, .game-item, .common-list .common-item"));
    if (!cards.length) {
      if (container && doc.querySelector(".game-list, .common-list")) {
        return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: "", reason: "\u6E38\u620F\u5217\u8868\u4E3A\u7A7A" };
      }
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "\u672A\u8BC6\u522B\u5230\u6E38\u620F\u5217\u8868\u5BB9\u5668" };
    }
    const mode = toStr3(options.mode || "collect").toLowerCase();
    const statusLabel = EXTENDED_STATUS_LABELS.game[mode] || "\u73A9\u8FC7";
    const items = [];
    const seen = /* @__PURE__ */ new Set();
    for (const card of cards) {
      const link = card.querySelector('.title a[href*="/game/"], a[href*="/game/"]');
      const href = toStr3(link && link.getAttribute("href"));
      const idMatch = href.match(/\/game\/(\d+)/);
      const subjectId = idMatch ? idMatch[1] : "";
      if (!subjectId || seen.has(subjectId)) continue;
      seen.add(subjectId);
      const url = href.startsWith("http") ? href : `https://www.douban.com${href.startsWith("/") ? "" : "/"}${href}`;
      const title = cleanText(link ? link.textContent : "") || `\u6E38\u620F ${subjectId}`;
      const img = card.querySelector("img[src]");
      const cover = toStr3(img && img.getAttribute("src"));
      const descEl = card.querySelector(".desc, .meta-desc");
      const descText = cleanText(descEl ? descEl.textContent : "");
      const descParts = descText ? descText.split(/\s*\/\s*/).filter(Boolean) : [];
      const releaseDate = descParts.find((p) => /\d{4}-\d{2}-\d{2}|\d{4}年|\b(19|20)\d{2}\b/.test(p)) || "";
      const platforms = descParts.filter((p) => p !== releaseDate && /PC|PS\d|Switch|Xbox|iOS|Android|Steam|Mac|Linux|3DS|Vita|Wii|GBA/i.test(p));
      const genres = descParts.filter((p) => p !== releaseDate && !platforms.includes(p));
      const dateEl = card.querySelector(".rating-info .date, .date");
      const markedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ""));
      const myRating = parseRatingFromNode(card);
      const commentEl = card.querySelector(".comment, .user-comment, p.quote");
      const comment = commentEl ? cleanText(visibleText(commentEl)) : "";
      const tags = parseTagsFromNode(card);
      const visibility = parseVisibilityFromNode(card);
      items.push({
        media: EXTENDED_MEDIA_TYPES.GAME,
        mediaType: EXTENDED_MEDIA_TYPES.GAME,
        subjectId,
        title,
        url,
        cover,
        collectionStatus: statusLabel,
        status: statusLabel,
        mode,
        myRating,
        doubanRating: "",
        markedAt,
        releaseDate,
        platforms: platforms.join(" / "),
        genres: genres.join(" / "),
        developer: "",
        publisher: "",
        aliases: "",
        summary: "",
        comment,
        tags,
        visibility,
        fetchStatus: "pending"
      });
    }
    const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || "", options.peopleId || "");
    return {
      status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
      items,
      nextUrl,
      reason: ""
    };
  }
  function parseDramaListPage(doc, options = {}) {
    if (!doc || typeof doc.querySelector !== "function") {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "invalid document" };
    }
    if (isBlockedResponse(doc)) {
      return { status: PARSE_STATUS.BLOCKED, items: [], nextUrl: "", reason: "\u9700\u8981\u767B\u5F55\u6216\u89E6\u53D1\u8C46\u74E3\u9A8C\u8BC1" };
    }
    const container = doc.querySelector(".drama-list, .grid-view, .common-list");
    const cards = Array.from(doc.querySelectorAll(".drama-list .item, .grid-view .item, .drama-item, .common-list .common-item"));
    if (!cards.length) {
      if (container) {
        return { status: PARSE_STATUS.EMPTY, items: [], nextUrl: "", reason: "\u821E\u53F0\u5267\u5217\u8868\u4E3A\u7A7A" };
      }
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, items: [], nextUrl: "", reason: "\u672A\u8BC6\u522B\u5230\u821E\u53F0\u5267\u5217\u8868\u5BB9\u5668" };
    }
    const mode = toStr3(options.mode || "collect").toLowerCase();
    const statusLabel = EXTENDED_STATUS_LABELS.drama[mode] || "\u770B\u8FC7";
    const items = [];
    const seen = /* @__PURE__ */ new Set();
    for (const card of cards) {
      const link = card.querySelector('.title a[href*="/drama/"], a[href*="/location/drama/"], a[href*="/drama/"]');
      const href = toStr3(link && link.getAttribute("href"));
      const idMatch = href.match(/\/drama\/(\d+)/);
      const subjectId = idMatch ? idMatch[1] : "";
      if (!subjectId || seen.has(subjectId)) continue;
      seen.add(subjectId);
      const url = href.startsWith("http") ? href : `https://www.douban.com${href.startsWith("/") ? "" : "/"}${href}`;
      const title = cleanText(link ? link.textContent : "") || `\u821E\u53F0\u5267 ${subjectId}`;
      const img = card.querySelector("img[src]");
      const cover = toStr3(img && img.getAttribute("src"));
      const introEl = card.querySelector(".intro, .desc");
      const introText = cleanText(introEl ? introEl.textContent : "");
      const dateEl = card.querySelector(".date");
      const markedAt = normalizeIsoDate(cleanText(dateEl ? dateEl.textContent : ""));
      const myRating = parseRatingFromNode(card);
      const commentEl = card.querySelector(".comment, .user-comment");
      const comment = commentEl ? cleanText(visibleText(commentEl)) : "";
      const tags = parseTagsFromNode(card);
      const visibility = parseVisibilityFromNode(card);
      items.push({
        media: EXTENDED_MEDIA_TYPES.DRAMA,
        mediaType: EXTENDED_MEDIA_TYPES.DRAMA,
        subjectId,
        title,
        url,
        cover,
        collectionStatus: statusLabel,
        status: statusLabel,
        mode,
        myRating,
        doubanRating: "",
        markedAt,
        director: "",
        writer: "",
        actors: "",
        troupe: "",
        venue: "",
        genres: introText,
        premiereDate: "",
        duration: "",
        summary: "",
        comment,
        tags,
        visibility,
        fetchStatus: "pending"
      });
    }
    const nextUrl = extractExtendedNextPageUrl(doc, options.currentUrl || "", options.peopleId || "");
    return {
      status: items.length ? PARSE_STATUS.OK : PARSE_STATUS.EMPTY,
      items,
      nextUrl,
      reason: ""
    };
  }
  var EXTENDED_CSV_SCHEMAS = Object.freeze({
    review: Object.freeze([
      { key: "title", label: "\u957F\u8BC4\u6807\u9898" },
      { key: "subjectTitle", label: "\u5173\u8054\u6761\u76EE" },
      { key: "subjectMediaLabel", label: "\u5206\u7C7B" },
      { key: "myRating", label: "\u6211\u7684\u8BC4\u5206" },
      { key: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4" },
      { key: "usefulCount", label: "\u6709\u7528\u6570" },
      { key: "replyCount", label: "\u56DE\u5E94\u6570" },
      { key: "hasSpoiler", label: "\u542B\u5267\u900F" },
      { key: "visibility", label: "\u53EF\u89C1\u6027" },
      { key: "summary", label: "\u6458\u8981" },
      { key: "bodyMarkdown", label: "\u957F\u8BC4\u6B63\u6587" },
      { key: "url", label: "\u957F\u8BC4\u94FE\u63A5" },
      { key: "subjectUrl", label: "\u6761\u76EE\u94FE\u63A5" }
    ]),
    game: Object.freeze([
      { key: "title", label: "\u6E38\u620F\u540D" },
      { key: "collectionStatus", label: "\u72B6\u6001" },
      { key: "myRating", label: "\u6211\u7684\u8BC4\u5206" },
      { key: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206" },
      { key: "markedAt", label: "\u6807\u8BB0\u65E5\u671F" },
      { key: "platforms", label: "\u5E73\u53F0" },
      { key: "genres", label: "\u7C7B\u578B" },
      { key: "developer", label: "\u5F00\u53D1\u5546" },
      { key: "publisher", label: "\u53D1\u884C\u5546" },
      { key: "releaseDate", label: "\u53D1\u884C\u65E5\u671F" },
      { key: "tags", label: "\u6211\u7684\u6807\u7B7E" },
      { key: "comment", label: "\u6211\u7684\u77ED\u8BC4" },
      { key: "visibility", label: "\u53EF\u89C1\u6027" },
      { key: "url", label: "\u8C46\u74E3\u94FE\u63A5" }
    ]),
    drama: Object.freeze([
      { key: "title", label: "\u821E\u53F0\u5267\u540D" },
      { key: "collectionStatus", label: "\u72B6\u6001" },
      { key: "myRating", label: "\u6211\u7684\u8BC4\u5206" },
      { key: "doubanRating", label: "\u8C46\u74E3\u8BC4\u5206" },
      { key: "markedAt", label: "\u6807\u8BB0\u65E5\u671F" },
      { key: "director", label: "\u5BFC\u6F14" },
      { key: "writer", label: "\u7F16\u5267" },
      { key: "actors", label: "\u4E3B\u6F14" },
      { key: "troupe", label: "\u5267\u56E2/\u51FA\u54C1\u65B9" },
      { key: "venue", label: "\u5267\u573A" },
      { key: "genres", label: "\u7C7B\u578B" },
      { key: "premiereDate", label: "\u9996\u6F14\u65E5\u671F" },
      { key: "tags", label: "\u6211\u7684\u6807\u7B7E" },
      { key: "comment", label: "\u6211\u7684\u77ED\u8BC4" },
      { key: "visibility", label: "\u53EF\u89C1\u6027" },
      { key: "url", label: "\u8C46\u74E3\u94FE\u63A5" }
    ])
  });
  function formatCellValue(item, key) {
    const val = item && item[key];
    if (val === null || val === void 0) return "";
    if (key === "tags") return Array.isArray(val) ? val.join(" / ") : toStr3(val);
    if (key === "hasSpoiler") return val ? "\u662F" : "\u5426";
    if (key === "visibility") return val === "private" ? "\u4EC5\u81EA\u5DF1\u53EF\u89C1" : "\u516C\u5F00";
    return toStr3(val);
  }
  function buildExtendedMediaCsv(items, media) {
    const schema = EXTENDED_CSV_SCHEMAS[media];
    if (!schema) throw new Error(`\u672A\u77E5\u6269\u5C55\u54C1\u7C7B: ${media}`);
    const rows = (Array.isArray(items) ? items : []).filter((x) => x && (x.media === media || x.mediaType === media));
    const headerLine = schema.map((col) => escapeCsvValue(col.label)).join(",");
    const dataLines = rows.map(
      (item) => schema.map((col) => escapeCsvValue(formatCellValue(item, col.key))).join(",")
    );
    return UTF8_BOM + [headerLine, ...dataLines].join("\r\n") + "\r\n";
  }
  function buildExtendedMediaXlsx(items) {
    const list = Array.isArray(items) ? items : [];
    const sheetDefs = [
      { media: "review", name: "\u957F\u8BC4" },
      { media: "game", name: "\u6E38\u620F" },
      { media: "drama", name: "\u821E\u53F0\u5267" }
    ];
    const sheets = [];
    for (const def of sheetDefs) {
      const sub = list.filter((x) => x && (x.media === def.media || x.mediaType === def.media));
      if (!sub.length) continue;
      const schema = EXTENDED_CSV_SCHEMAS[def.media];
      const headers = schema.map((c) => ({ key: c.key, label: c.label }));
      const rows = sub.map((item) => {
        const obj = {};
        for (const col of schema) {
          obj[col.key] = formatCellValue(item, col.key);
        }
        return obj;
      });
      sheets.push({ name: def.name, headers, rows });
    }
    if (!sheets.length) return null;
    return buildMultiSheetXlsx(sheets);
  }
  function buildExtendedObsidianMarkdown(item) {
    const media = toStr3(item.media || item.mediaType);
    const fm = ["---"];
    fm.push(`title: ${yamlSerializeString(toStr3(item.title))}`);
    fm.push(`media: ${yamlSerializeString(media)}`);
    if (item.collectionStatus) fm.push(`status: ${yamlSerializeString(item.collectionStatus)}`);
    if (item.myRating) fm.push(`my_rating: ${Number(item.myRating)}`);
    if (item.doubanRating) fm.push(`douban_rating: ${Number(item.doubanRating) || yamlSerializeString(item.doubanRating)}`);
    if (item.markedAt || item.publishedAt) fm.push(`date: ${yamlSerializeString(item.markedAt || item.publishedAt)}`);
    if (media === "review" && item.subjectTitle) fm.push(`subject: ${yamlSerializeString(item.subjectTitle)}`);
    if (media === "game" && item.platforms) fm.push(`platforms: ${yamlSerializeString(item.platforms)}`);
    if (media === "drama" && item.director) fm.push(`director: ${yamlSerializeString(item.director)}`);
    if (Array.isArray(item.tags) && item.tags.length) fm.push(`tags: ${yamlSerializeArray(item.tags)}`);
    if (item.visibility === "private") fm.push('visibility: "private"');
    if (item.url) fm.push(`douban_url: ${yamlSerializeString(item.url)}`);
    fm.push("---", "");
    const body = [];
    body.push(`# ${toStr3(item.title) || "\u672A\u547D\u540D\u6761\u76EE"}`);
    body.push("");
    if (media === "review") {
      if (item.subjectTitle) body.push(`> \u5173\u8054\u6761\u76EE\uFF1A${item.subjectTitle}${item.subjectUrl ? `\uFF08${item.subjectUrl}\uFF09` : ""}`);
      if (item.hasSpoiler) body.push("> \u5267\u900F\u63D0\u793A\uFF1A\u672C\u7BC7\u957F\u8BC4\u5305\u542B\u5267\u900F");
      body.push("");
      body.push(toStr3(item.bodyMarkdown || item.bodyText || item.summary || "\uFF08\u6B63\u6587\u672A\u6293\u53D6\uFF09"));
    } else {
      if (item.comment) {
        body.push("## \u6211\u7684\u77ED\u8BC4", "", toStr3(item.comment), "");
      }
      if (item.summary) {
        body.push("## \u7B80\u4ECB", "", toStr3(item.summary), "");
      }
    }
    return fm.join("\n") + body.join("\n") + "\n";
  }
  function buildExtendedMediaBundle(items, options = {}) {
    const list = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
    const reviews = list.filter((x) => x.media === "review" || x.mediaType === "review");
    const games = list.filter((x) => x.media === "game" || x.mediaType === "game");
    const dramas = list.filter((x) => x.media === "drama" || x.mediaType === "drama");
    const files = [];
    if (reviews.length) {
      files.push({ fileName: "reviews.csv", content: buildExtendedMediaCsv(reviews, "review") });
    }
    if (games.length) {
      files.push({ fileName: "games.csv", content: buildExtendedMediaCsv(games, "game") });
    }
    if (dramas.length) {
      files.push({ fileName: "dramas.csv", content: buildExtendedMediaCsv(dramas, "drama") });
    }
    const xlsxBytes = buildExtendedMediaXlsx(list);
    if (xlsxBytes) {
      files.push({ fileName: "douban-extended-media.xlsx", content: xlsxBytes });
    }
    const usedMdPaths = /* @__PURE__ */ new Set();
    const addObsidianMd = (folder, arr) => {
      arr.forEach((item, idx) => {
        const base = normalizeFileBaseName(item.title || `${folder}-${item.subjectId || idx + 1}`, { maxLen: 64 });
        let rel = `obsidian/${folder}/${base}.md`;
        if (usedMdPaths.has(rel)) {
          rel = `obsidian/${folder}/${base}-${item.subjectId || idx + 1}.md`;
        }
        usedMdPaths.add(rel);
        files.push({ fileName: rel, content: buildExtendedObsidianMarkdown(item) });
      });
    };
    addObsidianMd("reviews", reviews);
    addObsidianMd("games", games);
    addObsidianMd("dramas", dramas);
    if (files.length) {
      const readme = [
        "\u8C46\u74E3\u6269\u5C55\u54C1\u7C7B\u5907\u4EFD\u8BF4\u660E\uFF08\u957F\u8BC4 / \u6E38\u620F / \u821E\u53F0\u5267\uFF09",
        `\u751F\u6210\u65E5\u671F\uFF1A${options.datePart || (/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`,
        "",
        `\u7EDF\u8BA1\uFF1A\u957F\u8BC4 ${reviews.length} \u7BC7 | \u6E38\u620F ${games.length} \u6761 | \u821E\u53F0\u5267 ${dramas.length} \u6761`,
        "",
        "\u76EE\u5F55\u5305\u542B\uFF1A",
        "- reviews.csv / games.csv / dramas.csv\uFF1A\u5206\u54C1\u7C7B UTF-8 CSV\uFF08\u53EF\u76F4\u63A5\u5BFC\u5165 Excel / Notion\uFF09",
        "- douban-extended-media.xlsx\uFF1A\u591A\u5DE5\u4F5C\u8868\u6C47\u603B Excel",
        "- obsidian/<\u54C1\u7C7B>/*.md\uFF1A\u5E26 YAML Frontmatter \u7684 Obsidian \u72EC\u7ACB\u7B14\u8BB0",
        ""
      ].join("\n");
      files.push({ fileName: "README-extended.txt", content: readme });
    }
    return {
      files,
      counts: {
        review: reviews.length,
        game: games.length,
        drama: dramas.length,
        total: reviews.length + games.length + dramas.length
      }
    };
  }

  // src/extension-popup-logic.mjs
  var EXT_OPEN_PANEL_MESSAGE_TYPE = "DBX_OPEN_PANEL";
  var POPUP_QUICK_LINKS = Object.freeze([
    Object.freeze({ id: "mine", label: "\u6211\u7684\u4E3B\u9875", url: "https://www.douban.com/mine/", group: "primary" }),
    Object.freeze({ id: "book", label: "\u6211\u7684\u8BFB\u4E66", url: "https://book.douban.com/mine", group: "core" }),
    Object.freeze({ id: "movie", label: "\u6211\u7684\u7535\u5F71", url: "https://movie.douban.com/mine", group: "core" }),
    Object.freeze({ id: "music", label: "\u6211\u7684\u97F3\u4E50", url: "https://music.douban.com/mine", group: "core" }),
    Object.freeze({ id: "note", label: "\u6211\u7684\u65E5\u8BB0", url: "https://www.douban.com/mine?status=notes", group: "core" }),
    Object.freeze({ id: "broadcast", label: "\u6211\u7684\u5E7F\u64AD", url: "https://www.douban.com/mine?status=statuses", group: "core" }),
    Object.freeze({ id: "review", label: "\u6211\u7684\u957F\u8BC4", url: "https://www.douban.com/mine?status=reviews", group: "extended" }),
    Object.freeze({ id: "game", label: "\u6211\u7684\u6E38\u620F", url: "https://www.douban.com/mine?status=games", group: "extended" }),
    Object.freeze({ id: "drama", label: "\u6211\u7684\u821E\u53F0\u5267", url: "https://www.douban.com/mine?status=drama", group: "extended" })
  ]);

  // src/broadcast-parser.mjs
  var BROADCAST_ITEM_SELECTORS = Object.freeze([
    "div.stream-items div.new-status.status-wrapper",
    // [E2][E3] 当前线上结构
    "div.stream-items .status-item",
    // [E1]
    ".stream-items [data-sid]",
    "[data-sid].status-wrapper",
    "[data-sid].status-item"
  ]);
  var BROADCAST_LIST_CONTAINER_SELECTORS = Object.freeze([
    "div.stream-items",
    ".stream-items",
    "#content .article"
  ]);
  var BODY_SELECTORS = [
    ".status-saying",
    // 「说句话」
    ".text",
    // 通用（[E2]）
    ".content p",
    // 推荐网页/标记类（[E2]）
    ".content",
    "blockquote p",
    "blockquote",
    ".status-content"
  ];
  var TIME_SELECTORS = [".created_at", ".lnk-time", "a.lnk-time", ".feed-created-time", "time"];
  var AUTHOR_SELECTORS = [".lnk-people", ".user-name", ".feed-author a", 'a[href*="/people/"]'];
  var IMAGE_SELECTORS = [".status-images img", ".topic-pics img", ".pics-wrapper img", ".photo img", ".mod img"];
  var CARD_SELECTORS = [".subject-card", ".card", ".item-nav", ".recommendation"];
  var VIDEO_SELECTORS = ["video", ".video-source", 'a[href*="/movie/"][data-valuelink], .video a'];
  var RESHARE_WRAPPERS = [".status-real-wrapper", ".reshared-status", ".status-reshared-wrapper"];
  var BROADCAST_ACTIVITY = Object.freeze({
    "status": { label: "\u8BF4\u53E5\u8BDD", kind: "text" },
    "status/photo": { label: "\u53D1\u7167\u7247", kind: "photo" },
    "sharing_url": { label: "\u63A8\u8350\u7F51\u9875", kind: "link" },
    "miniblog": { label: "\u5199\u65E5\u8BB0", kind: "note" },
    "note": { label: "\u5199\u65E5\u8BB0", kind: "note" },
    "photo": { label: "\u4E0A\u4F20\u7167\u7247", kind: "photo" },
    "book": { label: "\u6807\u8BB0\u56FE\u4E66", kind: "subject" },
    "movie": { label: "\u6807\u8BB0\u7535\u5F71", kind: "subject" },
    "music": { label: "\u6807\u8BB0\u97F3\u4E50", kind: "subject" },
    "book_review": { label: "\u4E66\u8BC4", kind: "review" },
    "movie_review": { label: "\u5F71\u8BC4", kind: "review" },
    "music_review": { label: "\u4E50\u8BC4", kind: "review" },
    "group/join": { label: "\u52A0\u5165\u5C0F\u7EC4", kind: "group" },
    "group/topic": { label: "\u8BDD\u9898\u8BA8\u8BBA", kind: "group" },
    "personal/topic": { label: "\u4E2A\u4EBA\u8BDD\u9898", kind: "group" },
    "follow": { label: "\u5173\u6CE8\u4E86\u6210\u5458", kind: "social" },
    "ebook_purchase": { label: "\u8D2D\u4E70\u7535\u5B50\u4E66", kind: "subject" },
    "reshare": { label: "\u8F6C\u64AD", kind: "reshare" }
  });
  var BROADCAST_FIELDS = Object.freeze([
    "media",
    "mediaType",
    "subjectId",
    "broadcastId",
    "title",
    "bodyText",
    "bodyMarkdown",
    "activity",
    "activityLabel",
    "activityKind",
    "author",
    "authorUrl",
    "publishedAt",
    "publishedAtRaw",
    "publishedAtSource",
    "link",
    "images",
    "videos",
    "embeddedLinks",
    "repost",
    "subjectRef",
    "stats",
    "fetchStatus",
    "fetchError"
  ]);
  function parseBroadcastTime(parts = {}, now = /* @__PURE__ */ new Date()) {
    const raw = String(parts.title || parts.text || parts.iso || "").trim();
    const out = { iso: null, raw, source: "none", precision: "day", error: null };
    if (parts.iso) {
      const t = Date.parse(String(parts.iso));
      if (!Number.isNaN(t)) {
        out.iso = new Date(t).toISOString();
        out.source = "iso";
        out.precision = /\d{2}:\d{2}/.test(String(parts.iso)) ? "second" : "day";
        return out;
      }
    }
    const tsRaw = parts.dataTime === void 0 || parts.dataTime === null ? "" : String(parts.dataTime).trim();
    if (tsRaw && /^\d{9,13}$/.test(tsRaw)) {
      const ms = tsRaw.length <= 10 ? Number(tsRaw) * 1e3 : Number(tsRaw);
      if (Number.isFinite(ms) && ms > 0) {
        out.iso = new Date(ms).toISOString();
        out.source = "timestamp";
        out.precision = "second";
        return out;
      }
      out.error = `data-time \u6570\u503C\u5F02\u5E38: ${tsRaw}`;
    }
    for (const candidate of [parts.title, parts.text]) {
      const parsed = parseAbsoluteDateText(candidate);
      if (parsed) {
        out.iso = parsed.iso;
        out.source = candidate === parts.title ? "title" : "text";
        out.precision = parsed.precision;
        return out;
      }
    }
    const rel = parseRelativeDateText(parts.text, now);
    if (rel) {
      out.iso = rel.iso;
      out.source = "text";
      out.precision = rel.precision;
      out.error = rel.approximated ? "\u76F8\u5BF9\u65F6\u95F4\uFF0C\u6309\u5C0F\u65F6\u7EA7\u8FD1\u4F3C" : null;
      return out;
    }
    if (raw) out.error = out.error || `\u65E0\u6CD5\u8BC6\u522B\u7684\u65F6\u95F4\u6587\u672C: ${raw.slice(0, 40)}`;
    return out;
  }
  var ABS_PATTERNS = [
    // 2023-05-23 20:09:17 / 2023-05-23 20:09 / 2023-05-23
    { re: /(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/, secondGroups: [4, 5, 6] },
    // 2023年5月23日 20:09
    { re: /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*(\d{1,2}):(\d{2})(?::(\d{2}))?)?/, secondGroups: [4, 5, 6] }
  ];
  function daysInCivilMonth(year, month) {
    const leap = year % 4 === 0 && year % 100 !== 0 || year % 400 === 0;
    return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1] || 0;
  }
  function parseAbsoluteDateText(text) {
    const s = String(text || "").trim();
    if (!s) return null;
    for (const { re, secondGroups } of ABS_PATTERNS) {
      const m = s.match(re);
      if (!m) continue;
      const year = Number(m[1]);
      const month = Number(m[2]);
      const day = Number(m[3]);
      if (month < 1 || month > 12 || day < 1) return null;
      if (day > daysInCivilMonth(year, month)) return null;
      const hour = m[secondGroups[0]] ? Number(m[secondGroups[0]]) : 0;
      const minute = m[secondGroups[1]] ? Number(m[secondGroups[1]]) : 0;
      const second = m[secondGroups[2]] ? Number(m[secondGroups[2]]) : 0;
      if (hour > 23 || minute > 59 || second > 59) return null;
      const ms = Date.UTC(year, month - 1, day, hour - 8, minute, second);
      if (Number.isNaN(ms)) return null;
      return {
        iso: new Date(ms).toISOString(),
        precision: m[secondGroups[0]] ? "second" : "day"
      };
    }
    return null;
  }
  function parseRelativeDateText(text, now) {
    const s = String(text || "").trim();
    if (!s) return null;
    const base = now instanceof Date && !Number.isNaN(now.getTime()) ? now : /* @__PURE__ */ new Date();
    const cn = new Date(base.getTime() + 8 * 3600 * 1e3);
    if (/^\s*(刚刚|现在)\s*$/.test(s)) return { iso: base.toISOString(), precision: "second", approximated: true };
    const days = s.match(/^(\d{1,2})\s*天前$/);
    if (days) {
      const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() - Number(days[1]), 0, 0, 0) - 8 * 3600 * 1e3);
      return { iso: d.toISOString(), precision: "day", approximated: false };
    }
    if (/^今天/.test(s)) {
      const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate(), 0, 0, 0) - 8 * 3600 * 1e3);
      return { iso: d.toISOString(), precision: "day", approximated: false };
    }
    if (/^昨天/.test(s)) {
      const d = new Date(Date.UTC(cn.getUTCFullYear(), cn.getUTCMonth(), cn.getUTCDate() - 1, 0, 0, 0) - 8 * 3600 * 1e3);
      return { iso: d.toISOString(), precision: "day", approximated: false };
    }
    const hours = s.match(/^(\d{1,3})\s*小时前$/);
    if (hours) return { iso: new Date(base.getTime() - Number(hours[1]) * 3600 * 1e3).toISOString(), precision: "second", approximated: true };
    const mins = s.match(/^(\d{1,3})\s*分钟前$/);
    if (mins) return { iso: new Date(base.getTime() - Number(mins[1]) * 60 * 1e3).toISOString(), precision: "second", approximated: true };
    const md = s.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
    if (md) {
      const month = Number(md[2]);
      const day = Number(md[3]);
      if (month < 1 || month > 12 || day < 1 || day > 31) return null;
      const year = md[1] ? Number(md[1]) : cn.getUTCFullYear();
      let ms = Date.UTC(year, month - 1, day, 0, 0, 0) - 8 * 3600 * 1e3;
      if (!md[1] && ms > base.getTime() + 31 * 86400 * 1e3) ms = Date.UTC(year - 1, month - 1, day, 0, 0, 0) - 8 * 3600 * 1e3;
      return { iso: new Date(ms).toISOString(), precision: "day", approximated: !md[1] };
    }
    return null;
  }
  function queryFirst(selectors, root) {
    if (!root || typeof root.querySelector !== "function") return null;
    for (const sel of selectors) {
      try {
        const el = root.querySelector(sel);
        if (el) return el;
      } catch (_) {
      }
    }
    return null;
  }
  function queryAllFlat(selectors, root) {
    const out = [];
    if (!root || typeof root.querySelectorAll !== "function") return out;
    for (const sel of selectors) {
      let list = [];
      try {
        list = Array.from(root.querySelectorAll(sel));
      } catch (_) {
        continue;
      }
      for (const el of list) if (!out.includes(el)) out.push(el);
    }
    return out;
  }
  function absUrl(href, baseUrl) {
    if (!href) return "";
    const s = String(href).trim();
    if (!s || s === "#" || /^(javascript|data):/i.test(s)) return "";
    try {
      return new URL(s, baseUrl || "https://www.douban.com/").href;
    } catch (_) {
      return s;
    }
  }
  function upgradeImageUrl(url) {
    const s = String(url || "");
    if (!s) return "";
    return s.replace(/\/(small|square|thumb|icon|medium)\//, "/large/");
  }
  var META_NODE_SELECTORS = [".activity", ".reshared_by", ".created_at", ".lnk-time", "time", ".actions", ".operate", ".share-status", ".lite-comment", "script", "style", "noscript", "template"];
  function stripMetaNodes(el) {
    if (!el || typeof el.cloneNode !== "function") return el ? String(el.textContent || "") : "";
    const clone = el.cloneNode(true);
    for (const sel of META_NODE_SELECTORS) {
      let list = [];
      try {
        list = Array.from(clone.querySelectorAll(sel));
      } catch (_) {
        continue;
      }
      for (const bad of list) {
        try {
          bad.parentNode && bad.parentNode.removeChild(bad);
        } catch (_) {
        }
      }
    }
    return String(clone.textContent || "");
  }
  function readImages(root, baseUrl) {
    const seen = /* @__PURE__ */ new Set();
    const images = [];
    for (const img of queryAllFlat(IMAGE_SELECTORS, root)) {
      const small = absUrl(img.getAttribute("src") || img.getAttribute("data-src") || img.getAttribute("data-original"), baseUrl);
      if (!small) continue;
      if (/\/icon\//.test(small) || /u\d{4,}\.jpg/i.test(small)) continue;
      const key = small;
      if (seen.has(key)) continue;
      seen.add(key);
      images.push({ url: small, large: upgradeImageUrl(small), alt: normalizeText(img.getAttribute("alt") || "") });
    }
    return images;
  }
  function readVideos(root, baseUrl) {
    const videos = [];
    for (const el of queryAllFlat(VIDEO_SELECTORS, root)) {
      const url = absUrl(el.getAttribute("src") || el.getAttribute("href") || el.getAttribute("data-valuelink"), baseUrl);
      if (!url) continue;
      videos.push({ url, title: normalizeText(el.getAttribute("title") || el.textContent || "") });
    }
    return videos;
  }
  function readEmbeddedLinks(root, selfLink, baseUrl) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    if (!root || typeof root.querySelectorAll !== "function") return out;
    let anchors = [];
    try {
      anchors = Array.from(root.querySelectorAll("a[href]"));
    } catch (_) {
      return out;
    }
    for (const a of anchors) {
      const href = absUrl(a.getAttribute("href"), baseUrl);
      if (!href || seen.has(href)) continue;
      if (selfLink && href === selfLink) continue;
      if (/\/people\/[^/]+\/?$/.test(href) && /lnk-people|user-name/.test(a.className || "")) continue;
      const text = normalizeText(a.textContent || a.getAttribute("title") || "");
      if (!text) continue;
      seen.add(href);
      out.push({ url: href, text });
    }
    return out.slice(0, 50);
  }
  function readCard(root, baseUrl) {
    const card = queryFirst(CARD_SELECTORS, root);
    if (!card) return null;
    const titleEl = queryFirst([".title a", ".title", "h3 a", 'a[href*="/subject/"]', "a[href]"], card);
    const img = queryFirst(["img"], card);
    const summaryEl = queryFirst([".card-summary", ".summary", ".desc", "p"], card);
    const ratingEl = queryFirst([".rating-stars", '[class*="rating"]'], card);
    const url = absUrl(titleEl && titleEl.getAttribute ? titleEl.getAttribute("href") : "", baseUrl);
    const title = normalizeText(titleEl ? titleEl.textContent : "");
    const starsText = ratingEl ? normalizeText(ratingEl.textContent) : "";
    const starMatch = starsText.match(/([1-5])\s*星/);
    const ratingText = starMatch ? starMatch[1] : "";
    const stars = ratingText ? Number(ratingText) : null;
    if (!title && !url) return null;
    return {
      title,
      url,
      summary: summaryEl ? normalizeText(summaryEl.textContent) : "",
      cover: img ? absUrl(img.getAttribute("src"), baseUrl) : "",
      rating: Number.isFinite(stars) ? stars : null
    };
  }
  function readActivity(root, atype, atypecn) {
    const el = queryFirst([".activity", ".feed-aty-name", ".action-type"], root);
    const fromDom = el ? normalizeText(el.textContent) : "";
    const known = BROADCAST_ACTIVITY[atype];
    const label = normalizeText(atypecn) || fromDom || (known ? known.label : "");
    return {
      label: label || (atype ? atype : "\u5E7F\u64AD"),
      kind: known ? known.kind : atype ? "other" : "text"
    };
  }
  function textToMarkdown(text) {
    const s = String(text || "");
    if (!s) return "";
    return s.replace(/\r\n?/g, "\n").trim();
  }
  function parseBroadcastItem(el, options = {}) {
    const index = Number.isFinite(options.index) ? options.index : 0;
    const baseUrl = options.baseUrl || "https://www.douban.com/";
    const errors = [];
    const attr = (name) => {
      try {
        return el && typeof el.getAttribute === "function" ? el.getAttribute(name) || "" : "";
      } catch (_) {
        return "";
      }
    };
    const broadcastId = String(attr("data-sid") || (el && el.id ? String(el.id).replace(/^status-/, "") : "")).trim();
    const repostWrapper = queryFirst(RESHARE_WRAPPERS, el);
    const ownRoot = repostWrapper && repostWrapper !== el ? el : el;
    const originalRoot = repostWrapper && repostWrapper !== el ? repostWrapper : null;
    const bodyEl = queryFirst(BODY_SELECTORS, ownRoot);
    let bodyText = bodyEl ? normalizeText(stripMetaNodes(bodyEl)) : "";
    if (!bodyText) {
      const fallback = queryFirst([".mod .bd", ".mod", ".status-item"], ownRoot);
      if (fallback) bodyText = normalizeText(stripMetaNodes(fallback)).slice(0, 500);
    }
    const images = readImages(ownRoot, baseUrl);
    const videos = readVideos(ownRoot, baseUrl);
    const timeEl = queryFirst(TIME_SELECTORS, el);
    const time = parseBroadcastTime({
      text: timeEl ? normalizeText(timeEl.textContent) : "",
      title: timeEl ? timeEl.getAttribute("title") || "" : "",
      dataTime: timeEl ? timeEl.getAttribute("data-time") || "" : ""
    }, options.now || /* @__PURE__ */ new Date());
    const linkAnchor = timeEl ? queryFirst(["a[href]"], timeEl) || (timeEl.tagName === "A" ? timeEl : null) : null;
    const permalink = absUrl(linkAnchor ? linkAnchor.getAttribute("href") : "", baseUrl);
    const authorEl = queryFirst(AUTHOR_SELECTORS, ownRoot);
    const authorUrl = absUrl(authorEl && authorEl.getAttribute ? authorEl.getAttribute("href") : "", baseUrl);
    const author = authorEl ? normalizeText(authorEl.textContent) : "";
    const atype = attr("data-atype");
    const activity = readActivity(ownRoot, atype, attr("data-atypecn"));
    const card = readCard(ownRoot, baseUrl);
    const embeddedLinks = readEmbeddedLinks(ownRoot, permalink, baseUrl);
    let repost = null;
    if (originalRoot) {
      const origId = originalRoot.getAttribute && originalRoot.getAttribute("data-sid") || "";
      const origBody = queryFirst(BODY_SELECTORS, originalRoot);
      const origAuthorEl = queryFirst(AUTHOR_SELECTORS, originalRoot);
      repost = {
        id: String(origId || "").trim(),
        author: origAuthorEl ? normalizeText(origAuthorEl.textContent) : "",
        authorUrl: origAuthorEl ? absUrl(origAuthorEl.getAttribute("href"), baseUrl) : "",
        text: origBody ? normalizeText(stripMetaNodes(origBody)) : "",
        images: readImages(originalRoot, baseUrl),
        card: readCard(originalRoot, baseUrl),
        link: (() => {
          const t = queryFirst(TIME_SELECTORS, originalRoot);
          const a = t ? queryFirst(["a[href]"], t) || (t.tagName === "A" ? t : null) : null;
          const direct = a ? absUrl(a.getAttribute("href"), baseUrl) : "";
          const sid = String(origId || "").trim();
          return direct || (sid ? `https://www.douban.com/status/${sid}/` : "");
        })()
      };
    }
    const stats = {};
    const likeEl = queryFirst([".like-count", '[class*="like"] .count', ".share-count"], el);
    if (likeEl) {
      const n = Number(normalizeText(likeEl.textContent).replace(/\D/g, ""));
      if (Number.isFinite(n)) stats.likes = n;
    }
    const commentEl = queryFirst([".comment-count", "[data-count]"], el);
    if (commentEl) {
      const n = Number((commentEl.getAttribute("data-count") || normalizeText(commentEl.textContent)).replace(/\D/g, ""));
      if (Number.isFinite(n)) stats.comments = n;
    }
    const placeholderEl = queryFirst([".unavailable", ".deleted", ".status-unavailable"], el);
    const collapsed = placeholderEl ? normalizeText(placeholderEl.textContent) : "";
    const isEmptyShell = !bodyText && !images.length && !videos.length && !card && !repost;
    const titleSource = collapsed ? { bodyText: "", card: null, activity, time } : { bodyText, card, activity, time };
    const title = buildBroadcastTitle(titleSource);
    if (!broadcastId) errors.push("\u7F3A\u5C11 data-sid\uFF08\u65E0\u6CD5\u53BB\u91CD\uFF09");
    if (!time.iso) errors.push(time.error || "\u65E0\u6CD5\u786E\u5B9A\u53D1\u5E03\u65F6\u95F4");
    const item = {
      media: "broadcast",
      mediaType: "broadcast",
      subjectId: broadcastId || `broadcast-${index}`,
      broadcastId: broadcastId || "",
      title,
      bodyText,
      bodyMarkdown: textToMarkdown(bodyText),
      activity: atype,
      activityLabel: activity.label,
      activityKind: activity.kind,
      author,
      authorUrl,
      publishedAt: time.iso,
      publishedAtRaw: time.raw,
      publishedAtSource: time.source,
      publishedAtPrecision: time.precision,
      link: permalink || (broadcastId ? `https://www.douban.com/status/${broadcastId}/` : ""),
      images,
      videos,
      embeddedLinks,
      repost,
      subjectRef: card ? { title: card.title, url: card.url, rating: card.rating, cover: card.cover, summary: card.summary } : null,
      stats,
      fetchStatus: collapsed || isEmptyShell ? "failed" : "completed",
      fetchError: collapsed ? `\u5185\u5BB9\u5DF2\u5220\u9664\u6216\u4E0D\u53EF\u89C1\uFF1A${collapsed}` : isEmptyShell ? "\u8BE5\u6761\u5E7F\u64AD\u6CA1\u6709\u53EF\u63D0\u53D6\u7684\u5185\u5BB9\uFF08\u53EF\u80FD\u662F\u5DF2\u5220\u9664/\u4EC5\u6743\u9650\u53EF\u89C1\uFF09" : ""
    };
    if (collapsed) {
      item.visibility = "deleted";
      item.bodyText = "";
      item.bodyMarkdown = "";
      item.images = [];
    } else if (isEmptyShell) {
      item.visibility = "empty";
    }
    if (errors.length) item.parseNotes = errors;
    return item;
  }
  function buildBroadcastTitle({ bodyText, card, activity, time }) {
    const firstLine = normalizeText(String(bodyText || "").split("\n")[0]);
    if (firstLine) return firstLine.length > 60 ? `${firstLine.slice(0, 60)}\u2026` : firstLine;
    if (card && card.title) return normalizeText(card.title);
    const stamp = time && (time.raw || time.iso) || "";
    return normalizeText(`${activity && activity.label || "\u5E7F\u64AD"} ${stamp}`.trim()) || "\uFF08\u65E0\u5185\u5BB9\u5E7F\u64AD\uFF09";
  }
  function detectBroadcastListPage(doc) {
    const result = { status: PARSE_STATUS.OK, container: null, reason: "" };
    if (!doc || !doc.body || typeof doc.querySelector !== "function") {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: "\u6CA1\u6709 document.body" };
    }
    const text = String(doc.body.textContent || "");
    if (/请输入验证码|安全验证|请重新登录/.test(text) && !findBroadcastItems(doc).length) {
      return { status: PARSE_STATUS.BLOCKED, container: null, reason: "\u9875\u9762\u8981\u6C42\u767B\u5F55/\u5B89\u5168\u9A8C\u8BC1" };
    }
    if (/找不到.*(页面|内容)|404|页面不存在/i.test(text.slice(0, 400)) && !findBroadcastItems(doc).length) {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: "\u9875\u9762\u4E0D\u5B58\u5728\u6216\u5DF2\u8FC1\u79FB" };
    }
    let container = null;
    for (const sel of BROADCAST_LIST_CONTAINER_SELECTORS) {
      try {
        container = doc.querySelector(sel);
        if (container) break;
      } catch (_) {
      }
    }
    const items = findBroadcastItems(doc);
    if (!container && !items.length) {
      return { status: PARSE_STATUS.STRUCTURE_MISMATCH, container: null, reason: "\u627E\u4E0D\u5230 .stream-items \u6216\u4EFB\u4F55\u5E26 data-sid \u7684\u6761\u76EE" };
    }
    result.container = container;
    return result;
  }
  function findBroadcastItems(root) {
    if (!root || typeof root.querySelectorAll !== "function") return [];
    for (const sel of BROADCAST_ITEM_SELECTORS) {
      let list = [];
      try {
        list = Array.from(root.querySelectorAll(sel));
      } catch (_) {
        continue;
      }
      if (list.length) return list;
    }
    try {
      return Array.from(root.querySelectorAll("[data-sid]"));
    } catch (_) {
      return [];
    }
  }
  function parseBroadcastItems(doc, options = {}) {
    const detected = detectBroadcastListPage(doc);
    const out = {
      items: [],
      status: detected.status,
      reason: detected.reason,
      duplicateIds: [],
      withoutId: 0,
      blocked: detected.status === PARSE_STATUS.BLOCKED,
      structureMismatch: detected.status === PARSE_STATUS.STRUCTURE_MISMATCH
    };
    if (detected.status !== PARSE_STATUS.OK) return out;
    const baseUrl = options.baseUrl || (doc && doc.location ? doc.location.href : "https://www.douban.com/");
    const seen = /* @__PURE__ */ new Set();
    const nodes = findBroadcastItems(doc);
    nodes.forEach((el, index) => {
      let item;
      try {
        item = parseBroadcastItem(el, { baseUrl, index, now: options.now });
      } catch (error) {
        out.items.push({
          media: "broadcast",
          mediaType: "broadcast",
          subjectId: `broadcast-broken-${index}`,
          broadcastId: "",
          title: `\uFF08\u89E3\u6790\u5931\u8D25\u7684\u6761\u76EE #${index + 1}\uFF09`,
          bodyText: "",
          bodyMarkdown: "",
          publishedAt: null,
          publishedAtRaw: "",
          link: "",
          images: [],
          videos: [],
          embeddedLinks: [],
          repost: null,
          fetchStatus: "failed",
          fetchError: `\u89E3\u6790\u5F02\u5E38\uFF1A${String(error && error.message || error)}`
        });
        return;
      }
      if (!item.broadcastId) {
        out.withoutId += 1;
        out.items.push(item);
        return;
      }
      if (seen.has(item.broadcastId)) {
        out.duplicateIds.push(item.broadcastId);
        return;
      }
      seen.add(item.broadcastId);
      out.items.push(item);
    });
    return out;
  }
  function broadcastStateKey(item) {
    if (!item || typeof item !== "object") return "";
    const id = String(item.broadcastId || item.subjectId || "").trim();
    return id ? `broadcast:${id}` : `broadcast:link:${String(item.link || item.title || "")}`;
  }

  // src/time-filter.mjs
  var TIME_FILTER_MODES = Object.freeze({
    ALL: "all",
    // 全部时间（默认）
    YEAR: "year",
    // 指定年份
    LAST_YEAR: "last1y",
    // 最近一年
    LAST_3YEARS: "last3y",
    // 最近三年
    CUSTOM: "custom"
    // 自定义起止
  });
  var TIME_FILTER_OPTIONS = Object.freeze([
    [TIME_FILTER_MODES.ALL, "\u5168\u90E8\u65F6\u95F4"],
    [TIME_FILTER_MODES.LAST_YEAR, "\u6700\u8FD1\u4E00\u5E74"],
    [TIME_FILTER_MODES.LAST_3YEARS, "\u6700\u8FD1\u4E09\u5E74"],
    [TIME_FILTER_MODES.YEAR, "\u6307\u5B9A\u5E74\u4EFD"],
    [TIME_FILTER_MODES.CUSTOM, "\u81EA\u5B9A\u4E49\u65E5\u671F\u8303\u56F4"]
  ]);
  var CN_OFFSET_MS = 8 * 3600 * 1e3;
  function toCivilDateCn(value) {
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return value.trim();
    const ms = toMillis(value);
    if (ms === null) return null;
    const cn = new Date(ms + CN_OFFSET_MS);
    const y = cn.getUTCFullYear();
    const m = String(cn.getUTCMonth() + 1).padStart(2, "0");
    const d = String(cn.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  function toMillis(value) {
    if (value === null || value === void 0 || value === "") return null;
    if (value instanceof Date) {
      const t2 = value.getTime();
      return Number.isNaN(t2) ? null : t2;
    }
    if (typeof value === "number") return Number.isFinite(value) ? value : null;
    const s = String(value).trim();
    if (!s) return null;
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
  }
  function cnDayStartMs(day) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ""));
    if (!m) return null;
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    const probe = Date.UTC(y, mo - 1, d, 0, 0, 0) - CN_OFFSET_MS;
    const back = toCivilDateCn(probe);
    return back === `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}` ? probe : null;
  }
  function normalizeDateInput(input) {
    const raw = String(input === null || input === void 0 ? "" : input).trim();
    if (!raw) return { ok: false, error: "\u65E5\u671F\u4E3A\u7A7A" };
    let m = raw.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/);
    if (m) {
      const day = `${m[1]}-${String(Number(m[2])).padStart(2, "0")}-${String(Number(m[3])).padStart(2, "0")}`;
      return cnDayStartMs(day) ? { ok: true, day } : { ok: false, error: `\u65E5\u671F\u4E0D\u5B58\u5728\uFF1A${raw}` };
    }
    m = raw.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (m) {
      const day = `${m[1]}-${m[2]}-${m[3]}`;
      return cnDayStartMs(day) ? { ok: true, day } : { ok: false, error: `\u65E5\u671F\u4E0D\u5B58\u5728\uFF1A${raw}` };
    }
    m = raw.match(/^(\d{4})[-/.](\d{1,2})月?$/);
    if (m) {
      const mo = Number(m[2]);
      if (mo < 1 || mo > 12) return { ok: false, error: `\u6708\u4EFD\u975E\u6CD5\uFF1A${raw}` };
      return { ok: true, day: `${m[1]}-${String(mo).padStart(2, "0")}-01`, endOfMonth: true };
    }
    m = raw.match(/^(\d{4})$/);
    if (m) return { ok: true, day: `${m[1]}-01-01`, endOfMonth: true, yearOnly: true };
    return { ok: false, error: `\u65E0\u6CD5\u8BC6\u522B\u7684\u65E5\u671F\uFF1A${raw}\uFF08\u8BF7\u7528 2024-05-01 \u8FD9\u79CD\u5199\u6CD5\uFF09` };
  }
  function lastDayOfMonth(year, month) {
    const d = new Date(Date.UTC(year, month, 0));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }
  function createDateFilter(spec = {}, options = {}) {
    const now = options.now instanceof Date ? options.now : /* @__PURE__ */ new Date();
    const mode = spec.mode || TIME_FILTER_MODES.ALL;
    const includeUndated = spec.includeUndated === true;
    const stats = { kept: 0, dropped: 0, undated: 0 };
    let fromDay = null;
    let toDay = null;
    let error = null;
    let label = "\u5168\u90E8\u65F6\u95F4";
    if (mode === TIME_FILTER_MODES.ALL) {
      label = "\u5168\u90E8\u65F6\u95F4";
    } else if (mode === TIME_FILTER_MODES.YEAR) {
      const y = Number(spec.year);
      if (!Number.isInteger(y) || y < 1900 || y > 2200) {
        error = `\u5E74\u4EFD\u65E0\u6548\uFF1A${spec.year}`;
      } else {
        fromDay = `${y}-01-01`;
        toDay = `${y}-12-31`;
        label = `${y} \u5E74`;
      }
    } else if (mode === TIME_FILTER_MODES.LAST_YEAR || mode === TIME_FILTER_MODES.LAST_3YEARS) {
      const years = mode === TIME_FILTER_MODES.LAST_YEAR ? 1 : 3;
      const endDay = toCivilDateCn(now);
      const startDate = new Date(now.getTime() + CN_OFFSET_MS);
      startDate.setUTCFullYear(startDate.getUTCFullYear() - years);
      fromDay = startDate.toISOString().slice(0, 10);
      toDay = endDay;
      label = `\u6700\u8FD1${years === 1 ? "\u4E00" : "\u4E09"}\u5E74\uFF08${fromDay} ~ ${toDay}\uFF09`;
    } else if (mode === TIME_FILTER_MODES.CUSTOM) {
      const fromInput = normalizeDateInput(spec.from);
      const toInput = normalizeDateInput(spec.to);
      if (!fromInput.ok && spec.from) error = `\u5F00\u59CB\u65E5\u671F\u65E0\u6548\uFF1A${fromInput.error}`;
      else if (!toInput.ok && spec.to) error = `\u7ED3\u675F\u65E5\u671F\u65E0\u6548\uFF1A${toInput.error}`;
      else if (!spec.from && !spec.to) error = "\u81EA\u5B9A\u4E49\u8303\u56F4\u81F3\u5C11\u9700\u8981\u586B\u5F00\u59CB\u6216\u7ED3\u675F\u65E5\u671F";
      else {
        if (fromInput.ok) fromDay = fromInput.day;
        if (toInput.ok) {
          toDay = toInput.endOfMonth ? lastDayOfMonth(Number(toInput.day.slice(0, 4)), Number(toInput.day.slice(5, 7))) : toInput.day;
        }
        if (fromDay && toDay && fromDay > toDay) {
          error = `\u5F00\u59CB\u65E5\u671F ${fromDay} \u665A\u4E8E\u7ED3\u675F\u65E5\u671F ${toDay}`;
        } else {
          label = `${fromDay || "\u4E0D\u9650"} ~ ${toDay || "\u4E0D\u9650"}`;
        }
      }
    } else {
      error = `\u672A\u77E5\u7684\u65F6\u95F4\u7B5B\u9009\u6A21\u5F0F\uFF1A${mode}`;
    }
    const active = !error && Boolean(fromDay || toDay);
    function decide(item) {
      if (!active) return { in: true, reason: "all" };
      const iso = item && (item.publishedAt || item.markedAt || item.date || item.time);
      const day = toCivilDateCn(iso);
      if (!day) {
        stats.undated += 1;
        return { in: includeUndated, reason: "undated" };
      }
      if (fromDay && day < fromDay) return { in: false, reason: "before" };
      if (toDay && day > toDay) return { in: false, reason: "after" };
      return { in: true, reason: "in-range" };
    }
    return {
      mode,
      ok: !error,
      error,
      fromDay,
      toDay,
      label,
      active,
      includeUndated,
      stats: () => ({ ...stats }),
      accepts: (item) => decide(item).in,
      decide
    };
  }
  function filterItemsByTime(items, filter) {
    const kept = [];
    const dropped = [];
    const undated = [];
    for (const item of items || []) {
      const d = filter.decide ? filter.decide(item) : { in: filter.accepts(item), reason: "" };
      if (d.in) kept.push(item);
      else {
        dropped.push(item);
        if (d.reason === "undated") undated.push(item);
      }
    }
    return { kept, dropped, undated, counts: { kept: kept.length, dropped: dropped.length, undated: undated.length } };
  }
  function decideStopPaging(input = {}) {
    const filter = input.filter || {};
    const pages = Array.isArray(input.pages) ? input.pages : [];
    if (!filter.active || !filter.fromDay) return { stop: false, reason: "no-lower-bound", evidence: "" };
    const required = Number.isInteger(input.consecutivePages) && input.consecutivePages > 0 ? input.consecutivePages : 2;
    if (pages.length < required) {
      return { stop: false, reason: "not-enough-pages", evidence: `\u5DF2\u6293 ${pages.length} \u9875 < ${required}` };
    }
    const tail = pages.slice(-required);
    let evidence = "";
    for (let i = 0; i < tail.length; i++) {
      const items = tail[i] || [];
      if (!items.length) {
        return { stop: false, reason: "empty-page", evidence: `\u5012\u6570\u7B2C ${tail.length - i} \u9875\u4E3A\u7A7A` };
      }
      for (const it of items) {
        const rawTime = it && (it.publishedAt || it.markedAt);
        if (!rawTime) {
          return { stop: false, reason: "undated-item-present", evidence: `\u7B2C ${i + 1} \u9875\u542B\u65E0\u65F6\u95F4\u6761\u76EE` };
        }
        if (it.fetchStatus === "failed") {
          return { stop: false, reason: "failed-item-present", evidence: `\u7B2C ${i + 1} \u9875\u542B\u6293\u53D6\u5931\u8D25\u6761\u76EE` };
        }
        const day = toCivilDateCn(rawTime);
        if (day === null) return { stop: false, reason: "undated-item-present" };
        if (day >= filter.fromDay) {
          return { stop: false, reason: "newer-item-present", evidence: `${day} >= ${filter.fromDay}` };
        }
      }
      evidence += `${tail[i].length}\u6761\u65E9\u4E8E${filter.fromDay} `;
    }
    return { stop: true, reason: "all-pages-older", evidence: evidence.trim() };
  }

  // src/broadcast-flow.mjs
  var TIME_FILTER_PARAMS = {
    MODE: "t_mode",
    YEAR: "t_year",
    FROM: "t_from",
    TO: "t_to",
    UNDATED: "t_undated"
  };
  function encodeTimeFilterParams(spec) {
    const out = {};
    const mode = String(spec && spec.mode || "all").trim().toLowerCase();
    if (!mode || mode === "all") return out;
    out[TIME_FILTER_PARAMS.MODE] = mode;
    if (mode === "year") {
      const year = Number(spec.year);
      if (Number.isInteger(year) && year >= 1900 && year <= 2999) {
        out[TIME_FILTER_PARAMS.YEAR] = String(year);
      }
    }
    if (mode === "custom") {
      if (spec && spec.from) out[TIME_FILTER_PARAMS.FROM] = String(spec.from);
      if (spec && spec.to) out[TIME_FILTER_PARAMS.TO] = String(spec.to);
    }
    if (spec && spec.includeUndated) out[TIME_FILTER_PARAMS.UNDATED] = "1";
    return out;
  }
  function readTimeFilterParams(params) {
    if (!params || typeof params.get !== "function") return null;
    const mode = String(params.get(TIME_FILTER_PARAMS.MODE) || "").trim().toLowerCase();
    if (!mode) return null;
    const spec = { mode, includeUndated: params.get(TIME_FILTER_PARAMS.UNDATED) === "1" };
    const yearRaw = params.get(TIME_FILTER_PARAMS.YEAR);
    if (yearRaw) {
      const year = Number(yearRaw);
      if (Number.isInteger(year) && year >= 1900 && year <= 2999) spec.year = year;
    }
    const from = params.get(TIME_FILTER_PARAMS.FROM);
    const to = params.get(TIME_FILTER_PARAMS.TO);
    if (from) spec.from = from;
    if (to) spec.to = to;
    return spec;
  }
  function applyTimeFilterParams(url, spec) {
    const encoded = encodeTimeFilterParams(spec);
    const keys = Object.values(TIME_FILTER_PARAMS);
    keys.forEach((key) => url.searchParams.delete(key));
    Object.keys(encoded).forEach((key) => url.searchParams.set(key, encoded[key]));
    return url;
  }
  function dedupeBroadcastPage(items) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    let duplicates = 0;
    let missingId = 0;
    (items || []).forEach((item) => {
      if (!item) return;
      if (!item.broadcastId && !item.subjectId) {
        missingId += 1;
        out.push(item);
        return;
      }
      const key = broadcastStateKey(item);
      if (seen.has(key)) {
        duplicates += 1;
        return;
      }
      seen.add(key);
      out.push(item);
    });
    return { items: out, duplicates, missingId };
  }
  function summarizeBroadcastPage({ items, filter, start, pageType }) {
    const list = Array.isArray(items) ? items : [];
    const counts = { inRange: 0, before: 0, after: 0, undated: 0, failed: 0 };
    list.forEach((item) => {
      if (!item) return;
      if (item.fetchStatus === "failed") counts.failed += 1;
      const reason = filter && typeof filter.decide === "function" ? filter.decide(item).reason : "all";
      if (reason === "undated") counts.undated += 1;
      else if (reason === "before") counts.before += 1;
      else if (reason === "after") counts.after += 1;
      else counts.inRange += 1;
    });
    const dated = list.length - counts.undated;
    return {
      start: typeof start === "number" ? start : null,
      items: list.length,
      inRange: counts.inRange,
      before: counts.before,
      after: counts.after,
      undated: counts.undated,
      failed: counts.failed,
      // 早停证据用 summaryPage 的字段名喂给 decideStopPaging（那里要求 allOlder / hasUndated / hasFailed）
      allOlder: Boolean(filter && filter.active === true) && list.length > 0 && dated === list.length && counts.before === list.length && counts.failed === 0,
      older: counts.before,
      hasUndated: counts.undated > 0,
      hasFailed: counts.failed > 0,
      // 紧凑时间索引：decideStopPaging 只读 publishedAt / fetchStatus 两个字段，
      // 所以这里只存这两个（每页 ~20 条 × 2 字段）。整条正文另存在 state.items 里，
      // 若把全文再抄一份进 pages，几百条广播就会顶满 localStorage 配额（P1-14 降级链的触发点）。
      rows: list.map((item) => item ? { publishedAt: item.publishedAt || null, fetchStatus: item.fetchStatus || "" } : null).filter(Boolean),
      pageType: pageType || "broadcast-list",
      at: (/* @__PURE__ */ new Date()).toISOString()
    };
  }
  function mergeBroadcastPage(state, page) {
    if (!state || !Array.isArray(state.items)) {
      throw new Error("mergeBroadcastPage \u9700\u8981\u4E00\u4E2A\u5E26 items \u6570\u7EC4\u7684\u5B58\u6863\u5BF9\u8C61");
    }
    const raw = page && Array.isArray(page.items) ? page.items : [];
    const deduped = dedupeBroadcastPage(raw);
    const merged = mergeItemsIntoState(state, deduped.items);
    if (!state.broadcast || typeof state.broadcast !== "object") state.broadcast = {};
    if (!Array.isArray(state.broadcast.pages)) state.broadcast.pages = [];
    if (page && page.summary) {
      const idx = state.broadcast.pages.findIndex((p) => p && p.start === page.summary.start);
      if (idx >= 0) state.broadcast.pages[idx] = page.summary;
      else state.broadcast.pages.push(page.summary);
    }
    return {
      added: merged.added,
      replaced: merged.replaced,
      skipped: merged.skipped,
      duplicates: deduped.duplicates,
      missingId: deduped.missingId,
      summary: page && page.summary ? page.summary : null
    };
  }
  function selectBroadcastExportItems(state, filter) {
    const all = state && Array.isArray(state.items) ? state.items : [];
    const result = filterItemsByTime(all, filter);
    return {
      items: result.kept,
      dropped: result.dropped,
      undated: result.undated,
      counts: result.counts,
      storedTotal: all.length
    };
  }
  function broadcastProgressLine(state, filter) {
    const stored = state && Array.isArray(state.items) ? state.items.length : 0;
    const pages = state && state.broadcast && Array.isArray(state.broadcast.pages) ? state.broadcast.pages.length : 0;
    const failed = state && Array.isArray(state.items) ? state.items.filter((i) => i && i.fetchStatus === "failed").length : 0;
    let inRange = stored;
    if (filter && filter.active === true) {
      inRange = filterItemsByTime(state.items, filter).kept.length;
    }
    const parts = [`\u5DF2\u6536\u96C6 ${stored} \u6761\u5E7F\u64AD`];
    if (filter && filter.active === true) parts.push(`\u5176\u4E2D ${inRange} \u6761\u5728\u300C${filter.label}\u300D\u8303\u56F4\u5185`);
    parts.push(`\u5DF2\u7FFB ${pages} \u9875`);
    if (failed) parts.push(`${failed} \u6761\u5185\u5BB9\u4E0D\u53EF\u8BFB\uFF08\u5DF2\u4FDD\u7559\u5E76\u6807\u6CE8\uFF09`);
    return parts.join("\uFF0C");
  }
  function decideBroadcastStop(state, filter, options = {}) {
    const pages = state && state.broadcast && Array.isArray(state.broadcast.pages) ? state.broadcast.pages : [];
    return decideStopPaging({
      filter,
      pages: pages.map((p) => p && Array.isArray(p.rows) ? p.rows : []),
      consecutivePages: options.consecutivePages
    });
  }

  // src/progress-ui.mjs
  var MEDIA_STAGE_ORDER = ["book", "movie", "music", "note", "broadcast"];
  var MEDIA_STAGE_META = Object.freeze({
    book: Object.freeze({ key: "book", label: "\u4E66\u7C4D", icon: "\u{1F4DA}", dir: "books" }),
    movie: Object.freeze({ key: "movie", label: "\u7535\u5F71", icon: "\u{1F3AC}", dir: "movies" }),
    music: Object.freeze({ key: "music", label: "\u97F3\u4E50", icon: "\u{1F3B5}", dir: "music" }),
    note: Object.freeze({ key: "note", label: "\u65E5\u8BB0", icon: "\u{1F4DD}", dir: "notes" }),
    broadcast: Object.freeze({ key: "broadcast", label: "\u5E7F\u64AD", icon: "\u{1F4AC}", dir: "broadcasts" })
  });
  function formatDurationClock(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return "00:00";
    const totalSec = Math.floor(n / 1e3);
    if (totalSec >= 3600) {
      const h = Math.floor(totalSec / 3600);
      const m2 = Math.floor(totalSec % 3600 / 60);
      return `${h}h ${String(m2).padStart(2, "0")}m`;
    }
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  function formatFileSize(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return "0 B";
    if (n < 1024) return `${Math.round(n)} B`;
    if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }
  function inferMediaKey(task) {
    if (!task || typeof task !== "object") return "";
    if (task.media && MEDIA_STAGE_META[task.media]) return task.media;
    const key = String(task.key || "");
    if (key.startsWith("book")) return "book";
    if (key.startsWith("movie")) return "movie";
    if (key.startsWith("music")) return "music";
    if (key.startsWith("note")) return "note";
    if (key.startsWith("broadcast")) return "broadcast";
    return "";
  }
  function summarizeBackupStages(tasks) {
    const list = Array.isArray(tasks) ? tasks : [];
    const buckets = /* @__PURE__ */ new Map();
    for (const key of MEDIA_STAGE_ORDER) buckets.set(key, []);
    for (const t of list) {
      const m = inferMediaKey(t);
      if (m && buckets.has(m)) buckets.get(m).push(t);
    }
    let totalActive = 0;
    let totalSettled = 0;
    const stages = [];
    for (const key of MEDIA_STAGE_ORDER) {
      const meta = MEDIA_STAGE_META[key];
      const group = buckets.get(key) || [];
      const active = group.filter((t) => t.status !== "skipped");
      const items = active.reduce((sum, t) => sum + (Number(t.items) || 0), 0);
      const pages = active.reduce((sum, t) => sum + (Number(t.pages) || 0), 0);
      const doneCount = active.filter((t) => t.status === "done").length;
      const failedCount = active.filter((t) => t.status === "failed").length;
      const runningCount = active.filter((t) => t.status === "running").length;
      totalActive += active.length;
      totalSettled += doneCount + failedCount;
      let state = "skipped";
      if (active.length > 0) {
        if (runningCount > 0) state = "running";
        else if (doneCount === active.length) state = "done";
        else if (failedCount > 0 && doneCount + failedCount === active.length) {
          state = doneCount > 0 ? "partial" : "failed";
        } else {
          state = "pending";
        }
      }
      stages.push({
        key,
        label: meta.label,
        icon: meta.icon,
        state,
        items,
        pages,
        activeTasks: active.length,
        doneTasks: doneCount,
        failedTasks: failedCount
      });
    }
    const percent = totalActive > 0 ? Math.min(100, Math.round(totalSettled / totalActive * 100)) : 100;
    return {
      stages,
      activeTasks: totalActive,
      settledTasks: totalSettled,
      percent
    };
  }
  function buildCompletionSummaryData({
    items = [],
    manifestTotals = {},
    zipBytes = 0,
    fileCount = 0,
    durationMs = 0,
    incomplete = false,
    hasMultiSheetXlsx = false,
    warnings = [],
    tasks = []
  } = {}) {
    const totals = manifestTotals && typeof manifestTotals === "object" ? manifestTotals : {};
    const categories = [];
    const seenDirs = /* @__PURE__ */ new Set();
    for (const key of MEDIA_STAGE_ORDER) {
      const meta = MEDIA_STAGE_META[key];
      const count = Number(totals[meta.dir]) || 0;
      seenDirs.add(meta.dir);
      if (count > 0) {
        categories.push({
          key: meta.key,
          dir: meta.dir,
          label: meta.label,
          icon: meta.icon,
          count
        });
      }
    }
    for (const [dir, rawCount] of Object.entries(totals)) {
      if (seenDirs.has(dir)) continue;
      const count = Number(rawCount) || 0;
      if (count > 0) {
        categories.push({ key: dir, dir, label: dir, icon: "\u{1F4C1}", count });
      }
    }
    const totalItems = Array.isArray(items) ? items.length : categories.reduce((sum, c) => sum + c.count, 0);
    const issueDetails = [];
    const seenIssues = /* @__PURE__ */ new Set();
    const pushIssue = (text) => {
      const clean = String(text || "").trim();
      if (!clean || seenIssues.has(clean)) return;
      seenIssues.add(clean);
      issueDetails.push(clean);
    };
    for (const t of Array.isArray(tasks) ? tasks : []) {
      if (!t || t.status !== "failed" && t.status !== "partial") continue;
      const reason = t.error || t.stoppedBy || (t.status === "failed" ? "\u6293\u53D6\u5931\u8D25" : "\u90E8\u5206\u5B8C\u6210");
      pushIssue(`${t.label || t.key || "\u4EFB\u52A1"}\uFF1A${reason}`);
    }
    for (const w of Array.isArray(warnings) ? warnings : []) {
      pushIssue(w);
    }
    return {
      incomplete: Boolean(incomplete),
      statusLabel: incomplete ? "\u90E8\u5206\u5B8C\u6210\uFF08\u53EF\u65AD\u70B9\u7EED\u4F20\uFF09" : "\u5907\u4EFD\u5B8C\u6210",
      totalItems,
      elapsedLabel: formatDurationClock(durationMs),
      sizeLabel: formatFileSize(zipBytes),
      fileCount: Number(fileCount) || 0,
      hasMultiSheetXlsx: Boolean(hasMultiSheetXlsx),
      warningCount: Array.isArray(warnings) ? warnings.length : 0,
      issueDetails,
      categories
    };
  }

  // src/backup-plan.mjs
  var MEDIA_HOST = Object.freeze({ book: "book.douban.com", movie: "movie.douban.com", music: "music.douban.com" });
  var TASK_MEDIA_LABEL = Object.freeze({ book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50", note: "\u65E5\u8BB0", broadcast: "\u5E7F\u64AD" });
  var BACKUP_TASKS = Object.freeze({
    BOOK_WISH: "book-wish",
    BOOK_DO: "book-do",
    BOOK_COLLECT: "book-collect",
    MOVIE_WISH: "movie-wish",
    MOVIE_DO: "movie-do",
    MOVIE_COLLECT: "movie-collect",
    MUSIC_WISH: "music-wish",
    MUSIC_DO: "music-do",
    MUSIC_COLLECT: "music-collect",
    NOTES: "notes",
    BROADCASTS: "broadcasts"
  });
  var TASK_DEFS = Object.freeze(
    [
      { media: "book", kind: "subject" },
      { media: "movie", kind: "subject" },
      { media: "music", kind: "subject" }
    ].flatMap(
      ({ media, kind }) => statusesOf(media).map(
        (s) => Object.freeze({
          key: statusTaskKey(media, s.code),
          media,
          mode: s.code,
          statusCode: s.code,
          statusLabel: s.label,
          host: MEDIA_HOST[media],
          path: s.path,
          label: `${TASK_MEDIA_LABEL[media]} \xB7 ${s.label}`,
          kind
        })
      )
    ).concat([
      Object.freeze({ key: BACKUP_TASKS.NOTES, media: "note", mode: "note", host: "www.douban.com", path: "notes", label: "\u65E5\u8BB0", kind: "note" }),
      Object.freeze({ key: BACKUP_TASKS.BROADCASTS, media: "broadcast", mode: "broadcast", host: "www.douban.com", path: "statuses", label: "\u5E7F\u64AD", kind: "broadcast" })
    ])
  );
  var BACKUP_MAX_PAGES_PER_TASK = 300;
  var BACKUP_MAX_ITEMS_PER_TASK = 6e3;
  function buildBackupTasks(options = {}) {
    const people = String(options.people || "").trim();
    if (!people) throw new Error("buildBackupTasks \u9700\u8981\u4E00\u4E2A\u8C46\u74E3\u7528\u6237\u540D/\u7528\u6237 ID\uFF08people\uFF09");
    const include = options.include || {};
    const only = Array.isArray(options.only) && options.only.length ? new Set(options.only) : null;
    return TASK_DEFS.filter((def) => only ? only.has(def.key) : include[def.key] !== false).map((def) => ({
      ...def,
      people,
      url: buildBackupTaskUrl(def, people, 0),
      status: "pending",
      pages: 0,
      items: 0,
      // 本轮增量（上限判定用）：跨轮续跑时 pages/items 是累计值，拿它们比上限会把
      // 第二次以后的每一轮都立刻截停（真机：广播永远停在 120 页）
      runPages: 0,
      runItems: 0,
      maxPages: Number(options.maxPages) || BACKUP_MAX_PAGES_PER_TASK,
      maxItems: Number(options.maxItems) || BACKUP_MAX_ITEMS_PER_TASK,
      added: 0,
      duplicates: 0,
      failedPages: 0,
      // 「这一档本来就是空的」由解析层确认（页面结构正常但零条目），与"抓失败"是两回事
      emptyConfirmed: false,
      error: "",
      stoppedBy: "",
      startedAt: null,
      finishedAt: null
    }));
  }
  function buildBackupTaskUrl(task, people, start = 0) {
    const url = new URL(`https://${task.host}/people/${encodeURIComponent(people)}/${task.path}`);
    url.searchParams.set("start", String(start));
    if (task.kind === "subject") {
      url.searchParams.set("sort", "time");
      url.searchParams.set("rating", "all");
      url.searchParams.set("filter", "all");
      url.searchParams.set("mode", "list");
    }
    return url.toString();
  }
  function nextBackupPage({ task, nextHref, visitedUrls, pageItems, totalItems }) {
    const visited = new Set(visitedUrls || []);
    const pageCount = Number.isFinite(Number(task.runPages)) && task.runPages !== void 0 && task.runPages !== null ? Number(task.runPages) : Number(task.pages) || 0;
    const collected = Number(totalItems) || 0;
    const itemsThisRun = task.runItems !== void 0 && task.runItems !== null ? Number(task.runItems) || 0 : collected;
    const maxPages = Number(task.maxPages) || BACKUP_MAX_PAGES_PER_TASK;
    const maxItems = Number(task.maxItems) || BACKUP_MAX_ITEMS_PER_TASK;
    if (pageCount >= maxPages) {
      return {
        next: null,
        stop: true,
        reason: `\u672C\u8F6E\u5DF2\u7FFB\u6EE1 ${pageCount} \u9875\uFF08\u5355\u8F6E\u4E0A\u9650 ${maxPages} \u9875\uFF09\uFF0C\u8FD9\u4E00\u6863\u53EF\u80FD\u8FD8\u6CA1\u5907\u5B8C\uFF1A\u518D\u70B9\u4E00\u6B21\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\u4F1A\u4ECE\u4E0B\u4E00\u9875\u63A5\u7740\u6293\uFF0C\u5DF2\u6293\u5230\u7684\u6761\u76EE\u4E0D\u4F1A\u91CD\u6293`
      };
    }
    if (itemsThisRun >= maxItems) {
      return {
        next: null,
        stop: true,
        reason: `\u672C\u8F6E\u5DF2\u6293\u6EE1 ${itemsThisRun} \u6761\uFF08\u5355\u8F6E\u6761\u6570\u4E0A\u9650 ${maxItems}\uFF09\uFF0C\u8FD9\u4E00\u6863\u53EF\u80FD\u8FD8\u6CA1\u5907\u5B8C\uFF1A\u518D\u8DD1\u4E00\u6B21\u4F1A\u4ECE\u65AD\u70B9\u7EE7\u7EED`
      };
    }
    const href = String(nextHref || "").trim();
    if (!href) return { next: null, stop: true, reason: "\u6CA1\u6709\u4E0B\u4E00\u9875\u94FE\u63A5\uFF08\u5DF2\u5230\u672B\u9875\uFF09" };
    let absolute;
    try {
      absolute = new URL(href, task.url).href;
    } catch (_) {
      return { next: null, stop: true, reason: "\u4E0B\u4E00\u9875\u94FE\u63A5\u65E0\u6CD5\u89E3\u6790" };
    }
    let targetOrigin;
    let baseOrigin;
    try {
      targetOrigin = new URL(absolute).origin;
      baseOrigin = new URL(task.url).origin;
    } catch (_) {
      return { next: null, stop: true, reason: "\u4E0B\u4E00\u9875 URL \u65E0\u6CD5\u89E3\u6790" };
    }
    if (targetOrigin !== baseOrigin) {
      return { next: null, stop: true, reason: `\u4E0B\u4E00\u9875\u6307\u5411\u5176\u5B83\u7AD9\u70B9\uFF08${targetOrigin}\uFF09` };
    }
    const basePerson = (new URL(task.url).pathname.match(/\/people\/([^/]+)/) || [])[1] || "";
    const nextPerson = (new URL(absolute).pathname.match(/\/people\/([^/]+)/) || [])[1] || "";
    if (basePerson && nextPerson && basePerson !== nextPerson) {
      return { next: null, stop: true, reason: `\u4E0B\u4E00\u9875\u6307\u5411\u5176\u5B83\u7528\u6237\uFF08${nextPerson}\uFF09` };
    }
    if (absolute === task.url) {
      return { next: null, stop: true, reason: "\u4E0B\u4E00\u9875\u6307\u5411\u672C\u9875\uFF08\u5206\u9875\u7EC4\u4EF6\u56DE\u6307\uFF09" };
    }
    if (visited.has(absolute)) {
      return { next: null, stop: true, reason: "\u4E0B\u4E00\u9875\u5DF2\u7ECF\u8BBF\u95EE\u8FC7\uFF08\u9632\u91CD\u590D\u6293\u53D6\uFF09" };
    }
    return { next: absolute, stop: false, reason: "" };
  }
  function recordBackupPage(task, { url, items, added = 0, duplicates = 0, error = "" }) {
    task.url = url || task.url;
    task.pages = (Number(task.pages) || 0) + 1;
    const count = Array.isArray(items) ? items.length : 0;
    task.items = (Number(task.items) || 0) + count;
    task.runPages = (Number(task.runPages) || 0) + 1;
    task.runItems = (Number(task.runItems) || 0) + count;
    task.added = (Number(task.added) || 0) + Number(added || 0);
    task.duplicates = (Number(task.duplicates) || 0) + Number(duplicates || 0);
    if (error) {
      task.failedPages = (Number(task.failedPages) || 0) + 1;
      task.error = String(error);
    }
    return task;
  }
  var SETTLED_STATUSES = /* @__PURE__ */ new Set(["done", "partial", "failed", "skipped"]);
  function backupTaskOutcome(task) {
    if (!task) return "pending";
    if (task.status === "skipped") return "skipped";
    const pages = Number(task.pages) || 0;
    const items = Number(task.items) || 0;
    if (pages === 0) return task.error ? "failed" : "pending";
    const failedPages = Number(task.failedPages) || 0;
    if (items === 0 && failedPages >= pages) return failedPages ? "failed" : "partial";
    if (failedPages > 0) return "partial";
    const runPages = task.runPages === void 0 || task.runPages === null ? pages : Number(task.runPages) || 0;
    const runItems = task.runItems === void 0 || task.runItems === null ? items : Number(task.runItems) || 0;
    if (runPages >= (Number(task.maxPages) || BACKUP_MAX_PAGES_PER_TASK) || runItems >= (Number(task.maxItems) || BACKUP_MAX_ITEMS_PER_TASK)) return "partial";
    if (items === 0 && failedPages === 0 && task.emptyConfirmed) return "done";
    if (task.status === "running" || task.status === "pending") return items > 0 ? "done" : "failed";
    if (SETTLED_STATUSES.has(task.status)) return task.status;
    return items > 0 ? "done" : "failed";
  }
  function settleBackupTask(task) {
    task.status = backupTaskOutcome(task);
    if (task.status !== "running" && task.status !== "pending" && !task.finishedAt) {
      task.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
    }
    return task;
  }
  function backupProgress(tasks, session = {}) {
    const list = tasks || [];
    const finished = list.filter((t) => ["done", "partial", "failed", "skipped"].includes(t.status));
    const items = list.reduce((n, t) => n + (Number(t.items) || 0), 0);
    const pages = list.reduce((n, t) => n + (Number(t.pages) || 0), 0);
    const running = list.find((t) => t.status === "running");
    const parts = [`\u4EFB\u52A1 ${finished.length}/${list.length}`];
    if (running) parts.push(`\u6B63\u5728\u6293\uFF1A${running.label}`);
    parts.push(`\u6761\u76EE ${items}`);
    parts.push(`\u9875 ${pages}`);
    if (session.skippedByFilter) parts.push(`\u6309\u65F6\u95F4\u8303\u56F4\u8DF3\u8FC7 ${session.skippedByFilter}`);
    const bad = list.filter((t) => t.status === "failed" || t.status === "partial");
    if (bad.length) parts.push(`\u5F02\u5E38\u4EFB\u52A1 ${bad.length}\uFF08\u8BE6\u89C1 MANIFEST\uFF09`);
    return parts.join(" \xB7 ");
  }
  function buildBackupManifest(input = {}) {
    const tasks = input.tasks || [];
    const items = input.items || [];
    const byMedia = {};
    for (const item of items) {
      const media = String(item && (item.media || item.mediaType) || "unknown");
      byMedia[media] = (byMedia[media] || 0) + 1;
    }
    const failedItems = items.filter((i) => i && i.fetchStatus === "failed").length;
    const fetchAccounting = summarizeDetailStatuses(items);
    const fetchSubjects = items.filter((i) => i && i.media !== "note" && i.media !== "broadcast" && i.mediaType !== "note" && i.mediaType !== "broadcast");
    const fetchByMediaType = {};
    for (const media of ["book", "movie", "music"]) {
      const list = fetchSubjects.filter((i) => (i.media || i.mediaType) === media);
      if (!list.length) continue;
      const acc = summarizeFetchStatuses(list);
      fetchByMediaType[media] = { ...acc.counts, total: acc.total, successRate: acc.successRate, note: fetchStatusNote(acc) };
    }
    const undatedItems = items.filter((i) => i && !i.publishedAt && (i.media === "broadcast" || i.media === "note")).length;
    const failedItemsList = items.filter((i) => i && i.fetchStatus === "failed");
    const permanentFailures = failedItemsList.filter((i) => classifyFetchFailure(i) === "permanent").length;
    return {
      kind: "douban-personal-export",
      manifestVersion: 1,
      scriptVersion: input.version || "",
      // 用的是哪套导出方案（第 7 轮）。回溯时用：半年后看见一份只有 4 列的备份，
      // 第一反应应该是"当时用了轻量方案"，而不是"脚本把我数据弄丢了"。
      profile: input.profile || null,
      createdAt: (/* @__PURE__ */ new Date()).toISOString(),
      startedAt: input.startedAt || null,
      durationMs: Number(input.durationMs) || 0,
      source: input.source || "",
      timeRange: input.filterLabel || TIME_FILTER_MODES.ALL,
      storageLevel: input.storageLevel || "full",
      totals: {
        items: items.length,
        byMedia,
        // 按打包目录统计：清单读起来要和 zip 里的目录对得上，
        // 用户核对"我的书到底备了没"时不该自己去猜 books/ 是什么
        byDir: input.countsByDir || {},
        fetchFailed: failedItems,
        // 同一批失败按"能不能靠重跑补回来"拆开：permanent 条数不是没备完，是原帖没了
        // 抓不到内容、但**重跑也带不回来**的条数（原帖已删/仅作者可见/空壳）
        unreadable: permanentFailures,
        fetchFailedKinds: {
          permanent: permanentFailures,
          retryable: failedItemsList.length - permanentFailures
        },
        undated: undatedItems
      },
      // 详情页补抓的账：五值互斥计数 + 成功率 + 一句人话说明
      fetchStatus: {
        counts: fetchAccounting.counts,
        scope: "subject-detail",
        excludedRows: (input.items || []).length - fetchAccounting.total,
        total: fetchAccounting.total,
        attempted: fetchAccounting.attempted,
        successRate: fetchAccounting.successRate,
        summaryLine: formatFetchSummary(fetchAccounting),
        note: fetchStatusNote(fetchAccounting),
        byMedia: fetchByMediaType,
        topFailureReasons: fetchAccounting.topReasons.map(([reason, count]) => ({ reason, count }))
      },
      // 本轮是否根本没补详情页。写进清单是为了让"为什么这些列是空的"有权威答案，
      // 而不是半年后靠猜（任务书 §七-3）。
      // 日记 / 广播的内容账（它们不走 subject 详情页，所以 fetchStatus 那本账里没有它们；
      // 但 totals.fetchFailed 是把它们算进去的——真机上 90 条"失败"全是广播的原帖不可访问，
      // 全靠这一段才能看出"这不是抓取坏了"）
      contentFetch: (() => {
        const rows = (input.items || []).filter((i) => i && !isDetailEnrichable(i));
        if (!rows.length) return null;
        const acc = summarizeFetchStatuses(rows);
        return {
          scope: "content-direct",
          counts: acc.counts,
          total: acc.total,
          failureKinds: acc.failureKinds,
          topFailureReasons: acc.topReasons.map(([reason, count]) => ({ reason, count })),
          note: fetchStatusNote(acc)
        };
      })(),
      enrichment: input.enrichment || null,
      dedupe: input.dedupe || null,
      // 收藏状态的两道筛选（第 10 轮 §一）：抓取时选了哪些状态、交付时又筛了哪些。
      // 没有这一段，半年后打开 zip 无法分辨"书籍 CSV 里没有在读"是**当时没勾**还是**抓漏了**。
      statusFilter: normalizeStatusFilterStamp(input.statusFilter),
      // 字段对账：方案是在别的媒体场景下建的时，这一类别真正有的专属列有没有被补回来。
      // 没有这一段，用户只能自己发现"广播表怎么没有广播ID"，然后怀疑脚本偷了他的数据。
      fieldAudit: input.fieldAudit || null,
      // 计数对账：parsed / stored / delivered 三段差额分开列，让"少掉的行去哪了"有权威答案
      countAudit: buildBackupCountAudit(tasks, input.countsByDir || {}),
      tasks: tasks.map((t) => ({
        key: t.key,
        label: t.label,
        kind: t.kind,
        // media/mode 也写进清单：核对"books/ 目录里到底是不是书"时，
        // 只靠 key 字符串（book-collect）需要读代码才能对上，media+mode 是自解释的
        media: t.media || "",
        mode: t.mode || "",
        // 收藏状态（第 10 轮 §一-5）：清单必须说得出"这一行是哪一个状态"，
        // 否则三档任务并排摆着，半年后没人能分辨 movie-do 与 movie-collect 的差别
        statusCode: t.statusCode || (t.kind === "subject" ? t.mode : ""),
        statusLabel: t.statusLabel || (t.kind === "subject" ? labelForCode(t.media, t.statusCode || t.mode) : ""),
        status: t.status,
        pages: Number(t.pages) || 0,
        items: Number(t.items) || 0,
        // 累计 vs 本轮：续跑第 N 次的清单要能说明"这轮只新翻了 12 页"，
        // 而不是让人以为 300 页是这一轮跑的
        runPages: Number(t.runPages) || 0,
        runItems: Number(t.runItems) || 0,
        maxPages: Number(t.maxPages) || BACKUP_MAX_PAGES_PER_TASK,
        maxItems: Number(t.maxItems) || BACKUP_MAX_ITEMS_PER_TASK,
        added: Number(t.added) || 0,
        duplicates: Number(t.duplicates) || 0,
        failedPages: Number(t.failedPages) || 0,
        stoppedBy: t.stoppedBy || "",
        emptyConfirmed: Boolean(t.emptyConfirmed),
        error: t.error || "",
        url: t.url || "",
        startedAt: t.startedAt || null,
        finishedAt: t.finishedAt || null
      })),
      // incomplete 是这份清单最重要的一位：true 就意味着"这不是全量"，用户不该拿它当完整备份
      // 任务级 skipped（这轮故意没勾这一档）算 incomplete：清单要如实说"这不是全量"。
      // 而**条目级**的 fetchStatus=skipped（只备列表页、没补详情）不算 incomplete ——
      // 那是这轮的选择，不是没备完；把它算进去会让每次正常导出都挂警告，真正的失败反而被噪声盖住。
      // 两者的区别写在 fetchStatus.note 里。
      // 判据是"有没有任何一行不是 done"，而不是"有没有行看起来像失败"：
      // 撞上登录墙/用户中途停止时，后面的类别**根本没轮到跑**，status 停在 pending/running。
      // 旧写法只盯 failed/partial/skipped，于是"11 档里只备了 3 档"的清单会自称完整备份，
      // 用户拿到的 zip 少了一大截却没有任何地方说破（第 10 轮自查发现）。
      repackOnly: input.repackOnly === true,
      // 失败项里**只有还能靠重跑补回来的**才算"没备完"：原帖已删除 / 仅作者可见的条目
      // 无论重跑多少次都是同一个结果，把它们算进 incomplete 等于永久挂着一条"⚠ 不是完整备份"，
      // 用户反而看不见真正没跑完的那一档（真机 90 条广播失败全属此类）。
      incomplete: tasks.some((t) => t.status !== "done") || failedItemsList.length - permanentFailures > 0 || fetchAccounting.counts.pending > 0 || fetchAccounting.counts.running > 0,
      warnings: input.errors || [],
      files: []
    };
  }
  function assembleBackupEntries({ entries = [], manifest, manifestText, readmeText }) {
    const files = [];
    const seen = /* @__PURE__ */ new Set();
    const push = (name, data, kind) => {
      if (!name || data === void 0 || data === null) return;
      if (seen.has(name)) {
        throw new Error(`\u5907\u4EFD\u5305\u5185\u6587\u4EF6\u91CD\u540D\uFF1A${name}`);
      }
      seen.add(name);
      files.push({ name, data, kind });
    };
    for (const entry of entries) push(entry.name, entry.data, entry.kind || "file");
    const manifestName = "MANIFEST.json";
    push(manifestName, manifestText || JSON.stringify(manifest, null, 2), "manifest");
    if (readmeText) push("README.txt", readmeText, "readme");
    return { files, manifestName };
  }
  function safeBackupName(fileName, fallback) {
    const raw = String(fileName || "").split(/[\\/]/).filter(Boolean).pop() || "";
    return raw || fallback;
  }
  function backupEntriesFromDownloads(pureDownloads, opts = {}) {
    const base = (opts.base || "douban-backup").replace(/\/+$/, "");
    const entries = [];
    const order = [
      ["spreadsheet", "tables", "spreadsheet.csv", "csv"],
      ["notion", "tables", "notion.csv", "csv"],
      ["xlsx", "tables", "spreadsheet.xlsx", "binary"],
      ["docx", "documents", "documents.docx", "binary"],
      ["json", "data", "archive.json", "json"]
    ];
    for (const [key, dir, fallback, kind] of order) {
      const artifact = pureDownloads && pureDownloads[key];
      if (!artifact || artifact.content === void 0) continue;
      entries.push({ name: `${base}/${dir}/${safeBackupName(artifact.fileName, fallback)}`, data: artifact.content, kind });
    }
    const obsidian = pureDownloads && pureDownloads.obsidian;
    if (obsidian) {
      const bundle = obsidian.bundle;
      if (bundle && bundle.content) {
        entries.push({ name: `${base}/markdown/${safeBackupName(bundle.fileName, "obsidian.zip")}`, data: bundle.content, kind: "archive" });
      } else if (Array.isArray(obsidian.files)) {
        for (const file of obsidian.files) {
          if (file && file.fileName && file.content !== void 0) {
            entries.push({ name: `${base}/markdown/${file.fileName}`, data: file.content, kind: "markdown" });
          }
        }
      }
    }
    return entries;
  }
  function buildBackupReadme(manifest) {
    const lines = [];
    lines.push("\u8C46\u74E3\u4E2A\u4EBA\u8D44\u6599\u5907\u4EFD");
    lines.push("==================");
    lines.push("");
    lines.push(`\u751F\u6210\u65F6\u95F4\uFF1A${manifest.createdAt}`);
    lines.push(`\u811A\u672C\u7248\u672C\uFF1A${manifest.scriptVersion || "(\u672A\u77E5)"}`);
    lines.push(`\u65F6\u95F4\u8303\u56F4\uFF1A${manifest.timeRange}`);
    if (manifest.profile && manifest.profile.name) {
      const tail = manifest.profile.builtin ? "\uFF08\u5185\u7F6E\u9ED8\u8BA4\uFF0C\u672A\u505A\u5B9A\u5236\uFF09" : manifest.profile.customised === false ? "\uFF08\u672A\u505A\u5B9A\u5236\uFF09" : "";
      lines.push(`\u5BFC\u51FA\u65B9\u6848\uFF1A${manifest.profile.name}${tail}`);
    }
    lines.push("");
    lines.push("\u76EE\u5F55\u7ED3\u6784");
    const dirs = /* @__PURE__ */ new Set();
    for (const f of manifest.files || []) {
      const parts = String(f.name || "").split("/");
      for (let i = 1; i < parts.length - 1; i += 1) dirs.add(`${parts.slice(0, i).join("/")}/`);
    }
    const shown = [...dirs].sort();
    for (const dir of shown.slice(0, 30)) lines.push(`  ${dir}`);
    if (shown.length > 30) lines.push(`  \u2026\u2026\u53E6\u6709 ${shown.length - 30} \u4E2A\u5B50\u76EE\u5F55`);
    lines.push("  tables/    \u8868\u683C CSV\uFF08Excel \u53EF\u76F4\u63A5\u6253\u5F00\uFF09\u3001Notion \u4E13\u7528 CSV\u3001XLSX");
    lines.push("  documents/ Word \u6587\u6863\uFF08\u957F\u6587\u9605\u8BFB\u7248\uFF09");
    lines.push("  markdown/  Obsidian \u517C\u5BB9\u7684 Markdown\uFF08\u6BCF\u7BC7\u4E00\u4E2A\u6587\u4EF6\uFF0C\u53E6\u9644\u6253\u5305 zip\uFF09");
    lines.push("  data/      \u539F\u59CB JSON\uFF08\u5B8C\u6574\u7ED3\u6784\uFF0C\u542B\u56FE\u7247/\u8F6C\u53D1/\u5173\u8054\u6761\u76EE\u7B49\u5D4C\u5957\u5B57\u6BB5\uFF09");
    lines.push("  MANIFEST.json  \u672C\u6B21\u5907\u4EFD\u7684\u6E05\u5355\uFF1A\u5907\u4E86\u4EC0\u4E48\u3001\u6BCF\u7C7B\u591A\u5C11\u6761\u3001\u6709\u6CA1\u6709\u6CA1\u6293\u5B8C\u7684\u90E8\u5206");
    lines.push("");
    lines.push("\u6761\u76EE\u603B\u6570");
    for (const [media, count] of Object.entries(manifest.totals.byMedia || {})) {
      lines.push(`  ${media}: ${count}`);
    }
    lines.push("");
    lines.push("\u6293\u53D6\u60C5\u51B5");
    for (const t of manifest.tasks || []) {
      const tail = t.status === "skipped" ? Number(t.items) > 0 ? " \u2014 \u672C\u6B21\u672A\u52FE\u9009\uFF1B\u4E0A\u9762\u7684\u6761\u76EE\u662F\u4E0A\u4E00\u6B21\u5907\u4EFD\u5DF2\u6293\u5230\u7684\uFF08\u6CA1\u6709\u91CD\u65B0\u6293\u53D6\uFF09" : " \u2014 \u672C\u6B21\u672A\u52FE\u9009\uFF0C\u6CA1\u6709\u6293\u53D6" : t.emptyConfirmed || t.status === "done" && !t.items ? " \u2014 \u8BE5\u6536\u85CF\u72B6\u6001\u4E0B\u6CA1\u6709\u6761\u76EE\uFF08\u4E0D\u662F\u6293\u53D6\u5931\u8D25\uFF09" : "";
      const round = t.runItems && t.runItems !== t.items ? `\uFF08\u672C\u8F6E +${t.runItems} \u6761 / ${t.runPages} \u9875\uFF09` : "";
      lines.push(`  ${t.label}\uFF1A${t.status}\uFF08${t.items} \u6761 / ${t.pages} \u9875\uFF09${round}${t.error ? ` \u2014 ${t.error}` : ""}${t.stoppedBy ? ` \u2014 \u505C\u6B62\u539F\u56E0\uFF1A${t.stoppedBy}` : ""}${tail}`);
    }
    const acct = manifest.fetchStatus;
    if (acct) {
      lines.push("\u8BE6\u60C5\u9875\u8865\u6293");
      lines.push(`  ${acct.summaryLine}`);
      for (const [media, c] of Object.entries(acct.byMedia || {})) {
        lines.push(`  ${media}: \u5DF2\u8865 ${c.completed} / \u5931\u8D25 ${c.failed} / \u4EC5\u5217\u8868\u9875 ${c.skipped} / \u5F85\u8865 ${c.pending + c.running}\uFF08\u5171 ${c.total}\uFF09`);
      }
      if (acct.note) lines.push(`  \u8BF4\u660E\uFF1A${acct.note}`);
      if ((acct.topFailureReasons || []).length) {
        lines.push("  \u5931\u8D25\u539F\u56E0\uFF1A");
        for (const r of acct.topFailureReasons) lines.push(`    \xB7 ${r.count} \xD7 ${r.reason}`);
      }
      lines.push("");
    }
    if (manifest.contentFetch) {
      const cf = manifest.contentFetch;
      lines.push("\u5185\u5BB9\u6293\u53D6\uFF08\u65E5\u8BB0 / \u5E7F\u64AD\uFF1A\u6B63\u6587\u6765\u81EA\u5217\u8868\u9875\u6216\u5404\u81EA\u7684\u5206\u4EAB\u9875\uFF0C\u4E0D\u8D70\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\uFF09");
      lines.push(`  \u5171 ${cf.total} \u884C\uFF1A\u6709\u5185\u5BB9 ${cf.counts.completed} / \u6293\u4E0D\u5230 ${cf.counts.failed} / \u5176\u5B83 ${cf.counts.pending + cf.counts.running + cf.counts.skipped + cf.counts.unknown}`);
      if (cf.failureKinds) {
        if (cf.failureKinds.permanent) {
          lines.push(`  \u5176\u4E2D ${cf.failureKinds.permanent} \u6761\u662F\u539F\u5E16\u5DF2\u5220\u9664 / \u4EC5\u4F5C\u8005\u672C\u4EBA\u53EF\u89C1 / \u672C\u6765\u5C31\u662F\u7A7A\u58F3\uFF1A\u91CD\u8DD1\u4E5F\u62FF\u4E0D\u56DE\u6765\uFF0C\u4E0D\u5FC5\u4E3A\u6B64\u91CD\u6293`);
        }
        if (cf.failureKinds.retryable) {
          lines.push(`  \u53EF\u4EE5\u518D\u6293\u4E00\u6B21\u7684\u6709 ${cf.failureKinds.retryable} \u6761\uFF08\u7F51\u7EDC/\u98CE\u63A7/\u89E3\u6790\u95EE\u9898\uFF09\uFF0C\u8BE6\u89C1\u300C\u6293\u53D6\u9519\u8BEF\u300D\u5217`);
        }
      }
      for (const r of cf.topFailureReasons || []) lines.push(`    \xB7 ${r.count} \xD7 ${r.reason}`);
      if (cf.note) lines.push(`  \u8BF4\u660E\uFF1A${cf.note}`);
      lines.push("");
    }
    if (manifest.enrichment && manifest.enrichment.enabled === false) {
      lines.push(`\u6CE8\u610F\uFF1A\u672C\u8F6E\u6309\u9009\u62E9**\u6CA1\u6709\u8BF7\u6C42\u8BE6\u60C5\u9875**\uFF08\u539F\u56E0\uFF1A${manifest.enrichment.reason || "\u672A\u52FE\u9009\u8865\u6293"}\uFF09\u3002`);
      lines.push("     \u6240\u4EE5\u300C\u4F5C\u8005 / \u51FA\u7248\u793E / ISBN / \u56FD\u5BB6 / \u8BC4\u5206 / \u5C01\u9762 / \u6458\u8981\u300D\u7B49\u5143\u6570\u636E\u4E3A\u7A7A\u662F\u9884\u671F\u884C\u4E3A\uFF0C\u4E0D\u662F\u6293\u53D6\u5931\u8D25\u3002");
      lines.push("     \u8981\u8865\u9F50\uFF1A\u518D\u70B9\u4E00\u6B21\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\u5E76\u52FE\u9009\u300C\u8865\u5168\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\u300D\uFF0C\u5DF2\u8865\u8FC7\u7684\u6761\u76EE\u4E0D\u4F1A\u91CD\u6293\u3002");
      lines.push("");
    }
    if (manifest.dedupe) {
      const d = manifest.dedupe;
      lines.push("\u53BB\u91CD\u4E0E\u51B2\u7A81");
      lines.push(`  \u540C ID \u5408\u5E76 ${d.mergedCount} \u6B21\uFF1B\u540C\u540D\u4E0D\u540C ID \u4FDD\u7559 ${d.sameTitleGroups} \u7EC4\uFF1B\u5F85\u4EBA\u5DE5\u88C1\u5B9A ${d.conflicts} \u9879\uFF08\u8BE6\u89C1 reports/dedupe-report.md\uFF09`);
      lines.push("");
    }
    if (manifest.totals && manifest.totals.unreadable) {
      lines.push(`\u6709 ${manifest.totals.unreadable} \u6761\u6293\u4E0D\u5230\u5185\u5BB9\uFF1A\u539F\u5E16\u5DF2\u88AB\u5220\u9664 / \u4EC5\u4F5C\u8005\u672C\u4EBA\u53EF\u89C1 / \u5E16\u5B50\u672C\u6765\u5C31\u662F\u7A7A\u58F3`);
      lines.push("     \uFF08\u9010\u6761\u89C1\u8868\u683C\u7684\u300C\u6293\u53D6\u9519\u8BEF\u300D\u4E0E\u300C\u53EF\u89C1\u6027\u300D\u5217\uFF09\u3002\u8FD9\u90E8\u5206\u4E0D\u662F\u811A\u672C\u6CA1\u6293\u597D\uFF0C\u91CD\u8DD1\u4E5F\u4E0D\u4F1A\u5E26\u56DE\u5185\u5BB9\uFF1B");
      lines.push("     \u771F\u8981\u7559\u6863\u53EA\u80FD\u56DE\u8C46\u74E3\u539F\u9875\u624B\u5DE5\u590D\u5236\uFF0C\u6216\u76F4\u63A5\u4EE5\u672C\u5305 JSON \u91CC\u7684\u94FE\u63A5\u4E3A\u51C6\u3002");
      lines.push("");
    }
    const ca = manifest.countAudit;
    if (ca && (ca.storedVsParsed.length || ca.storedVsDelivered.length)) {
      lines.push("\u8BA1\u6570\u5BF9\u8D26");
      for (const row of ca.rows) {
        if (row.parsed === row.stored && !row.storedMinusDelivered) continue;
        const bits = [`\u89E3\u6790 ${row.parsed}`, `\u5165\u5E93 ${row.stored}`];
        if (row.delivered !== null) bits.push(`\u672C\u6B21\u4EA4\u4ED8 ${row.delivered}`);
        lines.push(`  ${row.dir}\uFF1A${bits.join(" \u2192 ")}`);
        if (row.parsedMinusStored) {
          lines.push(`    \u89E3\u6790\u4E0E\u5165\u5E93\u5DEE ${row.parsedMinusStored} \u6761\uFF1A\u7FFB\u9875\u91CD\u53E0\u7684\u540C ID \u6761\u76EE\uFF08\u8C46\u74E3\u4F1A\u628A\u4E0A\u4E00\u6279\u672B\u5C3E\u518D\u7ED9\u4E00\u6B21\uFF09\uFF0C\u5DF2\u53BB\u91CD\uFF0C\u4E0D\u662F\u4E22\u6570\u636E`);
        }
        if (row.unaccounted) {
          lines.push(`    \u26A0 \u6709 ${row.unaccounted} \u6761\u65E2\u6CA1\u5165\u5E93\u4E5F\u6CA1\u88AB\u8BB0\u6210\u91CD\u590D\uFF0C\u8BF7\u770B ${row.dir}/data/*.json \u6838\u5BF9`);
        }
        if (row.storedMinusDelivered) {
          lines.push(`    \u5165\u5E93\u4E0E\u4EA4\u4ED8\u5DEE ${row.storedMinusDelivered} \u6761\uFF1A\u672C\u6B21\u7684\u540C ID \u5408\u5E76\u4E0E\u6536\u85CF\u72B6\u6001\u7B5B\u9009\uFF08\u6761\u76EE\u4ECD\u5728\u5B58\u6863\u91CC\uFF0C\u6362\u4E00\u79CD\u7B5B\u9009\u53EF\u518D\u5BFC\uFF09`);
        }
      }
      lines.push("");
    }
    if (manifest.fieldAudit) {
      const text = describeFieldAudit(manifest.fieldAudit);
      if (text) {
        lines.push("\u5B57\u6BB5\u5217");
        lines.push(`  \u5BFC\u51FA\u65B9\u6848\u662F\u5728\u522B\u7684\u5A92\u4F53\u9875\u9762\u5EFA\u7684\uFF0C\u5217\u662F\u6309\u672C\u6B21\u5185\u5BB9\u9010\u7C7B\u522B\u91CD\u65B0\u5BF9\u8D26\u7684\uFF1A${text}`);
        lines.push("  \u660E\u7EC6\u89C1 MANIFEST.json \u7684 fieldAudit\uFF1B\u6CA1\u88AB\u8865\u56DE\u7684\u5217\u4ECD\u7136\u5B8C\u6574\u5B58\u5728 data/*.json \u91CC\u3002");
        lines.push("");
      }
    }
    const sf = manifest.statusFilter;
    if (manifest.repackOnly || sf && (sf.fetch || sf.export)) {
      lines.push("\u6536\u85CF\u72B6\u6001");
      if (manifest.repackOnly) lines.push("  \u672C\u8F6E\u6CA1\u6709\u6293\u53D6\uFF1A\u5305\u5185\u5C31\u662F\u4E0A\u4E00\u6B21\u5907\u4EFD\u5B58\u6863\u91CC\u5DF2\u6709\u7684\u6761\u76EE\uFF08\u6CA1\u91CD\u65B0\u53D1\u8BF7\u6C42\uFF09\u3002");
      const fmt = (map) => map ? Object.entries(map).filter(([, v]) => v && v.labels).map(([media, v]) => `${media}(${v.labels.join("+") || "\u672A\u9009"})`).join(" ") : "";
      lines.push(
        manifest.repackOnly ? `  \u5B58\u6863\u91CC\u7684\u6536\u85CF\u72B6\u6001\uFF1A${sf && sf.fetch ? fmt(sf.fetch) || "\uFF08\u65E0\u8BB0\u5F55\uFF09" : "\uFF08\u65E0\u8BB0\u5F55\uFF09"}` : `  \u6293\u53D6\u65F6\u9009\u62E9\uFF1A${sf && sf.fetch ? fmt(sf.fetch) || "\uFF08\u65E0\u8BB0\u5F55\uFF09" : "\uFF08\u65E0\u8BB0\u5F55\uFF09"}`
      );
      if (sf && sf.export && Object.keys(sf.export).length) {
        lines.push(`  \u4EA4\u4ED8\u65F6\u518D\u7B5B\uFF1A${fmt(sf.export)}\uFF08\u4FDD\u7559 ${sf.stats ? sf.stats.kept : "?"} \u6761 / \u672A\u4EA4\u4ED8 ${sf.stats ? sf.stats.dropped : "?"} \u6761\uFF09`);
        lines.push("  \u8BF4\u660E\uFF1A\u4EA4\u4ED8\u7B5B\u9009\u4E0D\u4F1A\u6539\u52A8\u672C\u5730\u5B58\u6863\uFF0C\u4E5F\u6CA1\u91CD\u65B0\u6293\u53D6\uFF1B\u88AB\u7B5B\u6389\u7684\u6761\u76EE\u4ECD\u5728\u6D4F\u89C8\u5668\u5B58\u6863\u91CC\uFF0C\u53EF\u6362\u4E00\u79CD\u72B6\u6001\u518D\u5BFC\u3002");
      } else {
        lines.push("  \u4EA4\u4ED8\u65F6\u672A\u518D\u6309\u72B6\u6001\u7B5B\uFF1A\u5305\u5185\u5C31\u662F\u672C\u6B21\u6293\u5230\u7684\u5168\u90E8\u6761\u76EE\u3002");
      }
      if (sf && sf.stats && sf.stats.unknown && sf.stats.unknown.length) {
        lines.push(`  \u26A0 ${sf.stats.unknown.length} \u6761\u7684\u6536\u85CF\u72B6\u6001\u65E0\u6CD5\u8BC6\u522B\uFF08\u5DF2\u4FDD\u7559\uFF0C\u8BE6\u89C1 MANIFEST.json \u7684 statusFilter.stats.unknown\uFF09`);
      }
      lines.push("");
    }
    lines.push("");
    if (manifest.incomplete) {
      lines.push("\u26A0 \u8FD9\u4EFD\u5907\u4EFD**\u4E0D\u662F\u5B8C\u6574\u7684**\uFF1A\u4E0A\u9762\u6709\u4EFB\u52A1\u6CA1\u8DD1\u5B8C\uFF0C\u6216\u6709\u6761\u76EE\u5185\u5BB9\u4E0D\u53EF\u8BFB\u3002");
      lines.push("  \u8BF7\u5728\u540C\u4E00\u4E2A\u9875\u9762\u518D\u70B9\u4E00\u6B21\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\uFF0C\u672A\u5B8C\u6210\u7684\u6761\u76EE\u4F1A\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002");
    } else {
      lines.push("\u672C\u6B21\u5907\u4EFD\u6CA1\u6709\u53D1\u73B0\u672A\u5B8C\u6210\u7684\u73AF\u8282\u3002");
    }
    lines.push("");
    lines.push("\u63D0\u793A\uFF1AJSON \u662F\u552F\u4E00\u4FDD\u7559\u5168\u90E8\u5D4C\u5957\u7ED3\u6784\uFF08\u8F6C\u64AD\u5173\u7CFB\u3001\u5173\u8054\u6761\u76EE\u3001\u56FE\u7247\u4E0E\u5185\u5D4C\u94FE\u63A5\uFF09\u7684\u683C\u5F0F\uFF1B");
    lines.push("     \u8868\u683C\u4E0E Word \u4E3A\u4E86\u53EF\u8BFB\u6027\u4F1A\u628A\u8FD9\u4E9B\u5B57\u6BB5\u538B\u6210\u4E00\u884C\u6587\u672C\u3002\u8981\u957F\u671F\u5F52\u6863\u8BF7\u7559 JSON\u3002");
    return `${lines.join("\n")}
`;
  }
  function normalizeStatusFilterStamp(stamp) {
    if (!stamp) return null;
    const translate = (map) => {
      if (!map || typeof map !== "object") return null;
      const out = {};
      for (const [media, value] of Object.entries(map)) {
        const picked = resolveStatusSelection(media, value);
        out[media] = { codes: picked.codes, labels: picked.labels, unknown: picked.unknown };
      }
      return out;
    };
    const stats = stamp.stats ? {
      kept: Number(stamp.stats.kept) || 0,
      dropped: Number(stamp.stats.dropped) || 0,
      applied: Boolean(stamp.stats.applied),
      unknown: (stamp.stats.unknown || []).map((u) => ({ media: u.media, raw: u.raw, reason: u.reason || "", subjectId: u.subjectId || "" })),
      byMedia: stamp.stats.byMedia || {}
    } : null;
    return {
      version: 1,
      fetch: translate(stamp.fetch),
      export: translate(stamp.export),
      exportSkipped: stamp.skipped || "",
      stats,
      note: stamp.export && Object.keys(stamp.export).length ? "\u4EA4\u4ED8\u526F\u672C\u6309 export \u7B5B\u8FC7\uFF1B\u672C\u5730\u65AD\u70B9\u5B58\u6863\u4E0E fetch \u8BB0\u5F55\u4E0D\u53D7\u5F71\u54CD\uFF08\u5BFC\u51FA\u4E0D\u662F\u5220\u9664\uFF09\u3002" : "\u4EA4\u4ED8\u672A\u6309\u6536\u85CF\u72B6\u6001\u518D\u7B5B\uFF1A\u5305\u5185\u5C31\u662F\u672C\u6B21\u6293\u5230\u7684\u5168\u90E8\u6761\u76EE\u3002"
    };
  }
  function describeBackupPlan(input = {}) {
    const include = input.include || {};
    const statuses = input.statuses || {};
    const columns = input.columns || {};
    const lines = [];
    const warnings = [];
    const fetched = [];
    for (const media of ["book", "movie", "music"]) {
      const codes = Array.isArray(statuses[media]) ? statuses[media] : [];
      const picked = codes.map((c) => labelForCode(media, c));
      const label = TASK_MEDIA_LABEL[media];
      if (picked.length) {
        fetched.push(`${label}(${picked.join("/")})`);
        let tail = "";
        const col = columns[media];
        if (col && typeof col.shown === "number") {
          tail = ` \xB7 \u5217 ${col.shown}${col.hidden ? `\uFF08\u53E6\u6536\u8D77 ${col.hidden} \u5217\u672C\u7C7B\u522B\u4E0D\u4F1A\u51FA\u503C\u7684\uFF09` : ""}`;
        }
        lines.push(`\xB7 ${label}\uFF1A${picked.join("\u3001")}${tail}`);
      } else {
        warnings.push(`${label}\uFF1A\u672C\u6B21\u4E0D\u6293`);
        lines.push(`\xB7 ${label}\uFF1A\u4E0D\u6293`);
      }
    }
    for (const [key, label] of [["notes", "\u65E5\u8BB0"], ["broadcasts", "\u5E7F\u64AD"]]) {
      const on = include[key] === void 0 ? true : Boolean(include[key]);
      if (on) fetched.push(label);
      else warnings.push(`${label}\uFF1A\u672C\u6B21\u4E0D\u6293`);
    }
    const extras = [
      include.notes !== false ? "\u65E5\u8BB0" : null,
      include.broadcasts !== false ? "\u5E7F\u64AD" : null
    ].filter(Boolean);
    lines.push(`\xB7 \u5176\u5B83\uFF1A${extras.length ? extras.join("\u3001") : "\u65E0"}`);
    const formats = Array.isArray(input.formats) && input.formats.length ? input.formats : null;
    lines.push(`\xB7 \u5BFC\u51FA\u683C\u5F0F\uFF1A${formats ? formats.join(" / ") : "\u5168\u90E8\uFF08CSV / Notion CSV / Excel / Word / Obsidian / JSON\uFF09"}`);
    if (input.timeLabel) lines.push(`\xB7 \u65E5\u8BB0/\u5E7F\u64AD\u65F6\u95F4\u8303\u56F4\uFF1A${input.timeLabel}`);
    if (input.enrichDetails === false) {
      lines.push("\xB7 \u8BE6\u60C5\u9875\u8865\u6293\uFF1A\u5173");
      warnings.push(`\u672A\u8865\u6293\u8BE6\u60C5\u9875 \u2192 ${shortDetailOnlyLabels(6)} \u7B49 ${DETAIL_ONLY_FIELD_IDS.length} \u5217\u4F1A\u6574\u5217\u4E3A\u7A7A`);
    } else {
      lines.push(`\xB7 \u8BE6\u60C5\u9875\u8865\u6293\uFF1A\u5F00\uFF08${shortDetailOnlyLabels(5)} \u7B49\u624D\u4F1A\u6709\u503C\uFF09`);
    }
    return { lines, warnings, fetched };
  }
  var DETAIL_ONLY_FIELD_IDS = ["author", "publisherOrStudio", "identifier", "doubanRating", "summary", "cover", "price", "genre", "countryOrRegion", "binding", "pages", "series", "edition", "medium", "discCount", "originalTitle", "director", "writers", "casts", "imdb", "language"];
  function detailOnlyFieldLabels() {
    const byId = new Map(FIELD_SCHEMA.map((f) => [f.id, f.label]));
    return DETAIL_ONLY_FIELD_IDS.map((id) => byId.get(id)).filter(Boolean);
  }
  function detailOnlyShortLabels() {
    return detailOnlyFieldLabels().map((label) => String(label).split(" / ")[0]);
  }
  function shortDetailOnlyLabels(n) {
    return detailOnlyShortLabels().slice(0, n).join(" / ");
  }
  function defaultBackupInclude() {
    return backupIncludeFromStatuses({ book: "all", movie: "all", music: "all" }).include;
  }
  function backupIncludeFromStatuses(statusesByMedia = {}, options = {}) {
    const include = {};
    const unknown = [];
    const empty = [];
    const medias = Array.isArray(options.medias) && options.medias.length ? options.medias.map((m) => String(m).toLowerCase()) : null;
    for (const def of TASK_DEFS) {
      if (def.kind !== "subject") {
        const on = def.kind === "note" ? options.note !== false : options.broadcast !== false;
        include[def.key] = Boolean(on);
        continue;
      }
      if (medias && !medias.includes(def.media)) {
        include[def.key] = false;
        continue;
      }
      const picked = resolveStatusSelection(def.media, statusesByMedia[def.media]);
      for (const code of picked.unknown) {
        if (!unknown.some((u) => u.media === def.media && u.raw === code)) unknown.push({ media: def.media, raw: code });
      }
      include[def.key] = picked.codes.includes(def.statusCode);
      if (!picked.codes.length && !empty.includes(def.media)) empty.push(def.media);
    }
    return { include, unknown, empty };
  }
  function sameRoute(a, b) {
    if (!a) return true;
    try {
      const ua = new URL(String(a));
      const ub = new URL(String(b));
      return ua.origin === ub.origin && ua.pathname === ub.pathname;
    } catch (_) {
      return false;
    }
  }
  function restoreBackupTasks(storedTasks, options = {}) {
    const fresh = buildBackupTasks({ people: options.people || "" });
    const previous = new Map(
      (Array.isArray(storedTasks) ? storedTasks : []).filter((t) => t && t.key).map((t) => [String(t.key), t])
    );
    return fresh.map((task) => {
      const old = previous.get(task.key);
      if (!old) return task;
      return {
        ...task,
        status: old.status || task.status,
        pages: Number(old.pages) || 0,
        items: Number(old.items) || 0,
        // 本轮计数一律清零：续跑要拿到一整轮的新预算（累计值照旧保留，清单要用）
        runPages: 0,
        runItems: 0,
        maxPages: task.maxPages,
        maxItems: task.maxItems,
        added: Number(old.added) || 0,
        duplicates: Number(old.duplicates) || 0,
        failedPages: Number(old.failedPages) || 0,
        error: String(old.error || ""),
        stoppedBy: String(old.stoppedBy || ""),
        startedAt: old.startedAt || null,
        finishedAt: old.finishedAt || null,
        // 续跑时 running 任务会直接拿 task.url 再发一次（见装配层），
        // 所以只继承"同一站点同一路径"的 URL；跨账号或模板变旧的必须用当前定义重建，
        // 否则一次改版就让备份悄悄抓到了别人的清单。
        url: sameRoute(old.url, task.url) ? String(old.url) : task.url,
        emptyConfirmed: old.emptyConfirmed === true
      };
    });
  }
  function backupTasksByMedia() {
    const out = [];
    for (const media of ["book", "movie", "music"]) {
      out.push({ media, label: TASK_MEDIA_LABEL[media], tasks: TASK_DEFS.filter((d) => d.media === media).map((d) => ({ ...d })) });
    }
    out.push({ media: "note", label: TASK_MEDIA_LABEL.note, tasks: TASK_DEFS.filter((d) => d.kind === "note").map((d) => ({ ...d })) });
    out.push({ media: "broadcast", label: TASK_MEDIA_LABEL.broadcast, tasks: TASK_DEFS.filter((d) => d.kind === "broadcast").map((d) => ({ ...d })) });
    return out;
  }
  function backupTaskDefinitions() {
    return TASK_DEFS.map((def) => ({ ...def }));
  }
  var SUBJECT_LABEL_CN = Object.freeze({ book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" });
  function scopeLabelMap() {
    const map = {};
    for (const def of TASK_DEFS) {
      const subject = def.kind === "subject";
      map[def.key] = {
        media: subject ? SUBJECT_LABEL_CN[def.media] || def.media : "",
        label: subject ? def.statusLabel : def.label,
        subject
      };
    }
    return map;
  }
  function stabilizeManifestFiles(manifest, files, byteLengthOf, options = {}) {
    const maxPasses = Number(options.maxPasses) || 6;
    const ownName = options.ownName || "MANIFEST.json";
    const others = (files || []).filter((f) => f && f.name && f.name !== ownName).map((f) => ({ name: f.name, bytes: Number(f.bytes) || 0, kind: f.kind || "file" })).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    let claimed = 0;
    for (let pass = 1; pass <= maxPasses; pass += 1) {
      manifest.files = [...others, { name: ownName, bytes: claimed, kind: "manifest", self: true }];
      const text = JSON.stringify(manifest, null, 2);
      const actual = Number(byteLengthOf(text)) || 0;
      if (actual === claimed) return { text, bytes: actual, stable: true, passes: pass };
      claimed = actual;
    }
    manifest.files = [...others, { name: ownName, bytes: claimed, kind: "manifest", self: true }];
    return { text: JSON.stringify(manifest, null, 2), bytes: claimed, stable: false, passes: maxPasses };
  }
  var BACKUP_GROUP_DIRS = Object.freeze([
    ["book", "books"],
    ["movie", "movies"],
    ["music", "music"],
    ["note", "notes"],
    ["broadcast", "broadcasts"]
  ]);
  function buildBackupCountAudit(tasks = [], countsByDir = {}) {
    const dirByMedia = new Map(BACKUP_GROUP_DIRS);
    const acc = {};
    for (const task of tasks || []) {
      const media = String(task.media || (task.kind === "note" ? "note" : task.kind === "broadcast" ? "broadcast" : ""));
      if (!media) continue;
      const dir = dirByMedia.get(media) || media;
      const row = acc[dir] || (acc[dir] = { dir, media, labels: [], parsed: 0, stored: 0, duplicates: 0, failedPages: 0, pages: 0 });
      row.labels.push(task.label || task.key);
      row.parsed += Number(task.items) || 0;
      row.stored += Number(task.added) || 0;
      row.duplicates += Number(task.duplicates) || 0;
      row.failedPages += Number(task.failedPages) || 0;
      row.pages += Number(task.pages) || 0;
    }
    const rows = [];
    const storedVsParsed = [];
    const storedVsDelivered = [];
    for (const row of Object.values(acc)) {
      const hasDelivered = Object.prototype.hasOwnProperty.call(countsByDir || {}, row.dir);
      row.delivered = hasDelivered ? Number(countsByDir[row.dir]) || 0 : null;
      row.parsedMinusStored = row.parsed - row.stored;
      row.storedMinusDelivered = row.delivered === null ? null : row.stored - row.delivered;
      row.unaccounted = row.parsed - row.stored - row.duplicates;
      if (row.parsed !== row.stored) storedVsParsed.push(row);
      if (row.storedMinusDelivered) storedVsDelivered.push(row);
      rows.push(row);
    }
    rows.sort((a, b) => a.dir.localeCompare(b.dir));
    return { rows, storedVsParsed, storedVsDelivered };
  }
  function describeFieldAudit(fieldAudit) {
    const parts = [];
    for (const [group, audit] of Object.entries(fieldAudit || {})) {
      const filled = (audit.autoFilled || []).reduce((n, g) => n + (g.ids || []).length, 0);
      const kept = (audit.keptEssentials || []).reduce((n, g) => n + (g.ids || []).length, 0);
      const omitted = (audit.omitted || []).reduce((n, g) => n + (g.ids || []).length, 0);
      const bits = [];
      if (filled) bits.push(`\u8865\u56DE ${filled} \u5217`);
      if (kept) bits.push(`\u4FDD\u7559\u6B63\u6587/\u65F6\u95F4 ${kept} \u5217`);
      if (omitted) bits.push(`\u6309\u65B9\u6848\u7701\u7565 ${omitted} \u5217`);
      if (bits.length) parts.push(`${group}\uFF1A${bits.join("\u3001")}`);
    }
    return parts.join("\uFF1B");
  }
  var ARCHIVE_PREFIX = "douban_media_export_state:";
  function parseArchiveKey(key) {
    const raw = String(key || "");
    if (!raw.startsWith(ARCHIVE_PREFIX)) return null;
    const parts = raw.slice(ARCHIVE_PREFIX.length).split(":");
    if (parts.length < 3) return null;
    const mode = parts.pop();
    const media = parts.pop();
    const sourceId = parts.join(":");
    if (!sourceId || !media || !mode) return null;
    return { sourceId, media, mode };
  }
  var MEDIA_LABEL = {
    book: "\u4E66\u7C4D",
    movie: "\u7535\u5F71",
    music: "\u97F3\u4E50",
    note: "\u65E5\u8BB0",
    broadcast: "\u5E7F\u64AD",
    mixed: "\u6DF7\u5408\uFF08\u8C46\u5217\uFF09",
    backup: "\u4E00\u952E\u5907\u4EFD",
    unknown: "\u672A\u77E5"
  };
  var MODE_LABEL = {
    collect: "\u5DF2\u5B8C\u6210",
    do: "\u8FDB\u884C\u4E2D",
    wish: "\u610F\u5411",
    note: "\u65E5\u8BB0",
    broadcast: "\u5E7F\u64AD",
    doulist: "\u8C46\u5217",
    full: "\u5168\u91CF"
  };
  function archiveTypeLabel(media, mode) {
    const m = MEDIA_LABEL[media] || media;
    const label = labelForCode(media, mode) || MODE_LABEL[mode];
    if (!label || label === m) return String(m);
    return `${m} \xB7 ${label}`;
  }
  function describeArchives(entries, opts = {}) {
    const nowMs = opts.now instanceof Date ? opts.now.getTime() : Date.now();
    const rows = [];
    const corrupt = [];
    let skipped = 0;
    for (const entry of entries || []) {
      const parsed = parseArchiveKey(entry && entry.key);
      if (!parsed) {
        skipped += 1;
        continue;
      }
      let state = null;
      if (entry.raw) {
        try {
          state = JSON.parse(entry.raw);
        } catch (_) {
          state = null;
        }
      }
      if (!state || !Array.isArray(state.items)) {
        corrupt.push(entry.key);
        continue;
      }
      const items = state.items.length;
      const pending = state.items.filter((i) => i && i.fetchStatus && i.fetchStatus !== "completed").length;
      const bytes = Number(entry.bytes != null ? entry.bytes : entry.raw ? entry.raw.length : 0) || 0;
      const updatedAt = String(state.updatedAt || state.createdAt || "");
      const ageMs = Date.parse(updatedAt) ? nowMs - Date.parse(updatedAt) : null;
      rows.push({
        ...parsed,
        label: archiveTypeLabel(parsed.media, parsed.mode),
        items,
        pending,
        pages: Array.isArray(state.visitedStarts) ? state.visitedStarts.length : 0,
        backupTasks: state.backup && Array.isArray(state.backup.tasks) ? state.backup.tasks.filter((t) => t && t.status !== "done" && t.status !== "skipped").length : 0,
        persistLevel: state.persistLevel || "full",
        updatedAt: updatedAt || "(\u65E0\u65F6\u95F4\u6233)",
        ageMs,
        stale: ageMs != null && ageMs > 7 * 24 * 3600 * 1e3,
        bytes
      });
    }
    rows.sort((a, b) => a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0);
    return {
      rows,
      skipped,
      corrupt,
      totals: {
        count: rows.length,
        items: rows.reduce((n, r) => n + r.items, 0),
        bytes: rows.reduce((n, r) => n + r.bytes, 0)
      }
    };
  }
  function archiveRowSummary(row) {
    const mb = (row.bytes / 1024 / 1024).toFixed(row.bytes > 1024 * 1024 ? 2 : 0);
    const bits = [`${row.label}`, `${row.items} \u6761`];
    if (row.pending) bits.push(`${row.pending} \u6761\u5F85\u8865\u6293`);
    if (row.backupTasks) bits.push(`${row.backupTasks} \u4E2A\u5907\u4EFD\u4EFB\u52A1\u672A\u5B8C\u6210`);
    if (row.persistLevel && row.persistLevel !== "full") bits.push(`\u5B58\u6863\u6863\u4F4D ${row.persistLevel}`);
    if (row.stale) bits.push("\u8D85\u8FC7 7 \u5929");
    bits.push(`${mb} KB`);
    return bits.join(" \xB7 ");
  }

  // src/entry-backup-helpers.mjs
  function classifyEmptySubjectList(doc, containerSelectors = []) {
    const EMPTY_NOTICE = /还没有|暂无|没有(任何)?(标记|条目|记录)|一个也(没|都)|还没有标/;
    try {
      const container = containerSelectors.some((sel) => {
        try {
          return Boolean(doc.querySelector(sel));
        } catch (_) {
          return false;
        }
      });
      const text = String(doc.body?.textContent || "").replace(/\s+/g, "");
      const notice = EMPTY_NOTICE.test(text);
      if (container || notice) return { confirmedEmpty: true, reason: "" };
      return {
        confirmedEmpty: false,
        reason: "\u9875\u9762\u91CC\u6CA1\u6709\u53EF\u8BC6\u522B\u7684\u5217\u8868\u5BB9\u5668\uFF0C\u4E5F\u6CA1\u6709\u300C\u8FD8\u6CA1\u6709\u6807\u8BB0\u300D\u4E4B\u7C7B\u7684\u7A7A\u63D0\u793A\uFF1A\u7ED3\u6784\u53EF\u80FD\u5DF2\u6539\u7248"
      };
    } catch (error) {
      return {
        confirmedEmpty: false,
        reason: `\u7A7A\u5217\u8868\u5224\u5B9A\u5931\u8D25\uFF1A${String(error?.message || error)}`
      };
    }
  }
  function readStartFromUrl(url) {
    try {
      return Number(new URL(url).searchParams.get("start") || "0");
    } catch (_) {
      return 0;
    }
  }
  function applyStatusFilterToGroups(grouped, statuses) {
    const stats = { kept: 0, dropped: 0, unknown: [], byMedia: {}, applied: false };
    const out = /* @__PURE__ */ new Map();
    for (const [group, list] of grouped) {
      const result = filterItemsByCollectionStatus(list, statuses || {});
      out.set(group, result.items);
      stats.kept += result.keptCount;
      stats.dropped += result.droppedCount;
      stats.applied = stats.applied || result.applied;
      for (const u of result.unknown) {
        if (!stats.unknown.some((x) => x.media === u.media && x.raw === u.raw)) {
          stats.unknown.push(u);
        }
      }
      for (const [media, bucket] of Object.entries(result.byMedia)) {
        const target = stats.byMedia[media] = stats.byMedia[media] || { total: 0, kept: 0, dropped: 0, byStatus: {} };
        target.total += bucket.total;
        target.kept += bucket.kept;
        target.dropped += bucket.dropped;
        for (const [slot, n] of Object.entries(bucket.byStatus)) {
          target.byStatus[slot] = (target.byStatus[slot] || 0) + n;
        }
      }
    }
    return { grouped: out, stats };
  }
  function byteLengthOfBackupData(data) {
    if (data instanceof Uint8Array) return data.length;
    if (typeof Blob !== "undefined" && data instanceof Blob) return data.size;
    return utf8Bytes(String(data ?? "")).length;
  }

  // src/export-profile.mjs
  var PROFILE_SCHEMA_VERSION = 1;
  var DEFAULT_PROFILE_ID = "default";
  var PROFILE_KIND = "douban-personal-export-profile";
  var MAX_PROFILES = 20;
  var MAX_PROFILE_NAME_LENGTH = 24;
  var MAX_COLUMN_LABEL_ENTRIES = 400;
  var TIME_MODE_VALUES = new Set(Object.values(TIME_FILTER_MODES));
  var ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
  function clipText(value, max) {
    const chars = Array.from(String(value == null ? "" : value).trim());
    return chars.slice(0, max).join("");
  }
  function sanitizeName(value, fallback) {
    const name = clipText(value, MAX_PROFILE_NAME_LENGTH);
    return name || String(fallback || "\u672A\u547D\u540D\u65B9\u6848");
  }
  function newProfileId(nowMs, seed) {
    const rnd = String(Math.floor(seed % 1 * 1e6)).padStart(6, "0");
    return `p${Math.floor(nowMs / 1e3).toString(36)}${rnd}`;
  }
  function parseBoolFlag(value, fallback = true) {
    if (value === void 0 || value === null || value === "") return fallback;
    if (value === false || value === 0 || value === "false" || value === "0") return false;
    return true;
  }
  function isPlainObject(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
  }
  function sanitizeIdList(input, allowed) {
    if (input == null) return { values: null, dropped: [], emptied: false };
    const list = Array.isArray(input) ? input : [input];
    const seen = /* @__PURE__ */ new Set();
    const kept = [];
    const dropped = [];
    for (const raw of list) {
      const id = String(raw == null ? "" : raw).trim();
      if (!id) continue;
      if (seen.has(id)) continue;
      if (allowed && allowed.length && !allowed.includes(id)) {
        dropped.push(id);
        continue;
      }
      seen.add(id);
      kept.push(id);
    }
    if (!kept.length) return { values: null, dropped, emptied: true };
    return { values: kept, dropped, emptied: false };
  }
  function sanitizeTimeSpec(input) {
    if (input == null) return { time: null, issue: null };
    if (!isPlainObject(input)) return { time: null, issue: "time-not-object" };
    const mode = String(input.mode || TIME_FILTER_MODES.ALL);
    if (!TIME_MODE_VALUES.has(mode)) return { time: null, issue: "time-mode-unknown" };
    if (mode === TIME_FILTER_MODES.ALL) return { time: null, issue: null };
    const filter = createDateFilter({
      mode,
      year: input.year,
      from: input.from,
      to: input.to
    });
    if (filter.error) return { time: null, issue: `time-invalid:${filter.error}` };
    const spec = { mode };
    if (mode === TIME_FILTER_MODES.YEAR) spec.year = Number(input.year);
    if (mode === TIME_FILTER_MODES.CUSTOM) {
      if (input.from) spec.from = clipText(input.from, 10);
      if (input.to) spec.to = clipText(input.to, 10);
    }
    if (input.includeUndated === true) spec.includeUndated = true;
    return { time: spec, issue: null };
  }
  function sanitizeColumnLabels(input) {
    if (input == null) return { labels: null, dropped: 0, truncated: 0 };
    if (!isPlainObject(input)) return { labels: null, dropped: 0, truncated: 0 };
    const out = {};
    let dropped = 0;
    const entries = Object.entries(input);
    const truncated = Math.max(0, entries.length - MAX_COLUMN_LABEL_ENTRIES);
    for (const [id, value] of entries.slice(0, MAX_COLUMN_LABEL_ENTRIES)) {
      const label = typeof value === "string" ? clipText(value, COLUMN_LABEL_MAX) : "";
      if (!label || !ID_PATTERN.test(String(id))) {
        dropped += 1;
        continue;
      }
      out[String(id)] = label;
    }
    return { labels: Object.keys(out).length ? out : null, dropped, truncated };
  }
  function createDefaultProfile(overrides = {}) {
    return {
      profileVersion: PROFILE_SCHEMA_VERSION,
      id: DEFAULT_PROFILE_ID,
      name: "\u9ED8\u8BA4\u65B9\u6848",
      builtin: true,
      fields: null,
      formats: null,
      scope: null,
      time: null,
      enrich: true,
      columnLabels: null,
      createdAt: null,
      updatedAt: null,
      ...overrides
    };
  }
  function normalizeProfile(input, ctx = {}) {
    const issues = [];
    const dropped = { fields: [], formats: [], scope: [] };
    if (!isPlainObject(input)) {
      return { ok: false, profile: null, issues: ["not-object"], dropped };
    }
    const nowMs = ctx.now instanceof Date ? ctx.now.getTime() : Date.now();
    const stamp = new Date(nowMs).toISOString();
    if (input.profileVersion != null && Number(input.profileVersion) !== PROFILE_SCHEMA_VERSION) {
      issues.push("schema-version");
      input = {
        profileVersion: PROFILE_SCHEMA_VERSION,
        id: input.id,
        name: input.name,
        enrich: input.enrich,
        columnLabels: input.columnLabels
      };
    }
    let id = String(input.id == null ? "" : input.id).trim();
    if (id === DEFAULT_PROFILE_ID) {
      issues.push("default-reset");
      return { ok: true, profile: createDefaultProfile(), issues, dropped };
    }
    if (id && !ID_PATTERN.test(id)) {
      issues.push("id-invalid");
      id = "";
    }
    if (!id) {
      id = ctx.id && ID_PATTERN.test(ctx.id) ? ctx.id : newProfileId(nowMs, Math.random());
    }
    const fields = sanitizeIdList(input.fields, ctx.allowedFieldIds);
    dropped.fields = fields.dropped;
    if (fields.dropped.length) issues.push(`fields-unknown:${fields.dropped.length}`);
    if (fields.emptied) issues.push("fields-empty");
    const formats = sanitizeIdList(input.formats, ctx.allowedFormats);
    dropped.formats = formats.dropped;
    if (formats.dropped.length) issues.push(`formats-unknown:${formats.dropped.length}`);
    if (formats.emptied) issues.push("formats-empty");
    const scope = sanitizeIdList(input.scope, ctx.allowedTasks);
    dropped.scope = scope.dropped;
    if (scope.dropped.length) issues.push(`scope-unknown:${scope.dropped.length}`);
    if (scope.emptied) issues.push("scope-empty");
    const time = sanitizeTimeSpec(input.time);
    if (time.issue) issues.push(time.issue);
    const labels = sanitizeColumnLabels(input.columnLabels);
    if (labels.dropped) issues.push(`labels-invalid:${labels.dropped}`);
    if (labels.truncated) issues.push(`labels-truncated:${labels.truncated}`);
    if (input.builtin === true) {
      issues.push("builtin-demoted");
    }
    return {
      ok: true,
      issues,
      dropped,
      profile: {
        profileVersion: PROFILE_SCHEMA_VERSION,
        id,
        name: sanitizeName(input.name, "\u672A\u547D\u540D\u65B9\u6848"),
        builtin: false,
        fields: fields.values,
        formats: formats.values,
        scope: scope.values,
        time: time.time,
        enrich: parseBoolFlag(input.enrich, true),
        columnLabels: labels.labels,
        createdAt: typeof input.createdAt === "string" ? input.createdAt : stamp,
        updatedAt: stamp
      }
    };
  }
  function resolveRunPlan(profile, ctx = {}) {
    const allFieldIds = ctx.allFieldIds || [];
    const allFormats = ctx.allFormats || [];
    const requiredIds = ctx.requiredIds || [];
    const notes = [];
    const source = isPlainObject(profile) ? profile : null;
    if (!source) {
      notes.push("\u672A\u4F7F\u7528\u65B9\u6848\uFF08\u6309\u811A\u672C\u9ED8\u8BA4\u53E3\u5F84\uFF09");
    }
    let fields = null;
    if (source && Array.isArray(source.fields)) {
      const allowed = new Set(allFieldIds);
      const kept = [];
      const unknown = [];
      for (const id of source.fields) {
        if (allowed.has(id)) kept.push(id);
        else unknown.push(id);
      }
      if (unknown.length) notes.push(`\u65B9\u6848\u91CC ${unknown.length} \u4E2A\u5B57\u6BB5\u5DF2\u4E0D\u5B58\u5728\uFF0C\u672C\u6B21\u5FFD\u7565\uFF1A${unknown.slice(0, 3).join(", ")}`);
      fields = kept.length ? new Set(kept) : null;
      if (!kept.length) notes.push("\u65B9\u6848\u7684\u5B57\u6BB5\u96C6\u5408\u5168\u90E8\u5931\u6548\uFF0C\u672C\u6B21\u6539\u4E3A\u5168\u90E8\u5B57\u6BB5");
    }
    if (!fields) fields = new Set(allFieldIds);
    for (const id of requiredIds) {
      if (allFieldIds.includes(id) && !fields.has(id)) {
        fields.add(id);
        notes.push("\u5DF2\u8865\u56DE\u5FC5\u9700\u5B57\u6BB5\uFF08\u7F3A\u4E86 Notion \u4F1A\u5BFC\u5165\u5931\u8D25\uFF09");
      }
    }
    let formats = null;
    if (source && Array.isArray(source.formats)) {
      const allowed = new Set(allFormats);
      const kept = source.formats.filter((f) => allowed.has(f));
      const unknown = source.formats.filter((f) => !allowed.has(f));
      if (unknown.length) notes.push(`\u65B9\u6848\u91CC ${unknown.length} \u4E2A\u683C\u5F0F\u672C\u7248\u672C\u4E0D\u652F\u6301\uFF0C\u672C\u6B21\u5FFD\u7565\uFF1A${unknown.slice(0, 3).join(", ")}`);
      formats = kept.length ? new Set(kept) : null;
      if (!kept.length) notes.push("\u65B9\u6848\u7684\u683C\u5F0F\u96C6\u5408\u5168\u90E8\u5931\u6548\uFF0C\u672C\u6B21\u6539\u4E3A\u5168\u90E8\u683C\u5F0F");
    }
    if (!formats) formats = new Set(allFormats);
    let tasks = null;
    if (source && Array.isArray(source.scope)) {
      const allowed = ctx.allowedTasks || [];
      const kept = source.scope.filter((t) => allowed.includes(t));
      const unknown = source.scope.filter((t) => !allowed.includes(t));
      if (unknown.length) notes.push(`\u65B9\u6848\u91CC ${unknown.length} \u4E2A\u7C7B\u522B\u4E0D\u5B58\u5728\uFF0C\u672C\u6B21\u5FFD\u7565\uFF1A${unknown.slice(0, 3).join(", ")}`);
      tasks = kept.length ? kept : null;
      if (!kept.length) notes.push("\u65B9\u6848\u7684\u7C7B\u522B\u96C6\u5408\u5168\u90E8\u5931\u6548\uFF0C\u672C\u6B21\u6539\u4E3A\u5168\u90E8\u7C7B\u522B");
    }
    let columnLabels = null;
    if (source && isPlainObject(source.columnLabels)) {
      const known = new Set(allFieldIds);
      const out = {};
      let ignored = 0;
      for (const [id, label] of Object.entries(source.columnLabels)) {
        if (!known.has(id) || typeof label !== "string" || !label.trim()) {
          ignored += 1;
          continue;
        }
        out[id] = clipText(label, COLUMN_LABEL_MAX);
      }
      if (ignored) notes.push(`\u65B9\u6848\u91CC ${ignored} \u6761\u5217\u540D\u6539\u5199\u6307\u5411\u4E0D\u5B58\u5728\u7684\u5B57\u6BB5\uFF0C\u672C\u6B21\u5FFD\u7565`);
      columnLabels = Object.keys(out).length ? out : null;
    }
    return {
      fields,
      formats,
      tasks,
      time: source && source.time ? source.time : null,
      enrich: source ? source.enrich !== false : true,
      columnLabels,
      notes,
      defaulted: !source
    };
  }
  function describeTimeSpec(time) {
    if (!time) return "\u5168\u90E8\u65F6\u95F4";
    const label = TIME_FILTER_OPTIONS_LABEL[time.mode];
    if (!label) return "\u5168\u90E8\u65F6\u95F4";
    if (time.mode === TIME_FILTER_MODES.YEAR) return `${time.year} \u5E74`;
    if (time.mode === TIME_FILTER_MODES.CUSTOM) {
      if (time.from && time.to) return `${time.from} ~ ${time.to}`;
      if (time.from) return `${time.from} \u8D77`;
      if (time.to) return `${time.to} \u6B62`;
      return "\u5168\u90E8\u65F6\u95F4";
    }
    return label;
  }
  var TIME_FILTER_OPTIONS_LABEL = {
    [TIME_FILTER_MODES.ALL]: "\u5168\u90E8\u65F6\u95F4",
    [TIME_FILTER_MODES.LAST_YEAR]: "\u6700\u8FD1\u4E00\u5E74",
    [TIME_FILTER_MODES.LAST_3YEARS]: "\u6700\u8FD1\u4E09\u5E74",
    [TIME_FILTER_MODES.YEAR]: "\u6307\u5B9A\u5E74\u4EFD",
    [TIME_FILTER_MODES.CUSTOM]: "\u81EA\u5B9A\u4E49\u65E5\u671F\u8303\u56F4"
  };
  function describeProfile(profile, ctx = {}) {
    const allFields = ctx.allFieldIds || [];
    const allFormats = ctx.allFormats || [];
    const bits = [];
    const fields = profile && Array.isArray(profile.fields) ? profile.fields : null;
    bits.push(fields ? `${fields.length}/${allFields.length || "?"} \u5B57\u6BB5` : "\u5168\u90E8\u5B57\u6BB5");
    const formats = profile && Array.isArray(profile.formats) ? profile.formats : null;
    if (formats) {
      const labelFor = ctx.formatLabels || {};
      bits.push(formats.map((f) => labelFor[f] || f).join("\u3001"));
    } else {
      bits.push("\u5168\u90E8\u683C\u5F0F");
    }
    bits.push(describeTimeSpec(profile && profile.time));
    const scope = profile && Array.isArray(profile.scope) ? profile.scope : null;
    if (scope) bits.push(describeScope(scope, ctx));
    bits.push(profile && profile.enrich === false ? "\u4E0D\u8865\u6293\u8BE6\u60C5\u9875" : "\u8865\u6293\u8BE6\u60C5\u9875");
    const labels = profile && isPlainObject(profile.columnLabels) ? Object.keys(profile.columnLabels).length : 0;
    if (labels) bits.push(`\u6539\u4E86 ${labels} \u4E2A\u5217\u540D`);
    return bits.join(" \xB7 ");
  }
  function describeScope(scope, ctx = {}) {
    const labels = ctx.scopeLabels;
    const allowed = Array.isArray(ctx.allowedTasks) ? ctx.allowedTasks : null;
    if (!labels || typeof labels !== "object") {
      return `${(scope || []).length} \u4E2A\u7C7B\u522B`;
    }
    if (allowed && scope.length >= allowed.length) return "\u5168\u90E8\u7C7B\u522B";
    const parts = [];
    const grouped = /* @__PURE__ */ new Set();
    for (const key of scope) {
      const info = labels[key];
      if (!info) {
        parts.push(key);
        continue;
      }
      if (info.subject) {
        if (grouped.has(info.media)) continue;
        grouped.add(info.media);
        const codes = scope.filter((k) => labels[k] && labels[k].subject && labels[k].media === info.media).map((k) => labels[k].label);
        parts.push(`${info.media}\uFF08${codes.join("\u3001")}\uFF09`);
      } else {
        parts.push(info.label);
      }
    }
    if (!parts.length) return "\u7C7B\u522B\uFF1A\u672A\u9009\uFF08\u8FD9\u4E00\u8F6E\u4EC0\u4E48\u90FD\u4E0D\u4F1A\u6293\uFF09";
    const text = parts.length > 3 ? `${parts.slice(0, 3).join("\u3001")} \u7B49 ${parts.length} \u9879` : parts.join("\u3001");
    return `\u7C7B\u522B\uFF1A${text}`;
  }
  function isDefaultLike(profile, ctx = {}) {
    if (!isPlainObject(profile)) return true;
    if (profile.fields || profile.formats || profile.scope || profile.time || profile.columnLabels) return false;
    return profile.enrich !== false;
  }
  var PROFILES_PREFERENCE_KEY = "douban_media_export_pref:profiles";
  function dedupeName(name, profiles, exceptId) {
    const base = name;
    const taken = new Set((profiles || []).filter((p) => p.id !== exceptId).map((p) => p.name));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base} (${n})`)) n += 1;
    return `${base} (${n})`;
  }
  function createProfileStore(storage, config = {}) {
    const key = config.key || PROFILES_PREFERENCE_KEY;
    const max = Number.isInteger(config.max) && config.max > 0 ? config.max : MAX_PROFILES;
    const now = () => config.now instanceof Date ? config.now : /* @__PURE__ */ new Date();
    const log = (kind, detail) => {
      if (typeof config.logger === "function") {
        try {
          config.logger(kind, detail);
        } catch (_) {
        }
      }
    };
    const fallback = () => ({ profiles: [createDefaultProfile()], activeId: DEFAULT_PROFILE_ID, issues: [] });
    let cache = null;
    function readRaw() {
      let raw;
      try {
        if (!storage || typeof storage.getItem !== "function") return { ok: false, reason: "no-storage" };
        raw = storage.getItem(key);
      } catch (error) {
        return { ok: false, reason: "read-error", error: String(error && error.message || error) };
      }
      if (!raw) return { ok: false, reason: "empty" };
      try {
        return { ok: true, value: JSON.parse(raw) };
      } catch (error) {
        return { ok: false, reason: "malformed", error: String(error && error.message || error) };
      }
    }
    function load() {
      if (cache) return cache;
      const state = fallback();
      const read = readRaw();
      if (!read.ok) {
        if (read.reason !== "empty") state.issues.push(read.reason);
        cache = state;
        return state;
      }
      const data = read.value;
      if (!isPlainObject(data) || !Array.isArray(data.profiles)) {
        state.issues.push("malformed");
        cache = state;
        return state;
      }
      const seen = /* @__PURE__ */ new Set([DEFAULT_PROFILE_ID]);
      for (const item of data.profiles) {
        const res = normalizeProfile(item, { now: now() });
        if (!res.ok) {
          state.issues.push(`invalid:${res.reason || "unknown"}`);
          continue;
        }
        const p = res.profile;
        for (const issue of res.issues || []) {
          state.issues.push(`${issue}:${p.id}`);
        }
        if (p.id === DEFAULT_PROFILE_ID) continue;
        if (seen.has(p.id)) {
          state.issues.push(`duplicate-id:${p.id}`);
          continue;
        }
        seen.add(p.id);
        state.profiles.push(p);
      }
      if (Number(data.schemaVersion) !== PROFILE_SCHEMA_VERSION) {
        state.issues.push("container-version");
      }
      const activeId = typeof data.activeId === "string" && seen.has(data.activeId) ? data.activeId : DEFAULT_PROFILE_ID;
      if (typeof data.activeId === "string" && data.activeId !== activeId) state.issues.push("active-missing");
      state.activeId = activeId;
      cache = state;
      return state;
    }
    function persist(state) {
      const payload = JSON.stringify({
        schemaVersion: PROFILE_SCHEMA_VERSION,
        savedAt: now().toISOString(),
        activeId: state.activeId,
        profiles: state.profiles
      });
      try {
        if (!storage || typeof storage.setItem !== "function") return { ok: false, reason: "no-storage" };
        storage.setItem(key, payload);
      } catch (error) {
        log("write-error", String(error && error.message || error));
        return { ok: false, reason: "write-error", error: String(error && error.message || error) };
      }
      cache = { profiles: state.profiles.slice(), activeId: state.activeId, issues: [] };
      return { ok: true, bytes: payload.length };
    }
    return {
      key,
      /** 读取失败的原因列表（空数组 = 干净）；调用方决定怎么显示 */
      read() {
        const state = load();
        return {
          profiles: state.profiles.slice(),
          activeId: state.activeId,
          issues: state.issues.slice()
        };
      },
      list() {
        return load().profiles.map((p) => ({ ...p }));
      },
      get(id) {
        const hit = load().profiles.find((p) => p.id === id);
        return hit ? { ...hit } : null;
      },
      active() {
        const state = load();
        return { ...state.profiles.find((p) => p.id === state.activeId) || createDefaultProfile() };
      },
      setActive(id) {
        const state = load();
        if (!state.profiles.some((p) => p.id === id)) return { ok: false, reason: "not-found" };
        if (state.activeId === id) return { ok: true, id, unchanged: true };
        return persist({ ...state, activeId: id });
      },
      /**
       * 新建或覆盖保存。重名自动加 " (2)"，不静默覆盖别人的方案。
       * @returns {{ok:boolean, id?:string, created?:boolean, reason?:string}}
       */
      save(input, opts = {}) {
        const state = load();
        const res = normalizeProfile(
          { ...isPlainObject(input) ? input : {}, name: opts.name != null ? opts.name : input && input.name },
          { now: now(), id: opts.replaceId || input && input.id, allowedFieldIds: opts.allowedFieldIds, allowedFormats: opts.allowedFormats, allowedTasks: opts.allowedTasks }
        );
        if (!res.ok) return { ok: false, reason: res.issues[0] || "invalid" };
        const profile = res.profile;
        if (profile.id === DEFAULT_PROFILE_ID && !opts.overwriteDefault) {
          return { ok: false, reason: "builtin" };
        }
        if (profile.builtin === true) return { ok: false, reason: "builtin" };
        const index = state.profiles.findIndex((p) => p.id === profile.id);
        const created = index < 0;
        if (created && state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID).length >= max) {
          return { ok: false, reason: "quota-count", max };
        }
        const others = state.profiles.filter((p) => p.id !== profile.id);
        const withName = { ...profile, name: dedupeName(profile.name, others, profile.id) };
        const profiles = created ? [...others, withName] : state.profiles.map((p, i) => i === index ? withName : p);
        const written = persist({ profiles, activeId: state.activeId });
        if (!written.ok) return written;
        return { ok: true, id: withName.id, created, name: withName.name, renamed: withName.name !== profile.name, bytes: written.bytes };
      },
      rename(id, name) {
        const state = load();
        const hit = state.profiles.find((p) => p.id === id);
        if (!hit) return { ok: false, reason: "not-found" };
        if (hit.id === DEFAULT_PROFILE_ID) return { ok: false, reason: "builtin" };
        const cleaned = sanitizeName(name, hit.name);
        const others = state.profiles.filter((p) => p.id !== id);
        const next = dedupeName(cleaned, others, id);
        const written = persist({
          profiles: state.profiles.map((p) => p.id === id ? { ...p, name: next, updatedAt: now().toISOString() } : p),
          activeId: state.activeId
        });
        if (!written.ok) return written;
        return { ok: true, name: next };
      },
      /** 内置默认不可删（删掉它等于把"懒人路径"删了） */
      remove(id) {
        const state = load();
        if (id === DEFAULT_PROFILE_ID) return { ok: false, reason: "builtin" };
        if (!state.profiles.some((p) => p.id === id)) return { ok: false, reason: "not-found" };
        const profiles = state.profiles.filter((p) => p.id !== id);
        const activeId = state.activeId === id ? DEFAULT_PROFILE_ID : state.activeId;
        const written = persist({ profiles, activeId });
        if (!written.ok) return written;
        return { ok: true, activeId, removed: id };
      },
      duplicate(id, name) {
        const hit = this.get(id);
        if (!hit) return { ok: false, reason: "not-found" };
        return this.save({ ...hit, id: void 0, builtin: false, name: name || `${hit.name} \u526F\u672C` });
      },
      /** 回到只有内置默认的状态（会写盘） */
      reset() {
        const written = persist({ profiles: [createDefaultProfile()], activeId: DEFAULT_PROFILE_ID });
        if (!written.ok) return written;
        return { ok: true };
      },
      /** 导出成可分享的 JSON 文本；ids 省略 = 全部自定义方案（不含内置默认） */
      exportText(ids) {
        const state = load();
        const picked = Array.isArray(ids) && ids.length ? state.profiles.filter((p) => ids.includes(p.id)) : state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID);
        return JSON.stringify(
          {
            kind: PROFILE_KIND,
            profileVersion: PROFILE_SCHEMA_VERSION,
            exportedAt: now().toISOString(),
            profiles: picked
          },
          null,
          2
        );
      },
      /**
       * 导入外部方案。
       * 允许三种输入：JSON 文本、`{kind, profiles}` 对象、裸的单个方案对象/数组。
       * 无效项**逐条丢弃**并计数，不整批拒绝——用户粘了 5 个方案里坏 1 个时，
       * 拒绝整批比接受 4 个更让人困惑。
       */
      importProfiles(input, opts = {}) {
        const parsed = typeof input === "string" ? safeParse(input) : { ok: true, value: input };
        if (!parsed.ok) return { ok: false, reason: "malformed" };
        const data = parsed.value;
        let list = null;
        if (Array.isArray(data)) list = data;
        else if (isPlainObject(data) && Array.isArray(data.profiles)) list = data.profiles;
        else if (isPlainObject(data) && (data.fields || data.formats || data.name || data.time || data.columnLabels)) list = [data];
        if (!list) return { ok: false, reason: "not-profiles" };
        if (!list.length) return { ok: false, reason: "nothing", issues: ["empty-list"] };
        const state = load();
        const imported = [];
        const issues = [];
        const takenIds = new Set(state.profiles.map((p) => p.id));
        for (const item of list) {
          if (!isPlainObject(item)) {
            issues.push("not-object");
            continue;
          }
          const res = normalizeProfile(item, {
            now: now(),
            allowedFieldIds: opts.allowedFieldIds,
            allowedFormats: opts.allowedFormats,
            allowedTasks: opts.allowedTasks
          });
          if (!res.ok) {
            issues.push(res.issues[0] || "invalid");
            continue;
          }
          const profile = res.profile;
          if (profile.id === DEFAULT_PROFILE_ID) {
            issues.push("default-demoted");
            profile.id = newProfileId(now().getTime() + imported.length + 1, Math.random());
            profile.builtin = false;
          } else if (takenIds.has(profile.id)) {
            issues.push(`id-clash:${profile.id}`);
            profile.id = newProfileId(now().getTime() + imported.length + 1, Math.random());
          }
          takenIds.add(profile.id);
          profile.name = dedupeName(profile.name, [...state.profiles, ...imported], profile.id);
          imported.push(profile);
        }
        if (!imported.length) {
          return { ok: false, reason: "nothing", issues };
        }
        const room = max - state.profiles.filter((p) => p.id !== DEFAULT_PROFILE_ID).length;
        const accepted = imported.slice(0, Math.max(0, room));
        if (accepted.length < imported.length) issues.push(`quota-count:${imported.length - accepted.length}`);
        if (!accepted.length) return { ok: false, reason: "quota-full", issues };
        const written = persist({ profiles: [...state.profiles, ...accepted], activeId: state.activeId });
        if (!written.ok) return written;
        return { ok: true, imported: accepted.map((p) => p.id), names: accepted.map((p) => p.name), issues };
      }
    };
  }
  function safeParse(text) {
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (error) {
      return { ok: false, reason: "malformed", error: String(error && error.message || error) };
    }
  }

  // src/dialog.mjs
  var DIALOG_Z_INDEX = 2147483647;
  var CLOSE_REASON = Object.freeze({
    ESCAPE: "escape",
    BACKDROP: "backdrop",
    ACTION: "action",
    API: "api"
  });
  var OVERLAY_STYLE = [
    "position:fixed",
    "top:0",
    "left:0",
    "width:100vw",
    "height:100vh",
    "background:rgba(0,0,0,0.6)",
    "display:flex",
    "align-items:center",
    "justify-content:center",
    `z-index:${DIALOG_Z_INDEX}`
  ].join(";");
  var PANEL_STYLE = [
    "background:#fff",
    "border-radius:8px",
    "padding:20px",
    "max-width:600px",
    "width:calc(100vw - 40px)",
    "max-height:82vh",
    "overflow:auto",
    "box-shadow:0 4px 20px rgba(0,0,0,0.3)",
    "font-family:sans-serif",
    "box-sizing:border-box",
    "color:#333",
    "font-size:13px",
    "line-height:1.6"
  ].join(";");
  var BUTTON_STYLE = {
    primary: "padding:8px 16px;font-size:13px;border:none;border-radius:4px;background:#111;color:#fff;cursor:pointer;",
    secondary: "padding:8px 16px;font-size:13px;border:1px solid #ccc;border-radius:4px;background:#fff;color:#333;cursor:pointer;",
    ghost: "padding:4px 10px;font-size:12px;border:1px solid #d9d9d9;border-radius:4px;background:#f7f7f7;color:#555;cursor:pointer;"
  };
  var uidCounter = 0;
  function nextUid(prefix) {
    uidCounter += 1;
    return `${prefix || "dbx"}-${uidCounter}`;
  }
  function getFocusableElements(root) {
    const selector = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
    const list = [];
    const nodes = typeof root.querySelectorAll === "function" ? root.querySelectorAll(selector) : [];
    for (const el of nodes) {
      if (el.hasAttribute && el.hasAttribute("data-dbx-skip-focus")) continue;
      if (el.getAttribute && el.getAttribute("aria-hidden") === "true") continue;
      list.push(el);
    }
    return list;
  }
  function openDialog(doc, config = {}) {
    const {
      title = "",
      description = "",
      contentNodes = [],
      actions = [],
      backdrop = "close",
      escapable = true,
      onClose = null,
      initialFocusFirst = true,
      mountPoint = null,
      /**
       * 提交前校验（第 10 轮 §一-4）：返回非空字符串 = 不许关闭对话框，把这段话显示给用户。
       * 为什么放在组件里而不是调用方：调用方只能"关掉再重开一个"，那会闪一下并丢勾选状态，
       * 用户会以为程序崩了。拦截发生在 primary 按钮的捕获阶段，因此按钮自己的关闭逻辑不会执行。
       */
      validate = null
    } = config;
    const uid = nextUid("dbx-dialog");
    const titleId = `${uid}-title`;
    const descId = `${uid}-desc`;
    const overlay = doc.createElement("div");
    overlay.setAttribute("data-dbx-dialog-backdrop", "1");
    overlay.style.cssText = OVERLAY_STYLE;
    const panel = doc.createElement("div");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-labelledby", titleId);
    if (description) panel.setAttribute("aria-describedby", descId);
    panel.setAttribute("tabindex", "-1");
    panel.setAttribute("data-dbx-dialog", "1");
    panel.style.cssText = PANEL_STYLE;
    const titleEl = doc.createElement("h3");
    titleEl.id = titleId;
    titleEl.textContent = title;
    titleEl.style.cssText = "margin:0 0 12px 0;font-size:16px;color:#333;";
    panel.appendChild(titleEl);
    let descEl = null;
    if (description) {
      descEl = doc.createElement("p");
      descEl.id = descId;
      descEl.textContent = description;
      descEl.style.cssText = "margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;white-space:pre-line;";
      panel.appendChild(descEl);
    }
    const body = doc.createElement("div");
    body.setAttribute("data-dbx-dialog-body", "1");
    for (const node of contentNodes) {
      if (node && typeof node === "object" && node.nodeType) body.appendChild(node);
    }
    panel.appendChild(body);
    const errorEl = doc.createElement("p");
    errorEl.setAttribute("data-dbx-dialog-error", "1");
    errorEl.setAttribute("role", "alert");
    errorEl.setAttribute("aria-live", "polite");
    errorEl.style.cssText = "display:none;margin:10px 0 0 0;padding:8px 10px;font-size:12px;line-height:1.5;border-radius:6px;background:#fff4e6;color:#b35c00;border:1px solid #ffd8a8;white-space:pre-line;";
    panel.appendChild(errorEl);
    function showError(message) {
      const text = String(message || "");
      if (text) {
        errorEl.textContent = text;
        errorEl.style.display = "block";
        if (typeof errorEl.scrollIntoView === "function") {
          try {
            errorEl.scrollIntoView({ block: "nearest" });
          } catch (_) {
          }
        }
      } else {
        errorEl.textContent = "";
        errorEl.style.display = "none";
      }
    }
    const footer = doc.createElement("div");
    footer.setAttribute("data-dbx-dialog-actions", "1");
    footer.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:16px;";
    const buttons = [];
    for (const action of actions) {
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.textContent = action.label;
      btn.style.cssText = BUTTON_STYLE[action.kind || "secondary"] || BUTTON_STYLE.secondary;
      if (action.value !== void 0) btn.setAttribute("data-dbx-action", String(action.value));
      if (action.title) btn.title = action.title;
      if ((action.kind || "secondary") === "primary") btn.setAttribute("data-dbx-primary", "1");
      if (typeof validate === "function" && (action.kind || "secondary") === "primary") {
        btn.addEventListener(
          "click",
          (event) => {
            let message = "";
            try {
              message = validate(action) || "";
            } catch (error) {
              message = String(error && error.message || error);
            }
            if (message) {
              event.preventDefault();
              event.stopPropagation();
              showError(message);
            } else {
              showError("");
            }
          },
          true
        );
      }
      btn.addEventListener("click", () => {
        close(CLOSE_REASON.ACTION, action);
      });
      footer.appendChild(btn);
      buttons.push(btn);
    }
    panel.appendChild(footer);
    overlay.appendChild(panel);
    (mountPoint || doc.body).appendChild(overlay);
    const opener = doc.activeElement;
    let isClosed = false;
    let onKeyDown = null;
    let onOverlayClick = null;
    const focusables = () => getFocusableElements(panel);
    function trapFocus(event) {
      if (event.key !== "Tab") return;
      const items2 = focusables();
      if (items2.length === 0) {
        event.preventDefault();
        return;
      }
      const activeEl = doc.activeElement;
      const first = items2[0];
      const last = items2[items2.length - 1];
      if (event.shiftKey) {
        if (activeEl === panel || activeEl === first || !panel.contains(activeEl)) {
          event.preventDefault();
          last.focus();
        }
        return;
      }
      if (!panel.contains(activeEl)) {
        event.preventDefault();
        first.focus();
        return;
      }
      if (activeEl === last) {
        event.preventDefault();
        first.focus();
      }
    }
    function close(reason = CLOSE_REASON.API, action) {
      if (isClosed) return;
      isClosed = true;
      if (onKeyDown) panel.removeEventListener("keydown", onKeyDown);
      if (onOverlayClick) overlay.removeEventListener("click", onOverlayClick);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      try {
        if (opener && typeof opener.focus === "function" && doc.contains(opener)) opener.focus();
        else if (doc.body) doc.body.focus();
      } catch (_) {
      }
      if (typeof onClose === "function") {
        try {
          onClose(reason, action);
        } catch (_) {
        }
      }
    }
    onKeyDown = (event) => {
      if (event.key === "Escape" && escapable) {
        event.preventDefault();
        close(CLOSE_REASON.ESCAPE);
        return;
      }
      trapFocus(event);
    };
    panel.addEventListener("keydown", onKeyDown);
    if (backdrop === "close") {
      onOverlayClick = (event) => {
        if (event.target === overlay) close(CLOSE_REASON.BACKDROP);
      };
      overlay.addEventListener("click", onOverlayClick);
    }
    const items = focusables();
    if (initialFocusFirst && items.length > 0) items[0].focus();
    else if (typeof panel.focus === "function") panel.focus();
    return {
      overlay,
      panel,
      titleId,
      body,
      footer,
      errorEl,
      showError,
      titleEl,
      descEl,
      buttons,
      focusables,
      close,
      closed: () => isClosed,
      /** 抓取进行中：禁用按钮并在 aria-busy 上标注，避免重复提交 */
      setBusy: (busy) => {
        panel.setAttribute("aria-busy", busy ? "true" : "false");
        for (const btn of buttons) {
          if (busy) {
            btn.setAttribute("data-dbx-was-disabled", btn.disabled ? "1" : "0");
            btn.disabled = true;
          } else if (btn.getAttribute("data-dbx-was-disabled") !== "1") {
            btn.disabled = false;
          }
        }
      }
    };
  }
  function createCheckboxList(doc, config = {}) {
    const { options = [], checked = null, showToolbar = true, idPrefix = nextUid("dbx-cbl"), maxVisiblePx = 40 * 16 } = config;
    const checkedSet = checked === null || checked === void 0 ? null : new Set(checked);
    const container = doc.createElement("div");
    container.id = idPrefix;
    container.setAttribute("data-dbx-checkbox-list", "1");
    const list = doc.createElement("div");
    list.style.cssText = `display:flex;flex-direction:column;gap:6px;max-height:${maxVisiblePx}px;overflow:auto;`;
    const inputs = [];
    const labels = /* @__PURE__ */ new Map();
    for (const opt of options) {
      const row = doc.createElement("label");
      row.style.cssText = "display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;";
      const cb = doc.createElement("input");
      cb.type = "checkbox";
      cb.value = opt.key;
      cb.dataset.fieldKey = opt.key;
      cb.checked = checkedSet ? checkedSet.has(opt.key) || !!opt.required : true;
      cb.style.cssText = "margin:0;";
      if (opt.required) {
        cb.disabled = true;
        cb.checked = true;
        cb.title = "\u5FC5\u9700\u5B57\u6BB5\uFF0C\u4E0D\u53EF\u53D6\u6D88";
        cb.setAttribute("data-dbx-required", "1");
      }
      const span = doc.createElement("span");
      span.textContent = opt.required ? `${opt.label} (\u5FC5\u9700)` : opt.label;
      span.title = opt.key;
      if (opt.required) span.style.cssText = "color:#d97706;font-weight:600;";
      row.appendChild(cb);
      row.appendChild(span);
      list.appendChild(row);
      inputs.push(cb);
      labels.set(opt.key, row);
    }
    container.appendChild(list);
    const isRequired = (input) => input.getAttribute("data-dbx-required") === "1";
    const selectedValues = () => inputs.filter((i) => i.checked).map((i) => i.value);
    if (showToolbar) {
      const toolbar = doc.createElement("div");
      toolbar.setAttribute("data-dbx-toolbar", "1");
      toolbar.style.cssText = "display:flex;gap:8px;align-items:center;margin-bottom:8px;font-size:12px;color:#666;";
      const counter = doc.createElement("span");
      counter.setAttribute("data-dbx-count", "1");
      const mkBtn = (label, onClick, value) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText = BUTTON_STYLE.ghost;
        if (value !== void 0) b.setAttribute("data-dbx-action", value);
        b.addEventListener("click", () => {
          onClick();
          updateCounter();
        });
        toolbar.appendChild(b);
        return b;
      };
      mkBtn("\u5168\u9009", () => setAll(true), "select-all");
      mkBtn("\u5168\u4E0D\u9009", () => setAll(false), "select-none");
      mkBtn("\u53CD\u9009", () => invert(), "invert");
      const updateCounter = () => {
        const c = count();
        counter.textContent = `\u5DF2\u9009 ${c.selected}/${c.total}\uFF08\u542B\u5FC5\u9700 ${c.required} \u9879\uFF09`;
      };
      for (const input of inputs) input.addEventListener("change", updateCounter);
      updateCounter();
      toolbar.appendChild(counter);
      container.insertBefore(toolbar, list);
    }
    function setAll(value) {
      for (const input of inputs) {
        if (isRequired(input)) {
          input.checked = true;
          continue;
        }
        input.checked = !!value;
      }
    }
    function invert() {
      for (const input of inputs) {
        if (isRequired(input)) {
          input.checked = true;
          continue;
        }
        input.checked = !input.checked;
      }
    }
    function apply(values) {
      const set = new Set(values);
      for (const input of inputs) {
        if (isRequired(input)) {
          input.checked = true;
          continue;
        }
        input.checked = set.has(input.value);
      }
    }
    function count() {
      let required = 0;
      for (const input of inputs) if (isRequired(input)) required += 1;
      const selected = selectedValues().length;
      return { selected, total: inputs.length, required };
    }
    return { container, inputs, labels, list, selectedValues, isChecked: (k) => inputs.some((i) => i.value === k && i.checked), setAll, invert, apply, count };
  }
  function resolveFormatSelection(input = {}) {
    const allKeys = Array.isArray(input.allKeys) ? input.allKeys : [];
    const all = new Set(allKeys);
    const toSet = (list) => {
      const out = /* @__PURE__ */ new Set();
      for (const k of list || []) if (all.has(k)) out.add(k);
      return out;
    };
    const fallbackDefault = () => toSet(typeof input.defaults === "function" ? input.defaults(allKeys) : allKeys);
    const explicit = input.explicit ? String(input.explicit) : "";
    if (explicit && all.has(explicit)) return { values: /* @__PURE__ */ new Set([explicit]), source: "explicit" };
    const remembered = input.remembered instanceof Set ? toSet([...input.remembered]) : toSet(input.remembered);
    if (remembered.size) return { values: remembered, source: "history" };
    const legacy = toSet(input.legacy);
    if (legacy.size) return { values: legacy, source: "legacy" };
    return { values: fallbackDefault(), source: "default" };
  }
  function normalizeLegacyFormatSelection(raw, allKeys = [], aliases = {}) {
    const all = new Set(allKeys);
    const push = (out, value) => {
      const mapped = aliases[value] !== void 0 ? aliases[value] : value;
      if (all.has(mapped) && !out.includes(mapped)) out.push(mapped);
    };
    if (raw == null) return [];
    if (Array.isArray(raw)) {
      const out = [];
      for (const v of raw) if (typeof v === "string") push(out, v);
      return out;
    }
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.startsWith("[")) {
        try {
          return normalizeLegacyFormatSelection(JSON.parse(trimmed), allKeys, aliases);
        } catch (_) {
          return [];
        }
      }
      const out = [];
      for (const part of trimmed.split(",")) {
        const v = part.trim();
        if (v) push(out, v);
      }
      return out;
    }
    if (typeof raw === "object") {
      if (Array.isArray(raw.values)) return normalizeLegacyFormatSelection(raw.values, allKeys, aliases);
    }
    return [];
  }
  function createSelectionMemory(storage, config = {}) {
    const { key, schemaVersion = 1, requiredIds = [], onNotice = null } = config;
    const notice = (message) => {
      if (typeof onNotice === "function") {
        try {
          onNotice(message);
        } catch (_) {
        }
      }
    };
    const readRaw = () => {
      let raw;
      try {
        if (!storage || typeof storage.getItem !== "function") return { ok: false, reason: "no-storage" };
        raw = storage.getItem(key);
      } catch (error) {
        return { ok: false, reason: "read-error", error: String(error && error.message || error) };
      }
      if (!raw) return { ok: false, reason: "empty" };
      try {
        return { ok: true, value: JSON.parse(raw) };
      } catch (error) {
        return { ok: false, reason: "malformed", error: String(error && error.message || error) };
      }
    };
    return {
      key,
      /**
       * @param {string[]} availableIds 当前 schema 的全部字段 id
       * @returns {{ok:boolean, values:Set<string>|null, dropped:string[], reason?:string}}
       */
      load(availableIds = []) {
        const available = new Set(availableIds);
        const read = readRaw();
        if (!read.ok) return { ok: false, values: null, dropped: [], reason: read.reason, error: read.error };
        const data = read.value;
        if (!data || typeof data !== "object" || !Array.isArray(data.values)) {
          return { ok: false, values: null, dropped: [], reason: "malformed" };
        }
        if (data.schemaVersion !== schemaVersion) {
          notice("\u5B57\u6BB5\u5B9A\u4E49\u5DF2\u66F4\u65B0\uFF0C\u672C\u6B21\u6062\u590D\u9ED8\u8BA4\u9009\u62E9");
          return { ok: false, values: null, dropped: [], reason: "schema-version" };
        }
        const dropped = [];
        const kept = [];
        for (const id of data.values) {
          if (available.has(id)) kept.push(id);
          else dropped.push(id);
        }
        const set = new Set(kept);
        for (const id of requiredIds) {
          if (available.has(id)) set.add(id);
        }
        if (dropped.length) notice(`\u5DF2\u5FFD\u7565 ${dropped.length} \u4E2A\u4E0D\u518D\u5B58\u5728\u7684\u5B57\u6BB5\u9009\u62E9`);
        if (set.size === 0) return { ok: false, values: null, dropped, reason: "empty-after-filter" };
        return { ok: true, values: set, dropped, reason: null };
      },
      save(values) {
        const list = Array.from(values || []);
        const payload = JSON.stringify({ schemaVersion, savedAt: (/* @__PURE__ */ new Date()).toISOString(), values: list });
        try {
          if (!storage || typeof storage.setItem !== "function") return { ok: false, reason: "no-storage" };
          storage.setItem(key, payload);
          return { ok: true, bytes: payload.length };
        } catch (error) {
          notice("\u504F\u597D\u672A\u80FD\u4FDD\u5B58\uFF08\u5B58\u6863\u7A7A\u95F4\u4E0D\u8DB3\uFF09\uFF0C\u4E0B\u6B21\u5BFC\u51FA\u4F1A\u56DE\u5230\u9ED8\u8BA4\u52FE\u9009");
          return { ok: false, reason: "write-error", error: String(error && error.message || error) };
        }
      },
      clear() {
        try {
          if (storage && typeof storage.removeItem === "function") storage.removeItem(key);
          return { ok: true };
        } catch (error) {
          return { ok: false, reason: "remove-error", error: String(error && error.message || error) };
        }
      }
    };
  }

  // src/profile-ui.mjs
  var PROFILE_UI_IDS = Object.freeze({
    bar: "douban-media-export-profile-bar",
    select: "douban-media-export-profile",
    summary: "douban-media-export-profile-summary",
    auto: "douban-media-export-profile-auto"
  });
  var ISSUE_TEXT = {
    malformed: "\u504F\u597D\u91CC\u7684\u65B9\u6848\u6570\u636E\u8BFB\u4E0D\u51FA\u6765\uFF08\u53EF\u80FD\u88AB\u522B\u7684\u6269\u5C55\u6539\u8FC7\uFF09\uFF0C\u672C\u6B21\u6309\u5185\u7F6E\u9ED8\u8BA4\u6267\u884C\u3002",
    "read-error": "\u6D4F\u89C8\u5668\u5B58\u50A8\u8BFB\u4E0D\u4E86\uFF08\u9690\u79C1\u6A21\u5F0F\u6216\u88AB\u7981\u7528\uFF09\uFF0C\u672C\u6B21\u6309\u5185\u7F6E\u9ED8\u8BA4\u6267\u884C\u3002",
    "no-storage": "\u6D4F\u89C8\u5668\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u672C\u6B21\u6309\u5185\u7F6E\u9ED8\u8BA4\u6267\u884C\u3002",
    // 单条方案自己的 profileVersion 过期：字段/格式/范围/时间真的被回退成"不限"了
    "schema-version": "\u6709\u65B9\u6848\u7684\u5B58\u6863\u7248\u672C\u8FC7\u65E7\uFF0C\u5176\u5B57\u6BB5/\u683C\u5F0F\u5DF2\u6309\u9ED8\u8BA4\u53E3\u5F84\u56DE\u9000\u3002",
    // 只是存档外壳（容器）的版本号不同：内容仍然按存档原样生效，别说"按默认处理"那种假话
    "container-version": "\u65B9\u6848\u5B58\u6863\u7248\u672C\u4E0E\u5F53\u524D\u811A\u672C\u4E0D\u540C\uFF0C\u5DF2\u6309\u5B58\u6863\u91CC\u80FD\u8BC6\u522B\u7684\u5185\u5BB9\u7EE7\u7EED\u3002",
    "active-missing": "\u4E0A\u6B21\u9009\u4E2D\u7684\u65B9\u6848\u5DF2\u4E0D\u5B58\u5728\uFF0C\u5DF2\u5207\u56DE\u9ED8\u8BA4\u65B9\u6848\u3002",
    "write-error": "\u65B9\u6848\u6CA1\u80FD\u4FDD\u5B58\uFF08\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF09\uFF0C\u5BFC\u51FA\u4E0D\u53D7\u5F71\u54CD\u3002"
  };
  function issueText(issues) {
    const seen = [];
    for (const issue of issues || []) {
      const base = String(issue).split(":")[0];
      if (ISSUE_TEXT[base]) seen.push(ISSUE_TEXT[base]);
    }
    return [...new Set(seen)];
  }
  function createProfileUi(deps) {
    const doc = deps.document;
    const store = deps.store;
    const notice = (message) => {
      try {
        if (typeof deps.onNotice === "function") deps.onNotice(message);
      } catch (_) {
      }
    };
    const changed = () => {
      try {
        if (typeof deps.onChanged === "function") deps.onChanged();
      } catch (_) {
      }
    };
    const safeList = (fn) => {
      try {
        const value = typeof fn === "function" ? fn() : null;
        return Array.isArray(value) ? value : [];
      } catch (_) {
        return [];
      }
    };
    function fields() {
      return safeList(deps.fieldOptions);
    }
    function fieldIds() {
      return fields().map((o) => o.key);
    }
    function requiredFieldIds() {
      return fields().filter((o) => o.required).map((o) => o.key);
    }
    function formatKeys() {
      return safeList(deps.formatOptions).map((o) => o.key);
    }
    function formatLabels() {
      const map = {};
      for (const o of safeList(deps.formatOptions)) map[o.key] = o.label;
      return map;
    }
    function taskKeys() {
      return safeList(deps.taskKeys);
    }
    function scopeLabels() {
      const raw = typeof deps.scopeLabels === "function" ? deps.scopeLabels() : deps.scopeLabels;
      return raw && typeof raw === "object" ? raw : null;
    }
    function ctx() {
      return {
        allFieldIds: fieldIds(),
        allFormats: formatKeys(),
        allowedTasks: taskKeys(),
        requiredIds: requiredFieldIds(),
        formatLabels: formatLabels(),
        scopeLabels: scopeLabels()
      };
    }
    function activePlan() {
      const context = ctx();
      return { context, plan: resolveRunPlan(store.active(), context) };
    }
    function makeButton(label, onClick, opts = {}) {
      const b = doc.createElement("button");
      b.type = "button";
      b.textContent = label;
      b.style.cssText = `border:1px solid #ddd;background:#fff;color:${opts.color || "#555"};border-radius:4px;padding:2px 7px;cursor:pointer;font-size:12px;`;
      b.addEventListener("click", (event) => {
        try {
          onClick(event);
        } catch (error) {
          notice(`\u64CD\u4F5C\u5931\u8D25\uFF1A${String(error && error.message || error)}`);
        }
      });
      return b;
    }
    function summaryText(profile) {
      const context = ctx();
      const detail = describeProfile(profile, context);
      const head = profile && profile.id === DEFAULT_PROFILE_ID ? `\u5185\u7F6E\u9ED8\u8BA4 \xB7 ${detail}` : detail;
      const rawIssues = store.read().issues || [];
      const fellBack = profile ? rawIssues.some((i) => String(i).split(":")[0] === "schema-version" && String(i).split(":")[1] === String(profile.id)) : false;
      const issues = issueText(rawIssues);
      const tail = issues.length ? `\uFF5C${issues[0]}` : "";
      return `${head}${fellBack ? "\uFF5C\u672C\u65B9\u6848\u5DF2\u56DE\u9000\u4E3A\u9ED8\u8BA4\u53E3\u5F84" : ""}${tail}`;
    }
    function renderBar(container) {
      const context = ctx();
      const wrap = doc.createElement("div");
      wrap.id = PROFILE_UI_IDS.bar;
      wrap.style.cssText = "border-bottom:1px solid #eee;padding-bottom:8px;margin-bottom:10px;";
      const label = doc.createElement("div");
      label.style.cssText = "font-size:12px;color:#999;margin-bottom:4px;";
      label.textContent = "\u5BFC\u51FA\u65B9\u6848";
      wrap.appendChild(label);
      const row = doc.createElement("div");
      row.style.cssText = "display:flex;gap:6px;align-items:center;";
      const select = doc.createElement("select");
      select.id = PROFILE_UI_IDS.select;
      select.style.cssText = "flex:1;min-width:0;padding:4px 6px;border:1px solid #ddd;border-radius:4px;font-size:13px;";
      for (const profile of store.list()) {
        const option = doc.createElement("option");
        option.value = profile.id;
        option.textContent = profile.id === DEFAULT_PROFILE_ID ? `${profile.name}\uFF08\u63A8\u8350\uFF09` : profile.name;
        select.appendChild(option);
      }
      select.value = store.active().id;
      select.addEventListener("change", () => {
        const res = store.setActive(select.value);
        if (!res || res.ok === false) {
          notice("\u5207\u6362\u65B9\u6848\u5931\u8D25\uFF0C\u4ECD\u662F\u5F53\u524D\u65B9\u6848\u3002");
          select.value = store.active().id;
          return;
        }
        refresh();
        changed();
      });
      row.appendChild(select);
      const manage = makeButton("\u7BA1\u7406\u65B9\u6848", () => openManager());
      row.appendChild(manage);
      const labels = makeButton("\u6539\u5217\u540D", () => openLabels());
      row.appendChild(labels);
      wrap.appendChild(row);
      const summary = doc.createElement("div");
      summary.id = PROFILE_UI_IDS.summary;
      summary.style.cssText = "font-size:12px;color:#888;margin-top:5px;line-height:1.5;";
      wrap.appendChild(summary);
      const autoRow = doc.createElement("label");
      autoRow.style.cssText = "display:flex;gap:6px;align-items:center;font-size:12px;color:#666;margin-top:5px;cursor:pointer;";
      const auto = doc.createElement("input");
      auto.type = "checkbox";
      auto.id = PROFILE_UI_IDS.auto;
      auto.checked = Boolean(deps.isAutoRun && deps.isAutoRun());
      auto.addEventListener("change", () => {
        if (deps.setAutoRun) deps.setAutoRun(auto.checked);
        refresh();
        changed();
      });
      const autoText = doc.createElement("span");
      autoText.textContent = "\u6309\u65B9\u6848\u76F4\u63A5\u5BFC\u51FA\uFF08\u4E0D\u518D\u9010\u9879\u786E\u8BA4\uFF09";
      autoRow.appendChild(auto);
      autoRow.appendChild(autoText);
      wrap.appendChild(autoRow);
      function refresh() {
        const active = store.active();
        const text = summaryText(active);
        summary.textContent = auto.checked ? `${text}\uFF5C\u5DF2\u5F00\u542F"\u76F4\u63A5\u5BFC\u51FA"\uFF0C\u70B9\u5BFC\u51FA\u6309\u94AE\u4E0D\u4F1A\u518D\u5F39\u5B57\u6BB5\u4E0E\u683C\u5F0F\u786E\u8BA4\u3002` : `${text}\uFF5C\u70B9\u5BFC\u51FA\u540E\u4ECD\u4F1A\u5F39\u786E\u8BA4\uFF0C\u4F60\u53EF\u4EE5\u4E34\u65F6\u6539\u3002`;
        summary.style.color = isDefaultLike(active, context) ? "#888" : "#1d7f4f";
        for (const option of select.options) {
          if (option.value === active.id) option.selected = true;
        }
      }
      refresh();
      container.appendChild(wrap);
      return { refresh, wrap };
    }
    function saveRun(run2, name) {
      if (!run2 || typeof run2 !== "object") return { ok: false, reason: "no-run" };
      try {
        const res = store.save({ ...run2, name: String(name || "").trim() || "\u672A\u547D\u540D\u65B9\u6848" }, {
          allowedFieldIds: fieldIds(),
          allowedFormats: formatKeys(),
          allowedTasks: taskKeys()
        });
        if (!res || res.ok === false) return res || { ok: false, reason: "unknown" };
        changed();
        return res;
      } catch (error) {
        return { ok: false, reason: "throw", message: String(error && error.message || error) };
      }
    }
    function saveRunMessage(res) {
      if (res && res.ok !== false) return `\u5DF2\u4FDD\u5B58\u65B9\u6848\u300C${res.name}\u300D`;
      if (res && res.reason === "quota-count") return `\u65B9\u6848\u6570\u91CF\u5DF2\u8FBE\u4E0A\u9650\uFF08${res.max}\uFF09`;
      return "\u65B9\u6848\u4FDD\u5B58\u5931\u8D25\uFF0C\u5BFC\u51FA\u4E0D\u53D7\u5F71\u54CD\u3002";
    }
    function createInlineSaveRow(options = {}) {
      const container = doc.createElement("details");
      container.setAttribute("data-dbx-inline-save-box", "1");
      container.style.cssText = "margin-top:10px;font-size:12px;color:#666;";
      const summary = doc.createElement("summary");
      summary.textContent = "\u628A\u8FD9\u6B21\u7684\u52FE\u9009\u5B58\u4E3A\u5BFC\u51FA\u65B9\u6848\u2026";
      summary.style.cssText = "cursor:pointer;color:#1d7f4f;font-size:12px;outline:none;";
      const body = doc.createElement("div");
      body.style.cssText = "margin-top:8px;display:flex;flex-direction:column;gap:6px;";
      const hint = doc.createElement("div");
      hint.textContent = "\u65B9\u6848\u4F1A\u8BB0\u4F4F\uFF1A\u5B57\u6BB5\u3001\u683C\u5F0F\u3001\u7C7B\u522B\u3001\u65F6\u95F4\u8303\u56F4\u3001\u662F\u5426\u8865\u6293\u8BE6\u60C5\u9875\u3001\u5217\u540D\u3002\u9ED8\u8BA4\u65B9\u6848\u4E0D\u4F1A\u88AB\u8986\u76D6\u3002";
      hint.style.cssText = "color:#888;line-height:1.5;";
      const input = doc.createElement("input");
      input.type = "text";
      input.maxLength = 40;
      input.placeholder = "\u65B9\u6848\u540D\uFF0C\u4F8B\u5982\uFF1A\u8F7B\u91CF\u5F52\u6863\uFF08\u53EA\u8981\u6807\u9898+\u8BC4\u5206\uFF0C\u51FA CSV\uFF09";
      input.style.cssText = "width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;";
      const actions = doc.createElement("div");
      actions.style.cssText = "display:flex;gap:8px;align-items:center;flex-wrap:wrap;";
      const saveBtn = doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.textContent = "\u4FDD\u5B58\u4E3A\u65B9\u6848";
      saveBtn.setAttribute("data-dbx-inline-save", "1");
      saveBtn.style.cssText = "padding:5px 12px;border:1px solid #1d7f4f;border-radius:4px;background:#f2f9f5;color:#1d7f4f;font-size:12px;cursor:pointer;";
      const status = doc.createElement("span");
      status.setAttribute("data-dbx-inline-save-status", "1");
      status.style.cssText = "font-size:12px;color:#888;";
      saveBtn.addEventListener("click", () => {
        const res = saveRun(typeof options.getRun === "function" ? options.getRun() : null, input.value);
        status.textContent = saveRunMessage(res);
        status.style.color = res && res.ok === false ? "#c0392b" : "#1d7f4f";
        if (res && res.ok !== false) {
          input.value = "";
          if (options.onSaved) options.onSaved(res);
        }
      });
      actions.appendChild(saveBtn);
      actions.appendChild(status);
      body.appendChild(hint);
      body.appendChild(input);
      body.appendChild(actions);
      container.appendChild(summary);
      container.appendChild(body);
      return { container, status, input, saveBtn };
    }
    function promptSaveAs(run2, onDone) {
      const input = doc.createElement("input");
      input.type = "text";
      input.maxLength = 40;
      input.placeholder = "\u4F8B\u5982\uFF1A\u8F7B\u91CF\u5F52\u6863\uFF08\u53EA\u8981\u6807\u9898+\u8BC4\u5206\uFF0C\u51FA CSV\uFF09";
      input.style.cssText = "width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;";
      const hint = doc.createElement("p");
      hint.style.cssText = "margin:0 0 8px 0;font-size:12px;color:#888;";
      hint.textContent = "\u65B9\u6848\u4F1A\u8BB0\u4F4F\uFF1A\u5B57\u6BB5\u3001\u683C\u5F0F\u3001\u7C7B\u522B\u3001\u65F6\u95F4\u8303\u56F4\u3001\u662F\u5426\u8865\u6293\u8BE6\u60C5\u9875\u3001\u5217\u540D\u3002\u9ED8\u8BA4\u65B9\u6848\u4E0D\u4F1A\u88AB\u8986\u76D6\u3002";
      openDialog(doc, {
        title: "\u628A\u8FD9\u6B21\u7684\u52FE\u9009\u5B58\u4E3A\u5BFC\u51FA\u65B9\u6848",
        description: "\u53D6\u6D88\u5219\u4EC0\u4E48\u90FD\u4E0D\u6539\u3002",
        contentNodes: [hint, input],
        backdrop: "none",
        actions: [
          { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
          { value: "ok", label: "\u4FDD\u5B58\u65B9\u6848", kind: "primary" }
        ],
        onClose: (reason, action) => {
          if (!action || action.value !== "ok") {
            if (onDone) onDone(null);
            return;
          }
          const res = saveRun(run2, input.value);
          if (!res || res.ok === false) {
            notice(saveRunMessage(res));
            if (onDone) onDone(null);
            return;
          }
          notice(saveRunMessage(res));
          if (onDone) onDone(res);
        }
      });
    }
    function openManager() {
      const list = doc.createElement("div");
      list.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:260px;overflow:auto;";
      const state = store.read();
      const render = () => {
        list.textContent = "";
        for (const profile of store.list()) {
          const row = doc.createElement("div");
          row.style.cssText = "display:flex;gap:6px;align-items:center;border:1px solid #eee;border-radius:5px;padding:6px 8px;";
          const radio = doc.createElement("input");
          radio.type = "radio";
          radio.name = "douban-media-export-profile-pick";
          radio.checked = profile.id === state.activeId;
          radio.addEventListener("change", () => {
            store.setActive(profile.id);
            state.activeId = profile.id;
            changed();
            notice(`\u5DF2\u5207\u6362\u5230\u65B9\u6848\u300C${profile.name}\u300D`);
          });
          const text = doc.createElement("div");
          text.style.cssText = "flex:1;min-width:0;";
          const name = doc.createElement("div");
          name.style.cssText = "font-weight:600;font-size:13px;";
          name.textContent = profile.id === DEFAULT_PROFILE_ID ? `${profile.name}\uFF08\u5185\u7F6E\uFF09` : profile.name;
          const desc = doc.createElement("div");
          desc.style.cssText = "font-size:12px;color:#888;";
          desc.textContent = describeProfile(profile, ctx());
          text.appendChild(name);
          text.appendChild(desc);
          row.appendChild(radio);
          row.appendChild(text);
          if (profile.id !== DEFAULT_PROFILE_ID) {
            row.appendChild(makeButton("\u6539\u540D", () => {
              promptText("\u65B9\u6848\u6539\u540D", profile.name, (value) => store.rename(profile.id, value)).then((res) => {
                if (res && res.ok && res.name) notice(`\u5DF2\u6539\u540D\u4E3A\u300C${res.name}\u300D`);
                changed();
              });
            }));
            row.appendChild(makeButton("\u590D\u5236", () => {
              store.duplicate(profile.id);
              changed();
              notice("\u5DF2\u590D\u5236\u4E00\u4EFD\u65B9\u6848");
            }));
            row.appendChild(makeButton("\u5220\u9664", () => {
              openDialog(doc, {
                title: `\u5220\u9664\u65B9\u6848\u300C${profile.name}\u300D\uFF1F`,
                description: "\u53EA\u5220\u8FD9\u5957\u914D\u7F6E\uFF0C\u4E0D\u5F71\u54CD\u5DF2\u5BFC\u51FA\u7684\u6587\u4EF6\u3002\u82E5\u5B83\u6B63\u5728\u88AB\u4F7F\u7528\uFF0C\u4F1A\u81EA\u52A8\u5207\u56DE\u9ED8\u8BA4\u65B9\u6848\u3002",
                contentNodes: [],
                backdrop: "none",
                actions: [
                  { value: "cancel", label: "\u4FDD\u7559", kind: "secondary" },
                  { value: "ok", label: "\u5220\u9664", kind: "primary" }
                ],
                onClose: (reason, action) => {
                  if (!action || action.value !== "ok") return;
                  const res = store.remove(profile.id);
                  if (!res || res.ok === false) {
                    notice(res && res.reason === "builtin" ? "\u5185\u7F6E\u9ED8\u8BA4\u65B9\u6848\u4E0D\u53EF\u5220\u9664\u3002" : "\u5220\u9664\u5931\u8D25\u3002");
                    return;
                  }
                  changed();
                  notice(`\u5DF2\u5220\u9664\u65B9\u6848\u300C${profile.name}\u300D`);
                }
              });
            }, { color: "#c0392b" }));
          }
          list.appendChild(row);
        }
        const issues = issueText(state.issues);
        if (issues.length) {
          const warn = doc.createElement("div");
          warn.style.cssText = "color:#c0392b;font-size:12px;margin-top:6px;";
          warn.textContent = issues.join(" ");
          list.appendChild(warn);
        }
      };
      render();
      const buttons = doc.createElement("div");
      buttons.style.cssText = "display:flex;gap:6px;flex-wrap:wrap;margin-top:8px;";
      buttons.appendChild(makeButton("\u5BFC\u51FA\u4E3A JSON \u6587\u4EF6", () => {
        if (!deps.downloadText) {
          notice("\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u4E0B\u8F7D\uFF0C\u8BF7\u76F4\u63A5\u590D\u5236\u4E0B\u9762\u7684\u6587\u672C\u3002");
          return;
        }
        deps.downloadText("douban-export-profiles.json", store.exportText(), "application/json;charset=utf-8;");
        notice("\u5DF2\u5BFC\u51FA\u65B9\u6848\u6587\u4EF6\uFF08\u4E0D\u542B\u5185\u7F6E\u9ED8\u8BA4\uFF09");
      }));
      buttons.appendChild(makeButton("\u4ECE JSON \u5BFC\u5165", () => {
        promptText("\u7C98\u8D34\u65B9\u6848 JSON", "", (value) => store.importProfiles(value, {
          allowedFieldIds: fieldIds(),
          allowedFormats: formatKeys(),
          allowedTasks: taskKeys()
        }), { multiline: true, okLabel: "\u5BFC\u5165" }).then((res) => {
          if (res && res.ok) {
            changed();
            notice(`\u5DF2\u5BFC\u5165 ${res.imported.length} \u5957\u65B9\u6848${res.issues && res.issues.length ? `\uFF08${res.issues.length} \u6761\u95EE\u9898\u5DF2\u5FFD\u7565\uFF09` : ""}`);
          } else {
            notice("\u8FD9\u4E9B\u5185\u5BB9\u91CC\u6CA1\u6709\u627E\u5230\u53EF\u7528\u7684\u65B9\u6848\u3002");
          }
        });
      }));
      buttons.appendChild(makeButton("\u6062\u590D\u4E3A\u53EA\u6709\u9ED8\u8BA4\u65B9\u6848", () => {
        openDialog(doc, {
          title: "\u6E05\u6389\u6240\u6709\u81EA\u5B9A\u4E49\u65B9\u6848\uFF1F",
          description: "\u5185\u7F6E\u9ED8\u8BA4\u65B9\u6848\u4F1A\u4FDD\u7559\u3002\u5DF2\u5BFC\u51FA\u7684\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\u3002",
          contentNodes: [],
          backdrop: "none",
          actions: [
            { value: "cancel", label: "\u4FDD\u7559", kind: "secondary" },
            { value: "ok", label: "\u6E05\u6389", kind: "primary" }
          ],
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") return;
            store.reset();
            changed();
            notice("\u5DF2\u6062\u590D\u5230\u53EA\u6709\u5185\u7F6E\u9ED8\u8BA4\u65B9\u6848");
          }
        });
      }, { color: "#c0392b" }));
      openDialog(doc, {
        title: "\u5BFC\u51FA\u65B9\u6848\u7BA1\u7406",
        description: "\u70B9\u5355\u9009\u6309\u94AE\u5207\u6362\u6B63\u5728\u4F7F\u7528\u7684\u65B9\u6848\u3002\u9ED8\u8BA4\u65B9\u6848\u4E0D\u53EF\u5220\u9664\uFF0C\u968F\u65F6\u53EF\u4EE5\u5207\u56DE\u53BB\u3002",
        contentNodes: [list, buttons],
        backdrop: "close",
        actions: [{ value: "close", label: "\u5B8C\u6210", kind: "primary" }],
        onClose: () => changed()
      });
    }
    function openLabels() {
      const active = store.active();
      const current = active.columnLabels || {};
      const rows = [];
      const wrap = doc.createElement("div");
      wrap.style.cssText = "display:flex;flex-direction:column;gap:4px;max-height:280px;overflow:auto;";
      const hint = doc.createElement("p");
      hint.style.cssText = "margin:0 0 8px 0;font-size:12px;color:#888;";
      hint.textContent = "\u7559\u7A7A = \u7528\u539F\u540D\u3002\u6539\u7684\u53EA\u662F\u8868\u5934\u6587\u5B57\uFF0C\u6570\u636E\u672C\u8EAB\u4E0D\u53D8\uFF1B\u4E24\u4E2A\u5B57\u6BB5\u6539\u6210\u540C\u4E00\u4E2A\u540D\u5B57\u65F6\u4F1A\u81EA\u52A8\u52A0\u5E8F\u53F7\u3002";
      for (const option of fields()) {
        const row = doc.createElement("div");
        row.style.cssText = "display:flex;gap:6px;align-items:center;font-size:12px;";
        const name = doc.createElement("span");
        name.style.cssText = "flex:1;min-width:0;color:#666;";
        name.textContent = option.label;
        const input = doc.createElement("input");
        input.type = "text";
        input.maxLength = 60;
        input.value = current[option.key] || "";
        input.style.cssText = "width:140px;padding:3px 6px;border:1px solid #ddd;border-radius:4px;font-size:12px;";
        row.appendChild(name);
        row.appendChild(input);
        wrap.appendChild(row);
        rows.push({ key: option.key, input });
      }
      openDialog(doc, {
        title: `\u81EA\u5B9A\u4E49\u5217\u540D\uFF08\u5F53\u524D\u65B9\u6848\uFF1A${active.name}\uFF09`,
        description: "\u9ED8\u8BA4\u65B9\u6848\u7684\u5217\u540D\u4F1A\u88AB\u4FDD\u7559\uFF1B\u6539\u52A8\u53EA\u5B58\u8FDB\u4F60\u9009\u4E2D\u7684\u8FD9\u5957\u65B9\u6848\u3002",
        contentNodes: [hint, wrap],
        backdrop: "none",
        actions: [
          { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
          { value: "clear", label: "\u5168\u90E8\u6E05\u7A7A", kind: "secondary" },
          { value: "ok", label: "\u4FDD\u5B58", kind: "primary" }
        ],
        onClose: (reason, action) => {
          if (!action) return;
          if (action.value === "clear") {
            store.save({ ...active, id: active.id, columnLabels: null }, { allowedFieldIds: fieldIds() });
            notice("\u5DF2\u6E05\u7A7A\u8BE5\u65B9\u6848\u7684\u81EA\u5B9A\u4E49\u5217\u540D");
            changed();
            return;
          }
          if (action.value !== "ok") return;
          const labels = {};
          for (const row of rows) {
            const value = String(row.input.value || "").trim();
            if (value) labels[row.key] = value;
          }
          const res = store.save({ ...active, id: active.id, columnLabels: labels }, { allowedFieldIds: fieldIds() });
          if (!res || res.ok === false) {
            notice(res && res.reason === "builtin" ? "\u5185\u7F6E\u9ED8\u8BA4\u65B9\u6848\u4E0D\u53EF\u4FEE\u6539\uFF0C\u8BF7\u5148\u300C\u5B58\u4E3A\u65B9\u6848\u300D\u505A\u4E00\u4E2A\u81EA\u5DF1\u7684\u3002" : "\u5217\u540D\u4FDD\u5B58\u5931\u8D25\u3002");
            return;
          }
          notice("\u5217\u540D\u5DF2\u4FDD\u5B58");
          changed();
        }
      });
    }
    function promptText(title, initial, onSubmit, opts = {}) {
      return new Promise((resolve) => {
        const input = doc.createElement(opts.multiline ? "textarea" : "input");
        if (!opts.multiline) input.type = "text";
        input.maxLength = opts.multiline ? 2e5 : 60;
        input.value = initial || "";
        input.style.cssText = "width:100%;box-sizing:border-box;padding:6px 8px;border:1px solid #ddd;border-radius:4px;font-size:13px;" + (opts.multiline ? "min-height:120px;font-family:monospace;" : "");
        openDialog(doc, {
          title,
          description: opts.description || "",
          contentNodes: [input],
          backdrop: "none",
          actions: [
            { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
            { value: "ok", label: opts.okLabel || "\u786E\u5B9A", kind: "primary" }
          ],
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const result = onSubmit(String(input.value || ""));
            resolve(result && result.ok !== void 0 ? result : { ok: true, name: result && result.name });
          }
        });
      });
    }
    return {
      renderBar,
      openManager,
      openLabels,
      promptSaveAs,
      saveRun,
      saveRunMessage,
      createInlineSaveRow,
      activePlan,
      summaryText,
      /** 导出层用：把方案变成 {fields, formats, tasks, time, enrich, columnLabels, notes} */
      planForRun: () => activePlan().plan
    };
  }

  // src/diagnostic-privacy.mjs
  var PERSONAL_BODY_MARKERS = [
    'id="link-report"',
    'class="note"',
    'property="og:description"',
    'class="user-react"',
    'id="content-note"',
    'class="status-content"'
  ];
  function redactSensitive(html, options = {}) {
    const now = options.now || /* @__PURE__ */ new Date();
    let text = String(html === void 0 || html === null ? "" : html);
    const redactions = [];
    const bump = (type, count) => {
      if (count > 0) redactions.push({ type, count });
    };
    const replaceAll = (re, build, type) => {
      let count = 0;
      text = text.replace(re, (match, ...rest) => {
        count += 1;
        return build(match, rest);
      });
      bump(type, count);
    };
    replaceAll(
      /\bdbcl2\s*=\s*"?[^"<>\r\n]{4,}"?/gi,
      () => "dbcl2=[\u5DF2\u79FB\u9664]",
      "cookie"
    );
    replaceAll(/\bbid\s*=\s*"?[A-Za-z0-9+/=_-]{8,}"?/gi, () => "bid=[\u5DF2\u79FB\u9664]", "cookie");
    replaceAll(/\bck\s*=\s*"?[A-Za-z0-9+/=_-]{6,}"?/gi, () => "ck=[\u5DF2\u79FB\u9664]", "cookie");
    replaceAll(/\bll\s*=\s*"?%22\d{4,6}%22"?/gi, () => "ll=[\u5DF2\u79FB\u9664]", "cookie");
    replaceAll(
      /\b(cookie|set-cookie|authorization|proxy-authorization|x-api-key|x-xsrf-token|csrf[-_]?token)\s*[:=]\s*[^\r\n<]{4,}/gi,
      (match, name) => `${String(name)}=[\u5DF2\u79FB\u9664]`,
      "credential"
    );
    replaceAll(/\bbearer\s+[A-Za-z0-9._-]{16,}/gi, () => "Bearer [\u5DF2\u79FB\u9664]", "credential");
    replaceAll(/1[3-9]\d{9}/g, () => "[\u5DF2\u8131\u654F:\u624B\u673A\u53F7]", "phone");
    replaceAll(/[\w.%+-]+@[\w.-]+\.[A-Za-z]{2,}/g, () => "[\u5DF2\u8131\u654F:\u90AE\u7BB1]", "email");
    replaceAll(
      /<span[^>]*class="allstar\d\d"[^>]*title="[^"]*我[^"]*"[^>]*>[\s\S]{0,80}?<\/span>/gi,
      () => '<span class="allstar">[\u5DF2\u8131\u654F:\u6211\u7684\u661F\u7EA7]</span>',
      "my-rating-stars"
    );
    replaceAll(/(?:我的评分|我打过|我的标记)\s*[:：]?\s*[0-9.]{1,4}/g, () => "\u6211\u7684\u8BC4\u5206:[\u5DF2\u8131\u654F]", "my-rating");
    replaceAll(/<div[^>]*class="short_comment"[^>]*>[\s\S]{0,600}?<\/div>/gi, () => '<div class="short_comment">[\u5DF2\u8131\u654F:\u6211\u7684\u77ED\u8BC4]</div>', "my-comment");
    replaceAll(
      /douban_media_export_state:[^\s"',;)<>]+/g,
      (match) => `[\u5DF2\u8131\u654F:\u5B58\u6863\u952E ${hashKey(match.slice("douban_media_export_state:".length))}]`,
      "state-key"
    );
    return { text, redactions, collectedAt: now.toISOString() };
  }
  function hashKey(value) {
    const text = String(value || "");
    let h = 5381;
    for (let i = 0; i < text.length; i += 1) h = (h << 5) + h + text.charCodeAt(i) >>> 0;
    return h.toString(36);
  }
  function looksLikePersonalBodyPage(html) {
    const text = String(html || "");
    return PERSONAL_BODY_MARKERS.some((marker) => text.includes(marker));
  }
  function stripPersonalBodies(html) {
    let text = String(html || "");
    const before = text.length;
    text = text.replace(/<div[^>]+id="link-report"[\s\S]*?<\/div>\s*(?=<)/gi, '<div id="link-report">[\u65E5\u8BB0\u6B63\u6587\u5DF2\u6309\u9690\u79C1\u8BBE\u7F6E\u79FB\u9664]</div>').replace(/<div[^>]+class="status-content"[\s\S]*?<\/div>/gi, '<div class="status-content">[\u5E7F\u64AD\u6B63\u6587\u5DF2\u6309\u9690\u79C1\u8BBE\u7F6E\u79FB\u9664]</div>').replace(/<meta[^>]+property="og:description"[^>]*>/gi, '<meta property="og:description" content="[\u6B63\u6587\u6458\u8981\u5DF2\u6309\u9690\u79C1\u8BBE\u7F6E\u79FB\u9664]"/>');
    return { text, removed: text.length !== before };
  }
  function buildDiagnosticDisclosure(input = {}) {
    const samples = input.samples || [];
    const lines = [];
    lines.push("\u8C46\u74E3\u5BFC\u51FA\u5DE5\u5177 \xB7 \u8BCA\u65AD\u5305");
    lines.push("");
    lines.push(`\u7248\u672C\uFF1A${input.version || ""}`);
    lines.push(`\u751F\u6210\u65F6\u95F4\uFF1A${input.collectedAt || ""}`);
    lines.push(`\u5F53\u524D\u9875\u9762\uFF1A${input.pageUrl || ""}`);
    lines.push(`\u6D4F\u89C8\u5668\uFF1A${input.userAgent || ""}`);
    lines.push("");
    lines.push("\u8FD9\u4E2A\u5305\u662F\u7528\u6765\u5B9A\u4F4D\u300C\u67D0\u4E00\u5217\u6293\u4E0D\u5230\u300D\u7684\u3002");
    lines.push("");
    lines.push("\u5305\u5185\u5185\u5BB9\uFF1A");
    lines.push("\xB7 README.txt         \u2014\u2014 \u672C\u8BF4\u660E");
    lines.push("\xB7 summary.json       \u2014\u2014 \u6837\u672C\u6E05\u5355\u3001\u672C\u5730\u5B58\u6863\u6982\u51B5\uFF08\u53EA\u6709\u6761\u6570\u4E0E\u4F53\u79EF\uFF0C\u4E0D\u542B\u6761\u76EE\u5185\u5BB9\uFF09");
    lines.push("\xB7 this-page.html     \u2014\u2014 \u70B9\u6309\u94AE\u65F6\u6240\u5728\u9875\u9762\u7684 HTML\uFF08\u5DF2\u6309\u4E0B\u8FF0\u89C4\u5219\u8131\u654F\uFF09");
    lines.push("\xB7 samples/NN-*.html  \u2014\u2014 \u672C\u8F6E\u6293\u53D6\u62FF\u5230\u7684\u5217\u8868\u9875/\u8BE6\u60C5\u9875 HTML\uFF08\u5DF2\u8131\u654F\uFF09");
    lines.push("");
    lines.push("\u9690\u79C1\u5904\u7406\uFF08\u6BCF\u6B21\u751F\u6210\u90FD\u505A\u4E86\uFF0C\u4E0D\u9700\u8981\u4F60\u786E\u8BA4\uFF09\uFF1A");
    lines.push("\xB7 \u4E0D\u542B Cookie\u3001dbcl2\u3001bid\u3001ck\u3001Authorization \u7B49\u4EFB\u4F55\u767B\u5F55\u51ED\u636E \u2014\u2014 \u811A\u672C\u672C\u8EAB\u4E5F\u4E0D\u628A\u8FD9\u4E9B\u5199\u8FDB\u5305\uFF1B");
    lines.push(`\xB7 \u9875\u9762 HTML \u91CC\u7684\u624B\u673A\u53F7/\u90AE\u7BB1\u5DF2\u66FF\u6362\u4E3A\u5360\u4F4D\u7B26\uFF1B\u4E2A\u4EBA\u8BC4\u5206\u4E0E\u77ED\u8BC4\u6807\u8BB0\u4E3A [\u5DF2\u8131\u654F:\u2026]\uFF1B`);
    lines.push("\xB7 \u5B58\u6863\u952E\uFF08\u542B\u8C46\u74E3\u7528\u6237\u540D\uFF09\u66FF\u6362\u4E3A\u77ED\u6307\u7EB9\u3002");
    lines.push("");
    if (input.includePersonalBodies) {
      lines.push("\u26A0 \u4F60\u52FE\u9009\u4E86\u300C\u5305\u542B\u65E5\u8BB0/\u5E7F\u64AD\u6B63\u6587\u300D\uFF1A\u6837\u672C\u91CC\u7684\u65E5\u8BB0\u4E0E\u5E7F\u64AD\u6B63\u6587**\u539F\u6837\u4FDD\u7559**\u3002");
      lines.push("  \u8FD9\u4E9B\u662F\u4F60\u7684\u4E2A\u4EBA\u521B\u4F5C\uFF0C\u53D1\u7ED9\u522B\u4EBA\u524D\u8BF7\u81EA\u5DF1\u786E\u8BA4\u53EF\u4EE5\u5171\u4EAB\u3002");
    } else {
      lines.push("\xB7 \u65E5\u8BB0\u4E0E\u5E7F\u64AD\u7684\u6B63\u6587\u5DF2\u4ECE\u6837\u672C\u4E2D\u79FB\u9664\uFF08\u9ED8\u8BA4\uFF09\u3002\u8981\u4FDD\u7559\u8BF7\u5728\u751F\u6210\u5BF9\u8BDD\u6846\u91CC\u52FE\u9009\u3002");
    }
    lines.push("");
    lines.push(`\u6837\u672C\u6570\u91CF\uFF1A${samples.length} \u4EFD\uFF08\u4E0A\u9650 ${input.sampleLimit} \u4EFD\uFF0C\u5355\u4EFD\u4E0A\u9650 ${input.sampleByteLimit} \u5B57\u7B26\uFF0C\u8D85\u51FA\u5373\u622A\u65AD\u5E76\u5728 summary.json \u6807 truncated\uFF09\u3002`);
    lines.push("\u9664\u4E0A\u8FF0\u5185\u5BB9\u5916\uFF0C\u5305\u91CC\u6CA1\u6709\u522B\u7684\u6587\u4EF6\uFF1B\u811A\u672C\u6CA1\u6709\u628A\u4EFB\u4F55\u4E1C\u897F\u4E0A\u4F20\u5230\u4EFB\u4F55\u5730\u65B9\u3002");
    return `${lines.join("\n")}
`;
  }
  function buildPrivacyStamp({ redactions = [], includePersonalBodies = false, samples = [], limits = {} }) {
    const total = {};
    for (const r of redactions) total[r.type] = (total[r.type] || 0) + r.count;
    return {
      version: 1,
      userTriggered: true,
      credentialsIncluded: false,
      personalBodiesIncluded: Boolean(includePersonalBodies),
      redactedTypes: total,
      sampleCount: samples.length,
      sampleCountLimit: Number(limits.count) || 0,
      sampleByteLimit: Number(limits.bytes) || 0,
      truncatedSamples: samples.filter((s) => s && s.truncated).length,
      archiveContents: "counts only\uFF08\u6761\u6570/\u4F53\u79EF/\u635F\u574F\u6570\uFF09\uFF0C\u4E0D\u542B\u6761\u76EE\u5B57\u6BB5"
    };
  }

  // src/notion-schema.mjs
  var KNOWN_IDS = new Set([
    ...FIELD_SCHEMA,
    ...NOTE_FIELD_SCHEMA,
    ...BROADCAST_FIELD_SCHEMA
  ].map((f) => f.id));
  var TECHNICAL_FIELD_IDS = ["subjectId", "fetchStatus", "fetchError", "encodingStatus", "rawInfo"];
  var DIARY_BANNED_FIELD_IDS = [
    "creators",
    "author",
    "countryOrRegion",
    "doubanRating",
    "myRating",
    "identifier",
    "publisherOrStudio",
    "price",
    "year",
    "genre",
    "dateText",
    "cover",
    "mediaType",
    "status",
    // 第 9 轮新拆出的角色/版本字段同样是"媒体的"，日记库里一概不许出现
    "director",
    "writers",
    "casts",
    "imdb",
    "binding",
    "pages",
    "series",
    "edition",
    "medium",
    "discCount"
  ];
  var NOTION_SCHEMAS = {
    book: {
      database: "\u8C46\u74E3\u4E66\u7C4D",
      primaryKey: "subjectId",
      views: [
        { name: "\u5168\u90E8\u4E66\u7C4D", type: "table", fields: ["title", "status", "myRating", "doubanRating", "author", "pubYear", "publisher"], sorts: [{ field: "markedAt", direction: "desc" }] },
        { name: "\u5C01\u9762\u5899", type: "gallery", cover: "cover", fields: ["title", "author", "myRating", "status"] },
        { name: "\u60F3\u8BFB", type: "table", filter: { field: "status", equals: "\u60F3\u8BFB" }, fields: ["title", "author", "doubanRating", "link"] },
        { name: "\u5728\u8BFB", type: "table", filter: { field: "status", equals: "\u5728\u8BFB" }, fields: ["title", "author", "myRating", "markedAt", "link"] },
        { name: "\u540C\u6B65\u6392\u9519\uFF08\u6280\u672F\uFF09", type: "table", technical: true, fields: ["subjectId", "fetchStatus", "fetchError", "encodingStatus", "markedAt"] }
      ],
      fields: [
        { name: "\u6807\u9898", id: "title", required: true },
        { name: "\u9605\u8BFB\u72B6\u6001", id: "status", required: true },
        { name: "\u4F5C\u8005", id: "creators" },
        { name: "\u8C46\u74E3\u8BC4\u5206", id: "doubanRating", type: "number" },
        { name: "\u6211\u7684\u8BC4\u5206", id: "myRating", type: "number" },
        { name: "\u51FA\u7248\u793E", id: "publisherOrStudio" },
        { name: "\u51FA\u7248\u65E5\u671F", id: "dateText" },
        { name: "\u51FA\u7248\u5E74\u4EFD", id: "year", type: "number" },
        { name: "ISBN", id: "identifier" },
        { name: "\u539F\u4F5C\u540D", id: "originalTitle" },
        { name: "\u88C5\u5E27", id: "binding" },
        { name: "\u9875\u6570", id: "pages" },
        { name: "\u4E1B\u4E66", id: "series" },
        { name: "\u5185\u5BB9\u7B80\u4ECB", id: "summary" },
        { name: "\u5C01\u9762", id: "cover", type: "url" },
        { name: "\u8C46\u74E3\u94FE\u63A5", id: "link", type: "url", required: true },
        { name: "\u6211\u7684\u7B80\u8BC4", id: "comment" },
        { name: "\u6807\u8BB0\u65E5\u671F", id: "markedAt", type: "date" },
        // 真实存在但本轮没做：书页有 `summary-rating`（评分人数），解析器还没接。
        { name: "\u8BC4\u5206\u4EBA\u6570", id: "ratingCount", available: false, reason: "\u4E66\u9875\u6709\u8BC4\u5206\u4EBA\u6570\uFF0C\u4F46\u89E3\u6790\u5668\u672C\u8F6E\u672A\u63A5\u5165\uFF1B\u4E0D\u7528\u4F30\u7B97\u503C\u4EE3\u66FF" }
      ]
    },
    movie: {
      database: "\u8C46\u74E3\u5F71\u89C6",
      primaryKey: "subjectId",
      views: [
        { name: "\u5168\u90E8\u5F71\u89C6", type: "table", fields: ["title", "status", "myRating", "doubanRating", "director", "casts", "year", "genre"], sorts: [{ field: "markedAt", direction: "desc" }] },
        { name: "\u6D77\u62A5\u5899", type: "gallery", cover: "cover", fields: ["title", "director", "myRating", "status"] },
        { name: "\u60F3\u770B", type: "table", filter: { field: "status", equals: "\u60F3\u770B" }, fields: ["title", "director", "doubanRating", "link"] },
        { name: "\u5728\u770B", type: "table", filter: { field: "status", equals: "\u5728\u770B" }, fields: ["title", "director", "myRating", "markedAt", "link"] },
        { name: "\u540C\u6B65\u6392\u9519\uFF08\u6280\u672F\uFF09", type: "table", technical: true, fields: ["subjectId", "fetchStatus", "fetchError", "encodingStatus", "markedAt"] }
      ],
      fields: [
        { name: "\u6807\u9898", id: "title", required: true },
        { name: "\u89C2\u770B\u72B6\u6001", id: "status", required: true },
        // 导演/编剧/主演：解析器目前只给出笼统的"创作者"，拆三个角色要等真实页面样本确认选择器
        // 第 9 轮：三个角色各自取 #info 里独立的 `<span class="pl">`，
        // 不再把导演塞进「创作者」让"编剧=导演、主演=空"。
        { name: "\u5BFC\u6F14", id: "director", role: "director" },
        { name: "\u7F16\u5267", id: "writers", role: "writer" },
        { name: "\u4E3B\u6F14", id: "casts", role: "cast" },
        { name: "\u8C46\u74E3\u8BC4\u5206", id: "doubanRating", type: "number" },
        { name: "\u6211\u7684\u8BC4\u5206", id: "myRating", type: "number" },
        { name: "\u4E0A\u6620\u65E5\u671F", id: "dateText" },
        { name: "\u5E74\u4EFD", id: "year", type: "number" },
        { name: "\u5236\u7247\u56FD\u5BB6/\u5730\u533A", id: "countryOrRegion" },
        { name: "\u7C7B\u578B", id: "genre" },
        { name: "\u8BED\u8A00", id: "language" },
        { name: "IMDb", id: "imdb" },
        { name: "\u5185\u5BB9\u7B80\u4ECB", id: "summary" },
        { name: "\u6D77\u62A5", id: "cover", type: "url" },
        { name: "\u8C46\u74E3\u94FE\u63A5", id: "link", type: "url", required: true },
        { name: "\u6211\u7684\u7B80\u8BC4", id: "comment" },
        { name: "\u6807\u8BB0\u65E5\u671F", id: "markedAt", type: "date" },
        { name: "\u83B7\u5956\u8BB0\u5F55", id: "awards", available: false, reason: "\u5728 /movie/xxx/awards \u5B50\u9875\uFF0C\u9700\u8981\u53E6\u4E00\u6B21\u8BF7\u6C42\u4E0E\u65B0\u7684\u89E3\u6790\u5206\u652F" }
      ]
    },
    music: {
      database: "\u8C46\u74E3\u97F3\u4E50",
      primaryKey: "subjectId",
      views: [
        { name: "\u5168\u90E8\u97F3\u4E50", type: "table", fields: ["title", "status", "myRating", "doubanRating", "artist", "publishDate", "genre"], sorts: [{ field: "markedAt", direction: "desc" }] },
        { name: "\u5C01\u9762\u5899", type: "gallery", cover: "cover", fields: ["title", "artist", "myRating", "status"] },
        { name: "\u60F3\u542C", type: "table", filter: { field: "status", equals: "\u60F3\u542C" }, fields: ["title", "artist", "doubanRating", "link"] },
        { name: "\u5728\u542C", type: "table", filter: { field: "status", equals: "\u5728\u542C" }, fields: ["title", "artist", "myRating", "markedAt", "link"] },
        { name: "\u540C\u6B65\u6392\u9519\uFF08\u6280\u672F\uFF09", type: "table", technical: true, fields: ["subjectId", "fetchStatus", "fetchError", "encodingStatus", "markedAt"] }
      ],
      fields: [
        { name: "\u4E13\u8F91\u540D\u79F0", id: "title", required: true },
        { name: "\u6536\u542C\u72B6\u6001", id: "status", required: true },
        { name: "\u827A\u672F\u5BB6/\u8868\u6F14\u8005", id: "creators" },
        { name: "\u8C46\u74E3\u8BC4\u5206", id: "doubanRating", type: "number" },
        { name: "\u6211\u7684\u8BC4\u5206", id: "myRating", type: "number" },
        { name: "\u5531\u7247\u5382\u724C", id: "publisherOrStudio" },
        { name: "\u53D1\u884C\u65E5\u671F", id: "dateText" },
        { name: "\u53D1\u884C\u5E74\u4EFD", id: "year", type: "number" },
        { name: "\u5531\u7247\u56FD\u5BB6/\u5730\u533A", id: "countryOrRegion" },
        { name: "\u6D41\u6D3E", id: "genre" },
        { name: "\u4ECB\u8D28", id: "medium" },
        { name: "\u5531\u7247\u6570", id: "discCount" },
        { name: "\u6761\u5F62\u7801", id: "identifier" },
        { name: "\u66F2\u76EE\u5217\u8868", id: "tracklist", available: false, reason: '\u9700\u8981"\u6BCF\u9996\u6B4C\u4E00\u884C"\u7684\u6570\u636E\u6A21\u578B\uFF0C\u672C\u8F6E\u672A\u5B9E\u73B0\uFF0C\u5148\u4E0D\u62FF\u534A\u622A\u5B57\u7B26\u4E32\u51D1\u4E00\u5217' },
        { name: "\u4E13\u8F91\u7B80\u4ECB", id: "summary" },
        { name: "\u5C01\u9762", id: "cover", type: "url" },
        { name: "\u8C46\u74E3\u94FE\u63A5", id: "link", type: "url", required: true },
        { name: "\u6211\u7684\u7B80\u8BC4", id: "comment" },
        { name: "\u6807\u8BB0\u65E5\u671F", id: "markedAt", type: "date" }
      ]
    },
    note: {
      database: "\u8C46\u74E3\u65E5\u8BB0",
      primaryKey: "subjectId",
      views: [
        { name: "\u5168\u90E8\u65E5\u8BB0", type: "table", fields: ["title", "publishedAt", "tags"], sorts: [{ field: "publishedAt", direction: "desc" }] },
        { name: "\u6309\u6807\u7B7E", type: "table", group: "tags", fields: ["title", "publishedAt"] },
        { name: "\u540C\u6B65\u6392\u9519\uFF08\u6280\u672F\uFF09", type: "table", technical: true, fields: ["subjectId", "fetchStatus", "fetchError", "exportTime"] }
      ],
      fields: [
        { name: "\u6807\u9898", id: "title", required: true },
        // 正文走 Notion 页面内容块（buildNotionBlocks），不用页面属性：
        // 属性有长度上限，长日记会被静默截断——任务书 §三 明确禁止。
        { name: "\u6B63\u6587", id: "bodyMarkdown", asPageContent: true, required: true },
        { name: "\u53D1\u5E03\u65F6\u95F4", id: "publishedAt", type: "date", required: true, isOriginalPublishTime: true },
        { name: "\u8C46\u74E3\u539F\u6587\u94FE\u63A5", id: "link", type: "url", required: true },
        { name: "\u6807\u7B7E", id: "tags" },
        { name: "\u56FE\u7247\u94FE\u63A5", id: "images" },
        { name: "\u89C6\u9891\u94FE\u63A5", id: "videos" },
        { name: "\u5173\u8054\u6761\u76EE", id: "embeddedLinks" }
      ]
    },
    broadcast: {
      database: "\u8C46\u74E3\u5E7F\u64AD",
      primaryKey: "broadcastId",
      views: [
        { name: "\u5168\u90E8\u5E7F\u64AD", type: "table", fields: ["activityLabel", "publishedAt", "bodyMarkdown"], sorts: [{ field: "publishedAt", direction: "desc" }] },
        { name: "\u5E26\u5173\u8054\u6761\u76EE\u7684", type: "table", filter: { field: "subjectRef", notEmpty: true }, fields: ["activityLabel", "subjectRef", "publishedAt"] },
        { name: "\u540C\u6B65\u6392\u9519\uFF08\u6280\u672F\uFF09", type: "table", technical: true, fields: ["broadcastId", "fetchStatus", "fetchError"] }
      ],
      fields: [
        { name: "\u52A8\u6001\u7C7B\u578B", id: "activityLabel", required: true },
        { name: "\u5E7F\u64AD\u65F6\u95F4", id: "publishedAt", type: "date", required: true, isOriginalPublishTime: true },
        { name: "\u5185\u5BB9", id: "bodyMarkdown", asPageContent: true },
        { name: "\u8F6C\u64AD\u6765\u6E90", id: "repost" },
        { name: "\u5173\u8054\u6761\u76EE", id: "subjectRef" },
        { name: "\u56FE\u7247\u94FE\u63A5", id: "images" },
        { name: "\u89C6\u9891\u94FE\u63A5", id: "videos" },
        { name: "\u5185\u5D4C\u94FE\u63A5", id: "embeddedLinks" },
        { name: "\u53EF\u89C1\u8303\u56F4", id: "visibility" },
        { name: "\u5E7F\u64AD\u94FE\u63A5", id: "link", type: "url", required: true }
      ]
    }
  };
  var TECHNICAL_NAMES = {
    subjectId: "\u6761\u76EEID",
    broadcastId: "\u5E7F\u64ADID",
    fetchStatus: "\u6293\u53D6\u72B6\u6001",
    fetchError: "\u6293\u53D6\u9519\u8BEF",
    encodingStatus: "\u7F16\u7801\u72B6\u6001",
    rawInfo: "\u539F\u59CB\u4FE1\u606F",
    exportTime: "\u5BFC\u51FA\u65F6\u95F4"
  };
  var LEGACY_HEADER_MAP = Object.fromEntries(
    FIELD_SCHEMA.filter((f) => f.notionKey).map((f) => [f.notionKey, f.id])
  );
  var STATUS_VOCABULARY = Object.freeze({
    book: Object.freeze(statusLabelsOf("book")),
    movie: Object.freeze(statusLabelsOf("movie")),
    music: Object.freeze(statusLabelsOf("music"))
  });
  function notionSchemaOf(media) {
    const schema = NOTION_SCHEMAS[String(media || "").toLowerCase()];
    if (!schema) return null;
    return {
      ...schema,
      exportable: schema.fields.filter((f) => f.available !== false),
      planned: schema.fields.filter((f) => f.available === false)
    };
  }
  function technicalFieldsOf(media) {
    const schema = notionSchemaOf(media);
    if (!schema) return [];
    return [...TECHNICAL_FIELD_IDS, ...media === "broadcast" ? ["broadcastId"] : [], "exportTime"].map((id) => ({ id, name: TECHNICAL_NAMES[id] || id }));
  }
  function buildNotionMigrationPlan(medias = Object.keys(NOTION_SCHEMAS)) {
    const lines = [];
    lines.push("# Notion \u6570\u636E\u5E93\u8FC1\u79FB\u8BA1\u5212\uFF08\u6309\u5A92\u4F53\u5206\u5E93\uFF09");
    lines.push("");
    lines.push("\u5E42\u7B49\u952E\uFF1A\u540C\u4E00\u6761\u8C46\u74E3\u6761\u76EE\u4EE5 `\u6761\u76EEID`\uFF08\u5E7F\u64AD\u7528 `\u5E7F\u64ADID`\uFF09\u552F\u4E00\uFF0C\u91CD\u590D\u5BFC\u5165\u53EA\u66F4\u65B0\u4E0D\u65B0\u5EFA\u3002");
    lines.push("\u4FDD\u62A4\u9879\uFF1A`\u6211\u7684\u8BC4\u5206`\u3001`\u6211\u7684\u7B80\u8BC4` \u7531\u7528\u6237\u5728 Notion \u4FA7\u6539\u52A8\u65F6\u4E0D\u8986\u76D6\uFF08\u5BFC\u51FA\u503C\u4EC5\u5728\u4E3A\u7A7A\u65F6\u5199\u5165\uFF09\u3002");
    lines.push("");
    for (const media of medias) {
      const schema = notionSchemaOf(media);
      if (!schema) continue;
      lines.push(`## ${schema.database}`);
      lines.push("");
      lines.push(`- \u552F\u4E00\u952E\uFF1A${schema.primaryKey} \u2192 ${TECHNICAL_NAMES[schema.primaryKey] || schema.primaryKey}`);
      lines.push(`- \u5C55\u793A\u5217\uFF08${schema.exportable.length}\uFF09\uFF1A${schema.exportable.map((f) => f.name).join("\u3001")}`);
      const hidden = technicalFieldsOf(media);
      lines.push(`- \u9ED8\u8BA4\u9690\u85CF\u7684\u6280\u672F\u5217\uFF1A${hidden.map((f) => f.name).join("\u3001")}`);
      if (schema.planned.length) {
        lines.push(`- \u8BA1\u5212\u4E2D\uFF08\u89E3\u6790\u5668\u5F53\u524D\u62FF\u4E0D\u5230\uFF0C**\u4E0D\u4F1A\u7528\u5360\u4F4D\u503C\u7CCA\u4E0A**\uFF09\uFF1A${schema.planned.map((f) => f.name).join("\u3001")}`);
      }
      if (media === "note") {
        lines.push(`- \u9ED1\u540D\u5355\u5DF2\u5254\u9664\uFF1A${DIARY_BANNED_FIELD_IDS.length} \u4E2A\u5A92\u4F53\u4E13\u5C5E\u5B57\u6BB5\u4E0D\u51FA\u73B0\u5728\u65E5\u8BB0\u5E93`);
        lines.push("- \u6B63\u6587\u4EE5\u9875\u9762\u5185\u5BB9\u5757\u5199\u5165\uFF08Notion \u9875\u9762\u5C5E\u6027\u6709\u957F\u5EA6\u4E0A\u9650\uFF0C\u957F\u65E5\u8BB0\u4F1A\u88AB\u9759\u9ED8\u622A\u65AD\uFF09");
      }
      lines.push("- \u89C6\u56FE\uFF1A" + schema.views.map((v) => `${v.name}(${v.type})`).join("\u3001"));
      lines.push("");
    }
    return lines.join("\n");
  }

  // src/notion-builder.mjs
  var NOTION_PAGE_BODY_SOFT_LIMIT = 9e4;
  var PAGE_DIRS = { note: "\u8C46\u74E3\u65E5\u8BB0", broadcast: "\u8C46\u74E3\u5E7F\u64AD" };
  var NOTION_CELL_SUMMARY_LIMIT = 1200;
  function summarizeForCell(body, col, item) {
    const text = collapseCellText(body);
    if (!text) return "";
    if (text.length <= NOTION_CELL_SUMMARY_LIMIT) return text;
    const pointer = col.pageDir ? `\uFF08\u5B8C\u6574${col.name.replace("\u6458\u8981", "")}\u89C1\u540C\u5305 ${col.pageDir}/${pageFileBase(item)}.md\uFF09` : "";
    return `${text.slice(0, NOTION_CELL_SUMMARY_LIMIT)}\u2026\u5DF2\u622A\u65AD${pointer}`;
  }
  var MEDIA_OF_GROUP = {
    book: "book",
    movie: "movie",
    music: "music",
    note: "note",
    broadcast: "broadcast"
  };
  function normalizeNotionValue(field, item) {
    let raw = getFieldValue(item, field.id);
    if (field.id === "year" && isEmptyValue(raw)) raw = item.dateText || "";
    if (field.id === "publishedAt" && isEmptyValue(raw)) raw = item.dateText || "";
    if (field.id === "fetchStatus") return fetchStatusLabel(raw);
    if (field.type === "number") return toNumberOrEmpty(raw);
    if (field.type === "date") return toIsoDateOrEmpty(raw || item.dateText);
    if (field.type === "url") return /^https?:\/\//i.test(String(raw || "").trim()) ? String(raw).trim() : "";
    const text = typeof raw === "string" ? raw : String(raw ?? "");
    if (field.asPageContent) return text;
    return collapseCellText(text);
  }
  function isEmptyValue(value) {
    return value === void 0 || value === null || String(value).trim() === "";
  }
  function toNumberOrEmpty(value) {
    const m = String(value ?? "").replace(/,/g, "").match(/-?\d+(?:\.\d+)?/);
    if (!m) return "";
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : "";
  }
  function extractCalendarDate(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return null;
    const hasDigit = (ch) => ch !== void 0 && ch !== "" && ch >= "0" && ch <= "9";
    let bestMonth = null;
    let bestYear = null;
    const re = /(\d{4})\s*[-/.年]\s*(\d{1,2})(?:\s*[-/.月]\s*(\d{1,2}))?/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      if (hasDigit(raw[m.index - 1])) continue;
      if (hasDigit(raw[m.index + m[0].length])) continue;
      const year = Number(m[1]);
      if (year < MIN_DATE_YEAR || year > MAX_DATE_YEAR) continue;
      const month = Number(m[2]);
      if (month < 1 || month > 12) continue;
      if (m[3] === void 0) {
        if (!bestMonth) bestMonth = { year, month, day: null, precision: "month", dayRejected: false };
        continue;
      }
      const day = Number(m[3]);
      if (day >= 1 && day <= daysInMonth(year, month)) {
        return { year, month, day, precision: "day", dayRejected: false };
      }
      if (!bestMonth) bestMonth = { year, month, day: null, precision: "month", dayRejected: true };
    }
    if (bestMonth) return bestMonth;
    const yre = /\d{4}/g;
    let y;
    while ((y = yre.exec(raw)) !== null) {
      if (hasDigit(raw[y.index - 1]) || hasDigit(raw[y.index + 4])) continue;
      const year = Number(y[0]);
      if (year < MIN_DATE_YEAR || year > MAX_DATE_YEAR) continue;
      bestYear = year;
      break;
    }
    return bestYear === null ? null : { year: bestYear, month: null, day: null, precision: "year", dayRejected: false };
  }
  var MIN_DATE_YEAR = 1e3;
  var MAX_DATE_YEAR = 2100;
  function isLeapYear(year) {
    return year % 4 === 0 && year % 100 !== 0 || year % 400 === 0;
  }
  var MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  function daysInMonth(year, month) {
    if (month < 1 || month > 12) return 0;
    return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1];
  }
  function toIsoDateOrEmpty(value) {
    const parsed = extractCalendarDate(value);
    if (!parsed || parsed.precision === "year" || parsed.month === null) return "";
    if (parsed.dayRejected) return "";
    return `${parsed.year}-${pad(parsed.month)}-${pad(parsed.day || 1)}T00:00:00.000Z`;
  }
  function toPlainDateOrEmpty(value) {
    const raw = String(value ?? "").trim();
    if (!raw) return "";
    const shape = raw.match(/^(\d{4})[-/年](\d{1,2})(?:[-/月](\d{1,2}))?\s*日?/);
    if (shape) {
      const year = Number(shape[1]);
      const month = Number(shape[2]);
      const day = shape[3] === void 0 ? null : Number(shape[3]);
      if (year >= MIN_DATE_YEAR && year <= MAX_DATE_YEAR) {
        if (month >= 1 && month <= 12 && (day === null || day >= 1 && day <= 31)) {
          return day === null ? `${year}-${pad(month)}` : `${year}-${pad(month)}-${pad(day)}`;
        }
        return String(year);
      }
    }
    const parsed = extractCalendarDate(raw);
    if (!parsed) return "";
    if (parsed.precision === "day") return `${parsed.year}-${pad(parsed.month)}-${pad(parsed.day)}`;
    if (parsed.precision === "month") return `${parsed.year}-${pad(parsed.month)}`;
    return String(parsed.year);
  }
  function pad(v) {
    return String(v).padStart(2, "0");
  }
  function collapseCellText(text) {
    return String(text || "").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  }
  function csvCell(value) {
    const text = value === null || value === void 0 ? "" : String(value);
    return `"${text.replace(/"/g, '""')}"`;
  }
  function buildNotionCsv(media, items, options = {}) {
    const schema = notionSchemaOf(media);
    if (!schema) throw new Error(`\u672A\u77E5\u7684 Notion \u5E93\uFF1A${media}`);
    const selected = options.selectedFields;
    const display = schema.exportable.filter((f) => !f.asPageContent && (!selected || selected.has(f.id)));
    const pageFields = schema.exportable.filter((f) => f.asPageContent && (!selected || selected.has(f.id)));
    const technical = options.hideTechnical ? [] : [schema.primaryKey, "fetchStatus", "fetchError"].map((id) => ({ id, name: TECHNICAL_NAMES[id] || id }));
    const summaryColumns = pageFields.map((f) => ({
      id: f.id,
      name: `${f.name}\u6458\u8981`,
      asSummaryOf: f.id,
      pageDir: PAGE_DIRS[media] || ""
    }));
    const columns = [...display, ...summaryColumns, ...technical];
    const rows = (items || []).map((item) => {
      const out = [];
      for (const col of columns) {
        if (col.asSummaryOf) {
          out.push(csvCell(summarizeForCell(item[col.asSummaryOf], col, item)));
          continue;
        }
        if (col.id && !col.name) {
          const v = col.id === "fetchStatus" ? fetchStatusLabel(item.fetchStatus) : String(item[col.id] ?? "");
          out.push(csvCell(v));
          continue;
        }
        out.push(csvCell(normalizeNotionValue(col, item)));
      }
      return out;
    });
    const header = columns.map((c) => csvCell(c.name)).join(",");
    return {
      fileName: `${schema.database}.csv`,
      content: "\uFEFF" + [header, ...rows.map((r) => r.join(","))].join("\r\n") + "\r\n",
      columns: columns.map((c) => c.name),
      columnIds: columns.map((c) => c.id),
      rowCount: rows.length
    };
  }
  function safePageBase(title) {
    const cleaned = String(title || "").replace(/[\\/:*?"<>|#^\[\]]/g, " ").replace(/\s+/g, " ").trim();
    return (cleaned || "\u672A\u547D\u540D").slice(0, 60).replace(/\s/g, "-");
  }
  function pageFileBase(item) {
    const title = String(item.title || item.activityLabel || "\u672A\u547D\u540D");
    const id = String(item.subjectId || item.broadcastId || item.link || safePageBase(title)).slice(-14);
    return `${safePageBase(title)}-${id}`;
  }
  function buildDiaryPageFiles(items, options = {}) {
    const dir = options.dir || PAGE_DIRS.note;
    const files = [];
    for (const item of items || []) {
      const body = String(item.bodyMarkdown || item.bodyText || "").trim();
      const hasOtherContent = Boolean(
        item.repost || Array.isArray(item.images) && item.images.length || Array.isArray(item.videos) && item.videos.length || item.subjectRef
      );
      if (!body && !hasOtherContent) continue;
      const title = String(item.title || item.activityLabel || "\u672A\u547D\u540D");
      const slug = safePageBase(title);
      const id = String(item.subjectId || item.broadcastId || item.link || slug).slice(-14);
      const published = toPlainDateOrEmpty(item.publishedAt || item.dateText);
      const front = [
        "---",
        `title: ${yaml(title)}`,
        // 广播的身份证是 broadcastId（它没有 subjectId），两种都要能在文件里核对回去
        `douban_id: ${yaml(String(item.subjectId || item.broadcastId || ""))}`,
        `published_at: ${yaml(published)}`,
        `source: ${yaml(item.link || "")}`,
        `exported_by: ${yaml(`douban-exporter ${options.version || ""}`.trim())}`,
        body.length > NOTION_PAGE_BODY_SOFT_LIMIT ? `body_note: ${yaml("\u6B63\u6587\u8D85\u51FA\u8F6F\u4E0A\u9650\uFF0C\u5DF2\u5B8C\u6574\u4FDD\u7559\u5728\u672C\u6587\u4EF6\u5185")}` : null,
        "---",
        ""
      ].filter((l) => l !== null);
      const sections = [];
      if (item.repost && typeof item.repost === "object") {
        const who = item.repost.author ? `@${item.repost.author}` : item.repost.id ? `\u5E7F\u64AD ${item.repost.id}` : "\u539F\u6587";
        sections.push("## \u8F6C\u64AD\u6765\u6E90", "", `\u8F6C\u64AD\u81EA ${who}`, "", String(item.repost.text || "").trim(), "");
        if (item.repost.link) sections.push(`[\u539F\u6587](${item.repost.link})`, "");
      }
      if (item.subjectRef && typeof item.subjectRef === "object") {
        const r = item.subjectRef;
        sections.push("## \u5173\u8054\u6761\u76EE", "", `- ${r.title || ""}${r.rating ? `\uFF08${r.rating} \u661F\uFF09` : ""}`, r.url ? `- ${r.url}` : "", "");
      }
      if (Array.isArray(item.images) && item.images.length) {
        sections.push("## \u56FE\u7247", "", ...item.images.map((im) => `![${im.alt || ""}](${im.url})`), "");
      }
      if (Array.isArray(item.videos) && item.videos.length) {
        sections.push("## \u89C6\u9891", "", ...item.videos.map((v) => `- ${v.title || ""} ${v.url || ""}`.trim()), "");
      }
      if (Array.isArray(item.embeddedLinks) && item.embeddedLinks.length) {
        sections.push("## \u5185\u5D4C\u94FE\u63A5", "", ...item.embeddedLinks.map((l) => `- [${l.text || l.title || l.url}](${l.url})`), "");
      }
      files.push({
        fileName: `${dir}/${pageFileBase(item)}.md`,
        // 注意这里不能用 filter(Boolean)：它会把"段落之间的空行"一起吃掉，
        // 于是标题/时间/正文挤成一行，Markdown 导入 Notion 后是一坨。
        content: [
          ...front,
          `# ${title}`,
          "",
          ...published ? [`\u53D1\u5E03\u65F6\u95F4\uFF1A${published}`, ""] : [],
          // 空正文要说明原因，不能让页面文件看起来像"抓取失败"
          body || "\uFF08\u672C\u6761\u6CA1\u6709\u6587\u5B57\u5185\u5BB9\uFF1A\u4EC5\u6709\u8F6C\u53D1 / \u56FE\u7247 / \u5173\u8054\u6761\u76EE\u3002\uFF09",
          "",
          ...sections
        ].join("\n"),
        bodyLength: body.length
      });
    }
    return files;
  }
  function yaml(text) {
    const s = String(text ?? "");
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  function buildNotionViewConfig(media) {
    const schema = notionSchemaOf(media);
    if (!schema) return null;
    const available = /* @__PURE__ */ new Set([
      ...schema.exportable.map((f) => f.id),
      schema.primaryKey,
      "fetchStatus",
      "fetchError",
      "encodingStatus"
    ]);
    const views = schema.views.map((view) => ({
      name: view.name,
      type: view.type,
      technical: Boolean(view.technical),
      visibleProperties: (view.fields || []).filter((id) => available.has(id)).map((id) => nameOf(schema, id)),
      hiddenProperties: [...available].filter((id) => !(view.fields || []).includes(id)).map((id) => nameOf(schema, id)),
      coverProperty: view.cover ? nameOf(schema, view.cover) : null,
      filter: view.filter ? { property: nameOf(schema, view.filter.field), equals: view.filter.equals } : null,
      groupBy: view.group ? nameOf(schema, view.group) : null,
      sorts: (view.sorts || []).map((s) => ({ property: nameOf(schema, s.field), direction: s.direction }))
    }));
    return { database: schema.database, primaryKey: nameOf(schema, schema.primaryKey), views };
  }
  function nameOf(schema, id) {
    const field = schema.fields.find((f) => f.id === id);
    if (field) return field.name;
    return TECHNICAL_NAMES[id] || id;
  }
  function buildNotionDiffReport(byMedia, options = {}) {
    const lines = [];
    lines.push("# Notion \u8FC1\u79FB\u5DEE\u5F02\u62A5\u544A");
    lines.push("");
    lines.push("## 0. \u5148\u8BF4\u6E05\u695A Notion \u7684\u9650\u5236\uFF08\u51B3\u5B9A\u4E86\u4E0B\u9762\u7684\u505A\u6CD5\uFF09");
    lines.push("");
    lines.push("- Notion \u7684 CSV \u5BFC\u5165**\u53EA\u4F1A\u65B0\u5EFA\u6570\u636E\u5E93**\uFF0C\u4E0D\u4F1A\u6309\u67D0\u4E2A\u5217\u53BB\u66F4\u65B0\u5DF2\u6709\u8BB0\u5F55\u3002");
    lines.push('  \u6240\u4EE5\u5DF2\u5BFC\u5165\u7684\u8BB0\u5F55\u4E0D\u80FD\u9760"\u518D\u5BFC\u4E00\u6B21 CSV"\u8986\u76D6\uFF0C\u53EA\u80FD\uFF1A\u65B0\u5EFA\u5E93 \u2192 \u6309\u300C\u6761\u76EEID\u300D\u6838\u5BF9 \u2192 \u5220\u65E7\u5E93\u3002');
    lines.push("  \u811A\u672C\u4E0D\u4F1A\u66FF\u4F60\u5220\u5E93\uFF1B\u672C\u62A5\u544A\u5C31\u662F\u6838\u5BF9\u6E05\u5355\u3002");
    lines.push("- \u9875\u9762**\u6B63\u6587**\u4E0D\u662F CSV \u80FD\u8868\u8FBE\u7684\u4E1C\u897F\uFF1ACSV \u7684\u6BCF\u4E00\u683C\u90FD\u4F1A\u53D8\u6210\u9875\u9762\u5C5E\u6027\uFF0C");
    lines.push("  \u800C\u5BCC\u6587\u672C\u5C5E\u6027\u6709\u957F\u5EA6\u4E0A\u9650\u3002\u56E0\u6B64\u65E5\u8BB0\u6B63\u6587\u8D70 `\u8C46\u74E3\u65E5\u8BB0/*.md`\uFF08\u5BFC\u5165\u540E\u662F\u771F\u6B63\u7684\u9875\u9762\u5185\u5BB9\uFF09\uFF0C");
    lines.push("  CSV \u53EA\u4FDD\u7559\u6807\u9898/\u53D1\u5E03\u65F6\u95F4/\u539F\u6587\u94FE\u63A5\u7B49\u5143\u6570\u636E\u3002**\u6CA1\u6709\u4EFB\u4F55\u6B63\u6587\u88AB\u622A\u65AD\u3002**");
    lines.push("");
    lines.push("## 1. \u5217\u540D\u6620\u5C04\uFF08\u65E7\u53CC\u8BED\u8868\u5934 \u2192 \u65B0\u4E2D\u6587\u5217\uFF09");
    lines.push("");
    lines.push("| \u65E7\u5217\u540D\uFF08\u2264 v2.4.0 \u5BFC\u51FA\uFF09 | \u53D6\u6570\u5B57\u6BB5 | \u65B0\u5E93\u4E2D\u7684\u5217 |");
    lines.push("| --- | --- | --- |");
    for (const [legacy, id] of Object.entries(LEGACY_HEADER_MAP)) {
      const found = [];
      for (const media of Object.keys(NOTION_SCHEMAS)) {
        const schema = notionSchemaOf(media);
        const field = schema.exportable.find((f) => f.id === id);
        if (field) found.push(`${schema.database}\xB7${field.name}`);
      }
      lines.push(`| ${legacy} | ${id} | ${found.length ? found.join("\u3001") : "\uFF08\u8BE5\u5E93\u4E0D\u518D\u5C55\u793A\uFF09"} |`);
    }
    lines.push("");
    lines.push("## 2. \u5404\u5E93\u672C\u6B21\u6570\u636E\u91CF");
    lines.push("");
    lines.push("| \u5E93 | \u6761\u76EE | \u5DF2\u8865\u8BE6\u60C5 | \u4EC5\u5217\u8868\u9875 | \u8865\u6293\u5931\u8D25 | \u5F85\u8865\u6293 |");
    lines.push("| --- | --- | --- | --- | --- | --- |");
    for (const [media, items] of Object.entries(byMedia || {})) {
      const schema = notionSchemaOf(media);
      if (!schema || !items || !items.length) continue;
      const s = summarizeFetchStatuses(items);
      lines.push(
        `| ${schema.database} | ${s.total} | ${s.counts.completed} | ${s.counts.skipped} | ${s.counts.failed} | ${s.counts.pending + s.counts.running} |`
      );
    }
    lines.push("");
    lines.push("## 3. \u672C\u6B21\u62FF\u4E0D\u5230\u3001\u4E14**\u4E0D\u4F1A\u7528\u5360\u4F4D\u503C\u586B**\u7684\u5B57\u6BB5");
    lines.push("");
    for (const media of Object.keys(NOTION_SCHEMAS)) {
      const schema = notionSchemaOf(media);
      if (!schema.planned.length) continue;
      lines.push(`- ${schema.database}\uFF1A${schema.planned.map((f) => f.name).join("\u3001")}\uFF08\u89E3\u6790\u5668\u5F53\u524D\u53D6\u4E0D\u5230\uFF0C\u5F85\u771F\u5B9E\u9875\u9762\u6837\u672C\u786E\u8BA4\u9009\u62E9\u5668\u540E\u542F\u7528\uFF09`);
    }
    lines.push("");
    lines.push("## 4. \u5EFA\u8BAE\u5BFC\u5165\u987A\u5E8F");
    lines.push("");
    lines.push("1. \u5148\u65B0\u5EFA\u4E00\u4E2A\u7A7A\u5E93\uFF08\u540D\u5B57\u7528 CSV \u6587\u4EF6\u540D\uFF09\uFF0C\u5BFC\u5165 CSV\uFF1B");
    lines.push("2. \u65E5\u8BB0\u5E93\u53E6\u7528\u300C\u5BFC\u5165 Markdown\u300D\u628A `\u8C46\u74E3\u65E5\u8BB0/*.md` \u704C\u8FDB\u6B63\u6587\uFF08\u4E00\u7BC7\u4E00\u4E2A\u9875\u9762\uFF09\uFF1B");
    lines.push("3. \u6309 `notion-views.json` \u5EFA\u89C6\u56FE\uFF1AGallery \u7528\u5C01\u9762\u5217\uFF0C\u6D4F\u89C8\u89C6\u56FE\u9690\u85CF\u300C\u6761\u76EEID / \u6293\u53D6\u72B6\u6001 / \u6293\u53D6\u9519\u8BEF\u300D\uFF1B");
    lines.push("4. \u6838\u5BF9\u65B0\u5E93\u884C\u6570\u4E0E\u672C\u62A5\u544A\u7B2C 2 \u8282\u4E00\u81F4\u540E\uFF0C\u518D\u5220\u65E7\u5E93\u3002");
    const note = fetchStatusNote(options.summary || summarizeFetchStatuses(Object.values(byMedia || {}).flat()));
    if (note) {
      lines.push("");
      lines.push("## 5. \u672C\u8F6E\u6293\u53D6\u8D26\u76EE");
      lines.push("");
      lines.push(note);
    }
    return lines.join("\n");
  }
  function buildNotionBundle(byMedia, options = {}) {
    const medias = Object.keys(MEDIA_OF_GROUP).filter((m) => Array.isArray(byMedia?.[m]) && byMedia[m].length);
    const files = [];
    const views = {};
    for (const media of medias) {
      const csv = buildNotionCsv(media, byMedia[media], options);
      files.push({ fileName: csv.fileName, content: csv.content });
      views[media] = buildNotionViewConfig(media);
      if (PAGE_DIRS[media]) {
        for (const page of buildDiaryPageFiles(byMedia[media], { ...options, dir: PAGE_DIRS[media] })) {
          files.push({ fileName: page.fileName, content: page.content });
        }
      }
    }
    const allItems = medias.flatMap((m) => byMedia[m]);
    const summary = summarizeFetchStatuses(allItems);
    files.push({
      fileName: "notion-views.json",
      content: JSON.stringify(
        { schemaNote: "Notion \u65E0\u6CD5\u7528 CSV \u5EFA\u89C6\u56FE\uFF1B\u8FD9\u4EFD\u914D\u7F6E\u662F\u7167\u7740\u70B9/\u6216\u4EA4\u7ED9 Notion API \u7684\u6E05\u5355", databases: views },
        null,
        2
      )
    });
    files.push({ fileName: "NOTION-\u5BFC\u5165\u6307\u5357.md", content: buildNotionDiffReport(pick(byMedia, medias), { note: true, summary, version: options.version }) });
    files.push({ fileName: "NOTION-\u5B57\u6BB5\u767D\u540D\u5355.md", content: buildNotionMigrationPlan(medias) });
    return { files, summary, medias };
  }
  function pick(byMedia, medias) {
    const out = {};
    for (const m of medias) out[m] = byMedia[m];
    return out;
  }
  function assertNotionBundleIntegrity(bundle) {
    const problems = [];
    const seen = /* @__PURE__ */ new Set();
    for (const file of bundle.files) {
      if (seen.has(file.fileName)) problems.push(`\u91CD\u540D\u6587\u4EF6\uFF1A${file.fileName}`);
      seen.add(file.fileName);
    }
    for (const media of bundle.medias) {
      const schema = notionSchemaOf(media);
      const names = schema.exportable.map((f) => f.name);
      if (new Set(names).size !== names.length) problems.push(`${schema.database} \u5217\u540D\u91CD\u590D`);
      for (const name of names) {
        if (name.includes(" / ")) problems.push(`${schema.database} \u5217\u540D\u4ECD\u662F\u53CC\u8BED\u8868\u5934\uFF1A${name}`);
      }
      if (media === "note") {
        const ids = schema.fields.map((f) => f.id);
        for (const banned of DIARY_BANNED_FIELD_IDS) {
          if (ids.includes(banned)) problems.push(`\u65E5\u8BB0\u5E93\u51FA\u73B0\u5A92\u4F53\u5B57\u6BB5\uFF1A${banned}`);
        }
      }
    }
    if (problems.length) throw new Error(`Notion \u4EA4\u4ED8\u81EA\u68C0\u5931\u8D25\uFF1A
- ${problems.join("\n- ")}`);
    return true;
  }

  // src/docx-builder.mjs
  var DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
  var NS_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  var NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  function stripLoneSurrogates(text) {
    return String(text).replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      ""
    );
  }
  function docxEscape(text) {
    return escapeXmlText(stripLoneSurrogates(text == null ? "" : String(text)));
  }
  function run(text, opts = {}) {
    return {
      text: stripLoneSurrogates(String(text == null ? "" : text)),
      bold: Boolean(opts.bold),
      italic: Boolean(opts.italic),
      strike: Boolean(opts.strike),
      code: Boolean(opts.code),
      link: opts.link ? String(opts.link) : ""
    };
  }
  function parseInlineMarkdown(text) {
    const src = stripLoneSurrogates(String(text == null ? "" : text));
    const runs = [];
    let i = 0;
    let plain = "";
    const flushPlain = () => {
      if (plain) {
        runs.push(run(plain));
        plain = "";
      }
    };
    while (i < src.length) {
      const ch = src[i];
      if (ch === "!" && src[i + 1] === "[") {
        const closeAlt = src.indexOf("]", i + 2);
        const openParen = closeAlt > -1 ? src.indexOf("(", closeAlt) : -1;
        const closeParen = openParen > -1 ? src.indexOf(")", openParen) : -1;
        if (closeAlt > -1 && openParen === closeAlt + 1 && closeParen > -1) {
          flushPlain();
          const alt = src.slice(i + 2, closeAlt).trim();
          const url = src.slice(openParen + 1, closeParen).trim();
          runs.push(run(`[\u56FE\u7247] ${alt || url}`, { link: /^https?:\/\//i.test(url) ? url : "" }));
          i = closeParen + 1;
          continue;
        }
      }
      if (ch === "[") {
        const closeBracket = src.indexOf("]", i + 1);
        const openParen = closeBracket > -1 ? src.indexOf("(", closeBracket) : -1;
        const closeParen = openParen > -1 ? src.indexOf(")", openParen) : -1;
        if (closeBracket > -1 && openParen === closeBracket + 1 && closeParen > -1) {
          const label = src.slice(i + 1, closeBracket);
          const url = src.slice(openParen + 1, closeParen).trim();
          flushPlain();
          if (/^https?:\/\//i.test(url)) {
            runs.push(run(label || url, { link: url }));
          } else {
            plain += `[${label}](${url})`;
          }
          i = closeParen + 1;
          continue;
        }
      }
      if (ch === "`") {
        const close = src.indexOf("`", i + 1);
        if (close > i + 1) {
          flushPlain();
          runs.push(run(src.slice(i + 1, close), { code: true }));
          i = close + 1;
          continue;
        }
      }
      const threeChar = src.slice(i, i + 3);
      if (threeChar === "***" || threeChar === "___") {
        const close = src.indexOf(threeChar, i + 3);
        const inner = src.slice(i + 3, close);
        if (close > i + 3 && inner.trim() && !/\s/.test(inner[0]) && !/\s/.test(inner[inner.length - 1])) {
          flushPlain();
          for (const r of parseInlineMarkdown(inner)) {
            runs.push(run(r.text, { bold: true, italic: true, strike: r.strike, code: r.code, link: r.link }));
          }
          i = close + 3;
          continue;
        }
      }
      const twoChar = src.slice(i, i + 2);
      let marker = "";
      if (twoChar === "**" || twoChar === "__" || twoChar === "~~") marker = twoChar;
      else if ((ch === "*" || ch === "_") && src[i + 1] !== ch) marker = ch;
      if (marker) {
        const opened = !/\s/.test(src[i + marker.length] || "");
        const close = src.indexOf(marker, i + marker.length);
        if (opened && close > i + marker.length && !/\s/.test(src[close - 1] || "")) {
          const inner = src.slice(i + marker.length, close);
          if (inner.trim()) {
            flushPlain();
            let forceItalic = false;
            let body = inner;
            if (marker === "**" && body.startsWith("*") && body.endsWith("*") && body.length > 2) {
              body = body.slice(1, -1);
              forceItalic = true;
            } else if (marker === "**" && body.startsWith("*") && body.length > 1 && !/^\s/.test(body[1])) {
              body = body.slice(1);
              forceItalic = true;
            }
            const nested = parseInlineMarkdown(body);
            for (const r of nested) {
              runs.push(run(r.text, {
                bold: marker === "**" ? true : r.bold,
                italic: marker === "*" || marker === "_" || forceItalic ? true : r.italic,
                strike: marker === "~~",
                code: r.code,
                link: r.link
              }));
            }
            i = close + marker.length;
            continue;
          }
        }
      }
      plain += ch;
      i += 1;
    }
    flushPlain();
    return runs;
  }
  function markdownToBlocks(markdown) {
    const lines = stripLoneSurrogates(String(markdown == null ? "" : markdown)).split(/\r?\n/);
    const blocks = [];
    let para = [];
    let inCode = false;
    let codeLines = [];
    const flushPara = () => {
      if (!para.length) return;
      const text = para.join(" ").trim();
      para = [];
      if (!text) return;
      blocks.push({ type: "para", runs: parseInlineMarkdown(text) });
    };
    const pushCode = (text) => {
      if (!String(text).trim()) return;
      blocks.push({ type: "code", runs: [run(text, { code: true })] });
    };
    for (const rawLine of lines) {
      const line = rawLine.replace(/\s+$/, "");
      const trimmed = line.trim();
      if (trimmed.startsWith("```")) {
        if (inCode) {
          pushCode(codeLines.join("\n"));
          codeLines = [];
          inCode = false;
        } else {
          flushPara();
          inCode = true;
        }
        continue;
      }
      if (inCode) {
        codeLines.push(rawLine);
        continue;
      }
      if (!trimmed) {
        flushPara();
        continue;
      }
      const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
      if (heading) {
        flushPara();
        const level = Math.min(heading[1].length, 3);
        blocks.push({ type: `heading${level}`, runs: parseInlineMarkdown(heading[2]) });
        continue;
      }
      if (/^(---+|\*\*\*+|___+)$/.test(trimmed)) {
        flushPara();
        blocks.push({ type: "para", runs: [run("\uFF0A \uFF0A \uFF0A")] });
        continue;
      }
      const bullet = /^[-*+•]\s+(.*)$/.exec(trimmed);
      if (bullet) {
        flushPara();
        blocks.push({ type: "bullet", runs: parseInlineMarkdown(bullet[1]) });
        continue;
      }
      const numbered = /^\d{1,3}[.)、]\s*(.*)$/.exec(trimmed);
      if (numbered) {
        flushPara();
        blocks.push({
          type: "numbered",
          runs: parseInlineMarkdown(numbered[1]),
          marker: /^\d{1,3}[.)、]?/.exec(trimmed)[0]
        });
        continue;
      }
      const quote = /^>\s?(.*)$/.exec(trimmed);
      if (quote) {
        flushPara();
        blocks.push({ type: "quote", runs: parseInlineMarkdown(quote[1]) });
        continue;
      }
      para.push(trimmed);
    }
    if (inCode && codeLines.length) pushCode(codeLines.join("\n"));
    flushPara();
    return blocks;
  }
  function runXml(r) {
    const props = [];
    if (r.bold) props.push("<w:b/><w:bCs/>");
    if (r.italic) props.push("<w:i/><w:iCs/>");
    if (r.strike) props.push("<w:strike/>");
    if (r.code) props.push('<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/><w:sz w:val="20"/>');
    const styleForRun = [];
    if (r.link) styleForRun.push('<w:rStyle w:val="Hyperlink"/>');
    const rPr = styleForRun.length || props.length ? `<w:rPr>${styleForRun.join("")}${props.join("")}</w:rPr>` : "";
    const text = `<w:t xml:space="preserve">${docxEscape(r.text)}</w:t>`;
    return { runXml: `<w:r>${rPr}${text}</w:r>` };
  }
  function renderBody(blocks, opts = {}) {
    const rels = [];
    let nextRid = 100;
    const ridForUrl = /* @__PURE__ */ new Map();
    const mapping = opts.styleMap || {
      title: "Title",
      heading1: "Heading1",
      heading2: "Heading2",
      heading3: "Heading3",
      para: "BodyText",
      meta: "Meta",
      quote: "Quote",
      code: "Code",
      bullet: "ListBullet",
      numbered: "ListNumber"
    };
    const paragraphs = [];
    let counters = { items: 0, paragraphs: 0, characters: 0, links: 0 };
    for (const block of blocks) {
      if (block.type === "pageBreak") {
        paragraphs.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
        continue;
      }
      const styleId = mapping[block.type] || "BodyText";
      const runsXml = [];
      for (const r of block.runs || []) {
        if (!r.text) continue;
        counters.characters += r.text.length;
        if (!r.link) {
          runsXml.push(runXml(r).runXml);
          continue;
        }
        let rid = ridForUrl.get(r.link);
        if (!rid) {
          rid = `rId${nextRid++}`;
          ridForUrl.set(r.link, rid);
          rels.push({ id: rid, url: r.link });
          counters.links += 1;
        }
        const base = runXml(r).runXml;
        runsXml.push(`<w:hyperlink r:id="${rid}">${base}</w:hyperlink>`);
      }
      if (!runsXml.length && block.type !== "para") continue;
      counters.paragraphs += 1;
      let ind = "";
      if (block.type === "bullet") ind = '<w:ind w:left="420" w:hanging="220"/>';
      if (block.type === "numbered") ind = '<w:ind w:left="420" w:hanging="340"/>';
      if (block.type === "quote") ind = '<w:ind w:left="420"/>';
      const prefix = block.type === "bullet" ? '<w:r><w:t xml:space="preserve">\u2022 </w:t></w:r>' : block.type === "numbered" ? `<w:r><w:t xml:space="preserve">${docxEscape(block.marker || "")} </w:t></w:r>` : "";
      paragraphs.push(
        `<w:p><w:pPr><w:pStyle w:val="${styleId}"/>${ind}</w:pPr>${prefix}${runsXml.join("")}</w:p>`
      );
    }
    const body = "<w:body>" + paragraphs.join("") + // A4 + 中文文档常见页边距（上下 2.54cm，左右 3.17cm，单位 twip）
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/></w:sectPr></w:body>';
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${NS_W}" xmlns:r="${NS_R}">` + body + "</w:document>";
    return { documentXml, rels, counters };
  }
  var STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${NS_W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="SimSun" w:cs="Times New Roman"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="160"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:before="240" w:after="120"/><w:jc w:val="center"/></w:pPr><w:rPr><w:b/><w:sz w:val="40"/><w:szCs w:val="40"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="320" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr><w:rPr><w:b/><w:sz w:val="30"/><w:szCs w:val="30"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:szCs w:val="26"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:keepNext/><w:spacing w:before="200" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr><w:rPr><w:b/><w:i/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Meta"><w:name w:val="Meta"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="120"/></w:pPr><w:rPr><w:color w:val="808080"/><w:sz w:val="19"/><w:szCs w:val="19"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="160"/><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="BFBFBF"/></w:pBdr></w:pPr><w:rPr><w:i/><w:color w:val="404040"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="160"/><w:shd w:val="clear" w:color="auto" w:fill="F5F5F5"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:eastAsia="SimSun"/><w:sz w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListBullet"><w:name w:val="List Bullet"/><w:basedOn w:val="BodyText"/></w:style><w:style w:type="paragraph" w:styleId="ListNumber"><w:name w:val="List Number"/><w:basedOn w:val="BodyText"/></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style></w:styles>`;
  function contentTypesXml() {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="' + DOCX_MIME_TYPE + '"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>';
  }
  var ROOT_RELS_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Target="docProps/core.xml" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"/><Relationship Id="rId3" Target="docProps/app.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties"/></Relationships>';
  function documentRelsXml(rels) {
    return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' + rels.map(
      (r) => `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${escapeXmlUrl(r.url)}" TargetMode="External"/>`
    ).join("") + "</Relationships>";
  }
  function coreXml({ title, createdAt, author }) {
    const created = (createdAt || (/* @__PURE__ */ new Date()).toISOString()).slice(0, 19) + "Z";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${docxEscape(title)}</dc:title><dc:creator>${docxEscape(author)}</dc:creator><cp:lastModifiedBy>${docxEscape(author)}</cp:lastModifiedBy><dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified></cp:coreProperties>`;
  }
  var APP_XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"><Application>douban-books-movies-music-exporter</Application><AppVersion>2.1.0</AppVersion></Properties>';
  function buildDocxBytes(blocks, meta = {}) {
    if (!Array.isArray(blocks)) throw new TypeError("buildDocxBytes \u9700\u8981\u5757\u6570\u7EC4");
    const { documentXml, rels, counters } = renderBody(blocks, meta);
    const title = meta.title || "\u8C46\u74E3\u5BFC\u51FA";
    const files = [
      { name: "[Content_Types].xml", data: utf8Bytes(contentTypesXml()) },
      { name: "_rels/.rels", data: utf8Bytes(ROOT_RELS_XML) },
      { name: "docProps/core.xml", data: utf8Bytes(coreXml({ title, createdAt: meta.createdAt, author: meta.author || "douban-exporter" })) },
      { name: "docProps/app.xml", data: utf8Bytes(APP_XML) },
      { name: "word/document.xml", data: utf8Bytes(documentXml) },
      { name: "word/_rels/document.xml.rels", data: utf8Bytes(documentRelsXml(rels)) },
      { name: "word/styles.xml", data: utf8Bytes(STYLES_XML) }
    ];
    return { bytes: createZip(files), rels, counters };
  }
  function metaLine(pairs) {
    const text = pairs.filter((p) => p && p[1]).map((p) => `${p[0]}\uFF1A${p[1]}`).join("\u3000|\u3000");
    return text ? [{ type: "meta", runs: parseInlineMarkdown(text) }] : [];
  }
  function noteItemToBlocks(item, index) {
    const blocks = [];
    const title = item.title || `\u672A\u547D\u540D\u65E5\u8BB0 ${index + 1}`;
    blocks.push({ type: "heading1", runs: item.link ? [run(title, { link: item.link })] : [run(title)] });
    blocks.push(...metaLine([
      ["\u53D1\u5E03\u65F6\u95F4", item.publishedAt],
      ["\u4F5C\u8005", item.author],
      ["\u6807\u7B7E", (item.tags || []).join(" / ")],
      ["\u8C46\u74E3\u5730\u5740", item.link]
    ]));
    const body = item.bodyMarkdown || item.bodyText || item.summary || "";
    if (body) {
      blocks.push(...markdownToBlocks(body));
    } else {
      blocks.push({ type: "para", runs: [run("\uFF08\u6B63\u6587\u4E3A\u7A7A\uFF1A\u53EF\u80FD\u662F\u6293\u53D6\u5931\u8D25\u6216\u8BE5\u65E5\u8BB0\u672C\u8EAB\u65E0\u6B63\u6587\uFF09")] });
    }
    const media = [];
    for (const img of item.images || []) {
      media.push(run(`[\u56FE\u7247] ${img.alt || ""}`.trim(), { link: img.url }));
    }
    for (const v of item.videos || []) {
      media.push(run("[\u89C6\u9891]", { link: v.url }));
    }
    if (media.length) {
      blocks.push({ type: "heading3", runs: [run("\u56FE\u7247 / \u89C6\u9891")] });
      for (const m of media) blocks.push({ type: "bullet", runs: [m] });
    }
    if ((item.embeddedLinks || []).length) {
      blocks.push({ type: "heading3", runs: [run("\u5173\u8054\u6761\u76EE")] });
      for (const l of item.embeddedLinks) blocks.push({ type: "bullet", runs: [run(l.text || l.url, { link: l.url })] });
    }
    if (item.fetchStatus && item.fetchStatus !== "completed") {
      blocks.push(...metaLine([["\u6293\u53D6\u72B6\u6001", item.fetchStatus], ["\u6293\u53D6\u9519\u8BEF", item.fetchError]]));
    }
    return blocks;
  }
  function subjectItemToBlocks(item, index) {
    const title = item.title || `\u672A\u547D\u540D\u6761\u76EE ${index + 1}`;
    const blocks = [];
    blocks.push({ type: "heading2", runs: item.link ? [run(title, { link: item.link })] : [run(title)] });
    blocks.push(...metaLine([
      ["\u7C7B\u578B", resolveItemMediaType(item)],
      ["\u6807\u8BB0\u72B6\u6001", item.status],
      ["\u521B\u4F5C\u8005", item.creators || item.author],
      ["\u6211\u7684\u8BC4\u5206", item.myRating],
      ["\u8C46\u74E3\u8BC4\u5206", item.doubanRating],
      ["\u6807\u8BB0\u65E5\u671F", item.markedAt],
      ["\u51FA\u7248/\u53D1\u884C", item.dateText || item.year],
      ["\u6761\u76EE ID", item.subjectId]
    ]));
    if (item.comment) blocks.push({ type: "para", runs: parseInlineMarkdown(item.comment) });
    if (item.summary) blocks.push({ type: "quote", runs: parseInlineMarkdown(item.summary) });
    if (item.link) blocks.push(...metaLine([["\u8C46\u74E3\u94FE\u63A5", item.link]]));
    return blocks;
  }
  function broadcastItemToBlocks(item, ctx = {}) {
    const index = Number.isFinite(ctx.index) ? ctx.index : 0;
    const blocks = [];
    const day = String(item.publishedAt || "").slice(0, 10) || "\u65F6\u95F4\u672A\u77E5";
    const label = item.activityLabel || item.activity || "\u5E7F\u64AD";
    blocks.push({
      type: "heading2",
      runs: item.link ? [run(`${day} \xB7 ${label}`, { link: item.link })] : [run(`${day} \xB7 ${label}`)]
    });
    blocks.push(...metaLine([
      ["\u5E7F\u64AD ID", item.broadcastId],
      ["\u53D1\u5E03\u4EBA", item.author],
      ["\u539F\u59CB\u65F6\u95F4\u6587\u672C", item.publishedAtRaw],
      ["\u94FE\u63A5", item.link]
    ]));
    const body = item.bodyMarkdown || item.bodyText || "";
    if (body) {
      blocks.push(...markdownToBlocks(body));
    } else if (item.fetchStatus === "failed" || item.visibility) {
      blocks.push({
        type: "para",
        runs: [run(item.fetchError || `\u8BE5\u6761\u5E7F\u64AD\u5185\u5BB9\u4E0D\u53EF\u7528\uFF08${item.visibility || "\u672A\u77E5\u539F\u56E0"}\uFF09`, { italic: true })]
      });
    } else {
      blocks.push({ type: "para", runs: [run("\uFF08\u8BE5\u6761\u5E7F\u64AD\u6CA1\u6709\u6587\u5B57\u5185\u5BB9\uFF0C\u53EF\u80FD\u53EA\u6709\u56FE\u7247\u6216\u5361\u7247\uFF09")] });
    }
    if (item.subjectRef && (item.subjectRef.title || item.subjectRef.url)) {
      const sr = item.subjectRef;
      blocks.push({
        type: "bullet",
        runs: [
          run("\u5173\u8054\u6761\u76EE\uFF1A"),
          sr.url ? run(sr.title || sr.url, { link: sr.url }) : run(sr.title || ""),
          ...sr.rating ? [run(` \xB7 \u6211\u7684\u8BC4\u5206 ${sr.rating} \u661F`)] : []
        ]
      });
      if (sr.summary) blocks.push({ type: "bullet", runs: [run(`\u6458\u8981\uFF1A${sr.summary}`)] });
    }
    if (item.repost) {
      const r = item.repost;
      blocks.push({
        type: "quote",
        runs: [
          run(`\u8F6C\u64AD\u81EA ${r.author || "\u672A\u77E5\u7528\u6237"}${r.id ? `\uFF08\u5E7F\u64AD ${r.id}\uFF09` : ""}\uFF1A`),
          run(r.text || "\uFF08\u539F\u6587\u65E0\u6587\u5B57\u5185\u5BB9\uFF09"),
          ...r.link ? [run(" \u539F\u6587\u5730\u5740", { link: r.link })] : []
        ]
      });
      for (const img of r.images || []) blocks.push({ type: "bullet", runs: [run(`[\u539F\u6587\u56FE\u7247] ${img.alt || ""}`.trim(), { link: img.url })] });
    }
    const media = [];
    for (const img of item.images || []) media.push(run(`[\u56FE\u7247] ${img.alt || ""}`.trim(), { link: img.url }));
    for (const v of item.videos || []) media.push(run("[\u89C6\u9891]", { link: v.url }));
    for (const l of item.embeddedLinks || []) media.push(run(l.text || l.url, { link: l.url }));
    if (media.length) {
      blocks.push({ type: "heading3", runs: [run("\u56FE\u7247 / \u94FE\u63A5")] });
      for (const m of media) blocks.push({ type: "bullet", runs: [m] });
    }
    if (index === 0 && !blocks.length) blocks.push({ type: "para", runs: [run("\uFF08\u7A7A\uFF09")] });
    return blocks;
  }
  function groupBroadcastsByMonth(items) {
    const groups = [];
    const index = /* @__PURE__ */ new Map();
    for (const item of items || []) {
      const raw = String(item.publishedAt || "");
      let month = "\u65F6\u95F4\u672A\u77E5";
      if (raw) {
        const d = new Date(new Date(raw).getTime() + 8 * 3600 * 1e3);
        if (!Number.isNaN(d.getTime())) month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
      }
      if (!index.has(month)) {
        const g = { month, items: [] };
        index.set(month, g);
        groups.push(g);
      }
      index.get(month).items.push(item);
    }
    return groups;
  }
  function buildNotesDocx(items, options = {}) {
    const list = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
    const noteItems = list.filter(isNoteItem);
    const broadcastItems = list.filter((item) => resolveItemMediaType(item) === "broadcast");
    const subjectItems = list.filter((item) => !isNoteItem(item) && resolveItemMediaType(item) !== "broadcast");
    const createdAt = options.createdAt || (/* @__PURE__ */ new Date()).toISOString();
    const blocks = [];
    blocks.push({ type: "title", runs: [run(options.title || "\u8C46\u74E3\u5BFC\u51FA")] });
    blocks.push(...metaLine([
      ["\u5BFC\u51FA\u65F6\u95F4", createdAt.replace("T", " ").slice(0, 19)],
      ["\u8303\u56F4", options.sourceLabel || ""],
      ["\u6761\u76EE\u603B\u6570", String(list.length)],
      ["\u5176\u4E2D\u65E5\u8BB0", String(noteItems.length)],
      ["\u5176\u4E2D\u5E7F\u64AD", String(broadcastItems.length)],
      ["\u5176\u4E2D\u4E66\u5F71\u97F3", String(subjectItems.length)]
    ]));
    blocks.push({ type: "para", runs: [run("\u672C\u6587\u6863\u7531 douban-books-movies-music-exporter \u751F\u6210\uFF1B\u56FE\u7247\u4E0E\u5916\u90E8\u94FE\u63A5\u4EE5\u53EF\u70B9\u51FB\u94FE\u63A5\u5F62\u5F0F\u4FDD\u7559\uFF0C\u4E0D\u5185\u5D4C\u56FE\u7247\u6587\u4EF6\u3002")] });
    noteItems.forEach((item, i) => {
      blocks.push({ type: "pageBreak" });
      blocks.push(...noteItemToBlocks(item, i));
    });
    if (broadcastItems.length) {
      blocks.push({ type: "pageBreak" });
      blocks.push({ type: "heading1", runs: [run(`\u5E7F\u64AD\u65F6\u95F4\u7EBF\uFF08${broadcastItems.length} \u6761\uFF09`)] });
      let seq = 0;
      let firstMonth = true;
      for (const group of groupBroadcastsByMonth(broadcastItems)) {
        blocks.push(firstMonth ? { type: "heading2", runs: [run(group.month)] } : { type: "heading1", runs: [run(group.month)] });
        firstMonth = false;
        for (const item of group.items) {
          blocks.push(...broadcastItemToBlocks(item, { index: seq }));
          seq += 1;
        }
      }
    }
    if (subjectItems.length) {
      blocks.push({ type: "pageBreak" });
      blocks.push({ type: "heading1", runs: [run("\u4E66\u5F71\u97F3\u6761\u76EE")] });
      subjectItems.forEach((item, i) => {
        blocks.push(...subjectItemToBlocks(item, i));
      });
    }
    const baseName = `douban-${options.mediaLabel || "export"}-${options.modeLabel || "all"}-${createdAt.slice(0, 10).replaceAll("-", "")}`;
    const built = buildDocxBytes(blocks, {
      title: options.title || "\u8C46\u74E3\u5BFC\u51FA",
      createdAt,
      author: "douban-books-movies-music-exporter"
    });
    return {
      fileName: `${baseName}.docx`,
      content: built.bytes,
      stats: Object.assign({}, built.counters, {
        items: list.length,
        noteItems: noteItems.length,
        subjectItems: subjectItems.length,
        broadcastItems: broadcastItems.length,
        bytes: built.bytes.length,
        // 图片是链接而非内嵌 —— UI 要能如实说明这一点
        imageLinks: noteItems.reduce((n, it) => n + (it.images || []).length, 0),
        sizeWarn: built.bytes.length > 8 * 1024 * 1024
      })
    };
  }

  // src/obsidian-builder.mjs
  var OBSIDIAN_ROOT_FOLDER = "Douban";
  var OBSIDIAN_CATEGORY = {
    book: { folder: "\u4E66", label: "\u4E66", baseName: "\u8C46\u74E3\u4E66\u7C4D" },
    movie: { folder: "\u5F71", label: "\u5F71", baseName: "\u8C46\u74E3\u5F71\u89C6" },
    music: { folder: "\u97F3", label: "\u97F3", baseName: "\u8C46\u74E3\u97F3\u4E50" }
  };
  function escapeObsidianInline(text) {
    const str = String(text || "");
    return str.replace(/\\/g, "\\\\").replace(/\[/g, "\\[").replace(/\]/g, "\\]").replace(/[*_`~]/g, "\\$&").replace(/\|/g, "\\|").replace(/^([ \t]*)#/gm, "$1\\#").replace(/<(?=[A-Za-z/!])/g, "&lt;");
  }
  function toSingleLine(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }
  function renderStarRating(value, { scale = 5 } = {}) {
    const num = Number(value);
    if (!Number.isFinite(num) || num <= 0) return "";
    const onScale = scale === 10 ? num / 2 : num;
    const filled = Math.max(1, Math.min(5, Math.round(onScale)));
    return "\u2605".repeat(filled) + "\u2606".repeat(5 - filled);
  }
  function toNumberOrNull(value) {
    if (value === void 0 || value === null || value === "") return null;
    const num = Number(String(value).replace(/[^\d.]/g, ""));
    return Number.isFinite(num) ? num : null;
  }
  function toYearOrNull(value) {
    const match = String(value || "").match(/\d{4}/);
    return match ? Number(match[0]) : null;
  }
  function toListOrNull(value) {
    if (value === void 0 || value === null || value === "") return null;
    if (Array.isArray(value)) {
      const arr2 = value.map((v) => toSingleLine(v && v.name ? v.name : v)).filter(Boolean);
      return arr2.length ? arr2 : null;
    }
    const arr = String(value).split(/[;/；、|]/).map((s) => toSingleLine(s)).filter(Boolean);
    return arr.length ? arr : null;
  }
  var OBSIDIAN_FIELD_MAP = [
    { id: "status", prop: "status", label: "\u6807\u8BB0\u72B6\u6001", group: "mine" },
    { id: "myRating", prop: "my_rating", label: "\u6211\u7684\u8BC4\u5206", group: "mine", kind: "rating5" },
    { id: "markedAt", prop: "marked_at", label: "\u6807\u8BB0\u65E5\u671F", group: "mine", kind: "dateish" },
    { id: "doubanRating", prop: "douban_rating", label: "\u8C46\u74E3\u8BC4\u5206", group: "meta", kind: "rating10" },
    { id: "creators", prop: "creators", label: "\u521B\u4F5C\u8005", group: "meta", kind: "list" },
    { id: "author", prop: "author", label: "\u4F5C\u8005", group: "meta", kind: "list" },
    { id: "countryOrRegion", prop: "country_or_region", label: "\u56FD\u5BB6/\u5730\u533A", group: "meta" },
    { id: "year", prop: "year", label: "\u5E74\u4EFD", group: "meta", kind: "year" },
    { id: "dateText", prop: "date_text", label: "\u53D1\u884C/\u51FA\u7248\u65E5\u671F", group: "meta" },
    { id: "publisherOrStudio", prop: "publisher_or_studio", label: "\u51FA\u7248\u793E/\u5236\u7247/\u5382\u724C", group: "meta" },
    { id: "genre", prop: "genre", label: "\u6D41\u6D3E/\u7C7B\u578B", group: "meta", kind: "list" },
    { id: "identifier", prop: "identifier", label: "ISBN/\u6761\u5F62\u7801/IMDb", group: "meta" },
    { id: "price", prop: "price", label: "\u5B9A\u4EF7", group: "meta" },
    { id: "comment", prop: "my_comment", label: "\u7B80\u8BC4", group: "section", kind: "section" },
    { id: "summary", prop: "summary", label: "\u5185\u5BB9\u7B80\u4ECB", group: "section", kind: "section" }
    // title / mediaType / subjectId / link / rawInfo / fetchStatus / fetchError / encodingStatus
    // 不进这张表：它们分别由文件名、目录、douban_id、douban_url、正文、
    // 以及 .json 产物承担，重复写进 YAML 只会变成用户抱怨的那种冗余。
  ];
  var OBSIDIAN_PROP_LABELS = (() => {
    const map = {};
    OBSIDIAN_FIELD_MAP.forEach((f) => {
      map[f.prop] = f.label;
    });
    map.file_name = "\u6807\u9898";
    map.douban_id = "\u8C46\u74E3\u6761\u76EE ID";
    map.douban_url = "\u8C46\u74E3\u94FE\u63A5";
    return map;
  })();
  function obsidianSafeFileBase(title, fallback) {
    const cleaned = String(title || "").replace(/[#^[\]|]/g, " ").replace(/\s+/g, " ").trim();
    return normalizeFileBaseName(cleaned, { maxLen: 60, fallback: fallback || "\u672A\u547D\u540D\u6761\u76EE" });
  }
  function buildSubjectObsidianFile(item, options = {}) {
    const now = options.now || (/* @__PURE__ */ new Date()).toISOString();
    const fields = options.fields instanceof Set ? options.fields : null;
    const mediaType = resolveItemMediaType(item) || "other";
    const category = OBSIDIAN_CATEGORY[mediaType];
    const title = toSingleLine(item.title) || `\u672A\u547D\u540D\u6761\u76EE${options.index !== void 0 ? ` ${options.index + 1}` : ""}`;
    const base = obsidianSafeFileBase(title, category ? `${category.label}\u6761\u76EE` : "\u6761\u76EE");
    const used = options.usedNames || null;
    let unique = base;
    if (used) {
      const key = `${category ? category.folder : "\u5176\u4ED6"}/${base.toLowerCase()}`;
      const seen = used.get(key) || 0;
      used.set(key, seen + 1);
      if (seen > 0) unique = `${base}-${String(item.subjectId || seen + 1)}`;
    }
    const folder = `${OBSIDIAN_ROOT_FOLDER}/${category ? category.folder : "\u5176\u4ED6"}`;
    const fileName = `${folder}/${unique}.md`;
    const props = [];
    const push = (prop, value, raw) => {
      if (value === null || value === void 0 || value === "") return;
      props.push({ prop, line: raw || `${prop}: ${yamlSerializeString(String(value))}` });
    };
    const pushList = (prop, value) => {
      const list = toListOrNull(value);
      if (!list) return;
      props.push({ prop, line: `${prop}: ${yamlSerializeArray(list)}` });
    };
    push("title", title);
    push("media_type", mediaType);
    push("douban_id", String(item.subjectId || ""));
    push("douban_url", item.link || "");
    const usedProps = [];
    const want = (id) => !fields || fields.has(id);
    const addNumber = (prop, value) => {
      const num = toNumberOrNull(value);
      if (num === null) return;
      props.push({ prop, line: `${prop}: ${num}` });
      usedProps.push(prop);
    };
    const addList = (prop, value) => {
      const list = toListOrNull(value);
      if (!list) return;
      props.push({ prop, line: `${prop}: ${yamlSerializeArray(list)}` });
      usedProps.push(prop);
    };
    const addText = (prop, value) => {
      const text = toSingleLine(value);
      if (!text) return;
      props.push({ prop, line: `${prop}: ${yamlSerializeString(text)}` });
      usedProps.push(prop);
    };
    OBSIDIAN_FIELD_MAP.forEach((f) => {
      if (!want(f.id) || f.kind === "section") return;
      const value = item[f.id];
      if (value === void 0 || value === null || value === "") return;
      if (f.kind === "list") addList(f.prop, value);
      else if (f.kind === "rating5" || f.kind === "rating10") addNumber(f.prop, value);
      else if (f.kind === "year") {
        const y = toYearOrNull(value);
        if (y === null) return;
        props.push({ prop: f.prop, line: `${f.prop}: ${y}` });
        usedProps.push(f.prop);
      } else addText(f.prop, value);
    });
    if (want("cover") && item.cover) {
      push("cover", String(item.cover));
      usedProps.push("cover");
    }
    const tags = ["douban"];
    if (category) tags.push(`douban/${category.folder}`);
    const statusTag = toSingleLine(item.status || "").replace(/\s+/g, "");
    if (statusTag) tags.push(`douban/${statusTag}`);
    if (Array.isArray(item.tags)) {
      item.tags.forEach((rawTag) => {
        const cleaned = toSingleLine(rawTag || "").replace(/\s+/g, "-");
        if (cleaned && !tags.includes(cleaned)) tags.push(cleaned);
      });
    }
    props.push({ prop: "tags", line: `tags: ${yamlSerializeArray(tags)}` });
    usedProps.push("tags");
    if (want("visibility") && item.visibility) {
      push("visibility", String(item.visibility));
      usedProps.push("visibility");
    }
    push("export_source", "douban-books-movies-music-exporter");
    push("export_time", now);
    const lines = [];
    lines.push("---");
    props.forEach((p) => lines.push(p.line));
    lines.push("---");
    lines.push("");
    lines.push(`# ${escapeObsidianInline(title)}`);
    lines.push("");
    if (want("cover") && item.cover) {
      lines.push(`![\u5C01\u9762](${item.cover})`);
      lines.push("");
    }
    if (item.fetchStatus === "failed") {
      lines.push(`> [!warning] \u8BE6\u60C5\u9875\u6293\u53D6\u5931\u8D25`);
      if (item.fetchError) lines.push(`> ${escapeObsidianInline(toSingleLine(item.fetchError))}`);
      lines.push("");
    }
    const mine = [];
    const meta = [];
    OBSIDIAN_FIELD_MAP.forEach((f) => {
      if (!want(f.id) || f.kind === "section") return;
      const value = item[f.id];
      if (value === void 0 || value === null || value === "") return;
      let display = "";
      if (f.kind === "rating5") {
        const num = toNumberOrNull(value);
        display = num === null ? escapeObsidianInline(toSingleLine(value)) : `${renderStarRating(num)} ${num}/5`;
      } else if (f.kind === "rating10") {
        const num = toNumberOrNull(value);
        display = num === null ? escapeObsidianInline(toSingleLine(value)) : `${renderStarRating(num, { scale: 10 })} ${num}/10`;
      } else if (f.kind === "list" || f.kind === "year" || f.kind === "dateish") {
        display = escapeObsidianInline(toSingleLine(Array.isArray(value) ? value.join("\u3001") : value));
      } else {
        display = escapeObsidianInline(toSingleLine(value));
      }
      if (!display) return;
      const row = `> - ${f.label}\uFF1A${display}`;
      if (f.group === "mine") mine.push(row);
      else if (f.group === "meta") meta.push(row);
    });
    if (mine.length) {
      lines.push("> [!note] \u6211\u7684\u8BB0\u5F55");
      mine.forEach((l) => lines.push(l));
      lines.push("");
    }
    if (meta.length) {
      lines.push("## \u6761\u76EE\u4FE1\u606F");
      lines.push("");
      meta.forEach((l) => lines.push(l.replace(/^> - /, "- ")));
      lines.push("");
    }
    if (want("comment") && toSingleLine(item.comment)) {
      lines.push("## \u6211\u7684\u7B80\u8BC4");
      lines.push("");
      lines.push(`> ${escapeObsidianInline(item.comment).replace(/\n/g, "\n> ")}`);
      lines.push("");
    }
    if (want("summary") && toSingleLine(item.summary)) {
      lines.push("## \u5185\u5BB9\u7B80\u4ECB");
      lines.push("");
      lines.push(escapeObsidianInline(item.summary));
      lines.push("");
    }
    lines.push("---");
    lines.push("");
    lines.push(item.link ? `\u{1F4D6} [\u5728\u8C46\u74E3\u67E5\u770B\u8FD9\u6761\u8BB0\u5F55](${item.link})` : `\u{1F4D6} \u672C\u6587\u4EF6\u7531\u300C\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA\u5DE5\u5177\u300D\u751F\u6210`);
    lines.push("");
    return { fileName, content: lines.join("\n"), mediaType, props: usedProps };
  }
  var BASE_COLUMN_ORDER = [
    "file.name",
    "status",
    "my_rating",
    "douban_rating",
    "creators",
    "author",
    "year",
    "country_or_region",
    "publisher_or_studio",
    "genre",
    "marked_at",
    "date_text"
  ];
  function buildObsidianBaseFile(mediaType, info = {}) {
    const category = OBSIDIAN_CATEGORY[mediaType];
    if (!category) return "";
    const seen = new Set(info.props || []);
    const columns = BASE_COLUMN_ORDER.filter((c) => c === "file.name" || seen.has(c));
    const displayNames = {};
    columns.forEach((c) => {
      if (c === "file.name") return;
      const label = OBSIDIAN_PROP_LABELS[c];
      if (label) displayNames[c] = label;
    });
    const coverOk = (info.props || []).includes("cover");
    const lines = [];
    lines.push("# \u7531\u300C\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA\u5DE5\u5177\u300D\u81EA\u52A8\u751F\u6210 \u2014\u2014 Obsidian 1.9+ \u7684 Bases \u89C6\u56FE");
    lines.push("# \u653E\u5728 vault \u91CC\u4EFB\u610F\u4F4D\u7F6E\u90FD\u80FD\u7528\uFF1A\u4E0B\u9762\u7684\u7B5B\u9009\u8D70 media_type \u5C5E\u6027\uFF0C\u4E0D\u4F9D\u8D56\u76EE\u5F55\u540D\u3002");
    lines.push(`# \u53CC\u51FB\u672C\u6587\u4EF6\u5C31\u662F\u300C\u8C46\u74E3${category.label}\u300D\u7684\u8868\u683C\u754C\u9762\u3002`);
    lines.push("");
    lines.push("filters:");
    lines.push("  and:");
    lines.push(`    - 'media_type == "${mediaType}"'`);
    if (Object.keys(displayNames).length) {
      lines.push("properties:");
      Object.entries(displayNames).forEach(([prop, label]) => {
        lines.push(`  ${prop}:`);
        lines.push(`    displayName: ${yamlSerializeString(label)}`);
      });
    }
    lines.push("views:");
    lines.push("  - type: table");
    lines.push("    name: \u5168\u90E8");
    lines.push("    order:");
    columns.forEach((c) => lines.push(`      - ${c}`));
    if (seen.has("my_rating")) {
      lines.push("    summaries:");
      lines.push("      my_rating: Average");
    }
    if (seen.has("status")) {
      lines.push("  - type: table");
      lines.push("    name: \u6309\u72B6\u6001\u5206\u7EC4");
      lines.push("    groupBy:");
      lines.push("      property: status");
      lines.push("      direction: ASC");
      lines.push("    order:");
      columns.forEach((c) => lines.push(`      - ${c}`));
    }
    lines.push("  - type: cards");
    lines.push("    name: \u5C01\u9762\u5899");
    lines.push("    order:");
    lines.push("      - file.name");
    if (coverOk) lines.push("      - cover");
    ["my_rating", "douban_rating", "status"].forEach((c) => {
      if (columns.includes(c)) lines.push(`      - ${c}`);
    });
    lines.push("");
    return lines.join("\n");
  }

  // src/export-builder.mjs
  var EXPORT_FORMATS = {
    ALL: "all",
    SPREADSHEET: "spreadsheet",
    NOTION: "notion",
    OBSIDIAN: "obsidian",
    JSON: "json",
    XLSX: "xlsx",
    // 新增：Word 文档。审计结论（CODE_REVIEW.md §9）是"日记导出最常见的
    // 交付需求（打印、发给别人、粘进公众号/飞书后台）在原来的 5 种格式里没人做"。
    DOCX: "docx"
  };
  function buildObsidianMd(items, options = {}) {
    const escapeMd = escapeObsidianInline;
    const fields = options.fields instanceof Set ? options.fields : null;
    const now = options.now || (/* @__PURE__ */ new Date()).toISOString();
    const noteItems = items.filter(isNoteItem);
    const broadcastItems = items.filter(isBroadcastItem);
    const otherItems = items.filter((item) => !isNoteItem(item) && !isBroadcastItem(item));
    const files = [];
    if (otherItems.length > 0) {
      const usedNames = /* @__PURE__ */ new Map();
      const propsByMedia = /* @__PURE__ */ new Map();
      otherItems.forEach((item, index) => {
        const file = buildSubjectObsidianFile(item, { index, now, fields, usedNames });
        files.push({
          fileName: file.fileName,
          content: file.content,
          mimeType: "text/markdown;charset=utf-8;"
        });
        const merged = propsByMedia.get(file.mediaType) || [];
        file.props.forEach((prop) => {
          if (!merged.includes(prop)) merged.push(prop);
        });
        propsByMedia.set(file.mediaType, merged);
      });
      propsByMedia.forEach((props, mediaType) => {
        const category = OBSIDIAN_CATEGORY[mediaType];
        if (!category) return;
        const content = buildObsidianBaseFile(mediaType, { props });
        if (!content) return;
        files.push({
          // .base 与条目目录同级，解压后天然在一起
          fileName: `${OBSIDIAN_ROOT_FOLDER}/${category.baseName}.base`,
          content,
          mimeType: "text/plain;charset=utf-8;"
        });
      });
    }
    noteItems.forEach((item, index) => {
      const safeTitle = escapeMd(item.title || "\u672A\u547D\u540D\u65E5\u8BB0") || `\u65E5\u8BB0-${index + 1}`;
      const fileName = buildNoteFileName(item, index);
      const lines = [];
      lines.push("---");
      lines.push(`title: ${yamlSerializeString(item.title || "")}`);
      lines.push(`media_type: ${yamlSerializeString(resolveItemMediaType(item))}`);
      lines.push(`douban_id: ${yamlSerializeString(String(item.subjectId || ""))}`);
      lines.push(`douban_url: ${yamlSerializeString(item.link || "")}`);
      lines.push(`published_at: ${yamlSerializeString(item.publishedAt || "")}`);
      lines.push(`author: ${yamlSerializeString(item.author || "")}`);
      lines.push(`tags: ${yamlSerializeArray(item.tags || [])}`);
      lines.push("export_source: douban-books-movies-music-exporter");
      lines.push(`export_time: ${yamlSerializeString(now)}`);
      lines.push("---");
      lines.push("");
      if (item.bodyMarkdown) {
        lines.push(item.bodyMarkdown);
        lines.push("");
      } else if (item.summary) {
        lines.push("### \u6B63\u6587");
        lines.push("");
        lines.push(escapeMd(item.summary));
        lines.push("");
      }
      if (item.images && item.images.length > 0) {
        lines.push("## \u56FE\u7247");
        lines.push("");
        item.images.forEach((img) => {
          lines.push(`![${escapeMd(img.alt || "")}](${img.url})`);
        });
        lines.push("");
      }
      if (item.videos && item.videos.length > 0) {
        lines.push("## \u89C6\u9891");
        lines.push("");
        item.videos.forEach((v) => {
          lines.push(`[\u89C6\u9891\u94FE\u63A5](${v.url})`);
        });
        lines.push("");
      }
      if (item.embeddedLinks && item.embeddedLinks.length > 0) {
        lines.push("## \u5173\u8054\u6761\u76EE");
        lines.push("");
        item.embeddedLinks.forEach((link) => {
          lines.push(`- [${escapeMd(link.text)}](${link.url})`);
        });
        lines.push("");
      }
      lines.push("---");
      lines.push("");
      if (item.fetchStatus === "failed") {
        lines.push(`> [!warning] \u8BE6\u60C5\u9875\u6293\u53D6\u5931\u8D25`);
        if (item.fetchError) lines.push(`> ${escapeMd(item.fetchError)}`);
        lines.push("");
      }
      lines.push(item.link ? `\u{1F4D6} [\u5728\u8C46\u74E3\u67E5\u770B\u8FD9\u7BC7\u65E5\u8BB0](${item.link})` : "\u{1F4D6} \u672C\u6587\u4EF6\u7531\u300C\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA\u5DE5\u5177\u300D\u751F\u6210");
      lines.push("");
      files.push({ fileName, content: lines.join("\n"), mimeType: "text/markdown;charset=utf-8;" });
    });
    broadcastItems.forEach((item, index) => {
      const fileName = buildBroadcastMdFileName(item, index);
      files.push({
        fileName,
        content: buildBroadcastMarkdown(item, { now, escapeMd }),
        mimeType: "text/markdown;charset=utf-8;"
      });
    });
    return files;
  }
  function buildBroadcastMdFileName(item, index = 0) {
    const day = String(item && item.publishedAt || "").slice(0, 10) || "unknown-date";
    const id = String(item && item.broadcastId || item && item.subjectId || index + 1);
    const base = normalizeFileBaseName(item && item.title, { maxLen: 48, fallback: `${item && item.activityLabel ? item.activityLabel : "\u5E7F\u64AD"}` });
    const safe = base.replace(/[\\/:*?\"<>|]/g, "-").slice(0, 48) || `broadcast-${index + 1}`;
    return `broadcasts/${day}-${safe}-${id}.md`;
  }
  function buildBroadcastMarkdown(item, options = {}) {
    const now = options.now || (/* @__PURE__ */ new Date()).toISOString();
    const escapeMd = options.escapeMd || ((t) => String(t || ""));
    const lines = [];
    lines.push("---");
    lines.push(`title: ${yamlSerializeString(item.title || (item.activityLabel || "\u5E7F\u64AD"))}`);
    lines.push("media_type: broadcast");
    lines.push(`broadcast_id: ${yamlSerializeString(String(item.broadcastId || ""))}`);
    lines.push(`douban_url: ${yamlSerializeString(item.link || "")}`);
    lines.push(`activity: ${yamlSerializeString(item.activity || "")}`);
    lines.push(`activity_label: ${yamlSerializeString(item.activityLabel || "")}`);
    lines.push(`published_at: ${yamlSerializeString(item.publishedAt || "")}`);
    lines.push(`published_at_raw: ${yamlSerializeString(item.publishedAtRaw || "")}`);
    lines.push(`author: ${yamlSerializeString(item.author || "")}`);
    if (item.visibility) lines.push(`visibility: ${yamlSerializeString(item.visibility)}`);
    lines.push("export_source: douban-books-movies-music-exporter");
    lines.push(`export_time: ${yamlSerializeString(now)}`);
    lines.push("---");
    lines.push("");
    lines.push(`# ${item.activityLabel || "\u5E7F\u64AD"} \xB7 ${String(item.publishedAt || "").slice(0, 10) || "\u65F6\u95F4\u672A\u77E5"}`);
    lines.push("");
    if (item.bodyMarkdown || item.bodyText) {
      lines.push(item.bodyMarkdown || item.bodyText);
      lines.push("");
    } else if (item.fetchStatus === "failed") {
      lines.push(`> ${item.fetchError || "\u8BE5\u6761\u5E7F\u64AD\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5185\u5BB9\uFF08\u5DF2\u5220\u9664\u6216\u4EC5\u7279\u5B9A\u4EBA\u7FA4\u53EF\u89C1\uFF09\u3002"}`);
      lines.push("");
    }
    if (item.subjectRef && (item.subjectRef.title || item.subjectRef.url)) {
      const sr = item.subjectRef;
      const head = sr.url ? `[${escapeMd(sr.title || "\u5173\u8054\u6761\u76EE")}](${sr.url})` : escapeMd(sr.title || "\u5173\u8054\u6761\u76EE");
      lines.push(`## \u5173\u8054\u6761\u76EE`);
      lines.push("");
      lines.push(`- ${head}${sr.rating ? ` \xB7 \u6211\u7684\u8BC4\u5206 ${renderStarRating(sr.rating)}` : ""}`);
      if (sr.summary) lines.push(`- \u6458\u8981\uFF1A${escapeMd(sr.summary)}`);
      lines.push("");
    }
    if (item.repost) {
      const r = item.repost;
      lines.push("## \u8F6C\u64AD\u6765\u6E90");
      lines.push("");
      const who = r.author ? escapeMd(r.author) : "\u672A\u77E5\u4F5C\u8005";
      const link = r.link ? ` \u2014 [\u539F\u6587](${r.link})` : "";
      lines.push(`> \u8F6C\u64AD\u81EA ${who}${r.id ? `\uFF08\u5E7F\u64AD ${r.id}\uFF09` : ""}${link}`);
      if (r.text) lines.push(`> ${escapeMd(r.text).replace(/\n/g, " ")}`);
      if (Array.isArray(r.images) && r.images.length) {
        lines.push(">");
        r.images.forEach((img) => lines.push(`> ![${escapeMd(img.alt || "")}](${img.url})`));
      }
      if (r.card && (r.card.title || r.card.url)) {
        lines.push(">");
        lines.push(`> \u5173\u8054\u6761\u76EE\uFF1A${r.card.url ? `[${escapeMd(r.card.title || "")}](${r.card.url})` : escapeMd(r.card.title || "")}`);
      }
      lines.push("");
    }
    if (item.images && item.images.length) {
      lines.push("## \u56FE\u7247");
      lines.push("");
      item.images.forEach((img) => lines.push(`![${escapeMd(img.alt || "")}](${img.url})`));
      lines.push("");
    }
    if (item.videos && item.videos.length) {
      lines.push("## \u89C6\u9891");
      lines.push("");
      item.videos.forEach((v) => lines.push(`[\u89C6\u9891\u94FE\u63A5](${v.url})`));
      lines.push("");
    }
    if (item.embeddedLinks && item.embeddedLinks.length) {
      lines.push("## \u5185\u5D4C\u94FE\u63A5");
      lines.push("");
      item.embeddedLinks.forEach((l) => lines.push(`- [${escapeMd(l.text || l.url)}](${l.url})`));
      lines.push("");
    }
    if (item.stats && (item.stats.likes || item.stats.comments)) {
      lines.push(`> \u4E92\u52A8\uFF1A\u8D5E ${item.stats.likes || 0} \xB7 \u56DE\u5E94 ${item.stats.comments || 0}`);
      lines.push("");
    }
    lines.push(item.link ? `\u{1F4D6} [\u5728\u8C46\u74E3\u67E5\u770B\u8FD9\u6761\u5E7F\u64AD](${item.link})` : "\u{1F4D6} \u672C\u6587\u4EF6\u7531\u300C\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA\u5DE5\u5177\u300D\u751F\u6210");
    lines.push("");
    return lines.join("\n");
  }
  function buildMarkdownBundle(files, baseName, meta = {}) {
    if (!Array.isArray(files) || files.length <= 1) return null;
    const entries = files.map((f) => ({ name: `douban-markdown/${f.fileName}`, data: utf8Bytes(String(f.content == null ? "" : f.content)) }));
    const isSub = (f) => String(f.fileName).startsWith(`${OBSIDIAN_ROOT_FOLDER}/`);
    const isBroad = (f) => String(f.fileName).startsWith("broadcasts/");
    const noteCount = meta.noteCount == null ? files.filter((f) => String(f.fileName).endsWith(".md") && !isSub(f) && !isBroad(f)).length : meta.noteCount;
    const subjectCount = meta.subjectCount == null ? files.filter(isSub).length : meta.subjectCount;
    const broadcastCount = meta.broadcastCount == null ? files.filter(isBroad).length : meta.broadcastCount;
    const baseFiles = files.filter((f) => String(f.fileName).endsWith(".base")).map((f) => f.fileName);
    const readme = [
      "\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA \xB7 Obsidian \u6587\u4EF6\u5305",
      "",
      "\u672C\u5305\u7531\u300C\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA\u5DE5\u5177\u300Ddouban-books-movies-music-exporter \u751F\u6210",
      `\u5BFC\u51FA\u65F6\u95F4\uFF1A${meta.createdAt || (/* @__PURE__ */ new Date()).toISOString()}`,
      `\u5185\u5BB9\uFF1A\u4E66\u5F71\u97F3\u6761\u76EE ${subjectCount} \u7BC7 \xB7 \u65E5\u8BB0 ${noteCount} \u7BC7 \xB7 \u5E7F\u64AD ${broadcastCount} \u6761 \xB7 \u89C6\u56FE\u6587\u4EF6 ${baseFiles.length} \u4E2A`,
      "",
      "\u600E\u4E48\u7528\uFF0830 \u79D2\uFF09\uFF1A",
      "  1) \u89E3\u538B\u540E\u628A douban-markdown \u76EE\u5F55\u91CC\u7684**\u5168\u90E8\u5185\u5BB9**\u590D\u5236\u8FDB vault \u6839\u76EE\u5F55\uFF0C\u518D\u91CD\u5F00 Obsidian",
      "     \uFF08\u76EE\u5F55\u7ED3\u6784\uFF1ADouban/\u4E66\xB7\u5F71\xB7\u97F3 \u6BCF\u4E2A\u6761\u76EE\u4E00\u7BC7\u3001Douban/*.base \u89C6\u56FE\u3001broadcasts/ \u6BCF\u6761\u5E7F\u64AD\u4E00\u7BC7\uFF0C",
      "      \u65E5\u8BB0 .md \u5E73\u94FA\u5728\u5305\u6839\u76EE\u5F55\uFF09\uFF1B",
      "  2) \u53CC\u51FB .base \u6587\u4EF6\uFF08\u5982 \u8C46\u74E3\u4E66\u7C4D.base\uFF09\u5C31\u662F\u8868\u683C\u754C\u9762 \u2014\u2014 Obsidian 1.9+ \u5185\u7F6E Bases\uFF0C",
      "     \u4E0D\u9700\u8981\u88C5\u4EFB\u4F55\u63D2\u4EF6\uFF1B\u6BCF\u4E2A\u89C6\u56FE\u9876\u90E8\u53EF\u5207\u6362\u300C\u5168\u90E8 / \u6309\u72B6\u6001\u5206\u7EC4 / \u5C01\u9762\u5899\u300D\uFF1B",
      "  3) \u5C01\u9762\u5899\uFF1A\u8FDB Cards \u89C6\u56FE \u2192 \u53F3\u4E0A\u89D2\u8BBE\u7F6E \u2192 Image property \u9009 cover\uFF1B",
      "  4) \u88C5\u4E86 Dataview \u7684\u8BDD\uFF0C\u5C5E\u6027\u540C\u6837\u53EF\u7528\uFF08status / my_rating / douban_rating / creators \u2026\uFF09\u3002",
      "",
      "\u8BF4\u660E\uFF1A",
      "  \xB7 \u4E00\u4E2A\u6761\u76EE = \u4E00\u4E2A .md\uFF0C\u56E0\u6B64\u53EF\u4EE5 [[\u53CC\u94FE]]\u3001\u6309\u5C5E\u6027\u7B5B\u9009\uFF1B\u65E5\u8BB0\u4E0E\u5E7F\u64AD\u540C\u7406\uFF1B",
      "  \xB7 \u6B63\u6587\u91CC\u4E0D\u518D\u9010\u6761\u91CD\u590D\u300C\u6293\u53D6\u72B6\u6001 / \u6765\u6E90 / \u5BFC\u51FA\u5DE5\u5177\u300D\uFF0C\u9700\u8981\u7684\u8FC7\u7A0B\u5B57\u6BB5\uFF08\u542B pending \u72B6\u6001\uFF09",
      "    \u5B8C\u6574\u4FDD\u7559\u5728\u540C\u6279 .json / .csv \u4EA7\u7269\u91CC\uFF1B",
      "  \xB7 \u5305\u5185\u4E0D\u542B\u56FE\u7247\u6587\u4EF6\uFF08\u907F\u514D\u518D\u53D1\u4E00\u8F6E\u8BF7\u6C42\u89E6\u53D1\u98CE\u63A7\uFF09\uFF0C\u56FE\u7247\u4E0E\u5916\u94FE\u4FDD\u6301\u53EF\u70B9\u51FB\u3002",
      ""
    ].join("\n");
    entries.unshift({ name: "douban-markdown/README.txt", data: utf8Bytes(readme) });
    return { fileName: `${baseName}.obsidian.zip`, content: createZip(entries), mimeType: "application/zip" };
  }
  function resolveNotionMediaKind(selectedMedia, items) {
    const want = String(selectedMedia || "").toLowerCase();
    if (!NOTION_SCHEMAS[want]) return "";
    const kinds = new Set((items || []).map((it) => String(resolveItemMediaType(it) || "").toLowerCase()));
    if (kinds.size !== 1 || !kinds.has(want)) return "";
    return want;
  }
  function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats, options = {}) {
    const validation = validateSelectedFields(selectedFields);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
    if (!selectedFormats || selectedFormats.size === 0) {
      throw new Error("\u81F3\u5C11\u9700\u8981\u9009\u62E9\u4E00\u4E2A\u5BFC\u51FA\u683C\u5F0F\uFF0C\u8BF7\u52FE\u9009\u8981\u751F\u6210\u7684\u6587\u4EF6\u683C\u5F0F\u3002");
    }
    const sortedItems = sortItemsForArchive(items);
    const nowIso = (/* @__PURE__ */ new Date()).toISOString();
    const datePart = nowIso.split("T")[0].replaceAll("-", "");
    const base = `douban-${selectedMedia}-${mode}-${datePart}`;
    const includeNoteFields = sortedItems.some(isNoteItem);
    const includeBroadcastFields = sortedItems.some(isBroadcastItem);
    const medias = [...new Set(sortedItems.map((i) => resolveItemMediaType(i)))];
    const headerOptions = {
      includeNoteFields,
      includeBroadcastFields,
      medias,
      columnLabels: options && options.columnLabels ? options.columnLabels : null
    };
    const tableMedia = (() => {
      const want = String(selectedMedia || "").toLowerCase();
      if (PER_MEDIA_TABLE_SCHEMAS[want] && (sortedItems.length === 0 || medias.length === 1 && medias[0] === want)) {
        return want;
      }
      if (medias.length === 1 && PER_MEDIA_TABLE_SCHEMAS[medias[0]]) return medias[0];
      return "";
    })();
    const tableOptions = {
      ...headerOptions,
      includeTechnicalFields: options && options.includeTechnicalFields,
      legacyBilingualHeaders: Boolean(options && options.legacyBilingualHeaders)
    };
    const spreadsheetHeaders = tableMedia && !tableOptions.legacyBilingualHeaders ? getMediaTableHeaders(tableMedia, selectedFields, tableOptions) : getSpreadsheetHeaders(selectedFields, headerOptions);
    const notionHeaders = getNotionHeaders(selectedFields, headerOptions);
    const downloads = {};
    if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET)) {
      const spreadsheetRows = tableMedia && !tableOptions.legacyBilingualHeaders ? buildMediaTableRows(tableMedia, sortedItems, tableOptions) : buildSpreadsheetRows(sortedItems, headerOptions);
      const spreadsheetCsv = createCsvText(spreadsheetRows, spreadsheetHeaders);
      downloads.spreadsheet = {
        fileName: `${base}.csv`,
        content: spreadsheetCsv,
        mimeType: "text/csv;charset=utf-8;"
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
      const groupMedia = resolveNotionMediaKind(selectedMedia, sortedItems);
      if (groupMedia) {
        const csv = buildNotionCsv(groupMedia, sortedItems, {
          selectedFields: selectedFields && selectedFields.size ? selectedFields : null
        });
        assertNotionBundleIntegrity({ files: [{ fileName: csv.fileName, content: csv.content }], medias: [groupMedia] });
        downloads.notion = {
          fileName: csv.fileName,
          content: csv.content,
          mimeType: "text/csv;charset=utf-8;",
          perDatabase: true,
          database: NOTION_SCHEMAS[groupMedia].database,
          columns: csv.columns
        };
        if (PAGE_DIRS[groupMedia]) {
          const bundle = buildNotionBundle({ [groupMedia]: sortedItems }, { columnLabels: headerOptions.columnLabels });
          assertNotionBundleIntegrity(bundle);
          downloads.notion.bundle = {
            fileName: `${base}.notion.zip`,
            content: createZip(bundle.files.map((f) => ({ name: f.fileName, data: f.content }))),
            mimeType: "application/zip",
            fileCount: bundle.files.length
          };
        }
      } else {
        const notionRows = buildNotionRows(sortedItems, headerOptions);
        const notionCsv = createCsvText(notionRows, notionHeaders);
        downloads.notion = {
          fileName: `${base}.notion.csv`,
          content: notionCsv,
          mimeType: "text/csv;charset=utf-8;",
          perDatabase: false,
          mixedBatch: true
        };
      }
    }
    if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN)) {
      const obsidianFiles = buildObsidianMd(sortedItems, { fields: selectedFields, now: nowIso });
      downloads.obsidian = {
        files: obsidianFiles.map((f) => ({
          fileName: f.fileName,
          content: f.content,
          mimeType: "text/markdown;charset=utf-8;"
        })),
        bundle: buildMarkdownBundle(obsidianFiles, base, {
          createdAt: nowIso,
          noteCount: sortedItems.filter(isNoteItem).length,
          broadcastCount: sortedItems.filter(isBroadcastItem).length,
          subjectCount: sortedItems.filter((it) => !isNoteItem(it) && !isBroadcastItem(it)).length
        }),
        count: obsidianFiles.length
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.DOCX)) {
      const docx = buildNotesDocx(sortedItems, {
        title: `\u8C46\u74E3${mode || "\u5BFC\u51FA"}\u5907\u4EFD`,
        mediaLabel: selectedMedia,
        modeLabel: mode,
        createdAt: nowIso
      });
      downloads.docx = {
        fileName: docx.fileName,
        content: docx.content,
        mimeType: DOCX_MIME_TYPE,
        stats: docx.stats
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.XLSX)) {
      const spreadsheetRows = tableMedia && !tableOptions.legacyBilingualHeaders ? buildMediaTableRows(tableMedia, sortedItems, tableOptions) : buildSpreadsheetRows(sortedItems, headerOptions);
      let spreadsheetXlsx;
      if (tableMedia && !tableOptions.legacyBilingualHeaders) {
        spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders, {
          sheetName: MEDIA_SHEET_NAMES[tableMedia] || "Sheet1"
        });
      } else if (!tableOptions.legacyBilingualHeaders && medias.length > 1 && medias.some((m) => PER_MEDIA_TABLE_SCHEMAS[m])) {
        const groupedByMedia = /* @__PURE__ */ new Map();
        for (const it of sortedItems) {
          const m = resolveItemMediaType(it);
          const key = PER_MEDIA_TABLE_SCHEMAS[m] ? m : "other";
          if (!groupedByMedia.has(key)) groupedByMedia.set(key, []);
          groupedByMedia.get(key).push(it);
        }
        const sheets = [];
        for (const m of ["book", "movie", "music", "note", "broadcast"]) {
          const list = groupedByMedia.get(m);
          if (!list || !list.length) continue;
          sheets.push({
            name: MEDIA_SHEET_NAMES[m],
            headers: getMediaTableHeaders(m, selectedFields, tableOptions),
            rows: buildMediaTableRows(m, list, tableOptions)
          });
        }
        const otherList = groupedByMedia.get("other");
        if (otherList && otherList.length) {
          sheets.push({
            name: "\u5176\u4ED6",
            headers: spreadsheetHeaders,
            rows: buildSpreadsheetRows(otherList, headerOptions)
          });
        }
        spreadsheetXlsx = buildMultiSheetXlsx(sheets);
      } else {
        spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders);
      }
      downloads.xlsx = {
        fileName: `${base}.xlsx`,
        content: spreadsheetXlsx,
        mimeType: XLSX_MIME_TYPE
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.JSON)) {
      const rawJsonText = JSON.stringify(sortedItems, null, 2);
      downloads.json = {
        fileName: `${base}.json`,
        content: rawJsonText,
        mimeType: "application/json;charset=utf-8;"
      };
    }
    return downloads;
  }
  function buildBackupWorkbook(groupedItems, options = {}) {
    const entries = groupedItems instanceof Map ? [...groupedItems.entries()] : Object.entries(groupedItems || {});
    const byGroup = new Map(entries);
    const order = ["book", "movie", "music", "note", "broadcast"];
    const sheets = [];
    const sheetNames = [];
    for (const media of order) {
      const list = byGroup.get(media);
      if (!Array.isArray(list) || !list.length) continue;
      const sorted = sortItemsForArchive(list);
      const fields = typeof options.fieldsForGroup === "function" ? options.fieldsForGroup(media) : options.fieldsForGroup instanceof Set ? options.fieldsForGroup : null;
      const opts = {
        columnLabels: options.columnLabels || null,
        includeTechnicalFields: options.includeTechnicalFields,
        legacyBilingualHeaders: Boolean(options.legacyBilingualHeaders)
      };
      const name = MEDIA_SHEET_NAMES[media] || media;
      sheets.push({
        name,
        headers: getMediaTableHeaders(media, fields, opts),
        rows: buildMediaTableRows(media, sorted, opts)
      });
      sheetNames.push(name);
    }
    if (!sheets.length) return null;
    const baseName = options.baseName || `douban-backup-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`;
    return {
      fileName: `${baseName}.xlsx`,
      content: buildMultiSheetXlsx(sheets),
      mimeType: XLSX_MIME_TYPE,
      sheetNames
    };
  }

  // src/state.mjs
  var STORAGE_PREFIX = "douban_media_export_state";
  var PREF_PREFIX = "douban_media_export_pref";
  function getPreferenceKey(name) {
    return `${PREF_PREFIX}:${name}`;
  }
  var CHECKPOINT_ITEM_INTERVAL = 20;
  var CHECKPOINT_TIME_INTERVAL_MS = 3e3;
  var PERSIST_LEVELS = ["full", "lite", "minimal"];
  var LITE_EXCLUDED_FIELDS = ["rawInfo", "bodyMarkdown", "bodyText", "intro"];
  var BROADCAST_BODY_KEEP = { full: Infinity, lite: 4e3, minimal: 300 };
  var BROADCAST_BODY_TRUNCATED_FIELD = "bodyTruncated";
  var MINIMAL_FIELDS = [
    "media",
    "subjectId",
    "title",
    "link",
    "fetchStatus",
    "fetchError",
    "persistLevel"
  ];
  var MINIMAL_TITLE_MAX = 40;
  var MINIMAL_ERROR_MAX = 40;
  function getStorageKey(sourceId, media, mode) {
    return `${STORAGE_PREFIX}:${sourceId}:${media}:${mode}`;
  }
  function validatePersistedState(parsed) {
    if (parsed === null || parsed === void 0) return { valid: false, reason: "empty" };
    if (typeof parsed !== "object" || Array.isArray(parsed)) {
      return { valid: false, reason: "not-an-object" };
    }
    if (!Array.isArray(parsed.items)) return { valid: false, reason: "items-not-array" };
    if (!Array.isArray(parsed.visitedStarts)) {
      return { valid: false, reason: "visitedStarts-not-array" };
    }
    if (!parsed.sourceId || !parsed.media || !parsed.mode) {
      return { valid: false, reason: "missing-identity" };
    }
    return { valid: true, state: parsed };
  }
  function readState(storage, key, { onCorrupted } = {}) {
    let raw;
    try {
      raw = storage.getItem(key);
    } catch (error) {
      if (onCorrupted) onCorrupted({ reason: "read-failed", error });
      return null;
    }
    if (!raw) return null;
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      if (onCorrupted) onCorrupted({ reason: "json-parse-failed", error });
      return null;
    }
    const result = validatePersistedState(parsed);
    if (!result.valid) {
      if (onCorrupted) onCorrupted({ reason: result.reason });
      return null;
    }
    result.state.items = (result.state.items || []).map((item) => withMediaTypeAliases(item));
    if (!result.state.persistLevel) result.state.persistLevel = "full";
    if (result.state.broadcast && typeof result.state.broadcast === "object") {
      if (!Array.isArray(result.state.broadcast.pages)) result.state.broadcast.pages = [];
    }
    if (result.state.backup && typeof result.state.backup === "object") {
      if (!Array.isArray(result.state.backup.tasks)) result.state.backup.tasks = [];
    }
    return result.state;
  }
  function truncateChars(value, max) {
    const chars = Array.from(String(value ?? ""));
    if (chars.length <= max) return chars.join("");
    return chars.slice(0, max).join("");
  }
  function slimItem(item, level) {
    if (level === "full") return item;
    const isBroadcast = resolveItemMediaType(item) === "broadcast";
    if (level === "minimal") {
      const out2 = {};
      MINIMAL_FIELDS.forEach((field) => {
        if (item[field] === void 0) return;
        if (field === "title") {
          out2.title = truncateChars(String(item.title), MINIMAL_TITLE_MAX);
          return;
        }
        if (field === "link") {
          out2.link = truncateChars(String(item.link), 120);
          return;
        }
        if (field === "fetchError") {
          out2.fetchError = truncateChars(String(item.fetchError), MINIMAL_ERROR_MAX);
          return;
        }
        out2[field] = item[field];
      });
      if (isBroadcast && item.bodyMarkdown) {
        const cap = BROADCAST_BODY_KEEP.minimal;
        const body = String(item.bodyMarkdown);
        out2.bodyMarkdown = truncateChars(body, cap);
        if (out2.bodyMarkdown.length < body.length) out2[BROADCAST_BODY_TRUNCATED_FIELD] = true;
      }
      out2.persistLevel = "minimal";
      return out2;
    }
    const out = {};
    Object.keys(item).forEach((field) => {
      if (LITE_EXCLUDED_FIELDS.includes(field)) {
        if (isBroadcast && field === "bodyMarkdown" && item.bodyMarkdown) {
          const cap = BROADCAST_BODY_KEEP.lite;
          const body = String(item.bodyMarkdown);
          out.bodyMarkdown = truncateChars(body, cap);
          if (out.bodyMarkdown.length < body.length) out[BROADCAST_BODY_TRUNCATED_FIELD] = true;
        }
        return;
      }
      out[field] = item[field];
    });
    out.persistLevel = "lite";
    return out;
  }
  var FLOW_PAGE_KEEP = { full: 60, lite: 4, minimal: 3 };
  function toPersistedFlow(flow, level = "full") {
    if (!flow || typeof flow !== "object") return null;
    const keep = FLOW_PAGE_KEEP[level] ?? FLOW_PAGE_KEEP.full;
    const pages = Array.isArray(flow.pages) ? flow.pages.slice(-keep) : [];
    const out = { pages };
    if (flow.filter) out.filter = flow.filter;
    if (flow.filterLabel) out.filterLabel = flow.filterLabel;
    if (flow.stoppedReason) out.stoppedReason = flow.stoppedReason;
    return out;
  }
  var BACKUP_TASK_FIELDS = ["key", "label", "kind", "media", "mode", "host", "path", "people", "url", "status", "pages", "items", "added", "duplicates", "failedPages", "error", "stoppedBy", "startedAt", "finishedAt"];
  var BACKUP_TASK_FIELDS_SLIM = ["key", "media", "mode", "url", "status", "pages", "items", "added", "duplicates", "failedPages", "error", "stoppedBy"];
  function toPersistedBackup(backup, level = "full") {
    if (!backup || typeof backup !== "object") return null;
    if (!Array.isArray(backup.tasks)) return null;
    const fields = level === "full" ? BACKUP_TASK_FIELDS : BACKUP_TASK_FIELDS_SLIM;
    const tasks = backup.tasks.map((t) => {
      if (!t || typeof t !== "object") return null;
      const out2 = {};
      for (const field of fields) if (t[field] !== void 0) out2[field] = t[field];
      return out2;
    }).filter(Boolean);
    const out = { tasks };
    if (backup.scope && typeof backup.scope === "object") out.scope = backup.scope;
    if (backup.filter) out.filter = backup.filter;
    if (backup.filterLabel) out.filterLabel = backup.filterLabel;
    if (backup.startedAt) out.startedAt = backup.startedAt;
    if (backup.skippedByFilter) out.skippedByFilter = Number(backup.skippedByFilter) || 0;
    return out;
  }
  function toPersistedState(state, level = "full") {
    const items = (state.items || []).map((item) => slimItem(item, level));
    const flow = toPersistedFlow(state.broadcast, level);
    const backup = toPersistedBackup(state.backup, level);
    return {
      runId: state.runId,
      sourceId: state.sourceId,
      media: state.media,
      mode: state.mode,
      createdAt: state.createdAt,
      updatedAt: state.updatedAt || (/* @__PURE__ */ new Date()).toISOString(),
      items,
      visitedStarts: [...state.visitedStarts || []],
      persistLevel: level,
      storageWarning: state.storageWarning || "",
      // 广播流程专用（时间筛选 + 早停证据）；其它流程这里是 undefined，字段直接不写
      ...flow ? { broadcast: flow } : {},
      // 一键备份专用（任务表 + 范围 + 时间筛选）；其它流程是 null → 不写字段，旧存档形状不变
      ...backup ? { backup } : {}
    };
  }
  function isQuotaError(error) {
    const name = String(error && error.name || "");
    const message = String(error && error.message || error || "");
    return name === "QuotaExceededError" || name === "NS_ERROR_DOM_QUOTA_REACHED" || /quota|storage.*full|exceed/i.test(message);
  }
  function persistState(storage, key, state, { levels = PERSIST_LEVELS, logger = null } = {}) {
    const attempts = [];
    let lastRejectedBytes = 0;
    for (const level of levels) {
      const payload = toPersistedState(state, level);
      let serialized;
      try {
        serialized = JSON.stringify(payload);
      } catch (error2) {
        attempts.push({ level, ok: false, stage: "stringify", error: error2 });
        continue;
      }
      if (lastRejectedBytes > 0 && serialized.length >= lastRejectedBytes) {
        attempts.push({ level, ok: false, stage: "skip", bytes: serialized.length, reason: "not-smaller" });
        continue;
      }
      try {
        storage.setItem(key, serialized);
        attempts.push({ level, ok: true, stage: "setItem", bytes: serialized.length });
        state.persistLevel = level;
        if (logger && level !== "full") {
          logger("persist-degraded", `\u8FDB\u5EA6\u4EE5 ${level} \u6863\u4FDD\u5B58\uFF08${serialized.length} \u5B57\u8282\uFF09`);
        }
        return { ok: true, level, bytes: serialized.length, attempts };
      } catch (error2) {
        lastRejectedBytes = Math.max(lastRejectedBytes, serialized.length);
        attempts.push({
          level,
          ok: false,
          stage: "setItem",
          bytes: serialized.length,
          error: error2,
          quota: isQuotaError(error2)
        });
        if (!isQuotaError(error2) && level === "full") {
        }
        continue;
      }
    }
    const last = attempts[attempts.length - 1];
    const error = last ? last.error : new Error("localStorage \u4E0D\u53EF\u7528");
    if (logger) logger("persist-failed", `\u8FDB\u5EA6\u65E0\u6CD5\u4FDD\u5B58\uFF1A${String(error && error.message ? error.message : error)}`);
    return { ok: false, level: null, error, attempts, quota: attempts.some((a) => a.quota) };
  }
  function removeState(storage, key, { logger = null } = {}) {
    try {
      storage.removeItem(key);
      return { ok: true };
    } catch (error) {
      if (logger) logger("clear-failed", String(error && error.message || error));
      return { ok: false, error };
    }
  }
  function enumerateStorageKeys(storage) {
    if (!storage) return [];
    if (typeof storage.keys === "function") {
      try {
        return Array.from(storage.keys() || []).map(String);
      } catch (_) {
      }
    }
    if (typeof storage.key === "function" && typeof storage.length === "number") {
      const out = [];
      for (let i = 0; i < storage.length; i += 1) {
        const k = storage.key(i);
        if (k != null) out.push(String(k));
      }
      return out;
    }
    return [];
  }
  function listStateKeys(storage) {
    return enumerateStorageKeys(storage).filter((k) => String(k).startsWith(`${STORAGE_PREFIX}:`)).filter((k) => !PREF_BLACKLIST.includes(String(k).slice(STORAGE_PREFIX.length + 1)));
  }
  var PREF_BLACKLIST = ["panel-collapsed", "overlay-collapsed", "field-prefs", "format-prefs"];
  function createCheckpointPolicy({
    itemInterval = CHECKPOINT_ITEM_INTERVAL,
    timeIntervalMs = CHECKPOINT_TIME_INTERVAL_MS,
    now = () => Date.now()
  } = {}) {
    let lastWrittenAt = 0;
    let lastWrittenCount = -1;
    let writes = 0;
    return {
      shouldWrite(processedCount) {
        const count = Number(processedCount) || 0;
        if (lastWrittenCount < 0) return true;
        if (count - lastWrittenCount >= itemInterval) return true;
        return now() - lastWrittenAt >= timeIntervalMs;
      },
      markWritten(processedCount) {
        lastWrittenAt = now();
        lastWrittenCount = Number(processedCount) || 0;
        writes += 1;
      },
      stats() {
        return { writes, lastWrittenAt, lastWrittenCount };
      },
      reset() {
        lastWrittenAt = 0;
        lastWrittenCount = -1;
        writes = 0;
      }
    };
  }
  function createSerializedTask(task) {
    if (typeof task !== "function") throw new TypeError("createSerializedTask \u9700\u8981\u51FD\u6570");
    let running = false;
    let hasTrailing = false;
    let trailingArg;
    let started = 0;
    let completed = 0;
    let coalesced = 0;
    let lastError = null;
    const drain = async () => {
      while (hasTrailing) {
        const arg = trailingArg;
        hasTrailing = false;
        trailingArg = void 0;
        try {
          const r = task(arg);
          if (r && typeof r.then === "function") await r;
          completed += 1;
        } catch (error) {
          lastError = String(error && error.message || error);
        }
      }
      running = false;
    };
    let chain = Promise.resolve();
    return {
      run(arg) {
        started += 1;
        if (running && hasTrailing) coalesced += 1;
        trailingArg = arg;
        hasTrailing = true;
        if (!running) {
          running = true;
          chain = drain();
        }
        return chain.then(() => void 0);
      },
      pending: () => hasTrailing || running,
      stats: () => ({ started, completed, coalesced, lastError })
    };
  }

  // src/list-scope.mjs
  var LIST_CONTAINER_SELECTORS = Object.freeze([
    "ul.item-list",
    ".grid-view",
    "#doulist-Items",
    ".doulist-items",
    ".doulist-item",
    "#content .article",
    "#content .item",
    "div.items"
  ]);
  var SUBJECT_ANCHOR_SELECTOR = 'a[href*="/subject/"]';
  var ITEM_CONTAINER_SELECTOR = [
    ".item",
    ".doulist-item",
    ".subject-item",
    ".grid-view > div",
    ".article > div"
  ].join(", ");
  function uniqueElements(list) {
    const seen = /* @__PURE__ */ new Set();
    const out = [];
    for (const el of list) {
      if (!el || seen.has(el)) continue;
      seen.add(el);
      out.push(el);
    }
    return out;
  }
  function isPageLevel(el, doc) {
    if (!el) return true;
    if (el === doc || el === doc.body || el === doc.documentElement) return true;
    if (el === doc.getElementById("aside") || el === doc.getElementById("footer")) return true;
    return false;
  }
  function pickListScope(root, options = {}) {
    const { selectors = LIST_CONTAINER_SELECTORS, anchorSelector = SUBJECT_ANCHOR_SELECTOR } = options;
    if (!root || typeof root.querySelectorAll !== "function") {
      return { anchors: [], container: null, containers: [], selector: null, scannedTotal: 0, droppedOutside: 0, scoped: false };
    }
    const doc = root.ownerDocument || root;
    const all = uniqueElements(Array.from(root.querySelectorAll(anchorSelector)));
    const allSet = new Set(all);
    let best = null;
    for (const selector of selectors) {
      const nodes = uniqueElements(Array.from(root.querySelectorAll(selector))).filter((el) => !isPageLevel(el, doc));
      if (!nodes.length) continue;
      const anchorsIn = [];
      for (const node of nodes) {
        for (const a of node.querySelectorAll(anchorSelector)) {
          if (allSet.has(a)) anchorsIn.push(a);
        }
      }
      const uniq = uniqueElements(anchorsIn);
      if (!uniq.length) continue;
      if (!best || uniq.length > best.count) {
        best = { selector, containers: nodes, anchors: uniq, count: uniq.length };
      }
    }
    if (!best) {
      return {
        anchors: all,
        container: null,
        containers: [],
        selector: null,
        scannedTotal: all.length,
        droppedOutside: 0,
        scoped: false
      };
    }
    const order = /* @__PURE__ */ new Map();
    all.forEach((el, i) => order.set(el, i));
    const ordered = best.anchors.slice().sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
    return {
      anchors: ordered,
      container: best.containers[0] || null,
      containers: best.containers,
      selector: best.selector,
      scannedTotal: all.length,
      droppedOutside: all.length - ordered.length,
      scoped: true
    };
  }
  function describeListScope(scope) {
    if (!scope || !scope.scoped) {
      return "\u672A\u8BC6\u522B\u5230\u5217\u8868\u5BB9\u5668\uFF0C\u5DF2\u6309\u5168\u9875\u63D0\u53D6\uFF08\u53EF\u80FD\u5305\u542B\u4FA7\u680F\u63A8\u8350\uFF09";
    }
    const base = `\u5217\u8868\u5BB9\u5668\uFF1A${scope.selector}\uFF0C\u6761\u76EE\u94FE\u63A5 ${scope.anchors.length} \u4E2A`;
    return scope.droppedOutside > 0 ? `${base}\uFF0C\u5FFD\u7565\u5BB9\u5668\u5916 ${scope.droppedOutside} \u4E2A` : base;
  }
  function countDistinctSubjects(node) {
    if (!node || !node.querySelectorAll) return 0;
    const ids = /* @__PURE__ */ new Set();
    for (const a of node.querySelectorAll(SUBJECT_ANCHOR_SELECTOR)) {
      const m = String(a.getAttribute("href") || "").match(/subject\/(\d+)/);
      if (m) ids.add(m[1]);
    }
    return ids.size;
  }
  function findItemContainer(anchor, doc = anchor && anchor.ownerDocument || null) {
    if (!anchor || !anchor.matches) return anchor || null;
    const body = doc && doc.body ? doc.body : null;
    let nearestLi = null;
    let cur = anchor;
    while (cur && cur !== body) {
      if (cur.matches) {
        if (cur.matches(ITEM_CONTAINER_SELECTOR)) {
          if (countDistinctSubjects(cur) <= 1) return cur;
        }
        if (!nearestLi && cur.matches("li")) nearestLi = cur;
      }
      cur = cur.parentElement;
    }
    return nearestLi || anchor;
  }

  // src/update-channel.mjs
  var RAW_BASE = "https://raw.githubusercontent.com/BrainEno/douban-books-movies-music-exporter/";
  var OFFICIAL_HOSTS = ["raw.githubusercontent.com", "github.com"];
  var JSDELIVR_BASE = "https://cdn.jsdelivr.net/gh/BrainEno/douban-books-movies-music-exporter@";
  function readMetaDirective(headerText, directive) {
    const block = String(headerText || "").match(/\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
    if (!block) return "";
    const esc = String(directive).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const m = block[1].match(new RegExp("^// " + esc + "\\s+(.+?)\\s*$", "m"));
    return m ? m[1].trim() : "";
  }
  function compareVersions(a, b) {
    const parts = (v) => String(v || "").trim().replace(/^v/i, "").split(".").map((n) => {
      const num = parseInt(n, 10);
      return Number.isFinite(num) ? num : 0;
    });
    const left = parts(a);
    const right = parts(b);
    const len = Math.max(left.length, right.length);
    for (let i = 0; i < len; i += 1) {
      const l = left[i] || 0;
      const r = right[i] || 0;
      if (l > r) return 1;
      if (l < r) return -1;
    }
    return 0;
  }
  function describeInstallChannel(info) {
    const meta = info || {};
    const version = String(meta.version || "").trim();
    const updateUrl = String(meta.updateUrl || "").trim();
    const downloadUrl = String(meta.downloadUrl || "").trim();
    if (!updateUrl && !downloadUrl) {
      return {
        canAutoUpdate: false,
        kind: "manual",
        version,
        updateUrl: "",
        downloadUrl: "",
        // 与 docs/REPORT-ROUND12-PLAN.md T2 的文案对齐：先说后果，再给解法
        label: "\u624B\u52A8\u7C98\u8D34\u5B89\u88C5\uFF08\u4E0D\u4F1A\u81EA\u52A8\u66F4\u65B0\uFF09",
        detail: "\u8FD9\u4EFD\u662F\u65B0\u5EFA\u811A\u672C\u7C98\u8D34\u8FDB\u6765\u7684\uFF0C\u6CA1\u6709\u7ED1\u5B9A\u66F4\u65B0\u6E90\uFF0C\u4EE5\u540E\u6BCF\u6B21\u53D1\u7248\u90FD\u5F97\u518D\u7C98\u4E00\u6B21\u3002\u7528\u4E0B\u9762\u7684\u5B89\u88C5\u94FE\u63A5\u91CD\u88C5\u4E00\u6B21\u5C31\u80FD\u81EA\u52A8\u8DDF\u8FDB\uFF08\u5BFC\u51FA\u65B9\u6848\u3001\u65AD\u70B9\u5B58\u6863\u90FD\u4E0D\u4F1A\u4E22\uFF09\u3002"
      };
    }
    let host = "";
    try {
      host = new URL(updateUrl || downloadUrl).host;
    } catch (_) {
      host = "";
    }
    const official = OFFICIAL_HOSTS.includes(host);
    const checksMeta = /\.meta\.js(?:\?|$)/.test(updateUrl);
    if (official) {
      return {
        canAutoUpdate: true,
        kind: "official",
        version,
        host,
        updateUrl,
        downloadUrl,
        metaChannel: checksMeta,
        label: "\u5DF2\u7ED1\u5B9A GitHub \u66F4\u65B0\u6E90",
        detail: checksMeta ? "\u66F4\u65B0\u68C0\u67E5\u53EA\u62C9\u51E0\u767E\u5B57\u8282\u7684\u5934\u90E8\uFF0C\u6709\u65B0\u7248\u624D\u4E0B\u8F7D\u5168\u6587\u3002" : "\u66F4\u65B0\u6E90\u6307\u5411\u5168\u6587\u4EA7\u7269\uFF08\u6BD4\u5934\u90E8\u66F4\u8D39\u6D41\u91CF\uFF0C\u4F46\u540C\u6837\u80FD\u81EA\u52A8\u66F4\u65B0\uFF09\u3002"
      };
    }
    return {
      canAutoUpdate: true,
      kind: "third-party",
      version,
      host,
      updateUrl,
      downloadUrl,
      metaChannel: checksMeta,
      label: "\u7B2C\u4E09\u65B9\u6E20\u9053\uFF1A" + (host || "\u672A\u77E5\u5730\u5740"),
      detail: "\u80FD\u81EA\u52A8\u66F4\u65B0\uFF0C\u4F46\u66F4\u65B0\u6E90\u4E0D\u5728\u4ED3\u5E93\u76F4\u94FE\u4E0A\uFF0C\u662F\u5426\u51C6\u65F6\u53D6\u51B3\u4E8E\u90A3\u4E2A\u6258\u7BA1\u5E73\u53F0\u3002"
    };
  }
  function formatUpdateCheck(result) {
    const r = result || {};
    if (r.status === "current") {
      return {
        tone: "ok",
        text: `\u5DF2\u662F\u6700\u65B0\u7248\uFF08v${r.version}\uFF09`
      };
    }
    if (r.status === "ahead") {
      return {
        tone: "warn",
        text: `\u7EBF\u4E0A\u6700\u65B0\u53EA\u6709 v${r.latest}\uFF0C\u4F4E\u4E8E\u5F53\u524D v${r.version}\uFF08\u672C\u5730\u6784\u5EFA\u6216\u4ED3\u5E93\u5206\u652F\u843D\u540E\uFF0C\u4E0D\u662F\u9519\u8BEF\uFF09\u3002`
      };
    }
    if (r.status === "available") {
      return {
        tone: "new",
        text: `\u53D1\u73B0\u65B0\u7248 v${r.latest}\uFF08\u5F53\u524D v${r.version}\uFF09\u2014\u2014 \u70B9\u300C\u5347\u7EA7\u300D\u7531\u7BA1\u7406\u5668\u5B8C\u6210\u5B89\u88C5\uFF0C\u6211\u4EEC\u4E0D\u4F1A\u81EA\u5DF1\u6539\u4EE3\u7801\u3002`,
        downloadUrl: r.downloadUrl || ""
      };
    }
    const reason = r.reason || (r.httpStatus ? `HTTP ${r.httpStatus}` : "\u672A\u77E5\u539F\u56E0");
    return {
      tone: "error",
      failed: true,
      text: `\u68C0\u67E5\u66F4\u65B0\u5931\u8D25\uFF08${reason}\uFF09\u2014\u2014 \u8FD9\u4E0D\u4EE3\u8868\u5DF2\u662F\u6700\u65B0\u3002\u53EF\u80FD\u662F\u7F51\u7EDC / \u88AB\u5899\uFF0C\u6362\u4E0B\u9762\u7684\u5907\u7528\u5730\u5740\u518D\u8BD5\u3002`,
      fallbacks: r.fallbacks || []
    };
  }
  function updateFallbacks() {
    return [
      { label: "jsDelivr \u955C\u50CF\uFF08\u56FD\u5185\u66F4\u7A33\uFF09", url: `${JSDELIVR_BASE}main/script.user.js` },
      { label: "GitHub \u53D1\u5E03\u9875\uFF08\u60F3\u7559\u5728\u67D0\u4E00\u7248\uFF09", url: "https://github.com/BrainEno/douban-books-movies-music-exporter/releases" }
    ];
  }

  // src/platform-bridge.mjs
  var EXT_FETCH_MESSAGE_TYPE = "DBX_FETCH_TEXT";
  function isExtensionRuntime(env = globalThis) {
    try {
      const rt = env && env.chrome && env.chrome.runtime;
      return Boolean(rt && typeof rt.id === "string" && rt.id.length > 0 && typeof rt.sendMessage === "function");
    } catch (_) {
      return false;
    }
  }
  function getExtensionVersion(fallback = "", env = globalThis) {
    try {
      if (!isExtensionRuntime(env)) return fallback;
      const manifest = typeof env.chrome.runtime.getManifest === "function" ? env.chrome.runtime.getManifest() : null;
      return manifest && manifest.version || fallback;
    } catch (_) {
      return fallback;
    }
  }
  function sendExtensionFetch(options, env = globalThis) {
    const {
      url,
      timeoutMs = 25e3,
      anonymous = false,
      headers = {}
    } = options || {};
    return new Promise((resolve, reject) => {
      if (!isExtensionRuntime(env)) {
        reject(new Error("extension runtime unavailable"));
        return;
      }
      const runtime = env.chrome.runtime;
      const payload = {
        type: EXT_FETCH_MESSAGE_TYPE,
        url: String(url || ""),
        timeoutMs: Number(timeoutMs) || 25e3,
        anonymous: Boolean(anonymous),
        headers: headers && typeof headers === "object" ? headers : {}
      };
      const handleResponse = (res) => {
        const lastErr = runtime.lastError;
        if (lastErr) {
          reject(new Error(lastErr.message || "extension message error"));
          return;
        }
        if (!res || typeof res !== "object") {
          reject(new Error("extension empty response"));
          return;
        }
        if (!res.ok) {
          if (res.timeout) {
            reject(new Error("extension fetch timeout"));
            return;
          }
          const status = Number(res.status) || 0;
          if (status > 0) {
            const retry = res.retryAfter ? ` retry-after:${res.retryAfter}` : "";
            reject(Object.assign(new Error(`HTTP ${status}${retry}`), { httpStatus: status }));
            return;
          }
          reject(new Error(res.error || "extension fetch error"));
          return;
        }
        resolve({
          status: Number(res.status) || 200,
          text: String(res.text || ""),
          retryAfter: res.retryAfter || "",
          finalUrl: res.finalUrl || payload.url
        });
      };
      try {
        const maybePromise = runtime.sendMessage(payload, handleResponse);
        if (maybePromise && typeof maybePromise.catch === "function") {
          maybePromise.catch(() => {
          });
        }
      } catch (err) {
        reject(err instanceof Error ? err : new Error(String(err || "extension sendMessage error")));
      }
    });
  }

  // src/fetch-scheduler.mjs
  var SCHEDULER_DEFAULTS = Object.freeze({
    // 同时处于「已发出、未返回」状态的请求数上限。
    // 2 是刻意保守的值：1 等于退回旧行为，>3 对豆瓣这种站点收益递减而风控风险上升。
    concurrency: 2,
    // 两次「请求发起」之间的最小间隔（毫秒），对应旧实现的 RATE_LIMIT_MS。
    minStartIntervalMs: 2e3,
    // 抖动比例：实际间隔 = min × (1 + ratio × random())，**只加不减**。
    // 固定间隔是最容易被风控识别的特征，加正向抖动打散节奏又不会突破限速下限。
    jitterRatio: 0.25
  });
  var ITEM_STATUS = Object.freeze({
    COMPLETED: "completed",
    // worker 正常返回
    FAILED: "failed",
    // worker 抛错（含被判定为可重试后仍失败）
    SKIPPED: "skipped",
    // 按 shouldSkip 判定无需处理（例如已 completed）
    NOT_STARTED: "notStarted"
    // 取消 / 熔断导致从未派发
  });
  var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
  function createCancellationToken() {
    let cancelled = false;
    let reason = "";
    const listeners = [];
    return {
      get cancelled() {
        return cancelled;
      },
      get reason() {
        return reason;
      },
      /** 幂等：重复取消保留第一次的原因，便于日志里追溯用户到底点了几次 */
      cancel(why = "cancelled") {
        if (cancelled) return false;
        cancelled = true;
        reason = String(why);
        for (const fn of listeners) {
          try {
            fn(reason);
          } catch (_) {
          }
        }
        return true;
      },
      onCancel(fn) {
        if (typeof fn === "function") listeners.push(fn);
        if (cancelled) {
          try {
            fn(reason);
          } catch (_) {
          }
        }
        return () => {
          const i = listeners.indexOf(fn);
          if (i >= 0) listeners.splice(i, 1);
        };
      },
      throwIfCancelled() {
        if (cancelled) {
          const err = new Error(`cancelled:${reason}`);
          err.cancelled = true;
          throw err;
        }
      }
    };
  }
  function createRateGate(options = {}) {
    const opts = { ...SCHEDULER_DEFAULTS, ...options };
    const random = typeof opts.random === "function" ? opts.random : Math.random;
    const now = typeof opts.now === "function" ? opts.now : (() => Date.now());
    const sleep = typeof opts.sleep === "function" ? opts.sleep : defaultSleep;
    const minInterval = Math.max(0, Number(opts.minStartIntervalMs) || 0);
    const jitterRatio = Math.min(Math.max(0, Number(opts.jitterRatio) || 0), 1);
    let lastScheduledAt = null;
    let scheduledCount = 0;
    let totalWaitedMs = 0;
    const schedule = () => {
      const current = now();
      const jitter = jitterRatio > 0 ? Math.round(minInterval * jitterRatio * random()) : 0;
      const scheduledAt = lastScheduledAt === null ? current : Math.max(current, lastScheduledAt + minInterval + jitter);
      lastScheduledAt = scheduledAt;
      scheduledCount += 1;
      const waitMs = Math.max(0, scheduledAt - current);
      totalWaitedMs += waitMs;
      return { scheduledAt, waitMs, index: scheduledCount };
    };
    const acquire = async () => {
      const info = schedule();
      if (info.waitMs > 0) await sleep(info.waitMs);
      return info;
    };
    return {
      schedule,
      acquire,
      nextAllowedAt: () => lastScheduledAt,
      stats: () => ({ scheduledCount, totalWaitedMs, nextAllowedAt: lastScheduledAt }),
      /** 熔断/取消后把排队时刻清零：下一轮不该被上一轮的积压影响 */
      reset: () => {
        lastScheduledAt = null;
        scheduledCount = 0;
        totalWaitedMs = 0;
      }
    };
  }
  function createProgress(total) {
    const totalItems = Math.max(0, Number(total) || 0);
    let done = 0;
    let succeeded = 0;
    let failed = 0;
    const startedAt = Date.now();
    return {
      get total() {
        return totalItems;
      },
      get done() {
        return done;
      },
      get succeeded() {
        return succeeded;
      },
      get failed() {
        return failed;
      },
      tick(outcome) {
        done += 1;
        if (outcome === ITEM_STATUS.COMPLETED || outcome === ITEM_STATUS.SKIPPED) succeeded += 1;
        else if (outcome === ITEM_STATUS.FAILED) failed += 1;
        return done;
      },
      percent() {
        if (totalItems === 0) return 0;
        return Math.min(100, Math.round(done / totalItems * 100));
      },
      /** 简单线性 ETA：用已完成条目的平均耗时外推剩余条目 */
      etaMs() {
        if (done === 0 || done >= totalItems) return 0;
        const avg = (Date.now() - startedAt) / done;
        return Math.round(avg * (totalItems - done));
      },
      snapshot() {
        return {
          total: totalItems,
          done,
          succeeded,
          failed,
          percent: this.percent(),
          etaMs: this.etaMs()
        };
      }
    };
  }
  async function runPool(config = {}) {
    const {
      items = [],
      worker,
      concurrency = SCHEDULER_DEFAULTS.concurrency,
      rateGate = null,
      token = null,
      isBlocked = null,
      shouldSkip = null,
      onItemSettled = null,
      onDispatch = null,
      blockedReason = "blocked",
      sleep = defaultSleep
    } = config;
    if (typeof worker !== "function") {
      throw new TypeError("runPool \u9700\u8981 worker \u51FD\u6570");
    }
    const lanes = Math.max(1, Math.min(Number(concurrency) || 1, items.length || 1));
    const results = new Array(items.length);
    let cursor = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    const startedAt = Date.now();
    const counters = { completed: 0, failed: 0, skipped: 0, notStarted: 0 };
    const resolveBlockedReason = () => typeof blockedReason === "function" ? String(blockedReason()) : String(blockedReason);
    const stopReason = () => {
      if (token && token.cancelled) return `cancelled:${token.reason}`;
      if (typeof isBlocked === "function" && isBlocked()) return resolveBlockedReason();
      return null;
    };
    const settle = (index, result) => {
      results[index] = result;
      counters[result.status] = (counters[result.status] || 0) + 1;
      if (typeof onItemSettled === "function") {
        try {
          onItemSettled(result, index);
        } catch (_) {
        }
      }
    };
    const laneLoop = async (laneId) => {
      while (true) {
        const reason = stopReason();
        if (reason) {
          break;
        }
        const index = cursor++;
        if (index >= items.length) break;
        const item = items[index];
        if (typeof shouldSkip === "function" && shouldSkip(item, index)) {
          settle(index, { index, item, status: ITEM_STATUS.SKIPPED, value: item, reason: "already-done" });
          continue;
        }
        let gateInfo = null;
        if (rateGate) {
          gateInfo = await rateGate.acquire();
          const reason2 = stopReason();
          if (reason2) {
            settle(index, {
              index,
              item,
              status: ITEM_STATUS.NOT_STARTED,
              value: item,
              reason: reason2,
              dispatchedAt: gateInfo.scheduledAt
            });
            break;
          }
        }
        if (typeof onDispatch === "function") {
          try {
            onDispatch({ item, index, laneId, scheduledAt: gateInfo ? gateInfo.scheduledAt : null, waitedMs: gateInfo ? gateInfo.waitMs : 0 });
          } catch (_) {
          }
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const dispatchedAt = gateInfo ? gateInfo.scheduledAt : null;
        try {
          const value = await worker(item, index);
          settle(index, { index, item, status: ITEM_STATUS.COMPLETED, value, dispatchedAt });
        } catch (error) {
          settle(index, {
            index,
            item,
            status: ITEM_STATUS.FAILED,
            value: item,
            dispatchedAt,
            error: String(error && error.message || error || "unknown error")
          });
        } finally {
          inFlight -= 1;
        }
      }
    };
    const laneCount = Math.max(1, lanes);
    await Promise.all(
      Array.from({ length: laneCount }, (_, i) => laneLoop(i)).map(
        (p) => (
          // 泳道本身若因编程错误抛出，也要保证 runPool 不 reject（契约 S.4）
          p.catch(() => void 0)
        )
      )
    );
    for (let i = 0; i < items.length; i++) {
      if (!results[i]) {
        results[i] = {
          index: i,
          item: items[i],
          status: ITEM_STATUS.NOT_STARTED,
          value: items[i],
          reason: stopReason() || "not-dispatched"
        };
        counters.notStarted += 1;
      }
    }
    return {
      results,
      stats: {
        total: items.length,
        laneCount,
        maxInFlight,
        ...counters,
        elapsedMs: Date.now() - startedAt,
        stoppedReason: stopReason()
      }
    };
  }
  function poolResultsToItems(results, overrides = {}) {
    const { notStartedError, failedTransformer } = overrides;
    return results.map((r) => {
      if (r.status === ITEM_STATUS.COMPLETED) return r.value;
      if (r.status === ITEM_STATUS.SKIPPED) return r.item;
      if (r.status === ITEM_STATUS.FAILED) {
        const base = { ...r.item, fetchStatus: "failed", fetchError: r.error };
        return typeof failedTransformer === "function" ? failedTransformer(base, r) : base;
      }
      return {
        ...r.item,
        fetchStatus: "pending",
        fetchError: typeof notStartedError === "function" ? notStartedError(r) : notStartedError || r.reason || "\u672A\u6293\u53D6"
      };
    });
  }

  // src/.temp_entry.js
  (function() {
    "use strict";
    const EXPORT_FLAG_PARAM = "dexport";
    const EXPORT_FLAG_LEGACY_PARAM = "douban_media_export";
    const RATE_LIMIT_MS = 2e3;
    const RETRY_TIMES = 2;
    const DETAIL_CONCURRENCY = SCHEDULER_DEFAULTS.concurrency;
    const DETAIL_JITTER_RATIO = SCHEDULER_DEFAULTS.jitterRatio;
    const SCRIPT_VERSION = true ? "2.10.0" : "0.0.0+dev";
    const FIELD_PREF_VERSION = 2;
    const FIELD_PREF_KEY = getPreferenceKey("fields");
    const FORMAT_PREF_KEY = getPreferenceKey("formats");
    const FORMAT_PREF_VERSION = 2;
    const PROFILES_PREF_KEY = getPreferenceKey("profiles");
    const PROFILE_AUTO_RUN_KEY = getPreferenceKey("profile-auto-run");
    const FORMAT_VALUE_ALIASES = {
      csv: EXPORT_FORMATS.SPREADSHEET,
      excel: EXPORT_FORMATS.XLSX,
      markdown: EXPORT_FORMATS.OBSIDIAN,
      md: EXPORT_FORMATS.OBSIDIAN,
      word: EXPORT_FORMATS.DOCX,
      all: EXPORT_FORMATS.ALL
    };
    const REQUEST_TIMEOUT_MS = 2e4;
    const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1e3;
    const OBJECT_URL_RELEASE_GRACE_MS = 15e3;
    let lastRequestAt = 0;
    let runToken = null;
    let currentRateGate = null;
    let fetchProgress = null;
    const PANEL_COLLAPSED_KEY = getPreferenceKey("panel-collapsed");
    const OVERLAY_COLLAPSED_KEY = getPreferenceKey("overlay-collapsed");
    const DEFAULT_OPTION = "\u4E0D\u533A\u5206";
    const MEDIA = {
      book: {
        key: "book",
        host: "book.douban.com",
        collectText: "\u5BFC\u51FA\u8BFB\u8FC7\u7684\u4E66",
        wishText: "\u5BFC\u51FA\u60F3\u8BFB",
        statusCollect: "\u8BFB\u8FC7",
        statusWish: "\u60F3\u8BFB",
        iconColor: "#42bd56"
      },
      movie: {
        key: "movie",
        host: "movie.douban.com",
        collectText: "\u5BFC\u51FA\u770B\u8FC7\u7684\u7247",
        wishText: "\u5BFC\u51FA\u60F3\u770B",
        statusCollect: "\u770B\u8FC7",
        statusWish: "\u60F3\u770B",
        iconColor: "#f59f00"
      },
      music: {
        key: "music",
        host: "music.douban.com",
        collectText: "\u5BFC\u51FA\u542C\u8FC7\u7684\u789F",
        wishText: "\u5BFC\u51FA\u60F3\u542C",
        statusCollect: "\u542C\u8FC7",
        statusWish: "\u60F3\u542C",
        iconColor: "#2d8cf0"
      },
      mixed: {
        key: "mixed",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355",
        wishText: "\u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355",
        statusCollect: "\u8C46\u5217",
        statusWish: "\u8C46\u5217",
        iconColor: "#8a5a2b"
      },
      note: {
        key: "note",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u6211\u7684\u65E5\u8BB0",
        wishText: "\u5BFC\u51FA\u6211\u7684\u65E5\u8BB0",
        statusCollect: "\u65E5\u8BB0",
        statusWish: "\u65E5\u8BB0",
        iconColor: "#9b59b6"
      },
      // 广播 = 豆瓣「动态」时间线（/people/<user>/statuses）。
      // 它没有"想读/读过"这类状态，所以 collectText 与 wishText 同值，
      // 与 note 一致地占位，避免调用方再写一套分支。
      backup: {
        key: "backup",
        host: "www.douban.com",
        collectText: "\u4E00\u952E\u5168\u91CF\u5907\u4EFD",
        wishText: "\u4E00\u952E\u5168\u91CF\u5907\u4EFD",
        statusCollect: "\u5168\u91CF\u5907\u4EFD",
        statusWish: "\u5168\u91CF\u5907\u4EFD",
        iconColor: "#2c7be5"
      },
      broadcast: {
        key: "broadcast",
        host: "www.douban.com",
        collectText: "\u5BFC\u51FA\u6211\u7684\u5E7F\u64AD",
        wishText: "\u5BFC\u51FA\u6211\u7684\u5E7F\u64AD",
        statusCollect: "\u5E7F\u64AD",
        statusWish: "\u5E7F\u64AD",
        iconColor: "#41ad6c"
      }
    };
    const ACTIVE_OBJECT_URLS = [];
    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    let lastNavigation = "";
    function navigateTo(url, why = "") {
      lastNavigation = url;
      if (typeof window !== "undefined" && typeof window.__dbxOnNavigate === "function") {
        try {
          window.__dbxOnNavigate(url, why);
        } catch (_) {
        }
      }
      location.href = url;
    }
    function isHomepage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/?$/.test(location.pathname);
    }
    function isMediaListPage() {
      return /^(book|movie|music)\.douban\.com$/.test(location.hostname) && /^\/people\/[^/]+\/(collect|wish|do)/.test(location.pathname);
    }
    function isDoulistPage() {
      return location.hostname === "www.douban.com" && /^\/doulist\/\d+\/?/.test(location.pathname);
    }
    function isNoteListPage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/notes\/?/.test(location.pathname);
    }
    function isNotePage() {
      return location.hostname === "www.douban.com" && /^\/note\/\d+\/?/.test(location.pathname);
    }
    function isBroadcastListPage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/statuses\/?/.test(location.pathname);
    }
    function isSupportedExportPage() {
      return isMediaListPage() || isDoulistPage() || isNoteListPage() || isBroadcastListPage() || isBackupRequest();
    }
    function isBackupRequest() {
      const params = new URLSearchParams(location.search);
      return params.get("media") === "backup" && Boolean(getPeopleIdFromUrl() || params.get("source_id"));
    }
    function isExportMode() {
      const params = new URLSearchParams(location.search);
      return params.get(EXPORT_FLAG_PARAM) === "1" || params.get(EXPORT_FLAG_LEGACY_PARAM) === "1";
    }
    function getPeopleIdFromUrl() {
      const match = location.pathname.match(/\/people\/([^/]+)\//);
      return match ? match[1] : "";
    }
    function getDoulistIdFromUrl() {
      const match = location.pathname.match(/\/doulist\/(\d+)\/?/);
      return match ? match[1] : "";
    }
    function getCurrentStart() {
      const params = new URLSearchParams(location.search);
      return Number(params.get("start") || "0");
    }
    function getBroadcastPageCursor() {
      const params = new URLSearchParams(location.search);
      const rawStart = params.get("start");
      if (rawStart !== null && rawStart !== "") return Number(rawStart) || 0;
      for (const key of ["p", "page", "pn", "offset"]) {
        const value = params.get(key);
        if (value !== null && /^\d+$/.test(value)) return Number(value);
      }
      const dbx = params.get("dbx_page");
      if (dbx !== null && /^\d+$/.test(dbx)) return Number(dbx);
      return 0;
    }
    function getMediaTypeFromHost() {
      if (location.hostname.startsWith("book.")) return "book";
      if (location.hostname.startsWith("movie.")) return "movie";
      if (location.hostname.startsWith("music.")) return "music";
      if (isNoteListPage() || isNotePage()) return "note";
      if (isBroadcastListPage()) return "broadcast";
      return "mixed";
    }
    function getListModeFromUrl() {
      if (isDoulistPage()) return "doulist";
      if (isBackupRequest()) return "full";
      if (isNoteListPage() || isNotePage()) return "note";
      if (isBroadcastListPage()) return "broadcast";
      if (location.pathname.includes("/wish")) return "wish";
      if (location.pathname.includes("/do")) return "do";
      return "collect";
    }
    function getSourceIdFromUrl() {
      if (isDoulistPage()) return `doulist-${getDoulistIdFromUrl()}`;
      return getPeopleIdFromUrl();
    }
    function getExportPayloadFromUrl() {
      const params = new URLSearchParams(location.search);
      return {
        sourceId: params.get("source_id") || getSourceIdFromUrl(),
        media: params.get("media") || getMediaTypeFromHost(),
        // P1-15：本脚本的状态键放在 export_mode，保留豆瓣原生的 mode=list 视图参数
        mode: params.get("export_mode") || params.get("mode") || getListModeFromUrl(),
        format: params.get("format") || EXPORT_FORMATS.ALL
      };
    }
    let storageNotice = "";
    let storageFailureReported = false;
    function logStorage(kind, detail) {
      console.warn(
        "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] " + (kind === "persist-degraded" ? "\u8FDB\u5EA6\u964D\u7EA7\u4FDD\u5B58\uFF1A" : "\u8FDB\u5EA6\u65E0\u6CD5\u4FDD\u5B58\uFF1A") + detail
      );
    }
    function createNewState(sourceId, media, mode) {
      return {
        runId: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        sourceId,
        media,
        mode,
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        updatedAt: (/* @__PURE__ */ new Date()).toISOString(),
        items: [],
        visitedStarts: [],
        persistLevel: "full",
        storageWarning: ""
      };
    }
    function loadState(sourceId, media, mode) {
      return readState(
        localStorage,
        getStorageKey(sourceId, media, mode),
        {
          onCorrupted: (info) => {
            if (info && info.reason && info.reason !== "empty") {
              console.error(
                "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u5B58\u6863\u4E0D\u53EF\u7528\uFF08" + info.reason + "\uFF09\uFF0C\u5C06\u91CD\u65B0\u5F00\u59CB\u3002",
                info.error || ""
              );
            }
          }
        }
      );
    }
    function saveState(sourceId, media, mode, state) {
      const result = persistState(
        localStorage,
        getStorageKey(sourceId, media, mode),
        state,
        { logger: logStorage }
      );
      if (result.ok && result.level === "full") {
        storageNotice = "";
        state.storageWarning = "";
        return result;
      }
      if (result.ok) {
        storageNotice = `\u63D0\u793A\uFF1A\u6D4F\u89C8\u5668\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u8FDB\u5EA6\u5DF2\u4EE5 ${result.level} \u6863\u4FDD\u5B58\uFF08\u5BFC\u51FA\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\uFF09\u3002`;
        state.storageWarning = storageNotice;
      } else {
        storageNotice = "\u63D0\u793A\uFF1A\u6D4F\u89C8\u5668\u5B58\u50A8\u4E0D\u53EF\u7528\uFF0C\u672C\u6B21\u5BFC\u51FA\u65E0\u6CD5\u65AD\u70B9\u7EED\u6293\uFF1B\u5DF2\u6293\u5230\u7684\u6570\u636E\u4ECD\u4F1A\u5B8C\u6574\u5BFC\u51FA\u3002";
        state.storageWarning = storageNotice;
      }
      if (!result.ok && !storageFailureReported) {
        storageFailureReported = true;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u5B58\u6863\u5931\u8D25\uFF08\u5DF2\u7EE7\u7EED\u5BFC\u51FA\uFF0C\u4E0D\u518D\u4E2D\u65AD\uFF09\uFF1A",
          result.error
        );
      }
      return result;
    }
    function clearState(sourceId, media, mode) {
      return removeState(
        localStorage,
        getStorageKey(sourceId, media, mode),
        {
          logger: (kind, detail) => console.error(
            "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u6E05\u9664\u5B58\u6863\u5931\u8D25\uFF1A" + detail
          )
        }
      );
    }
    const OBJECT_URL_TIMERS = /* @__PURE__ */ new Map();
    let objectUrlSeq = 0;
    function registerObjectUrl(url, keepMs) {
      ACTIVE_OBJECT_URLS.push(url);
      const timer = setTimeout(() => releaseObjectUrl(url), keepMs || DOWNLOAD_URL_KEEP_MS);
      OBJECT_URL_TIMERS.set(url, timer);
      return url;
    }
    function releaseObjectUrl(url, graceMs) {
      if (graceMs > 0) {
        if (PENDING_RELEASES.has(url)) return;
        PENDING_RELEASES.add(url);
        setTimeout(() => {
          PENDING_RELEASES.delete(url);
          releaseObjectUrl(url);
        }, graceMs);
        return;
      }
      const timer = OBJECT_URL_TIMERS.get(url);
      if (timer !== void 0) {
        clearTimeout(timer);
        OBJECT_URL_TIMERS.delete(url);
      }
      PENDING_RELEASES.delete(url);
      const index = ACTIVE_OBJECT_URLS.indexOf(url);
      if (index >= 0) ACTIVE_OBJECT_URLS.splice(index, 1);
      try {
        URL.revokeObjectURL(url);
      } catch (_) {
      }
    }
    const PENDING_RELEASES = /* @__PURE__ */ new Set();
    window.addEventListener("beforeunload", () => {
      ACTIVE_OBJECT_URLS.slice().forEach((url) => releaseObjectUrl(url));
      ACTIVE_OBJECT_URLS.length = 0;
    });
    function loadCollapsedState(storageKey, defaultCollapsed = false) {
      try {
        if (typeof GM_getValue === "function") {
          return Boolean(GM_getValue(storageKey, defaultCollapsed));
        }
        const value = localStorage.getItem(storageKey);
        if (value === null) return defaultCollapsed;
        return value === "1";
      } catch (_) {
        return defaultCollapsed;
      }
    }
    function saveCollapsedState(storageKey, collapsed) {
      try {
        if (typeof GM_setValue === "function") {
          GM_setValue(storageKey, Boolean(collapsed));
          return;
        }
        localStorage.setItem(storageKey, collapsed ? "1" : "0");
      } catch (_) {
      }
    }
    function setupCollapsibleBox(container, options) {
      const {
        bodySelector,
        toggleSelector,
        storageKey,
        expandedWidth,
        expandedPadding,
        defaultCollapsed = false
      } = options;
      const body = qs(bodySelector, container);
      const toggle = qs(toggleSelector, container);
      if (!body || !toggle) return;
      const applyState = (collapsed, persist = true) => {
        body.style.display = collapsed ? "none" : "";
        container.style.width = collapsed ? "auto" : expandedWidth;
        container.style.padding = collapsed ? "7px 9px" : expandedPadding;
        container.style.boxShadow = collapsed ? "0 3px 10px rgba(0,0,0,.12)" : container.dataset.expandedShadow;
        toggle.textContent = collapsed ? "\u5C55\u5F00" : "\u6536\u8D77";
        toggle.title = collapsed ? "\u5C55\u5F00\u8C46\u74E3\u5BFC\u51FA\u5DE5\u5177" : "\u6536\u8D77\u8C46\u74E3\u5BFC\u51FA\u5DE5\u5177";
        toggle.setAttribute("aria-expanded", String(!collapsed));
        container.dataset.collapsed = collapsed ? "1" : "0";
        if (persist) saveCollapsedState(storageKey, collapsed);
      };
      toggle.addEventListener("click", () => {
        applyState(container.dataset.collapsed !== "1");
      });
      applyState(loadCollapsedState(storageKey, defaultCollapsed), false);
    }
    const PANEL_FORMAT_OPTIONS = [
      ["all", "\u5168\u90E8\u5BFC\u51FA\uFF08\u8868\u683C CSV + Notion CSV + Excel XLSX + Word DOCX + Obsidian Markdown + JSON\uFF09"],
      ["spreadsheet", "\u53EA\u5BFC\u51FA\u901A\u7528\u8868\u683C CSV"],
      ["notion", "\u53EA\u5BFC\u51FA Notion CSV"],
      ["xlsx", "\u53EA\u5BFC\u51FA Excel XLSX"],
      ["docx", "\u53EA\u5BFC\u51FA Word \u6587\u6863\uFF08\u65E5\u8BB0\u542B\u6B63\u6587\uFF0C\u9002\u5408\u6253\u5370/\u4EA4\u4ED8\uFF09"],
      ["obsidian", "\u53EA\u5BFC\u51FA Obsidian Markdown"],
      ["json", "\u53EA\u5BFC\u51FA\u539F\u59CB JSON"]
    ];
    function labelForFormat(key) {
      const hit = PANEL_FORMAT_OPTIONS.find((pair) => pair[0] === key);
      return hit ? hit[1] : String(key || "");
    }
    function formatSelectOptions() {
      return PANEL_FORMAT_OPTIONS.map(
        (pair) => `        <option value="${pair[0]}"${pair[0] === "all" ? " selected" : ""}>${pair[1]}</option>`
      ).join("\n");
    }
    function createFloatingPanel() {
      let panel = document.getElementById("douban-media-export-panel");
      if (panel) return panel;
      panel = document.createElement("div");
      panel.id = "douban-media-export-panel";
      panel.dataset.expandedShadow = "0 8px 24px rgba(0,0,0,.15)";
      panel.style.cssText = [
        "position:fixed",
        "right:20px",
        "bottom:20px",
        "z-index:999999",
        "background:#fff",
        "border:1px solid #d9d9d9",
        "border-radius:10px",
        `box-shadow:${panel.dataset.expandedShadow}`,
        "padding:12px",
        "width:350px",
        "font-size:13px",
        "line-height:1.5",
        "color:#333",
        "box-sizing:border-box",
        "transition:width .16s ease,padding .16s ease,box-shadow .16s ease"
      ].join(";");
      panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div id="douban-media-export-panel-title" style="font-weight:700;white-space:nowrap;">\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA</div>
        <button id="douban-media-export-panel-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          \u6536\u8D77
        </button>
      </div>
      <div id="douban-media-export-panel-body" style="margin-top:8px;"></div>
      <div id="douban-media-export-panel-foot" data-dbx-diag-foot style="margin-top:10px;border-top:1px solid #eee;padding-top:8px;font-size:12px;color:#666;"></div>
    `;
      document.body.appendChild(panel);
      mountDiagnosticRow(panel);
      mountUpdateRow(panel);
      setupCollapsibleBox(panel, {
        bodySelector: "#douban-media-export-panel-body",
        toggleSelector: "#douban-media-export-panel-toggle",
        storageKey: PANEL_COLLAPSED_KEY,
        expandedWidth: "350px",
        expandedPadding: "12px",
        defaultCollapsed: true
      });
      return panel;
    }
    function ensureOverlay() {
      let overlay = document.getElementById("douban-media-export-overlay");
      if (overlay) return overlay;
      overlay = document.createElement("div");
      overlay.id = "douban-media-export-overlay";
      overlay.dataset.expandedShadow = "0 8px 24px rgba(0,0,0,.18)";
      overlay.style.cssText = [
        "position:fixed",
        "right:20px",
        "bottom:20px",
        "z-index:1000000",
        "width:410px",
        "background:#fff",
        "border:1px solid #d9d9d9",
        "border-radius:12px",
        `box-shadow:${overlay.dataset.expandedShadow}`,
        "padding:14px",
        "font-size:13px",
        "line-height:1.6",
        "color:#333",
        "box-sizing:border-box",
        "transition:width .16s ease,padding .16s ease,box-shadow .16s ease"
      ].join(";");
      overlay.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div style="font-weight:700;white-space:nowrap;">\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA</div>
        <button id="douban-media-export-overlay-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          \u6536\u8D77
        </button>
      </div>
      <div id="douban-media-export-overlay-body" style="margin-top:8px;">
        <div id="douban-media-export-progress" data-dbx-progress-wrap="1" style="display:none;margin-bottom:10px;"></div>
        <div id="douban-media-export-status" style="white-space:pre-wrap;color:#444;"></div>
        <div id="douban-media-export-actions" style="margin-top:10px;"></div>
      </div>
      <div id="douban-media-export-overlay-foot" data-dbx-diag-foot style="margin-top:10px;border-top:1px solid #eee;padding-top:8px;font-size:12px;color:#666;"></div>
    `;
      document.body.appendChild(overlay);
      mountDiagnosticRow(overlay);
      setupCollapsibleBox(overlay, {
        bodySelector: "#douban-media-export-overlay-body",
        toggleSelector: "#douban-media-export-overlay-toggle",
        storageKey: OVERLAY_COLLAPSED_KEY,
        expandedWidth: "410px",
        expandedPadding: "14px"
      });
      return overlay;
    }
    function readOverlayStatus() {
      const el = qs("#douban-media-export-status");
      return el ? String(el.textContent || "") : "";
    }
    function setOverlayStatus(message) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-status", overlay);
      if (el) el.textContent = storageNotice ? `${message}
${storageNotice}` : message;
    }
    const STAGE_PILL_STYLE = {
      done: "background:#e8f8ec;color:#1b7a38;border-color:#b7ebc6;",
      running: "background:#e6f4ff;color:#0958d9;border-color:#91caff;font-weight:600;",
      pending: "background:#f5f5f5;color:#777;border-color:#e5e5e5;",
      partial: "background:#fff7e6;color:#b45309;border-color:#ffd591;",
      failed: "background:#fff1f0;color:#cf1322;border-color:#ffa39e;"
    };
    const STAGE_PILL_MARK = {
      done: "\u2713",
      running: "\u25CF",
      pending: "\u25CB",
      partial: "\u26A0",
      failed: "\u2715"
    };
    function renderOverlayProgress({ phase = "", percent = 0, stages = null, elapsedMs = 0, etaMs = 0, tone = "active" } = {}) {
      const overlay = ensureOverlay();
      const wrap = qs("#douban-media-export-progress", overlay);
      if (!wrap) return;
      const clamped = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
      wrap.style.display = "block";
      wrap.setAttribute("data-dbx-progress-percent", String(clamped));
      wrap.textContent = "";
      const head = document.createElement("div");
      head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;margin-bottom:5px;";
      const left = document.createElement("span");
      left.style.cssText = "font-weight:600;color:#222;";
      left.textContent = phase || "\u6B63\u5728\u5904\u7406";
      const right = document.createElement("span");
      right.style.cssText = "color:#666;font-variant-numeric:tabular-nums;";
      const metaParts = [`${clamped}%`];
      if (elapsedMs > 0) metaParts.push(`\u5DF2\u7528 ${formatDurationClock(elapsedMs)}`);
      if (etaMs > 0) metaParts.push(`\u9884\u8BA1\u5269\u4F59 ${formatDurationClock(etaMs)}`);
      right.textContent = metaParts.join(" \xB7 ");
      head.appendChild(left);
      head.appendChild(right);
      wrap.appendChild(head);
      const track = document.createElement("div");
      track.style.cssText = "width:100%;height:7px;background:#eceff1;border-radius:999px;overflow:hidden;";
      const bar = document.createElement("div");
      const barColor = tone === "warn" ? "#d97706" : tone === "done" ? "#16a34a" : "#00b51d";
      bar.style.cssText = `height:100%;width:${clamped}%;background:${barColor};border-radius:999px;transition:width .2s ease;`;
      track.appendChild(bar);
      wrap.appendChild(track);
      if (Array.isArray(stages) && stages.length) {
        const activeStages = stages.filter((s) => s && s.state !== "skipped");
        if (activeStages.length) {
          const pills = document.createElement("div");
          pills.setAttribute("data-dbx-stage-pills", "1");
          pills.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;margin-top:8px;";
          for (const st of activeStages) {
            const pill = document.createElement("span");
            pill.setAttribute("data-dbx-stage", st.key);
            pill.setAttribute("data-dbx-stage-state", st.state);
            const style = STAGE_PILL_STYLE[st.state] || STAGE_PILL_STYLE.pending;
            pill.style.cssText = `display:inline-flex;align-items:center;gap:3px;padding:2px 7px;border:1px solid;border-radius:999px;font-size:11px;line-height:1.4;${style}`;
            const mark = STAGE_PILL_MARK[st.state] || "";
            const countSuffix = st.items > 0 ? ` ${st.items}` : "";
            pill.textContent = `${st.icon || ""}${st.label} ${mark}${countSuffix}`;
            pills.appendChild(pill);
          }
          wrap.appendChild(pills);
        }
      }
    }
    function renderCompletionSummaryCard(summaryData, { onResume } = {}) {
      const card = document.createElement("div");
      card.setAttribute("data-dbx-completion-card", "1");
      const bg = summaryData.incomplete ? "#fffbeb" : "#f0fdf4";
      const border = summaryData.incomplete ? "#fcd34d" : "#bbf7d0";
      const titleColor = summaryData.incomplete ? "#b45309" : "#15803d";
      card.style.cssText = `padding:10px 12px;border:1px solid ${border};background:${bg};border-radius:8px;margin-bottom:8px;font-size:12px;color:#333;`;
      const top = document.createElement("div");
      top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;";
      const badge = document.createElement("span");
      badge.style.cssText = `font-weight:700;color:${titleColor};`;
      badge.textContent = `${summaryData.incomplete ? "\u26A0 " : "\u2713 "}${summaryData.statusLabel}`;
      const meta = document.createElement("span");
      meta.style.cssText = "color:#666;font-size:11px;";
      meta.textContent = `\u5171 ${summaryData.totalItems} \u6761 \xB7 ${summaryData.sizeLabel} \xB7 ${summaryData.elapsedLabel}`;
      top.appendChild(badge);
      top.appendChild(meta);
      card.appendChild(top);
      if (summaryData.categories.length || summaryData.hasMultiSheetXlsx) {
        const chips = document.createElement("div");
        chips.setAttribute("data-dbx-completion-cats", "1");
        chips.style.cssText = "display:flex;flex-wrap:wrap;gap:5px;";
        for (const cat of summaryData.categories) {
          const chip = document.createElement("span");
          chip.style.cssText = "padding:2px 7px;background:#fff;border:1px solid #e5e7eb;border-radius:999px;font-size:11px;color:#374151;";
          chip.textContent = `${cat.icon} ${cat.label} ${cat.count}`;
          chips.appendChild(chip);
        }
        if (summaryData.hasMultiSheetXlsx) {
          const wbChip = document.createElement("span");
          wbChip.setAttribute("data-dbx-has-multisheet", "1");
          wbChip.style.cssText = "padding:2px 7px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:999px;font-size:11px;color:#1d4ed8;font-weight:600;";
          wbChip.textContent = "\u{1F4CA} \u542B\u591A\u8868\u6C47\u603B Excel";
          chips.appendChild(wbChip);
        }
        card.appendChild(chips);
      }
      if (Array.isArray(summaryData.issueDetails) && summaryData.issueDetails.length) {
        const details = document.createElement("details");
        details.setAttribute("data-dbx-completion-issues", "1");
        details.style.cssText = "margin-top:8px;padding:6px 8px;background:#fff;border:1px solid #fde68a;border-radius:6px;font-size:11px;color:#78350f;";
        const sumEl = document.createElement("summary");
        sumEl.style.cssText = "cursor:pointer;font-weight:600;";
        sumEl.textContent = `\u67E5\u770B ${summaryData.issueDetails.length} \u6761\u5931\u8D25/\u6CE8\u610F\u4E8B\u9879`;
        details.appendChild(sumEl);
        const ul = document.createElement("ul");
        ul.style.cssText = "margin:6px 0 0 16px;padding:0;line-height:1.5;";
        for (const msg of summaryData.issueDetails.slice(0, 12)) {
          const li = document.createElement("li");
          li.textContent = msg;
          ul.appendChild(li);
        }
        details.appendChild(ul);
        card.appendChild(details);
      }
      if (summaryData.incomplete && typeof onResume === "function") {
        const resumeBtn = document.createElement("button");
        resumeBtn.type = "button";
        resumeBtn.setAttribute("data-dbx-action", "resume-backup");
        resumeBtn.style.cssText = "margin-top:8px;width:100%;padding:7px 10px;border:1px solid #d97706;background:#fff;color:#b45309;border-radius:6px;cursor:pointer;font-size:12px;font-weight:600;";
        resumeBtn.textContent = "\u7EE7\u7EED\u65AD\u70B9\u8865\u6293";
        resumeBtn.addEventListener("click", () => onResume());
        card.appendChild(resumeBtn);
      }
      return card;
    }
    function setOverlayActions(html) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-actions", overlay);
      if (el) el.innerHTML = html;
    }
    function setOverlayActionNodes(nodes) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-actions", overlay);
      if (!el) return null;
      el.textContent = "";
      for (const node of nodes || []) {
        if (node && node.nodeType) el.appendChild(node);
      }
      return el;
    }
    function renderCancelButton() {
      if (!runToken) return;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.textContent = "\u505C\u6B62\u672C\u8F6E\u6293\u53D6";
      btn.setAttribute("data-dbx-action", "cancel-run");
      btn.style.cssText = "padding:6px 12px;font-size:12px;border:1px solid #d9534f;border-radius:4px;background:#fff;color:#d9534f;cursor:pointer;";
      btn.addEventListener("click", () => {
        if (!runToken) return;
        runToken.cancel("\u7528\u6237\u70B9\u51FB\u505C\u6B62");
        btn.disabled = true;
        btn.textContent = "\u6B63\u5728\u505C\u6B62\u2026";
      });
      const hint = document.createElement("span");
      hint.textContent = `\u5DF2\u5B8C\u6210\u7684\u6761\u76EE\u4F1A\u4FDD\u7559\u5728\u5B58\u6863\u91CC\uFF0C\u4E0B\u6B21\u53EF\u7EED\u6293\u3002`;
      hint.style.cssText = "display:block;margin-top:6px;font-size:11px;color:#888;";
      setOverlayActionNodes([btn, hint]);
    }
    function clearRunControls() {
      runToken = null;
      currentRateGate = null;
      fetchProgress = null;
    }
    const REDOWNLOAD_COLORS = {
      spreadsheet: "#42bd56",
      notion: "#111",
      obsidian: "#4a3728",
      xlsx: "#0078d4",
      json: "#2d8cf0"
    };
    const REDOWNLOAD_LABELS = {
      spreadsheet: "\u91CD\u65B0\u4E0B\u8F7D\u901A\u7528 CSV",
      notion: "\u91CD\u65B0\u4E0B\u8F7D Notion CSV",
      obsidian: "\u91CD\u65B0\u4E0B\u8F7D Obsidian",
      xlsx: "\u91CD\u65B0\u4E0B\u8F7D Excel XLSX",
      json: "\u91CD\u65B0\u4E0B\u8F7D\u539F\u59CB JSON"
    };
    function createRedownloadAnchor(entry) {
      const a = document.createElement("a");
      a.href = entry.url;
      a.setAttribute("download", entry.fileName || "douban-export");
      a.rel = "noopener";
      a.style.cssText = "display:inline-block;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;font-size:13px;margin:4px;";
      a.style.background = REDOWNLOAD_COLORS[entry.format] || "#2d8cf0";
      const label = REDOWNLOAD_LABELS[entry.format] || "\u91CD\u65B0\u4E0B\u8F7D";
      a.textContent = entry.format === EXPORT_FORMATS.OBSIDIAN && entry.fileName ? `${label}\uFF1A${entry.fileName}` : label;
      return a;
    }
    function renderRedownloadLinks(delivered) {
      const overlay = ensureOverlay();
      const wrap = qs("#douban-media-export-actions", overlay);
      if (!wrap) return;
      wrap.textContent = "";
      if (!delivered.length) {
        const hint2 = document.createElement("div");
        hint2.style.cssText = "color:#666;font-size:12px;";
        hint2.textContent = "\u672C\u6B21\u6CA1\u6709\u751F\u6210\u53EF\u4E0B\u8F7D\u7684\u6587\u4EF6\u3002";
        wrap.appendChild(hint2);
        return;
      }
      const group = document.createElement("div");
      group.style.cssText = "display:flex;flex-direction:column;gap:8px;";
      delivered.forEach((entry) => group.appendChild(createRedownloadAnchor(entry)));
      const hint = document.createElement("div");
      hint.style.cssText = "color:#999;font-size:11px;margin-top:6px;";
      hint.textContent = "\u91CD\u4E0B\u8F7D\u94FE\u63A5\u5728\u5237\u65B0\u9875\u9762\u540E\u5931\u6548\uFF08\u6D4F\u89C8\u5668\u4F1A\u56DE\u6536\u4E34\u65F6\u5730\u5740\uFF09\u3002";
      group.appendChild(hint);
      wrap.appendChild(group);
    }
    function applyExportParams(url, { sourceId, media, mode, format, runId }) {
      url.searchParams.set(EXPORT_FLAG_PARAM, "1");
      url.searchParams.set("source_id", sourceId);
      url.searchParams.set("media", media);
      url.searchParams.set("export_mode", mode);
      url.searchParams.set("format", format);
      if (runId) url.searchParams.set("run_id", runId);
      return url;
    }
    function buildPeopleExportLink(media, people, mode, format) {
      const host = MEDIA[media].host;
      const url = new URL(`https://${host}/people/${people}/${mode}`);
      url.searchParams.set("start", "0");
      url.searchParams.set("sort", "time");
      url.searchParams.set("rating", "all");
      url.searchParams.set("filter", "all");
      url.searchParams.set("mode", "list");
      applyExportParams(url, { sourceId: people, media, mode, format });
      return url.toString();
    }
    function buildDoulistExportLink(format) {
      const doulistId = getDoulistIdFromUrl();
      const url = new URL(`https://www.douban.com/doulist/${doulistId}/`);
      url.searchParams.set("start", "0");
      applyExportParams(url, {
        sourceId: `doulist-${doulistId}`,
        media: "mixed",
        mode: "doulist",
        format
      });
      return url.toString();
    }
    function injectHomepageLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u6570\u636E\u5907\u4EFD\u4E0E\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="border:1px solid #d6e4ff;background:#f5f9ff;border-radius:10px;padding:12px;margin-bottom:10px;">
        <div style="font-weight:600;font-size:14px;color:#1a3a6c;margin-bottom:4px;">\u4E00\u952E\u5168\u91CF\u5907\u4EFD</div>
        <div style="color:#556;font-size:12px;line-height:1.5;margin-bottom:10px;">
          \u81EA\u52A8\u6293\u53D6\u4E66 / \u5F71 / \u97F3 / \u65E5\u8BB0 / \u5E7F\u64AD\u5168\u90E8\u8BE6\u60C5\u4E0E\u6B63\u6587\uFF0C\u6309\u7C7B\u578B\u5206\u8868\u5BFC\u51FA\uFF08\u542B\u591A Sheet Excel + JSON + Markdown\uFF09\u3002\u4E2D\u9014\u53EF\u505C\uFF0C\u65AD\u70B9\u7EE7\u7EED\u3002
        </div>
        <button id="douban-backup-all-button" type="button"
                style="width:100%;border:none;background:#2c7be5;color:#fff;padding:10px 12px;border-radius:7px;cursor:pointer;font-weight:600;font-size:13px;">
          \u5F00\u59CB\u4E00\u952E\u5168\u91CF\u5907\u4EFD
        </button>
        <button id="douban-backup-custom-button" type="button"
                style="width:100%;margin-top:8px;border:1px solid #2c7be5;background:#fff;color:#2c7be5;padding:8px 10px;border-radius:7px;cursor:pointer;font-size:12px;font-weight:500;">
          \u81EA\u5B9A\u4E49\u5BFC\u51FA\u2026\uFF08\u81EA\u9009\u5185\u5BB9 / \u65F6\u95F4 / \u683C\u5F0F / \u6A21\u5F0F\uFF09
        </button>
        <div style="margin-top:6px;text-align:right;">
          <button id="douban-backup-preview-button" type="button"
                  style="border:none;background:transparent;color:#5b7bb2;padding:2px 0;cursor:pointer;font-size:11px;text-decoration:underline;">
            \u5148\u770B\u4E00\u773C\u4F1A\u5BFC\u51FA\u4EC0\u4E48
          </button>
        </div>
      </div>

      <details id="douban-quick-single-exports" style="border:1px solid #eee;border-radius:8px;padding:8px 10px;margin-bottom:10px;background:#fafafa;">
        <summary style="cursor:pointer;font-size:12px;font-weight:600;color:#444;list-style:none;display:flex;justify-content:space-between;align-items:center;">
          <span>\u5355\u9879\u5FEB\u6377\u5BFC\u51FA\uFF08\u4E66 / \u5F71 / \u97F3 / \u65E5\u8BB0 / \u5E7F\u64AD\uFF09</span>
          <span style="font-size:11px;color:#888;">\u5C55\u5F00 \u25BE</span>
        </summary>
        <div style="margin-top:10px;">
          <label style="display:block;margin-bottom:4px;font-size:12px;font-weight:600;color:#555;">\u5355\u9879\u5BFC\u51FA\u683C\u5F0F</label>
          <select id="douban-media-export-format"
                  style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;margin-bottom:10px;font-size:12px;">
            ${formatSelectOptions()}
          </select>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;" id="douban-media-export-buttons"></div>
        </div>
      </details>
    `;
      renderProfileBar(panelBody);
      const buttonsWrap = qs("#douban-media-export-buttons", panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const startBackup = (timeSpec = null) => {
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/`);
        url.searchParams.set("start", "0");
        applyExportParams(url, {
          sourceId: people,
          media: "backup",
          mode: BACKUP_STATE_MODE,
          format: EXPORT_FORMATS.ALL
        });
        applyTimeFilterParams(url, timeSpec || { mode: TIME_FILTER_MODES.ALL });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      };
      qs("#douban-backup-all-button", panelBody)?.addEventListener("click", () => {
        const autoPlan = profileAutoPlan();
        if (autoPlan) {
          takePendingBackupScope();
          startBackup(autoPlan.time || null);
          return;
        }
        const include = defaultBackupInclude();
        const oneClickScope = {
          include,
          statuses: statusesFromInclude(include),
          enrichDetails: true,
          formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.SPREADSHEET, EXPORT_FORMATS.JSON, EXPORT_FORMATS.OBSIDIAN],
          timeSpec: { mode: TIME_FILTER_MODES.ALL },
          legacyBilingualHeaders: false,
          preconfigured: true
        };
        savePendingBackupScope(oneClickScope);
        startBackup(oneClickScope.timeSpec);
      });
      qs("#douban-backup-custom-button", panelBody)?.addEventListener("click", async () => {
        const config = await promptUnifiedBackupConfig(people);
        if (!config) return;
        savePendingBackupScope(config);
        startBackup(config.timeSpec || null);
      });
      qs("#douban-backup-preview-button", panelBody)?.addEventListener("click", async () => {
        const result = await promptBackupPreview(people, { timeLabel: "" });
        if (!result || result.action === "cancel") return;
        if (result.action === "go") {
          savePendingBackupScope(result.scope);
          startBackup();
          return;
        }
        const scope = await promptBackupScope(people);
        if (!scope) return;
        savePendingBackupScope(scope);
        startBackup();
      });
      [
        ["book", "collect"],
        ["book", "wish"],
        ["movie", "collect"],
        ["movie", "wish"],
        ["music", "collect"],
        ["music", "wish"]
      ].forEach(([media, mode]) => {
        const conf = MEDIA[media];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.cssText = `
        border:none;
        background:${conf.iconColor};
        color:#fff;
        padding:7px 8px;
        border-radius:6px;
        cursor:pointer;
        font-size:12px;
      `;
        btn.textContent = mode === "collect" ? conf.collectText : conf.wishText;
        btn.addEventListener("click", () => {
          const format = select?.value || EXPORT_FORMATS.ALL;
          location.href = buildPeopleExportLink(
            media,
            people,
            mode,
            format
          );
        });
        buttonsWrap.appendChild(btn);
      });
      const noteConf = MEDIA.note;
      const noteBtn = document.createElement("button");
      noteBtn.type = "button";
      noteBtn.style.cssText = `
      border:none;
      background:${noteConf.iconColor};
      color:#fff;
      padding:7px 8px;
      border-radius:6px;
      cursor:pointer;
      font-size:12px;
    `;
      noteBtn.textContent = noteConf.collectText;
      noteBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const people2 = getPeopleIdFromUrl();
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people2)}/notes`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people2, media: "note", mode: "note", format });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
      buttonsWrap.appendChild(noteBtn);
      const broadcastConf = MEDIA.broadcast;
      const broadcastBtn = document.createElement("button");
      broadcastBtn.type = "button";
      broadcastBtn.style.cssText = `
      border:none;
      background:${broadcastConf.iconColor};
      color:#fff;
      padding:7px 8px;
      border-radius:6px;
      cursor:pointer;
      font-size:12px;
    `;
      broadcastBtn.textContent = broadcastConf.collectText;
      broadcastBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/statuses`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "broadcast", mode: "broadcast", format });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
      buttonsWrap.appendChild(broadcastBtn);
      try {
        renderArchiveSection(panelBody);
      } catch (error) {
        console.warn("[\u8C46\u74E3\u5907\u4EFD] archive-section-failed: " + String(error && error.message || error));
      }
    }
    function injectMediaListLinks() {
      const people = getPeopleIdFromUrl();
      const media = getMediaTypeFromHost();
      const mode = getListModeFromUrl();
      if (!people || !["book", "movie", "music"].includes(media)) return;
      const MEDIA_META = {
        book: { label: "\u4E66\u7C4D", color: "#1b7f4b" },
        movie: { label: "\u7535\u5F71", color: "#2c7be5" },
        music: { label: "\u97F3\u4E50", color: "#d9534f" }
      };
      const meta = MEDIA_META[media];
      const statusLabel = labelForCode(media, mode);
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = `\u8C46\u74E3${meta.label}\u5BFC\u51FA\uFF08${statusLabel}\uFF09`;
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;font-size:12px;line-height:1.5;">
        \u5BFC\u51FA\u5F53\u524D\u300C<b>${statusLabel}</b>\u300D\u5217\u8868\uFF0C\u4F7F\u7528${meta.label}\u4E13\u5C5E\u5E72\u51C0\u8868\u683C\uFF0C\u5E76\u81EA\u52A8\u8865\u6293\u8BE6\u60C5\u9875\u5B57\u6BB5\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u65F6\u95F4\u8303\u56F4</label>
      <select id="douban-media-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-media-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u5E74\u4EFD</label>
        <select id="douban-media-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u8D77\u59CB\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-media-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u7ED3\u675F\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-media-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-media-list-export-button"
              style="width:100%;border:none;background:${meta.color};color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;font-weight:600;">
        \u5BFC\u51FA\u5F53\u524D\u300C${statusLabel}\u300D\u5217\u8868
      </button>
      <div style="margin-top:8px;text-align:center;">
        <a href="https://www.douban.com/people/${people}/" style="font-size:12px;color:#2c7be5;text-decoration:none;">\u9700\u8981\u8DE8\u7C7B\u522B\u6C47\u603B\uFF1F\u524D\u5F80\u4E2A\u4EBA\u4E3B\u9875\u4E00\u952E\u5168\u91CF\u5907\u4EFD \u2192</a>
      </div>
    `;
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-media-time-range", panelBody);
      const extra = qs("#douban-media-time-extra", panelBody);
      const syncMediaTime = () => {
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", syncMediaTime);
      syncMediaTime();
      const button = qs("#douban-media-list-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media, mode, format });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-media-year", panelBody)?.value || "",
          from: qs("#douban-media-from", panelBody)?.value || "",
          to: qs("#douban-media-to", panelBody)?.value || ""
        });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
    }
    function injectDoulistLinks() {
      const doulistId = getDoulistIdFromUrl();
      if (!doulistId) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u5217 / \u4E66\u5355\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5F53\u524D\u8C46\u5217 ID\uFF1A${doulistId}
        <br>\u4F1A\u6293\u53D6\u5F53\u524D\u8C46\u5217\u91CC\u7684\u4E66/\u7535\u5F71/\u97F3\u4E50\u6761\u76EE\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-doulist-export-button"
              style="width:100%;border:none;background:#8a5a2b;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355
      </button>
    `;
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-doulist-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        navigateTo(buildDoulistExportLink(format), "\u9762\u677F\u6309\u94AE");
      });
    }
    function injectNoteLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u65E5\u8BB0\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5BFC\u51FA\u4F60\u7684\u8C46\u74E3\u65E5\u8BB0\uFF08\u81EA\u52A8\u8865\u6293\u5B8C\u6574\u6B63\u6587\u3001\u56FE\u7247\u4E0E\u6807\u7B7E\uFF09\u3002<br>\u652F\u6301\u4E13\u5C5E\u65E5\u8BB0\u8868\u683C\uFF08Excel / CSV\uFF09\u3001Word\u3001Obsidian Markdown \u4E0E JSON\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u65F6\u95F4\u8303\u56F4</label>
      <select id="douban-note-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-note-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u5E74\u4EFD</label>
        <select id="douban-note-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u8D77\u59CB\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-note-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u7ED3\u675F\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-note-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-note-export-button"
              style="width:100%;border:none;background:#9b59b6;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u6211\u7684\u65E5\u8BB0
      </button>
    `;
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-note-time-range", panelBody);
      const extra = qs("#douban-note-time-extra", panelBody);
      const syncNoteTime = () => {
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", syncNoteTime);
      syncNoteTime();
      const button = qs("#douban-note-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "note", mode: "note", format });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-note-year", panelBody)?.value || "",
          from: qs("#douban-note-from", panelBody)?.value || "",
          to: qs("#douban-note-to", panelBody)?.value || ""
        });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
    }
    function timeRangeSelectOptions() {
      return TIME_FILTER_OPTIONS.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
    }
    function yearOptions() {
      const nowYear = (/* @__PURE__ */ new Date()).getFullYear();
      const list = [];
      for (let y = nowYear; y >= 2005; y -= 1) list.push(`<option value="${y}">${y}</option>`);
      return list.join("");
    }
    function injectBroadcastLinks() {
      const people = getPeopleIdFromUrl();
      if (!people) return;
      const panel = createFloatingPanel();
      const panelTitle = qs("#douban-media-export-panel-title", panel);
      const panelBody = qs("#douban-media-export-panel-body", panel);
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u5E7F\u64AD\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5BFC\u51FA\u4F60\u7684\u8C46\u74E3\u5E7F\u64AD\uFF08\u52A8\u6001\u65F6\u95F4\u7EBF\uFF09\u3002<br>\u6B63\u6587\u3001\u56FE\u7247\u3001\u8F6C\u64AD\u3001\u5173\u8054\u7684\u4E66\u5F71\u97F3\u6761\u76EE\u4E0E\u5185\u5D4C\u94FE\u63A5\u90FD\u4F1A\u4FDD\u7559\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u65F6\u95F4\u8303\u56F4</label>
      <select id="douban-broadcast-time-range"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
        ${timeRangeSelectOptions()}
      </select>
      <div id="douban-broadcast-time-extra" style="display:none;margin-bottom:10px;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u5E74\u4EFD</label>
        <select id="douban-broadcast-year"
                style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;">
          ${yearOptions()}
        </select>
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u8D77\u59CB\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-broadcast-from" type="text" placeholder="2024-01-01"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:8px;box-sizing:border-box;">
        <label style="display:block;font-size:12px;color:#666;margin-bottom:4px;">\u7ED3\u675F\u65E5\u671F\uFF08\u53EF\u7559\u7A7A\uFF09</label>
        <input id="douban-broadcast-to" type="text" placeholder="2024-12-31"
               style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;box-sizing:border-box;">
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <button id="douban-broadcast-export-button"
              style="width:100%;border:none;background:#41ad6c;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u6211\u7684\u5E7F\u64AD
      </button>
    `;
      renderProfileBar(panelBody);
      const select = qs("#douban-media-export-format", panelBody);
      const range = qs("#douban-broadcast-time-range", panelBody);
      const extra = qs("#douban-broadcast-time-extra", panelBody);
      const sync = () => {
        const need = range?.value === TIME_FILTER_MODES.YEAR || range?.value === TIME_FILTER_MODES.CUSTOM;
        if (extra) extra.style.display = need ? "block" : "none";
      };
      range?.addEventListener("change", sync);
      sync();
      qs("#douban-broadcast-export-button", panelBody)?.addEventListener("click", () => {
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, {
          sourceId: people,
          media: "broadcast",
          mode: "broadcast",
          format: select?.value || EXPORT_FORMATS.ALL
        });
        applyTimeFilterParams(url, {
          mode: range?.value || TIME_FILTER_MODES.ALL,
          year: qs("#douban-broadcast-year", panelBody)?.value,
          from: qs("#douban-broadcast-from", panelBody)?.value,
          to: qs("#douban-broadcast-to", panelBody)?.value
        });
        navigateTo(url.toString(), "\u9762\u677F\u6309\u94AE");
      });
    }
    function buildEmptyItem(media, mode, statusText, overrides = {}) {
      return Object.assign({
        media,
        status: statusText,
        title: "",
        link: "",
        subjectId: "",
        myRating: "",
        markedAt: "",
        comment: "",
        tags: [],
        visibility: "",
        intro: "",
        cover: "",
        doubanRating: "",
        summary: "",
        creators: "",
        author: "",
        countryOrRegion: "",
        dateText: "",
        year: "",
        publisherOrStudio: "",
        publisher: "",
        identifier: "",
        isbn: "",
        price: "",
        priceValue: "",
        genre: "",
        binding: "",
        edition: "",
        rawInfo: {},
        fetchStatus: "pending",
        fetchError: "",
        mode
      }, overrides);
    }
    function extractSubjectId(link) {
      const match = String(link || "").match(/subject\/(\d+)/);
      return match ? match[1] : "";
    }
    function detectMediaFromSubjectUrl(link) {
      if (/book\.douban\.com\/subject\//.test(link)) return "book";
      if (/movie\.douban\.com\/subject\//.test(link)) return "movie";
      if (/music\.douban\.com\/subject\//.test(link)) return "music";
      return "";
    }
    function mediaAcceptsLink(selectedMedia, link) {
      const actual = detectMediaFromSubjectUrl(link);
      if (!actual) return false;
      if (selectedMedia === "mixed") return true;
      return selectedMedia === actual;
    }
    function statusTextForItem(selectedMedia, actualMedia, mode) {
      const media = MEDIA[actualMedia] || MEDIA[selectedMedia] || MEDIA.mixed;
      if (mode === "doulist") return "\u8C46\u5217";
      const code = codeForLabel(actualMedia || selectedMedia, mode) || (MODE_ALIAS_TO_CODE[mode] || "");
      const label = labelForCode(actualMedia || selectedMedia, code);
      if (label) return label;
      return mode === "collect" ? media.statusCollect : media.statusWish;
    }
    const MODE_ALIAS_TO_CODE = {
      done: "collect",
      finished: "collect",
      marking: "do",
      doing: "do",
      reading: "do",
      watching: "do",
      listening: "do",
      want: "wish",
      mark: "wish",
      toread: "wish"
    };
    let lastListScope = null;
    function getListScopeNotice() {
      return lastListScope ? describeListScope(lastListScope) : "";
    }
    function parseCurrentPageItems(selectedMedia, mode, doc = document, baseUrl = location.href) {
      const items = [];
      const seen = /* @__PURE__ */ new Set();
      const scope = pickListScope(doc);
      lastListScope = scope;
      const anchors = scope.anchors;
      anchors.forEach((anchor) => {
        const href = anchor.getAttribute("href");
        if (!href || !/subject\/\d+/.test(href)) return;
        const link = new URL(href, baseUrl).href;
        const subjectId = extractSubjectId(link);
        if (!subjectId || seen.has(subjectId)) return;
        if (!mediaAcceptsLink(selectedMedia, link)) return;
        const actualMedia = detectMediaFromSubjectUrl(link);
        const node = findItemContainer(anchor, doc) || anchor;
        const title = extractListItemTitle(anchor, node);
        if (!title) return;
        const item = buildEmptyItem(
          actualMedia,
          mode,
          statusTextForItem(
            selectedMedia,
            actualMedia,
            mode
          ),
          {
            title,
            link,
            subjectId,
            cover: qs(".pic img", node)?.getAttribute("src") || qs("img", node)?.getAttribute("src") || ""
          }
        );
        const dateEl = qs(".date", node);
        if (dateEl) {
          const dateClone = dateEl.cloneNode(true);
          const ratingSpan = qs("span", dateClone);
          if (ratingSpan) {
            const className = ratingSpan.getAttribute("class") || "";
            const ratingMatch = className.match(/rating(\d)-t/);
            item.myRating = ratingMatch ? ratingMatch[1] : "";
            ratingSpan.remove();
          }
          item.markedAt = normalizeMarkedAtText(dateClone.textContent);
        }
        const commentEl = qs(".comment", node) || qs(".doulist-subject-comment", node);
        if (commentEl) {
          item.comment = normalizeText(commentEl.textContent);
        }
        const itemTags = extractListItemTags(node);
        if (itemTags.length > 0) {
          item.tags = itemTags;
        }
        const itemVisibility = extractListItemVisibility(node);
        if (itemVisibility) {
          item.visibility = itemVisibility;
        }
        const introEl = qs(".intro", node) || qs(".abstract", node);
        if (introEl) {
          item.intro = normalizeText(introEl.textContent);
          const fallback = parseListIntroFallback(actualMedia, item.intro);
          if (fallback.author && !item.author) item.author = fallback.author;
          if (fallback.creators && !item.creators) item.creators = fallback.creators;
          if (fallback.publisherOrStudio && !item.publisherOrStudio) item.publisherOrStudio = fallback.publisherOrStudio;
          if (fallback.dateText && !item.dateText) item.dateText = fallback.dateText;
          if (fallback.year && !item.year) item.year = fallback.year;
          if (fallback.price && !item.price) item.price = fallback.price;
        }
        seen.add(subjectId);
        items.push(item);
      });
      return items;
    }
    function httpGetText(url) {
      return httpGetTextRaw(url).then((html) => {
        recordPageSample(url, html);
        return html;
      });
    }
    function httpGetTextRaw(url) {
      if (isExtensionRuntime()) {
        return sendExtensionFetch({
          url,
          timeoutMs: REQUEST_TIMEOUT_MS,
          anonymous: false,
          headers: {
            Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
          }
        }).then((res) => {
          if (res.text) return res.text;
          throw new Error(`HTTP ${res.status || 0}`);
        });
      }
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "GET",
            url,
            timeout: REQUEST_TIMEOUT_MS,
            anonymous: false,
            headers: {
              Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
              "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
              "Referer": location.origin + "/"
            },
            // 强制 UTF-8 解码，防止日语等多语言条目出现乱码
            overrideMimeType: "text/html; charset=utf-8",
            onload(response) {
              if (response.status >= 200 && response.status < 400 && response.responseText) {
                resolve(response.responseText);
              } else {
                const retryAfter = response.responseHeaders && response.responseHeaders.match(/retry-after:\s*(\S+)/i);
                reject(
                  new Error(
                    `HTTP ${response.status}${retryAfter ? ` retry-after:${retryAfter[1]}` : ""}`
                  )
                );
              }
            },
            onerror(err) {
              reject(
                err || new Error("GM_xmlhttpRequest error")
              );
            },
            ontimeout() {
              reject(
                new Error("GM_xmlhttpRequest timeout")
              );
            }
          });
          return;
        }
        fetch(url, {
          credentials: "include",
          headers: {
            // P1-13：fetch 兜底不再设置 UA/Referer（浏览器会忽略，写了只是自欺）
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8"
          }
        }).then((resp) => {
          if (!resp.ok) {
            const retryAfter = resp.headers.get("Retry-After");
            throw new Error(
              `HTTP ${resp.status}${retryAfter ? ` retry-after:${retryAfter}` : ""}`
            );
          }
          const contentType = resp.headers.get("content-type") || "";
          return resp.arrayBuffer().then((buf) => decodeHtmlBytes(new Uint8Array(buf), contentType).text);
        }).then((text) => {
          try {
            const doc = new DOMParser().parseFromString(text, "text/html");
            if (isBlockedResponse(doc)) {
              reject(
                new Error(
                  "\u8C46\u74E3\u8981\u6C42\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\uFF1B\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D"
                )
              );
              return;
            }
          } catch (_) {
          }
          resolve(text);
        }).catch(reject);
      });
    }
    async function waitRateLimit() {
      const now = Date.now();
      const elapsed = now - lastRequestAt;
      const waitMs = Math.max(0, RATE_LIMIT_MS - elapsed);
      if (waitMs > 0) {
        await sleep(waitMs);
      }
      lastRequestAt = Date.now();
    }
    function parseRetryAfterMs(retryAfter) {
      if (!retryAfter) return 0;
      const raw = String(retryAfter).trim();
      if (/^\d+$/.test(raw)) return Number(raw) * 1e3;
      const parsed = Date.parse(raw);
      return Number.isFinite(parsed) ? Math.max(0, parsed - Date.now()) : 0;
    }
    async function fetchWithRetry(url, attempt = 0) {
      try {
        if (currentRateGate) {
          await currentRateGate.acquire();
        } else {
          await waitRateLimit();
        }
        return await httpGetText(url);
      } catch (error) {
        if (attempt >= RETRY_TIMES || !isRetryableError(error)) {
          throw error;
        }
        const msg = String(error?.message || error || "");
        const retryAfterMatch = msg.match(/retry-after[:=]\s*([^\s,]+)/i);
        const retryAfterMs = retryAfterMatch ? parseRetryAfterMs(retryAfterMatch[1]) : 0;
        const baseBackoff = RATE_LIMIT_MS * Math.pow(2, attempt);
        const backoffMs = Math.max(baseBackoff, retryAfterMs);
        setOverlayStatus(
          `\u8BF7\u6C42\u88AB\u9650\u6D41\uFF0C\u9000\u907F\u91CD\u8BD5\u4E2D\uFF08\u7B2C ${attempt + 1}/${RETRY_TIMES} \u6B21\uFF0C\u7B49\u5F85 ${Math.round(backoffMs / 1e3)}s\uFF09...`
        );
        await sleep(backoffMs);
        return fetchWithRetry(url, attempt + 1);
      }
    }
    const DIAGNOSTIC_SAMPLE_LIMIT = 12;
    const DIAGNOSTIC_SAMPLE_BYTES = 3e5;
    const diagnosticSamples = [];
    function classifySampleUrl(url) {
      const u = String(url || "");
      if (/\/subject\/\d+/.test(u)) {
        if (/book\.douban/.test(u)) return "book-detail";
        if (/movie\.douban/.test(u)) return "movie-detail";
        if (/music\.douban/.test(u)) return "music-detail";
        return "subject-detail";
      }
      if (/\/note\/\d+/.test(u)) return "note-detail";
      if (/\/status\/\d+/.test(u)) return "broadcast-detail";
      if (/\/statuses/.test(u)) return "broadcast-list";
      if (/\/notes/.test(u)) return "note-list";
      if (/\/collect|\/do|\/wish/.test(u)) return "subject-list";
      return "other";
    }
    function recordPageSample(url, html) {
      try {
        const text = String(html || "");
        if (!text) return;
        const kind = classifySampleUrl(url);
        const sameKind = diagnosticSamples.filter((x) => x.kind === kind);
        if (sameKind.length >= 4) {
          const oldest = sameKind[0];
          const i = diagnosticSamples.indexOf(oldest);
          if (i >= 0) diagnosticSamples.splice(i, 1);
        }
        while (diagnosticSamples.length >= DIAGNOSTIC_SAMPLE_LIMIT) diagnosticSamples.shift();
        const existing = diagnosticSamples.findIndex((x) => x.url === url);
        if (existing >= 0) diagnosticSamples.splice(existing, 1);
        diagnosticSamples.push({
          url,
          kind,
          capturedAt: (/* @__PURE__ */ new Date()).toISOString(),
          bytes: text.length,
          truncated: text.length > DIAGNOSTIC_SAMPLE_BYTES,
          html: text.slice(0, DIAGNOSTIC_SAMPLE_BYTES)
        });
      } catch (_) {
      }
    }
    function diagnosticSummary() {
      const byKind = {};
      for (const x of diagnosticSamples) byKind[x.kind] = (byKind[x.kind] || 0) + 1;
      return {
        version: SCRIPT_VERSION,
        collectedAt: (/* @__PURE__ */ new Date()).toISOString(),
        userAgent: typeof navigator !== "undefined" ? navigator.userAgent : "",
        pageUrl: typeof location !== "undefined" ? location.href : "",
        samples: diagnosticSamples.map((x) => ({ url: x.url, kind: x.kind, bytes: x.bytes, truncated: x.truncated, capturedAt: x.capturedAt })),
        byKind,
        archives: (() => {
          try {
            const info = collectArchiveEntries();
            return { count: info.totals.count, items: info.totals.items, bytes: info.totals.bytes, corrupt: info.corrupt.length, storageUnavailable: Boolean(info.storageUnavailable) };
          } catch (_) {
            return { error: "\u8BFB\u4E0D\u51FA\u5B58\u6863" };
          }
        })()
      };
    }
    function buildDiagnosticZip(options = {}) {
      const includePersonalBodies = Boolean(options.includePersonalBodies);
      const allRedactions = [];
      const prepare = (html) => {
        let text = String(html === void 0 || html === null ? "" : html);
        if (!includePersonalBodies && looksLikePersonalBodyPage(text)) {
          text = stripPersonalBodies(text).text;
        }
        const red = redactSensitive(text);
        for (const r of red.redactions) {
          const hit = allRedactions.find((x) => x.type === r.type);
          if (hit) hit.count += r.count;
          else allRedactions.push({ ...r });
        }
        return red.text;
      };
      const summary = diagnosticSummary();
      summary.privacy = buildPrivacyStamp({
        redactions: allRedactions,
        includePersonalBodies,
        samples: summary.samples,
        limits: { count: DIAGNOSTIC_SAMPLE_LIMIT, bytes: DIAGNOSTIC_SAMPLE_BYTES }
      });
      const entries = [
        {
          name: "README.txt",
          data: buildDiagnosticDisclosure({
            version: summary.version,
            collectedAt: summary.collectedAt,
            pageUrl: summary.pageUrl,
            userAgent: summary.userAgent,
            samples: summary.samples,
            sampleLimit: DIAGNOSTIC_SAMPLE_LIMIT,
            sampleByteLimit: DIAGNOSTIC_SAMPLE_BYTES,
            includePersonalBodies
          })
          // 旧版把说明直接写在代码里（含"样本里含你自己的 Cookie 无关内容"这种误导性说法），
          // 现在收敛到 src/diagnostic-privacy.mjs，让隐私口径能被单测指名验证。
          /* eslint-disable */
          /* legacy: [
            '豆瓣导出工具 · 诊断包',
            '',
            `版本：${summary.version}`,
            `生成时间：${summary.collectedAt}`,
            `当前页面：${summary.pageUrl}`,
            `浏览器：${summary.userAgent}`,
            '',
            '这个包是用来定位「某一列抓不到」的：',
            '· this-page.html     —— 你点按钮时所在页面的原始 HTML',
            '· samples/NN-*.html  —— 本轮抓取实际拿到的豆瓣页面（列表页 / 详情页各留几份）',
            '· summary.json       —— 样本清单与本地断点存档概况',
            '',
            `本轮共留了 ${summary.samples.length} 份页面样本（上限 ${DIAGNOSTIC_SAMPLE_LIMIT} 份，单份上限 ${DIAGNOSTIC_SAMPLE_BYTES} 字符，超出会截断并在 summary.json 里标 truncated）。`,
            '样本里含你自己的 Cookie 无关内容，但会带用户名与条目链接 —— 只发给要帮你排错的人。',
          ].join('\n'),
          */
        },
        { name: "summary.json", data: JSON.stringify(summary, null, 2) },
        {
          name: "this-page.html",
          data: (() => {
            try {
              return prepare(String(document.documentElement?.outerHTML || "")).slice(0, DIAGNOSTIC_SAMPLE_BYTES);
            } catch (_) {
              return "\uFF08\u8BFB\u4E0D\u5230\u5F53\u524D\u9875\u9762 DOM\uFF09";
            }
          })()
        }
      ];
      diagnosticSamples.forEach((x, i) => {
        const slug = String(x.url).replace(/^https?:\/\//, "").replace(/[^\w.\/-]+/g, "_").slice(-90);
        entries.push({ name: `samples/${String(i + 1).padStart(2, "0")}-${x.kind}-${slug}.html`, data: prepare(x.html) });
      });
      const seen = /* @__PURE__ */ new Set();
      const safe = entries.filter((e) => {
        if (seen.has(e.name)) return false;
        seen.add(e.name);
        return true;
      });
      return { fileName: `douban-diagnostic-${SCRIPT_VERSION}.zip`, mimeType: "application/zip", files: safe };
    }
    function mountDiagnosticRow(panel) {
      const foot = panel.querySelector("[data-dbx-diag-foot]");
      if (!foot || foot.dataset.mounted) return;
      foot.dataset.mounted = "1";
      const line = document.createElement("div");
      line.style.cssText = "display:flex;gap:6px;align-items:center;";
      const hint = document.createElement("span");
      hint.style.cssText = "flex:1;";
      hint.textContent = "\u67D0\u5217\u6293\u4E0D\u5230\uFF1F\u5148\u628A\u771F\u5B9E\u9875\u9762\u6837\u672C\u53D1\u7ED9\u5E2E\u4F60\u6392\u9519\u7684\u4EBA";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "douban-diagnostic-button";
      btn.textContent = "\u5BFC\u51FA\u8BCA\u65AD\u5305";
      btn.style.cssText = "border:1px solid #bcd;background:#f4f8ff;color:#2b6cb0;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;";
      btn.addEventListener("click", () => downloadDiagnosticPackage());
      line.appendChild(hint);
      line.appendChild(btn);
      foot.appendChild(line);
    }
    const UPDATE_META_URL = RAW_BASE + "main/script.meta.js";
    const UPDATE_DOWNLOAD_URL = RAW_BASE + "main/script.user.js";
    let updateCheckInFlight = false;
    function currentInstallChannel() {
      if (isExtensionRuntime()) {
        return {
          version: getExtensionVersion(SCRIPT_VERSION),
          canAutoUpdate: true,
          kind: "extension",
          label: "\u6D4F\u89C8\u5668\u6269\u5C55\uFF08Chrome / Edge\uFF09",
          detail: "\u5F53\u524D\u4EE5\u72EC\u7ACB\u6D4F\u89C8\u5668\u6269\u5C55\u6A21\u5F0F\u8FD0\u884C\uFF0C\u4E0D\u4F9D\u8D56\u6CB9\u7334/\u811A\u672C\u732B\u7B49\u811A\u672C\u7BA1\u7406\u5668\u3002",
          updateUrl: "",
          downloadUrl: ""
        };
      }
      let script = {};
      try {
        script = typeof GM_info === "object" && GM_info && GM_info.script || {};
      } catch (_) {
        script = {};
      }
      return describeInstallChannel({
        version: script.version || SCRIPT_VERSION,
        // 管理器字段名不统一：Tampermonkey 是 updateURL，Violentmonkey 走 camelCase
        updateUrl: script.updateURL || script.updateUrl || "",
        downloadUrl: script.downloadURL || script.downloadUrl || ""
      });
    }
    function fetchUpdateMeta(url) {
      if (isExtensionRuntime()) {
        return sendExtensionFetch({
          url,
          timeoutMs: 15e3,
          anonymous: true,
          headers: { "Cache-Control": "no-cache" }
        }).then((res) => {
          if (res.text) return res.text;
          throw Object.assign(new Error("HTTP " + (res.status || 0)), { httpStatus: res.status || 0 });
        });
      }
      return new Promise((resolve, reject) => {
        if (typeof GM_xmlhttpRequest === "function") {
          GM_xmlhttpRequest({
            method: "GET",
            url,
            timeout: 15e3,
            anonymous: true,
            headers: { "Cache-Control": "no-cache" },
            onload(res) {
              if (res && res.status >= 200 && res.status < 400 && res.responseText) {
                resolve(res.responseText);
              } else {
                reject(Object.assign(new Error("HTTP " + (res && res.status || 0)), {
                  httpStatus: res && res.status || 0
                }));
              }
            },
            onerror(err) {
              reject(err || new Error("network error"));
            },
            ontimeout() {
              reject(new Error("\u8D85\u65F6"));
            }
          });
          return;
        }
        fetch(url, { cache: "no-store", credentials: "omit" }).then((resp) => {
          if (!resp.ok) {
            reject(Object.assign(new Error("HTTP " + resp.status), { httpStatus: resp.status }));
            return;
          }
          return resp.text().then((text) => resolve(text));
        }).catch((err) => reject(err));
      });
    }
    function checkForScriptUpdate() {
      const channel = currentInstallChannel();
      const target = channel.updateUrl && /\.meta\.js/.test(channel.updateUrl) ? channel.updateUrl : UPDATE_META_URL;
      updateCheckInFlight = true;
      return fetchUpdateMeta(target).then((text) => {
        const latest = readMetaDirective(text, "@version");
        if (!latest) {
          throw Object.assign(new Error("\u8FD4\u56DE\u5185\u5BB9\u91CC\u6CA1\u6709 @version"), {
            reason: "\u8FD4\u56DE\u5185\u5BB9\u91CC\u6CA1\u6709 @version"
          });
        }
        const cmp = compareVersions(latest, channel.version);
        if (cmp > 0) {
          return {
            status: "available",
            version: channel.version,
            latest,
            downloadUrl: channel.downloadUrl || UPDATE_DOWNLOAD_URL
          };
        }
        if (cmp < 0) {
          return { status: "ahead", version: channel.version, latest };
        }
        return { status: "current", version: channel.version, latest };
      }).catch((err) => ({
        status: "failed",
        version: channel.version,
        reason: err && (err.reason || err.message) || String(err || ""),
        httpStatus: err && err.httpStatus || 0,
        fallbacks: updateFallbacks()
      })).then((result) => {
        updateCheckInFlight = false;
        return result;
      });
    }
    function mountUpdateRow(panel) {
      const foot = panel.querySelector("[data-dbx-diag-foot]");
      if (!foot || foot.dataset.updateMounted) return;
      foot.dataset.updateMounted = "1";
      const channel = currentInstallChannel();
      const row = document.createElement("div");
      row.setAttribute("data-dbx-update-row", "1");
      row.style.cssText = "margin-bottom:6px;";
      const line = document.createElement("div");
      line.style.cssText = "display:flex;gap:6px;align-items:center;";
      const badge = document.createElement("span");
      badge.setAttribute("data-dbx-update-status", "1");
      badge.style.cssText = "flex:1;color:#666;";
      badge.textContent = "v" + channel.version + " \xB7 " + channel.label;
      badge.title = channel.detail;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.id = "douban-update-check-button";
      btn.textContent = "\u68C0\u67E5\u66F4\u65B0";
      btn.style.cssText = "flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;border-radius:4px;padding:2px 8px;cursor:pointer;font-size:11px;";
      line.appendChild(badge);
      line.appendChild(btn);
      row.appendChild(line);
      const resultBox = document.createElement("div");
      resultBox.setAttribute("data-dbx-update-result", "1");
      resultBox.style.cssText = "display:none;margin-top:5px;font-size:11px;line-height:1.5;";
      row.appendChild(resultBox);
      if (!channel.canAutoUpdate) {
        const fix = document.createElement("a");
        fix.href = UPDATE_DOWNLOAD_URL;
        fix.target = "_blank";
        fix.rel = "noopener";
        fix.textContent = "\u6539\u7528\u5B98\u65B9\u94FE\u63A5\u91CD\u88C5\uFF08\u4EE5\u540E\u81EA\u52A8\u8DDF\u8FDB\uFF09";
        fix.style.cssText = "display:inline-block;margin-top:5px;font-size:11px;color:#2b6cb0;";
        row.appendChild(fix);
      }
      const render = (r) => {
        resultBox.style.display = "block";
        resultBox.textContent = "";
        const text = document.createElement("span");
        const now = /* @__PURE__ */ new Date();
        const pad2 = (n) => n < 10 ? "0" + n : String(n);
        text.textContent = r.text + " \uFF08" + pad2(now.getHours()) + ":" + pad2(now.getMinutes()) + "\uFF09";
        const toneColor = { ok: "#2f7d32", new: "#2b6cb0", warn: "#b7791f", error: "#c53030" };
        text.style.color = toneColor[r.tone] || "#666";
        resultBox.appendChild(text);
        if (r.downloadUrl) {
          const go = document.createElement("a");
          go.href = r.downloadUrl;
          go.target = "_blank";
          go.rel = "noopener";
          go.textContent = " \u5347\u7EA7";
          go.style.cssText = "color:#2b6cb0;text-decoration:underline;";
          resultBox.appendChild(go);
        }
        if (r.fallbacks && r.fallbacks.length) {
          r.fallbacks.forEach((f) => {
            const a = document.createElement("a");
            a.href = f.url;
            a.target = "_blank";
            a.rel = "noopener";
            a.textContent = "\u5907\u7528\uFF1A" + f.label + "  ";
            a.style.cssText = "display:inline-block;margin-top:3px;margin-right:8px;color:#2b6cb0;";
            resultBox.appendChild(a);
          });
        }
      };
      btn.addEventListener("click", () => {
        if (updateCheckInFlight) return;
        updateCheckInFlight = true;
        btn.disabled = true;
        const prev = btn.textContent;
        btn.textContent = "\u68C0\u67E5\u4E2D\u2026";
        checkForScriptUpdate().then((result) => {
          const shown = formatUpdateCheck(result);
          render(shown);
          btn.disabled = false;
          btn.textContent = prev;
        });
      });
      foot.appendChild(row);
    }
    function setDiagnosticNote(text) {
      try {
        const host = document.querySelector("[data-dbx-diag-foot]");
        if (!host) return;
        let note = host.querySelector("[data-dbx-diag-note]");
        if (!note) {
          note = document.createElement("div");
          note.setAttribute("data-dbx-diag-note", "1");
          note.style.cssText = "margin-top:6px;color:#2b6cb0;";
          host.appendChild(note);
        }
        note.textContent = text;
      } catch (_) {
      }
    }
    function downloadDiagnosticPackage() {
      return new Promise((resolve) => {
        const consent = document.createElement("label");
        consent.style.cssText = "display:flex;gap:6px;align-items:flex-start;margin:8px 0 0 0;font-size:13px;";
        consent.innerHTML = '<input type="checkbox" style="margin-top:3px;">';
        const consentText = document.createElement("span");
        consentText.textContent = "\u628A\u65E5\u8BB0 / \u5E7F\u64AD\u7684\u6B63\u6587\u539F\u6837\u653E\u8FDB\u8BCA\u65AD\u5305\uFF08\u9ED8\u8BA4\u4E0D\u653E\uFF09\u3002\u51ED\u636E\u3001\u624B\u673A\u53F7\u3001\u90AE\u7BB1\u3001\u4E2A\u4EBA\u8BC4\u5206\u4E0E\u77ED\u8BC4\u65E0\u8BBA\u52FE\u4E0D\u52FE\u90FD\u4F1A\u88AB\u8131\u654F\u3002";
        consent.appendChild(consentText);
        openDialog(document, {
          title: "\u5BFC\u51FA\u8BCA\u65AD\u5305",
          description: "\u8BCA\u65AD\u5305\u53EA\u5728\u4F60\u672C\u5730\u751F\u6210\uFF0C\u4E0D\u4F1A\u4E0A\u4F20\u3002\u91CC\u9762\u662F\u5F53\u524D\u9875\u9762\u4E0E\u672C\u8F6E\u6293\u53D6\u5230\u7684\u8C46\u74E3\u9875\u9762\u6837\u672C\uFF0C\u7528\u4E8E\u5B9A\u4F4D\u300C\u67D0\u4E00\u5217\u6293\u4E0D\u5230\u300D\u3002",
          contentNodes: [consent],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
            { value: "ok", label: "\u751F\u6210\u5E76\u4E0B\u8F7D", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              setDiagnosticNote("\u5DF2\u53D6\u6D88\uFF1A\u6CA1\u6709\u751F\u6210\u8BCA\u65AD\u5305\u3002");
              resolve(false);
              return;
            }
            resolve(deliverDiagnosticZip(consent.querySelector("input")?.checked));
          }
        });
      });
    }
    function deliverDiagnosticZip(includePersonalBodies) {
      try {
        const pkg = buildDiagnosticZip({ includePersonalBodies });
        const url = createBlobUrl(createZip(pkg.files.map((f) => ({ name: f.name, data: f.data }))), "application/zip");
        triggerDownload(url, pkg.fileName);
        setDiagnosticNote(
          `\u5DF2\u5BFC\u51FA ${pkg.fileName}\uFF08\u542B ${Math.max(0, pkg.files.length - 3)} \u4EFD\u9875\u9762\u6837\u672C\uFF0C${includePersonalBodies ? "\u542B\u65E5\u8BB0/\u5E7F\u64AD\u6B63\u6587" : "\u672A\u542B\u65E5\u8BB0\u4E0E\u5E7F\u64AD\u6B63\u6587"}\uFF09`
        );
        return true;
      } catch (error) {
        console.warn("[\u8C46\u74E3\u5907\u4EFD] \u8BCA\u65AD\u5305\u5BFC\u51FA\u5931\u8D25\uFF1A", error);
        alert(`\u8BCA\u65AD\u5305\u5BFC\u51FA\u5931\u8D25\uFF1A${error?.message || error}`);
        return false;
      }
    }
    function cleanInfoLabel(label) {
      return normalizeText(label).replace(/[：:]\s*$/, "").replace(/\s+/g, "").trim();
    }
    function cleanInfoValue(value, label = "") {
      let text = normalizeText(value).replace(/^[:：]\s*/, "").replace(/\s*\/\s*/g, " / ").trim();
      if (label) {
        const escaped = label.replace(
          /[.*+?^${}()|[\]\\]/g,
          "\\$&"
        );
        text = text.replace(
          new RegExp(
            `^${escaped}\\s*[:\uFF1A]?\\s*`
          ),
          ""
        ).trim();
      }
      return text;
    }
    function extractInfoMap(doc) {
      const infoEl = qs("#info", doc);
      const infoMap = {};
      if (!infoEl) return infoMap;
      const lines = String(
        infoEl.innerText || infoEl.textContent || ""
      ).split(/\n+/).map((line) => normalizeText(line)).filter(Boolean);
      let currentLabel = "";
      for (const line of lines) {
        const match = line.match(
          /^([^:：]{1,20})\s*[:：]\s*(.*)$/
        );
        if (match) {
          currentLabel = cleanInfoLabel(match[1]);
          const value = cleanInfoValue(
            match[2],
            currentLabel
          );
          if (currentLabel && value) {
            infoMap[currentLabel] = infoMap[currentLabel] ? `${infoMap[currentLabel]} / ${value}` : value;
          } else if (currentLabel && !(currentLabel in infoMap)) {
            infoMap[currentLabel] = "";
          }
        } else if (currentLabel && line) {
          const previous = infoMap[currentLabel] || "";
          infoMap[currentLabel] = previous ? `${previous} ${line}` : line;
        }
      }
      qsa("#info .pl", doc).forEach((pl) => {
        const label = cleanInfoLabel(pl.textContent);
        if (!label) return;
        let value = "";
        if (pl.parentElement && pl.parentElement !== infoEl) {
          value = cleanInfoValue(
            pl.parentElement.textContent.replace(pl.textContent, ""),
            label
          );
        }
        if (!value) {
          const parts = [];
          let node = pl.nextSibling;
          let guard = 0;
          while (node && guard < 30) {
            guard += 1;
            if (node.nodeType === 1 && node.tagName === "BR") {
              break;
            }
            if (node.nodeType === 1 && node.classList?.contains("pl")) {
              break;
            }
            parts.push(
              node.textContent || ""
            );
            node = node.nextSibling;
          }
          value = cleanInfoValue(
            parts.join(" "),
            label
          );
        }
        if (value && !infoMap[label]) {
          infoMap[label] = value;
        }
      });
      return infoMap;
    }
    function getInfoValue(infoMap, labels) {
      for (const label of labels) {
        const key = cleanInfoLabel(label);
        const value = normalizeText(
          infoMap[key] || infoMap[label] || ""
        );
        if (value) return value;
      }
      return "";
    }
    function extractJsonLdObjects(doc) {
      const objects = [];
      qsa(
        'script[type="application/ld+json"]',
        doc
      ).forEach((script) => {
        const raw = script.textContent?.trim();
        if (!raw) return;
        try {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            objects.push(...parsed);
          } else {
            objects.push(parsed);
          }
        } catch (_) {
        }
      });
      return objects;
    }
    function extractAuthorFromJsonLd(doc) {
      const objects = extractJsonLdObjects(doc);
      for (const object of objects) {
        const author = object?.author;
        if (!author) continue;
        if (typeof author === "string") {
          return normalizeText(author);
        }
        if (Array.isArray(author)) {
          const text = author.map(
            (entry) => typeof entry === "string" ? entry : entry?.name
          ).filter(Boolean).join(" / ");
          if (normalizeText(text)) {
            return normalizeText(text);
          }
        }
        if (author?.name) {
          return normalizeText(
            author.name
          );
        }
      }
      return "";
    }
    function parseAuthorFromIntro(intro) {
      const text = normalizeText(intro);
      if (!text) return "";
      const parts = text.split(/\s*\/\s*/).map(
        (part) => normalizeText(part)
      ).filter(Boolean);
      const first = parts[0] || "";
      if (!first) return "";
      if (/出版社|出版|发行|\d{4}|ISBN|定价|平装|精装|Paperback|Hardcover/i.test(first)) {
        return "";
      }
      return first;
    }
    function cleanBookAuthor(value) {
      let text = cleanInfoValue(
        value,
        "\u4F5C\u8005"
      );
      text = text.replace(
        /^(作者|作者\/译者|编者|译者|绘者)\s*[:：]?\s*/,
        ""
      ).replace(
        /\s*(出版社|出品方|原作名|译者|出版年|页数|定价|装帧|ISBN)\s*[:：].*$/g,
        ""
      ).replace(
        /\s*\/\s*/g,
        " / "
      ).trim();
      return text;
    }
    function extractBookAuthor(infoMap, doc, item) {
      const fromInfo = getInfoValue(
        infoMap,
        [
          "\u4F5C\u8005",
          "\u4F5C\u8005/\u8BD1\u8005",
          "\u4F5C\u8005\uFF0F\u8BD1\u8005",
          "\u7F16\u8005",
          "\u8457\u8005",
          "\u7ED8\u8005"
        ]
      );
      const cleaned = cleanBookAuthor(fromInfo);
      if (cleaned) return cleaned;
      const jsonLdAuthor = cleanBookAuthor(
        extractAuthorFromJsonLd(doc)
      );
      if (jsonLdAuthor) {
        return jsonLdAuthor;
      }
      const propertyAuthor = cleanBookAuthor(
        qsa(
          '[property="book:author"], [rel="v:author"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean).join(" / ")
      );
      if (propertyAuthor) {
        return propertyAuthor;
      }
      const introAuthor = cleanBookAuthor(
        parseAuthorFromIntro(
          item?.intro || ""
        )
      );
      if (introAuthor) {
        return introAuthor;
      }
      return "";
    }
    function parsePriceNumber(raw) {
      const match = String(raw || "").replace(/,/g, "").match(
        /(\d+(?:\.\d+)?)/
      );
      return match ? Number(match[1]) : 0;
    }
    function extractBookPublisher(infoMap) {
      return getInfoValue(
        infoMap,
        [
          "\u51FA\u7248\u793E",
          "\u51FA\u7248\u8005",
          "Publisher"
        ]
      );
    }
    function extractBookPublicationYear(infoMap) {
      return getInfoValue(
        infoMap,
        [
          "\u51FA\u7248\u5E74",
          "\u51FA\u7248\u65E5\u671F",
          "\u51FA\u7248\u65F6\u95F4",
          "Published"
        ]
      ) || null;
    }
    function parseDetailByMedia(media, item, doc) {
      const infoMap = extractInfoMap(doc);
      const titleResult = extractDetailTitle(doc, item.title || "");
      const title = titleResult.title || item.title;
      const cover = qs(
        "#mainpic img",
        doc
      )?.getAttribute("src") || qs(
        ".nbg img",
        doc
      )?.getAttribute("src") || item.cover || "";
      const doubanRating = normalizeText(
        qs(
          'strong[property="v:average"]',
          doc
        )?.textContent
      ) || normalizeText(
        qs(
          "strong.rating_num",
          doc
        )?.textContent
      ) || "";
      const pickSafeIndentSummary = () => {
        const candidates = qsa(".related_info .indent", doc);
        for (const el of candidates) {
          if (el.closest && el.closest("#comments-section, .comment-list, .track-list, #reviews")) continue;
          if (el.querySelector && el.querySelector(".comment-item, .comment-info, .comment-vote")) continue;
          const hiddenAll = qs("span.all.hidden", el);
          const raw = (hiddenAll || el).textContent || "";
          if (/\d+\s+有用\s+\S+\s+\d{4}-\d{2}-\d{2}/.test(raw)) continue;
          const cleaned = normalizeText(raw);
          if (cleaned) return cleaned;
        }
        return "";
      };
      const summary = normalizeText(
        qs(
          "#link-report-intra span.all.hidden",
          doc
        )?.textContent || qs(
          '#link-report span[property="v:summary"]',
          doc
        )?.textContent || qs(
          '#link-report [property="v:summary"]',
          doc
        )?.textContent || qs(
          '[property="v:summary"]',
          doc
        )?.textContent
      ) || pickSafeIndentSummary();
      let creators = "";
      let author = "";
      let countryOrRegion = "";
      let dateText = "";
      let year = "";
      let publisherOrStudio = "";
      let publisher = "";
      let identifier = "";
      let isbn = "";
      let price = "";
      let priceValue = "";
      let genre = "";
      let binding = "";
      let edition = "";
      let pages = "";
      let series = "";
      let medium = "";
      let discCount = "";
      let originalTitle = "";
      let language = "";
      let director = "";
      let writers = "";
      let casts = "";
      let imdb = "";
      if (media === "book") {
        author = extractBookAuthor(
          infoMap,
          doc,
          item
        );
        creators = author;
        countryOrRegion = "";
        dateText = extractBookPublicationYear(
          infoMap
        ) || "";
        year = (dateText.match(/\d{4}/) || [""])[0];
        publisher = extractBookPublisher(
          infoMap
        );
        publisherOrStudio = publisher;
        identifier = getInfoValue(
          infoMap,
          [
            "ISBN",
            "isbn"
          ]
        );
        isbn = identifier;
        price = getInfoValue(
          infoMap,
          [
            "\u5B9A\u4EF7",
            "\u4EF7\u683C",
            "Price"
          ]
        );
        priceValue = String(
          parsePriceNumber(price) || ""
        );
        binding = getInfoValue(
          infoMap,
          [
            "\u88C5\u5E27",
            "Binding"
          ]
        );
        edition = getInfoValue(
          infoMap,
          [
            "\u7248\u6B21",
            "Edition"
          ]
        );
        pages = getInfoValue(
          infoMap,
          [
            "\u9875\u6570",
            "Pages"
          ]
        );
        series = getInfoValue(
          infoMap,
          [
            "\u4E66\u7CFB",
            "\u4ECE\u4E66"
          ]
        );
        originalTitle = getInfoValue(
          infoMap,
          [
            "\u539F\u4F5C\u540D",
            "\u539F\u6587\u540D"
          ]
        );
        genre = "";
      }
      if (media === "movie") {
        const genres = qsa(
          '[property="v:genre"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean);
        const releaseDates = qsa(
          '[property="v:initialReleaseDate"]',
          doc
        ).map(
          (el) => normalizeText(
            el.textContent
          )
        ).filter(Boolean);
        const yearText = normalizeText(
          qs(
            "#content h1 .year",
            doc
          )?.textContent
        ).replace(
          /[()]/g,
          ""
        ) || "";
        director = getInfoValue(
          infoMap,
          ["\u5BFC\u6F14", "Director"]
        );
        writers = getInfoValue(
          infoMap,
          ["\u7F16\u5267", "Writer", "Writers"]
        );
        casts = getInfoValue(
          infoMap,
          ["\u4E3B\u6F14", "Actor", "Actors", "\u6F14\u5458"]
        );
        creators = director || writers || casts || item.intro || "";
        imdb = getInfoValue(
          infoMap,
          ["IMDb"]
        );
        language = getInfoValue(
          infoMap,
          [
            "\u8BED\u8A00",
            "Language"
          ]
        );
        countryOrRegion = getInfoValue(
          infoMap,
          [
            "\u5236\u7247\u56FD\u5BB6/\u5730\u533A",
            "\u56FD\u5BB6/\u5730\u533A"
          ]
        );
        dateText = releaseDates.join(" / ") || yearText || "";
        year = (yearText.match(/\d{4}/) || [""])[0] || (dateText.match(/\d{4}/) || [""])[0];
        publisherOrStudio = countryOrRegion;
        identifier = imdb;
        genre = genres.join(" / ");
      }
      if (media === "music") {
        creators = getInfoValue(
          infoMap,
          [
            "\u8868\u6F14\u8005",
            "\u827A\u672F\u5BB6",
            "\u4F5C\u8005"
          ]
        ) || parseListIntroFallback("music", item.intro).creators || item.intro || "";
        originalTitle = getInfoValue(
          infoMap,
          [
            "\u53C8\u540D",
            "\u522B\u540D",
            "\u526F\u6807\u9898",
            "\u539F\u4F5C\u540D"
          ]
        );
        countryOrRegion = getInfoValue(
          infoMap,
          [
            "\u5531\u7247\u5730\u533A",
            "\u53D1\u884C\u5730\u533A",
            "\u56FD\u5BB6/\u5730\u533A",
            "\u5236\u7247\u56FD\u5BB6/\u5730\u533A"
          ]
        );
        dateText = getInfoValue(
          infoMap,
          [
            "\u53D1\u884C\u65F6\u95F4",
            "\u51FA\u7248\u65F6\u95F4"
          ]
        );
        year = (dateText.match(/\d{4}/) || [""])[0];
        publisherOrStudio = getInfoValue(
          infoMap,
          [
            "\u51FA\u7248\u8005",
            "\u5382\u724C",
            "\u53D1\u884C\u8005"
          ]
        );
        identifier = getInfoValue(
          infoMap,
          [
            "\u6761\u5F62\u7801",
            "ISBN"
          ]
        );
        price = getInfoValue(
          infoMap,
          [
            "\u5B9A\u4EF7",
            "\u4EF7\u683C"
          ]
        );
        genre = getInfoValue(
          infoMap,
          ["\u6D41\u6D3E"]
        );
        medium = getInfoValue(
          infoMap,
          [
            "\u4ECB\u8D28",
            "Format"
          ]
        );
        discCount = getInfoValue(
          infoMap,
          [
            "\u5531\u7247\u6570",
            "\u789F\u7247\u6570"
          ]
        );
      }
      return {
        ...item,
        title,
        cover,
        doubanRating,
        summary,
        creators: normalizeText(creators),
        author: normalizeText(author),
        countryOrRegion: normalizeText(
          countryOrRegion
        ),
        dateText: normalizeText(dateText),
        year: normalizeText(year),
        publisherOrStudio: normalizeText(
          publisherOrStudio
        ),
        publisher: normalizeText(publisher),
        identifier: normalizeText(identifier),
        isbn: normalizeText(isbn),
        price: normalizeText(price),
        priceValue: normalizeText(priceValue),
        genre: normalizeText(genre),
        binding: normalizeText(binding),
        edition: normalizeText(edition),
        pages: normalizeText(pages),
        series: normalizeText(series),
        medium: normalizeText(medium),
        discCount: normalizeText(discCount),
        director: normalizeText(director),
        writers: normalizeText(writers),
        casts: normalizeText(casts),
        imdb: normalizeText(imdb),
        originalTitle: normalizeText(originalTitle),
        language: normalizeText(language),
        rawInfo: infoMap,
        // 状态词表只有 pending/running/completed/failed/skipped；写 "ok" 会被
        // normalizeFetchStatus 归到 pending，看起来就像"没抓过"。真正的 completed
        // 由 enrichItem 落，这里只是别让解析结果带着词表外的值出去。
        fetchStatus: "skipped",
        fetchError: "",
        encodingStatus: titleResult.encodingStatus === "ok" && detectEncodingIssues(`${creators} ${summary}`).hasIssues ? "suspected-mojibake" : titleResult.encodingStatus
      };
    }
    async function enrichItem(item) {
      const html = await fetchWithRetry(
        item.link
      );
      const doc = new DOMParser().parseFromString(
        html,
        "text/html"
      );
      if (isBlockedResponse(doc)) {
        throw new Error(
          "\u8C46\u74E3\u8981\u6C42\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\uFF1B\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D"
        );
      }
      const media = resolveItemMediaType(item);
      let parsed;
      if (media === "note") {
        parsed = parseNoteDetail(
          doc,
          item
        );
      } else {
        parsed = parseDetailByMedia(
          media,
          item,
          doc
        );
      }
      if (!parsed || typeof parsed !== "object") {
        throw new Error(
          `\u8BE6\u60C5\u9875\u89E3\u6790\u5668\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C\uFF1A${media}:${item.subjectId || item.link}`
        );
      }
      if (media !== "note" && (!parsed.title || String(parsed.title).trim() === "")) {
        throw new Error(
          `\u8BE6\u60C5\u9875\u6807\u9898\u4E3A\u7A7A\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\uFF1A${media}:${item.subjectId || item.link}`
        );
      }
      if (parsed.fetchStatus === "failed") {
        return {
          ...parsed,
          media,
          fetchStatus: "failed",
          fetchError: String(parsed.fetchError || "\u8BE6\u60C5\u9875\u7ED3\u6784\u4E0D\u5B8C\u6574")
        };
      }
      return {
        ...parsed,
        media,
        mediaType: media,
        fetchStatus: "completed",
        fetchError: "",
        updatedAt: (/* @__PURE__ */ new Date()).toISOString()
      };
    }
    let blockedSignal = null;
    async function enrichItemsWithScheduler(items, onCheckpoint) {
      const gate = currentRateGate || createRateGate({
        minStartIntervalMs: RATE_LIMIT_MS,
        jitterRatio: DETAIL_JITTER_RATIO
      });
      const token = runToken || createCancellationToken();
      const progress = createProgress(items.length);
      fetchProgress = progress;
      const settled = [];
      const checkpoint = createCheckpointPolicy({
        itemInterval: CHECKPOINT_ITEM_INTERVAL,
        timeIntervalMs: CHECKPOINT_TIME_INTERVAL_MS
      });
      const writeTask = createSerializedTask(async (snapshot) => {
        if (typeof onCheckpoint === "function") {
          await onCheckpoint(snapshot || []);
        }
      });
      const flushCheckpoint = async (force) => {
        if (!onCheckpoint) return;
        if (!force && !checkpoint.shouldWrite(settled.length)) return;
        checkpoint.markWritten(settled.length);
        await writeTask.run(settled.slice());
      };
      const renderStatus = (lastTitle) => {
        const snap = progress.snapshot();
        const eta = snap.etaMs > 0 ? `\u9884\u8BA1\u5269\u4F59\uFF1A${Math.max(1, Math.round(snap.etaMs / 1e3))}s
` : "";
        renderOverlayProgress({
          phase: `\u8865\u5168\u8BE6\u60C5\u9875 (${snap.done}/${snap.total})`,
          percent: snap.percent,
          etaMs: snap.etaMs,
          tone: "active"
        });
        setOverlayStatus(
          `\u6B63\u5728\u6293\u53D6\u8BE6\u60C5\u9875\u2026\uFF08\u5E76\u53D1 ${DETAIL_CONCURRENCY}\uFF09
\u672C\u9875\u8FDB\u5EA6\uFF1A${snap.done}/${snap.total}\uFF08${snap.percent}%\uFF09
` + eta + `\u6210\u529F ${snap.succeeded} / \u5931\u8D25 ${snap.failed}
\u6700\u8FD1\uFF1A${lastTitle || "-"}`
        );
      };
      renderStatus("");
      const { results, stats } = await runPool({
        items,
        worker: async (item) => {
          try {
            if (markEnrichmentRunning(item)) await flushCheckpoint(false);
            const out = await enrichItem(item);
            settled.push(out);
            await flushCheckpoint(false);
            return out;
          } catch (error) {
            if (isBlockedError(error)) {
              blockedSignal = String(error?.message || error || "blocked");
              await flushCheckpoint(true);
            }
            settled.push({
              ...item,
              fetchStatus: "failed",
              fetchError: String(error?.message || error || "unknown error")
            });
            await flushCheckpoint(false);
            throw error;
          }
        },
        concurrency: DETAIL_CONCURRENCY,
        rateGate: gate,
        token,
        isBlocked: () => Boolean(blockedSignal),
        blockedReason: () => blockedSignal || "blocked",
        shouldSkip: (item) => item.fetchStatus === "completed",
        onDispatch: ({ item }) => {
          renderStatus(truncateForStatus(item.title || item.subjectId));
        },
        // 进度计数交给调度器的 settle 回调：状态由调度器判定，
        // worker 自己猜（成功/失败/未派发）一定会和实际结果漂移。
        onItemSettled: (result) => {
          progress.tick(result.status);
        }
      });
      await flushCheckpoint(true);
      const enriched = poolResultsToItems(results, {
        failedTransformer: (base, r) => ({
          ...base,
          fetchAttempts: (r.item.fetchAttempts || 0) + 1,
          updatedAt: (/* @__PURE__ */ new Date()).toISOString()
        }),
        notStartedError: (r) => token.cancelled ? `\u5DF2\u53D6\u6D88\u672C\u8F6E\uFF0C\u672A\u5C1D\u8BD5\u6293\u53D6\uFF1A${token.reason}` : `\u5DF2\u89E6\u53D1\u98CE\u63A7\u7194\u65AD\uFF0C\u672A\u5C1D\u8BD5\u6293\u53D6\uFF1A${r.reason || blockedSignal}`
      });
      fetchProgress = null;
      return { enriched, blocked: blockedSignal, cancelled: token.cancelled, stats };
    }
    function truncateForStatus(value, max = 40) {
      const text = normalizeText(String(value || ""));
      if (!text) return "-";
      const chars = Array.from(text);
      return chars.length > max ? `${chars.slice(0, max).join("")}\u2026` : text;
    }
    const enrichItemsSequentially = enrichItemsWithScheduler;
    function getRawNextPageHref(root = document) {
      const selectors = [
        ".paginator span.next a",
        ".paginator .next a",
        "span.next a",
        "a.next",
        ".next a"
      ];
      for (const selector of selectors) {
        const anchor = qs(selector, root);
        if (anchor && anchor.getAttribute("href")) {
          return anchor.getAttribute("href");
        }
      }
      return "";
    }
    function buildNextPageUrl(nextHref, runId, media, mode, format, sourceId, timeSpec = null) {
      const nextUrl = new URL(
        nextHref,
        location.href
      );
      applyExportParams(nextUrl, { sourceId, media, mode, format, runId });
      if (timeSpec && timeSpec.mode && timeSpec.mode !== TIME_FILTER_MODES.ALL) {
        applyTimeFilterParams(nextUrl, timeSpec);
      }
      return nextUrl.toString();
    }
    function getNextPageUrl(runId, media, mode, format, sourceId, timeSpec = null) {
      const nextHref = getRawNextPageHref();
      if (!nextHref) {
        return "";
      }
      return buildNextPageUrl(
        nextHref,
        runId,
        media,
        mode,
        format,
        sourceId,
        timeSpec
      );
    }
    function createBlobUrl(content, mimeType) {
      objectUrlSeq += 1;
      const blob = new Blob(
        [content],
        {
          type: mimeType
        }
      );
      const url = URL.createObjectURL(
        blob
      );
      registerObjectUrl(url);
      return url;
    }
    function triggerDownload(url, fileName) {
      const a = document.createElement("a");
      a.style.display = "none";
      a.href = url;
      a.download = fileName;
      a.rel = "noopener";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    function createDownloads2(items, selectedMedia, mode, selectedFields, selectedFormats, options) {
      const validation = validateSelectedFields(selectedFields);
      if (!validation.valid) {
        throw new Error(validation.error);
      }
      if (!selectedFormats || selectedFormats.size === 0) {
        throw new Error("\u81F3\u5C11\u9700\u8981\u9009\u62E9\u4E00\u4E2A\u5BFC\u51FA\u683C\u5F0F\uFF0C\u8BF7\u52FE\u9009\u8981\u751F\u6210\u7684\u6587\u4EF6\u683C\u5F0F\u3002");
      }
      const pureDownloads = createDownloads(
        items,
        selectedMedia,
        mode,
        selectedFields,
        selectedFormats,
        // 方案里的自定义列名从这里进产物：只改表头文字，取数键不变
        options || {}
      );
      const datePart = (/* @__PURE__ */ new Date()).toISOString().split("T")[0].replaceAll("-", "");
      const base = `douban-${selectedMedia}-${mode}-${datePart}`;
      const downloads = {};
      if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET) && pureDownloads.spreadsheet) {
        downloads.spreadsheet = {
          fileName: `${base}.csv`,
          url: createBlobUrl(
            pureDownloads.spreadsheet.content,
            "text/csv;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS.NOTION) && pureDownloads.notion) {
        const bundle = pureDownloads.notion.bundle;
        if (bundle) {
          downloads.notion = {
            fileName: bundle.fileName,
            url: createBlobUrl(bundle.content, "application/zip"),
            perDatabase: pureDownloads.notion.perDatabase,
            database: pureDownloads.notion.database,
            // zip 形态：正文走 .md 页面，CSV 只是属性表
            bundle,
            // 不再为 zip 里已经装着的那份 CSV 额外建一个 Blob URL：
            // 多建等于白占内存，也会被 E2E 的"每个交付物恰好一个 URL"抓到（E2E.35）。
            csvFileName: pureDownloads.notion.fileName
          };
        } else {
          downloads.notion = {
            fileName: pureDownloads.notion.fileName || `${base}.notion.csv`,
            url: createBlobUrl(
              pureDownloads.notion.content,
              "text/csv;charset=utf-8;"
            ),
            perDatabase: pureDownloads.notion.perDatabase,
            database: pureDownloads.notion.database
          };
        }
      }
      if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN) && pureDownloads.obsidian) {
        const bundle = pureDownloads.obsidian.bundle;
        const looseFiles = pureDownloads.obsidian.files || [];
        if (bundle) {
          downloads.obsidian = {
            bundle: {
              fileName: bundle.fileName,
              url: createBlobUrl(bundle.content, "application/zip")
            },
            files: [],
            fileCount: looseFiles.length,
            count: pureDownloads.obsidian.count || looseFiles.length
          };
        } else {
          downloads.obsidian = {
            bundle: null,
            files: looseFiles.map((f) => ({
              fileName: f.fileName,
              url: createBlobUrl(f.content, "text/markdown;charset=utf-8;")
            })),
            fileCount: looseFiles.length,
            count: pureDownloads.obsidian.count || looseFiles.length
          };
        }
      }
      if (selectedFormats.has(EXPORT_FORMATS.DOCX) && pureDownloads.docx) {
        downloads.docx = {
          fileName: pureDownloads.docx.fileName,
          url: createBlobUrl(pureDownloads.docx.content, pureDownloads.docx.mimeType),
          stats: pureDownloads.docx.stats
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS.JSON) && pureDownloads.json) {
        downloads.json = {
          fileName: `${base}.json`,
          url: createBlobUrl(
            pureDownloads.json.content,
            "application/json;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS.XLSX) && pureDownloads.xlsx) {
        downloads.xlsx = {
          fileName: `${base}.xlsx`,
          url: createBlobUrl(pureDownloads.xlsx.content, XLSX_MIME_TYPE)
        };
      }
      return downloads;
    }
    const SUBJECT_MEDIA_CN = { book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" };
    function dialogColumnCounts() {
      const out = {};
      for (const media of SUBJECT_MEDIA) {
        const plan = collectFieldDialogPlan(media);
        out[media] = { shown: plan.shown.length, hidden: plan.hidden.length };
      }
      return out;
    }
    function collectFieldDialogPlan(selectedMedia) {
      if (!SUBJECT_MEDIA.includes(selectedMedia)) {
        return { shown: collectFieldOptions(selectedMedia), hidden: [] };
      }
      const plan = mediaFieldPlan(selectedMedia);
      return { shown: plan.shown, hidden: plan.hidden };
    }
    function collectFieldOptions(selectedMedia) {
      const options = FIELD_SCHEMA.map((f) => ({
        key: f.id,
        label: f.label,
        required: f.requiredForNotion
      }));
      if (selectedMedia === "broadcast") {
        BROADCAST_FIELD_SCHEMA.forEach((f) => {
          options.push({
            key: f.id,
            label: `${f.label}\uFF08\u5E7F\u64AD\uFF09`,
            required: f.id === "bodyMarkdown"
          });
        });
      }
      if (selectedMedia === "note") {
        NOTE_FIELD_SCHEMA.forEach((f) => {
          options.push({
            key: f.id,
            label: `${f.label}\uFF08\u65E5\u8BB0\uFF09`,
            required: f.id === "bodyMarkdown"
          });
        });
      }
      if (selectedMedia === "backup") {
        const byKey = new Map(options.map((o) => [o.key, o]));
        const addOrMerge = (f, suffix, required) => {
          const hit = byKey.get(f.id);
          if (hit) {
            hit.label = `${hit.label}${suffix}`;
            hit.required = hit.required || required;
            return;
          }
          const opt = { key: f.id, label: `${f.label}${suffix}`, required };
          options.push(opt);
          byKey.set(f.id, opt);
        };
        NOTE_FIELD_SCHEMA.forEach((f) => addOrMerge(f, "\uFF08\u65E5\u8BB0\uFF09", f.id === "bodyMarkdown"));
        BROADCAST_FIELD_SCHEMA.forEach(
          (f) => addOrMerge(f, byKey.get(f.id) && String(byKey.get(f.id).label).includes("\uFF08") ? "/\u5E7F\u64AD\uFF09" : "\uFF08\u5E7F\u64AD\uFF09", f.id === "bodyMarkdown")
        );
      }
      return options;
    }
    const FORMAT_HINT = "\u9009\u62E9\u53C2\u8003\uFF1A\u65E5\u8BB0\u8981\u6253\u5370/\u53D1\u7ED9\u522B\u4EBA \u2192 Word\uFF1B\u8981\u5165\u77E5\u8BC6\u5E93 \u2192 Markdown\uFF1B\u8981\u7B5B\u9009\u7EDF\u8BA1 \u2192 CSV / XLSX / Notion\uFF1B\u8981\u957F\u671F\u5907\u4EFD \u2192 JSON\u3002";
    const FORMAT_OPTIONS = [
      { key: EXPORT_FORMATS.SPREADSHEET, label: "\u901A\u7528\u8868\u683C CSV" },
      { key: EXPORT_FORMATS.NOTION, label: "Notion CSV" },
      { key: EXPORT_FORMATS.OBSIDIAN, label: "Obsidian Markdown" },
      { key: EXPORT_FORMATS.XLSX, label: "Excel XLSX" },
      { key: EXPORT_FORMATS.DOCX, label: "Word \u6587\u6863 DOCX" },
      { key: EXPORT_FORMATS.JSON, label: "\u539F\u59CB JSON \u5907\u4EFD" }
    ];
    function prefStorage() {
      return typeof localStorage === "undefined" ? null : localStorage;
    }
    const profileBars = [];
    let profileUiHandle = null;
    function profileFieldUniverse() {
      return collectFieldOptions("backup");
    }
    function profileTaskUniverse() {
      return backupTaskDefinitions().map((task) => task.key);
    }
    function isProfileAutoRun() {
      try {
        const storage = prefStorage();
        return storage ? storage.getItem(PROFILE_AUTO_RUN_KEY) === "1" : false;
      } catch (error) {
        return false;
      }
    }
    function setProfileAutoRun(value) {
      try {
        const storage = prefStorage();
        if (!storage) return false;
        if (value) storage.setItem(PROFILE_AUTO_RUN_KEY, "1");
        else storage.removeItem(PROFILE_AUTO_RUN_KEY);
        return true;
      } catch (error) {
        return false;
      }
    }
    function activeProfile() {
      try {
        return profileUi().storeActive();
      } catch (error) {
        return null;
      }
    }
    function profileUi() {
      if (profileUiHandle) return profileUiHandle;
      const store = createProfileStore(prefStorage(), {
        key: PROFILES_PREF_KEY,
        logger: (kind, detail) => console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-${kind}: ${detail}`)
      });
      profileUiHandle = createProfileUi({
        scopeLabels: scopeLabelMap,
        document,
        store,
        fieldOptions: profileFieldUniverse,
        formatOptions: () => FORMAT_OPTIONS,
        taskKeys: profileTaskUniverse,
        isAutoRun: isProfileAutoRun,
        setAutoRun: setProfileAutoRun,
        downloadText: (fileName, text, mimeType) => {
          const url = createBlobUrl(text, mimeType || "application/json;charset=utf-8;");
          triggerDownload(url, fileName);
        },
        onNotice: (message) => {
          console.log(`[\u8C46\u74E3\u5907\u4EFD] ${message}`);
          try {
            setOverlayStatus(message);
          } catch (error) {
          }
        },
        onChanged: () => {
          for (const bar of profileBars) {
            try {
              bar.refresh();
            } catch (error) {
            }
          }
        }
      });
      profileUiHandle.storeActive = () => store.active();
      profileUiHandle.storeRef = store;
      return profileUiHandle;
    }
    function renderProfileBar(panelBody) {
      if (!panelBody) return;
      try {
        const bar = profileUi().renderBar(panelBody);
        if (bar) profileBars.push(bar);
      } catch (error) {
        console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-bar-failed: ${String(error && error.message || error)}`);
      }
    }
    function profileRunPlan() {
      try {
        return profileUi().planForRun();
      } catch (error) {
        console.warn(`[\u8C46\u74E3\u5907\u4EFD] profile-plan-failed: ${String(error && error.message || error)}`);
        return null;
      }
    }
    function profileAutoPlan() {
      if (!isProfileAutoRun()) return null;
      return profileRunPlan();
    }
    function conditionalFieldGroups() {
      return [
        { label: "\u65E5\u8BB0\u4E13\u5C5E\u5217", ids: NOTE_FIELD_IDS },
        { label: "\u5E7F\u64AD\u4E13\u5C5E\u5217", ids: BROADCAST_FIELD_IDS }
      ];
    }
    function filledFieldsNote(reconcile) {
      const filled = reconcile && reconcile.filled || [];
      const partial = reconcile && reconcile.partial || [];
      const omitted = reconcile && reconcile.omitted || [];
      const parts = [];
      if (filled.length) {
        parts.push(
          `\u65B9\u6848\u91CC\u6CA1\u63D0\u53CA${filled.map((g) => `${g.label}\uFF08${g.ids.length} \u5217\uFF09`).join("\u3001")}\uFF0C\u5DF2\u6309\u672C\u6B21\u5185\u5BB9\u81EA\u52A8\u8865\u9F50`
        );
      }
      if (partial.length) {
        parts.push(
          `\u65B9\u6848\u6CA1\u6709\u63D0\u53CA${partial.map((g) => g.label).join("\u3001")}\uFF0C\u4F46\u6B63\u6587\u4E0E\u53D1\u5E03\u65F6\u95F4\u4E22\u4E86\u5C31\u7B49\u4E8E\u6CA1\u5907\u4EFD\u5185\u5BB9\uFF0C\u5DF2\u4FDD\u7559\uFF1B\u5176\u4F59\u4E13\u5C5E\u5217\u6309\u65B9\u6848\u7701\u7565`
        );
      } else if (omitted.length) {
        parts.push(`\u65B9\u6848\u672A\u5305\u542B${omitted.map((g) => `${g.label}\uFF08${g.ids.length} \u5217\uFF09`).join("\u3001")}\uFF0C\u672C\u6B21\u5DF2\u7701\u7565`);
      }
      return parts.join("\uFF1B");
    }
    function autoSelectionFor(selectedMedia) {
      const plan = profileAutoPlan();
      if (!plan) return null;
      const options = collectFieldOptions(selectedMedia);
      const allowed = new Set(options.map((o) => o.key));
      const reconcile = reconcileProfileFields(plan.fields, allowed, conditionalFieldGroups());
      const fields = reconcile.fields;
      for (const o of options) {
        if (o.required) fields.add(o.key);
      }
      if (!fields.size || !plan.formats || plan.formats.size === 0) return null;
      const note = filledFieldsNote(reconcile);
      return {
        fields,
        formats: plan.formats,
        notes: note ? [...plan.notes || [], note] : plan.notes,
        columnLabels: plan.columnLabels
      };
    }
    function autoRunColumnLabels(auto) {
      if (auto && auto.columnLabels) return auto.columnLabels;
      return (profileRunPlan() || {}).columnLabels || null;
    }
    function profileStamp() {
      const profile = activeProfile();
      if (!profile) return null;
      return {
        id: profile.id,
        name: profile.name,
        builtin: profile.id === DEFAULT_PROFILE_ID,
        customised: !isDefaultLike(profile),
        schemaVersion: PROFILE_SCHEMA_VERSION
      };
    }
    function promptFieldSelection(selectedMedia) {
      return new Promise((resolve) => {
        const universe = collectFieldOptions(selectedMedia);
        const dialogPlan = collectFieldDialogPlan(selectedMedia);
        const options = dialogPlan.shown;
        const hiddenOptions = dialogPlan.hidden;
        const allIds = universe.map((o) => o.key);
        const requiredIds = universe.filter((o) => o.required).map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FIELD_PREF_KEY,
          schemaVersion: FIELD_PREF_VERSION,
          requiredIds
        });
        const remembered = memory.load(allIds);
        const profile = activeProfile();
        const plan = profileRunPlan();
        let initialChecked = remembered.ok ? remembered.values : null;
        let noticeText = remembered.ok ? "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u5B57\u6BB5\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002" : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002";
        if (profile && Array.isArray(profile.fields) && plan && plan.fields) {
          const allowed = new Set(allIds);
          const reconcile = reconcileProfileFields(plan.fields, allowed, conditionalFieldGroups());
          const picked = reconcile.fields;
          for (const id of requiredIds) picked.add(id);
          if (picked.size) {
            initialChecked = picked;
            const fillNote = filledFieldsNote(reconcile);
            noticeText = `\u5DF2\u6309\u65B9\u6848\u300C${profile.name}\u300D\u9884\u7F6E ${picked.size} \u5217\uFF1B\u8FD9\u91CC\u6539\u52A8\u53EA\u5F71\u54CD\u672C\u6B21\uFF0C\u4E0D\u4F1A\u52A8\u65B9\u6848\u3002` + (fillNote ? `\uFF08${fillNote}\uFF09` : "");
          }
        }
        let expanded = hiddenOptions.some((h) => initialChecked && initialChecked.has(h.key));
        const listBox = document.createElement("div");
        listBox.setAttribute("data-dbx-field-list", "1");
        let group = null;
        const currentOptions = () => expanded ? options.concat(hiddenOptions) : options;
        const renderList = () => {
          group && group.container && group.container.remove();
          group = createCheckboxList(document, {
            options: currentOptions(),
            // 无记忆也无方案时 null → 组件默认全选（保持旧行为：第一次导出就是全列）
            checked: initialChecked
          });
          group.container.setAttribute("data-dbx-field-expanded", expanded ? "1" : "0");
          listBox.appendChild(group.container);
          toggleLabel.textContent = expanded ? `\u6536\u8D77\u8FD9\u4E00\u7C7B\u522B\u7528\u4E0D\u5230\u7684 ${hiddenOptions.length} \u5217` : `\u663E\u793A\u88AB\u81EA\u52A8\u6536\u8D77\u7684 ${hiddenOptions.length} \u5217\uFF08\u5176\u5B83\u7C7B\u522B\u624D\u4F1A\u6709\u503C\uFF09`;
        };
        const toggleLabel = document.createElement("button");
        toggleLabel.type = "button";
        toggleLabel.style.cssText = "border:1px solid #ccc;background:#fff;color:#2c7be5;border-radius:6px;padding:6px 10px;font-size:12px;cursor:pointer;margin:0 0 8px 0;";
        toggleLabel.setAttribute("data-dbx-field-toggle", "1");
        toggleLabel.addEventListener("click", () => {
          initialChecked = new Set(group.selectedValues());
          expanded = !expanded;
          renderList();
        });
        renderList();
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = hiddenOptions.length ? `${noticeText} \u672C\u6B21\u662F${SUBJECT_MEDIA_CN[selectedMedia] || selectedMedia}\u5BFC\u51FA\uFF0C\u5DF2\u81EA\u52A8\u6536\u8D77 ${hiddenOptions.length} \u4E2A\u8FD9\u4E00\u7C7B\u522B\u4E0D\u4F1A\u51FA\u73B0\u7684\u5B57\u6BB5\uFF08\u5BFC\u51FA\u5217\u540D\u4E0E\u4EE5\u524D\u4E00\u81F4\uFF0C\u4E0D\u5F71\u54CD\u5DF2\u5BFC\u5165\u7684 Notion \u5E93\uFF09\u3002` : noticeText;
        notice.setAttribute("data-dbx-field-notice", "1");
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B57\u6BB5",
          description: "\u53D6\u6D88\u52FE\u9009\u4E0D\u9700\u8981\u7684\u5B57\u6BB5\uFF0C\u53EF\u8BA9\u5BFC\u51FA\u7684 CSV \u66F4\u7B80\u6D01\u3002\u5E26 \u201C\u5FC5\u9700\u201D \u6807\u8BB0\u7684\u5B57\u6BB5\uFF08\u5982\u6807\u9898/Name\uFF09\u4E0D\u53EF\u53D6\u6D88\uFF0C\u5426\u5219 Notion \u5BFC\u5165\u4F1A\u7F3A\u5C11\u5173\u952E\u5217\u3002",
          contentNodes: [notice, toggleLabel, listBox],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88\u5BFC\u51FA", kind: "secondary" },
            { value: "ok", label: "\u786E\u8BA4\u5BFC\u51FA", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const selected = new Set(group.selectedValues());
            if (selected.size === 0) {
              resolve(null);
              return;
            }
            memory.save([...selected]);
            lastFieldSelection = [...selected];
            resolve(selected);
          }
        });
      });
    }
    let lastFieldSelection = null;
    function promptFormatSelection(explicitFormat, options = {}) {
      return new Promise((resolve) => {
        const allKeys = FORMAT_OPTIONS.map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FORMAT_PREF_KEY,
          // 格式偏好独立计版本：加一种格式（如 docx）不该把用户的字段勾选一起作废
          schemaVersion: FORMAT_PREF_VERSION
        });
        const remembered = memory.load(allKeys);
        let legacy = [];
        if (!remembered.ok && remembered.reason !== "no-storage") {
          try {
            const raw = prefStorage() && prefStorage().getItem(FORMAT_PREF_KEY);
            legacy = normalizeLegacyFormatSelection(raw, allKeys, FORMAT_VALUE_ALIASES);
          } catch (_) {
            legacy = [];
          }
        }
        const panelChoice = explicitFormat === EXPORT_FORMATS.ALL ? null : explicitFormat;
        const resolved = resolveFormatSelection({
          allKeys,
          explicit: panelChoice,
          remembered: remembered.ok ? remembered.values : null,
          legacy,
          defaults: () => explicitFormat === EXPORT_FORMATS.ALL ? new Set(allKeys) : new Set(allKeys)
        });
        let initial = resolved.values;
        const activeProfileForFormats = activeProfile();
        let profileFormatNote = "";
        if (activeProfileForFormats && Array.isArray(activeProfileForFormats.formats) && resolved.source !== "explicit") {
          const allowed = new Set(allKeys);
          const picked = new Set(activeProfileForFormats.formats.filter((key) => allowed.has(key)));
          if (picked.size) {
            initial = picked;
            profileFormatNote = `\u5DF2\u6309\u65B9\u6848\u300C${activeProfileForFormats.name}\u300D\u9884\u7F6E ${picked.size} \u790D\u683C\u5F0F\uFF1B\u8FD9\u91CC\u6539\u52A8\u53EA\u5F71\u54CD\u672C\u6B21\uFF0C\u4E0D\u4F1A\u52A8\u65B9\u6848\u3002`;
          }
        }
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = profileFormatNote || (resolved.source === "explicit" ? `\u5DF2\u6309\u4F60\u5728\u9762\u677F\u91CC\u7684\u9009\u62E9\uFF1A${labelForFormat(explicitFormat)}\u3002\u8FD9\u91CC\u53EF\u4EE5\u518D\u52A0\u5176\u4ED6\u683C\u5F0F\u3002` : resolved.source === "history" ? explicitFormat === EXPORT_FORMATS.ALL ? `\u9762\u677F\u9009\u4E86\u300C\u5168\u90E8\u5BFC\u51FA\u300D\uFF0C\u4F46\u6CBF\u7528\u4E0A\u6B21\u8BB0\u5F55\u7684 ${resolved.values.size} \u9879\uFF1B\u9700\u8981\u5168\u90E8\u8BF7\u70B9\u300C\u5168\u9009\u300D\u3002` : "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u683C\u5F0F\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002" : resolved.source === "legacy" ? "\u5DF2\u4ECE\u65E7\u7248\u8BB0\u5F55\u6062\u590D\u683C\u5F0F\u9009\u62E9\uFF08\u65B0\u7248\u683C\u5F0F\u5217\u8868\u5DF2\u66F4\u65B0\uFF0C\u65E0\u6548\u9879\u5DF2\u5FFD\u7565\uFF09\u3002" : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002");
        const group = createCheckboxList(document, {
          options: FORMAT_OPTIONS,
          checked: [...initial],
          // 开「全选/反选」工具条：面板选了「全部导出」而这里按记忆只勾了一部分时，
          // 用户可以一键补齐，而不是逐个点。
          showToolbar: true
        });
        let inlineSave = null;
        try {
          inlineSave = profileUi().createInlineSaveRow({
            getRun: () => {
              const base = activeProfile() || {};
              return {
                fields: lastFieldSelection || base.fields || null,
                formats: [...group.selectedValues()],
                scope: options && options.profileScope || base.scope || null,
                time: options && options.profileTime || base.time || null,
                enrich: base.enrich !== false,
                columnLabels: base.columnLabels || null
              };
            }
          });
        } catch (error) {
          console.warn(`[\u8C46\u74E3\u5907\u4EFD] inline-save-row-failed: ${String(error && error.message || error)}`);
          inlineSave = null;
        }
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u6587\u4EF6\u683C\u5F0F",
          description: FORMAT_HINT + " \u53EF\u591A\u9009\uFF1B\u53EA\u52FE\u4E00\u79CD\u4E5F\u80FD\u6B63\u5E38\u5BFC\u51FA\u3002",
          contentNodes: inlineSave ? [notice, group.container, inlineSave.container] : [notice, group.container],
          actions: [
            { value: "cancel", label: "\u53D6\u6D88\u5BFC\u51FA", kind: "secondary" },
            { value: "ok", label: "\u786E\u8BA4\u5BFC\u51FA", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok" && action.value !== "save-profile") {
              resolve(null);
              return;
            }
            const selected = new Set(group.selectedValues());
            if (selected.size === 0) {
              setOverlayStatus("\u672A\u9009\u62E9\u4EFB\u4F55\u683C\u5F0F\uFF0C\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
              resolve(null);
              return;
            }
            memory.save([...selected]);
            resolve(selected);
          }
        });
      });
    }
    function promptResumeOrRestart(state) {
      return new Promise((resolve) => {
        const completedCount = state.items.filter((item) => item.fetchStatus === "completed").length;
        const failedCount = state.items.filter((item) => item.fetchStatus === "failed").length;
        const pendingCount = state.items.filter((item) => item.fetchStatus === "pending").length;
        const totalCount = state.items.length;
        openDialog(document, {
          title: "\u68C0\u6D4B\u5230\u5DF2\u6709\u672A\u5B8C\u6210\u7684\u5BFC\u51FA\u4EFB\u52A1",
          description: `\u5DF2\u6709 ${totalCount} \u6761\u6761\u76EE\uFF08\u5DF2\u5B8C\u6210 ${completedCount}\uFF0C\u5931\u8D25 ${failedCount}\uFF0C\u672A\u6293\u53D6 ${pendingCount}\uFF09\u3002
\u300C\u6062\u590D\u300D\u53EA\u8865\u6293\u672A\u5B8C\u6210\u7684\u90E8\u5206\uFF1B\u300C\u91CD\u65B0\u5F00\u59CB\u300D\u4F1A\u6E05\u6389\u5168\u90E8\u8FDB\u5EA6\u91CD\u65B0\u6293\u3002`,
          // 遮罩点击与 ESC 一律按"取消"处理：误点继续抓取 = 白跑一小时，比误点取消危险得多
          backdrop: "none",
          contentNodes: [],
          actions: [
            { value: "cancel", label: "\u5148\u4E0D\u5BFC\u51FA", kind: "secondary" },
            { value: "restart", label: "\u91CD\u65B0\u5F00\u59CB", kind: "secondary" },
            { value: "resume", label: "\u6062\u590D\u5BFC\u51FA", kind: "primary" }
          ],
          onClose: (reason, action) => {
            const value = action && action.value;
            resolve(value === "restart" ? "restart" : value === "resume" ? "resume" : null);
          }
        });
      });
    }
    async function exportAll(sourceId, selectedMedia, mode, state, format, options) {
      const partial = Boolean(options && options.keepState);
      const items = state.items;
      setOverlayStatus(
        `\u51C6\u5907\u5BFC\u51FA...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u603B\u6761\u76EE\u6570\uFF1A${items.length}`
      );
      if (!items.length) {
        alert(
          "\u5F53\u524D\u9875\u6761\u76EE\u672A\u88AB\u8BC6\u522B\u3002\u8BF7\u91CD\u65B0\u4ECE\u7B2C\u4E00\u9875\u5BFC\u51FA\uFF0C\u6216\u628A\u9875\u9762\u7ED3\u6784\u622A\u56FE\u53D1\u7ED9\u6211\u7EE7\u7EED\u9002\u914D\u3002"
        );
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
        return;
      }
      const auto = autoSelectionFor(selectedMedia);
      const selectedFields = auto ? auto.fields : await promptFieldSelection(selectedMedia);
      if (selectedFields === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      let exportItems = items;
      const statusStamp = { fetch: null, export: null, stats: null, skipped: "" };
      {
        const distinct = new Set(
          items.filter((i) => isStatusMedia(i && (i.media || i.mediaType))).map((i) => normalizeCollectionStatus(i.media || i.mediaType, i.status)).filter((n) => n.known).map((n) => `${n.media}|${n.code}`)
        );
        if (!auto && distinct.size > 1) {
          const picked = await promptExportStatusFilter("\u5BFC\u51FA\uFF1A\u9009\u62E9\u8981\u4EA4\u4ED8\u7684\u6536\u85CF\u72B6\u6001", {
            items,
            description: "\u53EA\u5F71\u54CD\u672C\u6B21\u5BFC\u51FA\u7684\u6587\u4EF6\uFF0C\u4E0D\u4F1A\u91CD\u65B0\u6293\u53D6\uFF0C\u4E5F\u4E0D\u4F1A\u5220\u6539\u672C\u5730\u65AD\u70B9\u5B58\u6863\u3002"
          });
          if (!picked) {
            setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u53EF\u7EE7\u7EED\u6216\u6362\u4E00\u79CD\u72B6\u6001\u91CD\u65B0\u5BFC\u51FA\u3002");
            return;
          }
          if (picked.skipped) {
            statusStamp.skipped = picked.skipped;
          } else {
            const result = filterItemsByCollectionStatus(items, picked.statuses);
            exportItems = result.items;
            statusStamp.export = picked.statuses;
            statusStamp.stats = { kept: result.keptCount, dropped: result.droppedCount, unknown: result.unknown, byMedia: result.byMedia, applied: result.applied };
            if (!exportItems.length) {
              setOverlayStatus("\u6309\u6240\u9009\u6536\u85CF\u72B6\u6001\u7B5B\u5B8C\u6CA1\u6709\u6761\u76EE\u53EF\u5BFC\u51FA\uFF08\u5B58\u6863\u672A\u6539\u52A8\uFF09\u3002");
              return;
            }
            if (result.unknown.length) {
              console.log(`[\u8C46\u74E3\u5907\u4EFD] ${result.unknown.length} \u6761\u6536\u85CF\u72B6\u6001\u65E0\u6CD5\u8BC6\u522B\uFF0C\u5DF2\u4FDD\u7559\uFF1A${result.unknown.map((u) => `${u.media}:${u.raw || "(\u7A7A)"}(${u.reason})`).join(", ")}`);
            }
            setOverlayStatus(describeStatusFilter(picked.statuses, result));
          }
        }
      }
      const selectedFormats = auto ? auto.formats : await promptFormatSelection(format);
      if (selectedFormats === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      if (auto && auto.notes && auto.notes.length) {
        console.log(`[\u8C46\u74E3\u5907\u4EFD] ${auto.notes.join(" / ")}`);
        setOverlayStatus(`\u6309\u65B9\u6848\u76F4\u63A5\u5BFC\u51FA\uFF1A${auto.notes.join(" / ")}`);
      }
      let downloads;
      try {
        downloads = createDownloads2(
          exportItems,
          selectedMedia,
          mode,
          selectedFields,
          selectedFormats,
          // 方案的自定义列名对"直接导出"和"逐项确认"两条路都生效：列名属于方案，
          // 用户没勾那个复选框不该改变它。
          { columnLabels: autoRunColumnLabels(auto) }
        );
      } catch (error) {
        setOverlayStatus(
          `\u5BFC\u51FA\u88AB\u963B\u6B62\uFF1A${String(error?.message || error)}`
        );
        alert(
          String(error?.message || error)
        );
        return;
      }
      const downloadOrder = [
        EXPORT_FORMATS.SPREADSHEET,
        EXPORT_FORMATS.NOTION,
        EXPORT_FORMATS.XLSX,
        EXPORT_FORMATS.DOCX,
        EXPORT_FORMATS.OBSIDIAN,
        EXPORT_FORMATS.JSON
      ];
      const delivered = [];
      let downloadError = null;
      try {
        for (const fmt of downloadOrder) {
          if (!selectedFormats.has(fmt)) continue;
          const entry = downloads[fmt];
          if (!entry) continue;
          if (fmt === EXPORT_FORMATS.NOTION && entry.bundle && entry.bundle.url) {
            triggerDownload(entry.bundle.url, entry.bundle.fileName);
            delivered.push({
              format: fmt,
              fileName: entry.bundle.fileName,
              url: entry.bundle.url,
              note: `${entry.database || "Notion"} \u5206\u5E93 / ${entry.bundle.fileCount || 0} \u4E2A\u6587\u4EF6`
            });
            releaseObjectUrl(entry.bundle.url, OBJECT_URL_RELEASE_GRACE_MS);
            await sleep(600);
            continue;
          }
          if (fmt === EXPORT_FORMATS.OBSIDIAN) {
            if (entry.bundle && entry.bundle.url) {
              triggerDownload(entry.bundle.url, entry.bundle.fileName);
              delivered.push({
                format: fmt,
                fileName: entry.bundle.fileName,
                url: entry.bundle.url,
                note: `${entry.count || entry.fileCount || 0} \u7BC7\u5DF2\u6253\u5305`
              });
              releaseObjectUrl(entry.bundle.url, OBJECT_URL_RELEASE_GRACE_MS);
              await sleep(600);
              continue;
            }
            const obsidianFiles = entry.files || [];
            for (const file of obsidianFiles) {
              if (!file || !file.url) continue;
              triggerDownload(file.url, file.fileName);
              delivered.push({ format: fmt, fileName: file.fileName, url: file.url });
              releaseObjectUrl(file.url, OBJECT_URL_RELEASE_GRACE_MS);
              await sleep(400);
            }
            continue;
          }
          if (!entry.url) continue;
          triggerDownload(entry.url, entry.fileName);
          delivered.push({ format: fmt, fileName: entry.fileName, url: entry.url });
          releaseObjectUrl(entry.url, OBJECT_URL_RELEASE_GRACE_MS);
          await sleep(1200);
        }
      } catch (error) {
        downloadError = error;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u4E0B\u8F7D\u89E6\u53D1\u5F02\u5E38\uFF1A",
          error
        );
      }
      const failedCount = items.filter((item) => item && item.fetchStatus === "failed").length;
      setOverlayStatus(
        `\u5BFC\u51FA\u5B8C\u6210\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u672C\u6B21\u4EA4\u4ED8\u6761\u76EE\u6570\uFF1A${exportItems.length}${statusStamp.stats ? `\uFF08\u6309\u6536\u85CF\u72B6\u6001\u7B5B\u6389 ${statusStamp.stats.dropped} \u6761\uFF0C\u5B58\u6863\u672A\u6539\u52A8\uFF09` : ""}
\u539F\u59CB\u6761\u76EE\u6570\uFF1A${items.length}${failedCount ? `\uFF08\u5176\u4E2D ${failedCount} \u6761\u6293\u53D6\u5931\u8D25\uFF0C\u53EF\u4ECE\u65AD\u70B9\u7EE7\u7EED\uFF09` : ""}
\u751F\u6210\u6587\u4EF6\u6570\uFF1A${delivered.length}${storageNotice ? "\n" + storageNotice : ""}`
      );
      if (!partial && options && options.reason) {
        setOverlayStatus(
          `${readOverlayStatus()}
\u8BF4\u660E\uFF1A${options.reason}`
        );
      }
      let renderError = null;
      try {
        renderRedownloadLinks(delivered);
      } catch (error) {
        renderError = error;
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA] \u91CD\u4E0B\u8F7D\u5165\u53E3\u6E32\u67D3\u5F02\u5E38\uFF1A",
          error
        );
      }
      if (partial) {
        const pendingCount = items.filter(
          (item) => item && (item.fetchStatus === "pending" || item.fetchStatus === "failed")
        ).length;
        setOverlayStatus(
          `\u5DF2\u5BFC\u51FA\u672C\u8F6E\u5B8C\u6210\u7684 ${items.length - pendingCount} \u6761\uFF08\u5171 ${items.length} \u6761\uFF09\u3002
\u672C\u8F6E\u672A\u6293\u5B8C\uFF0C\u5B58\u6863\u5DF2\u4FDD\u7559\uFF1A\u4E0B\u6B21\u6253\u5F00\u540C\u4E00\u9875\u9762\u70B9\u51FB\u5BFC\u51FA\u5373\u53EF\u7EED\u6293\u3002
` + (options.reason ? `\u539F\u56E0\uFF1A${options.reason}
` : "") + (storageNotice ? `${storageNotice}` : "")
        );
      } else {
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
      }
      if (renderError || downloadError) {
        const reason = String((downloadError || renderError)?.message || downloadError || renderError);
        setOverlayStatus(
          `\u6587\u4EF6\u5DF2\u751F\u6210 ${delivered.length} \u4E2A\uFF0C\u4F46\u9875\u9762\u4EA4\u4E92\u51FA\u9519\uFF1A${reason}
\u53EF\u4EE5\u76F4\u63A5\u5728\u6D4F\u89C8\u5668\u4E0B\u8F7D\u5217\u8868\u91CC\u67E5\u770B\u6587\u4EF6\u3002`
        );
      }
    }
    function resolveBroadcastFilterSpec(payload, state) {
      const fromUrl = readTimeFilterParams(new URLSearchParams(location.search));
      const spec = fromUrl || state && state.broadcast && state.broadcast.filter || { mode: TIME_FILTER_MODES.ALL };
      return spec;
    }
    function broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec, cursor) {
      const nextHref = getRawNextPageHref();
      if (!nextHref) return "";
      const url = new URL(nextHref, location.href);
      if (!/[?&](start|p|page|pn|offset)=/.test(url.search || "")) {
        url.searchParams.set("dbx_page", String((Number(cursor) || 0) + 1));
      }
      applyExportParams(url, { sourceId, media: selectedMedia, mode, format, runId: state.runId });
      applyTimeFilterParams(url, spec);
      return url.toString();
    }
    async function runBroadcastExportFlow(payload) {
      const currentStart = getBroadcastPageCursor();
      const { sourceId, media: selectedMedia, mode, format } = payload;
      let state = loadState(sourceId, selectedMedia, mode);
      if (!state || !Array.isArray(state.items) || !Array.isArray(state.visitedStarts)) {
        state = createNewState(sourceId, selectedMedia, mode);
      } else if (currentStart === 0 && state.items.length > 0) {
        const choice = await promptResumeOrRestart(state);
        if (choice === "restart") {
          clearState(sourceId, selectedMedia, mode);
          state = createNewState(sourceId, selectedMedia, mode);
        } else if (choice !== "resume") {
          setOverlayStatus("\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u8FDB\u5165\u672C\u9875\u9762\u4ECD\u53EF\u7EE7\u7EED\u3002");
          return;
        }
      }
      const spec = resolveBroadcastFilterSpec(payload, state);
      const filter = createDateFilter(spec, { now: /* @__PURE__ */ new Date() });
      if (!filter.ok) {
        setOverlayStatus(`\u65F6\u95F4\u8303\u56F4\u65E0\u6548\uFF1A${filter.error}`);
        alert(`\u65F6\u95F4\u8303\u56F4\u65E0\u6548\uFF1A${filter.error}
\u8BF7\u56DE\u5230\u5E7F\u64AD\u9875\u9762\u91CD\u65B0\u9009\u62E9\u8303\u56F4\u3002\u5DF2\u6293\u53D6\u7684\u6570\u636E\u4ECD\u5728\u5B58\u6863\u91CC\u3002`);
        return;
      }
      if (!state.broadcast || typeof state.broadcast !== "object") state.broadcast = {};
      state.broadcast.filter = spec;
      state.broadcast.filterLabel = filter.label;
      runToken = createCancellationToken();
      currentRateGate = createRateGate({ minStartIntervalMs: RATE_LIMIT_MS, jitterRatio: DETAIL_JITTER_RATIO });
      renderCancelButton();
      const detected = detectBroadcastListPage(document);
      if (detected.status === PARSE_STATUS.BLOCKED) {
        setOverlayStatus("\u9875\u9762\u88AB\u767B\u5F55/\u5B89\u5168\u9A8C\u8BC1\u62E6\u4F4F\uFF0C\u5DF2\u505C\u6B62\u7FFB\u9875\u3002\u5DF2\u6709\u7684\u5E7F\u64AD\u4ECD\u5728\u5B58\u6863\u91CC\uFF0C\u767B\u5F55\u540E\u4ECE\u540C\u4E00\u9875\u7EE7\u7EED\u5373\u53EF\u3002");
        if (state.items.length) {
          await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
            keepState: true,
            reason: detected.reason
          });
        }
        return;
      }
      if (detected.status === PARSE_STATUS.STRUCTURE_MISMATCH) {
        setOverlayStatus(`\u672A\u8BC6\u522B\u5230\u5E7F\u64AD\u5217\u8868\u7ED3\u6784\uFF08${detected.reason}\uFF09\u3002\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\u3002`);
        alert("\u672A\u8BC6\u522B\u5230\u5E7F\u64AD\u5217\u8868\u7ED3\u6784\uFF1A\u53EF\u80FD\u9875\u9762\u5DF2\u6539\u7248\uFF0C\u6216\u5F53\u524D\u4E0D\u662F\u5E7F\u64AD\u5217\u8868\u9875\u3002\n\u5DF2\u6293\u53D6\u7684\u6570\u636E\u4ECD\u5728\u5B58\u6863\u91CC\uFF0C\u53EF\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002");
        return;
      }
      const parsed = parseBroadcastItems(document, { now: /* @__PURE__ */ new Date() });
      const page = summarizeBroadcastPage({ items: parsed.items, filter, start: currentStart, pageType: parsed.status });
      const mergeStats = mergeBroadcastPage(state, { items: parsed.items, summary: page });
      state.visitedStarts = Array.isArray(state.visitedStarts) ? state.visitedStarts : [];
      if (!state.visitedStarts.includes(currentStart)) state.visitedStarts.push(currentStart);
      saveState(sourceId, selectedMedia, mode, state);
      const progress = broadcastProgressLine(state, filter);
      if (parsed.items.length === 0) {
        if (currentStart === 0 && state.items.length === 0) {
          setOverlayStatus("\u8FD9\u4E2A\u8D26\u53F7\u76EE\u524D\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5E7F\u64AD\uFF08\u5217\u8868\u7ED3\u6784\u6B63\u5E38\uFF0C\u6761\u76EE\u4E3A 0\uFF09\u3002");
          return;
        }
        setOverlayStatus(`\u7FFB\u9875\u5230\u7B2C ${currentStart} \u6761\u4F4D\u7F6E\u7ED3\u675F\u3002${progress}`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {});
        return;
      }
      if (runToken && runToken.cancelled) {
        setOverlayStatus(`\u5DF2\u505C\u6B62\u672C\u8F6E\u6293\u53D6\uFF0C\u6B63\u5728\u5BFC\u51FA\u5DF2\u6536\u96C6\u7684 ${state.items.length} \u6761\u3002
\u5B58\u6863\u5DF2\u4FDD\u7559\uFF0C\u4E0B\u6B21\u53EF\u7EE7\u7EED\u3002`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
          keepState: true,
          reason: "\u7528\u6237\u505C\u6B62"
        });
        return;
      }
      const stopDecision = decideBroadcastStop(state, filter);
      const nextPageUrl = broadcastNextPageUrl(state, selectedMedia, mode, format, sourceId, spec, currentStart);
      setOverlayStatus(
        `${progress}
\u672C\u9875 ${parsed.items.length} \u6761\uFF08\u8303\u56F4\u5185 ${page.inRange}\uFF0C\u66F4\u65E9 ${page.before}\uFF0C\u66F4\u665A ${page.after}\uFF0C\u65E0\u65F6\u95F4 ${page.undated}\uFF09` + (mergeStats.duplicates ? `\uFF0C\u9875\u5185\u91CD\u590D ${mergeStats.duplicates} \u6761\u5DF2\u5408\u5E76` : "") + (parsed.duplicateIds.length ? `\uFF0C\u4E0E\u5B58\u6863\u540C id ${parsed.duplicateIds.length} \u6761` : "")
      );
      if (stopDecision.stop) {
        const stopWhy = `\u5DF2\u5230\u8FBE\u6240\u9009\u65F6\u95F4\u8303\u56F4\u7684\u4E0B\u754C\uFF0C\u505C\u6B62\u7FFB\u9875\uFF08\u8BC1\u636E\uFF1A${stopDecision.reason} ${stopDecision.evidence}\uFF09`;
        setOverlayStatus(`${stopWhy}\u3002${progress}`);
        await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, { reason: stopWhy });
        return;
      }
      if (nextPageUrl) {
        await sleep(RATE_LIMIT_MS);
        if (runToken && runToken.cancelled) {
          setOverlayStatus(`\u5DF2\u505C\u6B62\u672C\u8F6E\u6293\u53D6\uFF0C\u6B63\u5728\u5BFC\u51FA\u5DF2\u6536\u96C6\u7684 ${state.items.length} \u6761\u3002`);
          await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {
            keepState: true,
            reason: "\u7528\u6237\u505C\u6B62"
          });
          return;
        }
        setOverlayStatus(`${progress}
\u6B63\u5728\u7FFB\u9875\u7EE7\u7EED\u6536\u96C6...`);
        navigateTo(nextPageUrl, "\u7FFB\u9875");
        return;
      }
      await exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, {});
    }
    async function exportBroadcastState(sourceId, selectedMedia, mode, state, format, filter, options) {
      const selected = selectBroadcastExportItems(state, filter);
      if (!selected.items.length) {
        const why = selected.counts && selected.counts.dropped ? `\uFF08\u8303\u56F4\u5185 0 \u6761\uFF0C\u5B58\u6863\u91CC\u6709 ${selected.storedTotal} \u6761\u88AB\u65F6\u95F4\u8303\u56F4\u6392\u9664\uFF09` : `\uFF08\u5B58\u6863 ${selected.storedTotal} \u6761\uFF09`;
        const stopWhy = options && options.reason ? `\u505C\u6B62\u539F\u56E0\uFF1A${options.reason}\u3002` : "";
        setOverlayStatus(`${stopWhy}\u6240\u9009\u65F6\u95F4\u8303\u56F4\u5185\u6CA1\u6709\u53EF\u5BFC\u51FA\u7684\u5E7F\u64AD${why}\u3002\u653E\u5BBD\u8303\u56F4\u6216\u56DE\u5230\u672C\u9875\u9009\u62E9"\u5168\u90E8\u65F6\u95F4"\u3002`);
        return;
      }
      await exportAll(sourceId, selectedMedia, mode, { ...state, items: selected.items }, format, {
        ...options,
        // 早停/正常结束说明"范围之外的没再翻"；partial 说明"没抓完，可续"
        reason: options && options.reason ? options.reason : filter.active ? `\u65F6\u95F4\u8303\u56F4\uFF1A${filter.label}` : ""
      });
    }
    const BACKUP_STATE_MEDIA = "backup";
    const BACKUP_STATE_MODE = "full";
    function backupPeopleOf(payload) {
      return String(getPeopleIdFromUrl() || payload && payload.sourceId || "").trim();
    }
    function normalizeBackupTasks(state, people) {
      return restoreBackupTasks(state && state.backup && state.backup.tasks || [], { people });
    }
    function promptBackupResume(tasks, state) {
      return new Promise((resolve) => {
        const rows = (tasks || []).map((t) => {
          const mark = t.status === "done" ? "\u5DF2\u5B8C\u6210" : t.status === "skipped" ? "\u672C\u6B21\u4E0D\u5907" : t.status === "failed" ? `\u5931\u8D25\uFF08${t.error || "\u672A\u77E5"}\uFF09` : t.pages ? `\u4E2D\u65AD\u4E8E\u7B2C ${t.pages} \u9875` : "\u672A\u5F00\u59CB";
          return `\xB7 ${t.label}\uFF1A${mark}\uFF0C${t.items} \u6761`;
        });
        openDialog(document, {
          title: "\u68C0\u6D4B\u5230\u4E0A\u4E00\u6B21\u5907\u4EFD\u7684\u8FDB\u5C55",
          description: `\u5DF2\u6709 ${state.items.length} \u6761\u6761\u76EE\u3002
${rows.join("\n")}`,
          // 遮罩点击/ESC 一律算取消：误点"重新开始"等于把几小时的抓取清零
          backdrop: "none",
          contentNodes: [],
          actions: [
            { value: "cancel", label: "\u5148\u4E0D\u5904\u7406", kind: "secondary" },
            { value: "restart", label: "\u6E05\u96F6\u91CD\u65B0\u5907\u4EFD", kind: "secondary" },
            { value: "repack", label: "\u76F4\u63A5\u6253\u5305\u4E0A\u6B21\u7684\u7ED3\u679C", kind: "secondary" },
            { value: "resume", label: "\u7EE7\u7EED\u6293\u53D6\u672A\u5B8C\u6210\u90E8\u5206", kind: "primary" }
          ],
          onClose: (reason, action) => {
            const value = action && action.value;
            resolve(value === "restart" || value === "repack" || value === "resume" ? value : null);
          }
        });
      });
    }
    function statusesOfAll() {
      return { book: [...STATUS_CODES], movie: [...STATUS_CODES], music: [...STATUS_CODES] };
    }
    function statusesFromInclude(include) {
      const out = {};
      for (const media of ["book", "movie", "music"]) {
        out[media] = statusesOf(media).filter((st) => include && include[statusTaskKey(media, st.code)]).map((st) => st.code);
      }
      return out;
    }
    function promptBackupScope(people) {
      return new Promise((resolve) => {
        const defs = backupTaskDefinitions();
        const profile = activeProfile();
        const scoped = profile && Array.isArray(profile.scope) ? new Set(profile.scope) : null;
        const initialKeys = scoped ? defs.map((d) => d.key).filter((key) => scoped.has(key)) : Object.keys(defaultBackupInclude());
        const initial = new Set(initialKeys);
        const sections = [];
        for (const group of backupTasksByMedia()) {
          const subject = group.tasks.some((t) => t.kind === "subject");
          const title = document.createElement("div");
          title.style.cssText = "font-weight:600;font-size:13px;margin:12px 0 6px 0;color:#333;";
          title.setAttribute("data-dbx-scope-group", group.media);
          title.textContent = subject ? `${group.label} \xB7 \u9009\u62E9\u6536\u85CF\u72B6\u6001\uFF08\u53EF\u53EA\u52FE\u4E00\u4E2A\uFF0C\u4E5F\u53EF\u4EFB\u610F\u7EC4\u5408\uFF09` : group.label;
          const list = createCheckboxList(document, {
            options: group.tasks.map((t) => ({ key: t.key, label: subject ? t.statusLabel : t.label, required: false })),
            checked: group.tasks.map((t) => t.key).filter((key) => initial.has(key))
          });
          list.container.setAttribute("data-dbx-scope-media", group.media);
          sections.push({ media: group.media, subject, tasks: group.tasks, list, title });
        }
        const PRESETS = [
          { label: "\u5168\u90E8", pick: null },
          { label: "\u53EA\u8981\u4E66\u5F71\u97F3", pick: (k) => /^(book|movie|music)-/.test(k) },
          { label: "\u53EA\u8981\u97F3\u4E50", pick: (k) => /^music-/.test(k) },
          { label: "\u53EA\u8981\u65E5\u8BB0 + \u5E7F\u64AD", pick: (k) => /^(notes|broadcasts)$/.test(k) }
        ];
        const presetBar = document.createElement("div");
        presetBar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin:10px 0 0 0;";
        presetBar.setAttribute("data-dbx-scope-presets", "1");
        for (const preset2 of PRESETS) {
          const btnP = document.createElement("button");
          btnP.type = "button";
          btnP.style.cssText = "border:1px solid #ccc;background:#fff;color:#2c7be5;border-radius:6px;padding:4px 8px;font-size:12px;cursor:pointer;";
          btnP.textContent = preset2.label;
          btnP.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks.map((t) => t.key).filter((key) => !preset2.pick || preset2.pick(key));
              section.list.setAll(false);
              section.list.apply(keys);
              for (const input of section.list.inputs) {
                input.dispatchEvent(new Event("change", { bubbles: true }));
              }
            }
            renderSummary();
          });
          presetBar.appendChild(btnP);
        }
        const summary = document.createElement("p");
        summary.style.cssText = "margin:12px 0 0 0;font-size:12px;color:#666;line-height:1.6;white-space:pre-line;";
        summary.setAttribute("data-dbx-scope-summary", "1");
        const readSelection = () => {
          const statuses = {};
          const include = {};
          for (const section of sections) {
            const picked = new Set(section.list.selectedValues());
            for (const task of section.tasks) include[task.key] = picked.has(task.key);
            if (section.subject) {
              statuses[section.media] = section.tasks.filter((t) => picked.has(t.key)).map((t) => t.statusCode);
            }
          }
          return { statuses, include };
        };
        const MEDIA_CN = { book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" };
        let enrichInput = null;
        const renderSummary = () => {
          const { statuses, include } = readSelection();
          const lines = [];
          for (const media of ["book", "movie", "music"]) {
            const codes = statuses[media] || [];
            lines.push(codes.length ? `\xB7 ${MEDIA_CN[media]}\uFF1A${codes.map((c) => labelForCode(media, c)).join("\u3001")}` : `\xB7 ${MEDIA_CN[media]}\uFF1A\u4E0D\u6293`);
          }
          lines.push(`\xB7 \u65E5\u8BB0\uFF1A${include.notes ? "\u6293" : "\u4E0D\u6293"} / \u5E7F\u64AD\uFF1A${include.broadcasts ? "\u6293" : "\u4E0D\u6293"}`);
          const plan = describeBackupPlan({
            include,
            statuses,
            enrichDetails: enrichInput ? enrichInput.checked : true,
            formats: null,
            columns: dialogColumnCounts()
          });
          summary.textContent = `\u672C\u6B21\u5C06\u6293\u53D6\uFF1A
${lines.join("\n")}${plan.warnings.length ? `
\u6CE8\u610F\uFF1A${plan.warnings.join("\n      ")}` : ""}`;
          summary.setAttribute("data-dbx-plan-warnings", String(plan.warnings.length));
          return { statuses, include };
        };
        for (const section of sections) {
          for (const input of section.list.inputs) input.addEventListener("change", renderSummary);
        }
        renderSummary();
        const enrich = document.createElement("label");
        enrich.style.cssText = "display:flex;gap:6px;align-items:flex-start;margin:10px 0 0 0;font-size:13px;";
        const enrichChecked = !profile || profile.enrich !== false;
        enrich.innerHTML = `<input type="checkbox"${enrichChecked ? " checked" : ""} style="margin-top:3px;" data-dbx-enrich-input="1">`;
        enrichInput = enrich.querySelector("input");
        const enrichText = document.createElement("span");
        enrichText.textContent = "\u8865\u5168\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\uFF08\u9ED8\u8BA4\u5F00\u542F\uFF09\u3002\u6BCF\u4E2A\u6761\u76EE\u591A\u4E00\u6B21\u8BF7\u6C42\uFF0C\u51E0\u767E\u6761\u8981\u7B49\u5341\u51E0\u5230\u51E0\u5341\u5206\u949F\uFF1B\u4E2D\u9014\u53EF\u505C\uFF0C\u4E0B\u6B21\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002";
        enrich.appendChild(enrichText);
        const enrichWarn = document.createElement("p");
        enrichWarn.style.cssText = "display:none;margin:6px 0 0 0;padding:8px 10px;font-size:12px;line-height:1.6;border-radius:6px;background:#fff4e6;color:#b35c00;border:1px solid #ffd8a8;white-space:pre-line;";
        enrichWarn.setAttribute("data-dbx-enrich-warn", "1");
        const syncEnrichNotice = (doc) => {
          const on = enrichInput.checked;
          enrichWarn.style.display = on ? "none" : "block";
          if (!on) {
            enrichWarn.textContent = `\u53EA\u5907\u5217\u8868\u9875\u7684\u8BDD\uFF0C\u8FD9\u4E9B\u5217\u4F1A\u6574\u5217\u4E3A\u7A7A\uFF1A${detailOnlyShortLabels().slice(0, 8).join(" / ")} \u7B49 ${detailOnlyShortLabels().length} \u5217\u3002\u5BFC\u51FA\u7ED3\u679C\u4F1A\u660E\u663E\u4E0D\u5168\uFF08\u771F\u673A\u7EDF\u8BA1\u8FC7\uFF1A\u7528\u6237\u62FF\u5230\u7684\u7A7A\u5217\u51E0\u4E4E\u5168\u90E8\u6765\u81EA\u8FD9\u4E00\u9009\u62E9\uFF09\u3002`;
          }
          const root = doc || document;
          const primary = root.querySelector("[data-dbx-primary]");
          if (primary) primary.textContent = on ? "\u5F00\u59CB\u5907\u4EFD" : "\u5F00\u59CB\u5907\u4EFD\uFF08\u53EA\u5BFC\u5217\u8868\u9875\uFF0C\u4F1A\u6709\u7A7A\u5217\uFF09";
        };
        enrichInput.addEventListener("change", () => {
          syncEnrichNotice();
          renderSummary();
        });
        const note = document.createElement("p");
        note.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        note.textContent = `\u5C06\u5728\u5F53\u524D\u9875\u9762\u91CC\u4EE5\u53EA\u8BFB\u65B9\u5F0F\u6293\u53D6 ${people} \u7684\u516C\u5F00\u8D44\u6599\uFF0C\u5168\u90E8\u5728\u4F60\u672C\u5730\u6D4F\u89C8\u5668\u5185\u5B8C\u6210\uFF0C\u4E0D\u4E0A\u4F20\u4EFB\u4F55\u6570\u636E\u3002${scoped ? `
\uFF08\u5DF2\u6309\u65B9\u6848\u300C${profile.name}\u300D\u9884\u7F6E ${scoped.size} \u4E2A\u7C7B\u522B\uFF0C\u6539\u52A8\u53EA\u5F71\u54CD\u672C\u6B21\uFF09` : ""}`;
        const contentNodes = [note];
        for (const section of sections) contentNodes.push(section.title, section.list.container);
        contentNodes.push(presetBar, summary, enrich, enrichWarn);
        const dlg = openDialog(document, {
          title: "\u4E00\u952E\u5168\u91CF\u5907\u4EFD\uFF1A\u9009\u62E9\u8303\u56F4",
          description: "\u52FE\u9009\u8981\u5907\u4EFD\u7684\u5185\u5BB9\u4E0E\u8C46\u74E3\u6536\u85CF\u72B6\u6001\u3002\u4E2D\u9014\u53EF\u4EE5\u70B9\u300C\u505C\u6B62\u672C\u8F6E\u6293\u53D6\u300D\uFF0C\u5DF2\u6293\u5230\u7684\u90E8\u5206\u4F1A\u4FDD\u7559\u5E76\u53EF\u4EE5\u6253\u5305\u4EA4\u4ED8\u3002",
          contentNodes,
          // §一-4：一个都没勾就不许开始 —— 空选择不是"抓全部"的暗号，
          // 悄悄抓全量会让用户以为备份做完了，实际多花了半小时请求。
          validate: () => {
            const { include } = readSelection();
            const any = Object.values(include).some(Boolean);
            return any ? "" : "\u8BF7\u81F3\u5C11\u52FE\u9009\u4E00\u9879\u5185\u5BB9\u6216\u6536\u85CF\u72B6\u6001\u518D\u5F00\u59CB\u5907\u4EFD\uFF1A\u5168\u90FD\u6CA1\u52FE\u7684\u8BDD\u6CA1\u6709\u4EFB\u4F55\u4E1C\u897F\u53EF\u6293\u3002";
          },
          actions: [
            { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
            { value: "ok", label: "\u5F00\u59CB\u5907\u4EFD", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const { statuses, include } = renderSummary();
            resolve({
              include,
              statuses,
              enrichDetails: Boolean(enrich.querySelector("input")?.checked)
            });
          }
        });
        syncEnrichNotice(dlg.panel);
      });
    }
    function promptUnifiedBackupConfig(people) {
      return new Promise((resolve) => {
        const defs = backupTaskDefinitions();
        const profile = activeProfile();
        const scoped = profile && Array.isArray(profile.scope) ? new Set(profile.scope) : null;
        const initialKeys = scoped ? defs.map((d) => d.key).filter((key) => scoped.has(key)) : Object.keys(defaultBackupInclude());
        const initialScope = new Set(initialKeys);
        const makeSectionHeading = (step, textLabel) => {
          const el = document.createElement("div");
          el.style.cssText = "font-weight:600;font-size:13px;color:#1a3a6c;margin:14px 0 6px 0;padding-top:10px;border-top:1px solid #eee;";
          el.textContent = `${step} ${textLabel}`;
          return el;
        };
        const h1 = makeSectionHeading("\u2460", "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5185\u5BB9\u4E0E\u72B6\u6001");
        h1.style.marginTop = "4px";
        h1.style.borderTop = "none";
        h1.style.paddingTop = "0";
        const sections = [];
        for (const group of backupTasksByMedia()) {
          const subject = group.tasks.some((t) => t.kind === "subject");
          const title = document.createElement("div");
          title.style.cssText = "font-weight:600;font-size:12px;margin:8px 0 4px 0;color:#444;";
          title.setAttribute("data-dbx-scope-group", group.media);
          title.textContent = group.label;
          const list = createCheckboxList(document, {
            options: group.tasks.map((t) => ({ key: t.key, label: subject ? t.statusLabel : t.label, required: false })),
            checked: group.tasks.map((t) => t.key).filter((key) => initialScope.has(key))
          });
          list.container.setAttribute("data-dbx-scope-media", group.media);
          sections.push({ media: group.media, subject, tasks: group.tasks, list, title });
        }
        const PRESETS = [
          { label: "\u5168\u90E8", pick: null },
          { label: "\u53EA\u8981\u4E66\u5F71\u97F3", pick: (k) => /^(book|movie|music)-/.test(k) },
          { label: "\u53EA\u8981\u4E66\u7C4D", pick: (k) => /^book-/.test(k) },
          { label: "\u53EA\u8981\u7535\u5F71", pick: (k) => /^movie-/.test(k) },
          { label: "\u53EA\u8981\u97F3\u4E50", pick: (k) => /^music-/.test(k) },
          { label: "\u53EA\u8981\u65E5\u8BB0 + \u5E7F\u64AD", pick: (k) => /^(notes|broadcasts)$/.test(k) }
        ];
        const presetBar = document.createElement("div");
        presetBar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin:0 0 8px 0;";
        presetBar.setAttribute("data-dbx-scope-presets", "1");
        for (const preset of PRESETS) {
          const btnP = document.createElement("button");
          btnP.type = "button";
          btnP.style.cssText = "border:1px solid #c9daf8;background:#f5f9ff;color:#2c7be5;border-radius:14px;padding:3px 10px;font-size:12px;cursor:pointer;";
          btnP.textContent = preset.label;
          btnP.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks.map((t) => t.key).filter((key) => !preset.pick || preset.pick(key));
              section.list.setAll(false);
              section.list.apply(keys);
              for (const input of section.list.inputs) input.dispatchEvent(new Event("change", { bubbles: true }));
            }
            renderSummary();
          });
          presetBar.appendChild(btnP);
        }
        const h2 = makeSectionHeading("\u2461", "\u65F6\u95F4\u8303\u56F4\uFF08\u4F5C\u7528\u4E8E\u4E66\u5F71\u97F3\u6807\u8BB0\u65E5\u671F\u3001\u65E5\u8BB0\u4E0E\u5E7F\u64AD\uFF09");
        const timeWrap = document.createElement("div");
        timeWrap.setAttribute("data-dbx-unified-time", "1");
        timeWrap.innerHTML = `
          <select id="dbx-unified-time-range" style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;">
            ${timeRangeSelectOptions()}
          </select>
          <div id="dbx-unified-time-extra" style="display:none;margin-top:8px;display:none;">
            <select id="dbx-unified-time-year" style="width:100%;padding:7px 8px;border:1px solid #ccc;border-radius:6px;margin-bottom:6px;font-size:12px;">
              ${yearOptions()}
            </select>
            <div style="display:flex;gap:6px;">
              <input id="dbx-unified-time-from" type="text" placeholder="\u8D77\u59CB 2024-01-01" style="flex:1;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;box-sizing:border-box;">
              <input id="dbx-unified-time-to" type="text" placeholder="\u7ED3\u675F 2024-12-31" style="flex:1;padding:7px 8px;border:1px solid #ccc;border-radius:6px;font-size:12px;box-sizing:border-box;">
            </div>
          </div>
        `;
        const timeRangeEl = timeWrap.querySelector("#dbx-unified-time-range");
        const timeExtraEl = timeWrap.querySelector("#dbx-unified-time-extra");
        const timeYearEl = timeWrap.querySelector("#dbx-unified-time-year");
        const timeFromEl = timeWrap.querySelector("#dbx-unified-time-from");
        const timeToEl = timeWrap.querySelector("#dbx-unified-time-to");
        if (profile && profile.time && profile.time.mode) {
          timeRangeEl.value = profile.time.mode;
          if (profile.time.year && timeYearEl) timeYearEl.value = String(profile.time.year);
          if (profile.time.from && timeFromEl) timeFromEl.value = String(profile.time.from);
          if (profile.time.to && timeToEl) timeToEl.value = String(profile.time.to);
        }
        const syncTimeExtra = () => {
          const mode = timeRangeEl.value;
          const showYear = mode === TIME_FILTER_MODES.YEAR;
          const showCustom = mode === TIME_FILTER_MODES.CUSTOM;
          timeExtraEl.style.display = showYear || showCustom ? "block" : "none";
          if (timeYearEl) timeYearEl.style.display = showYear ? "block" : "none";
          if (timeFromEl && timeFromEl.parentElement) timeFromEl.parentElement.style.display = showCustom ? "flex" : "none";
        };
        timeRangeEl.addEventListener("change", syncTimeExtra);
        syncTimeExtra();
        const readTimeSpec = () => ({
          mode: timeRangeEl.value || TIME_FILTER_MODES.ALL,
          year: timeYearEl ? timeYearEl.value : "",
          from: timeFromEl ? timeFromEl.value.trim() : "",
          to: timeToEl ? timeToEl.value.trim() : ""
        });
        const h3 = makeSectionHeading("\u2462", "\u5BFC\u51FA\u683C\u5F0F\uFF08\u6309\u7C7B\u578B\u72EC\u7ACB\u5206\u8868\uFF09");
        const defaultFormats = profile && Array.isArray(profile.formats) && profile.formats.length ? profile.formats : [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON];
        const formatGroup = createCheckboxList(document, {
          options: [
            { key: EXPORT_FORMATS.XLSX, label: "Excel \u5DE5\u4F5C\u7C3F (.xlsx\uFF0C\u542B\u591A Sheet \u6C47\u603B\u603B\u8868 \xB7 \u63A8\u8350)" },
            { key: EXPORT_FORMATS.JSON, label: "\u539F\u59CB JSON \u5907\u4EFD\uFF08\u5B8C\u6574\u6570\u636E\u5F52\u6863 \xB7 \u63A8\u8350\uFF09" },
            { key: EXPORT_FORMATS.SPREADSHEET, label: "\u901A\u7528\u8868\u683C CSV\uFF08\u5404\u7C7B\u578B\u72EC\u7ACB\u5E72\u51C0\u8868\u5934\uFF09" },
            { key: EXPORT_FORMATS.OBSIDIAN, label: "Markdown / Obsidian \u7B14\u8BB0" },
            { key: EXPORT_FORMATS.NOTION, label: "Notion \u5206\u5E93\u5305\uFF08CSV + \u89C6\u56FE\u914D\u7F6E + \u6307\u5357\uFF09" },
            { key: EXPORT_FORMATS.DOCX, label: "Word \u6587\u6863 (.docx\uFF0C\u9002\u5408\u65E5\u8BB0\u6253\u5370\u9605\u8BFB)" }
          ],
          checked: defaultFormats,
          showToolbar: true
        });
        formatGroup.container.setAttribute("data-dbx-unified-formats", "1");
        const h4 = makeSectionHeading("\u2463", "\u6293\u53D6\u6DF1\u5EA6");
        const enrichChecked = !profile || profile.enrich !== false;
        const depthWrap = document.createElement("div");
        depthWrap.style.cssText = "display:flex;flex-direction:column;gap:6px;font-size:12px;";
        depthWrap.innerHTML = `
          <label style="display:flex;gap:8px;align-items:flex-start;padding:8px 10px;border:1px solid #d6e4ff;border-radius:6px;background:#f8fbff;cursor:pointer;">
            <input type="checkbox" data-dbx-enrich-input="1" ${enrichChecked ? "checked" : ""} style="margin-top:2px;">
            <span><b>\u5B8C\u6574\u6A21\u5F0F\uFF08\u63A8\u8350\u9ED8\u8BA4\uFF09</b>\uFF1A\u9010\u6761\u6293\u53D6\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\uFF08\u4F5C\u8005\u3001\u5BFC\u6F14\u3001\u51FA\u7248\u793E\u3001ISBN\u3001\u8C46\u74E3\u8BC4\u5206\u7B49\uFF09\u53CA\u65E5\u8BB0\u5168\u6587\u4E0E\u56FE\u7247\u3002\u53D6\u6D88\u52FE\u9009\u5219\u5207\u4E3A<b>\u5FEB\u901F\u6A21\u5F0F\uFF08\u4EC5\u5217\u8868\u9875\uFF09</b>\uFF0C\u901F\u5EA6\u66F4\u5FEB\u4F46\u8BE6\u60C5\u5217\u4F1A\u7559\u7A7A\u3002</span>
          </label>
        `;
        const enrichInput = depthWrap.querySelector("[data-dbx-enrich-input]");
        const advancedDetails = document.createElement("details");
        advancedDetails.style.cssText = "margin-top:12px;border:1px solid #eee;border-radius:6px;padding:8px 10px;background:#fafafa;font-size:12px;";
        advancedDetails.setAttribute("data-dbx-unified-advanced", "1");
        advancedDetails.innerHTML = `
          <summary style="cursor:pointer;font-weight:600;color:#555;">\u9AD8\u7EA7\u9009\u9879\uFF08\u8868\u5934\u517C\u5BB9 / \u4FDD\u5B58\u4E3A\u5BFC\u51FA\u65B9\u6848\uFF09</summary>
          <div style="margin-top:8px;display:flex;flex-direction:column;gap:8px;">
            <label style="display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;">
              <input type="checkbox" id="dbx-unified-legacy-headers">
              <span>\u4F7F\u7528\u65E7\u7248\u4E2D\u82F1\u53CC\u8BED\u8868\u5934\uFF08\u517C\u5BB9\u5DF2\u5EFA\u597D\u7684\u65E7 Notion / Excel \u6A21\u677F\uFF09</span>
            </label>
          </div>
        `;
        const legacyHeadersInput = advancedDetails.querySelector("#dbx-unified-legacy-headers");
        const migrationWrap = document.createElement("label");
        migrationWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        migrationWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-migration-pack">
          <span>\u9644\u5E26\u8DE8\u5E73\u53F0\u8FC1\u79FB\u5305\uFF08Letterboxd / Goodreads / NeoDB CSV\uFF0C\u6253\u5305\u5230 <code>migration/</code>\uFF09</span>
        `;
        advancedDetails.querySelector("div").appendChild(migrationWrap);
        const migrationPackInput = migrationWrap.querySelector("#dbx-unified-migration-pack");
        const htmlGalleryWrap = document.createElement("label");
        htmlGalleryWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        htmlGalleryWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-html-gallery">
          <span>\u9644\u5E26\u79BB\u7EBF\u9759\u6001 HTML \u4E66\u5F71\u97F3\u753B\u5ECA\u4E0E\u5E74\u5EA6\u7EDF\u8BA1\u770B\u677F\uFF08<code>douban-archive.html</code> + <code>stats/culture-report.md</code>\uFF09</span>
        `;
        advancedDetails.querySelector("div").appendChild(htmlGalleryWrap);
        const htmlGalleryInput = htmlGalleryWrap.querySelector("#dbx-unified-html-gallery");
        const extendedMediaWrap = document.createElement("label");
        extendedMediaWrap.style.cssText = "display:flex;gap:6px;align-items:center;cursor:pointer;color:#444;";
        extendedMediaWrap.innerHTML = `
          <input type="checkbox" id="dbx-unified-extended-media">
          <span>\u9644\u5E26\u6269\u5C55\u54C1\u7C7B\u6293\u53D6\uFF08\u957F\u8BC4 / \u6E38\u620F / \u821E\u53F0\u5267\uFF0C\u8F93\u51FA\u5230 <code>extended/</code>\uFF09</span>
        `;
        advancedDetails.querySelector("div").appendChild(extendedMediaWrap);
        const extendedMediaInput = extendedMediaWrap.querySelector("#dbx-unified-extended-media");
        const baselineWrap = document.createElement("div");
        baselineWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;padding-top:6px;border-top:1px dashed #e2e8f0;";
        baselineWrap.setAttribute("data-dbx-incremental-wrap", "1");
        baselineWrap.innerHTML = `
          <label style="font-weight:600;color:#444;">\u589E\u91CF\u540C\u6B65\uFF08\u53EF\u9009\uFF1A\u5BFC\u5165\u4E0A\u6B21\u5BFC\u51FA\u7684 JSON \u5907\u4EFD\uFF09</label>
          <input type="file" id="dbx-unified-baseline-file" accept=".json,application/json" style="font-size:11px;">
          <div id="dbx-unified-baseline-status" style="font-size:11px;color:#666;">\u672A\u5BFC\u5165\u57FA\u7EBF\uFF08\u6309\u5168\u91CF/\u65F6\u95F4\u8303\u56F4\u6293\u53D6\uFF09</div>
        `;
        advancedDetails.querySelector("div").appendChild(baselineWrap);
        const baselineFileInput = baselineWrap.querySelector("#dbx-unified-baseline-file");
        const baselineStatusEl = baselineWrap.querySelector("#dbx-unified-baseline-status");
        let selectedBaselineItems = null;
        if (baselineFileInput) {
          baselineFileInput.addEventListener("change", () => {
            const file = baselineFileInput.files && baselineFileInput.files[0];
            if (!file) {
              selectedBaselineItems = null;
              if (baselineStatusEl) baselineStatusEl.textContent = "\u672A\u5BFC\u5165\u57FA\u7EBF\uFF08\u6309\u5168\u91CF/\u65F6\u95F4\u8303\u56F4\u6293\u53D6\uFF09";
              return;
            }
            const reader = new FileReader();
            reader.onload = () => {
              const parsed = parseBaselineJson(String(reader.result || ""));
              if (!parsed.ok) {
                selectedBaselineItems = null;
                if (baselineStatusEl) {
                  baselineStatusEl.style.color = "#c0392b";
                  baselineStatusEl.textContent = `\u57FA\u7EBF\u65E0\u6548\uFF1A${parsed.error}`;
                }
                return;
              }
              selectedBaselineItems = parsed.items;
              if (baselineStatusEl) {
                baselineStatusEl.style.color = "#1b7f4b";
                baselineStatusEl.textContent = `\u5DF2\u8F7D\u5165 ${parsed.count} \u6761\u5386\u53F2\u57FA\u7EBF\uFF1A\u9047\u5230\u6574\u9875\u672A\u53D8\u5316\u5C06\u81EA\u52A8\u65E9\u505C\uFF0C\u5E76\u4FDD\u7559\u5DF2\u6709\u8BE6\u60C5\u9875\u6570\u636E\u3002`;
              }
            };
            reader.readAsText(file, "utf-8");
          });
        }
        const readSelection = () => {
          const statuses = {};
          const include = {};
          for (const section of sections) {
            const picked = new Set(section.list.selectedValues());
            for (const task of section.tasks) include[task.key] = picked.has(task.key);
            if (section.subject) {
              statuses[section.media] = section.tasks.filter((t) => picked.has(t.key)).map((t) => t.statusCode);
            }
          }
          return { statuses, include };
        };
        try {
          const inlineSave = profileUi().createInlineSaveRow({
            getRun: () => {
              const { include } = readSelection();
              const base = activeProfile() || {};
              return {
                fields: base.fields || null,
                formats: [...formatGroup.selectedValues()],
                scope: Object.entries(include).filter(([, v]) => v).map(([k]) => k),
                time: readTimeSpec(),
                enrich: Boolean(enrichInput && enrichInput.checked),
                columnLabels: base.columnLabels || null
              };
            }
          });
          if (inlineSave && inlineSave.node) {
            advancedDetails.querySelector("div").appendChild(inlineSave.node);
          }
        } catch (_) {
        }
        const summary = document.createElement("p");
        summary.style.cssText = "margin:10px 0 0 0;padding:8px 10px;border-radius:6px;background:#f6f8fa;font-size:12px;color:#555;line-height:1.6;white-space:pre-line;";
        summary.setAttribute("data-dbx-scope-summary", "1");
        const MEDIA_CN = { book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" };
        const renderSummary = () => {
          const { statuses, include } = readSelection();
          const pickedFormats = formatGroup.selectedValues();
          const lines = [];
          for (const media of ["book", "movie", "music"]) {
            const codes = statuses[media] || [];
            lines.push(codes.length ? `\xB7 ${MEDIA_CN[media]}\uFF1A${codes.map((c) => labelForCode(media, c)).join("\u3001")}` : `\xB7 ${MEDIA_CN[media]}\uFF1A\u4E0D\u6293`);
          }
          lines.push(`\xB7 \u65E5\u8BB0\uFF1A${include.notes ? "\u6293" : "\u4E0D\u6293"} / \u5E7F\u64AD\uFF1A${include.broadcasts ? "\u6293" : "\u4E0D\u6293"}`);
          lines.push(`\xB7 \u6A21\u5F0F\uFF1A${enrichInput && enrichInput.checked ? "\u5B8C\u6574\u6A21\u5F0F\uFF08\u542B\u8BE6\u60C5\u9875\u4E0E\u65E5\u8BB0\u6B63\u6587\uFF09" : "\u5FEB\u901F\u6A21\u5F0F\uFF08\u4EC5\u5217\u8868\u9875\uFF09"} \xB7 \u683C\u5F0F\uFF1A${pickedFormats.length} \u79CD`);
          summary.textContent = `\u672C\u6B21\u5BFC\u51FA\u9884\u89C8\uFF1A
${lines.join("\n")}`;
          return { statuses, include, formats: pickedFormats };
        };
        for (const section of sections) {
          for (const input of section.list.inputs) input.addEventListener("change", renderSummary);
        }
        for (const input of formatGroup.inputs) input.addEventListener("change", renderSummary);
        enrichInput?.addEventListener("change", renderSummary);
        renderSummary();
        const contentNodes = [];
        const scenarioWrap = document.createElement("div");
        scenarioWrap.style.cssText = "margin:0 0 10px 0;padding:8px 10px;border-radius:8px;background:#f4f8ff;border:1px solid #d6e4ff;";
        scenarioWrap.setAttribute("data-dbx-unified-presets", "1");
        const scenarioTitle = document.createElement("div");
        scenarioTitle.style.cssText = "font-size:12px;font-weight:600;color:#1a3a6c;margin-bottom:6px;";
        scenarioTitle.textContent = "\u5FEB\u6377\u573A\u666F\uFF08\u4E00\u952E\u5957\u7528\u8303\u56F4\u3001\u65F6\u95F4\u3001\u683C\u5F0F\u4E0E\u6293\u53D6\u6DF1\u5EA6\uFF09";
        scenarioWrap.appendChild(scenarioTitle);
        const scenarioRow = document.createElement("div");
        scenarioRow.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;";
        const SCENARIO_PRESETS = [
          {
            key: "full_archive",
            label: "\u{1F4E6} \u5B8C\u6574\u5168\u91CF\u5F52\u6863",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null
          },
          {
            key: "this_year",
            label: "\u{1F4C5} \u53EA\u5BFC\u4ECA\u5E74\u8BB0\u5F55",
            timeMode: TIME_FILTER_MODES.YEAR,
            year: String((/* @__PURE__ */ new Date()).getFullYear()),
            formats: [EXPORT_FORMATS.XLSX, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null
          },
          {
            key: "notion_migration",
            label: "\u{1F9E9} Notion \u5206\u5E93\u8FC1\u79FB",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.NOTION, EXPORT_FORMATS.JSON],
            enrich: true,
            pickScope: null
          },
          {
            key: "quick_preview",
            label: "\u26A1 \u6781\u901F\u6E05\u5355\u9884\u89C8",
            timeMode: TIME_FILTER_MODES.ALL,
            formats: [EXPORT_FORMATS.XLSX],
            enrich: false,
            pickScope: null
          }
        ];
        for (const sp of SCENARIO_PRESETS) {
          const btnS = document.createElement("button");
          btnS.type = "button";
          btnS.setAttribute("data-dbx-preset", sp.key);
          btnS.style.cssText = "border:1px solid #bcd4ff;background:#fff;color:#1a3a6c;border-radius:6px;padding:4px 9px;font-size:12px;cursor:pointer;";
          btnS.textContent = sp.label;
          btnS.addEventListener("click", () => {
            for (const section of sections) {
              const keys = section.tasks.map((t) => t.key).filter((key) => !sp.pickScope || sp.pickScope(key));
              section.list.setAll(false);
              section.list.apply(keys);
            }
            if (timeRangeEl) {
              timeRangeEl.value = sp.timeMode;
              if (sp.year && timeYearEl) timeYearEl.value = sp.year;
              syncTimeExtra();
            }
            formatGroup.setAll(false);
            formatGroup.apply(sp.formats);
            if (enrichInput) enrichInput.checked = Boolean(sp.enrich);
            renderSummary();
          });
          scenarioRow.appendChild(btnS);
        }
        scenarioWrap.appendChild(scenarioRow);
        contentNodes.push(scenarioWrap, h1, presetBar);
        for (const section of sections) contentNodes.push(section.title, section.list.container);
        contentNodes.push(h2, timeWrap, h3, formatGroup.container, h4, depthWrap, advancedDetails, summary);
        openDialog(document, {
          title: "\u81EA\u5B9A\u4E49\u5BFC\u51FA\u914D\u7F6E",
          description: `\u5C06\u4ECE ${people} \u7684\u516C\u5F00\u4E3B\u9875\u672C\u5730\u53EA\u8BFB\u6293\u53D6\u5E76\u6253\u5305\u4E0B\u8F7D\uFF0C\u4E00\u6B21\u914D\u7F6E\u5373\u53EF\u81EA\u52A8\u5B8C\u6210\uFF0C\u65E0\u9700\u4E2D\u9014\u53CD\u590D\u786E\u8BA4\u3002`,
          contentNodes,
          validate: () => {
            const { include } = readSelection();
            if (!Object.values(include).some(Boolean)) {
              return "\u8BF7\u81F3\u5C11\u52FE\u9009\u4E00\u9879\u8981\u5BFC\u51FA\u7684\u5185\u5BB9\u6216\u6536\u85CF\u72B6\u6001\u3002";
            }
            if (!formatGroup.selectedValues().length) {
              return "\u8BF7\u81F3\u5C11\u52FE\u9009\u4E00\u79CD\u5BFC\u51FA\u683C\u5F0F\u3002";
            }
            const tCheck = createDateFilter(readTimeSpec(), { now: /* @__PURE__ */ new Date() });
            if (!tCheck.ok) {
              return `\u65F6\u95F4\u8303\u56F4\u65E0\u6548\uFF1A${tCheck.error}`;
            }
            return "";
          },
          actions: [
            { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
            { value: "ok", label: "\u5F00\u59CB\u81EA\u5B9A\u4E49\u5BFC\u51FA", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            const { statuses, include, formats } = renderSummary();
            if (Array.isArray(selectedBaselineItems) && selectedBaselineItems.length) {
              setPendingBaselineItems(selectedBaselineItems);
            } else {
              setPendingBaselineItems(null);
            }
            setPendingMigrationPack(Boolean(migrationPackInput && migrationPackInput.checked));
            setPendingHtmlGallery(Boolean(htmlGalleryInput && htmlGalleryInput.checked));
            setPendingExtendedMedia(Boolean(extendedMediaInput && extendedMediaInput.checked));
            resolve({
              include,
              statuses,
              enrichDetails: Boolean(enrichInput && enrichInput.checked),
              formats,
              timeSpec: readTimeSpec(),
              legacyBilingualHeaders: Boolean(legacyHeadersInput && legacyHeadersInput.checked),
              preconfigured: true
            });
          }
        });
      });
    }
    function parseBackupPageItems(task, doc, url, filter) {
      if (task.kind === "note") {
        const result = parseNoteItems(doc, "note");
        let items2 = result.items;
        let skipped = 0;
        if (result.status === PARSE_STATUS.OK && filter && filter.active) {
          const filtered = filterItemsByTime(items2, filter);
          skipped = filtered.dropped.length;
          items2 = filtered.kept;
        }
        return { items: items2, rawItems: result.items, status: result.status, reason: result.reason, skippedByFilter: skipped };
      }
      if (task.kind === "broadcast") {
        const result = parseBroadcastItems(doc, { now: /* @__PURE__ */ new Date(), baseUrl: url });
        let items2 = result.items;
        let skipped = 0;
        if (result.status === PARSE_STATUS.OK && filter && filter.active) {
          const filtered = filterItemsByTime(items2, filter);
          skipped = filtered.dropped.length;
          items2 = filtered.kept;
        }
        return { items: items2, rawItems: result.items, status: result.status, reason: result.reason, skippedByFilter: skipped, page: summarizeBroadcastPage({ items: result.items, filter, start: readStartFromUrl(url), pageType: result.status }) };
      }
      const rawItems = parseCurrentPageItems(task.media, task.mode, doc, url);
      if (rawItems.length) {
        let items2 = rawItems;
        let skipped = 0;
        if (filter && filter.active) {
          const filtered = filterItemsByTime(rawItems, filter);
          skipped = filtered.dropped.length;
          items2 = filtered.kept;
        }
        return { items: items2, rawItems, status: PARSE_STATUS.OK, reason: "", skippedByFilter: skipped };
      }
      const items = rawItems;
      const empty = classifyEmptySubjectList2(doc);
      return {
        items,
        status: empty.confirmedEmpty ? PARSE_STATUS.EMPTY : PARSE_STATUS.STRUCTURE_MISMATCH,
        reason: empty.confirmedEmpty ? "" : empty.reason,
        emptyConfirmed: empty.confirmedEmpty
      };
    }
    function classifyEmptySubjectList2(doc) {
      return classifyEmptySubjectList(doc, LIST_CONTAINER_SELECTORS);
    }
    function collectArchiveEntries() {
      const storage = prefStorage();
      if (!storage) return { rows: [], corrupt: [], totals: { count: 0, items: 0, bytes: 0 }, storageUnavailable: true };
      let keys = [];
      try {
        keys = listStateKeys(storage);
      } catch (error) {
        return { rows: [], corrupt: [], totals: { count: 0, items: 0, bytes: 0 }, storageUnavailable: true };
      }
      const entries = keys.map((key) => {
        let raw = null;
        let bytes = 0;
        try {
          raw = storage.getItem(key);
          bytes = raw ? raw.length * 2 : 0;
        } catch (_) {
          raw = null;
        }
        return { key, raw, bytes };
      });
      return describeArchives(entries, { now: /* @__PURE__ */ new Date() });
    }
    function renderArchiveSection(panelBody) {
      const wrap = document.createElement("div");
      wrap.style.cssText = "border-top:1px solid #eee;margin-top:12px;padding-top:10px;";
      const title = document.createElement("div");
      title.style.cssText = "font-weight:600;margin-bottom:6px;";
      title.textContent = "\u672C\u5730\u65AD\u70B9\u5B58\u6863";
      wrap.appendChild(title);
      const body = document.createElement("div");
      body.style.cssText = "font-size:12px;color:#666;";
      wrap.appendChild(body);
      const makeButton = (label, color) => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.style.cssText = `border:1px solid #ddd;background:#fff;color:${color};border-radius:4px;padding:2px 6px;cursor:pointer;font-size:11px;`;
        return b;
      };
      const refresh = () => {
        const info = collectArchiveEntries();
        body.textContent = "";
        if (info.storageUnavailable) {
          const line = document.createElement("div");
          line.textContent = "\u6D4F\u89C8\u5668\u5B58\u50A8\u4E0D\u53EF\u7528\uFF08\u9690\u79C1\u6A21\u5F0F\u6216\u88AB\u7981\u7528\uFF09\uFF0C\u672C\u6B21\u65E0\u6CD5\u65AD\u70B9\u7EED\u6293\u3002";
          body.appendChild(line);
          return;
        }
        if (!info.rows.length && !info.corrupt.length) {
          const line = document.createElement("div");
          line.textContent = "\u76EE\u524D\u6CA1\u6709\u672A\u5B8C\u6210\u7684\u5B58\u6863\uFF1B\u5907\u4EFD\u5168\u90E8\u5B8C\u6210\u540E\u4F1A\u81EA\u52A8\u6E05\u7A7A\u3002";
          body.appendChild(line);
          return;
        }
        const sum = document.createElement("div");
        sum.style.cssText = "margin-bottom:6px;";
        sum.textContent = `\u5171 ${info.totals.count} \u4EFD\u5B58\u6863 \xB7 ${info.totals.items} \u6761\u76EE \xB7 \u7EA6 ${(info.totals.bytes / 1024 / 1024).toFixed(2)} MB`;
        body.appendChild(sum);
        for (const row of info.rows) {
          const line = document.createElement("div");
          line.style.cssText = "display:flex;gap:6px;align-items:center;margin-bottom:4px;";
          const text = document.createElement("span");
          text.style.cssText = "flex:1;";
          text.textContent = archiveRowSummary(row);
          const del = makeButton("\u6E05\u7406", "#666");
          del.addEventListener("click", () => {
            const key = `${STORAGE_PREFIX}:${row.sourceId}:${row.media}:${row.mode}`;
            openDialog(document, {
              title: "\u6E05\u7406\u8FD9\u4EFD\u5B58\u6863\uFF1F",
              description: `${archiveRowSummary(row)}
\u6E05\u6389\u4E4B\u540E\u8FD9\u4E00\u7C7B\u7684\u6293\u53D6\u8FDB\u5EA6\u5C31\u6CA1\u4E86\uFF0C\u53EA\u80FD\u4ECE\u5934\u518D\u6293\u3002\u5DF2\u4E0B\u8F7D\u7684\u6587\u4EF6\u4E0D\u53D7\u5F71\u54CD\u3002`,
              contentNodes: [],
              backdrop: "none",
              actions: [
                { value: "cancel", label: "\u4FDD\u7559", kind: "secondary" },
                { value: "ok", label: "\u6E05\u7406", kind: "primary" }
              ],
              onClose: (reason, action) => {
                if (!action || action.value !== "ok") return;
                removeState(localStorage, key, {
                  logger: (kind, detail) => console.warn(`[\u8C46\u74E3\u5907\u4EFD] ${kind}: ${detail}`)
                });
                refresh();
              }
            });
          });
          line.appendChild(text);
          line.appendChild(del);
          body.appendChild(line);
        }
        if (info.corrupt.length) {
          const bad = document.createElement("div");
          bad.style.cssText = "color:#c0392b;margin-top:6px;";
          bad.textContent = `\u53E6\u6709 ${info.corrupt.length} \u4EFD\u5B58\u6863\u8BFB\u4E0D\u51FA\u6765\uFF08\u53EF\u80FD\u662F\u5199\u5165\u65F6\u88AB\u6D4F\u89C8\u5668\u622A\u65AD\uFF09\u3002`;
          const cleanBad = makeButton("\u6E05\u6389\u8BFB\u4E0D\u51FA\u6765\u7684", "#c0392b");
          cleanBad.addEventListener("click", () => {
            for (const key of info.corrupt) removeState(localStorage, key);
            refresh();
          });
          bad.appendChild(cleanBad);
          body.appendChild(bad);
        }
      };
      refresh();
      panelBody.appendChild(wrap);
    }
    const PENDING_SCOPE_KEY = "douban_backup_pending_scope";
    const PENDING_SCOPE_VERSION = 1;
    let pendingBaselineItems = null;
    function setPendingBaselineItems(items) {
      pendingBaselineItems = Array.isArray(items) && items.length ? items : null;
    }
    function takePendingBaselineItems() {
      const items = pendingBaselineItems;
      pendingBaselineItems = null;
      return items;
    }
    let pendingMigrationPack = false;
    function setPendingMigrationPack(enabled) {
      pendingMigrationPack = Boolean(enabled);
    }
    function takePendingMigrationPack() {
      const flag = pendingMigrationPack;
      pendingMigrationPack = false;
      return flag;
    }
    let pendingHtmlGallery = false;
    function setPendingHtmlGallery(enabled) {
      pendingHtmlGallery = Boolean(enabled);
    }
    function takePendingHtmlGallery() {
      const flag = pendingHtmlGallery;
      pendingHtmlGallery = false;
      return flag;
    }
    let pendingExtendedMedia = false;
    function setPendingExtendedMedia(enabled) {
      pendingExtendedMedia = Boolean(enabled);
    }
    function takePendingExtendedMedia() {
      const flag = pendingExtendedMedia;
      pendingExtendedMedia = false;
      return flag;
    }
    const PENDING_SCOPE_TTL_MS = 15 * 60 * 1e3;
    function savePendingBackupScope(scope) {
      try {
        const storage = prefStorage();
        if (!storage) return false;
        storage.setItem(PENDING_SCOPE_KEY, JSON.stringify({
          v: PENDING_SCOPE_VERSION,
          t: Date.now(),
          scope
        }));
        return true;
      } catch (_) {
        return false;
      }
    }
    function takePendingBackupScope() {
      try {
        const storage = prefStorage();
        if (!storage) return null;
        const raw = storage.getItem(PENDING_SCOPE_KEY);
        if (!raw) return null;
        storage.removeItem(PENDING_SCOPE_KEY);
        const parsed = JSON.parse(raw);
        if (!parsed || parsed.v !== PENDING_SCOPE_VERSION || !parsed.scope || !parsed.scope.include) return null;
        if (typeof parsed.t !== "number" || Date.now() - parsed.t > PENDING_SCOPE_TTL_MS) return null;
        return parsed.scope;
      } catch (_) {
        return null;
      }
    }
    function promptBackupPreview(people, opts = {}) {
      return new Promise((resolve) => {
        const autoPlan = profileAutoPlan();
        const defs = backupTaskDefinitions();
        const include = {};
        for (const def of defs) {
          include[def.key] = autoPlan && Array.isArray(autoPlan.tasks) ? autoPlan.tasks.includes(def.key) : defaultBackupInclude()[def.key] !== false;
        }
        const statuses = statusesFromInclude(include);
        const plan = describeBackupPlan({
          include,
          statuses,
          enrichDetails: !autoPlan || autoPlan.enrich !== false,
          formats: autoPlan && autoPlan.formats ? [...autoPlan.formats] : null,
          columns: dialogColumnCounts(),
          timeLabel: opts.timeLabel || ""
        });
        const box = document.createElement("div");
        box.setAttribute("data-dbx-backup-preview", "1");
        box.style.cssText = "font-size:13px;line-height:1.8;color:#333;white-space:pre-line;";
        box.textContent = plan.lines.join("\n");
        const sub = document.createElement("p");
        sub.style.cssText = "margin:8px 0 0 0;font-size:12px;color:#888;white-space:pre-line;";
        const chosenKeys = defs.filter((d) => include[d.key]).map((d) => d.key);
        const scopeCtx = { scopeLabels: scopeLabelMap(), allowedTasks: defs.map((d) => d.key) };
        const fromPlan = Boolean(autoPlan && Array.isArray(autoPlan.tasks) && autoPlan.tasks.length);
        const sourceLine = fromPlan ? `\u65B9\u6848\u300C${(activeProfile() || {}).name || ""}\u300D\u9650\u5B9A\u4E86\u8303\u56F4\uFF1A${describeScope(chosenKeys, scopeCtx)}` : `\u9ED8\u8BA4\u5168\u9009\uFF1A${describeScope(chosenKeys, scopeCtx)}`;
        sub.textContent = `${sourceLine}
` + (plan.warnings.length ? `\u6CE8\u610F\uFF1A
${plan.warnings.map((w) => `  \xB7 ${w}`).join("\n")}` : "");
        sub.setAttribute("data-dbx-backup-preview-warnings", String(plan.warnings.length));
        const tip = document.createElement("p");
        tip.style.cssText = "margin:10px 0 0 0;font-size:12px;color:#666;";
        tip.textContent = "\u5404\u5A92\u4ECB\u5C06\u6309\u4E13\u5C5E\u6E05\u723D\u4E2D\u6587\u8868\u5934\u72EC\u7ACB\u5206\u8868\uFF08\u52FE\u9009 Excel \u65F6\u9644\u591A\u8868\u6C47\u603B\u5DE5\u4F5C\u7C3F\uFF0C\u65E5\u8BB0\u81EA\u52A8\u8865\u6293\u5B8C\u6574\u6B63\u6587\uFF09\u3002\u5168\u7A0B\u5728\u672C\u5730\u6D4F\u89C8\u5668\u53EA\u8BFB\u5B8C\u6210\uFF0C\u4E0D\u4E0A\u4F20\u4EFB\u4F55\u6570\u636E\u3002\u4E2D\u9014\u53EF\u505C\uFF0C\u4E0B\u6B21\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002";
        const scope = { include, statuses, enrichDetails: !autoPlan || autoPlan.enrich !== false };
        openDialog(document, {
          title: "\u8FD9\u6B21\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u4F1A\u5BFC\u51FA\u4EC0\u4E48",
          description: `\u7528\u6237 ${people || ""}\u3002\u4E0B\u9762\u662F\u672C\u6B21\u7684\u8303\u56F4\u4E0E\u53E3\u5F84\uFF0C\u968F\u65F6\u53EF\u4EE5\u6539\u3002`,
          contentNodes: [box, sub, tip],
          actions: [
            { value: "cancel", label: "\u5148\u4E0D\u5BFC", kind: "secondary" },
            { value: "adjust", label: "\u8C03\u6574\u8303\u56F4\u2026", kind: "secondary" },
            { value: "go", label: "\u5C31\u6309\u8FD9\u4E2A\u5F00\u59CB", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => resolve({ action: action ? action.value : "cancel", scope })
        });
      });
    }
    async function runBackupFlow(payload) {
      const people = backupPeopleOf(payload);
      if (!people) {
        alert("\u65E0\u6CD5\u786E\u5B9A\u8981\u5907\u4EFD\u54EA\u4E2A\u7528\u6237\u3002\u8BF7\u6253\u5F00\u81EA\u5DF1\u7684\u8C46\u74E3\u4E2A\u4EBA\u4E3B\u9875\uFF08https://www.douban.com/people/\u4F60\u7684ID/\uFF09\u518D\u70B9\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\u3002");
        return;
      }
      const sourceId = `backup-${people}`;
      let state = loadState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      if (!state) state = createNewState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      let tasks = normalizeBackupTasks(state, people);
      let repackOnly = false;
      if (state.items.length) {
        const choice = await promptBackupResume(tasks, state);
        if (!choice) {
          setOverlayStatus("\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u4ECD\u53EF\u7EE7\u7EED\u3002");
          return;
        }
        if (choice === "restart") {
          state = createNewState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
          tasks = buildBackupTasks({ people });
        } else if (choice === "repack") {
          repackOnly = true;
        }
      }
      const autoPlan = profileAutoPlan();
      const pendingScope = takePendingBackupScope();
      const scope = repackOnly ? (() => {
        const doneInclude = Object.fromEntries(tasks.map((t) => [t.key, t.status === "done"]));
        const all = statusesFromInclude(doneInclude);
        const statuses = Object.fromEntries(Object.entries(all).filter(([, codes]) => codes.length));
        return { include: Object.fromEntries(tasks.map((t) => [t.key, true])), statuses, enrichDetails: false };
      })() : pendingScope ? pendingScope : autoPlan ? (() => {
        const include = Object.fromEntries(
          tasks.map((t) => [
            t.key,
            autoPlan.tasks ? autoPlan.tasks.includes(t.key) : defaultBackupInclude()[t.key] !== false
          ])
        );
        return { include, statuses: statusesFromInclude(include), enrichDetails: autoPlan.enrich !== false };
      })() : await promptBackupScope(people);
      if (!scope) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u4ECD\u53EF\u7EE7\u7EED\u3002");
        return;
      }
      if (!pendingScope && autoPlan && !repackOnly) {
        const preview = describeBackupPlan({
          include: scope.include,
          statuses: scope.statuses,
          enrichDetails: scope.enrichDetails,
          columns: dialogColumnCounts()
        });
        setOverlayStatus(
          `\u6309\u65B9\u6848\u81EA\u52A8\u5F00\u59CB\uFF1A${preview.fetched.join(" \xB7 ")}\uFF1B\u8BE6\u60C5\u9875\u8865\u6293${scope.enrichDetails ? "\u5F00" : "\u5173"}\u3002` + (preview.warnings.length ? ` \u6CE8\u610F\uFF1A${preview.warnings.join("\uFF1B")}` : "") + ` \u60F3\u6539\u8303\u56F4\uFF1A\u9762\u677F\u4E0A\u70B9\u300C\u5148\u770B\u4E00\u773C\u4F1A\u5BFC\u51FA\u4EC0\u4E48\u300D\u3002`
        );
      }
      for (const task of tasks) {
        if (!scope.include[task.key]) task.status = "skipped";
      }
      tasks = tasks.filter((t) => scope.include[t.key] || t.status === "skipped");
      const spec = scope && scope.timeSpec || autoPlan && autoPlan.time || readTimeFilterParams(new URLSearchParams(location.search)) || { mode: TIME_FILTER_MODES.ALL };
      const filter = createDateFilter(spec, { now: /* @__PURE__ */ new Date() });
      if (!filter.ok) {
        setOverlayStatus(`\u65F6\u95F4\u8303\u56F4\u65E0\u6548\uFF1A${filter.error}`);
        alert(`\u65F6\u95F4\u8303\u56F4\u65E0\u6548\uFF1A${filter.error}
\u8BF7\u56DE\u5230\u9875\u9762\u91CD\u65B0\u9009\u62E9\u8303\u56F4\uFF08\u5E7F\u64AD\u4E0E\u65E5\u8BB0\u4F1A\u6309\u8FD9\u4E2A\u8303\u56F4\u7B5B\uFF09\u3002`);
        return;
      }
      if (!state.backup || typeof state.backup !== "object") state.backup = {};
      state.backup.scope = scope;
      state.backup.filter = spec;
      state.backup.filterLabel = filter.label;
      state.backup.tasks = tasks;
      state.backup.startedAt = state.backup.startedAt || (/* @__PURE__ */ new Date()).toISOString();
      const startedAtMs = Date.now();
      runToken = createCancellationToken();
      currentRateGate = createRateGate({ minStartIntervalMs: RATE_LIMIT_MS, jitterRatio: DETAIL_JITTER_RATIO });
      renderCancelButton();
      let abortAll = "";
      const updateBackupVisualProgress = (phaseLabel) => {
        const snap = summarizeBackupStages(tasks);
        renderOverlayProgress({
          phase: phaseLabel || "\u6B63\u5728\u6293\u53D6\u5217\u8868",
          percent: snap.percent,
          stages: snap.stages,
          elapsedMs: Date.now() - startedAtMs,
          tone: "active"
        });
      };
      const baselineItems = repackOnly ? null : takePendingBaselineItems();
      const baselineIndex = baselineItems && baselineItems.length ? buildBaselineIndex(baselineItems) : null;
      if (!repackOnly) updateBackupVisualProgress("\u6B63\u5728\u51C6\u5907\u5168\u91CF\u5907\u4EFD");
      for (const task of repackOnly ? [] : tasks) {
        if (task.status === "skipped" || task.status === "done") continue;
        if (runToken.cancelled) {
          abortAll = "\u7528\u6237\u505C\u6B62";
          break;
        }
        task.status = "running";
        task.startedAt = task.startedAt || (/* @__PURE__ */ new Date()).toISOString();
        updateBackupVisualProgress(`\u6B63\u5728\u6293\u53D6\uFF1A${task.label}`);
        let url = task.status === "running" && task.pages > 0 ? task.url : buildBackupTaskUrl(task, people, 0);
        const visited = /* @__PURE__ */ new Set();
        const rawPages = [];
        let incrementalStreak = 0;
        visited.add(url);
        while (true) {
          if (runToken.cancelled) {
            abortAll = "\u7528\u6237\u505C\u6B62";
            break;
          }
          setOverlayStatus(`${backupProgress(tasks, { skippedByFilter: 0 })}
${task.label}\uFF1A\u6B63\u5728\u6293 ${url.replace(/^https:\/\//, "")}`);
          let text = "";
          let pageError = "";
          try {
            text = await fetchWithRetry(url);
          } catch (error) {
            pageError = String(error?.message || error || "\u6293\u53D6\u5931\u8D25");
          }
          if (pageError) {
            recordBackupPage(task, { url, items: [], error: pageError });
            settleBackupTask(task);
            break;
          }
          const doc = new DOMParser().parseFromString(text, "text/html");
          if (isBlockedResponse(doc)) {
            task.error = "\u9047\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\u9875\u9762";
            settleBackupTask(task);
            abortAll = "\u9047\u5230\u767B\u5F55/\u5B89\u5168\u9A8C\u8BC1\uFF0C\u5DF2\u505C\u6B62\u540E\u7EED\u4EFB\u52A1";
            break;
          }
          let parsed;
          try {
            parsed = parseBackupPageItems(task, doc, url, filter);
          } catch (error) {
            recordBackupPage(task, { url, items: [], error: `\u89E3\u6790\u5931\u8D25\uFF1A${String(error?.message || error)}` });
            settleBackupPageSafe(task);
            break;
          }
          if (parsed.status === PARSE_STATUS.BLOCKED) {
            task.error = parsed.reason || "\u9875\u9762\u8981\u6C42\u767B\u5F55/\u5B89\u5168\u9A8C\u8BC1";
            settleBackupTask(task);
            abortAll = "\u9047\u5230\u767B\u5F55/\u5B89\u5168\u9A8C\u8BC1\uFF0C\u5DF2\u505C\u6B62\u540E\u7EED\u4EFB\u52A1";
            break;
          }
          if (parsed.status === PARSE_STATUS.STRUCTURE_MISMATCH && !parsed.items.length) {
            task.error = parsed.reason || "\u9875\u9762\u7ED3\u6784\u65E0\u6CD5\u8BC6\u522B";
            recordBackupPage(task, { url, items: [], error: task.error });
            settleBackupTask(task);
            break;
          }
          if (!parsed.items.length && parsed.emptyConfirmed) task.emptyConfirmed = true;
          const merged = mergeItemsIntoState(state, parsed.items);
          recordBackupPage(task, {
            url,
            items: parsed.items,
            added: merged.added,
            duplicates: merged.skipped + merged.replaced
          });
          state.backup.skippedByFilter = (state.backup.skippedByFilter || 0) + (parsed.skippedByFilter || 0);
          saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
          if (filter && filter.active && Array.isArray(parsed.rawItems)) {
            rawPages.push(parsed.rawItems);
            const stopDecision = decideStopPaging({ filter, pages: rawPages });
            if (stopDecision.stop) {
              task.stoppedBy = `time-filter:${stopDecision.reason}`;
              settleBackupTask(task);
              break;
            }
          }
          if (baselineIndex && baselineIndex.size > 0) {
            const pageForInc = Array.isArray(parsed.rawItems) ? parsed.rawItems : parsed.items;
            const incDecision = decideIncrementalStop({
              pageItems: pageForInc,
              baselineIndex,
              consecutiveUnchangedPages: incrementalStreak,
              requiredUnchangedPages: 1,
              enabled: true
            });
            incrementalStreak = incDecision.consecutiveUnchangedPages;
            if (incDecision.stop) {
              task.stoppedBy = `incremental:${incDecision.reason}`;
              setOverlayStatus(`${task.label}\uFF1A\u589E\u91CF\u65E9\u505C\uFF08\u6574\u9875 ${incDecision.stats.total} \u6761\u5747\u672A\u53D8\u5316\uFF09\uFF0C\u8DF3\u8FC7\u540E\u7EED\u7FFB\u9875`);
              settleBackupTask(task);
              break;
            }
          }
          const decision = nextBackupPage({
            task,
            nextHref: getRawNextPageHref(doc),
            visitedUrls: [...visited],
            pageItems: parsed.items,
            totalItems: task.items
          });
          if (decision.stop) {
            task.stoppedBy = decision.reason;
            settleBackupTask(task);
            break;
          }
          url = decision.next;
          visited.add(url);
          task.url = url;
        }
        settleBackupTask(task);
        updateBackupVisualProgress(`\u5DF2\u5B8C\u6210\uFF1A${task.label}`);
        saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
        if (abortAll) break;
      }
      if (baselineIndex && baselineIndex.size > 0 && !repackOnly) {
        const synced = mergeBaselineItems(state.items, baselineIndex);
        state.items = synced.items;
        state.backup.incremental = synced.stats;
        setOverlayStatus(
          `\u589E\u91CF\u540C\u6B65\u5DF2\u5408\u5E76\uFF1A\u65B0\u589E ${synced.stats.added} / \u53D8\u66F4 ${synced.stats.updated} / \u672A\u53D8 ${synced.stats.unchanged} / \u6CBF\u7528\u57FA\u7EBF ${synced.stats.carriedOver}`
        );
        saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
      }
      let enrichment;
      if (scope.enrichDetails && !abortAll && !repackOnly) {
        const pendingSubjects = state.items.filter(
          (item) => item && (isDetailEnrichable(item) || isNoteItem(item) && Boolean(item.link)) && !isDetailFetched(item)
        );
        enrichment = { enabled: true, requested: pendingSubjects.length };
        if (pendingSubjects.length) {
          setOverlayStatus(`\u5217\u8868\u6293\u53D6\u5B8C\u6210\uFF0C\u5F00\u59CB\u8865\u5168 ${pendingSubjects.length} \u4E2A\u6761\u76EE\u7684\u8BE6\u60C5\u9875\uFF08\u542B\u65E5\u8BB0\u6B63\u6587\uFF0C\u6BCF\u6761 \u22652 \u79D2\uFF09...`);
          const { blocked, cancelled } = await enrichItemsSequentially(pendingSubjects, (batch) => {
            mergeItemsIntoState(state, batch);
            saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
          });
          if (blocked) abortAll = abortAll || `\u9047\u5230\u98CE\u63A7\uFF1A${blocked}`;
          if (cancelled) abortAll = abortAll || "\u7528\u6237\u505C\u6B62";
        }
      } else {
        const changed = markEnrichmentSkipped(state.items, repackOnly ? "repack_only" : "enrich_off");
        enrichment = {
          enabled: false,
          reason: repackOnly ? "\u53EA\u91CD\u65B0\u6253\u5305\uFF08\u6CBF\u7528\u5DF2\u6709\u5B58\u6863\uFF09" : "\u672C\u8F6E\u672A\u52FE\u9009\u300C\u8865\u5168\u4E66\u5F71\u97F3\u8BE6\u60C5\u9875\u300D",
          marked: changed
        };
        if (changed) {
          saveState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE, state);
        }
      }
      await deliverBackup({ state, tasks, people, filter, startedAtMs, abortAll, sourceId, enrichment, repackOnly });
    }
    function settleBackupPageSafe(task) {
      try {
        settleBackupTask(task);
      } catch (_) {
        task.status = "partial";
      }
    }
    function backupGroupOf(item) {
      const media = resolveItemMediaType(item);
      return media === "book" || media === "movie" || media === "music" || media === "note" || media === "broadcast" ? media : "";
    }
    function promptExportStatusFilter(title, options = {}) {
      const items = options.items || [];
      const medias = STATUS_MEDIA.filter((media) => items.some((item) => (item && (item.media || item.mediaType)) === media));
      return new Promise((resolve) => {
        if (!medias.length) {
          setOverlayStatus("\u672C\u6B21\u6761\u76EE\u91CC\u6CA1\u6709\u4E66\u5F71\u97F3\u8BB0\u5F55\uFF0C\u6536\u85CF\u72B6\u6001\u7B5B\u9009\u8DF3\u8FC7\uFF08\u65E5\u8BB0/\u5E7F\u64AD\u4E0D\u53D7\u5F71\u54CD\uFF09\u3002");
          resolve({ statuses: {}, stats: null, skipped: "no-status-media" });
          return;
        }
        const distribution = describeStatusDistribution(items);
        const groups = [];
        for (const media of medias) {
          const options2 = statusesOf(media).map((st) => {
            const count = (distribution.distribution[media] || {})[st.code] || 0;
            const unknown = (distribution.distribution[media] || {})["(\u65E0\u6CD5\u8BC6\u522B)"] || 0;
            return { key: st.code, label: `${st.label}\uFF08${count} \u6761\uFF09`, required: false, count };
          });
          const list = createCheckboxList(document, { options: options2, checked: options2.map((o) => o.key) });
          list.container.setAttribute("data-dbx-export-media", media);
          const head = document.createElement("div");
          head.style.cssText = "font-weight:600;font-size:13px;margin:12px 0 6px 0;color:#333;";
          head.textContent = `${{ book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" }[media]} \xB7 \u8981\u5BFC\u51FA\u54EA\u4E9B\u6536\u85CF\u72B6\u6001\uFF1F`;
          groups.push({ media, list, head });
        }
        const unknownCount = distribution.unknown.length;
        const note = document.createElement("p");
        note.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;line-height:1.6;white-space:pre-line;";
        note.textContent = `\u4ECE\u5DF2\u6709\u5B58\u6863\u91CC\u6311\u9009\u672C\u6B21\u8981\u4EA4\u4ED8\u7684\u6761\u76EE\uFF0C\u4E0D\u4F1A\u91CD\u65B0\u6293\u53D6\uFF0C\u4E5F\u4E0D\u4F1A\u5220\u6539\u672C\u5730\u5B58\u6863\u3002${unknownCount ? `
\u6CE8\u610F\uFF1A\u6709 ${unknownCount} \u6761\u7684\u6536\u85CF\u72B6\u6001\u65E0\u6CD5\u8BC6\u522B\uFF0C\u5B83\u4EEC\u4F1A\u88AB**\u4FDD\u7559**\u5E76\u5199\u8FDB\u5BFC\u51FA\u8BF4\u660E\uFF08\u811A\u672C\u4E0D\u731C\u72B6\u6001\uFF0C\u4E5F\u4E0D\u9759\u9ED8\u4E22\u6570\u636E\uFF09\u3002` : ""}`;
        const readSelection = () => {
          const statuses = {};
          for (const group of groups) statuses[group.media] = group.list.selectedValues();
          return statuses;
        };
        openDialog(document, {
          title,
          description: options.description || "",
          contentNodes: [note, ...groups.flatMap((g) => [g.head, g.list.container])],
          validate: () => {
            const statuses = readSelection();
            const empty = Object.entries(statuses).filter(([, codes]) => !codes || !codes.length).map(([media]) => media);
            if (!empty.length) return "";
            const cn = { book: "\u4E66\u7C4D", movie: "\u7535\u5F71", music: "\u97F3\u4E50" };
            return `${empty.map((m) => cn[m]).join(" / ")}\u4E00\u4E2A\u72B6\u6001\u90FD\u6CA1\u52FE\u3002\u8981\u4E48\u52FE\u81F3\u5C11\u4E00\u4E2A\uFF0C\u8981\u4E48\u628A\u8BE5\u7C7B\u4ECE\u672C\u6B21\u4EA4\u4ED8\u91CC\u6574\u7C7B\u53D6\u6D88\uFF08\u6539\u56DE\u4E0A\u4E00\u6B65\u7684\u7C7B\u522B\u52FE\u9009\uFF09\u3002`;
          },
          actions: [
            { value: "cancel", label: "\u53D6\u6D88", kind: "secondary" },
            { value: "ok", label: options.okLabel || "\u6309\u6240\u9009\u72B6\u6001\u5BFC\u51FA", kind: "primary" }
          ],
          backdrop: "close",
          onClose: (reason, action) => {
            if (!action || action.value !== "ok") {
              resolve(null);
              return;
            }
            resolve({ statuses: readSelection(), skipped: "" });
          }
        });
      });
    }
    async function deliverBackup({ state, tasks, people, filter, startedAtMs, abortAll, sourceId, enrichment, repackOnly }) {
      const items = state.items || [];
      if (!items.length) {
        setOverlayStatus(`\u6CA1\u6709\u6293\u5230\u4EFB\u4F55\u6761\u76EE${abortAll ? `\uFF08${abortAll}\uFF09` : ""}\u3002\u53EF\u4EE5\u7A0D\u540E\u91CD\u8BD5\uFF1B\u82E5\u9875\u9762\u63D0\u793A\u9700\u8981\u767B\u5F55\uFF0C\u8BF7\u5148\u5728\u6D4F\u89C8\u5668\u91CC\u767B\u5F55\u8C46\u74E3\uFF0C\u518D\u70B9\u4E00\u6B21\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002`);
        return;
      }
      const auto = autoSelectionFor("backup");
      const plan = profileRunPlan() || {};
      const backupScope = state.backup && state.backup.scope || {};
      const isPreconfigured = Boolean(backupScope.preconfigured);
      const legacyBilingualHeaders = Boolean(backupScope.legacyBilingualHeaders);
      const selectedFields = auto ? auto.fields : isPreconfigured ? null : await promptFieldSelection("backup");
      if (!isPreconfigured && !selectedFields) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u53EF\u7EE7\u7EED\u3002");
        return;
      }
      const selectedFormats = auto ? auto.formats : isPreconfigured && Array.isArray(backupScope.formats) && backupScope.formats.length ? new Set(backupScope.formats) : await promptFormatSelection(EXPORT_FORMATS.ALL, {
        profileScope: tasks.map((task) => task.key),
        scopeNotice: "\u5168\u91CF\u5907\u4EFD\uFF1A\u6BCF\u4E2A\u7C7B\u522B\u5404\u51FA\u4E00\u5957\u6240\u9009\u683C\u5F0F\u7684\u6587\u4EF6\uFF0C\u6253\u8FDB\u540C\u4E00\u4E2A zip\u3002"
      });
      if (!selectedFormats || !selectedFormats.size) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u53EF\u7EE7\u7EED\u3002");
        return;
      }
      if (auto && auto.notes && auto.notes.length) {
        console.log(`[\u8C46\u74E3\u5907\u4EFD] ${auto.notes.join(" / ")}`);
      }
      setOverlayStatus("\u6B63\u5728\u6253\u5305\u5907\u4EFD\u6587\u4EF6...");
      const warnings = [];
      if (abortAll) warnings.push(String(abortAll));
      const fieldAudit = {};
      const groupFields = /* @__PURE__ */ new Map();
      const fieldsForGroup = (group) => {
        if (!groupFields.has(group)) {
          const rec = reconcileFieldsForGroup(selectedFields, group);
          if (selectedFields && selectedFields.size) {
            fieldAudit[group] = {
              declared: selectedFields.size,
              exhaustive: rec.exhaustive,
              reconciled: rec.reconciled,
              autoFilled: (rec.filled || []).map((g) => ({ label: g.label, ids: [...g.ids] })),
              keptEssentials: (rec.partial || []).map((g) => ({ label: g.label, ids: [...g.ids] })),
              omitted: (rec.omitted || []).map((g) => ({ label: g.label, ids: [...g.ids] }))
            };
          }
          groupFields.set(group, rec.fields && rec.fields.size ? rec.fields : selectedFields);
        }
        return groupFields.get(group);
      };
      try {
        const baseName = `douban-backup-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`;
        const entries = [];
        const taken = /* @__PURE__ */ new Set();
        let grouped = /* @__PURE__ */ new Map();
        for (const item of items) {
          const group = backupGroupOf(item) || "misc";
          if (!grouped.has(group)) grouped.set(group, []);
          grouped.get(group).push(item);
        }
        const dedupeReports = {};
        for (const [group, list] of grouped) {
          const { items: deduped, report } = dedupeItems(list);
          grouped.set(group, deduped);
          dedupeReports[group] = report;
        }
        const fetchStatuses = state.backup && state.backup.scope && state.backup.scope.statuses || null;
        let statusFilter = { fetch: fetchStatuses, export: null, stats: null, skipped: "" };
        if (!auto && !isPreconfigured) {
          const picked = await promptExportStatusFilter("\u5BFC\u51FA\u5907\u4EFD\uFF1A\u9009\u62E9\u8981\u4EA4\u4ED8\u7684\u6536\u85CF\u72B6\u6001", {
            items: [...grouped.values()].flat(),
            description: "\u53EA\u5F71\u54CD\u8FD9\u4E00\u6B21\u4EA4\u4ED8\u7684\u6587\u4EF6\uFF0C\u4E0D\u4F1A\u91CD\u65B0\u6293\u53D6\uFF0C\u4E5F\u4E0D\u4F1A\u6539\u52A8\u672C\u5730\u65AD\u70B9\u5B58\u6863\u3002"
          });
          if (!picked) {
            setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u4ECD\u53EF\u7EE7\u7EED\u6216\u6362\u4E00\u79CD\u72B6\u6001\u91CD\u65B0\u5BFC\u51FA\u3002");
            return;
          }
          if (picked.skipped) {
            statusFilter.skipped = picked.skipped;
          } else {
            const filtered = applyStatusFilterToGroups(grouped, picked.statuses);
            grouped = filtered.grouped;
            statusFilter.export = picked.statuses;
            statusFilter.stats = filtered.stats;
            if (filtered.stats.unknown.length) {
              warnings.push(`${filtered.stats.unknown.length} \u6761\u7684\u6536\u85CF\u72B6\u6001\u65E0\u6CD5\u8BC6\u522B\uFF0C\u5DF2\u4FDD\u7559\u5E76\u5199\u8FDB\u6E05\u5355 statusFilter.unknown\uFF08\u811A\u672C\u4E0D\u731C\u72B6\u6001\u3001\u4E0D\u9759\u9ED8\u5220\uFF09`);
            }
            if (!filtered.stats.kept) {
              warnings.push("\u6309\u6240\u9009\u6536\u85CF\u72B6\u6001\u7B5B\u5B8C\u6CA1\u6709\u5269\u4F59\u6761\u76EE\uFF1A\u8BF7\u786E\u8BA4\u52FE\u7684\u72B6\u6001\u4E0E\u5B58\u6863\u91CC\u7684\u5B9E\u9645\u72B6\u6001\u5206\u5E03");
            }
          }
        }
        const dedupeCombined = {
          mergedCount: 0,
          sameTitleGroups: 0,
          conflicts: 0,
          statusViolations: 0
        };
        const dedupeDoc = [];
        for (const [group, report] of Object.entries(dedupeReports)) {
          if (!report) continue;
          dedupeCombined.mergedCount += report.mergedCount;
          dedupeCombined.sameTitleGroups += report.sameTitleGroups.length;
          dedupeCombined.conflicts += report.conflicts.length;
          dedupeCombined.statusViolations += report.statusViolations.length;
          if (report.mergedCount || report.conflicts.length || report.sameTitleGroups.length || report.statusViolations.length) {
            dedupeDoc.push(renderDedupeReport(report, { scope: group }));
          }
        }
        const manifestTotals = {};
        for (const [group, dirName] of [...BACKUP_GROUP_DIRS, ["misc", "misc"]]) {
          const groupItems = grouped.get(group) || [];
          if (!groupItems.length) continue;
          let groupPure;
          try {
            groupPure = createDownloads(
              groupItems,
              group === "misc" ? "mixed" : group,
              "full",
              fieldsForGroup(group),
              selectedFormats,
              // 备份包里的表头也跟着方案走：给 Notion 用的列名，备份里也该是他要的那套
              { columnLabels: auto && auto.columnLabels || plan.columnLabels || null, legacyBilingualHeaders }
            );
          } catch (error) {
            warnings.push(`${dirName} \u5BFC\u51FA\u5931\u8D25\uFF1A${String(error?.message || error)}`);
            continue;
          }
          for (const entry of backupEntriesFromDownloads(groupPure, { base: `${baseName}/${dirName}` })) {
            if (taken.has(entry.name)) {
              let i = 2;
              while (entry.name.includes("/") && taken.has(entry.name.replace(/(\.[^.]+)$/, `-${i}$1`))) i += 1;
              entry.name = entry.name.replace(/(\.[^.]+)$/, `-${i}$1`);
            }
            taken.add(entry.name);
            entries.push(entry);
          }
          manifestTotals[dirName] = groupItems.length;
        }
        let hasMultiSheetXlsx = false;
        if (selectedFormats.has(EXPORT_FORMATS.XLSX)) {
          try {
            const wb = buildBackupWorkbook(grouped, {
              baseName,
              fieldsForGroup,
              columnLabels: auto && auto.columnLabels || plan.columnLabels || null,
              legacyBilingualHeaders
            });
            if (wb) {
              const wbName = `${baseName}/${wb.fileName}`;
              if (!taken.has(wbName)) {
                taken.add(wbName);
                entries.push({ name: wbName, data: wb.content, kind: "xlsx" });
                hasMultiSheetXlsx = true;
              }
            }
          } catch (error) {
            warnings.push(`\u591A\u5DE5\u4F5C\u8868 Excel \u6C47\u603B\u751F\u6210\u5931\u8D25\uFF1A${String(error?.message || error)}`);
          }
        }
        if (takePendingMigrationPack()) {
          try {
            const allExportItems = [];
            for (const list of grouped.values()) {
              if (Array.isArray(list)) allExportItems.push(...list);
            }
            const migBundle = buildMigrationBundle(allExportItems, { datePart: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) });
            for (const mf of migBundle.files) {
              const mName = `${baseName}/migration/${mf.fileName}`;
              if (!taken.has(mName)) {
                taken.add(mName);
                entries.push({ name: mName, data: mf.content, kind: "migration" });
              }
            }
          } catch (error) {
            warnings.push(`\u8DE8\u5E73\u53F0\u8FC1\u79FB\u5305\u751F\u6210\u5931\u8D25\uFF1A${String(error?.message || error)}`);
          }
        }
        const wantHtmlGallery = takePendingHtmlGallery();
        const wantExtendedMedia = takePendingExtendedMedia();
        const extItemsCollected = [];
        if (wantExtendedMedia && people) {
          try {
            const extTasks = buildExtendedMediaTasks(people, {
              includeReviews: true,
              includeGames: true,
              includeDramas: true
            });
            for (const extTask of extTasks) {
              try {
                const htmlText = await fetchWithRetry(extTask.url);
                const doc = new DOMParser().parseFromString(htmlText, "text/html");
                const parsed = extTask.media === "review" ? parseReviewListPage(doc, { currentUrl: extTask.url, peopleId: people }) : extTask.media === "game" ? parseGameListPage(doc, { currentUrl: extTask.url, peopleId: people, mode: extTask.mode }) : parseDramaListPage(doc, { currentUrl: extTask.url, peopleId: people, mode: extTask.mode });
                if (parsed && Array.isArray(parsed.items) && parsed.items.length) {
                  extItemsCollected.push(...parsed.items);
                }
              } catch (extErr) {
                warnings.push(`\u6269\u5C55\u54C1\u7C7B ${extTask.label} \u6293\u53D6\u8DF3\u8FC7\uFF1A${String(extErr?.message || extErr)}`);
              }
            }
            if (extItemsCollected.length) {
              const extBundle = buildExtendedMediaBundle(extItemsCollected, { datePart: (/* @__PURE__ */ new Date()).toISOString().slice(0, 10) });
              for (const ef of extBundle.files) {
                const eName = `${baseName}/extended/${ef.fileName}`;
                if (!taken.has(eName)) {
                  taken.add(eName);
                  entries.push({ name: eName, data: ef.content, kind: "extended" });
                }
              }
            }
          } catch (error) {
            warnings.push(`\u6269\u5C55\u54C1\u7C7B\u6253\u5305\u5931\u8D25\uFF1A${String(error?.message || error)}`);
          }
        }
        if (wantHtmlGallery) {
          try {
            const allExportItems = [];
            for (const list of grouped.values()) {
              if (Array.isArray(list)) allExportItems.push(...list);
            }
            if (extItemsCollected.length) {
              allExportItems.push(...extItemsCollected);
            }
            const todayStr = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
            const gallery = buildHtmlGallery(allExportItems, {
              ownerName: people || "",
              generatedAt: todayStr
            });
            const galleryName = `${baseName}/${gallery.fileName}`;
            if (!taken.has(galleryName)) {
              taken.add(galleryName);
              entries.push({ name: galleryName, data: gallery.html, kind: "html-gallery" });
            }
            const reportMd = generateCultureReportMarkdown(allExportItems, { generatedAt: todayStr });
            const reportName = `${baseName}/stats/culture-report.md`;
            if (!taken.has(reportName)) {
              taken.add(reportName);
              entries.push({ name: reportName, data: reportMd, kind: "report" });
            }
          } catch (error) {
            warnings.push(`\u79BB\u7EBF HTML \u753B\u5ECA\u751F\u6210\u5931\u8D25\uFF1A${String(error?.message || error)}`);
          }
        }
        if (!entries.length) {
          throw new Error("\u6240\u9009\u683C\u5F0F\u6CA1\u6709\u751F\u6210\u4EFB\u4F55\u6587\u4EF6");
        }
        entries.push({
          name: `${baseName}/reports/dedupe-report.md`,
          data: dedupeDoc.length ? dedupeDoc.join("\n\n---\n\n") : "# \u53BB\u91CD\u4E0E\u51B2\u7A81\u5904\u7406\u62A5\u544A\n\n\u5404\u7C7B\u522B\u5747\u672A\u53D1\u73B0\u540C ID \u91CD\u590D\u3001\u540C\u540D\u51B2\u7A81\u6216\u8DE8\u5A92\u4F53\u72B6\u6001\u6C61\u67D3\u3002\n",
          kind: "report"
        });
        if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
          const notionBundle = buildNotionBundle(Object.fromEntries(grouped), {
            version: SCRIPT_VERSION,
            selectedFields: selectedFields && selectedFields.size ? selectedFields : null
          });
          assertNotionBundleIntegrity(notionBundle);
          for (const file of notionBundle.files) {
            if (file.fileName.endsWith(".csv")) continue;
            const name = `${baseName}/notion/${file.fileName}`;
            if (taken.has(name)) continue;
            taken.add(name);
            entries.push({ name, data: file.content, kind: file.fileName.endsWith(".json") ? "config" : "report" });
          }
          for (const file of notionBundle.files.filter((f) => f.fileName.endsWith(".md") && !f.fileName.startsWith("NOTION"))) {
            const name = `${baseName}/notion/${file.fileName}`;
            if (taken.has(name)) continue;
            taken.add(name);
            entries.push({ name, data: file.content, kind: "markdown" });
          }
        }
        const notes = [];
        const auditLine = describeFieldAudit(fieldAudit);
        if (auditLine) notes.push(`\u5217\u6309\u7C7B\u522B\u91CD\u65B0\u5BF9\u8D26\uFF1A${auditLine}`);
        const countAudit = buildBackupCountAudit(tasks, manifestTotals);
        for (const row of countAudit.storedVsParsed) {
          if (row.unaccounted) {
            warnings.push(`${row.dir} \u6709 ${row.unaccounted} \u6761\u65E2\u6CA1\u8FDB\u5B58\u6863\u4E5F\u6CA1\u8BB0\u6210\u91CD\u590D\uFF1A\u8BF7\u770B ${row.dir}/data/*.json \u6838\u5BF9`);
          } else {
            notes.push(`${row.dir} \u89E3\u6790 ${row.parsed} \u6761\u3001\u5165\u5E93 ${row.stored} \u6761\uFF1A\u5DEE\u7684 ${row.parsedMinusStored} \u6761\u662F\u7FFB\u9875\u91CD\u53E0\u7684\u540C ID \u6761\u76EE\uFF08\u5DF2\u53BB\u91CD\uFF0C\u4E0D\u662F\u4E22\u6570\u636E\uFF09`);
          }
        }
        const manifest = buildBackupManifest({
          repackOnly: Boolean(repackOnly),
          profile: profileStamp(),
          statusFilter,
          tasks,
          items,
          version: SCRIPT_VERSION,
          startedAt: state.backup && state.backup.startedAt,
          durationMs: Date.now() - startedAtMs,
          source: people,
          filterLabel: filter && filter.active ? filter.label : "\u5168\u90E8\u65F6\u95F4",
          storageLevel: state.persistLevel || "full",
          errors: warnings,
          countsByDir: manifestTotals,
          fieldAudit,
          enrichment: enrichment || null,
          dedupe: dedupeCombined
        });
        const readme = buildBackupReadme(manifest);
        const listed = [
          ...entries.map((e) => ({ name: e.name, bytes: byteLengthOfBackupData(e.data), kind: e.kind || "file" })),
          { name: "README.txt", bytes: byteLengthOfBackupData(readme), kind: "readme" }
        ];
        const finalized = stabilizeManifestFiles(manifest, listed, byteLengthOfBackupData);
        if (!finalized.stable) {
          warnings.push("\u6E05\u5355\u5185 MANIFEST.json \u81EA\u8EAB\u4F53\u79EF\u672A\u80FD\u6536\u655B\uFF0C\u8BE5\u6570\u503C\u4EC5\u4F9B\u53C2\u8003");
        }
        const packed = assembleBackupEntries({ entries, manifest, manifestText: finalized.text, readmeText: readme });
        const zipBytes = createZip(packed.files.map((f) => ({ name: f.name, data: f.data })));
        const fileName = `${baseName}.zip`;
        const url = createBlobUrl(zipBytes, "application/zip");
        triggerDownload(url, fileName);
        const delivered = [{ format: "bundle", fileName, url, note: `${packed.files.length} \u4E2A\u6587\u4EF6 / ${(zipBytes.length / 1024).toFixed(0)} KB` }];
        const incomplete = manifest.incomplete || Boolean(abortAll) || warnings.length > 0;
        const durationMs = Date.now() - startedAtMs;
        const stageSnap = summarizeBackupStages(tasks);
        renderOverlayProgress({
          phase: incomplete ? "\u5907\u4EFD\u90E8\u5206\u5B8C\u6210" : "\u5168\u91CF\u5907\u4EFD\u5DF2\u5B8C\u6210",
          percent: incomplete ? stageSnap.percent : 100,
          stages: stageSnap.stages,
          elapsedMs: durationMs,
          tone: incomplete ? "warn" : "done"
        });
        renderRedownloadLinks(delivered);
        const summaryData = buildCompletionSummaryData({
          items,
          manifestTotals,
          zipBytes: zipBytes.length,
          fileCount: packed.files.length,
          durationMs,
          incomplete,
          hasMultiSheetXlsx,
          warnings,
          tasks
        });
        const actionsWrap = qs("#douban-media-export-actions");
        if (actionsWrap) {
          const card = renderCompletionSummaryCard(summaryData, {
            onResume: incomplete ? () => {
              const resumeUrl = new URL(location.href);
              resumeUrl.searchParams.set(BACKUP_FLAG, "1");
              resumeUrl.searchParams.set("douban_backup_people", people);
              navigateTo(resumeUrl.toString(), "\u65AD\u70B9\u7EED\u6293");
            } : null
          });
          actionsWrap.insertBefore(card, actionsWrap.firstChild);
        }
        releaseObjectUrl(url, OBJECT_URL_RELEASE_GRACE_MS);
        setOverlayStatus(
          `\u4E00\u952E\u5907\u4EFD\u5B8C\u6210${incomplete ? "\uFF08\u90E8\u5206\u5B8C\u6210\uFF09" : ""}\u3002
\u6761\u76EE\uFF1A${items.length}\uFF08${Object.entries(manifestTotals).map(([d, n]) => `${d} ${n}`).join("\u3001")}\uFF09
${formatFetchSummary(summarizeFetchStatuses(items))}
\u538B\u7F29\u5305\uFF1A${fileName}
\u5185\u542B ${packed.files.length} \u4E2A\u6587\u4EF6\uFF0C\u53E6\u6709 MANIFEST.json / README.txt
` + (fetchStatusNote(manifest.fetchStatus) ? `\u8BF4\u660E\uFF1A${fetchStatusNote(manifest.fetchStatus)}
` : "") + (manifest.contentFetch && manifest.contentFetch.note ? `\u8BF4\u660E\uFF1A${manifest.contentFetch.note}
` : "") + (notes.length ? `\u8BF4\u660E\uFF1A
${notes.map((w) => `\xB7 ${w}`).join("\n")}
` : "") + (warnings.length ? `\u6CE8\u610F\u4E8B\u9879\uFF1A
${warnings.map((w) => `\xB7 ${w}`).join("\n")}
` : "") + (incomplete ? "\u82E5\u6709\u7C7B\u522B\u6CA1\u8DD1\u5B8C\uFF0C\u518D\u70B9\u4E00\u6B21\u300C\u4E00\u952E\u5168\u91CF\u5907\u4EFD\u300D\u4F1A\u4ECE\u65AD\u70B9\u7EE7\u7EED\u3002\n" : "") + (storageNotice ? `${storageNotice}
` : "")
        );
        if (!incomplete) clearState(sourceId, BACKUP_STATE_MEDIA, BACKUP_STATE_MODE);
      } catch (error) {
        setOverlayStatus(`\u6253\u5305\u5931\u8D25\uFF1A${String(error?.message || error)}`);
        alert(`\u6253\u5305\u5931\u8D25\uFF1A${String(error?.message || error)}
\u5DF2\u6293\u53D6\u7684\u6570\u636E\u4ECD\u5728\u5B58\u6863\u91CC\uFF1A\u53EF\u4EE5\u6539\u6210\u53EA\u5BFC\u51FA\u5355\u4E2A\u7C7B\u522B\uFF08\u4E66/\u7535\u5F71/\u97F3\u4E50/\u65E5\u8BB0/\u5E7F\u64AD\uFF09\uFF0C\u6216\u51CF\u5C11\u52FE\u9009\u7684\u683C\u5F0F\u540E\u91CD\u8BD5\u3002`);
      }
    }
    async function runExportFlow() {
      const currentStart = getCurrentStart();
      const payload = getExportPayloadFromUrl();
      const sourceId = payload.sourceId;
      const selectedMedia = payload.media;
      const mode = payload.mode;
      const format = payload.format;
      if (selectedMedia === "broadcast" && sourceId) {
        return runBroadcastExportFlow(payload);
      }
      if (selectedMedia === "backup" && sourceId) {
        return runBackupFlow(payload);
      }
      if (!sourceId || !selectedMedia || !mode) {
        alert(
          "\u65E0\u6CD5\u8BC6\u522B\u5F53\u524D\u5BFC\u51FA\u4E0A\u4E0B\u6587"
        );
        return;
      }
      let state = loadState(
        sourceId,
        selectedMedia,
        mode
      );
      if (!state) {
        state = createNewState(
          sourceId,
          selectedMedia,
          mode
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
      } else if (currentStart === 0 && state.items.length > 0) {
        const choice = await promptResumeOrRestart(
          state
        );
        if (choice === "restart") {
          clearState(
            sourceId,
            selectedMedia,
            mode
          );
          state = createNewState(
            sourceId,
            selectedMedia,
            mode
          );
          saveState(
            sourceId,
            selectedMedia,
            mode,
            state
          );
        } else if (choice !== "resume") {
          setOverlayStatus(
            "\u5DF2\u53D6\u6D88\u3002\u65E2\u6709\u5B58\u6863\u4FDD\u6301\u4E0D\u53D8\uFF0C\u4E0B\u6B21\u8FDB\u5165\u672C\u9875\u9762\u4ECD\u53EF\u7EE7\u7EED\u3002"
          );
          return;
        }
      }
      if (!Array.isArray(
        state.visitedStarts
      ) || !Array.isArray(
        state.items
      )) {
        state = createNewState(
          sourceId,
          selectedMedia,
          mode
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
      }
      if (state.visitedStarts.includes(currentStart)) {
        const nextPageUrl2 = getNextPageUrl(
          state.runId,
          selectedMedia,
          mode,
          format,
          sourceId
        );
        if (nextPageUrl2) {
          setOverlayStatus(
            `\u68C0\u6D4B\u5230\u5F53\u524D\u9875\u5DF2\u5904\u7406\u8FC7\uFF0C\u51C6\u5907\u8DF3\u5230\u4E0B\u4E00\u9875...
\u5F53\u524D start=${currentStart}`
          );
          navigateTo(nextPageUrl2, "\u7FFB\u9875");
          return;
        }
        await exportAll(
          sourceId,
          selectedMedia,
          mode,
          state,
          format
        );
        return;
      }
      const pageTimeSpec = readTimeFilterParams(new URLSearchParams(location.search));
      const pageTimeFilter = pageTimeSpec && pageTimeSpec.mode && pageTimeSpec.mode !== TIME_FILTER_MODES.ALL ? createDateFilter(pageTimeSpec, { now: /* @__PURE__ */ new Date() }) : null;
      const activeTimeFilter = pageTimeFilter && pageTimeFilter.ok && pageTimeFilter.active ? pageTimeFilter : null;
      setOverlayStatus(
        `\u6B63\u5728\u6293\u53D6\u5217\u8868\u9875...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u5F53\u524D start=${currentStart}${activeTimeFilter ? `
\u65F6\u95F4\u8303\u56F4\uFF1A${activeTimeFilter.label}` : ""}`
      );
      let pageItems;
      let noteParseStatus = null;
      if (selectedMedia === "note") {
        const result = parseNoteItems(document, mode);
        pageItems = result.items;
        noteParseStatus = result.status;
      } else {
        pageItems = parseCurrentPageItems(selectedMedia, mode);
        console.info(`[\u8C46\u74E3\u5BFC\u51FA] ${getListScopeNotice()}`);
      }
      if (noteParseStatus === PARSE_STATUS.BLOCKED) {
        setOverlayStatus(
          `\u9875\u9762\u88AB\u9632\u6B62\u3002\u53EF\u80FD\u9700\u8981\u767B\u5F55\u6216\u9A8C\u8BC1\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002
\u6765\u6E90\uFF1A${sourceId}
\u72B6\u6001\uFF1A${mode}`
        );
        alert(
          "\u68C0\u6D4B\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\u9875\u9762\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D\u3002"
        );
        return;
      }
      if (noteParseStatus === PARSE_STATUS.STRUCTURE_MISMATCH) {
        setOverlayStatus(
          `\u672A\u8BC6\u522B\u5230\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9002\u914D\u5668\u5931\u6548\u3002
\u6765\u6E90\uFF1A${sourceId}
\u72B6\u6001\uFF1A${mode}`
        );
        alert(
          "\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u9762\u7684\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\u3002\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u8BF7\u68C0\u67E5\u9875\u9762\u540E\u91CD\u8BD5\u3002"
        );
        return;
      }
      runToken = createCancellationToken();
      currentRateGate = createRateGate({
        minStartIntervalMs: RATE_LIMIT_MS,
        jitterRatio: DETAIL_JITTER_RATIO
      });
      renderCancelButton();
      if (!pageItems.length) {
        if (currentStart === 0) {
          setOverlayStatus(
            `\u7B2C\u4E00\u9875\u672A\u8BC6\u522B\u5230\u4EFB\u4F55\u6761\u76EE\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}`
          );
          alert(
            `\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u6761\u76EE\uFF1A${selectedMedia}/${mode}/start=${currentStart}.
\u53EF\u80FD\u539F\u56E0\uFF1A\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u3001\u9700\u8981\u767B\u5F55\u3001\u6216\u5F53\u524D\u6CA1\u6709\u65E5\u8BB0\u3002
\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u8BF7\u68C0\u67E5\u9875\u9762\u540E\u91CD\u8BD5\u3002`
          );
          return;
        }
        if (Array.isArray(state.items) && state.items.length > 0) {
          setOverlayStatus(
            `\u5F53\u524D\u9875\u672A\u8BC6\u522B\u5230\u6761\u76EE\uFF0C\u4F46\u524D\u9762\u5DF2\u7D2F\u8BA1 ${state.items.length} \u6761\u3002
\u505C\u6B62\u7EE7\u7EED\u7FFB\u9875\uFF0C\u76F4\u63A5\u5BFC\u51FA\u5DF2\u6709\u6570\u636E\u3002`
          );
          await exportAll(
            sourceId,
            selectedMedia,
            mode,
            state,
            format
          );
          return;
        }
        setOverlayStatus(
          `\u5F53\u524D\u9875\u6CA1\u6709\u8BC6\u522B\u5230\u6761\u76EE\uFF0C\u5DF2\u505C\u6B62\u5BFC\u51FA\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
start=${currentStart}`
        );
        alert(
          `\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u6761\u76EE\uFF1A${selectedMedia}/${mode}/start=${currentStart}\u3002\u5DF2\u505C\u6B62\u7EE7\u7EED\u7FFB\u9875\u3002`
        );
        clearState(
          sourceId,
          selectedMedia,
          mode
        );
        return;
      }
      const filteredPageItems = activeTimeFilter ? filterItemsByTime(pageItems, activeTimeFilter).kept : pageItems;
      const stateItemMap = /* @__PURE__ */ new Map();
      state.items.forEach((item) => {
        stateItemMap.set(
          itemStateKey(item),
          item
        );
      });
      const reusedItems = [];
      const itemsToFetch = [];
      filteredPageItems.forEach((pageItem) => {
        const normalized = withMediaTypeAliases(pageItem);
        const key = itemStateKey(normalized);
        const existing = stateItemMap.get(key);
        if (existing && existing.fetchStatus === "completed") {
          reusedItems.push(existing);
        } else {
          itemsToFetch.push(normalized);
        }
      });
      const { enriched: newlyEnriched, blocked, cancelled } = await enrichItemsSequentially(
        itemsToFetch,
        async (currentBatch) => {
          mergeItemsIntoState(
            state,
            currentBatch
          );
          saveState(
            sourceId,
            selectedMedia,
            mode,
            state
          );
        }
      );
      if (blocked) {
        mergeItemsIntoState(
          state,
          [...reusedItems, ...newlyEnriched]
        );
        state.visitedStarts.push(
          currentStart
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
        setOverlayStatus(
          `\u9047\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\uFF0C\u5DF2\u505C\u6B62\u7FFB\u9875\u5E76\u5BFC\u51FA\u5DF2\u6709 ${state.items.length} \u6761\u6570\u636E\u3002
\u539F\u56E0\uFF1A${blocked}`
        );
        await exportAll(sourceId, selectedMedia, mode, state, format, {
          keepState: true,
          reason: blocked
        });
        return;
      }
      if (cancelled) {
        mergeItemsIntoState(
          state,
          [...reusedItems, ...newlyEnriched]
        );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state
        );
        setOverlayStatus(
          `\u5DF2\u505C\u6B62\u672C\u8F6E\u6293\u53D6\uFF0C\u6B63\u5728\u5BFC\u51FA\u5DF2\u5B8C\u6210\u7684 ${state.items.length} \u6761\u6570\u636E\u3002
\u5B58\u6863\u5DF2\u4FDD\u7559\uFF0C\u4E0B\u6B21\u53EF\u7EED\u6293\u3002`
        );
        await exportAll(sourceId, selectedMedia, mode, state, format, {
          keepState: true,
          reason: `\u7528\u6237\u505C\u6B62`
        });
        return;
      }
      const enrichedItems = [
        ...reusedItems,
        ...newlyEnriched
      ];
      state.visitedStarts.push(
        currentStart
      );
      mergeItemsIntoState(
        state,
        enrichedItems
      );
      saveState(
        sourceId,
        selectedMedia,
        mode,
        state
      );
      const nextPageUrl = getNextPageUrl(
        state.runId,
        selectedMedia,
        mode,
        format,
        sourceId,
        activeTimeFilter ? pageTimeSpec : null
      );
      if (nextPageUrl) {
        setOverlayStatus(
          `\u5F53\u524D\u9875\u5B8C\u6210\u3002
\u5DF2\u7D2F\u8BA1\u6761\u76EE\uFF1A${state.items.length}
\u51C6\u5907\u8DF3\u8F6C\u4E0B\u4E00\u9875...`
        );
        navigateTo(nextPageUrl, "\u7FFB\u9875");
        return;
      }
      await exportAll(
        sourceId,
        selectedMedia,
        mode,
        state,
        format
      );
    }
    async function runExport() {
      try {
        await runExportFlow();
      } finally {
        clearRunControls();
      }
    }
    if (typeof chrome !== "undefined" && chrome && chrome.runtime && chrome.runtime.onMessage && typeof chrome.runtime.onMessage.addListener === "function") {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (!message || message.type !== EXT_OPEN_PANEL_MESSAGE_TYPE) return false;
        const panel = document.querySelector("[data-dbx-panel]") || document.getElementById("dbx-export-panel") || document.getElementById("douban-exporter-panel") || document.querySelector(".dbx-panel, .douban-export-panel");
        if (panel) {
          panel.style.display = "";
          if (typeof panel.scrollIntoView === "function") {
            panel.scrollIntoView({ behavior: "smooth", block: "center" });
          }
          const prevShadow = panel.style.boxShadow;
          panel.style.boxShadow = "0 0 0 3px #1b7f4b, 0 8px 24px rgba(27,127,75,0.28)";
          setTimeout(() => {
            panel.style.boxShadow = prevShadow;
          }, 1600);
          sendResponse({ ok: true });
          return false;
        }
        sendResponse({ ok: false, reason: "panel-not-found" });
        return false;
      });
    }
    if (isHomepage()) {
      injectHomepageLinks();
    }
    if (isMediaListPage() && !isExportMode()) {
      injectMediaListLinks();
    }
    if (isDoulistPage() && !isExportMode()) {
      injectDoulistLinks();
    }
    if (isNoteListPage() && !isExportMode()) {
      injectNoteLinks();
    }
    if (isBroadcastListPage() && !isExportMode()) {
      injectBroadcastLinks();
    }
    if (isSupportedExportPage() && isExportMode()) {
      runExport().catch((error) => {
        console.error(
          "[\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA] \u8FD0\u884C\u5931\u8D25\uFF1A",
          error
        );
        setOverlayStatus(
          `\u8FD0\u884C\u5931\u8D25\uFF1A
${String(
            error?.message || error
          )}`
        );
        alert(
          "\u811A\u672C\u8FD0\u884C\u5931\u8D25\uFF0C\u8BF7\u6253\u5F00\u63A7\u5236\u53F0\u67E5\u770B\u9519\u8BEF"
        );
      });
    }
  })();
})();

