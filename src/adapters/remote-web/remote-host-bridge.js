'use strict';

/**
 * Remote Web HostBridgePort Adapter (v2.3.0 — LSP / DIP / ISP).
 *
 * Implements the exact `src/runtime/renderer/host-bridge-port.js` contract:
 * - Required: `setPortalClaim`, `saveSettings`, `reportError`, `ping`
 * - Optional: `readConfigScope`, `writeConfigScope`
 * - Meta: `docGenId`, `profileId`
 *
 * Phase 1 persistence: browser-local namespaced StoragePort (`localStorage` fallback)
 * with strict prototype-pollution rejection, byte budget enforcement, secret redaction,
 * and instant snapshot delivery hook (`onSettingsSaved`).
 *
 * Phase 2 extension point (OCP): optional `remoteTransport` may provide authenticated
 * remote `saveSettings`, `readConfigScope`, and `writeConfigScope` without modifying
 * callers or kernel code.
 */

const {
  evaluateNetRequest,
  isPublicFqdnHost,
  normalizeHostName,
  validateRawUrlSyntax,
} = require('../../core/net-policy');
const {
  ONCE_LISTENER_OPTIONS,
  hasDangerousProtoKey,
  copyArrayOwn,
  toNullProtoJsonSafe,
  getOwnFn,
  getOwnObj,
  createMemoryStorageFallback,
  resolveBrowserStorage,
} = require('./remote-host-transport');
const {
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  SENSITIVE_REDIRECT_STRIP_HEADERS,
  validateSecretKey,
  validateSecretValue,
  resolveSecretHeaders,
  findPlaintextSecretInObject,
} = require('../../core/secrets-policy');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  CORE_ERROR_CODES,
  CONFIG_SNAPSHOT_STATUSES,
  HOST_SURFACES,
  NET_CHANNELS,
  REMOTE_STORAGE_BACKENDS,
  SECRETS_PERSISTENCE_MODES,
} = require('../../core/domain-enums');
const { redactSensitiveText } = require('../../core/text-redactor');
const {
  _Promise,
  hardenReturnedPromise,
  makeResolvedPromise,
  safeResolveAndThen,
  invokePromiseSafe,
  shadowThenableOnResolvedValue,
} = require('../../runtime/renderer/promise-safe');

// Primordial captures for shared-realm safety (Map/Set/Object/URL/String tampering defense).
const _FunctionCall = Function.prototype.call;
const _ReflectApply = Reflect.apply;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _Error = Error;
const _Boolean = Boolean;
const _ObjectKeys = Object.keys;
const _ObjectEntries = Object.entries;
const _ObjectFreeze = Object.freeze;
const _ObjectProto = Object.prototype;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _Map = Map;
const _MapGet = _FunctionCall.bind(Map.prototype.get);
const _MapSet = _FunctionCall.bind(Map.prototype.set);
const _MapHas = _FunctionCall.bind(Map.prototype.has);
const _MapDelete = _FunctionCall.bind(Map.prototype.delete);
const _MapForEach = _FunctionCall.bind(Map.prototype.forEach);
const _MapClear = _FunctionCall.bind(Map.prototype.clear);
const _MapSize = _FunctionCall.bind(Object.getOwnPropertyDescriptor(Map.prototype, 'size').get);
const _Set = Set;
const _SetHas = _FunctionCall.bind(Set.prototype.has);
const _SetAdd = _FunctionCall.bind(Set.prototype.add);
const _SetDelete = _FunctionCall.bind(Set.prototype.delete);
const _SetClear = _FunctionCall.bind(Set.prototype.clear);
const _SetForEach = _FunctionCall.bind(Set.prototype.forEach);
const _SetSize = _FunctionCall.bind(Object.getOwnPropertyDescriptor(Set.prototype, 'size').get);
const _ArrayIsArray = Array.isArray;
const _ArraySort = _FunctionCall.bind(Array.prototype.sort);
const _JsonParse = JSON.parse;
const _JsonStringify = JSON.stringify;
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _NumberIsFinite = Number.isFinite;
const _NumberNaN = Number.NaN;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _MathImul = Math.imul;
const _Date = Date;
const _DateToIso = _FunctionCall.bind(Date.prototype.toISOString);
const _String = String;
const _StringToLowerCase = _FunctionCall.bind(String.prototype.toLowerCase);
const _StringIndexOf = _FunctionCall.bind(String.prototype.indexOf);
const _StringIncludes = _FunctionCall.bind(String.prototype.includes);
const _StringSlice = _FunctionCall.bind(String.prototype.slice);
const _StringTrim = _FunctionCall.bind(String.prototype.trim);
const _StringCharCodeAt = _FunctionCall.bind(String.prototype.charCodeAt);
const _StringPadStart = _FunctionCall.bind(String.prototype.padStart);
const _NumberToString = _FunctionCall.bind(Number.prototype.toString);
const _RegExpExec = _FunctionCall.bind(RegExp.prototype.exec);
const _RegExpTest = (re, str) => _RegExpExec(re, str) !== null;
const _TextEncoderEncode = _FunctionCall.bind(TextEncoder.prototype.encode);
const _sharedTextEncoder = new TextEncoder();
const _TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const _getTypedArrayLength = _FunctionCall.bind(Object.getOwnPropertyDescriptor(_TypedArrayProto, 'length').get);
const _URL = typeof URL === 'function' ? URL : null;
const _getUrlPropGetter = (prop) => {
  const desc = _URL && _URL.prototype ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, prop) : null;
  if (desc && typeof desc.get === 'function') {
    return _FunctionCall.bind(desc.get);
  }
  return (u) => (u ? u[prop] : '');
};
const _getUrlOrigin = _getUrlPropGetter('origin');
const _getUrlHref = _getUrlPropGetter('href');
const _getUrlHostname = _getUrlPropGetter('hostname');
const _getUrlProtocol = _getUrlPropGetter('protocol');
const _getUrlUsername = _getUrlPropGetter('username');
const _getUrlPassword = _getUrlPropGetter('password');
const _getUrlPort = _getUrlPropGetter('port');
const _getUrlPathname = _getUrlPropGetter('pathname');
const _getUrlSearch = _getUrlPropGetter('search');

function parseUrlSafe(raw, base) {
  if (!_URL) throw new _Error('URL_UNAVAILABLE');
  return base !== undefined ? new _URL(raw, base) : new _URL(raw);
}

const DEFAULT_MAX_SETTINGS_BYTES = 65536;
const MIN_SETTINGS_BYTES = 1024;
const MAX_SETTINGS_BYTES = 262144;
const MAX_RECORDED_ERRORS = 200;
const MAX_USER_ALLOWED_HTTPS_HOSTS = 16;
const MAX_HTTPS_REDIRECTS = 3;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const BRIDGE_SYNC_MODES = _ObjectFreeze({
  REMOTE_SYNC: 'remote-sync',
  BROWSER_LOCAL: 'browser-local',
});
const CONFIG_PERSISTENCE_MODES = _ObjectFreeze({
  PACKED_READONLY: 'packed-readonly',
});
const REDIRECT_STATUS_CODES = new _Set();
_SetAdd(REDIRECT_STATUS_CODES, 301);
_SetAdd(REDIRECT_STATUS_CODES, 302);
_SetAdd(REDIRECT_STATUS_CODES, 303);
_SetAdd(REDIRECT_STATUS_CODES, 307);
_SetAdd(REDIRECT_STATUS_CODES, 308);
const SENSITIVE_REDIRECT_HEADERS = new _Set();
for (let i = 0; i < SENSITIVE_REDIRECT_STRIP_HEADERS.length; i += 1) {
  _SetAdd(SENSITIVE_REDIRECT_HEADERS, SENSITIVE_REDIRECT_STRIP_HEADERS[i]);
}
_SetAdd(SENSITIVE_REDIRECT_HEADERS, 'cookie');

function defineOwnDataProperty(target, key, value, enumerable = true) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = enumerable;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function arrayIncludesOwn(arr, target) {
  if (!_ArrayIsArray(arr)) return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (_ObjectHasOwn(arr, i) && arr[i] === target) return true;
  }
  return false;
}

function makeBridgeFailure(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  const isFailure = _ObjectHasOwn(payload, 'ok') && payload.ok === false;
  const ownRefreshed = _ObjectHasOwn(payload, 'hostRefreshed') ? payload.hostRefreshed : undefined;
  const ownRefreshReason = _ObjectHasOwn(payload, 'hostRefreshReason') ? payload.hostRefreshReason : null;
  const ownRefreshDiag = _ObjectHasOwn(payload, 'hostRefreshDiagnostic') ? payload.hostRefreshDiagnostic : null;
  const needsRefreshDiag = ownRefreshed === false && _Boolean(ownRefreshReason || ownRefreshDiag);
  if (!isFailure && !needsRefreshDiag) return payload;
  const out = {};
  const keys = _ObjectKeys(payload);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    defineOwnDataProperty(out, k, payload[k]);
  }
  if (isFailure) {
    const ownDiag = _ObjectHasOwn(payload, 'diagnostic') ? payload.diagnostic : null;
    const ownReason = _ObjectHasOwn(payload, 'reason') ? payload.reason : null;
    const fallbackCode = ownReason || ownRefreshReason || 'ERR_REMOTE_REQUEST_FAILED';
    const diag =
      ownDiag && typeof ownDiag === 'object'
        ? normalizeHostDiagnostic(ownDiag, { fallbackCode })
        : normalizeHostDiagnostic({ code: fallbackCode });
    defineOwnDataProperty(out, 'diagnostic', diag);
  }
  if (needsRefreshDiag) {
    const refreshFallback = ownRefreshReason || 'ERR_REMOTE_CONFIG_REFRESH_FAILED';
    const refreshDiag =
      ownRefreshDiag && typeof ownRefreshDiag === 'object'
        ? normalizeHostDiagnostic(ownRefreshDiag, { fallbackCode: refreshFallback })
        : normalizeHostDiagnostic({ code: refreshFallback });
    defineOwnDataProperty(out, 'hostRefreshDiagnostic', refreshDiag);
  }
  return out;
}

function utf8ByteLength(str) {
  const s = _String(str || '');
  return _getTypedArrayLength(_TextEncoderEncode(_sharedTextEncoder, s));
}

/**
 * Parses a JSON settings payload string and rejects non-object roots or dangerous prototype keys.
 *
 * @param {unknown} rawJson
 * @returns {{ ok: boolean, reason: string | null, data: Record<string, unknown> | null }}
 */
function parseSafeJsonObject(rawJson) {
  if (typeof rawJson !== 'string') {
    return { ok: false, reason: CORE_ERROR_CODES.SETTINGS_INVALID_JSON, data: null };
  }
  let parsed;
  try {
    parsed = _JsonParse(rawJson);
  } catch (_err) {
    return { ok: false, reason: CORE_ERROR_CODES.SETTINGS_INVALID_JSON, data: null };
  }
  if (hasDangerousProtoKey(parsed)) {
    return { ok: false, reason: CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY, data: null };
  }
  if (!parsed || typeof parsed !== 'object' || _ArrayIsArray(parsed)) {
    return { ok: false, reason: CORE_ERROR_CODES.SETTINGS_MUST_BE_OBJECT, data: null };
  }
  return { ok: true, reason: null, data: parsed };
}

/**
 * Deterministic 64-hex-char fingerprint for browser-local snapshots when synchronous
 * Node crypto is unavailable (zero external deps, pure JS).
 *
 * @param {string} text
 * @returns {string}
 */
