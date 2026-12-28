'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  http,
  createTestHost,
  domainEnums,
  sharedConstants,
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  createNetFetchBroker,
  createToastAndDialogManager,
  verifyRemoteBundleAst,
  normalizeHostLibUrl,
  REMOTE_WRAPPER_PARAMS,
  packRuntimeRelease,
  ROOT,
  makeTempDir,
  rmSafe,
  assertBlocked,
  assertAllowed,
} = require('./v501-sink-analyzer-and-boundaries.helpers');
veridgerKind('UNIT');

test('AST analyzer blocks deferred Promise, prototype chain, container, array, and coercion sink bypasses', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0326', () => {
  const attacks = [
    ['Promise.withResolvers destructured then', `
      const { promise, resolve } = Promise.withResolvers();
      resolve('inner' + 'HTML');
      promise.then((k) => { el[k] = 'x'; });
    `],
    ['Promise.withResolvers then registered before resolve', `
      const d = Promise.withResolvers();
      d.promise.then((k) => { el[k] = 'x'; });
      d.resolve('inner' + 'HTML');
    `],
    ['Promise.withResolvers await', `
      async function f(el) {
        const d = Promise.withResolvers();
        d.resolve('inner' + 'HTML');
        const k = await d.promise;
        el[k] = 'x';
      }
    `],
    ['Promise.withResolvers reject -> catch', `
      const { promise, reject } = Promise.withResolvers();
      reject('inner' + 'HTML');
      promise.catch((k) => { el[k] = 'x'; });
    `],
    ['Promise.reject -> catch', `
      Promise.reject('inner' + 'HTML').catch((k) => { el[k] = 'x'; });
    `],
    ['Promise.reject -> then(_, fn)', `
      Promise.reject('inner' + 'HTML').then(null, (k) => { el[k] = 'x'; });
    `],
    ['Promise.resolve -> finally -> then', `
      Promise.resolve('inner' + 'HTML').finally(() => {}).then((k) => { el[k] = 'x'; });
    `],
    ['Promise.allSettled reason', `
      async function f(el) {
        const res = await Promise.allSettled([Promise.reject('inner' + 'HTML')]);
        el[res[0].reason] = 'x';
      }
    `],
    ['async throw -> catch', `
      async function boom() { throw 'inner' + 'HTML'; }
      boom().catch((k) => { el[k] = 'x'; });
    `],
    ['new Promise aliased resolver', `
      new Promise((res) => { const f = res; f('inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['new Promise default parameter resolver', `
      new Promise((res = () => {}) => { res('inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['new Promise rest args resolver', `
      new Promise((...args) => { args[0]('inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['new Promise rest destructured resolver', `
      new Promise((...[res]) => { res('inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['new Promise reject parameter -> catch', `
      new Promise((_res, rej) => { rej('inner' + 'HTML'); }).catch((k) => { el[k] = 'x'; });
    `],
    ['new Promise 1-hop helper forwarding', `
      function settle(fn, val) { fn(val); }
      new Promise((res) => { settle(res, 'inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['Object.create post-mutation lookup', `
      const proto = {};
      const o = Object.create(proto);
      proto.k = 'inner' + 'HTML';
      el[o.k] = 'x';
    `],
    ['Object literal __proto__ post-mutation', `
      const proto = {};
      const o = { __proto__: proto };
      proto.k = 'inner' + 'HTML';
      el[o.k] = 'x';
    `],
    ['Dynamic __proto__ assignment', `
      const proto = { k: 'inner' + 'HTML' };
      const o = {};
      o.__proto__ = proto;
      el[o.k] = 'x';
    `],
    ['Object.setPrototypeOf multi-hop chain', `
      const a = { k: 'inner' + 'HTML' };
      const b = {};
      const c = {};
      Object.setPrototypeOf(b, a);
      Reflect.setPrototypeOf(c, b);
      el[c.k] = 'x';
    `],
    ['Reflect.set in-place mutation', `
      const box = {};
      Reflect.set(box, 'k', 'inner' + 'HTML');
      el[box.k] = 'x';
    `],
    ['WeakMap.prototype.set.call', `
      const wm = new WeakMap();
      const key = {};
      WeakMap.prototype.set.call(wm, key, 'inner' + 'HTML');
      el[wm.get(key)] = 'x';
    `],
    ['WeakMap.prototype.set.apply', `
      const wm = new WeakMap();
      const key = {};
      WeakMap.prototype.set.apply(wm, [key, 'inner' + 'HTML']);
      el[wm.get(key)] = 'x';
    `],
    ['Reflect.apply WeakMap.prototype.set', `
      const wm = new WeakMap();
      const key = {};
      Reflect.apply(WeakMap.prototype.set, wm, [key, 'inner' + 'HTML']);
      el[wm.get(key)] = 'x';
    `],
    ['Aliased Map.prototype.set via Reflect.get', `
      const M = Reflect.get(globalThis, 'Map');
      const m = new M();
      const put = M.prototype.set;
      put.call(m, 'k', 'inner' + 'HTML');
      el[m.get('k')] = 'x';
    `],
    ['Legacy __defineGetter__ property mutation', `
      const box = {};
      box.__defineGetter__('k', () => 'inner' + 'HTML');
      el[box.k] = 'x';
    `],
    ['Object.defineProperties variable descriptor map', `
      const desc = { k: { value: 'inner' + 'HTML' } };
      const box = {};
      Object.defineProperties(box, desc);
      el[box.k] = 'x';
    `],
    ['Array.from length + mapFn', `
      const parts = Array.from({ length: 2 }, (_v, i) => (i === 0 ? 'inner' : 'HTML'));
      el[parts.join('')] = 'x';
    `],
    ['Array.from array-like numeric keys', `
      const parts = Array.from({ length: 2, 0: 'inner', 1: 'HTML' });
      el[parts.join('')] = 'x';
    `],
    ['Array.flatMap string assembly', `
      const parts = ['inner', 'HTML'].flatMap((s) => [s]);
      el[parts.join('')] = 'x';
    `],
    ['Array.filter length > threshold', `
      const parts = ['x', 'inner', 'HTML'].filter((s) => s.length > 3);
      el[parts.join('')] = 'x';
    `],
    ['Array.filter numeric comparisons (<=, <, >=, !==, ===, Boolean)', `
      const a = ['inner', 'HTML', 'toolongstring'].filter((s) => s.length <= 5);
      el[a.join('')] = 'x';
    `],
    ['Array.filter truthy identifier predicate', `
      const a = ['', 'inner', 'HTML'].filter((s) => s);
      el[a.join('')] = 'x';
    `],
    ['Array.filter equality predicate', `
      const a = ['innerHTML', 'safe'].filter((s) => s !== 'safe');
      el[a[0]] = 'x';
    `],
    ['Array.find / findLast', `
      const k = ['safe', 'innerHTML'].find((s) => s.length > 5);
      el[k] = 'x';
    `],
    ['Array.findLast', `
      const k = ['innerHTML', 'a'].findLast((s) => s.length >= 9);
      el[k] = 'x';
    `],
    ['Symbol.toPrimitive coercion in computed property', `
      const key = { [Symbol.toPrimitive]() { return 'inner' + 'HTML'; } };
      el[key] = 'x';
    `],
    ['toString coercion in computed property', `
      const key = { toString() { return 'inner' + 'HTML'; } };
      el[key] = 'x';
    `],
    ['valueOf coercion in computed property', `
      const key = { valueOf() { return 'inner' + 'HTML'; } };
      el[key] = 'x';
    `],
    ['Destructured globalThis Promise + Set', `
      const { Promise: P, Set: S } = globalThis;
      const bag = new S(['inner' + 'HTML']);
      P.resolve([...bag][0]).then((k) => { el[k] = 'x'; });
    `],
  ];

  for (const [label, code] of attacks) {
    assertBlocked(label, code);
  }
}));

test('AST analyzer blocks dynamic URI sink bypasses via Reflect, accessors, location, and prefix monoids', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0327', () => {
  const uriAttacks = [
    ['Reflect.defineProperty direct URI value', `
      Reflect.defineProperty(a, 'href', { value: 'javascript:' + dyn });
    `],
    ['Reflect.defineProperty getter URI value', `
      Reflect.defineProperty(a, 'href', { get() { return 'javascript:' + dyn; } });
    `],
    ['Object.defineProperty bound getter URI value', `
      function makeUri(p) { return p + dyn; }
      const fn = makeUri.bind(null, 'javascript:');
      Object.defineProperty(a, 'href', { get: fn });
    `],
    ['Legacy __defineGetter__ URI sink on element', `
      a.__defineGetter__('href', () => 'javascript:' + dyn);
    `],
    ['Legacy __defineSetter__ forbidden DOM sink on element', `
      a.__defineSetter__('innerHTML', (v) => v);
    `],
    ['location direct assignment with dynamic tail', `
      location = 'javascript:' + dyn;
    `],
    ['window.location assignment with dynamic tail', `
      win.location = 'javascript:' + dyn;
    `],
    ['setAttribute location URI sink', `
      el.setAttribute('location', 'javascript:' + dyn);
    `],
    ['Right-associative string addition prefix', `
      a.href = 'java' + ('script:' + dyn);
    `],
    ['Nested template literal URI prefix', `
      a.href = \`java\${\`script:\${dyn}\`}\`;
    `],
    ['Split array join with dynamic suffix', `
      a.href = ['java', 'script:', dyn].join('');
    `],
    ['String.prototype.concat with dynamic tail', `
      a.href = 'java'.concat('script:', dyn);
    `],
    ['String.prototype.concat.call with dynamic tail', `
      a.href = String.prototype.concat.call('java', 'script:', dyn);
    `],
    ['String.prototype.concat.apply with dynamic tail', `
      a.href = String.prototype.concat.apply('java', ['script:', dyn]);
    `],
    ['Trim and toLowerCase URI prefix', `
      a.href = ('  JAVA' + 'SCRIPT:' + dyn).trim().toLowerCase();
    `],
    ['Compound += URI assembly on identifier', `
      let u = 'java';
      u += 'script:';
      u += dyn;
      a.href = u;
    `],
    ['Compound += URI assembly on object member', `
      const box = { u: 'java' };
      box.u += 'script:' + dyn;
      a.href = box.u;
    `],
    ['Coerced object URI assignment', `
      a.href = { [Symbol.toPrimitive]() { return 'javascript:' + dyn; } };
    `],
  ];

  for (const [label, code] of uriAttacks) {
    assertBlocked(label, code);
  }
}));

test('domain-enums and shared constants expose frozen null-prototype enum bags', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0328', () => {
  assert.equal(Object.getPrototypeOf(sharedConstants.IPC_CHANNELS), null);
  assert.equal(Object.isFrozen(sharedConstants.IPC_CHANNELS), true);
  assert.equal(sharedConstants.LIFECYCLE_STATES, domainEnums.LIFECYCLE_STATES);
  assert.equal(Object.getPrototypeOf(domainEnums.LIFECYCLE_STATES), null);
  assert.equal(Object.isFrozen(domainEnums.LIFECYCLE_STATES), true);
  assert.equal(Object.getPrototypeOf(domainEnums.PORTAL_ARBITER_MODES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.SHADOW_MODES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.REMOTE_STORAGE_BACKENDS), null);
  assert.equal(Object.getPrototypeOf(domainEnums.TRUST_VERIFICATION_MODES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.LOCK_RECLAIM_STATES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.BUILD_MODES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.DESKTOP_ADDON_STATUSES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.REMOTE_ADDON_STATUSES), null);
  assert.equal(Object.getPrototypeOf(domainEnums.RECONCILE_STATUSES), null);
}));

test('createTestHost enforces settings JSON validation, read-only scopes, undeclared secrets, updates, and port formats', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0329', async () => {
  const host = createTestHost({
    surface: 'desktop',
    hostVersion: '5.0.1',
    initialPortAllocations: {
      'com.example.sdk': {
        api: { port: 43210, preferredPort: 43210 },
        metrics: 43211,
      },
    },
    configScopes: {
      'ro-scope': {
        rawJson: '{"mode":"ro"}',
        supportsRefresh: true,
        supportsBackups: false,
        actions: ['ping'],
      },
    },
    updateState: {
      'com.example.sdk': {
        ok: true,
        updateAvailable: false,
        currentVersion: '1.0.0',
        latestVersion: '1.0.0',
      },
    },
  });

  try {
    let ctxRef = null;
    await host.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.sdk',
        displayName: 'SDK Boundary Plugin',
        version: '1.0.0',
        trustLevel: 'trusted',
        settingsBridge: { fileName: 'settings.json', maxBytes: 4096 },
        permissions: {
          net: { localLoopback: ['api', 'metrics'] },
          configBridge: {
            scopes: [{ scopeId: 'ro-scope', access: 'ro', maxBytes: 4096 }],
          },
        },
      },
      (ctx) => {
        ctxRef = ctx;
      }
    );

    // Settings bridge rejects non-object payloads cleanly via AddonContextV3
    await assert.rejects(() => ctxRef.settingsBridge.save([1, 2, 3]), /ERR_SETTINGS_MUST_BE_OBJECT/);

    // Read-only config scope write and restore rejections via AddonContextV3
    await assert.rejects(() => ctxRef.configBridge.write('ro-scope', '{"a":1}'), /ERR_CONFIG_SCOPE_READ_ONLY/);
    await assert.rejects(
      () => ctxRef.configBridge.restoreBackup('ro-scope', { backupFileName: 'bak1' }),
      /ERR_CONFIG_SCOPE_READ_ONLY/
    );

    // Undeclared secrets capability is not exposed on ctx
    assert.equal(ctxRef.secrets, undefined);

    // Ports sorted deterministically from numeric and object specs
    const portsRes = await ctxRef.net.listPorts();
    assert.equal(portsRes.ok, true);
    assert.deepEqual(
      portsRes.ports.map((p) => p.target),
      ['api', 'metrics']
    );

    // Desktop update status + apply when already up to date
    const updStatus = await ctxRef.updates.getStatus();
    assert.equal(updStatus.ok, true);
    assert.equal(updStatus.updateAvailable, false);
    const updApply = await ctxRef.updates.requestUpdate();
    assert.equal(updApply.ok, false);
    assert.equal(updApply.reason, 'ERR_ALREADY_UP_TO_DATE');
  } finally {
    host.disposePlugin('com.example.sdk');
  }

  // Remote-web persistence mode boundaries (session-memory vs remote-bridge)
  const remoteMem = createTestHost({ surface: 'remote-web', remoteBridgeConnected: false });
  const remoteLive = createTestHost({ surface: 'remote-web', remoteBridgeConnected: true });
  try {
    let ctxMem = null;
    let ctxLive = null;
    await remoteMem.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.rmem',
        displayName: 'Remote Mem',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { secrets: { maxKeys: 4, maxBytes: 1024 } },
      },
      (ctx) => {
        ctxMem = ctx;
      }
    );
    await remoteLive.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.rlive',
        displayName: 'Remote Live',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { secrets: { maxKeys: 4, maxBytes: 1024 } },
      },
      (ctx) => {
        ctxLive = ctx;
      }
    );
    assert.equal(ctxMem.secrets.getPersistenceMode(), 'session-memory');
    assert.equal(ctxLive.secrets.getPersistenceMode(), 'remote-bridge');
    assert.deepEqual(await ctxMem.secrets.keys(), []);
    assert.deepEqual(await ctxLive.secrets.keys(), []);
  } finally {
    remoteMem.disposePlugin('com.example.rmem');
    remoteLive.disposePlugin('com.example.rlive');
  }
}));

