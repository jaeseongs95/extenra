'use strict';

/**
 * Vendor-neutral Remote Web Browser Bootstrap & Shadow-DOM Host Drawer (v2.3.0).
 *
 * - Pure Browser + Node CJS (ZERO Node built-in imports, ZERO vendor literals).
 * - Fail-closed origin enforcement BEFORE creating any DOM element or booting kernel.
 * - Zero HTML sinks (100% `createElementSafe` + `textContent`).
 * - Zero `eval` / `new Function` (packed addons execute via pre-compiled modular `registerModules`).
 * - Mounts an unobtrusive, keyboard-accessible Shadow-DOM dark-mode status/settings drawer
 *   and semantic fallback anchor dock (`[data-remote-addon-host-slot-host="..."]`) so
 *   compliant AddonManifest.v4 plugins render even when page-specific selectors differ.
 */

const { assertAllowedOrigin } = require('./origin-guard');
const { createScopedTrustedTypesGuard } = require('./trusted-types-guard');
const {
  isSafeExtraAttrName,
  createElementSafe,
  clearChildrenSafe,
  setTextSafe,
  createStyleElementSafe,
  createShadowContainer,
} = require('./dom-guard');
const { createRemoteHostBridge } = require('./remote-host-bridge');
const { createRemoteHostTransport } = require('./remote-host-transport');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  SLOT_KINDS,
  REMOTE_DOCK_MODES,
  CONFIG_SNAPSHOT_STATUSES,
  CORE_ERROR_CODES,
  REMOTE_ADDON_STATUSES,
  SHADOW_MODES,
  REMOTE_STORAGE_BACKENDS,
} = require('../../core/domain-enums');
const {
  makeResolvedPromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  invokePromiseSafe,
  shadowThenableOnResolvedValue,
} = require('../../runtime/renderer/promise-safe');
const {
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectKeys,
  _ObjectHasOwn,
  _ObjectGetPrototypeOf,
  _ObjectGetOwnPropertyDescriptor,
  _ReflectApply,
  _Error,
  _ArrayIsArray,
  _ArrayJoin,
  _ArrayIncludes,
  _ArraySort,
  _ArrayFilter,
  _ArrayMap,
  _String,
  _StringTrim,
  _StringToLowerCase,
  _StringToUpperCase,
  _StringSlice,
  _StringSplit,
  _StringStartsWith,
  _StringEndsWith,
  _StringIndexOf,
  _StringPadStart,
  _StringCharCodeAt,
  _Number,
  _NumberToString,
  _NumberIsFinite,
  _Boolean,
  _RegExpExec,
  _MathMax,
  _MathMin,
  _MathRound,
  _MathCeil,
  _MathAbs,
  _DateNow,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapDelete,
  _MapForEach,
  _MapSize,
  _Set,
  _SetAdd,
  _SetHas,
  _SetDelete,
  _SetClear,
  _SetForEach,
  _SetSize,
  _WeakMap,
  _WeakMapGet,
  _WeakMapSet,
  _WeakMapDelete,
  _WeakSet,
  _WeakSetAdd,
  _WeakSetHas,
  defineSafeDataProp,
  getOwn,
  pushSafeOwn,
  freezeNullDict,
  regexTestSafe,
  captureSafeTimers,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  isTrustedUiEvent,
  readEventModifierSafe,
  readEventPropSafe,
  safePreventDefault,
  safeEventTarget,
  reportSafeWarn,
  safeFormatErrorMessage,
} = require('../../runtime/renderer/primordials');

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

function getOwnFn(obj, key) {
  const fn = getOwn(obj, key);
  return typeof fn === 'function' ? fn : null;
}

function readOwnErrorCode(err) {
  const code = getOwn(err, 'code');
  return typeof code === 'string' && code ? code : null;
}

const DRAWER_TABS = freezeNullDict({
  ADDONS: 'addons',
  SETTINGS: 'settings',
  ERRORS: 'errors',
  BRIDGE: 'bridge',
});

const HOST_LOCALES = freezeNullDict({
  EN: 'en',
  KO: 'ko',
});

const PEER_DRAWER_EVENTS = freezeNullDict({
  SYNC: 'extenra:peer-drawer-sync',
});

const HOST_TOKEN_BYTE_LEN = 24;
const HOST_TOKEN_RE = /^rht-[0-9a-f]{48}$/;

const FLOATING_PILL_PREFS = freezeNullDict({
  SHOW: '1',
  HIDE: '0',
});

const _Uint8Array = Uint8Array;
const _TypedArrayProto = _ObjectGetPrototypeOf(_Uint8Array.prototype);
const _TypedArrayLengthDesc = _TypedArrayProto ? _ObjectGetOwnPropertyDescriptor(_TypedArrayProto, 'length') : null;
const _TypedArrayByteLengthDesc = _TypedArrayProto
  ? _ObjectGetOwnPropertyDescriptor(_TypedArrayProto, 'byteLength')
  : null;
const _TypedArrayLengthGetter =
  _TypedArrayLengthDesc && typeof _TypedArrayLengthDesc.get === 'function' ? _TypedArrayLengthDesc.get : null;
const _TypedArrayByteLengthGetter =
  _TypedArrayByteLengthDesc && typeof _TypedArrayByteLengthDesc.get === 'function'
    ? _TypedArrayByteLengthDesc.get
    : null;
const _CapturedGlobalCrypto =
  typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto === 'object'
    ? globalThis.crypto
    : null;
const _CapturedCryptoGetRandomValues =
  _CapturedGlobalCrypto && typeof _CapturedGlobalCrypto.getRandomValues === 'function'
    ? _CapturedGlobalCrypto.getRandomValues
    : null;

function readOwnOpt(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function normalizeHostLocale(raw) {
  const lower = _StringToLowerCase(_String(raw || HOST_LOCALES.EN));
  return lower === HOST_LOCALES.KO || _StringStartsWith(lower, `${HOST_LOCALES.KO}-`)
    ? HOST_LOCALES.KO
    : HOST_LOCALES.EN;
}

function querySelectorSafe(root, selector, onError = null) {
  if (!root || typeof root.querySelector !== 'function' || typeof selector !== 'string' || !selector) {
    return null;
  }
  try {
    return root.querySelector(selector);
  } catch (err) {
    if (typeof onError === 'function') {
      onError('selector_query', err);
    }
    return null;
  }
}
function resolveMutationObserver(win) {
  if (win && win !== globalThis) {
    const winMo = getOwn(win, 'MutationObserver');
    if (typeof winMo === 'function') return winMo;
  }
  if (MODULE_DOM_PRIMORDIALS.MutationObserverCtor) return MODULE_DOM_PRIMORDIALS.MutationObserverCtor;
  const fallbackMo = win ? getOwn(win, 'MutationObserver') : null;
  return typeof fallbackMo === 'function' ? fallbackMo : null;
}
function snapshotArrayLike(list) {
  const out = [];
  if (!list || typeof list.length !== 'number') return out;
  for (let i = 0; i < list.length; i += 1) pushSafeOwn(out, list[i]);
  return out;
}

const pushOwnSafe = pushSafeOwn;

function countAddonsByStatus(addons, status) {
  let count = 0;
  if (!_ArrayIsArray(addons)) return 0;
  for (let i = 0; i < addons.length; i += 1) {
    if (_ObjectHasOwn(addons, i) && addons[i] && getOwn(addons[i], 'status') === status) {
      count += 1;
    }
  }
  return count;
}

function copyOwnArray(src) {
  const out = [];
  if (!_ArrayIsArray(src)) return out;
  for (let i = 0; i < src.length; i += 1) {
    if (_ObjectHasOwn(src, i)) {
      pushOwnSafe(out, src[i]);
    }
  }
  return out;
}

function makeDisposedError(extra = null) {
  const diagnostic = normalizeHostDiagnostic({ code: 'ERR_REMOTE_HOST_DISPOSED' });
  const base = _ObjectCreate(null);
  defineSafeDataProp(base, 'ok', false);
  if (extra && typeof extra === 'object') {
    const keys = _ObjectKeys(extra);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (_ObjectHasOwn(extra, k)) defineSafeDataProp(base, k, extra[k]);
    }
  }
  defineSafeDataProp(base, 'reason', 'ERR_REMOTE_HOST_DISPOSED');
  defineSafeDataProp(base, 'diagnostic', diagnostic);
  if (getOwn(base, 'hostRefreshed') === false && getOwn(base, 'hostRefreshReason')) {
    defineSafeDataProp(base, 'hostRefreshDiagnostic', normalizeHostDiagnostic({ code: getOwn(base, 'hostRefreshReason') }));
  }
  return base;
}

function makePortUnavailableError(extra = null) {
  const diagnostic = normalizeHostDiagnostic({ code: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' });
  const base = _ObjectCreate(null);
  defineSafeDataProp(base, 'ok', false);
  if (extra && typeof extra === 'object') {
    const keys = _ObjectKeys(extra);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (_ObjectHasOwn(extra, k)) defineSafeDataProp(base, k, extra[k]);
    }
  }
  defineSafeDataProp(base, 'reason', 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
  defineSafeDataProp(base, 'diagnostic', diagnostic);
  return base;
}

const KERNEL_BOOT_STATE = new _WeakMap();
const WINDOW_ADDON_REGISTRIES = new _WeakMap();
const WINDOW_ACTIVE_CONTROLLERS = new _WeakMap();
const WINDOW_INFLIGHT_BOOTS = new _WeakMap();
const DOCUMENT_HOST_REGISTRY = new _WeakMap();
const TRUSTED_SLOT_DOCKS = new _WeakSet();

function getInflightBootForProfile(host, profileId) {
  if (!host || !profileId) return null;
  const map = _WeakMapGet(WINDOW_INFLIGHT_BOOTS, host);
  return map ? _MapGet(map, profileId) || null : null;
}

function setInflightBootForProfile(host, profileId, promise) {
  if (!host || !profileId) return;
  let map = _WeakMapGet(WINDOW_INFLIGHT_BOOTS, host);
  if (!map) {
    map = new _Map();
    _WeakMapSet(WINDOW_INFLIGHT_BOOTS, host, map);
  }
  _MapSet(map, profileId, promise);
}

function clearInflightBootForProfile(host, profileId, promise) {
  if (!host || !profileId) return;
  const map = _WeakMapGet(WINDOW_INFLIGHT_BOOTS, host);
  if (!map) return;
  if (_MapGet(map, profileId) === promise) {
    _MapDelete(map, profileId);
  }
  if (_MapSize(map) === 0) {
    _WeakMapDelete(WINDOW_INFLIGHT_BOOTS, host);
  }
}

function getDocumentHostRecord(doc, profileId) {
  if (!doc || typeof doc !== 'object' || !profileId) return null;
  const map = _WeakMapGet(DOCUMENT_HOST_REGISTRY, doc);
  return map ? _MapGet(map, profileId) || null : null;
}

function setDocumentHostRecord(doc, profileId, record) {
  if (!doc || typeof doc !== 'object' || !profileId) return;
  let map = _WeakMapGet(DOCUMENT_HOST_REGISTRY, doc);
  if (!map) {
    map = new _Map();
    _WeakMapSet(DOCUMENT_HOST_REGISTRY, doc, map);
  }
  _MapSet(map, profileId, record);
}

function deleteDocumentHostRecord(doc, profileId, record) {
  if (!doc || typeof doc !== 'object' || !profileId) return;
  const map = _WeakMapGet(DOCUMENT_HOST_REGISTRY, doc);
  if (!map) return;
  if (_MapGet(map, profileId) === record) {
    _MapDelete(map, profileId);
  }
  if (_MapSize(map) === 0) {
    _WeakMapDelete(DOCUMENT_HOST_REGISTRY, doc);
  }
}

function resolveRegistryHost(win) {
  if (win && typeof win === 'object') return win;
  if (typeof globalThis !== 'undefined' && globalThis && typeof globalThis === 'object') {
    return globalThis;
  }
  return null;
}

function getOrCreateAddonRegistry(win) {
  const host = resolveRegistryHost(win);
  if (!host) return [];
  let list = _WeakMapGet(WINDOW_ADDON_REGISTRIES, host);
  if (!list) {
    list = [];
    _WeakMapSet(WINDOW_ADDON_REGISTRIES, host, list);
  }
  return list;
}

function isSafeRemoteBundleEntryKey(entryKey) {
  if (typeof entryKey !== 'string' || entryKey.length === 0 || entryKey.length > 512) {
    return false;
  }
  if (_StringStartsWith(entryKey, '/') || (entryKey.length >= 2 && _StringCharCodeAt(entryKey, 1) === 58)) {
    return false;
  }
  for (let i = 0; i < entryKey.length; i += 1) {
    const code = _StringCharCodeAt(entryKey, i);
    if (code < 32 || code === 92) return false;
  }
  const parts = _StringSplit(entryKey, '/');
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg || seg === '.' || seg === '..') return false;
  }
  const lower = _StringToLowerCase(entryKey);
  return _StringEndsWith(lower, '.js') || _StringEndsWith(lower, '.cjs');
}

function validateAddonDescriptor(descriptor) {
  if (!descriptor || typeof descriptor !== 'object') {
    return { ok: false, reason: 'ERR_INVALID_ADDON_DESCRIPTOR' };
  }
  const meta = _ObjectHasOwn(descriptor, 'pluginMeta') ? descriptor.pluginMeta : null;
  const metaPluginId = meta && typeof meta === 'object' && _ObjectHasOwn(meta, 'pluginId') ? meta.pluginId : null;
  if (!meta || typeof metaPluginId !== 'string' || !_StringTrim(metaPluginId)) {
    return { ok: false, reason: 'ERR_INVALID_ADDON_META' };
  }
  if (!_ObjectHasOwn(meta, 'schemaVersion') || meta.schemaVersion !== 4) {
    return { ok: false, reason: CORE_ERROR_CODES.UNSUPPORTED_MANIFEST_SCHEMA_VERSION };
  }
  if (_ObjectHasOwn(descriptor, 'run')) {
    return { ok: false, reason: 'ERR_PACKED_ADDON_BUNDLE_INVALID' };
  }
  const registerModules = _ObjectHasOwn(descriptor, 'registerModules') ? descriptor.registerModules : null;
  const entryKey = _ObjectHasOwn(descriptor, 'entryKey') ? descriptor.entryKey : null;
  if (typeof registerModules !== 'function' || !isSafeRemoteBundleEntryKey(entryKey)) {
    return { ok: false, reason: 'ERR_PACKED_ADDON_BUNDLE_INVALID' };
  }
  return { ok: true, pluginId: _StringTrim(metaPluginId) };
}

const EXTERNAL_DYNAMIC_DESCRIPTORS = new _WeakSet();

function sanitizeExternalAddonDescriptor(descriptor) {
  const isDescObj = _Boolean(descriptor && typeof descriptor === 'object');
  const rawMeta = isDescObj && _ObjectHasOwn(descriptor, 'pluginMeta') ? descriptor.pluginMeta : null;
  const meta = rawMeta && typeof rawMeta === 'object' ? rawMeta : {};
  const nextMeta = { ...meta, trustLevel: TRUST_LEVELS.RESTRICTED };
  delete nextMeta.configBridge;
  delete nextMeta.settingsBridge;
  delete nextMeta.hasConfigBridge;
  delete nextMeta.hasSettingsBridge;
  delete nextMeta.secrets;
  defineSafeDataProp(nextMeta, 'configScopes', []);
  const ownUiSlots = _ObjectHasOwn(nextMeta, 'uiSlots') ? nextMeta.uiSlots : null;
  if (_ArrayIsArray(ownUiSlots)) {
    const filteredSlots = [];
    for (let i = 0; i < ownUiSlots.length; i += 1) {
      if (!_ObjectHasOwn(ownUiSlots, i)) continue;
      const s = ownUiSlots[i];
      const slotKind = s && typeof s === 'object' && _ObjectHasOwn(s, 'slot') ? s.slot : null;
      if (s && typeof s === 'object' && slotKind !== SLOT_KINDS.DOCUMENT_TRANSFORM) {
        pushOwnSafe(filteredSlots, { ...s, shadow: true });
      }
    }
    nextMeta.uiSlots = filteredSlots;
  }
  const ownPermissions = _ObjectHasOwn(nextMeta, 'permissions') ? nextMeta.permissions : null;
  if (ownPermissions && typeof ownPermissions === 'object') {
    const nextPerms = { ...ownPermissions };
    delete nextPerms.configBridge;
    delete nextPerms.secrets;
    const ownDom = _ObjectHasOwn(nextPerms, 'dom') ? nextPerms.dom : null;
    if (ownDom && typeof ownDom === 'object') {
      const nextDom = { ...ownDom };
      delete nextDom.documentTransform;
      nextPerms.dom = nextDom;
    }
    const ownNet = _ObjectHasOwn(nextPerms, 'net') ? nextPerms.net : null;
    if (ownNet && typeof ownNet === 'object') {
      nextPerms.net = { ...ownNet, localLoopback: [] };
    }
    nextMeta.permissions = nextPerms;
  }
  const rawSha = isDescObj && _ObjectHasOwn(descriptor, 'rendererBundleSha256') ? descriptor.rendererBundleSha256 : null;
  const rawEntryKey = isDescObj && _ObjectHasOwn(descriptor, 'entryKey') ? descriptor.entryKey : null;
  const rawRegister = isDescObj && _ObjectHasOwn(descriptor, 'registerModules') ? descriptor.registerModules : null;
  const sanitized = {
    pluginMeta: nextMeta,
    settingsSpec: null,
    initialSettingsSnapshot: null,
    rendererBundleSha256: typeof rawSha === 'string' ? rawSha : null,
    entryKey: isSafeRemoteBundleEntryKey(rawEntryKey) ? rawEntryKey : null,
    registerModules: typeof rawRegister === 'function' ? rawRegister : null,
  };
  _WeakSetAdd(EXTERNAL_DYNAMIC_DESCRIPTORS, sanitized);
  return sanitized;
}

function getActiveControllerForProfile(host, profileId) {
  if (!host) return null;
  const map = _WeakMapGet(WINDOW_ACTIVE_CONTROLLERS, host);
  if (!map) return null;
  if (profileId) return _MapGet(map, profileId) || null;
  let found = null;
  _MapForEach(map, (ctrl) => {
    if (!found && ctrl && !ctrl.disposed) found = ctrl;
  });
  return found;
}

function setActiveControllerForProfile(host, profileId, controller) {
  if (!host || !profileId) return;
  let map = _WeakMapGet(WINDOW_ACTIVE_CONTROLLERS, host);
  if (!map) {
    map = new _Map();
    _WeakMapSet(WINDOW_ACTIVE_CONTROLLERS, host, map);
  }
  _MapSet(map, profileId, controller);
}

function deleteActiveControllerForProfile(host, profileId, controller) {
  if (!host || !profileId) return;
  const map = _WeakMapGet(WINDOW_ACTIVE_CONTROLLERS, host);
  if (!map) return;
  if (_MapGet(map, profileId) === controller) {
    _MapDelete(map, profileId);
  }
  if (_MapSize(map) === 0) {
    _WeakMapDelete(WINDOW_ACTIVE_CONTROLLERS, host);
  }
}

/**
 * Registers addon.
 *
 * @param {unknown} descriptor
 * @param {{ win?: unknown | null } | null} [rawOptions=null]
 * @returns {Record<string, unknown>}
 */
function registerAddon(descriptor, rawOptions = null) {
  const win = readOwnOpt(rawOptions, 'win', null);
  const check = validateAddonDescriptor(descriptor);
  if (!check.ok) {
    return { ok: false, queued: false, mounted: false, reason: check.reason };
  }
  // External registerAddon() descriptors are strictly restricted (cannot self-escalate to trusted).
  const safeDescriptor = sanitizeExternalAddonDescriptor(descriptor);
  const host = resolveRegistryHost(win || (typeof globalThis !== 'undefined' ? globalThis.window || globalThis : null));
  const list = getOrCreateAddonRegistry(host);
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const itemMeta = item && typeof item === 'object' && _ObjectHasOwn(item, 'pluginMeta') ? item.pluginMeta : null;
    if (itemMeta && typeof itemMeta === 'object' && _ObjectHasOwn(itemMeta, 'pluginId') && itemMeta.pluginId === check.pluginId) {
      return { ok: false, queued: false, mounted: false, pluginId: check.pluginId, reason: 'ERR_DUPLICATE_ADDON_ID' };
    }
  }
  pushOwnSafe(list, safeDescriptor);

  const activeController = getActiveControllerForProfile(host, null);
  if (activeController && !activeController.disposed && typeof activeController.mountAddon === 'function') {
    const mountPromise = activeController.mountAddon(safeDescriptor);
    return {
      ok: true,
      queued: false,
      mounted: true,
      pluginId: check.pluginId,
      promise: mountPromise,
    };
  }
  return { ok: true, queued: true, mounted: false, pluginId: check.pluginId };
}

/**
 * Returns registered addons.
 *
 * @param {Record<string, unknown> | null} [win]
 * @returns {unknown[]}
 */
function getRegisteredAddons(win = null) {
  const host = resolveRegistryHost(win || (typeof globalThis !== 'undefined' ? globalThis.window || globalThis : null));
  const list = getOrCreateAddonRegistry(host);
  return copyOwnArray(list);
}

function createSwappableBridgePort(kernelState) {
  function activePort() {
    return kernelState.currentBridge ? kernelState.currentBridge.port : null;
  }
  function portForPlugin(pluginId) {
    if (typeof pluginId === 'string' && kernelState.bridgeByPluginId) {
      const owned = _MapGet(kernelState.bridgeByPluginId, pluginId);
      if (owned && owned.port) return owned.port;
    }
    return activePort();
  }
  return _ObjectFreeze({
    get docGenId() {
      return kernelState.docGenId;
    },
    get profileId() {
      return kernelState.profileId;
    },
    setPortalClaim(claimId, active) {
      const p = activePort();
      return p ? p.setPortalClaim(claimId, active) : makeDisposedError();
    },
    saveSettings(pluginId, rawJson) {
      const p = portForPlugin(pluginId);
      return p ? p.saveSettings(pluginId, rawJson) : makeResolvedPromise(makeDisposedError({ snapshot: null }));
    },
    reportError(pluginId, detail) {
      const p = portForPlugin(pluginId);
      return p ? p.reportError(pluginId, detail) : makeDisposedError();
    },
    ping() {
      const p = activePort();
      return p ? p.ping() : makeResolvedPromise(makeDisposedError());
    },
    readConfigScope(pluginId, scopeId) {
      const p = portForPlugin(pluginId);
      return p
        ? p.readConfigScope(pluginId, scopeId)
        : makeResolvedPromise(makeDisposedError({ scopeId, status: CONFIG_SNAPSHOT_STATUSES.ERROR }));
    },
    writeConfigScope(pluginId, scopeId, rawJson, opts) {
      const p = portForPlugin(pluginId);
      return p
        ? p.writeConfigScope(pluginId, scopeId, rawJson, opts)
        : makeResolvedPromise(makeDisposedError());
    },
    refreshConfigScope(pluginId, scopeId) {
      const p = portForPlugin(pluginId);
      return p && typeof p.refreshConfigScope === 'function'
        ? p.refreshConfigScope(pluginId, scopeId)
        : makeResolvedPromise(
            makeDisposedError({
              scopeId: _String(scopeId || ''),
              hostRefreshed: false,
              hostRefreshReason: 'ERR_REMOTE_HOST_DISPOSED',
            })
          );
    },
    invokeConfigAction(pluginId, scopeId, actionId, payload) {
      const p = portForPlugin(pluginId);
      return p && typeof p.invokeConfigAction === 'function'
        ? p.invokeConfigAction(pluginId, scopeId, actionId, payload)
        : makeResolvedPromise(
            makeDisposedError({
              scopeId: _String(scopeId || ''),
              actionId: _String(actionId || ''),
            })
          );
    },
    listConfigBackups(pluginId, scopeId) {
      const p = portForPlugin(pluginId);
      return p && typeof p.listConfigBackups === 'function'
        ? p.listConfigBackups(pluginId, scopeId)
        : makeResolvedPromise(makeDisposedError({ scopeId: _String(scopeId || ''), backups: [] }));
    },
    restoreConfigBackup(pluginId, scopeId, opts) {
      const p = portForPlugin(pluginId);
      return p && typeof p.restoreConfigBackup === 'function'
        ? p.restoreConfigBackup(pluginId, scopeId, opts)
        : makeResolvedPromise(makeDisposedError({ currentSha256: null, snapshot: null }));
    },
    writeClipboardText(text) {
      const p = activePort();
      return p && typeof p.writeClipboardText === 'function'
        ? p.writeClipboardText(text)
        : makeResolvedPromise(makeDisposedError());
    },
    openExternal(url) {
      const p = activePort();
      return p && typeof p.openExternal === 'function'
        ? p.openExternal(url)
        : makeResolvedPromise(makeDisposedError());
    },
    netFetch(pluginId, url, init) {
      const p = portForPlugin(pluginId);
      return p && typeof p.netFetch === 'function'
        ? p.netFetch(pluginId, url, init)
        : makeResolvedPromise(makeDisposedError());
    },
    resolveNetPort(pluginId, target) {
      const p = portForPlugin(pluginId);
      if (!p) {
        return makeResolvedPromise(makeDisposedError({ target: _String(target || '') }));
      }
      return typeof p.resolveNetPort === 'function'
        ? p.resolveNetPort(pluginId, target)
        : makeResolvedPromise(makePortUnavailableError({ target: _String(target || '') }));
    },
    listNetPorts(pluginId) {
      const p = portForPlugin(pluginId);
      if (!p) {
        return makeResolvedPromise(makeDisposedError({ ports: [] }));
      }
      return typeof p.listNetPorts === 'function'
        ? p.listNetPorts(pluginId)
        : makeResolvedPromise(makePortUnavailableError({ ports: [] }));
    },
    secretsSet(pluginId, key, value) {
      const p = portForPlugin(pluginId);
      return p && typeof p.secretsSet === 'function'
        ? p.secretsSet(pluginId, key, value)
        : makeResolvedPromise(makeDisposedError());
    },
    secretsGet(pluginId, key) {
      const p = portForPlugin(pluginId);
      return p && typeof p.secretsGet === 'function'
        ? p.secretsGet(pluginId, key)
        : makeResolvedPromise(makeDisposedError({ exists: false, value: undefined }));
    },
    secretsHas(pluginId, key) {
      const p = portForPlugin(pluginId);
      return p && typeof p.secretsHas === 'function'
        ? p.secretsHas(pluginId, key)
        : makeResolvedPromise(makeDisposedError({ exists: false }));
    },
    secretsDelete(pluginId, key) {
      const p = portForPlugin(pluginId);
      return p && typeof p.secretsDelete === 'function'
        ? p.secretsDelete(pluginId, key)
        : makeResolvedPromise(makeDisposedError({ deleted: false }));
    },
    secretsList(pluginId) {
      const p = portForPlugin(pluginId);
      return p && typeof p.secretsList === 'function'
        ? p.secretsList(pluginId)
        : makeResolvedPromise(makeDisposedError({ keys: [] }));
    },
    readPluginStorage(pluginId) {
      const p = portForPlugin(pluginId);
      return p && typeof p.readPluginStorage === 'function'
        ? p.readPluginStorage(pluginId)
        : makeResolvedPromise(makeDisposedError({ data: null }));
    },
    writePluginStorage(pluginId, rawJson) {
      const p = portForPlugin(pluginId);
      return p && typeof p.writePluginStorage === 'function'
        ? p.writePluginStorage(pluginId, rawJson)
        : makeResolvedPromise(makeDisposedError({ data: null }));
    },
    getStoragePersistenceMode() {
      const p = activePort();
      return p && typeof p.getStoragePersistenceMode === 'function'
        ? p.getStoragePersistenceMode()
        : REMOTE_STORAGE_BACKENDS.MEMORY;
    },
    getRemoteBridgeStatus() {
      const p = activePort();
      return p && typeof p.getRemoteBridgeStatus === 'function'
        ? p.getRemoteBridgeStatus()
        : { configured: false, connected: false, baseUrl: null, hostVersion: null, buildSha8: null, activePlugins: [], lastCheckedAt: null, lastError: null };
    },
  });
}

const FALLBACK_ANCHOR_KEYS = _ObjectFreeze([
  SLOT_KINDS.STATUS_BAR,
  SLOT_KINDS.SIDEBAR,
  SLOT_KINDS.OVERVIEW_PANE,
  SLOT_KINDS.SETTINGS_PANE,
]);

const DRAWER_HOST_ID = 'remote-addon-host-drawer-root';
const SLOT_DOCK_ID = 'remote-addon-host-slot-dock';
const ACTIVE_HOST_ATTR = 'data-remote-addon-host-active';
const MOUNTED_PLUGINS_ATTR = 'data-remote-addon-host-plugins';

function readMountedPlugins(docEl) {
  const out = new _Set();
  if (!docEl || typeof docEl.getAttribute !== 'function') return out;
  const raw = docEl.getAttribute(MOUNTED_PLUGINS_ATTR);
  if (typeof raw !== 'string' || !_StringTrim(raw)) return out;
  const parts = _StringSplit(raw, ',');
  for (let i = 0; i < parts.length; i += 1) {
    const id = _StringTrim(parts[i]);
    if (id) _SetAdd(out, id);
  }
  return out;
}

function writeMountedPlugins(docEl, pluginSet) {
  if (!docEl) return;
  const list = [];
  _SetForEach(pluginSet, (id) => {
    if (id) pushOwnSafe(list, id);
  });
  _ArraySort(list, (a, b) => (a < b ? -1 : _Number(a > b)));
  if (list.length === 0) {
    if (typeof docEl.removeAttribute === 'function') {
      docEl.removeAttribute(MOUNTED_PLUGINS_ATTR);
    }
  } else if (typeof docEl.setAttribute === 'function') {
    docEl.setAttribute(MOUNTED_PLUGINS_ATTR, _ArrayJoin(list, ','));
  }
}

