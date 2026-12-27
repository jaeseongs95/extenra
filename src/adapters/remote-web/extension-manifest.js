'use strict';

/**
 * Vendor-neutral MV3 Browser Extension Manifest Builder (v2.6.0 — SOLID #0).
 *
 * - Pure Browser + Node CJS (ZERO Node built-in imports, ZERO vendor literals).
 * - Derives `content_scripts[0].matches` fail-closed strictly from `profile.allowedOrigins`
 *   (HTTPS only, zero wildcards, zero credentials, zero custom ports).
 * - Emits least-privilege Manifest V3 with explicit `"world": "ISOLATED"`, minimal
 *   `permissions: ["storage"]`, and zero `host_permissions`, `background`, or `web_accessible_resources`.
 */

const { SecurityPolicyError } = require('./origin-guard');
const { validateRawUrlSyntax } = require('../../core/net-policy');

const EXTENSION_CONTENT_SCRIPT_FILENAME = 'content-script.js';
const SAFE_SCRIPT_FILENAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const MV3_NUMERIC_VERSION_RE = /^\d+(?:\.\d+){0,3}$/;
const SHA_HEX_RE = /^[a-f0-9]{6,64}$/i;

const _FunctionCall = Function.prototype.call;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = _FunctionCall.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _ArrayJoin = _FunctionCall.bind(Array.prototype.join);
const _ArraySort = _FunctionCall.bind(Array.prototype.sort);
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _Set = Set;
const _SetAdd = _FunctionCall.bind(Set.prototype.add);
const _SetForEach = _FunctionCall.bind(Set.prototype.forEach);
const _SetSize = _FunctionCall.bind(Object.getOwnPropertyDescriptor(Set.prototype, 'size').get);
const _String = String;
const _StringCharCodeAt = _FunctionCall.bind(String.prototype.charCodeAt);
const _StringIndexOf = _FunctionCall.bind(String.prototype.indexOf);
const _StringSlice = _FunctionCall.bind(String.prototype.slice);
const _StringTrim = _FunctionCall.bind(String.prototype.trim);
const _StringToLowerCase = _FunctionCall.bind(String.prototype.toLowerCase);
const _StringIncludes = _FunctionCall.bind(String.prototype.includes);
const _StringStartsWith = _FunctionCall.bind(String.prototype.startsWith);
const _StringEndsWith = _FunctionCall.bind(String.prototype.endsWith);
const _RegExpExec = _FunctionCall.bind(RegExp.prototype.exec);
const _URL = typeof URL === 'function' ? URL : null;
const _URLParse = _URL && typeof _URL.parse === 'function' ? _URL.parse : null;
const _URLProto = _URL && _URL.prototype ? _URL.prototype : null;
const _getUrlProtocol = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'protocol')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'protocol').get)
  : (u) => u.protocol;
const _getUrlUsername = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'username')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'username').get)
  : (u) => u.username;
const _getUrlPassword = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'password')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'password').get)
  : (u) => u.password;
const _getUrlPort = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'port')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'port').get)
  : (u) => u.port;
const _getUrlPathname = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'pathname')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'pathname').get)
  : (u) => u.pathname;
const _getUrlSearch = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'search')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'search').get)
  : (u) => u.search;
const _getUrlHash = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'hash')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'hash').get)
  : (u) => u.hash;
const _getUrlHostname = _URLProto && Object.getOwnPropertyDescriptor(_URLProto, 'hostname')?.get
  ? _FunctionCall.bind(Object.getOwnPropertyDescriptor(_URLProto, 'hostname').get)
  : (u) => u.hostname;

function pushOwn(arr, len, val) {
  const desc = _ObjectCreate(null);
  desc.value = val;
  desc.writable = true;
  desc.enumerable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, len, desc);
  return len + 1;
}

function stripLeadingV(raw) {
  if (!raw) return raw;
  const c0 = _StringCharCodeAt(raw, 0);
  return c0 === 0x76 || c0 === 0x56 ? _StringSlice(raw, 1) : raw;
}

function takeBeforePlusOrHyphen(raw) {
  const idxPlus = _StringIndexOf(raw, '+');
  const idxHyphen = _StringIndexOf(raw, '-');
  if (idxPlus === -1 && idxHyphen === -1) return raw;
  if (idxPlus === -1) return _StringSlice(raw, 0, idxHyphen);
  if (idxHyphen === -1) return _StringSlice(raw, 0, idxPlus);
  return _StringSlice(raw, 0, idxPlus < idxHyphen ? idxPlus : idxHyphen);
}

