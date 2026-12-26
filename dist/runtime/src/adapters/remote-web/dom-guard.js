'use strict';

/**
 * Vendor-neutral Zero-HTML-Sink DOM Helper Guard (Browser + Node CJS).
 *
 * - Constructs DOM trees exclusively via `createElement`, `textContent`,
 *   and validated `setAttribute` calls.
 * - Blocks dangerous element tags (`script`, `iframe`, `object`, `embed`, `base`, `link`),
 *   inline event attributes (`on*`), and executable URL attributes (`javascript:`, `data:`).
 */

const { SecurityPolicyError } = require('./origin-guard');
const { SHADOW_MODES } = require('../../core/domain-enums');

const _String = String;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectGetOwnPropertyDescriptor = Object.getOwnPropertyDescriptor;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectIsPrototypeOf = Function.prototype.call.bind(Object.prototype.isPrototypeOf);
const _ArrayIsArray = Array.isArray;
const _ReflectApply = Reflect.apply;
const _ElementProto = typeof Element !== 'undefined' && Element && Element.prototype ? Element.prototype : null;
const _ElementAttachShadow =
  _ElementProto && typeof _ElementProto.attachShadow === 'function' ? _ElementProto.attachShadow : null;
const _ElementShadowRootDesc = _ElementProto ? _ObjectGetOwnPropertyDescriptor(_ElementProto, 'shadowRoot') : null;
const _ElementShadowRootGet =
  _ElementShadowRootDesc && typeof _ElementShadowRootDesc.get === 'function' ? _ElementShadowRootDesc.get : null;
const _ShadowRootProto =
  typeof ShadowRoot !== 'undefined' && ShadowRoot && ShadowRoot.prototype ? ShadowRoot.prototype : null;
const _ShadowRootModeDesc = _ShadowRootProto ? _ObjectGetOwnPropertyDescriptor(_ShadowRootProto, 'mode') : null;
const _ShadowRootModeGet =
  _ShadowRootModeDesc && typeof _ShadowRootModeDesc.get === 'function' ? _ShadowRootModeDesc.get : null;
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _WeakSet = WeakSet;
const _WeakSetAdd = Function.prototype.call.bind(WeakSet.prototype.add);
const _WeakSetHas = Function.prototype.call.bind(WeakSet.prototype.has);
const _Map = Map;
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _MapDelete = Function.prototype.call.bind(Map.prototype.delete);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringSplit = Function.prototype.call.bind(String.prototype.split);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringFromCharCode = String.fromCharCode;

const FORBIDDEN_TAG_LIST = _ObjectFreeze(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'base', 'link', 'meta', 'style']);
const FORBIDDEN_TAG_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    for (let i = 0; i < FORBIDDEN_TAG_LIST.length; i += 1) m[FORBIDDEN_TAG_LIST[i]] = true;
    return m;
  })()
);
const URL_ATTR_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    const attrs = ['href', 'src', 'xlink:href', 'formaction', 'action', 'poster', 'srcset', 'ping', 'background', 'data'];
    for (let i = 0; i < attrs.length; i += 1) m[attrs[i]] = true;
    return m;
  })()
);
const PROTECTED_HOST_ATTR_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    const attrs = ['id', 'translate', 'data-addon-host-ignore', 'data-addon-host-no-translate'];
    for (let i = 0; i < attrs.length; i += 1) m[attrs[i]] = true;
    return m;
  })()
);
const FORBIDDEN_URL_SCHEME_RE = /^(?:javascript|vbscript|data):/i;
const SAFE_EXTRA_ATTR_NAME_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_TAG_NAME_RE = /^[a-z][a-z0-9-]*$/;
const closedShadowRootsByHost = new _WeakMap();
const openShadowRootsByHost = new _WeakMap();
const trustedShadowRoots = new _WeakSet();
const collidedHostsByDoc = new _WeakMap();

/**
 * Returns the host-owned closed ShadowRoot previously created by `createShadowContainer`, or `null`
 * if `hostEl` is untrusted or was not created in `closed` mode by this module.
 *
 * @param {Element | null | undefined} hostEl
 * @returns {ShadowRoot | null}
 */
function getTrustedClosedShadowRoot(hostEl) {
  if (!hostEl || typeof hostEl !== 'object') return null;
  return _WeakMapGet(closedShadowRootsByHost, hostEl) || null;
}

