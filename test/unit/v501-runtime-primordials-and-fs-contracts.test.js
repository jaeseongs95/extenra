'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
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
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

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

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = makeTempDir('extenra-t-');
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        rmSafe(tmpDir);
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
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
  const bundleDir = makeTempDir('extenra-t-');
  let domGuardResult;
  try {
    const bundlePath = path.join(bundleDir, 'remote-runtime.cjs');
    fs.writeFileSync(
      bundlePath,
      `'use strict';\nmodule.exports = function(module, exports) {\n${bundleSrc}\n};\n`,
      'utf8'
    );
    domGuardResult = await runIsolatedNodeCjs(
      `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origPromThen = Promise.prototype.then;
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
globalThis.document = {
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
};
globalThis.window = globalThis;
globalThis.self = globalThis;
const loadBundle = require(payload.bundlePath);
loadBundle(undefined, undefined);
const hits = { str: 0, bool: 0, num: 0, dateIso: 0, mapInst: 0, acAbort: 0, acSig: 0, promThen: 0 };
globalThis.String = function poisonedString() { hits.str += 1; return 'POISONED'; };
globalThis.Boolean = function poisonedBoolean() { hits.bool += 1; return false; };
globalThis.Number = function poisonedNumber() { hits.num += 1; return NaN; };
Date.prototype.toISOString = function poisonedIso() { hits.dateIso += 1; throw new Error('POISONED_DATE_ISO'); };
Object.defineProperty(Map, Symbol.hasInstance, {
  configurable: true,
  value() { hits.mapInst += 1; return false; },
});
Promise.prototype.then = function poisonedThen() { hits.promThen += 1; return origPromThen.apply(this, arguments); };
const api = globalThis.__addonHostRemoteRuntime;
const regs = typeof api.getRegisteredAddons === 'function' ? api.getRegisteredAddons() : null;
const bootPromise = typeof api.bootRemoteWebHost === 'function'
  ? api.bootRemoteWebHost({ profile: api.REMOTE_WEB_PROFILE, addons: [], hostVersion: '5.0.1' })
  : null;
origPromThen.call(
  bootPromise,
  (booted) => {
    writeOut(origJsonStringify({
      hasApi: typeof api === 'object' && api !== null && typeof api.bootRemoteWebHost === 'function',
      bootedOk: !!(regs && booted && typeof booted === 'object'),
      hits: { ...hits },
    }) + '\\n');
  },
  () => {
    writeOut(origJsonStringify({ hasApi: true, bootedOk: false, hits: { ...hits } }) + '\\n');
  }
);
`,
      { bundlePath }
    );
  } finally {
    rmSafe(bundleDir);
  }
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
            schemaVersion: 4,
            pluginId: 'demo.enable.err',
            displayName: 'Demo Enable Err',
            version: '1.0.0',
            capabilities: ['renderer'],
            entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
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
    for (let i = 0; i < 300 && !nonce; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(nonce, 'nonce must be issued after dom-ready');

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
    for (let i = 0; i < 300 && !nonce2; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.ok(nonce2, 'nonce2 must be issued after dom-ready');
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
    fs.mkdirSync(path.join(boundPluginsRoot, 'demo.trusted', 'src'), { recursive: true });
    fs.mkdirSync(path.join(boundPluginsRoot, 'demo.restricted', 'src'), { recursive: true });
    fs.mkdirSync(boundAddonsDir, { recursive: true });
    fs.mkdirSync(boundDataDir, { recursive: true });
    fs.writeFileSync(scopeFile, '{"mode":"ok"}\n', 'utf8');
    const trustedRenderer = path.join(boundPluginsRoot, 'demo.trusted', 'src', 'index.js');
    const restrictedRenderer = path.join(boundPluginsRoot, 'demo.restricted', 'src', 'index.js');
    fs.writeFileSync(trustedRenderer, 'module.exports = function mount() {};\n', 'utf8');
    fs.writeFileSync(restrictedRenderer, 'module.exports = function mount() {};\n', 'utf8');
    const boundBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    fs.writeFileSync(
      path.join(boundAddonsDir, 'demo.trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo.trusted',
        displayName: 'Demo Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: boundBundleSpec },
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
        schemaVersion: 4,
        pluginId: 'demo.restricted',
        displayName: 'Demo Restricted',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererBundle: boundBundleSpec },
        permissions: {
          net: { httpsHosts: ['example.com'] },
        },
      }),
      'utf8'
    );
    const trustedSha = snapshotRendererBundleInMemory(path.join(boundPluginsRoot, 'demo.trusted'), boundBundleSpec).bundleSha256;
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
      expectedRendererBundleSha256: trustedSha,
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
    for (let i = 0; i < 1000 && !(nonce3 && ctrl3.getAddonLifecycleStates()['demo.trusted'] === 'ACTIVE'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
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
  const kernelBundlePath = path.join(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');
  const kRes = await runIsolatedNodeCjs(
    `'use strict';
const fs = require('node:fs');
const payload = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const origJsonStringify = JSON.stringify;
const writeOut = process.stdout.write.bind(process.stdout);
globalThis.document = {
  documentElement: { lang: 'en', getAttribute: () => null, setAttribute: () => {} },
  body: { appendChild: () => {}, removeChild: () => {}, contains: () => false },
  createElement: () => ({ style: {}, setAttribute: () => {}, appendChild: () => {}, remove: () => {}, textContent: '' }),
  createTextNode: (t) => ({ nodeType: 3, textContent: t }),
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener: () => {},
};
if (typeof globalThis.CustomEvent !== 'function') globalThis.CustomEvent = globalThis.Event;
globalThis.window = globalThis;
globalThis.self = globalThis;
require(payload.kernelBundlePath);
const hits = { bool: 0, species: 0, objGet: 0 };
const origBool = globalThis.Boolean;
const origSpeciesDesc = Object.getOwnPropertyDescriptor(Promise, Symbol.species);
const origObjGetDesc = Object.getOwnPropertyDescriptor(Object.prototype, 'get');
try {
  globalThis.Boolean = function () { hits.bool += 1; return false; };
  Object.defineProperty(Promise, Symbol.species, { configurable: true, get() { hits.species += 1; return Promise; } });
  Object.defineProperty(Object.prototype, 'get', { configurable: true, get() { hits.objGet += 1; return undefined; } });
  const k = globalThis.__addonHostKernel;
  const booted = k.boot({ hostVersion: '5.0.1', buildSha8: 'testsha8', profile: { id: 'test-desktop' } });
  const hardened = k.hardenPromise(Promise.resolve('ok'));
  const ok = origBool(booted && typeof booted === 'object' && hardened && typeof hardened.then === 'function');
  writeOut(origJsonStringify({ ok, hits }) + '\\n');
} finally {
  globalThis.Boolean = origBool;
  if (origSpeciesDesc) Object.defineProperty(Promise, Symbol.species, origSpeciesDesc);
  else delete Promise[Symbol.species];
  if (origObjGetDesc) Object.defineProperty(Object.prototype, 'get', origObjGetDesc);
  else delete Object.prototype.get;
}
`,
    { kernelBundlePath }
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
    readVerifiedRendererBundle,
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
    assert.equal(atomicBadPath.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');

    const atomicTooLarge = await writeAtomicUtf8FileSafeAsync(path.join(tmpDir, 'big.json'), 'x'.repeat(2048), { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicTooLarge.ok, false);
    assert.equal(atomicTooLarge.reason, 'ERR_TEST_TOO_LARGE');

    const atomicDirTarget = path.join(tmpDir, 'atomic-dir');
    fs.mkdirSync(atomicDirTarget, { recursive: true });
    const atomicOnDir = await writeAtomicUtf8FileSafeAsync(atomicDirTarget, '{}', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnDir.ok, false);
    assert.equal(atomicOnDir.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');

    const atomicReal = path.join(tmpDir, 'atomic-real.json');
    const atomicLink = path.join(tmpDir, 'atomic-link.json');
    fs.writeFileSync(atomicReal, '{"v":1}\n', 'utf8');
    fs.linkSync(atomicReal, atomicLink);
    const atomicOnHl = await writeAtomicUtf8FileSafeAsync(atomicLink, '{"v":2}\n', { maxBytes: 1024, errPrefix: 'ERR_TEST' });
    assert.equal(atomicOnHl.ok, false);
    assert.equal(atomicOnHl.reason, 'ERR_TEST_NON_REGULAR_OR_SYMLINK');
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

    const bundleSrcDir = path.join(bundleDir, 'src');
    fs.mkdirSync(bundleSrcDir, { recursive: true });
    const rendererEntryPath = path.join(bundleSrcDir, 'index.js');
    fs.writeFileSync(rendererEntryPath, 'module.exports = function() { globalThis.__demo = 1; };\n', 'utf8');
    const rBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const rHash = snapshotRendererBundleInMemory(bundleDir, rBundleSpec).bundleSha256;
    assert.equal(readVerifiedRendererBundle('', {}, null).reason, 'ERR_MISSING_RENDERER_ENTRY');
    assert.equal(
      readVerifiedRendererBundle('\\\\evil\\share\\p', { entry: { rendererBundle: rBundleSpec } }, null).reason,
      'ERR_BUNDLE_UNSAFE_PATH'
    );
    const rOk = readVerifiedRendererBundle(
      bundleDir,
      {
        schemaVersion: 4,
        pluginId: 'demo-p',
        trustLevel: 'restricted',
        entry: { rendererBundle: rBundleSpec },
        integrity: { rendererBundleSha256: rHash },
      },
      { schemaVersion: 2, approved: {} },
      { strictTrustPolicy: false }
    );
    assert.equal(rOk.ok, true);
    assert.equal(rOk.bundleSha256, rHash);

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

test('Async Main services enforce trust approval/revocation, backup rotation/restore, watcher safety, vault confinement, sync temp root, and self-update integrity contracts', async () => {
  const crypto = require('node:crypto');
  const zlib = require('node:zlib');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const {
    createConfigBridge,
    readFileScopeSnapshot,
    writeFileScopeSnapshotAsync,
  } = require('../../src/runtime/main/config-bridge');
  const {
    createSettingsBridge,
    readSettingsFileSnapshotAsync,
    writeSettingsFileSnapshotAsync,
  } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { syncPluginDirectoryPreservingData } = require('../../src/runtime/main/github-addon-installer');
  const { applyHostUpdate, REQUIRED_RUNTIME_FILES } = require('../../src/runtime/main/host-self-updater');
  const {
    writeAtomicUtf8FileSafeAsync,
    readFileBoundedNoFollowAsync,
  } = require('../../src/adapters/fs-safety');
  const {
    loadTrustPolicyFileAsync,
    snapshotPluginBundleInMemoryAsync,
  } = require('../../src/runtime/main/trust-verifier');

  const tmpDir = makeTempDir('extenra-async-contracts-');
  try {
    // 1. host-admin-service async: approveAddonTrust, revokeAddonTrust, installAddonFromGitHub, update delegations, CLI meta
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const trustPolicyPath = path.join(tmpDir, 'host-data', 'trust-policy.json');
    const hostCliMetaPath = path.join(tmpDir, 'host-data', 'host-cli-meta.json');
    const cliEntryFile = path.join(tmpDir, 'bin', 'addon-host.js');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'demo.trusted', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'demo.hook', 'src'), { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'demo.hook', 'main'), { recursive: true });
    fs.mkdirSync(path.dirname(trustPolicyPath), { recursive: true });
    fs.mkdirSync(path.dirname(cliEntryFile), { recursive: true });
    fs.writeFileSync(cliEntryFile, '#!/usr/bin/env node\n', 'utf8');
    fs.writeFileSync(
      hostCliMetaPath,
      JSON.stringify({ cliEntryPath: cliEntryFile, nodeExecPath: process.execPath, updatedAt: '2026-12-14T00:00:00.000Z' }),
      'utf8'
    );

    const adminBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const trustedRendererPath = path.join(pluginsRootDir, 'demo.trusted', 'src', 'index.js');
    const hookRendererPath = path.join(pluginsRootDir, 'demo.hook', 'src', 'index.js');
    const hookMainPath = path.join(pluginsRootDir, 'demo.hook', 'main', 'main.js');
    fs.writeFileSync(trustedRendererPath, 'module.exports = function mount() {};\n', 'utf8');
    fs.writeFileSync(hookRendererPath, 'module.exports = function mount() {};\n', 'utf8');
    fs.writeFileSync(hookMainPath, 'module.exports = { register() {} };\n', 'utf8');
    const trustedRendererSha = snapshotRendererBundleInMemory(path.join(pluginsRootDir, 'demo.trusted'), adminBundleSpec).bundleSha256;
    const hookRendererSha = snapshotRendererBundleInMemory(path.join(pluginsRootDir, 'demo.hook'), adminBundleSpec, {
      mainHookScript: 'main/main.js',
    }).bundleSha256;

    // Named manifest with alternate filename exercises fallback scan in findRegisteredManifestForPluginAsync
    fs.writeFileSync(
      path.join(addonsDir, 'alt-trusted-file.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo.trusted',
        displayName: 'Demo Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: adminBundleSpec },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'demo.hook.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo.hook',
        displayName: 'Demo Hook',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: adminBundleSpec, mainHookScript: 'main/main.js' },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(addonsDir, 'demo.corrupt.json'), '{not-valid-json', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'demo.nodir.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo.nodir',
        displayName: 'Missing Dir',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: adminBundleSpec },
      }),
      'utf8'
    );
    fs.mkdirSync(path.join(pluginsRootDir, 'demo.norenderer', 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'demo.norenderer.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo.norenderer',
        displayName: 'Missing Renderer',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'missing.js', format: 'cjs' } },
      }),
      'utf8'
    );

    const noPolicyAdmin = createHostAdminService({
      addonsDir: null,
      pluginsRootDir,
      trustPolicyPath: null,
      hostCliMetaPath,
      hostVersion: '5.0.1',
    });
    assert.equal((await noPolicyAdmin.approveAddonTrust('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal((await noPolicyAdmin.approveAddonTrust('demo.trusted')).reason, 'ERR_TRUST_POLICY_PATH_UNCONFIGURED');
    assert.equal((await noPolicyAdmin.revokeAddonTrust('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal((await noPolicyAdmin.revokeAddonTrust('demo.trusted')).reason, 'ERR_TRUST_POLICY_PATH_UNCONFIGURED');

    let policyChangeCount = 0;
    let resolveSlowInstall = null;
    const fakeUpdateMgr = {
      getCachedState: () => ({ host: null, plugins: {}, trustedSources: { allowAll: false, owners: [] } }),
      getPluginSources: () => ({ plugins: {} }),
      recordPluginSource: () => {},
      checkAllUpdates: async () => ({ ok: true, host: { hasUpdate: false }, plugins: [] }),
      applyHostUpdate: async () => ({ ok: false, reason: 'ERR_HOST_UPDATE_UNSUPPORTED' }),
      applyPluginUpdate: async () => ({ ok: false, reason: 'ERR_PLUGIN_UPDATE_UNAVAILABLE' }),
      bindPluginSource: () => ({ ok: true }),
      updateTrustedSources: () => ({ ok: true }),
      getTrustedSources: () => ({ allowAll: false, owners: [] }),
    };
    const altManifestObj = JSON.parse(fs.readFileSync(path.join(addonsDir, 'alt-trusted-file.json'), 'utf8'));
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      hostCliMetaPath,
      pathEnv: '',
      hostVersion: '5.0.1',
      updateManager: fakeUpdateMgr,
      loadRawManifests: () => [{ filePath: path.join(addonsDir, 'alt-trusted-file.json'), manifest: altManifestObj }],
      onPolicyOrAddonsChanged: async () => {
        policyChangeCount += 1;
        return true;
      },
      githubInstaller: async ({ repoUrl }) => {
        if (repoUrl.includes('slow')) {
          return new Promise((resolve) => {
            resolveSlowInstall = () => resolve({ ok: true, pluginId: 'demo.slow', trustLevel: 'restricted' });
          });
        }
        if (repoUrl.includes('strict-err')) throw new Error('ERR_GITHUB_PRIVATE_IP_BLOCKED');
        if (repoUrl.includes('boom')) throw new Error('unexpected internal failure');
        return { ok: true, pluginId: 'demo.remote', trustLevel: 'restricted' };
      },
    });

    assert.equal((await admin.approveAddonTrust('demo.unregistered')).reason, 'ERR_MANIFEST_NOT_REGISTERED');
    assert.equal((await admin.approveAddonTrust('demo.corrupt')).reason, 'ERR_MANIFEST_INVALID_JSON');
    assert.equal((await admin.approveAddonTrust('demo.nodir')).reason, 'ERR_PLUGIN_DIR_NOT_FOUND');
    assert.equal((await admin.approveAddonTrust('demo.norenderer')).reason, 'ERR_BUNDLE_MODULE_NOT_FOUND');
    assert.equal(
      (await admin.approveAddonTrust('demo.trusted', { requireExpectedHashes: true })).reason,
      'ERR_TRUST_RENDERER_SHA_REQUIRED'
    );
    assert.equal(
      (await admin.approveAddonTrust('demo.trusted', { expectedRendererBundleSha256: '0'.repeat(64) })).reason,
      'ERR_TRUST_SHA_CHANGED'
    );
    const okTrusted = await admin.approveAddonTrust('demo.trusted', {
      requireExpectedHashes: true,
      expectedRendererBundleSha256: trustedRendererSha,
    });
    assert.equal(okTrusted.ok, true);
    assert.equal(okTrusted.record.rendererBundleSha256, trustedRendererSha);
    assert.equal(okTrusted.state.ok, true);
    assert.equal(okTrusted.state.remoteBundle.cliMetaError, null);
    assert.match(okTrusted.state.remoteBundle.buildCommand, /--build-remote/);

    assert.equal(
      (await admin.approveAddonTrust('demo.hook', { requireExpectedHashes: true, expectedRendererBundleSha256: hookRendererSha })).reason,
      'ERR_TRUST_MAIN_HOOK_SHA_REQUIRED'
    );
    assert.equal(
      (
        await admin.approveAddonTrust('demo.hook', {
          expectedRendererBundleSha256: hookRendererSha,
          expectedMainHookBundleSha256: 'f'.repeat(64),
        })
      ).reason,
      'ERR_TRUST_MAIN_HOOK_SHA_CHANGED'
    );
    const snapHook = await snapshotPluginBundleInMemoryAsync(path.join(pluginsRootDir, 'demo.hook'));
    const okHook = await admin.approveAddonTrust('demo.hook', {
      requireExpectedHashes: true,
      expectedRendererBundleSha256: hookRendererSha,
      expectedMainHookBundleSha256: snapHook.bundleSha256,
    });
    assert.equal(okHook.ok, true);
    assert.equal(okHook.record.mainHookBundleSha256, snapHook.bundleSha256);

    // Hardlink inside mainHook plugin fails snapshot fail-closed
    const extSeed = path.join(tmpDir, 'ext-seed.js');
    fs.writeFileSync(extSeed, 'module.exports = 1;\n', 'utf8');
    const hookHardlink = path.join(pluginsRootDir, 'demo.hook', 'linked.js');
    fs.linkSync(extSeed, hookHardlink);
    assert.equal((await admin.approveAddonTrust('demo.hook')).reason, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED');
    fs.unlinkSync(hookHardlink);

    // Revoke approved and already-absent plugin; corrupt trust policy fails closed
    const revOk = await admin.revokeAddonTrust('demo.trusted');
    assert.equal(revOk.ok, true);
    assert.equal(revOk.revoked, true);
    const revAbsent = await admin.revokeAddonTrust('demo.trusted');
    assert.equal(revAbsent.ok, true);
    assert.equal(revAbsent.revoked, false);

    fs.writeFileSync(trustPolicyPath, '{corrupt', 'utf8');
    assert.equal((await admin.approveAddonTrust('demo.trusted')).ok, false);
    assert.equal((await admin.revokeAddonTrust('demo.hook')).ok, false);
    fs.unlinkSync(trustPolicyPath);

    // CLI meta error states (missing cli entry, unsafe UNC path, corrupt JSON)
    fs.writeFileSync(hostCliMetaPath, JSON.stringify({ cliEntryPath: path.join(tmpDir, 'missing-cli.js') }), 'utf8');
    assert.equal((await admin.getStateAsync()).remoteBundle.cliMetaError, 'ERR_HOST_CLI_ENTRY_MISSING');
    fs.writeFileSync(hostCliMetaPath, JSON.stringify({ cliEntryPath: '\\\\evil\\share\\cli.js' }), 'utf8');
    assert.equal((await admin.getStateAsync()).remoteBundle.cliMetaError, 'ERR_HOST_CLI_ENTRY_INVALID');
    fs.writeFileSync(hostCliMetaPath, '{bad-meta', 'utf8');
    assert.ok(typeof (await admin.getStateAsync()).remoteBundle.cliMetaError === 'string');

    // Concurrent GitHub install busy guard, strict vs generic error normalization, and update delegations
    const slowPromise = admin.installAddonFromGitHub('https://github.com/org/slow');
    const busyInstall = await admin.installAddonFromGitHub('https://github.com/org/other');
    assert.equal(busyInstall.ok, false);
    assert.equal(busyInstall.reason, 'ERR_GITHUB_INSTALL_BUSY');
    resolveSlowInstall();
    assert.equal((await slowPromise).ok, true);
    assert.equal((await admin.installAddonFromGitHub('https://github.com/org/strict-err')).reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
    assert.equal((await admin.installAddonFromGitHub('https://github.com/org/boom')).reason, 'ERR_GITHUB_INSTALL_FAILED');
    assert.equal((await admin.checkUpdates()).ok, true);
    assert.equal((await admin.applyHostUpdate()).reason, 'ERR_HOST_UPDATE_UNSUPPORTED');
    assert.equal((await admin.applyPluginUpdate('demo.trusted')).reason, 'ERR_PLUGIN_UPDATE_UNAVAILABLE');
    assert.ok(policyChangeCount >= 4);

    // 2. config-bridge async: writePrivateBackupAsync, prepareConfigScopeWriteAsync, readFileScopeSnapshotAsync, list/restore backups
    const cfgDir = path.join(tmpDir, 'cfg-bridge');
    const cfgFile = path.join(cfgDir, 'app.json');
    const bakDir = path.join(cfgDir, 'backups');
    const cfgScope = { path: cfgFile, backupDir: bakDir, maxBackups: 1, maxBytes: 4096 };

    const w1 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":1}');
    assert.equal(w1.ok, true);
    assert.equal(w1.backupFileName, null);
    const w2 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":2}');
    assert.equal(w2.ok, true);
    assert.ok(typeof w2.backupFileName === 'string' && w2.backupFileName.startsWith('app.json.'));
    await new Promise((r) => setTimeout(r, 15));
    const w3 = await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":3}');
    assert.equal(w3.ok, true);
    const remainingBaks = fs.readdirSync(bakDir).filter((n) => n.startsWith('app.json.'));
    assert.equal(remainingBaks.length, 1);

    // Backup directory non-dir / symlink / mkdir-fail / realpath-fail / open-fail / readdir-fail
    const fileAsBakDir = path.join(cfgDir, 'not-a-dir');
    fs.writeFileSync(fileAsBakDir, 'x', 'utf8');
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { ...cfgScope, backupDir: fileAsBakDir }, 4096, '{"v":4}')).reason,
      'ERR_CONFIG_BACKUP_NOT_DIRECTORY'
    );
    const bakSymFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.resolve(bakDir)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":4}', {}, { fsImpl: bakSymFs })).reason,
      'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
    );
    const bakErrFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === path.resolve(bakDir)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":4}', {}, { fsImpl: bakErrFs })).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );
    const bakMkdirFailFs = {
      promises: {
        ...fs.promises,
        async mkdir(p, opts) {
          if (p === path.resolve(path.join(cfgDir, 'new-baks'))) throw new Error('MKDIR_BAK_FAIL');
          return fs.promises.mkdir(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { ...cfgScope, backupDir: path.join(cfgDir, 'new-baks') }, 4096, '{"v":4}', {}, { fsImpl: bakMkdirFailFs })).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );
    const bakRealpathFailFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (p === path.resolve(bakDir)) throw new Error('RP_BAK_FAIL');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":4}', {}, { fsImpl: bakRealpathFailFs })).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );
    const bakOpenFailFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          if (String(p).includes(path.basename(bakDir))) throw new Error('OPEN_BAK_FAIL');
          return fs.promises.open(p, flags, mode);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":4}', {}, { fsImpl: bakOpenFailFs })).reason,
      'ERR_CONFIG_BACKUP_FAILED'
    );
    const bakReaddirFailFs = {
      promises: {
        ...fs.promises,
        async readdir() { throw new Error('READDIR_ROT_FAIL'); },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":4}', {}, { fsImpl: bakReaddirFailFs })).ok,
      true
    );

    // prepareConfigScopeWriteAsync: reserved path, mkdir error, realpath error
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":5}', {}, { reservedKeys: new Set([cfgFile.toLowerCase(), cfgFile]) })).reason,
      'ERR_CONFIG_RESERVED_PATH'
    );
    const cfgMkdirFailFs = {
      promises: {
        ...fs.promises,
        async mkdir() { throw new Error('CFG_MKDIR_FAIL'); },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":5}', {}, { fsImpl: cfgMkdirFailFs })).reason,
      'ERR_CONFIG_WRITE_FAILED'
    );
    const cfgRealpathFailFs = {
      promises: {
        ...fs.promises,
        async realpath() { throw new Error('CFG_RP_FAIL'); },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', cfgScope, 4096, '{"v":5}', {}, { fsImpl: cfgRealpathFailFs })).reason,
      'ERR_CONFIG_REALPATH_FAILED'
    );

    // readFileScopeSnapshot: missing, reserved, directory, invalid JSON
    assert.equal(readFileScopeSnapshot('main', { path: path.join(cfgDir, 'missing.json') }, 4096).status, 'missing');
    assert.equal(
      readFileScopeSnapshot('main', cfgScope, 4096, { reservedKeys: new Set([cfgFile.toLowerCase(), cfgFile]) }).reason,
      'ERR_CONFIG_RESERVED_PATH'
    );
    assert.equal(readFileScopeSnapshot('main', { path: cfgDir }, 4096).reason, 'ERR_CONFIG_NOT_REGULAR_FILE');
    const badJsonCfg = path.join(cfgDir, 'corrupt.json');
    fs.writeFileSync(badJsonCfg, '{corrupt', 'utf8');
    const badJsonRead = readFileScopeSnapshot('main', { path: badJsonCfg }, 4096);
    assert.equal(badJsonRead.status, 'error');
    assert.equal(badJsonRead.reason, 'ERR_CONFIG_INVALID_JSON');

    // createConfigBridge writeScopeForPluginAsync & restoreBackupForPlugin (exercising listBackupsForPluginAsync & resolveBackupDirContextAsync)
    const rwBinding = { scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }] };
    const noBakBridge = createConfigBridge({ configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw' } } });
    assert.equal((await noBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUPS_UNSUPPORTED');
    assert.equal((await noBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:missing')).reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');

    const emptyBakBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', backupDir: path.join(cfgDir, 'no-such-bak') } },
    });
    assert.equal((await emptyBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');

    const failListBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw' } },
      fsImpl: bakReaddirFailFs,
    });
    assert.equal((await failListBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_LIST_FAILED');

    const failRpBakBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw' } },
      fsImpl: bakRealpathFailFs,
    });
    assert.equal((await failRpBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_REALPATH_FAILED');

    const failStatBakBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw' } },
      fsImpl: bakErrFs,
    });
    assert.equal((await failStatBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_STAT_FAILED');

    const symBakBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw' } },
      fsImpl: bakSymFs,
    });
    assert.equal((await symBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN');

    const nonDirBakBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw', backupDir: fileAsBakDir } },
    });
    assert.equal((await nonDirBakBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_NOT_DIRECTORY');

    const cfgBridge = createConfigBridge({ configScopes: { 's:rw': { kind: 'file', ...cfgScope, access: 'rw' } } });
    const listed = cfgBridge.listBackupsForPlugin('p1', rwBinding, 's:rw');
    assert.equal(listed.ok, true);
    assert.ok(listed.backups.length >= 1);
    assert.equal(
      (await cfgBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw', { backupFileName: '../evil.bak' })).reason,
      'ERR_CONFIG_INVALID_BACKUP_NAME'
    );
    assert.equal(
      (await cfgBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw', { backupFileName: 'app.json.20990101T000000000Z.000000.bak' })).reason,
      'ERR_CONFIG_INVALID_BACKUP_NAME'
    );
    assert.equal(
      (await cfgBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw', { backupFileName: 'app.json.2099-01-01T00-00-00-000Z.00000000.bak' })).reason,
      'ERR_CONFIG_BACKUP_NOT_FOUND'
    );
    const badBakName = 'app.json.2026-01-01T00-00-00-000Z.abcdef01.bak';
    fs.writeFileSync(path.join(bakDir, badBakName), '{bad-json', 'utf8');
    assert.equal(
      (await cfgBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw', { backupFileName: badBakName })).reason,
      'ERR_CONFIG_INVALID_JSON'
    );
    fs.unlinkSync(path.join(bakDir, badBakName));
    // Auto-select latest backup via listBackupsForPluginAsync when backupFileName is omitted
    const restoredAuto = await cfgBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw');
    assert.equal(restoredAuto.ok, true);
    assert.equal(JSON.parse(fs.readFileSync(cfgFile, 'utf8')).v, 3);
    const viaBridgeWrite = await cfgBridge.writeScopeForPluginAsync('p1', rwBinding, 's:rw', '{"v":9}');
    assert.equal(viaBridgeWrite.ok, true);
    assert.equal(viaBridgeWrite.snapshot.data.v, 9);

    // 3. settings-bridge async: writeSnapshotForPluginAsync, ensureWatcherAsync unsafe/error/valid paths, hardlink/dir rejections
    const sbDir = path.join(tmpDir, 'sb-async');
    fs.mkdirSync(sbDir, { recursive: true });
    const sbGood = createSettingsBridge({ settingsDataDir: sbDir, debounceMs: 10 });
    const sbFailWrite = await sbGood.writeSnapshotForPluginAsync('p1', { fileName: 'bad/name.json' }, '{"a":1}');
    assert.equal(sbFailWrite.ok, false);
    const sbOkWrite = await sbGood.writeSnapshotForPluginAsync('p1', { fileName: 'prefs.json', maxBytes: 4096 }, '{"theme":"dark"}');
    assert.equal(sbOkWrite.ok, true);
    assert.equal(sbOkWrite.snapshot.data.theme, 'dark');
    sbGood.dispose();

    const sbUnsafe = createSettingsBridge({ settingsDataDir: '\\\\evil\\share\\settings' });
    assert.equal((await sbUnsafe.writeSnapshotForPluginAsync('p1', { fileName: 'prefs.json' }, '{}')).ok, false);
    sbUnsafe.dispose();

    let sbWatchLstatHits = 0;
    const sbStatErrFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (p === sbDir && (!opts || !opts.bigint)) {
            sbWatchLstatHits += 1;
            if (sbWatchLstatHits >= 3) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          }
          return fs.promises.lstat(p, opts);
        },
      },
      watch: () => { throw new Error('should not watch on stat error'); },
    };
    const sbWatchErr = createSettingsBridge({ settingsDataDir: sbDir, fsImpl: sbStatErrFs });
    const sbWatchWriteRes = await sbWatchErr.writeSnapshotForPluginAsync('p1', { fileName: 'prefs.json' }, '{"ok":true}');
    assert.equal(sbWatchWriteRes.ok, true);
    assert.ok(sbWatchLstatHits >= 3);
    sbWatchErr.dispose();

    // Existing hardlink and directory rejected by settings-bridge async
    const sbHlSrc = path.join(tmpDir, 'sb-hl-src.json');
    fs.writeFileSync(sbHlSrc, '{"x":1}', 'utf8');
    const sbHlDst = path.join(sbDir, 'hl.json');
    fs.linkSync(sbHlSrc, sbHlDst);
    assert.equal((await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'hl.json' }, '{"x":2}')).reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    fs.unlinkSync(sbHlDst);
    fs.mkdirSync(path.join(sbDir, 'dir-as-file.json'));
    assert.equal((await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'dir-as-file.json' }, '{"x":2}')).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');
    assert.equal((await readSettingsFileSnapshotAsync(sbDir, { fileName: 'dir-as-file.json' })).reason, 'ERR_SETTINGS_NOT_REGULAR_FILE');

    // 4. secrets-vault async: mkdir fail, dir/hardlink target, chmod error tolerance, realpath escape
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    };
    const secBinding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const vaultDir = path.join(tmpDir, 'vault-edges');
    fs.mkdirSync(vaultDir, { recursive: true });
    const dirVaultPath = path.join(vaultDir, 'vault-dir.json');
    fs.mkdirSync(dirVaultPath);
    const dirVault = createSecretsVault({ vaultPath: dirVaultPath, safeStorage: fakeSafeStorage });
    assert.equal((await dirVault.setSecretAsync('p1', secBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_NOT_REGULAR_FILE');

    const hlVaultPath = path.join(vaultDir, 'vault-hl.json');
    fs.linkSync(sbHlSrc, hlVaultPath);
    const hlVault = createSecretsVault({ vaultPath: hlVaultPath, safeStorage: fakeSafeStorage });
    assert.equal((await hlVault.setSecretAsync('p1', secBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    fs.unlinkSync(hlVaultPath);

    const chmodFailVaultPath = path.join(vaultDir, 'vault-chmod.json');
    const chmodFailFs = {
      promises: {
        ...fs.promises,
        async chmod() { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
      },
    };
    const chmodVault = createSecretsVault({ vaultPath: chmodFailVaultPath, safeStorage: fakeSafeStorage, fsImpl: chmodFailFs });
    assert.equal((await chmodVault.setSecretAsync('p1', secBinding, 'k', 'v')).ok, true);
    const mkdirFailVault = createSecretsVault({
      vaultPath: path.join(vaultDir, 'sub-fail', 'v.json'),
      safeStorage: fakeSafeStorage,
      fsImpl: cfgMkdirFailFs,
    });
    assert.equal((await mkdirFailVault.setSecretAsync('p1', secBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_WRITE_FAILED');

    // 5. github-addon-installer async: explicit tempRootDir, read-only grandparent fallback, cross-device fallback, non-dir target
    const syncBase = path.join(tmpDir, 'sync-async-edge');
    const syncParent = path.join(syncBase, 'plugins');
    const syncStaged = path.join(syncBase, 'staged-p');
    const syncTarget = path.join(syncParent, 'demo-edge');
    fs.mkdirSync(syncParent, { recursive: true });
    fs.mkdirSync(syncStaged, { recursive: true });
    fs.writeFileSync(path.join(syncStaged, 'index.js'), 'module.exports = 1;\n', 'utf8');

    const explicitTmp = path.join(syncBase, 'explicit-work');
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: explicitTmp });
    assert.equal(fs.readFileSync(path.join(syncTarget, 'index.js'), 'utf8'), 'module.exports = 1;\n');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: '\\\\evil\\share\\tmp' }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    const roGrandparentFs = {
      ...fs.promises,
      async mkdir(p, opts) {
        if (String(p).includes('.extenra-plugin-sync')) throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
        return fs.promises.mkdir(p, opts);
      },
    };
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, fsPromises: roGrandparentFs });

    const xdevFs = {
      ...fs.promises,
      async lstat(p, opts) {
        const st = await fs.promises.lstat(p, opts);
        if (String(p).includes('.extenra-plugin-sync')) {
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, {
            dev: typeof st.dev === 'bigint' ? st.dev + 99n : st.dev + 99,
            isSymbolicLink: () => false,
            isDirectory: () => true,
          });
        }
        return st;
      },
    };
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, fsPromises: xdevFs });

    const fileAsPluginTarget = path.join(syncParent, 'not-a-dir-plugin');
    fs.writeFileSync(fileAsPluginTarget, 'file', 'utf8');
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, fileAsPluginTarget, { pluginsRootDir: syncParent }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    // 6. fs-safety async: writeAtomicUtf8FileSafeAsync & readFileBoundedNoFollowAsync + trust-verifier async
    const atomicFile = path.join(tmpDir, 'atomic-async.txt');
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync(atomicFile, '0123456789', { maxBytes: 4 })).reason,
      'ERR_ATOMIC_FILE_TOO_LARGE'
    );
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync('\\\\evil\\share\\a.txt', 'x')).reason,
      'ERR_ATOMIC_FILE_NON_REGULAR_OR_SYMLINK'
    );
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync(atomicFile, 'ok-chmod', { chmodAfterRename: true, fsImpl: chmodFailFs })).ok,
      true
    );
    const atomicHl = path.join(tmpDir, 'atomic-hl.txt');
    fs.linkSync(atomicFile, atomicHl);
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync(atomicHl, 'blocked')).reason,
      'ERR_ATOMIC_FILE_NON_REGULAR_OR_SYMLINK'
    );
    fs.unlinkSync(atomicHl);
    await assert.rejects(
      () => writeAtomicUtf8FileSafeAsync(path.join(tmpDir, 'no-mkdir', 'f.txt'), 'x', { fsImpl: cfgMkdirFailFs, throwOnError: true }),
      /CFG_MKDIR_FAIL/
    );
    assert.equal((await readFileBoundedNoFollowAsync(atomicFile, { maxBytes: 2 })).kind, 'TOO_LARGE');
    assert.equal((await loadTrustPolicyFileAsync('\\\\evil\\share\\tp.json')).ok, false);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync('\\\\evil\\share\\plug'), /ERR_BUNDLE_UNSAFE_PATH/);

    // 7. host-self-updater async: verifyDistRuntimeTreeIntegrityAsync missing file, hash mismatch, and fileCount mismatch via applyHostUpdate
    const makeTarEntry = (name, buf) => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(name.length, 100), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(`${buf.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.write('        ', 148, 8, 'ascii');
      hdr[156] = '0'.charCodeAt(0);
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      const padLen = (512 - (buf.length % 512)) % 512;
      return Buffer.concat([hdr, buf, Buffer.alloc(padLen, 0)]);
    };
    const buildRuntimeTarGz = (mode) => {
      const files = {};
      const entries = [];
      const hasher = crypto.createHash('sha256');
      const reqFiles = REQUIRED_RUNTIME_FILES.filter((f) => f !== 'build-manifest.json').sort();
      for (const rel of reqFiles) {
        if (mode === 'missing' && rel === reqFiles[reqFiles.length - 1]) continue;
        const content = Buffer.from(`// ${rel}\n`, 'utf8');
        const sha = crypto.createHash('sha256').update(content).digest('hex');
        files[rel] = sha;
        hasher.update(`${rel}\0${sha}\n`, 'utf8');
        const actualBuf = mode === 'tampered' && rel === reqFiles[0] ? Buffer.from('// tampered\n', 'utf8') : content;
        entries.push(makeTarEntry(`pkg/dist/runtime/${rel}`, actualBuf));
      }
      const buildSha256 = hasher.digest('hex');
      const manifestObj = {
        schemaVersion: 1,
        hostVersion: '5.0.2',
        buildSha8: buildSha256.slice(0, 8),
        buildSha256,
        fileCount: mode === 'count' ? reqFiles.length + 1 : reqFiles.length,
        files,
      };
      entries.push(makeTarEntry('pkg/package.json', Buffer.from(JSON.stringify({ name: 'extenra', version: '5.0.2' }), 'utf8')));
      entries.push(makeTarEntry('pkg/dist/runtime/build-manifest.json', Buffer.from(JSON.stringify(manifestObj), 'utf8')));
      return zlib.gzipSync(Buffer.concat([...entries, Buffer.alloc(1024, 0)]));
    };
    const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
    const updRoot = path.join(tmpDir, 'self-upd');
    const loaderPath = path.join(updRoot, 'loader.js');
    const runtimeBase = path.join(updRoot, 'runtime');
    fs.mkdirSync(runtimeBase, { recursive: true });
    fs.writeFileSync(loaderPath, "const HOST_VERSION = '5.0.1';\nconst RUNTIME_DIR = 'runtime';\n", 'utf8');
    const trustedSourcesPolicy = {
      ...createDefaultTrustedSourcesPolicy(),
      hostSource: {
        owner: 'jaeseongs95',
        repo: 'extenra',
        publicKeyPem: null,
        requireSignature: false,
      },
    };
    for (const [mode, expectedRe] of [
      ['missing', /ERR_RUNTIME_FILE_MISSING/],
      ['tampered', /ERR_RUNTIME_INTEGRITY_MISMATCH/],
      ['count', /ERR_RUNTIME_INTEGRITY_MISMATCH/],
    ]) {
      const tarGzBuf = buildRuntimeTarGz(mode);
      const tarSha = crypto.createHash('sha256').update(tarGzBuf).digest('hex');
      const sumsBuf = Buffer.from(`${tarSha}  extenra-runtime-v5.0.2.tar.gz\n`, 'utf8');
      const releaseMeta = {
        tag_name: 'v5.0.2',
        draft: false,
        prerelease: false,
        html_url: 'https://github.com/jaeseongs95/extenra/releases/tag/v5.0.2',
        published_at: '2026-12-14T00:00:00Z',
        assets: [
          {
            name: 'extenra-runtime-v5.0.2.tar.gz',
            browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v5.0.2.tar.gz',
            digest: `sha256:${tarSha}`,
          },
          {
            name: 'SHA256SUMS.txt',
            browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt',
          },
        ],
      };
      const updRes = await applyHostUpdate({
        currentHostVersion: '5.0.1',
        hostDataDir: updRoot,
        loaderScriptPath: loaderPath,
        runtimeBaseDir: runtimeBase,
        trustedSourcesPolicy,
        fetchJson: async () => ({ ok: true, status: 200, data: releaseMeta }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: String(u).endsWith('SHA256SUMS.txt') ? sumsBuf : tarGzBuf,
        }),
      });
      assert.equal(updRes.ok, false);
      assert.match(updRes.reason, expectedRe);
    }
  } finally {
    rmSafe(tmpDir);
  }
});

