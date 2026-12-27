'use strict';

/**
 * Generic Main-Process Post-Write Loopback ConnectRPC Runner (Zero Dependencies).
 *
 * Vendor-independent: all host-specific module names, getter names, CSRF header names,
 * and RPC paths are declared purely as JSON data inside the HostProfile's configScope
 * `postWriteRpc` descriptor. Never exposes ports, tokens, or raw responses to renderers.
 */

const http = require('node:http');
const https = require('node:https');
const path = require('node:path');
const { parseSafeJson } = require('../shared/safe-json');
const { FORBIDDEN_REQUEST_HEADERS, validateRawUrlSyntax } = require('../../core/net-policy');

const DEFAULT_TIMEOUT_MS = 8000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30000;
const MAX_RESPONSE_BYTES = 262144;
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const SAFE_RPC_PATH_RE = /^\/[A-Za-z0-9._/-]+$/;
const SAFE_RPC_METHOD_RE = /^[A-Za-z0-9_]+$/;
const FORBIDDEN_CSRF_HEADERS = new Set([
  ...FORBIDDEN_REQUEST_HEADERS,
  'content-type',
  'expect',
  'accept-encoding',
  'connect-protocol-version',
  'x-addon-host-internal',
]);
const FORBIDDEN_CSRF_HEADER_PREFIXES = Object.freeze(['sec-fetch-', 'proxy-', 'x-addon-host-']);

function isForbiddenCsrfHeader(name) {
  if (FORBIDDEN_CSRF_HEADERS.has(name)) return true;
  return FORBIDDEN_CSRF_HEADER_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function toClosedErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

function clampTimeoutMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(n)));
}

function isNonEmptyStringArray(arr) {
  if (!Array.isArray(arr) || arr.length === 0) return false;
  for (let i = 0; i < arr.length; i += 1) {
    if (!Object.hasOwn(arr, i) || typeof arr[i] !== 'string' || arr[i].length === 0) {
      return false;
    }
  }
  return true;
}

function deriveBaseUrlGettersFromPortFns(portFns) {
  const out = [];
  for (const name of portFns) {
    if (typeof name === 'string' && name.length > 4 && name.endsWith('Port')) {
      const derived = `${name.slice(0, -4)}BaseUrl`;
      if (!out.includes(derived)) out.push(derived);
    }
  }
  return out;
}

function normalizeRpcProtocol(raw) {
  if (raw === undefined) return 'https:';
  if (raw === 'http:' || raw === 'https:') return raw;
  return '';
}

/**
 * Normalizes a loopback hostname, stripping brackets only for the IPv6 `::1` literal.
 *
 * @param {unknown} raw
 * @returns {string}
 */
function normalizeLoopbackHost(raw) {
  if (typeof raw !== 'string') return '';
  const lower = raw.trim().toLowerCase();
  if (lower.startsWith('[') && lower.endsWith(']')) {
    const inner = lower.slice(1, -1);
    return inner === '::1' ? '::1' : '';
  }
  return lower;
}

/**
 * Parses and validates a loopback HTTP/HTTPS base URL returned by a host module getter.
 *
 * @param {unknown} rawUrl
 * @returns {{ protocol: string, hostname: string, port: number } | null}
 */
function parseLoopbackBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const syntax = validateRawUrlSyntax(rawUrl);
  if (!syntax.ok) return null;
  const trimmed = syntax.url;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;
  const hostname = normalizeLoopbackHost(parsed.hostname);
  if (!ALLOWED_LOOPBACK_HOSTS.has(hostname)) return null;
  let port = 0;
  if (parsed.port) {
    port = Number(parsed.port);
  } else if (parsed.protocol === 'http:' && /:80\/?$/.test(trimmed)) {
    port = 80;
  } else if (parsed.protocol === 'https:' && /:443\/?$/.test(trimmed)) {
    port = 443;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { protocol: parsed.protocol, hostname, port };
}

