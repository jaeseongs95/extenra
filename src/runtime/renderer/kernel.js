'use strict';

/**
 * Isolated World 998 Renderer Kernel (v2.0.0 — T-A Option A1 + T-B Option B2).
 *
 * - Claims `window.__addonHostBootstrap.claim(cfg.claimNonce)` ONCE per document generation.
 * - Composes modular `ignore-guard`, `style-manager`, `slot-manager`, `modal-portal`,
 *   `region-observer`, and `settings-tab-coordinator`.
 * - Provides each plugin an isolated, capability-scoped `addonHost` API handle with
 *   deterministic `dispose()` cleanup.
 */

const { isElementInsideIgnored } = require('./ignore-guard');
const { createStyleManager } = require('./style-manager');
const { createSlotManager } = require('./slot-manager');
const { createSurfaceGeometry } = require('./surface-geometry');
const { createPlacementEngine } = require('./placement-engine');
const { createModalPortal } = require('./modal-portal');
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
const { createV2CompatAdapter } = require('./v2-compat-adapter');
const { wrapHostBridgePort } = require('./host-bridge-port');
const { createHostSettingsUi } = require('./host-settings-ui');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  hardenReturnedPromise,
  isNativePromise,
  makeRejectedPromise,
  observeAsyncValue,
  safeResolveAndThen,
  shadowThenableOnResolvedValue,
} = require('./promise-safe');

// I4: Capture JS primordials BEFORE any plugin executes in shared Isolated World 998
const _Error = Error;
const _String = String;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _ReflectApply = Reflect.apply;
const _ObjectKeys = Object.keys;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ArrayIsArray = Array.isArray;
const _ArrayPush = Function.prototype.call.bind(Array.prototype.push);
const _ArrayShift = Function.prototype.call.bind(Array.prototype.shift);
const _ArraySlice = Function.prototype.call.bind(Array.prototype.slice);
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapHas = Function.prototype.call.bind(Map.prototype.has);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _SetSize = Function.prototype.call.bind(_ObjectGetOwnPropertyDescriptor(Set.prototype, 'size').get);
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _WeakMapHas = Function.prototype.call.bind(WeakMap.prototype.has);
const _WeakSet = WeakSet;
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakSetDelete = Function.prototype.call.bind(WeakSet.prototype.delete);
const _Uint8Array = Uint8Array;
const _NumberToString = Function.prototype.call.bind(Number.prototype.toString);
const _StringPadStart = Function.prototype.call.bind(String.prototype.padStart);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringSplit = Function.prototype.call.bind(String.prototype.split);
const _ArrayJoin = Function.prototype.call.bind(Array.prototype.join);
const _MathRound = Math.round;
const _DateNow = Date.now;
const _JSONStringify = JSON.stringify;
const _GlobalCrypto = typeof globalThis !== 'undefined' && globalThis.crypto ? globalThis.crypto : null;
const _CryptoGetRandomValues =
  _GlobalCrypto && typeof _GlobalCrypto.getRandomValues === 'function'
    ? Function.prototype.bind.call(_GlobalCrypto.getRandomValues, _GlobalCrypto)
    : null;

const FORBIDDEN_CLONE_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const UI_GRID_MERGE_STYLE_ATTR = 'data-addon-host-ui-grid-merge';
const UNSAFE_GRID_MERGE_SELECTOR_RE = /[{};@\r\n\\]|\/\*|\*\/|<\/style/i;

function isSafeGridMergeSelector(selector) {
  if (typeof selector !== 'string') return false;
  const trimmed = _StringTrim(selector);
  if (!trimmed || trimmed.length > 256) return false;
  return !UNSAFE_GRID_MERGE_SELECTOR_RE.test(trimmed);
}

function buildUiGridMergeCss(uiGridMerges) {
  if (!_ArrayIsArray(uiGridMerges) || uiGridMerges.length === 0) return '';
  const blocks = [];
  for (let i = 0; i < uiGridMerges.length; i += 1) {
    const spec = uiGridMerges[i];
    if (!spec || typeof spec !== 'object' || _ArrayIsArray(spec)) continue;
    const s = typeof spec.section === 'string' ? _StringTrim(spec.section) : '';
    const t = typeof spec.secondary === 'string' ? _StringTrim(spec.secondary) : '';
    if (!isSafeGridMergeSelector(s) || !isSafeGridMergeSelector(t)) continue;
    // SOLID #0: Read structural wrapper/grid selectors declaratively from HostProfile (zero vendor/Tailwind literals in kernel)
    const rawWrap = typeof spec.wrapperSelector === 'string' ? _StringTrim(spec.wrapperSelector) : '[data-grid-wrapper]';
    const rawGrid = typeof spec.gridSelector === 'string' ? _StringTrim(spec.gridSelector) : '[data-grid]';
    if (!isSafeGridMergeSelector(rawWrap) || !isSafeGridMergeSelector(rawGrid)) continue;
    const minW = _NumberIsFinite(spec.minWidthPx) && spec.minWidthPx >= 0 ? _MathRound(spec.minWidthPx) : 640;
    const cols = _NumberIsFinite(spec.columns) && spec.columns >= 2 && spec.columns <= 12 ? _MathRound(spec.columns) : 2;
    const gap = _NumberIsFinite(spec.gapPx) && spec.gapPx >= 0 ? _MathRound(spec.gapPx) : 8;
    const hdrGap = _NumberIsFinite(spec.headerGapPx) && spec.headerGapPx >= 0 ? _MathRound(spec.headerGapPx) : 4;
    const sel = `${s}:has(> ${rawWrap} > ${rawGrid}):has(> ${t})`;
    const rule =
      `@media (min-width: ${minW}px) {` +
      `${sel} { display: grid; grid-template-columns: repeat(${cols}, minmax(0, 1fr)); gap: ${gap}px; }` +
      `${sel} > :first-child { grid-column: 1 / -1; margin-bottom: ${hdrGap}px; }` +
      `${sel} > [role="alert"] { grid-column: 1 / -1; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}), ${sel} > ${rawWrap}:has(> ${rawGrid}) > ${rawGrid}, ${sel} > ${t} { display: contents; }` +
      `${sel} > ${rawWrap}:has(> ${rawGrid}) > :not(${rawGrid}) { grid-column: 1 / -1; order: 10; }` +
      `}`;
    _ArrayPush(blocks, rule);
  }
  return _ArrayJoin(blocks, '\n');
}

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

function defineSafeOwnProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.configurable = true;
  desc.writable = true;
  _ObjectDefineProperty(target, key, desc);
}

function deepFreezeClone(value, seen = new _WeakMap()) {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (_WeakMapHas(seen, value)) {
    return _WeakMapGet(seen, value);
  }
  if (_ArrayIsArray(value)) {
    const out = [];
    _WeakMapSet(seen, value, out);
    for (let i = 0; i < value.length; i++) {
      defineSafeOwnProp(out, i, deepFreezeClone(value[i], seen));
    }
    return _ObjectFreeze(shadowThenableOnResolvedValue(out));
  }
  const out = {};
  _WeakMapSet(seen, value, out);
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) continue;
    defineSafeOwnProp(out, k, deepFreezeClone(value[k], seen));
  }
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

function sanitizeJsonPayload(value, seen = new _WeakSet()) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number') {
    return _NumberIsFinite(value) ? value : null;
  }
  if (typeof value !== 'object') {
    return undefined;
  }
  if (_WeakSetHas(seen, value)) {
    throw new _Error('ERR_SETTINGS_INVALID_JSON');
  }
  _WeakSetAdd(seen, value);
  try {
    if (_ArrayIsArray(value)) {
      const out = [];
      for (let i = 0; i < value.length; i++) {
        const item = sanitizeJsonPayload(value[i], seen);
        defineSafeOwnProp(out, i, item === undefined ? null : item);
      }
      return out;
    }
    const out = {};
    const keys = _ObjectKeys(value);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (_SetHas(FORBIDDEN_CLONE_KEYS, k)) {
        throw new _Error('ERR_SETTINGS_UNSAFE_PROTO_KEY');
      }
      const nextVal = sanitizeJsonPayload(value[k], seen);
      if (nextVal !== undefined) {
        defineSafeOwnProp(out, k, nextVal);
      }
    }
    return out;
  } finally {
    _WeakSetDelete(seen, value);
  }
}

function parseCommandShortcut(shortcut) {
  if (typeof shortcut !== 'string') return null;
  const trimmed = _StringTrim(shortcut);
  if (!trimmed) return null;
  const parts = _StringSplit(trimmed, '+');
  let ctrl = false;
  let shift = false;
  let alt = false;
  let meta = false;
  let key = '';
  for (let i = 0; i < parts.length; i += 1) {
    const token = _StringToLowerCase(_StringTrim(parts[i]));
    if (!token) continue;
    if (token === 'ctrl' || token === 'control') ctrl = true;
    else if (token === 'shift') shift = true;
    else if (token === 'alt' || token === 'option') alt = true;
    else if (token === 'meta' || token === 'cmd' || token === 'command') meta = true;
    else if (token === 'mod') ctrl = true;
    else key = token;
  }
  if (!key || (!ctrl && !alt && !meta)) return null;
  return _ObjectFreeze({ ctrl, shift, alt, meta, key });
}

/**
 * Creates the Isolated World 998 renderer kernel hosting UI portals, Shadow DOM isolation,
 * AddonContextV3/v2 adapters, event/service buses, and host settings UI.
 *
 * @param {Document} [doc=globalThis.document]
 * @param {Window & typeof globalThis} [win=globalThis.window || globalThis]
 * @returns {Record<string, Function>}
 */
