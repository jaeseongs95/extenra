'use strict';

/**
 * Vendor-neutral Typed Service Bus with Default-Deny ACL & Proto-Key Stripping (v3.0.0 — SOLID #0).
 *
 * - Enforces `<pluginId>.<name>` namespace (or manifest-declared well-known `host.*` service slot).
 * - Default-deny `allowedCallers`: cross-plugin calls fail unless explicitly permitted.
 * - Deep clones and strips `__proto__` / `constructor` / `prototype` on every argument & return value
 *   (except for internal host-to-service wiring like `host.statusbar` accessed via `getInternalService`).
 */

const {
  validateServiceName,
  isCallerAllowed,
  sanitizeBusPayload,
} = require('../../core/service-bus-policy');
const { TRUST_LEVELS } = require('../../core/domain-enums');
const {
  _Error,
  _String,
  _Number,
  _NumberIsFinite,
  _MathMin,
  _MathFloor,
  _ObjectCreate,
  _ObjectFreeze,
  _ObjectGetOwnPropertyDescriptor,
  _ObjectKeys,
  _ObjectHasOwn,
  _ArrayIsArray,
  _Map,
  _MapGet,
  _MapSet,
  _MapHas,
  _MapDelete,
  _MapForEach,
  _Set,
  _SetHas,
  _SetAdd,
  _SetDelete,
  _SetForEach,
  _SetSize,
  _StringStartsWith,
  _ReflectApply,
  _bootSetTimeout,
  _bootClearTimeout,
  pushSafeOwn: pushSafe,
  getOwn,
  ONCE_LISTENER_OPTIONS,
  freezeNullDict,
  reportSafeWarn,
} = require('./primordials');

const SERVICE_BUS_ACTIONS = freezeNullDict({
  PROVIDE: 'provide',
  DISPOSE: 'dispose',
});
const {
  _Promise,
  _PromiseThen,
  isNativePromise,
  observeAsyncValue,
  pinSafePromiseConstructor,
  shadowThenableOnResolvedValue,
  shadowThenablePlainJson,
  hardenReturnedPromise,
} = require('./promise-safe');

function copyArrayPlain(src) {
  const out = [];
  if (!_ArrayIsArray(src)) return out;
  for (let i = 0; i < src.length; i += 1) {
    if (_ObjectHasOwn(src, i)) {
      pushSafe(out, src[i]);
    }
  }
  return out;
}

/**
 * Creates and returns a configured service bus instance.
 *
 * @param {{ onServiceRegistryChange?: unknown | null, onBusError?: unknown | null }} [options]
 * @returns {Record<string, unknown>}
 */
