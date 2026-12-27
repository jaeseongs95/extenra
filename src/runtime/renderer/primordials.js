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
const _ObjectEntries = Object.entries;
const _ObjectPrototype = Object.prototype;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectGetOwnPropertyNames = Object.getOwnPropertyNames;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ObjectIsExtensible = Object.isExtensible;
const _ObjectHasOwn = Object.hasOwn;
const _ObjectIsPrototypeOf = _uncurry(Object.prototype.isPrototypeOf);
const _ReflectGet = Reflect.get;
const _ReflectApply = Reflect.apply;
const _ReflectConstruct = Reflect.construct;

const _Error = Error;
const _ErrorIsError = typeof Error.isError === 'function' ? Error.isError : null;
const _bootConsole = typeof console === 'object' && console ? console : null;
const _bootConsoleWarn = _bootConsole && typeof _bootConsole.warn === 'function' ? _bootConsole.warn : null;

const _ArrayIsArray = Array.isArray;
const _ArrayJoin = _uncurry(Array.prototype.join);
const _ArrayIncludes = _uncurry(Array.prototype.includes);
const _ArrayIndexOf = _uncurry(Array.prototype.indexOf);
const _ArraySort = _uncurry(Array.prototype.sort);
const _ArraySome = _uncurry(Array.prototype.some);

const _String = String;
const _StringFromCodePoint = String.fromCodePoint;
const _StringCharCodeAt = _uncurry(String.prototype.charCodeAt);
const _StringTrim = _uncurry(String.prototype.trim);
const _StringToLowerCase = _uncurry(String.prototype.toLowerCase);
const _StringToUpperCase = _uncurry(String.prototype.toUpperCase);
const _StringSlice = _uncurry(String.prototype.slice);
const _StringStartsWith = _uncurry(String.prototype.startsWith);
const _StringEndsWith = _uncurry(String.prototype.endsWith);
const _StringIncludes = _uncurry(String.prototype.includes);
const _StringIndexOf = _uncurry(String.prototype.indexOf);
const _StringLastIndexOf = _uncurry(String.prototype.lastIndexOf);
const _StringPadStart = _uncurry(String.prototype.padStart);

const _Number = Number;
const _NumberNaN = Number.NaN;
const _NumberIsNaN = Number.isNaN;
const _NumberParseInt = Number.parseInt;
const _NumberToString = _uncurry(Number.prototype.toString);
const _Boolean = Boolean;

const _RegExp = RegExp;
const _RegExpExec = _uncurry(RegExp.prototype.exec);
const _RegExpGlobal = _uncurry(_ObjectGetOwnPropertyDescriptor(RegExp.prototype, 'global').get);
const _RegExpSource = _uncurry(_ObjectGetOwnPropertyDescriptor(RegExp.prototype, 'source').get);
const _RegExpFlags = _uncurry(_ObjectGetOwnPropertyDescriptor(RegExp.prototype, 'flags').get);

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
const _NumberIsInteger = Number.isInteger;
const _MathMax = Math.max;
const _MathMin = Math.min;
const _MathRound = Math.round;
const _MathFloor = Math.floor;
const _MathCeil = Math.ceil;
const _MathAbs = Math.abs;
const _MathTrunc = Math.trunc;

const _Date = Date;
const _DateNow = Date.now;
const _DateToISOString = _uncurry(Date.prototype.toISOString);
const _JSONParse = JSON.parse;

function toIsoTimestamp(ms) {
  return _DateToISOString(ms === undefined ? new _Date() : new _Date(ms));
}

const _rootGlobal = globalThis;
const _URL = typeof _rootGlobal.URL === 'function' ? _rootGlobal.URL : null;
const _CustomEvent = typeof _rootGlobal.CustomEvent === 'function' ? _rootGlobal.CustomEvent : null;
const _Event = typeof _rootGlobal.Event === 'function' ? _rootGlobal.Event : null;
function bindGlobalFn(fn) {
  return typeof fn === 'function' ? fn.bind(_rootGlobal) : null;
}
const _bootSetTimeout = bindGlobalFn(_rootGlobal.setTimeout);
const _bootClearTimeout = bindGlobalFn(_rootGlobal.clearTimeout);
const _bootSetInterval = bindGlobalFn(_rootGlobal.setInterval);
const _bootClearInterval = bindGlobalFn(_rootGlobal.clearInterval);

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
 * Reads an own property value without traversing Object.prototype.
 *
 * @param {unknown} obj
 * @param {string | number | symbol} key
 * @returns {unknown}
 */
