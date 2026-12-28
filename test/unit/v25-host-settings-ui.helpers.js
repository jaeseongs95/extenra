'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');

const {
  DEFAULT_HOST_CLI_META_FILENAME,
  isCommandOnPath,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');

const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');

const { createHostSettingsUi, NAV_ATTR, PANE_ATTR } = require('../../src/runtime/renderer/host-settings-ui');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { loadRawManifestsFromDir, buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { snapshotPluginBundleInMemory, snapshotRendererBundleInMemory } = require('../../src/runtime/main/trust-verifier');

const V4_BUNDLE_SPEC = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };

const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { collectRemoteWebAddons } = require('../../src/adapters/remote-web/addon-collector');

const { ANTIGRAVITY_HOST_PROFILE, resolveAntigravityPaths } = require('../../src/profiles/antigravity');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

const { buildRendererKernelBundleSource } = require('../../scripts/build-runtime');

const { verifyRemoteBundleAst, parseCliArgs } = require('../../scripts/build-remote');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function sha256(str) {
  return crypto.createHash('sha256').update(str, 'utf8').digest('hex');
}

function createFakeDom() {
  class FakeElement {
    constructor(tagName, ownerDoc) {
      this.tagName = String(tagName || 'div').toUpperCase();
      this.nodeType = 1;
      this.attributes = new Map();
      this.style = {};
      this.disabled = false;
      this._text = '';
      this.className = '';
      Object.defineProperties(this, {
        ownerDocument: { value: ownerDoc, writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        children: { value: [], writable: true, configurable: true, enumerable: false },
        childNodes: { value: [], writable: true, configurable: true, enumerable: false },
        listeners: { value: new Map(), writable: true, configurable: true, enumerable: false },
        shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
        host: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }

    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === this.ownerDocument.documentElement || cur === this.ownerDocument.body) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    get firstChild() {
      return this.childNodes[0] || null;
    }

    get textContent() {
      if (this.childNodes.length === 0) return this._text;
      return this.childNodes.map((c) => c.textContent || '').join('');
    }

    set textContent(v) {
      this.childNodes = [];
      this.children = [];
      this._text = String(v == null ? '' : v);
    }

    setAttribute(k, v) {
      this.attributes.set(String(k), String(v));
      if (k === 'class') this.className = String(v);
    }

    getAttribute(k) {
      return this.attributes.has(String(k)) ? this.attributes.get(String(k)) : null;
    }

    removeAttribute(k) {
      this.attributes.delete(String(k));
    }

    appendChild(child) {
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      this.childNodes.push(child);
      if (child.nodeType === 1) this.children.push(child);
      return child;
    }

    insertBefore(child, ref) {
      if (!ref) return this.appendChild(child);
      if (!child) return child;
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      child.parentElement = this.nodeType === 1 ? this : null;
      const ci = this.childNodes.indexOf(ref);
      if (ci >= 0) this.childNodes.splice(ci, 0, child);
      else this.childNodes.push(child);
      if (child.nodeType === 1) {
        const ei = this.children.indexOf(ref);
        if (ei >= 0) this.children.splice(ei, 0, child);
        else this.children.push(child);
      }
      return child;
    }

    removeChild(child) {
      const idx = this.childNodes.indexOf(child);
      if (idx !== -1) this.childNodes.splice(idx, 1);
      const cIdx = this.children.indexOf(child);
      if (cIdx !== -1) this.children.splice(cIdx, 1);
      child.parentNode = null;
      child.parentElement = null;
      return child;
    }

    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }

    cloneNode(deep) {
      const copy = new FakeElement(this.tagName, this.ownerDocument);
      copy.className = this.className;
      for (const [k, v] of this.attributes.entries()) copy.attributes.set(k, v);
      copy.style = { ...this.style };
      if (deep) {
        for (const ch of this.childNodes) {
          copy.appendChild(ch.cloneNode(true));
        }
      }
      return copy;
    }

    attachShadow({ mode }) {
      const sr = new FakeElement('#shadow-root', this.ownerDocument);
      sr.nodeType = 11;
      sr.mode = mode;
      sr.host = this;
      this.shadowRoot = sr;
      return sr;
    }

    addEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      if (!this.listeners.has(key)) this.listeners.set(key, []);
      this.listeners.get(key).push(fn);
    }

    removeEventListener(type, fn, capture = false) {
      const key = `${type}:${capture ? 'cap' : 'bub'}`;
      const list = this.listeners.get(key);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }

    dispatchClick() {
      if (this.disabled) return;
      const ev = {
        target: this,
        isTrusted: true,
        defaultPrevented: false,
        stopped: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.stopped = true;
        },
      };
      // Capture phase top-down
      const ancestors = [];
      let cur = this.parentNode;
      while (cur) {
        ancestors.unshift(cur);
        cur = cur.parentNode;
      }
      for (const anc of ancestors) {
        const cap = anc.listeners.get('click:cap') || [];
        for (const fn of cap.slice()) fn(ev);
      }
      const own = this.listeners.get('click:bub') || [];
      for (const fn of own.slice()) fn(ev);
      if (!ev.stopped) {
        for (let i = ancestors.length - 1; i >= 0; i -= 1) {
          const bub = ancestors[i].listeners.get('click:bub') || [];
          for (const fn of bub.slice()) fn(ev);
          if (ev.stopped) break;
        }
      }
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }

    matches(selector) {
      const parts = String(selector || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      for (const p of parts) {
        if (p.startsWith('[') && p.endsWith(']')) {
          const inner = p.slice(1, -1);
          const eq = inner.indexOf('=');
          if (eq === -1) {
            if (this.attributes.has(inner)) return true;
          } else {
            const k = inner.slice(0, eq).trim();
            const val = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, '');
            if (this.getAttribute(k) === val) return true;
          }
        } else if (p.startsWith('.')) {
          const cls = p.slice(1);
          if (String(this.className || '').split(/\s+/).includes(cls)) return true;
        } else if (p.toUpperCase() === this.tagName) {
          return true;
        }
      }
      return false;
    }

    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const ch of node.children || []) {
          if (ch.matches(selector)) out.push(ch);
          walk(ch);
        }
      };
      walk(this);
      return out;
    }

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  class FakeTextNode {
    constructor(text) {
      this.nodeType = 3;
      this.textContent = String(text);
      Object.defineProperties(this, {
        parentNode: { value: null, writable: true, configurable: true, enumerable: false },
        parentElement: { value: null, writable: true, configurable: true, enumerable: false },
      });
    }
    cloneNode() {
      return new FakeTextNode(this.textContent);
    }
  }

  const doc = {
    documentElement: null,
    body: null,
    head: null,
    createElement(tag) {
      return new FakeElement(tag, doc);
    },
    createElementNS(_ns, tag) {
      return new FakeElement(tag, doc);
    },
    createTextNode(text) {
      return new FakeTextNode(text);
    },
    querySelectorAll(selector) {
      return doc.documentElement.querySelectorAll(selector);
    },
    querySelector(selector) {
      return doc.documentElement.querySelector(selector);
    },
  };
  doc.documentElement = new FakeElement('html', doc);
  doc.documentElement.lang = 'ko';
  doc.head = new FakeElement('head', doc);
  doc.body = new FakeElement('body', doc);
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  return { doc, FakeElement };
}

