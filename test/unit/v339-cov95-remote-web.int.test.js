'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  remoteTransportMod,
  remoteBootstrapMod,
  createRendererKernel,
  makeFakeDom,
  makeValidProfile,
} = require('./v339-cov95-remote-web.helpers');
veridgerKind('INT');

test('TRANSPORT: fetch timeout/AbortController, GM_xmlhttpRequest detection, and all 10 RPC error paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0003', async () => {
  const validToken = 'c'.repeat(48);

  // Unconfigured ping -> ERR_REMOTE_HOST_NOT_CONFIGURED
  const tUnconf = remoteTransportMod.createRemoteHostTransport({ fetchFn: async () => ({ ok: true }) });
  assert.equal((await tUnconf.ping()).reason, 'ERR_REMOTE_HOST_NOT_CONFIGURED');
  assert.equal((await tUnconf.connect({ baseUrl: 'https://ok.example.com', token: 123 })).reason, 'ERR_REMOTE_BRIDGE_INVALID_TOKEN');

  // onStatusChange with non-function + throwing listener
  const noopUnsub = tUnconf.onStatusChange(null);
  assert.equal(typeof noopUnsub, 'function');
  noopUnsub();
  const unsubThrow = tUnconf.onStatusChange(() => {
    throw new Error('listener_boom');
  });
  tUnconf.disconnect();
  unsubThrow();

  // Timeout via AbortController
  const tTimeout = remoteTransportMod.createRemoteHostTransport({
    timeoutMs: 15,
    fetchFn: (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });
  const timeoutRes = await tTimeout.connect({ baseUrl: 'https://slow.example.com', token: validToken });
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.reason, 'ERR_REMOTE_BRIDGE_TIMEOUT');

  // Without AbortController + response missing .text() & status 0
  const origAC = globalThis.AbortController;
  try {
    globalThis.AbortController = undefined;
    const tNoAc = remoteTransportMod.createRemoteHostTransport({
      fetchFn: async () => ({ ok: true, status: 0 }),
    });
    const pRes = await tNoAc.ping({ baseUrl: 'https://ok.example.com', token: validToken });
    assert.equal(pRes.ok, false);
    assert.equal(pRes.reason, 'ERR_REMOTE_BRIDGE_INVALID_JSON');
  } finally {
    globalThis.AbortController = origAC;
  }

  // globalThis.GM_xmlhttpRequest & win.GM.xmlHttpRequest detection + error/timeout/throw/500/200-empty
  const origGmXhr = globalThis.GM_xmlhttpRequest;
  try {
    let xhrMode = '500';
    globalThis.GM_xmlhttpRequest = (opts) => {
      if (xhrMode === '500') opts.onload({ status: 500, responseText: 'plain error' });
      else if (xhrMode === '200-empty') opts.onload({ status: 200, responseText: '' });
      else if (xhrMode === 'err') opts.onerror();
      else if (xhrMode === 'timeout') opts.ontimeout();
      else if (xhrMode === 'throw') throw new Error('xhr_sync_boom');
    };
    const tGlobGm = remoteTransportMod.createRemoteHostTransport({});
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_HTTP_500');
    xhrMode = '200-empty';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_INVALID_JSON');
    xhrMode = 'err';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_UNREACHABLE');
    xhrMode = 'timeout';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_TIMEOUT');
    xhrMode = 'throw';
    assert.equal((await tGlobGm.ping({ baseUrl: 'https://gm.example.com', token: validToken })).reason, 'ERR_REMOTE_BRIDGE_UNREACHABLE');
  } finally {
    globalThis.GM_xmlhttpRequest = origGmXhr;
  }

  // win.GM.xmlHttpRequest & win.fetch & ERR_REMOTE_TRANSPORT_UNAVAILABLE
  const tWinGm = remoteTransportMod.createRemoteHostTransport({
    win: {
      GM: {
        xmlHttpRequest(opts) {
          opts.onload({ status: 200, responseText: JSON.stringify({ ok: true }) });
        },
      },
    },
  });
  assert.equal((await tWinGm.ping({ baseUrl: 'https://wingm.example.com', token: validToken })).ok, true);

  const tWinFetch = remoteTransportMod.createRemoteHostTransport({
    win: {
      fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true }) }),
    },
  });
  assert.equal((await tWinFetch.ping({ baseUrl: 'https://winf.example.com', token: validToken })).ok, true);

  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = undefined;
    const tNone = remoteTransportMod.createRemoteHostTransport({ win: {} });
    assert.equal((await tNone.ping({ baseUrl: 'https://none.example.com', token: validToken })).reason, 'ERR_REMOTE_TRANSPORT_UNAVAILABLE');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Connected transport where subsequent RPC calls return HTTP 500 with empty reason -> test all 10 RPC error paths
  let failCalls = false;
  const tRpc = remoteTransportMod.createRemoteHostTransport({
    fetchFn: async (_url, init) => {
      if (!failCalls) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, activePlugins: ['p1'] }) };
      }
      return { ok: false, status: 502, text: async () => '' };
    },
  });
  assert.equal((await tRpc.connect({ baseUrl: 'https://rpc.example.com', token: validToken })).ok, true);
  failCalls = true;

  assert.equal((await tRpc.readSettings('p1')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.saveSettings('p1', '{}')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  const rc = await tRpc.readConfigScope('p1', '');
  assert.equal(rc.ok, false);
  assert.equal(rc.status, 'error');
  assert.equal(rc.reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.writeConfigScope('p1', 's1', '{}', { expectedSha256: 'abc' })).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.netFetch('p1', null, null)).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsSet('p1', 'k', 'v')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsGet('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsHas('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsDelete('p1', 'k')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
  assert.equal((await tRpc.secretsList('p1')).reason, 'ERR_REMOTE_BRIDGE_HTTP_502');
}));

