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

const _String = String;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringFromCharCode = String.fromCharCode;

const FORBIDDEN_TAGS = new Set(['script', 'iframe', 'object', 'embed', 'base', 'link', 'meta', 'style']);
const FORBIDDEN_TAG_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    for (const t of ['script', 'iframe', 'object', 'embed', 'base', 'link', 'meta', 'style']) m[t] = true;
    return m;
  })()
);
const URL_ATTR_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    for (const a of ['href', 'src', 'xlink:href', 'formaction', 'action']) m[a] = true;
    return m;
  })()
);
const FORBIDDEN_URL_SCHEME_RE = /^(?:javascript|vbscript|data):/i;
const SAFE_EXTRA_ATTR_NAME_RE = /^[a-z][a-z0-9-]*$/i;
const SAFE_TAG_NAME_RE = /^[a-z][a-z0-9-]*$/;
const closedShadowRootsByHost = new _WeakMap();

/**
 * Public adapter helper `hasForbiddenUrlScheme`.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function hasForbiddenUrlScheme(value) {
  const raw = _String(value || '');
  let normalized = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = _StringCharCodeAt(raw, i);
    if (code <= 0x20) continue;
    normalized += _StringFromCharCode(code);
    if (normalized.length >= 16) break;
  }
  return _RegExpExec(FORBIDDEN_URL_SCHEME_RE, normalized) !== null;
}

/**
 * Public adapter helper `isSafeExtraAttrName`.
 *
 * @param {unknown} attr
 * @returns {unknown}
 */
function isSafeExtraAttrName(attr) {
  if (typeof attr !== 'string') return false;
  const trimmed = _StringTrim(attr);
  if (!trimmed || _RegExpExec(SAFE_EXTRA_ATTR_NAME_RE, trimmed) === null) return false;
  if (_StringStartsWith(_StringToLowerCase(trimmed), 'on')) return false;
  return true;
}

/**
 * Public adapter helper `createElementSafe`.
 *
 * @param {unknown} doc
 * @param {unknown} tagName
 * @param {unknown} [attrs]
 * @param {unknown} [text]
 * @returns {unknown}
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
      if (_ObjectHasOwn(URL_ATTR_MAP, lowerKey) && hasForbiddenUrlScheme(strVal)) {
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
 * Public adapter helper `clearChildrenSafe`.
 *
 * @param {unknown} el
 * @returns {unknown}
 */
function clearChildrenSafe(el) {
  if (!el) return;
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

/**
 * Public adapter helper `setTextSafe`.
 *
 * @param {unknown} el
 * @param {unknown} text
 * @returns {unknown}
 */
function setTextSafe(el, text) {
  if (!el) return;
  el.textContent = text === undefined || text === null ? '' : String(text);
}

/**
 * Public adapter helper `createStyleElementSafe`.
 *
 * @param {unknown} doc
 * @param {unknown} cssText
 * @returns {unknown}
 */
function createStyleElementSafe(doc, cssText) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new SecurityPolicyError('ERR_INVALID_DOCUMENT', 'Document with createElement is required');
  }
  const styleEl = doc.createElement('style');
  styleEl.textContent = String(cssText || '');
  return styleEl;
}

/**
 * Public adapter helper `createShadowContainer`.
 *
 * @param {unknown} doc
 * @param {unknown} hostId
 * @param {Record<string, unknown>} [options]
 * @returns {unknown}
 */
function createShadowContainer(
  doc,
  hostId,
  { mode = 'open', noTranslateAttrs = [], cssText = '', parent = null } = {}
) {
  if (!doc || typeof doc.createElement !== 'function') {
    throw new SecurityPolicyError('ERR_INVALID_DOCUMENT', 'Document with createElement is required');
  }
  const containerParent = parent || doc.body || doc.documentElement;
  if (!containerParent || typeof containerParent.appendChild !== 'function') {
    throw new SecurityPolicyError('ERR_NO_DOM_MOUNT_PARENT', 'No valid DOM mount parent available');
  }

  let hostEl = typeof doc.getElementById === 'function' ? doc.getElementById(hostId) : null;
  if (hostEl) {
    const existingRoot = hostEl.shadowRoot || _WeakMapGet(closedShadowRootsByHost, hostEl) || null;
    if (existingRoot) {
      return { hostEl, shadowRoot: existingRoot, reused: true };
    }
  }

  hostEl = createElementSafe(doc, 'div', {
    id: hostId,
    translate: 'no',
    'data-addon-host-ignore': 'true',
    'data-addon-host-no-translate': 'true',
  });
  for (let i = 0; i < noTranslateAttrs.length; i += 1) {
    const attr = _StringTrim(_String(noTranslateAttrs[i] || ''));
    if (isSafeExtraAttrName(attr)) {
      hostEl.setAttribute(attr, 'true');
    }
  }

  containerParent.appendChild(hostEl);

  let shadowRoot = null;
  if (typeof hostEl.attachShadow === 'function') {
    const effectiveMode = mode === 'closed' ? 'closed' : 'open';
    const shadowInit = _ObjectCreate(null);
    shadowInit.mode = effectiveMode;
    shadowRoot = hostEl.attachShadow(shadowInit);
    if (shadowRoot && effectiveMode === 'closed') {
      _WeakMapSet(closedShadowRootsByHost, hostEl, shadowRoot);
    }
    if (cssText) {
      shadowRoot.appendChild(createStyleElementSafe(doc, cssText));
    }
  } else if (cssText) {
    hostEl.appendChild(createStyleElementSafe(doc, cssText));
  }

  return { hostEl, shadowRoot: shadowRoot || hostEl, reused: false };
}

module.exports = {
  FORBIDDEN_TAGS,
  hasForbiddenUrlScheme,
  isSafeExtraAttrName,
  createElementSafe,
  clearChildrenSafe,
  setTextSafe,
  createStyleElementSafe,
  createShadowContainer,
};
