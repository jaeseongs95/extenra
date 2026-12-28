'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  spawnSync,
  isValidHostBridgePort,
  wrapHostBridgePort,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  SecurityPolicyError,
  normalizeOrigin,
  isOriginAllowed,
  assertAllowedOrigin,
  assertValidPolicyName,
  createScopedTrustedTypesGuard,
  createElementSafe,
  clearChildrenSafe,
  createShadowContainer,
  redactSecrets,
  createRemoteHostBridge,
  collectRemoteWebAddons,
  bootRemoteWebHost,
  EXTENSION_CONTENT_SCRIPT_FILENAME,
  normalizeMv3Version,
  buildExtensionMatchPatterns,
  buildMv3ExtensionManifest,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  makeModuleBundleAddon,
  REPO_ROOT,
  makeTmpDir,
  makeMockDom,
} = require('./v23-remote-web-adapter.helpers');
veridgerKind('UNIT');

test('TC-RW-003: origin-guard enforces fail-closed allowlist and rejects lookalikes, credentials, and unsafe schemes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0044', () => {
  const policy = { allowedOrigins: ['https://antigravity.google.com'] };
  assert.equal(assertAllowedOrigin('https://antigravity.google.com/chat?x=1', policy), 'https://antigravity.google.com');

  const disallowed = [
    'http://antigravity.google.com/chat',
    'https://antigravity.google.com.evil.example/chat',
    'https://evil-antigravity.google.com/chat',
    'https://user:pass@antigravity.google.com/chat',
    'javascript:alert(1)',
    'about:blank',
    'data:text/html,<script>1</script>',
    'file:///etc/passwd',
    'http://127.0.0.1:8080/test',
  ];
  for (const url of disallowed) {
    const check = isOriginAllowed(url, policy);
    assert.equal(check.ok, false, `Expected disallowed URL to fail: ${url}`);
    assert.throws(() => assertAllowedOrigin(url, policy), SecurityPolicyError);
  }

  // Loopback HTTP allowed ONLY when explicitly opted in
  assert.equal(
    normalizeOrigin('http://127.0.0.1:4321/page', { allowLoopbackHttp: true }),
    'http://127.0.0.1:4321'
  );
  assert.equal(
    isOriginAllowed('http://127.0.0.1:4321/page', {
      allowedOrigins: ['http://127.0.0.1:4321'],
      allowLoopbackHttp: true,
    }).ok,
    true
  );
}));

test('TC-RW-004: trusted-types-guard rejects forbidden policy names and refuses HTML sinks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0045', () => {
  for (const bad of ['default', 'DEFAULT', 'dompurify', 'angular', 'goog#html', 'lit-html', '', 'Bad Name!']) {
    assert.throws(() => assertValidPolicyName(bad), SecurityPolicyError);
  }

  let createdCount = 0;
  const mockWin = {
    location: { origin: 'https://antigravity.google.com' },
    trustedTypes: {
      createPolicy(name, rules) {
        createdCount += 1;
        return { name, ...rules };
      },
    },
  };

  const g1 = createScopedTrustedTypesGuard(mockWin, { policyName: 'remote-test-policy' });
  const g2 = createScopedTrustedTypesGuard(mockWin, { policyName: 'remote-test-policy' });
  assert.equal(g1.supported, true);
  assert.equal(g1.hasPolicy, true);
  assert.equal(createdCount, 1, 'Policy must be cached per window');
  assert.equal(g2.hasPolicy, true);

  assert.equal(g1.createSafeScriptUrl('https://antigravity.google.com/app.js'), 'https://antigravity.google.com/app.js');
  assert.throws(() => g1.createSafeScriptUrl('https://evil.example/app.js'), SecurityPolicyError);
  assert.throws(() => g1.assertNoHtmlSink(), SecurityPolicyError);
}));

test('TC-RW-005: dom-guard blocks dangerous tags, inline handlers, and javascript: URLs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0046', () => {
  const { doc } = makeMockDom();
  assert.throws(() => createElementSafe(doc, 'script'), SecurityPolicyError);
  assert.throws(() => createElementSafe(doc, 'iframe'), SecurityPolicyError);
  assert.throws(() => createElementSafe(doc, 'div', { onclick: 'alert(1)' }), SecurityPolicyError);
  assert.throws(() => createElementSafe(doc, 'a', { href: 'javascript:alert(1)' }), SecurityPolicyError);

  const el = createElementSafe(doc, 'div', { 'data-ok': '1' }, 'hello');
  assert.equal(el.textContent, 'hello');
  el.appendChild(createElementSafe(doc, 'span', null, 'child'));
  clearChildrenSafe(el);
  assert.equal(el.children.length, 0);

  const shadow = createShadowContainer(doc, 'rw-test-shadow', { noTranslateAttrs: ['data-test-nt'] });
  assert.equal(shadow.hostEl.getAttribute('translate'), 'no');
  assert.equal(shadow.hostEl.getAttribute('data-addon-host-ignore'), 'true');
  assert.equal(shadow.hostEl.getAttribute('data-test-nt'), 'true');
  assert.ok(shadow.shadowRoot);
}));