function claimMountedPlugin(docEl, pluginId, docReg = null) {
  if (!pluginId) return;
  if (docReg && docReg.mountedPlugins) {
    _SetAdd(docReg.mountedPlugins, pluginId);
    if (!docReg.crossWorld) {
      writeMountedPlugins(docEl, docReg.mountedPlugins);
      return;
    }
  }
  if (!docEl) return;
  const set = readMountedPlugins(docEl);
  _SetAdd(set, pluginId);
  writeMountedPlugins(docEl, set);
}

function releaseMountedPlugins(docEl, pluginIds, docReg = null) {
  if (!pluginIds || _SetSize(pluginIds) === 0) return;
  if (docReg && docReg.mountedPlugins) {
    _SetForEach(pluginIds, (id) => _SetDelete(docReg.mountedPlugins, id));
    if (!docReg.crossWorld) {
      writeMountedPlugins(docEl, docReg.mountedPlugins);
      return;
    }
  }
  if (!docEl) return;
  const set = readMountedPlugins(docEl);
  _SetForEach(pluginIds, (id) => _SetDelete(set, id));
  writeMountedPlugins(docEl, set);
}

const DRAWER_COPY = freezeNullDict({
  en: freezeNullDict({
    pillLabel: 'Addons',
    profilePrefix: 'profile',
    panelAriaSuffix: 'Control Panel',
    langSwitchAria: 'Host language',
    closePanelAria: 'Close remote addon host panel',
    tabs: freezeNullDict({
      addons: 'Addons',
      settings: 'Settings Tabs',
      errors: 'Diagnostics',
      bridge: 'Host Bridge',
    }),
    empty: freezeNullDict({
      addons: 'No addons packed in this remote bundle. Install modular addon Userscripts or run addon-host --build-remote.',
      settings: 'No plugin settings tabs registered.',
      errors: 'No runtime errors recorded.',
    }),
    close: 'Close',
    dockTitle: 'Status & Widgets',
    pinToBottom: 'Pin to Bottom',
    dockInDrawer: 'Dock in Drawer',
    showPill: 'Show Floating Button',
    hidePill: 'Hide Floating Button',
    floatingBtnLabel: 'Floating Button',
    status: freezeNullDict({
      active: 'active',
      failed: 'failed',
      disabled: 'disabled',
    }),
    skippedPrefix: 'skipped',
    openTab: 'Open',
    netConsent: freezeNullDict({
      title: 'Allowed HTTPS Hosts (User Consent)',
      empty: 'No user-approved HTTPS hosts yet (default-deny).',
      approve: 'Approve',
      revokePrefix: 'Revoke',
      hostInputAriaPrefix: 'HTTPS host for',
      ephemeralNotice: 'Session only (not persisted across reloads).',
    }),
    bridge: freezeNullDict({
      title: 'Native Host Bridge',
      connected: 'Connected',
      disconnected: 'Disconnected',
      hostPrefix: 'host',
      hint: 'Paste the Pairing Code from Desktop Settings -> Addon Manager -> Remote Host Bridge. All plugins automatically share this single authenticated connection.',
      pairingLabel: 'Pairing Code (Recommended)',
      pairingAria: 'Native Host Pairing Code',
      connect: 'Connect',
      manualSummary: 'Manual URL & Token',
      urlPlaceholder: 'http://127.0.0.1:19384 or https://...',
      urlAria: 'Native Host Bridge URL',
      tokenPlaceholder: 'Bearer token (64 hex chars)',
      tokenAria: 'Native Host Bridge Token',
      connectManual: 'Connect Manually',
      testConnection: 'Test Connection',
      disconnect: 'Disconnect',
    }),
    errorMessages: freezeNullDict({
      ERR_INVALID_PAIRING_CODE: 'Enter a valid pairing code.',
      ERR_REMOTE_BRIDGE_UNREACHABLE: 'Unable to reach the desktop host bridge.',
      ERR_REMOTE_AUTH_FAILED: 'Authentication failed. Check your bridge token.',
      ERR_NET_HOST_FORBIDDEN: 'This HTTPS host is not permitted.',
      ERR_NET_INVALID_URL: 'Enter a valid HTTPS host or URL.',
      ERR_NET_HTTPS_REQUIRED: 'Only HTTPS hosts are permitted.',
      ERR_NET_USER_HTTPS_HOST_LIMIT_EXCEEDED: 'Maximum approved host limit reached.',
      ERR_SETTINGS_STORAGE_WRITE_FAILED: 'Could not save host settings in browser storage.',
    }),
  }),
  ko: freezeNullDict({
    pillLabel: '애드온',
    profilePrefix: '프로필',
    panelAriaSuffix: '제어 패널',
    langSwitchAria: '호스트 언어',
    closePanelAria: '원격 애드온 호스트 패널 닫기',
    tabs: freezeNullDict({
      addons: '애드온',
      settings: '설정 탭',
      errors: '진단',
      bridge: '호스트 브리지',
    }),
    empty: freezeNullDict({
      addons: '원격 번들에 포함된 애드온이 없습니다. 모듈형 애드온 유저스크립트를 설치하거나 addon-host --build-remote를 실행하세요.',
      settings: '등록된 플러그인 설정 탭이 없습니다.',
      errors: '기록된 런타임 오류가 없습니다.',
    }),
    close: '닫기',
    dockTitle: '상태바 · 위젯',
    pinToBottom: '하단 고정',
    dockInDrawer: '드로어에 넣기',
    showPill: '플로팅 버튼 표시',
    hidePill: '플로팅 버튼 숨김',
    floatingBtnLabel: '플로팅 버튼',
    status: freezeNullDict({
      active: '활성',
      failed: '실패',
      disabled: '비활성',
    }),
    skippedPrefix: '생략됨',
    openTab: '열기',
    netConsent: freezeNullDict({
      title: '허용된 HTTPS 호스트 (사용자 동의)',
      empty: '사용자 승인된 HTTPS 호스트가 아직 없습니다 (기본 차단).',
      approve: '승인',
      revokePrefix: '허용 해제',
      hostInputAriaPrefix: 'HTTPS 호스트 입력:',
      ephemeralNotice: '현재 세션에서만 유지됩니다 (새로고침 시 초기화).',
    }),
    bridge: freezeNullDict({
      title: '네이티브 호스트 브리지',
      connected: '연결됨',
      disconnected: '연결 안 됨',
      hostPrefix: '호스트',
      hint: '데스크톱 설정 → 애드온 관리 → 원격 호스트 브리지에서 페어링 코드를 복사해 붙여넣으세요. 모든 플러그인이 이 단일 인증 연결을 공유합니다.',
      pairingLabel: '페어링 코드 (권장)',
      pairingAria: '네이티브 호스트 페어링 코드',
      connect: '연결',
      manualSummary: '수동 URL 및 토큰',
      urlPlaceholder: 'http://127.0.0.1:19384 또는 https://...',
      urlAria: '네이티브 호스트 브리지 URL',
      tokenPlaceholder: 'Bearer 토큰 (64자리 16진수)',
      tokenAria: '네이티브 호스트 브리지 토큰',
      connectManual: '수동 연결',
      testConnection: '연결 테스트',
      disconnect: '연결 해제',
    }),
    errorMessages: freezeNullDict({
      ERR_INVALID_PAIRING_CODE: '올바른 페어링 코드를 입력하세요.',
      ERR_REMOTE_BRIDGE_UNREACHABLE: '데스크톱 호스트 브리지에 연결할 수 없습니다.',
      ERR_REMOTE_AUTH_FAILED: '인증에 실패했습니다. 브리지 토큰을 확인하세요.',
      ERR_NET_HOST_FORBIDDEN: '허용되지 않는 HTTPS 호스트입니다.',
      ERR_NET_INVALID_URL: '올바른 HTTPS 호스트 또는 URL을 입력하세요.',
      ERR_NET_HTTPS_REQUIRED: 'HTTPS 호스트만 허용됩니다.',
      ERR_NET_USER_HTTPS_HOST_LIMIT_EXCEEDED: '허용 호스트 최대 개수에 도달했습니다.',
      ERR_SETTINGS_STORAGE_WRITE_FAILED: '브라우저 저장소에 설정을 저장하지 못했습니다.',
    }),
  }),
});

function formatRemoteUiError(rawReason, copy = DRAWER_COPY.en) {
  const code = typeof rawReason === 'string' ? _StringTrim(rawReason) : '';
  if (!code) return '';
  const colonIdx = _StringIndexOf(code, ':');
  const baseCode = colonIdx >= 0 ? _StringSlice(code, 0, colonIdx) : code;
  const msgs = (copy && copy.errorMessages) || DRAWER_COPY.en.errorMessages;
  if (_ObjectHasOwn(msgs, code)) return msgs[code];
  if (_ObjectHasOwn(msgs, baseCode)) return msgs[baseCode];
  return code;
}

const FALLBACK_COMPOSER_SELECTORS = _ObjectFreeze([
  'textarea',
  '[contenteditable="true"]',
  '[contenteditable=""]',
  '[contenteditable="plaintext-only"]',
  '[role="textbox"]',
]);

function readUiPref(win, key) {
  try {
    const ls = win ? getOwn(win, 'localStorage') : null;
    return ls && typeof ls.getItem === 'function' ? ls.getItem(key) : null;
  } catch (_err) {
    return null;
  }
}

function writeUiPref(win, key, val) {
  try {
    const ls = win ? getOwn(win, 'localStorage') : null;
    if (ls && typeof ls.setItem === 'function') {
      ls.setItem(key, _String(val));
      return true;
    }
    return false;
  } catch (_err) {
    return false;
  }
}

function readElementRectSafe(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return null;
  try {
    const r = el.getBoundingClientRect();
    if (!r || !_NumberIsFinite(r.top) || !_NumberIsFinite(r.bottom) || !_NumberIsFinite(r.height)) {
      return null;
    }
    return r;
  } catch (_err) {
    return null;
  }
}

/**
 * Detects bottom composer clearance.
 *
 * @param {Record<string, unknown>} doc
 * @param {Record<string, unknown>} win
 * @param {string[]} [composerSelectors]
 * @returns {number}
 */
function detectBottomComposerClearance(doc, win, composerSelectors = []) {
  const vw = win && _NumberIsFinite(win.innerWidth) && win.innerWidth > 0 ? win.innerWidth : 1024;
  const vh = win && _NumberIsFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 768;
  const isMobile = vw <= 640;
  const defaultBottom = isMobile ? 128 : 20;
  if (!doc || typeof doc.querySelectorAll !== 'function') return defaultBottom;

  const selectors = [];
  if (_ArrayIsArray(composerSelectors)) {
    for (let i = 0; i < composerSelectors.length; i += 1) {
      if (!_ObjectHasOwn(composerSelectors, i)) continue;
      if (typeof composerSelectors[i] === 'string' && _StringTrim(composerSelectors[i])) {
        pushOwnSafe(selectors, _StringTrim(composerSelectors[i]));
      }
    }
  }
  for (let i = 0; i < FALLBACK_COMPOSER_SELECTORS.length; i += 1) {
    pushOwnSafe(selectors, FALLBACK_COMPOSER_SELECTORS[i]);
  }

  let highestComposerTop = null;
  for (let i = 0; i < selectors.length; i += 1) {
    let list;
    try {
      list = doc.querySelectorAll(selectors[i]);
    } catch (_selErr) {
      continue;
    }
    if (!list || !list.length) continue;
    for (let j = 0; j < list.length; j += 1) {
      const el = list[j];
      const rect = readElementRectSafe(el);
      if (!rect || rect.height < 20 || rect.bottom < vh - 220 || rect.top <= vh * 0.4) {
        continue;
      }
      let box = rect;
      let cur = el.parentElement;
      for (let depth = 0; depth < 3 && cur && cur !== doc.body && cur !== doc.documentElement; depth += 1) {
        const pRect = readElementRectSafe(cur);
        if (!pRect || pRect.height > 220 || pRect.bottom < rect.bottom - 4) break;
        box = pRect;
        cur = cur.parentElement;
      }
      if (!isMobile && _NumberIsFinite(box.right) && box.right <= vw - 180) {
        continue;
      }
      if (highestComposerTop === null || box.top < highestComposerTop) {
        highestComposerTop = box.top;
      }
    }
  }

  if (highestComposerTop === null) return defaultBottom;
  return _MathMax(88, _MathMin(220, _MathCeil(vh - highestComposerTop) + 14));
}

/**
 * Returns whether mounted fallback slots.
 *
 * @param {Record<string, unknown>} dockEl
 * @returns {boolean}
 */
function hasMountedFallbackSlots(dockEl) {
  if (!dockEl || !dockEl.children) return false;
  for (let i = 0; i < dockEl.children.length; i += 1) {
    const slotHost = dockEl.children[i];
    if (!slotHost) continue;
    const hasElChildren = _Boolean(slotHost.children && slotHost.children.length > 0);
    const hasNodes = _Boolean(slotHost.childNodes && slotHost.childNodes.length > 0);
    if (hasElChildren || hasNodes) return true;
  }
  return false;
}

/**
 * Returns whether delegated workspace iframe.
 *
 * @param {Record<string, unknown>} doc
 * @param {unknown[]} selectors
 * @returns {boolean}
 */
function hasDelegatedWorkspaceIframe(doc, selectors) {
  if (!doc || typeof doc.querySelector !== 'function' || !_ArrayIsArray(selectors) || selectors.length === 0) {
    return false;
  }
  for (let i = 0; i < selectors.length; i += 1) {
    if (!_ObjectHasOwn(selectors, i)) continue;
    const sel = typeof selectors[i] === 'string' ? _StringTrim(selectors[i]) : '';
    if (!sel) continue;
    if (querySelectorSafe(doc, sel)) return true;
  }
  return false;
}

/**
 * Applies fallback dock mode.
 *
 * @param {Record<string, unknown>} dockEl
 * @param {string} mode
 * @param {{ drawerHostEl?: unknown | null, doc?: unknown | null, bottomPx?: number | null } | null} [rawOptions=null]
 * @returns {string}
 */
function applyFallbackDockMode(dockEl, mode, rawOptions = null) {
  const drawerHostEl = readOwnOpt(rawOptions, 'drawerHostEl', null);
  const doc = readOwnOpt(rawOptions, 'doc', null);
  const bottomPx = readOwnOpt(rawOptions, 'bottomPx', null);
  if (!dockEl) return REMOTE_DOCK_MODES.DRAWER;
  const effectiveMode = mode === REMOTE_DOCK_MODES.PINNED || !drawerHostEl ? REMOTE_DOCK_MODES.PINNED : REMOTE_DOCK_MODES.DRAWER;
  if (typeof dockEl.setAttribute === 'function') {
    dockEl.setAttribute('data-rah-dock-mode', effectiveMode);
  }
  if (effectiveMode === REMOTE_DOCK_MODES.DRAWER) {
    if (typeof dockEl.setAttribute === 'function') {
      dockEl.setAttribute('slot', 'rah-slot-dock');
    }
    dockEl.style.position = 'static';
    dockEl.style.left = '';
    dockEl.style.right = '';
    dockEl.style.top = '';
    dockEl.style.bottom = '';
    dockEl.style.margin = '';
    dockEl.style.zIndex = '';
    dockEl.style.width = '100%';
    dockEl.style.maxWidth = '100%';
    dockEl.style.pointerEvents = 'auto';
    if (dockEl.parentNode !== drawerHostEl && typeof drawerHostEl.appendChild === 'function') {
      drawerHostEl.appendChild(dockEl);
    }
    return REMOTE_DOCK_MODES.DRAWER;
  }
  if (typeof dockEl.removeAttribute === 'function') {
    dockEl.removeAttribute('slot');
  }
  dockEl.style.position = 'fixed';
  dockEl.style.top = 'auto';
  dockEl.style.left = '12px';
  dockEl.style.right = '12px';
  dockEl.style.bottom = _NumberIsFinite(bottomPx)
    ? `${_MathMax(12, _MathRound(bottomPx))}px`
    : 'max(124px, calc(116px + env(safe-area-inset-bottom, 0px)))';
  dockEl.style.margin = '0 auto';
  dockEl.style.width = 'auto';
  dockEl.style.maxWidth = 'min(640px, calc(100vw - 24px))';
  dockEl.style.zIndex = '2147482900';
  dockEl.style.pointerEvents = 'none';
  const bodyTarget = doc && (doc.body || doc.documentElement);
  if (bodyTarget && dockEl.parentNode !== bodyTarget && typeof bodyTarget.appendChild === 'function') {
    bodyTarget.appendChild(dockEl);
  }
  return REMOTE_DOCK_MODES.PINNED;
}

const DRAWER_CSS = `
:host {
  all: initial;
  color-scheme: dark;
  font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  color: #e6edf3;
  font-size: 13px;
  line-height: 1.45;
  box-sizing: border-box;
}
*, *::before, *::after {
  box-sizing: border-box;
}
.rah-backdrop {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(2px);
  -webkit-backdrop-filter: blur(2px);
  z-index: 2147482999;
}
.rah-backdrop[hidden] {
  display: none;
}
.rah-shell {
  position: fixed;
  right: max(12px, env(safe-area-inset-right, 0px));
  bottom: var(--rah-pill-bottom, max(20px, env(safe-area-inset-bottom, 0px)));
  z-index: 2147483000;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.rah-shell[data-open="true"] {
  bottom: max(12px, env(safe-area-inset-bottom, 0px));
}
.rah-pill {
  pointer-events: auto;
  appearance: none;
  border: 1px solid #6b7d96;
  background: rgba(18, 22, 30, 0.94);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: #e6edf3;
  border-radius: 999px;
  min-height: 44px;
  padding: 8px 14px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.35);
  touch-action: none;
  user-select: none;
}
.rah-pill[hidden] {
  display: none;
}
.rah-pill-vis-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}
.rah-pill:hover,
.rah-pill:focus-visible,
.rah-pill[aria-expanded="true"] {
  background: rgba(18, 22, 30, 0.96);
  border-color: rgba(130, 180, 255, 0.45);
  box-shadow: 0 6px 20px rgba(0, 0, 0, 0.48);
}
.rah-pill:focus-visible,
.rah-btn:focus-visible,
.rah-tab:focus-visible,
.rah-card-btn:focus-visible,
.rah-net-input:focus-visible,
.rah-net-chip-del:focus-visible,
summary:focus-visible {
  outline: 2px solid #79c0ff;
  outline-offset: 2px;
}
.rah-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #3fb950;
  flex-shrink: 0;
}
.rah-dot.has-error {
  background: #f85149;
}
.rah-badge {
  background: rgba(121, 192, 255, 0.16);
  color: #a5d6ff;
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
}
.rah-badge.err {
  background: rgba(185, 28, 28, 0.35);
  color: #ffd8d4;
}
.rah-drawer {
  pointer-events: auto;
  width: min(380px, calc(100vw - 24px));
  max-height: min(560px, calc(100vh - 88px));
  max-height: min(560px, calc(100dvh - 88px));
  background: rgba(15, 19, 26, 0.98);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 14px;
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  word-break: keep-all;
  overflow-wrap: break-word;
}
.rah-drawer[hidden] {
  display: none;
}
.rah-sheet-handle {
  display: none;
  width: 36px;
  height: 4px;
  border-radius: 999px;
  background: rgba(255, 255, 255, 0.24);
  margin: 8px auto 0;
  flex-shrink: 0;
}
.rah-dock-tray {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.025);
  flex-shrink: 0;
}
.rah-dock-tray[hidden] {
  display: none;
}
.rah-dock-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.rah-dock-title {
  font-size: 11px;
  font-weight: 600;
  color: #8b949e;
}
.rah-dock-pin-btn {
  min-height: 28px;
  padding: 3px 9px;
  font-size: 11px;
  border-radius: 999px;
}
.rah-dock-slot-wrap {
  width: 100%;
  min-width: 0;
}
.rah-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.1);
  flex-shrink: 0;
}
.rah-title {
  font-size: 14px;
  font-weight: 700;
  color: #f0f6fc;
}
.rah-meta {
  font-size: 11px;
  color: #8b949e;
}
.rah-header-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}
.rah-lang-switch {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  padding: 2px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.04);
}
.rah-lang-btn {
  appearance: none;
  border: none;
  background: transparent;
  color: #8b949e;
  border-radius: 6px;
  min-height: 28px;
  padding: 4px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
  touch-action: manipulation;
}
.rah-lang-btn[aria-pressed="true"] {
  background: #2563eb;
  color: #ffffff;
}
.rah-lang-btn:focus-visible {
  outline: 2px solid #79c0ff;
  outline-offset: 1px;
}
.rah-btn {
  appearance: none;
  background: rgba(255, 255, 255, 0.08);
  color: #e6edf3;
  border: 1px solid #6b7d96;
  border-radius: 8px;
  min-height: 44px;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  touch-action: manipulation;
}
.rah-btn:hover:not(:disabled) {
  background: rgba(121, 192, 255, 0.16);
  border-color: rgba(121, 192, 255, 0.45);
}
.rah-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.rah-tabs {
  display: flex;
  gap: 4px;
  padding: 4px 12px 0;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  overflow-x: auto;
  scrollbar-width: none;
  -ms-overflow-style: none;
  flex-shrink: 0;
  min-height: 48px;
}
.rah-tabs::-webkit-scrollbar {
  display: none;
}
.rah-tab {
  appearance: none;
  background: transparent;
  color: #8b949e;
  border: none;
  border-bottom: 2px solid transparent;
  min-height: 44px;
  padding: 8px 10px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  touch-action: manipulation;
}
.rah-tab[aria-selected="true"] {
  color: #f0f6fc;
  border-bottom-color: #79c0ff;
}
.rah-body {
  padding: 10px 12px;
  overflow-y: auto;
  display: flex;
  flex: 1 1 auto;
  min-height: 0;
  flex-direction: column;
  gap: 8px;
  -webkit-overflow-scrolling: touch;
}
.rah-card {
  background: rgba(255, 255, 255, 0.04);
  border: 1px solid rgba(255, 255, 255, 0.1);
  border-radius: 10px;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  text-align: left;
  color: inherit;
}
.rah-card-btn {
  appearance: none;
  width: 100%;
  min-height: 44px;
  cursor: pointer;
  touch-action: manipulation;
}
.rah-card-btn:hover:not(:disabled) {
  background: rgba(121, 192, 255, 0.12);
  border-color: rgba(121, 192, 255, 0.45);
}
.rah-card-btn:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.rah-card-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  width: 100%;
}
.rah-action-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 4px;
}
.rah-action-btn {
  flex: 1 1 auto;
  min-width: 0;
  max-width: 100%;
  white-space: normal;
  overflow-wrap: anywhere;
  word-break: break-word;
}
.rah-net-box {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.rah-net-title {
  font-size: 11px;
  font-weight: 600;
  color: #9fb3c8;
}
summary.rah-net-title {
  display: list-item;
  min-height: 24px;
  line-height: 24px;
  cursor: pointer;
}
.rah-net-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.rah-net-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 2px 2px 9px;
  border-radius: 999px;
  font-size: 11px;
  background: rgba(121, 192, 255, 0.14);
  border: 1px solid rgba(121, 192, 255, 0.3);
  color: #e6edf3;
}
.rah-net-chip-del {
  appearance: none;
  border: none;
  background: transparent;
  color: #ffa198;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  min-width: 24px;
  min-height: 24px;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  line-height: 1;
}
.rah-net-form {
  display: flex;
  gap: 6px;
  align-items: center;
}
.rah-manual-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 6px;
}
.rah-net-input {
  flex: 1 1 auto;
  min-width: 0;
  min-height: 34px;
  padding: 4px 8px;
  border-radius: 6px;
  border: 1px solid #64748b;
  background: rgba(13, 17, 23, 0.8);
  color: #e6edf3;
  font-size: 11.5px;
}
.rah-net-err {
  font-size: 11px;
  color: #f85149;
}
.rah-open-pill {
  font-size: 11px;
  color: #79c0ff;
  font-weight: 600;
}
.rah-status-ok { color: #3fb950; font-weight: 600; }
.rah-status-err { color: #f85149; font-weight: 600; }
.rah-empty {
  color: #8b949e;
  padding: 14px 4px;
  text-align: center;
}
.rah-pane,
.rah-primary-items,
.rah-peer-items,
.rah-peer-group {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.rah-pane[hidden],
.rah-empty[hidden],
.rah-peer-items:empty,
.rah-peer-group:empty {
  display: none;
}
@media (max-width: 640px) {
  .rah-shell {
    left: max(12px, env(safe-area-inset-left, 0px));
    right: max(12px, env(safe-area-inset-right, 0px));
    bottom: var(--rah-pill-bottom, max(128px, calc(120px + env(safe-area-inset-bottom, 0px))));
    align-items: stretch;
  }
  .rah-shell[data-open="true"] {
    bottom: max(12px, env(safe-area-inset-bottom, 0px));
  }
  .rah-drawer {
    width: 100%;
    max-width: none;
    max-height: 76dvh;
    border-radius: 18px 18px 14px 14px;
  }
  .rah-sheet-handle {
    display: block;
  }
  .rah-tabs {
    gap: 2px;
    padding: 4px 10px 0;
  }
  .rah-tab {
    flex: 1 1 auto;
    text-align: center;
    padding: 8px 6px;
    font-size: 11.5px;
  }
  .rah-pill {
    align-self: flex-end;
    padding: 8px 12px;
    gap: 6px;
  }
}
@media (prefers-reduced-motion: reduce) {
  * { transition: none !important; animation: none !important; }
}
`;

function generateRandomHex(win, byteLen) {
  const hasCapturedCrypto = _Boolean(_CapturedGlobalCrypto && _CapturedCryptoGetRandomValues);
  const winCrypto = win && typeof win === 'object' ? readOwnOpt(win, 'crypto', null) : null;
  const currentGlobalCrypto = typeof globalThis !== 'undefined' ? globalThis.crypto : null;
  if (!hasCapturedCrypto && !winCrypto && !currentGlobalCrypto) {
    throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
  }
  const bytes = new _Uint8Array(byteLen);
  const realLen = _TypedArrayLengthGetter ? _ReflectApply(_TypedArrayLengthGetter, bytes, []) : byteLen;
  const realByteLen = _TypedArrayByteLengthGetter ? _ReflectApply(_TypedArrayByteLengthGetter, bytes, []) : byteLen;
  if (realLen !== byteLen || realByteLen !== byteLen) {
    throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
  }
  if (_CapturedGlobalCrypto && _CapturedCryptoGetRandomValues) {
    _ReflectApply(_CapturedCryptoGetRandomValues, _CapturedGlobalCrypto, [bytes]);
  } else {
    const cryptoObj = currentGlobalCrypto || winCrypto;
    if (!cryptoObj || typeof cryptoObj.getRandomValues !== 'function') {
      throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
    }
    _ReflectApply(cryptoObj.getRandomValues, cryptoObj, [bytes]);
  }
  let hex = '';
  for (let i = 0; i < byteLen; i += 1) {
    const b = bytes[i];
    if (typeof b !== 'number' || b < 0 || b > 255) {
      throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
    }
    hex += _StringPadStart(_NumberToString(b, 16), 2, '0');
  }
  if (hex.length !== byteLen * 2) {
    throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
  }
  return hex;
}

function generateHostToken(win) {
  const hex = generateRandomHex(win, HOST_TOKEN_BYTE_LEN);
  const token = `rht-${hex}`;
  if (token.length !== 4 + HOST_TOKEN_BYTE_LEN * 2 || _RegExpExec(HOST_TOKEN_RE, token) === null) {
    throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
  }
  return token;
}

const PROTECTED_HOST_ATTR_MAP = freezeNullDict({
  id: true,
  translate: true,
  'data-addon-host-ignore': true,
  'data-addon-host-no-translate': true,
});

const SAFE_SVG_TAGS = freezeNullDict({
  svg: true,
  path: true,
  polyline: true,
  polygon: true,
  line: true,
  circle: true,
  rect: true,
  g: true,
});

const SAFE_SVG_ATTRS = freezeNullDict({
  viewbox: true,
  width: true,
  height: true,
  fill: true,
  stroke: true,
  'stroke-width': true,
  'stroke-linecap': true,
  'stroke-linejoin': true,
  d: true,
  points: true,
  x1: true,
  y1: true,
  x2: true,
  y2: true,
  cx: true,
  cy: true,
  r: true,
  x: true,
  y: true,
  rx: true,
  ry: true,
  transform: true,
  'aria-hidden': true,
  'fill-rule': true,
  'clip-rule': true,
});

function cloneSafeSvgIcon(doc, srcSvg) {
  if (!doc || !srcSvg || typeof srcSvg !== 'object') return null;
  const rootTag = _StringToLowerCase(_String(srcSvg.tagName || ''));
  if (rootTag !== 'svg') return null;
  let nodeCount = 0;
  const maxNodes = 24;
  const maxDepth = 4;

  const makeSvgEl = (tag) => {
    if (typeof doc.createElementNS === 'function') {
      return doc.createElementNS('http://www.w3.org/2000/svg', tag);
    }
    return createElementSafe(doc, tag);
  };

  const copyNode = (srcNode, depth) => {
    if (!srcNode || srcNode.nodeType !== 1 || depth > maxDepth || nodeCount >= maxNodes) return null;
    const tag = _StringToLowerCase(_String(srcNode.tagName || ''));
    if (!_ObjectHasOwn(SAFE_SVG_TAGS, tag)) return null;
    nodeCount += 1;
    const dest = makeSvgEl(tag);
    if (!dest) return null;
    const attrs = srcNode.attributes;
    if (attrs && typeof attrs.length === 'number') {
      for (let i = 0; i < attrs.length; i += 1) {
        const attr = attrs[i];
        const name = attr && typeof attr.name === 'string' ? attr.name : '';
        const lower = _StringToLowerCase(name);
        if (!name || !_ObjectHasOwn(SAFE_SVG_ATTRS, lower)) continue;
        if (typeof attr.value === 'string' && typeof dest.setAttribute === 'function') {
          dest.setAttribute(name, attr.value);
        }
      }
    }
    const children = srcNode.children || srcNode.childNodes || [];
    for (let i = 0; i < children.length; i += 1) {
      if (nodeCount >= maxNodes) break;
      const clonedChild = copyNode(children[i], depth + 1);
      if (clonedChild && typeof dest.appendChild === 'function') {
        dest.appendChild(clonedChild);
      }
    }
    return dest;
  };

  const safeRoot = copyNode(srcSvg, 0);
  if (safeRoot && typeof safeRoot.setAttribute === 'function') {
    safeRoot.setAttribute('aria-hidden', 'true');
  }
  return safeRoot;
}

