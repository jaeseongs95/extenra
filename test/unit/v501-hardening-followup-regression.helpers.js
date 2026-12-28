'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const acorn = require('../../packages/sdk/dist/acorn.cjs');

const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

const rootExports = require('../../src/index');

const remoteWebExports = require('../../src/adapters/remote-web');

const { MANIFEST_SCHEMA_V4 } = require('../../src/core/manifest-validator');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createStyleManager } = require('../../src/runtime/renderer/style-manager');

const { createSettingsTabCoordinator } = require('../../src/runtime/renderer/settings-tab-coordinator');

const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');

const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');

const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');

const { isNodeIgnored } = require('../../src/runtime/renderer/ignore-guard');

const { installAsarAddonHost, rollbackAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');

const { acquirePluginSyncLock, releasePluginSyncLock } = require('../../src/runtime/main/github-addon-installer');

const { ANTIGRAVITY_HOST_PROFILE: antigravityProfile } = require('../../src/profiles/antigravity');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

module.exports = {
  assert,
  fs,
  os,
  path,
  acorn,
  analyzeEstreeProgram,
  rootExports,
  remoteWebExports,
  MANIFEST_SCHEMA_V4,
  createRemoteHostBridge,
  createRendererKernel,
  createStyleManager,
  createSettingsTabCoordinator,
  createSettingsPageCoordinator,
  createSurfaceGeometry,
  createPlacementEngine,
  isNodeIgnored,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  acquirePluginSyncLock,
  releasePluginSyncLock,
  antigravityProfile,
  makeTempDir,
};
