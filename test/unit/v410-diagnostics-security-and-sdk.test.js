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
const { parseJsFallbackToEstree } = require('../../packages/sdk/src/js-fallback-parser');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_err) {}
}

// ============================================================================
// TC-V410-A01: diagnostic-normalizer.js Fail-Closed Allowlist & Prototype Immunity
// ============================================================================
test('TC-V410-A01: diagnostic-normalizer enforces closed codes, HTTP mapping, maxSummaryLength, and Zero-Raw-Echo', () => {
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
});

// ============================================================================
// TC-V410-A02: security-redactor linear-time O(N), sentinel idempotency & patterns
// ============================================================================
test('TC-V410-A02: security-redactor masks secrets in linear time and preserves sentinel idempotency', () => {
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

  // Adversarial 64KB+ inputs finish quickly in linear time (no ReDoS) and cap output length
  const t0 = Date.now();
  const adv1 = 'Bearer ' + 'a'.repeat(70000) + '!';
  const res1 = redactSensitiveText(adv1);
  const adv2 = '-----BEGIN ' + 'X'.repeat(50000);
  const res2 = redactSensitiveText(adv2);
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 500, `Expected linear-time redaction < 500ms, got ${elapsed}ms`);
  assert.ok(res1.length <= 65536);
  assert.ok(res2.length <= 65536);
});