function mountFallbackSlotDock(doc, noTranslateAttrs, profileAnchors) {
  const parent = doc.body || doc.documentElement;
  if (!parent || typeof parent.appendChild !== 'function') return null;

  const existing = typeof doc.getElementById === 'function' ? doc.getElementById(SLOT_DOCK_ID) : null;
  if (existing && _WeakSetHas(TRUSTED_SLOT_DOCKS, existing)) return existing;

  const dock = createElementSafe(doc, 'div', {
    id: existing ? undefined : SLOT_DOCK_ID,
    translate: 'no',
    'data-addon-host-ignore': 'true',
    'data-addon-host-no-translate': 'true',
  });
  _WeakSetAdd(TRUSTED_SLOT_DOCKS, dock);
  dock.style.display = 'flex';
  dock.style.flexDirection = 'column';
  dock.style.gap = '6px';

  for (let i = 0; i < noTranslateAttrs.length; i += 1) {
    if (!_ObjectHasOwn(noTranslateAttrs, i)) continue;
    const attr = _StringTrim(_String(noTranslateAttrs[i] || ''));
    const lowerAttr = _StringToLowerCase(attr);
    if (
      isSafeExtraAttrName(attr) &&
      !_ObjectHasOwn(PROTECTED_HOST_ATTR_MAP, lowerAttr) &&
      !_StringStartsWith(lowerAttr, 'data-addon-host-')
    ) {
      dock.setAttribute(attr, 'true');
    }
  }

  const seenKeys = new _Set();
  const anchorKeys = [];
  for (let i = 0; i < FALLBACK_ANCHOR_KEYS.length; i += 1) {
    const key = FALLBACK_ANCHOR_KEYS[i];
    if (!_SetHas(seenKeys, key)) {
      _SetAdd(seenKeys, key);
      pushOwnSafe(anchorKeys, key);
    }
  }
  if (profileAnchors && typeof profileAnchors === 'object') {
    const pKeys = _ObjectKeys(profileAnchors);
    for (let i = 0; i < pKeys.length; i += 1) {
      const key = pKeys[i];
      if (!key || key === 'modal-root' || _SetHas(seenKeys, key)) continue;
      _SetAdd(seenKeys, key);
      pushOwnSafe(anchorKeys, key);
    }
  }

  for (let i = 0; i < anchorKeys.length; i += 1) {
    const key = anchorKeys[i];
    const slotHost = createElementSafe(doc, 'div', {
      'data-remote-addon-host-slot-host': key,
    });
    slotHost.style.pointerEvents = 'auto';
    dock.appendChild(slotHost);
  }

  applyFallbackDockMode(dock, REMOTE_DOCK_MODES.PINNED, { doc });
  return dock;
}

function hasClassSafe(node, className) {
  if (!node || typeof node.getAttribute !== 'function') return false;
  const cls = _String(node.getAttribute('class') || '');
  return _ArrayIncludes(_StringSplit(cls, /\s+/), className);
}

function findFirstInSubtree(root, predicate) {
  if (!root || !root.children) return null;
  const queue = snapshotArrayLike(root.children);
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head];
    head += 1;
    if (!cur) continue;
    if (predicate(cur)) return cur;
    if (cur.children && cur.children.length > 0) {
      for (let i = 0; i < cur.children.length; i += 1) pushOwnSafe(queue, cur.children[i]);
    }
  }
  return null;
}

function collectPeerSummaryFromContainer(container, acc) {
  if (!container || !container.children) return;
  const peerGroups = container.children;
  for (let i = 0; i < peerGroups.length; i += 1) {
    const g = peerGroups[i];
    if (!g || typeof g.getAttribute !== 'function' || !g.getAttribute('data-rah-peer-sandbox')) continue;
    const slotAttr = g.getAttribute('slot');
    if (slotAttr && slotAttr !== 'rah-peer-addons') continue;
    acc.activeCount += _Number(g.getAttribute('data-rah-active') || 0) || 0;
    acc.totalCount += _Number(g.getAttribute('data-rah-total') || 0) || 0;
    acc.errorCount += _Number(g.getAttribute('data-rah-errors') || 0) || 0;
  }
}

function syncDrawerShellSummary(shadowRoot) {
  if (!shadowRoot) return { active: 0, total: 0, errors: 0 };
  const shell = findFirstInSubtree(shadowRoot, (n) => hasClassSafe(n, 'rah-shell'));
  if (!shell) return { active: 0, total: 0, errors: 0 };
  const acc = {
    activeCount: _Number(shell.getAttribute('data-rah-primary-active') || 0) || 0,
    totalCount: _Number(shell.getAttribute('data-rah-primary-total') || 0) || 0,
    errorCount: _Number(shell.getAttribute('data-rah-primary-errors') || 0) || 0,
  };

  const addonsPeerHost = findFirstInSubtree(
    shadowRoot,
    (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-peer-items') === DRAWER_TABS.ADDONS
  );
  collectPeerSummaryFromContainer(addonsPeerHost, acc);

  const countBadge = findFirstInSubtree(
    shadowRoot,
    (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-count-badge') !== null
  );
  const errBadge = findFirstInSubtree(
    shadowRoot,
    (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-err-badge') !== null
  );
  const dotEl = findFirstInSubtree(
    shadowRoot,
    (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-dot') !== null
  );
  if (countBadge) setTextSafe(countBadge, `${acc.activeCount}/${acc.totalCount}`);
  if (dotEl && errBadge) {
    if (acc.errorCount > 0) {
      dotEl.setAttribute('class', 'rah-dot has-error');
      errBadge.removeAttribute('hidden');
      setTextSafe(errBadge, `${acc.errorCount} err`);
    } else {
      dotEl.setAttribute('class', 'rah-dot');
      errBadge.setAttribute('hidden', 'true');
    }
  }

  const panes = [DRAWER_TABS.ADDONS, DRAWER_TABS.SETTINGS, DRAWER_TABS.ERRORS];
  for (let i = 0; i < panes.length; i += 1) {
    const paneName = panes[i];
    const paneEl = findFirstInSubtree(
      shadowRoot,
      (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-pane') === paneName
    );
    if (!paneEl) continue;
    const emptyEl = findFirstInSubtree(paneEl, (n) => hasClassSafe(n, 'rah-empty'));
    if (!emptyEl) continue;
    const hasCards = _Boolean(findFirstInSubtree(paneEl, (n) => hasClassSafe(n, 'rah-card')));
    if (hasCards) {
      emptyEl.setAttribute('hidden', 'true');
    } else {
      emptyEl.removeAttribute('hidden');
    }
  }
  return { active: acc.activeCount, total: acc.totalCount, errors: acc.errorCount };
}

function groupHostActionsByPlugin(hostActions) {
  const actionsByPlugin = new _Map();
  for (let i = 0; i < hostActions.length; i += 1) {
    const act = hostActions[i];
    if (!act || !act.pluginId) continue;
    let bucket = _MapGet(actionsByPlugin, act.pluginId);
    if (!bucket) {
      bucket = [];
      _MapSet(actionsByPlugin, act.pluginId, bucket);
    }
    pushOwnSafe(bucket, act);
  }
  return actionsByPlugin;
}

function formatAddonSubText(item, skippedPrefix) {
  if (item.error) {
    return `${item.pluginId} · ${item.trustLevel} · ${item.error}`;
  }
  const skippedSuffix = item.skippedCapabilities.length
    ? ` · ${skippedPrefix}: ${_ArrayJoin(item.skippedCapabilities, ',')}`
    : '';
  return `${item.pluginId} · ${item.trustLevel}${skippedSuffix}`;
}

let _uiErrorSeq = 0;
function nextUiElementId(prefix) {
  _uiErrorSeq += 1;
  return `${prefix}-${_uiErrorSeq}`;
}

function getOwnBoolResult(res) {
  return res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') ? res.ok : undefined;
}

function createAddonActionButton(doc, act, onInvokeHostAction, onAfterAction, domPrims = null) {
  const actBtn = createElementSafe(
    doc,
    'button',
    {
      type: 'button',
      class: 'rah-btn rah-action-btn',
      'data-host-action-plugin': act.pluginId,
      'data-host-action-id': act.actionId,
    },
    act.label || act.actionId
  );
  if (act.runnable === false) {
    actBtn.disabled = true;
  } else {
    actBtn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, actBtn, domPrims)) return;
      onInvokeHostAction(act.pluginId, act.actionId);
      if (typeof onAfterAction === 'function') onAfterAction();
    });
  }
  return actBtn;
}

function buildAddonActionList(doc, pluginActs, onInvokeHostAction, onAfterAction, domPrims = null) {
  if (pluginActs.length === 0 || typeof onInvokeHostAction !== 'function') return null;
  const actionList = createElementSafe(doc, 'div', { class: 'rah-action-list' });
  for (let j = 0; j < pluginActs.length; j += 1) {
    actionList.appendChild(createAddonActionButton(doc, pluginActs[j], onInvokeHostAction, onAfterAction, domPrims));
  }
  return actionList;
}

function hasNetConsentHandlers(netConsent) {
  return _Boolean(
    netConsent &&
    typeof netConsent.listHosts === 'function' &&
    typeof netConsent.addHost === 'function' &&
    typeof netConsent.removeHost === 'function'
  );
}

function buildApprovedHostChips(doc, pluginId, approvedHosts, netConsent, netCopy, onAfterAction, domPrims = null) {
  if (approvedHosts.length === 0) {
    return createElementSafe(doc, 'div', { class: 'rah-meta' }, netCopy.empty);
  }
  const chips = createElementSafe(doc, 'div', { class: 'rah-net-chips' });
  for (let hIdx = 0; hIdx < approvedHosts.length; hIdx += 1) {
    const hostName = approvedHosts[hIdx];
    const chip = createElementSafe(doc, 'span', { class: 'rah-net-chip', 'data-rah-net-host': hostName });
    chip.appendChild(createElementSafe(doc, 'span', null, hostName));
    const delBtn = createElementSafe(
      doc,
      'button',
      {
        type: 'button',
        class: 'rah-net-chip-del',
        'aria-label': `${netCopy.revokePrefix} ${hostName}`,
        'data-rah-net-remove-host': hostName,
      },
      '×'
    );
    delBtn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, delBtn, domPrims)) return;
      netConsent.removeHost(pluginId, hostName);
      if (typeof onAfterAction === 'function') onAfterAction();
    });
    chip.appendChild(delBtn);
    chips.appendChild(chip);
  }
  return chips;
}

function isImeComposingKeyEvent(ev, domPrims = null) {
  if (!ev || typeof ev !== 'object') return false;
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  const composing = readEventPropSafe(ev, 'isComposing', prims.keyIsComposingGet, false) === true;
  const keyCode = readEventPropSafe(ev, 'keyCode', prims.keyKeyCodeGet, 0);
  return _Boolean(composing || keyCode === 229);
}

function bindFormSubmitAndButton(formEl, btnEl, onSubmit, domPrims = null) {
  const handleFormSubmit = (ev) => {
    if (!isTrustedUiEvent(ev, formEl, domPrims)) return;
    safePreventDefault(ev, domPrims);
    onSubmit();
  };
  const handleBtnClick = (ev) => {
    if (!isTrustedUiEvent(ev, btnEl, domPrims)) return;
    safePreventDefault(ev, domPrims);
    onSubmit();
  };
  if (formEl && typeof formEl.addEventListener === 'function') {
    formEl.addEventListener('submit', handleFormSubmit);
    formEl.addEventListener('keydown', (ev) => {
      const prims = domPrims || MODULE_DOM_PRIMORDIALS;
      const evKey = readEventPropSafe(ev, 'key', prims.keyKeyGet);
      if (evKey === 'Enter' && isImeComposingKeyEvent(ev, prims)) {
        safePreventDefault(ev, prims);
      }
    });
  }
  if (btnEl && typeof btnEl.addEventListener === 'function') {
    btnEl.addEventListener('click', handleBtnClick);
  }
}

function createAddonNetConsentBoxController(doc, pluginId, netConsent, onAfterAction, domPrims = null) {
  const netBox = createElementSafe(doc, 'div', {
    class: 'rah-net-box',
    'data-rah-net-consent-plugin': pluginId,
  });
  const titleEl = createElementSafe(doc, 'div', { class: 'rah-net-title' }, '');
  const chipsSlot = createElementSafe(doc, 'div', { 'data-rah-net-chips-slot': '1' });
  const ephemeralEl = createElementSafe(doc, 'div', { class: 'rah-meta', 'data-rah-net-ephemeral': '1', hidden: 'true' }, '');

  const formRow = createElementSafe(doc, 'form', { class: 'rah-net-form', novalidate: '' });
  const hostInput = createElementSafe(doc, 'input', {
    type: 'url',
    class: 'rah-net-input',
    placeholder: 'https://sidecar.example.com',
    'aria-label': `HTTPS host for ${pluginId}`,
    'data-rah-net-input': pluginId,
    autocomplete: 'url',
    spellcheck: 'false',
  });
  const addBtn = createElementSafe(
    doc,
    'button',
    {
      type: 'submit',
      class: 'rah-btn',
      'data-rah-net-add': pluginId,
    },
    ''
  );
  const errId = nextUiElementId('rah-net-err');
  const errLine = createElementSafe(doc, 'div', { id: errId, class: 'rah-net-err', role: 'alert', hidden: 'true' });
  let currentCopy = DRAWER_COPY.en;
  let lastErrReason = '';

  const submitHost = () => {
    const val = typeof hostInput.value === 'string' ? _StringTrim(hostInput.value) : '';
    const res = netConsent.addHost(pluginId, val);
    if (getOwnBoolResult(res) === true) {
      hostInput.value = '';
      lastErrReason = '';
      if (typeof hostInput.removeAttribute === 'function') {
        hostInput.removeAttribute('aria-invalid');
        hostInput.removeAttribute('aria-describedby');
      }
      errLine.setAttribute('hidden', 'true');
      setTextSafe(errLine, '');
      if (typeof onAfterAction === 'function') onAfterAction();
    } else {
      lastErrReason = (res && typeof res === 'object' && _ObjectHasOwn(res, 'reason') && res.reason) || CORE_ERROR_CODES.NET_HOST_FORBIDDEN;
      hostInput.setAttribute('aria-invalid', 'true');
      hostInput.setAttribute('aria-describedby', errId);
      errLine.removeAttribute('hidden');
      setTextSafe(errLine, formatRemoteUiError(lastErrReason, currentCopy));
    }
  };
  bindFormSubmitAndButton(formRow, addBtn, submitHost, domPrims);

  formRow.appendChild(hostInput);
  formRow.appendChild(addBtn);
  netBox.appendChild(titleEl);
  netBox.appendChild(ephemeralEl);
  netBox.appendChild(chipsSlot);
  netBox.appendChild(formRow);
  netBox.appendChild(errLine);

  return {
    el: netBox,
    update(item, ctx) {
      currentCopy = ctx.copy || DRAWER_COPY.en;
      setTextSafe(titleEl, ctx.netCopy.title);
      hostInput.setAttribute('aria-label', `${ctx.netCopy.hostInputAriaPrefix || 'HTTPS host for'} ${item.displayName}`);
      setTextSafe(addBtn, ctx.netCopy.approve);
      const storageKind = typeof netConsent.getStorageKind === 'function' ? netConsent.getStorageKind() : null;
      if (storageKind === REMOTE_STORAGE_BACKENDS.MEMORY_EPHEMERAL && ctx.netCopy.ephemeralNotice) {
        ephemeralEl.removeAttribute('hidden');
        setTextSafe(ephemeralEl, ctx.netCopy.ephemeralNotice);
      } else {
        ephemeralEl.setAttribute('hidden', 'true');
        setTextSafe(ephemeralEl, '');
      }
      clearChildrenSafe(chipsSlot);
      const approvedHosts = netConsent.listHosts(pluginId);
      chipsSlot.appendChild(buildApprovedHostChips(doc, pluginId, approvedHosts, netConsent, ctx.netCopy, onAfterAction, ctx.domPrims));
      if (lastErrReason) {
        hostInput.setAttribute('aria-invalid', 'true');
        hostInput.setAttribute('aria-describedby', errId);
        errLine.removeAttribute('hidden');
        setTextSafe(errLine, formatRemoteUiError(lastErrReason, currentCopy));
      }
    },
  };
}

function areActionSnapshotsEqual(prevSnap, nextActs) {
  if (!prevSnap || prevSnap.length !== nextActs.length) return false;
  for (let i = 0; i < nextActs.length; i += 1) {
    const p = prevSnap[i];
    const n = nextActs[i];
    const nextRunnable = n.runnable !== false;
    if (p.pluginId !== (n.pluginId || '') || p.actionId !== (n.actionId || '') || p.label !== (n.label || '') || p.runnable !== nextRunnable) {
      return false;
    }
  }
  return true;
}

function createAddonCardController(doc) {
  const card = createElementSafe(doc, 'div', { class: 'rah-card' });
  const row = createElementSafe(doc, 'div', { class: 'rah-card-row' });
  const titleEl = createElementSafe(doc, 'strong', null, '');
  const statusEl = createElementSafe(doc, 'span', { class: 'rah-status-ok' }, '');
  row.appendChild(titleEl);
  row.appendChild(statusEl);
  const subEl = createElementSafe(doc, 'div', { class: 'rah-meta' }, '');
  const actionsSlot = createElementSafe(doc, 'div', { 'data-rah-actions-slot': '1' });
  card.appendChild(row);
  card.appendChild(subEl);
  card.appendChild(actionsSlot);
  let netBoxCtrl = null;
  let lastActionSnap = null;

  return {
    el: card,
    update(nextItem, nextCtx) {
      setTextSafe(titleEl, `${nextItem.displayName} (${nextItem.version})`);
      statusEl.setAttribute('class', nextItem.status === REMOTE_ADDON_STATUSES.ACTIVE ? 'rah-status-ok' : 'rah-status-err');
      setTextSafe(statusEl, _ObjectHasOwn(nextCtx.statusCopy, nextItem.status) ? nextCtx.statusCopy[nextItem.status] : nextItem.status);
      setTextSafe(subEl, formatAddonSubText(nextItem, nextCtx.skippedPrefix));

      const pluginActs = _MapGet(nextCtx.actionsByPlugin, nextItem.pluginId) || [];
      if (!areActionSnapshotsEqual(lastActionSnap, pluginActs)) {
        const nextSnap = [];
        for (let i = 0; i < pluginActs.length; i += 1) {
          const a = pluginActs[i];
          pushOwnSafe(nextSnap, {
            pluginId: a.pluginId || '',
            actionId: a.actionId || '',
            label: a.label || '',
            runnable: a.runnable !== false,
          });
        }
        lastActionSnap = nextSnap;
        clearChildrenSafe(actionsSlot);
        const actionList = buildAddonActionList(doc, pluginActs, nextCtx.onInvokeHostAction, nextCtx.onAfterAction, nextCtx.domPrims);
        if (actionList) actionsSlot.appendChild(actionList);
      }

      if (nextItem.userApprovedHttps === true && nextCtx.canManageNet) {
        if (!netBoxCtrl) {
          netBoxCtrl = createAddonNetConsentBoxController(doc, nextItem.pluginId, nextCtx.netConsent, nextCtx.onAfterAction, nextCtx.domPrims);
          card.appendChild(netBoxCtrl.el);
        }
        netBoxCtrl.update(nextItem, nextCtx);
      } else if (netBoxCtrl && netBoxCtrl.el.parentNode === card) {
        card.removeChild(netBoxCtrl.el);
        netBoxCtrl = null;
      }
    },
  };
}

function resolveAddonCardListCopy(options) {
  const copy = (options && options.copy) || DRAWER_COPY.en;
  return {
    copy,
    statusCopy: (copy && copy.status) || DRAWER_COPY.en.status,
    skippedPrefix: (copy && copy.skippedPrefix) || 'skipped',
    netCopy: (copy && copy.netConsent) || DRAWER_COPY.en.netConsent,
  };
}

function createAddonCardListController(doc, container, onInvokeHostAction, onAfterAction, netConsent = null, domPrims = null) {
  const cardCtrls = new _Map();
  return {
    render(addons, hostActions, options = null) {
      const copyInfo = resolveAddonCardListCopy(options);
      const ctx = {
        ...copyInfo,
        netConsent,
        domPrims,
        canManageNet: hasNetConsentHandlers(netConsent),
        actionsByPlugin: groupHostActionsByPlugin(hostActions),
        onInvokeHostAction,
        onAfterAction,
      };
      const seenIds = new _Set();
      const desired = [];
      for (let i = 0; i < addons.length; i += 1) {
        const item = addons[i];
        if (!item || !item.pluginId) continue;
        _SetAdd(seenIds, item.pluginId);
        let ctrl = _MapGet(cardCtrls, item.pluginId);
        if (!ctrl) {
          ctrl = createAddonCardController(doc);
          _MapSet(cardCtrls, item.pluginId, ctrl);
        }
        ctrl.update(item, ctx);
        pushOwnSafe(desired, ctrl.el);
      }
      const staleIds = [];
      _MapForEach(cardCtrls, (_ctrl, pid) => {
        if (!_SetHas(seenIds, pid)) pushOwnSafe(staleIds, pid);
      });
      for (let i = 0; i < staleIds.length; i += 1) {
        const ctrl = _MapGet(cardCtrls, staleIds[i]);
        if (ctrl && ctrl.el.parentNode === container && typeof container.removeChild === 'function') {
          container.removeChild(ctrl.el);
        }
        _MapDelete(cardCtrls, staleIds[i]);
      }
      for (let i = 0; i < desired.length; i += 1) {
        const el = desired[i];
        const currentAt = container.children ? container.children[i] : null;
        if (currentAt === el) continue;
        if (currentAt && typeof container.insertBefore === 'function') {
          container.insertBefore(el, currentAt);
        } else if (typeof container.appendChild === 'function') {
          container.appendChild(el);
        }
      }
    },
    clear() {
      _MapForEach(cardCtrls, (ctrl) => {
        if (ctrl && ctrl.el.parentNode === container && typeof container.removeChild === 'function') {
          container.removeChild(ctrl.el);
        }
      });
      clearChildrenSafe(container);
      const keys = [];
      _MapForEach(cardCtrls, (_ctrl, pid) => pushOwnSafe(keys, pid));
      for (let i = 0; i < keys.length; i += 1) _MapDelete(cardCtrls, keys[i]);
    },
  };
}

function renderSettingsTabCardList(doc, container, settingsTabs, onSelectSettingsTab, onSelectedOk, onSelectedFail, copy = DRAWER_COPY.en, domPrims = null) {
  const openLabel = (copy && copy.openTab) || 'Open';
  clearChildrenSafe(container);
  for (let i = 0; i < settingsTabs.length; i += 1) {
    const tab = settingsTabs[i];
    const canSelect = _Boolean(tab.selectable !== false && typeof onSelectSettingsTab === 'function');
    const card = createElementSafe(doc, 'button', {
      type: 'button',
      class: 'rah-card rah-card-btn',
      'data-settings-tab-id': tab.tabId || '',
      'data-settings-tab-plugin': tab.pluginId || '',
      'data-settings-tab-action': 'select',
    });
    if (!canSelect) {
      card.disabled = true;
    }
    const row = createElementSafe(doc, 'div', { class: 'rah-card-row' });
    row.appendChild(createElementSafe(doc, 'strong', { class: 'rah-tab-label' }, tab.label || tab.tabId));
    row.appendChild(
      createElementSafe(doc, 'span', { class: canSelect ? 'rah-open-pill' : 'rah-meta' }, canSelect ? openLabel : tab.pluginId)
    );
    card.appendChild(row);
    card.appendChild(createElementSafe(doc, 'div', { class: 'rah-meta' }, `${tab.pluginId} · ${tab.tabId}`));
    if (canSelect) {
      card.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, card, domPrims)) return;
        const res = onSelectSettingsTab(tab.pluginId, tab.tabId);
        if (!res || getOwnBoolResult(res) !== false) {
          if (typeof onSelectedOk === 'function') onSelectedOk();
        } else if (typeof onSelectedFail === 'function') {
          onSelectedFail();
        }
      });
    }
    container.appendChild(card);
  }
}

function renderErrorCardList(doc, container, errors) {
  clearChildrenSafe(container);
  for (let i = errors.length - 1; i >= 0; i -= 1) {
    const err = errors[i];
    const card = createElementSafe(doc, 'div', { class: 'rah-card' });
    card.appendChild(createElementSafe(doc, 'strong', null, err.pluginId));
    card.appendChild(createElementSafe(doc, 'div', { class: 'rah-meta' }, err.detail));
    container.appendChild(card);
  }
}

function runBridgeConnectCall(rawOptions = null) {
  const btn = readOwnOpt(rawOptions, 'btn', null);
  const inputToClear = readOwnOpt(rawOptions, 'inputToClear', null);
  const arg = readOwnOpt(rawOptions, 'arg', null);
  const controls = readOwnOpt(rawOptions, 'controls', null);
  const onUpdated = readOwnOpt(rawOptions, 'onUpdated', null);
  const uiState = readOwnOpt(rawOptions, 'uiState', null);
  const flagKey = readOwnOpt(rawOptions, 'flagKey', 'connectInFlight');
  const errTarget = flagKey === 'manualInFlight' ? 'manual' : 'pairing';
  if (uiState && uiState[flagKey]) return;
  const submittedInputVal = inputToClear && typeof inputToClear.value === 'string' ? inputToClear.value : '';
  const reqSeq = uiState ? (uiState.connectSeq = (uiState.connectSeq || 0) + 1) : 0;
  let myFlagSeq = 0;
  if (uiState) {
    if (!uiState.flagSeqs) uiState.flagSeqs = _ObjectCreate(null);
    myFlagSeq = (uiState.flagSeqs[flagKey] || 0) + 1;
    uiState.flagSeqs[flagKey] = myFlagSeq;
    uiState[flagKey] = true;
    uiState.lastErrorTarget = errTarget;
  }
  btn.disabled = true;
  const releaseOwnInFlight = () => {
    if (uiState) {
      if (uiState.flagSeqs && uiState.flagSeqs[flagKey] === myFlagSeq) {
        uiState[flagKey] = false;
        btn.disabled = false;
      }
    } else {
      btn.disabled = false;
    }
  };
  const isCurrent = () => !uiState || uiState.connectSeq === reqSeq;
  const onConnectErr = (err) => {
    releaseOwnInFlight();
    if (!isCurrent()) {
      if (typeof onUpdated === 'function') onUpdated();
      return;
    }
    if (uiState) {
      uiState.localErrorCode = safeFormatErrorMessage(err) || 'ERR_REMOTE_BRIDGE_UNREACHABLE';
      uiState.lastErrorTarget = errTarget;
    }
    if (typeof onUpdated === 'function') onUpdated();
  };
  void invokePromiseSafe(
    () => {
      const fn = getOwnFn(controls, 'connect');
      return fn ? _ReflectApply(fn, controls, [arg]) : makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
    },
    (res) => {
      releaseOwnInFlight();
      if (!isCurrent()) {
        if (typeof onUpdated === 'function') onUpdated();
        return;
      }
      if (getOwnBoolResult(res) === true) {
        if (inputToClear && inputToClear.value === submittedInputVal) {
          inputToClear.value = '';
        }
        if (uiState) {
          uiState.localErrorCode = null;
          uiState.lastErrorTarget = null;
        }
      } else if (uiState) {
        const resReason = res && typeof res === 'object' && _ObjectHasOwn(res, 'reason') ? res.reason : null;
        uiState.localErrorCode = resReason || 'ERR_REMOTE_BRIDGE_UNREACHABLE';
        uiState.lastErrorTarget = errTarget;
      }
      if (typeof onUpdated === 'function') onUpdated();
    },
    onConnectErr
  );
}

function runBridgePingCall(testBtn, controls, onUpdated, uiState = null) {
  if (uiState && uiState.pingInFlight) return;
  if (uiState) uiState.pingInFlight = true;
  testBtn.disabled = true;
  const finishPing = () => {
    if (uiState) uiState.pingInFlight = false;
    testBtn.disabled = false;
    if (typeof onUpdated === 'function') onUpdated();
  };
  void invokePromiseSafe(
    () => {
      const fn = getOwnFn(controls, 'ping');
      return fn ? _ReflectApply(fn, controls, []) : makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
    },
    finishPing,
    finishPing
  );
}

