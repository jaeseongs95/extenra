'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  createSurfaceGeometry,
  createRendererKernel,
  verifyRemoteBundleAst,
  REPO_ROOT,
  makeGeometryMockDom,
} = require('./v24-surface-geometry.helpers');
veridgerKind('UNIT');

test('TC-SG-001: surface-geometry.js satisfies SOLID #0 (zero vendor literals, zero Node imports, AST clean)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0052', () => {
  const filePath = path.join(REPO_ROOT, 'src', 'runtime', 'renderer', 'surface-geometry.js');
  const src = fs.readFileSync(filePath, 'utf8');
  const forbidden = [/antigravity/i, /data-agy-/i, /\bAGY_/, /require\(['"](?:node:)?(?:fs|path|os|electron)['"]\)/];
  for (const re of forbidden) {
    assert.equal(re.test(src), false, `Forbidden pattern ${re} leaked into surface-geometry.js`);
  }
  const ast = verifyRemoteBundleAst(src, { isHostBundle: true });
  assert.equal(ast.ok, true, `AST violations: ${JSON.stringify(ast.violations)}`);
}));

test('TC-SG-003: Direct selector resolution respects surface priority, skips hidden/zero elements, and ignores addon portals', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0053', () => {
  const { doc, win, makeEl, selectorMatches } = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });

  // Hidden settings modal (display: none) + addon modal portal dialog MUST be ignored
  const hiddenSettings = makeEl('div', { left: 200, top: 80, right: 1200, bottom: 820, width: 1000, height: 740 }, { display: 'none' });
  const addonDialog = makeEl(
    'dialog',
    { left: 100, top: 50, right: 900, bottom: 700, width: 800, height: 650 },
    { attrs: { 'data-addon-host-modal-dialog': '1' } }
  );
  const customizationsEl = makeEl('div', { left: 260, top: 36, right: 1440, bottom: 872, width: 1180, height: 836 });
  const workspaceEl = makeEl('main', { left: 260, top: 36, right: 1440, bottom: 900, width: 1180, height: 864 });

  selectorMatches['.settings-modal-container'] = [hiddenSettings, addonDialog];
  selectorMatches['[data-testid="customizations-view"]'] = [customizationsEl];
  selectorMatches.main = [workspaceEl];

  const sg = createSurfaceGeometry(doc, win, {
    uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
    uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
  });

  assert.deepEqual(sg.listSurfaces(), ['settings-pane', 'customizations-page', 'automation-page', 'workspace', 'viewport']);

  // customizations-page (priority 80) beats workspace (priority 50), while hidden/addon settings are ignored
  const active = sg.getActiveSurface();
  assert.equal(Object.isFrozen(active), true);
  assert.equal(active.surfaceId, 'customizations-page');
  assert.equal(active.matched, true);
  assert.equal(active.source, 'selector');
  assert.equal(active.left, 260);
  assert.equal(active.top, 36);
  assert.equal(active.width, 1180);
  assert.equal(active.height, 836);
  assert.equal(active.centerX, 850);
  assert.equal(active.centerY, 454);
  assert.equal(active.insetLeft, 260);
  assert.equal(active.insetTop, 36);
  assert.equal(active.insetRight, 0);
  assert.equal(active.insetBottom, 28);

  // When a real visible settings modal opens, priority 100 takes over
  const visibleSettings = makeEl('div', { left: 220, top: 100, right: 1220, bottom: 800, width: 1000, height: 700 });
  selectorMatches['.settings-modal-container'] = [visibleSettings];
  const nextActive = sg.getActiveSurface();
  assert.equal(nextActive.surfaceId, 'settings-pane');
  assert.equal(nextActive.centerX, 720);
  assert.equal(nextActive.centerY, 450);
}));