/**
 * Returns whether `hostEl` was created by this module's `createShadowContainer`.
 *
 * @param {Element | null | undefined} hostEl
 * @returns {boolean}
 */
function isTrustedShadowHost(hostEl) {
  if (!hostEl || typeof hostEl !== 'object') return false;
  return !!(_WeakMapGet(closedShadowRootsByHost, hostEl) || _WeakMapGet(openShadowRootsByHost, hostEl));
}

function isUrlWhitespaceOrControlCode(code) {
  return (
    code <= 0x20 ||
    code === 0x7f ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

/**
 * Returns whether a URL string starts with a dangerous executable scheme (`javascript:`, `vbscript:`, `data:`),
 * ignoring leading/embedded ASCII control and Unicode whitespace characters without invoking `String.prototype.replace`.
 *
 * @param {unknown} value
 * @returns {boolean}
 */
function hasForbiddenUrlScheme(value) {
  const raw = _String(value || '');
  let normalized = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = _StringCharCodeAt(raw, i);
    if (isUrlWhitespaceOrControlCode(code)) continue;
    normalized += _StringFromCharCode(code);
    if (normalized.length >= 16) break;
  }
  return _RegExpExec(FORBIDDEN_URL_SCHEME_RE, normalized) !== null;
}

function isTokenSeparatorExcludingAsciiCtrl(code) {
  return (
    code === 0x20 ||
    code === 0x00a0 ||
    code === 0x1680 ||
    (code >= 0x2000 && code <= 0x200a) ||
    code === 0x2028 ||
    code === 0x2029 ||
    code === 0x202f ||
    code === 0x205f ||
    code === 0x3000 ||
    code === 0xfeff
  );
}

function splitTokensByPredicate(raw, isSep) {
  const tokens = [];
  let count = 0;
  let start = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const code = _StringCharCodeAt(raw, i);
    if (isSep(code)) {
      if (start !== -1) {
        _ObjectDefineProperty(tokens, count, {
          value: _StringSlice(raw, start, i),
          writable: true,
          enumerable: true,
          configurable: true,
        });
        count += 1;
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }
  if (start !== -1) {
    _ObjectDefineProperty(tokens, count, {
      value: _StringSlice(raw, start),
      writable: true,
      enumerable: true,
      configurable: true,
    });
    count += 1;
  }
  return tokens;
}

function splitByUrlWhitespaceAndControls(raw) {
  return splitTokensByPredicate(raw, isUrlWhitespaceOrControlCode);
}

function hasForbiddenToken(raw) {
  if (hasForbiddenUrlScheme(raw)) return true;
  const ctrlSplitTokens = splitByUrlWhitespaceAndControls(raw);
  for (let i = 0; i < ctrlSplitTokens.length; i += 1) {
    if (hasForbiddenUrlScheme(ctrlSplitTokens[i])) return true;
  }
  const spaceSplitTokens = splitTokensByPredicate(raw, isTokenSeparatorExcludingAsciiCtrl);
  for (let i = 0; i < spaceSplitTokens.length; i += 1) {
    if (hasForbiddenUrlScheme(spaceSplitTokens[i])) return true;
  }
  return false;
}

function hasForbiddenUrlInSrcset(value) {
  const raw = _String(value || '');
  if (hasForbiddenToken(raw)) return true;
  const candidates = _StringSplit(raw, ',');
  for (let i = 0; i < candidates.length; i += 1) {
    if (hasForbiddenToken(candidates[i])) return true;
  }
  return false;
}

function hasForbiddenUrlInPing(value) {
  return hasForbiddenToken(_String(value || ''));
}

function isForbiddenUrlAttrValue(lowerKey, strVal) {
  if (lowerKey === 'srcset') return hasForbiddenUrlInSrcset(strVal);
  if (lowerKey === 'ping') return hasForbiddenUrlInPing(strVal);
  if (_ObjectHasOwn(URL_ATTR_MAP, lowerKey)) return hasForbiddenUrlScheme(strVal);
  return false;
}

/**
 * Checks whether an extra attribute name is syntactically safe and not an inline `on*` event handler.
 *
 * @param {unknown} attr
 * @returns {boolean}
 */
function isSafeExtraAttrName(attr) {
  if (typeof attr !== 'string') return false;
  const trimmed = _StringTrim(attr);
  if (!trimmed || _RegExpExec(SAFE_EXTRA_ATTR_NAME_RE, trimmed) === null) return false;
  return !_StringStartsWith(_StringToLowerCase(trimmed), 'on');
}

/**
 * Safely creates a DOM element via `createElement` + validated `setAttribute` + `textContent`,
 * rejecting forbidden tags, `on*` event attributes, and dangerous URL attribute schemes.
 *
 * @param {Document} doc
 * @param {string} tagName
 * @param {Record<string, unknown> | null} [attrs=null]
 * @param {string | null} [text=null]
 * @returns {HTMLElement}
 */
function createElementSafe(doc, tagName, attrs = null, text = null) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new SecurityPolicyError('ERR_INVALID_DOCUMENT', 'Document with createElement is required');
  }
  const tag = _StringToLowerCase(_StringTrim(_String(tagName || '')));
  if (!tag || _RegExpExec(SAFE_TAG_NAME_RE, tag) === null || _ObjectHasOwn(FORBIDDEN_TAG_MAP, tag)) {
    throw new SecurityPolicyError('ERR_FORBIDDEN_DOM_TAG', `Forbidden or invalid tag: ${_String(tagName || '')}`);
  }
  const el = doc.createElement(tag);
  if (attrs && typeof attrs === 'object') {
    const keys = _ObjectKeys(attrs);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const v = attrs[k];
      if (v === undefined || v === null) continue;
      const lowerKey = _StringToLowerCase(k);
      if (_StringStartsWith(lowerKey, 'on')) {
        throw new SecurityPolicyError('ERR_FORBIDDEN_INLINE_HANDLER_ATTR', `Forbidden event attribute: ${k}`);
      }
      const strVal = _String(v);
      if (isForbiddenUrlAttrValue(lowerKey, strVal)) {
        throw new SecurityPolicyError('ERR_FORBIDDEN_URL_ATTR_SCHEME', `Forbidden URL scheme in attribute ${k}`);
      }
      el.setAttribute(k, strVal);
    }
  }
  if (text !== undefined && text !== null) {
    el.textContent = _String(text);
  }
  return el;
}

