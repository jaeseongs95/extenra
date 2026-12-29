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
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createHostAdminService, resolveBuildRemoteCommand } = require('../../src/runtime/main/host-admin-service');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

// ============================================================================
// TC-V397-01: loopback-port-allocator catches EACCES/EBUSY across all 4 lstat/ancestor/read paths
//             and preserves existing port-allocations.json on pre-snapshot read failure
// ============================================================================
test('TC-V397-01: loopback-port-allocator fails closed, preserves existing allocations, and compensates across all 4 stat/read paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0105', async () => {
  const root = makeTmpDir('extenra-v397-alloc-');
  const origLstat = fs.promises.lstat;
  const origReadFile = fs.readFileSync;
  const origOpen = fs.promises.open;
  let nextPort = 49200;
  const probePortFn = async (port) => ({ ok: true, port: port || (nextPort += 1) });
  let allocator = null;
  try {
    allocator = createLoopbackPortAllocator({
      hostDataDir: root,
      pluginsRootDir: path.join(root, 'plugins'),
      probePortFn,
    });
    const binding1 = { pluginId: 'eacces-p1', allowLoopback: true, localLoopback: ['api'] };
    const binding2 = { pluginId: 'eacces-p2', allowLoopback: true, localLoopback: ['api'] };
    const allocPath = path.join(root, 'port-allocations.json');
    const portLeasesDir = path.join(root, 'port-leases');
    const p1LeasePath = path.join(portLeasesDir, 'eacces-p1.json');
    const p2LeasePath = path.join(portLeasesDir, 'eacces-p2.json');

    // (1a) First allocation when no prior port-allocations.json exists: lstat EACCES on lease file
    //      must fail closed with ERR_PORT_LEASE_READ_FAILED:EACCES and remove the newly written allocations file
    fs.promises.lstat = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === p1LeasePath.toLowerCase()) {
        const err = new Error('EACCES simulated on initial lease stat');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs.promises, p, ...rest);
    };
    const initFail = await allocator.allocateForPlugin(binding1, 'api');
    assert.equal(initFail.ok, false, 'initial allocateForPlugin must fail closed on lease lstat EACCES');
    assert.equal(initFail.reason, 'ERR_PORT_LEASE_READ_FAILED:EACCES');
    assert.equal(allocator.getStatus().leaseCount, 0, 'in-memory lease must be rolled back');
    assert.equal(fs.existsSync(allocPath), false, 'newly created port-allocations.json must be unlinked on failure');
    fs.promises.lstat = origLstat;

    // Establish valid p1 allocation on disk
    const r1 = await allocator.allocateForPlugin(binding1, 'api');
    assert.equal(r1.ok, true);
    assert.equal(allocator.getStatus().leaseCount, 1);
    assert.equal(fs.existsSync(allocPath), true);
    const savedAllocRaw = origReadFile.call(fs, allocPath, 'utf8');

    // (1b) Pre-snapshot read EBUSY on existing port-allocations.json during p2 allocation
    //      must fail closed BEFORE writing and MUST NOT delete existing port-allocations.json
    fs.promises.open = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === allocPath.toLowerCase()) {
        const err = new Error('EBUSY simulated on pre-snapshot read');
        err.code = 'EBUSY';
        throw err;
      }
      return origOpen.call(fs.promises, p, ...rest);
    };
    const r2Busy = await allocator.allocateForPlugin(binding2, 'api');
    fs.promises.open = origOpen;
    assert.equal(r2Busy.ok, false, 'allocateForPlugin must fail closed on pre-snapshot read EBUSY');
    assert.equal(r2Busy.reason, 'ERR_PORT_ALLOC_READ_FAILED:EBUSY');
    assert.equal(allocator.getStatus().leaseCount, 1, 'p1 lease must remain in memory');
    assert.equal(fs.existsSync(allocPath), true, 'existing port-allocations.json must NOT be deleted');
    assert.equal(origReadFile.call(fs, allocPath, 'utf8'), savedAllocRaw, 'existing port-allocations.json content must be intact');

    // (1c) lstat EACCES on p2 lease file in readExistingRegularUtf8Async while p1 exists
    //      must restore p1 port-allocations.json and roll back p2 in memory
    fs.promises.lstat = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === p2LeasePath.toLowerCase()) {
        const err = new Error('EACCES simulated on p2 lease stat');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs.promises, p, ...rest);
    };
    const r2Stat = await allocator.allocateForPlugin(binding2, 'api');
    fs.promises.lstat = origLstat;
    assert.equal(r2Stat.ok, false);
    assert.equal(r2Stat.reason, 'ERR_PORT_LEASE_READ_FAILED:EACCES');
    assert.equal(allocator.getStatus().leaseCount, 1);
    assert.equal(origReadFile.call(fs, allocPath, 'utf8'), savedAllocRaw);
    assert.equal(fs.existsSync(p2LeasePath), false);

    // (2) removeStaleLeaseFilesAsync: lstat EACCES on port-leases dir during stale-file sweep
    //     must fail closed, restore port-allocations.json, keep p1 lease file & in-memory lease intact (REG/REG)
    let portLeasesStatCalls = 0;
    fs.promises.lstat = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === portLeasesDir.toLowerCase()) {
        portLeasesStatCalls += 1;
        // 1st call is inside persistSnapshotAsync pre-check; 2nd call is inside removeStaleLeaseFilesAsync
        if (portLeasesStatCalls >= 2) {
          const err = new Error('EACCES simulated in removeStaleLeaseFilesAsync');
          err.code = 'EACCES';
          throw err;
        }
      }
      return origLstat.call(fs.promises, p, ...rest);
    };
    const relAll = await allocator.releaseAllForPlugin('eacces-p1');
    fs.promises.lstat = origLstat;
    assert.ok(portLeasesStatCalls >= 2, 'test must exercise removeStaleLeaseFilesAsync lstat path');
    assert.equal(relAll.ok, false, 'removeStaleLeaseFilesAsync EACCES must fail closed');
    assert.equal(relAll.reason, 'ERR_PORT_LEASE_REMOVE_FAILED:EACCES');
    assert.equal(allocator.getStatus().leaseCount, 1, 'in-memory lease must roll back on stale lease purge failure');
    assert.equal(
      origReadFile.call(fs, allocPath, 'utf8'),
      savedAllocRaw,
      'port-allocations.json must be restored on stale lease purge failure'
    );
    assert.equal(fs.existsSync(p1LeasePath), true, 'p1 lease file must remain intact on rollback');

    // Clean release once EACCES clears must remove both in-memory lease and stale lease file
    const cleanRelAll = await allocator.releaseAllForPlugin('eacces-p1');
    assert.equal(cleanRelAll.ok, true);
    assert.equal(allocator.getStatus().leaseCount, 0);
    assert.equal(fs.existsSync(p1LeasePath), false);

    // (3) isTrustedAddonEligibleAsync: ancestor lstat EACCES on trusted mainHook pluginDir
    //     must fail closed (addon denied, no unhandled exception from reconcileActiveAddons)
    const pluginDir = path.join(root, 'plugins', 'mh-eacces');
    const hookFile = path.join(pluginDir, 'hook.js');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(hookFile, 'module.exports = {};\n', 'utf8');
    let ancestorChecked = false;
    fs.promises.lstat = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === path.join(root, 'plugins').toLowerCase()) {
        ancestorChecked = true;
        const err = new Error('EACCES simulated on pluginDir ancestor');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs.promises, p, ...rest);
    };
    const eligRec = await allocator.reconcileActiveAddons(
      [
        {
          pluginId: 'mh-eacces',
          manifest: {
            pluginId: 'mh-eacces',
            trustLevel: 'trusted',
            capabilities: ['mainHook'],
            permissions: { net: { localLoopback: ['api'] } },
          },
          resolvedEntries: { pluginDir, mainHookScript: hookFile },
        },
      ],
      { approved: { 'mh-eacces': { trustLevel: 'trusted', mainHookBundleSha256: 'a'.repeat(64) } } },
      { strictTrustPolicy: true }
    );
    fs.promises.lstat = origLstat;
    assert.equal(ancestorChecked, true, 'test must exercise isTrustedAddonEligible ancestor check');
    assert.equal(eligRec.ok, true);
    assert.equal(eligRec.leaseCount, 0, 'trusted addon whose ancestor lstat fails EACCES must fail closed');

    // (4) reconcileActiveAddons: allocationsFilePath async lstat throws EACCES on empty clear path
    fs.writeFileSync(allocPath, '{"allocations":{}}\n', 'utf8');
    const origLstatAsync = fs.promises.lstat;
    fs.promises.lstat = async (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === allocPath.toLowerCase()) {
        const err = new Error('EACCES alloc stat');
        err.code = 'EACCES';
        throw err;
      }
      return origLstatAsync.call(fs.promises, p, ...rest);
    };
    let recRes;
    try {
      recRes = await allocator.reconcileActiveAddons([]);
    } finally {
      fs.promises.lstat = origLstatAsync;
    }
    assert.equal(recRes.ok, false);
    assert.equal(recRes.reason, 'ERR_PORT_ALLOC_STAT_FAILED');

    // (5) Non-regular directory at port-allocations.json path must fail closed without unlinking
    fs.rmSync(allocPath, { force: true });
    fs.mkdirSync(allocPath, { recursive: true });
    const dirRes = await allocator.allocateForPlugin(binding2, 'api');
    assert.equal(dirRes.ok, false);
    assert.equal(dirRes.reason, 'ERR_PORT_ALLOC_NON_REGULAR_OR_SYMLINK');
    assert.equal(allocator.getStatus().leaseCount, 0);
    assert.equal(fs.lstatSync(allocPath).isDirectory(), true);
  } finally {
    fs.promises.lstat = origLstat;
    fs.promises.open = origOpen;
    if (allocator) await allocator.dispose();
    rmSafe(root);
  }
}));

