'use strict';

/**
 * Shared-world (World 998) Promise & Thenable Primordial Guard (D-0013 / R1-F2 / R2-F3 / R3-F1).
 *
 * Captures native Promise & Object/Reflect primordials at module load BEFORE any plugin
 * executes, so host async runners, service-bus calls, event/settings callbacks, and bridge
 * wrappers remain immune to global Promise.prototype.then/catch/finally/constructor,
 * Promise.prototype[Symbol.toStringTag], Promise.resolve/reject, Promise[Symbol.species],
 * and Object.prototype.then pollution.
 */

const _Error = Error;
const _Promise = Promise;
const _PromisePrototype = Promise.prototype;
const _PromiseProtoThen = Promise.prototype.then;
const _PromiseThen = Function.prototype.call.bind(_PromiseProtoThen);
const _ReflectApply = Reflect.apply;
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

const MAX_RESOLVE_DEPTH = 64;

function makeDataDesc(value, writable, enumerable, configurable) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = writable;
  desc.enumerable = enumerable;
  desc.configurable = configurable;
  return desc;
}

// F1-b: Unforgeable [[PromiseState]] brand probe via ECMA-262 27.2.5.4 Step 2 (IsPromise) ->
// Step 3 (SpeciesConstructor) -> Step 4 (NewPromiseCapability) BEFORE Step 5 (PerformPromiseThen).
// Throws _PROMISE_BRAND_SENTINEL before any reaction is attached, immune to Symbol.toStringTag spoofing.
const _PROMISE_BRAND_SENTINEL = _ObjectCreate(null);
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

function isPromiseSpeciesUnpoisoned() {
  if (!_SymbolSpecies) return true;
  const speciesDesc = _ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies);
  return Boolean(speciesDesc && speciesDesc.get === _OrigPromiseSpeciesGetter && !speciesDesc.set);
}

function isNonExtensiblePromiseSpeciesSafe(p) {
  if (_ObjectHasOwn(p, 'constructor')) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!ownDesc || ownDesc.get || ownDesc.set) return false;
    if (ownDesc.value === undefined) return true;
    return ownDesc.value === _Promise && isPromiseSpeciesUnpoisoned();
  }
  const proto = _ObjectGetPrototypeOf(p);
  if (proto === null) {
    return true;
  }
  if (proto !== _PromisePrototype) {
    return false;
  }
  const protoDesc = _ObjectGetOwnPropertyDescriptor(_PromisePrototype, 'constructor');
  return Boolean(protoDesc && !protoDesc.get && !protoDesc.set && protoDesc.value === _Promise && isPromiseSpeciesUnpoisoned());
}

function pinSafePromiseConstructor(p, errorCode = 'ERR_SERVICE_PROMISE_UNSAFE') {
  if (_ObjectIsExtensible(p)) {
    try {
      _ObjectDefineProperty(p, 'constructor', makeDataDesc(undefined, true, false, true));
      return;
    } catch (_e) {
      // Non-configurable own constructor on an extensible Promise — fall through to species safety check.
    }
  }
  // R4-BLK-01: Non-extensible or non-configurable Promise — fail closed unless species is provably unpoisoned.
  if (isNonExtensiblePromiseSpeciesSafe(p)) {
    return;
  }
  throw new _Error(errorCode);
}

function shadowThenableOnResolvedValue(val) {
  // R5-BLK-01 / R6-BLK-01 / F1-d: Shadow non-enumerable own `then: undefined` on extensible objects/arrays/Dates
  // so ECMA-262 Promise Resolve Functions & caller `await` never walk `Object.prototype.then`,
  // without throwing TypeError on frozen/sealed/non-extensible values.
  if (val !== null && typeof val === 'object' && !_ObjectHasOwn(val, 'then') && _ObjectIsExtensible(val)) {
    _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, true, false, true));
  }
  return val;
}

