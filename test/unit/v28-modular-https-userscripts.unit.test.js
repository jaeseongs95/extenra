'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createRendererKernel,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  MOUNTED_PLUGINS_ATTR,
  registerAddon,
  bootRemoteWebHost,
  makeModuleBundleAddon,
  makeMockDom,
} = require('./v28-modular-https-userscripts.helpers');
veridgerKind('UNIT');

test('TC-U7b: Multi-sandbox @require Userscript coexistence shares one drawer, isolates sandboxes, blocks duplicates, and disposes independently', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0060', async () => {
  const { doc, makeSandboxWin } = makeMockDom('https://antigravity.google.com/workspace');
  const winA = makeSandboxWin();
  const winB = makeSandboxWin();
  const winDup = makeSandboxWin();

  const kernelA = createRendererKernel(doc, winA);
  const kernelB = createRendererKernel(doc, winB);
  const kernelDup = createRendererKernel(doc, winDup);

  let alphaActions = 0;
  let alphaTabs = 0;
  let betaActions = 0;
  let betaTabs = 0;

  registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'addon-alpha',
        displayName: 'Addon Alpha',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      (addonHost) => {
        addonHost.ui.registerCommand('alpha-act', {
          label: 'Run Alpha',
          run() {
            alphaActions += 1;
          },
        });
        addonHost.ui.registerSettingsPage({
          id: 'alpha-tab',
          title: 'Alpha Settings',
          getSchema() {
            alphaTabs += 1;
            return { type: 'stack', id: 'alpha-root', children: [{ type: 'text', id: 'alpha-txt', text: 'Alpha' }] };
          },
        });
      }
    ),
    { win: winA }
  );

  const bootA = await bootRemoteWebHost({
    doc,
    win: winA,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelA,
  });
  assert.equal(bootA.ok, true);
  assert.equal(bootA.peerCoexist, false);
  assert.equal(doc.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), 'addon-alpha');

  const sr = bootA.controller.drawerUi.shadowRoot;
  assert.equal(sr.querySelector('[data-rah-count-badge]').textContent, '1/1');

  // Sandbox B boots independent addon-beta into the same document
  registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'addon-beta',
        displayName: 'Addon Beta',
        version: '2.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      (addonHost) => {
        addonHost.ui.registerCommand('beta-act', {
          label: 'Run Beta',
          run() {
            betaActions += 1;
          },
        });
        addonHost.ui.registerSettingsPage({
          id: 'beta-tab',
          title: 'Beta Settings',
          getSchema() {
            betaTabs += 1;
            return { type: 'stack', id: 'beta-root', children: [{ type: 'text', id: 'beta-txt', text: 'Beta' }] };
          },
        });
      }
    ),
    { win: winB }
  );

  const bootB = await bootRemoteWebHost({
    doc,
    win: winB,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelB,
  });
  assert.equal(bootB.ok, true);
  assert.equal(bootB.alreadyBooted, false);
  assert.equal(bootB.peerCoexist, true);
  assert.equal(doc.querySelectorAll('#remote-addon-host-drawer-root').length, 1);
  assert.equal(doc.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), 'addon-alpha,addon-beta');
  assert.equal(sr.querySelector('[data-rah-count-badge]').textContent, '2/2');

  // Sandbox Dup attempting to re-mount already-mounted addon-alpha is blocked cleanly
  registerAddon(
    makeModuleBundleAddon(
      {
        pluginId: 'addon-alpha',
        displayName: 'Addon Alpha Dup',
        version: '1.0.0',
        trustLevel: 'restricted',
        capabilities: ['renderer'],
        uiSlots: [],
      },
      () => {}
    ),
    { win: winDup }
  );
  const bootDup = await bootRemoteWebHost({
    doc,
    win: winDup,
    profile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
    kernel: kernelDup,
  });
  assert.equal(bootDup.ok, true);
  assert.equal(bootDup.alreadyBooted, true);
  assert.equal(bootDup.crossWorld, false);
  assert.equal(bootDup.controller, null);

  // Open single shared drawer and invoke Quick Actions & Settings Tabs for BOTH sandboxes
  sr.querySelector('.rah-pill').click();
  sr.querySelector('[data-host-action-plugin="addon-alpha"][data-host-action-id="alpha-act"]').click();
  sr.querySelector('[data-host-action-plugin="addon-beta"][data-host-action-id="beta-act"]').click();
  assert.equal(alphaActions, 1);
  assert.equal(betaActions, 1);

  const tabs = sr.querySelectorAll('.rah-tab');
  tabs[1].click();
  sr.querySelector('[data-settings-tab-plugin="addon-alpha"][data-settings-tab-id="alpha-tab"]').click();
  assert.equal(alphaTabs, 1);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  sr.querySelector('.rah-pill').click();
  tabs[1].click();
  sr.querySelector('[data-settings-tab-plugin="addon-beta"][data-settings-tab-id="beta-tab"]').click();
  assert.equal(betaTabs, 1);
  assert.equal(sr.querySelector('#rah-drawer-panel').hasAttribute('hidden'), true);

  // Dispose Sandbox B independently -> badge returns to 1/1, drawer & Sandbox A remain intact
  bootB.controller.dispose();
  assert.equal(doc.querySelectorAll('#remote-addon-host-drawer-root').length, 1);
  assert.equal(doc.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), 'addon-alpha');
  assert.equal(sr.querySelector('[data-rah-count-badge]').textContent, '1/1');
  assert.equal(sr.querySelector('[data-host-action-plugin="addon-beta"]'), null);
  assert.ok(sr.querySelector('[data-host-action-plugin="addon-alpha"]'));

  bootA.controller.dispose();
  assert.equal(doc.documentElement.getAttribute(MOUNTED_PLUGINS_ATTR), null);
}));
