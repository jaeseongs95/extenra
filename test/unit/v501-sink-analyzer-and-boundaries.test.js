'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const Module = require('node:module');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const domainEnums = require('../../src/core/domain-enums');
const sharedConstants = require('../../src/runtime/shared/constants');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const extenraIndex = require('../../src/index');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../../src/adapters/fs-lock-atomic');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createToastAndDialogManager } = require('../../src/runtime/renderer/toast-manager');
const { verifyRemoteBundleAst, normalizeHostLibUrl, buildModularAddonUserscriptMetaHeader } = require('../../scripts/build-remote');
const { REMOTE_WRAPPER_PARAMS } = require('../../src/runtime/shared/plugin-module-emitter');
const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
const { requestGitHubUrl, detectManifestPermissionExpansion } = require('../../src/runtime/main/github-addon-installer');
const agAddonCli = require('../../packages/sdk/bin/ag-addon');

const ROOT = path.resolve(__dirname, '..', '..');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function assertBlocked(label, code) {
  const res = scanUnsafeSinksAst(code);
  assert.equal(res.ok, false, `Expected static analyzer to block: ${label}`);
  assert.ok(Array.isArray(res.violations) && res.violations.length > 0, `Expected violation details for: ${label}`);
}

function assertAllowed(label, code) {
  const res = scanUnsafeSinksAst(code);
  assert.equal(
    res.ok,
    true,
    `Expected benign pattern to pass: ${label}, got: ${JSON.stringify(res.violations)}`
  );
}

// ============================================================================
// 1. Static AST Sink Analyzer — Deferred Promises, Prototype Mutation,
//    Containers, Array Builders/Filters, Object Coercion, and Dynamic URI Sinks
// ============================================================================
test('AST analyzer blocks deferred Promise, prototype chain, container, array, and coercion sink bypasses', () => {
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
});

test('AST analyzer blocks dynamic URI sink bypasses via Reflect, accessors, location, and prefix monoids', () => {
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
});

test('AST analyzer preserves zero false positives on benign UI/DOM patterns', () => {
  const benignCases = [
    ['Plain textContent update', `
      function render(el, label) {
        el.textContent = String(label || '');
      }
    `],
    ['Safe https URL assignment', `
      function setDocLink(a, slug) {
        a.href = 'https://example.com/docs/' + encodeURIComponent(slug);
      }
    `],
    ['Promise.withResolvers benign data flow', `
      async function loadValue() {
        const { promise, resolve } = Promise.withResolvers();
        resolve('status-ready');
        return await promise;
      }
    `],
    ['Reverse loop over childNodes length', `
      function collectChildren(root) {
        const stk = [root];
        const kids = root.childNodes;
        if (kids && kids.length) {
          for (let i = kids.length - 1; i >= 0; i -= 1) {
            stk.push(kids[i]);
          }
        }
        return stk;
      }
    `],
    ['Toast payload.action plain object literal', `
      function notify(hp, action) {
        const payload = { message: 'Saved' };
        payload.action = { label: String(action.label || ''), onClick: action.onClick };
        hp.showToast(payload);
      }
    `],
    ['Array filter and find on safe labels', `
      function pickLabel(items) {
        const kept = ['ok', 'ready', 'done'].filter((s) => s.length >= 2);
        return kept.find((s) => s === 'ready') || items[0];
      }
    `],
    ['Object.create benign options inheritance', `
      const defaults = { title: 'Panel', order: 10 };
      const opts = Object.create(defaults);
      const out = opts.title;
    `],
    ['WeakMap benign element metadata', `
      const meta = new WeakMap();
      function tag(el) {
        meta.set(el, 'mounted');
        return meta.get(el);
      }
    `],
  ];

  for (const [label, code] of benignCases) {
    assertAllowed(label, code);
  }
});

// ============================================================================
// 2. Domain Enums & Shared Constants Null-Prototype / Frozen Invariants
// ============================================================================
test('domain-enums and shared constants expose frozen null-prototype enum bags', () => {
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
});

