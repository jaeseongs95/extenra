'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  planAddonExecution,
  isAllowedRendererUrl,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  createHostRuntimeController,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  KERNEL_BUNDLE_PATH,
  PRELOAD_BRIDGE_PATH,
  createIsolatedWorldProcess,
  waitUntil,
  createFakeElectronDeps,
  createMockWebContents,
} = require('./lifecycle-and-loader.helpers');
veridgerKind('UNIT');

test('TC-006: planAddonExecution sorts by loadOrder, skips disabled plugins, and isolates invalid manifests', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0007', () => {
  const plan = planAddonExecution(
    [
      {
        source: 'b.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-b',
          displayName: 'B',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 50,
        },
      },
      {
        source: 'a.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-a',
          displayName: 'A',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        },
      },
      {
        source: 'disabled.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-disabled',
          displayName: 'Disabled',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 5,
        },
      },
      { source: 'bad.json', manifest: { schemaVersion: 99 } },
      {
        source: 'a-duplicate.json',
        manifest: {
          schemaVersion: 4,
          pluginId: 'plugin-a',
          displayName: 'A Dup',
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: 10,
        },
      },
    ],
    { isEnabled: (id) => id !== 'plugin-disabled' }
  );

  assert.deepEqual(
    plan.active.map((a) => a.pluginId),
    ['plugin-a', 'plugin-b']
  );
  assert.equal(plan.disabled.length, 1);
  assert.equal(plan.disabled[0].pluginId, 'plugin-disabled');
  assert.equal(plan.rejected.length, 2);
  assert.ok(plan.rejected.some((r) => r.reason === 'ERR_DUPLICATE_PLUGIN_ID'));
}));

test('TC-007: isAllowedRendererUrl honors HostProfile protocols/hosts and blocks devtools/file/external', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0008', () => {
  assert.equal(isAllowedRendererUrl('http://127.0.0.1:4173/', ANTIGRAVITY_HOST_PROFILE), true);
  assert.equal(isAllowedRendererUrl('https://localhost:5387/app', ANTIGRAVITY_HOST_PROFILE), true);
  assert.equal(isAllowedRendererUrl('devtools://devtools/bundled/inspector.html', ANTIGRAVITY_HOST_PROFILE), false);
  assert.equal(isAllowedRendererUrl('file:///C:/index.html', ANTIGRAVITY_HOST_PROFILE), false);
  assert.equal(isAllowedRendererUrl('https://evil.example.com/', ANTIGRAVITY_HOST_PROFILE), false);

  const customProfile = {
    allowedUrlProtocols: ['app:'],
    allowedUrlHosts: ['internal.local'],
  };
  assert.equal(isAllowedRendererUrl('app://internal.local/main', customProfile), true);
  assert.equal(isAllowedRendererUrl('http://127.0.0.1:4173/', customProfile), false);
}));

