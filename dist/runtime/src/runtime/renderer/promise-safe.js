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
const _ReflectHas = Reflect.has;
const _ReflectConstruct = Reflect.construct;
const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _WeakSet = WeakSet;
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _WeakMapHas = Function.prototype.call.bind(WeakMap.prototype.has);
const _ObjectPrototype = Object.prototype;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetOwnPropertySymbols =
  typeof Object.getOwnPropertySymbols === 'function' ? Object.getOwnPropertySymbols : null;
const _ObjectKeys = Object.keys;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ErrorIsError = typeof _Error.isError === 'function' ? _Error.isError : null;
const _ArrayIsArray = Array.isArray;
const _Date = Date;
const _DateGetTime = Function.prototype.call.bind(Date.prototype.getTime);
const _RegExp = RegExp;
const _RegExpSourceDesc = _ObjectGetOwnPropertyDescriptor(RegExp.prototype, 'source');
const _RegExpSourceGet =
  _RegExpSourceDesc && typeof _RegExpSourceDesc.get === 'function'
    ? Function.prototype.call.bind(_RegExpSourceDesc.get)
    : null;
const _RegExpFlagsDesc = _ObjectGetOwnPropertyDescriptor(RegExp.prototype, 'flags');
const _RegExpFlagsGet =
  _RegExpFlagsDesc && typeof _RegExpFlagsDesc.get === 'function'
    ? Function.prototype.call.bind(_RegExpFlagsDesc.get)
    : null;
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapClear = Function.prototype.call.bind(Map.prototype.clear);
const _MapForEach = Function.prototype.call.bind(Map.prototype.forEach);
const _MapSizeDesc = _ObjectGetOwnPropertyDescriptor(Map.prototype, 'size');
const _MapSizeGet =
  _MapSizeDesc && typeof _MapSizeDesc.get === 'function'
    ? Function.prototype.call.bind(_MapSizeDesc.get)
    : null;
const _SetClear = Function.prototype.call.bind(Set.prototype.clear);
const _SetSizeDesc = _ObjectGetOwnPropertyDescriptor(Set.prototype, 'size');
const _SetSizeGet =
  _SetSizeDesc && typeof _SetSizeDesc.get === 'function'
    ? Function.prototype.call.bind(_SetSizeDesc.get)
    : null;
const _SetForEach = Function.prototype.call.bind(Set.prototype.forEach);
const _ArrayBufferByteLengthDesc =
  typeof ArrayBuffer === 'function' ? _ObjectGetOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength') : null;
const _ArrayBufferByteLengthGet =
  _ArrayBufferByteLengthDesc && typeof _ArrayBufferByteLengthDesc.get === 'function'
    ? Function.prototype.call.bind(_ArrayBufferByteLengthDesc.get)
    : null;
const _SharedArrayBufferByteLengthDesc =
  typeof SharedArrayBuffer === 'function'
    ? _ObjectGetOwnPropertyDescriptor(SharedArrayBuffer.prototype, 'byteLength')
    : null;
const _SharedArrayBufferByteLengthGet =
  _SharedArrayBufferByteLengthDesc && typeof _SharedArrayBufferByteLengthDesc.get === 'function'
    ? Function.prototype.call.bind(_SharedArrayBufferByteLengthDesc.get)
    : null;
const _DataViewByteLengthDesc =
  typeof DataView === 'function' ? _ObjectGetOwnPropertyDescriptor(DataView.prototype, 'byteLength') : null;
const _DataViewByteLengthGet =
  _DataViewByteLengthDesc && typeof _DataViewByteLengthDesc.get === 'function'
    ? Function.prototype.call.bind(_DataViewByteLengthDesc.get)
    : null;
const _TypedArrayProto =
  typeof Uint8Array === 'function' ? _ObjectGetPrototypeOf(Uint8Array.prototype) : null;
const _TypedArrayByteLengthDesc =
  _TypedArrayProto ? _ObjectGetOwnPropertyDescriptor(_TypedArrayProto, 'byteLength') : null;
const _TypedArrayByteLengthGet =
  _TypedArrayByteLengthDesc && typeof _TypedArrayByteLengthDesc.get === 'function'
    ? Function.prototype.call.bind(_TypedArrayByteLengthDesc.get)
    : null;
const _NumberValueOf = Function.prototype.call.bind(Number.prototype.valueOf);
const _StringValueOf = Function.prototype.call.bind(String.prototype.valueOf);
const _BooleanValueOf = Function.prototype.call.bind(Boolean.prototype.valueOf);
const _SymbolValueOf =
  typeof Symbol === 'function' ? Function.prototype.call.bind(Symbol.prototype.valueOf) : null;
const _BigIntValueOf =
  typeof BigInt === 'function' ? Function.prototype.call.bind(BigInt.prototype.valueOf) : null;
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _SymbolSpecies = typeof Symbol === 'function' ? Symbol.species : null;
const _SymbolIterator = typeof Symbol === 'function' ? Symbol.iterator : null;
const _SymbolToStringTag = typeof Symbol === 'function' ? Symbol.toStringTag : null;
const _OrigPromiseSpeciesGetter =
  _SymbolSpecies ? (_ObjectGetOwnPropertyDescriptor(_Promise, _SymbolSpecies) || {}).get : null;
const _OrigPromiseFnString = _FunctionToString(_Promise);
const _OrigFunctionProtoString = _FunctionToString(Function.prototype);
const _OrigObjectCtorString = _FunctionToString(Object);
const _OrigPromiseSpeciesGetterString =
  typeof _OrigPromiseSpeciesGetter === 'function' ? _FunctionToString(_OrigPromiseSpeciesGetter) : null;
const _NOOP = () => undefined;
const _HARDENED_PROMISES = new _WeakSet();
const _SHADOWED_GETTERS = new _WeakSet();
const _ObjectCtor = Object;