test('fs-lock-atomic handles non-directory lock conflicts, corrupt owner metadata, and atomic writes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0330', () => {
  const tmpDir = makeTempDir('extenra-lock-boundary-');
  try {
    const fileAsLock = path.join(tmpDir, 'not-a-dir.lock');
    fs.writeFileSync(fileAsLock, 'occupied', 'utf8');
    const busyRes = acquireExclusiveLockDetailed(fileAsLock, 5000);
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.code, 'LOCK_BUSY');

    // Corrupt owner.json inside an active lock directory does not crash acquisition
    const corruptLock = path.join(tmpDir, 'corrupt.lock');
    fs.mkdirSync(corruptLock, { recursive: true });
    fs.writeFileSync(path.join(corruptLock, 'owner.json'), '{broken-json', 'utf8');
    const corruptBusy = acquireExclusiveLockDetailed(corruptLock, 60000);
    assert.equal(corruptBusy.ok, false);
    assert.equal(corruptBusy.code, 'LOCK_BUSY');

    // Normal acquire -> release cycle
    const cleanLock = path.join(tmpDir, 'clean.lock');
    const acq = acquireExclusiveLockDetailed(cleanLock, 5000);
    assert.equal(acq.ok, true);
    assert.equal(typeof acq.token, 'string');
    releaseExclusiveLock(cleanLock, acq.token);
    assert.equal(fs.existsSync(cleanLock), false);

    // Atomic file write creates and updates file cleanly
    const targetFile = path.join(tmpDir, 'atomic.json');
    writeAtomicSync(targetFile, '{"v":1}\n');
    writeAtomicSync(targetFile, '{"v":2}\n');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), '{"v":2}\n');
  } finally {
    rmSafe(tmpDir);
  }
}));

