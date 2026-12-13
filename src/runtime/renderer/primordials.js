'use strict';

/**
 * Boot-time captured JavaScript primordials for shared-realm (World 998 & Remote Web)
 * renderer host modules.
 *
 * Captured once before any addon activates so prototype or global tampering by restricted
 * plugins cannot hijack Map/Set/WeakMap/WeakSet/Array/String/RegExp/Object/Error/Timer/
 * AbortController operations.
 */

const _FunctionCall = Function.prototype.call;
const _uncurry = (fn) => _FunctionCall.bind(fn);

const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectHasOwn = Object.hasOwn;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;

const _Error = Error;

const _ArrayIsArray = Array.isArray;
const _ArraySlice = _uncurry(Array.prototype.slice);
const _ArrayJoin = _uncurry(Array.prototype.join);
const _ArrayIncludes = _uncurry(Array.prototype.includes);
const _ArrayIndexOf = _uncurry(Array.prototype.indexOf);
const _ArraySort = _uncurry(Array.prototype.sort);
const _ArrayFilter = _uncurry(Array.prototype.filter);
const _ArrayMap = _uncurry(Array.prototype.map);
const _ArraySome = _uncurry(Array.prototype.some);

const _String = String;
const _StringTrim = _uncurry(String.prototype.trim);
const _StringToLowerCase = _uncurry(String.prototype.toLowerCase);
const _StringToUpperCase = _uncurry(String.prototype.toUpperCase);
const _StringSlice = _uncurry(String.prototype.slice);
const _StringSplit = _uncurry(String.prototype.split);
const _StringStartsWith = _uncurry(String.prototype.startsWith);
const _StringEndsWith = _uncurry(String.prototype.endsWith);
const _StringIncludes = _uncurry(String.prototype.includes);
const _StringIndexOf = _uncurry(String.prototype.indexOf);
const _StringReplace = _uncurry(String.prototype.replace);

const _RegExpExec = _uncurry(RegExp.prototype.exec);

const _Map = Map;
const _MapGet = _uncurry(Map.prototype.get);
const _MapSet = _uncurry(Map.prototype.set);
const _MapHas = _uncurry(Map.prototype.has);
const _MapDelete = _uncurry(Map.prototype.delete);
const _MapClear = _uncurry(Map.prototype.clear);
const _MapForEach = _uncurry(Map.prototype.forEach);
const _MapSize = _uncurry(_ObjectGetOwnPropertyDescriptor(Map.prototype, 'size').get);

const _Set = Set;
const _SetAdd = _uncurry(Set.prototype.add);
const _SetHas = _uncurry(Set.prototype.has);
const _SetDelete = _uncurry(Set.prototype.delete);
const _SetClear = _uncurry(Set.prototype.clear);
const _SetForEach = _uncurry(Set.prototype.forEach);
const _SetSize = _uncurry(_ObjectGetOwnPropertyDescriptor(Set.prototype, 'size').get);

const _WeakMap = WeakMap;
const _WeakMapGet = _uncurry(WeakMap.prototype.get);
const _WeakMapSet = _uncurry(WeakMap.prototype.set);
const _WeakMapHas = _uncurry(WeakMap.prototype.has);
const _WeakMapDelete = _uncurry(WeakMap.prototype.delete);

const _WeakSet = WeakSet;
const _WeakSetAdd = _uncurry(WeakSet.prototype.add);
const _WeakSetHas = _uncurry(WeakSet.prototype.has);
const _WeakSetDelete = _uncurry(WeakSet.prototype.delete);

const _NumberIsFinite = Number.isFinite;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathRound = Math.round;
const _MathFloor = Math.floor;
const _MathAbs = Math.abs;

const _DateNow = Date.now;
const _JSONParse = JSON.parse;

const _rootGlobal = globalThis;
function bindGlobalFn(name) {
  const fn = _rootGlobal[name];
  return typeof fn === 'function' ? fn.bind(_rootGlobal) : null;
}
const _bootSetTimeout = bindGlobalFn('setTimeout');
const _bootClearTimeout = bindGlobalFn('clearTimeout');
const _bootSetInterval = bindGlobalFn('setInterval');
const _bootClearInterval = bindGlobalFn('clearInterval');

const _AbortController = typeof _rootGlobal.AbortController === 'function' ? _rootGlobal.AbortController : null;
const _AbortControllerAbort = _AbortController ? _uncurry(_AbortController.prototype.abort) : null;
const _AbortControllerSignal = _AbortController
  ? _uncurry(_ObjectGetOwnPropertyDescriptor(_AbortController.prototype, 'signal').get)
  : null;

/**
 * Defines a non-accessor own data property without invoking inherited setters.
 *
 * @param {object} obj
 * @param {string | number} key
 * @param {unknown} value
 * @returns {void}
 */
function defineSafeDataProp(obj, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.writable = true;
  desc.enumerable = true;
  desc.configurable = true;
  _ObjectDefineProperty(obj, key, desc);
}

/**
 * Appends an item onto an array via own data property assignment.
 *
 * @param {unknown[]} arr
 * @param {unknown} value
 * @returns {number}
 */
function pushSafeOwn(arr, value) {
  const idx = arr.length;
  defineSafeDataProp(arr, idx, value);
  return idx + 1;
}

/**
 * Returns a null-prototype frozen shallow copy of a plain lookup dictionary.
 *
 * @template {Record<string, unknown>} T
 * @param {T} entries
 * @returns {Readonly<T>}
 */
function freezeNullDict(entries) {
  const out = _ObjectCreate(null);
  const keys = _ObjectKeys(entries);
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    out[k] = entries[k];
  }
  return _ObjectFreeze(out);
}

