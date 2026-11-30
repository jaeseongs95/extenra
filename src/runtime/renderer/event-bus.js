'use strict';

/**
 * Vendor-neutral Plugin Event Bus with Payload Sanitization & Auto-Dispose (v3.0.0 — SOLID #0).
 */

const { sanitizeBusPayload } = require('../../core/service-bus-policy');
const { observeAsyncValue } = require('./promise-safe');

const _String = String;
const _fnCall = Function.prototype.call;
const _strTrim = String.prototype.trim;
const _strToLowerCase = String.prototype.toLowerCase;
const _strStartsWith = String.prototype.startsWith;
const _ArrayFrom = Array.from;
const _ObjectFreeze = Object.freeze;
const _Map = Map;
const _Set = Set;

function createEventBus({ reportPluginError = () => {} } = {}) {
  const listenersByTopic = new _Map(); // topic -> Set<{ pluginId, handler, once }>

  function normalizeTopic(topic) {
    if (typeof topic !== 'string') return '';
    return _fnCall.call(_strTrim, topic);
  }

  function isReservedHostTopic(cleanTopic) {
    const lower = _fnCall.call(_strToLowerCase, cleanTopic);
    return _fnCall.call(_strStartsWith, lower, 'host:');
  }

  function on(pluginId, topic, handler, { once = false } = {}) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new Error('ERR_INVALID_EVENT_TOPIC');
    if (typeof handler !== 'function') throw new Error('ERR_INVALID_EVENT_HANDLER');
    let set = listenersByTopic.get(cleanTopic);
    if (!set) {
      set = new _Set();
      listenersByTopic.set(cleanTopic, set);
    }
    const entry = { pluginId, handler, once: Boolean(once) };
    set.add(entry);
    return () => {
      set.delete(entry);
      if (set.size === 0) listenersByTopic.delete(cleanTopic);
    };
  }

  function once(pluginId, topic, handler) {
    return on(pluginId, topic, handler, { once: true });
  }

  function emit(pluginId, topic, payload) {
    const cleanTopic = normalizeTopic(topic);
    if (!cleanTopic) throw new Error('ERR_INVALID_EVENT_TOPIC');
    // SEC-08 / W6-06: Reserve host:* event namespace exclusively for __host__ using captured String primordials.
    if (isReservedHostTopic(cleanTopic) && pluginId !== '__host__') {
      throw new Error('ERR_RESERVED_HOST_EVENT_TOPIC');
    }
    const set = listenersByTopic.get(cleanTopic);
    if (!set || set.size === 0) return 0;
    const cleanPayload = payload === undefined ? undefined : sanitizeBusPayload(payload);
    const snapshot = _ArrayFrom(set);
    let delivered = 0;
    for (let i = 0; i < snapshot.length; i += 1) {
      const entry = snapshot[i];
      if (entry.once) set.delete(entry);
      delivered += 1;
      try {
        const ret = entry.handler(
          cleanPayload === undefined ? undefined : sanitizeBusPayload(cleanPayload),
          _ObjectFreeze({ topic: cleanTopic, sourcePluginId: pluginId })
        );
        observeAsyncValue(ret, undefined, (err) => {
          reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
          return undefined;
        });
      } catch (err) {
        reportPluginError(entry.pluginId, err && err.message ? err.message : _String(err));
      }
    }
    if (set.size === 0) listenersByTopic.delete(cleanTopic);
    return delivered;
  }

  function disposePlugin(pluginId) {
    for (const [topic, set] of _ArrayFrom(listenersByTopic.entries())) {
      for (const entry of _ArrayFrom(set)) {
        if (entry.pluginId === pluginId) set.delete(entry);
      }
      if (set.size === 0) listenersByTopic.delete(topic);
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