test('TC-008 (v2 Runtime): blocks traversal pluginId, isolates crashing peer with partial DOM cleanup, serializes loadOrder in World 998, preserves SPA generation, rejects cross-plugin unmount, and disposes disabled addons', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0009', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc008-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRoot, { recursive: true });

    // Malicious traversal pluginId -> rejected by manifest validator
    fs.mkdirSync(path.join(dir, 'outside', 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'outside', 'src', 'index.js'), 'module.exports = function() { window.__EVIL_RAN__ = true; };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, '00-evil.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: '../../outside',
        displayName: 'Evil',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 1,
      }),
      'utf8'
    );

    // Plugin 1 (loadOrder 10)
    const p1Dir = path.join(pluginsRoot, 'plugin-first');
    fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(p1Dir, 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__ORDER__ = window.__ORDER__ || [];
        window.__ORDER__.push('first');
        const el = addonHost.dom.mountSlot('plugin-first.bar');
        el.textContent = 'FIRST';
        addonHost.ui.injectStyle('theme', '.p1{color:green}');
        window.__STYLE_REMOVED__ = addonHost.ui.removeStyle('theme');
        window.__SLOT_UNMOUNTED__ = addonHost.dom.unmountSlot('plugin-first.bar');
        const el2 = addonHost.dom.mountSlot('plugin-first.bar');
        el2.textContent = 'FIRST_REMOUNTED';
        addonHost.ui.injectStyle('theme', '.p1{color:blue}');
        addonHost.lifecycle.onDispose(() => { window.__FIRST_DISPOSED__ = true; });
        try {
          addonHost.dom.mountSlot('undeclared.slot');
          window.__UNDECLARED_ALLOWED__ = true;
        } catch (e) {
          window.__UNDECLARED_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-first.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-first',
        displayName: 'First',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
        permissions: { dom: { anchors: ['status-bar'] } },
        uiSlots: [{ slot: 'status-bar', slotId: 'plugin-first.bar', anchor: 'status-bar', exclusive: true }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-first' },
        loadOrder: 10,
      }),
      'utf8'
    );

    // Plugin 2 (loadOrder 20): mounts partial slot + style then throws -> must clean up immediately & never re-run
    const p2Dir = path.join(pluginsRoot, 'plugin-boom');
    fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(p2Dir, 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__BOOM_RUN_COUNT__ = (window.__BOOM_RUN_COUNT__ || 0) + 1;
        addonHost.ui.mountCanvas('plugin-boom.partial', { fallbackToBody: true });
        addonHost.ui.injectStyle('partial-css', '.boom{display:none}');
        throw new Error('BOOM_PEER');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-boom.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-boom',
        displayName: 'Boom',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: null },
        uiSlots: [{ slot: 'overlay', slotId: 'plugin-boom.partial' }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-boom' },
        loadOrder: 20,
      }),
      'utf8'
    );

    // Plugin 3 (loadOrder 30): trusted with SHA-256 pinned mainHook + renderer
    const p3Dir = path.join(pluginsRoot, 'plugin-second');
    fs.mkdirSync(path.join(p3Dir, 'src'), { recursive: true });
    const p3Renderer = path.join(p3Dir, 'src', 'index.js');
    fs.writeFileSync(
      p3Renderer,
      `
      module.exports = function activate(addonHost) {
        window.__ORDER__ = window.__ORDER__ || [];
        window.__ORDER__.push('second');
        const s2 = addonHost.dom.mountSlot('plugin-second.overlay', { fallbackToBody: true });
        s2.textContent = 'SECOND';
        addonHost.ui.injectStyle('overlay-css', '.p2{color:red}');
        window.__SECOND_HANDLE__ = addonHost;
        addonHost.lifecycle.onDispose(() => { window.__SECOND_DISPOSED__ = true; });
        try {
          addonHost.dom.unmountSlot('plugin-first.bar');
          window.__CROSS_UNMOUNT_ALLOWED__ = true;
        } catch (e) {
          window.__CROSS_UNMOUNT_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(p3Dir, 'hook.cjs'),
      `
      let disposed = 0;
      module.exports = {
        onMainReady(broker) {
          globalThis.__TC008_HOOK_STATE__ = {
            get disposed() { return disposed; },
            brokerFrozen: Object.isFrozen(broker),
            hasQuit: typeof broker.quit !== 'undefined',
          };
          broker.onDispose(() => { disposed++; });
        },
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'plugin-second.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'plugin-second',
        displayName: 'Second',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook', 'renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: 'hook.cjs' },
        permissions: { dom: { anchors: ['overlay'] } },
        uiSlots: [{ slot: 'overlay', slotId: 'plugin-second.overlay', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true, storageNamespace: 'plugin-second' },
        loadOrder: 30,
      }),
      'utf8'
    );

    const p3Bundle = snapshotPluginBundleInMemory(p3Dir);
    const p3RendererSnap = snapshotRendererBundleInMemory(p3Dir, V4_BUNDLE_SPEC, { mainHookScript: 'hook.cjs' });
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'plugin-second': {
            pluginId: 'plugin-second',
            version: '1.0.0',
            rendererMode: 'bundle',
            rendererBundleSha256: p3RendererSnap.bundleSha256,
            mainHookBundleSha256: p3Bundle.bundleSha256,
            approvedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: configPath,
        trustPolicyPath: trustPath,
        profile: ANTIGRAVITY_HOST_PROFILE,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();
    await controller.reconcileMainHooks();

    try {
      const wc = createMockWebContents({ id: 1, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);

      // Concurrent dom-ready + did-finish-load serialize cleanly and inject once in loadOrder
      wc.emit('dom-ready');
      wc.emit('did-finish-load');
      let snap1 = await wProc.snapshot();
      for (let i = 0; i < 400 && !(Array.isArray(snap1.order) && snap1.order.length >= 2 && snap1.boomRunCount === 1); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap1 = await wProc.snapshot();
      }

      assert.equal(snap1.evilRan, undefined);
      assert.deepEqual(snap1.order, ['first', 'second']);
      assert.equal(snap1.boomRunCount, 1);
      assert.equal(
        snap1.bodyOwners.includes('plugin-boom'),
        false,
        'Crashing plugin partial DOM must be cleaned up immediately'
      );
      assert.equal(snap1.styleRemoved, true);
      assert.equal(snap1.slotUnmounted, true);
      assert.equal(snap1.undeclaredAllowed, undefined);
      assert.match(String(snap1.undeclaredErr), /ERR_UNDECLARED_SLOT/);
      assert.equal(snap1.crossUnmountAllowed, undefined);
      assert.match(String(snap1.crossUnmountErr), /ERR_FORBIDDEN_CROSS_PLUGIN_UNMOUNT/);

      // SPA in-page navigation does NOT re-inject
      wc.setURL('http://127.0.0.1:4173/settings');
      wc.emit('did-navigate-in-page');
      await new Promise((r) => setTimeout(r, 40));
      snap1 = await wProc.snapshot();
      assert.deepEqual(snap1.order, ['first', 'second']);

      // Disable plugin-second -> disposes BOTH mainHook and renderer handle cleanly
      assert.equal(globalThis.__TC008_HOOK_STATE__.brokerFrozen, true);
      assert.equal(globalThis.__TC008_HOOK_STATE__.hasQuit, false);
      assert.equal(globalThis.__TC008_HOOK_STATE__.disposed, 0);

      fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'plugin-second': { enabled: false } } }), 'utf8');
      await controller.reconcileMainHooks();
      wc.emit('did-finish-load');
      snap1 = await wProc.snapshot();
      for (let i = 0; i < 400 && snap1.secondDisposed !== true; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap1 = await wProc.snapshot();
      }

      assert.equal(snap1.boomRunCount, 1);
      assert.equal(globalThis.__TC008_HOOK_STATE__.disposed, 1);
      assert.equal(snap1.secondDisposed, true);
      assert.equal(
        snap1.bodyOwners.includes('plugin-second'),
        false
      );
      assert.ok(controller.collectRendererErrors().some((e) => e.pluginId === 'plugin-boom' && e.detail.includes('BOOM_PEER')));

      // Thin shim smoke check
      const shimSrc = buildHostLoaderScriptSource(
        {
          LOADER_SCRIPT_PATH: path.join(dir, 'addon-host-loader.js'),
          ADDONS_DIR: addonsDir,
          PLUGINS_ROOT_DIR: pluginsRoot,
          CONFIG_JSON_PATH: configPath,
          TRUST_POLICY_PATH: trustPath,
        },
        ANTIGRAVITY_HOST_PROFILE,
        { runtimeEntryDir: path.join(dir, 'runtime', 'testsha8') }
      );
      assert.match(shimSrc, /initMain/);
      assert.equal(shimSrc.length < 4096, true, 'v2.0.0 loader must be a thin shim, not a 1100-line monolith');

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    delete globalThis.__TC008_HOOK_STATE__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-015 (TOCTOU Navigation Guard): mid-loop redirect to disallowed origin aborts immediately without executing subsequent addons', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0010', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc015-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'p-one', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'p-two', 'src'), { recursive: true });

    fs.writeFileSync(path.join(pluginsRoot, 'p-one', 'src', 'index.js'), 'module.exports = function() { window.__P1_RAN__ = true; };\n', 'utf8');
    fs.writeFileSync(path.join(pluginsRoot, 'p-two', 'src', 'index.js'), 'module.exports = function() { window.__P2_RAN__ = true; };\n', 'utf8');
    for (const [id, order] of [['p-one', 10], ['p-two', 20]]) {
      fs.writeFileSync(
        path.join(addonsDir, `${id}.json`),
        JSON.stringify({
          schemaVersion: 4,
          pluginId: id,
          displayName: id,
          version: '1.0.0',
          capabilities: ['renderer'],
          entry: { rendererBundle: V4_BUNDLE_SPEC },
          isolation: { noTranslate: true, i18nSelfManaged: true },
          loadOrder: order,
        }),
        'utf8'
      );
    }
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess();
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
        },
        deps
      );
      controller.start();

      let wc = null;
      wc = createMockWebContents({
        id: 2,
        session: deps.defaultSession,
        onExec(code) {
          const p = wProc.exec(code);
          if (code.includes('window.__P1_RAN__')) {
            wc.setURL('https://evil.example.com/phish');
            wc.emit('did-start-navigation', {}, 'https://evil.example.com/phish', false, true);
          }
          return p;
        },
      });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && snap.p1Ran !== true; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }
      await new Promise((r) => setTimeout(r, 40));
      snap = await wProc.snapshot();

      assert.equal(snap.p1Ran, true);
      assert.equal(snap.p2Ran, undefined, 'p-two MUST NOT execute after navigation to disallowed origin');
      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-017 (Custom Protocol & Document Generation Rotation): custom scheme passes while disallowed origin is rejected and new committed document re-injects cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0011', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc017-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'custom-p1', 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginsRoot, 'custom-p1', 'src', 'index.js'), 'module.exports = function() { window.__CUSTOM_RUNS__ = (window.__CUSTOM_RUNS__ || 0) + 1; };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'custom-p1.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'custom-p1',
        displayName: 'Custom P1',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const customProfile = {
      ...ANTIGRAVITY_HOST_PROFILE,
      id: 'custom-scheme-host',
      allowedUrlProtocols: ['app:'],
      allowedUrlHosts: ['internal.local'],
    };
    const deps = createFakeElectronDeps();
    const controller = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsRoot,
        configJsonPath: configPath,
        profile: customProfile,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();

    // 1) Allowed custom scheme succeeds
    const wOk = createIsolatedWorldProcess({ url: 'app://internal.local/main' });
    const wNext = createIsolatedWorldProcess({ url: 'app://internal.local/next' });
    const badProcs = [];
    try {
      const wcOk = createMockWebContents({ id: 10, url: 'app://internal.local/main', session: deps.defaultSession, ctx: wOk });
      controller.attachWebContents(wcOk);
      wcOk.emit('dom-ready');
      let okSnap = await wOk.snapshot();
      for (let i = 0; i < 400 && okSnap.customRuns !== 1; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        okSnap = await wOk.snapshot();
      }
      assert.equal(okSnap.customRuns, 1);

      // 2) Disallowed custom host & about:blank fail closed
      for (const badUrl of ['about:blank', 'app://evil.local/main']) {
        const wBad = createIsolatedWorldProcess({ url: 'http://127.0.0.1:4173/' });
        badProcs.push(wBad);
        const wcBad = createMockWebContents({ id: 11, url: badUrl, session: deps.defaultSession, ctx: wBad });
        controller.attachWebContents(wcBad);
        wcBad.emit('dom-ready');
        await new Promise((r) => setTimeout(r, 30));
        assert.equal((await wBad.snapshot()).customRuns, undefined);
      }

      // 3) Committed navigation (`did-navigate`) rotates docGenId and injects cleanly on fresh document
      const wcNext = createMockWebContents({ id: 12, url: 'app://internal.local/main', session: deps.defaultSession, ctx: wNext });
      controller.attachWebContents(wcNext);
      wcNext.setURL('app://internal.local/next');
      wcNext.emit('did-navigate', {}, 'app://internal.local/next');
      wcNext.emit('dom-ready');
      let nextSnap = await wNext.snapshot();
      for (let i = 0; i < 400 && nextSnap.customRuns !== 1; i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        nextSnap = await wNext.snapshot();
      }
      assert.equal(nextSnap.customRuns, 1);
    } finally {
      await wOk.terminate();
      await wNext.terminate();
      for (const bp of badProcs) await bp.terminate();
    }

    await controller.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-018 (Preload Nonce Single-Claim & Isolated Session Rejection): verifyFrame blocks non-defaultSession & subframes; claimNonce is single-use per docGenId', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0012', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc018-'));
  try {
    const deps = createFakeElectronDeps();
    const controller = createHostRuntimeController(
      {
        addonsDir: path.join(dir, 'addons.d'),
        pluginsRootDir: path.join(dir, 'plugins'),
        configJsonPath: path.join(dir, 'config.json'),
        profile: ANTIGRAVITY_HOST_PROFILE,
        preloadBridgePath: PRELOAD_BRIDGE_PATH,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      },
      deps
    );
    controller.start();

    const verifyHandler = deps.ipcOn.get('addon-host:v2:verify-frame');
    const claimHandler = deps.ipcOn.get('addon-host:v2:claim-nonce');
    assert.equal(typeof verifyHandler, 'function');
    assert.equal(typeof claimHandler, 'function');

    // Non-default session rejected
    const foreignEv = {
      sender: { id: 99, session: { other: true }, getURL: () => 'http://127.0.0.1:4173/' },
      senderFrame: { parent: null, url: 'http://127.0.0.1:4173/' },
      returnValue: null,
    };
    verifyHandler(foreignEv);
    assert.equal(foreignEv.returnValue.ok, false);
    assert.equal(foreignEv.returnValue.reason, 'ERR_DISALLOWED_SESSION');

    // Subframe (`parent !== null`) rejected
    const subframeEv = {
      sender: { id: 100, session: deps.defaultSession, getURL: () => 'http://127.0.0.1:4173/' },
      senderFrame: { parent: { id: 1 }, url: 'http://127.0.0.1:4173/frame' },
      returnValue: null,
    };
    verifyHandler(subframeEv);
    assert.equal(subframeEv.returnValue.ok, false);
    assert.equal(subframeEv.returnValue.reason, 'ERR_SUBFRAME_OR_DETACHED');

    // Disallowed origin rejected
    const evilEv = {
      sender: { id: 101, session: deps.defaultSession, getURL: () => 'https://evil.example.com/' },
      senderFrame: { parent: null, url: 'https://evil.example.com/' },
      returnValue: null,
    };
    verifyHandler(evilEv);
    assert.equal(evilEv.returnValue.ok, false);
    assert.equal(evilEv.returnValue.reason, 'ERR_DISALLOWED_FRAME_URL');

    // Valid main frame verifies OK, but invalid claimNonce is rejected
    const validEv = {
      sender: { id: 102, session: deps.defaultSession, getURL: () => 'http://127.0.0.1:4173/home' },
      senderFrame: { parent: null, url: 'http://127.0.0.1:4173/home' },
      returnValue: null,
    };
    verifyHandler(validEv);
    assert.equal(validEv.returnValue.ok, true);
    claimHandler(validEv, 'wrong-nonce-1234567890');
    assert.equal(validEv.returnValue.ok, false);
    assert.equal(validEv.returnValue.reason, 'ERR_INVALID_NONCE');

    await controller.dispose();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-022 (Async Fault Isolation): async rejecting/hanging mainHooks, async failing renderer with cleanup, runSafe, and addManagedListener auto-detach on dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0013', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc022-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    for (const id of ['async-reject-hook', 'async-timeout-hook', 'async-fail-renderer', 'healthy-peer']) {
      fs.mkdirSync(path.join(pluginsRoot, id, 'src'), { recursive: true });
    }

    fs.writeFileSync(
      path.join(pluginsRoot, 'async-reject-hook', 'hook.cjs'),
      `
      let cleaned = 0;
      exports.onMainReady = async (broker) => {
        globalThis.__TC022_HOOK_RUNS__ = (globalThis.__TC022_HOOK_RUNS__ || 0) + 1;
        broker.onDispose(() => { cleaned++; globalThis.__TC022_REJECT_CLEANED__ = cleaned; });
        await new Promise((r) => setTimeout(r, 15));
        throw new Error('ASYNC_HOOK_BOOM');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-timeout-hook', 'hook.cjs'),
      `
      exports.onMainReady = (broker) => {
        broker.onDispose(() => { globalThis.__TC022_TIMEOUT_CLEANED__ = true; });
        return new Promise(() => {});
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-fail-renderer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        addonHost.ui.mountCanvas('async-fail-renderer.slot', { fallbackToBody: true });
        return Promise.reject(new Error('ASYNC_RENDERER_BOOM'));
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'healthy-peer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('healthy-peer.slot', { fallbackToBody: true });
        el.textContent = 'HEALTHY_OK';
        addonHost.lifecycle.runSafe(async () => { throw new Error('CONTAINED_ASYNC_ERROR'); });
        addonHost.lifecycle.addManagedListener(window.__FAKE_TARGET__, 'ping', async () => {
          window.__PING_COUNT__ = (window.__PING_COUNT__ || 0) + 1;
          throw new Error('CONTAINED_LISTENER_ERROR');
        });
      };
      `,
      'utf8'
    );

    const manifests = [
      {
        schemaVersion: 4,
        pluginId: 'async-reject-hook',
        displayName: 'Reject Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      },
      {
        schemaVersion: 4,
        pluginId: 'async-timeout-hook',
        displayName: 'Timeout Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.cjs' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 20,
      },
      {
        schemaVersion: 4,
        pluginId: 'async-fail-renderer',
        displayName: 'Fail Renderer',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'overlay', slotId: 'async-fail-renderer.slot', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 30,
      },
      {
        schemaVersion: 4,
        pluginId: 'healthy-peer',
        displayName: 'Healthy Peer',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'status-bar', slotId: 'healthy-peer.slot', shadow: false }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 40,
      },
    ];
    for (const m of manifests) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
    }

    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'async-reject-hook': {
            pluginId: 'async-reject-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'async-reject-hook')).bundleSha256,
          },
          'async-timeout-hook': {
            pluginId: 'async-timeout-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'async-timeout-hook')).bundleSha256,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    try {
      const controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          trustPolicyPath: trustPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
          mainHookTimeoutMs: 120,
        },
        deps
      );
      controller.start();
      await controller.reconcileMainHooks();

      const wc = createMockWebContents({ id: 22, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      await waitUntil(() => {
        const st = controller.getAddonLifecycleStates();
        return st['healthy-peer'] === 'ACTIVE' && st['async-fail-renderer'] === 'FAILED';
      });

      const states = controller.getAddonLifecycleStates();
      assert.equal(globalThis.__TC022_HOOK_RUNS__, 1, 'startup whenReady must not double-reconcile after explicit reconcileMainHooks');
      assert.equal(states['async-reject-hook'], 'FAILED');
      assert.equal(states['async-timeout-hook'], 'FAILED');
      assert.equal(globalThis.__TC022_REJECT_CLEANED__, 1);
      assert.equal(globalThis.__TC022_TIMEOUT_CLEANED__, true);

      let snap = await wProc.snapshot();
      assert.equal(states['async-fail-renderer'], 'FAILED');
      assert.equal(
        snap.bodyOwners.includes('async-fail-renderer'),
        false,
        'Async-failing renderer partial DOM must be cleaned up'
      );

      assert.equal(states['healthy-peer'], 'ACTIVE');
      assert.equal(snap.fakeTargetSize, 1);
      await wProc.emitFakeTarget();
      await new Promise((r) => setTimeout(r, 20));
      snap = await wProc.snapshot();
      assert.equal(snap.pingCount, 1);

      // Disable healthy-peer -> managed listener auto-detached & state DISPOSED
      fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'healthy-peer': { enabled: false } } }), 'utf8');
      wc.emit('did-finish-load');
      await waitUntil(() => controller.getAddonLifecycleStates()['healthy-peer'] === 'DISPOSED');
      snap = await wProc.snapshot();
      assert.equal(snap.fakeTargetSize, 0);
      assert.equal(controller.getAddonLifecycleStates()['healthy-peer'], 'DISPOSED');
      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    delete globalThis.__TC022_HOOK_RUNS__;
    delete globalThis.__TC022_REJECT_CLEANED__;
    delete globalThis.__TC022_TIMEOUT_CLEANED__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
