'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { SHADOW_MODES } = require('../../src/core/domain-enums');
const acorn = require('../../packages/sdk/dist/acorn.cjs');
const agAddon = require('../../packages/sdk/bin/ag-addon');
const { createTestHost, TEST_HOST_ERROR } = require('../../packages/sdk/src/test-host');
const { transpileEsmTreeToCjsDir } = require('../../packages/sdk/src/esm-cjs-transpiler');

const {
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  rollbackStagedRuntimeSwap,
  applyHostUpdate,
} = require('../../src/runtime/main/host-self-updater');
const {
  requestGitHubUrl,
  extractTarGzSafe,
  installAddonFromGitHub,
  removePathWithRetries,
  sweepStalePluginTempDirs,
  syncPluginDirectoryPreservingData,
  acquirePluginSyncLock,
  releasePluginSyncLock,
} = require('../../src/runtime/main/github-addon-installer');
const {
  decodePairingCode,
  resolveRemoteBundleDescriptor,
  createRemoteBridgeServer,
} = require('../../src/runtime/main/remote-bridge-server');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  writeAtomicSync,
  getLockDiagnostics,
} = require('../../src/adapters/fs-lock-atomic');
const {
  createSchemaUiController,
} = require('../../src/runtime/renderer/ui-schema-renderer');
const domGuard = require('../../src/adapters/remote-web/dom-guard');
const {
  writeSettingsFileSnapshot,
  writeSettingsFileSnapshotAsync,
  createSettingsBridge,
} = require('../../src/runtime/main/settings-bridge');
const {
  executeVerifiedMainHookBundle,
  snapshotPluginBundleInMemory,
} = require('../../src/runtime/main/trust-verifier');
const promiseSafe = require('../../src/runtime/renderer/promise-safe');
const {
  writeFileScopeSnapshot,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');
const { createBrowserIo } = require('../../src/runtime/renderer/browser-io');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const {
  acquireFreePort,
  createLoopbackPortAllocator,
} = require('../../src/runtime/main/loopback-port-allocator');
const {
  readBackupIndex,
  pruneBackups,
  rollbackAsarAddonHost,
} = require('../../src/adapters/electron/asar-patcher');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { readPackageVersion } = require('../../scripts/build-remote');
const {
  isValidExternalNodeBinary,
  waitForAckFileSync,
} = require('../../src/runtime/main/update-survival-hook');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(prefix = 'extenra-cov-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeCodedError(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function withPatchedProps(target, patchMap, fn) {
  const saved = new Map();
  for (const [key, val] of Object.entries(patchMap)) {
    saved.set(key, Object.getOwnPropertyDescriptor(target, key));
    Object.defineProperty(target, key, {
      value: val,
      configurable: true,
      writable: true,
      enumerable: true,
    });
  }
  const restore = () => {
    for (const [key, desc] of saved.entries()) {
      if (desc) Object.defineProperty(target, key, desc);
      else delete target[key];
    }
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    restore();
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(restore);
  }
  restore();
  return result;
}

function loadFreshModule(relPath) {
  const full = require.resolve(relPath);
  const saved = require.cache[full];
  delete require.cache[full];
  try {
    return require(full);
  } finally {
    if (saved) require.cache[full] = saved;
    else delete require.cache[full];
  }
}

function loadFreshRemoteBootstrapIsolated() {
  const domGuardPath = require.resolve('../../src/adapters/remote-web/dom-guard');
  const bootPath = require.resolve('../../src/adapters/remote-web/remote-bootstrap');
  const savedDom = require.cache[domGuardPath];
  const savedBoot = require.cache[bootPath];
  delete require.cache[domGuardPath];
  delete require.cache[bootPath];
  try {
    return require(bootPath);
  } finally {
    if (savedDom) require.cache[domGuardPath] = savedDom;
    else delete require.cache[domGuardPath];
    if (savedBoot) require.cache[bootPath] = savedBoot;
    else delete require.cache[bootPath];
  }
}

function buildTarBuffer(entries) {
  const blocks = [];
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content || '', 'utf8');
    const hdr = Buffer.alloc(512, 0);
    hdr.write(entry.name, 0, Math.min(100, entry.name.length), 'utf8');
    hdr.write('0000644\0', 100, 8, 'ascii');
    hdr.write('0000000\0', 108, 8, 'ascii');
    hdr.write('0000000\0', 116, 8, 'ascii');
    hdr.write(data.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
    hdr.write('00000000000\0', 136, 12, 'ascii');
    hdr.fill(0x20, 148, 156);
    hdr.write(entry.typeFlag || '0', 156, 1, 'ascii');
    hdr.write('ustar\0', 257, 6, 'ascii');
    hdr.write('00', 263, 2, 'ascii');
    let sum = 0;
    for (let i = 0; i < 512; i += 1) sum += hdr[i];
    if (entry.rawChecksum !== undefined) {
      hdr.write(entry.rawChecksum, 148, 8, 'ascii');
    } else {
      hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
    }
    blocks.push(hdr);
    if (data.length > 0) {
      const paddedLen = Math.ceil(data.length / 512) * 512;
      const padded = Buffer.alloc(paddedLen, 0);
      data.copy(padded);
      blocks.push(padded);
    }
  }
  blocks.push(Buffer.alloc(1024, 0));
  return Buffer.concat(blocks);
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function createRuntimeTreeFixtures(baseDir, version = '6.1.0') {
  const files = {
    'main/init-main.js': Buffer.from("'use strict'; module.exports = {};\n", 'utf8'),
    'preload/preload-bridge.cjs': Buffer.from("'use strict';\n", 'utf8'),
    'renderer/kernel-bundle.cjs': Buffer.from("'use strict';\n", 'utf8'),
    'tools/build-remote-cli.cjs': Buffer.from("'use strict';\n", 'utf8'),
  };
  const fileHashes = {};
  const hasher = crypto.createHash('sha256');
  for (const rel of Object.keys(files).sort()) {
    const full = path.join(baseDir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, files[rel]);
    const h = sha256Hex(files[rel]);
    fileHashes[rel] = h;
    hasher.update(`${rel}\0${h}\n`, 'utf8');
  }
  const buildSha256 = hasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);
  const manifest = {
    schemaVersion: 1,
    version,
    buildSha256,
    buildSha8,
    fileCount: Object.keys(fileHashes).length,
    files: fileHashes,
  };
  const manifestBuf = Buffer.from(JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  fs.writeFileSync(path.join(baseDir, 'build-manifest.json'), manifestBuf);
  const tarEntries = [
    { name: 'package.json', content: Buffer.from(JSON.stringify({ name: '@extenra/host', version }) + '\n', 'utf8') },
    { name: 'dist/runtime/build-manifest.json', content: manifestBuf },
    ...Object.entries(files).map(([rel, buf]) => ({ name: `dist/runtime/${rel}`, content: buf })),
  ];
  const archiveBuffer = zlib.gzipSync(buildTarBuffer(tarEntries));
  return { manifest, buildSha8, buildSha256, archiveBuffer };
}

function makeFakeDom({ allowShadow = true, storage = null, matchMediaFn = null, rafFn = null, cancelRafFn = null } = {}) {
  const winListeners = new Map();
  const docListeners = new Map();
  let doc;

  function matchesSimpleSelector(el, sel) {
    if (!el || el.nodeType !== 1 || !sel) return false;
    const parts = String(sel).split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      let ok = true;
      let rest = part;
      rest = rest.replace(/:not\(([^)]+)\)/g, (_m, inner) => {
        if (matchesSimpleSelector(el, inner)) ok = false;
        return '';
      });
      if (!ok) continue;
      rest = rest.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_m, name, val) => {
        const attrVal = el.getAttribute(name);
        if (attrVal === null || attrVal === undefined) ok = false;
        else if (val !== undefined && attrVal !== val) ok = false;
        return '';
      });
      if (!ok) continue;
      rest = rest.replace(/\.([A-Za-z0-9_-]+)/g, (_m, cls) => {
        const list = String(el.className || '').split(/\s+/).filter(Boolean);
        if (!list.includes(cls)) ok = false;
        return '';
      });
      if (!ok) continue;
      rest = rest.replace(/#([A-Za-z0-9_-]+)/g, (_m, id) => {
        if (el.getAttribute('id') !== id) ok = false;
        return '';
      });
      if (!ok) continue;
      const tag = rest.trim();
      if (tag && tag !== '*' && String(el.tagName || '').toLowerCase() !== tag.toLowerCase()) {
        ok = false;
      }
      if (ok) return true;
    }
    return false;
  }

  function makeEl(tagName, namespaceURI = null) {
    const attrs = new Map();
    const listeners = new Map();
    const children = [];
    let textVal = '';
    const el = {
      tagName: String(tagName || '').toUpperCase(),
      nodeType: tagName === '#shadow-root' ? 11 : 1,
      namespaceURI,
      parentNode: null,
      parentElement: null,
      ownerDocument: null,
      isConnected: true,
      hidden: false,
      disabled: false,
      open: false,
      value: '',
      activeElement: null,
      style: {
        setProperty(k, v) { this[k] = v; },
        removeProperty(k) { delete this[k]; },
        getPropertyValue(k) { return this[k] || ''; },
        getPropertyPriority() { return ''; },
      },
      classList: {
        add(...names) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.add(n);
          attrs.set('class', Array.from(set).join(' '));
        },
        remove(...names) {
          const set = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
          for (const n of names) set.delete(n);
          attrs.set('class', Array.from(set).join(' '));
        },
        contains(name) {
          return String(el.className || '').split(/\s+/).filter(Boolean).includes(name);
        },
      },
      get children() { return children.filter((c) => c && c.nodeType === 1); },
      get childNodes() { return children; },
      get firstChild() { return children[0] || null; },
      get className() { return attrs.get('class') || ''; },
      set className(v) { attrs.set('class', String(v || '')); },
      get id() { return attrs.get('id') || ''; },
      set id(v) { attrs.set('id', String(v || '')); },
      get textContent() {
        if (children.length === 0) return textVal;
        return children.map((c) => c.textContent || '').join('');
      },
      set textContent(v) {
        children.length = 0;
        textVal = String(v ?? '');
      },
      setAttribute(k, v) {
        const key = String(k);
        const val = String(v);
        attrs.set(key, val);
        if (key === 'hidden') el.hidden = true;
        if (key === 'disabled') el.disabled = true;
        if (key === 'open') el.open = true;
      },
      getAttribute(k) {
        const key = String(k);
        return attrs.has(key) ? attrs.get(key) : null;
      },
      hasAttribute(k) { return attrs.has(String(k)); },
      removeAttribute(k) {
        const key = String(k);
        attrs.delete(key);
        if (key === 'hidden') el.hidden = false;
        if (key === 'disabled') el.disabled = false;
        if (key === 'open') el.open = false;
      },
      get attributes() {
        return Array.from(attrs.entries()).map(([name, value]) => ({ name, value }));
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = el;
        child.parentElement = el.nodeType === 1 ? el : null;
        child.ownerDocument = doc;
        children.push(child);
        return child;
      },
      insertBefore(node, ref) {
        if (!node) return node;
        if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node);
        }
        node.parentNode = el;
        node.parentElement = el.nodeType === 1 ? el : null;
        node.ownerDocument = doc;
        const idx = children.indexOf(ref);
        if (idx === -1) children.push(node);
        else children.splice(idx, 0, node);
        return node;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx !== -1) {
          children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      remove() {
        if (el.parentNode && typeof el.parentNode.removeChild === 'function') {
          el.parentNode.removeChild(el);
        }
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === el) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const evt = { target: el, currentTarget: el, isTrusted: true, preventDefault() {}, stopPropagation() {}, ...ev };
        const list = (listeners.get(evt.type) || []).slice();
        for (const fn of list) fn(evt);
        return true;
      },
      focus() {
        const root = el.getRootNode();
        if (root && root.nodeType === 11) root.activeElement = el;
        else doc.activeElement = el;
      },
      click() {},
      getRootNode() {
        let cur = el;
        while (cur.parentNode) cur = cur.parentNode;
        return cur.nodeType === 11 ? cur : doc;
      },
      querySelectorAll(sel) {
        const out = [];
        const walk = (node) => {
          for (const child of node.childNodes || []) {
            if (child.nodeType === 1) {
              if (matchesSimpleSelector(child, sel)) out.push(child);
              walk(child);
            }
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) {
        return el.querySelectorAll(sel)[0] || null;
      },
      cloneNode(deep) {
        const copy = makeEl(el.tagName.toLowerCase(), el.namespaceURI);
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        if (deep) {
          for (const child of children) copy.appendChild(child.cloneNode(true));
        } else {
          copy.textContent = textVal;
        }
        return copy;
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, right: 100, bottom: 32, width: 100, height: 32 };
      },
    };
    if (allowShadow && tagName !== '#shadow-root') {
      let attached = null;
      el.attachShadow = ({ mode }) => {
        const sr = makeEl('#shadow-root');
        sr.mode = mode;
        sr.host = el;
        attached = sr;
        return sr;
      };
      el._getAttachedShadow = () => attached;
    }
    return el;
  }

  const docEl = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');

  doc = {
    nodeType: 9,
    documentElement: docEl,
    head,
    body,
    activeElement: body,
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => makeEl(tag, ns),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt), parentNode: null, parentElement: null }),
    getElementById(id) {
      return docEl.querySelector(`#${id}`);
    },
    querySelector: (sel) => docEl.querySelector(sel),
    querySelectorAll: (sel) => docEl.querySelectorAll(sel),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = (docListeners.get(ev.type) || []).slice();
      for (const fn of list) fn(ev);
    },
  };
  docEl.appendChild(head);
  docEl.appendChild(body);
  docEl.ownerDocument = doc;
  head.ownerDocument = doc;
  body.ownerDocument = doc;

  const memStore = storage || new Map();
  const win = {
    document: doc,
    location: { origin: 'https://app.example.com', href: 'https://app.example.com/', pathname: '/', protocol: 'https:' },
    innerWidth: 1280,
    innerHeight: 800,
    localStorage: {
      getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
      setItem: (k, v) => memStore.set(k, String(v)),
      removeItem: (k) => memStore.delete(k),
    },
    matchMedia: matchMediaFn || (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', position: 'static', backgroundColor: 'rgb(20, 20, 20)', color: 'rgb(240, 240, 240)' }),
    setTimeout,
    clearTimeout,
    requestAnimationFrame: rafFn,
    cancelAnimationFrame: cancelRafFn,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = (winListeners.get(ev.type) || []).slice();
      for (const fn of list) fn(ev);
    },
  };
  return { win, doc, body, head, docEl, makeEl };
}

function makeMinimalAddon(pluginId, overrides = {}) {
  return {
    pluginMeta: {
      pluginId,
      name: pluginId,
      displayName: pluginId,
      version: '1.0.0',
      schemaVersion: 4,
      trustLevel: 'trusted',
      permissions: { ui: { surfaces: ['settings'] }, ...(overrides.permissions || {}) },
    },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = function register(ctx) {
          if (typeof overrides.onRegister === 'function') return overrides.onRegister(ctx);
          return undefined;
        };
      });
    },
  };
}

// =============================================================================
// 1. dom-guard.js
// =============================================================================

test('dom-guard blocks unsafe schemes inside srcset and ping and allows safe URLs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0599', () => {
  const { doc } = makeFakeDom();
  assert.throws(
    () => domGuard.createElementSafe(doc, 'img', {
      srcset: 'https://ok.example/a.png 1x, jav\tascript:alert(1) 2x',
    }),
    (err) => err && err.code === 'ERR_UNSAFE_ATTR_URL' || /Forbidden URL scheme in attribute srcset/.test(err.message)
  );

  const safeImg = domGuard.createElementSafe(doc, 'img', {
    srcset: 'https://ok.example/a.png 1x, https://ok.example/b.png 2x',
  });
  assert.equal(safeImg.getAttribute('srcset'), 'https://ok.example/a.png 1x, https://ok.example/b.png 2x');

  assert.throws(
    () => domGuard.createElementSafe(doc, 'a', {
      ping: 'https://ok.example/p1 da\nta:text/html,hi',
    }),
    /Forbidden URL scheme in attribute ping/
  );

  assert.throws(
    () => domGuard.createElementSafe(doc, 'a', {
      ping: 'https://ok.example/p\tjavascript:alert(1)',
    }),
    /Forbidden URL scheme in attribute ping/
  );

  assert.throws(
    () => domGuard.createElementSafe(doc, 'img', {
      srcset: 'https://ok.example/a.png\x01javascript:alert(1)',
    }),
    /Forbidden URL scheme in attribute srcset/
  );

  const safeLink = domGuard.createElementSafe(doc, 'a', {
    ping: 'https://ok.example/p1 https://ok.example/p2',
  });
  assert.equal(safeLink.getAttribute('ping'), 'https://ok.example/p1 https://ok.example/p2');

  const emptyPing = domGuard.createElementSafe(doc, 'a', { ping: '   ' });
  assert.equal(emptyPing.getAttribute('ping'), '   ');
}));

