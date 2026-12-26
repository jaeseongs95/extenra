'use strict';
// Auto-generated @extenra/sdk browser TestHarnessV1 IIFE bundle (zero Node dependencies).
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
      return pid ? Object.freeze(items.filter((it) => it && it.pluginId === pid)) : Object.freeze(items.slice());
    },
    invokeStatusItem: (pluginId, itemId, clickEv) =>
      assertKernelMethod(kernel, 'invokeStatusItem')(pluginId, itemId, clickEv, hostToken),
    getSectionActions: (filter) => {
      const items = assertKernelMethod(kernel, 'listSectionActions')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      const target = readOwnString(filter, 'target');
      return Object.freeze(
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
      return pid ? Object.freeze(items.filter((it) => it && it.pluginId === pid)) : Object.freeze(items.slice());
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
      return pid ? Object.freeze(items.filter((it) => it && it.pluginId === pid)) : Object.freeze(items.slice());
    },
    invokeCommand: (pluginId, actionId, ...args) =>
      assertKernelMethod(kernel, 'invokeHostAction')(pluginId, actionId, args, hostToken),
    getHostLocale: () => assertKernelMethod(kernel, 'getHostLocale')(hostToken),
    setLocale: (locale, opts) => assertKernelMethod(kernel, 'setHostLocale')(locale, hostToken, opts),
    getErrors: (filter) => {
      const items = assertKernelMethod(kernel, 'getErrors')(hostToken);
      const pid = readOwnString(filter, 'pluginId');
      return pid ? Object.freeze(items.filter((it) => it && it.pluginId === pid)) : Object.freeze(items.slice());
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
  globalObj.ExtenraTestHarness = Object.freeze(__mod.exports);
})(typeof globalThis !== 'undefined' ? globalThis : this);
