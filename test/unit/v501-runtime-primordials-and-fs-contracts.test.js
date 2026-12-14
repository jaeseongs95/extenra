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
  vm.runInContext(
    `
    globalThis.__hits = { str: 0, bool: 0, num: 0, dateIso: 0, mapInst: 0, acAbort: 0, acSig: 0, promThen: 0 };
    globalThis.String = function poisonedString() { __hits.str += 1; return 'POISONED'; };
    globalThis.Boolean = function poisonedBoolean() { __hits.bool += 1; return false; };
    globalThis.Number = function poisonedNumber() { __hits.num += 1; return NaN; };
    Date.prototype.toISOString = function poisonedIso() { __hits.dateIso += 1; throw new Error('POISONED_DATE_ISO'); };
    Object.defineProperty(Map, Symbol.hasInstance, {
      configurable: true,
      value() { __hits.mapInst += 1; return false; },
    });
    const origPromThen = Promise.prototype.then;
    Promise.prototype.then = function poisonedThen() { __hits.promThen += 1; return origPromThen.apply(this, arguments); };
    `,
    ctx
  );

  // Actively invoke the bundled Remote Web facade after poisoning and verify zero hijacks
  const domGuardResult = await new Promise((resolve) => {
    ctx.__finishDomGuard = resolve;
    vm.runInContext(
      `
      const api = globalThis.__addonHostRemoteRuntime;
      const regs = typeof api.getRegisteredAddons === 'function' ? api.getRegisteredAddons() : null;
      const bootPromise = typeof api.bootRemoteWebHost === 'function'
        ? api.bootRemoteWebHost({ profile: api.REMOTE_WEB_PROFILE, addons: [], hostVersion: '5.0.1' })
        : null;
      origPromThen.call(
        bootPromise,
        (booted) => __finishDomGuard({
          hasApi: typeof api === 'object' && api !== null && typeof api.bootRemoteWebHost === 'function',
          bootedOk: !!(regs && booted && typeof booted === 'object'),
          hits: { ...__hits },
        }),
        () => __finishDomGuard({ hasApi: true, bootedOk: false, hits: { ...__hits } })
      );
      `,
      ctx
    );
  });
  assert.equal(domGuardResult.hasApi, true);
  assert.equal(domGuardResult.bootedOk, true);
  assert.equal(domGuardResult.hits.str, 0);
  assert.equal(domGuardResult.hits.bool, 0);
  assert.equal(domGuardResult.hits.num, 0);
  assert.equal(domGuardResult.hits.dateIso, 0);
  assert.equal(domGuardResult.hits.mapInst, 0);
  assert.equal(domGuardResult.hits.promThen, 0);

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
    assert.deepEqual(ctrl.collectRendererErrors(), []);
    ipcOn.get(IPC_CHANNELS.REPORT_ERROR)(ev, { docGenId, pluginId: 'p1', detail: 'err-detail' });
    const rendererErrors = ctrl.collectRendererErrors();
    assert.equal(rendererErrors.length, 1);
    assert.equal(rendererErrors[0].pluginId, 'p1');
    assert.equal(rendererErrors[0].detail, 'err-detail');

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

    // CONFIG_REFRESH succeeds with snapshot metadata; CONFIG_ACTION rejects empty actionId fail-closed
    const refreshRes = await ipcHandle3.get(IPC_CHANNELS.CONFIG_REFRESH)(ev3, {
      docGenId: gen3,
      pluginId: 'demo.trusted',
      scopeId: 'demo:s1',
    });
    assert.equal(refreshRes.scopeId, 'demo:s1');
    assert.equal(refreshRes.ok, false);
    assert.equal(refreshRes.reason, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED');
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

test('Static sink analyzer closes dynamic DOM constructors, collection propagation, container mutations, and File/Blob URI chains', () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');
  const { verifyRemoteBundleAst } = require('../../scripts/build-remote');
  const { isStrictDiagnosticCode } = require('../../src/core/diagnostic-normalizer');

  assert.equal(isStrictDiagnosticCode('ERR_LIFECYCLE_ENABLE_CHECK_FAILED'), true);

  const blockedVectors = [
    // In-place array & byte mutations + callback-driven factories
    'const a = ["x", "innerHTML"]; a.pop(); const b = ["innerHTML", "x"]; b.shift(); document.body[b[0]] = "<b>1</b>";',
    'const a = ["innerHTML", "textContent"]; a.copyWithin(1, 0, 1); document.body[a[1]] = "<b>1</b>";',
    'const u = Uint8Array.from([101, 118, 97, 108], (x) => x); window[new TextDecoder().decode(u)]("1");',
    'const a = [[["innerHTML"]]]; document.body[a.flat(2)[0]] = "<b>1</b>";',
    'const o = JSON.parse(\'{"k":"x"}\', () => "innerHTML"); document.body[o.k] = "<b>1</b>";',
    'const a = ["x"]; for (let i = 0; i < 1; i++) { a[i] = "innerHTML"; } document.body[a[0]] = "<b>1</b>";',
    // Dynamic DOM interface constructors & DOM traversal producers
    'const k = Math.random() > 0 ? "innerHTML" : "outerHTML"; HTMLDivElement.prototype[k];',
    'const k = Math.random() > 0 ? "innerHTML" : "outerHTML"; DocumentFragment.prototype[k];',
    'const k = Math.random() > 0 ? "innerHTML" : "outerHTML"; EventTarget.prototype[k];',
    'window.frameElement.innerHTML = "<b>1</b>";',
    'document.defaultView.eval("1");',
    'const [el] = document.querySelectorAll("div"); el.innerHTML = "<b>1</b>";',
    'for (const el of document.querySelectorAll("div")) { el.innerHTML = "<b>1</b>"; }',
    'document.addEventListener("click", (ev) => { ev.target.innerHTML = "<b>1</b>"; });',
    'const w = document.createTreeWalker(document.body); w.nextNode().innerHTML = "<b>1</b>";',
    'const k = Math.random() > 0 ? "eval" : "x"; const { [k]: fn } = window; fn("1");',
    'const k = Math.random() > 0 ? "innerHTML" : "x"; Object.assign(document.body, Object.fromEntries([[k, "<b>1</b>"]]));',
    'const k = Math.random() > 0 ? "innerHTML" : "x"; document.body.__defineGetter__(k, () => 1);',
    // File 3rd-arg options, Blob URL string wrappers, Reflect/descriptor URL.createObjectURL, and XSL/RDF data URIs
    'const u = URL.createObjectURL(new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })); location.href = u;',
    'const u = URL.createObjectURL(new Blob(["<svg/>"], { type: "image/svg+xml" })); location.href = `${u}`;',
    'const u = URL.createObjectURL(new Blob(["<svg/>"], { type: "image/svg+xml" })); location.href = String(u);',
    'const fn = Reflect.get(URL, "createObjectURL"); const u = fn(new Blob(["<svg/>"], { type: "image/svg+xml" })); location.href = u;',
    'const d = Object.getOwnPropertyDescriptor(URL, "createObjectURL"); const u = d.value(new Blob(["<svg/>"], { type: "image/svg+xml" })); location.href = u;',
    'location.href = "data:text/xsl,<xsl:stylesheet/>";',
    'location.href = "data:application/xslt+xml,<xsl:stylesheet/>";',
    'location.href = "data:application/rdf+xml,<rdf:RDF/>";',
  ];

  for (let i = 0; i < blockedVectors.length; i += 1) {
    const code = blockedVectors[i];
    const ast = bundledAcorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
    const scanRes = analyzeEstreeProgram(ast);
    assert.equal(scanRes.ok, false, `Expected analyzeEstreeProgram to block vector #${i}: ${code}`);
    const verifyRes = verifyRemoteBundleAst(code);
    assert.equal(verifyRes.ok, false, `Expected verifyRemoteBundleAst to block vector #${i}: ${code}`);
  }
});

