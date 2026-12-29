'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  promiseSafe,
  domGuard,
  remoteBootstrap,
  remoteBridgeMod,
  remoteTransportMod,
  createToastAndDialogManager,
  createAddonContextV3,
  createThemeAndI18n,
  createServiceBus,
  buildRemoteRuntimeBundleSource,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  CORE_ERROR_CODES,
  CONFIG_SNAPSHOT_STATUSES,
  SHADOW_MODES,
  PROMISE_SAFE_FILE,
  makeDeferred,
  waitForCondition,
  runIsolatedNodeCjs,
  withFreshCapturedWarn,
  makeFakeDom,
  makePackedAddon,
  loadFreshDomGuard,
  loadFreshRemoteBootstrap,
} = require('./v600-renderer-and-remote-web-boundaries.helpers');
veridgerKind('UNIT');

test('promise-safe: isNativePromise handles frozen/non-extensible, non-configurable constructor, null-proto, cross-realm Promises, and silenceTransientPromise', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0431', async () => {
  const unhandled = [];
  const onUnhandled = (err) => unhandled.push(err);
  process.on('unhandledRejection', onUnhandled);

  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);

  try {
    // Frozen and non-extensible objects: genuine native Promise vs fake objects
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Promise.resolve(1))), true);
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Object.create(null))), false);
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Object.create(Promise.prototype))), false);

    // Non-configurable own constructor on fake vs genuine Promise
    const fakeNonConfigCtor = Object.create(Promise.prototype);
    Object.defineProperty(fakeNonConfigCtor, 'constructor', {
      value: Promise,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    assert.equal(promiseSafe.isNativePromise(fakeNonConfigCtor), false);

    const genuineNonConfigCtor = Promise.resolve('ok');
    Object.defineProperty(genuineNonConfigCtor, 'constructor', {
      value: Promise,
      writable: false,
      configurable: false,
      enumerable: false,
    });
    assert.equal(promiseSafe.isNativePromise(genuineNonConfigCtor), true);

    // Frozen native Promise with frozen prototype, poisoned Symbol.species, deleted Symbol.species, and mismatched prototype
    // tested in isolated child Node processes (multi-realm V8 Promise checks run in Chromium iframe E2E).
    const frozenOkRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const ps = require(payload.psFile);
Object.freeze(Promise.prototype);
const frozenP = Object.freeze(Promise.resolve(77));
const isNative = ps.isNativePromise(frozenP);
ps.observeAsyncValue(frozenP, (v) => v + 1).promise.then((val) => {
  process.stdout.write(JSON.stringify({ isNative, val }) + '\\n');
});
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    assert.equal(frozenOkRes.isNative, true);
    assert.equal(frozenOkRes.val, 78);

    const poisonSpeciesRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
const ps = require(payload.psFile);
Object.defineProperty(Promise, Symbol.species, {
  configurable: true,
  get() { return function Hijack() {}; },
});
Object.freeze(Promise.prototype);
const frozenPoison = Object.freeze(Promise.resolve(1));
const restoreSpecies = () => {
  if (origSpeciesDesc) Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
  else delete Promise[Symbol.species];
};
const obs = ps.observeAsyncValue(frozenPoison);
origPromThen.call(
  obs.promise,
  () => { restoreSpecies(); process.stdout.write(JSON.stringify({ rejectedMsg: '' }) + '\\n'); },
  (err) => { restoreSpecies(); process.stdout.write(JSON.stringify({ rejectedMsg: err && err.message ? err.message : String(err) }) + '\\n'); }
);
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    // In same-realm Node, staticCtor === captured Promise lets isNativePromise pass while attachNativeRaw still fails closed
    // (cross-realm poisoned Symbol.species isNativePromise === false is verified in Chromium iframe E2E).
    assert.match(poisonSpeciesRes.rejectedMsg, /ERR_PROMISE_UNSAFE/);

    const deletedSpeciesRes = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const ps = require(payload.psFile);
delete Promise[Symbol.species];
Object.freeze(Promise.prototype);
const realDeleted = Object.freeze(Promise.resolve(1));
const fakeDeleted = Object.freeze(Object.create(Promise.prototype));
const fakeProto = Object.create(null);
fakeProto.constructor = Promise;
Object.freeze(fakeProto);
const mismatchObj = Object.freeze(Object.create(fakeProto));
process.stdout.write(JSON.stringify({
  realIsNative: ps.isNativePromise(realDeleted),
  fakeIsNative: ps.isNativePromise(fakeDeleted),
  mismatchIsNative: ps.isNativePromise(mismatchObj),
}) + '\\n');
`,
      { psFile: PROMISE_SAFE_FILE }
    );
    assert.equal(deletedSpeciesRes.realIsNative, true);
    assert.equal(deletedSpeciesRes.fakeIsNative, false);
    assert.equal(deletedSpeciesRes.mismatchIsNative, false);

    // Non-extensible object with own constructor set to a Proxy function: Function.prototype.toString throws on Proxy
    // in isNativePromiseCtorSpeciesSafe catch path, returning false cleanly
    const proxyCtorTarget = function ProxyCtor() {};
    Object.defineProperty(proxyCtorTarget, Symbol.species, {
      configurable: true,
      get() {
        return proxyCtorTarget;
      },
    });
    const proxyCtor = new Proxy(proxyCtorTarget, {});
    const frozenProxyCtor = Object.freeze({ constructor: proxyCtor });
    assert.equal(promiseSafe.isNativePromise(frozenProxyCtor), false);

    // Proxy whose deleteProperty throws exercises restoreOwnConstructor warning path
    const throwingRestoreProxy = new Proxy(
      {},
      {
        deleteProperty() {
          throw new Error('DELETE_TRAP_FAIL');
        },
      }
    );
    assert.equal(promiseSafe.isNativePromise(throwingRestoreProxy), false);

    // pinSafePromiseConstructor on Proxy whose defineProperty throws an unserializable error fails closed and warns
    const unserializableErr = Object.create(null);
    const throwingDefineProxy = new Proxy(
      {},
      {
        defineProperty() {
          throw unserializableErr;
        },
      }
    );
    assert.throws(
      () => promiseSafe.pinSafePromiseConstructor(throwingDefineProxy, 'ERR_CUSTOM_UNSAFE'),
      /ERR_CUSTOM_UNSAFE/
    );

    // Temporarily poison Promise[Symbol.species] to exercise the Promise.resolve brand probe + silenceTransientPromise
    Object.defineProperty(Promise, Symbol.species, {
      configurable: true,
      get() {
        throw new Error('SPECIES_POISONED');
      },
    });

    // Genuine frozen Promise is still recognized via _PromiseResolve identity without triggering species
    assert.equal(promiseSafe.isNativePromise(Object.freeze(Promise.resolve(99))), true);

    // Frozen fake object with Promise.prototype triggers _PromiseResolve -> resolved !== val -> silenceTransientPromise(resolved) -> false
    const frozenFakeWithProto = Object.freeze(Object.create(Promise.prototype));
    assert.equal(promiseSafe.isNativePromise(frozenFakeWithProto), false);

    // Drain microtasks and Node's unhandledRejection notification turn without a fixed timer sleep
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(unhandled.length, 0);
  } finally {
    if (origSpeciesDesc) {
      Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
    }
    process.removeListener('unhandledRejection', onUnhandled);
  }
}));

test('promise-safe: hardenReturnedPromise handles frozen/non-configurable Promises and ignores Proxy Symbol.species traps', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0432', async () => {
  const frozenP = Object.freeze(Promise.resolve('frozen-val'));
  const hardenedFrozen = promiseSafe.hardenReturnedPromise(frozenP);
  assert.notEqual(hardenedFrozen, frozenP);
  assert.equal(await hardenedFrozen, 'frozen-val');

  // Promise with non-configurable own `then` cannot be mutated in-place and must be wrapped safely
  const nonConfigThenP = Promise.resolve('non-config-then');
  Object.defineProperty(nonConfigThenP, 'then', {
    value: Promise.prototype.then,
    writable: false,
    enumerable: false,
    configurable: false,
  });
  const hardenedNonConfig = promiseSafe.hardenReturnedPromise(nonConfigThenP);
  assert.notEqual(hardenedNonConfig, nonConfigThenP);
  assert.equal(await hardenedNonConfig, 'non-config-then');

  // Native Promise with a Proxy constructor trapping Symbol.species: constructor pinning must bypass the trap
  let speciesTrapCalls = 0;
  const trappingCtor = new Proxy(function FakePromise() {}, {
    get(target, prop, receiver) {
      if (prop === Symbol.species) {
        speciesTrapCalls += 1;
        throw new Error('MALICIOUS_SPECIES_TRAP');
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  const pWithTrappingCtor = Promise.resolve(123);
  Object.defineProperty(pWithTrappingCtor, 'constructor', {
    value: trappingCtor,
    writable: true,
    enumerable: false,
    configurable: true,
  });

  const observed = promiseSafe.observeAsyncValue(pWithTrappingCtor, (v) => v * 2);
  assert.equal(observed.isAsync, true);
  assert.equal(await observed.promise, 246);
  assert.equal(speciesTrapCalls, 0);
  // Original own constructor descriptor must be restored after safe attachment
  assert.equal(Object.getOwnPropertyDescriptor(pWithTrappingCtor, 'constructor').value, trappingCtor);
}));

test('promise-safe: poisoned built-in prototypes (.then) are masked on frozen instances without breaking internal slots or Proxy edge cases', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0433', async () => {
  const protos = [
    Date.prototype,
    Map.prototype,
    Set.prototype,
    Array.prototype,
    RegExp.prototype,
    Error.prototype,
    Object.prototype,
  ];
  const savedDescs = protos.map((proto) => [proto, Object.getOwnPropertyDescriptor(proto, 'then')]);
  let poisonHits = 0;
  const poisonFn = function poisonedProtoThen() {
    poisonHits += 1;
    throw new Error('BUILT_IN_PROTO_THEN_EXECUTED');
  };

  try {
    for (const proto of protos) {
      Object.defineProperty(proto, 'then', {
        value: poisonFn,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }

    const frozenDate = Object.freeze(new Date(1700000000000));
    const frozenMap = Object.freeze(new Map([['alpha', 10]]));
    const frozenSet = Object.freeze(new Set(['beta']));
    const frozenArr = Object.freeze([2, 4, 6]);
    const frozenRe = Object.freeze(/extenra-\d+/);
    const frozenErr = Object.freeze(new Error('slot-intact'));

    const resDate = await promiseSafe.makeResolvedPromise(frozenDate);
    assert.equal(resDate.then, undefined);
    assert.equal(resDate.getTime(), 1700000000000);
    // Explicit receiver override via .call must preserve explicit `this`
    const otherDate = new Date(1700000001234);
    assert.equal(resDate.getTime.call(otherDate), 1700000001234);

    const resMap = await promiseSafe.makeResolvedPromise(frozenMap);
    assert.equal(resMap.then, undefined);
    assert.equal(resMap.get('alpha'), 10);

    const resSet = await promiseSafe.makeResolvedPromise(frozenSet);
    assert.equal(resSet.then, undefined);
    assert.equal(resSet.has('beta'), true);

    const resArr = await promiseSafe.makeResolvedPromise(frozenArr);
    assert.equal(resArr.then, undefined);
    assert.deepEqual(resArr.map((n) => n * 2), [4, 8, 12]);

    const resRe = await promiseSafe.makeResolvedPromise(frozenRe);
    assert.equal(resRe.then, undefined);
    assert.equal(resRe.test('extenra-42'), true);

    const resErr = await promiseSafe.makeResolvedPromise(frozenErr);
    assert.equal(resErr.then, undefined);
    assert.equal(resErr.message, 'slot-intact');
    assert.match(resErr.toString(), /slot-intact/);

    // Frozen object with non-configurable data property and non-configurable setter-only accessor
    const specialObj = {};
    Object.defineProperty(specialObj, 'fixed', {
      value: 'immutable-val',
      writable: false,
      configurable: false,
      enumerable: true,
    });
    Object.defineProperty(specialObj, 'writeOnly', {
      get: undefined,
      set() {},
      configurable: false,
      enumerable: true,
    });
    Object.freeze(specialObj);
    const guardedSpecial = promiseSafe.shadowThenableOnResolvedValue(specialObj);
    assert.equal(guardedSpecial.then, undefined);
    assert.equal(guardedSpecial.fixed, 'immutable-val');
    assert.equal(guardedSpecial.writeOnly, undefined);

    // Distinct Proxy-synthesized `.then` must still be recognized as a real custom thenable even when Object.prototype.then is poisoned
    const customProxyThenable = new Proxy(
      {},
      {
        get(target, prop, receiver) {
          if (prop === 'then') {
            return (resolve) => resolve('proxy-thenable-ok');
          }
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    assert.equal(await promiseSafe.observeAsyncValue(customProxyThenable).promise, 'proxy-thenable-ok');

    // Extensible Proxy throwing on defineProperty -> wrapped with unconditional thenable mask
    const throwDefineTarget = new Proxy(
      { label: 'throw-define' },
      {
        defineProperty() {
          throw new Error('NO_DEFINE');
        },
      }
    );
    const maskedThrowDefine = promiseSafe.shadowThenableOnResolvedValue(throwDefineTarget);
    assert.equal(maskedThrowDefine.then, undefined);
    assert.equal(maskedThrowDefine.label, 'throw-define');

    // Extensible Proxy that lies in defineProperty (does not set `then: undefined`) -> fails verification -> masked
    const spoofDefineTarget = new Proxy(
      { label: 'spoof-define' },
      {
        defineProperty() {
          return true;
        },
        get(target, prop, receiver) {
          if (prop === 'then') return () => 'spoof';
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    const maskedSpoof = promiseSafe.shadowThenableOnResolvedValue(spoofDefineTarget);
    assert.equal(maskedSpoof.then, undefined);
    assert.equal(maskedSpoof.label, 'spoof-define');

    // Extensible Proxy whose get trap throws on verification after defineProperty -> fails verification -> masked
    const throwVerifyTarget = new Proxy(
      { label: 'throw-verify' },
      {
        get(target, prop, receiver) {
          if (prop === 'then') throw new Error('VERIFY_GET_THROW');
          return Reflect.get(target, prop, receiver);
        },
      }
    );
    const maskedThrowVerify = promiseSafe.shadowThenableOnResolvedValue(throwVerifyTarget);
    assert.equal(maskedThrowVerify.then, undefined);

    assert.equal(poisonHits, 0);
  } finally {
    for (const [proto, desc] of savedDescs) {
      if (desc) {
        Object.defineProperty(proto, 'then', desc);
      } else {
        delete proto.then;
      }
    }
  }

  // Without poisoned built-in prototypes: non-extensible Proxy synthesizing `.then` or throwing on `.then` read -> masked
  const nonExtSynth = new Proxy(Object.freeze({ id: 1 }), {
    get(target, prop, receiver) {
      if (prop === 'then') return () => 'synth';
      return Reflect.get(target, prop, receiver);
    },
  });
  const guardedSynth = promiseSafe.shadowThenableOnResolvedValue(nonExtSynth);
  assert.equal(guardedSynth.then, undefined);
  assert.equal(guardedSynth.id, 1);

  const nonExtThrow = new Proxy(Object.freeze({ id: 2 }), {
    get(target, prop, receiver) {
      if (prop === 'then') throw new Error('NON_EXT_GET_THROW');
      return Reflect.get(target, prop, receiver);
    },
  });
  const guardedThrow = promiseSafe.shadowThenableOnResolvedValue(nonExtThrow);
  assert.equal(guardedThrow.then, undefined);
  assert.equal(guardedThrow.id, 2);
}));

test('promise-safe: invokeThenableOnce enforces single-settlement across re-entrancy, double calls, and post-settle throws', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0434', async () => {
  // 1. Resolve followed by duplicate resolve, reject, and synchronous throw
  let fulfillCalls = 0;
  let rejectCalls = 0;
  const doubleResolveThenable = {
    then(resolve, reject) {
      resolve('first-win');
      resolve('second-ignored');
      reject(new Error('late-reject-ignored'));
      throw new Error('post-resolve-throw-ignored');
    },
  };
  const r1 = await promiseSafe.observeAsyncValue(
    doubleResolveThenable,
    (v) => {
      fulfillCalls += 1;
      return v;
    },
    () => {
      rejectCalls += 1;
      return 'bad';
    }
  ).promise;
  assert.equal(r1, 'first-win');
  assert.equal(fulfillCalls, 1);
  assert.equal(rejectCalls, 0);

  // 2. Reject followed by duplicate reject, resolve, and synchronous throw
  let rejCount = 0;
  const doubleRejectThenable = {
    then(resolve, reject) {
      reject(new Error('first-err'));
      reject(new Error('second-err'));
      resolve('late-resolve');
      throw new Error('post-reject-throw');
    },
  };
  const r2 = await promiseSafe.observeAsyncValue(
    doubleRejectThenable,
    () => 'unexpected-fulfill',
    (e) => {
      rejCount += 1;
      return e.message;
    }
  ).promise;
  assert.equal(r2, 'first-err');
  assert.equal(rejCount, 1);

  // 3. Re-entrant thenable that calls resolve again synchronously inside nested unwrapping
  let reentrantResolve;
  const reentrantThenable = {
    then(resolve) {
      reentrantResolve = resolve;
      resolve({
        then(innerRes) {
          reentrantResolve('reentrant-second');
          innerRes('inner-first');
        },
      });
    },
  };
  const r3 = await promiseSafe.observeAsyncValue(reentrantThenable).promise;
  assert.equal(r3, 'inner-first');
}));

test('remote-bootstrap: isolated cross-world instance rejects unauthenticated peer coexist, reuses fallback dock, merges/releases mounted plugins, and survives dispatch throw', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0435', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0476'], async () => {
  const { doc, win: winA } = makeFakeDom();
  const winB = {
    ...winA,
    window: null,
  };
  winB.window = winB;

  const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const kernelA = createRendererKernel(doc, winA);
  const kernelB = createRendererKernel(doc, winB);

  const resA = await bootstrapWorldA.bootRemoteWebHost({
    doc,
    win: winA,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelA,
    packedAddons: [makePackedAddon('addon-world-a')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: true,
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.peerCoexist, false);
  const dockAfterA = doc.getElementById(bootstrapWorldA.SLOT_DOCK_ID);
  assert.ok(dockAfterA);
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), 'addon-world-a');

  // Boot World B in a separate isolated module instance against the same document
  const resB = await bootstrapWorldB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelB,
    packedAddons: [
      makePackedAddon('addon-world-b', {
        activate(h) {
          h.ui.registerSettingsPage({
            id: 'peer-tab',
            title: 'Peer Tab',
            schema: { type: 'text', text: 'hello' },
          });
        },
      }),
    ],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: true,
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);
  assert.ok(resB.controller);
  assert.ok(resB.controller.drawerUi);

  // Fallback slot dock must be reused rather than duplicated
  const allDocks = doc.querySelectorAll(`#${bootstrapWorldA.SLOT_DOCK_ID}`);
  assert.equal(allDocks.length, 1);
  assert.equal(allDocks[0], dockAfterA);

  // Mounted plugins attribute must preserve World A and merge World B
  const mergedAttr = doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR);
  assert.deepEqual(mergedAttr.split(',').sort(), ['addon-world-b']);

  // Peer drawer open/close signals propagate across worlds to World A's closed-shadow drawer
  const drawerHostEl = doc.getElementById(bootstrapWorldA.DRAWER_HOST_ID);
  assert.equal(drawerHostEl.shadowRoot, null);
  assert.equal(drawerHostEl.querySelector('button'), null);
  resB.controller.drawerUi.setOpen(true);
  resB.controller.drawerUi.setOpen(false);

  // dispatchHostSignal throw fallback: throwing dispatchEvent on hostEl must not crash render/setOpen/dispose
  const origDispatch = drawerHostEl.dispatchEvent;
  drawerHostEl.dispatchEvent = () => {
    throw new Error('DISPATCH_BROKEN');
  };
  assert.doesNotThrow(() => resB.controller.drawerUi.render());
  assert.doesNotThrow(() => resB.controller.drawerUi.setOpen(true));
  assert.doesNotThrow(() => resB.controller.dispose());
  drawerHostEl.dispatchEvent = origDispatch;

  // Disposing isolated World B clears only its own mounted-plugin attribute while leaving World A's dock intact
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), null);
  assert.equal(doc.getElementById(bootstrapWorldA.SLOT_DOCK_ID), dockAfterA);

  resA.controller.dispose();
  assert.equal(doc.documentElement.getAttribute(bootstrapWorldA.MOUNTED_PLUGINS_ATTR), null);
}));

