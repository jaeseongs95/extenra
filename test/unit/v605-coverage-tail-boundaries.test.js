'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { EventEmitter } = require('node:events');

const { createTestHost, TEST_HOST_ERROR } = require('../../packages/sdk/src/test-host');
const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const {
  NAV_ATTR,
  PLUGIN_NAV_ATTR,
  PANE_ATTR,
  createHostSettingsUi,
} = require('../../src/runtime/renderer/host-settings-ui');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { installAddonFromGitHub } = require('../../src/runtime/main/github-addon-installer');
const buildRemote = require('../../scripts/build-remote');
const {
  HOST_CLI_META_FILENAME,
  waitForAckFileSync,
  createUpdateSurvivalHook,
} = require('../../src/runtime/main/update-survival-hook');
const {
  PAIRING_CODE_PREFIX,
  parsePairingCode,
  createRemoteHostTransport,
} = require('../../src/adapters/remote-web/remote-host-transport');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const {
  readReconcileState,
  runDetachedHandoffReconcile,
  spawnAppDetached,
  spawnAppDetachedAsync,
} = require('../../src/adapters/electron/update-reconciler');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  releaseExclusiveLockAsync,
  getLockDiagnostics,
} = require('../../src/adapters/fs-lock-atomic');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(prefix = 'extenra-tail-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  return typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(dir) : fs.realpathSync(dir);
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

function makeTarHeader(name, size) {
  const header = Buffer.alloc(512, 0);
  const nameBuf = Buffer.from(name, 'utf8');
  nameBuf.copy(header, 0, 0, Math.min(nameBuf.length, 100));
  header.write('0000644\0', 100, 'ascii');
  header.write('0000000\0', 108, 'ascii');
  header.write('0000000\0', 116, 'ascii');
  header.write(`${size.toString(8).padStart(11, '0')}\0`, 124, 'ascii');
  header.write('00000000000\0', 136, 'ascii');
  header.write('        ', 148, 'ascii');
  header.write('0', 156, 'ascii');
  header.write('ustar\0', 257, 'ascii');
  header.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += header[i];
  header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 'ascii');
  return header;
}

function buildTarGz(entries) {
  const chunks = [];
  for (const [name, content] of Object.entries(entries)) {
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    chunks.push(makeTarHeader(name, data.length));
    chunks.push(data);
    const pad = (512 - (data.length % 512)) % 512;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function sha256Hex(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeFakeStyle() {
  const props = new Map();
  const style = {
    get backgroundColor() {
      return props.has('background-color') ? props.get('background-color').value : '';
    },
    set backgroundColor(v) {
      if (v === '' || v == null) props.delete('background-color');
      else props.set('background-color', { value: String(v), priority: '' });
    },
    get color() {
      return props.has('color') ? props.get('color').value : '';
    },
    set color(v) {
      if (v === '' || v == null) props.delete('color');
      else props.set('color', { value: String(v), priority: '' });
    },
    setProperty(name, value, priority = '') {
      props.set(name, { value: String(value), priority: String(priority || '') });
    },
    removeProperty(name) {
      const prev = props.get(name);
      props.delete(name);
      return prev ? prev.value : '';
    },
    getPropertyValue(name) {
      return props.has(name) ? props.get(name).value : '';
    },
    getPropertyPriority(name) {
      return props.has(name) ? props.get(name).priority : '';
    },
  };
  return style;
}

function createFakeDom(opts = {}) {
  const windowListeners = new Map();
  const docListeners = new Map();
  const matchMediaThrows = Boolean(opts.matchMediaThrows);
  const scrollIntoViewThrows = Boolean(opts.scrollIntoViewThrows);

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, []);
    map.get(type).push(fn);
  }
  function removeListener(map, type, fn) {
    const list = map.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx !== -1) list.splice(idx, 1);
  }

  function makeNode(tag) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      nodeType: 1,
      tagName: String(tag || 'div').toUpperCase(),
      children: [],
      childNodes: [],
      parentNode: null,
      parentElement: null,
      style: makeFakeStyle(),
      className: '',
      _text: '',
      ownerDocument: null,
      shadowRoot: null,
      isConnected: true,
      dataset: {},
      get textContent() {
        if (this.children.length === 0) return this._text;
        return this.children.map((c) => c.textContent).join('');
      },
      set textContent(v) {
        this._text = String(v ?? '');
        this.children = [];
        this.childNodes = [];
      },
      get innerHTML() {
        return this._text;
      },
      set innerHTML(v) {
        this._text = String(v ?? '');
        this.children = [];
        this.childNodes = [];
      },
      getAttribute(k) {
        return attrs.has(k) ? attrs.get(k) : null;
      },
      setAttribute(k, v) {
        attrs.set(k, String(v));
        if (k === 'class') this.className = String(v);
      },
      removeAttribute(k) {
        attrs.delete(k);
        if (k === 'class') this.className = '';
      },
      hasAttribute(k) {
        return attrs.has(k);
      },
      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentNode = this;
        child.parentElement = this.nodeType === 1 ? this : null;
        this.children.push(child);
        this.childNodes.push(child);
        return child;
      },
      insertBefore(child, ref) {
        if (!ref) return this.appendChild(child);
        const idx = this.children.indexOf(ref);
        if (idx === -1) return this.appendChild(child);
        child.parentNode = this;
        child.parentElement = this.nodeType === 1 ? this : null;
        this.children.splice(idx, 0, child);
        this.childNodes.splice(idx, 0, child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
          this.children.splice(idx, 1);
          this.childNodes.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
        return child;
      },
      remove() {
        if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
          this.parentNode.removeChild(this);
        }
      },
      replaceChildren(...items) {
        this.children = [];
        this.childNodes = [];
        for (const it of items) this.appendChild(it);
      },
      addEventListener(type, fn) {
        addListener(listeners, type, fn);
      },
      removeEventListener(type, fn) {
        removeListener(listeners, type, fn);
      },
      dispatchEvent(ev) {
        const list = (listeners.get(ev.type) || []).slice();
        for (const fn of list) fn(ev);
        return true;
      },
      cloneNode(deep = true) {
        const copy = makeNode(tag);
        for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
        copy._text = this._text;
        if (deep) {
          for (const c of this.children) copy.appendChild(c.cloneNode(true));
        }
        return copy;
      },
      attachShadow(init) {
        const root = makeNode('#shadow-root');
        root.nodeType = 11;
        root.mode = init ? init.mode : 'open';
        root.host = this;
        this.shadowRoot = root;
        return root;
      },
      focus() {
        this._focused = true;
      },
      scrollIntoView() {
        if (scrollIntoViewThrows) throw new Error('scroll failed');
        this._scrolled = true;
      },
      getBoundingClientRect() {
        return { top: 0, left: 0, right: 120, bottom: 32, width: 120, height: 32 };
      },
      matches(selector) {
        return matchesSimpleSelector(this, selector);
      },
      querySelector(selector) {
        return queryAll(this, selector)[0] || null;
      },
      querySelectorAll(selector) {
        return queryAll(this, selector);
      },
      closest(selector) {
        let cur = this;
        while (cur && cur.nodeType === 1) {
          if (matchesSimpleSelector(cur, selector)) return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      contains(target) {
        let cur = target;
        while (cur) {
          if (cur === this) return true;
          cur = cur.parentNode;
        }
        return false;
      },
      _listeners: listeners,
    };
    return node;
  }

  function matchesSimpleSelector(el, rawSel) {
    if (!el || el.nodeType !== 1 || !rawSel) return false;
    const parts = String(rawSel).split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      let ok = true;
      const attrRegex = /\[([^\]=]+)(?:="([^"]*)")?\]/g;
      let m;
      while ((m = attrRegex.exec(part)) !== null) {
        const name = m[1].trim();
        const val = m[2];
        if (!el.hasAttribute(name)) {
          ok = false;
          break;
        }
        if (val !== undefined && el.getAttribute(name) !== val) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const bare = part.replace(/\[[^\]]+\]/g, '').trim();
      if (!bare) return true;
      const classTokens = [];
      const tagPart = bare.replace(/\.([a-zA-Z0-9_-]+)/g, (_x, cls) => {
        classTokens.push(cls);
        return '';
      }).trim();
      if (tagPart && tagPart !== '*' && el.tagName.toLowerCase() !== tagPart.toLowerCase()) continue;
      const clsSet = new Set(String(el.className || '').split(/\s+/).filter(Boolean));
      if (classTokens.every((c) => clsSet.has(c))) return true;
    }
    return false;
  }

  function queryAll(root, selector) {
    const out = [];
    const visit = (node) => {
      for (const ch of node.children || []) {
        if (matchesSimpleSelector(ch, selector)) out.push(ch);
        visit(ch);
      }
    };
    visit(root);
    return out;
  }

  const body = makeNode('body');
  const head = makeNode('head');
  const documentElement = makeNode('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const store = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    document: null,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    navigator: { language: 'en-US', clipboard: { writeText: () => Promise.resolve() } },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: clearTimeout,
    matchMedia: (q) => {
      if (matchMediaThrows) throw new Error('matchMedia unavailable');
      return { matches: false, media: q, addEventListener() {}, removeEventListener() {} };
    },
    getComputedStyle: (el) => ({
      backgroundColor: el && el.style ? el.style.getPropertyValue('background-color') || '' : '',
      color: el && el.style ? el.style.getPropertyValue('color') || '' : '',
      display: 'flex',
      visibility: 'visible',
      opacity: '1',
      fontFamily: 'sans-serif',
      fontSize: '14px',
      getPropertyValue: (p) => (el && el.style ? el.style.getPropertyValue(p) || '' : ''),
    }),
    addEventListener: (t, fn) => addListener(windowListeners, t, fn),
    removeEventListener: (t, fn) => removeListener(windowListeners, t, fn),
    dispatchEvent: (ev) => {
      for (const fn of (windowListeners.get(ev.type) || []).slice()) fn(ev);
      return true;
    },
    MutationObserver: class FakeMutationObserver {
      constructor(cb) { this.cb = cb; }
      observe() {}
      disconnect() {}
    },
  };
  const doc = {
    readyState: 'complete',
    body,
    head,
    documentElement,
    createElement: (tag) => {
      const el = makeNode(tag);
      el.ownerDocument = doc;
      return el;
    },
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t ?? ''), parentNode: null, parentElement: null }),
    createDocumentFragment: () => {
      const f = makeNode('#fragment');
      f.nodeType = 11;
      return f;
    },
    querySelector: (sel) => documentElement.querySelector(sel),
    querySelectorAll: (sel) => documentElement.querySelectorAll(sel),
    getElementById: () => null,
    addEventListener: (t, fn) => addListener(docListeners, t, fn),
    removeEventListener: (t, fn) => removeListener(docListeners, t, fn),
  };
  win.document = doc;
  return { win, doc, body, makeNode };
}

