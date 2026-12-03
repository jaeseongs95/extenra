'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { loadVerifiedMainHookModule } = require('../../src/runtime/main/trust-verifier');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_err) {}
}

// ============================================================================
// TC-V397-01: loopback-port-allocator catches EACCES in all lstat/ancestor paths
// ============================================================================
test('TC-V397-01: loopback-port-allocator fails closed and compensates memory/disk when lstatSync throws EACCES', async () => {
  const root = makeTmpDir('extenra-v397-alloc-');
  const origLstat = fs.lstatSync;
  try {
    const allocator = createLoopbackPortAllocator({
      hostDataDir: root,
      minPort: 49200,
      maxPort: 49220,
      probePortFn: async () => true,
    });
    const binding = {
      pluginId: 'eacces-plug',
      allowLoopback: true,
      localLoopback: ['api'],
    };

    // Fail lstatSync on port-leases/<plugin>.json during readExistingRegularUtf8 / persistSnapshot
    const targetLeaseFile = path.join(root, 'port-leases', 'eacces-plug.json').toLowerCase();
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === targetLeaseFile) {
        const err = new Error('EACCES simulated');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    };

    const allocRes = await allocator.allocateForPlugin(binding, 'api');
    assert.equal(allocRes.ok, false, 'allocateForPlugin must fail closed on EACCES');
    assert.equal(allocator.getStatus().leaseCount, 0, 'in-memory lease must be rolled back');
    assert.equal(
      fs.existsSync(path.join(root, 'port-allocations.json')),
      false,
      'port-allocations.json must be compensated/removed on lease persistence failure'
    );

    // Also test reconcile() when allocationsFilePath lstatSync throws EACCES on empty clear path
    fs.lstatSync = origLstat;
    const allocPath = path.join(root, 'port-allocations.json');
    fs.writeFileSync(allocPath, '{"allocations":{}}\n', 'utf8');
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === allocPath.toLowerCase()) {
        const err = new Error('EACCES alloc stat');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    };
    const recRes = await allocator.reconcileActiveAddons([]);
    assert.equal(recRes.ok, false);
    assert.equal(recRes.reason, 'ERR_PORT_ALLOC_STAT_FAILED');
    allocator.dispose();
  } finally {
    fs.lstatSync = origLstat;
    rmSafe(root);
  }
});

// ============================================================================
// TC-V397-02: loadVerifiedMainHookModule blocks UNC, junction, and file symlink BEFORE fs.realpathSync
// ============================================================================
test('TC-V397-02: loadVerifiedMainHookModule validates entryPath before fs.realpathSync', async (t) => {
  const root = makeTmpDir('extenra-v397-mh-');
  const outside = makeTmpDir('extenra-v397-mh-out-');
  const origRealpath = fs.realpathSync;
  try {
    const pluginDir = path.join(root, 'mh-plug');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'hook.js'), 'module.exports = { ok: true };\n', 'utf8');
    fs.writeFileSync(path.join(outside, 'evil.js'), 'module.exports = { evil: true };\n', 'utf8');

    const manifest = {
      schemaVersion: 3,
      pluginId: 'mh-plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['mainHook'],
      entry: { mainHookScript: 'hook.js' },
    };

    // 1. UNC & mixed-slash UNC must never reach fs.realpathSync
    const seenRealpathArgs = [];
    fs.realpathSync = (p, ...rest) => {
      seenRealpathArgs.push(String(p));
      return origRealpath.call(fs, p, ...rest);
    };
    for (const unc of ['\\\\evil-smb.example\\share\\hook.js', '\\/evil-smb.example/share/hook.js', '//evil-smb.example/share/hook.js']) {
      seenRealpathArgs.length = 0;
      const res = loadVerifiedMainHookModule(unc, pluginDir, manifest, null, { strictTrustPolicy: false });
      assert.equal(res.ok, false, `UNC must be rejected: ${unc}`);
      assert.equal(res.reason, 'ERR_MAIN_HOOK_UNSAFE_PATH');
      assert.equal(
        seenRealpathArgs.some((arg) => arg.includes('evil-smb.example')),
        false,
        `fs.realpathSync must never be called on UNC path: ${unc}`
      );
    }

    // 2. Junction ancestor must be rejected before fs.realpathSync
    const juncDir = path.join(root, 'junc-entry');
    fs.symlinkSync(outside, juncDir, LINK_DIR_TYPE);
    const juncEntry = path.join(juncDir, 'evil.js');
    seenRealpathArgs.length = 0;
    const juncRes = loadVerifiedMainHookModule(juncEntry, pluginDir, manifest, null, { strictTrustPolicy: false });
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN');
    assert.equal(
      seenRealpathArgs.some((arg) => arg.includes('junc-entry')),
      false,
      'fs.realpathSync must not be called on junctioned entryPath'
    );

    // 3. File symlink entry in isolated subtest with explicit EPERM skip
    await t.test('file symlink entryPath rejected before fs.realpathSync', (sub) => {
      const symEntry = path.join(root, 'sym-hook.js');
      try {
        fs.symlinkSync(path.join(outside, 'evil.js'), symEntry, 'file');
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          sub.skip(`File symlink creation requires elevated privilege on this platform (${err.code})`);
          return;
        }
        throw err;
      }
      seenRealpathArgs.length = 0;
      const symRes = loadVerifiedMainHookModule(symEntry, pluginDir, manifest, null, { strictTrustPolicy: false });
      assert.equal(symRes.ok, false);
      assert.equal(symRes.reason, 'ERR_MAIN_HOOK_SYMLINK_FORBIDDEN');
      assert.equal(
        seenRealpathArgs.some((arg) => arg.includes('sym-hook.js')),
        false,
        'fs.realpathSync must not be called on file symlink entryPath'
      );
    });
  } finally {
    fs.realpathSync = origRealpath;
    rmSafe(root);
    rmSafe(outside);
  }
});

