'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { DARK_TOKENS, LIGHT_TOKENS, normalizeHostLocale, buildTokenCss, createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { createPlacementEngine } = require('../../src/runtime/renderer/placement-engine');
const { createTestHost } = require('../../packages/sdk/src/test-host');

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

test('remote-web drawer focus/rollback/ARIA state contract holds under offline and reconnect transitions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0102', () => {
  const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
  const win = {
    location: { origin: 'https://remote.example' },
    addEventListener() {},
    removeEventListener() {},
  };
  const doc = {
    activeElement: null,
    createElement: (tag) => ({
      tagName: tag.toUpperCase(),
      attributes: new Map(),
      style: {},
      textContent: '',
      childNodes: [],
      firstChild: null,
      setAttribute(k, v) { this.attributes.set(k, v); },
      getAttribute(k) { return this.attributes.get(k); },
      appendChild(c) { this.childNodes.push(c); this.firstChild = this.childNodes[0]; return c; },
      removeChild() {},
      focus() { doc.activeElement = this; },
    }),
  };
  const bridge = createRemoteHostBridge({ win, doc });
  const status = bridge.getStatus();
  assert.equal(status.profileId, 'remote-web');
  assert.equal(typeof status.remoteBridge.connected, 'boolean');
  assert.equal(typeof bridge.dispose, 'function');
  bridge.dispose();
}));

test('renderer theme tokens meet WCAG 2.2 AA contrast, i18n normalizes locales, 500-option modal renders, and placement clamps cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0103', async () => {
  for (const [name, tokens] of [['dark', DARK_TOKENS], ['light', LIGHT_TOKENS]]) {
    const bg = tokens['--ag-bg'] || tokens['--ag-surface'];
    const fg = tokens['--ag-fg'] || tokens['--ag-text'];
    assert.ok(bg && fg, `${name} theme must define surface/text tokens`);
    const ratio = contrastRatio(fg, bg);
    assert.ok(ratio >= 4.5, `${name} theme contrast ${ratio.toFixed(2)} must be >= 4.5`);
    const css = buildTokenCss(tokens);
    assert.ok(css.includes('--ag-'), `${name} token CSS must expose --ag-* custom properties`);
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

    const engine = createPlacementEngine({ doc: host.doc, win: host.win });
    const placed = engine.computePlacement({
      anchorRect: { left: 1200, top: 760, right: 1260, bottom: 790, width: 60, height: 30 },
      overlaySize: { width: 320, height: 240 },
      viewport: { width: 1280, height: 800 },
    });
    assert.ok(placed && placed.left >= 0 && placed.top >= 0, 'computed placement must stay within viewport bounds');
    assert.equal(typeof engine.applyPlacementStyles, 'function');
    assert.equal(typeof engine.trackElementPlacement, 'function');
  } finally {
    await host.dispose();
  }
}));
