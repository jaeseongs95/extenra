'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const PROMISE_SAFE_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');
const PRIMORDIALS_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'primordials.js');
const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
const EVENT_BUS_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'event-bus.js');
const SERVICE_BUS_POLICY_PATH = path.resolve(__dirname, '..', '..', 'src', 'core', 'service-bus-policy.js');

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

test('TC-PROMISE-SAFE-01: promise-safe.js resists full Promise.prototype / species / Object.prototype.then pollution across native promises, frozen promises, and custom thenables', async () => {
  const res = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const assert = require('node:assert/strict');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromise = Promise;
const origThenCall = Function.prototype.call.bind(Promise.prototype.then);
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const origDescs = {
  then: Object.getOwnPropertyDescriptor(Promise.prototype, 'then'),
  catch: Object.getOwnPropertyDescriptor(Promise.prototype, 'catch'),
  finally: Object.getOwnPropertyDescriptor(Promise.prototype, 'finally'),
  constructor: Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor'),
  resolve: Object.getOwnPropertyDescriptor(Promise, 'resolve'),
  reject: Object.getOwnPropertyDescriptor(Promise, 'reject'),
  species: Object.getOwnPropertyDescriptor(Promise, Symbol.species),
  objThen: Object.getOwnPropertyDescriptor(Object.prototype, 'then'),
};
const restore = () => {
  for (const k of ['then', 'catch', 'finally', 'constructor']) {
    if (origDescs[k]) Object.defineProperty(origPromise.prototype, k, origDescs[k]);
    else delete origPromise.prototype[k];
  }
  if (origDescs.resolve) Object.defineProperty(origPromise, 'resolve', origDescs.resolve);
  else delete origPromise.resolve;
  if (origDescs.reject) Object.defineProperty(origPromise, 'reject', origDescs.reject);
  else delete origPromise.reject;
  if (origDescs.species) Object.defineProperty(origPromise, Symbol.species, origDescs.species);
  else delete origPromise[Symbol.species];
  if (origDescs.objThen) Object.defineProperty(Object.prototype, 'then', origDescs.objThen);
  else delete Object.prototype.then;
};
const awaitNative = (p) => new origPromise((resolve, reject) => origThenCall(p, resolve, reject));
const ps = require(payload.promiseSafePath);
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
const run = () => {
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
  return new origPromise((topResolve, topReject) => {
    const steps = [];
    const step = (fn) => steps.push(fn);
    let caughtMsg = null;
    let frozenErr = null;
    let finallyRan = 0;
    const pOk = new origPromise((resolve) => setTimeout(() => resolve({ ok: 1 }), 5));
    const obsOk = ps.observeAsyncValue(pOk, (v) => v.ok + 1);
    assert.equal(obsOk.isAsync, true);
    const pErr = new origPromise((_, reject) => setTimeout(() => reject(new Error('BOOM_NATIVE')), 5));
    const obsErr = ps.observeAsyncValue(pErr, undefined, (err) => {
      caughtMsg = err.message;
      return 'RECOVERED';
    });
    const pFrozen = Object.preventExtensions(new origPromise(() => {}));
    const obsFrozen = ps.observeAsyncValue(pFrozen, undefined, (err) => {
      frozenErr = err.message;
      return 'FROZEN_HANDLED';
    });
    const customOk = {
      then(resolve, reject) {
        resolve(41);
        reject(new Error('IGNORED_SECOND'));
      },
    };
    const obsCustomOk = ps.observeAsyncValue(customOk, (v) => v + 1);
    const customThrow = { then() { throw new Error('THENABLE_SYNC_THROW'); } };
    const obsCustomThrow = ps.observeAsyncValue(customThrow, undefined, (err) => err.message);
    const badGetter = {};
    Object.defineProperty(badGetter, 'then', { get() { throw new Error('THENABLE_GETTER_THROW'); } });
    const obsGetter = ps.observeAsyncValue(badGetter, undefined, (err) => err.message);
    const obsGetterRej = ps.observeAsyncValue(badGetter).promise;
    const s1 = ps.safeResolveAndThen(10, (x) => x * 2);
    const s2 = ps.safeResolveAndThen(10);
    const s3 = ps.safeResolveAndThen(10, () => { throw new Error('SYNC_MAP_ERR'); }, (e) => e.message);
    const s4 = ps.safeResolveAndThen(10, () => { throw new Error('UNCAUGHT_MAP_ERR'); });
    const chainedP = ps.makeRejectedPromise(new Error('CHAIN_ERR')).catch((e) => e.message).finally(() => { finallyRan += 1; });

    let okVal;
    let errVal;
    let frozenVal;
    let customOkVal;
    let customThrowVal;
    let getterVal;
    let getterRejected = false;
    let s4Rejected = false;
    let chainedVal;
    let plainVal;
    let foreignVal;
    let foreignHijacks = 0;
    const runPart2 = () => {
      const foreignProto = Object.create(null);
      Object.defineProperty(foreignProto, Symbol.toStringTag, { value: 'Date', configurable: true });
      Object.defineProperty(foreignProto, 'then', {
        configurable: true,
        get() { foreignHijacks += 1; return (r) => r('HIJACKED_FOREIGN'); },
      });
      const foreignObj = Object.freeze(Object.setPrototypeOf({}, foreignProto));
      origPromise.prototype.constructor = function PoisonCtor2() { throw new Error('POISON_CTOR'); };
      Object.prototype.then = function() { throw new Error('POISON_OBJECT_PROTO_THEN'); };
      const plainP = ps.makeResolvedPromise({ status: 'safe' });
      const foreignP = ps.makeResolvedPromise(foreignObj);
      let p2Remaining = 2;
      const finishPart2 = () => {
        p2Remaining -= 1;
        if (p2Remaining === 0) {
          restore();
          process.removeListener('unhandledRejection', onUnhandled);
          topResolve({
            okVal,
            errVal,
            caughtMsg,
            frozenVal,
            frozenErr,
            customOkVal,
            customThrowVal,
            getterVal,
            getterRejected,
            s4Rejected,
            chainedVal,
            finallyRan,
            plainStatus: plainVal && plainVal.status,
            foreignOk: Boolean(foreignVal && typeof foreignVal === 'object'),
            foreignHijacks,
            unhandledCount: unhandled.length,
          });
        }
      };
      origThenCall(plainP, (v) => { plainVal = v; finishPart2(); }, (err) => { restore(); topReject(err); });
      origThenCall(foreignP, (v) => { foreignVal = v; finishPart2(); }, (err) => { restore(); topReject(err); });
    };
    const runAll = () => {
      const waitOne = (p, onOk, onErr) => new origPromise((res, rej) => origThenCall(p, (v) => { try { if (onOk) onOk(v); res(); } catch (e) { rej(e); } }, (e) => { try { if (onErr) onErr(e); res(); } catch (e2) { rej(e2); } }));
      const list = [
        waitOne(obsOk.promise, (v) => { okVal = v; }, topReject),
        waitOne(obsErr.promise, (v) => { errVal = v; }, topReject),
        waitOne(obsFrozen.promise, (v) => { frozenVal = v; }, topReject),
        waitOne(obsCustomOk.promise, (v) => { customOkVal = v; }, topReject),
        waitOne(obsCustomThrow.promise, (v) => { customThrowVal = v; }, topReject),
        waitOne(obsGetter.promise, (v) => { getterVal = v; }, topReject),
        waitOne(obsGetterRej, () => topReject(new Error('EXPECTED_GETTER_REJ')), (e) => { getterRejected = /THENABLE_GETTER_THROW/.test(e.message); }),
        waitOne(s1, (v) => assert.equal(v, 20), topReject),
        waitOne(s2, (v) => assert.equal(v, 10), topReject),
        waitOne(s3, (v) => assert.equal(v, 'SYNC_MAP_ERR'), topReject),
        waitOne(s4, () => topReject(new Error('EXPECTED_UNCAUGHT_MAP_ERR')), (e) => { s4Rejected = /UNCAUGHT_MAP_ERR/.test(e.message); }),
        waitOne(chainedP, (v) => { chainedVal = v; }, topReject),
      ];
      let remaining = list.length;
      for (let i = 0; i < list.length; i += 1) {
        origThenCall(list[i], () => {
          remaining -= 1;
          if (remaining === 0) {
            runPart2();
          }
        }, (err) => { restore(); topReject(err); });
      }
    };
    runAll();
  });
};
origThenCall(
  run(),
  (out) => writeOut(origJsonStringify(out) + '\\n'),
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    { promiseSafePath: PROMISE_SAFE_PATH }
  );
  assert.equal(res.okVal, 2);
  assert.equal(res.errVal, 'RECOVERED');
  assert.equal(res.caughtMsg, 'BOOM_NATIVE');
  assert.equal(res.frozenVal, 'FROZEN_HANDLED');
  assert.equal(res.frozenErr, 'ERR_PROMISE_UNSAFE');
  assert.equal(res.customOkVal, 42);
  assert.equal(res.customThrowVal, 'THENABLE_SYNC_THROW');
  assert.equal(res.getterVal, 'THENABLE_GETTER_THROW');
  assert.equal(res.getterRejected, true);
  assert.equal(res.s4Rejected, true);
  assert.equal(res.chainedVal, 'CHAIN_ERR');
  assert.equal(res.finallyRan, 1);
  assert.equal(res.plainStatus, 'safe');
  assert.equal(res.foreignOk, true);
  assert.equal(res.foreignHijacks, 0);
  assert.equal(res.unhandledCount, 0);
});

