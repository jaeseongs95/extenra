'use strict';

/**
 * Sandboxed Browser IO Helper for AddonContextV3 (`clipboard`, `files`, `env.openExternal`) (v3.5.0 — SOLID #0).
 *
 * - Encapsulates `navigator.clipboard`, `Blob`/`URL.createObjectURL` downloads, and
 *   hidden `<input type="file">` reads inside the host kernel so plugins never touch
 *   `document.body` or raw browser globals directly.
 * - Primordial-safe & prototype-pollution resilient.
 */

const { makeResolvedPromise, invokePromiseSafe, _Promise, hardenReturnedPromise, shadowThenableOnResolvedValue } = require('./promise-safe');

const _String = String;
const _Number = Number;
const _NumberIsFinite = Number.isFinite;
const _MathMin = Math.min;
const _MathMax = Math.max;
const _ObjectCreate = Object.create;
const _ObjectAssign = Object.assign;
const _ObjectFreeze = Object.freeze;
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
const WINDOWS_RESERVED_EXPORT_MAP = _ObjectFreeze(
  _ObjectAssign(_ObjectCreate(null), {
    con: true,
    prn: true,
    aux: true,
    nul: true,
    com1: true,
    com2: true,
    com3: true,
    com4: true,
    com5: true,
    com6: true,
    com7: true,
    com8: true,
    com9: true,
    lpt1: true,
    lpt2: true,
    lpt3: true,
    lpt4: true,
    lpt5: true,
    lpt6: true,
    lpt7: true,
    lpt8: true,
    lpt9: true,
  })
);
const ALLOWED_EXPORT_EXTENSIONS_MAP = _ObjectFreeze(
  _ObjectAssign(_ObjectCreate(null), {
    '.json': true,
    '.txt': true,
    '.md': true,
    '.csv': true,
    '.log': true,
    '.yaml': true,
    '.yml': true,
    '.toml': true,
    '.ini': true,
    '.conf': true,
  })
);
const ALLOWED_EXPORT_MIME_MAP = _ObjectFreeze(
  _ObjectAssign(_ObjectCreate(null), {
    'application/json': true,
    'text/plain': true,
    'text/markdown': true,
    'text/csv': true,
    'application/yaml': true,
    'application/x-yaml': true,
    'text/yaml': true,
    'application/toml': true,
  })
);
const _ReflectApply = typeof Reflect === 'function' && Reflect.apply ? Reflect.apply : (fn, self, args) => fn.apply(self, args);
const _GetOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectDefineProperty = Object.defineProperty;
const _SymbolIterator = typeof Symbol === 'function' ? Symbol.iterator : null;
const _ArrayValues =
  typeof Array === 'function' && Array.prototype && typeof Array.prototype.values === 'function'
    ? Array.prototype.values
    : null;
const _WindowProto = typeof Window === 'function' ? Window.prototype : null;
const _DocumentProto = typeof Document === 'function' ? Document.prototype : null;
const _ElementProto = typeof Element === 'function' ? Element.prototype : null;
const _NodeProto = typeof Node === 'function' ? Node.prototype : null;
const _HTMLElementProto = typeof HTMLElement === 'function' ? HTMLElement.prototype : null;
const _NavigatorProto = typeof Navigator === 'function' ? Navigator.prototype : null;
const _UserActivationProto = typeof UserActivation === 'function' ? UserActivation.prototype : null;
const _WindowNavigatorGet =
  _WindowProto && _GetOwnPropDesc(_WindowProto, 'navigator') ? _GetOwnPropDesc(_WindowProto, 'navigator').get : null;
const _WindowOpen =
  _WindowProto && typeof _WindowProto.open === 'function' ? _WindowProto.open : typeof open === 'function' ? open : null;
const _DocCreateElement =
  _DocumentProto && typeof _DocumentProto.createElement === 'function' ? _DocumentProto.createElement : null;