test('Async advisory lock write/close/unlink faults, settings bounded-read/watcher guards, sync lock symlink rejection, vault ancestor checks, and system-alias readlink failures fail closed', async () => {
  const { createConfigBridge, writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');
  const {
    createSettingsBridge,
    readSettingsFileSnapshotAsync,
    writeSettingsFileSnapshotAsync,
  } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { syncPluginDirectoryPreservingData } = require('../../src/runtime/main/github-addon-installer');
  const {
    writeAtomicUtf8FileSafeAsync,
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
  } = require('../../src/adapters/fs-safety');

  const tmpDir = makeTempDir('extenra-async-faults2-');
  try {
    // 1. config-bridge async advisory lock ENOSPC cleanup, noisy close/fsync/chmod/unlink, and backup ancestor symlink
    const cfgDir = path.join(tmpDir, 'cfg-lock');
    const cfgFile = path.join(cfgDir, 'app.json');
    const bakDir = path.join(cfgDir, 'baks');
    fs.mkdirSync(bakDir, { recursive: true });
    fs.writeFileSync(cfgFile, '{"v":1}\n', 'utf8');

    const lockWriteFailFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).endsWith('.addon-host.lock')) {
            return {
              writeFile: async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); },
              stat: (...a) => fh.stat(...a),
              close: async () => {
                await fh.close();
                throw new Error('NOISY_CLOSE');
              },
            };
          }
          return fh;
        },
      },
    };
    const lockFailRes = await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{"v":2}', {}, { fsImpl: lockWriteFailFs });
    assert.equal(lockFailRes.ok, false);
    assert.equal(lockFailRes.reason, 'ERR_CONFIG_LOCK_FAILED');
    assert.equal(fs.existsSync(path.join(cfgDir, '.app.json.addon-host.lock')), false);

    // Noisy backup fh.sync, fh.close, chmod, and concurrent lock unlink are tolerated while write succeeds
    const noisyWriteFs = {
      promises: {
        ...fs.promises,
        async chmod() { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).includes('baks')) {
            return {
              writeFile: (...a) => fh.writeFile(...a),
              sync: async () => { throw Object.assign(new Error('FSYNC_NOISE'), { code: 'ENOSYS' }); },
              close: async () => {
                await fh.close();
                throw new Error('CLOSE_NOISE');
              },
            };
          }
          return fh;
        },
        async unlink(p) {
          await fs.promises.unlink(p);
          if (String(p).endsWith('.addon-host.lock')) {
            throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          }
        },
      },
    };
    const noisyRes = await writeFileScopeSnapshotAsync(
      'main',
      { path: cfgFile, backupDir: bakDir, maxBytes: 4096 },
      4096,
      '{"v":3}',
      {},
      { fsImpl: noisyWriteFs }
    );
    assert.equal(noisyRes.ok, false);
    assert.equal(noisyRes.reason, 'ERR_CONFIG_BACKUP_FAILED');

    // Backup ancestor symlink rejected both in writePrivateBackupAsync and resolveBackupDirContextAsync
    const nestedBakDir = path.join(bakDir, 'nested');
    fs.mkdirSync(nestedBakDir, { recursive: true });
    const bakAncestorSymFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(bakDir)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, backupDir: nestedBakDir, maxBytes: 4096 }, 4096, '{"v":4}', {}, { fsImpl: bakAncestorSymFs })).reason,
      'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN'
    );
    const rwBinding = { scopes: [{ scopeId: 's:rw', access: 'rw', maxBytes: 4096 }] };
    const bakAncBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', backupDir: nestedBakDir, maxBytes: 4096 } },
      fsImpl: bakAncestorSymFs,
    });
    assert.equal((await bakAncBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).reason, 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN');

    // Concurrent backup entry removal during listBackupsForPluginAsync is skipped cleanly
    const vanishedBakFs = {
      promises: {
        ...fs.promises,
        async readdir(p) {
          const list = await fs.promises.readdir(p);
          return ['app.json.20260101T000000000Z.dead00.bak', ...list];
        },
      },
    };
    // Ensure at least one valid backup exists before verifying concurrent vanished backup skip
    const seedBakRes = await writeFileScopeSnapshotAsync(
      'main',
      { path: cfgFile, backupDir: bakDir, maxBytes: 4096 },
      4096,
      '{"v":4}',
      {}
    );
    assert.equal(seedBakRes.ok, true);
    const vanishedBridge = createConfigBridge({
      configScopes: { 's:rw': { kind: 'file', path: cfgFile, access: 'rw', backupDir: bakDir, maxBytes: 4096 } },
      fsImpl: vanishedBakFs,
    });
    assert.equal((await vanishedBridge.restoreBackupForPlugin('p1', rwBinding, 's:rw')).ok, true);

    // 2. settings-bridge async: path escape, bounded read failures (ENOENT/TOO_LARGE/EACCES), reserved realpath throw, watcher symlink ancestor & disposed
    const sbDir = path.join(tmpDir, 'sb-faults');
    fs.mkdirSync(sbDir, { recursive: true });
    const sbFile = path.join(sbDir, 'big.json');
    fs.writeFileSync(sbFile, JSON.stringify({ data: 'x'.repeat(2048) }), 'utf8');
    assert.equal((await readSettingsFileSnapshotAsync(sbDir, { fileName: 'sub/escape.json' })).reason, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');
    assert.equal((await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 16 })).reason, 'ERR_SETTINGS_FILE_TOO_LARGE');

    const sbRaceReadFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          if (path.basename(String(p)) === 'big.json') throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
          return fs.promises.open(p, flags, mode);
        },
      },
    };
    const sbRaceRes = await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 8192 }, { fsImpl: sbRaceReadFs });
    assert.equal(sbRaceRes.reason, 'ERR_SETTINGS_READ_FAILED');
    assert.equal(sbRaceRes.transient, true);

    const sbEnoentOpenFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          if (path.basename(String(p)) === 'big.json') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
          return fs.promises.open(p, flags, mode);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json', maxBytes: 8192 }, { fsImpl: sbEnoentOpenFs })).status,
      'missing'
    );

    const sbAncestorSymFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(sbDir)) return { isSymbolicLink: () => true, isDirectory: () => false };
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json' }, { fsImpl: sbAncestorSymFs })).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'big.json' }, '{"a":1}', { fsImpl: sbAncestorSymFs })).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );
    // Sync-only fallback and disposed state in createSettingsBridge.writeSnapshotForPluginAsync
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
    const sbSyncBridge = createSettingsBridge({ settingsDataDir: sbDir, fsImpl: syncOnlyFs });
    assert.equal((await sbSyncBridge.writeSnapshotForPluginAsync('p1', { fileName: 'sync-prefs.json' }, '{"s":1}')).ok, true);
    sbSyncBridge.dispose();
    const sbDisposed = createSettingsBridge({ settingsDataDir: sbDir });
    sbDisposed.dispose();
    const sbDisposedRes = await sbDisposed.writeSnapshotForPluginAsync('p1', { fileName: 'sync-prefs.json' }, '{"s":2}');
    assert.equal(sbDisposedRes.ok, false);
    assert.equal(sbDisposedRes.reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    // 3. secrets-vault async: unsafe ancestor symlink rejected before write
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(`enc:${s}`, 'utf8'),
      decryptString: (b) => b.toString('utf8').replace(/^enc:/, ''),
    };
    const secBinding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const symVault = createSecretsVault({
      vaultPath: path.join(sbDir, 'v.json'),
      safeStorage: fakeSafeStorage,
      fsImpl: sbAncestorSymFs,
    });
    assert.equal((await symVault.setSecretAsync('p1', secBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');
    assert.equal((await symVault.deleteSecretAsync('p1', secBinding, 'k')).reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');

    // 4. github-addon-installer async: pre-existing hardlink/dir at sync lock path & unsafe ancestor rejected fail-closed
    const syncParent = path.join(tmpDir, 'sync-lock-parent');
    const syncStaged = path.join(tmpDir, 'sync-lock-staged');
    const syncTarget = path.join(syncParent, 'demo-lock');
    fs.mkdirSync(syncParent, { recursive: true });
    fs.mkdirSync(syncStaged, { recursive: true });
    fs.writeFileSync(path.join(syncStaged, 'index.js'), 'module.exports = 1;\n', 'utf8');
    const dirLockPath = path.join(syncParent, '.demo-lock.extenra-sync.lock');
    fs.mkdirSync(dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    fs.rmdirSync(dirLockPath);
    const hlSeed = path.join(tmpDir, 'lock-seed.txt');
    fs.writeFileSync(hlSeed, 'seed', 'utf8');
    fs.linkSync(hlSeed, dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, tempRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dirLockPath);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, '\\\\evil\\share\\demo', { pluginsRootDir: syncParent }),
      /ERR_SYMLINK_NOT_ALLOWED|ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    // 5. fs-safety async: writeAtomicUtf8FileSafeAsync sync fallback & symlink ancestor + system alias readlink failure
    const atomicFallback = path.join(tmpDir, 'atomic-sync-fb.txt');
    assert.equal((await writeAtomicUtf8FileSafeAsync(atomicFallback, 'fb', { fsImpl: syncOnlyFs })).ok, true);
    assert.equal(
      (await writeAtomicUtf8FileSafeAsync(path.join(sbDir, 'a.txt'), 'blocked', { fsImpl: sbAncestorSymFs })).reason,
      'ERR_ATOMIC_FILE_NON_REGULAR_OR_SYMLINK'
    );
    const brokenAliasSyncFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync() { throw new Error('EACCES_READLINK'); },
    };
    const brokenAliasAsyncFs = {
      async lstat(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      async readlink() { throw new Error('EACCES_READLINK'); },
    };
    if (path.resolve('/var/folders/x') === '/var/folders/x') {
      assert.equal(hasUnsafeAncestorDirectory('/var/folders/x', { fsImpl: brokenAliasSyncFs }), true);
      assert.equal(await hasUnsafeAncestorDirectoryAsync('/var/folders/x', { fsPromises: brokenAliasAsyncFs }), true);
    }
  } finally {
    rmSafe(tmpDir);
  }
});

test('Remote bridge server HTTP routes, bundle descriptor validation, remote-host-bridge XHR redirects/abort/storage/ports, and admin trust-pending contracts', async () => {
  const http = require('node:http');
  const { createRemoteBridgeServer, resolveRemoteBundleDescriptor } = require('../../src/runtime/main/remote-bridge-server');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

  const tmpDir = makeTempDir('extenra-remote-contracts-');
  const httpReq = (port, method, reqPath, headers = {}, body = null) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (_parseErr) { json = null; }
          resolve({ status: res.statusCode, text, json });
        });
      });
      req.on('error', reject);
      if (body !== null) req.write(body);
      req.end();
    });

  try {
    // 1. resolveRemoteBundleDescriptor (sync) edge cases
    assert.equal(resolveRemoteBundleDescriptor('').reason, 'ERR_REMOTE_BUNDLE_NOT_CONFIGURED');
    assert.equal(resolveRemoteBundleDescriptor('\\\\evil\\share\\dist').reason, 'ERR_REMOTE_BUNDLE_UNSAFE_DIR');
    const notDirDist = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(notDirDist, 'x', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(notDirDist).reason, 'ERR_REMOTE_BUNDLE_UNSAFE_DIR');
    const badDist = path.join(tmpDir, 'bad-dist');
    fs.mkdirSync(badDist, { recursive: true });
    assert.equal(resolveRemoteBundleDescriptor(badDist).reason, 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID');
    fs.writeFileSync(path.join(badDist, 'build-manifest.json'), '[]', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(badDist).reason, 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID');
    fs.writeFileSync(
      path.join(badDist, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: '../evil.user.js', metaFile: 'ok.meta.js' } }),
      'utf8'
    );
    assert.equal(resolveRemoteBundleDescriptor(badDist).reason, 'ERR_REMOTE_BUNDLE_FILENAME_INVALID');
    fs.writeFileSync(
      path.join(badDist, 'build-manifest.json'),
      JSON.stringify({ files: { 'extenra.user.js': 'a', 'extenra.meta.js': 'b' } }),
      'utf8'
    );
    assert.equal(resolveRemoteBundleDescriptor(badDist).reason, 'ERR_REMOTE_BUNDLE_FILE_INVALID');
    fs.writeFileSync(path.join(badDist, 'extenra.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(badDist, 'extenra.meta.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    const okDesc = resolveRemoteBundleDescriptor(badDist);
    assert.equal(okDesc.ok, true);
    assert.equal(okDesc.userscriptFile, 'extenra.user.js');

    // 2. Remote bridge server routes: config write/backups/restore, net fetch snapshot throw tolerance, port-list/resolve guards, bundle endpoint
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const netPlugDir = path.join(pluginsRootDir, 'demo.net');
    const noLoopPlugDir = path.join(pluginsRootDir, 'demo.noloop');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(netPlugDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(noLoopPlugDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(netPlugDir, 'src', 'index.js'), 'module.exports = function mount() {};\n', 'utf8');
    fs.writeFileSync(path.join(noLoopPlugDir, 'src', 'index.js'), 'module.exports = function mount() {};\n', 'utf8');
    const routeBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const netSha = snapshotRendererBundleInMemory(netPlugDir, routeBundleSpec).bundleSha256;
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'demo.net': { pluginId: 'demo.net', version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: netSha },
        },
      }),
      'utf8'
    );
    const { normalizeManifest } = require('../../src/core/manifest-normalizer');
    const netManifest = normalizeManifest({
      schemaVersion: 4,
      pluginId: 'demo.net',
      displayName: 'Demo Net',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'settingsBridge', 'configBridge', 'net'],
      entry: { rendererBundle: routeBundleSpec },
      settingsBridge: { fileName: 'demo-net.json' },
      permissions: {
        configBridge: { scopes: [{ scopeId: 's:rw', access: 'rw' }] },
        net: { httpsHosts: ['example.com'], localLoopback: ['api'] },
      },
    });
    const noLoopManifest = normalizeManifest({
      schemaVersion: 4,
      pluginId: 'demo.noloop',
      displayName: 'Demo NoLoop',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer', 'net'],
      entry: { rendererBundle: routeBundleSpec },
      permissions: { net: { httpsHosts: ['example.com'] } },
    });
    fs.writeFileSync(path.join(addonsDir, 'demo.net.json'), JSON.stringify(netManifest), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'demo.noloop.json'), JSON.stringify(noLoopManifest), 'utf8');
    const policyObj = JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8'));

    const bridgeDiags = [];
    const srv = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'remote-bridge-cfg.json'),
      allowedOrigins: ['https://chat.example.com'],
      addonsDir,
      trustPolicyPath,
      remoteDistDir: badDist,
      planCurrentAddons: () => ({
        active: [
          {
            pluginId: 'demo.net',
            manifest: netManifest,
            resolvedEntries: { pluginRootDir: netPlugDir, rendererBundleRoot: path.join(netPlugDir, 'src') },
          },
          {
            pluginId: 'demo.noloop',
            manifest: noLoopManifest,
            resolvedEntries: { pluginRootDir: noLoopPlugDir, rendererBundleRoot: path.join(noLoopPlugDir, 'src') },
          },
        ],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => policyObj,
      settingsBridge: {
        readSnapshotForPlugin() { throw new Error('SNAP_READ_BOOM'); },
      },
      configBridge: {
        writeScopeForPlugin: (_p, _b, scopeId, rawJson, opts) => ({ ok: true, scopeId, written: rawJson, expectedSha256: opts.expectedSha256 || null }),
        listBackupsForPlugin: (_p, _b, scopeId) => ({ ok: true, scopeId, backups: [{ fileName: 'app.json.2026.bak' }] }),
        restoreBackupForPlugin: async (_p, _b, scopeId, opts) => ({ ok: true, scopeId, restored: opts.backupFileName || 'latest' }),
      },
      netFetchBroker: {
        fetchForPlugin: async (_b, url) => ({ ok: true, status: 200, url }),
      },
      portAllocator: {
        listForPlugin: async () => ({ ok: true, ports: [{ target: 'api', port: 43210 }] }),
        resolveForPlugin: async (_b, target) => ({ ok: true, target, port: 43210 }),
      },
      recordDiag: (_lvl, code, detail) => bridgeDiags.push(`${code}:${detail}`),
    });
    const started = await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(started.ok, true);
    const srvPort = started.status.listeningPort;
    const authHeaders = {
      Authorization: `Bearer ${started.status.token}`,
      Origin: 'https://chat.example.com',
      'Content-Type': 'application/json',
    };
    try {
      const badWrite = await httpReq(srvPort, 'POST', '/v1/config/write', authHeaders, JSON.stringify({ pluginId: 'demo.net', scopeId: 's:rw' }));
      assert.equal(badWrite.status, 400);
      assert.equal(badWrite.json.reason, 'ERR_INVALID_PAYLOAD');

      const okWrite = await httpReq(
        srvPort,
        'POST',
        '/v1/config/write',
        authHeaders,
        JSON.stringify({ pluginId: 'demo.net', scopeId: 's:rw', rawJson: '{"a":1}', expectedSha256: 'abc' })
      );
      assert.equal(okWrite.status, 200);
      assert.equal(okWrite.json.ok, true);

      const okBaks = await httpReq(srvPort, 'POST', '/v1/config/backups', authHeaders, JSON.stringify({ pluginId: 'demo.net', scopeId: 's:rw' }));
      assert.equal(okBaks.status, 200);
      assert.equal(okBaks.json.backups.length, 1);

      const okRestore = await httpReq(
        srvPort,
        'POST',
        '/v1/config/restore',
        authHeaders,
        JSON.stringify({ pluginId: 'demo.net', scopeId: 's:rw', backupFileName: 'app.json.2026.bak', expectedSha256: 'abc' })
      );
      assert.equal(okRestore.status, 200);
      assert.equal(okRestore.json.ok, true);

      const badPluginBaks = await httpReq(srvPort, 'POST', '/v1/config/backups', authHeaders, JSON.stringify({ pluginId: 'demo.missing', scopeId: 's:rw' }));
      assert.equal(badPluginBaks.status, 403);

      const okFetch = await httpReq(
        srvPort,
        'POST',
        '/v1/net/fetch',
        authHeaders,
        JSON.stringify({ pluginId: 'demo.net', url: 'https://example.com/api' })
      );
      assert.equal(okFetch.status, 200);
      assert.equal(okFetch.json.ok, true);
      assert.ok(bridgeDiags.some((d) => d.includes('REMOTE_BRIDGE_SETTINGS_SNAPSHOT_ERR')));

      const noLoopPort = await httpReq(srvPort, 'POST', '/v1/net/port-list', authHeaders, JSON.stringify({ pluginId: 'demo.noloop' }));
      assert.equal(noLoopPort.status, 403);
      assert.equal(noLoopPort.json.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

      const missingPlugPort = await httpReq(srvPort, 'POST', '/v1/net/port-list', authHeaders, JSON.stringify({ pluginId: 'demo.missing' }));
      assert.equal(missingPlugPort.status, 403);

      const okPortList = await httpReq(srvPort, 'POST', '/v1/net/port-list', authHeaders, JSON.stringify({ pluginId: 'demo.net' }));
      assert.equal(okPortList.status, 200);
      assert.equal(okPortList.json.ports[0].port, 43210);

      const badPortTarget = await httpReq(srvPort, 'POST', '/v1/net/port-resolve', authHeaders, JSON.stringify({ pluginId: 'demo.net', target: '' }));
      assert.equal(badPortTarget.status, 400);

      const bundleStatus = srv.getStatus();
      assert.equal(bundleStatus.running, true);
    } finally {
      await srv.stop();
    }

    // Server without portAllocator returns 503 ERR_PORT_ALLOCATOR_UNAVAILABLE
    const srvNoPort = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'remote-bridge-noport.json'),
      allowedOrigins: ['https://chat.example.com'],
      addonsDir,
      trustPolicyPath,
      remoteDistDir: '\\\\evil\\share\\dist',
    });
    const stNoPort = await srvNoPort.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    const noPortHeaders = {
      Authorization: `Bearer ${stNoPort.status.token}`,
      Origin: 'https://chat.example.com',
      'Content-Type': 'application/json',
    };
    try {
      const noAllocRes = await httpReq(stNoPort.status.listeningPort, 'POST', '/v1/net/port-list', noPortHeaders, JSON.stringify({ pluginId: 'demo.net' }));
      assert.equal(noAllocRes.status, 503);
      assert.equal(noAllocRes.json.reason, 'ERR_PORT_ALLOCATOR_UNAVAILABLE');
    } finally {
      await srvNoPort.stop();
    }

    // 3. remote-host-bridge: GM_xmlhttpRequest redirects (303 HEAD/POST, cross-origin strip, bad URL), abort, timeout, error, storage modes, ports
    const origGmXhr = globalThis.GM_xmlhttpRequest;
    const xhrSeen = [];
    let xhrMode = 'redirect-cross';
    globalThis.GM_xmlhttpRequest = (opts) => {
      xhrSeen.push({ method: opts.method, url: opts.url, headers: { ...opts.headers }, data: opts.data });
      if (xhrMode === 'throw') throw new Error('XHR_SYNC_BOOM');
      if (xhrMode === 'error') {
        process.nextTick(() => opts.onerror());
        return { abort() {} };
      }
      if (xhrMode === 'timeout') {
        process.nextTick(() => opts.ontimeout());
        return { abort() {} };
      }
      if (xhrMode === 'abort') {
        const handle = { aborted: false, abort() { this.aborted = true; } };
        xhrSeen[xhrSeen.length - 1].handle = handle;
        return handle;
      }
      if (xhrMode === 'bad-redirect') {
        process.nextTick(() => opts.onload({ status: 302, responseHeaders: 'location: http://[::1\r\n' }));
        return { abort() {} };
      }
      if (xhrMode === 'redirect-cross' && xhrSeen.length === 1) {
        process.nextTick(() => opts.onload({ status: 303, responseHeaders: 'location: https://cdn.example.org/final\r\n' }));
        return { abort() {} };
      }
      if (xhrMode === 'redirect-head' && opts.url.includes('start')) {
        process.nextTick(() => opts.onload({ status: 303, responseHeaders: 'location: https://api.example.com/end\r\n' }));
        return { abort() {} };
      }
      process.nextTick(() => opts.onload({ status: 200, statusText: 'OK', responseHeaders: 'content-type: application/json\r\n', responseText: '{"ok":true}' }));
      return { abort() {} };
    };
    try {
      const memMap = new Map();
      const memStore = {
        getItem: (k) => (memMap.has(k) ? memMap.get(k) : null),
        setItem: (k, v) => memMap.set(k, String(v)),
        removeItem: (k) => memMap.delete(k),
      };
      let connected = false;
      const fakeTransport = {
        getStatus: () => ({ connected }),
        isConnected: () => connected,
        resolveNetPort: async (_p, target) => ({ ok: true, target, port: 41000 }),
        listNetPorts: async () => ({ ok: true, ports: [{ target: 'api', port: 41000 }] }),
      };
      const bridge = createRemoteHostBridge({
        storage: memStore,
        storageNamespace: 'remote-addon-host:v2',
        remoteTransport: fakeTransport,
      });
      bridge.bindNetPlugin('demo.net', { httpsHosts: ['api.example.com', 'cdn.example.org'], localLoopback: ['api'] });
      bridge.bindNetPlugin('demo.ext', { httpsHosts: ['api.example.com'], localLoopback: ['api'], externalDynamic: true });

      // Cross-origin 303 POST -> GET drops body & Authorization header
      const crossRes = await bridge.port.netFetch('demo.net', 'https://api.example.com/submit', {
        method: 'POST',
        headers: { Authorization: 'Bearer secret-val', 'X-Custom': '1' },
        body: '{"a":1}',
      });
      assert.equal(crossRes.ok, true);
      assert.equal(xhrSeen.length, 2);
      assert.equal(xhrSeen[1].method, 'GET');
      assert.equal(xhrSeen[1].data, undefined);
      assert.equal(xhrSeen[1].headers.Authorization, undefined);

      // 303 on HEAD preserves HEAD
      xhrMode = 'redirect-head';
      const headRes = await bridge.port.netFetch('demo.net', 'https://api.example.com/start', { method: 'HEAD' });
      assert.equal(headRes.ok, true);
      assert.equal(xhrSeen[xhrSeen.length - 1].method, 'HEAD');

      // Malformed redirect Location, error, timeout, sync throw, pre-aborted & in-flight abort
      xhrMode = 'bad-redirect';
      assert.equal((await bridge.port.netFetch('demo.net', 'https://api.example.com/bad')).reason, 'ERR_NET_REDIRECT_FORBIDDEN:ERR_NET_INVALID_URL');
      xhrMode = 'error';
      assert.equal((await bridge.port.netFetch('demo.net', 'https://api.example.com/err')).reason, 'ERR_REMOTE_NET_REQUEST_FAILED');
      xhrMode = 'timeout';
      assert.equal((await bridge.port.netFetch('demo.net', 'https://api.example.com/to')).reason, 'ERR_NET_TIMEOUT');
      xhrMode = 'throw';
      assert.equal((await bridge.port.netFetch('demo.net', 'https://api.example.com/th')).reason, 'ERR_REMOTE_NET_REQUEST_FAILED');

      const preAc = new AbortController();
      preAc.abort();
      assert.equal((await bridge.port.netFetch('demo.net', 'https://api.example.com/ab', { signal: preAc.signal })).reason, 'ERR_NET_ABORTED');

      xhrMode = 'abort';
      const liveAc = new AbortController();
      const abortP = bridge.port.netFetch('demo.net', 'https://api.example.com/live', { signal: liveAc.signal });
      liveAc.abort();
      const abortRes = await abortP;
      assert.equal(abortRes.reason, 'ERR_NET_ABORTED');
      assert.equal(xhrSeen[xhrSeen.length - 1].handle.aborted, true);

      // Port guards (invalid plugin, undeclared, externalDynamic, empty target, undeclared target, disconnected, connected)
      assert.equal((await bridge.port.resolveNetPort('bad id!', 'api')).reason, 'ERR_INVALID_PLUGIN_ID');
      assert.equal((await bridge.port.resolveNetPort('demo.none', 'api')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
      assert.equal((await bridge.port.resolveNetPort('demo.ext', 'api')).reason, 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN');
      assert.equal((await bridge.port.resolveNetPort('demo.net', '')).reason, 'ERR_PORT_TARGET_INVALID');
      assert.equal((await bridge.port.resolveNetPort('demo.net', 'other')).reason, 'ERR_PORT_TARGET_NOT_DECLARED');
      assert.equal((await bridge.port.resolveNetPort('demo.net', 'api')).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
      assert.equal((await bridge.port.listNetPorts('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
      assert.equal((await bridge.port.listNetPorts('demo.none')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
      assert.equal((await bridge.port.listNetPorts('demo.ext')).reason, 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN');
      assert.equal((await bridge.port.listNetPorts('demo.net')).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
      connected = true;
      assert.equal((await bridge.port.resolveNetPort('demo.net', 'api')).port, 41000);
      assert.equal((await bridge.port.listNetPorts('demo.net')).ports[0].port, 41000);

      // Storage persistence modes & unsafe/invalid/throwing readPluginStorage
      assert.equal(bridge.port.getStoragePersistenceMode(), 'memory');
      const lsBridge = createRemoteHostBridge({ win: { localStorage: memStore } });
      assert.equal(lsBridge.port.getStoragePersistenceMode(), 'local-storage');
      const extBridge = createRemoteHostBridge({
        win: { chrome: { storage: { local: { get(_k, cb) { cb({}); }, set() {}, remove() {} } } } },
      });
      assert.equal(extBridge.port.getStoragePersistenceMode(), 'extension-storage');

      memStore.setItem('remote-addon-host:v2:plugin-storage:demo.net', '{"__proto__":{"polluted":true}}');
      assert.equal((await bridge.port.readPluginStorage('demo.net')).reason, 'ERR_STORAGE_UNSAFE_PROTO_KEY');
      memStore.setItem('remote-addon-host:v2:plugin-storage:demo.net', '{bad-json');
      assert.equal((await bridge.port.readPluginStorage('demo.net')).reason, 'ERR_STORAGE_INVALID_JSON');
      const throwBridge = createRemoteHostBridge({
        storage: { getItem() { throw new Error('STORE_BOOM'); }, setItem() {}, removeItem() {} },
      });
      assert.equal((await throwBridge.port.readPluginStorage('demo.net')).reason, 'ERR_STORAGE_READ_FAILED');
    } finally {
      if (origGmXhr === undefined) delete globalThis.GM_xmlhttpRequest;
      else globalThis.GM_xmlhttpRequest = origGmXhr;
    }

    // 4. host-admin-service isPluginPendingTrustApproval & preferences contracts
    const admin = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      hostVersion: '6.0.0',
      readCurrentPolicy: () => JSON.parse(fs.readFileSync(trustPolicyPath, 'utf8')),
    });
    assert.equal(admin.isPluginPendingTrustApproval('bad id!'), false);
    assert.equal(admin.isPluginPendingTrustApproval('demo.noloop'), false);
    assert.equal(admin.isPluginPendingTrustApproval('demo.net'), false);
    fs.writeFileSync(path.join(pluginsRootDir, 'demo.net', 'src', 'index.js'), 'module.exports = function mount() { return 2; };\n', 'utf8');
    assert.equal(admin.isPluginPendingTrustApproval('demo.net'), true);

    // 5. Remote bundle HTTP serving (/bundle/<token>/...), CORS preflight, secrets 503, bridge session secrets & allowlists, admin settings/bridge helpers
    const validDist = path.join(tmpDir, 'valid-bundle-dist');
    fs.mkdirSync(validDist, { recursive: true });
    fs.writeFileSync(
      path.join(validDist, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: 'extenra.user.js', metaFile: 'extenra.meta.js' } }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(validDist, 'extenra.user.js'),
      '// ==UserScript==\n// @name         Extenra Test\n// @version      5.0.1\n// ==/UserScript==\nconsole.log("ok");\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(validDist, 'extenra.meta.js'),
      '// ==UserScript==\n// @name         Extenra Test\n// @version      5.0.1\n// ==/UserScript==\n',
      'utf8'
    );
    const srvBundle = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'remote-bridge-bundle.json'),
      allowedOrigins: ['https://chat.example.com'],
      addonsDir,
      trustPolicyPath,
      remoteDistDir: validDist,
      planCurrentAddons: () => ({
        active: [{ pluginId: 'demo.net', manifest: netManifest, resolvedEntries: { pluginRootDir: path.join(pluginsRootDir, 'demo.net'), rendererBundleRoot: path.join(pluginsRootDir, 'demo.net', 'src') } }],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => policyObj,
    });
    const stB = await srvBundle.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    const bPort = stB.status.listeningPort;
    const bToken = stB.status.bundleToken;
    const bAuth = { Authorization: `Bearer ${stB.status.token}`, Origin: 'https://chat.example.com', 'Content-Type': 'application/json' };
    try {
      const optRes = await httpReq(bPort, 'OPTIONS', `/bundle/${bToken}/extenra.user.js`, { Origin: 'https://chat.example.com' });
      assert.equal(optRes.status, 204);
      const userRes = await httpReq(bPort, 'GET', `/bundle/${bToken}/extenra.user.js`);
      assert.equal(userRes.status, 200);
      assert.match(userRes.text, /@downloadURL/);
      const metaRes = await httpReq(bPort, 'GET', `/bundle/${bToken}/extenra.meta.js`);
      assert.equal(metaRes.status, 200);
      assert.match(metaRes.text, /@updateURL/);
      const wrongFileRes = await httpReq(bPort, 'GET', `/bundle/${bToken}/other.js`);
      assert.equal(wrongFileRes.status, 404);
      const badTokRes = await httpReq(bPort, 'GET', '/bundle/wrongtoken000000/extenra.user.js');
      assert.equal(badTokRes.status, 404);
      const forbiddenOrig = await httpReq(bPort, 'GET', '/v1/health', { Origin: 'https://evil.example.net' });
      assert.equal(forbiddenOrig.status, 403);
      const noSecVault = await httpReq(bPort, 'POST', '/v1/secrets/list', bAuth, JSON.stringify({ pluginId: 'demo.net' }));
      assert.equal(noSecVault.status, 503);
    } finally {
      await srvBundle.stop();
    }

    // Remote host bridge session secrets, user HTTPS allowlist, openExternal, and hydration helpers
    const memMap2 = new Map();
    const memStore2 = {
      getItem: (k) => (memMap2.has(k) ? memMap2.get(k) : null),
      setItem: (k, v) => memMap2.set(k, String(v)),
      removeItem: (k) => memMap2.delete(k),
    };
    const openedUrls = [];
    const bridge2 = createRemoteHostBridge({
      storage: memStore2,
      win: { open: (u) => { if (u.includes('throw')) throw new Error('WIN_OPEN_BOOM'); openedUrls.push(u); } },
    });
    bridge2.bindNetPlugin('demo.net', { httpsHosts: [], userApprovedHttps: true });
    bridge2.bindSecretsPlugin('demo.net', { maxKeys: 4, maxBytes: 128, allowRead: true });
    assert.equal(bridge2.addUserAllowedHttpsHost('demo.net', 'api.example.com').ok, true);
    assert.deepEqual(bridge2.listUserAllowedHttpsHosts('demo.net'), ['api.example.com']);
    assert.equal(bridge2.removeUserAllowedHttpsHost('demo.net', 'api.example.com').ok, true);
    assert.deepEqual(bridge2.listUserAllowedHttpsHosts('demo.net'), []);
    assert.equal((await bridge2.port.openExternal('https://example.com/docs')).ok, true);
    assert.equal(openedUrls.length, 1);
    assert.equal((await bridge2.port.openExternal('https://example.com/throw')).reason, 'ERR_OPEN_EXTERNAL_FAILED');
    assert.equal((await bridge2.port.openExternal('javascript:alert(1)')).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await bridge2.port.secretsSet('demo.net', 'apiKey', 'val-1')).ok, true);
    assert.equal((await bridge2.port.secretsHas('demo.net', 'apiKey')).exists, true);
    assert.equal((await bridge2.port.secretsGet('demo.net', 'apiKey')).value, 'val-1');
    assert.deepEqual((await bridge2.port.secretsList('demo.net')).keys, ['apiKey']);
    assert.equal((await bridge2.port.secretsDelete('demo.net', 'apiKey')).ok, true);
    assert.equal((await bridge2.port.secretsHas('demo.net', 'apiKey')).exists, false);
    assert.equal(bridge2.getStatus().mode, 'browser-local');
    bridge2.dispose();

    // Admin service locale, net approvals, remote addon preferences, clipboard & bridge helpers
    const copied = [];
    const admin2 = createHostAdminService({
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      hostVersion: '5.0.1',
      writeClipboardText: (t) => copied.push(t),
      remoteBridgeServer: {
        getStatus: () => ({ enabled: true, running: true, pairingCode: 'ag-bridge-v1:test', bundleUpdateUrl: 'http://127.0.0.1:1/bundle/t/a.user.js' }),
        configure: async (patch) => ({ ok: true, status: { enabled: Boolean(patch.enabled), running: Boolean(patch.enabled) } }),
        rotateToken: () => ({ ok: true, status: { enabled: true, running: true } }),
      },
    });
    assert.equal(admin2.setHostLocale('ko').ok, true);
    assert.equal(admin2.getHostLocale(), 'ko');
    assert.equal(admin2.setHostLocale('invalid-locale-xx').ok, false);
    assert.equal(admin2.setPluginNetApprovals('demo.net', { approvedHttpsHosts: ['api.example.com'] }).ok, true);
    assert.deepEqual(admin2.getPluginNetApprovals('demo.net').approvedHttpsHosts, ['api.example.com']);
    assert.equal(admin2.setPluginNetApprovals('bad id!', { approvedHttpsHosts: ['api.example.com'] }).ok, false);
    assert.equal(admin2.setRemoteAddonPreference('demo.net', true).ok, true);
    assert.equal((await admin2.configureRemoteBridge({ enabled: true })).ok, true);
    assert.equal((await admin2.rotateRemoteBridgeToken()).ok, true);
    assert.equal(admin2.copyRemotePairingCode().ok, true);
    assert.equal(admin2.copyRemoteBundleUpdateUrl().ok, true);
    assert.equal(copied.length, 2);
  } finally {
    rmSafe(tmpDir);
  }
});

test('Atomic lock heartbeat/identity protection, self-update swap rollback/unreadable loader, and remote transport chrome-promise/fallback contracts', async (t) => {
  const crypto = require('node:crypto');
  const zlib = require('node:zlib');
  const { acquireExclusiveLockDetailed, releaseExclusiveLock } = require('../../src/adapters/fs-lock-atomic');
  const { applyHostUpdate, REQUIRED_RUNTIME_FILES } = require('../../src/runtime/main/host-self-updater');
  const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
  const { createChromeLocalStorageAdapter, createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');

  const tmpDir = makeTempDir('extenra-lock-upd-trans-');
  try {
    // 1. fs-lock-atomic: non-dir busy, stale dir reclaim, owner.json inode replacement guard, and live heartbeat refresh
    const fileLockPath = path.join(tmpDir, 'file-as-lock.lock');
    fs.writeFileSync(fileLockPath, 'occupied', 'utf8');
    const busyFileLock = acquireExclusiveLockDetailed(fileLockPath, 2000);
    assert.equal(busyFileLock.ok, false);
    assert.equal(busyFileLock.code, 'LOCK_BUSY');

    const staleDirLock = path.join(tmpDir, 'stale-dir.lock');
    fs.mkdirSync(staleDirLock);
    const oldDate = new Date(Date.now() - 120_000);
    fs.utimesSync(staleDirLock, oldDate, oldDate);
    const reclaimed = acquireExclusiveLockDetailed(staleDirLock, 2000);
    assert.equal(reclaimed.ok, true);
    // Replace owner.json with a fresh inode holding the same token: cleanupOwnedLockDir must refuse deletion on inode mismatch
    const ownerPath = path.join(staleDirLock, 'owner.json');
    const origOwnerText = fs.readFileSync(ownerPath, 'utf8');
    const altOwnerPath = path.join(staleDirLock, 'owner.alt.json');
    fs.writeFileSync(altOwnerPath, origOwnerText, 'utf8');
    fs.unlinkSync(ownerPath);
    fs.renameSync(altOwnerPath, ownerPath);
    releaseExclusiveLock(staleDirLock, reclaimed.token);
    assert.equal(fs.existsSync(staleDirLock), true);
    fs.rmSync(staleDirLock, { recursive: true, force: true });

    // Live heartbeat refresh (staleMs=2000 -> interval=666ms) refreshes owned lock safely and stops cleanly on release
    const hbLockPath = path.join(tmpDir, 'heartbeat.lock');
    t.mock.timers.enable({ apis: ['setInterval'] });
    try {
      const hbLock = acquireExclusiveLockDetailed(hbLockPath, 2000);
      assert.equal(hbLock.ok, true);
      t.mock.timers.tick(750);
      assert.equal(fs.existsSync(path.join(hbLockPath, 'owner.json')), true);
      releaseExclusiveLock(hbLockPath, hbLock.token);
      assert.equal(fs.existsSync(hbLockPath), false);
    } finally {
      t.mock.timers.reset();
    }

    // 2. host-self-updater: valid runtime tree swap rollback on rename failure, unreadable loader, bad loader anchors, and copy read error
    const makeTarEntry = (name, buf) => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(name.length, 100), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(`${buf.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.write('        ', 148, 8, 'ascii');
      hdr[156] = '0'.charCodeAt(0);
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      const padLen = (512 - (buf.length % 512)) % 512;
      return Buffer.concat([hdr, buf, Buffer.alloc(padLen, 0)]);
    };
    const reqFiles = REQUIRED_RUNTIME_FILES.filter((f) => f !== 'build-manifest.json').sort();
    const filesMap = {};
    const tarEntries = [];
    const hasher = crypto.createHash('sha256');
    for (const rel of reqFiles) {
      const content = Buffer.from(`// runtime ${rel}\n`, 'utf8');
      const sha = crypto.createHash('sha256').update(content).digest('hex');
      filesMap[rel] = sha;
      hasher.update(`${rel}\0${sha}\n`, 'utf8');
      tarEntries.push(makeTarEntry(`pkg/dist/runtime/${rel}`, content));
    }
    const buildSha256 = hasher.digest('hex');
    const buildSha8 = buildSha256.slice(0, 8);
    tarEntries.push(makeTarEntry('pkg/package.json', Buffer.from(JSON.stringify({ name: 'extenra', version: '5.0.2' }), 'utf8')));
    tarEntries.push(
      makeTarEntry(
        'pkg/dist/runtime/build-manifest.json',
        Buffer.from(
          JSON.stringify({ schemaVersion: 1, hostVersion: '5.0.2', buildSha8, buildSha256, fileCount: reqFiles.length, files: filesMap }),
          'utf8'
        )
      )
    );
    const validTarGz = zlib.gzipSync(Buffer.concat([...tarEntries, Buffer.alloc(1024, 0)]));
    const validTarSha = crypto.createHash('sha256').update(validTarGz).digest('hex');
    const validSumsBuf = Buffer.from(`${validTarSha}  extenra-runtime-v5.0.2.tar.gz\n`, 'utf8');
    const trustedSourcesPolicy = {
      ...createDefaultTrustedSourcesPolicy(),
      hostSource: { owner: 'jaeseongs95', repo: 'extenra', publicKeyPem: null, requireSignature: false },
    };
    const relMeta = {
      tag_name: 'v5.0.2',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/jaeseongs95/extenra/releases/tag/v5.0.2',
      published_at: '2026-12-14T00:00:00Z',
      assets: [
        {
          name: 'extenra-runtime-v5.0.2.tar.gz',
          browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v5.0.2.tar.gz',
          digest: `sha256:${validTarSha}`,
        },
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
      ],
    };

    const updRoot = path.join(tmpDir, 'self-upd-rb');
    const runtimeBase = path.join(updRoot, 'runtime');
    const existingTarget = path.join(runtimeBase, buildSha8);
    fs.mkdirSync(existingTarget, { recursive: true });
    fs.writeFileSync(path.join(existingTarget, 'sentinel.txt'), 'original-runtime', 'utf8');
    const loaderPath = path.join(updRoot, 'addon-host-loader.js');
    fs.writeFileSync(loaderPath, '// loader without expected anchors\n', 'utf8');

    // (a) Swap fails on 2nd rename (stageTmp -> targetRuntimeDir) and restores original runtimeBackupDir cleanly
    let swapRenameCount = 0;
    const failSwapFs = {
      ...fs.promises,
      async rename(src, dst) {
        if (path.resolve(dst) === path.resolve(existingTarget) && String(src).includes('.stage.')) {
          swapRenameCount += 1;
          throw Object.assign(new Error('EXDEV_SWAP_FAIL'), { code: 'EXDEV' });
        }
        return fs.promises.rename(src, dst);
      },
    };
    const swapFailRes = await applyHostUpdate({
      currentHostVersion: '5.0.1',
      hostDataDir: updRoot,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: runtimeBase,
      trustedSourcesPolicy,
      fsPromises: failSwapFs,
      fetchJson: async () => ({ ok: true, status: 200, data: relMeta }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: String(u).endsWith('SHA256SUMS.txt') ? validSumsBuf : validTarGz }),
    });
    assert.equal(swapFailRes.ok, false);
    assert.equal(swapRenameCount, 1);
    assert.equal(fs.readFileSync(path.join(existingTarget, 'sentinel.txt'), 'utf8'), 'original-runtime');

    // (b) Loader without patchable anchors fails closed and rolls back staged runtime
    const badAnchorRes = await applyHostUpdate({
      currentHostVersion: '5.0.1',
      hostDataDir: updRoot,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: runtimeBase,
      trustedSourcesPolicy,
      fetchJson: async () => ({ ok: true, status: 200, data: relMeta }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: String(u).endsWith('SHA256SUMS.txt') ? validSumsBuf : validTarGz }),
    });
    assert.equal(badAnchorRes.ok, false);
    assert.equal(fs.readFileSync(path.join(existingTarget, 'sentinel.txt'), 'utf8'), 'original-runtime');

    // (c) Unreadable loader script returns ERR_LOADER_SCRIPT_UNREADABLE
    const unreadableLoaderFs = {
      ...fs.promises,
      async open(p, flags, mode) {
        if (path.resolve(String(p)) === path.resolve(loaderPath)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return fs.promises.open(p, flags, mode);
      },
    };
    const unreadableRes = await applyHostUpdate({
      currentHostVersion: '5.0.1',
      hostDataDir: updRoot,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: runtimeBase,
      trustedSourcesPolicy,
      fsPromises: unreadableLoaderFs,
      fetchJson: async () => ({ ok: true, status: 200, data: relMeta }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: String(u).endsWith('SHA256SUMS.txt') ? validSumsBuf : validTarGz }),
    });
    assert.equal(unreadableRes.ok, false);
    assert.equal(unreadableRes.reason, 'ERR_LOADER_SCRIPT_UNREADABLE');

    // 3. remote-host-transport: Promise-based chrome.storage.local adapter + transport config/port/disconnect helpers
    const promiseErrs = [];
    let getMode = 'resolve';
    const promiseChromeStore = {
      get(keys) {
        if (getMode === 'reject') return Promise.reject(new Error('GET_REJECT'));
        if (getMode === 'throw') throw new Error('GET_THROW');
        return Promise.resolve({ [keys[0]]: 'stored-val' });
      },
      set() { throw new Error('SET_SYNC_THROW'); },
      remove() { return Promise.reject(new Error('REMOVE_REJECT')); },
    };
    const pAdapter = createChromeLocalStorageAdapter(promiseChromeStore, (d) => promiseErrs.push(d));
    assert.equal(await pAdapter.hydrateKey('k1'), 'stored-val');
    assert.equal(pAdapter.getItem('k1'), 'stored-val');
    getMode = 'reject';
    assert.equal(await pAdapter.hydrateKey('k2'), null);
    getMode = 'throw';
    assert.equal(await pAdapter.hydrateKey('k3'), null);
    assert.equal(pAdapter.setItem('k1', 'v2'), false);
    assert.equal(pAdapter.removeItem('k1'), true);
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(promiseErrs.some((e) => e.includes('set_throw:SET_SYNC_THROW')));
    assert.ok(promiseErrs.some((e) => e.includes('remove_reject:REMOVE_REJECT')));

    const seenTransportUrls = [];
    const tr = createRemoteHostTransport({
      storagePort: { getValue: () => null, setValue: () => {}, removeValue: () => {} },
      fetchFn: async (u) => {
        seenTransportUrls.push(String(u));
        return new Response(JSON.stringify({ ok: true, hostVersion: '5.0.1', backups: [], ports: [], port: 41234 }), { status: 200 });
      },
    });
    assert.equal((await tr.connect({ baseUrl: 'http://127.0.0.1:19384', token: 'a'.repeat(32) })).ok, true);
    assert.equal((await tr.listConfigBackups('demo.net', 's:rw')).ok, true);
    assert.equal((await tr.restoreConfigBackup('demo.net', 's:rw', { backupFileName: 'a.bak' })).ok, true);
    assert.equal((await tr.resolveNetPort('demo.net', 'api')).port, 41234);
    assert.equal((await tr.listNetPorts('demo.net')).ok, true);
    tr.disconnect();
    assert.equal(tr.isConnected(), false);
    assert.ok(seenTransportUrls.some((u) => u.includes('/v1/config/backups')));
    assert.ok(seenTransportUrls.some((u) => u.includes('/v1/net/port-resolve')));
  } finally {
    rmSafe(tmpDir);
  }
});

test('Release packer, remote AST/header guards, net-fetch abort/timeout/DNS, update-manager stores, bundle size caps, and controller delegations enforce fail-closed boundaries', async () => {
  const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
  const { verifyRemoteBundleAst, normalizeHostLibUrl } = require('../../scripts/build-remote');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
  const { createUpdateManager } = require('../../src/runtime/main/update-manager');
  const { snapshotPluginBundleInMemory, snapshotPluginBundleInMemoryAsync } = require('../../src/runtime/main/trust-verifier');
  const { readSettingsFileSnapshotAsync, writeSettingsFileSnapshotAsync } = require('../../src/runtime/main/settings-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
  const { writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');

  const tmpDir = makeTempDir('extenra-final-boundaries-');
  try {
    // 1. pack-runtime-release: unsafe UNC outDir, hardlink entry in dist/runtime
    const fakeRepo = path.join(tmpDir, 'fake-repo');
    const fakeRt = path.join(fakeRepo, 'dist', 'runtime');
    fs.mkdirSync(path.dirname(fakeRt), { recursive: true });
    fs.cpSync(path.join(__dirname, '..', '..', 'dist', 'runtime'), fakeRt, { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'package.json'), JSON.stringify({ name: 'extenra', version: '5.0.1' }), 'utf8');
    const seedRt = path.join(tmpDir, 'rt-seed.js');
    fs.writeFileSync(seedRt, '// seed\n', 'utf8');
    fs.linkSync(seedRt, path.join(fakeRt, 'linked.js'));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir: path.join(tmpDir, 'out-hl') }),
      /ERR_DIST_RUNTIME_INTEGRITY:ERR_RUNTIME_FILE_UNLISTED:linked\.js/
    );
    fs.unlinkSync(path.join(fakeRt, 'linked.js'));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir: '\\\\evil\\share\\rel' }),
      /ERR_UNSAFE_RELEASE_PATH/
    );

    // 2. build-remote: verifyRemoteBundleAst eval-alias & constructor call, and control-char hostLibUrl rejection
    const evalAliasAst = verifyRemoteBundleAst('const myEval = eval; myEval("1");');
    assert.equal(evalAliasAst.ok, false);
    assert.ok(evalAliasAst.violations.some((v) => v.includes('FORBIDDEN_EVAL_ALIAS')));
    const ctorAst = verifyRemoteBundleAst('({}).constructor("return 1")();');
    assert.equal(ctorAst.ok, false);
    assert.ok(ctorAst.violations.some((v) => v.includes('FORBIDDEN_CONSTRUCTOR_CALL')));
    assert.throws(
      () => normalizeHostLibUrl('https://example.com/lib.js\n// @grant unsafe', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );
    assert.throws(
      () => normalizeHostLibUrl('https://user:pass@example.com/lib.js', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );
    assert.throws(
      () => normalizeHostLibUrl('https://example.com/lib.js#badhash', { defaultUpdateBaseUrl: 'https://example.com' }),
      /ERR_HOST_LIB_URL_UNSAFE/
    );

    // 3. net-fetch-broker: pre-aborted signal, mid-DNS abort, empty DNS records, timeout expiry, and throwing abort controller isolation
    const netBinding = { pluginId: 'demo.net', httpsHosts: ['example.com'], localLoopback: [], allowLoopback: false };
    const brokerPreAbort = createNetFetchBroker({
      lookupFn: async () => [{ address: '140.82.121.6', family: 4 }],
    });
    const preAc = new AbortController();
    preAc.abort();
    const preAbRes = await brokerPreAbort.fetchForPlugin(netBinding, 'https://example.com/a', { signal: preAc.signal });
    assert.equal(preAbRes.ok, false);
    assert.equal(preAbRes.reason, 'ERR_NET_ABORTED');
    assert.equal(preAbRes.aborted, true);

    let releaseSlowDns = null;
    const brokerDnsAbort = createNetFetchBroker({
      lookupFn: () => new Promise((resolve) => { releaseSlowDns = () => resolve([{ address: '140.82.121.6', family: 4 }]); }),
    });
    const dnsAc = new AbortController();
    const dnsAbP = brokerDnsAbort.fetchForPlugin(netBinding, 'https://example.com/dns', { signal: dnsAc.signal });
    await new Promise((r) => setTimeout(r, 10));
    dnsAc.abort();
    const dnsAbRes = await dnsAbP;
    assert.equal(dnsAbRes.ok, false);
    assert.equal(dnsAbRes.reason, 'ERR_NET_ABORTED');
    if (releaseSlowDns) releaseSlowDns();

    const brokerEmptyDns = createNetFetchBroker({
      lookupFn: async () => [],
    });
    const emptyDnsRes = await brokerEmptyDns.fetchForPlugin(netBinding, 'https://example.com/empty');
    assert.equal(emptyDnsRes.ok, false);

    const brokerTimeout = createNetFetchBroker({
      lookupFn: async () => [{ address: '140.82.121.6', family: 4 }],
      httpsModule: {
        request: () => {
          const req = new EventEmitter();
          req.setTimeout = (_ms, cb) => {
            if (typeof cb === 'function') process.nextTick(cb);
          };
          req.destroy = () => {};
          req.end = () => {};
          return req;
        },
      },
    });
    const timeoutRes = await brokerTimeout.fetchForPlugin(netBinding, 'https://example.com/slow', { timeoutMs: 500 });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.reason, 'ERR_NET_TIMEOUT');

    // 4. update-manager: unsafe path fail-closed, in-memory trusted sources without file & missing file, and disposed checkAllUpdates
    const umUnsafe = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: '\\\\evil\\share\\data',
      trustedSourcesPath: '\\\\evil\\share\\trusted-sources.json',
      disableScheduler: true,
    });
    assert.equal(umUnsafe.getTrustedSources().allowUnlisted, undefined);
    const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
    const umMem = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: null,
      trustedSourcesPath: null,
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      disableScheduler: true,
    });
    assert.equal(umMem.getTrustedSources().policy.schemaVersion, 1);
    assert.equal(umMem.updateTrustedSources({ allowCustomRepos: true }).ok, false);
    umMem.dispose();
    const dispChk = await umMem.checkAllUpdates();
    assert.equal(dispChk.ok, false);

    const umMissingPolicy = createUpdateManager({
      hostVersion: '5.0.1',
      hostDataDir: path.join(tmpDir, 'um-missing'),
      trustedSourcesPath: path.join(tmpDir, 'um-missing', 'trusted-sources.json'),
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      disableScheduler: true,
    });
    assert.equal(umMissingPolicy.getTrustedSources().policy.schemaVersion, 1);
    assert.equal(umMissingPolicy.updateTrustedSources({ trustedOwners: ['jaeseongs95'] }).ok, true);
    umMissingPolicy.dispose();

    // 5. trust-verifier: bundle single-file TOO_LARGE & hardlink rejection (sync & async)
    const bigPlugDir = path.join(tmpDir, 'big-plug');
    fs.mkdirSync(bigPlugDir, { recursive: true });
    fs.writeFileSync(path.join(bigPlugDir, 'huge.js'), Buffer.alloc(8 * 1024 * 1024 + 64, 0x20));
    assert.throws(() => snapshotPluginBundleInMemory(bigPlugDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bigPlugDir), /ERR_BUNDLE_SIZE_LIMIT_EXCEEDED/);
    fs.unlinkSync(path.join(bigPlugDir, 'huge.js'));
    fs.linkSync(seedRt, path.join(bigPlugDir, 'linked.js'));
    assert.throws(() => snapshotPluginBundleInMemory(bigPlugDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    await assert.rejects(() => snapshotPluginBundleInMemoryAsync(bigPlugDir), /ERR_BUNDLE_SYMLINK_ESCAPE/);
    fs.unlinkSync(path.join(bigPlugDir, 'linked.js'));

    // 6. settings-bridge, config-bridge, and secrets-vault async realpath escape, reserved path, and depth boundaries
    const sbDir = path.join(tmpDir, 'sb-esc');
    fs.mkdirSync(sbDir, { recursive: true });
    fs.writeFileSync(path.join(sbDir, 'app.json'), '{"a":1}', 'utf8');
    const escapeRpFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.basename(String(p)) === 'app.json') return path.join(tmpDir, 'outside.json');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal(
      (await readSettingsFileSnapshotAsync(sbDir, { fileName: 'app.json' }, { fsImpl: escapeRpFs })).reason,
      'ERR_SETTINGS_REALPATH_ESCAPE'
    );
    assert.equal(
      (
        await readSettingsFileSnapshotAsync(
          sbDir,
          { fileName: 'app.json' },
          { reservedFilePaths: [path.join(sbDir, 'nonexistent-reserved.json'), path.join(sbDir, 'app.json')] }
        )
      ).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );
    assert.equal(
      (
        await writeSettingsFileSnapshotAsync(
          sbDir,
          { fileName: 'app.json' },
          '{"a":2}',
          {
            fsImpl: {
              promises: {
                ...fs.promises,
                async chmod() { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); },
              },
            },
          }
        )
      ).ok,
      true
    );

    const cfgFile = path.join(tmpDir, 'cfg-depth', 'c.json');
    fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: '\\\\evil\\share\\c.json', maxBytes: 4096 }, 4096, '{}')).ok,
      false
    );
    let flipCfgCount = 0;
    const flipCfgFs = {
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(path.dirname(cfgFile))) {
            flipCfgCount += 1;
            if (flipCfgCount === 1) return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{}', {}, { fsImpl: flipCfgFs })).reason,
      'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN'
    );

    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vBinding = { maxKeys: 4, maxBytes: 1024, allowRead: true };
    const unsafeVault = createSecretsVault({ vaultPath: '\\\\evil\\share\\v.json', safeStorage: fakeSafeStorage });
    assert.equal((await unsafeVault.deleteSecretAsync('demo.net', vBinding, 'k')).ok, false);
    const vEscapePath = path.join(sbDir, 'vault-esc.json');
    fs.writeFileSync(vEscapePath, '{"schemaVersion":1,"plugins":{}}', 'utf8');
    const escVault = createSecretsVault({
      vaultPath: vEscapePath,
      safeStorage: fakeSafeStorage,
      fsImpl: {
        promises: {
          ...fs.promises,
          async realpath(p) {
            if (path.basename(String(p)) === 'vault-esc.json') return path.join(tmpDir, 'outside-vault.json');
            return fs.promises.realpath(p);
          },
        },
      },
    });
    assert.equal((await escVault.deleteSecretAsync('demo.net', vBinding, 'k')).reason, 'ERR_SECRETS_VAULT_PATH_ESCAPE');

    // 7. init-main controller admin/bridge/update delegation methods
    const initAddons = path.join(tmpDir, 'init-addons');
    const initPlugins = path.join(tmpDir, 'init-plugins');
    const initData = path.join(tmpDir, 'init-data');
    fs.mkdirSync(initAddons, { recursive: true });
    fs.mkdirSync(initPlugins, { recursive: true });
    fs.mkdirSync(initData, { recursive: true });
    const appStub = new EventEmitter();
    appStub.isReady = () => true;
    appStub.whenReady = () => Promise.resolve();
    const ctrl = createHostRuntimeController(
      {
        addonsDir: initAddons,
        pluginsRootDir: initPlugins,
        settingsDataDir: initData,
        trustPolicyPath: path.join(initData, 'trust-policy.json'),
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        profile: { id: 'test-host', supportedCapabilities: ['renderer'] },
      },
      {
        app: appStub,
        session: { defaultSession: { registerPreloadScript: () => 'p1' } },
        ipcMain: { on: () => {}, handle: () => {}, removeHandler: () => {} },
        disableUpdateScheduler: true,
      }
    );
    ctrl.start();
    assert.equal((await ctrl.configureRemoteBridge({ enabled: false })).ok, true);
    assert.equal(ctrl.rotateRemoteBridgeToken().ok, true);
    assert.equal(ctrl.copyRemoteBundleUpdateUrl().ok, false);
    assert.equal((await ctrl.rebuildRemoteBundle()).ok, false);
    assert.equal(ctrl.setRemoteAddonPreference('bad id!', true).ok, false);
    assert.equal(ctrl.bindPluginUpdateSource('bad id!', 'https://github.com/a/b').ok, false);
    assert.equal(ctrl.updateTrustedSources({ allowCustomRepos: false }).ok, true);
    assert.equal(ctrl.refreshSettingsBridge('missing.plugin'), 0);
    assert.equal((await ctrl.applyHostUpdate()).ok, false);
    assert.equal((await ctrl.applyPluginUpdate('missing.plugin')).ok, false);
    await ctrl.dispose();
  } finally {
    rmSafe(tmpDir);
  }
});