test('net-fetch-broker distinguishes pre-aborted signals, expired deadlines, and concurrent requestId aborts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0331', async () => {
  const server = http.createServer((req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('delayed-ok');
      }
    }, 800);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  try {
    const broker = createNetFetchBroker();
    const binding = {
      pluginId: 'com.example.net',
      httpsHosts: [],
      localLoopback: [port],
      allowLoopback: true,
    };

    // Pre-aborted external AbortSignal returns ERR_NET_ABORTED immediately
    const preAborted = new AbortController();
    preAborted.abort();
    const abortRes = await broker.fetchForPlugin(
      binding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', timeoutMs: 2000, signal: preAborted.signal }
    );
    assert.equal(abortRes.ok, false);
    assert.equal(abortRes.reason, 'ERR_NET_ABORTED');
    assert.equal(abortRes.aborted, true);

    // Tight timeout (minimum 500ms < 800ms server delay) produces ERR_NET_TIMEOUT
    const timeoutRes = await broker.fetchForPlugin(
      binding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', timeoutMs: 500 }
    );
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.reason, 'ERR_NET_TIMEOUT');

    // Duplicate concurrent requestId cancellation aborts all in-flight requests
    const p1 = broker.fetchForPlugin(
      binding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', timeoutMs: 2000, requestId: 'dup-req-1' }
    );
    const p2 = broker.fetchForPlugin(
      binding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', timeoutMs: 2000, requestId: 'dup-req-1' }
    );
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(broker.abortRequest('dup-req-1'), true);
    assert.equal(broker.abortRequest('dup-req-1'), false);
    const [r1, r2] = await Promise.all([p1, p2]);
    assert.equal(r1.ok, false);
    assert.equal(r1.reason, 'ERR_NET_ABORTED');
    assert.equal(r2.ok, false);
    assert.equal(r2.reason, 'ERR_NET_ABORTED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}));

test('createToastAndDialogManager uses injected win.setTimeout/clearTimeout when provided', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0332', () => {
  const scheduled = [];
  const cleared = [];
  let timerSeq = 100;
  const customWin = {
    setTimeout(fn, ms) {
      const id = ++timerSeq;
      scheduled.push({ id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      cleared.push(id);
    },
  };
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      style: {},
      children: [],
      parentNode: null,
      isConnected: true,
      attrs: new Map(),
      listeners: new Map(),
      setAttribute(k, v) { this.attrs.set(k, String(v)); },
      getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; },
      appendChild(child) { child.parentNode = this; this.children.push(child); return child; },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
      addEventListener(type, fn) { this.listeners.set(type, fn); },
    };
    return el;
  };
  const body = makeEl('body');
  const doc = {
    body,
    documentElement: body,
    activeElement: null,
    createElement: (tag) => makeEl(tag),
  };

  const mgr = createToastAndDialogManager(doc, customWin);
  const handle = mgr.showToast({ pluginId: 'com.example.toast', displayName: 'Toast' }, {
    message: 'Window timer test',
    durationMs: 1234,
  });
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 1234);
  handle.dismiss();
  assert.deepEqual(cleared, [scheduled[0].id]);
  mgr.dispose();
}));

