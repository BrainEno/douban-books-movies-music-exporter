// ==UserScript==
// @name         豆瓣书影音目录导出（Notion CSV 版）
// @namespace    https://github.com/BrainEno/douban-books-movies-music-exporter
// @version      2.1.0
// @description  批量导出豆瓣书籍、电影、音乐、日记与豆列；自动翻页并抓取详情页；导出通用表格 CSV、Notion 专用 CSV、Excel XLSX、Obsidian Markdown、JSON 备份；支持多语言条目（含日语）、字段预选与断点续抓
// @author       BrainEno
// @license      MIT
// @homepageURL  https://github.com/BrainEno/douban-books-movies-music-exporter
// @supportURL   https://github.com/BrainEno/douban-books-movies-music-exporter/issues
// @noframes
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://www.douban.com/note/*
// @match        https://www.douban.com/people/*/notes*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      douban.com
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// ==/UserScript==

var doubanExporter = (() => {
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
    return {
      hasIssues: hasReplacement || hasControl,
      hasReplacementChar: hasReplacement,
      hasControlChar: hasControl
    };
  }
  function normalizeText(text) {
    return String(text || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim();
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
  function effectiveSchema(options) {
    return options && options.includeNoteFields ? FIELD_SCHEMA.concat(NOTE_FIELD_SCHEMA) : FIELD_SCHEMA;
  }
  var REQUIRED_FIELD_IDS = new Set(
    FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id)
  );
  function getSpreadsheetHeaders(selectedFields, options) {
    return effectiveSchema(options).filter(
      (f) => !selectedFields || selectedFields.has(f.id)
    ).map((f) => ({
      key: f.spreadsheetKey,
      label: f.label
    }));
  }
  function getNotionHeaders(selectedFields, options) {
    const schema = effectiveSchema(options);
    const effectiveFields = selectedFields ? new Set(selectedFields) : new Set(schema.map((f) => f.id));
    REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
    return schema.filter((f) => effectiveFields.has(f.id)).map((f) => ({
      key: f.notionKey,
      label: f.label
    }));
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
  function fetchStatusRank(item) {
    const status = String(item && item.fetchStatus || "").toLowerCase();
    return status in FETCH_STATUS_RANK ? FETCH_STATUS_RANK[status] : -1;
  }
  function shouldReplaceStateItem(oldItem, newItem) {
    const rankOld = fetchStatusRank(oldItem);
    const rankNew = fetchStatusRank(newItem);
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

  // src/note-parser.mjs
  var NODE_TYPE_ELEMENT = 1;
  var NODE_TYPE_TEXT = 3;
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
          lines.push(`# ${node.textContent.trim()}
`);
          break;
        case "h2":
          lines.push(`## ${node.textContent.trim()}
`);
          break;
        case "h3":
          lines.push(`### ${node.textContent.trim()}
`);
          break;
        case "h4":
          lines.push(`#### ${node.textContent.trim()}
`);
          break;
        case "h5":
          lines.push(`##### ${node.textContent.trim()}
`);
          break;
        case "h6":
          lines.push(`###### ${node.textContent.trim()}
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
        markedAt = normalizeText(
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
      bodyHtml = contentEl.innerHTML || "";
      bodyMarkdown = elementToMarkdown(contentEl) || "";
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
  function createZip(files) {
    if (!Array.isArray(files)) throw new TypeError("createZip \u9700\u8981\u4E00\u4E2A\u6587\u4EF6\u6570\u7EC4");
    const entries = [];
    const seen = /* @__PURE__ */ new Set();
    let offset = 0;
    for (const file of files) {
      const name = String(file && file.name ? file.name : "");
      if (!name) throw new Error("ZIP \u5165\u53E3\u7F3A\u5C11\u6587\u4EF6\u540D");
      if (seen.has(name)) throw new Error(`ZIP \u5165\u53E3\u540D\u91CD\u590D\uFF1A${name}`);
      seen.add(name);
      const data = file.data instanceof Uint8Array ? file.data : utf8Bytes(String(file.data == null ? "" : file.data));
      const nameBytes = utf8Bytes(name);
      const fileCrc = crc32(data);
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
      writeU16(localHeader, lv, 0);
      lv += 2;
      writeU16(localHeader, lv, 8641);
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
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 8641);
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

  // src/xlsx-builder.mjs
  function buildXlsx(rows, headers) {
    const escapeXml = (text) => cleanXmlControlChars(
      String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;").replace(/'/g, "&apos;")
    );
    const toCellString = (value) => {
      if (value === null || value === void 0) return "";
      return String(value);
    };
    const colName = (n) => {
      let result = "";
      while (n >= 0) {
        result = String.fromCharCode(65 + n % 26) + result;
        n = Math.floor(n / 26) - 1;
      }
      return result;
    };
    const colKeys = headers.map((h) => h.key);
    const colLabels = headers.map((h) => h.label);
    const colCount = colKeys.length;
    const TEXT_FIELDS = /* @__PURE__ */ new Set([
      "identifier",
      // ISBN/条形码/IMDb
      "subjectId",
      // 豆瓣条目 ID
      "link",
      // 豆瓣链接
      "cover",
      // 封面链接
      "publishedAt",
      // 发布时间（日期字符串）
      "markedAt",
      // 标记日期
      "dateText",
      // 发行/出版日期
      "mediaType",
      // 类型
      "status",
      // 标记状态
      "fetchStatus",
      // 抓取状态
      "fetchError",
      // 抓取错误
      "year",
      // 年份（可能有前导零或非数字）
      "price",
      // 定价（可能包含货币符号）
      "genre",
      // 流派/类型
      "bodyMarkdown",
      // 正文 Markdown
      "bodyText",
      // 正文纯文本
      "rawInfo"
      // 原始信息
    ]);
    const NUMERIC_FIELDS = /* @__PURE__ */ new Set([
      "doubanRating",
      // 豆瓣评分
      "myRating"
      // 我的评分
    ]);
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
    const isNumericCell = (key, rawValue) => {
      if (TEXT_FIELDS.has(key)) return false;
      if (NUMERIC_FIELDS.has(key)) {
        const n = Number(rawValue);
        return Number.isFinite(n) && String(rawValue).trim() !== "";
      }
      return false;
    };
    const lastCol = colName(colCount - 1);
    const lastRow = rows.length + 1;
    let sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:' + lastCol + lastRow + '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
    for (let ci = 0; ci < colCount; ci++) {
      const c = ci + 1;
      sheetXml += `<col min="${c}" max="${c}" width="20" customWidth="1"/>`;
    }
    sheetXml += '</cols><sheetData><row r="1"><c r="A1" t="s"><v>' + getStringIndex(colLabels[0]) + "</v></c>";
    for (let ci = 1; ci < colCount; ci++) {
      const colChar = colName(ci);
      sheetXml += `<c r="${colChar}1" t="s"><v>` + getStringIndex(colLabels[ci]) + "</v></c>";
    }
    sheetXml += "</row>";
    rows.forEach((row, ri) => {
      const r = ri + 2;
      sheetXml += `<row r="${r}">`;
      colKeys.forEach((key, ci) => {
        const colChar = colName(ci);
        const rawVal = row[key] !== void 0 && row[key] !== null ? row[key] : "";
        if (isNumericCell(key, rawVal)) {
          sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml(String(rawVal))}</v></c>`;
        } else {
          const si = getStringIndex(toCellString(rawVal));
          sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
        }
      });
      sheetXml += "</row>";
    });
    sheetXml += "</sheetData></worksheet>";
    const sstXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + stringCellRefs + '" uniqueCount="' + sharedStrings.length + '">' + // P1-7：<t> 必须带 xml:space="preserve"，否则首尾空格会被 XML 解析器/电子表格吞掉
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join("") + "</sst>";
    const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
    const contentTypesXml2 = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
    const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const workbookRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
    const files = [
      { name: "[Content_Types].xml", content: contentTypesXml2 },
      { name: "_rels/.rels", content: relsXml },
      { name: "xl/workbook.xml", content: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
      { name: "xl/worksheets/sheet1.xml", content: sheetXml },
      { name: "xl/sharedStrings.xml", content: sstXml }
    ];
    return createZip(files.map((f) => ({ name: f.name, data: utf8Bytes(f.content) })));
  }
  var XLSX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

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
  function buildNotesDocx(items, options = {}) {
    const list = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
    const noteItems = list.filter(isNoteItem);
    const subjectItems = list.filter((item) => !isNoteItem(item));
    const createdAt = options.createdAt || (/* @__PURE__ */ new Date()).toISOString();
    const blocks = [];
    blocks.push({ type: "title", runs: [run(options.title || "\u8C46\u74E3\u5BFC\u51FA")] });
    blocks.push(...metaLine([
      ["\u5BFC\u51FA\u65F6\u95F4", createdAt.replace("T", " ").slice(0, 19)],
      ["\u8303\u56F4", options.sourceLabel || ""],
      ["\u6761\u76EE\u603B\u6570", String(list.length)],
      ["\u5176\u4E2D\u65E5\u8BB0", String(noteItems.length)],
      ["\u5176\u4E2D\u4E66\u5F71\u97F3", String(subjectItems.length)]
    ]));
    blocks.push({ type: "para", runs: [run("\u672C\u6587\u6863\u7531 douban-books-movies-music-exporter \u751F\u6210\uFF1B\u56FE\u7247\u4E0E\u5916\u90E8\u94FE\u63A5\u4EE5\u53EF\u70B9\u51FB\u94FE\u63A5\u5F62\u5F0F\u4FDD\u7559\uFF0C\u4E0D\u5185\u5D4C\u56FE\u7247\u6587\u4EF6\u3002")] });
    noteItems.forEach((item, i) => {
      blocks.push({ type: "pageBreak" });
      blocks.push(...noteItemToBlocks(item, i));
    });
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
        bytes: built.bytes.length,
        // 图片是链接而非内嵌 —— UI 要能如实说明这一点
        imageLinks: noteItems.reduce((n, it) => n + (it.images || []).length, 0),
        sizeWarn: built.bytes.length > 8 * 1024 * 1024
      })
    };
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
  function buildObsidianMd(items) {
    const escapeMd = (text) => String(text || "").replace(/[`*_~\[\]()#+!{}>.<\\-]/g, "\\$&");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const noteItems = items.filter(isNoteItem);
    const otherItems = items.filter((item) => !isNoteItem(item));
    const files = [];
    if (otherItems.length > 0) {
      const lines = [
        "# \u8C46\u74E3\u4E66\u5F71\u97F3\u5BFC\u51FA",
        "",
        `\u5BFC\u51FA\u751F\u6210\u65F6\u95F4\uFF1A${now}`,
        `\u6761\u76EE\u603B\u6570\uFF1A${otherItems.length}`,
        "",
        "---",
        ""
      ];
      otherItems.forEach((item, index) => {
        const safeTitle = escapeMd(item.title || "\u672A\u547D\u540D\u6761\u76EE") || `\u6761\u76EE ${index + 1}`;
        lines.push(`## [[${safeTitle}]]`);
        lines.push("");
        lines.push("---");
        lines.push(`\u7C7B\u578B\uFF1A${resolveItemMediaType(item)}`);
        lines.push(`\u6807\u8BB0\u72B6\u6001\uFF1A${item.status || ""}`);
        lines.push(`\u521B\u4F5C\u8005\uFF1A${item.creators || item.author || ""}`);
        if (item.author) lines.push(`\u4F5C\u8005\uFF1A${item.author}`);
        if (item.countryOrRegion) lines.push(`\u56FD\u5BB6/\u5730\u533A\uFF1A${item.countryOrRegion}`);
        if (item.doubanRating) lines.push(`\u8C46\u74E3\u8BC4\u5206\uFF1A${item.doubanRating}`);
        if (item.myRating) lines.push(`\u6211\u7684\u8BC4\u5206\uFF1A${item.myRating}`);
        if (item.markedAt) lines.push(`\u6807\u8BB0\u65E5\u671F\uFF1A${item.markedAt}`);
        if (item.dateText) lines.push(`\u53D1\u884C/\u51FA\u7248\u65E5\u671F\uFF1A${item.dateText}`);
        if (item.year) lines.push(`\u5E74\u4EFD\uFF1A${item.year}`);
        if (item.publisherOrStudio) lines.push(`\u51FA\u7248\u793E/\u5236\u7247\u5730\u533A/\u5382\u724C\uFF1A${item.publisherOrStudio}`);
        if (item.identifier) lines.push(`ISBN/\u6761\u5F62\u7801/IMDb\uFF1A${item.identifier}`);
        if (item.isbn) lines.push(`ISBN\uFF1A${item.isbn}`);
        if (item.genre) lines.push(`\u6D41\u6D3E/\u7C7B\u578B\uFF1A${item.genre}`);
        if (item.price) lines.push(`\u5B9A\u4EF7\uFF1A${item.price}`);
        if (item.subjectId) lines.push(`\u8C46\u74E3\u6761\u76EE ID\uFF1A${item.subjectId}`);
        if (item.link) lines.push(`\u8C46\u74E3\u94FE\u63A5\uFF1A${item.link}`);
        if (item.cover) lines.push(`\u5C01\u9762\uFF1A![${safeTitle}](${item.cover})`);
        if (item.fetchStatus) lines.push(`\u6293\u53D6\u72B6\u6001\uFF1A${item.fetchStatus}`);
        if (item.fetchError) lines.push(`\u6293\u53D6\u9519\u8BEF\uFF1A${item.fetchError}`);
        lines.push("");
        lines.push("---");
        lines.push("");
        if (item.comment) {
          lines.push("### \u7B80\u8BC4");
          lines.push("");
          lines.push(escapeMd(item.comment));
          lines.push("");
        }
        if (item.summary) {
          lines.push("### \u6458\u8981");
          lines.push("");
          lines.push(escapeMd(item.summary));
          lines.push("");
        }
        if (item.rawInfo && Object.keys(item.rawInfo).length > 0) {
          lines.push("### \u539F\u59CB\u4FE1\u606F");
          lines.push("");
          lines.push("```json");
          lines.push(JSON.stringify(item.rawInfo, null, 2));
          lines.push("```");
          lines.push("");
        }
        lines.push("> \u6765\u6E90\uFF1A\u8C46\u74E3\u4E66\u5F71\u97F3 | \u5BFC\u51FA\u5DE5\u5177\uFF1Adouban-books-movies-music-exporter");
        lines.push("");
        lines.push("---");
        lines.push("");
      });
      const fileName = `douban-other-${now.replace(/[:.-]/g, "")}.obsidian.md`;
      files.push({ fileName, content: lines.join("\n") });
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
      if (item.tags && item.tags.length > 0) {
        lines.push("## \u6807\u7B7E");
        lines.push("");
        lines.push(item.tags.map((t) => `#${escapeMd(t)}`).join(" "));
        lines.push("");
      }
      if (item.author) {
        lines.push("## \u4F5C\u8005");
        lines.push("");
        lines.push(item.author);
        lines.push("");
      }
      lines.push("---");
      lines.push("");
      lines.push(`> \u6293\u53D6\u72B6\u6001\uFF1A${item.fetchStatus || "\u672A\u77E5"}`);
      if (item.fetchError) {
        lines.push(`> \u6293\u53D6\u9519\u8BEF\uFF1A${escapeMd(item.fetchError)}`);
      }
      lines.push("> \u6765\u6E90\uFF1A\u8C46\u74E3\u65E5\u8BB0 | \u5BFC\u51FA\u5DE5\u5177\uFF1Adouban-books-movies-music-exporter");
      files.push({ fileName, content: lines.join("\n") });
    });
    return files;
  }
  function buildMarkdownBundle(files, baseName, meta = {}) {
    if (!Array.isArray(files) || files.length <= 1) return null;
    const entries = files.map((f) => ({ name: `douban-markdown/${f.fileName}`, data: utf8Bytes(String(f.content == null ? "" : f.content)) }));
    const noteCount = meta.noteCount == null ? files.length : meta.noteCount;
    entries.unshift({
      name: "douban-markdown/README.txt",
      data: utf8Bytes(
        [
          "\u8C46\u74E3\u5BFC\u51FA \xB7 Markdown \u6587\u4EF6\u5305",
          `\u751F\u6210\u65F6\u95F4\uFF1A${meta.createdAt || (/* @__PURE__ */ new Date()).toISOString()}`,
          `\u6587\u4EF6\u6570\uFF1A${files.length}\uFF08\u5176\u4E2D\u65E5\u8BB0 ${noteCount} \u7BC7\uFF09`,
          "",
          "\u7528\u6CD5\uFF1A",
          "  1) \u89E3\u538B\u540E\u628A douban-markdown \u6587\u4EF6\u5939\u6574\u4F53\u62D6\u8FDB Obsidian \u7684 vault \u76EE\u5F55\u5373\u53EF\uFF1B",
          "  2) \u6BCF\u4E2A .md \u9876\u90E8\u90FD\u6709 YAML frontmatter\uFF08\u6807\u9898 / \u8C46\u74E3 ID / \u53D1\u5E03\u65F6\u95F4 / \u6807\u7B7E\uFF09\uFF0C",
          "     \u53EF\u4EE5\u76F4\u63A5\u88AB Obsidian\u3001Logseq\u3001Hugo \u7B49\u5DE5\u5177\u7D22\u5F15\uFF1B",
          "  3) \u56FE\u7247\u4E0E\u5916\u94FE\u4FDD\u7559\u4E3A\u53EF\u70B9\u51FB\u94FE\u63A5\uFF0C\u5305\u5185\u4E0D\u542B\u56FE\u7247\u6587\u4EF6\uFF08\u907F\u514D\u518D\u53D1\u4E00\u8F6E\u8BF7\u6C42\u89E6\u53D1\u98CE\u63A7\uFF09\u3002"
        ].join("\n")
      )
    });
    return { fileName: `${baseName}.obsidian.zip`, content: createZip(entries), mimeType: "application/zip" };
  }
  function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats) {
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
    const headerOptions = { includeNoteFields };
    const spreadsheetHeaders = getSpreadsheetHeaders(selectedFields, headerOptions);
    const notionHeaders = getNotionHeaders(selectedFields, headerOptions);
    const downloads = {};
    if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET)) {
      const spreadsheetRows = buildSpreadsheetRows(sortedItems, headerOptions);
      const spreadsheetCsv = createCsvText(spreadsheetRows, spreadsheetHeaders);
      downloads.spreadsheet = {
        fileName: `${base}.csv`,
        content: spreadsheetCsv,
        mimeType: "text/csv;charset=utf-8;"
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
      const notionRows = buildNotionRows(sortedItems, headerOptions);
      const notionCsv = createCsvText(notionRows, notionHeaders);
      downloads.notion = {
        fileName: `${base}.notion.csv`,
        content: notionCsv,
        mimeType: "text/csv;charset=utf-8;"
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN)) {
      const obsidianFiles = buildObsidianMd(sortedItems);
      downloads.obsidian = {
        files: obsidianFiles.map((f) => ({
          fileName: f.fileName,
          content: f.content,
          mimeType: "text/markdown;charset=utf-8;"
        })),
        bundle: buildMarkdownBundle(obsidianFiles, base, {
          createdAt: nowIso,
          noteCount: sortedItems.filter(isNoteItem).length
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
      const spreadsheetRows = buildSpreadsheetRows(sortedItems, headerOptions);
      const spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders);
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
    return result.state;
  }
  function truncateChars(value, max) {
    const chars = Array.from(String(value ?? ""));
    if (chars.length <= max) return chars.join("");
    return chars.slice(0, max).join("");
  }
  function slimItem(item, level) {
    if (level === "full") return item;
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
      out2.persistLevel = "minimal";
      return out2;
    }
    const out = {};
    Object.keys(item).forEach((field) => {
      if (LITE_EXCLUDED_FIELDS.includes(field)) return;
      out[field] = item[field];
    });
    out.persistLevel = "lite";
    return out;
  }
  function toPersistedState(state, level = "full") {
    const items = (state.items || []).map((item) => slimItem(item, level));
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
      storageWarning: state.storageWarning || ""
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
      mountPoint = null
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

  // src/.temp_entry.js
  (function() {
    "use strict";
    const EXPORT_FLAG_PARAM = "dexport";
    const EXPORT_FLAG_LEGACY_PARAM = "douban_media_export";
    const RATE_LIMIT_MS = 2e3;
    const RETRY_TIMES = 2;
    const DETAIL_CONCURRENCY = SCHEDULER_DEFAULTS.concurrency;
    const DETAIL_JITTER_RATIO = SCHEDULER_DEFAULTS.jitterRatio;
    const FIELD_PREF_VERSION = 2;
    const FIELD_PREF_KEY = getPreferenceKey("fields");
    const FORMAT_PREF_KEY = getPreferenceKey("formats");
    const REQUEST_TIMEOUT_MS = 2e4;
    const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1e3;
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
      }
    };
    const ACTIVE_OBJECT_URLS = [];
    function sleep(ms) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
    function isHomepage() {
      return location.hostname === "www.douban.com" && /^\/people\/[^/]+\/?$/.test(location.pathname);
    }
    function isMediaListPage() {
      return /^(book|movie|music)\.douban\.com$/.test(location.hostname) && /^\/people\/[^/]+\/(collect|wish)/.test(location.pathname);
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
    function isSupportedExportPage() {
      return isMediaListPage() || isDoulistPage() || isNoteListPage();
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
    function getMediaTypeFromHost() {
      if (location.hostname.startsWith("book.")) return "book";
      if (location.hostname.startsWith("movie.")) return "movie";
      if (location.hostname.startsWith("music.")) return "music";
      if (isNoteListPage() || isNotePage()) return "note";
      return "mixed";
    }
    function getListModeFromUrl() {
      if (isDoulistPage()) return "doulist";
      if (isNoteListPage() || isNotePage()) return "note";
      return location.pathname.includes("/wish") ? "wish" : "collect";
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
    function registerObjectUrl(url) {
      ACTIVE_OBJECT_URLS.push(url);
      setTimeout(() => {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {
        }
        const index = ACTIVE_OBJECT_URLS.indexOf(url);
        if (index >= 0) ACTIVE_OBJECT_URLS.splice(index, 1);
      }, DOWNLOAD_URL_KEEP_MS);
    }
    window.addEventListener("beforeunload", () => {
      ACTIVE_OBJECT_URLS.forEach((url) => {
        try {
          URL.revokeObjectURL(url);
        } catch (_) {
        }
      });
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
    `;
      document.body.appendChild(panel);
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
        <div id="douban-media-export-status" style="white-space:pre-wrap;color:#444;"></div>
        <div id="douban-media-export-actions" style="margin-top:10px;"></div>
      </div>
    `;
      document.body.appendChild(overlay);
      setupCollapsibleBox(overlay, {
        bodySelector: "#douban-media-export-overlay-body",
        toggleSelector: "#douban-media-export-overlay-toggle",
        storageKey: OVERLAY_COLLAPSED_KEY,
        expandedWidth: "410px",
        expandedPadding: "14px"
      });
      return overlay;
    }
    function setOverlayStatus(message) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-status", overlay);
      if (el) el.textContent = storageNotice ? `${message}
${storageNotice}` : message;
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
      if (panelTitle) panelTitle.textContent = "\u8C46\u74E3\u4E66\u5F71\u97F3\u76EE\u5F55\u5BFC\u51FA";
      if (!panelBody) return;
      panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        \u5BFC\u51FA\u4E66\u7C4D\u3001\u7535\u5F71\u3001\u97F3\u4E50\u76EE\u5F55\u3002
        <br>Notion \u8BF7\u7528 <b>*.notion.csv</b>\u3002
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">\u5BFC\u51FA\u683C\u5F0F</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        ${formatSelectOptions()}
      </select>

      <div style="display:flex;flex-direction:column;gap:8px;" id="douban-media-export-buttons"></div>
    `;
      const buttonsWrap = qs("#douban-media-export-buttons", panelBody);
      const select = qs("#douban-media-export-format", panelBody);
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
        padding:8px 10px;
        border-radius:6px;
        cursor:pointer;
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
      padding:8px 10px;
      border-radius:6px;
      cursor:pointer;
      margin-top:4px;
    `;
      noteBtn.textContent = noteConf.collectText;
      noteBtn.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const people2 = getPeopleIdFromUrl();
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people2)}/notes`);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people2, media: "note", mode: "note", format });
        location.href = url.toString();
      });
      buttonsWrap.appendChild(noteBtn);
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
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-doulist-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        location.href = buildDoulistExportLink(format);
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
        \u5BFC\u51FA\u4F60\u7684\u8C46\u74E3\u65E5\u8BB0\u3002<br>\u65E5\u8BB0\u5185\u5BB9\u5C06\u4EE5 Markdown / JSON \u5F62\u5F0F\u4FDD\u5B58\u3002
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
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-note-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        applyExportParams(url, { sourceId: people, media: "note", mode: "note", format });
        location.href = url.toString();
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
      return mode === "collect" ? media.statusCollect : media.statusWish;
    }
    let lastListScope = null;
    function getListScopeNotice() {
      return lastListScope ? describeListScope(lastListScope) : "";
    }
    function parseCurrentPageItems(selectedMedia, mode) {
      const items = [];
      const seen = /* @__PURE__ */ new Set();
      const scope = pickListScope(document);
      lastListScope = scope;
      const anchors = scope.anchors;
      anchors.forEach((anchor) => {
        const href = anchor.getAttribute("href");
        if (!href || !/subject\/\d+/.test(href)) return;
        const link = new URL(href, location.href).href;
        const subjectId = extractSubjectId(link);
        if (!subjectId || seen.has(subjectId)) return;
        if (!mediaAcceptsLink(selectedMedia, link)) return;
        const actualMedia = detectMediaFromSubjectUrl(link);
        const title = normalizeText(
          anchor.textContent || anchor.getAttribute("title")
        );
        if (!title) return;
        let container = anchor;
        while (container && container !== document.body) {
          if (container.matches && (container.matches(".item") || container.matches("li") || container.matches(".grid-view > div") || container.matches(".article > div") || container.matches(".doulist-item") || container.matches(".subject-item"))) {
            break;
          }
          container = container.parentElement;
        }
        const node = container || anchor;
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
          item.markedAt = normalizeText(dateClone.textContent).replaceAll("-", "/");
        }
        const commentEl = qs(".comment", node) || qs(".doulist-subject-comment", node);
        if (commentEl) {
          item.comment = normalizeText(commentEl.textContent);
        }
        const introEl = qs(".intro", node) || qs(".abstract", node);
        if (introEl) {
          item.intro = normalizeText(introEl.textContent);
        }
        seen.add(subjectId);
        items.push(item);
      });
      return items;
    }
    function httpGetText(url) {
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
          return resp.text();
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
      const rawTitleEl = qs(
        "#wrapper h1 span",
        doc
      ) || qs(
        "h1 span",
        doc
      ) || qs(
        "h1",
        doc
      ) || // 音乐/条目页面备选：尝试从 h1 中的链接文本提取
      qs(
        "h1 a",
        doc
      );
      const rawTitleText = rawTitleEl?.textContent || item.title || "";
      const titleEncoding = detectEncodingIssues(rawTitleText);
      const title = normalizeText(rawTitleText) || item.title;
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
      const summary = normalizeText(
        qs(
          "#link-report-intra span.all.hidden",
          doc
        )?.textContent || qs(
          '#link-report span[property="v:summary"]',
          doc
        )?.textContent || qs(
          ".related_info .indent span.all.hidden",
          doc
        )?.textContent || qs(
          ".related_info .indent",
          doc
        )?.textContent
      ) || "";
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
        creators = getInfoValue(
          infoMap,
          ["\u5BFC\u6F14"]
        ) || item.intro || "";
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
        identifier = getInfoValue(
          infoMap,
          ["IMDb"]
        );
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
        ) || item.intro || "";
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
        rawInfo: infoMap,
        fetchStatus: "ok",
        fetchError: "",
        encodingStatus: titleEncoding.hasIssues ? "suspected-mojibake" : "ok"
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
    function getRawNextPageHref() {
      const selectors = [
        ".paginator span.next a",
        ".paginator .next a",
        "span.next a",
        "a.next",
        ".next a"
      ];
      for (const selector of selectors) {
        const anchor = qs(selector);
        if (anchor && anchor.getAttribute("href")) {
          return anchor.getAttribute("href");
        }
      }
      return "";
    }
    function buildNextPageUrl(nextHref, runId, media, mode, format, sourceId) {
      const nextUrl = new URL(
        nextHref,
        location.href
      );
      applyExportParams(nextUrl, { sourceId, media, mode, format, runId });
      return nextUrl.toString();
    }
    function getNextPageUrl(runId, media, mode, format, sourceId) {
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
        sourceId
      );
    }
    function createBlobUrl(content, mimeType) {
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
    function createDownloads2(items, selectedMedia, mode, selectedFields, selectedFormats) {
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
        selectedFormats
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
        downloads.notion = {
          fileName: `${base}.notion.csv`,
          url: createBlobUrl(
            pureDownloads.notion.content,
            "text/csv;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS.OBSIDIAN) && pureDownloads.obsidian) {
        const bundle = pureDownloads.obsidian.bundle;
        downloads.obsidian = {
          bundle: bundle ? {
            fileName: bundle.fileName,
            url: createBlobUrl(bundle.content, "application/zip")
          } : null,
          files: (pureDownloads.obsidian.files || []).map((f) => ({
            fileName: f.fileName,
            url: createBlobUrl(f.content, "text/markdown;charset=utf-8;")
          })),
          count: pureDownloads.obsidian.count || 0
        };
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
    function collectFieldOptions(selectedMedia) {
      const options = FIELD_SCHEMA.map((f) => ({
        key: f.id,
        label: f.label,
        required: f.requiredForNotion
      }));
      if (selectedMedia === "note") {
        NOTE_FIELD_SCHEMA.forEach((f) => {
          options.push({
            key: f.id,
            label: `${f.label}\uFF08\u65E5\u8BB0\uFF09`,
            required: f.id === "bodyMarkdown"
          });
        });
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
    function promptFieldSelection(selectedMedia) {
      return new Promise((resolve) => {
        const options = collectFieldOptions(selectedMedia);
        const allIds = options.map((o) => o.key);
        const requiredIds = options.filter((o) => o.required).map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FIELD_PREF_KEY,
          schemaVersion: FIELD_PREF_VERSION,
          requiredIds
        });
        const remembered = memory.load(allIds);
        const group = createCheckboxList(document, {
          options,
          // 无记忆时 null → 组件默认全选（保持旧行为：第一次导出就是全列）
          checked: remembered.ok ? remembered.values : null
        });
        const notice = document.createElement("p");
        notice.style.cssText = "margin:0 0 10px 0;font-size:12px;color:#888;";
        notice.textContent = remembered.ok ? "\u5DF2\u6062\u590D\u4E0A\u6B21\u7684\u5B57\u6BB5\u9009\u62E9\uFF1B\u672C\u6B21\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u3002" : "\u9996\u6B21\u5BFC\u51FA\u9ED8\u8BA4\u5168\u9009\uFF1B\u786E\u8BA4\u540E\u4F1A\u8BB0\u4F4F\u672C\u6B21\u9009\u62E9\u3002";
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B57\u6BB5",
          description: "\u53D6\u6D88\u52FE\u9009\u4E0D\u9700\u8981\u7684\u5B57\u6BB5\uFF0C\u53EF\u8BA9\u5BFC\u51FA\u7684 CSV \u66F4\u7B80\u6D01\u3002\u5E26 \u201C\u5FC5\u9709\u201D \u6807\u8BB0\u7684\u5B57\u6BB5\uFF08\u5982\u6807\u9898/Name\uFF09\u4E0D\u53EF\u53D6\u6D88\uFF0C\u5426\u5219 Notion \u5BFC\u5165\u4F1A\u7F3A\u5C11\u5173\u952E\u5217\u3002",
          contentNodes: [notice, group.container],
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
            resolve(selected);
          }
        });
      });
    }
    function promptFormatSelection(defaultFormat) {
      return new Promise((resolve) => {
        const allKeys = FORMAT_OPTIONS.map((o) => o.key);
        const memory = createSelectionMemory(prefStorage(), {
          key: FORMAT_PREF_KEY,
          schemaVersion: FIELD_PREF_VERSION
        });
        const remembered = memory.load(allKeys);
        const initial = remembered.ok ? remembered.values : new Set(defaultFormat === EXPORT_FORMATS.ALL ? allKeys : [defaultFormat]);
        const group = createCheckboxList(document, {
          options: FORMAT_OPTIONS,
          checked: [...initial],
          showToolbar: false
        });
        openDialog(document, {
          title: "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u6587\u4EF6\u683C\u5F0F",
          description: FORMAT_HINT + " \u53EF\u591A\u9009\uFF1B\u53EA\u52FE\u4E00\u79CD\u4E5F\u80FD\u6B63\u5E38\u5BFC\u51FA\u3002",
          contentNodes: [group.container],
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
      const selectedFields = await promptFieldSelection(selectedMedia);
      if (selectedFields === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      const selectedFormats = await promptFormatSelection(format);
      if (selectedFormats === null) {
        setOverlayStatus("\u5DF2\u53D6\u6D88\u5BFC\u51FA\u3002");
        return;
      }
      let downloads;
      try {
        downloads = createDownloads2(
          items,
          selectedMedia,
          mode,
          selectedFields,
          selectedFormats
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
          if (fmt === EXPORT_FORMATS.OBSIDIAN) {
            if (entry.bundle && entry.bundle.url) {
              triggerDownload(entry.bundle.url, entry.bundle.fileName);
              delivered.push({
                format: fmt,
                fileName: entry.bundle.fileName,
                url: entry.bundle.url,
                note: `${entry.count || (entry.files || []).length} \u7BC7\u65E5\u8BB0\u5DF2\u6253\u5305`
              });
              await sleep(600);
              continue;
            }
            const obsidianFiles = entry.files || [];
            for (const file of obsidianFiles) {
              if (!file || !file.url) continue;
              triggerDownload(file.url, file.fileName);
              delivered.push({ format: fmt, fileName: file.fileName, url: file.url });
              await sleep(400);
            }
            continue;
          }
          if (!entry.url) continue;
          triggerDownload(entry.url, entry.fileName);
          delivered.push({ format: fmt, fileName: entry.fileName, url: entry.url });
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
\u539F\u59CB\u6761\u76EE\u6570\uFF1A${items.length}${failedCount ? `\uFF08\u5176\u4E2D ${failedCount} \u6761\u6293\u53D6\u5931\u8D25\uFF0C\u53EF\u4ECE\u65AD\u70B9\u7EE7\u7EED\uFF09` : ""}
\u751F\u6210\u6587\u4EF6\u6570\uFF1A${delivered.length}${storageNotice ? "\n" + storageNotice : ""}`
      );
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
    async function runExportFlow() {
      const currentStart = getCurrentStart();
      const payload = getExportPayloadFromUrl();
      const sourceId = payload.sourceId;
      const selectedMedia = payload.media;
      const mode = payload.mode;
      const format = payload.format;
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
          location.href = nextPageUrl2;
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
      setOverlayStatus(
        `\u6B63\u5728\u6293\u53D6\u5217\u8868\u9875...
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u5F53\u524D start=${currentStart}`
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
      const stateItemMap = /* @__PURE__ */ new Map();
      state.items.forEach((item) => {
        stateItemMap.set(
          itemStateKey(item),
          item
        );
      });
      const reusedItems = [];
      const itemsToFetch = [];
      pageItems.forEach((pageItem) => {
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
        sourceId
      );
      if (nextPageUrl) {
        setOverlayStatus(
          `\u5F53\u524D\u9875\u5B8C\u6210\u3002
\u5DF2\u7D2F\u8BA1\u6761\u76EE\uFF1A${state.items.length}
\u51C6\u5907\u8DF3\u8F6C\u4E0B\u4E00\u9875...`
        );
        location.href = nextPageUrl;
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
    if (isHomepage()) {
      injectHomepageLinks();
    }
    if (isDoulistPage() && !isExportMode()) {
      injectDoulistLinks();
    }
    if (isNoteListPage() && !isExportMode()) {
      injectNoteLinks();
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