function getOwn(obj, key) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

/**
 * Reads an own non-accessor data property value without invoking getters or prototype lookup.
 *
 * @param {unknown} obj
 * @param {string | number | symbol} key
 * @returns {unknown}
 */
function getOwnData(obj, key) {
  if (obj === null || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  const desc = _ObjectGetOwnPropertyDescriptor(obj, key);
  if (!desc || _ObjectHasOwn(desc, 'get') || _ObjectHasOwn(desc, 'set')) return undefined;
  return desc.value;
}

const ONCE_LISTENER_OPTIONS = _ObjectCreate(null);
defineSafeDataProp(ONCE_LISTENER_OPTIONS, 'once', true);
_ObjectFreeze(ONCE_LISTENER_OPTIONS);

const PASSIVE_LISTENER_OPTIONS = _ObjectCreate(null);
defineSafeDataProp(PASSIVE_LISTENER_OPTIONS, 'passive', true);
_ObjectFreeze(PASSIVE_LISTENER_OPTIONS);

const CAPTURE_PASSIVE_LISTENER_OPTIONS = _ObjectCreate(null);
defineSafeDataProp(CAPTURE_PASSIVE_LISTENER_OPTIONS, 'capture', true);
defineSafeDataProp(CAPTURE_PASSIVE_LISTENER_OPTIONS, 'passive', true);
_ObjectFreeze(CAPTURE_PASSIVE_LISTENER_OPTIONS);

const FALSE_CAPTURE_OPTIONS = _ObjectCreate(null);
defineSafeDataProp(FALSE_CAPTURE_OPTIONS, 'capture', false);
_ObjectFreeze(FALSE_CAPTURE_OPTIONS);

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
 * Species-free array slice immune to `Array[Symbol.species]` and `Array.prototype[i]` tampering.
 *
 * @template T
 * @param {ArrayLike<T>} arr
 * @param {number} [start]
 * @param {number} [end]
 * @returns {T[]}
 */
function _ArraySlice(arr, start, end) {
  const out = [];
  if (!arr || typeof arr.length !== 'number') return out;
  const len = arr.length >>> 0;
  let s = start === undefined ? 0 : _MathTrunc(_Number(start)) || 0;
  if (s < 0) s = _MathMax(len + s, 0);
  else if (s > len) s = len;
  let e = end === undefined ? len : _MathTrunc(_Number(end)) || 0;
  if (e < 0) e = _MathMax(len + e, 0);
  else if (e > len) e = len;
  for (let i = s; i < e; i += 1) {
    if (_ObjectHasOwn(arr, i)) {
      pushSafeOwn(out, arr[i]);
    }
  }
  return out;
}

/**
 * Species-free array filter immune to `Array[Symbol.species]` tampering.
 *
 * @template T
 * @param {ArrayLike<T>} arr
 * @param {(val: T, idx: number, list: ArrayLike<T>) => unknown} pred
 * @param {unknown} [thisArg]
 * @returns {T[]}
 */
function _ArrayFilter(arr, pred, thisArg) {
  const out = [];
  if (!arr || typeof arr.length !== 'number') return out;
  const len = arr.length >>> 0;
  for (let i = 0; i < len; i += 1) {
    if (!_ObjectHasOwn(arr, i)) continue;
    const v = arr[i];
    if (_ReflectApply(pred, thisArg, [v, i, arr])) {
      pushSafeOwn(out, v);
    }
  }
  return out;
}

/**
 * Species-free array map immune to `Array[Symbol.species]` tampering.
 *
 * @template T, U
 * @param {ArrayLike<T>} arr
 * @param {(val: T, idx: number, list: ArrayLike<T>) => U} fn
 * @param {unknown} [thisArg]
 * @returns {U[]}
 */
function _ArrayMap(arr, fn, thisArg) {
  const out = [];
  if (!arr || typeof arr.length !== 'number') return out;
  const len = arr.length >>> 0;
  for (let i = 0; i < len; i += 1) {
    if (!_ObjectHasOwn(arr, i)) continue;
    pushSafeOwn(out, _ReflectApply(fn, thisArg, [arr[i], i, arr]));
  }
  return out;
}

function resolveNumericBackref(repl, i, next, groups) {
  const two = i + 2 < repl.length ? _StringSlice(repl, i + 1, i + 3) : '';
  let num = _Number(next);
  let step = 1;
  if (two.length === 2 && two[1] >= '0' && two[1] <= '9') {
    const twoNum = _Number(two);
    if (twoNum >= 1 && twoNum <= groups.length) {
      num = twoNum;
      step = 2;
    }
  }
  if (num >= 1 && num <= groups.length) {
    const g = groups[num - 1];
    return { text: g === undefined ? '' : _String(g), advance: step };
  }
  return { text: '$', advance: 0 };
}

function resolveDollarEscape(repl, i, matchStr, groups, matchIndex, wholeStr) {
  const next = _StringSlice(repl, i + 1, i + 2);
  if (next === '$') return { text: '$', advance: 1 };
  if (next === '&') return { text: matchStr, advance: 1 };
  if (next === '`') return { text: _StringSlice(wholeStr, 0, matchIndex), advance: 1 };
  if (next === "'") return { text: _StringSlice(wholeStr, matchIndex + matchStr.length), advance: 1 };
  if (next >= '0' && next <= '9') return resolveNumericBackref(repl, i, next, groups);
  return { text: '$', advance: 0 };
}

function expandReplacePattern(repl, matchStr, groups, matchIndex, wholeStr) {
  if (_StringIndexOf(repl, '$') === -1) return repl;
  let res = '';
  for (let i = 0; i < repl.length; i += 1) {
    const ch = _StringSlice(repl, i, i + 1);
    if (ch !== '$' || i + 1 >= repl.length) {
      res += ch;
      continue;
    }
    const token = resolveDollarEscape(repl, i, matchStr, groups, matchIndex, wholeStr);
    res += token.text;
    i += token.advance;
  }
  return res;
}

function invokeReplaceCallback(replacement, matchStr, groups, matchIndex, wholeStr) {
  const args = [];
  pushSafeOwn(args, matchStr);
  for (let i = 0; i < groups.length; i += 1) {
    pushSafeOwn(args, groups[i]);
  }
  pushSafeOwn(args, matchIndex);
  pushSafeOwn(args, wholeStr);
  return _String(_ReflectApply(replacement, undefined, args));
}

function computeReplacementSegment(replacement, matchStr, groups, matchIndex, wholeStr) {
  if (typeof replacement === 'function') {
    return invokeReplaceCallback(replacement, matchStr, groups, matchIndex, wholeStr);
  }
  return expandReplacePattern(_String(replacement), matchStr, groups, matchIndex, wholeStr);
}

function extractMatchGroups(m) {
  const groups = [];
  for (let g = 1; g < m.length; g += 1) pushSafeOwn(groups, m[g]);
  return groups;
}

function replaceGlobalRegExp(str, rx, replacement) {
  let out = '';
  let lastEnd = 0;
  let m = _RegExpExec(rx, str);
  while (m !== null) {
    out += _StringSlice(str, lastEnd, m.index);
    out += computeReplacementSegment(replacement, m[0], extractMatchGroups(m), m.index, str);
    lastEnd = m.index + m[0].length;
    if (m[0].length === 0) {
      rx.lastIndex = m.index + 1;
      if (rx.lastIndex > str.length) break;
    }
    m = _RegExpExec(rx, str);
  }
  return out + _StringSlice(str, lastEnd);
}

/**
 * Primordial-safe string replace immune to `RegExp.prototype[Symbol.replace]` and `RegExp.prototype.exec` tampering.
 *
 * @param {string} rawStr
 * @param {string | RegExp} search
 * @param {string | ((...args: unknown[]) => string)} replacement
 * @returns {string}
 */
function _StringReplace(rawStr, search, replacement) {
  const str = _String(rawStr);
  if (typeof search === 'string') {
    const idx = _StringIndexOf(str, search);
    if (idx === -1) return str;
    const seg = computeReplacementSegment(replacement, search, [], idx, str);
    return _StringSlice(str, 0, idx) + seg + _StringSlice(str, idx + search.length);
  }
  if (!search || typeof search !== 'object') return str;
  const rx = new _RegExp(_RegExpSource(search), _RegExpFlags(search));
  rx.lastIndex = 0;
  if (_RegExpGlobal(search)) return replaceGlobalRegExp(str, rx, replacement);
  const m = _RegExpExec(rx, str);
  if (!m) return str;
  const seg = computeReplacementSegment(replacement, m[0], extractMatchGroups(m), m.index, str);
  return _StringSlice(str, 0, m.index) + seg + _StringSlice(str, m.index + m[0].length);
}

function splitByStringSeparator(str, sep, maxItems, out) {
  if (sep === '') {
    const cap = _MathMin(str.length, maxItems);
    for (let i = 0; i < cap; i += 1) pushSafeOwn(out, _StringSlice(str, i, i + 1));
    return out;
  }
  let pos = 0;
  while (out.length < maxItems) {
    const idx = _StringIndexOf(str, sep, pos);
    if (idx === -1) {
      pushSafeOwn(out, _StringSlice(str, pos));
      break;
    }
    pushSafeOwn(out, _StringSlice(str, pos, idx));
    pos = idx + sep.length;
  }
  return out;
}

function appendSplitMatchGroups(m, out, maxItems) {
  for (let g = 1; g < m.length && out.length < maxItems; g += 1) {
    pushSafeOwn(out, m[g]);
  }
}

function advanceZeroWidthRegExp(rx, m, strLen) {
  if (m[0].length !== 0) return true;
  rx.lastIndex = m.index + 1;
  return rx.lastIndex <= strLen;
}

function splitByRegExpSeparator(str, sep, maxItems, out) {
  const origFlags = _RegExpFlags(sep);
  const gFlags = _StringIncludes(origFlags, 'g') ? origFlags : `${origFlags}g`;
  const rx = new _RegExp(_RegExpSource(sep), gFlags);
  rx.lastIndex = 0;
  let lastEnd = 0;
  let m = _RegExpExec(rx, str);
  while (m !== null && out.length < maxItems) {
    const skipEmpty = m[0].length === 0 && (m.index === lastEnd || m.index === str.length);
    if (!skipEmpty) {
      pushSafeOwn(out, _StringSlice(str, lastEnd, m.index));
      appendSplitMatchGroups(m, out, maxItems);
      lastEnd = m.index + m[0].length;
    }
    if (!advanceZeroWidthRegExp(rx, m, str.length)) break;
    m = _RegExpExec(rx, str);
  }
  if (out.length < maxItems) pushSafeOwn(out, _StringSlice(str, lastEnd));
  return out;
}

/**
 * Primordial-safe string split immune to `RegExp.prototype[Symbol.split]` and `Array[Symbol.species]` tampering.
 *
 * @param {string} rawStr
 * @param {string | RegExp | undefined} sep
 * @param {number} [limit]
 * @returns {string[]}
 */
function _StringSplit(rawStr, sep, limit) {
  const str = _String(rawStr);
  const maxItems = limit === undefined ? 0xffffffff : limit >>> 0;
  const out = [];
  if (maxItems === 0) return out;
  if (sep === undefined) {
    pushSafeOwn(out, str);
    return out;
  }
  if (typeof sep === 'string') return splitByStringSeparator(str, sep, maxItems, out);
  return splitByRegExpSeparator(str, sep, maxItems, out);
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
  const isCustomWin = _Boolean(win && win !== _rootGlobal);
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

/**
 * Formats an unknown error value into a safe string without trusting tampered prototypes or throwing getters.
 *
 * @param {unknown} err
 * @returns {string}
 */
function safeFormatErrorMessage(err) {
  if (err === null || err === undefined) return _String(err);
  if (typeof err === 'object') {
    if ((_ErrorIsError && _ErrorIsError(err)) || _ObjectHasOwn(err, 'message')) {
      try {
        const msg = err.message;
        if (typeof msg === 'string' && msg) return msg;
      } catch (_fmtErr) {
        return 'ERR_UNSERIALIZABLE_ERROR';
      }
    }
  }
  try {
    return _String(err);
  } catch (_strErr) {
    return 'ERR_UNSERIALIZABLE_ERROR';
  }
}

function uncurryProtoMethod(proto, prop) {
  if (!proto) return null;
  const fn = proto[prop];
  return typeof fn === 'function' ? _uncurry(fn) : null;
}

function uncurryProtoGetterSafe(proto, prop) {
  if (!proto) return null;
  const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
  return desc && typeof desc.get === 'function' ? _uncurry(desc.get) : null;
}

function uncurryProtoSetterSafe(proto, prop) {
  if (!proto) return null;
  const desc = _ObjectGetOwnPropertyDescriptor(proto, prop);
  return desc && typeof desc.set === 'function' ? _uncurry(desc.set) : null;
}

function captureDomPrimordials(scope) {
  const g = scope && typeof scope === 'object' ? scope : null;
  const EventCtor = g && typeof g.Event === 'function' ? g.Event : null;
  const EventTargetCtor = g && typeof g.EventTarget === 'function' ? g.EventTarget : null;
  const ElementCtor = g && typeof g.Element === 'function' ? g.Element : null;
  const NodeCtor = g && typeof g.Node === 'function' ? g.Node : null;
  const DocumentCtor = g && typeof g.Document === 'function' ? g.Document : null;
  const MutationObserverCtor = g && typeof g.MutationObserver === 'function' ? g.MutationObserver : null;

  const eventProto = EventCtor ? EventCtor.prototype : null;
  const eventTargetProto = EventTargetCtor ? EventTargetCtor.prototype : null;
  const elementProto = ElementCtor ? ElementCtor.prototype : null;
  const nodeProto = NodeCtor ? NodeCtor.prototype : null;
  const documentProto = DocumentCtor ? DocumentCtor.prototype : null;
  const MouseEventCtor = g && typeof g.MouseEvent === 'function' ? g.MouseEvent : null;
  const KeyboardEventCtor = g && typeof g.KeyboardEvent === 'function' ? g.KeyboardEvent : null;
  const mouseEventProto = MouseEventCtor ? MouseEventCtor.prototype : null;
  const keyboardEventProto = KeyboardEventCtor ? KeyboardEventCtor.prototype : null;

  return _ObjectFreeze({
    hasNativeDom: _Boolean(ElementCtor && EventTargetCtor && EventCtor),
    MutationObserverCtor,
    addEventListener: uncurryProtoMethod(eventTargetProto, 'addEventListener'),
    removeEventListener: uncurryProtoMethod(eventTargetProto, 'removeEventListener'),
    attachShadow: uncurryProtoMethod(elementProto, 'attachShadow'),
    createElement: uncurryProtoMethod(documentProto, 'createElement'),
    createTextNode: uncurryProtoMethod(documentProto, 'createTextNode'),
    appendChild: uncurryProtoMethod(nodeProto, 'appendChild'),
    removeChild: uncurryProtoMethod(nodeProto, 'removeChild'),
    insertBefore: uncurryProtoMethod(nodeProto, 'insertBefore'),
    setAttribute: uncurryProtoMethod(elementProto, 'setAttribute'),
    getAttribute: uncurryProtoMethod(elementProto, 'getAttribute'),
    removeAttribute: uncurryProtoMethod(elementProto, 'removeAttribute'),
    getBoundingClientRect: uncurryProtoMethod(elementProto, 'getBoundingClientRect'),
    scrollTopGet: uncurryProtoGetterSafe(elementProto, 'scrollTop'),
    scrollTopSet: uncurryProtoSetterSafe(elementProto, 'scrollTop'),
    scrollLeftGet: uncurryProtoGetterSafe(elementProto, 'scrollLeft'),
    scrollLeftSet: uncurryProtoSetterSafe(elementProto, 'scrollLeft'),
    eventTypeGet: uncurryProtoGetterSafe(eventProto, 'type'),
    eventIsTrustedGet: uncurryProtoGetterSafe(eventProto, 'isTrusted'),
    eventTargetGet: uncurryProtoGetterSafe(eventProto, 'target'),
    eventCurrentTargetGet: uncurryProtoGetterSafe(eventProto, 'currentTarget'),
    eventDefaultPreventedGet: uncurryProtoGetterSafe(eventProto, 'defaultPrevented'),
    eventPreventDefault: uncurryProtoMethod(eventProto, 'preventDefault'),
    eventStopPropagation: uncurryProtoMethod(eventProto, 'stopPropagation'),
    mouseShiftKeyGet: uncurryProtoGetterSafe(mouseEventProto, 'shiftKey'),
    mouseCtrlKeyGet: uncurryProtoGetterSafe(mouseEventProto, 'ctrlKey'),
    mouseMetaKeyGet: uncurryProtoGetterSafe(mouseEventProto, 'metaKey'),
    mouseAltKeyGet: uncurryProtoGetterSafe(mouseEventProto, 'altKey'),
    keyShiftKeyGet: uncurryProtoGetterSafe(keyboardEventProto, 'shiftKey'),
    keyCtrlKeyGet: uncurryProtoGetterSafe(keyboardEventProto, 'ctrlKey'),
    keyMetaKeyGet: uncurryProtoGetterSafe(keyboardEventProto, 'metaKey'),
    keyAltKeyGet: uncurryProtoGetterSafe(keyboardEventProto, 'altKey'),
    keyKeyGet: uncurryProtoGetterSafe(keyboardEventProto, 'key'),
    keyIsComposingGet: uncurryProtoGetterSafe(keyboardEventProto, 'isComposing'),
    keyKeyCodeGet: uncurryProtoGetterSafe(keyboardEventProto, 'keyCode'),
  });
}

function readEventModifierSafe(ev, prop, nativeGetter) {
  if (!ev || typeof ev !== 'object') return false;
  if (typeof nativeGetter === 'function') {
    try {
      return nativeGetter(ev) === true;
    } catch (_err) {
      // Fall back to own property only for non-native mock events.
    }
  }
  return getOwn(ev, prop) === true;
}

function readEventPropSafe(ev, prop, nativeGetter, fallback = undefined) {
  if (!ev || typeof ev !== 'object') return fallback;
  if (typeof nativeGetter === 'function') {
    try {
      return nativeGetter(ev);
    } catch (_err) {
      // Fall back to own property only for non-native mock events.
    }
  }
  const ownVal = getOwn(ev, prop);
  return ownVal === undefined ? fallback : ownVal;
}

function readAnyEventModifierSafe(ev, domPrims, prop) {
  if (!ev || typeof ev !== 'object') return false;
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  let mouseGetter = null;
  let keyGetter = null;
  if (prop === 'shiftKey') {
    mouseGetter = prims.mouseShiftKeyGet;
    keyGetter = prims.keyShiftKeyGet;
  } else if (prop === 'ctrlKey') {
    mouseGetter = prims.mouseCtrlKeyGet;
    keyGetter = prims.keyCtrlKeyGet;
  } else if (prop === 'metaKey') {
    mouseGetter = prims.mouseMetaKeyGet;
    keyGetter = prims.keyMetaKeyGet;
  } else if (prop === 'altKey') {
    mouseGetter = prims.mouseAltKeyGet;
    keyGetter = prims.keyAltKeyGet;
  }
  if (typeof mouseGetter === 'function') {
    try {
      return mouseGetter(ev) === true;
    } catch (_err) {
      // Not a MouseEvent instance; try KeyboardEvent getter next.
    }
  }
  if (typeof keyGetter === 'function') {
    try {
      return keyGetter(ev) === true;
    } catch (_err) {
      // Not a KeyboardEvent instance; fall back to own property for mocks.
    }
  }
  return getOwn(ev, prop) === true;
}

function safePreventDefault(ev, domPrims) {
  if (!ev || typeof ev !== 'object') return false;
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  if (typeof prims.eventPreventDefault === 'function') {
    try {
      prims.eventPreventDefault(ev);
      return true;
    } catch (_err) {
      // Fall back to own method only for non-native mock events.
    }
  }
  const ownFn = getOwn(ev, 'preventDefault');
  if (typeof ownFn === 'function') {
    _ReflectApply(ownFn, ev, []);
    return true;
  }
  return false;
}

function safeStopPropagation(ev, domPrims) {
  if (!ev || typeof ev !== 'object') return false;
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  if (typeof prims.eventStopPropagation === 'function') {
    try {
      prims.eventStopPropagation(ev);
      return true;
    } catch (_err) {
      // Fall back to own method only for non-native mock events.
    }
  }
  const ownFn = getOwn(ev, 'stopPropagation');
  if (typeof ownFn === 'function') {
    _ReflectApply(ownFn, ev, []);
    return true;
  }
  return false;
}

function safeEventTarget(ev, domPrims) {
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  return readEventPropSafe(ev, 'target', prims.eventTargetGet, null);
}

const MODULE_DOM_PRIMORDIALS = captureDomPrimordials(_rootGlobal);

function isNativeTrustedEvent(ev, expectedTarget, domPrims) {
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  if (!ev || typeof ev !== 'object' || !prims.eventTypeGet) {
    return false;
  }
  try {
    prims.eventTypeGet(ev);
  } catch (_err) {
    return false;
  }
  let trusted = false;
  if (prims.eventIsTrustedGet) {
    try {
      trusted = prims.eventIsTrustedGet(ev) === true;
    } catch (_err) {
      return false;
    }
  } else {
    const ownDesc = _ObjectGetOwnPropertyDescriptor(ev, 'isTrusted');
    if (!ownDesc || ownDesc.configurable !== false) {
      return false;
    }
    if (typeof ownDesc.get === 'function') {
      try {
        trusted = _ReflectApply(ownDesc.get, ev, []) === true;
      } catch (_err) {
        return false;
      }
    } else if (ownDesc.writable === false && _ObjectHasOwn(ownDesc, 'value')) {
      trusted = ownDesc.value === true;
    } else {
      return false;
    }
  }
  if (!trusted) return false;
  if (expectedTarget && prims.eventCurrentTargetGet) {
    try {
      return prims.eventCurrentTargetGet(ev) === expectedTarget;
    } catch (_err) {
      return false;
    }
  }
  return true;
}

function isTrustedUiEvent(ev, expectedTarget, domPrims) {
  if (!ev || typeof ev !== 'object') return false;
  const prims = domPrims || MODULE_DOM_PRIMORDIALS;
  if (prims.hasNativeDom) {
    return isNativeTrustedEvent(ev, expectedTarget, prims);
  }
  if (prims.eventTypeGet && prims.eventIsTrustedGet) {
    let isNativeEv;
    try {
      prims.eventTypeGet(ev);
      isNativeEv = true;
    } catch (_err) {
      isNativeEv = false;
    }
    if (isNativeEv) {
      try {
        return prims.eventIsTrustedGet(ev) === true;
      } catch (_err) {
        return false;
      }
    }
  }
  return _ObjectHasOwn(ev, 'isTrusted') && ev.isTrusted === true;
}

function getNestedMap(outerMap, keyA, keyB) {
  const inner = _MapGet(outerMap, keyA);
  return inner ? _MapGet(inner, keyB) : undefined;
}

function hasNestedMap(outerMap, keyA, keyB) {
  const inner = _MapGet(outerMap, keyA);
  return inner ? _MapHas(inner, keyB) : false;
}

function setNestedMap(outerMap, keyA, keyB, value) {
  let inner = _MapGet(outerMap, keyA);
  if (!inner) {
    inner = new _Map();
    _MapSet(outerMap, keyA, inner);
  }
  _MapSet(inner, keyB, value);
}

function deleteNestedMap(outerMap, keyA, keyB) {
  const inner = _MapGet(outerMap, keyA);
  if (!inner) return false;
  const deleted = _MapDelete(inner, keyB);
  if (_MapSize(inner) === 0) {
    _MapDelete(outerMap, keyA);
  }
  return deleted;
}

/**
 * Reports an operational warning using boot-captured console.warn without trusting
 * tampered globals or throwing back into caller control flow.
 *
 * @param {string} tag
 * @param {unknown} err
 * @returns {boolean}
 */
function reportSafeWarn(tag, err) {
  const detail = safeFormatErrorMessage(err);
  const msg = `[addon-host] ${tag}: ${detail}`;
  if (!_bootConsoleWarn) {
    return false;
  }
  try {
    _ReflectApply(_bootConsoleWarn, _bootConsole, [msg]);
    return true;
  } catch (_warnErr) {
    return false;
  }
}

const out = _ObjectCreate(null);
out._ObjectCreate = _ObjectCreate;
out._ObjectFreeze = _ObjectFreeze;
out._ObjectKeys = _ObjectKeys;
out._ObjectEntries = _ObjectEntries;
out._ObjectPrototype = _ObjectPrototype;
out._ObjectDefineProperty = _ObjectDefineProperty;
out._ObjectGetOwnPropertyDescriptor = _ObjectGetOwnPropertyDescriptor;
out._ObjectGetOwnPropertyNames = _ObjectGetOwnPropertyNames;
out._ObjectGetPrototypeOf = _ObjectGetPrototypeOf;
out._ObjectIsExtensible = _ObjectIsExtensible;
out._ObjectHasOwn = _ObjectHasOwn;
out._ObjectIsPrototypeOf = _ObjectIsPrototypeOf;
out._ReflectGet = _ReflectGet;
out._ReflectApply = _ReflectApply;
out._Error = _Error;
out._ErrorIsError = _ErrorIsError;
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
out._StringFromCodePoint = _StringFromCodePoint;
out._StringCharCodeAt = _StringCharCodeAt;
out._StringTrim = _StringTrim;
out._StringToLowerCase = _StringToLowerCase;
out._StringToUpperCase = _StringToUpperCase;
out._StringSlice = _StringSlice;
out._StringSplit = _StringSplit;
out._StringStartsWith = _StringStartsWith;
out._StringEndsWith = _StringEndsWith;
out._StringIncludes = _StringIncludes;
out._StringIndexOf = _StringIndexOf;
out._StringLastIndexOf = _StringLastIndexOf;
out._StringPadStart = _StringPadStart;
out._StringReplace = _StringReplace;
out._Number = _Number;
out._NumberNaN = _NumberNaN;
out._NumberIsNaN = _NumberIsNaN;
out._NumberParseInt = _NumberParseInt;
out._NumberToString = _NumberToString;
out._Boolean = _Boolean;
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
out._NumberIsInteger = _NumberIsInteger;
out._MathMax = _MathMax;
out._MathMin = _MathMin;
out._MathRound = _MathRound;
out._MathFloor = _MathFloor;
out._MathCeil = _MathCeil;
out._MathAbs = _MathAbs;
out._Date = _Date;
out._DateNow = _DateNow;
out._DateToISOString = _DateToISOString;
out.toIsoTimestamp = toIsoTimestamp;
out._URL = _URL;
out._CustomEvent = _CustomEvent;
out._Event = _Event;
out._JSONParse = _JSONParse;
out._bootSetTimeout = _bootSetTimeout;
out._bootClearTimeout = _bootClearTimeout;
out.defineSafeDataProp = defineSafeDataProp;
out.getOwn = getOwn;
out.getOwnData = getOwnData;
out.ONCE_LISTENER_OPTIONS = ONCE_LISTENER_OPTIONS;
out.PASSIVE_LISTENER_OPTIONS = PASSIVE_LISTENER_OPTIONS;
out.CAPTURE_PASSIVE_LISTENER_OPTIONS = CAPTURE_PASSIVE_LISTENER_OPTIONS;
out.FALSE_CAPTURE_OPTIONS = FALSE_CAPTURE_OPTIONS;
out.pushSafeOwn = pushSafeOwn;
out.freezeNullDict = freezeNullDict;
out.regexTestSafe = regexTestSafe;
out.captureSafeTimers = captureSafeTimers;
out.createSafeAbortController = createSafeAbortController;
out.safeFormatErrorMessage = safeFormatErrorMessage;
out.captureDomPrimordials = captureDomPrimordials;
out.MODULE_DOM_PRIMORDIALS = MODULE_DOM_PRIMORDIALS;
out.isNativeTrustedEvent = isNativeTrustedEvent;
out.isTrustedUiEvent = isTrustedUiEvent;
out.readEventModifierSafe = readEventModifierSafe;
out.readAnyEventModifierSafe = readAnyEventModifierSafe;
out.readEventPropSafe = readEventPropSafe;
out.safePreventDefault = safePreventDefault;
out.safeStopPropagation = safeStopPropagation;
out.safeEventTarget = safeEventTarget;
out.getNestedMap = getNestedMap;
out.hasNestedMap = hasNestedMap;
out.setNestedMap = setNestedMap;
out.deleteNestedMap = deleteNestedMap;
out.reportSafeWarn = reportSafeWarn;

module.exports = _ObjectFreeze(out);
