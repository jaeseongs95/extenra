'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { validateSafeCssText } = require('../../src/runtime/renderer/style-manager');

const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');

const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');

const { normalizePublicUrl, encodePairingCode } = require('../../src/runtime/main/remote-bridge-server');

const { normalizeBridgeBaseUrl } = require('../../src/adapters/remote-web/remote-host-transport');

const { createManifestValidator, resolveConfinedScriptPath } = require('../../src/core/manifest-validator');

const { snapshotPluginBundleInMemory, executeInMemoryMainHookBundle } = require('../../src/runtime/main/trust-verifier');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { transformExactSize } = require('../../src/adapters/electron/asar-patcher');

const { normalizeUpdateBaseUrl, normalizeHostLibUrl } = require('../../scripts/build-remote');

const { createTestHost } = require('../../packages/sdk/src/index');

const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');

const PRELOAD_BRIDGE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'preload', 'preload-bridge.cjs');

module.exports = {
  assert,
  fs,
  os,
  path,
  validateSafeCssText,
  createSectionActionRegistry,
  createThemeAndI18n,
  normalizePublicUrl,
  encodePairingCode,
  normalizeBridgeBaseUrl,
  createManifestValidator,
  resolveConfinedScriptPath,
  snapshotPluginBundleInMemory,
  executeInMemoryMainHookBundle,
  createHostRuntimeController,
  ANTIGRAVITY_HOST_PROFILE,
  transformExactSize,
  normalizeUpdateBaseUrl,
  normalizeHostLibUrl,
  createTestHost,
  KERNEL_BUNDLE_PATH,
  PRELOAD_BRIDGE_PATH,
};
