'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { execFile } = require('node:child_process');

const acorn = require('acorn');

const { scanUnsafeSinksAst, cmdInit, cmdCheck } = require('../../packages/sdk/bin/ag-addon');

const {
  verifyAddonRendererAst,
  buildRemoteRuntimeBundleSource,
  readPackageVersion,
  REMOTE_BROWSER_MODULES,
} = require('../../scripts/build-remote');

const { readHostVersion } = require('../../scripts/build-hub');

const {
  isUnsafePlatformPath,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  arePathsEquivalentOnFs,
} = require('../../src/adapters/fs-safety');

const { writeFileScopeSnapshot, writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');

const { writeSettingsFileSnapshotAsync } = require('../../src/runtime/main/settings-bridge');

const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');

const { pruneBackups, installAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const {
  spawnAppDetached,
  spawnAppDetachedAsync,
  runDetachedHandoffReconcile,
  resolveExternalNodeExecutable,
  isPathInsideDir,
} = require('../../src/adapters/electron/update-reconciler');

const { isCommandOnPath } = require('../../src/runtime/main/host-admin-service');

const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const domGuard = require('../../src/adapters/remote-web/dom-guard');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');

const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');

const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const { EventEmitter } = require('node:events');

const { resolvePluginSyncTempRoot, syncInPlacePreservingData } = require('../../src/runtime/main/github-addon-installer');

const { scrubOwnRequireFromNodeOptions } = require('../../src/adapters/electron/env-launcher-transport');

const {
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafeAsync,
} = require('../../src/adapters/fs-safety');

const { SECRETS_PERSISTENCE_MODES } = require('../../src/core/domain-enums');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function rmSafe(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (_err) {
    // Best-effort temp cleanup.
  }
}

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = makeTempDir('extenra-t-');
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        rmSafe(tmpDir);
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  execFile,
  acorn,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  verifyAddonRendererAst,
  buildRemoteRuntimeBundleSource,
  readPackageVersion,
  REMOTE_BROWSER_MODULES,
  readHostVersion,
  isUnsafePlatformPath,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  arePathsEquivalentOnFs,
  writeFileScopeSnapshot,
  writeFileScopeSnapshotAsync,
  writeSettingsFileSnapshotAsync,
  createSecretsVault,
  pruneBackups,
  installAsarAddonHost,
  ANTIGRAVITY_HOST_PROFILE,
  spawnAppDetached,
  spawnAppDetachedAsync,
  runDetachedHandoffReconcile,
  resolveExternalNodeExecutable,
  isPathInsideDir,
  isCommandOnPath,
  createRemoteHostTransport,
  createRemoteHostBridge,
  domGuard,
  createLoopbackPortAllocator,
  createPluginStorageStore,
  planAddonExecution,
  createHostRuntimeController,
  IPC_CHANNELS,
  EventEmitter,
  resolvePluginSyncTempRoot,
  syncInPlacePreservingData,
  scrubOwnRequireFromNodeOptions,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafeAsync,
  SECRETS_PERSISTENCE_MODES,
  snapshotRendererBundleInMemory,
  makeTempDir,
  rmSafe,
  runIsolatedNodeCjs,
};
