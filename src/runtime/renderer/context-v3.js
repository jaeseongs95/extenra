'use strict';

/**
 * Clean-Slate ISP-Segregated AddonContextV3 Builder (v3.0.0 — SOLID #0).
 *
 * Always-on namespaces:
 *   `apiVersion: 3`, `meta`, `env` (abstract surface & capabilities — NO raw `hostProfileId`),
 *   `theme`, `i18n`, `ui` (Tier 1 + Tier 2 + Tier 3), `storage`, `events`, `services`, `lifecycle` (`AbortSignal`)
 *
 * Capability-gated namespaces (strictly omitted / `undefined` when undeclared, unapproved, or unsupported):
 *   `net?`, `dom?`, `configBridge?`, `settingsBridge?`
 */

const {
  buildOverlayChrome,
  createSchemaUiController,
  readElementViewportBox,
  readLocaleSwitchSnapshot,
  resolveOverlayTargetElement,
  buildOverlayNodeSnapshot,
  collectOverlayNodeIds,
  findFocusedOverlayNodeId,
  normalizeOverlayPlacementDto,
} = require('./ui-schema-renderer');
const { validateSafeCssText } = require('./style-manager');
const { evaluateNetRequest } = require('../../core/net-policy');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const { redactSensitiveText, sanitizeError } = require('./security-redactor');
const { createBrowserIo, hasActiveUserGesture } = require('./browser-io');
const { HOST_VERSION } = require('../shared/constants');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  PLACEMENT_ZONES,
  CORE_ERROR_CODES,
  SHADOW_MODES,
  STYLE_SCOPES,
  OVERLAY_KINDS,
  SECRETS_PERSISTENCE_MODES,
} = require('../../core/domain-enums');
const {
  _String,
  _DateNow,
  _JSONParse,
  _ObjectCreate,
  _ObjectDefineProperty,
  _ObjectFreeze,
  _ObjectKeys,
  _ObjectHasOwn,
  _ReflectApply,
  _ArrayIsArray,
  _ArrayJoin,
  _StringTrim,
  _StringToUpperCase,
  _Set,
  _SetAdd,
  _SetDelete,
  _SetClear,
  _SetForEach,
  _WeakMap,
  _WeakMapGet,
  _WeakMapSet,
  _WeakSet,
  _WeakSetAdd,
  _WeakSetHas,
  _SetSize,
  _Error,
  _NumberIsFinite,
  defineSafeDataProp,
  pushSafeOwn: pushSafe,
  getOwn,
  ONCE_LISTENER_OPTIONS,
  captureSafeTimers,
  createSafeAbortController,
  reportSafeWarn,
  safeFormatErrorMessage,
  isTrustedUiEvent,
  readEventModifierSafe,
  readEventPropSafe,
  safePreventDefault,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  _Number,
  _Boolean,
  regexTestSafe,
  freezeNullDict,
} = require('./primordials');
const {
  _Promise,
  hardenReturnedPromise,
  makeResolvedPromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  shadowThenableOnResolvedValue,
  shadowThenableDeep,
  shadowThenablePlainJson,
} = require('./promise-safe');

const FORM_CONTROL_TAGS = freezeNullDict({
  BUTTON: true,
  INPUT: true,
  SELECT: true,
  TEXTAREA: true,
  OPTION: true,
  OPTGROUP: true,
  FIELDSET: true,
});
const INTEGER_TABINDEX_RE = /^\s*[+-]?\d+\s*$/;

// Null-prototype descriptor isolates property definition from inherited Object.prototype accessors.
function defineSafeReadOnlyProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = false;
  desc.configurable = false;
  _ObjectDefineProperty(target, key, desc);
}

function arrayIncludesSafe(arr, target) {
  if (!arr || typeof arr.length !== 'number') return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (_ObjectHasOwn(arr, i) && arr[i] === target) return true;
  }
  return false;
}

function cloneAndFreezeNestedValue(val, depth = 0) {
  if (val === null || val === undefined || typeof val !== 'object') {
    return val;
  }
  if (depth > 6) {
    throw new _Error(CORE_ERROR_CODES.JSON_MAX_DEPTH_EXCEEDED);
  }
  if (_ArrayIsArray(val)) {
    const arr = [];
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        defineSafeDataProp(arr, arr.length, cloneAndFreezeNestedValue(val[i], depth + 1));
      }
    }
    return _ObjectFreeze(shadowThenableOnResolvedValue(arr));
  }
  const copy = {};
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const raw = getOwn(val, k);
    if ((k === 'diagnostic' || k === 'hostRefreshDiagnostic') && raw && typeof raw === 'object') {
      defineSafeDataProp(copy, k, deepFreezeDiagnostic(raw));
    } else {
      defineSafeDataProp(copy, k, cloneAndFreezeNestedValue(raw, depth + 1));
    }
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(copy));
}

function cloneAndFreezeSecretsResult(res) {
  const out = {};
  if (res && typeof res === 'object') {
    const keys = _ObjectKeys(res);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = getOwn(res, k);
      if (k === 'diagnostic' && v && typeof v === 'object') {
        defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
      } else {
        defineSafeDataProp(out, k, v);
      }
    }
  } else {
    defineSafeDataProp(out, 'ok', false);
    defineSafeDataProp(out, 'diagnostic', deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_SECRETS_OPERATION_FAILED' })));
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

// Module-scoped LIFO stack for v3 overlays with prototype-safe mutations.
const v3EscapeStack = [];
const v3ActiveModals = [];
let v3OverlaySeq = 0;
let v3NetReqSeq = 0;

function removeFromArraySafe(list, item) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] === item) {
      for (let j = i; j < list.length - 1; j += 1) {
        defineSafeDataProp(list, j, list[j + 1]);
      }
      list.length -= 1;
      return true;
    }
  }
  return false;
}

function findActiveModalHostForPopup(targetDoc, ownerPluginId) {
  for (let i = v3ActiveModals.length - 1; i >= 0; i -= 1) {
    const entry = v3ActiveModals[i];
    if (!entry || entry.closing) continue;
    if (entry.doc !== targetDoc || entry.pluginId !== ownerPluginId) continue;
    if (entry.el && entry.el.isConnected !== false) {
      return entry;
    }
  }
  return null;
}

function attachNonEnumerableMethod(target, name, fn) {
  const desc = _ObjectCreate(null);
  desc.value = fn;
  desc.enumerable = false;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, name, desc);
}

function makeLocalDiag(code) {
  return deepFreezeDiagnostic(normalizeHostDiagnostic({ code }));
}

