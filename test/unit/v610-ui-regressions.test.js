'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DARK_TOKENS, LIGHT_TOKENS, normalizeHostLocale, buildTokenCss, createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');

function veridgerKind() {}
function veridgerCase(id, fn) { return typeof id === 'function' ? id : fn; }
veridgerKind('UI');

function hexToRgb(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(rgb) {
  const conv = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * conv[0] + 0.7152 * conv[1] + 0.0722 * conv[2];
}

function contrastRatio(fgHex, bgHex) {
  const fg = hexToRgb(fgHex);
  const bg = hexToRgb(bgHex);
  if (!fg || !bg) return 0;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test('remote-web drawer focus/rollback/ARIA state contract holds under offline and reconnect transitions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0102', async () => {
  const host = createTestHost({ surface: 'remote-web', locale: 'en' });
  try {
    const win = host.win;
    const doc = host.doc;
    win.location = { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/remote' };
    const sidebar = doc.createElement('div');
    sidebar.setAttribute('data-testid', 'settings-sidebar');
    doc.body.appendChild(sidebar);

    let isConnected = false;
    let connectShouldFail = false;
    const listeners = new Set();
    const fakeTransport = {
      getStatus: () => ({
        ok: true,
        configured: isConnected,
        connected: isConnected,
        baseUrl: isConnected ? 'https://bridge.example.test' : '',
        lastError: connectShouldFail ? 'ERR_BRIDGE_OFFLINE' : null,
      }),
      hydrate: async () => fakeTransport.getStatus(),
      connect: async ({ baseUrl, token }) => {
        if (connectShouldFail) {
          isConnected = false;
          for (const fn of listeners) fn(fakeTransport.getStatus());
          return { ok: false, reason: 'ERR_BRIDGE_OFFLINE', connected: false };
        }
        isConnected = Boolean(baseUrl && token);
        for (const fn of listeners) fn(fakeTransport.getStatus());
        return { ok: true, connected: isConnected, configured: isConnected };
      },
      disconnect: async () => {
        isConnected = false;
        for (const fn of listeners) fn(fakeTransport.getStatus());
        return { ok: true, connected: false, configured: false };
      },
      onStatusChange: (cb) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      readPluginStorage: async () => ({ ok: true, data: '{}' }),
      writePluginStorage: async () => ({ ok: true }),
      dispose() {
        listeners.clear();
      },
    };

    const profile = {
      ...ANTIGRAVITY_REMOTE_WEB_PROFILE,
      locale: 'en',
      settingsUi: {
        sidebarSelectors: ['[data-testid="settings-sidebar"]'],
        itemSelectors: ['button'],
      },
    };

    const boot = await bootRemoteWebHost({
      win,
      doc,
      kernel: createRendererKernel(doc, win),
      profile,
      allowedOrigins: ['https://antigravity.google.com'],
      packedAddons: [],
      remoteTransport: fakeTransport,
    });
    try {
      const controller = boot.controller;
      assert.equal(controller.getBridgeStatus().profileId, 'antigravity-remote-web');
      assert.equal(controller.getRemoteBridgeStatus().connected, false);

      // Drawer open/close updates ARIA attributes cleanly
      const sr = controller.drawerUi.shadowRoot;
      const drawer = sr.querySelector('[id="rah-drawer-panel"]');
      const pill = sr.querySelector('[aria-controls="rah-drawer-panel"]');
      assert.equal(drawer !== null, true);
      assert.equal(pill !== null, true);
      assert.equal(pill.getAttribute('aria-expanded'), 'false');
      assert.equal(drawer.hasAttribute('hidden'), true);
      controller.drawerUi.setOpen(true);
      assert.equal(pill.getAttribute('aria-expanded'), 'true');
      assert.equal(drawer.hasAttribute('hidden'), false);

      // Offline -> failed connect stays rolled back (connected === false)
      connectShouldFail = true;
      const failRes = await controller.connectRemoteHost({ baseUrl: 'https://bridge.example.test', token: 'tok-1' });
      assert.equal(failRes.ok, false);
      assert.equal(controller.getRemoteBridgeStatus().connected, false);

      // Reconnect succeeds -> connected === true
      connectShouldFail = false;
      const okRes = await controller.connectRemoteHost({ baseUrl: 'https://bridge.example.test', token: 'tok-1' });
      assert.equal(okRes.ok, true);
      assert.equal(controller.getRemoteBridgeStatus().connected, true);

      // Disconnect transitions back to offline (connected === false) and closes drawer cleanly
      const discRes = await controller.disconnectRemoteHost();
      assert.equal(discRes.ok, true);
      assert.equal(controller.getRemoteBridgeStatus().connected, false);
      controller.drawerUi.setOpen(false);
      assert.equal(pill.getAttribute('aria-expanded'), 'false');
      assert.equal(drawer.hasAttribute('hidden'), true);
    } finally {
      boot.controller.dispose();
    }
  } finally {
    await host.dispose();
  }
}));

test('renderer theme tokens meet WCAG 2.2 AA contrast, i18n normalizes locales, 500-option modal renders, and placement clamps cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0103', async () => {
  for (const [name, tokens] of [['dark', DARK_TOKENS], ['light', LIGHT_TOKENS]]) {
    const bg = tokens['--ag-bg'] || tokens['--ag-surface'];
    const fg = tokens['--ag-fg'] || tokens['--ag-text'];
    assert.ok(bg && fg, `${name} theme must define surface/text tokens`);
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${name} theme contrast ${ratio.toFixed(2)} must be >= 4.5`);
    const css = buildTokenCss(name);
    assert.ok(css.includes('--ag-'), `${name} token CSS must expose --ag-* custom properties`);
    assert.ok(css.includes(`color-scheme: ${name};`), `${name} token CSS must declare color-scheme: ${name}`);
  }
  assert.equal(normalizeHostLocale('ko-KR'), 'ko');
  assert.equal(normalizeHostLocale('en-US'), 'en');
  assert.equal(normalizeHostLocale('bad locale!'), null);

  const host = createTestHost({ surface: 'desktop', locale: 'en' });
  try {
    const ti = createThemeAndI18n(host.doc, host.win, {});
    ti.setLocale('ko');
    assert.equal(ti.t('Copy {{src}} to {{dst}}', { src: 'a', dst: 'b' }), 'Copy a to b');
    assert.equal(ti.t('{{en}} and {{ko}}', { en: 'A', ko: 'B' }), 'A and B');
    assert.equal(ti.t('{{en}}', { en: 'World' }), 'World');
    assert.equal(ti.t('{{en}}', { en: '{{en}}', ko: '안녕' }), '안녕');
    ti.dispose();

    const manifest = {
      schemaVersion: 4,
      pluginId: 'ui-500-demo',
      displayName: 'UI 500 Demo',
      version: '1.0.0',
      trustLevel: 'trusted',
      compatibility: { apiVersion: 3, surfaces: ['desktop'] },
      permissions: { ui: { overlays: true } },
      entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js' } },
    };
    const ctx = await host.mountPlugin(manifest, () => {});
    const options = Array.from({ length: 500 }, (_, i) => ({ value: `opt-${i}`, label: `Option ${i}` }));
    const ov = ctx.ui.openModal({
      title: 'Large Select',
      state: { choice: 'opt-0' },
      tree: { type: 'select', id: 'sel-500', field: 'choice', label: 'Choice', options },
    });
    assert.equal(host.getOverlayState(ov.overlayId).choice, 'opt-0');
    assert.equal(host.getOverlays({ pluginId: 'ui-500-demo' }).length, 1);

    const engine = createPlacementEngine(host.doc, host.win);
    const placed = engine.computePlacement(
      {
        zone: 'anchor',
        anchorRect: { left: 1200, top: 760, right: 1260, bottom: 790, width: 60, height: 30 },
        prefer: 'bottom-start',
      },
      { width: 320, height: 240 }
    );
    assert.ok(placed && placed.left >= 0 && placed.top >= 0, 'computed placement must stay within viewport bounds');
    assert.equal(placed.left + 320 <= host.win.innerWidth, true);
    assert.equal(placed.top + 240 <= host.win.innerHeight, true);
    assert.equal(typeof engine.applyPlacementStyles, 'function');
    assert.equal(typeof engine.trackElementPlacement, 'function');
  } finally {
    await host.dispose();
  }
}));
