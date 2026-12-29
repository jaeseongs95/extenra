'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const Module = require('node:module');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const domainEnums = require('../../src/core/domain-enums');

const sharedConstants = require('../../src/runtime/shared/constants');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const extenraIndex = require('../../src/index');

const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../../src/adapters/fs-lock-atomic');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');

const { verifyRemoteBundleAst, normalizeHostLibUrl, buildModularAddonUserscriptMetaHeader } = require('../../scripts/build-remote');

const { REMOTE_WRAPPER_PARAMS } = require('../../src/runtime/shared/plugin-module-emitter');

const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');

const { requestGitHubUrl, detectManifestPermissionExpansion } = require('../../src/runtime/main/github-addon-installer');

const agAddonCli = require('../../packages/sdk/bin/ag-addon');

const ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function assertBlocked(label, code) {
  const res = scanUnsafeSinksAst(code);
  assert.equal(res.ok, false, `Expected static analyzer to block: ${label}`);
  assert.ok(Array.isArray(res.violations) && res.violations.length > 0, `Expected violation details for: ${label}`);
}

function assertAllowed(label, code) {
  const res = scanUnsafeSinksAst(code);
  assert.equal(
    res.ok,
    true,
    `Expected benign pattern to pass: ${label}, got: ${JSON.stringify(res.violations)}`
  );
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  Module,
  scanUnsafeSinksAst,
  createTestHost,
  domainEnums,
  sharedConstants,
  createHostRuntimeController,
  extenraIndex,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  createNetFetchBroker,
  createToastAndDialogManager,
  verifyRemoteBundleAst,
  normalizeHostLibUrl,
  buildModularAddonUserscriptMetaHeader,
  REMOTE_WRAPPER_PARAMS,
  packRuntimeRelease,
  requestGitHubUrl,
  detectManifestPermissionExpansion,
  agAddonCli,
  ROOT,
  makeTempDir,
  rmSafe,
  assertBlocked,
  assertAllowed,
};
