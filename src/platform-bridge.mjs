// 平台桥接层：同一份核心代码同时运行在油猴/脚本猫（Userscript）与 Chrome/Edge MV3 扩展环境。
// 本模块不依赖 DOM，可在 Node 单测与浏览器环境中直接运行。

export const EXT_FETCH_MESSAGE_TYPE = 'DBX_FETCH_TEXT';

/**
 * 判断当前是否运行在 Chrome / Edge MV3 浏览器扩展的 Content Script 环境中。
 */
export function isExtensionRuntime(env = globalThis) {
  try {
    const rt = env && env.chrome && env.chrome.runtime;
    return Boolean(rt && typeof rt.id === 'string' && rt.id.length > 0 && typeof rt.sendMessage === 'function');
  } catch (_) {
    return false;
  }
}

/**
 * 读取扩展 manifest 版本号；非扩展环境返回 fallback。
 */
export function getExtensionVersion(fallback = '', env = globalThis) {
  try {
    if (!isExtensionRuntime(env)) return fallback;
    const manifest = typeof env.chrome.runtime.getManifest === 'function'
      ? env.chrome.runtime.getManifest()
      : null;
    return (manifest && manifest.version) || fallback;
  } catch (_) {
    return fallback;
  }
}

/**
 * 通过扩展后台 Service Worker 代发带 Cookie 或匿名的 HTTP GET 请求，
 * 绕开跨子域 CORS 限制（如 www.douban.com -> book/movie/music.douban.com）。
 * 返回形状与错误信息契约和 GM_xmlhttpRequest 路径完全对齐。
 */
export function sendExtensionFetch(options, env = globalThis) {
  const {
    url,
    timeoutMs = 25000,
    anonymous = false,
    headers = {},
  } = options || {};

  return new Promise((resolve, reject) => {
    if (!isExtensionRuntime(env)) {
      reject(new Error('extension runtime unavailable'));
      return;
    }
    const runtime = env.chrome.runtime;
    const payload = {
      type: EXT_FETCH_MESSAGE_TYPE,
      url: String(url || ''),
      timeoutMs: Number(timeoutMs) || 25000,
      anonymous: Boolean(anonymous),
      headers: headers && typeof headers === 'object' ? headers : {},
    };

    const handleResponse = (res) => {
      const lastErr = runtime.lastError;
      if (lastErr) {
        reject(new Error(lastErr.message || 'extension message error'));
        return;
      }
      if (!res || typeof res !== 'object') {
        reject(new Error('extension empty response'));
        return;
      }
      if (!res.ok) {
        if (res.timeout) {
          reject(new Error('extension fetch timeout'));
          return;
        }
        const status = Number(res.status) || 0;
        if (status > 0) {
          const retry = res.retryAfter ? ` retry-after:${res.retryAfter}` : '';
          reject(Object.assign(new Error(`HTTP ${status}${retry}`), { httpStatus: status }));
          return;
        }
        reject(new Error(res.error || 'extension fetch error'));
        return;
      }
      resolve({
        status: Number(res.status) || 200,
        text: String(res.text || ''),
        retryAfter: res.retryAfter || '',
        finalUrl: res.finalUrl || payload.url,
      });
    };

    try {
      const maybePromise = runtime.sendMessage(payload, handleResponse);
      // 某些浏览器/polyfilled runtime 在回调外还会返回 Promise，防止 unhandled rejection
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch (err) {
      reject(err instanceof Error ? err : new Error(String(err || 'extension sendMessage error')));
    }
  });
}

/**
 * 扩展后台 Service Worker 侧的 URL 白名单校验（与 manifest host_permissions 对齐）。
 */
export function isAllowedExtensionFetchUrl(rawUrl) {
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
