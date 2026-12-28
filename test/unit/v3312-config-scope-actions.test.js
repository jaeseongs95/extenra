'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const {
  isSafeOAuthUrl,
  projectStateMap,
  normalizeScopeActionSpec,
  executeScopeAction,
} = require('../../src/runtime/main/config-scope-actions');
const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractHostCfgFromShimAst(shimSrc, shimDir = '') {
  const acorn = require('acorn');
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

function startMockLsServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        port: server.address().port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

test('TC-V3312-01: config-scope-actions validates URLs, redacts errors, projects states, and executes all 4 OAuth/state RPC actions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0097', async () => {
  // URL validation
  assert.equal(isSafeOAuthUrl('https://accounts.example.com/oauth?client=1'), true);
  assert.equal(isSafeOAuthUrl('http://127.0.0.1:43210/callback'), true);
  assert.equal(isSafeOAuthUrl('http://localhost:8080/cb'), true);
  assert.equal(isSafeOAuthUrl('http://evil.example.com/oauth'), false);
  assert.equal(isSafeOAuthUrl('javascript:alert(1)'), false);
  assert.equal(isSafeOAuthUrl('file:///etc/passwd'), false);
  assert.equal(isSafeOAuthUrl('https://ok.example/\nheader'), false);
  assert.equal(isSafeOAuthUrl('https://ok.example/' + 'a'.repeat(4100)), false);
  assert.equal(isSafeOAuthUrl(''), false);
  assert.equal(isSafeOAuthUrl(null), false);

  // State map projection (canonical diagnostic without duplicate .error string)
  const projected = projectStateMap({
    isLoading: false,
    states: [
      {
        spec: { serverName: 'prod_server_mcp' },
        status: 'MCP_SERVER_STATUS_READY',
        tools: [{ name: 't1' }, { name: 't2' }],
        hasAuthToken: true,
        authUrl: '',
        error: '',
      },
      {
        spec: { serverName: 'test_server_mcp' },
        status: 'MCP_SERVER_STATUS_ERROR',
        tools: [],
        hasAuthToken: false,
        authUrl: 'https://auth.example.com/start',
        error: 'calling "initialize": Unauthorized',
      },
      {
        spec: { serverName: 'hint_only_mcp' },
        status: 'MCP_SERVER_STATUS_ERROR',
        tools: [],
        hasAuthToken: false,
        authUrl: '',
        error: 'HTTP 401 Unauthorized',
      },
      {
        spec: { serverName: '__proto__' },
        status: 'MCP_SERVER_STATUS_READY',
      },
    ],
  });
  assert.equal(projected.isLoading, false);
  assert.deepEqual(projected.servers.prod_server_mcp, {
    status: 'MCP_SERVER_STATUS_READY',
    toolCount: 2,
    hasAuthToken: true,
    needsAuth: false,
    diagnostic: null,
  });
  assert.equal(projected.servers.test_server_mcp.status, 'MCP_SERVER_STATUS_ERROR');
  assert.equal(projected.servers.test_server_mcp.toolCount, 0);
  assert.equal(projected.servers.test_server_mcp.hasAuthToken, false);
  assert.equal(projected.servers.test_server_mcp.needsAuth, true);
  assert.equal(projected.servers.test_server_mcp.diagnostic && projected.servers.test_server_mcp.diagnostic.code, 'ERR_MCP_AUTH_REQUIRED');
  assert.equal(Object.hasOwn(projected.servers.test_server_mcp, 'error'), false);
  assert.equal(projected.servers.test_server_mcp.authUrl, undefined);
  assert.equal(projected.servers.hint_only_mcp.needsAuth, true);
  assert.equal(projected.servers.hint_only_mcp.diagnostic && projected.servers.hint_only_mcp.diagnostic.code, 'ERR_MCP_AUTH_REQUIRED');
  assert.equal(Object.prototype.hasOwnProperty.call(projected.servers, '__proto__'), false);

  // Real local loopback HTTP server testing all 4 ConnectRPC flows
  const calls = [];
  let startResponse = { authUrl: 'https://auth.example.com/signin?s=test', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT' };
  let statesResponse = {
    isLoading: false,
    states: [
      {
        spec: { serverName: 'test_server_mcp' },
        status: 'MCP_SERVER_STATUS_ERROR',
        tools: [],
        hasAuthToken: false,
        authUrl: 'https://auth.example.com/fallback',
        error: 'Unauthorized',
      },
    ],
  };
  let forceHttpStatus = 200;
  let forceBadJson = false;

  const srv = await startMockLsServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const bodyStr = Buffer.concat(chunks).toString('utf8');
      calls.push({ url: req.url, csrf: req.headers['x-codeium-csrf-token'], body: JSON.parse(bodyStr || '{}') });
      if (forceHttpStatus !== 200) {
        res.writeHead(forceHttpStatus, { 'content-type': 'application/json' });
        res.end('{}');
        return;
      }
      if (forceBadJson) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{not-json');
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url.endsWith('/GetMcpServerStates')) {
        res.end(JSON.stringify(statesResponse));
      } else if (req.url.endsWith('/StartMcpOAuthSignIn')) {
        res.end(JSON.stringify(startResponse));
      } else {
        res.end('{}');
      }
    });
  });

  try {
    const baseRpcSpec = {
      protocol: 'http:',
      hostname: '127.0.0.1',
      modules: ['languageServer.js'],
      portFns: ['getLsPort'],
      csrfFns: ['getLsCsrfToken'],
      csrfHeader: 'x-codeium-csrf-token',
      rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
      body: { shallow: false },
    };
    const mainFile = path.join(os.tmpdir(), 'ag-v3312', 'main.js');
    const lsFile = path.join(os.tmpdir(), 'ag-v3312', 'languageServer.js');
    const fakeCache = {
      [lsFile]: {
        exports: {
          getLsPort: () => srv.port,
          getLsCsrfToken: () => 'csrf-secret-3312',
        },
      },
    };
    const { invokePostWriteRpc, invokeLoopbackConnectRpcJson } = require('../../src/runtime/main/config-post-write-rpc');
    const rpcJsonRunner = (spec) => invokeLoopbackConnectRpcJson(spec, { requireCache: fakeCache, mainFilename: mainFile });
    const postWriteRpcRunner = (spec) => invokePostWriteRpc(spec, { requireCache: fakeCache, mainFilename: mainFile });

    // 1. get-states
    const gs = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'get-states',
      actionSpec: 'ro:s:GetMcpServerStates',
      baseRpcSpec,
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(gs.ok, true);
    assert.equal(gs.servers.test_server_mcp.needsAuth, true);

    // 2. start-oauth (REDIRECT + Desktop openExternal)
    const openedUrls = [];
    const so = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'start-oauth',
      actionSpec: 'a:StartMcpOAuthSignIn:GetMcpServerStates',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp' },
      allowOpenExternal: true,
      openExternalUrl: async (u) => {
        openedUrls.push(u);
      },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(so.ok, true);
    assert.equal(so.opened, true);
    assert.equal(so.mode, 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT');
    assert.equal(so.authUrl, 'https://auth.example.com/signin?s=test');
    assert.deepEqual(openedUrls, ['https://auth.example.com/signin?s=test']);

    // 3. start-oauth fallback when authUrl is empty + openBrowser: false
    startResponse = { authUrl: '', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_PASTE' };
    const soFb = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'start-oauth',
      actionSpec: 'a:StartMcpOAuthSignIn:GetMcpServerStates',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_PASTE', openBrowser: false },
      allowOpenExternal: true,
      openExternalUrl: async (u) => openedUrls.push(u),
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(soFb.ok, true);
    assert.equal(soFb.opened, false);
    assert.equal(soFb.mode, 'PLUGIN_AUTH_SIGN_IN_MODE_PASTE');
    assert.equal(soFb.authUrl, 'https://auth.example.com/fallback');
    assert.equal(openedUrls.length, 1);

    // 4. start-oauth rejects unsafe URL & missing URL
    startResponse = { authUrl: 'javascript:alert(1)' };
    const soUnsafe = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'start-oauth',
      actionSpec: 'a:StartMcpOAuthSignIn',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(soUnsafe.ok, false);
    assert.equal(soUnsafe.reason, 'ERR_OAUTH_INVALID_URL');

    startResponse = { authUrl: '' };
    const soMissing = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'start-oauth',
      actionSpec: 'a:StartMcpOAuthSignIn',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(soMissing.ok, false);
    assert.equal(soMissing.reason, 'ERR_OAUTH_URL_MISSING');

    // 5. complete-oauth triggers RefreshMcpServers({ shallow: false, serverName })
    const co = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'complete-oauth',
      actionSpec: 'c:CompleteMcpOAuth',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp', authorizationCode: 'code-xyz-123' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.deepEqual(co, {
      ok: true,
      scopeId: 'antigravity:mcp-config',
      actionId: 'complete-oauth',
      serverName: 'test_server_mcp',
      hostRefreshed: true,
      hostRefreshReason: null,
      reason: null,
    });
    assert.equal(calls[calls.length - 2].url, '/exa.language_server_pb.LanguageServerService/CompleteMcpOAuth');
    assert.deepEqual(calls[calls.length - 2].body, { serverName: 'test_server_mcp', authorizationCode: 'code-xyz-123' });
    assert.equal(calls[calls.length - 1].url, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
    assert.deepEqual(calls[calls.length - 1].body, { shallow: false, serverName: 'test_server_mcp' });

    // Invalid auth code rejected
    const coBad = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'complete-oauth',
      actionSpec: 'c:CompleteMcpOAuth',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp', authorizationCode: 'bad\ncode' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(coBad.ok, false);
    assert.equal(coBad.reason, 'ERR_INVALID_AUTHORIZATION_CODE');

    // 6. disconnect-oauth triggers RefreshMcpServers
    const dc = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'disconnect-oauth',
      actionSpec: 'd:DisconnectMcpOAuth',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp', account: 'user@example.com' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(dc.ok, true);
    assert.equal(dc.hostRefreshed, true);
    assert.deepEqual(calls[calls.length - 2].body, { serverName: 'test_server_mcp', account: 'user@example.com' });

    // Invalid account rejected
    const dcBad = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'disconnect-oauth',
      actionSpec: 'd:DisconnectMcpOAuth',
      baseRpcSpec,
      payload: { serverName: 'test_server_mcp', account: 'bad\x00acct' },
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(dcBad.ok, false);
    assert.equal(dcBad.reason, 'ERR_INVALID_ACCOUNT');

    // HTTP 500 & invalid JSON handling
    forceHttpStatus = 500;
    const gs500 = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'get-states',
      actionSpec: 'ro:s:GetMcpServerStates',
      baseRpcSpec,
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(gs500.ok, false);
    assert.equal(gs500.reason, 'ERR_HOST_REFRESH_HTTP_500');

    forceHttpStatus = 200;
    forceBadJson = true;
    const gsBadJson = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'get-states',
      actionSpec: 'ro:s:GetMcpServerStates',
      baseRpcSpec,
      rpcJsonRunner,
      postWriteRpcRunner,
    });
    assert.equal(gsBadJson.ok, false);
    assert.equal(gsBadJson.reason, 'ERR_HOST_RPC_INVALID_JSON');
  } finally {
    await srv.close();
  }
}));

