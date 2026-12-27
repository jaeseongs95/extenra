'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');

function extractHostCfgFromShimAst(shimSrc, shimDir = '') {
  const ast = acorn.parse(shimSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const env = new Map();
  const evalNode = (node) => {
    if (!node) return undefined;
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Identifier':
        if (node.name === 'undefined') return undefined;
        if (node.name === '__dirname') return shimDir;
        if (env.has(node.name)) return env.get(node.name);
        throw new Error(`Unexpected identifier in shim AST: ${node.name}`);
      case 'CallExpression':
        if (
          node.callee &&
          node.callee.type === 'MemberExpression' &&
          node.callee.property &&
          (node.callee.property.name === 'join' || node.callee.property.name === 'resolve')
        ) {
          const fn = node.callee.property.name === 'resolve' ? path.resolve : path.join;
          return fn(...node.arguments.map((a) => String(evalNode(a))));
        }
        if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'require') {
          return null;
        }
        throw new Error(`Unexpected call expression in shim AST`);
      case 'UnaryExpression':
        if (node.operator === '!') return !evalNode(node.argument);
        if (node.operator === '-') return -evalNode(node.argument);
        if (node.operator === '+') return +evalNode(node.argument);
        if (node.operator === 'void') {
          evalNode(node.argument);
          return undefined;
        }
        throw new Error(`Unexpected unary op in shim AST: ${node.operator}`);
      case 'BinaryExpression':
        if (node.operator === '+') return evalNode(node.left) + evalNode(node.right);
        throw new Error(`Unexpected binary op in shim AST: ${node.operator}`);
      case 'ArrayExpression':
        return node.elements.map((el) => (el && el.type === 'SpreadElement' ? evalNode(el.argument) : evalNode(el))).flat();
      case 'ObjectExpression': {
        const obj = {};
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') {
            Object.assign(obj, evalNode(prop.argument));
          } else {
            const key = prop.computed
              ? String(evalNode(prop.key))
              : prop.key.type === 'Identifier'
                ? prop.key.name
                : String(prop.key.value);
            obj[key] = evalNode(prop.value);
          }
        }
        return obj;
      }
      default:
        throw new Error(`Unexpected node type in shim AST: ${node.type}`);
    }
  };
  for (const stmt of ast.body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id && decl.id.type === 'Identifier') {
          if (decl.id.name === 'R') continue;
          const val = evalNode(decl.init);
          env.set(decl.id.name, val);
          if (decl.id.name === 'H') return val;
        }
      }
    }
  }
  return env.get('H');
}

const {
  parseLoopbackBaseUrl,
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  deriveSiblingRpcSpec,
  invokePostWriteRpc,
  invokeLoopbackConnectRpcJson,
} = require('../../src/runtime/main/config-post-write-rpc');
const {
  WINDOW_ORIGIN,
  ANTIGRAVITY_HOST_PROFILE,
} = require('../../src/profiles/antigravity');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const {
  reconcilePluginUpdateRecord,
  createUpdateManager,
  DEFAULT_UPDATE_STATE_FILENAME,
} = require('../../src/runtime/main/update-manager');
const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');
const { buildDistRemote } = require('../../scripts/build-remote');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const acorn = require('acorn');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startLoopbackHttpServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((res) => server.close(() => res())),
      });
    });
  });
}