test('AST analyzer blocks class super/this flows, generators, bound coercion, overflow slots, execCommand, and truncated URI sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0333', () => {
  const manyStmts = Array.from({ length: 135 }, (_v, i) => `const x${i} = ${i};`).join('\n');
  const overflowArrExpr = `[${Array.from({ length: 40 }, (_v, i) => `'s${i}'`).join(', ')}].join('')`;
  const deepCases = [
    ['Class constructor super inside logical/ternary/unary/sequence/return/switch/try/label', `
      class Base {
        constructor() {
          this.k = 'inner' + 'HTML';
        }
      }
      class Sub1 extends Base {
        constructor(flag) {
          flag ? super() : super();
          switch (flag) {
            case 1: this.a = 'x'; break;
            default: this.b = 'y';
          }
          try { this.c = 'z'; } catch (_e) { this.d = 'w'; } finally { this.e = 'q'; }
          lbl: this.f = 'r';
        }
      }
      const s1 = new Sub1(1);
      el[s1.k] = 'x';
    `],
    ['Class constructor super in logical &&, sequence, and unary + arrow method + Object.defineProperty getter', `
      class Base {
        constructor() {
          Object.defineProperty(this, 'k', { get() { return 'inner' + 'HTML'; } });
        }
      }
      class Sub2 extends Base {
        constructor() {
          true && super();
          const { self = this } = {};
          let a = self;
          a.m = 'ok';
          a = {};
        }
        setProp = () => (this.p = 'outer' + 'HTML');
      }
      const s2 = new Sub2();
      el[s2.k] = 'x';
    `],
    ['Class constructor return super() and static class field', `
      class StaticSink {
        static k = 'inner' + 'HTML';
      }
      class Base { constructor() { this.t = 'inner' + 'HTML'; } }
      class Sub3 extends Base {
        constructor() {
          return (0, super());
        }
      }
      el[StaticSink.k] = 'x';
    `],
    ['Generator nested yields inside loop and statement-budget overflow in helper', `
      function* gen() {
        for (let i = 0; i < 1; i += 1) {
          yield 'inner' + 'HTML';
        }
      }
      for (const k of gen()) { el[k] = 'x'; }
    `],
    ['User helper exceeding statement budget fails closed on FOLD_OVERFLOW', `
      function hugeHelper() {
        ${manyStmts}
        return 'inner' + 'HTML';
      }
      el[hugeHelper()] = 'x';
    `],
    ['Class constructor exceeding statement budget fails closed', `
      class HugeCtor {
        constructor() {
          ${manyStmts}
          this.k = 'inner' + 'HTML';
        }
      }
      const h = new HugeCtor();
      el[h.k] = 'x';
    `],
    ['Filter block body, <, >=, ===, and multi-statement fallback', `
      const a = ['inner', 'HTML', 'waytoolongname'].filter((s) => { return s.length < 10; });
      const b = ['x', 'inner', 'HTML'].filter((s) => s.length >= 4);
      const c = ['safe', 'innerHTML'].filter((s) => { const n = 9; return s.length === n; });
      el[a.join('')] = 'x';
    `],
    ['Bound call & bound user function coercion + literal toString key', `
      function pref(a, b) { return a + b; }
      const o1 = { toString: String.prototype.concat.bind('inner', 'HTML') };
      const o2 = { valueOf: pref.bind(null, 'inner', 'HTML') };
      const o3 = { 'toString'() { return 'inner' + 'HTML'; } };
      el[o1] = 'x';
      el[o2] = 'x';
      el[o3] = 'x';
    `],
    ['Descriptor bound call URI getter', `
      Object.defineProperty(a, 'href', { get: String.prototype.concat.bind('java', 'script:1') });
    `],
    ['Prototype chain live mutation visible via Object.values', `
      const proto = {};
      const child = Object.create(proto);
      proto.k = 'inner' + 'HTML';
      const vals = Object.values(child);
      el[vals[0]] = 'x';
    `],
    ['Container overflow index mutation (arr[40].k)', `
      const arr = [];
      arr[40] = {};
      arr[40].k = 'inner' + 'HTML';
      el[arr[40].k] = 'x';
    `],
    ['document.execCommand dynamic and static sink', `
      document.execCommand(unknownCmd);
    `],
    ['Promise executor assignment aliasing', `
      new Promise((res) => { let f; f = res; f('inner' + 'HTML'); }).then((k) => { el[k] = 'x'; });
    `],
    ['Timer with bound string-producing function call', `
      const mk = String.prototype.concat.bind('alert', '(1)');
      setTimeout(mk(), 0);
    `],
    ['Timer with Reflect.apply string-producing callee', `
      setTimeout(Reflect.apply(String.fromCharCode, null, [97]), 0);
    `],
    ['Truncated overflow passed to setAttribute href, defineProperty, __defineGetter__, window.open, and a.href', `
      function big() { ${manyStmts} return 'x'; }
      const ov = big();
      el.setAttribute('href', ov);
      Object.defineProperty(el, ov, { value: 1 });
      el.__defineGetter__(ov, () => 1);
      window.open(ov);
      a.href = ov;
    `],
  ];

  for (const [label, code] of deepCases) {
    assertBlocked(label, code);
  }
}));