function readOwn(obj, key, defaultVal) {
  if (!obj || typeof obj !== 'object') return defaultVal;
  return _ObjectHasOwn(obj, key) && obj[key] !== undefined ? obj[key] : defaultVal;
}

function parseUrlSafe(raw) {
  if (_URLParse) return _URLParse(raw);
  if (!_URL) return null;
  try {
    return new _URL(raw);
  } catch (_err) {
    return null;
  }
}

/**
 * Normalizes mv3 version.
 *
 * @param {string} rawVersion
 * @returns {string}
 */
function normalizeMv3Version(rawVersion) {
  if (typeof rawVersion !== 'string' || !_StringTrim(rawVersion)) {
    throw new SecurityPolicyError('ERR_INVALID_EXTENSION_VERSION', 'Extension version must be a non-empty string.');
  }
  const stripped = stripLeadingV(_StringTrim(rawVersion));
  const numericPart = takeBeforePlusOrHyphen(stripped);
  if (_RegExpExec(MV3_NUMERIC_VERSION_RE, numericPart) === null) {
    throw new SecurityPolicyError(
      'ERR_INVALID_EXTENSION_VERSION',
      `Invalid MV3 extension version: ${_String(rawVersion)}`
    );
  }
  const segments = [];
  let segCount = 0;
  let hasPositive = false;
  let pos = 0;
  while (pos <= numericPart.length) {
    const nextDot = _StringIndexOf(numericPart, '.', pos);
    const part = nextDot === -1 ? _StringSlice(numericPart, pos) : _StringSlice(numericPart, pos, nextDot);
    const seg = _Number(part);
    if (!_NumberIsInteger(seg) || seg < 0 || seg > 65535) {
      throw new SecurityPolicyError(
        'ERR_INVALID_EXTENSION_VERSION',
        `MV3 extension version segment out of range (0..65535): ${_String(rawVersion)}`
      );
    }
    if (seg > 0) hasPositive = true;
    segCount = pushOwn(segments, segCount, seg);
    if (nextDot === -1) break;
    pos = nextDot + 1;
  }
  if (!hasPositive) {
    throw new SecurityPolicyError(
      'ERR_INVALID_EXTENSION_VERSION',
      `MV3 extension version must contain at least one positive segment: ${_String(rawVersion)}`
    );
  }
  return _ArrayJoin(segments, '.');
}

/**
 * Builds extension match patterns.
 *
 * @param {string[]} allowedOrigins
 * @returns {string[]}
 */
function buildExtensionMatchPatterns(allowedOrigins) {
  if (!_ArrayIsArray(allowedOrigins) || allowedOrigins.length === 0) {
    throw new SecurityPolicyError(
      'ERR_EXTENSION_ALLOWED_ORIGINS_EMPTY',
      'MV3 extension requires at least one allowed HTTPS origin.'
    );
  }

  const patterns = new _Set();
  for (let i = 0; i < allowedOrigins.length; i += 1) {
    if (!_ObjectHasOwn(allowedOrigins, i)) continue;
    const raw = allowedOrigins[i];
    if (typeof raw !== 'string') {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        'MV3 extension allowed origin entry must be a string.'
      );
    }
    const trimmed = _StringTrim(raw);
    if (!trimmed || _StringIncludes(trimmed, '*') || _RegExpExec(/\s/, trimmed) !== null) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `Invalid MV3 extension origin entry: ${_String(raw)}`
      );
    }
    if (!validateRawUrlSyntax(trimmed).ok) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `Invalid MV3 extension origin syntax: ${_String(raw)}`
      );
    }

    const parsed = parseUrlSafe(trimmed);
    if (!parsed) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `Unparseable MV3 extension origin: ${_String(raw)}`
      );
    }

    if (_StringToLowerCase(_String(_getUrlProtocol(parsed) || '')) !== 'https:') {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `MV3 extension origin must use https: protocol: ${_String(raw)}`
      );
    }
    if (_getUrlUsername(parsed) || _getUrlPassword(parsed)) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `MV3 extension origin must not include credentials: ${_String(raw)}`
      );
    }
    if (_getUrlPort(parsed) !== '') {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `MV3 extension match patterns do not allow custom ports: ${_String(raw)}`
      );
    }
    const pathname = _getUrlPathname(parsed);
    if ((pathname && pathname !== '/') || _getUrlSearch(parsed) || _getUrlHash(parsed)) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `MV3 extension origin must not include path, query, or fragment: ${_String(raw)}`
      );
    }
    const hostname = _StringToLowerCase(_String(_getUrlHostname(parsed) || ''));
    if (!hostname || _StringIncludes(hostname, '*') || _StringStartsWith(hostname, '.') || _StringEndsWith(hostname, '.')) {
      throw new SecurityPolicyError(
        'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID',
        `Invalid MV3 extension hostname: ${_String(raw)}`
      );
    }

    _SetAdd(patterns, `https://${hostname}/*`);
  }

  if (_SetSize(patterns) === 0) {
    throw new SecurityPolicyError(
      'ERR_EXTENSION_ALLOWED_ORIGINS_EMPTY',
      'MV3 extension requires at least one valid HTTPS match pattern.'
    );
  }
  const arr = [];
  let arrCount = 0;
  _SetForEach(patterns, (val) => {
    arrCount = pushOwn(arr, arrCount, val);
  });
  _ArraySort(arr, (a, b) => (a < b ? -1 : _Number(a > b)));
  return _ObjectFreeze(arr);
}