function ownProp(obj, key) {
  return obj && (typeof obj === 'object' || typeof obj === 'function') && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function resolveMainFilename(deps) {
  const mf = ownProp(deps, 'mainFilename');
  if (mf !== undefined) return mf;
  if (require.main && typeof require.main.filename === 'string') return require.main.filename;
  return '';
}

/**
 * Validates post write rpc spec.
 *
 * @param {Record<string, unknown>} spec
 * @returns {Record<string, unknown> | null}
 */
function validatePostWriteRpcSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const kind = ownProp(spec, 'kind');
  if (kind !== undefined && kind !== 'loopback-connect-rpc') return null;
  const rawProtocol = ownProp(spec, 'protocol');
  const protocol = normalizeRpcProtocol(rawProtocol);
  const rawHostVal = ownProp(spec, 'hostname');
  const rawHost = rawHostVal === undefined ? '127.0.0.1' : rawHostVal;
  const hostname = normalizeLoopbackHost(rawHost);
  const rawRpcPath = ownProp(spec, 'rpcPath');
  const rpcPath = typeof rawRpcPath === 'string' ? rawRpcPath : '';
  const rawCsrfHeader = ownProp(spec, 'csrfHeader');
  const csrfHeader = typeof rawCsrfHeader === 'string' ? rawCsrfHeader.trim().toLowerCase() : '';
  if (!protocol || !ALLOWED_LOOPBACK_HOSTS.has(hostname)) return null;
  if (
    !SAFE_RPC_PATH_RE.test(rpcPath) ||
    rpcPath.includes('..') ||
    rpcPath.includes('//') ||
    !SAFE_HEADER_NAME_RE.test(csrfHeader) ||
    isForbiddenCsrfHeader(csrfHeader)
  ) {
    return null;
  }
  const modules = ownProp(spec, 'modules') || ownProp(spec, 'moduleSiblingNames');
  const rawBaseUrlFns = ownProp(spec, 'baseUrlFns');
  const rawBaseUrlGetters = ownProp(spec, 'baseUrlGetters');
  const hasBaseUrlFns = rawBaseUrlFns !== undefined || rawBaseUrlGetters !== undefined;
  const baseUrlFns = rawBaseUrlFns !== undefined ? rawBaseUrlFns : rawBaseUrlGetters;
  const rawPortFns = ownProp(spec, 'portFns');
  const rawPortGetters = ownProp(spec, 'portGetters');
  const hasPortFns = rawPortFns !== undefined || rawPortGetters !== undefined;
  const portFns = rawPortFns !== undefined ? rawPortFns : rawPortGetters;
  const csrfFns = ownProp(spec, 'csrfFns') || ownProp(spec, 'csrfGetters');
  if (!isNonEmptyStringArray(modules) || !isNonEmptyStringArray(csrfFns)) return null;
  if (hasBaseUrlFns && !isNonEmptyStringArray(baseUrlFns)) return null;
  if (hasPortFns && !isNonEmptyStringArray(portFns)) return null;
  if (!hasBaseUrlFns && !hasPortFns) return null;
  let resolvedBaseUrlGetters = [];
  if (hasBaseUrlFns) {
    resolvedBaseUrlGetters = baseUrlFns;
  } else if (rawProtocol === undefined && hasPortFns) {
    resolvedBaseUrlGetters = deriveBaseUrlGettersFromPortFns(portFns);
  }
  const rawBody = ownProp(spec, 'body');
  const rawTimeout = ownProp(spec, 'timeoutMs');
  return {
    protocol,
    hostname,
    rpcPath,
    csrfHeader,
    moduleSiblingNames: modules,
    baseUrlGetters: resolvedBaseUrlGetters,
    portGetters: hasPortFns ? portFns : [],
    csrfGetters: csrfFns,
    body: rawBody && typeof rawBody === 'object' && !Array.isArray(rawBody) ? rawBody : {},
    timeoutMs: clampTimeoutMs(rawTimeout),
    allowSelfSignedLoopback: !(Object.hasOwn(spec, 'allowSelfSignedLoopback') && spec.allowSelfSignedLoopback === false),
  };
}

