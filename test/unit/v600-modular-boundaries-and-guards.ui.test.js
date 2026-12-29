'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  path,
  createStorageV3,
  createSchemaUiController,
  createToastAndDialogManager,
  createTestHost,
  runIsolatedNodeCjs,
  waitForCondition,
} = require('./v600-modular-boundaries-and-guards.helpers');
veridgerKind('UI');

test('TC-V600-37: kernel-bundle, Remote Web transport, storage-v3, and UI callbacks resist Symbol.split, Symbol.species, Object.prototype.then, and non-Error throws', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0095', async () => {
  // 1. Isolated process test against committed dist/runtime/renderer/kernel-bundle.cjs for Symbol.split & Symbol.species immunity
  const kernelBundlePath = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const resVm = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const kernelMod = require(payload.kernelBundlePath);
(async () => {
  const mockDoc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, getAttribute() { return null; } },
    body: { appendChild() {}, removeChild() {} },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement() { return { style: {}, setAttribute() {}, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {} }; },
  };
  const k = kernelMod.createRendererKernel(mockDoc, undefined);
  const hostToken = 'v600-37-isolated-token-0123456789';
  const bootRes = k.boot({
    surface: 'desktop',
    hostToken,
    hostBridge: {
      setPortalClaim() {},
      saveSettings() { return Promise.resolve({ ok: true }); },
      reportError() {},
      ping() { return Promise.resolve({ ok: true }); },
    },
  });
  if (!bootRes || !bootRes.ok) throw new Error('boot failed: ' + origJsonStringify(bootRes));
  let splitHits = 0;
  const origSplit = String.prototype[Symbol.split];
  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Array, Symbol.species);
  String.prototype[Symbol.split] = function() { splitHits += 1; return ['hijacked.js']; };
  let speciesHits = 0;
  Object.defineProperty(Array, Symbol.species, {
    configurable: true,
    get() { speciesHits += 1; return Array; }
  });
  try {
    const stagedB = k.stagePluginHandle({ pluginId: 'com.ex.b', displayName: 'B', version: '1.0.0', trustLevel: 'trusted', capabilities: ['renderer'] }, hostToken, null);
    let got = null;
    const runB = await k.runStagedModuleBundle(stagedB.runNonce, (defineJs) => {
      defineJs('helper.js', (m) => { m.exports = { tag: 'REAL_HELPER' }; });
      defineJs('hijacked.js', (m) => { m.exports = { tag: 'HIJACKED' }; });
      defineJs('index.js', (m, _e, req) => { got = req('./helper.js').tag; m.exports = () => {}; });
    }, 'index.js');
    const stagedC = k.stagePluginHandle({ pluginId: 'com.ex.c', displayName: 'C', version: '1.0.0', trustLevel: 'restricted', capabilities: ['renderer'] }, hostToken, null);
    const runC = await k.runStagedModuleBundle(stagedC.runNonce, (defineJs) => {
      defineJs('../escape/../index.js', (m) => { m.exports = () => {}; });
    }, '../escape/../index.js');
    const errs = k.getErrors(hostToken);
    return { splitHits, speciesHits, got, runBOk: runB.ok, runCOk: runC.ok, errsIsArr: Array.isArray(errs) };
  } finally {
    String.prototype[Symbol.split] = origSplit;
    if (origSpeciesDesc) Object.defineProperty(Array, Symbol.species, origSpeciesDesc);
    else delete Array[Symbol.species];
  }
})().then(
  (res) => writeOut(origJsonStringify(res) + '\\n'),
  (err) => { process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { kernelBundlePath }
  );
  assert.equal(resVm.splitHits, 0);
  assert.equal(resVm.speciesHits, 0);
  assert.equal(resVm.got, 'REAL_HELPER');
  assert.equal(resVm.runBOk, true);
  assert.equal(resVm.runCOk, false);
  assert.equal(resVm.errsIsArr, true);

  // 2. Remote Web createRemoteHostTransport shadows Object.prototype.then before freeze
  const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
  const transport = createRemoteHostTransport({ win: { location: { origin: 'https://example.com' } } });
  assert.equal(Object.prototype.hasOwnProperty.call(transport, 'then'), true);
  assert.equal(transport.then, undefined);
  let protoThenHits = 0;
  Object.defineProperty(Object.prototype, 'then', {
    configurable: true,
    writable: true,
    value() {
      protoThenHits += 1;
    },
  });
  try {
    const resolvedTransport = await Promise.resolve(transport);
    assert.equal(resolvedTransport, transport);
    assert.equal(protoThenHits, 0);
  } finally {
    delete Object.prototype.then;
  }

  // 3. storage-v3 handles non-Error throws without ReferenceError across all catch paths
  const storageErrors = [];
  const throwingLs = {
    getItem() {
      throw 'RAW_GET_ERR';
    },
    setItem() {
      throw 'RAW_SET_ERR';
    },
  };
  const s3Host = createStorageV3(
    { localStorage: throwingLs },
    {
      getHostBridge: () => ({
        getStoragePersistenceMode() {
          throw 'RAW_MODE_ERR';
        },
        writePluginStorage() {
          return Promise.resolve({ ok: true });
        },
      }),
      onError(pid, msg) {
        storageErrors.push({ pid, msg });
      },
    }
  );
  const psHost = s3Host.createPluginStorage('com.ex.s3host', { maxBytes: 4096 });
  assert.equal(psHost.getPersistenceMode(), 'host-file');
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_MODE_ERR')), true);

  const s3Local = createStorageV3(
    { localStorage: throwingLs },
    {
      getHostBridge: () => null,
      onError(pid, msg) {
        storageErrors.push({ pid, msg });
      },
    }
  );
  const psLocal = s3Local.createPluginStorage('com.ex.s3local', { maxBytes: 4096 });
  assert.equal(psLocal.getPersistenceMode(), 'local-storage');
  await assert.rejects(() => psLocal.set('k', 'v'), /ERR_STORAGE_WRITE_FAILED/);
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_GET_ERR')), true);
  assert.equal(storageErrors.some((e) => e.msg.includes('RAW_SET_ERR')), true);

  // 4. ui-schema-renderer & toast-manager report isolated callback errors to onError
  const uiCallbackErrors = [];
  const host = createTestHost({ surface: 'desktop' });
  const container = host.doc.createElement('div');
  const ctrl = createSchemaUiController(host.doc, container, {
    tree: {
      type: 'stack',
      children: [{ type: 'button', id: 'btn1', label: 'Go', actionId: 'act1' }],
    },
    onAction() {
      throw new Error('ACTION_BOOM');
    },
    onError(err, kind) {
      uiCallbackErrors.push({ kind, msg: err && err.message });
    },
  });
  const btn = container.querySelector('button');
  btn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(uiCallbackErrors.some((e) => e.kind === 'onAction' && e.msg === 'ACTION_BOOM'), true);
  assert.ok(ctrl.getElementById('btn1'));

  const toastErrors = [];
  const createdButtons = [];
  const origCreateEl = host.doc.createElement.bind(host.doc);
  host.doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (String(tag).toLowerCase() === 'button') createdButtons.push(el);
    return el;
  };
  const tm = createToastAndDialogManager(host.doc, host.win, {
    onError(pid, msg) {
      toastErrors.push({ pid, msg });
    },
  });
  tm.showToast(
    { pluginId: 'com.ex.toast', displayName: 'T' },
    {
      message: 'hi',
      action: {
        label: 'Run',
        onClick() {
          throw new Error('TOAST_BOOM');
        },
      },
    }
  );
  const toastBtn = createdButtons.find((b) => b.className === 'ag-toast-btn');
  assert.ok(toastBtn, 'Expected toast action button to be created');
  toastBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(toastErrors.some((e) => e.pid === 'com.ex.toast' && e.msg.includes('TOAST_BOOM')), true);
  tm.dispose();
}));

