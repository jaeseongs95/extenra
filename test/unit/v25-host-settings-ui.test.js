'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  spawnSync,
  DEFAULT_HOST_CLI_META_FILENAME,
  isCommandOnPath,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  writeRemotePreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
  createElectronHostLifecyclePort,
  createHostSettingsUi,
  NAV_ATTR,
  PANE_ATTR,
  createRendererKernel,
  loadRawManifestsFromDir,
  buildHostLoaderScriptSource,
  snapshotRendererBundleInMemory,
  V4_BUNDLE_SPEC,
  planAddonExecution,
  createNodeFileSystemPort,
  collectRemoteWebAddons,
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  buildRendererKernelBundleSource,
  verifyRemoteBundleAst,
  parseCliArgs,
  REPO_ROOT,
  createFakeDom,
  setupFixtureEnv,
} = require('./v25-host-settings-ui.helpers');
veridgerKind('UI');

test('TC-V25-001: SOLID #0 vendor neutrality & Acorn AST 0 violations for v2.5.0 host admin modules', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0019', () => {
  const hostAdminSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'main', 'host-admin-service.js'), 'utf8');
  const settingsUiSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'host-settings-ui.js'), 'utf8');

  for (const [label, src] of [
    ['host-admin-service.js', hostAdminSrc],
    ['host-settings-ui.js', settingsUiSrc],
  ]) {
    assert.equal(/antigravity/i.test(src), false, `${label} must not reference vendor name`);
    assert.equal(/data-agy-/i.test(src), false, `${label} must not hardcode vendor DOM attributes`);
    assert.equal(/\bAGY_/.test(src), false, `${label} must not hardcode vendor env/marker prefixes`);
  }

  const uiAst = verifyRemoteBundleAst(settingsUiSrc, { isHostBundle: true });
  assert.equal(uiAst.ok, true, `host-settings-ui.js AST violations: ${JSON.stringify(uiAst.violations)}`);

  const kernelBundleAst = verifyRemoteBundleAst(buildRendererKernelBundleSource(), { isHostBundle: true });
  assert.equal(kernelBundleAst.ok, true, `kernel bundle AST violations: ${JSON.stringify(kernelBundleAst.violations)}`);
}));

test('TC-V25-003: createHostAdminService aggregates desktop/remote status and toggles remote preferences', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0020', () => {
  const fx = setupFixtureEnv();
  try {
    const fsPort = createNodeFileSystemPort();
    const policy = JSON.parse(fs.readFileSync(fx.trustPolicyPath, 'utf8'));
    const svc = createHostAdminService({
      hostVersion: '2.5.0',
      buildSha8: 'abcd1234',
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir: fx.addonsDir,
      pluginsRootDir: fx.pluginsRootDir,
      remotePrefsPath: fx.remotePrefsPath,
      remoteDistDir: fx.remoteDistDir,
      strictTrustPolicy: true,
      fsPort,
      isEnabledInDesktopConfig: () => true,
      loadRawManifests: loadRawManifestsFromDir,
      planDesktopAddons: () =>
        planAddonExecution(loadRawManifestsFromDir(fx.addonsDir), {
          pluginsRootDir: fx.pluginsRootDir,
          checkFilesExist: true,
          hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
          supportedCapabilities: ANTIGRAVITY_HOST_PROFILE.supportedCapabilities,
          hostVersion: '2.5.0',
          strictTrustPolicy: true,
          fsPort,
          isEnabled: () => true,
        }),
      readCurrentPolicy: () => policy,
      getLifecycleStates: () => ({
        'ko-translator': 'ACTIVE',
        'statusbar-ui': 'ACTIVE',
        'desktop-hook-only': 'ACTIVE',
      }),
    });

    const initial = svc.getState();
    assert.equal(initial.ok, true);
    assert.equal(initial.summary.totalCount, 3);
    assert.equal(initial.summary.desktopActiveCount, 3);
    assert.equal(initial.summary.remoteEligibleCount, 2);
    assert.equal(initial.summary.remoteEnabledCount, 2);
    assert.equal(initial.remoteBundle.built, true);
    assert.equal(initial.remoteBundle.needsRebuild, false);
    assert.equal(initial.remoteBundle.hasUserscript, true);
    assert.equal('hasBookmarklet' in initial.remoteBundle, false);

    const hookOnly = initial.addons.find((a) => a.pluginId === 'desktop-hook-only');
    assert.equal(hookOnly.desktopStatus, 'active');
    assert.equal(hookOnly.remoteEligible, false);
    assert.equal(hookOnly.remoteToggleable, false);
    assert.equal(hookOnly.remoteBlockedReason, 'ERR_UNSUPPORTED_HOST_CAPABILITY');

    // Invalid pluginId rejected
    const bad = svc.setRemoteAddonPreference('../escape', false);
    assert.equal(bad.ok, false);
    assert.equal(bad.reason, 'ERR_INVALID_PLUGIN_ID');

    // Toggle ko-translator off for Remote Web
    const updated = svc.setRemoteAddonPreference('ko-translator', false);
    assert.equal(updated.ok, true);
    assert.equal(updated.state.summary.remoteEnabledCount, 1);
    assert.equal(updated.state.remoteBundle.needsRebuild, true);
    assert.equal(fs.existsSync(fx.remotePrefsPath), true);

    // Ensure ZERO files were written inside pluginsRootDir
    assert.equal(fs.existsSync(path.join(fx.pluginsRootDir, 'remote-preferences.json')), false);
  } finally {
    fx.cleanup();
  }
}));

