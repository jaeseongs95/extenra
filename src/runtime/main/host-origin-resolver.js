'use strict';
const { DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');

/**
 * HostOriginResolver: Session/Surface Isolation + Per-Document-Generation Navigation Pinning.
 *
 * - Zero dependency on private Antigravity internals (`_activeLsPort`, `LS_RESTART_EXIT_CODE = 42`).
 * - Enforces defaultSession isolation when `defaultSessionOnly !== false` (excludes scriptJail,
 *   SSH remote, captureWindow, persist:hub-browser-*).
 * - Rejects `about:blank`, `data:`, `javascript:`, subframes (`senderFrame !== mainFrame || parent || detached`).
 * - Pins top-frame origin per `webContents.id` and rotates `docGenId` + CSPRNG `claimNonce` on every
 *   non-same-document main-frame navigation (naturally absorbing Language Server port rotations).
 * - Preserves HostProfile `allowedUrlProtocols` / `allowedUrlHosts` compatibility (`TC-007`).
 */

const crypto = require('node:crypto');

const DEFAULT_ALLOWED_PROTOCOLS = Object.freeze(['http:', 'https:']);
const DEFAULT_ALLOWED_HOSTS = Object.freeze(['127.0.0.1', 'localhost', '::1', '[::1]']);
const DEFAULT_EXCLUDED_PROTOCOLS = Object.freeze(['data:', 'about:', 'javascript:', 'devtools:', 'file:', 'chrome:', 'chrome-extension:']);

function normalizeHostEntry(h) {
  return String(h || '').trim().toLowerCase().replace(/^\[|]$/g, '');
}

/**
 * Checks whether allowed renderer url.
 *
 * @param {string} rawUrl
 * @param {Record<string, unknown>} [opts]
 * @returns {boolean}
 */
function isAllowedRendererUrl(rawUrl, opts = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  const parsed = URL.parse(rawUrl);
  if (!parsed || parsed.username || parsed.password) return false;

  const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
  const rawExcluded = own(opts, 'excludedUrlProtocols');
  const excluded = new Set(
    (Array.isArray(rawExcluded) ? rawExcluded : DEFAULT_EXCLUDED_PROTOCOLS).map((p) =>
      String(p || '').toLowerCase()
    )
  );
  const proto = String(parsed.protocol || '').toLowerCase();
  if (excluded.has(proto)) return false;

  const rawAllowedProtocols = own(opts, 'allowedUrlProtocols');
  const allowedProtocols = new Set(
    (Array.isArray(rawAllowedProtocols) && rawAllowedProtocols.length > 0
      ? rawAllowedProtocols
      : DEFAULT_ALLOWED_PROTOCOLS
    ).map((p) => String(p || '').toLowerCase())
  );
  if (!allowedProtocols.has(proto)) return false;

  const rawAllowedHosts = own(opts, 'allowedUrlHosts');
  const allowedHosts = new Set(
    (Array.isArray(rawAllowedHosts) && rawAllowedHosts.length > 0
      ? rawAllowedHosts
      : DEFAULT_ALLOWED_HOSTS
    ).map(normalizeHostEntry)
  );
  const host = normalizeHostEntry(parsed.hostname);
  if (!host || !allowedHosts.has(host)) return false;

  // Optional strict windowOrigin scheme+hostname check (allows dynamic loopback port when windowOrigin has no port)
  const strictWindowOrigin = own(opts, 'strictWindowOrigin');
  const windowOrigin = own(opts, 'windowOrigin');
  const devUrlOrigin = own(opts, 'devUrlOrigin');
  if (strictWindowOrigin && typeof windowOrigin === 'string' && windowOrigin) {
    const expected = URL.parse(windowOrigin);
    if (!expected) return false;
    let allowDevOrigin = null;
    if (devUrlOrigin) {
      const parsedDev = URL.parse(devUrlOrigin);
      if (!parsedDev) return false;
      allowDevOrigin = parsedDev.origin;
    }
    const matchesDev = Boolean(allowDevOrigin && parsed.origin === allowDevOrigin);
    const matchesWindowOrigin =
      parsed.protocol === expected.protocol &&
      normalizeHostEntry(parsed.hostname) === normalizeHostEntry(expected.hostname) &&
      (!expected.port || parsed.port === expected.port);
    if (!matchesWindowOrigin && !matchesDev) return false;
  }

  return true;
}

/**
 * Creates the per-`webContents` origin resolver, document-generation nonce tracker, and IPC frame verifier.
 *
 * @param {{ profile?: Record<string, unknown>, getDefaultSession?: () => object | null, devUrl?: string | null, recordDiag?: Function }} [options]
 * @returns {Record<string, Function>}
 */
function createHostOriginResolver({
  profile = {},
  getDefaultSession = () => null,
  devUrl = null,
  recordDiag = () => {},
} = {}) {
  const statesByWcId = new Map();

  let devUrlOrigin = null;
  if (typeof devUrl === 'string' && devUrl.trim()) {
    const parsedDev = URL.parse(devUrl.trim());
    devUrlOrigin = parsedDev ? parsedDev.origin : null;
  }

  const ownProf = (k) => (profile && typeof profile === 'object' && Object.hasOwn(profile, k) ? profile[k] : undefined);
  const urlOpts = {
    allowedUrlProtocols: ownProf('allowedUrlProtocols') || DEFAULT_ALLOWED_PROTOCOLS,
    allowedUrlHosts: ownProf('allowedUrlHosts') || DEFAULT_ALLOWED_HOSTS,
    excludedUrlProtocols: ownProf('excludedUrlProtocols') || DEFAULT_EXCLUDED_PROTOCOLS,
    windowOrigin: ownProf('windowOrigin') || null,
    strictWindowOrigin: Boolean(ownProf('strictWindowOrigin')),
    devUrlOrigin,
  };

  function getOrCreateState(wcId) {
    let st = statesByWcId.get(wcId);
    if (!st) {
      st = {
        docGenId: 0,
        pinnedOrigin: null,
        pinnedUrl: null,
        activeNonce: null,
        claimedGenId: 0,
      };
      statesByWcId.set(wcId, st);
    }
    return st;
  }

  function isSessionAllowed(contents) {
    if (!contents) return false;
    if (ownProf('defaultSessionOnly') === false) return true;
    const defaultSes = getDefaultSession();
    if (!defaultSes) return false;
    return contents.session === defaultSes;
  }

  function rotateGeneration(wcId, nextUrl) {
    const st = getOrCreateState(wcId);
    st.docGenId += 1;
    st.claimedGenId = 0;
    st.activeNonce = null;
    st.pinnedOrigin = null;
    st.pinnedUrl = null;

    if (isAllowedRendererUrl(nextUrl, urlOpts)) {
      const parsed = URL.parse(nextUrl);
      if (parsed) {
        st.pinnedOrigin = parsed.origin;
        st.pinnedUrl = nextUrl;
        st.activeNonce = crypto.randomBytes(32).toString('hex');
      }
    }
    return st;
  }

  function clearWebContents(wcId) {
    statesByWcId.delete(wcId);
  }

  function verifyFrameEvent(ev) {
    const sender = ev && ev.sender;
    const frame = ev && ev.senderFrame;
    if (!sender || !frame) {
      return { ok: false, reason: 'ERR_MISSING_SENDER_OR_FRAME' };
    }
    if (typeof sender.isDestroyed === 'function' && sender.isDestroyed()) {
      return { ok: false, reason: 'ERR_SENDER_DESTROYED' };
    }
    if (!isSessionAllowed(sender)) {
      return { ok: false, reason: 'ERR_DISALLOWED_SESSION' };
    }
    if (sender.mainFrame && frame !== sender.mainFrame) {
      return { ok: false, reason: 'ERR_NOT_MAIN_FRAME' };
    }
    if (frame.parent || frame.detached) {
      return { ok: false, reason: 'ERR_SUBFRAME_OR_DETACHED' };
    }

    const frameUrl = typeof frame.url === 'string' ? frame.url : '';
    if (!frameUrl || !isAllowedRendererUrl(frameUrl, urlOpts)) {
      return { ok: false, reason: 'ERR_DISALLOWED_FRAME_URL' };
    }

    const parsedFrame = URL.parse(frameUrl);
    if (!parsedFrame) {
      return { ok: false, reason: 'ERR_INVALID_FRAME_URL' };
    }

    // Reject opaque 'null' frameOrigin on standard HTTP/HTTPS documents (sandboxed/opaque origin guard)
    const frameOrigin = typeof frame.origin === 'string' ? frame.origin : '';
    const isStandardHttp = parsedFrame.protocol === 'http:' || parsedFrame.protocol === 'https:';
    if (isStandardHttp && (frameOrigin === 'null' || (typeof frame.origin === 'string' && !frameOrigin.trim()))) {
      return { ok: false, reason: 'ERR_OPAQUE_FRAME_ORIGIN' };
    }
    if (frameOrigin && frameOrigin !== 'null' && parsedFrame.origin !== 'null' && frameOrigin !== parsedFrame.origin) {
      return { ok: false, reason: 'ERR_FRAME_ORIGIN_MISMATCH' };
    }

    if (!Number.isInteger(sender.id)) {
      return { ok: false, reason: 'ERR_INVALID_SENDER_ID' };
    }
    const st = getOrCreateState(sender.id);
    if (st.pinnedOrigin && st.pinnedOrigin !== 'null' && parsedFrame.origin !== 'null' && st.pinnedOrigin !== parsedFrame.origin) {
      // Origin rotated (e.g., LS port rotation before did-navigate finished): rotate generation immediately.
      rotateGeneration(sender.id, frameUrl);
    } else if (!st.pinnedOrigin) {
      rotateGeneration(sender.id, frameUrl);
    }

    return { ok: true, docGenId: st.docGenId, claimedGenId: st.claimedGenId, origin: parsedFrame.origin, url: frameUrl };
  }

  function verifyClaimedEvent(ev, claimedDocGenId) {
    const check = verifyFrameEvent(ev);
    if (!check.ok) return check;
    const st = statesByWcId.get(ev.sender.id);
    if (!st || st.claimedGenId !== st.docGenId) {
      return { ok: false, reason: 'ERR_BRIDGE_NOT_CLAIMED_FOR_GENERATION' };
    }
    // Fail-closed whenever docGenId is omitted, non-integer, or stale
    if (!Number.isInteger(claimedDocGenId) || claimedDocGenId !== st.docGenId) {
      return { ok: false, reason: 'ERR_STALE_DOCUMENT_GENERATION' };
    }
    return check;
  }

  function consumeClaimNonce(ev, incomingNonce) {
    const check = verifyFrameEvent(ev);
    if (!check.ok) return check;
    const st = statesByWcId.get(ev.sender.id);
    if (!st || !st.activeNonce || st.claimedGenId === st.docGenId) {
      return { ok: false, reason: 'ERR_NONCE_ALREADY_CONSUMED_OR_MISSING' };
    }
    if (typeof incomingNonce !== 'string') {
      return { ok: false, reason: 'ERR_INVALID_NONCE' };
    }
    // D-02: Compare UTF-8 byte lengths BEFORE crypto.timingSafeEqual (prevents RangeError on multi-byte strings)
    const a = Buffer.from(incomingNonce, 'utf8');
    const b = Buffer.from(st.activeNonce, 'utf8');
    if (a.length !== b.length) {
      return { ok: false, reason: 'ERR_INVALID_NONCE' };
    }
    if (!crypto.timingSafeEqual(a, b)) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CLAIM_NONCE_MISMATCH', `wcId=${ev.sender.id}`);
      return { ok: false, reason: 'ERR_NONCE_MISMATCH' };
    }
    st.claimedGenId = st.docGenId;
    st.activeNonce = null;
    return { ok: true, docGenId: st.docGenId, origin: st.pinnedOrigin };
  }

  function getState(wcId) {
    return statesByWcId.get(wcId) || null;
  }

  return Object.freeze({
    isAllowedUrl: (url) => isAllowedRendererUrl(url, urlOpts),
    isSessionAllowed,
    rotateGeneration,
    clearWebContents,
    verifyFrameEvent,
    verifyClaimedEvent,
    consumeClaimNonce,
    getState,
  });
}

module.exports = {
  DEFAULT_ALLOWED_PROTOCOLS,
  DEFAULT_ALLOWED_HOSTS,
  DEFAULT_EXCLUDED_PROTOCOLS,
  isAllowedRendererUrl,
  createHostOriginResolver,
};
