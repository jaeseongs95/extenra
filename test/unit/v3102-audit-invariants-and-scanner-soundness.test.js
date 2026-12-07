'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const {
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
} = require('../../packages/sdk/bin/ag-addon');
const { decodeEscape, parseJsFallbackToEstree } = require('../../packages/sdk/src/js-fallback-parser');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_err) {
    // best-effort cleanup
  }
}

function assertBothModes(code, expectedOk, label) {
  const ac = scanUnsafeSinksAst(code, { forceFallback: false });
  const fb = scanUnsafeSinksAst(code, { forceFallback: true });
  assert.equal(ac.ok, expectedOk, `Acorn expected ok=${expectedOk} for ${label}: ${JSON.stringify(ac.violations)}`);
  assert.equal(fb.ok, expectedOk, `Fallback expected ok=${expectedOk} for ${label}: ${JSON.stringify(fb.violations)}`);
  return { ac, fb };
}

// ============================================================================
// TC-V3102-01: Loopback port allocator transactional stale-lease removal,
//              multi-file compensation, and post-dispose releaseAllForPlugin guard
// ============================================================================
test('TC-V3102-01: loopback-port-allocator fails closed and compensates on stale lease unlink/readdir failures and post-dispose releaseAllForPlugin', async () => {
  const root = makeTmpDir('extenra-v3102-alloc-');
  const origUnlink = fs.unlinkSync;
  const origReaddir = fs.readdirSync;
  const origReadFile = fs.readFileSync;
  let nextPort = 49310;
  const probePortFn = async (port) => ({ ok: true, port: port || (nextPort += 1) });
  let allocator = null;
  try {
    allocator = createLoopbackPortAllocator({ hostDataDir: root, probePortFn });
    const b1 = { pluginId: 'atomic-p1', allowLoopback: true, localLoopback: ['api'] };
    const b2 = { pluginId: 'atomic-p2', allowLoopback: true, localLoopback: ['api'] };
    const allocPath = path.join(root, 'port-allocations.json');
    const leasesDir = path.join(root, 'port-leases');
    const p1Lease = path.join(leasesDir, 'atomic-p1.json');
    const p2Lease = path.join(leasesDir, 'atomic-p2.json');

    assert.equal((await allocator.allocateForPlugin(b1, 'api')).ok, true);
    assert.equal((await allocator.allocateForPlugin(b2, 'api')).ok, true);
    const savedAlloc = origReadFile.call(fs, allocPath, 'utf8');
    const savedP1 = origReadFile.call(fs, p1Lease, 'utf8');
    const savedP2 = origReadFile.call(fs, p2Lease, 'utf8');

    // (1) releaseForPlugin unlinkSync EBUSY must fail closed and restore allocations + memory + lease file
    fs.unlinkSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === p1Lease.toLowerCase()) {
        const err = new Error('EBUSY simulated on p1 lease unlink');
        err.code = 'EBUSY';
        throw err;
      }
      return origUnlink.call(fs, p, ...rest);
    };
    const rel1 = await allocator.releaseForPlugin(b1, 'api');
    fs.unlinkSync = origUnlink;
    assert.equal(rel1.ok, false);
    assert.equal(rel1.released, false);
    assert.equal(rel1.reason, 'ERR_PORT_LEASE_REMOVE_FAILED:EBUSY');
    assert.equal(allocator.getStatus().leaseCount, 2);
    assert.equal(origReadFile.call(fs, allocPath, 'utf8'), savedAlloc);
    assert.equal(origReadFile.call(fs, p1Lease, 'utf8'), savedP1);

    // (2) Multi-plugin reconcileActiveAddons([]) where 2nd stale lease unlink fails EBUSY
    //     must restore 1st already-unlinked stale lease file AND port-allocations.json AND in-memory state
    let unlinkedFirst = false;
    fs.unlinkSync = (p, ...rest) => {
      const resolved = typeof p === 'string' ? path.resolve(p).toLowerCase() : '';
      if (resolved === p1Lease.toLowerCase()) {
        unlinkedFirst = true;
        return origUnlink.call(fs, p, ...rest);
      }
      if (resolved === p2Lease.toLowerCase()) {
        const err = new Error('EBUSY simulated on 2nd stale lease unlink');
        err.code = 'EBUSY';
        throw err;
      }
      return origUnlink.call(fs, p, ...rest);
    };
    const recFail = await allocator.reconcileActiveAddons([]);
    fs.unlinkSync = origUnlink;
    assert.equal(unlinkedFirst, true, 'first stale lease must actually be unlinked before second fails');
    assert.equal(recFail.ok, false);
    assert.equal(recFail.reason, 'ERR_PORT_LEASE_REMOVE_FAILED:EBUSY');
    assert.equal(allocator.getStatus().leaseCount, 2);
    assert.equal(origReadFile.call(fs, allocPath, 'utf8'), savedAlloc);
    assert.equal(origReadFile.call(fs, p1Lease, 'utf8'), savedP1, 'first unlinked lease must be restored byte-for-byte');
    assert.equal(origReadFile.call(fs, p2Lease, 'utf8'), savedP2);

    // (3) readdirSync EACCES during stale lease sweep must fail closed with rollback
    fs.readdirSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === leasesDir.toLowerCase()) {
        const err = new Error('EACCES simulated on readdirSync');
        err.code = 'EACCES';
        throw err;
      }
      return origReaddir.call(fs, p, ...rest);
    };
    const relReaddir = await allocator.releaseAllForPlugin('atomic-p1');
    fs.readdirSync = origReaddir;
    assert.equal(relReaddir.ok, false);
    assert.equal(relReaddir.reason, 'ERR_PORT_LEASE_REMOVE_FAILED:EACCES');
    assert.equal(allocator.getStatus().leaseCount, 2);
    assert.equal(origReadFile.call(fs, allocPath, 'utf8'), savedAlloc);

    // (4) Non-regular directory planted at stale port-leases/<id>.json fails closed with rollback
    const rogueDir = path.join(leasesDir, 'rogue-stale.json');
    fs.mkdirSync(rogueDir, { recursive: true });
    const relRogue = await allocator.releaseAllForPlugin('atomic-p1');
    fs.rmSync(rogueDir, { recursive: true, force: true });
    assert.equal(relRogue.ok, false);
    assert.equal(relRogue.reason, 'ERR_PORT_LEASE_REMOVE_NON_REGULAR_OR_SYMLINK');
    assert.equal(allocator.getStatus().leaseCount, 2);

    // (5) Post-dispose releaseAllForPlugin must fail closed with ERR_PORT_ALLOCATOR_DISPOSED
    await allocator.dispose();
    const afterDispose = await allocator.releaseAllForPlugin('atomic-p1');
    assert.equal(afterDispose.ok, false);
    assert.equal(afterDispose.count, 0);
    assert.equal(afterDispose.reason, 'ERR_PORT_ALLOCATOR_DISPOSED');
  } finally {
    fs.unlinkSync = origUnlink;
    fs.readdirSync = origReaddir;
    if (allocator) await allocator.dispose();
    rmSafe(root);
  }
});

