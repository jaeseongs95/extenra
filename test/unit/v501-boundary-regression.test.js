'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const { analyzeEstreeProgram, isLinearTimeSafeRegex } = require('../../packages/sdk/src/js-sink-analyzer');
const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  renameWithTransientRetrySync,
  renameWithTransientRetryAsync,
  unlinkTempNoFollowSafe,
} = require('../../src/adapters/fs-safety');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
} = require('../../src/adapters/fs-lock-atomic');
const {
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
} = require('../../src/adapters/remote-web/origin-guard');
const {
  sanitizeBusPayload,
  validateServicePermissions,
} = require('../../src/core/service-bus-policy');
const {
  buildDeterministicTarGz,
  packRuntimeRelease,
} = require('../../scripts/pack-runtime-release');
const buildRemote = require('../../scripts/build-remote');
const {
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
  createTestHost,
} = require('../../packages/sdk/src/test-host');
const {
  readRemotePreferencesFile,
  readHostPreferencesFile,
} = require('../../src/runtime/main/host-admin-service');
const {
  checkAncestorSymlinks,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');
const {
  createElectronAddonStorePort,
} = require('../../src/adapters/electron/electron-addon-store-port');
const { LOCK_ERROR_CODES } = require('../../src/core/domain-enums');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function cleanupDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (_err) {
    // best-effort temp cleanup
  }
}

function parseProgram(source) {
  return acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
}

function analyzeSource(source) {
  return analyzeEstreeProgram(parseProgram(source));
}

test('js-sink-analyzer: detects obfuscated sinks via bound functions, Map, TextDecoder, ClassExpression, normalize, location, and unconverged call widening', () => {
  const boundFnResult = analyzeSource(`
    const join = ((a, b) => a + b).bind(null, 'inner');
    el[join('HTML')] = payload;
  `);
  assert.equal(boundFnResult.ok, false);
  assert.ok(boundFnResult.violations.some((v) => /innerHTML/i.test(v)));

  const mapGetResult = analyzeSource(`
    const table = new Map([['sink', 'innerHTML']]);
    const prop = table.get('sink');
    el[prop] = payload;
  `);
  assert.equal(mapGetResult.ok, false);
  assert.ok(mapGetResult.violations.some((v) => /innerHTML/i.test(v)));

  const decoderResult = analyzeSource(`
    const dec = new TextDecoder();
    const k = dec.decode(new Uint8Array([105, 110, 110, 101, 114, 72, 84, 77, 76]));
    el[k] = payload;
  `);
  assert.equal(decoderResult.ok, false);
  assert.ok(decoderResult.violations.some((v) => /innerHTML/i.test(v)));

  const classExprResult = analyzeSource(`
    const Holder = class { static ['sink'] = 'outerHTML'; };
    el[Holder.sink] = payload;
  `);
  assert.equal(classExprResult.ok, false);
  assert.ok(classExprResult.violations.some((v) => /outerHTML/i.test(v)));

  const normalizeResult = analyzeSource(`
    const k = 'innerHTML'.normalize('NFC');
    el[k] = payload;
  `);
  assert.equal(normalizeResult.ok, false);

  const locationAssignResult = analyzeSource(`
    location = 'javascript:alert(1)';
  `);
  assert.equal(locationAssignResult.ok, false);
  assert.ok(locationAssignResult.violations.some((v) => /location/i.test(v)));

  // Unconverged recursive call widening exercises widenUnconvergedScopes()
  const unconvergedFnResult = analyzeSource(`
    function step(a, b) {
      if (cond) step(a + 'x', b);
      el[b] = payload;
    }
    step('a', 'innerHTML');
  `);
  assert.equal(unconvergedFnResult.ok, false);
});

test('js-sink-analyzer: handles array map/reduce with bound callbacks, direct tags, empty reduce, compound assignments, for-loop scopes, tagged templates, and numeric unary expressions', () => {
  const mapBoundAndTagResult = analyzeSource(`
    const prefix = ((p, x) => p + x).bind(null, '');
    const parts = ['in', 'ner'].map(prefix);
    const tagged = [72, 84, 77, 76].map(String.fromCharCode);
    el[parts.join('') + tagged.join('')] = payload;
  `);
  assert.equal(mapBoundAndTagResult.ok, false);

  const reduceEmptyAndBoundResult = analyzeSource(`
    const emptyBase = [].reduce((acc, x) => acc + x, 'inner');
    const step = ((tag, acc, x) => acc + x).bind(null, 't');
    const full = ['HT', 'ML'].reduce(step, emptyBase);
    el[full] = payload;
  `);
  assert.equal(reduceEmptyAndBoundResult.ok, false);

  const reduceEmptyCallbackResult = analyzeSource(`
    const unknownFn = (acc, x) => globalUnknown(acc, x);
    const out = ['a', 'b'].reduce(unknownFn, 'x');
    el.textContent = out;
  `);
  assert.equal(reduceEmptyCallbackResult.ok, true);

  const compoundAndLoopResult = analyzeSource(`
    function buildKey() {
      let s = 'in';
      s += 'ner';
      return s;
    }
    for (let i = 0; i < 1; i += 1) {
      const idx = +0;
      const neg = -1;
      const bit = ~0;
      void (idx + neg + bit);
      el[buildKey() + 'HTML'] = payload;
    }
  `);
  assert.equal(compoundAndLoopResult.ok, false);

  const taggedTemplateResult = analyzeSource(`
    setTimeout\`alert(\${dyn})\`;
  `);
  assert.equal(taggedTemplateResult.ok, false);

  const invalidRegexReplace = analyzeSource(`
    const s = 'safe'.replace(new RegExp('['), 'x');
    el.textContent = s;
  `);
  assert.equal(invalidRegexReplace.ok, true);
  assert.equal(isLinearTimeSafeRegex('(a+)+b', ''), false);
  assert.equal(isLinearTimeSafeRegex('^[a-z0-9_-]+$', 'i'), true);
});

test('js-sink-analyzer: fails closed on fold overflow, excessive string repeat, deep expression nesting, and object property overflow', () => {
  const repeatOverflow = analyzeSource(`
    const huge = 'a'.repeat(10000);
    el[huge] = payload;
  `);
  assert.equal(repeatOverflow.ok, false);
  assert.ok(repeatOverflow.violations.some((v) => /truncated|overflow|limit/i.test(v)));

  let deepExpr = "'a'";
  for (let i = 0; i < 40; i += 1) {
    deepExpr = `(cond ? ${deepExpr} : 'b')`;
  }
  const deepResult = analyzeSource(`const x = ${deepExpr}; el[x] = payload;`);
  assert.equal(deepResult.ok, false);

  const props = [];
  for (let i = 0; i < 70; i += 1) {
    props.push(`k${i}: 'safe_${i}'`);
  }
  props.push(`extra: 'innerHTML'`);
  const objOverflow = analyzeSource(`
    const big = { ${props.join(', ')} };
    el[big.extra] = payload;
  `);
  assert.equal(objOverflow.ok, false);

  const deepRecursionFn = analyzeSource(`
    function f0(x) { return f1(x); }
    function f1(x) { return f2(x); }
    function f2(x) { return f3(x); }
    function f3(x) { return f4(x); }
    function f4(x) { return f5(x); }
    function f5(x) { return f6(x); }
    function f6(x) { return f7(x); }
    function f7(x) { return f8(x); }
    function f8(x) { return f9(x); }
    function f9(x) { return x; }
    el.textContent = f0('ok');
  `);
  assert.equal(deepRecursionFn.ok, true);
});

test('fs-safety: rejects unsafe platform paths, trailing dot/space, hardlinks, invalid maxBytes, ancestor symlinks, and handles transient rename retries', async () => {
  const tmp = makeTempDir('extenra-fs-safety-');
  try {
    assert.equal(isUnsafePlatformPath('\\\\server\\share\\file.json'), true);
    assert.equal(isUnsafePlatformPath('C:\\temp\\CON.txt'), true);
    assert.equal(hasTrailingDotOrSpaceSegment('C:\\temp\\bad.'), true);
    assert.equal(hasTrailingDotOrSpaceSegment('C:\\temp\\bad '), true);
    assert.equal(hasTrailingDotOrSpaceSegment('C:\\temp\\good.json'), false);

    assert.throws(() => lstatSafeNoFollow('\\\\server\\share\\x'), /ERR_UNSAFE_PLATFORM_PATH/);

    assert.equal(hasUnsafeAncestorDirectory('\\\\server\\share\\x'), true);
    const badFileParent = path.join(tmp, 'file-as-dir');
    fs.writeFileSync(badFileParent, 'not-a-dir', 'utf8');
    assert.equal(hasUnsafeAncestorDirectory(path.join(badFileParent, 'child.txt')), true);

    const mockSymlinkFs = {
      lstatSync() {
        return { isSymbolicLink: () => true, isDirectory: () => false };
      },
      promises: {
        async lstat() {
          return { isSymbolicLink: () => true, isDirectory: () => false };
        },
      },
    };
    assert.equal(hasUnsafeAncestorDirectory(path.join(tmp, 'a', 'b'), { fsImpl: mockSymlinkFs }), true);

    const badMaxSync = readFileBoundedNoFollowSync(path.join(tmp, 'missing.txt'), { maxBytes: 0 });
    assert.equal(badMaxSync.ok, false);
    assert.equal(badMaxSync.kind, 'TOO_LARGE');

    const badMaxAsync = await readFileBoundedNoFollowAsync(path.join(tmp, 'missing.txt'), { maxBytes: -5 });
    assert.equal(badMaxAsync.ok, false);
    assert.equal(badMaxAsync.kind, 'TOO_LARGE');

    const asyncUnsafeAncestor = await readFileBoundedNoFollowAsync(path.join(badFileParent, 'child.txt'), {
      maxBytes: 1024,
    });
    assert.equal(asyncUnsafeAncestor.ok, false);
    assert.equal(asyncUnsafeAncestor.kind, 'SYMLINK');

    const asyncUnsafePath = await readFileBoundedNoFollowAsync('\\\\server\\share\\child.txt', { maxBytes: 1024 });
    assert.equal(asyncUnsafePath.ok, false);
    assert.equal(asyncUnsafePath.kind, 'UNSAFE_PATH');

    const statFailSync = readFileBoundedNoFollowSync(path.join(tmp, 'x.txt'), {
      maxBytes: 1024,
      fsImpl: {
        lstatSync() {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        },
      },
    });
    assert.equal(statFailSync.ok, false);
    assert.equal(statFailSync.kind, 'STAT_FAILED');

    const statFailAsync = await readFileBoundedNoFollowAsync(path.join(tmp, 'x.txt'), {
      maxBytes: 1024,
      fsPromises: {
        async lstat() {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        },
      },
    });
    assert.equal(statFailAsync.ok, false);
    assert.equal(statFailAsync.kind, 'STAT_FAILED');

    // Hardlink rejection on both sync and async bounded readers
    const origFile = path.join(tmp, 'orig.txt');
    const hardlinkFile = path.join(tmp, 'hardlink.txt');
    fs.writeFileSync(origFile, 'hello', 'utf8');
    fs.linkSync(origFile, hardlinkFile);
    const hlSync = readFileBoundedNoFollowSync(hardlinkFile, { maxBytes: 1024 });
    assert.equal(hlSync.ok, false);
    assert.equal(hlSync.kind, 'HARDLINK');
    const hlAsync = await readFileBoundedNoFollowAsync(hardlinkFile, { maxBytes: 1024 });
    assert.equal(hlAsync.ok, false);
    assert.equal(hlAsync.kind, 'HARDLINK');

    // Atomic write rejects unsafe ancestor symlink
    const atomicRes = writeAtomicUtf8FileSafe(path.join(tmp, 'sub', 'out.json'), '{}', {
      fsImpl: mockSymlinkFs,
      throwOnError: false,
    });
    assert.equal(atomicRes.ok, false);
    assert.equal(atomicRes.reason, 'ERR_ATOMIC_FILE_NON_REGULAR_OR_SYMLINK');

    // Transient retry sync & async: recovers on retry and throws when exhausted
    let syncAttempts = 0;
    renameWithTransientRetrySync('a', 'b', {
      retryCount: 2,
      fsImpl: {
        renameSync() {
          syncAttempts += 1;
          if (syncAttempts < 2) {
            const e = new Error('busy');
            e.code = 'EBUSY';
            throw e;
          }
        },
      },
    });
    assert.equal(syncAttempts, 2);

    assert.throws(
      () =>
        renameWithTransientRetrySync('a', 'b', {
          retryCount: 1,
          fsImpl: {
            renameSync() {
              const e = new Error('perm');
              e.code = 'EPERM';
              throw e;
            },
          },
        }),
      /perm/
    );

    let asyncAttempts = 0;
    await renameWithTransientRetryAsync('a', 'b', {
      retryDelaysMs: [1, 1],
      fsImpl: {
        renameSync() {
          asyncAttempts += 1;
          if (asyncAttempts < 2) {
            const e = new Error('busy');
            e.code = 'EBUSY';
            throw e;
          }
        },
      },
    });
    assert.equal(asyncAttempts, 2);

    await assert.rejects(
      () =>
        renameWithTransientRetryAsync('a', 'b', {
          retryDelaysMs: [1],
          fsImpl: {
            renameSync() {
              const e = new Error('still busy');
              e.code = 'EBUSY';
              throw e;
            },
          },
        }),
      /still busy/
    );

    // unlinkTempNoFollowSafe skips symlinks and removes regular files cleanly
    const regTmp = path.join(tmp, 'temp-clean.tmp');
    fs.writeFileSync(regTmp, 'tmp', 'utf8');
    unlinkTempNoFollowSafe(regTmp);
    assert.equal(fs.existsSync(regTmp), false);
    unlinkTempNoFollowSafe(regTmp);
  } finally {
    cleanupDir(tmp);
  }
});

