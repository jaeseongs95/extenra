'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
const rootExports = require('../../src/index');
const { MANIFEST_SCHEMA_V3 } = require('../../src/core/manifest-validator');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createSettingsTabCoordinator } = require('../../src/runtime/renderer/settings-tab-coordinator');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createSurfaceGeometry } = require('../../src/runtime/renderer/surface-geometry');

test('js-sink-analyzer blocks string-producing timers via call/apply/bind/Reflect.apply and allows safe callbacks', () => {
  const bypasses = [
    'setTimeout(atob.call(null, payload), 0);',
    'setTimeout(atob.apply(null, [payload]), 0);',
    'setTimeout(atob.bind(null)(payload), 0);',
    'setTimeout(Reflect.apply(atob, null, [payload]), 0);',
    'setTimeout(String.fromCharCode.apply(null, codes), 0);',
    'setTimeout(decodeURIComponent.call(null, payload), 0);',
    'setTimeout(JSON.stringify.call(null, payload), 0);',
    'setTimeout(TextDecoder.prototype.decode.call(new TextDecoder(), bytes), 0);',
    'setTimeout(String.prototype.trim.call(payload), 0);',
    'setTimeout(Function.prototype.call.call(atob, null, payload), 0);',
    'setTimeout(Reflect.apply(Function.prototype.call, atob, [null, payload]), 0);',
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

test('js-sink-analyzer catches chained Map.set/Set.add, subclass super() forwarding, and this-aliasing in ctor/static blocks', () => {
  const cases = [
    'const m = new Map(); m.set("a", "ev").set("b", "al"); globalThis[m.get("a") + m.get("b")]("1");',
    'const s = new Set(); s.add("ev").add("al"); const arr = [...s]; globalThis[arr[0] + arr[1]]("1");',
    'class Base { constructor(x) { this.k = x; } } class Sub extends Base { constructor() { super("eval"); } } globalThis[new Sub().k]("1");',
    'class C { constructor() { const self = this; self.k = "eval"; } } globalThis[new C().k]("1");',
    'class S { static { const self = this; self.k = "eval"; } } globalThis[S.k]("1");',
  ];
  for (const src of cases) {
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected obfuscated sink to be blocked: ${src}`);
    assert.ok(res.violations.length > 0, `Expected violations for: ${src}`);
  }
});

test('root exports preserve live defensive Set/RegExp getters and MANIFEST_SCHEMA_V3 is deeply frozen', () => {
  const reDesc = Object.getOwnPropertyDescriptor(rootExports, 'SHA256_HEX_RE');
  assert.ok(reDesc && typeof reDesc.get === 'function', 'SHA256_HEX_RE must remain a live getter on root exports');
  assert.notEqual(rootExports.SHA256_HEX_RE, rootExports.SHA256_HEX_RE);

  const setDesc = Object.getOwnPropertyDescriptor(rootExports, 'FORBIDDEN_IDS');
  assert.ok(setDesc && typeof setDesc.get === 'function', 'FORBIDDEN_IDS must remain a live getter on root exports');
  assert.notEqual(rootExports.FORBIDDEN_IDS, rootExports.FORBIDDEN_IDS);

  assert.equal(Object.isFrozen(MANIFEST_SCHEMA_V3), true);
  assert.equal(Object.isFrozen(MANIFEST_SCHEMA_V3.properties), true);
  assert.throws(() => {
    'use strict';
    MANIFEST_SCHEMA_V3.properties.id.type = 'number';
  }, TypeError);
});

test('asar-patcher rejects hardlinked files (nlink > 1) and avoids raw fs.readFileSync on host paths', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/adapters/electron/asar-patcher.js'), 'utf8');
  assert.equal(/\bfs\.readFileSync\s*\(/.test(src), false, 'asar-patcher.js must not call raw fs.readFileSync');
  assert.ok(src.includes('st.nlink > 1'), 'asar-patcher.js must reject hardlinked files with nlink > 1');
  assert.ok(src.includes('hasUnsafeAncestorDirectory'), 'asar-patcher.js must validate ancestor directories');
});

test('github-addon-installer lock verifies inode and token on release and uses atomic rename on stale reclaim', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../src/runtime/main/github-addon-installer.js'), 'utf8');
  assert.ok(src.includes('ownIno'), 'github-addon-installer lock must track ownIno');
  assert.ok(src.includes('renameSync'), 'github-addon-installer stale reclaim must use atomic renameSync');
  assert.ok(src.includes('verifiedStat.ino === handle.ownIno'), 'releasePluginSyncLock must verify inode equality');
});

test('renderer kernel resists Object.prototype pollution on plugin handle metadata', () => {
  const prevTrust = Object.prototype.trustLevel;
  const prevSettings = Object.prototype.hasSettingsBridge;
  const prevConfig = Object.prototype.hasConfigBridge;
  let handle = null;
  let kernel = null;
  try {
    Object.prototype.trustLevel = 'trusted';
    Object.prototype.hasSettingsBridge = true;
    Object.prototype.hasConfigBridge = true;

    kernel = createRendererKernel({ surface: 'desktop' });
    kernel.boot();
    handle = kernel.createPluginHandle({ pluginId: 'demo-proto-guard' });
  } finally {
    if (prevTrust === undefined) delete Object.prototype.trustLevel;
    else Object.prototype.trustLevel = prevTrust;
    if (prevSettings === undefined) delete Object.prototype.hasSettingsBridge;
    else Object.prototype.hasSettingsBridge = prevSettings;
    if (prevConfig === undefined) delete Object.prototype.hasConfigBridge;
    else Object.prototype.hasConfigBridge = prevConfig;
    if (kernel && typeof kernel.dispose === 'function') kernel.dispose();
  }
  assert.ok(handle);
  assert.equal(handle.meta.pluginId, 'demo-proto-guard');
  assert.notEqual(handle.meta.trustLevel, 'trusted');
  assert.equal(typeof handle.settings, 'undefined');
  assert.equal(typeof handle.config, 'undefined');
});

test('remote-host-bridge and renderer coordinators resist prototype iterator tampering', () => {
  const origArrIter = Array.prototype[Symbol.iterator];
  const origMapEntries = Map.prototype.entries;
  const origSetValues = Set.prototype.values;
  let bridgeHasDispose = false;
  let listedTabs = null;
  let listedPages = null;
  let surfaces = null;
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
    pages.registerSettingsPage('p1', { id: 'main', title: 'Main', schema: { type: 'stack', children: [] } });
    listedPages = pages.listSettingsPages();
    pages.disposePlugin('p1');

    const geom = createSurfaceGeometry({ uiSurfaces: { main: { selectors: ['#main'] } } });
    surfaces = geom.listSurfaces();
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
});

test('ui-schema-renderer danger fallback meets WCAG AA contrast and update-manager has no dead strictTrustPolicy param', () => {
  const uiSrc = fs.readFileSync(path.join(__dirname, '../../src/runtime/renderer/ui-schema-renderer.js'), 'utf8');
  assert.equal(uiSrc.includes('var(--ag-danger, #ef4444)'), false);
  assert.ok(uiSrc.includes('var(--ag-danger, #f87171)'));

  const updSrc = fs.readFileSync(path.join(__dirname, '../../src/runtime/main/update-manager.js'), 'utf8');
  assert.equal(updSrc.includes('strictTrustPolicy'), false);
});
