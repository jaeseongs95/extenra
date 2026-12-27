'use strict';

/**
 * Vendor-Independent Declarative Config Scope Action Executor (Zero Dependencies).
 *
 * Executes HostProfile-declared `scopeActions` over the scope's loopback ConnectRPC
 * transport, sanitizing inputs and projecting strictly minimal DTOs back to trusted
 * plugins without exposing World 0, ports, CSRF tokens, or raw credentials.
 */

const {
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
} = require('./config-post-write-rpc');
const { validateRawUrlSyntax } = require('../../core/net-policy');
const {
  classifyRawRuntimeError,
  normalizeHostDiagnostic,
} = require('../../core/diagnostic-normalizer');
const { ACCESS_MODES, CONFIG_ACTION_KINDS, DIAGNOSTIC_LOG_LEVELS, freezeEnum } = require('../../core/domain-enums');

const ALLOWED_OAUTH_MODES = new Set([
  'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT',
  'PLUGIN_AUTH_SIGN_IN_MODE_PASTE',
]);
const ALLOWED_HTTP_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const AUTH_ERROR_HINT_RE = /\b(?:unauthorized|unauthenticated|auth(?:entication|orization)?\s+required|oauth)\b/i;
const MAX_SERVER_NAME_LEN = 128;
const MAX_AUTH_CODE_LEN = 2048;
const MAX_ACCOUNT_LEN = 256;
const MAX_OAUTH_URL_LEN = 4096;

function hasControlChar(str) {
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Checks whether safe o auth url.
 *
 * @param {string} rawUrl
 * @returns {boolean}
 */
function isSafeOAuthUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const syntax = validateRawUrlSyntax(rawUrl);
  if (!syntax.ok) return false;
  const trimmed = syntax.url;
  if (!trimmed || trimmed.length > MAX_OAUTH_URL_LEN || hasControlChar(trimmed)) return false;
  const parsed = URL.parse(trimmed);
  if (!parsed || parsed.username || parsed.password) return false;
  if (parsed.protocol === 'https:') return true;
  return parsed.protocol === 'http:' && ALLOWED_HTTP_LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
}

function ownKey(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function normalizeServerName(payload) {
  const raw = ownKey(payload, 'serverName');
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_SERVER_NAME_LEN || hasControlChar(trimmed) || UNSAFE_KEYS.has(trimmed)) {
    return '';
  }
  return trimmed;
}

function normalizeOAuthMode(raw) {
  if (typeof raw === 'string' && ALLOWED_OAUTH_MODES.has(raw)) return raw;
  return 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT';
}

function projectServerStateEntry(entry) {
  const hasAuthToken = Boolean(entry.hasAuthToken);
  const rawAuthUrl = typeof entry.authUrl === 'string' ? entry.authUrl.trim() : '';
  const rawErr = typeof entry.error === 'string' ? entry.error.trim() : '';
  // Pre-compute needsAuth strictly inside Main before discarding raw error text (Zero-Raw-Echo)
  const needsAuth = Boolean(rawAuthUrl || (!hasAuthToken && rawErr && AUTH_ERROR_HINT_RE.test(rawErr)));
  const diagnostic = classifyRawRuntimeError(rawErr);
  return {
    status: typeof entry.status === 'string' ? entry.status : '',
    toolCount: Array.isArray(entry.tools) ? entry.tools.length : 0,
    hasAuthToken,
    needsAuth,
    diagnostic,
  };
}

/**
 * Projects state map.
 *
 * @param {Record<string, unknown>} rawData
 * @returns {Record<string, unknown>}
 */
function projectStateMap(rawData) {
  const states = rawData && Array.isArray(rawData.states) ? rawData.states : [];
  const servers = Object.create(null);
  for (const entry of states) {
    if (!entry || typeof entry !== 'object') continue;
    const spec = entry.spec && typeof entry.spec === 'object' ? entry.spec : null;
    const name = spec && typeof spec.serverName === 'string' ? spec.serverName.trim() : '';
    if (!name || UNSAFE_KEYS.has(name)) continue;
    servers[name] = projectServerStateEntry(entry);
  }
  return {
    isLoading: Boolean(rawData && rawData.isLoading),
    servers,
  };
}

function extractFallbackAuthUrl(rawData, serverName) {
  const states = rawData && Array.isArray(rawData.states) ? rawData.states : [];
  for (const entry of states) {
    if (!entry || typeof entry !== 'object') continue;
    const spec = entry.spec && typeof entry.spec === 'object' ? entry.spec : null;
    const entryName = spec && typeof spec.serverName === 'string' ? spec.serverName.trim() : '';
    if (entryName === serverName && typeof entry.authUrl === 'string' && entry.authUrl.trim()) {
      return entry.authUrl.trim();
    }
  }
  return '';
}

