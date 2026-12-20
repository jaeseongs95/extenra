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
const _String = String;
const _bootConsole = typeof console === 'object' && console ? console : null;
const _bootConsoleWarn = _bootConsole && typeof _bootConsole.warn === 'function' ? _bootConsole.warn : null;

function reportPromiseWarn(tag, err) {
  if (!_bootConsoleWarn) return;
  let detail;
  try {
    detail = err && typeof err.message === 'string' ? err.message : _String(err);
  } catch {
    detail = 'ERR_UNSERIALIZABLE_ERROR';
  }
  try {
    _ReflectApply(_bootConsoleWarn, _bootConsole, [`[addon-host] ${tag}: ${detail}`]);
  } catch {
    // Ignore warning sink failures.
  }
}
const _Promise = Promise;
const _PromisePrototype = Promise.prototype;
const _PromiseResolve = Promise.resolve;
const _PromiseProtoThen = Promise.prototype.then;
const _PromiseThen = Function.prototype.call.bind(_PromiseProtoThen);
const _FunctionToString = Function.prototype.call.bind(Function.prototype.toString);
const _Proxy = Proxy;
const _ReflectApply = Reflect.apply;
const _ReflectGet = Reflect.get;
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _WeakSet = WeakSet;
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _ObjectPrototype = Object.prototype;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _SymbolSpecies = typeof Symbol === 'function' ? Symbol.species : null;
const _SymbolIterator = typeof Symbol === 'function' ? Symbol.iterator : null;
const _OrigPromiseSpeciesGetter =
  _SymbolSpecies ? (_ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) || {}).get : null;
const _OrigPromiseFnString = _FunctionToString(_Promise);
const _OrigFunctionProtoString = _FunctionToString(Function.prototype);
const _OrigPromiseSpeciesGetterString =
  typeof _OrigPromiseSpeciesGetter === 'function' ? _FunctionToString(_OrigPromiseSpeciesGetter) : null;
const _NOOP = () => undefined;
const _HARDENED_PROMISES = new _WeakSet();

const _AsyncFunctionProto = _ObjectGetPrototypeOf(async function () {});
const _GeneratorFunctionProto = _ObjectGetPrototypeOf(function* () {});
const _AsyncGeneratorFunctionProto = _ObjectGetPrototypeOf(async function* () {});
const _GeneratorProto = _ObjectGetPrototypeOf((function* () {}).prototype);
const _AsyncGeneratorProto = _ObjectGetPrototypeOf((async function* () {}).prototype);
const _IteratorProto = _GeneratorProto ? _ObjectGetPrototypeOf(_GeneratorProto) : null;
const _AsyncIteratorProto = _AsyncGeneratorProto ? _ObjectGetPrototypeOf(_AsyncGeneratorProto) : null;

const MAX_RESOLVE_DEPTH = 64;
const _BUILTIN_PROTOTYPES = new _Set();
const _BUILTIN_CTOR_STRINGS = new _Set();
const _BUILTIN_PROTO_METHOD_STRINGS = new _Map();
const _BUILTIN_PROTO_CHECK_METHODS = [
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  'apply',
  'bind',
  'call',
  'getTime',
  'exec',
  'get',
  'set',
  'has',
  'delete',
  'clear',
  'subarray',
  'slice',
  'getUint8',
  'next',
  'charCodeAt',
  'toFixed',
  'valueOf',
  'toString',
];

function getNativeCodeString(fn) {
  if (typeof fn !== 'function') return null;
  try {
    const str = _FunctionToString(fn);
    return _StringEndsWith(str, '{ [native code] }') ? str : null;
  } catch {
    return null;
  }
}

