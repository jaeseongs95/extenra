'use strict';

/**
 * Pre-Ready-safe Electron Preload Registrar.
 *
 * STRICT INVARIANTS:
 * - NEVER accesses `session.defaultSession` before `app.isReady()`.
 * - NEVER registers on `session-created` or arbitrary `contents.session` so
 *   Antigravity's hardened sessions (isScriptJail, SSH removeSessionPreloads,
 *   captureWindow, persist:hub-browser-*) are NEVER contaminated.
 * - Registers the self-contained preload bridge idempotently ONCE on
 *   `session.defaultSession` after `app.whenReady()`.
 */

const path = require('node:path');
const { PRELOAD_SCRIPT_ID } = require('../shared/constants');
const { DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
} = require('./fs-safety');

function isSafeRegularPreloadFile(preloadPath, recordDiag) {
  if (!preloadPath || typeof preloadPath !== 'string' || !path.isAbsolute(preloadPath)) return false;
  if (isUnsafePlatformPath(preloadPath)) return false;
  try {
    if (hasUnsafeAncestorDirectory(preloadPath)) return false;
    const st = lstatSafeNoFollow(preloadPath, undefined, { bigint: true });
    return Boolean(st && !st.isSymbolicLink() && st.isFile() && !statNlinkExceedsOne(st));
  } catch (err) {
    if (!err || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_PRELOAD_STAT_FAILED';
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PRELOAD_STAT_ERR', code);
      }
    }
    return false;
  }
}

/**
 * Creates and returns a configured preload registrar instance.
 *
 * @param {{ app?: unknown, sessionModule?: unknown, preloadPath?: unknown, preloadId?: unknown, recordDiag?: unknown }} options
 * @returns {Record<string, unknown>}
 */
function createPreloadRegistrar({ app, sessionModule, preloadPath, preloadId = PRELOAD_SCRIPT_ID, recordDiag = () => {} }) {
  let registeredId = null;
  let scheduled = false;
  let disposed = false;
  let pendingReadyHandler = null;

  function clearPendingReadyHandler() {
    if (pendingReadyHandler && app && typeof app.removeListener === 'function') {
      try {
        app.removeListener('ready', pendingReadyHandler);
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_PRELOAD_LISTENER_REMOVE_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PRELOAD_LISTENER_REMOVE_ERR', code);
      }
    }
    pendingReadyHandler = null;
  }

  function registerNow() {
    if (disposed) {
      return { ok: false, reason: 'ERR_PRELOAD_DISPOSED' };
    }
    if (!isSafeRegularPreloadFile(preloadPath, recordDiag)) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'PRELOAD_SCRIPT_MISSING', preloadPath || '');
      return { ok: false, reason: 'ERR_PRELOAD_SCRIPT_MISSING' };
    }
    if (!app || typeof app.isReady !== 'function' || !app.isReady()) {
      return { ok: false, reason: 'ERR_APP_NOT_READY' };
    }
    const defaultSes = sessionModule && sessionModule.defaultSession;
    if (!defaultSes || typeof defaultSes.registerPreloadScript !== 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'PRELOAD_API_UNAVAILABLE', 'session.defaultSession.registerPreloadScript missing');
      return { ok: false, reason: 'ERR_REGISTER_PRELOAD_API_UNAVAILABLE' };
    }

    try {
      const existing = typeof defaultSes.getPreloadScripts === 'function' ? defaultSes.getPreloadScripts() : [];
      const found = Array.isArray(existing)
        ? existing.find((p) => {
            if (!p || typeof p !== 'object') return false;
            const pId = Object.hasOwn(p, 'id') ? p.id : undefined;
            const pPath = Object.hasOwn(p, 'filePath') && typeof p.filePath === 'string' ? p.filePath : '';
            return pId === preloadId || (pPath && path.resolve(pPath) === path.resolve(preloadPath));
          })
        : null;
      if (found) {
        const foundId = Object.hasOwn(found, 'id') ? found.id : undefined;
        const foundPath = Object.hasOwn(found, 'filePath') && typeof found.filePath === 'string' ? found.filePath : '';
        if (foundId === preloadId && foundPath && path.resolve(foundPath) !== path.resolve(preloadPath)) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'PRELOAD_ID_CONFLICT', String(preloadId));
          return { ok: false, reason: 'ERR_PRELOAD_ID_CONFLICT' };
        }
        registeredId = foundId || preloadId;
        return { ok: true, id: registeredId, alreadyRegistered: true };
      }

      registeredId =
        defaultSes.registerPreloadScript({
          type: 'frame',
          filePath: preloadPath,
          id: preloadId,
        }) || preloadId;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.INFO, 'PRELOAD_REGISTERED_DEFAULT_SESSION', registeredId);
      return { ok: true, id: registeredId, alreadyRegistered: false };
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_PRELOAD_REGISTER_FAILED';
      const diag = normalizeHostDiagnostic(code);
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'PRELOAD_REGISTER_FAILED', diag.code);
      return { ok: false, reason: 'ERR_PRELOAD_REGISTER_FAILED', error: diag.code };
    }
  }

  function ensureRegistered() {
    if (disposed) return Promise.resolve({ ok: false, reason: 'ERR_PRELOAD_DISPOSED' });
    if (!app) return Promise.resolve({ ok: false, reason: 'ERR_NO_APP' });
    if (typeof app.isReady === 'function' && app.isReady()) {
      return Promise.resolve(registerNow());
    }
    if (scheduled) {
      return app
        .whenReady()
        .then(() => {
          if (disposed) return { ok: false, reason: 'ERR_PRELOAD_DISPOSED' };
          return registeredId ? { ok: true, id: registeredId, alreadyRegistered: true } : registerNow();
        });
    }
    scheduled = true;
    // Register synchronously BEFORE host app.on('ready') listeners create initial windows
    if (typeof app.prependOnceListener === 'function') {
      pendingReadyHandler = () => {
        pendingReadyHandler = null;
        if (!disposed && !registeredId) registerNow();
      };
      app.prependOnceListener('ready', pendingReadyHandler);
    }
    return app
      .whenReady()
      .then(() => {
        if (disposed) return { ok: false, reason: 'ERR_PRELOAD_DISPOSED' };
        return registeredId ? { ok: true, id: registeredId, alreadyRegistered: true } : registerNow();
      });
  }

  function unregister() {
    disposed = true;
    clearPendingReadyHandler();
    if (!registeredId || !app || typeof app.isReady !== 'function' || !app.isReady()) return false;
    const defaultSes = sessionModule && sessionModule.defaultSession;
    if (!defaultSes || typeof defaultSes.unregisterPreloadScript !== 'function') return false;
    try {
      defaultSes.unregisterPreloadScript(registeredId);
      registeredId = null;
      return true;
    } catch (err) {
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_PRELOAD_UNREGISTER_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PRELOAD_UNREGISTER_ERR', code);
      return false;
    }
  }

  function getStatus() {
    return { registered: Boolean(registeredId), id: registeredId, preloadPath };
  }

  return Object.freeze({
    ensureRegistered,
    registerNow,
    unregister,
    getStatus,
  });
}

module.exports = {
  createPreloadRegistrar,
};