/**
 * Removes all child nodes from a DOM element without touching `innerHTML`.
 *
 * @param {Element | null | undefined} el
 * @returns {void}
 */
function clearChildrenSafe(el) {
  if (!el) return;
  if (_ShadowRootProto && _ObjectIsPrototypeOf(_ShadowRootProto, el) && !_WeakSetHas(trustedShadowRoots, el)) {
    throw new SecurityPolicyError('ERR_UNTRUSTED_SHADOW_ROOT', 'Refusing to clear untrusted ShadowRoot');
  }
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Safely assigns plain text content to a DOM element via `textContent`.
 *
 * @param {Element | null | undefined} el
 * @param {unknown} text
 * @returns {void}
 */
function setTextSafe(el, text) {
  if (!el) return;
  el.textContent = text === undefined || text === null ? '' : _String(text);
}

/**
 * Creates a `<style>` element populated strictly via `textContent`.
 *
 * @param {Document} doc
 * @param {string} cssText
 * @returns {HTMLStyleElement}
 */
function createStyleElementSafe(doc, cssText) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new SecurityPolicyError('ERR_INVALID_DOCUMENT', 'Document with createElement is required');
  }
  const styleEl = doc.createElement('style');
  styleEl.textContent = _String(cssText || '');
  return styleEl;
}