test('TC-V25-004: collectRemoteWebAddons & build-remote CLI honor remote-preferences.json and explicit null opt-out', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0021', () => {
  const fx = setupFixtureEnv();
  try {
    writeRemotePreferencesFileAtomic(fx.remotePrefsPath, {
      schemaVersion: 1,
      updatedAt: '2026-11-24T00:00:00.000Z',
      addons: { 'ko-translator': { enabled: false, updatedAt: '2026-11-24T00:00:00.000Z' } },
    });

    // Default resolves remote-preferences.json beside addons.d -> excludes ko-translator
    const resFiltered = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir: fx.addonsDir,
      pluginsRootDir: fx.pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath: fx.trustPolicyPath,
      hostVersion: '2.5.0',
    });
    assert.deepEqual(
      resFiltered.addons.map((a) => a.pluginMeta.pluginId),
      ['statusbar-ui']
    );
    assert.ok(
      resFiltered.disabled.some((d) => d.pluginId === 'ko-translator' && d.reason === 'DISABLED_BY_REMOTE_PREFERENCES')
    );

    // Explicit null opts out of remote-preferences.json -> includes both renderer addons
    const resAll = collectRemoteWebAddons({
      profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      addonsDir: fx.addonsDir,
      pluginsRootDir: fx.pluginsRootDir,
      configJsonPath: null,
      trustPolicyPath: fx.trustPolicyPath,
      remotePrefsPath: null,
      hostVersion: '2.5.0',
    });
    assert.deepEqual(
      resAll.addons.map((a) => a.pluginMeta.pluginId).sort(),
      ['ko-translator', 'statusbar-ui']
    );

    // CLI arg parsing for --remote-prefs
    const defaultArgs = parseCliArgs([]);
    assert.equal(defaultArgs.remotePrefsPath, undefined);
    const customArgs = parseCliArgs(['--remote-prefs', fx.remotePrefsPath]);
    assert.equal(customArgs.remotePrefsPath, path.resolve(fx.remotePrefsPath));
  } finally {
    fx.cleanup();
  }
}));

test('TC-V25-005: Consumer addonHost handle never exposes host admin methods; loader forwards v2.5.0 config', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0022', () => {
  const { doc } = createFakeDom();
  const kernel = createRendererKernel(doc, {});
  const fakeBridge = {
    docGenId: 1,
    profileId: 'antigravity-desktop',
    reportError: () => {},
    setPortalClaim: async () => ({ ok: true }),
    saveSettings: async () => ({ ok: true, snapshot: {} }),
    ping: async () => ({ ok: true }),
    getHostAdminState: async () => ({ ok: true, addons: [], summary: {}, host: {}, remoteBundle: {} }),
    setRemoteAddonPreference: async () => ({ ok: true }),
  };

  const boot = kernel.boot({
    docGenId: 1,
    hostProfileId: 'antigravity-desktop',
    hostToken: 'secret-host-token-123456',
    hostBridge: fakeBridge,
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
  });
  assert.equal(boot.ok, true);
  assert.equal(boot.hasHostSettingsUi, true);

  const handle = kernel.createPluginHandle(
    { pluginId: 'trusted-plugin', version: '1.0.0', trustLevel: 'trusted' },
    'secret-host-token-123456'
  );
  assert.equal('getHostAdminState' in handle, false);
  assert.equal('setRemoteAddonPreference' in handle, false);
  assert.equal('hostBridge' in handle, false);

  // Loader shim forwards uiSurfaces, settingsUi, remoteProfileId, remotePrefsPath, remoteDistDir
  const paths = resolveAntigravityPaths({ HOME: os.tmpdir(), USERPROFILE: os.tmpdir() });
  const shimSource = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
    hostVersion: '2.5.0',
    buildSha8: 'testsha8',
  });
  assert.match(shimSource, /"settingsUi":/);
  assert.match(shimSource, /"uiSurfaces":/);
  assert.match(shimSource, /"remoteProfileId":"antigravity-remote-web"/);
  assert.match(shimSource, /"remotePrefsPath":/);
  assert.match(shimSource, /"remoteDistDir":/);

  // Long Windows CI temp paths must remain strictly under the 4096-byte thin-shim cap
  const longWinBase = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\addon-host-v2-tc008-long-ci-runner-dir-999999';
  const longShim = buildHostLoaderScriptSource(
    {
      LOADER_SCRIPT_PATH: `${longWinBase}\\addon-host-loader.js`,
      ADDONS_DIR: `${longWinBase}\\addons.d`,
      PLUGINS_ROOT_DIR: `${longWinBase}\\plugins`,
      CONFIG_JSON_PATH: `${longWinBase}\\config.json`,
      TRUST_POLICY_PATH: `${longWinBase}\\trust-policy.json`,
    },
    ANTIGRAVITY_HOST_PROFILE,
    { hostVersion: '2.5.0', buildSha8: 'testsha8', runtimeEntryDir: `${longWinBase}\\runtime\\testsha8` }
  );
  assert.equal(longShim.length < 4096, true, `Long-path shim exceeded 4096 bytes: ${longShim.length}`);
  assert.match(longShim, /const _B\s*=\s*/);
}));

