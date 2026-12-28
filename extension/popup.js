import {
  EXT_OPEN_PANEL_MESSAGE_TYPE,
  classifyDoubanTabUrl,
  formatExtensionVersion,
} from '../src/extension-popup-logic.mjs';

function renderStatus(info) {
  const card = document.getElementById('status-card');
  const badge = document.getElementById('status-badge');
  const hint = document.getElementById('status-hint');
  const openBtn = document.getElementById('btn-open-panel');
  const homeBtn = document.getElementById('btn-open-home');

  if (badge) badge.textContent = info.badge;
  if (hint) hint.textContent = info.hint;
  if (card) card.classList.toggle('supported', Boolean(info.supported));
  if (openBtn) openBtn.classList.toggle('hidden', !info.canOpenPanel);
  if (homeBtn) {
    homeBtn.className = info.canOpenPanel ? 'btn-secondary' : 'btn-primary';
  }
}

function showActionMessage(text, isError = false) {
  const msgEl = document.getElementById('action-msg');
  if (!msgEl) return;
  msgEl.textContent = text;
  msgEl.classList.remove('hidden');
  msgEl.classList.toggle('err', Boolean(isError));
}

function initPopup() {
  const verEl = document.getElementById('ext-version');
  const fallbackVer = typeof __DBX_VERSION__ !== 'undefined' ? __DBX_VERSION__ : '';
  if (verEl) {
    let manifestVer = '';
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
        manifestVer = chrome.runtime.getManifest().version || '';
      }
    } catch (_) {}
    verEl.textContent = formatExtensionVersion(manifestVer, fallbackVer);
  }

  let activeTabId = null;

  const openBtn = document.getElementById('btn-open-panel');
  if (openBtn) {
    openBtn.addEventListener('click', () => {
      if (activeTabId === null || typeof chrome === 'undefined' || !chrome.tabs || !chrome.tabs.sendMessage) {
        showActionMessage('未检测到可通信的豆瓣标签页，请刷新页面后重试。', true);
        return;
      }
      chrome.tabs.sendMessage(activeTabId, { type: EXT_OPEN_PANEL_MESSAGE_TYPE }, (resp) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          showActionMessage('浮窗尚未注入，请刷新当前豆瓣页面后再试。', true);
          return;
        }
        if (resp && resp.ok) {
          showActionMessage('已为您展开并定位页面导出浮窗。', false);
        } else {
          showActionMessage('请刷新当前豆瓣页面以加载导出浮窗。', true);
        }
      });
    });
  }

  if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.query === 'function') {
    try {
      chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
        const tab = Array.isArray(tabs) && tabs[0] ? tabs[0] : null;
        activeTabId = tab && typeof tab.id === 'number' ? tab.id : null;
        const info = classifyDoubanTabUrl(tab && tab.url ? tab.url : '');
        renderStatus(info);
      });
      return;
    } catch (_) {}
  }

  renderStatus(classifyDoubanTabUrl(''));
}

initPopup();
