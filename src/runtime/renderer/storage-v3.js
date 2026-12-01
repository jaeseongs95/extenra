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
const { makeResolvedPromise, makeRejectedPromise, safeResolveAndThen } = require('./promise-safe');

const _ObjectFreeze = Object.freeze;
const _ObjectEntries = Object.entries;
const _ObjectKeys = Object.keys;
const _ArrayIsArray = Array.isArray;
const _DateNow = Date.now;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _Error = Error;
const _JSONStringify = JSON.stringify;
const _JSONParse = JSON.parse;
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

const FORBIDDEN_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);

function serializeLiveBucketMap(map, now) {
  const obj = {};
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      expired[expired.length] = k;
    } else {
      obj[k] = rec;
    }
  });
  for (let i = 0; i < expired.length; i += 1) {
    _MapDelete(map, expired[i]);
  }
  return obj;
}

function buildProjectedStorageMap(map, patchEntries, now) {
  const projected = {};
  const patchKeys = new _Set();
  for (let i = 0; i < patchEntries.length; i += 1) {
    _SetAdd(patchKeys, patchEntries[i].key);
  }
  _MapForEach(map, (rec, existingKey) => {
    if (_SetHas(patchKeys, existingKey) || (rec.exp !== null && rec.exp <= now)) return;
    projected[existingKey] = rec;
  });
  for (let i = 0; i < patchEntries.length; i += 1) {
    const p = patchEntries[i];
    projected[p.key] = { v: p.val, exp: p.exp };
  }
  return projected;
}

