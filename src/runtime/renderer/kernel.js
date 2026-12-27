'use strict';

/**
 * Isolated World 998 Renderer Kernel (v6.0.0 — AddonManifest.v4 only).
 *
 * - Claims `window.__addonHostBootstrap.claim(cfg.claimNonce)` ONCE per document generation.
 * - Composes modular `ignore-guard`, `style-manager`, `slot-manager`, `surface-geometry`,
 *   `placement-engine`, `region-observer`, `settings-tab-coordinator`, and `context-v3`.
 * - Provides each plugin an isolated, capability-scoped `AddonContextV3` handle with
 *   deterministic `dispose()` cleanup.
 */

const { isElementInsideIgnored } = require('./ignore-guard');
const { createStyleManager } = require('./style-manager');
const { createSlotManager } = require('./slot-manager');
const { createSurfaceGeometry } = require('./surface-geometry');
const { createPlacementEngine } = require('./placement-engine');
const { createRegionObserver } = require('./region-observer');
const { createSettingsTabCoordinator } = require('./settings-tab-coordinator');
const { createThemeAndI18n } = require('./theme-i18n');
const { createToastAndDialogManager } = require('./toast-manager');
const { createServiceBus } = require('./service-bus');
const { createEventBus } = require('./event-bus');
const { createStorageV3 } = require('./storage-v3');
const { createStatusItemRegistry } = require('./status-item-registry');
const { createSectionActionRegistry } = require('./section-action-registry');
const { createSettingsPageCoordinator } = require('./settings-page-coordinator');
const { createAddonContextV3 } = require('./context-v3');
const { wrapHostBridgePort } = require('./host-bridge-port');
const { createHostSettingsUi } = require('./host-settings-ui');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const { safeJsonStringify } = require('../../core/primordial-json');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  ACCESS_MODES,
  CONFIG_SNAPSHOT_STATUSES,
  CORE_ERROR_CODES,
  RESERVED_SURFACE_IDS,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const {
  captureSafeTimers,
  defineSafeDataProp: defineSafeOwnProp,
  pushSafeOwn,
  getOwn,
  reportSafeWarn,
  safeFormatErrorMessage,
  isTrustedUiEvent,
  readEventModifierSafe,
  readEventPropSafe,
  captureDomPrimordials,
  MODULE_DOM_PRIMORDIALS,
  _Error,
  _String,
  _Number,
  _NumberNaN,
  _NumberIsFinite,
  _NumberToString,
  _Boolean,
  _ReflectApply,
  _ObjectKeys,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectHasOwn,
  _ObjectGetOwnPropertyDescriptor,
  _ArrayIsArray,
  _ArraySlice,
  _ArrayJoin,
  _RegExpExec,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapDelete,
  _MapClear,
  _MapForEach,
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
  _WeakMapHas,
  _WeakSet,
  _WeakSetAdd,
  _WeakSetHas,
  _WeakSetDelete,
  _StringPadStart,
  _StringSlice,
  _StringSplit,
  _StringIndexOf,
  _StringLastIndexOf,
  _StringStartsWith,
  _StringEndsWith,
  _StringCharCodeAt,
  _StringTrim,
  _StringToLowerCase,
  _StringToUpperCase,
  _JSONParse,
  _MathRound,
} = require('./primordials');
const {
  hardenReturnedPromise,
  isNativePromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  shadowThenableOnResolvedValue,
  shadowThenableDeep,
} = require('./promise-safe');

const _Uint8Array = Uint8Array;
const _GlobalCrypto = typeof globalThis !== 'undefined' && globalThis.crypto ? globalThis.crypto : null;
const _CryptoGetRandomValues =
  _GlobalCrypto && typeof _GlobalCrypto.getRandomValues === 'function'
    ? Function.prototype.bind.call(_GlobalCrypto.getRandomValues, _GlobalCrypto)
    : null;

const FORBIDDEN_CLONE_KEYS = (() => {
  const s = new _Set();
  _SetAdd(s, '__proto__');
  _SetAdd(s, 'constructor');
  _SetAdd(s, 'prototype');
  return s;
})();
const UI_GRID_MERGE_STYLE_ATTR = 'data-addon-host-ui-grid-merge';
const UNSAFE_GRID_MERGE_SELECTOR_RE = /[{};@\r\n\\]|\/\*|\*\/|<\/style/i;

/**
 * Checks whether safe grid merge selector.
 *
 * @param {string} selector
 * @returns {boolean}
 */
function isSafeGridMergeSelector(selector) {
  if (typeof selector !== 'string') return false;
  const trimmed = _StringTrim(selector);
  if (!trimmed || trimmed.length > 256) return false;
  return _RegExpExec(UNSAFE_GRID_MERGE_SELECTOR_RE, trimmed) === null;
}

/**
 * Builds ui grid merge css.
 *
 * @param {unknown} uiGridMerges
 * @returns {string}
 */
function buildUiGridMergeCss(uiGridMerges) {
  if (!_ArrayIsArray(uiGridMerges) || uiGridMerges.length === 0) return '';
  const blocks = [];
  for (let i = 0; i < uiGridMerges.length; i += 1) {
    if (!_ObjectHasOwn(uiGridMerges, i)) continue;
    const spec = uiGridMerges[i];
    if (!spec || typeof spec !== 'object' || _ArrayIsArray(spec)) continue;
    const rawSection = getOwn(spec, 'section');
    const rawSecondary = getOwn(spec, 'secondary');
    const s = typeof rawSection === 'string' ? _StringTrim(rawSection) : '';
    const t = typeof rawSecondary === 'string' ? _StringTrim(rawSecondary) : '';
    if (!isSafeGridMergeSelector(s) || !isSafeGridMergeSelector(t)) continue;
    // SOLID #0: Read structural wrapper/grid selectors declaratively from HostProfile (zero vendor/Tailwind literals in kernel)
    const rawWrapVal = getOwn(spec, 'wrapperSelector');
    const rawGridVal = getOwn(spec, 'gridSelector');
    const rawWrap = typeof rawWrapVal === 'string' ? _StringTrim(rawWrapVal) : '[data-grid-wrapper]';
    const rawGrid = typeof rawGridVal === 'string' ? _StringTrim(rawGridVal) : '[data-grid]';
    if (!isSafeGridMergeSelector(rawWrap) || !isSafeGridMergeSelector(rawGrid)) continue;
    const specMinW = getOwn(spec, 'minWidthPx');
    const specCols = getOwn(spec, 'columns');
    const specGap = getOwn(spec, 'gapPx');
    const specHdrGap = getOwn(spec, 'headerGapPx');
    const minW = _NumberIsFinite(specMinW) && specMinW >= 0 ? _MathRound(specMinW) : 640;
    const cols = _NumberIsFinite(specCols) && specCols >= 2 && specCols <= 12 ? _MathRound(specCols) : 2;
    const gap = _NumberIsFinite(specGap) && specGap >= 0 ? _MathRound(specGap) : 8;
    const hdrGap = _NumberIsFinite(specHdrGap) && specHdrGap >= 0 ? _MathRound(specHdrGap) : 4;
    const sel = `${s}:has(> ${rawWrap} > ${rawGrid}):has(> ${t})`;
    const rule =
      `@media (min-width: ${minW}px) {` +
      `${sel} { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: ${gap}px; }` +
      `${sel} > :first-child { grid-column: 1 / -1; margin-bottom: ${hdrGap}px; }` +
      `${sel} > [role="alert"] { grid-column: 1 / -1; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}), ${sel} > ${rawWrap}:has(> ${rawGrid}) > ${rawGrid}, ${sel} > ${t} { display: contents; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}) > :not(${rawGrid}) { grid-column: 1 / -1; order: 10; }` +
      `}`;
    pushSafeOwn(blocks, rule);
  }
  return _ArrayJoin(blocks, '\n');
}

/**
 * Applies ui grid merges.
 *
 * @param {Record<string, unknown>} doc
 * @param {unknown} uiGridMerges
 * @returns {boolean}
 */
function applyUiGridMerges(doc, uiGridMerges) {
  const css = buildUiGridMergeCss(uiGridMerges);
  if (!css || !doc || typeof doc.createElement !== 'function') return false;
  const existing =
    typeof doc.querySelector === 'function' ? doc.querySelector(`style[${UI_GRID_MERGE_STYLE_ATTR}="1"]`) : null;
  if (existing) {
    existing.textContent = css;
    return true;
  }
  const target = doc.head || doc.documentElement || doc.body;
  if (!target || typeof target.appendChild !== 'function') return false;
  const styleEl = doc.createElement('style');
  if (typeof styleEl.setAttribute === 'function') {
    styleEl.setAttribute(UI_GRID_MERGE_STYLE_ATTR, '1');
    styleEl.setAttribute('data-addon-host-ignore', 'true');
  }
  styleEl.textContent = css;
  target.appendChild(styleEl);
  return true;
}

function shiftSafeOwn(arr) {
  if (arr.length === 0) return undefined;
  const first = arr[0];
  for (let i = 1; i < arr.length; i += 1) {
    defineSafeOwnProp(arr, i - 1, arr[i]);
  }
  arr.length -= 1;
  return first;
}

const MAX_SANITIZE_JSON_DEPTH = 64;
const MAX_SANITIZE_JSON_NODES = 32768;
const MAX_SANITIZE_JSON_ARRAY_LENGTH = 32768;
const MAX_BUNDLE_MODULES = 256;
const MAX_BUNDLE_MODULE_KEY_LEN = 512;

function deepFreezeClone(value, seen = new _WeakMap(), depth = 0) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (depth >= MAX_SANITIZE_JSON_DEPTH) {
    throw new _Error(CORE_ERROR_CODES.JSON_MAX_DEPTH_EXCEEDED);
  }
  if (_WeakMapHas(seen, value)) {
    return _WeakMapGet(seen, value);
  }
  if (_ArrayIsArray(value)) {
    const out = [];
    _WeakMapSet(seen, value, out);
    for (let i = 0; i < value.length; i++) {
      const elem = _ObjectHasOwn(value, i) ? value[i] : undefined;
      defineSafeOwnProp(out, i, deepFreezeClone(elem, seen, depth + 1));
    }
    return _ObjectFreeze(shadowThenableOnResolvedValue(out));
  }
  const out = {};
  _WeakMapSet(seen, value, out);
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) continue;
    defineSafeOwnProp(out, k, deepFreezeClone(value[k], seen, depth + 1));
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

function isSafeBundleModuleKey(key) {
  if (typeof key !== 'string' || key.length === 0 || key.length > MAX_BUNDLE_MODULE_KEY_LEN) {
    return false;
  }
  if (_StringStartsWith(key, '/') || (key.length >= 2 && _StringCharCodeAt(key, 1) === 58)) {
    return false;
  }
  for (let i = 0; i < key.length; i += 1) {
    const code = _StringCharCodeAt(key, i);
    if (code < 32 || code === 92) return false;
  }
  const parts = _StringSplit(key, '/');
  for (let i = 0; i < parts.length; i += 1) {
    const seg = parts[i];
    if (!seg || seg === '.' || seg === '..') return false;
  }
  return true;
}

function isJsBundleKey(key) {
  const lower = _StringToLowerCase(key);
  return _StringEndsWith(lower, '.js') || _StringEndsWith(lower, '.cjs');
}

function hasBundleModule(jsModules, jsonModules, candidate) {
  return _MapHas(jsModules, candidate) || _MapHas(jsonModules, candidate);
}

function resolveCandidateInBundle(candidate, jsModules, jsonModules) {
  if (hasBundleModule(jsModules, jsonModules, candidate)) {
    return candidate;
  }
  const suffixes = ['.js', '.cjs', '.json', '/index.js', '/index.cjs', '/index.json'];
  for (let i = 0; i < suffixes.length; i += 1) {
    const next = `${candidate}${suffixes[i]}`;
    if (hasBundleModule(jsModules, jsonModules, next)) {
      return next;
    }
  }
  return null;
}

