'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const { validateAddonManifest, RESERVED_SETTINGS_BRIDGE_FILES } = require('../../src/core/manifest-validator');

const {
  createDefaultTrustedSourcesPolicy,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  updateTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  parseSha256SumsText,
  verifyEd25519Signature,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
} = require('../../src/runtime/main/trusted-asset-verifier');

const {
  installAddonFromGitHub,
  isTransientFsLockError,
  removePathWithRetries,
  renamePathWithRetries,
  syncPluginDirectoryPreservingData,
  writeAtomicUtf8File,
} = require('../../src/runtime/main/github-addon-installer');

const {
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  applyHostUpdate,
} = require('../../src/runtime/main/host-self-updater');

const { createUpdateManager } = require('../../src/runtime/main/update-manager');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { initMain } = require('../../src/runtime/main/init-main');

const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');

const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');

const { createCliApp } = require('../../src/cli/main');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { createTestHost } = require('../../packages/sdk/src');

const { buildDeterministicTarGz, packRuntimeRelease } = require('../../scripts/pack-runtime-release');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function generateEd25519Pair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signEd25519Base64(contentStr, privateKeyPem) {
  const sig = crypto.sign(null, Buffer.from(contentStr, 'utf8'), crypto.createPrivateKey(privateKeyPem));
  return Buffer.from(sig.toString('base64') + '\n', 'utf8');
}

function buildValidFakeRuntimeDir(rootDir, { overrideContent = null } = {}) {
  const rtDir = path.join(rootDir, 'dist', 'runtime');
  fs.mkdirSync(path.join(rtDir, 'main'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'preload'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(rtDir, 'tools'), { recursive: true });
  const files = {
    'main/init-main.js': overrideContent || "'use strict'; module.exports = { initMain() {}, createHostRuntimeController() {} };\n",
    'preload/preload-bridge.cjs': "'use strict';\n",
    'renderer/kernel-bundle.cjs': "globalThis.__addonHostKernel = { boot() {} };\n",
    'tools/build-remote-cli.cjs': "'use strict';\n",
  };
  const manifestFiles = {};
  const hasher = crypto.createHash('sha256');
  const keys = Object.keys(files).sort();
  for (const rel of keys) {
    const full = path.join(rtDir, ...rel.split('/'));
    fs.writeFileSync(full, files[rel], 'utf8');
    const hex = sha256(files[rel]);
    manifestFiles[rel] = hex;
    hasher.update(`${rel}\0${hex}\n`, 'utf8');
  }
  const rootSha = hasher.digest('hex');
  const buildSha8 = rootSha.slice(0, 8);
  const manifestObj = {
    schemaVersion: 1,
    buildSha8,
    buildSha256: rootSha,
    fileCount: keys.length,
    files: manifestFiles,
  };
  fs.writeFileSync(path.join(rtDir, 'build-manifest.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
  return { rtDir, buildSha8, buildSha256: rootSha };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  normalizeManifest,
  validateAddonManifest,
  RESERVED_SETTINGS_BRIDGE_FILES,
  createDefaultTrustedSourcesPolicy,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  updateTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  parseSha256SumsText,
  verifyEd25519Signature,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
  installAddonFromGitHub,
  isTransientFsLockError,
  removePathWithRetries,
  renamePathWithRetries,
  syncPluginDirectoryPreservingData,
  writeAtomicUtf8File,
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  applyHostUpdate,
  createUpdateManager,
  createHostAdminService,
  initMain,
  wrapHostBridgePort,
  createHostSettingsUi,
  IPC_CHANNELS,
  buildHostLoaderScriptSource,
  createElectronAddonStorePort,
  createElectronHostLifecyclePort,
  createCliApp,
  ANTIGRAVITY_HOST_PROFILE,
  createTestHost,
  buildDeterministicTarGz,
  packRuntimeRelease,
  sha256,
  generateEd25519Pair,
  signEd25519Base64,
  buildValidFakeRuntimeDir,
};