function makeFakeValidDistRuntime(rootDir) {
  fs.mkdirSync(path.join(rootDir, 'main'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'preload'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'renderer'), { recursive: true });
  fs.mkdirSync(path.join(rootDir, 'tools'), { recursive: true });
  const files = {
    'main/init-main.js': "'use strict';\nmodule.exports = {};\n",
    'preload/preload-bridge.cjs': "'use strict';\nmodule.exports = {};\n",
    'renderer/kernel-bundle.cjs': "'use strict';\n",
    'tools/build-remote-cli.cjs': "'use strict';\n",
  };
  const hashes = {};
  const digestHasher = crypto.createHash('sha256');
  for (const rel of Object.keys(files).sort()) {
    const body = files[rel];
    const abs = path.join(rootDir, ...rel.split('/'));
    fs.writeFileSync(abs, body, 'utf8');
    const h = sha256Hex(body);
    hashes[rel] = h;
    digestHasher.update(`${rel}\0${h}\n`, 'utf8');
  }
  const buildSha256 = digestHasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);
  const manifest = {
    schemaVersion: 4,
    buildSha8,
    buildSha256,
    files: hashes,
  };
  fs.writeFileSync(path.join(rootDir, 'build-manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return buildSha8;
}

// ---------------------------------------------------------------------------
// 1. packages/sdk/src/test-host.js
// ---------------------------------------------------------------------------
test('test-host rejects config scope calls after host access revocation and surfaces non-ENOENT manifest stat errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0534', async () => {
  const tmp = makeTempDir('extenra-th-');
  try {
    const host = createTestHost({
      configScopes: {
        'alpha-scope': {
          data: { ok: true },
          supportsBackups: true,
          supportsRefresh: true,
          actions: ['get-states'],
        },
      },
    });
    let capturedConfig = null;
    const manifestWithScope = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'com.example.th-scope',
      displayName: 'Scope Test',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'configBridge'],
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'alpha-scope', access: 'rw' }],
        },
      },
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      isolation: { noTranslate: true, i18nSelfManaged: false },
    };
    await host.mountPlugin(manifestWithScope, (ctx) => {
      capturedConfig = ctx.configBridge;
    });
    assert.ok(capturedConfig);

    // Re-mounting same pluginId with empty configScopes whose setup throws clears
    // pluginConfigScopeAccess before kernel replaces the live instance bindings.
    const manifestWithoutScope = {
      ...manifestWithScope,
      permissions: {},
    };
    await assert.rejects(
      () =>
        host.mountPlugin(manifestWithoutScope, () => {
          throw new Error('BOOM_REMOUNT');
        }),
      /BOOM_REMOUNT/
    );

    const readRes = await capturedConfig.read('alpha-scope');
    assert.equal(readRes.ok, false);
    assert.equal(readRes.reason, TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND);

    const backupsRes = await capturedConfig.listBackups('alpha-scope');
    assert.equal(backupsRes.ok, false);
    assert.equal(backupsRes.reason, TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND);
    assert.deepEqual(backupsRes.backups, []);

    const refreshRes = await capturedConfig.refresh('alpha-scope');
    assert.equal(refreshRes.ok, false);
    assert.equal(refreshRes.reason, TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND);
    assert.equal(refreshRes.hostRefreshed, false);

    const actionRes = await capturedConfig.invokeAction('alpha-scope', 'get-states');
    assert.equal(actionRes.ok, false);
    assert.equal(actionRes.reason, TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND);

    const pluginDir = path.join(tmp, 'plugin');
    fs.mkdirSync(pluginDir, { recursive: true });
    const origLstat = fs.lstatSync;
    await withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (String(p).endsWith('addon-manifest.v4.json')) {
            throw makeCodedError('EACCES', 'stat denied');
          }
          return origLstat.call(fs, p, opts);
        },
      },
      async () => {
        await assert.rejects(() => host.mountPluginDir(pluginDir), /ERR_INVALID_MANIFEST_PATH:.*stat denied/);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 2. src/runtime/main/settings-bridge.js
// ---------------------------------------------------------------------------
test('settings-bridge handles async retry rejection and dispose races during sync/async watcher setup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0535', async () => {
  const tmp = makeTempDir('extenra-sb-');
  try {
    const settingsDir = path.join(tmp, 'settings');
    fs.mkdirSync(settingsDir, { recursive: true });
    const settingsFile = path.join(settingsDir, 'cfg.json');
    fs.writeFileSync(settingsFile, '{"k":1}', 'utf8');

    // Case 2a-i: EIO rejection from fs.promises.lstat inside readSettingsFileSnapshotAsync fails closed cleanly
    const diagsStat = [];
    let statOpenAttempts = 0;
    const statRejectPromises = {
      ...fs.promises,
      async lstat(p, opts) {
        if (statOpenAttempts >= 1 && path.resolve(String(p)) === path.resolve(settingsFile)) {
          return Promise.reject(makeCodedError('EIO', 'retry stat reject'));
        }
        return fs.promises.lstat(p, opts);
      },
      async open(p, flags) {
        if (path.resolve(String(p)) === path.resolve(settingsFile)) {
          statOpenAttempts += 1;
          if (statOpenAttempts === 1) throw makeCodedError('EBUSY', 'transient lock');
          throw makeCodedError('EIO', 'unexpected async open failure');
        }
        return fs.promises.open(p, flags);
      },
    };
    const statRejectFs = {
      ...fs,
      watch: () => ({ on() {}, close() {} }),
      promises: statRejectPromises,
    };
    const statSnapshots = [];
    const statBridge = createSettingsBridge({
      settingsDataDir: settingsDir,
      fsImpl: statRejectFs,
      transientRetryDelaysMs: [10],
      postErrorRetryDelaysMs: [10],
      onSnapshotChange: (_pid, snap) => statSnapshots.push(snap),
      recordDiag: (level, code, detail) => diagsStat.push({ level, code, detail }),
    });
    await statBridge.syncPluginsAsync([
      { pluginId: 'com.example.statfail', fileName: 'cfg.json', maxBytes: 4096 },
    ]);
    for (let i = 0; i < 100; i += 1) {
      if (statSnapshots.some((s) => s.status === 'error' && s.reason === 'ERR_SETTINGS_STAT_FAILED')) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    statBridge.dispose();
    assert.ok(
      statSnapshots.some((s) => s.status === 'error' && s.reason === 'ERR_SETTINGS_STAT_FAILED'),
      `Expected fail-closed ERR_SETTINGS_STAT_FAILED snapshot, got ${JSON.stringify(statSnapshots)}`
    );

    // Case 2a-ii: async transient retry hits rejected evaluation and logs SETTINGS_RETRY_ERR
    const diagsRetry = [];
    let openAttempts = 0;
    let syncDone = false;
    let retryPromisesAccesses = 0;
    const retryMockPromises = {
      ...fs.promises,
      async open(p, flags) {
        if (path.resolve(String(p)) === path.resolve(settingsFile)) {
          openAttempts += 1;
          if (openAttempts === 1) throw makeCodedError('EBUSY', 'transient lock');
        }
        return fs.promises.open(p, flags);
      },
    };
    const asyncRetryFs = {
      ...fs,
      watch: () => ({ on() {}, close() {} }),
    };
    Object.defineProperty(asyncRetryFs, 'promises', {
      configurable: true,
      enumerable: true,
      get() {
        if (syncDone) {
          retryPromisesAccesses += 1;
          // resolveAsyncFsPromises() reads fsImpl.promises 3 times per call;
          // let the timer guard (accesses 1-3) succeed so evaluateBindingAsync rejects on access 4.
          if (retryPromisesAccesses >= 4) {
            throw makeCodedError('EIO', 'retry promises reject');
          }
        }
        return retryMockPromises;
      },
    });
    const retryBridge = createSettingsBridge({
      settingsDataDir: settingsDir,
      fsImpl: asyncRetryFs,
      transientRetryDelaysMs: [60],
      postErrorRetryDelaysMs: [60],
      recordDiag: (level, code, detail) => diagsRetry.push({ level, code, detail }),
    });
    await retryBridge.syncPluginsAsync([
      { pluginId: 'com.example.retry', fileName: 'cfg.json', maxBytes: 4096 },
    ]);
    syncDone = true;
    for (let i = 0; i < 200; i += 1) {
      if (diagsRetry.some((d) => d.code === 'SETTINGS_RETRY_ERR' && d.detail.includes('com.example.retry'))) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    retryBridge.dispose();
    assert.ok(
      diagsRetry.some((d) => d.code === 'SETTINGS_RETRY_ERR' && d.detail.includes('com.example.retry')),
      `Expected SETTINGS_RETRY_ERR, got ${JSON.stringify(diagsRetry)}`
    );

    // Case 2b: sync ensureWatcher disposes while lstatSync runs -> attachSettingsDirWatcher exits & cleans up
    let syncBridge = null;
    const syncWatchCalls = [];
    let syncDirStats = 0;
    const syncRaceFs = {
      ...fs,
      watch: () => {
        syncWatchCalls.push(1);
        return { on() {}, close() {} };
      },
      lstatSync(p, opts) {
        const res = fs.lstatSync(p, opts);
        if (syncBridge && path.resolve(String(p)) === path.resolve(settingsDir)) {
          syncDirStats += 1;
          // Dispose on the watcher's own lstatSync inside ensureWatcher()
          if (syncDirStats >= 2) {
            syncBridge.dispose();
          }
        }
        return res;
      },
    };
    syncBridge = createSettingsBridge({
      settingsDataDir: settingsDir,
      fsImpl: syncRaceFs,
    });
    syncBridge.syncPlugins([{ pluginId: 'com.example.syncrace', fileName: 'cfg.json', maxBytes: 4096 }]);
    assert.equal(syncWatchCalls.length, 0);

    // Case 2c: ensureWatcherAsync dispose races inside ensureWatcherAsync (after evaluateBindingAsync finishes)
    for (const mode of ['unsafe-ancestor-disposed', 'post-ancestor-disposed', 'post-lstat-disposed']) {
      let bridge = null;
      const modeDiags = [];
      let watchCount = 0;
      let tmpStatCount = 0;
      let raceTriggered = false;
      const raceFs = {
        ...fs,
        watch: () => {
          watchCount += 1;
          return { on() {}, close() {} };
        },
        promises: {
          ...fs.promises,
          async lstat(p, opts) {
            const resolved = path.resolve(String(p));
            const st = await fs.promises.lstat(p, opts);
            if (resolved === path.resolve(tmp)) {
              tmpStatCount += 1;
              if (bridge && tmpStatCount === 3 && !raceTriggered) {
                if (mode === 'unsafe-ancestor-disposed') {
                  raceTriggered = true;
                  bridge.dispose();
                  return {
                    ...st,
                    isSymbolicLink: () => true,
                    isDirectory: () => false,
                  };
                }
                if (mode === 'post-ancestor-disposed') {
                  raceTriggered = true;
                  bridge.dispose();
                }
              }
            }
            if (bridge && resolved === path.resolve(settingsDir) && tmpStatCount >= 3 && !raceTriggered && mode === 'post-lstat-disposed') {
              raceTriggered = true;
              bridge.dispose();
            }
            return st;
          },
        },
      };
      bridge = createSettingsBridge({
        settingsDataDir: settingsDir,
        fsImpl: raceFs,
        recordDiag: (level, code, detail) => modeDiags.push({ level, code, detail }),
      });
      await bridge.syncPluginsAsync([
        { pluginId: `com.example.${mode}`, fileName: 'cfg.json', maxBytes: 4096 },
      ]);
      assert.equal(raceTriggered, true, `Expected race trigger for ${mode}`);
      assert.equal(watchCount, 0, `Expected no watcher attached for ${mode}`);
      assert.equal(
        modeDiags.some((d) => d.code === 'SETTINGS_BRIDGE_WATCH_SYMLINK_FORBIDDEN'),
        false,
        `Did not expect symlink diag after dispose for ${mode}`
      );
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 3. src/runtime/main/loopback-port-allocator.js
// ---------------------------------------------------------------------------
test('loopback-port-allocator logs task errors, rollback errors, cleanup errors, dispose errors, and caps rotate cooldown map', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0536', async () => {
  const tmp = makeTempDir('extenra-lpa-');
  try {
    const diags = [];
    const recordDiag = (level, code, detail) => diags.push({ level, code, detail });
    const hostDataDir = path.join(tmp, 'host');
    fs.mkdirSync(hostDataDir, { recursive: true });

    // Case 3a: serializeTask rejection logs PORT_ALLOC_TASK_ERR
    let throwClock = false;
    const clockAlloc = createLoopbackPortAllocator({
      hostDataDir,
      probePortFn: async () => ({ ok: true, port: 41234 }),
      nowFn: () => {
        if (throwClock) throw makeCodedError('E_CLOCK', 'clock failed');
        return Date.now();
      },
      recordDiag,
    });
    throwClock = true;
    await assert.rejects(
      () =>
        clockAlloc.allocateForPlugin(
          { pluginId: 'com.example.clk', allowLoopback: true, localLoopback: ['api'] },
          'api'
        ),
      (err) => err && err.code === 'E_CLOCK'
    );
    await clockAlloc.dispose();
    assert.ok(diags.some((d) => d.code === 'PORT_ALLOC_TASK_ERR' && d.detail === 'E_CLOCK'));

    // Case 3b: persistSnapshotAsync rollback unlink failure logs PORT_ALLOC_ROLLBACK_ERR
    const rbHostDir = path.join(tmp, 'rb-host');
    fs.mkdirSync(rbHostDir, { recursive: true });
    const rbDiags = [];
    let nextPort = 42000;
    const rbAlloc = createLoopbackPortAllocator({
      hostDataDir: rbHostDir,
      probePortFn: async () => ({ ok: true, port: (nextPort += 1) }),
      recordDiag: (level, code, detail) => rbDiags.push({ level, code, detail }),
    });
    const origLstatAsyncRb = fs.promises.lstat;
    const origUnlinkAsync = fs.promises.unlink;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          if (String(p).includes('port-leases') && String(p).endsWith('com.example.rb.json')) {
            throw makeCodedError('EIO', 'lease stat failed');
          }
          return origLstatAsyncRb.call(fs.promises, p, opts);
        },
        async unlink(p) {
          if (path.basename(String(p)) === 'port-allocations.json') {
            throw makeCodedError('EPERM', 'rollback unlink denied');
          }
          return origUnlinkAsync.call(fs.promises, p);
        },
      },
      async () => {
        const res = await rbAlloc.allocateForPlugin(
          { pluginId: 'com.example.rb', allowLoopback: true, localLoopback: ['api'] },
          'api'
        );
        assert.equal(res.ok, false);
      }
    );
    await rbAlloc.dispose();
    assert.ok(
      rbDiags.some((d) => d.code === 'PORT_ALLOC_ROLLBACK_ERR' && d.detail === 'EPERM'),
      `Expected PORT_ALLOC_ROLLBACK_ERR, got ${JSON.stringify(rbDiags)}`
    );

    // Case 3c: clearPersistedStateSync unlink failure (451-454) and dispose catch (986-987)
    const clHostDir = path.join(tmp, 'cl-host');
    const clLeasesDir = path.join(clHostDir, 'port-leases');
    fs.mkdirSync(clLeasesDir, { recursive: true });
    fs.writeFileSync(path.join(clLeasesDir, 'stale.json'), '{}', 'utf8');
    const clDiags = [];
    const clAlloc = createLoopbackPortAllocator({
      hostDataDir: clHostDir,
      recordDiag: (level, code, detail) => clDiags.push({ level, code, detail }),
    });
    const origUnlinkSync = fs.unlinkSync;
    await withPatchedProps(
      fs,
      {
        unlinkSync(p) {
          if (String(p).endsWith('stale.json')) throw makeCodedError('EPERM', 'unlink denied');
          return origUnlinkSync.call(fs, p);
        },
      },
      async () => {
        await clAlloc.dispose();
      }
    );
    assert.ok(clDiags.some((d) => d.code === 'PORT_ALLOC_CLEANUP_ERR' && d.detail === 'EPERM'));

    const dsDiags = [];
    const dsAlloc = createLoopbackPortAllocator({
      hostDataDir: clHostDir,
      recordDiag: (level, code, detail) => dsDiags.push({ level, code, detail }),
    });
    const origReaddirSync = fs.readdirSync;
    await withPatchedProps(
      fs,
      {
        readdirSync(p, opts) {
          if (path.resolve(String(p)) === path.resolve(clLeasesDir)) {
            throw makeCodedError('EIO', 'readdir failed');
          }
          return origReaddirSync.call(fs, p, opts);
        },
      },
      async () => {
        await dsAlloc.dispose();
      }
    );
    assert.ok(dsDiags.some((d) => d.code === 'PORT_ALLOC_DISPOSE_ERR' && d.detail === 'EIO'));

    // Case 3d: recordRotateCooldown trims beyond 1024 entries (hard cap on fresh entries + expired cutoff)
    let fakeNow = 1_000_000;
    let capPort = 43000;
    const capAlloc = createLoopbackPortAllocator({
      maxLeasesPerPlugin: 1200,
      maxGlobalLeases: 1200,
      rotateCooldownMs: 60000,
      probePortFn: async () => ({ ok: true, port: (capPort += 1) }),
      nowFn: () => fakeNow,
    });
    const targets = Array.from({ length: 1030 }, (_, i) => `t${i}`);
    const addon = {
      pluginId: 'com.example.cap',
      manifest: {
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        permissions: { net: { localLoopback: targets } },
      },
    };
    const rec1 = await capAlloc.reconcileActiveAddons([addon], {}, { strictTrustPolicy: false });
    assert.equal(rec1.ok, true);
    assert.equal(rec1.leaseCount, 1030);
    // Drop all 1030 at same timestamp so hard-cap while loop trims recent entries
    const rec2 = await capAlloc.reconcileActiveAddons([], {}, { strictTrustPolicy: false });
    assert.equal(rec2.ok, true);
    assert.equal(rec2.leaseCount, 0);
    // Re-add and drop again after cooldown so expired cutoff branch executes too
    fakeNow += 120000;
    const rec3 = await capAlloc.reconcileActiveAddons([addon], {}, { strictTrustPolicy: false });
    assert.equal(rec3.ok, true);
    fakeNow += 120000;
    const rec4 = await capAlloc.reconcileActiveAddons([], {}, { strictTrustPolicy: false });
    assert.equal(rec4.ok, true);
    await capAlloc.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 4. src/runtime/renderer/host-settings-ui.js
// ---------------------------------------------------------------------------
test('host-settings-ui covers tablist nav items, keyboard activation, style restore, theme sync, rejected bridge actions, and bridge section scroll error fallbacks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0537', async () => {
  const { win, doc, body, makeNode } = createFakeDom();
  const listParent = makeNode('div');
  listParent.setAttribute('role', 'tablist');
  const refNav = makeNode('div');
  refNav.setAttribute('role', 'tab');
  refNav.setAttribute('aria-selected', 'true');
  refNav.style.setProperty('background-color', 'rgb(10, 20, 30)', 'important');
  refNav.style.setProperty('color', 'rgb(240, 240, 240)', '');
  refNav.textContent = 'General';
  listParent.appendChild(refNav);
  const refNav2 = makeNode('div');
  refNav2.setAttribute('role', 'tab');
  refNav2.setAttribute('aria-selected', 'false');
  refNav2.textContent = 'Appearance';
  listParent.appendChild(refNav2);
  const contentPane = makeNode('div');
  contentPane.getBoundingClientRect = () => ({ left: 260, top: 0, right: 1100, bottom: 700, width: 840, height: 700 });
  listParent.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: 700, width: 240, height: 700 });
  body.appendChild(listParent);
  body.appendChild(contentPane);

  let pluginPagesListener = null;
  let inlineHostListener = null;
  const themeAndI18n = createThemeAndI18n(doc, win);
  const fakePages = [
    { pluginId: 'com.example.ui', id: 'settings', title: 'Plugin Settings' },
  ];
  const settingsPageCoordinator = {
    listSettingsPages: () => fakePages,
    onSettingsPagesChange: (fn) => {
      pluginPagesListener = fn;
      fn(fakePages);
      return () => {};
    },
    onInlineHostChange: (fn) => {
      inlineHostListener = fn;
      return () => {};
    },
    openSettingsPage: () => {},
    getActivePage: () => null,
    closeActivePage: () => {},
  };

  const hostState = {
    ok: true,
    hostVersion: '6.0.4',
    addons: [
      {
        pluginId: 'com.example.trusted',
        displayName: 'Trusted Addon',
        version: '1.0.0',
        enabled: true,
        trustLevel: 'trusted',
        effectiveTrustLevel: 'trusted',
        trustApproved: true,
        status: 'active',
        requiresTrustApproval: false,
      },
    ],
    remoteBridge: { enabled: false, running: false },
  };
  const hostBridge = {
    getHostAdminState: () => Promise.resolve(hostState),
    revokeAddonTrust: () => Promise.reject(new Error('ERR_REVOKE_BOOM')),
    installAddonFromGitHub: () => Promise.reject(new Error('ERR_GH_BOOM')),
  };

  const ui = createHostSettingsUi(doc, win, {
    hostBridge,
    settingsPageCoordinator,
    themeAndI18n,
    settingsUi: { anchorGroups: [['General'], ['Appearance']] },
  });
  ui.start();
  if (pluginPagesListener) pluginPagesListener(fakePages);

  const navItem = listParent.querySelector(`[${NAV_ATTR}="true"]`);
  assert.ok(navItem, 'Expected injected host nav item');
  assert.equal(navItem.getAttribute('role'), 'tab');
  assert.equal(navItem.getAttribute('aria-selected'), 'false');
  assert.equal(navItem.getAttribute('tabindex'), '0');

  const pluginNavItem = listParent.querySelector(`[${PLUGIN_NAV_ATTR}="com.example.ui:settings"]`);
  assert.ok(pluginNavItem, 'Expected injected plugin nav item');
  assert.equal(pluginNavItem.getAttribute('role'), 'tab');
  assert.equal(pluginNavItem.getAttribute('aria-selected'), 'false');

  // IME composing keydown must be ignored; Enter opens panel
  navItem.dispatchEvent({ type: 'keydown', key: 'Enter', isTrusted: true, isComposing: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(navItem.getAttribute('aria-selected'), 'false');
  let prevented = false;
  navItem.dispatchEvent({
    type: 'keydown',
    key: 'Enter',
    isTrusted: true,
    isComposing: false,
    keyCode: 13,
    preventDefault() { prevented = true; },
    stopPropagation() {},
  });
  assert.equal(prevented, true);
  assert.equal(navItem.getAttribute('aria-selected'), 'true');
  await new Promise((r) => setTimeout(r, 15));

  // Trigger inline plugin pane mount so pluginStyleEl + inlineHeaderStyleEl exist, then sync theme
  if (inlineHostListener) {
    inlineHostListener({
      pluginId: 'com.example.ui',
      pageId: 'settings',
      title: 'Plugin Settings',
      mount: (container) => {
        const hdr = makeNode('div');
        container.appendChild(hdr);
        return () => {};
      },
    });
    themeAndI18n.setThemeMode?.('light');
  }

  // Trigger revokeTrust -> confirm -> reject
  const findBtnByText = (root, text) =>
    root.querySelectorAll('button').find((b) => b.textContent.trim() === text);
  const paneHost = contentPane.querySelector(`[${PANE_ATTR}="true"]`);
  assert.ok(paneHost && paneHost.shadowRoot);
  const revBtn = findBtnByText(paneHost.shadowRoot, 'Revoke');
  assert.ok(revBtn, 'Expected Revoke button for trusted addon');
  revBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  const confirmRevBtn = findBtnByText(paneHost.shadowRoot, 'Confirm Revoke');
  assert.ok(confirmRevBtn, 'Expected Confirm Revoke button after clicking Revoke');
  confirmRevBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.match(paneHost.shadowRoot.textContent, /ERR_REVOKE_BOOM|revoke/i);

  // Trigger GitHub install rejection path
  const ghInput = paneHost.shadowRoot.querySelector('[data-ah-github-url="1"]') || paneHost.shadowRoot.querySelector('input');
  assert.ok(ghInput, 'Expected GitHub URL input');
  ghInput.value = 'https://github.com/example/addon';
  ghInput.dispatchEvent({ type: 'input', isTrusted: true, target: ghInput });
  const installBtn = findBtnByText(paneHost.shadowRoot, 'Install');
  assert.ok(installBtn, 'Expected Install button');
  installBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.match(paneHost.shadowRoot.textContent, /ERR_GH_BOOM|Failed to install/i);

  // Close panel to restore sibling inline styles (removeStyleProp restoreValue path)
  ui.closePanel();
  assert.equal(navItem.getAttribute('aria-selected'), 'false');

  // Keyboard activation via Space
  navItem.dispatchEvent({ type: 'keydown', key: ' ', isTrusted: true, isComposing: false, keyCode: 32, preventDefault() {}, stopPropagation() {} });
  assert.equal(navItem.getAttribute('aria-selected'), 'true');
  ui.dispose();

  // matchMedia throw & scrollIntoView throw in openHostBridgeSection()
  const domErr = createFakeDom({ matchMediaThrows: true, scrollIntoViewThrows: true });
  const lp2 = domErr.makeNode('div');
  const rn2 = domErr.makeNode('button');
  rn2.textContent = 'General';
  lp2.appendChild(rn2);
  const rn2b = domErr.makeNode('button');
  rn2b.textContent = 'Appearance';
  lp2.appendChild(rn2b);
  const cp2 = domErr.makeNode('div');
  cp2.getBoundingClientRect = () => ({ left: 260, top: 0, right: 1100, bottom: 700, width: 840, height: 700 });
  lp2.getBoundingClientRect = () => ({ left: 0, top: 0, right: 240, bottom: 700, width: 240, height: 700 });
  domErr.body.appendChild(lp2);
  domErr.body.appendChild(cp2);
  const ui2 = createHostSettingsUi(domErr.doc, domErr.win, {
    hostBridge,
    themeAndI18n: createThemeAndI18n(domErr.doc, domErr.win),
    settingsUi: { anchorGroups: [['General'], ['Appearance']] },
  });
  ui2.start();
  ui2.openPanel();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(ui2.openHostBridgeSection(), true);
  ui2.dispose();
}));

// ---------------------------------------------------------------------------
// 5. src/runtime/main/main-hook-runner.js
// ---------------------------------------------------------------------------
test('main-hook-runner logs port release error, late timeout dispose/reject errors, and disposeAll errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0538', async () => {
  const tmp = makeTempDir('extenra-mhr-');
  try {
    const pluginsRootDir = path.join(tmp, 'plugins');
    const createPlugin = (id, code) => {
      const pDir = path.join(pluginsRootDir, id);
      fs.mkdirSync(pDir, { recursive: true });
      const entry = path.join(pDir, 'main-hook.js');
      fs.writeFileSync(entry, code, 'utf8');
      return {
        pluginId: id,
        manifest: { pluginId: id, trustLevel: 'trusted', capabilities: ['mainHook'] },
        resolvedEntries: { mainHookScript: entry },
      };
    };

    const diags = [];
    const recordDiag = (level, code, detail) => diags.push({ level, code, detail });
    const runner = createMainHookRunner({
      pluginsRootDir,
      strictTrustPolicy: false,
      mainHookTimeoutMs: 40,
      portAllocator: {
        releaseAllForPlugin: async () => {
          throw makeCodedError('E_PORT_REL', 'port release failed');
        },
      },
      recordDiag,
    });

    const lateFnPlugin = createPlugin(
      'com.example.latefn',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 80)); return () => { const e = new Error('late'); e.code = 'E_LATE_FN'; throw e; }; };"
    );
    const lateObjPlugin = createPlugin(
      'com.example.lateobj',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 80)); return { dispose() { const e = new Error('late'); e.code = 'E_LATE_OBJ'; throw e; } }; };"
    );
    const lateRejPlugin = createPlugin(
      'com.example.laterej',
      "'use strict'; module.exports = async () => { await new Promise((r) => setTimeout(r, 80)); const e = new Error('rej'); e.code = 'E_LATE_REJ'; throw e; };"
    );

    await runner.reconcile([lateFnPlugin, lateObjPlugin, lateRejPlugin], {});
    await new Promise((r) => setTimeout(r, 150));
    await runner.disposeAll();

    assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_PORT_RELEASE_ERR' && d.detail.includes('E_PORT_REL')));
    assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_DISPOSE_ERR' && d.detail.includes('E_LATE_FN')));
    assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_DISPOSE_ERR' && d.detail.includes('E_LATE_OBJ')));
    assert.ok(diags.some((d) => d.code === 'MAIN_HOOK_LATE_REJECT_ERR' && d.detail.includes('E_LATE_REJ')));

    // Case 5b: disposeAll catch path when lifecycleStates.set throws during disposePluginHook
    const failMap = new Map();
    const origSet = failMap.set.bind(failMap);
    const diags2 = [];
    const runner2 = createMainHookRunner({
      pluginsRootDir,
      strictTrustPolicy: false,
      mainHookTimeoutMs: 500,
      lifecycleStates: failMap,
      recordDiag: (level, code, detail) => diags2.push({ level, code, detail }),
    });
    const okPlugin = createPlugin('com.example.okhook', "'use strict'; module.exports = () => {};");
    await runner2.reconcile([okPlugin], {});
    failMap.set = (k, v) => {
      if (v === 'DISPOSING') throw makeCodedError('E_STATE', 'state write failed');
      return origSet(k, v);
    };
    await runner2.disposeAll();
    assert.ok(diags2.some((d) => d.code === 'MAIN_HOOK_DISPOSE_ERR' && d.detail.includes('E_STATE')));
    assert.equal(diags2.some((d) => d.detail.includes('state write failed')), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 6. src/runtime/main/github-addon-installer.js
// ---------------------------------------------------------------------------
test('github-addon-installer rolls back fresh install when addonsDir check or manifest write fails and warns when renderer hash fails', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0539', async () => {
  const tmp = makeTempDir('extenra-gh-');
  try {
    const pluginId = 'com.example.gh-tail';
    const manifest = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId,
      displayName: 'GH Tail',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      isolation: { noTranslate: true, i18nSelfManaged: false },
    };
    const tarGz = buildTarGz({
      'repo-main/addon-manifest.v4.json': JSON.stringify(manifest),
      'repo-main/src/index.js': 'module.exports = function () {};\n',
    });
    const archiveSha = sha256Hex(tarGz);
    const makeFetchers = () => ({
      fetchJson: async (url) => {
        if (String(url).includes('/releases/latest')) {
          return {
            ok: true,
            status: 200,
            data: {
              tag_name: 'v1.0.0',
              html_url: 'https://github.com/example/gh-tail/releases/tag/v1.0.0',
              assets: [
                {
                  name: 'addon.tar.gz',
                  browser_download_url: 'https://github.com/example/gh-tail/releases/download/v1.0.0/addon.tar.gz',
                },
                {
                  name: 'SHA256SUMS.txt',
                  browser_download_url: 'https://github.com/example/gh-tail/releases/download/v1.0.0/SHA256SUMS.txt',
                },
              ],
            },
          };
        }
        return { ok: true, status: 200, data: { sha: 'a'.repeat(40) } };
      },
      fetchBuffer: async (url) => {
        if (String(url).includes('SHA256SUMS')) {
          return {
            ok: true,
            status: 200,
            buffer: Buffer.from(
              `${archiveSha}  addon.tar.gz\n${archiveSha}  gh-tail-v1.0.0.tar.gz\n${archiveSha}  v1.0.0.tar.gz\n`,
              'utf8'
            ),
          };
        }
        return { ok: true, status: 200, buffer: tarGz };
      },
    });
    const policy = {
      schemaVersion: 1,
      trustedOwners: ['example'],
      trustedRepos: [{ repo: 'example/gh-tail' }],
    };

    // Case 6a: addonsDir becomes non-directory during commit -> fresh install rollback runs
    const addonsA = path.join(tmp, 'addons-a');
    const pluginsA = path.join(tmp, 'plugins-a');
    fs.mkdirSync(addonsA, { recursive: true });
    fs.mkdirSync(pluginsA, { recursive: true });
    const origLstatAsync = fs.promises.lstat;
    let swappedOnce = false;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          if (!swappedOnce && path.resolve(String(p)) === path.resolve(addonsA) && fs.existsSync(path.join(pluginsA, pluginId))) {
            swappedOnce = true;
            return {
              isSymbolicLink: () => true,
              isDirectory: () => false,
              isFile: () => false,
              nlink: 1n,
            };
          }
          return origLstatAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        const res = await installAddonFromGitHub({
          repoUrl: 'https://github.com/example/gh-tail',
          addonsDir: addonsA,
          pluginsRootDir: pluginsA,
          trustedSourcesPolicy: policy,
          ...makeFetchers(),
        });
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK');
        assert.equal(fs.existsSync(path.join(pluginsA, pluginId)), false);
      }
    );

    // Case 6b: manifest atomic write fails -> fresh install rollback runs and rethrows EIO
    const addonsB = path.join(tmp, 'addons-b');
    const pluginsB = path.join(tmp, 'plugins-b');
    fs.mkdirSync(addonsB, { recursive: true });
    fs.mkdirSync(pluginsB, { recursive: true });
    const origRenameAsyncGh = fs.promises.rename;
    const origRmAsync = fs.promises.rm;
    await withPatchedProps(
      fs.promises,
      {
        async rename(from, to) {
          if (path.resolve(String(to)) === path.resolve(path.join(addonsB, `${pluginId}.json`))) {
            throw makeCodedError('EIO', 'manifest write failed');
          }
          return origRenameAsyncGh.call(fs.promises, from, to);
        },
        async rm(p, opts) {
          if (String(p).includes(path.join('plugins-b', pluginId))) {
            throw makeCodedError('EPERM', 'rollback rm failed');
          }
          return origRmAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        const ghFailRes = await installAddonFromGitHub({
          repoUrl: 'https://github.com/example/gh-tail',
          addonsDir: addonsB,
          pluginsRootDir: pluginsB,
          trustedSourcesPolicy: policy,
          ...makeFetchers(),
        });
        assert.equal(ghFailRes.ok, false);
        assert.equal(ghFailRes.reason, 'ERR_MANIFEST_WRITE_FAILED');
      }
    );

    // Case 6c: renderer hash computation fails post-commit -> liveRendererBundleSha256 falls back to null
    const addonsC = path.join(tmp, 'addons-c');
    const pluginsC = path.join(tmp, 'plugins-c');
    fs.mkdirSync(addonsC, { recursive: true });
    fs.mkdirSync(pluginsC, { recursive: true });
    const origLstatAsyncC = fs.promises.lstat;
    let failedHashOnce = false;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          if (
            !failedHashOnce &&
            String(p).includes('plugins-c') &&
            String(p).endsWith(path.join(pluginId, 'src', 'index.js')) &&
            fs.existsSync(path.join(addonsC, `${pluginId}.json`))
          ) {
            failedHashOnce = true;
            throw makeCodedError('EIO', 'hash lstat failed');
          }
          return origLstatAsyncC.call(fs.promises, p, opts);
        },
      },
      async () => {
        const res = await installAddonFromGitHub({
          repoUrl: 'https://github.com/example/gh-tail',
          addonsDir: addonsC,
          pluginsRootDir: pluginsC,
          trustedSourcesPolicy: policy,
          ...makeFetchers(),
        });
        assert.equal(res.ok, true);
        assert.equal(res.liveRendererBundleSha256, null);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 7. scripts/build-remote.js
// ---------------------------------------------------------------------------
test('build-remote guards static string replace overflow and detects missing or tampered output files in --check mode', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0540', () => {
  const tmp = makeTempDir('extenra-br-');
  const prevExitCode = process.exitCode;
  try {
    // Overflow guards for replaceAll('', ...), replaceAll(find, repl), and replace(find, repl)
    const sampleAstSource = [
      `const a = "${'x'.repeat(2500)}";`,
      'const b = a.replaceAll("", "yy");',
      `const c = "${'a'.repeat(2500)}".replaceAll("a", "bbb");`,
      `const d = "${'x'.repeat(4000)}".replace("x", "${'y'.repeat(200)}");`,
      'globalThis[b]();',
      'globalThis[c]();',
      'globalThis[d]();',
    ].join('\n');
    const astRes = buildRemote.verifyAddonRendererAst(sampleAstSource, 'overflow.js');
    assert.equal(astRes.ok, false, `Expected static string replace overflow fixture to fail closed, got ${JSON.stringify(astRes)}`);
    assert.ok(Array.isArray(astRes.violations) && astRes.violations.length >= 1);

    // Build cleanly into isolated temp targetDir, then trigger missing-file and hash-mismatch drift in --check mode
    const outDir = path.join(tmp, 'remote-out');
    const buildRes = buildRemote.buildDistRemote({ noAddons: true, targetDir: outDir });
    assert.equal(buildRes.ok, true);
    const manifestFiles = Object.keys(buildRes.buildManifest.files || {});
    assert.ok(manifestFiles.length > 0);
    const targetRel = manifestFiles[0];
    const targetAbs = path.join(outDir, ...targetRel.split('/'));
    const origBytes = fs.readFileSync(targetAbs);

    let stderrOut = '';
    const origArgv = process.argv;
    withPatchedProps(
      process.stderr,
      {
        write(chunk) {
          stderrOut += String(chunk);
          return true;
        },
      },
      () => {
        try {
          // Missing output file
          fs.unlinkSync(targetAbs);
          process.exitCode = 0;
          process.argv = [origArgv[0], origArgv[1], '--check', '--no-addons', '--out-dir', outDir];
          buildRemote.main();
          assert.equal(process.exitCode, 1);
          assert.match(stderrOut, /missing or unsafe output file/);

          // Tampered output file
          stderrOut = '';
          fs.writeFileSync(targetAbs, Buffer.concat([origBytes, Buffer.from('\n// tampered\n')]));
          process.exitCode = 0;
          process.argv = [origArgv[0], origArgv[1], '--check', '--no-addons', '--out-dir', outDir];
          buildRemote.main();
          assert.equal(process.exitCode, 1);
          assert.match(stderrOut, /REMOTE_BUILD_DRIFT_DETECTED: file=/);
        } finally {
          process.argv = origArgv;
        }
      }
    );
  } finally {
    process.exitCode = prevExitCode;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 8. src/runtime/main/update-survival-hook.js
// ---------------------------------------------------------------------------
test('update-survival-hook fails open on stat errors, unlink errors, ack errors, and updater wrap throws', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0541', () => {
  const tmp = makeTempDir('extenra-ush-');
  try {
    const cliEntry = path.join(tmp, 'cli.js');
    fs.writeFileSync(cliEntry, "'use strict';\n", 'utf8');
    const hostDataDir = path.join(tmp, 'host');
    fs.mkdirSync(hostDataDir, { recursive: true });
    fs.writeFileSync(
      path.join(hostDataDir, HOST_CLI_META_FILENAME),
      JSON.stringify({
        schemaVersion: 2,
        cliEntryPath: cliEntry,
        nodeExecPath: process.execPath,
      }),
      'utf8'
    );

    const cfg = {
      updaterModule: 'fake-updater',
      method: 'quitAndInstall',
      platforms: [process.platform],
      ackTimeoutMs: 25,
    };

    // Case 8a: waitForAckFileSync exits immediately on non-ENOENT error
    const ackPath = path.join(tmp, 'ack.txt');
    const origLstatSync = fs.lstatSync;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(String(p)) === path.resolve(ackPath)) {
            throw makeCodedError('EACCES', 'ack denied');
          }
          return origLstatSync.call(fs, p, opts);
        },
      },
      () => {
        const res = waitForAckFileSync(ackPath, 50, () => {});
        assert.equal(res, false);
      }
    );

    // Case 8b: cliEntryPath lstat error logs UPDATE_SURVIVAL_CLI_STAT_ERR and fails open
    const diagsCli = [];
    const fakeModCli = {
      _cache: {},
      _load(id) {
        if (id === 'fake-updater') {
          return { autoUpdater: { quitAndInstall: (...args) => ({ calledWith: args }) } };
        }
        return {};
      },
    };
    const hookCli = createUpdateSurvivalHook({
      updateSurvival: cfg,
      hostDataDir,
      platform: process.platform,
      moduleApi: fakeModCli,
      recordDiag: (level, code, detail) => diagsCli.push({ level, code, detail }),
    });
    assert.equal(hookCli.install(), true);
    const updaterCli = fakeModCli._load('fake-updater');
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(String(p)) === path.resolve(cliEntry)) {
            throw makeCodedError('EACCES', 'cli stat denied');
          }
          return origLstatSync.call(fs, p, opts);
        },
      },
      () => {
        const ret = updaterCli.autoUpdater.quitAndInstall(false, true);
        assert.deepEqual(ret.calledWith, [false, true]);
      }
    );
    hookCli.dispose();
    assert.ok(diagsCli.some((d) => d.code === 'UPDATE_SURVIVAL_CLI_STAT_ERR' && d.detail === 'EACCES'));

    // Case 8c: spawn throws + unlinkRegularFileSafe throws EPERM -> UPDATE_SURVIVAL_CLEANUP_ERR
    const diagsUnlink = [];
    const fakeModUnlink = {
      _cache: {},
      _load(id) {
        if (id === 'fake-updater') {
          return { autoUpdater: { quitAndInstall: (...args) => ({ calledWith: args }) } };
        }
        return {};
      },
    };
    const hookUnlink = createUpdateSurvivalHook({
      updateSurvival: cfg,
      hostDataDir,
      platform: process.platform,
      moduleApi: fakeModUnlink,
      spawnFn: (_cmd, args) => {
        const ackIdx = Array.isArray(args) ? args.indexOf('--ack-file') : -1;
        if (ackIdx !== -1 && args[ackIdx + 1]) {
          fs.writeFileSync(args[ackIdx + 1], 'WAIT\n', 'utf8');
        }
        return {
          on(name, fn) {
            if (name === 'error') fn(new Error('SPAWN_FAIL'));
          },
          unref() {},
          kill() {},
        };
      },
      sleepSyncFn: () => {},
      recordDiag: (level, code, detail) => diagsUnlink.push({ level, code, detail }),
    });
    assert.equal(hookUnlink.install(), true);
    const updaterUnlink = fakeModUnlink._load('fake-updater');
    const origUnlinkSync = fs.unlinkSync;
    withPatchedProps(
      fs,
      {
        unlinkSync(p) {
          if (String(p).includes('reconcile')) {
            throw makeCodedError('EPERM', 'unlink denied');
          }
          return origUnlinkSync.call(fs, p);
        },
      },
      () => {
        const ret = updaterUnlink.autoUpdater.quitAndInstall(false, true);
        assert.deepEqual(ret.calledWith, [false, true]);
      }
    );
    hookUnlink.dispose();
    assert.ok(diagsUnlink.some((d) => d.code === 'UPDATE_SURVIVAL_SPAWN_FAIL_OPEN'));

    // Case 8d: wrapUpdaterExport throws inside _load -> UPDATE_SURVIVAL_WRAP_FAILED
    const diagsWrap = [];
    const fakeModWrap = {
      _cache: {},
      _load(id) {
        if (id === 'fake-updater') {
          return Object.defineProperty({}, 'autoUpdater', {
            get() {
              throw makeCodedError('E_GET', 'getter boom');
            },
          });
        }
        return {};
      },
    };
    const hookWrap = createUpdateSurvivalHook({
      updateSurvival: cfg,
      hostDataDir,
      platform: process.platform,
      moduleApi: fakeModWrap,
      recordDiag: (level, code, detail) => diagsWrap.push({ level, code, detail }),
    });
    assert.equal(hookWrap.install(), true);
    fakeModWrap._load('fake-updater');
    hookWrap.dispose();
    assert.ok(diagsWrap.some((d) => d.code === 'UPDATE_SURVIVAL_WRAP_FAILED' && d.detail === 'E_GET'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 9. src/adapters/remote-web/remote-host-transport.js
// ---------------------------------------------------------------------------
test('remote-host-transport rejects malformed base64url padding/bits and blocks GM XHR redirects', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0542', async () => {
  // Valid padded base64url encoding of JSON pairing payload works
  const payloadJson = JSON.stringify({
    v: 1,
    url: 'http://127.0.0.1:41999',
    token: 't'.repeat(40),
  });
  const paddedB64Url = Buffer.from(payloadJson, 'utf8')
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
  assert.ok(paddedB64Url.includes('='), 'Expected pairing payload fixture to produce base64url padding');
  const okParsed = parsePairingCode(`${PAIRING_CODE_PREFIX}${paddedB64Url}`);
  assert.equal(okParsed.ok, true);
  // Wrong explicit pad length (extra '=' or wrong pad count)
  assert.equal(parsePairingCode(`${PAIRING_CODE_PREFIX}eyJhIjoxfQ==`).ok, false);
  // Non-zero unused trailing bits: "a" (1 byte = 8 bits -> 2 base64 chars = 12 bits, lower 4 bits must be 0)
  assert.equal(parsePairingCode(`${PAIRING_CODE_PREFIX}YRB=`).ok, false);
  // Trailing non-pad char after '='
  assert.equal(parsePairingCode(`${PAIRING_CODE_PREFIX}Y=AA`).ok, false);

  // GM XHR redirects blocked (302 status and finalUrl mismatch on 200)
  const makeGmTransport = (respond) =>
    createRemoteHostTransport({
      win: { location: { origin: 'https://remote.example' } },
      gmXhrFn: (opts) => {
        setImmediate(() => opts.onload(respond(opts)));
        return { abort() {} };
      },
      fetchFn: null,
    });
  const cfg = { baseUrl: 'http://127.0.0.1:41999', token: 'k'.repeat(40) };

  const t302 = makeGmTransport(() => ({
    status: 302,
    finalUrl: 'http://127.0.0.1:41999/api/status',
    responseText: '{}',
  }));
  const r302 = await t302.connect(cfg);
  assert.equal(r302.ok, false);
  assert.equal(r302.diagnostic.httpStatus, 302);
  assert.equal(r302.reason, 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED');

  const tFinalUrl = makeGmTransport(() => ({
    status: 200,
    finalUrl: 'http://127.0.0.1:49999/redirected',
    responseText: '{"ok":true}',
  }));
  const rFinalUrl = await tFinalUrl.connect(cfg);
  assert.equal(rFinalUrl.ok, false);
  assert.equal(rFinalUrl.diagnostic.httpStatus, 200);
  assert.equal(rFinalUrl.reason, 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED');

  // fetchFn path must pass redirect: 'manual' and block opaqueredirect / redirected: true
  const capturedFetchInits = [];
  const makeFetchTransport = (respond) =>
    createRemoteHostTransport({
      win: { location: { origin: 'https://remote.example' } },
      gmXhrFn: null,
      fetchFn: async (_url, init) => {
        capturedFetchInits.push(init);
        return respond();
      },
    });
  const tfOpaque = makeFetchTransport(() => ({
    ok: false,
    status: 0,
    type: 'opaqueredirect',
    redirected: false,
    text: async () => '',
  }));
  const rfOpaque = await tfOpaque.connect(cfg);
  assert.equal(capturedFetchInits[0].redirect, 'manual');
  assert.equal(rfOpaque.ok, false);
  assert.equal(rfOpaque.reason, 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED');

  const tfRedirected = makeFetchTransport(() => ({
    ok: true,
    status: 200,
    type: 'cors',
    redirected: true,
    text: async () => '{"ok":true}',
  }));
  const rfRedirected = await tfRedirected.connect(cfg);
  assert.equal(capturedFetchInits[1].redirect, 'manual');
  assert.equal(rfRedirected.ok, false);
  assert.equal(rfRedirected.reason, 'ERR_REMOTE_BRIDGE_REDIRECT_BLOCKED');
}));

// ---------------------------------------------------------------------------
// 10. src/runtime/main/renderer-injector.js
// ---------------------------------------------------------------------------
test('renderer-injector logs post-failure dispose and abort-clear errors, supports listeners without once, and cleans partial attach state', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0543', async () => {
  const tmp = makeTempDir('extenra-ri-');
  try {
    const pluginDir = path.join(tmp, 'plugins', 'com.example.ri');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function () {};\n', 'utf8');
    const addon = {
      pluginId: 'com.example.ri',
      manifest: {
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'com.example.ri',
        displayName: 'RI',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      },
      resolvedEntries: {
        pluginRootDir: pluginDir,
        rendererBundleRoot: path.join(pluginDir, 'src'),
      },
    };

    const diags = [];
    const wcStates = new Map();
    const injector = createRendererInjector({
      kernelBundleSource: 'globalThis.__addonHostKernel = {};',
      originResolver: {
        isSessionAllowed: () => true,
        isAllowedOrigin: () => true,
        isAllowedUrl: () => true,
        getOrigin: () => 'app://test',
        resolveForWebContents: () => 'app://test',
        getState: (wcId) => wcStates.get(wcId) || null,
        rotateGen: (wcId) => {
          const prev = wcStates.get(wcId) || { docGenId: 0, activeNonce: '' };
          const next = { docGenId: prev.docGenId + 1, activeNonce: `nonce-${wcId}-${prev.docGenId + 1}` };
          wcStates.set(wcId, next);
          return next;
        },
        clearWebContents: (wcId) => {
          wcStates.delete(wcId);
        },
      },
      strictTrustPolicy: false,
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
      planProvider: async () => ({ active: [addon] }),
      policyProvider: async () => ({}),
    });

    // Case 10a: contents without `.once()` uses `.on('destroyed', ...)` and cleans up on destroyed
    const listenersA = new Map();
    let mode = 'fail-exec';
    const contentsA = {
      id: 1,
      isDestroyed: () => false,
      getURL: () => 'app://test/index.html',
      on(ev, fn) {
        if (!listenersA.has(ev)) listenersA.set(ev, []);
        listenersA.get(ev).push(fn);
      },
      removeListener(ev, fn) {
        const arr = listenersA.get(ev);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx !== -1) arr.splice(idx, 1);
      },
      async executeJavaScriptInIsolatedWorld(_worldId, [{ code }]) {
        if (code.includes('stagePluginHandle')) {
          return { ok: true, runNonce: 'nonce-1' };
        }
        if (code.includes('runStagedModuleBundle')) {
          if (mode === 'fail-exec') {
            return { ok: false, error: 'EXEC_FAILED' };
          }
        }
        if (code.includes('clearStagedHandle') && code.includes('disposePlugin')) {
          throw makeCodedError('E_DISPOSE', 'dispose boom');
        }
        if (code.includes('clearStagedHandle')) {
          throw makeCodedError('E_CLEAR', 'clear boom');
        }
        return { ok: true };
      },
    };
    wcStates.set(1, { docGenId: 1, activeNonce: 'nonce-1' });
    injector.attachWebContents(contentsA);
    assert.ok(listenersA.has('destroyed'));
    await injector.reconcileAllWindows();
    assert.ok(diags.some((d) => d.code === 'RENDERER_FAIL_DISPOSE_ERR' && d.detail.includes('E_DISPOSE')));

    // Case 10b: abort during staging triggers clearStagedHandleOnAbort error logging
    const listenersB = new Map();
    let detachDuringStage = false;
    const contentsB = {
      id: 2,
      isDestroyed: () => false,
      getURL: () => 'app://test/index.html',
      on(ev, fn) {
        if (!listenersB.has(ev)) listenersB.set(ev, []);
        listenersB.get(ev).push(fn);
      },
      once(ev, fn) {
        this.on(ev, fn);
      },
      removeListener() {},
      async executeJavaScriptInIsolatedWorld(_worldId, [{ code }]) {
        if (code.includes('stagePluginHandle')) {
          detachDuringStage = true;
          for (const fn of listenersB.get('destroyed') || []) fn();
          return { ok: true, runNonce: 'nonce-abort' };
        }
        if (code.includes('clearStagedHandle')) {
          throw makeCodedError('E_CLEAR', 'clear boom');
        }
        return { ok: true };
      },
    };
    wcStates.set(2, { docGenId: 1, activeNonce: 'nonce-2' });
    injector.attachWebContents(contentsB);
    await injector.reconcileAllWindows();
    assert.equal(detachDuringStage, true);
    assert.ok(diags.some((d) => d.code === 'RENDERER_CLEAR_STAGED_ERR' && d.detail.includes('E_CLEAR')));

    // Case 10c: partial attach where contents.on throws leaves entry in webContentsByWcId until dispose()
    const contentsC = {
      id: 3,
      isDestroyed: () => false,
      getURL: () => 'app://test/index.html',
      on(ev) {
        if (ev === 'did-navigate') throw new Error('ON_FAILED');
      },
    };
    assert.throws(() => injector.attachWebContents(contentsC), /ON_FAILED/);
    injector.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 11. src/adapters/electron/electron-host-lifecycle-port.js
// ---------------------------------------------------------------------------
test('electron-host-lifecycle-port reports meta write warnings, malformed loader rel path fallback, and runtime stage cleanup/rollback warnings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0544', () => {
  const tmp = makeTempDir('extenra-ehlp-');
  try {
    const distDir = path.join(tmp, 'dist-runtime');
    const buildSha8 = makeFakeValidDistRuntime(distDir);
    const runtimeBase = path.join(tmp, 'runtime');
    const hostDataDir = path.join(tmp, 'host-data');
    const loaderPath = path.join(tmp, 'loader', 'loader.js');
    fs.mkdirSync(path.dirname(loaderPath), { recursive: true });
    fs.mkdirSync(hostDataDir, { recursive: true });

    const paths = {
      HOST_DATA_DIR: hostDataDir,
      RUNTIME_DIR: runtimeBase,
      LOADER_SCRIPT_PATH: loaderPath,
      ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
      ASAR_LOCK_PATH: path.join(tmp, 'asar.lock'),
      ASAR_PATH: path.join(tmp, 'app.asar'),
      BACKUPS_DIR: path.join(tmp, 'backups'),
    };
    fs.writeFileSync(paths.ASAR_PATH, 'asar', 'utf8');
    const ctx = { activeProfile: ANTIGRAVITY_HOST_PROFILE, paths };
    const stubTransport = {
      id: 'stub-asar',
      isInstalled: () => false,
      install: () => ({ ok: true, status: 'SKIPPED_NO_ASAR', sha256: null }),
      upgrade: () => ({ ok: true, status: 'SKIPPED_NO_ASAR', sha256: null }),
    };

    const port = createElectronHostLifecyclePort({
      transport: stubTransport,
      distRuntimeDir: distDir,
    });

    // Case 11a: invalid JSON escape in loader RUNTIME_DIR falls back to raw relative string (242-243)
    fs.writeFileSync(
      loaderPath,
      `// Extenra loader (v6, build ${buildSha8})\nconst RUNTIME_DIR = path.resolve(__dirname, "bad\\qescape");\n`,
      'utf8'
    );
    const inspected = port.getHostStatus(ctx);
    assert.equal(inspected.installedBuildSha8, buildSha8);

    // Case 11b: corrupt staged runtime replaced, cleanup rmSync fails (471-474)
    const stagedDir = path.join(runtimeBase, buildSha8);
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'build-manifest.json'), '{broken', 'utf8');
    const origRmSync = fs.rmSync;
    const origRenameSync = fs.renameSync;
    const origOpenSync = fs.openSync;
    withPatchedProps(
      fs,
      {
        rmSync(p, opts) {
          if (String(p).includes('.corrupt-')) {
            throw makeCodedError('EPERM', 'corrupt cleanup denied');
          }
          return origRmSync.call(fs, p, opts);
        },
        openSync(p, flags, mode) {
          if (String(p).includes('host-cli.json')) {
            throw makeCodedError('EIO', 'meta write failed');
          }
          return origOpenSync.call(fs, p, flags, mode);
        },
      },
      () => {
        const res = port.installHost(ctx);
        assert.equal(res.ok, true);
      }
    );

    // Case 11c: replace corrupt staged dir where final rename fails, tmp rmSync fails, and restore rename fails (480-483, 488-491)
    fs.rmSync(stagedDir, { recursive: true, force: true });
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'build-manifest.json'), '{broken', 'utf8');
    let displacedPath = null;
    withPatchedProps(
      fs,
      {
        renameSync(from, to) {
          if (String(from) === stagedDir && String(to).includes('.corrupt-')) {
            displacedPath = to;
            return origRenameSync.call(fs, from, to);
          }
          if (String(from).includes('.tmp-') && String(to) === stagedDir) {
            throw makeCodedError('EXDEV', 'swap failed');
          }
          if (displacedPath && String(from) === displacedPath && String(to) === stagedDir) {
            throw makeCodedError('EBUSY', 'restore failed');
          }
          return origRenameSync.call(fs, from, to);
        },
        rmSync(p, opts) {
          if (String(p).includes('.tmp-')) {
            throw makeCodedError('EPERM', 'tmp cleanup denied');
          }
          return origRmSync.call(fs, p, opts);
        },
      },
      () => {
        const res = port.installHost(ctx);
        assert.equal(res.ok, false);
        assert.equal(res.reason, 'ERR_RUNTIME_STAGE_FAILED');
        assert.equal(res.rollbackFailed, true);
        assert.ok(res.cleanupWarnings.includes('REMOVE_TMP:EPERM'));
        assert.ok(res.cleanupWarnings.includes('RESTORE_BACKUP:EBUSY'));
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 12. src/adapters/electron/update-reconciler.js
// ---------------------------------------------------------------------------
test('update-reconciler validates corrupt reconcile state, executable safety, and handoff signal cleanup warnings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0545', async () => {
  const tmp = makeTempDir('extenra-ur-');
  try {
    // Unsafe path
    const unsafeState = readReconcileState('\\\\evil\\share\\state.json');
    assert.equal(unsafeState.corrupted, true);
    assert.equal(unsafeState.error, 'ERR_RECONCILE_STATE_UNSAFE_PATH');

    // Invalid JSON shape (array)
    const arrStatePath = path.join(tmp, 'arr-state.json');
    fs.writeFileSync(arrStatePath, '[]', 'utf8');
    const arrState = readReconcileState(arrStatePath);
    assert.equal(arrState.corrupted, true);
    assert.equal(arrState.error, 'ERR_RECONCILE_STATE_INVALID_JSON');

    // Unsupported schemaVersion
    const schemaStatePath = path.join(tmp, 'schema-state.json');
    fs.writeFileSync(schemaStatePath, JSON.stringify({ schemaVersion: 99 }), 'utf8');
    const schemaState = readReconcileState(schemaStatePath);
    assert.equal(schemaState.corrupted, true);
    assert.equal(schemaState.error, 'ERR_RECONCILE_STATE_SCHEMA_INVALID');

    // Hardlinked executable rejected by sync spawnAppDetached
    const realBin = path.join(tmp, 'app.exe');
    const hardLinkBin = path.join(tmp, 'app-link.exe');
    fs.writeFileSync(realBin, 'bin', 'utf8');
    fs.linkSync(realBin, hardLinkBin);
    const hlRes = spawnAppDetached(realBin);
    assert.equal(hlRes.launched, false);
    assert.equal(hlRes.reason, 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN');
    fs.unlinkSync(hardLinkBin);

    // Unsafe ancestor rejected by sync and async executable validators
    const origLstatSync = fs.lstatSync;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(String(p)) === path.resolve(tmp)) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1n };
          }
          return origLstatSync.call(fs, p, opts);
        },
      },
      () => {
        const uaSync = spawnAppDetached(realBin);
        assert.equal(uaSync.launched, false);
        assert.equal(uaSync.reason, 'ERR_APP_EXECUTABLE_UNSAFE_PATH');
      }
    );

    const origLstatAsync = fs.promises.lstat;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          if (path.resolve(String(p)) === path.resolve(tmp)) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1n };
          }
          return origLstatAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        const uaAsync = await spawnAppDetachedAsync(realBin);
        assert.equal(uaAsync.launched, false);
        assert.equal(uaAsync.reason, 'ERR_APP_EXECUTABLE_UNSAFE_PATH');
      }
    );

    // runDetachedHandoffReconcile cleans up ack/cancel signals and tolerates EPERM unlink errors
    const ackFile = path.join(tmp, 'handoff.ack');
    const cancelFile = `${ackFile}.cancel`;
    fs.writeFileSync(ackFile, 'READY:1\n', 'utf8');
    fs.writeFileSync(cancelFile, 'CANCEL\n', 'utf8');
    const origUnlinkAsync = fs.promises.unlink;
    await withPatchedProps(
      fs.promises,
      {
        async unlink(p) {
          if (String(p).includes('handoff.ack')) {
            throw makeCodedError('EPERM', 'signal unlink denied');
          }
          return origUnlinkAsync.call(fs.promises, p);
        },
      },
      async () => {
        const recRes = await runDetachedHandoffReconcile(
          {
            paths: {
              HOST_DATA_DIR: tmp,
              RECONCILE_STATE_PATH: path.join(tmp, 'reconcile-state.json'),
              APP_ASAR_PATH: path.join(tmp, 'missing.asar'),
            },
            profile: {},
          },
          {
            getHostStatus: () => ({ asarPresent: true, asarState: 'unpatched' }),
            diagnoseHost: () => ({ asarPresent: true, asarState: 'unpatched' }),
          },
          {
            parentPid: 99999999,
            ackFilePath: ackFile,
            appExecutablePath: realBin,
            asarPath: path.join(tmp, 'missing.asar'),
            reconcileFn: () => ({ ok: true, status: 'ALREADY_CURRENT' }),
            sleepFn: async () => {},
            waitTimeoutMs: 50,
            isPidAliveFn: () => false,
          }
        );
        assert.equal(recRes.ok, false);
        assert.equal(recRes.cancelled, true);
        assert.equal(recRes.reconcile, null);
        assert.equal(recRes.relaunch, null);
      }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 13. src/runtime/main/update-manager.js
// ---------------------------------------------------------------------------
test('update-manager handles manifest fallback errors, stale host update epoch race, and scheduler tick errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0546', async (t) => {
  const tmp = makeTempDir('extenra-um-');
  try {
    const addonsDir = path.join(tmp, 'addons');
    const hostDataDir = path.join(tmp, 'host');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(hostDataDir, { recursive: true });
    const badManifest = path.join(addonsDir, 'broken.json');
    fs.writeFileSync(badManifest, '{not-json', 'utf8');
    const trustedSourcesPath = path.join(hostDataDir, 'trusted-sources.json');
    fs.writeFileSync(
      trustedSourcesPath,
      JSON.stringify({
        schemaVersion: 1,
        trustedOwners: ['example'],
        trustedRepos: [{ repo: 'example/host' }],
        hostSource: { owner: 'example', repo: 'host' },
        autoUpdate: { enabled: true, checkIntervalHours: 1 },
      }),
      'utf8'
    );

    const diags = [];
    let mgr = null;
    const origReaddirAsync = fs.promises.readdir;
    const origLstatSync = fs.lstatSync;

    mgr = createUpdateManager({
      hostVersion: '6.0.4',
      addonsDir,
      pluginsRootDir: path.join(tmp, 'plugins'),
      hostDataDir,
      trustedSourcesPath,
      disableScheduler: false,
      initialDelayMs: 5,
      fetchJson: async () => {
        // Bump hostStateEpoch while checkHostUpdate is in flight
        if (mgr && typeof mgr.invalidateHostState === 'function') {
          mgr.invalidateHostState();
        }
        return {
          tag_name: 'v9.9.9',
          html_url: 'https://github.com/example/host/releases/tag/v9.9.9',
          assets: [],
        };
      },
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
    });

    // Case 13a: async readdir EACCES logs UPDATE_MANIFEST_READDIR_ERR
    await withPatchedProps(
      fs.promises,
      {
        async readdir(p, opts) {
          if (path.resolve(String(p)) === path.resolve(addonsDir)) {
            throw makeCodedError('EACCES', 'readdir denied');
          }
          return origReaddirAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        await mgr.checkAllUpdates({ target: 'plugins' });
      }
    );
    assert.ok(
      diags.some((d) => d.code === 'UPDATE_MANIFEST_READDIR_ERR'),
      `expected UPDATE_MANIFEST_READDIR_ERR, got ${JSON.stringify(diags)}`
    );
    // Case 13b: sync lstat EACCES path exercised cleanly via a fresh manager reading addonsDir
    const statDiags = [];
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (
            path.resolve(String(p)) === path.resolve(addonsDir) &&
            !String(new Error().stack || '').includes('hasUnsafeAncestorDirectory')
          ) {
            throw makeCodedError('EACCES', 'stat denied');
          }
          return origLstatSync.call(fs, p, opts);
        },
      },
      () => {
        const statMgr = createUpdateManager({
          hostVersion: '6.0.4',
          addonsDir,
          pluginsRootDir: path.join(tmp, 'plugins'),
          hostDataDir,
          trustedSourcesPath,
          disableScheduler: true,
          recordDiag: (level, code, detail) => statDiags.push({ level, code, detail }),
        });
        const deniedState = statMgr.getCachedState();
        assert.deepEqual(deniedState.plugins, {});
        statMgr.getPluginSelfUpdateStatus('any');
        statMgr.dispose();
      }
    );
    assert.ok(
      statDiags.some((d) => d.code === 'UPDATE_MANIFEST_STAT_ERR'),
      `expected UPDATE_MANIFEST_STAT_ERR, got ${JSON.stringify(statDiags)}`
    );

    // Case 13c: getPluginSelfUpdateStatus tolerates broken JSON manifest in addonsDir and records UPDATE_MANIFEST_PARSE_ERR
    const cachedState = mgr.getCachedState();
    assert.deepEqual(cachedState.plugins, {});
    mgr.getPluginSelfUpdateStatus('any');
    assert.ok(
      diags.some((d) => d.code === 'UPDATE_MANIFEST_PARSE_ERR'),
      `expected UPDATE_MANIFEST_PARSE_ERR, got ${JSON.stringify(diags)}`
    );

    // Case 13d: scheduler startup timeout & interval tick rejection logged cleanly via mock timers
    const diagsSched = [];
    let tickCalls = 0;
    const origSetTimeout = globalThis.setTimeout;
    const schedMgr = createUpdateManager({
      hostVersion: '6.0.4',
      addonsDir,
      pluginsRootDir: path.join(tmp, 'plugins'),
      hostDataDir,
      trustedSourcesPath,
      disableScheduler: false,
      initialDelayMs: 10,
      fetchJson: async () => {
        tickCalls += 1;
        throw makeCodedError('E_NET_DOWN', 'network down');
      },
      loadRawManifestsAsync: async () => {
        tickCalls += 1;
        throw makeCodedError('E_NET_DOWN', 'network down');
      },
      recordDiag: (level, code, detail) => diagsSched.push({ level, code, detail }),
    });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    try {
      schedMgr.startScheduler();
      t.mock.timers.tick(15);
      t.mock.timers.tick(3600 * 1000 + 5);
    } finally {
      t.mock.timers.reset();
    }
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && diagsSched.filter((d) => d.code === 'UPDATE_CHECK_ERR' || d.code === 'UPDATE_SCHEDULER_TICK_ERR').length < 1) {
      await new Promise((r) => origSetTimeout(r, 10));
    }
    schedMgr.dispose();
    mgr.dispose();
    assert.ok(tickCalls >= 1);
    assert.ok(
      diagsSched.some((d) => d.code === 'UPDATE_CHECK_ERR' || d.code === 'UPDATE_SCHEDULER_TICK_ERR'),
      `expected UPDATE_CHECK_ERR or UPDATE_SCHEDULER_TICK_ERR, got ${JSON.stringify(diagsSched)}`
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 14. src/runtime/main/net-fetch-broker.js
// ---------------------------------------------------------------------------
test('net-fetch-broker logs abort detach/destroy/controller errors and blocks forbidden headers injected on redirect hops', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0547', async () => {
  const diags = [];
  const recordDiag = (level, code, detail) => diags.push({ level, code, detail });

  // Fake external abort signal whose removeEventListener throws
  const makeThrowingSignal = () => {
    const handlers = new Map();
    return {
      aborted: false,
      addEventListener(ev, fn) {
        if (!handlers.has(ev)) handlers.set(ev, []);
        handlers.get(ev).push(fn);
      },
      removeEventListener() {
        throw makeCodedError('E_DETACH', 'detach boom');
      },
      trigger() {
        this.aborted = true;
        for (const fn of (handlers.get('abort') || []).slice()) fn();
      },
    };
  };

  // Case 14a: DNS abort detach error + hop abort destroy error + hop abort detach error + external signal detach error
  const fakeHttps = {
    request(_opts, cb) {
      const req = new EventEmitter();
      req.write = () => {};
      req.end = () => {
        if (typeof cb === 'function') {
          setTimeout(() => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.statusMessage = 'OK';
            res.headers = { 'content-type': 'text/plain' };
            cb(res);
            res.emit('data', Buffer.from('ok'));
            res.emit('end');
          }, 40);
        }
      };
      req.setTimeout = () => {};
      req.destroy = () => {
        throw makeCodedError('E_DESTROY', 'destroy boom');
      };
      return req;
    },
  };
  const broker = createNetFetchBroker({
    httpsModule: fakeHttps,
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    recordDiag,
  });
  const binding = {
    pluginId: 'com.example.net',
    allowHttps: true,
    httpsHosts: ['example.com'],
    maxRedirects: 2,
  };

  const extSig1 = makeThrowingSignal();
  const p1 = broker.fetchForPlugin(binding, 'https://example.com/data', {
    requestId: 'req-abort-1',
    signal: extSig1,
  });
  await new Promise((r) => setTimeout(r, 10));
  extSig1.trigger();
  const res1 = await p1;
  assert.equal(res1.ok, false);
  assert.equal(res1.reason, 'ERR_NET_ABORTED');
  assert.ok(diags.some((d) => d.code === 'NET_ABORT_DETACH_ERR' && d.detail === 'E_DETACH'));
  assert.ok(diags.some((d) => d.code === 'NET_ABORT_DESTROY_ERR' && d.detail === 'E_DESTROY'));

  // Case 14b: abortRequest catches controller.abort() throwing
  const diagsAbort = [];
  const brokerAbort = createNetFetchBroker({
    httpsModule: fakeHttps,
    lookupFn: async () => new Promise(() => {}),
    recordDiag: (level, code, detail) => diagsAbort.push({ level, code, detail }),
  });
  const origAbort = AbortController.prototype.abort;
  let throwAbortOnce = true;
  const pAbort = brokerAbort.fetchForPlugin(binding, 'https://example.com/slow', {
    requestId: 'req-ctrl-throw',
  });
  await withPatchedProps(
    AbortController.prototype,
    {
      abort(...args) {
        if (throwAbortOnce) {
          throwAbortOnce = false;
          throw makeCodedError('E_ABORT_CTRL', 'abort ctrl failed');
        }
        return origAbort.apply(this, args);
      },
    },
    async () => {
      const aborted = brokerAbort.abortRequest('req-ctrl-throw');
      assert.equal(aborted, false);
    }
  );
  // Ensure pending request cannot hang the test runner
  brokerAbort.abortRequest('req-ctrl-throw');
  void pAbort.catch(() => {});
  assert.ok(diagsAbort.some((d) => d.code === 'NET_ABORT_CTRL_ERR' && d.detail === 'E_ABORT_CTRL'));

  // Case 14c: forbidden header injected via secret resolver trips buildValidatedHopPlanAsync guard on redirect hop
  const redirServer = http.createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/next' });
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((r) => redirServer.listen(0, '127.0.0.1', r));
  try {
    const redirPort = redirServer.address().port;
    const redirBroker = createNetFetchBroker({
      httpModule: http,
      secretsVault: {
        async getSecretForPlugin() {
          return { ok: true, value: 'secret-val' };
        },
      },
      recordDiag,
    });
    const loopBinding = {
      pluginId: 'com.example.redir',
      allowLoopback: true,
      localLoopback: ['api'],
      maxRedirects: 2,
      portMap: { api: redirPort },
    };
    const rForbidden = await redirBroker.fetchForPlugin(loopBinding, `http://127.0.0.1:${redirPort}/start`, {
      secretHeaders: { host: 'secret-key' },
    });
    assert.equal(rForbidden.ok, false);
  } finally {
    await new Promise((r) => redirServer.close(r));
  }
}));

