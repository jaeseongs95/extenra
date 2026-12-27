'use strict';

/**
 * Pure vendor- & runtime-neutral Dual-Key Network Policy Engine (v3.0.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 *
 * Enforces the locked deliberation contract:
 * 1. `permissions.net.httpsHosts` (Desktop + Remote Web):
 *    - Public HTTPS FQDN only (`<= 253` chars, no wildcards, no raw IPv4/IPv6,
 *      no `localhost`, no internal suffixes, no profile-forbidden auth/host origins).
 *    - `credentials: 'omit'`, forbidden headers stripped (`Cookie`, `Host`, `Origin`, `Referer`).
 *    - Manual redirects up to `MAX_HTTPS_REDIRECTS` (3), re-validating every hop.
 *    - DNS pre-resolution IP classifier blocks RFC1918, loopback, link-local, IMDS (`169.254.169.254`),
 *      CGNAT, multicast, and IPv4-mapped IPv6 equivalents.
 * 2. `permissions.net.localLoopback` (Desktop `trusted` ONLY):
 *    - Explicit integer ports (`1024..65535`) or profile-resolved named targets (no wildcards).
 *    - Normalizes `localhost` -> `127.0.0.1` literal.
 *    - ZERO redirects (`MAX_LOOPBACK_REDIRECTS = 0`).
 *    - Strictly omitted / denied on Remote Web.
 */

const { TRUST_LEVELS, CORE_ERROR_CODES, NET_CHANNELS } = require('./domain-enums');

// Capture JS & WHATWG URL primordials at module load so shared World 998 prototype/global tampering
// cannot bypass httpsHosts/secretHeaders policy gates, and browsers without URL.parse remain supported.
const _URL = typeof URL === 'function' ? URL : null;
const _Headers = typeof Headers === 'function' ? Headers : null;
const _HeadersForEach = _Headers ? Function.prototype.call.bind(_Headers.prototype.forEach) : null;
const _urlGetters = _URL
  ? {
      href: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'href').get),
      origin: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'origin').get),
      protocol: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'protocol').get),
      username: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'username').get),
      password: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'password').get),
      hostname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'hostname').get),
      port: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'port').get),
      pathname: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'pathname').get),
      search: Function.prototype.call.bind(Object.getOwnPropertyDescriptor(_URL.prototype, 'search').get),
    }
  : null;
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectKeys = Object.keys;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _Number = Number;
const _NumberIsInteger = Number.isInteger;
const _NumberParseInt = Number.parseInt;
const _NumberToString = Function.prototype.call.bind(Number.prototype.toString);
const _String = String;
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _StringToLowerCase = Function.prototype.call.bind(String.prototype.toLowerCase);
const _StringToUpperCase = Function.prototype.call.bind(String.prototype.toUpperCase);
const _StringStartsWith = Function.prototype.call.bind(String.prototype.startsWith);
const _StringEndsWith = Function.prototype.call.bind(String.prototype.endsWith);
const _StringIncludes = Function.prototype.call.bind(String.prototype.includes);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringCharCodeAt = Function.prototype.call.bind(String.prototype.charCodeAt);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

const FORBIDDEN_URL_BIDI_ZW_RE = /[\u200b-\u200f\u2028-\u202f\u2060-\u206f\ufeff]/;
const IPV4_OCTET_RE = /^\d{1,3}$/;
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/;

const MAX_FQDN_LENGTH = 253;
const MAX_URL_LENGTH = 8192;
const MAX_NET_POLICY_ARRAY_ITEMS = 256;
const MAX_NET_HEADER_ENTRIES = 256;
const PUBLIC_FQDN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const NAMED_LOOPBACK_TARGET_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const HEADER_NAME_RE = /^[a-z0-9-]+$/i;
const HEADER_CTRL_RE = /[\x00-\x08\x0a-\x1f\x7f]/;
const MAX_HTTPS_REDIRECTS = 3;
const MAX_LOOPBACK_REDIRECTS = 0;

const FORBIDDEN_INTERNAL_SUFFIXES = _ObjectFreeze([
  '.local',
  '.internal',
  '.localhost',
  '.localdomain',
  '.lan',
  '.home',
  '.corp',
  '.intranet',
  '.arpa',
  '.home.arpa',
]);

const FORBIDDEN_REQUEST_HEADERS = _ObjectFreeze([
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'host',
  'keep-alive',
  'origin',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'referer',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-forwarded-for',
  'x-forwarded-host',
  'x-real-ip',
]);
const FORBIDDEN_REQUEST_HEADER_SET = new _Set(FORBIDDEN_REQUEST_HEADERS);

const ALLOWED_METHODS = new _Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const STRICT_URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*$/;

