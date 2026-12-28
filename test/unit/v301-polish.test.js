'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  path,
  fs,
  os,
  createRendererKernel,
  createHostSettingsUi,
  LANG_STORAGE_KEY,
  createNetFetchBroker,
  createRemoteHostBridge,
  bootRemoteWebHost,
  validateAddonManifest,
  buildAddonUserscript,
  createTestHost,
  http,
  createMinimalSettingsDom,
} = require('./v301-polish.helpers');
veridgerKind('UNIT');

test('v3.0.1: AddonContextV3 exposes primordial-hardened ctx.settingsBridge strictly when declared & cleans up on dispose', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0066', async () => {
  const host = createTestHost({
    surface: 'desktop',
    initialSettings: {
      'alpha-plugin': { status: 'ok', data: { enabled: true, mode: 'fast' } },
    },
  });

  const manifestWithBridge = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'alpha-plugin',
    displayName: 'Alpha Plugin',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    settingsBridge: { fileName: 'alpha_settings.json', maxBytes: 16384 },
    permissions: { ui: { overlays: true } },
  };

  const manifestWithoutBridge = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'beta-plugin',
    displayName: 'Beta Plugin',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    permissions: { ui: { overlays: true } },
  };

  const ctxWithout = await host.mountPlugin(manifestWithoutBridge);
  assert.equal(ctxWithout.env.capabilities.hasSettingsBridge, false);
  assert.equal(ctxWithout.settingsBridge, undefined, 'Undeclared settingsBridge must remain omitted (ISP)');

  const ctxWith = await host.mountPlugin(manifestWithBridge);
  assert.equal(ctxWith.env.capabilities.hasSettingsBridge, true);
  assert.ok(ctxWith.settingsBridge, 'Declared trusted settingsBridge must be exposed on AddonContextV3');
  assert.equal(Object.isFrozen(ctxWith.settingsBridge), true);
  assert.deepEqual(ctxWith.settingsBridge.getSettings(), { status: 'ok', data: { enabled: true, mode: 'fast' } });
  assert.deepEqual(ctxWith.settingsBridge.getSnapshot(), { status: 'ok', data: { enabled: true, mode: 'fast' } });

  const seen = [];
  const unsub = ctxWith.settingsBridge.onDidChange((snap) => seen.push(snap));
  const saveRes = await ctxWith.settingsBridge.saveSettings({ enabled: false, mode: 'local' });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.snapshot.data.enabled, false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].data.mode, 'local');
  assert.equal(ctxWith.settingsBridge.getSettings().data.mode, 'local');

  // Alias save() also works
  const saveRes2 = await ctxWith.settingsBridge.save({ enabled: true, mode: 'remote' });
  assert.equal(saveRes2.ok, true);
  assert.equal(seen.length, 2);

  unsub();
  await ctxWith.settingsBridge.save({ enabled: true, mode: 'silent' });
  assert.equal(seen.length, 2, 'Unsubscribed listener must not receive further updates');

  // Disposal blocks further settingsBridge access
  assert.equal(host.disposePlugin('alpha-plugin'), true);
  assert.throws(() => ctxWith.settingsBridge.getSettings(), /DISPOSED/i);
}));