test('TC-RW-006: createRemoteHostBridge implements HostBridgePort cleanly with kernel.js, local persistence, redaction, and Config Bridge OCP', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0047', async () => {
  const { doc, win } = makeMockDom();
  const backing = new Map();
  const storage = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };

  let pushed = null;
  const kernel = createRendererKernel(doc, win);
  const hostToken = 'remote-unit-test-token-1234567890';

  const bridge = createRemoteHostBridge({
    doc,
    win,
    docGenId: 3,
    profileId: 'antigravity-remote-web',
    storageNamespace: 'test-ns',
    storage,
    configScopeSnapshots: {
      'cfg-addon:scope-ro': { data: { servers: ['a'] }, rawText: '{"servers":["a"]}', sha256: 'abc' },
    },
    onSettingsSaved(pluginId, snapshot) {
      pushed = { pluginId, snapshot };
      kernel.pushPluginSettings(pluginId, snapshot, hostToken);
    },
  });

  assert.equal(isValidHostBridgePort(bridge.port), true);
  const wrapped = wrapHostBridgePort(bridge.port);
  assert.equal(wrapped.profileId, 'antigravity-remote-web');
  assert.equal(wrapped.docGenId, 3);

  const bootRes = kernel.boot({
    docGenId: 3,
    hostToken,
    hostProfileId: 'antigravity-remote-web',
    hostBridge: bridge.port,
    uiAnchors: ANTIGRAVITY_REMOTE_WEB_PROFILE.uiAnchors,
  });
  assert.equal(bootRes.ok, true);
  assert.equal(kernel.getBridgeStatus(hostToken).hostProfileId, 'antigravity-remote-web');

  const pingRes = await bridge.port.ping();
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.mode, 'browser-local');

  // Portal claim updates documentElement attribute
  bridge.port.setPortalClaim('modal-1', true);
  assert.equal(doc.documentElement.getAttribute('data-remote-addon-host-portal-claims'), '1');
  bridge.port.setPortalClaim('modal-1', false);
  assert.equal(doc.documentElement.getAttribute('data-remote-addon-host-portal-claims'), null);

  // Secret redaction
  const redacted = redactSecrets('Bearer secret_tok_123 AIzaSyD12345678901234567890 ghp_abcdefghijklmnopqrstuvwx');
  assert.equal(redacted.includes('secret_tok_123'), false);
  assert.equal(redacted.includes('AIzaSyD'), false);
  assert.equal(redacted.includes('ghp_'), false);
  bridge.port.reportError('test-p', 'failed with Bearer supersecret123');
  assert.equal(bridge.getErrors()[0].detail.includes('supersecret123'), false);

  // Settings bridge save + persistence + prototype pollution block
  bridge.bindSettingsPlugin('my-addon', { maxBytes: 1024 });
  const handle = kernel.createPluginHandle(
    {
      pluginId: 'my-addon',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasSettingsBridge: true,
      hasConfigBridge: true,
      configScopes: [{ scopeId: 'scope-ro', access: 'ro', maxBytes: 4096 }],
      uiSlots: [],
    },
    hostToken,
    { status: 'ok', data: { lang: 'en' }, revision: 1 }
  );
  assert.equal(handle.env.surface, 'remote-web');

  let observedChange = null;
  handle.settingsBridge.onSettingsChange((snap) => {
    observedChange = snap;
  });

  const saveRes = await handle.settingsBridge.saveSettings({ lang: 'ko', enabled: true });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.snapshot.data.lang, 'ko');
  assert.equal(pushed.pluginId, 'my-addon');
  assert.equal(observedChange.data.lang, 'ko');

  const restored = bridge.loadPersistedSettings('my-addon');
  assert.deepEqual(restored.data, { lang: 'ko', enabled: true });

  const protoBlocked = await bridge.port.saveSettings('my-addon', '{"__proto__":{"polluted":true}}');
  assert.equal(protoBlocked.ok, false);
  assert.equal(protoBlocked.reason, 'ERR_SETTINGS_UNSAFE_PROTO_KEY');

  const tooBig = await bridge.port.saveSettings('my-addon', JSON.stringify({ pad: 'a'.repeat(2000) }));
  assert.equal(tooBig.ok, false);
  assert.equal(tooBig.reason, 'ERR_SETTINGS_FILE_TOO_LARGE');

  const unbound = await bridge.port.saveSettings('other-addon', '{"ok":true}');
  assert.equal(unbound.ok, false);
  assert.equal(unbound.reason, 'ERR_SETTINGS_BRIDGE_NOT_BOUND');

  // Config Bridge fail-closed when offline & packed readonly support
  const roRes = await bridge.port.readConfigScope('cfg-addon', 'scope-ro');
  assert.equal(roRes.ok, true);
  assert.deepEqual(roRes.data, { servers: ['a'] });

  const offlineRes = await bridge.port.readConfigScope('my-addon', 'scope-ro');
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.reason, 'ERR_REMOTE_CONFIG_BRIDGE_OFFLINE');

  const writeBlocked = await bridge.port.writeConfigScope('cfg-addon', 'scope-ro', '{}');
  assert.equal(writeBlocked.ok, false);
  assert.equal(writeBlocked.reason, 'ERR_REMOTE_CONFIG_BRIDGE_READ_ONLY');
}));