/**
 * Strict Pre-Parse URL syntax gate that rejects control characters (including `\\t`/`\\r`/`\\n`
 * silently stripped by WHATWG URL), Bidi/zero-width characters, backslashes, raw authority `@`
 * (including empty userinfo `https://@host`), `#fragment`, and pathname `;` matrix parameters
 * (while preserving legitimate `;` inside query strings).
 *
 * @param {string} rawUrl
 * @param {{ allowFragment?: boolean, allowMatrixParams?: boolean, allowBackslash?: boolean }} [options={}]
 * @returns {{ ok: boolean, url?: string, reason?: string }}
 */
function validateRawUrlSyntax(rawUrl, options) {
  const allowFragment =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowFragment') ? options.allowFragment === true : false;
  const allowMatrixParams =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowMatrixParams') ? options.allowMatrixParams === true : false;
  const allowBackslash =
    options && typeof options === 'object' && _ObjectHasOwn(options, 'allowBackslash') ? options.allowBackslash === true : false;
  if (typeof rawUrl !== 'string') {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (rawUrl.length > MAX_URL_LENGTH) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_TOO_LONG };
  }
  for (let i = 0; i < rawUrl.length; i += 1) {
    const code = _StringCharCodeAt(rawUrl, i);
    if (code <= 0x1f || code === 0x7f) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
    }
  }
  const trimmed = _StringTrim(rawUrl);
  if (!trimmed) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (_RegExpExec(FORBIDDEN_URL_BIDI_ZW_RE, trimmed) !== null) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  if (!allowBackslash && _StringIndexOf(trimmed, '\\') !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  const hashIdx = _StringIndexOf(trimmed, '#');
  if (!allowFragment && hashIdx !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_FRAGMENT_FORBIDDEN };
  }
  const schemeEnd = _StringIndexOf(trimmed, '://');
  if (schemeEnd <= 0) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  const rawScheme = _StringSlice(trimmed, 0, schemeEnd);
  if (_RegExpExec(STRICT_URL_SCHEME_RE, rawScheme) === null) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  const authStart = schemeEnd + 3;
  if (authStart >= trimmed.length) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  const firstAuthChar = _StringCharCodeAt(trimmed, authStart);
  if (firstAuthChar === 0x2f || firstAuthChar === 0x5c) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_URL_SYNTAX_FORBIDDEN };
  }
  let authEnd = trimmed.length;
  for (let i = authStart; i < trimmed.length; i += 1) {
    const c = _StringCharCodeAt(trimmed, i);
    if (c === 0x2f || c === 0x5c || c === 0x3f || c === 0x23) {
      authEnd = i;
      break;
    }
  }
  const rawAuthority = _StringSlice(trimmed, authStart, authEnd);
  if (!rawAuthority) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (_StringIndexOf(rawAuthority, '@') !== -1) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN };
  }
  if (
    !allowMatrixParams &&
    authEnd < trimmed.length &&
    (_StringCharCodeAt(trimmed, authEnd) === 0x2f || _StringCharCodeAt(trimmed, authEnd) === 0x5c)
  ) {
    const queryIdx = _StringIndexOf(trimmed, '?', authEnd);
    let pathEnd = trimmed.length;
    if (queryIdx !== -1 && queryIdx < pathEnd) pathEnd = queryIdx;
    if (hashIdx !== -1 && hashIdx > authEnd && hashIdx < pathEnd) pathEnd = hashIdx;
    const rawPathname = _StringSlice(trimmed, authEnd, pathEnd);
    if (_StringIndexOf(rawPathname, ';') !== -1) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_URL_MATRIX_FORBIDDEN };
    }
  }
  return { ok: true, url: trimmed };
}

function parseUrlSafe(rawStr) {
  if (!_URL) return null;
  let u;
  try {
    u = new _URL(rawStr);
  } catch (_err) {
    return null;
  }
  return {
    href: _urlGetters.href(u),
    origin: _urlGetters.origin(u),
    protocol: _urlGetters.protocol(u),
    username: _urlGetters.username(u),
    password: _urlGetters.password(u),
    hostname: _urlGetters.hostname(u),
    port: _urlGetters.port(u),
    pathname: _urlGetters.pathname(u),
    search: _urlGetters.search(u),
  };
}