const _AsyncFunctionProto = _ObjectGetPrototypeOf(async function () {});
const _GeneratorFunctionProto = _ObjectGetPrototypeOf(function* () {});
const _AsyncGeneratorFunctionProto = _ObjectGetPrototypeOf(async function* () {});
const _GeneratorProto = _ObjectGetPrototypeOf((function* () {}).prototype);
const _AsyncGeneratorProto = _ObjectGetPrototypeOf((async function* () {}).prototype);
const _IteratorProto = _GeneratorProto ? _ObjectGetPrototypeOf(_GeneratorProto) : null;
const _AsyncIteratorProto = _AsyncGeneratorProto ? _ObjectGetPrototypeOf(_AsyncGeneratorProto) : null;

const MAX_RESOLVE_DEPTH = 64;
const MAX_SHADOW_DEPTH = 32;
const _BUILTIN_PROTOTYPES = new _Set();
const _NON_OBJECT_BUILTIN_PROTOTYPES = new _Set();
const _BUILTIN_CTOR_STRINGS = new _Set();
const _NON_OBJECT_CTOR_STRINGS = new _Set();
const _BUILTIN_TO_STRING_TAGS = new _Set();
const _BUILTIN_PROTO_METHOD_STRINGS = new _Map();
const _BUILTIN_PROTO_GETTER_STRINGS = new _Map();
const _OBJECT_PROTO_METHOD_STRINGS = new _Map();
const _OBJECT_PROTO_GETTER_STRINGS = new _Map();
const _OBJECT_PROTO_CORE_METHODS = ['hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable'];
const _WEBIDL_BUILTIN_CTOR_RE =
  /^function\s+(?:HTML|SVG|MathML|XML|DOM|CSS|WebGL|ShadowRoot|DocumentFragment|Document|Window|Node|Event|Element|Text|Comment|Attr|Range|Selection|Abort|URL|Blob|File|Headers|Request|Response|FormData|ReadableStream|WritableStream|TransformStream|MessagePort|BroadcastChannel|Worker|Crypto|SubtleCrypto|Storage|History|Location|Navigator|Screen|Intl|Audio|Canvas|OffscreenCanvas|Image|ResizeObserver|MutationObserver|IntersectionObserver)[A-Za-z0-9_]*\s*\(/;
const _WEBIDL_BUILTIN_TAG_RE =
  /^(?:HTML|SVG|MathML|XML|DOM|CSS|WebGL)[A-Za-z0-9]*(?:Element|Document|Node|Event|List|Collection)$|^(?:ShadowRoot|DocumentFragment|NodeList|HTMLCollection|NamedNodeMap|DOMTokenList|CSSStyleDeclaration|EventTarget|Window|Document)$/;

function getNativeCodeString(fn) {
  if (typeof fn !== 'function') return null;
  try {
    const str = _FunctionToString(fn);
    return _StringEndsWith(str, '{ [native code] }') ? str : null;
  } catch {
    return null;
  }
}

function addMapSetEntry(map, key, val) {
  let sigSet = _MapGet(map, key);
  if (!sigSet) {
    sigSet = new _Set();
    _MapSet(map, key, sigSet);
  }
  _SetAdd(sigSet, val);
}

function recordSingleProtoProp(proto, key, isObjectProto) {
  if (key === 'constructor' || key === 'then') return;
  const desc = _ObjectGetOwnPropertyDescriptor(proto, key);
  if (!desc) return;
  const isAccessor = _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set');
  if (isAccessor) {
    const getStr = getNativeCodeString(desc.get);
    if (getStr) {
      addMapSetEntry(_BUILTIN_PROTO_GETTER_STRINGS, key, getStr);
      if (isObjectProto) addMapSetEntry(_OBJECT_PROTO_GETTER_STRINGS, key, getStr);
    }
    const setStr = getNativeCodeString(desc.set);
    if (setStr) {
      addMapSetEntry(_BUILTIN_PROTO_GETTER_STRINGS, key, setStr);
      if (isObjectProto) addMapSetEntry(_OBJECT_PROTO_GETTER_STRINGS, key, setStr);
    }
    return;
  }
  if (key === _SymbolToStringTag && typeof desc.value === 'string' && desc.value) {
    _SetAdd(_BUILTIN_TO_STRING_TAGS, desc.value);
    return;
  }
  const fnStr = getNativeCodeString(desc.value);
  if (fnStr) {
    addMapSetEntry(_BUILTIN_PROTO_METHOD_STRINGS, key, fnStr);
    if (isObjectProto) addMapSetEntry(_OBJECT_PROTO_METHOD_STRINGS, key, fnStr);
  }
}

function recordBuiltinProtoSignatures(proto) {
  const isObjectProto = proto === _ObjectPrototype;
  const ctorDesc = _ObjectGetOwnPropertyDescriptor(proto, 'constructor');
  if (ctorDesc && !_ObjectHasOwn(ctorDesc, 'get') && !_ObjectHasOwn(ctorDesc, 'set')) {
    const ctorStr = getNativeCodeString(ctorDesc.value);
    if (ctorStr) {
      _SetAdd(_BUILTIN_CTOR_STRINGS, ctorStr);
      if (!isObjectProto && ctorStr !== _OrigObjectCtorString) {
        _SetAdd(_NON_OBJECT_CTOR_STRINGS, ctorStr);
      }
    }
  }
  const names = _ObjectGetOwnPropertyNames(proto);
  for (let i = 0; i < names.length; i += 1) {
    recordSingleProtoProp(proto, names[i], isObjectProto);
  }
  if (_ObjectGetOwnPropertySymbols) {
    const syms = _ObjectGetOwnPropertySymbols(proto);
    for (let i = 0; i < syms.length; i += 1) {
      recordSingleProtoProp(proto, syms[i], isObjectProto);
    }
  }
}

function matchProtoPropSignature(obj, key, includeObjectProto) {
  if (key === 'constructor' || key === 'then') return false;
  const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
  if (!desc) return false;
  const isAccessor = _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set');
  if (isAccessor) {
    const allGetters = _MapGet(_BUILTIN_PROTO_GETTER_STRINGS, key);
    if (!allGetters) return false;
    const objGetters = includeObjectProto ? null : _MapGet(_OBJECT_PROTO_GETTER_STRINGS, key);
    const getStr = getNativeCodeString(desc.get);
    if (getStr && _SetHas(allGetters, getStr) && (!objGetters || !_SetHas(objGetters, getStr))) {
      return true;
    }
    const setStr = getNativeCodeString(desc.set);
    return _Boolean(setStr && _SetHas(allGetters, setStr) && (!objGetters || !_SetHas(objGetters, setStr)));
  }
  if (key === _SymbolToStringTag && typeof desc.value === 'string') {
    return _SetHas(_BUILTIN_TO_STRING_TAGS, desc.value) || _RegExpExec(_WEBIDL_BUILTIN_TAG_RE, desc.value) !== null;
  }
  const allMethods = _MapGet(_BUILTIN_PROTO_METHOD_STRINGS, key);
  if (!allMethods) return false;
  const fnStr = getNativeCodeString(desc.value);
  if (!fnStr || !_SetHas(allMethods, fnStr)) return false;
  if (!includeObjectProto) {
    const objMethods = _MapGet(_OBJECT_PROTO_METHOD_STRINGS, key);
    if (objMethods && _SetHas(objMethods, fnStr)) return false;
  }
  return true;
}

function isStrippedErrorPrototype(obj) {
  if (_ObjectHasOwn(obj, 'constructor')) return false;
  const msgDesc = _ObjectGetOwnPropertyDescriptor(obj, 'message');
  if (
    !msgDesc ||
    _ObjectHasOwn(msgDesc, 'get') ||
    _ObjectHasOwn(msgDesc, 'set') ||
    msgDesc.enumerable !== false ||
    msgDesc.writable !== true ||
    msgDesc.configurable !== true ||
    msgDesc.value !== ''
  ) {
    return false;
  }
  const parent = _ObjectGetPrototypeOf(obj);
  return parent !== null && isPlainObjectPrototype(parent);
}

function hasNativeBuiltinProtoSignature(obj, includeObjectProto) {
  const ctorDesc = _ObjectGetOwnPropertyDescriptor(obj, 'constructor');
  if (ctorDesc && !_ObjectHasOwn(ctorDesc, 'get') && !_ObjectHasOwn(ctorDesc, 'set')) {
    const ctorStr = getNativeCodeString(ctorDesc.value);
    if (ctorStr) {
      const ctorSet = includeObjectProto ? _BUILTIN_CTOR_STRINGS : _NON_OBJECT_CTOR_STRINGS;
      if (_SetHas(ctorSet, ctorStr) || _RegExpExec(_WEBIDL_BUILTIN_CTOR_RE, ctorStr) !== null) {
        return true;
      }
    }
  }
  const names = _ObjectGetOwnPropertyNames(obj);
  for (let i = 0; i < names.length; i += 1) {
    if (matchProtoPropSignature(obj, names[i], includeObjectProto)) {
      return true;
    }
  }
  if (_ObjectGetOwnPropertySymbols) {
    const syms = _ObjectGetOwnPropertySymbols(obj);
    for (let i = 0; i < syms.length; i += 1) {
      if (matchProtoPropSignature(obj, syms[i], includeObjectProto)) {
        return true;
      }
    }
  }
  return isStrippedErrorPrototype(obj);
}

function isPlainObjectPrototype(cur) {
  if (cur === _ObjectPrototype) return true;
  if (cur === null || typeof cur !== 'object') return false;
  if (_SetHas(_NON_OBJECT_BUILTIN_PROTOTYPES, cur)) return false;
  if (_ObjectGetPrototypeOf(cur) !== null) return false;
  if (hasNativeBuiltinProtoSignature(cur, false)) return false;
  for (let i = 0; i < _OBJECT_PROTO_CORE_METHODS.length; i += 1) {
    const key = _OBJECT_PROTO_CORE_METHODS[i];
    const desc = _ObjectGetOwnPropertyDescriptor(cur, key);
    if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) continue;
    const sigSet = _MapGet(_OBJECT_PROTO_METHOD_STRINGS, key);
    const fnStr = getNativeCodeString(desc.value);
    if (sigSet && fnStr && _SetHas(sigSet, fnStr)) {
      return true;
    }
  }
  return false;
}

