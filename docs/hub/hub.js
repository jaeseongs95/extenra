'use strict';
(function initAddonHub() {
  function detectBrowserEnv(ua) {
    const s = String(ua || '');
    // iOS Chromium/Firefox/Edge (CriOS/FxiOS/EdgiOS) share WebKit Userscripts constraints,
    // so they intentionally stay routed to the Safari-safe Curated All-in-One channel.
    const isSafari = /Safari\//i.test(s) && !/Chrome\/|Chromium\/|Edg\/|Firefox\/|OPR\//i.test(s);
    const isMobile = /iPhone|iPad|iPod|Android/i.test(s);
    return { isSafari, isMobile };
  }

  function applyHubRouting(doc, nav) {
    const env = detectBrowserEnv(nav && nav.userAgent);
    const badge = doc.getElementById('hub-env-badge');
    const safariNotice = doc.getElementById('hub-safari-notice');
    const modularSection = doc.getElementById('hub-remote-modular');
    const modularBtn = doc.getElementById('btn-modular-lib');

    if (badge) {
      badge.textContent = env.isSafari
        ? 'Safari detected — Curated All-in-One Recommended'
        : env.isMobile
          ? 'Mobile browser detected — Remote Web Ready'
          : 'Desktop / Chromium / Firefox — All Channels Available';
    }
    if (env.isSafari) {
      if (safariNotice) safariNotice.removeAttribute('hidden');
      if (modularSection) {
        modularSection.setAttribute('hidden', '');
        modularSection.setAttribute('aria-hidden', 'true');
      }
      if (modularBtn) {
        modularBtn.setAttribute('aria-disabled', 'true');
        modularBtn.setAttribute('aria-hidden', 'true');
        modularBtn.setAttribute('tabindex', '-1');
        if (typeof modularBtn.removeAttribute === 'function') modularBtn.removeAttribute('href');
      }
    }
    return env;
  }

  if (typeof document !== 'undefined' && typeof navigator !== 'undefined') {
    applyHubRouting(document, navigator);
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { detectBrowserEnv, applyHubRouting };
  }
})();