test('build-remote AST check catches quoted run keys & binary string timers, and pack-runtime-release rejects unsafe paths/hardlinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0334', () => {
  // Legacy quoted literal 'run' inside PACKED_ADDONS is forbidden in v6.0.0, and quoted 'registerModules' triggers analyzeEstreeProgram even in host-bundle mode
  const quotedRunOnly = `const PACKED_ADDONS = Object.freeze([{ 'run': (h) => { location.href = 'javascript:1'; } }]);`;
  const quotedRunRes = verifyRemoteBundleAst(quotedRunOnly, { isHostBundle: true });
  assert.equal(quotedRunRes.ok, false);
  assert.ok(quotedRunRes.violations.includes('FORBIDDEN_DESCRIPTOR_KEY:run'), `Unexpected violations: ${JSON.stringify(quotedRunRes.violations)}`);

  const quotedRegMods = `const PACKED_ADDONS = Object.freeze([{ entryKey: 'index.js', 'registerModules': function(defineJs, defineJson) { defineJs('index.js', function(${REMOTE_WRAPPER_PARAMS.join(', ')}) { module.exports = function(h) { location.href = 'javascript:1'; }; }); } }]);`;
  const quotedRegModsRes = verifyRemoteBundleAst(quotedRegMods, { isHostBundle: true });
  assert.equal(quotedRegModsRes.ok, false);
  assert.ok(quotedRegModsRes.violations.some((v) => /JAVASCRIPT|URI|LOCATION/i.test(v)), `Unexpected violations: ${JSON.stringify(quotedRegModsRes.violations)}`);

  // Non-static string-concat timer triggers FORBIDDEN_STRING_TIMER independently
  const timerOnlyRes = verifyRemoteBundleAst(`setTimeout('a' + dyn, 0);`, { isHostBundle: true });
  assert.equal(timerOnlyRes.ok, false);
  assert.ok(timerOnlyRes.violations.includes('FORBIDDEN_STRING_TIMER:setTimeout'));

  // Unsafe hostLibUrl control characters rejected
  assert.throws(() => normalizeHostLibUrl('https://example.com/lib.js\r\n// bad'), /ERR_HOST_LIB_URL_UNSAFE/);

  // packRuntimeRelease rejects unsafe output path and hardlinked runtime files
  const tmpDir = makeTempDir('extenra-pack-boundary-');
  try {
    assert.throws(
      () => packRuntimeRelease({ outDir: path.join(tmpDir, 'bad\0out') }),
      /ERR_UNSAFE_RELEASE_PATH/
    );

    // Copy dist/runtime into isolated temp repo and hardlink one runtime file (nlink > 1)
    const fakeRepo = path.join(tmpDir, 'repo');
    const fakeRuntimeDir = path.join(fakeRepo, 'dist', 'runtime');
    fs.mkdirSync(fakeRuntimeDir, { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(fakeRepo, 'package.json'));
    fs.cpSync(path.join(ROOT, 'dist', 'runtime'), fakeRuntimeDir, { recursive: true });
    const manifestFile = path.join(fakeRuntimeDir, 'build-manifest.json');
    fs.linkSync(manifestFile, path.join(tmpDir, 'manifest-hardlink.json'));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir: path.join(tmpDir, 'out') }),
      /ERR_UNSAFE_RUNTIME_ENTRY:HARDLINK|ERR_DIST_RUNTIME_INTEGRITY/
    );
  } finally {
    rmSafe(tmpDir);
  }
}));

