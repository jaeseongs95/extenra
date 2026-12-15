'use strict';

/**
 * Extenra Public Node.js API Entry (`require('@extenra/host')`).
 * Re-exports runtime-neutral core policies, Node/Electron adapters, host profiles,
 * update/trust verifiers, and the lazy host-agnostic CLI controller.
 */

const domainEnums = require('./core/domain-enums');
const hostProfilePort = require('./core/host-profile-port');
const nodeVersionGuard = require('./core/node-version-guard');
const hostPorts = require('./core/host-ports');
const trustPolicyPort = require('./core/trust-policy-port');
const fsPort = require('./core/fs-port');
const manifestNormalizer = require('./core/manifest-normalizer');
const manifestValidator = require('./core/manifest-validator');
const netPolicy = require('./core/net-policy');
const uiSchemaValidator = require('./core/ui-schema-validator');
const serviceBusPolicy = require('./core/service-bus-policy');
const slotRegistry = require('./core/slot-registry');
const lifecycleCoordinator = require('./core/lifecycle-coordinator');
const nodeFsPort = require('./adapters/node-fs-port');
const fsLockAtomic = require('./adapters/fs-lock-atomic');
const electronHostProfilePort = require('./adapters/electron/electron-host-profile-port');
const electronHostLifecyclePort = require('./adapters/electron/electron-host-lifecycle-port');
const electronAddonStorePort = require('./adapters/electron/electron-addon-store-port');
const trustPolicyStore = require('./adapters/electron/trust-policy-store');
const configReader = require('./adapters/electron/config-reader');
const asarPatcher = require('./adapters/electron/asar-patcher');
const asarPatchTransport = require('./adapters/electron/asar-patch-transport');
const envLauncherTransport = require('./adapters/electron/env-launcher-transport');
const hostLoaderBuilder = require('./adapters/electron/host-loader-builder');
const antigravityProfile = require('./profiles/antigravity');
const antigravityRemoteWebProfile = require('./profiles/antigravity-remote-web');
const remoteWebAdapter = require('./adapters/remote-web');
const trustedAssetVerifier = require('./runtime/main/trusted-asset-verifier');
const hostSelfUpdater = require('./runtime/main/host-self-updater');
const updateManager = require('./runtime/main/update-manager');
const cliFactory = require('./cli/main');

// Lazy default CLI app factory (zero side effects or eager instantiation at module import time)
let cachedDefaultCliApp = null;
/**
 * Lazily instantiates and caches the default Electron host CLI application controller.
 *
 * @returns {ReturnType<typeof cliFactory.createCliApp>}
 */
function getDefaultCliApp() {
  if (!cachedDefaultCliApp) {
    cachedDefaultCliApp = cliFactory.createCliApp({
      hostLifecycle: electronHostLifecyclePort.createElectronHostLifecyclePort(),
      addonStore: electronAddonStorePort.createElectronAddonStorePort(),
      trustPolicy: trustPolicyStore.createElectronTrustPolicyPort(),
      defaultProfile: antigravityProfile.ANTIGRAVITY_HOST_PROFILE,
    });
  }
  return cachedDefaultCliApp;
}

/**
 * Loads and validates a host profile definition JSON file using the default CLI controller.
 *
 * @param {string} profilePath
 * @returns {Record<string, unknown>}
 */
function loadHostProfileFromFile(profilePath) {
  return getDefaultCliApp().loadHostProfileFromFile(profilePath);
}