async function runStateMapAction({ scopeId, actionId, actionSpec, baseRpcSpec, rpcJsonRunner }) {
  const spec = deriveSiblingRpcSpec(baseRpcSpec, actionSpec.method, {});
  if (!spec) {
    return {
      ok: false,
      scopeId,
      actionId,
      isLoading: false,
      servers: {},
      reason: 'ERR_HOST_ACTION_INVALID_SPEC',
      diagnostic: normalizeHostDiagnostic('ERR_HOST_ACTION_INVALID_SPEC'),
    };
  }
  const rpcRes = await rpcJsonRunner(spec);
  if (!rpcRes || !rpcRes.ok) {
    const reason = (rpcRes && rpcRes.reason) || 'ERR_HOST_REFRESH_REQUEST_FAILED';
    return {
      ok: false,
      scopeId,
      actionId,
      isLoading: false,
      servers: {},
      reason,
      diagnostic: normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' }),
    };
  }
  const projected = projectStateMap(rpcRes.data);
  return {
    ok: true,
    scopeId,
    actionId,
    isLoading: projected.isLoading,
    servers: projected.servers,
    reason: null,
  };
}

async function runOAuthStartAction({
  scopeId,
  actionId,
  actionSpec,
  baseRpcSpec,
  payload,
  allowOpenExternal,
  openExternalUrl,
  rpcJsonRunner,
  recordDiag,
}) {
  const serverName = normalizeServerName(payload);
  if (!serverName) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      mode: null,
      authUrl: null,
      opened: false,
      reason: 'ERR_INVALID_SERVER_NAME',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_SERVER_NAME'),
    };
  }
  const requestedMode = normalizeOAuthMode(payload && payload.mode);
  const spec = deriveSiblingRpcSpec(baseRpcSpec, actionSpec.method, { serverName, mode: requestedMode });
  if (!spec) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      mode: null,
      authUrl: null,
      opened: false,
      reason: 'ERR_HOST_ACTION_INVALID_SPEC',
      diagnostic: normalizeHostDiagnostic('ERR_HOST_ACTION_INVALID_SPEC'),
    };
  }
  const rpcRes = await rpcJsonRunner(spec);
  if (!rpcRes || !rpcRes.ok) {
    const reason = (rpcRes && rpcRes.reason) || 'ERR_HOST_REFRESH_REQUEST_FAILED';
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      mode: null,
      authUrl: null,
      opened: false,
      reason,
      diagnostic: normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' }),
    };
  }
  const data = rpcRes.data && typeof rpcRes.data === 'object' ? rpcRes.data : {};
  let authUrl = typeof data.authUrl === 'string' ? data.authUrl.trim() : '';
  const resolvedMode = normalizeOAuthMode(data.mode || requestedMode);

  if (!authUrl && typeof actionSpec.fallback === 'string' && actionSpec.fallback) {
    const fbSpec = deriveSiblingRpcSpec(baseRpcSpec, actionSpec.fallback, {});
    if (fbSpec) {
      const fbRes = await rpcJsonRunner(fbSpec);
      if (fbRes && fbRes.ok) {
        authUrl = extractFallbackAuthUrl(fbRes.data, serverName);
      }
    }
  }

  if (!authUrl) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      mode: resolvedMode,
      authUrl: null,
      opened: false,
      reason: 'ERR_OAUTH_URL_MISSING',
      diagnostic: normalizeHostDiagnostic('ERR_OAUTH_URL_MISSING'),
    };
  }
  if (!isSafeOAuthUrl(authUrl)) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      mode: resolvedMode,
      authUrl: null,
      opened: false,
      reason: 'ERR_OAUTH_INVALID_URL',
      diagnostic: normalizeHostDiagnostic('ERR_OAUTH_INVALID_URL'),
    };
  }

  let opened = false;
  let openExternalFailed = false;
  const wantsOpen = ownKey(payload, 'openBrowser') !== false;
  if (allowOpenExternal && wantsOpen && typeof openExternalUrl === 'function') {
    try {
      await openExternalUrl(authUrl);
      opened = true;
    } catch (err) {
      opened = false;
      openExternalFailed = true;
      const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_OPEN_EXTERNAL_FAILED';
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SCOPE_ACTION_OPEN_EXTERNAL_ERR', code);
      }
    }
  }

  if (openExternalFailed) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      mode: resolvedMode,
      authUrl,
      opened: false,
      reason: 'ERR_OPEN_EXTERNAL_FAILED',
      diagnostic: normalizeHostDiagnostic('ERR_OPEN_EXTERNAL_FAILED'),
    };
  }

  return {
    ok: true,
    scopeId,
    actionId,
    serverName,
    mode: resolvedMode,
    authUrl,
    opened,
    reason: null,
  };
}