/**
 * Normalizes a hostname string to lowercase without a trailing FQDN dot, returning `''` on invalid inputs.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeHostName(raw) {
  if (typeof raw !== 'string') return '';
  let s = _StringToLowerCase(_StringTrim(raw));
  if (_StringIncludes(s, '..')) return '';
  if (_StringEndsWith(s, '.')) s = _StringSlice(s, 0, -1);
  return s;
}

const MAX_FORBIDDEN_HOSTS = 256;

function isForbiddenHostMatch(host, forbiddenHosts) {
  if (!host) return true;
  if (host === 'localhost') return true;
  for (let i = 0; i < FORBIDDEN_INTERNAL_SUFFIXES.length; i += 1) {
    if (_StringEndsWith(host, FORBIDDEN_INTERNAL_SUFFIXES[i])) return true;
  }
  if (_ArrayIsArray(forbiddenHosts)) {
    if (forbiddenHosts.length > MAX_FORBIDDEN_HOSTS) {
      return true;
    }
    for (let i = 0; i < forbiddenHosts.length; i += 1) {
      if (!_ObjectHasOwn(forbiddenHosts, i)) continue;
      const f = normalizeHostName(forbiddenHosts[i]);
      if (!f) continue;
      if (host === f || _StringEndsWith(host, `.${f}`)) return true;
    }
  }
  return false;
}

/**
 * Checks whether a hostname is a valid public HTTPS FQDN permitted by host network policy.
 *
 * @param {unknown} rawHost
 * @param {{ forbiddenHosts?: string[] }} [opts]
 * @returns {boolean}
 */
function isPublicFqdnHost(rawHost, opts) {
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  const host = normalizeHostName(rawHost);
  if (!host || host.length > MAX_FQDN_LENGTH) return false;
  if (_StringIncludes(host, '*') || _StringIncludes(host, ':') || _StringIncludes(host, '/') || _StringIncludes(host, '@')) {
    return false;
  }
  if (!_RegExpExec(PUBLIC_FQDN_RE, host)) return false;
  if (isForbiddenHostMatch(host, forbiddenHosts)) return false;
  return true;
}

function pushOwnSlot(arr, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(arr, arr.length, desc);
}

function splitLiteralSafe(str, sep) {
  const out = [];
  const s = _String(str || '');
  const sepLen = sep.length;
  let pos = 0;
  const len = s.length;
  while (pos <= len) {
    const idx = _StringIndexOf(s, sep, pos);
    const end = idx === -1 ? len : idx;
    pushOwnSlot(out, _StringSlice(s, pos, end));
    if (idx === -1) break;
    pos = idx + sepLen;
  }
  return out;
}

function parseIpv4Octets(ip) {
  const parts = splitLiteralSafe(_StringTrim(_String(ip || '')), '.');
  if (parts.length !== 4) return null;
  const out = [];
  for (let i = 0; i < 4; i += 1) {
    if (_RegExpExec(IPV4_OCTET_RE, parts[i]) === null) return null;
    if (parts[i].length > 1 && _StringCharCodeAt(parts[i], 0) === 0x30) return null;
    const n = _Number(parts[i]);
    if (!_NumberIsInteger(n) || n < 0 || n > 255) return null;
    pushOwnSlot(out, n);
  }
  return out;
}

function isPrivateOrReservedIpv4Octets(octets) {
  if (!octets || octets.length !== 4) return true;
  const a = octets[0];
  const b = octets[1];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 127) return true; // 127.0.0.0/8 (Loopback)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (Link-local & Cloud IMDS 169.254.169.254)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 192 && b === 0 && (octets[2] === 0 || octets[2] === 2)) return true; // IETF / TEST-NET-1
  if (a === 192 && b === 88 && octets[2] === 99) return true; // 192.88.99.0/24 (6to4 Relay Anycast, RFC 7526)
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmarking
  if (a === 198 && b === 51 && octets[2] === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && octets[2] === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // Multicast & Reserved (224.0.0.0/4, 240.0.0.0/4, broadcast)
  return false;
}

