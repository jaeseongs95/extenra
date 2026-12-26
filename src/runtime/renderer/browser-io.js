'use strict';

/**
 * Sandboxed Browser IO Helper for AddonContextV3 (`clipboard`, `files`, `env.openExternal`) (v3.8.4 — SOLID #0).
 *
 * - Encapsulates `navigator.clipboard`, `Blob`/`URL.createObjectURL` downloads, and
 *   hidden `<input type="file">` reads inside the host kernel so plugins never touch
 *   `document.body` or raw browser globals directly.
 * - Primordial-safe & prototype-pollution resilient (Electron 45 Chromium World 998 hardened).
 */

const { makeResolvedPromise, makeRejectedPromise, invokePromiseSafe, _Promise, hardenReturnedPromise, shadowThenableOnResolvedValue } = require('./promise-safe');
const { _Error, reportSafeWarn, getOwn, ONCE_LISTENER_OPTIONS, _bootSetTimeout } = require('./primordials');
const { validateRawUrlSyntax } = require('../../core/net-policy');
const { normalizeHostDiagnostic, deepFreezeDiagnostic } = require('../../core/diagnostic-normalizer');
const { CORE_ERROR_CODES } = require('../../core/domain-enums');

const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _ObjectCreate = Object.create;
const _ObjectGetProtoOf = Object.getPrototypeOf;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringLastIndexOf = Function.prototype.call.bind(String.prototype.lastIndexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringFromCharCode = String.fromCharCode;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectIsPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);
const _URL = typeof URL === 'function' ? URL : null;

const MAX_CLIPBOARD_BYTES = 262144;
const MAX_FILE_BYTES = 2 * 1024 * 1024;

function makeFrozenLookupMap(keys) {
  const map = _ObjectCreate(null);
  for (let i = 0; i < keys.length; i += 1) {
    map[keys[i]] = true;
  }
  return _ObjectFreeze(map);
}

