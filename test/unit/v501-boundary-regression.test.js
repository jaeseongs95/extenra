'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  crypto,
  REPO_ROOT,
  isLinearTimeSafeRegex,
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
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
  writeAtomicSync,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
  sanitizeBusPayload,
  validateServicePermissions,
  buildDeterministicTarGz,
  packRuntimeRelease,
  buildRemote,
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
  createTestHost,
  readRemotePreferencesFile,
  readHostPreferencesFile,
  checkAncestorSymlinks,
  createConfigBridge,
  createElectronAddonStorePort,
  LOCK_ERROR_CODES,
  makeTempDir,
  cleanupDir,
  analyzeSource,
  http,
  createSecretsVault,
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
  createNetFetchBroker,
  loadFreshWithGlobalOverrides,
  writeFileScopeSnapshot,
  resolveBuildRemoteCommand,
  createHostAdminService,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  ANTIGRAVITY_HOST_PROFILE,
  validateSafeCssText,
  validateRawUrlSyntax,
  normalizeHostName,
  isPrivateOrReservedIp,
  evaluateNetRequest,
  diagnoseAsarState,
  safeJsonStringify,
  buildCuratedAllInOneMetaHeader,
  validateAllowedGitHubUrl,
  extractTarGzSafe,
  pickLanIpv4Address,
} = require('./v501-boundary-regression.helpers');
veridgerKind('UNIT');

test('js-sink-analyzer: detects obfuscated sinks via bound functions, Map, TextDecoder, ClassExpression, normalize, location, and unconverged call widening', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0245', () => {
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
}));

test('js-sink-analyzer: handles array map/reduce with bound callbacks, direct tags, empty reduce, compound assignments, for-loop scopes, tagged templates, and numeric unary expressions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0246', () => {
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
}));

test('js-sink-analyzer: fails closed on fold overflow, excessive string repeat, deep expression nesting, and object property overflow', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0247', () => {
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
}));

test('fs-safety: rejects unsafe platform paths, trailing dot/space, hardlinks, invalid maxBytes, ancestor symlinks, and handles transient rename retries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0248', async () => {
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
}));

test('fs-lock-atomic: enforces lock busy, unsafe ancestor rejection, stale lock eviction, heartbeat stop, and atomicWriteSync path checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0249', async () => {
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
}));

test('origin-guard: rejects non-string, empty, malformed, excluded-scheme, credentialed URLs and empty allowlists', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0250', () => {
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
}));

test('service-bus-policy: enforces node budget, non-serializable values, and service permission schema validation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0251', () => {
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
}));

test('pack-runtime-release: validates tar entries, rejects unsafe paths, invalid outDir, and hardlinked runtime artifacts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0252', () => {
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
}));

test('build-remote: rejects unsafe userscript headers, unsafe targetDir paths, missing renderer, and AST violations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0253', () => {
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
}));

test('sdk test-host: enforces remote-web port fail-closed guards and trusted loopback checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0254', async () => {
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
}));

test('host-admin-service & config-bridge & electron-addon-store-port: enforce fail-closed preference readers, config guards, and lock contention', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0255', async () => {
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
}));

test('secrets-vault: rejects hardlinked vault file on read and write and reports missing-key delete cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0256', async () => {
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
}));

test('remote-bridge-server: rejects hardlinked/oversized/directory config files and enforces auth failure rate limiting', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0257', async () => {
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
}));

test('net-fetch-broker: enforces request timeout and AbortSignal cancellation on loopback targets', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0258', async () => {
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
}));

test('sdk test-host: rejects invalid settingsBridge payloads, read-only config writes/restores, and checks nested arrays', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0259', async () => {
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
}));

test('config-bridge: exercises postWriteRpcRunner refresh success/failure, unsupported refresh, and backup directory listing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0260', async () => {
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
}));

test('config-bridge: enforces writeScopeForPluginAsync validation codes and sync advisory lock busy rejection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0261', async () => {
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
}));

test('net-fetch-broker: supports mid-flight abortRequest cancellation and redirect deadline timeout', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0262', async () => {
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
}));

test('origin-guard & service-bus-policy: pre-Chrome-126 URL fallback and genuine DOM Node.prototype.nodeType getter detection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0263', () => {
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
}));

test('fs-lock-atomic & build-remote & host-admin-service & remote-bridge-server & js-sink-analyzer: remaining boundary guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0264', async () => {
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
}));

test('sdk test-host: configBridge proto-array rejection, refresh failure/default fallbacks, and stale backup restore', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0265', async () => {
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
}));

test('build-remote: rejects renderer path escape, syntax errors, hardlinked output targets, and handles minimal profile headers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0266', () => {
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
}));

test('js-sink-analyzer: covers bound thisArg, multi-level deep object widening, and numeric operator fallbacks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0267', () => {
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
}));

test('js-sink-analyzer: exercises global member constructors, substr boundaries, switch/step budgets, call depth, and class static edges', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0268', () => {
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
}));

test('host-admin-service & secrets-vault TOCTOU & fs-lock-atomic legacy/sentinel & pack-runtime-release tar boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0269', async () => {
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
}));

test('js-sink-analyzer: detects destructured global/serviceWorker/location sinks, Map.set mutations, open(javascript:), user fn object/array returns, and array/decoder edges', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0270', () => {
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
}));

test('net-policy & net-fetch-broker DNS abort & origin-guard degraded URL & asar-patcher missing paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0271', async () => {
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
}));

test('sdk test-host: exercises string-shorthand confirm/prompt dialogs and live theme mode sync', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0272', async () => {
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
}));

test('primordial-json & build-hub & github-addon-installer & remote-lan-server: serializer, header, archive, and LAN IP boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0273', () => {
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
}));