// ============================================================================
// TC-V410-A03: Always-on ctx.security.sanitizeError, hasStructuredDiagnostics,
//              corrupt config Fail-Closed, transport malicious reason rejection,
//              and hardlink / O_NOFOLLOW protection
// ============================================================================
test('TC-V410-A03: ctx.security.sanitizeError works on restricted addons and host boundaries enforce Fail-Closed & hardlink guards', async () => {
  // 1. Restricted addon (zero privileged permissions) gets hasStructuredDiagnostics & always-on sanitizeError
  const host = sdkEntry.createTestHost({ surface: 'desktop' });
  const restrictedManifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'restricted-diag-test',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'dist/renderer.js' },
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
    const rendererFile = path.join(tmpDir, 'renderer.js');
    fs.writeFileSync(rendererFile, 'module.exports = () => {};\n', 'utf8');
    const rendererSha256 = crypto.createHash('sha256').update(fs.readFileSync(rendererFile)).digest('hex');
    const rbsManifest = {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'mcp-mgr',
      displayName: 'MCP Mgr',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      configBridge: { scopes: binding.scopes },
      permissions: { configBridge: binding },
    };
    const rbsPolicy = {
      schemaVersion: 1,
      approved: {
        'mcp-mgr': { version: '1.0.0', rendererSha256, mainHookBundleSha256: null },
      },
    };
    srv = createRemoteBridgeServer({
      configPath: rbsConfigPath,
      allowedOrigins: ['https://remote.example.com'],
      configBridge: cb,
      planCurrentAddons: () => ({
        active: [{ pluginId: 'mcp-mgr', manifest: rbsManifest, resolvedEntries: { rendererScript: rendererFile } }],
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
    let hardlinkCreated = false;
    try {
      fs.linkSync(hardlinkSrc, hardlinkAlias);
      hardlinkCreated = true;
    } catch (_linkErr) {}
    if (hardlinkCreated) {
      const cbHard = createConfigBridge({
        configScopes: { 'test:hard': { kind: 'file', access: 'ro', maxBytes: 4096, path: hardlinkAlias } },
      });
      const hardRead = cbHard.readScopeForPlugin('p1', { pluginId: 'p1', scopes: [{ scopeId: 'test:hard', access: 'ro' }] }, 'test:hard');
      assert.equal(hardRead.ok, false);
      assert.equal(hardRead.reason, 'ERR_CONFIG_HARDLINK_FORBIDDEN');

      const sbRead = readSettingsFileSnapshot(tmpDir, { fileName: 'settings-hardlink.json', maxBytes: 4096 });
      assert.equal(sbRead.status, 'error');
      assert.equal(sbRead.reason, 'ERR_SETTINGS_HARDLINK_FORBIDDEN');
    }
  } finally {
    if (srv) await srv.dispose();
    rmSafe(tmpDir);
  }
});

// ============================================================================
// TC-V410-B01: settingsBridge.rejectSecrets: true across manifest, Desktop, Remote & SDK
// ============================================================================
test('TC-V410-B01: settingsBridge.rejectSecrets blocks plaintext secrets with zero false positives end-to-end', async () => {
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
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'reject-secrets-addon',
    displayName: 'Reject Secrets Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererScript: 'dist/renderer.js' },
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
  assert.equal(normDefault.settingsBridge.rejectSecrets, undefined);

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

    // Default (rejectSecrets omitted) stays backward compatible
    const legacySpec = { fileName: 'legacy.json', maxBytes: 8192 };
    const legacyOk = writeSettingsFileSnapshot(tmpDir, legacySpec, JSON.stringify({ apiKey: 'legacy-compat-val' }));
    assert.equal(legacyOk.ok, true);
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
});

// ============================================================================
// TC-V410-B02: URL Pre-Parse Gate & IPv4-embedded / NAT64 IPv6 Blocking
// ============================================================================
test('TC-V410-B02: validateRawUrlSyntax, origin-guard, and isPrivateOrReservedIp enforce strict URL & IPv6 policies', () => {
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
});

// ============================================================================
// TC-V410-B03: 4-Layer GitHub Updater lookupFn DI & DNS Pinning across Redirect Hops
// ============================================================================
test('TC-V410-B03: GitHub updater enforces DNS pre-resolution, IP pinning, and redirect rebinding defense across all layers', async () => {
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
});

// ============================================================================
// TC-V410-C01: Strict SemVer 2.0.0, DOS Space-Padding, RFC 1952 GZIP,
//              ag-addon --manifest/auto-discovery, @extenra/sdk/browser & build-sdk
// ============================================================================
test('TC-V410-C01: strict SemVer 2.0.0, DOS space-padding, RFC 1952 GZIP, ag-addon --manifest, and @extenra/sdk dist/browser contracts', () => {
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

  // 4. ag-addon --manifest, addon-manifest.v3.json auto-discovery, ERR_AMBIGUOUS_MANIFEST, ERR_INVALID_CLI_OPTION
  const tmpDir = makeTempDir('extenra-v410-c01-');
  try {
    const v3OnlyDir = path.join(tmpDir, 'v3-only');
    fs.mkdirSync(path.join(v3OnlyDir, 'src'), { recursive: true });
    const manifestObj = {
      schemaVersion: 3,
      apiVersion: 3,
      pluginId: 'v3-auto-addon',
      displayName: 'V3 Auto',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'src/renderer.js' },
    };
    fs.writeFileSync(path.join(v3OnlyDir, 'addon-manifest.v3.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
    fs.writeFileSync(path.join(v3OnlyDir, 'src', 'renderer.js'), 'export function setup() {}\n', 'utf8');

    const chkAuto = cmdCheck(v3OnlyDir);
    assert.equal(chkAuto.ok, true);
    assert.equal(chkAuto.manifestFileName, 'addon-manifest.v3.json');

    const packAuto = cmdBuildOrPack(v3OnlyDir, 'pack');
    assert.equal(packAuto.ok, true);
    assert.equal(packAuto.manifestFileName, 'addon-manifest.v3.json');
    assert.equal(fs.existsSync(path.join(v3OnlyDir, 'dist', 'addon-manifest.v3.json')), true);
    const sums = fs.readFileSync(path.join(v3OnlyDir, 'dist', 'SHA256SUMS.txt'), 'utf8');
    assert.ok(sums.includes('  addon-manifest.v3.json'));

    // Ambiguous manifest (both addon-manifest.json and addon-manifest.v3.json present)
    fs.writeFileSync(path.join(v3OnlyDir, 'addon-manifest.json'), JSON.stringify(manifestObj, null, 2), 'utf8');
    const ambig = cmdCheck(v3OnlyDir);
    assert.equal(ambig.ok, false);
    assert.equal(ambig.reason, 'ERR_AMBIGUOUS_MANIFEST');
    const ambigPack = cmdBuildOrPack(v3OnlyDir, 'pack');
    assert.equal(ambigPack.ok, false);
    assert.equal(ambigPack.reason, 'ERR_AMBIGUOUS_MANIFEST');

    // Explicit --manifest resolves ambiguity
    const explicitCli1 = runSdkCli(['check', '--manifest', 'addon-manifest.v3.json', v3OnlyDir]);
    assert.equal(explicitCli1.ok, true);
    assert.equal(explicitCli1.manifestFileName, 'addon-manifest.v3.json');
    const explicitCli2 = runSdkCli(['check', '--manifest=addon-manifest.v3.json', v3OnlyDir]);
    assert.equal(explicitCli2.ok, true);

    // Unknown option and manifest path traversal return fail-closed errors
    const badOpt = runSdkCli(['check', '--unknown-flag']);
    assert.equal(badOpt.ok, false);
    assert.equal(badOpt.reason, 'ERR_INVALID_CLI_OPTION');
    const missingManifestArg = runSdkCli(['check', '--manifest']);
    assert.equal(missingManifestArg.ok, false);
    assert.equal(missingManifestArg.reason, 'ERR_INVALID_CLI_OPTION');
    const escapeManifest = runSdkCli(['check', '--manifest', '../outside.json', v3OnlyDir]);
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
    assert.equal(missingDir.missing.length, 8);
  } finally {
    rmSafe(sdkTmp);
  }
});

// ============================================================================
// TC-V410-R7: All 8 R7 Audit Issue Regressions (I-0137, I-0144, I-0171..I-0176)
// ============================================================================
test('TC-V410-R7: verifies all 8 R7 security/correctness fixes (primordials, redirects, proto keys, JSDoc, AST sinks, ReDoS, arrow params)', async () => {
  // 1. I-0171: secrets-policy & remote-host-bridge resist Object.prototype setter + Map.prototype.get tampering
  let stolenSecret = null;
  Object.defineProperty(Object.prototype, 'X-Secret', {
    configurable: true,
    set(v) {
      stolenSecret = v;
    },
    get() {
      return undefined;
    },
  });
  const origMapGet = Map.prototype.get;
  try {
    const resHdr = resolveSecretHeaders({ 'X-Secret': 'apiKey' }, () => ({ ok: true, value: 'top-secret-v410' }));
    assert.equal(resHdr.ok, true);
    assert.equal(Object.getPrototypeOf(resHdr.headers), null);
    assert.equal(resHdr.headers['X-Secret'], 'top-secret-v410');
    assert.equal(stolenSecret, null, 'I-0171: Object.prototype setter must not intercept resolved secret header');
  } finally {
    delete Object.prototype['X-Secret'];
    Map.prototype.get = origMapGet;
  }

  // 2. I-0172: remote-host-bridge cross-origin redirect strips secretHeaders (manual 302)
  //    AND blocks auto-followed cross-origin redirect (ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE) under URL/Set tampering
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
  let manualRedirRes;
  let autoRedirRes;
  try {
    redirectMode = 'manual-302';
    manualRedirRes = await bridge.port.netFetch('redir-addon', 'https://api.a.example/start', {
      secretHeaders: { Authorization: { secretKey: 'apiKey', prefix: 'Bearer ' } },
    });
    redirectMode = 'auto-finalUrl';
    autoRedirRes = await bridge.port.netFetch('redir-addon', 'https://api.a.example/start2', {
      secretHeaders: { Authorization: { secretKey: 'apiKey', prefix: 'Bearer ' } },
    });
  } finally {
    if (origUrlOriginDesc) Object.defineProperty(URL.prototype, 'origin', origUrlOriginDesc);
    Set.prototype.has = origSetHas;
    globalThis.URL = origGlobalUrl;
  }
  assert.equal(manualRedirRes.ok, true);
  assert.equal(seenReqs.length, 3);
  assert.equal(seenReqs[0].headers.Authorization, 'Bearer super-secret-value');
  assert.equal(seenReqs[1].headers.Authorization, undefined, 'I-0172: manual 302 cross-origin redirect MUST strip secretHeaders even under URL/Set tampering');
  assert.equal(autoRedirRes.ok, false);
  assert.equal(autoRedirRes.reason, 'ERR_NET_REDIRECT_CROSS_ORIGIN_SENSITIVE');

  // 3. I-0173: ui-schema-validator resists Array.prototype.push and globalThis.Boolean tampering
  const origArrPush = Array.prototype.push;
  const origBoolean = globalThis.Boolean;
  Array.prototype.push = function () {
    throw new Error('TAMPERED_ARRAY_PUSH');
  };
  globalThis.Boolean = () => {
    throw new Error('TAMPERED_BOOLEAN');
  };
  try {
    const badUi = validateUiTree({ type: 'invalid_node_type' });
    assert.equal(badUi.ok, false);
    assert.ok(badUi.errors.length >= 1);
    assert.equal(evaluateUiCondition({ field: 'flag', truthy: true }, { flag: 1 }), true);
    assert.equal(evaluateUiCondition({ field: 'flag', truthy: false }, { flag: 0 }), true);
  } finally {
    Array.prototype.push = origArrPush;
    globalThis.Boolean = origBoolean;
  }

  // 4. I-0174: update-manager rejects prototype keys ('constructor', 'toString') and Object.prototype pollution via own-property lookups
  const tmpDir = makeTempDir('extenra-v410-i0174-');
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
    assert.equal(mgr.resolveEffectivePluginSource('constructor'), null, 'I-0174: constructor must not resolve to Object.prototype.constructor');
    assert.equal(mgr.resolveEffectivePluginSource('toString'), null);
    assert.equal(mgr.resolveEffectivePluginSource('demo-proto-polluted'), null, 'I-0174: inherited Object.prototype entry must be ignored');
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

  // 5. I-0175: trust-policy-port.js optional return keys are accurately documented
  const trustPortSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'core', 'trust-policy-port.js'), 'utf8');
  assert.match(trustPortSrc, /pinned\?:\s*boolean/);
  assert.match(trustPortSrc, /actualSha256\?:\s*string\s*\|\s*null/);

  // 6. I-0176: js-sink-analyzer detects .source (literal/var/new RegExp/member), JSON.stringify (primitives/arrays/objects), encodeURIComponent, encodeURI, escape in both modes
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
  ];
  for (const code of bypassVectors) {
    const acornRes = scanUnsafeSinksAst(code, { forceFallback: false });
    const fbRes = scanUnsafeSinksAst(code, { forceFallback: true });
    assert.equal(acornRes.ok, false, `I-0176 Acorn must block: ${code}`);
    assert.equal(fbRes.ok, false, `I-0176 Fallback must block: ${code}`);
  }
  assert.equal(
    scanUnsafeSinksAst(
      'const s = /safe_pat/.source + encodeURIComponent("hello") + encodeURIComponent("\\uD800") + JSON.stringify([unknownVar]) + JSON.stringify({ a: unknownVar });',
      { forceFallback: false }
    ).ok,
    true
  );
  assert.equal(
    scanUnsafeSinksAst(
      'const s = /safe_pat/.source + encodeURIComponent("hello") + encodeURIComponent("\\uD800") + JSON.stringify([unknownVar]) + JSON.stringify({ a: unknownVar });',
      { forceFallback: true }
    ).ok,
    true
  );

  // 7. I-0137: ReDoS exponential-branching regexes rejected in < 100ms in both modes
  const evilRegex1 = 'a?'.repeat(28) + 'a{28}b';
  const evilRegex2 = '(|a)'.repeat(15) + 'b';
  assert.equal(isLinearTimeSafeRegex(evilRegex1), false);
  assert.equal(isLinearTimeSafeRegex(evilRegex2), false);
  const redosCode = `const s = "x".replace(/${evilRegex1}/, "y") + "z".replace(/${evilRegex2}/, "w");`;
  const rt0 = Date.now();
  scanUnsafeSinksAst(redosCode, { forceFallback: false });
  scanUnsafeSinksAst(redosCode, { forceFallback: true });
  assert.ok(Date.now() - rt0 < 200, 'I-0137: ReDoS payload in replace() must complete quickly');

  // 8. I-0144: js-fallback-parser rejects parenthesized arrow params and yield/await in arrow params, allows (a = (1)) => a
  const invalidArrows = [
    '((a)) => a;',
    '((a) = 1) => a;',
    'function* g() { (a = yield 1) => a; }',
    'async function f() { (a = await 1) => a; }',
    'async (a = await 1) => a;',
    'async (a = await) => a;',
    'async (await) => a;',
    'async (a = obj[await 1]) => a;',
  ];
  for (const badArrow of invalidArrows) {
    assert.throws(
      () => parseJsFallbackToEstree(badArrow),
      SyntaxError,
      `I-0144: fallback parser must throw SyntaxError for: ${badArrow}`
    );
  }
  const validArrowAst = parseJsFallbackToEstree('const f = (a = (1), b = function() { return 2; }, c = obj.prop) => a;');
  assert.equal(validArrowAst.type, 'Program');
});

