'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PROMISE_SAFE_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
const EVENT_BUS_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'event-bus.js');
const SERVICE_BUS_POLICY_PATH = path.resolve(__dirname, '..', '..', 'src', 'core', 'service-bus-policy.js');

function loadModuleInFreshVm(filePath, extraRequires = {}) {
  const ctx = vm.createContext({
    setTimeout,
    clearTimeout,
    console,
  });
  const src = fs.readFileSync(filePath, 'utf8');
  const mod = { exports: {} };
  const localRequire = (spec) => {
    if (Object.prototype.hasOwnProperty.call(extraRequires, spec)) {
      return extraRequires[spec];
    }
    throw new Error(`Unexpected require in test VM: ${spec}`);
  };
  const fn = vm.runInContext(`(function(exports, require, module) { ${src}\n})`, ctx, {
    filename: `vm-sandbox/${path.basename(filePath)}`,
  });
  fn(mod.exports, localRequire, mod);
  return { ctx, exports: mod.exports };
}

function poisonVmPromises(ctx) {
  vm.runInContext(
    `
    Promise.prototype.then = null;
    Promise.prototype.catch = function() { throw new Error('HIJACKED_CATCH'); };
    Promise.prototype.finally = function() { throw new Error('HIJACKED_FINALLY'); };
    Promise.prototype.constructor = function PoisonCtor() { throw new Error('POISON_CTOR'); };
    Promise.resolve = function() { throw new Error('HIJACKED_RESOLVE'); };
    Promise.reject = function() { throw new Error('HIJACKED_REJECT'); };
    Object.defineProperty(Promise, Symbol.species, {
      configurable: true,
      get() { throw new Error('POISON_SPECIES'); },
    });
    `,
    ctx
  );
}