function resolveBundleModuleKey(fromKey, spec, jsModules, jsonModules) {
  if (typeof spec !== 'string' || (!_StringStartsWith(spec, './') && !_StringStartsWith(spec, '../'))) {
    throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${_String(spec)}`);
  }
  for (let i = 0; i < spec.length; i += 1) {
    const code = _StringCharCodeAt(spec, i);
    if (code < 32 || code === 92) {
      throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${spec}`);
    }
  }
  const stack = [];
  const lastSlash = _StringLastIndexOf(fromKey, '/');
  if (lastSlash > 0) {
    const baseParts = _StringSplit(_StringSlice(fromKey, 0, lastSlash), '/');
    for (let i = 0; i < baseParts.length; i += 1) {
      if (baseParts[i]) pushSafeOwn(stack, baseParts[i]);
    }
  }
  const specParts = _StringSplit(spec, '/');
  for (let i = 0; i < specParts.length; i += 1) {
    const seg = specParts[i];
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length === 0) {
        throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${spec}`);
      }
      stack.length -= 1;
      continue;
    }
    pushSafeOwn(stack, seg);
  }
  if (stack.length === 0) {
    throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${spec}`);
  }
  const candidate = _ArrayJoin(stack, '/');
  const resolved = resolveCandidateInBundle(candidate, jsModules, jsonModules);
  if (!resolved) {
    throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${candidate}`);
  }
  return resolved;
}

function resolveEntryActivationFn(entryExports) {
  if (typeof entryExports === 'function') {
    return { fn: entryExports, thisArg: undefined };
  }
  if (!entryExports || typeof entryExports !== 'object') {
    return null;
  }
  if (_ObjectHasOwn(entryExports, 'setup') && typeof entryExports.setup === 'function') {
    return { fn: entryExports.setup, thisArg: entryExports };
  }
  if (_ObjectHasOwn(entryExports, 'activate') && typeof entryExports.activate === 'function') {
    return { fn: entryExports.activate, thisArg: entryExports };
  }
  if (_ObjectHasOwn(entryExports, 'default')) {
    const def = entryExports.default;
    if (typeof def === 'function') {
      return { fn: def, thisArg: undefined };
    }
    if (def && typeof def === 'object') {
      if (_ObjectHasOwn(def, 'setup') && typeof def.setup === 'function') {
        return { fn: def.setup, thisArg: def };
      }
      if (_ObjectHasOwn(def, 'activate') && typeof def.activate === 'function') {
        return { fn: def.activate, thisArg: def };
      }
    }
  }
  return null;
}

function createBundleModuleLoader(jsModules, jsonModules) {
  const cacheMap = new _Map();
  const loadModule = (resolvedKey) => {
    if (_MapHas(cacheMap, resolvedKey)) {
      return _MapGet(cacheMap, resolvedKey).exports;
    }
    if (_MapHas(jsonModules, resolvedKey)) {
      const parsed = _JSONParse(_MapGet(jsonModules, resolvedKey));
      const frozen = deepFreezeClone(parsed, new _WeakMap(), 0);
      const jsonMod = _ObjectCreate(null);
      defineSafeOwnProp(jsonMod, 'exports', frozen);
      defineSafeOwnProp(jsonMod, 'loaded', true);
      _MapSet(cacheMap, resolvedKey, jsonMod);
      return frozen;
    }
    const factory = _MapGet(jsModules, resolvedKey);
    if (typeof factory !== 'function') {
      throw new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${resolvedKey}`);
    }
    const mod = _ObjectCreate(null);
    defineSafeOwnProp(mod, 'exports', {});
    defineSafeOwnProp(mod, 'loaded', false);
    _MapSet(cacheMap, resolvedKey, mod);
    const localRequire = (spec) => {
      const targetKey = resolveBundleModuleKey(resolvedKey, spec, jsModules, jsonModules);
      return loadModule(targetKey);
    };
    try {
      _ReflectApply(factory, mod.exports, [mod, mod.exports, localRequire]);
      defineSafeOwnProp(mod, 'loaded', true);
    } catch (modErr) {
      _MapDelete(cacheMap, resolvedKey);
      throw modErr;
    }
    return mod.exports;
  };
  return loadModule;
}

function sanitizeJsonArray(value, activeSeen, currentDepth, activeBudget) {
  const len = value.length;
  if (len > MAX_SANITIZE_JSON_ARRAY_LENGTH || len > MAX_SANITIZE_JSON_NODES - activeBudget.visited + 1) {
    throw new _Error(CORE_ERROR_CODES.SETTINGS_INVALID_JSON);
  }
  const out = [];
  for (let i = 0; i < len; i++) {
    const elem = _ObjectHasOwn(value, i) ? value[i] : undefined;
    const item = sanitizeJsonPayload(elem, activeSeen, currentDepth + 1, activeBudget);
    defineSafeOwnProp(out, i, item === undefined ? null : item);
  }
  return out;
}

function sanitizeJsonObject(value, activeSeen, currentDepth, activeBudget) {
  const out = {};
  const keys = _ObjectKeys(value);
  if (keys.length > MAX_SANITIZE_JSON_NODES - activeBudget.visited + 1) {
    throw new _Error(CORE_ERROR_CODES.SETTINGS_INVALID_JSON);
  }
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) {
      throw new _Error(CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY);
    }
    const nextVal = sanitizeJsonPayload(value[k], activeSeen, currentDepth + 1, activeBudget);
    if (nextVal !== undefined) {
      defineSafeOwnProp(out, k, nextVal);
    }
  }
  return out;
}

function sanitizeJsonPayload(value, seen, depth, budget) {
  const activeSeen = seen || new _WeakSet();
  const currentDepth = typeof depth === 'number' ? depth : 0;
  const activeBudget = budget || { visited: 0 };
  activeBudget.visited += 1;
  if (currentDepth > MAX_SANITIZE_JSON_DEPTH || activeBudget.visited > MAX_SANITIZE_JSON_NODES) {
    throw new _Error(CORE_ERROR_CODES.SETTINGS_INVALID_JSON);
  }
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
  if (typeof value === 'number') return _NumberIsFinite(value) ? value : null;
  if (typeof value !== 'object') return undefined;
  if (_WeakSetHas(activeSeen, value)) {
    throw new _Error(CORE_ERROR_CODES.SETTINGS_INVALID_JSON);
  }
  _WeakSetAdd(activeSeen, value);
  try {
    return _ArrayIsArray(value)
      ? sanitizeJsonArray(value, activeSeen, currentDepth, activeBudget)
      : sanitizeJsonObject(value, activeSeen, currentDepth, activeBudget);
  } finally {
    _WeakSetDelete(activeSeen, value);
  }
}

function parseCommandShortcut(shortcut) {
  if (typeof shortcut !== 'string') return null;
  const trimmed = _StringTrim(shortcut);
  if (!trimmed) return null;
  let ctrl = false;
  let shift = false;
  let alt = false;
  let meta = false;
  let key = '';
  let pos = 0;
  const len = trimmed.length;
  while (pos <= len) {
    const plusIdx = _StringIndexOf(trimmed, '+', pos);
    const end = plusIdx === -1 ? len : plusIdx;
    const token = _StringToLowerCase(_StringTrim(_StringSlice(trimmed, pos, end)));
    if (token) {
      if (token === 'ctrl' || token === 'control') ctrl = true;
      else if (token === 'shift') shift = true;
      else if (token === 'alt' || token === 'option') alt = true;
      else if (token === 'meta' || token === 'cmd' || token === 'command') meta = true;
      else if (token === 'mod') ctrl = true;
      else key = token;
    }
    if (plusIdx === -1) break;
    pos = plusIdx + 1;
  }
  if (!key || (!ctrl && !alt && !meta)) return null;
  return _ObjectFreeze({ ctrl, shift, alt, meta, key });
}

/**
 * Creates the Isolated World 998 renderer kernel hosting UI overlays, Shadow DOM isolation,
 * `AddonContextV3`, event/service buses, and host settings UI.
 *
 * @param {Document} [doc=globalThis.document]
 * @param {Window & typeof globalThis} [win=globalThis.window || globalThis]
 * @returns {Record<string, Function>}
 */