test('TC-RW-007: collectRemoteWebAddons auto-includes desktop v2 renderer addons, skips mainHook safely, honors opt-out and SHA-256 trust policy', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0048', () => {
  const tmpDir = makeTmpDir('agy-v23-collect-');
  try {
    const pluginsRootDir = path.join(tmpDir, 'plugins');
    const addonsDir = path.join(tmpDir, 'addons.d');
    const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
    fs.mkdirSync(addonsDir, { recursive: true });

    // 1. Existing antigravity-desktop restricted renderer addon -> auto-included
    const p1Dir = path.join(pluginsRootDir, 'desktop-statusbar');
    fs.mkdirSync(path.join(p1Dir, 'src'), { recursive: true });
    fs.writeFileSync(
      path.join(p1Dir, 'src', 'index.js'),
      'module.exports = function(addonHost) { addonHost.ui.registerCommand("ping", { label: "Ping", run: () => "ok" }); };\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(addonsDir, 'desktop-statusbar.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'desktop-statusbar',
        displayName: 'Desktop Statusbar',
        version: '3.0.0',
        trustLevel: 'restricted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.0.0' },
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      })
    );

    // 2. Dual-capability (renderer + mainHook) trusted & SHA-256 pinned addon -> mainHook safely skipped, renderer packed
    const p2Dir = path.join(pluginsRootDir, 'dual-trusted');
    fs.mkdirSync(path.join(p2Dir, 'src'), { recursive: true });
    const p2RendererSrc = 'module.exports = function(addonHost) { const snap = addonHost.settingsBridge.getSettings(); /* dual renderer */ };\n';
    fs.writeFileSync(path.join(p2Dir, 'src', 'index.js'), p2RendererSrc, 'utf8');
    fs.writeFileSync(path.join(p2Dir, 'main-hook.js'), 'SECRET_MAIN_HOOK_MARKER_DO_NOT_PACK();\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'dual-trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'dual-trusted',
        displayName: 'Dual Trusted',
        version: '1.2.0',
        trustLevel: 'trusted',
        compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '2.3.0' },
        capabilities: ['renderer', 'mainHook'],
        entry: { rendererBundle: V4_BUNDLE_SPEC, mainHookScript: 'main-hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
        settingsBridge: { fileName: 'dual-settings.json', maxBytes: 4096 },
      })
    );
    fs.writeFileSync(path.join(tmpDir, 'dual-settings.json'), JSON.stringify({ mode: 'compact' }), 'utf8');

    // 3. Explicit opt-out addon -> rejected with ERR_INCOMPATIBLE_HOST_PROFILE
    const p3Dir = path.join(pluginsRootDir, 'desktop-only-optout');
    fs.mkdirSync(path.join(p3Dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(p3Dir, 'src', 'index.js'), 'module.exports = function() { /* optout */ };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'desktop-only-optout.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'desktop-only-optout',
        displayName: 'OptOut',
        version: '1.0.0',
        trustLevel: 'restricted',
        compatibility: { hostProfile: 'antigravity-desktop', excludeHostProfiles: ['antigravity-remote-web'] },
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      })
    );

    // 4. mainHook-only addon -> rejected with ERR_UNSUPPORTED_HOST_CAPABILITY
    const p4Dir = path.join(pluginsRootDir, 'main-only');
    fs.mkdirSync(p4Dir, { recursive: true });
    fs.writeFileSync(path.join(p4Dir, 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'main-only.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'main-only',
        displayName: 'Main Only',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['mainHook'],
        entry: { mainHookScript: 'hook.js' },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      })
    );

    // 5. Unapproved trusted addon -> rejected with ERR_TRUST_POLICY_NOT_APPROVED
    const p5Dir = path.join(pluginsRootDir, 'unapproved-trusted');
    fs.mkdirSync(path.join(p5Dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(p5Dir, 'src', 'index.js'), 'module.exports = function() { /* unapproved */ };\n', 'utf8');
    fs.writeFileSync(
      path.join(addonsDir, 'unapproved-trusted.json'),
      JSON.stringify({
        schemaVersion: 4,
        pluginId: 'unapproved-trusted',
        displayName: 'Unapproved',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: V4_BUNDLE_SPEC },
        isolation: { noTranslate: true, i18nSelfManaged: true },
      })
    );

    const p2Snap = snapshotRendererBundleInMemory(p2Dir, V4_BUNDLE_SPEC, { mainHookScript: 'main-hook.js' });
    fs.writeFileSync(
      trustPolicyPath,
      JSON.stringify({
        schemaVersion: 2,
        approved: {
          'dual-trusted': { rendererMode: 'bundle', rendererBundleSha256: p2Snap.bundleSha256 },
        },
      })
    );

    const collected = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir,
      pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath,
      settingsDataDir: tmpDir,
      hostVersion: '2.3.0',
      includeSettingsSnapshots: true,
    });

    assert.equal(collected.ok, true);
    const packedIds = collected.addons.map((a) => a.pluginMeta.pluginId).sort();
    assert.deepEqual(packedIds, ['desktop-statusbar', 'dual-trusted']);
    assert.deepEqual(collected.skippedMainHookPlugins, ['dual-trusted']);

    const dual = collected.addons.find((a) => a.pluginMeta.pluginId === 'dual-trusted');
    assert.deepEqual(dual.pluginMeta.skippedCapabilities, ['mainHook']);
    const dualCombinedSrc = Array.from(dual.bundleSnapshot.files.values()).map((f) => f.buf.toString('utf8')).join('\n');
    assert.equal(dualCombinedSrc.includes('SECRET_MAIN_HOOK_MARKER'), false);
    assert.deepEqual(dual.initialSettingsSnapshot.data, { mode: 'compact' });

    const serializedMeta = JSON.stringify(collected.addons.map((a) => a.pluginMeta));
    assert.equal(serializedMeta.includes(tmpDir), false, 'Local machine paths must not leak into packed metadata');

    const reasonsById = new Map(collected.rejected.map((r) => [r.pluginId, r.reason]));
    assert.equal(reasonsById.get('desktop-only-optout'), 'ERR_INCOMPATIBLE_HOST_PROFILE');
    assert.equal(reasonsById.get('main-only'), 'ERR_UNSUPPORTED_HOST_CAPABILITY');
    assert.equal(reasonsById.get('unapproved-trusted'), 'ERR_TRUST_POLICY_NOT_APPROVED');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-RW-008: bootRemoteWebHost aborts fail-closed on disallowed origin and runs packed addons cleanly on allowed origin', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0049', async () => {
  // Disallowed origin -> 0 DOM mounts
  const blockedDom = makeMockDom('https://evil.example');
  const blockedKernel = createRendererKernel(blockedDom.doc, blockedDom.win);
  let ranOnBlocked = false;
  const blockedRes = await bootRemoteWebHost({
    doc: blockedDom.doc,
    win: blockedDom.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: blockedKernel,
    packedAddons: [
      makeModuleBundleAddon(
        { pluginId: 'should-not-run', version: '1.0.0', trustLevel: 'restricted', uiSlots: [] },
        () => {
          ranOnBlocked = true;
        }
      ),
    ],
  });
  assert.equal(blockedRes.ok, false);
  assert.equal(blockedRes.reason, 'ERR_ORIGIN_NOT_ALLOWED');
  assert.equal(ranOnBlocked, false);
  assert.equal(blockedDom.doc.body.children.length, 0);

  // Allowed origin -> boots kernel, mounts drawer + status item, runs addon
  const okDom = makeMockDom('https://antigravity.google.com');
  const okKernel = createRendererKernel(okDom.doc, okDom.win);
  let capturedSurface = null;
  let registeredItem = null;
  const okRes = await bootRemoteWebHost({
    doc: okDom.doc,
    win: okDom.win,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: okKernel,
    packedAddons: [
      makeModuleBundleAddon(
        {
          pluginId: 'hello-remote',
          displayName: 'Hello Remote',
          version: '1.0.0',
          trustLevel: 'restricted',
          uiSlots: [{ slot: 'status-bar', slotId: 'hello-remote.bar', anchor: 'status-bar', shadow: true }],
        },
        (addonHost) => {
          capturedSurface = addonHost.env.surface;
          const slotRoot = addonHost.ui.mountCanvas('hello-remote.bar');
          assert.ok(slotRoot, 'Fallback anchor dock should allow status-bar canvas mount');
          slotRoot.textContent = 'HELLO_REMOTE_OK';
        }
      ),
    ],
  });
  assert.equal(okRes.ok, true);
  assert.equal(capturedSurface, 'remote-web');
  assert.equal(okRes.controller.getAddonStates()[0].status, 'active');
  okRes.controller.dispose();
}));

