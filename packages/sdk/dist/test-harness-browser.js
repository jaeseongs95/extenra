'use strict';
// Auto-generated @extenra/sdk browser TestHarnessV1 UMD/CJS+global bundle (zero Node dependencies).
(function(globalObj) {
  const __mod = { exports: {} };
  (function(module, exports) {
'use strict';

/**
 * Extenra Test Harness Client v1 (`TestHarnessV1`).
 *
 * Pure zero-dependency read-only DTO wrapper over a privileged Renderer Kernel handle.
 * Works identically in Node and in Chromium CDP (`packages/sdk/dist/test-harness-browser.js`).
 */

const TEST_HARNESS_VERSION = 1;

const _hasOwn = Object.prototype.hasOwnProperty;

function readOwnString(obj, key) {
  if (!obj || typeof obj !== 'object' || !_hasOwn.call(obj, key)) return null;
  const val = obj[key];
  return typeof val === 'string' && val ? val : null;
}

function deepFreezeClone(val, depth = 0, seen = new WeakSet()) {
  if (val === null || typeof val !== 'object') {
    return typeof val === 'function' ? null : val;
  }
  if (depth > 16 || seen.has(val)) return null;
  if (val instanceof Date) {
    const ms = Date.prototype.getTime.call(val);
    return Number.isFinite(ms) ? Date.prototype.toISOString.call(val) : null;
  }
  const proto = Object.getPrototypeOf(val);
  if (!Array.isArray(val) && proto !== null && proto !== Object.prototype) {
    return null;
  }
  seen.add(val);
  try {
    if (Array.isArray(val)) {
      const arr = new Array(val.length);
      for (let i = 0; i < val.length; i += 1) {
        arr[i] = deepFreezeClone(val[i], depth + 1, seen);
      }
      return Object.freeze(arr);
    }
    const out = proto === null ? Object.create(null) : {};
    const keys = Object.keys(val);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      Object.defineProperty(out, k, {
        value: deepFreezeClone(val[k], depth + 1, seen),
        enumerable: true,
        writable: false,
        configurable: false,
      });
    }
    return Object.freeze(out);
  } finally {
    seen.delete(val);
  }
}

function freezeClonedList(items) {
  if (!Array.isArray(items)) return Object.freeze([]);
  const out = new Array(items.length);
  for (let i = 0; i < items.length; i += 1) {
    out[i] = deepFreezeClone(items[i], 0);
  }
  return Object.freeze(out);
}

function assertKernelMethod(kernel, name) {
  if (!kernel || typeof kernel[name] !== 'function') {
    throw new Error(`ERR_TEST_HARNESS_METHOD_UNAVAILABLE:${name}`);
  }
  return kernel[name];
}

function createKernelTestHarness(kernel, hostToken) {
  if (!kernel || typeof kernel !== 'object') {
    throw new Error('ERR_TEST_HARNESS_INVALID_KERNEL');
  }
  if (typeof hostToken !== 'string' || hostToken.length < 16) {
    throw new Error('ERR_INVALID_HOST_TOKEN');
  }
  return Object.freeze({
    testHarnessVersion: TEST_HARNESS_VERSION,
    getToasts: (filter) => assertKernelMethod(kernel, 'getToasts')(filter, hostToken),
    getDialogs: (filter) => assertKernelMethod(kernel, 'getDialogs')(filter, hostToken),
    getOverlays: (filter) => assertKernelMethod(kernel, 'getOverlays')(filter, hostToken),
    getOverlayState: (overlayId) => assertKernelMethod(kernel, 'getOverlayState')(overlayId, hostToken),
    getOverlayNode: (overlayId, target) => assertKernelMethod(kernel, 'getOverlayNode')(overlayId, target, hostToken),
    getOverlayPlacement: (overlayId) => assertKernelMethod(kernel, 'getOverlayPlacement')(overlayId, hostToken),
    repositionOverlay: (overlayId) => assertKernelMethod(kernel, 'repositionOverlay')(overlayId, hostToken),
    getOverlayStyleText: (overlayId) => assertKernelMethod(kernel, 'getOverlayStyleText')(overlayId, hostToken),
    getTargetViewportBox: (scope) => assertKernelMethod(kernel, 'getTargetViewportBox')(scope, hostToken),
    getStatusItems: (filter) => {
      const items = assertKernelMethod(kernel, 'listStatusItems')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      return freezeClonedList(pid ? items.filter((it) => it && it.pluginId === pid) : items);
    },
    invokeStatusItem: (pluginId, itemId, clickEv) =>
      assertKernelMethod(kernel, 'invokeStatusItem')(pluginId, itemId, clickEv, hostToken),
    getSectionActions: (filter) => {
      const items = assertKernelMethod(kernel, 'listSectionActions')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      const target = readOwnString(filter, 'target');
      return freezeClonedList(
        items.filter((it) => {
          if (!it) return false;
          if (pid && it.pluginId !== pid) return false;
          if (target && it.target !== target) return false;
          return true;
        })
      );
    },
    invokeSectionAction: (pluginId, actionId, clickEv) =>
      assertKernelMethod(kernel, 'invokeSectionAction')(pluginId, actionId, clickEv, hostToken),
    getSettingsPages: (filter) => {
      const items = assertKernelMethod(kernel, 'listSettingsPages')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      return freezeClonedList(pid ? items.filter((it) => it && it.pluginId === pid) : items);
    },
    openSettingsPage: (pluginId, pageId) => {
      const res = assertKernelMethod(kernel, 'openSettingsPage')(pluginId, pageId, hostToken);
      if (!res || typeof res !== 'object') {
        return Object.freeze({ ok: false, reason: 'ERR_SETTINGS_PAGE_OPEN_FAILED', overlayId: null });
      }
      return Object.freeze({
        ok: Boolean(res.ok),
        reason: res.reason !== undefined ? res.reason : null,
        overlayId: typeof res.overlayId === 'string' ? res.overlayId : null,
      });
    },
    getSettingsUiState: () => assertKernelMethod(kernel, 'getSettingsUiState')(hostToken),
    getCommands: (filter) => {
      const items = assertKernelMethod(kernel, 'listHostActions')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      return freezeClonedList(pid ? items.filter((it) => it && it.pluginId === pid) : items);
    },
    invokeCommand: (pluginId, actionId, ...args) =>
      assertKernelMethod(kernel, 'invokeHostAction')(pluginId, actionId, args, hostToken),
    getHostLocale: () => assertKernelMethod(kernel, 'getHostLocale')(hostToken),
    setLocale: (locale, opts) => assertKernelMethod(kernel, 'setHostLocale')(locale, hostToken, opts),
    getErrors: (filter) => {
      const items = assertKernelMethod(kernel, 'getErrors')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      return freezeClonedList(pid ? items.filter((it) => it && it.pluginId === pid) : items);
    },
    getMountedArtifactSummary: (pluginId) => assertKernelMethod(kernel, 'getMountedArtifactSummary')(pluginId, hostToken),
    emitHostEvent: (topic, payload) => assertKernelMethod(kernel, 'emitHostEvent')(topic, payload, hostToken),
    emitUpdateStatus: (pluginId, status) => {
      const safeStatus = Object.create(null);
      if (status && typeof status === 'object') {
        for (const k of Object.keys(status)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          safeStatus[k] = status[k];
        }
      }
      safeStatus.pluginId = pluginId;
      const pluginsMap = Object.create(null);
      pluginsMap[pluginId] = safeStatus;
      return assertKernelMethod(kernel, 'pushUpdateStatus')(
        { kind: 'plugin-update-status', state: { plugins: pluginsMap } },
        hostToken
      );
    },
    disposePlugin: (pluginId) => assertKernelMethod(kernel, 'disposePlugin')(pluginId, hostToken),
  });
}

module.exports = {
  TEST_HARNESS_VERSION,
  createKernelTestHarness,
};

  })(__mod, __mod.exports);
  const __frozen = Object.freeze(__mod.exports);
  if (typeof module !== 'undefined' && module && module.exports) {
    module.exports = __frozen;
  }
  if (globalObj && typeof globalObj === 'object') {
    globalObj.ExtenraTestHarness = __frozen;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