function recordBuiltinProtoSignatures(proto) {
  const ctorDesc = _ObjectGetOwnPropertyDescriptor(proto, 'constructor');
  if (ctorDesc && !_ObjectHasOwn(ctorDesc, 'get') && !_ObjectHasOwn(ctorDesc, 'set')) {
    const ctorStr = getNativeCodeString(ctorDesc.value);
    if (ctorStr) {
      _SetAdd(_BUILTIN_CTOR_STRINGS, ctorStr);
    }
  }
  for (let i = 0; i < _BUILTIN_PROTO_CHECK_METHODS.length; i += 1) {
    const methodName = _BUILTIN_PROTO_CHECK_METHODS[i];
    const desc = _ObjectGetOwnPropertyDescriptor(proto, methodName);
    if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) continue;
    const fnStr = getNativeCodeString(desc.value);
    if (!fnStr) continue;
    let sigSet = _MapGet(_BUILTIN_PROTO_METHOD_STRINGS, methodName);
    if (!sigSet) {
      sigSet = new _Set();
      _MapSet(_BUILTIN_PROTO_METHOD_STRINGS, methodName, sigSet);
    }
    _SetAdd(sigSet, fnStr);
  }
}

function hasNativeBuiltinProtoSignature(obj) {
  const ctorDesc = _ObjectGetOwnPropertyDescriptor(obj, 'constructor');
  if (ctorDesc && !_ObjectHasOwn(ctorDesc, 'get') && !_ObjectHasOwn(ctorDesc, 'set')) {
    const ctorStr = getNativeCodeString(ctorDesc.value);
    if (ctorStr && _SetHas(_BUILTIN_CTOR_STRINGS, ctorStr)) {
      return true;
    }
  }
  for (let i = 0; i < _BUILTIN_PROTO_CHECK_METHODS.length; i += 1) {
    const methodName = _BUILTIN_PROTO_CHECK_METHODS[i];
    const sigSet = _MapGet(_BUILTIN_PROTO_METHOD_STRINGS, methodName);
    if (!sigSet) continue;
    const desc = _ObjectGetOwnPropertyDescriptor(obj, methodName);
    if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) continue;
    const fnStr = getNativeCodeString(desc.value);
    if (fnStr && _SetHas(sigSet, fnStr)) {
      return true;
    }
  }
  return false;
}

function isBuiltinPrototype(cur, isStrictProto) {
  if (cur === null || (typeof cur !== 'object' && typeof cur !== 'function')) {
    return false;
  }
  if (_SetHas(_BUILTIN_PROTOTYPES, cur)) {
    return true;
  }
  if (isStrictProto) {
    if (_ArrayIsArray(cur)) return true;
    if (_ObjectGetPrototypeOf(cur) === null) return true;
    if (typeof cur === 'function' && getNativeCodeString(cur) === _OrigFunctionProtoString) return true;
    return hasNativeBuiltinProtoSignature(cur);
  }
  return _ObjectGetPrototypeOf(cur) === null && hasNativeBuiltinProtoSignature(cur);
}