function createRendererKernel(doc = globalThis.document, win = globalThis.window || globalThis) {
  let booted = false;
  let docGenId = 0;
  let hostProfileId = null;
  let hostVersion = '3.5.0';
  let hostSurface = 'desktop';
  let hostToken = null;
  let hostBridge = null;
  let extraNoTranslateAttributes = [];
  let uiAnchors = {};
  let hostBridgeDialogOpener = null;
  let styleManager = null;
  let slotManager = null;
  let surfaceGeometry = null;
  let placementEngine = null;
  let modalPortal = null;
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

  const pluginDisposers = new _Map(); // pluginId -> Set<Function>
  const pluginMarkDisposed = new _Map(); // pluginId -> Set<Function>
  const disposingPlugins = new _Set(); // pluginId (I10: re-entrancy guard during onDispose)
  const pluginActions = new _Map(); // pluginId -> Map<actionId, object>
  const pluginTrustLevels = new _Map(); // pluginId -> 'trusted' | 'restricted' (I4)
  const pluginSettingsAllowed = new _Set(); // pluginId (trusted + settingsBridge declared)
  const pluginSettingsSnapshots = new _Map(); // pluginId -> frozen snapshot
  const pluginSettingsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginSecretsListeners = new _Map(); // pluginId -> Set<Function>
  const pluginUpdateListeners = new _Map(); // pluginId -> Set<Function>
  const pluginConfigScopes = new _Map(); // pluginId -> Map<scopeId, { scopeId, access, maxBytes }>
  const pluginV3Contexts = new _Map(); // pluginId -> AddonContextV3
  const stagedHandles = new _Map(); // runNonce -> { pluginId, handle } (S-1 CSP-safe two-phase execution)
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

  function assertHostToken(providedToken) {
    if (hostToken !== null && providedToken !== hostToken) {
      throw new _Error('ERR_FORBIDDEN_HOST_TOKEN');
    }
  }

  function reportPluginError(pluginId, detail) {
    const entry = { pluginId: _String(pluginId || 'unknown'), detail: _String(detail || '') };
    _ArrayPush(recordedErrors, entry);
    if (recordedErrors.length > 200) _ArrayShift(recordedErrors);
    if (hostBridge && typeof hostBridge.reportError === 'function') {
      try {
        hostBridge.reportError(entry.pluginId, entry.detail);
      } catch (_e) {}
    }
  }

  function boot(cfg = {}) {
    if (booted) {
      if (hostToken !== null && cfg.hostToken !== hostToken) {
        return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_KERNEL_ALREADY_BOOTED' });
      }
      return shadowThenableOnResolvedValue({ ok: true, alreadyBooted: true, docGenId, hostProfileId });
    }
    if (typeof cfg.hostToken === 'string' && cfg.hostToken.length >= 16) {
      hostToken = cfg.hostToken;
    }
    docGenId = _Number(cfg.docGenId) || 1;
    hostProfileId = typeof cfg.hostProfileId === 'string' && cfg.hostProfileId ? cfg.hostProfileId : null;
    if (typeof cfg.hostVersion === 'string' && cfg.hostVersion) {
      hostVersion = cfg.hostVersion;
    }
    extraNoTranslateAttributes = _ArrayIsArray(cfg.extraNoTranslateAttributes)
      ? _ArraySlice(cfg.extraNoTranslateAttributes)
      : [];
    uiAnchors = cfg.uiAnchors && typeof cfg.uiAnchors === 'object' ? cfg.uiAnchors : {};

    // v2.3.0 HostBridgePort: accept direct cfg.hostBridge injection (e.g. Remote Web adapter)
    // OR T-A Option A1 single-claim Electron preload bootstrap (`claim(nonce)`).
    if (cfg.hostBridge !== undefined && cfg.hostBridge !== null) {
      try {
        hostBridge = wrapHostBridgePort(cfg.hostBridge);
      } catch (err) {
        return shadowThenableOnResolvedValue({
          ok: false,
          reason: err && err.message ? err.message : 'ERR_INVALID_HOST_BRIDGE_PORT',
        });
      }
    } else {
      const bootstrap = win && win.__addonHostBootstrap;
      if (bootstrap && typeof bootstrap.claim === 'function' && cfg.claimNonce) {
        try {
          hostBridge = wrapHostBridgePort(bootstrap.claim(cfg.claimNonce));
        } catch (err) {
          return shadowThenableOnResolvedValue({
            ok: false,
            reason: err && err.message ? err.message : 'ERR_BRIDGE_CLAIM_FAILED',
          });
        }
      }
    }
    if (!hostProfileId && hostBridge && hostBridge.profileId) {
      hostProfileId = hostBridge.profileId;
    }
    hostSurface =
      cfg.surface === 'remote-web' ||
      (typeof hostProfileId === 'string' && hostProfileId.indexOf('remote') !== -1)
        ? 'remote-web'
        : 'desktop';

    styleManager = createStyleManager(doc);
    slotManager = createSlotManager(doc, {
      uiAnchors: cfg.uiAnchors || {},
      extraNoTranslateAttributes,
      styleManager,
    });
    surfaceGeometry = createSurfaceGeometry(doc, win, {
      uiSurfaces: cfg.uiSurfaces || {},
      uiAnchors: cfg.uiAnchors || {},
    });
    placementEngine = createPlacementEngine(doc, win, {
      surfaceGeometry,
      uiAnchors: cfg.uiAnchors || {},
    });
    const onPortalClaimChange = (claimId, active) => {
      if (hostBridge && typeof hostBridge.setPortalClaim === 'function') {
        try {
          hostBridge.setPortalClaim(claimId, active);
        } catch (_e) {}
      }
    };
    modalPortal = createModalPortal(doc, win, {
      extraNoTranslateAttributes,
      styleManager,
      surfaceGeometry,
      onPortalClaimChange,
    });
    regionObserver = createRegionObserver(doc, win, { extraNoTranslateAttributes });
    settingsTabs = createSettingsTabCoordinator();
    themeAndI18n = createThemeAndI18n(doc, win, {
      initialLocale: typeof cfg.hostLocale === 'string' ? cfg.hostLocale : null,
      onPersistLocale:
        hostBridge && typeof hostBridge.setHostLocale === 'function'
          ? (nextLocale) => {
              try {
                observeAsyncValue(hostBridge.setHostLocale(nextLocale), undefined, () => undefined);
              } catch (_e) {}
            }
          : null,
    });
    toastManager = createToastAndDialogManager(doc, win, {
      themeAndI18n,
      extraNoTranslateAttributes,
      onPortalClaimChange,
    });
    eventBus = createEventBus({ reportPluginError });
    storageV3 = createStorageV3(win, { getHostBridge: () => hostBridge });
    serviceBus = createServiceBus({
      onServiceRegistryChange: (serviceName) => {
        if (serviceName === 'host.statusbar' && statusItemRegistry) {
          statusItemRegistry.syncDelegation();
        }
      },
    });
    statusItemRegistry = createStatusItemRegistry(doc, win, {
      serviceBus,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
    });
    const conversationExcludeSelectors =
      cfg.uiAnchors && _ArrayIsArray(cfg.uiAnchors['conversation-view'])
        ? cfg.uiAnchors['conversation-view']
        : [];
    sectionActionRegistry = createSectionActionRegistry(doc, win, {
      uiSectionTargets: cfg.uiSectionTargets || {},
      defaultExcludeAncestorSelectors: conversationExcludeSelectors,
      themeAndI18n,
      extraNoTranslateAttributes,
      surface: hostSurface,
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
    if (
      typeof createHostSettingsUi === 'function' &&
      cfg.settingsUi &&
      typeof cfg.settingsUi === 'object' &&
      hostBridge &&
      typeof hostBridge.getHostAdminState === 'function'
    ) {
      hostSettingsUi = createHostSettingsUi(doc, win, {
        hostBridge,
        settingsUi: cfg.settingsUi,
        excludeAncestorSelectors: conversationExcludeSelectors,
        extraNoTranslateAttributes,
        settingsPageCoordinator,
        themeAndI18n,
      });
      hostSettingsUi.start();
      if (typeof hostSettingsUi.openHostBridgeSection === 'function') {
        hostBridgeDialogOpener = () => hostSettingsUi.openHostBridgeSection();
      }
    }
    const hasUiGridMerges = applyUiGridMerges(doc, cfg.uiGridMerges);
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

  function disposePluginInternal(pluginId) {
    if (_SetHas(disposingPlugins, pluginId)) {
      return true;
    }
    _SetAdd(disposingPlugins, pluginId);
    try {
      // I10: Run registered onDispose callbacks BEFORE marking handle disposed so cleanup calls (e.g. removeStyle) succeed cleanly
      const set = _MapGet(pluginDisposers, pluginId);
      if (set) {
        const fns = [];
        _SetForEach(set, (fn) => {
          _ArrayPush(fns, fn);
        });
        for (let i = 0; i < fns.length; i++) {
          try {
            fns[i]();
          } catch (err) {
            reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          }
        }
        _SetClear(set);
        _MapDelete(pluginDisposers, pluginId);
      }
      const markers = _MapGet(pluginMarkDisposed, pluginId);
      if (markers) {
        const marks = [];
        _SetForEach(markers, (mark) => {
          _ArrayPush(marks, mark);
        });
        for (let i = 0; i < marks.length; i++) {
          try {
            marks[i]();
          } catch (_e) {}
        }
        _SetClear(markers);
        _MapDelete(pluginMarkDisposed, pluginId);
      }
      if (slotManager) slotManager.disposePluginSlots(pluginId);
      if (styleManager) styleManager.disposePluginStyles(pluginId);
      if (modalPortal) modalPortal.disposePluginPortals(pluginId);
      if (regionObserver) regionObserver.disposePluginObservers(pluginId);
      if (settingsTabs) settingsTabs.disposePluginTabs(pluginId);
      if (toastManager) toastManager.disposePlugin(pluginId);
      if (statusItemRegistry) statusItemRegistry.disposePlugin(pluginId);
      if (sectionActionRegistry) sectionActionRegistry.disposePlugin(pluginId);
      if (settingsPageCoordinator) settingsPageCoordinator.disposePlugin(pluginId);
      if (serviceBus) serviceBus.disposePlugin(pluginId);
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

  function createPluginHandle(pluginMeta, token, initialSettingsSnapshot = null) {
    assertHostToken(token);
    if (!booted) {
      throw new _Error('ERR_KERNEL_NOT_BOOTED');
    }
    const pluginId = pluginMeta.pluginId;
    const effectiveTrustLevel = pluginMeta.trustLevel || 'restricted';
    const hasSettingsBridge = !!(pluginMeta.hasSettingsBridge && effectiveTrustLevel === 'trusted');
    const scopeMap = new _Map();
    const declaredConfigScopes = [];
    if (pluginMeta.hasConfigBridge && effectiveTrustLevel === 'trusted' && _ArrayIsArray(pluginMeta.configScopes)) {
      for (let i = 0; i < pluginMeta.configScopes.length; i += 1) {
        const s = pluginMeta.configScopes[i];
        if (!s || typeof s.scopeId !== 'string' || !s.scopeId) continue;
        const access = s.access === 'rw' ? 'rw' : 'ro';
        const maxBytes = _NumberIsFinite(s.maxBytes) ? s.maxBytes : 262144;
        const scopeSpec = {
          scopeId: s.scopeId,
          access,
          maxBytes,
        };
        if (typeof s.displayPath === 'string' && s.displayPath) {
          scopeSpec.displayPath = s.displayPath;
        }
        if (typeof s.supportsRefresh === 'boolean') {
          scopeSpec.supportsRefresh = s.supportsRefresh;
        }
        if (typeof s.supportsBackups === 'boolean') {
          scopeSpec.supportsBackups = s.supportsBackups;
        }
        if (_ArrayIsArray(s.actions)) {
          scopeSpec.actions = deepFreezeClone(s.actions);
        }
        const frozenEntry = _ObjectFreeze(scopeSpec);
        _MapSet(scopeMap, s.scopeId, frozenEntry);
        _ArrayPush(declaredConfigScopes, frozenEntry);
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
        } catch (_e) {}
      }
      return a ? a.label : '';
    };

    const registerCommand = (actionId, spec = {}) => {
      assertActive();
      if (!actionId || typeof actionId !== 'string') throw new _Error('ERR_INVALID_ACTION_ID');
      let map = _MapGet(pluginActions, pluginId);
      if (!map) {
        map = new _Map();
        _MapSet(pluginActions, pluginId, map);
      }
      const entry = {
        pluginId,
        actionId,
        label: _String(spec.label || actionId),
        getLabel: typeof spec.getLabel === 'function' ? spec.getLabel : null,
        run: typeof spec.run === 'function' ? spec.run : null,
      };
      _MapSet(map, actionId, entry);
      let unbindShortcut = null;
      const combo = parseCommandShortcut(spec.shortcut);
      if (combo && win && typeof win.addEventListener === 'function') {
        const onKey = (ev) => {
          if (disposed || !ev || ev.isTrusted === false || ev.isComposing || ev.keyCode === 229 || ev.defaultPrevented) {
            return;
          }
          const k = typeof ev.key === 'string' ? _StringToLowerCase(ev.key) : '';
          if (k !== combo.key) return;
          if (!!ev.ctrlKey !== combo.ctrl || !!ev.shiftKey !== combo.shift || !!ev.altKey !== combo.alt || !!ev.metaKey !== combo.meta) {
            return;
          }
          if (typeof ev.preventDefault === 'function') ev.preventDefault();
          if (typeof entry.run === 'function') {
            try {
              entry.run();
            } catch (err) {
              reportPluginError(pluginId, err && err.message ? err.message : _String(err));
            }
          }
        };
        win.addEventListener('keydown', onKey, false);
        unbindShortcut = () => {
          if (typeof win.removeEventListener === 'function') {
            try {
              win.removeEventListener('keydown', onKey, false);
            } catch (_e) {}
          }
        };
        addPluginDisposer(pluginId, unbindShortcut);
      }
      const cleanup = () => {
        if (_MapGet(map, actionId) === entry) {
          _MapDelete(map, actionId);
        }
        if (typeof unbindShortcut === 'function') {
          unbindShortcut();
          unbindShortcut = null;
        }
      };
      return _ObjectFreeze({
        update(patch = {}) {
          if (disposed || !patch || typeof patch !== 'object') return;
          if (typeof patch.label === 'string' && patch.label) entry.label = _String(patch.label);
          if (patch.getLabel !== undefined) entry.getLabel = typeof patch.getLabel === 'function' ? patch.getLabel : null;
          if (typeof patch.run === 'function') entry.run = patch.run;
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
          const ownerTrust = _MapGet(pluginTrustLevels, a.pluginId) || 'restricted';
          if (effectiveTrustLevel !== 'trusted' && ownerTrust === 'trusted' && a.pluginId !== pluginId) {
            return;
          }
          _ArrayPush(out, { pluginId: a.pluginId, actionId: a.actionId, label: resolveActionLabel(a) });
        });
      });
      return out;
    };

    const invokeCommand = (targetPluginId, actionId, ...args) => {
      assertActive();
      const targetTrust = _MapGet(pluginTrustLevels, targetPluginId) || 'restricted';
      if (effectiveTrustLevel !== 'trusted' && targetTrust === 'trusted' && targetPluginId !== pluginId) {
        throw new _Error(`ERR_ACTION_TRUST_FORBIDDEN:${targetPluginId}:${actionId}`);
      }
      const map = _MapGet(pluginActions, targetPluginId);
      const a = map && _MapGet(map, actionId);
      if (!a || !a.run) throw new _Error(`ERR_ACTION_NOT_FOUND:${targetPluginId}:${actionId}`);
      return _ReflectApply(a.run, undefined, args);
    };

    function cloneWithMissingDiagnostics(res, includeHostRefresh = false) {
      const needsDiag = res.ok === false && (!_ObjectHasOwn(res, 'diagnostic') || !res.diagnostic);
      const needsRefreshDiag =
        includeHostRefresh &&
        res.ok === false &&
        res.hostRefreshed === false &&
        typeof res.hostRefreshReason === 'string' &&
        res.hostRefreshReason.length > 0 &&
        (!_ObjectHasOwn(res, 'hostRefreshDiagnostic') || !res.hostRefreshDiagnostic);
      if (!needsDiag && !needsRefreshDiag) {
        return deepFreezeClone(res);
      }
      const enriched = {};
      const keys = _ObjectKeys(res);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        const desc = _ObjectCreate(null);
        desc.value = res[k];
        desc.enumerable = true;
        desc.writable = true;
        desc.configurable = true;
        _ObjectDefineProperty(enriched, k, desc);
      }
      if (needsDiag) {
        const diagDesc = _ObjectCreate(null);
        diagDesc.value = normalizeHostDiagnostic({ code: res.reason || res.hostRefreshReason });
        diagDesc.enumerable = true;
        diagDesc.writable = true;
        diagDesc.configurable = true;
        _ObjectDefineProperty(enriched, 'diagnostic', diagDesc);
      }
      if (needsRefreshDiag) {
        const refDesc = _ObjectCreate(null);
        refDesc.value = normalizeHostDiagnostic({ code: res.hostRefreshReason });
        refDesc.enumerable = true;
        refDesc.writable = true;
        refDesc.configurable = true;
        _ObjectDefineProperty(enriched, 'hostRefreshDiagnostic', refDesc);
      }
      return deepFreezeClone(enriched);
    }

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
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            scopeId,
            status: 'error',
            data: null,
            rawText: null,
            sha256: null,
            reason: 'ERR_CONFIG_READ_FAILED',
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_READ_FAILED' })),
          })
        );
      });
    };

    const writeConfigScope = (scopeId, nextDataOrRawJson, opts) => {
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
      if (scopeEntry.access !== 'rw') {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.writeConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_BRIDGE_UNAVAILABLE'));
      }
      let rawJson;
      if (typeof nextDataOrRawJson === 'string') {
        rawJson = nextDataOrRawJson;
      } else if (nextDataOrRawJson && typeof nextDataOrRawJson === 'object' && !_ArrayIsArray(nextDataOrRawJson)) {
        try {
          const clean = sanitizeJsonPayload(nextDataOrRawJson);
          rawJson = _JSONStringify(clean);
        } catch (err) {
          const msg = err && err.message ? err.message : 'ERR_CONFIG_INVALID_JSON';
          return makeRejectedPromise(
            new _Error(
              msg === 'ERR_SETTINGS_UNSAFE_PROTO_KEY'
                ? 'ERR_CONFIG_UNSAFE_PROTO_KEY'
                : msg === 'ERR_SETTINGS_INVALID_JSON'
                  ? 'ERR_CONFIG_INVALID_JSON'
                  : msg
            )
          );
        }
      } else {
        return makeRejectedPromise(new _Error('ERR_CONFIG_MUST_BE_OBJECT'));
      }
      if (typeof rawJson !== 'string') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_INVALID_JSON'));
      }
      const forwardOpts = {};
      if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
        if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
          return makeRejectedPromise(new _Error('ERR_INVALID_EXPECTED_SHA256'));
        }
        forwardOpts.expectedSha256 = opts.expectedSha256;
      }
      return safeResolveAndThen(hostBridge.writeConfigScope(pluginId, scopeId, rawJson, forwardOpts), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
        }
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason: 'ERR_CONFIG_WRITE_FAILED',
            currentSha256: null,
            snapshot: null,
            diagnostic: deepFreezeDiagnostic(normalizeHostDiagnostic({ code: 'ERR_CONFIG_WRITE_FAILED' })),
          })
        );
      });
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
      if (scopeEntry.access !== 'rw') {
        return makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`));
      }
      if (!hostBridge || typeof hostBridge.refreshConfigScope !== 'function') {
        return makeRejectedPromise(new _Error('ERR_CONFIG_REFRESH_UNAVAILABLE'));
      }
      return safeResolveAndThen(hostBridge.refreshConfigScope(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res, true);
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
          const msg = err && err.message ? err.message : 'ERR_INVALID_CONFIG_ACTION_PAYLOAD';
          return makeRejectedPromise(new _Error(msg));
        }
      }
      return safeResolveAndThen(hostBridge.invokeConfigAction(pluginId, scopeId, actionId, cleanPayload), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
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
      if (scopeEntry.access !== 'rw') {
        return { err: makeRejectedPromise(new _Error(`ERR_CONFIG_SCOPE_READ_ONLY:${scopeId}`)) };
      }
      if (!hostBridge || typeof hostBridge[bridgeMethod] !== 'function') {
        return { err: makeRejectedPromise(new _Error(unavailableErr)) };
      }
      return { err: null };
    };

    const listConfigBackups = (scopeId) => {
      const guard = resolveRwConfigBridgeScope(scopeId, 'listConfigBackups', 'ERR_CONFIG_BACKUPS_UNAVAILABLE');
      if (guard.err) return guard.err;
      return safeResolveAndThen(hostBridge.listConfigBackups(pluginId, scopeId), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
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
      if (guard.err) return guard.err;
      const forwardOpts = {};
      if (opts && typeof opts === 'object') {
        if (typeof opts.backupFileName === 'string' && _StringTrim(opts.backupFileName)) {
          forwardOpts.backupFileName = _StringTrim(opts.backupFileName);
        }
        if (_ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
          if (opts.expectedSha256 !== null && typeof opts.expectedSha256 !== 'string') {
            return makeRejectedPromise(new _Error('ERR_INVALID_EXPECTED_SHA256'));
          }
          forwardOpts.expectedSha256 = opts.expectedSha256;
        }
      }
      return safeResolveAndThen(hostBridge.restoreConfigBackup(pluginId, scopeId, forwardOpts), (res) => {
        if (res && typeof res === 'object') {
          return cloneWithMissingDiagnostics(res);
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
        _ArrayPush(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        try {
          cbs[i](ev);
        } catch (err) {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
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
            reportPluginError(pluginId, err && err.message ? err.message : _String(err));
            return undefined;
          });
        } catch (err) {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        }
      };
      target.addEventListener(type, safeListener, opts);
      const remove = () => {
        if (typeof target.removeEventListener === 'function') {
          try {
            target.removeEventListener(type, safeListener, opts);
          } catch (_e) {}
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
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
        return obs.isAsync ? obs.promise : ret;
      } catch (err) {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        return undefined;
      }
    };

    const disposeSelfFn = () => {
      if (disposed) return;
      disposePluginInternal(pluginId);
    };

    const isIgnoredFn = (nodeOrEvent, opts = {}) =>
      isElementInsideIgnored(nodeOrEvent, {
        extraNoTranslateAttributes,
        ignoreElements: (opts && opts.ignoreElements) || [],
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
        _SetDelete(subs, callback);
      };
      addPluginDisposer(pluginId, unsub);
      return unsub;
    };

    const saveSettingsFn = (nextData) => {
      assertActive();
      if (!hasSettingsBridge) {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_BRIDGE_NOT_DECLARED'));
      }
      if (!nextData || typeof nextData !== 'object' || _ArrayIsArray(nextData)) {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_MUST_BE_OBJECT'));
      }
      if (!hostBridge || typeof hostBridge.saveSettings !== 'function') {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_SAVE_UNAVAILABLE'));
      }
      let rawJson;
      try {
        const clean = sanitizeJsonPayload(nextData);
        rawJson = _JSONStringify(clean);
      } catch (err) {
        return makeRejectedPromise(new _Error(err && err.message ? err.message : 'ERR_SETTINGS_INVALID_JSON'));
      }
      if (typeof rawJson !== 'string') {
        return makeRejectedPromise(new _Error('ERR_SETTINGS_INVALID_JSON'));
      }
      return safeResolveAndThen(hostBridge.saveSettings(pluginId, rawJson), (res) => {
        if (res && res.ok === true && res.snapshot && typeof res.snapshot === 'object') {
          const frozen = deepFreezeClone(res.snapshot);
          return _ObjectFreeze(shadowThenableOnResolvedValue({ ok: true, reason: null, snapshot: frozen }));
        }
        const reason = res?.reason || 'ERR_SETTINGS_SAVE_FAILED';
        const diag =
          res && res.diagnostic && typeof res.diagnostic === 'object'
            ? deepFreezeDiagnostic(res.diagnostic)
            : deepFreezeDiagnostic(normalizeHostDiagnostic({ code: reason }));
        return _ObjectFreeze(
          shadowThenableOnResolvedValue({
            ok: false,
            reason,
            snapshot: null,
            diagnostic: diag,
          })
        );
      });
    };

    const v3Context = createAddonContextV3({
      doc,
      win,
      pluginMeta,
      surface: hostSurface,
      hostVersion,
      uiAnchors,
      hostBridge,
      extraNoTranslateAttributes,
      styleManager,
      slotManager,
      surfaceGeometry,
      placementEngine,
      modalPortal,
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
      disposeSelf: disposeSelfFn,
      runSafe: runSafeFn,
      addManagedListener: addManagedListenerFn,
    });
    _MapSet(pluginV3Contexts, pluginId, v3Context);

    if (pluginMeta.sourceSchemaVersion === 3 || pluginMeta.apiVersion === 3) {
      return v3Context;
    }

    const handle = createV2CompatAdapter(v3Context, {
      hostProfileId,
      hasSettingsBridge,
      hasConfigBridge,
      configScopes: frozenConfigScopes,
      mountSlot(slotId, opts) {
        assertActive();
        return slotManager.mountSlot(pluginMeta, slotId, opts);
      },
      unmountSlot(slotId) {
        assertActive();
        return slotManager.unmountSlot(pluginId, slotId);
      },
      openModal(slotId, opts) {
        assertActive();
        return modalPortal.openModal(pluginMeta, slotId, opts);
      },
      openPopover(slotId, opts) {
        assertActive();
        return modalPortal.openPopover(pluginMeta, slotId, opts);
      },
      observeRegion(selector, callback, opts) {
        assertActive();
        return regionObserver.observeRegion(pluginId, selector, callback, opts);
      },
      registerSettingsTab(tabId, opts) {
        assertActive();
        return settingsTabs.registerSettingsTab(pluginId, tabId, opts);
      },
      isElementInsideIgnored: isIgnoredFn,
      getSettings: getSettingsFn,
      onSettingsChange: onSettingsChangeFn,
      saveSettings: saveSettingsFn,
      readConfigScope,
      writeConfigScope,
      refreshConfigScope,
      invokeConfigAction,
    });

    return handle;
  }

  function stagePluginHandle(pluginMeta, token, initialSettingsSnapshot = null, initialStorageSnapshot = null) {
    assertHostToken(token);
    if (
      storageV3 &&
      typeof storageV3.hydrateBucket === 'function' &&
      initialStorageSnapshot &&
      typeof initialStorageSnapshot === 'object' &&
      !_ArrayIsArray(initialStorageSnapshot)
    ) {
      const storagePerm = pluginMeta && pluginMeta.permissions && pluginMeta.permissions.storage;
      const isoMeta = pluginMeta && pluginMeta.isolation;
      const storageNs =
        (storagePerm && typeof storagePerm.namespace === 'string' && storagePerm.namespace) ||
        (isoMeta && typeof isoMeta.storageNamespace === 'string' && isoMeta.storageNamespace) ||
        pluginMeta.pluginId;
      storageV3.hydrateBucket(pluginMeta.pluginId, initialStorageSnapshot, storageNs);
    }
    const handle = createPluginHandle(pluginMeta, token, initialSettingsSnapshot);
    const runNonce = generateRunNonce();
    _MapSet(stagedHandles, runNonce, { pluginId: pluginMeta.pluginId, handle });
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
      _ArrayPush(cbs, cb);
    });
    let delivered = 0;
    for (let i = 0; i < cbs.length; i++) {
      delivered += 1;
      try {
        const ret = cbs[i](frozen);
        observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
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

  // D-0013 / R1-F2 / R2-F3: Primordial-captured plugin runner immune to global
  // Promise.prototype.then/catch/finally/constructor, Promise.resolve/reject, and Symbol.species pollution.
  function runStagedPlugin(runNonce, runnerFn) {
    if (typeof runNonce !== 'string' || !_MapHas(stagedHandles, runNonce)) {
      throw new _Error('ERR_INVALID_OR_CONSUMED_RUN_NONCE');
    }
    const entry = _MapGet(stagedHandles, runNonce);
    _MapDelete(stagedHandles, runNonce);
    const { pluginId, handle } = entry;
    const failPlugin = (err) => {
      const detail = err && err.message ? _String(err.message) : _String(err);
      try {
        disposePluginInternal(pluginId);
      } catch (_d) {}
      try {
        reportPluginError(pluginId, detail);
      } catch (_r) {}
      return shadowThenableOnResolvedValue({ ok: false, error: detail });
    };
    if (typeof runnerFn !== 'function') {
      return failPlugin(new _Error('ERR_PLUGIN_RUNNER_REQUIRED'));
    }
    try {
      const ret = _ReflectApply(runnerFn, undefined, [handle]);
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
    if (res && res.ok === false && res.reason === 'ERR_SETTINGS_TAB_SELECT_FAILED') {
      reportPluginError(pluginId, res.error || res.reason);
    } else if (res && res.ok === true && res.result !== undefined) {
      observeAsyncValue(res.result, undefined, (err) => {
        reportPluginError(pluginId, err && err.message ? err.message : _String(err));
        return undefined;
      });
    }
    return shadowThenableOnResolvedValue(res);
  }

  function listHostActions(token) {
    assertHostToken(token);
    const out = [];
    _MapForEach(pluginActions, (map) => {
      _MapForEach(map, (a) => {
        _ArrayPush(out, {
          pluginId: a.pluginId,
          actionId: a.actionId,
          label: typeof a.getLabel === 'function' ? _String(a.getLabel() || a.label) : a.label,
          runnable: typeof a.run === 'function',
        });
      });
    });
    return shadowThenableOnResolvedValue(out);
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
    try {
      const result = _ReflectApply(a.run, undefined, _ArrayIsArray(args) ? args : []);
      const obs = observeAsyncValue(result, undefined, (err) => {
        reportPluginError(targetPluginId, err && err.message ? err.message : _String(err));
        return undefined;
      });
      return shadowThenableOnResolvedValue({ ok: true, reason: null, result: obs.isAsync ? obs.promise : result });
    } catch (err) {
      const detail = err && err.message ? err.message : _String(err);
      reportPluginError(targetPluginId, detail);
      return shadowThenableOnResolvedValue({ ok: false, reason: 'ERR_ACTION_EXEC_FAILED', error: detail });
    }
  }

  function pushUpdateStatus(payload, token) {
    assertHostToken(token);
    if (!booted) return 0;
    const rawState = payload && typeof payload === 'object' && payload.state && typeof payload.state === 'object'
      ? payload.state
      : {};
    const hostInfo = rawState.host && typeof rawState.host === 'object' ? rawState.host : null;
    const pluginsMap = rawState.plugins && typeof rawState.plugins === 'object' ? rawState.plugins : {};
    let delivered = 0;

    _MapForEach(pluginUpdateListeners, (subs, pid) => {
      if (!subs || _SetSize(subs) === 0) return;
      const selfPluginInfo = _ObjectHasOwn(pluginsMap, pid) ? pluginsMap[pid] : null;
      const ev = deepFreezeClone({
        kind: payload && typeof payload.kind === 'string' ? payload.kind : 'updates-checked',
        pluginId: pid,
        plugin: selfPluginInfo || null,
        host: hostInfo
          ? {
              currentVersion: hostInfo.currentVersion || hostVersion,
              latestVersion: hostInfo.latestVersion || hostVersion,
              updateAvailable: Boolean(hostInfo.updateAvailable),
              restartRequired: Boolean(hostInfo.restartRequired),
              stagedVersion: hostInfo.stagedVersion || null,
            }
          : null,
      });
      const cbs = [];
      _SetForEach(subs, (cb) => {
        _ArrayPush(cbs, cb);
      });
      for (let i = 0; i < cbs.length; i += 1) {
        delivered += 1;
        try {
          const ret = cbs[i](ev);
          observeAsyncValue(ret, undefined, (err) => {
            reportPluginError(pid, err && err.message ? err.message : _String(err));
            return undefined;
          });
        } catch (err) {
          reportPluginError(pid, err && err.message ? err.message : _String(err));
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

  const api = _ObjectFreeze({
    boot,
    createPluginHandle,
    stagePluginHandle,
    pushPluginSettings,
    pushUpdateStatus,
    emitHostEvent,
    consumeStagedHandle,
    runStagedPlugin,
    hardenPromise,
    clearStagedHandle,
    disposePlugin,
    reportPluginError,
    getErrors: () => _ArraySlice(recordedErrors),
    getBridgeStatus: () =>
      shadowThenableOnResolvedValue({ booted, docGenId, hostProfileId, surface: hostSurface, hasBridge: !!hostBridge }),
    listSettingsTabs: () => (settingsTabs ? settingsTabs.listTabs() : []),
    selectSettingsTab,
    listSettingsPages: () => (settingsPageCoordinator ? settingsPageCoordinator.listSettingsPages() : []),
    openSettingsPage: (pid, pageId, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
        settingsPageCoordinator
          ? settingsPageCoordinator.openSettingsPage(pid, pageId)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listStatusItems: () => (statusItemRegistry ? statusItemRegistry.listStatusItems() : []),
    invokeStatusItem: (pid, itemId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
        statusItemRegistry
          ? statusItemRegistry.invokeStatusItem(pid, itemId, clickEv)
          : { ok: false, reason: 'ERR_KERNEL_NOT_BOOTED' }
      );
    },
    listSectionActions: () => (sectionActionRegistry ? sectionActionRegistry.listSectionActions() : []),
    invokeSectionAction: (pid, actionId, clickEv, token) => {
      assertHostToken(token);
      return shadowThenableOnResolvedValue(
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
    getHostLocale: () => (themeAndI18n && typeof themeAndI18n.getLocale === 'function' ? themeAndI18n.getLocale() : 'en'),
    setHostLocale: (locale, token, opts) => {
      assertHostToken(token);
      return themeAndI18n && typeof themeAndI18n.setLocale === 'function'
        ? themeAndI18n.setLocale(locale, opts && typeof opts === 'object' ? opts : undefined)
        : 'en';
    },
    listHostActions,
    invokeHostAction,
    setHostBridgeDialogOpener(fn, token) {
      assertHostToken(token);
      hostBridgeDialogOpener = typeof fn === 'function' ? fn : null;
      return true;
    },
    getSurfaceBounds: (surfaceIdOrOpts) => (surfaceGeometry ? surfaceGeometry.getSurfaceBounds(surfaceIdOrOpts) : null),
    getActiveSurface: () => (surfaceGeometry ? surfaceGeometry.getActiveSurface() : null),
    listSurfaces: () => (surfaceGeometry ? surfaceGeometry.listSurfaces() : _ObjectFreeze(['viewport'])),
  });

  return api;
}

if (typeof globalThis !== 'undefined' && typeof globalThis.document !== 'undefined') {
  if (!globalThis.__addonHostKernel) {
    Object.defineProperty(globalThis, '__addonHostKernel', {
      value: createRendererKernel(globalThis.document, globalThis.window || globalThis),
      writable: false,
      configurable: false,
      enumerable: false,
    });
  }
}

module.exports = {
  createRendererKernel,
  UI_GRID_MERGE_STYLE_ATTR,
  isSafeGridMergeSelector,
  buildUiGridMergeCss,
  applyUiGridMerges,
};