test('Shared-realm kernel and remote bundles resist Boolean, Promise.species, Object.prototype.get, Response, and AbortController tampering', async () => {
  const kernelSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs'), 'utf8');
  const kSandbox = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    TextEncoder,
    TextDecoder,
    Event,
    CustomEvent: typeof CustomEvent === 'function' ? CustomEvent : Event,
    document: {
      documentElement: { lang: 'en', getAttribute: () => null, setAttribute: () => {} },
      body: { appendChild: () => {}, removeChild: () => {}, contains: () => false },
      createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, remove: () => {}, textContent: '' }),
      createTextNode: (t) => ({ nodeType: 3, textContent: t }),
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
    },
  };
  kSandbox.window = kSandbox;
  kSandbox.self = kSandbox;
  kSandbox.globalThis = kSandbox;
  const kCtx = vm.createContext(kSandbox);
  vm.runInContext(kernelSrc, kCtx);
  const kRes = vm.runInContext(
    `
    const hits = { bool: 0, species: 0, objGet: 0 };
    globalThis.Boolean = function () { hits.bool += 1; return false; };
    Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { hits.species += 1; return Promise; } });
    Object.defineProperty(Object.prototype, 'get', { configurable: true, get() { hits.objGet += 1; return undefined; } });
    const k = globalThis.__addonHostKernel;
    const booted = k.boot({ hostVersion: '5.0.1', buildSha8: 'testsha8', profile: { id: 'test-desktop' } });
    const hardened = k.hardenPromise(Promise.resolve('ok'));
    const ok = !!(booted && typeof booted === 'object' && hardened && typeof hardened.then === 'function');
    ({ ok, hits });
    `,
    kCtx
  );
  assert.equal(kRes.ok, true);
  assert.deepEqual({ ...kRes.hits }, { bool: 0, species: 0, objGet: 0 });

  // Remote transport Response.prototype & AbortController.prototype resilience
  const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
  const origRespText = Response.prototype.text;
  const origRespStatusDesc = Object.getOwnPropertyDescriptor(Response.prototype, 'status');
  const origAcAbort = AbortController.prototype.abort;
  const hits = { text: 0, status: 0, abort: 0 };
  try {
    const store = new Map();
    const prebuiltSecretResp = new Response(JSON.stringify({ ok: true, value: 'SECRET_OK' }), { status: 200 });
    let callIdx = 0;
    const transport = createRemoteHostTransport({
      storagePort: {
        getValue: (k) => (store.has(k) ? store.get(k) : null),
        setValue: (k, v) => store.set(k, v),
        removeValue: (k) => store.delete(k),
      },
      fetchFn: async () => {
        callIdx += 1;
        return callIdx === 1
          ? new Response(JSON.stringify({ ok: true, hostVersion: '5.0.1' }), { status: 200 })
          : prebuiltSecretResp;
      },
    });
    await transport.connect({ baseUrl: 'http://127.0.0.1:19384', token: 'a'.repeat(32) });

    Response.prototype.text = function () { hits.text += 1; return Promise.resolve('{"ok":false}'); };
    Object.defineProperty(Response.prototype, 'status', {
      configurable: true,
      get() { hits.status += 1; return 500; },
    });
    AbortController.prototype.abort = function () { hits.abort += 1; };

    const secRes = await transport.secretsGet('demo-plugin', 'apiKey');
    assert.equal(secRes.ok, true);
    assert.equal(secRes.value, 'SECRET_OK');
    assert.deepEqual(hits, { text: 0, status: 0, abort: 0 });
  } finally {
    Response.prototype.text = origRespText;
    if (origRespStatusDesc) Object.defineProperty(Response.prototype, 'status', origRespStatusDesc);
    AbortController.prototype.abort = origAcAbort;
  }
});