/**
 * Resolves the active host profile and filesystem paths from overrides and host profile.
 *
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function resolveContext(overrides, profile) {
  return getDefaultCliApp().resolveContext(overrides, profile);
}

/**
 * Builds a structured installation, patch, and addon inventory status report for the target host.
 *
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function buildStatusReport(overrides, profile) {
  return getDefaultCliApp().buildStatusReport(overrides, profile);
}

/**
 * Runs host diagnostic checks and returns a structured doctor report.
 *
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function buildDoctorReport(overrides, profile) {
  return getDefaultCliApp().buildDoctorReport(overrides, profile);
}

/**
 * Validates an addon manifest JSON file on disk against `AddonManifest.v4` and host constraints.
 *
 * @param {string} manifestFilePath
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function validateAddonManifestFile(manifestFilePath, overrides, profile) {
  return getDefaultCliApp().validateAddonManifestFile(manifestFilePath, overrides, profile);
}

/**
 * Registers a validated addon manifest JSON file into the host addon registry directory.
 *
 * @param {string} manifestFilePath
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function registerAddonManifestFile(manifestFilePath, overrides, profile) {
  return getDefaultCliApp().registerAddonManifestFile(manifestFilePath, overrides, profile);
}

/**
 * Removes an addon manifest registration by plugin identifier from the host addon directory.
 *
 * @param {string} pluginId
 * @param {Record<string, unknown> | null} [overrides]
 * @param {Record<string, unknown>} [profile]
 * @returns {Record<string, unknown>}
 */
function unregisterAddonManifest(pluginId, overrides, profile) {
  return getDefaultCliApp().unregisterAddonManifest(pluginId, overrides, profile);
}

/**
 * Returns formatted CLI usage and command reference help text.
 *
 * @returns {string}
 */
function getHelpText() {
  return getDefaultCliApp().getHelpText();
}

/**
 * Executes the Extenra host CLI with the given command-line arguments.
 *
 * @param {string[]} [argv]
 * @returns {Promise<Record<string, unknown>>}
 */
function runCli(argv) {
  return getDefaultCliApp().runCli(argv);
}

function copyOwnDescriptors(target, source, omitKeys = null) {
  const descriptors = Object.getOwnPropertyDescriptors(source);
  for (const key of Object.keys(descriptors)) {
    if (omitKeys && omitKeys.has(key)) continue;
    Object.defineProperty(target, key, descriptors[key]);
  }
}

const HOST_PORTS_OMIT = new Set(['TRUST_POLICY_PORT_METHODS', 'assertTrustPolicyPort']);
const ASAR_PATCHER_OMIT = new Set([
  'acquireExclusiveLockDetailed',
  'acquireExclusiveLock',
  'releaseExclusiveLock',
  'writeAtomicSync',
]);

// Preserve property descriptors (including defensive Set/RegExp getters) across all facade re-exports.
const publicExports = {};
for (const [mod, omit] of [
  [domainEnums, null],
  [hostProfilePort, null],
  [nodeVersionGuard, null],
  [hostPorts, HOST_PORTS_OMIT],
  [trustPolicyPort, null],
  [fsPort, null],
  [manifestNormalizer, null],
  [manifestValidator, null],
  [netPolicy, null],
  [uiSchemaValidator, null],
  [serviceBusPolicy, null],
  [slotRegistry, null],
  [lifecycleCoordinator, null],
  [nodeFsPort, null],
  [fsLockAtomic, null],
  [electronHostProfilePort, null],
  [electronHostLifecyclePort, null],
  [electronAddonStorePort, null],
  [trustPolicyStore, null],
  [configReader, null],
  [asarPatcher, ASAR_PATCHER_OMIT],
  [asarPatchTransport, null],
  [envLauncherTransport, null],
  [hostLoaderBuilder, null],
  [antigravityProfile, null],
  [antigravityRemoteWebProfile, null],
  [remoteWebAdapter, null],
  [trustedAssetVerifier, null],
  [hostSelfUpdater, null],
  [updateManager, null],
  [cliFactory, null],
]) {
  copyOwnDescriptors(publicExports, mod, omit);
}
copyOwnDescriptors(publicExports, {
  getDefaultCliApp,
  loadHostProfileFromFile,
  resolveContext,
  buildStatusReport,
  buildDoctorReport,
  validateAddonManifestFile,
  registerAddonManifestFile,
  unregisterAddonManifest,
  getHelpText,
  runCli,
});

module.exports = Object.freeze(publicExports);
