'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const { validateAddonManifest } = require('../../src/core/manifest-validator');

const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');

const { createSlotRegistry } = require('../../src/core/slot-registry');

const { getPrivilegedRequirements } = require('../../src/core/trust-policy-port');

const { validateHostProfile } = require('../../src/core/host-profile-port');

const {
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
  resolveAntigravityConfigScopes,
} = require('../../src/profiles/antigravity');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { wrapHostBridgePort, isValidHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createConfigBridge } = require('../../src/runtime/main/config-bridge');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const V4_BUNDLE_SPEC = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

function makeTmpDir(prefix = 'agy-v23-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeBaseManifest(overrides = {}) {
  const { compatibility, entry, ...rest } = overrides;
  return {
    schemaVersion: 4,
    pluginId: 'test-v23-addon',
    displayName: 'Test v2.3 Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    compatibility: {
      minHostVersion: '2.3.0',
      ...(compatibility || {}),
    },
    capabilities: ['renderer'],
    entry: entry || {
      rendererBundle: V4_BUNDLE_SPEC,
    },
    isolation: {
      noTranslate: true,
      i18nSelfManaged: true,
    },
    ...rest,
  };
}

function makeMockDom() {
  const makeEl = (tag) => {
    const attrs = {};
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      style: {},
      children: [],
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      getAttribute(k) {
        return attrs[k] || null;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
      },
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
        c.parentNode = null;
      },
    };
  };
  const body = makeEl('body');
  return {
    body,
    head: body,
    documentElement: body,
    createElement: makeEl,
    addEventListener() {},
    removeEventListener() {},
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  validateAddonManifest,
  planAddonExecution,
  createSlotRegistry,
  getPrivilegedRequirements,
  validateHostProfile,
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
  resolveAntigravityConfigScopes,
  buildHostLoaderScriptSource,
  createNodeFileSystemPort,
  wrapHostBridgePort,
  isValidHostBridgePort,
  createRendererKernel,
  createConfigBridge,
  createHostRuntimeController,
  IPC_CHANNELS,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeTmpDir,
  sha256,
  makeBaseManifest,
  makeMockDom,
};
