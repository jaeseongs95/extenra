'use strict';

/**
 * Vendor-neutral Plugin Event Bus with Payload Sanitization & Auto-Dispose (v3.0.0 — SOLID #0).
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { observeAsyncValue, shadowThenableOnResolvedValue, shadowThenableDeep } = require('./promise-safe');
const {
  _Error,
  _Boolean,
  _String,
  _StringTrim: _strTrim,
  _StringToLowerCase: _strToLowerCase,
  _StringStartsWith: _strStartsWith,
  _ObjectCreate,
  _ObjectFreeze,
  _Map,
  _MapGet: _mapGet,
  _MapSet: _mapSet,
  _MapDelete: _mapDelete,
  _MapForEach: _mapForEach,
  _Set,
  _SetAdd: _setAdd,
  _SetDelete: _setDelete,
  _SetForEach: _setForEach,
  _SetSize: _setSizeGet,
  defineSafeDataProp: defineOwnDataProp,
  pushSafeOwn: pushOwnSafe,
  getOwn,
  ONCE_LISTENER_OPTIONS,
  reportSafeWarn,
} = require('./primordials');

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
function createEventBus(options) {
  const rawReporter = getOwn(options, 'reportPluginError');
  const reportPluginError = typeof rawReporter === 'function' ? rawReporter : () => {};
  const listenersByTopic = new _Map(); // topic -> Set<{ pluginId, handler, once }>

  function safeReportError(targetPluginId, detail) {
    try {
      reportPluginError(targetPluginId, detail);
    } catch (repErr) {
      reportSafeWarn(`event-bus:reportPluginError(${targetPluginId})`, repErr);
    }
  }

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
    const isOnce = _Boolean(getOwn(opts, 'once'));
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
    return on(pluginId, topic, handler, ONCE_LISTENER_OPTIONS);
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
        const safeMeta = _ObjectFreeze(shadowThenableOnResolvedValue(metaObj));
        const safePayload =
          cleanPayload === undefined ? undefined : shadowThenableDeep(sanitizeBusPayload(cleanPayload));
        const ret = entry.handler(
          safePayload,
          safeMeta
        );
        observeAsyncValue(ret, undefined, (err) => {
          safeReportError(entry.pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        safeReportError(entry.pluginId, err && err.message ? err.message : _String(err));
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
