'use strict';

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

function sanitizeTransportReason(rawReason, status) {
  if (typeof rawReason === 'string' && isStrictDiagnosticCode(rawReason)) {
    return rawReason;
  }
  const code = Number(status) || 0;
  return code >= 100 && code <= 599 ? `ERR_REMOTE_BRIDGE_HTTP_${code}` : 'ERR_REMOTE_REQUEST_FAILED';
}

function attachTransportDiagnostic(obj, httpStatus = null) {
  if (!obj || typeof obj !== 'object' || obj.ok !== false) return obj;
  const diag =
    obj.diagnostic && typeof obj.diagnostic === 'object'
      ? obj.diagnostic
      : normalizeHostDiagnostic({ code: obj.reason || obj.hostRefreshReason, httpStatus });
  const out = { ...obj, diagnostic: diag };
  if (out.hostRefreshed === false && out.hostRefreshReason && !out.hostRefreshDiagnostic) {
    out.hostRefreshDiagnostic = normalizeHostDiagnostic({ code: out.hostRefreshReason, httpStatus });
  }
  return out;
}

const _FunctionCall = Function.prototype.call;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ArrayIsArray = Array.isArray;
const _JsonParse = JSON.parse;
const _Set = Set;
const _SetHas = _FunctionCall.bind(Set.prototype.has);
const _SetAdd = _FunctionCall.bind(Set.prototype.add);

const PAIRING_CODE_PREFIX = 'ag-bridge-v1:';
const DANGEROUS_KEYS = new _Set();
_SetAdd(DANGEROUS_KEYS, '__proto__');
_SetAdd(DANGEROUS_KEYS, 'constructor');
_SetAdd(DANGEROUS_KEYS, 'prototype');
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function pushOwnSlot(arr, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

function hasDangerousProtoKey(value) {
  if (!value || typeof value !== 'object') return false;
  const stack = [];
  pushOwnSlot(stack, value);
  let sp = 1;
  const seen = new _Set();
  while (sp > 0) {
    sp -= 1;
    const cur = _ObjectHasOwn(stack, sp) ? stack[sp] : null;
    if (!cur || typeof cur !== 'object' || _SetHas(seen, cur)) continue;
    _SetAdd(seen, cur);
    if (_ArrayIsArray(cur)) {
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
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(padLen);

  const bytes = [];
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < padded.length; i += 1) {
    const ch = padded[i];
    if (ch === '=') break;
    const val = BASE64_ALPHABET.indexOf(ch);
    if (val === -1) return null;
    buffer = (buffer << 6) | val;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >>> bits) & 0xff);
    }
  }
  const u8 = new Uint8Array(bytes);
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(u8);
  }
  let out = '';
  for (let i = 0; i < u8.length; i += 1) {
    out += String.fromCharCode(u8[i]);
  }
  try {
    return decodeURIComponent(escape(out));
  } catch (_err) {
    return out;
  }
}

function normalizeBridgeBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  const trimmed = rawUrl.trim();
  if (!validateRawUrlSyntax(trimmed).ok) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_err) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_URL' };
  }
  if (parsed.protocol === 'http:') {
    const h = String(parsed.hostname || '').toLowerCase();
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED' };
    }
  } else if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_HTTPS_REQUIRED' };
  }
  let baseUrl = parsed.href;
  while (baseUrl.endsWith('/')) {
    baseUrl = baseUrl.slice(0, -1);
  }
  return { ok: true, baseUrl };
}

function parsePairingCode(rawCode) {
  if (typeof rawCode !== 'string') {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(PAIRING_CODE_PREFIX)) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const encoded = trimmed.slice(PAIRING_CODE_PREFIX.length);
  if (!encoded || encoded.length > 4096) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const decoded = decodeBase64UrlToUtf8(encoded);
  const parsed = parseSafeJsonObject(decoded);
  if (!parsed || parsed.v !== 1) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const urlCheck = normalizeBridgeBaseUrl(parsed.url);
  if (!urlCheck.ok) {
    return { ok: false, reason: urlCheck.reason };
  }
  const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
  if (token.length < 32 || token.length > 256 || /\s/.test(token)) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE_TOKEN' };
  }
  return { ok: true, baseUrl: urlCheck.baseUrl, token };
}