test('fs-lock-atomic: enforces lock busy, unsafe ancestor rejection, stale lock eviction, heartbeat stop, and atomicWriteSync path checks', async () => {
  const tmp = makeTempDir('extenra-lock-atomic-');
  try {
    const lockPath = path.join(tmp, 'test.lock');
    const first = acquireExclusiveLockDetailed(lockPath, { staleMs: 60000, heartbeatMs: 25 });
    assert.equal(first.ok, true);

    const second = acquireExclusiveLockDetailed(lockPath, { staleMs: 60000 });
    assert.equal(second.ok, false);
    assert.equal(second.code, LOCK_ERROR_CODES.LOCK_BUSY);

    fs.rmSync(lockPath, { recursive: true, force: true });
    await new Promise((r) => setTimeout(r, 60));
    releaseExclusiveLock(first.handle);

    fs.mkdirSync(lockPath);
    fs.writeFileSync(path.join(lockPath, 'owner.json'), '{not-json', 'utf8');
    const oldTime = new Date(Date.now() - 120000);
    fs.utimesSync(lockPath, oldTime, oldTime);
    fs.utimesSync(path.join(lockPath, 'owner.json'), oldTime, oldTime);

    const reclaimed = acquireExclusiveLockDetailed(lockPath, { staleMs: 1000 });
    assert.equal(reclaimed.ok, true);
    releaseExclusiveLock(reclaimed.handle);

    const fileParent = path.join(tmp, 'blocker-file');
    fs.writeFileSync(fileParent, 'x', 'utf8');
    const unsafeLock = acquireExclusiveLockDetailed(path.join(fileParent, 'nested.lock'));
    assert.equal(unsafeLock.ok, false);
    assert.equal(unsafeLock.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    assert.throws(() => writeAtomicSync(path.join(fileParent, 'out.json'), '{}'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);
  } finally {
    cleanupDir(tmp);
  }
});

test('origin-guard: rejects non-string, empty, malformed, excluded-scheme, credentialed URLs and empty allowlists', () => {
  assert.equal(normalizeOrigin(null), null);
  assert.equal(normalizeOrigin(123), null);
  assert.equal(normalizeOrigin('   '), null);
  assert.equal(normalizeOrigin('not a url'), null);
  assert.equal(normalizeOrigin('javascript:alert(1)'), null);
  assert.equal(normalizeOrigin('data:text/html,hi'), null);
  assert.equal(normalizeOrigin('file:///etc/passwd'), null);
  assert.equal(normalizeOrigin('https://user:pass@example.com/path'), null);
  assert.equal(normalizeOrigin('https://user@example.com/path'), null);
  assert.equal(normalizeOrigin('https://example.com:443/app'), 'https://example.com');

  const emptyListRes = isOriginAllowed('https://example.com', { allowedOrigins: [] });
  assert.equal(emptyListRes.ok, false);
  assert.equal(emptyListRes.reason, 'ERR_ORIGIN_ALLOWLIST_EMPTY');

  assert.throws(() => assertAllowedOrigin('https://evil.example', { allowedOrigins: ['https://example.com'] }));
  assert.equal(
    assertAllowedOrigin('https://example.com/page', { allowedOrigins: ['https://example.com'] }),
    'https://example.com'
  );
});

test('service-bus-policy: enforces node budget, non-serializable values, and service permission schema validation', () => {
  assert.throws(
    () => sanitizeBusPayload({ a: 1, b: 2, c: 3, d: 4 }, 8, 2),
    /ERR_BUS_PAYLOAD_TOO_LARGE/
  );
  assert.throws(() => sanitizeBusPayload(() => {}), /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/);
  assert.throws(() => sanitizeBusPayload(Symbol('x')), /ERR_BUS_PAYLOAD_NON_SERIALIZABLE/);
  assert.throws(() => sanitizeBusPayload({ nodeType: 1, nodeName: 'DIV' }), /ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN/);

  const badTypes = validateServicePermissions('demo-addon', {
    provide: 'not-array',
    consume: 'not-array',
  });
  assert.equal(badTypes.ok, false);
  assert.ok(badTypes.errors.some((e) => /provide must be an array/.test(e)));
  assert.ok(badTypes.errors.some((e) => /consume must be an array/.test(e)));

  const badCallers = validateServicePermissions('demo-addon', {
    provide: [
      { name: 'demo-addon.svc', allowedCallers: 'not-array' },
      { name: 'demo-addon.svc2', allowedCallers: ['INVALID CALLER!'] },
    ],
  });
  assert.equal(badCallers.ok, false);
  assert.ok(badCallers.errors.some((e) => /allowedCallers must be an array/.test(e)));
  assert.ok(badCallers.errors.some((e) => /is invalid/.test(e)));
});

test('pack-runtime-release: validates tar entries, rejects unsafe paths, invalid outDir, and hardlinked runtime artifacts', () => {
  const tmp = makeTempDir('extenra-pack-release-');
  try {
    assert.throws(() => buildDeterministicTarGz('not-array'), /ERR_INVALID_TAR_ENTRIES/);
    assert.throws(() => buildDeterministicTarGz([null]), /ERR_INVALID_TAR_ENTRY/);
    assert.throws(() => buildDeterministicTarGz([{ name: '../escape.txt', content: 'x' }]), /ERR_INVALID_TAR_ENTRY_NAME/);
    assert.throws(
      () =>
        buildDeterministicTarGz([
          { name: 'a.txt', content: '1' },
          { name: 'a.txt', content: '2' },
        ]),
      /ERR_DUPLICATE_TAR_ENTRY/
    );

    assert.throws(() => packRuntimeRelease({ outDir: '' }), /ERR_MISSING_OUT_DIR/);
    assert.throws(() => packRuntimeRelease({ outDir: '\\\\server\\share\\out' }), /ERR_UNSAFE_RELEASE_PATH/);

    const fileAsOutDir = path.join(tmp, 'not-a-dir');
    fs.writeFileSync(fileAsOutDir, 'file', 'utf8');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: fileAsOutDir }),
      /ERR_UNSAFE_RELEASE_PATH:OUT_DIR_INVALID/
    );

    const fakeRepo = path.join(tmp, 'fake-repo');
    fs.mkdirSync(path.join(fakeRepo, 'dist', 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(fakeRepo, 'package.json'), JSON.stringify({ name: 'extenra', version: '5.0.1' }), 'utf8');
    const aPath = path.join(fakeRepo, 'dist', 'runtime', 'a.js');
    const hlPath = path.join(fakeRepo, 'dist', 'runtime', 'hl.js');
    fs.writeFileSync(aPath, 'module.exports = 1;\n', 'utf8');
    fs.linkSync(aPath, hlPath);
    const shaA = crypto.createHash('sha256').update(fs.readFileSync(aPath)).digest('hex');
    fs.writeFileSync(
      path.join(fakeRepo, 'dist', 'runtime', 'build-manifest.json'),
      JSON.stringify({
        schemaVersion: 1,
        buildSha8: '12345678',
        files: {
          'a.js': shaA,
          'hl.js': shaA,
        },
      }),
      'utf8'
    );
    const outDir = path.join(tmp, 'out');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: fakeRepo, outDir }),
      /ERR_DIST_RUNTIME_INTEGRITY|ERR_UNSAFE_RUNTIME_ENTRY/
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('build-remote: rejects unsafe userscript headers, unsafe targetDir paths, missing renderer, and AST violations', () => {
  const tmp = makeTempDir('extenra-build-remote-');
  try {
    assert.throws(() => buildRemote.sanitizeUserscriptHeaderValue(123, 'name'), /ERR_UNSAFE_USERSCRIPT_HEADER/);
    assert.throws(() => buildRemote.sanitizeUserscriptHeaderValue('   ', 'name'), /ERR_UNSAFE_USERSCRIPT_HEADER/);
    assert.throws(() => buildRemote.sanitizeUserscriptHeaderValue('a\nb', 'name'), /ERR_UNSAFE_USERSCRIPT_HEADER/);

    assert.throws(
      () => buildRemote.buildDistRemote({ targetDir: '\\\\server\\share\\remote', noAddons: true }),
      /ERR_UNSAFE_OUT_DIR/
    );

    const fileParent = path.join(tmp, 'file-parent');
    fs.writeFileSync(fileParent, 'x', 'utf8');
    assert.throws(
      () => buildRemote.buildDistRemote({ targetDir: path.join(fileParent, 'out'), noAddons: true }),
      /ERR_UNSAFE_OUT_DIR:SYMLINK_ANCESTOR/
    );

    const missingRendererDir = path.join(tmp, 'missing-renderer');
    fs.mkdirSync(missingRendererDir, { recursive: true });
    const missingManifest = path.join(missingRendererDir, 'addon.manifest.json');
    fs.writeFileSync(
      missingManifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-no-renderer',
        version: '1.0.0',
        displayName: 'Demo',
        capabilities: ['main-hook'],
        entry: { main: 'main.js' },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemote.buildAddonUserscript({ manifestPath: missingManifest, targetDir: path.join(tmp, 'out1') }),
      /ERR_RENDERER_SCRIPT_REQUIRED|ERR_RENDERER_BUNDLE_REQUIRED|ERR_INVALID_ADDON_MANIFEST/
    );

    const badAstDir = path.join(tmp, 'bad-ast');
    fs.mkdirSync(path.join(badAstDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(badAstDir, 'src', 'index.js'), 'module.exports = function init() { eval("1+1"); };', 'utf8');
    const badAstManifest = path.join(badAstDir, 'addon.manifest.json');
    fs.writeFileSync(
      badAstManifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-bad-ast',
        version: '1.0.0',
        displayName: 'Demo Bad AST',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemote.buildAddonUserscript({ manifestPath: badAstManifest, targetDir: path.join(tmp, 'out2') }),
      /PACKED_ADDON_AST_VIOLATIONS/
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('sdk test-host: enforces remote-web port fail-closed guards and trusted loopback checks', async () => {
  const manifest = {
    schemaVersion: 3,
    pluginId: 'demo-port-addon',
    version: '1.0.0',
    displayName: 'Demo Port Addon',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'renderer.js' },
    permissions: {
      net: {
        httpsHosts: ['api.example.com'],
        localLoopback: ['demo-api'],
      },
    },
  };

  let ctxRemote = null;
  const remoteDisconnected = createTestHost({
    surface: TEST_HOST_SURFACE.REMOTE_WEB,
    remoteBridgeConnected: false,
  });
  await remoteDisconnected.mountPlugin(manifest, (ctx) => {
    ctxRemote = ctx;
  });
  assert.ok(ctxRemote && ctxRemote.net);

  const allocRemote = await ctxRemote.net.allocatePort('demo-api');
  assert.equal(allocRemote.ok, false);
  assert.equal(allocRemote.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  const releaseRemote = await ctxRemote.net.releasePort('demo-api');
  assert.equal(releaseRemote.ok, false);
  assert.equal(releaseRemote.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  const getRemote = await ctxRemote.net.resolvePort('demo-api');
  assert.equal(getRemote.ok, false);
  assert.equal(getRemote.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  const listRemote = await ctxRemote.net.listPorts();
  assert.equal(listRemote.ok, false);
  assert.equal(listRemote.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');

  let ctxRemoteLive = null;
  const remoteLive = createTestHost({
    surface: TEST_HOST_SURFACE.REMOTE_WEB,
    remoteBridgeConnected: true,
  });
  await remoteLive.mountPlugin(manifest, (ctx) => {
    ctxRemoteLive = ctx;
  });
  assert.ok(ctxRemoteLive && ctxRemoteLive.net);
  const allocLiveRemote = await ctxRemoteLive.net.allocatePort('demo-api');
  assert.equal(allocLiveRemote.ok, false);
  assert.equal(allocLiveRemote.reason, TEST_HOST_ERROR.PORT_MUTATION_DESKTOP_ONLY);

  const releaseLiveRemote = await ctxRemoteLive.net.releasePort('demo-api');
  assert.equal(releaseLiveRemote.ok, false);
  assert.equal(releaseLiveRemote.reason, TEST_HOST_ERROR.PORT_MUTATION_DESKTOP_ONLY);

  const listLiveRemote = await ctxRemoteLive.net.listPorts();
  assert.equal(listLiveRemote.ok, true);
  assert.deepEqual(listLiveRemote.ports, []);

  let ctxUntrusted = null;
  const desktopHost = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });
  await desktopHost.mountPlugin(
    {
      ...manifest,
      pluginId: 'untrusted-port-addon',
      trustLevel: 'untrusted',
      permissions: { net: { httpsHosts: ['api.example.com'] } },
    },
    (ctx) => {
      ctxUntrusted = ctx;
    }
  );
  assert.ok(ctxUntrusted && ctxUntrusted.net);
  const listUntrusted = await ctxUntrusted.net.listPorts();
  assert.equal(listUntrusted.ok, false);
  assert.equal(listUntrusted.reason, 'ERR_PORT_ALLOC_NOT_DECLARED');
});

test('host-admin-service & config-bridge & electron-addon-store-port: enforce fail-closed preference readers, config guards, and lock contention', async () => {
  const tmp = makeTempDir('extenra-main-guards-');
  try {
    assert.equal(readRemotePreferencesFile('\\\\server\\share\\prefs.json').error, 'ERR_REMOTE_PREFS_NON_REGULAR_OR_SYMLINK');
    assert.equal(readHostPreferencesFile('\\\\server\\share\\prefs.json').error, 'ERR_HOST_PREFS_NON_REGULAR_OR_SYMLINK');

    const badRootPath = path.join(tmp, 'bad-root.json');
    fs.writeFileSync(badRootPath, '[1,2,3]', 'utf8');
    assert.equal(readRemotePreferencesFile(badRootPath).error, 'ERR_REMOTE_PREFS_INVALID_ROOT');
    assert.equal(readHostPreferencesFile(badRootPath).error, 'ERR_HOST_PREFS_INVALID_ROOT');

    const corruptPath = path.join(tmp, 'corrupt.json');
    fs.writeFileSync(corruptPath, '{corrupt', 'utf8');
    assert.equal(readRemotePreferencesFile(corruptPath).ok, false);
    assert.equal(readHostPreferencesFile(corruptPath).ok, false);

    assert.equal(checkAncestorSymlinks('\\\\server\\share\\cfg.json').reason, 'ERR_CONFIG_UNSAFE_PATH');

    const roFile = path.join(tmp, 'readonly.json');
    fs.writeFileSync(roFile, JSON.stringify({ ok: true }), 'utf8');
    const bridge = createConfigBridge({
      configScopes: {
        'demo.ro': { kind: 'file', access: 'ro', path: roFile },
      },
      pluginScopesByPluginId: new Map([['demo-addon', new Set(['demo.ro'])]]),
    });
    const unknownScope = await bridge.listBackupsForPlugin('demo-addon', 'demo.missing');
    assert.equal(unknownScope.ok, false);
    const roBackups = await bridge.listBackupsForPlugin('demo-addon', 'demo.ro');
    assert.equal(roBackups.ok, false);

    const addonsDir = path.join(tmp, 'addons');
    const targetDir = path.join(tmp, 'external-target');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    const lockPath = path.join(tmp, 'addons.lock');
    const held = acquireExclusiveLockDetailed(lockPath, { staleMs: 60000 });
    assert.equal(held.ok, true);
    try {
      const storePort = createElectronAddonStorePort({});
      const busyReg = storePort.registerManifest(
        {
          activeProfile: { id: 'test-host', compatibleHostProfiles: [], supportedCapabilities: [], forbiddenNetHosts: [] },
          paths: {
            ADDONS_DIR: addonsDir,
            ADDONS_LOCK_PATH: lockPath,
            PLUGINS_ROOT_DIR: tmp,
            USER_DATA_DIR: tmp,
          },
        },
        { schemaVersion: 3, pluginId: 'demo-busy', version: '1.0.0', displayName: 'Busy', capabilities: ['ui.statusbar'], entry: { rendererScript: 'r.js' } }
      );
      assert.equal(busyReg.ok, false);
      assert.equal(busyReg.reason, LOCK_ERROR_CODES.LOCK_BUSY);
    } finally {
      releaseExclusiveLock(held.handle);
    }
  } finally {
    cleanupDir(tmp);
  }
});

const http = require('node:http');
const { execFileSync } = require('node:child_process');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const {
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
} = require('../../src/runtime/main/remote-bridge-server');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const {
  resolveDistAssets,
  startRemoteLanServer,
} = require('../../src/adapters/remote-web/remote-lan-server');
const {
  createElectronHostLifecyclePort,
} = require('../../src/adapters/electron/electron-host-lifecycle-port');

test('secrets-vault: rejects hardlinked vault file on read and write and reports missing-key delete cleanly', async () => {
  const tmp = makeTempDir('extenra-vault-hl-');
  try {
    const vaultPath = path.join(tmp, 'secrets.vault.json');
    const hlPath = path.join(tmp, 'secrets.hardlink.json');
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const binding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const vault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage });

    const setRes = vault.setSecret('demo-addon', binding, 'apiKey', 'secret-val');
    assert.equal(setRes.ok, true);

    const delMissing = vault.deleteSecret('demo-addon', binding, 'nonexistentKey');
    assert.equal(delMissing.ok, true);
    assert.equal(delMissing.deleted, false);

    // Create hardlink to the vault file -> fresh vault reader and writer must fail closed
    fs.linkSync(vaultPath, hlPath);
    const hlVault = createSecretsVault({ vaultPath: hlPath, safeStorage: mockSafeStorage });
    const getHl = hlVault.getSecret('demo-addon', binding, 'apiKey');
    assert.equal(getHl.ok, false);
    assert.equal(getHl.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');

    const setHl = hlVault.setSecret('demo-addon', binding, 'apiKey2', 'val2');
    assert.equal(setHl.ok, false);
    assert.equal(setHl.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
  } finally {
    cleanupDir(tmp);
  }
});

test('remote-bridge-server: rejects hardlinked/oversized/directory config files and enforces auth failure rate limiting', async () => {
  const tmp = makeTempDir('extenra-bridge-cfg-');
  let srv = null;
  try {
    const origCfg = path.join(tmp, 'bridge.json');
    const hlCfg = path.join(tmp, 'bridge-hl.json');
    fs.writeFileSync(origCfg, JSON.stringify({ enabled: true }), 'utf8');
    fs.linkSync(origCfg, hlCfg);
    const hlRes = readRemoteBridgeConfigFile(hlCfg);
    assert.equal(hlRes.ok, false);
    assert.equal(hlRes.error, 'ERR_REMOTE_BRIDGE_CONFIG_HARDLINK_FORBIDDEN');

    const bigCfg = path.join(tmp, 'bridge-big.json');
    fs.writeFileSync(bigCfg, 'x'.repeat(256 * 1024), 'utf8');
    const bigRes = readRemoteBridgeConfigFile(bigCfg);
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.error, 'ERR_REMOTE_BRIDGE_CONFIG_TOO_LARGE');

    const dirCfg = path.join(tmp, 'bridge-dir');
    fs.mkdirSync(dirCfg);
    const dirRes = readRemoteBridgeConfigFile(dirCfg);
    assert.equal(dirRes.ok, false);
    assert.equal(dirRes.error, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

    // Start live loopback remote bridge and trigger repeated invalid-token auth failures -> HTTP 429
    const cfgPath = path.join(tmp, 'live-bridge.json');
    srv = createRemoteBridgeServer({
      configPath: cfgPath,
      allowedOrigins: ['https://example.com'],
      allowLoopbackOrigin: true,
    });
    const cfgRes = await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(cfgRes.ok, true);
    const started = await srv.start();
    assert.equal(started.ok, true);
    const port = started.port || (srv.getStatus && srv.getStatus().port);
    assert.ok(Number.isInteger(port) && port > 0);

    const postPing = (token) =>
      new Promise((resolve, reject) => {
        const body = JSON.stringify({});
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: '/api/v1/ping',
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Content-Length': Buffer.byteLength(body),
              Origin: 'https://example.com',
              Authorization: `Bearer ${token}`,
            },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
          }
        );
        req.on('error', reject);
        req.end(body);
      });

    let saw429 = false;
    for (let i = 0; i < 25; i += 1) {
      const r = await postPing('wrong-token-value');
      if (r.status === 429) {
        saw429 = true;
        assert.match(r.body, /ERR_REMOTE_BRIDGE_RATE_LIMITED/);
        break;
      }
    }
    assert.equal(saw429, true);
  } finally {
    if (srv && typeof srv.dispose === 'function') {
      try {
        await srv.dispose();
      } catch (disposeErr) {
        if (disposeErr && disposeErr.code !== 'ERR_SERVER_NOT_RUNNING') throw disposeErr;
      }
    }
    cleanupDir(tmp);
  }
});

test('net-fetch-broker: enforces request timeout and AbortSignal cancellation on loopback targets', async () => {
  const slowServer = http.createServer((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) {
        res.statusCode = 200;
        res.end('late');
      }
    }, 600);
  });
  await new Promise((resolve) => slowServer.listen(0, '127.0.0.1', resolve));
  const port = slowServer.address().port;
  try {
    const broker = createNetFetchBroker({
      resolveDynamicLoopbackPorts: () => [port],
    });
    const binding = {
      pluginId: 'demo-addon',
      trustLevel: 'trusted',
      httpsHosts: [],
      localLoopback: ['demo-slow'],
      allowLoopback: true,
    };

    const timeoutRes = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/slow`, {
      method: 'GET',
      timeoutMs: 80,
    });
    assert.equal(timeoutRes.ok, false);
    assert.equal(timeoutRes.reason, 'ERR_NET_TIMEOUT');

    const ac = new AbortController();
    ac.abort();
    const abortedRes = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/slow`, {
      method: 'GET',
      signal: ac.signal,
    });
    assert.equal(abortedRes.ok, false);
    assert.equal(abortedRes.reason, 'ERR_NET_ABORTED');
  } finally {
    slowServer.close();
  }
});

