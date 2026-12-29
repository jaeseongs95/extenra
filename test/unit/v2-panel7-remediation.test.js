'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  EventEmitter,
  ANTIGRAVITY_HOST_PROFILE,
  createRendererKernel,
  createRendererInjector,
  createHostOriginResolver,
  createPortalArbiter,
  createPreloadRegistrar,
  createStyleManager,
  createSlotManager,
  isElementInsideIgnored,
  snapshotPluginBundleInMemory,
  loadVerifiedMainHookModule,
  readVerifiedRendererBundle,
  createElectronHostLifecyclePort,
  readDistRuntimeBuildInfo,
  createElectronAddonStorePort,
  createElectronTrustPolicyPort,
  installAsarAddonHost,
  createCliApp,
  REPO_ROOT,
  KERNEL_BUNDLE_SRC,
  createIsolatedWorldProcess,
  createMockElement,
  createMockDocAndWin,
  buildMinimalSyntheticAsar,
} = require('./v2-panel7-remediation.helpers');
veridgerKind('UNIT');

test('TC-V2-008a: CSP-safe two-phase staged-handle isolates hostToken from restricted plugin and blocks syntax breakout pre-execution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0026', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-s1-'));
  const worldProc = createIsolatedWorldProcess();
  try {
    const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    // Plugin 1: syntax breakout attempt must be rejected pre-execution by the syntax gate
    const breakoutDir = path.join(dir, 'evil-breakout');
    const breakoutSrc = path.join(breakoutDir, 'src');
    fs.mkdirSync(breakoutSrc, { recursive: true });
    const breakoutEntry = path.join(breakoutSrc, 'index.js');
    fs.writeFileSync(
      breakoutEntry,
      `}); globalThis.__BREAKOUT_RAN__ = true; const __noop = (function() {`,
      'utf8'
    );

    // Plugin 2: valid syntax module attempting Function.prototype.toString leak, handle forge, and staged nonce replay
    const evilDir = path.join(dir, 'evil-restricted');
    const evilSrc = path.join(evilDir, 'src');
    fs.mkdirSync(evilSrc, { recursive: true });
    const evilEntry = path.join(evilSrc, 'index.js');
    fs.writeFileSync(
      evilEntry,
      `
      module.exports = async function activate() {
        async function __leak() {
          const src = String(__leak);
          globalThis.__LEAKED_SRC__ = src;
          try {
            globalThis.__addonHostKernel.createPluginHandle({ pluginId: 'forged', trustLevel: 'trusted', uiSlots: [] }, 'wrong');
            globalThis.__FORGE_OK__ = true;
          } catch (err) {
            globalThis.__FORGE_ERR__ = err.message;
          }
          try {
            globalThis.__addonHostKernel.consumeStagedHandle('rn-1-fake');
          } catch (err2) {
            globalThis.__REPLAY_ERR__ = err2.message;
          }
        }
        await __leak();
      };
      `,
      'utf8'
    );

    const { doc, win } = createMockDocAndWin();
    const fakeSession = { id: 'default' };
    const originResolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => fakeSession,
    });
    const wc = new EventEmitter();
    wc.id = 101;
    wc.session = fakeSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:41234/index.html';
    const executedCodes = [];
    wc.executeJavaScriptInIsolatedWorld = async (_worldId, scripts) => {
      const code = scripts[0].code;
      executedCodes.push(code);
      return await worldProc.exec(code);
    };

    const diags = [];
    const injector = createRendererInjector({
      kernelBundleSource: KERNEL_BUNDLE_SRC,
      originResolver,
      profile: ANTIGRAVITY_HOST_PROFILE,
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
      planProvider: () => ({
        active: [
          {
            pluginId: 'evil-breakout',
            manifest: { schemaVersion: 4, version: '2.0.0', sourceSchemaVersion: 4, entry: { rendererBundle: bundleSpec }, uiSlots: [], isolation: {} },
            resolvedEntries: {
              pluginRootDir: breakoutDir,
              rendererBundleRoot: breakoutSrc,
              rendererBundleEntry: breakoutEntry,
              rendererBundleEntryKey: 'index.js',
            },
            hasDocumentTransformSlot: false,
          },
          {
            pluginId: 'evil-restricted',
            manifest: { schemaVersion: 4, version: '2.0.0', sourceSchemaVersion: 4, entry: { rendererBundle: bundleSpec }, uiSlots: [], isolation: {} },
            resolvedEntries: {
              pluginRootDir: evilDir,
              rendererBundleRoot: evilSrc,
              rendererBundleEntry: evilEntry,
              rendererBundleEntryKey: 'index.js',
            },
            hasDocumentTransformSlot: false,
          },
        ],
      }),
      policyProvider: () => ({ schemaVersion: 2, approved: {} }),
    });

    injector.attachWebContents(wc);
    await injector.scheduleSync(wc);

    const sandbox = await worldProc.snapshot();
    assert.equal(sandbox.__BREAKOUT_RAN__, undefined, 'syntax breakout module MUST be blocked pre-execution');
    assert.ok(
      diags.some((d) => d.code === 'RENDERER_BUNDLE_EMIT_FAILED' && String(d.detail).includes('ERR_BUNDLE_SYNTAX_INVALID')),
      'syntax breakout must emit RENDERER_BUNDLE_EMIT_FAILED with ERR_BUNDLE_SYNTAX_INVALID'
    );

    // Phase 2 script containing plugin code MUST NOT contain the booted hostToken or new Function
    const bootScript = executedCodes[0] || '';
    const tokenMatch = bootScript.match(/"hostToken":"([a-f0-9]+)"/);
    assert.ok(tokenMatch, 'boot script should carry a CSPRNG hostToken');
    const bootedHostToken = tokenMatch[1];

    const pluginExecScript = executedCodes.find((c) => c.includes('__leak'));
    assert.ok(pluginExecScript, 'Phase 2 plugin script should have executed');
    assert.equal(pluginExecScript.includes(bootedHostToken), false, 'Phase 2 script MUST NOT contain hostToken');
    assert.equal(pluginExecScript.includes('new Function'), false, 'Phase 2 script MUST be CSP-safe (no new Function)');
    assert.equal(sandbox.__FORGE_OK__, undefined);
    assert.match(String(sandbox.__FORGE_ERR__), /ERR_FORBIDDEN_HOST_TOKEN/);
    assert.match(String(sandbox.__REPLAY_ERR__), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
    assert.equal(String(sandbox.__LEAKED_SRC__).includes(bootedHostToken), false, 'Function.toString leak MUST NOT reveal hostToken');
    assert.equal(String(sandbox.__LEAKED_SRC__).includes('disposePlugin'), false);

    // Direct kernel unit verification: staged handle nonce is strictly single-use & clearable
    const k = createRendererKernel(doc, win);
    k.boot({ docGenId: 1, hostToken: '0123456789abcdef0123456789abcdef' });
    const st = k.stagePluginHandle({ pluginId: 'p1', trustLevel: 'restricted', uiSlots: [] }, '0123456789abcdef0123456789abcdef');
    assert.equal(st.ok, true);
    const h = k.consumeStagedHandle(st.runNonce);
    assert.equal(h.meta.pluginId, 'p1');
    assert.throws(() => k.consumeStagedHandle(st.runNonce), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
    const st2 = k.stagePluginHandle({ pluginId: 'p2', trustLevel: 'restricted', uiSlots: [] }, '0123456789abcdef0123456789abcdef');
    assert.equal(k.clearStagedHandle(st2.runNonce, '0123456789abcdef0123456789abcdef'), true);
    assert.throws(() => k.consumeStagedHandle(st2.runNonce), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
  } finally {
    await worldProc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-V2-008c: pre-trust mainHook OOM DoS guards + fail-closed verifyClaimedEvent & error cap', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0027', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-s34-'));
  try {
    // S-3a: Unapproved mainHook short-circuits BEFORE touching disk (nonexistent dir would throw if walked)
    const missingRoot = path.join(dir, 'never-walked-dir');
    const unapproved = loadVerifiedMainHookModule(
      path.join(missingRoot, 'hook.cjs'),
      missingRoot,
      { pluginId: 'unapproved-p', trustLevel: 'trusted', capabilities: ['mainHook'] },
      { schemaVersion: 1, approved: {} },
      { strictTrustPolicy: true }
    );
    assert.equal(unapproved.ok, false);
    assert.equal(unapproved.reason, 'ERR_TRUST_POLICY_NOT_APPROVED');

    // S-3b: Oversized file rejected before readFileSync via st.size
    const bigDir = path.join(dir, 'big-plugin');
    const bigSrcDir = path.join(bigDir, 'src');
    fs.mkdirSync(bigSrcDir, { recursive: true });
    const bigFile = path.join(bigSrcDir, 'index.js');
    const fd = fs.openSync(bigFile, 'w');
    fs.ftruncateSync(fd, 9 * 1024 * 1024);
    fs.closeSync(fd);
    assert.throws(() => snapshotPluginBundleInMemory(bigDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);

    // REG: Oversized renderer bundle file rejected by readVerifiedRendererBundle before readFileSync
    const bigRendererCheck = readVerifiedRendererBundle(
      bigDir,
      {
        schemaVersion: 4,
        pluginId: 'big-r',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      },
      { schemaVersion: 2, approved: {} }
    );
    assert.equal(bigRendererCheck.ok, false);
    assert.equal(bigRendererCheck.reason, 'ERR_BUNDLE_SIZE_LIMIT_EXCEEDED');

    // S-3c: Excessive directory count rejected
    const manyDir = path.join(dir, 'many-dirs');
    fs.mkdirSync(manyDir, { recursive: true });
    for (let i = 0; i < 260; i++) {
      fs.mkdirSync(path.join(manyDir, `d-${i}`));
    }
    assert.throws(() => snapshotPluginBundleInMemory(manyDir), /ERR_BUNDLE_DIR_LIMIT_EXCEEDED/);

    // verifyClaimedEvent fails closed on undefined / null / non-integer docGenId
    const ses = { id: 'default' };
    const resolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => ses,
    });
    const mainFrame = { url: 'http://127.0.0.1:41234/app', origin: 'http://127.0.0.1:41234' };
    const ev = { sender: { id: 77, session: ses, mainFrame }, senderFrame: mainFrame };
    const v = resolver.verifyFrameEvent(ev);
    assert.equal(v.ok, true);
    const st = resolver.getState(77);
    assert.equal(resolver.consumeClaimNonce(ev, st.activeNonce).ok, true);

    assert.equal(resolver.verifyClaimedEvent(ev, undefined).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, null).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, String(v.docGenId)).reason, 'ERR_STALE_DOCUMENT_GENERATION');
    assert.equal(resolver.verifyClaimedEvent(ev, v.docGenId).ok, true);

    // recordRendererError truncates detail <= 2048 and pluginId <= 128
    const inj = createRendererInjector({
      kernelBundleSource: '',
      originResolver: resolver,
      planProvider: () => ({ active: [] }),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
    });
    inj.recordRendererError('p'.repeat(500), 'x'.repeat(10000));
    const errs = inj.collectRendererErrors();
    assert.equal(errs[0].pluginId.length, 128);
    assert.equal(errs[0].detail.length, 2048);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-V2-008d: aborted did-start-navigation preserves live bridge/PortalArbiter, same-URL did-navigate rotates, and preload registers before app.on(ready)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0028', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-r14-'));
  try {
    // R-4a: prependOnceListener('ready') runs BEFORE synchronous app.on('ready') window creation
    const fakeApp = new EventEmitter();
    let readyState = false;
    fakeApp.isReady = () => readyState;
    fakeApp.whenReady = () =>
      readyState ? Promise.resolve() : new Promise((resolve) => fakeApp.once('ready', resolve));

    const order = [];
    const fakePreload = path.join(dir, 'preload.cjs');
    fs.writeFileSync(fakePreload, '// preload\n', 'utf8');
    const fakeSession = {
      defaultSession: {
        getPreloadScripts: () => [],
        registerPreloadScript: (spec) => {
          order.push('preload-registered');
          return spec.id;
        },
      },
    };
    const registrar = createPreloadRegistrar({
      app: fakeApp,
      sessionModule: fakeSession,
      preloadPath: fakePreload,
    });
    registrar.ensureRegistered();
    fakeApp.on('ready', () => {
      order.push('host-window-created');
    });
    readyState = true;
    fakeApp.emit('ready');
    assert.deepEqual(order, ['preload-registered', 'host-window-created']);

    // Aborted did-start-navigation keeps bridge + PortalArbiter + SPA reconcile alive; same-URL did-navigate rotates
    const ses = { id: 'default' };
    const resolver = createHostOriginResolver({
      profile: ANTIGRAVITY_HOST_PROFILE,
      getDefaultSession: () => ses,
    });
    const nativeCalls = [];
    const fakeIpc = {
      handle(_ch, fn) {
        this._fn = fn;
      },
      removeHandler() {},
    };
    const arbiter = createPortalArbiter({
      ipcMain: fakeIpc,
      portalBridge: { channel: 'wcv:set-portal-overlay-open' },
    });
    arbiter.install();
    fakeIpc.handle('wcv:set-portal-overlay-open', (_ev, open) => {
      nativeCalls.push(open);
    });

    const worldProc = createIsolatedWorldProcess();
    const wc = new EventEmitter();
    wc.id = 88;
    wc.session = ses;
    wc.mainFrame = { url: 'http://127.0.0.1:41234/page', origin: 'http://127.0.0.1:41234' };
    wc.isDestroyed = () => false;
    wc.getURL = () => wc.mainFrame.url;
    wc.executeJavaScriptInIsolatedWorld = async (_wid, scripts) => worldProc.exec(scripts[0].code);
    try {

    const diags = [];
    const inj = createRendererInjector({
      kernelBundleSource: KERNEL_BUNDLE_SRC,
      originResolver: resolver,
      profile: ANTIGRAVITY_HOST_PROFILE,
      planProvider: () => ({ active: [] }),
      policyProvider: () => ({ schemaVersion: 1, approved: {} }),
      recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
    });
    arbiter.attachWebContentsLifecycle(wc);
    inj.attachWebContents(wc);

    await inj.scheduleSync(wc);
    // R-4b: kernel booted without preload bootstrap -> KERNEL_BOOT_NO_BRIDGE warning emitted
    assert.ok(diags.some((d) => d.code === 'KERNEL_BOOT_NO_BRIDGE'));

    const ev = { sender: wc, senderFrame: wc.mainFrame };
    const stBefore = resolver.getState(wc.id);
    const gen1 = stBefore.docGenId;
    assert.equal(resolver.consumeClaimNonce(ev, stBefore.activeNonce).ok, true);
    arbiter.setPluginClaim(wc, 'modal-1', true);
    assert.deepEqual(nativeCalls, [true]);

    // Simulate pre-commit aborted navigation (e.g., download or HTTP 204): did-start-navigation WITHOUT did-navigate
    wc.emit('did-start-navigation', {}, 'http://127.0.0.1:41234/download.zip', false, true);
    assert.equal(resolver.getState(wc.id).docGenId, gen1, 'aborted nav must NOT rotate docGenId');
    assert.equal(resolver.verifyClaimedEvent(ev, gen1).ok, true, 'live bridge IPC must keep working');
    assert.deepEqual(nativeCalls, [true], 'PortalArbiter must NOT revoke on aborted nav');

    // Subsequent SPA did-navigate-in-page reconcile must NOT fail with ERR_KERNEL_ALREADY_BOOTED
    await inj.scheduleSync(wc);
    assert.equal(
      diags.some((d) => String(d.detail).includes('ERR_KERNEL_ALREADY_BOOTED')),
      false
    );

    // Same-URL reload() fires did-navigate -> MUST unconditionally rotate docGenId and revoke PortalArbiter
    wc.emit('did-navigate', {}, 'http://127.0.0.1:41234/page');
    assert.equal(resolver.getState(wc.id).docGenId, gen1 + 1);
    assert.deepEqual(nativeCalls, [true, false]);
    } finally {
      await worldProc.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-V2-008e: mountSlot isConnected, <a>/<form> ignore-guard & multi-ShadowRoot StyleManager (v5.0.0 without retired modal-portal)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0029', () => {
  const { doc, anchorEl } = createMockDocAndWin();
  const styleManager = createStyleManager(doc);
  const slotManager = createSlotManager(doc, {
    uiAnchors: { live: ['[data-testid="live-anchor"]'] },
    styleManager,
  });

  const restrictedMeta = {
    pluginId: 'p-ui',
    trustLevel: 'restricted',
    uiSlots: [
      { slot: 'page-section', slotId: 'p-ui.sec', anchor: 'live', shadow: true },
      { slot: 'modal', slotId: 'p-ui.mod', shadow: true },
    ],
    isolation: { noTranslate: true },
  };

  // React anchor unmount sets isConnected = false while parentNode stays non-null
  const root1 = slotManager.mountSlot(restrictedMeta, 'p-ui.sec');
  const host1 = anchorEl.children[0];
  assert.ok(host1.shadowRoot);
  host1.isConnected = false; // detached while host1.parentNode === anchorEl!
  const root2 = slotManager.mountSlot(restrictedMeta, 'p-ui.sec');
  assert.notEqual(root2, root1, 'mountSlot must remount when isConnected === false');

  // <a> and <form> elements have `.target` property and MUST NOT be misclassified as Events
  const slotContainer = createMockElement('div');
  slotContainer.setAttribute('data-addon-host-slot', 'p-ui.sec');
  const anchorNode = createMockElement('a');
  anchorNode.target = '_blank';
  const formNode = createMockElement('form');
  formNode.target = '';
  slotContainer.appendChild(anchorNode);
  slotContainer.appendChild(formNode);
  assert.equal(isElementInsideIgnored(anchorNode), true);
  assert.equal(isElementInsideIgnored(formNode), true);

  // R-6d (Ruling 1): Multi-ShadowRoot registration injects into BOTH shadow roots and unregistering one leaves sibling intact
  const h1 = createMockElement('div');
  const sr1 = h1.attachShadow({ mode: 'open' });
  const h2 = createMockElement('div');
  const sr2 = h2.attachShadow({ mode: 'open' });
  styleManager.registerShadowRoot('p-ui', 'p-ui.mod', sr1);
  styleManager.registerShadowRoot('p-ui', 'p-ui.mod', sr2);
  styleManager.injectStyle(restrictedMeta, 'mod-css', '.btn { color: green; }', { slotId: 'p-ui.mod' });
  assert.equal(sr1.children.filter((c) => c.tagName === 'STYLE').length, 1);
  assert.equal(sr2.children.filter((c) => c.tagName === 'STYLE').length, 1);
  styleManager.unregisterShadowRoot('p-ui', 'p-ui.mod', sr1);
  assert.equal(sr2.children.filter((c) => c.tagName === 'STYLE').length, 1, 'sibling shadow style must remain intact');
  styleManager.unregisterShadowRoot('p-ui', 'p-ui.mod', sr2);
}));