// ============================================================================
// TC-V397-03: renderer-injector removes fs.existsSync pre-check; UNC & dangling symlink fail closed
// ============================================================================
test('TC-V397-03: renderer-injector avoids fs.existsSync pre-check and rejects UNC and dangling symlink as FAILED/RENDERER_TRUST_REJECTED', async (t) => {
  const root = makeTmpDir('extenra-v397-inj-');
  const origExists = fs.existsSync;
  try {
    const injectorSrc = fs.readFileSync(
      path.join(__dirname, '..', '..', 'src', 'runtime', 'main', 'renderer-injector.js'),
      'utf8'
    );
    assert.equal(injectorSrc.includes('fs.existsSync(scriptPath)'), false, 'renderer-injector must not call fs.existsSync(scriptPath)');

    const existsCalls = [];
    fs.existsSync = (p) => {
      existsCalls.push(String(p));
      return origExists.call(fs, p);
    };

    const runInjectCheck = async (pluginId, scriptPath) => {
      const diags = [];
      const lifecycleStates = new Map();
      const inj = createRendererInjector({
        worldId: 998,
        originResolver: {
          isSessionAllowed: () => true,
          isAllowedUrl: () => true,
          getState: () => ({ docGenId: 1, pinnedUrl: 'https://app.example.com/', activeNonce: '0123456789abcdef0123' }),
          rotateGeneration: (_id, u) => ({ docGenId: 1, pinnedUrl: u, activeNonce: '0123456789abcdef0123' }),
          clearWebContents: () => {},
        },
        kernelBundleSource: () => '/*kernel*/',
        planProvider: () => ({
          active: [
            {
              pluginId,
              manifest: { pluginId, version: '1.0.0', trustLevel: 'restricted', capabilities: ['renderer'] },
              resolvedEntries: { rendererScript: scriptPath },
            },
          ],
        }),
        policyProvider: () => ({ schemaVersion: 1, approved: {} }),
        lifecycleStates,
        recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
      });
      const wc = {
        id: 701,
        on() {},
        once() {},
        isDestroyed: () => false,
        getURL: () => 'https://app.example.com/',
        executeJavaScriptInIsolatedWorld: async () => ({ ok: true }),
      };
      inj.attachWebContents(wc);
      await inj.scheduleSync(wc);
      return { diags, states: Object.fromEntries(lifecycleStates.entries()) };
    };

    const uncPath = '\\\\evil-smb.example\\share\\renderer.js';
    const uncOut = await runInjectCheck('p-unc', uncPath);
    assert.equal(
      existsCalls.some((p) => p.includes('evil-smb.example')),
      false,
      'fs.existsSync must never be invoked on UNC rendererScript path'
    );
    assert.equal(uncOut.states['p-unc'], 'FAILED');
    assert.ok(uncOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));

    // Junction pointing to nonexistent directory (dangling directory junction)
    const juncDir = path.join(root, 'dangling-junc-dir');
    const missingTarget = path.join(root, 'does-not-exist-dir');
    fs.mkdirSync(missingTarget, { recursive: true });
    fs.symlinkSync(missingTarget, juncDir, LINK_DIR_TYPE);
    fs.rmSync(missingTarget, { recursive: true, force: true });
    const juncOut = await runInjectCheck('p-junc', path.join(juncDir, 'renderer.js'));
    assert.equal(juncOut.states['p-junc'], 'FAILED');
    assert.ok(juncOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));

    // Dangling file symlink in isolated subtest with explicit EPERM skip
    await t.test('dangling file symlink fails closed as FAILED/RENDERER_TRUST_REJECTED', async (sub) => {
      const danglingFile = path.join(root, 'dangling-renderer.js');
      try {
        fs.symlinkSync(path.join(root, 'nonexistent-target.js'), danglingFile, 'file');
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          sub.skip(`File symlink creation requires elevated privilege on this platform (${err.code})`);
          return;
        }
        throw err;
      }
      const symOut = await runInjectCheck('p-dangling', danglingFile);
      assert.equal(symOut.states['p-dangling'], 'FAILED');
      assert.ok(symOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));
    });
  } finally {
    fs.existsSync = origExists;
    rmSafe(root);
  }
});

