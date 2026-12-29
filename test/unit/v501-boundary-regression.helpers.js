'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { analyzeEstreeProgram, isLinearTimeSafeRegex } = require('../../packages/sdk/src/js-sink-analyzer');

const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
} = require('../../src/adapters/fs-safety');

const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../../src/adapters/fs-lock-atomic');

const {
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
} = require('../../src/adapters/remote-web/origin-guard');

const {
  sanitizeBusPayload,
  validateServicePermissions,
} = require('../../src/core/service-bus-policy');

const {
  buildDeterministicTarGz,
  packRuntimeRelease,
} = require('../../scripts/pack-runtime-release');

const buildRemote = require('../../scripts/build-remote');

const {
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
  createTestHost,
} = require('../../packages/sdk/src/test-host');

const {
  readRemotePreferencesFile,
  readHostPreferencesFile,
} = require('../../src/runtime/main/host-admin-service');

const {
  checkAncestorSymlinks,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');

const {
  createElectronAddonStorePort,
} = require('../../src/adapters/electron/electron-addon-store-port');

const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_err) {
    // best-effort temp cleanup
  }
}

function parseProgram(source) {
  return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
}

function analyzeSource(source) {
  return analyzeEstreeProgram(parseProgram(source));
}

const http = require('node:http');

const { execFileSync } = require('node:child_process');

const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');

const {
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
} = require('../../src/runtime/main/remote-bridge-server');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const {
  resolveDistAssets,
  startRemoteLanServer,
} = require('../../src/adapters/remote-web/remote-lan-server');

const {
  createElectronHostLifecyclePort,
} = require('../../src/adapters/electron/electron-host-lifecycle-port');

function loadFreshWithGlobalOverrides(modulePath, overrides) {
  const resolved = require.resolve(modulePath);
  const savedDescs = new Map();
  const prevCached = require.cache[resolved];
  delete require.cache[resolved];
  try {
    for (const [key, val] of Object.entries(overrides)) {
      savedDescs.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      if (val === undefined) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: undefined });
      } else {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: val });
      }
    }
    return require(resolved);
  } finally {
    for (const [key, desc] of savedDescs.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    if (prevCached) require.cache[resolved] = prevCached;
    else delete require.cache[resolved];
  }
}

const {
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectoryAsync,
} = require('../../src/adapters/fs-safety');

const {
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');

const {
  resolveBuildRemoteCommand,
} = require('../../src/runtime/main/host-admin-service');

const { cmdBuildOrPack } = require('../../packages/sdk/bin/ag-addon');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { createScopedTrustedTypesGuard } = require('../../src/adapters/remote-web/trusted-types-guard');

const { installAsarAddonHost, rollbackAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { validateSafeCssText, scopeCssToOwner } = require('../../src/runtime/renderer/style-manager');

const { cmdInit, cmdCheck } = require('../../packages/sdk/bin/ag-addon');

const { acquireExclusiveLock } = require('../../src/adapters/fs-lock-atomic');

const {
  validateRawUrlSyntax,
  normalizeHostName,
  isPrivateOrReservedIp,
  evaluateNetRequest,
} = require('../../src/core/net-policy');

const { diagnoseAsarState } = require('../../src/adapters/electron/asar-patcher');

const { safeJsonStringify } = require('../../src/core/primordial-json');

const { buildCuratedAllInOneMetaHeader } = require('../../scripts/build-hub');

const {
  validateAllowedGitHubUrl,
  extractTarGzSafe,
} = require('../../src/runtime/main/github-addon-installer');

const { pickLanIpv4Address } = require('../../src/adapters/remote-web/remote-lan-server');

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  acorn,
  REPO_ROOT,
  analyzeEstreeProgram,
  isLinearTimeSafeRegex,
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
  sanitizeBusPayload,
  validateServicePermissions,
  buildDeterministicTarGz,
  packRuntimeRelease,
  buildRemote,
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
  createTestHost,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  checkAncestorSymlinks,
  createConfigBridge,
  createElectronAddonStorePort,
  LOCK_ERROR_CODES,
  makeTempDir,
  cleanupDir,
  parseProgram,
  analyzeSource,
  http,
  execFileSync,
  createSecretsVault,
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
  createNetFetchBroker,
  resolveDistAssets,
  startRemoteLanServer,
  createElectronHostLifecyclePort,
  loadFreshWithGlobalOverrides,
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectoryAsync,
  writeFileScopeSnapshot,
  resolveBuildRemoteCommand,
  cmdBuildOrPack,
  createHostAdminService,
  createScopedTrustedTypesGuard,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  ANTIGRAVITY_HOST_PROFILE,
  validateSafeCssText,
  scopeCssToOwner,
  cmdInit,
  cmdCheck,
  acquireExclusiveLock,
  validateRawUrlSyntax,
  normalizeHostName,
  isPrivateOrReservedIp,
  evaluateNetRequest,
  diagnoseAsarState,
  safeJsonStringify,
  buildCuratedAllInOneMetaHeader,
  validateAllowedGitHubUrl,
  extractTarGzSafe,
  pickLanIpv4Address,
};