function isNonObjectBuiltinPrototype(cur) {
  if (cur === null || (typeof cur !== 'object' && typeof cur !== 'function')) {
    return false;
  }
  if (cur === _ObjectPrototype) return false;
  if (_SetHas(_NON_OBJECT_BUILTIN_PROTOTYPES, cur)) {
    return true;
  }
  if (_ArrayIsArray(cur)) return true;
  if (typeof cur === 'function' && getNativeCodeString(cur) === _OrigFunctionProtoString) return true;
  return hasNativeBuiltinProtoSignature(cur, false);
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
    return hasNativeBuiltinProtoSignature(cur, true);
  }
  return _ObjectGetPrototypeOf(cur) === null && hasNativeBuiltinProtoSignature(cur, true);
}

const _ObjectSetPrototypeOf = Object.setPrototypeOf;
const _IMMUTABLE_PROTO_PROBE = Object.create(null);

function getBuiltinInternalSlotKind(val) {
  if (val === null || typeof val !== 'object') return null;
  if (_MapSizeGet) {
    try { _MapSizeGet(val); return 'map'; } catch { /* not a Map */ }
  }
  if (_SetSizeGet) {
    try { _SetSizeGet(val); return 'set'; } catch { /* not a Set */ }
  }
  try { _DateGetTime(val); return 'date'; } catch { /* not a Date */ }
  if (_RegExpSourceGet) {
    try { _RegExpSourceGet(val); return 'regexp'; } catch { /* not a RegExp */ }
  }
  try { _WeakMapHas(val, _IMMUTABLE_PROTO_PROBE); return 'other'; } catch { /* not a WeakMap */ }
  try { _WeakSetHas(val, _IMMUTABLE_PROTO_PROBE); return 'other'; } catch { /* not a WeakSet */ }
  if (_ArrayBufferByteLengthGet) {
    try { _ArrayBufferByteLengthGet(val); return 'other'; } catch { /* not an ArrayBuffer */ }
  }
  if (_SharedArrayBufferByteLengthGet) {
    try { _SharedArrayBufferByteLengthGet(val); return 'other'; } catch { /* not a SharedArrayBuffer */ }
  }
  if (_DataViewByteLengthGet) {
    try { _DataViewByteLengthGet(val); return 'other'; } catch { /* not a DataView */ }
  }
  if (_TypedArrayByteLengthGet) {
    try { _TypedArrayByteLengthGet(val); return 'other'; } catch { /* not a TypedArray */ }
  }
  if (_ErrorIsError && _ErrorIsError(val)) return 'other';
  try { _NumberValueOf(val); return 'other'; } catch { /* not a Number box */ }
  try { _StringValueOf(val); return 'other'; } catch { /* not a String box */ }
  try { _BooleanValueOf(val); return 'other'; } catch { /* not a Boolean box */ }
  if (_SymbolValueOf) {
    try { _SymbolValueOf(val); return 'other'; } catch { /* not a Symbol box */ }
  }
  if (_BigIntValueOf) {
    try { _BigIntValueOf(val); return 'other'; } catch { /* not a BigInt box */ }
  }
  return null;
}