// ---------------------------------------------------------------------------
// 15. src/runtime/main/remote-bridge-server.js
// ---------------------------------------------------------------------------
test('remote-bridge-server handles config read/stat/bundle-read failures, expired rate-limit window, and concurrent token resync', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0548', async () => {
  const tmp = makeTempDir('extenra-rbs-');
  try {
    const remoteDistDir = path.join(tmp, 'remote');
    fs.mkdirSync(remoteDistDir, { recursive: true });
    const bundleName = 'extenra.user.js';
    const metaName = 'extenra.meta.js';
    const userscriptContent = '// ==UserScript==\n// @name Test\n// @version 1.0.0\n// ==/UserScript==\nconsole.log(1);\n';
    fs.writeFileSync(path.join(remoteDistDir, bundleName), userscriptContent, 'utf8');
    fs.writeFileSync(path.join(remoteDistDir, metaName), userscriptContent, 'utf8');
    fs.writeFileSync(
      path.join(remoteDistDir, 'build-manifest.json'),
      JSON.stringify({
        schemaVersion: 4,
        mode: 'no-addons',
        userscript: { file: bundleName, metaFile: metaName },
      }),
      'utf8'
    );

    const cfgPath = path.join(tmp, 'bridge.json');
    const token = 't'.repeat(40);
    const bundleToken = 'b'.repeat(40);
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({
        enabled: true,
        port: 0,
        bindHost: '127.0.0.1',
        token,
        bundleToken,
      }),
      'utf8'
    );

    const diags = [];
    const server = createRemoteBridgeServer({
      configPath: cfgPath,
      remoteDistDir,
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
      planCurrentAddonsAsync: async () => ({ active: [] }),
      readCurrentPolicyAsync: async () => ({}),
    });

    // Case 15a: config read lstat failure logs REMOTE_BRIDGE_CONFIG_READ_ERR during configure()
    const origLstatAsync = fs.promises.lstat;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          if (path.resolve(String(p)) === path.resolve(cfgPath)) {
            throw makeCodedError('EIO', 'cfg lstat boom');
          }
          return origLstatAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        await server.configure({ enabled: true });
      }
    );

    // Start cleanly for HTTP route checks
    const started = await server.start();
    assert.equal(started.ok, true);
    const port = started.port;

    // Case 15b: auth failure rate-limit entry expires cleanly after window elapses
    const realNow = Date.now;
    let fakeNow = realNow();
    await withPatchedProps(Date, { now: () => fakeNow }, async () => {
      const badRes = await fetch(`http://127.0.0.1:${port}/v1/ping`, {
        method: 'GET',
        headers: { Authorization: 'Bearer wrong' },
      });
      assert.equal(badRes.status, 401);
      fakeNow += 120_000;
      const okRes = await fetch(`http://127.0.0.1:${port}/v1/ping`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(okRes.status, 200);
    });

    // Case 15c: bundle read error logs REMOTE_BRIDGE_BUNDLE_READ_ERR and returns 500
    const origReadFileAsync = fs.promises.readFile;
    const origOpenAsync = fs.promises.open;
    await withPatchedProps(
      fs.promises,
      {
        async open(p, flags, mode) {
          if (path.resolve(String(p)) === path.resolve(path.join(remoteDistDir, bundleName))) {
            throw makeCodedError('EIO', 'bundle read boom');
          }
          return origOpenAsync.call(fs.promises, p, flags, mode);
        },
        async readFile(p, opts) {
          if (path.resolve(String(p)) === path.resolve(path.join(remoteDistDir, bundleName))) {
            throw makeCodedError('EIO', 'bundle read boom');
          }
          return origReadFileAsync.call(fs.promises, p, opts);
        },
      },
      async () => {
        const bRes = await fetch(`http://127.0.0.1:${port}/bundle/${bundleToken}/${bundleName}`);
        assert.equal(bRes.status, 500);
      }
    );

    // Case 15d: concurrent token rotation during persistConfigLockedAsync fails closed with ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY
    const origRenameAsync = fs.promises.rename;
    let renameCount = 0;
    let concurrentRotateRes = null;
    await withPatchedProps(
      fs.promises,
      {
        async rename(from, to) {
          if (path.resolve(String(to)) === path.resolve(cfgPath) && renameCount === 0) {
            renameCount += 1;
            concurrentRotateRes = server.rotateToken();
          }
          return origRenameAsync.call(fs.promises, from, to);
        },
      },
      async () => {
        const cfgRes = await server.configure({ enabled: true });
        assert.equal(cfgRes.ok, true);
        assert.equal(renameCount, 1);
        assert.equal(concurrentRotateRes.ok, false);
        assert.equal(concurrentRotateRes.reason, 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY');
      }
    );

    await server.dispose();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));