test('createTestHost enforces port allocation trust, target validation, and remote-bridge connectivity boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0335', async () => {
  const remoteDisconnected = createTestHost({ surface: 'remote-web', remoteBridgeConnected: false });
  const desktopHost = createTestHost({ surface: 'desktop' });
  try {
    let ctxRemote = null;
    await remoteDisconnected.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.portrem',
        displayName: 'Port Remote',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['api'] } },
      },
      (ctx) => {
        ctxRemote = ctx;
      }
    );
    const listDisconnected = await ctxRemote.net.listPorts();
    assert.equal(listDisconnected.ok, false);

    let ctxDesktop = null;
    await desktopHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'com.example.portdesk',
        displayName: 'Port Desk',
        version: '1.0.0',
        trustLevel: 'trusted',
        permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['api'] } },
      },
      (ctx) => {
        ctxDesktop = ctx;
      }
    );
    const allocBadTarget = await ctxDesktop.net.allocatePort('invalid target!!');
    assert.equal(allocBadTarget.ok, false);
    const allocOk = await ctxDesktop.net.allocatePort('api');
    assert.equal(allocOk.ok, true);
    assert.equal(typeof allocOk.port, 'number');
    const relBad = await ctxDesktop.net.releasePort('invalid target!!');
    assert.equal(relBad.ok, false);
    const relOk = await ctxDesktop.net.releasePort('api');
    assert.equal(relOk.ok, true);
  } finally {
    remoteDisconnected.disposePlugin('com.example.portrem');
    desktopHost.disposePlugin('com.example.portdesk');
  }
}));