test('sdk test-host: rejects invalid settingsBridge payloads, read-only config writes/restores, and checks nested arrays', async () => {
  const host = createTestHost({
    surface: TEST_HOST_SURFACE.DESKTOP,
    configScopes: {
      'demo.ro': {
        kind: 'file',
        access: 'ro',
        rawJson: JSON.stringify({ key: 'val' }),
      },
    },
  });
  let ctxRef = null;
  await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'demo-settings-ro',
      version: '1.0.0',
      displayName: 'Settings RO Test',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      settingsBridge: { rejectSecrets: true },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'demo.ro', access: 'ro' }],
        },
      },
    },
    (ctx) => {
      ctxRef = ctx;
    }
  );
  assert.ok(ctxRef);

  await assert.rejects(() => ctxRef.settingsBridge.save('{not-json'), /ERR_SETTINGS_MUST_BE_OBJECT/);
  await assert.rejects(() => ctxRef.settingsBridge.save([1, 2, 3]), /ERR_SETTINGS_MUST_BE_OBJECT/);

  const nestedSecret = await ctxRef.settingsBridge.save({
    items: [{ apiKey: 'sk-live-secret-token-1234567890' }],
  });
  assert.equal(nestedSecret.ok, false);

  assert.ok(ctxRef.configBridge, 'configBridge must be exposed for manifest-declared scopes');
  await assert.rejects(
    () => ctxRef.configBridge.write('demo.ro', JSON.stringify({ key: 'changed' })),
    /ERR_CONFIG_SCOPE_READ_ONLY/
  );
  await assert.rejects(
    () => ctxRef.configBridge.restoreBackup('demo.ro', 'backup.bak'),
    /ERR_CONFIG_SCOPE_READ_ONLY/
  );
});

test('electron-addon-store-port & electron-host-lifecycle-port & remote-lan-server & pack-runtime-release CLI guards', async () => {
  const tmp = makeTempDir('extenra-adapters-');
  try {
    // 1. electron-addon-store-port unregisterManifest removes a Windows NTFS junction safely and skips plain dirs
    const addonsDir = path.join(tmp, 'addons');
    const realTarget = path.join(tmp, 'real-plugin-target');
    const junctionLink = path.join(addonsDir, 'demo-junc.json');
    const plainSubdir = path.join(addonsDir, 'plain-dir.json');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(realTarget, { recursive: true });
    fs.mkdirSync(plainSubdir, { recursive: true });
    fs.symlinkSync(realTarget, junctionLink, 'junction');
    const storePort = createElectronAddonStorePort({});
    const unregCtx = {
      activeProfile: { id: 'test-host', compatibleHostProfiles: [], supportedCapabilities: [], forbiddenNetHosts: [] },
      paths: {
        ADDONS_DIR: addonsDir,
        ADDONS_LOCK_PATH: path.join(tmp, 'addons.lock'),
        PLUGINS_ROOT_DIR: tmp,
        USER_DATA_DIR: tmp,
      },
    };
    const unregRes = storePort.unregisterManifest(unregCtx, 'demo-junc');
    assert.equal(unregRes.ok, true);
    assert.equal(fs.existsSync(junctionLink), false);
    assert.equal(fs.existsSync(realTarget), true);

    const unregDirRes = storePort.unregisterManifest(unregCtx, 'plain-dir');
    assert.equal(unregDirRes.ok, true);
    assert.equal(fs.existsSync(plainSubdir), true);

    // 2. electron-host-lifecycle-port rejects junctioned addon-loader.js during installHost
    const loaderJunction = path.join(tmp, 'addon-loader.js');
    fs.symlinkSync(realTarget, loaderJunction, 'junction');
    const lifecyclePort = createElectronHostLifecyclePort({});
    const installRes = lifecyclePort.installHost(
      {
        activeProfile: { id: 'test-host', compatibleHostProfiles: [], supportedCapabilities: [], forbiddenNetHosts: [] },
        paths: {
          ADDONS_DIR: addonsDir,
          ADDONS_LOCK_PATH: path.join(tmp, 'life.lock'),
          LOADER_SCRIPT_PATH: loaderJunction,
          ASAR_PATH: path.join(tmp, 'app.asar'),
          ORIG_ASAR_PATH: path.join(tmp, 'app.asar.orig'),
          USER_DATA_DIR: tmp,
        },
      },
      {}
    );
    assert.equal(installRes.ok, false);
    assert.equal(installRes.reason, 'ERR_LOADER_SYMLINK_FORBIDDEN');

    // 3. remote-lan-server: missing dist dir throws & IPv6 loopback host formatted with brackets
    assert.throws(() => resolveDistAssets(path.join(tmp, 'does-not-exist')), /ERR_REMOTE_DIST_NOT_FOUND/);

    const distDir = path.join(tmp, 'remote-dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.meta.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(distDir, 'antigravity-remote-host.lib.js'), '/* lib */\n', 'utf8');
    const lanRes = await startRemoteLanServer({
      distDir,
      bindHost: '::1',
      advertiseHost: '::1',
      port: 0,
      ttlSec: 30,
    });
    assert.equal(lanRes && lanRes.ok, true, 'IPv6 loopback LAN server must start cleanly');
    try {
      assert.match(lanRes.installUrl, /http:\/\/\[::1\]:/);
    } finally {
      await lanRes.close();
    }

    // 4. pack-runtime-release CLI rejects unsafe --sign-key UNC path and missing package.json
    assert.throws(
      () =>
        execFileSync(
          process.execPath,
          [
            path.join(REPO_ROOT, 'scripts', 'pack-runtime-release.js'),
            '--out-dir',
            path.join(tmp, 'rel-out'),
            '--sign-key',
            '\\\\server\\share\\priv.pem',
          ],
          { stdio: 'pipe' }
        ),
      /ERR_UNSAFE_SIGN_KEY_PATH/
    );

    const emptyRepo = path.join(tmp, 'empty-repo');
    fs.mkdirSync(emptyRepo, { recursive: true });
    assert.throws(
      () => packRuntimeRelease({ repoRoot: emptyRepo, outDir: path.join(tmp, 'rel-out-2') }),
      /ERR_PACKAGE_JSON_READ_FAILED/
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('config-bridge: exercises postWriteRpcRunner refresh success/failure, unsupported refresh, and backup directory listing', async () => {
  const tmp = makeTempDir('extenra-cfg-refresh-');
  try {
    const cfgFile = path.join(tmp, 'settings.json');
    const backupDir = path.join(tmp, 'backups');
    fs.writeFileSync(cfgFile, JSON.stringify({ theme: 'dark' }), 'utf8');
    const binding = {
      scopes: [{ scopeId: 'demo.rw', access: 'rw' }],
    };

    const noRpcBridge = createConfigBridge({
      configScopes: {
        'demo.rw': { kind: 'file', access: 'rw', path: cfgFile, backupDir },
      },
    });
    const emptyBackups = noRpcBridge.listBackupsForPlugin('demo-addon', binding, 'demo.rw');
    assert.equal(emptyBackups.ok, true);
    assert.deepEqual(emptyBackups.backups, []);

    const snap0 = noRpcBridge.readScopeForPlugin('demo-addon', binding, 'demo.rw');
    assert.equal(snap0.ok, true);
    const writeNoRpc = await noRpcBridge.writeScopeForPluginWithRefresh(
      'demo-addon',
      binding,
      'demo.rw',
      JSON.stringify({ theme: 'light' }),
      { expectedSha256: snap0.sha256, refresh: true }
    );
    assert.equal(writeNoRpc.ok, true);
    assert.equal(Boolean(writeNoRpc.hostRefreshed), false);

    const withRpcBridge = createConfigBridge({
      configScopes: {
        'demo.rw': {
          kind: 'file',
          access: 'rw',
          path: cfgFile,
          backupDir,
          postWriteRpc: { method: 'reload' },
        },
      },
      postWriteRpcRunner: async () => ({ hostRefreshed: true }),
    });
    const snap1 = withRpcBridge.readScopeForPlugin('demo-addon', binding, 'demo.rw');
    const writeWithRpc = await withRpcBridge.writeScopeForPluginWithRefresh(
      'demo-addon',
      binding,
      'demo.rw',
      JSON.stringify({ theme: 'system' }),
      { expectedSha256: snap1.sha256, refresh: true }
    );
    assert.equal(writeWithRpc.ok, true);
    assert.equal(writeWithRpc.hostRefreshed, true);

    const failRpcBridge = createConfigBridge({
      configScopes: {
        'demo.rw': {
          kind: 'file',
          access: 'rw',
          path: cfgFile,
          backupDir,
          postWriteRpc: { method: 'reload' },
        },
      },
      postWriteRpcRunner: async () => {
        throw new Error('rpc down');
      },
    });
    const refreshFail = await failRpcBridge.refreshScopeForPlugin('demo-addon', binding, 'demo.rw');
    assert.equal(refreshFail.ok, false);
    assert.equal(Boolean(refreshFail.hostRefreshed), false);
  } finally {
    cleanupDir(tmp);
  }
});

function loadFreshWithGlobalOverrides(modulePath, overrides) {
  const resolved = require.resolve(modulePath);
  const savedDescs = new Map();
  const prevCached = require.cache[resolved];
  delete require.cache[resolved];
  try {
    for (const [key, val] of Object.entries(overrides)) {
      savedDescs.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
      if (val === undefined) {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: undefined });
      } else {
        Object.defineProperty(globalThis, key, { configurable: true, writable: true, value: val });
      }
    }
    return require(resolved);
  } finally {
    for (const [key, desc] of savedDescs.entries()) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
    if (prevCached) require.cache[resolved] = prevCached;
    else delete require.cache[resolved];
  }
}

const {
  lstatSafeNoFollowAsync,
  hasUnsafeAncestorDirectoryAsync,
} = require('../../src/adapters/fs-safety');
const {
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const {
  resolveBuildRemoteCommand,
} = require('../../src/runtime/main/host-admin-service');

test('fs-safety: TOCTOU inode/hardlink/symlink/growth detection, macOS /var allowance, and async ancestor helpers', async () => {
  const tmp = makeTempDir('extenra-fs-toctou-');
  try {
    assert.equal(isUnsafePlatformPath('/\\server\\share\\file.json'), true);
    assert.equal(hasTrailingDotOrSpaceSegment(null), false);

    await assert.rejects(() => lstatSafeNoFollowAsync('\\\\server\\share\\x'), /ERR_UNSAFE_PLATFORM_PATH/);
    assert.equal(await hasUnsafeAncestorDirectoryAsync('\\\\server\\share\\x'), true);

    // OS-neutral /var -> /private/var system alias symlink is allowed only when readlink resolves to /private/var
    const darwinFs = {
      lstatSync(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      readlinkSync(p) {
        if (p === '/var') return 'private/var';
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      },
    };
    const darwinFsPromises = {
      async lstat(p) {
        if (p === '/var') return { isSymbolicLink: () => true, isDirectory: () => false };
        return { isSymbolicLink: () => false, isDirectory: () => true };
      },
      async readlink(p) {
        if (p === '/var') return 'private/var';
        throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
      },
    };
    assert.equal(
      hasUnsafeAncestorDirectory('/var/extenra-test/file.json', { fsImpl: darwinFs }),
      false
    );
    assert.equal(
      await hasUnsafeAncestorDirectoryAsync('/var/extenra-test/file.json', {
        fsPromises: darwinFsPromises,
      }),
      false
    );
    if (path.sep === '/') {
      assert.equal(
        hasUnsafeAncestorDirectory('/var/extenra-test/file.json', {
          fsImpl: { ...darwinFs, readlinkSync: () => '/evil/var' },
        }),
        true
      );
      assert.equal(
        await hasUnsafeAncestorDirectoryAsync('/var/extenra-test/file.json', {
          fsPromises: { ...darwinFsPromises, async readlink() { return '/evil/var'; } },
        }),
        true
      );
    }

    const filePath = path.join(tmp, 'target.json');
    fs.writeFileSync(filePath, '{"ok":true}', 'utf8');

    // TOCTOU: fstat inode differs from pre-open lstat -> SYMLINK
    const makeStat = (over = {}) => ({
      isSymbolicLink: () => false,
      isFile: () => true,
      isDirectory: () => false,
      nlink: 1,
      size: 10,
      dev: 1,
      ino: 100,
      ...over,
    });
    const dirStat = { isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true };

    const swapInoSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ ino: 100 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ ino: 200 }),
        closeSync: () => {},
      },
    });
    assert.equal(swapInoSync.ok, false);
    assert.equal(swapInoSync.kind, 'SYMLINK');

    const swapHlSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ nlink: 1 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ nlink: 2 }),
        closeSync: () => {},
      },
    });
    assert.equal(swapHlSync.ok, false);
    assert.equal(swapHlSync.kind, 'HARDLINK');

    const swapSymSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 64,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat() : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ isSymbolicLink: () => true }),
        closeSync: () => {},
      },
    });
    assert.equal(swapSymSync.ok, false);
    assert.equal(swapSymSync.kind, 'SYMLINK');

    // TOCTOU: file grows beyond maxBytes during readSync -> TOO_LARGE
    const growSync = readFileBoundedNoFollowSync(filePath, {
      maxBytes: 8,
      fsImpl: {
        lstatSync: (p) => (p === filePath ? makeStat({ size: 4 }) : dirStat),
        openSync: () => 42,
        fstatSync: () => makeStat({ size: 4 }),
        readSync: (_fd, buf, offset, len) => {
          buf.fill(0x61, offset, offset + len);
          return len;
        },
        closeSync: () => {},
      },
    });
    assert.equal(growSync.ok, false);
    assert.equal(growSync.kind, 'TOO_LARGE');

    // Async TOCTOU inode swap & growth
    const swapInoAsync = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 64,
      fsPromises: {
        lstat: async (p) => (p === filePath ? makeStat({ ino: 100 }) : dirStat),
        open: async () => ({
          stat: async () => makeStat({ ino: 200 }),
          close: async () => {},
        }),
      },
    });
    assert.equal(swapInoAsync.ok, false);
    assert.equal(swapInoAsync.kind, 'SYMLINK');

    const growAsync = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 8,
      fsPromises: {
        lstat: async (p) => (p === filePath ? makeStat({ size: 4 }) : dirStat),
        open: async () => ({
          stat: async () => makeStat({ size: 4 }),
          read: async (buf, offset, len) => {
            buf.fill(0x61, offset, offset + len);
            return { bytesRead: len };
          },
          close: async () => {},
        }),
      },
    });
    assert.equal(growAsync.ok, false);
    assert.equal(growAsync.kind, 'TOO_LARGE');
  } finally {
    cleanupDir(tmp);
  }
});