function expandIpv6Groups(rawIp) {
  let ip = _StringToLowerCase(_StringTrim(_String(rawIp || '')));
  if (ip.length >= 2 && _StringCharCodeAt(ip, 0) === 0x5b && _StringCharCodeAt(ip, ip.length - 1) === 0x5d) {
    ip = _StringSlice(ip, 1, -1);
  }
  const zoneIdx = _StringIndexOf(ip, '%');
  if (zoneIdx !== -1) ip = _StringSlice(ip, 0, zoneIdx);
  if (_StringIndexOf(ip, ':') === -1) return null;

  // Handle embedded IPv4 tail (e.g. ::ffff:127.0.0.1)
  let lastColon = -1;
  for (let i = ip.length - 1; i >= 0; i -= 1) {
    if (_StringCharCodeAt(ip, i) === 0x3a) {
      lastColon = i;
      break;
    }
  }
  const tail = _StringSlice(ip, lastColon + 1);
  if (_StringIndexOf(tail, '.') !== -1) {
    const v4 = parseIpv4Octets(tail);
    if (!v4) return null;
    const hi = _NumberToString((v4[0] << 8) | v4[1], 16);
    const lo = _NumberToString((v4[2] << 8) | v4[3], 16);
    ip = `${_StringSlice(ip, 0, lastColon)}:${hi}:${lo}`;
  }

  const halves = splitLiteralSafe(ip, '::');
  if (halves.length > 2) return null;
  const left = halves[0] ? splitLiteralSafe(halves[0], ':') : [];
  const right = halves.length === 2 && halves[1] ? splitLiteralSafe(halves[1], ':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if ((halves.length === 2 && missing < 1) || (halves.length === 1 && left.length !== 8)) return null;

  const groups = [];
  for (let i = 0; i < left.length; i += 1) pushOwnSlot(groups, left[i]);
  for (let i = 0; i < missing; i += 1) pushOwnSlot(groups, '0');
  for (let i = 0; i < right.length; i += 1) pushOwnSlot(groups, right[i]);
  if (groups.length !== 8) return null;
  const nums = [];
  for (let i = 0; i < 8; i += 1) {
    if (_RegExpExec(IPV6_GROUP_RE, groups[i]) === null) return null;
    pushOwnSlot(nums, _NumberParseInt(groups[i], 16));
  }
  return nums;
}

/**
 * Returns `true` if the IP address is private, loopback, link-local, IMDS, multicast,
 * reserved, IPv4-mapped/translated IPv6, NAT64, or unparseable (fail-closed).
 *
 * @param {unknown} rawIp
 * @returns {boolean}
 */
function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const trimmed = _StringTrim(rawIp);
  if (!trimmed) return true;
  const v4 = parseIpv4Octets(trimmed);
  if (v4) {
    return isPrivateOrReservedIpv4Octets(v4);
  }
  const v6 = expandIpv6Groups(trimmed);
  if (!v6) return true; // Fail-closed on unparseable IP

  const allZeroPrefix6 = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0;
  // Unspecified :: and Loopback ::1
  if (allZeroPrefix6 && v6[5] === 0 && v6[6] === 0 && (v6[7] === 0 || v6[7] === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96, IPv4-compatible ::/96, RFC 2765 ::ffff:0:0:0/96, or NAT64 64:ff9b::/96
  // Unconditionally blocked (v4.1.0 SSRF hardening) to eliminate dual-stack / NAT64 bypass vectors.
  const isV4Mapped = allZeroPrefix6 && (v6[5] === 0xffff || v6[5] === 0);
  const isV4Translated = v6[0] === 0 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0 && v6[4] === 0xffff && v6[5] === 0;
  const isNat64 = v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0 && v6[3] === 0 && v6[4] === 0 && v6[5] === 0;
  if (isV4Mapped || isV4Translated || isNat64) {
    return true;
  }
  // RFC 8215 Local-Use NAT64 64:ff9b:1::/48
  if (v6[0] === 0x0064 && v6[1] === 0xff9b && v6[2] === 0x0001) return true;
  // RFC 4291 / IANA Reserved 0000::/8 (e.g., 0000:0001::1 outside ::/96)
  if ((v6[0] & 0xff00) === 0x0000) return true;
  // RFC 6666 Discard-Only 100::/64
  if (v6[0] === 0x0100 && v6[1] === 0 && v6[2] === 0 && v6[3] === 0) return true;
  // 6to4 2002::/16 (always block to prevent tunneled SSRF)
  if (v6[0] === 0x2002) return true;
  // Teredo 2001:0000::/32
  if (v6[0] === 0x2001 && v6[1] === 0x0000) return true;
  // Benchmarking 2001:2::/48 (RFC 5180)
  if (v6[0] === 0x2001 && v6[1] === 0x0002 && v6[2] === 0x0000) return true;
  // ORCHID 2001:10::/28 (RFC 4843) & ORCHIDv2 2001:20::/28 (RFC 7343)
  if (v6[0] === 0x2001 && ((v6[1] & 0xfff0) === 0x0010 || (v6[1] & 0xfff0) === 0x0020)) return true;
  // Unique Local fc00::/7
  if ((v6[0] & 0xfe00) === 0xfc00) return true;
  // Link-Local fe80::/10
  if ((v6[0] & 0xffc0) === 0xfe80) return true;
  // Site-Local (deprecated) fec0::/10
  if ((v6[0] & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((v6[0] & 0xff00) === 0xff00) return true;
  // Documentation 2001:db8::/32 (RFC 3849) & 3fff::/20 (RFC 9637)
  if (v6[0] === 0x2001 && v6[1] === 0x0db8) return true;
  if (v6[0] === 0x3fff && (v6[1] & 0xf000) === 0x0000) return true;
  return false;
}

/**
 * Parses a single `permissions.net.localLoopback` entry into a port or named target descriptor.
 *
 * @param {unknown} entry
 * @returns {{ kind: 'port', port: number } | { kind: 'named', name: string } | null}
 */
function normalizeLoopbackTarget(entry) {
  if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
    return { kind: 'port', port: entry };
  }
  if (typeof entry === 'string') {
    const trimmed = _StringTrim(entry);
    if (_RegExpExec(NAMED_LOOPBACK_TARGET_RE, trimmed) !== null) {
      return { kind: 'named', name: trimmed };
    }
  }
  return null;
}

function safeToString(val) {
  if (typeof val === 'string') return val;
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return _String(val);
  try {
    return _String(val);
  } catch (_err) {
    return '[object Object]';
  }
}

/**
 * Validates and normalizes a manifest `permissions.net` policy declaration.
 *
 * @param {Record<string, unknown> | null | undefined} netPerm
 * @param {{ trustLevel?: 'restricted' | 'trusted', forbiddenHosts?: string[] }} [opts]
 * @returns {{ ok: boolean, httpsHosts?: string[], localLoopback?: Array<number | string>, userApprovedHttps?: boolean, reason?: string, errors?: string[] }}
 */
function validateNetPermissions(netPerm, opts) {
  const trustLevel =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'trustLevel')
      ? opts.trustLevel
      : TRUST_LEVELS.RESTRICTED;
  const forbiddenHosts =
    opts && typeof opts === 'object' && _ObjectHasOwn(opts, 'forbiddenHosts') ? opts.forbiddenHosts : [];
  if (netPerm === null || netPerm === undefined) {
    return { ok: true, httpsHosts: [], localLoopback: [], userApprovedHttps: false };
  }
  if (typeof netPerm !== 'object' || _ArrayIsArray(netPerm)) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors: ['permissions.net must be an object'] };
  }
  const errors = [];
  const httpsHosts = [];
  const seenHosts = new _Set();
  const rawHttpsHosts = _ObjectHasOwn(netPerm, 'httpsHosts') ? netPerm.httpsHosts : undefined;
  if (rawHttpsHosts !== undefined) {
    if (!_ArrayIsArray(rawHttpsHosts)) {
      pushOwnSlot(errors, 'permissions.net.httpsHosts must be an array');
    } else if (rawHttpsHosts.length > MAX_NET_POLICY_ARRAY_ITEMS) {
      pushOwnSlot(errors, `permissions.net.httpsHosts exceeds maximum allowed entries (${MAX_NET_POLICY_ARRAY_ITEMS})`);
    } else {
      for (let i = 0; i < rawHttpsHosts.length; i += 1) {
        const raw = _ObjectHasOwn(rawHttpsHosts, i) ? rawHttpsHosts[i] : undefined;
        if (!isPublicFqdnHost(raw, { forbiddenHosts })) {
          pushOwnSlot(errors, `Invalid or forbidden httpsHost "${safeToString(raw)}"`);
        } else {
          const norm = normalizeHostName(raw);
          if (!_SetHas(seenHosts, norm)) {
            _SetAdd(seenHosts, norm);
            pushOwnSlot(httpsHosts, norm);
          }
        }
      }
    }
  }

  let userApprovedHttps = false;
  const rawUserApproved = _ObjectHasOwn(netPerm, 'userApprovedHttps') ? netPerm.userApprovedHttps : undefined;
  if (rawUserApproved !== undefined) {
    if (typeof rawUserApproved !== 'boolean') {
      pushOwnSlot(errors, 'permissions.net.userApprovedHttps must be a boolean');
    } else {
      userApprovedHttps = rawUserApproved;
    }
  }

  const localLoopback = [];
  const seenLoopback = new _Set();
  const rawLocalLoopback = _ObjectHasOwn(netPerm, 'localLoopback') ? netPerm.localLoopback : undefined;
  if (rawLocalLoopback !== undefined) {
    if (!_ArrayIsArray(rawLocalLoopback)) {
      pushOwnSlot(errors, 'permissions.net.localLoopback must be an array');
    } else {
      if (rawLocalLoopback.length > 0 && trustLevel !== TRUST_LEVELS.TRUSTED) {
        return {
          ok: false,
          reason: CORE_ERROR_CODES.RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN,
          errors: ['permissions.net.localLoopback requires trustLevel: "trusted" and Desktop host trust approval'],
        };
      }
      if (rawLocalLoopback.length > MAX_NET_POLICY_ARRAY_ITEMS) {
        pushOwnSlot(errors, `permissions.net.localLoopback exceeds maximum allowed entries (${MAX_NET_POLICY_ARRAY_ITEMS})`);
      } else {
        for (let i = 0; i < rawLocalLoopback.length; i += 1) {
          const item = _ObjectHasOwn(rawLocalLoopback, i) ? rawLocalLoopback[i] : undefined;
          const parsed = normalizeLoopbackTarget(item);
          if (!parsed) {
            pushOwnSlot(errors, `Invalid localLoopback target "${safeToString(item)}" (must be port 1024..65535 or named target)`);
          } else {
            const key = parsed.kind === 'port' ? `port:${parsed.port}` : `named:${parsed.name}`;
            if (!_SetHas(seenLoopback, key)) {
              _SetAdd(seenLoopback, key);
              pushOwnSlot(localLoopback, parsed.kind === 'port' ? parsed.port : parsed.name);
            }
          }
        }
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_INVALID_NET_PERMISSIONS', errors };
  }
  return { ok: true, httpsHosts, localLoopback, userApprovedHttps };
}

/**
 * Sanitizes outbound HTTP request headers (plain object, entry tuples, or WHATWG `Headers`)
 * into a null-prototype map, stripping forbidden headers and control-character values.
 *
 * @param {Headers | Array<[string, unknown]> | Record<string, unknown> | null | undefined} rawHeaders
 * @returns {Record<string, string>}
 */
function sanitizeNetHeaders(rawHeaders) {
  const clean = _ObjectCreate(null);
  if (!rawHeaders || typeof rawHeaders !== 'object') return clean;
  let entries = null;
  if (_HeadersForEach) {
    const headerPairs = [];
    let isHeadersInstance;
    try {
      _HeadersForEach(rawHeaders, (val, key) => {
        pushOwnSlot(headerPairs, [key, val]);
      });
      isHeadersInstance = true;
    } catch (_notHeaders) {
      isHeadersInstance = false;
    }
    if (isHeadersInstance) {
      entries = headerPairs;
    }
  }
  if (entries === null) {
    if (_ArrayIsArray(rawHeaders)) {
      if (rawHeaders.length > MAX_NET_HEADER_ENTRIES) {
        return clean;
      }
      entries = rawHeaders;
    } else {
      const objKeys = _ObjectKeys(rawHeaders);
      const bounded = [];
      const limit = objKeys.length < MAX_NET_HEADER_ENTRIES ? objKeys.length : MAX_NET_HEADER_ENTRIES;
      for (let i = 0; i < limit; i += 1) {
        const k = objKeys[i];
        if (_ObjectHasOwn(rawHeaders, k)) {
          pushOwnSlot(bounded, [k, rawHeaders[k]]);
        }
      }
      entries = bounded;
    }
  }
  const entryLimit = entries.length < MAX_NET_HEADER_ENTRIES ? entries.length : MAX_NET_HEADER_ENTRIES;
  for (let i = 0; i < entryLimit; i += 1) {
    if (!_ObjectHasOwn(entries, i)) continue;
    const pair = entries[i];
    if (!_ArrayIsArray(pair) || pair.length < 2) continue;
    const rawNameField = _ObjectHasOwn(pair, 0) ? pair[0] : '';
    if (typeof rawNameField !== 'string') continue;
    const rawName = _StringTrim(rawNameField);
    const lower = _StringToLowerCase(rawName);
    if (!rawName || !_RegExpExec(HEADER_NAME_RE, rawName)) continue;
    if (
      _SetHas(FORBIDDEN_REQUEST_HEADER_SET, lower) ||
      _StringStartsWith(lower, 'sec-fetch-') ||
      _StringStartsWith(lower, 'proxy-') ||
      _StringStartsWith(lower, 'x-addon-host-')
    ) {
      continue;
    }
    const valField = _ObjectHasOwn(pair, 1) ? pair[1] : undefined;
    let rawVal;
    if (valField === undefined || valField === null) {
      rawVal = '';
    } else if (typeof valField === 'string' || typeof valField === 'number' || typeof valField === 'boolean' || typeof valField === 'bigint') {
      rawVal = _String(valField);
    } else {
      try {
        rawVal = _String(valField);
      } catch (_err) {
        continue;
      }
    }
    if (_RegExpExec(HEADER_CTRL_RE, rawVal)) continue;
    let hasNonByteChar = false;
    for (let ci = 0; ci < rawVal.length; ci += 1) {
      if (_StringCharCodeAt(rawVal, ci) > 0xff) {
        hasNonByteChar = true;
        break;
      }
    }
    if (hasNonByteChar) continue;
    const desc = _ObjectCreate(null);
    desc.value = rawVal;
    desc.enumerable = true;
    desc.writable = true;
    desc.configurable = true;
    _ObjectDefineProperty(clean, rawName, desc);
  }
  return clean;
}

/**
 * Classifies and authorizes a single `net.fetch(url, init)` target against a plugin's
 * validated dual-key net policy.
 *
 * @param {string} rawUrl
 * @param {Record<string, unknown>} [init={}]
 * @param {{
 *   httpsHosts?: string[],
 *   localLoopback?: Array<number|string>,
 *   namedLoopbackPorts?: Record<string, number>,
 *   dynamicLoopbackPorts?: number[],
 *   forbiddenHosts?: string[],
 *   allowLoopback?: boolean,
 * }} [policy={}]
 * @returns {Record<string, unknown>}
 */
function evaluateNetRequest(rawUrl, init = {}, policy = {}) {
  const syntaxCheck = validateRawUrlSyntax(rawUrl);
  if (!syntaxCheck.ok) {
    return { ok: false, reason: syntaxCheck.reason };
  }
  const parsed = parseUrlSafe(syntaxCheck.url);
  if (!parsed) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_INVALID_URL };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_CREDENTIALS_IN_URL_FORBIDDEN };
  }

  const rawInit = init && typeof init === 'object' ? init : null;
  const rawPolicy = policy && typeof policy === 'object' ? policy : null;
  const initMethod = rawInit && _ObjectHasOwn(rawInit, 'method') ? rawInit.method : null;
  if (initMethod !== null && initMethod !== undefined && typeof initMethod !== 'string') {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_METHOD_FORBIDDEN}:INVALID` };
  }
  const method = _StringToUpperCase(_StringTrim(initMethod || 'GET'));
  if (!_SetHas(ALLOWED_METHODS, method)) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_METHOD_FORBIDDEN}:${method}` };
  }

  const initHeaders = rawInit && _ObjectHasOwn(rawInit, 'headers') ? rawInit.headers : null;
  const headers = sanitizeNetHeaders(initHeaders);
  const rawParsedHostname = parsed.hostname;
  const rawHost = normalizeHostName(rawParsedHostname);
  const isLoopbackHost = rawHost === 'localhost' || rawHost === '127.0.0.1' || rawHost === '[::1]' || rawHost === '::1';

  if (isLoopbackHost) {
    const allowLoopback = rawPolicy && _ObjectHasOwn(rawPolicy, 'allowLoopback') ? rawPolicy.allowLoopback === true : false;
    if (!allowLoopback) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_LOOPBACK_NOT_SUPPORTED };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, reason: CORE_ERROR_CODES.NET_SCHEME_FORBIDDEN };
    }
    const defaultPort = parsed.protocol === 'https:' ? 443 : 80;
    const explicitPort = parsed.port ? _Number(parsed.port) : defaultPort;
    if (!_NumberIsInteger(explicitPort) || explicitPort < 1024 || explicitPort > 65535) {
      return { ok: false, reason: CORE_ERROR_CODES.NET_LOOPBACK_PORT_FORBIDDEN };
    }
    const allowedPorts = new _Set();
    const rawDeclared = rawPolicy && _ObjectHasOwn(rawPolicy, 'localLoopback') ? rawPolicy.localLoopback : null;
    const declared = _ArrayIsArray(rawDeclared) ? rawDeclared : [];
    const rawNamedMap = rawPolicy && _ObjectHasOwn(rawPolicy, 'namedLoopbackPorts') ? rawPolicy.namedLoopbackPorts : null;
    const namedMap = rawNamedMap && typeof rawNamedMap === 'object' ? rawNamedMap : {};
    let hasNamedTarget = false;
    const declaredLimit = declared.length < MAX_NET_POLICY_ARRAY_ITEMS ? declared.length : MAX_NET_POLICY_ARRAY_ITEMS;
    for (let i = 0; i < declaredLimit; i += 1) {
      if (!_ObjectHasOwn(declared, i)) continue;
      const entry = declared[i];
      if (typeof entry === 'number' && _NumberIsInteger(entry) && entry >= 1024 && entry <= 65535) {
        _SetAdd(allowedPorts, entry);
      } else if (typeof entry === 'string') {
        hasNamedTarget = true;
        if (_ObjectHasOwn(namedMap, entry)) {
          const resolvedPort = _Number(namedMap[entry]);
          if (_NumberIsInteger(resolvedPort) && resolvedPort >= 1024 && resolvedPort <= 65535) {
            _SetAdd(allowedPorts, resolvedPort);
          }
        }
      }
    }
    const rawDynPorts = rawPolicy && _ObjectHasOwn(rawPolicy, 'dynamicLoopbackPorts') ? rawPolicy.dynamicLoopbackPorts : null;
    if (hasNamedTarget && _ArrayIsArray(rawDynPorts)) {
      const dynLimit = rawDynPorts.length < MAX_NET_POLICY_ARRAY_ITEMS ? rawDynPorts.length : MAX_NET_POLICY_ARRAY_ITEMS;
      for (let i = 0; i < dynLimit; i += 1) {
        if (!_ObjectHasOwn(rawDynPorts, i)) continue;
        const dynPort = _Number(rawDynPorts[i]);
        if (_NumberIsInteger(dynPort) && dynPort >= 1024 && dynPort <= 65535) {
          _SetAdd(allowedPorts, dynPort);
        }
      }
    }
    if (!_SetHas(allowedPorts, explicitPort)) {
      return { ok: false, reason: `${CORE_ERROR_CODES.NET_LOOPBACK_PORT_NOT_ALLOWED}:${explicitPort}` };
    }
    // Always normalize localhost / ::1 -> 127.0.0.1 literal, 0 redirects
    const normalizedUrl = `${parsed.protocol}//127.0.0.1:${explicitPort}${parsed.pathname}${parsed.search}`;
    return {
      ok: true,
      channel: NET_CHANNELS.LOCAL_LOOPBACK,
      method,
      url: normalizedUrl,
      hostname: '127.0.0.1',
      port: explicitPort,
      protocol: parsed.protocol,
      path: `${parsed.pathname}${parsed.search}`,
      headers,
      maxRedirects: MAX_LOOPBACK_REDIRECTS,
      credentials: 'omit',
    };
  }

  // Public HTTPS FQDN channel
  if (parsed.protocol !== 'https:') {
    return { ok: false, reason: CORE_ERROR_CODES.NET_HTTPS_REQUIRED };
  }
  const port = parsed.port ? _Number(parsed.port) : 443;
  if (!_NumberIsInteger(port) || port !== 443) {
    return { ok: false, reason: CORE_ERROR_CODES.NET_NON_STANDARD_HTTPS_PORT_FORBIDDEN };
  }
  const rawForbidden = rawPolicy && _ObjectHasOwn(rawPolicy, 'forbiddenHosts') ? rawPolicy.forbiddenHosts : null;
  const forbiddenHosts = _ArrayIsArray(rawForbidden) ? rawForbidden : [];
  if (!rawHost || !isPublicFqdnHost(rawParsedHostname, { forbiddenHosts })) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_HOST_FORBIDDEN}:${rawHost || _StringToLowerCase(_StringTrim(_String(rawParsedHostname || '')))}` };
  }
  const allowSet = new _Set();
  const rawHttpsPolicy = rawPolicy && _ObjectHasOwn(rawPolicy, 'httpsHosts') ? rawPolicy.httpsHosts : null;
  const rawHttpsHosts = _ArrayIsArray(rawHttpsPolicy) ? rawHttpsPolicy : [];
  const httpsLimit = rawHttpsHosts.length < MAX_NET_POLICY_ARRAY_ITEMS ? rawHttpsHosts.length : MAX_NET_POLICY_ARRAY_ITEMS;
  for (let i = 0; i < httpsLimit; i += 1) {
    if (!_ObjectHasOwn(rawHttpsHosts, i)) continue;
    const normAllowed = normalizeHostName(rawHttpsHosts[i]);
    if (normAllowed) _SetAdd(allowSet, normAllowed);
  }
  if (!_SetHas(allowSet, rawHost)) {
    return { ok: false, reason: `${CORE_ERROR_CODES.NET_HOST_NOT_ALLOWED}:${rawHost}` };
  }

  return {
    ok: true,
    channel: NET_CHANNELS.HTTPS,
    method,
    url: `https://${rawHost}${parsed.pathname}${parsed.search}`,
    hostname: rawHost,
    port: 443,
    protocol: 'https:',
    path: `${parsed.pathname}${parsed.search}`,
    headers,
    maxRedirects: MAX_HTTPS_REDIRECTS,
    credentials: 'omit',
  };
}

const _RegExpCtor = RegExp;

const netPolicyExports = {
  MAX_FQDN_LENGTH,
  MAX_HTTPS_REDIRECTS,
  MAX_LOOPBACK_REDIRECTS,
  FORBIDDEN_INTERNAL_SUFFIXES,
  FORBIDDEN_REQUEST_HEADERS,
  validateRawUrlSyntax,
  normalizeHostName,
  isPublicFqdnHost,
  isPrivateOrReservedIp,
  normalizeLoopbackTarget,
  validateNetPermissions,
  sanitizeNetHeaders,
  evaluateNetRequest,
};

_ObjectDefineProperty(netPolicyExports, 'PUBLIC_FQDN_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(PUBLIC_FQDN_RE.source, PUBLIC_FQDN_RE.flags);
  },
});
_ObjectDefineProperty(netPolicyExports, 'NAMED_LOOPBACK_TARGET_RE', {
  enumerable: true,
  get() {
    return new _RegExpCtor(NAMED_LOOPBACK_TARGET_RE.source, NAMED_LOOPBACK_TARGET_RE.flags);
  },
});

module.exports = netPolicyExports;