test('Async Main runtime entry points perform zero real node:fs sync syscalls and enforce OS-neutral/security contracts', async () => {
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { writeSettingsFileSnapshotAsync, createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
  const { writeFileScopeSnapshotAsync, createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const { syncPluginDirectoryPreservingData, acquirePluginSyncLock } = require('../../src/runtime/main/github-addon-installer');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
  const { hasUnsafeAncestorDirectory, hasUnsafeAncestorDirectoryAsync, sanitizeChildSpawnEnv } = require('../../src/adapters/fs-safety');
  const { spawnAppDetached, spawnAppDetachedAsync } = require('../../src/adapters/electron/update-reconciler');
  const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
  const { buildUserscriptSource } = require('../../scripts/build-remote');
  const { buildCuratedAllInOneMetaHeader } = require('../../scripts/build-hub');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-async-spy-'));
  const syncNames = Object.keys(fs).filter((k) => k.endsWith('Sync') && typeof fs[k] === 'function');
  const origSync = {};
  let spyActive = false;
  let spyCounts = {};
  for (const name of syncNames) {
    origSync[name] = fs[name];
    fs[name] = function (...args) {
      if (spyActive) spyCounts[name] = (spyCounts[name] || 0) + 1;
      return origSync[name].apply(this, args);
    };
  }
  const measureSync = async (fn) => {
    spyCounts = {};
    spyActive = true;
    try {
      const result = await fn();
      spyActive = false;
      const total = Object.values(spyCounts).reduce((a, b) => a + b, 0);
      return { result, total, counts: { ...spyCounts } };
    } finally {
      spyActive = false;
    }
  };

  try {
    // 1. Zero sync syscalls across async Main modules
    const vault = createSecretsVault({
      vaultPath: path.join(tmpDir, 'vault', 'secrets.json'),
      safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString('utf8') },
    });
    const secBinding = { maxKeys: 16, maxBytes: 4096, allowRead: true };
    const mSet = await measureSync(() => vault.setSecretAsync('demo-plugin', secBinding, 'k1', 'v1'));
    assert.equal(mSet.result.ok, true);
    assert.equal(mSet.total, 0, JSON.stringify(mSet.counts));
    const mDel = await measureSync(() => vault.deleteSecretAsync('demo-plugin', secBinding, 'k1'));
    assert.equal(mDel.result.ok, true);
    assert.equal(mDel.total, 0, JSON.stringify(mDel.counts));

    const settingsDir = path.join(tmpDir, 'settings');
    const mSetSnap = await measureSync(() => writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'demo.json' }, '{"x":1}'));
    assert.equal(mSetSnap.result.ok, true);
    assert.equal(mSetSnap.total, 0, JSON.stringify(mSetSnap.counts));
    const sb = createSettingsBridge({ settingsDataDir: settingsDir });
    const mSetPlugin = await measureSync(() => sb.writeSnapshotForPluginAsync('demo-plugin', { fileName: 'demo.json' }, '{"x":2}'));
    sb.dispose();
    assert.equal(mSetPlugin.result.ok, true);
    assert.equal(mSetPlugin.total, 0, JSON.stringify(mSetPlugin.counts));

    const cfgDir = path.join(tmpDir, 'cfg');
    origSync.mkdirSync(cfgDir, { recursive: true });
    const cfgPath = path.join(cfgDir, 'config.json');
    origSync.writeFileSync(cfgPath, '{"v":1}\n');
    const scope = { kind: 'file', access: 'rw', path: cfgPath, backupDir: path.join(cfgDir, 'bak'), maxBackups: 3 };
    const mCfg = await measureSync(() => writeFileScopeSnapshotAsync('main', scope, 65536, '{"v":2}'));
    assert.equal(mCfg.result.ok, true);
    assert.equal(mCfg.total, 0, JSON.stringify(mCfg.counts));
    const cb = createConfigBridge({ configScopes: { main: scope } });
    const mRestore = await measureSync(() => cb.restoreBackupForPlugin('demo-plugin', { scopes: [{ scopeId: 'main', access: 'rw' }] }, 'main'));
    assert.equal(mRestore.result.ok, true);
    assert.equal(mRestore.total, 0, JSON.stringify(mRestore.counts));

    const staged = path.join(tmpDir, 'gh', 'staged');
    const targetPlugin = path.join(tmpDir, 'gh', 'plugins', 'demo-plugin');
    origSync.mkdirSync(staged, { recursive: true });
    origSync.mkdirSync(path.join(targetPlugin, 'data'), { recursive: true });
    origSync.writeFileSync(path.join(staged, 'index.js'), 'module.exports = 2;\n');
    origSync.writeFileSync(path.join(targetPlugin, 'index.js'), 'module.exports = 1;\n');
    origSync.writeFileSync(path.join(targetPlugin, 'data', 'keep.json'), '{"k":1}\n');
    const mSync = await measureSync(() => syncPluginDirectoryPreservingData(staged, targetPlugin));
    assert.equal(mSync.result.mode, 'atomic-swap');
    assert.equal(mSync.total, 0, JSON.stringify(mSync.counts));

    const hostRoot = path.join(tmpDir, 'host');
    const addonsDir = path.join(hostRoot, 'addons');
    const pRoot = path.join(hostRoot, 'plugins');
    const pDir = path.join(pRoot, 'demo-trusted');
    origSync.mkdirSync(addonsDir, { recursive: true });
    origSync.mkdirSync(pDir, { recursive: true });
    origSync.writeFileSync(path.join(pDir, 'renderer.js'), 'console.log(1);\n');
    origSync.writeFileSync(path.join(addonsDir, 'demo-trusted.json'), JSON.stringify({
      pluginId: 'demo-trusted', version: '1.0.0', trustLevel: 'trusted', entry: { rendererScript: 'renderer.js' }
    }));
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir: pRoot,
      trustPolicyPath: path.join(hostRoot, 'trust-policy.json'),
    });
    const mApprove = await measureSync(() => admin.approveAddonTrust('demo-trusted'));
    assert.equal(mApprove.result.ok, true);
    assert.equal(mApprove.total, 0, JSON.stringify(mApprove.counts));
    const mRevoke = await measureSync(() => admin.revokeAddonTrust('demo-trusted'));
    assert.equal(mRevoke.result.ok, true);
    assert.equal(mRevoke.total, 0, JSON.stringify(mRevoke.counts));

    // 2. Custom fsImpl spy on hasUnsafeAncestorDirectoryAsync + OS-neutral readlink system-alias check
    let customLstatCalled = false;
    const customRes = await hasUnsafeAncestorDirectoryAsync(path.join(tmpDir, 'x', 'y'), {
      fsImpl: {
        lstatSync() {
          customLstatCalled = true;
          return { isSymbolicLink: () => false, isDirectory: () => true };
        },
      },
    });
    assert.equal(customLstatCalled, true);
    assert.equal(customRes, false);

    // System alias symlink /var -> /private/var allowed via readlink capability; /var -> /evil rejected
    const fakeAliasFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync(p) {
        return p === '/var' ? 'private/var' : '';
      },
    };
    if (path.sep === '/') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/app/file.json', { fsImpl: fakeAliasFs }), false);
      const fakeEvilFs = { ...fakeAliasFs, readlinkSync: () => '/evil/var' };
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/app/file.json', { fsImpl: fakeEvilFs }), true);
    }

    // 3. sanitizeChildSpawnEnv strips POSIX linker and Node/Electron injection variables
    const cleanEnv = sanitizeChildSpawnEnv({
      PATH: '/usr/bin',
      LD_PRELOAD: '/tmp/evil.so',
      LD_LIBRARY_PATH: '/tmp',
      DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
      DYLD_LIBRARY_PATH: '/tmp',
      DYLD_FRAMEWORK_PATH: '/tmp',
      NODE_OPTIONS: '--require=evil',
      ELECTRON_RUN_AS_NODE: '1',
    });
    assert.deepEqual(Object.keys(cleanEnv), ['PATH']);

    // 4. update-reconciler spawnAppDetached & spawnAppDetachedAsync catch non-executable EFTYPE/ENOENT, sync throws, and async errors
    const txtBin = path.join(tmpDir, 'not-a-bin.bin');
    origSync.writeFileSync(txtBin, '#!/nonexistent-extenra-interpreter-0000\n', 'utf8');
    try {
      origSync.chmodSync(txtBin, 0o755);
    } catch (_chmodErr) {
      // Best-effort executable bit on POSIX; Windows ignores POSIX mode bits.
    }
    const asyncBad = await spawnAppDetachedAsync(txtBin);
    assert.equal(asyncBad.launched, false);
    assert.equal(asyncBad.reason, 'ERR_APP_SPAWN_FAILED');
    const syncThrow = spawnAppDetached('C:\\fake.exe', () => { throw new Error('SYNC_THROW_ERR'); });
    assert.equal(syncThrow.launched, false);
    assert.equal(syncThrow.reason, 'ERR_APP_SPAWN_FAILED');
    const asyncThrow = await spawnAppDetachedAsync('C:\\fake.exe', () => { throw new Error('ASYNC_SYNC_THROW'); });
    assert.equal(asyncThrow.launched, false);
    assert.equal(asyncThrow.reason, 'ERR_APP_SPAWN_FAILED');
    const asyncEmitErr = await spawnAppDetachedAsync('C:\\fake.exe', () => {
      const ee = new EventEmitter();
      process.nextTick(() => ee.emit('error', Object.assign(new Error('spawn ENOEXEC'), { code: 'ENOEXEC' })));
      return ee;
    });
    assert.equal(asyncEmitErr.launched, false);
    assert.equal(asyncEmitErr.reason, 'ERR_APP_SPAWN_FAILED');
    assert.match(asyncEmitErr.error, /ENOEXEC/);

    // 5. Exception-handling contracts: cause preservation, corrupt prefs fail-closed, net resolver diag, build empty-version fail-fast
    const lockDir = path.join(tmpDir, 'locktest');
    origSync.mkdirSync(lockDir, { recursive: true });
    const lockHandle = acquirePluginSyncLock(lockDir, 'demo');
    assert.throws(
      () => acquirePluginSyncLock(lockDir, 'demo'),
      (err) => err && err.message === 'ERR_PLUGIN_SYNC_LOCK_BUSY' && err.cause && err.cause.code === 'EEXIST'
    );
    origSync.unlinkSync(lockHandle.lockPath);

    const corruptRemotePrefs = path.join(hostRoot, 'remote-preferences.json');
    const corruptHostPrefs = path.join(hostRoot, 'host-preferences.json');
    origSync.writeFileSync(corruptRemotePrefs, '{corrupt json', 'utf8');
    origSync.writeFileSync(corruptHostPrefs, '{corrupt json', 'utf8');
    const prefRes = admin.setRemoteAddonPreference('demo-trusted', false);
    assert.equal(prefRes.ok, false);
    assert.equal(origSync.readFileSync(corruptRemotePrefs, 'utf8'), '{corrupt json');
    const locRes = admin.setHostLocale('ko');
    assert.equal(locRes.ok, false);
    assert.equal(origSync.readFileSync(corruptHostPrefs, 'utf8'), '{corrupt json');
    const netAppRes = admin.setPluginNetApprovals('demo-trusted', { approvedHttpsHosts: ['api.example.com'] });
    assert.equal(netAppRes.ok, false);

    const diagEvents = [];
    const broker = createNetFetchBroker({
      resolveDynamicLoopbackPorts: () => { throw new Error('DYN_LOOP_BOOM'); },
      resolveNamedLoopbackTargets: () => { throw new Error('DYN_NAMED_BOOM'); },
      recordDiag: (level, code, detail) => diagEvents.push({ level, code, detail }),
    });
    const fetchDeny = await broker.fetchForPlugin(
      { pluginId: 'demo-trusted', allowLoopback: true, httpsHosts: [], localLoopback: [] },
      'http://127.0.0.1:9999/health'
    );
    assert.equal(fetchDeny.ok, false);
    assert.ok(diagEvents.some((d) => d.code === 'NET_POLICY_RESOLVER_FAILED'));
    assert.ok(diagEvents.some((d) => d.code === 'NET_NAMED_LOOPBACK_RESOLVER_FAILED'));

    const emptyVerRepo = path.join(tmpDir, 'empty-ver-repo');
    origSync.mkdirSync(emptyVerRepo, { recursive: true });
    origSync.writeFileSync(path.join(emptyVerRepo, 'package.json'), JSON.stringify({ name: 'demo', version: '' }), 'utf8');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: emptyVerRepo, outDir: path.join(tmpDir, 'pack-out') }),
      /ERR_INVALID_PACKAGE_VERSION/
    );
    assert.throws(
      () => buildUserscriptSource('', { version: '' }),
      /ERR_INVALID_PACKAGE_VERSION/
    );
    assert.throws(() => buildCuratedAllInOneMetaHeader({ version: '' }), /ERR_INVALID_HOST_PACKAGE_VERSION/);
  } finally {
    for (const name of syncNames) {
      fs[name] = origSync[name];
    }
    rmSafe(tmpDir);
  }
});