test('TC-V3312-02: config-bridge invokeActionForPlugin enforces ro/rw permissions and action allowlist', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0098', async () => {
  const tmpDir = makeTempDir('extenra-v3312-cb-');
  try {
    const mcpPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(mcpPath, '{"mcpServers":{}}\n', 'utf8');
    const diags = [];
    const bridge = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': {
          kind: 'file',
          access: 'rw',
          path: mcpPath,
          postWriteRpc: {
            modules: ['languageServer.js'],
            portFns: ['getLsPort'],
            csrfFns: ['getLsCsrfToken'],
            csrfHeader: 'x-codeium-csrf-token',
            rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
            body: { shallow: false },
          },
          scopeActions: {
            'get-states': 'ro:s:GetMcpServerStates',
            'start-oauth': 'a:StartMcpOAuthSignIn:GetMcpServerStates',
            'complete-oauth': 'c:CompleteMcpOAuth',
            'disconnect-oauth': 'd:DisconnectMcpOAuth',
          },
        },
      },
      rpcJsonRunner: async (spec) => {
        if (spec.rpcPath.endsWith('/GetMcpServerStates')) {
          return { ok: true, reason: null, data: { isLoading: false, states: [] } };
        }
        return { ok: true, reason: null, data: { authUrl: 'https://auth.example.com/ok', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT' } };
      },
      postWriteRpcRunner: async () => ({ ok: true, hostRefreshed: true, hostRefreshReason: null }),
      recordDiag: (l, c, d) => diags.push({ l, c, d }),
    });

    const roBinding = { pluginId: 'ro-plug', scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro' }] };
    const rwBinding = { pluginId: 'rw-plug', scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw' }] };

    // ro plugin can invoke get-states, blocked from start-oauth
    const roStates = await bridge.invokeActionForPlugin('ro-plug', roBinding, 'antigravity:mcp-config', 'get-states', {});
    assert.equal(roStates.ok, true);
    const roOAuth = await bridge.invokeActionForPlugin('ro-plug', roBinding, 'antigravity:mcp-config', 'start-oauth', { serverName: 's1' });
    assert.equal(roOAuth.ok, false);
    assert.equal(roOAuth.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    // rw plugin can invoke start-oauth, blocked from undeclared action
    const rwOAuth = await bridge.invokeActionForPlugin('rw-plug', rwBinding, 'antigravity:mcp-config', 'start-oauth', { serverName: 's1' });
    assert.equal(rwOAuth.ok, true);
    assert.equal(rwOAuth.authUrl, 'https://auth.example.com/ok');

    assert.equal((await bridge.invokeActionForPlugin('rw-plug', rwBinding, '', 'get-states')).reason, 'ERR_INVALID_CONFIG_SCOPE_ID');
    assert.equal((await bridge.invokeActionForPlugin('rw-plug', rwBinding, 'antigravity:mcp-config', '')).reason, 'ERR_INVALID_CONFIG_ACTION_ID');
    assert.equal((await bridge.invokeActionForPlugin('rw-plug', rwBinding, 'other', 'get-states')).reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    assert.equal((await bridge.invokeActionForPlugin('rw-plug', rwBinding, 'antigravity:mcp-config', 'evil-rpc')).reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V3312-03: Remote Bridge Server /v1/config/action + RemoteHostTransport + RemoteHostBridge enforce allowOpenExternal=false', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0099', async () => {
  const tmpDir = makeTempDir('extenra-v3312-rb-');
  let srv = null;
  try {
    const mcpPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(mcpPath, '{"mcpServers":{}}\n', 'utf8');
    let openExternalCalled = 0;
    const configBridge = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': {
          kind: 'file',
          access: 'rw',
          path: mcpPath,
          postWriteRpc: {
            modules: ['languageServer.js'],
            portFns: ['getLsPort'],
            csrfFns: ['getLsCsrfToken'],
            csrfHeader: 'x-codeium-csrf-token',
            rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
            body: { shallow: false },
          },
          scopeActions: {
            'get-states': 'ro:s:GetMcpServerStates',
            'start-oauth': 'a:StartMcpOAuthSignIn:GetMcpServerStates',
          },
        },
      },
      openExternalUrl: async () => {
        openExternalCalled += 1;
      },
      rpcJsonRunner: async (spec) => {
        if (spec.rpcPath.endsWith('/GetMcpServerStates')) {
          return {
            ok: true,
            reason: null,
            data: {
              isLoading: false,
              states: [{ spec: { serverName: 'test_server_mcp' }, status: 'MCP_SERVER_STATUS_ERROR', hasAuthToken: false, authUrl: 'https://auth.remote.test/x' }],
            },
          };
        }
        return { ok: true, reason: null, data: { authUrl: 'https://auth.remote.test/start', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT' } };
      },
    });

    const pluginDir = path.join(tmpDir, 'plugin');
    const bundleRoot = path.join(pluginDir, 'src');
    fs.mkdirSync(bundleRoot, { recursive: true });
    const rendererFile = path.join(bundleRoot, 'renderer.js');
    fs.writeFileSync(rendererFile, 'module.exports = () => {};\n', 'utf8');
    const bundleSpec = { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' };
    const rendererBundleSha256 = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;
    const manifest = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'antigravity-mcp-manager',
      displayName: 'MCP Manager',
      version: '4.4.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 }] },
    };
    const policy = {
      schemaVersion: 2,
      approved: {
        'antigravity-mcp-manager': {
          version: '4.4.0',
          rendererMode: 'bundle',
          rendererBundleSha256,
          mainHookBundleSha256: null,
        },
      },
    };

    srv = createRemoteBridgeServer({
      configPath: path.join(tmpDir, 'remote-bridge.json'),
      hostVersion: '3.3.12',
      buildSha8: 'testsha8',
      profileId: 'antigravity-desktop',
      allowedOrigins: ['https://antigravity.google.com'],
      planCurrentAddons: () => ({
        active: [
          {
            pluginId: 'antigravity-mcp-manager',
            manifest,
            resolvedEntries: {
              pluginRootDir: pluginDir,
              rendererBundleRoot: bundleRoot,
              rendererBundleEntry: rendererFile,
            },
          },
        ],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => policy,
      configBridge,
    });
    const started = await srv.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(started.ok, true);

    const transport = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) =>
        fetch(url, {
          ...opts,
          headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://antigravity.google.com' },
        }),
    });

    // Offline guard
    const offRes = await transport.invokeConfigAction('antigravity-mcp-manager', 'antigravity:mcp-config', 'get-states', {});
    assert.equal(offRes.ok, false);
    assert.equal(offRes.reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');

    assert.equal((await transport.connectWithPairingCode(started.status.pairingCode)).ok, true);
    const rhb = createRemoteHostBridge({ doc: null, win: null, remoteTransport: transport });

    const gs = await rhb.port.invokeConfigAction('antigravity-mcp-manager', 'antigravity:mcp-config', 'get-states', {});
    assert.equal(gs.ok, true);
    assert.equal(gs.servers.test_server_mcp.needsAuth, true);

    const so = await rhb.port.invokeConfigAction('antigravity-mcp-manager', 'antigravity:mcp-config', 'start-oauth', {
      serverName: 'test_server_mcp',
    });
    assert.equal(so.ok, true);
    assert.equal(so.opened, false);
    assert.equal(so.authUrl, 'https://auth.remote.test/start');
    assert.equal(openExternalCalled, 0, 'Remote Bridge must never invoke desktop openExternalUrl');

    transport.disconnect();
    const disRes = await rhb.port.invokeConfigAction('antigravity-mcp-manager', 'antigravity:mcp-config', 'get-states', {});
    assert.equal(disRes.ok, false);
    assert.equal(disRes.reason, 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE');
  } finally {
    if (srv) await srv.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V3312-04: init-main IPC CONFIG_ACTION rejects invalid/unclaimed payloads synchronously', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0100', async () => {
  const tmpDir = makeTempDir('extenra-v3312-ipc-');
  let controller = null;
  try {
    const handlers = new Map();
    const fakeApp = new EventEmitter();
    fakeApp.isReady = () => false;
    fakeApp.whenReady = () => new Promise(() => {});
    const fakeIpcMain = {
      handle: (ch, fn) => handlers.set(ch, fn),
      on: () => {},
      removeHandler: (ch) => handlers.delete(ch),
    };
    const fakeSession = {
      defaultSession: { registerPreloadScript: () => {}, unregisterPreloadScript: () => {} },
    };
    controller = createHostRuntimeController(
      {
        hostVersion: '3.3.12',
        addonsDir: path.join(tmpDir, 'addons.d'),
        settingsDataDir: tmpDir,
        pluginsRootDir: path.join(tmpDir, 'plugins'),
        configJsonPath: path.join(tmpDir, 'config.json'),
        trustPolicyPath: path.join(tmpDir, 'trust-policy.json'),
        configScopes: {},
        profile: { id: 'antigravity-desktop', allowedUrlProtocols: ['https:'], allowedUrlHosts: ['127.0.0.1'] },
      },
      {
        electron: { app: fakeApp, ipcMain: fakeIpcMain, session: fakeSession, BrowserWindow: { getAllWindows: () => [] } },
        app: fakeApp,
        ipcMain: fakeIpcMain,
        session: fakeSession,
      }
    );
    controller.start();
    const actionHandler = handlers.get(IPC_CHANNELS.CONFIG_ACTION);
    assert.equal(typeof actionHandler, 'function');
    assert.equal(actionHandler({}, null).reason, 'ERR_INVALID_PAYLOAD');
    const uncl = actionHandler(
      { sender: { id: 42, session: fakeSession.defaultSession }, senderFrame: { url: 'https://127.0.0.1:443/', top: null } },
      { docGenId: 1, pluginId: 'p1', scopeId: 'antigravity:mcp-config', actionId: 'get-states' }
    );
    assert.equal(uncl.ok, false);
    assert.ok(typeof uncl.reason === 'string' && uncl.reason.length > 0);
  } finally {
    if (controller && typeof controller.dispose === 'function') await controller.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V3312-05: @extenra/sdk createTestHost & kernel ctx.configBridge.invokeAction validate inputs and forward actions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0101', async () => {
  const manifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'test-mcp-oauth',
    displayName: 'Test MCP OAuth',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'dist/renderer.js' },
    permissions: {
      configBridge: {
        scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 }],
      },
    },
  };

  // Default test host (no onConfigScopeAction) supports get-states cleanly
  const defaultHost = createTestHost({
    surface: 'desktop',
    configScopes: { 'antigravity:mcp-config': { data: { mcpServers: {} } } },
  });
  const defaultCtx = await defaultHost.mountPlugin(manifest, () => {});
  assert.equal(typeof defaultCtx.configBridge.invokeAction, 'function');
  const defStates = await defaultCtx.configBridge.invokeAction('antigravity:mcp-config', 'get-states');
  assert.deepEqual(defStates, {
    ok: true,
    scopeId: 'antigravity:mcp-config',
    actionId: 'get-states',
    isLoading: false,
    servers: {},
    reason: null,
  });

  // Custom onConfigScopeAction handler
  const seen = [];
  const host = createTestHost({
    surface: 'desktop',
    configScopes: { 'antigravity:mcp-config': { data: { mcpServers: {} } } },
    onConfigScopeAction: (scopeId, actionId, payload, meta) => {
      seen.push({ scopeId, actionId, payload, pluginId: meta.pluginId });
      return { ok: true, opened: true, authUrl: 'https://auth.sdk.test/go', reason: null };
    },
  });
  const ctx = await host.mountPlugin(manifest, () => {});
  const res = await ctx.configBridge.invokeAction('antigravity:mcp-config', 'start-oauth', { serverName: 'test_server_mcp' });
  assert.equal(res.ok, true);
  assert.equal(res.opened, true);
  assert.equal(Object.isFrozen(res), true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].pluginId, 'test-mcp-oauth');

  // Guard checks
  await assert.rejects(() => ctx.configBridge.invokeAction('', 'get-states'), /ERR_INVALID_CONFIG_SCOPE_ID/);
  await assert.rejects(() => ctx.configBridge.invokeAction('antigravity:mcp-config', ''), /ERR_INVALID_CONFIG_ACTION_ID/);
  await assert.rejects(() => ctx.configBridge.invokeAction('undeclared:scope', 'get-states'), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  await assert.rejects(() => ctx.configBridge.invokeAction('antigravity:mcp-config', 'get-states', ['bad']), /ERR_INVALID_CONFIG_ACTION_PAYLOAD/);
}));

test('TC-V3312-06: ANTIGRAVITY_HOST_PROFILE scopeActions compact into thin shim <4096B and normalize cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0102', () => {
  const tmpDir = makeTempDir('extenra-v3312-shim-');
  try {
    const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ USERPROFILE: tmpDir, LOCALAPPDATA: tmpDir });
    const shimSrc = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '3.3.12',
      buildSha8: '12345678',
      runtimeEntryDir: path.join(paths.RUNTIME_DIR, '12345678'),
    });
    assert.ok(Buffer.byteLength(shimSrc, 'utf8') < 4096, `Thin shim must stay <4096B (got ${Buffer.byteLength(shimSrc, 'utf8')})`);

    const hostCfg = extractHostCfgFromShimAst(shimSrc, path.dirname(paths.LOADER_SCRIPT_PATH));
    const actions = hostCfg.configScopes['antigravity:mcp-config'].scopeActions;
    assert.deepEqual(normalizeScopeActionSpec(actions['get-states']), {
      access: 'ro',
      kind: 'state-map',
      method: 'GetMcpServerStates',
      fallback: '',
      refresh: false,
    });
    assert.deepEqual(normalizeScopeActionSpec(actions['start-oauth']), {
      access: 'rw',
      kind: 'oauth-start',
      method: 'StartMcpOAuthSignIn',
      fallback: 'GetMcpServerStates',
      refresh: false,
    });
    assert.deepEqual(normalizeScopeActionSpec(actions['complete-oauth']), {
      access: 'rw',
      kind: 'oauth-complete',
      method: 'CompleteMcpOAuth',
      fallback: '',
      refresh: true,
    });
    assert.deepEqual(normalizeScopeActionSpec(actions['disconnect-oauth']), {
      access: 'rw',
      kind: 'oauth-disconnect',
      method: 'DisconnectMcpOAuth',
      fallback: '',
      refresh: true,
    });
    assert.equal(actions['refresh-server'], 'r');
    assert.deepEqual(normalizeScopeActionSpec(actions['refresh-server']), {
      access: 'rw',
      kind: 'server-refresh',
      method: '',
      fallback: '',
      refresh: false,
    });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V3312-07: config-scope-actions & remote-bridge-server /v1/config/action cover all fault and guard branches', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0103', async () => {
  const baseRpcSpec = {
    protocol: 'http:',
    hostname: '127.0.0.1',
    modules: ['languageServer.js'],
    portFns: ['getLsPort'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
    body: { shallow: false },
  };
  const failRpc = async () => ({ ok: false, reason: 'ERR_HOST_REFRESH_TIMEOUT', data: null });
  const okRpc = async () => ({ ok: true, reason: null, data: { authUrl: 'https://auth.example.com/ok', mode: 'PLUGIN_AUTH_SIGN_IN_MODE_REDIRECT' } });

  // normalizeScopeActionSpec invalid inputs
  assert.equal(normalizeScopeActionSpec(null), null);
  assert.equal(normalizeScopeActionSpec('badonly'), null);
  assert.equal(normalizeScopeActionSpec({}), null);

  // Unknown kind / missing baseRpcSpec / invalid serverName
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: null, baseRpcSpec })).reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: { kind: 'unknown', method: 'X' }, baseRpcSpec })).reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'a:StartMcpOAuthSignIn', baseRpcSpec, payload: {} })).reason, 'ERR_INVALID_SERVER_NAME');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'c:CompleteMcpOAuth', baseRpcSpec, payload: {} })).reason, 'ERR_INVALID_SERVER_NAME');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'd:DisconnectMcpOAuth', baseRpcSpec, payload: {} })).reason, 'ERR_INVALID_SERVER_NAME');

  // Invalid method name / rpcSpec
  const badBase = { ...baseRpcSpec, rpcPath: '/noslash' };
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'ro:s:GetMcpServerStates', baseRpcSpec: badBase })).reason, 'ERR_HOST_ACTION_INVALID_SPEC');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'a:StartMcpOAuthSignIn', baseRpcSpec: badBase, payload: { serverName: 's1' } })).reason, 'ERR_HOST_ACTION_INVALID_SPEC');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'c:CompleteMcpOAuth', baseRpcSpec: badBase, payload: { serverName: 's1', authorizationCode: 'c1' } })).reason, 'ERR_HOST_ACTION_INVALID_SPEC');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'd:DisconnectMcpOAuth', baseRpcSpec: badBase, payload: { serverName: 's1' } })).reason, 'ERR_HOST_ACTION_INVALID_SPEC');

  // RPC failures across start/complete/disconnect
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'a:StartMcpOAuthSignIn', baseRpcSpec, payload: { serverName: 's1' }, rpcJsonRunner: failRpc })).reason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'c:CompleteMcpOAuth', baseRpcSpec, payload: { serverName: 's1', authorizationCode: 'c1' }, rpcJsonRunner: failRpc })).reason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal((await executeScopeAction({ scopeId: 's', actionId: 'a', actionSpec: 'd:DisconnectMcpOAuth', baseRpcSpec, payload: { serverName: 's1' }, rpcJsonRunner: failRpc })).reason, 'ERR_HOST_REFRESH_TIMEOUT');

  // openExternalUrl throwing fails closed with ok=false, opened=false, ERR_OPEN_EXTERNAL_FAILED
  const throwOpen = await executeScopeAction({
    scopeId: 's',
    actionId: 'start-oauth',
    actionSpec: 'a:StartMcpOAuthSignIn',
    baseRpcSpec,
    payload: { serverName: 's1' },
    allowOpenExternal: true,
    openExternalUrl: async () => {
      throw new Error('shell-failed');
    },
    rpcJsonRunner: okRpc,
  });
  assert.equal(throwOpen.ok, false);
  assert.equal(throwOpen.opened, false);
  assert.equal(throwOpen.reason, 'ERR_OPEN_EXTERNAL_FAILED');

  // postWriteRpcRunner throwing after complete-oauth still keeps ok=true with hostRefreshed=false
  const throwRef = await executeScopeAction({
    scopeId: 's',
    actionId: 'complete-oauth',
    actionSpec: 'c:CompleteMcpOAuth',
    baseRpcSpec,
    payload: { serverName: 's1', authorizationCode: 'c1' },
    rpcJsonRunner: okRpc,
    postWriteRpcRunner: async () => {
      throw new Error('refresh-boom');
    },
  });
  assert.equal(throwRef.ok, true);
  assert.equal(throwRef.hostRefreshed, false);
  assert.equal(throwRef.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
}));