test('Targeted boundary invariants: remote hydrateSettings secret/cache faults, service-bus-policy caps, async writeTemp/prepare/watcher/vault TOCTOU flips, and updater copy fault', async () => {
  const { validateServicePermissions } = require('../../src/core/service-bus-policy');
  const { createSettingsBridge, writeSettingsFileSnapshotAsync } = require('../../src/runtime/main/settings-bridge');
  const { writeFileScopeSnapshotAsync } = require('../../src/runtime/main/config-bridge');
  const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');

  const tmpDir = makeTempDir('extenra-top-uncov-');
  try {
    // 1. service-bus-policy: validateServicePermissions boundary matrix (non-object, caps, duplicates, invalid callers/consume)
    assert.equal(validateServicePermissions('demo.svc', null).ok, true);
    assert.equal(validateServicePermissions('demo.svc', []).reason, 'ERR_INVALID_SERVICE_PERMISSIONS');
    const badProvide = validateServicePermissions('demo.svc', { provide: 'nope', consume: 'nope' });
    assert.equal(badProvide.ok, false);
    assert.ok(badProvide.errors.length >= 2);
    const overProvide = validateServicePermissions('demo.svc', {
      provide: Array.from({ length: 40 }, (_, i) => ({ name: `demo.svc:s${i}` })),
      consume: Array.from({ length: 80 }, (_, i) => `other.svc:c${i}`),
    });
    assert.equal(overProvide.ok, false);
    const edgeProvide = validateServicePermissions('demo.svc', {
      provide: [
        null,
        { name: 'bad name!' },
        { name: 'demo.svc.ok', allowedCallers: 'not-array' },
        { name: 'demo.svc.dup', allowedCallers: ['*'] },
        { name: 'demo.svc.dup', allowedCallers: ['*'] },
        { name: 'demo.svc.manycallers', allowedCallers: Array.from({ length: 140 }, (_, i) => `p${i}.id`) },
        { name: 'demo.svc.mix', allowedCallers: ['good.caller', 'good.caller', 'bad caller!'] },
      ],
      consume: [123, 'bad consume!', 'other.svc.api', 'other.svc.api'],
    });
    assert.equal(edgeProvide.ok, false);
    assert.ok(edgeProvide.errors.some((e) => e.includes('Duplicate provided service')));
    assert.ok(edgeProvide.errors.some((e) => e.includes('allowedCallers must be an array')));
    assert.ok(edgeProvide.errors.some((e) => e.includes('exceeds maximum entries')));

    // 2. remote-host-bridge hydrateSettings: secret rejection, cache write error tolerance, failed/rejected remote fallback
    let remoteSnapResp = { ok: true, snapshot: { status: 'ok', data: { token: 'ghp_1234567890abcdefghijklmnopqrstuvwx' } } };
    let rejectRemoteRead = false;
    const recordedErrs = [];
    const hBridge = createRemoteHostBridge({
      storage: {
        getItem: () => null,
        setItem: () => { throw new Error('CACHE_QUOTA_ERR'); },
        removeItem: () => {},
      },
      remoteTransport: {
        isConnected: () => true,
        getStatus: () => ({ connected: true }),
        readSettings: async () => {
          if (rejectRemoteRead) throw new Error('REMOTE_READ_NET_ERR');
          return remoteSnapResp;
        },
      },
      onError: (entry) => recordedErrs.push(String(entry && entry.detail ? entry.detail : entry)),
    });
    hBridge.bindSettingsPlugin('demo.set', { maxBytes: 4096, rejectSecrets: true });
    assert.equal(await hBridge.hydrateSettings('demo.set'), null);
    assert.ok(recordedErrs.some((m) => m.includes('ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN')));

    remoteSnapResp = { ok: true, snapshot: { status: 'ok', data: { theme: 'light' } } };
    const cachedSnap = await hBridge.hydrateSettings('demo.set');
    assert.equal(cachedSnap.data.theme, 'light');
    assert.ok(recordedErrs.some((m) => m.includes('settings_cache_write_failed: CACHE_QUOTA_ERR')));

    remoteSnapResp = { ok: false, reason: 'ERR_OFFLINE' };
    assert.equal(await hBridge.hydrateSettings('demo.set'), null);
    rejectRemoteRead = true;
    assert.equal(await hBridge.hydrateSettings('demo.set'), null);
    hBridge.dispose();

    // 3. settings-bridge async: prepareSettingsSnapshotWriteAsync TOCTOU post-mkdir symlink, target lstat EACCES, realpath fail/escape, watcher dispose & symlink
    const sbDir = path.join(tmpDir, 'sb-toctou');
    fs.mkdirSync(sbDir, { recursive: true });
    const sbTarget = path.join(sbDir, 'prefs.json');
    fs.writeFileSync(sbTarget, '{"a":1}', 'utf8');

    let sbMkdirDone = false;
    const sbPostMkdirSymFs = {
      promises: {
        ...fs.promises,
        async mkdir(p, opts) {
          sbMkdirDone = true;
          return fs.promises.mkdir(p, opts);
        },
        async lstat(p, opts) {
          if (sbMkdirDone && path.resolve(p) === path.resolve(sbDir)) {
            return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'prefs.json' }, '{"a":2}', { fsImpl: sbPostMkdirSymFs })).reason,
      'ERR_SETTINGS_SYMLINK_FORBIDDEN'
    );

    let sbStatMkdirDone = false;
    const sbTargetStatErrFs = {
      promises: {
        ...fs.promises,
        async mkdir(p, opts) {
          sbStatMkdirDone = true;
          return fs.promises.mkdir(p, opts);
        },
        async lstat(p, opts) {
          if (sbStatMkdirDone && path.resolve(p) === path.resolve(sbTarget)) {
            throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'prefs.json' }, '{"a":2}', { fsImpl: sbTargetStatErrFs })).reason,
      'ERR_SETTINGS_STAT_FAILED'
    );

    const sbTargetRpErrFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.resolve(p) === path.resolve(sbTarget)) throw new Error('RP_TARGET_ERR');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'prefs.json' }, '{"a":2}', { fsImpl: sbTargetRpErrFs })).reason,
      'ERR_SETTINGS_REALPATH_FAILED'
    );

    const sbTargetEscapeFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.resolve(p) === path.resolve(sbTarget)) return path.join(tmpDir, 'escaped-prefs.json');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal(
      (await writeSettingsFileSnapshotAsync(sbDir, { fileName: 'prefs.json' }, '{"a":2}', { fsImpl: sbTargetEscapeFs })).reason,
      'ERR_SETTINGS_REALPATH_ESCAPE'
    );

    // ensureWatcherAsync hit with disposed=true via onSnapshotChange callback disposing bridge mid-finalize
    let sbMidDispose = null;
    sbMidDispose = createSettingsBridge({
      settingsDataDir: sbDir,
      onSnapshotChange: () => {
        if (sbMidDispose) sbMidDispose.dispose();
      },
    });
    const midDisposeRes = await sbMidDispose.writeSnapshotForPluginAsync('p1', { fileName: 'prefs.json' }, '{"a":3}');
    assert.equal(midDisposeRes.ok, false);
    assert.equal(midDisposeRes.reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');

    // 4. config-bridge async: writeTempConfigBufferAsync primary ENOSPC + close error, and close-only error after fsync noise
    const cfgDir = path.join(tmpDir, 'cfg-tmp-fault');
    const cfgFile = path.join(cfgDir, 'app.json');
    fs.mkdirSync(cfgDir, { recursive: true });
    fs.writeFileSync(cfgFile, '{"v":1}', 'utf8');

    const tmpWriteAndCloseFailFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).includes('.tmp.')) {
            return {
              writeFile: async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }); },
              sync: async () => {},
              close: async () => {
                await fh.close();
                throw new Error('CLOSE_SECONDARY');
              },
            };
          }
          return fh;
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{"v":2}', {}, { fsImpl: tmpWriteAndCloseFailFs })).reason,
      'ERR_CONFIG_WRITE_FAILED'
    );

    const tmpSyncNoiseCloseFailFs = {
      promises: {
        ...fs.promises,
        async open(p, flags, mode) {
          const fh = await fs.promises.open(p, flags, mode);
          if (String(p).includes('.tmp.')) {
            return {
              writeFile: (...a) => fh.writeFile(...a),
              sync: async () => { throw new Error('FSYNC_UNSUPPORTED'); },
              close: async () => {
                await fh.close();
                throw new Error('CLOSE_ONLY_ERR');
              },
            };
          }
          return fh;
        },
      },
    };
    assert.equal(
      (await writeFileScopeSnapshotAsync('main', { path: cfgFile, maxBytes: 4096 }, 4096, '{"v":3}', {}, { fsImpl: tmpSyncNoiseCloseFailFs })).reason,
      'ERR_CONFIG_WRITE_FAILED'
    );

    // 5. secrets-vault async: prepareVaultWriteAsync post-mkdir symlink, target lstat EACCES, realpath escape
    const fakeSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf8'),
      decryptString: (b) => b.toString('utf8'),
    };
    const vBinding = { maxKeys: 4, maxBytes: 1024, allowRead: true };
    const vDir = path.join(tmpDir, 'vault-toctou');
    fs.mkdirSync(vDir, { recursive: true });
    const vTarget = path.join(vDir, 'secrets.json');
    fs.writeFileSync(vTarget, '{"schemaVersion":1,"plugins":{}}', 'utf8');

    let vMkdirDone = false;
    const vPostMkdirSymFs = {
      promises: {
        ...fs.promises,
        async mkdir(p, opts) {
          vMkdirDone = true;
          return fs.promises.mkdir(p, opts);
        },
        async lstat(p, opts) {
          if (vMkdirDone && path.resolve(p) === path.resolve(vDir)) {
            return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    const vSymVault = createSecretsVault({ vaultPath: vTarget, safeStorage: fakeSafeStorage, fsImpl: vPostMkdirSymFs });
    assert.equal((await vSymVault.setSecretAsync('demo.p', vBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_SYMLINK_FORBIDDEN');

    const vEscWriteFs = {
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.resolve(p) === path.resolve(vTarget)) return path.join(tmpDir, 'outside-v.json');
          return fs.promises.realpath(p);
        },
      },
    };
    const vEscWriteVault = createSecretsVault({ vaultPath: vTarget, safeStorage: fakeSafeStorage, fsImpl: vEscWriteFs });
    assert.equal((await vEscWriteVault.setSecretAsync('demo.p', vBinding, 'k', 'v')).reason, 'ERR_SECRETS_VAULT_PATH_ESCAPE');
  } finally {
    rmSafe(tmpDir);
  }
});

test('Final security & error boundaries: build-runtime template-key AST, installer data-hardlink/copy/PAX/lock-race, lifecycle-port & admin write-fail, and remote-bootstrap unavailable handlers', async () => {
  const zlib = require('node:zlib');
  const { scanAstZeroDepFile, verifyPublicHygieneTree } = require('../../scripts/build-runtime');
  const {
    syncPluginDirectoryPreservingData,
    extractTarGzSafeAsync,
    acquirePluginSyncLock,
    releasePluginSyncLock,
  } = require('../../src/runtime/main/github-addon-installer');
  const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
  const { writeFileScopeSnapshot } = require('../../src/runtime/main/config-bridge');

  const tmpDir = makeTempDir('extenra-final-95-');
  try {
    // 1. build-runtime: template literal member key AST scan & public hygiene directory scan
    const astSampleFile = path.join(tmpDir, 'tpl-require.js');
    fs.writeFileSync(astSampleFile, 'globalThis[`require`]("bad-pkg");\n', 'utf8');
    const tplAst = scanAstZeroDepFile(astSampleFile);
    assert.ok(Array.isArray(tplAst));
    assert.equal(verifyPublicHygieneTree(path.join(tmpDir, 'nonexistent-hygiene-dir')).ok, true);

    // 2. github-addon-installer: target/data hardlink rejected, nested data subdir preserved, copy read failure, PAX invalid len, lock race & number ino
    const syncBase = path.join(tmpDir, 'sync-data-edges');
    const syncParent = path.join(syncBase, 'plugins');
    const syncStaged = path.join(syncBase, 'staged');
    const syncTarget = path.join(syncParent, 'demo-data');
    fs.mkdirSync(path.join(syncStaged, 'lib'), { recursive: true });
    fs.mkdirSync(path.join(syncTarget, 'data', 'nested'), { recursive: true });
    fs.writeFileSync(path.join(syncStaged, 'index.js'), 'module.exports = 2;\n', 'utf8');
    fs.writeFileSync(path.join(syncStaged, 'lib', 'util.js'), 'module.exports = 1;\n', 'utf8');
    fs.writeFileSync(path.join(syncTarget, 'data', 'nested', 'state.json'), '{"keep":42}', 'utf8');

    // Nested data subdir preserved across sync
    await syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent });
    assert.equal(fs.readFileSync(path.join(syncTarget, 'data', 'nested', 'state.json'), 'utf8'), '{"keep":42}');

    // Hardlink inside target/data/ rejected fail-closed during copyDataSubtreeToStageAsync
    const extDataSeed = path.join(tmpDir, 'ext-data-seed.json');
    fs.writeFileSync(extDataSeed, '{"secret":1}', 'utf8');
    const dataHl = path.join(syncTarget, 'data', 'linked.json');
    fs.linkSync(extDataSeed, dataHl);
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent }),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    fs.unlinkSync(dataHl);

    // copyRegularFileNoHardlinkAtomicAsync open EACCES error propagated as ERR_INSTALL_COPY_READ_FAILED
    const failCopyOpenFs = {
      ...fs.promises,
      async open(p, flags, mode) {
        if (path.basename(String(p)) === 'state.json') throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return fs.promises.open(p, flags, mode);
      },
    };
    await assert.rejects(
      () => syncPluginDirectoryPreservingData(syncStaged, syncTarget, { pluginsRootDir: syncParent, fsPromises: failCopyOpenFs }),
      /ERR_INSTALL_COPY_READ_FAILED/
    );

    // Sync lock concurrent reclaim race failing on both attempts -> ERR_PLUGIN_SYNC_LOCK_BUSY, plus number ino lock ownership
    const raceLockPath = path.join(syncParent, '.demo-data.extenra-sync.lock');
    fs.writeFileSync(raceLockPath, JSON.stringify({ pid: 999999, token: 'old', acquiredAt: 1 }), 'utf8');
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(raceLockPath, oldTime, oldTime);
    const raceLockFs = {
      ...fs.promises,
      async writeFile(p, data, opts) {
        if (String(p).endsWith('.extenra-sync.lock')) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
        return fs.promises.writeFile(p, data, opts);
      },
      async rename() {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
    };
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(syncStaged, syncTarget, {
          pluginsRootDir: syncParent,
          tempRootDir: syncParent,
          fsPromises: raceLockFs,
        }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
    fs.unlinkSync(raceLockPath);

    // Sync lock with non-bigint number ino exercises number-ino ownership comparison in releasePluginSyncLock
    const numInoFs = {
      ...fs,
      lstatSync(p, opts) {
        const st = fs.lstatSync(p);
        if (opts && opts.bigint && String(p).endsWith('.extenra-sync.lock')) {
          return { ...st, ino: 12345, dev: 1, nlink: 1, size: st.size, mtimeMs: st.mtimeMs, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
        }
        return fs.lstatSync(p, opts);
      },
      fstatSync(fd, opts) {
        const st = fs.fstatSync(fd);
        if (opts && opts.bigint) {
          return { ...st, ino: 12345, dev: 1, nlink: 1, size: st.size, mtimeMs: st.mtimeMs, isSymbolicLink: () => false, isFile: () => true, isDirectory: () => false };
        }
        return st;
      },
    };
    const numLock = acquirePluginSyncLock(syncParent, 'num-ino', { fsSync: numInoFs });
    assert.equal(numLock.ownIno, 12345);
    releasePluginSyncLock(numLock);
    assert.equal(fs.existsSync(numLock.lockPath), false);

    // extractTarGzSafeAsync with dot entry and malformed PAX length record
    const makeTarEntry = (name, buf, typeFlag = '0') => {
      const hdr = Buffer.alloc(512, 0);
      hdr.write(name, 0, Math.min(name.length, 100), 'utf8');
      hdr.write('0000644\0', 100, 8, 'ascii');
      hdr.write('0000000\0', 108, 8, 'ascii');
      hdr.write('0000000\0', 116, 8, 'ascii');
      hdr.write(`${buf.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      hdr.write('00000000000\0', 136, 12, 'ascii');
      hdr.write('        ', 148, 8, 'ascii');
      hdr[156] = typeFlag.charCodeAt(0);
      hdr.write('ustar\0', 257, 6, 'ascii');
      hdr.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += hdr[i];
      hdr.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      const padLen = (512 - (buf.length % 512)) % 512;
      return Buffer.concat([hdr, buf, Buffer.alloc(padLen, 0)]);
    };
    const paxTarGz = zlib.gzipSync(
      Buffer.concat([
        makeTarEntry('./', Buffer.alloc(0), '5'),
        makeTarEntry('PaxHeaders/bad', Buffer.from('badlen path=x\n', 'utf8'), 'x'),
        makeTarEntry('pkg/ok.js', Buffer.from('module.exports = 1;\n', 'utf8'), '0'),
        Buffer.alloc(1024, 0),
      ])
    );
    const paxOut = path.join(tmpDir, 'pax-out');
    const paxRes = await extractTarGzSafeAsync(paxTarGz, paxOut);
    assert.equal(paxRes.fileCount, 1);

    // 3. host-admin-service: approveAddonTrust & revokeAddonTrust fail closed when trustPolicyPath is a directory (write failure)
    const admAddons = path.join(tmpDir, 'adm-addons');
    const admPlugins = path.join(tmpDir, 'adm-plugins');
    const dirPolicyPath = path.join(tmpDir, 'policy-is-dir');
    fs.mkdirSync(admAddons, { recursive: true });
    fs.mkdirSync(path.join(admPlugins, 'demo.wfail'), { recursive: true });
    fs.mkdirSync(dirPolicyPath, { recursive: true });
    fs.writeFileSync(path.join(admPlugins, 'demo.wfail', 'index.js'), 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(admAddons, 'demo.wfail.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.wfail',
        displayName: 'Write Fail',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'index.js' },
      }),
      'utf8'
    );
    const admWriteFail = createHostAdminService({
      addonsDir: admAddons,
      pluginsRootDir: admPlugins,
      trustPolicyPath: dirPolicyPath,
      hostVersion: '5.0.1',
    });
    assert.equal((await admWriteFail.approveAddonTrust('demo.wfail')).ok, false);
    assert.equal((await admWriteFail.revokeAddonTrust('demo.wfail')).ok, false);

    // 4. config-bridge sync writePrivateBackup tolerates backup rotation readdirSync error
    const cfgSyncDir = path.join(tmpDir, 'cfg-sync-rot');
    const cfgSyncFile = path.join(cfgSyncDir, 's.json');
    const cfgSyncBak = path.join(cfgSyncDir, 'baks');
    fs.mkdirSync(cfgSyncBak, { recursive: true });
    fs.writeFileSync(cfgSyncFile, '{"v":1}\n', 'utf8');
    const rotFailSyncFs = {
      ...fs,
      readdirSync() { throw new Error('READDIR_SYNC_FAIL'); },
    };
    const rotSyncRes = writeFileScopeSnapshot('main', { path: cfgSyncFile, backupDir: cfgSyncBak, maxBytes: 4096 }, 4096, '{"v":2}', {}, { fsImpl: rotFailSyncFs });
    assert.equal(rotSyncRes.ok, true);
  } finally {
    rmSafe(tmpDir);
  }
});

test('SDK sink analyzer dynamic URI/attribute/descriptor/container/TextDecoder/generator vectors and test-host boundary contracts', async () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');
  const { createTestHost } = require('../../packages/sdk/src/test-host');

  // 1. js-sink-analyzer: dynamic URI, Blob attribute, execCommand, descriptor/assign/legacy-accessor, TextDecoder, generator, class static, bound callback, DOM lists
  const blockedSdkVectors = [
    'const u = URL.createObjectURL(new Blob(["<svg/>"], { type: "image/svg+xml" })); document.body.setAttribute("href", u);',
    'const x = location.hash; document.body.setAttribute("href", "javascript:" + x);',
    'const cmd = location.hash; document.execCommand(cmd);',
    'const a = document.createElement("a"); Object.defineProperty(a, "href", { get: () => "javascript:alert(1)" });',
    'const k = location.hash; Object.assign(document.body, { [k]: "<b>1</b>" });',
    'const k = location.hash; document.body.__defineGetter__(k, () => 1);',
    'const k = location.hash; document.body.__defineSetter__(k, () => {});',
    'const x = location.hash; location.assign("javascript:" + x);',
    'const x = location.hash; window.open("data:text/html," + x);',
    'const x = location.hash; location.href = "javascript:" + x;',
    'const x = location.hash; location.href = new URL("javascript:" + x).href;',
    'const r = /x/; const s = "exval".replace(r, ""); globalThis[s.normalize()]("1");',
    'const f = ((a, b) => a + b).bind(null, "ev"); globalThis[f("al")]("1");',
    'function* g() { yield "eval"; } for (const k of g()) globalThis[k]("1");',
    'const enc = location.hash; globalThis[new TextDecoder(enc).decode(new Uint8Array([101, 118, 97, 108]))]("1");',
    'const buf = new Uint8Array(location.hash.length); globalThis[new TextDecoder("utf-8").decode(buf)]("1");',
    'const arr = Array.from(document.querySelectorAll("div")); arr[0].innerHTML = "<b>1</b>";',
    'for (const el of document.getElementsByTagName("div")) { el.innerHTML = "<b>1</b>"; }',
    'const fn = ((a) => a).bind(null); const k = ["innerHTML"].map(fn)[0]; document.body[k] = "<b>1</b>";',
    'class A { static k = "eval"; } class B extends A {} globalThis[B.k]("1");',
    'const mk = Function.prototype.bind.call(String.fromCharCode, null); globalThis[mk(101, 118, 97, 108)]("1");',
    'const k = Reflect.apply(String.fromCharCode, null, [101, 118, 97, 108]); globalThis[k]("1");',
    'const run = (cb, v) => cb.call(null, v); run((k) => { globalThis[k]("1"); }, "eval");',
    'const run = (cb, v) => Reflect.apply(cb, null, [v]); run((k) => { globalThis[k]("1"); }, "eval");',
    'const big = Array.from({ length: 65 }, (_, i) => i); const o = Object.fromEntries(big.map((i) => ["k" + i, "eval"])); globalThis[o.k0]("1");',
    'const x = Number("not-a-number"); const b = BigInt("bad"); const sp = new URLSearchParams("%E0%A4%A"); const k = "e" + String(x) + String(b) + sp.toString(); globalThis[k]("1");',
    'const C = function() { this.k = "eval"; }; const c = new C(); globalThis[c.k]("1");',
    `const o = { ${Array.from({ length: 70 }, (_, i) => `p${i}: { value: 1 }`).join(', ')} }; Object.defineProperties(document.body, o);`,
  ];
  for (let i = 0; i < blockedSdkVectors.length; i += 1) {
    const code = blockedSdkVectors[i];
    const ast = bundledAcorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected analyzeEstreeProgram to block SDK vector #${i}: ${code}`);
  }

  // 2. test-host: restricted port guards + trusted settings/config/secrets boundary contracts + remote-web disconnected ports
  const roHost = createTestHost({
    surface: 'desktop',
    configScopes: { 's:ro': { access: 'ro', data: { v: 1 } }, 's:rw': { access: 'rw', data: { v: 1 } } },
  });
  const ctxR = await roHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.restricted',
    displayName: 'TH Restricted',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer', 'net'],
    entry: { rendererScript: 'index.js' },
    permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['api'] } },
  });
  assert.ok(ctxR);
  assert.equal(ctxR.configBridge, undefined);
  assert.equal(ctxR.secrets, undefined);
  assert.equal((await ctxR.net.resolvePort('api')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await ctxR.net.allocatePort('api')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await ctxR.net.releasePort('api')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await ctxR.net.listPorts()).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  const ctxT = await roHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.trusted',
    displayName: 'TH Trusted',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'settingsBridge', 'configBridge', 'net', 'secrets'],
    entry: { rendererScript: 'index.js' },
    settingsBridge: { enabled: true, fileName: 'th-t.json' },
    permissions: {
      configBridge: { scopes: [{ scopeId: 's:ro', access: 'ro' }, { scopeId: 's:rw', access: 'rw' }] },
      net: { httpsHosts: ['example.com'], localLoopback: ['api'] },
      secrets: { maxKeys: 4, maxBytes: 256, allowRead: false },
    },
  });
  assert.ok(ctxT);
  await assert.rejects(() => ctxT.settingsBridge.save('{bad-json'), /ERR_SETTINGS_MUST_BE_OBJECT/);
  await assert.rejects(() => ctxT.settingsBridge.save([]), /ERR_SETTINGS_MUST_BE_OBJECT/);
  await assert.rejects(() => ctxT.configBridge.write('s:ro', { v: 2 }), /ERR_CONFIG_SCOPE_READ_ONLY/);
  await assert.rejects(() => ctxT.configBridge.restoreBackup('s:ro'), /ERR_CONFIG_SCOPE_READ_ONLY/);
  assert.equal((await ctxT.configBridge.restoreBackup('s:rw', { backupFileName: 'missing.bak' })).ok, false);
  assert.equal((await ctxT.secrets.set('k1', 'v1')).ok, true);
  assert.equal(await ctxT.secrets.has('k1'), true);
  assert.equal(ctxT.secrets.get, undefined);
  assert.deepEqual(await ctxT.secrets.keys(), ['k1']);
  assert.equal(await ctxT.secrets.delete('k1'), true);
  roHost.disposePlugin('demo.th.restricted');
  roHost.disposePlugin('demo.th.trusted');

  // Remote-web disconnected & connected port contracts
  const remoteHostOff = createTestHost({ surface: 'remote-web', remoteBridgeConnected: false });
  const ctxRemOff = await remoteHostOff.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.remote.off',
    displayName: 'TH Remote Off',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'net'],
    entry: { rendererScript: 'index.js' },
    permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['api'] } },
  });
  assert.equal((await ctxRemOff.net.resolvePort('api')).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  assert.equal((await ctxRemOff.net.listPorts()).reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
  remoteHostOff.disposePlugin('demo.th.remote.off');

  const remoteHostOn = createTestHost({ surface: 'remote-web', remoteBridgeConnected: true });
  const ctxRemOn = await remoteHostOn.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.remote.on',
    displayName: 'TH Remote On',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'net'],
    entry: { rendererScript: 'index.js' },
    permissions: { net: { httpsHosts: ['example.com'], localLoopback: ['api'] } },
  });
  assert.equal((await ctxRemOn.net.resolvePort('api')).reason, 'ERR_PORT_LEASE_NOT_FOUND');
  assert.equal((await ctxRemOn.net.allocatePort('api')).reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
  assert.equal((await ctxRemOn.net.releasePort('api')).reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
  assert.equal((await ctxRemOn.net.listPorts()).ok, true);
  remoteHostOn.disposePlugin('demo.th.remote.on');
});

