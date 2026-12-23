'use strict';

/**
 * Vendor-neutral Plugin-Scoped KV Storage with Host-File Persistence, TTL, Batch Save & `onDidChange` (v3.4.0 — SOLID #0).
 *
 * - Strictly scoped per plugin (`storageNamespace`).
 * - Supports async `get(key)`, `getAll()`, `set(key, value, { ttlMs? })`, `setMany(entries, { ttlMs? })`,
 *   `delete(key)`, `keys()`, `clear()`, `onDidChange(cb)`, and sync `getPersistenceMode()`.
 * - On Desktop Electron, persists durably via `hostBridge.writePluginStorage` (`HOST_DATA_DIR/plugin-storage/<pluginId>.json`),
 *   making plugin storage 100% immune to `127.0.0.1:<random-port>` origin rotation restarts.
 * - On Remote Web, persists via isolated extension/userscript storage (`GM_*` / `chrome.storage.local`).
 * - Falls back cleanly to `localStorage` or in-memory storage when no host storage bridge is attached.
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { STORAGE_PERSISTENCE_MODES } = require('../../core/domain-enums');
const { safeJsonStringify } = require('../../core/primordial-json');
const { makeResolvedPromise, makeRejectedPromise, observeAsyncValue, safeResolveAndThen, shadowThenableOnResolvedValue, shadowThenableDeep } = require('./promise-safe');
const {
  _ObjectFreeze,
  _ObjectCreate,
  _ObjectKeys,
  _ArrayIsArray,
  _DateNow,
  _Number,
  _NumberNaN,
  _NumberIsFinite,
  _Error,
  _JSONParse,
  _String,
  defineSafeDataProp,
  pushSafeOwn: pushSafe,
  getOwn,
  safeFormatErrorMessage,
  reportSafeWarn,
} = require('./primordials');
const _ObjectEntries = Object.entries;
const _TextEncoder = new TextEncoder();
const _TextEncoderEncode = Function.prototype.call.bind(TextEncoder.prototype.encode);
const _TypedArrayProto = Object.getPrototypeOf(Uint8Array.prototype);
const _getTypedArrayLength = Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_TypedArrayProto, 'length').get);
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _MapClear = Function.prototype.call.bind(Map.prototype.clear);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetDelete = Function.prototype.call.bind(Set.prototype.delete);
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);

const FORBIDDEN_KEYS = (() => {
  const s = new _Set();
  _SetAdd(s, '__proto__');
  _SetAdd(s, 'constructor');
  _SetAdd(s, 'prototype');
  return s;
})();

function makeStorageRecord(v, exp) {
  const rec = _ObjectCreate(null);
  rec.v = v;
  rec.exp = exp;
  return rec;
}

function utf8ByteLength(str) {
  if (typeof str !== 'string' || str.length === 0) return 0;
  return _getTypedArrayLength(_TextEncoderEncode(_TextEncoder, str));
}

function serializeLiveBucketMap(map, now) {
  const obj = _ObjectCreate(null);
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      pushSafe(expired, k);
    } else {
      obj[k] = makeStorageRecord(rec.v, rec.exp);
    }
  });
  for (let i = 0; i < expired.length; i += 1) {
    _MapDelete(map, expired[i]);
  }
  return obj;
}

function buildProjectedStorageMap(map, patchEntries, now) {
  const projected = _ObjectCreate(null);
  const patchKeys = new _Set();
  for (let i = 0; i < patchEntries.length; i += 1) {
    _SetAdd(patchKeys, patchEntries[i].key);
  }
  _MapForEach(map, (rec, existingKey) => {
    if (_SetHas(patchKeys, existingKey) || (rec.exp !== null && rec.exp <= now)) return;
    projected[existingKey] = makeStorageRecord(rec.v, rec.exp);
  });
  for (let i = 0; i < patchEntries.length; i += 1) {
    const p = patchEntries[i];
    projected[p.key] = makeStorageRecord(p.val, p.exp);
  }
  return projected;
}

function buildProjectedMapExcludingKey(map, excludedKey, now) {
  const projected = _ObjectCreate(null);
  _MapForEach(map, (rec, existingKey) => {
    if (existingKey === excludedKey || (rec.exp !== null && rec.exp <= now)) return;
    projected[existingKey] = makeStorageRecord(rec.v, rec.exp);
  });
  return projected;
}

function collectLiveStorageKeys(map, now) {
  const out = [];
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      pushSafe(expired, k);
    } else {
      pushSafe(out, k);
    }
  });
  for (let i = 0; i < expired.length; i += 1) {
    _MapDelete(map, expired[i]);
  }
  return { keys: out, pruned: expired.length > 0 };
}

function populateMapFromObject(map, parsed) {
  if (!parsed || typeof parsed !== 'object' || _ArrayIsArray(parsed)) return;
  const now = _DateNow();
  const entries = _ObjectEntries(parsed);
  for (let i = 0; i < entries.length; i += 1) {
    const k = entries[i][0];
    const rec = entries[i][1];
    if (_SetHas(FORBIDDEN_KEYS, k) || !rec || typeof rec !== 'object' || _ArrayIsArray(rec)) continue;
    const rawExp = getOwn(rec, 'exp');
    let safeExp = null;
    if (rawExp !== undefined && rawExp !== null) {
      if (typeof rawExp !== 'number' || !_NumberIsFinite(rawExp) || rawExp <= now) continue;
      safeExp = rawExp;
    }
    _MapSet(map, k, makeStorageRecord(sanitizeBusPayload(getOwn(rec, 'v')), safeExp));
  }
}

/**
 * Creates and returns a configured storage v3 instance.
 *
 * @param {Record<string, unknown>} win
 * @param {{ namespacePrefix?: string, getHostBridge?: unknown | null, onError?: ((pluginId: string, detail: string) => void) | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createStorageV3(win, options) {
  const rawPrefix = getOwn(options, 'namespacePrefix');
  const namespacePrefix = typeof rawPrefix === 'string' && rawPrefix ? rawPrefix : 'ag-v3-storage';
  const rawGetHostBridge = getOwn(options, 'getHostBridge');
  const getHostBridge = typeof rawGetHostBridge === 'function' ? rawGetHostBridge : null;
  const rawOnError = getOwn(options, 'onError');
  const onError = typeof rawOnError === 'function' ? rawOnError : null;
  const buckets = new _Map(); // pluginId -> { map: Map<k, { v, exp }>, listeners: Set<fn>, storageKey, hydratedFromHost }

  function activeHostBridge() {
    if (typeof getHostBridge !== 'function') return null;
    try {
      return getHostBridge() || null;
    } catch (_e) {
      reportSafeWarn('storage-v3:activeHostBridge', _e);
      return null;
    }
  }

  function hasHostStorageWriter() {
    const hb = activeHostBridge();
    return !!(hb && typeof hb.writePluginStorage === 'function');
  }

  function resolveBackingStore() {
    try {
      if (win && win.localStorage && typeof win.localStorage.getItem === 'function') {
        return win.localStorage;
      }
    } catch (_e) {
      reportSafeWarn('storage-v3:resolveBackingStore', _e);
      return null;
    }
    return null;
  }

  function safeFormatErrorText(err) {
    if (err && typeof err === 'object') {
      const msg = getOwn(err, 'message');
      if (typeof msg === 'string' && msg) return msg;
    }
    try {
      return _String(err);
    } catch (_fmtErr) {
      reportSafeWarn('storage-v3:safeFormatErrorText', _fmtErr);
      return '[unstringifiable_error]';
    }
  }

  function resolvePersistenceMode() {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      if (typeof hb.getStoragePersistenceMode === 'function') {
        try {
          const mode = hb.getStoragePersistenceMode();
          if (typeof mode === 'string' && mode) return mode;
        } catch (err) {
          if (typeof onError === 'function') onError('storage', `persistence_mode_failed: ${safeFormatErrorText(err)}`);
        }
      }
      return STORAGE_PERSISTENCE_MODES.HOST_FILE;
    }
    return resolveBackingStore() ? STORAGE_PERSISTENCE_MODES.LOCAL_STORAGE : STORAGE_PERSISTENCE_MODES.MEMORY;
  }

  function getBucket(pluginId, customNamespace) {
    let bucket = _MapGet(buckets, pluginId);
    if (bucket) return bucket;
    const ns = typeof customNamespace === 'string' && customNamespace ? customNamespace : pluginId;
    const storageKey = `${namespacePrefix}:${ns}`;
    const map = new _Map();
    if (!hasHostStorageWriter()) {
      const store = resolveBackingStore();
      if (store) {
        try {
          const raw = store.getItem(storageKey);
          if (raw) populateMapFromObject(map, _JSONParse(raw));
        } catch (err) {
          if (typeof onError === 'function') {
            onError(pluginId, `storage_hydrate_parse_failed: ${safeFormatErrorText(err)}`);
          }
        }
      }
    }
    bucket = {
      map,
      listeners: new _Set(),
      storageKey,
      hydratedFromHost: false,
      queue: makeResolvedPromise(undefined),
    };
    _MapSet(buckets, pluginId, bucket);
    return bucket;
  }

  function hydrateBucket(pluginId, snapshotObj, customNamespace = null) {
    if (typeof pluginId !== 'string' || !pluginId) return false;
    const bucket = getBucket(pluginId, customNamespace);
    if (snapshotObj && typeof snapshotObj === 'object' && !_ArrayIsArray(snapshotObj)) {
      _MapClear(bucket.map);
      populateMapFromObject(bucket.map, snapshotObj);
      bucket.hydratedFromHost = true;
      return true;
    }
    return false;
  }

  function persistRawJsonLocal(pluginId, bucket, rawJson) {
    const store = resolveBackingStore();
    if (!store) return false;
    try {
      store.setItem(bucket.storageKey, rawJson);
      return true;
    } catch (err) {
      if (typeof onError === 'function') {
        onError(pluginId, `storage_local_write_failed: ${safeFormatErrorText(err)}`);
      }
      return false;
    }
  }

  function persistRawJsonDurable(pluginId, bucket, rawJson, returnValue) {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      return safeResolveAndThen(hb.writePluginStorage(pluginId, rawJson), (res) => {
        if (!res || getOwn(res, 'ok') !== true) {
          throw new _Error((res && getOwn(res, 'reason')) || 'ERR_STORAGE_WRITE_FAILED');
        }
        return returnValue;
      });
    }
    const store = resolveBackingStore();
    if (!store) {
      return makeResolvedPromise(returnValue);
    }
    if (!persistRawJsonLocal(pluginId, bucket, rawJson)) {
      return makeRejectedPromise(new _Error('ERR_STORAGE_WRITE_FAILED'));
    }
    return makeResolvedPromise(returnValue);
  }

  function persistBucketDurable(pluginId, bucket, returnValue) {
    const obj = serializeLiveBucketMap(bucket.map, _DateNow());
    const rawJson = safeJsonStringify(obj) || '{}';
    return persistRawJsonDurable(pluginId, bucket, rawJson, returnValue);
  }

  function enqueueBucketOp(bucket, fn) {
    const run = () => {
      try {
        return makeResolvedPromise(fn());
      } catch (err) {
        return makeRejectedPromise(err);
      }
    };
    const nextP = safeResolveAndThen(bucket.queue, run, run);
    bucket.queue = safeResolveAndThen(
      nextP,
      () => undefined,
      () => undefined
    );
    return nextP;
  }

  function buildSafeChangeEvent(key, oldValue, newValue) {
    const ev = {};
    defineSafeDataProp(ev, 'key', key);
    defineSafeDataProp(ev, 'oldValue', oldValue === undefined ? undefined : shadowThenableDeep(oldValue));
    defineSafeDataProp(ev, 'newValue', newValue === undefined ? undefined : shadowThenableDeep(newValue));
    return _ObjectFreeze(shadowThenableOnResolvedValue(ev));
  }

  function emitChange(bucket, change) {
    const cbs = [];
    _SetForEach(bucket.listeners, (cb) => {
      pushSafe(cbs, cb);
    });
    for (let i = 0; i < cbs.length; i += 1) {
      try {
        const ret = cbs[i](change);
        observeAsyncValue(ret, undefined, (err) => {
          if (typeof onError === 'function') {
            onError(bucket.storageKey, `storage_listener_failed: ${safeFormatErrorMessage(err)}`);
          }
          return undefined;
        });
      } catch (err) {
        if (typeof onError === 'function') {
          onError(bucket.storageKey, `storage_listener_failed: ${safeFormatErrorMessage(err)}`);
        }
      }
    }
  }

  function createPluginStorage(pluginId, opts) {
    const rawNamespace = getOwn(opts, 'namespace');
    const namespace = rawNamespace !== undefined ? rawNamespace : null;
    const rawMaxBytes = getOwn(opts, 'maxBytes');
    const maxBytes = typeof rawMaxBytes === 'number' && _NumberIsFinite(rawMaxBytes) && rawMaxBytes > 0 ? rawMaxBytes : 65536;
    const rawAssertActive = getOwn(opts, 'assertActive');
    const assertActive = typeof rawAssertActive === 'function' ? rawAssertActive : () => {};
    const rawRegisterDisposer = getOwn(opts, 'registerDisposer');
    const registerDisposer = typeof rawRegisterDisposer === 'function' ? rawRegisterDisposer : () => {};
    const rawUnregisterDisposer = getOwn(opts, 'unregisterDisposer');
    const unregisterDisposer = typeof rawUnregisterDisposer === 'function' ? rawUnregisterDisposer : () => {};
    const bucket = getBucket(pluginId, namespace);

    function runStorageOp(fn) {
      try {
        assertActive();
        return makeResolvedPromise(fn());
      } catch (err) {
        return makeRejectedPromise(err);
      }
    }

    function runSerializedWriteOp(fn) {
      return enqueueBucketOp(bucket, () => {
        assertActive();
        return fn();
      });
    }

    function assertValidKey(key) {
      if (typeof key !== 'string' || !key || _SetHas(FORBIDDEN_KEYS, key)) {
        throw new _Error('ERR_INVALID_STORAGE_KEY');
      }
    }

    function pruneExpiredKeys(now) {
      const expired = [];
      _MapForEach(bucket.map, (rec, k) => {
        if (rec.exp !== null && rec.exp <= now) {
          pushSafe(expired, k);
        }
      });
      for (let i = 0; i < expired.length; i += 1) {
        _MapDelete(bucket.map, expired[i]);
      }
    }

    function persistExpiryCleanup(returnValue) {
      return runSerializedWriteOp(() => {
        pruneExpiredKeys(_DateNow());
        return persistBucketDurable(pluginId, bucket, returnValue);
      });
    }

    function applyBatchWriteCore(rawEntries, opts = {}) {
      const rawTtl = getOwn(opts, 'ttlMs');
      const coercedTtl = rawTtl === undefined || rawTtl === null ? _NumberNaN : _Number(rawTtl);
      const ttlMs = _NumberIsFinite(coercedTtl) && coercedTtl > 0 ? coercedTtl : null;
      const now = _DateNow();
      const exp = ttlMs ? now + ttlMs : null;
      const normalized = [];
      for (let i = 0; i < rawEntries.length; i += 1) {
        const pair = rawEntries[i];
        const key = pair[0];
        assertValidKey(key);
        const cleanVal = sanitizeBusPayload(pair[1]);
        const serialized = safeJsonStringify(cleanVal);
        if (serialized && utf8ByteLength(serialized) > maxBytes) {
          throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
        }
        const entry = _ObjectCreate(null);
        entry.key = key;
        entry.val = cleanVal;
        entry.exp = exp;
        pushSafe(normalized, entry);
      }
      const projected = buildProjectedStorageMap(bucket.map, normalized, now);
      const totalSerialized = safeJsonStringify(projected) || '{}';
      if (utf8ByteLength(totalSerialized) > maxBytes) {
        throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
      }

      const changes = [];
      for (let i = 0; i < normalized.length; i += 1) {
        const item = normalized[i];
        const prevRec = _MapGet(bucket.map, item.key);
        const oldValue =
          prevRec && (prevRec.exp === null || prevRec.exp > now) ? sanitizeBusPayload(prevRec.v) : undefined;
        pushSafe(changes, buildSafeChangeEvent(item.key, oldValue, sanitizeBusPayload(item.val)));
      }

      return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, totalSerialized, true), () => {
        pruneExpiredKeys(now);
        for (let i = 0; i < normalized.length; i += 1) {
          const item = normalized[i];
          _MapSet(bucket.map, item.key, makeStorageRecord(item.val, item.exp));
        }
        for (let i = 0; i < changes.length; i += 1) {
          emitChange(bucket, changes[i]);
        }
        return true;
      });
    }

    return _ObjectFreeze({
      get(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const rec = _MapGet(bucket.map, key);
          if (!rec) return undefined;
          if (rec.exp !== null && rec.exp <= _DateNow()) {
            _MapDelete(bucket.map, key);
            return persistExpiryCleanup(undefined);
          }
          return shadowThenableDeep(sanitizeBusPayload(rec.v));
        });
      },

      getAll() {
        return runStorageOp(() => {
          const now = _DateNow();
          const out = {};
          const expired = [];
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              pushSafe(expired, k);
            } else {
              defineSafeDataProp(out, k, shadowThenableDeep(sanitizeBusPayload(rec.v)));
            }
          });
          const guardedOut = shadowThenableOnResolvedValue(out);
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistExpiryCleanup(guardedOut);
          }
          return guardedOut;
        });
      },

      set(key, value, opts = {}) {
        return runSerializedWriteOp(() => {
          const pair = [];
          pushSafe(pair, key);
          pushSafe(pair, value);
          const pairs = [];
          pushSafe(pairs, pair);
          return applyBatchWriteCore(pairs, opts);
        });
      },

      setMany(entriesObj, opts = {}) {
        return runSerializedWriteOp(() => {
          if (!entriesObj || typeof entriesObj !== 'object' || _ArrayIsArray(entriesObj)) {
            throw new _Error('ERR_INVALID_STORAGE_ENTRIES');
          }
          const keys = _ObjectKeys(entriesObj);
          const pairs = [];
          for (let i = 0; i < keys.length; i += 1) {
            const pair = [];
            pushSafe(pair, keys[i]);
            pushSafe(pair, getOwn(entriesObj, keys[i]));
            pushSafe(pairs, pair);
          }
          return applyBatchWriteCore(pairs, opts);
        });
      },

      delete(key) {
        return runSerializedWriteOp(() => {
          assertValidKey(key);
          const now = _DateNow();
          const prev = _MapGet(bucket.map, key);
          if (!prev) {
            return false;
          }
          const projected = buildProjectedMapExcludingKey(bucket.map, key, now);
          const rawJson = safeJsonStringify(projected) || '{}';
          const change = buildSafeChangeEvent(
            key,
            prev.exp === null || prev.exp > now ? sanitizeBusPayload(prev.v) : undefined,
            undefined
          );
          return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, rawJson, true), () => {
            pruneExpiredKeys(now);
            _MapDelete(bucket.map, key);
            emitChange(bucket, change);
            return true;
          });
        });
      },

      keys() {
        return runStorageOp(() => {
          const { keys, pruned } = collectLiveStorageKeys(bucket.map, _DateNow());
          const guardedKeys = shadowThenableOnResolvedValue(keys);
          if (pruned) return persistExpiryCleanup(guardedKeys);
          return guardedKeys;
        });
      },

      clear() {
        return runSerializedWriteOp(() => {
          const change = buildSafeChangeEvent('*', undefined, undefined);
          return safeResolveAndThen(persistRawJsonDurable(pluginId, bucket, '{}', undefined), () => {
            _MapClear(bucket.map);
            emitChange(bucket, change);
            return undefined;
          });
        });
      },

      getPersistenceMode() {
        assertActive();
        return resolvePersistenceMode();
      },

      has(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const rec = _MapGet(bucket.map, key);
          if (!rec) return false;
          if (rec.exp !== null && rec.exp <= _DateNow()) {
            _MapDelete(bucket.map, key);
            return persistExpiryCleanup(false);
          }
          return true;
        });
      },

      getQuota() {
        return runStorageOp(() => {
          const now = _DateNow();
          const expired = [];
          const liveObj = _ObjectCreate(null);
          let keyCount = 0;
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              pushSafe(expired, k);
            } else {
              liveObj[k] = makeStorageRecord(rec.v, rec.exp);
              keyCount += 1;
            }
          });
          const serialized = safeJsonStringify(liveObj) || '{}';
          const usedBytes = utf8ByteLength(serialized);
          const remainingBytes = usedBytes >= maxBytes ? 0 : maxBytes - usedBytes;
          const summary = {};
          defineSafeDataProp(summary, 'usedBytes', usedBytes);
          defineSafeDataProp(summary, 'maxBytes', maxBytes);
          defineSafeDataProp(summary, 'remainingBytes', remainingBytes);
          defineSafeDataProp(summary, 'keyCount', keyCount);
          const guardedSummary = shadowThenableOnResolvedValue(summary);
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistExpiryCleanup(guardedSummary);
          }
          return guardedSummary;
        });
      },

      compareAndSet(key, expectedValue, nextValue, opts = {}) {
        return runSerializedWriteOp(() => {
          assertValidKey(key);
          const now = _DateNow();
          const rec = _MapGet(bucket.map, key);
          let currentLive = undefined;
          if (rec) {
            if (rec.exp !== null && rec.exp <= now) {
              _MapDelete(bucket.map, key);
            } else {
              currentLive = sanitizeBusPayload(rec.v);
            }
          }
          const cleanExpected = expectedValue === undefined ? undefined : sanitizeBusPayload(expectedValue);
          const curJson = currentLive === undefined ? undefined : safeJsonStringify(currentLive);
          const expJson = cleanExpected === undefined ? undefined : safeJsonStringify(cleanExpected);
          if (curJson !== expJson) {
            throw new _Error('ERR_STORAGE_CONFLICT');
          }
          const pair = [];
          pushSafe(pair, key);
          pushSafe(pair, nextValue);
          const pairs = [];
          pushSafe(pairs, pair);
          return applyBatchWriteCore(pairs, opts);
        });
      },

      onDidChange(cb) {
        assertActive();
        if (typeof cb !== 'function') throw new _Error('ERR_INVALID_STORAGE_LISTENER');
        _SetAdd(bucket.listeners, cb);
        const unsub = () => {
          _SetDelete(bucket.listeners, cb);
          unregisterDisposer(unsub);
        };
        registerDisposer(unsub);
        return unsub;
      },
    });
  }

  function disposePlugin(pluginId) {
    const bucket = _MapGet(buckets, pluginId);
    if (bucket) {
      _SetClear(bucket.listeners);
    }
  }

  return _ObjectFreeze({
    hydrateBucket,
    createPluginStorage,
    disposePlugin,
  });
}

module.exports = {
  createStorageV3,
};
