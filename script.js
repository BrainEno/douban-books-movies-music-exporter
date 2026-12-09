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
  const RATE_LIMIT_MS = 900;
  const RETRY_TIMES = 2;
  const REQUEST_TIMEOUT_MS = 20000;
  const DOWNLOAD_URL_KEEP_MS = 5 * 60 * 1000;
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
  };

  const EXPORT_FORMATS = {
    ALL: 'all',
    SPREADSHEET: 'spreadsheet',
    NOTION: 'notion',
    JSON: 'json',
  };

  const ACTIVE_OBJECT_URLS = [];

  function qs(selector, root = document) {
    return root.querySelector(selector);
  }

  function qsa(selector, root = document) {
    return Array.from(root.querySelectorAll(selector));
  }

  function normalizeText(text) {
    return String(text || '')
      // 清理 Unicode 替换字符（乱码标记）
      .replace(/\uFFFD/g, '')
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

  function isSupportedExportPage() {
    return isMediaListPage() || isDoulistPage();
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
    return 'mixed';
  }

  function getListModeFromUrl() {
    if (isDoulistPage()) return 'doulist';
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

  function loadState(sourceId, media, mode) {
    const raw = sessionStorage.getItem(getStorageKey(sourceId, media, mode));
    if (!raw) return null;
    try {
      return JSON.parse(raw);
    } catch (error) {
      console.error('[豆瓣目录导出] 读取状态失败：', error);
      return null;
    }
  }

  function saveState(sourceId, media, mode, state) {
    sessionStorage.setItem(getStorageKey(sourceId, media, mode), JSON.stringify(state));
  }

  function clearState(sourceId, media, mode) {
    sessionStorage.removeItem(getStorageKey(sourceId, media, mode));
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
        <option value="all" selected>全部导出（表格 CSV + Notion CSV + JSON）</option>
        <option value="spreadsheet">只导出通用表格 CSV</option>
        <option value="notion">只导出 Notion CSV</option>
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
        <option value="all" selected>全部导出（表格 CSV + Notion CSV + JSON）</option>
        <option value="spreadsheet">只导出通用表格 CSV</option>
        <option value="notion">只导出 Notion CSV</option>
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
              reject(
                new Error(`HTTP ${response.status}`),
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
      })
        .then((resp) => {
          if (!resp.ok) {
            throw new Error(
              `HTTP ${resp.status}`,
            );
          }

          return resp.text();
        })
        .then(resolve)
        .catch(reject);
    });
  }

  async function fetchWithRetry(url, attempt = 0) {
    try {
      return await httpGetText(url);
    } catch (error) {
      if (attempt < RETRY_TIMES) {
        await sleep(
          RATE_LIMIT_MS * (attempt + 1),
        );

        return fetchWithRetry(
          url,
          attempt + 1,
        );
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

    const title =
      normalizeText(
        qs(
          '#wrapper h1 span',
          doc,
        )?.textContent ||
        qs(
          'h1 span',
          doc,
        )?.textContent ||
        qs(
          'h1',
          doc,
        )?.textContent ||
        // 音乐/条目页面备选：尝试从 h1 中的链接文本提取
        qs(
          'h1 a',
          doc,
        )?.textContent ||
        item.title,
      ) ||
      item.title;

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
    };
  }

  async function enrichItem(item) {
    try {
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

      return parseDetailByMedia(
        item.media,
        item,
        doc,
      );
    } catch (error) {
      return {
        ...item,
        fetchStatus:
          'failed',
        fetchError:
          String(
            error?.message ||
            error ||
            'unknown error',
          ),
      };
    }
  }

  async function enrichItemsSequentially(
    items,
  ) {
    const enriched = [];

    for (
      let i = 0;
      i < items.length;
      i++
    ) {
      const current =
        items[i];

      setOverlayStatus(
        `正在抓取详情页...\n` +
        `分类：${current.media}\n` +
        `当前页进度：${i + 1}/${items.length}\n` +
        `标题：${current.title || current.subjectId}`,
      );

      const detailItem =
        await enrichItem(current);

      enriched.push(
        detailItem,
      );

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

    const escaped =
      normalized.replaceAll(
        '"',
        '""',
      );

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
      // 已移除 BOM（\uFEFF），防止 Notion 将首列表头粘连导致所有字段挤在一列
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

  function buildSpreadsheetRows(items) {
    return items.map(
      (item) => ({
        mediaType:
          item.media,
        status:
          item.status,
        title:
          item.title,
        creators:
          item.creators,
        author:
          item.author,
        countryOrRegion:
          item.countryOrRegion,
        doubanRating:
          item.doubanRating,
        myRating:
          item.myRating,
        markedAt:
          item.markedAt,
        dateText:
          item.dateText,
        year:
          item.year,
        publisherOrStudio:
          item.publisherOrStudio,
        identifier:
          item.identifier,
        price:
          item.price,
        genre:
          item.genre,
        comment:
          item.comment,
        summary:
          item.summary,
        cover:
          item.cover,
        link:
          item.link,
        subjectId:
          item.subjectId,
        fetchStatus:
          item.fetchStatus,
        fetchError:
          item.fetchError,
        rawInfo:
          JSON.stringify(
            item.rawInfo ||
            {},
          ),
      }),
    );
  }

  function buildNotionRows(items) {
    return items.map(
      (item) => ({
        Name:
          item.title,
        'Media Type':
          item.media,
        Status:
          item.status,
        Creator:
          item.creators,
        Author:
          item.author,
        'Country / Region':
          item.countryOrRegion,
        'Archive Sort Creator':
          item.creators,
        'Archive Sort Country':
          item.countryOrRegion,
        'Archive Sort Year':
          item.year,
        'Douban Rating':
          item.doubanRating,
        'My Rating':
          item.myRating,
        'Marked At':
          item.markedAt,
        'Release / Publish Date':
          item.dateText,
        Year:
          item.year,
        'Publisher / Studio / Label':
          item.publisherOrStudio,
        Identifier:
          item.identifier,
        Price:
          item.price,
        Genre:
          item.genre,
        Comment:
          item.comment,
        Summary:
          item.summary,
        'Cover URL':
          item.cover,
        'Douban URL':
          item.link,
        'Subject ID':
          item.subjectId,
        'Raw Info':
          JSON.stringify(
            item.rawInfo ||
            {},
          ),
      }),
    );
  }

  const SPREADSHEET_HEADERS = [
    { key: 'mediaType', label: '类型' },
    { key: 'status', label: '标记状态' },
    { key: 'title', label: '标题' },
    { key: 'creators', label: '创作者' },
    { key: 'author', label: '作者' },
    { key: 'countryOrRegion', label: '国家/地区' },
    { key: 'doubanRating', label: '豆瓣评分' },
    { key: 'myRating', label: '我的评分' },
    { key: 'markedAt', label: '标记日期' },
    { key: 'dateText', label: '发行/出版日期' },
    { key: 'year', label: '年份' },
    { key: 'publisherOrStudio', label: '出版社/片源地区/厂牌' },
    { key: 'identifier', label: 'ISBN/条形码/IMDb' },
    { key: 'price', label: '定价' },
    { key: 'genre', label: '流派/类型' },
    { key: 'comment', label: '简评' },
    { key: 'summary', label: '摘要' },
    { key: 'cover', label: '封面链接' },
    { key: 'link', label: '条目链接' },
    { key: 'subjectId', label: '条目ID' },
    { key: 'fetchStatus', label: '抓取状态' },
    { key: 'fetchError', label: '抓取错误' },
    { key: 'rawInfo', label: '原始信息' },
  ];

  const NOTION_HEADERS = [
    { key: 'Name', label: 'Name' },
    { key: 'Media Type', label: 'Media Type' },
    { key: 'Status', label: 'Status' },
    { key: 'Creator', label: 'Creator' },
    { key: 'Author', label: 'Author' },
    { key: 'Country / Region', label: 'Country / Region' },
    { key: 'Archive Sort Creator', label: 'Archive Sort Creator' },
    { key: 'Archive Sort Country', label: 'Archive Sort Country' },
    { key: 'Archive Sort Year', label: 'Archive Sort Year' },
    { key: 'Douban Rating', label: 'Douban Rating' },
    { key: 'My Rating', label: 'My Rating' },
    { key: 'Marked At', label: 'Marked At' },
    { key: 'Release / Publish Date', label: 'Release / Publish Date' },
    { key: 'Year', label: 'Year' },
    { key: 'Publisher / Studio / Label', label: 'Publisher / Studio / Label' },
    { key: 'Identifier', label: 'Identifier' },
    { key: 'Price', label: 'Price' },
    { key: 'Genre', label: 'Genre' },
    { key: 'Comment', label: 'Comment' },
    { key: 'Summary', label: 'Summary' },
    { key: 'Cover URL', label: 'Cover URL' },
    { key: 'Douban URL', label: 'Douban URL' },
    { key: 'Subject ID', label: 'Subject ID' },
    { key: 'Raw Info', label: 'Raw Info' },
  ];

  function filterHeaders(
    headers,
    selectedFields,
  ) {
    if (!selectedFields || selectedFields.size === 0) {
      return headers;
    }

    return headers.filter(
      (h) => selectedFields.has(h.key),
    );
  }

  function createDownloads(
    items,
    selectedMedia,
    mode,
    selectedFields,
  ) {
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
      filterHeaders(
        SPREADSHEET_HEADERS,
        selectedFields,
      );

    const notionHeaders =
      filterHeaders(
        NOTION_HEADERS,
        selectedFields,
      );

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

      json: {
        fileName:
          `${base}.json`,
        url:
          createBlobUrl(
            rawJsonText,
            'application/json;charset=utf-8;',
          ),
      },
    };
  }

  // 合并两套表头，去重 key，用于字段选择界面展示
  function collectFieldOptions() {
    const seen = new Set();
    const options = [];

    const add = (headers) => {
      headers.forEach((h) => {
        if (!seen.has(h.key)) {
          seen.add(h.key);
          options.push({
            key: h.key,
            label: h.label,
          });
        }
      });
    };

    add(SPREADSHEET_HEADERS);
    add(NOTION_HEADERS);

    return options;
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
        '取消勾选不需要的字段，可让导出的 CSV 更简洁。未勾选的字段将不出现在表格中。';
      hint.style.cssText =
        'margin:0 0 16px 0;font-size:13px;color:#666;';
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

        const span = document.createElement('span');
        span.textContent = opt.label;
        span.title = opt.key;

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

    const downloads =
      createDownloads(
        items,
        selectedMedia,
        mode,
        selectedFields,
      );

    if (
      format === EXPORT_FORMATS.SPREADSHEET ||
      format === EXPORT_FORMATS.ALL
    ) {
      triggerDownload(
        downloads.spreadsheet.url,
        downloads.spreadsheet.fileName,
      );

      await sleep(1200);
    }

    if (
      format === EXPORT_FORMATS.NOTION ||
      format === EXPORT_FORMATS.ALL
    ) {
      triggerDownload(
        downloads.notion.url,
        downloads.notion.fileName,
      );

      await sleep(1200);
    }

    if (
      format === EXPORT_FORMATS.JSON ||
      format === EXPORT_FORMATS.ALL
    ) {
      triggerDownload(
        downloads.json.url,
        downloads.json.fileName,
      );
    }

    setOverlayStatus(
      `导出完成。\n` +
      `来源：${sourceId}\n` +
      `类型：${selectedMedia}\n` +
      `状态：${mode}\n` +
      `原始条目数：${items.length}\n`,
    );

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

    if (
      currentStart === 0 ||
      !state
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
      parseCurrentPageItems(
        selectedMedia,
        mode,
      );

    if (!pageItems.length) {
      if (
        Array.isArray(
          state.items,
        ) &&
        state.items.length > 0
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

    const enrichedItems =
      await enrichItemsSequentially(
        pageItems,
      );

    state.visitedStarts.push(
      currentStart,
    );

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
