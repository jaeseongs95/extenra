'use strict';
const { CONFIG_SNAPSHOT_STATUSES, CORE_ERROR_CODES } = require('../../core/domain-enums');

/**
 * Browser-side Authenticated Remote Host Bridge Transport (v3.1.0 — SOLID #0).
 *
 * - ZERO Node built-in imports, ZERO vendor literals, ZERO HTML sinks, ZERO eval.
 * - Connects Remote Web ONCE to the Desktop Native Host's Remote Bridge Server
 *   using a 1-line Pairing Code (`ag-bridge-v1:...`) or manual `{ baseUrl, token }`.
 * - Persists credentials strictly in browser-local StoragePort (GM_* or localStorage),
 *   NEVER embedded in Remote Web bundles.
 * - Transparently serves `readSettings`, `saveSettings`, `readConfigScope`,
 *   `writeConfigScope`, and `netFetch` (including trusted `localLoopback` via Host)
 *   for ALL plugins through one unified framework transport.
 */

const { _Promise, hardenReturnedPromise, shadowThenableOnResolvedValue } = require('../../runtime/renderer/promise-safe');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { validateRawUrlSyntax } = require('../../core/net-policy');

const _FunctionCall = Function.prototype.call;
const _bindFn = _FunctionCall.bind(Function.prototype.bind);
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ArrayIsArray = Array.isArray;
const _JsonParse = JSON.parse;
const _JsonStringify = JSON.stringify;
const _Map = Map;
const _MapHas = _FunctionCall.bind(Map.prototype.has);
const _MapGet = _FunctionCall.bind(Map.prototype.get);
const _MapSet = _FunctionCall.bind(Map.prototype.set);
const _MapDelete = _FunctionCall.bind(Map.prototype.delete);
const _Set = Set;
const _SetHas = _FunctionCall.bind(Set.prototype.has);
const _SetAdd = _FunctionCall.bind(Set.prototype.add);
const _SetDelete = _FunctionCall.bind(Set.prototype.delete);
const _SetForEach = _FunctionCall.bind(Set.prototype.forEach);
const _String = String;
const _StringTrim = _FunctionCall.bind(String.prototype.trim);
const _StringToLowerCase = _FunctionCall.bind(String.prototype.toLowerCase);
const _StringSlice = _FunctionCall.bind(String.prototype.slice);
const _StringIndexOf = _FunctionCall.bind(String.prototype.indexOf);
const _StringStartsWith = _FunctionCall.bind(String.prototype.startsWith);
const _StringEndsWith = _FunctionCall.bind(String.prototype.endsWith);
const _StringRepeat = _FunctionCall.bind(String.prototype.repeat);
const _StringFromCharCode = String.fromCharCode;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _RegExpExec = _FunctionCall.bind(RegExp.prototype.exec);
const _RegExpTest = (re, str) => _RegExpExec(re, str) !== null;
const _Uint8Array = Uint8Array;
const _TextDecoder = TextDecoder;
const _textDecoderDecode = _FunctionCall.bind(_TextDecoder.prototype.decode);
const _URL = typeof URL === 'function' ? URL : null;
const _getUrlGetter = (prop) => {
  const desc = _URL && _URL.prototype ? Object.getOwnPropertyDescriptor(_URL.prototype, prop) : null;
  if (desc && typeof desc.get === 'function') return _FunctionCall.bind(desc.get);
  return (u) => (u ? u[prop] : '');
};
const _getUrlHref = _getUrlGetter('href');
const _getUrlProtocol = _getUrlGetter('protocol');
const _getUrlHostname = _getUrlGetter('hostname');
const _getUrlUsername = _getUrlGetter('username');
const _getUrlPassword = _getUrlGetter('password');
const _getUrlSearch = _getUrlGetter('search');
const _getUrlHash = _getUrlGetter('hash');
const _capturedGlobalFetch =
  typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function'
    ? _bindFn(globalThis.fetch, globalThis)
    : null;
const _Date = Date;
const _dateToIso = _FunctionCall.bind(Date.prototype.toISOString);
const _TypeError = TypeError;

const MAX_JSON_SAFE_DEPTH = 64;
const MAX_JSON_SAFE_NODES = 16384;
const MAX_JSON_SAFE_ARRAY_LENGTH = 4096;

function defineOwnDataProp(target, key, value, enumerable = true) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = enumerable;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

/**
 * Copies own elements of an array into a fresh array while failing closed on oversized or sparse arrays.
 *
 * @param {unknown} src
 * @param {number} [maxLength=MAX_JSON_SAFE_ARRAY_LENGTH]
 * @returns {unknown[]}
 */
function copyArrayOwn(src, maxLength = MAX_JSON_SAFE_ARRAY_LENGTH) {
  const out = [];
  if (!_ArrayIsArray(src)) return out;
  if (src.length > maxLength) {
    throw new _TypeError('ERR_JSON_ARRAY_TOO_LARGE');
  }
  for (let i = 0; i < src.length; i += 1) {
    if (_ObjectHasOwn(src, i)) {
      defineOwnDataProp(out, out.length, src[i]);
    }
  }
  return out;
}

/**
 * Recursively clones a JSON-compatible payload into null-prototype objects with strict depth,
 * visited-node (anti-DAG), and array-length budgets.
 *
 * @param {unknown} value
 * @param {number} [depth=0]
 * @param {{ nodes: number } | null} [budget=null]
 * @returns {unknown}
 */
function toNullProtoJsonSafe(value, depth = 0, budget = null) {
  const activeBudget = budget || { nodes: 0 };
  activeBudget.nodes += 1;
  if (activeBudget.nodes > MAX_JSON_SAFE_NODES) {
    throw new _TypeError('ERR_JSON_MAX_NODES_EXCEEDED');
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (depth > MAX_JSON_SAFE_DEPTH) {
    throw new _TypeError('ERR_JSON_MAX_DEPTH_EXCEEDED');
  }
  if (_ArrayIsArray(value)) {
    if (value.length > MAX_JSON_SAFE_ARRAY_LENGTH || value.length > MAX_JSON_SAFE_NODES - activeBudget.nodes + 1) {
      throw new _TypeError('ERR_JSON_ARRAY_TOO_LARGE');
    }
    const arr = [];
    for (let i = 0; i < value.length; i += 1) {
      if (_ObjectHasOwn(value, i)) {
        defineOwnDataProp(arr, arr.length, toNullProtoJsonSafe(value[i], depth + 1, activeBudget));
      }
    }
    // Shadow Array.prototype.toJSON without exposing an enumerable property.
    defineOwnDataProp(arr, 'toJSON', undefined, false);
    return arr;
  }
  const copy = _ObjectCreate(null);
  const keys = _ObjectKeys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
    const v = _ObjectHasOwn(value, k) ? value[k] : undefined;
    if (v !== undefined) {
      defineOwnDataProp(copy, k, toNullProtoJsonSafe(v, depth + 1, activeBudget));
    }
  }
  return copy;
}