test('TC-V25-006: Built-in host-settings-ui mounts Korean Settings tab, toggles Remote Web, and coexists with peer tabs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0023', async () => {
  const { doc } = createFakeDom();

  // Build mock Korean Settings modal with sidebar title + nav list + peer MCP Manager tab + close button
  const modal = doc.createElement('div');
  modal.className = 'settings-modal-container';
  const sidebarCol = doc.createElement('aside');
  const sidebarTitle = doc.createElement('div');
  sidebarTitle.textContent = '설정';
  const sidebar = doc.createElement('nav');
  const navGeneral = doc.createElement('button');
  navGeneral.textContent = '일반';
  const navBrowser = doc.createElement('button');
  navBrowser.textContent = '브라우저';
  const navMcp = doc.createElement('button');
  navMcp.setAttribute('data-agy-mcp-settings-nav', 'true');
  navMcp.textContent = 'MCP Manager';
  sidebar.appendChild(navGeneral);
  sidebar.appendChild(navBrowser);
  sidebar.appendChild(navMcp);
  sidebarCol.appendChild(sidebarTitle);
  sidebarCol.appendChild(sidebar);

  const contentPane = doc.createElement('main');
  const closeBtn = doc.createElement('button');
  closeBtn.setAttribute('aria-label', '닫기');
  closeBtn.textContent = '×';
  const nativeBody = doc.createElement('div');
  nativeBody.textContent = '일반 설정 내용';
  contentPane.appendChild(closeBtn);
  contentPane.appendChild(nativeBody);

  modal.appendChild(sidebarCol);
  modal.appendChild(contentPane);
  doc.body.appendChild(modal);

  let currentRemoteEnabled = true;
  const makeState = () => ({
    ok: true,
    host: { version: '2.5.0', buildSha8: '1234abcd', profileId: 'antigravity-desktop', remoteProfileId: 'antigravity-remote-web' },
    summary: {
      totalCount: 2,
      desktopActiveCount: 2,
      remoteEligibleCount: 1,
      remoteEnabledCount: currentRemoteEnabled ? 1 : 0,
    },
    addons: [
      {
        pluginId: 'ko-translator',
        displayName: '한국어 번역기',
        version: '2.3.0',
        trustLevel: 'trusted',
        trustApproved: true,
        capabilities: ['renderer'],
        hasSettingsBridge: true,
        hasConfigBridge: false,
        desktopStatus: 'active',
        remoteEligible: true,
        remoteEnabled: currentRemoteEnabled,
        remoteToggleable: true,
        remoteBlockedReason: null,
      },
      {
        pluginId: 'mcp-manager',
        displayName: 'MCP Manager',
        version: '1.0.0',
        trustLevel: 'trusted',
        trustApproved: true,
        capabilities: ['mainHook'],
        hasSettingsBridge: false,
        hasConfigBridge: true,
        desktopStatus: 'active',
        remoteEligible: false,
        remoteEnabled: false,
        remoteToggleable: false,
        remoteBlockedReason: 'ERR_UNSUPPORTED_HOST_CAPABILITY',
      },
    ],
    remoteBundle: {
      built: true,
      buildSha8: '1a25fb86',
      needsRebuild: !currentRemoteEnabled,
      buildCommand: 'addon-host --build-remote',
    },
  });

  const toggleCalls = [];
  const ui = createHostSettingsUi(doc, {}, {
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
    extraNoTranslateAttributes: ANTIGRAVITY_HOST_PROFILE.extraNoTranslateAttributes,
    hostBridge: {
      getHostAdminState: async () => makeState(),
      setRemoteAddonPreference: async (pluginId, enabled) => {
        toggleCalls.push({ pluginId, enabled });
        currentRemoteEnabled = enabled;
        return { ok: true, pluginId, enabled, state: makeState() };
      },
    },
  });

  assert.equal(ui.ensureMount(), true);
  const { navElement } = ui.getElements();
  assert.ok(navElement);
  assert.equal(navElement.getAttribute(NAV_ATTR), 'true');
  assert.equal(navElement.getAttribute('data-agy-no-translate'), 'true');
  assert.equal(navElement.getAttribute('translate'), 'no');
  assert.equal(navElement.textContent, '애드온 관리');

  // Open panel by clicking nav item
  navElement.dispatchClick();
  await new Promise((r) => setImmediate(r));

  assert.equal(ui.isOpen(), true);
  assert.equal(nativeBody.style.display, 'none');
  assert.notEqual(closeBtn.style.display, 'none', 'Close button must remain visible');

  const { paneHostElement } = ui.getElements();
  const shadowRoot = ui.getClosedShadowRoots()[0];
  assert.equal(paneHostElement.getAttribute(PANE_ATTR), 'true');
  assert.ok(shadowRoot);

  const switches = shadowRoot.querySelectorAll('[role="switch"]');
  assert.equal(switches.length, 2);
  assert.equal(switches[0].getAttribute('aria-checked'), 'true');
  assert.equal(switches[0].disabled, false);
  assert.equal(switches[1].disabled, true);

  // Toggle ko-translator off for Remote Web
  switches[0].dispatchClick();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(toggleCalls, [{ pluginId: 'ko-translator', enabled: false }]);

  const updatedSwitches = shadowRoot.querySelectorAll('[role="switch"]');
  assert.equal(updatedSwitches[0].getAttribute('aria-checked'), 'false');

  // Clicking peer tab (MCP Manager) closes our pane and restores native children cleanly
  navMcp.dispatchClick();
  assert.equal(ui.isOpen(), false);
  assert.equal(paneHostElement.style.display, 'none');
  assert.equal(nativeBody.style.display, '');

  ui.dispose();
}));