test('TC-V2-008f: CI flags, fail-closed dist/runtime, corrupt restage, doctor/status health, zero resources/ write, and docs sync', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0030', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-p7-o15-'));
  try {
    // test/e2e/electron-flags.cjs exports Linux CI Electron flags without requiring electron
    const { CI_ELECTRON_FLAGS } = require('../e2e/electron-flags.cjs');
    assert.ok(Array.isArray(CI_ELECTRON_FLAGS), 'CI_ELECTRON_FLAGS must be exported as an array');
    assert.ok(CI_ELECTRON_FLAGS.includes('--no-sandbox'), 'CI_ELECTRON_FLAGS must include --no-sandbox');
    assert.ok(CI_ELECTRON_FLAGS.includes('--disable-gpu'), 'CI_ELECTRON_FLAGS must include --disable-gpu');
    assert.ok(
      CI_ELECTRON_FLAGS.includes('--disable-dev-shm-usage'),
      'CI_ELECTRON_FLAGS must include --disable-dev-shm-usage'
    );

    const resourcesDir = path.join(dir, 'resources');
    const asarPath = path.join(resourcesDir, 'app.asar');
    const hostDataDir = path.join(dir, 'host-data');
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(pluginsRoot, { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');
    const pureAsarBuf = buildMinimalSyntheticAsar(asarPath, '2.34.0');

    const overrides = {
      HOST_DATA_DIR: hostDataDir,
      ADDONS_DIR: addonsDir,
      PLUGINS_ROOT_DIR: pluginsRoot,
      LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
      ASAR_PATH: asarPath,
      ASAR_LOCK_PATH: path.join(hostDataDir, 'asar.lock'),
      CONFIG_JSON_PATH: configPath,
      BACKUPS_DIR: path.join(hostDataDir, 'backups'),
      TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
      RUNTIME_DIR: path.join(hostDataDir, 'runtime'),
    };

    // O-2a: Missing dist/runtime fails closed with ERR_DIST_RUNTIME_MISSING (zero loader/ASAR mutation)
    const missingDistLifecycle = createElectronHostLifecyclePort({
      distRuntimeDir: path.join(dir, 'nonexistent-dist-runtime'),
    });
    const ctx = missingDistLifecycle.resolveContext(ANTIGRAVITY_HOST_PROFILE, process.env, overrides);
    const failMissing = missingDistLifecycle.installHost(ctx);
    assert.equal(failMissing.ok, false);
    assert.equal(failMissing.reason, 'ERR_DIST_RUNTIME_MISSING');
    assert.equal(fs.existsSync(overrides.LOADER_SCRIPT_PATH), false);
    assert.deepEqual(fs.readFileSync(asarPath), pureAsarBuf);

    // Legacy V1 resources/app.asar.v2.34.0.orig WITHOUT .json migrates with ZERO writes inside vendor resources/
    const legacyOrigPath = path.join(resourcesDir, 'app.asar.v2.34.0.orig');
    fs.writeFileSync(legacyOrigPath, pureAsarBuf);
    const resourcesBefore = fs.readdirSync(resourcesDir).sort();
    const resInst = installAsarAddonHost(ctx.paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(resInst.status, 'INSTALLED');
    const resourcesAfter = fs.readdirSync(resourcesDir).sort();
    assert.deepEqual(resourcesAfter, resourcesBefore, 'must NOT write .orig.json into vendor resources/');
    assert.equal(fs.existsSync(`${legacyOrigPath}.json`), false);
    assert.equal(fs.existsSync(resInst.backupPath), true);
    assert.equal(fs.existsSync(`${resInst.backupPath}.json`), true);

    // Roll back so lifecycle.installHost can run full install + O-2b corrupt runtime re-stage
    fs.writeFileSync(asarPath, pureAsarBuf);
    fs.rmSync(overrides.BACKUPS_DIR, { recursive: true, force: true });
    fs.unlinkSync(legacyOrigPath);

    // O-2b: Pre-existing corrupt/empty runtime/<buildSha8>/ is detected and re-staged cleanly
    const realBuildInfo = readDistRuntimeBuildInfo();
    const corruptRuntimeDir = path.join(overrides.RUNTIME_DIR, realBuildInfo.buildSha8);
    fs.mkdirSync(corruptRuntimeDir, { recursive: true });
    fs.writeFileSync(path.join(corruptRuntimeDir, 'junk.txt'), 'broken', 'utf8');

    const lifecycle = createElectronHostLifecyclePort();
    const instOk = lifecycle.installHost(ctx);
    assert.equal(instOk.ok, true);
    assert.equal(fs.existsSync(path.join(corruptRuntimeDir, 'main', 'init-main.js')), true);
    assert.equal(fs.existsSync(path.join(corruptRuntimeDir, 'junk.txt')), false);

    // getHostStatus & diagnoseHost detect installed loader buildSha8 & missing loader/runtime
    assert.equal(lifecycle.getHostStatus(ctx).installedBuildSha8, realBuildInfo.buildSha8);
    assert.equal(lifecycle.diagnoseHost(ctx).healthy, true);

    // Deleting staged runtime breaks diagnoseHost health
    fs.unlinkSync(path.join(corruptRuntimeDir, 'main', 'init-main.js'));
    const diagBrokenRuntime = lifecycle.diagnoseHost(ctx);
    assert.equal(diagBrokenRuntime.stagedRuntimePresent, false);
    assert.equal(diagBrokenRuntime.healthy, false);

    // Restore staged runtime & test CLI --doctor trustPolicy checks
    fs.copyFileSync(
      path.join(realBuildInfo.distRuntimeDir, 'main', 'init-main.js'),
      path.join(corruptRuntimeDir, 'main', 'init-main.js')
    );
    const store = createElectronAddonStorePort();
    const trustPort = createElectronTrustPolicyPort();
    const cli = createCliApp({
      hostLifecycle: lifecycle,
      addonStore: store,
      trustPolicy: trustPort,
      defaultProfile: ANTIGRAVITY_HOST_PROFILE,
    });

    // Register active trusted plugin without approval -> doctor.healthy === false
    const trustedDir = path.join(pluginsRoot, 'trusted-unapproved');
    fs.mkdirSync(trustedDir, { recursive: true });
    fs.writeFileSync(path.join(trustedDir, 'hook.cjs'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-unapproved.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-unapproved',
        displayName: 'Trusted Unapproved',
        version: '2.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );
    const docUnapproved = cli.buildDoctorReport(overrides);
    assert.equal(docUnapproved.healthy, false);
    assert.deepEqual(docUnapproved.trustPolicy.unapprovedTrustedAddons, ['trusted-unapproved']);

    // Corrupt trust-policy.json -> listApproved preserves reason & doctor.healthy === false
    fs.writeFileSync(overrides.TRUST_POLICY_PATH, '{broken json', 'utf8');
    const listed = trustPort.listApproved(ctx);
    assert.equal(listed.ok, false);
    assert.equal(listed.reason, 'ERR_TRUST_POLICY_READ_FAILED');
    const docCorrupt = cli.buildDoctorReport(overrides);
    assert.equal(docCorrupt.healthy, false);
    assert.equal(docCorrupt.trustPolicy.ok, false);

    // Documentation reflects current architecture & security boundaries accurately without overstated sandbox wording
    const archDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.md'), 'utf8');
    const archDocKo = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'ARCHITECTURE.ko.md'), 'utf8');
    const tcDoc = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'TEST_CASES.md'), 'utf8');
    const readmeEn = fs.readFileSync(path.join(REPO_ROOT, 'README.md'), 'utf8');
    const readmeKo = fs.readFileSync(path.join(REPO_ROOT, 'README.ko.md'), 'utf8');
    const secEn = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.md'), 'utf8');
    const secKo = fs.readFileSync(path.join(REPO_ROOT, 'SECURITY.ko.md'), 'utf8');
    assert.equal(archDoc.includes('main-world fallback'), false);
    assert.match(archDoc, /blocking `require\(\)` of/);
    assert.match(archDocKo, /`require\(\)` 호출을 차단/);
    assert.match(tcDoc, /v5\.0\.0/);
    assert.match(tcDoc, /TC-V2-008/);
    assert.match(readmeEn, /SECURITY\.md/);
    assert.match(readmeKo, /SECURITY\.ko\.md/);
    assert.match(secEn, /security\/advisories\/new/);
    assert.match(secKo, /security\/advisories\/new/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