test('TC-V602-01: parseLoopbackBaseUrl and validatePostWriteRpcSpec enforce strict loopback fail-closed boundaries', () => {
  // Valid loopback HTTP/HTTPS base URLs
  assert.deepEqual(parseLoopbackBaseUrl('http://127.0.0.1:63271'), {
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: 63271,
  });
  assert.deepEqual(parseLoopbackBaseUrl('https://127.0.0.1:63270/'), {
    protocol: 'https:',
    hostname: '127.0.0.1',
    port: 63270,
  });
  assert.deepEqual(parseLoopbackBaseUrl('http://localhost:8080'), {
    protocol: 'http:',
    hostname: 'localhost',
    port: 8080,
  });
  assert.deepEqual(parseLoopbackBaseUrl('http://[::1]:63271'), {
    protocol: 'http:',
    hostname: '::1',
    port: 63271,
  });
  assert.deepEqual(parseLoopbackBaseUrl('http://127.0.0.1:80'), {
    protocol: 'http:',
    hostname: '127.0.0.1',
    port: 80,
  });
  assert.deepEqual(parseLoopbackBaseUrl('https://127.0.0.1:443/'), {
    protocol: 'https:',
    hostname: '127.0.0.1',
    port: 443,
  });

  // Invalid / SSRF / credential / path / portless / out-of-range inputs must fail closed
  const badUrls = [
    null,
    undefined,
    123,
    '',
    '   ',
    'not-a-url',
    'ftp://127.0.0.1:21',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'http://169.254.169.254:80',
    'https://evil.example.com:63271',
    'http://192.168.1.10:63271',
    'http://user:pass@127.0.0.1:63271',
    'http://127.0.0.1:63271/prefix',
    'http://127.0.0.1:63271/?x=1',
    'http://127.0.0.1:63271/#frag',
    'http://127.0.0.1',
    'https://127.0.0.1/',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
  ];
  for (const raw of badUrls) {
    assert.equal(parseLoopbackBaseUrl(raw), null, `parseLoopbackBaseUrl must reject: ${String(raw)}`);
  }

  // validatePostWriteRpcSpec with baseUrlFns only, baseUrlGetters alias, and invalid combinations
  const baseValid = {
    modules: ['languageServer.js'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
  };
  const baseUrlOnly = validatePostWriteRpcSpec({ ...baseValid, baseUrlFns: ['getLsBaseUrl', 'getActiveLsBaseUrl'] });
  assert.ok(baseUrlOnly);
  assert.deepEqual(baseUrlOnly.baseUrlGetters, ['getLsBaseUrl', 'getActiveLsBaseUrl']);
  assert.deepEqual(baseUrlOnly.portGetters, []);

  const aliasSpec = validatePostWriteRpcSpec({
    ...baseValid,
    baseUrlGetters: ['getLsBaseUrl'],
    portGetters: ['getLsPort'],
    hostname: '[::1]',
  });
  assert.ok(aliasSpec);
  assert.equal(aliasSpec.hostname, '::1');
  assert.deepEqual(aliasSpec.baseUrlGetters, ['getLsBaseUrl']);
  assert.deepEqual(aliasSpec.portGetters, ['getLsPort']);

  assert.equal(validatePostWriteRpcSpec({ ...baseValid }), null);
  assert.equal(validatePostWriteRpcSpec({ ...baseValid, baseUrlFns: [] }), null);
  assert.equal(validatePostWriteRpcSpec({ ...baseValid, baseUrlFns: [42] }), null);
  assert.equal(validatePostWriteRpcSpec({ ...baseValid, baseUrlFns: null, portFns: ['getLsPort'] }), null);
  assert.equal(validatePostWriteRpcSpec({ ...baseValid, baseUrlFns: ['getLsBaseUrl'], portFns: [] }), null);
});

test('TC-V602-02: invokePostWriteRpc dynamically follows HTTP/HTTPS baseUrlFns, preserves fallback, and fails closed on untrusted URLs', async () => {
  const seenRequests = [];
  const srv = await startLoopbackHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seenRequests.push({
        url: req.url,
        csrf: req.headers['x-codeium-csrf-token'],
        body: Buffer.concat(chunks).toString('utf8'),
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ states: [{ name: 'prod_server_mcp', status: 'CONNECTED' }] }));
    });
  });

  try {
    const mainFile = path.join(os.tmpdir(), 'agy-v241', 'dist', 'main.js');
    const siblingFile = path.join(os.tmpdir(), 'agy-v241', 'dist', 'languageServer.js');

    // Spec omits protocol (defaults to https:), matching Antigravity v2.41.1+ HTTP LS via getLsBaseUrl()
    const spec = {
      modules: ['languageServer.js'],
      baseUrlFns: ['getLsBaseUrl', 'getActiveLsBaseUrl'],
      portFns: ['getLsPort', 'getActiveLsPort'],
      csrfFns: ['getLsCsrfToken'],
      csrfHeader: 'x-codeium-csrf-token',
      rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
      body: { shallow: false },
    };

    const httpLsCache = {
      [siblingFile]: {
        exports: {
          getLsBaseUrl: () => `http://127.0.0.1:${srv.port}`,
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-v241-token',
        },
      },
    };

    const resolvedNoMain = resolveCachedHostModule(validatePostWriteRpcSpec(spec), httpLsCache, '');
    assert.ok(resolvedNoMain && typeof resolvedNoMain.baseUrlFn === 'function');

    // 1. Direct refresh over HTTP despite default spec.protocol === 'https:'
    const refreshRes = await invokePostWriteRpc(spec, { requireCache: httpLsCache, mainFilename: mainFile });
    assert.equal(refreshRes.ok, true);
    assert.equal(refreshRes.hostRefreshed, true);
    assert.equal(seenRequests[0].url, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
    assert.equal(seenRequests[0].csrf, 'csrf-v241-token');

    // 2. Sibling scope-action RPC (GetMcpServerStates) inherits baseUrlFns and returns JSON over HTTP
    const statesSpec = deriveSiblingRpcSpec(spec, 'GetMcpServerStates', {});
    assert.ok(statesSpec && Array.isArray(statesSpec.baseUrlFns));
    const statesRes = await invokeLoopbackConnectRpcJson(statesSpec, { requireCache: httpLsCache, mainFilename: mainFile });
    assert.equal(statesRes.ok, true);
    assert.equal(statesRes.data.states[0].name, 'prod_server_mcp');

    // 3. Empty/null getLsBaseUrl falls back cleanly to portFns + spec.protocol
    const fallbackHttpSpec = { ...spec, protocol: 'http:' };
    const nullBaseUrlCache = {
      [siblingFile]: {
        exports: {
          getLsBaseUrl: () => '',
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-fallback',
        },
      },
    };
    const fbRes = await invokePostWriteRpc(fallbackHttpSpec, { requireCache: nullBaseUrlCache, mainFilename: mainFile });
    assert.equal(fbRes.ok, true);
    assert.equal(seenRequests[2].csrf, 'csrf-fallback');

    // 4. SSRF fail-closed: untrusted non-loopback baseUrl must NEVER fall back to portFn
    const reqCountBeforeSsrf = seenRequests.length;
    const ssrfCache = {
      [siblingFile]: {
        exports: {
          getLsBaseUrl: () => 'https://evil.example.com:63271',
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-ssrf',
        },
      },
    };
    const ssrfRes = await invokePostWriteRpc(fallbackHttpSpec, { requireCache: ssrfCache, mainFilename: mainFile });
    assert.equal(ssrfRes.ok, false);
    assert.equal(ssrfRes.hostRefreshReason, 'ERR_HOST_REFRESH_LS_UNAVAILABLE');
    assert.equal(seenRequests.length, reqCountBeforeSsrf);

    // 5. Non-string or throwing baseUrlFn fails closed without touching portFn
    const nonStringCache = {
      [siblingFile]: {
        exports: {
          getLsBaseUrl: () => 63271,
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-bad',
        },
      },
    };
    const nonStringRes = await invokePostWriteRpc(fallbackHttpSpec, { requireCache: nonStringCache, mainFilename: mainFile });
    assert.equal(nonStringRes.ok, false);
    assert.equal(nonStringRes.hostRefreshReason, 'ERR_HOST_REFRESH_LS_UNAVAILABLE');

    const throwingBaseUrlCache = {
      [siblingFile]: {
        exports: {
          getLsBaseUrl: () => {
            throw new Error('ls getter failed');
          },
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-throw',
        },
      },
    };
    const throwRes = await invokePostWriteRpc(fallbackHttpSpec, { requireCache: throwingBaseUrlCache, mainFilename: mainFile });
    assert.equal(throwRes.ok, false);
    assert.equal(throwRes.hostRefreshReason, 'ERR_HOST_REFRESH_LS_UNAVAILABLE');

    // 6. baseUrlFns-only spec with IPv6 HTTPS base URL passes normalized ::1 hostname and rejectUnauthorized: false
    const capturedOpts = [];
    const baseUrlOnlySpec = {
      modules: ['languageServer.js'],
      baseUrlFns: ['getActiveLsBaseUrl'],
      csrfFns: ['getLsCsrfToken'],
      csrfHeader: 'x-codeium-csrf-token',
      rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
    };
    const ipv6HttpsCache = {
      [siblingFile]: {
        exports: {
          getActiveLsBaseUrl: () => 'https://[::1]:9443',
          getLsCsrfToken: () => 'csrf-v6',
        },
      },
    };
    const fakeReqImpl = (opts, cb) => {
      capturedOpts.push(opts);
      const req = new EventEmitter();
      req.end = () => {
        const res = new EventEmitter();
        res.statusCode = 200;
        res.complete = true;
        cb(res);
        res.emit('end');
      };
      req.destroy = () => {};
      return req;
    };
    const v6Res = await invokePostWriteRpc(baseUrlOnlySpec, {
      requireCache: ipv6HttpsCache,
      mainFilename: mainFile,
      requestImpl: fakeReqImpl,
    });
    assert.equal(v6Res.ok, true);
    assert.equal(capturedOpts[0].hostname, '::1');
    assert.equal(capturedOpts[0].port, 9443);
    assert.equal(capturedOpts[0].rejectUnauthorized, false);

    // 7. baseUrlFns-only spec with empty baseUrl returns ERR_HOST_REFRESH_LS_UNAVAILABLE (no portFn)
    const emptyOnlyCache = {
      [siblingFile]: {
        exports: {
          getActiveLsBaseUrl: () => null,
          getLsCsrfToken: () => 'csrf-empty',
        },
      },
    };
    const emptyOnlyRes = await invokePostWriteRpc(baseUrlOnlySpec, {
      requireCache: emptyOnlyCache,
      mainFilename: mainFile,
      requestImpl: fakeReqImpl,
    });
    assert.equal(emptyOnlyRes.ok, false);
    assert.equal(emptyOnlyRes.hostRefreshReason, 'ERR_HOST_REFRESH_LS_UNAVAILABLE');
  } finally {
    await srv.close();
  }
});

