'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');

const acorn = require('acorn');

const { validateHostProfile } = require('../../src/core/host-profile-port');

const { isValidHostBridgePort, wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const {
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
} = require('../../src/profiles/antigravity-remote-web');

const {
  SecurityPolicyError,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
} = require('../../src/adapters/remote-web/origin-guard');

const {
  assertValidPolicyName,
  createScopedTrustedTypesGuard,
} = require('../../src/adapters/remote-web/trusted-types-guard');

const {
  createElementSafe,
  clearChildrenSafe,
  createShadowContainer,
} = require('../../src/adapters/remote-web/dom-guard');

const {
  redactSecrets,
  createRemoteHostBridge,
} = require('../../src/adapters/remote-web/remote-host-bridge');

const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');

const { ACTIVE_HOST_ATTR, bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const {
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  normalizeMv3Version,
  buildExtensionMatchPatterns,
  buildMv3ExtensionManifest,
} = require('../../src/adapters/remote-web/extension-manifest');

const { buildRendererKernelBundleSource } = require('../../scripts/build-runtime');

const {
  REMOTE_BROWSER_MODULES,
  verifyRemoteBundleAst,
  buildDistRemote,
} = require('../../scripts/build-remote');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

const V4_BUNDLE_SPEC = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

function makeModuleBundleAddon(pluginMeta, activateFn, extra = {}) {
  return {
    pluginMeta: { schemaVersion: 4, ...pluginMeta },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = activateFn;
      });
    },
    ...extra,
  };
}

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeTmpDir(prefix = 'agy-v23-rw-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function makeMockDom(origin = 'https://antigravity.google.com') {
  const byId = new Map();
  const listeners = new Map();

  function makeEl(tag) {
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag || 'DIV').toUpperCase(),
      style: {},
      textContent: '',
      parentNode: null,
      shadowRoot: null,
      get children() {
        return children;
      },
      get firstChild() {
        return children.length > 0 ? children[0] : null;
      },
      get isConnected() {
        return Boolean(this.parentNode || this === documentElement || this === body);
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'id') byId.set(val, this);
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(c) {
        c.parentNode = this;
        children.push(c);
        return c;
      },
      removeChild(c) {
        const idx = children.indexOf(c);
        if (idx >= 0) children.splice(idx, 1);
        c.parentNode = null;
        return c;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      attachShadow({ mode }) {
        const sr = makeEl('#shadow-root');
        sr.mode = mode;
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      },
      getRootNode() {
        let cur = this;
        while (cur.parentNode) cur = cur.parentNode;
        return cur;
      },
      querySelector(sel) {
        const slotHostMatch = /^\[data-remote-addon-host-slot-host="([^"]+)"\]$/.exec(sel);
        const queue = [...children];
        while (queue.length > 0) {
          const cur = queue.shift();
          if (slotHostMatch && cur.getAttribute('data-remote-addon-host-slot-host') === slotHostMatch[1]) {
            return cur;
          }
          if (cur.children && cur.children.length) queue.push(...cur.children);
        }
        return null;
      },
    };
    return el;
  }

  const documentElement = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  documentElement.appendChild(head);
  documentElement.appendChild(body);

  const doc = {
    documentElement,
    head,
    body,
    createElement: makeEl,
    getElementById(id) {
      const found = byId.get(String(id)) || null;
      return found && found.isConnected ? found : null;
    },
    querySelector(sel) {
      return documentElement.querySelector(sel);
    },
    addEventListener() {},
    removeEventListener() {},
  };

  const win = {
    location: { href: `${origin}/workspace`, origin },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
  };

  return { doc, win };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  spawnSync,
  acorn,
  validateHostProfile,
  isValidHostBridgePort,
  wrapHostBridgePort,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  SecurityPolicyError,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
  assertValidPolicyName,
  createScopedTrustedTypesGuard,
  createElementSafe,
  clearChildrenSafe,
  createShadowContainer,
  redactSecrets,
  createRemoteHostBridge,
  collectRemoteWebAddons,
  ACTIVE_HOST_ATTR,
  bootRemoteWebHost,
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  normalizeMv3Version,
  buildExtensionMatchPatterns,
  buildMv3ExtensionManifest,
  buildRendererKernelBundleSource,
  REMOTE_BROWSER_MODULES,
  verifyRemoteBundleAst,
  buildDistRemote,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeModuleBundleAddon,
  REPO_ROOT,
  makeTmpDir,
  sha256,
  makeMockDom,
};