test('TC-RW-010: Regressions (check:remote mode mismatch, control-char URL & extra attr, re-boot after dispose)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0050', async () => {
  // control-char URL obfuscation & invalid extraNoTranslateAttributes
  const { doc: guardDoc } = makeMockDom('https://antigravity.google.com/workspace');
  assert.throws(
    () => createElementSafe(guardDoc, 'a', { href: '\u0000javascript:alert(1)' }),
    (err) => err instanceof SecurityPolicyError && err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
  );
  assert.throws(
    () => createElementSafe(guardDoc, 'a', { href: 'java\tscript:alert(1)' }),
    (err) => err instanceof SecurityPolicyError && err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
  );
  assert.throws(
    () => createElementSafe(guardDoc, 'a', { href: '\u0001data:text/html,boom' }),
    (err) => err instanceof SecurityPolicyError && err.code === 'ERR_FORBIDDEN_URL_ATTR_SCHEME'
  );
  const { hostEl } = createShadowContainer(guardDoc, 'rw-attr-check-host', {
    noTranslateAttrs: ['data-valid-attr', 'onclick', 'bad attr', 'x"y', '123-invalid'],
  });
  assert.equal(hostEl.getAttribute('data-valid-attr'), 'true');
  assert.equal(hostEl.getAttribute('onclick'), null);
  assert.equal(hostEl.getAttribute('bad attr'), null);
  assert.equal(hostEl.getAttribute('x"y'), null);
  assert.equal(hostEl.getAttribute('123-invalid'), null);

  // --no-addons --check skips drift comparison when on-disk manifest is packed mode, but still detects host-only drift
  const tmpOutDir = makeTmpDir('agy-v23-f2-check-');
  try {
    const buildRemoteScript = path.join(REPO_ROOT, 'scripts', 'build-remote.js');
    fs.writeFileSync(
      path.join(tmpOutDir, 'build-manifest.json'),
      JSON.stringify({ schemaVersion: 1, mode: 'packed', buildSha256: 'deadbeef' }),
      'utf8'
    );
    const packedCheck = spawnSync(process.execPath, [buildRemoteScript, '--no-addons', '--check', '--out-dir', tmpOutDir], {
      encoding: 'utf8',
    });
    assert.equal(packedCheck.status, 0, packedCheck.stderr);
    const packedOut = JSON.parse(packedCheck.stdout);
    assert.equal(packedOut.ok, true);
    assert.equal(packedOut.comparedCommittedManifest, false);

    fs.writeFileSync(
      path.join(tmpOutDir, 'build-manifest.json'),
      JSON.stringify({ schemaVersion: 1, mode: 'host-only', buildSha256: 'deadbeef' }),
      'utf8'
    );
    const driftedCheck = spawnSync(process.execPath, [buildRemoteScript, '--no-addons', '--check', '--out-dir', tmpOutDir], {
      encoding: 'utf8',
    });
    assert.equal(driftedCheck.status, 1);
    assert.ok(driftedCheck.stderr.includes('REMOTE_BUILD_DRIFT_DETECTED'));
  } finally {
    fs.rmSync(tmpOutDir, { recursive: true, force: true });
  }

  // Re-booting after controller.dispose() against the same singleton kernel succeeds & swaps active bridge
  const { doc, win } = makeMockDom('https://antigravity.google.com/workspace');
  const sharedKernel = createRendererKernel(doc, win);
  function makeMemStore() {
    const m = new Map();
    return {
      getItem: (k) => (m.has(k) ? m.get(k) : null),
      setItem: (k, v) => m.set(k, String(v)),
      removeItem: (k) => m.delete(k),
    };
  }
  const store1 = makeMemStore();
  const store2 = makeMemStore();
  const addonSpec = makeModuleBundleAddon(
    {
      pluginId: 'reboot-addon',
      displayName: 'Reboot Addon',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasSettingsBridge: true,
      uiSlots: [],
      capabilities: ['renderer'],
      skippedCapabilities: [],
    },
    async (handle) => {
      await handle.settingsBridge.saveSettings({ bootRun: handle.env.surface, ts: 1 });
    },
    { settingsSpec: { maxBytes: 4096 } }
  );

  const settingsKey = `${ANTIGRAVITY_REMOTE_WEB_PROFILE.storageNamespace}:settings:reboot-addon`;
  const boot1 = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    doc,
    win,
    kernel: sharedKernel,
    storage: store1,
    packedAddons: [addonSpec],
  });
  assert.equal(boot1.ok, true);
  assert.equal(boot1.controller.getAddonStates()[0].status, 'active');
  assert.ok(store1.getItem(settingsKey));
  boot1.controller.dispose();

  const boot2 = await bootRemoteWebHost({
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    doc,
    win,
    kernel: sharedKernel,
    storage: store2,
    packedAddons: [addonSpec],
  });
  assert.equal(boot2.ok, true, `re-boot after dispose failed: ${boot2.reason}`);
  assert.equal(boot2.alreadyBooted, false);
  assert.equal(boot2.controller.getAddonStates()[0].status, 'active');
  assert.ok(store2.getItem(settingsKey));
  boot2.controller.dispose();
}));

