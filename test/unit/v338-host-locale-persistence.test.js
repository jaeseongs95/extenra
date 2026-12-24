'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const EventEmitter = require('node:events');

const { isReservedSettingsFileName } = require('../../src/core/manifest-validator');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const {
  DEFAULT_HOST_PREFS_FILENAME,
  normalizeHostLocaleValue,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');
const { createThemeAndI18n, HOST_LOCALE_STORAGE_KEY } = require('../../src/runtime/renderer/theme-i18n');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeWindow(initialStorage = {}) {
  const store = new Map(Object.entries(initialStorage));
  const listeners = new Map();
  const win = {
    navigator: { language: 'en-US', languages: ['en-US'] },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => {
        store.set(String(k), String(v));
      },
      removeItem: (k) => {
        store.delete(String(k));
      },
    },
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener: (type, fn) => {
      const s = listeners.get(type);
      if (s) s.delete(fn);
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const doc = {
    documentElement: { lang: 'en', className: 'dark', getAttribute: () => null },
    body: { appendChild() {}, removeChild() {} },
    head: { appendChild() {}, removeChild() {} },
    querySelectorAll: () => [],
    querySelector: () => null,
    createElement: (tag) => ({
      tagName: String(tag).toUpperCase(),
      style: {},
      setAttribute() {},
      getAttribute: () => null,
      appendChild() {},
      remove() {},
    }),
  };
  return { win, doc, store };
}

test('TC-V338-LOCALE-01: host-preferences.json atomic persistence, normalization, security guards, and reserved filename', () => {
  assert.equal(isReservedSettingsFileName(DEFAULT_HOST_PREFS_FILENAME), true);
  assert.equal(normalizeHostLocaleValue('ko'), 'ko');
  assert.equal(normalizeHostLocaleValue('ko-KR'), 'ko');
  assert.equal(normalizeHostLocaleValue('EN-us'), 'en');
  assert.equal(normalizeHostLocaleValue('ja-JP'), 'ja-JP');
  assert.equal(normalizeHostLocaleValue(''), null);
  assert.equal(normalizeHostLocaleValue('bad locale!'), null);
  assert.equal(normalizeHostLocaleValue(null), null);

  const tmp = makeTempDir('extenra-host-locale-01-');
  try {
    const addonsDir = path.join(tmp, 'addons.d');
    const pluginsDir = path.join(tmp, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    const hostPrefsPath = path.join(tmp, DEFAULT_HOST_PREFS_FILENAME);

    // Missing file returns ok with null hostLocale
    const missing = readHostPreferencesFile(hostPrefsPath);
    assert.equal(missing.ok, true);
    assert.equal(missing.exists, false);
    assert.equal(missing.hostLocale, null);
    assert.equal(readHostPreferencesFile(null).hostLocale, null);
    assert.equal(writeHostPreferencesFileAtomic(null, {}).reason, 'ERR_HOST_PREFS_PATH_MISSING');

    // Directory / non-regular file rejected
    const dirTarget = path.join(tmp, 'not-a-file');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.equal(readHostPreferencesFile(dirTarget).error, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(writeHostPreferencesFileAtomic(dirTarget, { hostLocale: 'ko' }).reason, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');

    // Oversized file rejected on read & write
    const bigPath = path.join(tmp, 'big-host-prefs.json');
    fs.writeFileSync(bigPath, 'x'.repeat(20000), 'utf8');
    assert.equal(readHostPreferencesFile(bigPath).error, 'ERR_HOST_PREFS_TOO_LARGE');
    assert.equal(
      writeHostPreferencesFileAtomic(path.join(tmp, 'big-out.json'), { pad: 'x'.repeat(20000) }).reason,
      'ERR_HOST_PREFS_TOO_LARGE'
    );

    // Invalid root / JSON rejected
    const badRootPath = path.join(tmp, 'bad-root.json');
    fs.writeFileSync(badRootPath, '["not","object"]', 'utf8');
    assert.equal(readHostPreferencesFile(badRootPath).error, 'ERR_HOST_PREFS_INVALID_ROOT');
    const badJsonPath = path.join(tmp, 'bad-json.json');
    fs.writeFileSync(badJsonPath, '{broken', 'utf8');
    assert.equal(readHostPreferencesFile(badJsonPath).ok, false);

    // Service CRUD persists across fresh service instances (simulates app restart)
    const svc1 = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      hostPrefsPath,
    });
    assert.equal(svc1.getHostPrefsPath(), hostPrefsPath);
    assert.equal(svc1.getHostLocale(), null);
    assert.equal(svc1.getState().host.hostLocale, null);

    const invalidRes = svc1.setHostLocale('not valid locale!!');
    assert.equal(invalidRes.ok, false);
    assert.equal(invalidRes.reason, 'ERR_INVALID_HOST_LOCALE');

    const saveKo = svc1.setHostLocale('ko-KR');
    assert.equal(saveKo.ok, true);
    assert.equal(saveKo.hostLocale, 'ko');
    assert.equal(svc1.getHostLocale(), 'ko');
    assert.equal(svc1.getState().host.hostLocale, 'ko');

    // Fresh service instance reads persisted 'ko' from disk
    const svc2 = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      hostPrefsPath,
    });
    assert.equal(svc2.getHostLocale(), 'ko');
    assert.equal(svc2.getState().host.hostLocale, 'ko');

    const saveEn = svc2.setHostLocale('en');
    assert.equal(saveEn.ok, true);
    assert.equal(saveEn.hostLocale, 'en');
    assert.equal(svc1.getHostLocale(), 'en');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('TC-V338-LOCALE-02: kernel + theme-i18n hydrates initialLocale on empty localStorage, persists via hostBridge, auto-migrates, and honors persist:false', () => {
  // 1. Ephemeral port restart: localStorage is empty, cfg.hostLocale='ko' hydrates immediately
  const persistedCalls = [];
  const rawBridge = {
    docGenId: 1,
    profileId: 'test-desktop',
    setPortalClaim: () => Promise.resolve({ ok: true }),
    saveSettings: () => Promise.resolve({ ok: true }),
    reportError: () => {},
    ping: () => Promise.resolve({ ok: true }),
    setHostLocale: (loc) => {
      persistedCalls.push(loc);
      return Promise.resolve({ ok: true, hostLocale: loc });
    },
  };
  const wrapped = wrapHostBridgePort(rawBridge);
  assert.equal(typeof wrapped.setHostLocale, 'function');

  const { win, doc, store } = makeFakeWindow({});
  const kernel = createRendererKernel(doc, win);
  const hostToken = 'tok-locale-test-1234567890';
  const bootRes = kernel.boot({
    docGenId: 1,
    hostProfileId: 'test-desktop',
    hostToken,
    hostLocale: 'ko',
    hostBridge: rawBridge,
  });
  assert.equal(bootRes.ok, true);
  assert.equal(kernel.getHostLocale(hostToken), 'ko');
  assert.equal(store.get(HOST_LOCALE_STORAGE_KEY), 'ko');
  assert.deepEqual(persistedCalls, [], 'booting with persisted hostLocale must not echo write back to main');

  // Switching locale persists via hostBridge
  assert.equal(kernel.setHostLocale('en', hostToken), 'en');
  assert.equal(kernel.getHostLocale(hostToken), 'en');
  assert.equal(store.get(HOST_LOCALE_STORAGE_KEY), 'en');
  assert.deepEqual(persistedCalls, ['en']);

  // Cross-window push uses { persist: false } to avoid infinite IPC write loop
  assert.equal(kernel.setHostLocale('ko', hostToken, { persist: false }), 'ko');
  assert.equal(kernel.getHostLocale(hostToken), 'ko');
  assert.deepEqual(persistedCalls, ['en']);

  // 2. Auto-migration: cfg.hostLocale is null, localStorage has 'ko' -> migrates once to hostBridge
  const migratedCalls = [];
  const { win: win2, doc: doc2 } = makeFakeWindow({ [HOST_LOCALE_STORAGE_KEY]: 'ko' });
  const t2 = createThemeAndI18n(doc2, win2, {
    initialLocale: null,
    onPersistLocale: (loc) => migratedCalls.push(loc),
  });
  assert.equal(t2.getLocale(), 'ko');
  assert.deepEqual(migratedCalls, ['ko']);
  t2.dispose();

  // 3. Rejecting hostBridge.setHostLocale never causes unhandled rejection
  const { win: win3, doc: doc3 } = makeFakeWindow({});
  const kernel3 = createRendererKernel(doc3, win3);
  kernel3.boot({
    docGenId: 2,
    hostProfileId: 'test-desktop',
    hostToken,
    hostLocale: null,
    hostBridge: {
      ...rawBridge,
      setHostLocale: () => Promise.reject(new Error('DISK_FULL_SIM')),
    },
  });
  assert.equal(kernel3.setHostLocale('ko', hostToken), 'ko');
});

test('TC-V338-LOCALE-03: initMain IPC persists hostLocale, broadcasts to peer windows, and hydrates new ephemeral port on restart', async () => {
  const tmp = makeTempDir('extenra-host-locale-03-');
  const addonsDir = path.join(tmp, 'addons.d');
  const pluginsDir = path.join(tmp, 'plugins');
  const trustPolicyPath = path.join(tmp, 'trust-policy.json');
  const hostPrefsPath = path.join(tmp, DEFAULT_HOST_PREFS_FILENAME);
  const preloadPath = path.join(tmp, 'preload.cjs');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsDir, { recursive: true });
  fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 1, approved: {} }), 'utf8');
  fs.writeFileSync(preloadPath, '// mock preload\n', 'utf8');

  function makeMockElectron() {
    const syncHandlers = new Map();
    const invokeHandlers = new Map();
    const app = new EventEmitter();
    app.isReady = () => true;
    app.whenReady = () => Promise.resolve();
    const session = {
      defaultSession: {
        registerPreloadScript() {},
        unregisterPreloadScript() {},
      },
    };
    const ipcMain = {
      on(ch, fn) {
        syncHandlers.set(ch, fn);
      },
      handle(ch, fn) {
        invokeHandlers.set(ch, fn);
      },
    };
    return { app, ipcMain, session, syncHandlers, invokeHandlers };
  }

  function makeMockWebContents(id, url) {
    const wc = new EventEmitter();
    wc.id = id;
    wc.session = null;
    wc.isDestroyed = () => false;
    wc.getURL = () => url;
    wc.mainFrame = { url };
    wc.executed = [];
    wc.executeJavaScriptInIsolatedWorld = async (_worldId, scripts) => {
      const code = scripts[0].code;
      wc.executed.push(code);
      if (code.includes('__addonHostKernel.boot(__CFG)')) {
        return { ok: true, hasBridge: true };
      }
      return { ok: true };
    };
    return wc;
  }

  const profile = {
    id: 'test-desktop',
    allowedOrigins: ['https://127.0.0.1'],
    extraNoTranslateAttributes: [],
  };

  let ctrl1 = null;
  let ctrl2 = null;
  try {
    // Session 1: Antigravity starts on ephemeral port 49101 with 2 open windows
    const el1 = makeMockElectron();
    ctrl1 = createHostRuntimeController(
      {
        profile,
        addonsDir,
        pluginsRootDir: pluginsDir,
        trustPolicyPath,
        hostPrefsPath,
        preloadBridgePath: preloadPath,
        kernelBundleSource: '/* test-kernel */',
        strictTrustPolicy: true,
      },
      { electron: { app: el1.app, ipcMain: el1.ipcMain, session: el1.session }, app: el1.app }
    );
    ctrl1.start();
    await new Promise((r) => setTimeout(r, 20));

    const wc1 = makeMockWebContents(101, 'https://127.0.0.1:49101/index.html');
    const wc2 = makeMockWebContents(102, 'https://127.0.0.1:49101/index.html');
    wc1.session = el1.session.defaultSession;
    wc2.session = el1.session.defaultSession;
    ctrl1.attachWebContents(wc1);
    ctrl1.attachWebContents(wc2);
    wc1.emit('dom-ready');
    wc2.emit('dom-ready');
    for (
      let i = 0;
      i < 300 &&
      !(
        wc1.executed.some((c) => c.includes('__addonHostKernel.boot(__CFG)')) &&
        wc2.executed.some((c) => c.includes('__addonHostKernel.boot(__CFG)'))
      );
      i += 1
    ) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // Verify both windows claimed via VERIFY_FRAME + CLAIM_NONCE so docGenId is valid
    const verifyFn = el1.syncHandlers.get(IPC_CHANNELS.VERIFY_FRAME);
    const claimFn = el1.syncHandlers.get(IPC_CHANNELS.CLAIM_NONCE);
    const setLocaleHandler = el1.invokeHandlers.get(IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE);
    assert.equal(typeof setLocaleHandler, 'function');

    // Extract claimNonce from wc1 boot code
    const wc1Boot = wc1.executed.find((c) => c.includes('__addonHostKernel.boot(__CFG)'));
    assert.ok(wc1Boot);
    const cfgMatch1 = wc1Boot.match(/const __CFG = (\{.*?\});/s);
    const cfg1 = JSON.parse(cfgMatch1[1]);
    assert.equal(cfg1.hostLocale, null);

    const verifyEv1 = { sender: wc1, senderFrame: wc1.mainFrame, returnValue: null };
    verifyFn(verifyEv1);
    assert.equal(verifyEv1.returnValue.ok, true);
    const claimEv1 = { sender: wc1, senderFrame: wc1.mainFrame, returnValue: null };
    claimFn(claimEv1, cfg1.claimNonce);
    assert.equal(claimEv1.returnValue.ok, true);

    // Invalid payload / unverified docGenId rejected
    assert.equal((await setLocaleHandler({ sender: wc1, senderFrame: wc1.mainFrame }, null)).ok, false);
    assert.equal(
      (await setLocaleHandler({ sender: wc1, senderFrame: wc1.mainFrame }, { docGenId: 99999, locale: 'ko' })).ok,
      false
    );

    // Valid setHostLocale IPC from wc1 persists to disk & broadcasts to wc2 (excluding wc1)
    const setRes = await setLocaleHandler(
      { sender: wc1, senderFrame: wc1.mainFrame },
      { docGenId: cfg1.docGenId, locale: 'ko' }
    );
    assert.equal(setRes.ok, true);
    assert.equal(setRes.hostLocale, 'ko');
    assert.equal(ctrl1.getHostLocale(), 'ko');
    assert.equal(fs.existsSync(hostPrefsPath), true);

    for (
      let i = 0;
      i < 300 && !wc2.executed.some((c) => c.includes('setHostLocale("ko"') && c.includes('persist: false'));
      i += 1
    ) {
      await new Promise((r) => setTimeout(r, 10));
    }
    const wc2Push = wc2.executed.find((c) => c.includes('setHostLocale("ko"') && c.includes('persist: false'));
    assert.ok(wc2Push, 'peer window wc2 must receive cross-window locale push with persist:false');
    const wc1Push = wc1.executed.find((c) => c.includes('setHostLocale("ko"'));
    assert.equal(wc1Push, undefined, 'originating window wc1 must not receive duplicate push');

    await ctrl1.dispose();
    ctrl1 = null;

    // Session 2: Simulate full Antigravity restart on a BRAND-NEW ephemeral port 58999
    const el2 = makeMockElectron();
    ctrl2 = createHostRuntimeController(
      {
        profile,
        addonsDir,
        pluginsRootDir: pluginsDir,
        trustPolicyPath,
        hostPrefsPath,
        preloadBridgePath: preloadPath,
        kernelBundleSource: '/* test-kernel */',
        strictTrustPolicy: true,
      },
      { electron: { app: el2.app, ipcMain: el2.ipcMain, session: el2.session }, app: el2.app }
    );
    ctrl2.start();
    await new Promise((r) => setTimeout(r, 20));
    const wc3 = makeMockWebContents(201, 'https://127.0.0.1:58999/index.html');
    wc3.session = el2.session.defaultSession;
    ctrl2.attachWebContents(wc3);
    wc3.emit('dom-ready');
    for (
      let i = 0;
      i < 300 && !wc3.executed.some((c) => c.includes('__addonHostKernel.boot(__CFG)'));
      i += 1
    ) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const wc3Boot = wc3.executed.find((c) => c.includes('__addonHostKernel.boot(__CFG)'));
    assert.ok(wc3Boot);
    const cfgMatch3 = wc3Boot.match(/const __CFG = (\{.*?\});/s);
    const cfg3 = JSON.parse(cfgMatch3[1]);
    assert.equal(cfg3.hostLocale, 'ko', 'restarted window on new random port must boot directly with persisted hostLocale="ko"');
  } finally {
    if (ctrl1) await ctrl1.dispose();
    if (ctrl2) await ctrl2.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