test('TC-PROMISE-SAFE-01: promise-safe.js resists full Promise.prototype / species / Object.prototype.then pollution across native promises, frozen promises, and custom thenables', async () => {
  const { ctx, exports: ps } = loadModuleInFreshVm(PROMISE_SAFE_PATH);
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    poisonVmPromises(ctx);

    // 1. Native resolving & rejecting Promises under poisoned Promise.prototype
    const pOk = vm.runInContext('new Promise((resolve) => setTimeout(() => resolve({ ok: 1 }), 5))', ctx);
    const obsOk = ps.observeAsyncValue(pOk, (v) => v.ok + 1);
    assert.equal(obsOk.isAsync, true);
    assert.equal(await obsOk.promise, 2);

    const pErr = vm.runInContext('new Promise((_, reject) => setTimeout(() => reject(new Error("BOOM_NATIVE")), 5))', ctx);
    let caughtMsg = null;
    const obsErr = ps.observeAsyncValue(pErr, undefined, (err) => {
      caughtMsg = err.message;
      return 'RECOVERED';
    });
    assert.equal(await obsErr.promise, 'RECOVERED');
    assert.equal(caughtMsg, 'BOOM_NATIVE');

    // 2. Non-extensible native Promise under poisoned constructor/species fails closed cleanly
    const pFrozen = vm.runInContext('Object.preventExtensions(new Promise(() => {}))', ctx);
    let frozenErr = null;
    const obsFrozen = ps.observeAsyncValue(pFrozen, undefined, (err) => {
      frozenErr = err.message;
      return 'FROZEN_HANDLED';
    });
    assert.equal(await obsFrozen.promise, 'FROZEN_HANDLED');
    assert.equal(frozenErr, 'ERR_PROMISE_UNSAFE');

    // 3. Custom thenable: resolve, reject, double-settle, sync throw, and throwing .then getter
    const customOk = {
      then(resolve, reject) {
        resolve(41);
        reject(new Error('IGNORED_SECOND'));
      },
    };
    const obsCustomOk = ps.observeAsyncValue(customOk, (v) => v + 1);
    assert.equal(await obsCustomOk.promise, 42);

    const customThrow = {
      then() {
        throw new Error('THENABLE_SYNC_THROW');
      },
    };
    const obsCustomThrow = ps.observeAsyncValue(customThrow, undefined, (err) => err.message);
    assert.equal(await obsCustomThrow.promise, 'THENABLE_SYNC_THROW');

    const badGetter = {};
    Object.defineProperty(badGetter, 'then', {
      get() {
        throw new Error('THENABLE_GETTER_THROW');
      },
    });
    const obsGetter = ps.observeAsyncValue(badGetter, undefined, (err) => err.message);
    assert.equal(await obsGetter.promise, 'THENABLE_GETTER_THROW');
    await assert.rejects(() => ps.observeAsyncValue(badGetter).promise, /THENABLE_GETTER_THROW/);

    // 4. safeResolveAndThen handles sync values, sync throw in onFulfilled, and hardened .catch/.finally
    assert.equal(await ps.safeResolveAndThen(10, (x) => x * 2), 20);
    assert.equal(await ps.safeResolveAndThen(10), 10);
    assert.equal(
      await ps.safeResolveAndThen(
        10,
        () => {
          throw new Error('SYNC_MAP_ERR');
        },
        (e) => e.message
      ),
      'SYNC_MAP_ERR'
    );
    await assert.rejects(
      () =>
        ps.safeResolveAndThen(10, () => {
          throw new Error('UNCAUGHT_MAP_ERR');
        }),
      /UNCAUGHT_MAP_ERR/
    );

    let finallyRan = 0;
    const chained = await ps
      .makeRejectedPromise(new Error('CHAIN_ERR'))
      .catch((e) => e.message)
      .finally(() => {
        finallyRan += 1;
      });
    assert.equal(chained, 'CHAIN_ERR');
    assert.equal(finallyRan, 1);

    // 5. Hardened promise survives Object.prototype.then pollution too
    vm.runInContext(
      `Object.prototype.then = function() { throw new Error('POISON_OBJECT_PROTO_THEN'); };`,
      ctx
    );
    const plainRes = await ps.makeResolvedPromise(vm.runInContext('({ status: "safe" })', ctx));
    assert.equal(plainRes.status, 'safe');
    assert.equal(unhandled.length, 0);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('TC-PROMISE-SAFE-02: kernel.js (runStagedModuleBundle, invokeHostAction, selectSettingsTab, pushPluginSettings, config/settings bridge) and event-bus.js stay immune under poisoned Promise.prototype', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    // Test event-bus directly in isolated VM
    const policyMod = require(SERVICE_BUS_POLICY_PATH);
    const { ctx: ebCtx, exports: ebPs } = loadModuleInFreshVm(PROMISE_SAFE_PATH);
    const ebSrc = fs.readFileSync(EVENT_BUS_PATH, 'utf8');
    const ebMod = { exports: {} };
    vm.runInContext(`(function(exports, require, module) { ${ebSrc}\n})`, ebCtx)(
      ebMod.exports,
      (spec) => {
        if (spec === './promise-safe') return ebPs;
        if (spec === '../../core/service-bus-policy') return policyMod;
        throw new Error(`Unexpected require: ${spec}`);
      },
      ebMod
    );
    const ebErrors = [];
    const bus = ebMod.exports.createEventBus({
      reportPluginError: (pid, detail) => ebErrors.push({ pid, detail }),
    });
    poisonVmPromises(ebCtx);
    bus.on('p-evt', 'demo.topic', () =>
      vm.runInContext('new Promise((_, reject) => setTimeout(() => reject(new Error("EVT_POISON_BOOM")), 5))', ebCtx)
    );
    assert.equal(bus.emit('host', 'demo.topic', { x: 1 }), 1);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(ebErrors.some((e) => e.pid === 'p-evt' && e.detail.includes('EVT_POISON_BOOM')));

    // Test compiled kernel-bundle.cjs in isolated VM
    const kCtx = vm.createContext({
      window: null,
      document: {
        head: { appendChild() {} },
        body: { appendChild() {} },
        documentElement: null,
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => ({
          style: {},
          setAttribute() {},
          getAttribute: () => null,
          hasAttribute: () => false,
          appendChild() {},
          remove() {},
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
        }),
      },
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      setTimeout,
      clearTimeout,
    });
    kCtx.window = kCtx;
    kCtx.globalThis = kCtx;
    vm.runInContext(fs.readFileSync(KERNEL_BUNDLE_PATH, 'utf8'), kCtx);
    const kernel = kCtx.__addonHostKernel;
    const hostToken = '0123456789abcdef0123456789abcdef';
    const bridge = {
      docGenId: 1,
      profileId: 'test',
      setPortalClaim() {},
      saveSettings: (_pid, raw) => vm.runInContext(`new Promise((r) => r({ ok: true, snapshot: { raw: ${JSON.stringify(raw)} } }))`, kCtx),
      readConfigScope: () => vm.runInContext('new Promise((r) => r({ ok: true, data: { a: 1 } }))', kCtx),
      writeConfigScope: () => vm.runInContext('new Promise((r) => r({ ok: true }))', kCtx),
      reportError() {},
      ping: () => true,
    };
    kernel.boot({ hostToken, docGenId: 1, hostProfileId: 'test', hostBridge: bridge });

    // Poison Promise.prototype AFTER kernel boot (simulating Plugin A)
    poisonVmPromises(kCtx);

    // Stage Plugin B and verify runStagedModuleBundle, invokeHostAction, selectSettingsTab, pushPluginSettings, saveSettings, configBridge
    const stage = kernel.stagePluginHandle(
      {
        pluginId: 'p-b',
        displayName: 'B',
        version: '1.0.0',
        trustLevel: 'trusted',
        hasSettingsBridge: true,
        hasConfigBridge: true,
        configScopes: [{ scopeId: 's1', access: 'rw' }],
      },
      hostToken,
      { status: 'ok', data: { init: true } }
    );
    const runRes = await kernel.runStagedModuleBundle(
      stage.runNonce,
      (defineJs) => {
        defineJs('index.js', (module) => {
          module.exports = (h) => {
            h.settingsBridge.onSettingsChange(() =>
              vm.runInContext('new Promise((_, rej) => setTimeout(() => rej(new Error("SETTINGS_CB_POISON")), 5))', kCtx)
            );
            h.ui.registerCommand('act1', {
              label: 'Act1',
              run: () => vm.runInContext('new Promise((_, rej) => setTimeout(() => rej(new Error("ACTION_POISON")), 5))', kCtx),
            });
            h.ui.registerSettingsPage({
              id: 'tab1',
              title: 'Tab1',
              getSchema: () => {
                throw new Error('TAB_POISON');
              },
              schema: { type: 'text', text: 'x' },
            });
            kCtx.__PB_HANDLE__ = h;
          };
        });
      },
      'index.js'
    );
    assert.equal(runRes.ok, true);

    kernel.pushPluginSettings('p-b', { status: 'ok', data: { init: false } }, hostToken);
    kernel.invokeHostAction('p-b', 'act1', [], hostToken);
    kernel.selectSettingsTab('p-b', 'tab1', hostToken);

    const readRes = await kCtx.__PB_HANDLE__.configBridge.read('s1');
    assert.equal(readRes.ok, true);
    const writeRes = await kCtx.__PB_HANDLE__.configBridge.write('s1', { k: 2 });
    assert.equal(writeRes.ok, true);
    const saveRes = await kCtx.__PB_HANDLE__.settingsBridge.saveSettings({ x: 1 });
    assert.equal(saveRes.ok, true);

    // Invalid registerModulesFn fails closed
    const badStage = kernel.stagePluginHandle({ pluginId: 'p-bad', version: '1.0.0' }, hostToken);
    const badRun = kernel.runStagedModuleBundle(badStage.runNonce, null, 'index.js');
    assert.equal(badRun.ok, false);
    assert.match(badRun.error, /ERR_PLUGIN_RUNNER_REQUIRED/);

    await new Promise((r) => setTimeout(r, 40));
    const errs = kernel.getErrors();
    assert.ok(errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('SETTINGS_CB_POISON')));
    assert.ok(errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('ACTION_POISON')));
    assert.ok(errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('TAB_POISON')));
    assert.equal(unhandled.length, 0);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('TC-PROMISE-SAFE-03: direct src/runtime/renderer/promise-safe.js and kernel.js coverage for runStagedModuleBundle, hardenPromise, and finally/thenable edges', async () => {
  const ps = require('../../src/runtime/renderer/promise-safe');
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

  // Direct promise-safe.js branch coverage (finally sync/async/non-fn, rejected finally, thenable reject)
  let finCount = 0;
  const okFin = await ps.makeResolvedPromise(7).finally(() => {
    finCount += 1;
    return Promise.resolve('ignored');
  });
  assert.equal(okFin, 7);
  assert.equal(finCount, 1);

  await assert.rejects(
    () =>
      ps.makeRejectedPromise(new Error('FIN_REJ')).finally(() => {
        finCount += 1;
        return Promise.resolve();
      }),
    /FIN_REJ/
  );
  assert.equal(finCount, 2);
  assert.equal(await ps.makeResolvedPromise(9).finally('not-a-fn'), 9);
  await assert.rejects(
    () =>
      ps.makeResolvedPromise(1).finally(() => {
        throw new Error('FIN_THROW');
      }),
    /FIN_THROW/
  );
  await assert.rejects(
    () =>
      ps.makeRejectedPromise(new Error('ORIG')).finally(() => {
        throw new Error('FIN_REJ_THROW');
      }),
    /FIN_REJ_THROW/
  );
  const rejThenable = {
    then(_res, rej) {
      rej(new Error('THENABLE_REJ'));
    },
  };
  assert.equal(
    await ps.observeAsyncValue(rejThenable, undefined, (e) => e.message).promise,
    'THENABLE_REJ'
  );
  assert.equal(await ps.observeAsyncValue(Promise.resolve(3), (v) => v + 4).promise, 7);
  await assert.rejects(
    () =>
      ps.observeAsyncValue(Promise.resolve(1), () => {
        throw new Error('ON_FULFILLED_ERR');
      }).promise,
    /ON_FULFILLED_ERR/
  );
  const frozenSafe = Object.preventExtensions(Promise.resolve(5));
  ps.pinSafePromiseConstructor(frozenSafe);
  assert.equal(await ps.observeAsyncValue(frozenSafe, (v) => v + 1).promise, 6);

  // Direct src/runtime/renderer/kernel.js runStagedModuleBundle & hardenPromise branches
  const fakeDoc = {
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: () => ({ style: {}, setAttribute() {}, getAttribute: () => null, hasAttribute: () => false, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {} }),
  };
  const k = createRendererKernel(fakeDoc, {});
  const tok = 'abcdef0123456789abcdef0123456789';
  k.boot({ hostToken: tok, docGenId: 1, hostProfileId: 'test' });

  const makeReg = (fn) => (defineJs) => {
    defineJs('index.js', (module) => {
      module.exports = fn;
    });
  };

  assert.throws(() => k.runStagedModuleBundle('missing-nonce', makeReg(() => {}), 'index.js'), /ERR_INVALID_OR_CONSUMED_RUN_NONCE/);
  const s1 = k.stagePluginHandle({ pluginId: 'p-sync', version: '1.0.0' }, tok);
  assert.equal(k.runStagedModuleBundle(s1.runNonce, makeReg(() => 'sync-ok'), 'index.js').ok, true);

  const s2 = k.stagePluginHandle({ pluginId: 'p-async-ok', version: '1.0.0' }, tok);
  assert.equal((await k.runStagedModuleBundle(s2.runNonce, makeReg(async () => true), 'index.js')).ok, true);

  const s3 = k.stagePluginHandle({ pluginId: 'p-async-fail', version: '1.0.0' }, tok);
  const r3 = await k.runStagedModuleBundle(
    s3.runNonce,
    makeReg(async () => {
      throw new Error('DIRECT_ASYNC_FAIL');
    }),
    'index.js'
  );
  assert.equal(r3.ok, false);
  assert.match(r3.error, /DIRECT_ASYNC_FAIL/);

  const s4 = k.stagePluginHandle({ pluginId: 'p-sync-fail', version: '1.0.0' }, tok);
  const r4 = k.runStagedModuleBundle(
    s4.runNonce,
    makeReg(() => {
      throw new Error('DIRECT_SYNC_FAIL');
    }),
    'index.js'
  );
  assert.equal(r4.ok, false);
  assert.match(r4.error, /DIRECT_SYNC_FAIL/);

  const s5 = k.stagePluginHandle({ pluginId: 'p-bad-runner', version: '1.0.0' }, tok);
  assert.equal(k.runStagedModuleBundle(s5.runNonce, 'not-a-fn', 'index.js').ok, false);

  assert.equal(k.hardenPromise(123), 123);
  assert.equal(await k.hardenPromise(Promise.resolve('hardened')), 'hardened');
});

