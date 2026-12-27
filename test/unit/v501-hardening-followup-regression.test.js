'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const rootExports = require('../../src/index');
const remoteWebExports = require('../../src/adapters/remote-web');
const { MANIFEST_SCHEMA_V4 } = require('../../src/core/manifest-validator');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createStyleManager } = require('../../src/runtime/renderer/style-manager');
const { createSettingsTabCoordinator } = require('../../src/runtime/renderer/settings-tab-coordinator');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { isNodeIgnored } = require('../../src/runtime/renderer/ignore-guard');
const { installAsarAddonHost, rollbackAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');
const { acquirePluginSyncLock, releasePluginSyncLock } = require('../../src/runtime/main/github-addon-installer');
const { ANTIGRAVITY_HOST_PROFILE: antigravityProfile } = require('../../src/profiles/antigravity');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('js-sink-analyzer blocks all string-producing timer bypasses including bound vars, higher-order callees, TextDecoder ctor, and meta-bind', () => {
  const bypasses = [
    'setTimeout(atob.call(null, payload), 0);',
    'setTimeout(atob.apply(null, [payload]), 0);',
    'setTimeout(atob.bind(null)(payload), 0);',
    'setTimeout(Reflect.apply(atob, null, [payload]), 0);',
    'setTimeout(String.fromCharCode.apply(null, codes), 0);',
    'setTimeout(decodeURIComponent.call(null, payload), 0);',
    'setTimeout(JSON.stringify.call(null, payload), 0);',
    'setTimeout(TextDecoder.prototype.decode.call(new TextDecoder(), bytes), 0);',
    'const TD = TextDecoder; setTimeout(TD.prototype.decode.call(new TD(), bytes), 0);',
    'setTimeout(String.prototype.trim.call(payload), 0);',
    'setTimeout(Function.prototype.call.call(atob, null, payload), 0);',
    'setTimeout(Reflect.apply(Function.prototype.call, atob, [null, payload]), 0);',
    'const f = atob.bind(null); setTimeout(f(x), 0);',
    'const f = String.fromCharCode.bind(String); setTimeout(f(65), 0);',
    'setTimeout((() => atob)()(x), 0);',
    'setTimeout((() => "alert(1)")(), 0);',
    'setTimeout(atob.bind.call(atob, null)(x), 0);',
    'setTimeout(Function.prototype.bind.call(atob, null)(x), 0);',
    'setTimeout(Reflect.apply(Function.prototype.bind, atob, [null])(x), 0);',
    'setTimeout(Reflect.apply(atob.bind(null), null, [x]), 0);',
    'const c = Function.prototype.call.bind(atob); setTimeout(c(null, x), 0);',
  ];
  for (const src of bypasses) {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected string timer bypass to be blocked: ${src}`);
    assert.ok(res.violations.length > 0, `Expected violations for: ${src}`);
  }
  const safeAst = acorn.parse('setTimeout(() => console.log(1), 0);', { ecmaVersion: 'latest', sourceType: 'script' });
  const safeRes = analyzeEstreeProgram(safeAst);
  assert.equal(safeRes.ok, true);
  assert.equal(safeRes.violations.length, 0);
});

test('js-sink-analyzer catches Map/Set proto meta-calls, expression super(), destructured this aliases, Object.assign/Reflect.set/defineProperty, and arrow IIFEs', () => {
  const cases = [
    'const m = new Map(); m.set("a", "ev").set("b", "al"); globalThis[m.get("a") + m.get("b")]("1");',
    'const s = new Set(); s.add("ev").add("al"); const arr = [...s]; globalThis[arr[0] + arr[1]]("1");',
    'const m = new Map(); Map.prototype.set.call(m, "a", "eval"); globalThis[m.get("a")]("1");',
    'const m = new Map(); Map.prototype.set.apply(m, ["a", "eval"]); globalThis[m.get("a")]("1");',
    'const m = new Map(); Reflect.apply(Map.prototype.set, m, ["a", "eval"]); globalThis[m.get("a")]("1");',
    'const s = new Set(); Set.prototype.add.call(s, "eval"); const arr = [...s]; globalThis[arr[0]]("1");',
    'const s = new Set(); Reflect.apply(Set.prototype.add, s, ["eval"]); const arr = [...s]; globalThis[arr[0]]("1");',
    'class Base { constructor(x) { this.k = x; } } class Sub extends Base { constructor() { super("eval"); } } globalThis[new Sub().k]("1");',
    'class Base { constructor(x) { this.k = x; } } class Sub extends Base { constructor() { const r = super("eval"); } } globalThis[new Sub().k]("1");',
    'class Base { constructor(x) { this.k = x; } } class Sub extends Base { constructor() { (super("eval"), 1); } } globalThis[new Sub().k]("1");',
    'class C { constructor() { const self = this; self.k = "eval"; } } globalThis[new C().k]("1");',
    'class C { constructor() { const [s] = [this]; s.k = "eval"; } } globalThis[new C().k]("1");',
    'class C { constructor() { const { self: s } = { self: this }; s.k = "eval"; } } globalThis[new C().k]("1");',
    'class C { constructor() { Object.assign(this, { k: "eval" }); } } globalThis[new C().k]("1");',
    'class C { constructor() { Reflect.set(this, "k", "eval"); } } globalThis[new C().k]("1");',
    'class C { constructor() { Object.defineProperty(this, "k", { value: "eval" }); } } globalThis[new C().k]("1");',
    'class C { constructor() { (() => { this.k = "eval"; })(); } } globalThis[new C().k]("1");',
    'class C { constructor() { (function() { this.k = "eval"; }).call(this); } } globalThis[new C().k]("1");',
    'class S { static { const self = this; self.k = "eval"; } } globalThis[S.k]("1");',
  ];
  for (const src of cases) {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected obfuscated sink to be blocked: ${src}`);
    assert.ok(res.violations.length > 0, `Expected violations for: ${src}`);
  }
});