test('config-bridge: enforces writeScopeForPluginAsync validation codes and sync advisory lock busy rejection', async () => {
  const tmp = makeTempDir('extenra-cfg-async-neg-');
  try {
    const rwFile = path.join(tmp, 'rw.json');
    const roFile = path.join(tmp, 'ro.json');
    fs.writeFileSync(rwFile, JSON.stringify({ a: 1 }), 'utf8');
    fs.writeFileSync(roFile, JSON.stringify({ b: 2 }), 'utf8');

    const bridge = createConfigBridge({
      configScopes: {
        'demo.rw': { kind: 'file', access: 'rw', path: rwFile },
        'demo.ro': { kind: 'file', access: 'ro', path: roFile },
      },
    });
    const binding = {
      scopes: [
        { scopeId: 'demo.rw', access: 'rw' },
        { scopeId: 'demo.ro', access: 'rw' },
        { scopeId: 'demo.unsupported', access: 'rw' },
      ],
    };

    const badScope = await bridge.writeScopeForPluginAsync('demo-addon', binding, '', '{}');
    assert.equal(badScope.ok, false);
    assert.equal(badScope.reason, 'ERR_INVALID_CONFIG_SCOPE_ID');

    const undeclared = await bridge.writeScopeForPluginAsync('demo-addon', binding, 'demo.undeclared', '{}');
    assert.equal(undeclared.ok, false);
    assert.equal(undeclared.reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');

    const unsupported = await bridge.writeScopeForPluginAsync('demo-addon', binding, 'demo.unsupported', '{}');
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.reason, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED');

    const readOnly = await bridge.writeScopeForPluginAsync('demo-addon', binding, 'demo.ro', '{}');
    assert.equal(readOnly.ok, false);
    assert.equal(readOnly.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    // Sync advisory lock busy when active .<base>.addon-host.lock file is already held
    const curSnap = bridge.readScopeForPlugin('demo-addon', binding, 'demo.rw');
    const lockFile = path.join(tmp, `.${path.basename(rwFile)}.addon-host.lock`);
    fs.writeFileSync(lockFile, `${process.pid}:${Date.now()}\n`, 'utf8');
    try {
      const busySync = writeFileScopeSnapshot(
        'demo.rw',
        { kind: 'file', access: 'rw', path: rwFile },
        1024 * 1024,
        JSON.stringify({ a: 2 }),
        { expectedSha256: curSnap.sha256, staleLockMs: 60000 }
      );
      assert.equal(busySync.ok, false);
      assert.equal(busySync.reason, 'ERR_CONFIG_LOCK_BUSY');
    } finally {
      try {
        fs.unlinkSync(lockFile);
      } catch (rmErr) { if (rmErr && rmErr.code !== 'ENOENT') throw rmErr; }
    }
  } finally {
    cleanupDir(tmp);
  }
});

test('net-fetch-broker: supports mid-flight abortRequest cancellation and redirect deadline timeout', async () => {
  const srv = http.createServer((req, res) => {
    if (req.url === '/slow-abort') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.statusCode = 200;
          res.end('ok');
        }
      }, 1000);
      return;
    }
    if (req.url === '/redir') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.statusCode = 302;
          res.setHeader('Location', '/slow-abort');
          res.end();
        }
      }, 90);
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const port = srv.address().port;
  try {
    const broker = createNetFetchBroker({
      resolveDynamicLoopbackPorts: () => [port],
    });
    const binding = {
      pluginId: 'demo-addon',
      trustLevel: 'trusted',
      httpsHosts: [],
      localLoopback: ['demo-slow'],
      allowLoopback: true,
    };

    const reqId = 'mid-flight-req-1';
    const pending = broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/slow-abort`, {
      method: 'GET',
      requestId: reqId,
      timeoutMs: 2000,
    });
    setTimeout(() => {
      broker.abortRequest(reqId);
    }, 40);
    const aborted = await pending;
    assert.equal(aborted.ok, false);
    assert.equal(aborted.reason, 'ERR_NET_ABORTED');

    const redirBlocked = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/redir`, {
      method: 'GET',
      timeoutMs: 500,
    });
    assert.equal(redirBlocked.ok, false);
    assert.equal(redirBlocked.reason, 'ERR_NET_LOOPBACK_REDIRECT_FORBIDDEN');
  } finally {
    srv.close();
  }
});

test('origin-guard & service-bus-policy: pre-Chrome-126 URL fallback and genuine DOM Node.prototype.nodeType getter detection', () => {
  // 1. origin-guard without URL.parse (pre-Chrome-126 / older runtimes)
  const originGuardPath = path.join(REPO_ROOT, 'src', 'adapters', 'remote-web', 'origin-guard.js');
  const OrigUrl = URL;
  function LegacyUrl(raw) {
    return new OrigUrl(raw);
  }
  LegacyUrl.prototype = OrigUrl.prototype;
  const legacyGuard = loadFreshWithGlobalOverrides(originGuardPath, { URL: LegacyUrl });
  assert.equal(legacyGuard.normalizeOrigin('https://example.com/a'), 'https://example.com');
  assert.equal(legacyGuard.normalizeOrigin(':::not-a-url:::'), null);
  assert.equal(
    legacyGuard.normalizeOrigin('ftp://example.com', { excludedProtocols: ['ftp:'] }),
    null
  );

  // 2. service-bus-policy with genuine Node.prototype.nodeType getter
  const sbpPath = path.join(REPO_ROOT, 'src', 'core', 'service-bus-policy.js');
  const realNodes = new WeakSet();
  function FakeDomNode() {
    realNodes.add(this);
  }
  Object.defineProperty(FakeDomNode.prototype, 'nodeType', {
    get() {
      if (!realNodes.has(this)) throw new TypeError('Illegal invocation');
      return 1;
    },
    configurable: true,
  });
  const domSbp = loadFreshWithGlobalOverrides(sbpPath, { Node: FakeDomNode });
  assert.throws(
    () => domSbp.sanitizeBusPayload(new FakeDomNode()),
    /ERR_BUS_PAYLOAD_DOM_NODE_FORBIDDEN/
  );
  const cleanBusVal = domSbp.sanitizeBusPayload({ ok: true, count: 2 });
  assert.equal(cleanBusVal.ok, true);
  assert.equal(cleanBusVal.count, 2);
});

test('fs-lock-atomic & build-remote & host-admin-service & remote-bridge-server & js-sink-analyzer: remaining boundary guards', async () => {
  const tmp = makeTempDir('extenra-misc-bounds-');
  let srv = null;
  try {
    // 1. fs-lock-atomic: regular file at lockPath returns LOCK_BUSY; hardlinked owner.json treated as invalid
    const fileAtLock = path.join(tmp, 'file-lock');
    fs.writeFileSync(fileAtLock, 'not-a-dir', 'utf8');
    const busyFileLock = acquireExclusiveLockDetailed(fileAtLock, { staleMs: 1 });
    assert.equal(busyFileLock.ok, false);
    assert.equal(busyFileLock.code, LOCK_ERROR_CODES.LOCK_BUSY);

    const hlLockDir = path.join(tmp, 'hl-owner.lock');
    fs.mkdirSync(hlLockDir);
    const ownerOrig = path.join(tmp, 'owner-orig.json');
    fs.writeFileSync(ownerOrig, JSON.stringify({ token: 'tok-1', pid: process.pid }), 'utf8');
    fs.linkSync(ownerOrig, path.join(hlLockDir, 'owner.json'));
    const oldTime = new Date(Date.now() - 120000);
    fs.utimesSync(hlLockDir, oldTime, oldTime);
    fs.utimesSync(path.join(hlLockDir, 'owner.json'), oldTime, oldTime);
    const reclaimedHl = acquireExclusiveLockDetailed(hlLockDir, { staleMs: 1000 });
    assert.equal(reclaimedHl.ok, true);
    releaseExclusiveLock(reclaimedHl.handle);

    // 2. build-remote: missing manifest & hardlinked renderer script rejected fail-closed
    assert.throws(
      () =>
        buildRemote.buildAddonUserscript({
          manifestPath: path.join(tmp, 'missing-addon.manifest.json'),
          targetDir: path.join(tmp, 'br-out-1'),
        }),
      /ERR_MANIFEST_READ_FAILED/
    );

    const hlAddonDir = path.join(tmp, 'hl-addon');
    fs.mkdirSync(path.join(hlAddonDir, 'src'), { recursive: true });
    const realRenderer = path.join(tmp, 'real-renderer.js');
    fs.writeFileSync(realRenderer, 'module.exports = function init() {};\n', 'utf8');
    fs.linkSync(realRenderer, path.join(hlAddonDir, 'src', 'index.js'));
    const hlManifest = path.join(hlAddonDir, 'addon.manifest.json');
    fs.writeFileSync(
      hlManifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-hl-renderer',
        version: '1.0.0',
        displayName: 'HL Renderer',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemote.buildAddonUserscript({ manifestPath: hlManifest, targetDir: path.join(tmp, 'br-out-2') }),
      /ERR_RENDERER_SCRIPT_UNSAFE|ERR_BUNDLE_SYMLINK_ESCAPE/
    );

    // 3. host-admin-service: malformed Windows .cmd shim fails closed cleanly
    const shimDir = path.join(tmp, 'cmd-bin');
    fs.mkdirSync(shimDir, { recursive: true });
    fs.writeFileSync(path.join(shimDir, 'extenra.cmd'), '@echo off\r\nREM no js entry\r\n', 'utf8');
    const resolvedCmd = resolveBuildRemoteCommand({
      cliEntryPath: null,
      pathEnv: shimDir,
      pathExtEnv: '.CMD',
      platform: 'win32',
    });
    assert.equal(Boolean(resolvedCmd && resolvedCmd.ok && resolvedCmd.scriptPath), false);

    // 4. remote-bridge-server: bundle endpoint triggers 404 then 429 rate-limit lockout
    srv = createRemoteBridgeServer({
      configPath: path.join(tmp, 'bundle-rl.json'),
      allowedOrigins: ['https://example.com'],
      allowLoopbackOrigin: true,
    });
    await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    const started = await srv.start();
    assert.equal(started.ok, true);
    const port = started.port || srv.getStatus().port;
    const getBundle = (p) =>
      new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            path: p,
            method: 'GET',
            headers: { Origin: 'https://example.com' },
          },
          (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
          }
        );
        req.on('error', reject);
        req.end();
      });
    let bundle429 = false;
    for (let i = 0; i < 25; i += 1) {
      const r = await getBundle('/bundle/badtoken000000000000000000000000/antigravity-remote.user.js');
      if (r.status === 429) {
        bundle429 = true;
        assert.match(r.body, /ERR_REMOTE_BRIDGE_RATE_LIMITED/);
        break;
      }
    }
    assert.equal(bundle429, true);

    // 5. test-host: nested array containing __proto__ key rejected by prototype-pollution guard
    const protoHost = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });
    let protoCtx = null;
    await protoHost.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'demo-proto-arr',
        version: '1.0.0',
        displayName: 'Proto Array',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js' },
        settingsBridge: { rejectSecrets: true },
      },
      (ctx) => {
        protoCtx = ctx;
      }
    );
    const protoPayload = JSON.parse('{"items":[{"__proto__":1}]}');
    await assert.rejects(() => protoCtx.settingsBridge.save(protoPayload), /ERR_SETTINGS_UNSAFE_PROTO_KEY/);

    // 6. js-sink-analyzer: cyclic object reference, array map index arg, and string concat length overflow
    const cyclicRes = analyzeSource(`
      const obj = { k: 'innerHTML' };
      obj.self = obj;
      el[obj.self.k] = payload;
    `);
    assert.equal(cyclicRes.ok, false);

    const mapIdxRes = analyzeSource(`
      const parts = ['inner', 'HTML'].map((v, idx) => v);
      el[parts.join('')] = payload;
    `);
    assert.equal(mapIdxRes.ok, false);

    const concatOverflow = analyzeSource(`
      const half = 'a'.repeat(2500);
      el[half + half] = payload;
    `);
    assert.equal(concatOverflow.ok, false);
  } finally {
    if (srv && typeof srv.dispose === 'function') {
      try {
        await srv.dispose();
      } catch (disposeErr) {
        if (disposeErr && disposeErr.code !== 'ERR_SERVER_NOT_RUNNING') throw disposeErr;
      }
    }
    cleanupDir(tmp);
  }
});

const { cmdBuildOrPack } = require('../../packages/sdk/bin/ag-addon');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

