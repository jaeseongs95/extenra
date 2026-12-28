'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  normalizeManifest,
  validateAddonManifest,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeVerifiedMainHookBundle,
  loadVerifiedMainHookModule,
  readVerifiedRendererBundle,
  sha256Hex,
  createPortalArbiter,
  ANTIGRAVITY_HOST_PROFILE,
} = require('./v2-runtime-and-trust.helpers');
veridgerKind('UNIT');

test('TC-V2-001: normalizeManifest rejects v1/v2/v3 and enforces v4 Shadow DOM default & document-transform shadow:false', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0031', () => {
  assert.throws(
    () =>
      normalizeManifest({
        schemaVersion: 1,
        pluginId: 'legacy-bar',
        displayName: 'Legacy Bar',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js', mainHookScript: null },
        uiSlots: [{ slot: 'status-bar', slotId: 'legacy.bar' }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
      }),
    /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/
  );
  assert.throws(
    () =>
      normalizeManifest({
        schemaVersion: 2,
        pluginId: 'legacy-v2',
        displayName: 'Legacy V2',
        version: '2.0.0',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js' },
      }),
    /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/
  );
  assert.throws(
    () =>
      normalizeManifest({
        schemaVersion: 3,
        pluginId: 'legacy-v3',
        displayName: 'Legacy V3',
        version: '3.0.0',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js' },
      }),
    /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/
  );

  const v4 = normalizeManifest({
    schemaVersion: 4,
    pluginId: 'modern-panel',
    displayName: 'Modern Panel',
    version: '4.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    uiSlots: [
      { slot: 'overview-pane', slotId: 'modern.panel' },
      { slot: 'document-transform', slotId: 'modern.doc', scope: 'native-host-only', shadow: true },
    ],
    isolation: { noTranslate: true, i18nSelfManaged: true },
  });
  assert.equal(v4.schemaVersion, 4);
  assert.equal(v4.sourceSchemaVersion, 4);
  assert.equal(v4.uiSlots[0].shadow, true, 'v4 UI slots default shadow: true');
  assert.equal(v4.uiSlots[1].shadow, false, 'document-transform MUST always force shadow: false');

  const val = validateAddonManifest({
    schemaVersion: 4,
    pluginId: 'modern-v4-ui',
    displayName: 'Modern V4 UI',
    version: '4.0.0',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    uiSlots: [{ slot: 'overview-pane', slotId: 'modern-v4-ui.pane', anchor: 'overview-pane', shadow: true }],
    isolation: { noTranslate: true, i18nSelfManaged: true },
    loadOrder: 10,
  });
  assert.equal(val.ok, true);
  assert.equal(val.requiresTrustApproval, false);
}));

