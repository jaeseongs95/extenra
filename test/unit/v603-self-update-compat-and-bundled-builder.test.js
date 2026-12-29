'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  http,
  validatePostWriteRpcSpec,
  invokePostWriteRpc,
  patchLoaderShimVersionAndRuntime,
  resolveBuildRemoteCommand,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  HOST_VERSION,
  readPackageVersion,
  makeTmpDir,
  copyTree,
} = require('./v603-self-update-compat-and-bundled-builder.helpers');
veridgerKind('UNIT');

test('TC-V603-01: validatePostWriteRpcSpec derives *BaseUrl getters from *Port only when baseUrlFns and protocol are omitted', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0473', () => {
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
}));

test('TC-V603-02: Real in-app self-update over legacy v6.0.1 loader shim (no baseUrlFns) succeeds against live HTTP ConnectRPC server', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0474', async (t) => {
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
}));

test('TC-V603-04: readPackageVersion falls back to HOST_VERSION when staged runtime has no package.json and rejects invalid custom package.json', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0475', (t) => {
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
}));
