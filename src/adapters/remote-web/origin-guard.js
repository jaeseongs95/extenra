'use strict';

/**
 * Vendor-neutral Fail-Closed Origin & URL Boundary Guard (Browser + Node CJS).
 *
 * - Zero Node built-in dependencies (bundles directly into remote web runtime).
 * - Rejects credentials in URLs, non-HTTPS schemes (unless explicit loopback test opt-in),
 *   null origins, excluded protocols, and lookalike subdomains.
 */

const { validateRawUrlSyntax } = require('../../core/net-policy');

const _Error = Error;
const _String = String;
const _ObjectCreate = Object.create;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ObjectGetOwnPropDesc = Object.getOwnPropertyDescriptor;
const _ObjectGetProtoOf = Object.getPrototypeOf;
const _ArrayIsArray = Array.isArray;
const _ReflectApply = Reflect.apply;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _URL = typeof URL === 'function' ? URL : null;
const _URLParse = _URL && typeof _URL.parse === 'function' ? _URL.parse : null;
const _URLProto = _URL && _URL.prototype ? _URL.prototype : null;

function findProtoGetter(proto, prop) {
  let cur = proto;
  for (let hop = 0; cur && hop < 8; hop += 1) {
    const desc = _ObjectGetOwnPropDesc(cur, prop);
    if (desc && typeof desc.get === 'function') return desc.get;
    cur = _ObjectGetProtoOf(cur);
  }
  return null;
}

const _URLProtocolGet = findProtoGetter(_URLProto, 'protocol');
const _URLUsernameGet = findProtoGetter(_URLProto, 'username');
const _URLPasswordGet = findProtoGetter(_URLProto, 'password');
const _URLHostnameGet = findProtoGetter(_URLProto, 'hostname');
const _URLOriginGet = findProtoGetter(_URLProto, 'origin');

function parseUrlPrimordial(raw) {
  if (_URLParse) {
    try {
      return _URLParse(raw);
    } catch (_e) {
      return null;
    }
  }
  if (!_URL) return null;
  try {
    return new _URL(raw);
  } catch (_e) {
    return null;
  }
}

function readUrlField(parsed, getter, key) {
  if (getter) return _ReflectApply(getter, parsed, []);
  return parsed[key];
}

const DEFAULT_EXCLUDED_PROTOCOLS = _ObjectFreeze([
  'data:',
  'about:',
  'javascript:',
  'blob:',
  'file:',
  'chrome:',
  'chrome-extension:',
]);

const LOOPBACK_HOST_LIST = _ObjectFreeze(['127.0.0.1', 'localhost', '::1', '[::1]']);
const LOOPBACK_HOST_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    for (let i = 0; i < LOOPBACK_HOST_LIST.length; i += 1) m[LOOPBACK_HOST_LIST[i]] = true;
    return m;
  })()
);

function getOwn(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

class SecurityPolicyError extends _Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'SecurityPolicyError';
    this.code = code;
  }
}

/**
 * Normalizes a URL or origin string to a canonical lowercase origin, returning `null` if forbidden or invalid.
 *
 * @param {string} rawUrlOrOrigin
 * @param {{ allowLoopbackHttp?: boolean, excludedProtocols?: string[] }} [opts]
 * @returns {string | null}
 */
function normalizeOrigin(rawUrlOrOrigin, opts) {
  const allowLoopbackHttp = getOwn(opts, 'allowLoopbackHttp') === true;
  const rawExcluded = getOwn(opts, 'excludedProtocols');
  const excludedProtocols = _ArrayIsArray(rawExcluded) ? rawExcluded : DEFAULT_EXCLUDED_PROTOCOLS;

  if (typeof rawUrlOrOrigin !== 'string') {
    return null;
  }
  const trimmed = _StringTrim(rawUrlOrOrigin);
  if (!trimmed) {
    return null;
  }
  const syntaxOpts = _ObjectCreate(null);
  syntaxOpts.allowFragment = true;
  syntaxOpts.allowMatrixParams = true;
  if (!validateRawUrlSyntax(trimmed, syntaxOpts).ok) {
    return null;
  }

  const excludedMap = _ObjectCreate(null);
  for (let i = 0; i < excludedProtocols.length; i += 1) {
    if (!_ObjectHasOwn(excludedProtocols, i)) continue;
    excludedMap[_StringToLowerCase(_String(excludedProtocols[i] || ''))] = true;
  }

  const parsed = parseUrlPrimordial(trimmed);
  if (!parsed) {
    return null;
  }

  const protocol = _StringToLowerCase(_String(readUrlField(parsed, _URLProtocolGet, 'protocol') || ''));
  if (_ObjectHasOwn(excludedMap, protocol)) {
    return null;
  }
  if (readUrlField(parsed, _URLUsernameGet, 'username') || readUrlField(parsed, _URLPasswordGet, 'password')) {
    return null;
  }

  const host = _StringToLowerCase(_String(readUrlField(parsed, _URLHostnameGet, 'hostname') || ''));
  const isLoopback = _ObjectHasOwn(LOOPBACK_HOST_MAP, host);
  const rawOrigin = readUrlField(parsed, _URLOriginGet, 'origin');

  if (protocol === 'https:') {
    if (!rawOrigin || rawOrigin === 'null') return null;
    return _StringToLowerCase(_String(rawOrigin));
  }

  if (protocol === 'http:' && allowLoopbackHttp === true && isLoopback) {
    if (!rawOrigin || rawOrigin === 'null') return null;
    return _StringToLowerCase(_String(rawOrigin));
  }

  return null;
}