test('TC-V3100-01: refresh-server scopeAction works across config-scope-actions, Desktop config-bridge, Remote Host Bridge, and @extenra/sdk', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0104', async () => {
  const baseRpcSpec = {
    protocol: 'http:',
    hostname: '127.0.0.1',
    modules: ['languageServer.js'],
    portFns: ['getLsPort'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
    body: { shallow: false },
  };

  // 1. Direct executeScopeAction unit coverage (success + compact 'r' + all error/guard branches)
  const capturedSpecs = [];
  const okDirect = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r',
    baseRpcSpec,
    payload: { serverName: '  veridger  ' },
    postWriteRpcRunner: async (spec) => {
      capturedSpecs.push(spec);
      return { hostRefreshed: true, hostRefreshReason: null };
    },
  });
  assert.deepEqual(okDirect, {
    ok: true,
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    serverName: 'veridger',
    hostRefreshed: true,
    hostRefreshReason: null,
    reason: null,
  });
  assert.equal(capturedSpecs.length, 1);
  assert.equal(capturedSpecs[0].rpcPath, '/exa.language_server_pb.LanguageServerService/RefreshMcpServers');
  assert.deepEqual(capturedSpecs[0].body, { shallow: false, serverName: 'veridger' });

  for (const badPayload of [{}, { serverName: '   ' }, { serverName: 'bad\nname' }, { serverName: '__proto__' }]) {
    const inv = await executeScopeAction({
      scopeId: 'antigravity:mcp-config',
      actionId: 'refresh-server',
      actionSpec: 'r:RefreshMcpServers',
      baseRpcSpec,
      payload: badPayload,
    });
    assert.equal(inv.ok, false);
    assert.equal(inv.scopeId, 'antigravity:mcp-config');
    assert.equal(inv.actionId, 'refresh-server');
    assert.equal(inv.serverName, '');
    assert.equal(inv.hostRefreshed, false);
    assert.equal(inv.hostRefreshReason, null);
    assert.equal(inv.reason, 'ERR_INVALID_SERVER_NAME');
    assert.equal(inv.diagnostic && inv.diagnostic.code, 'ERR_INVALID_SERVER_NAME');
  }

  const badSpecRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r:RefreshMcpServers',
    baseRpcSpec: { ...baseRpcSpec, rpcPath: '/noslash' },
    payload: { serverName: 'veridger' },
  });
  assert.equal(badSpecRes.ok, false);
  assert.equal(badSpecRes.reason, 'ERR_HOST_ACTION_INVALID_SPEC');

  const failRefreshRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: { method: 'RefreshMcpServers', kind: 'server-refresh' },
    baseRpcSpec,
    payload: { serverName: 'veridger' },
    postWriteRpcRunner: async () => ({ hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT' }),
  });
  assert.equal(failRefreshRes.ok, false);
  assert.equal(failRefreshRes.scopeId, 'antigravity:mcp-config');
  assert.equal(failRefreshRes.actionId, 'refresh-server');
  assert.equal(failRefreshRes.serverName, 'veridger');
  assert.equal(failRefreshRes.hostRefreshed, false);
  assert.equal(failRefreshRes.hostRefreshReason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(failRefreshRes.reason, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(failRefreshRes.diagnostic && failRefreshRes.diagnostic.code, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(failRefreshRes.hostRefreshDiagnostic && failRefreshRes.hostRefreshDiagnostic.code, 'ERR_HOST_REFRESH_TIMEOUT');

  const throwRefreshRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r:RefreshMcpServers',
    baseRpcSpec,
    payload: { serverName: 'veridger' },
    postWriteRpcRunner: async () => {
      throw new Error('ls-unreachable');
    },
  });
  assert.equal(throwRefreshRes.ok, false);
  assert.equal(throwRefreshRes.scopeId, 'antigravity:mcp-config');
  assert.equal(throwRefreshRes.actionId, 'refresh-server');
  assert.equal(throwRefreshRes.serverName, 'veridger');
  assert.equal(throwRefreshRes.hostRefreshed, false);
  assert.equal(throwRefreshRes.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  assert.equal(throwRefreshRes.reason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  assert.equal(throwRefreshRes.diagnostic && throwRefreshRes.diagnostic.code, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  assert.equal(throwRefreshRes.hostRefreshDiagnostic && throwRefreshRes.hostRefreshDiagnostic.code, 'ERR_HOST_REFRESH_REQUEST_FAILED');

  // 2. Desktop configBridge + Remote Host Bridge integration
  const tmpDir = makeTempDir('extenra-v3100-refresh-');
  const mcpPath = path.join(tmpDir, 'mcp_config.json');
  fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { demo: { command: 'node' } } }), 'utf8');
  const bridgeRefCalls = [];
  const configBridge = createConfigBridge({
    configScopes: {
      'antigravity:mcp-config': {
        kind: 'file',
        access: 'rw',
        path: mcpPath,
        postWriteRpc: baseRpcSpec,
        scopeActions: {
          'get-states': 'ro:s:GetMcpServerStates',
          'refresh-server': 'r:RefreshMcpServers',
        },
      },
    },
    postWriteRpcRunner: async (spec) => {
      bridgeRefCalls.push(spec);
      return { hostRefreshed: true, hostRefreshReason: null };
    },
  });

  const rwBinding = { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 }] };
  const roBinding = { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 65536 }] };
  const listedScopes = configBridge.getStatus().scopes;
  assert.ok(listedScopes[0].actions.includes('refresh-server'));

  const roBlocked = await configBridge.invokeActionForPlugin('ro-plug', roBinding, 'antigravity:mcp-config', 'refresh-server', { serverName: 'demo' });
  assert.equal(roBlocked.ok, false);
  assert.equal(roBlocked.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

  const rwOk = await configBridge.invokeActionForPlugin('mcp-mgr', rwBinding, 'antigravity:mcp-config', 'refresh-server', { serverName: 'demo' });
  assert.deepEqual(rwOk, {
    ok: true,
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    serverName: 'demo',
    hostRefreshed: true,
    hostRefreshReason: null,
    reason: null,
  });

  const pluginDir = path.join(tmpDir, 'plugin');
  const bundleRoot = path.join(pluginDir, 'src');
  fs.mkdirSync(bundleRoot, { recursive: true });
  const rendererFile = path.join(bundleRoot, 'renderer.js');
  fs.writeFileSync(rendererFile, 'module.exports = function () {};\n', 'utf8');
  const bundleSpec = { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' };
  const rendererBundleSha256 = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;
  const remoteManifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'mcp-mgr',
    displayName: 'MCP Manager',
    version: '4.11.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: bundleSpec },
    configBridge: rwBinding,
  };
  const remoteServer = createRemoteBridgeServer({
    configPath: path.join(tmpDir, 'remote-bridge.json'),
    hostVersion: '3.10.0',
    buildSha8: 'b3100000',
    profileId: 'antigravity-desktop',
    allowedOrigins: ['https://antigravity.google.com'],
    configBridge,
    planCurrentAddons: () => ({
      active: [
        {
          pluginId: 'mcp-mgr',
          manifest: remoteManifest,
          resolvedEntries: {
            pluginRootDir: pluginDir,
            rendererBundleRoot: bundleRoot,
            rendererBundleEntry: rendererFile,
          },
        },
      ],
      disabled: [],
      rejected: [],
    }),
    readCurrentPolicy: () => ({
      schemaVersion: 2,
      approved: { 'mcp-mgr': { version: '4.11.0', rendererMode: 'bundle', rendererBundleSha256, mainHookBundleSha256: null } },
    }),
  });
  let transport = null;
  try {
    const cfgStart = await remoteServer.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
    assert.equal(cfgStart.ok, true);
    transport = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) =>
        fetch(url, {
          ...opts,
          headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://antigravity.google.com' },
        }),
    });
    const paired = await transport.connectWithPairingCode(cfgStart.status.pairingCode);
    assert.equal(paired.ok, true);
    const remoteBridge = createRemoteHostBridge({ doc: null, win: null, remoteTransport: transport });
    const remRes = await remoteBridge.port.invokeConfigAction('mcp-mgr', 'antigravity:mcp-config', 'refresh-server', { serverName: 'remote-demo' });
    assert.deepEqual(remRes, {
      ok: true,
      scopeId: 'antigravity:mcp-config',
      actionId: 'refresh-server',
      serverName: 'remote-demo',
      hostRefreshed: true,
      hostRefreshReason: null,
      reason: null,
    });
    assert.equal(bridgeRefCalls.length, 2);
    assert.deepEqual(bridgeRefCalls[1].body, { shallow: false, serverName: 'remote-demo' });
  } finally {
    if (transport && typeof transport.disconnect === 'function') transport.disconnect();
    await remoteServer.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. @extenra/sdk createTestHost default refresh-server + scopes[].actions forwarding
  const sdkCalls = [];
  const sdkHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      'antigravity:mcp-config': {
        data: { mcpServers: { veridger: {} } },
        supportsRefresh: true,
        supportsBackups: true,
        actions: ['get-states', 'refresh-server'],
      },
      'antigravity:failing-scope': {
        data: {},
        hostRefreshed: false,
        hostRefreshReason: 'ERR_HOST_REFRESH_PORT_MISSING',
      },
    },
    onConfigScopeRefresh: (scopeId, meta) => {
      sdkCalls.push({ scopeId, meta });
      return scopeId === 'antigravity:mcp-config'
        ? { hostRefreshed: true }
        : { hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT' };
    },
  });
  const rwManifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'sdk-mcp-rw',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'dist/renderer.js' },
    permissions: {
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 },
          { scopeId: 'antigravity:failing-scope', access: 'rw', maxBytes: 65536 },
        ],
      },
    },
  };
  const roManifest = {
    ...rwManifest,
    pluginId: 'sdk-mcp-ro',
    permissions: {
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 65536 }] },
    },
  };
  const rwCtx = await sdkHost.mountPlugin(rwManifest, () => {});
  const roCtx = await sdkHost.mountPlugin(roManifest, () => {});
  assert.deepEqual(rwCtx.configBridge.scopes[0].actions, ['get-states', 'refresh-server']);
  assert.equal(rwCtx.configBridge.scopes[0].supportsRefresh, true);
  assert.equal(rwCtx.configBridge.scopes[0].supportsBackups, true);

  const sdkOk = await rwCtx.configBridge.invokeAction('antigravity:mcp-config', 'refresh-server', { serverName: 'veridger' });
  assert.deepEqual(sdkOk, {
    ok: true,
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    serverName: 'veridger',
    hostRefreshed: true,
    hostRefreshReason: null,
    reason: null,
  });
  assert.deepEqual(sdkCalls[0], {
    scopeId: 'antigravity:mcp-config',
    meta: { pluginId: 'sdk-mcp-rw', kind: 'refresh-server', serverName: 'veridger' },
  });

  const sdkRoErr = await roCtx.configBridge.invokeAction('antigravity:mcp-config', 'refresh-server', { serverName: 'veridger' });
  assert.equal(sdkRoErr.ok, false);
  assert.equal(sdkRoErr.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

  const sdkBadName = await rwCtx.configBridge.invokeAction('antigravity:mcp-config', 'refresh-server', { serverName: 'bad\x00name' });
  assert.equal(sdkBadName.ok, false);
  assert.equal(sdkBadName.reason, 'ERR_INVALID_SERVER_NAME');

  const sdkFailHook = await rwCtx.configBridge.invokeAction('antigravity:failing-scope', 'refresh-server', { serverName: 'veridger' });
  assert.equal(sdkFailHook.ok, false);
  assert.equal(sdkFailHook.hostRefreshReason, 'ERR_HOST_REFRESH_TIMEOUT');

  // Default SDK host without onConfigScopeRefresh
  const plainHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      'antigravity:mcp-config': { data: {} },
      'antigravity:down-scope': { data: {}, hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_PORT_MISSING' },
      'antigravity:legacy-scope': { data: {}, actions: ['get-states'] },
    },
  });
  const plainCtx = await plainHost.mountPlugin(
    {
      ...rwManifest,
      pluginId: 'sdk-plain',
      permissions: {
        configBridge: {
          scopes: [
            { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 },
            { scopeId: 'antigravity:down-scope', access: 'rw', maxBytes: 65536 },
            { scopeId: 'antigravity:legacy-scope', access: 'rw', maxBytes: 65536 },
          ],
        },
      },
    },
    () => {}
  );
  assert.equal((await plainCtx.configBridge.invokeAction('antigravity:mcp-config', 'refresh-server', { serverName: 's1' })).ok, true);
  assert.equal((await plainCtx.configBridge.invokeAction('antigravity:down-scope', 'refresh-server', { serverName: 's1' })).reason, 'ERR_HOST_REFRESH_PORT_MISSING');
  assert.equal((await plainCtx.configBridge.invokeAction('antigravity:legacy-scope', 'refresh-server', { serverName: 's1' })).reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
}));