test('TC-V602-03: ANTIGRAVITY_HOST_PROFILE aligns WINDOW_ORIGIN to http://127.0.0.1 and serializes postWriteRpc.baseUrlFns', () => {
  assert.equal(WINDOW_ORIGIN, 'http://127.0.0.1');
  assert.equal(ANTIGRAVITY_HOST_PROFILE.windowOrigin, 'http://127.0.0.1');
  assert.ok(ANTIGRAVITY_HOST_PROFILE.allowedUrlProtocols.includes('http:'));
  assert.ok(ANTIGRAVITY_HOST_PROFILE.allowedUrlProtocols.includes('https:'));

  const scopes = ANTIGRAVITY_HOST_PROFILE.resolveConfigScopes({});
  const mcpRpc = scopes['antigravity:mcp-config'].postWriteRpc;
  const validated = validatePostWriteRpcSpec(mcpRpc);
  assert.ok(validated);
  assert.deepEqual(validated.baseUrlGetters, ['getLsBaseUrl', 'getActiveLsBaseUrl']);
  assert.deepEqual(validated.portGetters, ['getLsPort', 'getActiveLsPort']);

  const tmpDir = makeTempDir('extenra-v602-shim-');
  try {
    const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ USERPROFILE: tmpDir, LOCALAPPDATA: tmpDir });
    const shimSrc = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '6.0.2',
      buildSha8: '01234567',
      runtimeEntryDir: path.join(paths.RUNTIME_DIR, '01234567'),
    });
    const hostCfg = extractHostCfgFromShimAst(shimSrc, path.dirname(paths.LOADER_SCRIPT_PATH));
    const shimRpc = hostCfg.configScopes['antigravity:mcp-config'].postWriteRpc;
    assert.deepEqual(Array.from(shimRpc.baseUrlFns), ['getLsBaseUrl', 'getActiveLsBaseUrl']);
    assert.deepEqual(Array.from(shimRpc.portFns), ['getLsPort', 'getActiveLsPort']);
    assert.equal(hostCfg.profile.windowOrigin, 'http://127.0.0.1');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V602-04: reconcilePluginUpdateRecord enforces SemVer monotonicity across stale downgrade, equal, upgrade, and invalid caches', () => {
  // 1. Stale downgrade cache (installed 6.0.0 vs cached latest 5.0.1) -> cleared completely
  const downgraded = reconcilePluginUpdateRecord(
    {
      ok: true,
      pluginId: 'antigravity-statusbar',
      currentVersion: '5.0.0',
      latestVersion: '5.0.1',
      updateAvailable: true,
      releaseTag: 'v5.0.1',
      releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v5.0.1',
      publishedAt: '2026-12-10T00:00:00Z',
    },
    '6.0.0'
  );
  assert.equal(downgraded.changed, true);
  assert.equal(downgraded.record.updateAvailable, false);
  assert.equal(downgraded.record.currentVersion, '6.0.0');
  assert.equal(downgraded.record.latestVersion, '6.0.0');
  assert.equal(downgraded.record.releaseTag, null);
  assert.equal(downgraded.record.releaseUrl, null);
  assert.equal(downgraded.record.publishedAt, null);

  // 2. Installed now equals cached latest -> updateAvailable cleared, release metadata preserved
  const equalRes = reconcilePluginUpdateRecord(
    {
      currentVersion: '5.0.0',
      latestVersion: '6.0.0',
      updateAvailable: true,
      releaseTag: 'v6.0.0',
      releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v6.0.0',
    },
    '6.0.0'
  );
  assert.equal(equalRes.changed, true);
  assert.equal(equalRes.record.updateAvailable, false);
  assert.equal(equalRes.record.currentVersion, '6.0.0');
  assert.equal(equalRes.record.latestVersion, '6.0.0');
  assert.equal(equalRes.record.releaseTag, 'v6.0.0');

  // 3. Already reconciled equal record -> changed: false
  const alreadyClean = reconcilePluginUpdateRecord(equalRes.record, '6.0.0');
  assert.equal(alreadyClean.changed, false);

  // 4. Genuine newer version available -> preserves updateAvailable: true and syncs currentVersion
  const upgradeRes = reconcilePluginUpdateRecord(
    { currentVersion: '5.0.0', latestVersion: '6.1.0', updateAvailable: true, releaseTag: 'v6.1.0' },
    '6.0.0'
  );
  assert.equal(upgradeRes.changed, true);
  assert.equal(upgradeRes.record.updateAvailable, true);
  assert.equal(upgradeRes.record.currentVersion, '6.0.0');
  assert.equal(upgradeRes.record.latestVersion, '6.1.0');
  assert.equal(reconcilePluginUpdateRecord(upgradeRes.record, '6.0.0').changed, false);

  // 5. Invalid/unparseable cached latestVersion -> fail-closed updateAvailable: false
  const badSemver = reconcilePluginUpdateRecord(
    { currentVersion: '5.0.0', latestVersion: 'not-semver', updateAvailable: true },
    '6.0.0'
  );
  assert.equal(badSemver.changed, true);
  assert.equal(badSemver.record.updateAvailable, false);

  // 6. Null / non-object / empty installedVersion guards
  assert.deepEqual(reconcilePluginUpdateRecord(null, '6.0.0'), { record: null, changed: false });
  assert.deepEqual(reconcilePluginUpdateRecord([], '6.0.0'), { record: null, changed: false });
  const rawRec = { currentVersion: '5.0.0', latestVersion: '5.0.1', updateAvailable: true };
  assert.deepEqual(reconcilePluginUpdateRecord(rawRec, ''), { record: rawRec, changed: false });
});