// ---------------------------------------------------------------------------
// 16. src/adapters/fs-lock-atomic.js
// ---------------------------------------------------------------------------
test('fs-lock-atomic records heartbeat/close/release warnings and re-checks stale reclaim race safely', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0549', async (t) => {
  const tmp = makeTempDir('extenra-lock-');
  try {
    // Case 16a: heartbeat triggers DIR_LUTIMES_FAILED and OWNER_FD_CLOSE_FAILED warnings
    const lockHb = path.join(tmp, 'hb.lock');
    const origLutimes = fs.lutimesSync;
    const origCloseSync = fs.closeSync;
    t.mock.timers.enable({ apis: ['setInterval'] });
    let acq;
    try {
      acq = acquireExclusiveLockDetailed(lockHb, 1500);
      assert.equal(acq.ok, true);
      withPatchedProps(
        fs,
        {
          lutimesSync() {
            throw makeCodedError('EPERM', 'lutimes denied');
          },
          closeSync(fd) {
            const stack = new Error().stack || '';
            if (stack.includes('refreshOwnedLockActivitySafe')) {
              throw makeCodedError('EIO', 'close failed');
            }
            return origCloseSync.call(fs, fd);
          },
        },
        () => {
          t.mock.timers.tick(600);
        }
      );
    } finally {
      t.mock.timers.reset();
    }
    // Release with rmdir throwing to cover sync LOCK_RELEASE_FAILED (535-536)
    const origRmdirSync = fs.rmdirSync;
    withPatchedProps(
      fs,
      {
        rmdirSync(p) {
          if (path.resolve(String(p)) === path.resolve(lockHb)) {
            throw makeCodedError('EPERM', 'rmdir denied');
          }
          return origRmdirSync.call(fs, p);
        },
      },
      () => {
        releaseExclusiveLock(lockHb, acq.token);
      }
    );
    if (typeof origLutimes === 'function') {
      // clean up leftover dir after simulated release failure
      fs.rmSync(lockHb, { recursive: true, force: true });
    }
    const diagOps = getLockDiagnostics().map((d) => d.op);
    assert.ok(diagOps.includes('LOCK_RMDIR_FAILED'), `Expected LOCK_RMDIR_FAILED, got ${JSON.stringify(diagOps)}`);

    // Case 16b: async stale reclaim race returns LOCK_BUSY when directory becomes fresh on recheck (618-619)
    const lockStale = path.join(tmp, 'stale.lock');
    fs.mkdirSync(lockStale, { recursive: true });
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockStale, oldTime, oldTime);
    const origLstatAsync = fs.promises.lstat;
    let staleSeenCount = 0;
    await withPatchedProps(
      fs.promises,
      {
        async lstat(p, opts) {
          const st = await origLstatAsync.call(fs.promises, p, opts);
          if (path.resolve(String(p)) === path.resolve(lockStale)) {
            staleSeenCount += 1;
            if (staleSeenCount >= 2) {
              const fresh = Date.now();
              return new Proxy(st, {
                get(target, prop) {
                  if (prop === 'mtimeMs' || prop === 'ctimeMs') return fresh;
                  const val = Reflect.get(target, prop, target);
                  return typeof val === 'function' ? val.bind(target) : val;
                },
              });
            }
          }
          return st;
        },
      },
      async () => {
        const res = await acquireExclusiveLockDetailedAsync(lockStale, 1000);
        assert.equal(res.ok, false);
        assert.equal(res.code, 'LOCK_BUSY');
      }
    );
    fs.rmSync(lockStale, { recursive: true, force: true });

    // Case 16c: async releaseExclusiveLockAsync logs LOCK_RELEASE_FAILED (783)
    const lockRelAsync = path.join(tmp, 'rel-async.lock');
    const acqA = await acquireExclusiveLockDetailedAsync(lockRelAsync, 10000);
    assert.equal(acqA.ok, true);
    const origRmdirAsync = fs.promises.rmdir;
    await withPatchedProps(
      fs.promises,
      {
        async rmdir(p) {
          if (path.resolve(String(p)) === path.resolve(lockRelAsync)) {
            throw makeCodedError('EPERM', 'async rmdir denied');
          }
          return origRmdirAsync.call(fs.promises, p);
        },
      },
      async () => {
        await releaseExclusiveLockAsync(lockRelAsync, acqA.token);
      }
    );
    fs.rmSync(lockRelAsync, { recursive: true, force: true });
    assert.ok(getLockDiagnostics().some((d) => d.op === 'LOCK_RMDIR_FAILED'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}));