async function runPostActionRefresh(baseRpcSpec, serverName, postWriteRpcRunner, recordDiag) {
  const refreshBody = { ...(baseRpcSpec && baseRpcSpec.body ? baseRpcSpec.body : { shallow: false }), serverName };
  const refreshSpec = { ...baseRpcSpec, body: refreshBody };
  try {
    const rr = await postWriteRpcRunner(refreshSpec);
    const refreshed = Boolean(rr && rr.hostRefreshed === true);
    const reason = refreshed ? null : ((rr && rr.hostRefreshReason) || 'ERR_HOST_REFRESH_REQUEST_FAILED');
    return {
      hostRefreshed: refreshed,
      hostRefreshReason: reason,
      ...(refreshed ? {} : { hostRefreshDiagnostic: normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' }) }),
    };
  } catch (err) {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_HOST_REFRESH_REQUEST_FAILED';
    if (typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SCOPE_ACTION_REFRESH_ERR', code);
    }
    return {
      hostRefreshed: false,
      hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
      hostRefreshDiagnostic: normalizeHostDiagnostic('ERR_HOST_REFRESH_REQUEST_FAILED'),
    };
  }
}

async function runOAuthMutationAction({
  scopeId,
  actionId,
  actionSpec,
  baseRpcSpec,
  serverName,
  rpcBody,
  rpcJsonRunner,
  postWriteRpcRunner,
  recordDiag,
}) {
  const spec = deriveSiblingRpcSpec(baseRpcSpec, actionSpec.method, rpcBody);
  if (!spec) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_HOST_ACTION_INVALID_SPEC',
      diagnostic: normalizeHostDiagnostic('ERR_HOST_ACTION_INVALID_SPEC'),
    };
  }
  const rpcRes = await rpcJsonRunner(spec);
  if (!rpcRes || !rpcRes.ok) {
    const reason = (rpcRes && rpcRes.reason) || 'ERR_HOST_REFRESH_REQUEST_FAILED';
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: null,
      reason,
      diagnostic: normalizeHostDiagnostic(reason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' }),
    };
  }
  const ref = actionSpec.refresh
    ? await runPostActionRefresh(baseRpcSpec, serverName, postWriteRpcRunner, recordDiag)
    : { hostRefreshed: false, hostRefreshReason: null };
  return {
    ok: true,
    scopeId,
    actionId,
    serverName,
    hostRefreshed: ref.hostRefreshed,
    hostRefreshReason: ref.hostRefreshReason,
    ...(ref.hostRefreshDiagnostic ? { hostRefreshDiagnostic: ref.hostRefreshDiagnostic } : {}),
    reason: null,
  };
}

async function runOAuthCompleteAction(ctx) {
  const { scopeId, actionId, payload } = ctx;
  const serverName = normalizeServerName(payload);
  if (!serverName) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_INVALID_SERVER_NAME',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_SERVER_NAME'),
    };
  }
  const rawCode = payload && typeof payload.authorizationCode === 'string' ? payload.authorizationCode.trim() : '';
  if (!rawCode || rawCode.length > MAX_AUTH_CODE_LEN || hasControlChar(rawCode)) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_INVALID_AUTHORIZATION_CODE',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_AUTHORIZATION_CODE'),
    };
  }
  return runOAuthMutationAction({ ...ctx, serverName, rpcBody: { serverName, authorizationCode: rawCode } });
}

async function runOAuthDisconnectAction(ctx) {
  const { scopeId, actionId, payload } = ctx;
  const serverName = normalizeServerName(payload);
  if (!serverName) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_INVALID_SERVER_NAME',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_SERVER_NAME'),
    };
  }
  const ownAccount = ownKey(payload, 'account');
  const rawAccount = typeof ownAccount === 'string' ? ownAccount.trim() : '';
  if (rawAccount.length > MAX_ACCOUNT_LEN || hasControlChar(rawAccount)) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_INVALID_ACCOUNT',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_ACCOUNT'),
    };
  }
  return runOAuthMutationAction({ ...ctx, serverName, rpcBody: { serverName, account: rawAccount } });
}