function getAllOwnKeys(obj) {
  const names = _ObjectGetOwnPropertyNames(obj);
  if (!_ObjectGetOwnPropertySymbols) return names;
  const syms = _ObjectGetOwnPropertySymbols(obj);
  if (!syms || syms.length === 0) return names;
  const out = [];
  for (let i = 0; i < names.length; i += 1) {
    _ObjectDefineProperty(out, out.length, makeDataDesc(names[i], true, true, true));
  }
  for (let i = 0; i < syms.length; i += 1) {
    _ObjectDefineProperty(out, out.length, makeDataDesc(syms[i], true, true, true));
  }
  return out;
}

function isImmutableNullPrototypeExotic(val) {
  let proto;
  try {
    proto = _ObjectGetPrototypeOf(val);
  } catch {
    return false;
  }
  if (proto !== null) return false;
  let isExt = false;
  try {
    isExt = _ObjectIsExtensible(val);
  } catch {
    return true;
  }
  if (!isExt) return true;
  try {
    _ObjectSetPrototypeOf(val, _IMMUTABLE_PROTO_PROBE);
    _ObjectSetPrototypeOf(val, null);
    return false;
  } catch {
    return true;
  }
}

function isDirectBuiltinPrototype(val) {
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    return false;
  }
  if (_SetHas(_BUILTIN_PROTOTYPES, val)) {
    return true;
  }
  if (_ArrayIsArray(val)) {
    return true;
  }
  if (typeof val === 'function' && getNativeCodeString(val) === _OrigFunctionProtoString) {
    return true;
  }
  if (hasNativeBuiltinProtoSignature(val, true)) {
    return true;
  }
  return isImmutableNullPrototypeExotic(val);
}

function addBuiltinProtoChain(proto) {
  let cur = proto;
  let hops = 0;
  while (cur !== null && (typeof cur === 'object' || typeof cur === 'function') && hops < MAX_RESOLVE_DEPTH) {
    if (_SetHas(_BUILTIN_PROTOTYPES, cur)) break;
    _SetAdd(_BUILTIN_PROTOTYPES, cur);
    if (cur !== _ObjectPrototype) {
      _SetAdd(_NON_OBJECT_BUILTIN_PROTOTYPES, cur);
    }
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
    let ownDesc;
    try {
      ownDesc = _ObjectGetOwnPropertyDescriptor(target, prop);
    } catch (err) {
      if (prop === 'then') return undefined;
      throw err;
    }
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

function createVirtualThenMaskProxy(val) {
  const isFn = typeof val === 'function';
  const shadowTarget = isFn ? function () {} : _ObjectCreate(null);
  let proxy;
  const handler = _ObjectCreate(null);
  handler.get = function getVirtual(_t, prop, receiver) {
    if (prop === 'then') return undefined;
    const v = _ReflectGet(val, prop, val);
    if (typeof v === 'function' && prop !== 'constructor') {
      return function boundVirtualMethod() {
        const callThis = this === receiver || this === undefined ? val : this;
        return _ReflectApply(v, callThis, arguments);
      };
    }
    return v;
  };
  handler.has = function hasVirtual(_t, prop) {
    if (prop === 'then') return false;
    return _ReflectHas(val, prop);
  };
  handler.getOwnPropertyDescriptor = function descVirtual(_t, prop) {
    if (prop === 'then') return undefined;
    const d = _ObjectGetOwnPropertyDescriptor(val, prop);
    if (!d) return undefined;
    const cloned = cloneOwnDescriptorSafe(d);
    if (!cloned) return undefined;
    cloned.configurable = true;
    return cloned;
  };
  handler.ownKeys = function ownKeysVirtual() {
    const keys = getAllOwnKeys(val);
    const out = [];
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === 'then') continue;
      _ObjectDefineProperty(out, out.length, makeDataDesc(k, true, true, true));
    }
    return out;
  };
  handler.getPrototypeOf = function protoVirtual() {
    return _ObjectGetPrototypeOf(val);
  };
  handler.set = function denySet() { return false; };
  handler.defineProperty = function denyDefine() { return false; };
  handler.deleteProperty = function denyDelete() { return false; };
  handler.setPrototypeOf = function denySetProto() { return false; };
  if (isFn) {
    handler.apply = function applyVirtual(_t, thisArg, args) {
      return _ReflectApply(val, thisArg, args);
    };
    handler.construct = function constructVirtual(_t, args, newTarget) {
      return _ReflectConstruct(val, args, newTarget === proxy ? val : newTarget);
    };
  }
  proxy = new _Proxy(shadowTarget, handler);
  return proxy;
}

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
  try {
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
  } catch {
    return false;
  }
}

function readStaticDataConstructor(val) {
  try {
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
  } catch {
    return null;
  }
}