function findExportFunction(exportsObj, names) {
  if (!exportsObj || (typeof exportsObj !== 'object' && typeof exportsObj !== 'function')) return null;
  for (const name of names) {
    if (Object.hasOwn(exportsObj, name) && typeof exportsObj[name] === 'function') {
      return exportsObj[name];
    }
  }
  return null;
}

function pathMatchesSibling(modulePath, siblingName, mainDir) {
  if (typeof modulePath !== 'string' || !modulePath) return false;
  const normBase = path.basename(modulePath).toLowerCase();
  if (normBase !== siblingName.toLowerCase()) return false;
  if (!mainDir) return true;
  const normDir = path.dirname(modulePath).toLowerCase();
  return normDir === mainDir.toLowerCase();
}

function matchHostModuleExports(exportsObj, validSpec) {
  const baseUrlFn =
    Array.isArray(validSpec.baseUrlGetters) && validSpec.baseUrlGetters.length > 0
      ? findExportFunction(exportsObj, validSpec.baseUrlGetters)
      : null;
  const portFn =
    Array.isArray(validSpec.portGetters) && validSpec.portGetters.length > 0
      ? findExportFunction(exportsObj, validSpec.portGetters)
      : null;
  const csrfFn = findExportFunction(exportsObj, validSpec.csrfGetters);
  if ((baseUrlFn || portFn) && csrfFn) {
    return { baseUrlFn, portFn, csrfFn };
  }
  return null;
}

/**
 * Resolves cached host module.
 *
 * @param {Record<string, unknown>} validSpec
 * @param {unknown} requireCache
 * @param {string} mainFilename
 * @returns {Record<string, unknown> | null}
 */
function resolveCachedHostModule(validSpec, requireCache, mainFilename) {
  if (!requireCache || typeof requireCache !== 'object') return null;
  const entries = Object.entries(requireCache);
  const mainDir = typeof mainFilename === 'string' && mainFilename ? path.dirname(mainFilename) : '';

  const dirFilters = mainDir ? [mainDir] : [''];
  for (const dirFilter of dirFilters) {
    for (const siblingName of validSpec.moduleSiblingNames) {
      for (const [modPath, mod] of entries) {
        if (!mod || !Object.hasOwn(mod, 'exports') || !pathMatchesSibling(modPath, siblingName, dirFilter)) continue;
        const matched = matchHostModuleExports(mod.exports, validSpec);
        if (matched) return matched;
      }
    }
  }
  return null;
}

function readLoopbackCredentials(resolved, validSpec, recordDiag) {
  let csrfToken = '';
  try {
    const rawToken = resolved.csrfFn();
    csrfToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  } catch (err) {
    recordDiag('warn', 'POST_WRITE_RPC_CSRF_ERR', toClosedErrCode(err, 'ERR_CSRF_READ_FAILED'));
    return null;
  }
  if (!csrfToken) return null;

  if (typeof resolved.baseUrlFn === 'function') {
    let rawBaseUrl;
    try {
      rawBaseUrl = resolved.baseUrlFn();
    } catch (err) {
      recordDiag('warn', 'POST_WRITE_RPC_BASEURL_ERR', toClosedErrCode(err, 'ERR_BASEURL_READ_FAILED'));
      return null;
    }
    if (rawBaseUrl !== null && rawBaseUrl !== undefined && rawBaseUrl !== '') {
      if (typeof rawBaseUrl !== 'string') return null;
      const endpoint = parseLoopbackBaseUrl(rawBaseUrl);
      if (!endpoint) return null;
      return { protocol: endpoint.protocol, hostname: endpoint.hostname, port: endpoint.port, csrfToken };
    }
  }

  if (typeof resolved.portFn !== 'function') return null;
  let port = 0;
  try {
    port = Number(resolved.portFn());
  } catch (err) {
    recordDiag('warn', 'POST_WRITE_RPC_PORT_ERR', toClosedErrCode(err, 'ERR_PORT_READ_FAILED'));
    return null;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return null;
  }
  return { protocol: validSpec.protocol, hostname: validSpec.hostname, port, csrfToken };
}