test('TC-V25-007: host-settings-ui mounts reliably across div/li/wrapped/icon-split/deep-nested Settings sidebars and syncs language', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0024', async () => {
  const hostBridge = {
    getHostAdminState: async () => ({
      ok: true,
      host: { version: '2.5.1', buildSha8: '1234abcd', profileId: 'antigravity-desktop' },
      summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
      addons: [],
      remoteBundle: { built: false, needsRebuild: true, buildCommand: 'addon-host --build-remote' },
    }),
    setRemoteAddonPreference: async () => ({ ok: true }),
  };

  function buildSidebarDom(variant) {
    const { doc } = createFakeDom();
    const setRect = (el, r) => {
      el.getBoundingClientRect = () => r;
    };
    const modal = doc.createElement('div');
    setRect(modal, { left: 80, top: 40, width: 960, height: 680, right: 1040, bottom: 720 });
    const sidebar = doc.createElement('aside');
    setRect(sidebar, { left: 80, top: 40, width: 220, height: 680, right: 300, bottom: 720 });
    const content = doc.createElement('main');
    setRect(content, { left: 300, top: 40, width: 740, height: 680, right: 1040, bottom: 720 });

    // Top-right SVG-only close button (no aria-label or text, detected via geometry)
    const svgCloseBtn = doc.createElement('button');
    setRect(svgCloseBtn, { left: 996, top: 52, width: 32, height: 32, right: 1028, bottom: 84 });
    const nativePane = doc.createElement('div');
    nativePane.textContent = 'Native Settings Pane';
    content.appendChild(svgCloseBtn);
    content.appendChild(nativePane);

    modal.appendChild(sidebar);
    modal.appendChild(content);
    doc.body.appendChild(modal);

    let host = sidebar;
    const depthWrap = variant === 'deep-nesting' ? 7 : 1;
    for (let d = 0; d < depthWrap; d += 1) {
      const wrap = doc.createElement('div');
      setRect(wrap, { left: 88, top: 60, width: 204, height: 420, right: 292, bottom: 480 });
      host.appendChild(wrap);
      host = wrap;
    }

    const labels =
      variant === 'late-ko-translation'
        ? ['General', 'Application', 'Appearance', 'Shortcuts', 'Notifications', 'Models', 'Browser']
        : ['일반', '애플리케이션', '모양 및 테마', '단축키', '알림', '모델', '브라우저'];

    const createdItems = [];
    for (const label of labels) {
      if (variant === 'div-items' || variant === 'late-ko-translation') {
        const item = doc.createElement('div');
        item.textContent = label;
        setRect(item, { left: 88, top: 80, width: 200, height: 32, right: 288, bottom: 112 });
        host.appendChild(item);
        createdItems.push(item);
      } else if (variant === 'wrapped-li-buttons') {
        const li = doc.createElement('li');
        setRect(li, { left: 88, top: 80, width: 200, height: 32, right: 288, bottom: 112 });
        const btn = doc.createElement('button');
        btn.textContent = label;
        li.appendChild(btn);
        host.appendChild(li);
        createdItems.push(li);
      } else if (variant === 'icon-and-div-button') {
        const btn = doc.createElement('button');
        setRect(btn, { left: 88, top: 80, width: 200, height: 32, right: 288, bottom: 112 });
        const icon = doc.createElement('svg');
        const labelDiv = doc.createElement('div');
        labelDiv.textContent = label;
        btn.appendChild(icon);
        btn.appendChild(labelDiv);
        host.appendChild(btn);
        createdItems.push(btn);
      } else {
        const btn = doc.createElement('button');
        btn.textContent = label;
        setRect(btn, { left: 88, top: 80, width: 200, height: 32, right: 288, bottom: 112 });
        host.appendChild(btn);
        createdItems.push(btn);
      }
    }

    // Peer plugin nav slot right after Browser + separate Projects section below
    const peerSlot = doc.createElement('div');
    peerSlot.setAttribute('data-addon-host-slot', 'peer.settings-nav');
    peerSlot.setAttribute('data-addon-host-owner', 'peer-plugin');
    peerSlot.textContent = 'Peer Plugin';
    host.appendChild(peerSlot);

    const projectsHeading = doc.createElement('div');
    projectsHeading.textContent = variant === 'late-ko-translation' ? 'Projects' : '프로젝트';
    host.appendChild(projectsHeading);

    const projectLink = doc.createElement('div');
    projectLink.setAttribute('role', 'button');
    projectLink.textContent = variant === 'late-ko-translation' ? 'Workspace' : '개발자';
    sidebar.appendChild(projectLink);

    return { doc, host, sidebar, svgCloseBtn, nativePane, peerSlot, projectsHeading, projectLink, createdItems };
  }

  for (const variant of ['div-items', 'wrapped-li-buttons', 'icon-and-div-button', 'deep-nesting']) {
    const { doc, host, svgCloseBtn, nativePane, peerSlot, projectsHeading, projectLink } = buildSidebarDom(variant);
    doc.documentElement.lang = 'ko';
    const ui = createHostSettingsUi(
      doc,
      { getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', color: '#cbd5e1' }) },
      { hostBridge, settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi }
    );
    assert.equal(ui.ensureMount(), true, `${variant} must mount host settings nav`);
    const { navElement } = ui.getElements();
    assert.ok(navElement, `${variant} navElement must exist`);
    assert.equal(navElement.textContent, '애드온 관리');
    assert.equal(navElement.parentElement, host, `${variant} must insert into shared listParent`);

    // Placement: immediately after peerSlot and BEFORE projectsHeading
    const idxPeer = host.children.indexOf(peerSlot);
    const idxNav = host.children.indexOf(navElement);
    const idxProj = host.children.indexOf(projectsHeading);
    assert.equal(idxNav, idxPeer + 1, `${variant} should sit right after peer settings slot`);
    assert.ok(idxNav < idxProj, `${variant} must stay above Projects section`);

    // Open panel -> SVG-only top-right close button stays visible, native pane hidden
    navElement.dispatchClick();
    await new Promise((r) => setImmediate(r));
    assert.equal(ui.isOpen(), true);
    assert.equal(nativePane.style.display, 'none');
    assert.notEqual(svgCloseBtn.style.display, 'none', `${variant} top-right SVG close button must stay visible`);

    // Clicking a Project link outside listParent (inside outerSidebar) closes our panel cleanly
    projectLink.dispatchClick();
    assert.equal(ui.isOpen(), false, `${variant} clicking outerSidebar project item must close panel`);
    assert.equal(nativePane.style.display, '');
    ui.dispose();
  }

  // Addon Manager language is strictly independent of peer translation plugins (never sniffs sidebar text)
  // and switches KO <-> EN via its own persisted language control.
  const { doc, createdItems } = buildSidebarDom('late-ko-translation');
  doc.documentElement.lang = 'en';
  const langStore = new Map();
  const winWithLangStorage = {
    getComputedStyle: () => ({ backgroundColor: 'rgba(0, 0, 0, 0)', color: '#cbd5e1' }),
    localStorage: {
      getItem: (k) => (langStore.has(k) ? langStore.get(k) : null),
      setItem: (k, v) => langStore.set(k, String(v)),
    },
  };
  const uiLang = createHostSettingsUi(doc, winWithLangStorage, {
    hostBridge,
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
  });
  assert.equal(uiLang.ensureMount(), true);
  assert.equal(uiLang.getElements().navElement.textContent, 'Addon Manager');
  // Mutating sidebar text to Korean (e.g. by another plugin) must NOT hijack Addon Manager language
  createdItems[0].textContent = '일반';
  createdItems[6].textContent = '브라우저';
  assert.equal(uiLang.ensureMount(), true);
  assert.equal(uiLang.getElements().navElement.textContent, 'Addon Manager');
  // Switching Addon Manager language directly updates nav + panel and persists independently
  uiLang.setLanguage('ko');
  assert.equal(uiLang.getElements().navElement.textContent, '애드온 관리');
  assert.equal(langStore.get('addon-host:settings-ui-lang'), 'ko');
  uiLang.setLanguage('en');
  assert.equal(uiLang.getElements().navElement.textContent, 'Addon Manager');
  assert.equal(langStore.get('addon-host:settings-ui-lang'), 'en');
  uiLang.dispose();
}));

