'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { TEST_HARNESS_VERSION, createKernelTestHarness } = require('../../packages/sdk/src/test-harness-browser');

function veridgerKind() {}
function veridgerCase(id, fn) { return typeof id === 'function' ? id : fn; }
veridgerKind('UNIT');

test('createTestHost mounts plugin directories via static factory map without writing temporary .cjs files and disposes cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0750', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-static-host-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const srcDir = path.join(dir, 'src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'addon-manifest.v4.json'),
    JSON.stringify({
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'static-dir-demo',
      displayName: 'Static Dir Demo',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      permissions: { ui: { statusItems: true } },
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    }),
    'utf8'
  );
  fs.writeFileSync(
    path.join(srcDir, 'helper.js'),
    "'use strict'; module.exports = { label: 'Static Loaded' };\n",
    'utf8'
  );
  fs.writeFileSync(
    path.join(srcDir, 'index.js'),
    "'use strict'; const helper = require('./helper.js'); module.exports = function activate(ctx) { ctx.ui.registerStatusItem({ id: 'st', label: helper.label }); };\n",
    'utf8'
  );

  const tmpBefore = new Set(fs.readdirSync(os.tmpdir()).filter((f) => f.endsWith('.cjs')));
  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  try {
    await host.mountPluginDir(dir);
    const items = host.getStatusItems({ pluginId: 'static-dir-demo' });
    assert.equal(items.length, 1);
    assert.equal(items[0].label, 'Static Loaded');
    const tmpAfter = fs.readdirSync(os.tmpdir()).filter((f) => f.endsWith('.cjs') && !tmpBefore.has(f));
    assert.deepEqual(tmpAfter, [], 'mountPluginDir must not emit temp .cjs files');
  } finally {
    await host.dispose();
  }
  assert.throws(() => host.getStatusItems(), /ERR_FORBIDDEN_HOST_TOKEN/);
}));

test('static analyzer scales predictably across N=50..400 statements and 21-module chains while preserving nested foldOverflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0751', () => {
  for (const n of [50, 200, 400]) {
    const src = [
      ...Array.from({ length: n }, (_, i) => `const v${i} = "item_${i}";`),
      `const id = (x) => x; id(v${n - 1});`,
    ].join('\n');
    const t0 = performance.now();
    const res = analyzeEstreeProgram(acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'module' }));
    const ms = performance.now() - t0;
    assert.equal(res.ok, true);
    assert.ok(ms < 3000, `N=${n} took ${ms.toFixed(1)}ms`);
  }

  const chainMap = new Map();
  for (let i = 0; i < 21; i += 1) {
    const next = i < 20 ? `const { v${i + 1} } = require('./m${i + 1}.js');` : '';
    const expr = i < 20 ? `v${i + 1} + "_${i}"` : '"base"';
    chainMap.set(i === 0 ? 'index.js' : `m${i}.js`, { buf: Buffer.from(`${next}\nmodule.exports = { v${i}: ${expr} };`, 'utf8') });
  }
  const tc0 = performance.now();
  const chainRes = analyzeModuleGraph(chainMap, 'index.js', { acorn });
  const chainMs = performance.now() - tc0;
  assert.equal(chainRes.ok, true);
  assert.ok(chainMs < 1500, `chain21 took ${chainMs.toFixed(1)}ms`);

  const nestedOv = analyzeEstreeProgram(
    acorn.parse('const s = JSON.stringify({ a: { b: { c: { d: { e: "eval" } } } } }); window[s]("1");', {
      ecmaVersion: 'latest',
      sourceType: 'module',
    })
  );
  assert.equal(nestedOv.ok, false);
}));

test('test-harness-browser enforces token validation, deepFreezeClone immutability, error filters, and method errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0752', () => {
  assert.equal(TEST_HARNESS_VERSION, 1);
  assert.throws(() => createKernelTestHarness(null, 'x'.repeat(20)), /ERR_TEST_HARNESS_INVALID_KERNEL/);
  assert.throws(() => createKernelTestHarness({}, 'short'), /ERR_INVALID_HOST_TOKEN/);

  const cyclic = { name: 'root' };
  cyclic.self = cyclic;
  const now = new Date('2026-12-26T00:00:00.000Z');
  let capturedUpdate = null;
  const stubKernel = {
    listStatusItems: () => [{ pluginId: 'a', text: 'A', at: now, fn: () => {}, cyc: cyclic }, { pluginId: 'b', text: 'B' }],
    listSectionActions: () => [
      { pluginId: 'a', target: 'hdr', id: '1' },
      { pluginId: 'a', target: 'ftr', id: '2' },
      { pluginId: 'b', target: 'hdr', id: '3' },
    ],
    listSettingsPages: () => [{ pluginId: 'a', pageId: 'p1' }],
    openSettingsPage: () => null,
    listHostActions: () => [{ pluginId: 'a', actionId: 'cmd1' }],
    getErrors: () => [{ pluginId: 'a', message: 'e1' }, { pluginId: 'b', message: 'e2' }],
    pushUpdateStatus: (msg) => { capturedUpdate = msg; return true; },
  };
  const h = createKernelTestHarness(stubKernel, 'valid-token-0123456789');
  const st = h.getStatusItems({ pluginId: 'a' });
  assert.equal(st.length, 1);
  assert.equal(st[0].at, '2026-12-26T00:00:00.000Z');
  assert.equal(st[0].fn, null);
  assert.equal(st[0].cyc.self, null);
  assert.throws(() => { st[0].text = 'mut'; }, TypeError);

  assert.equal(h.getSectionActions({ pluginId: 'a', target: 'hdr' }).length, 1);
  assert.equal(h.getSettingsPages({ pluginId: 'a' }).length, 1);
  assert.deepEqual(h.openSettingsPage('a', 'p1'), { ok: false, reason: 'ERR_SETTINGS_PAGE_OPEN_FAILED', overlayId: null });
  assert.equal(h.getCommands({ pluginId: 'a' }).length, 1);
  assert.equal(h.getErrors({ pluginId: 'b' }).length, 1);
  assert.equal(h.emitUpdateStatus('a', { available: true, ['__proto__']: { x: 1 } }), true);
  assert.equal(capturedUpdate.state.plugins.a.pluginId, 'a');
  assert.equal(Object.hasOwn(capturedUpdate.state.plugins.a, '__proto__'), false);
  assert.throws(() => h.getToasts(), /ERR_TEST_HARNESS_METHOD_UNAVAILABLE:getToasts/);
}));