test('GAP-PASS: bootstrap disallowed origin, webcrypto unavailable, active controller methods, persisted settings, peer closeSharedDrawer, and Test Connection ping', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-INT-0004', async () => {
  // 1. Disallowed origin catch
  const { doc: dBad, win: wBad } = makeFakeDom({ href: 'https://evil.example.org/app' });
  const badOrigin = await remoteBootstrapMod.bootRemoteWebHost({
    doc: dBad,
    win: wBad,
    profile: makeValidProfile(),
    kernel: createRendererKernel(dBad, wBad),
  });
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.reason, 'ERR_ORIGIN_NOT_ALLOWED');

  // 2. WebCrypto unavailable throws ERR_WEBCRYPTO_UNAVAILABLE
  const origCryptoDesc = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  const { doc: dCry, win: wCry } = makeFakeDom();
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    const bootPath = require.resolve('../../src/adapters/remote-web/remote-bootstrap');
    delete require.cache[bootPath];
    const { bootRemoteWebHost: bootRemoteNoCrypto } = require(bootPath);
    try {
      await assert.rejects(
        () =>
          bootRemoteNoCrypto({
            doc: dCry,
            win: wCry,
            profile: makeValidProfile(),
            kernel: createRendererKernel(dCry, wCry),
          }),
        /ERR_WEBCRYPTO_UNAVAILABLE/
      );
    } finally {
      delete require.cache[bootPath];
    }
  } finally {
    if (origCryptoDesc) Object.defineProperty(globalThis, 'crypto', origCryptoDesc);
  }

  // 3. Active controller methods, persisted settings hydration, selectable/failing settings tab, hostActions, Test Connection ping, and peer closeSharedDrawer
  const { doc, win, storageMap } = makeFakeDom();
  storageMap.set(
    'remote-addon-host:test-remote-web:settings:trusted-persisted',
    JSON.stringify({ status: 'ok', data: { persisted: true }, revision: 3 })
  );
  const baseKernel = createRendererKernel(doc, win);
  let failSelect = true;
  let hostActionInvoked = 0;
  const wrappedKernel = {
    ...baseKernel,
    listSettingsTabs: () => [
      { pluginId: 'trusted-persisted', tabId: 'tab-1', label: 'Tab 1', selectable: true },
    ],
    selectSettingsTab: () => (failSelect ? { ok: false, reason: 'ERR_FAIL' } : { ok: true }),
    listHostActions: () => [
      { pluginId: 'trusted-persisted', actionId: 'act-run', label: 'Run', runnable: true },
      { pluginId: 'trusted-persisted', actionId: 'act-off', label: 'Off', runnable: false },
    ],
    invokeHostAction: () => {
      hostActionInvoked += 1;
      return { ok: true };
    },
  };

  let pingCalled = 0;
  let runCalled = false;
  let capturedInitSettings = null;
  const boot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win,
    profile: makeValidProfile(),
    kernel: wrappedKernel,
    remoteTransport: {
      getStatus: () => ({ configured: true, connected: false, baseUrl: 'https://h.example.com', lastError: null }),
      isConnected: () => false,
      async ping() {
        pingCalled += 1;
        return { ok: true };
      },
      async connectWithPairingCode() {
        throw 'non_error_pair_fail';
      },
      async connect() {
        throw 'non_error_manual_fail';
      },
      disconnect: () => ({ ok: true }),
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'trusted-persisted',
          displayName: 'Trusted Persisted',
          version: '1.0.0',
          trustLevel: 'trusted',
          hasSettingsBridge: true,
          capabilities: ['renderer'],
          uiSlots: [],
        },
        settingsSpec: { fileName: 'tp.json', maxBytes: 4096 },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (handle) => {
              runCalled = true;
              capturedInitSettings =
                handle && handle.settingsBridge && typeof handle.settingsBridge.getSettings === 'function'
                  ? handle.settingsBridge.getSettings()
                  : null;
            };
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  const ctrl = boot.controller;
  assert.equal(runCalled, true);
  assert.ok(capturedInitSettings && capturedInitSettings.data);
  assert.equal(capturedInitSettings.status, 'ok');
  assert.deepEqual(capturedInitSettings.data, { persisted: true });
  assert.equal(capturedInitSettings.revision, 3);
  assert.equal(capturedInitSettings.reason, null);
  assert.equal(capturedInitSettings.persistence, 'localStorage');

  // Active controller methods (lines 1981, 1985, 1991)
  assert.equal(ctrl.selectSettingsTab('trusted-persisted', 'tab-1').ok, false);
  assert.equal(ctrl.listHostActions().length, 2);
  assert.equal(ctrl.invokeHostAction('trusted-persisted', 'act-run').ok, true);
  assert.equal(hostActionInvoked, 1);

  const sr = ctrl.drawerUi.shadowRoot;
  // Click failing settings tab (hits lines 916-917 onSelectedFail)
  const tabCard = sr.querySelector('[data-settings-tab-id="tab-1"]');
  assert.ok(tabCard);
  tabCard.click({ isTrusted: true });

  // Click host action button (untrusted & trusted) and verify runnable:false button is disabled
  const runActBtn = sr.querySelector('[data-host-action-id="act-run"]');
  const offActBtn = sr.querySelector('[data-host-action-id="act-off"]');
  assert.equal(offActBtn.disabled, true);
  runActBtn.click({ isTrusted: false });
  runActBtn.click({ isTrusted: true });
  assert.equal(hostActionInvoked, 2);

  // Click Test Connection button -> invokes ping() (lines 1798-1800)
  const testBtn = sr.querySelector('[data-rah-bridge-test="1"]');
  testBtn.click({ isTrusted: true });
  // Also click drawer tab with isTrusted: false (line 1257)
  const firstTabBtn = sr.querySelector('.rah-tab');
  firstTabBtn.click({ isTrusted: false });
  firstTabBtn.click({ isTrusted: true });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(pingCalled, 1);

  // Peer coexist with selectable settings tab -> clicking peer tab triggers closeSharedDrawer (lines 1456-1463)
  const peerWin = {
    document: doc,
    location: win.location,
    localStorage: win.localStorage,
    addEventListener() {},
    removeEventListener() {},
  };
  const peerBase = createRendererKernel(doc, peerWin);
  const peerKernel = {
    ...peerBase,
    listSettingsTabs: () => [{ pluginId: 'peer-tab-addon', tabId: 'peer-t1', label: 'Peer T1', selectable: true }],
    selectSettingsTab: () => ({ ok: true }),
  };
  const peerBoot = await remoteBootstrapMod.bootRemoteWebHost({
    doc,
    win: peerWin,
    profile: makeValidProfile(),
    kernel: peerKernel,
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          apiVersion: 3,
          pluginId: 'peer-tab-addon',
          displayName: 'Peer Tab Addon',
          version: '1.0.0',
          trustLevel: 'restricted',
          capabilities: ['renderer'],
          uiSlots: [],
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = () => {};
          });
        },
      },
    ],
  });
  assert.equal(peerBoot.ok, true);
  assert.ok(peerBoot.controller && peerBoot.controller.drawerUi);
  ctrl.drawerUi.setOpen(true);
  const drawerHostEl = doc.getElementById('remote-addon-host-drawer-root');
  const peerTabCard =
    sr.querySelector('[data-settings-tab-id="peer-t1"]') ||
    (drawerHostEl && drawerHostEl.querySelector('[data-settings-tab-id="peer-t1"]'));
  assert.ok(peerTabCard);
  peerTabCard.click({ isTrusted: true });
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  peerBoot.controller.dispose();
  ctrl.dispose();
}));