test('TC-V25-008: buildCommand resolves PATH -> host-cli.json -> fallback cleanly and installHost persists host-cli.json without loader leak', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0025', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v254-cmd-'));
  try {
    const winBinDir = path.join(tmpDir, 'win-bin');
    const posixBinDir = path.join(tmpDir, 'posix-bin');
    const unicodeCliDir = path.join(tmpDir, '개발자 work');
    const remoteDistDir = path.join(tmpDir, 'remote-dist');
    fs.mkdirSync(winBinDir, { recursive: true });
    fs.mkdirSync(posixBinDir, { recursive: true });
    fs.mkdirSync(unicodeCliDir, { recursive: true });

    // Tier 1 (Windows PATHEXT): npm-style addon-host.cmd shim pointing to a real JS entry runs with shell:false
    fs.writeFileSync(path.join(winBinDir, 'addon-host-entry.js'), "'use strict';\n", 'utf8');
    fs.writeFileSync(
      path.join(winBinDir, 'addon-host.cmd'),
      '@echo off\r\n"%_prog%" "%dp0%\\addon-host-entry.js" %*\r\n',
      'utf8'
    );
    assert.equal(
      isCommandOnPath('addon-host', {
        pathEnv: `"${winBinDir}"`,
        pathExtEnv: '.EXE;.CMD',
        platform: 'win32',
      }),
      true
    );
    const tier1Win = resolveBuildRemoteCommand({
      remoteDistDir,
      pathEnv: winBinDir,
      pathExtEnv: '.EXE;.CMD',
      platform: 'win32',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(tier1Win.source, 'path');
    assert.equal(tier1Win.runnable, true);
    assert.equal(tier1Win.command, `addon-host --build-remote --out-dir "${remoteDistDir}"`);

    // Bare .cmd without resolvable JS entry stays non-runnable so shell:true is never required
    const bareWinBinDir = path.join(tmpDir, 'win-bin-bare');
    fs.mkdirSync(bareWinBinDir, { recursive: true });
    fs.writeFileSync(path.join(bareWinBinDir, 'addon-host.cmd'), '@echo off\r\n', 'utf8');
    const bareWin = resolveBuildRemoteCommand({
      remoteDistDir,
      pathEnv: bareWinBinDir,
      pathExtEnv: '.EXE;.CMD',
      platform: 'win32',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(bareWin.source, 'path');
    assert.equal(bareWin.runnable, false);
    assert.equal(bareWin.cliMetaError, 'ERR_HOST_CLI_WRAPPER_NOT_RUNNABLE');

    // Tier 1 (POSIX +x): addon-host found on PATH (skip drive-letter paths on win32 where ':' is POSIX delimiter)
    if (process.platform !== 'win32') {
      const posixBin = path.join(posixBinDir, 'addon-host');
      fs.writeFileSync(posixBin, '#!/bin/sh\n', 'utf8');
      fs.chmodSync(posixBin, 0o755);
      assert.equal(
        isCommandOnPath('addon-host', {
          pathEnv: posixBinDir,
          platform: 'linux',
        }),
        true
      );
      fs.chmodSync(posixBin, 0o644);
      assert.equal(isCommandOnPath('addon-host', { pathEnv: posixBinDir, platform: 'linux' }), false);
    }

    // Tier 2 (host-cli.json with spaces & Korean Unicode path when PATH misses)
    const unicodeCli = path.join(unicodeCliDir, 'addon-host.js');
    fs.writeFileSync(unicodeCli, "'use strict';\n", 'utf8');
    const metaPath = path.join(tmpDir, DEFAULT_HOST_CLI_META_FILENAME);
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ schemaVersion: 1, cliEntryPath: unicodeCli, updatedAt: '2026-11-25T00:00:00.000Z' }),
      'utf8'
    );
    const tier2 = resolveBuildRemoteCommand({
      remoteDistDir,
      hostCliMetaPath: metaPath,
      pathEnv: '',
      platform: 'win32',
      bundledBuildRemoteCliPath: null,
    });
    assert.equal(tier2.source, 'cli-entry');
    assert.equal(tier2.runnable, true);
    assert.equal(tier2.cliEntryPath, path.resolve(unicodeCli));
    assert.equal(tier2.command, `node "${path.resolve(unicodeCli)}" --build-remote --out-dir "${remoteDistDir}"`);

    // Tier 2 security guards: shell metacharacters, missing target, directory meta fail closed to Tier 3
    const badMetaPath = path.join(tmpDir, 'bad-cli.json');
    fs.writeFileSync(
      badMetaPath,
      JSON.stringify({ schemaVersion: 1, cliEntryPath: path.join(tmpDir, '$(evil).js') }),
      'utf8'
    );
    const badRead = readHostCliMetaFile(badMetaPath);
    assert.equal(badRead.ok, false);
    assert.equal(badRead.error, 'ERR_HOST_CLI_ENTRY_INVALID');

    const missingMetaPath = path.join(tmpDir, 'missing-cli.json');
    fs.writeFileSync(
      missingMetaPath,
      JSON.stringify({ schemaVersion: 1, cliEntryPath: path.join(tmpDir, 'does-not-exist.js') }),
      'utf8'
    );
    const tier3 = resolveBuildRemoteCommand({
      remoteDistDir,
      hostCliMetaPath: missingMetaPath,
      pathEnv: '',
      platform: 'win32',
    });
    assert.equal(tier3.source, 'fallback');
    assert.equal(tier3.runnable, false);
    assert.equal(tier3.command, `addon-host --build-remote --out-dir "${remoteDistDir}"`);

    // Integration: installHost() persists host-cli.json in HOST_DATA_DIR, never leaks into loader shim or plugins/
    const hostDataDir = path.join(tmpDir, 'inst-host-data');
    const pluginsRootDir = path.join(tmpDir, 'inst-plugins');
    const addonsDir = path.join(hostDataDir, 'addons.d');
    const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const realBinPath = path.join(REPO_ROOT, 'bin', 'addon-host.js');
    const lifecyclePort = createElectronHostLifecyclePort({
      cliEntryPath: realBinPath,
      transport: {
        id: 'stub-asar',
        isInstalled: () => true,
        diagnose: () => ({}),
        install: () => ({ status: 'INSTALLED' }),
        upgrade: () => ({ status: 'UPGRADED' }),
        rollback: () => ({ status: 'ROLLED_BACK' }),
      },
    });
    const ctx = lifecyclePort.resolveContext(ANTIGRAVITY_HOST_PROFILE, {
      HOME: tmpDir,
      USERPROFILE: tmpDir,
    }, {
      HOST_DATA_DIR: hostDataDir,
      ADDONS_DIR: addonsDir,
      PLUGINS_ROOT_DIR: pluginsRootDir,
      LOADER_SCRIPT_PATH: loaderPath,
      REMOTE_DIST_DIR: remoteDistDir,
      ASAR_PATH: path.join(tmpDir, 'fake.asar'),
    });
    const instRes = lifecyclePort.installHost(ctx);
    assert.equal(instRes.ok, true);

    const writtenMetaPath = path.join(hostDataDir, DEFAULT_HOST_CLI_META_FILENAME);
    assert.equal(fs.existsSync(writtenMetaPath), true);
    assert.equal(fs.readdirSync(pluginsRootDir).length, 0, 'Must never write under pluginsRootDir');

    const shimSrc = fs.readFileSync(loaderPath, 'utf8');
    assert.equal(shimSrc.includes(realBinPath), false, 'addon-host-loader.js must not leak CLI repo path');

    const svc = createHostAdminService({
      hostVersion: '2.5.4',
      buildSha8: instRes.buildSha8,
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir,
      pluginsRootDir,
      remoteDistDir,
      pathEnv: '',
      loadRawManifests: loadRawManifestsFromDir,
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
    });
    const st = svc.getState();
    assert.equal(st.remoteBundle.buildCommandSource, 'cli-entry');
    assert.equal(st.remoteBundle.buildCommandRunnable, true);
    assert.equal(
      st.remoteBundle.buildCommand,
      `node "${path.resolve(realBinPath)}" --build-remote --out-dir "${remoteDistDir}"`
    );

    // Execute the resolved CLI entry with --build-remote --no-addons --check to prove exit 0
    const execRes = spawnSync(process.execPath, [realBinPath, '--build-remote', '--no-addons', '--check'], {
      encoding: 'utf8',
    });
    assert.equal(execRes.status, 0, execRes.stderr);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));

