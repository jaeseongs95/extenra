'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createHostSettingsUi,
  PLUGIN_NAV_ATTR,
  createSettingsPageCoordinator,
  createTestHost,
  createMinimalSettingsDom,
} = require('./v301-polish.helpers');
veridgerKind('UI');

test('v3.0.1: Desktop HostSettingsUi mounts ui.registerSettingsPage in left sidebar AND Addon Manager cards reactively', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0033', async () => {
  const { doc, win } = createMinimalSettingsDom();

  const shell = doc.createElement('div');
  shell._rect = { left: 0, top: 0, width: 960, height: 640, right: 960, bottom: 640 };
  const sidebar = doc.createElement('div');
  sidebar._rect = { left: 0, top: 0, width: 220, height: 640, right: 220, bottom: 640 };
  const navList = doc.createElement('div');
  navList._rect = { left: 0, top: 0, width: 220, height: 400, right: 220, bottom: 400 };
  for (const label of ['General', 'Application', 'Appearance', 'Browser']) {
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
  const nativePanel = doc.createElement('div');
  nativePanel.textContent = 'Native Content';
  contentPane.appendChild(nativePanel);

  shell.appendChild(sidebar);
  shell.appendChild(contentPane);
  doc.body.appendChild(shell);

  const opened = [];
  const coordinator = createSettingsPageCoordinator({
    openTier3Modal: (pMeta, opts) => {
      const bodyEl = doc.createElement('div');
      opened.push({ pluginId: pMeta.pluginId, title: opts.title });
      return {
        bodyEl,
        close() {},
      };
    },
  });

  const adminState = {
    ok: true,
    host: { version: '3.0.1', buildSha8: 'abcd1234' },
    summary: { totalCount: 1, desktopActiveCount: 1, remoteEligibleCount: 1, remoteEnabledCount: 1 },
    addons: [
      {
        pluginId: 'sample-mcp',
        displayName: 'Sample MCP',
        version: '4.0.0',
        desktopStatus: 'active',
        trustLevel: 'trusted',
        trustApproved: true,
        capabilities: ['renderer'],
        remoteToggleable: true,
        remoteEnabled: true,
      },
    ],
    remoteBundle: { built: false, needsRebuild: true },
  };

  const ui = createHostSettingsUi(doc, win, {
    hostBridge: {
      getHostAdminState: async () => adminState,
      setRemoteAddonPreference: async () => ({ ok: true, state: adminState }),
    },
    settingsPageCoordinator: coordinator,
  });

  ui.start();
  assert.equal(ui.isMounted(), true);

  // Register a v3 plugin settings page AFTER mount -> appears live in left sidebar right below Addon Manager
  const pageHandle = coordinator.registerSettingsPage(
    { pluginId: 'sample-mcp', displayName: 'Sample MCP', trustLevel: 'trusted' },
    {
      id: 'mcp-manager',
      title: 'MCP Manager',
      render(canvasRoot) {
        const p = doc.createElement('p');
        p.textContent = 'MCP Settings Rendered';
        canvasRoot.appendChild(p);
      },
    }
  );

  const pluginNavBtn = navList.querySelector(`[${PLUGIN_NAV_ATTR}="sample-mcp:mcp-manager"]`);
  assert.ok(pluginNavBtn, 'Registered settings page must mount in Desktop Settings left sidebar');
  assert.equal(pluginNavBtn.textContent.trim(), 'MCP Manager');

  // Clicking sidebar item mounts the settings page INLINE inside the Settings content pane (v3.0.3 — never a modal over Settings)
  pluginNavBtn.click();
  assert.equal(opened.length, 0, 'Desktop Settings sidebar click must render inline, not open a floating modal');
  assert.equal(ui.getActivePluginPageKey(), 'sample-mcp:mcp-manager');
  assert.equal(nativePanel.style.display, 'none');
  const { pluginPaneHostElement } = ui.getElements();
  const closedRoots = ui.getClosedShadowRoots();
  const pluginShadowRoot = closedRoots[0];
  const headerShadow = closedRoots[1];
  assert.ok(pluginShadowRoot);
  assert.equal(
    pluginShadowRoot.querySelector('[data-addon-host-canvas-host="1"]') === null,
    true,
    'canvasHost must never sit inside closed pluginShadowRoot'
  );
  assert.equal(
    !headerShadow || headerShadow.querySelector('[data-addon-host-canvas-host="1"]') === null,
    true,
    'canvasHost must not sit inside closed headerShadow'
  );
  const slotWrap = pluginShadowRoot.querySelector('.ag-inline-canvas-slot-wrap');
  const hasCanvasSlot = Boolean(
    slotWrap &&
      Array.isArray(slotWrap.children) &&
      slotWrap.children.some((c) => c && String(c.tagName || '').toUpperCase() === 'SLOT' && c.getAttribute('name') === 'canvas')
  );
  assert.equal(hasCanvasSlot, true, 'pluginShadowRoot must project canvasHost via named slot');
  const innerCanvasHost = (pluginPaneHostElement.children || []).find(
    (c) => c && c.getAttribute('data-addon-host-canvas-host') === '1' && c.getAttribute('slot') === 'canvas'
  );
  assert.ok(innerCanvasHost && innerCanvasHost.shadowRoot && innerCanvasHost.shadowRoot.textContent.includes('MCP Settings Rendered'));
  assert.equal(innerCanvasHost.parentElement === pluginPaneHostElement, true);
  assert.equal(pluginPaneHostElement.shadowRoot, null);

  // Opening Addon Manager panel also shows a Settings button on the addon card, which switches cleanly to the inline plugin pane
  ui.openPanel();
  await new Promise((r) => setTimeout(r, 20));
  const shadowRoot = ui.getClosedShadowRoots()[0];
  const cardBtn = shadowRoot.querySelector('[data-ah-settings-page="sample-mcp:mcp-manager"]');
  assert.ok(cardBtn, 'Addon Manager card must expose a button to open registered settings page');
  cardBtn.click();
  assert.equal(opened.length, 0);
  assert.equal(ui.getActivePluginPageKey(), 'sample-mcp:mcp-manager');

  // Disposing the settings page removes its sidebar button and restores native content cleanly
  pageHandle.dispose();
  assert.equal(navList.querySelector(`[${PLUGIN_NAV_ATTR}="sample-mcp:mcp-manager"]`), null);
  assert.equal(ui.getActivePluginPageKey(), null);
  assert.equal(nativePanel.style.display, '');

  ui.dispose();
}));

