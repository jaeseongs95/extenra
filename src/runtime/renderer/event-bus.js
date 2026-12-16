'use strict';

const _Error = Error;
const _Boolean = Boolean;

/**
 * Vendor-neutral Plugin Event Bus with Payload Sanitization & Auto-Dispose (v3.0.0 — SOLID #0).
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { observeAsyncValue } = require('./promise-safe');

const _String = String;
const _uncurry = Function.prototype.bind.bind(Function.prototype.call);
const _strTrim = _uncurry(String.prototype.trim);
const _strToLowerCase = _uncurry(String.prototype.toLowerCase);
const _strStartsWith = _uncurry(String.prototype.startsWith);
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _Map = Map;
const _mapGet = _uncurry(Map.prototype.get);
const _mapSet = _uncurry(Map.prototype.set);
const _mapDelete = _uncurry(Map.prototype.delete);
const _mapForEach = _uncurry(Map.prototype.forEach);
const _Set = Set;
const _setAdd = _uncurry(Set.prototype.add);
const _setDelete = _uncurry(Set.prototype.delete);
const _setForEach = _uncurry(Set.prototype.forEach);
const _setSizeGet = _uncurry(Object.getOwnPropertyDescriptor(Set.prototype, 'size').get);

function defineOwnDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function pushOwnSafe(arr, value) {
  defineOwnDataProp(arr, arr.length, value);
}

function snapshotSet(set) {
  const out = [];
  _setForEach(set, (item) => {
    pushOwnSafe(out, item);
  });
  return out;
}

function snapshotMapEntries(map) {
  const out = [];
  _mapForEach(map, (val, key) => {
    const rec = _ObjectCreate(null);
    rec.topic = key;
    rec.set = val;
    pushOwnSafe(out, rec);
  });
  return out;
}

/**
 * Creates and returns a configured event bus instance.
 *
 * @param {{ reportPluginError?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function createEventBus({ reportPluginError = () => {} } = {}) {
  const listenersByTopic = new _Map(); // topic -> Set<{ pluginId, handler, once }>

  function normalizeTopic(topic) {
    if (typeof topic !== 'string') return '';
    return _strTrim(topic);
  }

  function isReservedHostTopic(cleanTopic) {
    const lower = _strToLowerCase(cleanTopic);
    return _strStartsWith(lower, 'host:');
  }

  function on(pluginId, topic, handler, opts) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new _Error('ERR_INVALID_EVENT_TOPIC');
    if (typeof handler !== 'function') throw new _Error('ERR_INVALID_EVENT_HANDLER');
    const isOnce = !!(opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'once') && opts.once);
    let set = _mapGet(listenersByTopic, cleanTopic);
    if (!set) {
      set = new _Set();
      _mapSet(listenersByTopic, cleanTopic, set);
    }
    const entry = _ObjectCreate(null);
    entry.pluginId = pluginId;
    entry.handler = handler;
    entry.once = _Boolean(isOnce);
    _setAdd(set, entry);
    return () => {
      _setDelete(set, entry);
      if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, cleanTopic);
    };
  }

  function once(pluginId, topic, handler) {
    return on(pluginId, topic, handler, { once: true });
  }

  function emit(pluginId, topic, payload) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new _Error('ERR_INVALID_EVENT_TOPIC');
    // Reserve host:* event namespace exclusively for __host__ using uncurried primordials.
    if (isReservedHostTopic(cleanTopic) && pluginId !== '__host__') {
      throw new _Error('ERR_RESERVED_HOST_EVENT_TOPIC');
    }
    const set = _mapGet(listenersByTopic, cleanTopic);
    if (!set || _setSizeGet(set) === 0) return 0;
    const cleanPayload = payload === undefined ? undefined : sanitizeBusPayload(payload);
    const snapshot = snapshotSet(set);
    let delivered = 0;
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry.once) _setDelete(set, entry);
      delivered += 1;
      try {
        const metaObj = {};
        defineOwnDataProp(metaObj, 'topic', cleanTopic);
        defineOwnDataProp(metaObj, 'sourcePluginId', pluginId);
        const ret = entry.handler(
          cleanPayload === undefined ? undefined : sanitizeBusPayload(cleanPayload),
          _ObjectFreeze(metaObj)
        );
        observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
      }
    }
    if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, cleanTopic);
    return delivered;
  }

  function disposePlugin(pluginId) {
    const entries = snapshotMapEntries(listenersByTopic);
    for (let i = 0; i < entries.length; i += 1) {
      const topic = entries[i].topic;
      const set = entries[i].set;
      const listeners = snapshotSet(set);
      for (let j = 0; j < listeners.length; j += 1) {
        const entry = listeners[j];
        if (entry.pluginId === pluginId) _setDelete(set, entry);
      }
      if (_setSizeGet(set) === 0) _mapDelete(listenersByTopic, topic);
    }
  }

  return _ObjectFreeze({
    on,
    once,
    emit,
    disposePlugin,
  });
}

module.exports = {
  createEventBus,
};
