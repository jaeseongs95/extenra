'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('acorn');

const { scanUnsafeSinksAst, cmdInit, cmdCheck } = require('../../packages/sdk/bin/ag-addon');
const {
  verifyAddonRendererAst,
  buildRemoteRuntimeBundleSource,
  readPackageVersion,
  REMOTE_BROWSER_MODULES,
} = require('../../scripts/build-remote');
const { readHostVersion } = require('../../scripts/build-hub');
const {
  isUnsafePlatformPath,
  sanitizeChildSpawnEnv,
  isFilesystemCaseInsensitiveAtPath,
  arePathsEquivalentOnFs,
} = require('../../src/adapters/fs-safety');
const { writeFileScopeSnapshot, writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');
const { writeSettingsFileSnapshotAsync } = require('../../src/runtime/main/settings-bridge');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { pruneBackups, installAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const {
  spawnAppDetached,
  spawnAppDetachedAsync,
  runDetachedHandoffReconcile,
  resolveExternalNodeExecutable,
  isPathInsideDir,
} = require('../../src/adapters/electron/update-reconciler');
const { isCommandOnPath } = require('../../src/runtime/main/host-admin-service');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const domGuard = require('../../src/adapters/remote-web/dom-guard');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { EventEmitter } = require('node:events');
const { resolvePluginSyncTempRoot, syncInPlacePreservingData } = require('../../src/runtime/main/github-addon-installer');
const { scrubOwnRequireFromNodeOptions } = require('../../src/adapters/electron/env-launcher-transport');
const {
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafeAsync,
} = require('../../src/adapters/fs-safety');
const { SECRETS_PERSISTENCE_MODES } = require('../../src/core/domain-enums');

function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function rmSafe(targetPath) {
  try {
    fs.rmSync(targetPath, { recursive: true, force: true });
  } catch (_err) {
    // Best-effort temp cleanup.
  }
}

test('Static sink analyzer blocks TypedArray/loop/comparator/non-static string tricks, extra DOM/Global receivers, dynamic URIs, and indirect Blob URLs', () => {
  const blockedVectors = [
    // TypedArray / TextDecoder encoding mismatches and non-static elements
    `const k = new TextDecoder('utf-16le').decode(new Uint16Array([101, 118, 97, 108])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-16le').decode(new Uint32Array([7733349, 7077985])); globalThis[k]('1');`,
    `const n = Math.random() > 0.5 ? 101 : 102; const k = new TextDecoder().decode(new Uint8Array([n, 118, 97, 108])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-16le').decode(new Int16Array([101, 118, 97, 108])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-8').decode(new Float32Array([101])); globalThis[k]('1');`,
    // Loop array push + join propagation
    `const parts = []; for (let i = 0; i < 4; i++) parts.push(['e','v','a','l'][i]); globalThis[parts.join('')]('1');`,
    // sort / toSorted custom comparator fail-closed
    `const a = ['l', 'a', 'v', 'e']; a.sort((x, y) => 0); globalThis[a.join('')]('1');`,
    `const a = ['l', 'a', 'v', 'e'].toSorted((x, y) => 0); globalThis[a.join('')]('1');`,
    // Non-static arguments to string/array methods must fail closed instead of substituting defaults
    `const i = Math.random() > 2 ? 0 : 1; const k = 'xeval'.slice(i); globalThis[k]('1');`,
    `const i = Math.random() > 2 ? 0 : 1; const k = 'xeval'.substring(i); globalThis[k]('1');`,
    `const i = Math.random() > 2 ? 0 : 1; const k = 'xeval'.substr(i); globalThis[k]('1');`,
    `const i = Math.random() > 2 ? 0 : 1; const k = 'xe'.charAt(i) + 'val'; globalThis[k]('1');`,
    `const i = Math.random() > 2 ? 0 : 1; const k = 'xe'.at(i) + 'val'; globalThis[k]('1');`,
    `const n = Math.random() > 2 ? 0 : 1; const k = 'e'.repeat(n) + 'val'; globalThis[k]('1');`,
    `const n = Math.random() > 2 ? 0 : 4; const k = 'val'.padStart(n, 'e'); globalThis[k]('1');`,
    `const n = Math.random() > 2 ? 0 : 4; const k = 'eva'.padEnd(n, 'l'); globalThis[k]('1');`,
    `const sep = Math.random() > 2 ? '-' : ''; const k = ['e','v','a','l'].join(sep); globalThis[k]('1');`,
    `const a = ['x','e','v','a','l']; const n = Math.random() > 2 ? 0 : 1; a.splice(0, n); globalThis[a.join('')]('1');`,
    `const n = Math.random() > 2 ? 0 : 1; const a = ['x','e','v','a','l'].toSpliced(0, n); globalThis[a.join('')]('1');`,
    `const a = ['x','e','v','a','l'].filter((c) => c !== 'x'); globalThis[a.join('')]('1');`,
    // Extra DOM / Global privileged receivers
    `const k = 'ev' + (Math.random() > 2 ? 'x' : 'al'); document.defaultView[k]('1');`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.ownerDocument.body[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.firstChild[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.lastChild[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.nextSibling[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.previousSibling[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.getRootNode().body[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.all[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.implementation.createHTMLDocument('x').body[k] = '<b>x</b>';`,
    // Dynamic URI fail-closed on assign/replace/open
    `const u = Math.random() > 2 ? 'https://example.com' : 'javascript:alert(1)'; location.assign(u);`,
    `const u = Math.random() > 2 ? 'https://example.com' : 'javascript:alert(1)'; location.replace(u);`,
    `const u = Math.random() > 2 ? 'https://example.com' : 'javascript:alert(1)'; window.open(u);`,
    // Indirect Blob URL creation (webkitURL, destructuring, alias, bind, call, apply, Reflect.apply)
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(webkitURL.createObjectURL(b));`,
    `const b = new Blob(['<svg onload=1/>'], { type: 'image/svg+xml' }); location.href = URL.createObjectURL(b);`,
    `const { createObjectURL } = URL; const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(createObjectURL(b));`,
    `const mk = URL.createObjectURL; const b = new Blob(['<script>1</script>'], { type: 'text/html' }); location.href = mk(b);`,
    `const mk = URL.createObjectURL.bind(URL); const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(mk(b));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(URL.createObjectURL.call(URL, b));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(URL.createObjectURL.apply(URL, [b]));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(Reflect.apply(URL.createObjectURL, URL, [b]));`,
    // Additional TypedArray factory (.from/.of), encoding, splice/slice/pad/substr, and DOM receiver boundaries
    `const k = new TextDecoder('utf-16le').decode(Uint16Array.from([101, 118, 97, 108])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-16le').decode(Uint16Array.of(101, 118, 97, 108)); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-16le').decode(Uint32Array.from([7733349, 7077985])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-8').decode(Float32Array.from([101])); globalThis[k]('1');`,
    `const enc = Math.random() > 2 ? 'utf-8' : 'utf-16le'; const k = new TextDecoder(enc).decode(new Uint8Array([101,118,97,108])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-16be').decode(new Uint8Array([0,101,0,118,0,97,0,108])); globalThis[k]('1');`,
    `const idx = Math.floor(Math.random() * 5); const k = 'evalx'.slice(0, idx); globalThis[k]('1');`,
    `const idx = Math.floor(Math.random() * 5); const k = 'evalx'.substring(0, idx); globalThis[k]('1');`,
    `const idx = Math.floor(Math.random() * 5); const k = 'evalx'.substr(0, idx); globalThis[k]('1');`,
    `const fill = String(Math.random()); const k = 'val'.padStart(4, fill); globalThis[k]('1');`,
    `const fill = String(Math.random()); const k = 'eva'.padEnd(4, fill); globalThis[k]('1');`,
    `const a = ['x','e','v','a','l']; const s = Math.floor(Math.random() * 2); a.splice(s, 1); globalThis[a.join('')]('1');`,
    `const s = Math.floor(Math.random() * 2); const a = ['x','e','v','a','l'].toSpliced(s, 1); globalThis[a.join('')]('1');`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.anchors[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.embeds[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.plugins[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.createDocumentFragment().firstChild[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.createTreeWalker(document.body).nextNode()[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.createNodeIterator(document.body).nextNode()[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); const slot = document.body.assignedSlot; slot.assignedElements()[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); const slot = document.body.assignedSlot; slot.assignedNodes()[0][k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.host[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.content.firstChild[k] = '<b>x</b>';`,
    `const k = 'ev' + (Math.random() > 2 ? 'x' : 'al'); document.body.contentWindow[k]('1');`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); document.body.contentDocument.body[k] = '<b>x</b>';`,
    `const k = 'inner' + (Math.random() > 2 ? 'Text' : 'HTML'); new DOMParser().parseFromString('<p/>', 'text/html').body[k] = '<b>x</b>';`,
    // Truly unresolvable function parameters (0 coercible candidates) must fail closed
    `function run(i) { const k = 'xeval'.slice(i); globalThis[k]('1'); }`,
    `function run(n) { const k = 'val'.padStart(n, 'e'); globalThis[k]('1'); }`,
    `function run(n) { const k = 'e'.repeat(n) + 'val'; globalThis[k]('1'); }`,
    `function run(n) { const a = ['x','e','v','a','l'].toSpliced(0, n); globalThis[a.join('')]('1'); }`,
    `function run(i) { const a = ['x','e','v','a','l'].slice(i); globalThis[a.join('')]('1'); }`,
    `function run(i) { const a = ['e','v','a','l','x'].slice(0, i); globalThis[a.join('')]('1'); }`,
    `const a = Array.prototype.sort.call(['l','a','v','e'], (x, y) => 0); globalThis[a.join('')]('1');`,
    `function run(i) { const k = ['x', 'eval'].at(i); globalThis[k]('1'); }`,
    `function run(sep) { const k = Array.prototype.join.call(['e','v','a','l'], sep); globalThis[k]('1'); }`,
    `function run(sep) { const k = ['e','v','a','l'].join(sep); globalThis[k]('1'); }`,
    `const k = new TextDecoder('utf-16le').decode(new Uint32Array([5000000000])); globalThis[k]('1');`,
    `const k = new TextDecoder('utf-8').decode(new Float64Array([101])); globalThis[k]('1');`,
    `const a = Array.prototype.toSorted.call(['l','a','v','e'], (x, y) => 0); globalThis[a.join('')]('1');`,
    `function run(i) { const a = Array.prototype.slice.call(['x','e','v','a','l'], i); globalThis[a.join('')]('1'); }`,
    `function run(n) { const a = Array.prototype.toSpliced.call(['x','e','v','a','l'], 0, n); globalThis[a.join('')]('1'); }`,
  ];

  for (let i = 0; i < blockedVectors.length; i += 1) {
    const code = blockedVectors[i];
    const sdkRes = scanUnsafeSinksAst(code);
    assert.equal(sdkRes.ok, false, `SDK scanner must block vector #${i + 1}: ${code}`);
    const remoteRes = verifyAddonRendererAst(code, 'demo.blocked');
    assert.equal(remoteRes.ok, false, `Remote AST verifier must block vector #${i + 1}: ${code}`);
  }

  // Benign static UTF-8 TextDecoder, safe array sort/slice, and plain-text Blob stay allowed
  const benignVectors = [
    `const label = new TextDecoder('utf-8').decode(new Uint8Array([100, 97, 116, 97])); const obj = { data: 'ok' }; console.log(obj[label]);`,
    `const a = ['b', 'a'].sort(); const b = ['a', 'b'].toSorted(); const c = ['a', 'b', 'c'].slice(0, 2); console.log(a.join(''), b.join(''), c.join(''));`,
    `const plainBlob = new Blob(['hello'], { type: 'text/plain' }); const safeUrl = URL.createObjectURL(plainBlob); console.log(safeUrl);`,
  ];
  for (const benignCode of benignVectors) {
    assert.equal(scanUnsafeSinksAst(benignCode).ok, true);
    assert.equal(verifyAddonRendererAst(benignCode, 'demo.benign').ok, true);
  }
});

test('Shared-realm renderer and Remote Web modules contain zero uncaptured global references inside function bodies', () => {
  const forbiddenGlobals = new Set([
    'String',
    'Boolean',
    'Number',
    'Error',
    'Date',
    'URL',
    'CustomEvent',
    'Event',
    'AbortController',
  ]);
  const repoRoot = path.resolve(__dirname, '../..');
  const rendererDir = path.resolve(repoRoot, 'src/runtime/renderer');
  const skipFiles = new Set(['primordials.js', 'promise-safe.js', 'primordial-json.js']);
  const targetFiles = [
    ...fs
      .readdirSync(rendererDir)
      .filter((f) => f.endsWith('.js') && !skipFiles.has(f))
      .map((f) => path.join(rendererDir, f)),
    ...REMOTE_BROWSER_MODULES.map((rel) => path.resolve(repoRoot, 'src/adapters/remote-web', rel)).filter(
      (full) => !skipFiles.has(path.basename(full))
    ),
  ];
  const uniqueTargetFiles = Array.from(new Set(targetFiles));
  const hits = [];

  for (const fullPath of uniqueTargetFiles) {
    const src = fs.readFileSync(fullPath, 'utf8');
    const ast = acorn.parse(src, { ecmaVersion: 'latest', locations: true });
    const walk = (node, fnDepth, parent, prop) => {
      if (!node || typeof node !== 'object') return;
      let nextDepth = fnDepth;
      if (
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression'
      ) {
        nextDepth += 1;
      }
      if (nextDepth > 0 && node.type === 'Identifier' && forbiddenGlobals.has(node.name)) {
        const isPropertyName =
          parent &&
          ((parent.type === 'MemberExpression' && prop === 'property' && !parent.computed) ||
            (parent.type === 'Property' && prop === 'key' && !parent.computed) ||
            (parent.type === 'VariableDeclarator' && prop === 'id'));
        if (!isPropertyName) {
          hits.push(`${path.relative(repoRoot, fullPath)}:${node.loc.start.line}:${node.name}`);
        }
      }
      for (const k of Object.keys(node)) {
        if (k === 'loc' || k === 'start' || k === 'end') continue;
        const v = node[k];
        if (Array.isArray(v)) {
          for (const c of v) walk(c, nextDepth, node, k);
        } else if (v && typeof v === 'object' && v.type) {
          walk(v, nextDepth, node, k);
        }
      }
    };
    walk(ast, 0, null, null);
  }
  assert.deepEqual(hits, [], `Unexpected uncaptured globals inside shared-realm functions: ${hits.join(', ')}`);
});

test('Shared-realm Remote Web runtime bundle remains isolated under globalThis.String/Boolean/Number and Date.prototype.toISOString tampering', async () => {
  const bundleSrc = buildRemoteRuntimeBundleSource();
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    URL,
    TextEncoder,
    TextDecoder,
    Uint8Array,
    AbortController,
    window: null,
    self: null,
    globalThis: null,
    document: {
      nodeType: 9,
      documentElement: {
        dataset: {},
        style: {},
        getAttribute: () => null,
        setAttribute: () => {},
        appendChild: () => {},
      },
      head: { appendChild: () => {} },
      body: { appendChild: () => {} },
      createElement: () => ({
        style: {},
        dataset: {},
        setAttribute: () => {},
        appendChild: () => {},
        addEventListener: () => {},
        remove: () => {},
        textContent: '',
      }),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(bundleSrc, ctx);

  // Poison globals AFTER runtime boot (simulating a malicious restricted addon sharing the realm)
  let stolenStrings = 0;
  vm.runInContext(
    `
    globalThis.String = function poisonedString(v) { __stolen += 1; return 'POISONED'; };
    globalThis.Boolean = function poisonedBoolean() { return false; };
    globalThis.Number = function poisonedNumber() { return NaN; };
    Date.prototype.toISOString = function poisonedIso() { throw new Error('POISONED_DATE_ISO'); };
    `,
    Object.assign(ctx, { __stolen: 0 })
  );

  // Verify bundled Remote Web runtime does not invoke poisoned String/Date
  const domGuardResult = vm.runInContext(
    `
    const api = globalThis.__addonHostRemoteRuntime;
    ({
      hasApi: typeof api === 'object' && api !== null && typeof api.bootRemoteWebHost === 'function',
      stolenCount: __stolen,
    })
    `,
    ctx
  );
  assert.equal(domGuardResult.hasApi, true);
  assert.equal(domGuardResult.stolenCount, 0);
  assert.equal(stolenStrings, 0);

  // Direct module-level tampering resilience for dom-guard, remote-host-transport, and remote-host-bridge
  const origString = globalThis.String;
  const origBoolean = globalThis.Boolean;
  const origNumber = globalThis.Number;
  const origDateIso = Date.prototype.toISOString;
  const storageMap = new Map();
  const storagePort = {
    getValue: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
    setValue: (k, v) => {
      storageMap.set(k, v);
    },
    deleteValue: (k) => {
      storageMap.delete(k);
    },
  };
  const transport = createRemoteHostTransport({ storagePort, fetchFn: async () => ({ ok: false, status: 503, text: async () => '' }) });
  const bridge = createRemoteHostBridge({ storagePort, transport });
  let globalHijackHits = 0;
  try {
    globalThis.String = () => {
      globalHijackHits += 1;
      return 'HIJACKED';
    };
    globalThis.Boolean = () => {
      globalHijackHits += 1;
      return false;
    };
    globalThis.Number = () => {
      globalHijackHits += 1;
      return Number.NaN;
    };
    Date.prototype.toISOString = () => {
      globalHijackHits += 1;
      throw new Error('HIJACKED_DATE_ISO');
    };

    const fakeNode = { textContent: '' };
    domGuard.setTextSafe(fakeNode, 'trusted-label');
    assert.equal(fakeNode.textContent, 'trusted-label');
    assert.equal(domGuard.hasForbiddenUrlScheme('javascript:alert(1)'), true);
    assert.equal(domGuard.hasForbiddenUrlScheme('https://example.com'), false);

    assert.equal((await transport.connectWithPairingCode('invalid-code')).ok, false);
    assert.equal((await transport.connect({ baseUrl: 'http://user:pass@127.0.0.1:9999', token: 't' })).ok, false);
    assert.equal((await transport.connect({ baseUrl: 'ftp://127.0.0.1:9999', token: 't' })).ok, false);
    assert.equal((await transport.readSettings('demo.rw')).ok, false);
    assert.equal((await transport.saveSettings('demo.rw', '{}')).ok, false);
    assert.equal((await transport.readConfigScope('demo.rw', 's1')).ok, false);
    assert.equal((await transport.writeConfigScope('demo.rw', 's1', '{}')).ok, false);
    assert.equal((await transport.netFetch('demo.rw', 'https://example.com')).ok, false);
    assert.equal((await transport.secretsGet('demo.rw', 'k')).ok, false);

    bridge.bindSettingsPlugin('demo.rw', { fileName: 'prefs.json', maxBytes: 4096 });
    const saveRes = await bridge.port.saveSettings('demo.rw', JSON.stringify({ theme: 'dark', count: 3 }));
    assert.equal(saveRes.ok, true);
    const snap = bridge.loadPersistedSettings('demo.rw');
    assert.equal(snap.status, 'ok');
    assert.equal(snap.data.theme, 'dark');
    assert.equal(globalHijackHits, 0);
  } finally {
    globalThis.String = origString;
    globalThis.Boolean = origBoolean;
    globalThis.Number = origNumber;
    Date.prototype.toISOString = origDateIso;
  }
});

test('github-addon-installer resolvePluginSyncTempRoot detects cross-volume BigIntStats dev (100n vs 200n) and falls back to parentDir', () => {
  const tmpDir = makeTempDir('extenra-xdev-bigint-');
  try {
    const parentDir = path.join(tmpDir, 'plugins');
    const syncWorkDir = path.join(tmpDir, '.extenra-plugin-sync');
    fs.mkdirSync(parentDir, { recursive: true });

    const makeDevStat = (devBigInt) => ({
      isSymbolicLink: () => false,
      isDirectory: () => true,
      isFile: () => false,
      dev: devBigInt,
      ino: 1234n,
      nlink: 1n,
      size: 0n,
    });

    const resolvedParent = path.resolve(parentDir);
    const resolvedSyncWork = path.resolve(syncWorkDir);
    const xdevFs = {
      ...fs,
      lstatSync(p, opts) {
        const rp = path.resolve(p);
        if (rp === resolvedParent) return makeDevStat(100n);
        if (rp === resolvedSyncWork) return makeDevStat(200n);
        return fs.lstatSync(p, opts);
      },
    };

    const chosen = resolvePluginSyncTempRoot(parentDir, {
      fsSync: xdevFs,
    });
    assert.equal(path.resolve(chosen), resolvedParent);
  } finally {
    rmSafe(tmpDir);
  }
});

test('Exception handling contracts: config-bridge ENOSPC orphan lock prevention, asar-patcher corrupt meta backup protection, lifecycle isEnabled error classification, build version fail-fast, storage cause, port allocator diag, and spawnAppDetached nonexistent binary', async () => {
  const tmpDir = makeTempDir('extenra-exc-contracts-');
  try {
    // 1. config-bridge ENOSPC during advisory lock metadata write must fail closed & remove orphan 0-byte lock file
    const cfgPath = path.join(tmpDir, 'config.json');
    fs.writeFileSync(cfgPath, '{"v":1}\n', 'utf8');
    const enospcFs = {
      ...fs,
      writeSync() {
        const err = new Error('ENOSPC: no space left on device');
        err.code = 'ENOSPC';
        throw err;
      },
    };
    const firstWrite = writeFileScopeSnapshot('s1', { path: cfgPath }, 4096, '{"v":2}', {}, { fsImpl: enospcFs });
    assert.equal(firstWrite.ok, false);
    assert.equal(firstWrite.reason, 'ERR_CONFIG_LOCK_FAILED');
    assert.equal(fs.existsSync(`${cfgPath}.lock`), false, 'Orphan 0-byte lock file must be unlinked after ENOSPC');
    const secondWrite = await writeFileScopeSnapshotAsync('s1', { path: cfgPath }, 4096, '{"v":2}');
    assert.equal(secondWrite.ok, true, 'Subsequent write must succeed cleanly without ERR_CONFIG_LOCK_BUSY');

    // 2. asar-patcher pruneBackups must protect backups whose .orig.json metadata is corrupt/unparseable
    const backupsDir = path.join(tmpDir, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const protectedOrig = path.join(backupsDir, 'app-v1.0.0-aaaa.orig');
    fs.writeFileSync(protectedOrig, 'orig-protected-bytes', 'utf8');
    fs.writeFileSync(`${protectedOrig}.json`, '{corrupt-json', 'utf8');
    const missingShaOrig = path.join(backupsDir, 'app-v1.0.0-msha.orig');
    fs.writeFileSync(missingShaOrig, 'orig-missing-sha-bytes', 'utf8');
    fs.writeFileSync(`${missingShaOrig}.json`, JSON.stringify({ note: 'no-sha' }), 'utf8');
    const oversizeMetaOrig = path.join(backupsDir, 'app-v1.0.0-over.orig');
    fs.writeFileSync(oversizeMetaOrig, 'orig-oversize-meta-bytes', 'utf8');
    fs.writeFileSync(`${oversizeMetaOrig}.json`, 'x'.repeat(130000), 'utf8');
    const oldTime = new Date(Date.now() - 60000);
    fs.utimesSync(protectedOrig, oldTime, oldTime);
    fs.utimesSync(missingShaOrig, oldTime, oldTime);
    fs.utimesSync(oversizeMetaOrig, oldTime, oldTime);
    for (let i = 0; i < 3; i += 1) {
      const p = path.join(backupsDir, `app-v1.0.${i + 1}-bbbb${i}.orig`);
      fs.writeFileSync(p, `newer-${i}`, 'utf8');
      fs.writeFileSync(`${p}.json`, JSON.stringify({ sha256: `${i}`.repeat(64) }), 'utf8');
    }
    pruneBackups(backupsDir, { pinnedShas: [], activeOrigSha256: null }, 1);
    assert.equal(fs.existsSync(protectedOrig), true, 'Backup with corrupt .orig.json must be protected from pruning');
    assert.equal(fs.existsSync(missingShaOrig), true, 'Backup with missing sha256 field must be protected from pruning');
    assert.equal(fs.existsSync(oversizeMetaOrig), true, 'Backup with oversized unreadable .orig.json must be protected from pruning');

    // installAsarAddonHost precheck fail-closed paths (missing path, missing file, directory target)
    assert.equal(installAsarAddonHost({}, ANTIGRAVITY_HOST_PROFILE).status, 'SKIPPED_NO_ASAR');
    assert.equal(
      installAsarAddonHost({ ASAR_PATH: path.join(tmpDir, 'nope.asar') }, ANTIGRAVITY_HOST_PROFILE).status,
      'SKIPPED_NO_ASAR'
    );
    assert.equal(
      installAsarAddonHost({ ASAR_PATH: backupsDir }, ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ASAR_SYMLINK_FORBIDDEN'
    );

    // 3. update-reconciler spawnAppDetached & spawnAppDetachedAsync return launched:false for nonexistent executable
    const missingBin = path.join(tmpDir, 'does-not-exist-app.exe');
    const syncLaunch = spawnAppDetached(missingBin);
    assert.equal(syncLaunch.launched, false);
    assert.equal(syncLaunch.pid, null);
    assert.equal(syncLaunch.reason, 'ERR_APP_EXECUTABLE_NOT_FOUND');

    const asyncLaunch = await spawnAppDetachedAsync(missingBin);
    assert.equal(asyncLaunch.launched, false);
    assert.equal(asyncLaunch.pid, null);
    assert.equal(asyncLaunch.reason, 'ERR_APP_EXECUTABLE_NOT_FOUND');

    // runDetachedHandoffReconcile surfaces ackError when ACK file cannot be written
    const ackBlocker = path.join(tmpDir, 'ack-blocker');
    fs.writeFileSync(ackBlocker, 'file-not-dir', 'utf8');
    const handoffRes = await runDetachedHandoffReconcile(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) },
      { ackFilePath: path.join(ackBlocker, 'ack.tmp'), waitTimeoutMs: 20, pollIntervalMs: 5 }
    );
    assert.equal(typeof handoffRes.ackError, 'string');
    assert.ok(handoffRes.ackError.length > 0);

    // 4. loopback-port-allocator records diagnostic when getExtraDeniedPorts throws
    const diagEvents = [];
    const alloc = createLoopbackPortAllocator({
      hostDataDir: path.join(tmpDir, 'port-data'),
      getExtraDeniedPorts() {
        throw new Error('denied-port-boom');
      },
      recordDiag: (level, code, msg) => diagEvents.push({ level, code, msg }),
    });
    const probeRes = await alloc.allocateForPlugin(
      { pluginId: 'demo-port', allowLoopback: true, localLoopback: ['api'] },
      'api'
    );
    assert.equal(probeRes.ok, true);
    assert.ok(diagEvents.some((d) => d.code === 'ERR_EXTRA_DENIED_PORTS_FAILED'));
    alloc.dispose();

    // 5. plugin-storage-store preserves error cause on unsafe prototype key
    const store = createPluginStorageStore({ storageRootDir: path.join(tmpDir, 'storage') });
    const badProtoRes = store.writeBucket('demo.store', '{"__proto__":{"x":1}}');
    assert.equal(badProtoRes.ok, false);
    assert.equal(badProtoRes.reason, 'ERR_STORAGE_UNSAFE_PROTO_KEY');

    // 6. lifecycle-coordinator classifies isEnabled throw as rejected (not SKIPPED_DISABLED)
    const plan = planAddonExecution(
      [
        {
          source: 'demo.json',
          manifest: {
            schemaVersion: 3,
            pluginId: 'demo.enable.err',
            displayName: 'Demo Enable Err',
            version: '1.0.0',
            capabilities: ['renderer'],
            entry: { rendererScript: 'index.js' },
          },
        },
      ],
      {
        checkFilesExist: false,
        isEnabled() {
          throw new Error('config-store-corrupt');
        },
      }
    );
    assert.equal(plan.disabled.length, 0);
    assert.equal(plan.rejected.length, 1);
    assert.equal(plan.rejected[0].reason, 'ERR_LIFECYCLE_ENABLE_CHECK_FAILED');

    // 7. build-hub & build-remote fail fast on corrupt, missing, or versionless package.json
    const corruptPkg = path.join(tmpDir, 'bad-pkg.json');
    fs.writeFileSync(corruptPkg, '{not-json', 'utf8');
    const emptyVersionPkg = path.join(tmpDir, 'no-version-pkg.json');
    fs.writeFileSync(emptyVersionPkg, JSON.stringify({ name: 'extenra' }), 'utf8');
    assert.throws(() => readHostVersion(corruptPkg));
    assert.throws(() => readPackageVersion(corruptPkg));
    assert.throws(() => readHostVersion(emptyVersionPkg));
    assert.throws(() => readPackageVersion(emptyVersionPkg));
    assert.throws(() => readHostVersion(path.join(tmpDir, 'missing-pkg.json')));
    assert.throws(() => readPackageVersion(path.join(tmpDir, 'missing-pkg.json')));

    // 8. Async writers (settings-bridge & secrets-vault) succeed non-blockingly and preserve SECRETS_PERSISTENCE_MODES
    const sbAsync = await writeSettingsFileSnapshotAsync(tmpDir, { fileName: 'prefs.json', maxBytes: 4096 }, '{"a":1}');
    assert.equal(sbAsync.ok, true);
    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'secrets-vault.json'),
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s) => Buffer.from(s, 'utf8'),
        decryptString: (b) => b.toString('utf8'),
      },
    });
    const setSec = await vault.setSecretAsync(
      'demo.sec',
      { pluginId: 'demo.sec', maxKeys: 4, maxBytes: 1024, allowRead: true },
      'TOKEN',
      'abc'
    );
    assert.equal(setSec.ok, true);
    assert.equal(setSec.persistence, SECRETS_PERSISTENCE_MODES.OS_ENCRYPTED);
  } finally {
    rmSafe(tmpDir);
  }
});

test('Defense-in-depth FS safety: trailing dot/space rejection, case-insensitive env sanitization, and OS-neutral filesystem case probe', async () => {
  const tmpDir = makeTempDir('extenra-fs-depth-');
  try {
    // Windows trailing dot/space segments rejected fail-closed
    assert.equal(isUnsafePlatformPath(path.join(tmpDir, 'foo.')), true);
    assert.equal(isUnsafePlatformPath(path.join(tmpDir, 'foo ')), true);
    assert.equal(isUnsafePlatformPath(path.join(tmpDir, 'sub.', 'file.json')), true);
    assert.equal(isUnsafePlatformPath(path.join(tmpDir, 'normal.json')), false);

    // sanitizeChildSpawnEnv strips dangerous Node/Electron variables case-insensitively
    const cleaned = sanitizeChildSpawnEnv({
      PATH: '/usr/bin',
      ELECTRON_RUN_AS_NODE: '1',
      node_options: '--require /evil.js',
      Node_Extra_Ca_Certs: '/tmp/ca.pem',
      NODE_TLS_REJECT_UNAUTHORIZED: '0',
      SAFE_VAR: 'keep',
    });
    assert.equal(cleaned.PATH, '/usr/bin');
    assert.equal(cleaned.SAFE_VAR, 'keep');
    assert.equal('ELECTRON_RUN_AS_NODE' in cleaned, false);
    assert.equal('node_options' in cleaned, false);
    assert.equal('Node_Extra_Ca_Certs' in cleaned, false);
    assert.equal('NODE_TLS_REJECT_UNAUTHORIZED' in cleaned, false);

    // OS-neutral filesystem case-sensitivity probe agrees with direct lstat equivalence
    const probeFile = path.join(tmpDir, 'CaseProbe.txt');
    const otherFile = path.join(tmpDir, 'other-file.txt');
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    fs.writeFileSync(otherFile, 'other', 'utf8');
    const isCi = isFilesystemCaseInsensitiveAtPath(probeFile);
    assert.equal(arePathsEquivalentOnFs(probeFile, probeFile), true);
    assert.equal(arePathsEquivalentOnFs(probeFile, otherFile), false);
    assert.equal(arePathsEquivalentOnFs(probeFile, path.join(tmpDir, 'caseprobe.txt')), isCi);
    assert.equal(isFilesystemCaseInsensitiveAtPath(path.join(tmpDir, 'MissingDir', 'Sub.txt')), isCi);
    assert.equal(isFilesystemCaseInsensitiveAtPath(otherFile.toLowerCase()), isCi);
    assert.equal(isFilesystemCaseInsensitiveAtPath(''), false);
    assert.equal(arePathsEquivalentOnFs('', probeFile), false);
    assert.equal(arePathsEquivalentOnFs(path.join(tmpDir, 'nope-a'), path.join(tmpDir, 'nope-b')), false);
    assert.equal(
      arePathsEquivalentOnFs(path.join(tmpDir, 'nope-a'), path.join(tmpDir, 'nope-b'), {
        lstatSync: () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        realpathSync: (p) => path.resolve(p),
      }),
      false
    );
    assert.equal(
      arePathsEquivalentOnFs(path.join(tmpDir, 'nope-a'), path.join(tmpDir, 'nope-b'), {
        lstatSync: () => {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
      }),
      false
    );
    assert.equal(isFilesystemCaseInsensitiveAtPath('\\\\evil\\share\\x'), false);
    assert.equal(await unlinkTempNoFollowSafeAsync(''), false);
    const syncUnlinkFile = path.join(tmpDir, 'sync-unlink.tmp');
    fs.writeFileSync(syncUnlinkFile, 'x', 'utf8');
    assert.equal(
      await unlinkTempNoFollowSafeAsync(syncUnlinkFile, {
        lstatSync: (p, o) => fs.lstatSync(p, o),
        unlinkSync: () => {
          throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        },
      }),
      false
    );
    let syncUnlinked = false;
    const syncOnlyFs = {
      lstatSync: (p, o) => fs.lstatSync(p, o),
      unlinkSync: (p) => {
        syncUnlinked = true;
        return fs.unlinkSync(p);
      },
    };
    assert.equal(await unlinkTempNoFollowSafeAsync(syncUnlinkFile, syncOnlyFs), true);
    assert.equal(syncUnlinked, true);
    assert.equal(await unlinkTempNoFollowSafeAsync(syncUnlinkFile, syncOnlyFs), false);

    // config-bridge writeFileScopeSnapshotAsync CAS, invalid expectedSha256, and sync-only fsImpl fallback
    const asyncCfg = path.join(tmpDir, 'async-cfg.json');
    fs.writeFileSync(asyncCfg, '{"k":1}\n', 'utf8');
    const badShaType = await writeFileScopeSnapshotAsync('s1', { path: asyncCfg }, 4096, '{"k":2}', { expectedSha256: 12345 });
    assert.equal(badShaType.ok, false);
    assert.equal(badShaType.reason, 'ERR_INVALID_EXPECTED_SHA256');
    const casConflict = await writeFileScopeSnapshotAsync('s1', { path: asyncCfg }, 4096, '{"k":2}', { expectedSha256: 'mismatch' });
    assert.equal(casConflict.ok, false);
    assert.equal(casConflict.reason, 'ERR_CONFIG_CAS_CONFLICT');
    const syncFallbackFs = {
      lstatSync: (...a) => fs.lstatSync(...a),
      fstatSync: (...a) => fs.fstatSync(...a),
      realpathSync: fs.realpathSync,
      openSync: (...a) => fs.openSync(...a),
      readSync: (...a) => fs.readSync(...a),
      writeSync: (...a) => fs.writeSync(...a),
      closeSync: (...a) => fs.closeSync(...a),
      renameSync: (...a) => fs.renameSync(...a),
      unlinkSync: (...a) => fs.unlinkSync(...a),
      mkdirSync: (...a) => fs.mkdirSync(...a),
      readdirSync: (...a) => fs.readdirSync(...a),
    };
    const syncFallbackRes = await writeFileScopeSnapshotAsync('s1', { path: asyncCfg }, 4096, '{"k":3}', {}, { fsImpl: syncFallbackFs });
    assert.equal(syncFallbackRes.ok, true);

    // writeFileScopeSnapshotAsync tolerates fsyncSync failure, fails closed on unreadable target & blocked backupDir
    const fsyncFailFs = {
      ...syncFallbackFs,
      fsyncSync() {
        throw Object.assign(new Error('EINVAL: fsync unsupported'), { code: 'EINVAL' });
      },
    };
    assert.equal((await writeFileScopeSnapshotAsync('s1', { path: asyncCfg }, 4096, '{"k":4}', {}, { fsImpl: fsyncFailFs })).ok, true);
    const dirAsCfg = path.join(tmpDir, 'cfg-is-dir');
    fs.mkdirSync(dirAsCfg, { recursive: true });
    const dirWriteRes = await writeFileScopeSnapshotAsync('s1', { path: dirAsCfg }, 4096, '{"k":5}');
    assert.equal(dirWriteRes.ok, false);
    const blockedBackupDir = path.join(tmpDir, 'backup-blocker-file');
    fs.writeFileSync(blockedBackupDir, 'not-a-dir', 'utf8');
    const badBackupRes = await writeFileScopeSnapshotAsync('s1', { path: asyncCfg, backupDir: blockedBackupDir }, 4096, '{"k":6}');
    assert.equal(badBackupRes.ok, false);

    // ag-addon cmdInit refuses to overwrite hardlinked target file or directory target
    const initDir = path.join(tmpDir, 'sdk-hl-init');
    fs.mkdirSync(initDir, { recursive: true });
    const hlOrigin = path.join(tmpDir, 'hl-origin.json');
    fs.writeFileSync(hlOrigin, '{}', 'utf8');
    fs.linkSync(hlOrigin, path.join(initDir, 'addon-manifest.json'));
    const hlInitRes = cmdInit(initDir, 'demo.hl');
    assert.equal(hlInitRes.ok, false);
    assert.match(hlInitRes.errors.join(' '), /hardlinked/i);
    fs.unlinkSync(path.join(initDir, 'addon-manifest.json'));
    fs.mkdirSync(path.join(initDir, 'addon-manifest.json'));
    const dirInitRes = cmdInit(initDir, 'demo.hl');
    assert.equal(dirInitRes.ok, false);
    assert.match(dirInitRes.errors.join(' '), /non-regular/i);
    fs.rmdirSync(path.join(initDir, 'addon-manifest.json'));
    const okInitRes = cmdInit(initDir, 'demo.hl');
    assert.equal(okInitRes.ok, true);
    const okCheckRes = cmdCheck(initDir);
    assert.equal(okCheckRes.ok, true);
    // Non-MODULE_NOT_FOUND validator load error preserves diagnostic details
    const brokenValidatorPath = path.join(tmpDir, 'broken-validator.js');
    fs.writeFileSync(brokenValidatorPath, "throw new Error('VALIDATOR_SYNTAX_LOAD_BOOM');\n", 'utf8');
    const brokenCheckRes = cmdCheck(initDir, {
      validatorCandidates: [path.join(tmpDir, 'missing-validator.js'), brokenValidatorPath],
    });
    assert.equal(brokenCheckRes.ok, false);
    assert.match(brokenCheckRes.errors.join(' '), /VALIDATOR_SYNTAX_LOAD_BOOM/);
    assert.equal(cmdInit(initDir, 'host.forbidden').ok, false);
    assert.equal(cmdInit('\\\\evil-unc\\share\\dir', 'demo.ok').ok, false);

    // host-admin-service isCommandOnPath covers .exe, .cmd with JS entry, bare .cmd, UNC dir skip, and empty PATH
    const cmdDir = path.join(tmpDir, 'cmd-bin');
    fs.mkdirSync(cmdDir, { recursive: true });
    fs.writeFileSync(path.join(cmdDir, 'tool-direct.exe'), 'MZ', 'utf8');
    fs.writeFileSync(path.join(cmdDir, 'tool-shim-entry.js'), "'use strict';\n", 'utf8');
    fs.writeFileSync(
      path.join(cmdDir, 'tool-shim.cmd'),
      '@echo off\r\n"%_prog%" "%dp0%\\tool-shim-entry.js" %*\r\n',
      'utf8'
    );
    fs.writeFileSync(path.join(cmdDir, 'tool-bare.cmd'), '@echo off\r\n', 'utf8');
    assert.equal(isCommandOnPath('tool-direct', { pathEnv: cmdDir, pathExtEnv: '.EXE;.CMD' }), true);
    assert.equal(isCommandOnPath('tool-shim', { pathEnv: cmdDir, pathExtEnv: '.EXE;.CMD' }), true);
    assert.equal(isCommandOnPath('tool-bare', { pathEnv: cmdDir, pathExtEnv: '.EXE;.CMD' }), true);
    assert.equal(isCommandOnPath('tool-direct', { pathEnv: '\\\\evil\\share', pathExtEnv: '.EXE' }), false);
    assert.equal(isCommandOnPath('tool-direct', { pathEnv: '' }), false);

    // update-reconciler isPathInsideDir & resolveExternalNodeExecutable staged-host-bin discovery
    const hostDataDir = path.join(tmpDir, 'host-data-node');
    const stagedBinDir = path.join(hostDataDir, 'bin');
    fs.mkdirSync(stagedBinDir, { recursive: true });
    const stagedNodeName = process.env.PATHEXT && process.env.PATHEXT.toLowerCase().includes('.exe') ? 'node.exe' : 'node';
    const stagedNode = path.join(stagedBinDir, stagedNodeName);
    fs.writeFileSync(stagedNode, 'stub-node', 'utf8');
    const foundStaged = resolveExternalNodeExecutable({
      hostDataDir,
      appExecutablePath: path.join(tmpDir, 'instdir', 'app.exe'),
      currentExecPath: '',
      envPath: '',
    });
    assert.equal(foundStaged.ok, true);
    assert.equal(foundStaged.source, 'staged-host-bin');
    assert.equal(isPathInsideDir(stagedNode, hostDataDir), true);
    assert.equal(isPathInsideDir(probeFile, hostDataDir), false);

    // env-launcher-transport scrubOwnRequireFromNodeOptions removes matching --require path OS-neutrally
    const bootPath = path.join(tmpDir, 'BootStrap.js');
    fs.writeFileSync(bootPath, '// boot\n', 'utf8');
    const scrubbed = scrubOwnRequireFromNodeOptions(`--max-old-space-size=2048 --require "${bootPath}" --trace-warnings`, bootPath);
    assert.equal(scrubbed.includes('BootStrap.js'), false);
    assert.equal(scrubbed.includes('--max-old-space-size=2048'), true);
    assert.equal(scrubbed.includes('--trace-warnings'), true);
    // Relative / non-drive-letter path exercises OS-neutral lstat case probe directly
    const relTarget = './package.json';
    const scrubbedRel = scrubOwnRequireFromNodeOptions(`--require "${relTarget}" --trace-warnings`, './package.json');
    assert.equal(scrubbedRel.includes('package.json'), false);
    assert.equal(scrubbedRel.includes('--trace-warnings'), true);
    const scrubbedMissing = scrubOwnRequireFromNodeOptions('--require ./nonexistent-dir/boot.js --trace-warnings', './nonexistent-dir/boot.js');
    assert.equal(scrubbedMissing.includes('boot.js'), false);
  } finally {
    rmSafe(tmpDir);
  }
});

test('Async non-blocking filesystem helpers: syncInPlacePreservingData, renameWithTransientRetryAsync, unlinkTempNoFollowSafeAsync, and spawnAppDetached edge paths', async () => {
  const tmpDir = makeTempDir('extenra-async-fs-');
  try {
    // 1. syncInPlacePreservingData copies files & subdirs asynchronously, preserves existing data/, and prunes stale entries
    const stagedDir = path.join(tmpDir, 'staged');
    const targetDir = path.join(tmpDir, 'target');
    fs.mkdirSync(path.join(stagedDir, 'sub'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
    fs.mkdirSync(path.join(targetDir, 'stale-dir'), { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'index.js'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(stagedDir, 'sub', 'helper.js'), 'export const h = 1;\n', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'index.js'), 'export const v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'stale.txt'), 'remove-me', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'stale-dir', 'old.txt'), 'remove-dir', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'data', 'user-prefs.json'), '{"keep":true}', 'utf8');

    await syncInPlacePreservingData(stagedDir, targetDir);
    assert.equal(fs.readFileSync(path.join(targetDir, 'index.js'), 'utf8'), 'export const v = 2;\n');
    assert.equal(fs.readFileSync(path.join(targetDir, 'sub', 'helper.js'), 'utf8'), 'export const h = 1;\n');
    assert.equal(fs.readFileSync(path.join(targetDir, 'data', 'user-prefs.json'), 'utf8'), '{"keep":true}');
    assert.equal(fs.existsSync(path.join(targetDir, 'stale.txt')), false);
    assert.equal(fs.existsSync(path.join(targetDir, 'stale-dir')), false);

    // Hardlink in stagedDir is rejected fail-closed during async copy
    const hlSrc = path.join(tmpDir, 'external-hl.txt');
    fs.writeFileSync(hlSrc, 'sensitive', 'utf8');
    const hlStaged = path.join(stagedDir, 'hl.txt');
    fs.linkSync(hlSrc, hlStaged);
    await assert.rejects(() => syncInPlacePreservingData(stagedDir, targetDir), /ERR_HARDLINK_NOT_ALLOWED/);
    fs.unlinkSync(hlStaged);

    // 2. renameWithTransientRetryAsync & unlinkTempNoFollowSafeAsync with real fs.promises & custom async override
    const tmpA = path.join(tmpDir, 'a.tmp');
    const dstA = path.join(tmpDir, 'a.final');
    fs.writeFileSync(tmpA, 'hello', 'utf8');
    await renameWithTransientRetryAsync(tmpA, dstA);
    assert.equal(fs.readFileSync(dstA, 'utf8'), 'hello');
    assert.equal(await unlinkTempNoFollowSafeAsync(tmpA), false);
    const tmpB = path.join(tmpDir, 'b.tmp');
    fs.writeFileSync(tmpB, 'bye', 'utf8');
    assert.equal(await unlinkTempNoFollowSafeAsync(tmpB), true);
    assert.equal(fs.existsSync(tmpB), false);

    let customRenames = 0;
    const tmpC = path.join(tmpDir, 'c.tmp');
    const dstC = path.join(tmpDir, 'c.final');
    fs.writeFileSync(tmpC, 'retry-ok', 'utf8');
    const customAsyncFs = {
      promises: {
        async rename(s, d) {
          customRenames += 1;
          if (customRenames === 1) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          return fs.promises.rename(s, d);
        },
      },
    };
    await renameWithTransientRetryAsync(tmpC, dstC, { fsImpl: customAsyncFs, retryDelaysMs: [5, 10] });
    assert.equal(customRenames, 2);
    assert.equal(fs.readFileSync(dstC, 'utf8'), 'retry-ok');

    // 3. spawnAppDetached & spawnAppDetachedAsync reject directory path & unsafe UNC path
    const dirLaunch = spawnAppDetached(tmpDir);
    assert.equal(dirLaunch.launched, false);
    assert.equal(dirLaunch.reason, 'ERR_APP_EXECUTABLE_NOT_FILE');
    const uncLaunch = await spawnAppDetachedAsync('\\\\evil-host\\share\\app.exe');
    assert.equal(uncLaunch.launched, false);
    assert.equal(uncLaunch.reason, 'ERR_APP_EXECUTABLE_UNSAFE_PATH');
    const missingArgAsync = await spawnAppDetachedAsync(null);
    assert.equal(missingArgAsync.launched, false);
    assert.equal(missingArgAsync.reason, 'ERR_APP_EXECUTABLE_MISSING');
    const noPidMock = spawnAppDetached(path.join(tmpDir, 'mock-app'), () => ({ pid: undefined, on() {}, unref() {} }));
    assert.equal(noPidMock.launched, false);
    assert.equal(noPidMock.reason, 'ERR_APP_SPAWN_NO_PID');

    // spawnAppDetachedAsync delegates custom spawnFn cleanly and fails closed when OS rejects non-executable file
    const errEventSpawn = await spawnAppDetachedAsync(path.join(tmpDir, 'mock-app-err'), () => ({
      pid: null,
      on(evName, cb) {
        if (evName === 'error') cb(new Error('EACCES_SPAWN_ERR'));
      },
      unref() {},
    }));
    assert.equal(errEventSpawn.launched, false);
    assert.equal(errEventSpawn.reason, 'ERR_APP_SPAWN_FAILED');
    assert.match(errEventSpawn.error, /EACCES_SPAWN_ERR/);
    const plainChildSpawn = await spawnAppDetachedAsync(path.join(tmpDir, 'mock-app-plain'), () => ({
      pid: 4242,
      unref() {},
    }));
    assert.equal(plainChildSpawn.launched, true);
    assert.equal(plainChildSpawn.pid, 4242);
    const badBinary = path.join(tmpDir, 'not-a-valid-binary.exe');
    fs.writeFileSync(badBinary, 'not-an-executable-header', 'utf8');
    const badBinRes = await spawnAppDetachedAsync(badBinary);
    assert.equal(badBinRes.launched, false);

    // syncInPlacePreservingData tolerates destination chmod EPERM while still completing atomic copy
    const chmodStaged = path.join(tmpDir, 'chmod-staged');
    const chmodTarget = path.join(tmpDir, 'chmod-target');
    fs.mkdirSync(chmodStaged, { recursive: true });
    fs.mkdirSync(chmodTarget, { recursive: true });
    fs.writeFileSync(path.join(chmodStaged, 'a.js'), 'export const a = 2;\n', 'utf8');
    fs.writeFileSync(path.join(chmodTarget, 'a.js'), 'export const a = 1;\n', 'utf8');
    const chmodErrFsPromises = {
      ...fs.promises,
      async chmod() {
        throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
      },
    };
    await syncInPlacePreservingData(chmodStaged, chmodTarget, { fsPromises: chmodErrFsPromises });
    assert.equal(fs.readFileSync(path.join(chmodTarget, 'a.js'), 'utf8'), 'export const a = 2;\n');

    // Real executable spawn settles via 'spawn' event with valid pid
    const realSpawnRes = await spawnAppDetachedAsync(process.execPath);
    assert.equal(realSpawnRes.launched, true);
    assert.ok(Number.isInteger(realSpawnRes.pid) && realSpawnRes.pid > 0);
    try {
      process.kill(realSpawnRes.pid);
    } catch (_killErr) {
      // Child already exited cleanly on closed stdin.
    }

    // 4. syncInPlacePreservingData replaces file-vs-dir collisions and rejects destination hardlink fail-closed
    const stagedDir2 = path.join(tmpDir, 'staged2');
    const targetDir2 = path.join(tmpDir, 'target2');
    fs.mkdirSync(stagedDir2, { recursive: true });
    fs.mkdirSync(path.join(targetDir2, 'entry.js'), { recursive: true });
    fs.writeFileSync(path.join(stagedDir2, 'entry.js'), 'export const replaced = true;\n', 'utf8');
    await syncInPlacePreservingData(stagedDir2, targetDir2);
    assert.equal(fs.readFileSync(path.join(targetDir2, 'entry.js'), 'utf8'), 'export const replaced = true;\n');

    // Replace existing non-directory target file when copying directory
    const targetFileCollision = path.join(tmpDir, 'target-was-file');
    fs.writeFileSync(targetFileCollision, 'file-before', 'utf8');
    await syncInPlacePreservingData(stagedDir2, targetFileCollision);
    assert.equal(fs.readFileSync(path.join(targetFileCollision, 'entry.js'), 'utf8'), 'export const replaced = true;\n');

    const extTarget = path.join(tmpDir, 'ext-target.txt');
    fs.writeFileSync(extTarget, 'do-not-overwrite', 'utf8');
    const hlDst = path.join(targetDir2, 'hl-dst.txt');
    fs.linkSync(extTarget, hlDst);
    fs.writeFileSync(path.join(stagedDir2, 'hl-dst.txt'), 'new-data', 'utf8');
    await assert.rejects(() => syncInPlacePreservingData(stagedDir2, targetDir2), /ERR_HARDLINK_NOT_ALLOWED/);
    assert.equal(fs.readFileSync(extTarget, 'utf8'), 'do-not-overwrite');
    fs.unlinkSync(hlDst);
    fs.unlinkSync(path.join(stagedDir2, 'hl-dst.txt'));
  } finally {
    rmSafe(tmpDir);
  }
});

test('init-main decomposed IPC handlers enforce payload, origin, binding, clipboard, external URL, config, net, secrets, and storage fail-closed guards', async () => {
  const tmpDir = makeTempDir('extenra-init-ipc-');
  try {
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const settingsDataDir = path.join(tmpDir, 'host-data');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    fs.mkdirSync(settingsDataDir, { recursive: true });

    const app = new EventEmitter();
    app.isReady = () => true;
    app.whenReady = () => Promise.resolve();
    const defaultSession = { registerPreloadScript: () => 'preload-1' };
    const ipcOn = new Map();
    const ipcHandle = new Map();
    const ctrl = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir,
        settingsDataDir,
        trustPolicyPath: path.join(settingsDataDir, 'trust-policy.json'),
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        profile: { id: 'test-host', supportedCapabilities: ['renderer'] },
      },
      {
        app,
        session: { defaultSession },
        ipcMain: {
          on: (ch, fn) => ipcOn.set(ch, fn),
          handle: (ch, fn) => ipcHandle.set(ch, fn),
          removeHandler: (ch) => ipcHandle.delete(ch),
        },
        electron: {
          shell: { openExternal: async () => {} },
          clipboard: { writeText: () => {} },
        },
        disableUpdateScheduler: true,
      }
    );
    ctrl.start();

    const wc = new EventEmitter();
    wc.id = 202;
    wc.session = defaultSession;
    wc.isDestroyed = () => false;
    wc.getURL = () => 'http://127.0.0.1:4300/';
    wc.mainFrame = { url: 'http://127.0.0.1:4300/', origin: 'http://127.0.0.1:4300', parent: null, detached: false };
    let nonce = null;
    wc.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const m = scripts[0].code.match(/"claimNonce":"([^"]+)"/);
      if (m) nonce = m[1];
      return { ok: true, hasBridge: true };
    };
    app.emit('web-contents-created', {}, wc);
    wc.emit('dom-ready');
    await new Promise((r) => setTimeout(r, 30));

    const ev = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn.get(IPC_CHANNELS.CLAIM_NONCE)(ev, nonce);
    const docGenId = ev.returnValue.docGenId;
    assert.equal(ev.returnValue.ok, true);

    // Null payload & unbound rejections across config, net, ports, secrets, storage, clipboard, external URL
    for (const ch of [
      IPC_CHANNELS.PORTAL_CLAIM,
      IPC_CHANNELS.SAVE_SETTINGS,
      IPC_CHANNELS.CONFIG_READ,
      IPC_CHANNELS.CONFIG_WRITE,
      IPC_CHANNELS.CONFIG_REFRESH,
      IPC_CHANNELS.CONFIG_ACTION,
      IPC_CHANNELS.CONFIG_LIST_BACKUPS,
      IPC_CHANNELS.CONFIG_RESTORE_BACKUP,
      IPC_CHANNELS.NET_FETCH,
      IPC_CHANNELS.NET_FETCH_ABORT,
      IPC_CHANNELS.NET_PORT_RESOLVE,
      IPC_CHANNELS.NET_PORT_ALLOCATE,
      IPC_CHANNELS.NET_PORT_RELEASE,
      IPC_CHANNELS.NET_PORT_LIST,
      IPC_CHANNELS.CLIPBOARD_WRITE,
      IPC_CHANNELS.OPEN_EXTERNAL,
      IPC_CHANNELS.SECRETS_SET,
      IPC_CHANNELS.SECRETS_GET,
      IPC_CHANNELS.SECRETS_HAS,
      IPC_CHANNELS.SECRETS_DELETE,
      IPC_CHANNELS.SECRETS_LIST,
      IPC_CHANNELS.STORAGE_READ,
      IPC_CHANNELS.STORAGE_WRITE,
    ]) {
      const nullRes = await ipcHandle.get(ch)(ev, null);
      assert.equal(nullRes.ok, false, `${ch} must reject null payload`);
      assert.equal(nullRes.reason, 'ERR_INVALID_PAYLOAD');
      const badGen = await ipcHandle.get(ch)(ev, { docGenId: 999999 });
      assert.equal(badGen.ok, false, `${ch} must reject mismatched docGenId`);
    }

    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, { docGenId, pluginId: '', rawJson: null })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SAVE_SETTINGS)(ev, { docGenId, pluginId: 'missing', rawJson: '{}' })).reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, { docGenId, pluginId: '', scopeId: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_READ)(ev, { docGenId, pluginId: 'missing', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_WRITE)(ev, { docGenId, pluginId: 'missing', scopeId: 's1', rawJson: '{}' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_REFRESH)(ev, { docGenId, pluginId: 'missing', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_ACTION)(ev, { docGenId, pluginId: 'missing', scopeId: 's1', actionId: 'act' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_LIST_BACKUPS)(ev, { docGenId, pluginId: 'missing', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CONFIG_RESTORE_BACKUP)(ev, { docGenId, pluginId: 'missing', scopeId: 's1' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, { docGenId, pluginId: '', url: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH)(ev, { docGenId, pluginId: 'missing', url: 'https://example.com' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, { docGenId, pluginId: '', requestId: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_FETCH_ABORT)(ev, { docGenId, pluginId: 'missing', requestId: 'r1' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_PORT_RESOLVE)(ev, { docGenId, pluginId: '' })).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_PORT_RESOLVE)(ev, { docGenId, pluginId: 'missing', target: 'api' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_PORT_ALLOCATE)(ev, { docGenId, pluginId: 'missing', target: 'api' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_PORT_RELEASE)(ev, { docGenId, pluginId: 'missing', target: 'api' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.NET_PORT_LIST)(ev, { docGenId, pluginId: 'missing' })).reason, 'ERR_NET_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SECRETS_SET)(ev, { docGenId, pluginId: 'missing', key: 'k', value: 'v' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SECRETS_GET)(ev, { docGenId, pluginId: 'missing', key: 'k' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SECRETS_HAS)(ev, { docGenId, pluginId: 'missing', key: 'k' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SECRETS_DELETE)(ev, { docGenId, pluginId: 'missing', key: 'k' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.SECRETS_LIST)(ev, { docGenId, pluginId: 'missing' })).reason, 'ERR_SECRETS_NOT_DECLARED');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, { docGenId, text: 123 })).reason, 'ERR_INVALID_CLIPBOARD_TEXT');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev, { docGenId, text: 'hello' })).ok, true);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'http://example.com' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'https://user:pass@example.com' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await ipcHandle.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev, { docGenId, url: 'https://example.com/docs?lang=ko' })).ok, true);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PORTAL_CLAIM)(ev, { docGenId, claimId: 'p1', active: true })).ok, true);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PING)(ev, { docGenId })).ok, true);
    assert.equal((await ipcHandle.get(IPC_CHANNELS.PING)(ev, { docGenId: 999999 })).ok, false);

    // Sync IPC listeners (VERIFY_FRAME, CLAIM_NONCE, REPORT_ERROR) handle invalid/null payloads cleanly
    const vfEv = { sender: wc, senderFrame: wc.mainFrame, returnValue: null };
    ipcOn.get(IPC_CHANNELS.VERIFY_FRAME)(vfEv);
    assert.equal(vfEv.returnValue.ok, true);
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, null);
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, { docGenId: 999999, pluginId: 'p1', detail: 'bad' });
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, { docGenId, pluginId: 'p1', detail: 'err-detail' });

    ctrl.dispose();

    // Unavailable / throwing clipboard & openExternal paths on a second controller
    const ipcHandle2 = new Map();
    const ipcOn2 = new Map();
    const app2 = new EventEmitter();
    app2.isReady = () => true;
    app2.whenReady = () => Promise.resolve();
    const ctrl2 = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir,
        settingsDataDir,
        trustPolicyPath: path.join(settingsDataDir, 'trust-policy.json'),
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        profile: { id: 'test-host', supportedCapabilities: ['renderer'] },
      },
      {
        app: app2,
        session: { defaultSession },
        ipcMain: {
          on: (ch, fn) => ipcOn2.set(ch, fn),
          handle: (ch, fn) => ipcHandle2.set(ch, fn),
          removeHandler: (ch) => ipcHandle2.delete(ch),
        },
        electron: {
          shell: {
            openExternal: async () => {
              throw new Error('shell-boom');
            },
          },
          clipboard: {
            writeText: () => {
              throw new Error('clip-boom');
            },
          },
        },
        disableUpdateScheduler: true,
      }
    );
    ctrl2.start();
    const wc2 = new EventEmitter();
    wc2.id = 203;
    wc2.session = defaultSession;
    wc2.isDestroyed = () => false;
    wc2.getURL = () => 'http://127.0.0.1:4300/';
    wc2.mainFrame = { url: 'http://127.0.0.1:4300/', origin: 'http://127.0.0.1:4300', parent: null, detached: false };
    let nonce2 = null;
    wc2.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const m = scripts[0].code.match(/"claimNonce":"([^"]+)"/);
      if (m) nonce2 = m[1];
      return { ok: true, hasBridge: true };
    };
    app2.emit('web-contents-created', {}, wc2);
    wc2.emit('dom-ready');
    await new Promise((r) => setTimeout(r, 30));
    const ev2 = { sender: wc2, senderFrame: wc2.mainFrame, returnValue: null };
    ipcOn2.get(IPC_CHANNELS.CLAIM_NONCE)(ev2, nonce2);
    const gen2 = ev2.returnValue.docGenId;
    assert.equal((await ipcHandle2.get(IPC_CHANNELS.CLIPBOARD_WRITE)(ev2, { docGenId: gen2, text: 'hi' })).reason, 'ERR_CLIPBOARD_WRITE_FAILED');
    assert.equal((await ipcHandle2.get(IPC_CHANNELS.OPEN_EXTERNAL)(ev2, { docGenId: gen2, url: 'https://example.com' })).reason, 'ERR_OPEN_EXTERNAL_FAILED');
    ctrl2.dispose();

    // Bound trusted & restricted plugin IPC routing: CONFIG_REFRESH, CONFIG_ACTION empty actionId, and NET_PORT_* trust/lifecycle
    const boundAddonsDir = path.join(tmpDir, 'bound-addons.d');
    const boundPluginsRoot = path.join(tmpDir, 'bound-plugins');
    const boundDataDir = path.join(tmpDir, 'bound-host-data');
    const scopeFile = path.join(boundDataDir, 'managed-scope.json');
    fs.mkdirSync(path.join(boundPluginsRoot, 'demo.trusted'), { recursive: true });
    fs.mkdirSync(path.join(boundPluginsRoot, 'demo.restricted'), { recursive: true });
    fs.mkdirSync(boundAddonsDir, { recursive: true });
    fs.mkdirSync(boundDataDir, { recursive: true });
    fs.writeFileSync(scopeFile, '{"mode":"ok"}\n', 'utf8');
    const trustedRenderer = path.join(boundPluginsRoot, 'demo.trusted', 'index.js');
    const restrictedRenderer = path.join(boundPluginsRoot, 'demo.restricted', 'index.js');
    fs.writeFileSync(trustedRenderer, 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(restrictedRenderer, 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(boundAddonsDir, 'demo.trusted.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.trusted',
        displayName: 'Demo Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'index.js' },
        permissions: {
          configBridge: { scopes: [{ scopeId: 'demo:s1', access: 'rw' }] },
          net: { localLoopback: ['api'] },
        },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(boundAddonsDir, 'demo.restricted.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.restricted',
        displayName: 'Demo Restricted',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'index.js' },
        permissions: {
          net: { httpsHosts: ['example.com'] },
        },
      }),
      'utf8'
    );
    const crypto = require('node:crypto');
    const trustedSha = crypto.hash('sha256', fs.readFileSync(trustedRenderer), 'hex');
    const trustPolicyPath3 = path.join(boundDataDir, 'trust-policy.json');

    const ipcHandle3 = new Map();
    const ipcOn3 = new Map();
    const app3 = new EventEmitter();
    app3.isReady = () => true;
    app3.whenReady = () => Promise.resolve();
    const ctrl3 = createHostRuntimeController(
      {
        addonsDir: boundAddonsDir,
        pluginsRootDir: boundPluginsRoot,
        settingsDataDir: boundDataDir,
        trustPolicyPath: trustPolicyPath3,
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        configScopes: { 'demo:s1': { path: scopeFile, access: 'rw', maxBytes: 4096 } },
        profile: {
          id: 'test-host',
          supportedCapabilities: ['renderer'],
        },
      },
      {
        app: app3,
        session: { defaultSession },
        ipcMain: {
          on: (ch, fn) => ipcOn3.set(ch, fn),
          handle: (ch, fn) => ipcHandle3.set(ch, fn),
          removeHandler: (ch) => ipcHandle3.delete(ch),
        },
        disableUpdateScheduler: true,
      }
    );
    ctrl3.start();
    const approveRes3 = await ctrl3.approveAddonTrust('demo.trusted', {
      expectedRendererSha256: trustedSha,
    });
    assert.equal(approveRes3.ok, true);
    const wc3 = new EventEmitter();
    wc3.id = 204;
    wc3.session = defaultSession;
    wc3.isDestroyed = () => false;
    wc3.getURL = () => 'http://127.0.0.1:4300/';
    wc3.mainFrame = { url: 'http://127.0.0.1:4300/', origin: 'http://127.0.0.1:4300', parent: null, detached: false };
    let nonce3 = null;
    wc3.executeJavaScriptInIsolatedWorld = async (_wId, scripts) => {
      const m = scripts[0].code.match(/"claimNonce":"([^"]+)"/);
      if (m) nonce3 = m[1];
      return { ok: true, hasBridge: true, runNonce: 'run-nonce-bound' };
    };
    app3.emit('web-contents-created', {}, wc3);
    wc3.emit('dom-ready');
    await new Promise((r) => setTimeout(r, 80));
    const ev3 = { sender: wc3, senderFrame: wc3.mainFrame, returnValue: null };
    ipcOn3.get(IPC_CHANNELS.CLAIM_NONCE)(ev3, nonce3);
    const gen3 = ev3.returnValue.docGenId;
    assert.equal(ev3.returnValue.ok, true);

    // CONFIG_REFRESH succeeds or reports host refresh contract; CONFIG_ACTION rejects empty actionId fail-closed
    const refreshRes = await ipcHandle3.get(IPC_CHANNELS.CONFIG_REFRESH)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      scopeId: 'demo:s1',
    });
    assert.equal(refreshRes.scopeId, 'demo:s1');
    const emptyActionRes = await ipcHandle3.get(IPC_CHANNELS.CONFIG_ACTION)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      scopeId: 'demo:s1',
      actionId: '',
    });
    assert.equal(emptyActionRes.ok, false);
    assert.equal(emptyActionRes.reason, 'ERR_INVALID_PAYLOAD');

    // Restricted plugin with net capability (allowLoopback !== true) is denied port allocation fail-closed
    const restrictedPortRes = await ipcHandle3.get(IPC_CHANNELS.NET_PORT_RESOLVE)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.restricted',
      target: 'api',
    });
    assert.equal(restrictedPortRes.ok, false);
    assert.equal(restrictedPortRes.reason, 'ERR_PORT_ALLOC_TRUSTED_REQUIRED');

    // Trusted plugin executes full loopback port allocate -> resolve -> list -> release IPC lifecycle
    const allocRes = await ipcHandle3.get(IPC_CHANNELS.NET_PORT_ALLOCATE)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      target: 'api',
      forceRotate: false,
    });
    assert.equal(allocRes.ok, true);
    assert.equal(Number.isInteger(allocRes.port), true);
    const resolveRes = await ipcHandle3.get(IPC_CHANNELS.NET_PORT_RESOLVE)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      target: 'api',
    });
    assert.equal(resolveRes.ok, true);
    assert.equal(resolveRes.port, allocRes.port);
    const listRes = await ipcHandle3.get(IPC_CHANNELS.NET_PORT_LIST)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
    });
    assert.equal(listRes.ok, true);
    assert.ok(Array.isArray(listRes.ports) && listRes.ports.length >= 1);
    const releaseRes = await ipcHandle3.get(IPC_CHANNELS.NET_PORT_RELEASE)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      target: 'api',
    });
    assert.equal(releaseRes.ok, true);
    assert.equal(releaseRes.released, true);
    await ctrl3.dispose();
  } finally {
    rmSafe(tmpDir);
  }
});
