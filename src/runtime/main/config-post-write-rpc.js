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

const DEFAULT_TIMEOUT_MS = 8000;
const MIN_TIMEOUT_MS = 500;
const MAX_TIMEOUT_MS = 30000;
const MAX_RESPONSE_BYTES = 262144;
const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const SAFE_HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;
const SAFE_RPC_PATH_RE = /^\/[A-Za-z0-9._/-]+$/;
const SAFE_RPC_METHOD_RE = /^[A-Za-z0-9_]+$/;

function clampTimeoutMs(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_TIMEOUT_MS;
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(n)));
}

function isNonEmptyStringArray(arr) {
  return Array.isArray(arr) && arr.length > 0 && arr.every((s) => typeof s === 'string' && s.length > 0);
}

function normalizeRpcProtocol(raw) {
  if (raw === undefined) return 'https:';
  if (raw === 'http:' || raw === 'https:') return raw;
  return '';
}

function resolveMainFilename(deps) {
  if (deps.mainFilename !== undefined) return deps.mainFilename;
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
  if (spec.kind !== undefined && spec.kind !== 'loopback-connect-rpc') return null;
  const protocol = normalizeRpcProtocol(spec.protocol);
  const rawHost = spec.hostname === undefined ? '127.0.0.1' : spec.hostname;
  const hostname = typeof rawHost === 'string' ? rawHost.trim().toLowerCase() : '';
  const rpcPath = typeof spec.rpcPath === 'string' ? spec.rpcPath : '';
  const csrfHeader = typeof spec.csrfHeader === 'string' ? spec.csrfHeader.trim().toLowerCase() : '';
  if (!protocol || !ALLOWED_LOOPBACK_HOSTS.has(hostname)) return null;
  if (!SAFE_RPC_PATH_RE.test(rpcPath) || rpcPath.includes('..') || !SAFE_HEADER_NAME_RE.test(csrfHeader)) return null;
  const modules = spec.modules || spec.moduleSiblingNames;
  const portFns = spec.portFns || spec.portGetters;
  const csrfFns = spec.csrfFns || spec.csrfGetters;
  if (!isNonEmptyStringArray(modules)) return null;
  if (!isNonEmptyStringArray(portFns) || !isNonEmptyStringArray(csrfFns)) return null;
  return {
    protocol,
    hostname,
    rpcPath,
    csrfHeader,
    moduleSiblingNames: modules,
    portGetters: portFns,
    csrfGetters: csrfFns,
    body: spec.body && typeof spec.body === 'object' && !Array.isArray(spec.body) ? spec.body : {},
    timeoutMs: clampTimeoutMs(spec.timeoutMs),
    allowSelfSignedLoopback: spec.allowSelfSignedLoopback !== false,
  };
}

function findExportFunction(exportsObj, names) {
  if (!exportsObj || (typeof exportsObj !== 'object' && typeof exportsObj !== 'function')) return null;
  for (const name of names) {
    if (typeof exportsObj[name] === 'function') {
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

  for (const siblingName of validSpec.moduleSiblingNames) {
    for (const [modPath, mod] of entries) {
      if (!mod || !pathMatchesSibling(modPath, siblingName, mainDir)) continue;
      const portFn = findExportFunction(mod.exports, validSpec.portGetters);
      const csrfFn = findExportFunction(mod.exports, validSpec.csrfGetters);
      if (portFn && csrfFn) return { portFn, csrfFn };
    }
  }

  for (const siblingName of validSpec.moduleSiblingNames) {
    for (const [modPath, mod] of entries) {
      if (!mod || !pathMatchesSibling(modPath, siblingName, '')) continue;
      const portFn = findExportFunction(mod.exports, validSpec.portGetters);
      const csrfFn = findExportFunction(mod.exports, validSpec.csrfGetters);
      if (portFn && csrfFn) return { portFn, csrfFn };
    }
  }
  return null;
}

function readLoopbackCredentials(resolved) {
  let port = 0;
  let csrfToken = '';
  try {
    port = Number(resolved.portFn());
    const rawToken = resolved.csrfFn();
    csrfToken = typeof rawToken === 'string' ? rawToken.trim() : '';
  } catch (_err) {
    return null;
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !csrfToken) {
    return null;
  }
  return { port, csrfToken };
}

function safeDestroyStream(stream) {
  if (!stream || typeof stream.destroy !== 'function') return;
  try {
    stream.destroy();
  } catch (_err) {
    // Ignore teardown errors on already-closed streams.
  }
}

function parseJsonResponseChunks(chunks, totalBytes) {
  if (totalBytes === 0) return {};
  try {
    const raw = Buffer.concat(chunks, totalBytes).toString('utf8').trim();
    if (!raw) return {};
    const parsed = parseSafeJson(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (_err) {
    return null;
  }
}

function attachResponseHandlers(res, settle, destroyStreams, collectJson) {
  res.on('error', () => settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null));
  res.on('close', () => {
    if (res.complete === false) {
      settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
    }
  });
  const statusCode = Number(res.statusCode) || 0;
  if (statusCode !== 200) {
    res.resume();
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
    if (res.complete === false) {
      settle(false, 'ERR_HOST_REFRESH_REQUEST_FAILED', null);
      return;
    }
    if (!collectJson) {
      settle(true, null, null);
      return;
    }
    const parsed = parseJsonResponseChunks(chunks, totalBytes);
    if (parsed === null) {
      settle(false, 'ERR_HOST_RPC_INVALID_JSON', null);
      return;
    }
    settle(true, null, parsed);
  });
}

function sendLoopbackConnectRpc(validSpec, creds, deps = {}) {
  const collectJson = Boolean(deps.collectJson);
  return new Promise((resolve) => {
    let settled = false;
    let hasResponse = false;
    let req = null;
    let activeRes = null;

    const destroyStreams = () => {
      safeDestroyStream(activeRes);
      safeDestroyStream(req);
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

    timer = setTimeout(() => {
      destroyStreams();
      settle(false, 'ERR_HOST_REFRESH_TIMEOUT', null);
    }, validSpec.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    const bodyBuf = Buffer.from(JSON.stringify(validSpec.body), 'utf8');
    const requestImpl =
      deps.requestImpl || (validSpec.protocol === 'http:' ? http.request : https.request);
    const reqOptions = {
      hostname: validSpec.hostname,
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
    if (validSpec.protocol === 'https:') {
      reqOptions.rejectUnauthorized = !validSpec.allowSelfSignedLoopback;
    }

    try {
      req = requestImpl(reqOptions, (res) => {
        hasResponse = true;
        activeRes = res;
        attachResponseHandlers(res, settle, destroyStreams, collectJson);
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
    } catch (_err) {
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
  const validSpec = validatePostWriteRpcSpec(spec);
  if (!validSpec) {
    return { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_INVALID_SPEC' };
  }
  const cache = deps.requireCache !== undefined ? deps.requireCache : require.cache;
  const mainFile = resolveMainFilename(deps);
  const resolved = resolveCachedHostModule(validSpec, cache, mainFile);
  if (!resolved) {
    return { ok: false, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_MODULE_NOT_FOUND' };
  }
  const creds = readLoopbackCredentials(resolved);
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
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
};