/**
 * Tests a RegExp safely via captured RegExp.prototype.exec (immune to Symbol/test tampering).
 *
 * @param {RegExp} re
 * @param {string} str
 * @returns {boolean}
 */
function regexTestSafe(re, str) {
  return _RegExpExec(re, str) !== null;
}

/**
 * Captures timer functions for a given window object at initialization time.
 * Uses boot-captured global timers when `win` is omitted or is `globalThis`, and binds
 * injected test-window timer functions once at init time before addons execute.
 *
 * @param {Record<string, unknown> | null | undefined} win
 * @returns {{
 *   setTimeout: ((fn: (...args: unknown[]) => void, ms?: number) => unknown) | null,
 *   clearTimeout: ((id: unknown) => void) | null,
 *   setInterval: ((fn: (...args: unknown[]) => void, ms?: number) => unknown) | null,
 *   clearInterval: ((id: unknown) => void) | null,
 * }}
 */
function captureSafeTimers(win) {
  const isCustomWin = Boolean(win && win !== _rootGlobal);
  const rawSetT = isCustomWin && typeof win.setTimeout === 'function' ? win.setTimeout : null;
  const rawClearT = isCustomWin && typeof win.clearTimeout === 'function' ? win.clearTimeout : null;
  const rawSetI = isCustomWin && typeof win.setInterval === 'function' ? win.setInterval : null;
  const rawClearI = isCustomWin && typeof win.clearInterval === 'function' ? win.clearInterval : null;
  return _ObjectFreeze({
    setTimeout: rawSetT ? (fn, ms) => _ReflectApply(rawSetT, win, [fn, ms]) : _bootSetTimeout,
    clearTimeout: rawClearT ? (id) => _ReflectApply(rawClearT, win, [id]) : _bootClearTimeout,
    setInterval: rawSetI ? (fn, ms) => _ReflectApply(rawSetI, win, [fn, ms]) : _bootSetInterval,
    clearInterval: rawClearI ? (id) => _ReflectApply(rawClearI, win, [id]) : _bootClearInterval,
  });
}

/**
 * Creates an AbortController wrapper backed by boot-captured AbortController primordials.
 *
 * @returns {{ signal: AbortSignal | null, abort: () => void }}
 */
function createSafeAbortController() {
  if (!_AbortController) {
    return _ObjectFreeze({ signal: null, abort: () => {} });
  }
  const ctrl = _ReflectConstruct(_AbortController, []);
  const signal = _AbortControllerSignal(ctrl);
  return _ObjectFreeze({
    signal,
    abort() {
      _AbortControllerAbort(ctrl);
    },
  });
}

const out = _ObjectCreate(null);
out._ObjectCreate = _ObjectCreate;
out._ObjectFreeze = _ObjectFreeze;
out._ObjectKeys = _ObjectKeys;
out._ObjectDefineProperty = _ObjectDefineProperty;
out._ObjectGetOwnPropertyDescriptor = _ObjectGetOwnPropertyDescriptor;
out._ObjectHasOwn = _ObjectHasOwn;
out._ReflectApply = _ReflectApply;
out._Error = _Error;
out._ArrayIsArray = _ArrayIsArray;
out._ArraySlice = _ArraySlice;
out._ArrayJoin = _ArrayJoin;
out._ArrayIncludes = _ArrayIncludes;
out._ArrayIndexOf = _ArrayIndexOf;
out._ArraySort = _ArraySort;
out._ArrayFilter = _ArrayFilter;
out._ArrayMap = _ArrayMap;
out._ArraySome = _ArraySome;
out._String = _String;
out._StringTrim = _StringTrim;
out._StringToLowerCase = _StringToLowerCase;
out._StringToUpperCase = _StringToUpperCase;
out._StringSlice = _StringSlice;
out._StringSplit = _StringSplit;
out._StringStartsWith = _StringStartsWith;
out._StringEndsWith = _StringEndsWith;
out._StringIncludes = _StringIncludes;
out._StringIndexOf = _StringIndexOf;
out._StringReplace = _StringReplace;
out._RegExpExec = _RegExpExec;
out._Map = _Map;
out._MapGet = _MapGet;
out._MapSet = _MapSet;
out._MapHas = _MapHas;
out._MapDelete = _MapDelete;
out._MapClear = _MapClear;
out._MapForEach = _MapForEach;
out._MapSize = _MapSize;
out._Set = _Set;
out._SetAdd = _SetAdd;
out._SetHas = _SetHas;
out._SetDelete = _SetDelete;
out._SetClear = _SetClear;
out._SetForEach = _SetForEach;
out._SetSize = _SetSize;
out._WeakMap = _WeakMap;
out._WeakMapGet = _WeakMapGet;
out._WeakMapSet = _WeakMapSet;
out._WeakMapHas = _WeakMapHas;
out._WeakMapDelete = _WeakMapDelete;
out._WeakSet = _WeakSet;
out._WeakSetAdd = _WeakSetAdd;
out._WeakSetHas = _WeakSetHas;
out._WeakSetDelete = _WeakSetDelete;
out._NumberIsFinite = _NumberIsFinite;
out._MathMax = _MathMax;
out._MathMin = _MathMin;
out._MathRound = _MathRound;
out._MathFloor = _MathFloor;
out._MathAbs = _MathAbs;
out._DateNow = _DateNow;
out._JSONParse = _JSONParse;
out._bootSetTimeout = _bootSetTimeout;
out._bootClearTimeout = _bootClearTimeout;
out.defineSafeDataProp = defineSafeDataProp;
out.pushSafeOwn = pushSafeOwn;
out.freezeNullDict = freezeNullDict;
out.regexTestSafe = regexTestSafe;
out.captureSafeTimers = captureSafeTimers;
out.createSafeAbortController = createSafeAbortController;

module.exports = _ObjectFreeze(out);