// ============================================================================
// TC-V3102-02: host-admin-service isRegularNonSymlinkDir blocks UNC paths
//              before fs.lstatSync and rejects ancestor junctions in approveAddonTrust
// ============================================================================
test('TC-V3102-02: host-admin-service rejects UNC pluginsRootDir before lstatSync and blocks ancestor junction trust approval', async () => {
  const root = makeTmpDir('extenra-v3102-admin-');
  const origLstat = fs.lstatSync;
  try {
    const addonsDir = path.join(root, 'addons.d');
    const trustPolicyPath = path.join(root, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'junc-p1.json'),
      JSON.stringify(
        {
          schemaVersion: 3,
          apiVersion: 3,
          pluginId: 'junc-p1',
          displayName: 'Junc P1',
          version: '1.0.0',
          trustLevel: 'trusted',
          capabilities: ['renderer'],
          entry: { rendererScript: 'dist/renderer.js' },
        },
        null,
        2
      ),
      'utf8'
    );

    // (1) UNC and mixed-slash UNC pluginsRootDir MUST NEVER reach fs.lstatSync
    let uncReachedLstat = false;
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && /evil\.example/i.test(p)) {
        uncReachedLstat = true;
      }
      return origLstat.call(fs, p, ...rest);
    };
    for (const badRoot of ['\\\\evil.example\\share\\plugins', '\\/evil.example/share/plugins', '//evil.example/share/plugins']) {
      const svc = createHostAdminService({
        addonsDir,
        pluginsRootDir: badRoot,
        trustPolicyPath,
        hostDataDir: root,
      });
      const st = svc.getState();
      assert.ok(st && Array.isArray(st.addons));
      const approveRes = await svc.approveAddonTrust('junc-p1');
      assert.equal(approveRes.ok, false);
      assert.equal(approveRes.reason, 'ERR_PLUGIN_DIR_NOT_FOUND');
    }
    fs.lstatSync = origLstat;
    assert.equal(uncReachedLstat, false, 'UNC pluginsRootDir must be rejected before fs.lstatSync');
    assert.equal(fs.existsSync(trustPolicyPath), false);

    // (2) Ancestor junction above pluginsRootDir pointing to external directory must be rejected
    const outsideBase = makeTmpDir('extenra-v3102-outside-');
    try {
      const externalPlugins = path.join(outsideBase, 'plugins');
      const externalAddonDir = path.join(externalPlugins, 'junc-p1', 'dist');
      fs.mkdirSync(externalAddonDir, { recursive: true });
      fs.writeFileSync(path.join(externalAddonDir, 'renderer.js'), 'console.log("external");\n', 'utf8');

      const ancestorJunction = path.join(root, 'linked-config');
      fs.symlinkSync(outsideBase, ancestorJunction, LINK_DIR_TYPE);
      const junctionedPluginsRoot = path.join(ancestorJunction, 'plugins');

      const svc = createHostAdminService({
        addonsDir,
        pluginsRootDir: junctionedPluginsRoot,
        trustPolicyPath,
        hostDataDir: root,
      });
      const approveRes = await svc.approveAddonTrust('junc-p1');
      assert.equal(approveRes.ok, false, 'approveAddonTrust must reject pluginsRootDir behind an ancestor junction');
      assert.equal(approveRes.reason, 'ERR_PLUGIN_DIR_NOT_FOUND');
      assert.equal(fs.existsSync(trustPolicyPath), false, 'trust-policy.json must NOT be written for junctioned addon');
    } finally {
      rmSafe(outsideBase);
    }
  } finally {
    fs.lstatSync = origLstat;
    rmSafe(root);
  }
});