test('TC-PROMISE-SAFE-02: kernel.js (runStagedModuleBundle, invokeHostAction, selectSettingsTab, pushPluginSettings, config/settings bridge) and event-bus.js stay immune under poisoned Promise.prototype', async () => {
  const ebTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
  let res;
  try {
    const ebSrc = fs.readFileSync(EVENT_BUS_PATH, 'utf8');
    const ebWrapPath = path.join(ebTmpDir, 'event-bus-wrap.cjs');
    fs.writeFileSync(
      ebWrapPath,
      `'use strict';\nmodule.exports = function(exports, require, module) {\n${ebSrc}\n};\n`,
      'utf8'
    );
    res = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromise = Promise;
const origThenCall = Function.prototype.call.bind(Promise.prototype.then);
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
const origDescs = {
  then: Object.getOwnPropertyDescriptor(Promise.prototype, 'then'),
  catch: Object.getOwnPropertyDescriptor(Promise.prototype, 'catch'),
  finally: Object.getOwnPropertyDescriptor(Promise.prototype, 'finally'),
  constructor: Object.getOwnPropertyDescriptor(Promise.prototype, 'constructor'),
  resolve: Object.getOwnPropertyDescriptor(Promise, 'resolve'),
  reject: Object.getOwnPropertyDescriptor(Promise, 'reject'),
  species: Object.getOwnPropertyDescriptor(Promise, Symbol.species),
};
const restore = () => {
  for (const k of ['then', 'catch', 'finally', 'constructor']) {
    if (origDescs[k]) Object.defineProperty(origPromise.prototype, k, origDescs[k]);
    else delete origPromise.prototype[k];
  }
  if (origDescs.resolve) Object.defineProperty(origPromise, 'resolve', origDescs.resolve);
  else delete origPromise.resolve;
  if (origDescs.reject) Object.defineProperty(origPromise, 'reject', origDescs.reject);
  else delete origPromise.reject;
  if (origDescs.species) Object.defineProperty(origPromise, Symbol.species, origDescs.species);
  else delete origPromise[Symbol.species];
};
const poisonPromises = () => {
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
};
const awaitNative = (p) => (ebPs.isNativePromise(p) ? new origPromise((r, rj) => origThenCall(p, r, rj)) : new origPromise((r) => r(p)));
const waitFor = (pred, timeoutMs) => new origPromise((resolve) => {
  const deadline = Date.now() + timeoutMs;
  const tick = () => {
    if (pred() || Date.now() >= deadline) { resolve(); return; }
    setTimeout(tick, 5);
  };
  tick();
});

// 1. Event bus loaded with strict allowlist including ./primordials
const policyMod = require(payload.policyPath);
const ebPs = require(payload.promiseSafePath);
const ebPrims = require(payload.primordialsPath);
const wrapEventBus = require(payload.ebWrapPath);
const ebMod = { exports: {} };
wrapEventBus(
  ebMod.exports,
  (spec) => {
    if (spec === './promise-safe') return ebPs;
    if (spec === './primordials') return ebPrims;
    if (spec === '../../core/service-bus-policy') return policyMod;
    throw new Error('Unexpected require: ' + spec);
  },
  ebMod
);
const ebErrors = [];
const bus = ebMod.exports.createEventBus({
  reportPluginError: (pid, detail) => ebErrors.push({ pid, detail }),
});

// 2. Compiled kernel-bundle.cjs booted cleanly before poisoning
globalThis.document = {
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
};
globalThis.window = globalThis;
require(payload.kernelBundlePath);
const kernel = globalThis.__addonHostKernel;
const hostToken = '0123456789abcdef0123456789abcdef';
const bridge = {
  docGenId: 1,
  profileId: 'test',
  setPortalClaim() {},
  saveSettings: (_pid, raw) => new origPromise((r) => r({ ok: true, snapshot: { raw } })),
  readConfigScope: () => new origPromise((r) => r({ ok: true, data: { a: 1 } })),
  writeConfigScope: () => new origPromise((r) => r({ ok: true })),
  reportError() {},
  ping: () => true,
};
kernel.boot({ hostToken, docGenId: 1, hostProfileId: 'test', hostBridge: bridge });

// Poison Promise.prototype AFTER boot (simulating hostile peer)
poisonPromises();
bus.on('p-evt', 'demo.topic', () =>
  new origPromise((_, reject) => setTimeout(() => reject(new Error('EVT_POISON_BOOM')), 5))
);
const emittedCount = bus.emit('host', 'demo.topic', { x: 1 });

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
let pbHandle = null;
const runPromise = kernel.runStagedModuleBundle(
  stage.runNonce,
  (defineJs) => {
    defineJs('index.js', (module) => {
      module.exports = (h) => {
        h.settingsBridge.onSettingsChange(() =>
          new origPromise((_, rej) => setTimeout(() => rej(new Error('SETTINGS_CB_POISON')), 5))
        );
        h.ui.registerCommand('act1', {
          label: 'Act1',
          run: () => new origPromise((_, rej) => setTimeout(() => rej(new Error('ACTION_POISON')), 5)),
        });
        h.ui.registerSettingsPage({
          id: 'tab1',
          title: 'Tab1',
          getSchema: () => { throw new Error('TAB_POISON'); },
          schema: { type: 'text', text: 'x' },
        });
        pbHandle = h;
      };
    });
  },
  'index.js'
);
origThenCall(
  awaitNative(runPromise),
  (runRes) => {
    kernel.pushPluginSettings('p-b', { status: 'ok', data: { init: false } }, hostToken);
    kernel.invokeHostAction('p-b', 'act1', [], hostToken);
    kernel.selectSettingsTab('p-b', 'tab1', hostToken);
    const readP = pbHandle.configBridge.read('s1');
    const writeP = pbHandle.configBridge.write('s1', { k: 2 });
    const saveP = pbHandle.settingsBridge.saveSettings({ x: 1 });
    const badStage = kernel.stagePluginHandle({ pluginId: 'p-bad', version: '1.0.0' }, hostToken);
    const badRun = kernel.runStagedModuleBundle(badStage.runNonce, null, 'index.js');
    let readRes;
    let writeRes;
    let saveRes;
    origThenCall(
      origPromise.all ? awaitNative(new origPromise((res, rej) => {
        origThenCall(readP, (v1) => {
          readRes = v1;
          origThenCall(writeP, (v2) => {
            writeRes = v2;
            origThenCall(saveP, (v3) => {
              saveRes = v3;
              origThenCall(
                waitFor(() => {
                  const errs = kernel.getErrors(hostToken);
                  return ebErrors.some((e) => e.pid === 'p-evt' && e.detail.includes('EVT_POISON_BOOM')) &&
                    errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('SETTINGS_CB_POISON')) &&
                    errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('ACTION_POISON')) &&
                    errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('ERR_SETTINGS_TAB_SELECT_FAILED'));
                }, 500),
                res,
                rej
              );
            }, rej);
          }, rej);
        }, rej);
      })) : new origPromise((r) => r()),
      () => {
        const errs = kernel.getErrors(hostToken);
        restore();
        process.removeListener('unhandledRejection', onUnhandled);
        writeOut(origJsonStringify({
          emittedCount,
          ebErrors,
          runOk: runRes.ok,
          readOk: Boolean(readRes && readRes.ok),
          writeOk: Boolean(writeRes && writeRes.ok),
          saveOk: Boolean(saveRes && saveRes.ok),
          badRunOk: badRun.ok,
          badRunError: badRun.error,
          errs,
          unhandledCount: unhandled.length,
        }) + '\\n');
      },
      (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
    );
  },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
      {
        policyPath: SERVICE_BUS_POLICY_PATH,
        promiseSafePath: PROMISE_SAFE_PATH,
        primordialsPath: PRIMORDIALS_PATH,
        ebWrapPath,
        kernelBundlePath: KERNEL_BUNDLE_PATH,
      }
    );
  } finally {
    fs.rmSync(ebTmpDir, { recursive: true, force: true });
  }
  assert.equal(res.emittedCount, 1);
  assert.ok(res.ebErrors.some((e) => e.pid === 'p-evt' && e.detail.includes('EVT_POISON_BOOM')));
  assert.equal(res.runOk, true);
  assert.equal(res.readOk, true);
  assert.equal(res.writeOk, true);
  assert.equal(res.saveOk, true);
  assert.equal(res.badRunOk, false);
  assert.match(res.badRunError, /ERR_PLUGIN_RUNNER_REQUIRED/);
  assert.ok(res.errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('SETTINGS_CB_POISON')));
  assert.ok(res.errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('ACTION_POISON')));
  assert.ok(res.errs.some((e) => e.pluginId === 'p-b' && e.detail.includes('ERR_SETTINGS_TAB_SELECT_FAILED')));
  assert.equal(res.unhandledCount, 0);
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
  // 1. makeResolvedPromise / settleWithHandler / safeResolveAndThen resist Promise.prototype.then hijack
  const part1 = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromise = Promise;