// ============================================================================
// TC-V397-02: loadVerifiedMainHookModule blocks UNC, junction, and file symlink BEFORE fs.realpathSync
// ============================================================================
test('TC-V397-02: loadVerifiedMainHookModule validates entryPath before fs.realpathSync', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0106', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0189'], async (t) => {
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
}));

// ============================================================================
// TC-V397-03: renderer-injector removes fs.existsSync pre-check; UNC & dangling symlink fail closed
// ============================================================================
test('TC-V397-03: renderer-injector avoids fs.existsSync pre-check and rejects UNC and dangling symlink as FAILED/RENDERER_TRUST_REJECTED', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0107', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0190'], async (t) => {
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

    const runInjectCheck = async (pluginId, pluginRootDir, bundleRootDir) => {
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
              manifest: {
                schemaVersion: 4,
                pluginId,
                version: '1.0.0',
                trustLevel: 'restricted',
                capabilities: ['renderer'],
                entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
              },
              resolvedEntries: { pluginRootDir, rendererBundleRoot: bundleRootDir },
            },
          ],
        }),
        policyProvider: () => ({ schemaVersion: 2, approved: {} }),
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

    const uncRoot = '\\\\evil-smb.example\\share\\p-unc';
    const uncOut = await runInjectCheck('p-unc', uncRoot, path.join(uncRoot, 'src'));
    assert.equal(
      existsCalls.some((p) => p.includes('evil-smb.example')),
      false,
      'fs.existsSync must never be invoked on UNC renderer bundle path'
    );
    assert.equal(uncOut.states['p-unc'], 'FAILED');
    assert.ok(uncOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));

    // Junction pointing to nonexistent directory (dangling directory junction)
    const juncDir = path.join(root, 'dangling-junc-dir');
    const missingTarget = path.join(root, 'does-not-exist-dir');
    fs.mkdirSync(missingTarget, { recursive: true });
    fs.symlinkSync(missingTarget, juncDir, LINK_DIR_TYPE);
    fs.rmSync(missingTarget, { recursive: true, force: true });
    const juncOut = await runInjectCheck('p-junc', juncDir, path.join(juncDir, 'src'));
    assert.equal(juncOut.states['p-junc'], 'FAILED');
    assert.ok(juncOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));

    // Dangling file symlink in isolated subtest with explicit EPERM skip
    await t.test('dangling file symlink fails closed as FAILED/RENDERER_TRUST_REJECTED', async (sub) => {
      const danglingPlugDir = path.join(root, 'p-dangling');
      const danglingSrcDir = path.join(danglingPlugDir, 'src');
      fs.mkdirSync(danglingSrcDir, { recursive: true });
      const danglingFile = path.join(danglingSrcDir, 'index.js');
      try {
        fs.symlinkSync(path.join(root, 'nonexistent-target.js'), danglingFile, 'file');
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          sub.skip(`File symlink creation requires elevated privilege on this platform (${err.code})`);
          return;
        }
        throw err;
      }
      const symOut = await runInjectCheck('p-dangling', danglingPlugDir, danglingSrcDir);
      assert.equal(symOut.states['p-dangling'], 'FAILED');
      assert.ok(symOut.diags.some((d) => d.code === 'RENDERER_TRUST_REJECTED'));
    });
  } finally {
    fs.existsSync = origExists;
    rmSafe(root);
  }
}));