function tryPatchOwnConstructor(target, ctorValue) {
  try {
    if (!_ObjectIsExtensible(target)) {
      return null;
    }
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
  let cur = isDirectBuiltinPrototype(val) ? val : _ObjectGetPrototypeOf(val);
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
    verifyDesc.configurable !== false ||
    verifyDesc.writable !== false ||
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
  // Shadow non-enumerable non-configurable non-writable own `then: undefined` on extensible
  // objects/functions so neither own `then` getters nor lying Proxy descriptors/stateful `get`
  // traps can fire during the subsequent Promise resolve step.
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    return val;
  }
  let ownDesc = null;
  try {
    ownDesc = _ObjectGetOwnPropertyDescriptor(val, 'then') || null;
  } catch {
    return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
  }
  if (ownDesc) {
    if (
      !_ObjectHasOwn(ownDesc, 'get') &&
      !_ObjectHasOwn(ownDesc, 'set') &&
      typeof ownDesc.value !== 'function'
    ) {
      if (ownDesc.configurable === false && ownDesc.writable === false) {
        return val;
      }
      if (ownDesc.value !== undefined) {
        try {
          _ObjectDefineProperty(val, 'then', makeDataDesc(ownDesc.value, false, _Boolean(ownDesc.enumerable), false));
          const verifyDesc = _ObjectGetOwnPropertyDescriptor(val, 'then');
          if (
            verifyDesc &&
            !_ObjectHasOwn(verifyDesc, 'get') &&
            !_ObjectHasOwn(verifyDesc, 'set') &&
            verifyDesc.configurable === false &&
            verifyDesc.writable === false &&
            typeof verifyDesc.value !== 'function'
          ) {
            return val;
          }
        } catch {
          // Fall through to unconditional Proxy mask when sealing fails or a Proxy rejects defineProperty.
        }
      }
    }
    if (
      !_ObjectHasOwn(ownDesc, 'get') &&
      !_ObjectHasOwn(ownDesc, 'set') &&
      typeof ownDesc.value === 'function' &&
      ownDesc.configurable === false &&
      ownDesc.writable === false
    ) {
      return createVirtualThenMaskProxy(val);
    }
    return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
  }
  let isExt = false;
  try {
    isExt = _ObjectIsExtensible(val);
  } catch {
    return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
  }
  if (isExt) {
    try {
      _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, false, false, false));
    } catch {
      return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
    }
    try {
      if (isOwnThenShadowVerified(val)) {
        return val;
      }
    } catch {
      return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
    }
    return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
  }
  try {
    if (hasPoisonedBuiltinProtoThen(val)) {
      return new _Proxy(val, _FROZEN_THENABLE_GUARD_HANDLER);
    }
  } catch {
    return new _Proxy(val, _UNCONDITIONAL_THENABLE_MASK_HANDLER);
  }
  return new _Proxy(val, _FROZEN_THENABLE_GUARD_HANDLER);
}

function isPlainObjectOrArrayForClone(val) {
  if (_ArrayIsArray(val)) return true;
  if (val === null || typeof val !== 'object') return false;
  try {
    const proto = _ObjectGetPrototypeOf(val);
    return proto === null || proto === _ObjectPrototype;
  } catch {
    return false;
  }
}

function defineSafeThenShadowIfMissing(obj) {
  const existing = _ObjectGetOwnPropertyDescriptor(obj, 'then');
  if (!existing) {
    _ObjectDefineProperty(obj, 'then', makeDataDesc(undefined, false, false, false));
  }
}

function wrapOwnGetterAccessorSafe(propDesc) {
  const clonedAcc = cloneOwnDescriptorSafe(propDesc);
  if (!clonedAcc) return null;
  if (typeof clonedAcc.get === 'function' && !_WeakSetHas(_SHADOWED_GETTERS, clonedAcc.get)) {
    const origGet = clonedAcc.get;
    const wrappedGet = function shadowedGetter() {
      return shadowThenableDeepInner(_ReflectApply(origGet, this, []), new _WeakMap(), 0);
    };
    _WeakSetAdd(_SHADOWED_GETTERS, wrappedGet);
    clonedAcc.get = wrappedGet;
  }
  return clonedAcc;
}

function getExtensibleCollectionSlotKind(val) {
  if (_MapSizeGet) {
    try { _MapSizeGet(val); return 'map'; } catch { /* not a Map */ }
  }
  if (_SetSizeGet) {
    try { _SetSizeGet(val); return 'set'; } catch { /* not a Set */ }
  }
  return null;
}

function isUnpoisonedPlainObjectCtor() {
  const ctorDesc = _ObjectGetOwnPropertyDescriptor(_ObjectPrototype, 'constructor');
  if (
    !ctorDesc ||
    _ObjectHasOwn(ctorDesc, 'get') ||
    _ObjectHasOwn(ctorDesc, 'set') ||
    ctorDesc.value !== _ObjectCtor
  ) {
    return false;
  }
  return hasNoStaticSpecies(_ObjectCtor);
}

function copyShadowedOwnProps(src, dst, seenMap, depth, skipLength) {
  let hasOwnThen = false;
  const keys = getAllOwnKeys(src);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (skipLength && k === 'length') continue;
    const propDesc = _ObjectGetOwnPropertyDescriptor(src, k);
    if (!propDesc) continue;
    if (k === 'then') {
      hasOwnThen = true;
      if (
        !_ObjectHasOwn(propDesc, 'get') &&
        !_ObjectHasOwn(propDesc, 'set') &&
        typeof propDesc.value !== 'function'
      ) {
        _ObjectDefineProperty(
          dst,
          'then',
          makeDataDesc(propDesc.value, false, _Boolean(propDesc.enumerable), false)
        );
      } else {
        _ObjectDefineProperty(dst, 'then', makeDataDesc(undefined, false, false, false));
      }
      continue;
    }
    if (_ObjectHasOwn(propDesc, 'get') || _ObjectHasOwn(propDesc, 'set')) {
      const clonedAcc = wrapOwnGetterAccessorSafe(propDesc);
      if (clonedAcc) {
        try { _ObjectDefineProperty(dst, k, clonedAcc); } catch { /* skip non-redefinable intrinsic */ }
      }
      continue;
    }
    const nextVal = shadowThenableDeepInner(propDesc.value, seenMap, depth + 1);
    try {
      _ObjectDefineProperty(
        dst,
        k,
        makeDataDesc(
          nextVal,
          _Boolean(propDesc.writable),
          _Boolean(propDesc.enumerable),
          _Boolean(propDesc.configurable)
        )
      );
    } catch {
      /* skip non-redefinable intrinsic */
    }
  }
  if (!hasOwnThen) {
    defineSafeThenShadowIfMissing(dst);
  }
}