function addBuiltinProtoChain(proto) {
  let cur = proto;
  let hops = 0;
  while (cur !== null && (typeof cur === 'object' || typeof cur === 'function') && hops < MAX_RESOLVE_DEPTH) {
    if (_SetHas(_BUILTIN_PROTOTYPES, cur)) break;
    _SetAdd(_BUILTIN_PROTOTYPES, cur);
    recordBuiltinProtoSignatures(cur);
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
}

function readPropValueSafe(container, name, desc, isAccessor) {
  if (!isAccessor) return desc.value;
  try {
    return container[name];
  } catch {
    return undefined;
  }
}

function collectBuiltinProtosFrom(container, allowUpperAccessors) {
  if (!container || (typeof container !== 'object' && typeof container !== 'function')) return;
  const names = _ObjectGetOwnPropertyNames(container);
  for (let i = 0; i < names.length; i += 1) {
    const name = names[i];
    const desc = _ObjectGetOwnPropertyDescriptor(container, name);
    if (!desc) continue;
    const isAccessor = _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set');
    const firstCode = name.length > 0 ? _StringCharCodeAt(name, 0) : 0;
    const isUpper = firstCode >= 65 && firstCode <= 90;
    if (isAccessor && !(allowUpperAccessors && isUpper)) continue;
    const val = readPropValueSafe(container, name, desc, isAccessor);
    if (typeof val === 'function') {
      const protoDesc = _ObjectGetOwnPropertyDescriptor(val, 'prototype');
      if (protoDesc && !_ObjectHasOwn(protoDesc, 'get') && !_ObjectHasOwn(protoDesc, 'set')) {
        addBuiltinProtoChain(protoDesc.value);
      }
    } else if (allowUpperAccessors && isUpper && val && typeof val === 'object' && val !== container) {
      collectBuiltinProtosFrom(val, false);
    }
  }
}

// Seed core, intrinsic, iterator, and all boot-time global/DOM/Node/namespace constructor prototypes
// before any plugin runs so subclass prototypes (e.g. HTMLDivElement, Buffer, Intl.*) are covered.
addBuiltinProtoChain(_ObjectPrototype);
addBuiltinProtoChain(Function.prototype);
addBuiltinProtoChain(_PromisePrototype);
addBuiltinProtoChain(_AsyncFunctionProto);
addBuiltinProtoChain(_GeneratorFunctionProto);
addBuiltinProtoChain(_AsyncGeneratorFunctionProto);
addBuiltinProtoChain(_GeneratorProto);
addBuiltinProtoChain(_AsyncGeneratorProto);
addBuiltinProtoChain(_IteratorProto);
addBuiltinProtoChain(_AsyncIteratorProto);
if (_SymbolIterator) {
  addBuiltinProtoChain(_ObjectGetPrototypeOf(([])[_SymbolIterator]()));
  addBuiltinProtoChain(_ObjectGetPrototypeOf((new Map())[_SymbolIterator]()));
  addBuiltinProtoChain(_ObjectGetPrototypeOf((new _Set())[_SymbolIterator]()));
  addBuiltinProtoChain(_ObjectGetPrototypeOf(('')[_SymbolIterator]()));
}
collectBuiltinProtosFrom(globalThis, true);
const _bootWindowDesc = _ObjectGetOwnPropertyDescriptor(globalThis, 'window');
if (
  _bootWindowDesc &&
  !_ObjectHasOwn(_bootWindowDesc, 'get') &&
  _bootWindowDesc.value &&
  typeof _bootWindowDesc.value === 'object' &&
  _bootWindowDesc.value !== globalThis
) {
  collectBuiltinProtosFrom(_bootWindowDesc.value, true);
}
const _bootDocDesc = _ObjectGetOwnPropertyDescriptor(globalThis, 'document');
if (
  _bootDocDesc &&
  !_ObjectHasOwn(_bootDocDesc, 'get') &&
  _bootDocDesc.value &&
  typeof _bootDocDesc.value === 'object'
) {
  addBuiltinProtoChain(_ObjectGetPrototypeOf(_bootDocDesc.value));
}

function createThenableGuardHandler(unconditionalThenMask) {
  const handler = _ObjectCreate(null);
  handler.get = function getGuard(target, prop, receiver) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(target, prop);
    if (prop === 'then' && (unconditionalThenMask || !ownDesc)) {
      if (!ownDesc || ownDesc.configurable || ownDesc.writable || _ObjectHasOwn(ownDesc, 'get')) {
        return undefined;
      }
    }
    if (ownDesc) {
      if (!ownDesc.configurable && !ownDesc.writable && !_ObjectHasOwn(ownDesc, 'get')) {
        return ownDesc.value;
      }
      if (!ownDesc.configurable && _ObjectHasOwn(ownDesc, 'get') && ownDesc.get === undefined) {
        return undefined;
      }
    }
    const val = _ReflectGet(target, prop, target);
    if (typeof val === 'function' && prop !== 'constructor') {
      return function boundSlotSafeMethod() {
        const callThis = this === receiver || this === undefined ? target : this;
        return _ReflectApply(val, callThis, arguments);
      };
    }
    return val;
  };
  return handler;
}

const _FROZEN_THENABLE_GUARD_HANDLER = createThenableGuardHandler(false);
const _UNCONDITIONAL_THENABLE_MASK_HANDLER = createThenableGuardHandler(true);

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