// ============================================================================
// TC-V3102-03: @extenra/sdk CLI blocks UNC/unsafe paths before fs.* and rejects
//              dangling symlink addon-manifest.json as symlink forbidden
// ============================================================================
test('TC-V3102-03: ag-addon CLI rejects UNC/reserved paths before fs.* and classifies dangling manifest symlinks as symlink forbidden', async (t) => {
  const root = makeTmpDir('extenra-v3102-sdkcli-');
  const origExists = fs.existsSync;
  const origLstat = fs.lstatSync;
  try {
    let uncReachedFs = false;
    fs.existsSync = (p, ...rest) => {
      if (typeof p === 'string' && /evil\.example/i.test(p)) uncReachedFs = true;
      return origExists.call(fs, p, ...rest);
    };
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && /evil\.example/i.test(p)) uncReachedFs = true;
      return origLstat.call(fs, p, ...rest);
    };

    const unsafePaths = [
      '\\\\evil.example\\share\\addon',
      '\\/evil.example/share/addon',
      '//evil.example/share/addon',
      'C:relative-drive',
      'CON',
      path.join(root, 'NUL.txt'),
      `${root}\0bad`,
    ];
    for (const bad of unsafePaths) {
      assert.equal(isUnsafeSdkPath(bad), true, `isUnsafeSdkPath must reject: ${bad}`);
      assert.equal(cmdCheck(bad).ok, false);
      assert.equal(cmdInit(bad, 'bad-id').ok, false);
      assert.equal(cmdBuildOrPack(bad, 'build').ok, false);
      assert.equal(resolveContainedRelativePath(bad, 'addon-manifest.json').ok, false);
    }
    fs.existsSync = origExists;
    fs.lstatSync = origLstat;
    assert.equal(uncReachedFs, false, 'UNC paths must NEVER reach fs.existsSync or fs.lstatSync');

    // Ancestor junction rejected in cmdInit & cmdCheck
    const outsideTarget = makeTmpDir('extenra-v3102-sdk-out-');
    try {
      const juncDir = path.join(root, 'junc-parent');
      fs.symlinkSync(outsideTarget, juncDir, LINK_DIR_TYPE);
      const nestedUnderJunc = path.join(juncDir, 'addon');
      assert.equal(cmdInit(nestedUnderJunc, 'junc-addon').ok, false);
      assert.equal(cmdCheck(nestedUnderJunc).ok, false);
    } finally {
      rmSafe(outsideTarget);
    }

    // cmdInit targeting an existing regular file or hitting EACCES must fail closed
    const existingFile = path.join(root, 'not-a-dir.txt');
    fs.writeFileSync(existingFile, 'x', 'utf8');
    const initOnFile = cmdInit(existingFile, 'bad-file-dir');
    assert.equal(initOnFile.ok, false);
    assert.match(initOnFile.errors[0], /non-symlink directory/i);

    const eaccesDir = path.join(root, 'eacces-dir');
    fs.mkdirSync(eaccesDir, { recursive: true });
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === eaccesDir.toLowerCase()) {
        const err = new Error('EACCES root inspect');
        err.code = 'EACCES';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    };
    const eaccesInit = cmdInit(eaccesDir, 'bad-eacces');
    const eaccesCheck = cmdCheck(eaccesDir);
    fs.lstatSync = origLstat;
    assert.equal(eaccesInit.ok, false);
    assert.equal(eaccesCheck.ok, false);

    // Dangling symlink addon-manifest.json via lstatSync stub (works on unprivileged Windows)
    const addonDir = path.join(root, 'dangling-stub');
    fs.mkdirSync(addonDir, { recursive: true });
    const manifestPath = path.join(addonDir, 'addon-manifest.json');
    fs.lstatSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p).toLowerCase() === manifestPath.toLowerCase()) {
        return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
      }
      return origLstat.call(fs, p, ...rest);
    };
    const stubRes = cmdCheck(addonDir);
    fs.lstatSync = origLstat;
    assert.equal(stubRes.ok, false);
    assert.match(stubRes.errors[0], /Symlink forbidden/i, 'dangling manifest symlink must NOT be misclassified as Missing');

    // Real OS dangling file symlink subtest (explicit skip only on unprivileged Windows EPERM)
    await t.test('real OS dangling file symlink at addon-manifest.json is rejected as Symlink forbidden', (st) => {
      const realDir = path.join(root, 'dangling-real');
      fs.mkdirSync(realDir, { recursive: true });
      const realManifest = path.join(realDir, 'addon-manifest.json');
      try {
        fs.symlinkSync(path.join(root, 'does-not-exist.json'), realManifest, 'file');
      } catch (err) {
        if (process.platform === 'win32' && err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('File symlink creation requires elevated privilege on Windows (EPERM)');
          return;
        }
        throw err;
      }
      const res = cmdCheck(realDir);
      assert.equal(res.ok, false);
      assert.match(res.errors[0], /Symlink forbidden/i);
    });
  } finally {
    fs.existsSync = origExists;
    fs.lstatSync = origLstat;
    rmSafe(root);
  }
});