function setupFixtureEnv() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v25-'));
  const hostDataDir = path.join(tmpDir, '.gemini', 'antigravity');
  const addonsDir = path.join(hostDataDir, 'addons.d');
  const pluginsRootDir = path.join(tmpDir, '.gemini', 'config', 'plugins');
  const remoteDistDir = path.join(hostDataDir, 'remote-dist');
  const trustPolicyPath = path.join(hostDataDir, 'trust-policy.json');
  const remotePrefsPath = path.join(hostDataDir, 'remote-preferences.json');

  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });

  // 1. Trusted renderer plugin (remote-compatible)
  const p1Dir = path.join(pluginsRootDir, 'ko-translator');
  fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
  const p1Src = "'use strict'; module.exports = function(addonHost) { void addonHost.pluginId; };\n";
  const p1Script = path.join(p1Dir, 'src', 'index.js');
  fs.writeFileSync(p1Script, p1Src, 'utf8');
  fs.writeFileSync(
    path.join(addonsDir, 'ko-translator.json'),
    JSON.stringify({
      schemaVersion: 4,
      pluginId: 'ko-translator',
      displayName: 'Korean Translator',
      version: '2.3.0',
      loadOrder: 10,
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: V4_BUNDLE_SPEC },
      compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
      uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.doc', scope: 'native-host-only', shadow: false }],
      isolation: { noTranslate: false, i18nSelfManaged: true, respectsNoTranslate: true },
    }),
    'utf8'
  );

  // 2. Restricted renderer plugin (remote-compatible)
  const p2Dir = path.join(pluginsRootDir, 'statusbar-ui');
  fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
  const p2Src = "'use strict'; module.exports = function(addonHost) { void addonHost.pluginId; };\n";
  fs.writeFileSync(path.join(p2Dir, 'src', 'index.js'), p2Src, 'utf8');
  fs.writeFileSync(
    path.join(addonsDir, 'statusbar-ui.json'),
    JSON.stringify({
      schemaVersion: 4,
      pluginId: 'statusbar-ui',
      displayName: 'Statusbar UI',
      version: '1.2.0',
      loadOrder: 20,
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: V4_BUNDLE_SPEC },
      compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
      uiSlots: [{ slot: 'status-bar', slotId: 'statusbar-ui.bar' }],
      isolation: { noTranslate: true, i18nSelfManaged: false },
    }),
    'utf8'
  );

  // 3. Desktop-only mainHook plugin (NOT compatible with Remote Web)
  const p3Dir = path.join(pluginsRootDir, 'desktop-hook-only');
  fs.mkdirSync(p3Dir, { recursive: true });
  const p3Src = "'use strict'; module.exports = function() {};\n";
  fs.writeFileSync(path.join(p3Dir, 'main-hook.js'), p3Src, 'utf8');
  fs.writeFileSync(
    path.join(addonsDir, 'desktop-hook-only.json'),
    JSON.stringify({
      schemaVersion: 4,
      pluginId: 'desktop-hook-only',
      displayName: 'Desktop Hook Only',
      version: '1.0.0',
      loadOrder: 30,
      trustLevel: 'trusted',
      capabilities: ['mainHook'],
      entry: { mainHookScript: 'main-hook.js' },
      compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
      isolation: { noTranslate: true, i18nSelfManaged: false },
    }),
    'utf8'
  );

  fs.writeFileSync(
    trustPolicyPath,
    JSON.stringify({
      schemaVersion: 2,
      approved: {
        'ko-translator': {
          rendererMode: 'bundle',
          rendererBundleSha256: snapshotRendererBundleInMemory(p1Dir, V4_BUNDLE_SPEC).bundleSha256,
        },
        'desktop-hook-only': { mainHookBundleSha256: snapshotPluginBundleInMemory(p3Dir).bundleSha256 },
      },
    }),
    'utf8'
  );

  fs.mkdirSync(path.join(remoteDistDir, 'extension'), { recursive: true });
  fs.writeFileSync(
    path.join(remoteDistDir, 'extension', 'manifest.json'),
    JSON.stringify({
      manifest_version: 3,
      name: 'Remote Addon Host',
      version: '2.6.0',
      content_scripts: [
        {
          matches: ['https://example.invalid/*'],
          js: ['content-script.js'],
          run_at: 'document_idle',
          all_frames: false,
          world: 'ISOLATED',
        },
      ],
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(remoteDistDir, 'extension', 'content-script.js'), "'use strict';\n", 'utf8');
  fs.writeFileSync(
    path.join(remoteDistDir, 'build-manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      buildSha8: '1a25fb86',
      mode: 'packed',
      addons: [{ pluginId: 'ko-translator' }, { pluginId: 'statusbar-ui' }],
      extension: {
        dir: 'extension',
        manifestVersion: 3,
        manifestFile: 'extension/manifest.json',
        contentScriptFile: 'extension/content-script.js',
        world: 'ISOLATED',
      },
      files: {
        'extension/content-script.js': 'ghi',
        'extension/manifest.json': 'jkl',
        'remote.user.js': 'abc',
        'bookmarklet.txt': 'def',
      },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(remoteDistDir, 'remote.user.js'), '// userscript\n', 'utf8');
  fs.writeFileSync(path.join(remoteDistDir, 'bookmarklet.txt'), 'javascript:void(0)\n', 'utf8');

  return {
    tmpDir,
    hostDataDir,
    addonsDir,
    pluginsRootDir,
    remoteDistDir,
    trustPolicyPath,
    remotePrefsPath,
    cleanup() {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    },
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  spawnSync,
  DEFAULT_HOST_CLI_META_FILENAME,
  isCommandOnPath,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
  createElectronHostLifecyclePort,
  createHostSettingsUi,
  NAV_ATTR,
  PANE_ATTR,
  createRendererKernel,
  loadRawManifestsFromDir,
  buildHostLoaderScriptSource,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  planAddonExecution,
  createNodeFileSystemPort,
  collectRemoteWebAddons,
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  buildRendererKernelBundleSource,
  verifyRemoteBundleAst,
  parseCliArgs,
  REPO_ROOT,
  sha256,
  createFakeDom,
  setupFixtureEnv,
};