test('sdk test-host: configBridge proto-array rejection, refresh failure/default fallbacks, and stale backup restore', async () => {
  const hostWithCallback = createTestHost({
    surface: TEST_HOST_SURFACE.DESKTOP,
    configScopes: {
      'demo.rw': {
        kind: 'file',
        access: 'rw',
        data: { theme: 'dark' },
        supportsRefresh: true,
        supportsBackups: true,
      },
    },
    onConfigScopeRefresh: async (_scopeId, { kind }) =>
      kind === 'write' ? { hostRefreshed: false } : { hostRefreshed: false },
  });
  let ctxCb = null;
  await hostWithCallback.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'demo-cb-refresh',
      version: '1.0.0',
      displayName: 'CB Refresh',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'demo.rw', access: 'rw' }],
        },
      },
    },
    (ctx) => {
      ctxCb = ctx;
    }
  );
  assert.ok(ctxCb && ctxCb.configBridge);

  // Nested array __proto__ key rejected inside writeConfigScope -> hasDangerousProtoKeyInValue array branch
  const protoArrWrite = await ctxCb.configBridge.write('demo.rw', '{"items":[{"__proto__":1}]}');
  assert.equal(protoArrWrite.ok, false);

  // Valid write triggers onConfigScopeRefresh returning { hostRefreshed: false } without custom reason
  const firstRead = await ctxCb.configBridge.read('demo.rw');
  assert.equal(firstRead.ok, true);
  const writeFailRefresh = await ctxCb.configBridge.write('demo.rw', JSON.stringify({ theme: 'light' }), {
    expectedSha256: firstRead.sha256,
  });
  assert.equal(writeFailRefresh.ok, true);
  assert.equal(writeFailRefresh.hostRefreshed, false);
  assert.equal(writeFailRefresh.hostRefreshReason, TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED);

  const explicitRefreshFail = await ctxCb.configBridge.refresh('demo.rw');
  assert.equal(explicitRefreshFail.ok, false);
  assert.equal(explicitRefreshFail.hostRefreshReason, TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED);

  // Restore backup with mismatched expectedSha256 surfaces writeRes failure
  const backups = await ctxCb.configBridge.listBackups('demo.rw');
  assert.equal(backups.ok, true);
  assert.ok(backups.backups.length >= 1);
  const badShaRestore = await ctxCb.configBridge.restoreBackup('demo.rw', {
    backupFileName: backups.backups[0].fileName,
    expectedSha256: '0000000000000000000000000000000000000000000000000000000000000000',
  });
  assert.equal(badShaRestore.ok, false);

  // Default refreshConfigScope (both hostRefreshed:false on scope and default ok:true)
  const hostDefaults = createTestHost({
    surface: TEST_HOST_SURFACE.DESKTOP,
    configScopes: {
      'demo.fail': { kind: 'file', access: 'rw', rawJson: '{}', hostRefreshed: false, supportsRefresh: true },
      'demo.ok': { kind: 'file', access: 'rw', rawJson: '{}', supportsRefresh: true },
    },
  });
  let ctxDef = null;
  await hostDefaults.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'demo-def-refresh',
      version: '1.0.0',
      displayName: 'Def Refresh',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
      permissions: {
        configBridge: {
          scopes: [
            { scopeId: 'demo.fail', access: 'rw' },
            { scopeId: 'demo.ok', access: 'rw' },
          ],
        },
      },
    },
    (ctx) => {
      ctxDef = ctx;
    }
  );
  const wFail = await ctxDef.configBridge.write('demo.fail', JSON.stringify({ a: 1 }));
  assert.equal(wFail.ok, true);
  assert.equal(wFail.hostRefreshed, false);
  const rFail = await ctxDef.configBridge.refresh('demo.fail');
  assert.equal(rFail.ok, false);
  assert.equal(rFail.hostRefreshReason, TEST_HOST_ERROR.HOST_REFRESH_REQUEST_FAILED);
  const rOk = await ctxDef.configBridge.refresh('demo.ok');
  assert.equal(rOk.ok, true);
  assert.equal(rOk.hostRefreshed, true);
});

test('pack-runtime-release: signs release via CLI --sign-key Ed25519 and rejects junction ancestors and hardlinked output files', () => {
  const tmp = makeTempDir('extenra-pack-cli-');
  try {
    // 1. Symlink/junction ancestor rejected fail-closed
    const realBase = path.join(tmp, 'real-base');
    const juncBase = path.join(tmp, 'junc-base');
    fs.mkdirSync(realBase, { recursive: true });
    fs.symlinkSync(realBase, juncBase, 'junction');
    assert.throws(
      () => packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: path.join(juncBase, 'out') }),
      /ERR_UNSAFE_RELEASE_PATH:SYMLINK_ANCESTOR/
    );

    // 2. Pre-existing hardlink at target tarball path rejected fail-closed
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const hlOutDir = path.join(tmp, 'hl-out');
    fs.mkdirSync(hlOutDir, { recursive: true });
    const dummyOrig = path.join(tmp, 'dummy.tgz');
    fs.writeFileSync(dummyOrig, 'orig', 'utf8');
    fs.linkSync(dummyOrig, path.join(hlOutDir, `extenra-runtime-v${pkg.version}.tar.gz`));
    assert.throws(
      () => packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: hlOutDir }),
      /ERR_UNSAFE_RELEASE_OUTPUT_PATH:SYMLINK_OR_HARDLINK/
    );

    // 3. Real CLI invocation with ephemeral Ed25519 key produces signed SHA256SUMS.txt.sig
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const keyPath = path.join(tmp, 'ephemeral-ed25519.pem');
    fs.writeFileSync(keyPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), 'utf8');
    const signedOutDir = path.join(tmp, 'signed-out');
    const cliOut = execFileSync(
      process.execPath,
      [
        path.join(REPO_ROOT, 'scripts', 'pack-runtime-release.js'),
        '--out-dir',
        signedOutDir,
        '--sign-key',
        keyPath,
      ],
      { encoding: 'utf8', stdio: 'pipe' }
    );
    const parsedOut = JSON.parse(cliOut);
    assert.equal(parsedOut.ok, true);
    assert.equal(fs.existsSync(path.join(signedOutDir, 'SHA256SUMS.txt.sig')), true);
  } finally {
    cleanupDir(tmp);
  }
});

test('build-remote: rejects renderer path escape, syntax errors, hardlinked output targets, and handles minimal profile headers', () => {
  const tmp = makeTempDir('extenra-br-extra-');
  try {
    // 1. Minimal profile meta headers default to package.json version and reject explicit empty version
    const minimalMeta = buildRemote.buildUserscriptMetaHeader({
      profile: { id: 'min', allowedOrigins: [] },
    });
    assert.match(minimalMeta, /min Addon Host/);
    assert.throws(
      () => buildRemote.buildUserscriptMetaHeader({ profile: { id: 'min', allowedOrigins: [] }, version: '' }),
      /ERR_INVALID_PACKAGE_VERSION/
    );
    const minimalModMeta = buildRemote.buildModularAddonUserscriptMetaHeader({
      profile: { id: 'min', allowedOrigins: [] },
      manifest: { schemaVersion: 4, pluginId: 'min-addon', version: '1.0.0', displayName: 'Min' },
      hostLibUrl: 'https://example.com/host.lib.js',
    });
    assert.match(minimalModMeta, /@require/);

    // 2. Renderer path escaping plugin directory
    const escDir = path.join(tmp, 'esc-addon');
    fs.mkdirSync(escDir, { recursive: true });
    fs.writeFileSync(path.join(tmp, 'outside.js'), 'module.exports = function init() {};\n', 'utf8');
    const escManifest = path.join(escDir, 'addon.manifest.json');
    fs.writeFileSync(
      escManifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-escape',
        version: '1.0.0',
        displayName: 'Escape',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: '../outside', entryFile: 'outside.js', format: 'cjs' } },
      }),
      'utf8'
    );
    assert.throws(
      () => buildRemote.buildAddonUserscript({ manifestPath: escManifest, targetDir: path.join(tmp, 'out-esc') }),
      /ERR_RENDERER_SCRIPT_OUTSIDE_PLUGIN_DIR|ERR_INVALID_ADDON_MANIFEST|ERR_BUNDLE/
    );

    // 3. Unparseable renderer JS fails AST parser cleanly
    const parseErr = buildRemote.verifyAddonRendererAst('function broken( {', 'demo-syntax');
    assert.equal(parseErr.ok, false);
    assert.ok(parseErr.violations.some((v) => /ADDON_AST_PARSE_ERROR/.test(v)));

    // 4. Hardlinked target output file rejected fail-closed
    const okAddonDir = path.join(tmp, 'ok-addon');
    fs.mkdirSync(path.join(okAddonDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(okAddonDir, 'src', 'index.js'), 'module.exports = function init() {};\n', 'utf8');
    const okManifest = path.join(okAddonDir, 'addon.manifest.json');
    fs.writeFileSync(
      okManifest,
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-ok-hl',
        version: '1.0.0',
        displayName: 'OK HL',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const outDir = path.join(tmp, 'out-hl');
    fs.mkdirSync(outDir, { recursive: true });
    const dummyOrig = path.join(tmp, 'dummy-user.js');
    fs.writeFileSync(dummyOrig, '// orig\n', 'utf8');
    fs.linkSync(dummyOrig, path.join(outDir, 'demo-ok-hl.user.js'));
    assert.throws(
      () => buildRemote.buildAddonUserscript({ manifestPath: okManifest, targetDir: outDir }),
      /ERR_UNSAFE_OUTPUT_PATH:SYMLINK_OR_HARDLINK/
    );
  } finally {
    cleanupDir(tmp);
  }
});

test('ag-addon & fs-lock-atomic & host-admin-service: nested manifest pack, junction lock, newer owner mtime, and failing build-remote CLI', async () => {
  const tmp = makeTempDir('extenra-cli-lock-admin-');
  try {
    // 1. ag-addon cmdBuildOrPack with nested manifest path under subdir
    const addonRoot = path.join(tmp, 'nested-addon');
    fs.mkdirSync(path.join(addonRoot, 'meta'), { recursive: true });
    fs.mkdirSync(path.join(addonRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(addonRoot, 'src', 'renderer.js'), 'module.exports = function init() {};\n', 'utf8');
    fs.writeFileSync(
      path.join(addonRoot, 'meta', 'addon.manifest.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'demo-nested-pack',
        version: '1.0.0',
        displayName: 'Nested Pack',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
      }),
      'utf8'
    );
    const packRes = cmdBuildOrPack(addonRoot, 'pack', { manifest: 'meta/addon.manifest.json' });
    assert.equal(packRes.ok, true);
    assert.equal(fs.existsSync(path.join(addonRoot, 'dist', 'meta', 'addon.manifest.json')), true);

    // 2. fs-lock-atomic: junction at lockPath -> SYMLINK_REJECTED; newer owner.json mtime prevents premature stale reclaim
    const realDir = path.join(tmp, 'real-dir');
    const juncLock = path.join(tmp, 'junc.lock');
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, juncLock, 'junction');
    const juncRes = acquireExclusiveLockDetailed(juncLock, { staleMs: 1 });
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    const freshOwnerLock = path.join(tmp, 'fresh-owner.lock');
    fs.mkdirSync(freshOwnerLock);
    const oldDirTime = new Date(Date.now() - 120000);
    fs.writeFileSync(path.join(freshOwnerLock, 'owner.json'), JSON.stringify({ token: 'live', pid: process.pid }), 'utf8');
    fs.utimesSync(freshOwnerLock, oldDirTime, oldDirTime);
    const nowTime = new Date();
    fs.utimesSync(path.join(freshOwnerLock, 'owner.json'), nowTime, nowTime);
    const notStale = acquireExclusiveLockDetailed(freshOwnerLock, { staleMs: 60000 });
    assert.equal(notStale.ok, false);
    assert.equal(notStale.code, LOCK_ERROR_CODES.LOCK_BUSY);

    // 3. host-admin-service: failing build-remote subprocess returns closed ERR_BUILD_REMOTE_EXEC_FAILED
    const fakeCli = path.join(tmp, 'fake-cli.js');
    fs.writeFileSync(fakeCli, 'process.exit(1);\n', 'utf8');
    const admin = createHostAdminService({
      addonsDir: path.join(tmp, 'addons'),
      pluginsRootDir: path.join(tmp, 'plugins'),
      trustPolicyPath: path.join(tmp, 'trust.json'),
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      hostPrefsPath: path.join(tmp, 'host-prefs.json'),
      remoteDistDir: path.join(tmp, 'remote-dist'),
      cliEntryPath: fakeCli,
      childProcess: {
        execFile(_cmd, _args, _opts, cb) {
          cb(new Error('spawn failed'), '', 'secret stderr detail');
        },
      },
    });
    const rebuildRes = await admin.rebuildRemoteBundle();
    assert.equal(rebuildRes.ok, false);
    assert.equal(rebuildRes.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
  } finally {
    cleanupDir(tmp);
  }
});

test('js-sink-analyzer: covers bound thisArg, multi-level deep object widening, and numeric operator fallbacks', () => {
  const boundThisRes = analyzeSource(`
    const getter = function(suffix) { return 'inner' + suffix; }.bind({ tag: 'x' }, 'HTML');
    el[getter()] = payload;
  `);
  assert.equal(boundThisRes.ok, false);

  const deepLoopObjRes = analyzeSource(`
    let box = { a: { b: { c: { d: { e: 'inner' } } } } };
    const helper = ((x) => x + 'HTML').bind(null);
    for (let i = 0; i < 3; i += 1) {
      box.self = box;
      box.fn = helper;
    }
    el[box.fn('inner')] = payload;
  `);
  assert.equal(deepLoopObjRes.ok, false);

  const numOpRes = analyzeSource(`
    const a = 2 ** 3;
    const b = 10 << 1;
    el.textContent = String(a + b);
  `);
  assert.equal(numOpRes.ok, true);
});

const { createScopedTrustedTypesGuard } = require('../../src/adapters/remote-web/trusted-types-guard');
const { installAsarAddonHost, rollbackAsarAddonHost } = require('../../src/adapters/electron/asar-patcher');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { validateSafeCssText, scopeCssToOwner } = require('../../src/runtime/renderer/style-manager');

