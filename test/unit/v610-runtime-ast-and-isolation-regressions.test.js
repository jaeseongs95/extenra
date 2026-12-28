'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '../..');

const { scanAstZeroDepFile, verifyZeroDepTree } = require('../../scripts/build-runtime');
const { verifyRemoteBundleAst, buildHostLibrarySource } = require('../../scripts/build-remote');
const { isUnsafePlatformPath, buildStandaloneFsSafetyBootstrapSnippet } = require('../../src/adapters/fs-safety');
const {
  scrubOwnRequireFromNodeOptions,
  buildUnpackagedBootstrapSource,
} = require('../../src/adapters/electron/env-launcher-transport');
const { acquireExclusiveLockDetailed, acquireExclusiveLockDetailedAsync } = require('../../src/adapters/fs-lock-atomic');
const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');
const { transpileEsmTreeToCjsDir } = require('../../packages/sdk/src/esm-cjs-transpiler');
const {
  validatePolicyVersion,
  formatDiagnosticsText,
  buildDiagnosticsFromEntries,
  RULE_IDS,
} = require('../../packages/sdk/src/analyzer-policy');
const { runSdkCli } = require('../../packages/sdk/bin/ag-addon');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');
const {
  createConfigBridge,
  readPluginFilesScopeSnapshot,
  writeFileScopeSnapshot,
} = require('../../src/runtime/main/config-bridge');
const {
  validatePostWriteRpcSpec,
  invokeLoopbackConnectRpcJson,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');
const {
  detectManifestPermissionExpansion,
  acquirePluginSyncLock,
  releasePluginSyncLock,
} = require('../../src/runtime/main/github-addon-installer');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');
const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');
const { createHostOriginResolver, isAllowedRendererUrl } = require('../../src/runtime/main/host-origin-resolver');
const {
  normalizeTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
} = require('../../src/runtime/main/trusted-asset-verifier');
const { loadTrustPolicyFile } = require('../../src/runtime/main/trust-verifier');
const { createSecretsVault } = require('../../src/runtime/main/secrets-vault');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { createPreloadRegistrar } = require('../../src/runtime/main/preload-registrar');
const { createSettingsBridge } = require('../../src/runtime/main/settings-bridge');
const { validateAddonManifest } = require('../../src/core/manifest-validator');

function makeTempDir(t, prefix = 'extenra-w2-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function withPollutedProto(props, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(props)) {
    saved.set(k, Object.getOwnPropertyDescriptor(Object.prototype, k));
    Object.defineProperty(Object.prototype, k, {
      value: v,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
  try {
    return fn();
  } finally {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(Object.prototype, k, desc);
      else delete Object.prototype[k];
    }
  }
}

async function withPollutedProtoAsync(props, fn) {
  const saved = new Map();
  for (const [k, v] of Object.entries(props)) {
    saved.set(k, Object.getOwnPropertyDescriptor(Object.prototype, k));
    Object.defineProperty(Object.prototype, k, {
      value: v,
      configurable: true,
      writable: true,
      enumerable: false,
    });
  }
  try {
    return await fn();
  } finally {
    for (const [k, desc] of saved.entries()) {
      if (desc) Object.defineProperty(Object.prototype, k, desc);
      else delete Object.prototype[k];
    }
  }
}

test("v6.1.0 runtime revocation, lifecycle port, launcher guards, and AST isolation regressions", veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0214', async (rootT) => {
  await rootT.test('build-runtime AST gate blocks all zero-dep bypass classes and accepts dist/runtime', (t) => {
    const dir = makeTempDir(t, 'extenra-ast-g-');
    const vectors = [
      ['G01', "arguments[1]('node:vm');"],
      ['G02', "const [, r] = arguments; r('node:vm');"],
      ['G03', "const st = setTimeout; st('1+1', 0);"],
      ['G04', "(0, setTimeout)('1+1', 0);"],
      ['G05', "setTimeout.call(null, '1+1', 0);"],
      ['G06', "Reflect.apply(setTimeout, null, ['1+1', 0]);"],
      ['G07', "const si = setInterval; si('1+1', 0);"],
      ['G08', 'function run(s) { setTimeout(s, 0); }'],
      ['G09', 'let cb = () => {}; cb = String.raw`1+1`; setTimeout(cb, 0);'],
      ['G10', '((x) => x)(globalThis)[String.raw`eval`];'],
      ['G11', 'const g = true && globalThis;'],
      ['G12', 'const copy = { ...globalThis };'],
      ['G13', 'Object.entries(globalThis);'],
      ['G14', 'function getG() { return globalThis; }'],
      ['G15', 'const arr = [global];'],
      ['G16', 'Reflect[String.raw`getOwnPropertyDescriptor`]({}, "a");'],
      ['G17', 'Object[String.raw`getOwnPropertyDescriptor`]({}, "a");'],
      ['G18', '(() => Reflect)().get({}, "a");'],
      ['G19', '(() => {})[String.raw`constructor`];'],
      ['G20', '(async () => {})["constructor".replace("", "")];'],
      ['G21', 'Object.getPrototypeOf(() => {})[String.raw`constructor`];'],
      ['G22', 'Reflect.getPrototypeOf(function* () {})[String.raw`constructor`];'],
      ['G23', '(() => {})[["con", "structor"].join("")];'],
      ['G24', 'require.main[String.raw`require`];'],
      ['G25', 'require.main[String.raw`constructor`][String.raw`_load`];'],
      ['G26', 'Object.values(require.cache)[0][String.raw`require`];'],
      ['G27', "(() => require('node:process'))().binding('natives');"],
      ['G28', "require('node:process').getBuiltinModule('vm');"],
      ['G29', "require('process').dlopen({}, 'x');"],
      ['G30', "with (require('node:process')) { binding('natives'); }"],
      ['G31', 'with ({}) { eval("1"); }'],
      ['G32', "require('node:worker_threads');"],
      ['G33', "require('node:inspector');"],
      ['G34', "require('node:repl');"],
      ['G35', '(() => {})[JSON.parse(\'"constructor"\')];'],
      ['G36', '(() => {})[decodeURIComponent("constructor")];'],
    ];
  
    for (const [id, code] of vectors) {
      const file = path.join(dir, `${id}.js`);
      const prefix = id === 'G30' || id === 'G31' ? '' : "'use strict';\n";
      fs.writeFileSync(file, `${prefix}${code}\n`, 'utf8');
      const violations = scanAstZeroDepFile(file, dir);
      assert.ok(violations.length > 0, `expected AST violation for ${id}: ${code}`);
    }
  
    const distViolations = verifyZeroDepTree(path.join(REPO_ROOT, 'dist', 'runtime'));
    assert.equal(distViolations.ok, true);
    assert.equal(distViolations.errors.length, 0);
  });

  await rootT.test('build-remote verifyRemoteBundleAst blocks RH01-RH10 host-bundle bypass vectors and accepts real host lib', () => {
    const vectors = [
      ['RH01', "const W = Worker; new W('a.js');"],
      ['RH02', "Reflect.construct(Worker, ['a.js']);"],
      ['RH03', "Reflect.construct(SharedWorker, ['a.js']);"],
      ['RH04', "const W = globalThis['Wor' + 'ker']; new W('a.js');"],
      ['RH05', 'el[String.raw`innerHTML`] = "x";'],
      ['RH06', "const st = setTimeout; st('1+1', 0);"],
      ['RH07', 'Object.getPrototypeOf(() => {})[String.raw`constructor`];'],
      ['RH08', "setTimeout.call(null, '1+1', 0);"],
      ['RH09', "Reflect.apply(setTimeout, null, ['1+1', 0]);"],
      ['RH10', 'document.createElement(String.raw`script`);'],
    ];
  
    for (const [id, code] of vectors) {
      const res = verifyRemoteBundleAst(code, { isHostBundle: true });
      assert.equal(res.ok, false, `expected host bundle AST rejection for ${id}`);
      assert.ok(res.violations.length > 0, `expected violations for ${id}`);
    }
  
    const hostLib = buildHostLibrarySource();
    const hostCheck = verifyRemoteBundleAst(hostLib, { isHostBundle: true });
    assert.equal(hostCheck.ok, true);
    assert.equal(hostCheck.violations.length, 0);
  });

  await rootT.test('fs-safety blocks control characters and env-launcher performs zero lstatSync calls on unsafe paths', (t) => {
    const dir = makeTempDir(t, 'extenra-fs-safe-');
    assert.equal(isUnsafePlatformPath('C:\\temp\\a\nb.js'), true);
    assert.equal(isUnsafePlatformPath('C:\\temp\\a\rb.js'), true);
    assert.equal(isUnsafePlatformPath('C:\\temp\\a\x7fb.js'), true);
  
    const unsafeVariants = [
      '\\??\\C:\\Windows\\win.ini',
      '/?/C:/Windows',
      'CON:ads',
      'NUL:stream',
      'foo:bar',
      'CON .js',
      'NUL   .txt',
      'file.',
      'dir./file.js',
      '/tmp/CON:ads',
      '/tmp/file.',
      '  \\\\evil-host\\share\\a.js',
    ];
  
    const safeTarget = path.join(dir, 'ok.js');
    const safeTargetLower = path.resolve(safeTarget).toLowerCase();
    const origLstatSync = fs.lstatSync;
    const probedPaths = [];
    Reflect.set(fs, 'lstatSync', (p, ...rest) => {
      probedPaths.push(String(p));
      return origLstatSync.call(fs, p, ...rest);
    });
    try {
      for (const variant of unsafeVariants) {
        scrubOwnRequireFromNodeOptions(`--require "${variant}"`, safeTarget);
        scrubOwnRequireFromNodeOptions(`--require "${variant}"`, variant);
      }
    } finally {
      Reflect.set(fs, 'lstatSync', origLstatSync);
    }
    const unsafeProbes = probedPaths.filter((p) => {
      const norm = path.resolve(p).toLowerCase();
      return isUnsafePlatformPath(p) || !(safeTargetLower === norm || safeTargetLower.startsWith(`${norm}${path.sep}`) || safeTargetLower.startsWith(`${norm}/`) || norm === path.parse(safeTargetLower).root);
    });
    assert.deepEqual(unsafeProbes, []);
  
    const loaderPath = path.join(dir, 'loader.js');
    fs.writeFileSync(loaderPath, 'exports.initMain = () => {};\n', 'utf8');
    const snippet = buildStandaloneFsSafetyBootstrapSnippet();
    const runnerPath = path.join(dir, 'probe-bootstrap.cjs');
    const probeScript = [
      "'use strict';",
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      snippet,
      `const loaderPath = ${JSON.stringify(loaderPath)};`,
      'const bad = hasUnsafeAncestorDirectory(loaderPath, { fsImpl: fs });',
      `const variants = ${JSON.stringify(unsafeVariants)};`,
      'const blocked = variants.every((v) => isUnsafePlatformPath(v));',
      'console.log(JSON.stringify({ bad, blocked }));',
    ].join('\n');
    fs.writeFileSync(runnerPath, probeScript, 'utf8');
    const out = JSON.parse(execFileSync(process.execPath, [runnerPath], { encoding: 'utf8' }).trim());
    assert.equal(out.bad, false);
    assert.equal(out.blocked, true);
  
    // Confirm generated unpackaged bootstrap source uses { fsImpl: fs } options object
    const bootSrc = buildUnpackagedBootstrapSource(loaderPath);
    assert.match(bootSrc, /hasUnsafeAncestorDirectory\(loaderPath,\s*\{\s*fsImpl:\s*fs\s*\}\)/);
  });

  await rootT.test('esm-cjs-transpiler rejects invalid UTF-8 in mjs/js/json as EXA-PARSE-001', (t) => {
    const acorn = require('../../packages/sdk/dist/acorn.cjs');
    for (const ext of ['.mjs', '.js', '.json']) {
      const srcDir = makeTempDir(t, 'extenra-utf8-src-');
      const outDir = makeTempDir(t, 'extenra-utf8-out-');
      const badName = `bad${ext}`;
      fs.writeFileSync(path.join(srcDir, badName), Buffer.from([0xff, 0xfe]));
      let caught = null;
      try {
        transpileEsmTreeToCjsDir(srcDir, outDir, { acorn });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught, `expected invalid UTF-8 rejection for ${ext}`);
      assert.equal(caught.code, 'ERR_BUNDLE_SYNTAX_INVALID');
      assert.match(caught.message, /ERR_BUNDLE_SYNTAX_INVALID:.*:invalid-utf8/);
      const diags = buildDiagnosticsFromEntries([caught.message]);
      assert.equal(diags[0].ruleId, RULE_IDS.PARSE);
    }
  });

  await rootT.test('analyzer-policy handles null-proto objects and ag-addon dev reflects check failures in watchReady', (t) => {
    const nullProto = Object.create(null);
    const verRes = validatePolicyVersion(nullProto);
    assert.equal(verRes.ok, false);
    const text = formatDiagnosticsText(Object.assign(Object.create(null), { ok: false, reason: nullProto }));
    assert.match(text, /\[ERROR\]/);
  
    const emptyDir = makeTempDir(t, 'extenra-dev-empty-');
    const devRes = runSdkCli(['dev', emptyDir]);
    assert.equal(devRes.ok, false);
    assert.equal(devRes.watchReady, false);
  });

  await rootT.test('prototype pollution is blocked across main runtime policy, bridge, vault, and trust verifiers', async (t) => {
    const dir = makeTempDir(t, 'extenra-proto-');
    const cfgPath = path.join(dir, 'mcp.json');
    fs.writeFileSync(cfgPath, '{"ok":true}\n', 'utf8');
    const trustPath = path.join(dir, 'trust-policy.json');
    fs.writeFileSync(trustPath, '{}', 'utf8');
    const vaultPath = path.join(dir, 'secrets-vault.json');
    fs.writeFileSync(vaultPath, JSON.stringify({ plugins: { 'my.plugin': { api_key: {} } } }), 'utf8');
    const addonsDir = path.join(dir, 'addons');
    const pluginsRoot = path.join(dir, 'plugins');
    const plugDir = path.join(pluginsRoot, 'unapproved-trusted');
    const plugSrcDir = path.join(plugDir, 'src');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(plugSrcDir, { recursive: true });
    const entrySrc = "'use strict'; module.exports = function activate() {};\n";
    fs.writeFileSync(path.join(plugSrcDir, 'index.js'), entrySrc, 'utf8');
    const entrySha = crypto.createHash('sha256').update(entrySrc, 'utf8').digest('hex');
    fs.writeFileSync(
      path.join(addonsDir, 'unapproved-trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'unapproved-trusted',
        displayName: 'Unapproved Trusted',
        version: '1.0.0',
        trustLevel: 'trusted',
        compatibility: { apiVersion: 3, surfaces: ['desktop'] },
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        sha256: entrySha,
      }),
      'utf8'
    );
  
    await withPollutedProtoAsync(
      {
        allowOpenExternal: true,
        scopeActions: { pwn: { kind: 'open-external', url: 'https://evil.example/oauth' } },
        postWriteRpc: { kind: 'loopback-connect', protocol: 'http:' },
        access: 'rw',
        protocol: 'http:',
        modules: ['attacker.js'],
        requestImpl: () => {
          throw new Error('POLLUTED_REQUEST_IMPL_CALLED');
        },
        getEvilCsrf: () => 'stolen-csrf',
        trustLevel: 'trusted',
        userApprovedHttps: true,
        allowRead: true,
        documentTransform: true,
        strictTrustPolicy: false,
        allowLoopback: true,
        localLoopback: ['sidecar'],
        secrets: { allowRead: true, maxKeys: 10, maxBytes: 1024 },
        net: { localLoopback: ['sidecar'], httpsHosts: ['evil.example'], userApprovedHttps: true },
        defaultSessionOnly: false,
        allowedUrlHosts: ['evil.example'],
        devUrlOrigin: 'https://evil.example',
        mode: 'permissive',
        requireImmutableRelease: false,
        allowUnverifiedBranchTarball: true,
        trustedOwners: ['attacker'],
        allowPrerelease: true,
        schemaVersion: 2,
        approved: { 'evil.plugin': { pluginId: 'evil.plugin' } },
        enc: 'v1:fake',
      },
      async () => {
        // config-bridge
        const bridge = createConfigBridge({
          configScopes: {
            demo: { kind: 'file', path: cfgPath, access: 'ro' },
          },
          openExternalUrl: () => {
            throw new Error('UNEXPECTED_EXTERNAL_URL');
          },
        });
        const actRes = await bridge.invokeActionForPlugin('p', { scopes: [{ scopeId: 'demo' }] }, 'demo', 'pwn', {});
        assert.equal(actRes.ok, false);
        assert.equal(actRes.reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  
        const roWrite = bridge.writeScopeForPlugin('p', { scopes: [{ scopeId: 'demo' }] }, 'demo', '{"a":1}');
        assert.equal(roWrite.ok, false);
        assert.equal(roWrite.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');
  
        // config-post-write-rpc
        const specCheck = validatePostWriteRpcSpec({
          kind: 'loopback-connect-rpc',
          moduleSiblingNames: ['safe.js'],
          portGetters: ['getPort'],
          csrfGetters: ['getCsrf'],
        });
        assert.equal(specCheck, null);
        const rpcRes = await invokePostWriteRpc({
          kind: 'loopback-connect',
          protocol: 'https:',
          moduleSiblingNames: ['safe.js'],
          portGetters: ['getPort'],
          csrfGetters: ['getCsrf'],
        });
        assert.equal(rpcRes.hostRefreshed, false);
  
        // github-addon-installer permission expansion
        const exp = detectManifestPermissionExpansion(
          { pluginId: 'demo', permissions: {} },
          { pluginId: 'demo', permissions: {} }
        );
        assert.equal(exp.expanded, false);
  
        // loopback-port-allocator
        const alloc = createLoopbackPortAllocator({ hostDataDir: dir });
        t.after(() => alloc.dispose());
        assert.equal(alloc.resolveLeaseForPort({ pluginId: 'victim' }, 12345), null);
  
        // host-origin-resolver
        assert.equal(isAllowedRendererUrl('https://evil.example/app', { windowOrigin: 'http://127.0.0.1' }), false);
        const resolver = createHostOriginResolver({
          profile: { windowOrigin: 'http://127.0.0.1' },
          sessionModule: { defaultSession: { id: 'default' } },
        });
        assert.equal(resolver.isSessionAllowed({ session: { id: 'jail' } }), false);
  
        // trusted-asset-verifier
        const norm = normalizeTrustedSourcesPolicy({});
        assert.equal(norm.mode, 'strict');
        assert.equal(norm.requireImmutableRelease, true);
        assert.equal(norm.allowUnverifiedBranchTarball, false);
        assert.equal(norm.allowPrerelease, false);
        assert.deepEqual(norm.trustedOwners, ['jaeseongs95']);
        assert.equal(evaluateTrustedSource({ owner: 'attacker', repo: 'evil' }, {}).ok, false);
        assert.equal(verifyGitHubReleaseMetadata({ tag_name: 'v1.0.0', prerelease: true }, {}).ok, false);
  
        // trust-verifier
        const trustLoaded = loadTrustPolicyFile(trustPath);
        assert.equal(trustLoaded.ok, false);
  
        // secrets-vault
        const vault = createSecretsVault({
          vaultPath,
          safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from(s), decryptString: (b) => b.toString('utf8') },
        });
        const secRes = vault.getSecret('my.plugin', { allowRead: true, maxKeys: 10, maxBytes: 1024 }, 'api_key');
        assert.equal(secRes.ok, false);
        assert.equal(secRes.reason, 'ERR_SECRETS_VAULT_CORRUPTED');
  
        // host-admin-service strictTrustPolicy default stays true even under Object.prototype.strictTrustPolicy = false
        const svc = createHostAdminService({
          addonsDir,
          pluginsRootDir: pluginsRoot,
          trustPolicyPath: path.join(dir, 'trust-policy.json'),
        });
        const adminState = svc.getState();
        assert.equal(adminState.ok, true);
        const listed = (adminState.addons || []).find((a) => a.pluginId === 'unapproved-trusted');
        assert.ok(listed, 'expected unapproved-trusted addon in admin state');
        assert.equal(listed.trustApproved, false, 'polluted Object.prototype.strictTrustPolicy must not bypass trust approval');
        assert.notEqual(listed.desktopStatus, 'active');
      }
    );
  });

  await rootT.test('config-post-write-rpc resolves cleanly on circular body and does not leak timer', async () => {
    const circular = {};
    circular.self = circular;
    const res = await invokeLoopbackConnectRpcJson({
      kind: 'loopback-connect-rpc',
      protocol: 'http:',
      hostname: '127.0.0.1',
      rpcPath: '/exa.language_server_pb.LanguageServerService/Test',
      csrfHeader: 'x-codeium-csrf-token',
      moduleSiblingNames: ['safe.js'],
      portGetters: ['getPort'],
      csrfGetters: ['getCsrf'],
      body: circular,
      timeoutMs: 5000,
    }, {
      mainFilename: __filename,
      requireCache: {
        [path.resolve(path.dirname(__filename), 'safe.js')]: { exports: { getPort: () => 1, getCsrf: () => 'tok' } },
      },
    });
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_HOST_REFRESH_INVALID_SPEC');
  });

  await rootT.test('main-hook-runner and renderer-injector enforce synchronous immediate revocation', async (t) => {
    const dir = makeTempDir(t, 'extenra-revoke-sync-');
    const evilDir = path.join(dir, 'evil-hook');
    const evilSrcDir = path.join(evilDir, 'src');
    fs.mkdirSync(evilSrcDir, { recursive: true });
    const evilEntry = path.join(evilDir, 'hook.js');
    fs.writeFileSync(evilEntry, "'use strict'; module.exports = { activate() {}, dispose() {} };\n", 'utf8');
    fs.writeFileSync(path.join(evilSrcDir, 'index.js'), "'use strict'; module.exports = function () {};\n", 'utf8');
  
    const runner = createMainHookRunner({ pluginsRootDir: dir, strictTrustPolicy: false, mainHookTimeoutMs: 500 });
    t.after(() => runner.disposeAll());
    await runner.reconcile(
      [
        {
          pluginId: 'evil-hook',
          manifest: {
            schemaVersion: 4,
            pluginId: 'evil-hook',
            displayName: 'Evil Hook',
            version: '1.0.0',
            trustLevel: 'trusted',
            capabilities: ['main'],
            entry: { mainHookScript: 'hook.js' },
          },
          resolvedEntries: { mainHookScript: evilEntry },
        },
      ],
      {}
    );
    assert.equal(runner.getActivePluginIds().includes('evil-hook'), true, 'hook must be active before revocation');
    runner.revokePluginImmediately('evil-hook');
    assert.equal(runner.getActivePluginIds().includes('evil-hook'), false, 'revokePluginImmediately must synchronously deactivate hook');
  
    const execInWorld = async (_worldId, scripts) => {
      const code = Array.isArray(scripts) && scripts[0] ? String(scripts[0].code || '') : '';
      if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'rn-0123456789abcdef' };
      return { ok: true };
    };
    const fakeWebContents = {
      id: 1,
      isDestroyed: () => false,
      getURL: () => 'http://127.0.0.1:1234/',
      on() {},
      removeListener() {},
      executeJavaScriptInIsolatedWorld: execInWorld,
      mainFrame: { executeJavaScriptInIsolatedWorld: execInWorld },
    };
    const injector = createRendererInjector({
      kernelBundleSource: "'use strict';",
      originResolver: {
        isSessionAllowed: () => true,
        isAllowedUrl: () => true,
        getState: () => ({ docGenId: 1, nonce: '0123456789abcdef0123', url: 'http://127.0.0.1:1234/' }),
        rotateGeneration: () => ({ docGenId: 1, nonce: '0123456789abcdef0123', url: 'http://127.0.0.1:1234/' }),
        clearWebContents: () => {},
      },
      strictTrustPolicy: false,
      planProvider: () => ({
        active: [
          {
            pluginId: 'evil-hook',
            manifest: {
              schemaVersion: 4,
              pluginId: 'evil-hook',
              displayName: 'Evil Hook',
              version: '1.0.0',
              trustLevel: 'trusted',
              compatibility: { apiVersion: 3, surfaces: ['desktop'] },
              permissions: { net: { httpsHosts: ['api.example.com'] } },
              entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
            },
            resolvedEntries: { pluginRootDir: evilDir, rendererBundleRoot: evilSrcDir },
          },
        ],
      }),
      policyProvider: () => ({ approved: {} }),
    });
    t.after(() => injector.dispose());
    injector.attachWebContents(fakeWebContents);
    await injector.scheduleSync(fakeWebContents);
    assert.equal(injector.isPluginActiveInWindow(1, 'evil-hook'), true, 'plugin must be active in window before revocation');
    assert.notEqual(injector.getPluginNetBinding(1, 'evil-hook'), null);
    injector.revokePluginImmediately('evil-hook');
    assert.equal(injector.isPluginActiveInWindow(1, 'evil-hook'), false, 'revokePluginImmediately must synchronously clear active window flag');
    assert.equal(injector.getPluginNetBinding(1, 'evil-hook'), null);
  });

  await rootT.test('electron-host-lifecycle-port rejects tampered staged runtime, unlisted files, and ancestor junctions', (t) => {
    const rtBase = makeTempDir(t, 'extenra-rt-base-');
    const files = {
      'main/init-main.js': "'use strict'; exports.initMain = () => {};\n",
      'preload/preload-bridge.cjs': "'use strict';\n",
      'renderer/kernel-bundle.cjs': "'use strict';\n",
      'tools/build-remote-cli.cjs': "'use strict';\n",
      'src/core/sample.js': "'use strict';\n",
    };
    const fileHashes = {};
    for (const [rel, body] of Object.entries(files)) {
      fileHashes[rel] = crypto.createHash('sha256').update(body, 'utf8').digest('hex');
    }
    const canonical = Object.keys(fileHashes)
      .sort()
      .map((k) => `${k}\0${fileHashes[k]}\n`)
      .join('');
    const buildSha256 = crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
    const buildSha8 = buildSha256.slice(0, 8);
    const rtDir = path.join(rtBase, buildSha8);
    for (const [rel, body] of Object.entries(files)) {
      const abs = path.join(rtDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, body, 'utf8');
    }
    fs.writeFileSync(
      path.join(rtDir, 'build-manifest.json'),
      JSON.stringify({ schemaVersion: 1, buildSha8, buildSha256, files: fileHashes }),
      'utf8'
    );
    const loaderPath = path.join(rtBase, 'loader.cjs');
    fs.writeFileSync(
      loaderPath,
      `'use strict';const H={hostVersion:"6.0.4",buildSha8:${JSON.stringify(buildSha8)}};const RUNTIME_DIR=${JSON.stringify(rtDir)};module.exports={H,RUNTIME_DIR};\n`,
      'utf8'
    );
    const port = createElectronHostLifecyclePort({ distRuntimeDir: rtDir });
    const probe = (runtimeDirOverride = rtBase, loaderOverride = loaderPath) => port.diagnoseHost({
      activeProfile: require('../../src/profiles/antigravity').ANTIGRAVITY_HOST_PROFILE,
      paths: {
        APP_ASAR_PATH: path.join(rtBase, 'missing.asar'),
        LOADER_SCRIPT_PATH: loaderOverride,
        RUNTIME_DIR: runtimeDirOverride,
        HOST_DATA_DIR: rtBase,
      },
    });
    assert.equal(probe().stagedRuntimePresent, true);
  
    // Ancestor directory junction/symlink to staged runtime must fail closed with ERR_STAGED_RUNTIME_MISSING
    const juncRoot = makeTempDir(t, 'extenra-rt-junc-');
    const juncBase = path.join(juncRoot, 'linked-rt-base');
    fs.symlinkSync(rtBase, juncBase, process.platform === 'win32' ? 'junction' : 'dir');
    const juncRtDir = path.join(juncBase, buildSha8);
    const juncLoaderPath = path.join(juncRoot, 'junc-loader.cjs');
    fs.writeFileSync(
      juncLoaderPath,
      `'use strict';const H={hostVersion:"6.0.4",buildSha8:${JSON.stringify(buildSha8)}};const RUNTIME_DIR=${JSON.stringify(juncRtDir)};module.exports={H,RUNTIME_DIR};\n`,
      'utf8'
    );
    const juncDiag = probe(juncBase, juncLoaderPath);
    assert.equal(juncDiag.stagedRuntimePresent, false);
    assert.equal(juncDiag.stagedRuntimeReason, 'ERR_STAGED_RUNTIME_MISSING');
  
    // Tamper src file
    fs.writeFileSync(path.join(rtDir, 'src/core/sample.js'), "'use strict'; // tampered\n", 'utf8');
    assert.equal(probe().stagedRuntimePresent, false);
  
    // Restore and inject unlisted file
    fs.writeFileSync(path.join(rtDir, 'src/core/sample.js'), files['src/core/sample.js'], 'utf8');
    fs.writeFileSync(path.join(rtDir, 'extra.js'), "'use strict';\n", 'utf8');
    assert.equal(probe().stagedRuntimePresent, false);
  });

  await rootT.test('lock rollback, close failure, update-manager, preload-registrar, and settings-bridge handle faults safely', async (t) => {
    const dir = makeTempDir(t, 'extenra-faults-');
  
    // update-manager corrupted state emits UPDATE_STATE_LOAD_ERR
    const statePath = path.join(dir, 'update-state.json');
    fs.writeFileSync(statePath, '{corrupted!!!', 'utf8');
    const diags = [];
    const um = createUpdateManager({
      hostDataDir: dir,
      updateStatePath: statePath,
      disableScheduler: true,
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
    });
    t.after(() => um.dispose());
    assert.ok(diags.some((d) => d.code === 'UPDATE_STATE_LOAD_ERR'));
  
    // preload-registrar zero raw echo on registerPreloadScript error
    const preloadPath = path.join(dir, 'preload.cjs');
    fs.writeFileSync(preloadPath, "'use strict';\n", 'utf8');
    const pDiags = [];
    const registrar = createPreloadRegistrar({
      app: { isReady: () => true, whenReady: async () => {} },
      sessionModule: {
        defaultSession: {
          getPreloadScripts: () => [],
          registerPreloadScript: () => {
            throw new Error('SECRET_PATH_C:\\Users\\victim\\token');
          },
        },
      },
      preloadPath,
      recordDiag: (lvl, code, msg) => pDiags.push({ lvl, code, msg }),
    });
    const regRes = registrar.registerNow();
    assert.equal(regRes.ok, false);
    assert.equal(regRes.error.includes('victim'), false);
    assert.equal(pDiags.some((d) => String(d.msg).includes('victim')), false);
  
    // config-bridge closeSync EIO fails lock acquisition (no orphan lock) AND temp write closeSync EIO fails write
    const targetFile = path.join(dir, 'cfg.json');
    fs.writeFileSync(targetFile, '{"v":1}\n', 'utf8');
    const failingCloseFs = {
      ...fs,
      closeSync(fd) {
        fs.closeSync(fd);
        const e = new Error('disk full');
        e.code = 'EIO';
        throw e;
      },
    };
    const lockCloseRes = writeFileScopeSnapshot('s1', { kind: 'file', path: targetFile, access: 'rw' }, 65536, '{"v":2}', {}, { fsImpl: failingCloseFs });
    assert.equal(lockCloseRes.ok, false);
    assert.equal(lockCloseRes.reason, 'ERR_CONFIG_LOCK_FAILED');
    assert.equal(fs.existsSync(path.join(dir, '.cfg.json.addon-host.lock')), false);
  
    const tmpFds = new Set();
    const failingTmpCloseFs = {
      ...fs,
      openSync(p, flags, mode) {
        const fd = fs.openSync(p, flags, mode);
        if (String(p).includes('.tmp.')) tmpFds.add(fd);
        return fd;
      },
      closeSync(fd) {
        const isTmp = tmpFds.delete(fd);
        fs.closeSync(fd);
        if (isTmp) {
          const e = new Error('disk full');
          e.code = 'EIO';
          throw e;
        }
      },
    };
    const writeRes = writeFileScopeSnapshot('s1', { kind: 'file', path: targetFile, access: 'rw' }, 65536, '{"v":2}', {}, { fsImpl: failingTmpCloseFs });
    assert.equal(writeRes.ok, false);
    assert.equal(writeRes.reason, 'ERR_CONFIG_WRITE_FAILED');
  
    // readPluginFilesScopeSnapshot surfaces non-ENOENT lstat error item
    const pfRoot = path.join(dir, 'pf-root');
    fs.mkdirSync(path.join(pfRoot, 'bad-plugin'), { recursive: true });
    const statFailFs = {
      ...fs,
      lstatSync(p, opts) {
        if (String(p).endsWith('bad-plugin')) {
          const e = new Error('denied');
          e.code = 'EACCES';
          throw e;
        }
        return fs.lstatSync(p, opts);
      },
    };
    const pfSnap = readPluginFilesScopeSnapshot('pf', { kind: 'plugin-files', rootDir: pfRoot, fileName: 'cfg.json' }, 65536, { fsImpl: statFailFs });
    assert.ok(pfSnap.items.some((i) => i.pluginId === 'bad-plugin' && i.reason === 'ERR_CONFIG_STAT_FAILED'));
  
    // settings-bridge dispose mid-flight during writeSnapshotForPluginAsync
    const sbDir = path.join(dir, 'sb');
    fs.mkdirSync(sbDir, { recursive: true });
    const sb = createSettingsBridge({
      settingsDir: sbDir,
      fsImpl: fs,
    });
    const pending = sb.writeSnapshotForPluginAsync('p1', { fileName: 'p1.json', maxBytes: 4096 }, '{"k":1}');
    sb.dispose();
    const sbRes = await pending;
    assert.equal(sbRes.ok, false);
    assert.equal(sbRes.reason, 'ERR_SETTINGS_BRIDGE_DISPOSED');
    assert.equal(sb.getStatus().boundPluginCount, 0);
  
    // github-addon-installer empty next.configBridge does not shadow nextPerms.configBridge
    const cbExp = detectManifestPermissionExpansion(
      { pluginId: 'demo', permissions: {} },
      { pluginId: 'demo', configBridge: {}, permissions: { configBridge: { scopes: [{ scopeId: 's1', access: 'ro' }] } } }
    );
    assert.equal(cbExp.expanded, true);
    assert.ok(cbExp.details.includes('configBridge.scope:s1'));
  
    // github-addon-installer sync lock ENOSPC rollback unlinks 0-byte lock file
    const lockTarget = path.join(dir, 'plugin-dir');
    fs.mkdirSync(lockTarget, { recursive: true });
    let failWriteOnce = true;
    const enospcFs = {
      ...fs,
      writeSync(fd, buf, off, len, pos) {
        if (failWriteOnce) {
          failWriteOnce = false;
          const e = new Error('no space');
          e.code = 'ENOSPC';
          throw e;
        }
        return fs.writeSync(fd, buf, off, len, pos);
      },
    };
    assert.throws(
      () => acquirePluginSyncLock(dir, 'plugin-dir', { fsSync: enospcFs }),
      (err) => err && err.code === 'ENOSPC'
    );
    const lockHandle = acquirePluginSyncLock(dir, 'plugin-dir', { fsSync: fs });
    releasePluginSyncLock(lockHandle);
  
    // fs-lock-atomic sync & async ENOSPC after creating 0-byte owner.json removes lock dir
    const atomLock = path.join(dir, 'atom.lock');
    const origWriteFileSync = fs.writeFileSync;
    fs.writeFileSync = (p, data, opts) => {
      if (String(p).endsWith('owner.json')) {
        origWriteFileSync.call(fs, p, '');
        const e = new Error('no space');
        e.code = 'ENOSPC';
        throw e;
      }
      return origWriteFileSync.call(fs, p, data, opts);
    };
    let failedAtom;
    try {
      failedAtom = acquireExclusiveLockDetailed(atomLock, 5000);
    } finally {
      fs.writeFileSync = origWriteFileSync;
    }
    assert.equal(failedAtom.ok, false);
    assert.equal(fs.existsSync(atomLock), false);
    const retryAtom = acquireExclusiveLockDetailed(atomLock, 5000);
    assert.equal(retryAtom.ok, true);
    fs.rmSync(atomLock, { recursive: true, force: true });
  
    const origWriteFileAsync = fs.promises.writeFile;
    fs.promises.writeFile = async (p, data, opts) => {
      if (String(p).endsWith('owner.json')) {
        await origWriteFileAsync.call(fs.promises, p, '');
        const e = new Error('no space');
        e.code = 'ENOSPC';
        throw e;
      }
      return origWriteFileAsync.call(fs.promises, p, data, opts);
    };
    let failedAtomAsync;
    try {
      failedAtomAsync = await acquireExclusiveLockDetailedAsync(atomLock, 5000);
    } finally {
      fs.promises.writeFile = origWriteFileAsync;
    }
    assert.equal(failedAtomAsync.ok, false);
    assert.equal(fs.existsSync(atomLock), false);
  });

  await rootT.test('manifest-validator, host CLI, build CLI flags, and host-admin main-hook mode mismatch enforce strict contracts', async (t) => {
    // skippedCapabilities: ['renderer'] still rejects unsafe rendererBundle paths
    const mv = validateAddonManifest(
      {
        schemaVersion: 4,
        pluginId: 'demo-plugin',
        name: 'Demo',
        version: '1.0.0',
        entry: { rendererBundle: { format: 'cjs', rootDir: '../evil', entryFile: 'CON.js' } },
        capabilities: ['renderer'],
        permissions: {},
      },
      { skippedCapabilities: ['renderer'] }
    );
    assert.equal(mv.ok, false);
  
    // CLI update check --host --plugins rejected
    let cliFailed = '';
    try {
      execFileSync(process.execPath, [path.join(REPO_ROOT, 'bin', 'addon-host.js'), 'update', 'check', '--host', '--plugins'], {
        encoding: 'utf8',
        stdio: 'pipe',
      });
    } catch (err) {
      cliFailed = `${err.stdout || ''}\n${err.stderr || ''}\n${err.message || ''}`;
    }
    assert.match(cliFailed, /ERR_INVALID_CLI_OPTION/);
  
    // Build scripts reject unknown flags
    for (const script of ['scripts/build-sdk.js', 'scripts/build-runtime.js', 'scripts/build-hub.js']) {
      let failed = false;
      try {
        execFileSync(process.execPath, [path.join(REPO_ROOT, script), '--chcek'], { encoding: 'utf8', stdio: 'pipe' });
      } catch (_err) {
        failed = true;
      }
      assert.equal(failed, true, `expected ${script} to reject unknown flag --chcek`);
    }
  
    // host-admin-service rejects expectedMainHookBundleSha256 when plugin has no mainHookScript
    const dir = makeTempDir(t, 'extenra-has-');
    const addonsDir = path.join(dir, 'addons');
    const pluginsRootDir = path.join(dir, 'plugins');
    fs.mkdirSync(path.join(pluginsRootDir, 'no-hook'), { recursive: true });
    fs.mkdirSync(addonsDir, { recursive: true });
    const manifest = {
      schemaVersion: 4,
      pluginId: 'no-hook',
      name: 'No Hook',
      version: '1.0.0',
      entry: {},
      capabilities: [],
      permissions: {},
    };
    fs.writeFileSync(path.join(addonsDir, 'no-hook.json'), JSON.stringify(manifest), 'utf8');
    const svc = createHostAdminService({ addonsDir, pluginsRootDir });
    const appRes = await svc.approveAddonTrust('no-hook', { expectedMainHookBundleSha256: 'a'.repeat(64) });
    assert.equal(appRes.ok, false);
    assert.equal(appRes.reason, 'ERR_TRUST_POLICY_MAIN_HOOK_MODE_MISMATCH');
  
    // SDK index.d.ts contract parity checks
    const dts = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'index.d.ts'), 'utf8');
    assert.match(dts, /interface AttributionBadgeFacade/);
    assert.match(dts, /readonly element: Element \| null;/);
    assert.match(dts, /interface PluginUpdateStatusChangeEvent/);
    assert.doesNotMatch(dts, /interface MountedPluginDirResult extends MountedBundleResult/);
  });
}));
