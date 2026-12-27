'use strict';

/**
 * Vendor- and runtime-neutral segregated CLI ports (ISP / DIP / OCP).
 *
 * `src/cli/` depends ONLY on these small, host-neutral interfaces rather than
 * concrete host adapters, file locks, or runtime-specific archive formats.
 *
 * Option B-Clean (TC-014 LSP): HOST_LIFECYCLE_PORT_METHODS (6) and
 * ADDON_STORE_PORT_METHODS (4) are strictly preserved unchanged.
 * Optional TrustPolicyPort is segregated in `src/core/trust-policy-port.js`.
 */

const { TRUST_POLICY_PORT_METHODS, assertTrustPolicyPort } = require('./trust-policy-port');

const HOST_LIFECYCLE_PORT_METHODS = Object.freeze([
  'validateProfile',
  'resolveContext',
  'getHostStatus',
  'diagnoseHost',
  'installHost',
  'rollbackHost',
]);

const ADDON_STORE_PORT_METHODS = Object.freeze([
  'planAddons',
  'validateManifest',
  'registerManifest',
  'unregisterManifest',
]);

function assertPortMethods(port, requiredMethods, errorPrefix) {
  if (!port || typeof port !== 'object') {
    throw new Error(`${errorPrefix}:INVALID_PORT`);
  }
  for (const method of requiredMethods) {
    if (typeof port[method] !== 'function') {
      throw new Error(`${errorPrefix}:MISSING_METHOD:${method}`);
    }
  }
  return port;
}

/**
 * @typedef {object} HostLifecyclePort
 * @property {(profile: object) => object} validateProfile
 * @property {(profile?: object, env?: Record<string, string | undefined>, overrides?: object | null) => object} resolveContext
 * @property {(ctx: object) => object} getHostStatus
 * @property {(ctx: object) => object} diagnoseHost
 * @property {(ctx: object, opts?: object) => Record<string, unknown>} installHost
 * @property {(ctx: object, opts?: object) => Record<string, unknown>} rollbackHost
 * @property {(ctx: object, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [updateHost]
 * @property {(ctx: object, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [reconcileHost]
 * @property {(ctx: object, opts?: object) => Record<string, unknown>} [upgradeHost]
 * @property {(ctx: object, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [launchHost]
 */

/**
 * @typedef {object} AddonStorePort
 * @property {(ctx: object, opts?: object) => object} planAddons
 * @property {(ctx: object, manifest: Record<string, unknown>, opts?: object) => object} validateManifest
 * @property {(ctx: object, manifest: Record<string, unknown>, opts?: object) => object} registerManifest
 * @property {(ctx: object, pluginId: string, opts?: object) => object} unregisterManifest
 * @property {(ctx: object, pluginId: string, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [updatePlugin]
 * @property {(ctx: object, pluginId: string, repoUrl: string, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [bindPluginSource]
 * @property {(ctx: object, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [checkUpdates]
 * @property {(ctx: object, payload?: object | null, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [manageTrustedSources]
 * @property {(ctx: object, repoUrl: string, opts?: object) => Record<string, unknown> | Promise<Record<string, unknown>>} [installFromGitHub]
 */

/**
 * Asserts that a host lifecycle adapter implements all {@link HostLifecyclePort} methods.
 *
 * @param {HostLifecyclePort} port
 * @returns {HostLifecyclePort}
 */
function assertHostLifecyclePort(port) {
  return assertPortMethods(port, HOST_LIFECYCLE_PORT_METHODS, 'ERR_HOST_LIFECYCLE_PORT');
}

/**
 * Asserts that an addon store adapter implements all {@link AddonStorePort} methods.
 *
 * @param {AddonStorePort} port
 * @returns {AddonStorePort}
 */
function assertAddonStorePort(port) {
  return assertPortMethods(port, ADDON_STORE_PORT_METHODS, 'ERR_ADDON_STORE_PORT');
}

module.exports = {
  HOST_LIFECYCLE_PORT_METHODS,
  ADDON_STORE_PORT_METHODS,
  TRUST_POLICY_PORT_METHODS,
  assertHostLifecyclePort,
  assertAddonStorePort,
  assertTrustPolicyPort,
};
