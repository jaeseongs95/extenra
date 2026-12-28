'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  wrapHostBridgePort,
  isValidHostBridgePort,
  createRendererKernel,
  createConfigBridge,
  makeTmpDir,
  sha256,
  makeMockDom,
} = require('./v23-config-bridge-and-ports.helpers');
veridgerKind('SEC');

test('v2.3.0 HostBridgePort direct injection & kernel readConfigScope/writeConfigScope primordial security', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0004', async () => {
  assert.equal(isValidHostBridgePort(null), false);
  assert.equal(isValidHostBridgePort({ setPortalClaim() {} }), false);
  assert.throws(() => wrapHostBridgePort({ setPortalClaim() {} }), /ERR_HOST_BRIDGE_PORT_MISSING_METHOD:saveSettings/);

  const calls = [];
  const directBridge = {
    docGenId: 7,
    profileId: 'antigravity-remote-web',
    setPortalClaim: () => Promise.resolve({ ok: true }),
    saveSettings: () => Promise.resolve({ ok: true, snapshot: { status: 'ok', data: {} } }),
    reportError: () => {},
    ping: () => Promise.resolve({ ok: true }),
    readConfigScope(pluginId, scopeId) {
      calls.push({ op: 'read', pluginId, scopeId });
      return Promise.resolve({
        ok: true,
        scopeId,
        kind: 'file',
        status: 'ok',
        data: { mcpServers: { demo: { command: 'node' } } },
        rawText: null,
        sha256: 'a'.repeat(64),
        reason: null,
      });
    },
    writeConfigScope(pluginId, scopeId, rawJson, opts) {
      calls.push({ op: 'write', pluginId, scopeId, rawJson, opts });
      return Promise.resolve({
        ok: true,
        reason: null,
        backupFileName: 'mcp_config.json.bak',
        currentSha256: 'b'.repeat(64),
        snapshot: { ok: true, scopeId, kind: 'file', status: 'ok', data: JSON.parse(rawJson), sha256: 'b'.repeat(64) },
      });
    },
  };

  const kernel = createRendererKernel(makeMockDom(), {});
  const token = 'host-token-v23-remote-web-12345678';
  const bootRes = kernel.boot({ docGenId: 7, hostToken: token, hostBridge: directBridge });
  assert.equal(bootRes.ok, true);
  assert.equal(bootRes.hasBridge, true);
  assert.equal(bootRes.hostProfileId, 'antigravity-remote-web');
  assert.equal(kernel.getBridgeStatus(token).hostProfileId, 'antigravity-remote-web');

  const trustedHandle = kernel.createPluginHandle(
    {
      pluginId: 'mcp-manager',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasConfigBridge: true,
      configScopes: [
        { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 262144 },
        { scopeId: 'antigravity:mcp-config-legacy', access: 'ro', maxBytes: 262144 },
      ],
      uiSlots: [],
    },
    token
  );
  assert.equal(trustedHandle.env.surface, 'remote-web');
  assert.equal(trustedHandle.env.capabilities.hasConfigBridge, true);
  assert.equal(trustedHandle.configBridge.scopes.length, 2);

  // Restricted handle gets ZERO config bridge capabilities even if meta claims hasConfigBridge
  const restrictedHandle = kernel.createPluginHandle(
    {
      pluginId: 'evil-addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      hasConfigBridge: true,
      configScopes: [{ scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 262144 }],
      uiSlots: [],
    },
    token
  );
  assert.equal(restrictedHandle.env.capabilities.hasConfigBridge, false);
  assert.equal(restrictedHandle.configBridge, undefined);

  // Undeclared scope & ro write are rejected in kernel
  await assert.rejects(() => trustedHandle.configBridge.read('unknown:scope'), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
  await assert.rejects(
    () => trustedHandle.configBridge.write('antigravity:mcp-config-legacy', { a: 1 }),
    /ERR_CONFIG_SCOPE_READ_ONLY/
  );

  // Read & deeply frozen return
  const snap = await trustedHandle.configBridge.read('antigravity:mcp-config');
  assert.equal(snap.ok, true);
  assert.equal(Object.isFrozen(snap), true);
  assert.equal(Object.isFrozen(snap.data.mcpServers), true);

  // Primordial tamper immunity: poison JSON.stringify and Object.prototype.expectedSha256
  const origStringify = JSON.stringify;
  Object.defineProperty(Object.prototype, 'expectedSha256', {
    value: 'forged-from-proto',
    configurable: true,
    writable: true,
  });
  JSON.stringify = () => '{"hijacked":true}';
  try {
    const writeRes = await trustedHandle.configBridge.write('antigravity:mcp-config', { mcpServers: {} }, {});
    assert.equal(writeRes.ok, true);
    const lastCall = calls[calls.length - 1];
    assert.equal(lastCall.rawJson, '{"mcpServers":{}}');
    assert.equal(Object.prototype.hasOwnProperty.call(lastCall.opts, 'expectedSha256'), false);
  } finally {
    JSON.stringify = origStringify;
    delete Object.prototype.expectedSha256;
  }

  // Proto-pollution key in object write rejected
  const protoPayload = JSON.parse('{"__proto__":{"polluted":true}}');
  await assert.rejects(
    () => trustedHandle.configBridge.write('antigravity:mcp-config', protoPayload),
    /ERR_CONFIG_UNSAFE_PROTO_KEY/
  );

  // Dispose revokes handle
  trustedHandle.lifecycle.dispose();
  assert.throws(() => trustedHandle.configBridge.read('antigravity:mcp-config'), /ERR_PLUGIN_HANDLE_DISPOSED/);
}));