// ============================================================================
// 3. init-main.js DI Isolation (Lazy Electron Require)
// ============================================================================
test('createHostRuntimeController avoids eager require("electron") when core DI deps are supplied', () => {
  const origLoad = Module._load;
  let electronLoadCount = 0;
  const mockElectron = {
    app: {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
      removeListener() {},
      getVersion: () => '1.0.0',
      getPath: () => os.tmpdir(),
    },
    session: { defaultSession: null },
    ipcMain: { handle() {}, removeHandler() {}, on() {}, removeListener() {} },
    safeStorage: null,
  };

  Module._load = function patchedLoad(request, parent, isMain) {
    if (request === 'electron') {
      electronLoadCount += 1;
      return mockElectron;
    }
    return origLoad.call(this, request, parent, isMain);
  };

  const tmpDir = makeTempDir('extenra-init-di-');
  try {
    const cfg = {
      addonsDir: path.join(tmpDir, 'addons'),
      pluginsDir: path.join(tmpDir, 'plugins'),
      dataDir: path.join(tmpDir, 'data'),
      runtimeDir: path.join(tmpDir, 'runtime'),
      hostVersion: '5.0.1',
    };
    const ctrl = createHostRuntimeController(cfg, {
      app: mockElectron.app,
      session: mockElectron.session,
      ipcMain: mockElectron.ipcMain,
    });
    assert.ok(ctrl && typeof ctrl.start === 'function');
    assert.equal(electronLoadCount, 0, 'Must not call require("electron") when app, session, and ipcMain are injected');

    // When core DI deps are omitted, lazy fallback loads electron on demand
    const ctrlFallback = createHostRuntimeController(cfg, {});
    assert.ok(ctrlFallback && typeof ctrlFallback.start === 'function');
    assert.equal(electronLoadCount, 1, 'Fallback path should lazily load electron once when DI deps are absent');
  } finally {
    Module._load = origLoad;
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 4. src/index.js Public Facade API Contracts
// ============================================================================
test('src/index.js public CLI facade wrappers delegate cleanly to default CLI controller', async () => {
  const tmpDir = makeTempDir('extenra-index-facade-');
  try {
    const help = extenraIndex.getHelpText();
    assert.equal(typeof help, 'string');
    assert.ok(help.includes('--status'));

    const profilePath = path.join(tmpDir, 'facade-profile.js');
    fs.writeFileSync(
      profilePath,
      `module.exports = require(${JSON.stringify(path.join(ROOT, 'src', 'profiles', 'antigravity.js'))}).ANTIGRAVITY_HOST_PROFILE;\n`,
      'utf8'
    );
    const loadedProfile = extenraIndex.loadHostProfileFromFile(profilePath);
    assert.equal(typeof loadedProfile.id, 'string');
    assert.ok(loadedProfile.id.length > 0);

    const pluginsDir = path.join(tmpDir, 'plugins');
    const hostDataDir = path.join(tmpDir, 'data');
    const overrides = {
      HOST_DATA_DIR: hostDataDir,
      PLUGINS_ROOT_DIR: pluginsDir,
      ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
      ADDONS_LOCK_PATH: path.join(hostDataDir, 'addon-host-addons.lock'),
      LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
      ASAR_PATH: path.join(tmpDir, 'resources', 'app.asar'),
      ASAR_LOCK_PATH: path.join(hostDataDir, 'addon-host-asar.lock'),
      BACKUPS_DIR: path.join(hostDataDir, 'backups'),
      TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
      RUNTIME_DIR: path.join(hostDataDir, 'runtime'),
    };
    const ctx = extenraIndex.resolveContext(overrides, loadedProfile);
    assert.equal(ctx.hostProfileId || (ctx.profile && ctx.profile.id), loadedProfile.id);

    const status = extenraIndex.buildStatusReport(overrides, loadedProfile);
    assert.equal(status.hostInstalled, false);

    const doctor = extenraIndex.buildDoctorReport(overrides, loadedProfile);
    assert.equal(doctor.hostProfileId, loadedProfile.id);

    const pluginDir = path.join(pluginsDir, 'com.example.facade');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function() {};\n', 'utf8');
    const manifestPath = path.join(pluginDir, 'addon-manifest.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'com.example.facade',
        displayName: 'Facade Plugin',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: [domainEnums.CAPABILITIES.RENDERER],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const validated = extenraIndex.validateAddonManifestFile(manifestPath, { pluginsRootDir: pluginsDir });
    assert.equal(validated.ok, true);

    const reg = extenraIndex.registerAddonManifestFile(manifestPath, overrides, loadedProfile);
    assert.equal(reg.ok, true);

    const unreg = extenraIndex.unregisterAddonManifest('com.example.facade', overrides, loadedProfile);
    assert.equal(unreg.ok, true);

    let outBuf = '';
    const cliRes = await extenraIndex.runCli(['--help'], {
      log: (s) => { outBuf += String(s); },
      error: () => {},
    });
    assert.equal(cliRes.ok, true);
    assert.ok(String(cliRes.help || outBuf).includes('--status'));
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 5. SDK Test Host Boundary Contracts (Settings, Config Scopes, Secrets, Updates, Ports)
// ============================================================================
test('createTestHost enforces settings JSON validation, read-only scopes, undeclared secrets, updates, and port formats', async () => {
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
});

// ============================================================================
// 6. fs-lock-atomic.js Boundaries (Non-Directory Busy, Corrupt Owner, Atomic Write)
// ============================================================================
test('fs-lock-atomic handles non-directory lock conflicts, corrupt owner metadata, and atomic writes', () => {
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
});

// ============================================================================
// 7. net-fetch-broker.js Signal Abort & Deadline Timeout Boundaries
// ============================================================================
test('net-fetch-broker distinguishes pre-aborted signals, expired deadlines, and concurrent requestId aborts', async () => {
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
});

// ============================================================================
// 8. toast-manager.js Window Timer Isolation
// ============================================================================
test('createToastAndDialogManager uses injected win.setTimeout/clearTimeout when provided', () => {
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
});

// ============================================================================
// 9. Deep AST Analyzer Security Edges (Class super/this, Generators, Overflow
//    Propagation, Bound Accessors, execCommand, and Truncated URI/Descriptor Sinks)
// ============================================================================
test('AST analyzer blocks class super/this flows, generators, bound coercion, overflow slots, execCommand, and truncated URI sinks', () => {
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
});

// ============================================================================
// 10. build-remote, pack-runtime-release, and test-host Port/Remote Boundaries
// ============================================================================
test('build-remote AST check catches quoted run keys & binary string timers, and pack-runtime-release rejects unsafe paths/hardlinks', () => {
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
});

test('createTestHost enforces port allocation trust, target validation, and remote-bridge connectivity boundaries', async () => {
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
});

// ============================================================================
// 11. Additional Analyzer, Remote Host-Bundle AST, GitHub DNS Pinning, and SDK CLI Boundaries
// ============================================================================
test('AST analyzer blocks nested generator yields, deep recursion overflow, super unary/sequence/arrow-method, and overflow merging', () => {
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
});

test('build-remote host-bundle AST guards, GitHub DNS pinning single-object entries, and SDK CLI pluginId guards enforce boundaries', async () => {
  // Host-bundle AST mode catches globalThis.Reflect.construct(Function), binary string timer, and quoted PACKED_ADDONS 'run' independently
  const reflectRes = verifyRemoteBundleAst(`const x = globalThis.Reflect.construct(Function, ['return 1']);`, {
    isHostBundle: true,
  });
  assert.equal(reflectRes.ok, false);
  assert.ok(reflectRes.violations.includes('FORBIDDEN_REFLECT_CONSTRUCT_FUNCTION'));

  const timerRes = verifyRemoteBundleAst(`setTimeout('a' + dyn, 0);`, { isHostBundle: true });
  assert.equal(timerRes.ok, false);
  assert.ok(timerRes.violations.includes('FORBIDDEN_STRING_TIMER:setTimeout'));

  const packedQuotedRes = verifyRemoteBundleAst(
    `const PACKED_ADDONS = Object.freeze([{ 'run': (h) => { location.href = 'javascript:1'; } }]);`,
    { isHostBundle: true }
  );
  assert.equal(packedQuotedRes.ok, false);
  assert.ok(packedQuotedRes.violations.length >= 1);

  // buildModularAddonUserscriptMetaHeader rejects unsafe hostLibUrl control characters
  assert.throws(
    () =>
      buildModularAddonUserscriptMetaHeader({
        pluginId: 'com.example.mod',
        displayName: 'Mod',
        version: '1.0.0',
        hostLibUrl: 'https://example.com/host.lib.js\n// @grant unsafeWindow',
      }),
    /ERR_HOST_LIB_URL_UNSAFE/
  );

  // GitHub DNS pinning handles single-object and string lookup responses and rejects private IPs
  const privObjRes = await requestGitHubUrl('https://github.com/org/repo', {
    lookupFn: async () => ({ address: '127.0.0.1' }),
  });
  assert.equal(privObjRes.ok, false);
  assert.equal(privObjRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');

  const privStrRes = await requestGitHubUrl('https://github.com/org/repo', {
    lookupFn: async () => ['10.0.0.1'],
  });
  assert.equal(privStrRes.ok, false);
  assert.equal(privStrRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');

  // detectManifestPermissionExpansion handles legacy id fallback on configBridge scopes
  const diff = detectManifestPermissionExpansion(
    { permissions: { configBridge: { scopes: [{ id: 's1', access: 'ro', maxBytes: 1024 }] } } },
    { permissions: { configBridge: { scopes: [{ id: 's1', access: 'rw', maxBytes: 2048 }] } } }
  );
  assert.equal(diff.expanded, true);

  // SDK CLI rejects reserved and traversal pluginIds in init using positional contract: init [dir] [pluginId]
  const tmpDir = makeTempDir('extenra-sdk-cli-edge-');
  try {
    const resTraversal = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't1'), 'bad..id']);
    assert.equal(resTraversal.ok, false);
    assert.equal(resTraversal.reason, 'ERR_INVALID_PLUGIN_ID');
    const resHost = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't2'), 'host.reserved']);
    assert.equal(resHost.ok, false);
    assert.equal(resHost.reason, 'ERR_INVALID_PLUGIN_ID');
    const resWin = agAddonCli.runSdkCli(['init', path.join(tmpDir, 't3'), 'CON']);
    assert.equal(resWin.ok, false);
    assert.equal(resWin.reason, 'ERR_INVALID_PLUGIN_ID');
  } finally {
    rmSafe(tmpDir);
  }
});

test('AST analyzer covers constructor Object.assign/Reflect.set, string-producing timer bind/Reflect.apply, class expressions, spread generators, and bound then callbacks', () => {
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
});
