'use strict';

/**
 * Shared-world (World 998) Promise & Thenable Primordial Guard (D-0013 / R1-F2 / R2-F3).
 *
 * Captures native Promise & Object/Reflect primordials at module load BEFORE any plugin
 * executes, so host async runners, service-bus calls, event/settings callbacks, and bridge
 * wrappers remain immune to global Promise.prototype.then/catch/finally/constructor,
 * Promise.resolve/reject, Promise[Symbol.species], and Object.prototype.then pollution.
 */

const _Error = Error;
const _Promise = Promise;
const _PromisePrototype = Promise.prototype;
const _PromiseProtoThen = Promise.prototype.then;
const _PromiseThen = Function.prototype.call.bind(_PromiseProtoThen);
const _ReflectApply = Reflect.apply;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectProtoToString = Object.prototype.toString;
const _SymbolSpecies = typeof Symbol === 'function' ? Symbol.species : null;
const _OrigPromiseSpeciesGetter =
  _SymbolSpecies ? (_ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) || {}).get : null;

function makeDataDesc(value, writable, enumerable, configurable) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = writable;
  desc.enumerable = enumerable;
  desc.configurable = configurable;
  return desc;
}

function isNonExtensiblePromiseSpeciesSafe(p) {
  if (_ObjectHasOwn(p, 'constructor')) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    return Boolean(ownDesc && !ownDesc.get && !ownDesc.set && ownDesc.value === undefined);
  }
  const protoDesc = _ObjectGetOwnPropertyDescriptor(_PromisePrototype, 'constructor');
  const speciesDesc = _SymbolSpecies ? _ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) : null;
  return Boolean(
    protoDesc &&
      !protoDesc.get &&
      !protoDesc.set &&
      protoDesc.value === _Promise &&
      (!_SymbolSpecies || (speciesDesc && speciesDesc.get === _OrigPromiseSpeciesGetter && !speciesDesc.set))
  );
}

function pinSafePromiseConstructor(p, errorCode = 'ERR_SERVICE_PROMISE_UNSAFE') {
  if (_ObjectIsExtensible(p)) {
    _ObjectDefineProperty(p, 'constructor', makeDataDesc(undefined, true, false, true));
    return;
  }
  // R4-BLK-01: Non-extensible Promise — fail closed unless constructor & Promise[Symbol.species] are provably unpoisoned.
  if (isNonExtensiblePromiseSpeciesSafe(p)) {
    return;
  }
  throw new _Error(errorCode);
}

function shadowThenableOnResolvedValue(val) {
  // R5-BLK-01 / R6-BLK-01: Shadow non-enumerable own `then: undefined` on extensible objects/arrays/Dates
  // so ECMA-262 Promise Resolve Functions & caller `await` never walk `Object.prototype.then`,
  // without throwing TypeError on frozen/sealed/non-extensible values.
  if (val !== null && typeof val === 'object' && !_ObjectHasOwn(val, 'then') && _ObjectIsExtensible(val)) {
    _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, true, false, true));
  }
  return val;
}

function hardenReturnedPromise(p) {
  pinSafePromiseConstructor(p);
  _ObjectDefineProperty(
    p,
    'then',
    makeDataDesc(
      function safeThen(onFulfilled, onRejected) {
        return hardenReturnedPromise(_PromiseThen(p, onFulfilled, onRejected));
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
        return hardenReturnedPromise(_PromiseThen(p, undefined, onRejected));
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
          return hardenReturnedPromise(_PromiseThen(p, onFinally, onFinally));
        }
        const settled = new _Promise((resolve, reject) => {
          _PromiseThen(
            p,
            (val) => {
              try {
                const finRet = onFinally();
                if (isNativePromise(finRet)) {
                  pinSafePromiseConstructor(finRet);
                  _PromiseThen(finRet, () => resolve(shadowThenableOnResolvedValue(val)), reject);
                } else {
                  resolve(shadowThenableOnResolvedValue(val));
                }
              } catch (err) {
                reject(err);
              }
            },
            (reason) => {
              try {
                const finRet = onFinally();
                if (isNativePromise(finRet)) {
                  pinSafePromiseConstructor(finRet);
                  _PromiseThen(finRet, () => reject(reason), reject);
                } else {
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

function isNativePromise(val) {
  if (val === null || typeof val !== 'object') return false;
  try {
    return _ObjectGetPrototypeOf(val) === _PromisePrototype || _ReflectApply(_ObjectProtoToString, val, []) === '[object Promise]';
  } catch (_e) {
    return false;
  }
}

function makeResolvedPromise(val) {
  return hardenReturnedPromise(
    new _Promise((resolve) => {
      resolve(isNativePromise(val) ? val : shadowThenableOnResolvedValue(val));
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

function settleWithHandler(resolve, reject, handler, value, isRejection) {
  if (typeof handler === 'function') {
    try {
      const out = handler(value);
      resolve(isNativePromise(out) ? out : shadowThenableOnResolvedValue(out));
    } catch (cbErr) {
      reject(cbErr);
    }
    return;
  }
  if (isRejection) {
    reject(value);
  } else {
    resolve(isNativePromise(value) ? value : shadowThenableOnResolvedValue(value));
  }
}

function attachNativePromiseHandlers(nativePromise, onFulfilled, onRejected) {
  return hardenReturnedPromise(
    new _Promise((resolve, reject) => {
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
        } catch (_e) {}
      } else if (!isNonExtensiblePromiseSpeciesSafe(nativePromise)) {
        settleWithHandler(resolve, reject, onRejected, new _Error('ERR_PROMISE_UNSAFE'), true);
        return;
      }
      try {
        _ReflectApply(_PromiseProtoThen, nativePromise, [
          (v) => settleWithHandler(resolve, reject, onFulfilled, v, false),
          (err) => settleWithHandler(resolve, reject, onRejected, err, true),
        ]);
      } catch (attachErr) {
        settleWithHandler(resolve, reject, onRejected, attachErr, true);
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
      thenFn = val.then;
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
                settleWithHandler(resolve, reject, onFulfilled, v, false);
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