// ============================================================================
// TC-V397-04: section-action-registry pushSafe immune to Object.prototype.get/set & ['0'] pollution
// ============================================================================
test('TC-V397-04: section-action-registry pushSafe uses null-prototype descriptor immune to Object.prototype.get/set pollution', () => {
  const safeAppend = (arr, item) => {
    Object.defineProperty(
      arr,
      arr.length,
      Object.assign(Object.create(null), { value: item, writable: true, enumerable: true, configurable: true })
    );
  };
  const fakeHostEl = {
    nodeType: 1,
    isConnected: true,
    children: [],
    matches: () => false,
    getAttribute: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    appendChild(child) {
      safeAppend(this.children, child);
      child.parentNode = this;
      return child;
    },
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx >= 0) this.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
  };
  let moCallback = null;
  class FakeMO {
    constructor(cb) {
      moCallback = cb;
    }
    observe() {}
    disconnect() {}
  }
  const fakeDoc = {
    head: fakeHostEl,
    body: fakeHostEl,
    documentElement: fakeHostEl,
    querySelector: (sel) => (sel === '.sec-root' ? fakeHostEl : null),
    querySelectorAll: (sel) => (sel === '.sec-root' ? [fakeHostEl] : []),
    createElement(tag) {
      const attrs = new Map();
      return {
        nodeType: 1,
        tagName: tag.toUpperCase(),
        isConnected: true,
        style: {},
        children: [],
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        hasAttribute(k) { return attrs.has(k); },
        matches: () => false,
        addEventListener() {},
        removeEventListener() {},
        appendChild(c) { safeAppend(this.children, c); c.parentNode = this; return c; },
        removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); return c; },
        querySelector: () => null,
        querySelectorAll: () => [],
      };
    },
  };
  const fakeWin = {
    MutationObserver: FakeMO,
    setTimeout: () => 1,
    clearTimeout: () => {},
  };

  const reg = createSectionActionRegistry(fakeDoc, fakeWin, {
    uiSectionTargets: {
      'settings.general': {
        rootSelectors: ['.sec-root'],
        excludeSelectors: ['[data-ignore="1"]'],
      },
    },
  });

  let proto0Hits = 0;
  const makeNullDesc = (props) => Object.assign(Object.create(null), props);
  try {
    Object.defineProperty(
      Object.prototype,
      'get',
      makeNullDesc({ value: () => 'polluted-get', configurable: true, writable: true })
    );
    Object.defineProperty(
      Object.prototype,
      'set',
      makeNullDesc({ value: () => 'polluted-set', configurable: true, writable: true })
    );
    Object.defineProperty(
      Object.prototype,
      '0',
      makeNullDesc({
        configurable: true,
        get() { return undefined; },
        set() { proto0Hits += 1; },
      })
    );
    const handle = reg.registerSectionAction('p-safe', {
      id: 'act-1',
      target: 'settings.general',
      label: 'Run',
      onClick() {},
    });
    assert.ok(handle);
    const list = reg.listSectionActions();
    assert.equal(list.length, 1);
    assert.equal(list[0].id, 'act-1');
    assert.equal(typeof moCallback, 'function');
    moCallback([{ type: 'childList', target: fakeHostEl, addedNodes: [fakeHostEl], removedNodes: [] }]);
    assert.equal(proto0Hits, 0, 'Object.prototype["0"] setter must not be triggered');
    reg.dispose();
  } finally {
    delete Object.prototype.get;
    delete Object.prototype.set;
    delete Object.prototype['0'];
  }
});

