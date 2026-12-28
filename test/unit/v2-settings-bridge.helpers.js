'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { validateAddonManifest, isReservedSettingsFileName } = require('../../src/core/manifest-validator');

const { getPrivilegedRequirements } = require('../../src/core/trust-policy-port');

const { createSlotRegistry } = require('../../src/core/slot-registry');

const { readSettingsFileSnapshot, createSettingsBridge } = require('../../src/runtime/main/settings-bridge');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function makeTrustedBridgeManifest(overrides = {}) {
  return {
    schemaVersion: 4,
    pluginId: 'sample-settings-plugin',
    displayName: 'Sample Settings Plugin',
    version: '2.1.0',
    trustLevel: 'trusted',
    compatibility: {
      hostProfile: 'antigravity-desktop',
      minHostVersion: '2.1.0',
    },
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    settingsBridge: { fileName: 'sample_settings.json' },
    isolation: { noTranslate: false, i18nSelfManaged: true, respectsNoTranslate: true },
    ...overrides,
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  validateAddonManifest,
  isReservedSettingsFileName,
  getPrivilegedRequirements,
  createSlotRegistry,
  readSettingsFileSnapshot,
  createSettingsBridge,
  createRendererKernel,
  makeTrustedBridgeManifest,
};
