'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
} = require('../../src/runtime/main/fs-safety');

const { loadTrustPolicyFile, readVerifiedRendererBundle } = require('../../src/runtime/main/trust-verifier');

const {
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  resolveRemoteBundleDescriptor,
} = require('../../src/runtime/main/remote-bridge-server');

const {
  readHostCliMetaFile,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  writeRemotePreferencesFileAtomic,
} = require('../../src/runtime/main/host-admin-service');

const { loadTrustedSourcesPolicy, saveTrustedSourcesPolicyAtomic } = require('../../src/runtime/main/trusted-asset-verifier');

const { createUpdateManager } = require('../../src/runtime/main/update-manager');

const { detectManifestPermissionExpansion, writeAtomicUtf8File } = require('../../src/runtime/main/github-addon-installer');

const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');

const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

module.exports = {
  assert,
  fs,
  os,
  path,
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
  loadTrustPolicyFile,
  readVerifiedRendererBundle,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  resolveRemoteBundleDescriptor,
  readHostCliMetaFile,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  writeRemotePreferencesFileAtomic,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  createUpdateManager,
  detectManifestPermissionExpansion,
  writeAtomicUtf8File,
  createSecretsVault,
  createPluginStorageStore,
  normalizeManifest,
  scanUnsafeSinksAst,
  LINK_DIR_TYPE,
  makeTmp,
};
