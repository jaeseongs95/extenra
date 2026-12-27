'use strict';
const { CONFIG_SNAPSHOT_STATUSES, CORE_ERROR_CODES, REMOTE_STORAGE_BACKENDS } = require('../../core/domain-enums');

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

const {
  _Promise,
  hardenReturnedPromise,
  makeResolvedPromise,
  safeResolveAndThen,
  invokePromiseSafe,
  shadowThenableOnResolvedValue,
} = require('../../runtime/renderer/promise-safe');
const { captureSafeTimers, createSafeAbortController } = require('../../runtime/renderer/primordials');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { validateRawUrlSyntax } = require('../../core/net-policy');

const _FunctionCall = Function.prototype.call;
const _bindFn = _FunctionCall.bind(Function.prototype.bind);
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectFreeze = Object.freeze;
const _ObjectProto = Object.prototype;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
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
const _StringCharCodeAt = _FunctionCall.bind(String.prototype.charCodeAt);
const _Number = Number;
const _NumberNaN = Number.NaN;
const _Boolean = Boolean;
const _ReflectApply = Reflect.apply;
const _Response = typeof Response === 'function' ? Response : null;
const _ResponseProto = _Response && _Response.prototype ? _Response.prototype : null;
const _ResponseProtoText =
  _ResponseProto && typeof _ResponseProto.text === 'function' ? _ResponseProto.text : null;
const _ResponseStatusDesc = _ResponseProto ? _ObjectGetOwnPropertyDescriptor(_ResponseProto, 'status') : null;
const _getResponseStatusGetter =
  _ResponseStatusDesc && typeof _ResponseStatusDesc.get === 'function' ? _ResponseStatusDesc.get : null;

function readSignalPropSafe(sig, key) {
  if (!sig || typeof sig !== 'object') return null;
  try {
    return readPropExcludingObjectProto(sig, key);
  } catch (_sigErr) {
    return null;
  }
}

function isNativeResponse(resp) {
  if (!resp || typeof resp !== 'object' || !_getResponseStatusGetter) return false;
  try {
    _ReflectApply(_getResponseStatusGetter, resp, []);
    return true;
  } catch (_brandErr) {
    return false;
  }
}

function readSafeResponseText(resp) {
  if (!resp || typeof resp !== 'object') return '';
  if (_ResponseProtoText && isNativeResponse(resp)) {
    return _ReflectApply(_ResponseProtoText, resp, []);
  }
  const ownText = _ObjectHasOwn(resp, 'text') ? resp.text : null;
  return typeof ownText === 'function' ? _ReflectApply(ownText, resp, []) : '';
}

function readSafeResponseOk(resp) {
  if (!resp || typeof resp !== 'object') return false;
  if (_getResponseStatusGetter) {
    try {
      const status = _Number(_ReflectApply(_getResponseStatusGetter, resp, []));
      return status >= 200 && status <= 299;
    } catch (_brandErr) {
      // Non-native mock Response object in tests; fall back to own property only.
    }
  }
  if (_ObjectHasOwn(resp, 'ok')) return _Boolean(resp.ok);
  if (_ObjectHasOwn(resp, 'status')) {
    const ownStatus = _Number(resp.status);
    return ownStatus >= 200 && ownStatus <= 299;
  }
  return false;
}

function readSafeResponseStatus(resp) {
  if (!resp || typeof resp !== 'object') return 0;
  if (_getResponseStatusGetter) {
    try {
      return _Number(_ReflectApply(_getResponseStatusGetter, resp, [])) || 0;
    } catch (_brandErr) {
      // Non-native mock Response object in tests; fall back to own property only.
    }
  }
  return _ObjectHasOwn(resp, 'status') ? _Number(resp.status) || 0 : 0;
}
const _NumberIsFinite = Number.isFinite;
const _RegExpExec = _FunctionCall.bind(RegExp.prototype.exec);
const _RegExpTest = (re, str) => _RegExpExec(re, str) !== null;
const _Uint8Array = Uint8Array;
const _TextDecoder = TextDecoder;
const _textDecoderDecode = _FunctionCall.bind(_TextDecoder.prototype.decode);
const _URL = typeof URL === 'function' ? URL : null;
const _getUrlGetter = (prop) => {
  const desc = _URL && _URL.prototype ? _ObjectGetOwnPropertyDescriptor(_URL.prototype, prop) : null;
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

function readPropExcludingObjectProto(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  let cur = obj;
  for (let hop = 0; cur && cur !== _ObjectProto && hop < 8; hop += 1) {
    if (_ObjectHasOwn(cur, key)) return obj[key];
    cur = _ObjectGetPrototypeOf(cur);
  }
  return undefined;
}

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
  const needsRefreshDiag = ownRefreshed === false && _Boolean(ownRefreshReason || ownRefreshDiag);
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
const TRANSPORT_STORAGE_KINDS = _ObjectFreeze({
  INJECTED: 'injected',
});

function createOnceListenerOptions() {
  const opts = _ObjectCreate(null);
  defineOwnDataProp(opts, 'once', true);
  defineOwnDataProp(opts, 'signal', undefined);
  defineOwnDataProp(opts, 'capture', false);
  defineOwnDataProp(opts, 'passive', false);
  return _ObjectFreeze(opts);
}

const ONCE_LISTENER_OPTIONS = createOnceListenerOptions();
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
  let padStart = -1;
  let normalized = '';
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    if (ch === '=') {
      if (padStart === -1) padStart = i;
      continue;
    }
    if (padStart !== -1) return null;
    if (ch === '-') normalized += '+';
    else if (ch === '_') normalized += '/';
    else {
      const code = _StringCharCodeAt(ch, 0);
      const isAlphaNum =
        (code >= 65 && code <= 90) ||
        (code >= 97 && code <= 122) ||
        (code >= 48 && code <= 57);
      if (!isAlphaNum) return null;
      normalized += ch;
    }
  }
  if (!normalized || normalized.length % 4 === 1) return null;
  const explicitPadCount = padStart === -1 ? 0 : input.length - padStart;
  if (explicitPadCount > 2) return null;
  if (explicitPadCount > 0 && input.length % 4 !== 0) return null;
  const padLen = (4 - (normalized.length % 4)) % 4;
  if (explicitPadCount > 0 && explicitPadCount !== padLen) return null;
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
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    return null;
  }
  const u8 = new _Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i += 1) {
    u8[i] = bytes[i];
  }
  try {
    return _textDecoderDecode(new _TextDecoder('utf-8', { fatal: true }), u8);
  } catch {
    return null;
  }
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
    if (!_URL) return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
    parsed = new _URL(trimmed);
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