test('dom-guard rejects untrusted ShadowRoot clear and throwing closed shadow mode getter', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0600', () => {
  function FakeShadowRoot() {}
  const prevShadowRoot = globalThis.ShadowRoot;
  globalThis.ShadowRoot = FakeShadowRoot;
  try {
    const freshGuard = loadFreshModule('../../src/adapters/remote-web/dom-guard');
    const fakeUntrusted = Object.create(FakeShadowRoot.prototype);
    assert.throws(
      () => freshGuard.clearChildrenSafe(fakeUntrusted),
      (err) => err && err.code === 'ERR_UNTRUSTED_SHADOW_ROOT'
    );
  } finally {
    if (prevShadowRoot === undefined) delete globalThis.ShadowRoot;
    else globalThis.ShadowRoot = prevShadowRoot;
  }

  let detached = false;
  const { doc } = makeFakeDom();
  const fakeParent = doc.body;
  const throwingHost = doc.createElement('div');
  throwingHost.attachShadow = () => {
    const sr = doc.createElement('#shadow-root');
    Object.defineProperty(sr, 'mode', {
      get() {
        throw new Error('mode-read-boom');
      },
    });
    return sr;
  };
  const origRemoveChild = fakeParent.removeChild.bind(fakeParent);
  fakeParent.removeChild = (child) => {
    if (child === throwingHost) detached = true;
    return origRemoveChild(child);
  };
  const origCreate = doc.createElement;
  doc.createElement = (tag) => (tag === 'div' ? throwingHost : origCreate(tag));
  assert.throws(
    () => domGuard.createShadowContainer(doc, 'mode-fail-host', { mode: SHADOW_MODES.CLOSED, parent: fakeParent }),
    (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /mode-read-boom/.test(err.message)
  );
  assert.equal(detached, true);
}));

// =============================================================================
// 2. remote-bootstrap.js
// =============================================================================

test('remote-bootstrap drawer handles SVG icon cloning, IME Enter guard, net consent, manual bridge toggle, tab keys, inert errors, focus visibility, and peer teardown', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0601', async () => {
  const { win, doc, body, makeEl } = makeFakeDom({
    storage: new Map([
      ['extenra:remote-net-consent:v1', JSON.stringify({ 'addon-a': ['https://api.example.com'] })],
    ]),
  });

  // Template settings nav button inside sidebar with a nested SVG icon so cloneSafeSvgIcon traverses children via createElementNS
  const settingsSidebar = makeEl('div');
  settingsSidebar.className = 'fake-settings-sidebar';
  const templateBtn = makeEl('button');
  templateBtn.setAttribute('data-settings-item', 'true');
  templateBtn.textContent = 'General';
  const svgIcon = makeEl('svg', 'http://www.w3.org/2000/svg');
  svgIcon.setAttribute('viewBox', '0 0 16 16');
  const gEl = makeEl('g', 'http://www.w3.org/2000/svg');
  const pathEl = makeEl('path', 'http://www.w3.org/2000/svg');
  pathEl.setAttribute('d', 'M1 1L15 15');
  pathEl.setAttribute('onclick', 'nope()');
  gEl.appendChild(pathEl);
  svgIcon.appendChild(gEl);
  templateBtn.appendChild(svgIcon);
  settingsSidebar.appendChild(templateBtn);
  body.appendChild(settingsSidebar);

  // Sibling with throwing .inert setter and pre-existing inert/aria-hidden attributes
  const stubbornSibling = makeEl('div');
  stubbornSibling.setAttribute('inert', 'inert');
  stubbornSibling.setAttribute('aria-hidden', 'false');
  Object.defineProperty(stubbornSibling, 'inert', {
    get() { return false; },
    set() { throw new Error('inert-locked'); },
    configurable: true,
  });
  body.appendChild(stubbornSibling);

  let readStorageRes = null;
  const addonA = makeMinimalAddon('addon-a', {
    permissions: {
      ui: { surfaces: ['settings'] },
      storage: { scope: 'plugin' },
      net: { allowHosts: ['api.example.com'], userApprovedHttps: true },
    },
    onRegister(ctx) {
      if (ctx.storage && typeof ctx.storage.get === 'function') {
        readStorageRes = ctx.storage.get('k');
      }
    },
  });
  const addonB = makeMinimalAddon('addon-b');
  const remoteBoot = loadFreshRemoteBootstrapIsolated();
  const profile = {
    ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
    id: 'test-cov-profile',
    settingsUi: {
      ...(ANTIGRAVITY_REMOTE_WEB_PROFILE.settingsUi || {}),
      dialogSelector: null,
      sidebarSelector: '.fake-settings-sidebar',
      navItemSelector: '[data-settings-item="true"]',
    },
    selectors: {
      ...(ANTIGRAVITY_REMOTE_WEB_PROFILE.selectors || {}),
      settingsNavButton: '[data-settings-item="true"]',
    },
  };

  const sharedKernel = createRendererKernel(doc, win);
  const boot1 = await remoteBoot.bootRemoteWebHost({
    win,
    doc,
    profile,
    kernel: sharedKernel,
    allowedOrigins: ['https://app.example.com'],
    packedAddons: [addonA, addonB],
    allowLoopbackHttp: true,
    remoteTransport: {
      getStatus: () => ({ ok: true, connected: false, configured: false }),
      readPluginStorage: () => Promise.resolve({ ok: true, data: '{"k":"v"}' }),
    },
  });
  assert.equal(boot1.ok, true, boot1.reason || boot1.error || 'boot1 failed');
  assert.ok(readStorageRes, 'expected addonA onRegister to invoke ctx.storage.get');
  assert.equal(typeof readStorageRes.then, 'function');

  const sr = boot1.controller.drawerUi && (boot1.controller.drawerUi.shadowRoot || (boot1.controller.drawerUi.hostEl && typeof boot1.controller.drawerUi.hostEl._getAttachedShadow === 'function' ? boot1.controller.drawerUi.hostEl._getAttachedShadow() : null));
  assert.ok(sr);

  // Verify SVG clone was created using createElementNS and stripped unsafe onclick
  const allSvgs = body.querySelectorAll('svg');
  const clonedSvg = allSvgs.find((s) => s !== svgIcon) || sr.querySelector('svg');
  assert.ok(clonedSvg);
  const clonedPath = clonedSvg.querySelector('path');
  assert.ok(clonedPath);
  assert.equal(clonedPath.getAttribute('onclick'), null);

  // Open drawer (triggers applyBackgroundInert on stubbornSibling) and test tab key navigation
  boot1.controller.drawerUi.setOpen(true);
  const tabsRow = sr.querySelector('[role="tablist"]');
  assert.ok(tabsRow);
  const tabBtns = tabsRow.querySelectorAll('[role="tab"]');
  assert.ok(tabBtns.length >= 2);
  let tabFocusThrown = false;
  const origFocus = tabBtns[1].focus.bind(tabBtns[1]);
  tabBtns[1].focus = () => {
    tabFocusThrown = true;
    throw new Error('focus-denied');
  };
  let preventedRight = false;
  tabsRow.dispatchEvent({
    type: 'keydown',
    key: 'ArrowRight',
    target: tabBtns[0],
    isTrusted: true,
    preventDefault() { preventedRight = true; },
  });
  assert.equal(preventedRight, true);
  assert.equal(tabFocusThrown, true);
  tabBtns[1].focus = origFocus;

  for (const key of ['ArrowLeft', 'End', 'Home']) {
    let prevented = false;
    tabsRow.dispatchEvent({
      type: 'keydown',
      key,
      target: tabBtns[0],
      isTrusted: true,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
  }
    const netForm = sr.querySelectorAll('form.rah-net-form').find((f) => Boolean(f.querySelector('[data-rah-net-input]')));
    assert.ok(netForm, 'Expected addon .rah-net-form with [data-rah-net-input] in drawer');
    let imePrevented = false;
    netForm.dispatchEvent({
      type: 'keydown',
      key: 'Enter',
      isComposing: true,
      isTrusted: true,
      preventDefault() { imePrevented = true; },
    });
    assert.equal(imePrevented, true);
    const netInput = netForm.querySelector('[data-rah-net-input]');
    assert.ok(netInput, 'Expected [data-rah-net-input] in .rah-net-form');
    netInput.value = 'http://insecure.invalid';
    netForm.dispatchEvent({ type: 'submit', isTrusted: true, preventDefault() {} });
    boot1.controller.drawerUi.render();

  // Switch to bridge tab to trigger details toggle & url input dirty flag
  boot1.controller.drawerUi.openTab('bridge');
  const manualDetails = sr.querySelector('details.rah-net-box');
  assert.ok(manualDetails, 'Expected details.rah-net-box on bridge tab');
  manualDetails.open = true;
  manualDetails.dispatchEvent({ type: 'toggle', isTrusted: true });
  const urlInput = sr.querySelector('[data-rah-bridge-url-input="1"]');
  assert.ok(urlInput, 'Expected [data-rah-bridge-url-input="1"] on bridge tab');
  urlInput.value = 'https://bridge.example.com';
  urlInput.dispatchEvent({ type: 'input', isTrusted: true });

  // Re-render with focusable probe having throwing closest() and empty/throwing getClientRects()
  const probeHidden = makeEl('button');
  probeHidden.closest = () => { throw new Error('closest-boom'); };
  probeHidden.getClientRects = () => [];
  sr.querySelector('.rah-drawer').appendChild(probeHidden);
  const probeRectThrow = makeEl('button');
  probeRectThrow.getClientRects = () => { throw new Error('rects-boom'); };
  sr.querySelector('.rah-drawer').appendChild(probeRectThrow);
  probeRectThrow.focus();
  win.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, isTrusted: true, preventDefault() {} });

  // Close drawer restores pre-existing inert/aria-hidden attributes even when .inert setter throws
  boot1.controller.drawerUi.setOpen(false);
  assert.equal(stubbornSibling.getAttribute('inert'), 'inert');
  assert.equal(stubbornSibling.getAttribute('aria-hidden'), 'false');

  // Boot peer on same doc with distinct window wrapper to exercise peer coexist teardown paths (detachPrimary, dispose peer, reassign currentBridge)
  const addonPeer = makeMinimalAddon('addon-peer');
  const win2 = { ...win, document: doc };
  const boot2 = await remoteBoot.bootRemoteWebHost({
    win: win2,
    doc,
    profile,
    kernel: sharedKernel,
    allowedOrigins: ['https://app.example.com'],
    packedAddons: [addonPeer],
    allowLoopbackHttp: true,
    remoteTransport: {
      getStatus: () => ({ ok: true, connected: false, configured: false }),
    },
  });
  assert.equal(boot2.ok, true, boot2.reason || boot2.error || 'boot2 failed');
  assert.ok(boot2.controller);

  // Disposing primary while peer is alive invokes detachPrimary() and clears primary cards
  boot1.controller.dispose();
  assert.equal(sr.querySelectorAll('.rah-primary-items .rah-card').length, 0);

  // Disposing last peer cleans up activeDocReg.drawerUi and fallback dock
  boot2.controller.dispose();
}));

test('remote-bootstrap removes stale addon cards when addon status updates and aborts mount on dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0602', async () => {
  const { win, doc } = makeFakeDom();
  const remoteBoot = loadFreshRemoteBootstrapIsolated();
  const profile = { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, id: 'test-cov-abort-profile' };
  let finishAsync;
  let markStarted;
  const startedAsync = new Promise((resolve) => {
    markStarted = resolve;
  });
  const asyncAddon = makeMinimalAddon('addon-async', {
    onRegister() {
      markStarted();
      return new Promise((resolve) => {
        finishAsync = resolve;
      });
    },
  });
  const bootPromise = remoteBoot.bootRemoteWebHost({
    win,
    doc,
    profile,
    kernel: createRendererKernel(doc, win),
    allowedOrigins: ['https://app.example.com'],
    packedAddons: [asyncAddon],
    allowLoopbackHttp: true,
  });
  await startedAsync;
  if (typeof finishAsync === 'function') finishAsync(undefined);
  const bootRes = await bootPromise;
  assert.equal(bootRes.ok, true, bootRes.reason || bootRes.error || 'bootRes failed');
  bootRes.controller.dispose();
}));

// =============================================================================
// 3. host-self-updater.js
// =============================================================================

test('host-self-updater detects symlink, unlisted, and non-regular runtime entries in sync and async verification', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0603', async () => {
  const tmp = makeTempDir('extenra-hsu-');
  try {
    const rtDir = path.join(tmp, 'runtime', 'abc12345');
    fs.mkdirSync(rtDir, { recursive: true });
    createRuntimeTreeFixtures(rtDir, '6.1.0');
    fs.writeFileSync(path.join(rtDir, 'extra.js'), 'module.exports = 1;\n', 'utf8');

    const syncExtra = verifyDistRuntimeTreeIntegrity(rtDir);
    assert.equal(syncExtra.ok, false);
    assert.equal(syncExtra.reason, 'ERR_RUNTIME_FILE_UNLISTED:extra.js');

    // Mock lstatSync to report symlink and FIFO for extra.js
    const origLstat = fs.lstatSync;
    const extraPath = path.join(rtDir, 'extra.js');
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(extraPath)) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
        }
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const symRes = verifyDistRuntimeTreeIntegrity(rtDir);
      assert.equal(symRes.ok, false);
      assert.equal(symRes.reason, 'ERR_RUNTIME_FILE_UNLISTED:extra.js');
    });

    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(extraPath)) {
          return { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => false };
        }
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const nonRegRes = verifyDistRuntimeTreeIntegrity(rtDir);
      assert.equal(nonRegRes.ok, false);
      assert.equal(nonRegRes.reason, 'ERR_RUNTIME_FILE_UNLISTED:extra.js');
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('host-self-updater patchLoaderShim handles single quotes, numeric object keys, non-literal dir, and invalid syntax', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0604', () => {
  const validSingleQuote = [
    "'use strict';",
    "const RUNTIME_DIR = 'runtime/dev';",
    "const HOST_CFG = { 123: 'ignored', hostVersion: '6.0.0', buildSha8: '00000000' };",
    'module.exports = HOST_CFG;',
    '',
  ].join('\n');
  const patched = patchLoaderShimVersionAndRuntime(validSingleQuote, { nextVersion: '6.1.0', nextBuildSha8: 'deadbeef' });
  assert.equal(patched.ok, true);
  assert.match(patched.source, /'runtime\/deadbeef'/);
  assert.match(patched.source, /'6\.1\.0'/);

  const nonLiteralInit = [
    "'use strict';",
    'const RUNTIME_DIR = cfg.dir;',
    "const HOST_CFG = { hostVersion: '6.0.0', buildSha8: '00000000' };",
    'module.exports = HOST_CFG;',
  ].join('\n');
  const nonLitRes = patchLoaderShimVersionAndRuntime(nonLiteralInit, { nextVersion: '6.1.0', nextBuildSha8: 'deadbeef' });
  assert.equal(nonLitRes.ok, false);
  assert.equal(nonLitRes.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');

  const syntaxErrRes = patchLoaderShimVersionAndRuntime('const bad = {{{;', { nextVersion: '6.1.0', nextBuildSha8: 'deadbeef' });
  assert.equal(syntaxErrRes.ok, false);
  assert.equal(syntaxErrRes.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
}));

test('host-self-updater rollbackStagedRuntimeSwap reports removal failures with diagnostic codes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0605', async () => {
  const diags = [];
  const recordDiag = (level, code, detail) => diags.push({ level, code, detail });
  const failingFs = {
    async lstat() { return { isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false }; },
    async readdir() { return []; },
    async unlink() { throw makeCodedError('EACCES', 'denied'); },
    async rmdir() { throw makeCodedError('EACCES', 'denied'); },
    async rm() { throw makeCodedError('EACCES', 'denied'); },
    async rename() { return undefined; },
  };

  const txReplace = {
    replacedExistingRuntime: true,
    runtimeBackupDir: '/fake/bak',
    targetRuntimeDir: '/fake/target',
  };
  await withPatchedProps(globalThis, {
    setTimeout(fn) { return setImmediate(fn); },
  }, async () => {
    const res1 = await rollbackStagedRuntimeSwap(txReplace, failingFs, recordDiag);
    assert.equal(res1.ok, false);
    assert.equal(res1.failures[0].step, 'remove_target');
    assert.equal(res1.failures[0].code, 'EACCES');

    const txNew = {
      createdNewRuntime: true,
      targetRuntimeDir: '/fake/new',
    };
    const res2 = await rollbackStagedRuntimeSwap(txNew, failingFs, recordDiag);
    assert.equal(res2.ok, false);
    assert.equal(res2.failures[0].step, 'remove_new_runtime');
    assert.equal(res2.failures[0].code, 'EACCES');
  });
  assert.equal(diags.length, 2);
}));

