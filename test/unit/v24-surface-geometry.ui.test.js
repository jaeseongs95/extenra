'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  validateHostProfile,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  createSurfaceGeometry,
  createRendererKernel,
  buildUiGridMergeCss,
  buildHostLoaderScriptSource,
  verifyRemoteBundleAst,
  REPO_ROOT,
  makeGeometryMockDom,
} = require('./v24-surface-geometry.helpers');
veridgerKind('UI');

test('TC-SG-002: HostProfile uiSurfaces validates on Desktop & Remote Web profiles and rejects malformed descriptors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0016', () => {
  assert.equal(validateHostProfile(ANTIGRAVITY_HOST_PROFILE).ok, true);
  assert.equal(validateHostProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE).ok, true);

  const browserProfile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);
  assert.ok(browserProfile.uiSurfaces['customizations-page']);
  assert.ok(browserProfile.uiSurfaces['settings-pane']);
  assert.ok(browserProfile.uiSurfaces.workspace);
  assert.doesNotThrow(() => JSON.stringify(browserProfile));

  const base = { id: 'test-host', resolvePaths: () => ({}) };
  assert.equal(validateHostProfile({ ...base, uiSurfaces: [] }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiSurfaces: { bad: { selectors: [123] } } }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiSurfaces: { bad: { priority: NaN } } }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiSurfaces: { bad: { safeInsets: { top: -10 } } } }).ok, false);
}));

test('TC-SG-005: Safe viewport fallback handles absent DOM matches and unknown surface IDs safely', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0017', () => {
  const { doc, win } = makeGeometryMockDom({ viewportWidth: 1200, viewportHeight: 800 });
  const sg = createSurfaceGeometry(doc, win, {
    uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
    uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
  });

  const vp = sg.getSurfaceBounds('viewport');
  assert.equal(vp.surfaceId, 'viewport');
  assert.equal(vp.matched, true);
  assert.equal(vp.source, 'viewport');
  assert.equal(vp.top, 36);
  assert.equal(vp.width, 1200);
  assert.equal(vp.height, 764);
  assert.equal(vp.centerX, 600);
  assert.equal(vp.centerY, 418);

  const unknown = sg.getSurfaceBounds('non-existent-screen');
  assert.equal(unknown.surfaceId, 'viewport');
  assert.equal(unknown.requestedSurfaceId, 'non-existent-screen');
  assert.equal(unknown.matched, false);
  assert.equal(unknown.centerX, 600);
}));