/**
 * Checks whether a URL or origin is permitted by an explicit origin allowlist policy.
 *
 * @param {string} currentUrlOrOrigin
 * @param {{ allowedOrigins?: string[], allowLoopbackHttp?: boolean, excludedProtocols?: string[] }} [policy]
 * @returns {{ ok: boolean, origin: string | null, reason: string | null }}
 */
function isOriginAllowed(currentUrlOrOrigin, policy) {
  const allowLoopbackHttp = getOwn(policy, 'allowLoopbackHttp') === true;
  const rawExcluded = getOwn(policy, 'excludedProtocols');
  const excludedProtocols = _ArrayIsArray(rawExcluded) ? rawExcluded : DEFAULT_EXCLUDED_PROTOCOLS;
  const normOpts = _ObjectCreate(null);
  normOpts.allowLoopbackHttp = allowLoopbackHttp;
  normOpts.excludedProtocols = excludedProtocols;

  const normalized = normalizeOrigin(currentUrlOrOrigin, normOpts);
  if (!normalized) {
    return { ok: false, origin: null, reason: 'ERR_ORIGIN_INVALID_OR_FORBIDDEN_SCHEME' };
  }

  const rawAllowed = getOwn(policy, 'allowedOrigins');
  if (!_ArrayIsArray(rawAllowed) || rawAllowed.length === 0) {
    return { ok: false, origin: normalized, reason: 'ERR_ORIGIN_ALLOWLIST_EMPTY' };
  }

  for (let i = 0; i < rawAllowed.length; i += 1) {
    if (!_ObjectHasOwn(rawAllowed, i)) continue;
    const allowedNorm = normalizeOrigin(rawAllowed[i], normOpts);
    if (allowedNorm && allowedNorm === normalized) {
      return { ok: true, origin: normalized, reason: null };
    }
  }

  return { ok: false, origin: normalized, reason: 'ERR_ORIGIN_NOT_ALLOWED' };
}

/**
 * Asserts that a URL or origin is permitted by policy, throwing `SecurityPolicyError` otherwise.
 *
 * @param {string} currentUrlOrOrigin
 * @param {{ allowedOrigins?: string[], allowLoopbackHttp?: boolean, excludedProtocols?: string[] }} [policy]
 * @returns {string | null}
 */
function assertAllowedOrigin(currentUrlOrOrigin, policy) {
  const check = isOriginAllowed(currentUrlOrOrigin, policy);
  if (!check.ok) {
    throw new SecurityPolicyError(
      check.reason || 'ERR_ORIGIN_NOT_ALLOWED',
      `Blocked remote web host execution on disallowed origin (${check.reason}): ${_String(currentUrlOrOrigin || '')}`
    );
  }
  return check.origin;
}

/**
 * Returns whether `targetUrl` resolves to the exact same normalized origin as `expectedOrigin`.
 *
 * @param {string} targetUrl
 * @param {string} expectedOrigin
 * @param {{ allowLoopbackHttp?: boolean, excludedProtocols?: string[] }} [opts]
 * @returns {boolean}
 */
function isSameOriginUrl(targetUrl, expectedOrigin, opts) {
  const targetNorm = normalizeOrigin(targetUrl, opts);
  const expectedNorm = normalizeOrigin(expectedOrigin, opts);
  if (!targetNorm || !expectedNorm) return false;
  return targetNorm === expectedNorm;
}

const _Set = Set;
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _ObjectDefineProperty = Object.defineProperty;

const originGuardExports = {
  DEFAULT_EXCLUDED_PROTOCOLS,
  SecurityPolicyError,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
  isSameOriginUrl,
};

_ObjectDefineProperty(originGuardExports, 'LOOPBACK_HOSTS', {
  enumerable: true,
  get() {
    const s = new _Set();
    for (let i = 0; i < LOOPBACK_HOST_LIST.length; i += 1) _SetAdd(s, LOOPBACK_HOST_LIST[i]);
    return s;
  },
});

module.exports = _ObjectFreeze(originGuardExports);
