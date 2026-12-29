'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  ANTIGRAVITY_HOST_PROFILE,
  createHostRuntimeController,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  KERNEL_BUNDLE_PATH,
  PRELOAD_BRIDGE_PATH,
  createIsolatedWorldProcess,
  createIsolatedWorldWorker,
  createFakeElectronDeps,
  createMockWebContents,
} = require('./lifecycle-and-loader.helpers');
veridgerKind('UI');

test('TC-021 (Option B2 Shadow DOM & CSS Isolation + Trust Policy): v2 mountSlot returns HTMLElement inside ShadowRoot, routes styles into ShadowRoot, blocks dangerous/global CSS for restricted, and gates trusted addons via trust-policy.json', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0005', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc021-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'restricted-ui', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'trusted-transform', 'src'), { recursive: true });

    // 1) Restricted v4 UI addon (default shadow: true -> Option B2 HTMLElement inside ShadowRoot)
    fs.writeFileSync(
      path.join(pluginsRoot, 'restricted-ui', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const rootEl = addonHost.ui.mountCanvas('restricted-ui.panel', { fallbackToBody: true });
        rootEl.style.padding = '4px';
        window.__ROOT_IS_SHADOW_CHILD__ = Boolean(rootEl.getRootNode() && rootEl.getRootNode()._isShadowRoot);
        window.__ROOT_TAG__ = rootEl.tagName;
        const st = addonHost.ui.injectStyle('base', 'body { margin: 0 } .btn, #id { color: red } @media (min-width: 1px) { .m { display: flex } }', { slotId: 'restricted-ui.panel' });
        window.__SCOPED_CSS__ = st.textContent;
        window.__SCOPED_ATTR__ = st.getAttribute('data-addon-host-style-scope');
        window.__STYLE_IN_SHADOW__ = Boolean(st.parentNode && st.parentNode._isShadowRoot);
        const errs = {};
        for (const [k, fn] of [
          ['import', () => addonHost.ui.injectStyle('bad1', '@import url("https://evil.example/x.css");')],
          ['jsUrl', () => addonHost.ui.injectStyle('bad2', '.a{background:url(javascript:alert(1))}')],
          ['expr', () => addonHost.ui.injectStyle('bad3', '.a{width:expression(alert(1))}')],
          ['globalDenied', () => addonHost.ui.injectStyle('bad4', 'body{display:none}', { scope: 'global' })],
        ]) {
          try { fn(); errs[k] = 'ALLOWED'; } catch (e) { errs[k] = e.message; }
        }
        window.__CSS_ERRORS__ = errs;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'restricted-ui.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'restricted-ui',
        displayName: 'Restricted UI',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'overlay', slotId: 'restricted-ui.panel' }],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 10,
      }),
      'utf8'
    );

    // 2) Trusted document-transform addon (approved via SHA-256 in trust-policy.json)
    const transformDir = path.join(pluginsRoot, 'trusted-transform');
    const transformScript = path.join(transformDir, 'src', 'index.js');
    fs.writeFileSync(
      transformScript,
      `
      module.exports = function activate(addonHost) {
        const st = addonHost.ui.injectStyle('overlay', '.cursor-edit { display: block }');
        window.__GLOBAL_CSS__ = st.textContent;
        window.__GLOBAL_SCOPE__ = st.getAttribute('data-addon-host-style-scope');
        try {
          addonHost.ui.injectStyle('bad-global', '@import url("x.css");');
          window.__GLOBAL_IMPORT_ERR__ = 'ALLOWED';
        } catch (e) {
          window.__GLOBAL_IMPORT_ERR__ = e.message;
        }
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-transform.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'trusted-transform',
        displayName: 'Trusted Transform',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [{ slot: 'document-transform', slotId: 'trusted-transform.doc', scope: 'native-host-only' }],
        isolation: { noTranslate: false, i18nSelfManaged: true, respectsNoTranslate: true },
        loadOrder: 20,
      }),
      'utf8'
    );

    const transformSnap = snapshotRendererBundleInMemory(transformDir, V4_BUNDLE_SPEC);
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'trusted-transform': {
            pluginId: 'trusted-transform',
            version: '1.0.0',
            rendererMode: 'bundle',
            rendererBundleSha256: transformSnap.bundleSha256,
            approvedAt: new Date().toISOString(),
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess();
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
        },
        deps
      );
      controller.start();

      const wc = createMockWebContents({ id: 21, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && !(snap.rootIsShadowChild === true && snap.globalScope === 'global'); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }

      assert.equal(snap.rootIsShadowChild, true, 'Option B2: rootEl.getRootNode() must be ShadowRoot');
      assert.equal(snap.rootTag, 'DIV', 'Option B2: returned mountSlot value is inner HTMLElement');
      assert.equal(snap.styleInShadow, true, 'Targeted slotId style routes directly into ShadowRoot');
      assert.equal(snap.scopedAttr, 'owner');
      assert.match(snap.scopedCss, /\[data-addon-host-owner="restricted-ui"\]\s*\{\s*margin: 0\s*\}/);
      assert.equal(snap.cssErrors.import, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.jsUrl, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.expr, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(snap.cssErrors.globalDenied, 'ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN');

      assert.equal(snap.globalScope, 'global');
      assert.match(snap.globalCss, /\.cursor-edit/);
      assert.equal(snap.globalImportErr, 'ERR_UNSAFE_CSS_CONSTRUCT');

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-024 (CSS Bypass Elimination, Global Promise Pollution Immunity, Exec Timeout & Broker Disposed Guard)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0006', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc024-'));
  const unhandledRejections = [];
  const onUnhandled = (reason) => {
    unhandledRejections.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    for (const id of ['css-attacker', 'async-victim-after-poison', 'hanging-addon', 'after-hang-peer', 'slow-dispose-hook']) {
      fs.mkdirSync(path.join(pluginsRoot, id, 'src'), { recursive: true });
    }

    fs.writeFileSync(
      path.join(pluginsRoot, 'css-attacker', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const blocked = {};
        const payloads = [
          ['ownerSibling', '[data-addon-host-owner="css-attacker"] ~ * { color: red }'],
          ['bodySibling', 'body ~ * { color: red }'],
          ['hexImport', '@\\\\69mport url("https://evil.example/x.css");'],
          ['hexJsUrl', '.a { background: url(j\\\\61vascript:alert(1)); }'],
          ['atScope', '@scope (body) { div { color: red } }'],
          ['atProperty', '@property --x { syntax: "*"; inherits: false; }'],
          ['atStarting', '@starting-style { body { opacity: 0 } }'],
          ['atFontFace', '@font-face { font-family: evil; }'],
          ['badStringBody', '.a { content: "\\n} body { color: red } }'],
          ['unclosedString', '.a { content: "unterminated }'],
          ['unbalancedBrace', '.a { color: red'],
          ['strayBrace', '} body { color: red }'],
          ['nestingAmpSibling', '[data-addon-host-owner="css-attacker"] { & ~ * { color: red } }'],
          ['nestingBodyHas', '[data-addon-host-owner="css-attacker"] { body:has(&) { color: red } }'],
        ];
        for (const [k, css] of payloads) {
          try { addonHost.ui.injectStyle('b_' + k, css); blocked[k] = 'ALLOWED'; } catch (e) { blocked[k] = e.message; }
        }
        window.__TC024_CSS_BLOCKED__ = blocked;
        // Pollute World 998 Promise.prototype, constructor, Promise.resolve/reject, and Symbol.species
        Promise.prototype.then = null;
        Promise.prototype.catch = function() { throw new Error('HIJACKED_PROMISE_CATCH'); };
        Promise.prototype.finally = function() { throw new Error('HIJACKED_PROMISE_FINALLY'); };
        Promise.prototype.constructor = function PoisonCtor() { throw new Error('POISON_PROMISE_CTOR'); };
        Promise.resolve = function() { throw new Error('HIJACKED_PROMISE_RESOLVE'); };
        Promise.reject = function() { throw new Error('HIJACKED_PROMISE_REJECT'); };
        Object.defineProperty(Promise, Symbol.species, {
          configurable: true,
          get() { throw new Error('POISON_PROMISE_SPECIES'); },
        });
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'async-victim-after-poison', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('async-victim-after-poison.slot', { fallbackToBody: true });
        el.textContent = 'LEAKED_PARTIAL_DOM';
        return new Promise((_, reject) => setTimeout(() => reject(new Error('VICTIM_ASYNC_REJECT_AFTER_POISON')), 10));
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'hanging-addon', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        addonHost.ui.mountCanvas('hanging-addon.slot', { fallbackToBody: true });
        return new Promise(() => {});
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'after-hang-peer', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const el = addonHost.ui.mountCanvas('after-hang-peer.slot', { fallbackToBody: true });
        el.textContent = 'SURVIVED_HANG';
        addonHost.lifecycle.runSafe(() => new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_RUNSAFE_ERR')), 5)));
        addonHost.lifecycle.addManagedListener(window.__POISON_TARGET__, 'boom', () =>
          new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_LISTENER_ERR')), 5))
        );
        addonHost.ui.registerCommand('async-boom', {
          label: 'Async Boom',
          run() {
            return new Promise((_, reject) => setTimeout(() => reject(new Error('POISONED_ACTION_ERR')), 5));
          },
        });
        addonHost.ui.registerSettingsPage({
          id: 'async-tab',
          title: 'Async Tab',
          getSchema: () => ({ type: 'text', text: 'Async Tab' }),
        });
        window.__AFTER_HANG_RAN__ = true;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(pluginsRoot, 'slow-dispose-hook', 'hook.cjs'),
      `
      exports.onMainReady = (broker) => {
        globalThis.__TC024_ACTIVATIONS__ = (globalThis.__TC024_ACTIVATIONS__ || 0) + 1;
        globalThis.__TC024_HOOK__ = { activations: globalThis.__TC024_ACTIVATIONS__, broker };
      };
      exports.dispose = () => {
        if (typeof globalThis.__TC024_ON_DISPOSE_START__ === 'function') {
          globalThis.__TC024_ON_DISPOSE_START__();
        }
        return new Promise((r) => setTimeout(r, 50));
      };
      `,
      'utf8'
    );

    const manifests = [
      { schemaVersion: 4, pluginId: 'css-attacker', displayName: 'CSS', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 10 },
      { schemaVersion: 4, pluginId: 'async-victim-after-poison', displayName: 'Victim', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'overlay', slotId: 'async-victim-after-poison.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 15 },
      { schemaVersion: 4, pluginId: 'hanging-addon', displayName: 'Hang', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'overlay', slotId: 'hanging-addon.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 20 },
      { schemaVersion: 4, pluginId: 'after-hang-peer', displayName: 'Peer', version: '1.0.0', capabilities: ['renderer'], entry: { rendererBundle: V4_BUNDLE_SPEC }, uiSlots: [{ slot: 'status-bar', slotId: 'after-hang-peer.slot', shadow: false }], isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 30 },
      { schemaVersion: 4, pluginId: 'slow-dispose-hook', displayName: 'Slow', version: '1.0.0', trustLevel: 'trusted', capabilities: ['mainHook'], entry: { mainHookScript: 'hook.cjs' }, isolation: { noTranslate: true, i18nSelfManaged: true }, loadOrder: 40 },
    ];
    for (const m of manifests) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
    }
    fs.writeFileSync(
      trustPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'slow-dispose-hook': {
            pluginId: 'slow-dispose-hook',
            version: '1.0.0',
            mainHookBundleSha256: snapshotPluginBundleInMemory(path.join(pluginsRoot, 'slow-dispose-hook')).bundleSha256,
          },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const w998 = createIsolatedWorldWorker({
      anchors: { '[data-testid="status-bar"]': 'div' },
    });
    let controller = null;
    try {
      controller = createHostRuntimeController(
        {
          addonsDir,
          pluginsRootDir: pluginsRoot,
          configJsonPath: configPath,
          trustPolicyPath: trustPath,
          profile: ANTIGRAVITY_HOST_PROFILE,
          preloadBridgePath: PRELOAD_BRIDGE_PATH,
          kernelBundlePath: KERNEL_BUNDLE_PATH,
          mainHookTimeoutMs: 200,
          rendererExecTimeoutMs: 500,
        },
        deps
      );
      controller.start();
      await controller.reconcileMainHooks();

      const wc = createMockWebContents({
        id: 24,
        session: deps.defaultSession,
        onExec: (code) => w998.exec(code),
      });
      await w998.snapshot();
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await w998.snapshot();
      for (let w = 0; w < 100 && snap.afterHangRan !== true; w += 1) {
        await new Promise((r) => setTimeout(r, 25));
        snap = await w998.snapshot();
      }

      // Trigger async managed listener under poisoned Promise.prototype
      await w998.emitPoison();
      for (let w = 0; w < 50; w += 1) {
        snap = await w998.snapshot();
        if (snap.kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_LISTENER_ERR'))) {
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }

      const b = snap.cssBlocked;
      assert.equal(b.ownerSibling, 'ERR_FORBIDDEN_CSS_SELECTOR');
      assert.equal(b.bodySibling, 'ERR_FORBIDDEN_CSS_SELECTOR');
      assert.equal(b.hexImport, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(b.hexJsUrl, 'ERR_UNSAFE_CSS_CONSTRUCT');
      assert.equal(b.atScope, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atProperty, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atStarting, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.atFontFace, 'ERR_FORBIDDEN_CSS_AT_RULE');
      assert.equal(b.badStringBody, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.unclosedString, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.unbalancedBrace, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.strayBrace, 'ERR_FORBIDDEN_CSS_SYNTAX');
      assert.equal(b.nestingAmpSibling, 'ERR_FORBIDDEN_CSS_NESTING');
      assert.equal(b.nestingBodyHas, 'ERR_FORBIDDEN_CSS_NESTING');

      // Async victim rejecting after global Promise.prototype pollution MUST fail, clean partial DOM, and never leak unhandled rejection
      assert.equal(controller.getAddonLifecycleStates()['async-victim-after-poison'], 'FAILED');
      assert.equal(
        snap.bodyOwners.includes('async-victim-after-poison'),
        false,
        'Victim partial DOM must be cleaned up even when Promise.prototype.then/catch/constructor are poisoned'
      );
      const kernelErrors = snap.kernelErrors;
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'async-victim-after-poison' && String(e.detail).includes('VICTIM_ASYNC_REJECT_AFTER_POISON')),
        'Victim rejection error must be recorded'
      );
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_RUNSAFE_ERR')),
        'runSafe must catch async rejection under poisoned Promise.prototype'
      );
      assert.ok(
        kernelErrors.some((e) => e.pluginId === 'after-hang-peer' && String(e.detail).includes('POISONED_LISTENER_ERR')),
        'addManagedListener must catch async rejection under poisoned Promise.prototype'
      );

      assert.equal(controller.getAddonLifecycleStates()['hanging-addon'], 'FAILED');
      assert.equal(snap.bodyOwners.includes('hanging-addon'), false);
      assert.equal(controller.getAddonLifecycleStates()['after-hang-peer'], 'ACTIVE');
      assert.equal(snap.afterHangRan, true, 'Healthy peer after hanging addon must still execute');
      assert.equal(unhandledRejections.length, 0, 'Zero unhandled rejections in host process');
      assert.equal(snap.unhandledRejections.length, 0, 'Zero unhandled rejections under poisoned Promise.prototype');
    } finally {
      await w998.terminate();
    }

    // Disposed mainHook broker guard & serialized re-activation
    const oldBroker = globalThis.__TC024_HOOK__.broker;
    let resolveDisposeStart = null;
    const disposeStartedP = new Promise((resolve) => {
      resolveDisposeStart = resolve;
    });
    globalThis.__TC024_ON_DISPOSE_START__ = () => {
      if (resolveDisposeStart) resolveDisposeStart();
    };
    fs.writeFileSync(configPath, JSON.stringify({ plugins: { 'slow-dispose-hook': { enabled: false } } }), 'utf8');
    const disposeP = controller.reconcileMainHooks();
    await disposeStartedP;
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');
    const reactivateP = controller.reconcileMainHooks();
    await disposeP;
    assert.throws(() => oldBroker.log('info', 'stale'), /ERR_MAIN_HOOK_BROKER_DISPOSED/);
    await reactivateP;
    assert.equal(globalThis.__TC024_HOOK__.activations, 2);
    assert.equal(controller.getAddonLifecycleStates()['slow-dispose-hook'], 'ACTIVE');

    await controller.dispose();
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
    delete globalThis.__TC024_HOOK__;
    delete globalThis.__TC024_ACTIVATIONS__;
    delete globalThis.__TC024_ON_DISPOSE_START__;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));

test('TC-025 (Framework UI Standard v2): anchor miss returns null (never auto-opens modal), native <dialog> + popover LIFO Escape stack with focus restore, composedPath ignore guard, and Action Contribution Port', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0007', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-tc025-'));
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const addonsDir = path.join(dir, 'addons.d');
    const configPath = path.join(dir, 'config.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'ko-contributor', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRoot, 'surface-bar', 'src'), { recursive: true });

    fs.writeFileSync(
      path.join(pluginsRoot, 'ko-contributor', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        window.__MISSING_ANCHOR__ = addonHost.ui.mountCanvas('ko-contributor.overview');
        const autoSlot = addonHost.ui.mountCanvas('ko-contributor.automation');
        autoSlot.textContent = 'KO_AUTO';
        addonHost.ui.registerCommand('engine-btn', {
          label: 'Toggle Engine',
          run(arg) { window.__ACTION_ARG__ = arg; return 'RAN_OK'; },
        });
        window.__KO_HANDLE__ = addonHost;
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, '01-ko-contributor.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'ko-contributor',
        displayName: 'KO Contributor',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [
          { slot: 'overview-pane', slotId: 'ko-contributor.overview', anchor: 'overview-pane' },
          { slot: 'page-section', slotId: 'ko-contributor.automation', anchor: 'automation-page' },
          { slot: 'modal', slotId: 'ko-contributor.dialog' },
          { slot: 'overlay', slotId: 'ko-contributor.popover' },
        ],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 20,
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(pluginsRoot, 'surface-bar', 'src', 'index.js'),
      `
      module.exports = function activate(addonHost) {
        const s2 = addonHost.ui.mountCanvas('surface-bar.automation');
        s2.textContent = 'SB_AUTO';
        window.__ACTIONS__ = addonHost.ui.listCommands();
        window.__ACTION_RESULT__ = addonHost.ui.invokeCommand('ko-contributor', 'engine-btn', 'hello');
      };
      `,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, '02-surface-bar.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'surface-bar',
        displayName: 'Surface Bar',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        uiSlots: [
          { slot: 'status-bar', slotId: 'surface-bar.root', anchor: 'status-bar', exclusive: true },
          { slot: 'page-section', slotId: 'surface-bar.automation', anchor: 'automation-page' },
        ],
        isolation: { noTranslate: true, i18nSelfManaged: true },
        loadOrder: 50,
      }),
      'utf8'
    );
    fs.writeFileSync(configPath, JSON.stringify({ plugins: {} }), 'utf8');

    const deps = createFakeElectronDeps();
    const wProc = createIsolatedWorldProcess({
      anchors: { '[data-testid="automation-view"]': 'div' },
      initTc025: true,
    });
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

      const wc = createMockWebContents({ id: 25, session: deps.defaultSession, ctx: wProc });
      controller.attachWebContents(wc);
      wc.emit('dom-ready');
      let snap = await wProc.snapshot();
      for (let i = 0; i < 400 && !(snap.actionResult === 'RAN_OK' && snap.hasKoHandle); i += 1) {
        await new Promise((r) => setTimeout(r, 15));
        snap = await wProc.snapshot();
      }

      // Anchor miss returns null cleanly (never falls back to modal)
      assert.equal(snap.missingAnchor, null);
      assert.equal(snap.actionResult, 'RAN_OK');
      assert.equal(snap.actionArg, 'hello');

      const ov = await wProc.tc025OverlayCheck();
      assert.equal(ov.anchorChildrenLen, 2);
      assert.equal(ov.hasModalClose, true);
      assert.equal(ov.hasPopClose, true);
      assert.equal(ov.popAfterInsideClick, 0);
      assert.equal(ov.popAfterFirstEsc, 1);
      assert.equal(ov.modalAfterFirstEsc, 0);
      assert.equal(ov.modalAfterSecondEsc, 1);
      assert.equal(ov.triggerFocused, true);

      await controller.dispose();
    } finally {
      await wProc.terminate();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