test('AST analyzer blocks nested generator yields, deep recursion overflow, super unary/sequence/arrow-method, and overflow merging', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0336', () => {
  const manyStmts = Array.from({ length: 135 }, (_v, i) => `const g${i} = ${i};`).join('\n');
  const recursiveChain = Array.from({ length: 19 }, (_v, i) =>
    i === 0 ? `function r0() { return 'inner' + 'HTML'; }` : `function r${i}() { return r${i - 1}(); }`
  ).join('\n');

  const cases = [
    ['Generator nested yield in expression and for-init', `
      function* g1() {
        const v = (yield 'inner' + 'HTML');
        for (let x = yield 'outer' + 'HTML'; false; ) { void x; }
        return v;
      }
      for (const k of g1()) { el[k] = 'x'; }
    `],
    ['Generator exceeding statement budget fails closed', `
      function* bigGen() {
        ${manyStmts}
        yield 'inner' + 'HTML';
      }
      for (const k of bigGen()) { el[k] = 'x'; }
    `],
    ['Deep call chain exceeding recursion depth fails closed', `
      ${recursiveChain}
      el[r18()] = 'x';
    `],
    ['Class super in unary, sequence, default array/literal patterns, and concise arrow method invocation', `
      class BaseA { constructor() { this.k = 'inner' + 'HTML'; } }
      class SubSeq extends BaseA {
        constructor() {
          const [selfA = this] = [];
          const { 'a': selfB = this } = {};
          return (0, super());
        }
      }
      class SubUnary extends BaseA {
        constructor() {
          !super();
        }
        setOut = () => (this.out = 'outer' + 'HTML');
      }
      const u1 = new SubSeq();
      const u2 = new SubUnary();
      u2.setOut();
      el[u1.k] = 'x';
      el[u2.out] = 'x';
    `],
    ['Loop fixed-point merges overflowed object and array slots', `
      function big() { ${manyStmts} return 'x'; }
      let acc = { a: 'safe' };
      const arr = [];
      for (let i = 0; i < 3; i += 1) {
        acc = { a: big(), extra: acc };
        arr[40] = { k: big() };
      }
      el[acc.a] = 'x';
    `],
  ];

  for (const [label, code] of cases) {
    assertBlocked(label, code);
  }
}));