function readOwnOpt(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function createAsyncCachedStorageAdapter(rawOptions = null) {
  const readKey = readOwnOpt(rawOptions, 'readKey', null);
  const writeKey = readOwnOpt(rawOptions, 'writeKey', null);
  const removeKey = readOwnOpt(rawOptions, 'removeKey', null);
  const onStorageError = readOwnOpt(rawOptions, 'onStorageError', null);
  const failClosedWrite = readOwnOpt(rawOptions, 'failClosedWrite', true);
  const rollbackOnAsyncReject = readOwnOpt(rawOptions, 'rollbackOnAsyncReject', false) === true;
  const cache = new _Map();
  const writeSeqByKey = new _Map();
  let lastStorageError = null;

  const bumpWriteSeq = (key) => {
    const nextSeq = (_MapGet(writeSeqByKey, key) || 0) + 1;
    _MapSet(writeSeqByKey, key, nextSeq);
    return nextSeq;
  };

  const reportErr = (op, err) => {
    lastStorageError = `${op}:${err && err.message ? err.message : _String(err)}`;
    if (typeof onStorageError === 'function') {
      try {
        onStorageError(lastStorageError);
      } catch (_cbErr) {
        // Ignore secondary callback errors while keeping lastStorageError recorded.
        lastStorageError = `${lastStorageError}:cb_failed`;
      }
    }
  };

  return {
    getLastError() {
      return lastStorageError;
    },
    hydrateKey(k) {
      const key = _String(k);
      const startSeq = _MapGet(writeSeqByKey, key) || 0;
      return safeResolveAndThen(
        invokePromiseSafe(() => readKey(key), undefined, () => null),
        (val) => {
          if ((_MapGet(writeSeqByKey, key) || 0) !== startSeq) {
            return _MapHas(cache, key) ? _MapGet(cache, key) : null;
          }
          if (val === undefined || val === null) {
            _MapDelete(cache, key);
            return null;
          }
          const s = typeof val === 'string' ? val : _String(val);
          _MapSet(cache, key, s);
          return s;
        },
        () => (_MapHas(cache, key) ? _MapGet(cache, key) : null)
      );
    },
    getItem(k) {
      const key = _String(k);
      return _MapHas(cache, key) ? _MapGet(cache, key) : null;
    },
    setItem(k, v) {
      const key = _String(k);
      const val = _String(v);
      const hadPrev = _MapHas(cache, key);
      const prevVal = hadPrev ? _MapGet(cache, key) : null;
      const seq = bumpWriteSeq(key);
      _MapSet(cache, key, val);
      const rollbackIfCurrent = (isAsyncReject = false) => {
        if ((!failClosedWrite && !(isAsyncReject && rollbackOnAsyncReject)) || (_MapGet(writeSeqByKey, key) || 0) !== seq) {
          return;
        }
        if (hadPrev) _MapSet(cache, key, prevVal);
        else _MapDelete(cache, key);
      };
      try {
        const r = writeKey(key, val);
        if (r && (typeof r === 'object' || typeof r === 'function') && typeof readPropExcludingObjectProto(r, 'then') === 'function') {
          void safeResolveAndThen(r, undefined, (err) => {
            rollbackIfCurrent(true);
            reportErr('set_reject', err);
          });
        }
        return true;
      } catch (err) {
        rollbackIfCurrent(false);
        reportErr('set_throw', err);
        return !failClosedWrite;
      }
    },
    removeItem(k) {
      const key = _String(k);
      const hadPrev = _MapHas(cache, key);
      const prevVal = hadPrev ? _MapGet(cache, key) : null;
      const seq = bumpWriteSeq(key);
      _MapDelete(cache, key);
      const rollbackIfCurrent = (isAsyncReject = false) => {
        if ((!failClosedWrite && !(isAsyncReject && rollbackOnAsyncReject)) || (_MapGet(writeSeqByKey, key) || 0) !== seq) {
          return;
        }
        if (hadPrev) _MapSet(cache, key, prevVal);
        else _MapDelete(cache, key);
      };
      try {
        const r = removeKey(key);
        if (r && (typeof r === 'object' || typeof r === 'function') && typeof readPropExcludingObjectProto(r, 'then') === 'function') {
          void safeResolveAndThen(r, undefined, (err) => {
            rollbackIfCurrent(true);
            reportErr('remove_reject', err);
          });
        }
        return true;
      } catch (err) {
        rollbackIfCurrent(false);
        reportErr('remove_throw', err);
        return !failClosedWrite;
      }
    },
  };
}

/**
 * Creates and returns a configured chrome local storage adapter instance.
 *
 * @param {unknown} storageArea
 * @param {((detail: string) => void) | null} [onStorageError=null]
 * @returns {Record<string, unknown>}
 */
function createChromeLocalStorageAdapter(storageArea, onStorageError = null) {
  const getFn = readPropExcludingObjectProto(storageArea, 'get');
  const setFn = readPropExcludingObjectProto(storageArea, 'set');
  const removeFn = readPropExcludingObjectProto(storageArea, 'remove');
  return createAsyncCachedStorageAdapter({
    onStorageError,
    readKey(key) {
      const readPromise = hardenReturnedPromise(
        new _Promise((resolve) => {
          try {
            if (typeof getFn !== 'function') {
              resolve(shadowThenableOnResolvedValue({}));
              return;
            }
            const keyArr = [];
            defineOwnDataProp(keyArr, 0, key);
            const ret = _FunctionCall.call(getFn, storageArea, keyArr, (items) => resolve(shadowThenableOnResolvedValue(items || {})));
            if (ret && typeof readPropExcludingObjectProto(ret, 'then') === 'function') {
              void safeResolveAndThen(
                ret,
                (items) => resolve(shadowThenableOnResolvedValue(items || {})),
                () => resolve(shadowThenableOnResolvedValue({}))
              );
            }
          } catch (_err) {
            resolve(shadowThenableOnResolvedValue({}));
          }
        })
      );
      return safeResolveAndThen(
        readPromise,
        (res) => (res && _ObjectHasOwn(res, key) ? res[key] : null),
        () => null
      );
    },
    writeKey(key, val) {
      const payload = _ObjectCreate(null);
      defineOwnDataProp(payload, key, val);
      return typeof setFn === 'function' ? _FunctionCall.call(setFn, storageArea, payload) : null;
    },
    removeKey(key) {
      const keyArr = [];
      defineOwnDataProp(keyArr, 0, key);
      return typeof removeFn === 'function' ? _FunctionCall.call(removeFn, storageArea, keyArr) : null;
    },
  });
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
    if (
      area &&
      typeof readPropExcludingObjectProto(area, 'get') === 'function' &&
      typeof readPropExcludingObjectProto(area, 'set') === 'function' &&
      typeof readPropExcludingObjectProto(area, 'remove') === 'function'
    ) {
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
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const getFn =
    getOwnFn(capturedGm, 'GM_getValue') ||
    getOwnFn(win, 'GM_getValue') ||
    getOwnFn(g, 'GM_getValue');
  const setFn =
    getOwnFn(capturedGm, 'GM_setValue') ||
    getOwnFn(win, 'GM_setValue') ||
    getOwnFn(g, 'GM_setValue');
  const delFn =
    getOwnFn(capturedGm, 'GM_deleteValue') ||
    getOwnFn(win, 'GM_deleteValue') ||
    getOwnFn(g, 'GM_deleteValue');
  if (typeof getFn === 'function' && typeof setFn === 'function') {
    return { getFn, setFn, delFn };
  }
  return null;
}

function detectAsyncGmApi(win, capturedGm = null) {
  const g = typeof globalThis !== 'undefined' ? globalThis : null;
  const gmObj =
    getOwnObj(capturedGm, 'GM') ||
    getOwnObj(win, 'GM') ||
    getOwnObj(g, 'GM');
  if (gmObj && getOwnFn(gmObj, 'getValue') && getOwnFn(gmObj, 'setValue')) {
    return gmObj;
  }
  return null;
}

function createGmSyncStorageAdapter(rawOptions = null) {
  const getFn = readOwnOpt(rawOptions, 'getFn', null);
  const setFn = readOwnOpt(rawOptions, 'setFn', null);
  const delFn = readOwnOpt(rawOptions, 'delFn', null);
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

/**
 * Creates a cached async Userscript `GM.*` storage adapter with per-key write sequencing.
 *
 * @param {Record<string, unknown>} gmObj
 * @param {((context: string, err: unknown) => void) | null} [onStorageError=null]
 * @returns {Record<string, unknown>}
 */
function createGmAsyncStorageAdapter(gmObj, onStorageError = null) {
  const getValFn = readPropExcludingObjectProto(gmObj, 'getValue');
  const setValFn = readPropExcludingObjectProto(gmObj, 'setValue');
  const delValFn = readPropExcludingObjectProto(gmObj, 'deleteValue');
  return createAsyncCachedStorageAdapter({
    onStorageError,
    failClosedWrite: true,
    rollbackOnAsyncReject: true,
    readKey(key) {
      return typeof getValFn === 'function' ? _FunctionCall.call(getValFn, gmObj, key, null) : null;
    },
    writeKey(key, val) {
      return typeof setValFn === 'function' ? _FunctionCall.call(setValFn, gmObj, key, val) : null;
    },
    removeKey(key) {
      if (typeof delValFn === 'function') return _FunctionCall.call(delValFn, gmObj, key);
      return typeof setValFn === 'function' ? _FunctionCall.call(setValFn, gmObj, key, null) : null;
    },
  });
}

function tryProbeStorage(label, probeFn, probeErrors) {
  try {
    return probeFn();
  } catch (err) {
    defineOwnDataProp(probeErrors, probeErrors.length, `${label}:${err && err.message ? err.message : _String(err)}`);
    return null;
  }
}

/**
 * Resolves browser storage.
 *
 * @param {unknown} storage
 * @param {Record<string, unknown>} win
 * @param {{ allowLocalStorage?: boolean, capturedGm?: unknown | null } | null} [rawOptions=null]
 * @returns {Record<string, unknown>}
 */
function resolveBrowserStorage(storage, win, rawOptions = null) {
  const allowLocalStorage = readOwnOpt(rawOptions, 'allowLocalStorage', true);
  const capturedGm = readOwnOpt(rawOptions, 'capturedGm', null);
  if (storage && typeof readPropExcludingObjectProto(storage, 'getItem') === 'function' && typeof readPropExcludingObjectProto(storage, 'setItem') === 'function') {
    return { store: storage, kind: TRANSPORT_STORAGE_KINDS.INJECTED };
  }
  const probeErrors = [];
  const syncGm = tryProbeStorage('gm-sync', () => detectSyncGmApi(win, capturedGm), probeErrors);
  if (syncGm) {
    return { store: createGmSyncStorageAdapter(syncGm), kind: REMOTE_STORAGE_BACKENDS.GM_SYNC };
  }
  const asyncGm = tryProbeStorage('gm-async', () => detectAsyncGmApi(win, capturedGm), probeErrors);
  if (asyncGm) {
    return { store: createGmAsyncStorageAdapter(asyncGm), kind: REMOTE_STORAGE_BACKENDS.GM_ASYNC };
  }
  const chromeArea = tryProbeStorage('chrome-storage-local', () => detectChromeLocalStorage(win), probeErrors);
  if (chromeArea) {
    return { store: createChromeLocalStorageAdapter(chromeArea), kind: REMOTE_STORAGE_BACKENDS.CHROME_STORAGE_LOCAL };
  }
  if (allowLocalStorage) {
    const ls = tryProbeStorage(
      'localStorage',
      () => {
        const candidate = readPropExcludingObjectProto(win, 'localStorage');
        if (!candidate || typeof candidate !== 'object') return null;
        const getItemFn = readPropExcludingObjectProto(candidate, 'getItem');
        const setItemFn = readPropExcludingObjectProto(candidate, 'setItem');
        return typeof getItemFn === 'function' && typeof setItemFn === 'function' ? candidate : null;
      },
      probeErrors
    );
    if (ls) {
      return { store: ls, kind: REMOTE_STORAGE_BACKENDS.LOCAL_STORAGE };
    }
  }
  return {
    store: createMemoryStorageFallback(),
    kind: REMOTE_STORAGE_BACKENDS.MEMORY_EPHEMERAL,
    ...(probeErrors.length > 0 ? { probeErrors } : {}),
  };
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
  const globalFetchPresentAtInit =
    typeof globalThis !== 'undefined' && typeof readPropExcludingObjectProto(globalThis, 'fetch') === 'function';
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
  const safeTimers = captureSafeTimers(win);

  let baseUrl = '';
  let token = '';
  let connected = false;
  let hostVersion = null;
  let buildSha8 = null;
  let activePlugins = [];
  let lastCheckedAt = null;
  let lastError = null;
  let stateEpoch = 0;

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
      const written = store.setItem(storageKey, _JsonStringify(record));
      return written !== false;
    } catch (_err) {
      return false;
    }
  }

  function clearStoredConfig() {
    try {
      const rmFn = readPropExcludingObjectProto(store, 'removeItem');
      const cleared =
        typeof rmFn === 'function' ? _FunctionCall.call(rmFn, store, storageKey) : store.setItem(storageKey, '');
      if (cleared === false) {
        lastError = 'ERR_REMOTE_STORAGE_CLEAR_FAILED';
        return false;
      }
      return true;
    } catch (_err) {
      lastError = 'ERR_REMOTE_STORAGE_CLEAR_FAILED';
      return false;
    }
  }

  function getStatus() {
    const configured = !!(baseUrl && token);
    const snap = {
      configured,
      connected: !!(connected && configured),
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
      } catch (err) {
        lastError = `ERR_REMOTE_LISTENER_FAILED:${err && err.message ? err.message : _String(err)}`;
      }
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

  function executeFetchRequest(activeFetch, method, targetUrl, headers, serializedBody, extSignal) {
    if (!activeFetch) {
      return makeResolvedPromise(
        attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null })
      );
    }
    let controller = null;
    try {
      controller = createSafeAbortController();
    } catch (_acErr) {
      controller = null;
    }
    let extAborted = !!readSignalPropSafe(extSignal, 'aborted');
    const abortSafely = () => {
      if (!controller) return;
      try {
        controller.abort();
      } catch (_abortErr) {
        lastError = 'ERR_REMOTE_ABORT_FAILED';
      }
    };
    const onExtAbort = () => {
      extAborted = true;
      abortSafely();
    };
    const extAddFn = readSignalPropSafe(extSignal, 'addEventListener');
    if (typeof extAddFn === 'function') {
      try {
        _FunctionCall.call(extAddFn, extSignal, 'abort', onExtAbort, ONCE_LISTENER_OPTIONS);
      } catch (_addErr) {
        lastError = 'ERR_REMOTE_ABORT_ATTACH_FAILED';
      }
    }
    const timer =
      controller && controller.signal && typeof safeTimers.setTimeout === 'function'
        ? safeTimers.setTimeout(abortSafely, timeoutMs)
        : null;

    const cleanupFetch = () => {
      if (timer && typeof safeTimers.clearTimeout === 'function') safeTimers.clearTimeout(timer);
      const extRmFn = readSignalPropSafe(extSignal, 'removeEventListener');
      if (typeof extRmFn === 'function') {
        try {
          _FunctionCall.call(extRmFn, extSignal, 'abort', onExtAbort);
        } catch (_rmErr) {
          lastError = 'ERR_REMOTE_ABORT_DETACH_FAILED';
        }
      }
    };

    const handleFetchError = (err) => {
      cleanupFetch();
      if (extAborted || readSignalPropSafe(extSignal, 'aborted')) {
        return attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null });
      }
      const errName = err && typeof err === 'object' ? readPropExcludingObjectProto(err, 'name') : null;
      return attachTransportDiagnostic({
        ok: false,
        status: 0,
        reason: errName === 'AbortError' ? 'ERR_REMOTE_BRIDGE_TIMEOUT' : 'ERR_REMOTE_BRIDGE_UNREACHABLE',
        data: null,
      });
    };

    const fetchInit = _ObjectCreate(null);
    defineOwnDataProp(fetchInit, 'method', method);
    defineOwnDataProp(fetchInit, 'headers', headers);
    defineOwnDataProp(fetchInit, 'body', serializedBody);
    defineOwnDataProp(fetchInit, 'mode', 'cors');
    defineOwnDataProp(fetchInit, 'credentials', 'omit');
    defineOwnDataProp(fetchInit, 'redirect', 'manual');
    if (controller && controller.signal) {
      defineOwnDataProp(fetchInit, 'signal', controller.signal);
    }

    return invokePromiseSafe(
      () => activeFetch(targetUrl, fetchInit),
      (resp) =>
        invokePromiseSafe(
          () => readSafeResponseText(resp),
          (text) => {
            cleanupFetch();
            const parsed = parseSafeJsonObject(text);
            const respOk = readSafeResponseOk(resp);
            const status = readSafeResponseStatus(resp);
            const respType = readPropExcludingObjectProto(resp, 'type');
            const respRedirected = readPropExcludingObjectProto(resp, 'redirected');
            if (respType === 'opaqueredirect' || respRedirected === true || (status >= 300 && status <= 399)) {
              return attachTransportDiagnostic(
                {
                  ok: false,
                  status,
                  reason: 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED',
                  data: null,
                },
                status >= 100 && status <= 599 ? status : null
              );
            }
            if (!resp || !respOk) {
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
            if (!parsed) {
              return attachTransportDiagnostic(
                {
                  ok: false,
                  status: status || 200,
                  reason: 'ERR_REMOTE_BRIDGE_INVALID_JSON',
                  data: null,
                },
                status >= 100 && status <= 599 ? status : null
              );
            }
            return shadowThenableOnResolvedValue({
              ok: true,
              status: status || 200,
              reason: null,
              data: parsed,
            });
          },
          handleFetchError
        ),
      handleFetchError
    );
  }

  function executeGmXhrRequest(activeGmXhr, method, targetUrl, headers, serializedBody, extSignal) {
    return hardenReturnedPromise(
      new _Promise((resolve) => {
        let settled = false;
        let xhrHandle = null;
        let onExtAbort = null;
        const finish = (out) => {
          if (settled) return;
          settled = true;
          const extRmFn = readSignalPropSafe(extSignal, 'removeEventListener');
          if (onExtAbort && typeof extRmFn === 'function') {
            try {
              _FunctionCall.call(extRmFn, extSignal, 'abort', onExtAbort);
            } catch (rmErr) {
              lastError = `ERR_REMOTE_ABORT_DETACH_FAILED:${rmErr && rmErr.message ? rmErr.message : _String(rmErr)}`;
            }
          }
          resolve(shadowThenableOnResolvedValue(out));
        };
        const extAddFn = readSignalPropSafe(extSignal, 'addEventListener');
        if (typeof extAddFn === 'function') {
          onExtAbort = () => {
            if (xhrHandle && typeof xhrHandle === 'object') {
              let abortFn = null;
              try {
                abortFn = readPropExcludingObjectProto(xhrHandle, 'abort');
              } catch (_readAbortErr) {
                abortFn = null;
              }
              if (typeof abortFn === 'function') {
                try {
                  _FunctionCall.call(abortFn, xhrHandle);
                } catch (abortErr) {
                  lastError = `ERR_REMOTE_ABORT_FAILED:${abortErr && abortErr.message ? abortErr.message : _String(abortErr)}`;
                }
              }
            }
            finish(
              attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null })
            );
          };
          try {
            _FunctionCall.call(extAddFn, extSignal, 'abort', onExtAbort, ONCE_LISTENER_OPTIONS);
          } catch (_addErr) {
            lastError = 'ERR_REMOTE_ABORT_ATTACH_FAILED';
          }
        }
        try {
          const gmOpts = _ObjectCreate(null);
          defineOwnDataProp(gmOpts, 'method', method);
          defineOwnDataProp(gmOpts, 'url', targetUrl);
          defineOwnDataProp(gmOpts, 'headers', headers);
          defineOwnDataProp(gmOpts, 'data', serializedBody);
          defineOwnDataProp(gmOpts, 'anonymous', true);
          defineOwnDataProp(gmOpts, 'redirect', 'manual');
          defineOwnDataProp(gmOpts, 'timeout', timeoutMs);
          defineOwnDataProp(gmOpts, 'onload', (resp) => {
            const status = _Number(readPropExcludingObjectProto(resp, 'status')) || 0;
            const finalUrl = readPropExcludingObjectProto(resp, 'finalUrl');
            if ((typeof finalUrl === 'string' && finalUrl && finalUrl !== targetUrl) || (status >= 300 && status <= 399)) {
              finish(
                attachTransportDiagnostic(
                  {
                    ok: false,
                    status,
                    reason: 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED',
                    data: null,
                  },
                  status >= 100 && status <= 599 ? status : null
                )
              );
              return;
            }
            const rawText = readPropExcludingObjectProto(resp, 'responseText');
            const parsed = parseSafeJsonObject(rawText === undefined || rawText === null ? '' : _String(rawText));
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
            if (!parsed) {
              finish(
                attachTransportDiagnostic(
                  {
                    ok: false,
                    status,
                    reason: 'ERR_REMOTE_BRIDGE_INVALID_JSON',
                    data: null,
                  },
                  status >= 100 && status <= 599 ? status : null
                )
              );
              return;
            }
            finish({ ok: true, status, reason: null, data: parsed });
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
      })
    );
  }

  function requestJson(method, routePath, bodyObj, overrideCreds = null, extraOpts = {}) {
    const activeBase = overrideCreds ? readOwnOpt(overrideCreds, 'baseUrl', '') : baseUrl;
    const activeToken = overrideCreds ? readOwnOpt(overrideCreds, 'token', '') : token;
    if (!activeBase || !activeToken) {
      return makeResolvedPromise(
        attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED', data: null })
      );
    }
    const extSignal =
      extraOpts && _ObjectHasOwn(extraOpts, 'signal') && extraOpts.signal && typeof extraOpts.signal === 'object'
        ? extraOpts.signal
        : null;
    if (readSignalPropSafe(extSignal, 'aborted')) {
      return makeResolvedPromise(
        attachTransportDiagnostic({ ok: false, status: 0, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true, data: null })
      );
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
        const serMsg = serErr && typeof serErr === 'object' ? readPropExcludingObjectProto(serErr, 'message') : null;
        const reason =
          typeof serMsg === 'string' && isStrictDiagnosticCode(serMsg)
            ? serMsg
            : 'ERR_REMOTE_REQUEST_FAILED';
        return makeResolvedPromise(attachTransportDiagnostic({ ok: false, status: 0, reason, data: null }));
      }
    }

    const activeFetch = detectFetch();
    const activeGmXhr = detectGmXhr();

    // Prefer injected fetchFn when explicitly provided (unit tests), else prefer GM_xmlhttpRequest when available, else standard CORS fetch
    if (typeof fetchFn === 'function' || (!activeGmXhr && activeFetch)) {
      return executeFetchRequest(activeFetch, method, targetUrl, headers, serializedBody, extSignal);
    }
    if (activeGmXhr) {
      return executeGmXhrRequest(activeGmXhr, method, targetUrl, headers, serializedBody, extSignal);
    }

    return makeResolvedPromise(
      attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null })
    );
  }

  function ping(overrideCreds = null) {
    if (!overrideCreds && !(baseUrl && token)) {
      return makeResolvedPromise(
        attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED', data: null })
      );
    }
    const startEpoch = stateEpoch;
    return safeResolveAndThen(requestJson('GET', '/v1/ping', null, overrideCreds), (res) => {
      if (!overrideCreds && (startEpoch !== stateEpoch || !(baseUrl && token))) {
        return attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_PING_STALE', data: null });
      }
      const nowIso = _dateToIso(new _Date());
      if (!overrideCreds) {
        lastCheckedAt = nowIso;
      }
      const resOk = res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') && res.ok === true;
      const resData = resOk ? readOwnOpt(res, 'data', null) : null;
      if (resData && typeof resData === 'object' && _ObjectHasOwn(resData, 'ok') && resData.ok === true) {
        if (!overrideCreds) {
          connected = true;
          hostVersion = _ObjectHasOwn(resData, 'hostVersion') && typeof resData.hostVersion === 'string' ? resData.hostVersion : null;
          buildSha8 = _ObjectHasOwn(resData, 'buildSha8') && typeof resData.buildSha8 === 'string' ? resData.buildSha8 : null;
          activePlugins = _ObjectHasOwn(resData, 'activePlugins') && _ArrayIsArray(resData.activePlugins) ? copyArrayOwn(resData.activePlugins) : [];
          lastError = null;
          notifyListeners();
        }
        return shadowThenableOnResolvedValue({ ok: true, reason: null, data: resData });
      }
      const reason = (res && typeof res === 'object' && _ObjectHasOwn(res, 'reason') && res.reason) || 'ERR_REMOTE_BRIDGE_PING_FAILED';
      const diag = res && typeof res === 'object' && _ObjectHasOwn(res, 'diagnostic') ? res.diagnostic : undefined;
      if (!overrideCreds) {
        connected = false;
        lastError = reason;
        notifyListeners();
      }
      return attachTransportDiagnostic({ ok: false, reason, data: null, diagnostic: diag });
    });
  }

  function hydrate() {
    const startEpoch = stateEpoch;
    const finishHydrate = () => {
      if (startEpoch === stateEpoch) {
        loadStoredConfig();
      }
      return getStatus();
    };
    const hydrateFn = store ? readPropExcludingObjectProto(store, 'hydrateKey') : null;
    if (typeof hydrateFn === 'function') {
      return invokePromiseSafe(() => _FunctionCall.call(hydrateFn, store, storageKey), finishHydrate, finishHydrate);
    }
    return makeResolvedPromise(finishHydrate());
  }

  function connect(rawOptions = null) {
    const rawUrl = readOwnOpt(rawOptions, 'baseUrl', undefined);
    const rawToken = readOwnOpt(rawOptions, 'token', undefined);
    const urlCheck = normalizeBridgeBaseUrl(rawUrl);
    if (!urlCheck.ok) {
      lastError = urlCheck.reason;
      notifyListeners();
      return makeResolvedPromise(attachTransportDiagnostic({ ok: false, reason: urlCheck.reason, status: getStatus() }));
    }
    const cleanToken = typeof rawToken === 'string' ? _StringTrim(rawToken) : '';
    if (cleanToken.length < 32 || cleanToken.length > 256 || _RegExpTest(/\s/, cleanToken)) {
      lastError = 'ERR_REMOTE_BRIDGE_INVALID_TOKEN';
      notifyListeners();
      return makeResolvedPromise(
        attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_TOKEN', status: getStatus() })
      );
    }
    stateEpoch += 1;
    const connectEpoch = stateEpoch;
    return safeResolveAndThen(ping({ baseUrl: urlCheck.baseUrl, token: cleanToken }), (checkRes) => {
      if (connectEpoch !== stateEpoch) {
        return attachTransportDiagnostic({
          ok: false,
          reason: 'ERR_REMOTE_CONNECT_SUPERSEDED',
          status: getStatus(),
        });
      }
      const checkOk = checkRes && typeof checkRes === 'object' && _ObjectHasOwn(checkRes, 'ok') && checkRes.ok === true;
      if (!checkOk) {
        lastError =
          (checkRes && typeof checkRes === 'object' && _ObjectHasOwn(checkRes, 'reason') && checkRes.reason) ||
          'ERR_REMOTE_BRIDGE_PING_FAILED';
        const checkDiag =
          checkRes && typeof checkRes === 'object' && _ObjectHasOwn(checkRes, 'diagnostic') ? checkRes.diagnostic : undefined;
        notifyListeners();
        return attachTransportDiagnostic({
          ok: false,
          reason: lastError,
          diagnostic: checkDiag,
          status: getStatus(),
        });
      }
      const checkData = readOwnOpt(checkRes, 'data', null);
      const rawHostVer = readOwnOpt(checkData, 'hostVersion', null);
      const rawBuildSha8 = readOwnOpt(checkData, 'buildSha8', null);
      const rawActivePlugins = readOwnOpt(checkData, 'activePlugins', null);
      baseUrl = urlCheck.baseUrl;
      token = cleanToken;
      connected = true;
      hostVersion = typeof rawHostVer === 'string' ? rawHostVer : null;
      buildSha8 = typeof rawBuildSha8 === 'string' ? rawBuildSha8 : null;
      activePlugins = _ArrayIsArray(rawActivePlugins) ? copyArrayOwn(rawActivePlugins) : [];
      lastCheckedAt = _dateToIso(new _Date());
      const persisted = persistConfig(baseUrl, token);
      lastError = persisted ? null : 'ERR_REMOTE_STORAGE_WRITE_FAILED';
      notifyListeners();
      return shadowThenableOnResolvedValue({
        ok: true,
        reason: null,
        persisted,
        ...(persisted ? {} : { persistenceError: 'ERR_REMOTE_STORAGE_WRITE_FAILED' }),
        status: getStatus(),
      });
    });
  }

  function connectWithPairingCode(rawCode) {
    const parsed = parsePairingCode(rawCode);
    if (!parsed.ok) {
      lastError = parsed.reason;
      notifyListeners();
      return makeResolvedPromise(attachTransportDiagnostic({ ok: false, reason: parsed.reason, status: getStatus() }));
    }
    return connect({ baseUrl: parsed.baseUrl, token: parsed.token });
  }

  function disconnect() {
    stateEpoch += 1;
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

  function postConnectedJson(routePath, bodyObj, fallbackReason, makeFailure, extraOpts) {
    if (!connected) {
      return makeResolvedPromise(attachTransportDiagnostic(makeFailure('ERR_REMOTE_HOST_NOT_CONNECTED', undefined, true)));
    }
    return safeResolveAndThen(
      requestJson('POST', routePath, bodyObj, null, extraOpts),
      (res) => {
        const resOk = res && typeof res === 'object' && _ObjectHasOwn(res, 'ok') && res.ok === true;
        const resData = resOk ? readOwnOpt(res, 'data', null) : null;
        if (!resOk || !resData || typeof resData !== 'object') {
          const resReason =
            (res && typeof res === 'object' && _ObjectHasOwn(res, 'reason') && res.reason) || fallbackReason;
          const resDiag =
            res && typeof res === 'object' && _ObjectHasOwn(res, 'diagnostic') ? res.diagnostic : undefined;
          return attachTransportDiagnostic(
            makeFailure(resReason, resDiag, false, res)
          );
        }
        return attachTransportDiagnostic(resData);
      },
      () => attachTransportDiagnostic(makeFailure(fallbackReason, undefined, false))
    );
  }

  function readSettings(pluginId) {
    return postConnectedJson('/v1/settings/read', { pluginId }, 'ERR_REMOTE_SETTINGS_READ_FAILED', (reason, diagnostic) => ({
      ok: false,
      reason,
      snapshot: null,
      diagnostic,
    }));
  }

  function saveSettings(pluginId, rawJson) {
    return postConnectedJson(
      '/v1/settings/save',
      { pluginId, rawJson },
      'ERR_REMOTE_SETTINGS_SAVE_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        reason,
        snapshot: null,
        diagnostic,
      })
    );
  }

  function readConfigScope(pluginId, scopeId) {
    const sid = _String(scopeId || '');
    return postConnectedJson(
      '/v1/config/read',
      { pluginId, scopeId },
      'ERR_REMOTE_CONFIG_READ_FAILED',
      (reason, diagnostic, disconnected) => ({
        ok: false,
        scopeId: sid,
        status: disconnected ? CONFIG_SNAPSHOT_STATUSES.UNAVAILABLE : CONFIG_SNAPSHOT_STATUSES.ERROR,
        data: null,
        rawText: null,
        sha256: null,
        reason,
        diagnostic,
      })
    );
  }

  function writeConfigScope(pluginId, scopeId, rawJson, opts = {}) {
    const payload = _ObjectCreate(null);
    defineOwnDataProp(payload, 'pluginId', pluginId);
    defineOwnDataProp(payload, 'scopeId', scopeId);
    defineOwnDataProp(payload, 'rawJson', rawJson);
    if (opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'expectedSha256')) {
      defineOwnDataProp(payload, 'expectedSha256', opts.expectedSha256);
    }
    return postConnectedJson('/v1/config/write', payload, 'ERR_REMOTE_CONFIG_WRITE_FAILED', (reason, diagnostic) => ({
      ok: false,
      reason,
      currentSha256: null,
      snapshot: null,
      diagnostic,
    }));
  }

  function refreshConfigScope(pluginId, scopeId) {
    const sid = _String(scopeId || '');
    return postConnectedJson(
      '/v1/config/refresh',
      { pluginId, scopeId },
      'ERR_REMOTE_CONFIG_REFRESH_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        scopeId: sid,
        hostRefreshed: false,
        hostRefreshReason: reason,
        reason,
        diagnostic,
      })
    );
  }

  function invokeConfigAction(pluginId, scopeId, actionId, actionPayload = {}) {
    const sid = _String(scopeId || '');
    const aid = _String(actionId || '');
    return postConnectedJson(
      '/v1/config/action',
      {
        pluginId,
        scopeId,
        actionId,
        payload: actionPayload && typeof actionPayload === 'object' ? actionPayload : {},
      },
      'ERR_REMOTE_CONFIG_ACTION_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        scopeId: sid,
        actionId: aid,
        reason,
        diagnostic,
      })
    );
  }

  function listConfigBackups(pluginId, scopeId) {
    const sid = _String(scopeId || '');
    return postConnectedJson(
      '/v1/config/backups',
      { pluginId, scopeId },
      'ERR_REMOTE_CONFIG_BACKUP_LIST_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        scopeId: sid,
        backups: [],
        reason,
        diagnostic,
      })
    );
  }

  function restoreConfigBackup(pluginId, scopeId, opts = {}) {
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
    return postConnectedJson(
      '/v1/config/restore',
      payload,
      'ERR_REMOTE_CONFIG_BACKUP_RESTORE_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        reason,
        currentSha256: null,
        snapshot: null,
        diagnostic,
      })
    );
  }

  function netFetch(pluginId, url, init = {}) {
    if (!connected) {
      return makeResolvedPromise(attachTransportDiagnostic({ ok: false, reason: 'ERR_REMOTE_HOST_NOT_CONNECTED' }));
    }
    const safeInit = init && typeof init === 'object' ? init : null;
    const initSignal = safeInit && _ObjectHasOwn(safeInit, 'signal') ? safeInit.signal : null;
    let initSignalAborted = false;
    if (initSignal && typeof initSignal === 'object') {
      try {
        initSignalAborted = _Boolean(readPropExcludingObjectProto(initSignal, 'aborted'));
      } catch (_sigErr) {
        initSignalAborted = false;
      }
    }
    if (initSignalAborted) {
      return makeResolvedPromise(attachTransportDiagnostic({ ok: false, reason: CORE_ERROR_CODES.NET_ABORTED, aborted: true }));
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
    const rawTimeout = safeInit && _ObjectHasOwn(safeInit, 'timeoutMs') ? _Number(safeInit.timeoutMs) : _NumberNaN;
    defineOwnDataProp(reqBody, 'timeoutMs', _NumberIsFinite(rawTimeout) ? rawTimeout : undefined);
    const initSecretHeaders = safeInit && _ObjectHasOwn(safeInit, 'secretHeaders') ? safeInit.secretHeaders : null;
    if (initSecretHeaders && typeof initSecretHeaders === 'object' && !_ArrayIsArray(initSecretHeaders)) {
      defineOwnDataProp(reqBody, 'secretHeaders', initSecretHeaders);
    }
    const reqExtra = _ObjectCreate(null);
    defineOwnDataProp(reqExtra, 'signal', initSignal);
    return postConnectedJson(
      '/v1/net/fetch',
      reqBody,
      'ERR_REMOTE_NET_REQUEST_FAILED',
      (reason, diagnostic, _disc, res) => ({
        ok: false,
        reason,
        ...(res && typeof res === 'object' && _ObjectHasOwn(res, 'aborted') && res.aborted ? { aborted: true } : {}),
        diagnostic,
      }),
      reqExtra
    );
  }

  function resolveNetPort(pluginId, target) {
    const tgt = _String(target || '');
    return postConnectedJson(
      '/v1/net/port-resolve',
      { pluginId, target },
      'ERR_REMOTE_PORT_RESOLVE_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        target: tgt,
        reason,
        diagnostic,
      })
    );
  }

  function listNetPorts(pluginId) {
    return postConnectedJson('/v1/net/port-list', { pluginId }, 'ERR_REMOTE_PORT_LIST_FAILED', (reason, diagnostic) => ({
      ok: false,
      ports: [],
      reason,
      diagnostic,
    }));
  }

  function secretsSet(pluginId, key, value) {
    return postConnectedJson('/v1/secrets/set', { pluginId, key, value }, 'ERR_REMOTE_SECRETS_SET_FAILED', (reason, diagnostic) => ({
      ok: false,
      reason,
      diagnostic,
    }));
  }

  function secretsGet(pluginId, key) {
    return postConnectedJson('/v1/secrets/get', { pluginId, key }, 'ERR_REMOTE_SECRETS_GET_FAILED', (reason, diagnostic) => ({
      ok: false,
      exists: false,
      value: undefined,
      reason,
      diagnostic,
    }));
  }

  function secretsHas(pluginId, key) {
    return postConnectedJson('/v1/secrets/has', { pluginId, key }, 'ERR_REMOTE_SECRETS_HAS_FAILED', (reason, diagnostic) => ({
      ok: false,
      exists: false,
      reason,
      diagnostic,
    }));
  }

  function secretsDelete(pluginId, key) {
    return postConnectedJson(
      '/v1/secrets/delete',
      { pluginId, key },
      'ERR_REMOTE_SECRETS_DELETE_FAILED',
      (reason, diagnostic) => ({
        ok: false,
        deleted: false,
        reason,
        diagnostic,
      })
    );
  }

  function secretsList(pluginId) {
    return postConnectedJson('/v1/secrets/list', { pluginId }, 'ERR_REMOTE_SECRETS_LIST_FAILED', (reason, diagnostic) => ({
      ok: false,
      keys: [],
      reason,
      diagnostic,
    }));
  }

  function onStatusChange(cb) {
    if (typeof cb !== 'function') return () => {};
    _SetAdd(listeners, cb);
    return () => {
      _SetDelete(listeners, cb);
    };
  }

  loadStoredConfig();

  const transportApi = {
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
    isConnected: () => !!(connected && baseUrl && token),
    onStatusChange,
  };
  shadowThenableOnResolvedValue(transportApi);
  return _ObjectFreeze(transportApi);
}

module.exports = {
  PAIRING_CODE_PREFIX,
  TRANSPORT_STORAGE_KINDS,
  ONCE_LISTENER_OPTIONS,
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
  createGmAsyncStorageAdapter,
  resolveBrowserStorage,
  createRemoteHostTransport,
};