function safeDestroyStream(stream, recordDiag) {
  if (!stream || typeof stream.destroy !== 'function') return;
  try {
    stream.destroy();
  } catch (err) {
    if (typeof recordDiag === 'function') {
      recordDiag('warn', 'POST_WRITE_RPC_DESTROY_ERR', toClosedErrCode(err, 'ERR_STREAM_DESTROY_FAILED'));
    }
  }
}

function parseJsonResponseChunks(chunks, totalBytes, recordDiag) {
  if (totalBytes === 0) return {};
  try {
    const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
    if (!raw) return {};
    const parsed = parseSafeJson(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (typeof recordDiag === 'function') {
        recordDiag('warn', 'POST_WRITE_RPC_JSON_ERR', 'ERR_HOST_RPC_INVALID_JSON');
      }
      return null;
    }
    return parsed;
  } catch (err) {
    if (typeof recordDiag === 'function') {
      recordDiag('warn', 'POST_WRITE_RPC_JSON_ERR', toClosedErrCode(err, 'ERR_HOST_RPC_INVALID_JSON'));
    }
    return null;
  }
}

function attachResponseHandlers(res, settle, destroyStreams, collectJson, recordDiag) {
  let ended = false;
  res.on('error', () => settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null));
  res.on('close', () => {
    if (!ended || res.complete === false) {
      settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
    }
  });
  const statusCode = Number(res.statusCode) || 0;
  if (statusCode !== 200) {
    ended = true;
    destroyStreams();
    settle(false, `ERR_HOST_REFRESH_HTTP_${statusCode}`, null);
    return;
  }
  const chunks = [];
  let totalBytes = 0;
  res.on('data', (chunk) => {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
    totalBytes += buf.length;
    if (totalBytes > MAX_RESPONSE_BYTES) {
      destroyStreams();
      settle(false, 'ERR_HOST_REFRESH_RESPONSE_TOO_LARGE', null);
      return;
    }
    if (collectJson) chunks.push(buf);
  });
  res.on('end', () => {
    ended = true;
    if (res.complete === false) {
      settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
      return;
    }
    if (!collectJson) {
      settle(true, null, null);
      return;
    }
    const parsed = parseJsonResponseChunks(chunks, totalBytes, recordDiag);
    if (parsed === null) {
      settle(false, 'ERR_HOST_RPC_INVALID_JSON', null);
      return;
    }
    settle(true, null, parsed);
  });
}

function sendLoopbackConnectRpc(validSpec, creds, deps = {}) {
  const collectJson = Boolean(ownProp(deps, 'collectJson'));
  const rawRecordDiag = ownProp(deps, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : () => {};
  return new Promise((resolve) => {
    let settled = false;
    let hasResponse = false;
    let req = null;
    let activeRes = null;

    const destroyStreams = () => {
      safeDestroyStream(activeRes, recordDiag);
      safeDestroyStream(req, recordDiag);
    };

    let timer = null;
    const settle = (hostRefreshed, hostRefreshReason, data) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const out = {
        ok: Boolean(hostRefreshed),
        hostRefreshed: Boolean(hostRefreshed),
        hostRefreshReason: hostRefreshed ? null : hostRefreshReason,
      };
      if (collectJson) {
        out.data = hostRefreshed ? data : null;
      }
      resolve(out);
    };

    let bodyBuf;
    try {
      bodyBuf = Buffer.from(JSON.stringify(validSpec.body), 'utf8');
    } catch (_serErr) {
      settle(false, 'ERR_HOST_REFRESH_INVALID_SPEC', null);
      return;
    }

    timer = setTimeout(() => {
      destroyStreams();
      settle(false, 'ERR_HOST_REFRESH_TIMEOUT', null);
    }, validSpec.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const protocol = creds.protocol || validSpec.protocol;
    const rawTargetHost = creds.hostname || validSpec.hostname;
    const hostname = rawTargetHost === 'localhost' ? '127.0.0.1' : rawTargetHost;
    const ownRequestImpl = ownProp(deps, 'requestImpl');
    const requestImpl =
      ownRequestImpl || (protocol === 'http:' ? http.request : https.request);
    const reqOptions = {
      hostname,
      port: creds.port,
      path: validSpec.rpcPath,
      method: 'POST',
      agent: false,
      headers: {
        'content-type': 'application/json',
        'connect-protocol-version': '1',
        [validSpec.csrfHeader]: creds.csrfToken,
        'content-length': String(bodyBuf.length),
      },
    };
    if (protocol === 'https:') {
      reqOptions.rejectUnauthorized = !validSpec.allowSelfSignedLoopback;
    }

    try {
      req = requestImpl(reqOptions, (res) => {
        hasResponse = true;
        activeRes = res;
        attachResponseHandlers(res, settle, destroyStreams, collectJson, recordDiag);
      });
      req.on('error', () => settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null));
      req.on('close', () => {
        if (!hasResponse) settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
      });
      if (settled) {
        destroyStreams();
        return;
      }
      req.end(bodyBuf);
    } catch (err) {
      recordDiag('warn', 'POST_WRITE_RPC_SEND_ERR', toClosedErrCode(err, 'ERR_HOST_REFRESH_REQUEST_FAILED'));
      destroyStreams();
      settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
    }
  });
}