test('js-sink-analyzer fail-closed overflow, dynamic URI/execCommand/assign, bound meta-call, and constructor budget boundaries', () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');

  const bigCtorBody = Array.from({ length: 135 }, (_, i) => `const v${i} = ${i};`).join(' ');
  const bigArrItems = Array.from({ length: 55 }, (_, i) => `'x${i}'`).join(', ');
  const longLiteral = 'a'.repeat(5000);
  const vectors = [
    // checkUrlAttrValue / checkExecCommandArgs / checkDangerousUriArg dynamic & non-exact strings
    'const bytes = Uint8Array.from([1, 2], (x) => x); const dyn = new TextDecoder().decode(bytes); document.body.setAttribute("href", dyn);',
    'document.execCommand("insert" + location.hash);',
    'const emptyExec = unknownGlobal; document.execCommand(emptyExec);',
    'const bytes = Uint8Array.from([1, 2], (x) => x); const dynUrl = new TextDecoder().decode(bytes); window.open(dynUrl);',
    'window.open(unknownGlobal);',
    'const bytes = Uint8Array.from([1, 2], (x) => x); const a = document.createElement("a"); a.href = new TextDecoder().decode(bytes);',
    // checkDescriptorUriValue overflow & boundCalls & boundFnNodes
    `const a = document.createElement("a"); Object.defineProperty(a, "href", { get: "${longLiteral}" });`,
    'const a = document.createElement("a"); const mk = (p) => p + "alert(1)"; Object.defineProperty(a, "href", { get: mk.bind(null, "javascript:") });',
    'const a = document.createElement("a"); Object.defineProperty(a, "href", { get: String.prototype.concat.bind("javascript:", "alert(1)") });',
    // checkObjectAssignSources unresolved dynamic key on privileged target
    'const k = unknownGlobal; Object.assign(window, { [k]: 1 });',
    // populateNewUrlRec overflow propagation into URL.href
    `const u = new URL("${longLiteral}"); const a = document.createElement("a"); a.href = u.href;`,
    // populateReflectGetHelperFlags DOM_EL_LIST
    'const list = document.querySelectorAll("div"); const first = Reflect.get(list, 0); first.innerHTML = "<b>1</b>";',
    // applyGroupByItem bound function callback
    'const tag = (p, v) => p + v; const g = Object.groupBy(["eval"], tag.bind(null, "k_")); globalThis[g.k_eval[0]]("1");',
    'const tag = (p, v) => p + v; const m = Map.groupBy(["eval"], tag.bind(null, "k_")); globalThis[m.get("k_eval")[0]]("1");',
    // isStringProducingBindMetaCall / isStringProducingReturnedCallee / isMemberMetaStringCall
    'const b = Function.prototype.bind; const f = b(String.fromCharCode); setTimeout(f(97), 0);',
    'const ra = Reflect.apply; const f = ra(Function.prototype.bind, String.fromCharCode, [null]); setTimeout(f(97), 0);',
    'const mc = Function.prototype.call; setTimeout(mc.call(String.fromCharCode, null, 97), 0);',
    'function getBound() { return String.prototype.concat.bind("a"); } setTimeout(getBound()("b"), 0);',
    // collectFromArrowOrBoundBody expression-body arrow IIFE + applyThisMemberMutation + handleThisStmtList budget overflow
    'class X { constructor() { (() => (this.a = "eval"))(); Reflect.set(this, "b", "eval"); Object.defineProperty(this, "c", { value: "eval" }); } } const x = new X(); globalThis[x.a]("1");',
    `class BigCtor { constructor() { ${bigCtorBody} this.k = "eval"; } } const bc = new BigCtor(); globalThis[bc.k]("1");`,
    // extractLiteralNodeRec > MAX_FOLD_STRING_LEN & regexVals clone
    `const s = "${longLiteral}"; globalThis[s]("1");`,
    'const r1 = /x/g; const holder = { r: r1 }; const r2 = holder.r; globalThis["x".replace(r2, "eval")]("1");',
    // Reflect.apply / Function.prototype.call callback target binding
    'const invoker = (cb) => cb("eval"); Reflect.apply(invoker, null, [(k) => globalThis[k]("1")]);',
    'const invoker = (cb) => cb("eval"); Function.prototype.call(invoker, null, (k) => globalThis[k]("1"));',
    // Array overflow reverse / slice / push / pop / at(-1)
    `const arr = [${bigArrItems}]; arr.push("eval"); arr.reverse(); const s = arr.slice(0, 1)[0]; globalThis[s]("1");`,
    `const arr = [${bigArrItems}]; const last = arr.pop(); globalThis[last]("1");`,
    `const arr = [${bigArrItems}]; const tail = arr.at(-1); globalThis[tail]("1");`,
    // Generator yield inside nested call + Promise.withResolvers / allSettled / race / try
    'function* g2() { yield "ev" + "al"; } const it = g2(); for (const k of it) globalThis[k]("1");',
    'const p = Promise.try(() => "eval"); p.then((k) => globalThis[k]("1"));',
    'const { promise, resolve } = Promise.withResolvers(); resolve("eval"); promise.then((k) => globalThis[k]("1"));',
    'Promise.race([Promise.resolve("eval")]).then((k) => globalThis[k]("1"));',
    'Promise.allSettled([Promise.resolve("eval")]).then((r) => globalThis[r[0].value]("1"));',
  ];

  for (let i = 0; i < vectors.length; i += 1) {
    const ast = bundledAcorn.parse(vectors[i], {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected vector #${i} to be blocked: ${vectors[i].slice(0, 100)}`);
  }
});

test('renderer kernel capability-gate rejections, unavailable bridge fallbacks, listener lifecycle, and disposal cleanup', async () => {
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

  const createMinimalEnv = (bridgeOverrides = {}) => {
    const mockWin = {
      addEventListener() {},
      removeEventListener() {},
    };
    const mockDoc = {
      createElement: () => ({ setAttribute() {}, style: {}, appendChild() {}, remove() {} }),
      head: { appendChild() {} },
      body: { appendChild() {} },
      documentElement: { appendChild() {} },
      querySelectorAll: () => [],
    };
    const kernel = createRendererKernel(mockDoc, mockWin);
    const token = 'kernel-boundary-token-123456';
    const hostBridge = Object.freeze({
      docGenId: 1,
      setPortalClaim: () => Promise.resolve({ ok: true }),
      saveSettings: () => Promise.resolve({ ok: true }),
      reportError() {},
      ping: () => Promise.resolve({ ok: true }),
      ...bridgeOverrides,
    });
    assert.equal(kernel.boot({ docGenId: 1, hostToken: token, hostBridge }).ok, true);
    return { kernel, token };
  };

  // 1. Bridge missing optional config methods + non-object fallback + invalid listeners
  const { kernel: k1, token: t1 } = createMinimalEnv({
    readConfigScope: () => Promise.resolve(null),
    writeConfigScope: () => Promise.resolve(null),
    invokeConfigAction: () => Promise.resolve(null),
    listConfigBackups: () => Promise.resolve(null),
    restoreConfigBackup: () => Promise.resolve(null),
    secretsSet: () => Promise.resolve({ ok: true }),
    secretsDelete: () => Promise.resolve({ ok: true }),
    secretsList: () => Promise.resolve({ ok: true, keys: [] }),
    secretsHas: () => Promise.resolve({ ok: true, exists: false }),
  });
  const h1 = k1.createPluginHandle(
    {
      pluginId: 'demo.kernel.full',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasSettingsBridge: true,
      hasConfigBridge: true,
      configScopes: [
        { scopeId: 'cfg:ro', access: 'ro' },
        { scopeId: 'cfg:rw', access: 'rw' },
      ],
      hasSecrets: true,
      permissions: { secrets: { maxKeys: 4, maxBytes: 256, allowRead: false } },
      uiSlots: [],
    },
    t1,
    { status: 'ok', revision: 1, data: { v: 1 } }
  );

  // ConfigBridge validation & unavailable method & null-response fallbacks
  await assert.rejects(() => h1.configBridge.read(''), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => h1.configBridge.read('cfg:unknown'), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  assert.equal((await h1.configBridge.read('cfg:ro')).reason, 'ERR_CONFIG_READ_FAILED');

  await assert.rejects(() => h1.configBridge.write('', { a: 1 }), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => h1.configBridge.write('cfg:ro', { a: 1 }), /ERR_CONFIG_SCOPE_READ_ONLY/);
  await assert.rejects(() => h1.configBridge.write('cfg:rw', 123), /ERR_CONFIG_MUST_BE_OBJECT/);
  const cyclic = {};
  cyclic.self = cyclic;
  await assert.rejects(() => h1.configBridge.write('cfg:rw', cyclic), /ERR_CONFIG_INVALID_JSON/);
  await assert.rejects(() => h1.configBridge.write('cfg:rw', { a: 1 }, { expectedSha256: 99 }), /ERR_INVALID_EXPECTED_SHA256/);
  assert.equal((await h1.configBridge.write('cfg:rw', { a: 1 })).reason, 'ERR_CONFIG_WRITE_FAILED');

  await assert.rejects(() => h1.configBridge.refresh(''), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => h1.configBridge.refresh('cfg:ro'), /ERR_CONFIG_SCOPE_READ_ONLY/);
  await assert.rejects(() => h1.configBridge.refresh('cfg:rw'), /ERR_CONFIG_REFRESH_UNAVAILABLE/);

  await assert.rejects(() => h1.configBridge.invokeAction('', 'act'), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => h1.configBridge.invokeAction('cfg:rw', ''), /ERR_INVALID_CONFIG_ACTION_ID/);
  await assert.rejects(() => h1.configBridge.invokeAction('cfg:rw', 'act', [1]), /ERR_INVALID_CONFIG_ACTION_PAYLOAD/);
  await assert.rejects(() => h1.configBridge.invokeAction('cfg:rw', 'act', cyclic), /ERR_SETTINGS_INVALID_JSON|ERR_INVALID_CONFIG_ACTION_PAYLOAD/);
  assert.equal((await h1.configBridge.invokeAction('cfg:rw', 'act', { ok: true })).reason, 'ERR_CONFIG_ACTION_FAILED');

  await assert.rejects(() => h1.configBridge.listBackups('cfg:ro'), /ERR_CONFIG_SCOPE_READ_ONLY/);
  assert.equal((await h1.configBridge.listBackups('cfg:rw')).reason, 'ERR_CONFIG_BACKUP_LIST_FAILED');
  await assert.rejects(() => h1.configBridge.restoreBackup('cfg:rw', { expectedSha256: 42 }), /ERR_INVALID_EXPECTED_SHA256/);
  assert.equal((await h1.configBridge.restoreBackup('cfg:rw', { backupFileName: 'b1.bak' })).reason, 'ERR_CONFIG_BACKUP_RESTORE_FAILED');

  // Secrets & updates listener validation + throwing listener isolation + disposal cleanup
  assert.throws(() => h1.secrets.onDidChange('not-a-fn'), /ERR_INVALID_SECRETS_LISTENER/);
  const unsubSecret = h1.secrets.onDidChange(() => {
    throw new Error('secret listener boom');
  });
  await h1.secrets.set('tok', 'val');
  unsubSecret();

  assert.throws(() => h1.updates.onStatusChange(null), /ERR_INVALID_UPDATE_LISTENER/);
  let updateSeen = 0;
  const unsubUpd = h1.updates.onStatusChange(() => {
    updateSeen += 1;
  });
  const keepUpd = h1.updates.onStatusChange(() => {
    throw new Error('update listener boom');
  });
  k1.pushUpdateStatus({ host: { updateAvailable: true } }, t1);
  assert.equal(updateSeen, 1);
  unsubUpd();
  assert.equal(typeof keepUpd, 'function');

  // Host bridge dialog unavailable fallback
  assert.equal(h1.ui.openHostBridgeDialog().reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');
  assert.ok(k1.getErrors(t1).length >= 1);

  // SettingsBridge cyclic JSON rejection
  await assert.rejects(() => h1.settingsBridge.saveSettings(cyclic), /ERR_SETTINGS_INVALID_JSON/);

  // Disposal cleans up remaining update subscriptions
  k1.disposePlugin('demo.kernel.full', t1);

  // 2. Unavailable config bridge methods (invokeAction / listBackups / restoreBackup) + refresh null fallback
  const { kernel: k2, token: t2 } = createMinimalEnv({
    refreshConfigScope: () => Promise.resolve(null),
  });
  const h2 = k2.createPluginHandle(
    {
      pluginId: 'demo.kernel.nobridge',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasConfigBridge: true,
      configScopes: [{ scopeId: 'cfg:rw', access: 'rw' }],
      uiSlots: [],
    },
    t2,
    null
  );
  assert.equal((await h2.configBridge.refresh('cfg:rw')).reason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  await assert.rejects(() => h2.configBridge.invokeAction('cfg:rw', 'a'), /ERR_CONFIG_ACTION_UNAVAILABLE/);
  await assert.rejects(() => h2.configBridge.listBackups('cfg:rw'), /ERR_CONFIG_BACKUPS_UNAVAILABLE/);
  await assert.rejects(() => h2.configBridge.restoreBackup('cfg:rw'), /ERR_CONFIG_BACKUPS_UNAVAILABLE/);
  k2.disposePlugin('demo.kernel.nobridge', t2);
});

test('fs-lock-atomic contention, stale-rename race, owner-write rollback, and writeAtomicSync safety guards', () => {
  const {
    acquireExclusiveLockDetailed,
    releaseExclusiveLock,
    writeAtomicSync,
  } = require('../../src/adapters/fs-lock-atomic');
  const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lock-atomic-bounds-'));
  try {
    // Missing / unsafe lock paths
    assert.equal(acquireExclusiveLockDetailed('').code, LOCK_ERROR_CODES.PATH_MISSING);
    assert.equal(acquireExclusiveLockDetailed('\\\\evil-unc\\share\\a.lock').code, LOCK_ERROR_CODES.FS_ERROR);

    // Active lock contention -> LOCK_BUSY
    const busyLock = path.join(tmpDir, 'busy.lock');
    const first = acquireExclusiveLockDetailed(busyLock, 5000);
    assert.equal(first.ok, true);
    const second = acquireExclusiveLockDetailed(busyLock, 5000);
    assert.equal(second.ok, false);
    assert.equal(second.code, LOCK_ERROR_CODES.LOCK_BUSY);
    releaseExclusiveLock(busyLock, first.token);

    // Non-file sentinel directory -> SYMLINK_REJECTED
    const sentinelLock = path.join(tmpDir, 'sent.lock');
    fs.mkdirSync(`${sentinelLock}.target`, { recursive: true });
    const sentRes = acquireExclusiveLockDetailed(sentinelLock, 5000);
    assert.equal(sentRes.ok, false);
    assert.equal(sentRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    // Fresh legacy file lock -> LOCK_BUSY; hardlinked legacy file lock -> SYMLINK_REJECTED
    const legacyLock = path.join(tmpDir, 'legacy.lock');
    fs.writeFileSync(legacyLock, 'held', 'utf8');
    assert.equal(acquireExclusiveLockDetailed(legacyLock, 60000).code, LOCK_ERROR_CODES.LOCK_BUSY);
    const hardlinkOther = path.join(tmpDir, 'legacy-link.lock');
    fs.linkSync(legacyLock, hardlinkOther);
    assert.equal(acquireExclusiveLockDetailed(legacyLock, 60000).code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    // Stale directory lock reclaim failure when renameSync races -> LOCK_BUSY
    const staleLock = path.join(tmpDir, 'stale-race.lock');
    fs.mkdirSync(staleLock, { recursive: true });
    const oldTime = new Date(Date.now() - 120000);
    fs.utimesSync(staleLock, oldTime, oldTime);
    const origRename = fs.renameSync;
    try {
      fs.renameSync = () => {
        const e = new Error('RACE');
        e.code = 'ENOENT';
        throw e;
      };
      const raceRes = acquireExclusiveLockDetailed(staleLock, 2000);
      assert.equal(raceRes.ok, false);
      assert.equal(raceRes.code, LOCK_ERROR_CODES.LOCK_BUSY);
    } finally {
      fs.renameSync = origRename;
    }

    // owner.json write failure triggers rmdirSync rollback
    const rbLock = path.join(tmpDir, 'rollback.lock');
    const origWriteFileSync = fs.writeFileSync;
    try {
      fs.writeFileSync = (p, ...rest) => {
        if (String(p).endsWith('owner.json')) {
          const e = new Error('OWNER_WRITE_FAIL');
          e.code = 'EACCES';
          throw e;
        }
        return origWriteFileSync.call(fs, p, ...rest);
      };
      const rbRes = acquireExclusiveLockDetailed(rbLock, 5000);
      assert.equal(rbRes.ok, false);
      assert.equal(rbRes.code, LOCK_ERROR_CODES.FS_ERROR);
      assert.equal(fs.existsSync(rbLock), false);
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }

    // writeAtomicSync rejects unsafe path, non-file target (dir), and supports binary mode
    assert.throws(() => writeAtomicSync('', 'x'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);
    assert.throws(() => writeAtomicSync('\\\\unc\\share\\f.txt', 'x'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);
    const dirTarget = path.join(tmpDir, 'target-is-dir');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.throws(() => writeAtomicSync(dirTarget, 'x'), /ERR_ATOMIC_WRITE_SYMLINK_REJECTED/);
    const binTarget = path.join(tmpDir, 'ok.bin');
    writeAtomicSync(binTarget, Buffer.from([1, 2, 3, 4]), { isBinary: true });
    assert.deepEqual(fs.readFileSync(binTarget), Buffer.from([1, 2, 3, 4]));
  } finally {
    rmSafe(tmpDir);
  }
});

test('host-admin-service CLI metadata and contained plugin directory validation boundaries', async () => {
  const {
    createHostAdminService,
    readHostCliMetaFile,
  } = require('../../src/runtime/main/host-admin-service');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-cli-bounds-'));
  try {
    // Missing meta path & invalid JSON & missing CLI entry file
    assert.equal(readHostCliMetaFile('').exists, false);

    const badJsonMeta = path.join(tmpDir, 'bad-cli.json');
    fs.writeFileSync(badJsonMeta, '{bad', 'utf8');
    assert.equal(readHostCliMetaFile(badJsonMeta).ok, false);

    const missingEntryMeta = path.join(tmpDir, 'missing-entry-cli.json');
    fs.writeFileSync(
      missingEntryMeta,
      JSON.stringify({
        cliEntryPath: path.join(tmpDir, 'does-not-exist.js'),
        nodeExecPath: path.join(tmpDir, 'no-node.exe'),
        updatedAt: '2026-12-14T00:00:00Z',
      }),
      'utf8'
    );
    assert.equal(readHostCliMetaFile(missingEntryMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    // Valid CLI entry & valid nodeExecPath (both sync readHostCliMetaFile and async getHostAdminState)
    const fakeCli = path.join(tmpDir, 'addon-host.js');
    const fakeNode = path.join(tmpDir, 'node.bin');
    fs.writeFileSync(fakeCli, '// cli\n', 'utf8');
    fs.writeFileSync(fakeNode, 'bin', 'utf8');
    const validMeta = path.join(tmpDir, 'valid-cli.json');
    fs.writeFileSync(
      validMeta,
      JSON.stringify({ cliEntryPath: fakeCli, nodeExecPath: fakeNode, updatedAt: '2026-12-14T00:00:00Z' }),
      'utf8'
    );
    const syncMeta = readHostCliMetaFile(validMeta);
    assert.equal(syncMeta.ok, true);
    assert.equal(syncMeta.cliEntryPath, path.resolve(fakeCli));
    assert.equal(syncMeta.nodeExecPath, path.resolve(fakeNode));

    // Admin service plugin directory confinement + async CLI meta resolution via getState()
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    for (const metaPath of [badJsonMeta, missingEntryMeta, validMeta]) {
      const s = createHostAdminService({
        addonsDir,
        pluginsRootDir: pluginsDir,
        trustPolicyPath,
        hostCliMetaPath: metaPath,
        hostVersion: '5.0.1',
      });
      const st = await s.getStateAsync();
      assert.equal(st.ok, true);
    }
    const svc = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      trustPolicyPath,
      hostCliMetaPath: validMeta,
      hostVersion: '5.0.1',
    });
    assert.equal((await svc.approveAddonTrust('../escape')).ok, false);
    assert.equal((await svc.revokeAddonTrust('../escape')).ok, false);
    assert.equal((await svc.setRemoteAddonPreference('../escape', true)).ok, false);
    assert.equal((await svc.approveAddonTrust('missing.plugin')).ok, false);
    assert.equal((await svc.revokeAddonTrust('missing.plugin')).ok, true);
    assert.equal(svc.isPluginPendingTrustApproval('missing.plugin'), false);
  } finally {
    rmSafe(tmpDir);
  }
});

test('fs-safety system alias resolution, sync-fallback bounded read, atomic write symlink rejection, and exhausted rename retries', async () => {
  const {
    hasUnsafeAncestorDirectory,
    hasUnsafeAncestorDirectoryAsync,
    readFileBoundedNoFollowAsync,
    writeAtomicUtf8FileSafe,
    writeAtomicUtf8FileSafeAsync,
    renameWithTransientRetrySync,
    renameWithTransientRetryAsync,
  } = require('../../src/adapters/fs-safety');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-safety-bounds-'));
  try {
    // 1. Mocked lstat/readlink for allowed /private system alias vs disallowed target vs readlink error
    const makeAliasFs = (readlinkImpl) => ({
      lstatSync(p) {
        if (p === '/tmp' || p === path.resolve('/tmp')) {
          return { isSymbolicLink: () => true, isDirectory: () => false };
        }
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync: readlinkImpl,
      promises: {
        async lstat(p) {
          if (p === '/tmp' || p === path.resolve('/tmp')) {
            return { isSymbolicLink: () => true, isDirectory: () => false };
          }
          return { isSymbolicLink: () => false, isDirectory: () => true };
        },
        async readlink(p) {
          return readlinkImpl(p);
        },
      },
    });
    const probePath = path.resolve('/tmp', 'sub', 'file.json');
    const evilAliasFs = makeAliasFs(() => '/var/evil');
    assert.equal(hasUnsafeAncestorDirectory(probePath, { fsImpl: evilAliasFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(probePath, { fsImpl: evilAliasFs }), true);
    const errAliasFs = makeAliasFs(() => {
      throw new Error('READLINK_FAIL');
    });
    assert.equal(hasUnsafeAncestorDirectory(probePath, { fsImpl: errAliasFs }), true);
    assert.equal(await hasUnsafeAncestorDirectoryAsync(probePath, { fsImpl: errAliasFs }), true);

    // 2. readFileBoundedNoFollowAsync falls back to sync implementation when fsImpl has no promises
    const sampleFile = path.join(tmpDir, 'sample.txt');
    fs.writeFileSync(sampleFile, 'hello-fallback', 'utf8');
    const noOpenFs = { ...fs, promises: null };
    const fbRes = await readFileBoundedNoFollowAsync(sampleFile, { maxBytes: 1024, fsImpl: noOpenFs, encoding: 'utf8' });
    assert.equal(fbRes.ok, true);
    assert.equal(fbRes.text, 'hello-fallback');

    // 3. writeAtomicUtf8FileSafe & Async reject symlink/non-regular targets (directory)
    const dirTarget = path.join(tmpDir, 'dir-target');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.equal(writeAtomicUtf8FileSafe(dirTarget, 'x').ok, false);
    assert.equal((await writeAtomicUtf8FileSafeAsync(dirTarget, 'x')).ok, false);

    // 4. renameWithTransientRetrySync & Async rethrow last error after retries exhaust
    const failRenameFs = {
      renameSync() {
        const e = new Error('LOCKED');
        e.code = 'EBUSY';
        throw e;
      },
      promises: {
        async rename() {
          const e = new Error('LOCKED_ASYNC');
          e.code = 'EPERM';
          throw e;
        },
      },
    };
    assert.throws(
      () => renameWithTransientRetrySync(sampleFile, path.join(tmpDir, 'dst.txt'), { maxAttempts: 2, fsImpl: failRenameFs }),
      /LOCKED/
    );
    await assert.rejects(
      () =>
        renameWithTransientRetryAsync(sampleFile, path.join(tmpDir, 'dst2.txt'), {
          maxAttempts: 2,
          delayMs: 1,
          fsImpl: failRenameFs,
        }),
      /LOCKED_ASYNC/
    );
  } finally {
    rmSafe(tmpDir);
  }
});

test('config-bridge unsafe/stat/symlink/reserved/realpath/lock-busy and bridge action/backup error diagnostics', async () => {
  const {
    readFileScopeSnapshot,
    writeFileScopeSnapshot,
    writeFileScopeSnapshotAsync,
    createConfigBridge,
  } = require('../../src/runtime/main/config-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-bridge-bounds-'));
  try {
    const scopeFile = path.join(tmpDir, 'cfg.json');
    fs.writeFileSync(scopeFile, '{"a":1}\n', 'utf8');
    const { normalizePathKey } = require('../../src/runtime/main/settings-bridge');
    const reservedSet = new Set([normalizePathKey(scopeFile)]);

    // Unsafe path, stat failure, symlink target, reserved path, realpath failure, realpath escape
    assert.equal(readFileScopeSnapshot('s1', { path: '\\\\unc\\share\\a.json' }, 4096).reason, 'ERR_CONFIG_UNSAFE_PATH');

    const statFailFs = {
      ...fs,
      lstatSync(p) {
        if (path.resolve(p) === path.resolve(scopeFile)) {
          const e = new Error('EACCES_STAT');
          e.code = 'EACCES';
          throw e;
        }
        return fs.lstatSync(p);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { fsImpl: statFailFs }).reason, 'ERR_CONFIG_STAT_FAILED');

    const symFileFs = {
      ...fs,
      lstatSync(p, opts) {
        if (path.resolve(p) === path.resolve(scopeFile)) {
          return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 10n, nlink: 1n };
        }
        return fs.lstatSync(p, opts);
      },
    };
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { fsImpl: symFileFs }).reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    assert.equal(readFileScopeSnapshot('s1', { path: scopeFile }, 4096, { reservedKeys: reservedSet }).reason, 'ERR_CONFIG_RESERVED_PATH');

    const rpFailFs = {
      ...fs,
      realpathSync(p) {
        if (path.resolve(p) === path.resolve(scopeFile)) throw new Error('RP_FAIL');
        return fs.realpathSync(p);
      },
    };
    assert.equal(
      readFileScopeSnapshot('s1', { path: scopeFile, rootDir: tmpDir }, 4096, { fsImpl: rpFailFs }).reason,
      'ERR_CONFIG_REALPATH_FAILED'
    );

    const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-outside-'));
    try {
      const rpEscapeFs = {
        ...fs,
        realpathSync(p) {
          if (path.resolve(p) === path.resolve(scopeFile)) return path.join(outsideDir, 'escaped.json');
          return fs.realpathSync(p);
        },
      };
      assert.equal(
        readFileScopeSnapshot('s1', { path: scopeFile, rootDir: tmpDir }, 4096, { fsImpl: rpEscapeFs }).reason,
        'ERR_CONFIG_REALPATH_ESCAPE'
      );
    } finally {
      rmSafe(outsideDir);
    }

    // writeFileScopeSnapshotAsync reserved path + sync lock busy
    const resWrite = await writeFileScopeSnapshotAsync('s1', { path: scopeFile }, 4096, '{"a":2}', {}, { reservedKeys: reservedSet });
    assert.equal(resWrite.ok, false);
    assert.equal(resWrite.reason, 'ERR_CONFIG_RESERVED_PATH');

    const busyLockPath = path.join(tmpDir, `.${path.basename(scopeFile)}.addon-host.lock`);
    fs.writeFileSync(busyLockPath, 'other-holder', 'utf8');
    const busyRes = writeFileScopeSnapshot('s1', { path: scopeFile }, 4096, '{"a":2}');
    assert.equal(busyRes.ok, false);
    assert.equal(busyRes.reason, 'ERR_CONFIG_LOCK_BUSY');
    fs.unlinkSync(busyLockPath);

    // createConfigBridge: plugin-files displayPath, invokeAction failure & throw, listBackups errors
    const pluginFilesRoot = path.join(tmpDir, 'pfiles');
    fs.mkdirSync(pluginFilesRoot, { recursive: true });
    const diags = [];
    const bridge = createConfigBridge({
      configScopes: {
        'cfg:ro': { kind: 'file', access: 'ro', path: scopeFile, backupDir: path.join(tmpDir, 'baks') },
        'cfg:rw': {
          kind: 'file',
          access: 'rw',
          path: scopeFile,
          backupDir: path.join(tmpDir, 'baks'),
          scopeActions: {
            failAct: { kind: 'server-refresh', access: 'rw' },
            throwAct: { kind: 'state-map', access: 'rw', method: 'throwMethod' },
          },
          postWriteRpc: { service: 'test-svc', method: 'refresh' },
        },
        'cfg:pf': { kind: 'plugin-files', access: 'ro', rootDir: pluginFilesRoot, fileName: 'settings.json' },
      },
      postWriteRpcRunner: async () => ({ ok: false, reason: 'ERR_ACTION_REJECTED' }),
      rpcJsonRunner: async () => {
        throw new Error('RPC_BOOM');
      },
      recordDiag(level, code, msg) {
        diags.push({ level, code, msg });
      },
    });
    const binding = {
      pluginId: 'demo.cfg',
      trustLevel: 'trusted',
      scopes: [
        { scopeId: 'cfg:ro', access: 'ro' },
        { scopeId: 'cfg:rw', access: 'rw' },
        { scopeId: 'cfg:pf', access: 'ro' },
      ],
    };
    assert.equal((await bridge.invokeActionForPlugin('demo.cfg', binding, 'cfg:rw', 'failAct', {})).ok, false);
    assert.equal((await bridge.invokeActionForPlugin('demo.cfg', binding, 'cfg:rw', 'throwAct', {})).ok, false);
    assert.equal((await bridge.listBackupsForPlugin('demo.cfg', binding, 'cfg:unknown')).ok, false);
    assert.equal((await bridge.listBackupsForPlugin('demo.cfg', binding, 'cfg:ro')).ok, false);
    assert.ok(diags.some((d) => d.code === 'CONFIG_BRIDGE_ACTION_FAILED'));
  } finally {
    rmSafe(tmpDir);
  }
});

test('settings-bridge async escape/symlink/reserved/stat/write failures and unsafe watcher dataDir guard', async () => {
  const {
    readSettingsFileSnapshotAsync,
    writeSettingsFileSnapshotAsync,
    createSettingsBridge,
  } = require('../../src/runtime/main/settings-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-bridge-bounds-'));
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-bridge-out-'));
  try {
    const fileName = 'demo.json';
    const spec = { fileName, maxBytes: 4096 };
    const filePath = path.join(tmpDir, fileName);
    fs.writeFileSync(filePath, '{"k":1}\n', 'utf8');

    // Realpath escape outside settingsDataDir
    const escapeFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async realpath(p) {
          if (path.resolve(p) === path.resolve(filePath)) return path.join(outsideDir, 'escaped.json');
          return fs.promises.realpath(p);
        },
      },
    };
    assert.equal((await readSettingsFileSnapshotAsync(tmpDir, spec, { fsImpl: escapeFs })).reason, 'ERR_SETTINGS_REALPATH_ESCAPE');
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: escapeFs })).reason, 'ERR_SETTINGS_REALPATH_ESCAPE');

    // Reserved path
    assert.equal(
      (await readSettingsFileSnapshotAsync(tmpDir, spec, { reservedFilePaths: [filePath] })).reason,
      'ERR_SETTINGS_RESERVED_PATH'
    );

    // Symlink target on read & write
    const symFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (path.resolve(p) === path.resolve(filePath)) {
            return { isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false, size: 10n, nlink: 1n };
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal((await readSettingsFileSnapshotAsync(tmpDir, spec, { fsImpl: symFs })).reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: symFs })).reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');

    // lstat EACCES on write + writeFile failure
    let statTargetCalls = 0;
    const statErrFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async lstat(p, opts) {
          if (opts && opts.bigint && path.resolve(p) === path.resolve(filePath)) {
            statTargetCalls += 1;
            if (statTargetCalls >= 2) {
              const e = new Error('STAT_DENIED');
              e.code = 'EACCES';
              throw e;
            }
          }
          return fs.promises.lstat(p, opts);
        },
      },
    };
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: statErrFs })).reason, 'ERR_SETTINGS_STAT_FAILED');

    const writeErrFs = {
      ...fs,
      promises: {
        ...fs.promises,
        async writeFile() {
          const e = new Error('DISK_FULL');
          e.code = 'ENOSPC';
          throw e;
        },
      },
    };
    assert.equal((await writeSettingsFileSnapshotAsync(tmpDir, spec, '{"k":2}', { fsImpl: writeErrFs })).reason, 'ERR_SETTINGS_WRITE_FAILED');

    // createSettingsBridge rejects unsafe settingsDataDir when starting watcher
    const watchDiags = [];
    const sb = createSettingsBridge({
      settingsDataDir: '\\\\unc-host\\share\\settings',
      recordDiag(level, code, msg) {
        watchDiags.push({ level, code, msg });
      },
    });
    sb.syncPlugins([{ pluginId: 'demo.sb', fileName }]);
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(watchDiags.some((d) => d.code === 'SETTINGS_BRIDGE_WATCH_UNSAFE_PATH'));
    sb.dispose();
  } finally {
    rmSafe(tmpDir);
    rmSafe(outsideDir);
  }
});