function sanitizeTransportReason(rawReason, status) {
  if (typeof rawReason === 'string' && isStrictDiagnosticCode(rawReason)) {
    return rawReason;
  }
  const code = _Number(status) || 0;
  return code >= 100 && code <= 599 ? `ERR_REMOTE_BRIDGE_HTTP_${code}` : 'ERR_REMOTE_REQUEST_FAILED';
}

function attachTransportDiagnostic(obj, httpStatus = null) {
  if (!obj || typeof obj !== 'object') return obj;
  const isFailure = _ObjectHasOwn(obj, 'ok') && obj.ok === false;
  const ownRefreshed = _ObjectHasOwn(obj, 'hostRefreshed') ? obj.hostRefreshed : undefined;
  const ownRefreshReason = _ObjectHasOwn(obj, 'hostRefreshReason') ? obj.hostRefreshReason : null;
  const ownRefreshDiag = _ObjectHasOwn(obj, 'hostRefreshDiagnostic') ? obj.hostRefreshDiagnostic : null;
  const needsRefreshDiag = ownRefreshed === false && Boolean(ownRefreshReason || ownRefreshDiag);
  if (!isFailure && !needsRefreshDiag) {
    return shadowThenableOnResolvedValue(obj);
  }
  const out = {};
  const keys = _ObjectKeys(obj);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    defineOwnDataProp(out, k, obj[k]);
  }
  if (isFailure) {
    const ownDiag = _ObjectHasOwn(obj, 'diagnostic') ? obj.diagnostic : null;
    const ownReason = _ObjectHasOwn(obj, 'reason') ? obj.reason : null;
    const fallbackCode = ownReason || ownRefreshReason || 'ERR_REMOTE_REQUEST_FAILED';
    const diag =
      ownDiag && typeof ownDiag === 'object'
        ? normalizeHostDiagnostic(ownDiag, { fallbackCode, httpStatus })
        : normalizeHostDiagnostic({ code: fallbackCode, httpStatus });
    defineOwnDataProp(out, 'diagnostic', diag);
  }
  if (needsRefreshDiag) {
    const refreshFallback = ownRefreshReason || 'ERR_REMOTE_CONFIG_REFRESH_FAILED';
    const refreshDiag =
      ownRefreshDiag && typeof ownRefreshDiag === 'object'
        ? normalizeHostDiagnostic(ownRefreshDiag, { fallbackCode: refreshFallback, httpStatus })
        : normalizeHostDiagnostic({ code: refreshFallback, httpStatus });
    defineOwnDataProp(out, 'hostRefreshDiagnostic', refreshDiag);
  }
  return shadowThenableOnResolvedValue(out);
}

const PAIRING_CODE_PREFIX = 'ag-bridge-v1:';
const DANGEROUS_KEYS = new _Set();
_SetAdd(DANGEROUS_KEYS, '__proto__');
_SetAdd(DANGEROUS_KEYS, 'constructor');
_SetAdd(DANGEROUS_KEYS, 'prototype');
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function pushOwnSlot(arr, value) {
  defineOwnDataProp(arr, arr.length, value);
}

/**
 * Iteratively checks whether an object graph contains dangerous prototype keys or exceeds
 * safe node/array traversal bounds (failing closed by returning `true` on budget overflow).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasDangerousProtoKey(value) {
  if (!value || typeof value !== 'object') return false;
  const stack = [];
  pushOwnSlot(stack, value);
  let sp = 1;
  let visitedNodes = 0;
  const seen = new _Set();
  while (sp > 0) {
    sp -= 1;
    const cur = _ObjectHasOwn(stack, sp) ? stack[sp] : null;
    if (!cur || typeof cur !== 'object' || _SetHas(seen, cur)) continue;
    visitedNodes += 1;
    if (visitedNodes > MAX_JSON_SAFE_NODES) return true;
    _SetAdd(seen, cur);
    if (_ArrayIsArray(cur)) {
      if (cur.length > MAX_JSON_SAFE_ARRAY_LENGTH) return true;
      for (let i = 0; i < cur.length; i += 1) {
        if (!_ObjectHasOwn(cur, i)) continue;
        const item = cur[i];
        if (item && typeof item === 'object') {
          const desc = _ObjectCreate(null);
          desc.value = item;
          desc.enumerable = true;
          desc.writable = true;
          desc.configurable = true;
          _ObjectDefineProperty(stack, sp, desc);
          sp += 1;
        }
      }
    } else {
      const keys = _ObjectKeys(cur);
      for (let i = 0; i < keys.length; i += 1) {
        const key = keys[i];
        if (_SetHas(DANGEROUS_KEYS, key)) return true;
        const v = _ObjectHasOwn(cur, key) ? cur[key] : undefined;
        if (v && typeof v === 'object') {
          const desc = _ObjectCreate(null);
          desc.value = v;
          desc.enumerable = true;
          desc.writable = true;
          desc.configurable = true;
          _ObjectDefineProperty(stack, sp, desc);
          sp += 1;
        }
      }
    }
  }
  return false;
}

function parseSafeJsonObject(raw) {
  if (typeof raw !== 'string') return null;
  try {
    const parsed = _JsonParse(raw);
    if (!parsed || typeof parsed !== 'object' || _ArrayIsArray(parsed)) return null;
    if (hasDangerousProtoKey(parsed)) return null;
    return parsed;
  } catch (_err) {
    return null;
  }
}

function decodeBase64UrlToUtf8(input) {
  if (typeof input !== 'string' || !input) return null;
  let normalized = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '-') normalized += '+';
    else if (ch === '_') normalized += '/';
    else normalized += ch;
  }
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + _StringRepeat('=', padLen);

  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < padded.length; i += 1) {
    const ch = padded[i];
    if (ch === '=') break;
    const val = _StringIndexOf(BASE64_ALPHABET, ch);
    if (val === -1) return null;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      defineOwnDataProp(bytes, bytes.length, (buffer >>> bits) & 0xff);
    }
  }
  const u8 = new _Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    u8[i] = bytes[i];
  }
  return _textDecoderDecode(new _TextDecoder('utf-8'), u8);
}

/**
 * Normalizes bridge base url.
 *
 * @param {string} rawUrl
 * @returns {Record<string, unknown>}
 */
function normalizeBridgeBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !_StringTrim(rawUrl)) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  const trimmed = _StringTrim(rawUrl);
  if (!validateRawUrlSyntax(trimmed).ok) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  let parsed;
  try {
    parsed = _URL ? new _URL(trimmed) : new URL(trimmed);
  } catch (_err) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  if (_getUrlUsername(parsed) || _getUrlPassword(parsed) || _getUrlSearch(parsed) || _getUrlHash(parsed)) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  const protocol = _getUrlProtocol(parsed);
  if (protocol === 'http:') {
    const h = _StringToLowerCase(_String(_getUrlHostname(parsed) || ''));
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED' };
    }
  } else if (protocol !== 'https:') {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED' };
  }
  let baseUrl = _getUrlHref(parsed);
  while (_StringEndsWith(baseUrl, '/')) {
    baseUrl = _StringSlice(baseUrl, 0, -1);
  }
  return { ok: true, baseUrl };
}

/**
 * Parses pairing code.
 *
 * @param {string} rawCode
 * @returns {Record<string, unknown>}
 */
function parsePairingCode(rawCode) {
  if (typeof rawCode !== 'string') {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const trimmed = _StringTrim(rawCode);
  if (!_StringStartsWith(trimmed, PAIRING_CODE_PREFIX)) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const encoded = _StringSlice(trimmed, PAIRING_CODE_PREFIX.length);
  if (!encoded || encoded.length > 4096) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const decoded = decodeBase64UrlToUtf8(encoded);
  const parsed = parseSafeJsonObject(decoded);
  if (!parsed || !_ObjectHasOwn(parsed, 'v') || parsed.v !== 1) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const urlCheck = normalizeBridgeBaseUrl(_ObjectHasOwn(parsed, 'url') ? parsed.url : '');
  if (!urlCheck.ok) {
    return { ok: false, reason: urlCheck.reason };
  }
  const rawTok = _ObjectHasOwn(parsed, 'token') && typeof parsed.token === 'string' ? _StringTrim(parsed.token) : '';
  if (rawTok.length < 32 || rawTok.length > 256 || _RegExpTest(/\s/, rawTok)) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE_TOKEN' };
  }
  return { ok: true, baseUrl: urlCheck.baseUrl, token: rawTok };
}

/**
 * Creates and returns a configured memory storage fallback instance.
 *
 * @returns {Record<string, unknown>}
 */
function createMemoryStorageFallback() {
  const map = new _Map();
  return {
    getItem(k) {
      const key = _String(k);
      return _MapHas(map, key) ? _MapGet(map, key) : null;
    },
    setItem(k, v) {
      _MapSet(map, _String(k), _String(v));
    },
    removeItem(k) {
      _MapDelete(map, _String(k));
    },
  };
}

/**
 * Creates and returns a configured chrome local storage adapter instance.
 *
 * @param {unknown} storageArea
 * @returns {Record<string, unknown>}
 */