function cloneAndShadowSlotObject(val, slotKind, seenMap, depth, freezeResult) {
  let clone = null;
  if (slotKind === 'date') {
    clone = new _Date(_DateGetTime(val));
  } else if (slotKind === 'regexp') {
    const flags = _RegExpFlagsGet ? _RegExpFlagsGet(val) : '';
    clone = new _RegExp(_RegExpSourceGet(val), flags);
    if (typeof val.lastIndex === 'number') clone.lastIndex = val.lastIndex;
  } else if (slotKind === 'map') {
    clone = new _Map();
    _WeakMapSet(seenMap, val, clone);
    _MapForEach(val, (mv, mk) => {
      _MapSet(clone, shadowThenableDeepInner(mk, seenMap, depth + 1), shadowThenableDeepInner(mv, seenMap, depth + 1));
    });
    copyShadowedOwnProps(val, clone, seenMap, depth, false);
    return freezeResult ? _ObjectFreeze(clone) : clone;
  } else if (slotKind === 'set') {
    clone = new _Set();
    _WeakMapSet(seenMap, val, clone);
    _SetForEach(val, (sv) => {
      _SetAdd(clone, shadowThenableDeepInner(sv, seenMap, depth + 1));
    });
    copyShadowedOwnProps(val, clone, seenMap, depth, false);
    return freezeResult ? _ObjectFreeze(clone) : clone;
  } else {
    const mirror = _ObjectCreate(_ObjectGetPrototypeOf(val));
    const handler = _ObjectCreate(null);
    handler.get = function getSlotProp(_t, prop, receiver) {
      if (prop === 'then') {
        if (_ObjectHasOwn(mirror, 'then')) return mirror.then;
        return undefined;
      }
      if (_ObjectHasOwn(mirror, prop)) return mirror[prop];
      const rawVal = _ReflectGet(val, prop, val);
      if (typeof rawVal === 'function' && prop !== 'constructor') {
        return function boundSlotMethod() {
          const callThis = this === receiver || this === undefined ? val : this;
          return _ReflectApply(rawVal, callThis, arguments);
        };
      }
      return rawVal;
    };
    handler.has = function hasSlotProp(_t, prop) {
      if (prop === 'then') return true;
      return prop in mirror || prop in val;
    };
    handler.getOwnPropertyDescriptor = function getSlotOwnPropDesc(_t, prop) {
      if (_ObjectHasOwn(mirror, prop)) return _ObjectGetOwnPropertyDescriptor(mirror, prop);
      return undefined;
    };
    if (freezeResult) {
      handler.set = () => false;
      handler.defineProperty = () => false;
      handler.deleteProperty = () => false;
      handler.setPrototypeOf = () => false;
      handler.preventExtensions = () => true;
      handler.isExtensible = () => false;
    }
    const proxy = new _Proxy(mirror, handler);
    _WeakMapSet(seenMap, val, proxy);
    copyShadowedOwnProps(val, mirror, seenMap, depth, false);
    if (freezeResult) {
      _ObjectFreeze(mirror);
    }
    return proxy;
  }
  _WeakMapSet(seenMap, val, clone);
  copyShadowedOwnProps(val, clone, seenMap, depth, false);
  return freezeResult ? _ObjectFreeze(clone) : clone;
}

function cloneAndShadowPlainTree(val, seenMap, depth, freezeResult, preserveProto) {
  const isArr = _ArrayIsArray(val);
  let clone;
  if (isArr) {
    clone = [];
  } else {
    let proto;
    try {
      proto = _ObjectGetPrototypeOf(val);
    } catch {
      proto = null;
    }
    clone = proto === null ? _ObjectCreate(null) : preserveProto ? _ObjectCreate(proto) : {};
  }
  _WeakMapSet(seenMap, val, clone);
  copyShadowedOwnProps(val, clone, seenMap, depth, isArr);
  return freezeResult ? _ObjectFreeze(clone) : clone;
}

function cloneAndShadowFunction(val, seenMap, depth, freezeResult) {
  const wrapper = function shadowedFn() {
    return _ReflectApply(val, this, arguments);
  };
  _WeakMapSet(seenMap, val, wrapper);
  const names = getAllOwnKeys(val);
  for (let i = 0; i < names.length; i += 1) {
    const k = names[i];
    if (k === 'then' || k === 'prototype') continue;
    const propDesc = _ObjectGetOwnPropertyDescriptor(val, k);
    if (!propDesc) continue;
    if (k === 'length' || k === 'name') {
      const dstDesc = _ObjectGetOwnPropertyDescriptor(wrapper, k);
      if (dstDesc && !dstDesc.configurable) continue;
    }
    if (_ObjectHasOwn(propDesc, 'get') || _ObjectHasOwn(propDesc, 'set')) {
      const clonedAcc = wrapOwnGetterAccessorSafe(propDesc);
      if (clonedAcc) {
        try {
          _ObjectDefineProperty(wrapper, k, clonedAcc);
        } catch {
          // Ignore non-redefinable intrinsic function metadata.
        }
      }
      continue;
    }
    const nextVal = shadowThenableDeepInner(propDesc.value, seenMap, depth + 1);
    try {
      _ObjectDefineProperty(
        wrapper,
        k,
        makeDataDesc(
          nextVal,
          _Boolean(propDesc.writable),
          _Boolean(propDesc.enumerable),
          _Boolean(propDesc.configurable)
        )
      );
    } catch {
      // Ignore non-redefinable intrinsic function metadata.
    }
  }
  defineSafeThenShadowIfMissing(wrapper);
  return freezeResult ? _ObjectFreeze(wrapper) : wrapper;
}