function isNativePromiseCtorSpeciesSafe(ctor, expectedProto) {
  if (typeof ctor !== 'function') return false;
  if (ctor === _Promise) return isPromiseSpeciesUnpoisoned();
  if (!_SymbolSpecies || !_OrigPromiseSpeciesGetterString) return false;
  if (expectedProto !== undefined) {
    const ctorProtoDesc = _ObjectGetOwnPropertyDescriptor(ctor, 'prototype');
    if (
      !ctorProtoDesc ||
      _ObjectHasOwn(ctorProtoDesc, 'get') ||
      _ObjectHasOwn(ctorProtoDesc, 'set') ||
      ctorProtoDesc.value !== expectedProto
    ) {
      return false;
    }
  }
  try {
    if (_FunctionToString(ctor) !== _OrigPromiseFnString) return false;
    const speciesDesc = _ObjectGetOwnPropertyDescriptor(ctor, _SymbolSpecies);
    if (!speciesDesc) return false;
    const speciesGet = _ObjectHasOwn(speciesDesc, 'get') ? speciesDesc.get : undefined;
    const speciesSet = _ObjectHasOwn(speciesDesc, 'set') ? speciesDesc.set : undefined;
    return _Boolean(
      typeof speciesGet === 'function' &&
        !speciesSet &&
        _FunctionToString(speciesGet) === _OrigPromiseSpeciesGetterString
    );
  } catch {
    return false;
  }
}

function isNonExtensiblePromiseSpeciesSafe(p) {
  if (_ObjectHasOwn(p, 'constructor')) {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!ownDesc || _ObjectHasOwn(ownDesc, 'get') || _ObjectHasOwn(ownDesc, 'set')) return false;
    const ownVal = _ObjectHasOwn(ownDesc, 'value') ? ownDesc.value : undefined;
    if (ownVal === undefined) return true;
    return isNativePromiseCtorSpeciesSafe(ownVal, undefined);
  }
  const proto = _ObjectGetPrototypeOf(p);
  if (proto === null) {
    return true;
  }
  const protoDesc = _ObjectGetOwnPropertyDescriptor(proto, 'constructor');
  if (
    !protoDesc ||
    _ObjectHasOwn(protoDesc, 'get') ||
    _ObjectHasOwn(protoDesc, 'set') ||
    !_ObjectHasOwn(protoDesc, 'value')
  ) {
    return false;
  }
  if (proto === _PromisePrototype) {
    return protoDesc.value === _Promise && isPromiseSpeciesUnpoisoned();
  }
  return isNativePromiseCtorSpeciesSafe(protoDesc.value, proto);
}

function readStaticDataConstructor(val) {
  let cur = val;
  let hops = 0;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (_ObjectHasOwn(cur, 'constructor')) {
      const desc = _ObjectGetOwnPropertyDescriptor(cur, 'constructor');
      if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) return null;
      return _ObjectHasOwn(desc, 'value') ? desc.value : undefined;
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return cur === null ? undefined : null;
}

function tryPatchOwnConstructor(target, ctorValue) {
  if (!_ObjectIsExtensible(target)) {
    return null;
  }
  try {
    const hadOwn = _ObjectHasOwn(target, 'constructor');
    const prevDesc = hadOwn ? cloneOwnDescriptorSafe(_ObjectGetOwnPropertyDescriptor(target, 'constructor')) : null;
    if (hadOwn && prevDesc && !prevDesc.configurable) {
      return null;
    }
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
  } catch (restoreErr) {
    reportPromiseWarn('promise-safe:restoreOwnConstructor', restoreErr);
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
    const existing = _ObjectGetOwnPropertyDescriptor(p, 'constructor');
    if (!existing || existing.configurable) {
      let pinned = false;
      try {
        _ObjectDefineProperty(p, 'constructor', makeDataDesc(undefined, true, false, true));
        pinned = true;
      } catch (defineErr) {
        reportPromiseWarn('promise-safe:pinSafePromiseConstructor', defineErr);
      }
      if (pinned) return;
    }
  }
  // Non-extensible or non-configurable Promise — fail closed unless species is provably unpoisoned.
  if (isNonExtensiblePromiseSpeciesSafe(p)) {
    return;
  }
  throw new _Error(errorCode);
}