function createMemoryStorageFallback() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(String(k), String(v));
    },
    removeItem(k) {
      map.delete(String(k));
    },
  };
}

function createChromeLocalStorageAdapter(storageArea) {
  const cache = new Map();
  return {
    async hydrateKey(k) {
      const key = String(k);
      try {
        const res = await new _Promise((resolve) => {
          try {
            const ret = storageArea.get([key], (items) => resolve(items || {}));
            if (ret && typeof ret.then === 'function') {
              ret.then((items) => resolve(items || {}), () => resolve({}));
            }
          } catch (_err) {
            resolve({});
          }
        });
        const val = res && Object.prototype.hasOwnProperty.call(res, key) ? res[key] : null;
        if (val === undefined || val === null) {
          cache.delete(key);
          return null;
        }
        const s = String(val);
        cache.set(key, s);
        return s;
      } catch (_e) {
        return null;
      }
    },
    getItem(k) {
      return cache.has(String(k)) ? cache.get(String(k)) : null;
    },
    setItem(k, v) {
      const key = String(k);
      const val = String(v);
      cache.set(key, val);
      try {
        const r = storageArea.set({ [key]: val });
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {}
    },
    removeItem(k) {
      const key = String(k);
      cache.delete(key);
      try {
        const r = storageArea.remove([key]);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {}
    },
  };
}

function detectChromeLocalStorage(win) {
  const candidates = [
    win && win.chrome && win.chrome.storage && win.chrome.storage.local,
    win && win.browser && win.browser.storage && win.browser.storage.local,
    typeof globalThis !== 'undefined' && globalThis.chrome && globalThis.chrome.storage && globalThis.chrome.storage.local,
    typeof globalThis !== 'undefined' && globalThis.browser && globalThis.browser.storage && globalThis.browser.storage.local,
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    const area = candidates[i];
    if (area && typeof area.get === 'function' && typeof area.set === 'function' && typeof area.remove === 'function') {
      return area;
    }
  }
  return null;
}

function detectSyncGmApi(win, capturedGm = null) {
  const getFn =
    (capturedGm && typeof capturedGm.GM_getValue === 'function' && capturedGm.GM_getValue) ||
    (win && typeof win.GM_getValue === 'function' && win.GM_getValue) ||
    (typeof globalThis !== 'undefined' && typeof globalThis.GM_getValue === 'function' && globalThis.GM_getValue) ||
    (typeof GM_getValue === 'function' ? GM_getValue : null);
  const setFn =
    (capturedGm && typeof capturedGm.GM_setValue === 'function' && capturedGm.GM_setValue) ||
    (win && typeof win.GM_setValue === 'function' && win.GM_setValue) ||
    (typeof globalThis !== 'undefined' && typeof globalThis.GM_setValue === 'function' && globalThis.GM_setValue) ||
    (typeof GM_setValue === 'function' ? GM_setValue : null);
  const delFn =
    (capturedGm && typeof capturedGm.GM_deleteValue === 'function' && capturedGm.GM_deleteValue) ||
    (win && typeof win.GM_deleteValue === 'function' && win.GM_deleteValue) ||
    (typeof globalThis !== 'undefined' && typeof globalThis.GM_deleteValue === 'function' && globalThis.GM_deleteValue) ||
    (typeof GM_deleteValue === 'function' ? GM_deleteValue : null);
  if (typeof getFn === 'function' && typeof setFn === 'function') {
    return { getFn, setFn, delFn };
  }
  return null;
}

function detectAsyncGmApi(win, capturedGm = null) {
  const gmObj =
    (capturedGm && capturedGm.GM && typeof capturedGm.GM === 'object' && capturedGm.GM) ||
    (win && win.GM && typeof win.GM === 'object' && win.GM) ||
    (typeof globalThis !== 'undefined' && globalThis.GM && typeof globalThis.GM === 'object' && globalThis.GM) ||
    (typeof GM !== 'undefined' && GM && typeof GM === 'object' ? GM : null);
  if (gmObj && typeof gmObj.getValue === 'function' && typeof gmObj.setValue === 'function') {
    return gmObj;
  }
  return null;
}

function createGmSyncStorageAdapter({ getFn, setFn, delFn }) {
  return {
    getItem(k) {
      const val = getFn(String(k), null);
      if (val === undefined || val === null) return null;
      return typeof val === 'string' ? val : String(val);
    },
    setItem(k, v) {
      setFn(String(k), String(v));
    },
    removeItem(k) {
      if (typeof delFn === 'function') delFn(String(k));
      else setFn(String(k), null);
    },
  };
}

function createGmAsyncStorageAdapter(gmObj) {
  const cache = new Map();
  return {
    async hydrateKey(k) {
      const key = String(k);
      try {
        const val = await gmObj.getValue(key, null);
        if (val === undefined || val === null) {
          cache.delete(key);
          return null;
        }
        const strVal = typeof val === 'string' ? val : String(val);
        cache.set(key, strVal);
        return strVal;
      } catch (_e) {
        return null;
      }
    },
    getItem(k) {
      const key = String(k);
      return cache.has(key) ? cache.get(key) : null;
    },
    setItem(k, v) {
      const key = String(k);
      const val = String(v);
      cache.set(key, val);
      try {
        const r = gmObj.setValue(key, val);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {
        // Keep in-memory cache coherent if async write rejects.
      }
    },
    removeItem(k) {
      const key = String(k);
      cache.delete(key);
      try {
        const r = typeof gmObj.deleteValue === 'function' ? gmObj.deleteValue(key) : gmObj.setValue(key, null);
        if (r && typeof r.catch === 'function') r.catch(() => {});
      } catch (_e) {
        // Best-effort async delete.
      }
    },
  };
}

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
  // SEC-03: NEVER persist Bearer tokens into page-shared window.localStorage.
  // Fail closed to ephemeral in-memory storage when neither GM_* nor chrome.storage.local is available.
  return resolveBrowserStorage(storage, win, { allowLocalStorage: false, capturedGm }).store;
}

function createRemoteHostTransport({
  win = null,
  storage = null,
  storageNamespace = 'remote-addon-host:v2',
  fetchFn = null,
  gmXhrFn = null,
  capturedGm = null,
  timeoutMs = 15000,
} = {}) {
  const store = resolveTransportStorage(storage, win, capturedGm);
  const storageKey = `${storageNamespace}:__host__:remote-bridge-config`;
  const listeners = new Set();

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
      const urlCheck = normalizeBridgeBaseUrl(parsed.baseUrl);
      const tok = typeof parsed.token === 'string' ? parsed.token.trim() : '';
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
      store.setItem(storageKey, JSON.stringify({ v: 1, baseUrl: nextBaseUrl, token: nextToken }));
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
    return Object.freeze({
      configured: Boolean(baseUrl && token),
      connected: Boolean(connected),
      baseUrl: baseUrl || null,
      hostVersion,
      buildSha8,
      activePlugins: activePlugins.slice(),
      lastCheckedAt,
      lastError,
    });
  }

  function notifyListeners() {
    const snap = getStatus();
    const list = Array.from(listeners);
    for (let i = 0; i < list.length; i += 1) {
      try {
        list[i](snap);
      } catch (_err) {}
    }
  }

  function detectGmXhr() {
    if (typeof gmXhrFn === 'function') return gmXhrFn;
    if (capturedGm && typeof capturedGm.GM_xmlhttpRequest === 'function') return capturedGm.GM_xmlhttpRequest;
    if (capturedGm && capturedGm.GM && typeof capturedGm.GM.xmlHttpRequest === 'function') {
      return capturedGm.GM.xmlHttpRequest;
    }
    if (win && typeof win.GM_xmlhttpRequest === 'function') return win.GM_xmlhttpRequest;
    if (typeof globalThis !== 'undefined' && typeof globalThis.GM_xmlhttpRequest === 'function') {
      return globalThis.GM_xmlhttpRequest;
    }
    if (win && win.GM && typeof win.GM.xmlHttpRequest === 'function') return win.GM.xmlHttpRequest;
    return null;
  }

  function detectFetch() {
    if (typeof fetchFn === 'function') return fetchFn;
    if (win && typeof win.fetch === 'function') return win.fetch.bind(win);
    if (typeof globalThis !== 'undefined' && typeof globalThis.fetch === 'function') {
      return globalThis.fetch.bind(globalThis);
    }
    return null;
  }

  async function requestJson(method, routePath, bodyObj, overrideCreds = null, extraOpts = {}) {
    const activeBase = overrideCreds ? overrideCreds.baseUrl : baseUrl;
    const activeToken = overrideCreds ? overrideCreds.token : token;
    if (!activeBase || !activeToken) {
      return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_HOST_NOT_CONFIGURED', data: null });
    }
    const extSignal = extraOpts && extraOpts.signal && typeof extraOpts.signal === 'object' ? extraOpts.signal : null;
    if (extSignal && extSignal.aborted) {
      return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_NET_ABORTED', aborted: true, data: null });
    }
    const targetUrl = `${activeBase}${routePath}`;
    const headers = {
      Authorization: `Bearer ${activeToken}`,
    };
    let serializedBody = undefined;
    if (method !== 'GET' && method !== 'HEAD') {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(bodyObj || {});
    }

    const activeFetch = detectFetch();
    const activeGmXhr = detectGmXhr();

    // Prefer injected fetchFn when explicitly provided (unit tests), else prefer GM_xmlhttpRequest when available, else standard CORS fetch
    if (typeof fetchFn === 'function' || (!activeGmXhr && activeFetch)) {
      if (!activeFetch) {
        return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null });
      }
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      let extAborted = Boolean(extSignal && extSignal.aborted);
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
        const resp = await activeFetch(targetUrl, {
          method,
          headers,
          body: serializedBody,
          mode: 'cors',
          credentials: 'omit',
          ...(controller ? { signal: controller.signal } : {}),
        });
        const text = typeof resp.text === 'function' ? await resp.text() : '';
        const parsed = parseSafeJsonObject(text);
        if (!resp.ok) {
          const status = Number(resp.status) || 0;
          const safeReason = sanitizeTransportReason(parsed && parsed.reason, status);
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
        return { ok: true, status: Number(resp.status) || 200, reason: null, data: parsed || {} };
      } catch (err) {
        if (extAborted || (extSignal && extSignal.aborted)) {
          return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_NET_ABORTED', aborted: true, data: null });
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
            finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_NET_ABORTED', aborted: true, data: null }));
          };
          extSignal.addEventListener('abort', onExtAbort, { once: true });
        }
        try {
          xhrHandle = activeGmXhr({
            method,
            url: targetUrl,
            headers,
            data: serializedBody,
            anonymous: true,
            timeout: timeoutMs,
            onload(resp) {
              const status = Number(resp && resp.status) || 0;
              const parsed = parseSafeJsonObject(String((resp && resp.responseText) || ''));
              if (status < 200 || status >= 300) {
                const safeReason = sanitizeTransportReason(parsed && parsed.reason, status);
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
            },
            onerror() {
              finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_UNREACHABLE', data: null }));
            },
            ontimeout() {
              finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_TIMEOUT', data: null }));
            },
          });
        } catch (_err) {
          finish(attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_BRIDGE_UNREACHABLE', data: null }));
        }
      }));
    }

    return attachTransportDiagnostic({ ok: false, status: 0, reason: 'ERR_REMOTE_TRANSPORT_UNAVAILABLE', data: null });
  }

  async function ping(overrideCreds = null) {
    const res = await requestJson('GET', '/v1/ping', null, overrideCreds);
    const nowIso = new Date().toISOString();
    if (!overrideCreds) {
      lastCheckedAt = nowIso;
    }
    if (res.ok && res.data && res.data.ok === true) {
      if (!overrideCreds) {
        connected = true;
        hostVersion = typeof res.data.hostVersion === 'string' ? res.data.hostVersion : null;
        buildSha8 = typeof res.data.buildSha8 === 'string' ? res.data.buildSha8 : null;
        activePlugins = Array.isArray(res.data.activePlugins) ? res.data.activePlugins.slice() : [];
        lastError = null;
        notifyListeners();
      }
      return { ok: true, reason: null, data: res.data };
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
    const cleanToken = typeof rawToken === 'string' ? rawToken.trim() : '';
    if (cleanToken.length < 32 || cleanToken.length > 256 || /\s/.test(cleanToken)) {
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
    activePlugins = Array.isArray(checkRes.data.activePlugins) ? checkRes.data.activePlugins.slice() : [];
    lastCheckedAt = new Date().toISOString();
    lastError = null;
    persistConfig(baseUrl, token);
    notifyListeners();
    return { ok: true, reason: null, status: getStatus() };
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
    lastCheckedAt = new Date().toISOString();
    clearStoredConfig();
    notifyListeners();
    return { ok: true, status: getStatus() };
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
        status: 'unavailable',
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
        status: 'error',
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
    const payload = { pluginId, scopeId, rawJson };
    if (opts && typeof opts === 'object' && Object.prototype.hasOwnProperty.call(opts, 'expectedSha256')) {
      payload.expectedSha256 = opts.expectedSha256;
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
    const payload = { pluginId, scopeId };
    if (opts && typeof opts === 'object') {
      if (typeof opts.backupFileName === 'string' && opts.backupFileName) {
        payload.backupFileName = opts.backupFileName;
      }
      if (Object.prototype.hasOwnProperty.call(opts, 'expectedSha256') && opts.expectedSha256 !== undefined) {
        payload.expectedSha256 = opts.expectedSha256;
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
    const safeInit = init && typeof init === 'object' ? init : {};
    if (safeInit.signal && safeInit.signal.aborted) {
      return attachTransportDiagnostic({ ok: false, reason: 'ERR_NET_ABORTED', aborted: true });
    }
    const reqBody = {
      pluginId,
      url: String(url || ''),
      method: typeof safeInit.method === 'string' ? safeInit.method : 'GET',
      headers: safeInit.headers && typeof safeInit.headers === 'object' ? safeInit.headers : {},
      body: typeof safeInit.body === 'string' ? safeInit.body : null,
      timeoutMs: Number.isFinite(Number(safeInit.timeoutMs)) ? Number(safeInit.timeoutMs) : undefined,
    };
    if (safeInit.secretHeaders && typeof safeInit.secretHeaders === 'object' && !Array.isArray(safeInit.secretHeaders)) {
      reqBody.secretHeaders = safeInit.secretHeaders;
    }
    const res = await requestJson('POST', '/v1/net/fetch', reqBody, null, { signal: safeInit.signal });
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
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }

  loadStoredConfig();

  return Object.freeze({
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
    isConnected: () => Boolean(connected),
    onStatusChange,
  });
}

module.exports = {
  PAIRING_CODE_PREFIX,
  hasDangerousProtoKey,
  normalizeBridgeBaseUrl,
  parsePairingCode,
  createMemoryStorageFallback,
  detectChromeLocalStorage,
  createChromeLocalStorageAdapter,
  resolveBrowserStorage,
  createRemoteHostTransport,
};