test('TC-RW-012: extension-manifest.js validates MV3 versions/origins fail-closed and generates vendor-neutral ISOLATED manifests', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0051', () => {
  assert.equal(normalizeMv3Version('2.6.0'), '2.6.0');
  assert.equal(normalizeMv3Version('v2.6.0-rc.1+build7'), '2.6.0');
  assert.equal(normalizeMv3Version('1.2.3.4'), '1.2.3.4');
  for (const badVer of ['', '0.0.0', '70000.0.0', '1.2.3.4.5', 'abc', '1.-2.0']) {
    assert.throws(
      () => normalizeMv3Version(badVer),
      (err) => err instanceof SecurityPolicyError && err.code === 'ERR_INVALID_EXTENSION_VERSION'
    );
  }

  assert.deepEqual(buildExtensionMatchPatterns(['https://app.acme.example', 'https://app.acme.example']), [
    'https://app.acme.example/*',
  ]);
  for (const badOrigins of [
    [],
    ['http://app.acme.example'],
    ['https://*.acme.example'],
    ['https://app.acme.example:8443'],
    ['https://user:pass@app.acme.example'],
    ['https://app.acme.example/workspace'],
    ['not-a-url'],
  ]) {
    assert.throws(() => buildExtensionMatchPatterns(badOrigins), SecurityPolicyError);
  }

  const syntheticProfile = {
    id: 'acme-remote-web',
    displayName: 'Acme Remote Web',
    allowedOrigins: ['https://app.acme.example'],
  };
  const manifest = buildMv3ExtensionManifest({
    profile: syntheticProfile,
    version: '2.6.0',
    contentSha8: 'abcd1234',
  });
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.name, 'Acme Remote Web Addon Host');
  assert.equal(manifest.version, '2.6.0');
  assert.equal(manifest.version_name, '2.6.0 (abcd1234)');
  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0], {
    matches: ['https://app.acme.example/*'],
    js: [EXTENSION_CONTENT_SCRIPT_FILENAME],
    run_at: 'document_idle',
    world: 'ISOLATED',
    all_frames: false,
    match_about_blank: false,
    match_origin_as_fallback: false,
  });
  assert.deepEqual(manifest.permissions, ['storage']);
  assert.equal('host_permissions' in manifest, false);
  assert.equal('background' in manifest, false);
  assert.equal('web_accessible_resources' in manifest, false);
  assert.equal(/antigravity/i.test(JSON.stringify(manifest)), false);
}));
