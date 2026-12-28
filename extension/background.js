// Chrome / Edge MV3 Service Worker：仅负责为豆瓣页面 Content Script 代发跨域 GET 请求。
// 不收集、不上传任何用户数据；仅放行豆瓣主站与子域（及只读更新源）。

import { decodeHtmlBytes } from '../src/text-encoding.mjs';

const EXT_FETCH_MESSAGE_TYPE = 'DBX_FETCH_TEXT';

function isAllowedUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ''));
    if (parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'douban.com' ||
      host.endsWith('.douban.com') ||
      host === 'raw.githubusercontent.com' ||
      host === 'cdn.jsdelivr.net'
    );
  } catch (_) {
    return false;
  }
}

async function handleFetchText(msg) {
  const url = String((msg && msg.url) || '');
  if (!isAllowedUrl(url)) {
    return { ok: false, error: 'Blocked by extension host allowlist: ' + url };
  }

  const timeoutMs = Math.max(1000, Math.min(60000, Number(msg && msg.timeoutMs) || 25000));
  const anonymous = Boolean(msg && msg.anonymous);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const reqHeaders = {};
  if (msg && msg.headers && typeof msg.headers === 'object') {
    for (const [k, v] of Object.entries(msg.headers)) {
      if (typeof v === 'string' && /^(accept|accept-language|cache-control)$/i.test(k)) {
        reqHeaders[k] = v;
      }
    }
  }

  try {
    const resp = await fetch(url, {
      method: 'GET',
      credentials: anonymous ? 'omit' : 'include',
      cache: anonymous ? 'no-store' : 'default',
      headers: reqHeaders,
      signal: controller.signal,
    });
    const retryAfter = resp.headers.get('Retry-After') || '';
    if (!resp.ok) {
      return {
        ok: false,
        status: resp.status,
        retryAfter,
        error: `HTTP ${resp.status}`,
      };
    }
    const buf = await resp.arrayBuffer();
    const decoded = decodeHtmlBytes(
      new Uint8Array(buf),
      resp.headers.get('Content-Type') || ''
    );
    const text = decoded.text;
    return {
      ok: true,
      status: resp.status,
      text,
      charset: decoded.charset,
      retryAfter,
      finalUrl: resp.url || url,
    };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, timeout: true, error: 'extension fetch timeout' };
    }
    return {
      ok: false,
      error: String((err && err.message) || err || 'network error'),
    };
  } finally {
    clearTimeout(timer);
  }
}

if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== EXT_FETCH_MESSAGE_TYPE) return false;
    handleFetchText(message)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: String((err && err.message) || err) }));
    return true;
  });
}