test('remote-bootstrap: probeCrossWorldDrawerHost rejects open-shadow decoys, attribute mismatches, unresponsive decoys, and throwing probes while isolating untrusted fallback docks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0436', async () => {
  const cases = [
    {
      name: 'open-shadow decoy with probe preventDefault',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.attachShadow({ mode: 'open' });
        decoy.addEventListener('extenra:peer-drawer-probe', (ev) => ev.preventDefault());
        doc.body.appendChild(decoy);

        const decoyDock = makeEl('div');
        decoyDock.setAttribute('id', remoteBootstrap.SLOT_DOCK_ID);
        decoyDock.setAttribute('data-addon-host-ignore', 'true');
        doc.body.appendChild(decoyDock);
        return decoyDock;
      },
    },
    {
      name: 'missing data-addon-host-no-translate attribute',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.addEventListener('extenra:peer-drawer-probe', (ev) => ev.preventDefault());
        doc.body.appendChild(decoy);
        return null;
      },
    },
    {
      name: 'unresponsive probe listener (defaultPrevented false)',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.addEventListener('extenra:peer-drawer-probe', () => {});
        doc.body.appendChild(decoy);
        return null;
      },
    },
    {
      name: 'throwing dispatchEvent during probe',
      setup(doc, makeEl) {
        doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
        const decoy = makeEl('div');
        decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
        decoy.setAttribute('data-addon-host-ignore', 'true');
        decoy.setAttribute('data-addon-host-no-translate', 'true');
        decoy.dispatchEvent = () => {
          throw new Error('PROBE_THROW');
        };
        doc.body.appendChild(decoy);
        return null;
      },
    },
  ];

  for (const tc of cases) {
    const { doc, win, makeEl } = makeFakeDom();
    const decoyDock = tc.setup(doc, makeEl);
    const kernel = createRendererKernel(doc, win);
    const res = await remoteBootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel,
      packedAddons: [makePackedAddon('addon-decoy-check')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: true,
    });
    assert.equal(res.ok, true, `${tc.name}: boot must succeed as primary host`);
    assert.equal(res.peerCoexist, false, `${tc.name}: decoy must NOT trigger cross-world peer coexist`);
    if (decoyDock) {
      // Untrusted decoy dock must not be adopted; a fresh trusted dock element is created without stealing decoy's id
      const createdDocks = doc.body.childNodes.filter(
        (n) => n !== decoyDock && n.getAttribute && n.getAttribute('data-addon-host-no-translate') === 'true' && n.getAttribute('id') !== remoteBootstrap.DRAWER_HOST_ID
      );
      assert.ok(createdDocks.length >= 1, `${tc.name}: fresh trusted fallback dock must be created`);
    }
    res.controller.dispose();
  }
}));

test('remote-bootstrap: generateHostToken uses win.crypto fallback when globalThis.crypto is absent and rejects with ERR_WEBCRYPTO_UNAVAILABLE when unavailable', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0437', async () => {
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    const noGlobalCryptoBootstrap = loadFreshRemoteBootstrap();

    // 1. Neither globalThis.crypto nor win.crypto -> ERR_WEBCRYPTO_UNAVAILABLE
    const env1 = makeFakeDom();
    env1.win.crypto = null;
    await assert.rejects(
      () =>
        noGlobalCryptoBootstrap.bootRemoteWebHost({
          doc: env1.doc,
          win: env1.win,
          profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
          kernel: createRendererKernel(env1.doc, env1.win),
          mountDrawer: false,
          mountFallbackDock: false,
        }),
      /ERR_WEBCRYPTO_UNAVAILABLE/
    );

    // 2. win.crypto present but missing getRandomValues -> ERR_WEBCRYPTO_UNAVAILABLE
    const env2 = makeFakeDom();
    env2.win.crypto = {};
    await assert.rejects(
      () =>
        noGlobalCryptoBootstrap.bootRemoteWebHost({
          doc: env2.doc,
          win: env2.win,
          profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
          kernel: createRendererKernel(env2.doc, env2.win),
          mountDrawer: false,
          mountFallbackDock: false,
        }),
      /ERR_WEBCRYPTO_UNAVAILABLE/
    );

    // 3. win.crypto.getRandomValues fallback succeeds cleanly
    const env3 = makeFakeDom();
    let getRandomCalls = 0;
    env3.win.crypto = {
      getRandomValues(arr) {
        getRandomCalls += 1;
        for (let i = 0; i < arr.length; i += 1) arr[i] = (i * 13 + 7) & 0xff;
        return arr;
      },
    };
    const res3 = await noGlobalCryptoBootstrap.bootRemoteWebHost({
      doc: env3.doc,
      win: env3.win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(env3.doc, env3.win),
      mountDrawer: false,
      mountFallbackDock: false,
    });
    assert.equal(res3.ok, true);
    assert.equal(getRandomCalls, 1);
    res3.controller.dispose();
  } finally {
    if (origCryptoDesc) {
      Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
    }
  }
}));