test('host-self-updater sync tree verification and remote-host-transport depth/unavailable/abort/status guards', async () => {
  const {
    verifyDistRuntimeTreeIntegrity,
    REQUIRED_RUNTIME_FILES,
  } = require('../../src/runtime/main/host-self-updater');
  const {
    toNullProtoJsonSafe,
    createRemoteHostTransport,
  } = require('../../src/adapters/remote-web/remote-host-transport');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'updater-transport-bounds-'));
  try {
    // 1. verifyDistRuntimeTreeIntegrity sync failure branches
    assert.equal(verifyDistRuntimeTreeIntegrity(path.join(tmpDir, 'nope')).reason, 'ERR_RUNTIME_DIR_MISSING');
    const notDir = path.join(tmpDir, 'file-not-dir');
    fs.writeFileSync(notDir, 'x', 'utf8');
    assert.equal(verifyDistRuntimeTreeIntegrity(notDir).reason, 'ERR_RUNTIME_DIR_MISSING');

    const rtDir = path.join(tmpDir, 'rt');
    fs.mkdirSync(rtDir, { recursive: true });
    for (const rel of REQUIRED_RUNTIME_FILES) {
      if (rel === 'build-manifest.json') continue;
      const full = path.join(rtDir, ...rel.split('/'));
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, `// ${rel}\n`, 'utf8');
    }
    fs.writeFileSync(
      path.join(rtDir, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '12345678', buildSha256: '0'.repeat(64), files: {} }),
      'utf8'
    );
    assert.ok(verifyDistRuntimeTreeIntegrity(rtDir).reason.startsWith('ERR_RUNTIME_FILE_UNLISTED:'));

    const filesMap = {};
    for (const rel of REQUIRED_RUNTIME_FILES) {
      if (rel === 'build-manifest.json') continue;
      filesMap[rel] = '0'.repeat(64);
    }
    fs.writeFileSync(
      path.join(rtDir, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '12345678', buildSha256: '0'.repeat(64), files: filesMap }),
      'utf8'
    );
    assert.equal(verifyDistRuntimeTreeIntegrity(rtDir).reason, 'ERR_RUNTIME_INTEGRITY_MISMATCH');

    // 2. toNullProtoJsonSafe rejects depth > 64
    let deep = { leaf: 1 };
    for (let i = 0; i < 70; i += 1) deep = { nested: deep };
    assert.throws(() => toNullProtoJsonSafe(deep), /ERR_JSON_MAX_DEPTH_EXCEEDED/);

    // 3. createRemoteHostTransport: unavailable transport, pre-aborted signal, numeric-status fetch response, listNetPorts error
    const validToken = 'a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4';
    const origGlobalFetch = globalThis.fetch;
    try {
      globalThis.fetch = undefined;
      const noNetTransport = createRemoteHostTransport({
        fetchFn: null,
        gmXmlHttpRequestFn: null,
      });
      const unavailRes = await noNetTransport.connect({ baseUrl: 'http://127.0.0.1:43123', token: validToken });
      assert.equal(unavailRes.ok, false);
      assert.equal(unavailRes.reason, 'ERR_REMOTE_TRANSPORT_UNAVAILABLE');
    } finally {
      globalThis.fetch = origGlobalFetch;
    }

    let fetchCallCount = 0;
    const statusOnlyTransport = createRemoteHostTransport({
      fetchFn: async () => {
        fetchCallCount += 1;
        return {
          status: 200,
          async text() {
            return JSON.stringify(
              fetchCallCount === 1
                ? { ok: true, bridge: { hostVersion: '5.0.1', protocolVersion: 1 }, hostVersion: '5.0.1' }
                : { ok: false, reason: 'ERR_PORT_LIST_DENIED' }
            );
          },
        };
      },
    });
    const connRes = await statusOnlyTransport.connect({ baseUrl: 'http://127.0.0.1:43123', token: validToken });
    assert.equal(connRes.ok, true);
    const ac = new AbortController();
    ac.abort();
    const abortedRes = await statusOnlyTransport.netFetch('demo.p', { url: 'https://example.com' }, { signal: ac.signal });
    assert.equal(abortedRes.aborted, true);
    const listPortErr = await statusOnlyTransport.listNetPorts('demo.p');
    assert.equal(listPortErr.ok, false);
  } finally {
    rmSafe(tmpDir);
  }
});