/**
 * Derives sibling rpc spec.
 *
 * @param {Record<string, unknown>} baseSpec
 * @param {string} methodName
 * @param {Record<string, unknown>} [body]
 * @returns {Record<string, unknown> | null}
 */
function deriveSiblingRpcSpec(baseSpec, methodName, body = {}) {
  const valid = validatePostWriteRpcSpec(baseSpec);
  if (!valid || typeof methodName !== 'string' || !SAFE_RPC_METHOD_RE.test(methodName)) return null;
  const lastSlash = valid.rpcPath.lastIndexOf('/');
  if (lastSlash <= 0) return null;
  const servicePrefix = valid.rpcPath.slice(0, lastSlash + 1);
  return {
    ...baseSpec,
    rpcPath: `${servicePrefix}${methodName}`,
    body: body && typeof body === 'object' && !Array.isArray(body) ? body : {},
  };
}

/**
 * Invokes post write rpc.
 *
 * @param {Record<string, unknown>} spec
 * @param {Record<string, unknown>} [deps]
 * @returns {Promise<Record<string, unknown>>}
 */
async function invokePostWriteRpc(spec, deps = {}) {
  const rawRecordDiag = ownProp(deps, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : () => {};
  const validSpec = validatePostWriteRpcSpec(spec);
  if (!validSpec) {
    return { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_INVALID_SPEC' };
  }
  const ownCache = ownProp(deps, 'requireCache');
  const cache = ownCache !== undefined ? ownCache : require.cache;
  const mainFile = resolveMainFilename(deps);
  const resolved = resolveCachedHostModule(validSpec, cache, mainFile);
  if (!resolved) {
    return { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_MODULE_NOT_FOUND' };
  }
  const creds = readLoopbackCredentials(resolved, validSpec, recordDiag);
  if (!creds) {
    return { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_LS_UNAVAILABLE' };
  }
  return sendLoopbackConnectRpc(validSpec, creds, deps);
}

/**
 * Invokes loopback connect rpc json.
 *
 * @param {Record<string, unknown>} spec
 * @param {Record<string, unknown>} [deps]
 * @returns {Promise<Record<string, unknown>>}
 */
async function invokeLoopbackConnectRpcJson(spec, deps = {}) {
  const res = await invokePostWriteRpc(spec, { ...deps, collectJson: true });
  return {
    ok: Boolean(res && res.ok),
    reason: res && res.ok ? null : (res && res.hostRefreshReason) || 'ERR_HOST_REFRESH_REQUEST_FAILED',
    data: res && res.ok ? (res.data || {}) : null,
  };
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_RESPONSE_BYTES,
  normalizeLoopbackHost,
  parseLoopbackBaseUrl,
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
};
