'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createRendererKernel,
  createPlacementEngine,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  bootRemoteWebHost,
  makeRemoteUiHarness,
} = require('./v375-remote-mobile-ux.helpers');
veridgerKind('SEC');

test('TC-V380-MOBILE-POLISH-01: mobile Settings sheet (xec) injection, full Korean drawer localization, and placement visualViewport clamping', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0069', async () => {
  const { doc, win } = makeRemoteUiHarness({ href: 'https://antigravity.static.usercontent.goog/web/2.36.0/?iframe=true' });
  const profile = toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE);

  // Mobile Settings sheet without [data-testid="settings-sidebar"]: direct sibling buttons + separate footer Account button
  const sheetList = doc.createElement('div');
  sheetList.className = 'mobile-settings-scroll';
  const genBtn = doc.createElement('button');
  genBtn.setAttribute('data-testid', 'settings-nav-item-General');
  genBtn.className = 'flex items-center gap-1.5 mx-1 px-3 py-2.5 rounded-lg';
  const genSpan = doc.createElement('span');
  genSpan.className = 'flex-1 truncate text-foreground';
  genSpan.textContent = '일반';
  genBtn.appendChild(genSpan);
  genBtn.appendChild(doc.createElement('svg'));

  const fbBtn = doc.createElement('button');
  fbBtn.setAttribute('data-testid', 'settings-nav-item-Provide Feedback');
  fbBtn.className = 'flex items-center gap-1.5 mx-1 px-3 py-2.5 rounded-lg';
  const fbSpan = doc.createElement('span');
  fbSpan.className = 'flex-1 truncate text-foreground';
  fbSpan.textContent = '피드백 보내기';
  fbBtn.appendChild(fbSpan);
  const fbSvg = doc.createElement('svg');
  fbSvg.setAttribute('data-chevron', '1');
  fbBtn.appendChild(fbSvg);

  const trailingWorkspaces = doc.createElement('div');
  trailingWorkspaces.textContent = 'Workspaces';
  sheetList.appendChild(genBtn);
  sheetList.appendChild(fbBtn);
  sheetList.appendChild(trailingWorkspaces);

  const accountFooter = doc.createElement('div');
  const acctBtn = doc.createElement('button');
  acctBtn.setAttribute('data-testid', 'settings-nav-item-Account');
  acctBtn.className = 'mx-1 px-3 py-2.5';
  accountFooter.appendChild(acctBtn);

  doc.body.appendChild(sheetList);
  doc.body.appendChild(accountFooter);

  let pingCalls = 0;
  const boot = await bootRemoteWebHost({
    win,
    doc,
    kernel: createRendererKernel(),
    profile,
    remoteTransport: {
      getStatus: () => ({
        configured: true,
        connected: true,
        baseUrl: 'https://agy.example.test',
        hostVersion: '3.7.4',
        buildSha8: 'd71ca339',
      }),
      async ping() {
        pingCalls += 1;
        return { ok: true };
      },
      disconnect() {},
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'demo-mob-ko',
          displayName: 'Demo Mobile Addon',
          version: '1.0.0',
          apiVersion: 3,
          sourceSchemaVersion: 4,
          trustLevel: 'trusted',
          capabilities: ['renderer', 'mainHook'],
          permissions: { net: { httpsHosts: [], userApprovedHttps: true } },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', (module) => {
            module.exports = (ctx) => {
              ctx.ui.registerSettingsPage({ id: 'tab1', title: '설정 테스트', render() {} });
            };
          });
        },
      },
    ],
  });
  assert.equal(boot.ok, true);
  boot.controller.setHostLocale('ko');

  try {
    // 1. Mobile Settings row injected directly into sheetList right after Provide Feedback (and NEVER in accountFooter)
    assert.equal(accountFooter.querySelector('[data-rah-settings-nav="1"]'), null);
    const navBtn = sheetList.querySelector('[data-rah-settings-nav="1"]');
    assert.ok(navBtn, 'Mobile Settings bottom sheet must receive Addon Manager row');
    assert.equal(sheetList.children[2], navBtn, 'Injected row must sit right after Provide Feedback and before Workspaces');
    assert.equal(navBtn.querySelector('[data-rah-settings-nav-label="1"]').className, 'flex-1 truncate text-foreground');
    assert.equal(navBtn.querySelector('[data-rah-settings-nav-label="1"]').textContent, '애드온 관리');
    assert.equal(navBtn.querySelector('[data-rah-settings-nav-badge="1"]').textContent, '1/1');
    assert.ok(navBtn.querySelector('svg'), 'Chevron SVG must be cloned onto mobile Settings row');

    // Clicking mobile Settings row opens drawer
    navBtn.click({ isTrusted: true });
    const sr = boot.controller.drawerUi.shadowRoot;
    assert.equal(sr.querySelector('.rah-shell').getAttribute('data-open'), 'true');

    // 2. Full Korean localization across drawer meta, tabs, addon status, settings tabs, empty states, and Host Bridge pane
    assert.equal(sr.querySelector('.rah-title').nextSibling.textContent, '프로필: antigravity-remote-web');
    assert.equal(sr.querySelector('[data-rah-tab="addons"]').textContent, '애드온');
    assert.equal(sr.querySelector('[data-rah-tab="settings"]').textContent, '설정 탭');
    assert.equal(sr.querySelector('[data-rah-tab="errors"]').textContent, '진단');
    assert.equal(sr.querySelector('[data-rah-tab="bridge"]').textContent, '호스트 브리지');
    assert.equal(sr.querySelector('.rah-status-ok').textContent, '활성');
    assert.equal(sr.querySelector('.rah-net-title').textContent, '허용된 HTTPS 호스트 (사용자 동의)');
    assert.equal(sr.querySelector('[data-rah-net-add="demo-mob-ko"]').textContent, '승인');
    assert.equal(sr.querySelector('.rah-open-pill').textContent, '열기');

    const bridgeCard = sr.querySelector('[data-rah-bridge-card="1"]');
    assert.equal(bridgeCard.querySelector('[data-rah-bridge-status]').textContent, '연결됨');
    assert.ok(bridgeCard.querySelector('[data-rah-bridge-url]').textContent.includes('호스트 v3.7.4'));
    assert.equal(bridgeCard.querySelector('[data-rah-bridge-connect="1"]').textContent, '연결');
    assert.equal(bridgeCard.querySelector('[data-rah-bridge-manual-connect="1"]').textContent, '수동 연결');
    assert.equal(bridgeCard.querySelector('[data-rah-bridge-test="1"]').textContent, '연결 테스트');
    assert.equal(bridgeCard.querySelector('[data-rah-bridge-disconnect="1"]').textContent, '연결 해제');

    // Switch back to English and verify restore
    boot.controller.setHostLocale('en');
    assert.equal(sr.querySelector('[data-rah-tab="bridge"]').textContent, 'Host Bridge');
    const enBridgeCard = sr.querySelector('[data-rah-bridge-card="1"]');
    assert.equal(enBridgeCard.querySelector('[data-rah-bridge-status]').textContent, 'Connected');
    assert.equal(sr.querySelector('[data-rah-net-add="demo-mob-ko"]').textContent, 'Approve');
    assert.equal(pingCalls, 0);
  } finally {
    boot.controller.dispose();
  }
  assert.equal(sheetList.querySelector('[data-rah-settings-nav="1"]'), null);

  // 3. placement-engine visualViewport + bounds.top clamping & listener cleanup
  const vvListeners = new Map();
  const vvWin = {
    innerWidth: 390,
    innerHeight: 844,
    visualViewport: {
      height: 690,
      addEventListener(type, fn) {
        if (!vvListeners.has(type)) vvListeners.set(type, new Set());
        vvListeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (vvListeners.has(type)) vvListeners.get(type).delete(fn);
      },
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const pe = createPlacementEngine(doc, vvWin, {
    surfaceGeometry: {
      getSurfaceBounds: () => ({
        surfaceId: 'workspace',
        left: 0,
        top: 48,
        right: 390,
        bottom: 844,
        width: 390,
        height: 796,
        centerX: 195,
        centerY: 446,
        viewport: { width: 390, height: 844 },
      }),
    },
  });
  const tallModalPlacement = pe.computePlacement({ zone: 'surface-center', width: 516 }, { width: 366, height: 760 });
  assert.ok(tallModalPlacement.top >= 48 + 8, 'Modal top must clear top bar');
  assert.ok(
    tallModalPlacement.top + tallModalPlacement.maxHeight <= 690 - 8 + 1,
    `Modal bottom (${tallModalPlacement.top + tallModalPlacement.maxHeight}) must stay inside visualViewport (${690 - 8})`
  );
  const targetEl = doc.createElement('div');
  const tracker = pe.trackElementPlacement(targetEl, { zone: 'surface-center', width: 360 });
  assert.equal(vvListeners.get('resize').size, 1);
  vvWin.visualViewport.height = 600;
  for (const fn of vvListeners.get('resize')) fn();
  assert.ok(parseInt(targetEl.style.maxHeight, 10) <= 600 - 48 - 16);
  tracker.dispose();
  assert.equal(vvListeners.get('resize').size, 0);
}));