test('github-addon-installer sync lock contention, hardlink/symlink guards, and installAddonFromGitHub rejection boundaries', async () => {
  const {
    assertPathTreeNoSymlink,
    acquirePluginSyncLock,
    releasePluginSyncLock,
    syncInPlacePreservingData,
    syncPluginDirectoryPreservingData,
    installAddonFromGitHub,
  } = require('../../src/runtime/main/github-addon-installer');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gh-installer-bounds-'));
  try {
    // 1. assertPathTreeNoSymlink rejects escaping path
    const subA = path.join(tmpDir, 'a');
    const subB = path.join(tmpDir, 'b');
    fs.mkdirSync(subA, { recursive: true });
    fs.mkdirSync(subB, { recursive: true });
    assert.throws(() => assertPathTreeNoSymlink(subB, subA), /ERR_PATH_ESCAPES_BASE_DIR/);

    // 2. acquirePluginSyncLock active lock contention -> ERR_PLUGIN_SYNC_LOCK_BUSY
    const lockDir = path.join(tmpDir, 'lock-target');
    fs.mkdirSync(lockDir, { recursive: true });
    const h = acquirePluginSyncLock(lockDir, 60000);
    try {
      assert.throws(() => acquirePluginSyncLock(lockDir, 60000), /ERR_PLUGIN_SYNC_LOCK_BUSY/);
    } finally {
      releasePluginSyncLock(h);
    }

    // 3. syncInPlacePreservingData rejects hardlinked source file and non-dir target
    const srcDir = path.join(tmpDir, 'src-hl');
    const dstDir = path.join(tmpDir, 'dst-hl');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(dstDir, { recursive: true });
    const origSrc = path.join(srcDir, 'index.js');
    fs.writeFileSync(origSrc, 'module.exports = {};\n', 'utf8');
    fs.linkSync(origSrc, path.join(tmpDir, 'hardlink-peer.js'));
    await assert.rejects(() => syncInPlacePreservingData(srcDir, dstDir), /ERR_HARDLINK_NOT_ALLOWED/);

    const fileAsDst = path.join(tmpDir, 'not-a-dir');
    fs.writeFileSync(fileAsDst, 'x', 'utf8');
    const cleanSrc = path.join(tmpDir, 'clean-src');
    fs.mkdirSync(cleanSrc, { recursive: true });
    fs.writeFileSync(path.join(cleanSrc, 'index.js'), 'module.exports = {};\n', 'utf8');
    await assert.rejects(() => syncPluginDirectoryPreservingData(cleanSrc, fileAsDst), /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/);

    // 4. installAddonFromGitHub fails closed on invalid pluginId, non-dir pluginsRootDir, unreadable trustedSourcesPath, failed download
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    const badPolicyDir = path.join(tmpDir, 'policy-dir');
    fs.mkdirSync(badPolicyDir, { recursive: true });
    const policyFailRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/octocat/demo-addon',
      addonsDir,
      pluginsRootDir: pluginsDir,
      trustedSourcesPath: badPolicyDir,
    });
    assert.equal(policyFailRes.ok, false);

    const downloadFailRes = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/extenra',
      addonsDir,
      pluginsRootDir: pluginsDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'demo-addon.tar.gz', browser_download_url: 'https://github.com/jaeseongs95/extenra/releases/download/v1.0.0/demo-addon.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://github.com/jaeseongs95/extenra/releases/download/v1.0.0/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: false, status: 502, reason: 'ERR_GITHUB_DOWNLOAD_FAILED' }),
    });
    assert.equal(downloadFailRes.ok, false);
    assert.equal(downloadFailRes.reason, 'ERR_GITHUB_DOWNLOAD_FAILED');
  } finally {
    rmSafe(tmpDir);
  }
});

test('js-sink-analyzer composedPath/JSON/Set/Map prototype-call vectors, remote-bridge bundle dir guards, and net-fetch-broker error boundaries', async () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

  // 1. Additional js-sink-analyzer vectors for composedPath, string-producing timer calls, Map/Set prototype mutations, class cloning
  const extraVectors = [
    'document.addEventListener("click", (ev) => { const list = ev.composedPath(); list[0].innerHTML = "<b>1</b>"; });',
    'setTimeout(JSON.stringify("alert(1)"), 0);',
    'setTimeout(String.fromCodePoint(97), 0);',
    'setTimeout(window.atob("YWxlcnQoMSk="), 0);',
    'const s = JSON.stringify.bind(null); setTimeout(s("a"), 0);',
    'const f = Reflect.apply(Function.prototype.bind, JSON.stringify, [null]); setTimeout(f("a"), 0);',
    'const mc = Function.prototype.apply; setTimeout(mc.call(String.fromCharCode, null, [97]), 0);',
    'const m = new Map(); Map.prototype.set.call(m, "k", "eval"); globalThis[m.get("k")]("1");',
    'const s = new Set(); Set.prototype.add.call(s, "eval"); for (const k of s) globalThis[k]("1");',
    'class Holder { static fn = "eval"; } const box = { H: Holder }; globalThis[box.H.fn]("1");',
    'const fn = String.prototype.trim.bind(" eval "); globalThis[fn()]("1");',
    'const c = [1, 2, 3].map(() => "eval"); globalThis[c[0]]("1");',
  ];
  for (let i = 0; i < extraVectors.length; i += 1) {
    const ast = bundledAcorn.parse(extraVectors[i], {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected extraVector #${i} blocked: ${extraVectors[i]}`);
  }

  // 2. remote-bridge-server bundle directory & manifest fail-closed HTTP routes
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rb-bundle-bounds-'));
  const servers = [];
  try {
    let srvIdx = 0;
    const startAndFetchBundle = async (remoteDistDir, reqPathSuffix = 'extenra-remote.user.js') => {
      srvIdx += 1;
      const srv = createRemoteBridgeServer({
        configPath: path.join(tmpDir, `rb-cfg-${srvIdx}.json`),
        remoteDistDir,
        hostVersion: '5.0.1',
        getActivePlugins: () => [],
      });
      servers.push(srv);
      const cfg = await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
      assert.equal(cfg.ok, true);
      const st = cfg.status;
      const resp = await fetch(`http://127.0.0.1:${st.listeningPort}/bundle/${st.bundleToken}/${reqPathSuffix}`);
      return { status: resp.status, text: await resp.text() };
    };

    // Unconfigured / unsafe remoteDistDir -> 404/400 fail-closed
    const rUnconf = await startAndFetchBundle('');
    assert.ok(rUnconf.status >= 400);
    const notDir = path.join(tmpDir, 'file-not-dir');
    fs.writeFileSync(notDir, 'x', 'utf8');
    const rNotDir = await startAndFetchBundle(notDir);
    assert.ok(rNotDir.status >= 400);

    // Valid dir with corrupt build-manifest.json
    const badManDir = path.join(tmpDir, 'bad-manifest');
    fs.mkdirSync(badManDir, { recursive: true });
    fs.writeFileSync(path.join(badManDir, 'build-manifest.json'), '{corrupt', 'utf8');
    const rBadMan = await startAndFetchBundle(badManDir);
    assert.ok(rBadMan.status >= 400);

    // Valid dir with valid manifest but missing userscript file
    const missingScriptDir = path.join(tmpDir, 'missing-script');
    fs.mkdirSync(missingScriptDir, { recursive: true });
    fs.writeFileSync(
      path.join(missingScriptDir, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '12345678', userscript: 'extenra-remote.user.js', files: {} }),
      'utf8'
    );
    const rMissing = await startAndFetchBundle(missingScriptDir);
    assert.ok(rMissing.status >= 400);

    // 3. net-fetch-broker: no abort signal, null response headers, dynamic loopback resolver error, DNS abort
    const brokerDiags = [];
    const broker = createNetFetchBroker({
      resolveNamedLoopbackTargets: () => {
        throw new Error('PORT_MAP_BOOM');
      },
      resolveDynamicLoopbackPorts: () => {
        throw new Error('PORT_LIST_BOOM');
      },
      recordDiag(level, code, msg) {
        brokerDiags.push({ level, code, msg });
      },
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: {
        request(_opts, onRes) {
          const { EventEmitter } = require('events');
          const req = new EventEmitter();
          req.setTimeout = () => {};
          req.destroy = () => {};
          req.write = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.headers = null;
            onRes(res);
            process.nextTick(() => {
              res.emit('data', Buffer.from('ok'));
              res.emit('end');
            });
          };
          return req;
        },
      },
    });
    const binding = {
      pluginId: 'demo.net.extra',
      httpsHosts: ['example.com'],
      localLoopback: ['api'],
      allowLoopback: true,
      maxResponseBytes: 4096,
      maxRequestBytes: 4096,
      timeoutMs: 2000,
    };
    const okNoSig = await broker.fetchForPlugin(binding, 'https://example.com/ok', { method: 'GET' });
    assert.equal(okNoSig.ok, true);
    assert.equal(okNoSig.bodyText, 'ok');

    // Dynamic loopback port lookup error is caught and logged
    const dynErrRes = await broker.fetchForPlugin(binding, 'http://127.0.0.1:49152/ping', { method: 'GET' });
    assert.equal(dynErrRes.ok, false);
    assert.ok(brokerDiags.length >= 1);

    // Abort mid-DNS lookup
    const acDns = new AbortController();
    const slowDnsBroker = createNetFetchBroker({
      lookupFn: () =>
        new Promise((resolve) => {
          setTimeout(() => resolve([{ address: '93.184.216.34', family: 4 }]), 200);
        }),
    });
    setTimeout(() => acDns.abort(), 15);
    const dnsAbortRes = await slowDnsBroker.fetchForPlugin(
      binding,
      'https://example.com/slow',
      { method: 'GET', signal: acDns.signal }
    );
    assert.equal(dnsAbortRes.ok, false);
    assert.equal(dnsAbortRes.reason, 'ERR_NET_ABORTED');
  } finally {
    for (const s of servers) {
      try {
        await s.stop();
      } catch (stopErr) { if (stopErr && stopErr.code !== 'ERR_SERVER_NOT_RUNNING') throw stopErr; }
    }
    rmSafe(tmpDir);
  }
});

test('ag-addon CLI hardlink/non-regular refusal, asar-patcher backup/header guards, and remote-host-bridge cache/refresh error isolation', async () => {
  const {
    resolveContainedRelativePath,
    cmdBuildOrPack,
  } = require('../../packages/sdk/bin/ag-addon');
  const {
    writeBackupIndex,
    pruneBackups,
    readAsarArchive,
    verifyOrigBackupStrict,
  } = require('../../src/adapters/electron/asar-patcher');
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-asar-rhb-bounds-'));
  try {
    // 1. ag-addon: resolveContainedRelativePath & cmdBuildOrPack hardlink / non-regular output guards
    const sdkRoot = path.join(tmpDir, 'sdk-addon');
    fs.mkdirSync(path.join(sdkRoot, 'src'), { recursive: true });
    const entrySrc = path.join(sdkRoot, 'src', 'index.js');
    fs.writeFileSync(entrySrc, 'module.exports = { mount() {} };\n', 'utf8');
    fs.writeFileSync(
      path.join(sdkRoot, 'addon.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo.sdk.hl',
        displayName: 'SDK HL',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'src/index.js' },
      }),
      'utf8'
    );
    // Hardlinked input file rejected by resolveContainedRelativePath
    const hlInput = path.join(sdkRoot, 'src', 'linked.js');
    fs.writeFileSync(hlInput, '// linked\n', 'utf8');
    fs.linkSync(hlInput, path.join(tmpDir, 'peer-linked.js'));
    assert.equal(resolveContainedRelativePath(sdkRoot, 'src/linked.js', 'entry').ok, false);
    assert.equal(resolveContainedRelativePath(sdkRoot, 'src', 'entry').ok, false);

    // Output manifest is a directory -> cmdBuildOrPack refuses non-regular overwrite
    const outDirNonReg = path.join(tmpDir, 'out-nonreg');
    fs.mkdirSync(path.join(outDirNonReg, 'addon.json'), { recursive: true });
    assert.equal(cmdBuildOrPack({ dir: sdkRoot, out: outDirNonReg, pack: false }).ok, false);

    // Output manifest is hardlinked -> cmdBuildOrPack refuses hardlinked overwrite
    const outDirHl = path.join(tmpDir, 'out-hl');
    fs.mkdirSync(outDirHl, { recursive: true });
    const outManifestHl = path.join(outDirHl, 'addon.json');
    fs.writeFileSync(outManifestHl, '{}', 'utf8');
    fs.linkSync(outManifestHl, path.join(tmpDir, 'out-manifest-peer.json'));
    assert.equal(cmdBuildOrPack({ dir: sdkRoot, out: outDirHl, pack: false }).ok, false);

    // 2. asar-patcher: writeBackupIndex unsafe dir, readAsarArchive invalid header & bounds, pruneBackups unreadable meta, verifyOrigBackupStrict unreadable meta
    const fileAsDir = path.join(tmpDir, 'backup-not-dir');
    fs.writeFileSync(fileAsDir, 'x', 'utf8');
    assert.throws(() => writeBackupIndex(fileAsDir, { entries: [] }), /ERR_ASAR_UNSAFE_BACKUP_DIR/);
    assert.throws(() => writeBackupIndex('\\\\unc\\share\\bak', { entries: [] }), /ERR_ASAR_UNSAFE_BACKUP_DIR/);

    const badAsar = path.join(tmpDir, 'bad.asar');
    fs.writeFileSync(badAsar, Buffer.from([1, 2, 3, 4]));
    assert.throws(() => readAsarArchive(badAsar), /ERR_ASAR_INVALID_HEADER/);

    // Valid header envelope pointing out-of-bounds entry offset/size -> ERR_ASAR_INVALID_ENTRY_BOUNDS
    const hdrStr = JSON.stringify({
      files: {
        'package.json': { size: 99999, offset: '0' },
      },
    });
    const hdrBuf = Buffer.from(hdrStr, 'utf8');
    const alignedLen = Math.ceil(hdrBuf.length / 4) * 4;
    const paddedHdr = Buffer.concat([hdrBuf, Buffer.alloc(alignedLen - hdrBuf.length, 0)]);
    const pickleSize = 4 + paddedHdr.length;
    const outer = Buffer.alloc(16 + paddedHdr.length);
    outer.writeUInt32LE(4, 0);
    outer.writeUInt32LE(pickleSize + 4, 4);
    outer.writeUInt32LE(pickleSize, 8);
    outer.writeUInt32LE(hdrBuf.length, 12);
    paddedHdr.copy(outer, 16);
    const oobAsar = path.join(tmpDir, 'oob.asar');
    fs.writeFileSync(oobAsar, outer);
    assert.throws(() => readAsarArchive(oobAsar), /ERR_ASAR_INVALID_ENTRY_BOUNDS/);

    // pruneBackups protects backup whose metadata file is hardlinked (unreadable via bounded no-follow)
    const bakDir = path.join(tmpDir, 'prune-baks');
    fs.mkdirSync(bakDir, { recursive: true });
    for (let i = 0; i < 3; i += 1) {
      const bFile = path.join(bakDir, `app.asar.v1.0.${i}.1234567${i}.orig`);
      fs.writeFileSync(bFile, `orig-${i}`, 'utf8');
      const mFile = `${bFile}.json`;
      fs.writeFileSync(mFile, JSON.stringify({ sha256: String(i).repeat(64) }), 'utf8');
      if (i === 0) {
        fs.linkSync(mFile, path.join(tmpDir, 'meta-hl-peer.json'));
      }
    }
    pruneBackups(bakDir, { keepCount: 1 });
    assert.equal(fs.existsSync(path.join(bakDir, 'app.asar.v1.0.0.12345670.orig')), true);

    // verifyOrigBackupStrict fails cleanly on missing/corrupt backup
    const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
    const strictRes = verifyOrigBackupStrict(badAsar, `${badAsar}.json`, null, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(strictRes.ok, false);

    // 3. remote-host-bridge: throwing storage getItem/setItem & rejecting refreshConfigScope error isolation
    const rhbErrors = [];
    const flakyStorage = {
      getItem() {
        throw new Error('STORAGE_GET_FAIL');
      },
      setItem() {
        throw new Error('STORAGE_SET_FAIL');
      },
      removeItem() {},
    };
    const rhb = createRemoteHostBridge({
      storage: flakyStorage,
      remoteTransport: {
        isConnected: () => true,
        readSettings: async () => ({
          ok: true,
          snapshot: { status: 'ok', revision: 1, data: { a: 1 }, sha256: 'a'.repeat(64) },
        }),
        saveSettings: async () => ({
          ok: true,
          snapshot: { status: 'ok', revision: 2, data: { a: 2 }, sha256: 'b'.repeat(64) },
        }),
        refreshConfigScope: async () => {
          throw new Error('REFRESH_NET_BOOM');
        },
        readConfigScope: async () => null,
      },
      onError(ev) {
        rhbErrors.push(ev);
      },
    });
    rhb.bindSettingsPlugin('demo.rhb', { maxBytes: 4096 });
    const hydRes = await rhb.hydrateSettings('demo.rhb');
    assert.ok(hydRes && hydRes.status === 'ok');
    const saveRes = await rhb.port.saveSettings('demo.rhb', JSON.stringify({ a: 2 }));
    assert.equal(saveRes.ok, true);
    const refRes = await rhb.port.refreshConfigScope('demo.rhb', 'cfg:rw');
    assert.equal(refRes.ok, false);
    const readNullRes = await rhb.port.readConfigScope('demo.rhb', 'cfg:ro');
    assert.equal(readNullRes, null);
    assert.ok(rhb.getErrors().length >= 2);
  } finally {
    rmSafe(tmpDir);
  }
});