function decorateNetResponse(res) {
  if (!res || typeof res !== 'object') return res;
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else if (v !== null && (typeof v === 'object' || typeof v === 'function')) {
      defineSafeDataProp(out, k, shadowThenableDeep(v));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  attachNonEnumerableMethod(out, 'text', () => makeResolvedPromise(_String(out.bodyText !== undefined && out.bodyText !== null ? out.bodyText : '')));
  attachNonEnumerableMethod(out, 'json', () => {
    try {
      const parsed = _JSONParse(_String(out.bodyText !== undefined && out.bodyText !== null ? out.bodyText : ''));
      return makeResolvedPromise(shadowThenablePlainJson(parsed));
    } catch (err) {
      return makeRejectedPromise(err);
    }
  });
  return shadowThenableOnResolvedValue(out);
}

function freezePortResult(res) {
  if (!res || typeof res !== 'object') {
    const fallback = {
      ok: false,
      reason: 'ERR_PORT_LEASE_UNAVAILABLE',
      diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_PORT_LEASE_UNAVAILABLE' })),
    };
    return _ObjectFreeze(shadowThenableOnResolvedValue(fallback));
  }
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else if (k === 'ports' && _ArrayIsArray(v)) {
      const clonedPorts = [];
      for (let j = 0; j < v.length; j += 1) {
        const item = v[j];
        if (item && typeof item === 'object') {
          const itemCopy = {};
          const itemKeys = _ObjectKeys(item);
          for (let m = 0; m < itemKeys.length; m += 1) {
            defineSafeDataProp(itemCopy, itemKeys[m], item[itemKeys[m]]);
          }
          defineSafeDataProp(clonedPorts, clonedPorts.length, _ObjectFreeze(shadowThenableOnResolvedValue(itemCopy)));
        } else {
          defineSafeDataProp(clonedPorts, clonedPorts.length, item);
        }
      }
      defineSafeDataProp(out, 'ports', _ObjectFreeze(shadowThenableOnResolvedValue(clonedPorts)));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

function freezeUpdateResult(res, fallbackReason) {
  if (!res || typeof res !== 'object') {
    const fallback = {
      ok: false,
      reason: fallbackReason,
      diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: fallbackReason })),
    };
    return _ObjectFreeze(shadowThenableOnResolvedValue(fallback));
  }
  const out = {};
  const keys = _ObjectKeys(res);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = getOwn(res, k);
    if (k === 'diagnostic' && v && typeof v === 'object') {
      defineSafeDataProp(out, k, deepFreezeDiagnostic(v));
    } else if (v && typeof v === 'object') {
      defineSafeDataProp(out, k, cloneAndFreezeNestedValue(v, 1));
    } else {
      defineSafeDataProp(out, k, v);
    }
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

const MODAL_BACKDROP_STYLE_ATTR = 'data-addon-host-v3-backdrop';
const MODAL_BACKDROP_CSS = `
dialog[data-addon-host-v3-overlay="modal"]::backdrop,
dialog[data-addon-host-modal-dialog="1"]::backdrop {
  background: rgba(5, 8, 15, 0.56);
  backdrop-filter: blur(4px);
  -webkit-backdrop-filter: blur(4px);
}
`;
const modalBackdropDocs = typeof _WeakSet === 'function' ? new _WeakSet() : null;

function warnContextNonFatal(contextLabel, err) {
  reportSafeWarn(`context-v3:${contextLabel}`, err);
}

function ensureModalBackdropStyle(doc) {
  if (!doc || typeof doc.createElement !== 'function') return;
  try {
    if (modalBackdropDocs && _WeakSetHas(modalBackdropDocs, doc)) return;
    const targetParent = doc.head || doc.documentElement || doc.body;
    const existing =
      (targetParent && typeof targetParent.querySelector === 'function'
        ? targetParent.querySelector(`[${MODAL_BACKDROP_STYLE_ATTR}="1"]`)
        : null) ||
      (typeof doc.querySelector === 'function' ? doc.querySelector(`[${MODAL_BACKDROP_STYLE_ATTR}="1"]`) : null);
    if (existing) {
      if (modalBackdropDocs) _WeakSetAdd(modalBackdropDocs, doc);
      return;
    }
    if (!targetParent || typeof targetParent.appendChild !== 'function') return;
    const styleEl = doc.createElement('style');
    styleEl.setAttribute(MODAL_BACKDROP_STYLE_ATTR, '1');
    styleEl.textContent = MODAL_BACKDROP_CSS;
    targetParent.appendChild(styleEl);
    if (modalBackdropDocs) _WeakSetAdd(modalBackdropDocs, doc);
  } catch (err) {
    warnContextNonFatal('modal_backdrop_style_failed', err);
  }
}

function removeFromEscapeStack(fn) {
  let idx = -1;
  for (let i = 0; i < v3EscapeStack.length; i += 1) {
    if (v3EscapeStack[i] === fn) {
      idx = i;
      break;
    }
  }
  if (idx === -1) return;
  for (let i = idx; i < v3EscapeStack.length - 1; i += 1) {
    defineSafeDataProp(v3EscapeStack, i, v3EscapeStack[i + 1]);
  }
  v3EscapeStack.length -= 1;
}

function detectLayoutMode(win) {
  const w = win && _NumberIsFinite(_Number(win.innerWidth)) ? _Number(win.innerWidth) : 1280;
  if (w > 0 && w <= 640) return 'mobile';
  if (w > 0 && w <= 1024) return 'compact';
  return HOST_SURFACES.DESKTOP;
}

/**
 * Builds the frozen, permission-gated `AddonContextV3` object injected into an `AddonManifest.v4` renderer addon.
 *
 * @param {Record<string, unknown>} rawOptions
 * @returns {Readonly<Record<string, unknown>>}
 */
function createAddonContextV3(rawOptions) {
  const doc = getOwn(rawOptions, 'doc');
  const win = getOwn(rawOptions, 'win');
  const pluginMeta = getOwn(rawOptions, 'pluginMeta');
  const rawSurface = getOwn(rawOptions, 'surface');
  const surface = rawSurface !== undefined ? rawSurface : HOST_SURFACES.DESKTOP;
  const rawHostVersion = getOwn(rawOptions, 'hostVersion');
  const hostVersion = rawHostVersion !== undefined ? rawHostVersion : HOST_VERSION;
  const rawUiAnchors = getOwn(rawOptions, 'uiAnchors');
  const uiAnchors = rawUiAnchors && typeof rawUiAnchors === 'object' ? rawUiAnchors : {};
  const hostBridge = getOwn(rawOptions, 'hostBridge') || null;
  const rawExtraNoTranslate = getOwn(rawOptions, 'extraNoTranslateAttributes');
  const extraNoTranslateAttributes = _ArrayIsArray(rawExtraNoTranslate) ? rawExtraNoTranslate : [];
  const styleManager = getOwn(rawOptions, 'styleManager');
  const slotManager = getOwn(rawOptions, 'slotManager');
  const surfaceGeometry = getOwn(rawOptions, 'surfaceGeometry');
  const placementEngine = getOwn(rawOptions, 'placementEngine');
  const regionObserver = getOwn(rawOptions, 'regionObserver');
  const themeAndI18n = getOwn(rawOptions, 'themeAndI18n');
  const toastManager = getOwn(rawOptions, 'toastManager');
  const statusItemRegistry = getOwn(rawOptions, 'statusItemRegistry');
  const sectionActionRegistry = getOwn(rawOptions, 'sectionActionRegistry');
  const settingsPageCoordinator = getOwn(rawOptions, 'settingsPageCoordinator');
  const serviceBus = getOwn(rawOptions, 'serviceBus');
  const eventBus = getOwn(rawOptions, 'eventBus');
  const storageV3 = getOwn(rawOptions, 'storageV3');
  const registerCommand = getOwn(rawOptions, 'registerCommand');
  const listCommands = getOwn(rawOptions, 'listCommands');
  const invokeCommand = getOwn(rawOptions, 'invokeCommand');
  const isElementInsideIgnored = getOwn(rawOptions, 'isElementInsideIgnored');
  const readConfigScope = getOwn(rawOptions, 'readConfigScope');
  const writeConfigScope = getOwn(rawOptions, 'writeConfigScope');
  const refreshConfigScope = getOwn(rawOptions, 'refreshConfigScope');
  const invokeConfigAction = getOwn(rawOptions, 'invokeConfigAction');
  const listConfigBackups = getOwn(rawOptions, 'listConfigBackups');
  const restoreConfigBackup = getOwn(rawOptions, 'restoreConfigBackup');
  const hasConfigBridge = getOwn(rawOptions, 'hasConfigBridge');
  const frozenConfigScopes = getOwn(rawOptions, 'frozenConfigScopes');
  const hasSettingsBridge = getOwn(rawOptions, 'hasSettingsBridge');
  const getSettings = getOwn(rawOptions, 'getSettings');
  const onSettingsChange = getOwn(rawOptions, 'onSettingsChange');
  const saveSettings = getOwn(rawOptions, 'saveSettings');
  const onSecretsChange = getOwn(rawOptions, 'onSecretsChange');
  const emitSecretsChange = getOwn(rawOptions, 'emitSecretsChange');
  const onUpdateStatusChange = getOwn(rawOptions, 'onUpdateStatusChange');
  const openHostBridgeDialog = getOwn(rawOptions, 'openHostBridgeDialog');
  const rawOnPluginError = getOwn(rawOptions, 'onPluginError');
  const onPluginError = typeof rawOnPluginError === 'function' ? rawOnPluginError : null;
  const assertActive = getOwn(rawOptions, 'assertActive');
  const addDisposer = getOwn(rawOptions, 'addDisposer');
  const rawRemoveDisposer = getOwn(rawOptions, 'removeDisposer');
  const removeDisposer = typeof rawRemoveDisposer === 'function' ? rawRemoveDisposer : () => {};
  const disposeSelf = getOwn(rawOptions, 'disposeSelf');
  const runSafe = getOwn(rawOptions, 'runSafe');
  const addManagedListener = getOwn(rawOptions, 'addManagedListener');
  const safeTimers = getOwn(rawOptions, 'safeTimers');
  const overlayRegistry = getOwn(rawOptions, 'overlayRegistry') || null;
  const onRegisterTimerCounter = getOwn(rawOptions, 'onRegisterTimerCounter');
  // Use own-property lookups so inherited prototype properties never expose undeclared capabilities.
  const pluginId = getOwn(pluginMeta, 'pluginId');
  const displayName = getOwn(pluginMeta, 'displayName') || pluginId;
  const effectiveTrustLevel = getOwn(pluginMeta, 'trustLevel') || TRUST_LEVELS.RESTRICTED;
  const rawPerms = getOwn(pluginMeta, 'permissions');
  const perms = rawPerms && typeof rawPerms === 'object' ? rawPerms : null;
  const rawNet = getOwn(perms, 'net');
  const netPerm = rawNet && typeof rawNet === 'object' ? rawNet : null;
  const rawDom = getOwn(perms, 'dom');
  const domPerm = rawDom && typeof rawDom === 'object' ? rawDom : null;
  const rawSecrets = getOwn(perms, 'secrets');
  const secretsPerm = rawSecrets && typeof rawSecrets === 'object' && !_ArrayIsArray(rawSecrets) ? rawSecrets : null;
  const rawUiPerm = getOwn(perms, 'ui');
  const uiPerm = rawUiPerm && typeof rawUiPerm === 'object' && !_ArrayIsArray(rawUiPerm) ? rawUiPerm : null;
  const allowSectionActions = !(uiPerm && getOwn(uiPerm, 'sectionActions') === false);

  const netHttpsHosts = getOwn(netPerm, 'httpsHosts');
  const netLocalLoopback = getOwn(netPerm, 'localLoopback');
  const netUserApprovedHttps = getOwn(netPerm, 'userApprovedHttps') === true;
  const domAnchors = getOwn(domPerm, 'anchors');
  const uiSlots = getOwn(pluginMeta, 'uiSlots');

  const hasNetHttps = !!(
    (_ArrayIsArray(netHttpsHosts) && netHttpsHosts.length > 0) ||
      (netUserApprovedHttps && (surface === HOST_SURFACES.REMOTE_WEB || effectiveTrustLevel === TRUST_LEVELS.TRUSTED))
  );
  const supportsRemoteHostBridge = !!(
    surface === HOST_SURFACES.REMOTE_WEB && hostBridge && typeof hostBridge.getRemoteBridgeStatus === 'function'
  );
  const isRemoteHostBridgeConnected = () => {
    if (!supportsRemoteHostBridge) return false;
    try {
      const st = hostBridge.getRemoteBridgeStatus();
      return !!(st && getOwn(st, 'connected') === true);
    } catch (_err) {
      reportSafeWarn(`context-v3:getRemoteBridgeStatus(${pluginId})`, _err);
      return false;
    }
  };
  const hasDeclaredTrustedLoopback = !!(
    effectiveTrustLevel === TRUST_LEVELS.TRUSTED &&
      _ArrayIsArray(netLocalLoopback) &&
      netLocalLoopback.length > 0
  );
  const hasDesktopLoopback = !!(surface === HOST_SURFACES.DESKTOP && hasDeclaredTrustedLoopback);
  const hasRemoteLoopbackViaBridge = !!(supportsRemoteHostBridge && hasDeclaredTrustedLoopback);
  const hasNetCapability = !!(
    (hasNetHttps || hasDesktopLoopback || hasRemoteLoopbackViaBridge) &&
      hostBridge &&
      typeof hostBridge.netFetch === 'function'
  );
  const hasSecretsCapability = !!(
    effectiveTrustLevel === TRUST_LEVELS.TRUSTED &&
      secretsPerm &&
      hostBridge &&
      typeof hostBridge.secretsSet === 'function' &&
      typeof hostBridge.secretsHas === 'function' &&
      typeof hostBridge.secretsDelete === 'function' &&
      typeof hostBridge.secretsList === 'function'
  );
  const secretsAllowRead = !!(
    hasSecretsCapability &&
      getOwn(secretsPerm, 'allowRead') === true &&
      typeof hostBridge.secretsGet === 'function'
  );
  const getSecretsPersistenceMode = () => {
    if (!hasSecretsCapability) return SECRETS_PERSISTENCE_MODES.NONE;
    if (surface === HOST_SURFACES.REMOTE_WEB) {
      return isRemoteHostBridgeConnected()
        ? SECRETS_PERSISTENCE_MODES.REMOTE_BRIDGE
        : SECRETS_PERSISTENCE_MODES.SESSION_MEMORY;
    }
    return SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED;
  };
  const hasDocumentTransform = !!(
    effectiveTrustLevel === TRUST_LEVELS.TRUSTED &&
      (getOwn(pluginMeta, 'hasDocumentTransformSlot') || getOwn(domPerm, 'documentTransform') === true)
  );
  const hasDomCapability = !!(
    hasDocumentTransform ||
      (_ArrayIsArray(domAnchors) && domAnchors.length > 0) ||
      (_ArrayIsArray(uiSlots) && uiSlots.length > 0)
  );

  function reportNonFatal(label, err, isPluginCallback = false) {
    if (isPluginCallback && typeof onPluginError === 'function') {
      try {
        onPluginError(`${label}: ${safeFormatErrorMessage(err)}`);
        return;
      } catch (cbErr) {
        warnContextNonFatal(`${pluginId}:${label}:onPluginError`, cbErr);
      }
    }
    warnContextNonFatal(`${pluginId}:${label}`, err);
  }

  // Lifecycle AbortController (backed by boot-captured primordials)
  const abortController = createSafeAbortController();
  addDisposer(() => {
    try {
      abortController.abort();
    } catch (err) {
      reportNonFatal('lifecycle_abort_failed', err);
    }
  });

  const timers = safeTimers || captureSafeTimers(win);
  const browserIo = createBrowserIo(doc, win, { hostBridge, assertActive });
  const activeTimeouts = new _Set();
  const activeIntervals = new _Set();
  if (typeof onRegisterTimerCounter === 'function') {
    onRegisterTimerCounter(() => _SetSize(activeTimeouts) + _SetSize(activeIntervals));
  }
  addDisposer(() => {
    _SetForEach(activeTimeouts, (tid) => {
      try {
        if (timers.clearTimeout) timers.clearTimeout(tid);
      } catch (err) {
        reportNonFatal('dispose_clear_timeout_failed', err);
      }
    });
    _SetClear(activeTimeouts);
    _SetForEach(activeIntervals, (iid) => {
      try {
        if (timers.clearInterval) timers.clearInterval(iid);
      } catch (err) {
        reportNonFatal('dispose_clear_interval_failed', err);
      }
    });
    _SetClear(activeIntervals);
  });

  // Helper to mount a Tier-2 or Tier-3 overlay using Top Layer + PlacementEngine + non-removable attribution
  const activeOverlays = new _Set();
  addDisposer(() => {
    const closers = [];
    _SetForEach(activeOverlays, (fn) => {
      pushSafe(closers, fn);
    });
    for (let i = 0; i < closers.length; i += 1) {
      try {
        closers[i]();
      } catch (err) {
        reportNonFatal('dispose_overlay_close_failed', err);
      }
    }
    _SetClear(activeOverlays);
  });

  function openPositionedOverlay(kind, rawOpts) {
    assertActive();
    const opts = rawOpts && typeof rawOpts === 'object' ? rawOpts : null;
    const isModal = kind === OVERLAY_KINDS.MODAL;
    const prevFocus = doc && doc.activeElement ? doc.activeElement : null;
    const el = doc.createElement(isModal ? 'dialog' : 'div');
    if (isModal) {
      ensureModalBackdropStyle(doc);
      el.setAttribute('data-addon-host-modal-dialog', '1');
      el.setAttribute('aria-modal', 'true');
    } else {
      el.setAttribute('popover', 'manual');
      el.setAttribute('data-addon-host-popover', '1');
    }
    el.setAttribute('data-addon-host-v3-overlay', kind);
    el.setAttribute('data-ag-surface-mode', kind);
    el.setAttribute('data-addon-host-owner', pluginId);
    el.setAttribute('role', 'dialog');
    el.setAttribute('translate', 'no');
    el.setAttribute('data-addon-host-no-translate', 'true');
    el.setAttribute('data-addon-host-ignore', 'true');
    const domPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
    const optTree = getOwn(opts, 'tree');
    const hasSchemaTree = _Boolean(optTree && typeof optTree === 'object');
    const isRestrictedPlugin = getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED;
    if (isRestrictedPlugin && !hasSchemaTree) {
      throw new _Error('ERR_RESTRICTED_CANVAS_FORBIDDEN');
    }
    for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
      if (!_ObjectHasOwn(extraNoTranslateAttributes, i)) continue;
      el.setAttribute(extraNoTranslateAttributes[i], 'true');
    }
    if (el.style) {
      el.style.padding = '0';
      el.style.border = 'none';
      el.style.borderRadius = 'var(--ag-radius, 12px)';
      el.style.background = 'transparent';
      el.style.overflow = 'hidden';
      el.style.boxSizing = 'border-box';
      el.style.zIndex = _String(2147483200 + _SetSize(activeOverlays) + 1);
    }

    const shadowHost = isModal ? doc.createElement('div') : el;
    if (isModal) {
      if (shadowHost.style) {
        shadowHost.style.width = '100%';
        shadowHost.style.maxHeight = 'inherit';
        shadowHost.style.display = 'flex';
        shadowHost.style.flexDirection = 'column';
        shadowHost.style.overflow = 'hidden';
        shadowHost.style.boxSizing = 'border-box';
      }
      el.appendChild(shadowHost);
    }
    const shadowInit = _ObjectCreate(null);
    const useClosedShadow = hasSchemaTree || isRestrictedPlugin || domPrims.hasNativeDom;
    defineSafeDataProp(shadowInit, 'mode', SHADOW_MODES.CLOSED);
    let sr = null;
    if (domPrims.hasNativeDom || domPrims.attachShadow || typeof shadowHost.attachShadow === 'function') {
      try {
        sr = domPrims.attachShadow
          ? domPrims.attachShadow(shadowHost, shadowInit)
          : shadowHost.attachShadow(shadowInit);
      } catch (_shErr) {
        if (useClosedShadow || domPrims.hasNativeDom) {
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
        }
        sr = shadowHost;
      }
      if (!sr) {
        if (useClosedShadow || domPrims.hasNativeDom) {
          throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
        }
        sr = shadowHost;
      }
    } else if (useClosedShadow) {
      throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
    } else {
      sr = shadowHost;
    }

    let closed = false;
    let isOverlayMounted = false;
    let modalEntry = null;
    let parentModalEntry = null;
    let tracker = null;
    let outsideCleanup = null;
    let escCleanup = null;
    let chromeCleanup = null;
    let titleLocaleCleanup = null;
    let schemaController = null;
    const escapeHandlers = [];
    v3OverlaySeq += 1;
    const overlayId =
      overlayRegistry && typeof overlayRegistry.nextId === 'function'
        ? overlayRegistry.nextId()
        : `overlay-local-${v3OverlaySeq}`;
    el.setAttribute('data-ag-overlay-id', overlayId);
    const claimId = `v3:${pluginId}:${kind}:${v3OverlaySeq}`;
    const notifyPortalClaim = (active) => {
      if (hostBridge && typeof hostBridge.setPortalClaim === 'function') {
        try {
          hostBridge.setPortalClaim(claimId, active);
        } catch (err) {
          reportNonFatal('portal_claim_notify_failed', err);
        }
      }
    };

    const close = () => {
      if (closed) return false;
      closed = true;
      if (modalEntry) {
        modalEntry.closing = true;
        removeFromArraySafe(v3ActiveModals, modalEntry);
        const childClosers = [];
        for (let i = 0; i < modalEntry.children.length; i += 1) {
          pushSafe(childClosers, modalEntry.children[i]);
        }
        modalEntry.children.length = 0;
        for (let i = childClosers.length - 1; i >= 0; i -= 1) {
          try {
            childClosers[i]();
          } catch (err) {
            reportNonFatal('modal_child_close_failed', err);
          }
        }
        modalEntry = null;
      }
      if (parentModalEntry) {
        removeFromArraySafe(parentModalEntry.children, close);
        parentModalEntry = null;
      }
      _SetDelete(activeOverlays, close);
      removeFromEscapeStack(close);
      notifyPortalClaim(false);
      if (overlayRegistry && typeof overlayRegistry.unregister === 'function') {
        overlayRegistry.unregister(overlayId);
      }
      if (schemaController && typeof schemaController.dispose === 'function') {
        try {
          schemaController.dispose();
        } catch (err) {
          reportNonFatal('overlay_schema_controller_dispose_failed', err);
        }
        schemaController = null;
      }
      if (titleLocaleCleanup) {
        try {
          titleLocaleCleanup();
        } catch (err) {
          reportNonFatal('overlay_title_locale_cleanup_failed', err);
        }
        titleLocaleCleanup = null;
      }
      if (chromeCleanup) {
        try {
          chromeCleanup();
        } catch (err) {
          reportNonFatal('overlay_chrome_cleanup_failed', err);
        }
        chromeCleanup = null;
      }
      if (tracker) {
        const activeTracker = tracker;
        tracker = null;
        try {
          const disposeRet = activeTracker.dispose();
          observeAsyncValue(disposeRet, undefined, (asyncErr) => {
            reportNonFatal('overlay_tracker_dispose_rejected', asyncErr);
            return undefined;
          });
        } catch (err) {
          reportNonFatal('overlay_tracker_dispose_failed', err);
        }
      }
      if (outsideCleanup) {
        const fn = outsideCleanup;
        outsideCleanup = null;
        try {
          fn();
        } catch (err) {
          reportNonFatal('overlay_outside_cleanup_failed', err);
        }
      }
      if (escCleanup) {
        const fn = escCleanup;
        escCleanup = null;
        try {
          fn();
        } catch (err) {
          reportNonFatal('overlay_esc_cleanup_failed', err);
        }
      }
      try {
        if (isModal && typeof el.close === 'function' && el.open) el.close();
        else if (!isModal && typeof el.hidePopover === 'function') el.hidePopover();
      } catch (err) {
        reportNonFatal('overlay_dom_close_failed', err);
      }
      try {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
      } catch (err) {
        reportNonFatal('overlay_dom_remove_failed', err);
      }
      if (prevFocus && typeof prevFocus.focus === 'function') {
        try {
          prevFocus.focus();
        } catch (err) {
          reportNonFatal('overlay_focus_restore_failed', err);
        }
      }
      const optOnClose = getOwn(opts, 'onClose');
      if (isOverlayMounted && typeof optOnClose === 'function') {
        try {
          _ReflectApply(optOnClose, opts, []);
        } catch (err) {
          reportNonFatal('overlay_on_close_failed', err, true);
        }
      }
      return true;
    };

    const tokenCss = themeAndI18n ? themeAndI18n.buildTokenCss(getOwn(themeAndI18n.getSnapshot(), 'mode') || 'dark') : '';
    const optGetTitle = getOwn(opts, 'getTitle');
    const optTitle = getOwn(opts, 'title');
    const resolvedTitle =
      typeof optGetTitle === 'function' ? _String(_ReflectApply(optGetTitle, opts, []) || optTitle || '') : optTitle || '';
    el.setAttribute('aria-label', _String(resolvedTitle || displayName || pluginId));
    const { body, badge, styleEl: chromeStyleEl, setTitle, disposeChrome } = buildOverlayChrome(doc, sr, {
      title: resolvedTitle,
      displayName,
      tokenCss,
      closable: getOwn(opts, 'closable') !== false,
      onClose: close,
      showLocaleSwitch: getOwn(opts, 'showLocaleSwitch') === true,
      themeAndI18n,
    });
    chromeCleanup = disposeChrome;
    if (body && body.parentNode && body.previousSibling && body.previousSibling.style) {
      body.previousSibling.style.position = 'relative';
      body.previousSibling.style.zIndex = '2';
    }
    if (body && body.style) {
      body.style.position = 'relative';
      body.style.zIndex = '1';
      body.style.overflow = 'auto';
      body.style.contain = 'layout paint';
      body.style.isolation = 'isolate';
    }
    let canvasSr = null;
    let overlayBodyEl = body;
    let canvasThemeUnsub = null;
    const isOverlayFocusableVisible = (candidate, rootBoundary) => {
      if (!candidate) return false;
      const candTag = typeof candidate.tagName === 'string' ? _StringToUpperCase(_String(candidate.tagName)) : '';
      if (_ObjectHasOwn(FORM_CONTROL_TAGS, candTag) && candidate.disabled === true) return false;
      if (typeof candidate.hasAttribute === 'function' && candidate.hasAttribute('disabled') && _ObjectHasOwn(FORM_CONTROL_TAGS, candTag)) {
        return false;
      }
      if (typeof candidate.hasAttribute === 'function' && candidate.hasAttribute('tabindex')) {
        const rawTi = candidate.getAttribute('tabindex');
        if (typeof rawTi !== 'string' || !regexTestSafe(INTEGER_TABINDEX_RE, rawTi) || _Number(rawTi) < 0) {
          return false;
        }
      }
      if (candTag === 'SUMMARY') {
        const p = candidate.parentElement || candidate.parentNode;
        const pTag = p && typeof p.tagName === 'string' ? _StringToUpperCase(_String(p.tagName)) : '';
        if (pTag !== 'DETAILS') return false;
        const kids = p.children || p.childNodes || [];
        let firstSummary = null;
        for (let k = 0; k < kids.length; k += 1) {
          const ch = kids[k];
          if (ch && typeof ch.tagName === 'string' && _StringToUpperCase(_String(ch.tagName)) === 'SUMMARY') {
            firstSummary = ch;
            break;
          }
        }
        if (candidate !== firstSummary) return false;
      }
      if (typeof candidate.matches === 'function') {
        try {
          if (candidate.matches(':disabled')) return false;
        } catch (_matchErr) {
          // Ignore unsupported pseudo-selector in minimal DOMs.
        }
      }
      let prev = candidate;
      let cur = candidate;
      let hops = 0;
      while (cur && cur !== rootBoundary && hops < 64) {
        if (cur.hidden === true || cur.inert === true) return false;
        if (typeof cur.hasAttribute === 'function') {
          if (
            cur.hasAttribute('hidden') ||
            cur.hasAttribute('inert') ||
            cur.getAttribute('aria-hidden') === 'true'
          ) {
            return false;
          }
        }
        if (
          cur.style &&
          (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')
        ) {
          return false;
        }
        if (cur !== prev && typeof cur.tagName === 'string') {
          const tag = _StringToUpperCase(_String(cur.tagName));
          if (tag === 'DETAILS' && !cur.open && cur.hasAttribute && !cur.hasAttribute('open')) {
            const pTag = typeof prev.tagName === 'string' ? _StringToUpperCase(_String(prev.tagName)) : '';
            if (pTag !== 'SUMMARY') return false;
          }
          if (tag === 'FIELDSET' && (cur.disabled === true || (cur.hasAttribute && cur.hasAttribute('disabled')))) {
            let firstLegend = null;
            const kids = cur.children || cur.childNodes || [];
            for (let k = 0; k < kids.length; k += 1) {
              const ch = kids[k];
              if (ch && typeof ch.tagName === 'string' && _StringToUpperCase(_String(ch.tagName)) === 'LEGEND') {
                firstLegend = ch;
                break;
              }
            }
            if (prev !== firstLegend) return false;
          }
        }
        prev = cur;
        cur = cur.parentElement || cur.parentNode;
        hops += 1;
      }
      if (win && typeof win.getComputedStyle === 'function') {
        try {
          const cs = win.getComputedStyle(candidate);
          if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
        } catch (_csErr) {
          // Ignore getComputedStyle error on detached mock elements.
        }
      }
      if (domPrims.hasNativeDom && typeof candidate.getClientRects === 'function') {
        try {
          const rects = candidate.getClientRects();
          if (!rects || rects.length === 0) return false;
        } catch (_rectErr) {
          // Ignore layout error in minimal environments.
        }
      }
      return true;
    };
    const badgeText = badge ? _String(badge.textContent || '') : `Addon: ${_String(displayName)}`;
    const attributionBadgeFacade = _ObjectFreeze(shadowThenableOnResolvedValue({
      get textContent() { return badgeText; },
      get tagName() { return 'SPAN'; },
      get role() { return 'note'; },
    }));
    try {
      if (!hasSchemaTree && (domPrims.hasNativeDom || domPrims.attachShadow || typeof body.attachShadow === 'function')) {
        const canvasHost = doc.createElement('div');
        canvasHost.className = 'ag-overlay-canvas-host';
        if (canvasHost.style) {
          canvasHost.style.position = 'relative';
          canvasHost.style.width = '100%';
          canvasHost.style.height = '100%';
          canvasHost.style.contain = 'layout paint';
          canvasHost.style.isolation = 'isolate';
        }
        const attachCanvasShadowOrFail = () => {
          const cInit = _ObjectCreate(null);
          defineSafeDataProp(cInit, 'mode', SHADOW_MODES.CLOSED);
          let attached = null;
          try {
            attached = domPrims.attachShadow
              ? domPrims.attachShadow(canvasHost, cInit)
              : canvasHost.attachShadow(cInit);
          } catch (_cErr) {
            if (isRestrictedPlugin || domPrims.hasNativeDom) {
              throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
            }
            attached = null;
          }
          if (!attached && (isRestrictedPlugin || domPrims.hasNativeDom)) {
            throw new _Error('ERR_RESTRICTED_SHADOW_ISOLATION_FAILED');
          }
          return attached;
        };
        canvasSr = attachCanvasShadowOrFail();
        if (canvasSr) {
          const cStyle = doc.createElement('style');
          cStyle.textContent = tokenCss;
          canvasSr.appendChild(cStyle);
          if (themeAndI18n && typeof themeAndI18n.createThemeHandle === 'function') {
            try {
              const th = themeAndI18n.createThemeHandle();
              if (th && typeof th.onDidChange === 'function') {
                canvasThemeUnsub = th.onDidChange((snap) => {
                  if (closed) return;
                  const nextMode = getOwn(snap, 'mode') || 'dark';
                  cStyle.textContent = themeAndI18n.buildTokenCss(nextMode);
                });
              }
            } catch (thErr) {
              reportNonFatal('overlay_canvas_theme_subscribe_failed', thErr);
            }
          }
          overlayBodyEl = doc.createElement('div');
          overlayBodyEl.className = 'ag-overlay-canvas-body';
          canvasSr.appendChild(overlayBodyEl);
          if (sr !== shadowHost) {
            const slotEl = doc.createElement('slot');
            slotEl.setAttribute('name', 'canvas');
            body.appendChild(slotEl);
            canvasHost.setAttribute('slot', 'canvas');
            shadowHost.appendChild(canvasHost);
          } else {
            body.appendChild(canvasHost);
          }
        }
      }
      if (canvasThemeUnsub) {
        const prevChromeCleanup = chromeCleanup;
        chromeCleanup = () => {
          try {
            canvasThemeUnsub();
          } catch (unsubErr) {
            reportNonFatal('overlay_canvas_theme_unsub_failed', unsubErr);
          }
          canvasThemeUnsub = null;
          if (prevChromeCleanup) prevChromeCleanup();
        };
      }
      let isOverlayComposing = false;
      let overlayCompositionEndAt = 0;
      if (typeof el.addEventListener === 'function') {
        el.addEventListener(
          'compositionstart',
          () => {
            isOverlayComposing = true;
          },
          true
        );
        el.addEventListener(
          'compositionend',
          () => {
            isOverlayComposing = false;
            overlayCompositionEndAt = _DateNow();
          },
          true
        );
      }
      const focusModalCandidate = (list, fromEnd) => {
        const start = fromEnd ? list.length - 1 : 0;
        const step = fromEnd ? -1 : 1;
        for (let idx = start; idx >= 0 && idx < list.length; idx += step) {
          const cand = list[idx];
          if (!cand || typeof cand.focus !== 'function') continue;
          cand.focus();
          if (!domPrims.hasNativeDom) return true;
          const nowActive = (canvasSr && canvasSr.activeElement) || sr.activeElement || doc.activeElement;
          if (nowActive === cand) return true;
        }
        return false;
      };
      if (isModal && typeof el.addEventListener === 'function') {
        el.addEventListener('keydown', (ev) => {
          const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
          if (evKey !== 'Tab' || typeof sr.querySelectorAll !== 'function') return;
          const focusableSel =
            'button:not(:disabled):not([disabled]):not([hidden]), input:not(:disabled):not([disabled]):not([hidden]), select:not(:disabled):not([disabled]):not([hidden]), textarea:not(:disabled):not([disabled]):not([hidden]), a[href]:not([hidden]), summary:not([hidden]), [tabindex]:not([tabindex="-1"]):not([hidden])';
          const headerFocusables = sr.querySelectorAll(focusableSel);
          const focusables = [];
          if (headerFocusables) {
            for (let i = 0; i < headerFocusables.length; i += 1) {
              const cand = headerFocusables[i];
              if (isOverlayFocusableVisible(cand, sr)) {
                pushSafe(focusables, cand);
              }
            }
          }
          if (canvasSr && typeof canvasSr.querySelectorAll === 'function') {
            const canvasFocusables = canvasSr.querySelectorAll(focusableSel);
            if (canvasFocusables) {
              for (let i = 0; i < canvasFocusables.length; i += 1) {
                const cand = canvasFocusables[i];
                if (isOverlayFocusableVisible(cand, canvasSr)) {
                  pushSafe(focusables, cand);
                }
              }
            }
          }
          if (focusables.length === 0) return;
          const first = focusables[0];
          const last = focusables[focusables.length - 1];
          const active = (canvasSr && canvasSr.activeElement) || sr.activeElement || doc.activeElement;
          const shiftKey = readEventModifierSafe(ev, 'shiftKey', domPrims.keyShiftKeyGet);
          if (shiftKey && active === first) {
            safePreventDefault(ev, domPrims);
            focusModalCandidate(focusables, true);
          } else if (!shiftKey && active === last) {
            safePreventDefault(ev, domPrims);
            focusModalCandidate(focusables, false);
          }
        });
      }
      if (typeof optGetTitle === 'function' && themeAndI18n && typeof themeAndI18n.onLocaleDidChange === 'function') {
        try {
          titleLocaleCleanup = themeAndI18n.onLocaleDidChange(() => {
            if (closed) return;
            try {
              const liveGetTitle = getOwn(opts, 'getTitle');
              const liveTitle = getOwn(opts, 'title');
              if (typeof liveGetTitle !== 'function') return;
              const nextTitle = _String(_ReflectApply(liveGetTitle, opts, []) || liveTitle || '');
              setTitle(nextTitle);
              el.setAttribute('aria-label', nextTitle || displayName || pluginId);
            } catch (err) {
              reportNonFatal('overlay_get_title_failed', err, true);
            }
          });
        } catch (err) {
          titleLocaleCleanup = null;
          reportNonFatal('overlay_locale_subscribe_failed', err);
        }
      }

      if (hasSchemaTree) {
        const optState = getOwn(opts, 'state');
        const optOnChange = getOwn(opts, 'onChange');
        const optOnAction = getOwn(opts, 'onAction');
        schemaController = createSchemaUiController(doc, body, {
          tree: optTree,
          state: optState || {},
          onChange: typeof optOnChange === 'function' ? optOnChange : null,
          onAction: typeof optOnAction === 'function' ? optOnAction : null,
          onError:
            typeof onPluginError === 'function'
              ? (err, kind) => onPluginError(`overlay_${kind || 'callback'}_failed: ${safeFormatErrorMessage(err)}`)
              : null,
          themeAndI18n,
        });
      }

      if (kind === OVERLAY_KINDS.POPUP) {
        parentModalEntry = findActiveModalHostForPopup(doc, pluginId);
      }
      const parent = (parentModalEntry && parentModalEntry.el) || doc.body || doc.documentElement;
      if (parent && typeof parent.appendChild === 'function') {
        parent.appendChild(el);
      }
      if (isModal) {
        modalEntry = _ObjectCreate(null);
        modalEntry.doc = doc;
        modalEntry.pluginId = pluginId;
        modalEntry.el = el;
        modalEntry.closing = false;
        modalEntry.children = [];
        pushSafe(v3ActiveModals, modalEntry);
      } else if (parentModalEntry) {
        pushSafe(parentModalEntry.children, close);
      }

      if (isModal && typeof el.showModal === 'function') {
        try {
          el.showModal();
        } catch (err) {
          reportNonFatal('overlay_show_modal_failed', err);
        }
      } else if (!isModal && typeof el.showPopover === 'function') {
        try {
          el.showPopover();
        } catch (err) {
          reportNonFatal('overlay_show_popover_failed', err);
        }
      }

      let defaultZone = PLACEMENT_ZONES.ANCHOR;
      if (kind === OVERLAY_KINDS.PANEL) {
        defaultZone = PLACEMENT_ZONES.DRAWER;
      } else if (kind === OVERLAY_KINDS.MODAL) {
        defaultZone = PLACEMENT_ZONES.SURFACE_CENTER;
      }
      const placementSpec = _ObjectCreate(null);
      defineSafeDataProp(placementSpec, 'zone', defaultZone);
      const optPlacement = getOwn(opts, 'placement');
      if (optPlacement && typeof optPlacement === 'object') {
        const placementKeys = _ObjectKeys(optPlacement);
        for (let i = 0; i < placementKeys.length; i += 1) {
          const pk = placementKeys[i];
          defineSafeDataProp(placementSpec, pk, getOwn(optPlacement, pk));
        }
      }
      tracker = placementEngine.trackElementPlacement(el, placementSpec);

      if (isModal && typeof el.addEventListener === 'function') {
        el.addEventListener('cancel', (ev) => {
          safePreventDefault(ev, domPrims);
          if (!isTrustedUiEvent(ev, el, domPrims)) return;
          if (isOverlayComposing || _DateNow() - overlayCompositionEndAt < 50) return;
          close();
        });
      }

      if (!isModal && getOwn(opts, 'closeOnOutsideClick') !== false && doc && typeof doc.addEventListener === 'function') {
        const onPointerDown = (ev) => {
          if (closed || !isTrustedUiEvent(ev, doc, domPrims)) return;
          const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [ev.target];
          if (arrayIncludesSafe(path, el)) return;
          const anchor = getOwn(placementSpec, 'anchorEl');
          if (anchor && (arrayIncludesSafe(path, anchor) || (typeof anchor.contains === 'function' && anchor.contains(ev.target)))) {
            return;
          }
          close();
        };
        doc.addEventListener('pointerdown', onPointerDown, true);
        outsideCleanup = () => doc.removeEventListener('pointerdown', onPointerDown, true);
      }

      if (win && typeof win.addEventListener === 'function') {
        const onKeyDown = (ev) => {
          if (closed || !ev) return;
          const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
          if (evKey !== 'Escape') return;
          if (v3EscapeStack.length > 0 && v3EscapeStack[v3EscapeStack.length - 1] !== close) return;
          const evComposing = readEventPropSafe(ev, 'isComposing', domPrims.keyIsComposingGet, false) === true;
          const evKeyCode = readEventPropSafe(ev, 'keyCode', domPrims.keyKeyCodeGet, 0);
          const evDefaultPrevented =
            readEventPropSafe(ev, 'defaultPrevented', domPrims.eventDefaultPreventedGet, false) === true;
          if (
            isOverlayComposing ||
            evComposing ||
            evKeyCode === 229 ||
            _DateNow() - overlayCompositionEndAt < 50 ||
            evDefaultPrevented
          ) {
            return;
          }
          if (!isTrustedUiEvent(ev, win, domPrims)) return;
          if (escapeHandlers.length > 0) {
            const topHandler = escapeHandlers[escapeHandlers.length - 1];
            escapeHandlers.length -= 1;
            safePreventDefault(ev, domPrims);
            if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
            try {
              if (topHandler() !== false) return;
            } catch (err) {
              reportNonFatal('overlay_escape_handler_failed', err, true);
              return;
            }
          }
          safePreventDefault(ev, domPrims);
          if (typeof ev.stopImmediatePropagation === 'function') ev.stopImmediatePropagation();
          close();
        };
        win.addEventListener('keydown', onKeyDown, true);
        escCleanup = () => win.removeEventListener('keydown', onKeyDown, true);
      }

      pushSafe(v3EscapeStack, close);
      notifyPortalClaim(true);
      _SetAdd(activeOverlays, close);
      isOverlayMounted = true;
      if (overlayRegistry && typeof overlayRegistry.register === 'function') {
        overlayRegistry.register(overlayId, {
          id: overlayId,
          pluginId,
          kind,
          surfaceMode: kind,
          role: 'dialog',
          getTitle: () => {
            const liveGetTitle = getOwn(opts, 'getTitle');
            const liveTitle = getOwn(opts, 'title');
            return typeof liveGetTitle === 'function'
              ? _String(_ReflectApply(liveGetTitle, opts, []) || liveTitle || '')
              : _String(liveTitle || '');
          },
          attributionText: badge ? _String(badge.textContent || '') : `Addon: ${displayName}`,
          getPlacement: () =>
            normalizeOverlayPlacementDto(
              tracker
                ? typeof tracker.getLastPlacement === 'function'
                  ? tracker.getLastPlacement()
                  : tracker.reposition()
                : null
            ),
          reposition: () => normalizeOverlayPlacementDto(tracker ? tracker.reposition() : null),
          getLocale: () => (themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? _String(themeAndI18n.getLocale() || 'en') : 'en'),
          getLocaleSwitchSnapshot: () => readLocaleSwitchSnapshot(sr, themeAndI18n),
          hasCanvasBody: !hasSchemaTree,
          getNodeIds: () => (canvasSr ? collectOverlayNodeIds(canvasSr) : collectOverlayNodeIds(sr)),
          getFocusedNodeId: () =>
            (canvasSr ? findFocusedOverlayNodeId(canvasSr, doc) : null) || findFocusedOverlayNodeId(sr, doc),
          getStyleText: () => (chromeStyleEl ? _String(chromeStyleEl.textContent || '') : null),
          getBorderRadius: () => (el && el.style ? el.style.borderRadius || null : null),
          isOpen: () => !closed,
          getState: () => (schemaController ? schemaController.getMaskedState() : null),
          getNodeSnapshot: (target) => {
            const inCanvas = canvasSr ? resolveOverlayTargetElement(canvasSr, canvasSr, target) : null;
            const found = inCanvas || resolveOverlayTargetElement(sr, sr, target);
            return buildOverlayNodeSnapshot(found, inCanvas ? canvasSr : sr, doc);
          },
          getTargetViewportBox: (target) => {
            const searchRoot = canvasSr || sr;
            const found = resolveOverlayTargetElement(searchRoot, searchRoot, target) || (canvasSr ? resolveOverlayTargetElement(sr, sr, target) : null);
            return readElementViewportBox(found);
          },
        });
      }
    } catch (mountErr) {
      close();
      throw mountErr;
    }

    return _ObjectFreeze(shadowThenableOnResolvedValue({
      overlayId,
      kind,
      surfaceMode: kind,
      element: hasSchemaTree ? null : isRestrictedPlugin ? null : el,
      bodyEl: hasSchemaTree ? null : overlayBodyEl, // Tier-2 schema overlays keep DOM host-owned; Tier-3 canvas overlays expose isolated bodyEl
      attributionBadge: attributionBadgeFacade,
      pushEscapeHandler(fn) {
        if (closed || typeof fn !== 'function') return () => {};
        pushSafe(escapeHandlers, fn);
        return () => {
          for (let i = escapeHandlers.length - 1; i >= 0; i -= 1) {
            if (escapeHandlers[i] === fn) {
              for (let j = i; j < escapeHandlers.length - 1; j += 1) {
                defineSafeDataProp(escapeHandlers, j, escapeHandlers[j + 1]);
              }
              escapeHandlers.length -= 1;
              break;
            }
          }
        };
      },
      getPlacement: () => (tracker ? tracker.reposition() : null),
      reposition: () => (tracker ? tracker.reposition() : null),
      update(nextTree, nextState) {
        if (!hasSchemaTree) {
          throw new _Error('ERR_OVERLAY_NOT_SCHEMA_DRIVEN');
        }
        if (closed || !schemaController) return;
        schemaController.update(nextTree, nextState);
        if (tracker) tracker.reposition();
      },
      setTitle(nextTitle) {
        if (!closed && typeof setTitle === 'function') setTitle(nextTitle);
      },
      getState: () => (schemaController ? schemaController.getState() : null),
      getElementById: () => null,
      close,
    }));
  }

  function createStyleElementSafe(cssText) {
    assertActive();
    const check = validateSafeCssText(cssText, { scope: STYLE_SCOPES.OWNER });
    if (!check.ok) {
      throw new _Error(check.reason || 'ERR_UNSAFE_CSS_CONSTRUCT');
    }
    const styleEl = doc.createElement('style');
    styleEl.setAttribute('data-addon-host-owner', pluginId);
    styleEl.textContent = _String(cssText);
    return styleEl;
  }

  const canvasTokenStyles = new _WeakMap();

  function mountCanvas(slotId, opts) {
    assertActive();
    const canvasOpts = _ObjectCreate(null);
    if (opts && typeof opts === 'object') {
      const optKeys = _ObjectKeys(opts);
      for (let i = 0; i < optKeys.length; i += 1) {
        const k = optKeys[i];
        defineSafeDataProp(canvasOpts, k, getOwn(opts, k));
      }
    }
    defineSafeDataProp(canvasOpts, 'shadow', true);
    const slotHandle = slotManager.mountSlot(pluginMeta, slotId, canvasOpts);
    const targetRoot =
      (slotHandle && slotHandle.shadowRoot) ||
      (slotHandle && typeof slotHandle.getRootNode === 'function' ? slotHandle.getRootNode() : null);
    if (targetRoot && targetRoot !== doc && themeAndI18n) {
      const modeNow = themeAndI18n.getSnapshot().mode;
      const existingTokenStyle = _WeakMapGet(canvasTokenStyles, targetRoot);
      const isAttached = _Boolean(
        existingTokenStyle &&
          (existingTokenStyle.parentNode === targetRoot ||
            (existingTokenStyle.parentNode === undefined &&
              (typeof targetRoot.contains !== 'function' || targetRoot.contains(existingTokenStyle))))
      );
      if (isAttached) {
        existingTokenStyle.textContent = themeAndI18n.buildTokenCss(modeNow);
      } else {
        const tokenStyle = doc.createElement('style');
        tokenStyle.setAttribute('data-addon-host-tokens', '1');
        tokenStyle.textContent = themeAndI18n.buildTokenCss(modeNow);
        if (typeof targetRoot.insertBefore === 'function' && targetRoot.firstChild) {
          targetRoot.insertBefore(tokenStyle, targetRoot.firstChild);
        } else if (typeof targetRoot.appendChild === 'function') {
          targetRoot.appendChild(tokenStyle);
        }
        _WeakMapSet(canvasTokenStyles, targetRoot, tokenStyle);
        if (typeof themeAndI18n.createThemeHandle === 'function') {
          try {
            const th = themeAndI18n.createThemeHandle(addDisposer);
            if (th && typeof th.onDidChange === 'function') {
              th.onDidChange((snap) => {
                try {
                  tokenStyle.textContent = themeAndI18n.buildTokenCss(getOwn(snap, 'mode'));
                } catch (err) {
                  reportNonFatal('canvas_theme_sync_failed', err);
                }
              });
            }
          } catch (err) {
            reportNonFatal('canvas_theme_subscribe_failed', err);
          }
        }
      }
    }
    return slotHandle;
  }

  const meta = _ObjectFreeze({
    pluginId,
    displayName,
    version: getOwn(pluginMeta, 'version') || '0.0.0',
    trustLevel: effectiveTrustLevel,
    sourceSchemaVersion: getOwn(pluginMeta, 'sourceSchemaVersion') || 4,
  });

  const getRemoteBridgeStateFn = () => {
    if (!supportsRemoteHostBridge) {
      return _ObjectFreeze(shadowThenableOnResolvedValue({ available: false, connected: false, baseUrl: null }));
    }
    try {
      const st = hostBridge.getRemoteBridgeStatus();
      const rawBaseUrl = getOwn(st, 'baseUrl');
      return _ObjectFreeze(shadowThenableOnResolvedValue({
        available: true,
        connected: !!(st && getOwn(st, 'connected') === true),
        baseUrl: typeof rawBaseUrl === 'string' ? rawBaseUrl : null,
      }));
    } catch (_err) {
      reportSafeWarn(`context-v3:getRemoteBridgeSnapshot(${pluginId})`, _err);
      return _ObjectFreeze(shadowThenableOnResolvedValue({ available: true, connected: false, baseUrl: null }));
    }
  };

  // ISP + SOLID #0: Expose ONLY abstract capabilities and surface — NEVER raw hostProfileId
  const env = _ObjectFreeze({
    surface: surface === HOST_SURFACES.REMOTE_WEB ? HOST_SURFACES.REMOTE_WEB : HOST_SURFACES.DESKTOP,
    hostVersion: typeof hostVersion === 'string' && hostVersion ? hostVersion : HOST_VERSION,
    get layoutMode() {
      return detectLayoutMode(win);
    },
    capabilities: _ObjectFreeze({
      get hasLocalLoopback() {
        return hasDesktopLoopback || (hasRemoteLoopbackViaBridge && isRemoteHostBridgeConnected());
      },
      get hasRemoteHostBridge() {
        return isRemoteHostBridgeConnected();
      },
      hasNetHttps,
      hasSecrets: hasSecretsCapability,
      get secretsPersistence() {
        return getSecretsPersistenceMode();
      },
      hasConfigBridge: !!hasConfigBridge,
      hasConfigBackups: !!(
        hasConfigBridge &&
        hostBridge &&
        typeof hostBridge.listConfigBackups === 'function' &&
        typeof hostBridge.restoreConfigBackup === 'function'
      ),
      hasSettingsBridge: !!hasSettingsBridge,
      hasDocumentTransform,
      hasStructuredDiagnostics: true,
    }),
    getRemoteBridgeState() {
      assertActive();
      return getRemoteBridgeStateFn();
    },
    onRemoteBridgeChange(cb) {
      assertActive();
      if (typeof cb !== 'function') throw new _Error('ERR_INVALID_REMOTE_BRIDGE_LISTENER');
      const rawUnsub = eventBus.on(pluginId, 'host:remote-bridge-changed', (payload) => {
        const rawBaseUrl = getOwn(payload, 'baseUrl');
        cb(
          _ObjectFreeze(shadowThenableOnResolvedValue({
            available: supportsRemoteHostBridge,
            connected: !!(payload && getOwn(payload, 'connected') === true),
            baseUrl: typeof rawBaseUrl === 'string' ? rawBaseUrl : null,
          }))
        );
      });
      const unsub = () => {
        removeDisposer(unsub);
        rawUnsub();
      };
      addDisposer(unsub);
      return unsub;
    },
    openExternal(url) {
      return browserIo.openExternal(url);
    },
  });

  const ui = _ObjectFreeze({
    // Tier 1: Zero-DOM Semantic Host Surfaces
    showToast(opts) {
      assertActive();
      return toastManager.showToast(pluginMeta, opts);
    },
    confirm(opts) {
      assertActive();
      return toastManager.confirm(pluginMeta, opts);
    },
    prompt(opts) {
      assertActive();
      return toastManager.prompt(pluginMeta, opts);
    },
    registerCommand(commandId, spec) {
      assertActive();
      return registerCommand(commandId, spec);
    },
    listCommands() {
      assertActive();
      return listCommands();
    },
    invokeCommand() {
      assertActive();
      return _ReflectApply(invokeCommand, undefined, arguments);
    },
    registerStatusItem(spec) {
      assertActive();
      const handle = statusItemRegistry.registerStatusItem(pluginId, spec);
      const disposer = () => handle.dispose();
      addDisposer(disposer);
      const origDispose = handle.dispose;
      return _ObjectFreeze({
        id: handle.id,
        update: handle.update,
        dispose() {
          removeDisposer(disposer);
          return origDispose();
        },
      });
    },
    registerSectionAction(spec) {
      assertActive();
      if (!allowSectionActions) {
        throw new _Error('ERR_UI_SECTION_ACTIONS_FORBIDDEN');
      }
      if (!sectionActionRegistry || typeof sectionActionRegistry.registerSectionAction !== 'function') {
        throw new _Error('ERR_SECTION_ACTIONS_UNAVAILABLE');
      }
      const handle = sectionActionRegistry.registerSectionAction(pluginId, spec);
      const disposer = () => handle.dispose();
      addDisposer(disposer);
      const origDispose = handle.dispose;
      return _ObjectFreeze({
        id: handle.id,
        target: handle.target,
        update: handle.update,
        dispose() {
          removeDisposer(disposer);
          return origDispose();
        },
      });
    },
    hasSectionTarget(targetId) {
      assertActive();
      return !!(
        sectionActionRegistry &&
        typeof sectionActionRegistry.hasTarget === 'function' &&
        sectionActionRegistry.hasTarget(targetId)
      );
    },
    openHostBridgeDialog() {
      assertActive();
      if (typeof openHostBridgeDialog === 'function') {
        return openHostBridgeDialog();
      }
      return _ObjectFreeze(shadowThenableOnResolvedValue({
        ok: false,
        reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
        diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
      }));
    },
    registerSettingsPage(spec) {
      assertActive();
      if (
        getOwn(pluginMeta, 'trustLevel') !== TRUST_LEVELS.TRUSTED &&
        spec &&
        typeof spec === 'object' &&
        typeof getOwn(spec, 'render') === 'function' &&
        !(getOwn(spec, 'schema') && typeof getOwn(spec, 'schema') === 'object') &&
        typeof getOwn(spec, 'getSchema') !== 'function'
      ) {
        throw new _Error('ERR_RESTRICTED_CANVAS_FORBIDDEN');
      }
      const handle = settingsPageCoordinator.registerSettingsPage(pluginMeta, spec);
      const disposer = () => handle.dispose();
      addDisposer(disposer);
      const origDispose = handle.dispose;
      return _ObjectFreeze({
        id: handle.id,
        open: handle.open,
        update: handle.update,
        dispose() {
          removeDisposer(disposer);
          return origDispose();
        },
      });
    },

    // Tier 2: Host-Positioned Overlays + Typed Declarative Schema
    openPopup(opts) {
      return openPositionedOverlay(OVERLAY_KINDS.POPUP, opts);
    },
    openModal(opts) {
      return openPositionedOverlay(OVERLAY_KINDS.MODAL, opts);
    },
    openPanel(opts) {
      return openPositionedOverlay(OVERLAY_KINDS.PANEL, opts);
    },

    // Tier 3: Controlled Escape Hatch
    mountCanvas,
    createStyleElementSafe,
    injectStyle(styleId, cssText, opts) {
      assertActive();
      return styleManager.injectStyle(pluginMeta, styleId, cssText, opts);
    },
    removeStyle(styleId) {
      assertActive();
      return styleManager.removeStyle(pluginId, styleId);
    },
    getSurfaceBounds(surfaceIdOrOpts) {
      assertActive();
      return surfaceGeometry.getSurfaceBounds(surfaceIdOrOpts);
    },
    getActiveSurface() {
      assertActive();
      return surfaceGeometry.getActiveSurface();
    },
    listSurfaces() {
      assertActive();
      return surfaceGeometry.listSurfaces();
    },
  });

  const rawStoragePerm = getOwn(perms, 'storage');
  const storagePerm = rawStoragePerm && typeof rawStoragePerm === 'object' ? rawStoragePerm : null;
  const isolationMeta = getOwn(pluginMeta, 'isolation');
  const storage = storageV3.createPluginStorage(pluginId, {
    namespace:
      getOwn(storagePerm, 'namespace') ||
      getOwn(isolationMeta, 'storageNamespace') ||
      pluginId,
    maxBytes: getOwn(storagePerm, 'maxBytes') || 65536,
    assertActive,
    registerDisposer: addDisposer,
    unregisterDisposer: removeDisposer,
  });

  const events = _ObjectFreeze({
    on(topic, handler) {
      assertActive();
      const rawUnsub = eventBus.on(pluginId, topic, handler);
      const unsub = () => {
        removeDisposer(unsub);
        rawUnsub();
      };
      addDisposer(unsub);
      return unsub;
    },
    once(topic, handler) {
      assertActive();
      const rawUnsub = eventBus.once(pluginId, topic, handler);
      const unsub = () => {
        removeDisposer(unsub);
        rawUnsub();
      };
      addDisposer(unsub);
      return unsub;
    },
    emit(topic, payload) {
      assertActive();
      return eventBus.emit(pluginId, topic, payload);
    },
  });

  const services = _ObjectFreeze({
    provide(serviceName, impl, opts) {
      assertActive();
      const handle = serviceBus.provide(pluginMeta, serviceName, impl, opts);
      const origDispose = handle.dispose;
      const disposer = () => origDispose();
      addDisposer(disposer);
      return _ObjectFreeze({
        name: handle.name,
        dispose() {
          removeDisposer(disposer);
          return origDispose();
        },
      });
    },
    has(serviceName) {
      assertActive();
      return serviceBus.has(pluginId, serviceName);
    },
    list() {
      assertActive();
      return serviceBus.list(pluginId);
    },
    // Avoid rest/spread iteration over Array.prototype[Symbol.iterator] when forwarding arguments.
    call() {
      assertActive();
      const callArgs = [];
      defineSafeDataProp(callArgs, 0, pluginId);
      for (let i = 0; i < arguments.length; i += 1) {
        defineSafeDataProp(callArgs, i + 1, arguments[i]);
      }
      return _ReflectApply(serviceBus.call, undefined, callArgs);
    },
    onDidChange(serviceName, cb) {
      assertActive();
      if (!serviceBus || typeof serviceBus.onDidChange !== 'function') {
        return () => {};
      }
      const rawUnsub = serviceBus.onDidChange(pluginId, serviceName, cb);
      const unsub = () => {
        removeDisposer(unsub);
        rawUnsub();
      };
      addDisposer(unsub);
      return unsub;
    },
    whenReady(serviceName, opts) {
      assertActive();
      if (!serviceBus || typeof serviceBus.whenReady !== 'function') {
        return makeResolvedPromise(serviceBus ? serviceBus.has(pluginId, serviceName) : false);
      }
      return serviceBus.whenReady(pluginId, serviceName, opts);
    },
  });

  const lifecycle = _ObjectFreeze({
    signal: abortController ? abortController.signal : null,
    get isVisible() {
      return !!(doc ? !doc.hidden : true);
    },
    onVisibilityChange(cb) {
      assertActive();
      if (typeof cb !== 'function') throw new _Error('ERR_INVALID_VISIBILITY_LISTENER');
      let lastVisible = doc ? !doc.hidden : true;
      const emit = (reason) => {
        const nextVisible = doc ? !doc.hidden : true;
        if (nextVisible === lastVisible && reason === 'visibilitychange') return;
        lastVisible = nextVisible;
        cb(_ObjectFreeze(shadowThenableOnResolvedValue({ visible: nextVisible, reason })));
      };
      const cleanups = [];
      if (doc && typeof doc.addEventListener === 'function') {
        pushSafe(cleanups, addManagedListener(doc, 'visibilitychange', () => emit('visibilitychange')));
      }
      if (win && typeof win.addEventListener === 'function') {
        pushSafe(cleanups, addManagedListener(win, 'focus', () => emit('focus')));
        pushSafe(cleanups, addManagedListener(win, 'blur', () => emit('blur')));
      }
      return () => {
        for (let i = 0; i < cleanups.length; i += 1) {
          try {
            cleanups[i]();
          } catch (err) {
            reportNonFatal('visibility_cleanup_failed', err);
          }
        }
      };
    },
    whenDomReady() {
      assertActive();
      if (!doc || doc.readyState !== 'loading') {
        return makeResolvedPromise(true);
      }
      return hardenReturnedPromise(
        new _Promise((resolve) => {
          let settled = false;
          let removeReady = null;
          let onAbort = null;
          const finish = (ready) => {
            if (settled) return;
            settled = true;
            if (removeReady) {
              try {
                removeReady();
              } catch (err) {
                reportNonFatal('dom_ready_cleanup_failed', err);
              }
              removeReady = null;
            }
            if (abortController && abortController.signal && onAbort && typeof abortController.signal.removeEventListener === 'function') {
              try {
                abortController.signal.removeEventListener('abort', onAbort);
              } catch (err) {
                reportNonFatal('dom_ready_abort_cleanup_failed', err);
              }
            }
            resolve(!!ready);
          };
          onAbort = () => finish(false);
          if (abortController && abortController.signal && typeof abortController.signal.addEventListener === 'function') {
            abortController.signal.addEventListener('abort', onAbort, ONCE_LISTENER_OPTIONS);
          }
          if (typeof doc.addEventListener === 'function') {
            removeReady = addManagedListener(doc, 'DOMContentLoaded', () => finish(true), ONCE_LISTENER_OPTIONS);
          } else {
            finish(true);
          }
        })
      );
    },
    setTimeout(fn, delayMs) {
      assertActive();
      if (typeof fn !== 'function') throw new _Error('ERR_INVALID_TIMER_CALLBACK');
      let id = null;
      let done = false;
      if (timers.setTimeout) {
        id = timers.setTimeout(() => {
          done = true;
          if (id !== null && id !== undefined) _SetDelete(activeTimeouts, id);
          runSafe(fn);
        }, delayMs);
      }
      if (!done && id !== null && id !== undefined) {
        _SetAdd(activeTimeouts, id);
      }
      return id;
    },
    clearTimeout(id) {
      _SetDelete(activeTimeouts, id);
      if (timers.clearTimeout) timers.clearTimeout(id);
    },
    setInterval(fn, intervalMs) {
      assertActive();
      if (typeof fn !== 'function') throw new _Error('ERR_INVALID_TIMER_CALLBACK');
      const id = timers.setInterval
        ? timers.setInterval(() => {
            runSafe(fn);
          }, intervalMs)
        : null;
      if (id !== null && id !== undefined) {
        _SetAdd(activeIntervals, id);
      }
      return id;
    },
    clearInterval(id) {
      _SetDelete(activeIntervals, id);
      if (timers.clearInterval) timers.clearInterval(id);
    },
    createDisposableStore() {
      assertActive();
      const entries = [];
      let storeDisposed = false;
      const disposeStore = () => {
        if (storeDisposed) return;
        storeDisposed = true;
        if (typeof removeDisposer === 'function') {
          removeDisposer(disposeStore);
        }
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const d = entries[i];
          try {
            if (typeof d === 'function') d();
            else if (d && typeof d.dispose === 'function') d.dispose();
            else if (d && typeof d.unregister === 'function') d.unregister();
          } catch (err) {
            reportNonFatal('disposable_store_dispose_failed', err, true);
          }
        }
        entries.length = 0;
      };
      addDisposer(disposeStore);
      return _ObjectFreeze({
        get isDisposed() {
          return storeDisposed;
        },
        add(disposable) {
          if (storeDisposed) {
            try {
              if (typeof disposable === 'function') disposable();
              else if (disposable && typeof disposable.dispose === 'function') disposable.dispose();
              else if (disposable && typeof disposable.unregister === 'function') disposable.unregister();
            } catch (err) {
              reportNonFatal('disposable_store_late_dispose_failed', err, true);
            }
            return disposable;
          }
          if (disposable && (typeof disposable === 'function' || typeof disposable.dispose === 'function' || typeof disposable.unregister === 'function')) {
            pushSafe(entries, disposable);
          }
          return disposable;
        },
        dispose: disposeStore,
      });
    },
    onDispose(fn) {
      assertActive();
      addDisposer(fn);
    },
    addManagedListener,
    runSafe,
    dispose: disposeSelf,
  });

  const clipboard = _ObjectFreeze({
    writeText(text) {
      return browserIo.writeClipboardText(text);
    },
  });

  const files = _ObjectFreeze({
    exportText(opts) {
      return browserIo.exportText(opts);
    },
    importText(opts) {
      return browserIo.importText(opts);
    },
  });

  const security = _ObjectFreeze({
    redactText(text) {
      assertActive();
      return redactSensitiveText(text);
    },
    sanitizeError(err, opts) {
      assertActive();
      return sanitizeError(err, opts);
    },
  });

  const isDesktopSurface = surface === HOST_SURFACES.DESKTOP;
  const pluginVersion = typeof getOwn(pluginMeta, 'version') === 'string' ? getOwn(pluginMeta, 'version') : null;
  const effectiveHostVersion = typeof hostVersion === 'string' && hostVersion ? hostVersion : HOST_VERSION;
  const updates = _ObjectFreeze({
    getStatus() {
      assertActive();
      if (isDesktopSurface && hostBridge && typeof hostBridge.getPluginUpdateStatus === 'function') {
        return safeResolveAndThen(hostBridge.getPluginUpdateStatus(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_UPDATE_STATUS_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              pluginId,
              currentVersion: pluginVersion,
              latestVersion: pluginVersion,
              updateAvailable: false,
              reason: 'ERR_UPDATE_STATUS_FAILED',
              diagnostic: makeLocalDiag('ERR_UPDATE_STATUS_FAILED'),
            },
            'ERR_UPDATE_STATUS_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        freezeUpdateResult(
          {
            ok: true,
            supported: false,
            pluginId,
            currentVersion: pluginVersion,
            latestVersion: pluginVersion,
            updateAvailable: false,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
            host: {
              currentVersion: effectiveHostVersion,
              latestVersion: effectiveHostVersion,
              updateAvailable: false,
              restartRequired: false,
              stagedVersion: null,
            },
          },
          'ERR_UPDATE_DESKTOP_ONLY'
        )
      );
    },
    check() {
      assertActive();
      if (isDesktopSurface && hostBridge && typeof hostBridge.checkPluginUpdate === 'function') {
        return safeResolveAndThen(hostBridge.checkPluginUpdate(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_UPDATE_CHECK_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              pluginId,
              updateAvailable: false,
              reason: 'ERR_UPDATE_CHECK_FAILED',
              diagnostic: makeLocalDiag('ERR_UPDATE_CHECK_FAILED'),
            },
            'ERR_UPDATE_CHECK_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        freezeUpdateResult(
          {
            ok: false,
            supported: false,
            pluginId,
            updateAvailable: false,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
            diagnostic: makeLocalDiag('ERR_UPDATE_DESKTOP_ONLY'),
          },
          'ERR_UPDATE_DESKTOP_ONLY'
        )
      );
    },
    requestUpdate() {
      assertActive();
      if (isDesktopSurface && !hasActiveUserGesture(win)) {
        return makeResolvedPromise(
          freezeUpdateResult(
            {
              ok: false,
              supported: true,
              applied: false,
              pluginId,
              reason: 'ERR_UPDATE_USER_GESTURE_REQUIRED',
              diagnostic: makeLocalDiag('ERR_UPDATE_USER_GESTURE_REQUIRED'),
            },
            'ERR_UPDATE_USER_GESTURE_REQUIRED'
          )
        );
      }
      if (isDesktopSurface && hostBridge && typeof hostBridge.requestPluginUpdate === 'function') {
        return safeResolveAndThen(hostBridge.requestPluginUpdate(pluginId), (res) => {
          if (res && typeof res === 'object') {
            return freezeUpdateResult(res, 'ERR_PLUGIN_UPDATE_FAILED');
          }
          return freezeUpdateResult(
            {
              ok: false,
              supported: true,
              applied: false,
              pluginId,
              reason: 'ERR_PLUGIN_UPDATE_FAILED',
              diagnostic: makeLocalDiag('ERR_PLUGIN_UPDATE_FAILED'),
            },
            'ERR_PLUGIN_UPDATE_FAILED'
          );
        });
      }
      return makeResolvedPromise(
        freezeUpdateResult(
          {
            ok: false,
            supported: false,
            applied: false,
            pluginId,
            reason: 'ERR_UPDATE_DESKTOP_ONLY',
            diagnostic: makeLocalDiag('ERR_UPDATE_DESKTOP_ONLY'),
          },
          'ERR_UPDATE_DESKTOP_ONLY'
        )
      );
    },
    onStatusChange(callback) {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_UPDATE_LISTENER');
      }
      if (typeof onUpdateStatusChange === 'function') {
        return onUpdateStatusChange(callback);
      }
      return () => {};
    },
  });

  const ctx = {};
  defineSafeReadOnlyProp(ctx, 'apiVersion', 3);
  defineSafeReadOnlyProp(ctx, 'meta', meta);
  defineSafeReadOnlyProp(ctx, 'env', env);
  defineSafeReadOnlyProp(ctx, 'theme', themeAndI18n.createThemeHandle(addDisposer));
  defineSafeReadOnlyProp(ctx, 'i18n', themeAndI18n.createI18nHandle(addDisposer));
  defineSafeReadOnlyProp(ctx, 'ui', ui);
  defineSafeReadOnlyProp(ctx, 'storage', storage);
  defineSafeReadOnlyProp(ctx, 'events', events);
  defineSafeReadOnlyProp(ctx, 'services', services);
  defineSafeReadOnlyProp(ctx, 'lifecycle', lifecycle);
  defineSafeReadOnlyProp(ctx, 'clipboard', clipboard);
  defineSafeReadOnlyProp(ctx, 'files', files);
  defineSafeReadOnlyProp(ctx, 'security', security);
  defineSafeReadOnlyProp(ctx, 'updates', updates);

  // Capability-gated namespaces: strictly omitted when not declared/permitted/supported.
  // Uses null-prototype property descriptors to isolate capability registration in shared World 998.
  if (hasNetCapability) {
    const baseNetHttps = _ArrayIsArray(netHttpsHosts) ? netHttpsHosts : [];
    const baseNetLoopback = _ArrayIsArray(netLocalLoopback) ? netLocalLoopback : [];
    defineSafeReadOnlyProp(
      ctx,
      'net',
      _ObjectFreeze({
        canFetch(url) {
          assertActive();
          const allowLoopbackNow = !!(hasDesktopLoopback || (hasRemoteLoopbackViaBridge && isRemoteHostBridgeConnected()));
          const check = evaluateNetRequest(
            url,
            { method: 'GET' },
            {
              httpsHosts: baseNetHttps,
              localLoopback: baseNetLoopback,
              allowLoopback: allowLoopbackNow,
              forbiddenHosts: [],
            }
          );
          return _ObjectFreeze(shadowThenableOnResolvedValue({
            allowed: !!check.ok,
            channel: check.channel || null,
            reason: check.ok ? null : check.reason || null,
            requiresUserApproval: !!(!check.ok && netUserApprovedHttps),
          }));
        },
        fetch(url, init = {}) {
          assertActive();
          const rawInit = init && typeof init === 'object' ? init : {};
          const rawSignal = getOwn(rawInit, 'signal');
          const reqSignal = rawSignal && typeof rawSignal === 'object' ? rawSignal : null;
          if (reqSignal && reqSignal.aborted) {
            return makeResolvedPromise(
              decorateNetResponse({
                ok: false,
                reason: CORE_ERROR_CODES.NET_ABORTED,
                aborted: true,
                diagnostic: makeLocalDiag(CORE_ERROR_CODES.NET_ABORTED),
              })
            );
          }
          const rawSecretHeaders = getOwn(rawInit, 'secretHeaders');
          if (!hasSecretsCapability && rawSecretHeaders !== undefined && rawSecretHeaders !== null) {
            return makeResolvedPromise(
              decorateNetResponse({
                ok: false,
                reason: 'ERR_SECRETS_NOT_DECLARED',
                diagnostic: makeLocalDiag('ERR_SECRETS_NOT_DECLARED'),
              })
            );
          }
          v3NetReqSeq += 1;
          const requestId = `${pluginId}:${v3NetReqSeq}:${_DateNow()}`;
          const cleanInit = {};
          const keys = _ObjectKeys(rawInit);
          for (let i = 0; i < keys.length; i += 1) {
            const k = keys[i];
            if (!hasSecretsCapability && k === 'secretHeaders') continue;
            defineSafeDataProp(cleanInit, k, getOwn(rawInit, k));
          }
          defineSafeDataProp(cleanInit, 'requestId', requestId);
          if (!reqSignal) {
            return safeResolveAndThen(hostBridge.netFetch(pluginId, url, cleanInit), decorateNetResponse);
          }
          return hardenReturnedPromise(
            new _Promise((resolve, reject) => {
              let settled = false;
              const cleanup = () => {
                if (typeof reqSignal.removeEventListener === 'function') {
                  try {
                    reqSignal.removeEventListener('abort', onAbort);
                  } catch (err) {
                    reportNonFatal('net_abort_listener_cleanup_failed', err);
                  }
                }
              };
              const finish = (val) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(decorateNetResponse(val));
              };
              const onAbort = () => {
                if (hostBridge && typeof hostBridge.abortNetFetch === 'function') {
                  try {
                    observeAsyncValue(hostBridge.abortNetFetch(requestId, pluginId), undefined, (abortErr) => {
                      reportNonFatal('net_abort_bridge_call_rejected', abortErr);
                      return undefined;
                    });
                  } catch (err) {
                    reportNonFatal('net_abort_bridge_call_failed', err);
                  }
                }
                finish({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, diagnostic: makeLocalDiag(CORE_ERROR_CODES.NET_ABORTED) });
              };
              const fail = (err) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(err);
              };
              if (typeof reqSignal.addEventListener === 'function') {
                reqSignal.addEventListener('abort', onAbort, ONCE_LISTENER_OPTIONS);
              }
              if (reqSignal.aborted) {
                onAbort();
                return;
              }
              let rawNetRes;
              try {
                rawNetRes = hostBridge.netFetch(pluginId, url, cleanInit);
              } catch (syncErr) {
                fail(syncErr);
                return;
              }
              const obs = observeAsyncValue(rawNetRes, (val) => finish(val), fail);
              if (!obs.isAsync) {
                finish(obs.value);
              }
            })
          );
        },
        resolvePort(target) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                reason: 'ERR_PORT_ALLOC_NOT_DECLARED',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOC_NOT_DECLARED'),
              })
            );
          }
          if (!cleanTarget) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: '',
                reason: 'ERR_PORT_TARGET_INVALID',
                diagnostic: makeLocalDiag('ERR_PORT_TARGET_INVALID'),
              })
            );
          }
          if (!hostBridge || typeof hostBridge.resolveNetPort !== 'function') {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOCATOR_UNAVAILABLE'),
              })
            );
          }
          return safeResolveAndThen(hostBridge.resolveNetPort(pluginId, cleanTarget), (res) => freezePortResult(res));
        },
        allocatePort(target, options = {}) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                reason: 'ERR_PORT_ALLOC_NOT_DECLARED',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOC_NOT_DECLARED'),
              })
            );
          }
          if (!hasDesktopLoopback) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                reason: 'ERR_PORT_MUTATION_DESKTOP_ONLY',
                diagnostic: makeLocalDiag('ERR_PORT_MUTATION_DESKTOP_ONLY'),
              })
            );
          }
          if (!cleanTarget) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: '',
                reason: 'ERR_PORT_TARGET_INVALID',
                diagnostic: makeLocalDiag('ERR_PORT_TARGET_INVALID'),
              })
            );
          }
          if (!hostBridge || typeof hostBridge.allocateNetPort !== 'function') {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOCATOR_UNAVAILABLE'),
              })
            );
          }
          const rawOpts = options && typeof options === 'object' ? options : {};
          return safeResolveAndThen(
            hostBridge.allocateNetPort(pluginId, cleanTarget, { forceRotate: getOwn(rawOpts, 'forceRotate') === true }),
            (res) => freezePortResult(res)
          );
        },
        releasePort(target) {
          assertActive();
          const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                released: false,
                reason: 'ERR_PORT_ALLOC_NOT_DECLARED',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOC_NOT_DECLARED'),
              })
            );
          }
          if (!hasDesktopLoopback) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                released: false,
                reason: 'ERR_PORT_MUTATION_DESKTOP_ONLY',
                diagnostic: makeLocalDiag('ERR_PORT_MUTATION_DESKTOP_ONLY'),
              })
            );
          }
          if (!cleanTarget) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: '',
                released: false,
                reason: 'ERR_PORT_TARGET_INVALID',
                diagnostic: makeLocalDiag('ERR_PORT_TARGET_INVALID'),
              })
            );
          }
          if (!hostBridge || typeof hostBridge.releaseNetPort !== 'function') {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                target: cleanTarget,
                released: false,
                reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOCATOR_UNAVAILABLE'),
              })
            );
          }
          return safeResolveAndThen(hostBridge.releaseNetPort(pluginId, cleanTarget), (res) => freezePortResult(res));
        },
        listPorts() {
          assertActive();
          if (!hasDesktopLoopback && !hasRemoteLoopbackViaBridge) {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                ports: _ObjectFreeze(shadowThenableOnResolvedValue([])),
                reason: 'ERR_PORT_ALLOC_NOT_DECLARED',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOC_NOT_DECLARED'),
              })
            );
          }
          if (!hostBridge || typeof hostBridge.listNetPorts !== 'function') {
            return makeResolvedPromise(
              freezePortResult({
                ok: false,
                ports: _ObjectFreeze(shadowThenableOnResolvedValue([])),
                reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE',
                diagnostic: makeLocalDiag('ERR_PORT_ALLOCATOR_UNAVAILABLE'),
              })
            );
          }
          return safeResolveAndThen(hostBridge.listNetPorts(pluginId), (res) => freezePortResult(res));
        },
      })
    );
  }

  if (hasSecretsCapability) {
    const secretsApi = {};
    defineSafeReadOnlyProp(secretsApi, 'set', function set(key, value) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsSet(pluginId, key, value), (res) => {
        const resOk = _Boolean(res && getOwn(res, 'ok') === true);
        if (resOk && typeof emitSecretsChange === 'function') {
          const resKey = getOwn(res, 'key');
          emitSecretsChange('set', typeof resKey === 'string' ? resKey : _String(key || ''));
        }
        return cloneAndFreezeSecretsResult(res);
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'has', function has(key) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsHas(pluginId, key), (res) =>
        _Boolean(res && getOwn(res, 'ok') && getOwn(res, 'exists'))
      );
    });
    defineSafeReadOnlyProp(secretsApi, 'delete', function remove(key) {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsDelete(pluginId, key), (res) => {
        const deleted = _Boolean(res && getOwn(res, 'ok') && getOwn(res, 'deleted'));
        if (deleted && typeof emitSecretsChange === 'function') {
          emitSecretsChange('delete', _String(key || ''));
        }
        return deleted;
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'keys', function keys() {
      assertActive();
      return safeResolveAndThen(hostBridge.secretsList(pluginId), (res) => {
        const rawKeys = res && getOwn(res, 'ok') ? getOwn(res, 'keys') : null;
        const out = [];
        if (_ArrayIsArray(rawKeys)) {
          for (let i = 0; i < rawKeys.length; i += 1) {
            if (_ObjectHasOwn(rawKeys, i)) {
              pushSafe(out, rawKeys[i]);
            }
          }
        }
        return _ObjectFreeze(shadowThenableOnResolvedValue(out));
      });
    });
    defineSafeReadOnlyProp(secretsApi, 'getPersistenceMode', function getPersistenceMode() {
      assertActive();
      return getSecretsPersistenceMode();
    });
    if (typeof onSecretsChange === 'function') {
      defineSafeReadOnlyProp(secretsApi, 'onDidChange', function onDidChange(cb) {
        assertActive();
        return onSecretsChange(cb);
      });
    }
    if (secretsAllowRead) {
      defineSafeReadOnlyProp(secretsApi, 'get', function get(key) {
        assertActive();
        return safeResolveAndThen(hostBridge.secretsGet(pluginId, key), (res) =>
          res && getOwn(res, 'ok') && getOwn(res, 'exists') ? getOwn(res, 'value') : undefined
        );
      });
    }
    defineSafeReadOnlyProp(ctx, 'secrets', _ObjectFreeze(secretsApi));
  }

  if (hasDomCapability) {
    const noTranslateParts = [
      '[data-addon-host-ignore]',
      '[data-addon-host-owner]',
      '[data-addon-host-slot]',
      '[data-addon-host-no-translate="true"]',
      '[translate="no"]',
    ];
    if (_ArrayIsArray(extraNoTranslateAttributes)) {
      for (let i = 0; i < extraNoTranslateAttributes.length; i += 1) {
        const attr = _ObjectHasOwn(extraNoTranslateAttributes, i) ? extraNoTranslateAttributes[i] : undefined;
        if (typeof attr === 'string' && _StringTrim(attr)) {
          pushSafe(noTranslateParts, `[${_StringTrim(attr)}="true"]`);
        }
      }
    }
    const noTranslateSelector = _ArrayJoin(noTranslateParts, ', ');
    defineSafeReadOnlyProp(
      ctx,
      'dom',
      _ObjectFreeze({
        getNoTranslateSelector() {
          assertActive();
          return noTranslateSelector;
        },
        observeRegion(selector, callback, opts) {
          assertActive();
          return regionObserver.observeRegion(pluginId, selector, callback, opts);
        },
        observeMutations(targetOrSelector, callback, opts) {
          assertActive();
          if (regionObserver && typeof regionObserver.observeMutations === 'function') {
            return regionObserver.observeMutations(pluginId, targetOrSelector, callback, opts);
          }
          return { takeRecords: () => [], pauseWhile: (fn) => (typeof fn === 'function' ? fn() : undefined), disconnect() {} };
        },
        queryAnchor(anchorKey) {
          assertActive();
          if (typeof anchorKey !== 'string' || !anchorKey || !uiAnchors || !doc || typeof doc.querySelector !== 'function') {
            return null;
          }
          const sels = getOwn(uiAnchors, anchorKey);
          if (!_ArrayIsArray(sels)) return null;
          for (let i = 0; i < sels.length; i += 1) {
            if (!_ObjectHasOwn(sels, i)) continue;
            try {
              const el = doc.querySelector(sels[i]);
              if (el) return el;
            } catch (err) {
              reportNonFatal(`query_anchor_selector_failed:${anchorKey}`, err);
            }
          }
          return null;
        },
        listAnchors() {
          assertActive();
          return uiAnchors && typeof uiAnchors === 'object'
            ? _ObjectFreeze(shadowThenableOnResolvedValue(_ObjectKeys(uiAnchors)))
            : _ObjectFreeze(shadowThenableOnResolvedValue([]));
        },
        isElementInsideIgnored(nodeOrEvent, opts) {
          return isElementInsideIgnored(nodeOrEvent, opts);
        },
        mountSlot(slotId, opts) {
          assertActive();
          return slotManager.mountSlot(pluginMeta, slotId, opts);
        },
        unmountSlot(slotId) {
          assertActive();
          return slotManager.unmountSlot(pluginId, slotId);
        },
      })
    );
  }

  if (hasConfigBridge) {
    defineSafeReadOnlyProp(
      ctx,
      'configBridge',
      _ObjectFreeze({
        scopes: frozenConfigScopes,
        read(scopeId) {
          assertActive();
          return readConfigScope(scopeId);
        },
        write(scopeId, nextDataOrRawJson, opts) {
          assertActive();
          return writeConfigScope(scopeId, nextDataOrRawJson, opts);
        },
        ...(typeof refreshConfigScope === 'function'
          ? {
              refresh(scopeId) {
                assertActive();
                return refreshConfigScope(scopeId);
              },
            }
          : {}),
        ...(typeof invokeConfigAction === 'function'
          ? {
              invokeAction(scopeId, actionId, payload) {
                assertActive();
                return invokeConfigAction(scopeId, actionId, payload);
              },
            }
          : {}),
        ...(typeof listConfigBackups === 'function'
          ? {
              listBackups(scopeId) {
                assertActive();
                return listConfigBackups(scopeId);
              },
            }
          : {}),
        ...(typeof restoreConfigBackup === 'function'
          ? {
              restoreBackup(scopeId, opts) {
                assertActive();
                return restoreConfigBackup(scopeId, opts);
              },
            }
          : {}),
      })
    );
  }

  if (
    hasSettingsBridge &&
    typeof getSettings === 'function' &&
    typeof onSettingsChange === 'function' &&
    typeof saveSettings === 'function'
  ) {
    const readSnap = () => {
      assertActive();
      return getSettings();
    };
    const subscribeSnap = (callback) => {
      assertActive();
      return onSettingsChange(callback);
    };
    const persistSnap = (nextData) => {
      assertActive();
      return saveSettings(nextData);
    };
    defineSafeReadOnlyProp(
      ctx,
      'settingsBridge',
      _ObjectFreeze({
        get: readSnap,
        getSettings: readSnap,
        getSnapshot: readSnap,
        onChange: subscribeSnap,
        onSettingsChange: subscribeSnap,
        onDidChange: subscribeSnap,
        saveSettings: persistSnap,
        save: persistSnap,
      })
    );
  }

  return _ObjectFreeze(ctx);
}

module.exports = {
  createAddonContextV3,
};