function createChromeLocalStorageAdapter(storageArea) {
  const cache = new _Map();
  return {
    async hydrateKey(k) {
      const key = _String(k);
      try {
        const res = await new _Promise((resolve) => {
          try {
            const keyArr = [];
            defineOwnDataProp(keyArr, 0, key);
            const ret = storageArea.get(keyArr, (items) => resolve(shadowThenableOnResolvedValue(items || {})));
            if (ret && typeof ret.then === 'function') {
              ret.then(
                (items) => resolve(shadowThenableOnResolvedValue(items || {})),
                () => resolve(shadowThenableOnResolvedValue({}))
              );
            }
          } catch (_err) {
            resolve(shadowThenableOnResolvedValue({}));
          }
        });
        const val = res && _ObjectHasOwn(res, key) ? res[key] : null;
        if (val === undefined || val === null) {
          _MapDelete(cache, key);
          return null;
        }
        const s = _String(val);
        _MapSet(cache, key, s);
        return s;
      } catch (_e) {
        return null;
      }
    },
    getItem(k) {
      const key = _String(k);
      return _MapHas(cache, key) ? _MapGet(cache, key) : null;
    },
    setItem(k, v) {
      const key = _String(k);
      const val = _String(v);
      _MapSet(cache, key, val);
      try {
        const payload = _ObjectCreate(null);
        defineOwnDataProp(payload, key, val);
        const r = storageArea.set(payload);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {}
    },
    removeItem(k) {
      const key = _String(k);
      _MapDelete(cache, key);
      try {
        const keyArr = [];
        defineOwnDataProp(keyArr, 0, key);
        const r = storageArea.remove(keyArr);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {}
    },
  };
}

/**
 * Detects a genuine own-property extension `chrome.storage.local` or `browser.storage.local` area
 * without consulting `Object.prototype` properties.
 *
 * @param {Record<string, unknown> | null | undefined} win
 * @returns {{ get: Function, set: Function, remove: Function } | null}
 */
function detectChromeLocalStorage(win) {
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const candidates = [
    getOwnObj(getOwnObj(getOwnObj(win, 'chrome'), 'storage'), 'local'),
    getOwnObj(getOwnObj(getOwnObj(win, 'browser'), 'storage'), 'local'),
    getOwnObj(getOwnObj(getOwnObj(g, 'chrome'), 'storage'), 'local'),
    getOwnObj(getOwnObj(getOwnObj(g, 'browser'), 'storage'), 'local'),
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const area = candidates[i];
    if (area && getOwnFn(area, 'get') && getOwnFn(area, 'set') && getOwnFn(area, 'remove')) {
      return area;
    }
  }
  return null;
}

/**
 * Returns an own function property from an object, ignoring prototype-chain properties.
 *
 * @param {unknown} obj
 * @param {string} key
 * @returns {Function | null}
 */
function getOwnFn(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return null;
  try {
    return _ObjectHasOwn(obj, key) && typeof obj[key] === 'function' ? obj[key] : null;
  } catch (_err) {
    return null;
  }
}

/**
 * Returns an own object property from an object, ignoring prototype-chain properties.
 *
 * @param {unknown} obj
 * @param {string} key
 * @returns {Record<string, unknown> | null}
 */
function getOwnObj(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return null;
  try {
    return _ObjectHasOwn(obj, key) && obj[key] && typeof obj[key] === 'object' ? obj[key] : null;
  } catch (_err) {
    return null;
  }
}

function detectSyncGmApi(win, capturedGm = null) {
  const getFn =
    getOwnFn(capturedGm, 'GM_getValue') ||
    getOwnFn(win, 'GM_getValue') ||
    (typeof globalThis !== 'undefined' ? getOwnFn(globalThis, 'GM_getValue') : null) ||
    (typeof GM_getValue === 'function' ? GM_getValue : null);
  const setFn =
    getOwnFn(capturedGm, 'GM_setValue') ||
    getOwnFn(win, 'GM_setValue') ||
    (typeof globalThis !== 'undefined' ? getOwnFn(globalThis, 'GM_setValue') : null) ||
    (typeof GM_setValue === 'function' ? GM_setValue : null);
  const delFn =
    getOwnFn(capturedGm, 'GM_deleteValue') ||
    getOwnFn(win, 'GM_deleteValue') ||
    (typeof globalThis !== 'undefined' ? getOwnFn(globalThis, 'GM_deleteValue') : null) ||
    (typeof GM_deleteValue === 'function' ? GM_deleteValue : null);
  if (typeof getFn === 'function' && typeof setFn === 'function') {
    return { getFn, setFn, delFn };
  }
  return null;
}

function detectAsyncGmApi(win, capturedGm = null) {
  const gmObj =
    getOwnObj(capturedGm, 'GM') ||
    getOwnObj(win, 'GM') ||
    (typeof globalThis !== 'undefined' ? getOwnObj(globalThis, 'GM') : null) ||
    (typeof GM !== 'undefined' && GM && typeof GM === 'object' ? GM : null);
  if (gmObj && getOwnFn(gmObj, 'getValue') && getOwnFn(gmObj, 'setValue')) {
    return gmObj;
  }
  return null;
}

function createGmSyncStorageAdapter({ getFn, setFn, delFn }) {
  return {
    getItem(k) {
      const val = getFn(_String(k), null);
      if (val === undefined || val === null) return null;
      return typeof val === 'string' ? val : _String(val);
    },
    setItem(k, v) {
      setFn(_String(k), _String(v));
    },
    removeItem(k) {
      if (typeof delFn === 'function') delFn(_String(k));
      else setFn(_String(k), null);
    },
  };
}

function createGmAsyncStorageAdapter(gmObj) {
  const cache = new _Map();
  return {
    async hydrateKey(k) {
      const key = _String(k);
      try {
        const val = await gmObj.getValue(key, null);
        if (val === undefined || val === null) {
          _MapDelete(cache, key);
          return null;
        }
        const strVal = typeof val === 'string' ? val : _String(val);
        _MapSet(cache, key, strVal);
        return strVal;
      } catch (_e) {
        return null;
      }
    },
    getItem(k) {
      const key = _String(k);
      return _MapHas(cache, key) ? _MapGet(cache, key) : null;
    },
    setItem(k, v) {
      const key = _String(k);
      const val = _String(v);
      _MapSet(cache, key, val);
      try {
        const r = gmObj.setValue(key, val);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {
        // Keep in-memory cache coherent if async write rejects.
      }
    },
    removeItem(k) {
      const key = _String(k);
      _MapDelete(cache, key);
      try {
        const r = typeof gmObj.deleteValue === 'function' ? gmObj.deleteValue(key) : gmObj.setValue(key, null);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {
        // Best-effort async delete.
      }
    },
  };
}

/**
 * Resolves browser storage.
 *
 * @param {unknown} storage
 * @param {Record<string, unknown>} win
 * @param {{ allowLocalStorage?: boolean, capturedGm?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function resolveBrowserStorage(storage, win, { allowLocalStorage = true, capturedGm = null } = {}) {
  if (storage && typeof storage.getItem === 'function' && typeof storage.setItem === 'function') {
    return { store: storage, kind: 'injected' };
  }
  try {
    const syncGm = detectSyncGmApi(win, capturedGm);
    if (syncGm) {
      return { store: createGmSyncStorageAdapter(syncGm), kind: 'gm-sync' };
    }
  } catch (_err) {
    // Fall through if GM_* probe fails.
  }
  try {
    const asyncGm = detectAsyncGmApi(win, capturedGm);
    if (asyncGm) {
      return { store: createGmAsyncStorageAdapter(asyncGm), kind: 'gm-async' };
    }
  } catch (_err) {
    // Fall through if GM.* probe fails.
  }
  try {
    const chromeArea = detectChromeLocalStorage(win);
    if (chromeArea) {
      return { store: createChromeLocalStorageAdapter(chromeArea), kind: 'chrome-storage-local' };
    }
  } catch (_err) {
    // Fall through if chrome.storage.local probe fails.
  }
  if (allowLocalStorage) {
    try {
      if (win && win.localStorage && typeof win.localStorage.getItem === 'function') {
        return { store: win.localStorage, kind: 'localStorage' };
      }
    } catch (_err) {
      // Storage access may be restricted by browser privacy settings; fall back explicitly.
    }
  }
  return { store: createMemoryStorageFallback(), kind: 'memory-ephemeral' };
}

function resolveTransportStorage(storage, win, capturedGm = null) {
  // Never persist Bearer tokens into page-shared window.localStorage.
  // Fail closed to ephemeral in-memory storage when neither GM_* nor chrome.storage.local is available.
  return resolveBrowserStorage(storage, win, { allowLocalStorage: false, capturedGm }).store;
}

/**
 * Creates and returns a configured remote host transport instance.
 *
 * @param {Record<string, unknown>} rawOpts
 * @returns {Record<string, unknown>}
 */
function createRemoteHostTransport(rawOpts) {
  const optsObj = rawOpts && typeof rawOpts === 'object' ? rawOpts : null;
  const win = optsObj && _ObjectHasOwn(optsObj, 'win') ? optsObj.win : null;
  const storage = optsObj && _ObjectHasOwn(optsObj, 'storage') ? optsObj.storage : null;
  const storageNamespace =
    optsObj && _ObjectHasOwn(optsObj, 'storageNamespace') && typeof optsObj.storageNamespace === 'string'
      ? optsObj.storageNamespace
      : 'remote-addon-host:v2';
  const fetchFn = optsObj && _ObjectHasOwn(optsObj, 'fetchFn') ? optsObj.fetchFn : null;
  const gmXhrFn = optsObj && _ObjectHasOwn(optsObj, 'gmXhrFn') ? optsObj.gmXhrFn : null;
  const capturedGm = optsObj && _ObjectHasOwn(optsObj, 'capturedGm') ? optsObj.capturedGm : null;
  const timeoutMs =
    optsObj && _ObjectHasOwn(optsObj, 'timeoutMs') && _NumberIsFinite(_Number(optsObj.timeoutMs))
      ? _Number(optsObj.timeoutMs)
      : 15000;

  const store = resolveTransportStorage(storage, win, capturedGm);
  const storageKey = `${storageNamespace}:__host__:remote-bridge-config`;
  const listeners = new _Set();
  const capturedWinFetch =
    win && win !== globalThis && getOwnFn(win, 'fetch') ? _bindFn(win.fetch, win) : null;
  const globalFetchPresentAtInit = typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function';
  const capturedFallbackFetch = globalFetchPresentAtInit
    ? _capturedGlobalFetch || _bindFn(globalThis.fetch, globalThis)
    : null;
  const capturedGmXhrAtInit =
    (typeof gmXhrFn === 'function' ? gmXhrFn : null) ||
    getOwnFn(capturedGm, 'GM_xmlhttpRequest') ||
    getOwnFn(getOwnObj(capturedGm, 'GM'), 'xmlHttpRequest') ||
    getOwnFn(win, 'GM_xmlhttpRequest') ||
    (typeof globalThis !== 'undefined' ? getOwnFn(globalThis, 'GM_xmlhttpRequest') : null) ||
    getOwnFn(getOwnObj(win, 'GM'), 'xmlHttpRequest') ||
    null;
  const capturedAbortController = typeof AbortController === 'function' ? AbortController : null;

  let baseUrl = '';
  let token = '';
  let connected = false;
  let hostVersion = null;
  let buildSha8 = null;
  let activePlugins = [];
  let lastCheckedAt = null;
  let lastError = null;

  function loadStoredConfig() {
    try {
      const raw = store.getItem(storageKey);
      if (!raw) return false;
      const parsed = parseSafeJsonObject(raw);
      if (!parsed) return false;
      const urlCheck = normalizeBridgeBaseUrl(_ObjectHasOwn(parsed, 'baseUrl') ? parsed.baseUrl : '');
      const tok = _ObjectHasOwn(parsed, 'token') && typeof parsed.token === 'string' ? _StringTrim(parsed.token) : '';
      if (!urlCheck.ok || tok.length < 32 || tok.length > 256) return false;
      baseUrl = urlCheck.baseUrl;
      token = tok;
      return true;
    } catch (_err) {
      return false;
    }
  }

  function persistConfig(nextBaseUrl, nextToken) {
    try {
      const record = _ObjectCreate(null);
      defineOwnDataProp(record, 'v', 1);
      defineOwnDataProp(record, 'baseUrl', nextBaseUrl);
      defineOwnDataProp(record, 'token', nextToken);
      store.setItem(storageKey, _JsonStringify(record));
      return true;
    } catch (_err) {
      return false;
    }
  }

  function clearStoredConfig() {
    try {
      if (typeof store.removeItem === 'function') {
        store.removeItem(storageKey);
      } else {
        store.setItem(storageKey, '');
      }
    } catch (_err) {}
  }

  function getStatus() {
    const snap = {
      configured: !!(baseUrl && token),
      connected: !!connected,
      baseUrl: baseUrl || null,
      hostVersion,
      buildSha8,
      activePlugins: copyArrayOwn(activePlugins),
      lastCheckedAt,
      lastError,
    };
    shadowThenableOnResolvedValue(snap);
    return _ObjectFreeze(snap);
  }

  function notifyListeners() {
    const snap = getStatus();
    const list = [];
    _SetForEach(listeners, (fn) => {
      defineOwnDataProp(list, list.length, fn);
    });
    for (let i = 0; i < list.length; i += 1) {
      try {
        list[i](snap);
      } catch (_err) {}
    }
  }

  function detectGmXhr() {
    return capturedGmXhrAtInit;
  }

  function detectFetch() {
    if (typeof fetchFn === 'function') return fetchFn;
    if (capturedWinFetch) return capturedWinFetch;
    if (capturedFallbackFetch) return capturedFallbackFetch;
    return null;
  }

  async function requestJson(method, routePath, bodyObj, overrideCreds = null, extraOpts = {}) {
    const activeBase = overrideCreds ? overrideCreds.baseUrl : baseUrl;
    const activeToken = overrideCreds ? overrideCreds.token : token;
    if (!activeBase || !activeToken) {
      return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED', data: null });
    }
    const extSignal = extraOpts && _ObjectHasOwn(extraOpts, 'signal') && extraOpts.signal && typeof extraOpts.signal === 'object'
      ? extraOpts.signal
      : null;
    if (extSignal && extSignal.aborted) {
      return attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null });
    }
    const targetUrl = `${activeBase}${routePath}`;
    const headers = _ObjectCreate(null);
    defineOwnDataProp(headers, 'Authorization', `Bearer ${activeToken}`);
    let serializedBody = undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      defineOwnDataProp(headers, 'Content-Type', 'application/json');
      try {
        serializedBody = _JsonStringify(toNullProtoJsonSafe(bodyObj || {}));
      } catch (serErr) {
        const reason =
          serErr && typeof serErr.message === 'string' && isStrictDiagnosticCode(serErr.message)
            ? serErr.message
            : 'ERR_REMOTE_REQUEST_FAILED';
        return attachTransportDiagnostic({ ok: false, status: 0, reason, data: null });
      }
    }

    const activeFetch = detectFetch();
    const activeGmXhr = detectGmXhr();

    // Prefer injected fetchFn when explicitly provided (unit tests), else prefer GM_xmlhttpRequest when available, else standard CORS fetch
    if (typeof fetchFn === 'function' || (!activeGmXhr && activeFetch)) {
      if (!activeFetch) {
        return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null });
      }
      let controller = null;
      try {
        if (capturedAbortController) controller = new capturedAbortController();
      } catch (_acErr) {
        controller = null;
      }
      let extAborted = !!(extSignal && extSignal.aborted);
      const onExtAbort = () => {
        extAborted = true;
        if (controller) {
          try {
            controller.abort();
          } catch (_e) {}
        }
      };
      if (extSignal && typeof extSignal.addEventListener === 'function') {
        extSignal.addEventListener('abort', onExtAbort, { once: true });
      }
      const timer = controller
        ? setTimeout(() => {
            try {
              controller.abort();
            } catch (_e) {}
          }, timeoutMs)
        : null;
      try {
        const fetchInit = _ObjectCreate(null);
        defineOwnDataProp(fetchInit, 'method', method);
        defineOwnDataProp(fetchInit, 'headers', headers);
        defineOwnDataProp(fetchInit, 'body', serializedBody);
        defineOwnDataProp(fetchInit, 'mode', 'cors');
        defineOwnDataProp(fetchInit, 'credentials', 'omit');
        if (controller) {
          defineOwnDataProp(fetchInit, 'signal', controller.signal);
        }
        const resp = await activeFetch(targetUrl, fetchInit);
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        const parsed = parseSafeJsonObject(text);
        if (!resp.ok) {
          const status = _Number(resp.status) || 0;
          const safeReason = sanitizeTransportReason(
            parsed && _ObjectHasOwn(parsed, 'reason') ? parsed.reason : null,
            status
          );
          return attachTransportDiagnostic(
            {
              ok: false,
              status,
              reason: safeReason,
              data: parsed,
            },
            status >= 100 && status <= 599 ? status : null
          );
        }
        return shadowThenableOnResolvedValue({ ok: true, status: _Number(resp.status) || 200, reason: null, data: parsed || {} });
      } catch (err) {
        if (extAborted || (extSignal && extSignal.aborted)) {
          return attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null });
        }
        return attachTransportDiagnostic({
          ok: false,
          status: 0,
          reason: err && err.name === 'AbortError' ? 'ERR_REMOTE_BRIDGE_TIMEOUT' : 'ERR_REMOTE_BRIDGE_UNREACHABLE',
          data: null,
        });
      } finally {
        if (timer) clearTimeout(timer);
        if (extSignal && typeof extSignal.removeEventListener === 'function') {
          try {
            extSignal.removeEventListener('abort', onExtAbort);
          } catch (_e) {}
        }
      }
    }

    if (activeGmXhr) {
      return hardenReturnedPromise(new _Promise((resolve) => {
        let settled = false;
        let xhrHandle = null;
        let onExtAbort = null;
        const finish = (out) => {
          if (settled) return;
          settled = true;
          if (extSignal && onExtAbort && typeof extSignal.removeEventListener === 'function') {
            try {
              extSignal.removeEventListener('abort', onExtAbort);
            } catch (_e) {}
          }
          resolve(shadowThenableOnResolvedValue(out));
        };
        if (extSignal && typeof extSignal.addEventListener === 'function') {
          onExtAbort = () => {
            if (xhrHandle && typeof xhrHandle.abort === 'function') {
              try {
                xhrHandle.abort();
              } catch (_e) {}
            }
            finish(attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null }));
          };
          extSignal.addEventListener('abort', onExtAbort, { once: true });
        }
        try {
          const gmOpts = _ObjectCreate(null);
          defineOwnDataProp(gmOpts, 'method', method);
          defineOwnDataProp(gmOpts, 'url', targetUrl);
          defineOwnDataProp(gmOpts, 'headers', headers);
          defineOwnDataProp(gmOpts, 'data', serializedBody);
          defineOwnDataProp(gmOpts, 'anonymous', true);
          defineOwnDataProp(gmOpts, 'timeout', timeoutMs);
          defineOwnDataProp(gmOpts, 'onload', (resp) => {
            const status = _Number(resp && resp.status) || 0;
            const parsed = parseSafeJsonObject(_String((resp && resp.responseText) || ''));
            if (status < 200 || status >= 300) {
              const safeReason = sanitizeTransportReason(parsed && _ObjectHasOwn(parsed, 'reason') ? parsed.reason : null, status);
              finish(
                attachTransportDiagnostic(
                  {
                    ok: false,
                    status,
                    reason: safeReason,
                    data: parsed,
                  },
                  status >= 100 && status <= 599 ? status : null
                )
              );
              return;
            }
            finish({ ok: true, status, reason: null, data: parsed || {} });
          });
          defineOwnDataProp(gmOpts, 'onerror', () => {
            finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_UNREACHABLE', data: null }));
          });
          defineOwnDataProp(gmOpts, 'ontimeout', () => {
            finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_TIMEOUT', data: null }));
          });
          xhrHandle = activeGmXhr(gmOpts);
        } catch (_err) {
          finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_UNREACHABLE', data: null }));
        }
      }));
    }

    return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null });
  }

  async function ping(overrideCreds = null) {
    const res = await requestJson('GET', '/v1/ping', null, overrideCreds);
    const nowIso = _dateToIso(new _Date());
    if (!overrideCreds) {
      lastCheckedAt = nowIso;
    }
    if (res.ok && res.data && _ObjectHasOwn(res.data, 'ok') && res.data.ok === true) {
      if (!overrideCreds) {
        connected = true;
        hostVersion = _ObjectHasOwn(res.data, 'hostVersion') && typeof res.data.hostVersion === 'string' ? res.data.hostVersion : null;
        buildSha8 = _ObjectHasOwn(res.data, 'buildSha8') && typeof res.data.buildSha8 === 'string' ? res.data.buildSha8 : null;
        activePlugins = _ObjectHasOwn(res.data, 'activePlugins') && _ArrayIsArray(res.data.activePlugins) ? copyArrayOwn(res.data.activePlugins) : [];
        lastError = null;
        notifyListeners();
      }
      return shadowThenableOnResolvedValue({ ok: true, reason: null, data: res.data });
    }
    const reason = res.reason || 'ERR_REMOTE_BRIDGE_PING_FAILED';
    if (!overrideCreds) {
      connected = false;
      lastError = reason;
      notifyListeners();
    }
    return attachTransportDiagnostic({ ok: false, reason, data: null, diagnostic: res.diagnostic });
  }

  async function hydrate() {
    if (store && typeof store.hydrateKey === 'function') {
      try {
        await store.hydrateKey(storageKey);
      } catch (_err) {}
    }
    loadStoredConfig();
    return getStatus();
  }

  async function connect({ baseUrl: rawUrl, token: rawToken } = {}) {
    const urlCheck = normalizeBridgeBaseUrl(rawUrl);
    if (!urlCheck.ok) {
      lastError = urlCheck.reason;
      notifyListeners();
      return attachTransportDiagnostic({ ok: false, reason: urlCheck.reason, status: getStatus() });
    }
    const cleanToken = typeof rawToken === 'string' ? _StringTrim(rawToken) : '';
    if (cleanToken.length < 32 || cleanToken.length > 256 || _RegExpTest(/\s/, cleanToken)) {
      lastError = 'ERR_REMOTE_BRIDGE_INVALID_TOKEN';
      notifyListeners();
      return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_TOKEN', status: getStatus() });
    }
    const checkRes = await ping({ baseUrl: urlCheck.baseUrl, token: cleanToken });
    if (!checkRes.ok) {
      lastError = checkRes.reason;
      notifyListeners();
      return attachTransportDiagnostic({
        ok: false,
        reason: checkRes.reason,
        diagnostic: checkRes.diagnostic,
        status: getStatus(),
      });
    }
    baseUrl = urlCheck.baseUrl;
    token = cleanToken;
    connected = true;
    hostVersion = typeof checkRes.data.hostVersion === 'string' ? checkRes.data.hostVersion : null;
    buildSha8 = typeof checkRes.data.buildSha8 === 'string' ? checkRes.data.buildSha8 : null;
    activePlugins = _ArrayIsArray(checkRes.data.activePlugins) ? copyArrayOwn(checkRes.data.activePlugins) : [];
    lastCheckedAt = _dateToIso(new _Date());
    lastError = null;
    persistConfig(baseUrl, token);
    notifyListeners();
    return shadowThenableOnResolvedValue({ ok: true, reason: null, status: getStatus() });
  }

  async function connectWithPairingCode(rawCode) {
    const parsed = parsePairingCode(rawCode);
    if (!parsed.ok) {
      lastError = parsed.reason;
      notifyListeners();
      return attachTransportDiagnostic({ ok: false, reason: parsed.reason, status: getStatus() });
    }
    return connect({ baseUrl: parsed.baseUrl, token: parsed.token });
  }

  function disconnect() {
    baseUrl = '';
    token = '';
    connected = false;
    hostVersion = null;
    buildSha8 = null;
    activePlugins = [];
    lastError = null;
    clearStoredConfig();
    try {
      lastCheckedAt = _dateToIso(new _Date());
    } catch (_dErr) {
      lastCheckedAt = null;
    }
    notifyListeners();
    return shadowThenableOnResolvedValue({ ok: true, status: getStatus() });
  }

  async function readSettings(pluginId) {
    if (!connected) return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED', snapshot: null });
    const res = await requestJson('POST', '/v1/settings/read', { pluginId });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, reason: res.reason || 'ERR_REMOTE_SETTINGS_READ_FAILED', snapshot: null, diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function saveSettings(pluginId, rawJson) {
    if (!connected) return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED', snapshot: null });
    const res = await requestJson('POST', '/v1/settings/save', { pluginId, rawJson });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, reason: res.reason || 'ERR_REMOTE_SETTINGS_SAVE_FAILED', snapshot: null, diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function readConfigScope(pluginId, scopeId) {
    if (!connected) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        status: CONFIG_SNAPSHOT_STATUSES.UNAVAILABLE,
        data: null,
        rawText: null,
        sha256: null,
        reason: 'ERR_REMOTE_HOST_NOT_CONNECTED',
      });
    }
    const res = await requestJson('POST', '/v1/config/read', { pluginId, scopeId });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        status: CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        rawText: null,
        sha256: null,
        reason: res.reason || 'ERR_REMOTE_CONFIG_READ_FAILED',
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function writeConfigScope(pluginId, scopeId, rawJson, opts = {}) {
    if (!connected) {
      return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED', currentSha256: null, snapshot: null });
    }
    const payload = _ObjectCreate(null);
    defineOwnDataProp(payload, 'pluginId', pluginId);
    defineOwnDataProp(payload, 'scopeId', scopeId);
    defineOwnDataProp(payload, 'rawJson', rawJson);
    if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'expectedSha256')) {
      defineOwnDataProp(payload, 'expectedSha256', opts.expectedSha256);
    }
    const res = await requestJson('POST', '/v1/config/write', payload);
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        reason: res.reason || 'ERR_REMOTE_CONFIG_WRITE_FAILED',
        currentSha256: null,
        snapshot: null,
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function refreshConfigScope(pluginId, scopeId) {
    if (!connected) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        hostRefreshed: false,
        hostRefreshReason: 'ERR_REMOTE_HOST_NOT_CONNECTED',
        reason: 'ERR_REMOTE_HOST_NOT_CONNECTED',
      });
    }
    const res = await requestJson('POST', '/v1/config/refresh', { pluginId, scopeId });
    if (!res.ok || !res.data) {
      const reason = res.reason || 'ERR_REMOTE_CONFIG_REFRESH_FAILED';
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        hostRefreshed: false,
        hostRefreshReason: reason,
        reason,
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function invokeConfigAction(pluginId, scopeId, actionId, actionPayload = {}) {
    if (!connected) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        actionId: String(actionId || ''),
        reason: 'ERR_REMOTE_HOST_NOT_CONNECTED',
      });
    }
    const res = await requestJson('POST', '/v1/config/action', {
      pluginId,
      scopeId,
      actionId,
      payload: actionPayload && typeof actionPayload === 'object' ? actionPayload : {},
    });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        actionId: String(actionId || ''),
        reason: res.reason || 'ERR_REMOTE_CONFIG_ACTION_FAILED',
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function listConfigBackups(pluginId, scopeId) {
    if (!connected) {
      return attachTransportDiagnostic({ ok: false, scopeId: String(scopeId || ''), backups: [], reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    }
    const res = await requestJson('POST', '/v1/config/backups', { pluginId, scopeId });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        scopeId: String(scopeId || ''),
        backups: [],
        reason: res.reason || 'ERR_REMOTE_CONFIG_BACKUP_LIST_FAILED',
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function restoreConfigBackup(pluginId, scopeId, opts = {}) {
    if (!connected) {
      return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED', currentSha256: null, snapshot: null });
    }
    const payload = _ObjectCreate(null);
    defineOwnDataProp(payload, 'pluginId', pluginId);
    defineOwnDataProp(payload, 'scopeId', scopeId);
    if (opts && typeof opts === 'object') {
      if (_ObjectHasOwn(opts, 'backupFileName') && typeof opts.backupFileName === 'string' && opts.backupFileName) {
        defineOwnDataProp(payload, 'backupFileName', opts.backupFileName);
      }
      if (_ObjectHasOwn(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
        defineOwnDataProp(payload, 'expectedSha256', opts.expectedSha256);
      }
    }
    const res = await requestJson('POST', '/v1/config/restore', payload);
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        reason: res.reason || 'ERR_REMOTE_CONFIG_BACKUP_RESTORE_FAILED',
        currentSha256: null,
        snapshot: null,
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function netFetch(pluginId, url, init = {}) {
    if (!connected) {
      return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    }
    const safeInit = init && typeof init === 'object' ? init : null;
    const initSignal = safeInit && _ObjectHasOwn(safeInit, 'signal') ? safeInit.signal : null;
    if (initSignal && initSignal.aborted) {
      return attachTransportDiagnostic({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true });
    }
    const reqBody = _ObjectCreate(null);
    defineOwnDataProp(reqBody, 'pluginId', pluginId);
    defineOwnDataProp(reqBody, 'url', _String(url || ''));
    defineOwnDataProp(
      reqBody,
      'method',
      safeInit && _ObjectHasOwn(safeInit, 'method') && typeof safeInit.method === 'string' ? safeInit.method : 'GET'
    );
    defineOwnDataProp(
      reqBody,
      'headers',
      safeInit && _ObjectHasOwn(safeInit, 'headers') && safeInit.headers && typeof safeInit.headers === 'object'
        ? safeInit.headers
        : _ObjectCreate(null)
    );
    defineOwnDataProp(
      reqBody,
      'body',
      safeInit && _ObjectHasOwn(safeInit, 'body') && typeof safeInit.body === 'string' ? safeInit.body : null
    );
    const rawTimeout = safeInit && _ObjectHasOwn(safeInit, 'timeoutMs') ? _Number(safeInit.timeoutMs) : Number.NaN;
    defineOwnDataProp(reqBody, 'timeoutMs', _NumberIsFinite(rawTimeout) ? rawTimeout : undefined);
    const initSecretHeaders = safeInit && _ObjectHasOwn(safeInit, 'secretHeaders') ? safeInit.secretHeaders : null;
    if (initSecretHeaders && typeof initSecretHeaders === 'object' && !_ArrayIsArray(initSecretHeaders)) {
      defineOwnDataProp(reqBody, 'secretHeaders', initSecretHeaders);
    }
    const reqExtra = _ObjectCreate(null);
    defineOwnDataProp(reqExtra, 'signal', initSignal);
    const res = await requestJson('POST', '/v1/net/fetch', reqBody, null, reqExtra);
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({
        ok: false,
        reason: res.reason || 'ERR_REMOTE_NET_REQUEST_FAILED',
        ...(res.aborted ? { aborted: true } : {}),
        diagnostic: res.diagnostic,
      });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function resolveNetPort(pluginId, target) {
    if (!connected) return attachTransportDiagnostic({ ok: false, target: String(target || ''), reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/net/port-resolve', { pluginId, target });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, target: String(target || ''), reason: res.reason || 'ERR_REMOTE_PORT_RESOLVE_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function listNetPorts(pluginId) {
    if (!connected) return attachTransportDiagnostic({ ok: false, ports: [], reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/net/port-list', { pluginId });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, ports: [], reason: res.reason || 'ERR_REMOTE_PORT_LIST_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function secretsSet(pluginId, key, value) {
    if (!connected) return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/secrets/set', { pluginId, key, value });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, reason: res.reason || 'ERR_REMOTE_SECRETS_SET_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function secretsGet(pluginId, key) {
    if (!connected) return attachTransportDiagnostic({ ok: false, exists: false, value: undefined, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/secrets/get', { pluginId, key });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, exists: false, value: undefined, reason: res.reason || 'ERR_REMOTE_SECRETS_GET_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function secretsHas(pluginId, key) {
    if (!connected) return attachTransportDiagnostic({ ok: false, exists: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/secrets/has', { pluginId, key });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, exists: false, reason: res.reason || 'ERR_REMOTE_SECRETS_HAS_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function secretsDelete(pluginId, key) {
    if (!connected) return attachTransportDiagnostic({ ok: false, deleted: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/secrets/delete', { pluginId, key });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, deleted: false, reason: res.reason || 'ERR_REMOTE_SECRETS_DELETE_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  async function secretsList(pluginId) {
    if (!connected) return attachTransportDiagnostic({ ok: false, keys: [], reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' });
    const res = await requestJson('POST', '/v1/secrets/list', { pluginId });
    if (!res.ok || !res.data) {
      return attachTransportDiagnostic({ ok: false, keys: [], reason: res.reason || 'ERR_REMOTE_SECRETS_LIST_FAILED', diagnostic: res.diagnostic });
    }
    return attachTransportDiagnostic(res.data);
  }

  function onStatusChange(cb) {
    if (typeof cb !== 'function') return () => {};
    _SetAdd(listeners, cb);
    return () => {
      _SetDelete(listeners, cb);
    };
  }

  loadStoredConfig();

  return _ObjectFreeze({
    hydrate,
    connect,
    connectWithPairingCode,
    disconnect,
    ping,
    readSettings,
    saveSettings,
    readConfigScope,
    writeConfigScope,
    refreshConfigScope,
    invokeConfigAction,
    listConfigBackups,
    restoreConfigBackup,
    netFetch,
    resolveNetPort,
    listNetPorts,
    secretsSet,
    secretsGet,
    secretsHas,
    secretsDelete,
    secretsList,
    getStatus,
    isConnected: () => !!connected,
    onStatusChange,
  });
}

module.exports = {
  PAIRING_CODE_PREFIX,
  hasDangerousProtoKey,
  copyArrayOwn,
  toNullProtoJsonSafe,
  getOwnFn,
  getOwnObj,
  normalizeBridgeBaseUrl,
  parsePairingCode,
  createMemoryStorageFallback,
  detectChromeLocalStorage,
  createChromeLocalStorageAdapter,
  resolveBrowserStorage,
  createRemoteHostTransport,
};