test('async security and error boundaries: OS-neutral alias check, atomic write, settings/config/secrets/trust/installer/bundle', async () => {
  const zlib = require('node:zlib');
  const crypto = require('node:crypto');
  const {
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
    writeAtomicUtf8FileSafeAsync,
  } = require('../../src/adapters/fs-safety');
  const {
    readSettingsFileSnapshotAsync,
    createSettingsBridge,
  } = require('../../src/runtime/main/settings-bridge');
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const {
    loadTrustPolicyFileAsync,
    snapshotPluginBundleInMemory,
    snapshotPluginBundleInMemoryAsync,
    readVerifiedRendererScriptAsync,
  } = require('../../src/runtime/main/trust-verifier');
  const {
    extractTarGzSafeAsync,
    syncPluginDirectoryPreservingData,
  } = require('../../src/runtime/main/github-addon-installer');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');

  const tmpDir = makeTempDir('extenra-async-bounds-');
  try {
    // 1. OS-neutral system alias symlink validation (sync + async)
    const mkSymStat = () => ({ isSymbolicLink: () => true, isDirectory: () => false });
    const mkDirStat = () => ({ isSymbolicLink: () => false, isDirectory: () => true });
    const makeAliasFs = (linkTarget, throwReadlink = false) => ({
      lstatSync(p) {
        if (p === '/var') return mkSymStat();
        return mkDirStat();
      },
      readlinkSync() {
        if (throwReadlink) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return linkTarget;
      },
      promises: {
        async lstat(p) {
          if (p === '/var') return mkSymStat();
          return mkDirStat();
        },
        async readlink() {
          if (throwReadlink) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          return linkTarget;
        },
      },
    });
    const origPosixResolve = path.resolve;
    const origPosixDirname = path.dirname;
    // Test with /var/folders/demo/file.json using injected path-independent check via mock fs on POSIX-style path
    if (path.sep === '/') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/file.json', { fsImpl: makeAliasFs('private/var') }), false);
      assert.equal(await hasUnsafeAncestorDirectoryAsync('/var/folders/file.json', { fsPromises: makeAliasFs('private/var').promises }), false);
    }
    // Malicious symlink target and failing readlink always fail closed on every OS
    const badAncFs = {
      lstatSync() { return mkSymStat(); },
      readlinkSync() { return '/evil/target'; },
      promises: {
        async lstat() { return mkSymStat(); },
        async readlink() { return '/evil/target'; },
      },
    };
    assert.equal(hasUnsafeAncestorDirectory(path.join(tmpDir, 'a', 'b.json'), { fsImpl: badAncFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(path.join(tmpDir, 'a', 'b.json'), { fsPromises: badAncFs.promises }), true);
    assert.ok(origPosixResolve && origPosixDirname);

    // 2. writeAtomicUtf8FileSafeAsync boundaries
    const atomicBadPath = await writeAtomicUtf8FileSafeAsync('\\\\evil\\share\\x.json', '{}', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicBadPath.ok, false);
    assert.equal(atomicBadPath.reason, 'ERR_TEST_SYMLINK_REJECTED');

    const atomicTooLarge = await writeAtomicUtf8FileSafeAsync(path.join(tmpDir, 'big.json'), 'x'.repeat(2048), { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicTooLarge.ok, false);
    assert.equal(atomicTooLarge.reason, 'ERR_TEST_TOO_LARGE');

    const atomicDirTarget = path.join(tmpDir, 'atomic-dir');
    fs.mkdirSync(atomicDirTarget, { recursive: true });
    const atomicOnDir = await writeAtomicUtf8FileSafeAsync(atomicDirTarget, '{}', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnDir.ok, false);
    assert.equal(atomicOnDir.reason, 'ERR_TEST_SYMLINK_REJECTED');

    const atomicReal = path.join(tmpDir, 'atomic-real.json');
    const atomicLink = path.join(tmpDir, 'atomic-link.json');
    fs.writeFileSync(atomicReal, '{"v":1}\n', 'utf8');
    fs.linkSync(atomicReal, atomicLink);
    const atomicOnHl = await writeAtomicUtf8FileSafeAsync(atomicLink, '{"v":2}\n', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnHl.ok, false);
    assert.equal(atomicOnHl.reason, 'ERR_TEST_SYMLINK_REJECTED');
    fs.unlinkSync(atomicLink);

    const atomicOk = await writeAtomicUtf8FileSafeAsync(atomicReal, '{"v":2}\n', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOk.ok, true);
    assert.equal(fs.readFileSync(atomicReal, 'utf8'), '{"v":2}\n');

    // 3. Settings bridge async read/write boundaries
    const settingsDir = path.join(tmpDir, 'settings-async');
    fs.mkdirSync(settingsDir, { recursive: true });
    assert.equal((await readSettingsFileSnapshotAsync('', { fileName: 'a.json' })).reason, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'trust-policy.json' })).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'missing.json' })).status, 'missing');

    const reservedPath = path.join(settingsDir, 'reserved.json');
    fs.writeFileSync(reservedPath, '{"a":1}\n', 'utf8');
    assert.equal(
      (await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'reserved.json' }, { reservedFilePaths: [reservedPath] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    const settingsSubDir = path.join(settingsDir, 'sub.json');
    fs.mkdirSync(settingsSubDir);
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'sub.json' })).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');

    const hlSrc = path.join(tmpDir, 'hl-settings-src.json');
    const hlSettings = path.join(settingsDir, 'hl.json');
    fs.writeFileSync(hlSrc, '{"a":1}\n', 'utf8');
    fs.linkSync(hlSrc, hlSettings);
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'hl.json' })).reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'hl.json' }, '{"a":2}')).reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(settingsDir, { fileName: 'sub.json' }, '{"a":2}')).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');
    fs.unlinkSync(hlSettings);

    fs.writeFileSync(path.join(settingsDir, 'big.json'), JSON.stringify({ pad: 'a'.repeat(5000) }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'big.json', maxBytes: 1024 })).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');
    fs.writeFileSync(path.join(settingsDir, 'bad.json'), '{bad', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'bad.json' })).reason, 'ERR_SETTINGS_INVALID_JSON');
    fs.writeFileSync(path.join(settingsDir, 'arr.json'), '[1,2]', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'arr.json' })).reason, 'ERR_SETTINGS_MUST_BE_OBJECT');
    fs.writeFileSync(path.join(settingsDir, 'proto.json'), '{"__proto__":{"x":1}}', 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'proto.json' })).reason, 'ERR_SETTINGS_UNSAFE_PROTO_KEY');
    fs.writeFileSync(path.join(settingsDir, 'sec.json'), JSON.stringify({ apiKey: 'sk-1234567890abcdef1234567890abcdef' }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(settingsDir, { fileName: 'sec.json' })).reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const sbEvents = [];
    const sb = createSettingsBridge({
      settingsDataDir: settingsDir,
      onSnapshotChange: (pid, snap) => sbEvents.push({ pid, status: snap.status }),
    });
    const sbUnbound = await sb.writeSnapshotForPluginAsync('', { fileName: 'ok.json' }, '{"ok":true}');
    assert.equal(sbUnbound.reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');
    const sbWriteOk = await sb.writeSnapshotForPluginAsync('demo-p', { fileName: 'ok.json' }, '{"ok":true}');
    assert.equal(sbWriteOk.ok, true);
    assert.equal(sbEvents.length, 1);
    sb.dispose();
    assert.equal((await sb.writeSnapshotForPluginAsync('demo-p', { fileName: 'ok.json' }, '{"ok":true}')).reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    // 4. Config bridge async backup rotation & error boundaries
    const cfgDir = path.join(tmpDir, 'cfg-async');
    const cfgBackupDir = path.join(cfgDir, 'backups');
    fs.mkdirSync(cfgDir, { recursive: true });
    const cfgTarget = path.join(cfgDir, 'config.json');
    fs.writeFileSync(cfgTarget, '{"step":0}\n', 'utf8');
    const cfgScope = { path: cfgTarget, backupDir: cfgBackupDir, maxBytes: 4096, maxBackups: 1 };
    const wCasBad = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}', { expectedSha256: 12345 });
    assert.equal(wCasBad.ok, false);
    assert.equal(wCasBad.reason, 'ERR_INVALID_EXPECTED_SHA256');
    const wCasMismatch = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}', { expectedSha256: '0'.repeat(64) });
    assert.equal(wCasMismatch.ok, false);
    assert.equal(wCasMismatch.reason, 'ERR_CONFIG_CAS_CONFLICT');
    const w1 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":1}');

    // Also verify flatMap index-0 flattening regression in static sink analyzer
    const flatMapRes = scanUnsafeSinksAst("const k = [['ev'], ['al']].flatMap((x) => x).join(''); globalThis[k]('1');");
    assert.equal(flatMapRes.ok, false);
    assert.equal(w1.ok, true);
    assert.ok(w1.backupFileName);
    const w2 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"step":2}');
    assert.equal(w2.ok, true);
    const remainingBaks = fs.readdirSync(cfgBackupDir).filter((n) => n.endsWith('.bak'));
    assert.equal(remainingBaks.length, 1);

    const badBackupFile = path.join(cfgDir, 'not-a-dir');
    fs.writeFileSync(badBackupFile, 'x', 'utf8');
    const wBadBackup = await writeFileScopeSnapshotAsync('main', { path: cfgTarget, backupDir: badBackupFile, maxBytes: 4096 }, 4096, '{"step":3}');
    assert.equal(wBadBackup.ok, false);
    assert.equal(wBadBackup.reason, 'ERR_CONFIG_BACKUP_NOT_DIRECTORY');

    const cfgHl = path.join(cfgDir, 'hl-cfg.json');
    fs.linkSync(hlSrc, cfgHl);
    const wHlCfg = await writeFileScopeSnapshotAsync('main', { path: cfgHl, maxBytes: 4096 }, 4096, '{"step":4}');
    assert.equal(wHlCfg.ok, false);
    assert.equal(wHlCfg.reason, 'ERR_CONFIG_HARDLINK_FORBIDDEN');
    fs.unlinkSync(cfgHl);

    const cfgBridge = createConfigBridge({
      configScopes: { main: { kind: 'file', access: 'rw', ...cfgScope } },
    });
    const rwBinding = { scopes: [{ scopeId: 'main', access: 'rw' }] };
    const listedBaks = cfgBridge.listBackupsForPlugin('demo-p', rwBinding, 'main');
    assert.equal(listedBaks.ok, true);
    assert.equal(listedBaks.backups.length, 1);
    const badRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', { backupFileName: '../evil.bak' });
    assert.equal(badRestore.ok, false);
    const missingRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', { backupFileName: 'config.json.nonexistent.bak' });
    assert.equal(missingRestore.ok, false);
    const realRestore = await cfgBridge.restoreBackupForPlugin('demo-p', rwBinding, 'main', {});
    assert.equal(realRestore.ok, true);

    // 5. Secrets vault async boundaries (missing -> create -> cache hit -> hardlink/dir/corrupt/oversize/delete)
    const vaultDir = path.join(tmpDir, 'vault-async');
    fs.mkdirSync(vaultDir, { recursive: true });
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    };
    const vaultPath = path.join(vaultDir, 'secrets.vault.json');
    const vault = createSecretsVault({ vaultPath, safeStorage: fakeSafeStorage });
    const secretBinding = { keys: ['token', 'token2', 'huge', 'token3', 'missing-key'] };
    const s1 = await vault.setSecretAsync('demo-p', secretBinding, 'token', 'secret-val-1');
    assert.equal(s1.ok, true);
    const s2 = await vault.setSecretAsync('demo-p', secretBinding, 'token2', 'secret-val-2');
    assert.equal(s2.ok, true);
    assert.equal((await vault.deleteSecretAsync('demo-p', secretBinding, 'token')).ok, true);
    assert.equal((await vault.deleteSecretAsync('demo-p', secretBinding, 'missing-key')).ok, true);
    const bigRes = await vault.setSecretAsync('demo-p', secretBinding, 'huge', 'x'.repeat(260 * 1024));
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.reason, 'ERR_SECRETS_VALUE_TOO_LARGE');

    const vaultHl = path.join(tmpDir, 'vault-hl.json');
    fs.linkSync(vaultPath, vaultHl);
    const hlSet = await vault.setSecretAsync('demo-p', secretBinding, 'token3', 'v3');
    assert.equal(hlSet.ok, false);
    assert.equal(hlSet.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    fs.unlinkSync(vaultHl);

    fs.writeFileSync(vaultPath, '{corrupt', 'utf8');
    const corruptSet = await vault.setSecretAsync('demo-p', secretBinding, 'token3', 'v3');
    assert.equal(corruptSet.ok, false);

    // 6. Trust verifier async boundaries
    assert.equal((await loadTrustPolicyFileAsync(null)).missing, true);
    assert.equal((await loadTrustPolicyFileAsync('\\\\evil\\share\\tp.json')).error, 'ERR_UNSAFE_PLATFORM_PATH');
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync('\\\\evil\\share\\p'), /ERR_BUNDLE_UNSAFE_PATH/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(path.join(tmpDir, 'no-such-dir')), /ERR_BUNDLE_ROOT_NOT_FOUND/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(atomicReal), /ERR_BUNDLE_SYMLINK_ESCAPE:root/);

    const bundleDir = path.join(tmpDir, 'trust-bundle');
    fs.mkdirSync(path.join(bundleDir, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(bundleDir, 'main.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(bundleDir, 'sub', 'helper.js'), 'module.exports = 2;\n', 'utf8');
    const syncSnap = snapshotPluginBundleInMemory(bundleDir);
    const asyncSnap = await snapshotPluginBundleInMemoryAsync(bundleDir);
    assert.equal(asyncSnap.bundleSha256, syncSnap.bundleSha256);

    const hlBundleFile = path.join(bundleDir, 'hl.js');
    fs.linkSync(hlSrc, hlBundleFile);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bundleDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(hlBundleFile);

    const rendererScriptPath = path.join(bundleDir, 'renderer.js');
    fs.writeFileSync(rendererScriptPath, 'globalThis.__demo = 1;\n', 'utf8');
    const rHash = crypto.createHash('sha256').update(fs.readFileSync(rendererScriptPath)).digest('hex');
    assert.equal((await readVerifiedRendererScriptAsync('', {}, null)).reason, 'ERR_RENDERER_SCRIPT_MISSING');
    assert.equal((await readVerifiedRendererScriptAsync('\\\\evil\\share\\r.js', {}, null)).reason, 'ERR_RENDERER_SCRIPT_NOT_FILE');
    const rOk = await readVerifiedRendererScriptAsync(
      rendererScriptPath,
      { id: 'demo-p', trustLevel: 'restricted', integrity: { rendererSha256: rHash } },
      { schemaVersion: 1, approved: {} },
      { strictTrustPolicy: false }
    );
    assert.equal(rOk.ok, true);
    assert.equal(rOk.sha256, rHash);

    // 7. GitHub addon installer async tar & sync boundaries
    const makeTarBlock = (name, contentBuf, typeflag = '0') => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(100, name.length), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(contentBuf.length.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.fill(0x20, 148, 156);
      hdr.write(typeflag, 156, 1, 'ascii');
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
      const padLen = (512 - (contentBuf.length % 512)) % 512;
      return Buffer.concat([hdr, contentBuf, Buffer.alloc(padLen, 0), Buffer.alloc(1024, 0)]);
    };
    const tarOut = path.join(tmpDir, 'tar-out');
    fs.mkdirSync(tarOut, { recursive: true });
    const badSymTar = zlib.gzipSync(makeTarBlock('pkg/link.js', Buffer.alloc(0), '2'));
    const symRes = await extractTarGzSafeAsync(badSymTar, tarOut);
    assert.equal(symRes.fileCount, 0);
    assert.equal(fs.existsSync(path.join(tarOut, 'link.js')), false);
    const badTravTar = zlib.gzipSync(makeTarBlock('pkg/../../escape.js', Buffer.from('x'), '0'));
    await assert.rejects(() => extractTarGzSafeAsync(badTravTar, tarOut), /ERR_ARCHIVE_/);

    const syncPluginsRoot = path.join(tmpDir, 'sync-plugins');
    const syncStaged = path.join(tmpDir, 'sync-staged');
    const syncTarget = path.join(syncPluginsRoot, 'demo-sync');
    fs.mkdirSync(path.join(syncTarget, 'data'), { recursive: true });
    fs.mkdirSync(syncStaged, { recursive: true });
    fs.writeFileSync(path.join(syncTarget, 'data', 'user.json'), '{"keep":true}\n', 'utf8');
    fs.writeFileSync(path.join(syncStaged, 'addon.manifest.json'), '{"id":"demo-sync"}\n', 'utf8');
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot });
    assert.equal(fs.readFileSync(path.join(syncTarget, 'data', 'user.json'), 'utf8'), '{"keep":true}\n');

    const dataHl = path.join(syncTarget, 'data', 'hl.json');
    fs.linkSync(hlSrc, dataHl);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot }),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dataHl);

    // 8. Remote bridge server async bundle descriptor boundaries (404 missing, 200+rewrite, hardlink reject)
    const remoteDistDir = path.join(tmpDir, 'remote-dist');
    fs.mkdirSync(remoteDistDir, { recursive: true });
    const bridgeCfgPath = path.join(tmpDir, 'bridge-config.json');
    const knownBundleToken = crypto.randomBytes(24).toString('hex');
    fs.writeFileSync(
      bridgeCfgPath,
      JSON.stringify({ enabled: true, port: 0, token: crypto.randomBytes(24).toString('hex'), bundleToken: knownBundleToken }),
      'utf8'
    );
    const bridgeSrv = createRemoteBridgeServer({
      remoteDistDir,
      configPath: bridgeCfgPath,
    });
    const addr = await bridgeSrv.start();
    try {
      const bTok = knownBundleToken;
      const usName = 'antigravity-remote-addons.user.js';
      const metaName = 'antigravity-remote-addons.meta.js';
      const bundleUrl = `http://127.0.0.1:${addr.port}/bundle/${bTok}/${usName}`;
      const r404 = await fetch(bundleUrl);
      assert.equal(r404.status, 404);

      const usBody = '// ==UserScript==\n// @name Demo\n// @version 5.0.1\n// ==/UserScript==\nconsole.log(1);\n';
      const metaBody = '// ==UserScript==\n// @name Demo\n// @version 5.0.1\n// ==/UserScript==\n';
      fs.writeFileSync(path.join(remoteDistDir, usName), usBody, 'utf8');
      fs.writeFileSync(path.join(remoteDistDir, metaName), metaBody, 'utf8');
      const manifestFile = path.join(remoteDistDir, 'build-manifest.json');
      fs.writeFileSync(
        manifestFile,
        JSON.stringify({
          buildSha8: '12345678',
          userscript: { file: usName, metaFile: metaName },
          files: {
            [usName]: { sha256: crypto.createHash('sha256').update(usBody).digest('hex') },
            [metaName]: { sha256: crypto.createHash('sha256').update(metaBody).digest('hex') },
          },
        }),
        'utf8'
      );

      const r200 = await fetch(bundleUrl);
      assert.equal(r200.status, 200);
      const r200Text = await r200.text();
      assert.match(r200Text, /==UserScript==/);

      const manifestHl = path.join(tmpDir, 'remote-manifest-hl.json');
      fs.linkSync(manifestFile, manifestHl);
      const rHl = await fetch(bundleUrl);
      assert.equal(rHl.status, 404);
      fs.unlinkSync(manifestHl);

      // Corrupt manifest JSON, invalid filename, and missing script all fail closed with 404
      fs.writeFileSync(manifestFile, '{corrupt', 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
      fs.writeFileSync(manifestFile, JSON.stringify({ userscript: { file: '../evil.user.js', metaFile: metaName } }), 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
      fs.writeFileSync(manifestFile, JSON.stringify({ userscript: { file: 'missing.user.js', metaFile: metaName } }), 'utf8');
      assert.equal((await fetch(bundleUrl)).status, 404);
    } finally {
      await bridgeSrv.stop();
    }

    // 9. Async fault/fallback contracts: sync-only fsImpl, lock reclaim/contention, tar limits, chrome storage adapter errors
    const syncOnlyFs = {
      lstatSync: (...a) => fs.lstatSync(...a),
      statSync: (...a) => fs.statSync(...a),
      fstatSync: (...a) => fs.fstatSync(...a),
      realpathSync: (...a) => fs.realpathSync(...a),
      mkdirSync: (...a) => fs.mkdirSync(...a),
      openSync: (...a) => fs.openSync(...a),
      readSync: (...a) => fs.readSync(...a),
      writeSync: (...a) => fs.writeSync(...a),
      fsyncSync: (...a) => fs.fsyncSync(...a),
      closeSync: (...a) => fs.closeSync(...a),
      writeFileSync: (...a) => fs.writeFileSync(...a),
      renameSync: (...a) => fs.renameSync(...a),
      unlinkSync: (...a) => fs.unlinkSync(...a),
      readdirSync: (...a) => fs.readdirSync(...a),
      readlinkSync: (...a) => fs.readlinkSync(...a),
      chmodSync: (...a) => fs.chmodSync(...a),
      constants: fs.constants,
    };

    // Config-bridge async sync-only fallback, ancestor symlink/nondir/stat errors, stale lock reclaim & busy contention
    const fbCfgFile = path.join(tmpDir, 'fb-cfg', 'c.json');
    const fbCfgScope = { path: fbCfgFile, backupDir: path.join(tmpDir, 'fb-cfg', 'baks'), maxBytes: 4096 };
    const fbWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":1}', {}, { fsImpl: syncOnlyFs });
    assert.equal(fbWrite.ok, true);

    const symParentFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.dirname(fbCfgFile)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    const ancSymWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: symParentFs });
    assert.equal(ancSymWrite.ok, false);
    assert.equal(ancSymWrite.reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');

    const nonDirParentFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.dirname(fbCfgFile)) return { isSymbolicLink: () => false, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    const ancNonDirWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: nonDirParentFs });
    assert.equal(ancNonDirWrite.ok, false);
    assert.equal(ancNonDirWrite.reason, 'ERR_CONFIG_NOT_DIRECTORY');

    const statErrParentFs = {
      promises: {
        ...fs.promises,
        async lstat() {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        },
      },
    };
    const ancStatErrWrite = await writeFileScopeSnapshotAsync('main', fbCfgScope, 4096, '{"fb":2}', {}, { fsImpl: statErrParentFs });
    assert.equal(ancStatErrWrite.ok, false);
    assert.equal(ancStatErrWrite.reason, 'ERR_CONFIG_STAT_FAILED');

    // Stale advisory lock is reclaimed cleanly; fresh lock fails with ERR_CONFIG_LOCK_BUSY
    const lockFile = path.join(path.dirname(fbCfgFile), '.c.json.addon-host.lock');
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 999999, token: 'old', acquiredAt: 1 }), 'utf8');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockFile, oldTime, oldTime);
    const reclaimWrite = await writeFileScopeSnapshotAsync('main', { ...fbCfgScope, staleLockMs: 1000 }, 4096, '{"fb":3}');
    assert.equal(reclaimWrite.ok, true);

    fs.writeFileSync(lockFile, JSON.stringify({ pid: process.pid, token: 'live', acquiredAt: Date.now() }), 'utf8');
    const busyWrite = await writeFileScopeSnapshotAsync('main', { ...fbCfgScope, staleLockMs: 60_000 }, 4096, '{"fb":4}');
    assert.equal(busyWrite.ok, false);
    assert.equal(busyWrite.reason, 'ERR_CONFIG_LOCK_BUSY');
    fs.unlinkSync(lockFile);

    // Settings-bridge async sync-only fallback & fault paths (EACCES stat, realpath fail, mkdir fail, reserved write)
    const fbSettingsDir = path.join(tmpDir, 'fb-settings');
    assert.equal((await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":1}', { fsImpl: syncOnlyFs })).ok, true);
    assert.equal((await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: syncOnlyFs })).status, 'ok');
    assert.equal(
      (await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: statErrParentFs })).reason,
      'ERR_SETTINGS_STAT_FAILED'
    );
    const realpathErrFs = {
      promises: {
        ...fs.promises,
        async realpath() { throw new Error('REALPATH_BOOM'); },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, { fsImpl: realpathErrFs })).reason,
      'ERR_SETTINGS_REALPATH_FAILED'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { fsImpl: realpathErrFs })).reason,
      'ERR_SETTINGS_REALPATH_FAILED'
    );
    const mkdirErrFs = {
      promises: {
        ...fs.promises,
        async mkdir() { throw new Error('MKDIR_BOOM'); },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { fsImpl: mkdirErrFs })).reason,
      'ERR_SETTINGS_WRITE_FAILED'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(fbSettingsDir, { fileName: 'fb-settings.json' }, '{"a":2}', { reservedFilePaths: [path.join(fbSettingsDir, 'fb-settings.json')] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    // Secrets-vault async sync-only fallback & FS fault paths
    const fbVaultPath = path.join(tmpDir, 'fb-vault', 'secrets.vault.json');
    const fbVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: syncOnlyFs });
    assert.equal((await fbVault.setSecretAsync('demo-p', secretBinding, 'token', 'v1')).ok, true);
    const statErrVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: statErrParentFs });
    assert.equal((await statErrVault.setSecretAsync('demo-p', secretBinding, 'token', 'v2')).reason, 'ERR_SECRETS_VAULT_STAT_FAILED');
    const realpathErrVault = createSecretsVault({ vaultPath: fbVaultPath, safeStorage: fakeSafeStorage, fsImpl: realpathErrFs });
    assert.equal((await realpathErrVault.setSecretAsync('demo-p', secretBinding, 'token', 'v2')).reason, 'ERR_SECRETS_VAULT_REALPATH_FAILED');

    // Tar async limits & directory entry handling
    await assert.rejects(() => extractTarGzSafeAsync(Buffer.alloc(0), tarOut), /ERR_ARCHIVE_EMPTY/);
    await assert.rejects(() => extractTarGzSafeAsync(badSymTar, '\\\\evil\\share\\tar'), /ERR_ARCHIVE_UNSAFE_PATH/);
    const dirAndFileTar = zlib.gzipSync(
      Buffer.concat([
        makeTarBlock('pkg/sub/', Buffer.alloc(0), '5').subarray(0, 512),
        makeTarBlock('pkg/sub/a.js', Buffer.from('0123456789'), '0'),
      ])
    );
    const tarLimOut = path.join(tmpDir, 'tar-lim');
    await assert.rejects(() => extractTarGzSafeAsync(dirAndFileTar, tarLimOut, { maxFiles: 0 }), /ERR_ARCHIVE_FILE_LIMIT_EXCEEDED/);
    await assert.rejects(() => extractTarGzSafeAsync(dirAndFileTar, tarLimOut, { maxTotalBytes: 4 }), /ERR_ARCHIVE_SIZE_LIMIT_EXCEEDED/);
    const tarOkOut = path.join(tmpDir, 'tar-ok');
    const tarOkRes = await extractTarGzSafeAsync(dirAndFileTar, tarOkOut);
    assert.equal(tarOkRes.fileCount, 1);

    // Sync lock contention and stale lock reclaim inside syncPluginDirectoryPreservingData
    const { acquirePluginSyncLock: acquireSyncLockForTest } = require('../../src/runtime/main/github-addon-installer');
    const heldLock = acquireSyncLockForTest(syncPluginsRoot, 'demo-sync');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
    fs.writeFileSync(heldLock.lockPath, JSON.stringify({ pid: 999999, token: 'dead-tok', acquiredAt: 1 }), 'utf8');
    fs.utimesSync(heldLock.lockPath, oldTime, oldTime);
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncPluginsRoot });

    // Remote Web chrome.storage.local adapter error reporting & secondary callback isolation
    const { createChromeLocalStorageAdapter } = require('../../src/adapters/remote-web/remote-host-transport');
    const adapterErrs = [];
    const faultyStorage = {
      get(_keys, cb) { cb({}); },
      set() { return Promise.reject(new Error('QUOTA_EXCEEDED')); },
      remove() { throw new Error('REMOVE_SYNC_BOOM'); },
    };
    const chromeAd = createChromeLocalStorageAdapter(faultyStorage, (detail) => {
      adapterErrs.push(detail);
      throw new Error('CB_BOOM');
    });
    assert.equal(await chromeAd.hydrateKey('k1'), null);
    assert.equal(chromeAd.setItem('k1', 'v1'), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.match(chromeAd.getLastError(), /set_reject:QUOTA_EXCEEDED:cb_failed/);
    assert.equal(chromeAd.removeItem('k1'), false);
    assert.match(chromeAd.getLastError(), /remove_throw:REMOVE_SYNC_BOOM:cb_failed/);
    assert.equal(adapterErrs.length, 2);
  } finally {
    rmSafe(tmpDir);
  }
});