function sanitizeManifestHeaderText(raw, fallback) {
  const str = typeof raw === 'string' ? raw : '';
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const c = _StringCharCodeAt(str, i);
    if (c <= 0x1f || c === 0x7f) {
      out += ' ';
    } else {
      out += str[i];
    }
  }
  const trimmed = _StringTrim(out);
  return trimmed || fallback;
}

/**
 * Generates a Manifest V3 browser extension `manifest.json` object for the Remote Web bundle.
 *
 * @param {Record<string, unknown> | null} [rawOptions=null]
 * @returns {Record<string, unknown>}
 */
function buildMv3ExtensionManifest(rawOptions = null) {
  const profile = readOwn(rawOptions, 'profile', undefined);
  const version = readOwn(rawOptions, 'version', undefined);
  const contentSha8 = readOwn(rawOptions, 'contentSha8', null);
  const contentScriptFile = readOwn(rawOptions, 'contentScriptFile', EXTENSION_CONTENT_SCRIPT_FILENAME);
  if (!profile || typeof profile !== 'object') {
    throw new SecurityPolicyError('ERR_INVALID_HOST_PROFILE', 'MV3 extension manifest requires a HostProfile object.');
  }
  if (
    typeof contentScriptFile !== 'string' ||
    _RegExpExec(SAFE_SCRIPT_FILENAME_RE, contentScriptFile) === null ||
    _StringIncludes(contentScriptFile, '..')
  ) {
    throw new SecurityPolicyError(
      'ERR_INVALID_EXTENSION_SCRIPT_FILE',
      `Invalid MV3 extension content script filename: ${_String(contentScriptFile)}`
    );
  }

  const profileDisplayName = readOwn(profile, 'displayName', null);
  const profileId = readOwn(profile, 'id', null);
  const rawDisplayName = sanitizeManifestHeaderText(
    (typeof profileDisplayName === 'string' && _StringTrim(profileDisplayName)) ||
      (typeof profileId === 'string' && _StringTrim(profileId)) ||
      'Remote Web',
    'Remote Web'
  );
  const name = _StringSlice(`${rawDisplayName} Addon Host`, 0, 75);
  const mv3Version = normalizeMv3Version(version);
  const rawVerClean = sanitizeManifestHeaderText(stripLeadingV(_StringTrim(_String(version))), mv3Version);
  const cleanSha8 =
    typeof contentSha8 === 'string' && _RegExpExec(SHA_HEX_RE, _StringTrim(contentSha8)) !== null
      ? _StringToLowerCase(_StringTrim(contentSha8))
      : null;
  const versionName = cleanSha8 ? `${rawVerClean} (${cleanSha8})` : rawVerClean;
  const matches = buildExtensionMatchPatterns(readOwn(profile, 'allowedOrigins', undefined));
  const matchesCopy = [];
  let mCount = 0;
  for (let i = 0; i < matches.length; i += 1) {
    if (!_ObjectHasOwn(matches, i)) continue;
    mCount = pushOwn(matchesCopy, mCount, matches[i]);
  }

  return {
    manifest_version: 3,
    name,
    version: mv3Version,
    version_name: versionName,
    description: `Self-contained AddonManifest.v4 renderer addon host for ${rawDisplayName}`,
    permissions: ['storage'],
    content_scripts: [
      {
        matches: matchesCopy,
        js: [contentScriptFile],
        run_at: 'document_idle',
        all_frames: false,
        match_about_blank: false,
        match_origin_as_fallback: false,
        world: 'ISOLATED',
      },
    ],
  };
}

module.exports = {
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  normalizeMv3Version,
  buildExtensionMatchPatterns,
  buildMv3ExtensionManifest,
};