// ============================================================================
// TC-V397-05: SDK scanner Acorn & fallback parity (TryStatement, arrows, methods, ASI, compound, String.fromCodePoint, scope isolation)
// ============================================================================
test('TC-V397-05: SDK scanner blocks TryStatement/arrow/method/ASI/compound/ternary/String.fromCodePoint bypasses and avoids minified scope false positives', () => {
  const dangerousVectors = [
    'let k = "eval"; try { maybeThrow(); k = "safe"; } catch {} globalThis[k]("1");',
    'let R = Reflect; try { maybeThrow(); R = null; } catch {} const { apply } = R;',
    'let k = "eval"; const fn = () => (k = "safe"); globalThis[k]("1");',
    'let k = "eval"; const fn = x => { k = "safe"; }; globalThis[k]("1");',
    'let k = "eval"; const obj = { reset() { k = "safe"; } }; globalThis[k]("1");',
    'let k = "eval"; class C { reset() { k = "safe"; } } globalThis[k]("1");',
    'let k = "ev"\nk += "al"\nglobalThis[k]("1")',
    'let k = ""\nk ||= "innerHTML"\nel[k] = x',
    'let k = null\nk ??= "eval"\nglobalThis[k]("1")',
    'let k = cond ? "eval" : "safe"\nglobalThis[k]("1")',
    'let k = fallback || "innerHTML"\nel[k] = x',
    'globalThis[String.fromCodePoint?.(101, 118, 97, 108)]("1");',
    'globalThis[String.fromCharCode?.(101, 118, 97, 108)]("1");',
    'globalThis[["ev", "al"]["join"]("")]("1");',
    'const R = Reflect\nconst { apply } = R\napply(fn, null, [])',
    'globalThis[globalThis.String.fromCodePoint(101, 118, 97, 108)]("1");',
    'globalThis[window.String.fromCharCode(101, 118, 97, 108)]("1");',
    'globalThis[self["String"]["fromCodePoint"]?.(101, 118, 97, 108)]("1");',
    'function bad() { const s = "alert(1)"; setTimeout(s, 10); }',
    'const s = "alert(1)"; const fn = () => setTimeout(s, 10);',
    'function run(R = Reflect) { const { apply } = R; apply(fn, null, []); }',
    'let k = "inner"; el[k += "HTML"] = x;',
  ];
  for (const code of dangerousVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must block: ${code}`);
    assert.equal(scanUnsafeSinksAst(code, { forceFallback: true }).ok, false, `Fallback lexer must block: ${code}`);
  }

  // Minified esbuild-style scope isolation & parameter shadowing must NOT produce false positives
  const benignMinifiedVectors = [
    'function a() { const n = "hello"; } const b = (n, r) => t.setTimeout(n, r);',
    'const n = "hello"; function b(n, r) { return t.setInterval(n, r); }',
    'const n = "hello"; const b = ({ n }, [r]) => t.setTimeout(n, r);',
    'const n = "hello"; try { run(); } catch (n) { t.setTimeout(n, 10); }',
    'const banned = new Set(["__proto__", "prototype", "constructor"]);',
    'let f = "alert(1)"; f = getCallback(); setTimeout(f, 10);',
  ];
  for (const code of benignMinifiedVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
    assert.equal(scanUnsafeSinksAst(code, { forceFallback: true }).ok, true, `Fallback lexer false positive: ${code}`);
  }
});

// ============================================================================
// TC-V397-06: placement-engine surface-center re-converges on height growth without bottom overflow
// ============================================================================
test('TC-V397-06: placement-engine surface-center keeps dialogBottom <= safeBottom - margin after content growth', () => {
  const fakeWin = { innerWidth: 390, innerHeight: 844, visualViewport: { height: 844 } };
  const fakeDoc = {};
  const engine = createPlacementEngine(fakeDoc, fakeWin, {
    surfaceGeometry: {
      getSurfaceBounds: () => ({
        surfaceId: 'conversation',
        left: 0,
        top: 64.4,
        right: 390,
        bottom: 85.4,
        width: 390,
        height: 21,
        centerX: 195,
        centerY: 74.9,
        viewport: { width: 390, height: 844 },
      }),
    },
  });

  // Simulate modal whose height grows from 756 to 763 after applyPlacementStyles
  let calls = 0;
  const applied = {};
  const fakeEl = {
    style: {
      setProperty(k, v) { applied[k] = v; },
    },
    setAttribute() {},
    getBoundingClientRect() {
      calls += 1;
      const top = Number.parseFloat(fakeEl.style.top) || 0;
      const h = calls === 1 ? 756 : 763;
      return { width: 374, height: h, top, bottom: top + h };
    },
  };
  const tracker = engine.trackElementPlacement(fakeEl, { zone: 'surface-center', width: 516 });
  const finalTop = Number.parseFloat(fakeEl.style.top);
  const finalMaxH = Number.parseFloat(fakeEl.style.maxHeight);
  assert.ok(finalTop >= 72, `finalTop (${finalTop}) must clear top bound`);
  assert.ok(finalTop + 763 <= 844 - 8, `finalBottom (${finalTop + 763}) must stay <= 836`);
  assert.ok(finalTop + finalMaxH <= 844 - 8, `top + maxHeight (${finalTop + finalMaxH}) must stay <= 836`);
  tracker.dispose();
});