function shadowThenableDeepInner(val, seenMap, depth) {
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    return val;
  }
  if (depth > MAX_SHADOW_DEPTH) {
    throw new _Error('ERR_THENABLE_SHADOW_DEPTH');
  }
  if (_WeakMapHas(seenMap, val)) {
    return _WeakMapGet(seenMap, val);
  }
  const isArr = _ArrayIsArray(val);
  if (!isArr && isNativePromise(val)) {
    const safeP = _WeakSetHas(_HARDENED_PROMISES, val) ? val : hardenReturnedPromise(val);
    _WeakMapSet(seenMap, val, safeP);
    return safeP;
  }
  if (typeof val === 'function') {
    let fnIsExt = false;
    try {
      fnIsExt = _ObjectIsExtensible(val);
    } catch {
      const guardedFn = shadowThenableOnResolvedValue(val);
      _WeakMapSet(seenMap, val, guardedFn);
      return guardedFn;
    }
    if (!fnIsExt) {
      return cloneAndShadowFunction(val, seenMap, depth, true);
    }
    defineSafeThenShadowIfMissing(val);
    _WeakMapSet(seenMap, val, val);
    let needsFnClone = false;
    const fnKeys = getAllOwnKeys(val);
    for (let i = 0; i < fnKeys.length; i += 1) {
      const k = fnKeys[i];
      if (k === 'then' || k === 'prototype') continue;
      const propDesc = _ObjectGetOwnPropertyDescriptor(val, k);
      if (!propDesc) continue;
      if (_ObjectHasOwn(propDesc, 'get') || _ObjectHasOwn(propDesc, 'set')) {
        if (typeof propDesc.get === 'function' && !_WeakSetHas(_SHADOWED_GETTERS, propDesc.get)) {
          if (propDesc.configurable) {
            const wrappedAcc = wrapOwnGetterAccessorSafe(propDesc);
            if (wrappedAcc) {
              _ObjectDefineProperty(val, k, wrappedAcc);
            }
          } else {
            needsFnClone = true;
          }
        }
        continue;
      }
      const nextVal = shadowThenableDeepInner(propDesc.value, seenMap, depth + 1);
      if (nextVal !== propDesc.value) {
        if (propDesc.configurable) {
          _ObjectDefineProperty(
            val,
            k,
            makeDataDesc(nextVal, _Boolean(propDesc.writable), _Boolean(propDesc.enumerable), true)
          );
        } else {
          needsFnClone = true;
        }
      }
    }
    if (needsFnClone) {
      return cloneAndShadowFunction(val, seenMap, depth, false);
    }
    return shadowThenableOnResolvedValue(val);
  }
  let isExt = false;
  try {
    isExt = _ObjectIsExtensible(val);
  } catch {
    const masked = shadowThenableOnResolvedValue(val);
    _WeakMapSet(seenMap, val, masked);
    return masked;
  }
  if (!isExt) {
    if (!isArr) {
      const slotKind = getBuiltinInternalSlotKind(val);
      if (slotKind !== null) {
        return cloneAndShadowSlotObject(val, slotKind, seenMap, depth, true);
      }
    }
    return cloneAndShadowPlainTree(val, seenMap, depth, true, !isPlainObjectOrArrayForClone(val));
  }
  defineSafeThenShadowIfMissing(val);
  _WeakMapSet(seenMap, val, val);
  const collectionKind = isArr ? null : getExtensibleCollectionSlotKind(val);
  if (collectionKind === 'map') {
    const entries = [];
    let changed = false;
    _MapForEach(val, (mv, mk) => {
      const nk = shadowThenableDeepInner(mk, seenMap, depth + 1);
      const nv = shadowThenableDeepInner(mv, seenMap, depth + 1);
      if (nk !== mk || nv !== mv) changed = true;
      _ObjectDefineProperty(entries, entries.length, makeDataDesc([nk, nv], true, true, true));
    });
    if (changed) {
      _MapClear(val);
      for (let i = 0; i < entries.length; i += 1) {
        _MapSet(val, entries[i][0], entries[i][1]);
      }
    }
  } else if (collectionKind === 'set') {
    const entries = [];
    let changed = false;
    _SetForEach(val, (sv) => {
      const nv = shadowThenableDeepInner(sv, seenMap, depth + 1);
      if (nv !== sv) changed = true;
      _ObjectDefineProperty(entries, entries.length, makeDataDesc(nv, true, true, true));
    });
    if (changed) {
      _SetClear(val);
      for (let i = 0; i < entries.length; i += 1) {
        _SetAdd(val, entries[i]);
      }
    }
  }
  let needsPlainClone = false;
  const keys = getAllOwnKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === 'then' || (isArr && k === 'length')) continue;
    const propDesc = _ObjectGetOwnPropertyDescriptor(val, k);
    if (!propDesc) continue;
    if (_ObjectHasOwn(propDesc, 'get') || _ObjectHasOwn(propDesc, 'set')) {
      if (typeof propDesc.get === 'function' && !_WeakSetHas(_SHADOWED_GETTERS, propDesc.get)) {
        if (propDesc.configurable) {
          const wrappedAcc = wrapOwnGetterAccessorSafe(propDesc);
          if (wrappedAcc) {
            _ObjectDefineProperty(val, k, wrappedAcc);
          }
        } else {
          needsPlainClone = true;
        }
      }
      continue;
    }
    const nextVal = shadowThenableDeepInner(propDesc.value, seenMap, depth + 1);
    if (nextVal !== propDesc.value) {
      if (propDesc.configurable) {
        _ObjectDefineProperty(
          val,
          k,
          makeDataDesc(nextVal, _Boolean(propDesc.writable), _Boolean(propDesc.enumerable), true)
        );
      } else {
        needsPlainClone = true;
      }
    }
  }
  if (needsPlainClone) {
    if (!isArr) {
      const slotKind = collectionKind !== null ? collectionKind : getBuiltinInternalSlotKind(val);
      if (slotKind !== null) {
        return cloneAndShadowSlotObject(val, slotKind, seenMap, depth, false);
      }
    }
    if (isPlainObjectOrArrayForClone(val)) {
      return cloneAndShadowPlainTree(val, seenMap, depth, false, false);
    }
    return cloneAndShadowPlainTree(val, seenMap, depth, false, true);
  }
  return shadowThenableOnResolvedValue(val);
}