test('AST analyzer covers constructor Object.assign/Reflect.set, string-producing timer bind/Reflect.apply, class expressions, spread generators, and bound then callbacks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0337', () => {
  const manyStmts = Array.from({ length: 135 }, (_v, i) => `const m${i} = ${i};`).join('\n');
  const deepRecursion = Array.from({ length: 10 }, (_v, i) =>
    i === 0 ? `function d0() { return 'inner' + 'HTML'; }` : `function d${i}() { return d${i - 1}(); }`
  ).join('\n');

  const attacks = [
    ['Constructor Object.assign(this, ...) and Reflect.set(this, ...) and destructuring assignment alias', `
      class AssignCtor {
        constructor() {
          let alias;
          ({ a: alias } = { a: this });
          Object.assign(this, { k1: 'inner' + 'HTML' });
          Reflect.set(alias, 'k2', 'outer' + 'HTML');
        }
      }
      const inst = new AssignCtor();
      el[inst.k1] = 'x';
      el[inst.k2] = 'x';
    `],
    ['String-producing timers via JSON.stringify, String.fromCharCode, globalThis.atob, bind.call, and Reflect.apply(bind)', `
      setTimeout(JSON.stringify(dyn), 0);
      setTimeout(String.fromCharCode(dyn), 0);
      setTimeout(globalThis.atob(dyn), 0);
      const b1 = Function.prototype.bind.call(String.fromCharCode, null);
      setTimeout(b1(dyn), 0);
      const b2 = Reflect.apply(Function.prototype.bind, String.fromCharCode, [null]);
      setTimeout(b2(dyn), 0);
    `],
    ['ClassExpression static property sink', `
      const Box = class { static k = 'inner' + 'HTML'; };
      el[Box.k] = 'x';
    `],
    ['Promise.then with Function.prototype.bind callback', `
      function joinKey(prefix, suffix) { return prefix + suffix; }
      Promise.resolve('HTML').then(joinKey.bind(null, 'inner')).then((k) => { el[k] = 'x'; });
    `],
    ['Spread generator with nested yield expression, for-init yield, and budget overflow', `
      function* nestedGen() {
        const a = (yield 'inner' + 'HTML');
        for (let b = yield 'outer' + 'HTML'; false; ) { void b; }
        return a;
      }
      const items = [...nestedGen()];
      el[items[0]] = 'x';
    `],
    ['Spread generator exceeding statement budget fails closed', `
      function* overGen() {
        ${manyStmts}
        yield 'inner' + 'HTML';
      }
      const items = [...overGen()];
      el[items[0]] = 'x';
    `],
    ['Recursion chain exceeding active call depth fails closed', `
      ${deepRecursion}
      const res = d9();
      el[res] = 'x';
    `],
    ['Literal key coercion on URI assignment', `
      a.href = { 'toString'() { return 'javascript:' + dyn; } };
    `],
    ['Object.create + Object.assign class expression and overflow loop', `
      const C = class { constructor() { this.k = 'inner' + 'HTML'; } };
      const c = new C();
      el[c.k] = 'x';
    `],
  ];

  for (const [label, code] of attacks) {
    assertBlocked(label, code);
  }

  // Benign edge patterns: unary numeric timer delay, empty-arg map/flatMap, non-comparison filter
  assertAllowed('Benign unary numeric expression and non-sink array edges', `
    const delay = -0 + +5;
    setTimeout(() => {}, delay);
    const arr = ['safe', 'ok'];
    const a = arr.filter((s) => s % 2);
    const b = arr.map();
    const c = arr.flatMap();
    void a; void b; void c;
  `);
}));
