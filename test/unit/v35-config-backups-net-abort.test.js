'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const assert = require('node:assert/strict');

const { createTestHost } = require('../../packages/sdk/src');
const { createConfigBridge, deriveScopeDisplayPath } = require('../../src/runtime/main/config-bridge');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('TC-V35-CFG-01: config-bridge deriveScopeDisplayPath, sibling metaFileName, listBackupsForPlugin, restoreBackupForPlugin, and getStatus metadata', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0171', async () => {
  const tmpDir = makeTempDir('extenra-v35-cfg-');
  try {
    const cfgPath = path.join(tmpDir, 'mcp_config.json');
    const backupDir = path.join(tmpDir, 'backups');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(path.join(pluginsDir, 'my-plugin'), { recursive: true });
    fs.writeFileSync(cfgPath, '{"mcpServers":{"a":{"command":"node"}}}', 'utf8');
    fs.writeFileSync(path.join(pluginsDir, 'my-plugin', 'mcp_config.json'), '{"mcpServers":{}}', 'utf8');
    fs.writeFileSync(
      path.join(pluginsDir, 'my-plugin', 'plugin.json'),
      JSON.stringify({ displayName: 'My Plugin', version: '2.1.0' }),
      'utf8'
    );

    // deriveScopeDisplayPath checks
    assert.equal(deriveScopeDisplayPath({ displayPath: '~/.custom/path.json' }), '~/.custom/path.json');
    assert.ok(deriveScopeDisplayPath({ kind: 'file', path: cfgPath }).endsWith('/mcp_config.json'));
    assert.ok(
      deriveScopeDisplayPath({ kind: 'plugin-files', rootDir: pluginsDir, fileName: 'mcp_config.json' }).endsWith(
        '/plugins/<plugin>/mcp_config.json'
      )
    );
    assert.equal(deriveScopeDisplayPath({}), null);

    let refreshCount = 0;
    const bridge = createConfigBridge({
      configScopes: {
        main: {
          kind: 'file',
          access: 'rw',
          path: cfgPath,
          backupDir,
          maxBackups: 5,
          postWriteRpc: { rpcPath: '/refresh' },
          scopeActions: { ping: { access: 'ro', method: 'Ping', kind: 'state-map' } },
        },
        plugins: {
          kind: 'plugin-files',
          access: 'ro',
          rootDir: pluginsDir,
          fileName: 'mcp_config.json',
          metaFileName: 'plugin.json',
        },
      },
      postWriteRpcRunner: async () => {
        refreshCount += 1;
        return { hostRefreshed: true, hostRefreshReason: null };
      },
    });

    const st = bridge.getStatus();
    assert.equal(st.scopeCount, 2);
    const mainMeta = st.scopes.find((s) => s.scopeId === 'main');
    assert.equal(mainMeta.supportsRefresh, true);
    assert.equal(mainMeta.supportsBackups, true);
    assert.deepEqual(mainMeta.actions, ['ping']);
    assert.ok(mainMeta.displayPath.endsWith('/mcp_config.json'));

    const rwBinding = { scopes: [{ scopeId: 'main', access: 'rw' }, { scopeId: 'plugins', access: 'ro' }] };
    const roBinding = { scopes: [{ scopeId: 'main', access: 'ro' }] };

    // Plugin-files sibling metadata read
    const pfSnap = bridge.readScopeForPlugin('p1', rwBinding, 'plugins');
    assert.equal(pfSnap.ok, true);
    assert.equal(pfSnap.items.length, 1);
    assert.deepEqual(pfSnap.items[0].meta, { displayName: 'My Plugin', version: '2.1.0' });

    // Missing backup dir initially -> ok: true, backups: []
    const emptyBackups = bridge.listBackupsForPlugin('p1', rwBinding, 'main');
    assert.equal(emptyBackups.ok, true);
    assert.deepEqual(emptyBackups.backups, []);

    // Write new version -> creates backup of v1
    const r1 = bridge.readScopeForPlugin('p1', rwBinding, 'main');
    const w1 = await bridge.writeScopeForPluginWithRefresh(
      'p1',
      rwBinding,
      'main',
      '{"mcpServers":{"b":{"command":"python"}}}',
      { expectedSha256: r1.sha256 }
    );
    assert.equal(w1.ok, true);
    assert.ok(w1.backupFileName);

    const listed = bridge.listBackupsForPlugin('p1', rwBinding, 'main');
    assert.equal(listed.ok, true);
    assert.equal(listed.backups.length, 1);
    assert.equal(listed.backups[0].fileName, w1.backupFileName);

    // CAS mismatch blocks restore
    const badCas = await bridge.restoreBackupForPlugin('p1', rwBinding, 'main', {
      backupFileName: w1.backupFileName,
      expectedSha256: 'deadbeef',
    });
    assert.equal(badCas.ok, false);
    assert.equal(badCas.reason, 'ERR_CONFIG_CAS_CONFLICT');

    // Invalid filename traversal blocks restore
    const badName = await bridge.restoreBackupForPlugin('p1', rwBinding, 'main', { backupFileName: '../evil.bak' });
    assert.equal(badName.ok, false);
    assert.equal(badName.reason, 'ERR_CONFIG_INVALID_BACKUP_NAME');

    // Valid restore succeeds & triggers refresh
    const restored = await bridge.restoreBackupForPlugin('p1', rwBinding, 'main', {
      backupFileName: w1.backupFileName,
      expectedSha256: w1.currentSha256,
    });
    assert.equal(restored.ok, true);
    assert.equal(restored.restoredFrom, w1.backupFileName);
    assert.equal(restored.snapshot.data.mcpServers.a.command, 'node');
    assert.ok(refreshCount >= 2);

    // Guard & boundary branches for config-bridge backups + displayPath home shortening
    assert.equal(deriveScopeDisplayPath({ kind: 'file', path: os.homedir() }), '~');
    assert.equal(deriveScopeDisplayPath({ kind: 'file', path: path.join(os.homedir(), 'foo', 'bar.json') }), '~/foo/bar.json');
    assert.equal(bridge.listBackupsForPlugin('p1', roBinding, 'main').reason, 'ERR_CONFIG_SCOPE_READ_ONLY');
    assert.equal(bridge.listBackupsForPlugin('p1', rwBinding, '').reason, 'ERR_INVALID_CONFIG_SCOPE_ID');
    assert.equal(bridge.listBackupsForPlugin('p1', rwBinding, 'missing').reason, 'ERR_CONFIG_SCOPE_NOT_DECLARED');
    assert.equal((await bridge.restoreBackupForPlugin('p1', roBinding, 'main')).reason, 'ERR_CONFIG_SCOPE_READ_ONLY');
    assert.equal((await bridge.restoreBackupForPlugin('p1', { scopes: [{ scopeId: 'plugins', access: 'rw' }] }, 'plugins')).reason, 'ERR_CONFIG_SCOPE_READ_ONLY');

    // Missing backup file + corrupt backup file + default latest backup restore + no-backupDir scope
    assert.equal((await bridge.restoreBackupForPlugin('p1', rwBinding, 'main', { backupFileName: 'mcp_config.json.2099-01-01T00-00-00-000Z.00000000.bak' })).reason, 'ERR_CONFIG_BACKUP_NOT_FOUND');
    fs.writeFileSync(path.join(backupDir, 'mcp_config.json.2099-01-01T00-00-00-000Z.deadbeef.bak'), '{corrupt', 'utf8');
    assert.equal((await bridge.restoreBackupForPlugin('p1', rwBinding, 'main', { backupFileName: 'mcp_config.json.2099-01-01T00-00-00-000Z.deadbeef.bak' })).reason, 'ERR_CONFIG_INVALID_JSON');
    fs.unlinkSync(path.join(backupDir, 'mcp_config.json.2099-01-01T00-00-00-000Z.deadbeef.bak'));
    const defaultRestored = await bridge.restoreBackupForPlugin('p1', rwBinding, 'main');
    assert.equal(defaultRestored.ok, true);

    const noBackupFile = path.join(tmpDir, 'nobackup.json');
    const fileAsBackupDir = path.join(tmpDir, 'notadir');
    fs.writeFileSync(noBackupFile, '{}', 'utf8');
    fs.writeFileSync(fileAsBackupDir, 'x', 'utf8');
    const edgeBridge = createConfigBridge({
      configScopes: {
        noBk: { kind: 'file', access: 'rw', path: noBackupFile },
        badDir: { kind: 'file', access: 'rw', path: noBackupFile, backupDir: fileAsBackupDir },
        missingDir: { kind: 'file', access: 'rw', path: noBackupFile, backupDir: path.join(tmpDir, 'nonexistent-bk') },
      },
    });
    const edgeBind = { scopes: [{ scopeId: 'noBk', access: 'rw' }, { scopeId: 'badDir', access: 'rw' }, { scopeId: 'missingDir', access: 'rw' }] };
    assert.equal(edgeBridge.listBackupsForPlugin('p1', edgeBind, 'noBk').reason, 'ERR_CONFIG_BACKUPS_UNSUPPORTED');
    assert.equal(edgeBridge.listBackupsForPlugin('p1', edgeBind, 'badDir').reason, 'ERR_CONFIG_BACKUP_NOT_DIRECTORY');
    assert.equal((await edgeBridge.restoreBackupForPlugin('p1', edgeBind, 'missingDir')).reason, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');

    // TestHost configBridge parity
    const th = createTestHost({
      surface: 'desktop',
      configScopes: { 'demo:cfg': { kind: 'file', access: 'rw', initialData: { a: 1 } } },
    });
    const ctx = await th.mountPlugin({
      schemaVersion: 3,
      pluginId: 'th-cfg',
      displayName: 'TH',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'i.js' },
      permissions: { configBridge: { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] } },
    });
    await ctx.configBridge.write('demo:cfg', { a: 1 });
    await ctx.configBridge.write('demo:cfg', { a: 2 });
    const thList = await ctx.configBridge.listBackups('demo:cfg');
    assert.equal(thList.ok, true);
    assert.equal(thList.backups.length, 1);
    const thRestore = await ctx.configBridge.restoreBackup('demo:cfg', { backupFileName: thList.backups[0].fileName });
    assert.equal(thRestore.ok, true);
    assert.equal(thRestore.snapshot.data.a, 1);
    assert.equal((await thRestore).restoredFrom, thList.backups[0].fileName);
    th.disposePlugin('th-cfg');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V35-NET-01: net-fetch-broker abortRequest and init-main new v3.5.0 IPC handlers work end-to-end', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0172', async () => {
  // 1. net-fetch-broker abortRequest
  let reqDestroyed = false;
  const fakeHttps = {
    request(_opts, _cb) {
      const req = new EventEmitter();
      req.setTimeout = () => {};
      req.end = () => {};
      req.destroy = () => {
        reqDestroyed = true;
      };
      return req;
    },
  };
  const broker = createNetFetchBroker({
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsModule: fakeHttps,
  });

  const binding = { httpsHosts: ['example.com'], userApprovedHttps: false, localLoopback: [] };
  assert.equal(broker.abortRequest(''), false);
  const preAborted = new AbortController();
  preAborted.abort();
  const preRes = await broker.fetchForPlugin(binding, 'https://example.com/pre', { signal: preAborted.signal });
  assert.equal(preRes.reason, 'ERR_NET_ABORTED');

  const pendingFetch = broker.fetchForPlugin(binding, 'https://example.com/slow', { requestId: 'req-42' });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(broker.abortRequest('req-42'), true);
  assert.equal(broker.abortRequest('missing-req'), false);
  const fetchRes = await pendingFetch;
  assert.equal(fetchRes.ok, false);
  assert.equal(fetchRes.reason, 'ERR_NET_ABORTED');
  assert.equal(fetchRes.aborted, true);
  assert.equal(reqDestroyed, true);

  // 2. init-main new IPC handlers (unclaimed + claimed frame + unavailable fallback)
  const tmpDir = makeTempDir('extenra-v35-ipc-');
  try {
    const cfgPath = path.join(tmpDir, 'cfg.json');
    const bkDir = path.join(tmpDir, 'bk');
    const addonsDir = path.join(tmpDir, 'addons.d');
    const pluginsDir = path.join(tmpDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsDir, 'ipc-p1', 'src'), { recursive: true });
    fs.writeFileSync(cfgPath, '{"a":1}', 'utf8');
    fs.writeFileSync(path.join(pluginsDir, 'ipc-p1', 'src', 'index.js'), 'module.exports = () => {};', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'ipc-p1.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'ipc-p1',
        displayName: 'IPC P1',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
        permissions: { configBridge: { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] } },
      }),
      'utf8'
    );

    const handlers = new Map();
    const syncListeners = new Map();
    const wcListeners = new Map();
    const copiedClip = [];
    const openedExt = [];
    let clipShouldThrow = false;
    let openShouldThrow = false;
    const defaultSess = { registerPreloadScript() {}, getPreloadScripts: () => [] };
    const fakeApp = {
      isReady: () => true,
      whenReady: () => Promise.resolve(),
      on() {},
    };
    const fakeIpc = {
      handle(ch, fn) {
        handlers.set(ch, fn);
      },
      on(ch, fn) {
        syncListeners.set(ch, fn);
      },
      removeHandler(ch) {
        handlers.delete(ch);
      },
    };
    const ctrl = createHostRuntimeController(
      {
        hostVersion: '3.5.0',
        addonsDir,
        settingsDataDir: tmpDir,
        pluginsRootDir: pluginsDir,
        strictTrustPolicy: false,
        configScopes: { 'demo:cfg': { kind: 'file', access: 'rw', path: cfgPath, backupDir: bkDir, maxBackups: 5 } },
        profile: {
          id: 'test-desktop',
          patchMarker: 'ADDON_HOST_LOADER_V2',
          windowOrigin: 'https://127.0.0.1',
          allowedUrlProtocols: ['https:'],
          allowedUrlHosts: ['127.0.0.1'],
        },
        kernelBundleSource: 'globalThis.__addonHostKernel = { boot:()=>({ok:true}), stagePluginHandle:()=>({runNonce:"rn-1"}), clearStagedHandle:()=>{}, disposePlugin:()=>{}, pushPluginSettings:()=>{} };',
      },
      {
        app: fakeApp,
        ipcMain: fakeIpc,
        session: { defaultSession: defaultSess },
        writeClipboardText: (t) => {
          if (clipShouldThrow) throw new Error('CLIP_ERR');
          copiedClip.push(t);
        },
        openExternalUrl: async (u) => {
          if (openShouldThrow) throw new Error('OPEN_ERR');
          openedExt.push(u);
        },
        BrowserWindow: { getAllWindows: () => [] },
        protocol: { handle() {} },
      }
    );
    ctrl.start();
    let capturedNonce = null;
    const fakeWc = {
      id: 77,
      session: defaultSess,
      mainFrame: { url: 'https://127.0.0.1/', origin: 'https://127.0.0.1', frameTreeNodeId: 1, parent: null },
      isDestroyed: () => false,
      getURL: () => 'https://127.0.0.1/',
      on(ev, fn) {
        if (!wcListeners.has(ev)) wcListeners.set(ev, []);
        wcListeners.get(ev).push(fn);
      },
      once(ev, fn) {
        this.on(ev, fn);
      },
      executeJavaScriptInIsolatedWorld: async (_w, scripts) => {
        const code = (scripts && scripts[0] && scripts[0].code) || '';
        const nm = /"claimNonce":"([^"]+)"/.exec(code);
        if (nm) capturedNonce = nm[1];
        if (code.includes('stagePluginHandle')) return { ok: true, runNonce: 'rn-1' };
        return { ok: true };
      },
    };
    ctrl.attachWebContents(fakeWc);
    for (const fn of wcListeners.get('dom-ready') || []) fn();
    for (let i = 0; i < 1000 && !(capturedNonce && ctrl.getAddonLifecycleStates()['ipc-p1'] === 'ACTIVE'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    // Verify & claim frame
    const verifyEv = { sender: fakeWc, senderFrame: fakeWc.mainFrame, returnValue: null };
    syncListeners.get(IPC_CHANNELS.VERIFY_FRAME)(verifyEv);
    const claimEv = { sender: fakeWc, senderFrame: fakeWc.mainFrame, returnValue: null };
    syncListeners.get(IPC_CHANNELS.CLAIM_NONCE)(claimEv, capturedNonce);
    const docGenId = claimEv.returnValue.docGenId;
    const okEv = { sender: fakeWc, senderFrame: fakeWc.mainFrame };

    // Invalid payload / missing frame guards
    const badEvent = { sender: { id: 999 }, senderFrame: null };
    for (const ch of [
      IPC_CHANNELS.CLIPBOARD_WRITE,
      IPC_CHANNELS.OPEN_EXTERNAL,
      IPC_CHANNELS.CONFIG_LIST_BACKUPS,
      IPC_CHANNELS.CONFIG_RESTORE_BACKUP,
      IPC_CHANNELS.NET_FETCH_ABORT,
    ]) {
      assert.equal((await handlers.get(ch)(badEvent, { docGenId: 1 })).reason, 'ERR_MISSING_SENDER_OR_FRAME');
      assert.equal((await handlers.get(ch)(okEv, null)).reason, 'ERR_INVALID_PAYLOAD');
    }

    // Claimed frame success & validation paths (NET_FETCH_ABORT enforces pluginId + net binding)
    assert.equal(handlers.get(IPC_CHANNELS.NET_FETCH_ABORT)(okEv, { docGenId, requestId: '' }).reason, 'ERR_INVALID_PAYLOAD');
    assert.equal(handlers.get(IPC_CHANNELS.NET_FETCH_ABORT)(okEv, { docGenId, requestId: 'missing' }).reason, 'ERR_INVALID_PAYLOAD');
    const unboundAbort = handlers.get(IPC_CHANNELS.NET_FETCH_ABORT)(okEv, { docGenId, pluginId: 'ipc-p1', requestId: 'missing' });
    assert.equal(unboundAbort.ok, false);
    assert.equal(unboundAbort.aborted, false);
    assert.equal(unboundAbort.reason, 'ERR_NET_NOT_DECLARED');

    assert.equal(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)(okEv, { docGenId, text: 123 }).reason, 'ERR_INVALID_CLIPBOARD_TEXT');
    assert.equal(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)(okEv, { docGenId, text: 'hello-ipc' }).ok, true);
    assert.deepEqual(copiedClip, ['hello-ipc']);
    clipShouldThrow = true;
    assert.equal(handlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)(okEv, { docGenId, text: 'x' }).reason, 'ERR_CLIPBOARD_WRITE_FAILED');

    assert.equal((await handlers.get(IPC_CHANNELS.OPEN_EXTERNAL)(okEv, { docGenId, url: 'bad' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await handlers.get(IPC_CHANNELS.OPEN_EXTERNAL)(okEv, { docGenId, url: 'https://u:p@example.com' })).reason, 'ERR_INVALID_EXTERNAL_URL');
    assert.equal((await handlers.get(IPC_CHANNELS.OPEN_EXTERNAL)(okEv, { docGenId, url: 'https://example.com/ok' })).ok, true);
    assert.deepEqual(openedExt, ['https://example.com/ok']);
    openShouldThrow = true;
    assert.equal((await handlers.get(IPC_CHANNELS.OPEN_EXTERNAL)(okEv, { docGenId, url: 'https://example.com/err' })).reason, 'ERR_OPEN_EXTERNAL_FAILED');

    // CONFIG_WRITE + CONFIG_LIST_BACKUPS + CONFIG_RESTORE_BACKUP over claimed IPC
    await handlers.get(IPC_CHANNELS.CONFIG_WRITE)(okEv, { docGenId, pluginId: 'ipc-p1', scopeId: 'demo:cfg', rawJson: '{"a":2}' });
    const ipcList = await handlers.get(IPC_CHANNELS.CONFIG_LIST_BACKUPS)(okEv, { docGenId, pluginId: 'ipc-p1', scopeId: 'demo:cfg' });
    assert.equal(ipcList.ok, true);
    assert.equal(ipcList.backups.length, 1);
    const ipcRest = await handlers.get(IPC_CHANNELS.CONFIG_RESTORE_BACKUP)(okEv, {
      docGenId,
      pluginId: 'ipc-p1',
      scopeId: 'demo:cfg',
      backupFileName: ipcList.backups[0].fileName,
      expectedSha256: 'wrong',
    });
    assert.equal(ipcRest.reason, 'ERR_CONFIG_CAS_CONFLICT');
    const ipcRestOk = await handlers.get(IPC_CHANNELS.CONFIG_RESTORE_BACKUP)(okEv, {
      docGenId,
      pluginId: 'ipc-p1',
      scopeId: 'demo:cfg',
      backupFileName: ipcList.backups[0].fileName,
    });
    assert.equal(ipcRestOk.ok, true);
    assert.equal(ipcRestOk.snapshot.data.a, 1);

    await ctrl.dispose();

    // Unavailable clipboard/openExternal & unbound plugin config backups on a minimal controller
    const minHandlers = new Map();
    const minSync = new Map();
    const minWcListeners = new Map();
    const minCtrl = createHostRuntimeController(
      {
        hostVersion: '3.5.0',
        addonsDir,
        settingsDataDir: tmpDir,
        pluginsRootDir: pluginsDir,
        strictTrustPolicy: false,
        configScopes: {},
        profile: { id: 'test-desktop', patchMarker: 'ADDON_HOST_LOADER_V2', windowOrigin: 'https://127.0.0.1', allowedUrlProtocols: ['https:'], allowedUrlHosts: ['127.0.0.1'] },
        kernelBundleSource: 'globalThis.__addonHostKernel = { boot:()=>({ok:true}), stagePluginHandle:()=>({runNonce:"rn-m"}), clearStagedHandle:()=>{}, disposePlugin:()=>{}, pushPluginSettings:()=>{} };',
      },
      {
        app: fakeApp,
        ipcMain: { handle: (c, f) => minHandlers.set(c, f), on: (c, f) => minSync.set(c, f), removeHandler() {} },
        session: { defaultSession: defaultSess },
        BrowserWindow: { getAllWindows: () => [] },
        protocol: { handle() {} },
      }
    );
    minCtrl.start();
    let minNonce = null;
    const minWc = {
      id: 78,
      session: defaultSess,
      mainFrame: { url: 'https://127.0.0.1/', origin: 'https://127.0.0.1', frameTreeNodeId: 1, parent: null },
      isDestroyed: () => false,
      getURL: () => 'https://127.0.0.1/',
      on(ev, fn) { if (!minWcListeners.has(ev)) minWcListeners.set(ev, []); minWcListeners.get(ev).push(fn); },
      once(ev, fn) { this.on(ev, fn); },
      executeJavaScriptInIsolatedWorld: async (_w, scripts) => {
        const c = (scripts && scripts[0] && scripts[0].code) || '';
        const nm = /"claimNonce":"([^"]+)"/.exec(c);
        if (nm) minNonce = nm[1];
        return c.includes('stagePluginHandle') ? { ok: true, runNonce: 'rn-m' } : { ok: true };
      },
    };
    minCtrl.attachWebContents(minWc);
    for (const fn of minWcListeners.get('dom-ready') || []) fn();
    for (let i = 0; i < 1000 && !(minNonce && minCtrl.getAddonLifecycleStates()['ipc-p1'] === 'ACTIVE'); i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    minSync.get(IPC_CHANNELS.VERIFY_FRAME)({ sender: minWc, senderFrame: minWc.mainFrame, returnValue: null });
    const minClaimEv = { sender: minWc, senderFrame: minWc.mainFrame, returnValue: null };
    minSync.get(IPC_CHANNELS.CLAIM_NONCE)(minClaimEv, minNonce);
    const mDocGen = minClaimEv.returnValue.docGenId;
    const mEv = { sender: minWc, senderFrame: minWc.mainFrame };
    assert.equal(minHandlers.get(IPC_CHANNELS.CLIPBOARD_WRITE)(mEv, { docGenId: mDocGen, text: 'x' }).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
    assert.equal((await minHandlers.get(IPC_CHANNELS.OPEN_EXTERNAL)(mEv, { docGenId: mDocGen, url: 'https://example.com' })).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
    assert.equal((await minHandlers.get(IPC_CHANNELS.CONFIG_LIST_BACKUPS)(mEv, { docGenId: mDocGen, pluginId: 'unbound-plugin', scopeId: 'demo:cfg' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await minHandlers.get(IPC_CHANNELS.CONFIG_RESTORE_BACKUP)(mEv, { docGenId: mDocGen, pluginId: 'unbound-plugin', scopeId: 'demo:cfg' })).reason, 'ERR_CONFIG_BRIDGE_NOT_BOUND');
    assert.equal((await minHandlers.get(IPC_CHANNELS.CONFIG_LIST_BACKUPS)(mEv, { docGenId: mDocGen, pluginId: 'ipc-p1', scopeId: 'demo:cfg' })).reason, 'ERR_CONFIG_SCOPE_NOT_SUPPORTED');
    await minCtrl.dispose();

    // 3. preload-bridge v3.5.0 IPC wrappers
    const Module = require('node:module');
    const origLoad = Module._load;
    const origMain = Object.getOwnPropertyDescriptor(process, 'isMainFrame');
    const origIso = Object.getOwnPropertyDescriptor(process, 'contextIsolated');
    const preloadPath = require.resolve('../../src/runtime/preload/preload-bridge.js');
    const preloadCalls = [];
    let exposedBridge = null;
    Module._load = function (req, parent, isMain) {
      if (req === 'electron') {
        return {
          contextBridge: { exposeInIsolatedWorld: (_wid, _k, api) => { exposedBridge = api; } },
          ipcRenderer: {
            sendSync: (ch) => (ch.includes('verify') ? { ok: true, worldId: 998 } : { ok: true, docGenId: 9 }),
            invokeSync: (ch) => (ch.includes('verify') ? { ok: true, worldId: 998 } : { ok: true, docGenId: 9 }),
            invoke: (ch, p) => {
              preloadCalls.push([ch, p]);
              return Promise.resolve({ ok: true });
            },
            send() {},
          },
        };
      }
      return origLoad.call(this, req, parent, isMain);
    };
    Object.defineProperty(process, 'isMainFrame', { value: true, configurable: true, writable: true });
    Object.defineProperty(process, 'contextIsolated', { value: true, configurable: true, writable: true });
    delete require.cache[preloadPath];
    try {
      require(preloadPath);
      const b = exposedBridge.claim('0123456789abcdef0123');
      await b.listConfigBackups('p1', 's1');
      await b.restoreConfigBackup('p1', 's1', { backupFileName: 'a.bak', expectedSha256: 'abc' });
      await b.netFetch('p1', 'https://example.com', { requestId: 'r1' });
      await b.abortNetFetch('r1');
      await b.writeClipboardText('clip');
      await b.openExternal('https://example.com');
      assert.equal(preloadCalls.length, 6);
      assert.equal(preloadCalls[2][1].requestId, 'r1');
    } finally {
      Module._load = origLoad;
      delete require.cache[preloadPath];
      if (origMain) Object.defineProperty(process, 'isMainFrame', origMain);
      else delete process.isMainFrame;
      if (origIso) Object.defineProperty(process, 'contextIsolated', origIso);
      else delete process.contextIsolated;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V35-REMOTE-01: remote-bridge-server, remote-host-transport, and remote-host-bridge implement config backup parity, clipboard/openExternal, and AbortSignal', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0173', async () => {
  const tmpDir = makeTempDir('extenra-v35-rem-');
  const cfgPath = path.join(tmpDir, 'cfg.json');
  const backupDir = path.join(tmpDir, 'backups');
  const pluginDir = path.join(tmpDir, 'rem-p1');
  const bundleRoot = path.join(pluginDir, 'src');
  fs.mkdirSync(bundleRoot, { recursive: true });
  const rendererFile = path.join(bundleRoot, 'index.js');
  fs.writeFileSync(cfgPath, '{"v":1}', 'utf8');
  fs.writeFileSync(rendererFile, 'module.exports = () => {};', 'utf8');

  const configBridge = createConfigBridge({
    configScopes: {
      'demo:cfg': { kind: 'file', access: 'rw', path: cfgPath, backupDir, maxBackups: 5 },
    },
  });
  const bundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
  const pluginEntry = {
    pluginId: 'rem-p1',
    manifest: {
      schemaVersion: 4,
      pluginId: 'rem-p1',
      displayName: 'Rem',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererBundle: bundleSpec },
      configBridge: { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] },
      permissions: { configBridge: { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] } },
    },
    resolvedEntries: { pluginRootDir: pluginDir, rendererBundleRoot: bundleRoot, rendererBundleEntryFile: rendererFile },
  };
  const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
  const sha = snapshotRendererBundleInMemory(pluginDir, bundleSpec).bundleSha256;

  const server = createRemoteBridgeServer({
    configPath: path.join(tmpDir, 'remote-bridge.json'),
    hostVersion: '6.0.0',
    buildSha8: 't1',
    allowedOrigins: ['https://remote.example.com'],
    configBridge,
    planCurrentAddons: () => ({ active: [pluginEntry], disabled: [], rejected: [] }),
    readCurrentPolicy: () => ({
      schemaVersion: 2,
      approved: { 'rem-p1': { version: '1.0.0', rendererMode: 'bundle', rendererBundleSha256: sha, mainHookBundleSha256: null } },
    }),
  });
  const started = await server.configure({ enabled: true, port: 0, bindHost: '127.0.0.1' });
  assert.equal(started.ok, true);

  try {
    // Write once to generate backup
    await configBridge.writeScopeForPluginWithRefresh('rem-p1', { scopes: [{ scopeId: 'demo:cfg', access: 'rw' }] }, 'demo:cfg', '{"v":2}');

    const transport = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) =>
        fetch(url, {
          ...opts,
          headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://remote.example.com' },
        }),
    });
    const conn = await transport.connectWithPairingCode(started.status.pairingCode);
    assert.equal(conn.ok, true);

    const remBridge = createRemoteHostBridge({
      doc: null,
      win: {
        location: { origin: 'https://remote.example.com' },
        open: () => {},
        navigator: { clipboard: { writeText: async () => {} } },
      },
      remoteTransport: transport,
    });

    const listRes = await remBridge.port.listConfigBackups('rem-p1', 'demo:cfg');
    assert.equal(listRes.ok, true);
    assert.equal(listRes.backups.length, 1);

    const restRes = await remBridge.port.restoreConfigBackup('rem-p1', 'demo:cfg', { backupFileName: listRes.backups[0].fileName });
    assert.equal(restRes.ok, true);
    assert.equal(restRes.snapshot.data.v, 1);

    assert.equal((await remBridge.port.writeClipboardText('rem')).ok, true);
    assert.equal((await remBridge.port.openExternal('https://example.com')).ok, true);
    assert.equal((await remBridge.port.openExternal('http://example.com')).reason, 'ERR_INVALID_EXTERNAL_URL');

    // Remote Web error/offline & unavailable clipboard/openExternal branches
    const noCapBridge = createRemoteHostBridge({ doc: null, win: {}, remoteTransport: null });
    assert.equal((await noCapBridge.port.listConfigBackups('rem-p1', 'demo:cfg')).reason, 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE');
    assert.equal((await noCapBridge.port.restoreConfigBackup('rem-p1', 'demo:cfg')).reason, 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE');
    assert.equal((await noCapBridge.port.writeClipboardText('x')).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
    assert.equal((await noCapBridge.port.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');

    const offTr = createRemoteHostTransport({ win: null, fetchFn: fetch });
    assert.equal((await offTr.listConfigBackups('rem-p1', 'demo:cfg')).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
    assert.equal((await offTr.restoreConfigBackup('rem-p1', 'demo:cfg')).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');

    // Pre-aborted + mid-flight AbortSignal abort on fetch transport
    const ac = new AbortController();
    ac.abort();
    assert.equal((await transport.netFetch('rem-p1', 'https://example.com', { method: 'GET', signal: ac.signal })).reason, 'ERR_NET_ABORTED');

    const acMid = new AbortController();
    const slowTr = createRemoteHostTransport({
      win: null,
      fetchFn: (url, opts) => {
        if (String(url).includes('/v1/ping')) {
          return fetch(url, { ...opts, headers: { ...(opts && opts.headers ? opts.headers : {}), Origin: 'https://remote.example.com' } });
        }
        return new Promise((_res, rej) => {
          opts.signal.addEventListener('abort', () => {
            const e = new Error('aborted');
            e.name = 'AbortError';
            rej(e);
          });
        });
      },
    });
    assert.equal((await slowTr.connectWithPairingCode(started.status.pairingCode)).ok, true);
    const midP = slowTr.netFetch('rem-p1', 'https://example.com', { method: 'GET', signal: acMid.signal });
    acMid.abort();
    assert.equal((await midP).reason, 'ERR_NET_ABORTED');

    // GM_xmlhttpRequest external AbortSignal parity
    let gmAborted = false;
    const gmTransport = createRemoteHostTransport({
      win: {
        location: { origin: 'https://remote.example.com' },
        GM_xmlhttpRequest(req) {
          if (String(req.url).includes('/v1/ping')) {
            req.onload({ status: 200, responseText: JSON.stringify({ ok: true, profileId: 'antigravity-desktop' }) });
            return { abort() {} };
          }
          return {
            abort() {
              gmAborted = true;
            },
          };
        },
      },
    });
    assert.equal((await gmTransport.connectWithPairingCode(started.status.pairingCode)).ok, true);
    const gmAc = new AbortController();
    const gmPromise = gmTransport.netFetch('rem-p1', 'https://example.com', { method: 'GET', signal: gmAc.signal });
    gmAc.abort();
    const gmRes = await gmPromise;
    assert.equal(gmRes.reason, 'ERR_NET_ABORTED');
    assert.equal(gmAborted, true);

    // remote-bootstrap v3.5.0 swappable bridge port + openTab('bridge') via setHostBridgeDialogOpener
    const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
    const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
    const rbHost = createTestHost({ surface: 'remote-web' });
    rbHost.win.location = { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' };
    let capturedHb = null;
    let openedBridgeTab = null;
    const rbRes = await bootRemoteWebHost({
      doc: rbHost.doc,
      win: rbHost.win,
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      kernel: {
        boot(opts) { capturedHb = opts.hostBridge; return { ok: true }; },
        stagePluginHandle: () => ({ ok: true, runNonce: 'n1' }),
        consumeStagedHandle: () => ({ nonce: 'n1', dispose() {} }),
        clearStagedHandle() {},
        disposePlugin() {},
        setHostBridgeDialogOpener(fn) { openedBridgeTab = fn; },
      },
      remoteTransport: {
        getStatus: () => ({ configured: true, connected: false, baseUrl: null, lastError: null }),
        listConfigBackups: async () => ({ ok: true, backups: [] }),
        restoreConfigBackup: async () => ({ ok: true }),
      },
      packedAddons: [],
    });
    assert.equal(rbRes.ok, true);
    assert.equal(typeof openedBridgeTab, 'function');
    assert.equal(openedBridgeTab(), true);
    assert.equal((await capturedHb.listConfigBackups('rem-p1', 'demo:cfg')).ok, true);
    assert.equal((await capturedHb.restoreConfigBackup('rem-p1', 'demo:cfg')).ok, true);
    assert.equal((await capturedHb.writeClipboardText('rb')).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
    assert.equal((await capturedHb.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
    await rbRes.controller.dispose();
    assert.equal((await capturedHb.listConfigBackups('rem-p1', 'demo:cfg')).ok, false);
    assert.equal((await capturedHb.restoreConfigBackup('rem-p1', 'demo:cfg')).ok, false);
  } finally {
    await server.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
