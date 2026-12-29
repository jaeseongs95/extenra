'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert } = require('./promise-safe-immunity.helpers');
veridgerKind('UI');

test('TC-PROMISE-SAFE-COV: promise-safe edge paths (recursion depth cap, frozen null-proto & subclass species, custom proto thenable, throwing getter, and storage/host-settings-ui/remote-bridge sync throws)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0009', async () => {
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
}));