test('TC-V2-002: TrustVerifier materialized CJS loader enforces snapshot keys, hash pins, symlinks, and unapproved denial and supports circular relative requires', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0032', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0512'], () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-trust-'));
  try {
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const manifest = {
      schemaVersion: 4,
      pluginId: 'trusted-mod',
      displayName: 'Trusted Mod',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererBundle: bundleSpec, mainHookScript: 'main.js' },
      isolation: { noTranslate: true, i18nSelfManaged: true },
    };

    // 1) Circular relative requires work cleanly inside memory-backed CJS loader
    const circDir = path.join(dir, 'circ');
    fs.mkdirSync(path.join(circDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(circDir, 'a.js'), `exports.step = 'A'; exports.b = require('./b');\n`, 'utf8');
    fs.writeFileSync(path.join(circDir, 'b.js'), `exports.step = 'B'; exports.aStep = require('./a').step;\n`, 'utf8');
    fs.writeFileSync(path.join(circDir, 'main.js'), `const a = require('./a'); exports.val = a.step + ':' + a.b.step + ':' + a.b.aStep;\n`, 'utf8');
    fs.writeFileSync(path.join(circDir, 'src', 'index.js'), `module.exports = function activate() {};\n`, 'utf8');

    const snap = snapshotPluginBundleInMemory(circDir);
    const rendererSnap = snapshotRendererBundleInMemory(circDir, bundleSpec, { mainHookScript: 'main.js' });
    const approvedPolicy = {
      schemaVersion: 2,
      approved: {
        'trusted-mod': {
          pluginId: 'trusted-mod',
          version: '1.0.0',
          rendererMode: 'bundle',
          rendererBundleSha256: rendererSnap.bundleSha256,
          mainHookBundleSha256: snap.bundleSha256,
        },
      },
    };

    // Unapproved policy fails closed (Default-Deny)
    const denied = loadVerifiedMainHookModule(path.join(circDir, 'main.js'), circDir, manifest, { schemaVersion: 2, approved: {} });
    assert.equal(denied.ok, false);
    assert.equal(denied.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    // Approved circular CJS module loads cleanly from verified private temp dir and cleans up
    const okLoad = loadVerifiedMainHookModule(path.join(circDir, 'main.js'), circDir, manifest, approvedPolicy);
    assert.equal(okLoad.ok, true);
    assert.equal(okLoad.exports.val, 'A:B:A');
    if (typeof okLoad.cleanup === 'function') okLoad.cleanup();

    // Tamper src/index.js after approval -> single-snapshot renderer bundle SHA-256 rejects
    fs.writeFileSync(path.join(circDir, 'src', 'index.js'), `module.exports = function activate() { /* tampered */ };\n`, 'utf8');
    const tamperedR = readVerifiedRendererBundle(circDir, manifest, approvedPolicy);
    assert.equal(tamperedR.ok, false);
    assert.equal(tamperedR.reason, 'ERR_TRUST_POLICY_RENDERER_SHA_MISMATCH');

    // 2) Materialized snapshot key validation and buffer tamper rejection (no node:vm sandbox)
    const badSnapshotKeys = [
      '/etc/passwd.js',
      'C:/Windows/win.ini.js',
      'sub\\escape.js',
      '../outside.js',
      'sub/../../outside.js',
      'bad\0name.js',
      'sub/mod.mjs',
    ];
    for (const badKey of badSnapshotKeys) {
      const fakeBuf = Buffer.from('module.exports = 1;\n', 'utf8');
      const badSnap = {
        files: new Map([[badKey, { buf: fakeBuf, sha256: sha256Hex(fakeBuf) }]]),
      };
      assert.throws(() => executeVerifiedMainHookBundle(badSnap, badKey), /ERR_MAIN_HOOK_INVALID_SNAPSHOT_KEY/);
    }
    const tamperedBuf = Buffer.from('module.exports = 2;\n', 'utf8');
    const tamperedSnap = {
      files: new Map([['main.js', { buf: tamperedBuf, sha256: '0'.repeat(64) }]]),
    };
    assert.throws(() => executeVerifiedMainHookBundle(tamperedSnap, 'main.js'), /ERR_MAIN_HOOK_SNAPSHOT_HASH_MISMATCH/);

    // 3) Symlink/junction inside plugin bundle -> rejected by snapshotPluginBundleInMemory
    const symDir = path.join(dir, 'sym-plugin');
    const outsideDir = path.join(dir, 'outside-secret-dir');
    fs.mkdirSync(symDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(outsideDir, 'secret.js'), 'exports.x = 1;\n', 'utf8');
    fs.symlinkSync(outsideDir, path.join(symDir, 'escape-dir'), 'junction');
    assert.throws(() => snapshotPluginBundleInMemory(symDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-V2-003: PortalArbiter enforces 4-state truth table, degraded-local mode, and destroyed webContents cleanup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0033', async () => {
  const nativeCalls = [];
  const handlers = new Map();
  const fakeIpcMain = {
    handle(ch, fn) {
      handlers.set(ch, fn);
    },
    removeHandler(ch) {
      handlers.delete(ch);
    },
  };

  const arbiter = createPortalArbiter({
    ipcMain: fakeIpcMain,
    portalBridge: ANTIGRAVITY_HOST_PROFILE.portalBridge,
  });
  arbiter.install();

  // Before native host registers handler -> ARMED (and claim degrades cleanly to PORTAL_ARBITER_DEGRADED_LOCAL)
  assert.equal(arbiter.getStatus().mode, 'ARMED');
  const degradedRes = await arbiter.setPluginClaim({ id: 999, isDestroyed: () => false }, 'pre-host', true);
  assert.equal(degradedRes.mode, 'PORTAL_ARBITER_DEGRADED_LOCAL');
  assert.equal(arbiter.getStatus().mode, 'PORTAL_ARBITER_DEGRADED_LOCAL');

  // Native host registers handler AFTER arbiter.install() (pre-L339)
  fakeIpcMain.handle('wcv:set-portal-overlay-open', (ev, open) => {
    nativeCalls.push({ wcId: ev.sender.id, open: Boolean(open) });
    return { ok: true };
  });
  assert.equal(arbiter.getStatus().mode, 'ACTIVE_ARBITER');

  const wcListeners = new Map();
  const fakeSender = {
    id: 42,
    mainFrame: { id: 1 },
    isDestroyed: () => false,
    on(ev, fn) {
      wcListeners.set(ev, fn);
    },
    once(ev, fn) {
      wcListeners.set(ev, fn);
    },
  };
  arbiter.attachWebContentsLifecycle(fakeSender);

  const wrappedNative = handlers.get('wcv:set-portal-overlay-open');
  // 1) (F, 0) -> (T, 0): native opens -> effective true
  await wrappedNative({ sender: fakeSender }, true);
  assert.equal(nativeCalls[nativeCalls.length - 1].open, true);

  // 2) (T, 0) -> (T, 1): plugin claims -> effective stays true (no redundant false)
  const r2 = await arbiter.setPluginClaim(fakeSender, 'modal-1', true);
  assert.equal(r2.effective, true);

  // 3) (T, 1) -> (F, 1): native tries to close while plugin claim active -> effective STAYS true!
  await wrappedNative({ sender: fakeSender }, false);
  assert.equal(nativeCalls[nativeCalls.length - 1].open, true, 'Native close MUST keep overlay open while plugin claim active');

  // 4) (F, 1) -> (F, 0): plugin releases -> effective transitions to false!
  const r4 = await arbiter.setPluginClaim(fakeSender, 'modal-1', false);
  assert.equal(r4.effective, false);
  assert.equal(nativeCalls[nativeCalls.length - 1].open, false);

  // 5) Destroyed webContents cleans up active state without throwing
  await arbiter.setPluginClaim(fakeSender, 'modal-2', true);
  const beforeDestroy = arbiter.getStatus().activeWindows;
  assert.ok(beforeDestroy >= 1);
  wcListeners.get('destroyed')();
  assert.equal(arbiter.getStatus().activeWindows, beforeDestroy - 1);

  arbiter.dispose();
}));