test('browser-io export/import/openExternal guards, preload-registrar lifecycle boundaries, and manifest-loader hardlink/parse contracts', async () => {
  const { createBrowserIo } = require('../../src/runtime/renderer/browser-io');
  const { createPreloadRegistrar } = require('../../src/runtime/main/preload-registrar');
  const { loadRawManifestsFromDir } = require('../../src/adapters/manifest-loader');

  // 1. browser-io: openExternal, exportText, importText (FileReader, cancel, oversize, unavailable, throwing click/setup)
  const ioNoWin = createBrowserIo(null, {}, { assertActive: () => {} });
  assert.equal((await ioNoWin.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
  assert.equal((await ioNoWin.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  const ioThrowOpen = createBrowserIo(
    { createElement() { throw new Error('DOM_SETUP_BOOM'); } },
    {
      open() { throw new Error('OPEN_BOOM'); },
      navigator: { userActivation: { isActive: true } },
    },
    { assertActive: () => {} }
  );
  assert.equal((await ioThrowOpen.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');
  assert.equal((await ioThrowOpen.importText()).reason, 'ERR_FILE_IMPORT_FAILED');

  let exportRevoked = null;
  let lastCreatedInput = null;
  const makeMockDoc = (clickMode = 'ok') => ({
    body: { appendChild() {}, removeChild() {} },
    createElement(tag) {
      const listeners = new Map();
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        files: [],
        parentNode: null,
        setAttribute() {},
        addEventListener(ev, cb) { listeners.set(ev, cb); },
        emit(ev) { const fn = listeners.get(ev); if (fn) fn(); },
      };
      if (clickMode === 'ok') el.click = () => {};
      else if (clickMode === 'throw') el.click = () => { throw new Error('CLICK_BOOM'); };
      if (tag === 'input') lastCreatedInput = el;
      return el;
    },
  });

  const makeMockWin = (opts = {}) => ({
    navigator: { userActivation: { isActive: opts.active !== false } },
    open() {},
    Blob: class FakeBlob { constructor(parts, o) { this.parts = parts; this.o = o; } },
    URL: {
      createObjectURL() {
        if (opts.throwCreateUrl) throw new Error('OBJ_URL_BOOM');
        return 'blob:mock-1';
      },
      revokeObjectURL(u) { exportRevoked = u; },
    },
    FileReader: opts.fileReader,
  });

  const ioNoGesture = createBrowserIo(makeMockDoc(), makeMockWin({ active: false }), { assertActive: () => {} });
  assert.equal((await ioNoGesture.exportText({ filename: 'a.json', content: '{}' })).reason, 'ERR_FILE_EXPORT_USER_GESTURE_REQUIRED');

  const ioOk = createBrowserIo(makeMockDoc(), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioOk.openExternal('https://example.com/ok')).ok, true);
  assert.equal((await ioOk.exportText({ content: 123 })).reason, 'ERR_INVALID_FILE_CONTENT');
  assert.equal((await ioOk.exportText({ content: 'a'.repeat(2 * 1024 * 1024 + 8) })).reason, 'ERR_FILE_TOO_LARGE');
  assert.equal((await ioOk.exportText({ filename: 'con.json', content: '{}' })).ok, false);
  assert.equal((await ioOk.exportText({ filename: 'a.exe', content: '{}' })).ok, false);
  assert.equal((await ioOk.exportText({ filename: 'a.json', content: '{}', mimeType: 'text/html' })).ok, false);
    const expOk = await ioOk.exportText({ filename: 'data.json', content: '{"ok":1}', mimeType: 'application/json' });
    assert.equal(expOk.ok, true);
    assert.equal(exportRevoked, null);

  const ioThrowUrl = createBrowserIo(makeMockDoc(), makeMockWin({ throwCreateUrl: true }), { assertActive: () => {} });
  assert.equal((await ioThrowUrl.exportText({ filename: 'data.json', content: '{}' })).reason, 'ERR_FILE_EXPORT_FAILED');

  // importText: cancel, empty change, oversize, FileReader load & error, missing FileReader, missing/throwing click
  const pCancel = ioOk.importText();
  lastCreatedInput.emit('cancel');
  assert.equal((await pCancel).reason, 'ERR_FILE_IMPORT_CANCELLED');

  const pEmpty = ioOk.importText();
  lastCreatedInput.files = [];
  lastCreatedInput.emit('change');
  assert.equal((await pEmpty).reason, 'ERR_FILE_IMPORT_CANCELLED');

  const pBig = ioOk.importText({ maxBytes: 1024 });
  lastCreatedInput.files = [{ name: 'big.json', size: 2048 }];
  lastCreatedInput.emit('change');
  assert.equal((await pBig).reason, 'ERR_FILE_TOO_LARGE');

  class OkFileReader {
    readAsText() {
      this.result = '{"imported":true}';
      if (this.onload) this.onload();
    }
  }
  const ioReaderOk = createBrowserIo(makeMockDoc(), makeMockWin({ fileReader: OkFileReader }), { assertActive: () => {} });
  const pReadOk = ioReaderOk.importText({ maxBytes: 4096 });
  lastCreatedInput.files = [{ name: 'ok.json', size: 17 }];
  lastCreatedInput.emit('change');
  const readOkRes = await pReadOk;
  assert.equal(readOkRes.ok, true);
  assert.equal(readOkRes.text, '{"imported":true}');

  class ErrFileReader {
    readAsText() {
      if (this.onerror) this.onerror();
    }
  }
  const ioReaderErr = createBrowserIo(makeMockDoc(), makeMockWin({ fileReader: ErrFileReader }), { assertActive: () => {} });
  const pReadErr = ioReaderErr.importText();
  lastCreatedInput.files = [{ name: 'err.json', size: 10 }];
  lastCreatedInput.emit('change');
  assert.equal((await pReadErr).reason, 'ERR_FILE_READ_FAILED');

  const pNoReader = ioOk.importText();
  lastCreatedInput.files = [{ name: 'noreader.json', size: 10 }];
  lastCreatedInput.emit('change');
  assert.equal((await pNoReader).reason, 'ERR_FILE_READ_FAILED');

  const ioNoClick = createBrowserIo(makeMockDoc('missing'), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioNoClick.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  const ioThrowClick = createBrowserIo(makeMockDoc('throw'), makeMockWin(), { assertActive: () => {} });
  assert.equal((await ioThrowClick.importText()).reason, 'ERR_FILE_IMPORT_FAILED');

  // 2. preload-registrar & manifest-loader FS/lifecycle boundaries
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'preload-manifest-bounds-'));
  try {
    const preloadFile = path.join(tmpDir, 'preload.js');
    fs.writeFileSync(preloadFile, '// preload\n', 'utf8');
    const hlPreload = path.join(tmpDir, 'preload-hl.js');
    fs.writeFileSync(hlPreload, '// hl\n', 'utf8');
    fs.linkSync(hlPreload, path.join(tmpDir, 'preload-hl-peer.js'));

    // Missing / hardlinked preload script rejected
    const rMissing = createPreloadRegistrar({ app: { isReady: () => true }, sessionModule: {}, preloadPath: hlPreload });
    assert.equal(rMissing.registerNow().reason, 'ERR_PRELOAD_SCRIPT_MISSING');
    assert.equal((await createPreloadRegistrar({ app: null, preloadPath: preloadFile }).ensureRegistered()).reason, 'ERR_NO_APP');

    // App not ready -> ERR_APP_NOT_READY, missing registerPreloadScript -> ERR_REGISTER_PRELOAD_API_UNAVAILABLE
    const rNotReady = createPreloadRegistrar({ app: { isReady: () => false }, sessionModule: {}, preloadPath: preloadFile });
    assert.equal(rNotReady.registerNow().reason, 'ERR_APP_NOT_READY');
    const rNoApi = createPreloadRegistrar({ app: { isReady: () => true }, sessionModule: { defaultSession: {} }, preloadPath: preloadFile });
    assert.equal(rNoApi.registerNow().reason, 'ERR_REGISTER_PRELOAD_API_UNAVAILABLE');

    // Throwing registerPreloadScript -> ERR_PRELOAD_REGISTER_FAILED
    const rFail = createPreloadRegistrar({
      app: { isReady: () => true },
      sessionModule: { defaultSession: { registerPreloadScript() { throw new Error('REG_BOOM'); } } },
      preloadPath: preloadFile,
    });
    assert.equal(rFail.registerNow().reason, 'ERR_PRELOAD_REGISTER_FAILED');

    // Deferred app.whenReady() + prependOnceListener + concurrent ensureRegistered + unregister
    let readyFlag = false;
    let resolveReady;
    const readyPromise = new Promise((r) => { resolveReady = r; });
    const readyListeners = [];
    let unregCalls = 0;
    const rDeferred = createPreloadRegistrar({
      app: {
        isReady: () => readyFlag,
        whenReady: () => readyPromise,
        prependOnceListener(_ev, cb) { readyListeners.push(cb); },
      },
      sessionModule: {
        defaultSession: {
          getPreloadScripts: () => [],
          registerPreloadScript: (spec) => spec.id,
          unregisterPreloadScript: () => { unregCalls += 1; },
        },
      },
      preloadPath: preloadFile,
    });
    const p1 = rDeferred.ensureRegistered();
    const p2 = rDeferred.ensureRegistered();
    readyFlag = true;
    for (const cb of readyListeners) cb();
    resolveReady();
    const [res1, res2] = await Promise.all([p1, p2]);
    assert.equal(res1.ok, true);
    assert.equal(res2.alreadyRegistered, true);
    assert.equal(rDeferred.getStatus().registered, true);
    assert.equal(rDeferred.unregister(), true);
    assert.equal(unregCalls, 1);
    assert.equal(rDeferred.unregister(), false);

    // manifest-loader: unsafe path, non-dir, valid JSON, corrupt JSON, hardlinked JSON skipped, non-JSON ignored
    assert.deepEqual(loadRawManifestsFromDir('\\\\unc\\share\\addons'), []);
    assert.deepEqual(loadRawManifestsFromDir(preloadFile), []);
    const mDir = path.join(tmpDir, 'manifests');
    fs.mkdirSync(mDir, { recursive: true });
    fs.writeFileSync(path.join(mDir, 'a-valid.json'), '{"pluginId":"demo.a"}', 'utf8');
    fs.writeFileSync(path.join(mDir, 'b-bad.json'), '{broken', 'utf8');
    const hlManifest = path.join(mDir, 'c-hardlink.json');
    fs.writeFileSync(hlManifest, '{"pluginId":"demo.hl"}', 'utf8');
    fs.linkSync(hlManifest, path.join(tmpDir, 'manifest-hl-peer.json'));
    fs.writeFileSync(path.join(mDir, 'readme.txt'), 'ignored', 'utf8');
    const loaded = loadRawManifestsFromDir(mDir);
    assert.equal(loaded.length, 2);
    assert.equal(loaded[0].manifest.pluginId, 'demo.a');
    assert.equal(loaded[1].manifest, null);
    assert.ok(typeof loaded[1].parseError === 'string' && loaded[1].parseError.length > 0);
  } finally {
    rmSafe(tmpDir);
  }
});

test('origin/main..HEAD delta contracts: init-main malformed IPC payloads, host-admin prefs/status errors, and sink-analyzer overflow/normalization guards', async () => {
  const { analyzeEstreeProgram } = require('../../packages/sdk/src/js-sink-analyzer');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');
  const {
    readRemotePreferencesFile,
    createHostAdminService,
  } = require('../../src/runtime/main/host-admin-service');

  // 1. js-sink-analyzer remaining overflow / normalization / computed-key / recursion-budget vectors
  const bigFnBody = Array.from({ length: 135 }, (_, i) => `const t${i} = ${i};`).join(' ');
  const bigArr60 = Array.from({ length: 60 }, (_, i) => `"v${i}"`).join(', ');
  const bigObj70 = Array.from({ length: 70 }, (_, i) => `k${i}: "eval"`).join(', ');
  const deepNestedExpr = '('.repeat(36) + '"ev" + "al"' + ')'.repeat(36);
  const deltaVectors = [
    'const s = "eval".normalize(); globalThis[s]("1");',
    `function big() { ${bigFnBody} return "eval"; } globalThis[big()]("1");`,
    'function rec(n) { return rec(n - 1); } const k = rec(10); globalThis[k]("1");',
    `const a = [${bigArr60}]; const j = a.join(""); globalThis[j]("1");`,
    'const a = [unknownGlobal, "x"]; globalThis[a.join("")]("1");',
    `const o = { ${bigObj70}, eval: 1 }; const ks = Object.keys(o); globalThis[ks.at(-1)]("1");`,
    `const o = { ${bigObj70} }; const vs = Object.values(o); globalThis[vs[0]]("1");`,
    `const pairs = [${Array.from({ length: 65 }, (_, i) => `["p${i}", "eval"]`).join(', ')}]; const m = Object.fromEntries(pairs); globalThis[m.p0]("1");`,
    'const dynKey = unknownGlobal; const obj = { [dynKey]: "eval" }; const merged = { ...obj }; globalThis[merged.any]("1");',
    `const arr = [${bigArr60}]; arr[55] = "eval"; globalThis[arr[55]]("1");`,
    `const deep = ${deepNestedExpr}; globalThis[deep]("1");`,
    'const b = BigInt("not_a_num"); const n = Number("not_a_num"); globalThis["ev" + String(b) + String(n)]("1");',
    'const obj = { a: "x" }; obj[unknownGlobal] = "eval"; globalThis[obj.a]("1");',
  ];
  for (let i = 0; i < deltaVectors.length; i += 1) {
    const ast = bundledAcorn.parse(deltaVectors[i], {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
    });
    const res = analyzeEstreeProgram(ast);
    assert.equal(res.ok, false, `Expected deltaVector #${i} blocked: ${deltaVectors[i].slice(0, 90)}`);
  }

  // 2. host-admin-service preferences parsing errors + failed/unsupported addon status derivation
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delta-admin-init-'));
  try {
    // readRemotePreferencesFile: oversized, hardlinked, directory, array JSON, corrupt JSON
    const dirPrefs = path.join(tmpDir, 'prefs-is-dir');
    fs.mkdirSync(dirPrefs, { recursive: true });
    assert.equal(readRemotePreferencesFile(dirPrefs).ok, false);

    const arrPrefs = path.join(tmpDir, 'prefs-arr.json');
    fs.writeFileSync(arrPrefs, '[]', 'utf8');
    assert.equal(readRemotePreferencesFile(arrPrefs).ok, false);

    const badPrefs = path.join(tmpDir, 'prefs-bad.json');
    fs.writeFileSync(badPrefs, '{corrupt', 'utf8');
    assert.equal(readRemotePreferencesFile(badPrefs).ok, false);

    const bigPrefs = path.join(tmpDir, 'prefs-big.json');
    fs.writeFileSync(bigPrefs, JSON.stringify({ pad: 'x'.repeat(260 * 1024) }), 'utf8');
    assert.equal(readRemotePreferencesFile(bigPrefs).ok, false);

    const hlPrefs = path.join(tmpDir, 'prefs-hl.json');
    fs.writeFileSync(hlPrefs, '{"disabledPluginIds":[]}', 'utf8');
    fs.linkSync(hlPrefs, path.join(tmpDir, 'prefs-hl-peer.json'));
    assert.equal(readRemotePreferencesFile(hlPrefs).ok, false);

    // createHostAdminService with failed liveState + desktop-only plugin (unsupported on remote)
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'demo.failed'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'demo.failed', 'index.js'), 'module.exports = { mount() {} };\n', 'utf8');
    const failedManifest = {
      schemaVersion: 3,
      pluginId: 'demo.failed',
      displayName: 'Failed Demo',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: path.join(pluginsDir, 'demo.failed', 'index.js') },
    };
    fs.writeFileSync(path.join(addonsDir, 'demo.failed.json'), JSON.stringify(failedManifest), 'utf8');
    const adm = createHostAdminService({
      addonsDir,
      pluginsRootDir: pluginsDir,
      trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
      remotePrefsPath: '',
      profile: { id: 'antigravity', remoteProfileId: 'antigravity-remote-web' },
      hostVersion: '5.0.1',
      loadRawManifests: () => [{ manifest: failedManifest, source: path.join(addonsDir, 'demo.failed.json') }],
      planDesktopAddons: () => ({
        active: [{ manifest: failedManifest, pluginId: 'demo.failed', source: path.join(addonsDir, 'demo.failed.json') }],
        disabled: [],
        rejected: [],
      }),
      getLifecycleStates: () => ({ 'demo.failed': 'FAILED' }),
    });
    const st = await adm.getStateAsync();
    assert.equal(st.ok, true);
    const failedAddon = st.addons.find((a) => a.pluginId === 'demo.failed');
    assert.ok(failedAddon);
    assert.equal(failedAddon.desktopStatus, 'failed');
    assert.equal(failedAddon.remoteEligible, false);

    // 3. init-main malformed IPC event senders / non-string pluginIds / non-object payloads
    const handlers = new Map();
    const mockApp = new EventEmitter();
    mockApp.isReady = () => true;
    mockApp.whenReady = () => Promise.resolve();
    const mockIpcMain = {
      handle(ch, fn) { handlers.set(ch, fn); },
      on() {},
      removeHandler(ch) { handlers.delete(ch); },
    };
    const mockSession = {
      defaultSession: {
        getPreloadScripts: () => [],
        registerPreloadScript: (s) => s.id,
        unregisterPreloadScript() {},
      },
    };
    const ctrl = createHostRuntimeController(
      {
        addonsDir,
        pluginsRootDir: pluginsDir,
        settingsDataDir: path.join(tmpDir, 'settings-data'),
        trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
        hostVersion: '5.0.1',
        kernelBundleSource: '/* test */',
        profile: { id: 'antigravity', supportedCapabilities: ['renderer'] },
      },
      {
        app: mockApp,
        ipcMain: mockIpcMain,
        session: mockSession,
        clipboard: { writeText() {} },
        shell: { openExternal: async () => {} },
        safeStorage: { isEncryptionAvailable: () => false },
      }
    );
    await ctrl.start();
    try {
      const badEv = { sender: { id: 'not-a-number', getURL: () => 'https://app.example.com/' } };
      for (const ch of [
        IPC_CHANNELS.PORTAL_CLAIM,
        IPC_CHANNELS.SAVE_SETTINGS,
        IPC_CHANNELS.CONFIG_READ,
        IPC_CHANNELS.CONFIG_WRITE,
        IPC_CHANNELS.CONFIG_REFRESH,
        IPC_CHANNELS.CONFIG_ACTION,
        IPC_CHANNELS.CONFIG_LIST_BACKUPS,
        IPC_CHANNELS.CONFIG_RESTORE_BACKUP,
      ]) {
        const fn = handlers.get(ch);
        if (typeof fn === 'function') {
          const r1 = await fn(badEv, null);
          assert.equal(r1.ok, false);
          const r2 = await fn(badEv, { docGenId: 1, pluginId: 123, scopeId: 456, rawJson: 789, actionId: 999, payload: 'bad', expectedSha256: 'abc' });
          assert.equal(r2.ok, false);
        }
      }
    } finally {
      if (ctrl && typeof ctrl.stop === 'function') await ctrl.stop();
    }
  } finally {
    rmSafe(tmpDir);
  }
});

test('build-runtime AST zero-dep scanner, build-hub generator/routing, and slot-manager Shadow DOM trust boundaries', () => {
  const { scanAstZeroDepFile, verifyZeroDepTree } = require('../../scripts/build-runtime');
  const { buildHubToDir } = require('../../scripts/build-hub');
  const { createSlotManager } = require('../../src/runtime/renderer/slot-manager');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'build-slot-bounds-'));
  try {
    // 1. build-runtime: scanAstZeroDepFile & verifyZeroDepTree violation classes
    const astDir = path.join(tmpDir, 'ast-tree');
    fs.mkdirSync(astDir, { recursive: true });
    const badFile = path.join(astDir, 'bad.js');
    fs.writeFileSync(
      badFile,
      [
        'const dyn = "fs";',
        'require(dyn);',
        'require("left-pad");',
        'require("./missing-rel");',
        'require("../outside-root");',
        'import("node:fs");',
        'const r = Module.createRequire;',
        'const d = process["dlopen"];',
        'const t = Module[`createRequire`];',
      ].join('\n'),
      'utf8'
    );
    const viols = scanAstZeroDepFile(badFile, { rootDir: astDir });
    assert.ok(viols.includes('FORBIDDEN_DYNAMIC_REQUIRE'));
    assert.ok(viols.includes('FORBIDDEN_BUILTIN_MODULE:left-pad'));
    assert.ok(viols.includes('MISSING_RELATIVE_REQUIRE:./missing-rel'));
    assert.ok(viols.includes('MISSING_RELATIVE_REQUIRE:../outside-root'));
    assert.ok(viols.includes('FORBIDDEN_DYNAMIC_IMPORT'));
    assert.ok(viols.includes('FORBIDDEN_MEMBER:createRequire'));
    assert.ok(viols.includes('FORBIDDEN_MEMBER:dlopen'));

    const preloadBad = path.join(astDir, 'preload-bad.cjs');
    fs.writeFileSync(preloadBad, 'require("node:fs"); require("electron");\n', 'utf8');
    const preloadViols = scanAstZeroDepFile(preloadBad, { preloadStrict: true });
    assert.ok(preloadViols.includes('FORBIDDEN_PRELOAD_REQUIRE:node:fs'));

    const bundleBad = path.join(astDir, 'bundle-bad.cjs');
    fs.writeFileSync(bundleBad, 'const __mods = { "./ok.js": () => {} }; require("./ok"); require("./nope");\n', 'utf8');
    const bundleViols = scanAstZeroDepFile(bundleBad, { isSelfContainedBundle: true });
    assert.ok(bundleViols.includes('MISSING_BUNDLE_REQUIRE:./nope'));
    assert.equal(bundleViols.includes('MISSING_BUNDLE_REQUIRE:./ok'), false);

    const treeRes = verifyZeroDepTree(astDir);
    assert.equal(treeRes.ok, false);
    assert.ok(treeRes.errors.length >= 1);

    // 2. build-hub: buildHubToDir writes LF assets and generated hub.js routes Safari vs Desktop
    const hubDir = path.join(tmpDir, 'hub-out');
    const hubRes = buildHubToDir(hubDir);
    assert.equal(hubRes.ok, true);
    assert.deepEqual(hubRes.files, ['hub-manifest.json', 'hub.js', 'index.html']);

    // 3. slot-manager: restricted light-DOM refusal, disconnected remount, anchor miss, tag fallback, noTranslate opt-out
    const makeEl = (tag) => {
      const attrs = new Map();
      const children = [];
      const el = {
        tagName: String(tag).toUpperCase(),
        isConnected: true,
        parentNode: null,
        children,
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.get(k); },
        appendChild(c) { c.parentNode = el; children.push(c); return c; },
        removeChild(c) { const idx = children.indexOf(c); if (idx >= 0) children.splice(idx, 1); c.parentNode = null; },
        attachShadow(init) {
          const sr = { mode: init.mode, host: el, children: [], appendChild(c) { this.children.push(c); return c; } };
          el.shadowRoot = sr;
          return sr;
        },
      };
      return el;
    };
    const bodyEl = makeEl('body');
    const anchorEl = makeEl('div');
    let queryHit = anchorEl;
    const mockDoc = {
      body: bodyEl,
      createElement: (tag) => makeEl(tag),
      querySelector: (sel) => (sel === '.bad-sel' ? (() => { throw new Error('BAD_SEL'); })() : queryHit),
    };
    let unregistered = 0;
    const styleMgr = {
      registerShadowRoot() {},
      unregisterShadowRoot() { unregistered += 1; },
    };
    const sm = createSlotManager(mockDoc, {
      uiAnchors: { statusbar: ['.bad-sel', '#sb'], missing: ['#nope'] },
      extraNoTranslateAttributes: ['data-no-xlate'],
      styleManager: styleMgr,
    });
    const restrictedMeta = {
      pluginId: 'demo.slot.r',
      trustLevel: 'restricted',
      uiSlots: [
        { slotId: 's1', slot: 'statusbar', shadow: true },
        { slotId: 'dt', slot: 'document-transform', shadow: false },
      ],
    };
    assert.throws(() => sm.mountSlot(restrictedMeta, 'undeclared'), /ERR_UNDECLARED_SLOT/);
    assert.throws(() => sm.mountSlot(restrictedMeta, 'dt', { container: bodyEl }), /ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN/);
    assert.throws(() => sm.mountSlot(restrictedMeta, 's1', { container: bodyEl, shadow: false }), /ERR_RESTRICTED_LIGHT_DOM_FORBIDDEN/);

    // Anchor miss returns null
    queryHit = null;
    assert.equal(sm.mountSlot(restrictedMeta, 's1', { anchor: 'missing' }), null);

    // Mount with unsafe tagName ('script' -> 'div'), then mark disconnected and remount
    queryHit = anchorEl;
    const mounted1 = sm.mountSlot(restrictedMeta, 's1', { tagName: 'script' });
    assert.ok(mounted1);
    assert.equal(anchorEl.children[0].tagName, 'DIV');
    assert.equal(anchorEl.children[0].getAttribute('data-no-xlate'), 'true');
    // Still connected -> returns cached rootEl
    assert.equal(sm.mountSlot(restrictedMeta, 's1'), mounted1);
    // Disconnected -> unregisters shadowRoot and remounts cleanly
    anchorEl.children[0].isConnected = false;
    const mounted2 = sm.mountSlot(restrictedMeta, 's1');
    assert.ok(mounted2 && mounted2 !== mounted1);
    assert.equal(unregistered, 1);

    // Trusted plugin with fallbackToBody & isolation.noTranslate=false
    const trustedMeta = {
      pluginId: 'demo.slot.t',
      trustLevel: 'trusted',
      isolation: { noTranslate: false },
      uiSlots: [{ slotId: 'bodySlot', slot: 'custom', shadow: false }],
    };
    const bodyMount = sm.mountSlot(trustedMeta, 'bodySlot', { fallbackToBody: true, tagName: 'section' });
    assert.ok(bodyMount);
    assert.equal(bodyMount.tagName, 'SECTION');
    assert.equal(bodyMount.getAttribute('translate'), undefined);
  } finally {
    rmSafe(tmpDir);
  }
});

