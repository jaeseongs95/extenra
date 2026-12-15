'use strict';

/**
 * Shared-world (World 998) Promise & Thenable Primordial Guard.
 *
 * Captures native Promise & Object/Reflect primordials at module load BEFORE any plugin
 * executes, so host async runners, service-bus calls, event/settings callbacks, and bridge
 * wrappers remain immune to global Promise.prototype.then/catch/finally/constructor,
 * Promise.prototype[Symbol.toStringTag], Promise.resolve/reject, Promise[Symbol.species],
 * and Object.prototype.then pollution.
 */

const _Error = Error;
const _Boolean = Boolean;
const _Promise = Promise;
const _PromisePrototype = Promise.prototype;
const _PromiseProtoThen = Promise.prototype.then;
const _PromiseThen = Function.prototype.call.bind(_PromiseProtoThen);
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectGet = Reflect.get;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _ObjectPrototype = Object.prototype;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectProtoIsPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);
const _SymbolSpecies = typeof Symbol === 'function' ? Symbol.species : null;
const _OrigPromiseSpeciesGetter =
  _SymbolSpecies ? (_ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) || {}).get : null;

const _BUILTIN_PROTOTYPES = new _Set(
  [
    _ObjectPrototype,
    Array.prototype,
    Function.prototype,
    Date.prototype,
    RegExp.prototype,
    Error.prototype,
    TypeError.prototype,
    RangeError.prototype,
    SyntaxError.prototype,
    ReferenceError.prototype,
    URIError.prototype,
    EvalError.prototype,
    Map.prototype,
    Set.prototype,
    WeakMap.prototype,
    WeakSet.prototype,
    ArrayBuffer.prototype,
    DataView.prototype,
    typeof Uint8Array === 'function' ? _ObjectGetPrototypeOf(Uint8Array.prototype) : null,
    typeof Uint8Array === 'function' ? Uint8Array.prototype : null,
    typeof Int8Array === 'function' ? Int8Array.prototype : null,
    typeof Uint8ClampedArray === 'function' ? Uint8ClampedArray.prototype : null,
    typeof Uint16Array === 'function' ? Uint16Array.prototype : null,
    typeof Int16Array === 'function' ? Int16Array.prototype : null,
    typeof Uint32Array === 'function' ? Uint32Array.prototype : null,
    typeof Int32Array === 'function' ? Int32Array.prototype : null,
    typeof Float32Array === 'function' ? Float32Array.prototype : null,
    typeof Float64Array === 'function' ? Float64Array.prototype : null,
    typeof BigInt64Array === 'function' ? BigInt64Array.prototype : null,
    typeof BigUint64Array === 'function' ? BigUint64Array.prototype : null,
    String.prototype,
    Number.prototype,
    Boolean.prototype,
    typeof Symbol === 'function' ? Symbol.prototype : null,
    typeof BigInt === 'function' ? BigInt.prototype : null,
    _PromisePrototype,
  ].filter(Boolean)
);

const _FROZEN_THENABLE_GUARD_HANDLER = _ObjectCreate(null);
_FROZEN_THENABLE_GUARD_HANDLER.get = function getGuard(target, prop) {
  if (prop === 'then' && !_ObjectHasOwn(target, 'then')) {
    return undefined;
  }
  return _ReflectGet(target, prop, target);
};

const MAX_RESOLVE_DEPTH = 64;

function makeDataDesc(value, writable, enumerable, configurable) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = writable;
  desc.enumerable = enumerable;
  desc.configurable = configurable;
  return desc;
}

// Unforgeable [[PromiseState]] brand probe via ECMA-262 Promise.prototype.then species lookup
// before reaction attachment, avoiding Symbol.toStringTag spoofing.
const _PROMISE_BRAND_SENTINEL = new _Error('PROMISE_BRAND_PROBE');
const _PROMISE_BRAND_PROBE_CTOR = _ObjectCreate(null);
if (_SymbolSpecies) {
  _ObjectDefineProperty(
    _PROMISE_BRAND_PROBE_CTOR,
    _SymbolSpecies,
    makeDataDesc(
      function PromiseBrandProbe() {
        throw _PROMISE_BRAND_SENTINEL;
      },
      false,
      false,
      false
    )
  );
}