test('build-remote AST verifier & trusted-types-guard & style-manager: enforce forbidden syntax, Trusted Types sinks, and CSS escaping', () => {
  // 1. build-remote verifyRemoteBundleAst forbidden constructs
  const importRes = buildRemote.verifyRemoteBundleAst('import foo from "bar";');
  assert.equal(importRes.ok, false);
  assert.ok(importRes.violations.some((v) => /FORBIDDEN_STATIC_IMPORT|PARSE/.test(v)));

  const withRes = buildRemote.verifyRemoteBundleAst('with (obj) { x = 1; }');
  assert.equal(withRes.ok, false);
  assert.ok(withRes.violations.includes('FORBIDDEN_WITH_STATEMENT'));

  const indirectEvalRes = buildRemote.verifyRemoteBundleAst('(0, eval)("1+1");');
  assert.equal(indirectEvalRes.ok, false);
  assert.ok(indirectEvalRes.violations.includes('FORBIDDEN_INDIRECT_EVAL'));

  const timerConcatRes = buildRemote.verifyRemoteBundleAst('const s = "a" + "b"; const o = { "k": 1 }; setTimeout(s, 10);');
  assert.equal(timerConcatRes.ok, false);

  const innerHtmlRes = buildRemote.verifyRemoteBundleAst('el.innerHTML = payload;');
  assert.equal(innerHtmlRes.ok, false);

  assert.throws(
    () => buildRemote.syncRemoteDistInPlace('\\\\server\\share\\remote', { 'a.js': '1' }),
    /ERR_UNSAFE_OUTPUT_PATH/
  );

  // 2. trusted-types-guard: forbids HTML & Script sinks and blocks cross-origin script URLs
  let createdRules = null;
  const mockWin = {
    location: { origin: 'https://app.example.com', href: 'https://app.example.com/main' },
    trustedTypes: {
      createPolicy(_name, rules) {
        createdRules = rules;
        return rules;
      },
    },
  };
  const guard = createScopedTrustedTypesGuard(mockWin, {
    policyName: 'extenra-test-policy',
    allowedOrigin: 'https://app.example.com',
  });
  assert.ok(guard && createdRules);
  assert.throws(() => createdRules.createHTML('<b>bad</b>'), { code: 'ERR_HTML_SINK_FORBIDDEN' });
  assert.throws(() => createdRules.createScript('alert(1)'), { code: 'ERR_DYNAMIC_SCRIPT_SINK_FORBIDDEN' });
  assert.throws(
    () => createdRules.createScriptURL('https://evil.example/a.js'),
    { code: 'ERR_UNTRUSTED_SCRIPT_URL' }
  );
  assert.equal(
    createdRules.createScriptURL('https://app.example.com/ok.js'),
    'https://app.example.com/ok.js'
  );

  // 3. style-manager: trailing CSS escape and quoted attribute escaping
  const trailingEscape = validateSafeCssText('.a { color: red; }\\');
  assert.equal(trailingEscape.ok, false);
  assert.equal(trailingEscape.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  const scopedQuoted = scopeCssToOwner('.box { color: blue; }', 'plugin"quoted');
  assert.match(scopedQuoted, /plugin\\"quoted/);
});

test('secrets-vault async & asar-patcher & fs-lock-atomic & pack-runtime-release in-process: enforce hardlink/symlink/Ed25519 invariants', async () => {
  const tmp = makeTempDir('extenra-inproc-sec-');
  try {
    // 1. secrets-vault async delete missing + hardlink rejection on async set/delete
    const vaultPath = path.join(tmp, 'vault.json');
    const hlPath = path.join(tmp, 'vault-hl.json');
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const binding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const vault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage });
    const setOk = await vault.setSecretAsync('demo-addon', binding, 'k1', 'v1');
    assert.equal(setOk.ok, true);
    const delMissingAsync = await vault.deleteSecretAsync('demo-addon', binding, 'absent');
    assert.equal(delMissingAsync.ok, true);
    assert.equal(delMissingAsync.deleted, false);

    fs.linkSync(vaultPath, hlPath);
    const hlVault = createSecretsVault({ vaultPath: hlPath, safeStorage: mockSafeStorage });
    const setHlAsync = await hlVault.setSecretAsync('demo-addon', binding, 'k2', 'v2');
    assert.equal(setHlAsync.ok, false);
    assert.equal(setHlAsync.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    const delHlAsync = await hlVault.deleteSecretAsync('demo-addon', binding, 'k1');
    assert.equal(delHlAsync.ok, false);
    assert.equal(delHlAsync.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');

    // 2. asar-patcher rejects junction/symlink app.asar and app.asar.orig fail-closed
    const realTarget = path.join(tmp, 'asar-target');
    const juncAsar = path.join(tmp, 'app.asar');
    const origAsar = path.join(tmp, 'app.asar.orig');
    fs.mkdirSync(realTarget, { recursive: true });
    fs.symlinkSync(realTarget, juncAsar, 'junction');
    const installSym = installAsarAddonHost(
      {
        ASAR_PATH: juncAsar,
        ORIG_ASAR_PATH: origAsar,
        LOADER_SCRIPT_PATH: path.join(tmp, 'loader.js'),
      },
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.equal(installSym.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');

    const rollbackSym = rollbackAsarAddonHost(
      {
        ASAR_PATH: juncAsar,
        ORIG_ASAR_PATH: origAsar,
      },
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.equal(rollbackSym.status, 'ERR_ASAR_SYMLINK_FORBIDDEN');

    // 3. fs-lock-atomic: releaseExclusiveLock with hardlinked & corrupt owner.json refuses foreign release
    const lockPath = path.join(tmp, 'owner-check.lock');
    fs.mkdirSync(lockPath);
    fs.writeFileSync(path.join(lockPath, 'owner.json'), '{bad-json', 'utf8');
    releaseExclusiveLock(lockPath, 'foreign-token');
    assert.equal(fs.existsSync(lockPath), true);
    const origOwner = path.join(tmp, 'orig-owner.json');
    fs.writeFileSync(origOwner, JSON.stringify({ token: 'foreign-token' }), 'utf8');
    fs.unlinkSync(path.join(lockPath, 'owner.json'));
    fs.linkSync(origOwner, path.join(lockPath, 'owner.json'));
    releaseExclusiveLock(lockPath, 'foreign-token');
    assert.equal(fs.existsSync(lockPath), true);
    fs.rmSync(lockPath, { recursive: true, force: true });

    // 4. packRuntimeRelease in-process with Ed25519 privateKeyPem exercises signing & tarball emission directly
    const { privateKey } = crypto.generateKeyPairSync('ed25519');
    const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' });
    const inProcOut = path.join(tmp, 'inproc-release');
    const packed = packRuntimeRelease({ repoRoot: REPO_ROOT, outDir: inProcOut, privateKeyPem });
    assert.equal(packed.ok, true);
    assert.equal(fs.existsSync(path.join(inProcOut, 'SHA256SUMS.txt.sig')), true);
  } finally {
    cleanupDir(tmp);
  }
});

test('host-admin-service: detects mainHook bundle drift and executes directly runnable CLI binaries safely', async () => {
  const tmp = makeTempDir('extenra-admin-mh-');
  try {
    const addonsDir = path.join(tmp, 'addons');
    const pluginsRootDir = path.join(tmp, 'plugins');
    const pluginDir = path.join(pluginsRootDir, 'demo-mh');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'renderer.js'), 'function init() {}\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), 'module.exports = { onReady() {} };\n', 'utf8');
    const manifestObj = {
      schemaVersion: 3,
      pluginId: 'demo-mh',
      version: '1.0.0',
      displayName: 'Demo MainHook',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: { rendererScript: 'renderer.js', mainHookScript: 'main-hook.js' },
    };
    fs.writeFileSync(path.join(addonsDir, 'demo-mh.json'), JSON.stringify(manifestObj), 'utf8');
    const rendererSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(pluginDir, 'renderer.js'))).digest('hex');
    const trustPolicyPath = path.join(tmp, 'trust-policy.json');
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 1,
        approved: {
          'demo-mh': {
            pluginId: 'demo-mh',
            version: '1.0.0',
            rendererSha256: rendererSha,
            mainHookBundleSha256: '0'.repeat(64),
          },
        },
      }),
      'utf8'
    );

    // Direct executable binary on PATH exercises pathRes.directlyExecutable branch (invalid stub fails closed)
    const binDir = path.join(tmp, 'direct-bin');
    fs.mkdirSync(binDir, { recursive: true });
    const directBinName = process.platform === 'win32' ? 'extenra.exe' : 'extenra';
    const directBinPath = path.join(binDir, directBinName);
    fs.writeFileSync(directBinPath, 'stub', 'utf8');
    if (process.platform !== 'win32') {
      fs.chmodSync(directBinPath, 0o755);
    }
    const admin = createHostAdminService({
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath,
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      hostPrefsPath: path.join(tmp, 'host-prefs.json'),
      remoteDistDir: path.join(tmp, 'remote-dist'),
      cliEntryPath: null,
      cliCommandName: 'extenra',
      pathEnv: binDir,
      pathExtEnv: process.platform === 'win32' ? '.EXE' : '',
    });
    assert.equal(admin.isPluginPendingTrustApproval('demo-mh'), true);

    const rb = await admin.rebuildRemoteBundle();
    assert.equal(rb.ok, false);
    assert.equal(rb.reason, 'ERR_BUILD_REMOTE_EXEC_FAILED');
  } finally {
    cleanupDir(tmp);
  }
});

test('js-sink-analyzer: exercises global member constructors, substr boundaries, switch/step budgets, call depth, and class static edges', () => {
  const globalCtorsRes = analyzeSource(`
    const fn = window.Function('return 1');
    const nav = window.navigator;
    const m = new window.Map([['a', 'innerHTML']]);
    const dec = new window.TextDecoder();
    const arr = new window.Uint8Array([105, 110, 110, 101, 114, 72, 84, 77, 76]);
    void (fn && nav && dec && arr);
    el[m.get('a')] = payload;
  `);
  assert.equal(globalCtorsRes.ok, false);

  const substrEdgesRes = analyzeSource(`
    const a = 'xxinnerHTML'.substr(-9);
    const b = 'inner'.substr(99);
    const c = 'inner'.substr(0, -1);
    const d = 'innerHTML'.substr(0, 5);
    const dup = (cond ? 'inner' : 'inner') + 'HTML';
    void (b + c + d + dup);
    el[a] = payload;
  `);
  assert.equal(substrEdgesRes.ok, false);

  const switchAndBudgetRes = analyzeSource(`
    function pickKey(x, unused) {
      switch (x) {
        case 1:
          return 'innerHTML';
        default:
          return 'textContent';
      }
      void unused;
    }
    function manySteps() {
      let c0 = 0; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1;
      c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1;
      c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1; c0 += 1;
      c0 += 1; c0 += 1;
      return c0;
    }
    void manySteps();
    el[pickKey(1)] = payload;
  `);
  assert.equal(switchAndBudgetRes.ok, false);

  const callChainRes = analyzeSource(`
    function c1(x) { return c2(x); }
    function c2(x) { return c3(x); }
    function c3(x) { return c4(x); }
    function c4(x) { return c5(x); }
    function c5(x) { return c6(x); }
    function c6(x) { return c7(x); }
    function c7(x) { return x; }
    class C {
      static [unknownKey] = 'safe';
      static empty = unknownGlobal;
    }
    void C;
    el.textContent = c1('ok');
  `);
  assert.equal(callChainRes.ok, true);
});

test('host-admin-service & secrets-vault TOCTOU & fs-lock-atomic legacy/sentinel & pack-runtime-release tar boundaries', async () => {
  const tmp = makeTempDir('extenra-final-bounds-');
  try {
    // 1. host-admin-service: isPluginPendingTrustApproval mainHookBundleSha256 mismatch + mainHook-only + unsafe .cmd shim
    const addonsDir = path.join(tmp, 'addons');
    const pluginsRootDir = path.join(tmp, 'plugins');
    const pluginDir = path.join(pluginsRootDir, 'demo-mh2');
    const mhOnlyDir = path.join(pluginsRootDir, 'demo-mh-only');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.mkdirSync(mhOnlyDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'renderer.js'), 'function init() {}\n', 'utf8');
    fs.writeFileSync(path.join(pluginDir, 'main-hook.js'), 'module.exports = {};\n', 'utf8');
    fs.writeFileSync(path.join(mhOnlyDir, 'main-hook.js'), 'module.exports = {};\n', 'utf8');
    const rendererSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(pluginDir, 'renderer.js'))).digest('hex');

    fs.writeFileSync(
      path.join(addonsDir, 'demo-mh2.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo-mh2',
        version: '1.0.0',
        displayName: 'MH2',
        trustLevel: 'trusted',
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererScript: 'renderer.js', mainHookScript: 'main-hook.js' },
      }),
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'demo-mh-only.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo-mh-only',
        version: '1.0.0',
        displayName: 'MH Only',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'main-hook.js' },
      }),
      'utf8'
    );

    const admin = createHostAdminService({
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      trustPolicyPath: path.join(tmp, 'trust.json'),
      remotePrefsPath: path.join(tmp, 'remote-prefs.json'),
      hostPrefsPath: path.join(tmp, 'host-prefs.json'),
      remoteDistDir: path.join(tmp, 'remote-dist'),
      readCurrentPolicy: () => ({
        schemaVersion: 1,
        approved: {
          'demo-mh2': {
            pluginId: 'demo-mh2',
            version: '1.0.0',
            rendererSha256: rendererSha,
            mainHookBundleSha256: '0'.repeat(64),
          },
          'demo-mh-only': {
            pluginId: 'demo-mh-only',
            version: '1.0.0',
            mainHookBundleSha256: '0'.repeat(64),
          },
        },
      }),
    });
    assert.equal(admin.isPluginPendingTrustApproval('demo-mh2'), true);
    assert.equal(admin.isPluginPendingTrustApproval('demo-mh-only'), true);

    // Unsafe Windows .cmd shim target containing shell metacharacter is rejected
    const badShimDir = path.join(tmp, 'bad-shim');
    fs.mkdirSync(badShimDir, { recursive: true });
    fs.writeFileSync(path.join(badShimDir, 'extenra.cmd'), '@echo off\r\n"%dp0%\\evil&calc.js"\r\n', 'utf8');
    const badShimRes = resolveBuildRemoteCommand({
      cliEntryPath: null,
      cliCommandName: 'extenra',
      pathEnv: badShimDir,
      pathExtEnv: '.CMD',
      platform: 'win32',
    });
    assert.equal(Boolean(badShimRes && badShimRes.ok && badShimRes.scriptPath), false);

    // 2. secrets-vault: live TOCTOU hardlink planted AFTER cache load rejected on async write & delete
    const vaultPath = path.join(tmp, 'live-vault.json');
    const hlAlias = path.join(tmp, 'live-vault-alias.json');
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const binding = { maxKeys: 8, maxBytes: 4096, allowRead: true };
    const liveVault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage });
    assert.equal((await liveVault.setSecretAsync('demo-addon', binding, 'k1', 'v1')).ok, true);
    // Plant hardlink AFTER liveVault populated cachedVault
    fs.linkSync(vaultPath, hlAlias);
    const toctouSet = await liveVault.setSecretAsync('demo-addon', binding, 'k2', 'v2');
    assert.equal(toctouSet.ok, false);
    assert.equal(toctouSet.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');
    const toctouDel = await liveVault.deleteSecretAsync('demo-addon', binding, 'k1');
    assert.equal(toctouDel.ok, false);
    assert.equal(toctouDel.reason, 'ERR_SECRETS_VAULT_HARDLINK_FORBIDDEN');

    // 3. fs-lock-atomic: hardlinked sentinel, hardlinked legacy file lock, and stale legacy file lock upgrade
    const sentinelLock = path.join(tmp, 'sentinel.lock');
    const sentinelOrig = path.join(tmp, 'sentinel-orig.txt');
    fs.writeFileSync(sentinelOrig, 'x', 'utf8');
    fs.linkSync(sentinelOrig, `${sentinelLock}.target`);
    const sentRes = acquireExclusiveLockDetailed(sentinelLock, 5000);
    assert.equal(sentRes.ok, false);
    assert.equal(sentRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    const legacyHlLock = path.join(tmp, 'legacy-hl.lock');
    fs.linkSync(sentinelOrig, legacyHlLock);
    const hlLockRes = acquireExclusiveLockDetailed(legacyHlLock, 5000);
    assert.equal(hlLockRes.ok, false);
    assert.equal(hlLockRes.code, LOCK_ERROR_CODES.SYMLINK_REJECTED);

    const staleLegacyFile = path.join(tmp, 'stale-legacy.lock');
    fs.writeFileSync(staleLegacyFile, 'old', 'utf8');
    const past = new Date(Date.now() - 120000);
    fs.utimesSync(staleLegacyFile, past, past);
    const upgraded = acquireExclusiveLockDetailed(staleLegacyFile, 2000);
    assert.equal(upgraded.ok, true);
    releaseExclusiveLock(staleLegacyFile, upgraded.token);

    // 4. pack-runtime-release: deterministic tar sort comparator & Windows trailing dot/space name guards
    const gz = buildDeterministicTarGz([
      { name: 'z.txt', content: 'z' },
      { name: 'a.txt', content: 'a' },
    ]);
    assert.ok(Buffer.isBuffer(gz) && gz.length > 0);
    assert.throws(
      () => buildDeterministicTarGz([{ name: 'NUL..', content: 'x' }]),
      /ERR_INVALID_TAR_ENTRY_NAME/
    );
    assert.throws(
      () => buildDeterministicTarGz([{ name: 'CON .txt', content: 'x' }]),
      /ERR_INVALID_TAR_ENTRY_NAME/
    );

    // 5. style-manager: trailing backslash at end of CSS token
    const trailingImportEscape = validateSafeCssText('@import\\');
    assert.equal(trailingImportEscape.ok, false);
    assert.equal(trailingImportEscape.reason, 'ERR_FORBIDDEN_CSS_SYNTAX');
  } finally {
    cleanupDir(tmp);
  }
});