test('TC-SG-004: Chrome subtraction computes exact content center when direct selector is absent and ignores top horizontal nav', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0054', () => {
  const { doc, win, makeEl, selectorMatches } = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });

  const leftSidebar = makeEl('aside', { left: 0, top: 36, right: 260, bottom: 900, width: 260, height: 864 });
  const topNav = makeEl('nav', { left: 0, top: 36, right: 1440, bottom: 80, width: 1440, height: 44 }); // horizontal bar -> must NOT be treated as left sidebar
  const rightOverview = makeEl('div', { left: 1180, top: 36, right: 1440, bottom: 900, width: 260, height: 864 });
  const bottomBar = makeEl('div', { left: 0, top: 872, right: 1440, bottom: 900, width: 1440, height: 28 });

  selectorMatches.aside = [leftSidebar];
  selectorMatches.nav = [topNav];
  selectorMatches['[data-testid="overview-panel"]'] = [rightOverview];
  selectorMatches['[data-testid="status-bar"]'] = [bottomBar];

  const sg = createSurfaceGeometry(doc, win, {
    uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
    uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
  });

  const bounds = sg.getSurfaceBounds('customizations-page');
  assert.equal(bounds.surfaceId, 'customizations-page');
  assert.equal(bounds.matched, true);
  assert.equal(bounds.source, 'chrome-subtracted');
  assert.equal(bounds.left, 260);
  assert.equal(bounds.right, 1180);
  assert.equal(bounds.top, 36);
  assert.equal(bounds.bottom, 872);
  assert.equal(bounds.width, 920);
  assert.equal(bounds.height, 836);
  assert.equal(bounds.centerX, 720);
  assert.equal(bounds.centerY, 454);
  assert.equal(bounds.insetLeft, 260);
  assert.equal(bounds.insetRight, 260);
  assert.equal(bounds.insetTop, 36);
  assert.equal(bounds.insetBottom, 28);
}));

test('TC-SG-006: Kernel addonHost exposes getSurfaceBounds/getActiveSurface/listSurfaces and openModal surface alignment + resize sync', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0055', () => {
  const { doc, win, makeEl, selectorMatches } = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });
  const leftSidebar = makeEl('aside', { left: 0, top: 36, right: 280, bottom: 900, width: 280, height: 864 });
  selectorMatches.aside = [leftSidebar];

  const kernel = createRendererKernel(doc, win);
  const token = 'test-token-surface-geometry-123456';
  const boot = kernel.boot({
    docGenId: 1,
    hostToken: token,
    hostProfileId: 'antigravity-desktop',
    uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
    uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
  });
  assert.equal(boot.ok, true);

  const handle = kernel.createPluginHandle(
    {
      pluginId: 'mcp-manager-test',
      version: '5.0.0',
      apiVersion: 3,
      trustLevel: 'restricted',
      permissions: { ui: { overlays: true } },
    },
    token
  );

  // 1. Direct query APIs on AddonContextV3 ctx.ui
  const bounds = handle.ui.getSurfaceBounds('customizations-page');
  assert.equal(bounds.left, 280);
  assert.equal(bounds.width, 1160);
  assert.equal(bounds.centerX, 860);
  assert.equal(bounds.centerY, 468);
  assert.equal(handle.ui.getActiveSurface().centerX, 860);
  assert.ok(handle.ui.listSurfaces().includes('customizations-page'));

  // 2. openModal({ placement: { zone: 'surface-center', surface: 'customizations-page' } }) aligns dialog to surface & tracks resize
  const modal = handle.ui.openModal({
    title: 'Surface Modal',
    tree: { type: 'text', text: 'Surface Modal' },
    placement: { zone: 'surface-center', surface: 'customizations-page', width: 400, height: 300 },
  });
  const initPlace = modal.getPlacement();
  assert.equal(initPlace.surfaceId, 'customizations-page');
  assert.equal(initPlace.zone, 'surface-center');
  assert.ok(win.getResizeListenerCount() >= 1);

  // Window resize recalculates placement cleanly
  const settingsPanel = makeEl('div', { left: 300, top: 100, right: 1100, bottom: 700, width: 800, height: 600 });
  selectorMatches['.settings-modal-container'] = [settingsPanel];
  win.emitResize(1600, 900);
  assert.equal(handle.ui.getSurfaceBounds('settings-pane').centerX, 700);
  assert.equal(handle.ui.getSurfaceBounds('settings-pane').centerY, 400);

  // Closing detaches resize listener cleanly
  modal.close();
  assert.equal(win.getResizeListenerCount(), 0);

  // 3. Disposed handle throws ERR_PLUGIN_HANDLE_DISPOSED
  handle.lifecycle.dispose();
  assert.throws(() => handle.ui.getSurfaceBounds(), /ERR_PLUGIN_HANDLE_DISPOSED/);
  assert.throws(() => handle.ui.getActiveSurface(), /ERR_PLUGIN_HANDLE_DISPOSED/);
  assert.throws(() => handle.ui.listSurfaces(), /ERR_PLUGIN_HANDLE_DISPOSED/);
}));

