(() => {
  const verEl = document.getElementById('ext-version');
  if (verEl && typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.getManifest === 'function') {
    const ver = chrome.runtime.getManifest().version;
    if (ver) verEl.textContent = 'v' + ver;
  }
})();