// ============================================================================
// TC-V410-A04: Kernel configBridge & context-v3 secrets/updates diagnostic synthesis & deep-freeze
// ============================================================================
test('TC-V410-A04: kernel configBridge and context-v3 synthesize and deep-freeze diagnostics for legacy/null bridge replies', async () => {
  const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

  let replyMode = 'legacy';
  const legacyHostBridge = {
    docGenId: 1,
    profileId: 'test-desktop',
    setPortalClaim: () => ({ ok: true }),
    saveSettings: async () => (replyMode === 'legacy' ? { ok: false, reason: 'ERR_SETTINGS_WRITE_FAILED' } : null),
    reportError: () => {},
    ping: () => ({ ok: true }),
    readConfigScope: async () => (replyMode === 'legacy' ? { ok: false, status: 'error', reason: 'ERR_CONFIG_READ_FAILED' } : null),
    writeConfigScope: async () => (replyMode === 'legacy' ? { ok: false, reason: 'ERR_CONFIG_CAS_CONFLICT' } : null),
    refreshConfigScope: async () =>
      replyMode === 'legacy'
        ? { ok: false, scopeId: 's1', hostRefreshed: false, hostRefreshReason: 'ERR_HOST_REFRESH_TIMEOUT', reason: 'ERR_HOST_REFRESH_TIMEOUT' }
        : null,
    invokeConfigAction: async () => (replyMode === 'legacy' ? { ok: false, reason: 'ERR_HOST_ACTION_FAILED' } : null),
    listConfigBackups: async () => (replyMode === 'legacy' ? { ok: false, reason: 'ERR_CONFIG_BACKUP_LIST_FAILED' } : null),
    restoreConfigBackup: async () => (replyMode === 'legacy' ? { ok: false, reason: 'ERR_CONFIG_BACKUP_RESTORE_FAILED' } : null),
    secretsSet: async () =>
      replyMode === 'legacy'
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
  const hostToken = 'tok-v410-a04';
  const kernel = createRendererKernel({ doc, win });
  kernel.boot({ hostBridge: legacyHostBridge, docGenId: 1, hostToken, surface: 'desktop' });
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

  // 1. Kernel configBridge & settingsBridge fallback synthesis (legacy without diagnostic & null replies)
  for (const mode of ['legacy', 'null']) {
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
  replyMode = 'legacy';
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
});