test('TC-V600-49: shared-world promise-safe/service-bus resist prototype.then & null-proto spoofing, ui-schema-renderer reads liveSpec after update(), and host-settings-ui enforces getOwn & timer disposal', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0096', async () => {
  const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
  const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

  // 1. Isolated process checks with Array.prototype.then, Function.prototype.then, and Object.prototype.then poisoning on frozen values
  const promiseSafePath = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
  const combinedRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const ps = require(payload.promiseSafePath);
const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const origArrThen = Object.getOwnPropertyDescriptor(Array.prototype, 'then');
const origFnThen = Object.getOwnPropertyDescriptor(Function.prototype, 'then');
let thenTrapHits = 0;
const trap = () => { thenTrapHits += 1; return function(res) { res('HIJACKED'); }; };
const restore = () => {
  if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen); else delete Object.prototype.then;
  if (origArrThen) Object.defineProperty(Array.prototype, 'then', origArrThen); else delete Array.prototype.then;
  if (origFnThen) Object.defineProperty(Function.prototype, 'then', origFnThen); else delete Function.prototype.then;
};
const frozenObj = Object.freeze({ safe: 42 });
const frozenArr = Object.freeze([1, 2, 3]);
const frozenFn = Object.freeze(function demo() { return 7; });
Object.defineProperty(Object.prototype, 'then', { configurable: true, get: trap });
Object.defineProperty(Array.prototype, 'then', { configurable: true, get: trap });
Object.defineProperty(Function.prototype, 'then', { configurable: true, get: trap });
const run = (async () => {
  const obs1 = ps.observeAsyncValue(frozenObj, () => {}, () => {});
  const obs2 = ps.observeAsyncValue(frozenArr, () => {}, () => {});
  const obs3 = ps.observeAsyncValue(frozenFn, () => {}, () => {});
  const r1 = await ps.makeResolvedPromise(frozenObj);
  const r2 = await ps.makeResolvedPromise(frozenArr);
  const r3 = await ps.makeResolvedPromise(frozenFn);
  const shadowedObj = ps.shadowThenableOnResolvedValue(frozenObj);
  restore();
  return {
    obs1Async: obs1.isAsync,
    obs2Async: obs2.isAsync,
    obs3Async: obs3.isAsync,
    r1Safe: r1.safe,
    r2Len: r2.length,
    r3Type: typeof r3,
    shadowThen: shadowedObj.then,
    shadowSafe: shadowedObj.safe,
    thenTrapHits,
  };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { promiseSafePath }
  );
  assert.equal(combinedRes.obs1Async, false);
  assert.equal(combinedRes.obs2Async, false);
  assert.equal(combinedRes.obs3Async, false);
  assert.equal(combinedRes.r1Safe, 42);
  assert.equal(combinedRes.r2Len, 3);
  assert.equal(combinedRes.r3Type, 'function');
  assert.equal(combinedRes.thenTrapHits, 0, 'Poisoned Object/Array/Function.prototype.then must never fire on frozen non-promises');
  assert.equal(combinedRes.shadowThen, undefined);
  assert.equal(combinedRes.shadowSafe, 42);

  // Isolated child processes without Object.prototype.then poisoning verify non-Object built-in prototypes (Array/Function) independently
  for (const protoTarget of ['Array.prototype', 'Function.prototype']) {
    const isoRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const isoPs = require(payload.promiseSafePath);
const targetProto = payload.protoTarget === 'Array.prototype' ? Array.prototype : Function.prototype;
const origDesc = Object.getOwnPropertyDescriptor(targetProto, 'then');
let isoHits = 0;
Object.defineProperty(targetProto, 'then', {
  configurable: true,
  get() { isoHits += 1; return function(res) { res('HIJACKED'); }; },
});
const sampleVal = payload.protoTarget === 'Array.prototype'
  ? Object.freeze([10, 20])
  : Object.freeze(function f() { return 9; });
const restore = () => {
  if (origDesc) Object.defineProperty(targetProto, 'then', origDesc); else delete targetProto.then;
};
const run = (async () => {
  const resolvedIso = await isoPs.makeResolvedPromise(sampleVal);
  restore();
  return { isoHits, len: Array.isArray(resolvedIso) ? resolvedIso.length : null, type: typeof resolvedIso };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
      { promiseSafePath, protoTarget }
    );
    assert.equal(isoRes.isoHits, 0, `${protoTarget}.then alone must be shadowed even when Object.prototype.then is clean`);
    if (protoTarget === 'Array.prototype') assert.equal(isoRes.len, 2);
    else assert.equal(isoRes.type, 'function');
  }
  const ps = require(promiseSafePath);

  // Synchronous throw inside onFailed must be contained inside a rejected promise (never escape synchronously)
  let onFailedCalled = false;
  let safePromise = null;
  assert.doesNotThrow(() => {
    safePromise = ps.invokePromiseSafe(
      () => {
        throw new Error('SYNC_BOOM');
      },
      () => {},
      () => {
        onFailedCalled = true;
        throw new Error('ON_FAILED_SYNC_THROW');
      }
    );
  });
  await assert.rejects(() => safePromise, /ON_FAILED_SYNC_THROW/);
  assert.equal(onFailedCalled, true);

  // 2. service-bus uses isNativePromise (ignores null-proto custom thenables, awaits Promise subclasses) and reports bus errors
  const busErrors = [];
  const bus = createServiceBus({
    onError: (pid, detail) => busErrors.push({ pid, detail }),
  });
  const providerMeta = {
    pluginId: 'com.ex.p1',
    trustLevel: 'trusted',
    permissions: {
      services: {
        provide: [
          { name: 'com.ex.p1.sync-thenable', allowedCallers: ['com.ex.p2'] },
          { name: 'com.ex.p1.sub-promise', allowedCallers: ['com.ex.p2'] },
        ],
        consume: [],
      },
    },
  };
  const callerMeta = {
    pluginId: 'com.ex.p2',
    trustLevel: 'trusted',
    permissions: {
      services: {
        provide: [],
        consume: ['com.ex.p1.sync-thenable', 'com.ex.p1.sub-promise'],
      },
    },
  };
  class SubPromise extends Promise {}
  let thenCalled = false;
  bus.provide(providerMeta, 'com.ex.p1.sync-thenable', {
    fn: () => Object.assign(Object.create(null), { then: () => { thenCalled = true; throw new Error('SHOULD_NOT_BE_AWAITED'); }, value: 99 }),
  });
  bus.provide(providerMeta, 'com.ex.p1.sub-promise', {
    fn: () => new SubPromise((resolve) => setTimeout(() => resolve({ ok: true, from: 'subclass' }), 5)),
  });
  assert.throws(
    () => bus.call('com.ex.p2', 'com.ex.p1.sync-thenable', 'fn', []),
    /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/
  );
  assert.equal(thenCalled, false, 'service-bus must not treat null-proto custom thenable as native Promise');
  const subRet = await bus.call('com.ex.p2', 'com.ex.p1.sub-promise', 'fn', []);
  assert.equal(subRet.from, 'subclass');
  assert.equal(busErrors.length, 0, 'service-bus clean calls must record zero onError diagnostics');

  // 3. ui-schema-renderer controller.update() updates live button actionId/payload and toggle/input/tabs fields
  const makeMockEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      children,
      childNodes: children,
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { if (c.parentNode && c.parentNode !== el) c.parentNode.removeChild(c); const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); c.parentNode = el; children.push(c); return c; },
      insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = el; const idx = ref ? children.indexOf(ref) : -1; if (idx < 0) children.push(c); else children.splice(idx, 0, c); return c; },
      removeChild(c) { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); c.parentNode = null; return c; },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) el.appendChild(n); },
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push(fn); },
      removeEventListener(type, fn) { const arr = listeners.get(type); if (arr) { const i = arr.indexOf(fn); if (i >= 0) arr.splice(i, 1); } },
      dispatchEvent(ev) { const arr = listeners.get(ev.type) || []; for (const fn of arr.slice()) fn(ev); },
      focus() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => {
          for (const ch of n.children || []) {
            if (sel === 'button' && ch.tagName === 'BUTTON') out.push(ch);
            else if (sel === 'input' && ch.tagName === 'INPUT') out.push(ch);
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
    };
    return el;
  };
  const mockDoc = {
    createElement: (tag) => makeMockEl(tag),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
  };
  const uiRoot = makeMockEl('div');
  const dispatchedActions = [];
  const dispatchedChanges = [];
  const ctrl = createSchemaUiController(mockDoc, uiRoot, {
    tree: {
      type: 'stack',
      children: [
        { type: 'button', id: 'btn1', label: 'Run V1', actionId: 'act.v1', payload: { step: 1 } },
        { type: 'toggle', id: 'tog1', label: 'Flag', field: 'flagV1' },
      ],
    },
    state: { flagV1: false, flagV2: true },
    onAction: (ev) => dispatchedActions.push({ actionId: ev.actionId, payload: ev.payload }),
    onChange: (ev) => dispatchedChanges.push({ field: ev.field, value: ev.value }),
  });
  ctrl.update(
    {
      type: 'stack',
      children: [
        { type: 'button', id: 'btn1', label: 'Run V2', actionId: 'act.v2', payload: { step: 2 } },
        { type: 'toggle', id: 'tog1', label: 'Flag', field: 'flagV2' },
      ],
    },
    { flagV1: false, flagV2: true }
  );
  const btns = uiRoot.querySelectorAll('button');
  assert.ok(btns.length >= 1);
  btns[0].dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(dispatchedActions, [{ actionId: 'act.v2', payload: { step: 2 } }]);
  const inputs = uiRoot.querySelectorAll('input');
  assert.ok(inputs.length >= 1);
  inputs[0].checked = false;
  inputs[0].dispatchEvent({ type: 'change', isTrusted: true, target: inputs[0] });
  assert.deepEqual(dispatchedChanges, [{ field: 'flagV2', value: false }]);
  if (typeof ctrl.unmount === 'function') ctrl.unmount();

  // 4. host-settings-ui ignores polluted Object.prototype.state & liveMainHookBundleSha256 via getOwn() on live mounted approve click
  const { createTestHost } = require('../../packages/sdk/src/test-host');
  const thUi = createTestHost({ surface: 'desktop', hostVersion: '6.0.0' });
  const { doc: uiDoc, win: uiWin } = thUi;
  const capturedRoots = [];
  const origCreateEl = uiDoc.createElement.bind(uiDoc);
  uiDoc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (typeof el.attachShadow === 'function') {
      const origAttach = el.attachShadow.bind(el);
      el.attachShadow = (init) => {
        const sr = origAttach(init);
        capturedRoots.push(sr);
        return sr;
      };
    }
    return el;
  };
  const sModal = uiDoc.createElement('div');
  const sAside = uiDoc.createElement('aside');
  const sNav = uiDoc.createElement('div');
  const sAccountBtn = uiDoc.createElement('button');
  sAccountBtn.textContent = 'Account';
  const sGeneralBtn = uiDoc.createElement('button');
  sGeneralBtn.textContent = 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(sGeneralBtn);
  sAside.appendChild(sNav);
  const sMain = uiDoc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  uiDoc.body.appendChild(sModal);

  let approvedPid = null;
  let approvedOpts = null;
  const realAddonSha = 'a'.repeat(64);
  const uiInstance = createHostSettingsUi(uiDoc, uiWin, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => ({
        ok: true,
        hostVersion: '6.0.0',
        addons: [
          {
            pluginId: 'com.ex.trust49',
            displayName: 'Trust49',
            version: '1.0.0',
            enabled: true,
            trustLevel: 'trusted',
            trustApproved: false,
            capabilities: ['renderer'],
            rendererMode: 'bundle',
            liveRendererBundleSha256: realAddonSha,
          },
        ],
      }),
      approveAddonTrust: async (pid, opts) => {
        approvedPid = pid;
        approvedOpts = opts;
        // Intentionally omit own `state` property so polluted Object.prototype.state would be picked up if getOwn() regressed
        return { ok: true };
      },
    },
  });
  Object.defineProperty(Object.prototype, 'liveMainHookBundleSha256', { configurable: true, writable: true, value: 'f'.repeat(64) });
  Object.defineProperty(Object.prototype, 'state', { configurable: true, writable: true, value: { addons: [{ pluginId: 'forged' }] } });
  try {
    assert.equal(uiInstance.start(), true);
    const addonNavBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(addonNavBtn, 'Addon Manager nav button must be mounted');
    addonNavBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    const findButtons = (root) => {
      const out = [];
      const q = [root];
      while (q.length > 0) {
        const n = q.shift();
        if (!n) continue;
        if (n.tagName === 'BUTTON') out.push(n);
        for (const ch of n.children || []) q.push(ch);
      }
      return out;
    };
    const approveBtn = await waitForCondition(() =>
      capturedRoots
        .flatMap((sr) => findButtons(sr))
        .find((b) => typeof b.getAttribute === 'function' && b.getAttribute('data-ah-approve-trust') === 'com.ex.trust49')
    );
    assert.ok(approveBtn, 'Mounted host-settings-ui must render Approve button for pending addon');
    approveBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    const confirmBtn = await waitForCondition(() =>
      capturedRoots
        .flatMap((sr) => findButtons(sr))
        .find((b) => typeof b.getAttribute === 'function' && b.getAttribute('data-ah-approve-confirm') === 'com.ex.trust49')
    );
    assert.ok(confirmBtn, 'Clicking Approve must open 2-step trust confirmation button');
    confirmBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await waitForCondition(() => approvedPid === 'com.ex.trust49' && approvedOpts !== null);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(approvedPid, 'com.ex.trust49');
    assert.ok(approvedOpts && typeof approvedOpts === 'object', 'approveAddonTrust must be invoked on button click');
    assert.equal(approvedOpts.expectedRendererBundleSha256, realAddonSha);
    assert.equal(
      approvedOpts.expectedMainHookBundleSha256,
      undefined,
      'Polluted Object.prototype.liveMainHookBundleSha256 must NOT leak into approveAddonTrust opts'
    );
    const collectShadowText = (root) => {
      if (!root) return '';
      let txt = typeof root.textContent === 'string' && (!root.children || root.children.length === 0) ? root.textContent : '';
      for (const ch of root.children || []) txt += ' ' + collectShadowText(ch);
      return txt;
    };
    const renderedText = capturedRoots.map((sr) => collectShadowText(sr)).join(' ');
    assert.equal(
      renderedText.includes('forged'),
      false,
      'Polluted Object.prototype.state must NOT be rendered when approveAddonTrust omits own state'
    );
    uiInstance.dispose();
  } finally {
    delete Object.prototype.liveMainHookBundleSha256;
    delete Object.prototype.state;
  }
}));