test('v3.0.1: buildAddonUserscript emits AddonManifest.v4 in @description for schemaVersion 4 manifests', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0067', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'addons-v301-us-'));
  try {
    const pluginDir = path.join(tmpDir, 'plugin');
    const outDir = path.join(tmpDir, 'out');
    fs.mkdirSync(path.join(pluginDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'dist', 'renderer.js'), 'module.exports = function activate() {};\n', 'utf8');
    const manifestPath = path.join(pluginDir, 'addon-manifest.v4.json');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify({
        schemaVersion: 4,
        apiVersion: 3,
        pluginId: 'demo-v3-addon',
        displayName: 'Demo V3 Addon',
        version: '3.0.1',
        trustLevel: 'restricted',
        compatibility: {
          hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
          surfaces: ['desktop', 'remote-web'],
          minHostVersion: '3.0.0',
        },
        capabilities: ['renderer'],
        entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
      }),
      'utf8'
    );

    const res = buildAddonUserscript({
      manifestPath,
      pluginDir,
      targetDir: outDir,
    });
    assert.equal(res.ok, true);
    const meta = fs.readFileSync(res.metaPath, 'utf8');
    assert.match(meta, /@description\s+Modular AddonManifest\.v4 Remote Web Userscript for Demo V3 Addon/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('v3.0.1: Addon Manager KO/EN segmented switch works independently of sidebar text and persists to localStorage', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0068', async () => {
  const { doc, win } = createMinimalSettingsDom();
  const store = new Map();
  win.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };

  const shell = doc.createElement('div');
  shell._rect = { left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 };
  const sidebar = doc.createElement('div');
  sidebar._rect = { left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 };
  const navList = doc.createElement('div');
  navList._rect = { left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 };
  // Sidebar has Korean text (as if translated by a peer plugin), while doc lang is English
  for (const label of ['일반', '애플리케이션', '모양', '브라우저']) {
    const btn = doc.createElement('button');
    btn.setAttribute('type', 'button');
    const span = doc.createElement('span');
    span.appendChild(doc.createTextNode(label));
    btn.appendChild(span);
    navList.appendChild(btn);
  }
  sidebar.appendChild(navList);
  const contentPane = doc.createElement('div');
  contentPane._rect = { left: 220, top: 0, width: 740, height: 640, right: 960, bottom: 640 };
  contentPane.appendChild(doc.createElement('div'));
  shell.appendChild(sidebar);
  shell.appendChild(contentPane);
  doc.body.appendChild(shell);

  const adminState = {
    ok: true,
    host: { version: '3.0.1', buildSha8: '1234abcd' },
    summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    addons: [],
    remoteBundle: { built: false, needsRebuild: true },
  };
  const hostBridge = {
    getHostAdminState: async () => adminState,
    setRemoteAddonPreference: async () => ({ ok: true, state: adminState }),
  };

  const ui = createHostSettingsUi(doc, win, { hostBridge });
  ui.start();
  assert.equal(ui.isMounted(), true);
  // Must NOT sniff Korean from sidebar items
  assert.equal(ui.getLanguage(), 'en');
  assert.equal(ui.getElements().navElement.textContent.trim(), 'Addon Manager');

  ui.openPanel();
  await new Promise((r) => setTimeout(r, 20));
  const shadowRoot = ui.getClosedShadowRoots()[0];
  const koBtn = shadowRoot.querySelector('[data-ah-lang="ko"]');
  const enBtn = shadowRoot.querySelector('[data-ah-lang="en"]');
  assert.ok(koBtn && enBtn, 'Header must render KO/EN segmented buttons');
  assert.equal(enBtn.getAttribute('aria-pressed'), 'true');
  assert.equal(koBtn.getAttribute('aria-pressed'), 'false');

  // Clicking KO switches panel copy + sidebar nav label immediately & persists
  koBtn.click();
  assert.equal(ui.getLanguage(), 'ko');
  assert.equal(store.get(LANG_STORAGE_KEY), 'ko');
  assert.equal(ui.getElements().navElement.textContent.trim(), '애드온 관리');
  assert.equal(shadowRoot.querySelector('.ah-title').textContent, '애드온 관리');
  assert.equal(shadowRoot.querySelector('[data-ah-lang="ko"]').getAttribute('aria-pressed'), 'true');

  // Re-mounting restores persisted KO preference cleanly
  ui.dispose();
  const ui2 = createHostSettingsUi(doc, win, { hostBridge });
  ui2.start();
  assert.equal(ui2.getLanguage(), 'ko');
  assert.equal(ui2.getElements().navElement.textContent.trim(), '애드온 관리');
  ui2.dispose();
}));

