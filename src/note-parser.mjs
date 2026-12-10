// 豆瓣日记导出 - 解析器模块
// 所有函数均不依赖 GM_xmlhttpRequest / localStorage，仅使用标准 DOM API，
// 可在浏览器 Userscript 中直接使用，也可在 Node.js + jsdom 中导入测试。
// 生产代码（script.js）与测试代码必须共同导入此模块，禁止维护两套复制的解析逻辑。

// ============================================================
// 文本规范化
// ============================================================

export function normalizeText(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ============================================================
// DOM 选择器辅助（与浏览器原生 querySelector/querySelectorAll 保持一致）
// ============================================================

export function qs(selector, root = document) {
  return root.querySelector(selector);
}

export function qsa(selector, root = document) {
  return Array.from(root.querySelectorAll(selector));
}

// ============================================================
// DOM 元素转 Markdown
// 保留段落结构和富文本格式，不使用 textContent 压缩，
// 避免丢失段落、图片、链接等结构信息。
// ============================================================

export function elementToMarkdown(el) {
  if (!el) return '';

  const lines = [];

  // 段落级块元素：进入时添加段落分隔，退出时添加换行
  const paraTags = new Set([
    'p',
    'div',
    'h1',
    'h2',
    'h3',
    'h4',
    'h5',
    'h6',
    'blockquote',
    'section',
    'article',
  ]);

  const walk = (node, depth = 0) => {
    if (node.nodeType === Node.TEXT_NODE) {
      lines.push(node.textContent);
      return;
    }

    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.tagName ? node.tagName.toLowerCase() : '';

    const isBlock =
      /^(p|h[1-6]|div|li|blockquote|pre|hr|section|article)$/.test(tag);

    // 进入段落级块元素：如果已有内容，添加段落分隔（双换行）
    if (paraTags.has(tag) && lines.length > 0) {
      const last = lines[lines.length - 1];
      if (last !== '') {
        if (!last.endsWith('\n')) {
          lines.push('\n');
        }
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
        const src =
          node.getAttribute('src') ||
          node.getAttribute('data-src') ||
          node.getAttribute('data-original') ||
          '';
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

    // 退出段落级块元素：添加换行
    if (paraTags.has(tag)) {
      lines.push('\n');
    }
  };

  for (const child of el.childNodes) walk(child);

  return lines.join('').replace(/\n{3,}/g, '\n\n').trim();
}

// ============================================================
// YAML frontmatter 值序列化
// 严格符合 YAML 1.2 规范的字符串序列化，不使用 CSV 风格转义。
// 支持：双引号、单引号、冒号、#、方括号、花括号、换行、回车、
// Unicode 中文/日文、空字符串、null、布尔值、看起来像数字的字符串。
// ============================================================

// YAML 双引号标量转义：\\ \" \n \t \r \x00 \x1b 等
function escapeYamlDoubleQuoted(str) {
  return str
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t')
    .replace(/\0/g, '\\0')
    .replace(/\u001B/g, '\\e');
}

// 未引用标量可以安全出现的字符集（YAML 1.2 平行标量规则简化版）
const UNQUOTED_SAFE_CHARS = /^[A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\u3400-\u4dbf\uac00-\ud7af\s\+\-\.\/_,;><=]*$/;

// 检查字符串是否看起来像 YAML 特殊字面量（需要强制引号）
function isYamlSpecialLiteral(str) {
  return /^(true|false|null|~|\d+(\.\d+)?)$/.test(str) || /^[+-]?\d/.test(str);
}

// 检查字符串是否可以安全地作为未引用 YAML 标量
function canBeUnquoted(str) {
  if (str === '') return false;
  if (isYamlSpecialLiteral(str)) return false;
  // 不能包含换行或回车（未引用标量不能跨行）
  if (/[\n\r]/.test(str)) return false;
  // 不能以特殊字符开头或结尾
  if (/^[:"'{}[\]&*!|>'%@`\s-?]/.test(str)) return false;
  if (/[:\"\'{}[\\]&*!|>'%@`\\s]$/.test(str)) return false;
  // 不能包含冒号后跟空格（YAML 键值分隔符歧义）
  if (/:\s/.test(str)) return false;
  return UNQUOTED_SAFE_CHARS.test(str);
}

// 将任意值序列化为 YAML 标量表示
export function yamlSerializeString(value) {
  if (value === null || value === undefined) return '""';
  const str = String(value);
  if (str === '') return '""';
  if (canBeUnquoted(str)) return str;
  return `"${escapeYamlDoubleQuoted(str)}"`;
}

// 将数组序列化为 YAML 流式序列表示 [item1, item2]
export function yamlSerializeArray(arr) {
  if (!Array.isArray(arr)) return '[]';
  if (arr.length === 0) return '[]';
  return '[' + arr.map((item) => yamlSerializeString(String(item))).join(', ') + ']';
}

// 保留向后兼容的别名（旧 yamlEscape 已废弃，请使用 yamlSerializeString）
export function yamlEscape(value) {
  return yamlSerializeString(value);
}

// ============================================================
// 文件名清理
// 清理非法字符，处理重复标题，使用日记 ID 作为稳定唯一标识
// ============================================================

export function sanitizeFileName(title, subjectId, index) {
  let base;
  let idSuffix = '';

  if (title && title.trim()) {
    base = String(title)
      .replace(/[\\/:*?"<>|]/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    // 使用日记 ID 作为后缀，确保唯一性，避免重名覆盖
    idSuffix = subjectId ? `-${subjectId}` : '';
  } else {
    base = `日记-${subjectId || index + 1}`;
  }

  return `${base}${idSuffix}.md`;
}

// ============================================================
// 解析日记列表页条目
// 基于豆瓣日记页面的常见 DOM 结构：
// - 条目容器：.note-container[id^="note-"]
// - 标题链接：.note-header-container h3 > a（指向 /note/<id>/）
// - 发布时间：.note-header-container .pub-date
// ============================================================

// 返回状态枚举：ok=有条目，empty=列表容器存在但无条目，structure-mismatch=未识别到列表结构，blocked=登录/验证/错误页面
export const PARSE_STATUS = {
  OK: 'ok',
  EMPTY: 'empty',
  STRUCTURE_MISMATCH: 'structure-mismatch',
  BLOCKED: 'blocked',
};

// 检测是否为登录/验证码/拦截页面，使用明确的 DOM 特征而非全页面文本扫描
function isBlockedPage(doc) {
  // 1. 登录表单特征：明确的登录表单元素
  const loginSelectors = [
    'form[action*="/passport/login"]',
    'form[action*="/login"]',
    '#input-email',
    '#input-password',
    '.douban-passport-login',
  ];
  for (const sel of loginSelectors) {
    if (qs(sel, doc)) return true;
  }

  // 2. 验证码特征：验证码图片、验证码输入框、验证码容器
  const captchaSelectors = [
    '#captcha_image',
    '#captcha-image',
    'img[src*="captcha"]',
    '[class*="captcha-image"]',
    '[id*="captcha-image"]',
    'input[name="captcha-solution"]',
    'input[name="captcha-solution"]',
  ];
  for (const sel of captchaSelectors) {
    if (qs(sel, doc)) return true;
  }

  // 3. 明确的访问拒绝/限流页面容器
  const blockedSelectors = [
    '#blocked-reason',
    '#error-container',
    '.rate-limit-page',
    '#rate-limit-page',
    '.blocked-page',
  ];
  for (const sel of blockedSelectors) {
    if (qs(sel, doc)) return true;
  }

  // 4. 页面标题中的明确指示（仅限 title 标签，避免误判正文内容）
  const titleEl = qs('title', doc);
  if (titleEl) {
    const titleText = normalizeText(titleEl.textContent);
    if (/登录|登录豆瓣|captcha|验证码/i.test(titleText)) return true;
  }

  return false;
}

export function parseNoteItems(doc, mode) {
  if (!doc) {
    return { items: [], status: PARSE_STATUS.STRUCTURE_MISMATCH };
  }

  // 检测登录/验证码/拦截页面（使用明确的 DOM 特征）
  if (isBlockedPage(doc)) {
    return { items: [], status: PARSE_STATUS.BLOCKED };
  }

  const items = [];
  const seen = new Set();

  const containers = qsa(
    '.note-container[id^="note-"], .note-item, .note-list-item, article.note, .notes-list .item',
    doc,
  );

  // 未识别到任何日记列表容器：结构失配，不是正常空列表
  if (containers.length === 0) {
    return { items: [], status: PARSE_STATUS.STRUCTURE_MISMATCH };
  }

  // 容器存在但没有可提取的条目：真正的空列表
  let extractedAny = false;

  for (const node of containers) {
    let noteId = '';
    const containerId = node.getAttribute('id') || '';
    const idMatch = containerId.match(/^note-(\d+)$/);
    if (idMatch) {
      noteId = idMatch[1];
    } else {
      const dataId =
        node.getAttribute('data-id') || node.getAttribute('data-note-id') || '';
      if (/^\d+$/.test(dataId)) {
        noteId = dataId;
      }
    }

    let anchor = qs(
      '.note-header-container h3 > a, .note-header h3 > a, h3.title > a',
      node,
    );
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
      qs(
        '.note-header-container .pub-date, .note-date, .pub-date, .date, time',
        node,
      ) || qs('time[datetime]', node);
    if (dateEl) {
      markedAt =
        normalizeText(
          dateEl.getAttribute('datetime') || dateEl.textContent || '',
        );
    }

    let summary = '';
    const introEl =
      qs(
        '.note-summary, .note-abstract, .summary, .abstract, .note-body, .content',
        node,
      );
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
      fetchStatus: 'pending',
      fetchError: '',
    });
  }

  if (items.length > 0) {
    return { items, status: PARSE_STATUS.OK };
  }
  return { items, status: PARSE_STATUS.EMPTY };
}

// ============================================================
// 解析单篇日记详情页
// 生成完整的 Markdown 正文和元数据，独立于 parseDetailByMedia
// ============================================================

export function parseNoteDetail(doc, item) {
  if (!doc) throw new Error('日记详情页文档为空');

  const warnings = [];

  // 标题：尝试多个选择器，避免误取容器整块文本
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

  // 标题缺失：不允许静默导出为成功记录
  if (!title) {
    return {
      ...item,
      title: '',
      publishedAt: '',
      bodyMarkdown: '',
      bodyText: '',
      bodyHtml: '',
      images: [],
      videos: [],
      embeddedLinks: [],
      author: '',
      tags: [],
      mediaType: 'note',
      fetchStatus: 'failed',
      fetchError: '日记详情页标题未找到：DOM 选择器失效或页面结构已变更',
      parseWarnings: warnings,
    };
  }

  // 发布时间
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

  // 正文容器：尝试多个选择器
  const contentEl =
    qs(
      '#note_full .note, .note-content, .note-body, .content, #link-report, .note-text',
      doc,
    );

  // 区分：合法空正文（容器存在但内容为空） vs DOM 选择器失效（容器不存在）
  let contentContainerFound = false;
  let bodyMarkdown = '';
  let bodyHtml = '';
  const images = [];
  const videos = [];
  const embeddedLinks = [];

  if (contentEl) {
    contentContainerFound = true;
    bodyHtml = contentEl.innerHTML || '';
    bodyMarkdown = elementToMarkdown(contentEl) || '';

    // 收集图片
    const imgEls = qsa('img', contentEl);
    for (const img of imgEls) {
      const src =
        img.getAttribute('src') ||
        img.getAttribute('data-src') ||
        img.getAttribute('data-original') ||
        '';
      if (src) {
        images.push({
          url: src,
          alt: img.getAttribute('alt') || '',
        });
      }
    }

    // 收集视频
    const videoEls = qsa(
      'video, iframe[src*="video"], iframe[src*="youku"], iframe[src*="bilibili"]',
      contentEl,
    );
    for (const v of videoEls) {
      const src = v.getAttribute('src') || v.getAttribute('href') || '';
      if (src) videos.push({ url: src });
    }

    // 收集嵌入链接（书影音卡片等）
    const embedEls = qsa(
      'a[href*="/subject/"], a[href*="/note/"]',
      contentEl,
    );
    for (const e of embedEls) {
      const href = e.getAttribute('href') || '';
      const text = normalizeText(e.textContent);
      if (href && text) {
        embeddedLinks.push({ url: href, text });
      }
    }
  }

  // 正文容器不存在：页面结构不匹配，不能标记为 completed
  if (!contentContainerFound) {
    return {
      ...item,
      title,
      publishedAt,
      bodyMarkdown: '',
      bodyText: '',
      bodyHtml: '',
      images: [],
      videos: [],
      embeddedLinks: [],
      author: '',
      tags: [],
      mediaType: 'note',
      fetchStatus: 'failed',
      fetchError: '日记正文容器未找到：DOM 选择器失效、登录页、验证码页或页面结构已变更',
      parseWarnings: warnings,
    };
  }

  // 作者信息
  let author = '';
  const authorEl =
    qs('.note-author a, .author a, .note-info a, [rel="author"]', doc);
  if (authorEl) {
    author = normalizeText(authorEl.textContent);
  }

  // 标签
  let tags = [];
  const tagsEl = qs('.tags, .note-tags, .tag-list', doc);
  if (tagsEl) {
    const tagText = normalizeText(tagsEl.textContent);
    if (tagText) {
      tags = tagText.split(/[\s,，、]+/).filter(Boolean);
    }
  }

  // 生成纯文本版本（便于搜索和 CSV 导出）
  const bodyText = bodyMarkdown
    .replace(/!\[.*?\]\(.*?\)/g, '') // 移除图片引用
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // 移除链接保留文本
    .replace(/#{1,6}\s/g, '') // 移除标题标记
    .replace(/\*\*|__|\*|~~/g, '') // 移除强调标记
    .replace(/^\s*[-*+]\s/mg, '') // 移除列表标记
    .replace(/^\s*\d+\.\s/mg, '') // 移除有序列表标记
    .replace(/^\s*>\s/mg, '') // 移除引用标记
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
    // 容器存在且标题存在 = 合法（空正文也是合法的）
    fetchStatus: 'completed',
    fetchError: '',
    parseWarnings: warnings,
  };
}

// ============================================================
// 检测登录/验证/限流页面
// ============================================================

export function isBlockedResponse(doc) {
  if (!doc) return true;

  const title = normalizeText(
    qs('title', doc)?.textContent || qs('h1', doc)?.textContent || '',
  );
  const gate =
    qs(
      'input[name="captcha-solution"], input[name="captcha"], #captcha_image, form[action*="/passport/login"], .account-form',
      doc,
    ) ||
    /^(?:安全验证|登录豆瓣|豆瓣登录|异常请求|访问过于频繁)|检测到有异常请求|机器人验证|访问受限/.test(
      title,
    );
  return Boolean(gate);
}