const WINDOWS_RESERVED_EXPORT_MAP = makeFrozenLookupMap([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const ALLOWED_EXPORT_EXTENSIONS_MAP = makeFrozenLookupMap([
  '.json', '.txt', '.md', '.csv', '.log', '.yaml', '.yml', '.toml', '.ini', '.conf',
]);
const ALLOWED_EXPORT_MIME_MAP = makeFrozenLookupMap([
  'application/json', 'text/plain', 'text/markdown', 'text/csv',
  'application/yaml', 'application/x-yaml', 'text/yaml', 'application/toml',
]);

const _ReflectApply = typeof Reflect === 'function' && Reflect.apply ? Reflect.apply : (fn, self, args) => fn.apply(self, args);
const _GetOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectDefineProperty = Object.defineProperty;
const _SymbolIterator = typeof Symbol === 'function' ? Symbol.iterator : null;

function findProtoDesc(proto, prop) {
  let cur = proto;
  for (let hop = 0; cur && hop < 8; hop += 1) {
    const desc = _GetOwnPropDesc(cur, prop);
    if (desc) return desc;
    cur = _ObjectGetProtoOf(cur);
  }
  return null;
}

function getProtoGetter(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.get === 'function' ? desc.get : null;
}

function getProtoSetter(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.set === 'function' ? desc.set : null;
}

function getProtoMethod(proto, prop) {
  const desc = findProtoDesc(proto, prop);
  return desc && typeof desc.value === 'function' ? desc.value : null;
}

const _BOOT_GLOBAL = typeof globalThis === 'object' && globalThis ? globalThis : null;
const _WindowProto = typeof Window === 'function' ? Window.prototype : null;
const _DocumentProto = typeof Document === 'function' ? Document.prototype : null;
const _ElementProto = typeof Element === 'function' ? Element.prototype : null;
const _NodeProto = typeof Node === 'function' ? Node.prototype : null;
const _HTMLElementProto = typeof HTMLElement === 'function' ? HTMLElement.prototype : null;
const _HTMLInputProto = typeof HTMLInputElement === 'function' ? HTMLInputElement.prototype : null;
const _EventTargetProto = typeof EventTarget === 'function' ? EventTarget.prototype : null;
const _NavigatorProto = typeof Navigator === 'function' ? Navigator.prototype : null;
const _ClipboardProto = typeof Clipboard === 'function' ? Clipboard.prototype : null;
const _UserActivationProto = typeof UserActivation === 'function' ? UserActivation.prototype : null;
const _URLProto = _URL && _URL.prototype ? _URL.prototype : null;
const _Blob = typeof Blob === 'function' ? Blob : null;
const _BlobProto = _Blob && _Blob.prototype ? _Blob.prototype : null;
const _File = typeof File === 'function' ? File : null;
const _FileProto = _File && _File.prototype ? _File.prototype : null;
const _FileListProto = typeof FileList === 'function' ? FileList.prototype : null;
const _FileReader = typeof FileReader === 'function' ? FileReader : null;
const _FileReaderProto = _FileReader && _FileReader.prototype ? _FileReader.prototype : null;

const _WindowNavigatorGet =
  getProtoGetter(_WindowProto, 'navigator') ||
  (_BOOT_GLOBAL ? getProtoGetter(_BOOT_GLOBAL, 'navigator') : null);
const _BOOT_NAVIGATOR = (() => {
  if (_WindowNavigatorGet && _BOOT_GLOBAL) {
    try {
      return _ReflectApply(_WindowNavigatorGet, _BOOT_GLOBAL, []);
    } catch (err) {
      reportSafeWarn('browser-io:bootNavigator', err);
    }
  }
  return typeof navigator === 'object' ? navigator : null;
})();
const _WindowOpen = getProtoMethod(_WindowProto, 'open') || (typeof open === 'function' ? open : null);
const _DocCreateElement = getProtoMethod(_DocumentProto, 'createElement');
const _DocumentBodyGet = getProtoGetter(_DocumentProto, 'body');
const _DocumentElGet = getProtoGetter(_DocumentProto, 'documentElement');
const _ElemSetAttribute = getProtoMethod(_ElementProto, 'setAttribute');
const _NodeAppendChild = getProtoMethod(_NodeProto, 'appendChild');
const _NodeRemoveChild = getProtoMethod(_NodeProto, 'removeChild');
const _NodeParentNodeGet = getProtoGetter(_NodeProto, 'parentNode');
const _HTMLElemClick = getProtoMethod(_HTMLElementProto, 'click');
const _EventTargetAddListener = getProtoMethod(_EventTargetProto, 'addEventListener');
const _InputTypeSet = getProtoSetter(_HTMLInputProto, 'type');
const _InputAcceptSet = getProtoSetter(_HTMLInputProto, 'accept');
const _InputFilesGet = getProtoGetter(_HTMLInputProto, 'files');
const _FileListItem = getProtoMethod(_FileListProto, 'item');
const _BlobSizeGet = getProtoGetter(_BlobProto, 'size');
const _BlobText = getProtoMethod(_BlobProto, 'text');
const _FileNameGet = getProtoGetter(_FileProto, 'name');
const _FileReaderReadAsText = getProtoMethod(_FileReaderProto, 'readAsText');
const _FileReaderResultGet = getProtoGetter(_FileReaderProto, 'result');
const _NavigatorUserActivationGet = getProtoGetter(_NavigatorProto, 'userActivation');
const _NavigatorClipboardGet = getProtoGetter(_NavigatorProto, 'clipboard');
const _ClipboardWriteText = getProtoMethod(_ClipboardProto, 'writeText');
const _UserActivationIsActiveGet = getProtoGetter(_UserActivationProto, 'isActive');
const _URLProtocolGet = getProtoGetter(_URLProto, 'protocol');
const _URLUsernameGet = getProtoGetter(_URLProto, 'username');
const _URLPasswordGet = getProtoGetter(_URLProto, 'password');
const _URLHrefGet = getProtoGetter(_URLProto, 'href');
const _URLOriginGet = getProtoGetter(_URLProto, 'origin');
const _URLPathnameGet = getProtoGetter(_URLProto, 'pathname');
const _URLSearchGet = getProtoGetter(_URLProto, 'search');
const _URLCreateObjectURL = _URL && typeof _URL.createObjectURL === 'function' ? _URL.createObjectURL : null;
const _URLRevokeObjectURL = _URL && typeof _URL.revokeObjectURL === 'function' ? _URL.revokeObjectURL : null;

function defineSafeIoProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function makeIoFailure(payload) {
  const out = {};
  if (payload && typeof payload === 'object') {
    const keys = _ObjectKeys(payload);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      if (k === 'diagnostic' || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      defineSafeIoProp(out, k, payload[k]);
    }
  }
  defineSafeIoProp(out, 'ok', false);
  const rawOwnDiag =
    payload && typeof payload === 'object' && _ObjectHasOwn(payload, 'diagnostic')
      ? payload.diagnostic
      : null;
  const ownReason = getOwn(out, 'reason');
  const diag =
    rawOwnDiag && typeof rawOwnDiag === 'object'
      ? deepFreezeDiagnostic(normalizeHostDiagnostic(rawOwnDiag, { fallbackCode: ownReason || CORE_ERROR_CODES.UNKNOWN }))
      : deepFreezeDiagnostic(normalizeHostDiagnostic({ code: ownReason }));
  defineSafeIoProp(out, 'diagnostic', diag);
  return _ObjectFreeze(shadowThenableOnResolvedValue(out));
}

function normalizeIoResult(res, fallbackReason) {
  if (!res || typeof res !== 'object') {
    return makeIoFailure({ ok: false, reason: fallbackReason });
  }
  if (_ObjectHasOwn(res, 'ok') && res.ok === false) {
    return makeIoFailure(res);
  }
  return res;
}

function makeSafeSingleItemArray(item) {
  const arr = [item];
  if (_SymbolIterator) {
    try {
      const desc = _ObjectCreate(null);
      desc.value = function safeSingleItemIterator() {
        let index = 0;
        const iter = _ObjectCreate(null);
        iter.next = function next() {
          const step = _ObjectCreate(null);
          if (index === 0) {
            index = 1;
            step.value = item;
            step.done = false;
          } else {
            step.value = undefined;
            step.done = true;
          }
          return step;
        };
        return iter;
      };
      desc.enumerable = false;
      desc.configurable = false;
      desc.writable = false;
      _ObjectDefineProperty(arr, _SymbolIterator, desc);
    } catch (err) {
      reportSafeWarn('browser-io:pinArrayIterator', err);
    }
  }
  return arr;
}

function getNativeNavigator(win) {
  if (_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win)) {
    if (_WindowNavigatorGet) {
      return _ReflectApply(_WindowNavigatorGet, win, []);
    }
    return win === _BOOT_GLOBAL ? _BOOT_NAVIGATOR : null;
  }
  if (win && typeof win === 'object') {
    return win.navigator;
  }
  if (!win && _BOOT_NAVIGATOR) {
    return _BOOT_NAVIGATOR;
  }
  return null;
}

function toLowerAsciiSafe(str) {
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const code = _StringCharCodeAt(str, i);
    out += code >= 65 && code <= 90 ? _StringFromCharCode(code + 32) : _StringSlice(str, i, i + 1);
  }
  return out;
}

