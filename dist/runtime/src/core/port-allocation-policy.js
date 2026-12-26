'use strict';

const { CORE_ERROR_CODES } = require('./domain-enums');

/**
 * Pure vendor- & runtime-neutral Loopback Port Allocation Policy Engine (v3.9.0 — SOLID #0).
 *
 * ZERO Node.js built-in imports, ZERO vendor literals.
 *
 * Security invariants:
 * - Only explicitly declared `permissions.net.localLoopback` named targets on `trusted`
 *   plugins may allocate/resolve host-managed loopback ports (`127.0.0.1:<port>`).
 * - Blocks privileged (`< 1024`), invalid (`> 65535`), and reserved sensitive local
 *   daemon/devtools/bridge ports (`DEFAULT_RESERVED_DENY_PORTS` + runtime bridge port).
 * - Separates public lease metadata (renderer/IPC safe) from the per-lease CSPRNG
 *   authentication `leaseToken` (strictly confined to Main Process & host-owned
 *   `port-leases/<pluginId>.json`).
 */

const { NAMED_LOOPBACK_TARGET_RE } = require('./net-policy');

const MIN_ALLOCATABLE_PORT = 1024;
const MAX_ALLOCATABLE_PORT = 65535;
const DEFAULT_MAX_LEASES_PER_PLUGIN = 8;
const DEFAULT_MAX_GLOBAL_LEASES = 64;
const DEFAULT_ROTATE_COOLDOWN_MS = 2000;

const DEFAULT_RESERVED_DENY_PORTS = Object.freeze([
  2049, // NFS
  2375, // Docker unencrypted API
  2376, // Docker TLS API
  3306, // MySQL
  5432, // PostgreSQL
  5900, // VNC
  6379, // Redis
  9222, // Chromium DevTools Protocol
  9229, // Node.js Inspector
  11211, // Memcached
  19384, // Default Extenra Remote Bridge port
  27017, // MongoDB
]);

const PORT_ALLOCATIONS_FILENAME = 'port-allocations.json';
const PORT_LEASES_DIRNAME = 'port-leases';
const PORT_HEADER_TARGET = 'X-Addon-Host-Port-Target';
const PORT_HEADER_LEASE_ID = 'X-Addon-Host-Lease-Id';
const PORT_HEADER_LEASE_TOKEN = 'X-Addon-Host-Lease-Token';

const FORBIDDEN_TARGET_NAMES = new Set(['__proto__', 'constructor', 'prototype']);
const FORBIDDEN_PLUGIN_IDS = new Set(['__proto__', 'constructor', 'prototype', 'host']);
const RESERVED_DENY_PORT_SET = new Set(DEFAULT_RESERVED_DENY_PORTS);
const PORT_PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{1,63}$/;
const WINDOWS_RESERVED_PLUGIN_ID_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\s*(?:\.|$))/i;

/**
 * Validates whether a numeric TCP port lies within the unprivileged loopback allocation range.
 *
 * @param {number} port
 * @returns {boolean}
 */
function isValidPortNumber(port) {
  return typeof port === 'number' && Number.isInteger(port) && port >= MIN_ALLOCATABLE_PORT && port <= MAX_ALLOCATABLE_PORT;
}

/**
 * Validates a plugin identifier for loopback port allocation and lease storage.
 *
 * @param {string} pluginId
 * @returns {boolean}
 */
function isValidPortPluginId(pluginId) {
  if (typeof pluginId !== 'string' || !pluginId || pluginId !== pluginId.trim()) return false;
  if (
    pluginId.includes('..') ||
    pluginId.endsWith('.') ||
    FORBIDDEN_PLUGIN_IDS.has(pluginId) ||
    pluginId.startsWith('host.')
  ) {
    return false;
  }
  if (WINDOWS_RESERVED_PLUGIN_ID_RE.test(pluginId)) return false;
  return PORT_PLUGIN_ID_RE.test(pluginId);
}

/**
 * Validates a named loopback service target identifier.
 *
 * @param {string} name
 * @returns {boolean}
 */
function isValidPortTargetName(name) {
  if (typeof name !== 'string' || !name || name !== name.trim()) return false;
  if (FORBIDDEN_TARGET_NAMES.has(name)) return false;
  return NAMED_LOOPBACK_TARGET_RE.test(name);
}

/**
 * Checks whether a port is blocked by built-in or host-supplied deny lists.
 *
 * @param {number} port
 * @param {Iterable<number> | null} [extraDeniedPorts=null]
 * @returns {boolean}
 */
