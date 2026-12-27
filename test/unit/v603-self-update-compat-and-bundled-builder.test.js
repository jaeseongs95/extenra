'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');

const {
  validatePostWriteRpcSpec,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');
const {
  patchLoaderShimVersionAndRuntime,
} = require('../../src/runtime/main/host-self-updater');
const {
  resolveBuildRemoteCommand,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { HOST_VERSION } = require('../../src/runtime/shared/constants');
const { readPackageVersion } = require('../../scripts/build-remote');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

test('TC-V603-01: validatePostWriteRpcSpec derives *BaseUrl getters from *Port only when baseUrlFns and protocol are omitted', () => {
  // Legacy v6.0.1 shim descriptor: portFns only, no baseUrlFns, no protocol
  const legacySpec = validatePostWriteRpcSpec({
    modules: ['languageServer.js', 'authBootstrap.js'],
    portFns: ['getLsPort', 'getActiveLsPort', 'getLsPort', 'Port', 'customEndpoint'],
    csrfFns: ['getLsCsrfToken', 'getActiveLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
  });
  assert.ok(legacySpec);
  assert.deepEqual(legacySpec.baseUrlGetters, ['getLsBaseUrl', 'getActiveLsBaseUrl']);
  assert.deepEqual(legacySpec.portGetters, ['getLsPort', 'getActiveLsPort', 'getLsPort', 'Port', 'customEndpoint']);

  // Explicit protocol pinned: MUST NOT derive baseUrlGetters implicitly
  const pinnedProtoSpec = validatePostWriteRpcSpec({
    protocol: 'https:',
    modules: ['languageServer.js'],
    portFns: ['getLsPort'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/svc/Refresh',
  });
  assert.ok(pinnedProtoSpec);
  assert.deepEqual(pinnedProtoSpec.baseUrlGetters, []);
  assert.equal(pinnedProtoSpec.protocol, 'https:');

  // Explicit baseUrlFns wins over derivation
  const explicitSpec = validatePostWriteRpcSpec({
    modules: ['languageServer.js'],
    baseUrlFns: ['getCustomUrl'],
    portFns: ['getLsPort'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/svc/Refresh',
  });
  assert.ok(explicitSpec);
  assert.deepEqual(explicitSpec.baseUrlGetters, ['getCustomUrl']);
});

test('TC-V603-02: Real in-app self-update over legacy v6.0.1 loader shim (no baseUrlFns) succeeds against live HTTP ConnectRPC server', async (t) => {
  const tmpDir = makeTmpDir('extenra-v603-selfupd-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. Start a REAL local HTTP loopback server implementing ConnectRPC endpoints
  const seenRequests = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      seenRequests.push({
        url: req.url,
        csrf: req.headers['x-codeium-csrf-token'],
        connectProto: req.headers['connect-protocol-version'],
        body,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url.endsWith('/GetMcpServerStates')) {
        res.end(
          JSON.stringify({
            states: [
              {
                spec: { serverName: 'test_server_mcp' },
                status: 'MCP_SERVER_STATUS_READY',
                tools: [{ name: 'ping' }],
              },
            ],
          })
        );
      } else {
        res.end(JSON.stringify({}));
      }
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  // 2. Build a legacy v6.0.1-style loader shim WITHOUT baseUrlFns and WITH old https://127.0.0.1 windowOrigin
  const legacyProfile = {
    ...ANTIGRAVITY_HOST_PROFILE,
    windowOrigin: 'https://127.0.0.1',
    resolveConfigScopes(paths) {
      const scopes = ANTIGRAVITY_HOST_PROFILE.resolveConfigScopes(paths);
      const mcp = { ...scopes['antigravity:mcp-config'] };
      const oldRpc = { ...mcp.postWriteRpc };
      delete oldRpc.baseUrlFns;
      delete oldRpc.baseUrlGetters;
      mcp.postWriteRpc = oldRpc;
      return { ...scopes, 'antigravity:mcp-config': mcp };
    },
  };
  const oldSha8 = 'a5d1d6d1';
  const runtimeRoot = path.join(tmpDir, 'runtime');
  const distRuntimeSrc = path.resolve(__dirname, '../../dist/runtime');
  const buildManifest = JSON.parse(fs.readFileSync(path.join(distRuntimeSrc, 'build-manifest.json'), 'utf8'));
  const newSha8 = buildManifest.buildSha8;
  const newRuntimeDir = path.join(runtimeRoot, newSha8);
  copyTree(distRuntimeSrc, newRuntimeDir);

  const legacyLoaderSrc = buildHostLoaderScriptSource(
    {
      HOST_DATA_DIR: tmpDir,
      ADDONS_DIR: path.join(tmpDir, 'addons.d'),
      PLUGINS_ROOT_DIR: path.join(tmpDir, 'plugins'),
      CONFIG_JSON_PATH: path.join(tmpDir, 'config.json'),
      TRUST_POLICY_PATH: path.join(tmpDir, 'trust-policy.json'),
      LOADER_SCRIPT_PATH: path.join(tmpDir, 'addon-host-loader.js'),
    },
    legacyProfile,
    { hostVersion: '6.0.1', buildSha8: oldSha8, runtimeEntryDir: path.join(runtimeRoot, oldSha8) }
  );
  assert.equal(legacyLoaderSrc.includes('baseUrlFns'), false, 'Legacy v6.0.1 shim must NOT contain baseUrlFns');

  // 3. Patch the legacy shim using host-self-updater (exact in-app self-update path!)
  const patched = patchLoaderShimVersionAndRuntime(legacyLoaderSrc, {
    nextVersion: HOST_VERSION,
    nextBuildSha8: newSha8,
  });
  assert.equal(patched.ok, true, `patchLoaderShimVersionAndRuntime failed: ${patched.reason}`);
  assert.equal(patched.source.includes('baseUrlFns'), false, 'Patched shim preserves legacy HOST_CFG without baseUrlFns');

  const loaderPath = path.join(tmpDir, 'addon-host-loader.js');
  fs.writeFileSync(loaderPath, patched.source, 'utf8');
  const loadedShim = require(loaderPath);
  t.after(() => {
    delete require.cache[require.resolve(loaderPath)];
  });
  assert.equal(loadedShim.HOST_CFG.hostVersion, HOST_VERSION);
  assert.equal(loadedShim.HOST_CFG.buildSha8, newSha8);

  // 4. Load config-post-write-rpc & config-scope-actions from the STAGED dist/runtime (zero node_modules!)
  const stagedRpcPath = path.join(newRuntimeDir, 'src', 'runtime', 'main', 'config-post-write-rpc.js');
  const stagedActionsPath = path.join(newRuntimeDir, 'src', 'runtime', 'main', 'config-scope-actions.js');
  const stagedRpc = require(stagedRpcPath);
  const stagedActions = require(stagedActionsPath);
  t.after(() => {
    delete require.cache[require.resolve(stagedRpcPath)];
    delete require.cache[require.resolve(stagedActionsPath)];
  });

  // 5. Simulate Antigravity v2.41.1+ languageServer.js exports in require.cache
  const fakeCache = {
    '/app/dist/languageServer.js': {
      exports: {
        getLsPort: () => port,
        getLsBaseUrl: () => `http://127.0.0.1:${port}`,
        getLsCsrfToken: () => 'live-admin-csrf-token',
      },
    },
  };
  const mcpScopeSpec = loadedShim.HOST_CFG.configScopes['antigravity:mcp-config'];
  assert.equal(mcpScopeSpec.postWriteRpc.baseUrlFns, undefined);

  const refreshRes = await stagedRpc.invokePostWriteRpc(mcpScopeSpec.postWriteRpc, {
    requireCache: fakeCache,
    mainFilename: '/app/dist/main.js',
  });
  assert.equal(refreshRes.ok, true, `Expected live HTTP refresh to succeed, got ${refreshRes.reason}`);

  const statesRes = await stagedActions.executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'get-states',
    actionSpec: mcpScopeSpec.scopeActions['get-states'],
    baseRpcSpec: mcpScopeSpec.postWriteRpc,
    payload: {},
    rpcJsonRunner: (spec) =>
      stagedRpc.invokeLoopbackConnectRpcJson(spec, {
        requireCache: fakeCache,
        mainFilename: '/app/dist/main.js',
      }),
  });
  assert.equal(statesRes.ok, true, `Expected live HTTP get-states to succeed, got ${statesRes.reason}`);
  assert.equal(statesRes.servers.test_server_mcp.status, 'MCP_SERVER_STATUS_READY');
  assert.equal(statesRes.servers.test_server_mcp.toolCount, 1);

  assert.equal(seenRequests.length, 2);
  assert.equal(seenRequests[0].csrf, 'live-admin-csrf-token');
  assert.equal(seenRequests[1].url, '/exa.language_server_pb.LanguageServerService/GetMcpServerStates');

  // 6. Fail-closed verification: untrusted derived getLsBaseUrl MUST still be blocked (no SSRF)
  const evilCache = {
    '/app/dist/languageServer.js': {
      exports: {
        getLsPort: () => port,
        getLsBaseUrl: () => 'http://169.254.169.254:80',
        getLsCsrfToken: () => 'tok',
      },
    },
  };
  const blocked = await invokePostWriteRpc(mcpScopeSpec.postWriteRpc, {
    requireCache: evilCache,
    mainFilename: '/app/dist/main.js',
  });
  assert.equal(blocked.hostRefreshed, false);
  assert.equal(blocked.hostRefreshReason, 'ERR_HOST_REFRESH_LS_UNAVAILABLE');
});

test('TC-V603-03: Zero-node_modules staged dist/runtime bundled Remote Web builder overrides stale host-cli.json and builds real v4 addon', async (t) => {
  const tmpDir = makeTmpDir('extenra-v603-bundled-remote-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Copy ONLY dist/runtime into isolated temp dir (ZERO node_modules anywhere in its tree)
  const isolatedRuntime = path.join(tmpDir, 'runtime', 'staged');
  copyTree(path.resolve(__dirname, '../../dist/runtime'), isolatedRuntime);
  const bundledCli = path.join(isolatedRuntime, 'tools', 'build-remote-cli.cjs');
  assert.equal(fs.existsSync(bundledCli), true, 'dist/runtime/tools/build-remote-cli.cjs must exist');

  // Create a real v4 addon with multiple modules + harmless third-party strings
  const addonsDir = path.join(tmpDir, 'addons.d');
  const pluginsRoot = path.join(tmpDir, 'plugins');
  const addonDir = path.join(pluginsRoot, 'bundled-v603');
  const remoteDistDir = path.join(tmpDir, 'remote-dist');
  const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
  const remotePrefsPath = path.join(tmpDir, 'remote-preferences.json');
  const configJsonPath = path.join(tmpDir, 'config.json');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(path.join(addonDir, 'src', 'lib'), { recursive: true });

  const helperSrc = `'use strict';\nexports.getBadgeText = function () { return 'D-0042 Ready'; };\n`;
  const indexSrc = `'use strict';\nconst { getBadgeText } = require('./lib/helper.js');\nexports.activate = function (ctx) { ctx.ui.showToast({ message: getBadgeText() }); };\n`;
  fs.writeFileSync(path.join(addonDir, 'src', 'lib', 'helper.js'), helperSrc, 'utf8');
  fs.writeFileSync(path.join(addonDir, 'src', 'index.js'), indexSrc, 'utf8');

  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'bundled-v603',
    displayName: 'Bundled V603 Test',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    compatibility: {
      surfaces: ['desktop', 'remote-web'],
      hostProfile: 'antigravity-desktop',
      hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
      minHostVersion: '6.0.0',
    },
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
      mainHookScript: null,
    },
    isolation: {
      storageNamespace: 'bundled-v603',
      noTranslate: true,
      i18nSelfManaged: true,
    },
  };
  fs.writeFileSync(path.join(addonsDir, 'bundled-v603.json'), JSON.stringify(manifest), 'utf8');
  fs.writeFileSync(configJsonPath, JSON.stringify({ plugins: { 'bundled-v603': { enabled: true } } }), 'utf8');
  fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
  fs.writeFileSync(
    remotePrefsPath,
    JSON.stringify({ schemaVersion: 1, enabledPlugins: { 'bundled-v603': true } }),
    'utf8'
  );

  // 1. Direct zero-node_modules execution of dist/runtime/tools/build-remote-cli.cjs
  // Strip inherited NODE_V8_COVERAGE for the bundled dist/ artifact (excluded from coverage) so V8 does not instrument 1.5MB of dist/.
  const childEnv = { ...process.env };
  delete childEnv.NODE_V8_COVERAGE;
  const run = spawnSync(
    process.execPath,
    [
      bundledCli,
      '--build-remote',
      '--out-dir',
      remoteDistDir,
      '--addons-dir',
      addonsDir,
      '--plugins-root',
      pluginsRoot,
      '--config-json',
      configJsonPath,
      '--trust-policy',
      trustPolicyPath,
      '--remote-prefs',
      remotePrefsPath,
    ],
    { encoding: 'utf8', timeout: 120000, env: childEnv }
  );
  assert.equal(run.status, 0, `Bundled zero-dep builder failed: stdout=${run.stdout} stderr=${run.stderr}`);
  const summary = JSON.parse(run.stdout.trim());
  assert.equal(summary.ok, true);
  assert.equal(summary.addonCount, 1);
  assert.equal(summary.astViolations, 0);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'antigravity-remote.user.js')), true);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'antigravity-remote-host.lib.js')), true);
  assert.equal(fs.existsSync(path.join(remoteDistDir, 'extension', 'manifest.json')), true);

  // 2. Verify host-admin-service prefers bundledCli over a STALE/FAILING host-cli.json (simulating old v6.0.1 _npx cache)
  const staleCli = path.join(tmpDir, 'stale-v601-npx-cli.js');
  fs.writeFileSync(staleCli, 'process.stderr.write("STALE_V601_CALLED"); process.exit(99);\n', 'utf8');
  const hostCliMetaPath = path.join(tmpDir, 'host-cli.json');
  fs.writeFileSync(
    hostCliMetaPath,
    JSON.stringify({
      schemaVersion: 2,
      cliEntryPath: staleCli,
      nodeExecPath: process.execPath,
      updatedAt: new Date().toISOString(),
    }),
    'utf8'
  );

  const resolvedCmd = resolveBuildRemoteCommand({
    remoteDistDir,
    hostCliMetaPath,
    bundledBuildRemoteCliPath: bundledCli,
  });
  assert.equal(resolvedCmd.runnable, true);
  assert.equal(path.resolve(resolvedCmd.cliEntryPath), path.resolve(bundledCli));

  // Verify execBuildRemoteCli via STAGED host-admin-service (which automatically resolves ../../../tools/build-remote-cli.cjs!)
  // Replace staged tools/build-remote-cli.cjs in the isolated temp copy with a spy CLI that records argv,
  // proving real child_process.execFile invokes staged bundledCli and NEVER stale-v601-npx-cli.js!
  const spyOutPath = path.join(tmpDir, 'spy-invocations.json');
  fs.writeFileSync(
    bundledCli,
    `require('node:fs').writeFileSync(${JSON.stringify(spyOutPath)}, JSON.stringify({ who: 'BUNDLED', argv: process.argv.slice(2) }), 'utf8'); console.log('{"ok":true}');\n`,
    'utf8'
  );
  const stagedAdminPath = path.join(isolatedRuntime, 'src', 'runtime', 'main', 'host-admin-service.js');
  const stagedAdmin = require(stagedAdminPath);
  t.after(() => {
    delete require.cache[require.resolve(stagedAdminPath)];
  });
  const svc = stagedAdmin.createHostAdminService({
    hostVersion: HOST_VERSION,
    buildSha8: 'b17a763d',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir: pluginsRoot,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    hostCliMetaPath,
  });
  const state = await svc.getStateAsync();
  assert.equal(state.remoteBundle.canRebuildInApp, true);
  assert.equal(state.remoteBundle.buildCommand.includes('build-remote-cli.cjs'), true);
  assert.equal(state.remoteBundle.buildCommand.includes('stale-v601-npx-cli.js'), false);

  const rebuildRes = await svc.rebuildRemoteBundle();
  assert.equal(rebuildRes.ok, true);
  const spyRec = JSON.parse(fs.readFileSync(spyOutPath, 'utf8'));
  assert.equal(spyRec.who, 'BUNDLED');
  assert.equal(spyRec.argv[0], '--build-remote');
  assert.equal(spyRec.argv[1], '--out-dir');
  assert.equal(path.resolve(spyRec.argv[2]), path.resolve(remoteDistDir));

  // 3. Explicit cliEntryPath still wins over bundledCli (preserves DI/test overrides)
  const explicitSpyPath = path.join(tmpDir, 'explicit-spy.json');
  const explicitCli = path.join(tmpDir, 'explicit-cli.js');
  fs.writeFileSync(
    explicitCli,
    `require('node:fs').writeFileSync(${JSON.stringify(explicitSpyPath)}, JSON.stringify({ who: 'EXPLICIT', argv: process.argv.slice(2) }), 'utf8'); console.log('{"ok":true}');\n`,
    'utf8'
  );
  const explicitSvc = createHostAdminService({
    hostVersion: HOST_VERSION,
    buildSha8: 'b17a763d',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir: pluginsRoot,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    hostCliMetaPath,
    cliEntryPath: explicitCli,
    bundledBuildRemoteCliPath: bundledCli,
  });
  const expRes = await explicitSvc.rebuildRemoteBundle();
  assert.equal(expRes.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(explicitSpyPath, 'utf8')).who, 'EXPLICIT');
});