test('TC-V25-009: createHostAdminService marks remoteBundle needsRebuild=true when packed rendererBundleSha256 or version becomes stale', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0026', () => {
  const fx = setupFixtureEnv();
  try {
    const fsPort = createNodeFileSystemPort();
    const p1Dir = path.join(fx.pluginsRootDir, 'ko-translator');
    const p2Dir = path.join(fx.pluginsRootDir, 'statusbar-ui');
    const p1Path = path.join(p1Dir, 'src', 'index.js');
    const p2Path = path.join(p2Dir, 'src', 'index.js');
    const p1ManifestPath = path.join(fx.addonsDir, 'ko-translator.json');
    const manifestOutPath = path.join(fx.remoteDistDir, 'build-manifest.json');

    const p1InitSha = snapshotRendererBundleInMemory(p1Dir, V4_BUNDLE_SPEC).bundleSha256;
    const p2InitSha = snapshotRendererBundleInMemory(p2Dir, V4_BUNDLE_SPEC).bundleSha256;

    fs.writeFileSync(
      manifestOutPath,
      JSON.stringify({
        schemaVersion: 1,
        buildSha8: '1a25fb86',
        mode: 'packed',
        addons: [
          { pluginId: 'ko-translator', version: '2.3.0', rendererBundleSha256: p1InitSha },
          { pluginId: 'statusbar-ui', version: '1.2.0', rendererBundleSha256: p2InitSha },
        ],
        files: { 'remote.user.js': 'abc', 'bookmarklet.txt': 'def' },
      }),
      'utf8'
    );

    const makeService = () =>
      createHostAdminService({
        hostVersion: '2.5.4',
        buildSha8: 'abcd1234',
        profile: ANTIGRAVITY_HOST_PROFILE,
        addonsDir: fx.addonsDir,
        pluginsRootDir: fx.pluginsRootDir,
        remotePrefsPath: fx.remotePrefsPath,
        remoteDistDir: fx.remoteDistDir,
        strictTrustPolicy: true,
        fsPort,
        isEnabledInDesktopConfig: () => true,
        loadRawManifests: loadRawManifestsFromDir,
        planDesktopAddons: () =>
          planAddonExecution(loadRawManifestsFromDir(fx.addonsDir), {
            pluginsRootDir: fx.pluginsRootDir,
            checkFilesExist: true,
            hostProfileId: ANTIGRAVITY_HOST_PROFILE.id,
            supportedCapabilities: ANTIGRAVITY_HOST_PROFILE.supportedCapabilities,
            hostVersion: '2.5.4',
            strictTrustPolicy: true,
            fsPort,
            isEnabled: () => true,
          }),
        readCurrentPolicy: () => JSON.parse(fs.readFileSync(fx.trustPolicyPath, 'utf8')),
        getLifecycleStates: () => ({ 'ko-translator': 'ACTIVE', 'statusbar-ui': 'ACTIVE' }),
      });

    // 1. Fresh bundle matching live hashes & versions -> up-to-date
    const stFresh = makeService().getState();
    assert.equal(stFresh.remoteBundle.needsRebuild, false);
    assert.deepEqual(stFresh.remoteBundle.stalePluginIds, []);

    // 2. Upgrade trusted plugin src/index.js & trust-policy.json (same pluginId) -> stale!
    const p1UpgradedSrc = "'use strict'; /* v2.3.1 */ module.exports = function(addonHost) { void addonHost.pluginId; };\n";
    fs.writeFileSync(p1Path, p1UpgradedSrc, 'utf8');
    const p1UpgradedSha = snapshotRendererBundleInMemory(p1Dir, V4_BUNDLE_SPEC).bundleSha256;
    const policy = JSON.parse(fs.readFileSync(fx.trustPolicyPath, 'utf8'));
    policy.approved['ko-translator'].rendererBundleSha256 = p1UpgradedSha;
    fs.writeFileSync(fx.trustPolicyPath, JSON.stringify(policy), 'utf8');

    const stStaleTrusted = makeService().getState();
    assert.equal(stStaleTrusted.remoteBundle.needsRebuild, true);
    assert.deepEqual(stStaleTrusted.remoteBundle.stalePluginIds, ['ko-translator']);

    // 3. Modify restricted plugin src/index.js as well -> both flagged stale!
    const p2UpgradedSrc = "'use strict'; /* updated */ module.exports = function(addonHost) { void addonHost.pluginId; };\n";
    fs.writeFileSync(p2Path, p2UpgradedSrc, 'utf8');
    const p2UpgradedSha = snapshotRendererBundleInMemory(p2Dir, V4_BUNDLE_SPEC).bundleSha256;

    const stStaleBoth = makeService().getState();
    assert.equal(stStaleBoth.remoteBundle.needsRebuild, true);
    assert.deepEqual(stStaleBoth.remoteBundle.stalePluginIds, ['ko-translator', 'statusbar-ui']);

    // 4. Rebuild build-manifest.json with matching hashes -> up-to-date again
    fs.writeFileSync(
      manifestOutPath,
      JSON.stringify({
        schemaVersion: 1,
        buildSha8: '2b36fc97',
        mode: 'packed',
        addons: [
          { pluginId: 'ko-translator', version: '2.3.0', rendererBundleSha256: p1UpgradedSha },
          { pluginId: 'statusbar-ui', version: '1.2.0', rendererBundleSha256: p2UpgradedSha },
        ],
        files: { 'remote.user.js': 'abc', 'bookmarklet.txt': 'def' },
      }),
      'utf8'
    );
    const stRebuilt = makeService().getState();
    assert.equal(stRebuilt.remoteBundle.needsRebuild, false);
    assert.deepEqual(stRebuilt.remoteBundle.stalePluginIds, []);

    // 5. Version-only bump in manifest -> flagged stale even with identical rendererBundleSha256
    const p1Manifest = JSON.parse(fs.readFileSync(p1ManifestPath, 'utf8'));
    p1Manifest.version = '2.3.1';
    fs.writeFileSync(p1ManifestPath, JSON.stringify(p1Manifest), 'utf8');
    const stVerStale = makeService().getState();
    assert.equal(stVerStale.remoteBundle.needsRebuild, true);
    assert.deepEqual(stVerStale.remoteBundle.stalePluginIds, ['ko-translator']);
  } finally {
    fx.cleanup();
  }
}));