function cloneOwnDescriptorSafe(rawDesc) {
  if (!rawDesc || typeof rawDesc !== 'object') return null;
  const out = _ObjectCreate(null);
  if (_ObjectHasOwn(rawDesc, 'enumerable')) out.enumerable = _Boolean(rawDesc.enumerable);
  if (_ObjectHasOwn(rawDesc, 'configurable')) out.configurable = _Boolean(rawDesc.configurable);
  if (_ObjectHasOwn(rawDesc, 'get') || _ObjectHasOwn(rawDesc, 'set')) {
    if (_ObjectHasOwn(rawDesc, 'get')) out.get = rawDesc.get;
    if (_ObjectHasOwn(rawDesc, 'set')) out.set = rawDesc.set;
  } else {
    if (_ObjectHasOwn(rawDesc, 'value')) out.value = rawDesc.value;
    if (_ObjectHasOwn(rawDesc, 'writable')) out.writable = _Boolean(rawDesc.writable);
  }
  return out;
}

function isPromiseSpeciesUnpoisoned() {
  if (!_SymbolSpecies) return true;
  const speciesDesc = _ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies);
  if (!speciesDesc) return false;
  const speciesGet = _ObjectHasOwn(speciesDesc, 'get') ? speciesDesc.get : undefined;
  const speciesSet = _ObjectHasOwn(speciesDesc, 'set') ? speciesDesc.set : undefined;
  return _Boolean(speciesGet === _OrigPromiseSpeciesGetter && !speciesSet);
}

function isNonExtensiblePromiseSpeciesSafe(p) {
  if (_ObjectHasOwn(p, 'constructor')) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!ownDesc || _ObjectHasOwn(ownDesc, 'get') || _ObjectHasOwn(ownDesc, 'set')) return false;
    const ownVal = _ObjectHasOwn(ownDesc, 'value') ? ownDesc.value : undefined;
    if (ownVal === undefined) return true;
    return ownVal === _Promise && isPromiseSpeciesUnpoisoned();
  }
  const proto = _ObjectGetPrototypeOf(p);
  if (proto === null) {
    return true;
  }
  if (proto !== _PromisePrototype) {
    return false;
  }
  const protoDesc = _ObjectGetOwnPropertyDescriptor(_PromisePrototype, 'constructor');
  return _Boolean(
    protoDesc &&
      !_ObjectHasOwn(protoDesc, 'get') &&
      !_ObjectHasOwn(protoDesc, 'set') &&
      _ObjectHasOwn(protoDesc, 'value') &&
      protoDesc.value === _Promise &&
      isPromiseSpeciesUnpoisoned()
  );
}

function tryPatchOwnConstructor(target, ctorValue) {
  if (!_ObjectIsExtensible(target)) {
    return null;
  }
  try {
    const hadOwn = _ObjectHasOwn(target, 'constructor');
    const prevDesc = hadOwn ? cloneOwnDescriptorSafe(_ObjectGetOwnPropertyDescriptor(target, 'constructor')) : null;
    _ObjectDefineProperty(target, 'constructor', makeDataDesc(ctorValue, true, false, true));
    return { hadOwn, prevDesc };
  } catch {
    return null;
  }
}

function restoreOwnConstructor(target, saved) {
  if (!saved) return;
  try {
    if (saved.hadOwn && saved.prevDesc) {
      _ObjectDefineProperty(target, 'constructor', cloneOwnDescriptorSafe(saved.prevDesc));
    } else {
      delete target.constructor;
    }
  } catch {
    // Best-effort restoration; target may have been frozen mid-flight by a hostile trap.
  }
}

/**
 * Captures and pins safe promise constructor.
 *
 * @param {unknown} p
 * @param {string} [errorCode]
 * @returns {void}
 */
function pinSafePromiseConstructor(p, errorCode = 'ERR_SERVICE_PROMISE_UNSAFE') {
  if (_ObjectIsExtensible(p)) {
    try {
      _ObjectDefineProperty(p, 'constructor', makeDataDesc(undefined, true, false, true));
      return;
    } catch {
      // Non-configurable own constructor on an extensible Promise — fall through to species safety check.
    }
  }
  // Non-extensible or non-configurable Promise — fail closed unless species is provably unpoisoned.
  if (isNonExtensiblePromiseSpeciesSafe(p)) {
    return;
  }
  throw new _Error(errorCode);
}

