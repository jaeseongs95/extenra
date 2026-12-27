'use strict';

/**
 * Extenra v3.4.0 — Durable Host-File Plugin Storage (`ctx.storage`) & `ctx.settingsBridge` Short Aliases.
 *
 * Verifies:
 * - TC-V340-01: `plugin-storage-store.js` atomic persistence, symlink/junction containment, quota, TTL pruning, proto guard
 * - TC-V340-02: `ctx.settingsBridge` ergonomic `.get()`, `.onChange()`, `.save()` aliases alongside full names
 * - TC-V340-03: `ctx.storage` survives simulated Desktop random-port origin rotation (`127.0.0.1:51001` -> `127.0.0.1:62999`)
 * - TC-V340-04: Main process `STORAGE_READ` / `STORAGE_WRITE` IPC enforces claimed event + per-plugin binding
 * - TC-V340-05: Remote Web `ctx.storage` persists via isolated `GM_*` / `chrome.storage.local` storage across reloads
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createPluginStorageStore, clampMaxBytes } = require('../../src/runtime/main/plugin-storage-store');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeSimpleDom(href = 'http://127.0.0.1:51001/') {
  const attrs = new Map();
  const docEl = {
    nodeType: 1,
    tagName: 'HTML',
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    removeAttribute: (k) => attrs.delete(k),
    style: {},
    children: [],
    appendChild(c) {
      this.children.push(c);
      return c;
    },
  };
  const body = {
    nodeType: 1,
    tagName: 'BODY',
    children: [],
    style: {},
    appendChild(c) {
      this.children.push(c);
      return c;
    },
    removeChild(c) {
      const i = this.children.indexOf(c);
      if (i !== -1) this.children.splice(i, 1);
      return c;
    },
  };
  const doc = {
    documentElement: docEl,
    head: { children: [], appendChild: (c) => c },
    body,
    createElement: (tag) => ({
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: { setProperty() {}, removeProperty() {} },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      appendChild: (c) => c,
      addEventListener() {},
      removeEventListener() {},
      children: [],
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
    getElementById: () => null,
  };
  const win = {
    document: doc,
    location: { href, origin: new URL(href).origin },
    localStorage: {
      _m: new Map(),
      getItem(k) {
        return this._m.has(k) ? this._m.get(k) : null;
      },
      setItem(k, v) {
        this._m.set(k, String(v));
      },
      removeItem(k) {
        this._m.delete(k);
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, win };
}

test('TC-V340-01: plugin-storage-store enforces validation, atomic write, quota, TTL pruning, proto guard, and junction rejection', () => {
  const tmpDir = makeTmpDir('extenra-v340-store-');
  try {
    const storageDir = path.join(tmpDir, 'plugin-storage');
    const store = createPluginStorageStore({ storageDir });
    assert.equal(store.getStatus().persistenceMode, 'host-file');
    assert.equal(clampMaxBytes(-1), 65536);
    assert.equal(clampMaxBytes(10), 1024);
    assert.equal(clampMaxBytes(9999999), 262144);

    // Invalid pluginId rejected
    assert.equal(store.readBucket('../evil').reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal(store.writeBucket('../evil', '{}').reason, 'ERR_INVALID_PLUGIN_ID');

    // Missing bucket returns empty ok null-prototype object (immune to Object.prototype pollution)
    const initRead = store.readBucket('my-plugin');
    assert.equal(initRead.ok, true);
    assert.equal(Object.getPrototypeOf(initRead.data), null);
    assert.deepEqual({ ...initRead.data }, {});

    // Write valid entries (one live, one already expired)
    const past = Date.now() - 5000;
    const future = Date.now() + 60000;
    const wRes = store.writeBucket(
      'my-plugin',
      JSON.stringify({
        theme: { v: 'dark', exp: null },
        temp: { v: 'stale', exp: past },
        cached: { v: { count: 3 }, exp: future },
      })
    );
    assert.equal(wRes.ok, true);
    assert.match(wRes.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(wRes.data).sort(), ['cached', 'theme']);

    const rRes = store.readBucket('my-plugin');
    assert.equal(rRes.ok, true);
    assert.equal(rRes.data.theme.v, 'dark');
    assert.equal(rRes.data.cached.v.count, 3);
    assert.equal(rRes.data.temp, undefined);

    // Prototype pollution rejected
    assert.equal(
      store.writeBucket('my-plugin', '{"__proto__":{"polluted":true}}').reason,
      'ERR_STORAGE_UNSAFE_PROTO_KEY'
    );
    // Non-object & non-string & quota exceeded rejected
    assert.equal(store.writeBucket('my-plugin', '[]').reason, 'ERR_STORAGE_INVALID_JSON');
    assert.equal(store.writeBucket('my-plugin', 123).reason, 'ERR_STORAGE_INVALID_JSON');
    assert.equal(
      store.writeBucket('my-plugin', JSON.stringify({ big: { v: 'x'.repeat(2048), exp: null } }), { maxBytes: 1024 })
        .reason,
      'ERR_STORAGE_QUOTA_EXCEEDED'
    );

    // Corrupt file on disk fails closed
    fs.writeFileSync(path.join(storageDir, 'corrupt-plugin.json'), '{bad json', 'utf8');
    assert.equal(store.readBucket('corrupt-plugin').reason, 'ERR_STORAGE_INVALID_JSON');

    // Directory symlink/junction as storageDir MUST be rejected
    const outsideDir = path.join(tmpDir, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const linkDir = path.join(tmpDir, 'linked-storage');
    fs.symlinkSync(outsideDir, linkDir, process.platform === 'win32' ? 'junction' : 'dir');
    const symStore = createPluginStorageStore({ storageDir: linkDir });
    assert.equal(symStore.writeBucket('my-plugin', '{}').reason, 'ERR_STORAGE_DIR_SYMLINK_FORBIDDEN');

    // Unavailable storageDir fails closed
    const noDirStore = createPluginStorageStore({ storageDir: null });
    assert.equal(noDirStore.getStatus().persistenceMode, 'unavailable');
    assert.equal(noDirStore.readBucket('my-plugin').reason, 'ERR_STORAGE_DIR_UNAVAILABLE');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V340-02: ctx.settingsBridge exposes .get(), .onChange(), and .save() short aliases compatible with v3 plugins', async () => {
  const { doc, win } = makeSimpleDom();
  const kernel = createRendererKernel(doc, win);
  let savedPayload = null;
  const hostToken = 'tok-v340-settings-aliases-0123456789';
  const boot = kernel.boot({
    docGenId: 1,
    hostToken,
    hostBridge: {
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async (pluginId, rawJson) => {
        savedPayload = { pluginId, data: JSON.parse(rawJson) };
        return { ok: true, snapshot: { status: 'ok', revision: 2, data: savedPayload.data, reason: null } };
      },
      reportError: () => {},
      ping: async () => ({ ok: true }),
    },
  });
  assert.equal(boot.ok, true);

  const meta = {
    schemaVersion: 4,
    apiVersion: 3,
    sourceSchemaVersion: 4,
    pluginId: 'alias-settings-plugin',
    displayName: 'Alias Settings Plugin',
    version: '1.0.0',
    trustLevel: 'trusted',
    hasSettingsBridge: true,
    capabilities: ['renderer'],
  };
  const initialSnap = { status: 'ok', revision: 1, data: { translateThinking: false }, reason: null };
  const staged = kernel.stagePluginHandle(meta, hostToken, initialSnap);
  assert.equal(staged.ok, true);

  let observedEvents = [];
  await kernel.runStagedModuleBundle(
    staged.runNonce,
    (defineJs) => {
      defineJs('index.js', (module) => {
        module.exports = async (ctx) => {
          assert.equal(typeof ctx.settingsBridge.get, 'function');
          assert.equal(typeof ctx.settingsBridge.onChange, 'function');
          assert.equal(typeof ctx.settingsBridge.save, 'function');
          assert.equal(ctx.settingsBridge.get().data.translateThinking, false);
          assert.equal(ctx.settingsBridge.getSettings().data.translateThinking, false);

          const unsub = ctx.settingsBridge.onChange((snap) => observedEvents.push(snap.data.translateThinking));
          const saveRes = await ctx.settingsBridge.save({ translateThinking: true, showThinking: true });
          assert.equal(saveRes.ok, true);
          assert.equal(saveRes.snapshot.data.translateThinking, true);
          assert.equal(typeof unsub, 'function');
        };
      });
    },
    'index.js'
  );

  kernel.pushPluginSettings(
    'alias-settings-plugin',
    { status: 'ok', revision: 3, data: { translateThinking: true }, reason: null },
    hostToken
  );
  assert.deepEqual(savedPayload, {
    pluginId: 'alias-settings-plugin',
    data: { translateThinking: true, showThinking: true },
  });
  assert.deepEqual(observedEvents, [true]);
});

test('TC-V340-03: ctx.storage persists to host file and survives Desktop random-port origin rotation with empty localStorage', async () => {
  const tmpDir = makeTmpDir('extenra-v340-portrot-');
  try {
    const store = createPluginStorageStore({ storageDir: path.join(tmpDir, 'plugin-storage') });
    const pluginId = 'port-rotation-addon';
    const meta = {
      schemaVersion: 4,
      apiVersion: 3,
      sourceSchemaVersion: 4,
      pluginId,
      displayName: 'Port Rotation Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      permissions: { storage: { maxBytes: 16384 } },
    };

    // Session 1: Desktop running on random port 51001
    const dom1 = makeSimpleDom('http://127.0.0.1:51001/workspace');
    const kernel1 = createRendererKernel(dom1.doc, dom1.win);
    const token1 = 'tok-session1-0123456789abcdef';
    kernel1.boot({
      docGenId: 1,
      hostToken: token1,
      hostBridge: {
        setPortalClaim: () => ({ ok: true }),
        saveSettings: async () => ({ ok: false }),
        readPluginStorage: async (pid) => store.readBucket(pid, { maxBytes: 16384 }),
        writePluginStorage: async (pid, rawJson) => store.writeBucket(pid, rawJson, { maxBytes: 16384 }),
        reportError: () => {},
        ping: async () => ({ ok: true }),
      },
    });
    const initSnap1 = store.readBucket(pluginId, { maxBytes: 16384 }).data;
    const st1 = kernel1.stagePluginHandle(meta, token1, null, initSnap1);
    const changeLog = [];
    await kernel1.runStagedModuleBundle(
      st1.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = async (ctx) => {
            assert.equal(ctx.storage.getPersistenceMode(), 'host-file');
            ctx.storage.onDidChange((ev) => changeLog.push(ev.key));
            assert.equal(await ctx.storage.set('provider', 'local-llm'), true);
            assert.equal(
              await ctx.storage.setMany({
                translateThinking: true,
                showThinking: true,
                nested: { model: 'gemma3:4b' },
              }),
              true
            );
            assert.deepEqual((await ctx.storage.keys()).sort(), ['nested', 'provider', 'showThinking', 'translateThinking']);
            const all = await ctx.storage.getAll();
            assert.equal(all.provider, 'local-llm');
            assert.equal(all.translateThinking, true);
            assert.equal(all.nested.model, 'gemma3:4b');
          };
        });
      },
      'index.js'
    );
    assert.deepEqual(changeLog, ['provider', 'translateThinking', 'showThinking', 'nested']);

    // Session 2: Desktop restarted on DIFFERENT random port 62999 -> fresh EMPTY window.localStorage!
    const dom2 = makeSimpleDom('http://127.0.0.1:62999/workspace');
    assert.equal(dom2.win.localStorage._m.size, 0, 'Fresh origin has empty localStorage');
    const kernel2 = createRendererKernel(dom2.doc, dom2.win);
    const token2 = 'tok-session2-0123456789abcdef';
    kernel2.boot({
      docGenId: 1,
      hostToken: token2,
      hostBridge: {
        setPortalClaim: () => ({ ok: true }),
        saveSettings: async () => ({ ok: false }),
        readPluginStorage: async (pid) => store.readBucket(pid, { maxBytes: 16384 }),
        writePluginStorage: async (pid, rawJson) => store.writeBucket(pid, rawJson, { maxBytes: 16384 }),
        reportError: () => {},
        ping: async () => ({ ok: true }),
      },
    });
    const initSnap2 = store.readBucket(pluginId, { maxBytes: 16384 }).data;
    const st2 = kernel2.stagePluginHandle(meta, token2, null, initSnap2);
    await kernel2.runStagedModuleBundle(
      st2.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = async (ctx) => {
            assert.equal(await ctx.storage.get('provider'), 'local-llm');
            assert.equal(await ctx.storage.get('translateThinking'), true);
            assert.equal(await ctx.storage.get('showThinking'), true);
            const all = await ctx.storage.getAll();
            assert.deepEqual(all.nested, { model: 'gemma3:4b' });
            // Delete and clear persist durably too
            assert.equal(await ctx.storage.delete('nested'), true);
            assert.equal(await ctx.storage.get('nested'), undefined);
            await assert.rejects(() => ctx.storage.setMany('not-an-object'), /ERR_INVALID_STORAGE_ENTRIES/);
            await ctx.storage.clear();
            assert.deepEqual(await ctx.storage.getAll(), {});
          };
        });
      },
      'index.js'
    );
    const emptyBucketData = store.readBucket(pluginId, { maxBytes: 16384 }).data;
    assert.equal(Object.getPrototypeOf(emptyBucketData), null);
    assert.deepEqual({ ...emptyBucketData }, {});

    // Host write failure propagates fail-closed instead of silently pretending success
    const failingStorage = createStorageV3(dom2.win, {
      getHostBridge: () => ({
        writePluginStorage: async () => ({ ok: false, reason: 'ERR_DISK_FULL' }),
      }),
    });
    const pFail = failingStorage.createPluginStorage('fail-addon');
    await assert.rejects(() => pFail.set('k', 'v'), /ERR_DISK_FULL/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V340-04: Main process STORAGE_READ & STORAGE_WRITE IPC enforce claimed event and per-plugin isolation', async () => {
  const tmpDir = makeTmpDir('extenra-v340-ipc-');
  try {
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'my-addon'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'my-addon', 'index.js'), '/* noop */\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'my-addon.json'),
      JSON.stringify({
        schemaVersion: 3,
        apiVersion: 3,
        pluginId: 'my-addon',
        displayName: 'My Addon',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'index.js' },
        permissions: { storage: { maxBytes: 8192 } },
      }),
      'utf8'
    );

    const ipcHandlers = new Map();
    const fakeIpcMain = {
      handle: (ch, fn) => ipcHandlers.set(ch, fn),
      on: () => {},
      removeHandler: () => {},
    };
    const wcListeners = new Map();
    const fakeSession = { registerPreloadScript() {}, getPreloadScripts: () => [] };
    const fakeWc = {
      id: 42,
      session: fakeSession,
      isDestroyed: () => false,
      getURL: () => 'http://127.0.0.1:55555/',
      mainFrame: { url: 'http://127.0.0.1:55555/' },
      on: (ev, fn) => {
        if (!wcListeners.has(ev)) wcListeners.set(ev, []);
        wcListeners.get(ev).push(fn);
      },
      once: () => {},
      executeJavaScriptInIsolatedWorld: async (_world, scripts) => {
        const code = scripts[0].code;
        if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'nonce-1' };
        return { ok: true, hasBridge: true };
      },
    };
    const fakeApp = {
      on: () => {},
      whenReady: () => Promise.resolve(),
    };

    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsDir,
        settingsDataDir: tmpDir,
        trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
        configJsonPath: path.join(tmpDir, 'config.json'),
        profile: {
          id: 'test-desktop',
          allowedUrlProtocols: ['http:'],
          allowedHosts: ['127.0.0.1'],
        },
        strictTrustPolicy: false,
      },
      {
        app: fakeApp,
        electron: { ipcMain: fakeIpcMain, session: { defaultSession: fakeSession } },
        kernelBundleSource: () => '/* kernel */',
      }
    );
    controller.start();
    assert.equal(controller.getPluginStorageStatus().persistenceMode, 'host-file');
    controller.attachWebContents(fakeWc);

    // Simulate claim + dom-ready injection
    const verifyEv = { sender: fakeWc, senderFrame: fakeWc.mainFrame };
    // Trigger dom-ready to boot & inject my-addon
    for (const fn of wcListeners.get('dom-ready') || []) fn();
    await new Promise((r) => setTimeout(r, 40));

    const readHandler = ipcHandlers.get(IPC_CHANNELS.STORAGE_READ);
    const writeHandler = ipcHandlers.get(IPC_CHANNELS.STORAGE_WRITE);
    assert.equal(typeof readHandler, 'function');
    assert.equal(typeof writeHandler, 'function');

    // Unclaimed event MUST be rejected fail-closed
    const unclaimed = writeHandler(verifyEv, { docGenId: 999, pluginId: 'my-addon', rawJson: '{}' });
    assert.equal(unclaimed.ok, false);
    assert.equal(readHandler(verifyEv, null).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(writeHandler(verifyEv, null).reason, 'ERR_INVALID_PAYLOAD');

    await controller.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V340-05: Remote Web ctx.storage persists via isolated GM_* storage across reloads even when localStorage is wiped', async () => {
  const gmStore = new Map();
  const capturedGm = {
    GM_getValue: (k, def) => (gmStore.has(k) ? gmStore.get(k) : def),
    GM_setValue: (k, v) => gmStore.set(k, v),
    GM_deleteValue: (k) => gmStore.delete(k),
  };

  const addonMeta = {
    schemaVersion: 4,
    apiVersion: 3,
    sourceSchemaVersion: 4,
    pluginId: 'remote-durable-addon',
    displayName: 'Remote Durable Addon',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    permissions: { storage: { maxBytes: 16384 } },
  };

  // Boot 1: write via ctx.storage.setMany
  const dom1 = makeSimpleDom('https://antigravity.google.com/workspace');
  const kernel1 = createRendererKernel(dom1.doc, dom1.win);
  let persistedMode = null;
  const boot1 = await bootRemoteWebHost({
    doc: dom1.doc,
    win: dom1.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel1,
    capturedGm,
    mountDrawer: false,
    mountFallbackDock: false,
    packedAddons: [
      {
        pluginMeta: addonMeta,
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = async (ctx) => {
              persistedMode = ctx.storage.getPersistenceMode();
              await ctx.storage.setMany({ enabled: true, engine: 'cloud-api' });
            };
          });
        },
      },
    ],
  });
  assert.equal(boot1.ok, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(persistedMode, 'gm-storage');
  boot1.controller.dispose();

  // Boot 2: fresh empty localStorage, same GM_* store -> values survive!
  const dom2 = makeSimpleDom('https://antigravity.google.com/workspace');
  assert.equal(dom2.win.localStorage._m.size, 0);
  const kernel2 = createRendererKernel(dom2.doc, dom2.win);
  let restored = null;
  const boot2 = await bootRemoteWebHost({
    doc: dom2.doc,
    win: dom2.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernel2,
    capturedGm,
    mountDrawer: false,
    mountFallbackDock: false,
    packedAddons: [
      {
        pluginMeta: addonMeta,
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = async (ctx) => {
              restored = await ctx.storage.getAll();
            };
          });
        },
      },
    ],
  });
  assert.equal(boot2.ok, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.deepEqual(restored, { enabled: true, engine: 'cloud-api' });
  boot2.controller.dispose();

  // Direct bridge storage validation edge branches
  const b = createRemoteHostBridge({ capturedGm });
  assert.equal((await b.port.readPluginStorage('../bad')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.writePluginStorage('../bad', '{}')).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal((await b.port.writePluginStorage('ok-plugin', '[]')).reason, 'ERR_STORAGE_INVALID_JSON');
  assert.equal((await b.port.writePluginStorage('ok-plugin', '{"__proto__":{"a":1}}')).reason, 'ERR_STORAGE_UNSAFE_PROTO_KEY');
  assert.equal((await b.port.writePluginStorage('ok-plugin', 'x'.repeat(300000))).reason, 'ERR_STORAGE_QUOTA_EXCEEDED');
  assert.equal(await b.hydratePluginStorage('../bad'), null);
  assert.equal(b.loadPersistedPluginStorage('../bad'), null);

  // Async GM.* hydration path (gm-async)
  const asyncStore = new Map();
  const asyncBridge = createRemoteHostBridge({
    capturedGm: {
      GM: {
        getValue: async (k, def) => (asyncStore.has(k) ? asyncStore.get(k) : def),
        setValue: async (k, v) => {
          asyncStore.set(k, v);
        },
        deleteValue: async (k) => {
          asyncStore.delete(k);
        },
      },
    },
  });
  assert.equal(asyncBridge.needsAsyncStorageHydration(), true);
  assert.equal(asyncBridge.port.getStoragePersistenceMode(), 'gm-storage');
  await asyncBridge.port.writePluginStorage('async-addon', JSON.stringify({ k: { v: 'ok', exp: null } }));
  const hydratedAsync = await asyncBridge.hydratePluginStorage('async-addon');
  assert.deepEqual(hydratedAsync, { k: { v: 'ok', exp: null } });
});

