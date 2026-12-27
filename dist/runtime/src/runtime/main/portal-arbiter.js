'use strict';

/**
 * Dual-Source Portal Arbiter.
 *
 * - Isolated behind `HostProfile.portalBridge` (`{ channel, allowDegradedLocal }`).
 * - Keyed strictly by `webContents.id` (NEVER calls `BrowserWindow.fromWebContents` which
 *   varies/returns null for `BaseWindow + WebContentsView`).
 * - Non-destructively wraps `ipcMain.handle` / `ipcMain.removeHandler` BEFORE `app.whenReady()`.
 * - Combines `effective = Boolean(nativeOpen || pluginClaims.size > 0)`.
 * - Auto-revokes plugin claims on navigation/crash/destroy/dispose while guarding
 *   `!contents.isDestroyed() && Boolean(contents.mainFrame)` inside `try/catch`.
 * - If pre-registered or unsupported, NEVER calls destructive `removeHandler`; degrades
 *   cleanly to `PORTAL_ARBITER_DEGRADED_LOCAL`.
 */

const { PORTAL_ARBITER_MODES, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');

function toClosedPortalErrCode(err, fallback) {
  return err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : fallback;
}

/**
 * Creates and returns a configured portal arbiter instance.
 *
 * @param {{ ipcMain?: unknown, portalBridge?: unknown | null, recordDiag?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function createPortalArbiter(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const ipcMain = Object.hasOwn(opts, 'ipcMain') ? opts.ipcMain : undefined;
  const portalBridge = Object.hasOwn(opts, 'portalBridge') ? opts.portalBridge : null;
  const recordDiag = Object.hasOwn(opts, 'recordDiag') && typeof opts.recordDiag === 'function' ? opts.recordDiag : () => {};
  const channel =
    portalBridge && typeof portalBridge === 'object' && Object.hasOwn(portalBridge, 'channel') && typeof portalBridge.channel === 'string'
      ? portalBridge.channel.trim()
      : '';
  const stateByWcId = new Map();
  const lifecycleCleanupsByWcId = new Map();
  const attachedContentsByWcId = new Map();

  let mode = channel ? PORTAL_ARBITER_MODES.ARMED : PORTAL_ARBITER_MODES.DISABLED;
  let capturedNativeHandler = null;
  let wrappedInstalled = false;
  let disposed = false;
  let origHandle = null;
  let rawOrigHandle = null;
  let origRemoveHandler = null;
  let rawOrigRemoveHandler = null;

  function getOrCreate(wcId, contents = null) {
    let entry = stateByWcId.get(wcId);
    if (!entry) {
      entry = { nativeOpen: false, pluginClaims: new Set(), contents: contents || null };
      stateByWcId.set(wcId, entry);
    } else if (contents) {
      entry.contents = contents;
    }
    return entry;
  }

  function invokeNativeSafely(wc, effective) {
    if (!capturedNativeHandler || !wc) return false;
    try {
      if (typeof wc.isDestroyed === 'function' && wc.isDestroyed()) return false;
      if (!wc.mainFrame) return false;
      const ret = capturedNativeHandler({ sender: wc, senderFrame: wc.mainFrame }, Boolean(effective));
      if (ret && typeof ret.catch === 'function') {
        ret.catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORTAL_ARBITER_NATIVE_ASYNC_ERR', toClosedPortalErrCode(err, 'ERR_PORTAL_NATIVE_ASYNC_FAILED'));
        });
      }
      return true;
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORTAL_ARBITER_NATIVE_FORWARD_ERR', toClosedPortalErrCode(err, 'ERR_PORTAL_NATIVE_FORWARD_FAILED'));
      return false;
    }
  }

  function install() {
    if (disposed) {
      return { ok: false, mode, reason: 'ERR_PORTAL_ARBITER_DISPOSED' };
    }
    if (!channel) {
      mode = PORTAL_ARBITER_MODES.DISABLED;
      return { ok: true, mode };
    }
    if (wrappedInstalled) {
      return { ok: true, mode };
    }
    if (!ipcMain || typeof ipcMain.handle !== 'function') {
      mode = PORTAL_ARBITER_MODES.DEGRADED_LOCAL;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, PORTAL_ARBITER_MODES.DEGRADED_LOCAL, 'ipcMain.handle unavailable');
      return { ok: true, mode };
    }

    rawOrigHandle = ipcMain.handle;
    origHandle = ipcMain.handle.bind(ipcMain);
    rawOrigRemoveHandler = typeof ipcMain.removeHandler === 'function' ? ipcMain.removeHandler : null;
    origRemoveHandler = rawOrigRemoveHandler ? rawOrigRemoveHandler.bind(ipcMain) : null;

    ipcMain.handle = function wrappedPortalHandle(ch, listener) {
      if (ch !== channel) {
        return origHandle(ch, listener);
      }
      const nativeFn = listener;
      const prevHandler = capturedNativeHandler;
      const prevMode = mode;
      try {
        const out = origHandle(ch, (ev, open) => {
          const sender = ev && ev.sender;
          if (!sender || typeof sender.id !== 'number' || !Number.isInteger(sender.id)) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORTAL_ARBITER_MISSING_SENDER', 'Forwarded portal event without numeric sender id');
            return nativeFn(ev, Boolean(open));
          }
          const wcId = sender.id;
          const entry = getOrCreate(wcId, sender);
          entry.nativeOpen = Boolean(open);
          const effective = Boolean(entry.nativeOpen || entry.pluginClaims.size > 0);
          return nativeFn(ev, effective);
        });
        capturedNativeHandler = nativeFn;
        mode = PORTAL_ARBITER_MODES.ACTIVE_ARBITER;
        return out;
      } catch (err) {
        if (prevMode === PORTAL_ARBITER_MODES.ACTIVE_ARBITER && prevHandler) {
          capturedNativeHandler = prevHandler;
          mode = prevMode;
        } else {
          capturedNativeHandler = null;
          mode = PORTAL_ARBITER_MODES.DEGRADED_LOCAL;
        }
        const diagEvent =
          prevMode === PORTAL_ARBITER_MODES.ACTIVE_ARBITER && prevHandler
            ? 'PORTAL_ARBITER_DUPLICATE_HANDLE_REJECTED'
            : PORTAL_ARBITER_MODES.DEGRADED_LOCAL;
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagEvent, toClosedPortalErrCode(err, 'ERR_PORTAL_HANDLE_REGISTER_FAILED'));
        throw err;
      }
    };

    if (origRemoveHandler) {
      ipcMain.removeHandler = function wrappedPortalRemoveHandler(ch) {
        if (ch === channel) {
          capturedNativeHandler = null;
          mode = PORTAL_ARBITER_MODES.DEGRADED_LOCAL;
        }
        return origRemoveHandler(ch);
      };
    }

    wrappedInstalled = true;
    return { ok: true, mode };
  }

  const MAX_CLAIMS_PER_WINDOW = 256;

  function setPluginClaim(contents, claimId, active) {
    if (disposed) {
      return { ok: false, mode, effective: false, reason: 'ERR_PORTAL_ARBITER_DISPOSED' };
    }
    if (!contents || typeof contents.id !== 'number' || !Number.isInteger(contents.id)) {
      return { ok: false, mode, effective: false };
    }
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) {
      return { ok: false, mode, effective: false };
    }
    const id = String(claimId || 'default');
    let entry = stateByWcId.get(contents.id);
    if (!active) {
      if (!entry) return { ok: true, mode, effective: false, claimCount: 0 };
      entry.pluginClaims.delete(id);
      if (entry.pluginClaims.size === 0 && !entry.nativeOpen) {
        stateByWcId.delete(contents.id);
      }
    } else {
      entry = getOrCreate(contents.id, contents);
      if (!entry.pluginClaims.has(id) && entry.pluginClaims.size >= MAX_CLAIMS_PER_WINDOW) {
        return { ok: false, mode, effective: Boolean(entry.nativeOpen || entry.pluginClaims.size > 0), claimCount: entry.pluginClaims.size };
      }
      entry.pluginClaims.add(id);
    }
    const effective = Boolean(entry.nativeOpen || entry.pluginClaims.size > 0);
    if (mode === PORTAL_ARBITER_MODES.ACTIVE_ARBITER && capturedNativeHandler) {
      invokeNativeSafely(contents, effective);
    } else if (channel && mode === PORTAL_ARBITER_MODES.ARMED) {
      // Host never registered the channel on ipcMain (e.g., migrated to contents.ipc) -> degrade non-destructively
      mode = PORTAL_ARBITER_MODES.DEGRADED_LOCAL;
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, PORTAL_ARBITER_MODES.DEGRADED_LOCAL, `No ipcMain handler captured for ${channel}`);
    }
    return { ok: true, mode, effective, claimCount: entry.pluginClaims.size };
  }

  function revokeAllPluginClaims(contentsOrWcId, revokeOpts = {}) {
    const resetNative = Boolean(
      revokeOpts && typeof revokeOpts === 'object' && Object.hasOwn(revokeOpts, 'resetNative') && revokeOpts.resetNative === true
    );
    const wcId = typeof contentsOrWcId === 'number' ? contentsOrWcId : contentsOrWcId && contentsOrWcId.id;
    if (typeof wcId !== 'number' || !Number.isInteger(wcId)) return { ok: false, effective: false };
    const entry = stateByWcId.get(wcId);
    if (!entry) return { ok: true, mode, effective: false };
    const hadOpen = entry.pluginClaims.size > 0 || (resetNative && entry.nativeOpen);
    entry.pluginClaims.clear();
    if (resetNative) entry.nativeOpen = false;
    const effective = Boolean(entry.nativeOpen);
    const wc = typeof contentsOrWcId === 'object' ? contentsOrWcId : entry.contents;
    if (hadOpen && mode === PORTAL_ARBITER_MODES.ACTIVE_ARBITER && capturedNativeHandler && wc) {
      invokeNativeSafely(wc, effective);
    }
    return { ok: true, mode, effective };
  }

  function detachWebContentsLifecycle(wcId) {
    attachedContentsByWcId.delete(wcId);
    const cleanup = lifecycleCleanupsByWcId.get(wcId);
    if (cleanup) {
      lifecycleCleanupsByWcId.delete(wcId);
      cleanup();
    }
  }

  function attachWebContentsLifecycle(contents) {
    if (disposed || !contents || typeof contents.on !== 'function') return;
    const wcId = contents.id;
    if (typeof wcId !== 'number' || !Number.isInteger(wcId)) return;
    if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
    if (lifecycleCleanupsByWcId.has(wcId)) {
      if (attachedContentsByWcId.get(wcId) === contents) {
        return;
      }
      detachWebContentsLifecycle(wcId);
      revokeAllPluginClaims(wcId, { resetNative: true });
      stateByWcId.delete(wcId);
    }
    attachedContentsByWcId.set(wcId, contents);
    // R-1: Revoke on committed main-frame navigation (NOT pre-commit did-start-navigation)
    const onNavigate = () => {
      if (attachedContentsByWcId.get(wcId) !== contents) return;
      revokeAllPluginClaims(contents, { resetNative: true });
    };
    const onGone = () => {
      if (attachedContentsByWcId.get(wcId) !== contents) return;
      revokeAllPluginClaims(contents, { resetNative: true });
    };
    const onDestroyed = () => {
      if (attachedContentsByWcId.get(wcId) !== contents) return;
      detachWebContentsLifecycle(wcId);
      revokeAllPluginClaims(wcId, { resetNative: true });
      stateByWcId.delete(wcId);
    };
    contents.on('did-navigate', onNavigate);
    contents.on('render-process-gone', onGone);
    if (typeof contents.once === 'function') {
      contents.once('destroyed', onDestroyed);
    } else {
      contents.on('destroyed', onDestroyed);
    }
    if (typeof wcId === 'number') {
      lifecycleCleanupsByWcId.set(wcId, () => {
        if (typeof contents.removeListener === 'function') {
          contents.removeListener('did-navigate', onNavigate);
          contents.removeListener('render-process-gone', onGone);
          contents.removeListener('destroyed', onDestroyed);
        }
      });
    }
  }

  function getStatus() {
    return {
      mode,
      channel: channel || null,
      activeWindows: stateByWcId.size,
      hasNativeHandler: Boolean(capturedNativeHandler),
    };
  }

  function dispose() {
    disposed = true;
    for (const wcId of Array.from(lifecycleCleanupsByWcId.keys())) {
      detachWebContentsLifecycle(wcId);
    }
    for (const wcId of Array.from(stateByWcId.keys())) {
      revokeAllPluginClaims(wcId);
    }
    stateByWcId.clear();
    if (wrappedInstalled && ipcMain) {
      if (rawOrigHandle) ipcMain.handle = rawOrigHandle;
      if (rawOrigRemoveHandler) ipcMain.removeHandler = rawOrigRemoveHandler;
      wrappedInstalled = false;
      capturedNativeHandler = null;
      origHandle = null;
      rawOrigHandle = null;
      origRemoveHandler = null;
      rawOrigRemoveHandler = null;
    }
  }

  return Object.freeze({
    install,
    setPluginClaim,
    revokeAllPluginClaims,
    attachWebContentsLifecycle,
    getStatus,
    dispose,
  });
}

module.exports = {
  createPortalArbiter,
};