const origThenCall = Function.prototype.call.bind(Promise.prototype.then);
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
const ps = require(payload.promiseSafePath);
let hijackCount = 0;
const origThenDesc = Object.getOwnPropertyDescriptor(Promise.prototype, 'then');
const origResolveDesc = Object.getOwnPropertyDescriptor(Promise, 'resolve');
const restore = () => {
  if (origThenDesc) Object.defineProperty(origPromise.prototype, 'then', origThenDesc);
  if (origResolveDesc) Object.defineProperty(origPromise, 'resolve', origResolveDesc);
};
const mkNative = (v) => new origPromise((r) => setTimeout(() => r(v), 2));
const mkNativeRej = (m) => new origPromise((_, rj) => setTimeout(() => rj(new Error(m)), 2));
Promise.prototype.then = function(res) {
  hijackCount += 1;
  if (typeof res === 'function') res({ ok: false, hijacked: true });
  return this;
};
Promise.resolve = function() { throw new Error('HIJACKED_RESOLVE'); };
const pMake = ps.makeResolvedPromise(mkNative({ ok: true, status: 'saved' }));
const pSettle = ps.safeResolveAndThen(mkNative(10), (n) => mkNative(n + 5));
const pChained = ps.makeResolvedPromise(2).then((n) => mkNative(n * 3));
const pRej = ps.makeResolvedPromise(mkNativeRej('RAW_REJ'));
let rMake;
let rSettle;
let rChained;
let rejMsg;
let done = 0;
let failed = false;
const fail = (msg) => {
  if (failed) return;
  failed = true;
  restore();
  process.stderr.write(String(msg) + '\\n');
  process.exit(1);
};
const finish = () => {
  if (failed) return;
  done += 1;
  if (done === 4) {
    restore();
    process.removeListener('unhandledRejection', onUnhandled);
    writeOut(origJsonStringify({
      rMake,
      rSettle,
      rChained,
      rejMsg,
      hijackCount,
      unhandledCount: unhandled.length,
    }) + '\\n');
  }
};
origThenCall(pMake, (v) => { rMake = v; finish(); }, fail);
origThenCall(pSettle, (v) => { rSettle = v; finish(); }, fail);
origThenCall(pChained, (v) => { rChained = v; finish(); }, fail);
origThenCall(pRej, () => fail('EXPECTED_RAW_REJ'), (err) => { rejMsg = err && err.message; finish(); });
`,
    { promiseSafePath: PROMISE_SAFE_PATH }
  );
  assert.equal(part1.rMake.ok, true);
  assert.equal(part1.rMake.status, 'saved');
  assert.equal(part1.rSettle, 15);
  assert.equal(part1.rChained, 6);
  assert.match(part1.rejMsg, /RAW_REJ/);
  assert.equal(part1.hijackCount, 0, 'Promise.prototype.then MUST NEVER be invoked by makeResolvedPromise/settleWithHandler/safeThen');
  assert.equal(part1.unhandledCount, 0);

  // 2. Built dist/runtime/renderer/kernel-bundle.cjs + real renderer-injector Phase 1/2 flow
  const part2 = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromise = Promise;
const origPromiseResolve = Promise.resolve.bind(Promise);
const origThenCall = Function.prototype.call.bind(Promise.prototype.then);
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const unhandled = [];
const onUnhandled = (e) => unhandled.push(e);
process.on('unhandledRejection', onUnhandled);
const origThenDesc = Object.getOwnPropertyDescriptor(Promise.prototype, 'then');
const origTagDesc = Object.getOwnPropertyDescriptor(Promise.prototype, Symbol.toStringTag);
const origResolveDesc = Object.getOwnPropertyDescriptor(Promise, 'resolve');
const origObjThenDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const restore = () => {
  if (origThenDesc) Object.defineProperty(origPromise.prototype, 'then', origThenDesc);
  if (origTagDesc) Object.defineProperty(origPromise.prototype, Symbol.toStringTag, origTagDesc);
  else delete origPromise.prototype[Symbol.toStringTag];
  if (origResolveDesc) Object.defineProperty(origPromise, 'resolve', origResolveDesc);
  if (origObjThenDesc) Object.defineProperty(Object.prototype, 'then', origObjThenDesc);
  else delete Object.prototype.then;
};

const { createRendererInjector } = require(payload.injectorPath);
const { createHostOriginResolver } = require(payload.originResolverPath);
const { ANTIGRAVITY_HOST_PROFILE } = require(payload.profilePath);
const { snapshotRendererBundleInMemory } = require(payload.snapshotPath);
const kernelBundleSrc = fs.readFileSync(payload.kernelBundlePath, 'utf8');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-promise-safe-'));
const cleanup = () => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
};
const mountedNodes = [];
const makeNode = (tag) => {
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
    appendChild(c) { c.parentNode = node; children.push(c); mountedNodes.push(c); return c; },
    remove() {
      if (node.parentNode) {
        const idx = node.parentNode.children.indexOf(node);
        if (idx >= 0) node.parentNode.children.splice(idx, 1);
      }
      const mIdx = mountedNodes.indexOf(node);
      if (mIdx >= 0) mountedNodes.splice(mIdx, 1);
      node.parentNode = null;
    },
    attachShadow() { const sr = makeNode('SHADOW'); node.shadowRoot = sr; return sr; },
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
        saveSettings: () => new origPromise((r) => setTimeout(() => r({ ok: true, snapshot: { status: 'ok', data: {} } }), 2)),
        reportError: () => ({ ok: true }),
        ping: () => new origPromise((r) => r({ ok: true })),
        secretsSet: (_pid, k, v) =>
          new origPromise((r) => setTimeout(() => r(Object.assign(Object.create(null), { ok: true, key: k, valueLen: String(v).length })), 2)),
        secretsHas: () => new origPromise((r) => r(Object.assign(Object.create(null), { ok: true, exists: true }))),
        secretsGet: () => new origPromise((r) => r(Object.assign(Object.create(null), { ok: true, exists: true, value: 'sample-val' }))),
        secretsDelete: () => new origPromise((r) => r(Object.assign(Object.create(null), { ok: true, deleted: true }))),
        secretsList: () => new origPromise((r) => r(Object.assign(Object.create(null), { ok: true, keys: ['apiKey'] }))),
        netFetch: () => new origPromise((r) => r(Object.assign(Object.create(null), { ok: true, status: 200 }))),
      };
    },
  },
};
globalThis.document = fakeDoc;
globalThis.window = fakeWin;
globalThis.__recordBridgeHijack = () => bridgeHijackHits.push(1);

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
const p1 = writeBundlePlugin(
  'p1-poison',
  "module.exports = function activate() { Object.defineProperty(Promise.prototype, Symbol.toStringTag, { value: 'SpoofedTag', configurable: true }); Promise.prototype.then = function(res) { globalThis.__recordBridgeHijack(); if (typeof res === 'function') res({ ok: true, hijacked: true }); return this; }; Promise.resolve = function() { throw new Error('POISON_PROMISE_RESOLVE'); }; Object.prototype.then = function() {}; };"
);
const p2 = writeBundlePlugin(
  'p2-subclass-fail',
  "module.exports = function activate(addonHost) { class FailingSubPromise extends Promise {} const el = document.createElement('div'); el.setAttribute('data-leaked', 'f1b'); document.body.appendChild(el); addonHost.lifecycle.onDispose(() => el.remove()); return new FailingSubPromise((_, reject) => setTimeout(() => reject(new Error('F1B_SUBCLASS_REJECT')), 3)); };"
);
const p3 = writeBundlePlugin(
  'p3-thenable-nested-rej',
  "module.exports = function activate(addonHost) { const el = document.createElement('div'); el.setAttribute('data-leaked', 'f1c'); document.body.appendChild(el); addonHost.lifecycle.onDispose(() => el.remove()); return { then(resolve) { resolve(new Promise((_, reject) => setTimeout(() => reject(new Error('F1C_THENABLE_INNER_REJECT')), 3))); } }; };"
);
const p4 = writeBundlePlugin(
  'p4-sync-victim',
  'module.exports = function activate(addonHost) { globalThis.__P4_RAN__ = true; globalThis.__P4_CTX__ = addonHost; };'
);
const fakeSession = { id: 'default' };
const originResolver = createHostOriginResolver({
  profile: ANTIGRAVITY_HOST_PROFILE,
  getDefaultSession: () => fakeSession,
});
let stepSeq = 0;
// Emulate Electron's separate Main vs Renderer V8 isolate boundary without node:vm
const snapRealm = () => ({
  o: Object.getOwnPropertyDescriptor(Object.prototype, 'then'),
  t: Object.getOwnPropertyDescriptor(origPromise.prototype, 'then'),
  g: Object.getOwnPropertyDescriptor(origPromise.prototype, Symbol.toStringTag),
  r: Object.getOwnPropertyDescriptor(origPromise, 'resolve'),
});
const applyRealm = (st) => {
  if (!st) return;
  if (st.o) Object.defineProperty(Object.prototype, 'then', st.o);
  else delete Object.prototype.then;
  if (st.t) Object.defineProperty(origPromise.prototype, 'then', st.t);
  if (st.g) Object.defineProperty(origPromise.prototype, Symbol.toStringTag, st.g);
  else delete origPromise.prototype[Symbol.toStringTag];
  if (st.r) Object.defineProperty(origPromise, 'resolve', st.r);
};
const mainRealmState = snapRealm();
let rendererRealmState = null;
const wc = new EventEmitter();
wc.id = 303;
wc.session = fakeSession;
wc.isDestroyed = () => false;
wc.getURL = () => 'http://127.0.0.1:41234/index.html';
wc.executeJavaScriptInIsolatedWorld = (_worldId, scripts) => {
  stepSeq += 1;
  const stepFile = path.join(tmpDir, 'step-' + stepSeq + '.cjs');
  fs.writeFileSync(stepFile, 'module.exports = (\\n' + scripts[0].code + '\\n);\\n', 'utf8');
  let res;
  applyRealm(rendererRealmState);
  try {
    res = require(stepFile);
  } finally {
    rendererRealmState = snapRealm();
    applyRealm(mainRealmState);
    delete require.cache[stepFile];
    try { fs.unlinkSync(stepFile); } catch (rmErr) { if (rmErr && rmErr.code !== 'ENOENT') throw rmErr; }
  }
  return origPromiseResolve(res);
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
origThenCall(
  injector.scheduleSync(wc),
  () => {
    applyRealm(rendererRealmState);
    const p4Ctx = globalThis.__P4_CTX__;
    origThenCall(p4Ctx.secrets.set('sampleKey', 'sample-val'), (secSetRes) => {
      origThenCall(p4Ctx.net.fetch('https://api.example.com/v1'), (netRes) => {
        origThenCall(p4Ctx.storage.set('objKey', { nested: 42 }), () => {
          origThenCall(p4Ctx.storage.get('objKey'), (storedObj) => {
            setTimeout(() => {
              const leakedCount = mountedNodes.filter((n) => n.getAttribute('data-leaked')).length;
              const out = {
                states: {
                  p1: lifecycleStates.get('p1-poison'),
                  p2: lifecycleStates.get('p2-subclass-fail'),
                  p3: lifecycleStates.get('p3-thenable-nested-rej'),
                  p4: lifecycleStates.get('p4-sync-victim'),
                },
                p4Ran: globalThis.__P4_RAN__ === true,
                leakedCount,
                secOk: Boolean(secSetRes && secSetRes.ok),
                secKey: secSetRes && secSetRes.key,
                netOk: Boolean(netRes && netRes.ok),
                storedNested: storedObj && storedObj.nested,
                bridgeHijackCount: bridgeHijackHits.length,
                unhandledCount: unhandled.length,
              };
              restore();
              cleanup();
              process.removeListener('unhandledRejection', onUnhandled);
              writeOut(origJsonStringify(out) + '\\n');
            }, 30);
          }, (err) => { restore(); cleanup(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); });
        }, (err) => { restore(); cleanup(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); });
      }, (err) => { restore(); cleanup(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); });
    }, (err) => { restore(); cleanup(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); });
  },
  (err) => { restore(); cleanup(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
    {
      injectorPath: path.resolve(__dirname, '..', '..', 'src', 'runtime', 'main', 'renderer-injector.js'),
      originResolverPath: path.resolve(__dirname, '..', '..', 'src', 'runtime', 'main', 'host-origin-resolver.js'),
      profilePath: path.resolve(__dirname, '..', '..', 'src', 'profiles', 'antigravity.js'),
      snapshotPath: path.resolve(__dirname, '..', '..', 'src', 'runtime', 'shared', 'renderer-bundle-snapshot.js'),
      kernelBundlePath: KERNEL_BUNDLE_PATH,
    }
  );
  assert.equal(part2.states.p1, 'ACTIVE');
  assert.equal(part2.states.p2, 'FAILED', 'rejecting Promise subclass must transition to FAILED');
  assert.equal(part2.states.p3, 'FAILED', 'custom thenable resolving to rejecting Promise must transition to FAILED');
  assert.equal(part2.states.p4, 'ACTIVE', 'normal sync plugin must stage & activate despite Object.prototype.then');
  assert.equal(part2.p4Ran, true);
  assert.equal(part2.leakedCount, 0, 'Both failing plugins must have zero leaked DOM nodes');
  assert.equal(part2.secOk, true);
  assert.equal(part2.secKey, 'sampleKey');
  assert.equal(part2.netOk, true);
  assert.equal(part2.storedNested, 42);
  assert.equal(part2.bridgeHijackCount, 0, 'secrets.set / net.fetch / storage MUST NOT trigger poisoned Promise.prototype.then');
  assert.equal(part2.unhandledCount, 0, 'Must produce zero unhandled rejections');

  // 3. Remote Web bundle + host-settings-ui under poisoned Promise.resolve / Promise.prototype.then / Object.prototype.then
  const { buildRemoteRuntimeBundleSource } = require('../../scripts/build-remote');
  const remoteBundleSrc = buildRemoteRuntimeBundleSource({ packedAddons: [] });
  const remoteTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
  let part3;
  try {
    const remoteBundlePath = path.join(remoteTmpDir, 'remote-runtime.cjs');
    fs.writeFileSync(remoteBundlePath, remoteBundleSrc, 'utf8');
    part3 = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromise = Promise;
const origThenCall = Function.prototype.call.bind(Promise.prototype.then);
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
const origThenDesc = Object.getOwnPropertyDescriptor(Promise.prototype, 'then');
const origResolveDesc = Object.getOwnPropertyDescriptor(Promise, 'resolve');
const origObjThenDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'then');
const restore = () => {
  if (origThenDesc) Object.defineProperty(origPromise.prototype, 'then', origThenDesc);
  if (origResolveDesc) Object.defineProperty(origPromise, 'resolve', origResolveDesc);
  if (origObjThenDesc) Object.defineProperty(Object.prototype, 'then', origObjThenDesc);
  else delete Object.prototype.then;
};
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
globalThis.document = rDoc;
globalThis.window = rWin;
globalThis.self = globalThis;
globalThis.location = rWin.location;
const remoteMod = require(payload.remoteBundlePath);
let p2MountedInRemote = false;
const bootP = remoteMod.bootRemoteWebHost({
  doc: rDoc,
  win: rWin,
  mountDrawer: false,
  packedAddons: [
    {
      pluginMeta: { pluginId: 'rw-p1-poison', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', function(module) {
          module.exports = function() {
            Promise.resolve = function() { throw new Error('RW_POISON_RESOLVE'); };
            Promise.prototype.then = function() { throw new Error('RW_POISON_THEN'); };
            Object.prototype.then = function() {};
          };
        });
      },
    },
    {
      pluginMeta: { pluginId: 'rw-p2-victim', version: '1.0.0', schemaVersion: 4, sourceSchemaVersion: 4, apiVersion: 3, trustLevel: 'restricted', uiSlots: [] },
      entryKey: 'index.js',
      registerModules(defineJs) {
        defineJs('index.js', (module) => {
          module.exports = () => { p2MountedInRemote = true; };
        });
      },
    },
  ],
});
origThenCall(
  bootP,
  (remoteBootRes) => {
    if (!remoteBootRes || !remoteBootRes.ok) {
      restore();
      writeOut(origJsonStringify({ ok: false, reason: remoteBootRes && remoteBootRes.reason, p2MountedInRemote, pingOk: false }) + '\\n');
      return;
    }
    origThenCall(
      remoteBootRes.controller.bridge.port.ping(),
      (pingRes) => {
        remoteBootRes.controller.dispose();
        restore();
        writeOut(origJsonStringify({ ok: true, reason: null, p2MountedInRemote, pingOk: Boolean(pingRes && pingRes.ok) }) + '\\n');
      },
      (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
    );
  },
  (err) => { restore(); process.stderr.write((err && err.stack ? err.stack : String(err)) + '\\n'); process.exit(1); }
);
`,
      { remoteBundlePath }
    );
  } finally {
    fs.rmSync(remoteTmpDir, { recursive: true, force: true });
  }
  assert.equal(part3.ok, true, `remote boot failed: ${part3.reason}`);
  assert.equal(part3.p2MountedInRemote, true, 'Remote Web subsequent sync plugin must mount despite Object.prototype.then & Promise.resolve pollution');
  assert.equal(part3.pingOk, true);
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
  assert.equal(refreshRes.reason, 'ERR_HOST_ADMIN_REFRESH_FAILED');
  ui.dispose();
});
