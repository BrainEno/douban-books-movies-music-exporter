// Chrome / Edge MV3 扩展 Popup 纯逻辑模块（Issue #32）
// 负责当前标签页豆瓣页面类型识别、版本号格式化、快捷直达清单与浮窗唤醒消息协议。
// 零浏览器全局依赖，便于直接单元测试。

export const EXT_OPEN_PANEL_MESSAGE_TYPE = 'DBX_OPEN_PANEL';

export const POPUP_QUICK_LINKS = Object.freeze([
  Object.freeze({ id: 'mine', label: '我的主页', url: 'https://www.douban.com/mine/', group: 'primary' }),
  Object.freeze({ id: 'book', label: '我的读书', url: 'https://book.douban.com/mine', group: 'core' }),
  Object.freeze({ id: 'movie', label: '我的电影', url: 'https://movie.douban.com/mine', group: 'core' }),
  Object.freeze({ id: 'music', label: '我的音乐', url: 'https://music.douban.com/mine', group: 'core' }),
  Object.freeze({ id: 'note', label: '我的日记', url: 'https://www.douban.com/mine?status=notes', group: 'core' }),
  Object.freeze({ id: 'broadcast', label: '我的广播', url: 'https://www.douban.com/mine?status=statuses', group: 'core' }),
  Object.freeze({ id: 'review', label: '我的长评', url: 'https://www.douban.com/mine?status=reviews', group: 'extended' }),
  Object.freeze({ id: 'game', label: '我的游戏', url: 'https://www.douban.com/mine?status=games', group: 'extended' }),
  Object.freeze({ id: 'drama', label: '我的舞台剧', url: 'https://www.douban.com/mine?status=drama', group: 'extended' }),
]);

/**
 * 格式化扩展版本显示文本，统一带 v 前缀并避免空值或过期硬编码。
 */
export function formatExtensionVersion(rawVersion, fallback = '') {
  const v = String(rawVersion || fallback || '').trim().replace(/^v/i, '');
  return v ? `v${v}` : '本地版';
}

/**
 * 识别当前活动标签页 URL 是否属于豆瓣及具体支持类型。
 * 注意：在 MV3 零额外 `tabs` 权限下，非 host_permissions 页面的 `tab.url` 会为空字符串或 undefined，
 * 本函数将其自然归类为 non-douban，从而在最小权限下实现精准的豆瓣状态感知。
 */
export function classifyDoubanTabUrl(rawUrl) {
  const s = String(rawUrl || '').trim();
  if (!s) {
    return {
      isDouban: false,
      supported: false,
      pageType: 'non-douban',
      badge: '未在豆瓣页面',
      hint: '打开下方任意豆瓣个人页面后，右侧将自动出现导出浮窗。',
      canOpenPanel: false,
    };
  }

  let parsed;
  try {
    parsed = new URL(s);
  } catch (_) {
    return {
      isDouban: false,
      supported: false,
      pageType: 'non-douban',
      badge: '未在豆瓣页面',
      hint: '打开下方任意豆瓣个人页面后，右侧将自动出现导出浮窗。',
      canOpenPanel: false,
    };
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname.toLowerCase();
  const isDouban = host === 'douban.com' || host.endsWith('.douban.com');
  if (!isDouban) {
    return {
      isDouban: false,
      supported: false,
      pageType: 'non-douban',
      badge: '当前不在豆瓣',
      hint: '点击下方快捷入口直达你的豆瓣主页或书影音列表页。',
      canOpenPanel: false,
    };
  }

  if (host === 'book.douban.com' && /\/(people\/[^/]+\/(collect|wish|do)|mine)/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'book',
      badge: '豆瓣读书列表页',
      hint: '已就绪：可点击下方按钮展开页面右侧导出浮窗，备份书单。',
      canOpenPanel: true,
    };
  }

  if (host === 'movie.douban.com' && /\/(people\/[^/]+\/(collect|wish|do)|mine)/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'movie',
      badge: '豆瓣电影列表页',
      hint: '已就绪：可点击下方按钮展开页面右侧导出浮窗，备份观影记录。',
      canOpenPanel: true,
    };
  }

  if (host === 'music.douban.com' && /\/(people\/[^/]+\/(collect|wish|do)|mine)/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'music',
      badge: '豆瓣音乐列表页',
      hint: '已就绪：可点击下方按钮展开页面右侧导出浮窗，备份听歌记录。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/people\/[^/]+\/notes/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'note',
      badge: '豆瓣日记列表页',
      hint: '已就绪：支持导出 Markdown / Word / Notion / 离线画廊。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/people\/[^/]+\/statuses/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'broadcast',
      badge: '豆瓣广播页',
      hint: '已就绪：支持按年份或自定义日期导出个人广播动态。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/people\/[^/]+\/reviews/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'review',
      badge: '豆瓣长评页',
      hint: '已识别长评页面，可通过个人主页高级选项附带导出长评。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/people\/[^/]+\/games/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'game',
      badge: '豆瓣游戏列表页',
      hint: '已识别游戏页面，可通过个人主页高级选项附带导出游戏记录。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/people\/[^/]+\/drama/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'drama',
      badge: '豆瓣舞台剧列表页',
      hint: '已识别舞台剧页面，可通过个人主页高级选项附带导出舞台剧。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && /\/doulist\/\d+/.test(pathname)) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'doulist',
      badge: '豆瓣豆列页',
      hint: '已就绪：可展开右侧浮窗导出当前豆列全部条目。',
      canOpenPanel: true,
    };
  }

  if (host === 'www.douban.com' && (/^\/people\/[^/]+\/?$/.test(pathname) || /^\/mine\/?$/.test(pathname))) {
    return {
      isDouban: true,
      supported: true,
      pageType: 'home',
      badge: '豆瓣个人主页',
      hint: '已就绪：支持一键全量备份（书影音 / 日记 / 广播 / 离线画廊 / 迁移包）。',
      canOpenPanel: true,
    };
  }

  return {
    isDouban: true,
    supported: false,
    pageType: 'douban-other',
    badge: '豆瓣站内页面',
    hint: '当前页面不是个人列表页，请通过下方入口前往个人主页或书影音列表。',
    canOpenPanel: false,
  };
}