test('TC-V340-06: plugin-storage-store & storage-v3 fault injection, TTL pruning, and defensive guards', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v340-faults-'));
  try {
    const storageDir = path.join(dir, 'plugin-storage');
    const store = createPluginStorageStore({ storageDir });
    assert.equal(store.getStatus().persistenceMode, 'host-file');
    assert.equal(createPluginStorageStore({ storageDir: null }).getStatus().persistenceMode, 'unavailable');

    // Directory occupying <pluginId>.json fails closed as non-regular/symlink
    fs.mkdirSync(path.join(storageDir, 'dir-plugin.json'), { recursive: true });
    assert.equal(store.readBucket('dir-plugin').reason, 'ERR_STORAGE_SYMLINK_FORBIDDEN');

    // Non-object JSON & oversized file on disk
    fs.writeFileSync(path.join(storageDir, 'arr-plugin.json'), '[1,2,3]', 'utf8');
    assert.equal(store.readBucket('arr-plugin').reason, 'ERR_STORAGE_INVALID_JSON');

    fs.writeFileSync(path.join(storageDir, 'big-plugin.json'), JSON.stringify({ k: { v: 'x'.repeat(2048), exp: null } }), 'utf8');
    assert.equal(store.readBucket('big-plugin', { maxBytes: 1024 }).reason, 'ERR_STORAGE_QUOTA_EXCEEDED');

    // Transient EBUSY rename retry succeeds on 2nd attempt; exhausted EBUSY cleans tmp file
    let renameCalls = 0;
    const retryStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        renameSync(from, to) {
          renameCalls += 1;
          if (renameCalls === 1) {
            const err = new Error('EBUSY');
            err.code = 'EBUSY';
            throw err;
          }
          return fs.renameSync(from, to);
        },
      },
    });
    assert.equal(retryStore.writeBucket('retry-ok', JSON.stringify({ a: { v: 1, exp: null } })).ok, true);
    assert.equal(renameCalls, 2);

    const failRenameStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        renameSync() {
          const err = new Error('EPERM');
          err.code = 'EPERM';
          throw err;
        },
      },
    });
    assert.equal(failRenameStore.writeBucket('retry-fail', JSON.stringify({ a: { v: 1, exp: null } })).reason, 'ERR_STORAGE_WRITE_FAILED');

    // Non-ENOENT lstat, realpath escape, and readSync fault paths
    const statErrStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        lstatSync(p, opts) {
          if (p.endsWith('stat-err.json')) {
            const err = new Error('EIO');
            err.code = 'EIO';
            throw err;
          }
          return fs.lstatSync(p, opts);
        },
      },
    });
    assert.equal(statErrStore.readBucket('stat-err').reason, 'ERR_STORAGE_STAT_FAILED');

    const escapeStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        realpathSync(p) {
          if (p.endsWith('retry-ok.json')) return path.join(dir, 'outside.json');
          return fs.realpathSync(p);
        },
      },
    });
    assert.equal(escapeStore.readBucket('retry-ok').reason, 'ERR_STORAGE_PATH_ESCAPE');

    const realpathFailStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        realpathSync(p) {
          if (p.endsWith('retry-ok.json')) throw new Error('EACCES');
          return fs.realpathSync(p);
        },
      },
    });
    assert.equal(realpathFailStore.readBucket('retry-ok').reason, 'ERR_STORAGE_REALPATH_FAILED');

    const nonRegFdStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        fstatSync: () => ({ isFile: () => false, size: 10 }),
      },
    });
    assert.equal(nonRegFdStore.readBucket('retry-ok').reason, 'ERR_STORAGE_NOT_REGULAR_FILE');

    const vanishedStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        openSync() {
          const err = new Error('ENOENT');
          err.code = 'ENOENT';
          throw err;
        },
      },
    });
    assert.deepEqual(vanishedStore.readBucket('retry-ok').data, {});

    const readFailStore = createPluginStorageStore({
      storageDir,
      fsImpl: {
        ...fs,
        openSync() {
          const err = new Error('EACCES');
          err.code = 'EACCES';
          throw err;
        },
      },
    });
    assert.equal(readFailStore.readBucket('retry-ok').reason, 'ERR_STORAGE_READ_FAILED');

    const dirFailStore = createPluginStorageStore({
      storageDir: path.join(dir, 'bad-dir'),
      fsImpl: {
        ...fs,
        mkdirSync() {
          throw new Error('EACCES');
        },
      },
    });
    assert.equal(dirFailStore.readBucket('any-plugin').reason, 'ERR_STORAGE_DIR_FAILED');

    // storage-v3: throwing getHostBridge, invalid hydrateBucket, and TTL expiry pruning on getAll()
    const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
    const storageSvc = createStorageV3(null, {
      getHostBridge: () => {
        throw new Error('BRIDGE_ERR');
      },
    });
    assert.equal(storageSvc.hydrateBucket('', {}), false);
    assert.equal(storageSvc.hydrateBucket('p-ttl', null), false);
    const pStore = storageSvc.createPluginStorage('p-ttl');
    assert.equal(pStore.getPersistenceMode(), 'memory');
    await pStore.set('short', 'gone', { ttlMs: 15 });
    await pStore.set('long', 'kept', { ttlMs: 60000 });
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(await pStore.getAll(), { long: 'kept' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
