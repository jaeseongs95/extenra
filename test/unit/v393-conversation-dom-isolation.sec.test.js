'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createHostSettingsUi,
  NAV_ATTR,
  ANTIGRAVITY_HOST_PROFILE,
  createTestHost,
  createObserverTrackerWin,
  attachFakeParentProps,
} = require('./v393-conversation-dom-isolation.helpers');
veridgerKind('SEC');

test('TC-V393-01 (SETTINGS-UI-ISOLATION): host-settings-ui skips conversation-view DOM scans and blocks false-positive injection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0089', async () => {
  const host = createTestHost({ locale: 'en' });
  const doc = host.doc;
  attachFakeParentProps(doc.documentElement);
  attachFakeParentProps(doc.body);

  // Build 2-pane conversation layout inside [data-testid="conversation-view"] whose list mimics settings keywords
  const split = attachFakeParentProps(doc.createElement('div'));
  split.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 });
  const convPane = attachFakeParentProps(doc.createElement('div'));
  convPane.setAttribute('data-testid', 'conversation-view');
  convPane.getBoundingClientRect = () => ({ left: 0, top: 0, width: 450, height: 600, right: 450, bottom: 600 });
  const falseNavList = attachFakeParentProps(doc.createElement('div'));
  falseNavList.getBoundingClientRect = () => ({ left: 0, top: 0, width: 450, height: 600, right: 450, bottom: 600 });
  for (const label of ['Models', 'Browser', 'Editor', 'Account']) {
    const item = attachFakeParentProps(doc.createElement('button'));
    item.textContent = label;
    falseNavList.appendChild(item);
  }
  convPane.appendChild(falseNavList);
  const overviewPane = attachFakeParentProps(doc.createElement('main'));
  overviewPane.getBoundingClientRect = () => ({ left: 460, top: 0, width: 440, height: 600, right: 900, bottom: 600 });
  overviewPane.textContent = 'Long conversation or side panel content exceeding threshold to satisfy mock layout heuristic.';
  split.appendChild(convPane);
  split.appendChild(overviewPane);
  doc.body.appendChild(split);

  const { observers, win } = createObserverTrackerWin(host.win);
  const hs = createHostSettingsUi(doc, win, {
    settingsUi: ANTIGRAVITY_HOST_PROFILE.settingsUi,
    excludeAncestorSelectors: ANTIGRAVITY_HOST_PROFILE.uiAnchors['conversation-view'],
  });
  hs.start();

  // Must NEVER inject Addon Manager inside false conversation keyword list
  assert.equal(convPane.querySelectorAll(`[${NAV_ATTR}="true"]`).length, 0);
  assert.equal(observers.length, 1);

  // Mutations inside -tab-conversation (both Element & Text target, and addedNodes inside conversation) must NOT trigger querySelectorAll scans
  const tabConv = attachFakeParentProps(doc.createElement('div'));
  tabConv.setAttribute('data-testid', 'turn-tab-conversation');
  const msgNode = attachFakeParentProps(doc.createElement('div'));
  let scanCount = 0;
  const origQsa = msgNode.querySelectorAll.bind(msgNode);
  msgNode.querySelectorAll = (sel) => {
    scanCount += 1;
    return origQsa(sel);
  };
  const kwChild = attachFakeParentProps(doc.createElement('div'));
  kwChild.textContent = 'General';
  msgNode.appendChild(kwChild);
  tabConv.appendChild(msgNode);
  doc.body.appendChild(tabConv);

  const textTarget = { nodeType: 3, parentNode: msgNode };
  observers[0].trigger([
    { target: msgNode, addedNodes: [kwChild] },
    { target: textTarget, addedNodes: [] },
    { target: doc.body, addedNodes: [tabConv] },
  ]);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(scanCount, 0);
  assert.equal(doc.querySelectorAll(`[${NAV_ATTR}="true"]`).length, 0);

  // Now mount a REAL Settings modal OUTSIDE conversation-view -> must mount cleanly
  const settingsSplit = attachFakeParentProps(doc.createElement('div'));
  settingsSplit.getBoundingClientRect = () => ({ left: 0, top: 0, width: 900, height: 600, right: 900, bottom: 600 });
  const sidebar = attachFakeParentProps(doc.createElement('div'));
  sidebar.getBoundingClientRect = () => ({ left: 0, top: 0, width: 220, height: 600, right: 220, bottom: 600 });
  for (const label of ['General', 'Appearance', 'Account']) {
    const b = attachFakeParentProps(doc.createElement('button'));
    b.textContent = label;
    sidebar.appendChild(b);
  }
  const content = attachFakeParentProps(doc.createElement('main'));
  content.getBoundingClientRect = () => ({ left: 230, top: 0, width: 670, height: 600, right: 900, bottom: 600 });
  content.textContent = 'Real Settings content pane with enough text to match content area heuristic.';
  settingsSplit.appendChild(sidebar);
  settingsSplit.appendChild(content);
  doc.body.appendChild(settingsSplit);

  observers[0].trigger([{ target: doc.body, addedNodes: [settingsSplit] }]);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(sidebar.querySelectorAll(`[${NAV_ATTR}="true"]`).length, 1);

  hs.dispose();
}));