function hasPoisonedBuiltinProtoThen(val) {
  let cur = _ObjectGetPrototypeOf(val);
  let hops = 0;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (_SetHas(_BUILTIN_PROTOTYPES, cur) && _ObjectHasOwn(cur, 'then')) {
      return true;
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return false;
}

/**
 * Shadows thenable on resolved value.
 *
 * @param {unknown} val
 * @returns {Record<string, unknown>}
 */
function shadowThenableOnResolvedValue(val) {
  // Shadow non-enumerable own `then: undefined` on extensible objects/functions, and guard
  // non-extensible (frozen/sealed) values with a captured Proxy when any built-in prototype
  // has been poisoned with `then`, so ECMA-262 Promise Resolution never invokes polluted `.then`.
  if (val !== null && (typeof val === 'object' || typeof val === 'function') && !_ObjectHasOwn(val, 'then')) {
    if (_ObjectIsExtensible(val)) {
      _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, true, false, true));
      return val;
    }
    if (hasPoisonedBuiltinProtoThen(val)) {
      return new _Proxy(val, _FROZEN_THENABLE_GUARD_HANDLER);
    }
  }
  return val;
}

function readThenableFn(val) {
  // Walk the prototype chain before any built-in prototype. Any `then` installed on
  // Object.prototype, Array.prototype, Function.prototype, or other built-in prototypes
  // in a shared realm must NEVER be adopted as a custom thenable.
  let cur = val;
  let hops = 0;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (_SetHas(_BUILTIN_PROTOTYPES, cur)) {
      return null;
    }
    if (_ObjectHasOwn(cur, 'then')) {
      const thenFn = val.then;
      return typeof thenFn === 'function' ? thenFn : null;
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return null;
}

function invokePromiseBrandProbe(target) {
  // Throws synchronously: TypeError on non-Promise, or _PROMISE_BRAND_SENTINEL before PerformPromiseThen on native Promise.
  void _ReflectApply(_PromiseProtoThen, target, [undefined, undefined]);
}

/**
 * Checks whether native promise.
 *
 * @param {unknown} val
 * @returns {boolean}
 */
function isNativePromise(val) {
  if (val === null || typeof val !== 'object') return false;
  const saved = _SymbolSpecies ? tryPatchOwnConstructor(val, _PROMISE_BRAND_PROBE_CTOR) : null;
  if (saved) {
    try {
      invokePromiseBrandProbe(val);
      return false;
    } catch (probeErr) {
      return probeErr === _PROMISE_BRAND_SENTINEL;
    } finally {
      restoreOwnConstructor(val, saved);
    }
  }
  // Fallback for non-extensible objects or non-configurable own constructor: never trust Symbol.toStringTag.
  try {
    return _ObjectProtoIsPrototypeOf(_PromisePrototype, val);
  } catch {
    return false;
  }
}

function attachNativeRaw(nativePromise, onFulfilled, onRejected) {
  const saved = tryPatchOwnConstructor(nativePromise, undefined);
  if (!saved && !isNonExtensiblePromiseSpeciesSafe(nativePromise)) {
    onRejected(new _Error('ERR_PROMISE_UNSAFE'));
    return;
  }
  try {
    _ReflectApply(_PromiseProtoThen, nativePromise, [onFulfilled, onRejected]);
  } catch (attachErr) {
    onRejected(attachErr);
  } finally {
    restoreOwnConstructor(nativePromise, saved);
  }
}

function invokeThenableOnce(val, thenFn, onFulfill, onReject) {
  let settled = false;
  try {
    _ReflectApply(thenFn, val, [
      (v) => {
        if (settled) return;
        settled = true;
        onFulfill(v);
      },
      (err) => {
        if (settled) return;
        settled = true;
        onReject(err);
      },
    ]);
  } catch (thenErr) {
    if (!settled) {
      settled = true;
      onReject(thenErr);
    }
  }
}

// Unified recursive unwrapper for native Promises and custom thenables.
// Keeps resolution isolated from unhardened Promises and inherited thenables.
function unwrapThenableChain(val, onValue, onError, depth = 0) {
  if (depth > MAX_RESOLVE_DEPTH) {
    onError(new _Error('ERR_PROMISE_RESOLUTION_DEPTH'));
    return;
  }
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    onValue(val);
    return;
  }
  if (isNativePromise(val)) {
    attachNativeRaw(
      val,
      (innerVal) => unwrapThenableChain(innerVal, onValue, onError, depth + 1),
      onError
    );
    return;
  }
  let thenFn = null;
  try {
    thenFn = readThenableFn(val);
  } catch (getterErr) {
    onError(getterErr);
    return;
  }
  if (typeof thenFn === 'function') {
    invokeThenableOnce(
      val,
      thenFn,
      (v) => unwrapThenableChain(v, onValue, onError, depth + 1),
      onError
    );
    return;
  }
  onValue(val);
}