function createServiceBus(options) {
  const onServiceRegistryChange = getOwn(options, 'onServiceRegistryChange') || null;
  const onBusError = getOwn(options, 'onBusError') || null;
  const services = new _Map(); // serviceName -> null-proto { providerPluginId, name, allowedCallers, impl }
  const serviceListeners = new _Map(); // serviceName -> Set<{ callerPluginId, cb }>

  function reportBusError(contextLabel, err) {
    if (typeof onBusError === 'function') {
      try {
        onBusError(contextLabel, err);
        return;
      } catch (cbErr) {
        reportSafeWarn(`service-bus:${contextLabel}:onBusError`, cbErr);
      }
    }
    reportSafeWarn(`service-bus:${contextLabel}`, err);
  }

  function notifyChange(serviceName, action) {
    if (typeof onServiceRegistryChange === 'function') {
      try {
        onServiceRegistryChange(serviceName, action);
      } catch (err) {
        reportBusError(`registryChange:${serviceName}`, err);
      }
    }
    const set = _MapGet(serviceListeners, serviceName);
    if (!set) return;
    const rec = _MapGet(services, serviceName) || null;
    const listeners = [];
    _SetForEach(set, (entry) => {
      pushSafe(listeners, entry);
    });
    for (let i = 0; i < listeners.length; i += 1) {
      const entry = listeners[i];
      const available = !!(rec && isCallerAllowed(rec.providerPluginId, entry.callerPluginId, rec.allowedCallers));
      if (!available && action === SERVICE_BUS_ACTIONS.PROVIDE) continue;
      try {
        const ret = entry.cb(
          _ObjectFreeze(
            shadowThenableOnResolvedValue({
              serviceName,
              available,
              action,
            })
          )
        );
        observeAsyncValue(ret, undefined, (err) => {
          reportBusError(`listener:${entry.callerPluginId}:${serviceName}`, err);
          return undefined;
        });
      } catch (err) {
        reportBusError(`listener:${entry.callerPluginId}:${serviceName}`, err);
      }
    }
  }

  function provide(pluginMeta, serviceName, impl, opts) {
    // Read every metadata/permission/opts property via own-property lookup only.
    const pluginId = getOwn(pluginMeta, 'pluginId');
    const trustLevel = getOwn(pluginMeta, 'trustLevel') || TRUST_LEVELS.RESTRICTED;
    const perms = getOwn(pluginMeta, 'permissions');
    const svcPerms = getOwn(perms, 'services');
    const rawProvide = getOwn(svcPerms, 'provide');
    const declaredProvide = _ArrayIsArray(rawProvide) ? rawProvide : [];
    let declaredEntry = null;
    for (let i = 0; i < declaredProvide.length; i += 1) {
      if (!_ObjectHasOwn(declaredProvide, i)) continue;
      const p = declaredProvide[i];
      if (p && typeof p === 'object' && getOwn(p, 'name') === serviceName) {
        declaredEntry = p;
        break;
      }
    }
    const isHostWellKnown = typeof serviceName === 'string' && _StringStartsWith(serviceName, 'host.');

    // Well-known `host.*` services strictly require trusted + manifest declaration.
    // Never honor plugin-supplied `opts.allowWellKnownHostServices`.
    if (isHostWellKnown && (trustLevel !== TRUST_LEVELS.TRUSTED || !declaredEntry)) {
      throw new _Error(`ERR_SERVICE_HOST_TRUST_FORBIDDEN:${serviceName}`);
    }
    const allowWellKnown = isHostWellKnown && trustLevel === TRUST_LEVELS.TRUSTED && !!declaredEntry;

    const nameOpts = _ObjectCreate(null);
    nameOpts.allowWellKnownHostServices = allowWellKnown;
    const nameCheck = validateServiceName(pluginId, serviceName, nameOpts);
    if (!nameCheck.ok) {
      throw new _Error(`${nameCheck.reason}:${serviceName}`);
    }
    // Unconditionally enforce manifest declaration of provided services (v6.0.0 v4-only)
    if (!declaredEntry) {
      throw new _Error(`ERR_SERVICE_NOT_DECLARED:${serviceName}`);
    }
    if (!impl || typeof impl !== 'object') {
      throw new _Error('ERR_INVALID_SERVICE_IMPL');
    }
    if (_MapHas(services, serviceName) && _MapGet(services, serviceName).providerPluginId !== pluginId) {
      throw new _Error(`ERR_SERVICE_ALREADY_PROVIDED:${serviceName}`);
    }

    // Runtime opts.allowedCallers may only narrow (never widen) manifest-declared allowedCallers;
    // visibility: 'host-only' narrows allowedCallers explicitly to [].
    const rawManifestCallers = getOwn(declaredEntry, 'allowedCallers');
    const manifestCallers = _ArrayIsArray(rawManifestCallers) ? copyArrayPlain(rawManifestCallers) : [];
    const optVisibility = getOwn(opts, 'visibility');
    const rawOptCallers = optVisibility === 'host-only' ? [] : getOwn(opts, 'allowedCallers');
    let allowedCallers;
    if (_ArrayIsArray(rawOptCallers)) {
      let hasWildcard = false;
      const allowedSet = new _Set();
      for (let i = 0; i < manifestCallers.length; i += 1) {
        if (manifestCallers[i] === '*') hasWildcard = true;
        _SetAdd(allowedSet, manifestCallers[i]);
      }
      if (hasWildcard) {
        allowedCallers = copyArrayPlain(rawOptCallers);
      } else {
        allowedCallers = [];
        for (let i = 0; i < rawOptCallers.length; i += 1) {
          if (!_ObjectHasOwn(rawOptCallers, i)) continue;
          const c = rawOptCallers[i];
          if (_SetHas(allowedSet, c)) pushSafe(allowedCallers, c);
        }
      }
    } else {
      allowedCallers = manifestCallers;
    }

    const record = _ObjectCreate(null);
    record.providerPluginId = pluginId;
    record.name = serviceName;
    record.allowedCallers = _ObjectFreeze(allowedCallers);
    record.impl = impl;
    _MapSet(services, serviceName, _ObjectFreeze(record));
    notifyChange(serviceName, SERVICE_BUS_ACTIONS.PROVIDE);

    return _ObjectFreeze({
      name: serviceName,
      dispose() {
        const cur = _MapGet(services, serviceName);
        if (cur === record) {
          _MapDelete(services, serviceName);
          notifyChange(serviceName, SERVICE_BUS_ACTIONS.DISPOSE);
        }
      },
    });
  }

  function has(callerPluginId, serviceName) {
    const rec = _MapGet(services, serviceName);
    if (!rec) return false;
    return isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers);
  }

  function list(callerPluginId) {
    const out = [];
    _MapForEach(services, (rec) => {
      if (isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers)) {
        const keys = _ObjectKeys(rec.impl);
        const methods = [];
        for (let i = 0; i < keys.length; i += 1) {
          const desc = _ObjectGetOwnPropertyDescriptor(rec.impl, keys[i]);
          if (desc && !_ObjectHasOwn(desc, 'get') && !_ObjectHasOwn(desc, 'set') && typeof desc.value === 'function') {
            pushSafe(methods, keys[i]);
          }
        }
        pushSafe(
          out,
          _ObjectFreeze(
            shadowThenableOnResolvedValue({
              name: rec.name,
              providerPluginId: rec.providerPluginId,
              methods: _ObjectFreeze(shadowThenableOnResolvedValue(methods)),
            })
          )
        );
      }
    });
    return _ObjectFreeze(shadowThenableOnResolvedValue(out));
  }

  function call(callerPluginId, serviceName, methodName) {
    const rec = _MapGet(services, serviceName);
    if (!rec) {
      throw new _Error(`ERR_SERVICE_NOT_FOUND:${serviceName}`);
    }
    if (!isCallerAllowed(rec.providerPluginId, callerPluginId, rec.allowedCallers)) {
      throw new _Error(`ERR_SERVICE_CALLER_FORBIDDEN:${callerPluginId}:${serviceName}`);
    }
    if (typeof methodName !== 'string' || !methodName || methodName === '__proto__' || methodName === 'constructor') {
      throw new _Error(`ERR_SERVICE_METHOD_INVALID:${_String(methodName)}`);
    }
    const fn = _ObjectHasOwn(rec.impl, methodName) ? rec.impl[methodName] : null;
    if (typeof fn !== 'function') {
      throw new _Error(`ERR_SERVICE_METHOD_NOT_FOUND:${serviceName}.${methodName}`);
    }
    // Populate cleanArgs via defineSafeDataProp & deep-shadow own `then: undefined`.
    const cleanArgs = [];
    for (let i = 3; i < arguments.length; i += 1) {
      pushSafe(cleanArgs, shadowThenablePlainJson(sanitizeBusPayload(arguments[i])));
    }
    const ret = _ReflectApply(fn, undefined, cleanArgs);
    // Only treat genuine native Promises as async, pin own constructor=undefined
    // before invoking _PromiseThen (defeating Promise[Symbol.species] & Promise.prototype.constructor),
    // and return a fresh hardened Promise immune to Promise.prototype.then / species tampering.
    if (isNativePromise(ret)) {
      pinSafePromiseConstructor(ret);
      const safePromise = new _Promise((resolve, reject) => {
        _PromiseThen(
          ret,
          (resolved) => {
            try {
              resolve(shadowThenablePlainJson(sanitizeBusPayload(resolved)));
            } catch (err) {
              reject(err);
            }
          },
          reject
        );
      });
      return hardenReturnedPromise(safePromise);
    }
    return shadowThenablePlainJson(sanitizeBusPayload(ret));
  }

  function onDidChange(callerPluginId, serviceName, cb) {
    if (typeof serviceName !== 'string' || !serviceName) {
      throw new _Error('ERR_INVALID_SERVICE_NAME');
    }
    if (typeof cb !== 'function') {
      throw new _Error('ERR_INVALID_SERVICE_LISTENER');
    }
    let set = _MapGet(serviceListeners, serviceName);
    if (!set) {
      set = new _Set();
      _MapSet(serviceListeners, serviceName, set);
    }
    const entry = _ObjectCreate(null);
    entry.callerPluginId = callerPluginId;
    entry.cb = cb;
    _SetAdd(set, entry);
    return () => {
      const curSet = _MapGet(serviceListeners, serviceName);
      if (!curSet) return;
      _SetDelete(curSet, entry);
      if (_SetSize(curSet) === 0) {
        _MapDelete(serviceListeners, serviceName);
      }
    };
  }

  function whenReady(callerPluginId, serviceName, opts) {
    if (typeof serviceName !== 'string' || !serviceName) {
      throw new _Error('ERR_INVALID_SERVICE_NAME');
    }
    if (has(callerPluginId, serviceName)) {
      const p = new _Promise((resolve) => resolve(true));
      return hardenReturnedPromise(p);
    }
    const rawSignal = getOwn(opts, 'signal');
    if (rawSignal && rawSignal.aborted) {
      const p = new _Promise((resolve) => resolve(false));
      return hardenReturnedPromise(p);
    }
    const rawTimeout = _Number(getOwn(opts, 'timeoutMs'));
    const timeoutMs = _NumberIsFinite(rawTimeout) && rawTimeout > 0 ? _MathMin(2147483647, _MathFloor(rawTimeout)) : 10000;
    const p = new _Promise((resolve) => {
      let settled = false;
      let timer = null;
      let unsub = null;
      const cleanup = () => {
        if (timer !== null) {
          if (_bootClearTimeout) _bootClearTimeout(timer);
          timer = null;
        }
        if (typeof unsub === 'function') {
          try {
            unsub();
          } catch (err) {
            reportBusError(`whenReady:unsub:${serviceName}`, err);
          }
          unsub = null;
        }
        if (rawSignal && typeof rawSignal.removeEventListener === 'function') {
          try {
            rawSignal.removeEventListener('abort', onAbort);
          } catch (err) {
            reportBusError(`whenReady:removeAbort:${serviceName}`, err);
          }
        }
      };
      const finish = (ready) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(!!ready);
      };
      const onAbort = () => finish(false);
      unsub = onDidChange(callerPluginId, serviceName, (ev) => {
        if (ev && ev.available) finish(true);
      });
      if (rawSignal && typeof rawSignal.addEventListener === 'function') {
        try {
          rawSignal.addEventListener('abort', onAbort, ONCE_LISTENER_OPTIONS);
        } catch (addErr) {
          reportBusError(`whenReady:addAbort:${serviceName}`, addErr);
          finish(false);
          return;
        }
        if (rawSignal.aborted) {
          finish(false);
          return;
        }
      }
      timer = _bootSetTimeout ? _bootSetTimeout(() => finish(false), timeoutMs) : null;
    });
    return hardenReturnedPromise(p);
  }

  function getInternalService(serviceName) {
    return _MapGet(services, serviceName) || null;
  }

  function disposePlugin(pluginId) {
    const toRemove = [];
    _MapForEach(services, (rec, name) => {
      if (rec.providerPluginId === pluginId) {
        pushSafe(toRemove, name);
      }
    });
    for (let i = 0; i < toRemove.length; i += 1) {
      _MapDelete(services, toRemove[i]);
      notifyChange(toRemove[i], SERVICE_BUS_ACTIONS.DISPOSE);
    }
    const listenerTopics = [];
    _MapForEach(serviceListeners, (set, svcName) => {
      const dead = [];
      _SetForEach(set, (entry) => {
        if (entry.callerPluginId === pluginId) pushSafe(dead, entry);
      });
      for (let i = 0; i < dead.length; i += 1) {
        _SetDelete(set, dead[i]);
      }
      if (_SetSize(set) === 0) pushSafe(listenerTopics, svcName);
    });
    for (let i = 0; i < listenerTopics.length; i += 1) {
      _MapDelete(serviceListeners, listenerTopics[i]);
    }
  }

  return _ObjectFreeze({
    provide,
    has,
    list,
    call,
    onDidChange,
    whenReady,
    getInternalService,
    disposePlugin,
  });
}

module.exports = {
  createServiceBus,
};
