'use strict';

/**
 * Pure vendor- & runtime-neutral Secrets Storage, Header Injection & Settings Plaintext Guard (v4.1.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 * Captures all required primordials at module load so shared-realm prototype tampering
 * (e.g., `RegExp.prototype.test`, `Object.prototype` setters, `Array.prototype.push`, `Set.prototype.has`)
 * cannot exfiltrate `allowRead: false` secrets or bypass header/settings validation.
 */

const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _NumberIsInteger = Number.isInteger;
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _RegExpTest = Function.prototype.call.bind(RegExp.prototype.test);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);
const _TextEncoder = typeof TextEncoder === 'function' ? TextEncoder : null;
const _TextEncoderEncode = _TextEncoder ? Function.prototype.call.bind(_TextEncoder.prototype.encode) : null;
const _sharedTextEncoder = _TextEncoder ? new _TextEncoder() : null;

const SECRET_KEY_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const HEADER_CTRL_RE = /[\r\n\0]/;
const FORBIDDEN_SECRET_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_SECRET_REQUEST_HEADERS = _ObjectFreeze([
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'proxy-authorization',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);
const FORBIDDEN_SECRET_REQUEST_HEADER_SET = new _Set(FORBIDDEN_SECRET_REQUEST_HEADERS);

const DEFAULT_MAX_SECRET_KEYS = 32;
const MAX_SECRET_KEYS_LIMIT = 64;
const DEFAULT_MAX_SECRET_BYTES = 32768;
const MIN_MAX_SECRET_BYTES = 1024;
const MAX_SECRET_BYTES_LIMIT = 65536;
const MAX_SINGLE_SECRET_VALUE_BYTES = 8192;
const MAX_SECRET_HEADERS_PER_REQUEST = 8;
const MAX_SECRET_HEADER_AFFIX_LEN = 64;

const SENSITIVE_REDIRECT_STRIP_HEADERS = _ObjectFreeze([
  'authorization',
  'proxy-authorization',
  'x-api-key',
  'api-key',
  'x-goog-api-key',
  'x-auth-token',
  'x-access-token',
  'x-secret',
]);

// Normalized (lowercase, stripped '_' and '-') exact secret key allowlist-free block set.
// Deliberately excludes benign config names such as `maxTokens`, `cacheKey`, `publicKey`, `instanceId`.
const NORMALIZED_SECRET_FIELD_LIST = _ObjectFreeze([
  'apikey',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'authtoken',
  'clientsecret',
  'secretkey',
  'privatekey',
  'password',
  'passwd',
  'pwd',
  'secret',
  'token',
  'bearertoken',
  'authorization',
  'proxyauthorization',
  'xapikey',
  'xauthtoken',
  'xaccesstoken',
  'signingsecret',
  'webhooksecret',
  'sessiontoken',
  'sessionsecret',
  'csrftoken',
  'leasetoken',
  'sidecartoken',
  'masterkey',
  'encryptionkey',
]);
const NORMALIZED_SECRET_FIELD_SET = new _Set(NORMALIZED_SECRET_FIELD_LIST);

const PLAINTEXT_PEM_RE = /-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY-----/;
const PLAINTEXT_KNOWN_TOKEN_RE =
  /\b(?:sk-(?:ant-|proj-|or-)?[A-Za-z0-9_-]{12,160}|AIza[0-9A-Za-z_-]{20,64}|gh[pousr]_[A-Za-z0-9]{20,100}|github_pat_[A-Za-z0-9_]{20,120}|xox[baprs]-[A-Za-z0-9-]{10,128}|(?:AKIA|ASIA)[0-9A-Z]{16})\b/;
const PLAINTEXT_JWT_RE = /\beyJ[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{6,512}\.[A-Za-z0-9_-]{4,512}\b/;
const PLAINTEXT_AUTH_SCHEME_RE = /\b(?:Bearer|Basic)[ \t]+(\[REDACTED\][^\s"',;}\])]{0,502}|[^\s"',;}\])]{8,512})/gi;
const PLAINTEXT_QUERY_SECRET_RE =
  /(?:[?&]|%3[fF]|%26)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|token|secret|password|passwd|pwd|authorization|auth)(?:=|%3[dD])((?:(?!%26)[^&#\s"'<>]){4,512})/gi;

function defineHeaderProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function isSentinelMaskValue(raw) {
  if (!raw) return true;
  if (raw === 'REDACTED' || raw === '[REDACTED]' || raw === 'REDACTED:REDACTED' || raw === '[REDACTED]:[REDACTED]') {
    return true;
  }
  if (raw.length >= 4) {
    let allBullets = true;
    for (let i = 0; i < raw.length; i += 1) {
      if (_StringCharCodeAt(raw, i) !== 0x2022) {
        allBullets = false;
        break;
      }
    }
    if (allBullets) return true;
  }
  return false;
}

function normalizeFieldNameForSecretCheck(rawKey) {
  const lower = _StringToLowerCase(_String(rawKey || ''));
  let out = '';
  for (let i = 0; i < lower.length; i += 1) {
    const c = _StringCharCodeAt(lower, i);
    if (c === 0x5f || c === 0x2d) continue; // '_' or '-'
    out += _StringSlice(lower, i, i + 1);
  }
  return out;
}

function hasEmbeddedUrlUserinfo(str) {
  let schemeIdx = _StringIndexOf(str, '://');
  while (schemeIdx !== -1) {
    const authStart = schemeIdx + 3;
    let authEnd = authStart;
    let atIdx = -1;
    while (authEnd < str.length) {
      const c = _StringCharCodeAt(str, authEnd);
      if (c <= 0x20 || c === 0x2f || c === 0x3f || c === 0x23 || c === 0x5c) break;
      if (c === 0x40) atIdx = authEnd;
      authEnd += 1;
    }
    if (atIdx > authStart) {
      const userinfo = _StringSlice(str, authStart, atIdx);
      if (!isSentinelMaskValue(userinfo)) return true;
    }
    schemeIdx = _StringIndexOf(str, '://', authEnd);
  }
  return false;
}

function hasNonSentinelRegexMatch(re, str) {
  re.lastIndex = 0;
  let match = _RegExpExec(re, str);
  while (match !== null) {
    if (!isSentinelMaskValue(match[1])) {
      return true;
    }
    if (match[0].length === 0) {
      re.lastIndex += 1;
    }
    match = _RegExpExec(re, str);
  }
  return false;
}

function containsPlaintextSecretSignature(str) {
  if (typeof str !== 'string' || str.length < 8) return false;
  const trimmed = _StringTrim(str);
  if (!trimmed || isSentinelMaskValue(trimmed)) return false;
  if (_RegExpTest(PLAINTEXT_PEM_RE, trimmed)) return true;
  if (_RegExpTest(PLAINTEXT_KNOWN_TOKEN_RE, trimmed)) return true;
  if (_RegExpTest(PLAINTEXT_JWT_RE, trimmed)) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_AUTH_SCHEME_RE, trimmed)) return true;
  if (hasEmbeddedUrlUserinfo(trimmed)) return true;
  if (hasNonSentinelRegexMatch(PLAINTEXT_QUERY_SECRET_RE, trimmed)) return true;
  return false;
}

/**
 * Recursively inspects a JSON-compatible settings object for plaintext secret fields or
 * embedded secret token signatures without mutating or leaking the secret value.
 *
 * @param {unknown} data
 * @param {{ maxDepth?: number }} [options={}]
 * @returns {{ found: boolean, path: string | null, reason: string | null }}
 */
function findPlaintextSecretInObject(data, { maxDepth = 32 } = {}) {
  const depthLimit = _NumberIsInteger(maxDepth) && maxDepth > 0 ? maxDepth : 32;
  const visited = [];

  function walk(node, currentPath, depth) {
    if (node === null || node === undefined) return null;
    if (typeof node === 'string') {
      if (containsPlaintextSecretSignature(node)) {
        return currentPath || '$';
      }
      return null;
    }
    if (typeof node !== 'object') return null;
    for (let vi = 0; vi < visited.length; vi += 1) {
      if (visited[vi] === node) return null;
    }
    if (depth > depthLimit) {
      return currentPath || '$';
    }
    visited[visited.length] = node;

    if (_ArrayIsArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        const hit = walk(node[i], `${currentPath}[${i}]`, depth + 1);
        if (hit) return hit;
      }
      return null;
    }

    const keys = _ObjectKeys(node);
    for (let i = 0; i < keys.length; i += 1) {
      const k = keys[i];
      const nextPath = currentPath ? `${currentPath}.${k}` : k;
      const val = node[k];
      const normKey = normalizeFieldNameForSecretCheck(k);
      if (_SetHas(NORMALIZED_SECRET_FIELD_SET, normKey)) {
        if (typeof val === 'string') {
          const trimmed = _StringTrim(val);
          if (trimmed && !isSentinelMaskValue(trimmed)) {
            return nextPath;
          }
        }
      }
      const hit = walk(val, nextPath, depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  const hitPath = walk(data, '', 0);
  if (hitPath) {
    return {
      found: true,
      path: hitPath,
      reason: 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN',
    };
  }
  return { found: false, path: null, reason: null };
}

/**
 * Computes the UTF-8 byte length of a string across Node.js and browser runtimes.
 *
 * @param {string} str
 * @returns {number}
 */
function utf8ByteLength(str) {
  const s = _String(str || '');
  if (_sharedTextEncoder && _TextEncoderEncode) {
    return _TextEncoderEncode(_sharedTextEncoder, s).length;
  }
  if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') {
    return Buffer.byteLength(s, 'utf8');
  }
  let bytes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const code = _StringCharCodeAt(s, i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Validates a secret key name against length and character constraints.
 *
 * @param {string} rawKey
 * @returns {{ ok: boolean, key?: string, reason?: string }}
 */
function validateSecretKey(rawKey) {
  if (typeof rawKey !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  const key = _StringTrim(rawKey);
  if (!key || _SetHas(FORBIDDEN_SECRET_KEYS, key) || !_RegExpTest(SECRET_KEY_RE, key)) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_KEY' };
  }
  return { ok: true, key };
}

/**
 * Validates a secret value's type, byte budget, and control-character safety.
 *
 * @param {string} rawValue
 * @param {{ maxSingleBytes?: number }} [options]
 * @returns {{ ok: boolean, value?: string, byteLength?: number, reason?: string }}
 */
function validateSecretValue(rawValue, { maxSingleBytes = MAX_SINGLE_SECRET_VALUE_BYTES } = {}) {
  if (typeof rawValue !== 'string') {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  if (rawValue.length === 0) {
    return { ok: false, reason: 'ERR_SECRETS_EMPTY_VALUE' };
  }
  if (_StringIndexOf(rawValue, '\0') !== -1) {
    return { ok: false, reason: 'ERR_SECRETS_INVALID_VALUE' };
  }
  const byteLength = utf8ByteLength(rawValue);
  if (byteLength > maxSingleBytes) {
    return { ok: false, reason: 'ERR_SECRETS_VALUE_TOO_LARGE' };
  }
  return { ok: true, value: rawValue, byteLength };
}

/**
 * Validates and clamps a manifest's `permissions.secrets` configuration.
 *
 * @param {Record<string, unknown> | null | undefined} secretsPerm
 * @param {{ trustLevel?: 'restricted' | 'trusted' }} [options]
 * @returns {{ ok: boolean, enabled?: boolean, maxKeys?: number, maxBytes?: number, allowRead?: boolean, reason?: string, errors?: string[] }}
 */
function validateSecretsPermissions(secretsPerm, { trustLevel = 'restricted' } = {}) {
  if (secretsPerm === null || secretsPerm === undefined) {
    return {
      ok: true,
      enabled: false,
      maxKeys: 0,
      maxBytes: 0,
      allowRead: false,
    };
  }
  if (typeof secretsPerm !== 'object' || _ArrayIsArray(secretsPerm)) {
    return {
      ok: false,
      reason: 'ERR_INVALID_SECRETS_PERMISSIONS',
      errors: ['permissions.secrets must be an object'],
    };
  }
  if (trustLevel !== 'trusted') {
    return {
      ok: false,
      reason: 'ERR_RESTRICTED_SECRETS_FORBIDDEN',
      errors: ['permissions.secrets requires trustLevel: "trusted" and host trust approval'],
    };
  }

  const errors = [];
  let maxKeys = DEFAULT_MAX_SECRET_KEYS;
  if (secretsPerm.maxKeys !== undefined) {
    if (!_NumberIsInteger(secretsPerm.maxKeys) || secretsPerm.maxKeys < 1 || secretsPerm.maxKeys > MAX_SECRET_KEYS_LIMIT) {
      errors[errors.length] = `permissions.secrets.maxKeys must be an integer between 1 and ${MAX_SECRET_KEYS_LIMIT}`;
    } else {
      maxKeys = secretsPerm.maxKeys;
    }
  }

  let maxBytes = DEFAULT_MAX_SECRET_BYTES;
  if (secretsPerm.maxBytes !== undefined) {
    if (
      !_NumberIsInteger(secretsPerm.maxBytes) ||
      secretsPerm.maxBytes < MIN_MAX_SECRET_BYTES ||
      secretsPerm.maxBytes > MAX_SECRET_BYTES_LIMIT
    ) {
      errors[errors.length] =
        `permissions.secrets.maxBytes must be an integer between ${MIN_MAX_SECRET_BYTES} and ${MAX_SECRET_BYTES_LIMIT}`;
    } else {
      maxBytes = secretsPerm.maxBytes;
    }
  }

  let allowRead = false;
  if (secretsPerm.allowRead !== undefined) {
    if (typeof secretsPerm.allowRead !== 'boolean') {
      errors[errors.length] = 'permissions.secrets.allowRead must be a boolean';
    } else {
      allowRead = secretsPerm.allowRead;
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_SECRETS_PERMISSIONS', errors };
  }

  return {
    ok: true,
    enabled: true,
    maxKeys,
    maxBytes,
    allowRead,
  };
}

function isForbiddenSecretHeaderName(lowerName) {
  if (!lowerName) return true;
  if (_SetHas(FORBIDDEN_SECRET_KEYS, lowerName)) return true;
  if (_SetHas(FORBIDDEN_SECRET_REQUEST_HEADER_SET, lowerName)) return true;
  if (
    _StringStartsWith(lowerName, 'sec-fetch-') ||
    _StringStartsWith(lowerName, 'proxy-') ||
    _StringStartsWith(lowerName, 'x-addon-host-')
  ) {
    return true;
  }
  return false;
}

/**
 * Validates and normalizes `secretHeaders` template specifications prior to outbound fetch injection.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @returns {{ ok: boolean, entries?: Array<{ headerName: string, lowerName: string, secretKey: string, prefix: string, suffix: string }>, reason?: string }}
 */
function normalizeSecretHeadersSpec(rawSecretHeaders) {
  if (rawSecretHeaders === null || rawSecretHeaders === undefined) {
    return { ok: true, entries: [] };
  }
  if (typeof rawSecretHeaders !== 'object' || _ArrayIsArray(rawSecretHeaders)) {
    return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
  }

  const keys = _ObjectKeys(rawSecretHeaders);
  if (keys.length > MAX_SECRET_HEADERS_PER_REQUEST) {
    return { ok: false, reason: 'ERR_NET_TOO_MANY_SECRET_HEADERS' };
  }

  const entries = [];
  const seenLower = new _Set();
  for (let i = 0; i < keys.length; i += 1) {
    const rawHeaderName = _StringTrim(_String(keys[i] || ''));
    const lower = _StringToLowerCase(rawHeaderName);
    if (!rawHeaderName || !_RegExpTest(HEADER_NAME_RE, rawHeaderName) || isForbiddenSecretHeaderName(lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_FORBIDDEN:${rawHeaderName || 'empty'}` };
    }
    if (_SetHas(seenLower, lower)) {
      return { ok: false, reason: `ERR_NET_SECRET_HEADER_DUPLICATE:${lower}` };
    }
    _SetAdd(seenLower, lower);

    const spec = rawSecretHeaders[keys[i]];
    let secretKeyRaw;
    let prefix = '';
    let suffix = '';
    if (typeof spec === 'string') {
      secretKeyRaw = spec;
    } else if (spec && typeof spec === 'object' && !_ArrayIsArray(spec)) {
      secretKeyRaw = spec.secretKey;
      if (spec.prefix !== undefined) {
        if (typeof spec.prefix !== 'string' || spec.prefix.length > MAX_SECRET_HEADER_AFFIX_LEN || _RegExpTest(HEADER_CTRL_RE, spec.prefix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_PREFIX' };
        }
        prefix = spec.prefix;
      }
      if (spec.suffix !== undefined) {
        if (typeof spec.suffix !== 'string' || spec.suffix.length > MAX_SECRET_HEADER_AFFIX_LEN || _RegExpTest(HEADER_CTRL_RE, spec.suffix)) {
          return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADER_SUFFIX' };
        }
        suffix = spec.suffix;
      }
    } else {
      return { ok: false, reason: 'ERR_NET_INVALID_SECRET_HEADERS' };
    }

    const keyCheck = validateSecretKey(secretKeyRaw);
    if (!keyCheck.ok) {
      return { ok: false, reason: keyCheck.reason };
    }

    entries[entries.length] = {
      headerName: rawHeaderName,
      lowerName: lower,
      secretKey: keyCheck.key,
      prefix,
      suffix,
    };
  }

  return { ok: true, entries };
}

/**
 * Resolves `secretHeaders` specifications into concrete outbound HTTP header values via an injected secret lookup function.
 * Uses null-prototype header maps and primordial property definitions so `Object.prototype` setters and
 * `RegExp.prototype.test` tampering in shared realms cannot intercept resolved secret values.
 *
 * @param {Record<string, unknown> | null | undefined} rawSecretHeaders
 * @param {(secretKey: string) => { ok: boolean, value?: string, reason?: string } | null | undefined} lookupFn
 * @returns {{ ok: boolean, reason: string | null, headers: Record<string, string>, injectedHeaderNames: string[] }}
 */
function resolveSecretHeaders(rawSecretHeaders, lookupFn) {
  const specRes = normalizeSecretHeadersSpec(rawSecretHeaders);
  if (!specRes.ok) {
    return { ok: false, reason: specRes.reason, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (specRes.entries.length === 0) {
    return { ok: true, reason: null, headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }
  if (typeof lookupFn !== 'function') {
    return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED', headers: _ObjectCreate(null), injectedHeaderNames: [] };
  }

  const headers = _ObjectCreate(null);
  const injectedHeaderNames = [];
  for (let i = 0; i < specRes.entries.length; i += 1) {
    const entry = specRes.entries[i];
    const lookupRes = lookupFn(entry.secretKey);
    if (!lookupRes || lookupRes.ok !== true || typeof lookupRes.value !== 'string' || lookupRes.value.length === 0) {
      return {
        ok: false,
        reason: (lookupRes && lookupRes.reason) || `ERR_SECRET_NOT_FOUND:${entry.secretKey}`,
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    if (_RegExpTest(HEADER_CTRL_RE, lookupRes.value)) {
      return {
        ok: false,
        reason: 'ERR_SECRET_INVALID_HEADER_VALUE',
        headers: _ObjectCreate(null),
        injectedHeaderNames: [],
      };
    }
    defineHeaderProp(headers, entry.headerName, `${entry.prefix}${lookupRes.value}${entry.suffix}`);
    injectedHeaderNames[injectedHeaderNames.length] = entry.lowerName;
  }

  return { ok: true, reason: null, headers, injectedHeaderNames };
}

module.exports = {
  SECRET_KEY_RE,
  HEADER_NAME_RE,
  FORBIDDEN_SECRET_KEYS,
  DEFAULT_MAX_SECRET_KEYS,
  MAX_SECRET_KEYS_LIMIT,
  DEFAULT_MAX_SECRET_BYTES,
  MIN_MAX_SECRET_BYTES,
  MAX_SECRET_BYTES_LIMIT,
  MAX_SINGLE_SECRET_VALUE_BYTES,
  MAX_SECRET_HEADERS_PER_REQUEST,
  SENSITIVE_REDIRECT_STRIP_HEADERS,
  NORMALIZED_SECRET_FIELD_SET,
  findPlaintextSecretInObject,
  utf8ByteLength,
  validateSecretKey,
  validateSecretValue,
  validateSecretsPermissions,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
};
