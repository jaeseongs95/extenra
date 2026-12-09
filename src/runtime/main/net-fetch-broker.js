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
} = require('../../core/net-policy');
const {
  SENSITIVE_REDIRECT_STRIP_HEADERS,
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

function normalizeRequestId(raw) {
  return typeof raw === 'string' && raw ? raw.slice(0, 128) : null;
}

/**
 * Creates the main-process dual-key outbound HTTP/HTTPS fetch broker with DNS rebinding protection,
 * redirect channel enforcement, secret/lease header injection, and `AbortSignal.any()` cancellation.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {{ fetchForPlugin: (pluginBinding: Record<string, unknown>, rawUrl: string, init?: Record<string, unknown>) => Promise<Record<string, unknown>>, abortRequest: (requestId: string) => boolean }}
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
    const failOnSignal = () => {
      if (timeoutSignal && timeoutSignal.aborted && !isUserAborted()) {
        return makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT);
      }
      return makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true });
    };
    if (abortSignal && abortSignal.aborted) {
      return failOnSignal();
    }
    const computeRemainingMs = () => {
      if (typeof deadlineAt !== 'number') return timeoutMs;
      return Math.max(1, deadlineAt - Date.now());
    };
    if (typeof deadlineAt === 'number' && Date.now() >= deadlineAt) {
      return makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT);
    }
    let connectHost = plan.hostname;
    let family;
    let tlsServerName;

    if (plan.channel === 'https') {
      let records;
      try {
        if (abortSignal && typeof abortSignal.addEventListener === 'function') {
          let onDnsAbort = null;
          const dnsAbortPromise = new Promise((_, reject) => {
            if (abortSignal.aborted) {
              reject(new Error('ERR_NET_SIGNAL_ABORTED'));
              return;
            }
            onDnsAbort = () => reject(new Error('ERR_NET_SIGNAL_ABORTED'));
            abortSignal.addEventListener('abort', onDnsAbort, { once: true });
          });
          try {
            records = await Promise.race([Promise.resolve(resolveDnsAll(plan.hostname)), dnsAbortPromise]);
          } finally {
            if (onDnsAbort && typeof abortSignal.removeEventListener === 'function') {
              try {
                abortSignal.removeEventListener('abort', onDnsAbort);
              } catch (_e) {}
            }
          }
        } else {
          records = await resolveDnsAll(plan.hostname);
        }
      } catch (dnsErr) {
        if (dnsErr && dnsErr.message === 'ERR_NET_SIGNAL_ABORTED') {
          return failOnSignal();
        }
        return makeNetFailure(CORE_ERROR_CODES.NET_DNS_RESOLUTION_FAILED);
      }
      if (abortSignal && abortSignal.aborted) {
        return failOnSignal();
      }
      if (!Array.isArray(records) || records.length === 0) {
        return makeNetFailure('ERR_NET_DNS_NO_RECORDS');
      }
      for (let i = 0; i < records.length; i += 1) {
        const ip = records[i] && records[i].address ? String(records[i].address) : '';
        if (isPrivateOrReservedIp(ip)) {
          recordDiag('warn', 'NET_DNS_REBIND_BLOCKED', 'ERR_NET_PRIVATE_IP_BLOCKED');
          return makeNetFailure('ERR_NET_PRIVATE_IP_BLOCKED');
        }
      }
      connectHost = records[0].address;
      family = records[0].family || undefined;
      tlsServerName = plan.hostname;
    } else {
      // localLoopback strictly connects to 127.0.0.1
      connectHost = '127.0.0.1';
      family = 4;
    }

    const transport = plan.protocol === 'https:' ? httpsModule : httpModule;
    const reqHeaders = { ...plan.headers };
    if (plan.channel === 'https') {
      reqHeaders.Host = plan.hostname;
    } else {
      reqHeaders.Host = `127.0.0.1:${plan.port}`;
      // Host-controlled, non-spoofable loopback Origin + broker trust headers (plugin-supplied values stripped in net-policy)
      reqHeaders.Origin = `${plan.protocol}//127.0.0.1:${plan.port}`;
      reqHeaders['X-Addon-Host-Broker'] = '1';
      if (typeof pluginId === 'string' && pluginId.trim()) {
        reqHeaders['X-Addon-Host-Plugin'] = pluginId.trim();
      }
      if (leaseHeaders && typeof leaseHeaders === 'object') {
        for (const [hk, hv] of Object.entries(leaseHeaders)) {
          if (typeof hv === 'string' && hv) {
            reqHeaders[hk] = hv;
          }
        }
      }
    }

    const canSendBody = plan.method !== 'GET' && plan.method !== 'HEAD';
    const bodyBuf = canSendBody && typeof body === 'string' && body.length > 0 ? Buffer.from(body, 'utf8') : null;
    if (bodyBuf && !Object.keys(reqHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      reqHeaders['Content-Length'] = String(bodyBuf.length);
    }

    return new Promise((resolve) => {
      let settled = false;
      let req = null;
      let onAbort = null;
      const cleanupAbort = () => {
        if (abortSignal && onAbort && typeof abortSignal.removeEventListener === 'function') {
          try {
            abortSignal.removeEventListener('abort', onAbort);
          } catch (_e) {}
        }
        onAbort = null;
      };
      const done = (result) => {
        if (settled) return;
        settled = true;
        cleanupAbort();
        resolve(result);
      };
      if (abortSignal && typeof abortSignal.addEventListener === 'function') {
        onAbort = () => {
          if (req && typeof req.destroy === 'function') {
            try {
              req.destroy();
            } catch (_e) {}
          }
          done(failOnSignal());
        };
        if (abortSignal.aborted) {
          done(failOnSignal());
          return;
        }
        abortSignal.addEventListener('abort', onAbort, { once: true });
      }

      const reqOpts = {
        host: connectHost,
        port: plan.port,
        path: plan.path,
        method: plan.method,
        headers: reqHeaders,
        ...(family ? { family } : {}),
        ...(tlsServerName ? { servername: tlsServerName } : {}),
      };

      req = transport.request(reqOpts, (res) => {
        const status = Number(res.statusCode) || 0;
        const respHeaders = {};
        if (res.headers && typeof res.headers === 'object') {
          for (const [k, v] of Object.entries(res.headers)) {
            if (k.toLowerCase() === 'set-cookie') continue;
            respHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
          }
        }

        if (REDIRECT_STATUS_CODES.has(status) && respHeaders.location) {
          res.resume();
          done({
            ok: true,
            redirect: true,
            status,
            location: respHeaders.location,
            headers: respHeaders,
          });
          return;
        }

        const chunks = [];
        let total = 0;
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
          const text = Buffer.concat(chunks).toString('utf8');
          done({
            ok: true,
            redirect: false,
            status,
            statusText: String(res.statusMessage || ''),
            headers: respHeaders,
            bodyText: text,
            url: plan.url,
          });
        });
        res.on('error', () => {
          done(makeNetFailure('ERR_NET_RESPONSE_ERROR'));
        });
      });

      req.setTimeout(computeRemainingMs(), () => {
        req.destroy();
        done(makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT));
      });

      req.on('error', () => {
        done(makeNetFailure(CORE_ERROR_CODES.NET_REQUEST_FAILED));
      });

      if (bodyBuf && plan.method !== 'GET' && plan.method !== 'HEAD') {
        req.write(bodyBuf);
      }
      req.end();
    });
  }

  async function fetchForPlugin(pluginBinding, rawUrl, init = {}) {
    if (!pluginBinding || typeof pluginBinding !== 'object') {
      return makeNetFailure('ERR_NET_NOT_DECLARED');
    }
    const timeoutMs = Math.max(
      500,
      Math.min(MAX_TIMEOUT_MS, Number.isFinite(Number(init.timeoutMs)) ? Number(init.timeoutMs) : DEFAULT_TIMEOUT_MS)
    );
    const maxResponseBytes = Math.max(
      1024,
      Math.min(
        MAX_RESPONSE_BYTES,
        Number.isFinite(Number(init.maxResponseBytes)) ? Number(init.maxResponseBytes) : DEFAULT_MAX_RESPONSE_BYTES
      )
    );

    let dynamicLoopbackPorts = [];
    if (pluginBinding.allowLoopback && typeof resolveDynamicLoopbackPorts === 'function') {
      try {
        const resolvedPorts = resolveDynamicLoopbackPorts(pluginBinding);
        if (Array.isArray(resolvedPorts)) {
          dynamicLoopbackPorts = resolvedPorts;
        }
      } catch (_dynErr) {
        dynamicLoopbackPorts = [];
      }
    }

    let dynamicHttpsHosts = [];
    if (pluginBinding.userApprovedHttps && typeof resolveDynamicHttpsHosts === 'function') {
      try {
        const resolvedHosts = resolveDynamicHttpsHosts(pluginBinding);
        if (Array.isArray(resolvedHosts)) {
          dynamicHttpsHosts = resolvedHosts;
        }
      } catch (_dynHostErr) {
        dynamicHttpsHosts = [];
      }
    }

    const baseHttpsHosts = Array.isArray(pluginBinding.httpsHosts) ? pluginBinding.httpsHosts : [];
    const effectiveHttpsHosts =
      dynamicHttpsHosts.length > 0 ? Array.from(new Set([...baseHttpsHosts, ...dynamicHttpsHosts])) : baseHttpsHosts;

    let effectiveNamedTargets = namedLoopbackTargets;
    if (pluginBinding.allowLoopback && typeof resolveNamedLoopbackTargets === 'function') {
      try {
        const resolvedMap = resolveNamedLoopbackTargets(pluginBinding);
        if (resolvedMap && typeof resolvedMap === 'object' && !Array.isArray(resolvedMap)) {
          effectiveNamedTargets = { ...namedLoopbackTargets, ...resolvedMap };
        }
      } catch (_dynMapErr) {}
    }

    const policy = {
      httpsHosts: effectiveHttpsHosts,
      localLoopback: Array.isArray(pluginBinding.localLoopback) ? pluginBinding.localLoopback : [],
      namedLoopbackPorts: effectiveNamedTargets,
      dynamicLoopbackPorts,
      forbiddenHosts,
      allowLoopback: Boolean(pluginBinding.allowLoopback),
    };

    const rawSecretHeaders = init && init.secretHeaders !== undefined ? init.secretHeaders : null;
    const injectedSecretHeaderLowerNames = new Set();
    let secretsInjected = false;

    const effectiveMaxRequestBodyBytes =
      Number.isInteger(maxRequestBodyBytes) && maxRequestBodyBytes > 0
        ? Math.min(maxRequestBodyBytes, MAX_REQUEST_BODY_BYTES)
        : MAX_REQUEST_BODY_BYTES;
    let currentBody = typeof init.body === 'string' ? init.body : null;
    if (currentBody !== null && Buffer.byteLength(currentBody, 'utf8') > effectiveMaxRequestBodyBytes) {
      return makeNetFailure('ERR_NET_REQUEST_BODY_TOO_LARGE');
    }

    const requestId = normalizeRequestId(init.requestId);
    const reqAbortController = new AbortController();
    const externalSignal = init.signal && typeof init.signal === 'object' ? init.signal : null;
    if (externalSignal && externalSignal.aborted) {
      return makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true });
    }
    const deadlineAt = Date.now() + timeoutMs;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const isUserAborted = () => Boolean(reqAbortController.signal.aborted || (externalSignal && externalSignal.aborted));
    let onExternalAbort = null;
    const combinedSignals = [reqAbortController.signal, timeoutSignal];
    if (externalSignal instanceof AbortSignal) {
      combinedSignals.push(externalSignal);
    } else if (externalSignal && typeof externalSignal.addEventListener === 'function') {
      onExternalAbort = () => reqAbortController.abort();
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
    const activeSignal = AbortSignal.any(combinedSignals);
    if (requestId) {
      let ctrlSet = activeControllers.get(requestId);
      if (!ctrlSet) {
        ctrlSet = new Set();
        activeControllers.set(requestId, ctrlSet);
      }
      ctrlSet.add(reqAbortController);
    }

    let currentUrl = rawUrl;
    let currentMethod = init.method || 'GET';
    let currentHeaders = init.headers && typeof init.headers === 'object' ? { ...init.headers } : {};
    let redirectsUsed = 0;
    let initialChannel = null;

    try {
      while (true) {
        if (activeSignal && activeSignal.aborted) {
          if (timeoutSignal.aborted && !isUserAborted()) {
            return makeNetFailure(CORE_ERROR_CODES.NET_TIMEOUT);
          }
          return makeNetFailure(CORE_ERROR_CODES.NET_ABORTED, { aborted: true });
        }
        let plan = evaluateNetRequest(currentUrl, { method: currentMethod, headers: currentHeaders }, policy);
        if (!plan.ok) {
          return makeNetFailure(plan.reason);
        }
        if (redirectsUsed === 0) {
          initialChannel = plan.channel;
        } else if (plan.channel !== initialChannel) {
          return makeNetFailure('ERR_NET_REDIRECT_CHANNEL_SWITCH_FORBIDDEN', { status: 0 });
        }

        // Resolve & inject secretHeaders ONLY AFTER URL allowlist passes on hop 0
        if (!secretsInjected && rawSecretHeaders !== null) {
          secretsInjected = true;
          const lookupFnForPlugin =
            typeof resolvePluginSecret === 'function' && typeof pluginBinding.pluginId === 'string' && pluginBinding.pluginId
              ? (secretKey) => resolvePluginSecret(pluginBinding.pluginId, secretKey, pluginBinding)
              : null;
          const secretRes = resolveSecretHeaders(rawSecretHeaders, lookupFnForPlugin);
          if (!secretRes.ok) {
            return makeNetFailure(secretRes.reason);
          }
          if (secretRes.injectedHeaderNames.length > 0) {
            for (let i = 0; i < secretRes.injectedHeaderNames.length; i += 1) {
              injectedSecretHeaderLowerNames.add(secretRes.injectedHeaderNames[i]);
            }
            // Strip any user-supplied header colliding case-insensitively with an injected secret header
            const mergedHeaders = {};
            for (const [k, v] of Object.entries(currentHeaders)) {
              if (injectedSecretHeaderLowerNames.has(k.toLowerCase())) continue;
              mergedHeaders[k] = v;
            }
            Object.assign(mergedHeaders, secretRes.headers);
            currentHeaders = mergedHeaders;
            plan = evaluateNetRequest(currentUrl, { method: currentMethod, headers: currentHeaders }, policy);
            if (!plan.ok) {
              return makeNetFailure(plan.reason);
            }
          }
        }

        let leaseHeaders = null;
        if (redirectsUsed === 0 && plan.channel === 'localLoopback' && typeof resolveLoopbackLeaseHeaders === 'function') {
          try {
            leaseHeaders = resolveLoopbackLeaseHeaders(pluginBinding, plan.port);
          } catch (_leaseErr) {
            leaseHeaders = null;
          }
        }

        const hop = await executeSingleHop(plan, {
          body: currentBody,
          timeoutMs,
          deadlineAt,
          maxResponseBytes,
          pluginId: typeof pluginBinding.pluginId === 'string' ? pluginBinding.pluginId : null,
          leaseHeaders,
          abortSignal: activeSignal,
          timeoutSignal,
          isUserAborted,
        });
        if (!hop.ok) {
          return hop;
        }
        if (!hop.redirect) {
          return {
            ok: true,
            status: hop.status,
            statusText: hop.statusText,
            headers: hop.headers,
            bodyText: hop.bodyText,
            url: hop.url,
            channel: plan.channel,
          };
        }

        if (redirectsUsed >= plan.maxRedirects) {
          const redirReason =
            plan.channel === 'localLoopback'
              ? 'ERR_NET_LOOPBACK_REDIRECT_FORBIDDEN'
              : 'ERR_NET_TOO_MANY_REDIRECTS';
          return makeNetFailure(redirReason, { status: hop.status });
        }

        const nextParsed = URL.parse(hop.location, plan.url);
        if (!nextParsed) {
          return makeNetFailure('ERR_NET_INVALID_REDIRECT_URL');
        }
        // Strip Authorization, API-key headers, and all injected secretHeaders on cross-origin redirects
        const prevParsed = URL.parse(plan.url);
        const sameOrigin =
          prevParsed !== null &&
          prevParsed.origin !== 'null' &&
          nextParsed.origin !== 'null' &&
          nextParsed.origin === prevParsed.origin;
        if (!sameOrigin) {
          const filtered = {};
          for (const [k, v] of Object.entries(currentHeaders)) {
            const lower = k.toLowerCase();
            if (SENSITIVE_REDIRECT_STRIP_HEADERS.includes(lower) || injectedSecretHeaderLowerNames.has(lower)) {
              continue;
            }
            filtered[k] = v;
          }
          currentHeaders = filtered;
        }
        redirectsUsed += 1;
        currentUrl = nextParsed.href;
        const normalizedMethod = String(currentMethod || 'GET').toUpperCase();
        const shouldDowngradeToGet =
          (hop.status === 303 && normalizedMethod !== 'HEAD') ||
          ((hop.status === 301 || hop.status === 302) && normalizedMethod === 'POST');
        if (shouldDowngradeToGet) {
          currentMethod = 'GET';
          currentBody = null;
          const strippedBodyHeaders = {};
          for (const [k, v] of Object.entries(currentHeaders)) {
            if (BODY_RELATED_HEADER_NAMES.has(k.toLowerCase())) continue;
            strippedBodyHeaders[k] = v;
          }
          currentHeaders = strippedBodyHeaders;
        }
      }
    } finally {
      if (requestId) {
        const ctrlSet = activeControllers.get(requestId);
        if (ctrlSet) {
          ctrlSet.delete(reqAbortController);
          if (ctrlSet.size === 0) {
            activeControllers.delete(requestId);
          }
        }
      }
      if (onExternalAbort && externalSignal && typeof externalSignal.removeEventListener === 'function') {
        try {
          externalSignal.removeEventListener('abort', onExternalAbort);
        } catch (_e) {}
      }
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
      } catch (_err) {
        // Continue aborting remaining controllers under the same requestId
      }
    }
    return abortedAny;
  }

  return Object.freeze({
    fetchForPlugin,
    abortRequest,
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