test('TC-V25-010: universal Userscript + LAN QR status, !hasUserscript rebuild trigger, and dynamic Settings UI action hierarchy (bookmarklet retired in v5.0.0)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0027', async () => {
  const fx = setupFixtureEnv();
  try {
    // 1. Healthy dist reports userscriptPath and extensionDir without retired bookmarklet fields
    const okStatus = readRemoteBundleStatus(fx.remoteDistDir);
    assert.equal(okStatus.hasExtension, true);
    assert.equal(okStatus.extensionDir, path.join(fx.remoteDistDir, 'extension'));
    assert.equal(okStatus.hasUserscript, true);
    assert.equal(okStatus.userscriptPath, path.join(fx.remoteDistDir, 'remote.user.js'));
    assert.equal('hasBookmarklet' in okStatus, false);
    assert.equal('bookmarkletText' in okStatus, false);

    // 2. Removing userscript forces hasUserscript=false & needsRebuild=true; serveCommand is exposed
    fs.rmSync(path.join(fx.remoteDistDir, 'remote.user.js'), { force: true });
    const fsPort = createNodeFileSystemPort();
    const policy = JSON.parse(fs.readFileSync(fx.trustPolicyPath, 'utf8'));
    const svc = createHostAdminService({
      hostVersion: '5.0.0',
      buildSha8: 'abcd1234',
      profile: ANTIGRAVITY_HOST_PROFILE,
      addonsDir: fx.addonsDir,
      pluginsRootDir: fx.pluginsRootDir,
      remotePrefsPath: fx.remotePrefsPath,
      remoteDistDir: fx.remoteDistDir,
      strictTrustPolicy: true,
      fsPort,
      isEnabledInDesktopConfig: () => true,
      loadRawManifests: loadRawManifestsFromDir,
      planDesktopAddons: () => ({ active: [], disabled: [], rejected: [] }),
      readCurrentPolicy: () => policy,
      getLifecycleStates: () => ({}),
    });
    const missingUserState = svc.getState();
    assert.equal(missingUserState.remoteBundle.built, true);
    assert.equal(missingUserState.remoteBundle.hasUserscript, false);
    assert.equal(missingUserState.remoteBundle.userscriptPath, null);
    assert.equal(missingUserState.remoteBundle.needsRebuild, true);
    assert.equal(typeof missingUserState.remoteBundle.serveCommand, 'string');
    assert.ok(missingUserState.remoteBundle.serveCommand.includes('--serve-remote'));

    // 3. Settings UI dynamic action hierarchy: Userscript primary + LAN QR serve button + secondary extension
    const { doc } = createFakeDom();
    const modal = doc.createElement('div');
    modal.className = 'settings-modal-container';
    const sidebarCol = doc.createElement('aside');
    const sidebarTitle = doc.createElement('div');
    sidebarTitle.textContent = '설정';
    const sidebar = doc.createElement('nav');
    const navGeneral = doc.createElement('button');
    navGeneral.textContent = '일반';
    const navBrowser = doc.createElement('button');
    navBrowser.textContent = '브라우저';
    sidebar.appendChild(navGeneral);
    sidebar.appendChild(navBrowser);
    sidebarCol.appendChild(sidebarTitle);
    sidebarCol.appendChild(sidebar);
    const contentPane = doc.createElement('main');
    const nativeBody = doc.createElement('div');
    nativeBody.textContent = '일반 설정';
    contentPane.appendChild(nativeBody);
    modal.appendChild(sidebarCol);
    modal.appendChild(contentPane);
    doc.body.appendChild(modal);

    let bundleFixture = {
      built: true,
      buildSha8: '1a25fb86',
      needsRebuild: false,
      hasExtension: true,
      extensionDir: 'C:\\Users\\demo\\.gemini\\antigravity\\remote-dist\\extension',
      hasUserscript: true,
      userscriptPath: 'C:\\Users\\demo\\.gemini\\antigravity\\remote-dist\\antigravity-remote.user.js',
      buildCommand: 'node "C:\\repo\\bin\\addon-host.js" --build-remote',
      serveCommand: 'node "C:\\repo\\bin\\addon-host.js" --serve-remote --once',
    };

    const ui = createHostSettingsUi(doc, {}, {
      settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
      extraNoTranslateAttributes: ANTIGRAVITY_HOST_PROFILE.extraNoTranslateAttributes,
      hostBridge: {
        getHostAdminState: async () => ({
          ok: true,
          host: { version: '5.0.0', buildSha8: '1234abcd', profileId: 'antigravity-desktop' },
          summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
          addons: [],
          remoteBundle: bundleFixture,
        }),
        setRemoteAddonPreference: async () => ({ ok: true }),
      },
    });
    assert.equal(ui.ensureMount(), true);
    ui.getElements().navElement.dispatchClick();
    await new Promise((r) => setImmediate(r));

    const sr = ui.getClosedShadowRoots()[0];
    const cmdBtnUp = sr.querySelector('[data-ah-action="copy-command"]');
    const userBtnUp = sr.querySelector('[data-ah-action="copy-userscript-path"]');
    const serveBtnUp = sr.querySelector('[data-ah-action="copy-serve-command"]');
    const extBtnUp = sr.querySelector('[data-ah-action="copy-extension-path"]');
    const bmBtnHidden = sr.querySelector('[data-ah-action="copy-bookmarklet"]');
    const guideEl = sr.querySelector('.ah-install-guide');

    assert.ok(cmdBtnUp);
    assert.ok(userBtnUp);
    assert.ok(serveBtnUp);
    assert.ok(extBtnUp);
    assert.equal(bmBtnHidden, null, 'Retired bookmarklet button must never render');
    assert.ok(guideEl && guideEl.textContent.includes('.user.js'));
    assert.equal(userBtnUp.className.includes('ah-btn-primary'), true, 'Copy userscript path is primary when up to date');
    assert.equal(extBtnUp.className.includes('ah-btn-primary'), false, 'Copy extension path is secondary when userscript is present');
    assert.equal(cmdBtnUp.className.includes('ah-btn-primary'), false, 'Copy command is secondary when up to date');

    // When needsRebuild is true, Copy command becomes primary and Copy userscript path becomes secondary
    bundleFixture = {
      ...bundleFixture,
      needsRebuild: true,
    };
    await ui.refresh();
    const cmdBtnStale = sr.querySelector('[data-ah-action="copy-command"]');
    const userBtnStale = sr.querySelector('[data-ah-action="copy-userscript-path"]');
    assert.equal(cmdBtnStale.className.includes('ah-btn-primary'), true);
    assert.equal(userBtnStale.className.includes('ah-btn-primary'), false);
    assert.equal(sr.querySelector('[data-ah-action="copy-bookmarklet"]'), null);
    ui.dispose();
  } finally {
    fx.cleanup();
  }
}));