test('root and remote-web exports are frozen, preserve live getters, and POLICY_NAME_RE cannot be tampered via compile()', () => {
  assert.equal(Object.isFrozen(rootExports), true);
  assert.equal(Object.isFrozen(remoteWebExports), true);

  for (const [label, target] of [
    ['rootExports', rootExports],
    ['remoteWebExports', remoteWebExports],
  ]) {
    const policyDesc = Object.getOwnPropertyDescriptor(target, 'POLICY_NAME_RE');
    assert.ok(policyDesc && typeof policyDesc.get === 'function', `${label}.POLICY_NAME_RE must be a live getter`);
    const re1 = target.POLICY_NAME_RE;
    const re2 = target.POLICY_NAME_RE;
    assert.notEqual(re1, re2);
    re1.compile('.*');
    assert.throws(() => target.assertValidPolicyName('BAD!XSS<script>'), { code: 'ERR_INVALID_TRUSTED_TYPES_POLICY_NAME' });

    const tagsDesc = Object.getOwnPropertyDescriptor(target, 'FORBIDDEN_TAGS');
    assert.ok(tagsDesc && typeof tagsDesc.get === 'function', `${label}.FORBIDDEN_TAGS must be a live getter`);
    assert.notEqual(target.FORBIDDEN_TAGS, target.FORBIDDEN_TAGS);

    const lbDesc = Object.getOwnPropertyDescriptor(target, 'LOOPBACK_HOSTS');
    assert.ok(lbDesc && typeof lbDesc.get === 'function', `${label}.LOOPBACK_HOSTS must be a live getter`);
    assert.notEqual(target.LOOPBACK_HOSTS, target.LOOPBACK_HOSTS);
  }

  assert.equal(Object.isFrozen(MANIFEST_SCHEMA_V4), true);
  assert.equal(Object.isFrozen(MANIFEST_SCHEMA_V4.properties), true);
  assert.throws(() => {
    MANIFEST_SCHEMA_V4.properties.pluginId.type = 'number';
  }, TypeError);
});