function createHostBridgePaneController(doc, container, shadowRoot, controls, onUpdated, domPrims = null) {
  const uiState = {
    connectSeq: 0,
    flagSeqs: _ObjectCreate(null),
    connectInFlight: false,
    manualInFlight: false,
    pingInFlight: false,
    localErrorCode: null,
    lastErrorTarget: null,
    manualOpen: false,
    urlDirty: false,
    lastBaseUrl: '',
  };
  let currentCopy = DRAWER_COPY.en;

  clearChildrenSafe(container);
  const card = createElementSafe(doc, 'div', { class: 'rah-card', 'data-rah-bridge-card': '1' });
  const head = createElementSafe(doc, 'div', { class: 'rah-card-row' });
  const headTitleEl = createElementSafe(doc, 'strong', null, '');
  const statusEl = createElementSafe(doc, 'span', { class: 'rah-meta', 'data-rah-bridge-status': 'disconnected' }, '');
  head.appendChild(headTitleEl);
  head.appendChild(statusEl);
  card.appendChild(head);

  const infoEl = createElementSafe(doc, 'div', { class: 'rah-meta' }, '');
  card.appendChild(infoEl);
  const errId = nextUiElementId('rah-bridge-err');
  const errEl = createElementSafe(doc, 'div', {
    id: errId,
    class: 'rah-net-err',
    role: 'alert',
    'data-rah-bridge-error': '1',
    hidden: 'true',
  }, '');

  let pairLabelEl = null;
  let pairInput = null;
  let connectBtn = null;
  let manualBox = null;
  let manualSummaryEl = null;
  let urlInput = null;
  let tokInput = null;
  let manualBtn = null;
  let actionRow = null;
  let testBtn = null;
  let discBtn = null;

  const controlsConnectFn = getOwnFn(controls, 'connect');
  const controlsPingFn = getOwnFn(controls, 'ping');
  const controlsDisconnectFn = getOwnFn(controls, 'disconnect');

  if (controlsConnectFn) {
    pairLabelEl = createElementSafe(doc, 'div', { class: 'rah-net-title' }, '');
    card.appendChild(pairLabelEl);

    const pairRow = createElementSafe(doc, 'form', { class: 'rah-net-form', novalidate: '' });
    pairInput = createElementSafe(doc, 'input', {
      type: 'password',
      class: 'rah-net-input',
      placeholder: 'ag-bridge-v1:...',
      'aria-label': DRAWER_COPY.en.bridge.pairingAria,
      'data-rah-bridge-pairing-input': '1',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    connectBtn = createElementSafe(
      doc,
      'button',
      {
        type: 'submit',
        class: 'rah-btn',
        'data-rah-bridge-connect': '1',
      },
      ''
    );
    const submitPairing = () => {
      const code = typeof pairInput.value === 'string' ? _StringTrim(pairInput.value) : '';
      if (!code) {
        uiState.localErrorCode = 'ERR_INVALID_PAIRING_CODE';
        uiState.lastErrorTarget = 'pairing';
        pairInput.setAttribute('aria-invalid', 'true');
        pairInput.setAttribute('aria-describedby', errId);
        if (urlInput && typeof urlInput.removeAttribute === 'function') {
          urlInput.removeAttribute('aria-invalid');
          urlInput.removeAttribute('aria-describedby');
        }
        if (tokInput && typeof tokInput.removeAttribute === 'function') {
          tokInput.removeAttribute('aria-invalid');
          tokInput.removeAttribute('aria-describedby');
        }
        errEl.removeAttribute('hidden');
        setTextSafe(errEl, formatRemoteUiError('ERR_INVALID_PAIRING_CODE', currentCopy));
        return;
      }
      if (typeof pairInput.removeAttribute === 'function') {
        pairInput.removeAttribute('aria-invalid');
        pairInput.removeAttribute('aria-describedby');
      }
      uiState.localErrorCode = null;
      uiState.lastErrorTarget = 'pairing';
      runBridgeConnectCall({ btn: connectBtn, inputToClear: pairInput, arg: code, controls, onUpdated, uiState, flagKey: 'connectInFlight' });
    };
    bindFormSubmitAndButton(pairRow, connectBtn, submitPairing, domPrims);
    pairRow.appendChild(pairInput);
    pairRow.appendChild(connectBtn);
    card.appendChild(pairRow);

    manualBox = createElementSafe(doc, 'details', { class: 'rah-net-box' });
    manualBox.addEventListener('toggle', () => {
      uiState.manualOpen = _Boolean(
        manualBox.open === true || (typeof manualBox.hasAttribute === 'function' && manualBox.hasAttribute('open'))
      );
    });
    manualSummaryEl = createElementSafe(doc, 'summary', { class: 'rah-net-title' }, '');
    manualBox.appendChild(manualSummaryEl);

    const manualForm = createElementSafe(doc, 'form', { class: 'rah-manual-form', novalidate: '' });
    urlInput = createElementSafe(doc, 'input', {
      type: 'url',
      class: 'rah-net-input',
      placeholder: DRAWER_COPY.en.bridge.urlPlaceholder,
      'aria-label': DRAWER_COPY.en.bridge.urlAria,
      'data-rah-bridge-url-input': '1',
      autocomplete: 'url',
      spellcheck: 'false',
    });
    urlInput.addEventListener('input', () => {
      uiState.urlDirty = true;
    });
    tokInput = createElementSafe(doc, 'input', {
      type: 'password',
      class: 'rah-net-input',
      placeholder: DRAWER_COPY.en.bridge.tokenPlaceholder,
      'aria-label': DRAWER_COPY.en.bridge.tokenAria,
      'data-rah-bridge-token-input': '1',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    manualBtn = createElementSafe(
      doc,
      'button',
      {
        type: 'submit',
        class: 'rah-btn',
        'data-rah-bridge-manual-connect': '1',
      },
      ''
    );
    const submitManual = () => {
      const u = typeof urlInput.value === 'string' ? _StringTrim(urlInput.value) : '';
      const tk = typeof tokInput.value === 'string' ? _StringTrim(tokInput.value) : '';
      uiState.localErrorCode = null;
      runBridgeConnectCall({ btn: manualBtn, inputToClear: tokInput, arg: { baseUrl: u, token: tk }, controls, onUpdated, uiState, flagKey: 'manualInFlight' });
    };
    bindFormSubmitAndButton(manualForm, manualBtn, submitManual, domPrims);
    manualForm.appendChild(urlInput);
    manualForm.appendChild(tokInput);
    manualForm.appendChild(manualBtn);
    manualBox.appendChild(manualForm);
    card.appendChild(manualBox);

    actionRow = createElementSafe(doc, 'div', { class: 'rah-action-list' });
    if (controlsPingFn) {
      testBtn = createElementSafe(
        doc,
        'button',
        { type: 'button', class: 'rah-btn rah-action-btn', 'data-rah-bridge-test': '1' },
        ''
      );
      testBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, testBtn, domPrims)) return;
        runBridgePingCall(testBtn, controls, onUpdated, uiState);
      });
      actionRow.appendChild(testBtn);
    }
    if (controlsDisconnectFn) {
      discBtn = createElementSafe(
        doc,
        'button',
        { type: 'button', class: 'rah-btn rah-action-btn', 'data-rah-bridge-disconnect': '1' },
        ''
      );
      discBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, discBtn, domPrims)) return;
        uiState.connectSeq = (uiState.connectSeq || 0) + 1;
        uiState.connectInFlight = false;
        uiState.manualInFlight = false;
        if (connectBtn) connectBtn.disabled = false;
        if (manualBtn) manualBtn.disabled = false;
        uiState.localErrorCode = null;
        uiState.urlDirty = false;
        const discFn = getOwnFn(controls, 'disconnect');
        if (discFn) _ReflectApply(discFn, controls, []);
        if (typeof onUpdated === 'function') onUpdated();
      });
      actionRow.appendChild(discBtn);
    }
  }

  card.appendChild(errEl);
  container.appendChild(card);

  return {
    render(bridgeStatus, copy = DRAWER_COPY.en) {
      currentCopy = copy || DRAWER_COPY.en;
      const bCopy = (currentCopy && currentCopy.bridge) || DRAWER_COPY.en.bridge;
      const st = bridgeStatus && typeof bridgeStatus === 'object' ? bridgeStatus : _ObjectCreate(null);
      const stConfigured = getOwn(st, 'configured') === true;
      const stConnected = getOwn(st, 'connected') === true;
      const rawBaseUrl = getOwn(st, 'baseUrl');
      const stBaseUrl = typeof rawBaseUrl === 'string' ? rawBaseUrl : '';
      const rawHostVer = getOwn(st, 'hostVersion');
      const stHostVersion = typeof rawHostVer === 'string' ? rawHostVer : '';
      const rawBuildSha8 = getOwn(st, 'buildSha8');
      const stBuildSha8 = typeof rawBuildSha8 === 'string' ? rawBuildSha8 : '';
      const rawLastErr = getOwn(st, 'lastError');
      const stLastError = typeof rawLastErr === 'string' ? rawLastErr : '';
      setTextSafe(headTitleEl, bCopy.title);
      statusEl.setAttribute('class', stConnected ? 'rah-status-ok' : 'rah-meta');
      statusEl.setAttribute('data-rah-bridge-status', stConnected ? 'connected' : 'disconnected');
      setTextSafe(statusEl, stConnected ? bCopy.connected : bCopy.disconnected);

      if (stConnected && stBaseUrl) {
        const infoText = `${stBaseUrl}${stHostVersion ? ` · ${bCopy.hostPrefix} v${stHostVersion}` : ''}${stBuildSha8 ? ` (${stBuildSha8})` : ''}`;
        infoEl.setAttribute('data-rah-bridge-url', stBaseUrl);
        setTextSafe(infoEl, infoText);
      } else {
        if (typeof infoEl.removeAttribute === 'function') infoEl.removeAttribute('data-rah-bridge-url');
        setTextSafe(infoEl, bCopy.hint);
      }

      if (pairLabelEl) setTextSafe(pairLabelEl, bCopy.pairingLabel);
      if (pairInput) pairInput.setAttribute('aria-label', bCopy.pairingAria || 'Native Host Pairing Code');
      if (connectBtn) {
        setTextSafe(connectBtn, bCopy.connect);
        connectBtn.disabled = uiState.connectInFlight;
      }
      if (manualSummaryEl) setTextSafe(manualSummaryEl, bCopy.manualSummary);
      if (urlInput) {
        urlInput.setAttribute('placeholder', bCopy.urlPlaceholder);
        urlInput.setAttribute('aria-label', bCopy.urlAria || 'Native Host Bridge URL');
        const nextBase = stBaseUrl;
        const active = shadowRoot && shadowRoot.activeElement ? shadowRoot.activeElement : null;
        if (active !== urlInput && (!uiState.urlDirty || uiState.lastBaseUrl !== nextBase) && nextBase && !urlInput.value) {
          urlInput.value = nextBase;
          uiState.lastBaseUrl = nextBase;
        }
      }
      if (tokInput) {
        tokInput.setAttribute('placeholder', bCopy.tokenPlaceholder);
        tokInput.setAttribute('aria-label', bCopy.tokenAria || 'Native Host Bridge Token');
      }
      if (manualBtn) {
        setTextSafe(manualBtn, bCopy.connectManual);
        manualBtn.disabled = uiState.manualInFlight;
      }
      if (actionRow) {
        if (stConfigured || stConnected) {
          if (actionRow.parentNode !== card) {
            if (typeof card.insertBefore === 'function') {
              card.insertBefore(actionRow, errEl);
            } else if (typeof card.appendChild === 'function') {
              if (errEl.parentNode === card && typeof card.removeChild === 'function') {
                card.removeChild(errEl);
              }
              card.appendChild(actionRow);
              card.appendChild(errEl);
            }
          }
        } else if (actionRow.parentNode === card && typeof card.removeChild === 'function') {
          card.removeChild(actionRow);
        }
      }
      if (testBtn) {
        setTextSafe(testBtn, bCopy.testConnection);
        testBtn.disabled = uiState.pingInFlight;
      }
      if (discBtn) setTextSafe(discBtn, bCopy.disconnect);

      const displayErr = uiState.localErrorCode || stLastError || '';
      const clearAriaErr = (el) => {
        if (el && typeof el.removeAttribute === 'function') {
          el.removeAttribute('aria-invalid');
          el.removeAttribute('aria-describedby');
        }
      };
      const setAriaErr = (el) => {
        if (el && typeof el.setAttribute === 'function') {
          el.setAttribute('aria-invalid', 'true');
          el.setAttribute('aria-describedby', errId);
        }
      };
      if (displayErr) {
        const errTarget = uiState.lastErrorTarget || (uiState.manualOpen ? 'manual' : 'pairing');
        if (errTarget === 'manual') {
          clearAriaErr(pairInput);
          setAriaErr(urlInput);
          setAriaErr(tokInput);
        } else if (errTarget === 'both') {
          setAriaErr(pairInput);
          setAriaErr(urlInput);
          setAriaErr(tokInput);
        } else {
          setAriaErr(pairInput);
          clearAriaErr(urlInput);
          clearAriaErr(tokInput);
        }
        errEl.removeAttribute('hidden');
        setTextSafe(errEl, formatRemoteUiError(displayErr, currentCopy));
      } else {
        clearAriaErr(pairInput);
        clearAriaErr(urlInput);
        clearAriaErr(tokInput);
        errEl.setAttribute('hidden', 'true');
        setTextSafe(errEl, '');
      }
    },
    resetErrorState() {
      uiState.connectSeq = (uiState.connectSeq || 0) + 1;
      uiState.flagSeqs = _ObjectCreate(null);
      uiState.connectInFlight = false;
      uiState.manualInFlight = false;
      uiState.pingInFlight = false;
      uiState.localErrorCode = null;
      uiState.lastErrorTarget = null;
      if (connectBtn) connectBtn.disabled = false;
      if (manualBtn) manualBtn.disabled = false;
      if (testBtn) testBtn.disabled = false;
    },
  };
}

