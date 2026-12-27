'use strict';

/**
 * Vendor-neutral Scoped TrustedTypes Policy Guard (Browser + Node CJS).
 *
 * - Strictly forbids creating or clobbering reserved/global policies
 *   (`default`, `dompurify`, `angular`, `goog#html`, `lit-html`).
 * - Refuses HTML string sinks unconditionally (`createHTML` always throws).
 * - Permits only same-origin `https:` script URLs when `trustedTypes` is active.
 */

const { SecurityPolicyError, isSameOriginUrl } = require('./origin-guard');

const _String = String;
const _Boolean = Boolean;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectProto = Object.prototype;
const _ObjectGetPrototypeOf = Object.getPrototypeOf;
const _ReflectApply = Reflect.apply;
const _FunctionCall = Function.prototype.call;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _RegExp = RegExp;
const _WeakMap = WeakMap;
const _WeakMapGet = Function.prototype.call.bind(WeakMap.prototype.get);
const _WeakMapSet = Function.prototype.call.bind(WeakMap.prototype.set);
const _Map = Map;
const _MapHas = Function.prototype.call.bind(Map.prototype.has);
const _MapGet = Function.prototype.call.bind(Map.prototype.get);
const _MapSet = Function.prototype.call.bind(Map.prototype.set);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);

const POLICY_NAME_RE_SOURCE = '^[a-z][a-z0-9-]{2,63}$';
const INTERNAL_POLICY_NAME_RE = /^[a-z][a-z0-9-]{2,63}$/;
const FORBIDDEN_POLICY_NAMES = _ObjectFreeze([
  'default',
  'dompurify',
  'angular',
  'goog#html',
  'lit-html',
]);
const FORBIDDEN_POLICY_MAP = _ObjectFreeze(
  (() => {
    const m = _ObjectCreate(null);
    for (let i = 0; i < FORBIDDEN_POLICY_NAMES.length; i += 1) {
      m[FORBIDDEN_POLICY_NAMES[i]] = true;
    }
    return m;
  })()
);

const policyCacheByWindow = new _WeakMap();