// ============================================================================
// TC-V397-04: section-action-registry pushSafe immune to Object.prototype.get/set & ['0'] pollution
// ============================================================================
test('TC-V397-04: section-action-registry pushSafe uses null-prototype descriptor immune to Object.prototype.get/set pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0108', () => {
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
}));

// ============================================================================
// TC-V397-05: SDK scanner Acorn & fallback parity (TryStatement, arrows, methods, ASI, compound, String.fromCodePoint, scope isolation)
// ============================================================================
test('TC-V397-05: SDK scanner blocks TryStatement/arrow/method/ASI/compound/ternary/String.fromCodePoint bypasses and avoids minified scope false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0109', () => {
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
    // Loop-carried reassignment, destructuring, for-of, for-in (REG)
    'let k = "safe"; for (const x of [1, 2]) { el[k] = y; k = "innerHTML"; }',
    'let k = "safe"; while (cond) { el[k] = y; k = "innerHTML"; }',
    'let k = "safe"; for (let i = 0; i < 2; i++) { el[k] = y; k = "innerHTML"; }',
    'for (let k = "safe"; cond; k = "innerHTML") { el[k] = y; }',
    'let k = "safe"; do { el[k] = y; k = "innerHTML"; } while (cond);',
    'let k; [k] = ["innerHTML"]; el[k] = x;',
    'let k; ({ k } = { k: "innerHTML" }); el[k] = x;',
    'let k; ({ a: k } = { a: "innerHTML" }); el[k] = x;',
    'let k; for (k of ["innerHTML"]) { el[k] = x; }',
    'for (const k of ["safe", "innerHTML"]) { el[k] = x; }',
    'let k; for (k in { innerHTML: 1 }) { el[k] = x; }',
    'for (const k in { innerHTML: 1 }) { el[k] = x; }',
    'for (const [k] of [["innerHTML"]]) { el[k] = x; }',
    // String.fromCodePoint/fromCharCode/raw & Reflect aliases (REG)
    'const f = String.fromCodePoint; el[f(105, 110, 110, 101, 114, 72, 84, 77, 76)] = x;',
    'const { fromCodePoint: f } = String; el[f(105, 110, 110, 101, 114, 72, 84, 77, 76)] = x;',
    'const { String: { fromCodePoint: f } } = globalThis; el[f(105, 110, 110, 101, 114, 72, 84, 77, 76)] = x;',
    'el[String.fromCodePoint.call(null, 105, 110, 110, 101, 114, 72, 84, 77, 76)] = x;',
    'el[String.fromCodePoint.apply(null, [105, 110, 110, 101, 114, 72, 84, 77, 76])] = x;',
    'el[String.fromCharCode(...[105, 110, 110, 101, 114, 72, 84, 77, 76])] = x;',
    'el[String.raw`innerHTML`] = x;',
    'const r = String.raw; el[r`inner${"HTML"}`] = x;',
    'const s = Reflect.set; s(el, "innerHTML", x);',
    'const R = Reflect; const s = R.set; s(el, "innerHTML", x);',
    'const { Reflect: R } = globalThis; R.set(el, "innerHTML", x);',
    'const [R] = [Reflect]; R.set(el, "innerHTML", x);',
    'const s = Reflect.set; s.call(null, el, "innerHTML", x);',
    'const s = Reflect.set; s.apply(null, [el, "innerHTML", x]);',
    'Reflect.set.call(null, el, "innerHTML", x);',
    // Block-scope let/const/class/for shadowing isolation (REG)
    'let k = "innerHTML"; { let k = "textContent"; } el[k] = x;',
    'const k = "eval"; { const k = "x"; } globalThis[k]("1");',
    'let k = "innerHTML"; for (const k of []) {} el[k] = x;',
    'let k = "innerHTML"; for (let k = "safe"; false;) {} el[k] = x;',
    'let k = "innerHTML"; { class k {} } el[k] = x;',
    'let k = "innerHTML"; switch (v) { case 1: { const k = "safe"; break; } } el[k] = x;',
    // Hoisted / closure forward-declared outer bindings (REG)
    'function g(el, x) { el[k] = x; } const k = "innerHTML"; g(document.body, p);',
    'function g(el, x) { el[k] = x; } let k = "innerHTML"; g(document.body, p);',
    'const g = (x) => { document.body[k] = x; }; const k = "innerHTML"; g(p);',
    'function outer() { function inner(el, x) { el[k] = x; } const k = "innerHTML"; inner(el, x); }',
  ];
  for (const code of dangerousVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must block: ${code}`);
  }

  // Minified esbuild-style scope isolation & parameter shadowing must NOT produce false positives
  const benignMinifiedVectors = [
    'function a() { const n = "hello"; } const b = (n, r) => t.setTimeout(n, r);',
    'const n = "hello"; function b(n, r) { return t.setInterval(n, r); }',
    'const n = "hello"; const b = ({ n }, [r]) => t.setTimeout(n, r);',
    'const n = "hello"; try { run(); } catch (n) { t.setTimeout(n, 10); }',
    'const banned = new Set(["__proto__", "prototype", "constructor"]);',
    'let f = "alert(1)"; f = getCallback(); setTimeout(f, 10);',
    'function b(el) { const k = getSafeKey(); el[k] = x; } const k = "innerHTML";',
    'for (const k in { textContent: 1 }) { el[k] = x; }',
  ];
  for (const code of benignMinifiedVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }
}));

// ============================================================================
// TC-V397-06: placement-engine surface-center re-converges on height growth without bottom overflow
// ============================================================================
test('TC-V397-06: placement-engine surface-center keeps dialogBottom <= safeBottom - margin after content growth', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0110', () => {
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
}));

// ============================================================================
// TC-V397-07: update-manager dispose() awaits in-flight scheduler ticks and blocks post-dispose writes (REG)
// ============================================================================
test('TC-V397-07: update-manager dispose() awaits in-flight tick and never re-creates deleted state files', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0111', async () => {
  const root = makeTmpDir('extenra-v397-um-dispose-');
  const hostDataDir = path.join(root, 'host-data');
  const addonsDir = path.join(hostDataDir, 'addons.d');
  const pluginsRootDir = path.join(hostDataDir, 'plugins');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });

  let resolveFetch = null;
  let fetchStarted = null;
  const fetchStartedPromise = new Promise((r) => {
    fetchStarted = r;
  });
  // Keep the Node event loop ref'd while waiting for update-manager's unref'd startupTimer
  const keepAliveTimer = setTimeout(() => {}, 10000);

  const mgr = createUpdateManager({
    hostVersion: '3.9.7',
    hostDataDir,
    addonsDir,
    pluginsRootDir,
    trustedSourcesPolicy: {
      trustedOwners: ['jaeseongs95'],
      autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyHost: false, autoApplyRestrictedPlugins: false },
    },
    fetchJson: async () => {
      if (fetchStarted) fetchStarted();
      return await new Promise((resolve) => {
        resolveFetch = () => resolve({ ok: true, status: 200, data: { tag_name: 'v3.9.8', assets: [] } });
      });
    },
    initialDelayMs: 5,
  });

  try {
    mgr.startScheduler();
    await fetchStartedPromise;

    let disposeSettled = false;
    const disposePromise = mgr.dispose().then(() => {
      disposeSettled = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(disposeSettled, false, 'dispose() must wait for in-flight scheduler tick');

    // Release delayed network response and await dispose completion
    resolveFetch();
    await disposePromise;
    assert.equal(disposeSettled, true);

    // Post-dispose writes & API calls must fail closed without touching disk
    rmSafe(root);
    assert.equal(fs.existsSync(root), false);
    const postCheck = await mgr.checkAllUpdates({ target: 'all' });
    assert.equal(postCheck.ok, false);
    assert.equal(postCheck.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const postHost = await mgr.applyHostUpdate();
    assert.equal(postHost.ok, false);
    assert.equal(postHost.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const postPlug = await mgr.applyPluginUpdate('demo-plug');
    assert.equal(postPlug.ok, false);
    assert.equal(postPlug.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const postRec = mgr.recordPluginSource('demo-plug', { source: { owner: 'jaeseongs95', repo: 'demo' } });
    assert.equal(postRec.ok, false);
    assert.equal(postRec.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    const postTs = mgr.updateTrustedSources({ trustedOwners: ['jaeseongs95'] });
    assert.equal(postTs.ok, false);
    assert.equal(postTs.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    assert.equal(fs.existsSync(root), false, 'deleted hostDataDir must NEVER be recreated after dispose()');

    // In-flight applyHostUpdate disposed mid-flight must settle cleanly and return ERR_UPDATE_MANAGER_DISPOSED
    const root2 = makeTmpDir('extenra-v397-um-host-');
    const hd2 = path.join(root2, 'hd');
    fs.mkdirSync(hd2, { recursive: true });
    fs.writeFileSync(path.join(hd2, 'addon-host-loader.js'), '// stub loader\n', 'utf8');
    let releaseHostFetch = null;
    let hostFetchStarted = null;
    let hostFetchEntered = false;
    const hostFetchPromise = new Promise((r) => {
      hostFetchStarted = r;
    });
    const mgr2 = createUpdateManager({
      hostVersion: '3.9.8',
      hostDataDir: hd2,
      addonsDir: path.join(root2, 'addons.d'),
      pluginsRootDir: path.join(root2, 'plugins'),
      trustedSourcesPolicy: { trustedOwners: ['jaeseongs95'], autoUpdate: { enabled: false, checkIntervalHours: 0 } },
      fetchJson: async () => {
        hostFetchEntered = true;
        if (hostFetchStarted) hostFetchStarted();
        return await new Promise((resolve) => {
          releaseHostFetch = () => resolve({ ok: true, status: 200, data: { tag_name: 'v3.9.9', assets: [] } });
        });
      },
      disableScheduler: true,
    });
    try {
      const hostOp = mgr2.applyHostUpdate();
      await Promise.race([hostFetchPromise, hostOp]);
      assert.equal(hostFetchEntered, true, 'applyHostUpdate must reach fetchJson before mid-flight dispose');
      const d2 = mgr2.dispose();
      releaseHostFetch();
      const [hostRes] = await Promise.all([hostOp, d2]);
      assert.equal(hostRes.ok, false);
      assert.equal(hostRes.reason, 'ERR_UPDATE_MANAGER_DISPOSED');
    } finally {
      if (releaseHostFetch) releaseHostFetch();
      await mgr2.dispose();
      rmSafe(root2);
    }
  } finally {
    clearTimeout(keepAliveTimer);
    if (resolveFetch) resolveFetch();
    await mgr.dispose();
    rmSafe(root);
  }
}));

// ============================================================================
// TC-V397-08: host-admin-service exposes cliMetaError on missing CLI entry,
//             discovers extenra PATH alias, and recovers immediately when host-cli.json is updated
// ============================================================================
test('TC-V397-08: host-admin-service reports cliMetaError, discovers extenra PATH alias, and recovers when host-cli.json is repaired', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0112', async () => {
  const root = makeTmpDir('extenra-v398-cli-meta-');
  const hostDataDir = path.join(root, 'host-data');
  const addonsDir = path.join(hostDataDir, 'addons.d');
  const pluginsRootDir = path.join(hostDataDir, 'plugins');
  const remoteDistDir = path.join(hostDataDir, 'remote-dist');
  const cliMetaPath = path.join(hostDataDir, 'host-cli.json');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });

  try {
    // 1. Missing host-cli.json -> ERR_HOST_CLI_META_MISSING & canRebuildInApp === false
    const svc = createHostAdminService({
      hostVersion: '3.9.8',
      addonsDir,
      pluginsRootDir,
      remoteDistDir,
      hostCliMetaPath: cliMetaPath,
      pathEnv: '',
      pathExtEnv: process.platform === 'win32' ? '.CMD;.EXE' : '',
    });
    const stNoMeta = svc.getState();
    assert.equal(stNoMeta.remoteBundle.canRebuildInApp, false);
    assert.equal(stNoMeta.remoteBundle.cliMetaError, 'ERR_HOST_CLI_META_MISSING');

    // 2. Stale host-cli.json pointing to deleted checkout -> ERR_HOST_CLI_ENTRY_MISSING
    const staleCli = path.join(root, 'deleted-clone', 'bin', 'addon-host.js');
    fs.writeFileSync(cliMetaPath, JSON.stringify({ schemaVersion: 2, cliEntryPath: staleCli }), 'utf8');
    const stStale = svc.getState();
    assert.equal(stStale.remoteBundle.canRebuildInApp, false);
    assert.equal(stStale.remoteBundle.cliMetaError, 'ERR_HOST_CLI_ENTRY_MISSING');

    // 3. Repair host-cli.json to existing CLI entry -> recovers immediately on next getState()
    const validCli = path.join(root, 'current-clone', 'bin', 'addon-host.js');
    fs.mkdirSync(path.dirname(validCli), { recursive: true });
    fs.writeFileSync(validCli, "'use strict';\n", 'utf8');
    fs.writeFileSync(cliMetaPath, JSON.stringify({ schemaVersion: 2, cliEntryPath: validCli }), 'utf8');
    const stRepaired = svc.getState();
    assert.equal(stRepaired.remoteBundle.canRebuildInApp, true);
    assert.equal(stRepaired.remoteBundle.cliMetaError, null);
    assert.equal(stRepaired.remoteBundle.buildCommandSource, 'cli-entry');

    // 4. PATH alias detection: `extenra` on PATH works when `addon-host` is absent
    const fakeBinDir = path.join(root, 'fake-bin');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    const extenraBinName = process.platform === 'win32' ? 'extenra.cmd' : 'extenra';
    const extenraBinPath = path.join(fakeBinDir, extenraBinName);
    const extenraJsEntry = path.join(fakeBinDir, 'extenra-entry.js');
    if (process.platform === 'win32') {
      fs.writeFileSync(extenraJsEntry, "'use strict';\n", 'utf8');
      fs.writeFileSync(extenraBinPath, '@echo off\r\n"%_prog%" "%dp0%\\extenra-entry.js" %*\r\n', 'utf8');
    } else {
      fs.writeFileSync(extenraBinPath, '#!/bin/sh\n', 'utf8');
      fs.chmodSync(extenraBinPath, 0o755);
    }
    const resolvedAlias = resolveBuildRemoteCommand({
      remoteDistDir,
      hostCliMetaPath: path.join(root, 'nonexistent-host-cli.json'),
      pathEnv: fakeBinDir,
      pathExtEnv: process.platform === 'win32' ? '.CMD;.EXE' : '',
      platform: process.platform,
    });
    assert.equal(resolvedAlias.source, 'path');
    assert.equal(resolvedAlias.runnable, true);
    assert.equal(resolvedAlias.cliMetaError, null);
    assert.ok(resolvedAlias.command.startsWith('extenra --build-remote'));

    // execBuildRemoteCli uses the verified absolute alias path on POSIX, or node + resolved JS entry on Windows with shell:false
    const cpMod = require('node:child_process');
    const origExecFile = cpMod.execFile;
    let spawnedBin = null;
    let spawnedArgs = null;
    let spawnedOpts = null;
    cpMod.execFile = (bin, args, opts, cb) => {
      spawnedBin = bin;
      spawnedArgs = args;
      spawnedOpts = opts;
      cb(null, 'ok', '');
    };
    try {
      const svcAlias = createHostAdminService({
        hostVersion: '3.9.8',
        addonsDir,
        pluginsRootDir,
        remoteDistDir,
        hostCliMetaPath: path.join(root, 'nonexistent-host-cli.json'),
        pathEnv: fakeBinDir,
        pathExtEnv: process.platform === 'win32' ? '.CMD;.EXE' : '',
        platform: process.platform,
      });
      const stAlias = svcAlias.getState();
      assert.equal(stAlias.remoteBundle.canRebuildInApp, true);
      const rebAlias = await svcAlias.rebuildRemoteBundle();
      assert.equal(rebAlias.ok, true);
      assert.equal(spawnedOpts && spawnedOpts.shell, false);
      if (process.platform === 'win32') {
        assert.equal(spawnedBin, process.execPath);
        assert.equal(path.resolve(spawnedArgs[0]), path.resolve(extenraJsEntry));
      } else {
        assert.equal(path.resolve(spawnedBin), path.resolve(extenraBinPath));
      }
    } finally {
      cpMod.execFile = origExecFile;
    }
  } finally {
    rmSafe(root);
  }
}));