function createHostDrawerUi(rawOptions = null) {
  const doc = readOwnOpt(rawOptions, 'doc', null);
  const win = readOwnOpt(rawOptions, 'win', null);
  const profile = readOwnOpt(rawOptions, 'profile', null);
  const getState = readOwnOpt(rawOptions, 'getState', null);
  const onSelectSettingsTab = readOwnOpt(rawOptions, 'onSelectSettingsTab', null);
  const onInvokeHostAction = readOwnOpt(rawOptions, 'onInvokeHostAction', null);
  let activeGetState = getState;
  let activeGetHostLocale = readOwnOpt(rawOptions, 'getHostLocale', null);
  let activeOnSetHostLocale = readOwnOpt(rawOptions, 'onSetHostLocale', null);
  let activeRemoteBridgeControls = readOwnOpt(rawOptions, 'remoteBridgeControls', null);
  const onLocaleChanged = readOwnOpt(rawOptions, 'onLocaleChanged', null);
  const netConsent = readOwnOpt(rawOptions, 'netConsent', null);
  const fallbackDockEl = readOwnOpt(rawOptions, 'fallbackDockEl', null);
  const storageNamespace = readOwnOpt(rawOptions, 'storageNamespace', null);
  const shadowMode = readOwnOpt(rawOptions, 'shadowMode', SHADOW_MODES.OPEN);
  const domPrims = captureDomPrimordials(win);
  let drawerDisposed = false;
  const safeTimers = captureSafeTimers(win);
  const recordUiDiag = (kind, err) => {
    reportSafeWarn(`remote-bootstrap:${kind}`, err);
  };
  const profileExtraNoTranslate = readOwnOpt(profile, 'extraNoTranslateAttributes', null);
  const noTranslateAttrs = _ArrayIsArray(profileExtraNoTranslate) ? profileExtraNoTranslate : [];
  const profileDisplayName = readOwnOpt(profile, 'displayName', null) || readOwnOpt(profile, 'id', '');
  const profileStorageNamespace = readOwnOpt(profile, 'storageNamespace', null);
  const profileUiAnchors = readOwnOpt(profile, 'uiAnchors', null);
  const shadowContainer = createShadowContainer(doc, DRAWER_HOST_ID, {
    mode: shadowMode === SHADOW_MODES.CLOSED ? SHADOW_MODES.CLOSED : SHADOW_MODES.OPEN,
    noTranslateAttrs,
    cssText: '',
  });
  const { hostEl, shadowRoot } = shadowContainer;
  const initialShadowChildCount = shadowRoot && shadowRoot.childNodes ? shadowRoot.childNodes.length : 0;
  let domSyncTimer = null;
  let domObserver = null;
  let injectedSettingsNavWrap = null;
  let injectedSettingsNavBtn = null;
  let injectedSettingsNavLabelEl = null;
  let injectedSettingsNavBadgeEl = null;
  let winListenersAttached = false;
  let hostListenerAttached = false;
  let partialRestoreBackgroundInert = null;
  let partialOnKeyDown = null;
  let partialOnPointerMove = null;
  let partialOnPointerUp = null;
  let partialOnPointerCancel = null;
  let partialOnResize = null;
  let partialOnPeerSync = null;
  const teardownDrawerResources = (isFailureRollback) => {
    drawerDisposed = true;
    if (typeof partialRestoreBackgroundInert === 'function') {
      try {
        partialRestoreBackgroundInert();
      } catch (inertErr) {
        recordUiDiag('inert_restore', inertErr);
      }
    }
    if (domSyncTimer) {
      if (typeof safeTimers.clearTimeout === 'function') {
        safeTimers.clearTimeout(domSyncTimer);
      }
      domSyncTimer = null;
    }
    if (domObserver && typeof domObserver.disconnect === 'function') {
      try {
        domObserver.disconnect();
      } catch (discErr) {
        recordUiDiag('observer_disconnect', discErr);
      }
      domObserver = null;
    }
    if (injectedSettingsNavWrap && injectedSettingsNavWrap.parentNode && typeof injectedSettingsNavWrap.parentNode.removeChild === 'function') {
      injectedSettingsNavWrap.parentNode.removeChild(injectedSettingsNavWrap);
    }
    injectedSettingsNavWrap = null;
    injectedSettingsNavBtn = null;
    injectedSettingsNavLabelEl = null;
    injectedSettingsNavBadgeEl = null;
    if (winListenersAttached && win && typeof win.removeEventListener === 'function') {
      if (partialOnKeyDown) win.removeEventListener('keydown', partialOnKeyDown);
      if (partialOnPointerMove) win.removeEventListener('pointermove', partialOnPointerMove);
      if (partialOnPointerUp) win.removeEventListener('pointerup', partialOnPointerUp);
      if (partialOnPointerCancel) win.removeEventListener('pointercancel', partialOnPointerCancel);
      if (partialOnResize) win.removeEventListener('resize', partialOnResize);
      winListenersAttached = false;
    }
    if (hostListenerAttached && partialOnPeerSync && typeof hostEl.removeEventListener === 'function') {
      hostEl.removeEventListener(PEER_DRAWER_EVENTS.SYNC, partialOnPeerSync);
      hostListenerAttached = false;
    }
    if (isFailureRollback && shadowContainer.reused) {
      if (shadowRoot && shadowRoot.childNodes && typeof shadowRoot.removeChild === 'function') {
        while (shadowRoot.childNodes.length > initialShadowChildCount) {
          shadowRoot.removeChild(shadowRoot.childNodes[shadowRoot.childNodes.length - 1]);
        }
      }
    } else if (hostEl && hostEl.parentNode && typeof hostEl.parentNode.removeChild === 'function') {
      hostEl.parentNode.removeChild(hostEl);
    }
  };

  try {
    if (!shadowContainer.reused) {
      clearChildrenSafe(shadowRoot);
      shadowRoot.appendChild(createStyleElementSafe(doc, DRAWER_CSS));
    }

  const prefBase = storageNamespace || profileStorageNamespace || `remote-addon-host:${profile.id}`;
  const dockModeKey = `${prefBase}:dock-mode`;
  const pillBottomKey = `${prefBase}:pill-bottom`;

  const rawComposerSelectors = readOwnOpt(profileUiAnchors, 'active-composer', null);
  const composerSelectors = _ArrayIsArray(rawComposerSelectors) ? rawComposerSelectors : [];

  const savedDockMode = readUiPref(win, dockModeKey);
  let dockMode = savedDockMode === REMOTE_DOCK_MODES.PINNED ? REMOTE_DOCK_MODES.PINNED : REMOTE_DOCK_MODES.DRAWER;
  if (fallbackDockEl) {
    dockMode = applyFallbackDockMode(fallbackDockEl, dockMode, {
      drawerHostEl: hostEl,
      doc,
      bottomPx: detectBottomComposerClearance(doc, win, composerSelectors),
    });
  }

  const backdropEl = createElementSafe(doc, 'div', {
    class: 'rah-backdrop',
    'data-rah-backdrop': '1',
    hidden: 'true',
  });

  const shell = createElementSafe(doc, 'div', {
    class: 'rah-shell',
    'data-open': 'false',
    'data-rah-primary-active': '0',
    'data-rah-primary-total': '0',
    'data-rah-primary-errors': '0',
  });

  const drawer = createElementSafe(doc, 'section', {
    id: 'rah-drawer-panel',
    class: 'rah-drawer',
    role: 'dialog',
    'aria-modal': 'true',
    'aria-label': `${profileDisplayName} ${DRAWER_COPY.en.panelAriaSuffix}`,
    hidden: 'true',
  });

  const sheetHandle = createElementSafe(doc, 'div', {
    class: 'rah-sheet-handle',
    'aria-hidden': 'true',
  });
  drawer.appendChild(sheetHandle);

  const header = createElementSafe(doc, 'div', { class: 'rah-header' });
  const titleWrap = createElementSafe(doc, 'div');
  const titleEl = createElementSafe(doc, 'div', { class: 'rah-title' }, profileDisplayName);
  const metaEl = createElementSafe(doc, 'div', { class: 'rah-meta' }, `profile: ${profile.id}`);
  titleWrap.appendChild(titleEl);
  titleWrap.appendChild(metaEl);

  const headerActions = createElementSafe(doc, 'div', { class: 'rah-header-actions' });
  const langButtons = [];
  let langGroupEl = null;
  if (typeof activeOnSetHostLocale === 'function') {
    langGroupEl = createElementSafe(doc, 'div', {
      class: 'rah-lang-switch',
      role: 'group',
      'aria-label': DRAWER_COPY.en.langSwitchAria,
      'data-rah-lang-switch': '1',
    });
    const langDefs = [
      { code: HOST_LOCALES.KO, label: '한국어' },
      { code: HOST_LOCALES.EN, label: 'EN' },
    ];
    for (let i = 0; i < langDefs.length; i += 1) {
      const def = langDefs[i];
      const lBtn = createElementSafe(
        doc,
        'button',
        {
          type: 'button',
          class: 'rah-lang-btn',
          'data-rah-lang': def.code,
          'aria-pressed': 'false',
        },
        def.label
      );
      lBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, lBtn, domPrims)) return;
        if (typeof activeOnSetHostLocale === 'function') {
          activeOnSetHostLocale(def.code);
        }
        render();
        if (typeof onLocaleChanged === 'function') {
          onLocaleChanged();
        }
      });
      pushOwnSafe(langButtons, { code: def.code, el: lBtn });
      langGroupEl.appendChild(lBtn);
    }
    headerActions.appendChild(langGroupEl);
  }

  const closeBtn = createElementSafe(
    doc,
    'button',
    { type: 'button', class: 'rah-btn', 'data-rah-close': '1', 'aria-label': DRAWER_COPY.en.closePanelAria },
    DRAWER_COPY.en.close
  );
  headerActions.appendChild(closeBtn);
  header.appendChild(titleWrap);
  header.appendChild(headerActions);

  const dockTray = createElementSafe(doc, 'div', {
    class: 'rah-dock-tray',
    'data-rah-dock-tray': '1',
    hidden: 'true',
  });
  const dockBar = createElementSafe(doc, 'div', { class: 'rah-dock-bar' });
  const dockTitleEl = createElementSafe(doc, 'span', { class: 'rah-dock-title' }, DRAWER_COPY.en.dockTitle);
  const dockPinBtn = createElementSafe(
    doc,
    'button',
    {
      type: 'button',
      class: 'rah-btn rah-dock-pin-btn',
      'data-rah-dock-pin-toggle': '1',
    },
    DRAWER_COPY.en.pinToBottom
  );
  dockBar.appendChild(dockTitleEl);
  dockBar.appendChild(dockPinBtn);
  const dockSlotWrap = createElementSafe(doc, 'div', { class: 'rah-dock-slot-wrap' });
  dockSlotWrap.appendChild(createElementSafe(doc, 'slot', { name: 'rah-slot-dock' }));
  dockTray.appendChild(dockBar);
  dockTray.appendChild(dockSlotWrap);

  const tabsRow = createElementSafe(doc, 'div', {
    class: 'rah-tabs',
    role: 'tablist',
    'aria-orientation': 'horizontal',
    'aria-label': `${profileDisplayName} ${DRAWER_COPY.en.panelAriaSuffix}`,
  });
  const bodyEl = createElementSafe(doc, 'div', { class: 'rah-body' });

  const paneDefs = [
    {
      id: DRAWER_TABS.ADDONS,
      label: DRAWER_COPY.en.tabs.addons,
      emptyText: 'No addons packed in this remote bundle. Install modular addon Userscripts or run addon-host --build-remote.',
    },
    { id: DRAWER_TABS.SETTINGS, label: DRAWER_COPY.en.tabs.settings, emptyText: 'No plugin settings tabs registered.' },
    { id: DRAWER_TABS.ERRORS, label: DRAWER_COPY.en.tabs.errors, emptyText: 'No runtime errors recorded.' },
    { id: DRAWER_TABS.BRIDGE, label: DRAWER_COPY.en.tabs.bridge, emptyText: '' },
  ];

  let activeTab = DRAWER_TABS.ADDONS;
  let isOpen = false;

  const tabButtons = new _Map();
  const paneRefs = new _Map();
  const orderedTabIds = [];

  for (let i = 0; i < paneDefs.length; i += 1) {
    const def = paneDefs[i];
    pushOwnSafe(orderedTabIds, def.id);
    const tabElId = `rah-tab-${def.id}`;
    const paneElId = `rah-pane-${def.id}`;
    const btn = createElementSafe(
      doc,
      'button',
      {
        type: 'button',
        id: tabElId,
        class: 'rah-tab',
        role: 'tab',
        'data-rah-tab': def.id,
        'aria-selected': def.id === activeTab ? 'true' : 'false',
        'aria-controls': paneElId,
        tabindex: def.id === activeTab ? '0' : '-1',
      },
      def.label
    );
    btn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, btn, domPrims)) return;
      activeTab = def.id;
      render();
    });
    _MapSet(tabButtons, def.id, btn);
    tabsRow.appendChild(btn);

    const paneAttrs = {
      id: paneElId,
      class: 'rah-pane',
      role: 'tabpanel',
      'aria-labelledby': tabElId,
      'data-rah-pane': def.id,
    };
    if (def.id !== activeTab) paneAttrs.hidden = 'true';
    const paneEl = createElementSafe(doc, 'div', paneAttrs);
    const primaryItems = createElementSafe(doc, 'div', { class: 'rah-primary-items', 'data-rah-primary-items': def.id });
    const peerItems = createElementSafe(doc, 'div', { class: 'rah-peer-items', 'data-rah-peer-items': def.id });
    const emptyEl = createElementSafe(doc, 'div', { class: 'rah-empty' }, def.emptyText);
    paneEl.appendChild(primaryItems);
    paneEl.appendChild(peerItems);
    paneEl.appendChild(emptyEl);
    bodyEl.appendChild(paneEl);
    _MapSet(paneRefs, def.id, { paneEl, primaryItems, peerItems, emptyEl });
  }

  tabsRow.addEventListener('keydown', (ev) => {
    if (drawerDisposed || !isTrustedUiEvent(ev, tabsRow, domPrims) || isImeComposingKeyEvent(ev, domPrims)) return;
    const key = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
    if (key !== 'ArrowRight' && key !== 'ArrowLeft' && key !== 'Home' && key !== 'End') return;
    const evTarget = safeEventTarget(ev, domPrims);
    let curIdx = -1;
    for (let i = 0; i < orderedTabIds.length; i += 1) {
      const tid = orderedTabIds[i];
      if (_MapGet(tabButtons, tid) === evTarget || tid === activeTab) {
        curIdx = i;
        if (_MapGet(tabButtons, tid) === evTarget) break;
      }
    }
    if (curIdx === -1) curIdx = 0;
    let nextIdx = curIdx;
    if (key === 'ArrowRight') nextIdx = (curIdx + 1) % orderedTabIds.length;
    else if (key === 'ArrowLeft') nextIdx = (curIdx - 1 + orderedTabIds.length) % orderedTabIds.length;
    else if (key === 'Home') nextIdx = 0;
    else if (key === 'End') nextIdx = orderedTabIds.length - 1;
    safePreventDefault(ev, domPrims);
    const nextId = orderedTabIds[nextIdx];
    activeTab = nextId;
    render();
    const nextBtn = _MapGet(tabButtons, nextId);
    if (nextBtn && typeof nextBtn.focus === 'function') {
      try {
        nextBtn.focus();
      } catch (focusErr) {
        recordUiDiag('tab_focus', focusErr);
      }
    }
  });

  drawer.appendChild(header);
  drawer.appendChild(dockTray);
  drawer.appendChild(tabsRow);
  drawer.appendChild(bodyEl);

  const pillBtn = createElementSafe(doc, 'button', {
    type: 'button',
    class: 'rah-pill',
    'aria-expanded': 'false',
    'aria-controls': 'rah-drawer-panel',
  });
  const dotEl = createElementSafe(doc, 'span', { class: 'rah-dot', 'data-rah-dot': '1', 'aria-hidden': 'true' });
  const labelEl = createElementSafe(doc, 'span', null, DRAWER_COPY.en.pillLabel);
  const countBadge = createElementSafe(doc, 'span', { class: 'rah-badge', 'data-rah-count-badge': '1' }, '0/0');
  const errBadge = createElementSafe(doc, 'span', { class: 'rah-badge err', 'data-rah-err-badge': '1', hidden: 'true' }, '0 err');
  pillBtn.appendChild(dotEl);
  pillBtn.appendChild(labelEl);
  if (typeof doc.createTextNode === 'function') pillBtn.appendChild(doc.createTextNode(' '));
  pillBtn.appendChild(countBadge);
  if (typeof doc.createTextNode === 'function') pillBtn.appendChild(doc.createTextNode(' '));
  pillBtn.appendChild(errBadge);

  shell.appendChild(drawer);
  shell.appendChild(pillBtn);
  shadowRoot.appendChild(backdropEl);
  shadowRoot.appendChild(shell);

  const rawSettingsUi = readOwnOpt(profile, 'settingsUi', null);
  const settingsUi = rawSettingsUi && typeof rawSettingsUi === 'object' ? rawSettingsUi : null;
  const rawDelegatedIframeSelectors = readOwnOpt(profile, 'delegatedIframeSelectors', null);
  const delegatedIframeSelectors = _ArrayIsArray(rawDelegatedIframeSelectors) ? rawDelegatedIframeSelectors : [];
  const rawConvExcludesRaw = readOwnOpt(profileUiAnchors, 'conversation-view', null);
  const rawConvExcludes = _ArrayIsArray(rawConvExcludesRaw) ? rawConvExcludesRaw : [];
  const conversationExcludeSelectors = _ArrayMap(
    _ArrayFilter(rawConvExcludes, (s) => typeof s === 'string' && _StringTrim(s)),
    (s) => _StringTrim(s)
  );
  const pillVisKey = `${prefBase}:show-floating-pill`;
  const savedPillVisRaw = readUiPref(win, pillVisKey);
  let floatingPillPref =
    savedPillVisRaw === FLOATING_PILL_PREFS.SHOW || savedPillVisRaw === FLOATING_PILL_PREFS.HIDE
      ? savedPillVisRaw
      : null;
  let hasDetectedNativeSettingsHost = false;
  // Removed duplicate inner nav declarations (hoisted above for partial-init cleanup)

  let pillVisRow = null;
  let pillVisTitleEl = null;
  let pillVisBtn = null;
  if (settingsUi) {
    pillVisRow = createElementSafe(doc, 'div', { class: 'rah-pill-vis-row', 'data-rah-pill-vis-row': '1' });
    pillVisTitleEl = createElementSafe(doc, 'span', { class: 'rah-dock-title' }, DRAWER_COPY.en.floatingBtnLabel);
    pillVisBtn = createElementSafe(
      doc,
      'button',
      {
        type: 'button',
        class: 'rah-btn rah-dock-pin-btn',
        'data-rah-pill-vis-toggle': '1',
      },
      DRAWER_COPY.en.showPill
    );
    pillVisRow.appendChild(pillVisTitleEl);
    pillVisRow.appendChild(pillVisBtn);
    const addonsPaneRef = _MapGet(paneRefs, DRAWER_TABS.ADDONS);
    if (addonsPaneRef && typeof addonsPaneRef.paneEl.insertBefore === 'function') {
      addonsPaneRef.paneEl.insertBefore(pillVisRow, addonsPaneRef.primaryItems);
    }
  }

  let customBottomPx = null;
  const savedBottomRaw = readUiPref(win, pillBottomKey);
  if (savedBottomRaw !== null) {
    const parsedBottom = _Number(savedBottomRaw);
    if (_NumberIsFinite(parsedBottom) && parsedBottom >= 16) {
      customBottomPx = parsedBottom;
    }
  }
  let currentBottomPx = customBottomPx !== null ? customBottomPx : detectBottomComposerClearance(doc, win, composerSelectors);

  function applyPillBottom(px) {
    const vh = win && _NumberIsFinite(win.innerHeight) && win.innerHeight > 0 ? win.innerHeight : 768;
    const clamped = _MathMax(16, _MathMin(_MathMax(16, vh - 120), _MathRound(px)));
    currentBottomPx = clamped;
    if (shell.style && typeof shell.style.setProperty === 'function') {
      shell.style.setProperty('--rah-pill-bottom', `${clamped}px`);
    }
    return clamped;
  }

  function syncPinnedDockBottom(baseClearance) {
    if (!fallbackDockEl || dockMode !== REMOTE_DOCK_MODES.PINNED || !fallbackDockEl.style) return;
    const nextBottom = `${_MathMax(12, _MathRound(baseClearance))}px`;
    if (fallbackDockEl.style.bottom !== nextBottom) {
      fallbackDockEl.style.bottom = nextBottom;
    }
  }

  function measurePinnedDockExtraClearance() {
    if (!fallbackDockEl || dockMode !== REMOTE_DOCK_MODES.PINNED || !hasMountedFallbackSlots(fallbackDockEl)) {
      return 0;
    }
    const r = readElementRectSafe(fallbackDockEl);
    return r && r.height > 0 ? _MathCeil(r.height) + 8 : 0;
  }

  function refreshAutoClearance() {
    const baseClearance = detectBottomComposerClearance(doc, win, composerSelectors);
    syncPinnedDockBottom(baseClearance);
    if (customBottomPx !== null) {
      applyPillBottom(customBottomPx);
      return;
    }
    applyPillBottom(baseClearance + measurePinnedDockExtraClearance());
  }

  refreshAutoClearance();

  function syncDockTrayVisibility() {
    if (!fallbackDockEl) {
      dockTray.setAttribute('hidden', 'true');
      return;
    }
    if (hasMountedFallbackSlots(fallbackDockEl)) {
      dockTray.removeAttribute('hidden');
    } else {
      dockTray.setAttribute('hidden', 'true');
    }
  }

  function detectNativeSettingsHost() {
    const entryHostSelector = readOwnOpt(settingsUi, 'entryHostSelector', null);
    if (!settingsUi || !entryHostSelector || !doc || typeof doc.querySelector !== 'function') {
      return false;
    }
    if (querySelectorSafe(doc, entryHostSelector, recordUiDiag)) {
      hasDetectedNativeSettingsHost = true;
      return true;
    }
    return false;
  }

  function isPillHiddenNow() {
    if (floatingPillPref === FLOATING_PILL_PREFS.SHOW) return false;
    if (floatingPillPref === FLOATING_PILL_PREFS.HIDE) return true;
    return hasDetectedNativeSettingsHost || detectNativeSettingsHost();
  }

  function syncPillVisibility() {
    const shouldHide = isPillHiddenNow();
    const currentlyHidden = _Boolean(typeof pillBtn.hasAttribute === 'function' && pillBtn.hasAttribute('hidden'));
    if (shouldHide && !currentlyHidden) {
      pillBtn.setAttribute('hidden', 'true');
    } else if (!shouldHide && currentlyHidden) {
      pillBtn.removeAttribute('hidden');
    }
    return !shouldHide;
  }

  function syncPillToggleButton(activeLoc) {
    if (!pillVisBtn) return;
    const copy = DRAWER_COPY[activeLoc] || DRAWER_COPY.en;
    if (pillVisTitleEl) setTextSafe(pillVisTitleEl, copy.floatingBtnLabel);
    setTextSafe(pillVisBtn, isPillHiddenNow() ? copy.showPill : copy.hidePill);
  }

  function queryFilteredNavItems(root) {
    const navItemSelector = readOwnOpt(settingsUi, 'navItemSelector', null);
    if (!settingsUi || !navItemSelector || !root || typeof root.querySelectorAll !== 'function') {
      return [];
    }
    let raw = [];
    try {
      raw = snapshotArrayLike(root.querySelectorAll(navItemSelector));
    } catch (_selErr) {
      return [];
    }
    const excluded = new _Set();
    const excludeNavItemSelector = readOwnOpt(settingsUi, 'excludeNavItemSelector', null);
    if (excludeNavItemSelector) {
      try {
        const exList = root.querySelectorAll(excludeNavItemSelector) || [];
        for (let i = 0; i < exList.length; i += 1) _SetAdd(excluded, exList[i]);
      } catch (exErr) {
        recordUiDiag('exclude_nav_selector', exErr);
      }
    }
    return _ArrayFilter(raw, (el) => el && !_SetHas(excluded, el));
  }

  function pickSettingsNavTemplate(sidebar) {
    const candidates = queryFilteredNavItems(sidebar);
    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];
    // Prefer a sibling nav item (index 1 is normally unselected when General is open).
    return candidates[1] || candidates[0];
  }

  function extractTemplateParts(templateBtn) {
    if (!templateBtn) return { spanClass: '', chevronSvg: null };
    let spanClass = '';
    const children = templateBtn.children || templateBtn.childNodes || [];
    for (let i = 0; i < children.length; i += 1) {
      const ch = children[i];
      if (!ch || ch.nodeType !== 1) continue;
      if (_StringToUpperCase(_String(ch.tagName || '')) === 'SPAN' && typeof ch.className === 'string' && _StringTrim(ch.className)) {
        spanClass = _StringTrim(ch.className);
        break;
      }
    }
    let chevronSvg = querySelectorSafe(templateBtn, 'svg', recordUiDiag);
    if (!chevronSvg) {
      for (let i = 0; i < children.length; i += 1) {
        const ch = children[i];
        if (ch && ch.nodeType === 1 && _StringToUpperCase(_String(ch.tagName || '')) === 'SVG') {
          chevronSvg = ch;
          break;
        }
      }
    }
    return { spanClass, chevronSvg };
  }

  function syncSettingsNavEntry(activeLoc, activeCount, totalCount) {
    if (!settingsUi || !doc || typeof doc.querySelector !== 'function') return false;
    const dialogSelector = readOwnOpt(settingsUi, 'dialogSelector', null);
    const sidebarSelector = readOwnOpt(settingsUi, 'sidebarSelector', null);
    const navItemSelector = readOwnOpt(settingsUi, 'navItemSelector', null);
    const navLabelDict = readOwnOpt(settingsUi, 'navLabel', null);
    const dialog = dialogSelector ? querySelectorSafe(doc, dialogSelector, recordUiDiag) : null;
    let sidebar =
      dialog && sidebarSelector ? querySelectorSafe(dialog, sidebarSelector, recordUiDiag) : null;
    if (!sidebar && sidebarSelector) {
      sidebar = querySelectorSafe(doc, sidebarSelector, recordUiDiag);
    }
    let directTemplateBtn = null;
    if (!sidebar && navItemSelector) {
      const mobileItems = queryFilteredNavItems(dialog || doc);
      if (mobileItems.length > 0) {
        directTemplateBtn = mobileItems[mobileItems.length - 1];
        sidebar = directTemplateBtn.parentElement || null;
      }
    }
    if (!sidebar) return false;
    hasDetectedNativeSettingsHost = true;

    const existingBtn =
      typeof sidebar.querySelector === 'function' ? sidebar.querySelector('[data-rah-settings-nav="1"]') : null;
    if (!existingBtn) {
      const templateBtn = directTemplateBtn || pickSettingsNavTemplate(sidebar);
      const navClass =
        templateBtn && typeof templateBtn.className === 'string' && _StringTrim(templateBtn.className)
          ? _StringTrim(templateBtn.className)
          : '';
      const { spanClass, chevronSvg } = extractTemplateParts(templateBtn);
      const navBtn = createElementSafe(doc, 'button', {
        type: 'button',
        class: navClass,
        'data-rah-settings-nav': '1',
        'data-addon-host-ignore': 'true',
        'data-addon-host-no-translate': 'true',
        translate: 'no',
      });
      if (navBtn.style) {
        navBtn.style.display = 'flex';
        navBtn.style.alignItems = 'center';
        navBtn.style.justifyContent = 'space-between';
        navBtn.style.gap = '6px';
        if (!navClass) {
          navBtn.style.width = '100%';
          navBtn.style.padding = '6px 8px';
          navBtn.style.borderRadius = '8px';
          navBtn.style.border = 'none';
          navBtn.style.background = 'transparent';
          navBtn.style.color = 'inherit';
          navBtn.style.cursor = 'pointer';
          navBtn.style.textAlign = 'left';
        }
      }
      const labelSpan = createElementSafe(
        doc,
        'span',
        { ...(spanClass ? { class: spanClass } : {}), 'data-rah-settings-nav-label': '1' },
        ''
      );
      const badgeSpan = createElementSafe(doc, 'span', { 'data-rah-settings-nav-badge': '1' }, '');
      if (badgeSpan.style) {
        badgeSpan.style.fontSize = '11px';
        badgeSpan.style.opacity = '0.75';
        badgeSpan.style.padding = '1px 6px';
        badgeSpan.style.borderRadius = '999px';
        badgeSpan.style.background = 'rgba(121, 192, 255, 0.16)';
      }
      navBtn.appendChild(labelSpan);
      navBtn.appendChild(badgeSpan);
      if (chevronSvg) {
        try {
          const chevronClone = cloneSafeSvgIcon(doc, chevronSvg);
          if (chevronClone) navBtn.appendChild(chevronClone);
        } catch (cloneErr) {
          recordUiDiag('chevron_clone', cloneErr);
        }
      }
      navBtn.addEventListener('click', (ev) => {
        if (!isTrustedUiEvent(ev, navBtn, domPrims)) return;
        setOpen(true);
      });

      const templateParent = templateBtn ? templateBtn.parentElement : null;
      let outerInserted = navBtn;
      if (directTemplateBtn && templateParent === sidebar) {
        if (directTemplateBtn.nextSibling && typeof sidebar.insertBefore === 'function') {
          sidebar.insertBefore(navBtn, directTemplateBtn.nextSibling);
        } else if (typeof sidebar.appendChild === 'function') {
          sidebar.appendChild(navBtn);
        }
      } else {
        const listContainer =
          templateParent &&
          templateParent !== sidebar &&
          templateParent.parentElement &&
          typeof templateParent.parentElement.appendChild === 'function'
            ? templateParent.parentElement
            : sidebar;
        let nodeToAppend = navBtn;
        if (listContainer !== sidebar && templateParent && typeof templateParent.className === 'string' && _StringTrim(templateParent.className)) {
          const wrapDiv = createElementSafe(doc, 'div', {
            class: _StringTrim(templateParent.className),
            'data-rah-settings-nav-wrap': '1',
            'data-addon-host-ignore': 'true',
            'data-addon-host-no-translate': 'true',
            translate: 'no',
          });
          wrapDiv.appendChild(navBtn);
          nodeToAppend = wrapDiv;
        }
        if (typeof listContainer.appendChild === 'function') {
          listContainer.appendChild(nodeToAppend);
        }
        outerInserted = nodeToAppend;
      }
      injectedSettingsNavWrap = outerInserted;
      injectedSettingsNavBtn = navBtn;
      injectedSettingsNavLabelEl = labelSpan;
      injectedSettingsNavBadgeEl = badgeSpan;
    } else if (!injectedSettingsNavLabelEl && typeof existingBtn.querySelector === 'function') {
      injectedSettingsNavBtn = existingBtn;
      injectedSettingsNavLabelEl = existingBtn.querySelector('[data-rah-settings-nav-label="1"]');
      injectedSettingsNavBadgeEl = existingBtn.querySelector('[data-rah-settings-nav-badge="1"]');
    }

    const localizedNavLabel =
      (navLabelDict && typeof navLabelDict === 'object' && (readOwnOpt(navLabelDict, activeLoc, null) || readOwnOpt(navLabelDict, 'en', null))) || 'Addon Manager';
    if (injectedSettingsNavLabelEl) setTextSafe(injectedSettingsNavLabelEl, localizedNavLabel);
    if (injectedSettingsNavBadgeEl) setTextSafe(injectedSettingsNavBadgeEl, `${activeCount}/${totalCount}`);
    return true;
  }

  function syncDelegatedVisibility() {
    if (delegatedIframeSelectors.length === 0) return false;
    const delegated = hasDelegatedWorkspaceIframe(doc, delegatedIframeSelectors);
    if (delegated && isOpen) {
      setOpen(false);
    }
    hostEl.hidden = delegated;
    if (hostEl.style) {
      hostEl.style.display = delegated ? 'none' : '';
    }
    if (fallbackDockEl) {
      fallbackDockEl.hidden = delegated;
      if (fallbackDockEl.style) {
        fallbackDockEl.style.display = delegated ? 'none' : '';
      }
    }
    return delegated;
  }

  let prevFocusBeforeOpen = null;
  const savedBgInertState = new _Map();
  const SKIP_INERT_TAGS = freezeNullDict({
    SCRIPT: true,
    STYLE: true,
    TEMPLATE: true,
    NOSCRIPT: true,
    LINK: true,
    META: true,
  });

  function applyBackgroundInert() {
    if (!doc || !doc.body || !doc.body.children || _MapSize(savedBgInertState) > 0) return;
    const children = doc.body.children;
    for (let i = 0; i < children.length; i += 1) {
      const el = children[i];
      if (!el || el === hostEl || (typeof el.contains === 'function' && el.contains(hostEl))) continue;
      const tag = _StringToUpperCase(_String(el.tagName || ''));
      if (_ObjectHasOwn(SKIP_INERT_TAGS, tag)) continue;
      _MapSet(savedBgInertState, el, {
        hadInertAttr: _Boolean(typeof el.hasAttribute === 'function' && el.hasAttribute('inert')),
        inertAttr: typeof el.getAttribute === 'function' ? el.getAttribute('inert') : null,
        inertProp: el.inert,
        hadAriaHidden: _Boolean(typeof el.hasAttribute === 'function' && el.hasAttribute('aria-hidden')),
        ariaHidden: typeof el.getAttribute === 'function' ? el.getAttribute('aria-hidden') : null,
      });
      try {
        el.inert = true;
      } catch (_inertErr) {
        recordUiDiag('bg_inert_prop', _inertErr);
      }
      if (typeof el.setAttribute === 'function') {
        el.setAttribute('inert', '');
        el.setAttribute('aria-hidden', 'true');
      }
    }
  }

  function restoreBackgroundInert() {
    if (_MapSize(savedBgInertState) === 0) return;
    const entries = [];
    _MapForEach(savedBgInertState, (prev, el) => {
      pushOwnSafe(entries, { el, prev });
    });
    for (let i = 0; i < entries.length; i += 1) {
      const { el, prev } = entries[i];
      _MapDelete(savedBgInertState, el);
      try {
        el.inert = prev.inertProp;
      } catch (_inertErr) {
        recordUiDiag('bg_inert_restore', _inertErr);
      }
      if (prev.hadInertAttr) {
        if (typeof el.setAttribute === 'function') el.setAttribute('inert', prev.inertAttr !== null ? prev.inertAttr : '');
      } else if (typeof el.removeAttribute === 'function') {
        el.removeAttribute('inert');
      }
      if (prev.hadAriaHidden) {
        if (typeof el.setAttribute === 'function') el.setAttribute('aria-hidden', prev.ariaHidden !== null ? prev.ariaHidden : '');
      } else if (typeof el.removeAttribute === 'function') {
        el.removeAttribute('aria-hidden');
      }
    }
  }

  function isValidRestoreFocusTarget(el) {
    if (!el || el === closeBtn || el.isConnected === false || typeof el.focus !== 'function') return false;
    const tag = el.tagName ? _StringToUpperCase(_String(el.tagName)) : '';
    if (el === (doc && doc.body) || el === (doc && doc.documentElement) || tag === 'BODY' || tag === 'HTML') {
      const ti = typeof el.getAttribute === 'function' ? el.getAttribute('tabindex') : null;
      if (!ti || ti === '-1') return false;
    }
    if (el === pillBtn && typeof pillBtn.hasAttribute === 'function' && pillBtn.hasAttribute('hidden')) return false;
    if (el.disabled === true || el.hidden === true || el.inert === true) return false;
    if (typeof el.hasAttribute === 'function' && (el.hasAttribute('disabled') || el.hasAttribute('hidden') || el.hasAttribute('inert'))) {
      return false;
    }
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      } catch (closestErr) {
        recordUiDiag('restore_focus_closest', closestErr);
      }
    }
    return isSubtreeVisibleToBoundary(el, doc);
  }

  function restoreCloseFocus(savedOverride = undefined) {
    const saved = savedOverride !== undefined ? savedOverride : prevFocusBeforeOpen;
    prevFocusBeforeOpen = null;
    if (isValidRestoreFocusTarget(saved)) {
      try {
        saved.focus();
        if (!domPrims.hasNativeDom) return;
        const activeAfter = (shadowRoot && shadowRoot.activeElement) || (doc && doc.activeElement) || null;
        if (activeAfter === saved) return;
      } catch (focusErr) {
        recordUiDiag('restore_focus', focusErr);
      }
    }
    if (typeof pillBtn.hasAttribute === 'function' && !pillBtn.hasAttribute('hidden') && typeof pillBtn.focus === 'function') {
      pillBtn.focus();
      return;
    }
    if (injectedSettingsNavBtn && injectedSettingsNavBtn.isConnected !== false && typeof injectedSettingsNavBtn.focus === 'function') {
      injectedSettingsNavBtn.focus();
    }
  }

  function setOpen(nextOpen) {
    if (drawerDisposed) return;
    const wasOpen = isOpen;
    isOpen = _Boolean(nextOpen);
    shell.setAttribute('data-open', isOpen ? 'true' : 'false');
    pillBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    if (isOpen) {
      if (!wasOpen) {
        prevFocusBeforeOpen = (shadowRoot && shadowRoot.activeElement) || (doc && doc.activeElement) || null;
        applyBackgroundInert();
      }
      backdropEl.removeAttribute('hidden');
      drawer.removeAttribute('hidden');
      render();
      if (!wasOpen && typeof closeBtn.focus === 'function') {
        try {
          closeBtn.focus();
        } catch (focusErr) {
          recordUiDiag('close_focus', focusErr);
        }
      }
    } else {
      prevFocusBeforeOpen = null;
      backdropEl.setAttribute('hidden', 'true');
      drawer.setAttribute('hidden', 'true');
      restoreBackgroundInert();
      refreshAutoClearance();
    }
  }

  function closeWithFocusRestore() {
    const saved = prevFocusBeforeOpen;
    setOpen(false);
    restoreCloseFocus(saved);
  }

  let dragState = null;
  let suppressNextPillClick = false;

  const onPillPointerDown = (ev) => {
    if (!isTrustedUiEvent(ev, pillBtn, domPrims) || !_NumberIsFinite(ev.clientY)) return;
    dragState = {
      startY: ev.clientY,
      startBottom: currentBottomPx,
      moved: false,
    };
    if (typeof pillBtn.setPointerCapture === 'function' && _NumberIsFinite(ev.pointerId)) {
      try {
        pillBtn.setPointerCapture(ev.pointerId);
      } catch (capErr) {
        recordUiDiag('pointer_capture', capErr);
      }
    }
  };
  const onPointerMove = (ev) => {
    if (!dragState || !isTrustedUiEvent(ev, win, domPrims) || !_NumberIsFinite(ev.clientY)) return;
    const dy = dragState.startY - ev.clientY;
    if (!dragState.moved && _MathAbs(dy) > 8) {
      dragState.moved = true;
    }
    if (dragState.moved) {
      applyPillBottom(dragState.startBottom + dy);
    }
  };
  const onPointerUp = (ev) => {
    if (!dragState || !isTrustedUiEvent(ev, win, domPrims)) return;
    if (dragState.moved) {
      customBottomPx = currentBottomPx;
      writeUiPref(win, pillBottomKey, customBottomPx);
      suppressNextPillClick = true;
    }
    dragState = null;
  };
  const onPointerCancel = (ev) => {
    if (!dragState || !isTrustedUiEvent(ev, win, domPrims)) return;
    if (dragState.moved) {
      applyPillBottom(dragState.startBottom);
    }
    dragState = null;
  };

  pillBtn.addEventListener('pointerdown', onPillPointerDown);
  pillBtn.addEventListener('click', (ev) => {
    if (!isTrustedUiEvent(ev, pillBtn, domPrims)) return;
    if (suppressNextPillClick) {
      suppressNextPillClick = false;
      return;
    }
    setOpen(!isOpen);
  });
  backdropEl.addEventListener('click', (ev) => {
    if (!isTrustedUiEvent(ev, backdropEl, domPrims)) return;
    closeWithFocusRestore();
  });
  closeBtn.addEventListener('click', (ev) => {
    if (!isTrustedUiEvent(ev, closeBtn, domPrims)) return;
    closeWithFocusRestore();
  });
  if (pillVisBtn) {
    pillVisBtn.addEventListener('click', (ev) => {
      if (!isTrustedUiEvent(ev, pillVisBtn, domPrims)) return;
      const currentlyHidden = isPillHiddenNow();
      floatingPillPref = currentlyHidden ? FLOATING_PILL_PREFS.SHOW : FLOATING_PILL_PREFS.HIDE;
      writeUiPref(win, pillVisKey, floatingPillPref);
      render();
    });
  }
  dockPinBtn.addEventListener('click', (ev) => {
    if (!isTrustedUiEvent(ev, dockPinBtn, domPrims) || !fallbackDockEl) return;
    dockMode = applyFallbackDockMode(fallbackDockEl, dockMode === REMOTE_DOCK_MODES.DRAWER ? REMOTE_DOCK_MODES.PINNED : REMOTE_DOCK_MODES.DRAWER, {
      drawerHostEl: hostEl,
      doc,
      bottomPx: detectBottomComposerClearance(doc, win, composerSelectors),
    });
    writeUiPref(win, dockModeKey, dockMode);
    render();
    refreshAutoClearance();
  });

  const DRAWER_FOCUSABLE_SELECTOR =
    'button:not(:disabled):not([disabled]):not([hidden]), input:not(:disabled):not([disabled]):not([hidden]), select:not(:disabled):not([disabled]):not([hidden]), textarea:not(:disabled):not([disabled]):not([hidden]), summary, a[href], [tabindex]:not([tabindex="-1"])';

  function isFirstLegendDirectChild(fieldsetEl, childEl) {
    if (!fieldsetEl || !childEl) return false;
    const tag = childEl.tagName ? _StringToUpperCase(_String(childEl.tagName)) : '';
    if (tag !== 'LEGEND') return false;
    const children = fieldsetEl.children || fieldsetEl.childNodes;
    if (!children || typeof children.length !== 'number') return true;
    for (let i = 0; i < children.length; i += 1) {
      const c = children[i];
      if (!c) continue;
      const cTag = c.tagName ? _StringToUpperCase(_String(c.tagName)) : '';
      if (cTag === 'LEGEND') return c === childEl;
    }
    return false;
  }

  function isInsideDisabledFieldset(node, boundary) {
    let prev = node;
    let cur = node && (node.parentElement || node.parentNode);
    let hops = 0;
    while (cur && cur !== boundary && hops < 64) {
      const curTag = cur.tagName ? _StringToUpperCase(_String(cur.tagName)) : '';
      if (curTag === 'FIELDSET') {
        const isDisabled = cur.disabled === true || (typeof cur.hasAttribute === 'function' && cur.hasAttribute('disabled'));
        if (isDisabled && !isFirstLegendDirectChild(cur, prev)) return true;
      }
      prev = cur;
      cur = cur.parentElement || cur.parentNode;
      hops += 1;
    }
    return false;
  }

  function isValidNonNegativeTabIndexAttr(el) {
    if (!el || typeof el.hasAttribute !== 'function' || !el.hasAttribute('tabindex')) return true;
    const raw = typeof el.getAttribute === 'function' ? el.getAttribute('tabindex') : null;
    if (typeof raw !== 'string' || !regexTestSafe(INTEGER_TABINDEX_RE, raw)) return false;
    return _Number(raw) >= 0;
  }

  function isFirstSummaryDirectChildOfDetails(el) {
    if (!el) return false;
    const parent = el.parentElement || el.parentNode;
    const pTag = parent && parent.tagName ? _StringToUpperCase(_String(parent.tagName)) : '';
    if (pTag !== 'DETAILS') return false;
    const children = parent.children || parent.childNodes;
    if (!children || typeof children.length !== 'number') return false;
    for (let i = 0; i < children.length; i += 1) {
      const c = children[i];
      if (!c) continue;
      const cTag = c.tagName ? _StringToUpperCase(_String(c.tagName)) : '';
      if (cTag === 'SUMMARY') return c === el;
    }
    return false;
  }

  function matchesFocusableCandidate(el) {
    if (!el || (el.nodeType !== undefined && el.nodeType !== 1)) return false;
    const tag = el.tagName ? _StringToUpperCase(_String(el.tagName)) : '';
    const hasTabIndexAttr = typeof el.hasAttribute === 'function' && el.hasAttribute('tabindex');
    if (hasTabIndexAttr && !isValidNonNegativeTabIndexAttr(el)) return false;
    if (tag === 'SUMMARY' && !hasTabIndexAttr && !isFirstSummaryDirectChildOfDetails(el)) return false;
    if (typeof el.matches === 'function') {
      try {
        return _Boolean(el.matches(DRAWER_FOCUSABLE_SELECTOR));
      } catch (matchErr) {
        recordUiDiag('focus_matches', matchErr);
      }
    }
    const isFormCtrl = _ObjectHasOwn(FORM_CONTROL_TAGS, tag);
    const hasDisabled = isFormCtrl && (el.disabled === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')));
    const hasHidden = el.hidden === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('hidden'));
    if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return !hasDisabled && !hasHidden;
    if (tag === 'SUMMARY') return isFirstSummaryDirectChildOfDetails(el);
    if (tag === 'A' && typeof el.hasAttribute === 'function' && el.hasAttribute('href')) return true;
    if (hasTabIndexAttr) return isValidNonNegativeTabIndexAttr(el);
    return false;
  }

  function isSubtreeVisibleToBoundary(node, boundary) {
    let cur = node;
    let prev = null;
    let hops = 0;
    while (cur && cur !== boundary && hops < 64) {
      if (cur.hidden === true || cur.inert === true) return false;
      if (typeof cur.hasAttribute === 'function' && (cur.hasAttribute('hidden') || cur.hasAttribute('inert'))) return false;
      if (typeof cur.getAttribute === 'function' && cur.getAttribute('aria-hidden') === 'true') return false;
      const curTag = cur.tagName ? _StringToUpperCase(_String(cur.tagName)) : '';
      if (curTag === 'DETAILS' && prev) {
        const isOpenDetails = cur.open === true || (typeof cur.hasAttribute === 'function' && cur.hasAttribute('open'));
        const prevTag = prev.tagName ? _StringToUpperCase(_String(prev.tagName)) : '';
        if (!isOpenDetails && prevTag !== 'SUMMARY') return false;
      }
      if (
        cur.style &&
        (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')
      ) {
        return false;
      }
      prev = cur;
      cur = cur.parentElement || cur.parentNode;
      hops += 1;
    }
    return true;
  }

  function isDrawerFocusableVisible(el, boundary) {
    if (!el) return false;
    const tag = el.tagName ? _StringToUpperCase(_String(el.tagName)) : '';
    const isFormCtrl = _ObjectHasOwn(FORM_CONTROL_TAGS, tag);
    if (isFormCtrl && (el.disabled === true || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')))) {
      return false;
    }
    if (typeof el.matches === 'function') {
      try {
        if (el.matches(':disabled')) return false;
      } catch (disMatchErr) {
        recordUiDiag('focus_disabled_match', disMatchErr);
      }
    }
    if (isInsideDisabledFieldset(el, boundary)) return false;
    const hasTabIndexAttr = typeof el.hasAttribute === 'function' && el.hasAttribute('tabindex');
    if (hasTabIndexAttr && !isValidNonNegativeTabIndexAttr(el)) return false;
    if (tag === 'SUMMARY' && !hasTabIndexAttr && !isFirstSummaryDirectChildOfDetails(el)) return false;
    if (typeof el.closest === 'function') {
      try {
        if (el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
      } catch (closestErr) {
        recordUiDiag('focus_closest', closestErr);
      }
    }
    if (!isSubtreeVisibleToBoundary(el, boundary)) return false;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
      } catch (styleErr) {
        recordUiDiag('focus_computed_style', styleErr);
      }
    }
    if (typeof el.getClientRects === 'function') {
      try {
        const rects = el.getClientRects();
        if (rects && rects.length === 0) return false;
      } catch (rectErr) {
        recordUiDiag('focus_client_rects', rectErr);
      }
    }
    return true;
  }

  function getSlottedDockElements(slotEl) {
    if (typeof slotEl.assignedElements === 'function') {
      try {
        const assigned = slotEl.assignedElements({ flatten: true });
        if (assigned && assigned.length > 0) return snapshotArrayLike(assigned);
      } catch (slotErr) {
        recordUiDiag('slot_assigned_elements', slotErr);
      }
    }
    const slotName = typeof slotEl.getAttribute === 'function' ? slotEl.getAttribute('name') : null;
    if (
      slotName === 'rah-slot-dock' &&
      dockMode === REMOTE_DOCK_MODES.DRAWER &&
      fallbackDockEl &&
      fallbackDockEl.parentNode === hostEl &&
      (typeof fallbackDockEl.getAttribute !== 'function' || fallbackDockEl.getAttribute('slot') === 'rah-slot-dock')
    ) {
      return [fallbackDockEl];
    }
    return [];
  }

  function isSingleElementSelfVisible(el) {
    if (!el) return false;
    if (el.hidden === true || el.inert === true) return false;
    if (typeof el.hasAttribute === 'function' && (el.hasAttribute('hidden') || el.hasAttribute('inert'))) return false;
    if (typeof el.getAttribute === 'function' && el.getAttribute('aria-hidden') === 'true') return false;
    if (el.style && (el.style.display === 'none' || el.style.visibility === 'hidden' || el.style.visibility === 'collapse')) return false;
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const cs = win.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse')) return false;
      } catch (styleErr) {
        recordUiDiag('focus_computed_style', styleErr);
      }
    }
    return true;
  }

  function resolveDeepActiveElement(rootDoc, rootSr) {
    let active = (rootSr && rootSr.activeElement) || (rootDoc && rootDoc.activeElement) || null;
    for (let d = 0; active && d < 16; d += 1) {
      const innerSr = active.shadowRoot || null;
      if (innerSr && innerSr.activeElement && innerSr.activeElement !== active) {
        active = innerSr.activeElement;
      } else {
        break;
      }
    }
    return active;
  }

  function collectDrawerFocusablesInOrder(container, boundary, out, seen, allowSlots, depth = 0) {
    if (!container || depth > 32) return;
    const kids = container.children ? snapshotArrayLike(container.children) : [];
    const containerTag = container.tagName ? _StringToUpperCase(_String(container.tagName)) : '';
    const isClosedDetailsContainer =
      containerTag === 'DETAILS' &&
      !(container.open === true || (typeof container.hasAttribute === 'function' && container.hasAttribute('open')));
    let sawClosedDetailsSummary = false;
    for (let i = 0; i < kids.length; i += 1) {
      const child = kids[i];
      if (!child) continue;
      const tag = child.tagName ? _StringToUpperCase(_String(child.tagName)) : '';
      if (isClosedDetailsContainer) {
        if (tag !== 'SUMMARY' || sawClosedDetailsSummary) continue;
        sawClosedDetailsSummary = true;
      }
      if (allowSlots && tag === 'SLOT') {
        if (!isSingleElementSelfVisible(child) || !isSubtreeVisibleToBoundary(child, boundary)) continue;
        const assigned = getSlottedDockElements(child);
        for (let s = 0; s < assigned.length; s += 1) {
          const slottedRoot = assigned[s];
          if (!slottedRoot || !isSingleElementSelfVisible(slottedRoot)) continue;
          if (!_SetHas(seen, slottedRoot) && matchesFocusableCandidate(slottedRoot) && isDrawerFocusableVisible(slottedRoot, slottedRoot)) {
            _SetAdd(seen, slottedRoot);
            pushOwnSafe(out, slottedRoot);
          }
          if (slottedRoot.shadowRoot) {
            collectDrawerFocusablesInOrder(slottedRoot.shadowRoot, slottedRoot.shadowRoot, out, seen, true, depth + 1);
          } else {
            collectDrawerFocusablesInOrder(slottedRoot, slottedRoot, out, seen, false, depth + 1);
          }
        }
        continue;
      }
      if (!isSingleElementSelfVisible(child)) continue;
      if (!_SetHas(seen, child) && matchesFocusableCandidate(child) && isDrawerFocusableVisible(child, boundary)) {
        _SetAdd(seen, child);
        pushOwnSafe(out, child);
      }
      if (child.shadowRoot) {
        collectDrawerFocusablesInOrder(child.shadowRoot, child.shadowRoot, out, seen, true, depth + 1);
      } else {
        collectDrawerFocusablesInOrder(child, boundary, out, seen, allowSlots, depth + 1);
      }
    }
  }

  let isDrawerComposing = false;
  let drawerCompositionEndAt = 0;
  if (drawer && typeof drawer.addEventListener === 'function') {
    drawer.addEventListener(
      'compositionstart',
      () => {
        isDrawerComposing = true;
      },
      true
    );
    drawer.addEventListener(
      'compositionend',
      () => {
        isDrawerComposing = false;
        drawerCompositionEndAt = _DateNow();
      },
      true
    );
  }

  const onKeyDown = (ev) => {
    if (drawerDisposed || !isOpen || !isTrustedUiEvent(ev, win, domPrims)) return;
    const evKey = readEventPropSafe(ev, 'key', domPrims.keyKeyGet);
    if (evKey === 'Escape') {
      if (isDrawerComposing || isImeComposingKeyEvent(ev, domPrims) || _DateNow() - drawerCompositionEndAt < 50) {
        return;
      }
      safePreventDefault(ev, domPrims);
      closeWithFocusRestore();
      return;
    }
    const ctrlKey = readEventModifierSafe(ev, 'ctrlKey', domPrims.keyCtrlKeyGet);
    const altKey = readEventModifierSafe(ev, 'altKey', domPrims.keyAltKeyGet);
    const metaKey = readEventModifierSafe(ev, 'metaKey', domPrims.keyMetaKeyGet);
    if (evKey === 'Tab' && !ctrlKey && !altKey && !metaKey) {
      const focusables = [];
      const seenFocusables = new _Set();
      if (drawer.children) {
        collectDrawerFocusablesInOrder(drawer, drawer, focusables, seenFocusables, true, 0);
      } else if (typeof drawer.querySelectorAll === 'function') {
        const rawFocusables = snapshotArrayLike(drawer.querySelectorAll(DRAWER_FOCUSABLE_SELECTOR));
        for (let i = 0; i < rawFocusables.length; i += 1) {
          const el = rawFocusables[i];
          if (el && !_SetHas(seenFocusables, el) && isDrawerFocusableVisible(el, drawer)) {
            _SetAdd(seenFocusables, el);
            pushOwnSafe(focusables, el);
          }
        }
      }
      if (focusables.length === 0) return;
      const active = resolveDeepActiveElement(doc, shadowRoot);
      let activeIdx = -1;
      for (let i = 0; i < focusables.length; i += 1) {
        if (focusables[i] === active) {
          activeIdx = i;
          break;
        }
      }
      safePreventDefault(ev, domPrims);
      const shiftKey = readEventModifierSafe(ev, 'shiftKey', domPrims.keyShiftKeyGet);
      const len = focusables.length;
      const step = shiftKey ? -1 : 1;
      const startIdx =
        activeIdx === -1
          ? shiftKey
            ? len - 1
            : 0
          : (activeIdx + step + len) % len;
      for (let attempt = 0; attempt < len; attempt += 1) {
        const idx = (startIdx + attempt * step + len) % len;
        const cand = focusables[idx];
        if (!cand || typeof cand.focus !== 'function') continue;
        cand.focus();
        if (!domPrims.hasNativeDom) break;
        const afterActive = resolveDeepActiveElement(doc, shadowRoot);
        if (afterActive === cand) break;
      }
    }
  };
  const onResize = () => {
    if (drawerDisposed) return;
    if (isOpen) applyPillBottom(currentBottomPx);
    else refreshAutoClearance();
  };
  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onKeyDown);
    win.addEventListener('pointermove', onPointerMove);
    win.addEventListener('pointerup', onPointerUp);
    win.addEventListener('pointercancel', onPointerCancel);
    win.addEventListener('resize', onResize);
    partialOnKeyDown = onKeyDown;
    partialOnPointerMove = onPointerMove;
    partialOnPointerUp = onPointerUp;
    partialOnPointerCancel = onPointerCancel;
    partialOnResize = onResize;
    winListenersAttached = true;
  }

  // Never ingest unauthenticated Light-DOM peer payloads, answer spoofable DOM probe echoes,
  // or accept cross-world open/close signals from page-observable DOM events.
  const onPeerSync = () => {
    if (drawerDisposed) return;
    syncDockTrayVisibility();
    syncDrawerShellSummary(shadowRoot);
    if (!isOpen) refreshAutoClearance();
  };
  if (typeof hostEl.addEventListener === 'function') {
    hostEl.addEventListener(PEER_DRAWER_EVENTS.SYNC, onPeerSync);
    partialOnPeerSync = onPeerSync;
    hostListenerAttached = true;
  }
  partialRestoreBackgroundInert = restoreBackgroundInert;

  const PRESERVED_INPUT_ATTRS = [
    'data-rah-net-input',
    'data-rah-bridge-pairing-input',
    'data-rah-bridge-url-input',
    'data-rah-bridge-token-input',
  ];

  function captureDrawerInputSnapshot() {
    const drafts = new _Map();
    let focused = null;
    const active = shadowRoot && shadowRoot.activeElement ? shadowRoot.activeElement : null;
    if (typeof drawer.querySelectorAll === 'function') {
      const inputs = drawer.querySelectorAll('input');
      for (let i = 0; i < inputs.length; i += 1) {
        const inp = inputs[i];
        if (!inp || typeof inp.getAttribute !== 'function') continue;
        for (let a = 0; a < PRESERVED_INPUT_ATTRS.length; a += 1) {
          const attrName = PRESERVED_INPUT_ATTRS[a];
          const attrVal = inp.getAttribute(attrName);
          if (attrVal !== null && attrVal !== undefined) {
            const key = `${attrName}=${attrVal}`;
            if (typeof inp.value === 'string' && inp.value.length > 0) {
              _MapSet(drafts, key, inp.value);
            }
            if (inp === active) {
              focused = {
                attrName,
                attrVal,
                value: typeof inp.value === 'string' ? inp.value : '',
                selectionStart: typeof inp.selectionStart === 'number' ? inp.selectionStart : null,
                selectionEnd: typeof inp.selectionEnd === 'number' ? inp.selectionEnd : null,
              };
            }
            break;
          }
        }
      }
    }
    return { drafts, focused };
  }

  function restoreDrawerInputSnapshot(snap) {
    if (!snap || typeof drawer.querySelectorAll !== 'function') return;
    if (_MapSize(snap.drafts) === 0 && !snap.focused) return;
    const activeNow = shadowRoot && shadowRoot.activeElement ? shadowRoot.activeElement : null;
    const inputs = drawer.querySelectorAll('input');
    for (let i = 0; i < inputs.length; i += 1) {
      const inp = inputs[i];
      if (!inp || typeof inp.getAttribute !== 'function') continue;
      for (let a = 0; a < PRESERVED_INPUT_ATTRS.length; a += 1) {
        const attrName = PRESERVED_INPUT_ATTRS[a];
        const attrVal = inp.getAttribute(attrName);
        if (attrVal === null || attrVal === undefined) continue;
        const key = `${attrName}=${attrVal}`;
        const savedVal = _MapGet(snap.drafts, key);
        if (typeof savedVal === 'string' && !inp.value) {
          inp.value = savedVal;
        }
        if (snap.focused && snap.focused.attrName === attrName && snap.focused.attrVal === attrVal) {
          if (inp === activeNow) {
            break;
          }
          inp.value = snap.focused.value;
          if (typeof inp.focus === 'function') {
            try {
              inp.focus();
            } catch (focusErr) {
              recordUiDiag('input_focus', focusErr);
            }
          }
          if (
            snap.focused.selectionStart !== null &&
            snap.focused.selectionEnd !== null &&
            typeof inp.setSelectionRange === 'function'
          ) {
            try {
              inp.setSelectionRange(snap.focused.selectionStart, snap.focused.selectionEnd);
            } catch (selErr) {
              recordUiDiag('selection_range', selErr);
            }
          }
        }
        break;
      }
    }
  }

  const bridgeControlsProxy = getOwnFn(activeRemoteBridgeControls, 'connect')
    ? {
        connect: (input) => {
          const fn = getOwnFn(activeRemoteBridgeControls, 'connect');
          return fn
            ? _ReflectApply(fn, activeRemoteBridgeControls, [input])
            : makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
        },
        ...(getOwnFn(activeRemoteBridgeControls, 'disconnect')
          ? {
              disconnect: () => {
                const fn = getOwnFn(activeRemoteBridgeControls, 'disconnect');
                return fn
                  ? _ReflectApply(fn, activeRemoteBridgeControls, [])
                  : { ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' };
              },
            }
          : {}),
        ...(getOwnFn(activeRemoteBridgeControls, 'ping')
          ? {
              ping: () => {
                const fn = getOwnFn(activeRemoteBridgeControls, 'ping');
                return fn
                  ? _ReflectApply(fn, activeRemoteBridgeControls, [])
                  : makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
              },
            }
          : {}),
      }
    : activeRemoteBridgeControls;

  const addonsPaneInit = _MapGet(paneRefs, DRAWER_TABS.ADDONS);
  const bridgePaneInit = _MapGet(paneRefs, DRAWER_TABS.BRIDGE);
  const addonsListCtrl = addonsPaneInit
    ? createAddonCardListController(doc, addonsPaneInit.primaryItems, onInvokeHostAction, render, netConsent, domPrims)
    : null;
  const bridgePaneCtrl = bridgePaneInit
    ? createHostBridgePaneController(doc, bridgePaneInit.primaryItems, shadowRoot, bridgeControlsProxy, render, domPrims)
    : null;
  let primaryDetached = false;
  let promotedToPeer = false;

  function computeCombinedAddonTotals(primaryActive, primaryTotal) {
    const acc = { activeCount: primaryActive, totalCount: primaryTotal, errorCount: 0 };
    const addonsPeerHost = findFirstInSubtree(
      shadowRoot,
      (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-peer-items') === DRAWER_TABS.ADDONS
    );
    collectPeerSummaryFromContainer(addonsPeerHost, acc);
    return acc;
  }

  function render() {
    if (drawerDisposed) return;
    const inputSnap = captureDrawerInputSnapshot();
    const state =
      primaryDetached && !promotedToPeer
        ? { addons: [], settingsTabs: [], hostActions: [], errors: [], remoteBridge: _ObjectCreate(null) }
        : activeGetState();
    const primaryAddons = primaryDetached ? [] : state.addons;
    const activeCount = countAddonsByStatus(primaryAddons, REMOTE_ADDON_STATUSES.ACTIVE);
    const failedCount = countAddonsByStatus(primaryAddons, REMOTE_ADDON_STATUSES.FAILED);
    const primaryErrors = primaryDetached ? [] : _ArrayIsArray(state.errors) ? state.errors : [];
    const errorCount = _MathMax(primaryErrors.length, failedCount);

    shell.setAttribute('data-rah-primary-active', _String(activeCount));
    shell.setAttribute('data-rah-primary-total', _String(primaryAddons.length));
    shell.setAttribute('data-rah-primary-errors', _String(errorCount));

    const activeLoc = normalizeHostLocale(typeof activeGetHostLocale === 'function' ? activeGetHostLocale() : HOST_LOCALES.EN);
    const copy = DRAWER_COPY[activeLoc] || DRAWER_COPY.en;

    drawer.setAttribute('aria-label', `${profileDisplayName} ${copy.panelAriaSuffix || 'Control Panel'}`);
    tabsRow.setAttribute('aria-label', `${profileDisplayName} ${copy.panelAriaSuffix || 'Control Panel'}`);
    if (langGroupEl) langGroupEl.setAttribute('aria-label', copy.langSwitchAria || 'Host language');
    closeBtn.setAttribute('aria-label', copy.closePanelAria || 'Close remote addon host panel');
    setTextSafe(labelEl, copy.pillLabel);
    setTextSafe(metaEl, `${copy.profilePrefix || 'profile'}: ${profile.id}`);
    setTextSafe(closeBtn, copy.close);
    setTextSafe(dockTitleEl, copy.dockTitle);
    setTextSafe(dockPinBtn, dockMode === REMOTE_DOCK_MODES.PINNED ? copy.dockInDrawer : copy.pinToBottom);
    syncPillToggleButton(activeLoc);

    for (let i = 0; i < langButtons.length; i += 1) {
      langButtons[i].el.setAttribute('aria-pressed', langButtons[i].code === activeLoc ? 'true' : 'false');
    }

    _MapForEach(tabButtons, (btn, id) => {
      setTextSafe(btn, _ObjectHasOwn(copy.tabs, id) ? copy.tabs[id] : id);
      btn.setAttribute('aria-selected', id === activeTab ? 'true' : 'false');
      btn.setAttribute('tabindex', id === activeTab ? '0' : '-1');
      const ref = _MapGet(paneRefs, id);
      if (ref) {
        if (ref.emptyEl && copy.empty && _ObjectHasOwn(copy.empty, id) && copy.empty[id]) {
          setTextSafe(ref.emptyEl, copy.empty[id]);
        }
        if (id === activeTab) {
          ref.paneEl.removeAttribute('hidden');
        } else {
          ref.paneEl.setAttribute('hidden', 'true');
        }
      }
    });

    syncDockTrayVisibility();

    const settingsPane = _MapGet(paneRefs, DRAWER_TABS.SETTINGS);
    const errorsPane = _MapGet(paneRefs, DRAWER_TABS.ERRORS);
    const bridgePane = _MapGet(paneRefs, DRAWER_TABS.BRIDGE);

    if (!primaryDetached) {
      if (addonsListCtrl) {
        addonsListCtrl.render(primaryAddons, _ArrayIsArray(state.hostActions) ? state.hostActions : [], { copy });
      }
      renderSettingsTabCardList(
        doc,
        settingsPane.primaryItems,
        _ArrayIsArray(state.settingsTabs) ? state.settingsTabs : [],
        onSelectSettingsTab,
        () => setOpen(false),
        render,
        copy,
        domPrims
      );
      renderErrorCardList(doc, errorsPane.primaryItems, primaryErrors);
    }
    if (bridgePane && bridgePaneCtrl) {
      bridgePaneCtrl.render(state.remoteBridge, copy);
      if (bridgePane.emptyEl) bridgePane.emptyEl.setAttribute('hidden', 'true');
    }
    restoreDrawerInputSnapshot(inputSnap);
    const summaryTotals = syncDrawerShellSummary(shadowRoot);
    const combinedActive =
      summaryTotals && typeof summaryTotals.active === 'number' ? summaryTotals.active : activeCount;
    const combinedTotal =
      summaryTotals && typeof summaryTotals.total === 'number' ? summaryTotals.total : primaryAddons.length;
    syncSettingsNavEntry(activeLoc, combinedActive, combinedTotal);
    syncPillVisibility();
    syncDelegatedVisibility();
    if (!isOpen) refreshAutoClearance();
  }

  function scheduleDomChromeSync() {
    if (drawerDisposed || domSyncTimer || typeof safeTimers.setTimeout !== 'function') return;
    domSyncTimer = safeTimers.setTimeout(() => {
      domSyncTimer = null;
      if (drawerDisposed) return;
      const delegated = syncDelegatedVisibility();
      if (!delegated && (!primaryDetached || promotedToPeer)) {
        const st = activeGetState();
        const primaryAddons = primaryDetached ? [] : st.addons;
        const activeLoc = normalizeHostLocale(typeof activeGetHostLocale === 'function' ? activeGetHostLocale() : HOST_LOCALES.EN);
        const activeCount = countAddonsByStatus(primaryAddons, REMOTE_ADDON_STATUSES.ACTIVE);
        const combinedTotals = computeCombinedAddonTotals(activeCount, primaryAddons.length);
        syncSettingsNavEntry(activeLoc, combinedTotals.activeCount, combinedTotals.totalCount);
        syncPillVisibility();
        syncPillToggleButton(activeLoc);
      }
    }, 80);
  }

  function matchConvSelectorFallback(el, sel) {
    const lb = _StringIndexOf(sel, '[');
    const rb = lb >= 0 ? _StringIndexOf(sel, ']', lb + 1) : -1;
    if (lb < 0 || rb < 0) return _StringToLowerCase(_String(el.tagName || '')) === _StringToLowerCase(sel);
    const eq = _StringIndexOf(sel, '=', lb + 1);
    const isSuffix = eq > lb + 1 && sel[eq - 1] === '$';
    let attrEnd = rb;
    if (isSuffix) {
      attrEnd = eq - 1;
    } else if (eq > 0) {
      attrEnd = eq;
    }
    const attr = _StringTrim(_StringSlice(sel, lb + 1, attrEnd));
    const val = typeof el.getAttribute === 'function' ? el.getAttribute(attr) : null;
    if (val === null || val === undefined) return false;
    if (eq < 0) return true;
    let raw = _StringTrim(_StringSlice(sel, eq + 1, rb));
    if (raw.length >= 2 && raw[0] === '"' && raw[raw.length - 1] === '"') raw = _StringSlice(raw, 1, -1);
    return isSuffix ? _StringEndsWith(_String(val), raw) : val === raw;
  }

  function isInsideConversationExclude(node) {
    if (!node || conversationExcludeSelectors.length === 0) return false;
    let cur = node.nodeType === 1 ? node : node.parentElement || node.parentNode;
    for (let hops = 0; cur && cur.nodeType === 1 && hops < 128; hops += 1) {
      for (let si = 0; si < conversationExcludeSelectors.length; si += 1) {
        const sel = conversationExcludeSelectors[si];
        if (typeof cur.matches === 'function') {
          try {
            if (cur.matches(sel)) return true;
          } catch (matchErr) {
            recordUiDiag('conv_matches', matchErr);
          }
        } else if (matchConvSelectorFallback(cur, sel)) {
          return true;
        }
      }
      cur = cur.parentElement || cur.parentNode;
    }
    return false;
  }

  function isHostChromeMutation(mutations) {
    if (!_ArrayIsArray(mutations) || mutations.length === 0) return false;
    for (let i = 0; i < mutations.length; i += 1) {
      const m = mutations[i];
      const t = m && m.target;
      const inOwn =
        t &&
        (t === hostEl ||
          t === fallbackDockEl ||
          t === injectedSettingsNavWrap ||
          (typeof hostEl.contains === 'function' && hostEl.contains(t)) ||
          (fallbackDockEl && typeof fallbackDockEl.contains === 'function' && fallbackDockEl.contains(t)) ||
          (injectedSettingsNavWrap && typeof injectedSettingsNavWrap.contains === 'function' && injectedSettingsNavWrap.contains(t)));
      if (!inOwn && !isInsideConversationExclude(t)) return false;
    }
    return true;
  }

  const MutationObsCtor = resolveMutationObserver(win);
  if ((settingsUi || delegatedIframeSelectors.length > 0) && typeof MutationObsCtor === 'function' && (doc.body || doc.documentElement)) {
    try {
      domObserver = new MutationObsCtor((mutations) => {
        if (!isHostChromeMutation(mutations)) {
          scheduleDomChromeSync();
        }
      });
      domObserver.observe(doc.body || doc.documentElement, { childList: true, subtree: true });
    } catch (_obsErr) {
      domObserver = null;
    }
  }

  render();

  return _ObjectFreeze({
    hostEl,
    shadowRoot,
    setOpen,
    openTab(tabId) {
      if (drawerDisposed) return;
      if (_MapHas(tabButtons, tabId)) {
        activeTab = tabId;
      }
      setOpen(true);
    },
    render,
    syncExternalChrome() {
      if (drawerDisposed) return;
      const activeLoc = normalizeHostLocale(typeof activeGetHostLocale === 'function' ? activeGetHostLocale() : HOST_LOCALES.EN);
      const summary = syncDrawerShellSummary(shadowRoot);
      const total = summary && typeof summary.total === 'number' ? summary.total : 0;
      const active = summary && typeof summary.active === 'number' ? summary.active : 0;
      if (typeof syncSettingsNavEntry === 'function') syncSettingsNavEntry(activeLoc, active, total);
      syncPillVisibility();
    },
    detachPrimary() {
      if (drawerDisposed || primaryDetached) return;
      primaryDetached = true;
      if (addonsListCtrl) addonsListCtrl.clear();
      const settingsPane = _MapGet(paneRefs, DRAWER_TABS.SETTINGS);
      const errorsPane = _MapGet(paneRefs, DRAWER_TABS.ERRORS);
      if (settingsPane) clearChildrenSafe(settingsPane.primaryItems);
      if (errorsPane) clearChildrenSafe(errorsPane.primaryItems);
      render();
    },
    promotePeer(peerCallbacks) {
      if (drawerDisposed || !peerCallbacks || typeof peerCallbacks !== 'object') return;
      promotedToPeer = true;
      const peerGetState = getOwnFn(peerCallbacks, 'getState');
      const peerGetLocale = getOwnFn(peerCallbacks, 'getHostLocale');
      const peerSetLocale = getOwnFn(peerCallbacks, 'onSetHostLocale');
      const peerControls = getOwn(peerCallbacks, 'remoteBridgeControls');
      if (peerGetState) activeGetState = peerGetState;
      if (peerGetLocale) activeGetHostLocale = peerGetLocale;
      if (peerSetLocale) activeOnSetHostLocale = peerSetLocale;
      if (peerControls && typeof peerControls === 'object') {
        activeRemoteBridgeControls = peerControls;
      }
      if (bridgePaneCtrl && typeof bridgePaneCtrl.resetErrorState === 'function') {
        bridgePaneCtrl.resetErrorState();
      }
      render();
    },
    dispose() {
      teardownDrawerResources(false);
    },
  });
  } catch (initErr) {
    teardownDrawerResources(true);
    throw initErr;
  }
}