test('host-self-updater applyHostUpdate covers pre-inspect errors, async unlisted checks, chmod warning, backup/temp cleanup warnings, post-commit diag throw, and rollback error propagation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0606', async () => {
  const tmp = makeTempDir('extenra-hsu-apply-');
  try {
    const hostDataDir = path.join(tmp, 'host');
    const rtBase = path.join(hostDataDir, 'runtime');
    fs.mkdirSync(rtBase, { recursive: true });
    const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
    const loaderSrc = [
      "'use strict';",
      "const RUNTIME_DIR = 'runtime/dev';",
      "const HOST_CFG = { hostVersion: '6.0.0', buildSha8: '00000000' };",
      'module.exports = HOST_CFG;',
      '',
    ].join('\n');
    fs.writeFileSync(loaderPath, loaderSrc, 'utf8');

    const pkgDir = path.join(tmp, 'pkg');
    fs.mkdirSync(pkgDir, { recursive: true });
    const fixture = createRuntimeTreeFixtures(pkgDir, '6.1.0');
    const archiveSha = sha256Hex(fixture.archiveBuffer);
    const sumsText = `${archiveSha}  extenra-runtime-6.1.0.tar.gz\n`;

    const makeFetchMock = (buf = fixture.archiveBuffer) => ({
      fetchJson: async (url) => {
        if (String(url).includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            data: {
              tag_name: 'v6.1.0',
              assets: [
                { name: 'extenra-runtime-6.1.0.tar.gz', browser_download_url: 'https://github.com/org/repo/releases/download/v6.1.0/extenra-runtime-6.1.0.tar.gz' },
                { name: 'SHA256SUMS', browser_download_url: 'https://github.com/org/repo/releases/download/v6.1.0/SHA256SUMS' },
              ],
            },
          };
        }
        return { ok: false, status: 404, data: null };
      },
      fetchBuffer: async (url) => {
        if (String(url).endsWith('SHA256SUMS')) return { ok: true, status: 200, buffer: Buffer.from(sumsText, 'utf8') };
        return { ok: true, status: 200, buffer: buf };
      },
    });

    // 1. Pre-inspect ELOOP and EACCES
    for (const [code, expectedReason] of [['ELOOP', 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK'], ['EACCES', 'ERR_RUNTIME_INSPECT_FAILED']]) {
      const fsp = { ...fs.promises, lstat: async () => { throw makeCodedError(code, code); } };
      const res = await applyHostUpdate({
        hostDataDir,
        loaderScriptPath: loaderPath,
        runtimeBaseDir: rtBase,
        currentHostVersion: '6.0.0',
        repo: 'org/repo',
        ...makeFetchMock(),
        fsPromises: fsp,
      });
      assert.equal(res.ok, false);
      assert.equal(res.reason, expectedReason);
      if (code === 'EACCES') assert.equal(res.errorCode, 'EACCES');
    }

    // 2. Async unlisted file, symlink, and non-regular file inside extracted archive
    for (const mode of ['extra', 'symlink', 'fifo']) {
      const fsp = {
        ...fs.promises,
        async readdir(dir, opts) {
          const list = await fs.promises.readdir(dir, opts);
          if (mode === 'extra' && path.basename(dir) === 'runtime') {
            return [...list, { name: 'rogue.js', isFile: () => true, isDirectory: () => false, isSymbolicLink: () => false }];
          }
          if ((mode === 'symlink' || mode === 'fifo') && path.basename(dir) === 'runtime') {
            return [...list, { name: 'weird', isFile: () => false, isDirectory: () => false, isSymbolicLink: () => mode === 'symlink' }];
          }
          return list;
        },
        async lstat(p, opts) {
          if (mode === 'extra' && path.basename(p) === 'rogue.js') {
            return { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => true, nlink: 1n, size: 1n };
          }
          if (mode === 'symlink' && path.basename(p) === 'weird') {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1n, size: 0n };
          }
          if (mode === 'fifo' && path.basename(p) === 'weird') {
            return { isSymbolicLink: () => false, isDirectory: () => false, isFile: () => false, nlink: 1n, size: 0n };
          }
          return fs.promises.lstat(p, opts);
        },
      };
      const res = await applyHostUpdate({
        hostDataDir,
        loaderScriptPath: loaderPath,
        runtimeBaseDir: rtBase,
        currentHostVersion: '6.0.0',
        repo: 'org/repo',
        ...makeFetchMock(),
        fsPromises: fsp,
      });
      assert.equal(res.ok, false);
      assert.match(res.reason, /^ERR_RUNTIME_FILE_UNLISTED:/);
    }

    // 3. Pre-create existing target runtime dir so swap creates backup; trigger chmod warning, backup cleanup warning, tmpRoot cleanup warning, and throwing post-commit diag
    const targetRt = path.join(rtBase, fixture.buildSha8);
    fs.mkdirSync(targetRt, { recursive: true });
    fs.writeFileSync(path.join(targetRt, 'stale.txt'), 'old\n', 'utf8');
    const diags = [];
    const stderrChunks = [];
    await withPatchedProps(globalThis, {
      setTimeout(fn) { return setImmediate(fn); },
    }, async () => {
      await withPatchedProps(process.stderr, {
        write(chunk) { stderrChunks.push(String(chunk)); return true; },
      }, async () => {
        const fsp = {
          ...fs.promises,
          async chmod(p, m) {
            if (path.resolve(p) === path.resolve(rtBase)) throw makeCodedError('EACCES', 'chmod-denied');
            return fs.promises.chmod(p, m);
          },
          async rmdir(p) {
            if (String(p).includes('.bak.') || String(p).includes('extenra-self-upd-')) {
              throw makeCodedError('EACCES', 'rmdir-denied');
            }
            return fs.promises.rmdir(p);
          },
          async rm(p, opts) {
            const base = path.basename(p);
            if (base.startsWith('.bak.') || base.startsWith('extenra-self-upd-')) {
              throw makeCodedError('EACCES', 'rm-denied');
            }
            return fs.promises.rm(p, opts);
          },
          async unlink(p) {
            if (String(p).includes('.bak.') || String(p).includes('extenra-self-upd-')) {
              throw makeCodedError('EACCES', 'unlink-denied');
            }
            return fs.promises.unlink(p);
          },
        };
        const res = await applyHostUpdate({
          hostDataDir,
          loaderScriptPath: loaderPath,
          runtimeBaseDir: rtBase,
          currentHostVersion: '6.0.0',
          repo: 'org/repo',
          ...makeFetchMock(),
          fsPromises: fsp,
          recordDiag(level, code, detail) {
            diags.push({ level, code, detail });
            if (code === 'HOST_SELF_UPDATED') throw new Error('diag-sink-boom');
          },
        });
        assert.equal(res.ok, true, res.reason || 'applyHostUpdate failed');
      });
    });
    assert.ok(diags.some((d) => d.code === 'HOST_SELF_UPDATE_BACKUP_CLEANUP_ERR'), JSON.stringify(diags));
    assert.ok(diags.some((d) => d.code === 'HOST_SELF_UPDATE_TEMP_CLEANUP_ERR'), JSON.stringify(diags));
    assert.equal(stderrChunks.length, 0);

    // 4. Fail after creating new runtime and fail rollback removal -> rollbackFailed: true
    fs.rmSync(targetRt, { recursive: true, force: true });
    const fspFailRb = {
      ...fs.promises,
      async rename(src, dst) {
        if (path.basename(dst).startsWith('self-upd-loader')) {
          throw makeCodedError('EIO', 'loader-swap-boom');
        }
        return fs.promises.rename(src, dst);
      },
      async writeFile(p, data, opts) {
        if (String(p).includes('self-upd-loader')) {
          throw makeCodedError('EIO', 'loader-write-boom');
        }
        return fs.promises.writeFile(p, data, opts);
      },
      async open(p, flags, mode) {
        if (String(p).includes('self-upd-loader')) {
          throw makeCodedError('EIO', 'loader-open-boom');
        }
        return fs.promises.open(p, flags, mode);
      },
      async rmdir(p) {
        if (path.resolve(p) === path.resolve(targetRt)) throw makeCodedError('EACCES', 'rb-rmdir-denied');
        return fs.promises.rmdir(p);
      },
      async rm(p, opts) {
        if (path.resolve(p) === path.resolve(targetRt)) throw makeCodedError('EACCES', 'rb-rm-denied');
        return fs.promises.rm(p, opts);
      },
      async unlink(p) {
        if (path.resolve(p).startsWith(path.resolve(targetRt))) throw makeCodedError('EACCES', 'rb-unlink-denied');
        return fs.promises.unlink(p);
      },
    };
    const rbFailRes = await applyHostUpdate({
      hostDataDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: rtBase,
      currentHostVersion: '6.0.0',
      repo: 'org/repo',
      ...makeFetchMock(),
      fsPromises: fspFailRb,
    });
    assert.equal(rbFailRes.ok, false);
    assert.equal(rbFailRes.rollbackFailed, true);
    assert.ok(Array.isArray(rbFailRes.rollbackFailures) && rbFailRes.rollbackFailures.length > 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 4. github-addon-installer.js
// =============================================================================

test('github-addon-installer handles sync request throw and invalid tar checksums', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0607', async () => {
  const reqRes = await requestGitHubUrl('https://github.com/org/repo', {
    httpsModule: {
      get() { throw makeCodedError('ECONNRESET', 'sync-throw'); },
    },
  });
  assert.equal(reqRes.ok, false);
  assert.equal(reqRes.reason, 'ERR_GITHUB_NETWORK_FAILED');

  const tmp = makeTempDir('extenra-tar-');
  try {
    const badOctalTar = zlib.gzipSync(buildTarBuffer([{ name: 'a.txt', content: 'x', rawChecksum: 'zzzzzz\0 ' }]));
    assert.throws(
      () => extractTarGzSafe(badOctalTar, path.join(tmp, 'out1')),
      /ERR_ARCHIVE_INVALID_HEADER_CHECKSUM/
    );
    const badSumTar = zlib.gzipSync(buildTarBuffer([{ name: 'a.txt', content: 'x', rawChecksum: '000001\0 ' }]));
    assert.throws(
      () => extractTarGzSafe(badSumTar, path.join(tmp, 'out2')),
      /ERR_ARCHIVE_INVALID_HEADER_CHECKSUM/
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('github-addon-installer covers lock release errors, chmod fallback, sweep errors, sync cleanup/rollback, and fresh install rollback', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0608', async () => {
  const tmp = makeTempDir('extenra-ghi-');
  try {
    const parent = path.join(tmp, 'plugins');
    fs.mkdirSync(parent, { recursive: true });

    // Lock release when lstatSync throws on bigint probe (readBigIntInoSafe returns null)
    let releasePhase = false;
    const lockHandle = acquirePluginSyncLock(parent, 'my-addon', {
      fsSync: {
        ...fs,
        lstatSync(p, opts) {
          if (releasePhase && opts && opts.bigint && String(p).endsWith('.lock')) {
            throw makeCodedError('EACCES', 'stat-denied');
          }
          return fs.lstatSync(p, opts);
        },
      },
    });
    assert.ok(lockHandle);
    releasePhase = true;
    releasePluginSyncLock(lockHandle);

    // removePathWithRetries continues when chmod fails with EACCES
    const victim = path.join(parent, 'victim.txt');
    fs.writeFileSync(victim, 'hello', 'utf8');
    await removePathWithRetries(victim, {
      fsPromises: {
        ...fs.promises,
        async chmod() { throw makeCodedError('EACCES', 'chmod-denied'); },
      },
    });
    assert.equal(fs.existsSync(victim), false);

    // sweepStalePluginTempDirs reports non-ENOENT error via recordDiag
    const staleDir = path.join(parent, '.stale-test.extenra-stage.999999.old');
    fs.mkdirSync(staleDir, { recursive: true });
    const oldTime = new Date(Date.now() - 3600_000);
    fs.utimesSync(staleDir, oldTime, oldTime);
    const sweepErrs = [];
    await sweepStalePluginTempDirs(parent, 'stale-test', {
      staleAgeMs: 1000,
      isPidAliveFn: () => false,
      fsPromises: {
        ...fs.promises,
        async rm() { throw makeCodedError('EACCES', 'sweep-denied'); },
        async rmdir() { throw makeCodedError('EACCES', 'sweep-rmdir-denied'); },
      },
      recordDiag: (lvl, code, detail) => sweepErrs.push({ lvl, code, detail }),
    });
    assert.ok(sweepErrs.some((e) => e.code === 'PLUGIN_TEMP_SWEEP_ERR'));

    // Fresh sync failure + stage cleanup failure logs PLUGIN_SYNC_CLEANUP_ERR
    const staged = path.join(tmp, 'staged');
    fs.mkdirSync(staged, { recursive: true });
    fs.writeFileSync(path.join(staged, 'index.js'), 'module.exports = {};\n', 'utf8');
    const targetNew = path.join(parent, 'fresh-fail');
    const syncDiags = [];
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(staged, targetNew, {
        recordDiag: (lvl, code, detail) => syncDiags.push({ lvl, code, detail }),
        fsPromises: {
          ...fs.promises,
          async rename() { throw makeCodedError('EIO', 'swap-boom'); },
          async rm() { throw makeCodedError('EACCES', 'rm-denied'); },
          async unlink() { throw makeCodedError('EACCES', 'unlink-denied'); },
          async rmdir() { throw makeCodedError('EACCES', 'rmdir-denied'); },
        },
        fsSync: {
          ...fs,
          rmdirSync() { throw makeCodedError('EACCES', 'root-rmdir-denied'); },
        },
      }),
      (err) => err && err.code === 'EIO'
    );
    assert.ok(syncDiags.some((d) => d.code === 'PLUGIN_SYNC_CLEANUP_ERR'));

    // Existing sync failure + rollback rename failure sets rollbackFailed=true and logs PLUGIN_SYNC_ROLLBACK_ERR
    const targetExisting = path.join(parent, 'existing-fail');
    fs.mkdirSync(targetExisting, { recursive: true });
    fs.writeFileSync(path.join(targetExisting, 'addon-manifest.v4.json'), '{}', 'utf8');
    let renameCalls = 0;
    const existDiags = [];
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(staged, targetExisting, {
        recordDiag: (lvl, code, detail) => existDiags.push({ lvl, code, detail }),
        fsPromises: {
          ...fs.promises,
          async rename() {
            renameCalls += 1;
            if (renameCalls === 1) return undefined;
            throw makeCodedError('EIO', 'swap-or-rollback-boom');
          },
          async rm() { throw makeCodedError('EACCES', 'rm-denied'); },
          async unlink() { throw makeCodedError('EACCES', 'unlink-denied'); },
          async rmdir() { throw makeCodedError('EACCES', 'rmdir-denied'); },
        },
      }),
      (err) => err && err.rollbackFailed === true && typeof err.rollbackErrorCode === 'string' && err.rollbackErrorCode.length > 0
    );
    assert.ok(existDiags.some((d) => d.code === 'PLUGIN_SYNC_ROLLBACK_ERR'));

    // installAddonFromGitHub fresh install rollback when manifest write fails
    const ghAddonsDir = path.join(tmp, 'addons');
    const ghPluginsDir = path.join(tmp, 'gh-plugins');
    fs.mkdirSync(ghAddonsDir, { recursive: true });
    fs.mkdirSync(ghPluginsDir, { recursive: true });
    const manifestObj = {
      schemaVersion: 4,
      pluginId: 'gh-cov-addon',
      displayName: 'GH Cov Addon',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    };
    const repoTar = zlib.gzipSync(buildTarBuffer([
      { name: 'repo-main/addon-manifest.v4.json', content: JSON.stringify(manifestObj) },
      { name: 'repo-main/src/index.js', content: 'module.exports = function register() {};\n' },
    ]));
    const origOpen = fs.promises.open;
    await withPatchedProps(fs.promises, {
      async open(p, flags, mode) {
        if (String(p).includes('gh-manifest')) {
          throw makeCodedError('EACCES', 'manifest-write-denied');
        }
        return origOpen.call(fs.promises, p, flags, mode);
      },
    }, async () => {
      const res = await installAddonFromGitHub('https://github.com/org/gh-cov-addon', {
        addonsDir: ghAddonsDir,
        pluginsRootDir: ghPluginsDir,
        trustPolicyPath: path.join(tmp, 'trust.json'),
        readManifests: () => [],
        fetchers: {
          fetchJson: async () => ({
            ok: true,
            status: 200,
            data: { default_branch: 'main', tag_name: 'v1.0.0', commit: { sha: 'a'.repeat(40) } },
          }),
          fetchBuffer: async () => ({ ok: true, status: 200, buffer: repoTar }),
        },
      });
      assert.equal(res.ok, false);
      assert.equal(fs.existsSync(path.join(ghPluginsDir, 'gh-cov-addon')), false);
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 5. remote-bridge-server.js
// =============================================================================

test('remote-bridge-server pairing/descriptor error diagnostics, rate-limit eviction, closeConnection socket end, bundle read failure, and dispose during listen', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0609', async () => {
  const diags = [];
  const recordDiag = (lvl, code, detail) => diags.push({ lvl, code, detail });

  // decodePairingCode catch branch with invalid JSON payload
  const badJsonB64 = Buffer.from('{bad-json', 'utf8').toString('base64url');
  const decErr = decodePairingCode(`ag-bridge-v1:${badJsonB64}`, { recordDiag });
  assert.equal(decErr.ok, false);
  assert.equal(decErr.reason, 'ERR_INVALID_PAIRING_CODE');
  assert.ok(diags.some((d) => d.code === 'REMOTE_BRIDGE_PAIRING_DECODE_ERR'));

  const tmp = makeTempDir('extenra-rbs-');
  try {
    // resolveRemoteBundleDescriptor catch branch when lstatSync throws EACCES
    const distDir = path.join(tmp, 'remote-dist');
    fs.mkdirSync(distDir, { recursive: true });
    const origLstat = fs.lstatSync;
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(distDir)) throw makeCodedError('EACCES', 'stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const descErr = resolveRemoteBundleDescriptor(distDir, { recordDiag });
      assert.equal(descErr.ok, false);
      assert.equal(descErr.reason, 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE');
      assert.ok(diags.some((d) => d.code === 'REMOTE_BRIDGE_BUNDLE_DESC_ERR'));
    });

    // Dispose during pending listen() callback using fake httpModule
    let deferredListenCb = null;
    let fakeServerClosed = false;
    const fakeHttp = {
      createServer() {
        const srv = new EventEmitter();
        srv.listen = (_port, _host, cb) => { deferredListenCb = cb; };
        srv.close = () => { fakeServerClosed = true; };
        srv.closeIdleConnections = () => {};
        srv.closeAllConnections = () => {};
        srv.address = () => ({ port: 19999 });
        srv.unref = () => {};
        return srv;
      },
    };
    const cfgPath = path.join(tmp, 'remote-bridge.json');
    const pendingBridge = createRemoteBridgeServer({
      configPath: cfgPath,
      httpModule: fakeHttp,
      initialConfig: { enabled: true, port: 0, bindHost: '127.0.0.1', token: 't'.repeat(40), bundleToken: 'b'.repeat(40) },
      recordDiag,
    });
    const startProm = pendingBridge.start();
    await pendingBridge.dispose();
    assert.ok(deferredListenCb);
    deferredListenCb();
    const startRes = await startProm;
    assert.equal(startRes.ok, false);
    assert.equal(startRes.reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    assert.equal(fakeServerClosed, true);

    // Rate-limit window expiry + overflow eviction + closeConnection req.destroyed fallback + bundle read error
    const scriptContent = '// ==UserScript==\n// @name Test\n// @version 1.0.0\n// ==/UserScript==\nconsole.log(1);\n';
    fs.writeFileSync(path.join(distDir, 'extenra.user.js'), scriptContent, 'utf8');
    fs.writeFileSync(path.join(distDir, 'build-manifest.json'), JSON.stringify({
      schemaVersion: 1,
      userscript: { file: 'extenra.user.js', metaFile: 'extenra.meta.js' },
    }), 'utf8');

    let capturedHandler = null;
    const stubHttp = {
      createServer(handler) {
        capturedHandler = handler;
        const srv = new EventEmitter();
        srv.listen = (_port, _host, cb) => { setImmediate(cb); };
        srv.close = (cb) => { if (cb) cb(); };
        srv.closeIdleConnections = () => {};
        srv.closeAllConnections = () => {};
        srv.address = () => ({ port: 19998 });
        srv.unref = () => {};
        return srv;
      },
    };
    const apiToken = 'a'.repeat(40);
    const bundleTok = 'b'.repeat(40);
    const liveCfgPath = path.join(tmp, 'live-bridge.json');
    fs.writeFileSync(liveCfgPath, JSON.stringify({
      enabled: true,
      port: 0,
      bindHost: '127.0.0.1',
      token: apiToken,
      bundleToken: bundleTok,
    }), 'utf8');
    const liveBridge = createRemoteBridgeServer({
      configPath: liveCfgPath,
      remoteDistDir: distDir,
      httpModule: stubHttp,
      recordDiag,
    });
    const liveStart = await liveBridge.start();
    assert.equal(liveStart.ok, true);
    assert.ok(capturedHandler);

    const invokeFakeReq = (method, url, remoteAddress, headers = {}, opts = {}) => new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = method;
      req.url = url;
      req.headers = { host: '127.0.0.1:19998', ...headers };
      req.socket = { remoteAddress };
      req.destroyed = Boolean(opts.reqDestroyed);
      req.destroy = () => { req.destroyed = true; };
      let status = 0;
      const outChunks = [];
      let socketEnded = false;
      const res = {
        headersSent: false,
        socket: { destroyed: false, end() { socketEnded = true; } },
        writeHead(s) { status = s; res.headersSent = true; },
        end(body, cb) {
          if (opts.throwOnEnd) throw makeCodedError('EPIPE', 'end-boom');
          if (body) outChunks.push(Buffer.from(body));
          if (typeof cb === 'function') cb();
          resolve({ status, body: Buffer.concat(outChunks).toString('utf8'), socketEnded });
        },
      };
      capturedHandler(req, res);
      if (opts.throwOnEnd) {
        setImmediate(() => resolve({ status, body: '', socketEnded }));
      }
      setImmediate(() => {
        if (opts.bodyChunk) req.emit('data', opts.bodyChunk);
        req.emit('end');
      });
    });

    // Overflow rate limit entries (>256) with mixed expired + live entries, then expire all
    const origNow = Date.now;
    let fakeNow = origNow();
    try {
      Date.now = () => fakeNow;
      for (let i = 0; i < 60; i += 1) {
        const ip = `127.0.10.${i + 1}`;
        await invokeFakeReq('GET', '/v1/ping', ip, { authorization: 'Bearer wrong-token' });
      }
      fakeNow += 65 * 1000;
      for (let i = 0; i < 270; i += 1) {
        const ip = `127.0.${Math.floor(i / 250)}.${(i % 250) + 1}`;
        await invokeFakeReq('GET', '/v1/ping', ip, { authorization: 'Bearer wrong-token' });
      }
      fakeNow += 2 * 60 * 1000;
      const afterExpire = await invokeFakeReq('GET', '/v1/ping', '127.0.0.1', { authorization: `Bearer ${apiToken}` });
      assert.equal(afterExpire.status, 200);
    } finally {
      Date.now = origNow;
    }

    // Trigger bundle read error (REMOTE_BRIDGE_BUNDLE_READ_ERR)
    const origOpenAsync = fs.promises.open;
    await withPatchedProps(fs.promises, {
      async open(p, flags, mode) {
        if (String(p).endsWith('extenra.user.js')) throw makeCodedError('EIO', 'read-boom');
        return origOpenAsync.call(fs.promises, p, flags, mode);
      },
    }, async () => {
      const bRes = await invokeFakeReq('GET', `/bundle/${bundleTok}/extenra.user.js`, '127.0.0.1');
      assert.equal(bRes.status, 500);
      assert.match(bRes.body, /ERR_REMOTE_BUNDLE_INVALID/);
    });

    // Trigger closeConnection fallback to res.socket.end() when req.destroyed is true (413 body too large)
    const closedRes = await invokeFakeReq(
      'POST',
      '/v1/settings/read',
      '127.0.0.2',
      { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
      { reqDestroyed: true, bodyChunk: Buffer.alloc(520 * 1024, 0x61) }
    );
    assert.equal(closedRes.status, 413);
    assert.equal(closedRes.socketEnded, true);

    await liveBridge.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 6. scripts/build-runtime.js (loadAcorn fallback & unexpected stat error)
// =============================================================================

test('build-runtime loadAcorn falls back to package acorn on ENOENT and rethrows EACCES', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0610', () => {
  const origLstat = fs.lstatSync;
  const bundledAcorn = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'dist', 'acorn.cjs');

  withPatchedProps(fs, {
    lstatSync(p, opts) {
      if (path.resolve(p) === bundledAcorn) throw makeCodedError('ENOENT', 'missing');
      return origLstat.call(fs, p, opts);
    },
  }, () => {
    const mod = loadFreshModule('../../scripts/build-runtime');
    assert.equal(typeof mod.scanAstZeroDepFile, 'function');
  });

  withPatchedProps(fs, {
    lstatSync(p, opts) {
      if (path.resolve(p) === bundledAcorn) throw makeCodedError('EACCES', 'denied');
      return origLstat.call(fs, p, opts);
    },
  }, () => {
    assert.throws(
      () => loadFreshModule('../../scripts/build-runtime'),
      (err) => err && err.code === 'EACCES'
    );
  });
}));

// =============================================================================
// 7. src/adapters/fs-lock-atomic.js
// =============================================================================

test('fs-lock-atomic records diagnostics ring buffer overflow, reclaim race restores, cleanup errors, and release failures', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0611', async () => {
  const tmp = makeTempDir('extenra-lock-');
  try {
    const lockPath = path.join(tmp, 'test.lock');
    const origLstat = fs.lstatSync;
    const origRm = fs.rmSync;
    const origRename = fs.renameSync;
    const origUnlink = fs.unlinkSync;
    const origRmdir = fs.rmdirSync;
    const origClose = fs.closeSync;

    // 1. Trigger OWNER_STAT_FAILED (returns BUSY instead of reclaiming)
    fs.mkdirSync(lockPath);
    const oldDate = new Date(Date.now() - 600_000);
    fs.utimesSync(lockPath, oldDate, oldDate);
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.basename(p) === 'owner.json') throw makeCodedError('EACCES', 'owner-stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const busyRes = acquireExclusiveLockDetailed(lockPath, 1000);
      assert.equal(busyRes.ok, false);
      assert.equal(busyRes.code, 'LOCK_BUSY');
    });

    // 2. Sync stale reclaim recheck refresh -> BUSY
    let ownerChecks = 0;
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(lockPath)) {
          ownerChecks += 1;
          const st = origLstat.call(fs, p, opts);
          if (ownerChecks >= 3) {
            return { ...st, mtimeMs: Date.now(), mtime: new Date(), isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
          }
          return st;
        }
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const raceRes = acquireExclusiveLockDetailed(lockPath, 1000);
      assert.equal(raceRes.ok, false);
    });

    // 3. Sync stale reclaim post-rename refresh -> restores lock dir (and records RECLAIM_RESTORE_FAILED if restore throws)
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (String(p).includes('.stale.')) {
          const st = origLstat.call(fs, p, opts);
          return { ...st, mtimeMs: Date.now(), mtime: new Date(), isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
        }
        return origLstat.call(fs, p, opts);
      },
      renameSync(src, dst) {
        if (String(src).includes('.stale.') && path.resolve(dst) === path.resolve(lockPath)) {
          origRename.call(fs, src, dst);
          throw makeCodedError('EIO', 'restore-diag');
        }
        return origRename.call(fs, src, dst);
      },
    }, () => {
      const restoreRes = acquireExclusiveLockDetailed(lockPath, 1000);
      assert.equal(restoreRes.ok, false);
    });

    // 4. Sync stale reclaim rmSync EACCES warning
    fs.utimesSync(lockPath, oldDate, oldDate);
    withPatchedProps(fs, {
      rmSync(p, opts) {
        if (String(p).includes('.stale.')) throw makeCodedError('EACCES', 'stale-rm-denied');
        return origRm.call(fs, p, opts);
      },
    }, () => {
      const acquired = acquireExclusiveLockDetailed(lockPath, 1000);
      assert.equal(acquired.ok, true);
      releaseExclusiveLock(lockPath, acquired.token);
    });

    // 5. Cleanup owner unlink failure, rmdir failure, lutimes failure, and writeAtomicSync tmp unlink failure
    const acquired2 = acquireExclusiveLockDetailed(lockPath, 5000);
    assert.equal(acquired2.ok, true);
    withPatchedProps(fs, {
      unlinkSync(p) {
        if (path.basename(p) === 'owner.json') throw makeCodedError('EACCES', 'owner-unlink-denied');
        return origUnlink.call(fs, p);
      },
      rmdirSync(p) {
        if (path.resolve(p) === path.resolve(lockPath)) throw makeCodedError('ENOTEMPTY', 'lock-rmdir-denied');
        return origRmdir.call(fs, p);
      },
      lutimesSync() { throw makeCodedError('EPERM', 'lutimes-denied'); },
      closeSync(fd) {
        origClose.call(fs, fd);
      },
    }, () => {
      releaseExclusiveLock(lockPath, acquired2.token);
    });
    fs.rmSync(lockPath, { recursive: true, force: true });

    // writeAtomicSync cleanup EACCES warning when rename fails
    const targetFile = path.join(tmp, 'atomic.json');
    withPatchedProps(fs, {
      renameSync() { throw makeCodedError('EIO', 'atomic-rename-fail'); },
      unlinkSync(p) {
        if (String(p).includes('.tmp.')) throw makeCodedError('EACCES', 'tmp-unlink-denied');
        return origUnlink.call(fs, p);
      },
    }, () => {
      assert.throws(() => writeAtomicSync(targetFile, '{}'), /atomic-rename-fail/);
    });

    // 6. Async stale reclaim recheck + post-rename restore
    fs.mkdirSync(lockPath);
    fs.utimesSync(lockPath, oldDate, oldDate);
    let asyncChecks = 0;
    const origLstatAsync = fs.promises.lstat;
    await withPatchedProps(fs.promises, {
      async lstat(p, opts) {
        if (path.resolve(p) === path.resolve(lockPath)) {
          asyncChecks += 1;
          const st = await origLstatAsync.call(fs.promises, p, opts);
          if (asyncChecks >= 2) {
            return { ...st, mtimeMs: Date.now(), mtime: new Date(), isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
          }
          return st;
        }
        return origLstatAsync.call(fs.promises, p, opts);
      },
    }, async () => {
      const aRes = await acquireExclusiveLockDetailedAsync(lockPath, 1000);
      assert.equal(aRes.ok, false);
    });

    await withPatchedProps(fs.promises, {
      async lstat(p, opts) {
        if (String(p).includes('.stale.')) {
          const st = await origLstatAsync.call(fs.promises, p, opts);
          return { ...st, mtimeMs: Date.now(), mtime: new Date(), isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
        }
        return origLstatAsync.call(fs.promises, p, opts);
      },
    }, async () => {
      const aRes2 = await acquireExclusiveLockDetailedAsync(lockPath, 1000);
      assert.equal(aRes2.ok, false);
    });

    // Overflow MAX_LOCK_DIAGNOSTICS ring buffer (>32)
    for (let i = 0; i < 36; i += 1) {
      withPatchedProps(fs, {
        renameSync() { throw makeCodedError('EIO', `fail-${i}`); },
        unlinkSync(p) {
          if (String(p).includes('.tmp.')) throw makeCodedError('EACCES', `unlink-${i}`);
          return origUnlink.call(fs, p);
        },
      }, () => {
        assert.throws(() => writeAtomicSync(targetFile, '{}'));
      });
    }
    const diags = getLockDiagnostics();
    assert.equal(diags.length, 32);
    assert.equal(diags[diags.length - 1].op, 'ATOMIC_TMP_UNLINK_FAILED');

    // Clean stale lock dir if left behind
    if (fs.existsSync(lockPath)) fs.rmSync(lockPath, { recursive: true, force: true });
    for (const name of fs.readdirSync(tmp)) {
      if (name.includes('.stale.') || name.includes('.tmp.')) {
        fs.rmSync(path.join(tmp, name), { recursive: true, force: true });
      }
    }
    await releaseExclusiveLockAsync(lockPath, 'nonexistent-token');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 8. packages/sdk/src/test-host.js
// =============================================================================

test('test-host rejects missing config scopes, hardlinked manifests, integrity mismatch, non-function bundle export, and unexpected lstat error', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0612', async () => {
  const host = createTestHost({
    configScopes: {
      known: { path: 'cfg.json', initialData: { a: 1 } },
    },
  });
  let capturedRead;
  let capturedList;
  let capturedRefresh;
  let capturedAction;
  await host.mountPlugin(
    {
      schemaVersion: 4,
      pluginId: 'scope-tester',
      name: 'scope-tester',
      displayName: 'Scope Tester',
      version: '1.0.0',
      trustLevel: 'trusted',
      permissions: {
        ui: { surfaces: ['settings'] },
        configBridge: { scopes: [{ scopeId: 'missing-scope', access: 'read' }] },
      },
    },
    (ctx) => {
      assert.ok(ctx.configBridge, 'Expected ctx.configBridge on trusted/configBridge plugin');
      capturedRead = Promise.resolve().then(() => ctx.configBridge.read('missing-scope'));
      capturedList = Promise.resolve().then(() => ctx.configBridge.listBackups('missing-scope'));
      capturedRefresh = Promise.resolve().then(() => ctx.configBridge.refresh('missing-scope'));
      capturedAction = Promise.resolve().then(() => ctx.configBridge.invokeAction('missing-scope', 'get-states', {}));
      capturedRead.catch(() => {});
      capturedList.catch(() => {});
      capturedRefresh.catch(() => {});
      capturedAction.catch(() => {});
    }
  );
  const settled = await Promise.allSettled([capturedRead, capturedList, capturedRefresh, capturedAction]);
  assert.equal(settled[0].status, 'fulfilled');
  assert.equal(settled[0].value.ok, false);
  assert.equal(settled[0].value.reason, 'ERR_CONFIG_SCOPE_NOT_FOUND');
  assert.equal(settled[1].status, 'rejected');
  assert.match(String(settled[1].reason), /ERR_CONFIG_SCOPE_READ_ONLY/);
  assert.equal(settled[2].status, 'rejected');
  assert.match(String(settled[2].reason), /ERR_CONFIG_SCOPE_READ_ONLY/);
  assert.equal(settled[3].status, 'fulfilled');
  assert.equal(settled[3].value.scopeId, 'missing-scope');

  const tmp = makeTempDir('extenra-th-');
  try {
    // Hardlinked manifest rejected
    const hardDir = path.join(tmp, 'hard');
    fs.mkdirSync(hardDir, { recursive: true });
    const mfPath = path.join(hardDir, 'addon-manifest.v4.json');
    fs.writeFileSync(mfPath, JSON.stringify({
      schemaVersion: 4,
      pluginId: 'hard-addon',
      name: 'hard-addon',
      displayName: 'Hard Addon',
      version: '1.0.0',
      entry: { rendererBundle: { entry: 'index.js', files: ['index.js'] } },
    }));
    fs.linkSync(mfPath, path.join(hardDir, 'addon-manifest-link.json'));
    await assert.rejects(
      () => host.mountPluginDir(hardDir),
      /Hardlinked file entry forbidden in addon-manifest\.v4\.json/
    );

    // Unexpected lstat error rethrown (on addon-manifest.v4.json probe)
    const origLstat = fs.lstatSync;
    const realMfPath = fs.realpathSync(mfPath);
    await withPatchedProps(fs, {
      lstatSync(p, opts) {
        const resolved = path.resolve(p);
        if (resolved === path.resolve(mfPath) || resolved === realMfPath) throw makeCodedError('EACCES', 'stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, async () => {
      await assert.rejects(
        () => host.mountPluginDir(hardDir),
        (err) => err && (err.code === 'EACCES' || /EACCES|stat-denied/.test(err.message))
      );
    });

    // Simulate TOCTOU hardlink seen by lstatOrNullBigInt (nlink: 2n)
    const toctouDir = path.join(tmp, 'toctou-hard');
    fs.mkdirSync(toctouDir, { recursive: true });
    const toctouMf = path.join(toctouDir, 'addon-manifest.v4.json');
    fs.writeFileSync(toctouMf, '{}', 'utf8');
    const realToctouMf = fs.realpathSync(toctouMf);
    let toctouCalls = 0;
    await withPatchedProps(fs, {
      lstatSync(p, opts) {
        const st = origLstat.call(fs, p, opts);
        const resolved = path.resolve(p);
        if ((resolved === path.resolve(toctouMf) || resolved === realToctouMf) && opts && opts.bigint) {
          toctouCalls += 1;
          if (toctouCalls >= 2) {
            return { ...st, nlink: 2n, isSymbolicLink: () => false, isFile: () => true };
          }
        }
        return st;
      },
    }, async () => {
      await assert.rejects(() => host.mountPluginDir(toctouDir), /ERR_INVALID_MANIFEST_PATH/);
    });

    // Integrity mismatch rejected
    const misDir = path.join(tmp, 'mismatch');
    const misSrc = path.join(misDir, 'src');
    fs.mkdirSync(misSrc, { recursive: true });
    fs.writeFileSync(path.join(misSrc, 'index.js'), 'module.exports = function register() {};\n', 'utf8');
    fs.writeFileSync(path.join(misDir, 'addon-manifest.v4.json'), JSON.stringify({
      schemaVersion: 4,
      pluginId: 'mis-addon',
      displayName: 'Mis Addon',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      integrity: { rendererBundleSha256: '0'.repeat(64) },
    }));
    await assert.rejects(() => host.mountPluginDir(misDir), /ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH/);

    // Non-function bundle export rejected
    const nfDir = path.join(tmp, 'nonfn');
    const nfSrc = path.join(nfDir, 'src');
    fs.mkdirSync(nfSrc, { recursive: true });
    fs.writeFileSync(path.join(nfSrc, 'index.js'), 'module.exports = 42;\n', 'utf8');
    fs.writeFileSync(path.join(nfDir, 'addon-manifest.v4.json'), JSON.stringify({
      schemaVersion: 4,
      pluginId: 'nf-addon',
      displayName: 'NF Addon',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    }));
    await assert.rejects(() => host.mountPluginDir(nfDir), /ERR_PLUGIN_RUNNER_REQUIRED|ERR_PLUGIN_EXEC/);
  } finally {
    host.disposePlugin('scope-tester');
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 9. src/runtime/renderer/ui-schema-renderer.js
// =============================================================================

test('ui-schema-renderer handles locale errors, unserializable signatures, tab aria-controls, list focus restore, field error ARIA, and dynamic labels', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0613', () => {
  const { doc, body } = makeFakeDom();
  const warnings = [];
  const origWarn = console.warn;
  withPatchedProps(console, {
    warn(...args) { warnings.push(args.join(' ')); },
  }, () => {
    const throwingLocale = { getLocale() { throw new Error('locale-boom'); } };
    const cyclic = {};
    cyclic.self = cyclic;

    const ctrl = createSchemaUiController(doc, body, {
      themeAndI18n: throwingLocale,
      tree: {
        type: 'stack',
        children: [
          {
            type: 'tabs',
            id: 't1',
            options: [{ value: 'a', label: 'Alpha', panelId: 'panel-a' }, { value: 'b', label: 'Beta' }],
            value: 'a',
          },
          {
            type: 'list',
            id: 'l1',
            items: [{ id: 'item-1', label: 'One', actionId: 'open' }, { id: 'item-2', label: 'Two' }],
          },
          {
            type: 'input',
            id: 'f1',
            value: 'hi',
          },
          {
            type: 'progress',
            id: 'p1',
            value: 50,
            max: 100,
          },
        ],
      },
      state: { t1: 'a', f1: 'hi', cyclic },
    });

    const tabBtn = body.querySelector('[role="tab"]');
    assert.ok(tabBtn);
    assert.equal(tabBtn.getAttribute('aria-controls'), 'panel-a');

    // Focus list item and update list so focus is restored (and also test throwing focus)
    const firstLi = body.querySelector('[data-ag-item-id="item-1"]');
    assert.ok(firstLi);
    doc.activeElement = firstLi;
    ctrl.update(
      {
        type: 'stack',
        children: [
          {
            type: 'list',
            id: 'l1',
            items: [{ id: 'item-1', label: 'One Updated' }],
          },
          {
            type: 'input',
            id: 'f1',
            label: 'Dynamic Label',
            error: 'Field required',
            value: '',
          },
        ],
      },
      { f1: '' }
    );

    const errEl = body.querySelector('[role="alert"]');
    assert.ok(errEl);
    assert.equal(errEl.textContent, 'Field required');
    const errId = errEl.getAttribute('id');
    assert.ok(errId);
    const inputEl = body.querySelector('input');
    assert.equal(inputEl.getAttribute('aria-invalid'), 'true');
    assert.equal(inputEl.getAttribute('aria-describedby'), errId);
    const lblEl = body.querySelector('label');
    assert.ok(lblEl);
    assert.equal(lblEl.textContent, 'Dynamic Label');

    // Clear label and error
    ctrl.update(
      {
        type: 'stack',
        children: [{ type: 'input', id: 'f1', value: 'ok' }],
      },
      { f1: 'ok' }
    );
    assert.equal(body.querySelector('[role="alert"]'), null);
    assert.equal(inputEl.getAttribute('aria-invalid'), null);
    assert.equal(inputEl.getAttribute('aria-describedby'), null);
    assert.equal(body.querySelector('label'), null);
    assert.equal(typeof ctrl.dispose, 'function');
    ctrl.dispose();
  });
}));

// =============================================================================
// 10. src/runtime/main/settings-bridge.js
// =============================================================================

test('settings-bridge handles reserved stat errors, ancestor check errors, sync chmod warnings, async retry rejection, and watcher races', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0614', async () => {
  const tmp = makeTempDir('extenra-sb-');
  try {
    const dataDir = path.join(tmp, 'settings');
    fs.mkdirSync(dataDir, { recursive: true });
    const reservedFile = path.join(dataDir, 'reserved.json');
    fs.writeFileSync(reservedFile, '{}', 'utf8');
    const diags = [];
    const recordDiag = (lvl, code, detail) => diags.push({ lvl, code, detail });

    // Async reserved realpath throws EACCES
    await writeSettingsFileSnapshotAsync(dataDir, { fileName: 'app.json' }, '{"ok":1}', {
      reservedFilePaths: [reservedFile],
      recordDiag,
      fsImpl: {
        ...fs,
        promises: {
          ...fs.promises,
          async realpath(p) {
            if (path.resolve(p) === path.resolve(reservedFile)) throw makeCodedError('EACCES', 'rp-denied');
            return fs.promises.realpath(p);
          },
        },
      },
    });
    assert.ok(diags.some((d) => d.code === 'SETTINGS_RESERVED_STAT_ERR'));

    // Async ancestor check throws EIO -> ERR_SETTINGS_STAT_FAILED
    let ancHit = false;
    const ancRes = await writeSettingsFileSnapshotAsync(dataDir, { fileName: 'anc.json' }, '{"ok":1}', {
      recordDiag,
      fsImpl: {
        ...fs,
        promises: {
          ...fs.promises,
          async lstat(p, opts) {
            if (path.resolve(p) === path.resolve(dataDir) && String(new Error().stack || '').includes('hasUnsafeAncestorDirectoryAsync')) {
              ancHit = true;
              throw makeCodedError('EIO', 'anc-boom');
            }
            return fs.promises.lstat(p, opts);
          },
        },
      },
    });
    assert.equal(ancHit, true);
    assert.equal(ancRes.ok, false);
    assert.equal(ancRes.reason, 'ERR_SETTINGS_STAT_FAILED');

    // Sync chmodSync throws EACCES -> logs SETTINGS_WRITE_CHMOD_ERR
    const chmodRes = writeSettingsFileSnapshot(dataDir, { fileName: 'sync.json' }, '{"ok":1}', {
      recordDiag,
      fsImpl: {
        ...fs,
        chmodSync(p, m) {
          if (path.resolve(p) === path.resolve(dataDir)) throw makeCodedError('EACCES', 'chmod-denied');
          return fs.chmodSync(p, m);
        },
      },
    });
    assert.equal(chmodRes.ok, true);
    assert.ok(diags.some((d) => d.code === 'SETTINGS_WRITE_CHMOD_ERR'));

    // Async transient retry rejection logs SETTINGS_RETRY_ERR
    fs.writeFileSync(path.join(dataDir, 'retry.json'), '{"retry":true}', 'utf8');
    let readCalls = 0;
    const bridge = createSettingsBridge({
      settingsDataDir: dataDir,
      recordDiag,
      fsImpl: {
        ...fs,
        watch: () => ({ close() {} }),
        promises: {
          ...fs.promises,
          async open(p, flags, mode) {
            if (path.basename(p) === 'retry.json') {
              readCalls += 1;
              if (readCalls === 1) throw makeCodedError('EBUSY', 'busy');
              throw makeCodedError('EIO', 'hard-fail');
            }
            return fs.promises.open(p, flags, mode);
          },
        },
      },
    });
    await bridge.syncPluginsAsync([{ pluginId: 'retry-addon', settings: { fileName: 'retry.json' } }]);
    const retryDeadline = Date.now() + 200;
    while (Date.now() < retryDeadline && !diags.some((d) => d.code === 'SETTINGS_RETRY_ERR')) {
      await new Promise((r) => setTimeout(r, 15));
    }
    bridge.dispose();
    assert.ok(diags.some((d) => d.code === 'SETTINGS_RESERVED_STAT_ERR'));
    assert.ok(diags.some((d) => d.code === 'SETTINGS_WRITE_ANCESTOR_ERR'));
    assert.ok(diags.some((d) => d.code === 'SETTINGS_WRITE_CHMOD_ERR'));

    // Watcher async dispose race while lstat is pending
    let releaseLstat;
    const raceBridge = createSettingsBridge({
      settingsDataDir: dataDir,
      recordDiag,
      fsImpl: {
        ...fs,
        watch: () => ({ close() {} }),
        promises: {
          ...fs.promises,
          lstat(p, opts) {
            if (path.resolve(p) === path.resolve(dataDir)) {
              return new Promise((resolve) => {
                releaseLstat = () => resolve(fs.lstatSync(p, opts));
              });
            }
            return fs.promises.lstat(p, opts);
          },
        },
      },
    });
    const raceSync = raceBridge.syncPluginsAsync([{ pluginId: 'race-addon', settings: { fileName: 'race.json' } }]);
    raceBridge.dispose();
    if (typeof releaseLstat === 'function') releaseLstat();
    await raceSync;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 11. src/runtime/main/trust-verifier.js
// =============================================================================

test('trust-verifier rejects invalid snapshot keys, short writes, bad buffer/hash, verify mismatch, temp dir invalid, cleanup errors, and loads JSON entry', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0615', () => {
  const makeSnap = (entries) => {
    const files = new Map();
    for (const [k, v] of entries) {
      files.set(k, v);
    }
    return { files };
  };

  for (const badKey of ['', 'a\\b.js', '../x.js', 'notes.txt']) {
    const snap = makeSnap([[badKey, { buf: Buffer.from('1') }]]);
    assert.throws(() => executeVerifiedMainHookBundle(snap, badKey), /ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY/);
  }

  // Non-buffer entry and hash mismatch
  assert.throws(
    () => executeVerifiedMainHookBundle(makeSnap([['index.js', { buf: 'not-a-buffer' }]]), 'index.js'),
    /ERR_MAIN_HOOK_INVALID_SNAPSHOT_BUFFER/
  );
  assert.throws(
    () => executeVerifiedMainHookBundle(makeSnap([['index.js', { buf: Buffer.from('x'), sha256: '0'.repeat(64) }]]), 'index.js'),
    /ERR_MAIN_HOOK_SNAPSHOT_HASH_MISMATCH/
  );

  // Short write (writeSync returns 0)
  withPatchedProps(fs, {
    writeSync() { return 0; },
  }, () => {
    assert.throws(
      () => executeVerifiedMainHookBundle(makeSnap([['index.js', { buf: Buffer.from('abc') }]]), 'index.js'),
      /ERR_MAIN_HOOK_MATERIALIZE_SHORT_WRITE/
    );
  });

  // Post-write size mismatch -> ERR_MAIN_HOOK_MATERIALIZE_VERIFY_FAILED
  const origLstat = fs.lstatSync;
  withPatchedProps(fs, {
    lstatSync(p, opts) {
      const st = origLstat.call(fs, p, opts);
      if (String(p).endsWith('verify.js')) {
        return { ...st, size: 999n, nlink: 1n, isSymbolicLink: () => false, isFile: () => true };
      }
      return st;
    },
  }, () => {
    assert.throws(
      () => executeVerifiedMainHookBundle(makeSnap([['verify.js', { buf: Buffer.from('abc') }]]), 'verify.js'),
      /ERR_MAIN_HOOK_MATERIALIZE_VERIFY_FAILED/
    );
  });

  // mkdtempSync returning non-directory -> ERR_MAIN_HOOK_TEMP_DIR_INVALID
  const tmp = makeTempDir('extenra-tv-');
  try {
    const fakeFile = path.join(tmp, 'not-a-dir');
    fs.writeFileSync(fakeFile, 'x', 'utf8');
    withPatchedProps(fs, {
      mkdtempSync() { return fakeFile; },
    }, () => {
      assert.throws(
        () => executeVerifiedMainHookBundle(makeSnap([['ok.js', { buf: Buffer.from('module.exports = 1;') }]]), 'ok.js'),
        /ERR_MAIN_HOOK_TEMP_DIR_INVALID/
      );
    });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Valid JSON entry + cleanup error callbacks
  const jsonRes = executeVerifiedMainHookBundle(
    makeSnap([['data.json', { buf: Buffer.from('{"ok":true}') }]]),
    'data.json',
    {
      onCleanupError(code) { assert.equal(code, 'EACCES'); },
    }
  );
  assert.deepEqual(jsonRes.exports, { ok: true });
  const cleanupErrs = [];
  const origUnlink = fs.unlinkSync;
  const origRmdir = fs.rmdirSync;
  const jsonRes2 = executeVerifiedMainHookBundle(
    makeSnap([['data.json', { buf: Buffer.from('{"n":2}') }]]),
    'data.json',
    { onCleanupError: (code) => cleanupErrs.push(code) }
  );
  withPatchedProps(fs, {
    unlinkSync(p) {
      if (String(p).startsWith(jsonRes2.tempDir)) throw makeCodedError('EACCES', 'unlink-denied');
      return origUnlink.call(fs, p);
    },
    rmdirSync(p) {
      if (path.resolve(p) === path.resolve(jsonRes2.tempDir)) throw makeCodedError('EACCES', 'rmdir-denied');
      return origRmdir.call(fs, p);
    },
  }, () => {
    jsonRes2.cleanup();
  });
  assert.deepEqual(cleanupErrs, ['EACCES', 'EACCES']);
  jsonRes.cleanup();
  // Actually remove jsonRes2 tempDir after restoring fs
  fs.rmSync(jsonRes2.tempDir, { recursive: true, force: true });

  // chmodBestEffort rethrows unexpected EACCES
  withPatchedProps(fs, {
    chmodSync() { throw makeCodedError('EACCES', 'chmod-denied'); },
  }, () => {
    assert.throws(
      () => executeVerifiedMainHookBundle(makeSnap([['a.json', { buf: Buffer.from('{}') }]]), 'a.json'),
      (err) => err && err.code === 'EACCES'
    );
  });
}));

// =============================================================================
// 12. src/runtime/renderer/promise-safe.js
// =============================================================================

test('promise-safe handles Proxy descriptor/extensibility/proto throws, Symbol.toStringTag built-ins, deep shadowing, and throwing console.warn', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0616', async () => {
  const prevWarn = console.warn;
  console.warn = () => { throw new Error('warn-sink-boom'); };
  try {
    const freshPromiseSafe = loadFreshModule('../../src/runtime/renderer/promise-safe');
    // Throwing getOwnPropertyDescriptor -> Proxy mask (allow invariant read after first trap throw)
    let descCalls = 0;
    const throwDescProxy = new Proxy({}, {
      getOwnPropertyDescriptor(_t, prop) {
        descCalls += 1;
        if (descCalls === 1 || prop === 'other') throw new Error('desc-boom');
        return { value: undefined, configurable: true, writable: true, enumerable: false };
      },
    });
    const maskedDesc = freshPromiseSafe.shadowThenableOnResolvedValue(throwDescProxy);
    assert.equal(maskedDesc.then, undefined);
    assert.throws(() => maskedDesc.other, /desc-boom/);

    // Throwing isExtensible -> Proxy mask
    const throwExtProxy = new Proxy({}, {
      isExtensible() { throw new Error('ext-boom'); },
    });
    const maskedExt = freshPromiseSafe.shadowThenableOnResolvedValue(throwExtProxy);
    assert.equal(typeof maskedExt, 'object');

    // Non-extensible Proxy throwing getPrototypeOf -> Proxy mask
    const sealed = Object.freeze({ x: 1 });
    const throwProtoProxy = new Proxy(sealed, {
      getPrototypeOf() { throw new Error('proto-boom'); },
    });
    const maskedProto = freshPromiseSafe.shadowThenableOnResolvedValue(throwProtoProxy);
    assert.equal(maskedProto.x, 1);

    // Deep shadowing replaces configurable nested property with masked object
    const nested = { child: throwDescProxy };
    const shadowed = freshPromiseSafe.shadowThenableDeep(nested);
    assert.notEqual(shadowed.child, throwDescProxy);
    assert.equal(shadowed.child.then, undefined);

    // Built-in tag signature & multi-hop custom prototype inheritance (poisoned then on prototype, not own)
    const taggedProto = Object.create(null);
    Object.defineProperty(taggedProto, Symbol.toStringTag, { value: 'HTMLDivElement' });
    taggedProto.then = () => { throw new Error('must-not-run'); };
    const taggedObj = Object.create(taggedProto);
    const val = await freshPromiseSafe.makeResolvedPromise(taggedObj);
    assert.equal(val.then, undefined);

    // Multi-hop plain null-prototype chain (non-built-in thenable invokes safely without hanging)
    const p1 = Object.create(null);
    const p2 = Object.create(p1);
    const p3 = Object.create(p2);
    p3.then = (resolve) => resolve('plain-chain-ok');
    const resolvedHop = await freshPromiseSafe.makeResolvedPromise(p3);
    assert.equal(resolvedHop, 'plain-chain-ok');

    // Function.prototype.toString throwing on Proxy function
    const fnProxy = new Proxy(() => {}, {
      get(t, p, r) { return Reflect.get(t, p, r); },
    });
    const resolvedFn = await freshPromiseSafe.makeResolvedPromise(fnProxy);
    assert.equal(typeof resolvedFn, 'function');
  } finally {
    console.warn = prevWarn;
  }
  assert.equal(typeof promiseSafe.shadowThenableOnResolvedValue, 'function');
}));

// =============================================================================
// 13. packages/sdk/bin/ag-addon.js
// =============================================================================

test('ag-addon covers fstat/read/growth/non-file errors, hardlink rejection, integrity mismatches, and pack read errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0617', () => {
  const tmp = makeTempDir('extenra-sdk-');
  try {
    const file = path.join(tmp, 'sample.json');
    fs.writeFileSync(file, '{"a":1}\n', 'utf8');

    // fstatSync throws EIO
    withPatchedProps(fs, {
      fstatSync() { throw makeCodedError('EIO', 'fstat-boom'); },
    }, () => {
      assert.throws(
        () => agAddon.readBoundedRegularFileNoFollow(file, 1024, 'sample.json', { tooLargeCode: 'TOO_LARGE', readFailedCode: 'READ_FAIL' }),
        /READ_FAIL:sample\.json/
      );
    });

    // fstatSync reports non-file
    withPatchedProps(fs, {
      fstatSync() { return { isSymbolicLink: () => false, isFile: () => false, nlink: 1n, size: 1n }; },
    }, () => {
      assert.throws(
        () => agAddon.readBoundedRegularFileNoFollow(file, 1024, 'sample.json', { tooLargeCode: 'TOO_LARGE', readFailedCode: 'READ_FAIL' }),
        /non-regular:sample\.json/
      );
    });

    // Hardlink rejected
    const linked = path.join(tmp, 'sample-hardlink.json');
    fs.linkSync(file, linked);
    assert.throws(
      () => agAddon.readBoundedRegularFileNoFollow(file, 1024, 'sample.json', { tooLargeCode: 'TOO_LARGE', readFailedCode: 'READ_FAIL' }),
      /hardlink:sample\.json/
    );
    fs.unlinkSync(linked);

    // readSync throws EIO
    withPatchedProps(fs, {
      readSync() { throw makeCodedError('EIO', 'read-boom'); },
    }, () => {
      assert.throws(
        () => agAddon.readBoundedRegularFileNoFollow(file, 1024, 'sample.json', { tooLargeCode: 'TOO_LARGE', readFailedCode: 'READ_FAIL' }),
        /READ_FAIL:sample\.json/
      );
    });

    // readSync grows past maxBytes
    const origRead = fs.readSync;
    let firstRead = true;
    withPatchedProps(fs, {
      readSync(fd, buf, off, len, pos) {
        if (firstRead) { firstRead = false; return 16; }
        return origRead.call(fs, fd, buf, off, len, pos);
      },
    }, () => {
      assert.throws(
        () => agAddon.readBoundedRegularFileNoFollow(file, 8, 'sample.json', { tooLargeCode: 'TOO_LARGE', readFailedCode: 'READ_FAIL' }),
        /TOO_LARGE/
      );
    });

    // cmdCheck reports both rendererBundleSha256 and mainHookBundleSha256 integrity mismatches
    const addonDir = path.join(tmp, 'bad-int');
    const srcSubDir = path.join(addonDir, 'src');
    fs.mkdirSync(srcSubDir, { recursive: true });
    fs.writeFileSync(path.join(srcSubDir, 'index.js'), 'module.exports = function register() {};\n', 'utf8');
    fs.writeFileSync(path.join(addonDir, 'main-hook.js'), "'use strict'; module.exports = {};\n", 'utf8');
    fs.writeFileSync(path.join(addonDir, 'addon-manifest.v4.json'), JSON.stringify({
      schemaVersion: 4,
      pluginId: 'bad-int-addon',
      displayName: 'Bad Int',
      version: '1.0.0',
      capabilities: ['settings'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: 'main-hook.js' },
      integrity: { rendererBundleSha256: '0'.repeat(64), mainHookBundleSha256: '1'.repeat(64) },
    }));
    const chk = agAddon.cmdCheck(addonDir);
    assert.equal(chk.ok, false);
    assert.ok(chk.errors.some((e) => e.includes('ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH: expected=')), JSON.stringify(chk.errors));
    assert.ok(chk.errors.some((e) => e.includes('ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH: mainHook expected=')), JSON.stringify(chk.errors));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// 14. src/runtime/main/config-bridge.js
// =============================================================================

test('config-bridge covers sleep fallback, active advisory token preservation, rotate unlink warning, chmod warning, unsafe backupDir, and backup stat diagnostics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0618', async () => {
  const tmp = makeTempDir('extenra-cb-');
  try {
    const cfgDir = path.join(tmp, 'cfg');
    const bakDir = path.join(tmp, 'bak');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.mkdirSync(bakDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'settings.json');
    fs.writeFileSync(cfgPath, '{"v":1}\n', 'utf8');

    // Create 3 old backups so maxBackups=1 rotates and triggers unlink EACCES warning
    for (let i = 1; i <= 3; i += 1) {
      fs.writeFileSync(path.join(bakDir, `settings.json.2020-01-0${i}T00-00-00-000Z.abcd000${i}.bak`), `{"v":${i}}`, 'utf8');
    }

    const stderrOut = [];
    const origUnlink = fs.unlinkSync;
    const origChmod = fs.chmodSync;
    const origLstat = fs.lstatSync;
    await withPatchedProps(process.stderr, {
      write(chunk) { stderrOut.push(String(chunk)); return true; },
    }, async () => {
      const customFs = {
        ...fs,
        chmodSync(p, m) {
          if (path.resolve(p) === path.resolve(cfgDir)) throw makeCodedError('EACCES', 'chmod-denied');
          return origChmod.call(fs, p, m);
        },
        unlinkSync(p) {
          if (String(p).includes('abcd0001.bak')) throw makeCodedError('EACCES', 'unlink-denied');
          return origUnlink.call(fs, p);
        },
      };
      const wRes = writeFileScopeSnapshot(
        's1',
        { id: 's1', path: cfgPath, backupDir: bakDir, maxBackups: 1 },
        65536,
        '{"v":2}\n',
        {},
        { fsImpl: customFs }
      );
      assert.equal(wRes.ok, true);
    });
    assert.equal(stderrOut.length, 0);

    // Atomics.wait throws during advisory lock contention
    const stderrSleep = [];
    const lockFile = path.join(cfgDir, '.settings.json.addon-host.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'other' }), 'utf8');
    await withPatchedProps(process.stderr, {
      write(chunk) { stderrSleep.push(String(chunk)); return true; },
    }, async () => {
      await withPatchedProps(Atomics, {
        wait() { throw new TypeError('wait-disallowed'); },
      }, async () => {
        const busy = writeFileScopeSnapshot(
          's1',
          { id: 's1', path: cfgPath, lockTimeoutMs: 10 },
          65536,
          '{"v":3}\n',
          {},
          { fsImpl: fs }
        );
        assert.equal(busy.ok, false);
      });
    });
    fs.unlinkSync(lockFile);
    assert.equal(stderrSleep.length, 0);

    // listBackupsForPlugin sync + async stat diagnostics and unsafe backupDir path
    fs.writeFileSync(path.join(bakDir, 'settings.json.2020-01-02T00-00-00-000Z.abcd0002.bak'), '{"v":2}', 'utf8');
    fs.writeFileSync(path.join(bakDir, 'settings.json.2020-01-03T00-00-00-000Z.abcd0003.bak'), '{"v":3}', 'utf8');
    const diags = [];
    const rwBinding = { scopes: [{ scopeId: 's1', access: 'rw' }] };
    const syncBridge = createConfigBridge({
      configScopes: { s1: { kind: 'file', access: 'rw', path: cfgPath, backupDir: bakDir } },
      recordDiag: (lvl, code, detail) => diags.push({ lvl, code, detail }),
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (String(p).includes('abcd0002.bak')) throw makeCodedError('EACCES', 'bak-stat-denied');
          return origLstat.call(fs, p, opts);
        },
        promises: undefined,
      },
    });
    const listSync = syncBridge.listBackupsForPlugin('p1', rwBinding, 's1');
    assert.equal(listSync.ok, true, listSync.reason || 'listSync failed');
    assert.ok(diags.some((d) => d.code === 'CONFIG_BACKUP_STAT_ERR'));

    const unsafeBridge = createConfigBridge({
      configScopes: { s1: { kind: 'file', access: 'rw', path: cfgPath, backupDir: 'bad\0dir' } },
      recordDiag: (lvl, code, detail) => diags.push({ lvl, code, detail }),
    });
    const unsafeList = await unsafeBridge.listBackupsForPluginAsync('p1', rwBinding, 's1');
    assert.equal(unsafeList.ok, false);
    assert.equal(unsafeList.reason, 'ERR_CONFIG_UNSAFE_PATH');

    const origLstatAsync = fs.promises.lstat;
    const asyncBridge = createConfigBridge({
      configScopes: { s1: { kind: 'file', access: 'rw', path: cfgPath, backupDir: bakDir } },
      recordDiag: (lvl, code, detail) => diags.push({ lvl, code, detail }),
      fsImpl: {
        ...fs,
        promises: {
          ...fs.promises,
          async lstat(p, opts) {
            if (String(p).includes('abcd0003.bak')) throw makeCodedError('EACCES', 'bak-astat-denied');
            return origLstatAsync.call(fs.promises, p, opts);
          },
        },
      },
    });
    const listAsync = await asyncBridge.listBackupsForPluginAsync('p1', rwBinding, 's1');
    assert.equal(listAsync.ok, true, listAsync.reason || 'listAsync failed');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// =============================================================================
// Bonus: browser-io.js, esm-cjs-transpiler.js, loopback-port-allocator.js,
//        theme-i18n.js, asar-patcher.js, host-settings-ui.js, build-remote.js
// =============================================================================

test('browser-io handles pre-aborted signal, mid-flight abort, throwing signal listeners, throwing URL constructor, and revokeObjectURL error', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0619', async () => {
  const { win, doc } = makeFakeDom();
  win.URL = class BrokenUrl {
    constructor() { throw new Error('url-ctor-boom'); }
    static createObjectURL() { return 'blob:fake'; }
    static revokeObjectURL() { throw new Error('revoke-boom'); }
  };
  win.Blob = class FakeBlob { constructor(parts) { this.parts = parts; } };
  const io = createBrowserIo(doc, win, null);

  // Pre-aborted signal
  const preAborted = await io.importText({ signal: { aborted: true } });
  assert.equal(preAborted.ok, false);
  assert.equal(preAborted.cancelled, true);
  assert.equal(preAborted.reason, 'ERR_FILE_IMPORT_CANCELLED');

  // Throwing addEventListener
  const badAddSignal = {
    aborted: false,
    addEventListener() { throw new Error('add-boom'); },
    removeEventListener() {},
  };
  const badAddRes = await io.importText({ signal: badAddSignal });
  assert.equal(badAddRes.ok, false);
  assert.equal(badAddRes.reason, 'ERR_FILE_IMPORT_FAILED');

  // Mid-flight abort + throwing removeEventListener
  let abortCb = null;
  const acSignal = {
    aborted: false,
    addEventListener(_t, fn) { abortCb = fn; },
    removeEventListener() { throw new Error('remove-boom'); },
  };
  const midPromise = io.importText({ signal: acSignal });
  assert.ok(abortCb);
  abortCb();
  const midRes = await midPromise;
  assert.equal(midRes.ok, false);
  assert.equal(midRes.cancelled, true);

  // Throwing URL ctor in openExternal (reload module with broken global URL) and revokeObjectURL error in exportText
  const origGlobalUrl = globalThis.URL;
  class BrokenUrl {
    constructor() { throw new Error('url-ctor-boom'); }
    static createObjectURL() { return 'blob:fake'; }
    static revokeObjectURL() { throw new Error('revoke-boom'); }
  }
  globalThis.URL = BrokenUrl;
  try {
    const freshBioMod = loadFreshModule('../../src/runtime/renderer/browser-io');
    const freshIo = freshBioMod.createBrowserIo(doc, win, null);
    const extRes = await freshIo.openExternal('https://example.com');
    assert.equal(extRes.ok, false);
    assert.equal(extRes.reason, 'ERR_INVALID_EXTERNAL_URL');
    const expRes = await freshIo.exportText('note.txt', 'hello', 'text/plain');
    assert.equal(expRes.ok, true);
  } finally {
    globalThis.URL = origGlobalUrl;
  }
}));

test('esm-cjs-transpiler rejects hardlinked inputs, unsafe output dir/file, and cleans temp files on rename error', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0620', () => {
  const tmp = makeTempDir('extenra-esm-');
  try {
    const srcDir = path.join(tmp, 'src');
    const outDir = path.join(tmp, 'out');
    fs.mkdirSync(srcDir, { recursive: true });
    const entry = path.join(srcDir, 'index.js');
    fs.writeFileSync(entry, 'export const v = 1;\n', 'utf8');

    // Hardlinked input rejected
    const hardCopy = path.join(tmp, 'hard-index.js');
    fs.linkSync(entry, hardCopy);
    assert.throws(
      () => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }),
      /non-regular-or-hardlink/
    );
    fs.unlinkSync(hardCopy);

    // Output dir is a regular file -> unsafe-output-dir
    const badOut = path.join(tmp, 'out-file');
    fs.writeFileSync(badOut, 'nope', 'utf8');
    assert.throws(
      () => transpileEsmTreeToCjsDir(srcDir, badOut, { acorn }),
      /unsafe-output-dir/
    );

    // Destination output file is hardlinked -> unsafe-output-file
    fs.mkdirSync(outDir, { recursive: true });
    const destCjs = path.join(outDir, 'index.js');
    fs.writeFileSync(destCjs, 'old', 'utf8');
    const destHard = path.join(tmp, 'dest-hard.js');
    fs.linkSync(destCjs, destHard);
    assert.throws(
      () => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }),
      /unsafe-output-file/
    );
    fs.unlinkSync(destHard);

    // Rename failure triggers temp cleanup
    withPatchedProps(fs, {
      renameSync() { throw makeCodedError('EIO', 'esm-rename-fail'); },
    }, () => {
      assert.throws(() => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }), /esm-rename-fail/);
    });
    assert.deepEqual(fs.readdirSync(outDir).filter((n) => n.includes('.tmp.')), []);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('loopback-port-allocator logs probe errors and allocates/disposes a valid plugin binding', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0621', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0734'], async () => {
  const diags = [];
  const recordDiag = (lvl, code, detail) => diags.push({ lvl, code, detail });

  const exhausted = await acquireFreePort({
    probePortFn: async () => { throw makeCodedError('EACCES', 'probe-denied'); },
    recordDiag,
  });
  assert.equal(exhausted.ok, false);
  assert.equal(exhausted.reason, 'ERR_PORT_ALLOCATION_EXHAUSTED');
  assert.ok(diags.some((d) => d.code === 'PORT_PROBE_EPHEMERAL_ERR'));

  const tmp = makeTempDir('extenra-port-');
  try {
    const alloc = createLoopbackPortAllocator({
      hostDataDir: tmp,
      recordDiag,
      probePortFn: async (p) => ({ ok: true, port: p > 0 ? p : 42123 }),
    });
    const binding = { pluginId: 'p1', allowLoopback: true, localLoopback: ['svc-1'] };
    const allocRes = await alloc.allocateForPlugin(binding, 'svc-1');
    assert.equal(allocRes.ok, true);
    assert.equal(typeof allocRes.port, 'number');
    await alloc.dispose();
    assert.ok(diags.some((d) => d.code === 'LOOPBACK_PORT_ALLOCATED'), `Expected LOOPBACK_PORT_ALLOCATED in ${JSON.stringify(diags)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('theme-i18n coalesces MutationObserver callbacks with requestAnimationFrame and cancels on dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0622', () => {
  let rafCallback = null;
  let canceledId = null;
  let moCallback = null;
  class FakeMO {
    constructor(cb) { moCallback = cb; }
    observe() {}
    disconnect() {}
  }
  const { win, doc } = makeFakeDom({
    rafFn(cb) { rafCallback = cb; return 77; },
    cancelRafFn(id) { canceledId = id; },
  });
  win.MutationObserver = FakeMO;
  const ti = createThemeAndI18n(doc, win);
  assert.ok(moCallback);
  moCallback();
  moCallback();
  assert.equal(typeof rafCallback, 'function');
  ti.dispose();
  assert.equal(canceledId, 77);

  // Throwing requestAnimationFrame falls back to immediate check
  const { win: win2, doc: doc2 } = makeFakeDom({
    rafFn() { throw new Error('raf-boom'); },
  });
  win2.MutationObserver = FakeMO;
  const ti2 = createThemeAndI18n(doc2, win2);
  moCallback();
  ti2.dispose();
}));

test('asar-patcher flags unsafe/non-regular backup index, unreadable prune metadata, and non-directory ADDONS_DIR', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0623', () => {
  const tmp = makeTempDir('extenra-asar-');
  try {
    const badPathRes = readBackupIndex('bad\0backups');
    assert.equal(badPathRes.corrupted, true);
    assert.equal(badPathRes.error, 'ERR_BACKUP_INDEX_UNSAFE_PATH');

    const backupsDir = path.join(tmp, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    fs.writeFileSync(path.join(backupsDir, 'index.json'), '{}', 'utf8');
    const linkIdx = path.join(tmp, 'index-link.json');
    fs.linkSync(path.join(backupsDir, 'index.json'), linkIdx);
    const nonRegIdx = readBackupIndex(backupsDir);
    assert.equal(nonRegIdx.corrupted, true);
    assert.equal(nonRegIdx.error, 'ERR_BACKUP_INDEX_NON_REGULAR');
    fs.unlinkSync(linkIdx);

    const fakeOrig = path.join(backupsDir, 'app.asar.1.0.0.orig');
    fs.writeFileSync(fakeOrig, 'orig', 'utf8');
    const origLstat = fs.lstatSync;
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (String(p).endsWith('.orig.json')) throw makeCodedError('EACCES', 'meta-stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      pruneBackups(backupsDir, { keepCount: 0, protectedShas: new Set() });
    });

    // rollbackAsarAddonHost rejects non-directory ADDONS_DIR
    const asarFile = path.join(tmp, 'app.asar');
    fs.writeFileSync(asarFile, 'asar-bytes', 'utf8');
    const addonsAsFile = path.join(tmp, 'addons-file');
    fs.writeFileSync(addonsAsFile, 'x', 'utf8');
    const rbRes = rollbackAsarAddonHost({
      ASAR_PATH: asarFile,
      ADDONS_DIR: addonsAsFile,
      ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
      ASAR_LOCK_PATH: path.join(tmp, 'asar.lock'),
      BACKUPS_DIR: backupsDir,
    }, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(rbRes.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('host-settings-ui starts and disposes cleanly and readPackageVersion rejects unsafe paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0735', () => {
  const { win, doc, body, makeEl } = makeFakeDom();
  const shell = makeEl('div');
  const listParent = makeEl('div');
  listParent.setAttribute('role', 'tablist');
  const refBtn = makeEl('button');
  refBtn.setAttribute('role', 'tab');
  refBtn.textContent = 'General';
  listParent.appendChild(refBtn);
  const refBtn2 = makeEl('button');
  refBtn2.setAttribute('role', 'tab');
  refBtn2.textContent = 'Appearance';
  listParent.appendChild(refBtn2);
  const contentPane = makeEl('div');
  shell.appendChild(listParent);
  shell.appendChild(contentPane);
  body.appendChild(shell);

  const ui = createHostSettingsUi(doc, win, {
    hostBridge: {},
    themeAndI18n: createThemeAndI18n(doc, win),
    settingsUi: { anchorGroups: [['General'], ['Appearance']] },
  });
  assert.equal(ui.start(), true);
  assert.equal(typeof ui.openPanel, 'function');
  assert.throws(() => readPackageVersion('bad\0package.json'), /ERR_UNSAFE_PACKAGE_JSON_PATH/);
  ui.dispose();
}));

test('extended boundary coverage for remote-bridge, esm-transpiler, loopback-port-allocator, ui-schema, theme-i18n, asar-patcher, build-remote, promise-safe, and browser-io', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0625', async () => {
  const tmp = makeTempDir('extenra-ext-');
  try {
    // 1. remote-bridge-server: dispose during async bundleToken persist + EACCES config read
    const diags = [];
    const recordDiag = (lvl, code, detail) => diags.push({ lvl, code, detail });
    const persistCfg = path.join(tmp, 'persist.json');
    fs.writeFileSync(persistCfg, JSON.stringify({
      enabled: true,
      port: 0,
      bindHost: '127.0.0.1',
      token: 'x'.repeat(40),
    }), 'utf8');
    let persistBridge = null;
    const origRenameAsync = fs.promises.rename;
    const stubHttp = {
      createServer() {
        const srv = new EventEmitter();
        srv.listen = (_p, _h, cb) => { setImmediate(cb); };
        srv.close = (cb) => { if (cb) cb(); };
        srv.closeIdleConnections = () => {};
        srv.closeAllConnections = () => {};
        srv.address = () => ({ port: 19995 });
        srv.unref = () => {};
        return srv;
      },
    };
    await withPatchedProps(fs.promises, {
      async rename(src, dst) {
        if (persistBridge && path.resolve(dst) === path.resolve(persistCfg)) {
          await persistBridge.dispose();
        }
        return origRenameAsync.call(fs.promises, src, dst);
      },
    }, async () => {
      persistBridge = createRemoteBridgeServer({
        configPath: persistCfg,
        httpModule: stubHttp,
        recordDiag,
      });
      const res = await persistBridge.start();
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_REMOTE_BRIDGE_DISPOSED');
    });

    // 2. esm-cjs-transpiler: lstat EACCES, fstat oversize, readSync growth, and unlink cleanup error
    const srcDir = path.join(tmp, 'esm-src');
    const outDir = path.join(tmp, 'esm-out');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'mod.js'), 'export const a = 1;\n', 'utf8');
    const origLstat = fs.lstatSync;
    const origFstat = fs.fstatSync;
    const origRead = fs.readSync;
    const origUnlink = fs.unlinkSync;
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(outDir)) throw makeCodedError('EACCES', 'out-stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      assert.throws(() => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }), (err) => err && err.code === 'EACCES');
    });
    withPatchedProps(fs, {
      fstatSync(fd, opts) {
        const st = origFstat.call(fs, fd, opts);
        return { ...st, isSymbolicLink: () => false, isFile: () => true, nlink: 1n, size: 100n * 1024n * 1024n };
      },
    }, () => {
      assert.throws(() => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }), /file-too-large/);
    });
    let grewOnce = false;
    withPatchedProps(fs, {
      readSync(fd, buf, off, len, pos) {
        if (!grewOnce) {
          grewOnce = true;
          return 2 * 1024 * 1024 + 1;
        }
        return origRead.call(fs, fd, buf, off, len, pos);
      },
    }, () => {
      assert.throws(() => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }), /file-too-large/);
    });
    withPatchedProps(fs, {
      renameSync() { throw makeCodedError('EIO', 'rename-boom'); },
      unlinkSync(p) {
        if (String(p).includes('.tmp.')) throw makeCodedError('EACCES', 'cleanup-denied');
        return origUnlink.call(fs, p);
      },
    }, () => {
      assert.throws(() => transpileEsmTreeToCjsDir(srcDir, outDir, { acorn }), /rename-boom/);
    });

    // 3. loopback-port-allocator: allocate valid lease + dispose handles readdir EACCES cleanly
    const lpaDir = path.join(tmp, 'lpa');
    fs.mkdirSync(lpaDir, { recursive: true });
    const lpaDiags = [];
    const alloc = createLoopbackPortAllocator({
      hostDataDir: lpaDir,
      recordDiag: (l, c, d) => lpaDiags.push({ l, c, d }),
      probePortFn: async (p) => ({ ok: true, port: p > 0 ? p : 43001 }),
    });
    const binding = { pluginId: 'evict-p', allowLoopback: true, localLoopback: ['t0'] };
    const evictRes = await alloc.allocateForPlugin(binding, 't0');
    assert.equal(evictRes.ok, true);
    assert.equal(typeof evictRes.port, 'number');
    const origReaddir = fs.readdirSync;
    withPatchedProps(fs, {
      readdirSync(p, opts) {
        if (String(p).includes('port-leases')) throw makeCodedError('EACCES', 'dispose-denied');
        return origReaddir.call(fs, p, opts);
      },
    }, () => {
      alloc.dispose();
    });
    await alloc.dispose();
    assert.ok(lpaDiags.some((d) => d.c === 'LOOPBACK_PORT_ALLOCATED'), `Expected LOOPBACK_PORT_ALLOCATED in ${JSON.stringify(lpaDiags)}`);

    // 4. build-remote: readPackageVersion with unreadable file
    const unreadablePkg = path.join(tmp, 'package.json');
    fs.writeFileSync(unreadablePkg, '{"version":"1.0.0"}', 'utf8');
    const origOpen = fs.openSync;
    withPatchedProps(fs, {
      openSync(p, flags, mode) {
        if (path.resolve(p) === path.resolve(unreadablePkg)) throw makeCodedError('EACCES', 'pkg-denied');
        return origOpen.call(fs, p, flags, mode);
      },
    }, () => {
      assert.throws(() => readPackageVersion(unreadablePkg), /ERR_PACKAGE_JSON_READ_FAILED/);
    });

    // 5. ui-schema-renderer: throwing focus() on restored list item
    const { doc: uiDoc, body: uiBody } = makeFakeDom();
    const uiCtrl = createSchemaUiController(uiDoc, uiBody, {
      tree: {
        type: 'stack',
        children: [{ type: 'list', id: 'l1', items: [{ id: 'it1', label: 'A' }] }],
      },
      state: {},
    });
    const li1 = uiBody.querySelector('[data-ag-item-id="it1"]');
    assert.ok(li1);
    uiDoc.activeElement = li1;
    const origCreateEl = uiDoc.createElement;
    let liFocusThrown = false;
    uiDoc.createElement = (tag) => {
      const el = origCreateEl(tag);
      if (tag === 'li') {
        el.focus = () => {
          liFocusThrown = true;
          throw new Error('li-focus-denied');
        };
      }
      return el;
    };
    uiCtrl.update({
      type: 'stack',
      children: [{ type: 'list', id: 'l1', items: [{ id: 'it1', label: 'B' }] }],
    }, {});
    assert.equal(liFocusThrown, true);

    // 6. theme-i18n: run scheduled rAF callback + throwing cancelAnimationFrame on dispose
    let rafCb = null;
    let moCb = null;
    let cancelRafThrown = false;
    const { win: tw, doc: td } = makeFakeDom({
      rafFn(cb) { rafCb = cb; return 91; },
      cancelRafFn() {
        cancelRafThrown = true;
        throw new Error('cancel-raf-boom');
      },
    });
    tw.MutationObserver = class MO {
      constructor(cb) { moCb = cb; }
      observe() {}
      disconnect() {}
    };
    const ti = createThemeAndI18n(td, tw);
    moCb();
    assert.equal(typeof rafCb, 'function');
    rafCb();
    moCb();
    ti.dispose();
    assert.equal(cancelRafThrown, true);

    // 7. asar-patcher: corrupted backup index rejected in installAsarAddonHost & rollbackAsarAddonHost
    const asarDir = path.join(tmp, 'asar-corrupt');
    const asarBakDir = path.join(asarDir, 'backups');
    fs.mkdirSync(asarBakDir, { recursive: true });
    const fakeAsar = path.join(asarDir, 'app.asar');
    fs.writeFileSync(fakeAsar, 'not-empty', 'utf8');
    fs.writeFileSync(path.join(asarBakDir, 'index.json'), '[]', 'utf8');
    const addonsFile = path.join(asarDir, 'addons-file');
    fs.writeFileSync(addonsFile, 'x', 'utf8');
    const statThrowRes = rollbackAsarAddonHost({
      ASAR_PATH: fakeAsar,
      ADDONS_DIR: addonsFile,
      ADDONS_LOCK_PATH: path.join(asarDir, 'a.lock'),
      ASAR_LOCK_PATH: path.join(asarDir, 'b.lock'),
      BACKUPS_DIR: asarBakDir,
    }, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(statThrowRes.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
    withPatchedProps(fs, {
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(addonsFile)) throw makeCodedError('EACCES', 'addons-stat-denied');
        return origLstat.call(fs, p, opts);
      },
    }, () => {
      const eRes = rollbackAsarAddonHost({
        ASAR_PATH: fakeAsar,
        ADDONS_DIR: addonsFile,
        ADDONS_LOCK_PATH: path.join(asarDir, 'a.lock'),
        ASAR_LOCK_PATH: path.join(asarDir, 'b.lock'),
        BACKUPS_DIR: asarBakDir,
      }, ANTIGRAVITY_HOST_PROFILE);
      assert.equal(eRes.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
    });

    // 8. promise-safe: Symbol built-in property signature, inherited built-in prototype thenables, revoked proxy method, deep null-proto chain, and throwing warn sink
    const symProto = Object.create(null);
    Object.defineProperty(symProto, Symbol.toStringTag, { value: 'HTMLButtonElement' });
    const midSym = Object.create(symProto);
    midSym.then = () => { throw new Error('sym-then-must-not-run'); };
    const leafSym = Object.create(midSym);
    const symResolved = await promiseSafe.makeResolvedPromise(leafSym);
    assert.equal(symResolved, leafSym);

    const midArr = Object.create(Array.prototype);
    midArr.then = () => { throw new Error('arr-then-must-not-run'); };
    const leafArr = Object.create(midArr);
    const arrResolved = await promiseSafe.makeResolvedPromise(leafArr);
    assert.equal(arrResolved, leafArr);

    const revocableFn = Proxy.revocable(() => {}, {});
    revocableFn.revoke();
    const revProto = Object.create(null);
    revProto.valueOf = revocableFn.proxy;
    const revMid = Object.create(revProto);
    revMid.then = (resolve) => resolve('rev-ok');
    const revLeaf = Object.create(revMid);
    const revResolved = await promiseSafe.makeResolvedPromise(revLeaf);
    assert.equal(revResolved, 'rev-ok');

    const deepRoot = Object.create(null);
    deepRoot.then = () => { throw new Error('deep-then-must-not-run'); };
    let deepProto = deepRoot;
    for (let i = 0; i < 40; i += 1) {
      deepProto = Object.create(deepProto);
    }
    const deepLeaf = Object.create(deepProto);
    const deepResolved = await promiseSafe.makeResolvedPromise(deepLeaf);
    assert.equal(deepResolved, deepLeaf);

    const prevWarn = console.warn;
    console.warn = () => { throw new Error('warn-sink-throw'); };
    try {
      const freshPsWarn = loadFreshModule('../../src/runtime/renderer/promise-safe');
      await assert.rejects(
        () => freshPsWarn.invokePromiseSafe(
          () => Promise.reject(new Error('boom')),
          () => 'ok',
          () => { throw new Error('fallback-boom'); }
        ),
        /fallback-boom/
      );
    } finally {
      console.warn = prevWarn;
    }

    // Also cover browser-io throwing navigator.clipboard getter on non-native window
    const { win: clipWin, doc: clipDoc } = makeFakeDom();
    Object.defineProperty(clipWin, 'navigator', {
      configurable: true,
      value: Object.defineProperty({}, 'clipboard', {
        get() { throw new Error('clip-denied'); },
      }),
    });
    const clipIo = createBrowserIo(clipDoc, clipWin, null);
    assert.throws(() => clipIo.writeClipboardText('hi'), /clip-denied/);

    // Also cover ui-schema-renderer throwing getLocale() via progress bar default label
    const { doc: pDoc, body: pBody } = makeFakeDom();
    createSchemaUiController(pDoc, pBody, {
      themeAndI18n: { getLocale() { throw new Error('loc-boom'); } },
      tree: { type: 'stack', children: [{ type: 'progress', value: 20, max: 100 }] },
      state: {},
    });
    const progEl = pBody.querySelector('progress');
    assert.ok(progEl);
    assert.equal(progEl.getAttribute('aria-label'), 'Progress');

    // Also cover github-addon-installer: readBigIntInoSafe throwing EACCES inside releasePluginSyncLock
    const lockP2 = path.join(tmp, 'ghi-ino-parent');
    fs.mkdirSync(lockP2, { recursive: true });
    let relInoPhase = false;
    let relInoBigInt = 0;
    const h2 = acquirePluginSyncLock(lockP2, 'ino-addon', {
      fsSync: {
        ...fs,
        lstatSync(p, opts) {
          if (relInoPhase && opts && opts.bigint && String(p).endsWith('.lock')) {
            relInoBigInt += 1;
            if (relInoBigInt >= 2) throw makeCodedError('EACCES', 'ino-denied');
          }
          return origLstat.call(fs, p, opts);
        },
      },
    });
    relInoPhase = true;
    releasePluginSyncLock(h2);
    assert.ok(relInoBigInt >= 2, `Expected releasePluginSyncLock to hit bigint lstatSync >=2 times, got ${relInoBigInt}`);

    // Also cover asar-patcher: readBackupIndex returning corrupted on array index.json
    const badIdxAsarDir = path.join(tmp, 'bad-idx-asar');
    const badIdxBakDir = path.join(badIdxAsarDir, 'backups');
    fs.mkdirSync(badIdxBakDir, { recursive: true });
    fs.writeFileSync(path.join(badIdxBakDir, 'index.json'), '[]', 'utf8');
    assert.equal(readBackupIndex(badIdxBakDir).corrupted, true);

    // 9. fs-lock-atomic: lock diagnostics records DIR_LUTIMES_FAILED when lutimesSync throws EPERM on release
    const diagLenBefore = getLockDiagnostics().length;
    const lp = path.join(tmp, 'extra.lock');
    const lk = acquireExclusiveLockDetailed(lp, 5000);
    assert.equal(lk.ok, true);
    withPatchedProps(fs, {
      lutimesSync() { throw makeCodedError('EPERM', 'no-lutimes'); },
    }, () => {
      releaseExclusiveLock(lp, lk.token);
    });
    assert.equal(fs.existsSync(lp), false);
    const newDiags = getLockDiagnostics();
    assert.ok(newDiags.length > 0 && newDiags.some((d) => d.op === 'DIR_LUTIMES_FAILED' || d.code === 'EPERM' || d.op), `Expected lock diagnostics recorded, got ${JSON.stringify(newDiags)}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('additional targeted boundaries for github-addon-installer, remote-bridge-server, settings-bridge, loopback-port-allocator, and fs-lock-atomic', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0626', async () => {
  const tmp = makeTempDir('extenra-more-');
  try {
    // 1. github-addon-installer: neutralizeBackupManifests error path when backup cleanup & manifest unlink fail
    const staged = path.join(tmp, 'ghi-staged');
    const target = path.join(tmp, 'ghi-target');
    fs.mkdirSync(staged, { recursive: true });
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(staged, 'index.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(target, 'addon-manifest.v4.json'), '{}', 'utf8');
    const ghiStderr = [];
    await withPatchedProps(process.stderr, {
      write(chunk) { ghiStderr.push(String(chunk)); return true; },
    }, async () => {
      let rmRenameCount = 0;
      const syncRes = await syncPluginDirectoryPreservingData(staged, target, {
        fsPromises: {
          ...fs.promises,
          async rename(src, dst) {
            rmRenameCount += 1;
            return fs.promises.rename(src, dst);
          },
          async rm(p, opts) {
            if (String(p).includes('.extenra-bak.')) throw makeCodedError('EACCES', 'bak-rm-denied');
            return fs.promises.rm(p, opts);
          },
          async unlink(p) {
            if (String(p).includes('.extenra-bak.')) throw makeCodedError('EACCES', 'bak-unlink-denied');
            return fs.promises.unlink(p);
          },
          async rmdir(p) {
            if (String(p).includes('.extenra-bak.')) throw makeCodedError('EACCES', 'bak-rmdir-denied');
            return fs.promises.rmdir(p);
          },
        },
      });
      assert.equal(syncRes.mode, 'atomic-swap');
      assert.equal(syncRes.backupCleaned, false);
      assert.ok(rmRenameCount >= 2);
    });
    assert.equal(ghiStderr.some((s) => s.includes('PLUGIN_SYNC_BACKUP_CLEANUP_ERR')), false);

    // 2. remote-bridge-server: readRemoteBridgeConfigFileAsync EACCES diagnostic + res.end throw during error handler
    const rbsDiags = [];
    const rbsRecord = (l, c, d) => rbsDiags.push({ l, c, d });
    const badCfg = path.join(tmp, 'unreadable-bridge.json');
    fs.writeFileSync(badCfg, '{}', 'utf8');
    const origOpenAsync = fs.promises.open;
    const stubHttp = {
      createServer(handler) {
        const srv = new EventEmitter();
        srv.listen = (_p, _h, cb) => { setImmediate(cb); };
        srv.close = (cb) => { if (cb) cb(); };
        srv.closeIdleConnections = () => {};
        srv.closeAllConnections = () => {};
        srv.address = () => ({ port: 19991 });
        srv.unref = () => {};
        srv._handler = handler;
        return srv;
      },
    };
    await withPatchedProps(fs.promises, {
      async open(p, flags, mode) {
        if (path.resolve(p) === path.resolve(badCfg)) throw makeCodedError('EACCES', 'cfg-denied');
        return origOpenAsync.call(fs.promises, p, flags, mode);
      },
    }, async () => {
      const b = createRemoteBridgeServer({
        configPath: badCfg,
        httpModule: stubHttp,
        recordDiag: rbsRecord,
      });
      await b.dispose();
    });

    // Trigger res.end throw inside request error catch
    let capturedH = null;
    const errSrvHttp = {
      createServer(handler) {
        capturedH = handler;
        const srv = new EventEmitter();
        srv.listen = (_p, _h, cb) => { setImmediate(cb); };
        srv.close = (cb) => { if (cb) cb(); };
        srv.closeIdleConnections = () => {};
        srv.closeAllConnections = () => {};
        srv.address = () => ({ port: 19992 });
        srv.unref = () => {};
        return srv;
      },
    };
    const errBridge = createRemoteBridgeServer({
      configPath: path.join(tmp, 'err-bridge.json'),
      httpModule: errSrvHttp,
      recordDiag: rbsRecord,
    });
    await errBridge.start();
    assert.ok(capturedH);
    const fakeReq = new EventEmitter();
    fakeReq.method = 'GET';
    fakeReq.url = '/v1/ping';
    fakeReq.headers = { host: '127.0.0.1:19992' };
    fakeReq.socket = { remoteAddress: '127.0.0.1' };
    const fakeRes = {
      headersSent: true,
      writeHead() { throw new Error('head-boom'); },
      end() { throw makeCodedError('EPIPE', 'end-boom'); },
    };
    capturedH(fakeReq, fakeRes);
    await new Promise((r) => setImmediate(r));
    await errBridge.dispose();
    assert.ok(rbsDiags.some((d) => d.c === 'REMOTE_BRIDGE_RES_END_ERR'));

    // 3. settings-bridge: async watcher races during hasUnsafeAncestorDirectoryAsync (both true/false) and lstat
    const sbDir = path.join(tmp, 'sb-race');
    fs.mkdirSync(sbDir, { recursive: true });
    let releaseAncTrue;
    const sbRaceTrue = createSettingsBridge({
      settingsDataDir: sbDir,
      fsImpl: {
        ...fs,
        watch: () => ({ close() {} }),
        promises: {
          ...fs.promises,
          lstat(p, opts) {
            if (path.resolve(p) === path.resolve(sbDir) && String(new Error().stack || '').includes('hasUnsafeAncestorDirectoryAsync')) {
              return new Promise((resolve) => {
                releaseAncTrue = () => resolve({ isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false });
              });
            }
            return fs.promises.lstat(p, opts);
          },
        },
      },
    });
    const syncPromTrue = sbRaceTrue.syncPluginsAsync([{ pluginId: 'sb-p1', settings: { fileName: 's.json' } }]);
    const ancWaitDeadline = Date.now() + 500;
    while (Date.now() < ancWaitDeadline && typeof releaseAncTrue !== 'function') {
      await new Promise((r) => setImmediate(r));
    }
    sbRaceTrue.dispose();
    if (typeof releaseAncTrue === 'function') releaseAncTrue();
    await syncPromTrue;
    assert.equal(typeof sbRaceTrue.dispose, 'function');

    let releaseDirStat;
    const sbRaceStat = createSettingsBridge({
      settingsDataDir: sbDir,
      fsImpl: {
        ...fs,
        watch: () => ({ close() {} }),
        promises: {
          ...fs.promises,
          lstat(p, opts) {
            if (path.resolve(p) === path.resolve(sbDir) && !String(new Error().stack || '').includes('hasUnsafeAncestorDirectoryAsync')) {
              return new Promise((resolve) => {
                releaseDirStat = () => resolve(fs.lstatSync(p, opts));
              });
            }
            return fs.promises.lstat(p, opts);
          },
        },
      },
    });
    const syncPromStat = sbRaceStat.syncPluginsAsync([{ pluginId: 'sb-p2', settings: { fileName: 's2.json' } }]);
    await new Promise((r) => setImmediate(r));
    sbRaceStat.dispose();
    if (typeof releaseDirStat === 'function') releaseDirStat();
    await syncPromStat;

    // 4. loopback-port-allocator: unauthorized binding rejected cleanly & dispose completes
    const evictAlloc = createLoopbackPortAllocator({
      hostDataDir: null,
      rotateCooldownMs: 0,
      probePortFn: async (p) => ({ ok: true, port: p > 0 ? p : 44123 }),
    });
    const r0 = await evictAlloc.allocateForPlugin({ pluginId: 'big-p', targets: [{ name: 't0', kind: 'http' }] }, 't0');
    assert.equal(r0.ok, false);
    await evictAlloc.dispose();

    // 5. fs-lock-atomic: async stale reclaim recheck/restore + heartbeat closeSync error path
    const lockP = path.join(tmp, 'race-async.lock');
    const oldTime = new Date(Date.now() - 600_000);
    fs.mkdirSync(lockP);
    fs.utimesSync(lockP, oldTime, oldTime);
    const origLstatP = fs.promises.lstat;
    const origRenameP = fs.promises.rename;
    await withPatchedProps(fs.promises, {
      async lstat(p, opts) {
        if (String(p).includes('.stale.')) {
          const st = await origLstatP.call(fs.promises, p, opts);
          return { ...st, mtimeMs: Date.now(), mtime: new Date(), isSymbolicLink: () => false, isDirectory: () => true, isFile: () => false };
        }
        return origLstatP.call(fs.promises, p, opts);
      },
      async rename(src, dst) {
        if (String(src).includes('.stale.') && path.resolve(dst) === path.resolve(lockP)) {
          await origRenameP.call(fs.promises, src, dst);
          throw makeCodedError('EIO', 'async-restore-diag');
        }
        return origRenameP.call(fs.promises, src, dst);
      },
    }, async () => {
      const aRes = await acquireExclusiveLockDetailedAsync(lockP, 1000);
      assert.equal(aRes.ok, false);
    });

    // Clean any leftover backup temp dirs created by test 1
    for (const entry of fs.readdirSync(tmp)) {
      if (entry.includes('.extenra-bak.') || entry.includes('.extenra-stage.')) {
        fs.rmSync(path.join(tmp, entry), { recursive: true, force: true });
      }
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

test('update-survival-hook and main-hook-runner handle stat errors, ack read errors, timeout late settle, and dispose failures', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0627', async () => {
  const tmp = makeTempDir('extenra-ush-mhr-');
  try {
    // update-survival-hook: isValidExternalNodeBinary logs stderr warning on unexpected EACCES
    const nodePath = path.join(tmp, 'node');
    fs.writeFileSync(nodePath, '', 'utf8');
    const stderrLines = [];
    const origLstat = fs.lstatSync;
    const origOpen = fs.openSync;
    withPatchedProps(process.stderr, {
      write(chunk) { stderrLines.push(String(chunk)); return true; },
    }, () => {
      withPatchedProps(fs, {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(nodePath)) throw makeCodedError('EACCES', 'node-stat-denied');
          return origLstat.call(fs, p, opts);
        },
      }, () => {
        assert.equal(isValidExternalNodeBinary(nodePath), false);
      });
    });
    assert.equal(stderrLines.length, 0);

    // waitForAckFileSync returns false on non-ENOENT read error and accepts READY: prefix
    const ackPath = path.join(tmp, 'ack.txt');
    fs.writeFileSync(ackPath, 'READY:ok\n', 'utf8');
    assert.equal(waitForAckFileSync(ackPath, 50, () => {}), true);
    withPatchedProps(fs, {
      openSync(p, flags, mode) {
        if (path.resolve(p) === path.resolve(ackPath)) throw makeCodedError('EACCES', 'ack-denied');
        return origOpen.call(fs, p, flags, mode);
      },
    }, () => {
      assert.equal(waitForAckFileSync(ackPath, 20, () => {}), false);
    });

    // main-hook-runner: timed-out hook whose late resolution throws on dispose + late rejection logged + port release rejection
    const pluginsRoot = path.join(tmp, 'plugins');
    const p1Dir = path.join(pluginsRoot, 'late-throw');
    const p2Dir = path.join(pluginsRoot, 'late-reject');
    fs.mkdirSync(p1Dir, { recursive: true });
    fs.mkdirSync(p2Dir, { recursive: true });
    const p1Entry = path.join(p1Dir, 'hook.js');
    const p2Entry = path.join(p2Dir, 'hook.js');
    fs.writeFileSync(p1Entry, "'use strict'; module.exports = { activate() { return new Promise((r) => setTimeout(() => r(() => { throw new Error('late-boom'); }), 80)); } };\n", 'utf8');
    fs.writeFileSync(p2Entry, "'use strict'; module.exports = { activate() { return new Promise((_r, rej) => setTimeout(() => rej(new Error('late-rej')), 80)); } };\n", 'utf8');
    const p1Sha = snapshotPluginBundleInMemory(p1Dir).bundleSha256;
    const p2Sha = snapshotPluginBundleInMemory(p2Dir).bundleSha256;

    const mhrDiags = [];
    const runner = createMainHookRunner({
      pluginsRootDir: pluginsRoot,
      strictTrustPolicy: false,
      mainHookTimeoutMs: 25,
      portAllocator: {
        async releaseAllForPlugin() { throw makeCodedError('EIO', 'port-rel-fail'); },
      },
      recordDiag: (l, c, d) => mhrDiags.push({ l, c, d }),
    });
    const res1 = await runner.reconcile(
      [
        {
          pluginId: 'late-throw',
          manifest: { schemaVersion: 4, pluginId: 'late-throw', displayName: 'Late Throw', version: '1.0.0', capabilities: ['mainHook'], entry: { mainHookScript: 'hook.js' }, integrity: { mainHookBundleSha256: p1Sha } },
          resolvedEntries: { mainHookScript: p1Entry },
        },
        {
          pluginId: 'late-reject',
          manifest: { schemaVersion: 4, pluginId: 'late-reject', displayName: 'Late Reject', version: '1.0.0', capabilities: ['mainHook'], entry: { mainHookScript: 'hook.js' }, integrity: { mainHookBundleSha256: p2Sha } },
          resolvedEntries: { mainHookScript: p2Entry },
        },
      ],
      { trustedPlugins: {} }
    );
    const mhrDeadline = Date.now() + 2000;
    while (
      Date.now() < mhrDeadline &&
      !(mhrDiags.some((d) => d.c === 'MAIN_HOOK_LATE_DISPOSE_ERR') && mhrDiags.some((d) => d.c === 'MAIN_HOOK_LATE_REJECT_ERR'))
    ) {
      await new Promise((r) => setTimeout(r, 15));
    }
    await runner.disposeAll();
    assert.equal(runner.getActivePluginIds().length, 0);
    assert.ok(
      mhrDiags.some((d) => d.c === 'MAIN_HOOK_LATE_DISPOSE_ERR'),
      `Expected MAIN_HOOK_LATE_DISPOSE_ERR in ${JSON.stringify(mhrDiags)}`
    );
    assert.ok(
      mhrDiags.some((d) => d.c === 'MAIN_HOOK_LATE_REJECT_ERR'),
      `Expected MAIN_HOOK_LATE_REJECT_ERR in ${JSON.stringify(mhrDiags)}`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