function deterministicHexDigest(text) {
  const s = _String(text || '');
  const seeds = [0x811c9dc5, 0x01000193, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c];
  for (let i = 0; i < s.length; i += 1) {
    const c = _StringCharCodeAt(s, i);
    for (let k = 0; k < seeds.length; k += 1) {
      let h = seeds[k] ^ (c + ((i + 1) * (k + 3)));
      h = _MathImul(h, 0x01000193) >>> 0;
      seeds[k] = ((h << ((k % 7) + 1)) | (h >>> (32 - ((k % 7) + 1)))) >>> 0;
    }
  }
  let hex = '';
  for (let k = 0; k < seeds.length; k += 1) {
    hex += _StringPadStart(_NumberToString(seeds[k], 16), 8, '0');
  }
  return hex;
}

function clampMaxBytes(raw) {
  if (!_NumberIsInteger(raw)) return DEFAULT_MAX_SETTINGS_BYTES;
  if (raw < MIN_SETTINGS_BYTES) return MIN_SETTINGS_BYTES;
  if (raw > MAX_SETTINGS_BYTES) return MAX_SETTINGS_BYTES;
  return raw;
}

function readOwnOpt(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function readPropExcludingObjectProto(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  let cur = obj;
  for (let hop = 0; cur && cur !== _ObjectProto && hop < 8; hop += 1) {
    if (_ObjectHasOwn(cur, key)) return obj[key];
    cur = _ObjectGetPrototypeOf(cur);
  }
  return undefined;
}

function finalizeSecretsRemoteResult(res, fallbackReason, extraFailureFields = null) {
  if (res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') && res.ok === true) {
    return { ...res, persistence: SECRETS_PERSISTENCE_MODES.REMOTE_BRIDGE };
  }
  if (res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') && res.ok === false) {
    return makeBridgeFailure(res);
  }
  return makeBridgeFailure({ ok: false, ...(extraFailureFields || {}), reason: fallbackReason });
}

/**
 * Creates and returns a configured remote host bridge instance.
 *
 * @param {{ doc?: unknown | null, win?: unknown | null, docGenId?: number, profileId?: string, storageNamespace?: string, storage?: unknown | null, remoteTransport?: unknown | null, capturedGm?: unknown | null, netTransport?: unknown | null, forbiddenNetHosts?: unknown[], settingsBindings?: unknown | null, netBindings?: unknown | null, configScopeSnapshots?: unknown | null, onSettingsSaved?: unknown | null, onError?: unknown | null, onPortalClaimsChanged?: unknown | null } | null} [rawOptions=null]
 * @returns {Record<string, unknown>}
 */
function createRemoteHostBridge(rawOptions = null) {
  const doc = readOwnOpt(rawOptions, 'doc', null);
  const win = readOwnOpt(rawOptions, 'win', null);
  const docGenId = readOwnOpt(rawOptions, 'docGenId', 1);
  const profileId = readOwnOpt(rawOptions, 'profileId', HOST_SURFACES.REMOTE_WEB);
  const storageNamespace = readOwnOpt(rawOptions, 'storageNamespace', 'remote-addon-host:v2');
  const storage = readOwnOpt(rawOptions, 'storage', null);
  const remoteTransport = readOwnOpt(rawOptions, 'remoteTransport', null);
  const capturedGm = readOwnOpt(rawOptions, 'capturedGm', null);
  const netTransport = readOwnOpt(rawOptions, 'netTransport', null);
  const rawForbiddenNetHosts = readOwnOpt(rawOptions, 'forbiddenNetHosts', []);
  const forbiddenNetHosts = _ArrayIsArray(rawForbiddenNetHosts) ? copyArrayOwn(rawForbiddenNetHosts) : [];
  const settingsBindings = readOwnOpt(rawOptions, 'settingsBindings', null);
  const netBindings = readOwnOpt(rawOptions, 'netBindings', null);
  const configScopeSnapshots = readOwnOpt(rawOptions, 'configScopeSnapshots', null);
  const onSettingsSaved = readOwnOpt(rawOptions, 'onSettingsSaved', null);
  const onError = readOwnOpt(rawOptions, 'onError', null);
  const onPortalClaimsChanged = readOwnOpt(rawOptions, 'onPortalClaimsChanged', null);
  const resolved = resolveBrowserStorage(storage, win, { allowLocalStorage: true, capturedGm });
  const store = resolved.store;
  const storageKind = resolved.kind;
  // Security policy allowlists (user-allowed-https-hosts) MUST NEVER be stored in
  // page-shared window.localStorage. Use GM_* / chrome.storage.local or fail closed to memory.
  const policyResolved =
    storageKind === REMOTE_STORAGE_BACKENDS.LOCAL_STORAGE
      ? { store: createMemoryStorageFallback(), kind: REMOTE_STORAGE_BACKENDS.MEMORY_EPHEMERAL }
      : resolved;
  const policyStore = policyResolved.store;

  const activePortalClaims = new _Set();
  const recordedErrors = [];
  let lastErrorCallbackFailure = null;
  const allowedSettings = new _Map(); // pluginId -> { maxBytes, revision, rejectSecrets }
  const allowedNet = new _Map(); // pluginId -> { httpsHosts: string[], userApprovedHttps: boolean, localLoopback: Array<number|string> }
  const allowedSecrets = new _Map(); // pluginId -> { maxKeys: number, maxBytes: number, allowRead: boolean }
  const sessionSecrets = new _Map(); // pluginId -> Map<key, { value: string, byteLength: number, updatedAt: string }> (NEVER persisted to localStorage/GM)
  const packedConfigScopes = new _Map(); // `${pluginId}:${scopeId}` -> snapshot

  const capturedGmXhrAtInit =
    (typeof netTransport === 'function' ? netTransport : null) ||
    getOwnFn(capturedGm, 'GM_xmlhttpRequest') ||
    getOwnFn(getOwnObj(capturedGm, 'GM'), 'xmlHttpRequest') ||
    getOwnFn(win, 'GM_xmlhttpRequest') ||
    (typeof globalThis !== 'undefined' ? getOwnFn(globalThis, 'GM_xmlhttpRequest') : null) ||
    getOwnFn(getOwnObj(win, 'GM'), 'xmlHttpRequest') ||
    null;

  function getSafeMethod(obj, key) {
    if (!obj || typeof obj !== 'object') return null;
    let cur = obj;
    for (let d = 0; d < 8 && cur && cur !== _ObjectProto; d += 1) {
      if (_ObjectHasOwn(cur, key)) {
        const desc = _ObjectGetOwnPropertyDescriptor(cur, key);
        if (!desc) return null;
        if (_ObjectHasOwn(desc, 'value')) {
          return typeof desc.value === 'function' ? desc.value : null;
        }
        if (_ObjectHasOwn(desc, 'get') && typeof desc.get === 'function') {
          try {
            const val = _ReflectApply(desc.get, obj, []);
            return typeof val === 'function' ? val : null;
          } catch (_getterErr) {
            return null;
          }
        }
        return null;
      }
      cur = _ObjectGetPrototypeOf(cur);
    }
    return null;
  }

  function isSignalAbortedSafe(sig) {
    if (!sig || typeof sig !== 'object') return false;
    try {
      return _Boolean(readPropExcludingObjectProto(sig, 'aborted'));
    } catch (_sigErr) {
      return false;
    }
  }

  function isRemoteTransportConnected() {
    if (!remoteTransport) return false;
    const fn = getSafeMethod(remoteTransport, 'isConnected');
    if (fn) {
      return !!_ReflectApply(fn, remoteTransport, []);
    }
    return true;
  }

  function getRemoteBridgeStatus() {
    const fn = getSafeMethod(remoteTransport, 'getStatus');
    if (fn) {
      return _ReflectApply(fn, remoteTransport, []);
    }
    return _ObjectFreeze({
      configured: !!remoteTransport,
      connected: isRemoteTransportConnected(),
      baseUrl: null,
      hostVersion: null,
      buildSha8: null,
      activePlugins: [],
      lastCheckedAt: null,
      lastError: null,
    });
  }

  function isNativeMapInstance(val) {
    if (!val || typeof val !== 'object') return false;
    try {
      _MapSize(val);
      return true;
    } catch (_brandErr) {
      return false;
    }
  }

  function readBindingEntries(collection) {
    if (isNativeMapInstance(collection)) {
      const out = [];
      _MapForEach(collection, (val, key) => {
        const desc = _ObjectCreate(null);
        desc.value = [key, val];
        desc.enumerable = true;
        desc.writable = true;
        desc.configurable = true;
        _ObjectDefineProperty(out, out.length, desc);
      });
      return out;
    }
    return _ObjectEntries(collection);
  }

  if (netBindings && typeof netBindings === 'object') {
    const entries = readBindingEntries(netBindings);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const pid = entry[0];
      const spec = entry[1];
      if (typeof pid === 'string' && _RegExpTest(PLUGIN_ID_RE, pid) && spec && typeof spec === 'object') {
        const rawHosts = _ObjectHasOwn(spec, 'httpsHosts') ? spec.httpsHosts : null;
        const hosts = _ArrayIsArray(rawHosts) ? copyArrayOwn(rawHosts) : [];
        const userApprovedHttps = _ObjectHasOwn(spec, 'userApprovedHttps') && spec.userApprovedHttps === true;
        const rawLoopback = _ObjectHasOwn(spec, 'localLoopback') ? spec.localLoopback : null;
        const localLoopback = _ArrayIsArray(rawLoopback) ? copyArrayOwn(rawLoopback) : [];
        if (hosts.length > 0 || userApprovedHttps || localLoopback.length > 0) {
          _MapSet(allowedNet, pid, { httpsHosts: hosts, userApprovedHttps, localLoopback });
        }
      }
    }
  }

  if (settingsBindings && typeof settingsBindings === 'object') {
    const entries = readBindingEntries(settingsBindings);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const pid = entry[0];
      const spec = entry[1];
      if (typeof pid === 'string' && _RegExpTest(PLUGIN_ID_RE, pid) && spec && typeof spec === 'object') {
        const rawMaxBytes = _ObjectHasOwn(spec, 'maxBytes') ? spec.maxBytes : undefined;
        const rawRevision = _ObjectHasOwn(spec, 'revision') ? spec.revision : undefined;
        const rejectSecrets = _ObjectHasOwn(spec, 'rejectSecrets') ? spec.rejectSecrets !== false : true;
        _MapSet(allowedSettings, pid, {
          maxBytes: clampMaxBytes(rawMaxBytes),
          revision: _NumberIsInteger(rawRevision) && rawRevision >= 0 ? rawRevision : 0,
          rejectSecrets,
        });
      }
    }
  }

  if (configScopeSnapshots && typeof configScopeSnapshots === 'object') {
    const entries = readBindingEntries(configScopeSnapshots);
    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      const key = entry[0];
      const snap = entry[1];
      if (typeof key === 'string' && snap && typeof snap === 'object') {
        _MapSet(packedConfigScopes, key, snap);
      }
    }
  }

  function storageKeyFor(pluginId) {
    return `${storageNamespace}:settings:${pluginId}`;
  }

  function userHttpsHostsStorageKey() {
    return `${storageNamespace}:__host__:user-allowed-https-hosts`;
  }

  function getForbiddenHostsList() {
    return copyArrayOwn(forbiddenNetHosts);
  }

  function parseUserAllowedHttpsHostInput(rawInput) {
    if (typeof rawInput !== 'string') {
      return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
    }
    const trimmed = _StringTrim(rawInput);
    if (!trimmed) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
    }
    let candidateHost = '';
    if (_StringIncludes(trimmed, '://')) {
      const syntax = validateRawUrlSyntax(trimmed);
      if (!syntax.ok) {
        return { ok: false, reason: syntax.reason };
      }
      let parsed;
      try {
        parsed = parseUrlSafe(syntax.url);
      } catch (_err) {
        return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
      }
      if (_getUrlProtocol(parsed) !== 'https:') {
        return { ok: false, reason: CORE_ERROR_CODES.NET_HTTPS_REQUIRED };
      }
      if (_getUrlUsername(parsed) || _getUrlPassword(parsed)) {
        return { ok: false, reason: CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN };
      }
      const rawPort = _getUrlPort(parsed);
      const port = rawPort ? _Number(rawPort) : 443;
      if (!_NumberIsInteger(port) || port !== 443) {
        return { ok: false, reason: CORE_ERROR_CODES.NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN };
      }
      candidateHost = normalizeHostName(_getUrlHostname(parsed));
    } else {
      if (
        _RegExpTest(/\s/, trimmed) ||
        _StringIncludes(trimmed, '/') ||
        _StringIncludes(trimmed, ':') ||
        _StringIncludes(trimmed, '@') ||
        _StringIncludes(trimmed, '*')
      ) {
        return { ok: false, reason: CORE_ERROR_CODES.NET_HOST_FORBIDDEN };
      }
      candidateHost = normalizeHostName(trimmed);
    }
    if (!isPublicFqdnHost(candidateHost, { forbiddenHosts: getForbiddenHostsList() })) {
      return { ok: false, reason: `ERR_NET_HOST_FORBIDDEN:${candidateHost || trimmed}` };
    }
    return { ok: true, host: candidateHost };
  }

  function loadAllUserAllowedHttpsHostsMap() {
    const out = _ObjectCreate(null);
    try {
      const raw = policyStore.getItem(userHttpsHostsStorageKey());
      if (!raw) return out;
      const parsed = parseSafeJsonObject(raw);
      if (!parsed.ok || !parsed.data) return out;
      const forbidden = getForbiddenHostsList();
      const keys = _ObjectKeys(parsed.data);
      for (let i = 0; i < keys.length; i += 1) {
        const pid = keys[i];
        if (!_RegExpTest(PLUGIN_ID_RE, pid)) continue;
        const list = parsed.data[pid];
        if (!_ArrayIsArray(list)) continue;
        const seen = new _Set();
        const clean = [];
        for (let j = 0; j < list.length && clean.length < MAX_USER_ALLOWED_HTTPS_HOSTS; j += 1) {
          const h = normalizeHostName(list[j]);
          if (h && !_SetHas(seen, h) && isPublicFqdnHost(h, { forbiddenHosts: forbidden })) {
            _SetAdd(seen, h);
            defineOwnDataProperty(clean, clean.length, h);
          }
        }
        if (clean.length > 0) {
          _ArraySort(clean, (a, b) => (a < b ? -1 : _Number(a > b)));
          defineOwnDataProperty(out, pid, clean);
        }
      }
    } catch (err) {
      recordErrorInternal('remote-host-bridge', `user_https_hosts_load_failed: ${err && err.message ? err.message : _String(err)}`);
    }
    return out;
  }

  function persistAllUserAllowedHttpsHostsMap(mapObj) {
    try {
      const safeMap = _ObjectCreate(null);
      const keys = _ObjectKeys(mapObj);
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        const cloned = copyArrayOwn(mapObj[k]);
        defineOwnDataProperty(cloned, 'toJSON', undefined, false);
        defineOwnDataProperty(safeMap, k, cloned);
      }
      const written = policyStore.setItem(userHttpsHostsStorageKey(), _JsonStringify(safeMap));
      if (written === false) {
        const errFn = getSafeMethod(policyStore, 'getLastError');
        const detail = errFn ? _ReflectApply(errFn, policyStore, []) || 'ERR_SETTINGS_STORAGE_WRITE_FAILED' : 'ERR_SETTINGS_STORAGE_WRITE_FAILED';
        recordErrorInternal('remote-host-bridge', `user_https_hosts_save_failed: ${detail}`);
        return false;
      }
      return true;
    } catch (err) {
      recordErrorInternal('remote-host-bridge', `user_https_hosts_save_failed: ${err && err.message ? err.message : _String(err)}`);
      return false;
    }
  }

  function hydrateUserAllowedHttpsHosts() {
    const hydrateFn = getSafeMethod(policyStore, 'hydrateKey');
    if (hydrateFn) {
      return safeResolveAndThen(
        invokePromiseSafe(() => _ReflectApply(hydrateFn, policyStore, [userHttpsHostsStorageKey()])),
        () => loadAllUserAllowedHttpsHostsMap(),
        () => loadAllUserAllowedHttpsHostsMap()
      );
    }
    return makeResolvedPromise(loadAllUserAllowedHttpsHostsMap());
  }

  function listUserAllowedHttpsHosts(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) return [];
    const mapObj = loadAllUserAllowedHttpsHostsMap();
    return _ObjectHasOwn(mapObj, pluginId) && _ArrayIsArray(mapObj[pluginId]) ? copyArrayOwn(mapObj[pluginId]) : [];
  }

  function addUserAllowedHttpsHost(pluginId, rawHostOrUrl) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, hosts: [] };
    }
    const check = parseUserAllowedHttpsHostInput(rawHostOrUrl);
    if (!check.ok) {
      return { ok: false, reason: check.reason, hosts: listUserAllowedHttpsHosts(pluginId) };
    }
    const mapObj = loadAllUserAllowedHttpsHostsMap();
    const current = _ObjectHasOwn(mapObj, pluginId) && _ArrayIsArray(mapObj[pluginId]) ? copyArrayOwn(mapObj[pluginId]) : [];
    if (!arrayIncludesOwn(current, check.host)) {
      if (current.length >= MAX_USER_ALLOWED_HTTPS_HOSTS) {
        return { ok: false, reason: 'ERR_NET_USER_HTTPS_HOST_LIMIT_EXCEEDED', hosts: current };
      }
      defineOwnDataProperty(current, current.length, check.host);
      _ArraySort(current, (a, b) => (a < b ? -1 : _Number(a > b)));
    }
    defineOwnDataProperty(mapObj, pluginId, current);
    if (!persistAllUserAllowedHttpsHostsMap(mapObj)) {
      return { ok: false, reason: 'ERR_SETTINGS_STORAGE_WRITE_FAILED', hosts: listUserAllowedHttpsHosts(pluginId) };
    }
    return { ok: true, host: check.host, hosts: copyArrayOwn(current) };
  }

  function removeUserAllowedHttpsHost(pluginId, rawHost) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, hosts: [] };
    }
    const norm = normalizeHostName(rawHost);
    const mapObj = loadAllUserAllowedHttpsHostsMap();
    const current = _ObjectHasOwn(mapObj, pluginId) && _ArrayIsArray(mapObj[pluginId]) ? mapObj[pluginId] : [];
    const next = [];
    for (let i = 0; i < current.length; i += 1) {
      if (_ObjectHasOwn(current, i) && current[i] !== norm) {
        defineOwnDataProperty(next, next.length, current[i]);
      }
    }
    if (next.length > 0) {
      defineOwnDataProperty(mapObj, pluginId, next);
    } else {
      delete mapObj[pluginId];
    }
    if (!persistAllUserAllowedHttpsHostsMap(mapObj)) {
      return { ok: false, reason: 'ERR_SETTINGS_STORAGE_WRITE_FAILED', hosts: copyArrayOwn(current) };
    }
    return { ok: true, hosts: copyArrayOwn(next) };
  }

  function bindSettingsPlugin(pluginId, spec = {}) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return false;
    }
    const existing = _MapGet(allowedSettings, pluginId);
    const isSpecObj = _Boolean(spec && typeof spec === 'object');
    const rawMaxBytes = isSpecObj && _ObjectHasOwn(spec, 'maxBytes') ? spec.maxBytes : undefined;
    const rawRevision = isSpecObj && _ObjectHasOwn(spec, 'revision') ? spec.revision : undefined;
    const hasExplicitReject = isSpecObj && _ObjectHasOwn(spec, 'rejectSecrets') && typeof spec.rejectSecrets === 'boolean';
    const fallbackRevision = _NumberIsInteger(rawRevision) ? rawRevision : 0;
    const fallbackReject = existing ? existing.rejectSecrets : true;
    _MapSet(allowedSettings, pluginId, {
      maxBytes: clampMaxBytes(rawMaxBytes),
      revision: existing ? existing.revision : fallbackRevision,
      rejectSecrets: hasExplicitReject ? spec.rejectSecrets : fallbackReject,
    });
    return true;
  }

  function hydrateLocalSettingsFallback(pluginId) {
    const hydrateFn = getSafeMethod(store, 'hydrateKey');
    if (hydrateFn) {
      return safeResolveAndThen(
        invokePromiseSafe(() => _ReflectApply(hydrateFn, store, [storageKeyFor(pluginId)])),
        () => loadPersistedSettings(pluginId),
        () => loadPersistedSettings(pluginId)
      );
    }
    return makeResolvedPromise(loadPersistedSettings(pluginId));
  }

  function hydrateSettings(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(null);
    }
    const binding = _MapGet(allowedSettings, pluginId);
    const readSettingsFn = getSafeMethod(remoteTransport, 'readSettings');
    if (readSettingsFn && isRemoteTransportConnected()) {
      return safeResolveAndThen(
        invokePromiseSafe(() => _ReflectApply(readSettingsFn, remoteTransport, [pluginId])),
        (remoteRes) => {
          const remoteOk = remoteRes && typeof remoteRes === 'object' && _ObjectHasOwn(remoteRes, 'ok') && remoteRes.ok === true;
          const remoteSnap = remoteOk ? readOwnOpt(remoteRes, 'snapshot', null) : null;
          if (remoteSnap && typeof remoteSnap === 'object') {
            const snapStatus = readOwnOpt(remoteSnap, 'status', null);
            const snapData = readOwnOpt(remoteSnap, 'data', null);
            if (snapStatus === CONFIG_SNAPSHOT_STATUSES.OK && snapData) {
              if (binding && binding.rejectSecrets !== false && findPlaintextSecretInObject(snapData).found) {
                recordErrorInternal(pluginId, CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN);
                return null;
              }
              try {
                const cached = store.setItem(storageKeyFor(pluginId), _JsonStringify(toNullProtoJsonSafe(remoteSnap)));
                if (cached === false) {
                  recordErrorInternal(pluginId, 'settings_cache_write_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED');
                }
              } catch (cacheErr) {
                recordErrorInternal(pluginId, `settings_cache_write_failed: ${cacheErr && cacheErr.message ? cacheErr.message : _String(cacheErr)}`);
              }
            }
            return remoteSnap;
          }
          return hydrateLocalSettingsFallback(pluginId);
        },
        () => hydrateLocalSettingsFallback(pluginId)
      );
    }
    return hydrateLocalSettingsFallback(pluginId);
  }

  function loadPersistedSettings(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) return null;
    try {
      const raw = store.getItem(storageKeyFor(pluginId));
      if (!raw) return null;
      const parsed = parseSafeJsonObject(raw);
      if (!parsed.ok || !parsed.data) return null;
      const rec = parsed.data;
      const recData = readOwnOpt(rec, 'data', null);
      if (!recData || typeof recData !== 'object' || _ArrayIsArray(recData)) return null;
      const binding = _MapGet(allowedSettings, pluginId);
      if (binding && binding.rejectSecrets !== false && findPlaintextSecretInObject(recData).found) {
        recordErrorInternal(pluginId, CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN);
        return null;
      }
      const recRev = readOwnOpt(rec, 'revision', undefined);
      const rev = _NumberIsInteger(recRev) && recRev >= 1 ? recRev : 1;
      if (binding && rev > binding.revision) {
        binding.revision = rev;
      }
      const recSha = readOwnOpt(rec, 'sha256', null);
      const recUpdated = readOwnOpt(rec, 'updatedAt', null);
      return {
        status: CONFIG_SNAPSHOT_STATUSES.OK,
        data: recData,
        sha256: typeof recSha === 'string' ? recSha : deterministicHexDigest(_JsonStringify(toNullProtoJsonSafe(recData))),
        reason: null,
        revision: rev,
        updatedAt: typeof recUpdated === 'string' ? recUpdated : _DateToIso(new _Date()),
        persistence: storageKind,
      };
    } catch (err) {
      recordErrorInternal(pluginId, `settings_restore_failed: ${err && err.message ? err.message : _String(err)}`);
      return null;
    }
  }

  function syncPortalAttribute() {
    if (!doc || !doc.documentElement || typeof doc.documentElement.setAttribute !== 'function') {
      return;
    }
    if (_SetSize(activePortalClaims) > 0) {
      doc.documentElement.setAttribute('data-remote-addon-host-portal-claims', _String(_SetSize(activePortalClaims)));
    } else if (typeof doc.documentElement.removeAttribute === 'function') {
      doc.documentElement.removeAttribute('data-remote-addon-host-portal-claims');
    }
  }

  function recordErrorInternal(pluginId, detail) {
    const entry = _ObjectFreeze({
      ts: _DateToIso(new _Date()),
      pluginId: _StringSlice(_String(pluginId || 'unknown'), 0, 128),
      detail: _StringSlice(redactSensitiveText(detail), 0, 2048),
    });
    defineOwnDataProperty(recordedErrors, recordedErrors.length, entry);
    if (recordedErrors.length > MAX_RECORDED_ERRORS) {
      for (let i = 1; i < recordedErrors.length; i += 1) {
        defineOwnDataProperty(recordedErrors, i - 1, recordedErrors[i]);
      }
      recordedErrors.length -= 1;
    }
    if (typeof onError === 'function') {
      try {
        onError(entry);
      } catch (cbErr) {
        lastErrorCallbackFailure = cbErr && cbErr.message ? cbErr.message : _String(cbErr);
      }
    }
    return entry;
  }

  function listActivePortalClaims() {
    const out = [];
    _SetForEach(activePortalClaims, (item) => {
      defineOwnDataProperty(out, out.length, item);
    });
    return out;
  }

  function setPortalClaim(claimId, active) {
    const key = _StringTrim(_String(claimId || ''));
    if (!key) {
      return makeBridgeFailure({ ok: false, reason: 'ERR_INVALID_PORTAL_CLAIM_ID', claimCount: _SetSize(activePortalClaims) });
    }
    if (active) {
      _SetAdd(activePortalClaims, key);
    } else {
      _SetDelete(activePortalClaims, key);
    }
    syncPortalAttribute();
    if (typeof onPortalClaimsChanged === 'function') {
      try {
        onPortalClaimsChanged(listActivePortalClaims());
      } catch (err) {
        recordErrorInternal('remote-host-bridge', `portal_claim_listener_failed: ${err && err.message ? err.message : _String(err)}`);
      }
    }
    return { ok: true, claimCount: _SetSize(activePortalClaims) };
  }

  function saveSettings(pluginId, rawJson) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, snapshot: null }));
    }
    const binding = _MapGet(allowedSettings, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', snapshot: null }));
    }
    if (typeof rawJson !== 'string') {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.SETTINGS_INVALID_JSON, snapshot: null }));
    }
    if (utf8ByteLength(rawJson) > binding.maxBytes) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SETTINGS_FILE_TOO_LARGE', snapshot: null }));
    }
    const parsed = parseSafeJsonObject(rawJson);
    if (!parsed.ok) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: parsed.reason, snapshot: null }));
    }
    if (binding.rejectSecrets !== false) {
      const secretCheck = findPlaintextSecretInObject(parsed.data);
      if (secretCheck.found) {
        return makeResolvedPromise(
          makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.SETTINGS_PLAINTEXT_SECRET_FORBIDDEN, snapshot: null })
        );
      }
    }

    const saveSettingsFn = getSafeMethod(remoteTransport, 'saveSettings');
    if (saveSettingsFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(saveSettingsFn, remoteTransport, [pluginId, rawJson]),
        (res) => {
          const resOk = res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') && res.ok === true;
          const resSnap = resOk ? readOwnOpt(res, 'snapshot', null) : null;
          if (resSnap && typeof resSnap === 'object') {
            const rawRev = readOwnOpt(resSnap, 'revision', undefined);
            const remoteRev =
              _NumberIsInteger(rawRev) && rawRev >= 0
                ? rawRev
                : binding.revision + 1;
            if (remoteRev > binding.revision) {
              binding.revision = remoteRev;
            }
            try {
              const cacheSnap = _ObjectCreate(null);
              const snapKeys = _ObjectKeys(resSnap);
              for (let kIdx = 0; kIdx < snapKeys.length; kIdx += 1) {
                const sk = snapKeys[kIdx];
                if (sk === '__proto__' || sk === 'constructor' || sk === 'prototype') continue;
                cacheSnap[sk] = toNullProtoJsonSafe(resSnap[sk]);
              }
              const cached = store.setItem(storageKeyFor(pluginId), _JsonStringify(cacheSnap));
              if (cached === false) {
                recordErrorInternal(pluginId, 'settings_cache_sync_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED');
              }
            } catch (cacheErr) {
              recordErrorInternal(pluginId, `settings_cache_sync_failed: ${cacheErr && cacheErr.message ? cacheErr.message : _String(cacheErr)}`);
            }
            if (typeof onSettingsSaved === 'function') {
              try {
                onSettingsSaved(pluginId, resSnap);
              } catch (cbErr) {
                recordErrorInternal(pluginId, `on_settings_saved_failed: ${cbErr && cbErr.message ? cbErr.message : _String(cbErr)}`);
              }
            }
            return { ok: true, reason: null, snapshot: resSnap };
          }
          const ownDiag = res && typeof res === 'object' && _ObjectHasOwn(res, 'diagnostic') ? res.diagnostic : null;
          const ownReason = res && typeof res === 'object' && _ObjectHasOwn(res, 'reason') ? res.reason : null;
          const failObj = {
            ok: false,
            reason: ownReason || 'ERR_REMOTE_SETTINGS_SAVE_FAILED',
            snapshot: null,
          };
          if (ownDiag && typeof ownDiag === 'object') {
            defineOwnDataProperty(failObj, 'diagnostic', ownDiag);
          }
          return makeBridgeFailure(failObj);
        },
        (err) => {
          recordErrorInternal(pluginId, `remote_save_settings_failed: ${err && err.message ? err.message : _String(err)}`);
          return makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_SETTINGS_SAVE_FAILED', snapshot: null });
        }
      );
    }

    let canonical;
    let safeData;
    try {
      safeData = toNullProtoJsonSafe(parsed.data);
      canonical = _JsonStringify(safeData);
    } catch (serErr) {
      const errMsg = serErr && typeof serErr.message === 'string' ? serErr.message : '';
      const reason = errMsg === 'ERR_JSON_MAX_DEPTH_EXCEEDED' ? 'ERR_JSON_MAX_DEPTH_EXCEEDED' : 'ERR_SETTINGS_INVALID_JSON';
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason, snapshot: null }));
    }
    if (utf8ByteLength(canonical) > binding.maxBytes) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SETTINGS_FILE_TOO_LARGE', snapshot: null }));
    }

    const nextRevision = binding.revision + 1;
    const updatedAt = _DateToIso(new _Date());
    const sha256 = deterministicHexDigest(canonical);
    const snapshot = {
      status: CONFIG_SNAPSHOT_STATUSES.OK,
      data: parsed.data,
      sha256,
      reason: null,
      revision: nextRevision,
      updatedAt,
      persistence: storageKind,
    };
    const snapshotForStorage = _ObjectCreate(null);
    snapshotForStorage.status = CONFIG_SNAPSHOT_STATUSES.OK;
    snapshotForStorage.data = safeData;
    snapshotForStorage.sha256 = sha256;
    snapshotForStorage.reason = null;
    snapshotForStorage.revision = nextRevision;
    snapshotForStorage.updatedAt = updatedAt;
    snapshotForStorage.persistence = storageKind;

    try {
      const written = store.setItem(storageKeyFor(pluginId), _JsonStringify(snapshotForStorage));
      if (written === false) {
        const errFn = getSafeMethod(store, 'getLastError');
        const detail = errFn ? _ReflectApply(errFn, store, []) || 'ERR_SETTINGS_STORAGE_WRITE_FAILED' : 'ERR_SETTINGS_STORAGE_WRITE_FAILED';
        recordErrorInternal(pluginId, `local_storage_write_failed: ${detail}`);
        return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SETTINGS_STORAGE_WRITE_FAILED', snapshot: null }));
      }
    } catch (err) {
      recordErrorInternal(pluginId, `local_storage_write_failed: ${err && err.message ? err.message : _String(err)}`);
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SETTINGS_STORAGE_WRITE_FAILED', snapshot: null }));
    }
    binding.revision = nextRevision;

    if (typeof onSettingsSaved === 'function') {
      try {
        onSettingsSaved(pluginId, snapshot);
      } catch (err) {
        recordErrorInternal(pluginId, `on_settings_saved_failed: ${err && err.message ? err.message : _String(err)}`);
      }
    }

    return makeResolvedPromise({ ok: true, reason: null, snapshot });
  }

  function reportError(pluginId, detail) {
    recordErrorInternal(pluginId, detail);
  }

  function ping() {
    return makeResolvedPromise({
      ok: true,
      docGenId: _Number(docGenId) || 1,
      profileId: _String(profileId || HOST_SURFACES.REMOTE_WEB),
      mode: isRemoteTransportConnected() ? BRIDGE_SYNC_MODES.REMOTE_SYNC : BRIDGE_SYNC_MODES.BROWSER_LOCAL,
      storageKind,
      remoteBridge: getRemoteBridgeStatus(),
    });
  }

  function readConfigScope(pluginId, scopeId) {
    const readScopeFn = getSafeMethod(remoteTransport, 'readConfigScope');
    if (readScopeFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(readScopeFn, remoteTransport, [pluginId, scopeId]),
        (res) => makeBridgeFailure(res),
        (err) => {
          recordErrorInternal(pluginId, `read_config_scope_failed:${scopeId}: ${err && err.message ? err.message : _String(err)}`);
          return makeBridgeFailure({
            ok: false,
            scopeId: _String(scopeId || ''),
            status: CONFIG_SNAPSHOT_STATUSES.ERROR,
            data: null,
            rawText: null,
            sha256: null,
            reason: 'ERR_REMOTE_CONFIG_READ_FAILED',
          });
        }
      );
    }

    const packedKey = `${pluginId}:${scopeId}`;
    if (_MapHas(packedConfigScopes, packedKey)) {
      const snap = _MapGet(packedConfigScopes, packedKey);
      const snapData = readOwnOpt(snap, 'data', undefined);
      const snapRawText = readOwnOpt(snap, 'rawText', null);
      const snapSha = readOwnOpt(snap, 'sha256', null);
      return makeResolvedPromise({
        ok: true,
        scopeId: _String(scopeId || ''),
        status: CONFIG_SNAPSHOT_STATUSES.OK,
        data: snapData !== undefined ? snapData : null,
        rawText: typeof snapRawText === 'string' ? snapRawText : null,
        sha256: typeof snapSha === 'string' ? snapSha : null,
        reason: null,
        persistence: CONFIG_PERSISTENCE_MODES.PACKED_READONLY,
      });
    }

    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        scopeId: _String(scopeId || ''),
        status: CONFIG_SNAPSHOT_STATUSES.UNAVAILABLE,
        data: null,
        rawText: null,
        sha256: null,
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
      })
    );
  }

  function writeConfigScope(pluginId, scopeId, rawJson, opts = {}) {
    const writeScopeFn = getSafeMethod(remoteTransport, 'writeConfigScope');
    if (writeScopeFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(writeScopeFn, remoteTransport, [pluginId, scopeId, rawJson, opts]),
        (res) => makeBridgeFailure(res),
        (err) => {
          recordErrorInternal(pluginId, `write_config_scope_failed:${scopeId}: ${err && err.message ? err.message : _String(err)}`);
          return makeBridgeFailure({
            ok: false,
            reason: 'ERR_REMOTE_CONFIG_WRITE_FAILED',
            currentSha256: null,
            snapshot: null,
          });
        }
      );
    }

    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_READ_ONLY',
        currentSha256: null,
        snapshot: null,
      })
    );
  }

  function refreshConfigScope(pluginId, scopeId) {
    const refreshScopeFn = getSafeMethod(remoteTransport, 'refreshConfigScope');
    if (refreshScopeFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(refreshScopeFn, remoteTransport, [pluginId, scopeId]),
        (res) => makeBridgeFailure(res),
        (err) => {
          recordErrorInternal(pluginId, `refresh_config_scope_failed:${scopeId}: ${err && err.message ? err.message : _String(err)}`);
          return makeBridgeFailure({
            ok: false,
            scopeId: _String(scopeId || ''),
            hostRefreshed: false,
            hostRefreshReason: 'ERR_REMOTE_CONFIG_REFRESH_FAILED',
            reason: 'ERR_REMOTE_CONFIG_REFRESH_FAILED',
          });
        }
      );
    }
    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        scopeId: _String(scopeId || ''),
        hostRefreshed: false,
        hostRefreshReason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
      })
    );
  }

  function invokeConfigAction(pluginId, scopeId, actionId, actionPayload = {}) {
    const invokeActionFn = getSafeMethod(remoteTransport, 'invokeConfigAction');
    if (invokeActionFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(invokeActionFn, remoteTransport, [pluginId, scopeId, actionId, actionPayload]),
        (res) => makeBridgeFailure(res),
        (err) => {
          recordErrorInternal(
            pluginId,
            `invoke_config_action_failed:${scopeId}:${actionId}: ${err && err.message ? err.message : _String(err)}`
          );
          return makeBridgeFailure({
            ok: false,
            scopeId: _String(scopeId || ''),
            actionId: _String(actionId || ''),
            reason: 'ERR_REMOTE_CONFIG_ACTION_FAILED',
          });
        }
      );
    }
    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        scopeId: _String(scopeId || ''),
        actionId: _String(actionId || ''),
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
      })
    );
  }

  function listConfigBackups(pluginId, scopeId) {
    const listBackupsFn = getSafeMethod(remoteTransport, 'listConfigBackups');
    if (listBackupsFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(listBackupsFn, remoteTransport, [pluginId, scopeId]),
        (res) => makeBridgeFailure(res),
        () => makeBridgeFailure({ ok: false, scopeId: _String(scopeId || ''), backups: [], reason: 'ERR_REMOTE_CONFIG_BACKUP_LIST_FAILED' })
      );
    }
    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        scopeId: _String(scopeId || ''),
        backups: [],
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
      })
    );
  }

  function restoreConfigBackup(pluginId, scopeId, opts = {}) {
    const restoreBackupFn = getSafeMethod(remoteTransport, 'restoreConfigBackup');
    if (restoreBackupFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(restoreBackupFn, remoteTransport, [pluginId, scopeId, opts]),
        (res) => makeBridgeFailure(res),
        () => makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_CONFIG_BACKUP_RESTORE_FAILED', currentSha256: null, snapshot: null })
      );
    }
    return makeResolvedPromise(
      makeBridgeFailure({
        ok: false,
        reason: 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE',
        currentSha256: null,
        snapshot: null,
      })
    );
  }

  function writeClipboardText(text) {
    const nav = readPropExcludingObjectProto(win, 'navigator');
    const navClip = nav && typeof nav === 'object' ? readPropExcludingObjectProto(nav, 'clipboard') : null;
    const writeTextFn = navClip && typeof navClip === 'object' ? readPropExcludingObjectProto(navClip, 'writeText') : null;
    if (!navClip || typeof writeTextFn !== 'function') {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' }));
    }
    const clean = typeof text === 'string' ? text : _String(text || '');
    return invokePromiseSafe(
      () => _ReflectApply(writeTextFn, navClip, [clean]),
      () => ({ ok: true, reason: null }),
      () => makeBridgeFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
    );
  }

  function openExternal(rawUrl) {
    const syntax = validateRawUrlSyntax(typeof rawUrl === 'string' ? rawUrl : '');
    if (!syntax.ok) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    let parsedUrl = null;
    try {
      parsedUrl = parseUrlSafe(syntax.url);
    } catch (_uErr) {
      parsedUrl = null;
    }
    if (!parsedUrl || _getUrlProtocol(parsedUrl) !== 'https:' || _getUrlUsername(parsedUrl) || _getUrlPassword(parsedUrl)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    const winOpenFn = readPropExcludingObjectProto(win, 'open');
    if (!win || typeof winOpenFn !== 'function') {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    try {
      _ReflectApply(winOpenFn, win, [
        `${_getUrlOrigin(parsedUrl)}${_getUrlPathname(parsedUrl)}${_getUrlSearch(parsedUrl)}`,
        '_blank',
        'noopener,noreferrer',
      ]);
      return makeResolvedPromise({ ok: true, reason: null });
    } catch (_err) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
    }
  }

  function bindNetPlugin(pluginId, spec) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) return false;
    const netSpec = spec && typeof spec === 'object' ? spec : null;
    const rawHosts = netSpec && _ObjectHasOwn(netSpec, 'httpsHosts') ? netSpec.httpsHosts : null;
    const httpsHosts = _ArrayIsArray(rawHosts) ? copyArrayOwn(rawHosts) : [];
    const userApprovedHttps = !!(netSpec && _ObjectHasOwn(netSpec, 'userApprovedHttps') && netSpec.userApprovedHttps === true);
    const rawLoopback = netSpec && _ObjectHasOwn(netSpec, 'localLoopback') ? netSpec.localLoopback : null;
    const localLoopback = _ArrayIsArray(rawLoopback) ? copyArrayOwn(rawLoopback) : [];
    const externalDynamic = !!(netSpec && _ObjectHasOwn(netSpec, 'externalDynamic') && netSpec.externalDynamic === true);
    _MapSet(allowedNet, pluginId, { httpsHosts, userApprovedHttps, localLoopback, externalDynamic });
    return true;
  }

  function bindSecretsPlugin(pluginId, spec = {}) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) return false;
    const rawKeys = _Number(spec && _ObjectHasOwn(spec, 'maxKeys') ? spec.maxKeys : undefined);
    const maxKeys = _NumberIsInteger(rawKeys)
      ? _MathMax(1, _MathMin(MAX_SECRET_KEYS_LIMIT, rawKeys))
      : DEFAULT_MAX_SECRET_KEYS;
    const rawBytes = _Number(spec && _ObjectHasOwn(spec, 'maxBytes') ? spec.maxBytes : undefined);
    const maxBytes = _NumberIsInteger(rawBytes)
      ? _MathMax(MIN_MAX_SECRET_BYTES, _MathMin(MAX_SECRET_BYTES_LIMIT, rawBytes))
      : DEFAULT_MAX_SECRET_BYTES;
    _MapSet(allowedSecrets, pluginId, {
      maxKeys,
      maxBytes,
      allowRead: !!(spec && _ObjectHasOwn(spec, 'allowRead') && spec.allowRead === true),
    });
    return true;
  }

  function getSessionSecretsBucket(pluginId, createIfMissing = false) {
    let bucket = _MapGet(sessionSecrets, pluginId);
    if (!bucket && createIfMissing) {
      bucket = new _Map();
      _MapSet(sessionSecrets, pluginId, bucket);
    }
    return bucket || null;
  }

  function secretsSet(pluginId, rawKey, rawValue) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedSecrets, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' }));
    }
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: kc.reason }));
    const vc = validateSecretValue(rawValue);
    if (!vc.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: vc.reason }));

    const secretsSetFn = getSafeMethod(remoteTransport, 'secretsSet');
    if (secretsSetFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(secretsSetFn, remoteTransport, [pluginId, kc.key, vc.value]),
        (res) => finalizeSecretsRemoteResult(res, 'ERR_REMOTE_SECRETS_SET_FAILED'),
        () => makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_SECRETS_SET_FAILED' })
      );
    }

    const bucket = getSessionSecretsBucket(pluginId, true);
    const isNew = !_MapHas(bucket, kc.key);
    if (isNew && _MapSize(bucket) >= binding.maxKeys) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SECRETS_MAX_KEYS_EXCEEDED' }));
    }
    let projectedBytes = vc.byteLength;
    _MapForEach(bucket, (rec, k) => {
      if (k === kc.key) return;
      projectedBytes += _Number(rec && rec.byteLength) || 0;
    });
    if (projectedBytes > binding.maxBytes) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SECRETS_QUOTA_EXCEEDED' }));
    }
    const updatedAt = _DateToIso(new _Date());
    _MapSet(bucket, kc.key, { value: vc.value, byteLength: vc.byteLength, updatedAt });
    return makeResolvedPromise({
      ok: true,
      key: kc.key,
      persistence: SECRETS_PERSISTENCE_MODES.SESSION_MEMORY,
      updatedAt,
      reason: null,
    });
  }

  function secretsHas(pluginId, rawKey) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedSecrets, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, reason: 'ERR_SECRETS_NOT_DECLARED' }));
    }
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, reason: kc.reason }));

    const secretsHasFn = getSafeMethod(remoteTransport, 'secretsHas');
    if (secretsHasFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(secretsHasFn, remoteTransport, [pluginId, kc.key]),
        (res) => finalizeSecretsRemoteResult(res, 'ERR_REMOTE_SECRETS_HAS_FAILED', { exists: false }),
        () => makeBridgeFailure({ ok: false, exists: false, reason: 'ERR_REMOTE_SECRETS_HAS_FAILED' })
      );
    }

    const bucket = getSessionSecretsBucket(pluginId, false);
    return makeResolvedPromise({
      ok: true,
      exists: !!(bucket && _MapHas(bucket, kc.key)),
      persistence: SECRETS_PERSISTENCE_MODES.SESSION_MEMORY,
      reason: null,
    });
  }

  function secretsGet(pluginId, rawKey) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, value: undefined, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedSecrets, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, value: undefined, reason: 'ERR_SECRETS_NOT_DECLARED' }));
    }
    if (!binding.allowRead) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, value: undefined, reason: 'ERR_SECRETS_READ_NOT_ALLOWED' }));
    }
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, exists: false, value: undefined, reason: kc.reason }));

    const secretsGetFn = getSafeMethod(remoteTransport, 'secretsGet');
    if (secretsGetFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(secretsGetFn, remoteTransport, [pluginId, kc.key]),
        (res) => finalizeSecretsRemoteResult(res, 'ERR_REMOTE_SECRETS_GET_FAILED', { exists: false, value: undefined }),
        () => makeBridgeFailure({ ok: false, exists: false, value: undefined, reason: 'ERR_REMOTE_SECRETS_GET_FAILED' })
      );
    }

    const bucket = getSessionSecretsBucket(pluginId, false);
    const rec = bucket ? _MapGet(bucket, kc.key) : null;
    if (!rec) {
      return makeResolvedPromise({
        ok: true,
        exists: false,
        value: undefined,
        persistence: SECRETS_PERSISTENCE_MODES.SESSION_MEMORY,
        reason: null,
      });
    }
    return makeResolvedPromise({
      ok: true,
      exists: true,
      value: rec.value,
      persistence: SECRETS_PERSISTENCE_MODES.SESSION_MEMORY,
      reason: null,
    });
  }

  function secretsDelete(pluginId, rawKey) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, deleted: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedSecrets, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, deleted: false, reason: 'ERR_SECRETS_NOT_DECLARED' }));
    }
    const kc = validateSecretKey(rawKey);
    if (!kc.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, deleted: false, reason: kc.reason }));

    const secretsDeleteFn = getSafeMethod(remoteTransport, 'secretsDelete');
    if (secretsDeleteFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(secretsDeleteFn, remoteTransport, [pluginId, kc.key]),
        (res) => {
          if (res && typeof res === 'object' && _ObjectHasOwn(res, 'ok')) return makeBridgeFailure(res);
          return makeBridgeFailure({ ok: false, deleted: false, reason: 'ERR_REMOTE_SECRETS_DELETE_FAILED' });
        },
        () => makeBridgeFailure({ ok: false, deleted: false, reason: 'ERR_REMOTE_SECRETS_DELETE_FAILED' })
      );
    }

    const bucket = getSessionSecretsBucket(pluginId, false);
    const deleted = !!(bucket && _MapDelete(bucket, kc.key));
    return makeResolvedPromise({ ok: true, deleted, reason: null });
  }

  function secretsList(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, keys: [], reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedSecrets, pluginId);
    if (!binding) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, keys: [], reason: 'ERR_SECRETS_NOT_DECLARED' }));
    }

    const secretsListFn = getSafeMethod(remoteTransport, 'secretsList');
    if (secretsListFn && isRemoteTransportConnected()) {
      return invokePromiseSafe(
        () => _ReflectApply(secretsListFn, remoteTransport, [pluginId]),
        (res) => finalizeSecretsRemoteResult(res, 'ERR_REMOTE_SECRETS_LIST_FAILED', { keys: [] }),
        () => makeBridgeFailure({ ok: false, keys: [], reason: 'ERR_REMOTE_SECRETS_LIST_FAILED' })
      );
    }

    const bucket = getSessionSecretsBucket(pluginId, false);
    const keys = [];
    if (bucket) {
      _MapForEach(bucket, (_rec, k) => {
        defineOwnDataProperty(keys, keys.length, k);
      });
      _ArraySort(keys, (a, b) => (a < b ? -1 : _Number(a > b)));
    }
    return makeResolvedPromise({
      ok: true,
      keys,
      persistence: SECRETS_PERSISTENCE_MODES.SESSION_MEMORY,
      reason: null,
    });
  }

  function getEffectiveHttpsHosts(pluginId, binding) {
    const merged = [];
    const seen = new _Set();
    const pushHost = (h) => {
      const norm = normalizeHostName(h);
      if (norm && !_SetHas(seen, norm)) {
        _SetAdd(seen, norm);
        defineOwnDataProperty(merged, merged.length, norm);
      }
    };
    const staticList = _ArrayIsArray(binding.httpsHosts) ? binding.httpsHosts : [];
    for (let i = 0; i < staticList.length; i += 1) {
      if (_ObjectHasOwn(staticList, i)) pushHost(staticList[i]);
    }
    if (binding.userApprovedHttps) {
      const userList = listUserAllowedHttpsHosts(pluginId);
      for (let i = 0; i < userList.length; i += 1) {
        if (_ObjectHasOwn(userList, i)) pushHost(userList[i]);
      }
    }
    return merged;
  }

  function detectGmXhr() {
    return capturedGmXhrAtInit;
  }

  function extractResponseHeaderValue(rawHeaders, headerName) {
    if (typeof rawHeaders !== 'string' || !rawHeaders) return null;
    const target = _StringToLowerCase(_String(headerName || ''));
    let pos = 0;
    const len = rawHeaders.length;
    while (pos <= len) {
      const nlIdx = _StringIndexOf(rawHeaders, '\n', pos);
      const end = nlIdx === -1 ? len : nlIdx;
      const line = _StringSlice(rawHeaders, pos, end);
      const idx = _StringIndexOf(line, ':');
      if (idx > 0) {
        if (_StringToLowerCase(_StringTrim(_StringSlice(line, 0, idx))) === target) {
          return _StringTrim(_StringSlice(line, idx + 1));
        }
      }
      if (nlIdx === -1) break;
      pos = nlIdx + 1;
    }
    return null;
  }

  function stripSensitiveHeadersForCrossOrigin(headersObj, injectedNamesSet) {
    const out = _ObjectCreate(null);
    if (!headersObj || typeof headersObj !== 'object') return out;
    const keys = _ObjectKeys(headersObj);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const lower = _StringToLowerCase(k);
      if (_SetHas(SENSITIVE_REDIRECT_HEADERS, lower) || (injectedNamesSet && _SetHas(injectedNamesSet, lower))) {
        continue;
      }
      defineOwnDataProperty(out, k, headersObj[k]);
    }
    return out;
  }

  function hasAnySensitiveHeader(headersObj, injectedNamesSet) {
    if (!headersObj || typeof headersObj !== 'object') return false;
    const keys = _ObjectKeys(headersObj);
    for (let i = 0; i < keys.length; i += 1) {
      const lower = _StringToLowerCase(keys[i]);
      if (_SetHas(SENSITIVE_REDIRECT_HEADERS, lower) || (injectedNamesSet && _SetHas(injectedNamesSet, lower))) {
        return true;
      }
    }
    return false;
  }

  function isLoopbackUrl(rawUrl) {
    try {
      const parsed = parseUrlSafe(_String(rawUrl || ''));
      const h = _StringToLowerCase(_String(_getUrlHostname(parsed) || ''));
      return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
    } catch (_err) {
      return false;
    }
  }

  function handleNetXhrLoad(resp, currentUrl, currentHeaders, injectedNamesSet, init, effectiveHttpsHosts, resolve) {
    // Defense-in-depth re-validation if a userscript engine ignored redirect:'manual'.
    const rawFinalUrl = readPropExcludingObjectProto(resp, 'finalUrl');
    const finalUrl = typeof rawFinalUrl === 'string' && rawFinalUrl ? rawFinalUrl : currentUrl;
    if (finalUrl !== currentUrl) {
      const finalCheck = evaluateNetRequest(finalUrl, { method: 'GET' }, {
        httpsHosts: effectiveHttpsHosts,
        localLoopback: [],
        forbiddenHosts: getForbiddenHostsList(),
        allowLoopback: false,
      });
      if (!finalCheck.ok) {
        resolve(
          shadowThenableOnResolvedValue(
            makeBridgeFailure({ ok: false, reason: `ERR_NET_REDIRECT_FORBIDDEN:${finalCheck.reason}` })
          )
        );
        return;
      }
      try {
        const finalOrigin = _getUrlOrigin(parseUrlSafe(finalUrl));
        const curOrigin = _getUrlOrigin(parseUrlSafe(currentUrl));
        if (
          (finalOrigin === 'null' || curOrigin === 'null' || finalOrigin !== curOrigin) &&
          hasAnySensitiveHeader(currentHeaders, injectedNamesSet)
        ) {
          resolve(
            shadowThenableOnResolvedValue(
              makeBridgeFailure({ ok: false, reason: 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE' })
            )
          );
          return;
        }
      } catch (_urlErr) {
        resolve(
          shadowThenableOnResolvedValue(
            makeBridgeFailure({ ok: false, reason: 'ERR_NET_REDIRECT_FORBIDDEN:ERR_NET_INVALID_URL' })
          )
        );
        return;
      }
    }
    const rawBodyText = readPropExcludingObjectProto(resp, 'responseText');
    const bodyText = rawBodyText === undefined || rawBodyText === null ? '' : _String(rawBodyText);
    const rawMaxBytes =
      init && typeof init === 'object' && _ObjectHasOwn(init, 'maxResponseBytes')
        ? _Number(init.maxResponseBytes)
        : _NumberNaN;
    const maxBytes = _NumberIsFinite(rawMaxBytes)
      ? _MathMin(4 * 1024 * 1024, _MathMax(1024, rawMaxBytes))
      : 2 * 1024 * 1024;
    if (utf8ByteLength(bodyText) > maxBytes) {
      resolve(shadowThenableOnResolvedValue(makeBridgeFailure({ ok: false, reason: 'ERR_NET_RESPONSE_TOO_LARGE' })));
      return;
    }
    const rawStatus = readPropExcludingObjectProto(resp, 'status');
    const rawStatusText = readPropExcludingObjectProto(resp, 'statusText');
    resolve(shadowThenableOnResolvedValue({
      ok: true,
      status: _Number(rawStatus) || 0,
      statusText: rawStatusText === undefined || rawStatusText === null ? '' : _String(rawStatusText),
      headers: {},
      bodyText,
      url: finalUrl,
      channel: NET_CHANNELS.HTTPS,
    }));
  }

  function resolveLoopbackNetFetch(pluginId, rawUrl, init, binding) {
    const declaredLoopback = _ArrayIsArray(binding.localLoopback) ? binding.localLoopback : [];
    const isExternalDynamic = binding.externalDynamic === true;
    const loopbackNetFetchFn = getSafeMethod(remoteTransport, 'netFetch');
    if (
      !isExternalDynamic &&
      loopbackNetFetchFn &&
      declaredLoopback.length > 0
    ) {
      if (!isRemoteTransportConnected()) {
        return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' }));
      }
      return invokePromiseSafe(
        () => _ReflectApply(loopbackNetFetchFn, remoteTransport, [pluginId, rawUrl, init]),
        (res) => makeBridgeFailure(res),
        () => makeBridgeFailure({ ok: false, reason: 'ERR_NET_REQUEST_FAILED' })
      );
    }
    return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.NET_LOOPBACK_NOT_SUPPORTED }));
  }

  function buildPlainHeadersFromPlan(plan) {
    const out = _ObjectCreate(null);
    const keys = plan.headers && typeof plan.headers === 'object' ? _ObjectKeys(plan.headers) : [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      defineOwnDataProperty(out, k, plan.headers[k]);
    }
    return out;
  }

  function mergeSessionSecretHeaders(pluginId, rawSecretHeaders, baseHeaders) {
    const bucket = getSessionSecretsBucket(pluginId, false);
    const secretRes = resolveSecretHeaders(rawSecretHeaders, (secretKey) => {
      const rec = bucket ? _MapGet(bucket, secretKey) : null;
      if (!rec) return { ok: false, reason: `ERR_SECRET_NOT_FOUND:${secretKey}` };
      return { ok: true, value: rec.value };
    });
    if (!secretRes.ok) return { ok: false, reason: secretRes.reason };

    const injectedNamesSet = new _Set();
    const injectedList = _ArrayIsArray(secretRes.injectedHeaderNames) ? secretRes.injectedHeaderNames : [];
    for (let i = 0; i < injectedList.length; i += 1) {
      if (!_ObjectHasOwn(injectedList, i)) continue;
      _SetAdd(injectedNamesSet, _StringToLowerCase(_String(injectedList[i])));
    }
    const merged = _ObjectCreate(null);
    const curKeys = _ObjectKeys(baseHeaders);
    for (let i = 0; i < curKeys.length; i += 1) {
      const k = curKeys[i];
      if (_SetHas(injectedNamesSet, _StringToLowerCase(k))) continue;
      defineOwnDataProperty(merged, k, baseHeaders[k]);
    }
    const secHeaderKeys = secretRes.headers && typeof secretRes.headers === 'object' ? _ObjectKeys(secretRes.headers) : [];
    for (let i = 0; i < secHeaderKeys.length; i += 1) {
      const k = secHeaderKeys[i];
      defineOwnDataProperty(merged, k, secretRes.headers[k]);
    }
    return { ok: true, headers: merged, injectedNamesSet };
  }

  function handleGmXhrRedirect(hopCtx, hop, curUrl, curMethod, curHeaders, curBody, status, loc, sendHop) {
    if (hop >= MAX_HTTPS_REDIRECTS) {
      hopCtx.finish(makeBridgeFailure({ ok: false, reason: 'ERR_NET_TOO_MANY_REDIRECTS' }));
      return;
    }
    let nextUrl;
    try {
      nextUrl = _getUrlHref(parseUrlSafe(loc, curUrl));
    } catch (_uErr) {
      hopCtx.finish(makeBridgeFailure({ ok: false, reason: 'ERR_NET_REDIRECT_FORBIDDEN:ERR_NET_INVALID_URL' }));
      return;
    }
    let nextMethod = curMethod;
    if (status === 301 || status === 302 || status === 303) {
      nextMethod = curMethod === 'HEAD' ? 'HEAD' : 'GET';
    }
    const nextBody = nextMethod === 'GET' || nextMethod === 'HEAD' ? undefined : curBody;
    const nextCheck = evaluateNetRequest(nextUrl, { method: nextMethod }, {
      httpsHosts: hopCtx.effectiveHttpsHosts,
      localLoopback: [],
      forbiddenHosts: getForbiddenHostsList(),
      allowLoopback: false,
    });
    if (!nextCheck.ok) {
      hopCtx.finish(makeBridgeFailure({ ok: false, reason: `ERR_NET_REDIRECT_FORBIDDEN:${nextCheck.reason}` }));
      return;
    }
    let sameOrigin;
    try {
      const nextOrigin = _getUrlOrigin(parseUrlSafe(nextCheck.url));
      const prevOrigin = _getUrlOrigin(parseUrlSafe(curUrl));
      sameOrigin = nextOrigin !== 'null' && prevOrigin !== 'null' && nextOrigin === prevOrigin;
    } catch (_origErr) {
      sameOrigin = false;
    }
    const nextHeaders = sameOrigin
      ? curHeaders
      : stripSensitiveHeadersForCrossOrigin(curHeaders, hopCtx.injectedNamesSet);
    sendHop(hop + 1, nextCheck.url, nextMethod, nextHeaders, nextBody);
  }

  function attachXhrAbortListener(extSignal, getActiveXhr, finish) {
    if (!extSignal || typeof extSignal !== 'object') return null;
    let addFn = null;
    try {
      addFn = readPropExcludingObjectProto(extSignal, 'addEventListener');
    } catch (_err) {
      return null;
    }
    if (typeof addFn !== 'function') return null;
    const onExtAbort = () => {
      const activeXhr = getActiveXhr();
      if (activeXhr && typeof activeXhr === 'object') {
        let abortFn = null;
        try {
          abortFn = readPropExcludingObjectProto(activeXhr, 'abort');
        } catch (_readErr) {
          abortFn = null;
        }
        if (typeof abortFn === 'function') {
          try {
            _ReflectApply(abortFn, activeXhr, []);
          } catch (abortErr) {
            recordErrorInternal('remote-host-bridge', `xhr_abort_failed: ${abortErr && abortErr.message ? abortErr.message : _String(abortErr)}`);
          }
        }
      }
      finish(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true }));
    };
    try {
      _ReflectApply(addFn, extSignal, ['abort', onExtAbort, ONCE_LISTENER_OPTIONS]);
      return onExtAbort;
    } catch (addErr) {
      recordErrorInternal('remote-host-bridge', `xhr_abort_attach_failed: ${addErr && addErr.message ? addErr.message : _String(addErr)}`);
      return null;
    }
  }

  function buildGmXhrHopOptions(hopCtx, hop, curUrl, curMethod, curHeaders, curBody, timeoutVal, init, sendHop) {
    const xhrOpts = _ObjectCreate(null);
    defineOwnDataProperty(xhrOpts, 'method', curMethod);
    defineOwnDataProperty(xhrOpts, 'url', curUrl);
    defineOwnDataProperty(xhrOpts, 'headers', curHeaders);
    defineOwnDataProperty(xhrOpts, 'data', curBody);
    defineOwnDataProperty(xhrOpts, 'anonymous', true);
    defineOwnDataProperty(xhrOpts, 'redirect', 'manual');
    defineOwnDataProperty(xhrOpts, 'timeout', timeoutVal);
    defineOwnDataProperty(xhrOpts, 'onload', (resp) => {
      const status = _Number(readPropExcludingObjectProto(resp, 'status')) || 0;
      const loc = extractResponseHeaderValue(readPropExcludingObjectProto(resp, 'responseHeaders'), 'location');
      if (_SetHas(REDIRECT_STATUS_CODES, status) && loc) {
        handleGmXhrRedirect(hopCtx, hop, curUrl, curMethod, curHeaders, curBody, status, loc, sendHop);
        return;
      }
      handleNetXhrLoad(resp, curUrl, curHeaders, hopCtx.injectedNamesSet, init, hopCtx.effectiveHttpsHosts, hopCtx.finish);
    });
    defineOwnDataProperty(xhrOpts, 'onerror', () => hopCtx.finish(makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_NET_REQUEST_FAILED' })));
    defineOwnDataProperty(xhrOpts, 'ontimeout', () => hopCtx.finish(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.NET_TIMEOUT })));
    return xhrOpts;
  }

  function detachXhrAbortListener(extSignal, onExtAbort) {
    if (!extSignal || !onExtAbort || typeof extSignal !== 'object') return;
    let rmFn = null;
    try {
      rmFn = readPropExcludingObjectProto(extSignal, 'removeEventListener');
    } catch (_readErr) {
      return;
    }
    if (typeof rmFn !== 'function') return;
    try {
      _ReflectApply(rmFn, extSignal, ['abort', onExtAbort]);
    } catch (rmErr) {
      recordErrorInternal('remote-host-bridge', `xhr_abort_detach_failed: ${rmErr && rmErr.message ? rmErr.message : _String(rmErr)}`);
    }
  }

  function executeGmXhrFetch(xhrFn, plan, finalHeaders, injectedNamesSet, initialBody, timeoutVal, extSignal, init, effectiveHttpsHosts) {
    return hardenReturnedPromise(new _Promise((resolve) => {
      const state = { settled: false, activeXhr: null, onExtAbort: null };
      const finish = (val) => {
        if (state.settled) return;
        state.settled = true;
        detachXhrAbortListener(extSignal, state.onExtAbort);
        resolve(shadowThenableOnResolvedValue(val));
      };
      state.onExtAbort = attachXhrAbortListener(extSignal, () => state.activeXhr, finish);
      const hopCtx = { finish, effectiveHttpsHosts, injectedNamesSet };
      const sendHop = (hop, curUrl, curMethod, curHeaders, curBody) => {
        if (state.settled || isSignalAbortedSafe(extSignal)) {
          finish(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true }));
          return;
        }
        try {
          state.activeXhr = xhrFn(buildGmXhrHopOptions(hopCtx, hop, curUrl, curMethod, curHeaders, curBody, timeoutVal, init, sendHop));
        } catch (_err) {
          finish(makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_NET_REQUEST_FAILED' }));
        }
      };
      sendHop(0, plan.url, plan.method, finalHeaders, initialBody);
    }));
  }

  function resolveSecretHeadersPlan(pluginId, rawSecretHeaders, isExternalDynamic, rawUrl, init, baseHeaders) {
    const hasSecretHeaders = !!(
      rawSecretHeaders && typeof rawSecretHeaders === 'object' && _ObjectKeys(rawSecretHeaders).length > 0
    );
    const secretsBinding = _MapGet(allowedSecrets, pluginId);
    if (hasSecretHeaders || (rawSecretHeaders !== undefined && rawSecretHeaders !== null)) {
      if (!secretsBinding) {
        return { immediate: makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' })) };
      }
      if (isExternalDynamic) {
        return { immediate: makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN' })) };
      }
    }
    const secretNetFetchFn = getSafeMethod(remoteTransport, 'netFetch');
    if (
      hasSecretHeaders &&
      secretsBinding &&
      !isExternalDynamic &&
      secretNetFetchFn &&
      isRemoteTransportConnected()
    ) {
      return {
        immediate: invokePromiseSafe(
          () => _ReflectApply(secretNetFetchFn, remoteTransport, [pluginId, rawUrl, init]),
          (res) => makeBridgeFailure(res),
          () => makeBridgeFailure({ ok: false, reason: 'ERR_NET_REQUEST_FAILED' })
        ),
      };
    }
    if (!hasSecretHeaders) return { immediate: null, headers: baseHeaders, injectedNamesSet: null };
    const merged = mergeSessionSecretHeaders(pluginId, rawSecretHeaders, baseHeaders);
    if (!merged.ok) {
      return { immediate: makeResolvedPromise(makeBridgeFailure({ ok: false, reason: merged.reason })) };
    }
    return { immediate: null, headers: merged.headers, injectedNamesSet: merged.injectedNamesSet };
  }

  function parseGmXhrFetchInit(initObj) {
    const rawTimeoutVal = initObj && _ObjectHasOwn(initObj, 'timeoutMs') ? _Number(initObj.timeoutMs) : _NumberNaN;
    const timeoutVal = _NumberIsFinite(rawTimeoutVal) ? _MathMin(30000, _MathMax(500, rawTimeoutVal)) : 15000;
    const initialBody = initObj && _ObjectHasOwn(initObj, 'body') && typeof initObj.body === 'string' ? initObj.body : undefined;
    const extSignal =
      initObj && _ObjectHasOwn(initObj, 'signal') && initObj.signal && typeof initObj.signal === 'object'
        ? initObj.signal
        : null;
    return { timeoutVal, initialBody, extSignal };
  }

  function tryRemoteTransportFallback(pluginId, rawUrl, initObj, isExternalDynamic) {
    const netFetchFn = getSafeMethod(remoteTransport, 'netFetch');
    if (!isExternalDynamic && netFetchFn && isRemoteTransportConnected()) {
      const cleanForwardInit = { ...(initObj || {}) };
      delete cleanForwardInit.secretHeaders;
      return invokePromiseSafe(
        () => _ReflectApply(netFetchFn, remoteTransport, [pluginId, rawUrl, cleanForwardInit]),
        (res) => makeBridgeFailure(res),
        () => makeBridgeFailure({ ok: false, reason: 'ERR_NET_REQUEST_FAILED' })
      );
    }
    return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_REMOTE_NET_TRANSPORT_UNAVAILABLE' }));
  }

  function netFetch(pluginId, rawUrl, init = {}) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedNet, pluginId);
    if (!binding) return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: 'ERR_NET_NOT_DECLARED' }));
    if (isLoopbackUrl(rawUrl)) return resolveLoopbackNetFetch(pluginId, rawUrl, init, binding);

    const effectiveHttpsHosts = getEffectiveHttpsHosts(pluginId, binding);
    if (effectiveHttpsHosts.length === 0) {
      const reason = binding.userApprovedHttps ? 'ERR_NET_USER_HTTPS_HOST_NOT_APPROVED' : 'ERR_NET_NOT_DECLARED';
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason }));
    }
    const plan = evaluateNetRequest(rawUrl, init, {
      httpsHosts: effectiveHttpsHosts,
      localLoopback: [],
      forbiddenHosts: getForbiddenHostsList(),
      allowLoopback: false,
    });
    if (!plan.ok) return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: plan.reason }));

    const isExternalDynamic = binding.externalDynamic === true;
    const initObj = init && typeof init === 'object' ? init : null;
    const rawSecretHeaders = initObj && _ObjectHasOwn(initObj, 'secretHeaders') ? initObj.secretHeaders : undefined;
    const secretPlan = resolveSecretHeadersPlan(
      pluginId,
      rawSecretHeaders,
      isExternalDynamic,
      rawUrl,
      init,
      buildPlainHeadersFromPlan(plan)
    );
    if (secretPlan.immediate !== null) return secretPlan.immediate;

    const xhrFn = detectGmXhr();
    if (!xhrFn) return tryRemoteTransportFallback(pluginId, rawUrl, initObj, isExternalDynamic);

    const { timeoutVal, initialBody, extSignal } = parseGmXhrFetchInit(initObj);
    if (isSignalAbortedSafe(extSignal)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true }));
    }
    return executeGmXhrFetch(
      xhrFn,
      plan,
      secretPlan.headers,
      secretPlan.injectedNamesSet,
      initialBody,
      timeoutVal,
      extSignal,
      init,
      effectiveHttpsHosts
    );
  }

  function resolveNetPort(pluginId, target) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: _String(target || ''), reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedNet, pluginId);
    const cleanTarget = typeof target === 'string' ? _StringTrim(target) : '';
    if (!binding || !_ArrayIsArray(binding.localLoopback) || binding.localLoopback.length === 0) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: cleanTarget, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
    }
    if (binding.externalDynamic === true) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: cleanTarget, reason: 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN' }));
    }
    if (!cleanTarget) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: '', reason: 'ERR_PORT_TARGET_INVALID' }));
    }
    if (!arrayIncludesOwn(binding.localLoopback, cleanTarget)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: cleanTarget, reason: 'ERR_PORT_TARGET_NOT_DECLARED' }));
    }
    const resolvePortFn = getSafeMethod(remoteTransport, 'resolveNetPort');
    if (!resolvePortFn || !isRemoteTransportConnected()) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, target: cleanTarget, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' }));
    }
    return invokePromiseSafe(
      () => _ReflectApply(resolvePortFn, remoteTransport, [pluginId, cleanTarget]),
      (res) => makeBridgeFailure(res),
      () => makeBridgeFailure({ ok: false, target: cleanTarget, reason: 'ERR_PORT_RESOLVE_FAILED' })
    );
  }

  function listNetPorts(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, ports: [], reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    const binding = _MapGet(allowedNet, pluginId);
    if (!binding || !_ArrayIsArray(binding.localLoopback) || binding.localLoopback.length === 0) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, ports: [], reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }));
    }
    if (binding.externalDynamic === true) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, ports: [], reason: 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN' }));
    }
    const listPortsFn = getSafeMethod(remoteTransport, 'listNetPorts');
    if (!listPortsFn || !isRemoteTransportConnected()) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, ports: [], reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' }));
    }
    return invokePromiseSafe(
      () => _ReflectApply(listPortsFn, remoteTransport, [pluginId]),
      (res) => makeBridgeFailure(res),
      () => makeBridgeFailure({ ok: false, ports: [], reason: 'ERR_PORT_LIST_FAILED' })
    );
  }

  function pluginStorageKey(pluginId) {
    return `${storageNamespace}:plugin-storage:${pluginId}`;
  }

  function getStoragePersistenceMode() {
    if (storageKind === REMOTE_STORAGE_BACKENDS.GM_SYNC || storageKind === REMOTE_STORAGE_BACKENDS.GM_ASYNC) {
      return REMOTE_STORAGE_BACKENDS.GM_STORAGE;
    }
    if (storageKind === REMOTE_STORAGE_BACKENDS.CHROME_STORAGE_LOCAL) {
      return REMOTE_STORAGE_BACKENDS.EXTENSION_STORAGE;
    }
    if (storageKind === REMOTE_STORAGE_BACKENDS.LOCAL_STORAGE) {
      return REMOTE_STORAGE_BACKENDS.LOCAL_STORAGE_PERSISTENCE;
    }
    return REMOTE_STORAGE_BACKENDS.MEMORY;
  }

  function readPluginStorage(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    try {
      const raw = store.getItem(pluginStorageKey(pluginId));
      if (!raw) return makeResolvedPromise({ ok: true, data: {}, reason: null });
      const parsed = parseSafeJsonObject(raw);
      if (!parsed.ok || !parsed.data) {
        const reason =
          parsed.reason === CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY ? 'ERR_STORAGE_UNSAFE_PROTO_KEY' : 'ERR_STORAGE_INVALID_JSON';
        return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason }));
      }
      return makeResolvedPromise({ ok: true, data: parsed.data, reason: null });
    } catch (_err) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: 'ERR_STORAGE_READ_FAILED' }));
    }
  }

  function loadPersistedPluginStorage(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) return null;
    try {
      const raw = store.getItem(pluginStorageKey(pluginId));
      if (!raw) return null;
      const parsed = parseSafeJsonObject(raw);
      if (!parsed.ok || !parsed.data) return null;
      return shadowThenableOnResolvedValue(parsed.data);
    } catch (err) {
      recordErrorInternal(pluginId, `plugin_storage_load_failed: ${err && typeof err === 'object' ? (readPropExcludingObjectProto(err, 'message') || 'ERR_STORAGE_READ_FAILED') : _String(err)}`);
      return null;
    }
  }

  function needsAsyncStorageHydration() {
    return _Boolean(getSafeMethod(store, 'hydrateKey'));
  }

  function hydratePluginStorage(pluginId) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(null);
    }
    const hydrateFn = getSafeMethod(store, 'hydrateKey');
    if (hydrateFn) {
      return safeResolveAndThen(
        invokePromiseSafe(() => _ReflectApply(hydrateFn, store, [pluginStorageKey(pluginId)])),
        () => loadPersistedPluginStorage(pluginId),
        () => loadPersistedPluginStorage(pluginId)
      );
    }
    return makeResolvedPromise(loadPersistedPluginStorage(pluginId));
  }

  function writePluginStorage(pluginId, rawJson) {
    if (typeof pluginId !== 'string' || !_RegExpTest(PLUGIN_ID_RE, pluginId)) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID }));
    }
    if (typeof rawJson !== 'string' || utf8ByteLength(rawJson) > MAX_SETTINGS_BYTES) {
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: 'ERR_STORAGE_QUOTA_EXCEEDED' }));
    }
    const parsed = parseSafeJsonObject(rawJson);
    if (!parsed.ok || !parsed.data) {
      const reason =
        parsed.reason === CORE_ERROR_CODES.SETTINGS_UNSAFE_PROTO_KEY ? 'ERR_STORAGE_UNSAFE_PROTO_KEY' : 'ERR_STORAGE_INVALID_JSON';
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason }));
    }
    let serialized;
    try {
      serialized = _JsonStringify(toNullProtoJsonSafe(parsed.data));
    } catch (serErr) {
      const errMsg = serErr && typeof serErr.message === 'string' ? serErr.message : '';
      const reason = errMsg === 'ERR_JSON_MAX_DEPTH_EXCEEDED' ? 'ERR_JSON_MAX_DEPTH_EXCEEDED' : 'ERR_STORAGE_INVALID_JSON';
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason }));
    }
    try {
      const written = store.setItem(pluginStorageKey(pluginId), serialized);
      if (written === false) {
        const errFn = getSafeMethod(store, 'getLastError');
        const detail = errFn ? _ReflectApply(errFn, store, []) || 'ERR_STORAGE_WRITE_FAILED' : 'ERR_STORAGE_WRITE_FAILED';
        recordErrorInternal(pluginId, `plugin_storage_write_failed: ${detail}`);
        return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: 'ERR_STORAGE_WRITE_FAILED' }));
      }
      return makeResolvedPromise({ ok: true, data: parsed.data, reason: null });
    } catch (err) {
      recordErrorInternal(pluginId, `plugin_storage_write_failed: ${err && err.message ? err.message : _String(err)}`);
      return makeResolvedPromise(makeBridgeFailure({ ok: false, data: null, reason: 'ERR_STORAGE_WRITE_FAILED' }));
    }
  }

  const port = _ObjectFreeze({
    docGenId: _Number(docGenId) || 1,
    profileId: _String(profileId || HOST_SURFACES.REMOTE_WEB),
    setPortalClaim,
    saveSettings,
    reportError,
    ping,
    readConfigScope,
    writeConfigScope,
    refreshConfigScope,
    invokeConfigAction,
    listConfigBackups,
    restoreConfigBackup,
    writeClipboardText,
    openExternal,
    getRemoteBridgeStatus,
    netFetch,
    resolveNetPort,
    listNetPorts,
    secretsSet,
    secretsGet,
    secretsHas,
    secretsDelete,
    secretsList,
    readPluginStorage,
    writePluginStorage,
    getStoragePersistenceMode,
  });

  function dispose() {
    _SetClear(activePortalClaims);
    _MapClear(sessionSecrets);
    syncPortalAttribute();
  }

  return _ObjectFreeze({
    port,
    bindSettingsPlugin,
    bindNetPlugin,
    bindSecretsPlugin,
    hydrateSettings,
    hydratePluginStorage,
    loadPersistedPluginStorage,
    needsAsyncStorageHydration,
    loadPersistedSettings,
    hydrateUserAllowedHttpsHosts,
    listUserAllowedHttpsHosts,
    addUserAllowedHttpsHost,
    removeUserAllowedHttpsHost,
    getRemoteBridgeStatus,
    getPolicyStorageKind: () => policyResolved.kind,
    getErrors: () => copyArrayOwn(recordedErrors),
    getPortalClaims: () => listActivePortalClaims(),
    getStatus: () => {
      const boundSettingsPlugins = [];
      _MapForEach(allowedSettings, (_v, k) => {
        defineOwnDataProperty(boundSettingsPlugins, boundSettingsPlugins.length, k);
      });
      return {
        docGenId: port.docGenId,
        profileId: port.profileId,
        mode: isRemoteTransportConnected() ? BRIDGE_SYNC_MODES.REMOTE_SYNC : BRIDGE_SYNC_MODES.BROWSER_LOCAL,
        storageKind,
        remoteBridge: getRemoteBridgeStatus(),
        boundSettingsPlugins,
        portalClaimCount: _SetSize(activePortalClaims),
        errorCount: recordedErrors.length,
        ...(lastErrorCallbackFailure ? { lastErrorCallbackFailure } : {}),
      };
    },
    dispose,
  });
}

module.exports = {
  DEFAULT_MAX_SETTINGS_BYTES,
  redactSecrets: redactSensitiveText,
  parseSafeJsonObject,
  deterministicHexDigest,
  createRemoteHostBridge,
};