test('TC-GM-001: Declarative uiGridMerges validation, selector sanitization, pure CSS generation, SOLID #0, and <4096B Linux/Windows thin shim budget', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0018', () => {
  // 1. Profile contract validation (desktop & remote-web + malformed rejections)
  assert.equal(validateHostProfile(ANTIGRAVITY_HOST_PROFILE).ok, true);
  assert.equal(validateHostProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE).ok, true);
  assert.equal(ANTIGRAVITY_HOST_PROFILE.uiGridMerges.length, 1);

  const browserProfile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);
  assert.equal(browserProfile.uiGridMerges.length, 1);
  assert.equal(browserProfile.uiGridMerges[0].section, '[data-testid="customizations-installed-plugins"]');
  assert.equal(browserProfile.uiGridMerges[0].secondary, '[data-testid="cloud-app-cards"]');
  assert.doesNotThrow(() => JSON.stringify(browserProfile));

  const base = { id: 'test-host', resolvePaths: () => ({}) };
  assert.equal(validateHostProfile({ ...base, uiGridMerges: 'bad' }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiGridMerges: [{ section: '', secondary: '.b' }] }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiGridMerges: [{ section: '.a', secondary: '.b', minWidthPx: -1 }] }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiGridMerges: [{ section: '.a', secondary: '.b', columns: 1 }] }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiGridMerges: [{ section: '.a', secondary: '.b', columns: 13 }] }).ok, false);
  assert.equal(validateHostProfile({ ...base, uiGridMerges: [{ section: '.a', secondary: '.b', gapPx: -4 }] }).ok, false);

  // 2. CSS generation & selector injection blocking
  const css = buildUiGridMergeCss([
    ...ANTIGRAVITY_HOST_PROFILE.uiGridMerges,
    { section: '.ok } body { display: none', secondary: '.b' },
    { section: '@import url(x)', secondary: '.b' },
    { section: '.a', secondary: '</style><script>alert(1)</script>' },
    { section: '.a/*comment*/', secondary: '.b' },
    { section: '.a', secondary: '.b;color:red' },
  ]);
  assert.ok(css.includes('@media (min-width: 640px)'));
  assert.ok(css.includes('display: contents'));
  assert.ok(css.includes('customizations-installed-plugins'));
  assert.equal(css.includes('display: none'), false);
  assert.equal(css.includes('@import'), false);
  assert.equal(css.includes('</style>'), false);
  assert.equal(css.includes('color:red'), false);

  // 3. Idempotent style injection in kernel.boot()
  const { doc, win } = makeGeometryMockDom({ viewportWidth: 1024, viewportHeight: 768 });
  const headEl = doc.createElement('head');
  doc.head = headEl;
  doc.querySelector = (sel) => {
    if (sel === 'style[data-addon-host-ui-grid-merge="1"]') {
      return headEl.children.find((c) => c.getAttribute('data-addon-host-ui-grid-merge') === '1') || null;
    }
    return null;
  };
  const kernel = createRendererKernel(doc, win);
  const boot = kernel.boot({
    docGenId: 1,
    hostToken: 'test-token-grid-merge-123456',
    hostProfileId: 'antigravity-desktop',
    uiGridMerges: ANTIGRAVITY_HOST_PROFILE.uiGridMerges,
  });
  assert.equal(boot.ok, true);
  assert.equal(boot.hasUiGridMerges, true);
  assert.equal(headEl.children.length, 1);
  assert.equal(headEl.children[0].getAttribute('data-addon-host-ui-grid-merge'), '1');
  assert.equal(headEl.children[0].getAttribute('data-addon-host-ignore'), 'true');
  assert.ok(headEl.children[0].textContent.includes('display: contents'));

  // 4. SOLID #0 & AST verification on kernel.js
  const kernelSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'kernel.js'), 'utf8');
  assert.equal(/antigravity/i.test(kernelSrc), false);
  assert.equal(/data-agy-/i.test(kernelSrc), false);
  assert.equal(/customizations-installed-plugins/i.test(kernelSrc), false);
  assert.equal(/cloud-app-cards/i.test(kernelSrc), false);
  const ast = verifyRemoteBundleAst(kernelSrc, { isHostBundle: true });
  assert.equal(ast.ok, true, `kernel.js AST violations: ${JSON.stringify(ast.violations)}`);

  // 5. Thin shim stays strictly under 4096 bytes on BOTH Windows & Linux CI runner paths
  const longWinBase = 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\addon-host-v2-tc008-long-ci-runner-dir-999999';
  const winShim = buildHostLoaderScriptSource(
    {
      LOADER_SCRIPT_PATH: `${longWinBase}\\addon-host-loader.js`,
      ADDONS_DIR: `${longWinBase}\\addons.d`,
      PLUGINS_ROOT_DIR: `${longWinBase}\\plugins`,
      CONFIG_JSON_PATH: `${longWinBase}\\config.json`,
      TRUST_POLICY_PATH: `${longWinBase}\\trust-policy.json`,
    },
    ANTIGRAVITY_HOST_PROFILE,
    { hostVersion: '2.5.3', buildSha8: 'testsha8', runtimeEntryDir: `${longWinBase}\\runtime\\testsha8` }
  );
  assert.equal(winShim.length < 4096, true, `Windows long-path shim exceeded 4096B: ${winShim.length}`);
  assert.match(winShim, /const _B\s*=\s*/);
  assert.match(winShim, /uiGridMerges/);

  const linuxRunnerHome = '/home/runner/work/antigravity-addons/antigravity-addons/.tmp-e2e-runner';
  const linuxShim = buildHostLoaderScriptSource(
    {
      HOME_DIR: linuxRunnerHome,
      HOST_DATA_DIR: `${linuxRunnerHome}/.gemini/antigravity`,
      ADDONS_DIR: `${linuxRunnerHome}/.gemini/antigravity/addons.d`,
      PLUGINS_ROOT_DIR: `${linuxRunnerHome}/.gemini/config/plugins`,
      CONFIG_JSON_PATH: `${linuxRunnerHome}/.gemini/config/config.json`,
      MCP_CONFIG_PATH: `${linuxRunnerHome}/.gemini/config/mcp_config.json`,
      MCP_CONFIG_LEGACY_PATH: `${linuxRunnerHome}/.gemini/antigravity/mcp_config.json`,
      CONFIG_BACKUPS_DIR: `${linuxRunnerHome}/.gemini/config/.mcp-manager-backups`,
      TRUST_POLICY_PATH: `${linuxRunnerHome}/.gemini/antigravity/trust-policy.json`,
      REMOTE_PREFS_PATH: `${linuxRunnerHome}/.gemini/antigravity/remote-preferences.json`,
      REMOTE_DIST_DIR: `${linuxRunnerHome}/.gemini/antigravity/remote-dist`,
    },
    ANTIGRAVITY_HOST_PROFILE,
    {
      hostVersion: '2.5.3',
      buildSha8: 'testsha8',
      runtimeEntryDir: '/home/runner/work/antigravity-addons/antigravity-addons/dist/runtime',
    }
  );
  assert.equal(linuxShim.length < 4096, true, `Linux long-path shim exceeded 4096B: ${linuxShim.length}`);
  assert.match(linuxShim, /const _B\s*=\s*/);
  assert.match(linuxShim, /uiGridMerges/);
}));