const _DocumentBodyGet =
  _DocumentProto && _GetOwnPropDesc(_DocumentProto, 'body') ? _GetOwnPropDesc(_DocumentProto, 'body').get : null;
const _DocumentElGet =
  _DocumentProto && _GetOwnPropDesc(_DocumentProto, 'documentElement')
    ? _GetOwnPropDesc(_DocumentProto, 'documentElement').get
    : null;
const _ElemSetAttribute =
  _ElementProto && typeof _ElementProto.setAttribute === 'function' ? _ElementProto.setAttribute : null;
const _NodeAppendChild =
  _NodeProto && typeof _NodeProto.appendChild === 'function' ? _NodeProto.appendChild : null;
const _NodeRemoveChild =
  _NodeProto && typeof _NodeProto.removeChild === 'function' ? _NodeProto.removeChild : null;
const _NodeParentNodeGet =
  _NodeProto && _GetOwnPropDesc(_NodeProto, 'parentNode') ? _GetOwnPropDesc(_NodeProto, 'parentNode').get : null;
const _HTMLElemClick =
  _HTMLElementProto && typeof _HTMLElementProto.click === 'function' ? _HTMLElementProto.click : null;
const _NavigatorUserActivationGet =
  _NavigatorProto && _GetOwnPropDesc(_NavigatorProto, 'userActivation') ? _GetOwnPropDesc(_NavigatorProto, 'userActivation').get : null;
const _UserActivationIsActiveGet =
  _UserActivationProto && _GetOwnPropDesc(_UserActivationProto, 'isActive') ? _GetOwnPropDesc(_UserActivationProto, 'isActive').get : null;
const _Blob = typeof Blob === 'function' ? Blob : null;
const _URLCreateObjectURL = _URL && typeof _URL.createObjectURL === 'function' ? _URL.createObjectURL : null;
const _URLRevokeObjectURL = _URL && typeof _URL.revokeObjectURL === 'function' ? _URL.revokeObjectURL : null;
const _BOOT_NAVIGATOR = typeof navigator === 'object' ? navigator : null;

