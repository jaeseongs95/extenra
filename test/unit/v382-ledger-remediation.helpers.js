'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { detectManifestPermissionExpansion, installAddonFromGitHub } = require('../../src/runtime/main/github-addon-installer');

const { createUpdateManager } = require('../../src/runtime/main/update-manager');

const { loadTrustPolicyFile } = require('../../src/runtime/main/trust-verifier');

const { readRemoteBridgeConfigFile, createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');

const {
  hasActiveUserGesture,
  validateSafeExportFilename,
  validateSafeExportMime,
} = require('../../src/runtime/renderer/browser-io');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

module.exports = {
  assert,
  fs,
  os,
  path,
  detectManifestPermissionExpansion,
  installAddonFromGitHub,
  createUpdateManager,
  loadTrustPolicyFile,
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
  hasActiveUserGesture,
  validateSafeExportFilename,
  validateSafeExportMime,
  scanUnsafeSinksAst,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  buildDeterministicTarGz,
};
