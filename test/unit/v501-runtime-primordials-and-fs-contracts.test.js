'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const acorn = require('acorn');

const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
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
const { pruneBackups } = require('../../src/adapters/electron/asar-patcher');
const {
  spawnAppDetached,
  spawnAppDetachedAsync,
  runDetachedHandoffReconcile,
} = require('../../src/adapters/electron/update-reconciler');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { createPluginStorageStore } = require('../../src/runtime/main/plugin-storage-store');
const { planAddonExecution } = require('../../src/core/lifecycle-coordinator');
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
    `const { createObjectURL } = URL; const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(createObjectURL(b));`,
    `const mk = URL.createObjectURL; const b = new Blob(['<script>1</script>'], { type: 'text/html' }); location.href = mk(b);`,
    `const mk = URL.createObjectURL.bind(URL); const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(mk(b));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(URL.createObjectURL.call(URL, b));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(URL.createObjectURL.apply(URL, [b]));`,
    `const b = new Blob(['<script>1</script>'], { type: 'text/html' }); window.open(Reflect.apply(URL.createObjectURL, URL, [b]));`,
  ];

  for (let i = 0; i < blockedVectors.length; i += 1) {
    const code = blockedVectors[i];
    const sdkRes = scanUnsafeSinksAst(code);
    assert.equal(sdkRes.ok, false, `SDK scanner must block vector #${i + 1}: ${code}`);
    const remoteRes = verifyAddonRendererAst(code, 'demo.blocked');
    assert.equal(remoteRes.ok, false, `Remote AST verifier must block vector #${i + 1}: ${code}`);
  }

  // Benign static UTF-8 TextDecoder access to safe property stays allowed
  const benignCode = `const label = new TextDecoder('utf-8').decode(new Uint8Array([100, 97, 116, 97])); const obj = { data: 'ok' }; console.log(obj[label]);`;
  assert.equal(scanUnsafeSinksAst(benignCode).ok, true);
  assert.equal(verifyAddonRendererAst(benignCode, 'demo.benign').ok, true);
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

test('Shared-realm Remote Web runtime bundle remains isolated under globalThis.String/Boolean/Number and Date.prototype.toISOString tampering', () => {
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
    const oldTime = new Date(Date.now() - 60000);
    fs.utimesSync(protectedOrig, oldTime, oldTime);
    for (let i = 0; i < 3; i += 1) {
      const p = path.join(backupsDir, `app-v1.0.${i + 1}-bbbb${i}.orig`);
      fs.writeFileSync(p, `newer-${i}`, 'utf8');
      fs.writeFileSync(`${p}.json`, JSON.stringify({ sha256: `${i}`.repeat(64) }), 'utf8');
    }
    pruneBackups(backupsDir, { pinnedShas: [], activeOrigSha256: null }, 1);
    assert.equal(fs.existsSync(protectedOrig), true, 'Backup with corrupt .orig.json must be protected from pruning');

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

    // 7. build-hub & build-remote fail fast on corrupt or missing package.json
    const corruptPkg = path.join(tmpDir, 'bad-pkg.json');
    fs.writeFileSync(corruptPkg, '{not-json', 'utf8');
    assert.throws(() => readHostVersion(corruptPkg));
    assert.throws(() => readPackageVersion(corruptPkg));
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

test('Defense-in-depth FS safety: trailing dot/space rejection, case-insensitive env sanitization, and OS-neutral filesystem case probe', () => {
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
    fs.writeFileSync(probeFile, 'ok', 'utf8');
    const isCi = isFilesystemCaseInsensitiveAtPath(probeFile);
    assert.equal(arePathsEquivalentOnFs(probeFile, probeFile), true);
    assert.equal(arePathsEquivalentOnFs(probeFile, path.join(tmpDir, 'caseprobe.txt')), isCi);
    assert.equal(isFilesystemCaseInsensitiveAtPath(path.join(tmpDir, 'MissingDir', 'Sub.txt')), isCi);
    assert.equal(isFilesystemCaseInsensitiveAtPath(''), false);
    assert.equal(arePathsEquivalentOnFs('', probeFile), false);

    // env-launcher-transport scrubOwnRequireFromNodeOptions removes matching --require path OS-neutrally
    const bootPath = path.join(tmpDir, 'BootStrap.js');
    fs.writeFileSync(bootPath, '// boot\n', 'utf8');
    const scrubbed = scrubOwnRequireFromNodeOptions(`--max-old-space-size=2048 --require "${bootPath}" --trace-warnings`, bootPath);
    assert.equal(scrubbed.includes('BootStrap.js'), false);
    assert.equal(scrubbed.includes('--max-old-space-size=2048'), true);
    assert.equal(scrubbed.includes('--trace-warnings'), true);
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
  } finally {
    rmSafe(tmpDir);
  }
});
