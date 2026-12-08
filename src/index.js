'use strict';

/**
 * Extenra Public Node.js API Entry (`require('extenra')`).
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
 * Public adapter helper `getDefaultCliApp`.
 *
 * @returns {unknown}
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

// Deduplicate re-exported facade symbols so every public key has a single authoritative source module.
const {
  TRUST_POLICY_PORT_METHODS: _hostPortsTrustMethods,
  assertTrustPolicyPort: _hostPortsAssertTrust,
  ...hostPortsUnique
} = hostPorts;
const {
  acquireExclusiveLockDetailed: _asarLockDetailed,
  acquireExclusiveLock: _asarLock,
  releaseExclusiveLock: _asarUnlock,
  writeAtomicSync: _asarWriteAtomic,
  ...asarPatcherUnique
} = asarPatcher;

module.exports = {
  ...domainEnums,
  ...hostProfilePort,
  ...nodeVersionGuard,
  ...hostPortsUnique,
  ...trustPolicyPort,
  ...fsPort,
  ...manifestNormalizer,
  ...manifestValidator,
  ...netPolicy,
  ...uiSchemaValidator,
  ...serviceBusPolicy,
  ...slotRegistry,
  ...lifecycleCoordinator,
  ...nodeFsPort,
  ...fsLockAtomic,
  ...electronHostProfilePort,
  ...electronHostLifecyclePort,
  ...electronAddonStorePort,
  ...trustPolicyStore,
  ...configReader,
  ...asarPatcherUnique,
  ...asarPatchTransport,
  ...envLauncherTransport,
  ...hostLoaderBuilder,
  ...antigravityProfile,
  ...antigravityRemoteWebProfile,
  ...remoteWebAdapter,
  ...trustedAssetVerifier,
  ...hostSelfUpdater,
  ...updateManager,
  ...cliFactory,
  getDefaultCliApp,
  loadHostProfileFromFile: (...args) => getDefaultCliApp().loadHostProfileFromFile(...args),
  resolveContext: (...args) => getDefaultCliApp().resolveContext(...args),
  buildStatusReport: (...args) => getDefaultCliApp().buildStatusReport(...args),
  buildDoctorReport: (...args) => getDefaultCliApp().buildDoctorReport(...args),
  validateAddonManifestFile: (...args) => getDefaultCliApp().validateAddonManifestFile(...args),
  registerAddonManifestFile: (...args) => getDefaultCliApp().registerAddonManifestFile(...args),
  unregisterAddonManifest: (...args) => getDefaultCliApp().unregisterAddonManifest(...args),
  getHelpText: (...args) => getDefaultCliApp().getHelpText(...args),
  runCli: (...args) => getDefaultCliApp().runCli(...args),
};