function resolveSafely(resolve, reject, val, depth = 0) {
  unwrapThenableChain(
    val,
    (v) => resolve(shadowThenableOnResolvedValue(v)),
    reject,
    depth
  );
}

function settleWithHandler(resolve, reject, handler, value, isRejection) {
  if (typeof handler === 'function') {
    try {
      resolveSafely(resolve, reject, handler(value), 0);
    } catch (cbErr) {
      reject(cbErr);
    }
    return;
  }
  if (isRejection) {
    reject(value);
  } else {
    resolveSafely(resolve, reject, value, 0);
  }
}

function observeThenableChain(val, onFulfilled, onRejected, resolve, reject, depth) {
  unwrapThenableChain(
    val,
    (v) => settleWithHandler(resolve, reject, onFulfilled, v, false),
    (err) => settleWithHandler(resolve, reject, onRejected, err, true),
    depth
  );
}

/**
 * Attaches native promise handlers.
 *
 * @param {unknown} nativePromise
 * @param {unknown} onFulfilled
 * @param {unknown} onRejected
 * @returns {Promise<Record<string, unknown>>}
 */
function attachNativePromiseHandlers(nativePromise, onFulfilled, onRejected) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
      attachNativeRaw(
        nativePromise,
        (v) => observeThenableChain(v, onFulfilled, onRejected, resolve, reject, 1),
        (err) => settleWithHandler(resolve, reject, onRejected, err, true)
      );
    })
  );
}

function runFinallyCallback(onFinally, onComplete, reject) {
  try {
    const finRet = onFinally();
    const obs = observeAsyncValue(
      finRet,
      () => {
        onComplete();
        return undefined;
      },
      (finErr) => {
        reject(finErr);
        return undefined;
      }
    );
    if (!obs.isAsync) {
      onComplete();
    }
  } catch (err) {
    reject(err);
  }
}

function createHardenedFinally(p, onFinally) {
  if (typeof onFinally !== 'function') {
    return attachNativePromiseHandlers(p, onFinally, onFinally);
  }
  const settled = new _Promise((resolve, reject) => {
    attachNativeRaw(
      p,
      (val) => runFinallyCallback(onFinally, () => resolveSafely(resolve, reject, val, 0), reject),
      (reason) => runFinallyCallback(onFinally, () => reject(reason), reject)
    );
  });
  return hardenReturnedPromise(settled);
}

/**
 * Hardens returned promise.
 *
 * @param {unknown} p
 * @returns {Record<string, unknown>}
 */
function hardenReturnedPromise(p) {
  pinSafePromiseConstructor(p);
  _ObjectDefineProperty(
    p,
    'then',
    makeDataDesc(
      function safeThen(onFulfilled, onRejected) {
        return attachNativePromiseHandlers(p, onFulfilled, onRejected);
      },
      true,
      false,
      true
    )
  );

  // Pin own non-enumerable `catch` and `finally` to isolate chained handlers from prototype overrides.
  _ObjectDefineProperty(
    p,
    'catch',
    makeDataDesc(
      function safeCatch(onRejected) {
        return attachNativePromiseHandlers(p, undefined, onRejected);
      },
      true,
      false,
      true
    )
  );

  _ObjectDefineProperty(
    p,
    'finally',
    makeDataDesc(
      function safeFinally(onFinally) {
        return createHardenedFinally(p, onFinally);
      },
      true,
      false,
      true
    )
  );

  return p;
}