const { cmdInit, cmdCheck } = require('../../packages/sdk/bin/ag-addon');
const { acquireExclusiveLock } = require('../../src/adapters/fs-lock-atomic');

test('js-sink-analyzer: detects destructured global/serviceWorker/location sinks, Map.set mutations, open(javascript:), user fn object/array returns, and array/decoder edges', () => {
  const destructuredSinks = analyzeSource(`
    const { Object: O, document: d, navigator: n, location: l } = window;
    const { serviceWorker: sw } = n;
    const { register } = sw;
    const { assign } = l;
    const { values } = O;
    const { from } = Array;
    void (d && values && from);
    register('sw.js');
    assign('javascript:alert(1)');
  `);
  assert.equal(destructuredSinks.ok, false);
  assert.ok(destructuredSinks.violations.length >= 2);

  const mapMutationAndOpen = analyzeSource(`
    const m = new Map();
    m.set('k', 'innerHTML');
    const plain = {};
    plain.set('k', 'v');
    open('javascript:alert(1)');
    open();
    el[m.get('k')] = payload;
  `);
  assert.equal(mapMutationAndOpen.ok, false);
  assert.ok(mapMutationAndOpen.violations.some((v) => /innerHTML/i.test(v)));
  assert.ok(mapMutationAndOpen.violations.some((v) => /open/i.test(v)));

  const fnRetContainers = analyzeSource(`
    function getParts() { return ['inner', 'HTML']; }
    function getObj() { return { key: 'outerHTML' }; }
    const joined = getParts().join();
    const reduced = ['in', 'ner', 'HTML'].reduce((a, b) => a + b);
    const arrIdx = ['innerHTML'][+0];
    const bitIdx = ['innerHTML'][~(-1)];
    const clsVal = (class { static sink = 'innerHTML'; }).sink;
    void (joined && reduced && arrIdx && bitIdx && clsVal);
    el[getObj().key] = payload;
  `);
  assert.equal(fnRetContainers.ok, false);

  const edgeSafeCalls = analyzeSource(`
    const d1 = new TextDecoder().decode(new Uint8Array([]));
    const d2 = new TextDecoder().decode(new Uint8Array([300]));
    const d3 = new TextDecoder().decode(new Uint8Array([unknownByte]));
    const m1 = ['a'].map();
    const m2 = ['a'].map(unknownMapper);
    const r1 = ['a'].reduce();
    const r2 = ['a'].reduce(unknownReducer);
    el.textContent = String(d1) + String(d2) + String(d3) + String(m1) + String(m2) + String(r1) + String(r2);
  `);
  assert.equal(edgeSafeCalls.ok, true);

  let deepConcat = "'a'";
  for (let i = 0; i < 70; i += 1) {
    deepConcat = `(${deepConcat} + 'b')`;
  }
  const deepConcatRes = analyzeSource(`el[${deepConcat}] = payload;`);
  assert.equal(deepConcatRes.ok, false);
});

test('ag-addon & fs-lock-atomic & net-fetch-broker & build-remote: remaining CLI, lock, abort, and flag boundaries', async () => {
  const tmp = makeTempDir('extenra-last-bounds-');
  try {
    // 1. ag-addon cmdInit error on file blocking dir + cmdCheck on invalid JSON and missing script
    const blockerFile = path.join(tmp, 'file-blocker');
    fs.writeFileSync(blockerFile, 'not-a-dir', 'utf8');
    const initFail = cmdInit(path.join(blockerFile, 'nested'), { pluginId: 'demo-fail' });
    assert.equal(initFail.ok, false);

    const badAddonDir = path.join(tmp, 'bad-json-addon');
    fs.mkdirSync(badAddonDir, { recursive: true });
    fs.writeFileSync(path.join(badAddonDir, 'addon.manifest.json'), '{not-json', 'utf8');
    const checkBadJson = cmdCheck(badAddonDir);
    assert.equal(checkBadJson.ok, false);

    const escapeAddonDir = path.join(tmp, 'escape-addon');
    fs.mkdirSync(escapeAddonDir, { recursive: true });
    fs.writeFileSync(
      path.join(escapeAddonDir, 'addon.manifest.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'demo-esc',
        version: '1.0.0',
        displayName: 'Esc',
        capabilities: ['renderer'],
        entry: { rendererScript: '../outside.js' },
      }),
      'utf8'
    );
    const checkEsc = cmdCheck(escapeAddonDir);
    assert.equal(checkEsc.ok, false);

    // 2. fs-lock-atomic: empty path -> PATH_MISSING, acquireExclusiveLock busy -> null, writeAtomicSync rejects UNC & junction
    const missingPathRes = acquireExclusiveLockDetailed('');
    assert.equal(missingPathRes.ok, false);
    assert.equal(missingPathRes.code, LOCK_ERROR_CODES.PATH_MISSING);

    const lp = path.join(tmp, 'simple.lock');
    const tok = acquireExclusiveLock(lp, 60000);
    assert.ok(typeof tok === 'string' && tok.length > 0);
    assert.equal(acquireExclusiveLock(lp, 60000), null);
    releaseExclusiveLock(lp, null);
    releaseExclusiveLock(lp, tok);

    assert.throws(() => writeAtomicSync('\\\\server\\share\\file.json', '{}'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);

    // 3. net-fetch-broker: null binding -> ERR_NET_NOT_DECLARED, empty abortRequest -> false
    const broker = createNetFetchBroker({});
    assert.equal(broker.abortRequest(''), false);
    const noBinding = await broker.fetchForPlugin(null, 'https://example.com');
    assert.equal(noBinding.ok, false);
    assert.equal(noBinding.reason, 'ERR_NET_NOT_DECLARED');

    // 4. build-remote parseCliArgs edge flags
    const parsedArgs = buildRemote.parseCliArgs([
      '--no-addons',
      '--out-dir',
      path.join(tmp, 'r-out'),
      '--update-base-url',
      'https://example.com/releases',
    ]);
    assert.equal(parsedArgs.noAddons, true);
    assert.equal(parsedArgs.updateBaseUrl, 'https://example.com/releases');
  } finally {
    cleanupDir(tmp);
  }
});

const {
  validateRawUrlSyntax,
  normalizeHostName,
  isPrivateOrReservedIp,
  evaluateNetRequest,
} = require('../../src/core/net-policy');
const { diagnoseAsarState } = require('../../src/adapters/electron/asar-patcher');

test('net-policy & net-fetch-broker DNS abort & origin-guard degraded URL & asar-patcher missing paths', async () => {
  // 1. net-policy: RFC 3068 6to4, RFC 5180 IPv6 bench, ORCHID/ORCHIDv2, double-dot hostname, invalid URLs, credentials
  assert.equal(isPrivateOrReservedIp('192.88.99.1'), true);
  assert.equal(isPrivateOrReservedIp('2001:2::1'), true);
  assert.equal(isPrivateOrReservedIp('2001:10::1'), true);
  assert.equal(isPrivateOrReservedIp('2001:20::1'), true);
  assert.equal(normalizeHostName('a..b.example.com'), '');
  assert.equal(validateRawUrlSyntax('https://').ok, false);
  assert.equal(validateRawUrlSyntax('not-a-scheme').ok, false);
  assert.equal(validateRawUrlSyntax('https://example.com\r\n').ok, false);
  const credEval = evaluateNetRequest('https://user:pass@api.example.com/v1', {
    httpsHosts: ['api.example.com'],
    localLoopback: [],
    allowLoopback: false,
  });
  assert.equal(credEval.ok, false);

  // 2. net-fetch-broker: timeout/abort during async DNS resolution
  const dnsBroker = createNetFetchBroker({
    lookupFn: async () =>
      new Promise((resolve) => {
        const timer = setTimeout(() => resolve([{ address: '93.184.216.34', family: 4 }]), 5000);
        if (typeof timer.unref === 'function') timer.unref();
      }),
  });
  const httpsBinding = {
    pluginId: 'demo-dns-abort',
    trustLevel: 'trusted',
    httpsHosts: ['api.example.com'],
    localLoopback: [],
    allowLoopback: false,
  };
  const dnsTimeoutRes = await dnsBroker.fetchForPlugin(httpsBinding, 'https://api.example.com/data', {
    method: 'GET',
    timeoutMs: 40,
  });
  assert.equal(dnsTimeoutRes.ok, false);
  assert.equal(dnsTimeoutRes.reason, 'ERR_NET_TIMEOUT');

  const ac = new AbortController();
  const dnsAbortPending = dnsBroker.fetchForPlugin(httpsBinding, 'https://api.example.com/data', {
    method: 'GET',
    signal: ac.signal,
    timeoutMs: 2000,
  });
  setTimeout(() => ac.abort(), 30);
  const dnsAbortedRes = await dnsAbortPending;
  assert.equal(dnsAbortedRes.ok, false);
  assert.equal(dnsAbortedRes.reason, 'ERR_NET_ABORTED');

  // 3. origin-guard: degraded runtimes where URL is absent or URL.parse throws or URL.prototype lacks accessor getters
  const originGuardPath = path.join(REPO_ROOT, 'src', 'adapters', 'remote-web', 'origin-guard.js');
  const noUrlGuard = loadFreshWithGlobalOverrides(originGuardPath, { URL: undefined });
  assert.equal(noUrlGuard.normalizeOrigin('https://example.com'), null);

  const OrigUrlForPlain = URL;
  function PlainUrl(raw) {
    const u = new OrigUrlForPlain(raw);
    return {
      protocol: u.protocol,
      hostname: u.hostname,
      origin: u.origin,
      username: u.username,
      password: u.password,
    };
  }
  PlainUrl.parse = (raw) => {
    if (raw.includes('boom')) throw new Error('parse boom');
    return new PlainUrl(raw);
  };
  const plainUrlGuard = loadFreshWithGlobalOverrides(originGuardPath, { URL: PlainUrl });
  assert.equal(plainUrlGuard.normalizeOrigin('https://example.com/ok'), 'https://example.com');
  assert.equal(plainUrlGuard.normalizeOrigin('https://boom.example.com'), null);

  // 4. asar-patcher: missing ASAR_PATH handled gracefully without throwing
  const missInstall = installAsarAddonHost({}, ANTIGRAVITY_HOST_PROFILE);
  assert.equal(missInstall.status, 'SKIPPED_NO_ASAR');
  const missRollback = rollbackAsarAddonHost({}, ANTIGRAVITY_HOST_PROFILE);
  assert.equal(missRollback.status, 'SKIPPED_NO_ASAR');
  const missDiag = diagnoseAsarState({}, ANTIGRAVITY_HOST_PROFILE);
  assert.equal(missDiag.status, 'NO_ASAR');
});

test('sdk test-host: exercises string-shorthand confirm/prompt dialogs and live theme mode sync', async () => {
  const host = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP, themeMode: 'dark' });
  const closedShadowRoots = new WeakMap();
  const origCreateEl = host.doc.createElement.bind(host.doc);
  host.doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (el && typeof el.attachShadow === 'function') {
      const origAttach = el.attachShadow.bind(el);
      el.attachShadow = (init) => {
        const sr = origAttach(init);
        closedShadowRoots.set(el, sr);
        return sr;
      };
    }
    return el;
  };
  let ctxRef = null;
  await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'demo-dialog-theme',
      version: '1.0.0',
      displayName: 'Dialog Theme',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
    },
    (ctx) => {
      ctxRef = ctx;
    }
  );
  assert.ok(ctxRef && ctxRef.ui);
  ctxRef.ui.showToast({ message: 'Theme toast test', kind: 'info', durationMs: 5000 });
  const confirmPromise = ctxRef.ui.confirm('Confirm shorthand?');
  // Trigger document theme class change to exercise live toast & dialog theme-sync observers
  host.doc.documentElement.className = 'light';
  const findDeepButtons = (root) => {
    const out = [];
    const walk = (n) => {
      if (!n) return;
      if (n.tagName === 'BUTTON') out.push(n);
      const sr = n.shadowRoot || closedShadowRoots.get(n);
      if (sr) walk(sr);
      for (const c of n.children || n.childNodes || []) walk(c);
    };
    walk(root);
    return out;
  };
  const okBtn = findDeepButtons(host.doc.body).find((b) => /^(ok|confirm|확인)$/i.test(String(b.textContent || '').trim()));
  assert.ok(okBtn && typeof okBtn.click === 'function', 'confirm dialog must render clickable confirm button inside Shadow DOM');
  okBtn.click();
  const confirmVal = await confirmPromise;
  assert.equal(confirmVal, true);
  host.disposePlugin('demo-dialog-theme');

  // Prompt shorthand cleanly resolves/disposes
  let ctxRef2 = null;
  await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'demo-prompt-shorthand',
      version: '1.0.0',
      displayName: 'Prompt Shorthand',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
    },
    (ctx) => {
      ctxRef2 = ctx;
    }
  );
  const promptPromise = ctxRef2.ui.prompt('Prompt shorthand?');
  host.disposePlugin('demo-prompt-shorthand');
  const promptVal = await promptPromise;
  assert.equal(promptVal, null);
});

const { safeJsonStringify } = require('../../src/core/primordial-json');
const { buildCuratedAllInOneMetaHeader } = require('../../scripts/build-hub');
const {
  validateAllowedGitHubUrl,
  extractTarGzSafe,
} = require('../../src/runtime/main/github-addon-installer');
const { pickLanIpv4Address } = require('../../src/adapters/remote-web/remote-lan-server');