// ============================================================================
// TC-V3102-04: Fixed-point loops, structured destructuring/iterators, StaticBlock,
//              deferred PropertyDefinition, and ES2022 class false-positive 0 parity
// ============================================================================
test('TC-V3102-04: scanner enforces fixed-point loops, structured destructuring/iterators, StaticBlock, deferred PropertyDefinition, and zero ES2022 class false positives', () => {
  // Runtime cross-check helper confirming payloads actually reach innerHTML / eval sink in V8
  const runSinkProbe = (code) => {
    let hit = false;
    const el = {};
    Object.defineProperty(el, 'innerHTML', {
      configurable: true,
      set() {
        hit = true;
      },
    });
    const ctx = vm.createContext({
      el,
      p: '<b>x</b>',
      x: '<b>x</b>',
      y: '<b>x</b>',
      Reflect,
      Object,
      String,
      atob: (s) => Buffer.from(s, 'base64').toString('latin1'),
      setTimeout: (cb) => {
        if (typeof cb === 'string') hit = true;
      },
      document: {
        write: () => {
          hit = true;
        },
        createElement: (t) => {
          if (String(t).toLowerCase() === 'script') hit = true;
          return el;
        },
      },
    });
    vm.runInContext(code, ctx);
    return hit;
  };

  const mustBlockAndReach = [
    {
      label: 'I-0073 5-hop loop shift pipeline',
      code: 'let a = "innerHTML", b = "a", c = "b", d = "c", e = "d", f = "e"; for (let i = 0; i < 6; i++) { f = e; e = d; d = c; c = b; b = a; } el[f] = p;',
    },
    {
      label: 'I-0073 18-hop unconverged loop shift pipeline (exceeds MAX_FIXED_POINT_ROUNDS=16)',
      code: (() => {
        const vars = Array.from({ length: 19 }, (_, idx) => `v${idx}`);
        const init = `let ${vars.map((v, idx) => `${v} = ${JSON.stringify(idx === 0 ? 'innerHTML' : 'safe')}`).join(', ')};`;
        const shift = vars
          .slice(1)
          .reverse()
          .map((v, idx) => `${v} = ${vars[vars.length - 2 - idx]};`)
          .join(' ');
        return `${init} for (let i = 0; i < 20; i++) { ${shift} } el[v18] = p;`;
      })(),
    },
    {
      label: 'I-0073 identifier object destructuring',
      code: 'const src = { a: "innerHTML", skip: "textContent" }; const { a: k } = src; el[k] = x;',
    },
    {
      label: 'I-0073 object rest re-destructuring',
      code: 'const src = { skip: "ok", a: "innerHTML" }; const { skip, ...rest } = src; const { a: k } = rest; el[k] = x;',
    },
    {
      label: 'I-0073 array rest re-destructuring',
      code: 'const arr = ["textContent", "innerHTML"]; const [, ...r] = arr; const [k] = r; el[k] = x;',
    },
    {
      label: 'I-0073 for-of identifier array',
      code: 'const list = ["textContent", "innerHTML"]; for (const k of list) { el[k] = x; }',
    },
    {
      label: 'I-0073 for-in identifier object',
      code: 'const map = { textContent: 1, innerHTML: 2 }; for (const k in map) { el[k] = x; }',
    },
    {
      label: 'I-0115 ES2022 StaticBlock let shadowing isolation',
      code: 'let k = "innerHTML"; class C { static { let k = "textContent"; } } el[k] = x;',
    },
    {
      label: 'I-0115 ES2022 StaticBlock var boundary isolation',
      code: 'var k = "innerHTML"; class C { static { var k = "textContent"; } } el[k] = x;',
    },
    {
      label: 'I-0116 ES2022 PropertyDefinition deferred outer lexical forward ref',
      code: 'class C { field = (el[k] = y); } const k = "innerHTML"; new C();',
    },
    {
      label: 'I-0107 branching timer sink',
      code: '(0 || setTimeout)("alert(1)", 0);',
    },
    {
      label: 'I-0107 conditional timer sink',
      code: '(true ? setTimeout : (() => {}))("alert(1)", 0);',
    },
    {
      label: 'I-0107 aliased timer sink',
      code: 'const timer = setTimeout; timer("alert(1)", 0);',
    },
    {
      label: 'I-0107 bound timer sink',
      code: 'const boundTimer = setTimeout.bind(null, "alert(1)"); boundTimer(0);',
    },
  ];

  for (const tc of mustBlockAndReach) {
    assert.equal(runSinkProbe(tc.code), true, `Runtime probe must confirm sink reachability for ${tc.label}`);
    assertBothModes(tc.code, false, tc.label);
  }

  const benignClassesAndScopes = [
    'const n = "hello"; class C { [sym](n, r) { window.setTimeout(n, r); } }',
    'const n = "hello"; class C { x = 1\n foo(n, r) { window.setTimeout(n, r); } }',
    'const n = "hello"; const run = (n, r) => window.setTimeout(n, r); run(() => {}, 10);',
    'class C { static { let k = "textContent"; el[k] = x; } }',
    'class C { field = (el[k] = y); } const k = "textContent"; new C();',
    'class C { static = 1; static() { return 1; } #priv = 2; get val() { return this.#priv; } set val(v) { this.#priv = v; } }',
    'let a = "innerHTML", b = "a", c = "b", d = "c", e = "d", f = "e", safe = "textContent"; for (let i = 0; i < 6; i++) { f = e; e = d; d = c; c = b; b = a; safe = "textContent"; } el[safe] = x;',
  ];
  for (const code of benignClassesAndScopes) {
    assertBothModes(code, true, `benign class/scope: ${code}`);
  }
});