function extractRpcMethodName(baseRpcSpec) {
  if (!baseRpcSpec || typeof baseRpcSpec.rpcPath !== 'string') return '';
  const slash = baseRpcSpec.rpcPath.lastIndexOf('/');
  return slash > 0 ? baseRpcSpec.rpcPath.slice(slash + 1) : '';
}

async function runServerRefreshAction({ scopeId, actionId, actionSpec, baseRpcSpec, payload, postWriteRpcRunner, recordDiag }) {
  const serverName = normalizeServerName(payload);
  if (!serverName) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName: '',
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_INVALID_SERVER_NAME',
      diagnostic: normalizeHostDiagnostic('ERR_INVALID_SERVER_NAME'),
    };
  }
  const refreshBody = { ...(baseRpcSpec && baseRpcSpec.body ? baseRpcSpec.body : { shallow: false }), serverName };
  const targetMethod = actionSpec.method || extractRpcMethodName(baseRpcSpec);
  const spec = deriveSiblingRpcSpec(baseRpcSpec, targetMethod, refreshBody);
  if (!spec) {
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: null,
      reason: 'ERR_HOST_ACTION_INVALID_SPEC',
      diagnostic: normalizeHostDiagnostic('ERR_HOST_ACTION_INVALID_SPEC'),
    };
  }
  try {
    const rr = await postWriteRpcRunner(spec);
    const hostRefreshed = Boolean(rr && rr.hostRefreshed === true);
    const hostRefreshReason = hostRefreshed
      ? null
      : ((rr && rr.hostRefreshReason) || 'ERR_HOST_REFRESH_REQUEST_FAILED');
    const diag = hostRefreshed
      ? null
      : normalizeHostDiagnostic(hostRefreshReason, { fallbackCode: 'ERR_HOST_REFRESH_REQUEST_FAILED' });
    return {
      ok: hostRefreshed,
      scopeId,
      actionId,
      serverName,
      hostRefreshed,
      hostRefreshReason,
      ...(diag ? { hostRefreshDiagnostic: diag, diagnostic: diag } : {}),
      reason: hostRefreshed ? null : hostRefreshReason,
    };
  } catch (err) {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_HOST_REFRESH_REQUEST_FAILED';
    if (typeof recordDiag === 'function') {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SCOPE_ACTION_REFRESH_ERR', code);
    }
    const diag = normalizeHostDiagnostic('ERR_HOST_REFRESH_REQUEST_FAILED');
    return {
      ok: false,
      scopeId,
      actionId,
      serverName,
      hostRefreshed: false,
      hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
      hostRefreshDiagnostic: diag,
      reason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
      diagnostic: diag,
    };
  }
}

const ALLOWED_ACTION_KINDS = new Set(Object.values(CONFIG_ACTION_KINDS));

const COMPACT_ACTION_KIND_MAP = freezeEnum({
  s: CONFIG_ACTION_KINDS.STATE_MAP,
  a: CONFIG_ACTION_KINDS.OAUTH_START,
  c: CONFIG_ACTION_KINDS.OAUTH_COMPLETE,
  d: CONFIG_ACTION_KINDS.OAUTH_DISCONNECT,
  r: CONFIG_ACTION_KINDS.SERVER_REFRESH,
});

/**
 * Normalizes scope action spec.
 *
 * @param {string | Record<string, unknown>} raw
 * @returns {Record<string, unknown> | null}
 */