test('TC-V603-04: readPackageVersion falls back to HOST_VERSION when staged runtime has no package.json and rejects invalid custom package.json', (t) => {
  const tmpDir = makeTmpDir('extenra-v603-pkgver-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  assert.equal(readPackageVersion(), HOST_VERSION);

  // Staged runtime scripts/build-remote.js has no package.json in its parent dir -> falls back to HOST_VERSION
  const isolatedRuntime = path.join(tmpDir, 'runtime');
  copyTree(path.resolve(__dirname, '../../dist/runtime'), isolatedRuntime);
  const stagedBuildRemotePath = path.join(isolatedRuntime, 'scripts', 'build-remote.js');
  const stagedBuildRemote = require(stagedBuildRemotePath);
  t.after(() => {
    delete require.cache[require.resolve(stagedBuildRemotePath)];
  });
  assert.equal(stagedBuildRemote.readPackageVersion(), HOST_VERSION);

  // Explicit invalid package.json still throws ERR_INVALID_PACKAGE_VERSION
  const badPkg = path.join(tmpDir, 'bad-package.json');
  fs.writeFileSync(badPkg, JSON.stringify({ version: '' }), 'utf8');
  assert.throws(() => stagedBuildRemote.readPackageVersion(badPkg), /ERR_INVALID_PACKAGE_VERSION/);

  // Explicit non-existent custom path still throws ENOENT (fallback is strictly for default staged path)
  assert.throws(() => stagedBuildRemote.readPackageVersion(path.join(tmpDir, 'missing.json')));

  // Invalid/missing bundledBuildRemoteCliPath falls back cleanly without throwing
  const missingRes = resolveBuildRemoteCommand({
    remoteDistDir: path.join(tmpDir, 'rd'),
    bundledBuildRemoteCliPath: path.join(tmpDir, 'missing-builder.cjs'),
    pathEnv: '',
  });
  assert.equal(missingRes.runnable, false);
});