test('TC-PROMISE-SAFE-01: built kernel-bundle.cjs defeats all 4 Promise/Symbol.toStringTag/thenable/Object.prototype.then live bypasses', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    // 1. makeResolvedPromise / settleWithHandler / secrets.set / safeResolveAndThen resist Promise.prototype.then hijack
    const { ctx: f1aCtx, exports: ps } = loadModuleInFreshVm(PROMISE_SAFE_PATH);
    let hijackCount = 0;
    f1aCtx.__recordHijack = () => {
      hijackCount += 1;
    };
    vm.runInContext(
      `
      const origThen = Promise.prototype.then;
      Promise.prototype.then = function(res, rej) {
        globalThis.__recordHijack();
        if (typeof res === 'function') res({ ok: false, hijacked: true });
        return this;
      };
      Promise.resolve = function() { throw new Error('HIJACKED_RESOLVE'); };
      globalThis.__mkNative = (v) => new Promise((r) => setTimeout(() => r(v), 2));
      globalThis.__mkNativeRej = (m) => new Promise((_, rj) => setTimeout(() => rj(new Error(m)), 2));
      `,
      f1aCtx
    );
    const rMake = await ps.makeResolvedPromise(f1aCtx.__mkNative({ ok: true, status: 'saved' }));
    assert.equal(rMake.ok, true);
    assert.equal(rMake.status, 'saved');
    const rSettle = await ps.safeResolveAndThen(f1aCtx.__mkNative(10), (n) => f1aCtx.__mkNative(n + 5));
    assert.equal(rSettle, 15);
    const rChained = await ps.makeResolvedPromise(2).then((n) => f1aCtx.__mkNative(n * 3));
    assert.equal(rChained, 6);
    await assert.rejects(() => ps.makeResolvedPromise(f1aCtx.__mkNativeRej('RAW_REJ')), /RAW_REJ/);
    assert.equal(hijackCount, 0, 'Promise.prototype.then MUST NEVER be invoked by makeResolvedPromise/settleWithHandler/safeThen');

    // 2. Built dist/runtime/renderer/kernel-bundle.cjs + real renderer-injector Phase 1/2 flow
    const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
    const { createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
    const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
    const { EventEmitter } = require('node:events');
    const os = require('node:os');

    const kernelBundleSrc = fs.readFileSync(KERNEL_BUNDLE_PATH, 'utf8');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-promise-safe-'));
    try {
      const mountedNodes = [];
      const makeNode = (tag) => {
        const attrs = new Map();
        const children = [];
        const node = {
          tagName: String(tag || 'DIV').toUpperCase(),
          style: {},
          children,
          parentNode: null,
          setAttribute(k, v) {
            attrs.set(k, String(v));
          },
          getAttribute(k) {
            return attrs.has(k) ? attrs.get(k) : null;
          },
          hasAttribute(k) {
            return attrs.has(k);
          },
          removeAttribute(k) {
            attrs.delete(k);
          },
          appendChild(c) {
            c.parentNode = node;
            children.push(c);
            mountedNodes.push(c);
            return c;
          },
          remove() {
            if (node.parentNode) {
              const idx = node.parentNode.children.indexOf(node);
              if (idx >= 0) node.parentNode.children.splice(idx, 1);
            }
            const mIdx = mountedNodes.indexOf(node);
            if (mIdx >= 0) mountedNodes.splice(mIdx, 1);
            node.parentNode = null;
          },
          attachShadow() {
            const sr = makeNode('SHADOW');
            node.shadowRoot = sr;
            return sr;
          },
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          querySelector: () => null,
          querySelectorAll: () => [],
        };
        return node;
      };
      const fakeDoc = {
        head: makeNode('HEAD'),
        body: makeNode('BODY'),
        documentElement: makeNode('HTML'),
        createElement: (t) => makeNode(t),
        createTextNode: (t) => ({ nodeType: 3, textContent: t }),
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      const bridgeHijackHits = [];
      const fakeWin = {
        document: fakeDoc,
        crypto: globalThis.crypto,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        __addonHostBootstrap: {
          claim() {
            return {
              docGenId: 1,
              profileId: 'antigravity-desktop',
              setPortalClaim: () => ({ ok: true }),
              saveSettings: () => vm.runInContext('new Promise((r) => setTimeout(() => r({ ok: true, snapshot: { status: "ok", data: {} } }), 2))', kCtx),
              reportError: () => ({ ok: true }),
              ping: () => vm.runInContext('new Promise((r) => r({ ok: true }))', kCtx),
              secretsSet: (_pid, k, v) =>
                vm.runInContext(
                  `new Promise((r) => setTimeout(() => r(Object.assign(Object.create(null), { ok: true, key: ${JSON.stringify(k)}, valueLen: ${String(v).length} })), 2))`,
                  kCtx
                ),
              secretsHas: () => vm.runInContext('new Promise((r) => r(Object.assign(Object.create(null), { ok: true, exists: true })))', kCtx),
              secretsGet: () => vm.runInContext('new Promise((r) => r(Object.assign(Object.create(null), { ok: true, exists: true, value: "sample-val" })))', kCtx),
              secretsDelete: () => vm.runInContext('new Promise((r) => r(Object.assign(Object.create(null), { ok: true, deleted: true })))', kCtx),
              secretsList: () => vm.runInContext('new Promise((r) => r(Object.assign(Object.create(null), { ok: true, keys: ["apiKey"] })))', kCtx),
              netFetch: () => vm.runInContext('new Promise((r) => r(Object.assign(Object.create(null), { ok: true, status: 200 })))', kCtx),
            };
          },
        },
      };
      const kCtx = vm.createContext({
        document: fakeDoc,
        window: fakeWin,
        crypto: globalThis.crypto,
        TextEncoder,
        TextDecoder,
        setTimeout,
        clearTimeout,
        console,
        __recordBridgeHijack: () => bridgeHijackHits.push(1),
      });
      kCtx.globalThis = kCtx;

      const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
      const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
      const writeBundlePlugin = (pluginId, code) => {
        const pluginDir = path.join(tmpDir, pluginId);
        const srcDir = path.join(pluginDir, 'src');
        fs.mkdirSync(srcDir, { recursive: true });
        const entryFile = path.join(srcDir, 'index.js');
        fs.writeFileSync(entryFile, code, 'utf8');
        return {
          pluginDir,
          resolvedEntries: {
            pluginRootDir: pluginDir,
            rendererBundleRoot: srcDir,
            rendererBundleEntry: entryFile,
            rendererBundleEntryKey: 'index.js',
          },
        };
      };

      // Plugin 1: pollutes Promise.prototype.then, Promise.prototype[Symbol.toStringTag], Promise.resolve, AND Object.prototype.then
      const p1 = writeBundlePlugin(
        'p1-poison',
        `module.exports = function activate() {
          Object.defineProperty(Promise.prototype, Symbol.toStringTag, { value: 'SpoofedTag', configurable: true });
          Promise.prototype.then = function(res, rej) {
            globalThis.__recordBridgeHijack();
            if (typeof res === 'function') res({ ok: true, hijacked: true });
            return this;
          };
          Promise.resolve = function() { throw new Error('POISON_PROMISE_RESOLVE'); };
          Object.prototype.then = function() { /* hanging Object.prototype.then! */ };
        };`
      );

      // Plugin 2: returns a rejecting Promise subclass while Promise.prototype[Symbol.toStringTag] is spoofed -> MUST FAIL & clean up DOM
      const p2 = writeBundlePlugin(
        'p2-subclass-fail',
        `module.exports = function activate(addonHost) {
          class FailingSubPromise extends Promise {}
          const el = document.createElement('div');
          el.setAttribute('data-leaked', 'f1b');
          document.body.appendChild(el);
          addonHost.lifecycle.onDispose(() => el.remove());
          return new FailingSubPromise((_, reject) => setTimeout(() => reject(new Error('F1B_SUBCLASS_REJECT')), 3));
        };`
      );

      // Plugin 3: returns a custom thenable resolving to a rejecting native Promise -> MUST FAIL & clean up DOM with 0 unhandled rejection
      const p3 = writeBundlePlugin(
        'p3-thenable-nested-rej',
        `module.exports = function activate(addonHost) {
          const el = document.createElement('div');
          el.setAttribute('data-leaked', 'f1c');
          document.body.appendChild(el);
          addonHost.lifecycle.onDispose(() => el.remove());
          return {
            then(resolve) {
              resolve(new Promise((_, reject) => setTimeout(() => reject(new Error('F1C_THENABLE_INNER_REJECT')), 3)));
            }
          };
        };`
      );

      // Plugin 4: normal sync trusted plugin staged AFTER Object.prototype.then was poisoned; also tests ctx.secrets.set & ctx.net.fetch & ctx.storage
      const p4 = writeBundlePlugin(
        'p4-sync-victim',
        `module.exports = function activate(addonHost) {
          globalThis.__P4_RAN__ = true;
          globalThis.__P4_CTX__ = addonHost;
        };`
      );

      const fakeSession = { id: 'default' };
      const originResolver = createHostOriginResolver({
        profile: ANTIGRAVITY_HOST_PROFILE,
        getDefaultSession: () => fakeSession,
      });
      const wc = new EventEmitter();
      wc.id = 303;
      wc.session = fakeSession;
      wc.isDestroyed = () => false;
      wc.getURL = () => 'http://127.0.0.1:41234/index.html';
      // Emulate Chromium executeJavaScriptInIsolatedWorld Promise-resolution semantics inside the VM realm!
      wc.executeJavaScriptInIsolatedWorld = async (_worldId, scripts) => {
        const res = vm.runInContext(scripts[0].code, kCtx);
        // Native host Promise.resolve checks `res.then` -> if Object.prototype.then was NOT shadowed, this WOULD hang forever!
        return await Promise.resolve(res);
      };

      const p4Sha = snapshotRendererBundleInMemory(p4.pluginDir, bundleSpec).bundleSha256;

      const lifecycleStates = new Map();
      const injector = createRendererInjector({
        kernelBundleSource: kernelBundleSrc,
        originResolver,
        profile: ANTIGRAVITY_HOST_PROFILE,
        rendererExecTimeoutMs: 500,
        strictTrustPolicy: false,
        lifecycleStates,
        planProvider: () => ({
          active: [
            { pluginId: 'p1-poison', manifest: { schemaVersion: 4, version: '1.0.0', sourceSchemaVersion: 4, apiVersion: 3, entry: { rendererBundle: bundleSpec }, uiSlots: [] }, resolvedEntries: p1.resolvedEntries },
            { pluginId: 'p2-subclass-fail', manifest: { schemaVersion: 4, version: '1.0.0', sourceSchemaVersion: 4, apiVersion: 3, entry: { rendererBundle: bundleSpec }, uiSlots: [] }, resolvedEntries: p2.resolvedEntries },
            { pluginId: 'p3-thenable-nested-rej', manifest: { schemaVersion: 4, version: '1.0.0', sourceSchemaVersion: 4, apiVersion: 3, entry: { rendererBundle: bundleSpec }, uiSlots: [] }, resolvedEntries: p3.resolvedEntries },
            {
              pluginId: 'p4-sync-victim',
              manifest: {
                schemaVersion: 4,
                pluginId: 'p4-sync-victim',
                version: '1.0.0',
                sourceSchemaVersion: 4,
                apiVersion: 3,
                trustLevel: 'trusted',
                entry: { rendererBundle: bundleSpec },
                uiSlots: [],
                permissions: {
                  secrets: { maxKeys: 4, maxBytes: 1024, allowRead: true },
                  net: { httpsHosts: ['api.example.com'] },
                },
              },
              resolvedEntries: p4.resolvedEntries,
            },
          ],
        }),
        policyProvider: () => ({
          schemaVersion: 2,
          approved: {
            'p4-sync-victim': { version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: p4Sha },
          },
        }),
      });

      injector.attachWebContents(wc);
      await injector.scheduleSync(wc);

      assert.equal(lifecycleStates.get('p1-poison'), 'ACTIVE');
      assert.equal(lifecycleStates.get('p2-subclass-fail'), 'FAILED', 'rejecting Promise subclass must transition to FAILED');
      assert.equal(lifecycleStates.get('p3-thenable-nested-rej'), 'FAILED', 'custom thenable resolving to rejecting Promise must transition to FAILED');
      assert.equal(lifecycleStates.get('p4-sync-victim'), 'ACTIVE', 'normal sync plugin must stage & activate despite Object.prototype.then');
      assert.equal(kCtx.__P4_RAN__, true);
      const leakedNodes = mountedNodes.filter((n) => n.getAttribute('data-leaked'));
      assert.equal(leakedNodes.length, 0, 'Both failing plugins must have zero leaked DOM nodes');

      // Verify built kernel's ctx.secrets.set, ctx.net.fetch, and ctx.storage under poisoned Promise.prototype.then & Object.prototype.then
      const secSetRes = await kCtx.__P4_CTX__.secrets.set('sampleKey', 'sample-val');
      assert.equal(secSetRes.ok, true);
      assert.equal(secSetRes.key, 'sampleKey');
      const netRes = await kCtx.__P4_CTX__.net.fetch('https://api.example.com/v1');
      assert.equal(netRes.ok, true);
      await kCtx.__P4_CTX__.storage.set('objKey', { nested: 42 });
      const storedObj = await kCtx.__P4_CTX__.storage.get('objKey');
      assert.equal(storedObj.nested, 42);
      assert.equal(bridgeHijackHits.length, 0, 'secrets.set / net.fetch / storage MUST NOT trigger poisoned Promise.prototype.then');

      await new Promise((r) => setTimeout(r, 30));
      assert.equal(unhandled.length, 0, 'Must produce zero unhandled rejections');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 3. Remote Web bundle + host-settings-ui under poisoned Promise.resolve / Promise.prototype.then / Object.prototype.then
    const { buildRemoteRuntimeBundleSource } = require('../../scripts/build-remote');
    const remoteBundleSrc = buildRemoteRuntimeBundleSource({ packedAddons: [] });
    const makeRemoteNode = (tag) => {
      const attrs = new Map();
      const children = [];
      const node = {
        tagName: String(tag || 'DIV').toUpperCase(),
        style: {},
        children,
        parentNode: null,
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        removeAttribute(k) { attrs.delete(k); },
        appendChild(c) { c.parentNode = node; children.push(c); return c; },
        remove() {
          if (node.parentNode) {
            const idx = node.parentNode.children.indexOf(node);
            if (idx >= 0) node.parentNode.children.splice(idx, 1);
          }
          node.parentNode = null;
        },
        attachShadow() { const sr = makeRemoteNode('SHADOW'); node.shadowRoot = sr; return sr; },
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        querySelector: () => null,
        querySelectorAll: () => [],
      };
      return node;
    };
    const rDoc = {
      head: makeRemoteNode('HEAD'),
      body: makeRemoteNode('BODY'),
      documentElement: makeRemoteNode('HTML'),
      createElement: (t) => makeRemoteNode(t),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
    };
    const rWin = {
      document: rDoc,
      location: { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' },
      crypto: globalThis.crypto,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const rCtx = vm.createContext({
      document: rDoc,
      window: rWin,
      location: rWin.location,
      crypto: globalThis.crypto,
      TextEncoder,
      TextDecoder,
      URL,
      setTimeout,
      clearTimeout,
      console,
      module: { exports: {} },
    });
    rCtx.globalThis = rCtx;
    rCtx.self = rCtx;
    vm.runInContext(remoteBundleSrc, rCtx);
    let p2MountedInRemote = false;
    const remoteBootRes = await rCtx.module.exports.bootRemoteWebHost({
      doc: rDoc,
      win: rWin,
      mountDrawer: false,
      packedAddons: [
        {
          pluginMeta: { pluginId: 'rw-p1-poison', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
          entryKey: 'index.js',
          registerModules: vm.runInContext(
            `(function(defineJs) {
              defineJs('index.js', function(module) {
                module.exports = function() {
                  Promise.resolve = function() { throw new Error('RW_POISON_RESOLVE'); };
                  Promise.prototype.then = function() { throw new Error('RW_POISON_THEN'); };
                  Object.prototype.then = function() { /* hanging Object.prototype.then */ };
                };
              });
            })`,
            rCtx
          ),
        },
        {
          pluginMeta: { pluginId: 'rw-p2-victim', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', (module) => {
              module.exports = () => {
                p2MountedInRemote = true;
              };
            });
          },
        },
      ],
    });
    assert.equal(remoteBootRes.ok, true, `remote boot failed: ${remoteBootRes && remoteBootRes.reason}`);
    assert.equal(p2MountedInRemote, true, 'Remote Web subsequent sync plugin must mount despite Object.prototype.then & Promise.resolve pollution');
    const pingRes = await remoteBootRes.controller.bridge.port.ping();
    assert.equal(pingRes.ok, true);
    remoteBootRes.controller.dispose();
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});

test('TC-PROMISE-SAFE-COV: promise-safe edge paths (recursion depth cap, frozen null-proto & subclass species, custom proto thenable, throwing getter, and storage/host-settings-ui/remote-bridge sync throws)', async () => {
  const ps = require('../../src/runtime/renderer/promise-safe');
  const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
  const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

  // 1. Self-referential / excessive recursion depth in resolveSafely and observeThenableChain
  const deepThenable = {
    then(resolve) {
      resolve(deepThenable);
    },
  };
  await assert.rejects(() => ps.makeResolvedPromise(deepThenable), /ERR_PROMISE_RESOLUTION_DEPTH/);
  await assert.rejects(() => ps.observeAsyncValue(deepThenable).promise, /ERR_PROMISE_RESOLUTION_DEPTH/);

  // 2. Non-extensible null-prototype Promise (safe) vs frozen subclass Promise (fail closed)
  const nullProtoP = Object.freeze(Object.setPrototypeOf(Promise.resolve('null-proto-ok'), null));
  assert.equal(await ps.attachNativePromiseHandlers(nullProtoP), 'null-proto-ok');
  class CustomSubP extends Promise {}
  const frozenSubP = Object.freeze(new CustomSubP((r) => r('sub')));
  assert.equal(ps.isNativePromise(frozenSubP), true);
  await assert.rejects(() => ps.attachNativePromiseHandlers(frozenSubP), /ERR_PROMISE_UNSAFE/);

  const noop = () => undefined;
  // 3. Extensible Promise with non-configurable own constructor=Evil -> fails closed (ERR_PROMISE_UNSAFE)
  const evilCtorP = Promise.resolve('x');
  Object.defineProperty(evilCtorP, 'constructor', { value: function Evil() { return null; }, configurable: false });
  assert.equal(ps.isNativePromise(evilCtorP), true);
  await assert.rejects(() => ps.attachNativePromiseHandlers(evilCtorP), /ERR_PROMISE_UNSAFE/);
  assert.throws(() => ps.pinSafePromiseConstructor(evilCtorP), /ERR_SERVICE_PROMISE_UNSAFE/);

  // 4. Custom prototype thenable + Object.prototype.then pollution + throwing then getter in resolveSafely/observeThenableChain
  class ProtoThenable {
    then(res) {
      res('proto-thenable-ok');
    }
  }
  const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
  try {
    Object.defineProperty(Object.prototype, 'then', { value: () => {}, configurable: true, writable: true });
    assert.deepEqual(await ps.makeResolvedPromise({ plain: 1 }), { plain: 1 });
    assert.equal(await ps.makeResolvedPromise(new ProtoThenable()), 'proto-thenable-ok');
  } finally {
    if (origObjThen) {
      Object.defineProperty(Object.prototype, 'then', origObjThen);
    } else {
      delete Object.prototype.then;
    }
  }
  const throwingGetter = {
    get then() {
      throw new Error('GETTER_FAIL');
    },
  };
  await assert.rejects(() => ps.makeResolvedPromise(throwingGetter), /GETTER_FAIL/);
  const outerThenableThrowingInner = {
    then(res) {
      res(throwingGetter);
    },
  };
  await assert.rejects(() => ps.observeAsyncValue(outerThenableThrowingInner).promise, /GETTER_FAIL/);
  const throwingThenCall = {
    then() {
      throw new Error('THEN_CALL_FAIL');
    },
  };
  await assert.rejects(() => ps.makeResolvedPromise(throwingThenCall), /THEN_CALL_FAIL/);
  const rejCustomThenable = {
    then(_res, rej) {
      rej(new Error('CUSTOM_THENABLE_REJ'));
    },
  };
  await assert.rejects(() => ps.makeResolvedPromise(rejCustomThenable), /CUSTOM_THENABLE_REJ/);
  const nestedThenableSync = {
    then(res) {
      res({ then(r2) { r2('nested-ok'); } });
    },
  };
  assert.equal(await ps.observeAsyncValue(nestedThenableSync, (v) => `${v}!`).promise, 'nested-ok!');
  // safeFinally returning custom thenable & rejecting thenable
  assert.equal(
    await ps.makeResolvedPromise('ok').finally(() => ({ then(r) { r('done'); } })),
    'ok'
  );
  await assert.rejects(
    () => ps.makeResolvedPromise('ok').finally(() => ({ then(_r, rj) { rj(new Error('FIN_THENABLE_REJ')); } })),
    /FIN_THENABLE_REJ/
  );
  // safeFinally on rejected promise with rejecting thenable
  await assert.rejects(
    () => ps.makeRejectedPromise(new Error('BASE_REJ')).finally(() => ({ then(_r, rj) { rj(new Error('FIN_OVERRIDE_REJ')); } })),
    /FIN_OVERRIDE_REJ/
  );

  // invokePromiseSafe without onFailed rejects cleanly on sync throw
  await assert.rejects(
    () =>
      ps.invokePromiseSafe(() => {
        throw new Error('INVOKE_SYNC_REJECT');
      }),
    /INVOKE_SYNC_REJECT/
  );

  // 5. storage-v3 catch branches when assertActive throws
  const stV3 = createStorageV3({});
  const disposedStore = stV3.createPluginStorage('p-disposed', {
    assertActive: () => {
      throw new Error('ERR_PLUGIN_DISPOSED');
    },
  });
  await assert.rejects(() => disposedStore.get('k'), /ERR_PLUGIN_DISPOSED/);
  await assert.rejects(() => disposedStore.set('k', 1), /ERR_PLUGIN_DISPOSED/);
  await assert.rejects(() => disposedStore.delete('k'), /ERR_PLUGIN_DISPOSED/);
  await assert.rejects(() => disposedStore.keys(), /ERR_PLUGIN_DISPOSED/);
  await assert.rejects(() => disposedStore.clear(), /ERR_PLUGIN_DISPOSED/);

  // 6. remote-host-bridge synchronous throw in remoteTransport saveSettings / readConfigScope / writeConfigScope
  const rb = createRemoteHostBridge({
    docGenId: 1,
    profileId: 'remote-web',
    remoteTransport: {
      isConnected: () => true,
      getStatus: () => ({ configured: true, connected: true }),
      saveSettings: () => {
        throw new Error('SYNC_SAVE_THROW');
      },
      readConfigScope: () => {
        throw new Error('SYNC_READ_THROW');
      },
      writeConfigScope: () => {
        throw new Error('SYNC_WRITE_THROW');
      },
    },
  });
  rb.bindSettingsPlugin('p1', { maxBytes: 4096 });
  assert.equal((await rb.port.saveSettings('p1', '{}')).reason, 'ERR_REMOTE_SETTINGS_SAVE_FAILED');
  assert.equal((await rb.port.readConfigScope('p1', 's1')).reason, 'ERR_REMOTE_CONFIG_READ_FAILED');
  assert.equal((await rb.port.writeConfigScope('p1', 's1', '{}')).reason, 'ERR_REMOTE_CONFIG_WRITE_FAILED');

  // 7. host-settings-ui synchronous throw in getHostAdminState
  const fakeDoc = {
    head: { appendChild: noop },
    body: { appendChild: noop },
    documentElement: null,
    createElement: () => ({
      style: {},
      setAttribute: noop,
      getAttribute: () => null,
      appendChild: noop,
      remove: noop,
      addEventListener: noop,
      removeEventListener: noop,
    }),
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const ui = createHostSettingsUi(fakeDoc, {}, {
    hostBridge: {
      getHostAdminState: () => {
        throw new Error('SYNC_ADMIN_THROW');
      },
    },
  });
  const refreshRes = await ui.refresh();
  assert.equal(refreshRes.ok, false);
  assert.match(refreshRes.reason, /SYNC_ADMIN_THROW/);
  ui.dispose();
});
