// ==UserScript==
// @name         豆瓣书影音目录导出（Notion CSV 版）
// @namespace    https://chat.openai.com/
// @version      2.0.0
// @description  批量导出豆瓣书籍、电影、音乐目录；自动翻页并抓取详情页；导出通用表格 CSV、Notion 专用 CSV、JSON 备份；支持多语言条目（含日语）与字段预选
// @author       OpenAI
// @match        https://www.douban.com/people/*
// @match        https://www.douban.com/doulist/*
// @match        https://book.douban.com/people/*/collect*
// @match        https://book.douban.com/people/*/wish*
// @match        https://movie.douban.com/people/*/collect*
// @match        https://movie.douban.com/people/*/wish*
// @match        https://music.douban.com/people/*/collect*
// @match        https://music.douban.com/people/*/wish*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      book.douban.com
// @connect      movie.douban.com
// @connect      music.douban.com
// @connect      www.douban.com
// ==/UserScript==

var doubanExporter = (() => {
  // src/note-parser.mjs
  function normalizeText(text) {
    return String(text || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim();
  }
  function qs(selector, root = document) {
    return root.querySelector(selector);
  }
  function qsa(selector, root = document) {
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
      if (node.nodeType === Node.TEXT_NODE) {
        lines.push(node.textContent);
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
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
      'input[name="captcha-solution"]',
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
    let extractedAny = false;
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

  // src/xlsx-builder.mjs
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
  function buildXlsx(rows, headers) {
    const escapeXml = (text) => cleanXmlControlChars(
      String(text || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\"/g, "&quot;").replace(/'/g, "&apos;")
    );
    const sanitizeCell = (value) => {
      const str = String(value || "");
      if (/^[=+\-@\t]/.test(str)) {
        return `'${str}`;
      }
      return str;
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
    const getStringIndex = (text) => {
      const idx = sharedStrings.indexOf(text);
      if (idx !== -1) return idx;
      sharedStrings.push(text);
      return sharedStrings.length - 1;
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
    let sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1' + lastCol + lastRow + '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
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
        const val = sanitizeCell(rawVal);
        if (typeof rawVal === "string" && /^[=+\-@\t]/.test(rawVal)) {
          sheetXml += `<c r="${colChar}${r}" t="str"><v>${escapeXml(val)}</v></c>`;
        } else if (isNumericCell(key, rawVal)) {
          sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml(String(rawVal))}</v></c>`;
        } else {
          const si = getStringIndex(String(val));
          sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
        }
      });
      sheetXml += "</row>";
    });
    sheetXml += "</sheetData></worksheet>";
    const sstXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + sharedStrings.length + '" uniqueCount="' + sharedStrings.length + '">' + sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("") + "</sst>";
    const workbookXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';
    const contentTypesXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';
    const relsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';
    const workbookRelsXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';
    const files = [
      { name: "[Content_Types].xml", content: contentTypesXml },
      { name: "_rels/.rels", content: relsXml },
      { name: "xl/workbook.xml", content: workbookXml },
      { name: "xl/_rels/workbook.xml.rels", content: workbookRelsXml },
      { name: "xl/worksheets/sheet1.xml", content: sheetXml },
      { name: "xl/sharedStrings.xml", content: sstXml }
    ];
    const entries = [];
    let offset = 0;
    const writeU16 = (buf, off, val) => {
      buf[off] = val & 255;
      buf[off + 1] = val >> 8 & 255;
    };
    const writeU32 = (buf, off, val) => {
      buf[off] = val & 255;
      buf[off + 1] = val >> 8 & 255;
      buf[off + 2] = val >> 16 & 255;
      buf[off + 3] = val >> 24 & 255;
    };
    for (const file of files) {
      const fileData = new TextEncoder().encode(file.content);
      const fileNameBytes = new TextEncoder().encode(file.name);
      const localHeader = new Uint8Array(30 + fileNameBytes.length);
      let lv = 0;
      localHeader[lv++] = 80;
      localHeader[lv++] = 75;
      localHeader[lv++] = 3;
      localHeader[lv++] = 4;
      writeU16(localHeader, lv, 20);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      const fileCrc = crc32(fileData);
      writeU32(localHeader, lv, fileCrc);
      lv += 4;
      writeU32(localHeader, lv, fileData.length);
      lv += 4;
      writeU32(localHeader, lv, fileData.length);
      lv += 4;
      writeU16(localHeader, lv, fileNameBytes.length);
      lv += 2;
      writeU16(localHeader, lv, 0);
      lv += 2;
      localHeader.set(fileNameBytes, lv);
      const cdEntry = new Uint8Array(46 + fileNameBytes.length);
      let cv = 0;
      cdEntry[cv++] = 80;
      cdEntry[cv++] = 75;
      cdEntry[cv++] = 1;
      cdEntry[cv++] = 2;
      writeU16(cdEntry, cv, 20);
      cv += 2;
      writeU16(cdEntry, cv, 20);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU16(cdEntry, cv, 0);
      cv += 2;
      writeU32(cdEntry, cv, fileCrc);
      cv += 4;
      writeU32(cdEntry, cv, fileData.length);
      cv += 4;
      writeU32(cdEntry, cv, fileData.length);
      cv += 4;
      writeU16(cdEntry, cv, fileNameBytes.length);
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
      cdEntry.set(fileNameBytes, cv);
      entries.push({ localHeader, fileData, cdEntry });
      offset += localHeader.length + fileData.length;
    }
    let cdTotalSize = 0;
    for (const e of entries) {
      cdTotalSize += e.cdEntry.length;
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
    writeU16(eocd, ev, files.length);
    ev += 2;
    writeU16(eocd, ev, files.length);
    ev += 2;
    writeU32(eocd, ev, cdTotalSize);
    ev += 4;
    writeU32(eocd, ev, offset);
    ev += 4;
    writeU16(eocd, ev, 0);
    ev += 2;
    let dataOffset = 0;
    for (const e of entries) {
      e.dataOffset = dataOffset;
      dataOffset += e.localHeader.length + e.fileData.length;
    }
    const cdStart = dataOffset;
    const totalSize = dataOffset + cdTotalSize + eocd.length;
    const zipBytes = new Uint8Array(totalSize);
    let pos = 0;
    for (const e of entries) {
      zipBytes.set(e.localHeader, pos);
      pos += e.localHeader.length;
      zipBytes.set(e.fileData, pos);
      pos += e.fileData.length;
    }
    for (const e of entries) {
      zipBytes.set(e.cdEntry, pos);
      pos += e.cdEntry.length;
    }
    zipBytes.set(eocd, pos);
    let binary = "";
    for (let i = 0; i < zipBytes.length; i++) {
      binary += String.fromCharCode(zipBytes[i]);
    }
    const base64 = btoa(binary);
    return "data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64," + base64;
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
  function normalizeText2(text) {
    return String(text || "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, "").replace(/\s+/g, " ").trim();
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
    { id: "fetchStatus", label: "\u6293\u53D6\u72B6\u6001 / Fetch Status", spreadsheetKey: "fetchStatus", notionKey: "Fetch Status" },
    { id: "fetchError", label: "\u6293\u53D6\u9519\u8BEF / Fetch Error", spreadsheetKey: "fetchError", notionKey: "Fetch Error" }
  ];
  var REQUIRED_FIELD_IDS = new Set(
    FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id)
  );
  function getSpreadsheetHeaders(selectedFields) {
    return FIELD_SCHEMA.filter(
      (f) => !selectedFields || selectedFields.has(f.id)
    ).map((f) => ({
      key: f.spreadsheetKey,
      label: f.label
    }));
  }
  function getNotionHeaders(selectedFields) {
    const effectiveFields = selectedFields || new Set(FIELD_SCHEMA.map((f) => f.id));
    REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));
    return FIELD_SCHEMA.filter((f) => effectiveFields.has(f.id)).map((f) => ({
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
  function buildSpreadsheetRows(items) {
    return items.map((item) => {
      const row = {};
      FIELD_SCHEMA.forEach((f) => {
        const value = item[f.id] !== void 0 && item[f.id] !== null ? item[f.id] : "";
        row[f.spreadsheetKey] = value;
      });
      return row;
    });
  }
  function buildNotionRows(items) {
    return items.map((item) => {
      const row = {};
      FIELD_SCHEMA.forEach((f) => {
        const value = item[f.id] !== void 0 && item[f.id] !== null ? item[f.id] : "";
        row[f.notionKey] = value;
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
  function normalizeSortText(value) {
    return normalizeText2(value).toLowerCase();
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

  // src/export-builder.mjs
  var EXPORT_FORMATS = {
    ALL: "all",
    SPREADSHEET: "spreadsheet",
    NOTION: "notion",
    OBSIDIAN: "obsidian",
    JSON: "json",
    XLSX: "xlsx"
  };
  function buildObsidianMd(items) {
    const escapeMd = (text) => String(text || "").replace(/[`*_~\[\]()#+!{}>.<\\-]/g, "\\$&");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const noteItems = items.filter((item) => item.mediaType === "note");
    const otherItems = items.filter((item) => item.mediaType !== "note");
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
        lines.push(`\u7C7B\u578B\uFF1A${item.mediaType || item.media || ""}`);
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
      const base = String(item.title || `\u65E5\u8BB0-${item.subjectId || index + 1}`).replace(/[\\/:*?"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 60) || `\u65E5\u8BB0-${item.subjectId || index + 1}`;
      const idSuffix = item.subjectId ? `-${item.subjectId}` : "";
      const fileName = `${base}${idSuffix}.md`;
      const lines = [];
      lines.push("---");
      lines.push(`title: ${yamlSerializeString(item.title || "")}`);
      lines.push(`media_type: ${yamlSerializeString(item.mediaType || "")}`);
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
  function createDownloads(items, selectedMedia, mode, selectedFields, selectedFormats) {
    const validation = validateSelectedFields(selectedFields);
    if (!validation.valid) {
      throw new Error(validation.error);
    }
    if (!selectedFormats || selectedFormats.size === 0) {
      throw new Error("\u81F3\u5C11\u9700\u8981\u9009\u62E9\u4E00\u4E2A\u5BFC\u51FA\u683C\u5F0F\uFF0C\u8BF7\u52FE\u9009\u8981\u751F\u6210\u7684\u6587\u4EF6\u683C\u5F0F\u3002");
    }
    const sortedItems = sortItemsForArchive(items);
    const datePart = (/* @__PURE__ */ new Date()).toISOString().split("T")[0].replaceAll("-", "");
    const base = `douban-${selectedMedia}-${mode}-${datePart}`;
    const spreadsheetHeaders = getSpreadsheetHeaders(selectedFields);
    const notionHeaders = getNotionHeaders(selectedFields);
    const downloads = {};
    if (selectedFormats.has(EXPORT_FORMATS.SPREADSHEET)) {
      const spreadsheetRows = buildSpreadsheetRows(sortedItems);
      const spreadsheetCsv = createCsvText(spreadsheetRows, spreadsheetHeaders);
      downloads.spreadsheet = {
        fileName: `${base}.csv`,
        content: spreadsheetCsv,
        mimeType: "text/csv;charset=utf-8;"
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.NOTION)) {
      const notionRows = buildNotionRows(sortedItems);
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
        }))
      };
    }
    if (selectedFormats.has(EXPORT_FORMATS.XLSX)) {
      const spreadsheetRows = buildSpreadsheetRows(sortedItems);
      const spreadsheetXlsx = buildXlsx(spreadsheetRows, spreadsheetHeaders);
      downloads.xlsx = {
        fileName: `${base}.xlsx`,
        content: spreadsheetXlsx,
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8;"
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

  // src/.temp_entry.js
  (function() {
    "use strict";
    const EXPORT_FLAG = "douban_media_export=1";
    const STORAGE_PREFIX = "douban_media_export_state";
    const RATE_LIMIT_MS = 2e3;
    const RETRY_TIMES = 2;
    const REQUEST_TIMEOUT_MS = 2e4;
    const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1e3;
    let lastRequestAt = 0;
    const PANEL_COLLAPSED_KEY = `${STORAGE_PREFIX}:panel-collapsed`;
    const OVERLAY_COLLAPSED_KEY = `${STORAGE_PREFIX}:overlay-collapsed`;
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
    const EXPORT_FORMATS2 = {
      ALL: "all",
      SPREADSHEET: "spreadsheet",
      NOTION: "notion",
      OBSIDIAN: "obsidian",
      JSON: "json",
      XLSX: "xlsx"
    };
    const ACTIVE_OBJECT_URLS = [];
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
      return new URLSearchParams(location.search).get(EXPORT_FLAG) === "1";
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
        mode: params.get("mode") || getListModeFromUrl(),
        format: params.get("format") || EXPORT_FORMATS2.ALL
      };
    }
    function getStorageKey(sourceId, media, mode) {
      return `${STORAGE_PREFIX}:${sourceId}:${media}:${mode}`;
    }
    function loadState(sourceId, media, mode) {
      const raw = localStorage.getItem(getStorageKey(sourceId, media, mode));
      if (!raw) return null;
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.items) || !Array.isArray(parsed.visitedStarts) || !parsed.sourceId || !parsed.media || !parsed.mode) {
          console.error(
            "[\u8C46\u74E3\u76EE\u5F55\u5BFC\u51FA] \u72B6\u6001\u7ED3\u6784\u635F\u574F\uFF1A",
            parsed
          );
          throw new Error("\u5BFC\u51FA\u72B6\u6001\u7ED3\u6784\u635F\u574F\uFF0C\u8BF7\u9009\u62E9\u91CD\u65B0\u5F00\u59CB\u3002");
        }
        return parsed;
      } catch (error) {
        console.error("[\u8C46\u74E3\u76EE\u5F55\u5BFC\u51FA] \u8BFB\u53D6\u72B6\u6001\u5931\u8D25\uFF1A", error);
        return null;
      }
    }
    function saveState(sourceId, media, mode, state) {
      try {
        const serialized = JSON.stringify(state);
        localStorage.setItem(
          getStorageKey(sourceId, media, mode),
          serialized
        );
      } catch (error) {
        console.error(
          "[\u8C46\u74E3\u76EE\u5F55\u5BFC\u51FA] \u4FDD\u5B58\u72B6\u6001\u5931\u8D25\uFF1A",
          error
        );
        if (error.name === "QuotaExceededError" || /quota|storage.*full/i.test(
          String(error?.message || error)
        )) {
          alert(
            "\u672C\u5730\u5B58\u50A8\u7A7A\u95F4\u4E0D\u8DB3\uFF0C\u65E0\u6CD5\u4FDD\u5B58\u5BFC\u51FA\u8FDB\u5EA6\u3002\n\u8BF7\u6E05\u7406\u6D4F\u89C8\u5668\u5B58\u50A8\u540E\u91CD\u8BD5\u3002"
          );
        } else {
          alert(
            "\u4FDD\u5B58\u5BFC\u51FA\u8FDB\u5EA6\u5931\u8D25\uFF1A" + String(error?.message || error) + "\n\u8BF7\u5237\u65B0\u9875\u9762\u540E\u91CD\u8BD5\u3002"
          );
        }
        throw error;
      }
    }
    function clearState(sourceId, media, mode) {
      try {
        localStorage.removeItem(getStorageKey(sourceId, media, mode));
      } catch (error) {
        console.error(
          "[\u8C46\u74E3\u76EE\u5F55\u5BFC\u51FA] \u6E05\u9664\u72B6\u6001\u5931\u8D25\uFF1A",
          error
        );
      }
    }
    function createNewState(sourceId, media, mode) {
      return {
        runId: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
        sourceId,
        media,
        mode,
        createdAt: (/* @__PURE__ */ new Date()).toISOString(),
        items: [],
        visitedStarts: []
      };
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
      if (el) el.textContent = message;
    }
    function setOverlayActions(html) {
      const overlay = ensureOverlay();
      const el = qs("#douban-media-export-actions", overlay);
      if (el) el.innerHTML = html;
    }
    function buildPeopleExportLink(media, people, mode, format) {
      const host = MEDIA[media].host;
      const url = new URL(`https://${host}/people/${people}/${mode}`);
      url.searchParams.set("start", "0");
      url.searchParams.set("sort", "time");
      url.searchParams.set("rating", "all");
      url.searchParams.set("filter", "all");
      url.searchParams.set("mode", "list");
      url.searchParams.set(EXPORT_FLAG, "1");
      url.searchParams.set("source_id", people);
      url.searchParams.set("media", media);
      url.searchParams.set("mode", mode);
      url.searchParams.set("format", format);
      return url.toString();
    }
    function buildDoulistExportLink(format) {
      const doulistId = getDoulistIdFromUrl();
      const url = new URL(`https://www.douban.com/doulist/${doulistId}/`);
      url.searchParams.set("start", "0");
      url.searchParams.set(EXPORT_FLAG, "1");
      url.searchParams.set("source_id", `doulist-${doulistId}`);
      url.searchParams.set("media", "mixed");
      url.searchParams.set("mode", "doulist");
      url.searchParams.set("format", format);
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
        <option value="all" selected>\u5168\u90E8\u5BFC\u51FA\uFF08\u8868\u683C CSV + Notion CSV + Obsidian Markdown + JSON\uFF09</option>
        <option value="spreadsheet">\u53EA\u5BFC\u51FA\u901A\u7528\u8868\u683C CSV</option>
        <option value="notion">\u53EA\u5BFC\u51FA Notion CSV</option>
        <option value="obsidian">\u53EA\u5BFC\u51FA Obsidian Markdown</option>
        <option value="json">\u53EA\u5BFC\u51FA\u539F\u59CB JSON</option>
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
          const format = select?.value || EXPORT_FORMATS2.ALL;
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
        const format = select?.value || EXPORT_FORMATS2.ALL;
        const people2 = getPeopleIdFromUrl();
        const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people2)}/notes`);
        url.searchParams.set("start", "0");
        url.searchParams.set("mode", "note");
        url.searchParams.set(EXPORT_FLAG, "1");
        url.searchParams.set("source_id", people2);
        url.searchParams.set("media", "note");
        url.searchParams.set("format", format);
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
        <option value="all" selected>\u5168\u90E8\u5BFC\u51FA\uFF08\u8868\u683C CSV + Notion CSV + Obsidian Markdown + JSON\uFF09</option>
        <option value="spreadsheet">\u53EA\u5BFC\u51FA\u901A\u7528\u8868\u683C CSV</option>
        <option value="notion">\u53EA\u5BFC\u51FA Notion CSV</option>
        <option value="obsidian">\u53EA\u5BFC\u51FA Obsidian Markdown</option>
        <option value="json">\u53EA\u5BFC\u51FA\u539F\u59CB JSON</option>
      </select>

      <button id="douban-doulist-export-button"
              style="width:100%;border:none;background:#8a5a2b;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u5F53\u524D\u8C46\u5217 / \u4E66\u5355
      </button>
    `;
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-doulist-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS2.ALL;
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
        <option value="all" selected>\u5168\u90E8\u5BFC\u51FA\uFF08\u8868\u683C CSV + Notion CSV + Obsidian Markdown + JSON\uFF09</option>
        <option value="spreadsheet">\u53EA\u5BFC\u51FA\u901A\u7528\u8868\u683C CSV</option>
        <option value="notion">\u53EA\u5BFC\u51FA Notion CSV</option>
        <option value="obsidian">\u53EA\u5BFC\u51FA Obsidian Markdown</option>
        <option value="json">\u53EA\u5BFC\u51FA\u539F\u59CB JSON</option>
      </select>

      <button id="douban-note-export-button"
              style="width:100%;border:none;background:#9b59b6;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        \u5BFC\u51FA\u6211\u7684\u65E5\u8BB0
      </button>
    `;
      const select = qs("#douban-media-export-format", panelBody);
      const button = qs("#douban-note-export-button", panelBody);
      button?.addEventListener("click", () => {
        const format = select?.value || EXPORT_FORMATS2.ALL;
        const url = new URL(location.href);
        url.searchParams.set("start", "0");
        url.searchParams.set("mode", "note");
        url.searchParams.set(EXPORT_FLAG, "1");
        url.searchParams.set("source_id", people);
        url.searchParams.set("media", "note");
        url.searchParams.set("format", format);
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
    function parseCurrentPageItems(selectedMedia, mode) {
      const items = [];
      const seen = /* @__PURE__ */ new Set();
      const anchors = qsa('a[href*="/subject/"]');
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
    const BROWSER_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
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
              "User-Agent": BROWSER_USER_AGENT,
              "Referer": "https://www.douban.com/"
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
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
            "User-Agent": BROWSER_USER_AGENT,
            "Referer": "https://www.douban.com/"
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
    async function fetchWithRetry(url, attempt = 0, retryAfterMs = 0) {
      try {
        await waitRateLimit();
        if (retryAfterMs > 0) {
          await sleep(retryAfterMs);
        }
        return await httpGetText(url);
      } catch (error) {
        const msg = String(error?.message || error || "");
        let nextRetryAfter = 0;
        const retryAfterMatch = msg.match(/retry-after[:=]\s*(\d+)/i);
        if (retryAfterMatch) nextRetryAfter = Number(retryAfterMatch[1]) * 1e3;
        if (attempt < RETRY_TIMES && isRetryableError(error)) {
          const baseBackoff = RATE_LIMIT_MS * Math.pow(2, attempt);
          const backoffMs = Math.max(baseBackoff, nextRetryAfter);
          await sleep(backoffMs);
          return fetchWithRetry(url, attempt + 1, nextRetryAfter);
        }
        throw error;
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
    function parseDoubanRating(raw) {
      const match = String(raw || "").match(
        /(\d+(?:\.\d+)?)/
      );
      if (!match) return null;
      const value = Number(match[1]);
      return Number.isFinite(value) ? value : null;
    }
    function extractBookPublisher(infoMap) {
      return getInfoValue(
        infoMap,
        [
          "\u51FA\u7248\u793E",
          "\u51FA\u7248\u8005",
          "Publisher"
        ]
      ) || DEFAULT_OPTION;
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
        ) || DEFAULT_OPTION;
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
          ["\u4ECB\u8D28"]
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
      let parsed;
      if (item.media === "note") {
        parsed = parseNoteDetail(
          doc,
          item
        );
      } else {
        parsed = parseDetailByMedia(
          item.media,
          item,
          doc
        );
      }
      if (!parsed || typeof parsed !== "object") {
        throw new Error(
          `\u8BE6\u60C5\u9875\u89E3\u6790\u5668\u672A\u8FD4\u56DE\u6709\u6548\u7ED3\u679C\uFF1A${item.media}:${item.subjectId || item.link}`
        );
      }
      if (item.media !== "note" && (!parsed.title || String(parsed.title).trim() === "")) {
        throw new Error(
          `\u8BE6\u60C5\u9875\u6807\u9898\u4E3A\u7A7A\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\uFF1A${item.media}:${item.subjectId || item.link}`
        );
      }
      return {
        ...parsed,
        fetchStatus: "completed",
        fetchError: ""
      };
    }
    async function enrichItemsSequentially(items, onCheckpoint) {
      const enriched = [];
      for (let i = 0; i < items.length; i++) {
        const current = items[i];
        if (current.fetchStatus === "completed") {
          enriched.push(current);
          continue;
        }
        setOverlayStatus(
          `\u6B63\u5728\u6293\u53D6\u8BE6\u60C5\u9875...
\u5206\u7C7B\uFF1A${current.media}
\u5F53\u524D\u9875\u8FDB\u5EA6\uFF1A${i + 1}/${items.length}
\u6807\u9898\uFF1A${current.title || current.subjectId}`
        );
        let detailItem;
        try {
          detailItem = await enrichItem(current);
          detailItem.fetchStatus = "completed";
          detailItem.fetchError = "";
        } catch (error) {
          detailItem = {
            ...current,
            fetchStatus: "failed",
            fetchError: String(
              error?.message || error || "unknown error"
            ),
            fetchAttempts: (current.fetchAttempts || 0) + 1
          };
        }
        enriched.push(
          detailItem
        );
        if (onCheckpoint) {
          await onCheckpoint(enriched);
        }
        await sleep(
          RATE_LIMIT_MS
        );
      }
      return enriched;
    }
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
      nextUrl.searchParams.set(
        EXPORT_FLAG,
        "1"
      );
      nextUrl.searchParams.set(
        "run_id",
        runId
      );
      nextUrl.searchParams.set(
        "source_id",
        sourceId
      );
      nextUrl.searchParams.set(
        "media",
        media
      );
      nextUrl.searchParams.set(
        "mode",
        mode
      );
      nextUrl.searchParams.set(
        "format",
        format
      );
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
    function mergeItemsIntoState(state, newItems) {
      const existingKeys = new Set(
        state.items.map(
          (item) => `${item.media}:${item.subjectId}`
        )
      );
      newItems.forEach(
        (item) => {
          const key = `${item.media}:${item.subjectId}`;
          if (!existingKeys.has(key)) {
            state.items.push(item);
            existingKeys.add(key);
          }
        }
      );
    }
    const FORMULA_PREFIXES2 = ["=", "+", "-", "@"];
    function startsWithFormulaTrigger2(value) {
      const trimmed = String(value ?? "").trimStart();
      return FORMULA_PREFIXES2.some((prefix) => trimmed.startsWith(prefix));
    }
    function escapeCsvValue2(value) {
      const normalized = String(value ?? "").replaceAll(
        "\r\n",
        "\n"
      ).replaceAll(
        "\r",
        "\n"
      );
      let escaped = normalized.replaceAll(
        '"',
        '""'
      );
      if (startsWithFormulaTrigger2(escaped)) {
        escaped = `	${escaped}`;
      }
      const shouldQuote = escaped.includes(",") || escaped.includes('"') || escaped.includes("\n");
      return shouldQuote ? `"${escaped}"` : escaped;
    }
    function createCsvText2(rows, headers) {
      const buffer = [];
      buffer.push(
        // BOM 放在文件最开头，不与表头拼接。Excel 需要 BOM 识别 UTF-8 中文；
        // Notion 会自动剥离 BOM，不会把 BOM 计入首个表头。
        "\uFEFF" + headers.map(
          (h) => escapeCsvValue2(
            h.label
          )
        ).join(",")
      );
      rows.forEach(
        (row) => {
          buffer.push(
            headers.map(
              (h) => escapeCsvValue2(
                row[h.key] ?? ""
              )
            ).join(",")
          );
        }
      );
      return buffer.join(
        "\r\n"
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
    function normalizeSortText2(value) {
      return normalizeText(value).toLowerCase();
    }
    function normalizeSortYear2(value) {
      const year = Number(
        (String(value || "").match(/\d{4}/) || ["0"])[0]
      );
      return Number.isFinite(year) ? year : 0;
    }
    function sortItemsForArchive2(items) {
      return [...items].sort((a, b) => {
        const mediaCompare = normalizeSortText2(
          a.media
        ).localeCompare(
          normalizeSortText2(
            b.media
          ),
          "zh"
        );
        if (mediaCompare !== 0) {
          return mediaCompare;
        }
        const creatorCompare = normalizeSortText2(
          a.creators
        ).localeCompare(
          normalizeSortText2(
            b.creators
          ),
          "zh"
        );
        if (creatorCompare !== 0) {
          return creatorCompare;
        }
        const countryCompare = normalizeSortText2(
          a.countryOrRegion
        ).localeCompare(
          normalizeSortText2(
            b.countryOrRegion
          ),
          "zh"
        );
        if (countryCompare !== 0) {
          return countryCompare;
        }
        const yearCompare = normalizeSortYear2(
          a.year
        ) - normalizeSortYear2(
          b.year
        );
        if (yearCompare !== 0) {
          return yearCompare;
        }
        return normalizeSortText2(
          a.title
        ).localeCompare(
          normalizeSortText2(
            b.title
          ),
          "zh"
        );
      });
    }
    function buildSpreadsheetRows2(items) {
      return items.map((item) => {
        const row = {};
        FIELD_SCHEMA2.forEach((f) => {
          const value = item[f.id] !== void 0 && item[f.id] !== null ? item[f.id] : "";
          row[f.spreadsheetKey] = value;
        });
        return row;
      });
    }
    function buildObsidianMd2(items) {
      const escapeMd = (text) => String(text || "").replace(/[`*_~\[\]()#+\-!{}>.<]/g, "\\$&");
      const escapeYaml = (text) => {
        const str = String(text || "");
        if (/[\n\r:"#{}[\],&*!|>'%@`]/.test(str)) {
          return `"` + str.replace(/"/g, '""') + `"`;
        }
        return str;
      };
      const serializeArray = (arr) => {
        if (!Array.isArray(arr)) return "";
        return arr.map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object") {
            return item.url || item.text || JSON.stringify(item);
          }
          return String(item);
        }).join("\uFF1B");
      };
      const now = (/* @__PURE__ */ new Date()).toISOString();
      const noteItems = items.filter((item) => item.mediaType === "note");
      const otherItems = items.filter((item) => item.mediaType !== "note");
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
          lines.push(`\u7C7B\u578B\uFF1A${item.mediaType || item.media || ""}`);
          lines.push(`\u6807\u8BB0\u72B6\u6001\uFF1A${item.status || ""}`);
          lines.push(`\u521B\u4F5C\u8005\uFF1A${item.creators || item.author || ""}`);
          if (item.author) lines.push(`\u4F5C\u8005\uFF1A${item.author}`);
          if (item.countryOrRegion) lines.push(`\u56FD\u5BB6/\u5730\u533A\uFF1A${item.countryOrRegion}`);
          if (item.doubanRating) lines.push(`\u8C46\u74E3\u8BC4\u5206\uFF1A${item.doubanRating}`);
          if (item.myRating) lines.push(`\u6211\u7684\u8BC4\u5206\uFF1A${item.myRating}`);
          if (item.markedAt) lines.push(`\u6807\u8BB0\u65E5\u671F\uFF1A${item.markedAt}`);
          if (item.dateText) lines.push(`\u53D1\u884C/\u51FA\u7248\u65E5\uFF1A${item.dateText}`);
          if (item.year) lines.push(`\u5E74\u4EFD\uFF1A${item.year}`);
          if (item.publisherOrStudio) lines.push(`\u51FA\u7248\u793E/\u5382\u724C\uFF1A${item.publisherOrStudio}`);
          if (item.identifier) lines.push(`ISBN/\u6761\u5F62\u7801\uFF1A${item.identifier}`);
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
            lines.push(JSON.stringify(item.rawInfo, null, 2).replace(/[`*_~\[\]()#+\-!{}>.<]/g, "\\$&"));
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
        const base = String(item.title || `\u65E5\u8BB0-${item.subjectId || index + 1}`).replace(/[\\\/:*?\"<>|]/g, "-").replace(/\s+/g, " ").trim().slice(0, 60) || `\u65E5\u8BB0-${item.subjectId || index + 1}`;
        const idSuffix = item.subjectId ? `-${item.subjectId}` : "";
        const fileName = `${base}${idSuffix}.md`;
        const lines = [];
        lines.push("---");
        lines.push(`title: ${escapeYaml(item.title || "")}`);
        lines.push(`media_type: ${escapeYaml(item.mediaType || "")}`);
        lines.push(`douban_id: ${escapeYaml(String(item.subjectId || ""))}`);
        lines.push(`douban_url: ${escapeYaml(item.link || "")}`);
        lines.push(`published_at: ${escapeYaml(item.publishedAt || "")}`);
        lines.push(`author: ${escapeYaml(item.author || "")}`);
        lines.push(`tags: [${(item.tags || []).map((t) => escapeYaml(t)).join(", ")}]`);
        lines.push(`export_source: douban-books-movies-music-exporter`);
        lines.push(`export_time: ${now}`);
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
          lines.push("## \u5173\u7CFB\u6761\u76EE");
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
    function buildNotionRows2(items) {
      return items.map((item) => {
        const row = {};
        FIELD_SCHEMA2.forEach((f) => {
          const value = item[f.id] !== void 0 && item[f.id] !== null ? item[f.id] : "";
          row[f.notionKey] = value;
        });
        return row;
      });
    }
    const FIELD_SCHEMA2 = [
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
      { id: "fetchStatus", label: "\u6293\u53D6\u72B6\u6001 / Fetch Status", spreadsheetKey: "fetchStatus", notionKey: "Fetch Status" },
      { id: "fetchError", label: "\u6293\u53D6\u9519\u8BEF / Fetch Error", spreadsheetKey: "fetchError", notionKey: "Fetch Error" },
      { id: "publishedAt", label: "\u53D1\u5E03\u65F6\u95F4 / Published At", spreadsheetKey: "publishedAt", notionKey: "Published At" },
      { id: "bodyMarkdown", label: "\u6B63\u6587 Markdown / Body Markdown", spreadsheetKey: "bodyMarkdown", notionKey: "Body Markdown" },
      { id: "bodyText", label: "\u6B63\u6587\u7EAF\u6587\u672C / Body Text", spreadsheetKey: "bodyText", notionKey: "Body Text" },
      { id: "images", label: "\u56FE\u7247\u5217\u8868 / Images", spreadsheetKey: "images", notionKey: "Images" },
      { id: "videos", label: "\u89C6\u9891\u5217\u8868 / Videos", spreadsheetKey: "videos", notionKey: "Videos" },
      { id: "embeddedLinks", label: "\u5D4C\u5165\u94FE\u63A5 / Embedded Links", spreadsheetKey: "embeddedLinks", notionKey: "Embedded Links" },
      { id: "tags", label: "\u6807\u7B7E / Tags", spreadsheetKey: "tags", notionKey: "Tags" }
    ];
    const REQUIRED_FIELD_IDS2 = new Set(
      FIELD_SCHEMA2.filter((f) => f.requiredForNotion).map((f) => f.id)
    );
    function getSpreadsheetHeaders2(selectedFields) {
      return FIELD_SCHEMA2.filter(
        (f) => !selectedFields || selectedFields.has(f.id)
      ).map((f) => ({
        key: f.spreadsheetKey,
        label: f.label
      }));
    }
    function getNotionHeaders2(selectedFields) {
      const effectiveFields = selectedFields || new Set(FIELD_SCHEMA2.map((f) => f.id));
      REQUIRED_FIELD_IDS2.forEach((id) => effectiveFields.add(id));
      return FIELD_SCHEMA2.filter((f) => effectiveFields.has(f.id)).map((f) => ({
        key: f.notionKey,
        label: f.label
      }));
    }
    function validateSelectedFields2(selectedFields) {
      if (!selectedFields || selectedFields.size === 0) {
        return {
          valid: false,
          error: "\u81F3\u5C11\u9700\u8981\u9009\u62E9\u4E00\u4E2A\u5B57\u6BB5\u624D\u80FD\u5BFC\u51FA\u3002\u8BF7\u52FE\u9009\u81F3\u5C11\u4E00\u4E2A\u5B57\u6BB5\u540E\u518D\u8BD5\u3002"
        };
      }
      return { valid: true };
    }
    function createDownloads2(items, selectedMedia, mode, selectedFields, selectedFormats) {
      const validation = validateSelectedFields2(selectedFields);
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
      const sortedItems = sortItemsForArchive2(items);
      const datePart = (/* @__PURE__ */ new Date()).toISOString().split("T")[0].replaceAll("-", "");
      const base = `douban-${selectedMedia}-${mode}-${datePart}`;
      const downloads = {};
      if (selectedFormats.has(EXPORT_FORMATS2.SPREADSHEET) && pureDownloads.spreadsheet) {
        downloads.spreadsheet = {
          fileName: `${base}.csv`,
          url: createBlobUrl(
            pureDownloads.spreadsheet.content,
            "text/csv;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS2.NOTION) && pureDownloads.notion) {
        downloads.notion = {
          fileName: `${base}.notion.csv`,
          url: createBlobUrl(
            pureDownloads.notion.content,
            "text/csv;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS2.OBSIDIAN) && pureDownloads.obsidian) {
        downloads.obsidian = {
          files: pureDownloads.obsidian.files.map((f) => ({
            fileName: f.fileName,
            url: createBlobUrl(f.content, "text/markdown;charset=utf-8;")
          }))
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS2.JSON) && pureDownloads.json) {
        downloads.json = {
          fileName: `${base}.json`,
          url: createBlobUrl(
            pureDownloads.json.content,
            "application/json;charset=utf-8;"
          )
        };
      }
      if (selectedFormats.has(EXPORT_FORMATS2.XLSX) && pureDownloads.xlsx) {
        downloads.xlsx = {
          fileName: `${base}.xlsx`,
          url: createBlobUrl(
            pureDownloads.xlsx.content,
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8;"
          )
        };
      }
      return downloads;
    }
    function collectFieldOptions() {
      return FIELD_SCHEMA2.map((f) => ({
        key: f.id,
        label: f.label,
        required: f.requiredForNotion
      }));
    }
    function promptFieldSelection() {
      return new Promise((resolve) => {
        const options = collectFieldOptions();
        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:2147483647;";
        const modal = document.createElement("div");
        modal.style.cssText = "background:#fff;border-radius:8px;padding:20px;max-width:600px;max-height:80vh;overflow:auto;box-shadow:0 4px 20px rgba(0,0,0,0.3);font-family:sans-serif;";
        const title = document.createElement("h3");
        title.textContent = "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u5B57\u6BB5";
        title.style.cssText = "margin:0 0 12px 0;font-size:16px;color:#333;";
        modal.appendChild(title);
        const hint = document.createElement("p");
        hint.textContent = '\u53D6\u6D88\u52FE\u9009\u4E0D\u9700\u8981\u7684\u5B57\u6BB5\uFF0C\u53EF\u8BA9\u5BFC\u51FA\u7684 CSV \u66F4\u7B80\u6D01\u3002\u5E26 "\u5FC5\u9700" \u6807\u8BB0\u7684\u5B57\u6BB5\uFF08\u5982\u6807\u9898/Name\uFF09\u4E0D\u53EF\u53D6\u6D88\uFF0C\u5426\u5219 Notion \u5BFC\u5165\u4F1A\u7F3A\u5C11\u5173\u952E\u5217\u3002';
        hint.style.cssText = "margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;";
        modal.appendChild(hint);
        const list = document.createElement("div");
        list.style.cssText = "display:flex;flex-direction:column;gap:6px;max-height:40vh;overflow:auto;";
        modal.appendChild(list);
        const checkboxes = [];
        options.forEach((opt) => {
          const label = document.createElement("label");
          label.style.cssText = "display:flex;align-items:center;gap:8px;font-size:13px;cursor:pointer;";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = true;
          cb.value = opt.key;
          cb.style.cssText = "margin:0;";
          if (opt.required) {
            cb.disabled = true;
            cb.title = "\u5FC5\u9700\u5B57\u6BB5\uFF0C\u4E0D\u53EF\u53D6\u6D88";
          }
          const span = document.createElement("span");
          span.textContent = opt.label;
          span.title = opt.key;
          if (opt.required) {
            span.textContent += " (\u5FC5\u9700)";
            span.style.cssText = "color:#d97706;font-weight:600;";
          }
          label.appendChild(cb);
          label.appendChild(span);
          list.appendChild(label);
          checkboxes.push(cb);
        });
        const btns = document.createElement("div");
        btns.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:16px;";
        const cancelBtn = document.createElement("button");
        cancelBtn.textContent = "\u53D6\u6D88\u5BFC\u51FA";
        cancelBtn.style.cssText = "padding:6px 14px;font-size:13px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;";
        const okBtn = document.createElement("button");
        okBtn.textContent = "\u786E\u8BA4\u5BFC\u51FA";
        okBtn.style.cssText = "padding:6px 14px;font-size:13px;border:none;border-radius:4px;background:#111;color:#fff;cursor:pointer;";
        btns.appendChild(cancelBtn);
        btns.appendChild(okBtn);
        modal.appendChild(btns);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        const cleanup = () => {
          document.body.removeChild(overlay);
        };
        cancelBtn.addEventListener("click", () => {
          cleanup();
          resolve(null);
        });
        okBtn.addEventListener("click", () => {
          const selected = new Set(
            checkboxes.filter((cb) => cb.checked).map((cb) => cb.value)
          );
          cleanup();
          resolve(selected);
        });
        overlay.addEventListener("click", (e) => {
          if (e.target === overlay) {
            cleanup();
            resolve(null);
          }
        });
      });
    }
    function promptFormatSelection(defaultFormat) {
      return new Promise((resolve) => {
        const formatOptions = [
          { value: EXPORT_FORMATS2.SPREADSHEET, label: "\u901A\u7528\u8868\u683C CSV" },
          { value: EXPORT_FORMATS2.NOTION, label: "Notion CSV" },
          { value: EXPORT_FORMATS2.OBSIDIAN, label: "Obsidian Markdown" },
          { value: EXPORT_FORMATS2.JSON, label: "\u539F\u59CB JSON \u5907\u4EFD" },
          { value: EXPORT_FORMATS2.XLSX, label: "Excel XLSX" }
        ];
        const defaultSet = new Set(
          defaultFormat === EXPORT_FORMATS2.ALL ? formatOptions.map((o) => o.value) : [defaultFormat]
        );
        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:2147483647;";
        const modal = document.createElement("div");
        modal.style.cssText = "background:#fff;border-radius:8px;padding:20px;max-width:520px;box-shadow:0 4px 20px rgba(0,0,0,0.3);font-family:sans-serif;";
        const title = document.createElement("h3");
        title.textContent = "\u9009\u62E9\u8981\u5BFC\u51FA\u7684\u6587\u4EF6\u683C\u5F0F";
        title.style.cssText = "margin:0 0 12px 0;font-size:16px;color:#333;";
        modal.appendChild(title);
        const hint = document.createElement("p");
        hint.textContent = "\u53EF\u52FE\u9009\u4E00\u4E2A\u6216\u591A\u4E2A\u683C\u5F0F\uFF0C\u5BFC\u51FA\u65F6\u4F1A\u6309\u987A\u5E8F\u4E0B\u8F7D\u9009\u4E2D\u7684\u6587\u4EF6\u3002";
        hint.style.cssText = "margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;";
        modal.appendChild(hint);
        const list = document.createElement("div");
        list.style.cssText = "display:flex;flex-direction:column;gap:8px;";
        modal.appendChild(list);
        const checkboxes = [];
        formatOptions.forEach((opt) => {
          const label = document.createElement("label");
          label.style.cssText = "display:flex;align-items:center;gap:10px;font-size:14px;cursor:pointer;padding:6px 8px;border:1px solid #eee;border-radius:6px;transition:background .15s,border-color .15s;";
          const cb = document.createElement("input");
          cb.type = "checkbox";
          cb.checked = defaultSet.has(opt.value);
          cb.value = opt.value;
          cb.style.cssText = "margin:0;width:16px;height:16px;";
          const span = document.createElement("span");
          span.textContent = opt.label;
          label.appendChild(cb);
          label.appendChild(span);
          list.appendChild(label);
          checkboxes.push(cb);
        });
        const btns = document.createElement("div");
        btns.style.cssText = "display:flex;justify-content:flex-end;gap:10px;margin-top:16px;";
        const cancelBtn = document.createElement("button");
        cancelBtn.textContent = "\u53D6\u6D88\u5BFC\u51FA";
        cancelBtn.style.cssText = "padding:6px 14px;font-size:13px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;";
        const okBtn = document.createElement("button");
        okBtn.textContent = "\u786E\u8BA4\u5BFC\u51FA";
        okBtn.style.cssText = "padding:6px 14px;font-size:13px;border:none;border-radius:4px;background:#111;color:#fff;cursor:pointer;";
        btns.appendChild(cancelBtn);
        btns.appendChild(okBtn);
        modal.appendChild(btns);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        const cleanup = () => {
          document.body.removeChild(overlay);
        };
        cancelBtn.addEventListener("click", () => {
          cleanup();
          resolve(null);
        });
        okBtn.addEventListener("click", () => {
          const selected = new Set(
            checkboxes.filter((cb) => cb.checked).map((cb) => cb.value)
          );
          cleanup();
          resolve(selected.size > 0 ? selected : null);
        });
        overlay.addEventListener("click", (e) => {
          if (e.target === overlay) {
            cleanup();
            resolve(null);
          }
        });
      });
    }
    function promptResumeOrRestart(state) {
      return new Promise((resolve) => {
        const completedCount = state.items.filter(
          (item) => item.fetchStatus === "completed"
        ).length;
        const failedCount = state.items.filter(
          (item) => item.fetchStatus === "failed"
        ).length;
        const totalCount = state.items.length;
        const overlay = document.createElement("div");
        overlay.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:2147483647;";
        const modal = document.createElement("div");
        modal.style.cssText = "background:#fff;border-radius:8px;padding:24px;max-width:520px;box-shadow:0 4px 20px rgba(0,0,0,0.3);font-family:sans-serif;";
        const title = document.createElement("h3");
        title.textContent = "\u68C0\u6D4B\u5230\u5DF2\u6709\u672A\u5B8C\u6210\u7684\u5BFC\u51FA\u4EFB\u52A1";
        title.style.cssText = "margin:0 0 16px 0;font-size:18px;color:#333;";
        modal.appendChild(title);
        const info = document.createElement("p");
        info.textContent = `\u5DF2\u6709 ${totalCount} \u6761\u6761\u76EE\uFF08\u5DF2\u5B8C\u6210 ${completedCount}\uFF0C\u5931\u8D25 ${failedCount}\uFF09\u3002
\u9009\u62E9\u201C\u6062\u590D\u201D\u5C06\u7EE7\u7EED\u4ECE\u4E0A\u6B21\u4E2D\u65AD\u5904\u6293\u53D6\uFF1B
\u9009\u62E9\u201C\u91CD\u65B0\u5F00\u59CB\u201D\u5C06\u6E05\u9664\u65E7\u8FDB\u5EA6\u5E76\u91CD\u65B0\u6293\u53D6\u3002`;
        info.style.cssText = "margin:0 0 20px 0;font-size:14px;color:#555;white-space:pre-line;";
        modal.appendChild(info);
        const btns = document.createElement("div");
        btns.style.cssText = "display:flex;justify:flex-end;gap:12px;";
        const restartBtn = document.createElement("button");
        restartBtn.textContent = "\u91CD\u65B0\u5F00\u59CB";
        restartBtn.style.cssText = "padding:8px 20px;font-size:14px;border:1px solid #ccc;border-radius:4px;background:#fff;cursor:pointer;";
        const resumeBtn = document.createElement("button");
        resumeBtn.textContent = "\u6062\u590D\u5BFC\u51FA";
        resumeBtn.style.cssText = "padding:8px 20px;font-size:14px;border:none;border-radius:4px;background:#111;color:#fff;cursor:pointer;";
        btns.appendChild(restartBtn);
        btns.appendChild(resumeBtn);
        modal.appendChild(btns);
        overlay.appendChild(modal);
        document.body.appendChild(overlay);
        const cleanup = () => {
          document.body.removeChild(overlay);
        };
        restartBtn.addEventListener("click", () => {
          cleanup();
          resolve("restart");
        });
        resumeBtn.addEventListener("click", () => {
          cleanup();
          resolve("resume");
        });
        overlay.addEventListener("click", (e) => {
          if (e.target === overlay) {
            cleanup();
            resolve("resume");
          }
        });
      });
    }
    async function exportAll(sourceId, selectedMedia, mode, state, format) {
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
      const selectedFields = await promptFieldSelection();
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
        EXPORT_FORMATS2.SPREADSHEET,
        EXPORT_FORMATS2.NOTION,
        EXPORT_FORMATS2.OBSIDIAN,
        EXPORT_FORMATS2.XLSX,
        EXPORT_FORMATS2.JSON
      ];
      for (const fmt of downloadOrder) {
        if (!selectedFormats.has(fmt)) continue;
        if (fmt === EXPORT_FORMATS2.SPREADSHEET) {
          triggerDownload(
            downloads.spreadsheet.url,
            downloads.spreadsheet.fileName
          );
          await sleep(1200);
        } else if (fmt === EXPORT_FORMATS2.NOTION) {
          triggerDownload(
            downloads.notion.url,
            downloads.notion.fileName
          );
          await sleep(1200);
        } else if (fmt === EXPORT_FORMATS2.OBSIDIAN) {
          const obsidianFiles = downloads.obsidian.files || [];
          for (const file of obsidianFiles) {
            triggerDownload(file.url, file.fileName);
            await sleep(800);
          }
        } else if (fmt === EXPORT_FORMATS2.XLSX) {
          triggerDownload(
            downloads.xlsx.url,
            downloads.xlsx.fileName
          );
          await sleep(1200);
        } else if (fmt === EXPORT_FORMATS2.JSON) {
          triggerDownload(
            downloads.json.url,
            downloads.json.fileName
          );
        }
      }
      setOverlayStatus(
        `\u5BFC\u51FA\u5B8C\u6210\u3002
\u6765\u6E90\uFF1A${sourceId}
\u7C7B\u578B\uFF1A${selectedMedia}
\u72B6\u6001\uFF1A${mode}
\u539F\u59CB\u6761\u76EE\u6570\uFF1A${items.length}
`
      );
      const obsidianLinks = (downloads.obsidian.files || []).map(
        (f) => `<a href="${f.url}" download="${f.fileName}" style="display:inline-block;background:#4a3728;color:#fff;text-decoration:none;padding:6px 10px;border-radius:6px;text-align:center;font-size:12px;margin:4px;">\u91CD\u65B0\u4E0B\u8F7D\uFF1A${f.fileName}</a>`
      ).join("") || `<a href="${downloads.obsidian.url}" download="${downloads.obsidian.fileName}" style="display:inline-block;background:#4a3728;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">\u91CD\u65B0\u4E0B\u8F7D Obsidian Markdown</a>`;
      setOverlayActions(`
      <div style="display:flex;flex-direction:column;gap:8px;">
        <a href="${downloads.notion.url}"
           download="${downloads.notion.fileName}"
           style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          \u91CD\u65B0\u4E0B\u8F7D Notion CSV
        </a>

        <a href="${downloads.spreadsheet.url}"
           download="${downloads.spreadsheet.fileName}"
           style="display:inline-block;background:#42bd56;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          \u91CD\u65B0\u4E0B\u8F7D\u901A\u7528 CSV
        </a>

        ${obsidianLinks}

        <a href="${downloads.xlsx.url}"
           download="${downloads.xlsx.fileName}"
           style="display:inline-block;background:#0078d4;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          \u91CD\u65B0\u4E0B\u8F7D Excel XLSX
        </a>

        <a href="${downloads.json.url}"
           download="${downloads.json.fileName}"
           style="display:inline-block;background:#2d8cf0;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          \u91CD\u65B0\u4E0B\u8F7D\u539F\u59CB JSON
        </a>
      </div>
    `);
      clearState(
        sourceId,
        selectedMedia,
        mode
      );
    }
    async function runExport() {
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
      }
      if (noteParseStatus === PARSE_STATUS.BLOCKED) {
        setOverlayStatus(
          "\u9875\u9762\u88AB\u9632\u6B62\u3002\u53EF\u80FD\u9700\u8981\u767B\u5F55\u6216\u9A8C\u8BC1\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002\n\u6765\u6E90\uFF1A${sourceId}\n\u72B6\u6001\uFF1A${mode}"
        );
        alert(
          "\u68C0\u6D4B\u5230\u767B\u5F55/\u9A8C\u8BC1/\u9650\u6D41\u9875\u9762\uFF0C\u5DF2\u505C\u6B62\u81EA\u52A8\u8BBF\u95EE\u3002\u8BF7\u7A0D\u540E\u624B\u52A8\u6062\u590D\u3002"
        );
        return;
      }
      if (noteParseStatus === PARSE_STATUS.STRUCTURE_MISMATCH) {
        setOverlayStatus(
          "\u672A\u8BC6\u522B\u5230\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9002\u914D\u5668\u5931\u6548\u3002\n\u6765\u6E90\uFF1A${sourceId}\n\u72B6\u6001\uFF1A${mode}"
        );
        alert(
          "\u672A\u8BC6\u522B\u5230\u5F53\u524D\u9875\u9762\u7684\u65E5\u8BB0\u5217\u8868\u7EC4\u6784\uFF0C\u53EF\u80FD\u9875\u9762\u7ED3\u6784\u5DF2\u53D8\u66F4\u6216\u9700\u8981\u767B\u5F55\u3002\u5DF2\u505C\u6B62\u5BFC\u51FA\uFF0C\u8BF7\u68C0\u67E5\u9875\u9762\u540E\u91CD\u8BD5\u3002"
        );
        return;
      }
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
          `${item.media}:${item.subjectId}`,
          item
        );
      });
      const reusedItems = [];
      const itemsToFetch = [];
      pageItems.forEach((pageItem) => {
        const key = `${pageItem.media}:${pageItem.subjectId}`;
        const existing = stateItemMap.get(key);
        if (existing && existing.fetchStatus === "completed") {
          reusedItems.push(existing);
        } else {
          itemsToFetch.push(pageItem);
        }
      });
      const newlyEnriched = await enrichItemsSequentially(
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

