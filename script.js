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

(function () {
  'use strict';

  const EXPORT_FLAG = 'douban_media_export=1';
  const STORAGE_PREFIX = 'douban_media_export_state';
  const RATE_LIMIT_MS = 2000;
  const RETRY_TIMES = 2;
  const REQUEST_TIMEOUT_MS = 20000;
  const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1000;

  // 请求频率控制：记录上次请求时间戳，确保相邻请求间隔不低于 RATE_LIMIT_MS，降低被豆瓣识别为脚本的风险。
  let lastRequestAt = 0;
  const PANEL_COLLAPSED_KEY = `${STORAGE_PREFIX}:panel-collapsed`;
  const OVERLAY_COLLAPSED_KEY = `${STORAGE_PREFIX}:overlay-collapsed`;

  const DEFAULT_OPTION = '不区分';

  const MEDIA = {
    book: {
      key: 'book',
      host: 'book.douban.com',
      collectText: '导出读过的书',
      wishText: '导出想读',
      statusCollect: '读过',
      statusWish: '想读',
      iconColor: '#42bd56',
    },
    movie: {
      key: 'movie',
      host: 'movie.douban.com',
      collectText: '导出看过的片',
      wishText: '导出想看',
      statusCollect: '看过',
      statusWish: '想看',
      iconColor: '#f59f00',
    },
    music: {
      key: 'music',
      host: 'music.douban.com',
      collectText: '导出听过的碟',
      wishText: '导出想听',
      statusCollect: '听过',
      statusWish: '想听',
      iconColor: '#2d8cf0',
    },
    mixed: {
      key: 'mixed',
      host: 'www.douban.com',
      collectText: '导出当前豆列 / 书单',
      wishText: '导出当前豆列 / 书单',
      statusCollect: '豆列',
      statusWish: '豆列',
      iconColor: '#8a5a2b',
    },
    note: {
      key: 'note',
      host: 'www.douban.com',
      collectText: '导出我的日记',
      wishText: '导出我的日记',
      statusCollect: '日记',
      statusWish: '日记',
      iconColor: '#9b59b6',
    },
  };

  const EXPORT_FORMATS = {
    ALL: 'all',
    SPREADSHEET: 'spreadsheet',
    NOTION: 'notion',
    OBSIDIAN: 'obsidian',
    JSON: 'json',
    XLSX: 'xlsx',
  };

  const ACTIVE_OBJECT_URLS = [];

  function qs(selector, root = document) {
    return root.querySelector(selector);
  }

  function qsa(selector, root = document) {
    return Array.from(root.querySelectorAll(selector));
  }

  // 检测文本中是否存在编码异常（如 Unicode 替换字符 \uFFFD、控制字符等）。
  // 不修改原始文本，仅返回检测结果，供上层决定是否标记。
  function detectEncodingIssues(text) {
    const str = String(text || '');
    const hasReplacement = /\uFFFD/.test(str);
    const hasControl = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/.test(str);
    return {
      hasIssues: hasReplacement || hasControl,
      hasReplacementChar: hasReplacement,
      hasControlChar: hasControl,
    };
  }

  // 规范化文本：仅清理控制字符和过多空白，不删除 Unicode 替换字符，
  // 以免掩盖编码问题。替换字符保留在输出中，配合 encodingStatus 标记使用。
  function normalizeText(text) {
    return String(text || '')
      // 清理控制字符（除了常见空白）
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isHomepage() {
    return location.hostname === 'www.douban.com' && /^\/people\/[^/]+\/?$/.test(location.pathname);
  }

  function isMediaListPage() {
    return /^(book|movie|music)\.douban\.com$/.test(location.hostname) &&
      /^\/people\/[^/]+\/(collect|wish)/.test(location.pathname);
  }

  function isDoulistPage() {
    return location.hostname === 'www.douban.com' && /^\/doulist\/\d+\/?/.test(location.pathname);
  }

  function isNoteListPage() {
    return location.hostname === 'www.douban.com' && /^\/people\/[^/]+\/notes\/?/.test(location.pathname);
  }

  function isNotePage() {
    return location.hostname === 'www.douban.com' && /^\/note\/\d+\/?/.test(location.pathname);
  }

  function isSupportedExportPage() {
    return isMediaListPage() || isDoulistPage() || isNoteListPage();
  }

  function isExportMode() {
    return new URLSearchParams(location.search).get(EXPORT_FLAG) === '1';
  }

  function getPeopleIdFromUrl() {
    const match = location.pathname.match(/\/people\/([^/]+)\//);
    return match ? match[1] : '';
  }

  function getDoulistIdFromUrl() {
    const match = location.pathname.match(/\/doulist\/(\d+)\/?/);
    return match ? match[1] : '';
  }

  function getCurrentStart() {
    const params = new URLSearchParams(location.search);
    return Number(params.get('start') || '0');
  }

  function getMediaTypeFromHost() {
    if (location.hostname.startsWith('book.')) return 'book';
    if (location.hostname.startsWith('movie.')) return 'movie';
    if (location.hostname.startsWith('music.')) return 'music';
    if (isNoteListPage() || isNotePage()) return 'note';
    return 'mixed';
  }

  function getListModeFromUrl() {
    if (isDoulistPage()) return 'doulist';
    if (isNoteListPage() || isNotePage()) return 'note';
    return location.pathname.includes('/wish') ? 'wish' : 'collect';
  }

  function getSourceIdFromUrl() {
    if (isDoulistPage()) return `doulist-${getDoulistIdFromUrl()}`;
    return getPeopleIdFromUrl();
  }

  function getExportPayloadFromUrl() {
    const params = new URLSearchParams(location.search);
    return {
      sourceId: params.get('source_id') || getSourceIdFromUrl(),
      media: params.get('media') || getMediaTypeFromHost(),
      mode: params.get('mode') || getListModeFromUrl(),
      format: params.get('format') || EXPORT_FORMATS.ALL,
    };
  }

  function getStorageKey(sourceId, media, mode) {
    return `${STORAGE_PREFIX}:${sourceId}:${media}:${mode}`;
  }

  // 使用 localStorage 而非 sessionStorage，使浏览器刷新、意外关闭后
  // 导出进度仍可恢复（localStorage 会跨会话保留）。
  function loadState(sourceId, media, mode) {
    const raw = localStorage.getItem(getStorageKey(sourceId, media, mode));
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw);
      // 验证状态结构完整性，损坏时明确提示而非静默返回 null
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !Array.isArray(parsed.items) ||
        !Array.isArray(parsed.visitedStarts) ||
        !parsed.sourceId ||
        !parsed.media ||
        !parsed.mode
      ) {
        console.error(
          '[豆瓣目录导出] 状态结构损坏：',
          parsed,
        );
        throw new Error('导出状态结构损坏，请选择重新开始。');
      }
      return parsed;
    } catch (error) {
      console.error('[豆瓣目录导出] 读取状态失败：', error);
      return null;
    }
  }

  function saveState(sourceId, media, mode, state) {
    try {
      const serialized = JSON.stringify(state);
      localStorage.setItem(
        getStorageKey(sourceId, media, mode),
        serialized,
      );
    } catch (error) {
      // 不能静默吞掉保存异常：配额不足、写入失败等都必须明确提示
      console.error(
        '[豆瓣目录导出] 保存状态失败：',
        error,
      );

      if (
        error.name === 'QuotaExceededError' ||
        /quota|storage.*full/i.test(
          String(error?.message || error),
        )
      ) {
        alert(
          '本地存储空间不足，无法保存导出进度。\n' +
            '请清理浏览器存储后重试。',
        );
      } else {
        alert(
          '保存导出进度失败：' +
            String(error?.message || error) +
            '\n请刷新页面后重试。',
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
        '[豆瓣目录导出] 清除状态失败：',
        error,
      );
    }
  }

  function createNewState(sourceId, media, mode) {
    return {
      runId: `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      sourceId,
      media,
      mode,
      createdAt: new Date().toISOString(),
      items: [],
      visitedStarts: [],
    };
  }

  function registerObjectUrl(url) {
    ACTIVE_OBJECT_URLS.push(url);
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
      const index = ACTIVE_OBJECT_URLS.indexOf(url);
      if (index >= 0) ACTIVE_OBJECT_URLS.splice(index, 1);
    }, DOWNLOAD_URL_KEEP_MS);
  }

  window.addEventListener('beforeunload', () => {
    ACTIVE_OBJECT_URLS.forEach((url) => {
      try {
        URL.revokeObjectURL(url);
      } catch (_) {}
    });
    ACTIVE_OBJECT_URLS.length = 0;
  });

  function loadCollapsedState(storageKey, defaultCollapsed = false) {
    try {
      if (typeof GM_getValue === 'function') {
        return Boolean(GM_getValue(storageKey, defaultCollapsed));
      }
      const value = localStorage.getItem(storageKey);
      if (value === null) return defaultCollapsed;
      return value === '1';
    } catch (_) {
      return defaultCollapsed;
    }
  }

  function saveCollapsedState(storageKey, collapsed) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(storageKey, Boolean(collapsed));
        return;
      }
      localStorage.setItem(storageKey, collapsed ? '1' : '0');
    } catch (_) {}
  }

  function setupCollapsibleBox(container, options) {
    const {
      bodySelector,
      toggleSelector,
      storageKey,
      expandedWidth,
      expandedPadding,
      defaultCollapsed = false,
    } = options;

    const body = qs(bodySelector, container);
    const toggle = qs(toggleSelector, container);
    if (!body || !toggle) return;

    const applyState = (collapsed, persist = true) => {
      body.style.display = collapsed ? 'none' : '';
      container.style.width = collapsed ? 'auto' : expandedWidth;
      container.style.padding = collapsed ? '7px 9px' : expandedPadding;
      container.style.boxShadow = collapsed
        ? '0 3px 10px rgba(0,0,0,.12)'
        : container.dataset.expandedShadow;
      toggle.textContent = collapsed ? '展开' : '收起';
      toggle.title = collapsed ? '展开豆瓣导出工具' : '收起豆瓣导出工具';
      toggle.setAttribute('aria-expanded', String(!collapsed));
      container.dataset.collapsed = collapsed ? '1' : '0';
      if (persist) saveCollapsedState(storageKey, collapsed);
    };

    toggle.addEventListener('click', () => {
      applyState(container.dataset.collapsed !== '1');
    });

    applyState(loadCollapsedState(storageKey, defaultCollapsed), false);
  }

  function createFloatingPanel() {
    let panel = document.getElementById('douban-media-export-panel');
    if (panel) return panel;

    panel = document.createElement('div');
    panel.id = 'douban-media-export-panel';
    panel.dataset.expandedShadow = '0 8px 24px rgba(0,0,0,.15)';
    panel.style.cssText = [
      'position:fixed',
      'right:20px',
      'bottom:20px',
      'z-index:999999',
      'background:#fff',
      'border:1px solid #d9d9d9',
      'border-radius:10px',
      `box-shadow:${panel.dataset.expandedShadow}`,
      'padding:12px',
      'width:350px',
      'font-size:13px',
      'line-height:1.5',
      'color:#333',
      'box-sizing:border-box',
      'transition:width .16s ease,padding .16s ease,box-shadow .16s ease',
    ].join(';');

    panel.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div id="douban-media-export-panel-title" style="font-weight:700;white-space:nowrap;">豆瓣书影音目录导出</div>
        <button id="douban-media-export-panel-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          收起
        </button>
      </div>
      <div id="douban-media-export-panel-body" style="margin-top:8px;"></div>
    `;

    document.body.appendChild(panel);
    setupCollapsibleBox(panel, {
      bodySelector: '#douban-media-export-panel-body',
      toggleSelector: '#douban-media-export-panel-toggle',
      storageKey: PANEL_COLLAPSED_KEY,
      expandedWidth: '350px',
      expandedPadding: '12px',
      defaultCollapsed: true,
    });
    return panel;
  }

  function ensureOverlay() {
    let overlay = document.getElementById('douban-media-export-overlay');
    if (overlay) return overlay;

    overlay = document.createElement('div');
    overlay.id = 'douban-media-export-overlay';
    overlay.dataset.expandedShadow = '0 8px 24px rgba(0,0,0,.18)';
    overlay.style.cssText = [
      'position:fixed',
      'right:20px',
      'bottom:20px',
      'z-index:1000000',
      'width:410px',
      'background:#fff',
      'border:1px solid #d9d9d9',
      'border-radius:12px',
      `box-shadow:${overlay.dataset.expandedShadow}`,
      'padding:14px',
      'font-size:13px',
      'line-height:1.6',
      'color:#333',
      'box-sizing:border-box',
      'transition:width .16s ease,padding .16s ease,box-shadow .16s ease',
    ].join(';');

    overlay.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;min-height:24px;">
        <div style="font-weight:700;white-space:nowrap;">豆瓣书影音目录导出</div>
        <button id="douban-media-export-overlay-toggle" type="button"
                style="flex:none;border:1px solid #d9d9d9;background:#f7f7f7;color:#555;padding:2px 7px;border-radius:5px;cursor:pointer;font-size:12px;line-height:1.5;">
          收起
        </button>
      </div>
      <div id="douban-media-export-overlay-body" style="margin-top:8px;">
        <div id="douban-media-export-status" style="white-space:pre-wrap;color:#444;"></div>
        <div id="douban-media-export-actions" style="margin-top:10px;"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    setupCollapsibleBox(overlay, {
      bodySelector: '#douban-media-export-overlay-body',
      toggleSelector: '#douban-media-export-overlay-toggle',
      storageKey: OVERLAY_COLLAPSED_KEY,
      expandedWidth: '410px',
      expandedPadding: '14px',
    });

    return overlay;
  }

  function setOverlayStatus(message) {
    const overlay = ensureOverlay();
    const el = qs('#douban-media-export-status', overlay);
    if (el) el.textContent = message;
  }

  function setOverlayActions(html) {
    const overlay = ensureOverlay();
    const el = qs('#douban-media-export-actions', overlay);
    if (el) el.innerHTML = html;
  }

  function buildPeopleExportLink(media, people, mode, format) {
    const host = MEDIA[media].host;
    const url = new URL(`https://${host}/people/${people}/${mode}`);
    url.searchParams.set('start', '0');
    url.searchParams.set('sort', 'time');
    url.searchParams.set('rating', 'all');
    url.searchParams.set('filter', 'all');
    url.searchParams.set('mode', 'list');
    url.searchParams.set(EXPORT_FLAG, '1');
    url.searchParams.set('source_id', people);
    url.searchParams.set('media', media);
    url.searchParams.set('mode', mode);
    url.searchParams.set('format', format);
    return url.toString();
  }

  function buildDoulistExportLink(format) {
    const doulistId = getDoulistIdFromUrl();
    const url = new URL(`https://www.douban.com/doulist/${doulistId}/`);
    url.searchParams.set('start', '0');
    url.searchParams.set(EXPORT_FLAG, '1');
    url.searchParams.set('source_id', `doulist-${doulistId}`);
    url.searchParams.set('media', 'mixed');
    url.searchParams.set('mode', 'doulist');
    url.searchParams.set('format', format);
    return url.toString();
  }

  function injectHomepageLinks() {
    const people = getPeopleIdFromUrl();
    if (!people) return;

    const panel = createFloatingPanel();
    const panelTitle = qs('#douban-media-export-panel-title', panel);
    const panelBody = qs('#douban-media-export-panel-body', panel);

    if (panelTitle) panelTitle.textContent = '豆瓣书影音目录导出';
    if (!panelBody) return;

    panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        导出书籍、电影、音乐目录。
        <br>Notion 请用 <b>*.notion.csv</b>。
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">导出格式</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        <option value="all" selected>全部导出（表格 CSV + Notion CSV + Obsidian Markdown + JSON）</option>
        <option value="spreadsheet">只导出通用表格 CSV</option>
        <option value="notion">只导出 Notion CSV</option>
        <option value="obsidian">只导出 Obsidian Markdown</option>
        <option value="json">只导出原始 JSON</option>
      </select>

      <div style="display:flex;flex-direction:column;gap:8px;" id="douban-media-export-buttons"></div>
    `;

    const buttonsWrap = qs('#douban-media-export-buttons', panelBody);
    const select = qs('#douban-media-export-format', panelBody);

    [
      ['book', 'collect'],
      ['book', 'wish'],
      ['movie', 'collect'],
      ['movie', 'wish'],
      ['music', 'collect'],
      ['music', 'wish'],
    ].forEach(([media, mode]) => {
      const conf = MEDIA[media];

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.style.cssText = `
        border:none;
        background:${conf.iconColor};
        color:#fff;
        padding:8px 10px;
        border-radius:6px;
        cursor:pointer;
      `;

      btn.textContent =
        mode === 'collect'
          ? conf.collectText
          : conf.wishText;

      btn.addEventListener('click', () => {
        const format = select?.value || EXPORT_FORMATS.ALL;
        location.href = buildPeopleExportLink(
          media,
          people,
          mode,
          format,
        );
      });

      buttonsWrap.appendChild(btn);
    });

    // 日记导出按钮（个人主页入口）
    const noteConf = MEDIA.note;
    const noteBtn = document.createElement('button');
    noteBtn.type = 'button';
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
    noteBtn.addEventListener('click', () => {
      const format = select?.value || EXPORT_FORMATS.ALL;
      const people = getPeopleIdFromUrl();
      const url = new URL(`https://www.douban.com/people/${encodeURIComponent(people)}/notes`);
      url.searchParams.set('start', '0');
      url.searchParams.set('mode', 'note');
      url.searchParams.set(EXPORT_FLAG, '1');
      url.searchParams.set('source_id', people);
      url.searchParams.set('media', 'note');
      url.searchParams.set('format', format);
      location.href = url.toString();
    });
    buttonsWrap.appendChild(noteBtn);
  }

  function injectDoulistLinks() {
    const doulistId = getDoulistIdFromUrl();
    if (!doulistId) return;

    const panel = createFloatingPanel();
    const panelTitle = qs('#douban-media-export-panel-title', panel);
    const panelBody = qs('#douban-media-export-panel-body', panel);

    if (panelTitle) panelTitle.textContent = '豆列 / 书单导出';
    if (!panelBody) return;

    panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        当前豆列 ID：${doulistId}
        <br>会抓取当前豆列里的书/电影/音乐条目。
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">导出格式</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        <option value="all" selected>全部导出（表格 CSV + Notion CSV + Obsidian Markdown + JSON）</option>
        <option value="spreadsheet">只导出通用表格 CSV</option>
        <option value="notion">只导出 Notion CSV</option>
        <option value="obsidian">只导出 Obsidian Markdown</option>
        <option value="json">只导出原始 JSON</option>
      </select>

      <button id="douban-doulist-export-button"
              style="width:100%;border:none;background:#8a5a2b;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        导出当前豆列 / 书单
      </button>
    `;

    const select = qs('#douban-media-export-format', panelBody);
    const button = qs('#douban-doulist-export-button', panelBody);

    button?.addEventListener('click', () => {
      const format = select?.value || EXPORT_FORMATS.ALL;
      location.href = buildDoulistExportLink(format);
    });
  }

  function injectNoteLinks() {
    const people = getPeopleIdFromUrl();
    if (!people) return;

    const panel = createFloatingPanel();
    const panelTitle = qs('#douban-media-export-panel-title', panel);
    const panelBody = qs('#douban-media-export-panel-body', panel);

    if (panelTitle) panelTitle.textContent = '豆瓣日记导出';
    if (!panelBody) return;

    panelBody.innerHTML = `
      <div style="color:#666;margin-bottom:10px;">
        导出你的豆瓣日记。<br>日记内容将以 Markdown / JSON 形式保存。
      </div>

      <label style="display:block;margin-bottom:6px;font-weight:600;">导出格式</label>
      <select id="douban-media-export-format"
              style="width:100%;padding:8px;border:1px solid #ccc;border-radius:6px;margin-bottom:12px;">
        <option value="all" selected>全部导出（表格 CSV + Notion CSV + Obsidian Markdown + JSON）</option>
        <option value="spreadsheet">只导出通用表格 CSV</option>
        <option value="notion">只导出 Notion CSV</option>
        <option value="obsidian">只导出 Obsidian Markdown</option>
        <option value="json">只导出原始 JSON</option>
      </select>

      <button id="douban-note-export-button"
              style="width:100%;border:none;background:#9b59b6;color:#fff;padding:9px 10px;border-radius:6px;cursor:pointer;">
        导出我的日记
      </button>
    `;

    const select = qs('#douban-media-export-format', panelBody);
    const button = qs('#douban-note-export-button', panelBody);

    button?.addEventListener('click', () => {
      const format = select?.value || EXPORT_FORMATS.ALL;
      const url = new URL(location.href);
      url.searchParams.set('start', '0');
      url.searchParams.set('mode', 'note');
      url.searchParams.set(EXPORT_FLAG, '1');
      url.searchParams.set('source_id', people);
      url.searchParams.set('media', 'note');
      url.searchParams.set('format', format);
      location.href = url.toString();
    });
  }

  function buildEmptyItem(media, mode, statusText, overrides = {}) {
    return Object.assign({
      media,
      status: statusText,
      title: '',
      link: '',
      subjectId: '',
      myRating: '',
      markedAt: '',
      comment: '',
      intro: '',
      cover: '',
      doubanRating: '',
      summary: '',
      creators: '',
      author: '',
      countryOrRegion: '',
      dateText: '',
      year: '',
      publisherOrStudio: '',
      publisher: '',
      identifier: '',
      isbn: '',
      price: '',
      priceValue: '',
      genre: '',
      binding: '',
      edition: '',
      rawInfo: {},
      fetchStatus: 'pending',
      fetchError: '',
      mode,
    }, overrides);
  }

  function extractSubjectId(link) {
    const match = String(link || '').match(/subject\/(\d+)/);
    return match ? match[1] : '';
  }

  function detectMediaFromSubjectUrl(link) {
    if (/book\.douban\.com\/subject\//.test(link)) return 'book';
    if (/movie\.douban\.com\/subject\//.test(link)) return 'movie';
    if (/music\.douban\.com\/subject\//.test(link)) return 'music';
    return '';
  }

  function mediaAcceptsLink(selectedMedia, link) {
    const actual = detectMediaFromSubjectUrl(link);
    if (!actual) return false;
    if (selectedMedia === 'mixed') return true;
    return selectedMedia === actual;
  }

  function statusTextForItem(selectedMedia, actualMedia, mode) {
    const media =
      MEDIA[actualMedia] ||
      MEDIA[selectedMedia] ||
      MEDIA.mixed;

    if (mode === 'doulist') return '豆列';

    return mode === 'collect'
      ? media.statusCollect
      : media.statusWish;
  }

  function parseCurrentPageItems(selectedMedia, mode) {
    const items = [];
    const seen = new Set();
    const anchors = qsa('a[href*="/subject/"]');

    anchors.forEach((anchor) => {
      const href = anchor.getAttribute('href');

      if (!href || !/subject\/\d+/.test(href)) return;

      const link = new URL(href, location.href).href;
      const subjectId = extractSubjectId(link);

      if (!subjectId || seen.has(subjectId)) return;
      if (!mediaAcceptsLink(selectedMedia, link)) return;

      const actualMedia = detectMediaFromSubjectUrl(link);
      const title = normalizeText(
        anchor.textContent ||
        anchor.getAttribute('title'),
      );

      if (!title) return;

      let container = anchor;

      while (container && container !== document.body) {
        if (
          container.matches &&
          (
            container.matches('.item') ||
            container.matches('li') ||
            container.matches('.grid-view > div') ||
            container.matches('.article > div') ||
            container.matches('.doulist-item') ||
            container.matches('.subject-item')
          )
        ) {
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
          mode,
        ),
        {
          title,
          link,
          subjectId,
          cover:
            qs('.pic img', node)?.getAttribute('src') ||
            qs('img', node)?.getAttribute('src') ||
            '',
        },
      );

      const dateEl = qs('.date', node);

      if (dateEl) {
        const dateClone = dateEl.cloneNode(true);
        const ratingSpan = qs('span', dateClone);

        if (ratingSpan) {
          const className =
            ratingSpan.getAttribute('class') || '';

          const ratingMatch =
            className.match(/rating(\d)-t/);

          item.myRating =
            ratingMatch ? ratingMatch[1] : '';

          ratingSpan.remove();
        }

        item.markedAt =
          normalizeText(dateClone.textContent)
            .replaceAll('-', '/');
      }

      const commentEl =
        qs('.comment', node) ||
        qs('.doulist-subject-comment', node);

      if (commentEl) {
        item.comment =
          normalizeText(commentEl.textContent);
      }

      const introEl =
        qs('.intro', node) ||
        qs('.abstract', node);

      if (introEl) {
        item.intro =
          normalizeText(introEl.textContent);
      }

      seen.add(subjectId);
      items.push(item);
    });

    return items;
  }

  // 解析日记列表页条目。豆瓣日记页面结构与书影音不同，此函数独立维护，
  // 不影响书影音/豆列导出。若页面结构改版，返回空数组并让 runExport 提示用户。
  // 解析日记列表页条目。基于豆瓣日记页面的常见 DOM 结构：
  // - 条目容器：.note-container[id^="note-"]
  // - 标题链接：.note-header-container h3 > a（指向 /note/<id>/）
  // - 发布时间：.note-header-container .pub-date
  // - 摘要：.note-summary 或 .note-body 片段
  // - 标签：.tags 或 .note-tags
  //
  // 这些选择器基于历史豆瓣日记页面结构，若当前页面结构已变更，
  // 函数会返回空数组并在 runExport 中给出明确错误，不得静默导出空文件。
  function parseNoteItems(mode) {
    const items = [];
    const seen = new Set();

    // 优先使用 .note-container 容器，兼容多种可能的列表结构
    const containers = qsa(
      '.note-container[id^="note-"], .note-item, .note-list-item, article.note, .notes-list .item',
    );

    if (containers.length === 0) {
      // 页面上没有任何日记条目容器，可能是空列表或结构已变更
      return items;
    }

    for (const node of containers) {
      // 从容器 id 或 data-id 提取日记 ID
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

      // 查找标题链接：优先 .note-header-container h3 > a
      let anchor = qs('.note-header-container h3 > a, .note-header h3 > a, h3.title > a', node);
      if (!anchor) {
        // 回退：查找任务指向 /note/<id>/ 的链接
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

      // 标题：从链接文本提取，不误取整块容器文本
      const title =
        normalizeText(anchor.textContent) ||
        normalizeText(anchor.getAttribute('title')) ||
        '';

      if (!title) continue;

      // 发布时间：优先 .note-header-container .pub-date
      let markedAt = '';
      const dateEl =
        qs('.note-header-container .pub-date, .note-date, .pub-date, .date, time', node) ||
        qs('time[datetime]', node);
      if (dateEl) {
        markedAt =
          normalizeText(dateEl.getAttribute('datetime') || dateEl.textContent || '');
      }

      // 摘要/正文预览（列表页可能只显示部分）
      let summary = '';
      const introEl =
        qs('.note-summary, .note-abstract, .summary, .abstract, .note-body, .content', node);
      if (introEl) {
        summary = normalizeText(introEl.textContent);
      }

      // 标签
      let genre = '';
      const tagsEl = qs('.tags, .note-tags, .tag-list', node);
      if (tagsEl) {
        genre = normalizeText(tagsEl.textContent);
      }

      const item = buildEmptyItem(
        'note',
        mode,
        '日记',
        {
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
        },
      );

      items.push(item);
    }

    return items;
  }

  // 解析单篇日记详情页。与 parseDetailByMedia 分离，独立维护。
  // 将 DOM 元素转换为 Markdown，保留段落结构和富文本格式。
  // 不使用 textContent 压缩，避免丢失段落、图片、链接等结构信息。
  function elementToMarkdown(el) {
    if (!el) return '';

    const lines = [];

    const walk = (node, depth = 0) => {
      if (node.nodeType === Node.TEXT_NODE) {
        lines.push(node.textContent);
        return;
      }

      if (node.nodeType !== Node.ELEMENT_NODE) return;

      const tag = node.tagName ? node.tagName.toLowerCase() : '';

      // 块级元素：段落、标题、列表项、引用等前后加空行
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
              // 递归提取链接内部文本，不处理嵌套链接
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

  // 解析单篇日记详情页，生成完整的 Markdown 正文和元数据。
  // 独立于 parseDetailByMedia，不影响书影音/豆列导出。
  function parseNoteDetail(doc, item) {
    if (!doc) throw new Error('日记详情页文档为空');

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
      qs('#note_full .note, .note-content, .note-body, .content, #link-report, .note-text', doc);

    let bodyMarkdown = '';
    let bodyHtml = '';
    const images = [];
    const videos = [];
    const embeddedLinks = [];

    if (contentEl) {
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
      const videoEls = qsa('video, iframe[src*="video"], iframe[src*="youku"], iframe[src*="bilibili"]', contentEl);
      for (const v of videoEls) {
        const src = v.getAttribute('src') || v.getAttribute('href') || '';
        if (src) videos.push({ url: src });
      }

      // 收集嵌入链接（书影音卡片等）
      const embedEls = qsa('a[href*="/subject/"], a[href*="/note/"]', contentEl);
      for (const e of embedEls) {
        const href = e.getAttribute('href') || '';
        const text = normalizeText(e.textContent);
        if (href && text) {
          embeddedLinks.push({ url: href, text });
        }
      }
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
      fetchStatus: 'completed',
      fetchError: '',
    };
  }

  // 反爬虫伪装：使用浏览器-like 的 User-Agent，降低被豆瓣识别为脚本的风险。
  const BROWSER_USER_AGENT =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

  // 检测响应是否为登录/验证/限流页面，若是则暂停并提示，不绕过。
  function isBlockedResponse(doc) {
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

  function httpGetText(url) {
    return new Promise((resolve, reject) => {
      if (typeof GM_xmlhttpRequest === 'function') {
        GM_xmlhttpRequest({
          method: 'GET',
          url,
          timeout: REQUEST_TIMEOUT_MS,
          anonymous: false,
          headers: {
            Accept:
              'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
            'User-Agent': BROWSER_USER_AGENT,
            'Referer': 'https://www.douban.com/',
          },
          // 强制 UTF-8 解码，防止日语等多语言条目出现乱码
          overrideMimeType: 'text/html; charset=utf-8',

          onload(response) {
            if (
              response.status >= 200 &&
              response.status < 400 &&
              response.responseText
            ) {
              resolve(response.responseText);
            } else {
              const retryAfter =
                response.responseHeaders &&
                response.responseHeaders.match(/retry-after:\s*(\S+)/i);
              reject(
                new Error(
                  `HTTP ${response.status}${retryAfter ? ` retry-after:${retryAfter[1]}` : ''}`,
                ),
              );
            }
          },

          onerror(err) {
            reject(
              err ||
              new Error('GM_xmlhttpRequest error'),
            );
          },

          ontimeout() {
            reject(
              new Error('GM_xmlhttpRequest timeout'),
            );
          },
        });

        return;
      }

      fetch(url, {
        credentials: 'include',
        headers: {
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
          'User-Agent': BROWSER_USER_AGENT,
          'Referer': 'https://www.douban.com/',
        },
      })
        .then((resp) => {
          if (!resp.ok) {
            const retryAfter = resp.headers.get('Retry-After');
            throw new Error(
              `HTTP ${resp.status}${
                retryAfter ? ` retry-after:${retryAfter}` : ''
              }`,
            );
          }

          return resp.text();
        })
        .then((text) => {
          // 检测登录/验证/限流页面，避免误当成正常详情页解析
          try {
            const doc = new DOMParser().parseFromString(text, 'text/html');
            if (isBlockedResponse(doc)) {
              reject(
                new Error(
                  '豆瓣要求登录/验证/限流，已停止自动访问；请稍后手动恢复',
                ),
              );
              return;
            }
          } catch (_) {
            // DOM 解析失败不阻断，继续返回文本
          }
          resolve(text);
        })
        .catch(reject);
    });
  }

  // 判断错误是否应触发重试：429（限流）、超时、网络错误应重试；
  // 4xx 客户端错误（除 429）不重试。
  function isRetryableError(error) {
    const msg = String(error?.message || error || '');
    if (/HTTP 429/.test(msg)) return true;
    if (/timeout/i.test(msg)) return true;
    if (/network|fetch|GM_xmlhttpRequest error/i.test(msg)) return true;
    // 400/401/403/404 等不重试
    const httpMatch = msg.match(/HTTP (\d{3})/);
    if (httpMatch) {
      const status = parseInt(httpMatch[1], 10);
      return status >= 500 || status === 429;
    }
    return false;
  }

  // 请求前等待速率限制间隔，降低被豆瓣识别为脚本的风险。
  async function waitRateLimit() {
    const now = Date.now();
    const elapsed = now - lastRequestAt;
    const waitMs = Math.max(0, RATE_LIMIT_MS - elapsed);
    if (waitMs > 0) {
      await sleep(waitMs);
    }
    lastRequestAt = Date.now();
  }

  // 解析 Retry-After 头，返回等待毫秒数（0 表示未知）。
  function parseRetryAfterMs(retryAfter) {
    if (!retryAfter) return 0;
    const raw = String(retryAfter).trim();
    if (/^\d+$/.test(raw)) return Number(raw) * 1000;
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? Math.max(0, parsed - Date.now()) : 0;
  }

  // 指数退避重试：基础延迟随重试次数倍增，降低对服务器的压力。
  // 遇到 429 时优先尊重服务器的 Retry-After；401/403/404 不重试。
  async function fetchWithRetry(url, attempt = 0, retryAfterMs = 0) {
    try {
      await waitRateLimit();
      if (retryAfterMs > 0) {
        await sleep(retryAfterMs);
      }
      return await httpGetText(url);
    } catch (error) {
      const msg = String(error?.message || error || '');
      let nextRetryAfter = 0;
      const retryAfterMatch = msg.match(/retry-after[:=]\s*(\d+)/i);
      if (retryAfterMatch) nextRetryAfter = Number(retryAfterMatch[1]) * 1000;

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
    return normalizeText(label)
      .replace(/[：:]\s*$/, '')
      .replace(/\s+/g, '')
      .trim();
  }

  function cleanInfoValue(value, label = '') {
    let text = normalizeText(value)
      .replace(/^[:：]\s*/, '')
      .replace(/\s*\/\s*/g, ' / ')
      .trim();

    if (label) {
      const escaped =
        label.replace(
          /[.*+?^${}()|[\]\\]/g,
          '\\$&',
        );

      text = text
        .replace(
          new RegExp(
            `^${escaped}\\s*[:：]?\\s*`,
          ),
          '',
        )
        .trim();
    }

    return text;
  }

  function extractInfoMap(doc) {
    const infoEl = qs('#info', doc);
    const infoMap = {};

    if (!infoEl) return infoMap;

    const lines = String(
      infoEl.innerText ||
      infoEl.textContent ||
      '',
    )
      .split(/\n+/)
      .map((line) => normalizeText(line))
      .filter(Boolean);

    let currentLabel = '';

    for (const line of lines) {
      const match =
        line.match(
          /^([^:：]{1,20})\s*[:：]\s*(.*)$/,
        );

      if (match) {
        currentLabel =
          cleanInfoLabel(match[1]);

        const value =
          cleanInfoValue(
            match[2],
            currentLabel,
          );

        if (currentLabel && value) {
          infoMap[currentLabel] =
            infoMap[currentLabel]
              ? `${infoMap[currentLabel]} / ${value}`
              : value;
        } else if (
          currentLabel &&
          !(currentLabel in infoMap)
        ) {
          infoMap[currentLabel] = '';
        }
      } else if (
        currentLabel &&
        line
      ) {
        const previous =
          infoMap[currentLabel] || '';

        infoMap[currentLabel] =
          previous
            ? `${previous} ${line}`
            : line;
      }
    }

    qsa('#info .pl', doc)
      .forEach((pl) => {
        const label =
          cleanInfoLabel(pl.textContent);

        if (!label) return;

        let value = '';

        if (
          pl.parentElement &&
          pl.parentElement !== infoEl
        ) {
          value = cleanInfoValue(
            pl.parentElement.textContent
              .replace(pl.textContent, ''),
            label,
          );
        }

        if (!value) {
          const parts = [];
          let node = pl.nextSibling;
          let guard = 0;

          while (
            node &&
            guard < 30
          ) {
            guard += 1;

            if (
              node.nodeType === 1 &&
              node.tagName === 'BR'
            ) {
              break;
            }

            if (
              node.nodeType === 1 &&
              node.classList?.contains('pl')
            ) {
              break;
            }

            parts.push(
              node.textContent || '',
            );

            node = node.nextSibling;
          }

          value =
            cleanInfoValue(
              parts.join(' '),
              label,
            );
        }

        if (
          value &&
          !infoMap[label]
        ) {
          infoMap[label] = value;
        }
      });

    return infoMap;
  }

  function getInfoValue(infoMap, labels) {
    for (const label of labels) {
      const key =
        cleanInfoLabel(label);

      const value =
        normalizeText(
          infoMap[key] ||
          infoMap[label] ||
          '',
        );

      if (value) return value;
    }

    return '';
  }

  function extractJsonLdObjects(doc) {
    const objects = [];

    qsa(
      'script[type="application/ld+json"]',
      doc,
    ).forEach((script) => {
      const raw =
        script.textContent?.trim();

      if (!raw) return;

      try {
        const parsed =
          JSON.parse(raw);

        if (Array.isArray(parsed)) {
          objects.push(...parsed);
        } else {
          objects.push(parsed);
        }
      } catch (_) {}
    });

    return objects;
  }

  function extractAuthorFromJsonLd(doc) {
    const objects =
      extractJsonLdObjects(doc);

    for (const object of objects) {
      const author =
        object?.author;

      if (!author) continue;

      if (
        typeof author === 'string'
      ) {
        return normalizeText(author);
      }

      if (Array.isArray(author)) {
        const text = author
          .map((entry) =>
            typeof entry === 'string'
              ? entry
              : entry?.name
          )
          .filter(Boolean)
          .join(' / ');

        if (normalizeText(text)) {
          return normalizeText(text);
        }
      }

      if (author?.name) {
        return normalizeText(
          author.name,
        );
      }
    }

    return '';
  }

  function parseAuthorFromIntro(intro) {
    const text =
      normalizeText(intro);

    if (!text) return '';

    const parts = text
      .split(/\s*\/\s*/)
      .map((part) =>
        normalizeText(part),
      )
      .filter(Boolean);

    const first =
      parts[0] || '';

    if (!first) return '';

    if (
      /出版社|出版|发行|\d{4}|ISBN|定价|平装|精装|Paperback|Hardcover/i
        .test(first)
    ) {
      return '';
    }

    return first;
  }

  function cleanBookAuthor(value) {
    let text =
      cleanInfoValue(
        value,
        '作者',
      );

    text = text
      .replace(
        /^(作者|作者\/译者|编者|译者|绘者)\s*[:：]?\s*/,
        '',
      )
      .replace(
        /\s*(出版社|出品方|原作名|译者|出版年|页数|定价|装帧|ISBN)\s*[:：].*$/g,
        '',
      )
      .replace(
        /\s*\/\s*/g,
        ' / ',
      )
      .trim();

    return text;
  }

  function extractBookAuthor(
    infoMap,
    doc,
    item,
  ) {
    const fromInfo =
      getInfoValue(
        infoMap,
        [
          '作者',
          '作者/译者',
          '作者／译者',
          '编者',
          '著者',
          '绘者',
        ],
      );

    const cleaned =
      cleanBookAuthor(fromInfo);

    if (cleaned) return cleaned;

    const jsonLdAuthor =
      cleanBookAuthor(
        extractAuthorFromJsonLd(doc),
      );

    if (jsonLdAuthor) {
      return jsonLdAuthor;
    }

    const propertyAuthor =
      cleanBookAuthor(
        qsa(
          '[property="book:author"], [rel="v:author"]',
          doc,
        )
          .map((el) =>
            normalizeText(
              el.textContent,
            ),
          )
          .filter(Boolean)
          .join(' / '),
      );

    if (propertyAuthor) {
      return propertyAuthor;
    }

    const introAuthor =
      cleanBookAuthor(
        parseAuthorFromIntro(
          item?.intro || '',
        ),
      );

    if (introAuthor) {
      return introAuthor;
    }

    return '';
  }

  function parsePriceNumber(raw) {
    const match =
      String(raw || '')
        .replace(/,/g, '')
        .match(
          /(\d+(?:\.\d+)?)/,
        );

    return match
      ? Number(match[1])
      : 0;
  }

  function parseDoubanRating(raw) {
    const match =
      String(raw || '')
        .match(
          /(\d+(?:\.\d+)?)/,
        );

    if (!match) return null;

    const value =
      Number(match[1]);

    return Number.isFinite(value)
      ? value
      : null;
  }

  function extractBookPublisher(
    infoMap,
  ) {
    return (
      getInfoValue(
        infoMap,
        [
          '出版社',
          '出版者',
          'Publisher',
        ],
      ) ||
      DEFAULT_OPTION
    );
  }

  function extractBookPublicationYear(
    infoMap,
  ) {
    return (
      getInfoValue(
        infoMap,
        [
          '出版年',
          '出版日期',
          '出版时间',
          'Published',
        ],
      ) ||
      null
    );
  }

  function parseDetailByMedia(
    media,
    item,
    doc,
  ) {
    const infoMap =
      extractInfoMap(doc);

    const rawTitleEl =
      qs(
        '#wrapper h1 span',
        doc,
      ) ||
      qs(
        'h1 span',
        doc,
      ) ||
      qs(
        'h1',
        doc,
      ) ||
      // 音乐/条目页面备选：尝试从 h1 中的链接文本提取
      qs(
        'h1 a',
        doc,
      );

    const rawTitleText =
      rawTitleEl?.textContent || item.title || '';

    const titleEncoding =
      detectEncodingIssues(rawTitleText);

    const title =
      normalizeText(rawTitleText) || item.title;

    const cover =
      qs(
        '#mainpic img',
        doc,
      )?.getAttribute('src') ||
      qs(
        '.nbg img',
        doc,
      )?.getAttribute('src') ||
      item.cover ||
      '';

    const doubanRating =
      normalizeText(
        qs(
          'strong[property="v:average"]',
          doc,
        )?.textContent,
      ) ||
      normalizeText(
        qs(
          'strong.rating_num',
          doc,
        )?.textContent,
      ) ||
      '';

    const summary =
      normalizeText(
        qs(
          '#link-report-intra span.all.hidden',
          doc,
        )?.textContent ||
        qs(
          '#link-report span[property="v:summary"]',
          doc,
        )?.textContent ||
        qs(
          '.related_info .indent span.all.hidden',
          doc,
        )?.textContent ||
        qs(
          '.related_info .indent',
          doc,
        )?.textContent,
      ) ||
      '';

    let creators = '';
    let author = '';
    let countryOrRegion = '';
    let dateText = '';
    let year = '';
    let publisherOrStudio = '';
    let publisher = '';
    let identifier = '';
    let isbn = '';
    let price = '';
    let priceValue = '';
    let genre = '';
    let binding = '';
    let edition = '';

    if (media === 'book') {
      author =
        extractBookAuthor(
          infoMap,
          doc,
          item,
        );

      creators = author;
      countryOrRegion = '';

      dateText =
        extractBookPublicationYear(
          infoMap,
        ) ||
        '';

      year =
        (
          dateText.match(/\d{4}/) ||
          ['']
        )[0];

      publisher =
        extractBookPublisher(
          infoMap,
        );

      publisherOrStudio =
        publisher;

      identifier =
        getInfoValue(
          infoMap,
          [
            'ISBN',
            'isbn',
          ],
        );

      isbn =
        identifier;

      price =
        getInfoValue(
          infoMap,
          [
            '定价',
            '价格',
            'Price',
          ],
        );

      priceValue =
        String(
          parsePriceNumber(price) ||
          '',
        );

      binding =
        getInfoValue(
          infoMap,
          [
            '装帧',
            'Binding',
          ],
        ) ||
        DEFAULT_OPTION;

      edition =
        getInfoValue(
          infoMap,
          [
            '版次',
            'Edition',
          ],
        );

      genre = '';
    }

    if (media === 'movie') {
      const genres =
        qsa(
          '[property="v:genre"]',
          doc,
        )
          .map((el) =>
            normalizeText(
              el.textContent,
            ),
          )
          .filter(Boolean);

      const releaseDates =
        qsa(
          '[property="v:initialReleaseDate"]',
          doc,
        )
          .map((el) =>
            normalizeText(
              el.textContent,
            ),
          )
          .filter(Boolean);

      const yearText =
        normalizeText(
          qs(
            '#content h1 .year',
            doc,
          )?.textContent,
        )
          .replace(
            /[()]/g,
            '',
          ) ||
        '';

      creators =
        getInfoValue(
          infoMap,
          ['导演'],
        ) ||
        item.intro ||
        '';

      countryOrRegion =
        getInfoValue(
          infoMap,
          [
            '制片国家/地区',
            '国家/地区',
          ],
        );

      dateText =
        releaseDates.join(' / ') ||
        yearText ||
        '';

      year =
        (
          yearText.match(/\d{4}/) ||
          ['']
        )[0] ||
        (
          dateText.match(/\d{4}/) ||
          ['']
        )[0];

      publisherOrStudio =
        countryOrRegion;

      identifier =
        getInfoValue(
          infoMap,
          ['IMDb'],
        );

      genre =
        genres.join(' / ');
    }

    if (media === 'music') {
      creators =
        getInfoValue(
          infoMap,
          [
            '表演者',
            '艺术家',
            '作者',
          ],
        ) ||
        item.intro ||
        '';

      countryOrRegion =
        getInfoValue(
          infoMap,
          ['介质'],
        );

      dateText =
        getInfoValue(
          infoMap,
          [
            '发行时间',
            '出版时间',
          ],
        );

      year =
        (
          dateText.match(/\d{4}/) ||
          ['']
        )[0];

      publisherOrStudio =
        getInfoValue(
          infoMap,
          [
            '出版者',
            '厂牌',
            '发行者',
          ],
        );

      identifier =
        getInfoValue(
          infoMap,
          [
            '条形码',
            'ISBN',
          ],
        );

      price =
        getInfoValue(
          infoMap,
          [
            '定价',
            '价格',
          ],
        );

      genre =
        getInfoValue(
          infoMap,
          ['流派'],
        );
    }

    return {
      ...item,
      title,
      cover,
      doubanRating,
      summary,
      creators:
        normalizeText(creators),
      author:
        normalizeText(author),
      countryOrRegion:
        normalizeText(
          countryOrRegion,
        ),
      dateText:
        normalizeText(dateText),
      year:
        normalizeText(year),
      publisherOrStudio:
        normalizeText(
          publisherOrStudio,
        ),
      publisher:
        normalizeText(publisher),
      identifier:
        normalizeText(identifier),
      isbn:
        normalizeText(isbn),
      price:
        normalizeText(price),
      priceValue:
        normalizeText(priceValue),
      genre:
        normalizeText(genre),
      binding:
        normalizeText(binding),
      edition:
        normalizeText(edition),
      rawInfo:
        infoMap,
      fetchStatus:
        'ok',
      fetchError:
        '',
      encodingStatus:
        titleEncoding.hasIssues
          ? 'suspected-mojibake'
          : 'ok',
    };
  }

  // 抓取单个条目详情页。成功时返回带 fetchStatus='completed' 的条目；
  // 失败时抛出错误，由调用者统一处理失败状态和重试计数。
  // 不会在此处吞掉异常，避免 failed 状态被调用方错误地覆盖为 completed。
  // 根据媒介类型分发详情页解析器。
  // 日记使用独立的 parseNoteDetail()，书影音继续使用 parseDetailByMedia()。
  // 解析失败或返回空对象时不标记为完成，由调用方统一处理 failed 状态。
  async function enrichItem(item) {
    const html =
      await fetchWithRetry(
        item.link,
      );

    const doc =
      new DOMParser()
        .parseFromString(
          html,
          'text/html',
        );

    // 检测登录/验证/限流页面，不绕过，立即抛出错误
    if (isBlockedResponse(doc)) {
      throw new Error(
        '豆瓣要求登录/验证/限流，已停止自动访问；请稍后手动恢复',
      );
    }

    let parsed;
    if (item.media === 'note') {
      parsed =
        parseNoteDetail(
          doc,
          item,
        );
    } else {
      parsed =
        parseDetailByMedia(
          item.media,
          item,
          doc,
        );
    }

    // 解析器必须返回有效对象，且非日记类型必须有标题，否则视为解析失败
    if (!parsed || typeof parsed !== 'object') {
      throw new Error(
        `详情页解析器未返回有效结果：${item.media}:${item.subjectId || item.link}`,
      );
    }

    if (
      item.media !== 'note' &&
      (!parsed.title || String(parsed.title).trim() === '')
    ) {
      throw new Error(
        `详情页标题为空，可能页面结构已变更或需要登录：${item.media}:${item.subjectId || item.link}`,
      );
    }

    return {
      ...parsed,
      fetchStatus:
        'completed',
      fetchError:
        '',
    };
  }

  // 逐条抓取并检查点：每条条目抓取完成后立即调用 onCheckpoint 保存进度。
  // 浏览器刷新或意外关闭后，已完成的条目不会重复请求，失败的条目可重试。
  //
  // 状态机：
  // - completed：抓取成功，不再重复请求
  // - failed：抓取失败，保留错误信息和 fetchAttempts，可重试
  // - pending：尚未抓取，继续执行
  async function enrichItemsSequentially(
    items,
    onCheckpoint,
  ) {
    const enriched = [];

    for (
      let i = 0;
      i < items.length;
      i++
    ) {
      const current =
        items[i];

      // 若条目已标记为完成，跳过重复抓取，直接复用
      if (current.fetchStatus === 'completed') {
        enriched.push(current);
        continue;
      }

      setOverlayStatus(
        `正在抓取详情页...\n` +
        `分类：${current.media}\n` +
        `当前页进度：${i + 1}/${items.length}\n` +
        `标题：${current.title || current.subjectId}`,
      );

      let detailItem;
      try {
        detailItem =
          await enrichItem(current);
        // 只有 enrichItem 成功返回时才标记为 completed
        detailItem.fetchStatus = 'completed';
        detailItem.fetchError = '';
      } catch (error) {
        // 请求失败必须保留 failed，不能被覆盖为 completed
        detailItem = {
          ...current,
          fetchStatus: 'failed',
          fetchError:
            String(
              error?.message ||
              error ||
              'unknown error',
            ),
          fetchAttempts:
            (current.fetchAttempts || 0) + 1,
        };
      }

      enriched.push(
        detailItem,
      );

      // 逐条检查点：每条成功或失败的结果都立即保存
      if (onCheckpoint) {
        await onCheckpoint(enriched);
      }

      await sleep(
        RATE_LIMIT_MS,
      );
    }

    return enriched;
  }

  function getRawNextPageHref() {
    const selectors = [
      '.paginator span.next a',
      '.paginator .next a',
      'span.next a',
      'a.next',
      '.next a',
    ];

    for (
      const selector
      of selectors
    ) {
      const anchor =
        qs(selector);

      if (
        anchor &&
        anchor.getAttribute('href')
      ) {
        return anchor
          .getAttribute('href');
      }
    }

    return '';
  }

  function buildNextPageUrl(
    nextHref,
    runId,
    media,
    mode,
    format,
    sourceId,
  ) {
    const nextUrl =
      new URL(
        nextHref,
        location.href,
      );

    nextUrl.searchParams.set(
      EXPORT_FLAG,
      '1',
    );

    nextUrl.searchParams.set(
      'run_id',
      runId,
    );

    nextUrl.searchParams.set(
      'source_id',
      sourceId,
    );

    nextUrl.searchParams.set(
      'media',
      media,
    );

    nextUrl.searchParams.set(
      'mode',
      mode,
    );

    nextUrl.searchParams.set(
      'format',
      format,
    );

    return nextUrl.toString();
  }

  function getNextPageUrl(
    runId,
    media,
    mode,
    format,
    sourceId,
  ) {
    const nextHref =
      getRawNextPageHref();

    if (!nextHref) {
      return '';
    }

    return buildNextPageUrl(
      nextHref,
      runId,
      media,
      mode,
      format,
      sourceId,
    );
  }

  function mergeItemsIntoState(
    state,
    newItems,
  ) {
    const existingKeys =
      new Set(
        state.items.map(
          (item) =>
            `${item.media}:${item.subjectId}`,
        ),
      );

    newItems.forEach(
      (item) => {
        const key =
          `${item.media}:${item.subjectId}`;

        if (
          !existingKeys.has(key)
        ) {
          state.items.push(item);
          existingKeys.add(key);
        }
      },
    );
  }

  // 电子表格公式注入防护：以 =、+、-、@ 开头的单元格内容，
  // 前置制表符，防止 Excel / Numbers / Google Sheets 将其解释为公式。
  // 制表符在电子表格中不可见，但能阻止公式解析。
  const FORMULA_PREFIXES = ['=', '+', '-', '@'];

  function startsWithFormulaTrigger(value) {
    const trimmed = String(value ?? '').trimStart();
    return FORMULA_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
  }

  function escapeCsvValue(value) {
    const normalized =
      String(value ?? '')
        .replaceAll(
          '\r\n',
          '\n',
        )
        .replaceAll(
          '\r',
          '\n',
        );

    let escaped =
      normalized.replaceAll(
        '"',
        '""',
      );

    // 公式注入防护：前置制表符，使电子表格将其视为纯文本而非公式
    if (startsWithFormulaTrigger(escaped)) {
      escaped = `\t${escaped}`;
    }

    const shouldQuote =
      escaped.includes(',') ||
      escaped.includes('"') ||
      escaped.includes('\n');

    return shouldQuote
      ? `"${escaped}"`
      : escaped;
  }

  function createCsvText(
    rows,
    headers,
  ) {
    const buffer = [];

    buffer.push(
      // BOM 放在文件最开头，不与表头拼接。Excel 需要 BOM 识别 UTF-8 中文；
      // Notion 会自动剥离 BOM，不会把 BOM 计入首个表头。
      '\uFEFF' +
      headers
        .map(
          (h) =>
            escapeCsvValue(
              h.label,
            ),
        )
        .join(','),
    );

    rows.forEach(
      (row) => {
        buffer.push(
          headers
            .map(
              (h) =>
                escapeCsvValue(
                  row[h.key] ??
                  '',
                ),
            )
            .join(','),
        );
      },
    );

    return buffer.join(
      '\r\n',
    );
  }

  function createBlobUrl(
    content,
    mimeType,
  ) {
    const blob =
      new Blob(
        [content],
        {
          type: mimeType,
        },
      );

    const url =
      URL.createObjectURL(
        blob,
      );

    registerObjectUrl(url);

    return url;
  }

  function triggerDownload(
    url,
    fileName,
  ) {
    const a =
      document.createElement('a');

    a.style.display =
      'none';

    a.href = url;
    a.download = fileName;
    a.rel = 'noopener';

    document.body.appendChild(a);

    a.click();

    document.body.removeChild(a);
  }

  function normalizeSortText(value) {
    return normalizeText(value)
      .toLowerCase();
  }

  function normalizeSortYear(value) {
    const year =
      Number(
        (
          String(value || '')
            .match(/\d{4}/) ||
          ['0']
        )[0],
      );

    return Number.isFinite(year)
      ? year
      : 0;
  }

  function sortItemsForArchive(items) {
    return [...items]
      .sort((a, b) => {
        const mediaCompare =
          normalizeSortText(
            a.media,
          )
            .localeCompare(
              normalizeSortText(
                b.media,
              ),
              'zh',
            );

        if (
          mediaCompare !== 0
        ) {
          return mediaCompare;
        }

        const creatorCompare =
          normalizeSortText(
            a.creators,
          )
            .localeCompare(
              normalizeSortText(
                b.creators,
              ),
              'zh',
            );

        if (
          creatorCompare !== 0
        ) {
          return creatorCompare;
        }

        const countryCompare =
          normalizeSortText(
            a.countryOrRegion,
          )
            .localeCompare(
              normalizeSortText(
                b.countryOrRegion,
              ),
              'zh',
            );

        if (
          countryCompare !== 0
        ) {
          return countryCompare;
        }

        const yearCompare =
          normalizeSortYear(
            a.year,
          ) -
          normalizeSortYear(
            b.year,
          );

        if (
          yearCompare !== 0
        ) {
          return yearCompare;
        }

        return normalizeSortText(
          a.title,
        )
          .localeCompare(
            normalizeSortText(
              b.title,
            ),
            'zh',
          );
      });
  }

  // 根据字段 Schema 构建通用表格 CSV 的行数据。
  // 对于 Schema 中不存在于 item 的字段，输出空字符串。
  // 根据字段 Schema 构建通用表格 CSV 的行数据。
  // 数据从 item[f.id] 读取，写入行键 f.spreadsheetKey。
  // 对于 Schema 中不存在于 item 的字段，输出空字符串。
  function buildSpreadsheetRows(items) {
    return items.map((item) => {
      const row = {};
      FIELD_SCHEMA.forEach((f) => {
        const value =
          item[f.id] !== undefined && item[f.id] !== null
            ? item[f.id]
            : '';
        row[f.spreadsheetKey] = value;
      });
      return row;
    });
  }

  // 构建真正的 Excel XLSX 二进制文件（非 CSV 伪装）。
  // XLSX 是 ZIP 存档，内含 XML 工作表。本函数生成最小有效 XLSX，
  // 可被真实解析库（如 SheetJS / Excel）重新打开。
  // rows: [{columnKey: value, ...}]，headers: [{key, label}, ...]
  function buildXlsx(rows, headers) {
    const escapeXml = (text) =>
      String(text || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');

    // 公式注入防护：以 =、+、-、@、\t 开头的单元格值前加单引号
    const sanitizeCell = (value) => {
      const str = String(value || '');
      if (/^[=+\-@\t]/.test(str)) {
        return `'${str}`;
      }
      return str;
    };

    const colKeys = headers.map((h) => h.key);
    const colLabels = headers.map((h) => h.label);

    // 构建共享字符串表
    const sharedStrings = [];
    const getStringIndex = (text) => {
      const idx = sharedStrings.indexOf(text);
      if (idx !== -1) return idx;
      sharedStrings.push(text);
      return sharedStrings.length - 1;
    };

    // worksheet XML
    let sheetXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1' +
      String.fromCharCode(64 + colKeys.length) +
      (rows.length + 1) +
      '"/><sheetViews><sheetView workbookViewId="0"><selection pane="0" activeCell="A1" sqref="A1"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>';
    colKeys.forEach((_, ci) => {
      sheetXml += `<col min="${ci + 1}" max="${ci + 1}" width="20" customWidth="1"/>`;
    });
    sheetXml += '</cols><sheetData><row r="1"><c r="A1" t="s"><v>' +
      getStringIndex(colLabels[0]) +
      '</v></c>';
    for (let ci = 1; ci < colKeys.length; ci++) {
      const colChar = String.fromCharCode(65 + ci);
      sheetXml += `<c r="${colChar}1" t="s"><v>` + getStringIndex(colLabels[ci]) + '</v></c>';
    }
    sheetXml += '</row>';
    rows.forEach((row, ri) => {
      const r = ri + 2;
      sheetXml += `<row r="${r}">`;
      colKeys.forEach((key, ci) => {
        const colChar = String.fromCharCode(65 + ci);
        const val = sanitizeCell(row[key] !== undefined && row[key] !== null ? row[key] : '');
        if (typeof val === 'string' && /^[=+\-@\t]/.test(String(row[key] || ''))) {
          // 公式注入防护：前缀单引号，作为字符串
          sheetXml += `<c r="${colChar}${r}" t="str"><v>${escapeXml(val)}</v></c>`;
        } else if (typeof val === 'number' || !isNaN(Number(val)) && val !== '') {
          sheetXml += `<c r="${colChar}${r}" t="n"><v>${escapeXml(String(val))}</v></c>`;
        } else {
          const si = getStringIndex(val);
          sheetXml += `<c r="${colChar}${r}" t="s"><v>${si}</v></c>`;
        }
      });
      sheetXml += '</row>';
    });
    sheetXml += '</sheetData></worksheet>';

    // 共享字符串 XML
    const sstXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
      sharedStrings.length +
      '" uniqueCount="' +
      sharedStrings.length +
      '">' +
      sharedStrings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join('') +
      '</sst>';

    // workbook.xml
    const workbookXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>';

    // [Content_Types].xml
    const contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/></Types>';

    // _rels/.rels
    const relsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>';

    // xl/_rels/workbook.xml.rels
    const workbookRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/></Relationships>';

    const files = [
      { name: '[Content_Types].xml', content: contentTypesXml },
      { name: '_rels/.rels', content: relsXml },
      { name: 'xl/workbook.xml', content: workbookXml },
      { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
      { name: 'xl/worksheets/sheet1.xml', content: sheetXml },
      { name: 'xl/sharedStrings.xml', content: sstXml },
    ];

    // 构建 ZIP（未压缩，方法 0）
    const entries = [];
    let offset = 0;
    const centralDir = [];

    for (const file of files) {
      const fileData = new TextEncoder().encode(file.content);
      const fileNameBytes = new TextEncoder().encode(file.name);
      const extraField = new Uint8Array(0);

      // 本地文件头
      const localHeader = new Uint8Array(30 + fileNameBytes.length);
      let lv = 0;
      const writeU16 = (buf, off, val) => { buf[off] = val & 0xff; buf[off + 1] = (val >> 8) & 0xff; };
      const writeU32 = (buf, off, val) => { buf[off] = val & 0xff; buf[off + 1] = (val >> 8) & 0xff; buf[off + 2] = (val >> 16) & 0xff; buf[off + 3] = (val >> 24) & 0xff; };

      localHeader[lv++] = 0x50; localHeader[lv++] = 0x4b; localHeader[lv++] = 0x03; localHeader[lv++] = 0x04; // 签名
      writeU16(localHeader, lv, 20); lv += 2; // 版本
      writeU16(localHeader, lv, 0); lv += 2; // 标志
      writeU16(localHeader, lv, 0); lv += 2; // 压缩方法（0=未压缩）
      writeU16(localHeader, lv, 0); lv += 2; // 修改时间
      writeU16(localHeader, lv, 0); lv += 2; // 修改日期
      writeU32(localHeader, lv, 0); lv += 4; // CRC32
      writeU32(localHeader, lv, fileData.length); lv += 4; // 压缩大小
      writeU32(localHeader, lv, fileData.length); lv += 4; // 未压缩大小
      writeU16(localHeader, lv, fileNameBytes.length); lv += 2; // 文件名长度
      writeU16(localHeader, lv, 0); lv += 2; // 额外字段长度
      localHeader.set(fileNameBytes, lv);

      // 中央目录条目
      const cdEntry = new Uint8Array(46 + fileNameBytes.length);
      let cv = 0;
      cdEntry[cv++] = 0x50; cdEntry[cv++] = 0x4b; cdEntry[cv++] = 0x01; cdEntry[cv++] = 0x02;
      writeU16(cdEntry, cv, 20); cv += 2;
      writeU16(cdEntry, cv, 20); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU32(cdEntry, cv, 0); cv += 4;
      writeU32(cdEntry, cv, fileData.length); cv += 4;
      writeU32(cdEntry, cv, fileData.length); cv += 4;
      writeU16(cdEntry, cv, fileNameBytes.length); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU16(cdEntry, cv, 0); cv += 2;
      writeU32(cdEntry, cv, 0); cv += 4; // 内部文件属性
      writeU32(cdEntry, cv, 0); cv += 4; // 外部文件属性
      writeU32(cdEntry, cv, offset); cv += 4; // 本地头偏移
      cdEntry.set(fileNameBytes, cv);

      entries.push({ localHeader, fileData, cdEntry });
      offset += localHeader.length + fileData.length;
    }

    // 结束中央目录记录
    const eocd = new Uint8Array(22);
    let ev = 0;
    eocd[ev++] = 0x50; eocd[ev++] = 0x4b; eocd[ev++] = 0x05; eocd[ev++] = 0x06;
    writeU16(eocd, ev, 0); ev += 2;
    writeU16(eocd, ev, 0); ev += 2;
    writeU16(eocd, ev, files.length); ev += 2;
    writeU16(eocd, ev, files.length); ev += 2;
    writeU32(eocd, ev, centralDir.length); ev += 4;
    writeU32(eocd, ev, offset); ev += 4;
    writeU16(eocd, ev, 0); ev += 2;

    // 合并所有字节
    const totalSize = entries.reduce((sum, e) => sum + e.localHeader.length + e.fileData.length + e.cdEntry.length, 0) + eocd.length;
    const zipBytes = new Uint8Array(totalSize);
    let pos = 0;
    for (const e of entries) {
      zipBytes.set(e.localHeader, pos); pos += e.localHeader.length;
      zipBytes.set(e.fileData, pos); pos += e.fileData.length;
      zipBytes.set(e.cdEntry, pos); pos += e.cdEntry.length;
    }
    zipBytes.set(eocd, pos);

    // 转换为 base64，创建 blob URL
    let binary = '';
    for (let i = 0; i < zipBytes.length; i++) {
      binary += String.fromCharCode(zipBytes[i]);
    }
    const base64 = btoa(binary);
    const dataUrl = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + base64;
    return dataUrl;
  }

  // 构建 Obsidian Markdown 导出内容。
  // 每个条目生成一个带 YAML frontmatter 的 Markdown 段落，适合 Obsidian 知识库导入。
  // frontmatter 包含标题、类型、标记状态、创作者、评分、日期、ISBN、链接等元数据；
  // 正文包含简评、摘要、封面图片和豆瓣条目链接。
  // 此函数与 Notion/通用 CSV 导出解耦，独立维护，不影响旧功能。
  function buildObsidianMd(items) {
    const escapeMd = (text) =>
      String(text || '').replace(/[`*_~\[\]()#+\-!{}>.<]/g, '\\$&');

    const lines = [
      '# 豆瓣书影音导出',
      '',
      `导出生成时间：${new Date().toISOString()}`,
      `条目总数：${items.length}`,
      '',
      '---',
      '',
    ];

    items.forEach((item, index) => {
      const safeTitle =
        escapeMd(item.title || '未命名条目') ||
        `条目 ${index + 1}`;
      const fileSlug =
        String(item.title || `item-${index + 1}`)
          .replace(/[^\u4e00-\u9fa5a-zA-Z0-9]+/g, '-')
          .replace(/^-+|-+$/g, '')
          .slice(0, 60) ||
        `item-${index + 1}`;

      lines.push(`## [[${safeTitle}]]`);
      lines.push('');
      lines.push('---');
      lines.push(`类型：${item.mediaType || item.media || ''}`);
      lines.push(`标记状态：${item.status || ''}`);
      lines.push(`创作者：${item.creators || item.author || ''}`);
      if (item.author) lines.push(`作者：${item.author}`);
      if (item.countryOrRegion)
        lines.push(`国家/地区：${item.countryOrRegion}`);
      if (item.doubanRating) lines.push(`豆瓣评分：${item.doubanRating}`);
      if (item.myRating) lines.push(`我的评分：${item.myRating}`);
      if (item.markedAt) lines.push(`标记日期：${item.markedAt}`);
      if (item.dateText) lines.push(`发行/出版日期：${item.dateText}`);
      if (item.year) lines.push(`年份：${item.year}`);
      if (item.publisherOrStudio)
        lines.push(`出版社/厂牌：${item.publisherOrStudio}`);
      if (item.identifier) lines.push(`ISBN/条形码：${item.identifier}`);
      if (item.isbn) lines.push(`ISBN：${item.isbn}`);
      if (item.genre) lines.push(`流派/类型：${item.genre}`);
      if (item.price) lines.push(`定价：${item.price}`);
      if (item.subjectId) lines.push(`豆瓣条目 ID：${item.subjectId}`);
      if (item.link) lines.push(`豆瓣链接：${item.link}`);
      if (item.cover) lines.push(`封面：![${safeTitle}](${item.cover})`);
      if (item.fetchStatus) lines.push(`抓取状态：${item.fetchStatus}`);
      if (item.fetchError) lines.push(`抓取错误：${item.fetchError}`);
      lines.push('');
      lines.push('---');
      lines.push('');

      if (item.comment) {
        lines.push('### 简评');
        lines.push('');
        lines.push(escapeMd(item.comment));
        lines.push('');
      }

      if (item.summary) {
        lines.push('### 摘要');
        lines.push('');
        lines.push(escapeMd(item.summary));
        lines.push('');
      }

      if (item.rawInfo && Object.keys(item.rawInfo).length > 0) {
        lines.push('### 原始信息');
        lines.push('');
        lines.push('```json');
        lines.push(
          JSON.stringify(item.rawInfo, null, 2).replace(
            /[`*_~\[\]()#+\-!{}>.<]/g,
            '\\$&',
          ),
        );
        lines.push('```');
        lines.push('');
      }

      lines.push('> 来源：豆瓣书影音 | 导出工具：douban-books-movies-music-exporter');
      lines.push('');
      lines.push('---');
      lines.push('');
    });

    return lines.join('\n');
  }

  // 根据字段 Schema 构建 Notion CSV 的行数据。
  // 数据从 item[f.id] 读取，写入行键 f.notionKey（如 id='title' → key='Name'）。
  // 对于 Schema 中不存在于 item 的字段，输出空字符串。
  function buildNotionRows(items) {
    return items.map((item) => {
      const row = {};
      FIELD_SCHEMA.forEach((f) => {
        const value =
          item[f.id] !== undefined && item[f.id] !== null
            ? item[f.id]
            : '';
        row[f.notionKey] = value;
      });
      return row;
    });
  }

  // 统一字段 Schema：每个字段在通用表格 CSV 和 Notion CSV 中的键名映射。
  // requiredForNotion 为 true 的字段（如 Name/标题）不可被用户取消勾选，
  // 防止导出的 Notion CSV 丢失关键列。
  const FIELD_SCHEMA = [
    { id: 'title', label: '标题 / Name', spreadsheetKey: 'title', notionKey: 'Name', requiredForNotion: true },
    { id: 'mediaType', label: '类型 / Media Type', spreadsheetKey: 'mediaType', notionKey: 'Media Type' },
    { id: 'status', label: '标记状态 / Status', spreadsheetKey: 'status', notionKey: 'Status' },
    { id: 'creators', label: '创作者 / Creator', spreadsheetKey: 'creators', notionKey: 'Creator' },
    { id: 'author', label: '作者 / Author', spreadsheetKey: 'author', notionKey: 'Author' },
    { id: 'countryOrRegion', label: '国家/地区 / Country / Region', spreadsheetKey: 'countryOrRegion', notionKey: 'Country / Region' },
    { id: 'doubanRating', label: '豆瓣评分 / Douban Rating', spreadsheetKey: 'doubanRating', notionKey: 'Douban Rating' },
    { id: 'myRating', label: '我的评分 / My Rating', spreadsheetKey: 'myRating', notionKey: 'My Rating' },
    { id: 'markedAt', label: '标记日期 / Marked At', spreadsheetKey: 'markedAt', notionKey: 'Marked At' },
    { id: 'dateText', label: '发行/出版日期 / Release / Publish Date', spreadsheetKey: 'dateText', notionKey: 'Release / Publish Date' },
    { id: 'year', label: '年份 / Year', spreadsheetKey: 'year', notionKey: 'Year' },
    { id: 'publisherOrStudio', label: '出版社/片源地区/厂牌 / Publisher / Studio / Label', spreadsheetKey: 'publisherOrStudio', notionKey: 'Publisher / Studio / Label' },
    { id: 'identifier', label: 'ISBN/条形码/IMDb / Identifier', spreadsheetKey: 'identifier', notionKey: 'Identifier' },
    { id: 'price', label: '定价 / Price', spreadsheetKey: 'price', notionKey: 'Price' },
    { id: 'genre', label: '流派/类型 / Genre', spreadsheetKey: 'genre', notionKey: 'Genre' },
    { id: 'comment', label: '简评 / Comment', spreadsheetKey: 'comment', notionKey: 'Comment' },
    { id: 'summary', label: '摘要 / Summary', spreadsheetKey: 'summary', notionKey: 'Summary' },
    { id: 'cover', label: '封面链接 / Cover URL', spreadsheetKey: 'cover', notionKey: 'Cover URL' },
    { id: 'link', label: '条目链接 / Douban URL', spreadsheetKey: 'link', notionKey: 'Douban URL' },
    { id: 'subjectId', label: '条目ID / Subject ID', spreadsheetKey: 'subjectId', notionKey: 'Subject ID' },
    { id: 'rawInfo', label: '原始信息 / Raw Info', spreadsheetKey: 'rawInfo', notionKey: 'Raw Info' },
    { id: 'fetchStatus', label: '抓取状态 / Fetch Status', spreadsheetKey: 'fetchStatus', notionKey: 'Fetch Status' },
    { id: 'fetchError', label: '抓取错误 / Fetch Error', spreadsheetKey: 'fetchError', notionKey: 'Fetch Error' },
    { id: 'publishedAt', label: '发布时间 / Published At', spreadsheetKey: 'publishedAt', notionKey: 'Published At' },
    { id: 'bodyMarkdown', label: '正文 Markdown / Body Markdown', spreadsheetKey: 'bodyMarkdown', notionKey: 'Body Markdown' },
    { id: 'bodyText', label: '正文纯文本 / Body Text', spreadsheetKey: 'bodyText', notionKey: 'Body Text' },
    { id: 'images', label: '图片列表 / Images', spreadsheetKey: 'images', notionKey: 'Images' },
    { id: 'videos', label: '视频列表 / Videos', spreadsheetKey: 'videos', notionKey: 'Videos' },
    { id: 'embeddedLinks', label: '嵌入链接 / Embedded Links', spreadsheetKey: 'embeddedLinks', notionKey: 'Embedded Links' },
    { id: 'tags', label: '标签 / Tags', spreadsheetKey: 'tags', notionKey: 'Tags' },
  ];

  const REQUIRED_FIELD_IDS = new Set(
    FIELD_SCHEMA.filter((f) => f.requiredForNotion).map((f) => f.id),
  );

  // 根据选中的字段 ID 集合，返回通用表格 CSV 的表头列表。
  function getSpreadsheetHeaders(selectedFields) {
    return FIELD_SCHEMA.filter(
      (f) => !selectedFields || selectedFields.has(f.id),
    ).map((f) => ({
      key: f.spreadsheetKey,
      label: f.label,
    }));
  }

  // 根据选中的字段 ID 集合，返回 Notion CSV 的表头列表。
  // Notion 必须始终包含 Name 列，因此 requiredForNotion 字段会被强制保留。
  function getNotionHeaders(selectedFields) {
    const effectiveFields =
      selectedFields ||
      new Set(FIELD_SCHEMA.map((f) => f.id));

    // 强制保留 Notion 必需列
    REQUIRED_FIELD_IDS.forEach((id) => effectiveFields.add(id));

    return FIELD_SCHEMA.filter((f) => effectiveFields.has(f.id)).map((f) => ({
      key: f.notionKey,
      label: f.label,
    }));
  }

  // 验证选中的字段集合。全部取消时返回错误提示；必需字段被自动补回。
  function validateSelectedFields(selectedFields) {
    if (!selectedFields || selectedFields.size === 0) {
      return {
        valid: false,
        error:
          '至少需要选择一个字段才能导出。请勾选至少一个字段后再试。',
      };
    }

    return { valid: true };
  }

  function createDownloads(
    items,
    selectedMedia,
    mode,
    selectedFields,
  ) {
    const validation =
      validateSelectedFields(selectedFields);

    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const sortedItems =
      sortItemsForArchive(items);

    const datePart =
      new Date()
        .toISOString()
        .split('T')[0]
        .replaceAll('-', '');

    const base =
      `douban-${selectedMedia}-${mode}-${datePart}`;

    const spreadsheetHeaders =
      getSpreadsheetHeaders(selectedFields);

    const notionHeaders =
      getNotionHeaders(selectedFields);

    const spreadsheetCsv =
      createCsvText(
        buildSpreadsheetRows(
          sortedItems,
        ),
        spreadsheetHeaders,
      );

    const notionCsv =
      createCsvText(
        buildNotionRows(
          sortedItems,
        ),
        notionHeaders,
      );

    const rawJsonText =
      JSON.stringify(
        sortedItems,
        null,
        2,
      );

    // Obsidian: 现在返回文件对象数组 [{fileName, content}]，支持日记独立文件
    const obsidianFileObjs =
      buildObsidianMd(sortedItems).map((f) => ({
        fileName: f.fileName,
        content: f.content,
        url: createBlobUrl(f.content, 'text/markdown;charset=utf-8;'),
      }));

    // XLSX: 真正的 Excel 二进制文件（非 CSV 伪装）
    const spreadsheetXlsx = buildXlsx(
      buildSpreadsheetRows(sortedItems),
      spreadsheetHeaders,
    );

    return {
      spreadsheet: {
        fileName:
          `${base}.csv`,
        url:
          createBlobUrl(
            spreadsheetCsv,
            'text/csv;charset=utf-8;',
          ),
      },

      notion: {
        fileName:
          `${base}.notion.csv`,
        url:
          createBlobUrl(
            notionCsv,
            'text/csv;charset=utf-8;',
          ),
      },

      obsidian: {
        // 多文件：每个文件单独下载；每个文件都有 fileName 和 url
        files: obsidianFileObjs,
      },

      json: {
        fileName:
          `${base}.json`,
        url:
          createBlobUrl(
            rawJsonText,
            'application/json;charset=utf-8;',
          ),
      },

      // XLSX 真正的 Excel 文件
      xlsx: {
        fileName:
          `${base}.xlsx`,
        url:
          createBlobUrl(
            spreadsheetXlsx,
            'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;charset=utf-8;',
          ),
      },
    };
  }

  // 从统一字段 Schema 收集字段选择选项，用于展示在模态框中。
  function collectFieldOptions() {
    return FIELD_SCHEMA.map((f) => ({
      key: f.id,
      label: f.label,
      required: f.requiredForNotion,
    }));
  }

  // 显示字段预选模态框，用户勾选后返回选中的 key 集合；取消则返回 null
  function promptFieldSelection() {
    return new Promise((resolve) => {
      const options = collectFieldOptions();

      const overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;' +
        'background:rgba(0,0,0,0.6);display:flex;' +
        'align-items:center;justify-content:center;z-index:2147483647;';

      const modal = document.createElement('div');
      modal.style.cssText =
        'background:#fff;border-radius:8px;padding:20px;' +
        'max-width:600px;max-height:80vh;overflow:auto;' +
        'box-shadow:0 4px 20px rgba(0,0,0,0.3);font-family:sans-serif;';

      const title = document.createElement('h3');
      title.textContent = '选择要导出的字段';
      title.style.cssText =
        'margin:0 0 12px 0;font-size:16px;color:#333;';
      modal.appendChild(title);

      const hint = document.createElement('p');
      hint.textContent =
        '取消勾选不需要的字段，可让导出的 CSV 更简洁。带 "必需" 标记的字段（如标题/Name）不可取消，否则 Notion 导入会缺少关键列。';
      hint.style.cssText =
        'margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;';
      modal.appendChild(hint);

      const list = document.createElement('div');
      list.style.cssText =
        'display:flex;flex-direction:column;gap:6px;max-height:40vh;overflow:auto;';
      modal.appendChild(list);

      const checkboxes = [];
      options.forEach((opt) => {
        const label = document.createElement('label');
        label.style.cssText =
          'display:flex;align-items:center;gap:8px;' +
          'font-size:13px;cursor:pointer;';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.value = opt.key;
        cb.style.cssText = 'margin:0;';

        if (opt.required) {
          cb.disabled = true;
          cb.title = '必需字段，不可取消';
        }

        const span = document.createElement('span');
        span.textContent = opt.label;
        span.title = opt.key;
        if (opt.required) {
          span.textContent += ' (必需)';
          span.style.cssText = 'color:#d97706;font-weight:600;';
        }

        label.appendChild(cb);
        label.appendChild(span);
        list.appendChild(label);
        checkboxes.push(cb);
      });

      const btns = document.createElement('div');
      btns.style.cssText =
        'display:flex;justify-content:flex-end;gap:10px;margin-top:16px;';

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = '取消导出';
      cancelBtn.style.cssText =
        'padding:6px 14px;font-size:13px;border:1px solid #ccc;' +
        'border-radius:4px;background:#fff;cursor:pointer;';

      const okBtn = document.createElement('button');
      okBtn.textContent = '确认导出';
      okBtn.style.cssText =
        'padding:6px 14px;font-size:13px;border:none;' +
        'border-radius:4px;background:#111;color:#fff;cursor:pointer;';

      btns.appendChild(cancelBtn);
      btns.appendChild(okBtn);
      modal.appendChild(btns);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const cleanup = () => {
        document.body.removeChild(overlay);
      };

      cancelBtn.addEventListener('click', () => {
        cleanup();
        resolve(null);
      });

      okBtn.addEventListener('click', () => {
        const selected = new Set(
          checkboxes
            .filter((cb) => cb.checked)
            .map((cb) => cb.value),
        );
        cleanup();
        resolve(selected);
      });

      // 点击遮罩层空白处取消
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          cleanup();
          resolve(null);
        }
      });
    });
  }

  // 显示导出格式选择模态框，用户勾选后返回选中的格式数组；
  // 取消则返回 null。此对话框与字段选择对话框分离，独立维护，
  // 不影响旧的字段预选逻辑。
  function promptFormatSelection(defaultFormat) {
    return new Promise((resolve) => {
      const formatOptions = [
        { value: EXPORT_FORMATS.SPREADSHEET, label: '通用表格 CSV' },
        { value: EXPORT_FORMATS.NOTION, label: 'Notion CSV' },
        { value: EXPORT_FORMATS.OBSIDIAN, label: 'Obsidian Markdown' },
        { value: EXPORT_FORMATS.JSON, label: '原始 JSON 备份' },
        { value: EXPORT_FORMATS.XLSX, label: 'Excel XLSX' },
      ];

      const defaultSet = new Set(
        defaultFormat === EXPORT_FORMATS.ALL
          ? formatOptions.map((o) => o.value)
          : [defaultFormat],
      );

      const overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;' +
        'background:rgba(0,0,0,0.6);display:flex;' +
        'align-items:center;justify-content:center;z-index:2147483647;';

      const modal = document.createElement('div');
      modal.style.cssText =
        'background:#fff;border-radius:8px;padding:20px;' +
        'max-width:520px;box-shadow:0 4px 20px rgba(0,0,0,0.3);' +
        'font-family:sans-serif;';

      const title = document.createElement('h3');
      title.textContent = '选择要导出的文件格式';
      title.style.cssText =
        'margin:0 0 12px 0;font-size:16px;color:#333;';
      modal.appendChild(title);

      const hint = document.createElement('p');
      hint.textContent =
        '可勾选一个或多个格式，导出时会按顺序下载选中的文件。';
      hint.style.cssText =
        'margin:0 0 16px 0;font-size:12px;color:#666;line-height:1.5;';
      modal.appendChild(hint);

      const list = document.createElement('div');
      list.style.cssText =
        'display:flex;flex-direction:column;gap:8px;';
      modal.appendChild(list);

      const checkboxes = [];
      formatOptions.forEach((opt) => {
        const label = document.createElement('label');
        label.style.cssText =
          'display:flex;align-items:center;gap:10px;' +
          'font-size:14px;cursor:pointer;padding:6px 8px;' +
          'border:1px solid #eee;border-radius:6px;' +
          'transition:background .15s,border-color .15s;';

        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = defaultSet.has(opt.value);
        cb.value = opt.value;
        cb.style.cssText = 'margin:0;width:16px;height:16px;';

        const span = document.createElement('span');
        span.textContent = opt.label;

        label.appendChild(cb);
        label.appendChild(span);
        list.appendChild(label);
        checkboxes.push(cb);
      });

      const btns = document.createElement('div');
      btns.style.cssText =
        'display:flex;justify-content:flex-end;gap:10px;margin-top:16px;';

      const cancelBtn = document.createElement('button');
      cancelBtn.textContent = '取消导出';
      cancelBtn.style.cssText =
        'padding:6px 14px;font-size:13px;border:1px solid #ccc;' +
        'border-radius:4px;background:#fff;cursor:pointer;';

      const okBtn = document.createElement('button');
      okBtn.textContent = '确认导出';
      okBtn.style.cssText =
        'padding:6px 14px;font-size:13px;border:none;' +
        'border-radius:4px;background:#111;color:#fff;cursor:pointer;';

      btns.appendChild(cancelBtn);
      btns.appendChild(okBtn);
      modal.appendChild(btns);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const cleanup = () => {
        document.body.removeChild(overlay);
      };

      cancelBtn.addEventListener('click', () => {
        cleanup();
        resolve(null);
      });

      okBtn.addEventListener('click', () => {
        const selected = new Set(
          checkboxes
            .filter((cb) => cb.checked)
            .map((cb) => cb.value),
        );
        cleanup();
        resolve(selected.size > 0 ? selected : null);
      });

      // 点击遮罩层空白处取消
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          cleanup();
          resolve(null);
        }
      });
    });
  }

  // 询问用户是恢复已有任务还是重新开始。
  // 返回 'resume' 或 'restart'。
  function promptResumeOrRestart(state) {
    return new Promise((resolve) => {
      const completedCount =
        state.items.filter(
          (item) => item.fetchStatus === 'completed',
        ).length;
      const failedCount =
        state.items.filter(
          (item) => item.fetchStatus === 'failed',
        ).length;
      const totalCount = state.items.length;

      const overlay = document.createElement('div');
      overlay.style.cssText =
        'position:fixed;top:0;left:0;width:100vw;height:100vh;' +
        'background:rgba(0,0,0,0.6);display:flex;' +
        'align-items:center;justify-content:center;z-index:2147483647;';

      const modal = document.createElement('div');
      modal.style.cssText =
        'background:#fff;border-radius:8px;padding:24px;' +
        'max-width:520px;box-shadow:0 4px 20px rgba(0,0,0,0.3);' +
        'font-family:sans-serif;';

      const title = document.createElement('h3');
      title.textContent = '检测到已有未完成的导出任务';
      title.style.cssText =
        'margin:0 0 16px 0;font-size:18px;color:#333;';
      modal.appendChild(title);

      const info = document.createElement('p');
      info.textContent =
        `已有 ${totalCount} 条条目（已完成 ${completedCount}，` +
        `失败 ${failedCount}）。\n` +
        '选择“恢复”将继续从上次中断处抓取；\n' +
        '选择“重新开始”将清除旧进度并重新抓取。';
      info.style.cssText =
        'margin:0 0 20px 0;font-size:14px;color:#555;white-space:pre-line;';
      modal.appendChild(info);

      const btns = document.createElement('div');
      btns.style.cssText =
        'display:flex;justify:flex-end;gap:12px;';

      const restartBtn = document.createElement('button');
      restartBtn.textContent = '重新开始';
      restartBtn.style.cssText =
        'padding:8px 20px;font-size:14px;border:1px solid #ccc;' +
        'border-radius:4px;background:#fff;cursor:pointer;';

      const resumeBtn = document.createElement('button');
      resumeBtn.textContent = '恢复导出';
      resumeBtn.style.cssText =
        'padding:8px 20px;font-size:14px;border:none;' +
        'border-radius:4px;background:#111;color:#fff;cursor:pointer;';

      btns.appendChild(restartBtn);
      btns.appendChild(resumeBtn);
      modal.appendChild(btns);
      overlay.appendChild(modal);
      document.body.appendChild(overlay);

      const cleanup = () => {
        document.body.removeChild(overlay);
      };

      restartBtn.addEventListener('click', () => {
        cleanup();
        resolve('restart');
      });

      resumeBtn.addEventListener('click', () => {
        cleanup();
        resolve('resume');
      });

      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          cleanup();
          resolve('resume');
        }
      });
  });
  }

  async function exportAll(
    sourceId,
    selectedMedia,
    mode,
    state,
    format,
  ) {
    const items =
      state.items;

    setOverlayStatus(
      `准备导出...\n` +
      `来源：${sourceId}\n` +
      `类型：${selectedMedia}\n` +
      `状态：${mode}\n` +
      `总条目数：${items.length}`,
    );

    if (!items.length) {
      alert(
        '当前页条目未被识别。请重新从第一页导出，或把页面结构截图发给我继续适配。',
      );

      clearState(
        sourceId,
        selectedMedia,
        mode,
      );

      return;
    }

    // 字段预选：导出前让用户勾选要保留的字段
    const selectedFields =
      await promptFieldSelection();

    if (selectedFields === null) {
      setOverlayStatus('已取消导出。');
      return;
    }

    // 格式预选：导出前让用户勾选要生成的文件格式。
    // 与字段选择对话框分离，独立维护，不影响旧的字段预选逻辑。
    const selectedFormats =
      await promptFormatSelection(format);

    if (selectedFormats === null) {
      setOverlayStatus('已取消导出。');
      return;
    }

    let downloads;
    try {
      downloads =
        createDownloads(
          items,
          selectedMedia,
          mode,
          selectedFields,
        );
    } catch (error) {
      setOverlayStatus(
        `导出被阻止：${String(error?.message || error)}`,
      );
      alert(
        String(error?.message || error),
      );
      return;
    }

    // 根据用户勾选的格式按顺序下载文件。
    const downloadOrder = [
      EXPORT_FORMATS.SPREADSHEET,
      EXPORT_FORMATS.NOTION,
      EXPORT_FORMATS.OBSIDIAN,
      EXPORT_FORMATS.XLSX,
      EXPORT_FORMATS.JSON,
    ];

    for (const fmt of downloadOrder) {
      if (!selectedFormats.has(fmt)) continue;

      if (fmt === EXPORT_FORMATS.SPREADSHEET) {
        triggerDownload(
          downloads.spreadsheet.url,
          downloads.spreadsheet.fileName,
        );
        await sleep(1200);
      } else if (fmt === EXPORT_FORMATS.NOTION) {
        triggerDownload(
          downloads.notion.url,
          downloads.notion.fileName,
        );
        await sleep(1200);
      } else if (fmt === EXPORT_FORMATS.OBSIDIAN) {
        const obsidianFiles = downloads.obsidian.files || [];
        for (const file of obsidianFiles) {
          triggerDownload(file.url, file.fileName);
          await sleep(800);
        }
      } else if (fmt === EXPORT_FORMATS.XLSX) {
        triggerDownload(
          downloads.xlsx.url,
          downloads.xlsx.fileName,
        );
        await sleep(1200);
      } else if (fmt === EXPORT_FORMATS.JSON) {
        triggerDownload(
          downloads.json.url,
          downloads.json.fileName,
        );
      }
    }

    setOverlayStatus(
      `导出完成。\n` +
      `来源：${sourceId}\n` +
      `类型：${selectedMedia}\n` +
      `状态：${mode}\n` +
      `原始条目数：${items.length}\n`,
    );

    const obsidianLinks = (downloads.obsidian.files || [])
        .map(
          (f) =>
            `<a href="${f.url}" download="${f.fileName}" style="display:inline-block;background:#4a3728;color:#fff;text-decoration:none;padding:6px 10px;border-radius:6px;text-align:center;font-size:12px;margin:4px;">重新下载：${f.fileName}</a>`,
        )
        .join("") ||
      `<a href="${downloads.obsidian.url}" download="${downloads.obsidian.fileName}" style="display:inline-block;background:#4a3728;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">重新下载 Obsidian Markdown</a>`;

    setOverlayActions(`
      <div style="display:flex;flex-direction:column;gap:8px;">
        <a href="${downloads.notion.url}"
           download="${downloads.notion.fileName}"
           style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          重新下载 Notion CSV
        </a>

        <a href="${downloads.spreadsheet.url}"
           download="${downloads.spreadsheet.fileName}"
           style="display:inline-block;background:#42bd56;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          重新下载通用 CSV
        </a>

        ${obsidianLinks}

        <a href="${downloads.xlsx.url}"
           download="${downloads.xlsx.fileName}"
           style="display:inline-block;background:#0078d4;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          重新下载 Excel XLSX
        </a>

        <a href="${downloads.json.url}"
           download="${downloads.json.fileName}"
           style="display:inline-block;background:#2d8cf0;color:#fff;text-decoration:none;padding:8px 12px;border-radius:6px;text-align:center;">
          重新下载原始 JSON
        </a>
      </div>
    `);

    clearState(
      sourceId,
      selectedMedia,
      mode,
    );
  }

  async function runExport() {
    const currentStart =
      getCurrentStart();

    const payload =
      getExportPayloadFromUrl();

    const sourceId =
      payload.sourceId;

    const selectedMedia =
      payload.media;

    const mode =
      payload.mode;

    const format =
      payload.format;

    if (
      !sourceId ||
      !selectedMedia ||
      !mode
    ) {
      alert(
        '无法识别当前导出上下文',
      );

      return;
    }

    let state =
      loadState(
        sourceId,
        selectedMedia,
        mode,
      );

    // 第一页断点恢复：如果已存在同一 sourceId、media、mode 的未完成任务，
    // 提供恢复或重新开始的选择，不自动清空已有进度。
    if (!state) {
      state =
        createNewState(
          sourceId,
          selectedMedia,
          mode,
        );

      saveState(
        sourceId,
        selectedMedia,
        mode,
        state,
      );
    } else if (
      currentStart === 0 &&
      state.items.length > 0
    ) {
      const choice =
        await promptResumeOrRestart(
          state,
        );

      if (choice === 'restart') {
        clearState(
          sourceId,
          selectedMedia,
          mode,
        );
        state =
          createNewState(
            sourceId,
            selectedMedia,
            mode,
          );
        saveState(
          sourceId,
          selectedMedia,
          mode,
          state,
        );
      }
      // 选择 'resume' 时保留现有 state，不做任何清空操作
    }

    if (
      !Array.isArray(
        state.visitedStarts,
      ) ||
      !Array.isArray(
        state.items,
      )
    ) {
      state =
        createNewState(
          sourceId,
          selectedMedia,
          mode,
        );

      saveState(
        sourceId,
        selectedMedia,
        mode,
        state,
      );
    }

    if (
      state.visitedStarts
        .includes(currentStart)
    ) {
      const nextPageUrl =
        getNextPageUrl(
          state.runId,
          selectedMedia,
          mode,
          format,
          sourceId,
        );

      if (nextPageUrl) {
        setOverlayStatus(
          `检测到当前页已处理过，准备跳到下一页...\n当前 start=${currentStart}`,
        );

        location.href =
          nextPageUrl;

        return;
      }

      await exportAll(
        sourceId,
        selectedMedia,
        mode,
        state,
        format,
      );

      return;
    }

    setOverlayStatus(
      `正在抓取列表页...\n` +
      `来源：${sourceId}\n` +
      `类型：${selectedMedia}\n` +
      `状态：${mode}\n` +
      `当前 start=${currentStart}`,
    );

    const pageItems =
      selectedMedia === 'note'
        ? parseNoteItems(mode)
        : parseCurrentPageItems(
            selectedMedia,
            mode,
          );

    if (!pageItems.length) {
      // 第一页且未识别到任何条目：页面结构已变更、需要登录或无日记，
      // 不得静默导出空文件，给出明确错误并保留 state 以便用户检查。
      if (currentStart === 0) {
        setOverlayStatus(
          `第一页未识别到任何条目，可能页面结构已变更或需要登录。\n` +
          `来源：${sourceId}\n` +
          `类型：${selectedMedia}\n` +
          `状态：${mode}`,
        );

        alert(
          `未识别到当前页条目：${selectedMedia}/${mode}/start=${currentStart}.\n` +
          `可能原因：页面结构已变更、需要登录、或当前没有日记。\n` +
          `已停止导出，请检查页面后重试。`,
        );

        // 不清空 state，保留可能的旧数据
        return;
      }

      // 非第一页且未识别到条目：视为最后一页，导出已有数据
      if (
        Array.isArray(state.items) && state.items.length > 0
      ) {
        setOverlayStatus(
          `当前页未识别到条目，但前面已累计 ${state.items.length} 条。\n` +
          `停止继续翻页，直接导出已有数据。`,
        );

        await exportAll(
          sourceId,
          selectedMedia,
          mode,
          state,
          format,
        );

        return;
      }

      setOverlayStatus(
        `当前页没有识别到条目，已停止导出。\n` +
        `来源：${sourceId}\n` +
        `类型：${selectedMedia}\n` +
        `状态：${mode}\n` +
        `start=${currentStart}`,
      );

      alert(
        `未识别到当前页条目：${selectedMedia}/${mode}/start=${currentStart}。已停止继续翻页。`,
      );

      clearState(
        sourceId,
        selectedMedia,
        mode,
      );

      return;
    }
    // 逐条恢复：以 media + subjectId 作为稳定唯一键，将当前页条目
    // 与持久化 state 合并。已完成条目直接复用，不再请求详情页；
    // failed 条目可重新请求；pending 条目继续执行。
    const stateItemMap = new Map();
    state.items.forEach((item) => {
      stateItemMap.set(
        `${item.media}:${item.subjectId}`,
        item,
      );
    });

    // 已完成条目直接复用，无需重新抓取详情页
    const reusedItems = [];
    const itemsToFetch = [];

    pageItems.forEach((pageItem) => {
      const key = `${pageItem.media}:${pageItem.subjectId}`;
      const existing = stateItemMap.get(key);

      if (existing && existing.fetchStatus === 'completed') {
        // 已完成，直接复用，不丢失已抓取的详情数据
        reusedItems.push(existing);
      } else {
        // 未完成（新条目 / failed / pending），需要抓取或重试
        itemsToFetch.push(pageItem);
      }
    });

    // 定义逐条检查点回调：每条条目抓取后立即合并进状态并持久化
    const newlyEnriched =
      await enrichItemsSequentially(
        itemsToFetch,
        async (currentBatch) => {
          mergeItemsIntoState(
            state,
            currentBatch,
          );

          saveState(
            sourceId,
            selectedMedia,
            mode,
            state,
          );
        },
      );

    // 合并已复用和新抓取的条目
    const enrichedItems = [
      ...reusedItems,
      ...newlyEnriched,
    ];

    state.visitedStarts.push(
      currentStart,
    );

    // 最终合并，确保所有条目都已入状态（去重，安全）
    mergeItemsIntoState(
      state,
      enrichedItems,
    );

    saveState(
      sourceId,
      selectedMedia,
      mode,
      state,
    );

    const nextPageUrl =
      getNextPageUrl(
        state.runId,
        selectedMedia,
        mode,
        format,
        sourceId,
      );

    if (nextPageUrl) {
      setOverlayStatus(
        `当前页完成。\n` +
        `已累计条目：${state.items.length}\n` +
        `准备跳转下一页...`,
      );

      location.href =
        nextPageUrl;

      return;
    }

    await exportAll(
      sourceId,
      selectedMedia,
      mode,
      state,
      format,
    );
  }

  if (isHomepage()) {
    injectHomepageLinks();
  }

  if (
    isDoulistPage() &&
    !isExportMode()
  ) {
    injectDoulistLinks();
  }

  if (
    isNoteListPage() &&
    !isExportMode()
  ) {
    injectNoteLinks();
  }

  if (
    isSupportedExportPage() &&
    isExportMode()
  ) {
    runExport()
      .catch((error) => {
        console.error(
          '[豆瓣书影音目录导出] 运行失败：',
          error,
        );

        setOverlayStatus(
          `运行失败：\n${String(
            error?.message ||
            error,
          )}`,
        );

        alert(
          '脚本运行失败，请打开控制台查看错误',
        );
      });
  }
})();