function attachPeerDrawerContributor(rawOptions = null) {
  const doc = readOwnOpt(rawOptions, 'doc', null);
  const win = readOwnOpt(rawOptions, 'win', null);
  const hostEl = readOwnOpt(rawOptions, 'hostEl', null);
  const shadowRoot = readOwnOpt(rawOptions, 'shadowRoot', null);
  const primaryDrawerUi = readOwnOpt(rawOptions, 'primaryDrawerUi', null);
  const sandboxId = readOwnOpt(rawOptions, 'sandboxId', '');
  const getState = readOwnOpt(rawOptions, 'getState', null);
  const onSelectSettingsTab = readOwnOpt(rawOptions, 'onSelectSettingsTab', null);
  const onInvokeHostAction = readOwnOpt(rawOptions, 'onInvokeHostAction', null);
  const getHostLocale = readOwnOpt(rawOptions, 'getHostLocale', null);
  const netConsent = readOwnOpt(rawOptions, 'netConsent', null);
  const domPrims = captureDomPrimordials(win);

  const effectiveHost = hostEl || (shadowRoot && shadowRoot.host) || null;
  let addonsPeerHost = null;
  let settingsPeerHost = null;
  let errorsPeerHost = null;
  if (shadowRoot) {
    addonsPeerHost = findFirstInSubtree(
      shadowRoot,
      (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-peer-items') === DRAWER_TABS.ADDONS
    );
    settingsPeerHost = findFirstInSubtree(
      shadowRoot,
      (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-peer-items') === DRAWER_TABS.SETTINGS
    );
    errorsPeerHost = findFirstInSubtree(
      shadowRoot,
      (n) => typeof n.getAttribute === 'function' && n.getAttribute('data-rah-peer-items') === DRAWER_TABS.ERRORS
    );
  }
  // Fail closed: never attach to an unauthenticated Light-DOM hostEl or broadcast peer state/invoke over page-observable DOM events.
  if (!addonsPeerHost || !settingsPeerHost || !errorsPeerHost) return null;

  let peerDisposed = false;

  const addonsGroup = createElementSafe(doc, 'div', {
    class: 'rah-peer-group',
    'data-rah-peer-sandbox': sandboxId,
    'data-rah-active': '0',
    'data-rah-total': '0',
    'data-rah-errors': '0',
  });
  const settingsGroup = createElementSafe(doc, 'div', {
    class: 'rah-peer-group',
    'data-rah-peer-sandbox': sandboxId,
  });
  const errorsGroup = createElementSafe(doc, 'div', {
    class: 'rah-peer-group',
    'data-rah-peer-sandbox': sandboxId,
  });

  addonsPeerHost.appendChild(addonsGroup);
  settingsPeerHost.appendChild(settingsGroup);
  errorsPeerHost.appendChild(errorsGroup);
  const peerAddonsCtrl = createAddonCardListController(doc, addonsGroup, onInvokeHostAction, render, netConsent, domPrims);

  function closeSharedDrawer() {
    if (peerDisposed) return;
    if (primaryDrawerUi && typeof primaryDrawerUi.setOpen === 'function') {
      primaryDrawerUi.setOpen(false);
    } else if (shadowRoot) {
      const panel = findFirstInSubtree(
        shadowRoot,
        (n) => typeof n.getAttribute === 'function' && n.getAttribute('id') === 'rah-drawer-panel'
      );
      const pill = findFirstInSubtree(shadowRoot, (n) => hasClassSafe(n, 'rah-pill'));
      if (panel) panel.setAttribute('hidden', 'true');
      if (pill) pill.setAttribute('aria-expanded', 'false');
    }
  }

  function render() {
    if (peerDisposed) return;
    const state = getState();
    const activeCount = countAddonsByStatus(state.addons, REMOTE_ADDON_STATUSES.ACTIVE);
    const failedCount = countAddonsByStatus(state.addons, REMOTE_ADDON_STATUSES.FAILED);
    const errorCount = _MathMax(state.errors.length, failedCount);
    addonsGroup.setAttribute('data-rah-active', _String(activeCount));
    addonsGroup.setAttribute('data-rah-total', _String(state.addons.length));
    addonsGroup.setAttribute('data-rah-errors', _String(errorCount));

    const activeLoc = normalizeHostLocale(typeof getHostLocale === 'function' ? getHostLocale() : HOST_LOCALES.EN);
    const copy = DRAWER_COPY[activeLoc] || DRAWER_COPY.en;

    peerAddonsCtrl.render(state.addons, _ArrayIsArray(state.hostActions) ? state.hostActions : [], { copy });
    renderSettingsTabCardList(
      doc,
      settingsGroup,
      _ArrayIsArray(state.settingsTabs) ? state.settingsTabs : [],
      onSelectSettingsTab,
      closeSharedDrawer,
      render,
      copy,
      domPrims
    );
    renderErrorCardList(doc, errorsGroup, _ArrayIsArray(state.errors) ? state.errors : []);
    if (primaryDrawerUi && typeof primaryDrawerUi.syncExternalChrome === 'function') {
      primaryDrawerUi.syncExternalChrome();
    } else {
      syncDrawerShellSummary(shadowRoot);
    }
  }

  render();

  return _ObjectFreeze({
    hostEl: effectiveHost,
    shadowRoot,
    openTab(tabId) {
      if (peerDisposed) return;
      if (primaryDrawerUi && typeof primaryDrawerUi.openTab === 'function') {
        primaryDrawerUi.openTab(tabId);
        return;
      }
      if (shadowRoot) {
        const panel = findFirstInSubtree(
          shadowRoot,
          (n) => typeof n.getAttribute === 'function' && n.getAttribute('id') === 'rah-drawer-panel'
        );
        const pill = findFirstInSubtree(shadowRoot, (n) => hasClassSafe(n, 'rah-pill'));
        if (panel) panel.removeAttribute('hidden');
        if (pill) pill.setAttribute('aria-expanded', 'true');
      }
    },
    setOpen(nextOpen) {
      if (peerDisposed) return;
      const openFlag = _Boolean(nextOpen);
      if (primaryDrawerUi && typeof primaryDrawerUi.setOpen === 'function') {
        primaryDrawerUi.setOpen(openFlag);
      } else if (shadowRoot) {
        const panel = findFirstInSubtree(
          shadowRoot,
          (n) => typeof n.getAttribute === 'function' && n.getAttribute('id') === 'rah-drawer-panel'
        );
        const pill = findFirstInSubtree(shadowRoot, (n) => hasClassSafe(n, 'rah-pill'));
        if (panel) {
          if (openFlag) panel.removeAttribute('hidden');
          else panel.setAttribute('hidden', 'true');
        }
        if (pill) pill.setAttribute('aria-expanded', openFlag ? 'true' : 'false');
      }
    },
    render,
    dispose() {
      if (peerDisposed) return;
      peerDisposed = true;
      const groups = [addonsGroup, settingsGroup, errorsGroup];
      for (let i = 0; i < groups.length; i += 1) {
        const g = groups[i];
        if (g && g.parentNode && typeof g.parentNode.removeChild === 'function') {
          g.parentNode.removeChild(g);
        }
      }
      if (primaryDrawerUi && typeof primaryDrawerUi.syncExternalChrome === 'function') {
        primaryDrawerUi.syncExternalChrome();
      } else {
        syncDrawerShellSummary(shadowRoot);
      }
    },
  });
}

function hydrateInitialRemoteTransport(transport) {
  const hydrateFn = getOwnFn(transport, 'hydrate');
  const getStatusFn = getOwnFn(transport, 'getStatus');
  const pingFn = getOwnFn(transport, 'ping');
  if (!hydrateFn) return makeResolvedPromise(transport);
  return invokePromiseSafe(
    () => _ReflectApply(hydrateFn, transport, []),
    () => {
      const initialBridgeStatus = getStatusFn ? _ReflectApply(getStatusFn, transport, []) : null;
      if (initialBridgeStatus && getOwn(initialBridgeStatus, 'configured') === true && pingFn) {
        return invokePromiseSafe(() => _ReflectApply(pingFn, transport, []), () => transport, () => transport);
      }
      return transport;
    },
    () => transport
  );
}

function mountAddonsSequentially(addons, mountFn) {
  let idx = 0;
  function step() {
    if (idx >= addons.length) return makeResolvedPromise(undefined);
    const current = addons[idx];
    idx += 1;
    return safeResolveAndThen(mountFn(current), step);
  }
  return safeResolveAndThen(makeResolvedPromise(undefined), step);
}

/**
 * Handles boot remote web host within remote bootstrap.
 *
 * @param {{ doc?: unknown, win?: unknown, profile?: unknown, kernel?: unknown | null, packedAddons?: unknown[], docGenId?: number, storage?: unknown | null, remoteTransport?: unknown | null, capturedGm?: unknown | null, configScopeSnapshots?: unknown | null, allowedOrigins?: unknown | null, allowLoopbackHttp?: boolean, mountDrawer?: boolean, drawerShadowMode?: string, mountFallbackDock?: boolean } | null} [rawOptions=null]
 * @returns {Promise<Record<string, unknown>>}
 */
function bootRemoteWebHost(rawOptions = null) {
  const defaultDoc = typeof globalThis !== 'undefined' ? globalThis.document : null;
  const defaultWin = typeof globalThis !== 'undefined' ? globalThis.window || globalThis : null;
  const doc = readOwnOpt(rawOptions, 'doc', defaultDoc);
  const win = readOwnOpt(rawOptions, 'win', defaultWin);
  const profile = readOwnOpt(rawOptions, 'profile', null);
  const kernel = readOwnOpt(rawOptions, 'kernel', null);
  const packedAddons = readOwnOpt(rawOptions, 'packedAddons', []);
  const docGenId = readOwnOpt(rawOptions, 'docGenId', 1);
  const storage = readOwnOpt(rawOptions, 'storage', null);
  const remoteTransport = readOwnOpt(rawOptions, 'remoteTransport', null);
  const capturedGm = readOwnOpt(rawOptions, 'capturedGm', null);
  const configScopeSnapshots = readOwnOpt(rawOptions, 'configScopeSnapshots', null);
  const allowedOrigins = readOwnOpt(rawOptions, 'allowedOrigins', null);
  const allowLoopbackHttp = readOwnOpt(rawOptions, 'allowLoopbackHttp', false);
  const mountDrawer = readOwnOpt(rawOptions, 'mountDrawer', true);
  const drawerShadowMode = readOwnOpt(rawOptions, 'drawerShadowMode', SHADOW_MODES.CLOSED);
  const mountFallbackDock = readOwnOpt(rawOptions, 'mountFallbackDock', true);

  if (!profile || typeof profile !== 'object' || typeof readOwnOpt(profile, 'id', null) !== 'string' || !_StringTrim(profile.id)) {
    return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_HOST_PROFILE' });
  }
  if (!doc || !win) {
    return makeResolvedPromise({ ok: false, reason: 'ERR_DOM_UNAVAILABLE' });
  }

  let currentHref = '';
  if (win.location && typeof win.location.href === 'string') {
    currentHref = win.location.href;
  } else if (win.location && typeof win.location.origin === 'string') {
    currentHref = win.location.origin;
  }

  const profileAllowedOrigins = readOwnOpt(profile, 'allowedOrigins', []);
  const effectiveAllowedOrigins = _ArrayIsArray(allowedOrigins) ? allowedOrigins : profileAllowedOrigins || [];
  let verifiedOrigin;
  try {
    verifiedOrigin = assertAllowedOrigin(currentHref, {
      allowedOrigins: effectiveAllowedOrigins,
      excludedProtocols: readOwnOpt(profile, 'excludedUrlProtocols', undefined),
      allowLoopbackHttp,
    });
  } catch (err) {
    return makeResolvedPromise({
      ok: false,
      reason: readOwnErrorCode(err) || 'ERR_ORIGIN_NOT_ALLOWED',
      error: safeFormatErrorMessage(err),
    });
  }

  const activeKernel = kernel || (typeof globalThis !== 'undefined' ? getOwn(globalThis, '__addonHostKernel') : null);
  const kernelBootFn = getOwnFn(activeKernel, 'boot');
  if (!activeKernel || !kernelBootFn) {
    return makeResolvedPromise({ ok: false, reason: 'ERR_RENDERER_KERNEL_UNAVAILABLE' });
  }

  const registryHost = resolveRegistryHost(win);
  const existingController = getActiveControllerForProfile(registryHost, profile.id);
  if (existingController && !existingController.disposed) {
    // Block duplicate boot re-entry while an active controller exists and never re-expose the privileged controller handle.
    return makeResolvedPromise({ ok: true, alreadyBooted: true, controller: null });
  }
  const existingInflight = getInflightBootForProfile(registryHost, profile.id);
  if (existingInflight) {
    return safeResolveAndThen(existingInflight, (res) =>
      res && res.ok === true
        ? shadowThenableOnResolvedValue({ ok: true, alreadyBooted: true, controller: null })
        : res
    );
  }

  const profileDelegatedIframeSelectors = readOwnOpt(profile, 'delegatedIframeSelectors', null);
  const delegatedIframeSelectors = _ArrayIsArray(profileDelegatedIframeSelectors)
    ? profileDelegatedIframeSelectors
    : [];
  if (hasDelegatedWorkspaceIframe(doc, delegatedIframeSelectors)) {
    return makeResolvedPromise(
      shadowThenableOnResolvedValue({
        ok: true,
        alreadyBooted: false,
        delegatedToIframe: true,
        controller: null,
      })
    );
  }

  const queuedRegistered = getRegisteredAddons(win);
  const candidateAddons = [];
  if (_ArrayIsArray(packedAddons)) {
    for (let i = 0; i < packedAddons.length; i += 1) {
      if (_ObjectHasOwn(packedAddons, i)) pushOwnSafe(candidateAddons, packedAddons[i]);
    }
  }
  for (let i = 0; i < queuedRegistered.length; i += 1) {
    pushOwnSafe(candidateAddons, queuedRegistered[i]);
  }

  const docEl = doc.documentElement || null;
  // Never trust unverified DOM attributes or page-echoable DOM event handshakes.
  // Peer coexist strictly requires a host-verified WeakMap Document registry record.
  const verifiedDocReg = getDocumentHostRecord(doc, profile.id);
  const isSameWorldPeer = _Boolean(verifiedDocReg && verifiedDocReg.active === true);
  const isPeerCoexist = isSameWorldPeer;

  let initialAddons = candidateAddons;
  if (isPeerCoexist) {
    const alreadyMounted = isSameWorldPeer ? verifiedDocReg.mountedPlugins : null;
    const seenNew = new _Set();
    initialAddons = [];
    for (let i = 0; i < candidateAddons.length; i += 1) {
      const cand = candidateAddons[i];
      const candMeta = cand && typeof cand === 'object' ? getOwn(cand, 'pluginMeta') : null;
      const candPid = candMeta && typeof candMeta === 'object' ? getOwn(candMeta, 'pluginId') : null;
      const pid = typeof candPid === 'string' ? _StringTrim(candPid) : '';
      if (!pid || (alreadyMounted && _SetHas(alreadyMounted, pid)) || _SetHas(seenNew, pid)) continue;
      _SetAdd(seenNew, pid);
      pushOwnSafe(initialAddons, cand);
    }
    if (initialAddons.length === 0) {
      return makeResolvedPromise({ ok: true, alreadyBooted: true, peerCoexist: true, crossWorld: false, controller: null });
    }
  }

  const ttGuard = createScopedTrustedTypesGuard(win, {
    policyName: readOwnOpt(profile, 'trustedTypesPolicyName', null) || 'remote-web-addon-host',
    allowedOrigin: verifiedOrigin,
    allowLoopbackHttp,
  });

  const existingKernelState = _WeakMapGet(KERNEL_BOOT_STATE, activeKernel);
  let hostToken;
  try {
    hostToken = existingKernelState ? existingKernelState.hostToken : generateHostToken(win);
  } catch (err) {
    return makeRejectedPromise(err);
  }
  const storageNamespace = readOwnOpt(profile, 'storageNamespace', null) || `remote-addon-host:${profile.id}`;

  const transportPromise = remoteTransport
    ? makeResolvedPromise(remoteTransport)
    : hydrateInitialRemoteTransport(
        createRemoteHostTransport({
          win,
          storage,
          storageNamespace,
          capturedGm,
        })
      );

  const bootWorkPromise = safeResolveAndThen(transportPromise, (activeRemoteTransport) => {
    const addonStates = [];
    let drawerUi = null;
    let disposed = false;

    const bridge = createRemoteHostBridge({
      doc,
      win,
      docGenId,
      profileId: profile.id,
      storageNamespace,
      storage,
      remoteTransport: activeRemoteTransport,
      capturedGm,
      forbiddenNetHosts: (() => {
        const raw = readOwnOpt(profile, 'forbiddenNetHosts', null);
        return _ArrayIsArray(raw) ? raw : [];
      })(),
      configScopeSnapshots,
      onSettingsSaved(pluginId, snapshot) {
        if (disposed) return;
        const pushFn = getOwnFn(activeKernel, 'pushPluginSettings');
        if (pushFn) _ReflectApply(pushFn, activeKernel, [pluginId, snapshot, hostToken]);
        if (drawerUi) drawerUi.render();
      },
      onError() {
        if (disposed) return;
        if (drawerUi) drawerUi.render();
      },
    });

    const kernelState = existingKernelState || {
      hostToken,
      currentBridge: null,
      bridgeByPluginId: new _Map(),
      bridges: new _Set(),
      docGenId,
      profileId: profile.id,
    };
    const prevBridge = kernelState.currentBridge;
    const prevDocGenId = kernelState.docGenId;
    const prevProfileId = kernelState.profileId;
    if (!kernelState.bridgeByPluginId) kernelState.bridgeByPluginId = new _Map();
    if (!kernelState.bridges) kernelState.bridges = new _Set();
    _SetAdd(kernelState.bridges, bridge);
    if (!kernelState.currentBridge) {
      kernelState.currentBridge = bridge;
      kernelState.docGenId = docGenId;
      kernelState.profileId = profile.id;
    }

    const profileExtraNoTranslate = readOwnOpt(profile, 'extraNoTranslateAttributes', null);
    const rawExtraNoTranslate = _ArrayIsArray(profileExtraNoTranslate) ? copyOwnArray(profileExtraNoTranslate) : [];
    const safeExtraNoTranslateAttributes = _ArrayFilter(
      _ArrayMap(rawExtraNoTranslate, (attr) => (typeof attr === 'string' ? _StringTrim(attr) : '')),
      (attr) => isSafeExtraAttrName(attr)
    );

    const profileUiAnchors = readOwnOpt(profile, 'uiAnchors', null);
    const profileUiSurfaces = readOwnOpt(profile, 'uiSurfaces', null);
    const profileUiGridMerges = readOwnOpt(profile, 'uiGridMerges', null);
    const profileUiSectionTargets = readOwnOpt(profile, 'uiSectionTargets', null);
    let bootRes;
    try {
      bootRes = _ReflectApply(kernelBootFn, activeKernel, [{
        docGenId,
        hostToken,
        hostProfileId: profile.id,
        surface: HOST_SURFACES.REMOTE_WEB,
        hostBridge: existingKernelState ? undefined : createSwappableBridgePort(kernelState),
        uiAnchors: profileUiAnchors || {},
        uiSurfaces: profileUiSurfaces || {},
        uiGridMerges: _ArrayIsArray(profileUiGridMerges) ? profileUiGridMerges : [],
        uiSectionTargets: profileUiSectionTargets || {},
        extraNoTranslateAttributes: safeExtraNoTranslateAttributes,
      }]);
    } catch (bootErr) {
      _SetDelete(kernelState.bridges, bridge);
      if (kernelState.currentBridge === bridge) {
        kernelState.currentBridge = prevBridge;
        kernelState.docGenId = prevDocGenId;
        kernelState.profileId = prevProfileId;
      }
      bridge.dispose();
      throw bootErr;
    }
    if (!bootRes || getOwn(bootRes, 'ok') !== true) {
      _SetDelete(kernelState.bridges, bridge);
      if (kernelState.currentBridge === bridge) {
        kernelState.currentBridge = prevBridge;
        kernelState.docGenId = prevDocGenId;
        kernelState.profileId = prevProfileId;
      }
      bridge.dispose();
      return { ok: false, reason: getOwn(bootRes, 'reason') || 'ERR_KERNEL_BOOT_FAILED' };
    }
    if (!existingKernelState) {
      _WeakMapSet(KERNEL_BOOT_STATE, activeKernel, kernelState);
    }

    const activeDocReg = isSameWorldPeer
      ? verifiedDocReg
      : {
          active: true,
          crossWorld: false,
          profileId: profile.id,
          drawerHostEl: null,
          drawerShadowRoot: null,
          drawerUi: null,
          fallbackDockEl: null,
          ownsFallbackDock: false,
          owners: new _Set(),
          pendingPeers: new _Set(),
          primaryDisposed: false,
          peerEntries: [],
          promotedPeer: null,
          mountedPlugins: new _Set(),
        };
    if (!activeDocReg.owners) activeDocReg.owners = new _Set();
    if (!activeDocReg.pendingPeers) activeDocReg.pendingPeers = new _Set();
    if (!activeDocReg.peerEntries) activeDocReg.peerEntries = [];
    const pendingPeerToken = isPeerCoexist ? {} : null;
    if (pendingPeerToken) _SetAdd(activeDocReg.pendingPeers, pendingPeerToken);
    if (!kernelState.bridgeDialogOpeners) kernelState.bridgeDialogOpeners = [];
    const registerBridgeDialogOpener = (ownerToken, openFn) => {
      const setOpenerFn = getOwnFn(activeKernel, 'setHostBridgeDialogOpener');
      if (!setOpenerFn) return;
      const list = kernelState.bridgeDialogOpeners;
      let found = false;
      for (let i = 0; i < list.length; i += 1) {
        if (list[i] && list[i].ownerToken === ownerToken) {
          list[i].openFn = openFn;
          found = true;
          break;
        }
      }
      if (!found) {
        pushOwnSafe(list, { ownerToken, openFn });
      }
      if (!kernelState.bridgeDialogDispatcherInstalled) {
        kernelState.bridgeDialogDispatcherInstalled = true;
        _ReflectApply(setOpenerFn, activeKernel, [
          () => {
            const liveDocReg = getDocumentHostRecord(doc, profile.id);
            const promoted = liveDocReg ? liveDocReg.promotedPeer : null;
            if (promoted && promoted.controller && !promoted.controller.disposed && promoted.drawerUi && typeof promoted.drawerUi.openTab === 'function') {
              promoted.drawerUi.openTab(DRAWER_TABS.BRIDGE);
              return true;
            }
            const entries = kernelState.bridgeDialogOpeners;
            for (let i = 0; i < entries.length; i += 1) {
              const item = entries[i];
              if (item && typeof item.openFn === 'function' && item.openFn() === true) {
                return true;
              }
            }
            return false;
          },
          hostToken,
        ]);
      }
    };
    const removeBridgeDialogOpener = (ownerToken) => {
      if (!kernelState.bridgeDialogOpeners) return;
      const next = [];
      for (let i = 0; i < kernelState.bridgeDialogOpeners.length; i += 1) {
        const item = kernelState.bridgeDialogOpeners[i];
        if (item && item.ownerToken !== ownerToken) pushOwnSafe(next, item);
      }
      kernelState.bridgeDialogOpeners = next;
    };
    const openerOwnerToken = {};
    let fallbackDockEl = null;
    let ownsFallbackDock = false;
    const mountedSettingsPluginIds = new _Set();
    const mountedPluginIds = new _Set();
    let selfController = null;
    let selfPeerEntry = null;
    let rollbackDone = false;

    const removeSelfPeerEntry = () => {
      if (!selfPeerEntry || !activeDocReg.peerEntries) return;
      const nextPeers = [];
      for (let i = 0; i < activeDocReg.peerEntries.length; i += 1) {
        if (activeDocReg.peerEntries[i] !== selfPeerEntry) {
          pushOwnSafe(nextPeers, activeDocReg.peerEntries[i]);
        }
      }
      activeDocReg.peerEntries = nextPeers;
    };

    const notifyAllLivePeersRender = () => {
      if (!activeDocReg.peerEntries) return;
      for (let i = 0; i < activeDocReg.peerEntries.length; i += 1) {
        const entry = activeDocReg.peerEntries[i];
        if (entry && entry.drawerUi && typeof entry.drawerUi.render === 'function') {
          try {
            entry.drawerUi.render();
          } catch (peerRenderErr) {
            reportSafeWarn('remote-bootstrap:peer_render', peerRenderErr);
          }
        }
      }
    };

    const promoteNextLivePeer = () => {
      const primaryUi = activeDocReg.drawerUi;
      if (!primaryUi || !activeDocReg.peerEntries) return;
      let nextPeer = null;
      for (let i = 0; i < activeDocReg.peerEntries.length; i += 1) {
        const entry = activeDocReg.peerEntries[i];
        if (entry && entry.controller && !entry.controller.disposed) {
          nextPeer = entry;
          break;
        }
      }
      activeDocReg.promotedPeer = nextPeer;
      if (!nextPeer) return;
      if (typeof primaryUi.promotePeer === 'function') {
        primaryUi.promotePeer(nextPeer.callbacks);
      }
      notifyAllLivePeersRender();
    };

    const rollbackFailedBoot = () => {
      if (rollbackDone) return;
      rollbackDone = true;
      disposed = true;
      if (pendingPeerToken && activeDocReg.pendingPeers) {
        _SetDelete(activeDocReg.pendingPeers, pendingPeerToken);
      }
      removeBridgeDialogOpener(openerOwnerToken);
      if (selfController) {
        deleteActiveControllerForProfile(registryHost, profile.id, selfController);
        _SetDelete(activeDocReg.owners, selfController);
      }
      const wasPromotedPeer = _Boolean(selfPeerEntry && activeDocReg.promotedPeer === selfPeerEntry);
      removeSelfPeerEntry();
      const disposePluginFn = getOwnFn(activeKernel, 'disposePlugin');
      for (let i = 0; i < addonStates.length; i += 1) {
        if (!disposePluginFn) break;
        try {
          _ReflectApply(disposePluginFn, activeKernel, [addonStates[i].pluginId, hostToken]);
        } catch (dispErr) {
          reportSafeWarn('remote-bootstrap:rollback_dispose_plugin', dispErr);
        }
      }
      _SetForEach(mountedPluginIds, (pid) => {
        if (_MapGet(kernelState.bridgeByPluginId, pid) === bridge) {
          _MapDelete(kernelState.bridgeByPluginId, pid);
        }
      });
      _SetClear(mountedSettingsPluginIds);
      releaseMountedPlugins(docEl, mountedPluginIds, activeDocReg);
      if (drawerUi) {
        try {
          drawerUi.dispose();
        } catch (uiDispErr) {
          reportSafeWarn('remote-bootstrap:rollback_dispose_drawer', uiDispErr);
        }
        if (!isPeerCoexist && activeDocReg.drawerUi === drawerUi) {
          activeDocReg.drawerHostEl = null;
          activeDocReg.drawerShadowRoot = null;
          activeDocReg.drawerUi = null;
        }
      }
      if (
        ownsFallbackDock &&
        fallbackDockEl &&
        fallbackDockEl.parentNode &&
        typeof fallbackDockEl.parentNode.removeChild === 'function'
      ) {
        try {
          fallbackDockEl.parentNode.removeChild(fallbackDockEl);
        } catch (dockRemErr) {
          reportSafeWarn('remote-bootstrap:rollback_remove_dock', dockRemErr);
        }
      }
      const noRemainingOwnersOrPending = _SetSize(activeDocReg.owners) === 0 && _SetSize(activeDocReg.pendingPeers) === 0;
      if ((!isPeerCoexist && noRemainingOwnersOrPending) || (isPeerCoexist && activeDocReg.primaryDisposed && noRemainingOwnersOrPending)) {
        if (isPeerCoexist && activeDocReg.drawerUi && activeDocReg.drawerUi !== drawerUi) {
          try {
            activeDocReg.drawerUi.dispose();
          } catch (primDispErr) {
            reportSafeWarn('remote-bootstrap:peer_rollback_dispose', primDispErr);
          }
          activeDocReg.drawerHostEl = null;
          activeDocReg.drawerShadowRoot = null;
          activeDocReg.drawerUi = null;
        }
        if (
          isPeerCoexist &&
          activeDocReg.ownsFallbackDock &&
          activeDocReg.fallbackDockEl &&
          activeDocReg.fallbackDockEl.parentNode &&
          typeof activeDocReg.fallbackDockEl.parentNode.removeChild === 'function'
        ) {
          try {
            activeDocReg.fallbackDockEl.parentNode.removeChild(activeDocReg.fallbackDockEl);
          } catch (peerDockErr) {
            reportSafeWarn('remote-bootstrap:peer_rollback_remove_dock', peerDockErr);
          }
        }
        activeDocReg.active = false;
        activeDocReg.fallbackDockEl = null;
        activeDocReg.ownsFallbackDock = false;
        activeDocReg.promotedPeer = null;
        activeDocReg.peerEntries = [];
        deleteDocumentHostRecord(doc, profile.id, activeDocReg);
        if (
          docEl &&
          typeof docEl.getAttribute === 'function' &&
          typeof docEl.removeAttribute === 'function' &&
          docEl.getAttribute(ACTIVE_HOST_ATTR) === profile.id
        ) {
          docEl.removeAttribute(ACTIVE_HOST_ATTR);
        }
      } else if (wasPromotedPeer) {
        promoteNextLivePeer();
      }
      _SetDelete(kernelState.bridges, bridge);
      if (kernelState.currentBridge === bridge) {
        if (prevBridge && _SetHas(kernelState.bridges, prevBridge)) {
          kernelState.currentBridge = prevBridge;
        } else {
          let nextBridge = null;
          _SetForEach(kernelState.bridges, (b) => {
            if (!nextBridge) nextBridge = b;
          });
          kernelState.currentBridge = nextBridge;
        }
        kernelState.docGenId = prevDocGenId;
        kernelState.profileId = prevProfileId;
      }
      try {
        bridge.dispose();
      } catch (brDispErr) {
        reportSafeWarn('remote-bootstrap:rollback_dispose_bridge', brDispErr);
      }
    };

    try {
      if (!isPeerCoexist) {
        setDocumentHostRecord(doc, profile.id, activeDocReg);
        if (docEl && typeof docEl.setAttribute === 'function') {
          docEl.setAttribute(ACTIVE_HOST_ATTR, profile.id);
        }
      }

      if (mountFallbackDock !== false) {
        const preExistingDock = typeof doc.getElementById === 'function' ? doc.getElementById(SLOT_DOCK_ID) : null;
        const hadTrustedDock = _Boolean(preExistingDock && _WeakSetHas(TRUSTED_SLOT_DOCKS, preExistingDock));
        fallbackDockEl = mountFallbackSlotDock(doc, safeExtraNoTranslateAttributes, profileUiAnchors);
        ownsFallbackDock = !hadTrustedDock && _Boolean(fallbackDockEl);
        if (!isPeerCoexist && !activeDocReg.fallbackDockEl && fallbackDockEl) {
          activeDocReg.fallbackDockEl = fallbackDockEl;
          activeDocReg.ownsFallbackDock = ownsFallbackDock;
        }
      }
    } catch (bootSetupErr) {
      rollbackFailedBoot();
      throw bootSetupErr;
    }

    function syncRemoteBridgeChange() {
      if (disposed) {
        return makeResolvedPromise(undefined);
      }
      const status = bridge.getRemoteBridgeStatus();
      const finishSync = () => {
        if (disposed) return;
        const emitHostEventFn = getOwnFn(activeKernel, 'emitHostEvent');
        if (emitHostEventFn) {
          try {
            _ReflectApply(emitHostEventFn, activeKernel, ['host:remote-bridge-changed', status, hostToken]);
          } catch (evErr) {
            if (bridge && bridge.port && typeof bridge.port.reportError === 'function') {
              bridge.port.reportError('remote-bootstrap', `emit_host_event_failed: ${safeFormatErrorMessage(evErr)}`);
            }
          }
        }
        if (drawerUi) drawerUi.render();
        if (isPeerCoexist && activeDocReg.drawerUi && activeDocReg.drawerUi !== drawerUi && typeof activeDocReg.drawerUi.render === 'function') {
          activeDocReg.drawerUi.render();
        }
      };
      if (!(status && getOwn(status, 'connected') === true)) {
        finishSync();
        return makeResolvedPromise(undefined);
      }
      const pids = [];
      _SetForEach(mountedSettingsPluginIds, (pid) => pushOwnSafe(pids, pid));
      let idx = 0;
      function nextPid() {
        if (disposed) {
          return makeResolvedPromise(undefined);
        }
        if (idx >= pids.length) {
          finishSync();
          return makeResolvedPromise(undefined);
        }
        const pid = pids[idx];
        idx += 1;
        return invokePromiseSafe(
          () => bridge.hydrateSettings(pid),
          (snap) => {
            if (disposed) return makeResolvedPromise(undefined);
            if (snap) {
              const pushSettingsFn = getOwnFn(activeKernel, 'pushPluginSettings');
              if (pushSettingsFn) {
                try {
                  _ReflectApply(pushSettingsFn, activeKernel, [pid, snap, hostToken]);
                } catch (pushErr) {
                  const detail = `settings.sync: ${safeFormatErrorMessage(pushErr)}`;
                  if (bridge && bridge.port && typeof bridge.port.reportError === 'function') {
                    bridge.port.reportError(pid, detail);
                  }
                }
              }
            }
            return nextPid();
          },
          () => nextPid()
        );
      }
      return nextPid();
    }

    function connectRemoteHost(input) {
      if (disposed) {
        return makeResolvedPromise(makeDisposedError());
      }
      if (!activeRemoteTransport) {
        return makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
      }
      let callPromise;
      const pairFn = getOwnFn(activeRemoteTransport, 'connectWithPairingCode');
      const connFn = getOwnFn(activeRemoteTransport, 'connect');
      if (typeof input === 'string' && pairFn) {
        callPromise = invokePromiseSafe(() => _ReflectApply(pairFn, activeRemoteTransport, [input]));
      } else if (input && typeof input === 'object' && connFn) {
        callPromise = invokePromiseSafe(() => _ReflectApply(connFn, activeRemoteTransport, [input]));
      } else {
        return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_PAIRING_CODE' });
      }
      return safeResolveAndThen(callPromise, (res) => {
        if (disposed) return makeDisposedError();
        return safeResolveAndThen(syncRemoteBridgeChange(), () => res);
      });
    }

    function disconnectRemoteHost() {
      if (disposed) {
        return makeDisposedError();
      }
      const discFn = getOwnFn(activeRemoteTransport, 'disconnect');
      if (!activeRemoteTransport || !discFn) {
        return { ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' };
      }
      const res = _ReflectApply(discFn, activeRemoteTransport, []);
      observeAsyncValue(syncRemoteBridgeChange(), undefined, () => undefined);
      return res;
    }

    const drawerCallbacks = {
      getState: () => {
        const listTabsFn = getOwnFn(activeKernel, 'listSettingsTabs');
        const listActionsFn = getOwnFn(activeKernel, 'listHostActions');
        return {
          addons: addonStates,
          settingsTabs: listTabsFn ? _ReflectApply(listTabsFn, activeKernel, [hostToken]) : [],
          hostActions: listActionsFn ? _ReflectApply(listActionsFn, activeKernel, [hostToken]) : [],
          errors: bridge.getErrors(),
          remoteBridge: bridge.getRemoteBridgeStatus(),
        };
      },
      onSelectSettingsTab(pluginId, tabId) {
        const selTabFn = getOwnFn(activeKernel, 'selectSettingsTab');
        if (disposed || !selTabFn) {
          return { ok: false, reason: disposed ? 'ERR_REMOTE_HOST_DISPOSED' : 'ERR_SELECT_SETTINGS_TAB_UNAVAILABLE' };
        }
        return _ReflectApply(selTabFn, activeKernel, [pluginId, tabId, hostToken]);
      },
      onInvokeHostAction(pluginId, actionId) {
        const invActFn = getOwnFn(activeKernel, 'invokeHostAction');
        if (disposed || !invActFn) {
          return { ok: false, reason: disposed ? 'ERR_REMOTE_HOST_DISPOSED' : 'ERR_INVOKE_HOST_ACTION_UNAVAILABLE' };
        }
        return _ReflectApply(invActFn, activeKernel, [pluginId, actionId, [], hostToken]);
      },
      getHostLocale() {
        const getLocFn = getOwnFn(activeKernel, 'getHostLocale');
        return getLocFn ? _ReflectApply(getLocFn, activeKernel, [hostToken]) : HOST_LOCALES.EN;
      },
      onSetHostLocale(locale) {
        const setLocFn = getOwnFn(activeKernel, 'setHostLocale');
        if (disposed || !setLocFn) return HOST_LOCALES.EN;
        return _ReflectApply(setLocFn, activeKernel, [locale, hostToken]);
      },
      onLocaleChanged: notifyAllLivePeersRender,
      netConsent: {
        listHosts: (pluginId) => (disposed ? [] : bridge.listUserAllowedHttpsHosts(pluginId)),
        addHost: (pluginId, rawHostOrUrl) =>
          disposed ? { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED', hosts: [] } : bridge.addUserAllowedHttpsHost(pluginId, rawHostOrUrl),
        removeHost: (pluginId, rawHost) =>
          disposed ? { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED', hosts: [] } : bridge.removeUserAllowedHttpsHost(pluginId, rawHost),
        getStorageKind: () =>
          disposed || !getOwnFn(bridge, 'getPolicyStorageKind') ? null : bridge.getPolicyStorageKind(),
      },
      remoteBridgeControls: {
        connect: connectRemoteHost,
        disconnect: disconnectRemoteHost,
        ping: () => {
          if (disposed) {
            return makeResolvedPromise(makeDisposedError());
          }
          const pingFn = getOwnFn(activeRemoteTransport, 'ping');
          if (!activeRemoteTransport || !pingFn) {
            return makeResolvedPromise({ ok: false, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE' });
          }
          return safeResolveAndThen(
            invokePromiseSafe(() => _ReflectApply(pingFn, activeRemoteTransport, [])),
            (res) => {
              if (disposed) return makeDisposedError();
              return safeResolveAndThen(syncRemoteBridgeChange(), () => res);
            }
          );
        },
      },
    };

    try {
      if (mountDrawer !== false) {
        if (isPeerCoexist) {
          if (activeDocReg.drawerHostEl && activeDocReg.drawerHostEl.isConnected !== false) {
            drawerUi = attachPeerDrawerContributor({
              doc,
              win,
              hostEl: activeDocReg.drawerHostEl,
              shadowRoot: activeDocReg.drawerShadowRoot || null,
              primaryDrawerUi: activeDocReg.drawerUi || null,
              sandboxId: generateHostToken(win),
              ...drawerCallbacks,
            });
          }
        } else {
          drawerUi = createHostDrawerUi({
            doc,
            win,
            profile,
            fallbackDockEl,
            storageNamespace,
            shadowMode: drawerShadowMode,
            ...drawerCallbacks,
          });
          if (drawerUi) {
            activeDocReg.drawerHostEl = drawerUi.hostEl || null;
            activeDocReg.drawerShadowRoot = drawerUi.shadowRoot || null;
            activeDocReg.drawerUi = drawerUi;
          }
        }
        if (drawerUi && typeof drawerUi.openTab === 'function') {
          registerBridgeDialogOpener(openerOwnerToken, () => {
            if (disposed) return false;
            drawerUi.openTab(DRAWER_TABS.BRIDGE);
            return true;
          });
        }
      }
    } catch (drawerOrOpenerErr) {
      rollbackFailedBoot();
      throw drawerOrOpenerErr;
    }

    function mountAddon(addon) {
      if (disposed) {
        return makeResolvedPromise(
          shadowThenableOnResolvedValue({
            ok: false,
            status: REMOTE_ADDON_STATUSES.FAILED,
            pluginId: null,
            reason: 'ERR_REMOTE_HOST_DISPOSED',
            error: 'ERR_REMOTE_HOST_DISPOSED',
          })
        );
      }
      const meta = addon && typeof addon === 'object' && _ObjectHasOwn(addon, 'pluginMeta') ? addon.pluginMeta : null;
      const rawPluginId = meta && typeof meta === 'object' && _ObjectHasOwn(meta, 'pluginId') ? meta.pluginId : null;
      if (!meta || typeof rawPluginId !== 'string' || !_StringTrim(rawPluginId)) {
        return makeResolvedPromise(
          shadowThenableOnResolvedValue({
            ok: false,
            status: REMOTE_ADDON_STATUSES.REJECTED,
            pluginId: null,
            error: 'ERR_INVALID_ADDON_META',
          })
        );
      }
      const pluginId = _StringTrim(rawPluginId);
      if (_SetHas(mountedPluginIds, pluginId) || _SetHas(activeDocReg.mountedPlugins, pluginId)) {
        return makeResolvedPromise(
          shadowThenableOnResolvedValue({
            ok: false,
            status: REMOTE_ADDON_STATUSES.DUPLICATE,
            pluginId,
            error: 'ERR_DUPLICATE_ADDON_ID',
          })
        );
      }
      _SetAdd(mountedPluginIds, pluginId);
      claimMountedPlugin(docEl, pluginId, activeDocReg);
      _MapSet(kernelState.bridgeByPluginId, pluginId, bridge);

      const perms =
        _ObjectHasOwn(meta, 'permissions') && meta.permissions && typeof meta.permissions === 'object'
          ? meta.permissions
          : null;
      const netPerm = perms && _ObjectHasOwn(perms, 'net') && perms.net && typeof perms.net === 'object' ? perms.net : null;
      const rawHttpsHosts = netPerm && _ObjectHasOwn(netPerm, 'httpsHosts') ? netPerm.httpsHosts : null;
      const staticHttpsHosts = _ArrayIsArray(rawHttpsHosts) ? copyOwnArray(rawHttpsHosts) : [];
      const allowUserHttps = _Boolean(
        netPerm && _ObjectHasOwn(netPerm, 'userApprovedHttps') && netPerm.userApprovedHttps === true
      );
      const rawLocalLoopback = netPerm && _ObjectHasOwn(netPerm, 'localLoopback') ? netPerm.localLoopback : null;
      const metaTrustLevel = _ObjectHasOwn(meta, 'trustLevel') ? meta.trustLevel : TRUST_LEVELS.RESTRICTED;
      const trustedLoopback =
        metaTrustLevel === TRUST_LEVELS.TRUSTED && _ArrayIsArray(rawLocalLoopback)
          ? copyOwnArray(rawLocalLoopback)
          : [];

      const rawSkipped = _ObjectHasOwn(meta, 'skippedCapabilities') ? meta.skippedCapabilities : null;
      const record = {
        pluginId,
        displayName: (_ObjectHasOwn(meta, 'displayName') && meta.displayName) || pluginId,
        version: (_ObjectHasOwn(meta, 'version') && meta.version) || '0.0.0',
        trustLevel: metaTrustLevel || TRUST_LEVELS.RESTRICTED,
        skippedCapabilities: _ArrayIsArray(rawSkipped) ? copyOwnArray(rawSkipped) : [],
        userApprovedHttps: allowUserHttps,
        status: REMOTE_ADDON_STATUSES.PENDING,
        error: null,
      };
      pushOwnSafe(addonStates, record);

      const fallbackSettings = _ObjectHasOwn(addon, 'initialSettingsSnapshot') ? addon.initialSettingsSnapshot || null : null;
      const hasSettingsBridge = _ObjectHasOwn(meta, 'hasSettingsBridge') && _Boolean(meta.hasSettingsBridge);
      let settingsPromise = makeResolvedPromise(fallbackSettings);
      if (hasSettingsBridge && metaTrustLevel === TRUST_LEVELS.TRUSTED) {
        _SetAdd(mountedSettingsPluginIds, pluginId);
        const settingsSpec = _ObjectHasOwn(addon, 'settingsSpec') && addon.settingsSpec ? addon.settingsSpec : {};
        bridge.bindSettingsPlugin(pluginId, settingsSpec);
        if (typeof bridge.hydrateSettings === 'function') {
          settingsPromise = safeResolveAndThen(
            invokePromiseSafe(() => bridge.hydrateSettings(pluginId)),
            (persisted) => persisted || fallbackSettings
          );
        } else {
          const persisted = bridge.loadPersistedSettings(pluginId);
          settingsPromise = makeResolvedPromise(persisted || fallbackSettings);
        }
      }

      const isExternalDynamic = _WeakSetHas(EXTERNAL_DYNAMIC_DESCRIPTORS, addon);
      const needsNetBind = staticHttpsHosts.length > 0 || allowUserHttps || trustedLoopback.length > 0;
      const secretsPerm =
        !isExternalDynamic &&
        metaTrustLevel === TRUST_LEVELS.TRUSTED &&
        perms &&
        _ObjectHasOwn(perms, 'secrets') &&
        perms.secrets &&
        typeof perms.secrets === 'object'
          ? perms.secrets
          : null;

      const abortDisposedMount = () => {
        _SetDelete(mountedSettingsPluginIds, pluginId);
        _SetDelete(mountedPluginIds, pluginId);
        if (_MapGet(kernelState.bridgeByPluginId, pluginId) === bridge) {
          _MapDelete(kernelState.bridgeByPluginId, pluginId);
        }
        const single = new _Set();
        _SetAdd(single, pluginId);
        releaseMountedPlugins(docEl, single, activeDocReg);
        record.status = REMOTE_ADDON_STATUSES.FAILED;
        record.error = 'ERR_REMOTE_HOST_DISPOSED';
        return shadowThenableOnResolvedValue({
          ok: false,
          status: REMOTE_ADDON_STATUSES.FAILED,
          pluginId,
          reason: 'ERR_REMOTE_HOST_DISPOSED',
          error: 'ERR_REMOTE_HOST_DISPOSED',
        });
      };

      return safeResolveAndThen(settingsPromise, (initialSettings) => {
        if (disposed) return abortDisposedMount();
        const netPrepPromise =
          needsNetBind && allowUserHttps && typeof bridge.hydrateUserAllowedHttpsHosts === 'function'
            ? invokePromiseSafe(() => bridge.hydrateUserAllowedHttpsHosts())
            : makeResolvedPromise(undefined);

        return safeResolveAndThen(netPrepPromise, () => {
          if (disposed) return abortDisposedMount();
          if (needsNetBind) {
            bridge.bindNetPlugin(pluginId, {
              httpsHosts: staticHttpsHosts,
              userApprovedHttps: allowUserHttps,
              localLoopback: isExternalDynamic ? [] : trustedLoopback,
              externalDynamic: isExternalDynamic,
            });
          }
          if (secretsPerm && typeof bridge.bindSecretsPlugin === 'function') {
            bridge.bindSecretsPlugin(pluginId, secretsPerm);
          }

          let storagePromise = makeResolvedPromise(null);
          if (typeof bridge.needsAsyncStorageHydration === 'function' && bridge.needsAsyncStorageHydration()) {
            if (typeof bridge.hydratePluginStorage === 'function') {
              storagePromise = invokePromiseSafe(() => bridge.hydratePluginStorage(pluginId));
            }
          } else if (typeof bridge.loadPersistedPluginStorage === 'function') {
            storagePromise = makeResolvedPromise(bridge.loadPersistedPluginStorage(pluginId));
          }

          return safeResolveAndThen(storagePromise, (initialStorage) => {
            if (disposed) return abortDisposedMount();
            let stageRes;
            try {
              const stageFn = getOwnFn(activeKernel, 'stagePluginHandle');
              stageRes = stageFn
                ? _ReflectApply(stageFn, activeKernel, [meta, hostToken, initialSettings, initialStorage])
                : { ok: false, reason: 'ERR_STAGE_HANDLE_UNAVAILABLE' };
            } catch (err) {
              if (disposed) return abortDisposedMount();
              _SetDelete(mountedSettingsPluginIds, pluginId);
              if (_MapGet(kernelState.bridgeByPluginId, pluginId) === bridge) {
                _MapDelete(kernelState.bridgeByPluginId, pluginId);
              }
              record.status = REMOTE_ADDON_STATUSES.FAILED;
              record.error = safeFormatErrorMessage(err);
              bridge.port.reportError(pluginId, record.error);
              if (drawerUi) drawerUi.render();
              return shadowThenableOnResolvedValue({
                ok: false,
                status: REMOTE_ADDON_STATUSES.FAILED,
                pluginId,
                error: record.error,
              });
            }

            const stageOk = getOwn(stageRes, 'ok') === true;
            const stageRunNonce = getOwn(stageRes, 'runNonce');
            if (!stageRes || !stageOk || typeof stageRunNonce !== 'string') {
              if (disposed) return abortDisposedMount();
              _SetDelete(mountedSettingsPluginIds, pluginId);
              if (_MapGet(kernelState.bridgeByPluginId, pluginId) === bridge) {
                _MapDelete(kernelState.bridgeByPluginId, pluginId);
              }
              record.status = REMOTE_ADDON_STATUSES.FAILED;
              record.error = getOwn(stageRes, 'reason') || 'ERR_STAGE_HANDLE_FAILED';
              bridge.port.reportError(pluginId, record.error);
              if (drawerUi) drawerUi.render();
              return shadowThenableOnResolvedValue({
                ok: false,
                status: REMOTE_ADDON_STATUSES.FAILED,
                pluginId,
                error: record.error,
              });
            }

            const runNonce = stageRunNonce;
            const registerModulesFn =
              addon && typeof addon === 'object' && _ObjectHasOwn(addon, 'registerModules') ? addon.registerModules : null;
            const entryKey =
              addon && typeof addon === 'object' && _ObjectHasOwn(addon, 'entryKey') ? addon.entryKey : null;
            const finalizeMountFailure = (errMsg, reportedByKernel) => {
              const clearStagedFn = getOwnFn(activeKernel, 'clearStagedHandle');
              const disposePluginFn = getOwnFn(activeKernel, 'disposePlugin');
              if (disposed) {
                if (clearStagedFn) _ReflectApply(clearStagedFn, activeKernel, [runNonce, hostToken]);
                if (disposePluginFn) _ReflectApply(disposePluginFn, activeKernel, [pluginId, hostToken]);
                return abortDisposedMount();
              }
              _SetDelete(mountedSettingsPluginIds, pluginId);
              if (_MapGet(kernelState.bridgeByPluginId, pluginId) === bridge) {
                _MapDelete(kernelState.bridgeByPluginId, pluginId);
              }
              record.status = REMOTE_ADDON_STATUSES.FAILED;
              record.error = errMsg;
              if (clearStagedFn) _ReflectApply(clearStagedFn, activeKernel, [runNonce, hostToken]);
              if (disposePluginFn) _ReflectApply(disposePluginFn, activeKernel, [pluginId, hostToken]);
              if (!reportedByKernel) {
                const reportErrFn = getOwnFn(activeKernel, 'reportPluginError');
                if (reportErrFn) {
                  _ReflectApply(reportErrFn, activeKernel, [pluginId, record.error, hostToken]);
                } else {
                  bridge.port.reportError(pluginId, record.error);
                }
              }
              if (drawerUi) drawerUi.render();
              return shadowThenableOnResolvedValue({
                ok: false,
                status: record.status,
                pluginId,
                error: record.error,
              });
            };

            if (typeof registerModulesFn !== 'function' || !isSafeRemoteBundleEntryKey(entryKey)) {
              return finalizeMountFailure('ERR_PACKED_ADDON_BUNDLE_INVALID', false);
            }

            const runStagedFn = getOwnFn(activeKernel, 'runStagedModuleBundle');
            if (!runStagedFn) {
              return finalizeMountFailure('ERR_RUN_STAGED_BUNDLE_UNAVAILABLE', false);
            }

            return invokePromiseSafe(
              () => _ReflectApply(runStagedFn, activeKernel, [runNonce, registerModulesFn, entryKey]),
              (execRes) => {
                if (!execRes || getOwn(execRes, 'ok') !== true) {
                  return finalizeMountFailure(getOwn(execRes, 'error') || 'ERR_PLUGIN_EXEC', true);
                }
                if (disposed) {
                  const disposePluginFn = getOwnFn(activeKernel, 'disposePlugin');
                  if (disposePluginFn) _ReflectApply(disposePluginFn, activeKernel, [pluginId, hostToken]);
                  return abortDisposedMount();
                }
                record.status = REMOTE_ADDON_STATUSES.ACTIVE;
                if (drawerUi) drawerUi.render();
                return shadowThenableOnResolvedValue({
                  ok: true,
                  status: record.status,
                  pluginId,
                  error: record.error,
                });
              },
              (err) => finalizeMountFailure(safeFormatErrorMessage(err), false)
            );
          });
        });
      });
    }

    const initialMountPromise = mountAddonsSequentially(initialAddons, mountAddon);

    return safeResolveAndThen(
      initialMountPromise,
      () => {
        const controller = {
          docGenId,
          profileId: profile.id,
          origin: verifiedOrigin,
          peerCoexist: isPeerCoexist,
          trustedTypes: ttGuard,
          bridge,
          drawerUi,
          mountAddon,
          selectSettingsTab(pluginId, tabId) {
            const fn = getOwnFn(activeKernel, 'selectSettingsTab');
            if (disposed || !fn) {
              return { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED' };
            }
            return _ReflectApply(fn, activeKernel, [pluginId, tabId, hostToken]);
          },
          listHostActions() {
            const fn = getOwnFn(activeKernel, 'listHostActions');
            if (disposed || !fn) return [];
            return _ReflectApply(fn, activeKernel, [hostToken]);
          },
          invokeHostAction(pluginId, actionId, args = []) {
            const fn = getOwnFn(activeKernel, 'invokeHostAction');
            if (disposed || !fn) {
              return { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED' };
            }
            return _ReflectApply(fn, activeKernel, [pluginId, actionId, args, hostToken]);
          },
          listUserAllowedHttpsHosts(pluginId) {
            if (disposed) return [];
            return bridge.listUserAllowedHttpsHosts(pluginId);
          },
          addUserAllowedHttpsHost(pluginId, rawHostOrUrl) {
            if (disposed) return { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED', hosts: [] };
            const res = bridge.addUserAllowedHttpsHost(pluginId, rawHostOrUrl);
            if (res && getOwn(res, 'ok') === true && drawerUi) drawerUi.render();
            return res;
          },
          removeUserAllowedHttpsHost(pluginId, rawHost) {
            if (disposed) return { ok: false, reason: 'ERR_REMOTE_HOST_DISPOSED', hosts: [] };
            const res = bridge.removeUserAllowedHttpsHost(pluginId, rawHost);
            if (res && getOwn(res, 'ok') === true && drawerUi) drawerUi.render();
            return res;
          },
          connectRemoteHost,
          disconnectRemoteHost,
          getRemoteBridgeStatus: () => bridge.getRemoteBridgeStatus(),
          getHostLocale: () => {
            const fn = getOwnFn(activeKernel, 'getHostLocale');
            return fn ? _ReflectApply(fn, activeKernel, [hostToken]) : HOST_LOCALES.EN;
          },
          setHostLocale(locale) {
            const fn = getOwnFn(activeKernel, 'setHostLocale');
            if (disposed || !fn) return HOST_LOCALES.EN;
            const next = _ReflectApply(fn, activeKernel, [locale, hostToken]);
            if (drawerUi) drawerUi.render();
            if (isPeerCoexist && activeDocReg.drawerUi && activeDocReg.drawerUi !== drawerUi && typeof activeDocReg.drawerUi.render === 'function') {
              activeDocReg.drawerUi.render();
            }
            notifyAllLivePeersRender();
            return next;
          },
          get disposed() {
            return disposed;
          },
          getAddonStates: () => _ArrayMap(addonStates, (a) => ({ ...a })),
          getErrors: () => bridge.getErrors(),
          getBridgeStatus: () => {
            const getBridgeFn = getOwnFn(activeKernel, 'getBridgeStatus');
            const kernelStatus = getBridgeFn ? _ReflectApply(getBridgeFn, activeKernel, [hostToken]) : null;
            return {
              ...(kernelStatus && typeof kernelStatus === 'object' ? kernelStatus : {}),
              ...bridge.getStatus(),
            };
          },
          dispose() {
            if (disposed) return;
            disposed = true;
            const host = resolveRegistryHost(win);
            deleteActiveControllerForProfile(host, profile.id, controller);
            const disposePluginFn = getOwnFn(activeKernel, 'disposePlugin');
            for (let i = 0; i < addonStates.length; i += 1) {
              if (disposePluginFn) _ReflectApply(disposePluginFn, activeKernel, [addonStates[i].pluginId, hostToken]);
            }
            _SetForEach(mountedPluginIds, (pid) => {
              if (_MapGet(kernelState.bridgeByPluginId, pid) === bridge) {
                _MapDelete(kernelState.bridgeByPluginId, pid);
              }
            });
            _SetClear(mountedSettingsPluginIds);
            releaseMountedPlugins(docEl, mountedPluginIds, activeDocReg);
            removeBridgeDialogOpener(openerOwnerToken);
            removeSelfPeerEntry();
            _SetDelete(activeDocReg.owners, controller);
            if (pendingPeerToken && activeDocReg.pendingPeers) {
              _SetDelete(activeDocReg.pendingPeers, pendingPeerToken);
            }
            if (!isPeerCoexist) {
              activeDocReg.primaryDisposed = true;
            }
            const hasLivePeers = _SetSize(activeDocReg.owners) > 0 || _SetSize(activeDocReg.pendingPeers) > 0;
            if (isPeerCoexist) {
              if (drawerUi) drawerUi.dispose();
              if (hasLivePeers && activeDocReg.promotedPeer === selfPeerEntry) {
                promoteNextLivePeer();
              } else if (hasLivePeers && activeDocReg.drawerUi && typeof activeDocReg.drawerUi.render === 'function') {
                activeDocReg.drawerUi.render();
              }
            } else if (hasLivePeers) {
              if (drawerUi && typeof drawerUi.detachPrimary === 'function') {
                drawerUi.detachPrimary();
              }
              promoteNextLivePeer();
            } else if (drawerUi) {
              drawerUi.dispose();
            }
            if (!hasLivePeers) {
              if (isPeerCoexist && activeDocReg.drawerUi && activeDocReg.drawerUi !== drawerUi) {
                activeDocReg.drawerUi.dispose();
              }
              const dockToRemove = isPeerCoexist ? activeDocReg.fallbackDockEl : fallbackDockEl;
              const shouldRemoveDock = isPeerCoexist ? activeDocReg.ownsFallbackDock : ownsFallbackDock;
              if (
                shouldRemoveDock &&
                dockToRemove &&
                dockToRemove.parentNode &&
                typeof dockToRemove.parentNode.removeChild === 'function'
              ) {
                dockToRemove.parentNode.removeChild(dockToRemove);
              }
              activeDocReg.active = false;
              activeDocReg.drawerHostEl = null;
              activeDocReg.drawerShadowRoot = null;
              activeDocReg.drawerUi = null;
              activeDocReg.fallbackDockEl = null;
              activeDocReg.ownsFallbackDock = false;
              activeDocReg.promotedPeer = null;
              activeDocReg.peerEntries = [];
              deleteDocumentHostRecord(doc, profile.id, activeDocReg);
              if (
                docEl &&
                typeof docEl.getAttribute === 'function' &&
                typeof docEl.removeAttribute === 'function' &&
                docEl.getAttribute(ACTIVE_HOST_ATTR) === profile.id
              ) {
                docEl.removeAttribute(ACTIVE_HOST_ATTR);
              }
            }
            _SetDelete(kernelState.bridges, bridge);
            if (kernelState.currentBridge === bridge) {
              let nextBridge = null;
              _SetForEach(kernelState.bridges, (b) => {
                if (!nextBridge) nextBridge = b;
              });
              kernelState.currentBridge = nextBridge;
            }
            bridge.dispose();
          },
        };
        selfController = controller;

        // Track active controller strictly in private WeakMap (never expose on window).
        if (!disposed) {
          _SetAdd(activeDocReg.owners, controller);
          if (pendingPeerToken && activeDocReg.pendingPeers) {
            _SetDelete(activeDocReg.pendingPeers, pendingPeerToken);
          }
          if (isPeerCoexist) {
            selfPeerEntry = { controller, callbacks: drawerCallbacks, drawerUi };
            pushOwnSafe(activeDocReg.peerEntries, selfPeerEntry);
            if (activeDocReg.primaryDisposed && !activeDocReg.promotedPeer) {
              promoteNextLivePeer();
            }
          }
          setActiveControllerForProfile(registryHost, profile.id, controller);
        }

        // Drain any addons queued via registerAddon() while async boot was in flight.
        const lateQueuedAddons = [];
        if (!disposed) {
          const latestRegistered = getRegisteredAddons(win);
          const seenDrain = new _Set();
          for (let i = 0; i < latestRegistered.length; i += 1) {
            const cand = latestRegistered[i];
            const meta = cand && typeof cand === 'object' ? getOwn(cand, 'pluginMeta') : null;
            const rawPid = meta && typeof meta === 'object' ? getOwn(meta, 'pluginId') : null;
            const pid = typeof rawPid === 'string' ? _StringTrim(rawPid) : '';
            if (
              !pid ||
              _SetHas(mountedPluginIds, pid) ||
              _SetHas(activeDocReg.mountedPlugins, pid) ||
              _SetHas(seenDrain, pid)
            ) {
              continue;
            }
            _SetAdd(seenDrain, pid);
            pushOwnSafe(lateQueuedAddons, cand);
          }
        }

        const lateMountPromise = mountAddonsSequentially(lateQueuedAddons, mountAddon);
        return safeResolveAndThen(
          lateMountPromise,
          () =>
            shadowThenableOnResolvedValue({
              ok: true,
              alreadyBooted: false,
              peerCoexist: isPeerCoexist,
              controller: shadowThenableOnResolvedValue(controller),
            }),
          (lateAsyncErr) => {
            rollbackFailedBoot();
            return makeRejectedPromise(lateAsyncErr);
          }
        );
      },
      (mountAsyncErr) => {
        rollbackFailedBoot();
        return makeRejectedPromise(mountAsyncErr);
      }
    );
  });

  setInflightBootForProfile(registryHost, profile.id, bootWorkPromise);
  return safeResolveAndThen(
    bootWorkPromise,
    (res) => {
      clearInflightBootForProfile(registryHost, profile.id, bootWorkPromise);
      return res;
    },
    (err) => {
      clearInflightBootForProfile(registryHost, profile.id, bootWorkPromise);
      return makeRejectedPromise(err);
    }
  );
}

module.exports = {
  FALLBACK_ANCHOR_KEYS,
  DRAWER_HOST_ID,
  SLOT_DOCK_ID,
  ACTIVE_HOST_ATTR,
  MOUNTED_PLUGINS_ATTR,
  detectBottomComposerClearance,
  applyFallbackDockMode,
  hasMountedFallbackSlots,
  hasDelegatedWorkspaceIframe,
  registerAddon,
  getRegisteredAddons,
  bootRemoteWebHost,
};