test('TC-V3100-02: refresh-server contract boundaries across action normalization, thin-shim compaction, and SDK test-host', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0105', async () => {
  const baseRpcNoBody = {
    modules: ['languageServer.js'],
    portFns: ['getLsPort'],
    csrfFns: ['getLsCsrfToken'],
    csrfHeader: 'x-codeium-csrf-token',
    rpcPath: '/exa.language_server_pb.LanguageServerService/RefreshMcpServers',
  };

  // 1. normalizeScopeActionSpec & runServerRefreshAction boundaries
  assert.deepEqual(normalizeScopeActionSpec({ kind: 'server-refresh' }), {
    access: 'rw',
    kind: 'server-refresh',
    method: '',
    fallback: '',
    refresh: false,
  });
  assert.equal(normalizeScopeActionSpec({ kind: 'state-map' }), null);
  assert.equal(normalizeScopeActionSpec('s'), null);

  let capturedSpec = null;
  const defaultBodyRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r',
    baseRpcSpec: baseRpcNoBody,
    payload: { serverName: 'veridger' },
    postWriteRpcRunner: async (spec) => {
      capturedSpec = spec;
      return { hostRefreshed: false };
    },
  });
  assert.deepEqual(capturedSpec.body, { shallow: false, serverName: 'veridger' });
  assert.equal(defaultBodyRes.ok, false);
  assert.equal(defaultBodyRes.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  assert.equal(defaultBodyRes.reason, 'ERR_HOST_REFRESH_REQUEST_FAILED');

  const noSlashRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r',
    baseRpcSpec: { ...baseRpcNoBody, rpcPath: 'RefreshMcpServers' },
    payload: { serverName: 'veridger' },
  });
  assert.equal(noSlashRes.ok, false);
  assert.equal(noSlashRes.reason, 'ERR_HOST_ACTION_INVALID_SPEC');

  const nonStringRpcPathRes = await executeScopeAction({
    scopeId: 'antigravity:mcp-config',
    actionId: 'refresh-server',
    actionSpec: 'r',
    baseRpcSpec: { ...baseRpcNoBody, rpcPath: null },
    payload: { serverName: 'veridger' },
  });
  assert.equal(nonStringRpcPathRes.ok, false);
  assert.equal(nonStringRpcPathRes.reason, 'ERR_HOST_ACTION_INVALID_SPEC');

  // 2. host-loader-builder compactScopeActionsForShim & POSIX separator hoisting
  const customProfile = {
    ...ANTIGRAVITY_HOST_PROFILE,
    resolveConfigScopes: () => ({
      'custom:mixed': {
        kind: 'file',
        access: 'rw',
        path: '/opt/extenra-long-base-dir-posix-test/mcp.json',
        postWriteRpc: baseRpcNoBody,
        scopeActions: {
          'pre-compact': 'r',
          'omitted-method': { kind: 'server-refresh' },
          'custom-sibling': { kind: 'server-refresh', method: 'RefreshSingleServer' },
          'missing-method': { kind: 'state-map' },
          'bad-entry': null,
        },
      },
      'custom:all-invalid': {
        kind: 'file',
        access: 'ro',
        path: '/opt/extenra-long-base-dir-posix-test/empty.json',
        scopeActions: {
          'missing-method': { kind: 'state-map' },
        },
      },
    }),
  };
  const posixBase = '/opt/extenra-long-base-dir-posix-test';
  const shimSrc = buildHostLoaderScriptSource(
    {
      HOST_DATA_DIR: posixBase,
      LOADER_SCRIPT_PATH: `${posixBase}/addon-host-loader.js`,
      ADDONS_DIR: `${posixBase}/addons.d`,
      PLUGINS_ROOT_DIR: `${posixBase}/plugins`,
      CONFIG_JSON_PATH: `${posixBase}/config.json`,
      TRUST_POLICY_PATH: `${posixBase}/trust-policy.json`,
      REMOTE_PREFS_PATH: `${posixBase}/remote-preferences.json`,
      REMOTE_DIST_DIR: `${posixBase}/remote-dist`,
    },
    customProfile,
    { hostVersion: '3.10.0', buildSha8: 'b3100000', runtimeEntryDir: `${posixBase}/runtime/b3100000` }
  );
  const hostCfg = extractHostCfgFromShimAst(shimSrc, posixBase);
  assert.deepEqual(
    JSON.parse(JSON.stringify(hostCfg.configScopes['custom:mixed'].scopeActions)),
    {
      'pre-compact': 'r',
      'omitted-method': 'r',
      'custom-sibling': 'r:RefreshSingleServer',
    }
  );
  assert.equal(hostCfg.configScopes['custom:all-invalid'].scopeActions, undefined);
  assert.equal(hostCfg.configJsonPath, `${posixBase}/config.json`);
  assert.equal(hostCfg.remoteDistDir, `${posixBase}/remote-dist`);

  // 3. @extenra/sdk createTestHost validation & default fallback boundaries
  const boundaryHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      'antigravity:mcp-config': { data: {}, actions: ['get-states', 'refresh-server'] },
      'antigravity:hook-default-fail': { data: {} },
    },
    onConfigScopeRefresh: (scopeId) =>
      scopeId === 'antigravity:hook-default-fail' ? { hostRefreshed: false } : { hostRefreshed: true },
  });
  const boundaryCtx = await boundaryHost.mountPlugin(
    {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'sdk-boundaries',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'dist/renderer.js' },
      permissions: {
        configBridge: {
          scopes: [
            { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536, actions: ['refresh-server'] },
            { scopeId: 'antigravity:hook-default-fail', access: 'rw', maxBytes: 65536 },
          ],
        },
      },
    },
    () => {}
  );
  assert.deepEqual(boundaryCtx.configBridge.scopes[0].actions, ['get-states', 'refresh-server']);
  for (const badPayload of [null, {}, { serverName: 123 }, { serverName: '   ' }, { serverName: '__proto__' }, { serverName: 'a'.repeat(129) }]) {
    const res = await boundaryCtx.configBridge.invokeAction('antigravity:mcp-config', 'refresh-server', badPayload);
    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_INVALID_SERVER_NAME');
  }
  const hookDefaultFail = await boundaryCtx.configBridge.invokeAction('antigravity:hook-default-fail', 'refresh-server', { serverName: 's1' });
  assert.equal(hookDefaultFail.ok, false);
  assert.equal(hookDefaultFail.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');

  const storeDefaultFailHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      'antigravity:store-default-fail': { data: {}, hostRefreshed: false },
    },
  });
  const storeDefaultFailCtx = await storeDefaultFailHost.mountPlugin(
    {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'sdk-store-fail',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'dist/renderer.js' },
      permissions: {
        configBridge: {
          scopes: [{ scopeId: 'antigravity:store-default-fail', access: 'rw', maxBytes: 65536 }],
        },
      },
    },
    () => {}
  );
  const storeFail = await storeDefaultFailCtx.configBridge.invokeAction('antigravity:store-default-fail', 'refresh-server', { serverName: 's1' });
  assert.equal(storeFail.ok, false);
  assert.equal(storeFail.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
}));
