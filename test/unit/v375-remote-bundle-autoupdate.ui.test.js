'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, createTestHost, createHostSettingsUi, findByAttr } = require('./v375-remote-bundle-autoupdate.helpers');
veridgerKind('UI');

test('TC-V375-AUTOUPD-04: host-settings-ui renders auto-update URL copy button when available and hides when absent', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0086', async () => {
  const copiedCalls = [];
  let hasBundleUpdateUrl = true;

  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.5' });
  const { doc, win } = th;
  if (doc.documentElement) doc.documentElement.lang = 'ko';

  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.scrollTop = 0;
    el.scrollLeft = 0;
    return el;
  };

  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const b1 = doc.createElement('button');
  b1.textContent = '계정';
  const b2 = doc.createElement('button');
  b2.textContent = '일반';
  sNav.appendChild(b1);
  sNav.appendChild(b2);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 40, width: 700, height: 600, right: 900, bottom: 640 });
  doc.body.appendChild(sModal);

  const makeState = () => ({
    ok: true,
    host: { version: '3.7.5', buildSha8: '031637eb', profileId: 'antigravity-desktop' },
    summary: { totalCount: 0, desktopActiveCount: 0, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    hostVersion: '3.7.5',
    buildSha8: '031637eb',
    hostProfileId: 'antigravity-desktop',
    hostLocale: 'ko',
    addons: [],
    remoteBundle: {
      built: hasBundleUpdateUrl,
      needsRebuild: false,
      buildSha8: '031637eb',
      packedCount: 3,
      desktopCount: 3,
      buildCommand: 'addon-host --build-remote',
      serveCommand: 'addon-host --serve-remote',
    },
    remoteBridge: {
      enabled: true,
      running: true,
      bindHost: '127.0.0.1',
      port: 19384,
      listeningPort: 19384,
      publicUrl: 'https://remote.example.com',
      connectUrl: 'https://remote.example.com',
      tokenHint: '112233...4455',
      hasPairingCode: true,
      hasBundleUpdateUrl,
      bundleAvailable: hasBundleUpdateUrl,
      bundleFileName: 'antigravity-remote.user.js',
    },
    updates: {
      host: { status: 'idle' },
      plugins: {},
    },
  });

  const ui = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: () => Promise.resolve(makeState()),
      configureRemoteBridge: () => Promise.resolve({ ok: true, state: makeState() }),
      rotateRemoteBridgeToken: () => Promise.resolve({ ok: true, state: makeState() }),
      copyRemotePairingCode: () => Promise.resolve({ ok: true }),
      copyRemoteBundleUpdateUrl: () => {
        copiedCalls.push(1);
        return Promise.resolve({ ok: true, reason: null });
      },
    },
  });

  try {
    assert.equal(ui.start(), true);
    const navBtn = sNav.children.find(
      (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
    );
    assert.ok(navBtn, 'Addon Manager nav button must be mounted');
    navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const shadow = ui.getClosedShadowRoots()[0];
    assert.ok(shadow);
    const copyBundleBtn = findByAttr(shadow, 'data-ah-bridge-copy-bundle-url', '1');
    assert.ok(copyBundleBtn, 'Expected Copy Auto-Update Install URL button when hasBundleUpdateUrl === true');
    copyBundleBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(copiedCalls.length, 1);

    // Hide button when bundle URL is unavailable
    hasBundleUpdateUrl = false;
    b1.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 10));
    navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    await new Promise((r) => setTimeout(r, 25));
    const hiddenBtn = findByAttr(ui.getClosedShadowRoots()[0], 'data-ah-bridge-copy-bundle-url', '1');
    assert.equal(hiddenBtn, null, 'Copy Auto-Update URL button must hide when hasBundleUpdateUrl === false');
  } finally {
    ui.dispose();
  }
}));
