'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, createHostSettingsUi, createTestHost } = require('./v37-trusted-auto-update.helpers');
veridgerKind('UI');

test('TC-V37-UI-01: host-settings-ui renders update card, trusted sources editor, per-addon bind & update controls', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0068', async () => {
  const th = createTestHost({ surface: 'desktop', hostVersion: '3.7.0' });
  const { doc, win } = th;
  const capturedShadows = [];
  const origCreateElement = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreateElement(tag);
    const origAttach = el.attachShadow.bind(el);
    el.attachShadow = (init) => {
      const sr = origAttach(init);
      capturedShadows.push({ el, sr });
      return sr;
    };
    return el;
  };
  const sModal = doc.createElement('div');
  const sAside = doc.createElement('aside');
  const sNav = doc.createElement('div');
  const sAccountBtn = doc.createElement('button');
  sAccountBtn.textContent = 'Account';
  const gBtn = doc.createElement('button');
  gBtn.textContent = 'General';
  sNav.appendChild(sAccountBtn);
  sNav.appendChild(gBtn);
  sAside.appendChild(sNav);
  const sMain = doc.createElement('main');
  sModal.appendChild(sAside);
  sModal.appendChild(sMain);
  sModal.setMockRect({ left: 0, top: 0, width: 900, height: 700, right: 900, bottom: 700 });
  sAside.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sNav.setMockRect({ left: 0, top: 0, width: 180, height: 700, right: 180, bottom: 700 });
  sMain.setMockRect({ left: 200, top: 0, width: 700, height: 700, right: 900, bottom: 700 });
  doc.body.appendChild(sModal);

  const calls = [];
  const makeState = () => ({
    ok: true,
    host: { version: '3.7.0', buildSha8: 'b3700001' },
    hostLocale: 'ko',
    summary: { totalCount: 1, desktopActiveCount: 1, remoteEligibleCount: 0, remoteEnabledCount: 0 },
    remoteBundle: { built: false, needsRebuild: false },
    updates: {
      trustedSources: {
        autoUpdate: { enabled: true, checkIntervalHours: 6, autoApplyHost: false, autoApplyRestrictedPlugins: false },
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      },
      host: {
        currentVersion: '3.7.0',
        latestVersion: '3.8.0',
        updateAvailable: true,
        restartRequired: false,
      },
    },
    addons: [
      {
        pluginId: 'plug-1',
        displayName: 'Plug One',
        version: '1.0.0',
        trustLevel: 'restricted',
        trustApproved: true,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        updateSource: 'jaeseongs95/plug-1',
        updateTrustedSource: true,
        updateAvailable: true,
        latestVersion: '1.1.0',
      },
      {
        pluginId: 'plug-2',
        displayName: 'Plug Two',
        version: '1.0.0',
        trustLevel: 'restricted',
        trustApproved: true,
        capabilities: ['renderer'],
        desktopStatus: 'active',
        updateSource: null,
        updateAvailable: false,
      },
    ],
  });

  const hs = createHostSettingsUi(doc, win, {
    settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
    hostBridge: {
      getHostAdminState: async () => makeState(),
      installAddonFromGitHub: async (u) => { calls.push(['gh', u]); return { ok: true, state: makeState() }; },
      checkHostUpdates: async (o) => { calls.push(['check', o]); return { ok: true, state: makeState() }; },
      applyHostUpdate: async () => { calls.push(['hostUpd']); return { ok: true, state: makeState() }; },
      applyPluginUpdate: async (id) => { calls.push(['plugUpd', id]); return { ok: true, state: makeState() }; },
      bindPluginUpdateSource: async (id, url) => { calls.push(['bind', id, url]); return { ok: true, state: makeState() }; },
      updateTrustedSources: async (patch) => { calls.push(['ts', patch]); return { ok: true, state: makeState() }; },
    },
  });

  assert.equal(hs.start(), true);
  const navBtn = sNav.children.find(
    (b) => String(b.textContent || '').includes('Addon') || String(b.textContent || '').includes('애드온')
  );
  assert.ok(navBtn);
  navBtn.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
  await new Promise((r) => setTimeout(r, 30));

  const mainShadow = capturedShadows[capturedShadows.length - 1].sr;
  const findByAttr = (rootEl, attr, val) => {
    const queue = [rootEl];
    while (queue.length > 0) {
      const n = queue.shift();
      if (n.getAttribute && n.getAttribute(attr) === val) return n;
      for (const c of n.children || []) queue.push(c);
    }
    return null;
  };

  findByAttr(mainShadow, 'data-ah-check-updates', '1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-apply-host-update', '1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-update-plugin', 'plug-1').click();
  await new Promise((r) => setTimeout(r, 20));
  findByAttr(mainShadow, 'data-ah-bind-source', 'plug-2').click();
  const bindInput = findByAttr(mainShadow, 'data-ah-bind-input', 'plug-2');
  bindInput.value = 'jaeseongs95/plug-2';
  bindInput.dispatchEvent({ type: 'input', isTrusted: true });
  findByAttr(mainShadow, 'data-ah-bind-save', 'plug-2').click();
  await new Promise((r) => setTimeout(r, 20));

  findByAttr(mainShadow, 'data-ah-trusted-sources-toggle', '1').click();

  const ownerIn = findByAttr(mainShadow, 'data-ah-add-owner-input', '1');
  ownerIn.value = 'partner-dev';
  ownerIn.dispatchEvent({ type: 'input', isTrusted: true });
  findByAttr(mainShadow, 'data-ah-add-owner-btn', '1').click();

  await new Promise((r) => setTimeout(r, 30));
  assert.ok(calls.some((c) => c[0] === 'check'));
  assert.ok(calls.some((c) => c[0] === 'hostUpd'));
  assert.ok(calls.some((c) => c[0] === 'plugUpd' && c[1] === 'plug-1'));
  assert.ok(calls.some((c) => c[0] === 'bind' && c[1] === 'plug-2' && c[2] === 'jaeseongs95/plug-2'));
  assert.ok(calls.some((c) => c[0] === 'ts' && c[1].addOwner === 'partner-dev'));

  hs.dispose();
}));