/**
 * Constructs resolved promise.
 *
 * @param {unknown} val
 * @returns {Promise<Record<string, unknown>>}
 */
function makeResolvedPromise(val) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
      resolveSafely(resolve, reject, val, 0);
    })
  );
}

/**
 * Constructs rejected promise.
 *
 * @param {unknown} err
 * @returns {Promise<Record<string, unknown>>}
 */
function makeRejectedPromise(err) {
  return hardenReturnedPromise(
    new _Promise((_resolve, reject) => {
      reject(err);
    })
  );
}

/**
 * Observes async value.
 *
 * @param {unknown} val
 * @param {unknown} onFulfilled
 * @param {unknown} onRejected
 * @returns {Record<string, unknown>}
 */
function observeAsyncValue(val, onFulfilled, onRejected) {
  if (isNativePromise(val)) {
    return { isAsync: true, promise: attachNativePromiseHandlers(val, onFulfilled, onRejected) };
  }
  if (val !== null && (typeof val === 'object' || typeof val === 'function')) {
    let thenFn = null;
    try {
      thenFn = readThenableFn(val);
    } catch (getterErr) {
      if (typeof onRejected === 'function') {
        try {
          return { isAsync: true, promise: makeResolvedPromise(onRejected(getterErr)) };
        } catch (cbErr) {
          return { isAsync: true, promise: makeRejectedPromise(cbErr) };
        }
      }
      return { isAsync: true, promise: makeRejectedPromise(getterErr) };
    }
    if (typeof thenFn === 'function') {
      const wrappedThenable = hardenReturnedPromise(
        new _Promise((resolve, reject) => {
          invokeThenableOnce(
            val,
            thenFn,
            (v) => observeThenableChain(v, onFulfilled, onRejected, resolve, reject, 1),
            (err) => settleWithHandler(resolve, reject, onRejected, err, true)
          );
        })
      );
      return { isAsync: true, promise: wrappedThenable };
    }
  }
  return { isAsync: false, value: val };
}

/**
 * Safely executes resolve and then.
 *
 * @param {unknown} val
 * @param {unknown} onFulfilled
 * @param {unknown} onRejected
 * @returns {Promise<Record<string, unknown>>}
 */
function safeResolveAndThen(val, onFulfilled, onRejected) {
  const obs = observeAsyncValue(val, onFulfilled, onRejected);
  if (obs.isAsync) {
    return obs.promise;
  }
  if (typeof onFulfilled === 'function') {
    try {
      return makeResolvedPromise(onFulfilled(obs.value));
    } catch (err) {
      if (typeof onRejected === 'function') {
        try {
          return makeResolvedPromise(onRejected(err));
        } catch (cbErr) {
          return makeRejectedPromise(cbErr);
        }
      }
      return makeRejectedPromise(err);
    }
  }
  return makeResolvedPromise(obs.value);
}

/**
 * Invokes promise safe.
 *
 * @param {Function} invokeFn
 * @param {unknown} onResolved
 * @param {unknown} onFailed
 * @returns {Promise<Record<string, unknown>>}
 */
function invokePromiseSafe(invokeFn, onResolved, onFailed) {
  let callVal;
  try {
    callVal = invokeFn();
  } catch (err) {
    if (typeof onFailed === 'function') {
      try {
        return makeResolvedPromise(onFailed(err));
      } catch (cbErr) {
        return makeRejectedPromise(cbErr);
      }
    }
    return makeRejectedPromise(err);
  }
  return safeResolveAndThen(callVal, onResolved, onFailed);
}

module.exports = {
  _Promise,
  _PromisePrototype,
  _PromiseThen,
  pinSafePromiseConstructor,
  shadowThenableOnResolvedValue,
  hardenReturnedPromise,
  isNativePromise,
  makeResolvedPromise,
  makeRejectedPromise,
  attachNativePromiseHandlers,
  observeAsyncValue,
  safeResolveAndThen,
  invokePromiseSafe,
};