function getOwn(obj, key) {
  if (!obj || typeof obj !== 'object') return undefined;
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function readPropExcludingObjectProto(obj, key) {
  if (!obj || (typeof obj !== 'object' && typeof obj !== 'function')) return undefined;
  let cur = obj;
  for (let hop = 0; cur && cur !== _ObjectProto && hop < 8; hop += 1) {
    if (_ObjectHasOwn(cur, key)) return obj[key];
    cur = _ObjectGetPrototypeOf(cur);
  }
  return undefined;
}

function resolveEffectiveOrigin(win, allowedOrigin) {
  if (allowedOrigin) return allowedOrigin;
  const loc = readPropExcludingObjectProto(win, 'location');
  const rawOrigin = loc && typeof loc === 'object' ? readPropExcludingObjectProto(loc, 'origin') : null;
  return typeof rawOrigin === 'string' && rawOrigin ? rawOrigin : null;
}

/**
 * Asserts that valid policy name.
 *
 * @param {string} policyName
 * @returns {string}
 */
function assertValidPolicyName(policyName) {
  if (typeof policyName !== 'string') {
    throw new SecurityPolicyError('ERR_INVALID_TRUSTED_TYPES_POLICY_NAME', 'TrustedTypes policy name must be a non-empty string');
  }
  const normalized = _StringTrim(policyName);
  if (!normalized) {
    throw new SecurityPolicyError('ERR_INVALID_TRUSTED_TYPES_POLICY_NAME', 'TrustedTypes policy name must be a non-empty string');
  }
  const lower = _StringToLowerCase(normalized);
  if (_ObjectHasOwn(FORBIDDEN_POLICY_MAP, lower)) {
    throw new SecurityPolicyError(
      'ERR_FORBIDDEN_TRUSTED_TYPES_POLICY',
      `Refusing to register forbidden TrustedTypes policy "${normalized}"`
    );
  }
  if (_RegExpExec(INTERNAL_POLICY_NAME_RE, normalized) === null) {
    throw new SecurityPolicyError(
      'ERR_INVALID_TRUSTED_TYPES_POLICY_NAME',
      `TrustedTypes policy name "${normalized}" does not match /${POLICY_NAME_RE_SOURCE}/`
    );
  }
  return normalized;
}

/**
 * Creates and returns a configured scoped trusted types guard instance.
 *
 * @param {Record<string, unknown>} win
 * @param {Record<string, unknown>} opts
 * @returns {Record<string, unknown>}
 */
function createScopedTrustedTypesGuard(win, opts) {
  const rawPolicyName = getOwn(opts, 'policyName');
  const policyName = rawPolicyName === undefined ? 'remote-web-addon-host' : rawPolicyName;
  const allowedOrigin = getOwn(opts, 'allowedOrigin') || null;
  const allowLoopbackHttp = getOwn(opts, 'allowLoopbackHttp') === true;

  const validName = assertValidPolicyName(policyName);
  const rawTt = readPropExcludingObjectProto(win, 'trustedTypes');
  const rawCreatePolicy = rawTt && typeof rawTt === 'object' ? readPropExcludingObjectProto(rawTt, 'createPolicy') : null;
  const tt = typeof rawCreatePolicy === 'function' ? rawTt : null;

  let policy = null;
  let createError = null;

  const sameOriginOpts = _ObjectCreate(null);
  sameOriginOpts.allowLoopbackHttp = allowLoopbackHttp;

  const assertSameOriginScriptUrl = (urlStr) => {
    const origin = resolveEffectiveOrigin(win, allowedOrigin);
    const safeUrlStr = _String(urlStr || '');
    if (!origin || !isSameOriginUrl(safeUrlStr, origin, sameOriginOpts)) {
      throw new SecurityPolicyError('ERR_UNTRUSTED_SCRIPT_URL', `Blocked non-same-origin script URL: ${safeUrlStr}`);
    }
    return safeUrlStr;
  };

  if (tt && win && typeof win === 'object') {
    let perWin = _WeakMapGet(policyCacheByWindow, win);
    if (!perWin) {
      perWin = new _Map();
      _WeakMapSet(policyCacheByWindow, win, perWin);
    }
    const originKey = resolveEffectiveOrigin(win, allowedOrigin) || '';
    const cacheKey = `${validName}\0${originKey}\0${allowLoopbackHttp ? '1' : '0'}`;
    if (_MapHas(perWin, cacheKey)) {
      policy = _MapGet(perWin, cacheKey);
    } else {
      try {
        const policyRules = _ObjectCreate(null);
        policyRules.createHTML = function createHTML() {
          throw new SecurityPolicyError('ERR_HTML_SINK_FORBIDDEN', 'Remote web addon host forbids HTML string sinks');
        };
        policyRules.createScript = function createScript() {
          throw new SecurityPolicyError('ERR_DYNAMIC_SCRIPT_SINK_FORBIDDEN', 'Remote web addon host forbids dynamic script strings');
        };
        policyRules.createScriptURL = assertSameOriginScriptUrl;
        policy = _ReflectApply(rawCreatePolicy, tt, [validName, policyRules]);
        _MapSet(perWin, cacheKey, policy);
      } catch (err) {
        createError = err && err.message ? err.message : _String(err);
        policy = null;
      }
    }
  }

  return _ObjectFreeze({
    policyName: validName,
    supported: _Boolean(tt),
    hasPolicy: _Boolean(policy),
    createError,
    createSafeScriptUrl(urlStr) {
      const safeUrlStr = assertSameOriginScriptUrl(urlStr);
      const createFn = policy ? readPropExcludingObjectProto(policy, 'createScriptURL') : null;
      if (typeof createFn === 'function') {
        return _ReflectApply(createFn, policy, [safeUrlStr]);
      }
      return safeUrlStr;
    },
    assertNoHtmlSink() {
      throw new SecurityPolicyError('ERR_HTML_SINK_FORBIDDEN', 'Remote web addon host forbids HTML string sinks');
    },
  });
}

const trustedTypesGuardExports = {
  FORBIDDEN_POLICY_NAMES,
  assertValidPolicyName,
  createScopedTrustedTypesGuard,
};

_ObjectDefineProperty(trustedTypesGuardExports, 'POLICY_NAME_RE', {
  enumerable: true,
  get() {
    return new _RegExp(POLICY_NAME_RE_SOURCE);
  },
});

module.exports = _ObjectFreeze(trustedTypesGuardExports);