function readOwnOpt(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function detachOrphanHostEl(hostEl) {
  if (hostEl && hostEl.parentNode && typeof hostEl.parentNode.removeChild === 'function') {
    hostEl.parentNode.removeChild(hostEl);
  }
}

/**
 * Mounts or reuses an isolated Shadow DOM host container with optional stylesheet and anti-translation attributes.
 *
 * @param {Document} doc
 * @param {string} hostId
 * @param {{ mode?: 'open' | 'closed', noTranslateAttrs?: string[], cssText?: string, parent?: Element | null } | null} [rawOptions=null]
 * @returns {{ hostEl: HTMLElement, shadowRoot: ShadowRoot | HTMLElement, reused: boolean }}
 */
function createShadowContainer(doc, hostId, rawOptions = null) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new SecurityPolicyError('ERR_INVALID_DOCUMENT', 'Document with createElement is required');
  }
  const mode = readOwnOpt(rawOptions, 'mode', SHADOW_MODES.OPEN);
  const rawNoTranslate = readOwnOpt(rawOptions, 'noTranslateAttrs', []);
  const noTranslateAttrs = _ArrayIsArray(rawNoTranslate) ? rawNoTranslate : [];
  const rawCssText = readOwnOpt(rawOptions, 'cssText', '');
  const cssText = rawCssText === null ? '' : _String(rawCssText);
  const parent = readOwnOpt(rawOptions, 'parent', null);

  const containerParent = parent || doc.body || doc.documentElement;
  if (!containerParent || typeof containerParent.appendChild !== 'function') {
    throw new SecurityPolicyError('ERR_NO_DOM_MOUNT_PARENT', 'No valid DOM mount parent available');
  }

  const effectiveMode = mode === SHADOW_MODES.CLOSED ? SHADOW_MODES.CLOSED : SHADOW_MODES.OPEN;
  let hostEl = typeof doc.getElementById === 'function' ? doc.getElementById(hostId) : null;
  let collidedUntrustedId = false;
  if (hostEl) {
    if (effectiveMode === SHADOW_MODES.CLOSED) {
      const trustedClosedRoot = _WeakMapGet(closedShadowRootsByHost, hostEl) || null;
      if (trustedClosedRoot) {
        return { hostEl, shadowRoot: trustedClosedRoot, reused: true };
      }
      collidedUntrustedId = true;
    } else {
      const existingRoot =
        _WeakMapGet(openShadowRootsByHost, hostEl) ||
        _WeakMapGet(closedShadowRootsByHost, hostEl) ||
        null;
      if (existingRoot) {
        return { hostEl, shadowRoot: existingRoot, reused: true };
      }
      collidedUntrustedId = true;
    }
  }

  const collidedKey = `${effectiveMode}\0${_String(hostId)}`;
  if (collidedUntrustedId) {
    const docCollidedMap = _WeakMapGet(collidedHostsByDoc, doc);
    const cachedCollided = docCollidedMap ? _MapGet(docCollidedMap, collidedKey) : null;
    if (cachedCollided && cachedCollided.hostEl && cachedCollided.hostEl.isConnected !== false && cachedCollided.hostEl.parentNode) {
      return { hostEl: cachedCollided.hostEl, shadowRoot: cachedCollided.shadowRoot, reused: true };
    }
    if (docCollidedMap && cachedCollided) {
      _MapDelete(docCollidedMap, collidedKey);
    }
  }

  hostEl = createElementSafe(doc, 'div', {
    id: collidedUntrustedId ? undefined : hostId,
    translate: 'no',
    'data-addon-host-ignore': 'true',
    'data-addon-host-no-translate': 'true',
  });
  for (let i = 0; i < noTranslateAttrs.length; i += 1) {
    if (!_ObjectHasOwn(noTranslateAttrs, i)) continue;
    const attr = _StringTrim(_String(noTranslateAttrs[i] || ''));
    const lowerAttr = _StringToLowerCase(attr);
    if (
      isSafeExtraAttrName(attr) &&
      !_ObjectHasOwn(PROTECTED_HOST_ATTR_MAP, lowerAttr) &&
      !_StringStartsWith(lowerAttr, 'data-addon-host-')
    ) {
      hostEl.setAttribute(attr, 'true');
    }
  }

  containerParent.appendChild(hostEl);

  const isRealElement = !!(_ElementProto && _ObjectIsPrototypeOf(_ElementProto, hostEl));
  if (effectiveMode === SHADOW_MODES.CLOSED && _ElementProto && !isRealElement) {
    detachOrphanHostEl(hostEl);
    throw new SecurityPolicyError(
      'ERR_CLOSED_SHADOW_REQUIRED',
      'Closed ShadowRoot requires a real Element instance'
    );
  }
  const attachShadowFn =
    isRealElement && _ElementAttachShadow
      ? _ElementAttachShadow
      : !(effectiveMode === SHADOW_MODES.CLOSED && _ElementProto && _ElementAttachShadow) &&
          typeof hostEl.attachShadow === 'function'
        ? hostEl.attachShadow
        : null;

  let shadowRoot = null;
  if (attachShadowFn) {
    const shadowInit = _ObjectCreate(null);
    shadowInit.mode = effectiveMode;
    try {
      shadowRoot = _ReflectApply(attachShadowFn, hostEl, [shadowInit]);
    } catch (err) {
      if (effectiveMode === SHADOW_MODES.CLOSED) {
        detachOrphanHostEl(hostEl);
        throw new SecurityPolicyError(
          'ERR_CLOSED_SHADOW_REQUIRED',
          `Closed ShadowRoot creation failed: ${err && err.message ? err.message : _String(err)}`
        );
      }
      throw err;
    }
    if (shadowRoot) {
      if (effectiveMode === SHADOW_MODES.CLOSED) {
        let rootMode;
        try {
          rootMode = _ShadowRootModeGet
            ? _ReflectApply(_ShadowRootModeGet, shadowRoot, [])
            : shadowRoot.mode;
        } catch (modeErr) {
          detachOrphanHostEl(hostEl);
          throw new SecurityPolicyError(
            'ERR_CLOSED_SHADOW_REQUIRED',
            `Closed ShadowRoot mode verification failed: ${modeErr && modeErr.message ? modeErr.message : _String(modeErr)}`
          );
        }
        let nativeExposedShadowRoot = null;
        if (isRealElement && _ElementShadowRootGet) {
          try {
            nativeExposedShadowRoot = _ReflectApply(_ElementShadowRootGet, hostEl, []);
          } catch (shadowErr) {
            detachOrphanHostEl(hostEl);
            throw new SecurityPolicyError(
              'ERR_CLOSED_SHADOW_REQUIRED',
              `Closed ShadowRoot isolation verification failed: ${shadowErr && shadowErr.message ? shadowErr.message : _String(shadowErr)}`
            );
          }
        }
        if (
          shadowRoot === hostEl ||
          rootMode !== SHADOW_MODES.CLOSED ||
          nativeExposedShadowRoot != null ||
          (isRealElement && hostEl.shadowRoot != null)
        ) {
          detachOrphanHostEl(hostEl);
          throw new SecurityPolicyError(
            'ERR_CLOSED_SHADOW_REQUIRED',
            'Closed ShadowRoot isolation invariant violated'
          );
        }
        _WeakMapSet(closedShadowRootsByHost, hostEl, shadowRoot);
        _WeakSetAdd(trustedShadowRoots, shadowRoot);
      } else {
        _WeakMapSet(openShadowRootsByHost, hostEl, shadowRoot);
        _WeakSetAdd(trustedShadowRoots, shadowRoot);
      }
      if (cssText) {
        shadowRoot.appendChild(createStyleElementSafe(doc, cssText));
      }
    } else if (effectiveMode === SHADOW_MODES.CLOSED) {
      detachOrphanHostEl(hostEl);
      throw new SecurityPolicyError('ERR_CLOSED_SHADOW_REQUIRED', 'Closed ShadowRoot creation returned null');
    } else if (cssText) {
      hostEl.appendChild(createStyleElementSafe(doc, cssText));
    }
  } else if (effectiveMode === SHADOW_MODES.CLOSED) {
    detachOrphanHostEl(hostEl);
    throw new SecurityPolicyError(
      'ERR_CLOSED_SHADOW_REQUIRED',
      'Element.prototype.attachShadow is unavailable for closed shadow container'
    );
  } else if (cssText) {
    hostEl.appendChild(createStyleElementSafe(doc, cssText));
  }

  const finalShadowRoot = shadowRoot || hostEl;
  if (collidedUntrustedId) {
    let docCollidedMap = _WeakMapGet(collidedHostsByDoc, doc);
    if (!docCollidedMap) {
      docCollidedMap = new _Map();
      _WeakMapSet(collidedHostsByDoc, doc, docCollidedMap);
    }
    _MapSet(docCollidedMap, collidedKey, { hostEl, shadowRoot: finalShadowRoot });
  }

  return { hostEl, shadowRoot: finalShadowRoot, reused: false };
}

const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _ObjectDefineProperty = Object.defineProperty;

const domGuardExports = {
  hasForbiddenUrlScheme,
  isSafeExtraAttrName,
  createElementSafe,
  clearChildrenSafe,
  setTextSafe,
  createStyleElementSafe,
  createShadowContainer,
  getTrustedClosedShadowRoot,
  isTrustedShadowHost,
};

_ObjectDefineProperty(domGuardExports, 'FORBIDDEN_TAGS', {
  enumerable: true,
  get() {
    const s = new _Set();
    for (let i = 0; i < FORBIDDEN_TAG_LIST.length; i += 1) _SetAdd(s, FORBIDDEN_TAG_LIST[i]);
    return s;
  },
});

module.exports = _ObjectFreeze(domGuardExports);