function isAllowedFilenameChar(code) {
  return (
    (code >= 97 && code <= 122) || // a-z
    (code >= 65 && code <= 90) || // A-Z
    (code >= 48 && code <= 57) || // 0-9
    code === 46 || // .
    code === 95 || // _
    code === 45 // -
  );
}

function isWindowsReservedExportName(name) {
  const dotIdx = _StringIndexOf(name, '.');
  const stem = dotIdx >= 0 ? _StringSlice(name, 0, dotIdx) : name;
  return !!(stem && _ObjectHasOwn(WINDOWS_RESERVED_EXPORT_MAP, toLowerAsciiSafe(stem)));
}

/**
 * Returns whether active user gesture.
 *
 * @param {Record<string, unknown>} win
 * @returns {boolean}
 */
function hasActiveUserGesture(win) {
  if (_NavigatorUserActivationGet) {
    try {
      const nav = getNativeNavigator(win);
      if (!nav || typeof nav !== 'object' || !_NavigatorProto || !_ObjectIsPrototypeOf(_NavigatorProto, nav)) {
        return false;
      }
      const ua = _ReflectApply(_NavigatorUserActivationGet, nav, []);
      if (
        !ua ||
        typeof ua !== 'object' ||
        !_UserActivationProto ||
        !_ObjectIsPrototypeOf(_UserActivationProto, ua) ||
        !_UserActivationIsActiveGet
      ) {
        return false;
      }
      return _ReflectApply(_UserActivationIsActiveGet, ua, []) === true;
    } catch (_uaErr) {
      return false;
    }
  }
  const nav = getNativeNavigator(win);
  if (!nav || typeof nav !== 'object') return true;
  if (!('userActivation' in nav)) return true;
  try {
    const ua = nav.userActivation;
    if (!ua || typeof ua !== 'object') return false;
    return ua.isActive === true;
  } catch (_uaErr) {
    return false;
  }
}

/**
 * Sanitizes download filename.
 *
 * @param {string} rawName
 * @returns {string}
 */