function isPortDenied(port, extraDeniedPorts = null) {
  if (!isValidPortNumber(port)) return true;
  if (RESERVED_DENY_PORT_SET.has(port)) return true;
  if (extraDeniedPorts === null || extraDeniedPorts === undefined) return false;
  if (extraDeniedPorts instanceof Set) {
    return extraDeniedPorts.has(port);
  }
  if (Array.isArray(extraDeniedPorts)) {
    return extraDeniedPorts.includes(port);
  }
  if (typeof extraDeniedPorts === 'object' && typeof extraDeniedPorts[Symbol.iterator] === 'function') {
    for (const denied of extraDeniedPorts) {
      if (denied === port) return true;
    }
    return false;
  }
  // Fail-closed on non-iterable malformed extraDeniedPorts argument
  return true;
}

/**
 * Authorizes a plugin's requested named loopback port target against its manifest policy binding.
 *
 * @param {Record<string, unknown> | null} pluginBinding
 * @param {string} targetName
 * @returns {{ ok: boolean, pluginId?: string, target?: string, reason?: string }}
 */
function authorizePluginPortTarget(pluginBinding, targetName) {
  if (
    !pluginBinding ||
    typeof pluginBinding !== 'object' ||
    !Object.hasOwn(pluginBinding, 'pluginId') ||
    typeof pluginBinding.pluginId !== 'string'
  ) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' };
  }
  const pluginId = pluginBinding.pluginId;
  if (!pluginId || !pluginId.trim()) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' };
  }
  if (pluginId !== pluginId.trim()) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (pluginId.includes('..') || pluginId.includes('/') || pluginId.includes('\\') || FORBIDDEN_TARGET_NAMES.has(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (!Object.hasOwn(pluginBinding, 'allowLoopback') || pluginBinding.allowLoopback !== true) {
    return { ok: false, reason: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED' };
  }
  if (!isValidPortPluginId(pluginId)) {
    return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
  }
  if (!isValidPortTargetName(targetName)) {
    return { ok: false, reason: 'ERR_PORT_TARGET_INVALID' };
  }
  const target = targetName;
  const declared =
    Object.hasOwn(pluginBinding, 'localLoopback') && Array.isArray(pluginBinding.localLoopback)
      ? pluginBinding.localLoopback
      : [];
  if (!declared.includes(target)) {
    return { ok: false, reason: 'ERR_PORT_TARGET_NOT_DECLARED' };
  }
  return { ok: true, pluginId, target };
}

/**
 * Strips sensitive `leaseToken` credentials from a lease record before exposing public metadata.
 * Always returns a frozen public lease view object (`{ ok: true, ... }` or `{ ok: false, reason }`).
 *
 * @param {Record<string, unknown> | null} lease
 * @returns {Readonly<Record<string, unknown>>}
 */
function sanitizePublicLeaseView(lease) {
  if (!lease || typeof lease !== 'object') {
    return Object.freeze({ ok: false, reason: 'ERR_PORT_LEASE_UNAVAILABLE' });
  }
  const port = lease.port;
  if (!isValidPortNumber(port)) {
    return Object.freeze({ ok: false, reason: 'ERR_PORT_LEASE_UNAVAILABLE' });
  }
  const preferredPort = lease.preferredPort;
  const hostPid = lease.hostPid;
  return Object.freeze({
    ok: true,
    pluginId: lease.pluginId,
    target: lease.target,
    host: '127.0.0.1',
    port,
    origin: `http://127.0.0.1:${port}`,
    leaseId: lease.leaseId,
    preferredPort: isValidPortNumber(preferredPort) ? preferredPort : null,
    fallbackUsed: Boolean(lease.fallbackUsed),
    allocatedAt: lease.allocatedAt,
    hostPid: Number.isInteger(hostPid) ? hostPid : null,
    reason: null,
  });
}

module.exports = {
  MIN_ALLOCATABLE_PORT,
  MAX_ALLOCATABLE_PORT,
  DEFAULT_MAX_LEASES_PER_PLUGIN,
  DEFAULT_MAX_GLOBAL_LEASES,
  DEFAULT_ROTATE_COOLDOWN_MS,
  DEFAULT_RESERVED_DENY_PORTS,
  PORT_ALLOCATIONS_FILENAME,
  PORT_LEASES_DIRNAME,
  PORT_HEADER_TARGET,
  PORT_HEADER_LEASE_ID,
  PORT_HEADER_LEASE_TOKEN,
  isValidPortNumber,
  isValidPortPluginId,
  isValidPortTargetName,
  isPortDenied,
  authorizePluginPortTarget,
  sanitizePublicLeaseView,
};