test('TC-SG-007: Real Antigravity 2.0 DOM selectors (sidebar-split / conversation-list-sidebar / layout-status-bar / sidecars-view / conversation-view) and anchorEl container fallback center modals accurately', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0056', () => {
  // 1. Real Antigravity 2.0 Customizations page DOM (ZERO legacy customizations-view / aside / nav)
  const { doc, win, makeEl, selectorMatches } = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });
  const sidebarSplitPane = makeEl('div', { left: 0, top: 36, right: 260, bottom: 872, width: 260, height: 836 });
  const convoSidebar = makeEl('div', { left: 0, top: 84, right: 260, bottom: 812, width: 260, height: 728 });
  const layoutStatusBar = makeEl('div', { left: 0, top: 872, right: 1440, bottom: 900, width: 1440, height: 28 });

  selectorMatches['[data-testid="sidebar-split"] > :first-child'] = [sidebarSplitPane];
  selectorMatches['[data-testid="conversation-list-sidebar"]'] = [convoSidebar];
  selectorMatches['[data-testid="layout-status-bar"]'] = [layoutStatusBar];

  const kernel = createRendererKernel(doc, win);
  const token = 'test-token-real-dom-v252-123456';
  assert.equal(
    kernel.boot({
      docGenId: 1,
      hostToken: token,
      hostProfileId: 'antigravity-desktop',
      uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
      uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
    }).ok,
    true
  );

  const handle = kernel.createPluginHandle(
    {
      pluginId: 'mcp-manager-real-dom',
      version: '5.0.0',
      apiVersion: 3,
      trustLevel: 'trusted',
      permissions: { ui: { overlays: true } },
    },
    token
  );

  const bounds = handle.ui.getSurfaceBounds('customizations-page');
  assert.equal(bounds.surfaceId, 'customizations-page');
  assert.equal(bounds.matched, true);
  assert.equal(bounds.source, 'chrome-subtracted');
  assert.equal(bounds.left, 260);
  assert.equal(bounds.top, 36);
  assert.equal(bounds.right, 1440);
  assert.equal(bounds.bottom, 872);
  assert.equal(bounds.width, 1180);
  assert.equal(bounds.height, 836);
  assert.equal(bounds.centerX, 850);
  assert.equal(bounds.centerY, 454);
  assert.equal(bounds.insetLeft, 260);
  assert.equal(bounds.insetBottom, 28);

  const modal = handle.ui.openModal({
    title: 'Real DOM Modal',
    placement: { zone: 'surface-center', surface: 'customizations-page', width: 400, height: 300 },
  });
  const mPlace = modal.getPlacement();
  assert.equal(mPlace.surfaceId, 'customizations-page');
  modal.close();

  // 2. Real Antigravity 2.0 Automations (sidecars-view) and Conversation (conversation-view) direct matches
  selectorMatches['[data-testid="sidecars-view"]'] = [
    makeEl('div', { left: 260, top: 36, right: 1440, bottom: 872, width: 1180, height: 836 }),
  ];
  const autoBounds = handle.ui.getSurfaceBounds('automation-page');
  assert.equal(autoBounds.matched, true);
  assert.equal(autoBounds.source, 'selector');
  assert.equal(autoBounds.centerX, 850);

  selectorMatches['[data-testid="conversation-view"]'] = [
    makeEl('div', { left: 260, top: 36, right: 1120, bottom: 872, width: 860, height: 836 }),
  ];
  const wsBounds = handle.ui.getSurfaceBounds('workspace');
  assert.equal(wsBounds.matched, true);
  assert.equal(wsBounds.source, 'selector');
  assert.equal(wsBounds.centerX, 690);

  // 3. Collapsed left sidebar (width: 0) must NOT falsely offset left
  const collapsedDom = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });
  collapsedDom.selectorMatches['[data-testid="sidebar-split"] > :first-child'] = [
    collapsedDom.makeEl('div', { left: 0, top: 36, right: 0, bottom: 872, width: 0, height: 836 }),
  ];
  collapsedDom.selectorMatches['[data-testid="layout-status-bar"]'] = [
    collapsedDom.makeEl('div', { left: 0, top: 872, right: 1440, bottom: 900, width: 1440, height: 28 }),
  ];
  const collapsedSg = createSurfaceGeometry(collapsedDom.doc, collapsedDom.win, {
    uiSurfaces: ANTIGRAVITY_REMOTE_WEB_PROFILE.uiSurfaces,
    uiAnchors: ANTIGRAVITY_REMOTE_WEB_PROFILE.uiAnchors,
  });
  const collapsedBounds = collapsedSg.getSurfaceBounds('customizations-page');
  assert.equal(collapsedBounds.matched, true);
  assert.equal(collapsedBounds.source, 'chrome-subtracted');
  assert.equal(collapsedBounds.left, 0);
  assert.equal(collapsedBounds.centerX, 720);
  assert.equal(collapsedBounds.insetBottom, 28);

  // 4. Vendor-neutral anchorEl container fallback when ZERO profile selectors match (resilient to future DOM renames)
  const renamedDom = makeGeometryMockDom({ viewportWidth: 1440, viewportHeight: 900 });
  const rootWrapper = renamedDom.makeEl('div', { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 });
  const contentPane = renamedDom.makeEl('div', { left: 280, top: 36, right: 1440, bottom: 872, width: 1160, height: 836 });
  const innerCard = renamedDom.makeEl('div', { left: 420, top: 200, right: 820, bottom: 260, width: 400, height: 60 });
  const triggerBtn = renamedDom.makeEl('button', { left: 440, top: 210, right: 560, bottom: 242, width: 120, height: 32 });
  renamedDom.doc.body.appendChild(rootWrapper);
  rootWrapper.appendChild(contentPane);
  contentPane.appendChild(innerCard);
  innerCard.appendChild(triggerBtn);

  const renamedKernel = createRendererKernel(renamedDom.doc, renamedDom.win);
  assert.equal(
    renamedKernel.boot({
      docGenId: 1,
      hostToken: token,
      hostProfileId: 'antigravity-desktop',
      uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
      uiSurfaces: ANTIGRAVITY_HOST_PROFILE.uiSurfaces,
    }).ok,
    true
  );
  const renamedHandle = renamedKernel.createPluginHandle(
    {
      pluginId: 'mcp-manager-anchor-fallback',
      version: '5.0.0',
      apiVersion: 3,
      trustLevel: 'trusted',
      permissions: { ui: { overlays: true } },
    },
    token
  );

  // Without anchorEl -> viewport fallback
  const noAnchorBounds = renamedHandle.ui.getSurfaceBounds('customizations-page');
  assert.equal(noAnchorBounds.matched, false);
  assert.equal(noAnchorBounds.source, 'viewport');

  // With anchorEl -> picks right-hand contentPane (ignoring full-viewport rootWrapper and tiny innerCard)
  const anchorBounds = renamedHandle.ui.getSurfaceBounds({ surface: 'customizations-page', anchorEl: triggerBtn });
  assert.equal(anchorBounds.source, 'anchor-container');
  assert.equal(anchorBounds.matched, true);
  assert.equal(anchorBounds.left, 280);
  assert.equal(anchorBounds.insetBottom, 28);

  const anchorModal = renamedHandle.ui.openModal({
    title: 'Anchor Modal',
    placement: { zone: 'surface-center', surface: 'customizations-page', anchorEl: triggerBtn, width: 400, height: 300 },
  });
  assert.equal(anchorModal.getPlacement().surfaceId, 'customizations-page');
  anchorModal.close();

  handle.lifecycle.dispose();
  renamedHandle.lifecycle.dispose();
}));
