'use strict';

/**
 * Main-Process Dual-Key `net.fetch` Broker with DNS-Rebinding Protection (v3.0.0 — SOLID #0).
 *
 * Security invariants enforced:
 * 1. `httpsHosts` channel:
 *    - Pre-resolves DNS via `dns.promises.lookup(hostname, { all: true })`.
 *    - Rejects if ANY returned IP is RFC1918, loopback, link-local, IMDS (`169.254.169.254`),
 *      CGNAT, multicast, or IPv4-mapped private IPv6 (`isPrivateOrReservedIp`).
 *    - Connects directly to the verified resolved IP with explicit TLS `servername: hostname`
 *      and `Host: hostname` header so DNS rebinding between lookup and connect is impossible.
 *    - Manual redirect handling up to `MAX_HTTPS_REDIRECTS` (3), re-evaluating every hop
 *      against `httpsHosts` + DNS pre-resolution.
 * 2. `localLoopback` channel (Desktop `trusted` ONLY):
 *    - Normalizes `localhost` / `::1` -> `127.0.0.1`.
 *    - Allows only manifest-declared integer ports (`1024..65535`) or profile-resolved named targets.
 *    - Enforces ZERO redirects (`MAX_LOOPBACK_REDIRECTS = 0`).
 * 3. Bounded timeouts (default 15s, max 30s) and response size limit (default 2 MiB, max 4 MiB).
 */

const dns = require('node:dns');
const http = require('node:http');
const https = require('node:https');
const {
  isPrivateOrReservedIp,
  evaluateNetRequest,
  FORBIDDEN_REQUEST_HEADERS,
} = require('../../core/net-policy');
const { NET_CHANNELS, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const {
  SENSITIVE_REDIRECT_STRIP_HEADERS,
  normalizeSecretHeadersSpec,
  resolveSecretHeaders,
} = require('../../core/secrets-policy');
const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const { CORE_ERROR_CODES } = require('../../core/domain-enums');

function makeNetFailure(reason, extra = {}) {
  return {
    ok: false,
    reason,
    diagnostic: normalizeHostDiagnostic(reason, {
      fallbackCode: CORE_ERROR_CODES.NET_REQUEST_FAILED,
      httpStatus: typeof extra.status === 'number' && extra.status >= 100 ? extra.status : null,
    }),
    ...extra,
  };
}

const DEFAULT_TIMEOUT_MS = 15000;
const MAX_TIMEOUT_MS = 30000;
const DEFAULT_MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_REQUEST_BODY_BYTES = 4 * 1024 * 1024;
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);
const BODY_RELATED_HEADER_NAMES = new Set([
  'content-type',
  'content-length',
  'content-encoding',
  'content-language',
  'transfer-encoding',
]);
const FORBIDDEN_REQUEST_HEADER_NAMES = new Set([
  'transfer-encoding',
  'content-length',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
  'expect',
]);
const FORBIDDEN_SECRET_HEADER_NAMES = new Set([
  ...FORBIDDEN_REQUEST_HEADERS,
  ...FORBIDDEN_REQUEST_HEADER_NAMES,
]);
const MAX_REQUEST_ID_LENGTH = 512;

function readOwnProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function setOwnHeader(target, key, value) {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function createSanitizedPluginBinding(rawBinding) {
  const safe = Object.create(null);
  const pluginId = readOwnProp(rawBinding, 'pluginId');
  const httpsHosts = readOwnProp(rawBinding, 'httpsHosts');
  const localLoopback = readOwnProp(rawBinding, 'localLoopback');
  const allowLoopback = readOwnProp(rawBinding, 'allowLoopback');
  const userApprovedHttps = readOwnProp(rawBinding, 'userApprovedHttps');
  const secretsBinding = readOwnProp(rawBinding, 'secretsBinding');
  setOwnHeader(safe, 'pluginId', typeof pluginId === 'string' ? pluginId : null);
  setOwnHeader(safe, 'httpsHosts', Array.isArray(httpsHosts) ? httpsHosts.slice() : []);
  setOwnHeader(safe, 'localLoopback', Array.isArray(localLoopback) ? localLoopback.slice() : []);
  setOwnHeader(safe, 'allowLoopback', allowLoopback === true);
  setOwnHeader(safe, 'userApprovedHttps', userApprovedHttps === true);
  setOwnHeader(safe, 'secretsBinding', secretsBinding && typeof secretsBinding === 'object' ? secretsBinding : null);
  return safe;
}

function copyOwnHeaders(rawHeaders) {
  const out = Object.create(null);
  if (!rawHeaders || typeof rawHeaders !== 'object') return out;
  if (Array.isArray(rawHeaders)) {
    for (let i = 0; i < rawHeaders.length; i += 1) {
      const pair = rawHeaders[i];
      if (!Array.isArray(pair) || pair.length < 2 || typeof pair[0] !== 'string') continue;
      const k = pair[0].trim();
      if (!k) continue;
      setOwnHeader(out, k, pair[1]);
    }
    return out;
  }
  if (typeof Headers === 'function' && rawHeaders instanceof Headers) {
    rawHeaders.forEach((v, k) => {
      const cleanKey = typeof k === 'string' ? k.trim() : '';
      if (cleanKey) setOwnHeader(out, cleanKey, v);
    });
    return out;
  }
  const keys = Object.keys(rawHeaders);
  for (let i = 0; i < keys.length; i += 1) {
    const rawKey = keys[i];
    const cleanKey = rawKey.trim();
    if (!cleanKey) continue;
    setOwnHeader(out, cleanKey, rawHeaders[rawKey]);
  }
  return out;
}

function hasForbiddenRequestHeader(headersObj, blockSet = FORBIDDEN_REQUEST_HEADER_NAMES) {
  if (!headersObj || typeof headersObj !== 'object') return false;
  const keys = Object.keys(headersObj);
  for (let i = 0; i < keys.length; i += 1) {
    if (blockSet.has(keys[i].trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

function normalizeRequestId(raw) {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= MAX_REQUEST_ID_LENGTH ? raw : null;
}

/**
 * Creates the main-process dual-key outbound HTTP/HTTPS fetch broker with DNS rebinding protection,
 * redirect channel enforcement, secret/lease header injection, and `AbortSignal.any()` cancellation.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {{ fetchForPlugin: (pluginBinding: Record<string, unknown>, rawUrl: string, init?: Record<string, unknown>) => Promise<Record<string, unknown>>, abortRequest: (requestId: string) => boolean, abortAllForPlugin: (pluginId: string) => number }}
 */
function createNetFetchBroker({
  forbiddenHosts = [],
  namedLoopbackTargets = {},
  resolveNamedLoopbackTargets = null,
  resolveLoopbackLeaseHeaders = null,
  resolveDynamicLoopbackPorts = null,
  resolveDynamicHttpsHosts = null,
  resolvePluginSecret = null,
  maxRequestBodyBytes = MAX_REQUEST_BODY_BYTES,
  lookupFn = null,
  httpModule = http,
  httpsModule = https,
  recordDiag = () => {},
} = {}) {
  const resolveDnsAll =
    typeof lookupFn === 'function'
      ? lookupFn
      : (hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true });

  const activeControllers = new Map(); // requestId -> AbortController
  const activeControllersByPlugin = new Map(); // pluginId -> Set<AbortController>

  async function lookupDnsWithAbort(hostname, abortSignal) {
    if (!abortSignal || typeof abortSignal.addEventListener !== 'function') {
      return resolveDnsAll(hostname);
    }
    let onDnsAbort = null;
    const makeAbortErr = () => {
      const err = new Error('ERR_NET_SIGNAL_ABORTED');
      err.code = 'ERR_NET_SIGNAL_ABORTED';
      return err;
    };
    const dnsAbortPromise = new Promise((_, reject) => {
      if (abortSignal.aborted) {
        reject(makeAbortErr());
        return;
      }
      onDnsAbort = () => reject(makeAbortErr());
      abortSignal.addEventListener('abort', onDnsAbort, { once: true });
    });
    try {
      return await Promise.race([Promise.resolve(resolveDnsAll(hostname)), dnsAbortPromise]);
    } finally {
      if (onDnsAbort && typeof abortSignal.removeEventListener === 'function') {
        try {
          abortSignal.removeEventListener('abort', onDnsAbort);
        } catch (e) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_DETACH_ERR', e && e.code ? String(e.code) : 'ERR_DETACH_FAILED');
        }
      }
    }
  }

  function findFirstPrivateResolvedIp(records) {
    for (let i = 0; i < records.length; i += 1) {
      const ip = records[i] && records[i].address ? String(records[i].address) : '';
      if (isPrivateOrReservedIp(ip)) return ip;
    }
    return null;
  }

  async function resolveHopTarget(plan, abortSignal, failOnSignal) {
    if (plan.channel !== NET_CHANNELS.HTTPS) {
      return { ok: true, connectHost: '127.0.0.1', family: 4, tlsServerName: undefined };
    }
    let records;
    try {
      records = await lookupDnsWithAbort(plan.hostname, abortSignal);
    } catch (dnsErr) {
      if (dnsErr && dnsErr.code === 'ERR_NET_SIGNAL_ABORTED') return failOnSignal();
      return makeNetFailure(CORE_ERROR_CODES.NET_DNS_RESOLUTION_FAILED);
    }
    if (abortSignal && abortSignal.aborted) return failOnSignal();
    if (!Array.isArray(records) || records.length === 0) return makeNetFailure('ERR_NET_DNS_NO_RECORDS');
    if (findFirstPrivateResolvedIp(records)) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_DNS_REBIND_BLOCKED', 'ERR_NET_PRIVATE_IP_BLOCKED');
      return makeNetFailure('ERR_NET_PRIVATE_IP_BLOCKED');
    }
    return { ok: true, connectHost: records[0].address, family: records[0].family || undefined, tlsServerName: plan.hostname };
  }

  function applyLoopbackTrustHeaders(reqHeaders, plan, pluginId, leaseHeaders) {
    setOwnHeader(reqHeaders, 'Host', `127.0.0.1:${plan.port}`);
    setOwnHeader(reqHeaders, 'Origin', `${plan.protocol}//127.0.0.1:${plan.port}`);
    setOwnHeader(reqHeaders, 'X-Addon-Host-Broker', '1');
    if (typeof pluginId === 'string' && pluginId.trim()) setOwnHeader(reqHeaders, 'X-Addon-Host-Plugin', pluginId.trim());
    if (!leaseHeaders || typeof leaseHeaders !== 'object') return;
    for (const [hk, hv] of Object.entries(leaseHeaders)) {
      if (typeof hv === 'string' && hv) setOwnHeader(reqHeaders, hk, hv);
    }
  }

  function buildHopHeadersAndBody(plan, body, pluginId, leaseHeaders) {
    const reqHeaders = copyOwnHeaders(plan.headers);
    for (const k of Object.keys(reqHeaders)) {
      if (FORBIDDEN_REQUEST_HEADER_NAMES.has(k.trim().toLowerCase())) {
        delete reqHeaders[k];
      }
    }
    if (plan.channel === NET_CHANNELS.HTTPS) {
      setOwnHeader(reqHeaders, 'Host', plan.hostname);
    } else {
      applyLoopbackTrustHeaders(reqHeaders, plan, pluginId, leaseHeaders);
    }
    const canSendBody = plan.method !== 'GET' && plan.method !== 'HEAD';
    const bodyBuf = canSendBody && typeof body === 'string' && body.length > 0 ? Buffer.from(body, 'utf8') : null;
    if (bodyBuf && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      setOwnHeader(reqHeaders, 'Content-Length', String(bodyBuf.length));
    }
    return { reqHeaders, bodyBuf };
  }

  function collectSafeResponseHeaders(rawHeaders) {
    const respHeaders = Object.create(null);
    if (!rawHeaders || typeof rawHeaders !== 'object') return respHeaders;
    for (const [k, v] of Object.entries(rawHeaders)) {
      const lower = k.toLowerCase();
      if (lower === 'set-cookie' || lower === 'set-cookie2') continue;
      setOwnHeader(respHeaders, lower, Array.isArray(v) ? v.join(', ') : String(v));
    }
    return respHeaders;
  }

  function bindHopResponseHandlers(req, res, plan, maxResponseBytes, done) {
    const status = Number(res.statusCode) || 0;
    const respHeaders = collectSafeResponseHeaders(res.headers);
    if (REDIRECT_STATUS_CODES.has(status) && respHeaders.location) {
      res.resume();
      done({ ok: true, redirect: true, status, location: respHeaders.location, headers: respHeaders });
      return;
    }
    const chunks = [];
    let total = 0;
    let ended = false;
    res.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxResponseBytes) {
        req.destroy();
        done(makeNetFailure('ERR_NET_RESPONSE_TOO_LARGE'));
        return;
      }
      chunks.push(buf);
    });
    res.on('end', () => {
      ended = true;
      if (res.complete === false) {
        done(makeNetFailure('ERR_NET_RESPONSE_ERROR'));
        return;
      }
      done({
        ok: true,
        redirect: false,
        status,
        statusText: String(res.statusMessage || ''),
        headers: respHeaders,
        bodyText: Buffer.concat(chunks).toString('utf8'),
        url: plan.url,
      });
    });
    res.on('close', () => {
      if (!ended || res.complete === false) {
        done(makeNetFailure('ERR_NET_RESPONSE_ERROR'));
      }
    });
    res.on('error', () => {
      done(makeNetFailure('ERR_NET_RESPONSE_ERROR'));
    });
  }

  function attachHopAbortListener(abortSignal, getReq, done, failOnSignal) {
    if (!abortSignal || typeof abortSignal.addEventListener !== 'function') {
      return { abortedEarly: false, detach: () => {} };
    }
    if (abortSignal.aborted) {
      done(failOnSignal());
      return { abortedEarly: true, detach: () => {} };
    }
    const onAbort = () => {
      const activeReq = getReq();
      try {
        if (activeReq && typeof activeReq.destroy === 'function') activeReq.destroy();
      } catch (e) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_DESTROY_ERR', e && e.code ? String(e.code) : 'ERR_DESTROY_FAILED');
      }
      done(failOnSignal());
    };
    abortSignal.addEventListener('abort', onAbort, { once: true });
    return {
      abortedEarly: false,
      detach() {
        if (typeof abortSignal.removeEventListener !== 'function') return;
        try {
          abortSignal.removeEventListener('abort', onAbort);
        } catch (e) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_DETACH_ERR', e && e.code ? String(e.code) : 'ERR_DETACH_FAILED');
        }
      },
    };
  }

  function dispatchHopHttpRequest(transport, reqOpts, bodyBuf, plan, { remainingMs, maxResponseBytes, abortSignal, failOnSignal }) {
    return new Promise((resolve) => {
      let settled = false;
      let req = null;
      let detachAbort = () => {};
      const done = (result) => {
        if (settled) return;
        settled = true;
        detachAbort();
        resolve(result);
      };
      const abortHandle = attachHopAbortListener(abortSignal, () => req, done, failOnSignal);
      detachAbort = abortHandle.detach;
      if (abortHandle.abortedEarly) return;

      try {
        req = transport.request(reqOpts, (res) => bindHopResponseHandlers(req, res, plan, maxResponseBytes, done));
        req.setTimeout(remainingMs, () => {
          req.destroy();
          done(makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT));
        });
        req.on('error', () => done(makeNetFailure(CORE_ERROR_CODES.NET_REQUEST_FAILED)));
        if (bodyBuf && plan.method !== 'GET' && plan.method !== 'HEAD') req.write(bodyBuf);
        req.end();
      } catch (reqErr) {
        const code = reqErr && typeof reqErr.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(reqErr.code)
          ? reqErr.code
          : CORE_ERROR_CODES.NET_REQUEST_FAILED;
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_REQUEST_THROW_ERR', code);
        try {
          if (req && typeof req.destroy === 'function') req.destroy();
        } catch (destroyErr) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_DESTROY_ERR', destroyErr && destroyErr.code ? String(destroyErr.code) : 'ERR_DESTROY_FAILED');
        }
        done(makeNetFailure(CORE_ERROR_CODES.NET_REQUEST_FAILED));
      }
    });
  }

  async function executeSingleHop(
    plan,
    {
      body,
      timeoutMs,
      deadlineAt = null,
      maxResponseBytes,
      pluginId = null,
      leaseHeaders = null,
      abortSignal = null,
      timeoutSignal = null,
      isUserAborted = () => false,
    }
  ) {
    const failOnSignal = () =>
      timeoutSignal && timeoutSignal.aborted && !isUserAborted()
        ? makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT)
        : makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true });
    if (abortSignal && abortSignal.aborted) return failOnSignal();
    if (typeof deadlineAt === 'number' && Date.now() >= deadlineAt) return makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT);

    const target = await resolveHopTarget(plan, abortSignal, failOnSignal);
    if (!target.ok) return target;

    const transport = plan.protocol === 'https:' ? httpsModule : httpModule;
    const { reqHeaders, bodyBuf } = buildHopHeadersAndBody(plan, body, pluginId, leaseHeaders);
    const reqOpts = {
      host: target.connectHost,
      port: plan.port,
      path: plan.path,
      method: plan.method,
      headers: reqHeaders,
      ...(target.family ? { family: target.family } : {}),
      ...(target.tlsServerName ? { servername: target.tlsServerName } : {}),
    };
    const remainingMs = typeof deadlineAt === 'number' ? Math.max(1, deadlineAt - Date.now()) : timeoutMs;
    return dispatchHopHttpRequest(transport, reqOpts, bodyBuf, plan, { remainingMs, maxResponseBytes, abortSignal, failOnSignal });
  }

  async function safeResolveDynamicListAsync(enabled, resolver, pluginBinding) {
    if (!enabled || typeof resolver !== 'function') return [];
    try {
      const resolved = await Promise.resolve(resolver(pluginBinding));
      return Array.isArray(resolved) ? resolved : [];
    } catch (err) {
      const errCode = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_NET_POLICY_RESOLVER_FAILED';
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'NET_POLICY_RESOLVER_FAILED',
        `${pluginBinding && pluginBinding.pluginId ? pluginBinding.pluginId : 'unknown'}: ${errCode}`
      );
      return [];
    }
  }

  async function safeResolveNamedLoopbackMapAsync(pluginBinding) {
    if (!pluginBinding.allowLoopback || typeof resolveNamedLoopbackTargets !== 'function') {
      return namedLoopbackTargets;
    }
    try {
      const resolvedMap = await Promise.resolve(resolveNamedLoopbackTargets(pluginBinding));
      if (resolvedMap && typeof resolvedMap === 'object' && !Array.isArray(resolvedMap)) {
        return { ...namedLoopbackTargets, ...resolvedMap };
      }
    } catch (dynMapErr) {
      const errCode =
        dynMapErr && typeof dynMapErr.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(dynMapErr.code)
          ? dynMapErr.code
          : 'ERR_NET_NAMED_LOOPBACK_RESOLVER_FAILED';
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'NET_NAMED_LOOPBACK_RESOLVER_FAILED',
        `${pluginBinding && pluginBinding.pluginId ? pluginBinding.pluginId : 'unknown'}: ${errCode}`
      );
    }
    return namedLoopbackTargets;
  }

  async function resolveDynamicBindingPolicyAsync(pluginBinding) {
    const [dynamicLoopbackPorts, dynamicHttpsHosts, namedLoopbackPorts] = await Promise.all([
      safeResolveDynamicListAsync(pluginBinding.allowLoopback, resolveDynamicLoopbackPorts, pluginBinding),
      safeResolveDynamicListAsync(pluginBinding.userApprovedHttps, resolveDynamicHttpsHosts, pluginBinding),
      safeResolveNamedLoopbackMapAsync(pluginBinding),
    ]);
    const baseHttpsHosts = Array.isArray(pluginBinding.httpsHosts) ? pluginBinding.httpsHosts : [];
    const effectiveHttpsHosts =
      dynamicHttpsHosts.length > 0 ? Array.from(new Set([...baseHttpsHosts, ...dynamicHttpsHosts])) : baseHttpsHosts;
    return {
      httpsHosts: effectiveHttpsHosts,
      localLoopback: Array.isArray(pluginBinding.localLoopback) ? pluginBinding.localLoopback : [],
      namedLoopbackPorts,
      dynamicLoopbackPorts,
      forbiddenHosts,
      allowLoopback: Boolean(pluginBinding.allowLoopback),
    };
  }

  async function injectSecretHeadersForHopAsync(rawSecretHeaders, pluginBinding, currentHeaders, injectedSecretHeaderLowerNames) {
    if (
      rawSecretHeaders &&
      typeof rawSecretHeaders === 'object' &&
      !Array.isArray(rawSecretHeaders) &&
      hasForbiddenRequestHeader(rawSecretHeaders, FORBIDDEN_SECRET_HEADER_NAMES)
    ) {
      return { ok: false, failure: makeNetFailure('ERR_NET_FORBIDDEN_HEADER'), headers: currentHeaders, changed: false };
    }
    const prevalidated = normalizeSecretHeadersSpec(rawSecretHeaders);
    if (!prevalidated.ok) {
      return { ok: false, failure: makeNetFailure(prevalidated.reason), headers: currentHeaders, changed: false };
    }
    let lookupFnForPlugin = null;
    if (
      prevalidated.entries.length > 0 &&
      typeof resolvePluginSecret === 'function' &&
      typeof pluginBinding.pluginId === 'string' &&
      pluginBinding.pluginId
    ) {
      const prefetched = new Map();
      const keys = new Set();
      for (let i = 0; i < prevalidated.entries.length; i += 1) {
        const entry = prevalidated.entries[i];
        if (entry && typeof entry.secretKey === 'string' && entry.secretKey) {
          keys.add(entry.secretKey);
        }
      }
      try {
        await Promise.all(
          Array.from(keys).map(async (secretKey) => {
            const val = await Promise.resolve(resolvePluginSecret(pluginBinding.pluginId, secretKey, pluginBinding));
            prefetched.set(secretKey, val);
          })
        );
      } catch (err) {
        const errCode =
          err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
            ? err.code
            : 'ERR_SECRETS_RESOLVE_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_SECRET_RESOLVE_FAILED', errCode);
        return {
          ok: false,
          failure: makeNetFailure('ERR_SECRETS_RESOLVE_FAILED'),
          headers: currentHeaders,
          changed: false,
        };
      }
      lookupFnForPlugin = (secretKey) => {
        if (prefetched.has(secretKey)) return prefetched.get(secretKey);
        try {
          return resolvePluginSecret(pluginBinding.pluginId, secretKey, pluginBinding);
        } catch (err) {
          const errCode =
            err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
              ? err.code
              : 'ERR_SECRETS_RESOLVE_FAILED';
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_SECRET_RESOLVE_FAILED', errCode);
          return null;
        }
      };
    }
    const secretRes = resolveSecretHeaders(rawSecretHeaders, lookupFnForPlugin);
    if (!secretRes.ok) return { ok: false, failure: makeNetFailure(secretRes.reason), headers: currentHeaders, changed: false };
    if (secretRes.injectedHeaderNames.length === 0) return { ok: true, failure: null, headers: currentHeaders, changed: false };
    for (let i = 0; i < secretRes.injectedHeaderNames.length; i += 1) {
      injectedSecretHeaderLowerNames.add(secretRes.injectedHeaderNames[i]);
    }
    const mergedHeaders = Object.create(null);
    for (const [k, v] of Object.entries(currentHeaders)) {
      if (!injectedSecretHeaderLowerNames.has(k.trim().toLowerCase())) setOwnHeader(mergedHeaders, k, v);
    }
    for (const [k, v] of Object.entries(secretRes.headers)) {
      setOwnHeader(mergedHeaders, k, v);
    }
    return { ok: true, failure: null, headers: mergedHeaders, changed: true };
  }

  function stripCrossOriginRedirectHeaders(currentHeaders, injectedSecretHeaderLowerNames) {
    const filtered = Object.create(null);
    for (const [k, v] of Object.entries(currentHeaders)) {
      const lower = k.trim().toLowerCase();
      if (!SENSITIVE_REDIRECT_STRIP_HEADERS.includes(lower) && !injectedSecretHeaderLowerNames.has(lower)) {
        setOwnHeader(filtered, k, v);
      }
    }
    return filtered;
  }

  function prepareNextRedirectState(plan, hop, currentMethod, currentBody, currentHeaders, injectedSecretHeaderLowerNames) {
    const nextParsed = URL.parse(hop.location, plan.url);
    if (!nextParsed) return { ok: false, failure: makeNetFailure('ERR_NET_INVALID_REDIRECT_URL') };
    const prevParsed = URL.parse(plan.url);
    const sameOrigin =
      prevParsed !== null &&
      prevParsed.origin !== 'null' &&
      nextParsed.origin !== 'null' &&
      nextParsed.origin === prevParsed.origin;
    let nextHeaders = sameOrigin ? currentHeaders : stripCrossOriginRedirectHeaders(currentHeaders, injectedSecretHeaderLowerNames);
    let nextMethod = currentMethod;
    let nextBody = currentBody;
    const normalizedMethod = String(currentMethod || 'GET').toUpperCase();
    const shouldDowngradeToGet =
      (hop.status === 303 && normalizedMethod !== 'HEAD') ||
      ((hop.status === 301 || hop.status === 302) && normalizedMethod === 'POST');
    if (shouldDowngradeToGet) {
      nextMethod = 'GET';
      nextBody = null;
      const stripped = Object.create(null);
      for (const [k, v] of Object.entries(nextHeaders)) {
        if (!BODY_RELATED_HEADER_NAMES.has(k.trim().toLowerCase())) setOwnHeader(stripped, k, v);
      }
      nextHeaders = stripped;
    }
    return { ok: true, url: nextParsed.href, method: nextMethod, body: nextBody, headers: nextHeaders };
  }

  function registerActiveController(requestId, pluginId, controller) {
    let detachReq = () => {};
    if (requestId) {
      let ctrlSet = activeControllers.get(requestId);
      if (!ctrlSet) {
        ctrlSet = new Set();
        activeControllers.set(requestId, ctrlSet);
      }
      ctrlSet.add(controller);
      detachReq = () => {
        const cur = activeControllers.get(requestId);
        if (!cur) return;
        cur.delete(controller);
        if (cur.size === 0) activeControllers.delete(requestId);
      };
    }
    let detachPlugin = () => {};
    if (typeof pluginId === 'string' && pluginId) {
      let pSet = activeControllersByPlugin.get(pluginId);
      if (!pSet) {
        pSet = new Set();
        activeControllersByPlugin.set(pluginId, pSet);
      }
      pSet.add(controller);
      detachPlugin = () => {
        const cur = activeControllersByPlugin.get(pluginId);
        if (!cur) return;
        cur.delete(controller);
        if (cur.size === 0) activeControllersByPlugin.delete(pluginId);
      };
    }
    return () => {
      detachReq();
      detachPlugin();
    };
  }

  function linkExternalAbortSignal(externalSignal, reqAbortController, combinedSignals) {
    if (!externalSignal) return () => {};
    if (externalSignal instanceof AbortSignal) {
      combinedSignals.push(externalSignal);
      return () => {};
    }
    if (typeof externalSignal.addEventListener !== 'function') return () => {};
    const onExternalAbort = () => reqAbortController.abort();
    externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    return () => {
      if (typeof externalSignal.removeEventListener !== 'function') return;
      try {
        externalSignal.removeEventListener('abort', onExternalAbort);
      } catch (e) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_DETACH_ERR', e && e.code ? String(e.code) : 'ERR_DETACH_FAILED');
      }
    };
  }

  function createRequestSignalContext(init, timeoutMs, requestId, pluginId) {
    const reqAbortController = new AbortController();
    const rawSignal = readOwnProp(init, 'signal');
    const externalSignal = rawSignal && typeof rawSignal === 'object' ? rawSignal : null;
    if (externalSignal && externalSignal.aborted) {
      return { ok: false, failure: makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true }) };
    }
    const deadlineAt = Date.now() + timeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const isUserAborted = () => Boolean(reqAbortController.signal.aborted || (externalSignal && externalSignal.aborted));
    const combinedSignals = [reqAbortController.signal, timeoutSignal];
    const detachExternal = linkExternalAbortSignal(externalSignal, reqAbortController, combinedSignals);
    const activeSignal = AbortSignal.any(combinedSignals);
    const detachController = registerActiveController(requestId, pluginId, reqAbortController);
    return {
      ok: true,
      deadlineAt,
      timeoutSignal,
      activeSignal,
      isUserAborted,
      cleanup() {
        detachController();
        detachExternal();
      },
    };
  }

  function resolveInitialLoopbackLeaseHeaders(redirectsUsed, plan, pluginBinding) {
    if (redirectsUsed !== 0 || plan.channel !== NET_CHANNELS.LOCAL_LOOPBACK || typeof resolveLoopbackLeaseHeaders !== 'function') {
      return null;
    }
    try {
      return resolveLoopbackLeaseHeaders(pluginBinding, plan.port);
    } catch (leaseErr) {
      const code = leaseErr && typeof leaseErr.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(leaseErr.code)
        ? leaseErr.code
        : 'ERR_LEASE_HEADER_RESOLVE_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_LEASE_HEADER_ERR', code);
      return null;
    }
  }

  function resolveAbortFailure(sigCtx) {
    if (!sigCtx.activeSignal || !sigCtx.activeSignal.aborted) return null;
    if (sigCtx.timeoutSignal.aborted && !sigCtx.isUserAborted()) {
      return makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT);
    }
    return makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true });
  }

  async function applyInitialSecretHeadersToPlanAsync(state, plan, policy, pluginBinding) {
    if (state.secretsInjected || state.rawSecretHeaders === null) return { ok: true, plan };
    state.secretsInjected = true;
    const sec = await injectSecretHeadersForHopAsync(
      state.rawSecretHeaders,
      pluginBinding,
      state.headers,
      state.injectedSecretHeaderLowerNames
    );
    if (!sec.ok) return { ok: false, failure: sec.failure };
    if (!sec.changed) return { ok: true, plan };
    state.headers = sec.headers;
    const rePlan = evaluateNetRequest(state.url, { method: state.method, headers: state.headers }, policy);
    if (!rePlan.ok) return { ok: false, failure: makeNetFailure(rePlan.reason) };
    return { ok: true, plan: rePlan };
  }

  async function buildValidatedHopPlanAsync(state, policy, pluginBinding) {
    const abortFail = resolveAbortFailure(state.sigCtx);
    if (abortFail) return { ok: false, failure: abortFail };
    if (hasForbiddenRequestHeader(state.headers)) {
      return { ok: false, failure: makeNetFailure('ERR_NET_FORBIDDEN_HEADER') };
    }
    const plan = evaluateNetRequest(state.url, { method: state.method, headers: state.headers }, policy);
    if (!plan.ok) return { ok: false, failure: makeNetFailure(plan.reason) };
    if (state.redirectsUsed === 0) {
      state.initialChannel = plan.channel;
    } else if (plan.channel !== state.initialChannel) {
      return { ok: false, failure: makeNetFailure('ERR_NET_REDIRECT_CHANNEL_SWITCH_FORBIDDEN', { status: 0 }) };
    }
    return applyInitialSecretHeadersToPlanAsync(state, plan, policy, pluginBinding);
  }

  function clampBrokerNumericOption(rawVal, minVal, maxVal, fallbackVal) {
    const parsed = Number(rawVal);
    return Math.max(minVal, Math.min(maxVal, Number.isFinite(parsed) ? parsed : fallbackVal));
  }

  function advanceRedirectState(state, plan, hop) {
    if (state.redirectsUsed >= plan.maxRedirects) {
      const redirReason =
        plan.channel === NET_CHANNELS.LOCAL_LOOPBACK ? 'ERR_NET_LOOPBACK_REDIRECT_FORBIDDEN' : 'ERR_NET_TOO_MANY_REDIRECTS';
      return { ok: false, failure: makeNetFailure(redirReason, { status: hop.status }) };
    }
    const nextState = prepareNextRedirectState(plan, hop, state.method, state.body, state.headers, state.injectedSecretHeaderLowerNames);
    if (!nextState.ok) return { ok: false, failure: nextState.failure };
    state.redirectsUsed += 1;
    state.url = nextState.url;
    state.method = nextState.method;
    state.body = nextState.body;
    state.headers = nextState.headers;
    return { ok: true };
  }

  async function runRedirectHopLoop(state, policy, pluginBinding) {
    while (true) {
      const built = await buildValidatedHopPlanAsync(state, policy, pluginBinding);
      if (!built.ok) return built.failure;
      const { plan } = built;
      const hop = await executeSingleHop(plan, {
        body: state.body,
        timeoutMs: state.timeoutMs,
        deadlineAt: state.sigCtx.deadlineAt,
        maxResponseBytes: state.maxResponseBytes,
        pluginId: typeof pluginBinding.pluginId === 'string' ? pluginBinding.pluginId : null,
        leaseHeaders: resolveInitialLoopbackLeaseHeaders(state.redirectsUsed, plan, pluginBinding),
        abortSignal: state.sigCtx.activeSignal,
        timeoutSignal: state.sigCtx.timeoutSignal,
        isUserAborted: state.sigCtx.isUserAborted,
      });
      if (!hop.ok) return hop;
      if (!hop.redirect) {
        return { ok: true, status: hop.status, statusText: hop.statusText, headers: hop.headers, bodyText: hop.bodyText, url: hop.url, channel: plan.channel };
      }
      const next = advanceRedirectState(state, plan, hop);
      if (!next.ok) return next.failure;
    }
  }

  async function fetchForPlugin(pluginBinding, rawUrl, init = {}) {
    if (!pluginBinding || typeof pluginBinding !== 'object') return makeNetFailure('ERR_NET_NOT_DECLARED');
    const safeBinding = createSanitizedPluginBinding(pluginBinding);
    const safeInit = init && typeof init === 'object' ? init : {};
    const timeoutMs = clampBrokerNumericOption(readOwnProp(safeInit, 'timeoutMs'), 500, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS);
    const maxResponseBytes = clampBrokerNumericOption(
      readOwnProp(safeInit, 'maxResponseBytes'),
      1024,
      MAX_RESPONSE_BYTES,
      DEFAULT_MAX_RESPONSE_BYTES
    );
    const effectiveMaxBody =
      Number.isInteger(maxRequestBodyBytes) && maxRequestBodyBytes > 0
        ? Math.min(maxRequestBodyBytes, MAX_REQUEST_BODY_BYTES)
        : MAX_REQUEST_BODY_BYTES;
    const rawBody = readOwnProp(safeInit, 'body');
    const initialBody = typeof rawBody === 'string' ? rawBody : null;
    if (initialBody !== null && Buffer.byteLength(initialBody, 'utf8') > effectiveMaxBody) {
      return makeNetFailure('ERR_NET_REQUEST_BODY_TOO_LARGE');
    }
    const rawHeaders = readOwnProp(safeInit, 'headers');
    const ownHeaders = copyOwnHeaders(rawHeaders);
    if (hasForbiddenRequestHeader(ownHeaders)) {
      return makeNetFailure('ERR_NET_FORBIDDEN_HEADER');
    }
    const rawMethod = readOwnProp(safeInit, 'method');
    if (rawMethod !== undefined && rawMethod !== null && typeof rawMethod !== 'string') {
      return makeNetFailure('ERR_NET_INVALID_METHOD');
    }
    const rawRequestId = readOwnProp(safeInit, 'requestId');
    if (rawRequestId !== undefined && rawRequestId !== null && (typeof rawRequestId !== 'string' || rawRequestId.length > MAX_REQUEST_ID_LENGTH)) {
      return makeNetFailure('ERR_INVALID_PAYLOAD');
    }
    const rawSecretHeaders = readOwnProp(safeInit, 'secretHeaders');
    const sigCtx = createRequestSignalContext(safeInit, timeoutMs, normalizeRequestId(rawRequestId), safeBinding.pluginId);
    if (!sigCtx.ok) return sigCtx.failure;

    const state = {
      url: rawUrl,
      method: typeof rawMethod === 'string' && rawMethod.trim() ? rawMethod.trim() : 'GET',
      body: initialBody,
      headers: ownHeaders,
      rawSecretHeaders: rawSecretHeaders !== undefined ? rawSecretHeaders : null,
      injectedSecretHeaderLowerNames: new Set(),
      secretsInjected: false,
      redirectsUsed: 0,
      initialChannel: null,
      timeoutMs,
      maxResponseBytes,
      sigCtx,
    };
    try {
      const policy = await resolveDynamicBindingPolicyAsync(safeBinding);
      return await runRedirectHopLoop(state, policy, safeBinding);
    } finally {
      sigCtx.cleanup();
    }
  }

  function abortRequest(requestId) {
    const cleanRequestId = normalizeRequestId(requestId);
    if (!cleanRequestId) return false;
    const ctrlSet = activeControllers.get(cleanRequestId);
    if (!ctrlSet || ctrlSet.size === 0) return false;
    activeControllers.delete(cleanRequestId);
    let abortedAny = false;
    for (const ctrl of ctrlSet) {
      try {
        ctrl.abort();
        abortedAny = true;
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
          ? err.code
          : 'ERR_NET_ABORT_CTRL_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_CTRL_ERR', code);
      }
    }
    return abortedAny;
  }

  function abortAllForPlugin(pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return 0;
    const ctrlSet = activeControllersByPlugin.get(pluginId);
    if (!ctrlSet || ctrlSet.size === 0) return 0;
    activeControllersByPlugin.delete(pluginId);
    let count = 0;
    for (const ctrl of ctrlSet) {
      try {
        ctrl.abort();
        count += 1;
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
          ? err.code
          : 'ERR_NET_ABORT_CTRL_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'NET_ABORT_CTRL_ERR', code);
      }
    }
    return count;
  }

  return Object.freeze({
    fetchForPlugin,
    abortRequest,
    abortAllForPlugin,
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  DEFAULT_MAX_RESPONSE_BYTES,
  MAX_RESPONSE_BYTES,
  MAX_REQUEST_BODY_BYTES,
  createNetFetchBroker,
};