function sanitizeDownloadFilename(rawName) {
  const base = typeof rawName === 'string' ? _StringTrim(rawName) : '';
  let cleaned = '';
  let lastWasSafe = true;
  for (let i = 0; i < base.length; i += 1) {
    const code = _StringCharCodeAt(base, i);
    if (isAllowedFilenameChar(code)) {
      cleaned += _StringSlice(base, i, i + 1);
      lastWasSafe = true;
    } else if (lastWasSafe || i === 0) {
      cleaned += '_';
      lastWasSafe = false;
    }
  }
  let startIdx = 0;
  while (startIdx < cleaned.length && _StringCharCodeAt(cleaned, startIdx) === 46) {
    startIdx += 1;
  }
  const stripped = startIdx > 0 ? _StringSlice(cleaned, startIdx, cleaned.length) : cleaned;
  const capped = _StringSlice(stripped || 'export.json', 0, 128);
  return capped || 'export.json';
}

/**
 * Validates safe export filename.
 *
 * @param {string} rawName
 * @returns {Record<string, unknown>}
 */
function validateSafeExportFilename(rawName) {
  const safeName = sanitizeDownloadFilename(rawName);
  if (isWindowsReservedExportName(safeName)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  const dotIdx = _StringLastIndexOf(safeName, '.');
  if (dotIdx <= 0) {
    const withDefaultExt = _StringSlice(`${safeName}.txt`, 0, 128);
    return { ok: true, filename: withDefaultExt };
  }
  const ext = toLowerAsciiSafe(_StringSlice(safeName, dotIdx, safeName.length));
  if (!_ObjectHasOwn(ALLOWED_EXPORT_EXTENSIONS_MAP, ext)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  return { ok: true, filename: safeName };
}

/**
 * Validates safe export mime.
 *
 * @param {string} rawMime
 * @returns {Record<string, unknown>}
 */
function validateSafeExportMime(rawMime) {
  const trimmed = typeof rawMime === 'string' ? _StringTrim(rawMime) : '';
  if (!trimmed) {
    return { ok: true, mimeType: 'text/plain;charset=utf-8' };
  }
  const semiIdx = _StringIndexOf(trimmed, ';');
  const rawBase = semiIdx >= 0 ? _StringSlice(trimmed, 0, semiIdx) : trimmed;
  const base = toLowerAsciiSafe(_StringTrim(rawBase));
  if (!_ObjectHasOwn(ALLOWED_EXPORT_MIME_MAP, base)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' };
  }
  return { ok: true, mimeType: `${base};charset=utf-8` };
}

/**
 * Estimates utf8 length.
 *
 * @param {string} str
 * @returns {number}
 */
function estimateUtf8Length(str) {
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = _StringCharCodeAt(str, i);
    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7ff) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = _StringCharCodeAt(str, i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * Creates and returns a configured browser io instance.
 *
 * @param {Document} doc
 * @param {Window & typeof globalThis} win
 * @param {{ hostBridge?: Record<string, unknown> | null, assertActive?: () => void }} [options]
 * @returns {Record<string, unknown>}
 */
function createBrowserIo(doc, win, options) {
  const rawHostBridge = getOwn(options, 'hostBridge');
  const hostBridge = rawHostBridge !== undefined ? rawHostBridge : null;
  const rawAssertActive = getOwn(options, 'assertActive');
  const assertActive = typeof rawAssertActive === 'function' ? rawAssertActive : () => {};
  const isNativeWin = !!(_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win));
  const isNativeDoc = !!(_DocumentProto && doc && _ObjectIsPrototypeOf(_DocumentProto, doc));

  function getDocParent() {
    if (isNativeDoc) {
      return (
        (_DocumentBodyGet && _ReflectApply(_DocumentBodyGet, doc, [])) ||
        (_DocumentElGet && _ReflectApply(_DocumentElGet, doc, []))
      );
    }
    return doc.body || doc.documentElement;
  }

  function removeElementSafe(el) {
    if (!el) return;
    try {
      const pNode = isNativeDoc && _NodeParentNodeGet ? _ReflectApply(_NodeParentNodeGet, el, []) : el.parentNode;
      if (pNode) {
        if (isNativeDoc && _NodeRemoveChild) {
          _ReflectApply(_NodeRemoveChild, pNode, [el]);
        } else if (typeof pNode.removeChild === 'function') {
          pNode.removeChild(el);
        }
      }
    } catch (rmErr) {
      reportSafeWarn('browser-io:removeElementSafe', rmErr);
    }
  }

  function writeClipboardText(text) {
    assertActive();
    if (typeof text !== 'string') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_CLIPBOARD_TEXT' }));
    }
    if (estimateUtf8Length(text) > MAX_CLIPBOARD_BYTES) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_TEXT_TOO_LARGE' }));
    }
    if (hostBridge && typeof hostBridge.writeClipboardText === 'function') {
      return invokePromiseSafe(
        () => hostBridge.writeClipboardText(text),
        (res) => normalizeIoResult(res, 'ERR_CLIPBOARD_WRITE_FAILED'),
        () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
      );
    }
    if (isNativeWin && _NavigatorClipboardGet) {
      let navClip = null;
      try {
        const nav = getNativeNavigator(win);
        if (nav && _NavigatorProto && _ObjectIsPrototypeOf(_NavigatorProto, nav)) {
          navClip = _ReflectApply(_NavigatorClipboardGet, nav, []);
        }
      } catch (_clipErr) {
        reportSafeWarn('browser-io:navigatorClipboard', _clipErr);
        navClip = null;
      }
      if (!navClip || !_ClipboardProto || !_ObjectIsPrototypeOf(_ClipboardProto, navClip) || !_ClipboardWriteText) {
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' }));
      }
      return invokePromiseSafe(
        () => _ReflectApply(_ClipboardWriteText, navClip, [text]),
        () => ({ ok: true, reason: null }),
        () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
      );
    }
    const nav = getNativeNavigator(win);
    const navClip = nav && nav.clipboard;
    if (!navClip || typeof navClip.writeText !== 'function') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' }));
    }
    return invokePromiseSafe(
      () => navClip.writeText(text),
      () => ({ ok: true, reason: null }),
      () => makeIoFailure({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
    );
  }

  function openExternal(rawUrl) {
    assertActive();
    const syntax = validateRawUrlSyntax(typeof rawUrl === 'string' ? rawUrl : '');
    if (!syntax.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    const UrlCtor = isNativeWin ? _URL : _URL || (win && win.URL) || null;
    if (typeof UrlCtor !== 'function') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    let parsed;
    try {
      parsed = new UrlCtor(syntax.url);
    } catch (_err) {
      reportSafeWarn('browser-io:parseExternalUrl', _err);
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    const useUrlPrimordials = !!(
      _URLProto &&
      _ObjectIsPrototypeOf(_URLProto, parsed) &&
      _URLProtocolGet &&
      _URLUsernameGet &&
      _URLPasswordGet &&
      _URLHrefGet &&
      _URLOriginGet &&
      _URLPathnameGet &&
      _URLSearchGet
    );
    if (isNativeWin && !useUrlPrimordials) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    let protocol = '';
    let username = '';
    let password = '';
    let href = '';
    try {
      protocol = useUrlPrimordials ? _ReflectApply(_URLProtocolGet, parsed, []) : parsed.protocol;
      username = useUrlPrimordials ? _ReflectApply(_URLUsernameGet, parsed, []) : parsed.username;
      password = useUrlPrimordials ? _ReflectApply(_URLPasswordGet, parsed, []) : parsed.password;
      const origin = useUrlPrimordials ? _ReflectApply(_URLOriginGet, parsed, []) : parsed.origin;
      const pathname = useUrlPrimordials ? _ReflectApply(_URLPathnameGet, parsed, []) : parsed.pathname;
      const search = useUrlPrimordials ? _ReflectApply(_URLSearchGet, parsed, []) : parsed.search;
      const rawHref = useUrlPrimordials ? _ReflectApply(_URLHrefGet, parsed, []) : parsed.href;
      href = origin && origin !== 'null' ? `${origin}${pathname}${search}` : rawHref;
    } catch (_urlReadErr) {
      reportSafeWarn('browser-io:readExternalUrl', _urlReadErr);
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    if (protocol !== 'https:' || username || password || !href) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' }));
    }
    if (hostBridge && typeof hostBridge.openExternal === 'function') {
      return invokePromiseSafe(
        () => hostBridge.openExternal(href),
        (res) => normalizeIoResult(res, 'ERR_OPEN_EXTERNAL_FAILED'),
        () => makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' })
      );
    }
    if (isNativeWin) {
      if (!_WindowOpen) {
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
      }
      try {
        _ReflectApply(_WindowOpen, win, [href, '_blank', 'noopener,noreferrer']);
        return makeResolvedPromise({ ok: true, reason: null });
      } catch (_e) {
        reportSafeWarn('browser-io:nativeWindowOpen', _e);
        return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
      }
    }
    if (!win || typeof win.open !== 'function') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' }));
    }
    try {
      win.open(href, '_blank', 'noopener,noreferrer');
      return makeResolvedPromise({ ok: true, reason: null });
    } catch (_e) {
      reportSafeWarn('browser-io:windowOpen', _e);
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' }));
    }
  }

  function exportText(opts) {
    const rawFilename = getOwn(opts, 'filename');
    const rawContent = getOwn(opts, 'content');
    const rawMimeType = getOwn(opts, 'mimeType');
    const filename = rawFilename !== undefined ? rawFilename : 'export.json';
    const content = rawContent !== undefined ? rawContent : '';
    const mimeType = rawMimeType !== undefined ? rawMimeType : 'application/json;charset=utf-8';
    assertActive();
    if (typeof content !== 'string') {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_INVALID_FILE_CONTENT' }));
    }
    if (estimateUtf8Length(content) > MAX_FILE_BYTES) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_TOO_LARGE' }));
    }
    if (!hasActiveUserGesture(win)) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED' }));
    }
    const BlobCtor = isNativeWin ? _Blob : (win && win.Blob) || _Blob;
    const hasNativeUrl = !!(_URL && _URLCreateObjectURL);
    const nativeUrlApi = hasNativeUrl ? _URL : null;
    const UrlApi = isNativeWin ? nativeUrlApi : (win && win.URL) || _URL;
    const canCreateDoc = isNativeDoc ? !!(_DocCreateElement && _ElemSetAttribute) : !!(doc && typeof doc.createElement === 'function');
    const canCreateUrl = !!(UrlApi && (isNativeWin ? _URLCreateObjectURL : typeof UrlApi.createObjectURL === 'function'));
    if (!canCreateDoc || typeof BlobCtor !== 'function' || !canCreateUrl) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_UNAVAILABLE' }));
    }
    const nameCheck = validateSafeExportFilename(filename);
    if (!nameCheck.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: nameCheck.reason }));
    }
    const mimeCheck = validateSafeExportMime(mimeType);
    if (!mimeCheck.ok) {
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: mimeCheck.reason }));
    }
    const safeName = nameCheck.filename;
    const safeMime = mimeCheck.mimeType;
    const blobOpts = _ObjectCreate(null);
    blobOpts.type = safeMime;
    blobOpts.endings = 'transparent';

    let objUrl = null;
    let anchor = null;
    let exportSucceeded = false;
    const revokeObjUrlNow = () => {
      if (objUrl === null) return;
      const urlToRevoke = objUrl;
      objUrl = null;
      try {
        if (isNativeWin && _URLRevokeObjectURL) {
          _ReflectApply(_URLRevokeObjectURL, UrlApi, [urlToRevoke]);
        } else if (typeof UrlApi.revokeObjectURL === 'function') {
          UrlApi.revokeObjectURL(urlToRevoke);
        }
      } catch (revErr) {
        reportSafeWarn('browser-io:revokeObjectURL', revErr);
      }
    };
    try {
      const blob = new BlobCtor(makeSafeSingleItemArray(content), blobOpts);
      objUrl = isNativeWin ? _ReflectApply(_URLCreateObjectURL, UrlApi, [blob]) : UrlApi.createObjectURL(blob);
      anchor = isNativeDoc ? _ReflectApply(_DocCreateElement, doc, ['a']) : doc.createElement('a');
      if (isNativeDoc) {
        _ReflectApply(_ElemSetAttribute, anchor, ['href', objUrl]);
        _ReflectApply(_ElemSetAttribute, anchor, ['download', safeName]);
        _ReflectApply(_ElemSetAttribute, anchor, ['data-addon-host-ignore', 'true']);
        _ReflectApply(_ElemSetAttribute, anchor, ['style', 'display:none']);
      } else {
        anchor.setAttribute('href', objUrl);
        anchor.setAttribute('download', safeName);
        anchor.setAttribute('data-addon-host-ignore', 'true');
        if (anchor.style) anchor.style.display = 'none';
      }
      const parent = getDocParent();
      if (parent) {
        if (isNativeDoc && _NodeAppendChild) {
          _ReflectApply(_NodeAppendChild, parent, [anchor]);
        } else if (typeof parent.appendChild === 'function') {
          parent.appendChild(anchor);
        }
      }
      if (isNativeDoc && _HTMLElemClick) {
        _ReflectApply(_HTMLElemClick, anchor, []);
      } else if (typeof anchor.click === 'function') {
        anchor.click();
      }
      exportSucceeded = true;
      return makeResolvedPromise({ ok: true, filename: safeName, reason: null });
    } catch (_err) {
      reportSafeWarn('browser-io:exportText', _err);
      return makeResolvedPromise(makeIoFailure({ ok: false, reason: 'ERR_FILE_EXPORT_FAILED' }));
    } finally {
      removeElementSafe(anchor);
      if (objUrl !== null) {
        if (exportSucceeded && _bootSetTimeout) {
          _bootSetTimeout(revokeObjUrlNow, 1000);
        } else {
          revokeObjUrlNow();
        }
      }
    }
  }

  function readFileAsText(file) {
    if (isNativeWin && _BlobProto && file && _ObjectIsPrototypeOf(_BlobProto, file) && _BlobText) {
      return _ReflectApply(_BlobText, file, []);
    }
    if (!isNativeWin && file && typeof file.text === 'function') {
      return file.text();
    }
    const FileReaderCtor = isNativeWin ? _FileReader : (win && win.FileReader) || _FileReader;
    if (typeof FileReaderCtor !== 'function') {
      return makeRejectedPromise(new _Error('ERR_FILE_READ_UNAVAILABLE'));
    }
    return new _Promise((resolve, reject) => {
      const reader = new FileReaderCtor();
      let done = false;
      const settle = (fn, arg) => {
        if (done) return;
        done = true;
        fn(arg);
      };
      const onLoad = () => {
        const res =
          isNativeWin && _FileReaderProto && _ObjectIsPrototypeOf(_FileReaderProto, reader) && _FileReaderResultGet
            ? _ReflectApply(_FileReaderResultGet, reader, [])
            : reader.result;
        settle(resolve, typeof res === 'string' ? res : '');
      };
      const onError = () => settle(reject, new _Error('ERR_FILE_READ_FAILED'));
      const onAbort = () => settle(reject, new _Error('ERR_FILE_READ_ABORTED'));
      if (isNativeWin && _EventTargetProto && _ObjectIsPrototypeOf(_EventTargetProto, reader) && _EventTargetAddListener && _FileReaderReadAsText) {
        _ReflectApply(_EventTargetAddListener, reader, ['load', onLoad]);
        _ReflectApply(_EventTargetAddListener, reader, ['error', onError]);
        _ReflectApply(_EventTargetAddListener, reader, ['abort', onAbort]);
        _ReflectApply(_FileReaderReadAsText, reader, [file]);
      } else {
        reader.onload = onLoad;
        reader.onerror = onError;
        reader.onabort = onAbort;
        reader.readAsText(file);
      }
    });
  }

  function attachInputListener(input, eventName, handler) {
    if (isNativeDoc && _EventTargetProto && _ObjectIsPrototypeOf(_EventTargetProto, input) && _EventTargetAddListener) {
      _ReflectApply(_EventTargetAddListener, input, [eventName, handler]);
    } else {
      input.addEventListener(eventName, handler);
    }
  }

  function readInputSelectedFile(input) {
    const fileList =
      isNativeDoc && _HTMLInputProto && _ObjectIsPrototypeOf(_HTMLInputProto, input) && _InputFilesGet
        ? _ReflectApply(_InputFilesGet, input, [])
        : input.files;
    if (!fileList) return null;
    if (isNativeWin && _FileListProto && _ObjectIsPrototypeOf(_FileListProto, fileList) && _FileListItem) {
      return _ReflectApply(_FileListItem, fileList, [0]);
    }
    return fileList[0] ? fileList[0] : null;
  }

  function importText(opts) {
    const rawAccept = getOwn(opts, 'accept');
    const rawMaxBytes = getOwn(opts, 'maxBytes');
    const rawSignal = getOwn(opts, 'signal');
    const accept = rawAccept !== undefined ? rawAccept : '.json,application/json,text/plain';
    const maxBytes = rawMaxBytes !== undefined ? rawMaxBytes : 262144;
    assertActive();
    const canCreateDoc = isNativeDoc
      ? !!(_DocCreateElement && _ElemSetAttribute && _EventTargetAddListener && _InputTypeSet && _InputAcceptSet && _InputFilesGet && _HTMLElemClick)
      : !!(doc && typeof doc.createElement === 'function');
    if (!canCreateDoc) {
      return makeResolvedPromise(makeIoFailure({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' }));
    }
    const rawLimit = _Number(maxBytes);
    const limit = _NumberIsFinite(rawLimit) && rawLimit > 0 ? _MathMin(MAX_FILE_BYTES, _MathMax(1024, rawLimit)) : 262144;
    const safeAccept = typeof accept === 'string' && _StringTrim(accept) ? _StringTrim(accept) : '.json,application/json,text/plain';

    let input = null;
    try {
      input = isNativeDoc ? _ReflectApply(_DocCreateElement, doc, ['input']) : doc.createElement('input');
      if (isNativeDoc) {
        _ReflectApply(_InputTypeSet, input, ['file']);
        _ReflectApply(_InputAcceptSet, input, [safeAccept]);
        _ReflectApply(_ElemSetAttribute, input, ['data-addon-host-ignore', 'true']);
        _ReflectApply(_ElemSetAttribute, input, ['style', 'display:none']);
      } else {
        input.type = 'file';
        input.accept = safeAccept;
        input.setAttribute('data-addon-host-ignore', 'true');
        if (input.style) input.style.display = 'none';
      }
    } catch (_setupErr) {
      reportSafeWarn('browser-io:importTextSetup', _setupErr);
      removeElementSafe(input);
      return makeResolvedPromise(makeIoFailure({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_FAILED' }));
    }

    const parent = getDocParent();

    return hardenReturnedPromise(
      new _Promise((resolve) => {
        let settled = false;
        const onAbort = () => {
          finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
        };
        const cleanupSignal = () => {
          if (rawSignal && typeof rawSignal.removeEventListener === 'function') {
            try {
              rawSignal.removeEventListener('abort', onAbort);
            } catch (sigErr) {
              reportSafeWarn('browser-io:importRemoveAbort', sigErr);
            }
          }
        };
        const finish = (out) => {
          if (settled) return;
          settled = true;
          cleanupSignal();
          removeElementSafe(input);
          resolve(out && out.ok === false ? makeIoFailure(out) : shadowThenableOnResolvedValue(out));
        };

        if (rawSignal && typeof rawSignal === 'object') {
          if (rawSignal.aborted) {
            finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
            return;
          }
          if (typeof rawSignal.addEventListener === 'function') {
            try {
              rawSignal.addEventListener('abort', onAbort, ONCE_LISTENER_OPTIONS);
            } catch (sigErr) {
              reportSafeWarn('browser-io:importAddAbort', sigErr);
              finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_FAILED' });
              return;
            }
            if (rawSignal.aborted) {
              finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
              return;
            }
          }
        }

        attachInputListener(input, 'cancel', () => {
          finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
        });

        attachInputListener(input, 'change', () => {
          const file = readInputSelectedFile(input);
          if (!file) {
            finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
            return;
          }
          const rawSize =
            isNativeWin && _BlobProto && _ObjectIsPrototypeOf(_BlobProto, file) && _BlobSizeGet
              ? _ReflectApply(_BlobSizeGet, file, [])
              : file.size;
          const fileName =
            isNativeWin && _FileProto && _ObjectIsPrototypeOf(_FileProto, file) && _FileNameGet
              ? _ReflectApply(_FileNameGet, file, [])
              : file.name;
          const coercedSize = _Number(rawSize);
          const size = _NumberIsFinite(coercedSize) ? coercedSize : 0;
          if (size > limit) {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' });
            return;
          }
          void invokePromiseSafe(
            () => readFileAsText(file),
            (text) => {
              const safeText = typeof text === 'string' ? text : '';
              if (estimateUtf8Length(safeText) > limit) {
                finish({ ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' });
                return;
              }
              finish({
                ok: true,
                cancelled: false,
                name: typeof fileName === 'string' ? fileName : '',
                size,
                text: safeText,
                reason: null,
              });
            },
            () => {
              finish({ ok: false, cancelled: false, reason: 'ERR_FILE_READ_FAILED' });
            }
          );
        });

        try {
          if (parent) {
            if (isNativeDoc && _NodeAppendChild) {
              _ReflectApply(_NodeAppendChild, parent, [input]);
            } else if (typeof parent.appendChild === 'function') {
              parent.appendChild(input);
            }
          }
          if (isNativeDoc && _HTMLElemClick) {
            _ReflectApply(_HTMLElemClick, input, []);
          } else if (typeof input.click === 'function') {
            input.click();
          } else {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' });
          }
        } catch (_clickErr) {
          reportSafeWarn('browser-io:importTextClick', _clickErr);
          finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_FAILED' });
        }
      })
    );
  }

  return _ObjectFreeze({
    writeClipboardText,
    openExternal,
    exportText,
    importText,
  });
}

module.exports = {
  sanitizeDownloadFilename,
  validateSafeExportFilename,
  validateSafeExportMime,
  hasActiveUserGesture,
  estimateUtf8Length,
  createBrowserIo,
};