test('TC-V602-05: createUpdateManager and createHostAdminService reconcile stale plugin caches on startup, source record, self-status, and admin state', async () => {
  const tmpDir = makeTempDir('extenra-v602-upd-');
  const addonsDir = path.join(tmpDir, 'addons.d');
  const pluginsRootDir = path.join(tmpDir, 'plugins');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });

  try {
    const updateStatePath = path.join(tmpDir, DEFAULT_UPDATE_STATE_FILENAME);
    const staleState = {
      schemaVersion: 1,
      lastCheckedAt: '2026-12-16T05:00:00.000Z',
      host: null,
      plugins: {
        'antigravity-statusbar': {
          ok: true,
          pluginId: 'antigravity-statusbar',
          currentVersion: '5.0.0',
          latestVersion: '5.0.1',
          updateAvailable: true,
          releaseTag: 'v5.0.1',
          releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v5.0.1',
          publishedAt: '2026-12-10T00:00:00Z',
          source: 'jaeseongs95/antigravity-statusbar',
          boundBy: 'user',
          trustedSource: true,
          reason: null,
          checkedAt: '2026-12-16T05:00:00.000Z',
        },
        'demo-other': {
          ok: true,
          pluginId: 'demo-other',
          currentVersion: '1.0.0',
          latestVersion: '1.2.0',
          updateAvailable: true,
          releaseTag: 'v1.2.0',
          releaseUrl: 'https://github.com/jaeseongs95/demo-other/releases/tag/v1.2.0',
          source: 'jaeseongs95/demo-other',
          boundBy: 'user',
          trustedSource: true,
          reason: null,
          checkedAt: '2026-12-16T05:00:00.000Z',
        },
      },
      pendingHostRestart: null,
    };
    fs.writeFileSync(updateStatePath, JSON.stringify(staleState, null, 2), 'utf8');

    let liveVersion = '6.0.0';
    let demoOtherVersion = '1.0.0';
    const makeManifest = (pluginId, version) => ({
      schemaVersion: 4,
      apiVersion: 3,
      pluginId,
      displayName: pluginId,
      version,
      trustLevel: 'restricted',
      compatibility: { surfaces: ['desktop'], hostProfile: 'antigravity-desktop', minHostVersion: '6.0.0' },
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'runtime', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
      update: { github: `jaeseongs95/${pluginId}` },
    });

    const loadRawManifests = () => [
      { source: path.join(addonsDir, 'antigravity-statusbar.json'), manifest: makeManifest('antigravity-statusbar', liveVersion) },
      { source: path.join(addonsDir, 'demo-other.json'), manifest: makeManifest('demo-other', demoOtherVersion) },
    ];

    // 1. Startup reconciliation clears stale 5.0.1 downgrade cache immediately while preserving real 1.2.0 upgrade
    const mgr = createUpdateManager({
      hostVersion: '6.0.2',
      hostDataDir: tmpDir,
      addonsDir,
      pluginsRootDir,
      loadRawManifests,
      loadRawManifestsAsync: async () => loadRawManifests(),
      disableScheduler: true,
    });
    const afterBoot = mgr.getCachedState();
    assert.equal(afterBoot.plugins['antigravity-statusbar'].updateAvailable, false);
    assert.equal(afterBoot.plugins['antigravity-statusbar'].latestVersion, '6.0.0');
    assert.equal(afterBoot.plugins['antigravity-statusbar'].releaseTag, null);
    assert.equal(afterBoot.plugins['demo-other'].updateAvailable, true);
    assert.equal(afterBoot.plugins['demo-other'].latestVersion, '1.2.0');

    // Disk update-state.json was also persisted cleanly
    const persisted = JSON.parse(fs.readFileSync(updateStatePath, 'utf8'));
    assert.equal(persisted.plugins['antigravity-statusbar'].updateAvailable, false);
    assert.equal(persisted.plugins['antigravity-statusbar'].latestVersion, '6.0.0');

    // 2. Live upgrade on disk (demo-other 1.0.0 -> 2.0.0 without restart) reconciles in getPluginSelfUpdateStatus / Async
    demoOtherVersion = '2.0.0';
    const selfSync = mgr.getPluginSelfUpdateStatus('demo-other');
    assert.equal(selfSync.updateAvailable, false);
    assert.equal(selfSync.currentVersion, '2.0.0');
    assert.equal(selfSync.latestVersion, '2.0.0');
    assert.equal(selfSync.releaseTag, null);

    const selfAsync = await mgr.getPluginSelfUpdateStatusAsync('demo-other');
    assert.equal(selfAsync.updateAvailable, false);
    assert.equal(selfAsync.latestVersion, '2.0.0');

    // 3. recordPluginSource (sync) and recordPluginSourceAsync (async) reconcile cached state immediately
    const recSync = mgr.recordPluginSource('demo-other', {
      version: '2.0.0',
      source: { owner: 'jaeseongs95', repo: 'demo-other' },
    });
    assert.equal(recSync.ok, true);
    assert.equal(mgr.getCachedState().plugins['demo-other'].updateAvailable, false);
    assert.equal(mgr.getCachedState().plugins['demo-other'].latestVersion, '2.0.0');

    // Seed another stale entry to test recordPluginSourceAsync
    fs.writeFileSync(
      updateStatePath,
      JSON.stringify({
        ...staleState,
        plugins: {
          'demo-async': {
            ok: true,
            pluginId: 'demo-async',
            currentVersion: '1.0.0',
            latestVersion: '1.1.0',
            updateAvailable: true,
            releaseTag: 'v1.1.0',
          },
        },
      }),
      'utf8'
    );
    const mgr2 = createUpdateManager({
      hostVersion: '6.0.2',
      hostDataDir: tmpDir,
      disableScheduler: true,
    });
    assert.equal(mgr2.getCachedState().plugins['demo-async'].updateAvailable, true);
    const recAsync = await mgr2.recordPluginSourceAsync('demo-async', {
      version: '2.0.0',
      source: { owner: 'jaeseongs95', repo: 'demo-async' },
    });
    assert.equal(recAsync.ok, true);
    assert.equal(mgr2.getCachedState().plugins['demo-async'].updateAvailable, false);
    assert.equal(mgr2.getCachedState().plugins['demo-async'].latestVersion, '2.0.0');

    // 4. createHostAdminService getState() and getStateAsync() reconcile stale updateManager snapshots in both addons[] and updates.plugins
    const staleMockUpdateManager = {
      getCachedState: () => ({
        trustedSources: null,
        trustedSourcesOk: true,
        trustedSourcesReason: null,
        host: { currentVersion: '6.0.2', latestVersion: '6.0.2', updateAvailable: false },
        plugins: {
          'antigravity-statusbar': {
            ok: true,
            pluginId: 'antigravity-statusbar',
            currentVersion: '5.0.0',
            latestVersion: '5.0.1',
            updateAvailable: true,
            releaseTag: 'v5.0.1',
            releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v5.0.1',
            trustedSource: true,
          },
        },
        pluginSources: {
          'antigravity-statusbar': { owner: 'jaeseongs95', repo: 'antigravity-statusbar', boundBy: 'user' },
        },
        pendingHostRestart: null,
        lastCheckedAt: '2026-12-16T05:00:00.000Z',
        checking: false,
        hostUpdateBusy: false,
        pluginUpdateBusy: false,
      }),
      getCachedStateAsync: async function () {
        return this.getCachedState();
      },
    };

    const statusbarEntry = {
      source: path.join(addonsDir, 'antigravity-statusbar.json'),
      manifest: makeManifest('antigravity-statusbar', '6.0.0'),
    };
    const admin = createHostAdminService({
      hostVersion: '6.0.2',
      buildSha8: '01234567',
      addonsDir,
      pluginsRootDir,
      trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
      profile: { id: 'antigravity-desktop', supportedCapabilities: ['renderer'] },
      updateManager: staleMockUpdateManager,
      loadRawManifests: () => [statusbarEntry],
      loadRawManifestsAsync: async () => [statusbarEntry],
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
      planDesktopAddonsAsync: async () => ({ active: [], disabled: [], rejected: [] }),
    });

    const syncSnap = admin.getState();
    assert.equal(syncSnap.addons[0].version, '6.0.0');
    assert.equal(syncSnap.addons[0].updateAvailable, false);
    assert.equal(syncSnap.addons[0].latestVersion, '6.0.0');
    assert.equal(syncSnap.addons[0].latestReleaseTag, null);
    assert.equal(syncSnap.addons[0].latestReleaseUrl, null);
    assert.equal(syncSnap.updates.plugins['antigravity-statusbar'].updateAvailable, false);
    assert.equal(syncSnap.updates.plugins['antigravity-statusbar'].latestVersion, '6.0.0');

    const asyncSnap = await admin.getStateAsync();
    assert.equal(asyncSnap.addons[0].updateAvailable, false);
    assert.equal(asyncSnap.addons[0].latestVersion, '6.0.0');
    assert.equal(asyncSnap.updates.plugins['antigravity-statusbar'].updateAvailable, false);
    assert.equal(asyncSnap.updates.plugins['antigravity-statusbar'].latestVersion, '6.0.0');

    await mgr.dispose();
    await mgr2.dispose();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TC-V602-06: buildDistRemote allows third-party addon strings without false hygiene blocks, still blocks sinks, and invalidates lexical scope cache on mutation', () => {
  const tmpDir = makeTempDir('extenra-v602-remote-');
  const addonsDir = path.join(tmpDir, 'addons.d');
  const pluginsRootDir = path.join(tmpDir, 'plugins');
  const outDir = path.join(tmpDir, 'remote-dist');
  const safePluginDir = path.join(pluginsRootDir, 'demo-third-party');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(path.join(safePluginDir, 'src'), { recursive: true });

  try {
    // 1. Third-party addon containing arbitrary diagnostic/reference codes (e.g. D-0042) must NOT be rejected by host public-hygiene scan
    fs.writeFileSync(
      path.join(safePluginDir, 'src', 'index.js'),
      `'use strict';
module.exports = function activate(ctx) {
  const code = 'D-0042';
  ctx.ui.registerCommand('ping', { label: 'Ping ' + code, run() {} });
};
`,
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'demo-third-party.json'),
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'demo-third-party',
        displayName: 'Demo Third Party',
        version: '1.0.0',
        trustLevel: 'restricted',
        compatibility: {
          surfaces: ['desktop', 'remote-web'],
          hostProfile: 'antigravity-desktop',
          hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
          minHostVersion: '6.0.0',
        },
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
        isolation: { storageNamespace: 'demo-third-party', noTranslate: true, i18nSelfManaged: true },
      }),
      'utf8'
    );

    const built = buildDistRemote({
      targetDir: outDir,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir,
      remotePrefsPath: null,
      hostVersion: '6.0.2',
    });
    assert.equal(built.ok, true);
    assert.equal(built.buildManifest.addonCount, 1);

    // 2. Even with deferAddonAstToBundleVerify=true inside buildDistRemote, a third-party addon with a forbidden sink is STILL rejected!
    fs.writeFileSync(
      path.join(safePluginDir, 'src', 'index.js'),
      `'use strict';
module.exports = function activate() {
  globalThis['ev' + 'al']('1');
};
`,
      'utf8'
    );
    assert.throws(
      () =>
        buildDistRemote({
          targetDir: outDir,
          profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
          addonsDir,
          pluginsRootDir,
          remotePrefsPath: null,
          hostVersion: '6.0.2',
        }),
      /PACKED_ADDON_AST_VIOLATIONS/
    );

    // 3. Cyclic cross-module static-link base cache in js-sink-analyzer invalidates when an ancestor binding mutates on a later round
    const filesMap = {
      'a.js': `'use strict';
const b = require('./b.js');
let sinkName = 'safeProp';
if (b.val === 'arm') sinkName = 'eval';
function readSink() { return sinkName; }
module.exports = { readSink };
`,
      'b.js': `'use strict';
const a = require('./a.js');
const first = a.readSink();
exports.val = 'arm';
globalThis[a.readSink()]('1');
exports.activate = function activate() { return first; };
`,
    };
    const res = analyzeModuleGraph(filesMap, 'b.js', {
      wrapperParams: ['module', 'exports', 'require', '__filename', '__dirname'],
      acorn,
    });
    assert.equal(res.ok, false, 'mutated cross-module outer lexical binding must invalidate cached static base and catch sink');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