function inspectBuiltinProtoThen(val) {
  let cur = _ObjectGetPrototypeOf(val);
  let hops = 0;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (isBuiltinPrototype(cur, true) && _ObjectHasOwn(cur, 'then')) {
      const desc = _ObjectGetOwnPropertyDescriptor(cur, 'then') || null;
      if (
        cur === _PromisePrototype &&
        desc &&
        !_ObjectHasOwn(desc, 'get') &&
        !_ObjectHasOwn(desc, 'set') &&
        desc.value === _PromiseProtoThen
      ) {
        cur = _ObjectGetPrototypeOf(cur);
        hops += 1;
        continue;
      }
      return { desc, truncated: false };
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return { desc: null, truncated: cur !== null };
}

function hasNoStaticSpecies(ctor) {
  if (!_SymbolSpecies) return true;
  let cur = ctor;
  let hops = 0;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (_ObjectHasOwn(cur, _SymbolSpecies)) {
      const desc = _ObjectGetOwnPropertyDescriptor(cur, _SymbolSpecies);
      if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) return false;
      return desc.value === undefined || desc.value === null;
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  return cur === null;
}

function probePromiseBrandOnTarget(val, patchTarget) {
  const saved = _SymbolSpecies ? tryPatchOwnConstructor(patchTarget, _PROMISE_BRAND_PROBE_CTOR) : null;
  if (!saved) return null;
  try {
    invokePromiseBrandProbe(val);
    return false;
  } catch (probeErr) {
    return probeErr === _PROMISE_BRAND_SENTINEL;
  } finally {
    restoreOwnConstructor(patchTarget, saved);
  }
}

function silenceTransientPromise(p) {
  const saved = tryPatchOwnConstructor(p, undefined);
  try {
    invokePromiseNoopThen(p);
  } catch (err) {
    reportPromiseWarn('promise-safe:silenceTransientPromise', err);
  } finally {
    restoreOwnConstructor(p, saved);
  }
}

function hasPoisonedBuiltinProtoThen(val) {
  const info = inspectBuiltinProtoThen(val);
  return info.desc !== null || info.truncated;
}

function isOwnThenShadowVerified(val) {
  const verifyDesc = _ObjectGetOwnPropertyDescriptor(val, 'then');
  if (
    !verifyDesc ||
    _ObjectHasOwn(verifyDesc, 'get') ||
    _ObjectHasOwn(verifyDesc, 'set') ||
    verifyDesc.value !== undefined
  ) {
    return false;
  }
  try {
    return _ReflectGet(val, 'then', val) === undefined;
  } catch {
    return false;
  }
}

/**
 * Shadows thenable on resolved value.
 *
 * @param {unknown} val
 * @returns {Record<string, unknown>}
 */
function shadowThenableOnResolvedValue(val) {
  // Shadow non-enumerable own `then: undefined` on extensible objects/functions, verify that
  // Proxy `defineProperty`/`get` traps did not spoof the shadow, and guard non-extensible
  // (frozen/sealed) values with a method-binding Proxy when any built-in prototype is poisoned.
  if (val !== null && (typeof val === 'object' || typeof val === 'function') && !_ObjectHasOwn(val, 'then')) {
    if (_ObjectIsExtensible(val)) {
      try {
        _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, true, false, true));
      } catch {
        return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
      }
      if (isOwnThenShadowVerified(val)) {
        return val;
      }
      return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
    }
    if (hasPoisonedBuiltinProtoThen(val)) {
      return new _Proxy(val, _FROZEN_THENABLE_GUARD_HANDLER);
    }
    try {
      const directThen = _ReflectGet(val, 'then', val);
      if (typeof directThen === 'function') {
        return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
      }
    } catch {
      return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
    }
  }
  return val;
}