function hasCustomProtoThen(val) {
  let cur = val;
  let hops = 0;
  while (cur !== null && cur !== _ObjectPrototype && hops < MAX_RESOLVE_DEPTH) {
    if (_ObjectHasOwn(cur, 'then')) return true;
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return false;
}

function readThenableFn(val) {
  // F1-d: When Object.prototype.then is polluted, ignore inheritance solely from Object.prototype
  // so normal host/plugin objects are never misclassified as hanging/throwing thenables.
  if (_ObjectHasOwn(_ObjectPrototype, 'then') && !hasCustomProtoThen(val)) {
    return null;
  }
  const thenFn = val.then;
  return typeof thenFn === 'function' ? thenFn : null;
}

function isNativePromise(val) {
  if (val === null || typeof val !== 'object') return false;
  if (_SymbolSpecies && _ObjectIsExtensible(val)) {
    let hadOwnCtor = false;
    let prevCtorDesc = null;
    let patched = false;
    try {
      hadOwnCtor = _ObjectHasOwn(val, 'constructor');
      if (hadOwnCtor) {
        prevCtorDesc = _ObjectGetOwnPropertyDescriptor(val, 'constructor');
      }
      _ObjectDefineProperty(val, 'constructor', makeDataDesc(_PROMISE_BRAND_PROBE_CTOR, true, false, true));
      patched = true;
    } catch (_defineErr) {
      patched = false;
    }
    if (patched) {
      try {
        _ReflectApply(_PromiseProtoThen, val, [undefined, undefined]);
        return false;
      } catch (probeErr) {
        return probeErr === _PROMISE_BRAND_SENTINEL;
      } finally {
        try {
          if (hadOwnCtor && prevCtorDesc) {
            _ObjectDefineProperty(val, 'constructor', prevCtorDesc);
          } else {
            delete val.constructor;
          }
        } catch (_restoreErr) {}
      }
    }
  }
  // Fallback for non-extensible objects or non-configurable own constructor: never trust Symbol.toStringTag.
  try {
    return _ObjectProtoIsPrototypeOf(_PromisePrototype, val);
  } catch (_e) {
    return false;
  }
}

function attachNativeRaw(nativePromise, onFulfilled, onRejected) {
  let hadOwnCtor = false;
  let prevCtorDesc = null;
  let patchedCtor = false;
  if (_ObjectIsExtensible(nativePromise)) {
    try {
      hadOwnCtor = _ObjectHasOwn(nativePromise, 'constructor');
      if (hadOwnCtor) {
        prevCtorDesc = _ObjectGetOwnPropertyDescriptor(nativePromise, 'constructor');
      }
      _ObjectDefineProperty(nativePromise, 'constructor', makeDataDesc(undefined, true, false, true));
      patchedCtor = true;
    } catch (_e) {
      patchedCtor = false;
    }
  }
  if (!patchedCtor && !isNonExtensiblePromiseSpeciesSafe(nativePromise)) {
    onRejected(new _Error('ERR_PROMISE_UNSAFE'));
    return;
  }
  try {
    _ReflectApply(_PromiseProtoThen, nativePromise, [onFulfilled, onRejected]);
  } catch (attachErr) {
    onRejected(attachErr);
  } finally {
    if (patchedCtor) {
      try {
        if (hadOwnCtor && prevCtorDesc) {
          _ObjectDefineProperty(nativePromise, 'constructor', prevCtorDesc);
        } else {
          delete nativePromise.constructor;
        }
      } catch (_e) {}
    }
  }
}

// F1-a & F1-c: Unified recursive unwrapper for native Promises and custom thenables.
// Never passes an unhardened native Promise or Object.prototype.then-inherited object to resolve(),
// and recursively observes rejecting native Promises resolved inside custom thenables.
function unwrapThenableChain(val, onValue, onError, depth = 0) {
  if (depth > MAX_RESOLVE_DEPTH) {
    onError(new _Error('ERR_PROMISE_RESOLUTION_DEPTH'));
    return;
  }
  if (val !== null && (typeof val === 'object' || typeof val === 'function')) {
    if (isNativePromise(val)) {
      attachNativeRaw(
        val,
        (innerVal) => unwrapThenableChain(innerVal, onValue, onError, depth + 1),
        (innerErr) => onError(innerErr)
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
      let settled = false;
      try {
        _ReflectApply(thenFn, val, [
          (v) => {
            if (settled) return;
            settled = true;
            unwrapThenableChain(v, onValue, onError, depth + 1);
          },
          (err) => {
            if (settled) return;
            settled = true;
            onError(err);
          },
        ]);
      } catch (thenErr) {
        if (!settled) {
          settled = true;
          onError(thenErr);
        }
      }
      return;
    }
  }
  onValue(val);
}

function resolveSafely(resolve, reject, val, depth = 0) {
  unwrapThenableChain(
    val,
    (v) => resolve(shadowThenableOnResolvedValue(v)),
    (err) => reject(err),
    depth
  );
}

function settleWithHandler(resolve, reject, handler, value, isRejection) {
  if (typeof handler === 'function') {
    try {
      const out = handler(value);
      resolveSafely(resolve, reject, out, 0);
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

  // R5-BLK-02: Pin own non-enumerable `catch` and `finally` so poisoned Promise.prototype.catch/finally cannot hijack chains.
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
        if (typeof onFinally !== 'function') {
          return attachNativePromiseHandlers(p, onFinally, onFinally);
        }
        const settled = new _Promise((resolve, reject) => {
          attachNativeRaw(
            p,
            (val) => {
              try {
                const finRet = onFinally();
                const obs = observeAsyncValue(
                  finRet,
                  () => {
                    resolveSafely(resolve, reject, val, 0);
                    return undefined;
                  },
                  (finErr) => {
                    reject(finErr);
                    return undefined;
                  }
                );
                if (!obs.isAsync) {
                  resolveSafely(resolve, reject, val, 0);
                }
              } catch (err) {
                reject(err);
              }
            },
            (reason) => {
              try {
                const finRet = onFinally();
                const obs = observeAsyncValue(
                  finRet,
                  () => {
                    reject(reason);
                    return undefined;
                  },
                  (finErr) => {
                    reject(finErr);
                    return undefined;
                  }
                );
                if (!obs.isAsync) {
                  reject(reason);
                }
              } catch (err) {
                reject(err);
              }
            }
          );
        });
        return hardenReturnedPromise(settled);
      },
      true,
      false,
      true
    )
  );

  return p;
}

function makeResolvedPromise(val) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
      resolveSafely(resolve, reject, val, 0);
    })
  );
}

function makeRejectedPromise(err) {
  return hardenReturnedPromise(
    new _Promise((_resolve, reject) => {
      reject(err);
    })
  );
}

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
          let settled = false;
          try {
            _ReflectApply(thenFn, val, [
              (v) => {
                if (settled) return;
                settled = true;
                observeThenableChain(v, onFulfilled, onRejected, resolve, reject, 1);
              },
              (err) => {
                if (settled) return;
                settled = true;
                settleWithHandler(resolve, reject, onRejected, err, true);
              },
            ]);
          } catch (thenErr) {
            if (!settled) {
              settled = true;
              settleWithHandler(resolve, reject, onRejected, thenErr, true);
            }
          }
        })
      );
      return { isAsync: true, promise: wrappedThenable };
    }
  }
  return { isAsync: false, value: val };
}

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
};