test('asar-patcher actually rejects hardlinked ASAR files (nlink > 1) and ancestor symlinks on install and rollback', () => {
  const tmp = makeTempDir('extenra-asar-hardlink-');
  try {
    const targetFile = path.join(tmp, 'orig.asar');
    const hardlinkAsar = path.join(tmp, 'app.asar');
    fs.writeFileSync(targetFile, Buffer.from('not-a-real-asar'));
    fs.linkSync(targetFile, hardlinkAsar);

    const paths = {
      ASAR_PATH: hardlinkAsar,
      ASAR_LOCK_PATH: path.join(tmp, 'asar.lock'),
      ADDONS_DIR: path.join(tmp, 'addons'),
      ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
    };
    const installRes = installAsarAddonHost(paths, antigravityProfile);
    assert.equal(installRes.status, 'ERR_ASAR_SYMLINK_FORBIDDEN', 'installAsarAddonHost must reject hardlinked ASAR');

    const rollbackRes = rollbackAsarAddonHost(paths, antigravityProfile);
    assert.equal(rollbackRes.status, 'ERR_ASAR_SYMLINK_FORBIDDEN', 'rollbackAsarAddonHost must reject hardlinked ASAR');

    // Ancestor symlink directory check
    const realSub = path.join(tmp, 'real-sub');
    fs.mkdirSync(realSub, { recursive: true });
    const realAsar = path.join(realSub, 'app.asar');
    fs.writeFileSync(realAsar, Buffer.from('plain-asar'));
    const linkSub = path.join(tmp, 'link-sub');
    fs.symlinkSync(realSub, linkSub, process.platform === 'win32' ? 'junction' : 'dir');

    const symPaths = {
      ASAR_PATH: path.join(linkSub, 'app.asar'),
      ASAR_LOCK_PATH: path.join(tmp, 'asar2.lock'),
      ADDONS_DIR: path.join(tmp, 'addons'),
      ADDONS_LOCK_PATH: path.join(tmp, 'addons2.lock'),
    };
    assert.equal(installAsarAddonHost(symPaths, antigravityProfile).status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
    assert.equal(rollbackAsarAddonHost(symPaths, antigravityProfile).status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('github-addon-installer lock rejects ancestor symlinks on acquire and verifies inode equality on release', () => {
  const tmp = makeTempDir('extenra-sync-lock-');
  try {
    // 1. Ancestor symlink rejection on acquirePluginSyncLock
    const realDir = path.join(tmp, 'real-parent');
    fs.mkdirSync(realDir, { recursive: true });
    const symDir = path.join(tmp, 'sym-parent');
    fs.symlinkSync(realDir, symDir, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () => acquirePluginSyncLock(symDir, 'demo-plugin'),
      /ERR_SYMLINK_NOT_ALLOWED/,
      'acquirePluginSyncLock must reject ancestor symlink directories'
    );

    // 2. Real inode verification on releasePluginSyncLock (mutation killer for inoMatches)
    const handle = acquirePluginSyncLock(realDir, 'demo-plugin');
    assert.ok(handle && handle.lockPath && typeof handle.ownIno === 'number');
    const origPayload = fs.readFileSync(handle.lockPath, 'utf8');
    // Simulate lock file replacement by another process with the same token content but a NEW inode
    const replacementPath = path.join(realDir, '.replacement.lock');
    fs.writeFileSync(replacementPath, origPayload, 'utf8');
    fs.renameSync(replacementPath, handle.lockPath);
    const replacedInoExact = fs.lstatSync(handle.lockPath, { bigint: true }).ino;
    assert.notEqual(replacedInoExact, handle.ownInoExact, 'Replacement file must have a distinct 64-bit inode');

    // releasePluginSyncLock MUST NOT unlink the replaced file with a different inode
    releasePluginSyncLock(handle);
    assert.equal(fs.existsSync(handle.lockPath), true, 'releasePluginSyncLock must not unlink lock file with mismatched inode');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('style-manager injectStyle, remote-host-bridge bindSettingsPlugin, and kernel createPluginHandle resist Object.prototype pollution', async () => {
  const saved = {
    trustLevel: Object.prototype.trustLevel,
    hasSettingsBridge: Object.prototype.hasSettingsBridge,
    hasConfigBridge: Object.prototype.hasConfigBridge,
    supportsBackups: Object.prototype.supportsBackups,
    actions: Object.prototype.actions,
    maxBytes: Object.prototype.maxBytes,
    revision: Object.prototype.revision,
  };
  let kernel = null;
  let bridge = null;
  const protoTok = 'proto-pollution-token-0123456789';
  try {
    Object.prototype.trustLevel = 'trusted';
    Object.prototype.hasSettingsBridge = true;
    Object.prototype.hasConfigBridge = true;
    Object.prototype.supportsBackups = true;
    Object.prototype.actions = ['forged-action'];
    Object.prototype.maxBytes = 1024 * 1024;
    Object.prototype.revision = 777;

    // 1. style-manager injectStyle rejects global CSS for untrusted plugin
    const styleMgr = createStyleManager({ document: { head: { appendChild() {}, removeChild() {} }, createElement: () => ({ setAttribute() {}, style: {} }) } });
    assert.throws(
      () => styleMgr.injectStyle({ pluginId: 'untrusted-css' }, 's1', 'body { background: red; }', { scope: 'global' }),
      /ERR_RESTRICTED_GLOBAL_CSS_FORBIDDEN/
    );

    // 2. kernel createPluginHandle blocks trustLevel/settings/config + supportsBackups/actions pollution
    kernel = createRendererKernel(null, null);
    kernel.boot({ hostToken: protoTok });
    const untrustedHandle = kernel.createPluginHandle({ pluginId: 'demo-proto-untrusted' }, protoTok);
    assert.equal(untrustedHandle.meta.pluginId, 'demo-proto-untrusted');
    assert.notEqual(untrustedHandle.meta.trustLevel, 'trusted');
    assert.equal(typeof untrustedHandle.settings, 'undefined');
    assert.equal(typeof untrustedHandle.config, 'undefined');

    const trustedHandle = kernel.createPluginHandle({
      pluginId: 'demo-proto-trusted',
      trustLevel: 'trusted',
      hasConfigBridge: true,
      configScopes: [{ scopeId: 'cfg-main', access: 'ro' }],
    }, protoTok);
    assert.equal(trustedHandle.configBridge.scopes.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(trustedHandle.configBridge.scopes[0], 'supportsBackups'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(trustedHandle.configBridge.scopes[0], 'actions'), false);

    // 3. remote-host-bridge bindSettingsPlugin ignores polluted maxBytes and revision
    bridge = createRemoteHostBridge({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    });
    assert.equal(bridge.bindSettingsPlugin('demo-settings', {}), true);
    const bigPayload = { blob: 'x'.repeat(70000) };
    const saveRes = await bridge.port.saveSettings('demo-settings', bigPayload);
    assert.equal(saveRes.ok, false, 'Polluted Object.prototype.maxBytes must not bypass 65536B cap');
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete Object.prototype[k];
      else Object.prototype[k] = v;
    }
    if (kernel && typeof kernel.dispose === 'function') kernel.dispose(protoTok);
    if (bridge && typeof bridge.dispose === 'function') bridge.dispose();
  }
});

test('shared-world renderer and remote-web modules resist prototype iterator tampering', () => {
  const origArrIter = Array.prototype[Symbol.iterator];
  const origMapEntries = Map.prototype.entries;
  const origSetValues = Set.prototype.values;
  let bridgeHasDispose = false;
  let listedTabs = null;
  let listedPages = null;
  let surfaces = null;
  let pos = null;
  let ignored = null;
  let forbiddenTagsSize = 0;
  let loopbackHostsSize = 0;
  try {
    Array.prototype[Symbol.iterator] = function () {
      throw new Error('TAMPERED_ARRAY_ITER');
    };
    Map.prototype.entries = function () {
      throw new Error('TAMPERED_MAP_ENTRIES');
    };
    Set.prototype.values = function () {
      throw new Error('TAMPERED_SET_VALUES');
    };

    const bridge = createRemoteHostBridge({
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }),
    });
    bridgeHasDispose = Boolean(bridge && typeof bridge.dispose === 'function');
    bridge.dispose();

    const tabs = createSettingsTabCoordinator();
    tabs.registerSettingsTab('p1', 'general', { label: 'General', onSelect: () => {} });
    listedTabs = tabs.listTabs();

    const pages = createSettingsPageCoordinator();
    pages.registerSettingsPage({ pluginId: 'p1', displayName: 'P1' }, { id: 'main', title: 'Main', schema: { type: 'stack', children: [] } });
    listedPages = pages.listSettingsPages();
    pages.disposePlugin('p1');

    const geom = createSurfaceGeometry(null, null, { uiSurfaces: { main: { selectors: ['#main'] } } });
    surfaces = geom.listSurfaces();

    const pe = createPlacementEngine(null, { innerWidth: 1000, innerHeight: 800 });
    pos = pe.computePlacement({ zone: 'anchor', anchorRect: { top: 100, bottom: 120, left: 50, right: 150, width: 100, height: 20 }, width: 80, height: 40, prefer: 'bottom-start' });
    ignored = isNodeIgnored({ nodeType: 1, getAttribute: () => null }, [], [{}]);
    forbiddenTagsSize = remoteWebExports.FORBIDDEN_TAGS.size;
    loopbackHostsSize = remoteWebExports.LOOPBACK_HOSTS.size;
  } finally {
    Array.prototype[Symbol.iterator] = origArrIter;
    Map.prototype.entries = origMapEntries;
    Set.prototype.values = origSetValues;
  }
  assert.equal(bridgeHasDispose, true);
  assert.equal(listedTabs.length, 1);
  assert.equal(listedTabs[0].tabId, 'general');
  assert.equal(listedPages.length, 1);
  assert.equal(surfaces[surfaces.length - 1], 'viewport');
  assert.ok(pos && typeof pos.top === 'number');
  assert.equal(ignored, false);
  assert.ok(forbiddenTagsSize > 0);
  assert.ok(loopbackHostsSize > 0);
});

test('dead strictTrustPolicy param is removed from update-manager and electron-addon-store-port', () => {
  const updSrc = fs.readFileSync(path.join(__dirname, '../../src/runtime/main/update-manager.js'), 'utf8');
  assert.equal(updSrc.includes('strictTrustPolicy'), false);
  const storeSrc = fs.readFileSync(path.join(__dirname, '../../src/adapters/electron/electron-addon-store-port.js'), 'utf8');
  assert.equal(storeSrc.includes('strictTrustPolicy'), false);
});

test('js-sink-analyzer blocks Reflect.get serviceWorker, dynamic dangerous URI prefixes, and deep/branch/defineProperty fold overflows', () => {
  const cases = [
    ["Reflect.get(navigator, 'serviceWorker').register('/sw.js')", 'Reflect.get(navigator, serviceWorker).register'],
    ["const x = getParam(); location.assign('javascript:' + x)", 'dynamic binary dangerous URI prefix'],
    ['const x = getParam(); location.href = `javascript:${x}`', 'dynamic template dangerous URI prefix'],
    ['const x = getParam(); el.setAttribute("href", `data:text/html,${x}`)', 'dynamic template data:text/html URI prefix'],
    [
      'const k = ' + Array.from({ length: 28 }, (_, i) => `c${i} ? 'k${i}' : `).join('') + "'innerHTML'; el[k] = x;",
      '30-branch ternary candidate overflow fail-closed',
    ],
    [
      'const o = {a:{b:{c:{d:{e:{f:{g:{h:{i:{j:{k:{l:"innerHTML"}}}}}}}}}}}}; el[o.a.b.c.d.e.f.g.h.i.j.k.l] = x;',
      '12-level nested object depth overflow fail-closed',
    ],
    [
      'const f1=()=>"innerHTML",f2=()=>f1(),f3=()=>f2(),f4=()=>f3(),f5=()=>f4(),f6=()=>f5(),f7=()=>f6(),f8=()=>f7(),f9=()=>f8(),f10=()=>f9(),f11=()=>f10(),f12=()=>f11(); el[f12()] = x;',
      '12-level chained user-function depth overflow fail-closed',
    ],
    ['const o = {}; Object.defineProperty(o, "k", { get() { return "innerHTML"; } }); el[o.k] = x;', 'Object.defineProperty getter tracking'],
    ['const o = {}; Object.defineProperties(o, { k: { get() { return "innerHTML"; } } }); el[o.k] = x;', 'Object.defineProperties getter tracking'],
  ];
  for (const [code, label] of cases) {
    const { ok, violations } = analyzeEstreeProgram(acorn.parse(code, { ecmaVersion: 2024, sourceType: "module" }));
    assert.equal(ok, false, `Expected ok=false for ${label}`);
    assert.ok(violations.length > 0, `Expected violation for ${label}`);
  }
});

test('github-addon-installer lock honors injected fsSync for ancestor symlink checks on acquire and release', () => {
  const tmp = makeTempDir('extenra-sync-lock-inject-');
  try {
    const sub = path.join(tmp, 'virtual-link', 'plugins');
    let lstatCalls = 0;
    const fakeFs = {
      ...fs,
      lstatSync(p, opts) {
        lstatCalls += 1;
        if (path.resolve(String(p)) === path.resolve(path.join(tmp, 'virtual-link'))) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1, ino: 1 };
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.throws(
      () => acquirePluginSyncLock(sub, 'demo-plugin', { fsSync: fakeFs }),
      /ERR_SYMLINK_NOT_ALLOWED/,
      'acquirePluginSyncLock must pass { fsImpl: fsSync } to hasUnsafeAncestorDirectory'
    );
    assert.ok(lstatCalls > 0, 'injected fsSync.lstatSync must be invoked during acquire');

    const realDir = path.join(tmp, 'real-dir');
    fs.mkdirSync(realDir, { recursive: true });
    const handle = acquirePluginSyncLock(realDir, 'demo-plugin');
    let unlinkCalled = false;
    const releaseFakeFs = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(String(p)) === path.resolve(realDir)) {
          return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false, nlink: 1, ino: 1 };
        }
        return fs.lstatSync(p, opts);
      },
      unlinkSync() {
        unlinkCalled = true;
      },
    };
    releasePluginSyncLock(handle, { fsSync: releaseFakeFs });
    assert.equal(unlinkCalled, false, 'releasePluginSyncLock must abort before unlink when ancestor directory becomes symlink');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('asar-patcher isRegularDirNoFollow rejects ancestor symlinks during rollback unpacked directory handling', () => {
  const tmp = makeTempDir('extenra-asar-unpacked-sym-');
  try {
    const realRoot = path.join(tmp, 'real-root');
    const symRoot = path.join(tmp, 'sym-root');
    fs.mkdirSync(path.join(realRoot, 'app.asar.unpacked'), { recursive: true });
    fs.mkdirSync(path.join(realRoot, 'app.asar.unpacked.extenra.bak'), { recursive: true });
    fs.writeFileSync(path.join(realRoot, 'app.asar'), Buffer.from('current-asar'));
    fs.writeFileSync(path.join(realRoot, 'app.asar.extenra.bak'), Buffer.from('backup-asar'));
    fs.symlinkSync(realRoot, symRoot, process.platform === 'win32' ? 'junction' : 'dir');

    const res = rollbackAsarAddonHost(
      {
        ASAR_PATH: path.join(symRoot, 'app.asar'),
        ASAR_LOCK_PATH: path.join(tmp, 'asar.lock'),
        ADDONS_DIR: path.join(tmp, 'addons'),
        ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
      },
      antigravityProfile
    );
    assert.equal(res.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('nested arrays at depth 10, 12, and 30 fail closed without exponential blowup', () => {
  const acorn = require('acorn');
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  for (const depth of [10, 12, 30]) {
    const code = `const a = ${'['.repeat(depth)}'ev' + 'al'${']'.repeat(depth)}; window[a${'[0]'.repeat(depth)}]('1');`;
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `depth ${depth} nested array should be blocked`);
    assert.ok(res.violations.length > 0);
  }
});

test('indirect propagation via prototype chain, Proxy, WeakMap, generators, and async/await is blocked', () => {
  const acorn = require('acorn');
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const cases = [
    ['Object.create proto', `const proto = { k: 'ev' + 'al' }; const o = Object.create(proto); window[o.k]('1');`],
    ['Object.create descriptors', `const o = Object.create(null, { k: { value: 'ev' + 'al' } }); window[o.k]('1');`],
    ['Object.setPrototypeOf', `const o = {}; Object.setPrototypeOf(o, { k: 'ev' + 'al' }); window[o.k]('1');`],
    ['Reflect.setPrototypeOf', `const o = {}; Reflect.setPrototypeOf(o, { k: 'ev' + 'al' }); window[o.k]('1');`],
    ['__proto__ literal', `const p = { k: 'ev' + 'al' }; const o = { __proto__: p }; window[o.k]('1');`],
    ['Proxy fail-closed', `const p = new Proxy({}, { get: () => 'ev' + 'al' }); window[p.k]('1');`],
    ['Proxy.revocable fail-closed', `const { proxy } = Proxy.revocable({}, {}); window[proxy.k]('1');`],
    ['WeakMap ident key', `const wm = new WeakMap(); const key = {}; wm.set(key, 'ev' + 'al'); window[wm.get(key)]('1');`],
    ['WeakMap anonymous key', `const wm = new WeakMap(); wm.set({}, 'ev' + 'al'); window[wm.get({})]('1');`],
    ['generator for-of', `function* gen() { yield 'ev' + 'al'; } for (const k of gen()) { window[k]('1'); }`],
    ['generator next().value', `function* gen() { yield 'ev' + 'al'; } const g = gen(); window[g.next().value]('1');`],
    ['generator yield* delegation', `function* inner() { yield 'ev' + 'al'; } function* outer() { yield* inner(); } for (const k of outer()) { window[k]('1'); }`],
    ['async/await fn', `async function getKey() { return 'ev' + 'al'; } async function run() { const k = await getKey(); window[k]('1'); }`],
    ['await Promise.resolve', `async function run() { const k = await Promise.resolve('ev' + 'al'); window[k]('1'); }`],
  ];
  for (const [label, code] of cases) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `${label} should be blocked`);
  }

  // Benign WeakMap / Object.assign / Reflect.set should remain allowed
  const safeCases = [
    `const wm = new WeakMap(); const k = {}; wm.set(k, 'title'); const x = wm.get(k);`,
    `const a = {}; Object.assign(a, { href: 'https://example.com' });`,
    `const a = {}; Reflect.set(a, 'href', 'https://example.com');`,
  ];
  for (const code of safeCases) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, true, `safe code should pass: ${code}`);
  }
});

test('dangerous URI sinks via Array.join, String.concat, Reflect.set, Object.assign, and defineProperty are blocked', () => {
  const acorn = require('acorn');
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const cases = [
    ['Array.join dynamic suffix', `function run(x) { const a = {}; a.href = ['javascript:', x].join(''); }`],
    ['Array.join colon separator', `function run(x) { const a = {}; a.href = ['javascript', x].join(':'); }`],
    ['String.concat dynamic suffix', `function run(x) { const a = {}; a.href = 'javascript:'.concat(x); }`],
    ['Reflect.set href', `function run(x) { const a = {}; Reflect.set(a, 'href', 'javascript:' + x); }`],
    ['Reflect.defineProperty href', `function run(x) { const a = {}; Reflect.defineProperty(a, 'href', { value: 'javascript:' + x }); }`],
    ['Object.assign href', `function run(x) { const a = {}; Object.assign(a, { href: 'javascript:' + x }); }`],
    ['Object.defineProperty href', `function run(x) { const a = {}; Object.defineProperty(a, 'href', { value: 'javascript:' + x }); }`],
    ['Object.defineProperties href', `function run(x) { const a = {}; Object.defineProperties(a, { href: { value: 'javascript:' + x } }); }`],
  ];
  for (const [label, code] of cases) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `${label} should be blocked`);
  }
});

test('js-sink-analyzer handles generator step variables, bare yield, empty Object.create, empty setPrototypeOf, and empty map.get', () => {
  const acorn = require('acorn');
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');

  const blocked = [
    ['generator step variable', `function* gen() { yield; yield 'ev' + 'al'; } const step = gen().next(); window[step.value]('1');`],
  ];
  for (const [label, code] of blocked) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `${label} should be blocked`);
  }

  const allowed = [
    `const a = Object.create(); const b = { next() { return { value: 'title' }; } }; const v = b.next().value;`,
    `const m = new Map(); const x = m.get(); const t = {}; Object.setPrototypeOf(t, {});`,
  ];
  for (const code of allowed) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, true, `safe code should pass: ${code}`);
  }
});