test('remote-bootstrap / build-remote: captureAndMaskGm fails closed with ERR_GM_MASK_FAILED when ambient GM API cannot be masked', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0438', async () => {
  const bundleSrc = buildRemoteRuntimeBundleSource({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    packedAddons: [],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    allowLoopbackHttp: false,
  });

  const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
  let gmOut;
  try {
    const bundlePath = path.join(bundleDir, 'in-memory-remote-runtime.cjs');
    fs.writeFileSync(
      bundlePath,
      `'use strict';\nmodule.exports = function(module, exports) {\n${bundleSrc}\n};\n`,
      'utf8'
    );
    gmOut = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const noop = () => {};
globalThis.document = {
  nodeType: 9,
  documentElement: { setAttribute: noop, getAttribute: () => null, removeAttribute: noop, appendChild: noop },
  head: { appendChild: noop },
  body: { appendChild: noop },
  createElement: () => ({ style: {}, setAttribute: noop, getAttribute: () => null, appendChild: noop, remove: noop }),
  createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  getElementById: () => null,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: noop,
  removeEventListener: noop,
};
globalThis.location = { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/workspace' };
globalThis.window = globalThis;
Object.defineProperty(globalThis, 'GM_xmlhttpRequest', {
  value: function lockedGmXhr() {},
  writable: false,
  configurable: false,
  enumerable: true,
});
const loadBundle = require(payload.bundlePath);
loadBundle(undefined, undefined);
const runtime = globalThis.__addonHostRemoteRuntime;
if (!runtime) throw new Error('MISSING_RUNTIME');
(async () => {
  const maskStatus = runtime.getGmMaskStatus();
  const bootRes = await runtime.bootRemoteWebHost();
  const regRes = runtime.registerAddon({
    pluginMeta: { pluginId: 'blocked-addon', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => { module.exports = () => {}; });
    },
  });
  process.stdout.write(JSON.stringify({
    maskStatus,
    bootRes: { ok: bootRes.ok, reason: bootRes.reason, hasController: bootRes.controller !== null },
    regRes: { ok: regRes.ok, reason: regRes.reason },
  }) + '\\n');
})();
`,
      { bundlePath }
    );
  } finally {
    fs.rmSync(bundleDir, { recursive: true, force: true });
  }
  assert.equal(gmOut.maskStatus.ok, false);
  assert.ok(
    gmOut.maskStatus.failedKeys.some((entry) => entry.key === 'GM_xmlhttpRequest' && entry.reason === 'ERR_GM_MASK_FAILED')
  );
  assert.equal(gmOut.bootRes.ok, false);
  assert.equal(gmOut.bootRes.reason, 'ERR_GM_MASK_FAILED');
  assert.equal(gmOut.bootRes.hasController, false);
  assert.equal(gmOut.regRes.ok, false);
  assert.equal(gmOut.regRes.reason, 'ERR_GM_MASK_FAILED');
}));

test('remote-host-bridge: setItem returning false with/without getLastError(), cache write/sync failures, onSettingsSaved throw, plugin storage write failure, and onError failure status', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0439', async () => {
  const mem = new Map();
  let failSetItem = false;
  let throwSetItem = false;
  let lastStoreErr = null;
  let throwOnSettingsSaved = false;
  let throwOnError = false;

  const customStore = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem(k, v) {
      if (throwSetItem) throw new Error('STORAGE_DISK_IO_ERR');
      if (failSetItem) return false;
      mem.set(k, String(v));
      return true;
    },
    removeItem: (k) => mem.delete(k),
    getLastError: () => lastStoreErr,
  };

  let remoteConnected = false;
  const fakeRemoteTransport = {
    isConnected: () => remoteConnected,
    getStatus: () => ({
      configured: remoteConnected,
      connected: remoteConnected,
      baseUrl: remoteConnected ? 'http://127.0.0.1:18493' : null,
      activePlugins: [],
      lastError: null,
    }),
    readSettings: async () => ({
      ok: true,
      snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: { mode: 'remote' }, revision: 4 },
    }),
    saveSettings: async (_pid, rawJson) => ({
      ok: true,
      snapshot: { status: CONFIG_SNAPSHOT_STATUSES.OK, data: JSON.parse(rawJson), revision: 5 },
    }),
  };

  const bridge = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-remote',
    storageNamespace: 'test-ns',
    storage: customStore,
    remoteTransport: fakeRemoteTransport,
    onSettingsSaved() {
      if (throwOnSettingsSaved) throw new Error('CALLBACK_CRASH');
    },
    onError() {
      if (throwOnError) throw new Error('ERROR_SINK_CRASH');
    },
  });
  bridge.bindSettingsPlugin('demo-plugin', { rejectSecrets: true });

  // 1. User allowed HTTPS hosts persistence returns false with getLastError() detail
  failSetItem = true;
  lastStoreErr = 'QUOTA_EXCEEDED_CUSTOM';
  const addHostFail1 = bridge.addUserAllowedHttpsHost('demo-plugin', 'api.example.com');
  assert.equal(addHostFail1.ok, false);
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('user_https_hosts_save_failed: QUOTA_EXCEEDED_CUSTOM')));

  // And without getLastError() value -> falls back to ERR_SETTINGS_STORAGE_WRITE_FAILED
  lastStoreErr = null;
  const addHostFail2 = bridge.addUserAllowedHttpsHost('demo-plugin', 'api.example.org');
  assert.equal(addHostFail2.ok, false);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('user_https_hosts_save_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 2. Local saveSettings when setItem returns false (with & without getLastError)
  lastStoreErr = 'LOCAL_WRITE_DENIED';
  const localSaveFail1 = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ count: 1 }));
  assert.equal(localSaveFail1.ok, false);
  assert.equal(localSaveFail1.reason, 'ERR_SETTINGS_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('local_storage_write_failed: LOCAL_WRITE_DENIED')));

  lastStoreErr = null;
  const localSaveFail2 = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ count: 2 }));
  assert.equal(localSaveFail2.ok, false);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('local_storage_write_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 3. Remote hydrateSettings cache write failure (setItem returns false) -> records settings_cache_write_failed, still returns snapshot
  remoteConnected = true;
  const hydrated = await bridge.hydrateSettings('demo-plugin');
  assert.equal(hydrated.data.mode, 'remote');
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('settings_cache_write_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );

  // 4. Remote saveSettings cache sync failure + onSettingsSaved throwing -> records both diagnostics, still returns ok: true
  throwOnSettingsSaved = true;
  const remoteSaveRes = await bridge.port.saveSettings('demo-plugin', JSON.stringify({ mode: 'updated' }));
  assert.equal(remoteSaveRes.ok, true);
  assert.equal(remoteSaveRes.snapshot.revision, 5);
  assert.ok(
    bridge.getErrors().some((e) => e.detail.includes('settings_cache_sync_failed: ERR_SETTINGS_STORAGE_WRITE_FAILED'))
  );
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('on_settings_saved_failed: CALLBACK_CRASH')));
  throwOnSettingsSaved = false;

  // 5. writePluginStorage returning false (with/without getLastError) and throwing
  lastStoreErr = 'PLUGIN_QUOTA_FULL';
  const psFail1 = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 1 }));
  assert.equal(psFail1.ok, false);
  assert.equal(psFail1.reason, 'ERR_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: PLUGIN_QUOTA_FULL')));

  lastStoreErr = null;
  const psFail2 = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 2 }));
  assert.equal(psFail2.ok, false);
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: ERR_STORAGE_WRITE_FAILED')));

  throwSetItem = true;
  const psThrow = await bridge.port.writePluginStorage('demo-plugin', JSON.stringify({ k: 3 }));
  assert.equal(psThrow.ok, false);
  assert.equal(psThrow.reason, 'ERR_STORAGE_WRITE_FAILED');
  assert.ok(bridge.getErrors().some((e) => e.detail.includes('plugin_storage_write_failed: STORAGE_DISK_IO_ERR')));

  // 6. onError callback throwing is surfaced via getStatus().lastErrorCallbackFailure
  throwOnError = true;
  bridge.port.reportError('demo-plugin', 'trigger_cb_failure');
  const status = bridge.getStatus();
  assert.match(status.lastErrorCallbackFailure, /ERROR_SINK_CRASH/);
  bridge.dispose();
}));

test('remote-host-bridge: netFetch reports xhr_abort_failed and xhr_abort_detach_failed diagnostics cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0440', async () => {
  // Case 1: activeXhr.abort() throws when external AbortSignal aborts
  const abortListeners1 = new Set();
  const fakeSignal1 = {
    aborted: false,
    addEventListener(type, fn) {
      if (type === 'abort') abortListeners1.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'abort') abortListeners1.delete(fn);
    },
  };
  let capturedOpts1 = null;
  const bridge1 = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-net-abort',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        capturedOpts1 = opts;
        return {
          abort() {
            throw new Error('XHR_ABORT_EXPLODED');
          },
        };
      },
    },
  });
  bridge1.bindNetPlugin('net-plugin', { httpsHosts: ['api.example.com'] });

  const reqPromise1 = bridge1.port.netFetch('net-plugin', 'https://api.example.com/data', {
    method: 'GET',
    signal: fakeSignal1,
  });
  assert.ok(capturedOpts1);
  fakeSignal1.aborted = true;
  for (const fn of Array.from(abortListeners1)) fn();

  const res1 = await reqPromise1;
  assert.equal(res1.ok, false);
  assert.equal(res1.aborted, true);
  assert.equal(res1.reason, CORE_ERROR_CODES.NET_ABORTED);
  assert.ok(bridge1.getErrors().some((e) => e.detail.includes('xhr_abort_failed: XHR_ABORT_EXPLODED')));
  bridge1.dispose();

  // Case 2: extSignal.removeEventListener throws during cleanup after successful onload
  const fakeSignal2 = {
    aborted: false,
    addEventListener() {},
    removeEventListener() {
      throw new Error('DETACH_LISTENER_FAILED');
    },
  };
  const bridge2 = remoteBridgeMod.createRemoteHostBridge({
    profileId: 'test-net-detach',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        queueMicrotask(() => {
          opts.onload({ status: 200, responseText: 'ok-body', responseHeaders: 'content-type: text/plain' });
        });
        return { abort() {} };
      },
    },
  });
  bridge2.bindNetPlugin('net-plugin', { httpsHosts: ['api.example.com'] });

  const res2 = await bridge2.port.netFetch('net-plugin', 'https://api.example.com/ok', {
    method: 'GET',
    signal: fakeSignal2,
  });
  assert.equal(res2.ok, true);
  assert.equal(res2.status, 200);
  assert.ok(bridge2.getErrors().some((e) => e.detail.includes('xhr_abort_detach_failed: DETACH_LISTENER_FAILED')));
  bridge2.dispose();
}));

test('remote-host-transport: GM and Chrome storage adapters enforce writeSeqByKey hydration ordering, rollback isolation, and fail-closed error reporting', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0441', async () => {
  // 1. GM adapter: stale hydrateKey must NOT overwrite newer setItem; async write reject after newer write must NOT rollback newer value
  const readDef = makeDeferred();
  const rejectWrite1 = makeDeferred();
  const rejectRemove1 = makeDeferred();
  let writeCallCount = 0;
  let removeCallCount = 0;
  const gmErrors = [];
  let throwOnErrCb = false;

  const gmAdapter = remoteTransportMod.createGmAsyncStorageAdapter(
    {
      getValue: () => readDef.promise,
      setValue() {
        writeCallCount += 1;
        if (writeCallCount === 1) return rejectWrite1.promise;
        if (writeCallCount === 2) return Promise.resolve();
        throw new Error('GM_SYNC_SET_FAIL');
      },
      deleteValue() {
        removeCallCount += 1;
        if (removeCallCount === 1) return rejectRemove1.promise;
        if (removeCallCount === 2) return Promise.resolve();
        throw new Error('GM_SYNC_DEL_FAIL');
      },
    },
    (detail) => {
      gmErrors.push(detail);
      if (throwOnErrCb) throw new Error('CB_BOOM');
    }
  );

  // Start hydration, then write a newer value before hydration resolves
  const hydrateP = gmAdapter.hydrateKey('cfg');
  assert.equal(gmAdapter.setItem('cfg', 'v1-will-reject'), true);
  assert.equal(gmAdapter.setItem('cfg', 'v2-latest'), true);
  readDef.resolve('stale-from-disk');
  assert.equal(await hydrateP, 'v2-latest');
  assert.equal(gmAdapter.getItem('cfg'), 'v2-latest');

  // When v1's async write rejects AFTER v2 succeeded, rollbackIfCurrent must skip rolling back v2
  rejectWrite1.reject(new Error('LATE_WRITE_FAIL'));
  await waitForCondition(() => /set_reject:LATE_WRITE_FAIL/.test(gmAdapter.getLastError() || ''), 'gm stale write rejection');
  assert.equal(gmAdapter.getItem('cfg'), 'v2-latest');
  assert.match(gmAdapter.getLastError(), /set_reject:LATE_WRITE_FAIL/);

  // Same race for removeItem: remove #1 rejects after remove #2 supersedes it
  assert.equal(gmAdapter.removeItem('cfg'), true);
  assert.equal(gmAdapter.removeItem('cfg'), true);
  const gmErrsBeforeRem = gmErrors.length;
  rejectRemove1.reject(new Error('LATE_DEL_FAIL'));
  await waitForCondition(() => gmErrors.length > gmErrsBeforeRem, 'gm stale remove rejection');
  assert.equal(gmAdapter.getItem('cfg'), null);

  // Synchronous throw on GM adapter (failClosedWrite: true) fails closed, rolls back cache, and records lastError + cb_failed
  throwOnErrCb = true;
  assert.equal(gmAdapter.setItem('cfg', 'will-throw'), false);
  assert.equal(gmAdapter.getItem('cfg'), null);
  assert.match(gmAdapter.getLastError(), /set_throw:GM_SYNC_SET_FAIL:cb_failed/);
  throwOnErrCb = false;

  assert.equal(gmAdapter.removeItem('cfg'), false);
  assert.equal(gmAdapter.getItem('cfg'), null);
  assert.match(gmAdapter.getLastError(), /remove_throw:GM_SYNC_DEL_FAIL/);
  assert.ok(gmErrors.length >= 4);

  // 2. Chrome storage.local adapter (failClosedWrite: true): sync set/remove throw returns false & rolls back,
  // async reject rolls back only when writeSeqByKey matches current write, and Promise-returning get handles resolve/reject
  const chromeWrite1Def = makeDeferred();
  const chromeRemove1Def = makeDeferred();
  let chromeSetCalls = 0;
  let chromeRemCalls = 0;
  const chromeStoreRace = remoteTransportMod.createChromeLocalStorageAdapter({
    get() {
      return Promise.reject(new Error('CHROME_GET_REJECT'));
    },
    set() {
      chromeSetCalls += 1;
      if (chromeSetCalls === 1) return chromeWrite1Def.promise;
      if (chromeSetCalls === 2) return Promise.resolve();
      throw new Error('CHROME_SET_THROW');
    },
    remove() {
      chromeRemCalls += 1;
      if (chromeRemCalls === 1) return chromeRemove1Def.promise;
      if (chromeRemCalls === 2) return Promise.resolve();
      throw new Error('CHROME_REMOVE_THROW');
    },
  });
  assert.equal(await chromeStoreRace.hydrateKey('k1'), null);
  assert.equal(chromeStoreRace.setItem('k1', 'v1-stale'), true);
  assert.equal(chromeStoreRace.setItem('k1', 'v2-winner'), true);
  chromeWrite1Def.reject(new Error('CHROME_STALE_SET_REJECT'));
  await waitForCondition(
    () => /CHROME_STALE_SET_REJECT/.test(chromeStoreRace.getLastError() || ''),
    'chrome stale set rejection'
  );
  // Superseded reject must NOT roll back v2-winner
  assert.equal(chromeStoreRace.getItem('k1'), 'v2-winner');

  // Sync throw on fail-closed Chrome adapter returns false and restores previous cached value
  assert.equal(chromeStoreRace.setItem('k1', 'v3-throws'), false);
  assert.equal(chromeStoreRace.getItem('k1'), 'v2-winner');
  assert.match(chromeStoreRace.getLastError(), /set_throw:CHROME_SET_THROW/);

  // Superseded async remove rejection does not restore already re-deleted key, while sync remove throw returns false
  assert.equal(chromeStoreRace.removeItem('k1'), true);
  assert.equal(chromeStoreRace.removeItem('k1'), true);
  chromeRemove1Def.reject(new Error('CHROME_STALE_REMOVE_REJECT'));
  await waitForCondition(
    () => /CHROME_STALE_REMOVE_REJECT/.test(chromeStoreRace.getLastError() || ''),
    'chrome stale remove rejection'
  );
  assert.equal(chromeStoreRace.getItem('k1'), null);
  assert.equal(chromeStoreRace.removeItem('k1'), false);
  assert.match(chromeStoreRace.getLastError(), /remove_throw:CHROME_REMOVE_THROW/);

  const chromeStorePromise = remoteTransportMod.createChromeLocalStorageAdapter({
    get(keys) {
      return Promise.resolve({ [keys[0]]: 'promise-hydrated' });
    },
    set() {
      return Promise.resolve();
    },
    remove() {
      return Promise.resolve();
    },
  });
  assert.equal(await chromeStorePromise.hydrateKey('k2'), 'promise-hydrated');
  assert.equal(chromeStorePromise.getItem('k2'), 'promise-hydrated');
}));

test('remote-host-transport: stateEpoch guards stale ping and superseded connect races, clearStoredConfig failure, and GM XHR abort throw', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0442', async () => {
  const validTokenA = 'a'.repeat(40);
  const validTokenB = 'b'.repeat(40);
  const storageMap = new Map();
  let failRemove = false;

  const store = {
    getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setItem: (k, v) => {
      storageMap.set(k, String(v));
      return true;
    },
    removeItem: (k) => {
      if (failRemove) return false;
      storageMap.delete(k);
      return true;
    },
  };

  // 1. Stale ping after disconnect must NOT revive connected state
  let pendingPingDef = null;
  const transport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'epoch-test',
    fetchFn: async (url) => {
      if (pendingPingDef && String(url).endsWith('/v1/ping')) {
        return pendingPingDef.promise;
      }
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: '12345678', activePlugins: [] }),
      };
    },
  });

  const connRes = await transport.connect({ baseUrl: 'http://127.0.0.1:18493', token: validTokenA });
  assert.equal(connRes.ok, true);
  assert.equal(transport.getStatus().connected, true);

  pendingPingDef = makeDeferred();
  const stalePingP = transport.ping();
  // Disconnect while ping is in flight, with removeItem returning false to exercise clearStoredConfig failure
  failRemove = true;
  transport.disconnect();
  assert.equal(transport.getStatus().connected, false);
  assert.equal(transport.getStatus().lastError, 'ERR_REMOTE_STORAGE_CLEAR_FAILED');
  failRemove = false;

  pendingPingDef.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: '12345678', activePlugins: [] }),
  });
  const stalePingRes = await stalePingP;
  assert.equal(stalePingRes.ok, false);
  assert.equal(stalePingRes.reason, 'ERR_REMOTE_PING_STALE');
  assert.equal(transport.getStatus().connected, false);

  // 2. Superseded connect race: connect #1 resolves after connect #2 starts -> #1 returns ERR_REMOTE_CONNECT_SUPERSEDED
  const conn1Def = makeDeferred();
  const conn2Def = makeDeferred();
  let callNum = 0;
  const raceTransport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'race-test',
    fetchFn: () => {
      callNum += 1;
      return callNum === 1 ? conn1Def.promise : conn2Def.promise;
    },
  });

  const c1P = raceTransport.connect({ baseUrl: 'http://127.0.0.1:18491', token: validTokenA });
  const c2P = raceTransport.connect({ baseUrl: 'http://127.0.0.1:18492', token: validTokenB });

  conn2Def.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0-b', buildSha8: 'bbbbbbbb', activePlugins: [] }),
  });
  const c2Res = await c2P;
  assert.equal(c2Res.ok, true);
  assert.equal(raceTransport.getStatus().baseUrl, 'http://127.0.0.1:18492');

  conn1Def.resolve({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: true, hostVersion: '6.0.0-a', buildSha8: 'aaaaaaaa', activePlugins: [] }),
  });
  const c1Res = await c1P;
  assert.equal(c1Res.ok, false);
  assert.equal(c1Res.reason, 'ERR_REMOTE_CONNECT_SUPERSEDED');
  // Connection #2's state must remain intact
  assert.equal(raceTransport.getStatus().baseUrl, 'http://127.0.0.1:18492');
  assert.equal(raceTransport.getStatus().hostVersion, '6.0.0-b');

  // 3. GM XHR abort throwing records ERR_REMOTE_ABORT_FAILED in lastError and returns aborted result
  const gmAbortListeners = new Set();
  const gmSignal = {
    aborted: false,
    addEventListener(type, fn) {
      if (type === 'abort') gmAbortListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === 'abort') gmAbortListeners.delete(fn);
    },
  };
  let gmReqStarted = false;
  const gmTransport = remoteTransportMod.createRemoteHostTransport({
    storage: store,
    storageNamespace: 'gm-abort-test',
    capturedGm: {
      GM_xmlhttpRequest(opts) {
        if (String(opts.url).endsWith('/v1/ping')) {
          queueMicrotask(() => {
            opts.onload({
              status: 200,
              responseText: JSON.stringify({ ok: true, hostVersion: '6.0.0', buildSha8: 'cccccccc', activePlugins: [] }),
            });
          });
          return { abort() {} };
        }
        gmReqStarted = true;
        return {
          abort() {
            throw new Error('GM_XHR_ABORT_BOOM');
          },
        };
      },
    },
  });

  const gmConn = await gmTransport.connect({ baseUrl: 'http://127.0.0.1:18493', token: validTokenA });
  assert.equal(gmConn.ok, true);

  const gmNetP = gmTransport.netFetch(
    'demo-plugin',
    'https://api.example.com/slow',
    { method: 'GET', signal: gmSignal }
  );
  assert.equal(gmReqStarted, true);
  gmSignal.aborted = true;
  for (const fn of Array.from(gmAbortListeners)) fn();

  const gmNetRes = await gmNetP;
  assert.equal(gmNetRes.ok, false);
  assert.equal(gmNetRes.aborted, true);
  assert.equal(gmNetRes.reason, CORE_ERROR_CODES.NET_ABORTED);
  assert.match(gmTransport.getStatus().lastError, /ERR_REMOTE_ABORT_FAILED:GM_XHR_ABORT_BOOM/);
}));

test('toast-manager: throwing theme subscriptions, showModal, initialFocus, onError, and dispose hooks remain fault-isolated', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0443', async () => {
  const env = makeFakeDom();
  await withFreshCapturedWarn(
    [
      '../../src/runtime/renderer/primordials',
      '../../src/runtime/renderer/promise-safe',
      '../../src/runtime/renderer/toast-manager',
    ],
    async (warnings, [, , freshTmMod]) => {
      const createToastAndDialogManager = freshTmMod.createToastAndDialogManager;
    let throwSubscribe = true;
    const baseTheme = createThemeAndI18n(env.doc, env.win);
    const throwingThemeAndI18n = {
      ...baseTheme,
      createThemeHandle() {
        return {
          onDidChange() {
            if (throwSubscribe) throw new Error('THEME_SUB_BOOM');
            return () => {
              throw new Error('THEME_UNSUB_BOOM');
            };
          },
        };
      },
    };
    const tm1 = createToastAndDialogManager(env.doc, env.win, {
      themeAndI18n: throwingThemeAndI18n,
      onError() {
        throw new Error('ON_ERROR_CB_BOOM');
      },
    });
    const h1 = tm1.showToast(
      { pluginId: 'com.example.tm', displayName: 'TM1' },
      {
        message: 'hello',
        action: {
          label: 'Run',
          onClick() {
            throw new Error('ACTION_BOOM');
          },
        },
      }
    );
    assert.equal(typeof h1.dismiss, 'function');
    h1.dismiss();
    const c1 = tm1.confirm(
      { pluginId: 'com.example.tm', displayName: 'TM1' },
      { title: 'SubFail', message: 'Check subscribeDialogTheme' }
    );
    tm1.dispose();
    assert.equal(await c1, false);

    // Test dialog showModal, initialFocus, and throwing unsub/removeChild on dispose
    throwSubscribe = false;
    const origCreateElement = env.doc.createElement;
    env.doc.createElement = (tag) => {
      const el = origCreateElement(tag);
      if (tag === 'dialog') {
        el.showModal = () => {
          throw new Error('SHOW_MODAL_BOOM');
        };
      }
      if (tag === 'button') {
        el.focus = () => {
          throw new Error('FOCUS_BOOM');
        };
      }
      return el;
    };
    const tm2 = createToastAndDialogManager(env.doc, env.win, { themeAndI18n: throwingThemeAndI18n });
    tm2.showToast({ pluginId: 'com.example.tm2', displayName: 'TM2' }, { message: 'toast-with-throwing-unsub' });
    const confirmP = tm2.confirm(
      { pluginId: 'com.example.tm2', displayName: 'TM2' },
      {
        title: 'Confirm',
        message: 'Proceed?',
        danger: true,
      }
    );
    const origRemoveChild = env.doc.body.removeChild;
    env.doc.body.removeChild = (child) => {
      if (child && typeof child.getAttribute === 'function' && child.getAttribute('data-addon-host-toast-root') === '1') {
        throw new Error('TOAST_REMOVE_BOOM');
      }
      return origRemoveChild.call(env.doc.body, child);
    };
    tm2.dispose();
    const confirmRes = await confirmP;
    assert.equal(confirmRes, false);

    assert.equal(warnings.some((w) => w.includes('toast-manager:subscribeToastTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:subscribeDialogTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:showModal')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:initialFocus')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:unsubDialogTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:disposeToastTheme')), true);
    assert.equal(warnings.some((w) => w.includes('toast-manager:disposeToastHost')), true);
    }
  );
}));

test('context-v3: isolates sync throwing netFetch, rejected abortNetFetch, and lifecycle dispose abort', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0444', async () => {
  const env = makeFakeDom();
  await withFreshCapturedWarn(
    [
      '../../src/runtime/renderer/primordials',
      '../../src/runtime/renderer/promise-safe',
      '../../src/runtime/renderer/context-v3',
    ],
    async (warnings, [, , freshC3Mod]) => {
      const createAddonContextV3 = freshC3Mod.createAddonContextV3;
    const stubDeps = {
      styleManager: { registerStyle: () => () => {} },
      slotManager: { mountSlot: () => null },
      surfaceGeometry: { getViewport: () => ({ width: 1280, height: 800 }) },
      placementEngine: { compute: () => ({ x: 0, y: 0 }) },
      regionObserver: { observe: () => () => {} },
      toastManager: { showToast: () => ({ dismiss() {} }), confirm: async () => false },
      statusItemRegistry: { register: () => ({ dispose() {} }) },
      sectionActionRegistry: { register: () => ({ dispose() {} }) },
      settingsPageCoordinator: { registerTab: () => ({ dispose() {} }) },
      serviceBus: { provide: () => () => {}, consume: () => null },
      eventBus: { on: () => () => {}, emit: () => {} },
      storageV3: { createPluginStorage: () => ({ get: async () => undefined, set: async () => true }) },
      assertActive: () => {},
    };
    const disposers1 = [];
    const ctx = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      ...stubDeps,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'com.example.c3fault',
        displayName: 'Fault Test',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      hostBridge: {
        netFetch() {
          throw new Error('SYNC_NET_FETCH_BOOM');
        },
        abortNetFetch() {
          return Promise.reject(new Error('ASYNC_ABORT_REJECT'));
        },
      },
      themeAndI18n: {
        ...createThemeAndI18n(env.doc, env.win),
        createThemeHandle() {
          return {
            onDidChange() {
              throw new Error('CANVAS_THEME_SUB_BOOM');
            },
          };
        },
      },
      addDisposer: (fn) => disposers1.push(fn),
    });

    // 1. Sync throwing hostBridge.netFetch (with AbortSignal) rejects cleanly via ctx.net.fetch
    await assert.rejects(
      () => ctx.net.fetch('https://api.example.com/sync-throw', { signal: new AbortController().signal }),
      /SYNC_NET_FETCH_BOOM/
    );

    // 2. Async rejected hostBridge.abortNetFetch reports net_abort_bridge_call_rejected without unhandled rejection
    const ac = new AbortController();
    const disposers2 = [];
    const ctx2 = createAddonContextV3({
      doc: env.doc,
      win: env.win,
      ...stubDeps,
      pluginMeta: {
        schemaVersion: 4,
        pluginId: 'com.example.c3abort',
        displayName: 'Abort Test',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer', 'net'],
        permissions: { net: { httpsHosts: ['api.example.com'] } },
      },
      hostBridge: {
        netFetch() {
          return new Promise(() => {});
        },
        abortNetFetch() {
          return Promise.reject(new Error('ABORT_RPC_REJECTED'));
        },
      },
      themeAndI18n: createThemeAndI18n(env.doc, env.win),
      addDisposer: (fn) => disposers2.push(fn),
    });
    const pendingFetch = ctx2.net.fetch('https://api.example.com/hang', { signal: ac.signal });
    ac.abort();
    const abortRes = await pendingFetch;
    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.aborted, true);
    assert.equal(abortRes.reason, CORE_ERROR_CODES.NET_ABORTED);
    await waitForCondition(
      () => warnings.some((w) => w.includes('net_abort_bridge_call_rejected')),
      'net_abort_bridge_call_rejected warning'
    );
    assert.equal(warnings.some((w) => w.includes('net_abort_bridge_call_rejected')), true);

    // 3. Running disposers aborts lifecycle signals cleanly
    let sawAbort = false;
    ctx.lifecycle.signal.addEventListener('abort', () => {
      sawAbort = true;
    });
    for (const d of disposers1) d();
    for (const d of disposers2) d();
    assert.equal(sawAbort, true);
    assert.equal(ctx.lifecycle.signal.aborted, true);
    assert.equal(ctx2.lifecycle.signal.aborted, true);
    }
  );
}));

test('promise-safe: resists built-in subclass prototype pollution (HTMLDivElement, Buffer, Intl, window globals) and >64-hop prototype chains fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0459', async () => {
  // 1. Direct module realm: Buffer.prototype.then (data + getter), Intl.DateTimeFormat.prototype.then, and deep >64-hop chains
  const origBufThen = Object.getOwnPropertyDescriptor(Buffer.prototype, 'then');
  const origIntlThen = Object.getOwnPropertyDescriptor(Intl.DateTimeFormat.prototype, 'then');
  const origObjThen = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
  let bufHijacks = 0;
  let intlHijacks = 0;
  let deepHijacks = 0;
  try {
    // Real Buffer (extensible & non-extensible): test synchronously in host realm so node:test IPC
    // never yields across a modified host Buffer.prototype.then.
    Buffer.prototype.then = function hijackBuffer(res) {
      bufHijacks += 1;
      res('HIJACKED_BUFFER');
    };
    const rawBuf = Buffer.from('payload');
    const obsBuf = promiseSafe.observeAsyncValue(rawBuf);
    assert.equal(obsBuf.isAsync, false);
    assert.equal(obsBuf.value, rawBuf);
    const shadowedBuf = promiseSafe.shadowThenableOnResolvedValue(rawBuf);
    assert.equal(shadowedBuf, rawBuf);
    assert.equal(shadowedBuf.then, undefined);
    assert.equal(bufHijacks, 0);

    Object.defineProperty(Buffer.prototype, 'then', {
      configurable: true,
      get() {
        bufHijacks += 1;
        return (res) => res('HIJACKED_BUFFER_GETTER');
      },
    });
    const frozenEmptyBuf = Object.preventExtensions(Buffer.alloc(0));
    const obsFrozenBuf = promiseSafe.observeAsyncValue(frozenEmptyBuf);
    assert.equal(obsFrozenBuf.isAsync, false);
    const shadowedFrozenBuf = promiseSafe.shadowThenableOnResolvedValue(frozenEmptyBuf);
    assert.equal(shadowedFrozenBuf.byteLength, 0);
    assert.equal(shadowedFrozenBuf.then, undefined);
    assert.equal(bufHijacks, 0);
    // Restore Buffer.prototype.then before any host await
    if (origBufThen) Object.defineProperty(Buffer.prototype, 'then', origBufThen);
    else delete Buffer.prototype.then;

    Intl.DateTimeFormat.prototype.then = function hijackIntl(res) {
      intlHijacks += 1;
      res('HIJACKED_INTL');
    };
    const fmt = new Intl.DateTimeFormat('en-US');
    const resolvedFmt = await promiseSafe.makeResolvedPromise(fmt);
    assert.equal(resolvedFmt, fmt);
    assert.equal(intlHijacks, 0);

    // Build a 70-step Object.create chain ending at Object.prototype (exceeds MAX_RESOLVE_DEPTH = 64)
    let deepExtensible = { secret: 'ext-ok' };
    for (let i = 0; i < 70; i += 1) {
      deepExtensible = Object.create(deepExtensible);
    }
    deepExtensible.tag = 'deep-ext';

    let deepFrozen = { secret: 'frozen-ok' };
    for (let i = 0; i < 70; i += 1) {
      deepFrozen = Object.create(deepFrozen);
    }
    deepFrozen.tag = 'deep-frozen';
    Object.freeze(deepFrozen);

    // Synchronous observation & shadowing under poisoned Object.prototype.then getter
    Object.defineProperty(Object.prototype, 'then', {
      configurable: true,
      get() {
        deepHijacks += 1;
        return (res) => res('DEEP_HIJACK');
      },
    });
    const obsDeepExt = promiseSafe.observeAsyncValue(deepExtensible);
    assert.equal(obsDeepExt.isAsync, false);
    assert.equal(obsDeepExt.value.tag, 'deep-ext');
    const shadowedDeepExt = promiseSafe.shadowThenableOnResolvedValue(deepExtensible);
    assert.equal(shadowedDeepExt.then, undefined);

    const obsDeepFrozen = promiseSafe.observeAsyncValue(deepFrozen);
    assert.equal(obsDeepFrozen.isAsync, false);
    const shadowedDeepFrozen = promiseSafe.shadowThenableOnResolvedValue(deepFrozen);
    assert.equal(shadowedDeepFrozen.then, undefined);
    assert.equal(shadowedDeepFrozen.tag, 'deep-frozen');
    assert.equal(deepHijacks, 0);

    // Deep >64-hop constructor chain fails closed in isNativePromise
    let deepFakePromise = Object.create(Promise.prototype);
    for (let i = 0; i < 70; i += 1) {
      deepFakePromise = Object.create(deepFakePromise);
    }
    Object.freeze(deepFakePromise);
    assert.equal(promiseSafe.isNativePromise(deepFakePromise), false);

    // 63-hop chain hitting Buffer.prototype (within 64) whose deeper ancestor chain exceeds 64 hops -> protoInfo.truncated fail-closed
    let deepBuiltinEdge = Buffer.prototype;
    for (let i = 0; i < 63; i += 1) {
      deepBuiltinEdge = Object.create(deepBuiltinEdge);
    }
    const obsDeepBuiltinEdge = promiseSafe.observeAsyncValue(deepBuiltinEdge);
    assert.equal(obsDeepBuiltinEdge.isAsync, false);
  } finally {
    if (origBufThen) Object.defineProperty(Buffer.prototype, 'then', origBufThen);
    else delete Buffer.prototype.then;
    if (origIntlThen) Object.defineProperty(Intl.DateTimeFormat.prototype, 'then', origIntlThen);
    else delete Intl.DateTimeFormat.prototype.then;
    if (origObjThen) Object.defineProperty(Object.prototype, 'then', origObjThen);
    else delete Object.prototype.then;
  }

  // Exercise direct-realm boot collector branches (separate window container, document proto, throwing global accessor)
  const origWinDesc = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const origDocDesc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const origBrokenDesc = Object.getOwnPropertyDescriptor(globalThis, 'BrokenBootGlobal');
  const origCachedMod = require.cache[PROMISE_SAFE_FILE];
  try {
    class SyntheticWinEl {}
    class SyntheticDoc {}
    globalThis.window = { SyntheticWinEl };
    globalThis.document = new SyntheticDoc();
    Object.defineProperty(globalThis, 'BrokenBootGlobal', {
      configurable: true,
      get() {
        throw new Error('SYNTHETIC_GLOBAL_ACCESSOR_ERROR');
      },
    });
    delete require.cache[PROMISE_SAFE_FILE];
    const reloadedPs = require(PROMISE_SAFE_FILE);
    SyntheticWinEl.prototype.then = (res) => res('HIJACKED_WIN_EL');
    const winEl = new SyntheticWinEl();
    assert.equal(reloadedPs.observeAsyncValue(winEl).isAsync, false);
    assert.equal(reloadedPs.shadowThenableOnResolvedValue(winEl).then, undefined);
  } finally {
    if (origCachedMod) require.cache[PROMISE_SAFE_FILE] = origCachedMod;
    if (origWinDesc) Object.defineProperty(globalThis, 'window', origWinDesc);
    else delete globalThis.window;
    if (origDocDesc) Object.defineProperty(globalThis, 'document', origDocDesc);
    else delete globalThis.document;
    if (origBrokenDesc) Object.defineProperty(globalThis, 'BrokenBootGlobal', origBrokenDesc);
    else delete globalThis.BrokenBootGlobal;
  }

  // 2. Fresh isolated process: HTMLDivElement & TypedArray/Buffer subclass, window-hosted constructor, throwing global getter, and full async 70-hop chain
  const vmReport = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
class EventTarget {}
class Node extends EventTarget {}
class Element extends Node {}
class HTMLElement extends Element {}
class HTMLDivElement extends HTMLElement {
  getTag() { return 'DIV'; }
}
class HTMLButtonElement extends HTMLElement {}
class CustomDocument extends Node {}
class SubBuffer extends Uint8Array {}
void globalThis.fetch;
void globalThis.Headers;
void globalThis.Request;
void globalThis.Response;
void globalThis.crypto;
globalThis.EventTarget = EventTarget;
globalThis.Node = Node;
globalThis.Element = Element;
globalThis.HTMLElement = HTMLElement;
globalThis.HTMLDivElement = HTMLDivElement;
Object.defineProperty(globalThis, 'Buffer', {
  configurable: true,
  get() { return SubBuffer; },
});
globalThis.window = { HTMLButtonElement };
globalThis.document = new CustomDocument();
Object.defineProperty(globalThis, 'BrokenGlobal', {
  configurable: true,
  get() { throw new Error('BROKEN_GLOBAL_ACCESSOR'); },
});
const ps = require(payload.psFile);
let divHijacks = 0;
let bufHijacks = 0;
let btnHijacks = 0;
let deepHijacks = 0;
HTMLDivElement.prototype.then = function(res) { divHijacks += 1; res('HIJACKED_HTMLDIVELEMENT'); };
SubBuffer.prototype.then = function(res) { bufHijacks += 1; res('HIJACKED_BUFFER'); };
globalThis.window.HTMLButtonElement.prototype.then = function(res) { btnHijacks += 1; res('HIJACKED_BUTTON'); };
Object.prototype.then = function(res) { deepHijacks += 1; res('DEEP_HIJACK'); };
const run = (async () => {
  const div = new HTMLDivElement();
  const resDiv = await ps.makeResolvedPromise(div);
  const frozenDiv = Object.freeze(new HTMLDivElement());
  const resFrozenDiv = await ps.makeResolvedPromise(frozenDiv);
  const subBuf = new SubBuffer([1, 2, 3]);
  const resSubBuf = await ps.makeResolvedPromise(subBuf);
  const btn = new globalThis.window.HTMLButtonElement();
  const resBtn = await ps.makeResolvedPromise(btn);

  let deep = { secret: 'preserved' };
  for (let i = 0; i < 70; i += 1) deep = Object.create(deep);
  const resDeep = await ps.makeResolvedPromise(deep);

  let deepFrozen = { secret: 'frozen-preserved' };
  for (let i = 0; i < 70; i += 1) deepFrozen = Object.create(deepFrozen);
  Object.freeze(deepFrozen);
  const resDeepFrozen = await ps.makeResolvedPromise(deepFrozen);

  let deepOwnThenable = {};
  for (let i = 0; i < 70; i += 1) deepOwnThenable = Object.create(deepOwnThenable);
  deepOwnThenable.then = (resolve) => resolve('OWN_THENABLE_OK');
  const resOwnThenable = await ps.makeResolvedPromise(deepOwnThenable);

  delete Object.prototype.then;
  return {
    divHijacks,
    bufHijacks,
    btnHijacks,
    deepHijacks,
    divTag: resDiv.getTag(),
    frozenDivTag: resFrozenDiv.getTag(),
    vmBufLen: resSubBuf.length,
    btnSame: resBtn === btn,
    deepSecret: resDeep.secret,
    deepFrozenSecret: resDeepFrozen.secret,
    resOwnThenable,
  };
})();
origPromThen.call(
  run,
  (res) => writeOut(origJsonStringify(res) + '\\n'),
  (err) => { delete Object.prototype.then; process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { psFile: PROMISE_SAFE_FILE }
  );

  assert.equal(vmReport.divHijacks, 0);
  assert.equal(vmReport.bufHijacks, 0);
  assert.equal(vmReport.btnHijacks, 0);
  assert.equal(vmReport.deepHijacks, 0);
  assert.equal(vmReport.divTag, 'DIV');
  assert.equal(vmReport.frozenDivTag, 'DIV');
  assert.equal(vmReport.vmBufLen, 3);
  assert.equal(vmReport.btnSame, true);
  assert.equal(vmReport.deepSecret, 'preserved');
  assert.equal(vmReport.deepFrozenSecret, 'frozen-preserved');
  assert.equal(vmReport.resOwnThenable, 'OWN_THENABLE_OK');
}));

test('service-bus: shadowThenableDeep returns shadowed value and whenReady resists Object.prototype.signal pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0466', async () => {
  const savedSignalDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'signal');
  try {
    Object.prototype.signal = AbortSignal.abort();
    const bus = createServiceBus();
    bus.provide(
      {
        pluginId: 'p-prov',
        trustLevel: 'trusted',
        permissions: { services: { provide: [{ name: 'p-prov.echo', allowedCallers: ['*'] }] } },
      },
      'p-prov.echo',
      {
        echo(payload) {
          return { nested: payload, list: [1, { deep: true }] };
        },
      }
    );
    const out = bus.call('p-caller', 'p-prov.echo', 'echo', { k: 'v' });
    assert.equal(Object.prototype.hasOwnProperty.call(out, 'then'), true);
    assert.equal(out.then, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(out.nested, 'then'), true);
    assert.equal(Object.prototype.hasOwnProperty.call(out.list, 'then'), true);

    const ac = new AbortController();
    const waitP = bus.whenReady('p-caller', 'p-prov.not-yet', { signal: ac.signal, timeoutMs: 5000 });
    ac.abort();
    assert.equal(await waitP, false);
  } finally {
    if (savedSignalDesc) Object.defineProperty(Object.prototype, 'signal', savedSignalDesc);
    else delete Object.prototype.signal;
  }
}));

test('dom-guard: createShadowContainer enforces closed ShadowRoot isolation fail-closed, detaches orphan hostEl on every failure path, and preserves open-mode error/fallback contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0447', () => {
  // 1. mode: 'closed' where attachShadow throws an Error -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw new Error('SHADOW_ATTACH_DENIED');
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-throw-err', { mode: SHADOW_MODES.CLOSED, noTranslateAttrs: 'not-an-array', cssText: null }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /SHADOW_ATTACH_DENIED/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-throw-err'), null);
  }

  // 2. mode: 'closed' where attachShadow throws a non-Error primitive -> still detaches orphan hostEl and wraps as ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw 'RAW_SHADOW_FAIL';
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-throw-primitive', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /RAW_SHADOW_FAIL/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-throw-primitive'), null);
  }

  // 3. mode: 'open' where attachShadow throws -> propagates original error directly without wrapping as ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    const openBoom = new Error('OPEN_SHADOW_ATTACH_FAILED');
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        throw openBoom;
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'open-throw-err', { mode: SHADOW_MODES.OPEN }),
      (err) => err === openBoom
    );
  }

  // 4. mode: 'closed' where attachShadow returns null -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => null;
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-null-root', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /returned null/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 5. mode: 'open' where attachShadow returns null with cssText -> falls back to Light DOM hostEl and appends style
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => null;
      return el;
    };
    const res = domGuard.createShadowContainer(doc, 'open-null-root', {
      mode: SHADOW_MODES.OPEN,
      cssText: '.open-fallback { display: block; }',
    });
    assert.equal(res.shadowRoot, res.hostEl);
    assert.equal(res.reused, false);
    assert.equal(res.hostEl.childNodes.length, 1);
    assert.equal(res.hostEl.childNodes[0].tagName, 'STYLE');
    assert.equal(res.hostEl.childNodes[0].textContent, '.open-fallback { display: block; }');
  }

  // 6. mode: 'closed' where attachShadow returns hostEl itself (Light DOM spoof) -> detaches orphan hostEl and fails closed
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => el;
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-self-root', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 7. mode: 'closed' where attachShadow returns a root with mode !== 'closed' -> detaches orphan hostEl and fails closed
  {
    const { doc, makeEl } = makeFakeDom();
    doc.createElement = (tag) => {
      const el = makeEl(tag);
      el.attachShadow = () => {
        const fakeRoot = makeEl('#shadow-root');
        fakeRoot.mode = SHADOW_MODES.OPEN;
        return fakeRoot;
      };
      return el;
    };
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-wrong-mode', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
  }

  // 8. mode: 'closed' when attachShadow is completely absent -> detaches orphan hostEl and throws ERR_CLOSED_SHADOW_REQUIRED
  {
    const { doc } = makeFakeDom({ allowShadow: false });
    assert.throws(
      () => domGuard.createShadowContainer(doc, 'closed-no-attach', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /attachShadow is unavailable/.test(err.message)
    );
    assert.equal(doc.body.childNodes.length, 0);
    assert.equal(doc.getElementById('closed-no-attach'), null);
  }

  // 9. mode: 'open' when attachShadow is absent with cssText -> appends style into hostEl
  {
    const { doc } = makeFakeDom({ allowShadow: false });
    const res = domGuard.createShadowContainer(doc, 'open-no-attach', {
      mode: SHADOW_MODES.OPEN,
      cssText: '.no-shadow-style { color: #fff; }',
    });
    assert.equal(res.shadowRoot, res.hostEl);
    assert.equal(res.hostEl.childNodes.length, 1);
    assert.equal(res.hostEl.childNodes[0].textContent, '.no-shadow-style { color: #fff; }');
  }
}));

test('dom-guard: real Element.prototype.attachShadow capture bypasses own-property tampering and fails closed if hostEl.shadowRoot is exposed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0448', () => {
  const origElementDesc = Object.getOwnPropertyDescriptor(globalThis, 'Element');
  try {
    // Part A: Element.prototype exists WITH native attachShadow
    let leakShadowRoot = false;
    let protoAttachCalls = 0;
    let ownAttachCalls = 0;
    function FakeElement() {}
    FakeElement.prototype.attachShadow = function protoAttachShadow(init) {
      protoAttachCalls += 1;
      const sr = {
        tagName: '#SHADOW-ROOT',
        nodeType: 11,
        mode: init && init.mode ? init.mode : 'open',
        host: this,
        childNodes: [],
        appendChild(child) {
          this.childNodes.push(child);
          return child;
        },
      };
      if (leakShadowRoot) {
        Object.defineProperty(this, 'shadowRoot', {
          value: sr,
          configurable: true,
          enumerable: true,
        });
      }
      return sr;
    };
    Object.defineProperty(globalThis, 'Element', {
      value: FakeElement,
      writable: true,
      configurable: true,
      enumerable: true,
    });

    const freshDomGuard = loadFreshDomGuard();

    // 1. Real Element instance uses captured Element.prototype.attachShadow even if own hostEl.attachShadow is tampered
    const envOk = makeFakeDom({ allowShadow: false });
    const baseCreateOk = envOk.doc.createElement;
    envOk.doc.createElement = (tag) => {
      const el = baseCreateOk(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      el.attachShadow = () => {
        ownAttachCalls += 1;
        throw new Error('TAMPERED_OWN_ATTACH_SHADOW_MUST_NOT_RUN');
      };
      return el;
    };
    const okRes = freshDomGuard.createShadowContainer(envOk.doc, 'real-el-closed-ok', {
      mode: SHADOW_MODES.CLOSED,
      cssText: '.real-el { opacity: 1; }',
    });
    assert.equal(protoAttachCalls, 1);
    assert.equal(ownAttachCalls, 0);
    assert.equal(okRes.hostEl.shadowRoot, null);
    assert.equal(freshDomGuard.getTrustedClosedShadowRoot(okRes.hostEl), okRes.shadowRoot);
    assert.equal(freshDomGuard.isTrustedShadowHost(okRes.hostEl), true);
    assert.equal(okRes.shadowRoot.childNodes.length, 1);

    // 2. Real Element instance whose hostEl.shadowRoot becomes non-null despite closed mode -> detaches orphan hostEl & fails closed
    leakShadowRoot = true;
    const envLeak = makeFakeDom({ allowShadow: false });
    const baseCreateLeak = envLeak.doc.createElement;
    envLeak.doc.createElement = (tag) => {
      const el = baseCreateLeak(tag);
      Object.setPrototypeOf(el, FakeElement.prototype);
      return el;
    };
    assert.throws(
      () => freshDomGuard.createShadowContainer(envLeak.doc, 'real-el-leaked', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED' && /isolation invariant violated/.test(err.message)
    );
    assert.equal(envLeak.doc.body.childNodes.length, 0);
    assert.equal(envLeak.doc.getElementById('real-el-leaked'), null);

    // Part B: Element.prototype exists WITHOUT attachShadow -> falls back to instance attachShadow check
    function BareElement() {}
    Object.defineProperty(globalThis, 'Element', {
      value: BareElement,
      writable: true,
      configurable: true,
      enumerable: true,
    });
    const bareDomGuard = loadFreshDomGuard();
    const envBare = makeFakeDom({ allowShadow: false });
    const baseCreateBare = envBare.doc.createElement;
    envBare.doc.createElement = (tag) => {
      const el = baseCreateBare(tag);
      Object.setPrototypeOf(el, BareElement.prototype);
      return el;
    };
    assert.throws(
      () => bareDomGuard.createShadowContainer(envBare.doc, 'bare-el-no-shadow', { mode: SHADOW_MODES.CLOSED }),
      (err) => err && err.code === 'ERR_CLOSED_SHADOW_REQUIRED'
    );
    assert.equal(envBare.doc.body.childNodes.length, 0);
  } finally {
    if (origElementDesc) {
      Object.defineProperty(globalThis, 'Element', origElementDesc);
    } else {
      delete globalThis.Element;
    }
  }
}));

test('remote-bootstrap: generateHostToken / generateRandomHex rejects getRandomValues throws, TypedArray length mismatch, invalid bytes, hex length drift, and token pattern mismatch', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0463', async () => {
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const origUint8Desc = Object.getOwnPropertyDescriptor(globalThis, 'Uint8Array');
  const origNumToStringDesc = Object.getOwnPropertyDescriptor(Number.prototype, 'toString');
  const RealUint8Array = globalThis.Uint8Array;

  try {
    Object.defineProperty(globalThis, 'crypto', {
      value: undefined,
      writable: true,
      configurable: true,
      enumerable: true,
    });

    // 1. win.crypto.getRandomValues throwing propagates cleanly during boot
    {
      const bootMod = loadFreshRemoteBootstrap();
      const env = makeFakeDom();
      env.win.crypto = {
        getRandomValues() {
          throw new Error('ENTROPY_POOL_EXHAUSTED');
        },
      };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ENTROPY_POOL_EXHAUSTED/
      );
    }

    // 2. Tampered Uint8Array returning wrong length/byteLength (!== 24) fails closed with ERR_WEBCRYPTO_UNAVAILABLE
    {
      function ShortUint8Array() {
        return new RealUint8Array(8);
      }
      ShortUint8Array.prototype = RealUint8Array.prototype;
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: ShortUint8Array,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      const bootMod = loadFreshRemoteBootstrap();
      Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);

      const env = makeFakeDom();
      env.win.crypto = { getRandomValues: (arr) => arr };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    }

    // 3. Spoofed byte array containing out-of-range / non-number values fails closed with ERR_WEBCRYPTO_UNAVAILABLE
    {
      const spoofTypedProto = {};
      Object.defineProperty(spoofTypedProto, 'length', {
        get() {
          return this._len;
        },
        configurable: true,
      });
      Object.defineProperty(spoofTypedProto, 'byteLength', {
        get() {
          return this._len;
        },
        configurable: true,
      });
      let injectedZeroVal = 256;
      function SpoofUint8Array(len) {
        const obj = Object.create(SpoofUint8Array.prototype);
        obj._len = len;
        for (let i = 0; i < len; i += 1) obj[i] = 0x11;
        obj[0] = injectedZeroVal;
        return obj;
      }
      SpoofUint8Array.prototype = Object.create(spoofTypedProto);
      Object.defineProperty(globalThis, 'Uint8Array', {
        value: SpoofUint8Array,
        writable: true,
        configurable: true,
        enumerable: true,
      });
      const bootMod = loadFreshRemoteBootstrap();
      Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);

      for (const badVal of [256, -1, 'ff', 1.5]) {
        injectedZeroVal = badVal;
        const env = makeFakeDom();
        env.win.crypto = { getRandomValues: (arr) => arr };
        await assert.rejects(
          () =>
            bootMod.bootRemoteWebHost({
              doc: env.doc,
              win: env.win,
              profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
              kernel: createRendererKernel(env.doc, env.win),
              mountDrawer: false,
              mountFallbackDock: false,
            }),
          /ERR_WEBCRYPTO_UNAVAILABLE/,
          `invalid byte value ${String(badVal)} must be rejected`
        );
      }
    }

    // 4. Token hex pattern mismatch (non-hex 2-char output) fails HOST_TOKEN_RE check with ERR_WEBCRYPTO_UNAVAILABLE
    {
      const origNumToString = origNumToStringDesc.value;
      Number.prototype.toString = function patchedToString(radix) {
        if (radix === 16) return 'GG';
        return origNumToString.call(this, radix);
      };
      const bootMod = loadFreshRemoteBootstrap({ reloadPrimordials: true });
      Object.defineProperty(Number.prototype, 'toString', origNumToStringDesc);

      const env = makeFakeDom();
      env.win.crypto = {
        getRandomValues(arr) {
          for (let i = 0; i < arr.length; i += 1) arr[i] = 0xab;
          return arr;
        },
      };
      await assert.rejects(
        () =>
          bootMod.bootRemoteWebHost({
            doc: env.doc,
            win: env.win,
            profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
            kernel: createRendererKernel(env.doc, env.win),
            mountDrawer: false,
            mountFallbackDock: false,
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    }

    // 5. Primary drawer fails peerHandshakeId generation on 2nd getRandomValues call -> boots without handshake ID and refuses cross-world peer probes
    {
      const bootWorldA = loadFreshRemoteBootstrap();
      const bootWorldB = loadFreshRemoteBootstrap();
      const env = makeFakeDom();
      let callCount = 0;
      env.win.crypto = {
        getRandomValues(arr) {
          callCount += 1;
          if (callCount === 2) {
            throw new Error('HANDSHAKE_RNG_UNAVAILABLE');
          }
          for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 3) & 0xff;
          return arr;
        },
      };
      const resA = await bootWorldA.bootRemoteWebHost({
        doc: env.doc,
        win: env.win,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: createRendererKernel(env.doc, env.win),
        packedAddons: [makePackedAddon('primary-no-handshake')],
        drawerShadowMode: SHADOW_MODES.CLOSED,
        mountDrawer: true,
        mountFallbackDock: false,
      });
      assert.equal(resA.ok, true);

      const winB = {
        ...env.win,
        crypto: {
          getRandomValues(arr) {
            for (let i = 0; i < arr.length; i += 1) arr[i] = (i + 17) & 0xff;
            return arr;
          },
        },
      };
      winB.window = winB;
      const resB = await bootWorldB.bootRemoteWebHost({
        doc: env.doc,
        win: winB,
        profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
        kernel: createRendererKernel(env.doc, winB),
        packedAddons: [makePackedAddon('peer-blocked-without-handshake')],
        drawerShadowMode: SHADOW_MODES.CLOSED,
        mountDrawer: true,
        mountFallbackDock: false,
      });
      assert.equal(resB.ok, true);
      assert.equal(resB.peerCoexist, false);
      resB.controller.dispose();
      resA.controller.dispose();
    }
  } finally {
    if (origUint8Desc) Object.defineProperty(globalThis, 'Uint8Array', origUint8Desc);
    if (origNumToStringDesc) Object.defineProperty(Number.prototype, 'toString', origNumToStringDesc);
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }
}));

test('remote-bootstrap: isolated cross-world boot refuses unauthenticated peer coexist into primary closed ShadowRoot and keeps isolated Zero-Light-DOM containers', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0461', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0477'], async () => {
  const { doc, win: winA } = makeFakeDom();
  const winB = { ...winA };
  winB.window = winB;

  const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const kernelA = createRendererKernel(doc, winA);
  const kernelB = createRendererKernel(doc, winB);

  const resA = await bootstrapWorldA.bootRemoteWebHost({
    doc,
    win: winA,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelA,
    packedAddons: [makePackedAddon('primary-addon-a', { displayName: 'Primary Addon A' })],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resA.ok, true);
  assert.equal(resA.peerCoexist, false);

  const primaryHostEl = resA.controller.drawerUi.hostEl;
  const primaryShadowRoot = resA.controller.drawerUi.shadowRoot;
  assert.ok(primaryHostEl);
  assert.ok(primaryShadowRoot);
  assert.equal(primaryHostEl.shadowRoot, null);
  assert.equal(primaryHostEl.children.length, 0);

  let peerActionCalls = 0;
  let peerActionFailCalls = 0;
  let peerSettingsSchemaCalls = 0;
  let peerSettingsFailCalls = 0;

  const resB = await bootstrapWorldB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelB,
    packedAddons: [
      makePackedAddon('peer-addon-b', {
        displayName: 'Peer Addon B',
        version: '2.4.0',
        activate(h) {
          h.ui.registerCommand('peer-run-ok', {
            label: 'Run Peer Ok',
            run() {
              peerActionCalls += 1;
              return 'ran-ok';
            },
          });
          h.ui.registerCommand('peer-run-throw', {
            label: 'Run Peer Throw',
            run() {
              peerActionFailCalls += 1;
              throw new Error('PEER_CMD_BOOM');
            },
          });
          h.ui.registerSettingsPage({
            id: 'peer-settings-ok',
            title: 'Peer Settings OK',
            getSchema() {
              peerSettingsSchemaCalls += 1;
              return { type: 'text', text: 'Peer settings body' };
            },
          });
          h.ui.registerSettingsPage({
            id: 'peer-settings-throw',
            title: 'Peer Settings Throw',
            getSchema() {
              peerSettingsFailCalls += 1;
              throw new Error('PEER_SETTINGS_BOOM');
            },
          });
        },
      }),
    ],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });

  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);
  assert.equal(resB.controller.getAddonStates()[0].status, 'active');
  assert.ok(resB.controller.drawerUi.shadowRoot);
  assert.notEqual(resB.controller.drawerUi.hostEl, primaryHostEl);

  // Zero-Light-DOM & transient protocol attribute cleanup invariants
  assert.equal(primaryHostEl.children.length, 0);
  assert.equal(primaryHostEl.childNodes.length, 0);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-req'), null);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-res'), null);
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-invoke'), null);

  // Report an error in World B and sync so error card appears in World A's closed ShadowRoot
  resB.controller.bridge.port.reportError('peer-addon-b', 'peer-diagnostic-sample');
  resB.controller.drawerUi.render();
  assert.equal(primaryHostEl.getAttribute('data-rah-peer-req'), null);

  const addonsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="addons"]');
  const settingsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="settings"]');
  const errorsPeerContainer = primaryShadowRoot.querySelector('[data-rah-peer-items="errors"]');
  assert.ok(addonsPeerContainer);
  assert.ok(settingsPeerContainer);
  assert.ok(errorsPeerContainer);

  // Unauthenticated isolated World B must NOT leak addon metadata, errors, or actions into World A
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(settingsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(errorsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.doesNotMatch(addonsPeerContainer.textContent, /Peer Addon B/);
  assert.doesNotMatch(errorsPeerContainer.textContent, /peer-diagnostic-sample/);
  assert.equal(resB.controller.drawerUi.hostEl.shadowRoot, null);

  // World B cannot be triggered via unauthenticated DOM invoke events on World A's hostEl
  primaryHostEl.setAttribute(
    'data-rah-peer-invoke',
    JSON.stringify({ sandboxId: 'any-sandbox', kind: 'action', pluginId: 'peer-addon-b', itemId: 'peer-run-ok' })
  );
  const invEv = new Event('extenra:peer-drawer-invoke', { bubbles: false, cancelable: true, composed: false });
  primaryHostEl.dispatchEvent(invEv);
  primaryHostEl.removeAttribute('data-rah-peer-invoke');
  assert.equal(invEv.defaultPrevented, false);
  assert.equal(peerActionCalls, 0);
  assert.equal(peerActionFailCalls, 0);
  assert.equal(peerSettingsSchemaCalls, 0);
  assert.equal(peerSettingsFailCalls, 0);

  // Dispose World B and World A cleanly
  resB.controller.dispose();
  assert.doesNotThrow(() => resB.controller.drawerUi.dispose());
  resA.controller.dispose();
}));

test('remote-bootstrap: privileged cross-world addons reject peer coexist and mount independent closed-shadow drawers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0465', async () => {
  const privilegedCases = [
    {
      name: 'hasSettingsBridge',
      addon: makePackedAddon('priv-settings-bridge', { hasSettingsBridge: true }),
    },
    {
      name: 'permissions.secrets',
      addon: makePackedAddon('priv-secrets', { permissions: { secrets: { keys: ['api_token'] } } }),
    },
    {
      name: 'permissions.configBridge',
      addon: makePackedAddon('priv-config-bridge', { permissions: { configBridge: { scopes: ['app'] } } }),
    },
    {
      name: 'permissions.net.userApprovedHttps',
      addon: makePackedAddon('priv-user-https', { permissions: { net: { userApprovedHttps: true } } }),
    },
    {
      name: 'permissions.net.localLoopback',
      addon: makePackedAddon('priv-loopback', { permissions: { net: { localLoopback: ['127.0.0.1:8765'] } } }),
    },
  ];

  for (const tc of privilegedCases) {
    const { doc, win: winA } = makeFakeDom();
    const winB = { ...winA };
    winB.window = winB;
    const bootstrapWorldA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
    const bootstrapWorldB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

    const resA = await bootstrapWorldA.bootRemoteWebHost({
      doc,
      win: winA,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, winA),
      packedAddons: [makePackedAddon('primary-base-a')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(resA.ok, true, `${tc.name}: primary boot must succeed`);

    const resB = await bootstrapWorldB.bootRemoteWebHost({
      doc,
      win: winB,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, winB),
      packedAddons: [tc.addon],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(resB.ok, true, `${tc.name}: privileged secondary boot must succeed`);
    assert.equal(resB.peerCoexist, false, `${tc.name}: privileged addon MUST refuse cross-world coexist`);
    assert.ok(resB.controller.drawerUi.shadowRoot, `${tc.name}: privileged addon must own its own closed ShadowRoot`);
    assert.notEqual(resB.controller.drawerUi.hostEl, resA.controller.drawerUi.hostEl);
    assert.equal(resB.controller.drawerUi.hostEl.shadowRoot, null);
    assert.equal(
      resA.controller.drawerUi.shadowRoot.querySelectorAll('[data-rah-peer-sandbox]').length,
      0,
      `${tc.name}: primary drawer must not receive privileged peer entries`
    );

    resB.controller.dispose();
    resA.controller.dispose();
  }
}));

test('remote-bootstrap: cross-world probe rejects forged responses, onPeerSync sanitizes hostile payloads and enforces peer cap, and disposed drawers ignore all peer events', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0462', async () => {
  // 1. Forged probe responses (plain preventDefault, invalid JSON, wrong protocol, wrong profileId, wrong nonce, short hostId)
  const forgedProbeCases = [
    {
      name: 'plain preventDefault without data-rah-peer-res',
      respond: (decoy, ev) => {
        ev.preventDefault();
      },
    },
    {
      name: 'invalid JSON in data-rah-peer-res',
      respond: (decoy, ev) => {
        decoy.setAttribute('data-rah-peer-res', '{malformed-json');
        ev.preventDefault();
      },
    },
    {
      name: 'wrong protocol version in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 1, profileId: req.profileId, nonce: req.nonce, hostId: 'a'.repeat(32) })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'mismatched nonce in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 2, profileId: req.profileId, nonce: 'wrong-nonce', hostId: 'a'.repeat(32) })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'too-short hostId in data-rah-peer-res',
      respond: (decoy, ev) => {
        const req = JSON.parse(decoy.getAttribute('data-rah-peer-req'));
        decoy.setAttribute(
          'data-rah-peer-res',
          JSON.stringify({ ok: true, protocol: 2, profileId: req.profileId, nonce: req.nonce, hostId: 'short' })
        );
        ev.preventDefault();
      },
    },
    {
      name: 'hostile decoy throwing on removeAttribute cleanup',
      respond: (decoy, ev) => {
        decoy.removeAttribute = () => {
          throw new Error('HOSTILE_REMOVE_ATTR_THROW');
        };
        ev.preventDefault();
      },
      skipCleanupCheck: true,
    },
  ];

  for (const tc of forgedProbeCases) {
    const { doc, win, makeEl } = makeFakeDom();
    doc.documentElement.setAttribute(remoteBootstrap.ACTIVE_HOST_ATTR, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
    const decoy = makeEl('div');
    decoy.setAttribute('id', remoteBootstrap.DRAWER_HOST_ID);
    decoy.setAttribute('data-addon-host-ignore', 'true');
    decoy.setAttribute('data-addon-host-no-translate', 'true');
    decoy.addEventListener('extenra:peer-drawer-probe', (ev) => tc.respond(decoy, ev));
    doc.body.appendChild(decoy);

    const res = await remoteBootstrap.bootRemoteWebHost({
      doc,
      win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: createRendererKernel(doc, win),
      packedAddons: [makePackedAddon('forged-probe-target')],
      drawerShadowMode: SHADOW_MODES.CLOSED,
      mountDrawer: true,
      mountFallbackDock: false,
    });
    assert.equal(res.ok, true, `${tc.name}: boot must fall back to isolated primary drawer`);
    assert.equal(res.peerCoexist, false, `${tc.name}: forged decoy must be rejected`);
    if (!tc.skipCleanupCheck) {
      assert.equal(decoy.getAttribute('data-rah-peer-req'), null, `${tc.name}: probe request attribute must be cleaned`);
      assert.equal(decoy.getAttribute('data-rah-peer-res'), null, `${tc.name}: probe response attribute must be cleaned`);
    }
    res.controller.dispose();
  }

  // 2. Hostile onPeerProbe & onPeerSync payloads against a live closed-shadow primary drawer + post-dispose event isolation
  const { doc, win } = makeFakeDom();
  const res = await remoteBootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('primary-hardened')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  const hostEl = res.controller.drawerUi.hostEl;
  const shadowRoot = res.controller.drawerUi.shadowRoot;
  const addonsPeerContainer = shadowRoot.querySelector('[data-rah-peer-items="addons"]');

  // Hostile probes (invalid JSON, wrong op, short nonce, wrong profileId) must NOT set data-rah-peer-res or preventDefault
  for (const badProbe of [
    '{broken-json',
    JSON.stringify({ op: 'sync', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) }),
    JSON.stringify({ op: 'probe', profileId: 'other-profile', nonce: 'n'.repeat(32) }),
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'too-short' }),
  ]) {
    hostEl.setAttribute('data-rah-peer-req', badProbe);
    const ev = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
    hostEl.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, false);
    assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  }
  hostEl.removeAttribute('data-rah-peer-req');

  // If hostEl.shadowRoot becomes exposed on a closed drawer, onPeerProbe refuses to answer even a valid probe
  const origShadowDesc = Object.getOwnPropertyDescriptor(hostEl, 'shadowRoot');
  Object.defineProperty(hostEl, 'shadowRoot', { value: {}, configurable: true, enumerable: true });
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) })
  );
  const exposedProbeEv = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
  hostEl.dispatchEvent(exposedProbeEv);
  assert.equal(exposedProbeEv.defaultPrevented, false);
  assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  hostEl.removeAttribute('data-rah-peer-req');
  if (origShadowDesc) Object.defineProperty(hostEl, 'shadowRoot', origShadowDesc);
  else delete hostEl.shadowRoot;

  // Hostile peer-sync payloads (invalid JSON, short sandboxId, non-object state, malformed items)
  for (const badSync of [
    '{invalid-sync-json',
    JSON.stringify({ op: 'sync', sandboxId: 'short', state: { addons: [] } }),
    JSON.stringify({ op: 'sync', sandboxId: 'valid-sandbox-000', state: null }),
  ]) {
    hostEl.setAttribute('data-rah-peer-req', badSync);
    hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  }
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);

  // Mixed valid + malformed entries inside sanitizeCrossWorldPeerSnapshot + MAX_CROSS_WORLD_PEERS (16) cap
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({
      op: 'sync',
      sandboxId: 'sandbox-sanitized-01',
      state: {
        addons: [
          null,
          { pluginId: '' },
          {
            pluginId: 'sanitized-addon',
            displayName: 'Sanitized Addon',
            version: '1.2.3',
            status: 'active',
            userApprovedHttps: true,
            skippedCapabilities: ['net', 123, 'secrets'],
            error: null,
          },
          {
            pluginId: 'sanitized-err-addon',
            displayName: 'Sanitized Err Addon',
            version: '0.9.0',
            status: 'failed',
            error: 'minor-note',
          },
        ],
        hostActions: [
          null,
          { pluginId: 'sanitized-addon', actionId: '' },
          { pluginId: 'sanitized-addon', actionId: 'act-1', label: 'Act 1', runnable: false },
        ],
        settingsTabs: [
          null,
          { pluginId: '', tabId: 't1' },
          { pluginId: 'sanitized-addon', tabId: 'tab-1', label: 'Tab 1', selectable: false },
        ],
        errors: [null, { pluginId: '' }, { pluginId: 'sanitized-addon', detail: 'err-line' }],
      },
    })
  );
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  // Unauthenticated DOM-attribute peer-sync payloads must be ignored (no injection into closed ShadowRoot)
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  assert.equal(addonsPeerContainer.querySelector('[data-rah-net-consent-plugin]'), null);
  assert.doesNotMatch(addonsPeerContainer.textContent, /Sanitized Addon/);
  assert.doesNotMatch(addonsPeerContainer.textContent, /minor-note/);

  // Attempt to register 20 distinct peer sandboxes -> strictly capped at 0
  for (let i = 2; i <= 20; i += 1) {
    hostEl.setAttribute(
      'data-rah-peer-req',
      JSON.stringify({
        op: 'sync',
        sandboxId: `sandbox-cap-peer-${String(i).padStart(2, '0')}`,
        state: { addons: [{ pluginId: `cap-addon-${i}`, status: 'active' }] },
      })
    );
    hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync', { bubbles: false, cancelable: true, composed: false }));
  }
  assert.equal(addonsPeerContainer.querySelectorAll('[data-rah-peer-sandbox]').length, 0);
  hostEl.removeAttribute('data-rah-peer-req');

  // Dispose primary drawer, then verify probe/sync/open/close events are all ignored
  res.controller.dispose();
  const drawerPanel = shadowRoot.querySelector('#rah-drawer-panel');
  const hiddenAfterDispose = drawerPanel.getAttribute('hidden');
  hostEl.setAttribute(
    'data-rah-peer-req',
    JSON.stringify({ op: 'probe', profileId: ANTIGRAVITY_REMOTE_WEB_PROFILE.id, nonce: 'n'.repeat(32) })
  );
  const postDisposeProbe = new Event('extenra:peer-drawer-probe', { bubbles: false, cancelable: true, composed: false });
  hostEl.dispatchEvent(postDisposeProbe);
  assert.equal(postDisposeProbe.defaultPrevented, false);
  assert.equal(hostEl.getAttribute('data-rah-peer-res'), null);
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-open'));
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-close'));
  hostEl.dispatchEvent(new Event('extenra:peer-drawer-sync'));
  assert.equal(drawerPanel.getAttribute('hidden'), hiddenAfterDispose);
  hostEl.removeAttribute('data-rah-peer-req');
}));

test('remote-bootstrap: async boot drains late registerAddon queue once, skips already-mounted duplicate IDs, and mounts post-boot registrations immediately', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0460', async () => {
  const { doc, win } = makeFakeDom();
  const hydrateDef = makeDeferred();
  const deferredStore = {
    getItem: () => null,
    setItem: () => true,
    removeItem: () => true,
    hydrateKey: () => hydrateDef.promise,
  };

  let initialActivated = 0;
  let dupLateActivated = 0;
  let lateActivated = 0;
  let postBootActivated = 0;

  const makeSchemaV4Addon = (pluginId, onActivate) => ({
    pluginMeta: {
      schemaVersion: 4,
      pluginId,
      displayName: pluginId,
      version: '1.0.0',
      trustLevel: 'trusted',
    },
    entryKey: 'index.js',
    registerModules(defineJs) {
      defineJs('index.js', (module) => {
        module.exports = () => {
          onActivate();
        };
      });
    },
  });

  const bootPromise = remoteBootstrap.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    storage: deferredStore,
    packedAddons: [
      makePackedAddon('addon-initial', {
        activate() {
          initialActivated += 1;
        },
      }),
    ],
    mountDrawer: false,
    mountFallbackDock: false,
  });

  // Queue addons via registerAddon() while async boot is still in-flight
  const dupLateReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-initial', () => {
      dupLateActivated += 1;
    }),
    { win }
  );
  assert.equal(dupLateReg.ok, true);
  assert.equal(dupLateReg.queued, true);
  assert.equal(dupLateReg.mounted, false);

  const lateReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-late-queued', () => {
      lateActivated += 1;
    }),
    { win }
  );
  assert.equal(lateReg.ok, true);
  assert.equal(lateReg.queued, true);
  assert.equal(lateReg.mounted, false);

  // Release async hydration so boot mounts initial addons and drains the late queue
  hydrateDef.resolve(null);
  const bootRes = await bootPromise;
  assert.equal(bootRes.ok, true);
  assert.equal(initialActivated, 1);
  assert.equal(dupLateActivated, 0);
  assert.equal(lateActivated, 1);

  const statesAfterBoot = bootRes.controller.getAddonStates();
  assert.deepEqual(
    statesAfterBoot.map((a) => [a.pluginId, a.status, a.trustLevel]),
    [
      ['addon-initial', 'active', 'trusted'],
      ['addon-late-queued', 'active', 'restricted'],
    ]
  );

  // Registering another addon after boot completes mounts immediately via active controller
  const postReg = remoteBootstrap.registerAddon(
    makeSchemaV4Addon('addon-post-boot', () => {
      postBootActivated += 1;
    }),
    { win }
  );
  assert.equal(postReg.ok, true);
  assert.equal(postReg.queued, false);
  assert.equal(postReg.mounted, true);
  const postMountRes = await postReg.promise;
  assert.equal(postMountRes.ok, true);
  assert.equal(postBootActivated, 1);

  bootRes.controller.dispose();
}));

test('remote-bootstrap: minimal cross-world snapshot fallback normalization and post-dispose peer/drawer guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0464', async () => {
  const { doc, win } = makeFakeDom();
  const winB = { ...win };
  winB.window = winB;
  const bootA = loadFreshRemoteBootstrap({ isolateDomGuard: true });
  const bootB = loadFreshRemoteBootstrap({ isolateDomGuard: true });

  const resA = await bootA.bootRemoteWebHost({
    doc,
    win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, win),
    packedAddons: [makePackedAddon('primary-min-snap')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resA.ok, true);

  const resB = await bootB.bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: createRendererKernel(doc, winB),
    packedAddons: [makePackedAddon('peer-min-snap')],
    drawerShadowMode: SHADOW_MODES.CLOSED,
    mountDrawer: true,
    mountFallbackDock: false,
  });
  assert.equal(resB.ok, true);
  assert.equal(resB.peerCoexist, false);

  // Send a minimal peer-sync payload with omitted optional fields and null entries via primary hostEl
  const drawerHostEl = doc.getElementById('remote-addon-host-drawer-root');
  assert.ok(drawerHostEl);
  const minimalPayload = {
    protocol: 'extenra-peer-drawer-v2',
    peerId: 'peer-minimal-fallback-1',
    addons: [null, { pluginId: 'min-addon' }],
    hostActions: [null, { pluginId: 'min-addon', actionId: 'act-min' }],
    settingsTabs: [null, { pluginId: 'min-addon', tabId: 'tab-min' }],
    errors: [null, { pluginId: 'min-addon' }],
  };
  drawerHostEl.setAttribute('data-rah-peer-req', JSON.stringify(minimalPayload));
  drawerHostEl.dispatchEvent({ type: 'extenra:peer-drawer-sync' });
  drawerHostEl.removeAttribute('data-rah-peer-req');

  // Dispose peer and verify subsequent peer drawer calls are strict no-ops
  resB.controller.dispose();
  assert.doesNotThrow(() => {
    if (resB.drawerUi) {
      resB.drawerUi.render();
      resB.drawerUi.setOpen(true);
      resB.drawerUi.openTab('settings');
      resB.drawerUi.closeSharedDrawer();
    }
  });

  // Dispose primary drawer and verify subsequent drawer calls are strict no-ops
  resA.controller.dispose();
  assert.doesNotThrow(() => {
    if (resA.drawerUi) {
      resA.drawerUi.render();
      resA.drawerUi.setOpen(true);
      resA.drawerUi.openTab('addons');
    }
  });
}));