function shadowThenablePlainJsonInner(val, seenMap, depth) {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (depth > MAX_SHADOW_DEPTH) {
    throw new _Error('ERR_THENABLE_SHADOW_DEPTH');
  }
  if (_WeakMapHas(seenMap, val)) {
    return _WeakMapGet(seenMap, val);
  }
  if (!isPlainObjectOrArrayForClone(val) || !_ObjectIsExtensible(val)) {
    return shadowThenableDeepInner(val, seenMap, depth);
  }
  _WeakMapSet(seenMap, val, val);
  if (_ArrayIsArray(val)) {
    defineSafeThenShadowIfMissing(val);
    for (let i = 0; i < val.length; i += 1) {
      if (_ObjectHasOwn(val, i)) {
        const nextItem = shadowThenablePlainJsonInner(val[i], seenMap, depth + 1);
        if (nextItem !== val[i]) {
          _ObjectDefineProperty(val, i, makeDataDesc(nextItem, true, true, true));
        }
      }
    }
    return val;
  }
  const ownThenDesc = _ObjectGetOwnPropertyDescriptor(val, 'then');
  if (ownThenDesc) {
    if (_ObjectHasOwn(ownThenDesc, 'get') || _ObjectHasOwn(ownThenDesc, 'set') || typeof ownThenDesc.value === 'function') {
      return shadowThenableDeepInner(val, seenMap, depth);
    }
    const nextThen = shadowThenablePlainJsonInner(ownThenDesc.value, seenMap, depth + 1);
    _ObjectDefineProperty(val, 'then', makeDataDesc(nextThen, false, _Boolean(ownThenDesc.enumerable), false));
  } else {
    _ObjectDefineProperty(val, 'then', makeDataDesc(undefined, false, false, false));
  }
  const keys = _ObjectKeys(val);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === 'then') continue;
    const child = val[k];
    const nextChild = shadowThenablePlainJsonInner(child, seenMap, depth + 1);
    if (nextChild !== child) {
      _ObjectDefineProperty(val, k, makeDataDesc(nextChild, true, true, true));
    }
  }
  return val;
}

/**
 * Fast-path recursive thenable shadowing for freshly created host JSON trees
 * (e.g. `JSON.parse`, `sanitizeBusPayload`), avoiding per-node slot-probe exceptions.
 *
 * @param {unknown} val
 * @returns {unknown}
 */
function shadowThenablePlainJson(val) {
  if (val === null || typeof val !== 'object') {
    return val;
  }
  return shadowThenablePlainJsonInner(val, new _WeakMap(), 0);
}

/**
 * Recursively shadows own non-enumerable `then: undefined` (or Proxy masks) across nested
 * object/array/function payload trees so awaited nested fields cannot execute poisoned prototype thenables.
 *
 * @param {unknown} val
 * @returns {unknown}
 */
function shadowThenableDeep(val) {
  if (val === null || (typeof val !== 'object' && typeof val !== 'function')) {
    return shadowThenableOnResolvedValue(val);
  }
  return shadowThenableDeepInner(val, new _WeakMap(), 0);
}

function inheritsNonObjectBuiltinPrototype(startProto, startHops) {
  let anc = startProto;
  let ancHops = startHops;
  while (anc !== null && ancHops < MAX_RESOLVE_DEPTH) {
    if (isNonObjectBuiltinPrototype(anc)) return true;
    if (isPlainObjectPrototype(anc)) return false;
    anc = _ObjectGetPrototypeOf(anc);
    ancHops += 1;
  }
  return anc !== null;
}

function readThenableFn(val) {
  // Walk the prototype chain before any built-in prototype. Any `then` installed on
  // built-in prototypes, foreign-realm roots, or beyond MAX_RESOLVE_DEPTH in a shared
  // realm must NEVER be adopted as a custom thenable.
  if (getBuiltinInternalSlotKind(val) !== null) {
    return null;
  }
  if (isDirectBuiltinPrototype(val)) {
    return null;
  }
  let rootCur = _ObjectGetPrototypeOf(val);
  let rootHops = 0;
  let lastNonNullProto = rootCur;
  while (rootCur !== null && rootHops < MAX_RESOLVE_DEPTH) {
    lastNonNullProto = rootCur;
    rootCur = _ObjectGetPrototypeOf(rootCur);
    rootHops += 1;
  }
  if (rootCur !== null) {
    if (!_ObjectHasOwn(val, 'then')) {
      return null;
    }
  } else if (
    lastNonNullProto !== null &&
    lastNonNullProto !== _ObjectPrototype &&
    isImmutableNullPrototypeExotic(lastNonNullProto)
  ) {
    // Reject cross-realm Object.prototype-rooted objects (e.g. stripped cross-realm built-in protos)
    // while allowing same-realm Object.create(null) chains and plain objects.
    return null;
  }
  let cur = val;
  let hops = 0;
  let hitBuiltin = false;
  while (cur !== null && hops < MAX_RESOLVE_DEPTH) {
    if (isBuiltinPrototype(cur, hops > 0) || (hops === 0 && isDirectBuiltinPrototype(cur))) {
      hitBuiltin = true;
      break;
    }
    if (_ObjectHasOwn(cur, 'then')) {
      if (hops > 0 && inheritsNonObjectBuiltinPrototype(_ObjectGetPrototypeOf(cur), hops + 1)) {
        return null;
      }
      const ownThenDesc = _ObjectGetOwnPropertyDescriptor(cur, 'then');
      if (
        ownThenDesc &&
        !_ObjectHasOwn(ownThenDesc, 'get') &&
        !_ObjectHasOwn(ownThenDesc, 'set') &&
        typeof ownThenDesc.value !== 'function'
      ) {
        return null;
      }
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
  if (!_ObjectHasOwn(val, 'constructor')) {
    let fastProto = null;
    try {
      fastProto = _ObjectGetPrototypeOf(val);
    } catch {
      fastProto = undefined;
    }
    if ((fastProto === _ObjectPrototype || fastProto === null) && (fastProto === null || isUnpoisonedPlainObjectCtor())) {
      try {
        invokePromiseNoopThen(val);
        return true;
      } catch {
        return false;
      }
    }
  }
  const directProbe = probePromiseBrandOnTarget(val, val);
  if (directProbe !== null) return directProbe;
  if (!_ObjectHasOwn(val, 'constructor')) {
    let proto = null;
    try {
      proto = _ObjectGetPrototypeOf(val);
    } catch {
      return false;
    }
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
  shadowThenableDeep,
  shadowThenablePlainJson,
  hardenReturnedPromise,
  isNativePromise,
  makeResolvedPromise,
  makeRejectedPromise,
  attachNativePromiseHandlers,
  observeAsyncValue,
  safeResolveAndThen,
  invokePromiseSafe,
};