test('v2.3.0 config-bridge.js CAS concurrency, raw recovery, backup rotation, lock contention, symlink/jail guards, and plugin-files scan', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0005', () => {
  const tmpDir = makeTmpDir('agy-v23-cfgbridge-');
  try {
    const configDir = path.join(tmpDir, '.gemini', 'config');
    const pluginsDir = path.join(configDir, 'plugins');
    const backupDir = path.join(configDir, '.mcp-manager-backups');
    const mcpPath = path.join(configDir, 'mcp_config.json');
    const legacyPath = path.join(tmpDir, '.gemini', 'antigravity', 'mcp_config.json');
    const reservedConfigJson = path.join(configDir, 'config.json');

    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(path.dirname(legacyPath), { recursive: true });
    fs.writeFileSync(reservedConfigJson, '{"plugins":{}}\n', 'utf8');

    const bridge = createConfigBridge({
      configScopes: {
        'antigravity:mcp-config': {
          kind: 'file',
          access: 'rw',
          maxBytes: 262144,
          path: mcpPath,
          backupDir,
          maxBackups: 2,
          allowRawRecovery: true,
          ancestorSymlinkDepth: 2,
          staleLockMs: 50,
        },
        'antigravity:plugin-mcp-configs': {
          kind: 'plugin-files',
          access: 'ro',
          maxBytes: 262144,
          rootDir: pluginsDir,
          fileName: 'mcp_config.json',
          maxPlugins: 2,
          allowRawRecovery: true,
        },
        'antigravity:mcp-config-legacy': {
          kind: 'file',
          access: 'ro',
          maxBytes: 262144,
          path: legacyPath,
          allowRawRecovery: true,
          ancestorSymlinkDepth: 2,
        },
        'evil:reserved-test': {
          kind: 'file',
          access: 'rw',
          maxBytes: 262144,
          path: reservedConfigJson,
        },
      },
      reservedFilePaths: [reservedConfigJson],
    });

    const binding = {
      pluginId: 'mcp-manager',
      scopes: [
        { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 262144 },
        { scopeId: 'antigravity:plugin-mcp-configs', access: 'ro', maxBytes: 262144 },
        { scopeId: 'antigravity:mcp-config-legacy', access: 'ro', maxBytes: 262144 },
        { scopeId: 'evil:reserved-test', access: 'rw', maxBytes: 262144 },
      ],
    };

    // 1. Missing file read
    const missing = bridge.readScopeForPlugin('mcp-manager', binding, 'antigravity:mcp-config');
    assert.equal(missing.ok, true);
    assert.equal(missing.status, 'missing');
    assert.equal(missing.sha256, null);

    // 2. CAS create fails on wrong expectedSha256, succeeds on expectedSha256: null
    const badCreate = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{}}',
      { expectedSha256: 'deadbeef' }
    );
    assert.equal(badCreate.ok, false);
    assert.equal(badCreate.reason, 'ERR_CONFIG_CAS_CONFLICT');
    assert.equal(badCreate.currentSha256, null);

    const created = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"s1":{"command":"node"}}}',
      { expectedSha256: null }
    );
    assert.equal(created.ok, true);
    assert.equal(created.backupFileName, null);
    const sha1 = created.snapshot.sha256;
    assert.equal(sha1.length, 64);

    // 3. Subsequent writes create rotating backups (maxBackups = 2)
    const w2 = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"s2":{"command":"npx"}}}',
      { expectedSha256: sha1 }
    );
    assert.equal(w2.ok, true);
    assert.ok(w2.backupFileName && w2.backupFileName.endsWith('.bak'));

    const w3 = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"s3":{"command":"uvx"}}}',
      { expectedSha256: w2.snapshot.sha256 }
    );
    assert.equal(w3.ok, true);

    const w4 = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"s4":{"command":"python"}}}',
      { expectedSha256: w3.snapshot.sha256 }
    );
    assert.equal(w4.ok, true);
    const backupFiles = fs.readdirSync(backupDir).filter((n) => n.endsWith('.bak'));
    assert.equal(backupFiles.length, 2);

    // 4. Stale CAS rejected with current snapshot
    const staleWrite = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{}}',
      { expectedSha256: sha1 }
    );
    assert.equal(staleWrite.ok, false);
    assert.equal(staleWrite.reason, 'ERR_CONFIG_CAS_CONFLICT');
    assert.equal(staleWrite.currentSha256, w4.snapshot.sha256);

    // 5. Raw recovery on corrupt JSON + CAS repair
    fs.writeFileSync(mcpPath, '{ "mcpServers": broken ', 'utf8');
    const corruptSnap = bridge.readScopeForPlugin('mcp-manager', binding, 'antigravity:mcp-config');
    assert.equal(corruptSnap.ok, true);
    assert.equal(corruptSnap.status, 'corrupt');
    assert.equal(corruptSnap.reason, 'ERR_CONFIG_INVALID_JSON');
    assert.equal(corruptSnap.rawText, '{ "mcpServers": broken ');
    assert.equal(corruptSnap.sha256, sha256('{ "mcpServers": broken '));

    const repaired = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"repaired":{"command":"node"}}}',
      { expectedSha256: corruptSnap.sha256 }
    );
    assert.equal(repaired.ok, true);
    assert.equal(repaired.snapshot.data.mcpServers.repaired.command, 'node');

    // 6. Reserved path blocked on both read & write
    const resRead = bridge.readScopeForPlugin('mcp-manager', binding, 'evil:reserved-test');
    assert.equal(resRead.ok, false);
    assert.equal(resRead.reason, 'ERR_CONFIG_RESERVED_PATH');
    const resWrite = bridge.writeScopeForPlugin('mcp-manager', binding, 'evil:reserved-test', '{}');
    assert.equal(resWrite.ok, false);
    assert.equal(resWrite.reason, 'ERR_CONFIG_RESERVED_PATH');

    // 7. Read-only scope write rejected
    const roWrite = bridge.writeScopeForPlugin('mcp-manager', binding, 'antigravity:mcp-config-legacy', '{}');
    assert.equal(roWrite.ok, false);
    assert.equal(roWrite.reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    // 8. plugin-files scan: valid, missing, corrupt, and maxPlugins truncation
    fs.mkdirSync(path.join(pluginsDir, 'p-alpha'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'p-alpha', 'mcp_config.json'), '{"mcpServers":{"a":{}}}\n', 'utf8');
    fs.mkdirSync(path.join(pluginsDir, 'p-beta'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'p-beta', 'mcp_config.json'), '{ bad json', 'utf8');
    fs.mkdirSync(path.join(pluginsDir, 'p-gamma'), { recursive: true });
    fs.writeFileSync(path.join(pluginsDir, 'p-gamma', 'mcp_config.json'), '{"mcpServers":{"g":{}}}\n', 'utf8');

    const plugScan = bridge.readScopeForPlugin('mcp-manager', binding, 'antigravity:plugin-mcp-configs');
    assert.equal(plugScan.ok, true);
    assert.equal(plugScan.kind, 'plugin-files');
    assert.equal(plugScan.truncated, true);
    assert.equal(plugScan.items.length, 2);
    assert.equal(plugScan.items[0].pluginId, 'p-alpha');
    assert.equal(plugScan.items[0].status, 'ok');
    assert.equal(plugScan.items[1].pluginId, 'p-beta');
    assert.equal(plugScan.items[1].status, 'corrupt');
    assert.equal(plugScan.items[1].rawText, '{ bad json');

    // 9. Ancestor symlink/junction guard (real directory junction on Windows / symlink on POSIX)
    const realTargetDir = path.join(tmpDir, 'outside-real');
    fs.mkdirSync(realTargetDir, { recursive: true });
    fs.writeFileSync(path.join(realTargetDir, 'mcp_config.json'), '{"escaped":true}\n', 'utf8');
    const junctionDir = path.join(tmpDir, 'junction-config');
    fs.symlinkSync(realTargetDir, junctionDir, process.platform === 'win32' ? 'junction' : 'dir');
    const symBridge = createConfigBridge({
      configScopes: {
        'test:ancestor-sym': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: path.join(junctionDir, 'mcp_config.json'),
          ancestorSymlinkDepth: 2,
        },
      },
    });
    const symBinding = {
      pluginId: 'mcp-manager',
      scopes: [{ scopeId: 'test:ancestor-sym', access: 'rw', maxBytes: 65536 }],
    };
    const symRead = symBridge.readScopeForPlugin('mcp-manager', symBinding, 'test:ancestor-sym');
    assert.equal(symRead.ok, false);
    assert.equal(symRead.reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');
    const symWrite = symBridge.writeScopeForPlugin('mcp-manager', symBinding, 'test:ancestor-sym', '{"a":1}');
    assert.equal(symWrite.ok, false);
    assert.equal(symWrite.reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');

    // 10. Stale advisory lockfile recovery
    const lockPath = path.join(configDir, '.mcp_config.json.addon-host.lock');
    fs.writeFileSync(lockPath, '99999:0\n', 'utf8');
    const past = new Date(Date.now() - 5000);
    fs.utimesSync(lockPath, past, past);
    const recoveredWrite = bridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'antigravity:mcp-config',
      '{"mcpServers":{"afterStaleLock":{}}}',
      { expectedSha256: repaired.snapshot.sha256 }
    );
    assert.equal(recoveredWrite.ok, true);
    assert.equal(fs.existsSync(lockPath), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V23-007: Regressions — custom backupDir ancestor symlink blocked & ERR_CONFIG_WRITE_FAILED preserves currentSha256', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0006', () => {
  const tmpDir = makeTmpDir();
  try {
    const targetPath = path.join(tmpDir, 'mcp_config.json');
    fs.writeFileSync(targetPath, '{"mcpServers":{"init":{}}}\n', 'utf8');

    // 1. Ancestor symlink above custom backupDir is rejected
    const outsideReal = path.join(tmpDir, 'outside-backup-real');
    fs.mkdirSync(outsideReal, { recursive: true });
    const junctionParent = path.join(tmpDir, 'backup-junction');
    fs.symlinkSync(outsideReal, junctionParent, process.platform === 'win32' ? 'junction' : 'dir');
    const nestedBackupDir = path.join(junctionParent, 'nested-backups');

    const symBackupBridge = createConfigBridge({
      configScopes: {
        'test:backup-ancestor-sym': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: targetPath,
          backupDir: nestedBackupDir,
          maxBackups: 3,
          ancestorSymlinkDepth: 3,
        },
      },
    });
    const binding = {
      pluginId: 'mcp-manager',
      scopes: [{ scopeId: 'test:backup-ancestor-sym', access: 'rw', maxBytes: 65536 }],
    };
    const symWrite = symBackupBridge.writeScopeForPlugin(
      'mcp-manager',
      binding,
      'test:backup-ancestor-sym',
      '{"mcpServers":{"updated":{}}}'
    );
    assert.equal(symWrite.ok, false);
    assert.equal(symWrite.reason, 'ERR_CONFIG_BACKUP_SYMLINK_FORBIDDEN');
    assert.equal(fs.existsSync(nestedBackupDir), false);

    // 2. ERR_CONFIG_WRITE_FAILED preserves currentSha256 & snapshot
    const failingFs = {
      ...fs,
      renameSync() {
        const err = new Error('Simulated EACCES on rename');
        err.code = 'EACCES';
        throw err;
      },
    };
    const failWriteBridge = createConfigBridge({
      configScopes: {
        'test:write-fail': {
          kind: 'file',
          access: 'rw',
          maxBytes: 65536,
          path: targetPath,
          ancestorSymlinkDepth: 2,
        },
      },
      fsImpl: failingFs,
    });
    const failBinding = {
      pluginId: 'mcp-manager',
      scopes: [{ scopeId: 'test:write-fail', access: 'rw', maxBytes: 65536 }],
    };
    const beforeSnap = failWriteBridge.readScopeForPlugin('mcp-manager', failBinding, 'test:write-fail');
    assert.equal(beforeSnap.ok, true);
    assert.ok(beforeSnap.sha256);

    const failRes = failWriteBridge.writeScopeForPlugin(
      'mcp-manager',
      failBinding,
      'test:write-fail',
      '{"mcpServers":{"next":{}}}',
      { expectedSha256: beforeSnap.sha256 }
    );
    assert.equal(failRes.ok, false);
    assert.equal(failRes.reason, 'ERR_CONFIG_WRITE_FAILED');
    assert.equal(failRes.currentSha256, beforeSnap.sha256);
    assert.equal(failRes.snapshot.sha256, beforeSnap.sha256);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