function makeSafeSingleItemArray(item) {
  const arr = [item];
  if (_SymbolIterator && _ArrayValues) {
    try {
      _ObjectDefineProperty(arr, _SymbolIterator, {
        value: _ArrayValues,
        enumerable: false,
        configurable: false,
        writable: false,
      });
    } catch (_e) {}
  }
  return arr;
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

function hasActiveUserGesture(win) {
  if (_NavigatorUserActivationGet) {
    try {
      let nav = null;
      if (_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win) && _WindowNavigatorGet) {
        nav = _ReflectApply(_WindowNavigatorGet, win, []);
      } else if (win && typeof win === 'object') {
        nav = win.navigator;
      } else if (!win && _BOOT_NAVIGATOR) {
        nav = _BOOT_NAVIGATOR;
      }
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
  const nav = win && win.navigator;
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

function createBrowserIo(doc, win, { hostBridge = null, assertActive = () => {} } = {}) {
  const isNativeWin = !!(_WindowProto && win && _ObjectIsPrototypeOf(_WindowProto, win));
  const isNativeDoc = !!(_DocumentProto && doc && _ObjectIsPrototypeOf(_DocumentProto, doc));
  function writeClipboardText(text) {
    assertActive();
    if (typeof text !== 'string') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_CLIPBOARD_TEXT' });
    }
    if (estimateUtf8Length(text) > MAX_CLIPBOARD_BYTES) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_CLIPBOARD_TEXT_TOO_LARGE' });
    }
    if (hostBridge && typeof hostBridge.writeClipboardText === 'function') {
      return invokePromiseSafe(
        () => hostBridge.writeClipboardText(text),
        undefined,
        () => ({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
      );
    }
    const navClip = win && win.navigator && win.navigator.clipboard;
    if (!navClip || typeof navClip.writeText !== 'function') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' });
    }
    return invokePromiseSafe(
      () => navClip.writeText(text),
      () => ({ ok: true, reason: null }),
      () => ({ ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' })
    );
  }

  function openExternal(rawUrl) {
    assertActive();
    const UrlCtor = _URL || (win && win.URL) || null;
    if (!UrlCtor) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' });
    }
    let parsed;
    try {
      parsed = new UrlCtor(typeof rawUrl === 'string' ? _StringTrim(rawUrl) : '');
    } catch (_err) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' });
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' });
    }
    if (hostBridge && typeof hostBridge.openExternal === 'function') {
      return invokePromiseSafe(
        () => hostBridge.openExternal(parsed.href),
        undefined,
        () => ({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' })
      );
    }
    if (isNativeWin && _WindowOpen) {
      try {
        _ReflectApply(_WindowOpen, win, [parsed.href, '_blank', 'noopener,noreferrer']);
        return makeResolvedPromise({ ok: true, reason: null });
      } catch (_e) {
        return makeResolvedPromise({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' });
      }
    }
    if (!win || typeof win.open !== 'function') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' });
    }
    try {
      win.open(parsed.href, '_blank', 'noopener,noreferrer');
      return makeResolvedPromise({ ok: true, reason: null });
    } catch (_e) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' });
    }
  }

  function exportText({ filename = 'export.json', content = '', mimeType = 'application/json;charset=utf-8' } = {}) {
    assertActive();
    if (typeof content !== 'string') {
      return makeResolvedPromise({ ok: false, reason: 'ERR_INVALID_FILE_CONTENT' });
    }
    if (estimateUtf8Length(content) > MAX_FILE_BYTES) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_FILE_TOO_LARGE' });
    }
    if (!hasActiveUserGesture(win)) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED' });
    }
    const BlobCtor = isNativeWin ? _Blob : (win && win.Blob) || _Blob;
    const hasNativeUrl = !!(_URL && _URLCreateObjectURL);
    const UrlApi = isNativeWin ? (hasNativeUrl ? _URL : null) : (win && win.URL) || _URL;
    const canCreateDoc = isNativeDoc ? !!(_DocCreateElement && _ElemSetAttribute) : !!(doc && typeof doc.createElement === 'function');
    const canCreateUrl = !!(UrlApi && (isNativeWin ? _URLCreateObjectURL : typeof UrlApi.createObjectURL === 'function'));
    if (!canCreateDoc || !BlobCtor || !canCreateUrl) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_FILE_EXPORT_UNAVAILABLE' });
    }
    const nameCheck = validateSafeExportFilename(filename);
    if (!nameCheck.ok) {
      return makeResolvedPromise({ ok: false, reason: nameCheck.reason });
    }
    const mimeCheck = validateSafeExportMime(mimeType);
    if (!mimeCheck.ok) {
      return makeResolvedPromise({ ok: false, reason: mimeCheck.reason });
    }
    const safeName = nameCheck.filename;
    const safeMime = mimeCheck.mimeType;
    const blobOpts = _ObjectAssign(_ObjectCreate(null), { type: safeMime, endings: 'transparent' });
    const blob = new BlobCtor(makeSafeSingleItemArray(content), blobOpts);
    const objUrl = isNativeWin ? _ReflectApply(_URLCreateObjectURL, UrlApi, [blob]) : UrlApi.createObjectURL(blob);
    const anchor = isNativeDoc ? _ReflectApply(_DocCreateElement, doc, ['a']) : doc.createElement('a');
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
    const parent = isNativeDoc
      ? (_DocumentBodyGet && _ReflectApply(_DocumentBodyGet, doc, [])) ||
        (_DocumentElGet && _ReflectApply(_DocumentElGet, doc, []))
      : doc.body || doc.documentElement;
    try {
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
      return makeResolvedPromise({ ok: true, filename: safeName, reason: null });
    } catch (_err) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_FILE_EXPORT_FAILED' });
    } finally {
      try {
        const pNode = isNativeDoc && _NodeParentNodeGet ? _ReflectApply(_NodeParentNodeGet, anchor, []) : anchor.parentNode;
        if (pNode) {
          if (isNativeDoc && _NodeRemoveChild) {
            _ReflectApply(_NodeRemoveChild, pNode, [anchor]);
          } else if (typeof pNode.removeChild === 'function') {
            pNode.removeChild(anchor);
          }
        }
      } catch (_rmErr) {}
      try {
        if (isNativeWin && _URLRevokeObjectURL) {
          _ReflectApply(_URLRevokeObjectURL, UrlApi, [objUrl]);
        } else if (typeof UrlApi.revokeObjectURL === 'function') {
          UrlApi.revokeObjectURL(objUrl);
        }
      } catch (_revErr) {}
    }
  }

  function readFileAsText(file) {
    if (file && typeof file.text === 'function') {
      return file.text();
    }
    const FileReaderCtor = (win && win.FileReader) || (typeof FileReader === 'function' ? FileReader : null);
    if (!FileReaderCtor) {
      return _Promise.reject(new Error('ERR_FILE_READ_UNAVAILABLE'));
    }
    return new _Promise((resolve, reject) => {
      const reader = new FileReaderCtor();
      reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
      reader.onerror = () => reject(new Error('ERR_FILE_READ_FAILED'));
      reader.readAsText(file);
    });
  }

  function importText({ accept = '.json,application/json,text/plain', maxBytes = 262144 } = {}) {
    assertActive();
    if (!doc || typeof doc.createElement !== 'function') {
      return makeResolvedPromise({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' });
    }
    const rawLimit = _Number(maxBytes);
    const limit = _NumberIsFinite(rawLimit) && rawLimit > 0 ? _MathMin(MAX_FILE_BYTES, _MathMax(1024, rawLimit)) : 262144;
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = typeof accept === 'string' && accept.trim() ? accept.trim() : '.json,application/json,text/plain';
    input.setAttribute('data-addon-host-ignore', 'true');
    if (input.style) input.style.display = 'none';
    const parent = doc.body || doc.documentElement;

    return hardenReturnedPromise(
      new _Promise((resolve) => {
        let settled = false;
        const finish = (out) => {
          if (settled) return;
          settled = true;
          try {
            if (input.parentNode && typeof input.parentNode.removeChild === 'function') {
              input.parentNode.removeChild(input);
            }
          } catch (_rmErr) {}
          resolve(shadowThenableOnResolvedValue(out));
        };

        input.addEventListener('cancel', () => {
          finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
        });

        input.addEventListener('change', () => {
          const file = input.files && input.files[0] ? input.files[0] : null;
          if (!file) {
            finish({ ok: false, cancelled: true, reason: 'ERR_FILE_IMPORT_CANCELLED' });
            return;
          }
          const size = _NumberIsFinite(_Number(file.size)) ? _Number(file.size) : 0;
          if (size > limit) {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' });
            return;
          }
          invokePromiseSafe(
            () => readFileAsText(file),
            (text) => {
              const safeText = typeof text === 'string' ? text : '';
              if (estimateUtf8Length(safeText) > limit) {
                return { ok: false, cancelled: false, reason: 'ERR_FILE_TOO_LARGE' };
              }
              return {
                ok: true,
                cancelled: false,
                name: typeof file.name === 'string' ? file.name : '',
                size,
                text: safeText,
                reason: null,
              };
            },
            () => ({ ok: false, cancelled: false, reason: 'ERR_FILE_READ_FAILED' })
          ).then(finish);
        });

        try {
          if (parent && typeof parent.appendChild === 'function') {
            parent.appendChild(input);
          }
          if (typeof input.click === 'function') {
            input.click();
          } else {
            finish({ ok: false, cancelled: false, reason: 'ERR_FILE_IMPORT_UNAVAILABLE' });
          }
        } catch (_clickErr) {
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