function collectLiveStorageKeys(map, now) {
  const out = [];
  const expired = [];
  _MapForEach(map, (rec, k) => {
    if (rec.exp !== null && rec.exp <= now) {
      expired[expired.length] = k;
    } else {
      out[out.length] = k;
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
    if (typeof rec.exp === 'number' && rec.exp <= now) continue;
    _MapSet(map, k, { v: sanitizeBusPayload(rec.v), exp: typeof rec.exp === 'number' ? rec.exp : null });
  }
}

function createStorageV3(win, { namespacePrefix = 'ag-v3-storage', getHostBridge = null } = {}) {
  const buckets = new _Map(); // pluginId -> { map: Map<k, { v, exp }>, listeners: Set<fn>, storageKey, hydratedFromHost }

  function activeHostBridge() {
    if (typeof getHostBridge !== 'function') return null;
    try {
      return getHostBridge() || null;
    } catch (_e) {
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
    } catch (_e) {}
    return null;
  }

  function resolvePersistenceMode() {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      if (typeof hb.getStoragePersistenceMode === 'function') {
        try {
          const mode = hb.getStoragePersistenceMode();
          if (typeof mode === 'string' && mode) return mode;
        } catch (_e) {}
      }
      return 'host-file';
    }
    return resolveBackingStore() ? 'local-storage' : 'memory';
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
        } catch (_e) {}
      }
    }
    bucket = { map, listeners: new _Set(), storageKey, hydratedFromHost: false };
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

  function persistBucketLocal(bucket) {
    const store = resolveBackingStore();
    if (!store) return;
    try {
      const obj = serializeLiveBucketMap(bucket.map, _DateNow());
      store.setItem(bucket.storageKey, _JSONStringify(obj));
    } catch (_e) {}
  }

  function persistBucketDurable(pluginId, bucket, returnValue) {
    const hb = activeHostBridge();
    if (hb && typeof hb.writePluginStorage === 'function') {
      const obj = serializeLiveBucketMap(bucket.map, _DateNow());
      const rawJson = _JSONStringify(obj);
      return safeResolveAndThen(hb.writePluginStorage(pluginId, rawJson), (res) => {
        if (!res || res.ok !== true) {
          throw new _Error((res && res.reason) || 'ERR_STORAGE_WRITE_FAILED');
        }
        return returnValue;
      });
    }
    persistBucketLocal(bucket);
    return makeResolvedPromise(returnValue);
  }

  function emitChange(bucket, change) {
    const frozen = _ObjectFreeze(change);
    const cbs = [];
    _SetForEach(bucket.listeners, (cb) => {
      cbs[cbs.length] = cb;
    });
    for (let i = 0; i < cbs.length; i += 1) {
      try {
        cbs[i](frozen);
      } catch (_e) {}
    }
  }

  function createPluginStorage(pluginId, { namespace = null, maxBytes = 65536, assertActive = () => {}, registerDisposer = () => {} } = {}) {
    const bucket = getBucket(pluginId, namespace);

    function runStorageOp(fn) {
      try {
        assertActive();
        return makeResolvedPromise(fn());
      } catch (err) {
        return makeRejectedPromise(err);
      }
    }

    function assertValidKey(key) {
      if (typeof key !== 'string' || !key || _SetHas(FORBIDDEN_KEYS, key)) {
        throw new _Error('ERR_INVALID_STORAGE_KEY');
      }
    }

    function applyBatchWrite(rawEntries, opts = {}) {
      const ttlMs = opts && _NumberIsFinite(_Number(opts.ttlMs)) && _Number(opts.ttlMs) > 0 ? _Number(opts.ttlMs) : null;
      const now = _DateNow();
      const exp = ttlMs ? now + ttlMs : null;
      const normalized = [];
      for (let i = 0; i < rawEntries.length; i += 1) {
        const key = rawEntries[i][0];
        assertValidKey(key);
        const cleanVal = sanitizeBusPayload(rawEntries[i][1]);
        const serialized = _JSONStringify(cleanVal);
        if (serialized && serialized.length > maxBytes) {
          throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
        }
        normalized[normalized.length] = { key, val: cleanVal, exp };
      }
      const projected = buildProjectedStorageMap(bucket.map, normalized, now);
      const totalSerialized = _JSONStringify(projected);
      if (totalSerialized && totalSerialized.length > maxBytes) {
        throw new _Error('ERR_STORAGE_QUOTA_EXCEEDED');
      }
      const changes = [];
      for (let i = 0; i < normalized.length; i += 1) {
        const item = normalized[i];
        const prevRec = _MapGet(bucket.map, item.key);
        const oldValue =
          prevRec && (prevRec.exp === null || prevRec.exp > now) ? sanitizeBusPayload(prevRec.v) : undefined;
        _MapSet(bucket.map, item.key, { v: item.val, exp: item.exp });
        changes[changes.length] = { key: item.key, oldValue, newValue: sanitizeBusPayload(item.val) };
      }
      const persistPromise = persistBucketDurable(pluginId, bucket, true);
      for (let i = 0; i < changes.length; i += 1) {
        emitChange(bucket, changes[i]);
      }
      return persistPromise;
    }

    return _ObjectFreeze({
      get(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const rec = _MapGet(bucket.map, key);
          if (!rec) return undefined;
          if (rec.exp !== null && rec.exp <= _DateNow()) {
            _MapDelete(bucket.map, key);
            return persistBucketDurable(pluginId, bucket, undefined);
          }
          return sanitizeBusPayload(rec.v);
        });
      },

      getAll() {
        return runStorageOp(() => {
          const now = _DateNow();
          const out = {};
          const expired = [];
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              expired[expired.length] = k;
            } else {
              out[k] = sanitizeBusPayload(rec.v);
            }
          });
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistBucketDurable(pluginId, bucket, out);
          }
          return out;
        });
      },

      set(key, value, opts = {}) {
        return runStorageOp(() => applyBatchWrite([[key, value]], opts));
      },

      setMany(entriesObj, opts = {}) {
        return runStorageOp(() => {
          if (!entriesObj || typeof entriesObj !== 'object' || _ArrayIsArray(entriesObj)) {
            throw new _Error('ERR_INVALID_STORAGE_ENTRIES');
          }
          const keys = _ObjectKeys(entriesObj);
          const pairs = [];
          for (let i = 0; i < keys.length; i += 1) {
            pairs[pairs.length] = [keys[i], entriesObj[keys[i]]];
          }
          return applyBatchWrite(pairs, opts);
        });
      },

      delete(key) {
        return runStorageOp(() => {
          assertValidKey(key);
          const prev = _MapGet(bucket.map, key);
          const existed = _MapDelete(bucket.map, key);
          if (existed) {
            const p = persistBucketDurable(pluginId, bucket, true);
            emitChange(bucket, { key, oldValue: prev ? sanitizeBusPayload(prev.v) : undefined, newValue: undefined });
            return p;
          }
          return false;
        });
      },

      keys() {
        return runStorageOp(() => {
          const { keys, pruned } = collectLiveStorageKeys(bucket.map, _DateNow());
          if (pruned) return persistBucketDurable(pluginId, bucket, keys);
          return keys;
        });
      },

      clear() {
        return runStorageOp(() => {
          _MapClear(bucket.map);
          const p = persistBucketDurable(pluginId, bucket, undefined);
          emitChange(bucket, { key: '*', oldValue: undefined, newValue: undefined });
          return p;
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
            return persistBucketDurable(pluginId, bucket, false);
          }
          return true;
        });
      },

      getQuota() {
        return runStorageOp(() => {
          const now = _DateNow();
          const expired = [];
          const liveObj = {};
          let keyCount = 0;
          _MapForEach(bucket.map, (rec, k) => {
            if (rec.exp !== null && rec.exp <= now) {
              expired[expired.length] = k;
            } else {
              liveObj[k] = rec;
              keyCount += 1;
            }
          });
          const serialized = _JSONStringify(liveObj) || '{}';
          const usedBytes = serialized.length;
          const remainingBytes = usedBytes >= maxBytes ? 0 : maxBytes - usedBytes;
          const summary = { usedBytes, maxBytes, remainingBytes, keyCount };
          if (expired.length > 0) {
            for (let i = 0; i < expired.length; i += 1) {
              _MapDelete(bucket.map, expired[i]);
            }
            return persistBucketDurable(pluginId, bucket, summary);
          }
          return summary;
        });
      },

      compareAndSet(key, expectedValue, nextValue, opts = {}) {
        return runStorageOp(() => {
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
          const curJson = currentLive === undefined ? undefined : _JSONStringify(currentLive);
          const expJson = cleanExpected === undefined ? undefined : _JSONStringify(cleanExpected);
          if (curJson !== expJson) {
            throw new _Error('ERR_STORAGE_CONFLICT');
          }
          return applyBatchWrite([[key, nextValue]], opts);
        });
      },

      onDidChange(cb) {
        assertActive();
        if (typeof cb !== 'function') throw new _Error('ERR_INVALID_STORAGE_LISTENER');
        _SetAdd(bucket.listeners, cb);
        const unsub = () => _SetDelete(bucket.listeners, cb);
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