test('TC-V600-69: renderer promise-safe 6 built-in protos/Proxy/frozen Date-Map/isNativePromise, section-action-registry catch safety, ui-schema revert/invalidTree, and context-v3 async dispose & sync net.fetch', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0097', async () => {
  const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
  const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');

  // 1. Isolated process: promise-safe frozen fake/real Promise, poisoned Object/URL.prototype.then, frozen Date/Map preservation
  const psPath = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
  const psRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const origPromThen = Promise.prototype.then;
const writeOut = process.stdout.write.bind(process.stdout);
const ps = require(payload.psPath);
const fakeFrozen = Object.freeze(Object.create(Promise.prototype));
const fakeIsNative = ps.isNativePromise(fakeFrozen);
const realFrozen = Object.freeze(Promise.resolve(123));
const realIsNative = ps.isNativePromise(realFrozen);
const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const origUrlThen = Object.getOwnPropertyDescriptor(URL.prototype, 'then');
let trapCount = 0;
const restore = () => {
  if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen); else delete Object.prototype.then;
  if (origUrlThen) Object.defineProperty(URL.prototype, 'then', origUrlThen); else delete URL.prototype.then;
};
const run = (async () => {
  const hardenedVal = await ps.hardenReturnedPromise(realFrozen);
  Object.defineProperty(Object.prototype, 'then', { configurable: true, get() { trapCount += 1; return (r) => r('HIJACK'); } });
  Object.defineProperty(URL.prototype, 'then', { configurable: true, get() { trapCount += 1; return (r) => r('HIJACK'); } });
  const fDate = Object.freeze(new Date(1700000000000));
  const fMap = Object.freeze(new Map([['a', 1]]));
  const rDate = await ps.makeResolvedPromise(fDate);
  const rMap = await ps.makeResolvedPromise(fMap);
  restore();
  return { fakeIsNative, realIsNative, hardenedVal, dateMs: rDate.getTime(), mapA: rMap.get('a'), trapCount };
})();
origPromThen.call(
  run,
  (res) => { restore(); writeOut(origJsonStringify(res) + '\\n'); },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { psPath }
  );
  assert.equal(psRes.fakeIsNative, false);
  assert.equal(psRes.realIsNative, true);
  assert.equal(psRes.hardenedVal, 123);
  assert.equal(psRes.dateMs, 1700000000000);
  assert.equal(psRes.mapA, 1);
  assert.equal(psRes.trapCount, 0);

  // 2. section-action-registry syncDomNow remount removeChild error must report context cleanly without ReferenceError
  const sErrs = [];
  const makeRegNode = (tag) => {
    const attrs = new Map();
    const children = [];
    const node = {
      tagName: String(tag || 'DIV').toUpperCase(),
      nodeType: 1,
      parentNode: null,
      isConnected: true,
      style: {},
      children,
      childNodes: children,
      get firstChild() { return children[0] || null; },
      setAttribute(k, v) { attrs.set(String(k), String(v)); },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      removeAttribute(k) { attrs.delete(String(k)); },
      appendChild(c) { c.parentNode = node; children.push(c); return c; },
      insertBefore(c, ref) {
        c.parentNode = node;
        const idx = ref ? children.indexOf(ref) : -1;
        if (idx < 0) children.push(c);
        else children.splice(idx, 0, c);
        return c;
      },
      removeChild(c) {
        const idx = children.indexOf(c);
        if (idx >= 0) children.splice(idx, 1);
        c.parentNode = null;
        return c;
      },
      replaceChildren(...nodes) {
        children.length = 0;
        for (const n of nodes) node.appendChild(n);
      },
      remove() {
        if (node.parentNode && typeof node.parentNode.removeChild === 'function') {
          node.parentNode.removeChild(node);
        }
      },
      addEventListener() {},
      removeEventListener() {},
    };
    return node;
  };
  const parentEl1 = makeRegNode('div');
  parentEl1.removeChild = () => {
    throw new Error('DOM_REMOVE_FAIL');
  };
  const parentEl2 = makeRegNode('div');
  let activeHeaderParent = parentEl1;
  const fakeBody = makeRegNode('body');
  fakeBody.querySelector = (sel) => (sel === '.hdr' ? activeHeaderParent : null);
  fakeBody.querySelectorAll = (sel) => (sel === '.hdr' ? [activeHeaderParent] : []);
  const fakeHead = makeRegNode('head');
  const fakeDoc = {
    head: fakeHead,
    body: fakeBody,
    documentElement: fakeBody,
    querySelector: (sel) => (sel === '.hdr' ? activeHeaderParent : null),
    querySelectorAll: (sel) => (sel === '.hdr' ? [activeHeaderParent] : []),
    createElement: (tag) => makeRegNode(tag),
  };
  const sReg = createSectionActionRegistry(fakeDoc, {}, {
    uiSectionTargets: { header: { containerSelectors: ['.hdr'] } },
    onError: (ctxName) => sErrs.push(ctxName),
  });
  sReg.registerSectionAction('com.ex.s69', { id: 'a1', target: 'header', label: 'A', onClick: () => {} });
  sReg.syncDomNow();
  assert.equal(parentEl1.children.length, 1, 'initial syncDomNow must mount action group into first header container');
  // Detach mounted group and switch resolved container so remount invokes parentEl1.removeChild(grp) and throws
  parentEl1.children[0].isConnected = false;
  activeHeaderParent = parentEl2;
  assert.doesNotThrow(() => sReg.syncDomNow());
  assert.ok(
    sErrs.includes('remountRemoveGroup:header'),
    `section-action-registry must report remountRemoveGroup:header on removeChild throw, got: ${JSON.stringify(sErrs)}`
  );
  assert.equal(parentEl2.children.length, 1, 'remount must still attach fresh group to new header container');
  assert.doesNotThrow(() => sReg.dispose());

  // 3. ui-schema-renderer: emitChange invalidates signature so reverting to initial state updates DOM, and invalidTree does not mutate state
  const makeEl = (tag) => {
    const listeners = new Map();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      nodeType: 1,
      style: {},
      className: '',
      textContent: '',
      value: '',
      checked: false,
      disabled: false,
      children,
      childNodes: children,
      parentNode: null,
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      removeAttribute(k) { attrs.delete(k); },
      appendChild(c) { c.parentNode = el; children.push(c); return c; },
      insertBefore(c) { c.parentNode = el; children.push(c); return c; },
      removeChild(c) { const i = children.indexOf(c); if (i >= 0) children.splice(i, 1); c.parentNode = null; return c; },
      remove() { if (el.parentNode) el.parentNode.removeChild(el); },
      replaceChildren(...nodes) { children.length = 0; for (const n of nodes) el.appendChild(n); },
      addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
      removeEventListener() {},
      dispatchEvent(ev) { for (const fn of (listeners.get(ev.type) || []).slice()) fn(ev); },
      focus() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = (n) => { for (const ch of n.children || []) { if (ch.tagName === sel.toUpperCase()) out.push(ch); walk(ch); } };
        walk(el);
        return out;
      },
    };
    return el;
  };
  const uiDoc = { createElement: (t) => makeEl(t), createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }) };
  const root = makeEl('div');
  const tree = { type: 'stack', children: [{ type: 'toggle', id: 't1', label: 'Flag', field: 'on' }] };
  const ctrl = createSchemaUiController(uiDoc, root, { tree, state: { on: false }, onChange() {} });
  const inp = root.querySelectorAll('input')[0];
  inp.checked = true;
  inp.dispatchEvent({ type: 'change', isTrusted: true, target: inp });
  // Revert to initial state { on: false } MUST apply even though signature matched initial render
  ctrl.update(tree, { on: false });
  assert.equal(inp.checked, false, 'Reverting state after user change must update controlled input');
  assert.throws(() => ctrl.update({ type: 'not-a-valid-node-type' }, { on: true }));
  assert.equal(ctrl.getState().on, false, 'Invalid tree update must not corrupt currentState');

  // 4. context-v3: async rejecting tracker.dispose() causes 0 unhandledRejection, cleanup continues, and sync netFetch resolves without hanging
  let unhandledCount = 0;
  const onUnhandled = () => { unhandledCount += 1; };
  process.on('unhandledRejection', onUnhandled);
  try {
    const ac = new AbortController();
    const ctxV3 = createAddonContextV3({
      pluginMeta: {
        pluginId: 'com.ex.c69',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      doc: {
        readyState: 'complete',
        visibilityState: 'visible',
        body: makeEl('body'),
        documentElement: makeEl('html'),
        createElement: (t) => {
          const el = makeEl(t);
          Object.defineProperty(el, 'attachShadow', {
            value: () => makeEl('#shadow-root'),
            enumerable: false,
            configurable: true,
          });
          return el;
        },
        addEventListener() {},
        removeEventListener() {},
      },
      win: { addEventListener() {}, removeEventListener() {} },
      hostBridge: {
        netFetch: () => ({ ok: true, status: 200, headers: {}, bodyText: 'SYNC_OK' }),
      },
      storageV3: createStorageV3(null, {}),
      themeAndI18n: {
        getSnapshot: () => ({ mode: 'dark', locale: 'en' }),
        buildTokenCss: () => '',
        createThemeHandle: () => ({ onDidChange: () => () => {} }),
        createI18nHandle: () => ({ t: (k) => k, getLocale: () => 'en', onDidChange: () => () => {} }),
      },
      placementEngine: {
        trackElementPlacement: () => ({
          dispose: () => Promise.reject(new Error('ASYNC_TRACKER_BOOM')),
          reposition() {},
        }),
      },
      assertActive: () => {},
      addDisposer: () => {},
      addManagedListener: () => () => { throw new Error('LISTENER_RM_BOOM'); },
    });
    const resSyncNet = await ctxV3.net.fetch('https://api.example.com/data', { signal: ac.signal });
    assert.equal(resSyncNet.ok, true);
    assert.equal(resSyncNet.bodyText, 'SYNC_OK');

    let onCloseCalled = false;
    const pop = ctxV3.ui.openPopup({
      anchor: makeEl('button'),
      tree: { type: 'text', text: 'hi' },
      onClose: () => { onCloseCalled = true; },
    });
    pop.close();
    await waitForCondition(() => onCloseCalled);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(onCloseCalled, true, 'onClose must still run when tracker.dispose rejects and cleanup throws');
    assert.equal(unhandledCount, 0, 'Async tracker.dispose rejection must never leak unhandledRejection');
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
}));