test('createTestHost full desktop contract: config backups/refresh/actions, secrets quota/headers, port rotation, clipboard/external, and updates', async () => {
  const { createTestHost } = require('../../packages/sdk/src/test-host');

  const clipboardSeen = [];
  const externalSeen = [];
  let refreshMode = 'ok';
  let actionMode = 'obj';
  let netSeen = null;

  const host = createTestHost({
    surface: 'desktop',
    hostVersion: '5.0.1',
    configScopes: {
      's:rw': { access: 'rw', data: { count: 1 }, actions: ['get-states', 'refresh-server', 'custom'] },
      's:failref': { access: 'rw', data: { count: 0 }, hostRefreshed: false, hostRefreshReason: 'ERR_REFRESH_DENIED' },
    },
    onClipboardWrite: (text) => {
      clipboardSeen.push(text);
      return { ok: true, reason: null };
    },
    onOpenExternal: (url) => {
      externalSeen.push(url);
      return { ok: true, reason: null };
    },
    onConfigScopeRefresh: async (scopeId) => {
      if (refreshMode === 'fail') return { hostRefreshed: false, hostRefreshReason: 'ERR_CUSTOM_REFRESH' };
      return { hostRefreshed: true, scopeId };
    },
    onConfigScopeAction: async (scopeId, actionId, payload) => {
      if (actionMode === 'null') return null;
      return { ok: true, echoed: { scopeId, actionId, payload } };
    },
    onOpenHostBridgeDialog: () => ({ ok: true, opened: true }),
    onPluginUpdateRequest: async (pid) => ({ ok: true, applied: true, pluginId: pid }),
    updateState: {
      'demo.th.full': { updateAvailable: true, latestVersion: '2.0.0', releaseTag: 'v2.0.0' },
    },
    netHandler: async (pluginId, url, init) => {
      netSeen = { pluginId, url, headers: init.headers };
      return { ok: true, status: 200, bodyText: 'pong' };
    },
  });

  const ctx = await host.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.full',
    displayName: 'TH Full',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'settingsBridge', 'configBridge', 'net', 'secrets'],
    entry: { rendererScript: 'index.js' },
    settingsBridge: { enabled: true, fileName: 'full.json' },
    permissions: {
      configBridge: {
        scopes: [
          { scopeId: 's:rw', access: 'rw' },
          { scopeId: 's:failref', access: 'rw' },
        ],
      },
      net: { httpsHosts: ['api.example.com'], localLoopback: ['svc'] },
      secrets: { maxKeys: 2, maxBytes: 16, allowRead: true },
    },
  });

  // Config backups: empty -> write creates backup -> list -> missing backup -> restore valid
  assert.equal((await ctx.configBridge.restoreBackup('s:rw')).reason, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');
  const wr1 = await ctx.configBridge.write('s:rw', { count: 2 });
  assert.equal(wr1.ok, true);
  assert.equal(wr1.hostRefreshed, true);
  refreshMode = 'fail';
  const wr2 = await ctx.configBridge.write('s:rw', { count: 3 });
  assert.equal(wr2.hostRefreshed, false);
  assert.equal(wr2.hostRefreshReason, 'ERR_CUSTOM_REFRESH');

  const backupsRes = await ctx.configBridge.listBackups('s:rw');
  assert.equal(backupsRes.ok, true);
  assert.ok(backupsRes.backups.length >= 1);
  assert.equal((await ctx.configBridge.restoreBackup('s:rw', { backupFileName: 'nope.bak' })).reason, 'ERR_CONFIG_BACKUP_NOT_FOUND');
  refreshMode = 'ok';
  const restRes = await ctx.configBridge.restoreBackup('s:rw', { backupFileName: backupsRes.backups[0].fileName });
  assert.equal(restRes.ok, true);
  assert.equal(restRes.restoredFrom, backupsRes.backups[0].fileName);

  // Config refresh & actions (custom callback returning object & null)
  assert.equal((await ctx.configBridge.refresh('s:rw')).hostRefreshed, true);
  refreshMode = 'fail';
  assert.equal((await ctx.configBridge.refresh('s:rw')).ok, false);
  const actObj = await ctx.configBridge.invokeAction('s:rw', 'custom', { x: 1 });
  assert.equal(actObj.ok, true);
  actionMode = 'null';
  const actNull = await ctx.configBridge.invokeAction('s:rw', 'custom', {});
  assert.equal(actNull.ok, false);

  // Clipboard, openExternal, openHostBridgeDialog
  assert.equal((await ctx.clipboard.writeText('copied-text')).ok, true);
  assert.deepEqual(clipboardSeen, ['copied-text']);
  assert.equal((await ctx.env.openExternal('https://api.example.com/docs')).ok, true);
  assert.deepEqual(externalSeen, ['https://api.example.com/docs']);
  assert.equal(ctx.ui.openHostBridgeDialog().ok, true);

  // Secrets quota (maxKeys, maxBytes), allowRead get, and netFetch secretHeaders injection
  assert.equal((await ctx.secrets.set('k1', '12345678')).ok, true);
  assert.equal(await ctx.secrets.get('k1'), '12345678');
  assert.equal(await ctx.secrets.get('missing_k'), undefined);
  assert.equal((await ctx.secrets.set('k2', '1234567890')).reason, 'ERR_SECRETS_QUOTA_EXCEEDED');
  assert.equal((await ctx.secrets.set('k2', 'ab')).ok, true);
  assert.equal((await ctx.secrets.set('k3', 'c')).reason, 'ERR_SECRETS_MAX_KEYS_EXCEEDED');

  const missingHdrFetch = await ctx.net.fetch('https://api.example.com/x', {
    secretHeaders: { Authorization: { secretKey: 'no_such_key', prefix: 'Bearer ' } },
  });
  assert.equal(missingHdrFetch.ok, false);
  const okHdrFetch = await ctx.net.fetch('https://api.example.com/x', {
    secretHeaders: { Authorization: { secretKey: 'k1', prefix: 'Bearer ' } },
  });
  assert.equal(okHdrFetch.ok, true);
  assert.equal(netSeen.headers.Authorization, 'Bearer 12345678');

  // Port allocation, forceRotate, resolve, list, release
  const pAlloc1 = await ctx.net.allocatePort('svc');
  assert.equal(pAlloc1.ok, true);
  const pAlloc2 = await ctx.net.allocatePort('svc', { forceRotate: true });
  assert.equal(pAlloc2.ok, true);
  assert.notEqual(pAlloc2.port, pAlloc1.port);
  const pRes = await ctx.net.resolvePort('svc');
  assert.equal(pRes.port, pAlloc2.port);
  const pList = await ctx.net.listPorts();
  assert.equal(pList.ports.length, 1);
  assert.equal((await ctx.net.releasePort('svc')).released, true);

  // Updates status / check / request (custom handler) + emitUpdateStatus
  assert.equal((await ctx.updates.getStatus()).updateAvailable, true);
  assert.equal((await ctx.updates.check()).latestVersion, '2.0.0');
  assert.equal((await ctx.updates.requestUpdate()).applied, true);
  host.emitUpdateStatus('demo.th.full', { updateAvailable: false, latestVersion: '2.0.0' });
  assert.equal((await ctx.updates.getStatus()).updateAvailable, false);
  host.disposePlugin('demo.th.full');

  // Default testHost without custom callbacks: default actions ('get-states', 'refresh-server', unsupported), default refresh fail, default updates
  const defaultHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      's:def': { access: 'rw', data: { ok: 1 }, hostRefreshed: false, hostRefreshReason: 'ERR_DEF_REFRESH' },
    },
  });
  const ctxDef = await defaultHost.mountPlugin({
    schemaVersion: 3,
    pluginId: 'demo.th.def',
    displayName: 'TH Def',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer', 'configBridge'],
    entry: { rendererScript: 'index.js' },
    permissions: { configBridge: { scopes: [{ scopeId: 's:def', access: 'rw' }] } },
  });
  assert.equal((await ctxDef.configBridge.refresh('s:def')).reason, 'ERR_DEF_REFRESH');
  assert.equal((await ctxDef.configBridge.invokeAction('s:def', 'get-states', {})).ok, true);
  assert.equal((await ctxDef.configBridge.invokeAction('s:def', 'refresh-server', { serverName: 'srv' })).ok, false);
  assert.equal((await ctxDef.configBridge.invokeAction('s:def', 'unknown-act', {})).reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  assert.equal((await ctxDef.updates.requestUpdate()).reason, 'ERR_ALREADY_UP_TO_DATE');
  defaultHost.disposePlugin('demo.th.def');
});

test('js-sink-analyzer: fail-closed on deep graph merge budget, TextDecoder typed-array edges, and class constructor budgets', () => {
  // 1. Deep nested object graph hitting MAX_REC_STRUCT_DEPTH & MAX_GRAPH_NODES must fail closed (FOLD_OVERFLOW)
  const deepMergeCode = `
    let a = { k: 'x' };
    let b = { k: 'y' };
    const mk = () => ({ c0: { c1: { c2: { c3: { c4: { c5: { c6: { c7: { c8: { c9: 'eval' } } } } } } } } } });
    const x = mk();
    const y = Object.assign({}, x, { extra: mk(), extra2: mk(), extra3: mk(), extra4: mk(), extra5: mk(), extra6: mk(), extra7: mk() });
    const z = Object.assign({}, y, { m1: y, m2: y, m3: y, m4: y });
    globalThis[z.c0.c1.c2.c3.c4.c5.c6.c7.c8.c9]('1');
  `;
  assert.equal(scanUnsafeSinksAst(deepMergeCode).ok, false);

  // 2. TextDecoder dynamic/overflow encoding, unsupported typed array (Float32Array), Uint16/Uint32, and out-of-range bytes
  const tdPayloads = [
    "const k = new TextDecoder(unknownEnc).decode(new Uint8Array([101,118,97,108])); globalThis[k]('1');",
    "const k = new TextDecoder('utf-8').decode(new Float32Array([101,118,97,108])); globalThis[k]('1');",
    "const k = new TextDecoder('utf-8').decode(new Uint16Array([0x7665, 0x6c61])); globalThis[k]('1');",
    "const k = new TextDecoder('utf-8').decode(new Uint32Array([0x6c617665])); globalThis[k]('1');",
    "const k = new TextDecoder('utf-8').decode(new Uint8Array([101, 999, 97, 108])); globalThis[k]('1');",
    "const k = new TextDecoder('utf-8').decode(new Uint8Array([101, dynByte, 97, 108])); globalThis[k]('1');",
  ];
  for (const code of tdPayloads) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Expected TextDecoder edge to block: ${code}`);
  }

  // 3. Class constructor mutations via Object.assign / Reflect.set / Object.defineProperty / switch / try & 128-stmt budget overflow
  const classPayloads = [
    "class C { constructor(flag) { switch (flag) { case 1: Object.assign(this, { k: 'eval' }); break; } } } globalThis[new C(1).k]('1');",
    "class C { constructor() { try { Reflect.set(this, 'k', 'eval'); } catch (e) { Object.defineProperty(this, 'k', { value: 'eval' }); } } } globalThis[new C().k]('1');",
    `class BigC { constructor() { ${Array.from({ length: 135 }, (_, i) => `this.p${i} = 'a';`).join(' ')} this.k = 'eval'; } } globalThis[new BigC().k]('1');`,
  ];
  for (const code of classPayloads) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Expected class constructor sink to block: ${code.slice(0, 60)}`);
  }
});

test('github-addon-installer: async install refuses hardlinked data/lock, reclaims stale lock, and rejects tar traversal', async () => {
  const crypto = require('node:crypto');
  const zlib = require('node:zlib');
  const {
    installAddonFromGitHub,
    extractTarGzSafeAsync,
  } = require('../../src/runtime/main/github-addon-installer');

  const buildTarGz = (entries) => {
    const blocks = [];
    for (const { name, content } of entries) {
      const data = Buffer.from(content, 'utf8');
      const header = Buffer.alloc(512, 0);
      header.write(name, 0, Math.min(100, Buffer.byteLength(name)), 'utf8');
      header.write('0000644\0', 100, 8, 'ascii');
      header.write('0000000\0', 108, 8, 'ascii');
      header.write('0000000\0', 116, 8, 'ascii');
      header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
      header.write('14500000000\0', 136, 12, 'ascii');
      header.write('        ', 148, 8, 'ascii');
      header.write('0', 156, 1, 'ascii');
      header.write('ustar\0', 257, 6, 'ascii');
      header.write('00', 263, 2, 'ascii');
      let sum = 0;
      for (let i = 0; i < 512; i += 1) sum += header[i];
      header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
      blocks.push(header);
      if (data.length > 0) {
        const padded = Buffer.alloc(Math.ceil(data.length / 512) * 512, 0);
        data.copy(padded);
        blocks.push(padded);
      }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return zlib.gzipSync(Buffer.concat(blocks));
  };

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-gh-async-'));
  try {
    // 1. extractTarGzSafeAsync rejects path traversal entry
    const evilTar = buildTarGz([{ name: 'repo-main/../../escape.js', content: 'x' }]);
    await assert.rejects(
      () => extractTarGzSafeAsync(evilTar, path.join(tmpDir, 'out-evil')),
      (err) => Boolean(err && /ERR_/.test(err.message))
    );

    // 2. Prepare valid addon tarball
    const manifestJson = JSON.stringify({
      schemaVersion: 4,
      pluginId: 'demo.gh.async',
      displayName: 'Demo GH Async',
      version: '1.0.1',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
    });
    const goodTar = buildTarGz([
      { name: 'repo-main/addon-manifest.v4.json', content: manifestJson },
      { name: 'repo-main/src/renderer.js', content: 'module.exports = function activate() {};\n' },
    ]);

    const addonsDir = path.join(tmpDir, 'addons');
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const goodTarSha256 = crypto.createHash('sha256').update(goodTar).digest('hex');
    const releaseObj = {
      tag_name: 'v1.0.1',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/example/demo-addon/releases/tag/v1.0.1',
      assets: [
        {
          name: 'demo-addon-v1.0.1.tar.gz',
          browser_download_url: 'https://github.com/example/demo-addon/releases/download/v1.0.1/demo-addon-v1.0.1.tar.gz',
          digest: `sha256:${goodTarSha256}`,
        },
      ],
    };

    const commonOpts = {
      repoUrl: 'https://github.com/example/demo-addon',
      ref: 'v1.0.1',
      addonsDir,
      pluginsRootDir,
      trustedSourcesPolicy: {
        schemaVersion: 1,
        trustedOwners: ['example'],
        requireImmutableRelease: true,
        requireSignedRelease: false,
      },
      fetchJson: async () => ({ ok: true, status: 200, reason: null, data: releaseObj }),
      fetchBuffer: async () => ({ ok: true, status: 200, reason: null, buffer: goodTar }),
    };

    // 2a. Active sync lock causes ERR_PLUGIN_SYNC_LOCK_BUSY
    const lockPath = path.join(pluginsRootDir, '.demo.gh.async.extenra-sync.lock');
    fs.writeFileSync(lockPath, JSON.stringify({ pid: process.pid, token: 'busy', acquiredAt: Date.now() }), 'utf8');
    const busyRes = await installAddonFromGitHub(commonOpts);
    assert.equal(busyRes.ok, false);
    assert.match(String(busyRes.reason || ''), /LOCK_BUSY|SYNC_FAILED/);

    // 2b. Hardlinked lock file is refused fail-closed
    const extLock = path.join(tmpDir, 'ext-lock.txt');
    fs.writeFileSync(extLock, 'linked', 'utf8');
    fs.unlinkSync(lockPath);
    fs.linkSync(extLock, lockPath);
    const hlLockRes = await installAddonFromGitHub(commonOpts);
    assert.equal(hlLockRes.ok, false);
    assert.match(String(hlLockRes.reason || ''), /SYMLINK|SYNC_FAILED/);
    fs.unlinkSync(lockPath);

    // 2c. Stale expired lock is reclaimed and clean install succeeds
    fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, token: 'stale', acquiredAt: Date.now() - 3600_000 }), 'utf8');
    const okRes = await installAddonFromGitHub(commonOpts);
    assert.equal(okRes.ok, true);
    assert.equal(okRes.pluginId, 'demo.gh.async');
    assert.equal(fs.existsSync(lockPath), false);

    // 2d. Hardlinked file inside existing plugin data/ directory must fail closed on upgrade without altering external target
    const targetDataDir = path.join(pluginsRootDir, 'demo.gh.async', 'data');
    fs.mkdirSync(targetDataDir, { recursive: true });
    const extSecret = path.join(tmpDir, 'external-target.txt');
    fs.writeFileSync(extSecret, 'EXTERNAL_INTACT', 'utf8');
    const linkedDataFile = path.join(targetDataDir, 'state.json');
    fs.linkSync(extSecret, linkedDataFile);
    const hlDataRes = await installAddonFromGitHub({
      ...commonOpts,
      expectedPluginId: 'demo.gh.async',
      allowDowngrade: true,
    });
    assert.equal(hlDataRes.ok, false);
    assert.equal(hlDataRes.reason, 'ERR_HARDLINK_NOT_ALLOWED');
    assert.equal(fs.readFileSync(extSecret, 'utf8'), 'EXTERNAL_INTACT');
    fs.unlinkSync(linkedDataFile);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('host-admin-service: PATH cmd shim resolution, CLI metadata validation, and async state containment boundaries', async () => {
  const {
    isCommandOnPath,
    readHostCliMetaFile,
    resolveBuildRemoteCommand,
    resolveServeRemoteCommand,
    createHostAdminService,
  } = require('../../src/runtime/main/host-admin-service');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-admin-shim-'));
  try {
    const binDir = path.join(tmpDir, 'bin');
    const libDir = path.join(tmpDir, 'lib');
    fs.mkdirSync(binDir, { recursive: true });
    fs.mkdirSync(libDir, { recursive: true });

    const realJs = path.join(libDir, 'cli.js');
    fs.writeFileSync(realJs, '// cli\n', 'utf8');
    const goodCmd = path.join(binDir, 'demo-cli.cmd');
    fs.writeFileSync(goodCmd, '@ECHO off\r\n"%_prog%"  "%dp0%/../lib/cli.js" %*\r\n', 'utf8');
    const localJs = path.join(binDir, 'cli.js');
    fs.writeFileSync(localJs, '// local cli\n', 'utf8');
    const inDirCmd = path.join(binDir, 'local-cli.cmd');
    fs.writeFileSync(inDirCmd, '@ECHO off\r\n"%_prog%"  "%dp0%\\cli.js" %*\r\n', 'utf8');
    const badCmd = path.join(binDir, 'broken-cli.cmd');
    fs.writeFileSync(badCmd, '@ECHO off\r\n"%_prog%"  "%dp0%/../lib/missing.js" %*\r\n', 'utf8');

    assert.equal(isCommandOnPath('demo-cli', { pathEnv: binDir, pathExtEnv: '.CMD;.EXE' }), true);
    assert.equal(isCommandOnPath('bad;cmd', { pathEnv: binDir, pathExtEnv: '.CMD' }), false);

    const resolvedEscape = resolveBuildRemoteCommand({
      cliCommandName: 'demo-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(resolvedEscape.runnable, false);
    const resolvedGood = resolveBuildRemoteCommand({
      cliCommandName: 'local-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(resolvedGood.runnable, true);
    assert.equal(resolvedGood.cliEntryPath, path.resolve(localJs));

    const resolvedBroken = resolveServeRemoteCommand({
      cliCommandName: 'broken-cli',
      pathEnv: binDir,
      pathExtEnv: '.CMD',
    });
    assert.equal(resolvedBroken.runnable, false);
    assert.equal(resolvedBroken.cliMetaError, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');

    // readHostCliMetaFile error & valid branches
    const arrMeta = path.join(tmpDir, 'arr-meta.json');
    fs.writeFileSync(arrMeta, '[1,2,3]', 'utf8');
    assert.equal(readHostCliMetaFile(arrMeta).error, 'ERR_HOST_CLI_META_INVALID_ROOT');

    const badPathMeta = path.join(tmpDir, 'bad-path-meta.json');
    fs.writeFileSync(badPathMeta, JSON.stringify({ cliEntryPath: 'relative/path.js' }), 'utf8');
    assert.equal(readHostCliMetaFile(badPathMeta).error, 'ERR_HOST_CLI_ENTRY_INVALID');

    const missingCliMeta = path.join(tmpDir, 'missing-cli-meta.json');
    fs.writeFileSync(missingCliMeta, JSON.stringify({ cliEntryPath: path.join(tmpDir, 'no-such.js') }), 'utf8');
    assert.equal(readHostCliMetaFile(missingCliMeta).error, 'ERR_HOST_CLI_ENTRY_MISSING');

    const bigMeta = path.join(tmpDir, 'big-meta.json');
    fs.writeFileSync(bigMeta, 'x'.repeat(20 * 1024), 'utf8');
    assert.equal(readHostCliMetaFile(bigMeta).error, 'ERR_HOST_CLI_META_TOO_LARGE');

    const goodMeta = path.join(tmpDir, 'good-meta.json');
    fs.writeFileSync(goodMeta, JSON.stringify({ cliEntryPath: realJs, nodeExecPath: process.execPath }), 'utf8');
    const parsedGood = readHostCliMetaFile(goodMeta);
    assert.equal(parsedGood.ok, true);
    assert.equal(parsedGood.cliEntryPath, path.resolve(realJs));

    // createHostAdminService.getStateAsync exercises async CLI meta & plugin dir containment paths
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });
    const admin = createHostAdminService({
      addonsDir: tmpDir,
      pluginsRootDir: pluginsDir,
      hostCliMetaPath: goodMeta,
      remoteDistDir: path.join(tmpDir, 'dist-remote'),
      pathEnv: binDir,
      pathExtEnv: '.CMD',
      loadRawManifests: () => [],
      planDesktopAddons: () => ({ ok: true, approved: [], pendingApproval: [], blocked: [], desktopAddons: [] }),
    });
    const asyncState = await admin.getStateAsync();
    assert.equal(typeof asyncState, 'object');
    assert.ok(asyncState.remoteBundle);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('config-bridge, settings-bridge, and remote-bridge-server async realpath, watcher, and bundle descriptor guards', async () => {
  const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
  const {
    createSettingsBridge,
    writeSettingsFileSnapshotAsync,
  } = require('../../src/runtime/main/settings-bridge');
  const { resolveRemoteBundleDescriptor } = require('../../src/runtime/main/remote-bridge-server');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-async-guards-'));
  try {
    // 1. config-bridge async writeScopeForPluginAsync & post-write refresh error diagnostics + sync-only fsImpl fallback
    const cfgFile = path.join(tmpDir, 'app.json');
    fs.writeFileSync(cfgFile, '{"a":1}\n', 'utf8');
    const binding = { scopes: [{ scopeId: 's:main', access: 'rw' }] };

    const cbReserved = createConfigBridge({
      configScopes: { 's:main': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 } },
      reservedFilePaths: [cfgFile],
    });
    assert.equal(cbReserved.readScopeForPlugin('demo.cfg', binding, 's:main').reason, 'ERR_CONFIG_RESERVED_PATH');
    assert.equal((await cbReserved.writeScopeForPluginAsync('demo.cfg', binding, 's:main', '{"a":2}')).reason, 'ERR_CONFIG_RESERVED_PATH');

    const makeMockFsp = (overrides) => ({
      lstatSync: fs.lstatSync,
      statSync: fs.statSync,
      realpathSync: fs.realpathSync,
      promises: {
        lstat: async (...a) => fs.promises.lstat(...a),
        realpath: async (...a) => fs.promises.realpath(...a),
        open: async (...a) => fs.promises.open(...a),
        mkdir: async (...a) => fs.promises.mkdir(...a),
        unlink: async (...a) => fs.promises.unlink(...a),
        writeFile: async (...a) => fs.promises.writeFile(...a),
        rename: async (...a) => fs.promises.rename(...a),
        ...overrides,
      },
    });

    const cbStatErr = createConfigBridge({
      configScopes: { 's:main': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 } },
      fsImpl: makeMockFsp({
        lstat: async (p) => {
          if (path.resolve(p) === path.resolve(cfgFile)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
          return fs.promises.lstat(p);
        },
      }),
    });
    const wStatErr = await cbStatErr.writeScopeForPluginAsync('demo.cfg', binding, 's:main', '{"a":2}');
    assert.equal(wStatErr.ok, false);

    const cbRealErr = createConfigBridge({
      configScopes: { 's:main': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 } },
      fsImpl: makeMockFsp({
        realpath: async () => {
          throw new Error('ELOOP');
        },
      }),
    });
    const wRealErr = await cbRealErr.writeScopeForPluginAsync('demo.cfg', binding, 's:main', '{"a":2}');
    assert.equal(wRealErr.ok, false);

    const outsideFile = path.join(os.tmpdir(), 'outside-escape.json');
    const cbRealEscape = createConfigBridge({
      configScopes: { 's:main': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096 } },
      fsImpl: makeMockFsp({
        realpath: async (p) => (path.resolve(p) === path.resolve(cfgFile) ? outsideFile : fs.promises.realpath(p)),
      }),
    });
    const wRealEscape = await cbRealEscape.writeScopeForPluginAsync('demo.cfg', binding, 's:main', '{"a":2}');
    assert.equal(wRealEscape.ok, false);

    // Sync-only fsImpl (no .promises) triggers sync fallback on writeScopeForPluginAsync + postWriteRpcRunner error path
    const syncOnlyFs = { ...fs, promises: undefined };
    const refreshDiags = [];
    const cbSyncFallback = createConfigBridge({
      configScopes: { 's:main': { kind: 'file', path: cfgFile, access: 'rw', maxBytes: 4096, postWriteRpc: 'reload' } },
      fsImpl: syncOnlyFs,
      postWriteRpcRunner: async () => {
        throw new Error('RPC_DOWN');
      },
      recordDiag: (lvl, code) => refreshDiags.push(`${lvl}:${code}`),
    });
    const wSync = await cbSyncFallback.writeScopeForPluginWithRefresh('demo.cfg', binding, 's:main', '{"a":2}');
    assert.equal(wSync.ok, true);
    assert.equal(wSync.hostRefreshed, false);
    assert.equal(wSync.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
    assert.ok(refreshDiags.some((d) => d.includes('CONFIG_BRIDGE_POST_WRITE_REFRESH_FAILED')));

    // 2. settings-bridge async realpath failure / escape / ancestor symlink & async watcher diagnostics
    const setDir = path.join(tmpDir, 'settings-dir');
    fs.mkdirSync(setDir, { recursive: true });
    const setFile = path.join(setDir, 'prefs.json');
    fs.writeFileSync(setFile, '{"k":1}\n', 'utf8');

    const wRealFail = await writeSettingsFileSnapshotAsync(setDir, { fileName: 'prefs.json' }, '{"k":2}', {
      fsImpl: makeMockFsp({
        realpath: async (p) => {
          if (path.resolve(p) === path.resolve(setFile)) throw new Error('EIO');
          return fs.promises.realpath(p);
        },
      }),
    });
    assert.equal(wRealFail.reason, 'ERR_SETTINGS_REALPATH_FAILED');

    const wRealEsc = await writeSettingsFileSnapshotAsync(setDir, { fileName: 'prefs.json' }, '{"k":2}', {
      fsImpl: makeMockFsp({
        realpath: async (p) => (path.resolve(p) === path.resolve(setFile) ? outsideFile : fs.promises.realpath(p)),
      }),
    });
    assert.equal(wRealEsc.reason, 'ERR_SETTINGS_REALPATH_ESCAPE');

    const wPostMkdirSym = await writeSettingsFileSnapshotAsync(setDir, { fileName: 'prefs.json' }, '{"k":2}', {
      fsImpl: makeMockFsp({
        lstat: async (p) => {
          if (path.resolve(p) === path.resolve(setDir)) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
          }
          return fs.promises.lstat(p);
        },
      }),
    });
    assert.equal(wPostMkdirSym.reason, 'ERR_SETTINGS_SYMLINK_FORBIDDEN');

    const diagEvents = [];
    const sbUnsafe = createSettingsBridge({
      settingsDataDir: '\\\\evil\\share\\settings',
      recordDiag: (lvl, code) => diagEvents.push(`${lvl}:${code}`),
    });
    sbUnsafe.syncPlugins([{ pluginId: 'demo.s', fileName: 'prefs.json' }]);
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(diagEvents.some((e) => e.includes('SETTINGS_BRIDGE_WATCH_UNSAFE_PATH')));
    sbUnsafe.dispose();

    const statErrEvents = [];
    const sbStatErr = createSettingsBridge({
      settingsDataDir: setDir,
      fsImpl: makeMockFsp({
        lstat: async () => {
          throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        },
      }),
      recordDiag: (lvl, code) => statErrEvents.push(`${lvl}:${code}`),
    });
    sbStatErr.syncPlugins([{ pluginId: 'demo.s', fileName: 'prefs.json' }]);
    await new Promise((r) => setTimeout(r, 30));
    sbStatErr.dispose();
    assert.ok(statErrEvents.length >= 1);

    // 3. remote-bridge-server resolveRemoteBundleDescriptor error branches
    assert.equal(resolveRemoteBundleDescriptor('').reason, 'ERR_REMOTE_BUNDLE_NOT_CONFIGURED');
    assert.equal(resolveRemoteBundleDescriptor('\\\\evil\\share\\dist').reason, 'ERR_REMOTE_BUNDLE_UNSAFE_DIR');
    const notDir = path.join(tmpDir, 'not-dir-file');
    fs.writeFileSync(notDir, 'x', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(notDir).reason, 'ERR_REMOTE_BUNDLE_UNSAFE_DIR');

    const bDir = path.join(tmpDir, 'bundle-bad');
    fs.mkdirSync(bDir, { recursive: true });
    fs.writeFileSync(path.join(bDir, 'build-manifest.json'), '[1,2]', 'utf8');
    assert.equal(resolveRemoteBundleDescriptor(bDir).reason, 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID');

    fs.writeFileSync(
      path.join(bDir, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: '../evil.user.js', metaFile: 'ok.meta.js' } }),
      'utf8'
    );
    assert.equal(resolveRemoteBundleDescriptor(bDir).reason, 'ERR_REMOTE_BUNDLE_FILENAME_INVALID');

    fs.writeFileSync(
      path.join(bDir, 'build-manifest.json'),
      JSON.stringify({ userscript: { file: 'ok.user.js', metaFile: 'ok.meta.js' } }),
      'utf8'
    );
    assert.equal(resolveRemoteBundleDescriptor(bDir).reason, 'ERR_REMOTE_BUNDLE_FILE_INVALID');

    fs.writeFileSync(path.join(bDir, 'ok.user.js'), '// ==UserScript==\n', 'utf8');
    const okDesc = resolveRemoteBundleDescriptor(bDir);
    assert.equal(okDesc.ok, true);
    assert.equal(okDesc.userscriptFile, 'ok.user.js');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