// ============================================================================
// TC-V3102-05: ToUint16, numeric separators, escapes, atob & String/Array folding,
//              with ban, multi-descriptor/Object.assign, branching/aliased sinks,
//              and ES2023+ parser syntax coverage
// ============================================================================
test('TC-V3102-05: scanner blocks ToUint16, escapes, atob/String/Array transforms, with, Object.assign/defineProperties/getOwnPropertyDescriptors, and branching/aliased sinks in both modes', () => {
  const mustBlock = [
    // I-0086
    ['ToUint16 overflow', 'globalThis[String.fromCharCode(0x10065, 118, 97, 108)]("1");'],
    ['ToUint16 negative', 'globalThis[String.fromCharCode(-65435, 118, 97, 108)]("1");'],
    ['numeric separator', 'globalThis[String.fromCharCode(1_01, 0x7_6, 0b110_0001, 0o1_54)]("1");'],
    ['const ident charCode', 'const c1 = 100 + 1; const c2 = ~-119; globalThis[String.fromCharCode(c1, c2, 97, 108)]("1");'],
    [
      'arithmetic/bitwise charCode',
      'globalThis[String.fromCharCode((10 ** 2) + (10 - 9), (59 * 2) | 0, (194 / 2) & 255, ((27 << 2) ^ 0) % 256)]("1");',
    ],
    [
      'shift charCode',
      'globalThis[String.fromCharCode(404 >> 2, 472 >>> 2, 97, 108)]("1");',
    ],
    ['logical-assign Reflect', 'let R; (R ||= Reflect).set(el, "innerHTML", x);'],
    ['object member lookup sink', 'const bag = { k: "innerHTML" }; el[bag.k] = x;'],
    ['spread overwrite object member sink', 'const o1 = { a: "safe" }; const o2 = { a: "innerHTML" }; const m = { ...o1, ...o2 }; el[m.a] = x;'],
    ['Array.concat scalar string', 'el[["in"].concat("ner", "HTML").join("")] = x;'],
    ['meta bind with bound args', 'Function.prototype.call.bind(eval, null, "1")();'],
    ['fromCharCode bind', 'const fcc = String.fromCharCode.bind(null, 101, 118); globalThis[fcc(97, 108)]("1");'],
    ['fromCharCode spread ident', 'const codes = [101, 118, 97, 108]; globalThis[String.fromCharCode(...codes)]("1");'],
    ['logical Reflect', '(0 || Reflect).set(el, "innerHTML", x);'],
    ['conditional Reflect', '(cond ? Reflect : null).set(el, "innerHTML", x);'],
    ['assignment Reflect', 'let R; (R = Reflect).set(el, "innerHTML", x);'],
    ['logical String', 'globalThis[(0 || String).fromCodePoint(101, 118, 97, 108)]("1");'],
    ['global alias destructure Reflect', 'const g = globalThis; const { Reflect: R } = g; R.set(el, "innerHTML", x);'],
    ['global alias member Reflect', 'const g = globalThis; const R = g.Reflect; R.set(el, "innerHTML", x);'],
    ['Reflect.set.bind stored', 'const rs = Reflect.set.bind(Reflect); rs(el, "innerHTML", x);'],
    ['Reflect.set.bind partial', 'Reflect.set.bind(Reflect, el, "innerHTML")(x);'],
    ['IIFE param Reflect', '((R) => R.set(el, "innerHTML", x))(Reflect);'],
    ['named fn param Reflect', 'function go(R) { R.set(el, "innerHTML", x); } go(Reflect);'],
    ['rest param Reflect', 'function go(...args) { const [R] = args; R.set(el, "innerHTML", x); } go(Reflect);'],
    // I-0129
    ['LineContinuation LF', 'el["inner\\\nHTML"] = x;'],
    ['LineContinuation CRLF', 'el["inner\\\r\nHTML"] = x;'],
    ['LineContinuation CR', 'el["inner\\\rHTML"] = x;'],
    ['LineContinuation LS', 'el["inner\\\u2028HTML"] = x;'],
    ['legacy octal escape', 'globalThis["\\145\\166\\141\\154"]("1");'],
    // I-0130
    ['atob direct', 'globalThis[atob("ZXZhbA==")]("1");'],
    ['window.atob', 'el[window.atob("aW5uZXJIVE1M")] = x;'],
    ['aliased atob', 'const dec = globalThis.atob; globalThis[dec("ZXZhbA==")]("1");'],
    ['String.concat', 'el["in".concat("ner", "HTML")] = x;'],
    ['String.slice', 'el["__innerHTML__".slice(2, -2)] = x;'],
    ['String.substring', 'el["__innerHTML__".substring(2, 11)] = x;'],
    ['String.substr', 'el["__innerHTML__".substr(2, 9)] = x;'],
    ['String.replace string', 'el["ixxnerHTML".replace("xx", "n")] = x;'],
    ['String.replace regex', 'el["ixxnerHTML".replace(/xx/, "n")] = x;'],
    ['String.replaceAll', 'el["ixnnxerHTML".replaceAll("x", "")] = x;'],
    ['String.replaceAll regex', 'el["ixnnxerHTML".replaceAll(/x/g, "")] = x;'],
    ['String.toLowerCase', 'globalThis["EVAL".toLowerCase()]("1");'],
    ['String.toUpperCase', 'el["inner" + "html".toUpperCase()] = x;'],
    ['String.trim', 'el["  innerHTML  ".trim()] = x;'],
    ['String.trimStart/End', 'el["  innerHTML  ".trimStart().trimEnd()] = x;'],
    ['String.repeat+padStart', 'globalThis["val".padStart(4, "e".repeat(1))]("1");'],
    ['String.padEnd+charAt+at', 'globalThis["e".charAt(0) + "v".at(0) + "a".padEnd(2, "l")]("1");'],
    ['String.split.reverse.join', 'el["LMTHrenni".split("").reverse().join("")] = x;'],
    ['Array.reverse.join', 'el[["HTML", "inner"].reverse().join("")] = x;'],
    ['Array.slice.concat.flat.join', 'el[[["x"], ["in"]].slice(1).concat(["ner", "HTML"]).flat().join("")] = x;'],
    ['in-place Array.reverse', 'const parts = ["HTML", "inner"]; parts.reverse(); el[parts.join("")] = x;'],
    // I-0131
    ['with statement', 'with (el) { innerHTML = x; }'],
    ['Object.assign literal', 'Object.assign(el, { innerHTML: x });'],
    ['Object.assign identifier', 'const p = { innerHTML: x }; Object.assign(el, p);'],
    ['Object.assign spread', 'const a = { onclick: fn }; Object.assign(el, { ...a });'],
    ['Object.defineProperties literal', 'Object.defineProperties(el, { innerHTML: { value: x } });'],
    ['Object.defineProperties ident', 'const d = { onclick: { value: x } }; Object.defineProperties(el, d);'],
    ['Object.getOwnPropertyDescriptors proto', 'Object.getOwnPropertyDescriptors(Element.prototype);'],
    ['logical createElement', '(0 || document.createElement)("script");'],
    ['logical setAttribute', '(0 || el.setAttribute)("onclick", x);'],
    ['logical defineProperty', '(0 || Object.defineProperty)(el, "innerHTML", d);'],
    ['aliased defineProperty', 'const dp = Object.defineProperty; dp(el, "innerHTML", d);'],
    ['aliased document.write', 'const doc = document; doc.write("x");'],
    ['sequence document.write', '(0, document).write("x");'],
    ['optional chain document.write', '(window?.document).write("x");'],
    ['Document.prototype.write', 'Document.prototype.write.call(document, "x");'],
    ['aliased createElement', 'const ce = document.createElement; ce("script");'],
  ];

  for (const [label, code] of mustBlock) {
    assertBothModes(code, false, label);
  }

  // Benign ES2023+ syntax and non-sink APIs must produce ZERO false positives in BOTH modes
  const mustAllow = [
    '#!/usr/bin/env node\nexport default async function main({ a = 1, ...rest } = {}) { return a; }',
    'import def, { a as b } from "mod"; import * as ns from "ns"; import "side"; export { b as out } from "mod"; export * as all from "mod";',
    'export default class Base { #v = 1n; static async *gen(xs) { for await (const x of xs) { yield* x; } } }',
    'const obj = { async m(a, b = 2, ...c) { return await a?.b?.(c) ?? (x ? .5 : 1); }, get p() { return 1; }, set p(v) {} };',
    'function ctl(v) { outer: do { switch (v) { case 1: continue outer; default: break outer; } } while (false); try { throw new Error("e"); } catch { return; } finally { debugger; } }',
    'export function ops(a, b) { let r = ++a + b--; r += (a ** 2) - (b / 2) * (a % 3) | (a & b) ^ (a << 1) >> 1 >>> 1; return typeof r === "number" && void 0 === undefined && !(delete obj.k) ? new.target : import.meta; }',
    'const arr = [, 1, ...[2, 3]]; const reCheck = () => { if (true) return /foo[a/b]bar/gi.test("x"); }; const big = 0x1_0 + 0b10_1 + 0o7_1 + 075 + 1.5e-2;',
    'const tpl = `a\r\n\\b\\f\\v${1 + 2}`; const asyncCall = async(1); const arrow1 = async x => x; const arrow2 = async (x, y) => ({ x, y });',
    'async function afDecl() {} const afExpr = async function() {}; const spreadArrow = ({ ...rest }) => rest; export default 42;',
    'class Sub extends Base { #x = 1; m() { return super.m() + (#x in this ? (a = 1, b = 2) : 0); } } const inst = new ns.Ctor["sub"](1);',
    'const nonAsync = async; const seq = (1, 2); const dynJoin = [unknownVar, "a"].join("");',
    'Object.assign({}, { label: "ok", onClick: fn, onAction: fn });',
    'Object.defineProperties(exports, { onDeactivate: { value: fn }, label: { value: "ok" } });',
    'Object.getOwnPropertyDescriptors({ safeKey: 1 });',
    'const doc = document; doc.createElement("div"); el.setAttribute("data-safe", "1");',
  ];
  for (const code of mustAllow) {
    assertBothModes(code, true, `benign ES2023+: ${code.slice(0, 60)}`);
  }

  // Fallback lexer/parser fail-closed syntax error coverage
  const syntaxErrors = [
    'const s = "unterminated\n";',
    'const s2 = "eof',
    'const t = `eof',
    'const r = /abc\n/;',
    'const r2 = /abc',
    '/* unclosed',
    'const @ = 1;',
    'function f() { return (1, 2,); }',
    'const { [1] } = x;',
    'switch (x) { foo: break; }',
    'function f() { const a = 1; ',
  ];
  for (const bad of syntaxErrors) {
    assert.equal(scanUnsafeSinksAst(bad, { forceFallback: true }).ok, false, `Fallback must fail closed on syntax error: ${bad}`);
  }

  // Direct decodeEscape unit checks for LineContinuation + octal + simple escapes
  assert.deepEqual(decodeEscape('a\\\nb', 1), { ch: '', step: 2 });
  assert.deepEqual(decodeEscape('a\\\r\nb', 1), { ch: '', step: 3 });
  assert.deepEqual(decodeEscape('a\\145', 1), { ch: 'e', step: 4 });
  assert.deepEqual(decodeEscape('a\\b', 1), { ch: '\b', step: 2 });
  assert.equal(parseJsFallbackToEstree('const ok = 1;').type, 'Program');
});