function readThenableFn(val) {
  // Walk the prototype chain before any built-in prototype. Any `then` installed on
  // built-in prototypes or beyond MAX_RESOLVE_DEPTH in a shared realm must NEVER be
  // adopted as a custom thenable.
  let cur = val;
  let hops = 0;
  let hitBuiltin = false;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (isBuiltinPrototype(cur, hops > 0)) {
      hitBuiltin = true;
      break;
    }
    if (_ObjectHasOwn(cur, 'then')) {
      const thenFn = _ReflectGet(val, 'then', val);
      return typeof thenFn === 'function' ? thenFn : null;
    }
    cur = _ObjectGetPrototypeOf(cur);
    hops += 1;
  }
  if (!hitBuiltin && cur !== null) {
    return null;
  }
  // Catch Proxy `get` traps that synthesize `.then` without exposing an own property.
  const protoInfo = hitBuiltin ? inspectBuiltinProtoThen(val) : { desc: null, truncated: false };
  if (protoInfo.truncated) {
    return null;
  }
  const builtinThenDesc = protoInfo.desc;
  if (!builtinThenDesc) {
    const directThen = _ReflectGet(val, 'then', val);
    return typeof directThen === 'function' ? directThen : null;
  }
  if (!_ObjectHasOwn(builtinThenDesc, 'get')) {
    const directThen = _ReflectGet(val, 'then', val);
    if (directThen !== builtinThenDesc.value && typeof directThen === 'function') {
      return directThen;
    }
  }
  return null;
}

function invokePromiseBrandProbe(target) {
  // Throws synchronously: TypeError on non-Promise, or _PROMISE_BRAND_SENTINEL before PerformPromiseThen on native Promise.
  void _ReflectApply(_PromiseProtoThen, target, [undefined, undefined]);
}

function invokePromiseNoopThen(target) {
  void _ReflectApply(_PromiseProtoThen, target, [_NOOP, _NOOP]);
}

/**
 * Checks whether native promise.
 *
 * @param {unknown} val
 * @returns {boolean}
 */
function isNativePromise(val) {
  if (val === null || typeof val !== 'object') return false;
  if (_WeakSetHas(_HARDENED_PROMISES, val)) return true;
  const directProbe = probePromiseBrandOnTarget(val, val);
  if (directProbe !== null) return directProbe;
  if (!_ObjectHasOwn(val, 'constructor')) {
    const proto = _ObjectGetPrototypeOf(val);
    if (proto !== null && !isBuiltinPrototype(proto, true)) {
      const protoProbe = probePromiseBrandOnTarget(val, proto);
      if (protoProbe !== null) return protoProbe;
    }
  }
  // Non-extensible objects or non-configurable own constructor: verify real [[PromiseState]] slot,
  // never fall back to prototype-chain guessing or Symbol.toStringTag.
  const staticCtor = readStaticDataConstructor(val);
  if (isNonExtensiblePromiseSpeciesSafe(val) || (typeof staticCtor === 'function' && hasNoStaticSpecies(staticCtor))) {
    try {
      invokePromiseNoopThen(val);
      return true;
    } catch {
      return false;
    }
  }
  if (staticCtor === _Promise && !_ObjectHasOwn(val, 'then') && !hasPoisonedBuiltinProtoThen(val)) {
    try {
      const resolved = _ReflectApply(_PromiseResolve, _Promise, [val]);
      if (resolved === val) return true;
      silenceTransientPromise(resolved);
      return false;
    } catch {
      return false;
    }
  }
  return false;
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

function canDefineHardenedProps(p) {
  if (!_ObjectIsExtensible(p)) return false;
  const props = ['then', 'catch', 'finally'];
  for (let i = 0; i < props.length; i += 1) {
    const desc = _ObjectGetOwnPropertyDescriptor(p, props[i]);
    if (desc && !desc.configurable) return false;
  }
  return true;
}

/**
 * Hardens returned promise.
 *
 * @param {unknown} p
 * @returns {Record<string, unknown>}
 */
function hardenReturnedPromise(p) {
  if (!canDefineHardenedProps(p)) {
    return attachNativePromiseHandlers(p, undefined, undefined);
  }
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

  _WeakSetAdd(_HARDENED_PROMISES, p);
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
 * @param {unknown} [onFulfilled]
 * @param {unknown} [onRejected]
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
 * @param {unknown} [onResolved]
 * @param {unknown} [onFailed]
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
