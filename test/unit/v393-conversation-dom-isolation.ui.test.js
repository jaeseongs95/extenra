'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createSectionActionRegistry,
  ANTIGRAVITY_HOST_PROFILE,
  createTestHost,
  createObserverTrackerWin,
  attachFakeParentProps,
} = require('./v393-conversation-dom-isolation.helpers');
veridgerKind('UI');

test('TC-V393-02 (KERNEL-AND-SECTION-ACTION-ISOLATION): kernel propagates uiAnchors[conversation-view] & ignores -tab-conversation mutations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0090', async () => {
  const host = createTestHost({ locale: 'en' });
  const doc = host.doc;
  attachFakeParentProps(doc.documentElement);
  attachFakeParentProps(doc.body);

  // 1. Direct registry test verifying mutation filtering for [data-testid$="-tab-conversation"] and real mount outside
  const { observers, win } = createObserverTrackerWin(host.win);
  const tabConv = attachFakeParentProps(doc.createElement('div'));
  tabConv.setAttribute('data-testid', 'agent-tab-conversation');
  const fakeHeaderRow = attachFakeParentProps(doc.createElement('div'));
  const fakeH2 = attachFakeParentProps(doc.createElement('h2'));
  fakeH2.textContent = 'MCP Servers';
  const fakeBtnWrap = attachFakeParentProps(doc.createElement('div'));
  const fakeNativeBtn = attachFakeParentProps(doc.createElement('button'));
  fakeNativeBtn.textContent = 'Manage';
  fakeBtnWrap.appendChild(fakeNativeBtn);
  fakeHeaderRow.appendChild(fakeH2);
  fakeHeaderRow.appendChild(fakeBtnWrap);
  tabConv.appendChild(fakeHeaderRow);
  doc.body.appendChild(tabConv);

  const registry = createSectionActionRegistry(doc, win, {
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
    defaultExcludeAncestorSelectors: ANTIGRAVITY_HOST_PROFILE.uiAnchors['conversation-view'],
  });
  let qsaCalls = 0;
  const origBodyQsa = doc.body.querySelectorAll.bind(doc.body);
  doc.body.querySelectorAll = (sel) => {
    qsaCalls += 1;
    return origBodyQsa(sel);
  };
  registry.registerSectionAction('antigravity-mcp-manager', {
    id: 'manage-mcp',
    target: 'customizations.mcp-servers.header',
    label: 'MCP 관리',
    onClick() {},
  });
  // Must NOT mount inside -tab-conversation
  assert.equal(registry.listSectionActions()[0].mounted, false);
  const callsAfterReg = qsaCalls;
  assert.equal(observers.length, 1);

  // Mutation inside -tab-conversation must be ignored (0 additional scans!)
  observers[0].trigger([{ target: fakeH2, addedNodes: [] }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(qsaCalls, callsAfterReg);
  assert.equal(registry.listSectionActions()[0].mounted, false);

  // Real customizations view outside conversation mounts cleanly
  const customView = attachFakeParentProps(doc.createElement('div'));
  customView.setAttribute('data-testid', 'customizations-view');
  const realRow = attachFakeParentProps(doc.createElement('div'));
  const realH2 = attachFakeParentProps(doc.createElement('h2'));
  realH2.textContent = 'MCP Servers';
  const realActions = attachFakeParentProps(doc.createElement('div'));
  const realBtn = attachFakeParentProps(doc.createElement('button'));
  realBtn.textContent = 'Manage MCP Servers';
  realActions.appendChild(realBtn);
  realRow.appendChild(realH2);
  realRow.appendChild(realActions);
  customView.appendChild(realRow);
  doc.body.appendChild(customView);

  observers[0].trigger([{ target: customView, addedNodes: [realRow] }]);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(registry.listSectionActions()[0].mounted, true);
  registry.dispose();

  // 2. Kernel end-to-end boot via SDK createTestHost wires ANTIGRAVITY_HOST_PROFILE.uiAnchors['conversation-view']
  const host2 = createTestHost({
    surface: 'desktop',
    uiAnchors: ANTIGRAVITY_HOST_PROFILE.uiAnchors,
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  const convHost = host2.doc.createElement('div');
  convHost.setAttribute('data-testid', 'chat-tab-conversation');
  const chatRow = host2.doc.createElement('div');
  const chatH2 = host2.doc.createElement('h2');
  chatH2.textContent = 'MCP Servers';
  const chatBtnWrap = host2.doc.createElement('div');
  const chatBtn = host2.doc.createElement('button');
  chatBtn.textContent = 'Native';
  chatBtnWrap.appendChild(chatBtn);
  chatRow.appendChild(chatH2);
  chatRow.appendChild(chatBtnWrap);
  convHost.appendChild(chatRow);
  host2.doc.body.appendChild(convHost);

  await host2.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'mcp-test',
      displayName: 'MCP Test',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      permissions: { ui: { sectionActions: true } },
    },
    (ctx) => {
      ctx.ui.registerSectionAction({
        id: 'act',
        target: 'customizations.mcp-servers.header',
        label: 'Action',
        onClick() {},
      });
    }
  );
  assert.equal(host2.getSectionActions()[0].mounted, false);
  assert.equal(chatBtnWrap.querySelectorAll('[data-addon-host-section-actions]').length, 0);
  host2.disposePlugin('mcp-test');
}));