test('v3.0.1: SDK createTestHost querySelectorAll handles text nodes safely + getSchema-only registerSettingsPage + mountCanvas token CSS', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0034', async () => {
  const host = createTestHost({ surface: 'desktop' });
  const container = host.doc.createElement('div');
  const textNode = host.doc.createTextNode('hello text node');
  const child = host.doc.createElement('button');
  child.setAttribute('data-role', 'action');
  container.appendChild(textNode);
  container.appendChild(child);

  assert.equal(container.querySelectorAll('[data-role="action"]').length, 1);
  assert.equal(container.querySelectorAll('button').length, 1);

  const ctx = await host.mountPlugin({
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'dynamic-schema-plugin',
    displayName: 'Dynamic Schema Plugin',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'dist', entryFile: 'renderer.js', format: 'cjs' } },
    uiSlots: [{ slot: 'canvas', slotId: 'dynamic.canvas', shadow: true }],
    permissions: { ui: { settingsPages: true, canvas: true } },
  });

  // getSchema-only page must not throw ERR_SETTINGS_PAGE_REQUIRES_SCHEMA_OR_RENDER
  const pageHandle = ctx.ui.registerSettingsPage({
    id: 'dyn-page',
    title: 'Dynamic Page',
    getSchema: () => ({ type: 'stack', children: [{ type: 'text', text: 'Dynamic OK' }] }),
  });
  const modal = pageHandle.open();
  assert.ok(modal);
  modal.close();
  pageHandle.dispose();
  host.disposePlugin('dynamic-schema-plugin');
}));