test('primordial-json & build-hub & github-addon-installer & remote-lan-server: serializer, header, archive, and LAN IP boundaries', () => {
  // 1. primordial-json: special escapes, NaN/Infinity, undefined array entries, circular, BigInt, exact maxOutputChars boundary
  assert.equal(safeJsonStringify({ a: '\b\f\n\r\t"\\', b: NaN, c: Infinity, d: undefined, e: [1, undefined, () => {}] }), '{"a":"\\b\\f\\n\\r\\t\\"\\\\","b":null,"c":null,"e":[1,null,null]}');
  assert.equal(safeJsonStringify('\u0001\u001f'), '"\\u0001\\u001f"');
  assert.equal(safeJsonStringify({ a: 1 }, { maxOutputChars: 7 }), '{"a":1}');
  assert.throws(() => safeJsonStringify({ a: 1 }, { maxOutputChars: 6 }), /ERR_JSON_OUTPUT_TOO_LARGE/);
  assert.equal(safeJsonStringify([12345678], { maxOutputChars: 10 }), '[12345678]');
  assert.throws(() => safeJsonStringify([12345678], { maxOutputChars: 9 }), /ERR_JSON_OUTPUT_TOO_LARGE/);
  assert.equal(safeJsonStringify({}, { maxOutputChars: 2 }), '{}');
  assert.throws(() => safeJsonStringify({}, { maxOutputChars: 1 }), /ERR_JSON_OUTPUT_TOO_LARGE/);
  assert.equal(safeJsonStringify([], { maxOutputChars: 2 }), '[]');
  assert.throws(() => safeJsonStringify([], { maxOutputChars: 1 }), /ERR_JSON_OUTPUT_TOO_LARGE/);
  assert.equal(safeJsonStringify([undefined], { maxOutputChars: 6 }), '[null]');
  assert.throws(() => safeJsonStringify([undefined], { maxOutputChars: 5 }), /ERR_JSON_OUTPUT_TOO_LARGE/);
  const circ = {};
  circ.self = circ;
  assert.throws(() => safeJsonStringify(circ), /circular/i);
  assert.throws(() => safeJsonStringify(1n), /BigInt/i);

  // 1b. json-schema-validator: uniqueItems and deepEqual handle circular inputs without RangeError (Ajv parity)
  const { compileSchemaValidator, deepEqual: schemaDeepEqual } = require('../../src/core/json-schema-validator');
  const manifestV4Schema = require('../../schemas/addon-manifest.v4.schema.json');
  const validateV4 = compileSchemaValidator(manifestV4Schema);
  const circArr = [];
  circArr.push(circArr);
  assert.equal(
    validateV4({
      schemaVersion: 4,
      pluginId: 'ab',
      displayName: 'ab',
      version: '1.0.0',
      capabilities: circArr,
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'a.js', format: 'cjs' } },
    }),
    false
  );
  const circObj = { a: 1 };
  circObj.self = circObj;
  assert.equal(
    validateV4({
      schemaVersion: 4,
      pluginId: 'ab',
      displayName: 'ab',
      version: '1.0.0',
      capabilities: [circObj, { a: 2 }],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'a.js', format: 'cjs' } },
    }),
    false
  );
  const circObj2 = { a: 1 };
  circObj2.self = circObj2;
  assert.equal(schemaDeepEqual(circObj, circObj2), true);
  assert.equal(schemaDeepEqual(circObj, { a: 2 }), false);

  // 2. build-hub minimal profile header defaults to package.json version and rejects explicit empty version
  const hubHeader = buildCuratedAllInOneMetaHeader({
    profile: { id: 'min-hub', allowedOrigins: ['https://example.com'] },
    updateBaseUrl: '',
  });
  assert.match(hubHeader, /@updateURL/);
  assert.match(hubHeader, /@match\s+https:\/\/example\.com\/\*/);
  assert.throws(
    () => buildCuratedAllInOneMetaHeader({ profile: { id: 'min-hub', allowedOrigins: ['https://example.com'] }, version: '' }),
    /ERR_INVALID_HOST_PACKAGE_VERSION/
  );

  // 3. github-addon-installer: rejects disallowed host & unsafe tarball paths
  assert.equal(validateAllowedGitHubUrl('https://evil.example/repo.tar.gz').ok, false);
  assert.equal(validateAllowedGitHubUrl('http://github.com/owner/repo').ok, false);
  const tmp = makeTempDir('extenra-gh-tar-');
  try {
    const badGz = buildDeterministicTarGz([{ name: 'a/b.txt', content: 'ok' }]);
    assert.throws(() => extractTarGzSafe(badGz, '\\\\server\\share\\dest'), /ERR_ARCHIVE_UNSAFE_PATH/);
    const fileParent = path.join(tmp, 'file-parent');
    fs.writeFileSync(fileParent, 'x', 'utf8');
    assert.throws(() => extractTarGzSafe(badGz, path.join(fileParent, 'dest')), /ERR_ARCHIVE_UNSAFE_PATH/);
  } finally {
    cleanupDir(tmp);
  }

  // 4. remote-lan-server: pickLanIpv4Address filters link-local/loopback and falls back cleanly
  assert.equal(
    pickLanIpv4Address({
      lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }],
      apipa: [{ family: 'IPv4', internal: false, address: '169.254.1.2' }],
      eth0: [{ family: 'IPv4', internal: false, address: '192.168.1.50' }],
    }),
    '192.168.1.50'
  );
  assert.equal(pickLanIpv4Address({}), '127.0.0.1');
});

test('cross-platform path & lifecycle safety: assertPathTreeNoSymlink canonical alias fallback and loader ENOTDIR lock release', () => {
  const { assertPathTreeNoSymlink } = require('../../src/runtime/main/github-addon-installer');
  const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
  const tmp = makeTempDir('extenra-xplat-');
  const origRealpath = fs.realpathSync;
  const origLstat = fs.lstatSync;
  try {
    // 1. Simulate macOS /var -> /private/var alias where realpathSync(baseDir) differs from path.resolve(baseDir)
    const realRoot = path.join(tmp, 'private-base');
    const aliasBase = path.join(tmp, 'alias-base');
    fs.mkdirSync(path.join(realRoot, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(realRoot, 'sub', 'ok.txt'), 'ok', 'utf8');
    fs.realpathSync = (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(aliasBase)) {
        return realRoot;
      }
      return origRealpath.call(fs, p, ...rest);
    };
    const res = assertPathTreeNoSymlink(aliasBase, path.join(aliasBase, 'sub', 'ok.txt'));
    assert.equal(res.realBase, realRoot);
    assert.equal(res.resolved, path.join(realRoot, 'sub', 'ok.txt'));
    assert.throws(
      () => assertPathTreeNoSymlink(aliasBase, path.join(tmp, 'outside', 'evil.txt')),
      /ERR_PATH_ESCAPES_BASE_DIR/
    );
    fs.realpathSync = origRealpath;

    // 2. Simulate POSIX ENOTDIR from lstatSync(LOADER_SCRIPT_PATH) and verify lock is released cleanly
    const lockPath = path.join(tmp, 'addons.lock');
    const loaderPath = path.join(tmp, 'blocker', 'addon-host-loader.js');
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      if (typeof p === 'string' && path.resolve(p) === path.resolve(loaderPath)) {
        const err = new Error('ENOTDIR: not a directory');
        err.code = 'ENOTDIR';
        throw err;
      }
      return origLstat.call(fs, p, ...rest);
    });
    const port = createElectronHostLifecyclePort({
      transport: { patchAsar: () => ({ ok: true }) },
      distRuntimeDir: path.join(tmp, 'dist-rt'),
      cliEntryPath: null,
    });
    const installRes = port.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: {
        HOST_DATA_DIR: tmp,
        ADDONS_DIR: path.join(tmp, 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(tmp, 'plugins'),
        ADDONS_LOCK_PATH: lockPath,
        LOADER_SCRIPT_PATH: loaderPath,
        RUNTIME_DIR: path.join(tmp, 'runtime'),
        ASAR_PATH: null,
      },
    });
    Reflect.set(fs, 'lstatSync', origLstat);
    assert.equal(installRes.ok, false);
    assert.equal(installRes.phase, 'LOADER_STAGE_FAILED');
    assert.equal(installRes.reason, 'ENOTDIR');
    assert.equal(fs.existsSync(lockPath), false, 'lock must be released after ENOTDIR');
  } finally {
    fs.realpathSync = origRealpath;
    Reflect.set(fs, 'lstatSync', origLstat);
    cleanupDir(tmp);
  }
});

test('cli/main, secrets-vault, remote-bridge-server, github-addon-installer, and settings-bridge enforce NTFS junction, hardlink, 64-bit BigInt inode, and diagnostic invariants', async () => {
  const { createCliApp } = require('../../src/cli/main');
  const { syncInPlacePreservingData } = require('../../src/runtime/main/github-addon-installer');
  const { readSettingsFileSnapshot, writeSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
  const tmp = makeTempDir('extenra-fs-bigint-');
  const origLstat = fs.lstatSync;
  try {
    // 1. src/cli/main.js rejects NTFS junctions, hardlinks, and UNC paths on manifest/profile/pubkey loads
    const realDir = path.join(tmp, 'real');
    const juncDir = path.join(tmp, 'junc');
    fs.mkdirSync(realDir, { recursive: true });
    const manifestPath = path.join(realDir, 'addon.manifest.json');
    const manifestHardlink = path.join(tmp, 'manifest-hl.json');
    const pubkeyPath = path.join(realDir, 'key.pem');
    const pubkeyHardlink = path.join(tmp, 'key-hl.pem');
    const profilePath = path.join(realDir, 'prof.js');
    const profileHardlink = path.join(tmp, 'prof-hl.js');
    const validManifest = {
      schemaVersion: 3,
      pluginId: 'demo-cli-fs',
      displayName: 'Demo',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
    };
    fs.writeFileSync(manifestPath, JSON.stringify(validManifest), 'utf8');
    fs.writeFileSync(pubkeyPath, '-----BEGIN PUBLIC KEY-----\nTEST\n-----END PUBLIC KEY-----\n', 'utf8');
    fs.writeFileSync(profilePath, 'module.exports = { id: "p" };\n', 'utf8');
    fs.symlinkSync(realDir, juncDir, 'junction');
    fs.linkSync(manifestPath, manifestHardlink);
    fs.linkSync(pubkeyPath, pubkeyHardlink);
    fs.linkSync(profilePath, profileHardlink);

    const stubCli = createCliApp({
      hostLifecycle: {
        validateProfile: (p) => p,
        resolveContext: () => ({ hostProfileId: 'stub' }),
        getHostStatus: () => ({ installed: true }),
        diagnoseHost: () => ({ healthy: true }),
        installHost: () => ({ ok: true }),
        rollbackHost: () => ({ ok: true }),
      },
      addonStore: {
        planAddons: () => ({ active: [], disabled: [], rejected: [], slots: {} }),
        validateManifest: () => ({ ok: true }),
        registerManifest: () => ({ ok: true }),
        unregisterManifest: () => ({ ok: true }),
        manageTrustedSources: () => ({ ok: true }),
      },
      defaultProfile: { id: 'stub' },
    });

    const juncRes = stubCli.validateAddonManifestFile(path.join(juncDir, 'addon.manifest.json'));
    assert.equal(juncRes.ok, false);
    assert.equal(juncRes.reason, 'ERR_MANIFEST_SYMLINK_FORBIDDEN');
    const hlRes = stubCli.validateAddonManifestFile(manifestHardlink);
    assert.equal(hlRes.ok, false);
    assert.equal(hlRes.reason, 'ERR_MANIFEST_HARDLINK_FORBIDDEN');
    assert.throws(() => stubCli.loadHostProfileFromFile(path.join(juncDir, 'prof.js')), /ERR_PROFILE_SYMLINK_FORBIDDEN/);
    assert.throws(() => stubCli.loadHostProfileFromFile(profileHardlink), /ERR_PROFILE_SYMLINK_FORBIDDEN/);
    await assert.rejects(
      () => stubCli.runCli(['trust-source', 'add-repo', 'owner/repo', '--pubkey', pubkeyHardlink]),
      /ERR_PUBKEY_HARDLINK_FORBIDDEN/
    );

    // 2. github-addon-installer syncInPlacePreservingData rejects hardlinked target files without overwriting victim
    const stageDir = path.join(tmp, 'stage-plugin');
    const targetDir = path.join(tmp, 'target-plugin');
    const victimFile = path.join(tmp, 'outside-victim.json');
    fs.mkdirSync(stageDir, { recursive: true });
    fs.mkdirSync(targetDir, { recursive: true });
    fs.writeFileSync(path.join(stageDir, 'renderer.js'), '/* NEW_PAYLOAD */\n', 'utf8');
    fs.writeFileSync(victimFile, '{"trusted":true}', 'utf8');
    fs.linkSync(victimFile, path.join(targetDir, 'renderer.js'));
    await assert.rejects(
      () => syncInPlacePreservingData(stageDir, targetDir),
      /ERR_HARDLINK_NOT_ALLOWED/
    );
    assert.equal(fs.readFileSync(victimFile, 'utf8'), '{"trusted":true}', 'external hardlink target must never be overwritten');

    // 3. secrets-vault differentiates 64-bit BigInt inodes 2n**53n vs 2n**53n + 1n (no float64 collision stale cache)
    const realTmp = fs.realpathSync(tmp);
    const vaultPath = path.join(realTmp, 'bigint-vault.json');
    let diskPayload = JSON.stringify({
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins: { 'demo-p': { k: { enc: Buffer.from('v1').toString('base64'), byteLen: 2, updatedAt: '2026-01-01T00:00:00Z' } } },
    });
    fs.writeFileSync(vaultPath, diskPayload, 'utf8');
    const resolvedVaultPath = path.resolve(vaultPath);
    let curIno = 2n ** 53n;
    const mockFsVault = {
      ...fs,
      lstatSync(p, opts) {
        const realSt = origLstat.call(fs, p, opts);
        if (path.resolve(String(p)) === resolvedVaultPath) {
          return {
            isSymbolicLink: () => false,
            isFile: () => true,
            isDirectory: () => false,
            dev: 1n,
            ino: opts && opts.bigint ? curIno : Number(curIno),
            nlink: 1n,
            size: BigInt(Buffer.byteLength(diskPayload, 'utf8')),
            mtimeNs: 1000n,
            ctimeNs: 1000n,
            mtimeMs: 1000,
            ctimeMs: 1000,
          };
        }
        return realSt;
      },
      fstatSync(fd, opts) {
        const realSt = fs.fstatSync(fd, opts);
        return {
          isSymbolicLink: () => false,
          isFile: () => true,
          isDirectory: () => false,
          dev: 1n,
          ino: opts && opts.bigint ? curIno : Number(curIno),
          nlink: 1n,
          size: BigInt(Buffer.byteLength(diskPayload, 'utf8')),
          mtimeNs: 1000n,
          ctimeNs: 1000n,
          mtimeMs: 1000,
          ctimeMs: 1000,
        };
      },
    };
    const mockSafeStorage = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(String(s), 'utf8'),
      decryptString: (b) => Buffer.from(b).toString('utf8'),
    };
    const bigVault = createSecretsVault({ vaultPath, safeStorage: mockSafeStorage, fsImpl: mockFsVault });
    const r1 = bigVault.getSecret('demo-p', { maxKeys: 4, maxBytes: 1024, allowRead: true }, 'k');
    assert.equal(r1.ok, true);
    assert.equal(r1.value, 'v1');
    // Swap file with identical byte size & mtimeNs, differing only by 1 in 64-bit inode (2n**53n + 1n)
    diskPayload = JSON.stringify({
      schemaVersion: 1,
      backend: 'electron-safeStorage',
      plugins: { 'demo-p': { k: { enc: Buffer.from('v2').toString('base64'), byteLen: 2, updatedAt: '2026-01-01T00:00:00Z' } } },
    });
    fs.writeFileSync(vaultPath, diskPayload, 'utf8');
    curIno = 2n ** 53n + 1n;
    const r2 = bigVault.getSecret('demo-p', { maxKeys: 4, maxBytes: 1024, allowRead: true }, 'k');
    assert.equal(r2.ok, true);
    assert.equal(r2.value, 'v2', 'secrets-vault must invalidate cache when 64-bit BigInt inode changes by +1 above 2^53');

    // 4. settings-bridge attaches frozen HostDiagnostic on all low-level read/write early failure branches
    const readBadDir = readSettingsFileSnapshot('', { fileName: 's.json' });
    assert.equal(readBadDir.status, 'error');
    assert.equal(readBadDir.reason, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');
    assert.equal(Object.isFrozen(readBadDir.diagnostic), true);
    assert.equal(readBadDir.diagnostic.code, 'ERR_SETTINGS_DATA_DIR_UNAVAILABLE');

    const readReserved = readSettingsFileSnapshot(tmp, { fileName: 'trust-policy.json' });
    assert.equal(readReserved.status, 'error');
    assert.equal(Object.isFrozen(readReserved.diagnostic), true);
    assert.equal(readReserved.diagnostic.code, 'ERR_SETTINGS_RESERVED_OR_INVALID_FILE');

    const writeBadJson = writeSettingsFileSnapshot(tmp, { fileName: 'ok.json' }, '{bad');
    assert.equal(writeBadJson.ok, false);
    assert.equal(Object.isFrozen(writeBadJson.diagnostic), true);
    assert.equal(writeBadJson.diagnostic.code, 'ERR_SETTINGS_INVALID_JSON');

    const writeEscape = writeSettingsFileSnapshot(tmp, { fileName: '../escape.json' }, '{}');
    assert.equal(writeEscape.ok, false);
    assert.equal(Object.isFrozen(writeEscape.diagnostic), true);
  } finally {
    Reflect.set(fs, 'lstatSync', origLstat);
    cleanupDir(tmp);
  }
});
