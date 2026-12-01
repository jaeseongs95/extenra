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
const _ObjectFreeze = Object.freeze;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringReplace = Function.prototype.call.bind(String.prototype.replace);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _URL = typeof URL === 'function' ? URL : null;

const MAX_CLIPBOARD_BYTES = 262144;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const SAFE_FILENAME_CHARS_RE = /[^a-zA-Z0-9._-]+/g;
const WINDOWS_RESERVED_EXPORT_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const ALLOWED_EXPORT_EXTENSIONS = new Set(['.json', '.txt', '.md', '.csv', '.log', '.yaml', '.yml', '.toml', '.ini', '.conf']);
const ALLOWED_EXPORT_MIME_BASES = new Set([
  'application/json',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/yaml',
  'application/x-yaml',
  'text/yaml',
  'application/toml',
]);
const _ReflectApply = typeof Reflect === 'function' && Reflect.apply ? Reflect.apply : (fn, self, args) => fn.apply(self, args);
const _GetOwnPropDesc = Object.getOwnPropertyDescriptor;
const _NavigatorProto = typeof Navigator === 'function' ? Navigator.prototype : null;
const _UserActivationProto = typeof UserActivation === 'function' ? UserActivation.prototype : null;
const _NavigatorUserActivationGet =
  _NavigatorProto && _GetOwnPropDesc(_NavigatorProto, 'userActivation') ? _GetOwnPropDesc(_NavigatorProto, 'userActivation').get : null;
const _UserActivationIsActiveGet =
  _UserActivationProto && _GetOwnPropDesc(_UserActivationProto, 'isActive') ? _GetOwnPropDesc(_UserActivationProto, 'isActive').get : null;

function hasActiveUserGesture(win) {
  const nav = win && win.navigator;
  if (!nav || typeof nav !== 'object') return true;
  if (!('userActivation' in nav)) return true;
  try {
    const ua =
      _NavigatorUserActivationGet && typeof Navigator === 'function' && nav instanceof Navigator
        ? _ReflectApply(_NavigatorUserActivationGet, nav, [])
        : nav.userActivation;
    if (!ua || typeof ua !== 'object') return false;
    if (_UserActivationIsActiveGet && typeof UserActivation === 'function' && ua instanceof UserActivation) {
      return _ReflectApply(_UserActivationIsActiveGet, ua, []) === true;
    }
    return ua.isActive === true;
  } catch (_uaErr) {
    return false;
  }
}

function sanitizeDownloadFilename(rawName) {
  const base = typeof rawName === 'string' ? _StringTrim(rawName) : '';
  const cleaned = _StringReplace(base, SAFE_FILENAME_CHARS_RE, '_').replace(/^\.+/, '');
  const capped = _StringSlice(cleaned || 'export.json', 0, 128);
  return capped || 'export.json';
}

function validateSafeExportFilename(rawName) {
  const safeName = sanitizeDownloadFilename(rawName);
  if (WINDOWS_RESERVED_EXPORT_RE.test(safeName)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  const dotIdx = safeName.lastIndexOf('.');
  if (dotIdx <= 0) {
    const withDefaultExt = _StringSlice(`${safeName}.txt`, 0, 128);
    return { ok: true, filename: withDefaultExt };
  }
  const ext = safeName.slice(dotIdx).toLowerCase();
  if (!ALLOWED_EXPORT_EXTENSIONS.has(ext)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' };
  }
  return { ok: true, filename: safeName };
}

function validateSafeExportMime(rawMime) {
  const trimmed = typeof rawMime === 'string' ? _StringTrim(rawMime) : '';
  if (!trimmed) {
    return { ok: true, mimeType: 'text/plain;charset=utf-8' };
  }
  const semiIdx = trimmed.indexOf(';');
  const base = (semiIdx >= 0 ? trimmed.slice(0, semiIdx) : trimmed).trim().toLowerCase();
  if (!ALLOWED_EXPORT_MIME_BASES.has(base)) {
    return { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' };
  }
  return { ok: true, mimeType: `${base};charset=utf-8` };
}

function estimateUtf8Length(str) {
  try {
    if (typeof TextEncoder === 'function') {
      return new TextEncoder().encode(str).length;
    }
  } catch (_e) {}
  return str.length * 2;
}

function createBrowserIo(doc, win, { hostBridge = null, assertActive = () => {} } = {}) {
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
    const BlobCtor = (win && win.Blob) || (typeof Blob === 'function' ? Blob : null);
    const UrlApi = (win && win.URL) || (typeof URL === 'function' ? URL : null);
    if (!doc || typeof doc.createElement !== 'function' || !BlobCtor || !UrlApi || typeof UrlApi.createObjectURL !== 'function') {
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
    const blob = new BlobCtor([content], { type: safeMime });
    const objUrl = UrlApi.createObjectURL(blob);
    const anchor = doc.createElement('a');
    anchor.setAttribute('href', objUrl);
    anchor.setAttribute('download', safeName);
    anchor.setAttribute('data-addon-host-ignore', 'true');
    if (anchor.style) anchor.style.display = 'none';
    const parent = doc.body || doc.documentElement;
    try {
      if (parent && typeof parent.appendChild === 'function') {
        parent.appendChild(anchor);
      }
      if (typeof anchor.click === 'function') {
        anchor.click();
      }
      return makeResolvedPromise({ ok: true, filename: safeName, reason: null });
    } catch (_err) {
      return makeResolvedPromise({ ok: false, reason: 'ERR_FILE_EXPORT_FAILED' });
    } finally {
      try {
        if (anchor.parentNode && typeof anchor.parentNode.removeChild === 'function') {
          anchor.parentNode.removeChild(anchor);
        }
      } catch (_rmErr) {}
      try {
        if (typeof UrlApi.revokeObjectURL === 'function') {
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
  createBrowserIo,
};