test('v3.0.1: Desktop localLoopback resolves dynamic sidecar port and stamps non-spoofable host Origin + broker headers', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0069', async () => {
  const receivedHeaders = [];
  const server = http.createServer((req, res) => {
    receivedHeaders.push({ ...req.headers });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const ephemeralPort = server.address().port;

  try {
    const broker = createNetFetchBroker({
      namedLoopbackTargets: { 'antigravity-sidecar': 18910 },
      resolveDynamicLoopbackPorts: (binding) => {
        if (binding.pluginId === 'sample-statusbar') return [ephemeralPort];
        return [];
      },
    });

    const binding = {
      pluginId: 'sample-statusbar',
      httpsHosts: [],
      localLoopback: ['antigravity-sidecar'],
      allowLoopback: true,
    };

    // Dynamic port authorized + spoofed plugin Origin & X-Addon-Host-Broker overwritten by broker
    const okRes = await broker.fetchForPlugin(binding, `http://127.0.0.1:${ephemeralPort}/api/quota`, {
      method: 'POST',
      headers: {
        Origin: 'https://evil.example',
        'X-Addon-Host-Broker': 'forged',
        'X-Addon-Host-Plugin': 'other-plugin',
        'X-Custom-Token': 'secret-token',
      },
      body: JSON.stringify({ ping: true }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.status, 200);
    assert.equal(receivedHeaders.length, 1);
    assert.equal(receivedHeaders[0].origin, `http://127.0.0.1:${ephemeralPort}`);
    assert.equal(receivedHeaders[0]['x-addon-host-broker'], '1');
    assert.equal(receivedHeaders[0]['x-addon-host-plugin'], 'sample-statusbar');
    assert.equal(receivedHeaders[0]['x-custom-token'], 'secret-token');

    // Unrelated port still rejected fail-closed
    const badPort = ephemeralPort === 19999 ? 19998 : 19999;
    const deniedRes = await broker.fetchForPlugin(binding, `http://127.0.0.1:${badPort}/api/quota`, {
      method: 'POST',
    });
    assert.equal(deniedRes.ok, false);
    assert.equal(deniedRes.reason, `ERR_NET_LOOPBACK_PORT_NOT_ALLOWED:${badPort}`);

    // Plugin without a named loopback target cannot use dynamic ports
    const fixedOnlyRes = await broker.fetchForPlugin(
      {
        pluginId: 'sample-statusbar',
        httpsHosts: [],
        localLoopback: [18910],
        allowLoopback: true,
      },
      `http://127.0.0.1:${ephemeralPort}/api/quota`,
      { method: 'POST' }
    );
    assert.equal(fixedOnlyRes.ok, false);
    assert.equal(fixedOnlyRes.reason, `ERR_NET_LOOPBACK_PORT_NOT_ALLOWED:${ephemeralPort}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}));

test('v3.0.1: Remote Web userApprovedHttps enforces default-deny, strict public FQDN validation, trusted Drawer consent, and redirect re-check', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0070', async () => {
  // 1. Schema validation accepts permissions.net.userApprovedHttps: true
  const valRes = validateAddonManifest({
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'remote-sidecar-plugin',
    displayName: 'Remote Sidecar Plugin',
    version: '1.0.0',
    trustLevel: 'trusted',
    compatibility: {
      surfaces: ['desktop', 'remote-web'],
      hostProfiles: ['antigravity-desktop', 'antigravity-remote-web'],
      minHostVersion: '3.0.0',
    },
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    permissions: {
      net: {
        localLoopback: ['antigravity-sidecar'],
        userApprovedHttps: true,
      },
    },
  });
  assert.equal(valRes.ok, true);

  // 2. Remote bridge enforces default-deny until host-owned user approval
  const xhrCalls = [];
  let nextFinalUrl = null;
  const bridge = createRemoteHostBridge({
    profileId: 'test-remote',
    forbiddenNetHosts: ['accounts.google.com'],
    netTransport: (opts) => {
      xhrCalls.push(opts);
      opts.onload({
        status: 200,
        statusText: 'OK',
        responseText: '{"ok":true}',
        finalUrl: nextFinalUrl || opts.url,
      });
    },
  });
  bridge.bindNetPlugin('remote-sidecar-plugin', { httpsHosts: [], userApprovedHttps: true });

  // Plugin port must NOT expose host approval mutation methods
  assert.equal(typeof bridge.port.addUserAllowedHttpsHost, 'undefined');
  assert.equal(typeof bridge.port.removeUserAllowedHttpsHost, 'undefined');

  // Default-deny before user consent
  const preConsent = await bridge.port.netFetch('remote-sidecar-plugin', 'https://sidecar.example.com/api/quota');
  assert.equal(preConsent.ok, false);
  assert.equal(preConsent.reason, 'ERR_NET_USER_HTTPS_HOST_NOT_APPROVED');

  // Reject unsafe inputs (HTTP, IP, loopback, wildcard, non-443, credentials, forbidden host, .local)
  for (const bad of [
    'http://sidecar.example.com',
    'https://127.0.0.1',
    'https://192.168.1.10',
    'https://*.example.com',
    'https://sidecar.example.com:8443',
    'https://user:pass@sidecar.example.com',
    'https://accounts.google.com',
    'https://mybox.local',
  ]) {
    const r = bridge.addUserAllowedHttpsHost('remote-sidecar-plugin', bad);
    assert.equal(r.ok, false, `Must reject unsafe host input: ${bad}`);
  }

  // Approve valid public HTTPS FQDN
  const approved = bridge.addUserAllowedHttpsHost('remote-sidecar-plugin', 'https://Sidecar.Example.com/path');
  assert.equal(approved.ok, true);
  assert.equal(approved.host, 'sidecar.example.com');
  assert.deepEqual(bridge.listUserAllowedHttpsHosts('remote-sidecar-plugin'), ['sidecar.example.com']);

  // Approved host succeeds
  const okFetch = await bridge.port.netFetch('remote-sidecar-plugin', 'https://sidecar.example.com/api/quota', {
    method: 'POST',
    body: '{}',
  });
  assert.equal(okFetch.ok, true);
  assert.equal(xhrCalls.length, 1);

  // Redirect to unapproved host is blocked fail-closed
  nextFinalUrl = 'https://evil.example.org/steal';
  const redirBlocked = await bridge.port.netFetch('remote-sidecar-plugin', 'https://sidecar.example.com/api/quota');
  assert.equal(redirBlocked.ok, false);
  assert.match(redirBlocked.reason, /^ERR_NET_REDIRECT_FORBIDDEN:/);
  nextFinalUrl = null;

  // Revoking immediately re-blocks
  bridge.removeUserAllowedHttpsHost('remote-sidecar-plugin', 'sidecar.example.com');
  const postRevoke = await bridge.port.netFetch('remote-sidecar-plugin', 'https://sidecar.example.com/api/quota');
  assert.equal(postRevoke.ok, false);
  assert.equal(postRevoke.reason, 'ERR_NET_USER_HTTPS_HOST_NOT_APPROVED');
  bridge.dispose();

  // 3. Full bootRemoteWebHost exposes ctx.net on remote-web for userApprovedHttps plugin & Drawer UI requires trusted click
  const { doc, win } = createMinimalSettingsDom();
  win.location = { origin: 'https://remote.example.test', href: 'https://remote.example.test/' };
  const kernel = createRendererKernel(doc, win);
  let capturedCtx = null;
  const boot = await bootRemoteWebHost({
    doc,
    win,
    kernel,
    profile: {
      id: 'test-remote-web',
      displayName: 'Test Remote',
      allowedOrigins: ['https://remote.example.test'],
      forbiddenNetHosts: ['accounts.google.com'],
    },
    packedAddons: [
      {
        pluginMeta: {
          pluginId: 'remote-sidecar-plugin',
          displayName: 'Remote Sidecar Plugin',
          version: '1.0.0',
          schemaVersion: 4,
          apiVersion: 3,
          sourceSchemaVersion: 4,
          trustLevel: 'trusted',
          permissions: { net: { localLoopback: ['antigravity-sidecar'], userApprovedHttps: true } },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (ctx) => {
              capturedCtx = ctx;
            };
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  assert.ok(capturedCtx && capturedCtx.net && typeof capturedCtx.net.fetch === 'function', 'Remote Web userApprovedHttps must expose ctx.net');
  assert.equal(capturedCtx.env.capabilities.hasLocalLoopback, false);
  assert.equal(capturedCtx.env.capabilities.hasNetHttps, true);

  // Drawer UI renders consent control and ignores untrusted synthetic clicks
  const sr = boot.controller.drawerUi.shadowRoot;
  const inputEl = sr.querySelector('[data-rah-net-input="remote-sidecar-plugin"]');
  const addBtn = sr.querySelector('[data-rah-net-add="remote-sidecar-plugin"]');
  assert.ok(inputEl && addBtn, 'Drawer UI must render user-consented HTTPS host input + Approve button');
  inputEl.value = 'https://tunnel.example.com';
  const untrustedEv = { isTrusted: false };
  for (const fn of addBtn.listeners.get('click') || []) fn(untrustedEv);
  assert.deepEqual(boot.controller.listUserAllowedHttpsHosts('remote-sidecar-plugin'), []);
  // Trusted click approves host
  for (const fn of addBtn.listeners.get('click') || []) fn({ isTrusted: true });
  assert.deepEqual(boot.controller.listUserAllowedHttpsHosts('remote-sidecar-plugin'), ['tunnel.example.com']);
  boot.controller.dispose();
}));