function createRendererKernel(doc = globalThis.document, win = globalThis.window || globalThis) {
  let booted = false;
  let docGenId = 0;
  let hostProfileId = null;
  let hostVersion = HOST_VERSION;
  let hostSurface = HOST_SURFACES.DESKTOP;
  let hostToken = null;
  let hostBridge = null;
  let extraNoTranslateAttributes = [];
  let uiAnchors = {};
  let hostBridgeDialogOpener = null;
  let styleManager = null;
  let slotManager = null;
  let surfaceGeometry = null;
  let placementEngine = null;
  let regionObserver = null;
  let settingsTabs = null;
  let themeAndI18n = null;
  let toastManager = null;
  let serviceBus = null;
  let eventBus = null;
  let storageV3 = null;
  let statusItemRegistry = null;
  let sectionActionRegistry = null;
  let settingsPageCoordinator = null;
  let hostSettingsUi = null;
  let bootSafeTimers = null;
  let overlayHarnessSeq = 0;
  const overlayHarnessRecords = new _Map();
  const overlayRegistry = _ObjectFreeze({
    nextId: () => {
      overlayHarnessSeq += 1;
      return `overlay-${overlayHarnessSeq}`;
    },
    register: (id, rec) => {
      if (typeof id === 'string' && id && rec && typeof rec === 'object') {
        _MapSet(overlayHarnessRecords, id, rec);
      }
    },
    unregister: (id) => {
      _MapDelete(overlayHarnessRecords, id);
    },
  });

  const pluginDisposers = new _Map(); // pluginId -> Set<Function>
  const pluginMarkDisposed = new _Map(); // pluginId -> Set<Function>
  const disposingPlugins = new _Set(); // pluginId (re-entrancy guard during onDispose)
  const pluginActions = new _Map(); // pluginId -> Map<actionId, object>
  const pluginTrustLevels = new _Map(); // pluginId -> 'trusted' | 'restricted'
  const pluginSettingsAllowed = new _Set(); // pluginId (trusted + settingsBridge declared)
  const pluginSettingsSnapshots = new _Map(); // pluginId -> frozen snapshot
  const pluginSettingsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginSecretsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginUpdateListeners = new _Map(); // pluginId -> Set<Function>
  const pluginConfigScopes = new _Map(); // pluginId -> Map<scopeId, { scopeId, access, maxBytes }>
  const pluginV3Contexts = new _Map(); // pluginId -> AddonContextV3
  const pluginTimerCounters = new _Map(); // pluginId -> () => number
  const stagedHandles = new _Map(); // runNonce -> { pluginId, handle } (CSP-safe two-phase execution)
  const recordedErrors = [];
  let nonceSeq = 0;

  function generateRunNonce() {
    nonceSeq += 1;
    const getRandom =
      _CryptoGetRandomValues ||
      (win && win.crypto && typeof win.crypto.getRandomValues === 'function'
        ? (arr) => win.crypto.getRandomValues(arr)
        : null);
    if (!getRandom) {
      throw new _Error('ERR_WEBCRYPTO_UNAVAILABLE');
    }
    const bytes = new _Uint8Array(16);
    getRandom(bytes);
    let hex = '';
    for (let i = 0; i < 16; i++) {
      hex += _StringPadStart(_NumberToString(bytes[i], 16), 2, '0');
    }
    return `rn-${nonceSeq}-${hex}`;
  }

  function isValidHostToken(tok) {
    if (typeof tok !== 'string' || tok.length < 16) return false;
    for (let i = 0; i < tok.length; i += 1) {
      const code = _StringCharCodeAt(tok, i);
      if (code < 0x21 || code > 0x7e) return false;
    }
    return true;
  }

  function assertHostToken(providedToken) {
    if (!booted || hostToken === null || typeof providedToken !== 'string' || providedToken !== hostToken) {
      throw new _Error('ERR_FORBIDDEN_HOST_TOKEN');
    }
  }

  function recordPluginError(pluginId, detail) {
    const entry = {};
    defineSafeOwnProp(entry, 'pluginId', _String(pluginId || 'unknown'));
    defineSafeOwnProp(entry, 'detail', _String(detail || ''));
    pushSafeOwn(recordedErrors, entry);
    if (recordedErrors.length > 200) shiftSafeOwn(recordedErrors);
    if (hostBridge && typeof hostBridge.reportError === 'function') {
      try {
        hostBridge.reportError(entry.pluginId, entry.detail);
      } catch (err) {
        reportSafeWarn('kernel:hostBridge.reportError', err);
      }
    }
  }

  function reportPluginError(pluginId, detail, token) {
    assertHostToken(token);
    recordPluginError(pluginId, detail);
  }

  function boot(cfg) {
    const safeCfg = cfg && typeof cfg === 'object' ? cfg : {};
    const cfgToken = getOwn(safeCfg, 'hostToken');
    if (booted) {
      if (hostToken === null || typeof cfgToken !== 'string' || cfgToken !== hostToken) {
        return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_ALREADY_BOOTED' });
      }
      return shadowThenableOnResolvedValue({ ok: true, alreadyBooted: true, docGenId, hostProfileId });
    }
    if (!isValidHostToken(cfgToken)) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_INVALID_HOST_TOKEN' });
    }
    const nextDocGenId = _Number(getOwn(safeCfg, 'docGenId')) || 1;
    const cfgProfileId = getOwn(safeCfg, 'hostProfileId');
    let nextHostProfileId = typeof cfgProfileId === 'string' && cfgProfileId ? cfgProfileId : null;
    const cfgHostVer = getOwn(safeCfg, 'hostVersion');
    const nextHostVersion = typeof cfgHostVer === 'string' && cfgHostVer ? cfgHostVer : hostVersion;
    const cfgExtraNoTranslate = getOwn(safeCfg, 'extraNoTranslateAttributes');
    const nextExtraNoTranslateAttributes = _ArrayIsArray(cfgExtraNoTranslate)
      ? _ArraySlice(cfgExtraNoTranslate)
      : [];
    const cfgUiAnchors = getOwn(safeCfg, 'uiAnchors');
    const nextUiAnchors = cfgUiAnchors && typeof cfgUiAnchors === 'object' ? cfgUiAnchors : {};

    // HostBridgePort: accept direct cfg.hostBridge injection (e.g. Remote Web adapter)
    // or single-claim Electron preload bootstrap (`claim(nonce)`).
    let nextHostBridge = null;
    const cfgHostBridge = getOwn(safeCfg, 'hostBridge');
    if (cfgHostBridge !== undefined && cfgHostBridge !== null) {
      try {
        nextHostBridge = wrapHostBridgePort(cfgHostBridge);
      } catch (err) {
        return shadowThenableOnResolvedValue({
          ok: false,
          reason: safeFormatErrorMessage(err) || 'ERR_INVALID_HOST_BRIDGE_PORT',
        });
      }
    } else {
      const bootstrap = win && win.__addonHostBootstrap;
      if (bootstrap && typeof bootstrap.claim === 'function' && getOwn(safeCfg, 'claimNonce')) {
        try {
          nextHostBridge = wrapHostBridgePort(bootstrap.claim(getOwn(safeCfg, 'claimNonce')));
        } catch (err) {
          return shadowThenableOnResolvedValue({
            ok: false,
            reason: safeFormatErrorMessage(err) || 'ERR_BRIDGE_CLAIM_FAILED',
          });
        }
      }
    }
    if (!nextHostProfileId && nextHostBridge && nextHostBridge.profileId) {
      nextHostProfileId = nextHostBridge.profileId;
    }
    const nextHostSurface =
      getOwn(safeCfg, 'surface') === HOST_SURFACES.REMOTE_WEB ||
      (typeof nextHostProfileId === 'string' && _StringIndexOf(nextHostProfileId, 'remote') !== -1)
        ? HOST_SURFACES.REMOTE_WEB
        : HOST_SURFACES.DESKTOP;

    hostToken = cfgToken;
    docGenId = nextDocGenId;
    hostProfileId = nextHostProfileId;
    hostVersion = nextHostVersion;
    extraNoTranslateAttributes = nextExtraNoTranslateAttributes;
    uiAnchors = nextUiAnchors;
    hostBridge = nextHostBridge;
    hostSurface = nextHostSurface;

    bootSafeTimers = captureSafeTimers(win);
    styleManager = createStyleManager(doc);
    slotManager = createSlotManager(doc, {
      uiAnchors: getOwn(safeCfg, 'uiAnchors') || {},
      extraNoTranslateAttributes,
      styleManager,
    });
    surfaceGeometry = createSurfaceGeometry(doc, win, {
      uiSurfaces: getOwn(safeCfg, 'uiSurfaces') || {},
      uiAnchors: getOwn(safeCfg, 'uiAnchors') || {},
    });
    placementEngine = createPlacementEngine(doc, win, {
      surfaceGeometry,
      uiAnchors: getOwn(safeCfg, 'uiAnchors') || {},
    });
    const onPortalClaimChange = (claimId, active) => {
      if (hostBridge && typeof hostBridge.setPortalClaim === 'function') {
        try {
          hostBridge.setPortalClaim(claimId, active);
        } catch (err) {
          recordPluginError('host', `portal_claim_failed: ${safeFormatErrorMessage(err)}`);
        }
      }
    };
    regionObserver = createRegionObserver(doc, win, { extraNoTranslateAttributes });
    settingsTabs = createSettingsTabCoordinator();
    const cfgHostLocale = getOwn(safeCfg, 'hostLocale');
    themeAndI18n = createThemeAndI18n(doc, win, {
      initialLocale: typeof cfgHostLocale === 'string' ? cfgHostLocale : null,
      onPersistLocale:
        hostBridge && typeof hostBridge.setHostLocale === 'function'
          ? (nextLocale) => {
              try {
                observeAsyncValue(hostBridge.setHostLocale(nextLocale), undefined, () => undefined);
              } catch (err) {
                recordPluginError('host', `set_host_locale_failed: ${safeFormatErrorMessage(err)}`);
              }
            }
          : null,
    });
    toastManager = createToastAndDialogManager(doc, win, {
      themeAndI18n,
      extraNoTranslateAttributes,
      onPortalClaimChange,
      onError: recordPluginError,
    });
    eventBus = createEventBus({ reportPluginError: recordPluginError });
    storageV3 = createStorageV3(win, { getHostBridge: () => hostBridge, onError: recordPluginError });
    serviceBus = createServiceBus({
      onServiceRegistryChange: (serviceName) => {
        if (serviceName === 'host.statusbar' && statusItemRegistry) {
          statusItemRegistry.syncDelegation();
        }
      },
      onBusError: (ctx, err) => {
        recordPluginError('__service_bus__', `${ctx}: ${safeFormatErrorMessage(err)}`);
      },
    });
    statusItemRegistry = createStatusItemRegistry(doc, win, {
      serviceBus,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
      onError: (ctx, err) => {
        recordPluginError('__status_bar__', `${ctx}: ${safeFormatErrorMessage(err)}`);
      },
    });
    const safeUiAnchors = uiAnchors;
    const conversationExcludeSelectors =
      getOwn(safeUiAnchors, 'conversation-view') && _ArrayIsArray(getOwn(safeUiAnchors, 'conversation-view'))
        ? getOwn(safeUiAnchors, 'conversation-view')
        : [];
    const cfgUiSectionTargets = getOwn(safeCfg, 'uiSectionTargets');
    sectionActionRegistry = createSectionActionRegistry(doc, win, {
      uiSectionTargets: cfgUiSectionTargets && typeof cfgUiSectionTargets === 'object' ? cfgUiSectionTargets : {},
      defaultExcludeAncestorSelectors: conversationExcludeSelectors,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
      onError: (ctx, err) => {
        recordPluginError('__section_action__', `${ctx}: ${safeFormatErrorMessage(err)}`);
      },
    });
    settingsPageCoordinator = createSettingsPageCoordinator({
      settingsTabs,
      openTier2Modal: (pMeta, modalOpts) => {
        const ctxRef = _MapGet(pluginV3Contexts, pMeta.pluginId);
        return ctxRef ? ctxRef.ui.openModal(modalOpts) : null;
      },
      openTier3Modal: (pMeta, modalOpts) => {
        const ctxRef = _MapGet(pluginV3Contexts, pMeta.pluginId);
        return ctxRef ? ctxRef.ui.openModal(modalOpts) : null;
      },
    });
    const cfgSettingsUi = getOwn(safeCfg, 'settingsUi');
    if (
      typeof createHostSettingsUi === 'function' &&
      cfgSettingsUi &&
      typeof cfgSettingsUi === 'object' &&
      hostBridge &&
      typeof hostBridge.getHostAdminState === 'function'
    ) {
      hostSettingsUi = createHostSettingsUi(doc, win, {
        hostBridge,
        settingsUi: cfgSettingsUi,
        excludeAncestorSelectors: conversationExcludeSelectors,
        extraNoTranslateAttributes,
        settingsPageCoordinator,
        themeAndI18n,
        overlayRegistry,
      });
      hostSettingsUi.start();
      if (typeof hostSettingsUi.openHostBridgeSection === 'function') {
        hostBridgeDialogOpener = () => hostSettingsUi.openHostBridgeSection();
      }
    }
    const hasUiGridMerges = applyUiGridMerges(doc, getOwn(safeCfg, 'uiGridMerges'));
    booted = true;
    return shadowThenableOnResolvedValue({
      ok: true,
      alreadyBooted: false,
      docGenId,
      hostProfileId,
      hasBridge: !!hostBridge,
      hasHostSettingsUi: !!hostSettingsUi,
      hasUiGridMerges,
    });
  }

  function addPluginDisposer(pluginId, fn) {
    if (typeof fn !== 'function') return;
    let set = _MapGet(pluginDisposers, pluginId);
    if (!set) {
      set = new _Set();
      _MapSet(pluginDisposers, pluginId, set);
    }
    _SetAdd(set, fn);
  }

  function removePluginDisposer(pluginId, fn) {
    if (typeof fn !== 'function') return;
    const set = _MapGet(pluginDisposers, pluginId);
    if (set) _SetDelete(set, fn);
  }

  function disposePluginInternal(pluginId) {
    if (_SetHas(disposingPlugins, pluginId)) {
      return true;
    }
    _SetAdd(disposingPlugins, pluginId);
    try {
      // Run registered onDispose callbacks BEFORE marking handle disposed so cleanup calls (e.g. removeStyle) succeed cleanly
      const set = _MapGet(pluginDisposers, pluginId);
      if (set) {
        const fns = [];
        _SetForEach(set, (fn) => {
          pushSafeOwn(fns, fn);
        });
        for (let i = 0; i < fns.length; i++) {
          try {
            fns[i]();
          } catch (err) {
            recordPluginError(pluginId, safeFormatErrorMessage(err));
          }
        }
        _SetClear(set);
        _MapDelete(pluginDisposers, pluginId);
      }
      const markers = _MapGet(pluginMarkDisposed, pluginId);
      if (markers) {
        const marks = [];
        _SetForEach(markers, (mark) => {
          pushSafeOwn(marks, mark);
        });
        for (let i = 0; i < marks.length; i++) {
          try {
            marks[i]();
          } catch (err) {
            recordPluginError(pluginId, `dispose_mark_failed: ${safeFormatErrorMessage(err)}`);
          }
        }
        _SetClear(markers);
        _MapDelete(pluginMarkDisposed, pluginId);
      }
      if (slotManager) slotManager.disposePluginSlots(pluginId);
      if (styleManager) styleManager.disposePluginStyles(pluginId);
      if (regionObserver) regionObserver.disposePluginObservers(pluginId);
      if (settingsTabs) settingsTabs.disposePluginTabs(pluginId);
      if (toastManager) toastManager.disposePlugin(pluginId);
      if (statusItemRegistry) statusItemRegistry.disposePlugin(pluginId);
      if (sectionActionRegistry) sectionActionRegistry.disposePlugin(pluginId);
      if (settingsPageCoordinator) settingsPageCoordinator.disposePlugin(pluginId);
      if (serviceBus) serviceBus.disposePlugin(pluginId);
      _MapDelete(pluginTimerCounters, pluginId);
      if (eventBus) eventBus.disposePlugin(pluginId);
      if (storageV3) storageV3.disposePlugin(pluginId);
      _MapDelete(pluginV3Contexts, pluginId);
      _MapDelete(pluginActions, pluginId);
      _MapDelete(pluginTrustLevels, pluginId);
      _SetDelete(pluginSettingsAllowed, pluginId);
      _MapDelete(pluginSettingsSnapshots, pluginId);
      _MapDelete(pluginConfigScopes, pluginId);
      const settingsSubs = _MapGet(pluginSettingsListeners, pluginId);
      if (settingsSubs) {
        _SetClear(settingsSubs);
        _MapDelete(pluginSettingsListeners, pluginId);
      }
      const secretsSubs = _MapGet(pluginSecretsListeners, pluginId);
      if (secretsSubs) {
        _SetClear(secretsSubs);
        _MapDelete(pluginSecretsListeners, pluginId);
      }
      const updateSubs = _MapGet(pluginUpdateListeners, pluginId);
      if (updateSubs) {
        _SetClear(updateSubs);
        _MapDelete(pluginUpdateListeners, pluginId);
      }
      return true;
    } finally {
      _SetDelete(disposingPlugins, pluginId);
    }
  }

  function disposePlugin(pluginId, token) {
    assertHostToken(token);
    return disposePluginInternal(pluginId);
  }

  function dispose(token) {
    assertHostToken(token);
    const pidSet = new _Set();
    const pids = [];
    const collectPid = (_v, pid) => {
      if (!_SetHas(pidSet, pid)) {
        _SetAdd(pidSet, pid);
        pushSafeOwn(pids, pid);
      }
    };
    _MapForEach(pluginV3Contexts, collectPid);
    _MapForEach(pluginDisposers, collectPid);
    for (let i = 0; i < pids.length; i += 1) {
      try {
        disposePluginInternal(pids[i]);
      } catch (err) {
        reportSafeWarn(`kernel:dispose:plugin:${pids[i]}`, err);
      }
    }
    const subsystems = [
      ['toastManager', toastManager],
      ['statusItemRegistry', statusItemRegistry],
      ['sectionActionRegistry', sectionActionRegistry],
      ['settingsPageCoordinator', settingsPageCoordinator],
      ['hostSettingsUi', hostSettingsUi],
      ['eventBus', eventBus],
      ['regionObserver', regionObserver],
      ['themeAndI18n', themeAndI18n],
    ];
    for (let i = 0; i < subsystems.length; i += 1) {
      const name = subsystems[i][0];
      const sub = subsystems[i][1];
      if (sub && typeof sub.dispose === 'function') {
        try {
          sub.dispose();
        } catch (err) {
          reportSafeWarn(`kernel:dispose:${name}`, err);
        }
      }
    }
    _MapClear(overlayHarnessRecords);
    recordedErrors.length = 0;
    _MapClear(pluginDisposers);
    _MapClear(pluginMarkDisposed);
    _MapClear(pluginActions);
    _MapClear(pluginTrustLevels);
    _SetClear(pluginSettingsAllowed);
    _MapClear(pluginSettingsSnapshots);
    _MapClear(pluginSettingsListeners);
    _MapClear(pluginSecretsListeners);
    _MapClear(pluginUpdateListeners);
    _MapClear(pluginConfigScopes);
    _MapClear(pluginV3Contexts);
    _MapClear(pluginTimerCounters);
    _MapClear(stagedHandles);
    booted = false;
    return true;
  }

  function createPluginHandle(pluginMeta, token, initialSettingsSnapshot = null) {
    assertHostToken(token);
    if (!booted) {
      throw new _Error('ERR_KERNEL_NOT_BOOTED');
    }
    if (!pluginMeta || typeof pluginMeta !== 'object') {
      throw new _Error('ERR_INVALID_PLUGIN_META');
    }
    const pluginId = _ObjectHasOwn(pluginMeta, 'pluginId') ? pluginMeta.pluginId : undefined;
    const rawTrustLevel = _ObjectHasOwn(pluginMeta, 'trustLevel') ? pluginMeta.trustLevel : null;
    const effectiveTrustLevel = rawTrustLevel || TRUST_LEVELS.RESTRICTED;
    const rawHasSettingsBridge = _ObjectHasOwn(pluginMeta, 'hasSettingsBridge') ? pluginMeta.hasSettingsBridge : false;
    const hasSettingsBridge = !!(rawHasSettingsBridge && effectiveTrustLevel === TRUST_LEVELS.TRUSTED);
    const scopeMap = new _Map();
    const declaredConfigScopes = [];
    const rawHasConfigBridge = _ObjectHasOwn(pluginMeta, 'hasConfigBridge') ? pluginMeta.hasConfigBridge : false;
    const rawConfigScopes = _ObjectHasOwn(pluginMeta, 'configScopes') ? pluginMeta.configScopes : null;
    if (rawHasConfigBridge && effectiveTrustLevel === TRUST_LEVELS.TRUSTED && _ArrayIsArray(rawConfigScopes)) {
      for (let i = 0; i < rawConfigScopes.length; i += 1) {
        if (!_ObjectHasOwn(rawConfigScopes, i)) continue;
        const s = rawConfigScopes[i];
        if (!s || typeof s !== 'object') continue;
        const scopeId = _ObjectHasOwn(s, 'scopeId') ? s.scopeId : null;
        if (typeof scopeId !== 'string' || !scopeId) continue;
        const rawAccess = _ObjectHasOwn(s, 'access') ? s.access : null;
        const access = rawAccess === ACCESS_MODES.READ_WRITE ? ACCESS_MODES.READ_WRITE : ACCESS_MODES.READ_ONLY;
        const rawMaxBytes = _ObjectHasOwn(s, 'maxBytes') ? s.maxBytes : _NumberNaN;
        const maxBytes = _NumberIsFinite(rawMaxBytes) ? rawMaxBytes : 262144;
        const scopeSpec = {};
        defineSafeOwnProp(scopeSpec, 'scopeId', scopeId);
        defineSafeOwnProp(scopeSpec, 'access', access);
        defineSafeOwnProp(scopeSpec, 'maxBytes', maxBytes);
        const displayPath = _ObjectHasOwn(s, 'displayPath') ? s.displayPath : null;
        if (typeof displayPath === 'string' && displayPath) {
          defineSafeOwnProp(scopeSpec, 'displayPath', displayPath);
        }
        const supportsRefresh = _ObjectHasOwn(s, 'supportsRefresh') ? s.supportsRefresh : null;
        if (typeof supportsRefresh === 'boolean') {
          defineSafeOwnProp(scopeSpec, 'supportsRefresh', supportsRefresh);
        }
        const supportsBackups = _ObjectHasOwn(s, 'supportsBackups') ? s.supportsBackups : null;
        if (typeof supportsBackups === 'boolean') {
          defineSafeOwnProp(scopeSpec, 'supportsBackups', supportsBackups);
        }
        const rawActions = _ObjectHasOwn(s, 'actions') ? s.actions : null;
        if (_ArrayIsArray(rawActions)) {
          defineSafeOwnProp(scopeSpec, 'actions', deepFreezeClone(rawActions));
        }
        const frozenEntry = _ObjectFreeze(scopeSpec);
        _MapSet(scopeMap, scopeId, frozenEntry);
        pushSafeOwn(declaredConfigScopes, frozenEntry);
      }
    }
    const frozenConfigScopes = _ObjectFreeze(declaredConfigScopes);
    const hasConfigBridge = frozenConfigScopes.length > 0;
    let disposed = false;

    _MapSet(pluginTrustLevels, pluginId, effectiveTrustLevel);

    if (hasSettingsBridge) {
      _SetAdd(pluginSettingsAllowed, pluginId);
      _MapSet(
        pluginSettingsSnapshots,
        pluginId,
        initialSettingsSnapshot && typeof initialSettingsSnapshot === 'object'
          ? deepFreezeClone(initialSettingsSnapshot)
          : null
      );
    }
    if (hasConfigBridge) {
      _MapSet(pluginConfigScopes, pluginId, scopeMap);
    }

    let markers = _MapGet(pluginMarkDisposed, pluginId);
    if (!markers) {
      markers = new _Set();
      _MapSet(pluginMarkDisposed, pluginId, markers);
    }
    _SetAdd(markers, () => {
      disposed = true;
    });

    const assertActive = () => {
      if (disposed) throw new _Error(`ERR_PLUGIN_HANDLE_DISPOSED:${pluginId}`);
    };

    const resolveActionLabel = (a) => {
      if (a && typeof a.getLabel === 'function') {
        try {
          const dyn = a.getLabel();
          if (typeof dyn === 'string' && dyn) return dyn;
        } catch (err) {
          recordPluginError('host', `action_label_failed: ${safeFormatErrorMessage(err)}`);
        }
      }
      return a ? a.label : '';
    };

    const registerCommand = (actionId, spec) => {
      assertActive();
      if (!actionId || typeof actionId !== 'string') throw new _Error('ERR_INVALID_ACTION_ID');
      let map = _MapGet(pluginActions, pluginId);
      if (!map) {
        map = new _Map();
        _MapSet(pluginActions, pluginId, map);
      }
      const rawLabel = getOwn(spec, 'label');
      const rawGetLabel = getOwn(spec, 'getLabel');
      const rawRun = getOwn(spec, 'run');
      const entry = {
        pluginId,
        actionId,
        label: _String(rawLabel || actionId),
        getLabel: typeof rawGetLabel === 'function' ? rawGetLabel : null,
        run: typeof rawRun === 'function' ? rawRun : null,
      };
      _MapSet(map, actionId, entry);
      let unbindShortcut = null;
      const combo = parseCommandShortcut(getOwn(spec, 'shortcut'));
      if (combo && win && typeof win.addEventListener === 'function') {
        const keyDomPrims = MODULE_DOM_PRIMORDIALS.hasNativeDom ? MODULE_DOM_PRIMORDIALS : captureDomPrimordials(win);
        const onKey = (ev) => {
          if (disposed || !isTrustedUiEvent(ev, win, keyDomPrims)) return;
          if (
            readEventModifierSafe(ev, 'isComposing', keyDomPrims.keyIsComposingGet) ||
            readEventPropSafe(ev, 'keyCode', keyDomPrims.keyKeyCodeGet, 0) === 229 ||
            readEventModifierSafe(ev, 'defaultPrevented', keyDomPrims.eventDefaultPreventedGet)
          ) {
            return;
          }
          const rawKey = readEventPropSafe(ev, 'key', keyDomPrims.keyKeyGet, '');
          const k = typeof rawKey === 'string' ? _StringToLowerCase(rawKey) : '';
          if (k !== combo.key) return;
          if (
            readEventModifierSafe(ev, 'ctrlKey', keyDomPrims.keyCtrlKeyGet) !== combo.ctrl ||
            readEventModifierSafe(ev, 'shiftKey', keyDomPrims.keyShiftKeyGet) !== combo.shift ||
            readEventModifierSafe(ev, 'altKey', keyDomPrims.keyAltKeyGet) !== combo.alt ||
            readEventModifierSafe(ev, 'metaKey', keyDomPrims.keyMetaKeyGet) !== combo.meta
          ) {
            return;
          }
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof entry.run === 'function') {
            try {
              entry.run();
            } catch (err) {
              recordPluginError(pluginId, safeFormatErrorMessage(err));
            }
          }
        };
        win.addEventListener('keydown', onKey, false);
        unbindShortcut = () => {
          if (typeof win.removeEventListener === 'function') {
            try {
              win.removeEventListener('keydown', onKey, false);
            } catch (err) {
              recordPluginError(pluginId, `shortcut_unbind_failed: ${safeFormatErrorMessage(err)}`);
            }
          }
        };
        addPluginDisposer(pluginId, unbindShortcut);
      }
      const cleanup = () => {
        if (_MapGet(map, actionId) === entry) {
          _MapDelete(map, actionId);
        }
        if (typeof unbindShortcut === 'function') {
          removePluginDisposer(pluginId, unbindShortcut);
          unbindShortcut();
          unbindShortcut = null;
        }
      };
      return _ObjectFreeze({
        update(patch) {
          if (disposed || !patch || typeof patch !== 'object') return;
          const pLabel = getOwn(patch, 'label');
          const pGetLabel = getOwn(patch, 'getLabel');
          const pRun = getOwn(patch, 'run');
          if (typeof pLabel === 'string' && pLabel) entry.label = _String(pLabel);
          if (pGetLabel !== undefined) entry.getLabel = typeof pGetLabel === 'function' ? pGetLabel : null;
          if (typeof pRun === 'function') entry.run = pRun;
        },
        unregister: cleanup,
        dispose: cleanup,
      });
    };

    const listCommands = () => {
      assertActive();
      const out = [];
      _MapForEach(pluginActions, (map) => {
        _MapForEach(map, (a) => {
          const ownerTrust = _MapGet(pluginTrustLevels, a.pluginId) || TRUST_LEVELS.RESTRICTED;
          if (effectiveTrustLevel !== TRUST_LEVELS.TRUSTED && ownerTrust === TRUST_LEVELS.TRUSTED && a.pluginId !== pluginId) {
            return;
          }
          const cmdItem = {};
          defineSafeOwnProp(cmdItem, 'pluginId', a.pluginId);
          defineSafeOwnProp(cmdItem, 'actionId', a.actionId);
          defineSafeOwnProp(cmdItem, 'label', resolveActionLabel(a));
          pushSafeOwn(out, cmdItem);
        });
      });
      return out;
    };

    const invokeCommand = (targetPluginId, actionId, ...args) => {
      assertActive();
      const targetTrust = _MapGet(pluginTrustLevels, targetPluginId) || TRUST_LEVELS.RESTRICTED;
      if (effectiveTrustLevel !== TRUST_LEVELS.TRUSTED && targetTrust === TRUST_LEVELS.TRUSTED && targetPluginId !== pluginId) {
        throw new _Error(`ERR_ACTION_TRUST_FORBIDDEN:${targetPluginId}:${actionId}`);
      }
      const map = _MapGet(pluginActions, targetPluginId);
      const a = map && _MapGet(map, actionId);
      if (!a || !a.run) throw new _Error(`ERR_ACTION_NOT_FOUND:${targetPluginId}:${actionId}`);
      return _ReflectApply(a.run, undefined, args);
    };

    const readConfigScope = (scopeId) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      if (!boundScopes || !_MapHas(boundScopes, scopeId)) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.readConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_UNAVAILABLE'));
      }
      return safeResolveAndThen(hostBridge.readConfigScope(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return deepFreezeClone(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            status: CONFIG_SNAPSHOT_STATUSES.ERROR,
            data: null,
            rawText: null,
            sha256: null,
            reason: 'ERR_CONFIG_READ_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_READ_FAILED' })),
          })
        );
      });
    };

    const serializeConfigWritePayload = (nextDataOrRawJson) => {
      if (typeof nextDataOrRawJson === 'string') return { ok: true, rawJson: nextDataOrRawJson };
      if (!nextDataOrRawJson || typeof nextDataOrRawJson !== 'object' || _ArrayIsArray(nextDataOrRawJson)) {
        return { ok: false, errorCode: 'ERR_CONFIG_MUST_BE_OBJECT' };
      }
      try {
        const rawJson = safeJsonStringify(sanitizeJsonPayload(nextDataOrRawJson));
        if (typeof rawJson !== 'string') return { ok: false, errorCode: 'ERR_CONFIG_INVALID_JSON' };
        return { ok: true, rawJson };
      } catch (err) {
        const msg = safeFormatErrorMessage(err) || 'ERR_CONFIG_INVALID_JSON';
        if (msg === CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY) return { ok: false, errorCode: 'ERR_CONFIG_UNSAFE_PROTO_KEY' };
        if (msg === CORE_ERROR_CODES.SETTINGS_INVALID_JSON) return { ok: false, errorCode: 'ERR_CONFIG_INVALID_JSON' };
        return { ok: false, errorCode: msg };
      }
    };

    const buildConfigWriteForwardOpts = (opts) => {
      const forwardOpts = _ObjectCreate(null);
      if (!opts || typeof opts !== 'object' || !_ObjectHasOwn(opts, 'expectedSha256') || opts.expectedSha256 === undefined) {
        return { ok: true, forwardOpts };
      }
      if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
        return { ok: false, errorCode: 'ERR_INVALID_EXPECTED_SHA256' };
      }
      defineSafeOwnProp(forwardOpts, 'expectedSha256', opts.expectedSha256);
      return { ok: true, forwardOpts };
    };

    const normalizeConfigWriteResult = (res) => {
      if (res && typeof res === 'object') return deepFreezeClone(res);
      return _ObjectFreeze(
        shadowThenableOnResolvedValue({
          ok: false,
          reason: 'ERR_CONFIG_WRITE_FAILED',
          currentSha256: null,
          snapshot: null,
          diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_WRITE_FAILED' })),
        })
      );
    };

    const writeConfigScope = (scopeId, nextDataOrRawJson, opts) => {
      assertActive();
      if (!hasConfigBridge) return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      if (typeof scopeId !== 'string' || !scopeId) return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      if (scopeEntry.access !== ACCESS_MODES.READ_WRITE) return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      if (!hostBridge || typeof hostBridge.writeConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_UNAVAILABLE'));
      }
      const payload = serializeConfigWritePayload(nextDataOrRawJson);
      if (!payload.ok) return makeRejectedPromise(new _Error(payload.errorCode));
      const optsCheck = buildConfigWriteForwardOpts(opts);
      if (!optsCheck.ok) return makeRejectedPromise(new _Error(optsCheck.errorCode));
      return safeResolveAndThen(
        hostBridge.writeConfigScope(pluginId, scopeId, payload.rawJson, optsCheck.forwardOpts),
        normalizeConfigWriteResult
      );
    };

    const refreshConfigScope = (scopeId) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (scopeEntry.access !== ACCESS_MODES.READ_WRITE) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.refreshConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_REFRESH_UNAVAILABLE'));
      }
      return safeResolveAndThen(hostBridge.refreshConfigScope(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return deepFreezeClone(res);
        }
        const diag = deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_REFRESH_REQUEST_FAILED' }));
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            hostRefreshed: false,
            hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
            hostRefreshDiagnostic: diag,
            reason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
            diagnostic: diag,
          })
        );
      });
    };

    const invokeConfigAction = (scopeId, actionId, actionPayload) => {
      assertActive();
      if (!hasConfigBridge) {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED'));
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID'));
      }
      if (typeof actionId !== 'string' || !actionId) {
        return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_ACTION_ID'));
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.invokeConfigAction !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_ACTION_UNAVAILABLE'));
      }
      let cleanPayload = {};
      if (actionPayload !== undefined && actionPayload !== null) {
        if (typeof actionPayload !== 'object' || _ArrayIsArray(actionPayload)) {
          return makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_ACTION_PAYLOAD'));
        }
        try {
          cleanPayload = sanitizeJsonPayload(actionPayload);
        } catch (err) {
          const msg = safeFormatErrorMessage(err) || 'ERR_INVALID_CONFIG_ACTION_PAYLOAD';
          return makeRejectedPromise(new _Error(msg));
        }
      }
      return safeResolveAndThen(hostBridge.invokeConfigAction(pluginId, scopeId, actionId, cleanPayload), (res) => {
        if (res && typeof res === 'object') {
          return deepFreezeClone(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            actionId,
            reason: 'ERR_CONFIG_ACTION_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_ACTION_FAILED' })),
          })
        );
      });
    };

    const resolveRwConfigBridgeScope = (scopeId, bridgeMethod, unavailableErr) => {
      assertActive();
      if (!hasConfigBridge) {
        return { err: makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_NOT_DECLARED')) };
      }
      if (typeof scopeId !== 'string' || !scopeId) {
        return { err: makeRejectedPromise(new _Error('ERR_INVALID_CONFIG_SCOPE_ID')) };
      }
      const boundScopes = _MapGet(pluginConfigScopes, pluginId);
      const scopeEntry = boundScopes ? _MapGet(boundScopes, scopeId) : null;
      if (!scopeEntry) {
        return { err: makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_NOT_DECLARED:${scopeId}`)) };
      }
      if (scopeEntry.access !== ACCESS_MODES.READ_WRITE) {
        return { err: makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`)) };
      }
      if (!hostBridge || typeof hostBridge[bridgeMethod] !== 'function') {
        return { err: makeRejectedPromise(new _Error(unavailableErr)) };
      }
      return { err: null };
    };

    const listConfigBackups = (scopeId) => {
      const guard = resolveRwConfigBridgeScope(scopeId, 'listConfigBackups', 'ERR_CONFIG_BACKUPS_UNAVAILABLE');
      if (guard.err !== null) return guard.err;
      return safeResolveAndThen(hostBridge.listConfigBackups(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return deepFreezeClone(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            backups: _ObjectFreeze([]),
            reason: 'ERR_CONFIG_BACKUP_LIST_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_LIST_FAILED' })),
          })
        );
      });
    };

    const restoreConfigBackup = (scopeId, opts = {}) => {
      const guard = resolveRwConfigBridgeScope(scopeId, 'restoreConfigBackup', 'ERR_CONFIG_BACKUPS_UNAVAILABLE');
      if (guard.err !== null) return guard.err;
      const forwardOpts = _ObjectCreate(null);
      if (opts && typeof opts === 'object') {
        if (_ObjectHasOwn(opts, 'backupFileName') && typeof opts.backupFileName === 'string' && _StringTrim(opts.backupFileName)) {
          defineSafeOwnProp(forwardOpts, 'backupFileName', _StringTrim(opts.backupFileName));
        }
        if (_ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
          if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
            return makeRejectedPromise(new _Error('ERR_INVALID_EXPECTED_SHA256'));
          }
          defineSafeOwnProp(forwardOpts, 'expectedSha256', opts.expectedSha256);
        }
      }
      return safeResolveAndThen(hostBridge.restoreConfigBackup(pluginId, scopeId, forwardOpts), (res) => {
        if (res && typeof res === 'object') {
          return deepFreezeClone(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_CONFIG_BACKUP_RESTORE_FAILED',
            currentSha256: null,
            snapshot: null,
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_RESTORE_FAILED' })),
          })
        );
      });
    };

    const onSecretsChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_SECRETS_LISTENER');
      }
      let subs = _MapGet(pluginSecretsListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginSecretsListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        removePluginDisposer(pluginId, unsub);
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const emitSecretsChangeFn = (action, key) => {
      const subs = _MapGet(pluginSecretsListeners, pluginId);
      if (!subs || _SetSize(subs) === 0) return;
      const ev = _ObjectFreeze(shadowThenableOnResolvedValue({ action, key }));
      const cbs = [];
      _SetForEach(subs, (cb) => {
        pushSafeOwn(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        try {
          cbs[i](ev);
        } catch (err) {
          recordPluginError(pluginId, safeFormatErrorMessage(err));
        }
      }
    };

    const onUpdateStatusChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_UPDATE_LISTENER');
      }
      let subs = _MapGet(pluginUpdateListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginUpdateListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        removePluginDisposer(pluginId, unsub);
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const openHostBridgeDialogFn = () => {
      assertActive();
      if (typeof hostBridgeDialogOpener !== 'function') {
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
          })
        );
      }
      try {
        const opened = hostBridgeDialogOpener();
        return opened === false
          ? _ObjectFreeze(
              shadowThenableOnResolvedValue({
                ok: false,
                reason: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE',
                diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE' })),
              })
            )
          : _ObjectFreeze(shadowThenableOnResolvedValue({ ok: true, reason: null }));
      } catch (_e) {
        reportSafeWarn('kernel:openHostBridgeDialog', _e);
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_HOST_BRIDGE_DIALOG_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_HOST_BRIDGE_DIALOG_FAILED' })),
          })
        );
      }
    };

    const addManagedListenerFn = (target, type, listener, opts) => {
      assertActive();
      if (!target || typeof target.addEventListener !== 'function') {
        throw new _Error('ERR_INVALID_EVENT_TARGET');
      }
      const safeListener = (ev) => {
        if (disposed) return;
        try {
          const ret = listener(ev);
          observeAsyncValue(ret, undefined, (err) => {
            recordPluginError(pluginId, safeFormatErrorMessage(err));
            return undefined;
          });
        } catch (err) {
          recordPluginError(pluginId, safeFormatErrorMessage(err));
        }
      };
      target.addEventListener(type, safeListener, opts);
      let removed = false;
      const remove = () => {
        if (removed) return;
        removed = true;
        removePluginDisposer(pluginId, remove);
        if (typeof target.removeEventListener === 'function') {
          try {
            target.removeEventListener(type, safeListener, opts);
          } catch (err) {
            recordPluginError(pluginId, `listener_remove_failed: ${safeFormatErrorMessage(err)}`);
          }
        }
      };
      addPluginDisposer(pluginId, remove);
      return remove;
    };

    const runSafeFn = (fn) => {
      if (disposed || typeof fn !== 'function') return undefined;
      try {
        const ret = fn();
        const obs = observeAsyncValue(ret, undefined, (err) => {
          recordPluginError(pluginId, safeFormatErrorMessage(err));
          return undefined;
        });
        return obs.isAsync ? obs.promise : ret;
      } catch (err) {
        recordPluginError(pluginId, safeFormatErrorMessage(err));
        return undefined;
      }
    };

    const disposeSelfFn = () => {
      if (disposed) return;
      disposePluginInternal(pluginId);
    };

    const isIgnoredFn = (nodeOrEvent, opts) =>
      isElementInsideIgnored(nodeOrEvent, {
        extraNoTranslateAttributes,
        ignoreElements: getOwn(opts, 'ignoreElements') || [],
      });

    const getSettingsFn = () => {
      assertActive();
      if (!hasSettingsBridge) return null;
      return _MapGet(pluginSettingsSnapshots, pluginId) || null;
    };

    const onSettingsChangeFn = (callback) => {
      assertActive();
      if (typeof callback !== 'function') {
        throw new _Error('ERR_INVALID_SETTINGS_CALLBACK');
      }
      if (!hasSettingsBridge) {
        throw new _Error('ERR_SETTINGS_BRIDGE_NOT_DECLARED');
      }
      let subs = _MapGet(pluginSettingsListeners, pluginId);
      if (!subs) {
        subs = new _Set();
        _MapSet(pluginSettingsListeners, pluginId, subs);
      }
      _SetAdd(subs, callback);
      const unsub = () => {
        removePluginDisposer(pluginId, unsub);
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const normalizeSaveSettingsResult = (res) => {
      if (res && typeof res === 'object') {
        const resOk = _ObjectHasOwn(res, 'ok') ? res.ok : false;
        const resSnap = _ObjectHasOwn(res, 'snapshot') ? res.snapshot : null;
        if (resOk === true && resSnap && typeof resSnap === 'object') {
          return _ObjectFreeze(
            shadowThenableOnResolvedValue({ ok: true, reason: null, snapshot: deepFreezeClone(resSnap) })
          );
        }
        const reason = _ObjectHasOwn(res, 'reason') && res.reason ? res.reason : 'ERR_SETTINGS_SAVE_FAILED';
        const diag =
          _ObjectHasOwn(res, 'diagnostic') && res.diagnostic && typeof res.diagnostic === 'object'
            ? deepFreezeDiagnostic(res.diagnostic)
            : null;
        return _ObjectFreeze(shadowThenableOnResolvedValue({ ok: false, reason, snapshot: null, diagnostic: diag }));
      }
      return _ObjectFreeze(
        shadowThenableOnResolvedValue({
          ok: false,
          reason: 'ERR_SETTINGS_SAVE_FAILED',
          snapshot: null,
          diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_SETTINGS_SAVE_FAILED' })),
        })
      );
    };

    const saveSettingsFn = (nextData) => {
      assertActive();
      if (!hasSettingsBridge) return makeRejectedPromise(new _Error('ERR_SETTINGS_BRIDGE_NOT_DECLARED'));
      if (!nextData || typeof nextData !== 'object' || _ArrayIsArray(nextData)) {
        return makeRejectedPromise(new _Error(CORE_ERROR_CODES.SETTINGS_MUST_BE_OBJECT));
      }
      if (!hostBridge || typeof hostBridge.saveSettings !== 'function') {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_SAVE_UNAVAILABLE'));
      }
      let rawJson;
      try {
        rawJson = safeJsonStringify(sanitizeJsonPayload(nextData));
      } catch (err) {
        return makeRejectedPromise(new _Error(safeFormatErrorMessage(err) || CORE_ERROR_CODES.SETTINGS_INVALID_JSON));
      }
      if (typeof rawJson !== 'string') return makeRejectedPromise(new _Error(CORE_ERROR_CODES.SETTINGS_INVALID_JSON));
      return safeResolveAndThen(hostBridge.saveSettings(pluginId, rawJson), normalizeSaveSettingsResult);
    };

    const v3Context = createAddonContextV3({
      doc,
      win,
      pluginMeta,
      surface: hostSurface,
      hostVersion,
      uiAnchors,
      hostBridge,
      onPluginError: (detail) => recordPluginError(pluginId, detail),
      extraNoTranslateAttributes,
      styleManager,
      slotManager,
      surfaceGeometry,
      placementEngine,
      regionObserver,
      themeAndI18n,
      toastManager,
      statusItemRegistry,
      sectionActionRegistry,
      settingsPageCoordinator,
      serviceBus,
      eventBus,
      storageV3,
      registerCommand,
      listCommands,
      invokeCommand,
      isElementInsideIgnored: isIgnoredFn,
      readConfigScope,
      writeConfigScope,
      refreshConfigScope,
      invokeConfigAction,
      listConfigBackups,
      restoreConfigBackup,
      hasConfigBridge,
      frozenConfigScopes,
      hasSettingsBridge,
      getSettings: getSettingsFn,
      onSettingsChange: onSettingsChangeFn,
      saveSettings: saveSettingsFn,
      onSecretsChange: onSecretsChangeFn,
      emitSecretsChange: emitSecretsChangeFn,
      onUpdateStatusChange: onUpdateStatusChangeFn,
      openHostBridgeDialog: openHostBridgeDialogFn,
      assertActive,
      addDisposer: (fn) => addPluginDisposer(pluginId, fn),
      removeDisposer: (fn) => removePluginDisposer(pluginId, fn),
      disposeSelf: disposeSelfFn,
      runSafe: runSafeFn,
      addManagedListener: addManagedListenerFn,
      safeTimers: bootSafeTimers,
      overlayRegistry,
      onRegisterTimerCounter: (counterFn) => {
        if (typeof counterFn === 'function') _MapSet(pluginTimerCounters, pluginId, counterFn);
      },
    });
    _MapSet(pluginV3Contexts, pluginId, v3Context);

    return v3Context;
  }

  function stagePluginHandle(pluginMeta, token, initialSettingsSnapshot = null, initialStorageSnapshot = null) {
    assertHostToken(token);
    if (!booted) {
      throw new _Error('ERR_KERNEL_NOT_BOOTED');
    }
    if (
      storageV3 &&
      typeof storageV3.hydrateBucket === 'function' &&
      initialStorageSnapshot &&
      typeof initialStorageSnapshot === 'object' &&
      !_ArrayIsArray(initialStorageSnapshot)
    ) {
      const permsMeta =
        pluginMeta && _ObjectHasOwn(pluginMeta, 'permissions') && pluginMeta.permissions && typeof pluginMeta.permissions === 'object'
          ? pluginMeta.permissions
          : null;
      const storagePerm =
        permsMeta && _ObjectHasOwn(permsMeta, 'storage') && permsMeta.storage && typeof permsMeta.storage === 'object'
          ? permsMeta.storage
          : null;
      const isoMeta =
        pluginMeta && _ObjectHasOwn(pluginMeta, 'isolation') && pluginMeta.isolation && typeof pluginMeta.isolation === 'object'
          ? pluginMeta.isolation
          : null;
      const ownPluginId = pluginMeta && _ObjectHasOwn(pluginMeta, 'pluginId') ? pluginMeta.pluginId : undefined;
      const storageNs =
        (storagePerm && _ObjectHasOwn(storagePerm, 'namespace') && typeof storagePerm.namespace === 'string' && storagePerm.namespace) ||
        (isoMeta && _ObjectHasOwn(isoMeta, 'storageNamespace') && typeof isoMeta.storageNamespace === 'string' && isoMeta.storageNamespace) ||
        ownPluginId;
      storageV3.hydrateBucket(ownPluginId, initialStorageSnapshot, storageNs);
    }
    const handle = createPluginHandle(pluginMeta, token, initialSettingsSnapshot);
    const stagedPluginId =
      pluginMeta && typeof pluginMeta === 'object' && _ObjectHasOwn(pluginMeta, 'pluginId') ? pluginMeta.pluginId : undefined;
    const runNonce = generateRunNonce();
    _MapSet(stagedHandles, runNonce, { pluginId: stagedPluginId, handle });
    return shadowThenableOnResolvedValue({ ok: true, runNonce });
  }

  function pushPluginSettings(pluginId, snapshot, token) {
    assertHostToken(token);
    if (!booted) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_NOT_BOOTED', delivered: 0 });
    }
    if (!_SetHas(pluginSettingsAllowed, pluginId)) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', delivered: 0 });
    }
    const frozen = snapshot && typeof snapshot === 'object' ? deepFreezeClone(snapshot) : null;
    _MapSet(pluginSettingsSnapshots, pluginId, frozen);
    const subs = _MapGet(pluginSettingsListeners, pluginId);
    if (!subs || _SetSize(subs) === 0) {
      return shadowThenableOnResolvedValue({ ok: true, delivered: 0 });
    }
    const cbs = [];
    _SetForEach(subs, (cb) => {
      pushSafeOwn(cbs, cb);
    });
    let delivered = 0;
    for (let i = 0; i < cbs.length; i++) {
      delivered += 1;
      try {
        const ret = cbs[i](frozen);
        observeAsyncValue(ret, undefined, (err) => {
          recordPluginError(pluginId, safeFormatErrorMessage(err));
          return undefined;
        });
      } catch (err) {
        recordPluginError(pluginId, safeFormatErrorMessage(err));
      }
    }
    return shadowThenableOnResolvedValue({ ok: true, delivered });
  }

  function consumeStagedHandle(runNonce) {
    if (typeof runNonce !== 'string' || !_MapHas(stagedHandles, runNonce)) {
      throw new _Error('ERR_INVALID_OR_CONSUMED_RUN_NONCE');
    }
    const entry = _MapGet(stagedHandles, runNonce);
    _MapDelete(stagedHandles, runNonce);
    return entry.handle;
  }

  // Primordial-captured modular CJS bundle loader immune to prototype, Symbol.iterator, and Promise pollution.
  function runStagedModuleBundle(runNonce, registerModulesFn, entryKey) {
    if (typeof runNonce !== 'string' || !_MapHas(stagedHandles, runNonce)) {
      throw new _Error('ERR_INVALID_OR_CONSUMED_RUN_NONCE');
    }
    const entry = _MapGet(stagedHandles, runNonce);
    _MapDelete(stagedHandles, runNonce);
    const { pluginId, handle } = entry;
    const failPlugin = (err) => {
      const detail = safeFormatErrorMessage(err);
      try {
        disposePluginInternal(pluginId);
      } catch (disposeErr) {
        reportSafeWarn('kernel:disposePluginInternal', disposeErr);
      }
      try {
        recordPluginError(pluginId, detail);
      } catch (reportErr) {
        reportSafeWarn('kernel:reportPluginError', reportErr);
      }
      return shadowThenableOnResolvedValue({ ok: false, error: detail });
    };
    if (typeof registerModulesFn !== 'function') {
      return failPlugin(new _Error('ERR_PLUGIN_RUNNER_REQUIRED'));
    }
    if (!isSafeBundleModuleKey(entryKey) || !isJsBundleKey(entryKey)) {
      return failPlugin(new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${_String(entryKey)}`));
    }

    const jsModules = new _Map();
    const jsonModules = new _Map();
    let sealed = false;
    let registeredCount = 0;

    const assertMutableRegistry = (key) => {
      if (sealed) {
        throw new _Error('ERR_BUNDLE_REGISTRY_SEALED');
      }
      if (!isSafeBundleModuleKey(key)) {
        throw new _Error(`ERR_BUNDLE_SYNTAX_INVALID:${_String(key)}`);
      }
      if (hasBundleModule(jsModules, jsonModules, key)) {
        throw new _Error(`ERR_BUNDLE_DUPLICATE_MODULE:${key}`);
      }
      if (registeredCount >= MAX_BUNDLE_MODULES) {
        throw new _Error('ERR_BUNDLE_FILE_LIMIT_EXCEEDED');
      }
    };

    const defineJs = (key, factory) => {
      assertMutableRegistry(key);
      if (!isJsBundleKey(key) || typeof factory !== 'function') {
        throw new _Error(`ERR_BUNDLE_SYNTAX_INVALID:${key}`);
      }
      _MapSet(jsModules, key, factory);
      registeredCount += 1;
    };

    const defineJson = (key, rawJson) => {
      assertMutableRegistry(key);
      if (!_StringEndsWith(_StringToLowerCase(key), '.json') || typeof rawJson !== 'string') {
        throw new _Error(`ERR_BUNDLE_SYNTAX_INVALID:${key}`);
      }
      _MapSet(jsonModules, key, rawJson);
      registeredCount += 1;
    };

    try {
      try {
        _ReflectApply(registerModulesFn, undefined, [defineJs, defineJson]);
      } finally {
        sealed = true;
      }
      if (!_MapHas(jsModules, entryKey)) {
        return failPlugin(new _Error(`ERR_BUNDLE_MODULE_NOT_FOUND:${entryKey}`));
      }
      const loadModule = createBundleModuleLoader(jsModules, jsonModules);
      const entryExports = loadModule(entryKey);
      const activation = resolveEntryActivationFn(entryExports);
      if (!activation) {
        return failPlugin(new _Error('ERR_PLUGIN_RUNNER_REQUIRED'));
      }
      const ret = _ReflectApply(activation.fn, activation.thisArg, [handle]);
      const obs = observeAsyncValue(
        ret,
        () => shadowThenableOnResolvedValue({ ok: true }),
        (asyncErr) => failPlugin(asyncErr)
      );
      if (obs.isAsync) {
        return obs.promise;
      }
      return shadowThenableOnResolvedValue({ ok: true });
    } catch (syncErr) {
      return failPlugin(syncErr);
    }
  }

  function clearStagedHandle(runNonce, token) {
    assertHostToken(token);
    if (typeof runNonce !== 'string') return false;
    return _MapDelete(stagedHandles, runNonce);
  }

  function selectSettingsTab(pluginId, tabId, token) {
    assertHostToken(token);
    if (!booted || !settingsTabs || typeof settingsTabs.selectTab !== 'function') {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' });
    }
    const res = settingsTabs.selectTab(pluginId, tabId);
    const resOk = res && typeof res === 'object' ? getOwn(res, 'ok') : undefined;
    const resReason = res && typeof res === 'object' ? getOwn(res, 'reason') : undefined;
    const resError = res && typeof res === 'object' ? getOwn(res, 'error') : undefined;
    const resResult = res && typeof res === 'object' ? getOwn(res, 'result') : undefined;
    if (resOk === false && resReason === 'ERR_SETTINGS_TAB_SELECT_FAILED') {
      recordPluginError(pluginId, resError || resReason);
    } else if (resOk === true && resResult !== undefined) {
      observeAsyncValue(resResult, undefined, (err) => {
        recordPluginError(pluginId, safeFormatErrorMessage(err));
        return undefined;
      });
    }
    return shadowThenableDeep(res);
  }

  function listHostActions(token) {
    assertHostToken(token);
    const out = [];
    _MapForEach(pluginActions, (map) => {
      _MapForEach(map, (a) => {
        const item = {};
        defineSafeOwnProp(item, 'pluginId', a.pluginId);
        defineSafeOwnProp(item, 'actionId', a.actionId);
        let resolvedLabel = a.label;
        if (typeof a.getLabel === 'function') {
          try {
            const dynLabel = a.getLabel();
            resolvedLabel = _String(dynLabel || a.label);
          } catch (labelErr) {
            recordPluginError(a.pluginId, safeFormatErrorMessage(labelErr));
            resolvedLabel = a.label;
          }
        }
        defineSafeOwnProp(item, 'label', resolvedLabel);
        defineSafeOwnProp(item, 'runnable', typeof a.run === 'function');
        pushSafeOwn(out, item);
      });
    });
    return shadowThenableDeep(out);
  }

  function invokeHostAction(targetPluginId, actionId, args, token) {
    assertHostToken(token);
    if (typeof targetPluginId !== 'string' || !targetPluginId || typeof actionId !== 'string' || !actionId) {
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_ACTION_NOT_FOUND' });
    }
    const map = _MapGet(pluginActions, targetPluginId);
    const a = map && _MapGet(map, actionId);
    if (!a || typeof a.run !== 'function') {
      return shadowThenableOnResolvedValue({ ok: false, reason: `ERR_ACTION_NOT_FOUND:${targetPluginId}:${actionId}` });
    }
    const safeArgs = [];
    if (_ArrayIsArray(args)) {
      for (let i = 0; i < args.length; i += 1) {
        defineSafeOwnProp(safeArgs, i, _ObjectHasOwn(args, i) ? args[i] : undefined);
      }
    }
    try {
      const result = _ReflectApply(a.run, undefined, safeArgs);
      const obs = observeAsyncValue(result, undefined, (err) => {
        recordPluginError(targetPluginId, safeFormatErrorMessage(err));
        return undefined;
      });
      return shadowThenableOnResolvedValue({
        ok: true,
        reason: null,
        result: obs.isAsync ? obs.promise : shadowThenableDeep(result),
      });
    } catch (err) {
      const detail = safeFormatErrorMessage(err);
      recordPluginError(targetPluginId, detail);
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_ACTION_EXEC_FAILED', error: detail });
    }
  }

  function pushUpdateStatus(payload, token) {
    assertHostToken(token);
    if (!booted) return 0;
    const rawPayloadState = getOwn(payload, 'state');
    const rawState = rawPayloadState && typeof rawPayloadState === 'object' ? rawPayloadState : null;
    const rawHost = getOwn(rawState, 'host');
    const hostInfo = rawHost && typeof rawHost === 'object' ? rawHost : null;
    const rawPlugins = getOwn(rawState, 'plugins');
    const pluginsMap = rawPlugins && typeof rawPlugins === 'object' ? rawPlugins : null;
    const rawKind = getOwn(payload, 'kind');
    const eventKind = typeof rawKind === 'string' ? rawKind : 'updates-checked';
    let delivered = 0;

    _MapForEach(pluginUpdateListeners, (subs, pid) => {
      if (!subs || _SetSize(subs) === 0) return;
      const selfPluginInfo = pluginsMap && _ObjectHasOwn(pluginsMap, pid) ? pluginsMap[pid] : null;
      const ev = deepFreezeClone({
        kind: eventKind,
        pluginId: pid,
        plugin: selfPluginInfo || null,
        host: hostInfo
          ? {
              currentVersion: getOwn(hostInfo, 'currentVersion') || hostVersion,
              latestVersion: getOwn(hostInfo, 'latestVersion') || hostVersion,
              updateAvailable: _Boolean(getOwn(hostInfo, 'updateAvailable')),
              restartRequired: _Boolean(getOwn(hostInfo, 'restartRequired')),
              stagedVersion: getOwn(hostInfo, 'stagedVersion') || null,
            }
          : null,
      });
      const cbs = [];
      _SetForEach(subs, (cb) => {
        pushSafeOwn(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        delivered += 1;
        try {
          const ret = cbs[i](ev);
          observeAsyncValue(ret, undefined, (err) => {
            recordPluginError(pid, safeFormatErrorMessage(err));
            return undefined;
          });
        } catch (err) {
          recordPluginError(pid, safeFormatErrorMessage(err));
        }
      }
    });
    return delivered;
  }

  function emitHostEvent(topic, payload, token) {
    assertHostToken(token);
    if (!booted || !eventBus || typeof eventBus.emit !== 'function') {
      return 0;
    }
    return eventBus.emit('__host__', topic, payload);
  }

  function hardenPromise(p) {
    return isNativePromise(p) ? hardenReturnedPromise(p) : p;
  }

  function clonePlainJsonValue(val, depth = 0) {
    if (depth > 8 || val === null || val === undefined) return val === undefined ? null : val;
    const t = typeof val;
    if (t === 'string' || t === 'number' || t === 'boolean') return val;
    if (t !== 'object') return null;
    if (_ArrayIsArray(val)) {
      const out = [];
      for (let i = 0; i < val.length; i += 1) {
        if (!_ObjectHasOwn(val, i)) continue;
        pushSafeOwn(out, clonePlainJsonValue(val[i], depth + 1));
      }
      return _ObjectFreeze(out);
    }
    const out = {};
    const keys = _ObjectKeys(val);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      defineSafeOwnProp(out, k, clonePlainJsonValue(getOwn(val, k), depth + 1));
    }
    return _ObjectFreeze(out);
  }

  function buildOverlaySummaryDto(rec) {
    const titleVal = typeof rec.getTitle === 'function' ? rec.getTitle() : '';
    return _ObjectFreeze({
      id: rec.id,
      pluginId: rec.pluginId,
      kind: rec.kind,
      surfaceMode: rec.surfaceMode,
      role: rec.role || null,
      title: _String(titleVal || ''),
      attributionText: _String(rec.attributionText || ''),
      placement: typeof rec.getPlacement === 'function' ? rec.getPlacement() : null,
      locale: typeof rec.getLocale === 'function' ? rec.getLocale() : 'en',
      localeSwitch: typeof rec.getLocaleSwitchSnapshot === 'function' ? rec.getLocaleSwitchSnapshot() : null,
      hasCanvasBody: _Boolean(rec.hasCanvasBody),
      nodeIds: typeof rec.getNodeIds === 'function' ? rec.getNodeIds() : _ObjectFreeze([]),
      focusedNodeId: typeof rec.getFocusedNodeId === 'function' ? rec.getFocusedNodeId() : null,
      hasStyleElement: _Boolean(typeof rec.getStyleText === 'function' && rec.getStyleText() !== null),
      borderRadius: typeof rec.getBorderRadius === 'function' ? rec.getBorderRadius() : null,
      open: typeof rec.isOpen === 'function' ? _Boolean(rec.isOpen()) : false,
    });
  }

  function collectDomArtifactCounts(pluginId) {
    let ownerNodeCount = 0;
    let slotCount = 0;
    let styleCount = 0;
    let sharedStyleCount = 0;
    const seen = new _Set();
    const stack = [];
    const root = doc && (doc.documentElement || doc.body || doc);
    if (root) pushSafeOwn(stack, root);
    if (doc && doc.head && doc.head !== root) pushSafeOwn(stack, doc.head);
    if (doc && doc.body && doc.body !== root) pushSafeOwn(stack, doc.body);
    if (toastManager && typeof toastManager.getClosedShadowRoots === 'function') {
      const tRoots = toastManager.getClosedShadowRoots();
      for (let i = 0; i < tRoots.length; i += 1) {
        if (tRoots[i]) pushSafeOwn(stack, tRoots[i]);
      }
    }
    if (hostSettingsUi && typeof hostSettingsUi.getClosedShadowRoots === 'function') {
      const hRoots = hostSettingsUi.getClosedShadowRoots();
      for (let i = 0; i < hRoots.length; i += 1) {
        if (hRoots[i]) pushSafeOwn(stack, hRoots[i]);
      }
    }
    if (statusItemRegistry && typeof statusItemRegistry.getClosedShadowRoots === 'function') {
      const sRoots = statusItemRegistry.getClosedShadowRoots();
      for (let i = 0; i < sRoots.length; i += 1) {
        if (sRoots[i]) pushSafeOwn(stack, sRoots[i]);
      }
    }
    let steps = 0;
    while (stack.length > 0 && steps < 10000) {
      const cur = stack[stack.length - 1];
      stack.length -= 1;
      if (!cur || typeof cur !== 'object' || _SetHas(seen, cur)) continue;
      _SetAdd(seen, cur);
      steps += 1;
      const getAttr = typeof cur.getAttribute === 'function' ? (k) => cur.getAttribute(k) : null;
      if (getAttr) {
        const owner = getAttr('data-addon-host-owner');
        const tag = typeof cur.tagName === 'string' ? _StringToUpperCase(cur.tagName) : '';
        if (owner === pluginId) {
          ownerNodeCount += 1;
          if (getAttr('data-addon-host-slot')) slotCount += 1;
          if (tag === 'STYLE') styleCount += 1;
        } else if (tag === 'STYLE' && (getAttr('data-addon-host-section-style') || getAttr('data-addon-host-shared-style'))) {
          sharedStyleCount += 1;
        }
      }
      if (cur.shadowRoot) pushSafeOwn(stack, cur.shadowRoot);
      const kids = cur.childNodes || cur.children;
      if (kids && typeof kids.length === 'number') {
        for (let i = 0; i < kids.length; i += 1) {
          if (kids[i]) pushSafeOwn(stack, kids[i]);
        }
      }
    }
    return { ownerNodeCount, slotCount, styleCount, sharedStyleCount };
  }

  return _ObjectFreeze({
    testHarnessVersion: 1,
    boot,
    createPluginHandle,
    stagePluginHandle,
    pushPluginSettings,
    pushUpdateStatus,
    emitHostEvent,
    consumeStagedHandle,
    runStagedModuleBundle,
    hardenPromise,
    clearStagedHandle,
    disposePlugin,
    dispose,
    reportPluginError,
    getToasts: (filter, token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        toastManager && typeof toastManager.listToastSnapshots === 'function'
          ? toastManager.listToastSnapshots(filter)
          : _ObjectFreeze([])
      );
    },
    getDialogs: (filter, token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        toastManager && typeof toastManager.listDialogSnapshots === 'function'
          ? toastManager.listDialogSnapshots(filter)
          : _ObjectFreeze([])
      );
    },
    getOverlays: (filter, token) => {
      assertHostToken(token);
      const fPluginId = filter && typeof filter === 'object' ? getOwn(filter, 'pluginId') : undefined;
      const fKind = filter && typeof filter === 'object' ? getOwn(filter, 'kind') : undefined;
      const out = [];
      _MapForEach(overlayHarnessRecords, (rec) => {
        if (typeof fPluginId === 'string' && fPluginId && rec.pluginId !== fPluginId) return;
        if (typeof fKind === 'string' && fKind && rec.kind !== fKind) return;
        pushSafeOwn(out, buildOverlaySummaryDto(rec));
      });
      return shadowThenableDeep(_ObjectFreeze(out));
    },
    getOverlayState: (overlayId, token) => {
      assertHostToken(token);
      const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
      if (!rec || typeof rec.getState !== 'function') return null;
      return shadowThenableDeep(clonePlainJsonValue(rec.getState()));
    },
    getOverlayNode: (overlayId, target, token) => {
      assertHostToken(token);
      const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
      if (!rec || typeof rec.getNodeSnapshot !== 'function') return null;
      return shadowThenableDeep(rec.getNodeSnapshot(target));
    },
    getOverlayPlacement: (overlayId, token) => {
      assertHostToken(token);
      const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
      if (!rec || typeof rec.getPlacement !== 'function') return null;
      return shadowThenableDeep(rec.getPlacement());
    },
    repositionOverlay: (overlayId, token) => {
      assertHostToken(token);
      const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
      if (!rec || typeof rec.reposition !== 'function') return null;
      return shadowThenableDeep(rec.reposition());
    },
    getOverlayStyleText: (overlayId, token) => {
      assertHostToken(token);
      const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
      if (!rec || typeof rec.getStyleText !== 'function') return null;
      return rec.getStyleText();
    },
    getTargetViewportBox: (scope, token) => {
      assertHostToken(token);
      if (!scope || typeof scope !== 'object') return null;
      const kind = getOwn(scope, 'kind');
      if (kind === 'toast-close' || kind === 'toast-action') {
        const toastId = getOwn(scope, 'toastId');
        return shadowThenableDeep(
          toastManager && typeof toastManager.getToastViewportBox === 'function' && typeof toastId === 'string'
            ? toastManager.getToastViewportBox(toastId, kind)
            : null
        );
      }
      if (kind === 'dialog-confirm' || kind === 'dialog-cancel' || kind === 'dialog-input') {
        const dialogId = getOwn(scope, 'dialogId');
        return shadowThenableDeep(
          toastManager && typeof toastManager.getDialogViewportBox === 'function' && typeof dialogId === 'string'
            ? toastManager.getDialogViewportBox(dialogId, kind)
            : null
        );
      }
      if (kind === 'overlay') {
        const overlayId = getOwn(scope, 'overlayId');
        const target = getOwn(scope, 'target');
        const rec = typeof overlayId === 'string' ? _MapGet(overlayHarnessRecords, overlayId) : null;
        return shadowThenableDeep(
          rec && typeof rec.getTargetViewportBox === 'function' ? rec.getTargetViewportBox(target) : null
        );
      }
      if (kind === 'fallback-status-item') {
        const pid = getOwn(scope, 'pluginId');
        const itemId = getOwn(scope, 'itemId');
        return shadowThenableDeep(
          statusItemRegistry && typeof statusItemRegistry.getFallbackItemViewportBox === 'function' && typeof pid === 'string' && typeof itemId === 'string'
            ? statusItemRegistry.getFallbackItemViewportBox(pid, itemId)
            : null
        );
      }
      return null;
    },
    getSettingsUiState: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        hostSettingsUi && typeof hostSettingsUi.getSettingsUiState === 'function'
          ? hostSettingsUi.getSettingsUiState()
          : null
      );
    },
    getMountedArtifactSummary: (pluginId, token) => {
      assertHostToken(token);
      const pid = _String(pluginId || '');
      const domCounts = collectDomArtifactCounts(pid);
      let overlayCount = 0;
      _MapForEach(overlayHarnessRecords, (rec) => {
        if (rec.pluginId === pid) overlayCount += 1;
      });
      const toastCount =
        toastManager && typeof toastManager.listToastSnapshots === 'function'
          ? toastManager.listToastSnapshots({ pluginId: pid }).length
          : 0;
      const dialogCount =
        toastManager && typeof toastManager.listDialogSnapshots === 'function'
          ? toastManager.listDialogSnapshots({ pluginId: pid }).length
          : 0;
      const statusItems = statusItemRegistry ? statusItemRegistry.listStatusItems() : [];
      let statusItemCount = 0;
      for (let i = 0; i < statusItems.length; i += 1) {
        if (statusItems[i] && statusItems[i].pluginId === pid) statusItemCount += 1;
      }
      const sectionActions = sectionActionRegistry ? sectionActionRegistry.listSectionActions() : [];
      let sectionActionCount = 0;
      for (let i = 0; i < sectionActions.length; i += 1) {
        if (sectionActions[i] && sectionActions[i].pluginId === pid) sectionActionCount += 1;
      }
      const settingsPages = settingsPageCoordinator ? settingsPageCoordinator.listSettingsPages() : [];
      let settingsPageCount = 0;
      for (let i = 0; i < settingsPages.length; i += 1) {
        if (settingsPages[i] && settingsPages[i].pluginId === pid) settingsPageCount += 1;
      }
      const disposers = _MapGet(pluginDisposers, pid);
      const activeDisposerCount = disposers ? _SetSize(disposers) : 0;
      const activeObserverCount =
        regionObserver && typeof regionObserver.countPluginObservers === 'function'
          ? regionObserver.countPluginObservers(pid)
          : 0;
      const timerCounter = _MapGet(pluginTimerCounters, pid);
      const activeTimerCount = typeof timerCounter === 'function' ? timerCounter() : 0;
      return _ObjectFreeze(
        shadowThenableOnResolvedValue({
          pluginId: pid,
          ownerNodeCount: domCounts.ownerNodeCount,
          slotCount: domCounts.slotCount,
          overlayCount,
          toastCount,
          dialogCount,
          statusItemCount,
          sectionActionCount,
          settingsPageCount,
          styleCount: domCounts.styleCount,
          sharedStyleCount: domCounts.sharedStyleCount,
          activeObserverCount,
          activeListenerCount: activeDisposerCount,
          activeTimerCount,
        })
      );
    },
    getErrors: (token) => {
      assertHostToken(token);
      const out = [];
      for (let i = 0; i < recordedErrors.length; i += 1) {
        if (!_ObjectHasOwn(recordedErrors, i)) continue;
        const entry = recordedErrors[i];
        const copy = {};
        defineSafeOwnProp(copy, 'pluginId', entry && typeof entry === 'object' ? _String(getOwn(entry, 'pluginId') || 'unknown') : 'unknown');
        defineSafeOwnProp(copy, 'detail', entry && typeof entry === 'object' ? _String(getOwn(entry, 'detail') || '') : '');
        pushSafeOwn(out, _ObjectFreeze(shadowThenableOnResolvedValue(copy)));
      }
      return _ObjectFreeze(shadowThenableOnResolvedValue(out));
    },
    getBridgeStatus: (token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue({ booted, docGenId, hostProfileId, surface: hostSurface, hasBridge: !!hostBridge });
    },
    listSettingsTabs: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(settingsTabs ? settingsTabs.listTabs() : []);
    },
    selectSettingsTab,
    listSettingsPages: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(settingsPageCoordinator ? settingsPageCoordinator.listSettingsPages() : []);
    },
    openSettingsPage: (pid, pageId, token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        settingsPageCoordinator
          ? settingsPageCoordinator.openSettingsPage(pid, pageId)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listStatusItems: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(statusItemRegistry ? statusItemRegistry.listStatusItems() : []);
    },
    invokeStatusItem: (pid, itemId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        statusItemRegistry
          ? statusItemRegistry.invokeStatusItem(pid, itemId, clickEv)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listSectionActions: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(sectionActionRegistry ? sectionActionRegistry.listSectionActions() : []);
    },
    invokeSectionAction: (pid, actionId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableDeep(
        sectionActionRegistry
          ? sectionActionRegistry.invokeSectionAction(pid, actionId, clickEv)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    syncSectionActions: (token) => {
      assertHostToken(token);
      if (sectionActionRegistry && typeof sectionActionRegistry.syncDomNow === 'function') {
        sectionActionRegistry.syncDomNow();
        return true;
      }
      return false;
    },
    getHostLocale: (token) => {
      assertHostToken(token);
      return themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? themeAndI18n.getLocale() : 'en';
    },
    setHostLocale: (locale, token, opts) => {
      assertHostToken(token);
      if (!themeAndI18n || typeof themeAndI18n.setLocale !== 'function') return 'en';
      return themeAndI18n.setLocale(locale, opts && typeof opts === 'object' ? opts : undefined);
    },
    listHostActions,
    invokeHostAction,
    setHostBridgeDialogOpener(fn, token) {
      assertHostToken(token);
      hostBridgeDialogOpener = typeof fn === 'function' ? fn : null;
      return true;
    },
    getSurfaceBounds: (surfaceIdOrOpts, token) => {
      assertHostToken(token);
      return shadowThenableDeep(surfaceGeometry ? surfaceGeometry.getSurfaceBounds(surfaceIdOrOpts) : null);
    },
    getActiveSurface: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(surfaceGeometry ? surfaceGeometry.getActiveSurface() : null);
    },
    listSurfaces: (token) => {
      assertHostToken(token);
      return shadowThenableDeep(surfaceGeometry ? surfaceGeometry.listSurfaces() : _ObjectFreeze([RESERVED_SURFACE_IDS.VIEWPORT]));
    },
  });
}

if (typeof globalThis !== 'undefined' && typeof globalThis.document !== 'undefined') {
  if (!globalThis.__addonHostKernel) {
    const kernelDesc = _ObjectCreate(null);
    kernelDesc.value = createRendererKernel(globalThis.document, globalThis.window || globalThis);
    kernelDesc.writable = false;
    kernelDesc.configurable = false;
    kernelDesc.enumerable = false;
    Object.defineProperty(globalThis, '__addonHostKernel', kernelDesc);
  }
}

module.exports = {
  createRendererKernel,
  UI_GRID_MERGE_STYLE_ATTR,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
};