function normalizeScopeActionSpec(raw) {
  if (typeof raw === 'string') {
    const parts = raw.split(':');
    let access = ACCESS_MODES.READ_WRITE;
    let idx = 0;
    if (parts[0] === ACCESS_MODES.READ_ONLY || parts[0] === ACCESS_MODES.READ_WRITE) {
      access = parts[0];
      idx = 1;
    } else if (parts.length >= 3 && parts[0] && !Object.hasOwn(COMPACT_ACTION_KIND_MAP, parts[0]) && !ALLOWED_ACTION_KINDS.has(parts[0])) {
      return null;
    }
    const rawKind = parts[idx] || '';
    const kind = Object.hasOwn(COMPACT_ACTION_KIND_MAP, rawKind) ? COMPACT_ACTION_KIND_MAP[rawKind] : rawKind;
    const method = parts[idx + 1] || '';
    const fallback = parts[idx + 2] || '';
    if (!ALLOWED_ACTION_KINDS.has(kind) || (!method && kind !== CONFIG_ACTION_KINDS.SERVER_REFRESH)) return null;
    return {
      access,
      kind,
      method,
      fallback,
      refresh: kind === CONFIG_ACTION_KINDS.OAUTH_COMPLETE || kind === CONFIG_ACTION_KINDS.OAUTH_DISCONNECT,
    };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawKind = ownKey(raw, 'kind');
  if (typeof rawKind !== 'string' || !ALLOWED_ACTION_KINDS.has(rawKind)) return null;
  const rawMethod = ownKey(raw, 'method');
  const method = typeof rawMethod === 'string' ? rawMethod : '';
  if (!method && rawKind !== CONFIG_ACTION_KINDS.SERVER_REFRESH) return null;
  let access = ACCESS_MODES.READ_WRITE;
  const rawAccess = ownKey(raw, 'access');
  if (rawAccess !== undefined) {
    if (rawAccess === ACCESS_MODES.READ_ONLY || rawAccess === ACCESS_MODES.READ_WRITE) {
      access = rawAccess;
    } else {
      return null;
    }
  }
  const defaultRefresh = rawKind === CONFIG_ACTION_KINDS.OAUTH_COMPLETE || rawKind === CONFIG_ACTION_KINDS.OAUTH_DISCONNECT;
  const rawFallback = ownKey(raw, 'fallback');
  const rawRefresh = ownKey(raw, 'refresh');
  return {
    access,
    kind: rawKind,
    method,
    fallback: typeof rawFallback === 'string' ? rawFallback : '',
    refresh: rawRefresh === undefined ? defaultRefresh : Boolean(rawRefresh),
  };
}

/**
 * Executes scope action.
 *
 * @param {{ scopeId?: unknown, actionId?: unknown, actionSpec?: unknown, baseRpcSpec?: unknown, payload?: Record<string, unknown>, allowOpenExternal?: boolean, openExternalUrl?: unknown | null, rpcJsonRunner?: unknown, postWriteRpcRunner?: unknown, recordDiag?: unknown }} options
 * @returns {Promise<Record<string, unknown>>}
 */
async function executeScopeAction(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const scopeId = ownKey(opts, 'scopeId');
  const actionId = ownKey(opts, 'actionId');
  const actionSpec = ownKey(opts, 'actionSpec');
  const baseRpcSpec = ownKey(opts, 'baseRpcSpec');
  const payload = ownKey(opts, 'payload') || {};
  const allowOpenExternal = Boolean(ownKey(opts, 'allowOpenExternal') === true);
  const openExternalUrl = ownKey(opts, 'openExternalUrl') || null;
  const rpcJsonRunner = ownKey(opts, 'rpcJsonRunner') || invokeLoopbackConnectRpcJson;
  const postWriteRpcRunner = ownKey(opts, 'postWriteRpcRunner') || invokePostWriteRpc;
  const recordDiag = ownKey(opts, 'recordDiag') || (() => {});
  const normalizedSpec = normalizeScopeActionSpec(actionSpec);
  if (!normalizedSpec || !baseRpcSpec) {
    return {
      ok: false,
      scopeId,
      actionId,
      reason: 'ERR_CONFIG_ACTION_NOT_SUPPORTED',
      diagnostic: normalizeHostDiagnostic('ERR_CONFIG_ACTION_NOT_SUPPORTED'),
    };
  }
  const ctx = {
    scopeId,
    actionId,
    actionSpec: normalizedSpec,
    baseRpcSpec,
    payload: payload && typeof payload === 'object' ? payload : {},
    allowOpenExternal: Boolean(allowOpenExternal),
    openExternalUrl,
    rpcJsonRunner,
    postWriteRpcRunner,
    recordDiag,
  };
  if (normalizedSpec.kind === CONFIG_ACTION_KINDS.STATE_MAP) return runStateMapAction(ctx);
  if (normalizedSpec.kind === CONFIG_ACTION_KINDS.OAUTH_START) return runOAuthStartAction(ctx);
  if (normalizedSpec.kind === CONFIG_ACTION_KINDS.OAUTH_COMPLETE) return runOAuthCompleteAction(ctx);
  if (normalizedSpec.kind === CONFIG_ACTION_KINDS.OAUTH_DISCONNECT) return runOAuthDisconnectAction(ctx);
  if (normalizedSpec.kind === CONFIG_ACTION_KINDS.SERVER_REFRESH) return runServerRefreshAction(ctx);
  return {
    ok: false,
    scopeId,
    actionId,
    reason: 'ERR_CONFIG_ACTION_NOT_SUPPORTED',
    diagnostic: normalizeHostDiagnostic('ERR_CONFIG_ACTION_NOT_SUPPORTED'),
  };
}

module.exports = {
  isSafeOAuthUrl,
  projectStateMap,
  normalizeScopeActionSpec,
  executeScopeAction,
};