test('releasePluginSyncLock handles fallback readFileSync, ownership token/inode checks, and read failures', () => {
  const { releasePluginSyncLock } = require('../../src/runtime/main/github-addon-installer');
  const os = require('node:os');
  const path = require('node:path');
  const fs = require('node:fs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-lock-test-'));
  try {
    const lockPath = path.join(tmpDir, 'sync.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ token: 'tok-1' }), 'utf8');
    const st = fs.lstatSync(lockPath);

    // Fallback fsSync without openSync
    let unlinked = null;
    const fallbackFs = {
      lstatSync: (p, opts) => fs.lstatSync(p, opts),
      readFileSync: (p, enc) => fs.readFileSync(p, enc),
      unlinkSync: (p) => { unlinked = p; },
    };
    releasePluginSyncLock({ lockPath, token: 'tok-1', ownIno: st.ino, fsSync: fallbackFs });
    assert.equal(unlinked, lockPath);

    // Token mismatch should not unlink
    unlinked = null;
    releasePluginSyncLock({ lockPath, token: 'tok-other', ownIno: st.ino, fsSync: fallbackFs });
    assert.equal(unlinked, null);

    // Inode mismatch should not unlink
    unlinked = null;
    releasePluginSyncLock({ lockPath, token: 'tok-1', ownIno: st.ino + 99999, fsSync: fallbackFs });
    assert.equal(unlinked, null);

    // Null ownIno skips inode check and unlinks when token matches
    unlinked = null;
    releasePluginSyncLock({ lockPath, token: 'tok-1', ownIno: null, fsSync: fallbackFs });
    assert.equal(unlinked, lockPath);

    // Invalid JSON lock content should not unlink
    fs.writeFileSync(lockPath, 'not-json', 'utf8');
    unlinked = null;
    releasePluginSyncLock({ lockPath, token: 'tok-1', ownIno: null, fsSync: fallbackFs });
    assert.equal(unlinked, null);

    // Failing openSync read returns cleanly without unlinking
    unlinked = null;
    const failOpenFs = {
      lstatSync: (p, opts) => fs.lstatSync(p, opts),
      openSync: () => { const e = new Error('EACCES'); e.code = 'EACCES'; throw e; },
      unlinkSync: (p) => { unlinked = p; },
    };
    releasePluginSyncLock({ lockPath, token: 'tok-1', ownIno: null, fsSync: failOpenFs });
    assert.equal(unlinked, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('readRemoteBridgeConfigFile maps unreadable file errors to ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED', async (t) => {
  const { readRemoteBridgeConfigFile } = require('../../src/runtime/main/remote-bridge-server');
  const os = require('node:os');
  const path = require('node:path');
  const fs = require('node:fs');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-bridge-cfg-'));
  const cfgPath = path.join(tmpDir, 'bridge.json');
  try {
    fs.writeFileSync(cfgPath, '{}', 'utf8');

    // Cross-platform deterministic verification via injected fsImpl throwing EACCES on openSync
    const eaccesFs = {
      lstatSync: (p, opts) => fs.lstatSync(p, opts),
      openSync: () => {
        const err = new Error('permission denied');
        err.code = 'EACCES';
        throw err;
      },
      fstatSync: (fd, opts) => fs.fstatSync(fd, opts),
      readSync: (...args) => fs.readSync(...args),
      closeSync: (fd) => fs.closeSync(fd),
    };
    const stubRes = readRemoteBridgeConfigFile(cfgPath, { fsImpl: eaccesFs });
    assert.equal(stubRes.ok, false);
    assert.equal(stubRes.error, 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED');

    // Real OS chmod(0o000) verification on POSIX (explicitly skipped on Windows)
    await t.test('real POSIX chmod(0o000) returns ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED', (sub) => {
      if (process.platform === 'win32') {
        sub.skip('POSIX chmod(0o000) is not enforced on Windows NTFS; deterministic fsImpl EACCES verified above');
        return;
      }
      fs.chmodSync(cfgPath, 0o000);
      try {
        const res = readRemoteBridgeConfigFile(cfgPath);
        assert.equal(res.ok, false);
        assert.equal(res.error, 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED');
      } finally {
        try { fs.chmodSync(cfgPath, 0o600); } catch (chmodErr) { if (chmodErr && !['ENOENT', 'EPERM', 'EACCES'].includes(chmodErr.code)) throw chmodErr; }
      }
    });
  } finally {
    try { fs.chmodSync(cfgPath, 0o600); } catch (chmodErr) { if (chmodErr && !['ENOENT', 'EPERM', 'EACCES'].includes(chmodErr.code)) throw chmodErr; }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('js-sink-analyzer blocks WeakMap alias/fn-key, setPrototypeOf return, __proto__ assign, nested yield, Promise combinators/.then, and descriptor getters', () => {
  const blocked = [
    ['WeakMap alias key', `const wm = new WeakMap(); const k = {}; const k2 = k; wm.set(k, 'eval'); window[wm.get(k2)]('1');`],
    ['WeakMap function-returned key', `const wm = new WeakMap(); const k = {}; const getK = () => k; wm.set(k, 'eval'); window[wm.get(getK())]('1');`],
    ['WeakMap constructor object key', `const k = {}; const k2 = k; const wm = new WeakMap([[k, 'eval']]); window[wm.get(k2)]('1');`],
    ['Object.setPrototypeOf return value', `const p = { fn: 'eval' }; const o = Object.setPrototypeOf({}, p); window[o.fn]('1');`],
    ['Object.setPrototypeOf inline proto', `const o = Object.setPrototypeOf({}, { fn: 'eval' }); window[o.fn]('1');`],
    ['__proto__ dot assignment', `const p = { fn: 'eval' }; const o = {}; o.__proto__ = p; window[o.fn]('1');`],
    ['__proto__ bracket assignment', `const p = { fn: 'eval' }; const o = {}; o['__proto__'] = p; window[o.fn]('1');`],
    ['yield inside VariableDeclaration', `function* g() { const x = yield 'eval'; return x; } const k = g().next().value; window[k]('1');`],
    ['yield inside AssignmentExpression', `function* g() { let x; x = yield 'eval'; } const k = g().next().value; window[k]('1');`],
    ['yield inside ReturnStatement', `function* g() { return yield 'eval'; } const k = g().next().value; window[k]('1');`],
    ['yield inside for-loop', `function* g() { for (let i = 0; i < 1; i++) { const y = yield 'eval'; } } const k = g().next().value; window[k]('1');`],
    ['yield inside if/switch/throw', `function* g(c) { if (yield 'eval') { switch (yield 'x') { default: throw yield 'y'; } } } const k = g(1).next().value; window[k]('1');`],
    ['Promise alias resolve', `async function f() { const P = Promise; const k = await P.resolve('eval'); window[k]('1'); }`],
    ['Promise.all', `async function f() { const [k] = await Promise.all([Promise.resolve('eval')]); window[k]('1'); }`],
    ['Promise.race', `async function f() { const k = await Promise.race([Promise.resolve('eval')]); window[k]('1'); }`],
    ['Promise.any', `async function f() { const k = await Promise.any([Promise.resolve('eval')]); window[k]('1'); }`],
    ['Promise.allSettled', `async function f() { const res = await Promise.allSettled([Promise.resolve('eval')]); window[res[0].value]('1'); }`],
    ['new Promise executor resolve', `async function f() { const k = await new Promise((resolve) => { const v = 'eval'; resolve(v); }); window[k]('1'); }`],
    ['Promise.then callback sink', `Promise.resolve('eval').then((k) => { window[k]('1'); });`],
    ['Promise.then bound callback sink', `function run(prefix, k) { window[prefix + k]('1'); } Promise.resolve('al').then(run.bind(null, 'ev'));`],
    ['Promise.then chained return', `async function f() { const k = await Promise.resolve('ev').then((s) => s + 'al'); window[k]('1'); }`],
    ['Promise.then pass-through null', `async function f() { const k = await Promise.resolve('eval').then(null); window[k]('1'); }`],
    ['Object.defineProperty getter URI', `Object.defineProperty(a, 'href', { enumerable: true, get() { return 'javascript:alert(1)'; } });`],
    ['Reflect.defineProperty getter URI', `Reflect.defineProperty(a, 'href', { enumerable: true, get: () => 'javascript:alert(1)' });`],
    ['Object.defineProperties getter URI', `Object.defineProperties(a, { href: { enumerable: true, get() { return 'javascript:alert(1)'; } } });`],
    ['Object.create getter URI', `Object.create(null, { href: { enumerable: true, get() { return 'javascript:alert(1)'; } } });`],
    ['Object.defineProperty bound getter URI', `function mk(p) { return p + ':alert(1)'; } Object.defineProperty(a, 'href', { enumerable: true, get: mk.bind(null, 'javascript') });`],
  ];
  for (const [label, code] of blocked) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `${label} should be blocked`);
  }

  const allowed = [
    `const wm = new WeakMap(); const k = {}; const k2 = k; wm.set(k, 'title'); const v = wm.get(k2);`,
    `const o = Object.setPrototypeOf({}, { label: 'hello' }); const x = o.label;`,
    `const o = {}; o.__proto__ = { label: 'ok' }; const x = o.label;`,
    `function* g() { const x = yield 'hello'; return x; } const v = g().next().value;`,
    `async function f() { const P = Promise; const k = await P.resolve('hello').then(); const r = await new Promise((resolve) => { function inner(resolve) { resolve('eval'); } resolve('ok'); }); }`,
    `Object.defineProperty(a, 'href', { enumerable: true, get() { return 'https://example.com'; } });`,
  ];
  for (const code of allowed) {
    const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, true, `safe code should pass: ${code}`);
  }
});

test('ASAR_STATUSES lives in Electron adapter boundary and Core domain-enums stays format- and vendor-neutral', () => {
  const domainEnums = require('../../src/core/domain-enums');
  const { ASAR_STATUSES, RECONCILE_ACTIONS } = require('../../src/adapters/electron/asar-enums');
  const { ANTIGRAVITY_ANCHOR_KEYS } = require('../../src/profiles/antigravity');
  const { TRANSIENT_LOCK_REASONS, evaluateReconcileEligibility } = require('../../src/core/update-survival-port');
  const { TRUST_LEVEL } = require('../../scripts/build-remote');
  const manifestV4Schema = require('../../schemas/addon-manifest.v4.schema.json');

  assert.equal(Object.hasOwn(domainEnums, 'ASAR_STATUSES'), false);
  assert.equal(Object.hasOwn(domainEnums, 'ANCHOR_KEYS'), false);
  assert.equal(Object.getPrototypeOf(ASAR_STATUSES), null);
  assert.equal(Object.isFrozen(ASAR_STATUSES), true);
  assert.equal(Object.getPrototypeOf(RECONCILE_ACTIONS), null);
  assert.equal(Object.getPrototypeOf(ANTIGRAVITY_ANCHOR_KEYS), null);
  assert.equal(TRANSIENT_LOCK_REASONS.has(ASAR_STATUSES.ERR_TARGET_LOCKED_APP_RUNNING), true);
  const elig = evaluateReconcileEligibility({ diag: { status: ASAR_STATUSES.NO_ASAR }, state: {}, platform: 'win32' });
  assert.equal(elig.eligible, false);
  assert.equal(elig.reason, domainEnums.RECONCILE_STATUSES.NO_TARGET);
  assert.equal(TRUST_LEVEL, domainEnums.TRUST_LEVELS);

  const schemaSlots = manifestV4Schema.properties.uiSlots.items.properties.slot.enum.slice().sort();
  const enumSlots = Object.values(domainEnums.SLOT_KINDS).slice().sort();
  assert.deepEqual(enumSlots, schemaSlots);
});
