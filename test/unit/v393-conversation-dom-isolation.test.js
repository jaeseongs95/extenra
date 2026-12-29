'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  matchesDomSelector,
  isInsideSelectorList,
  createRendererKernel,
  bootRemoteWebHost,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  createTestHost,
  createObserverTrackerWin,
  attachFakeParentProps,
} = require('./v393-conversation-dom-isolation.helpers');
veridgerKind('UNIT');

test('TC-V393-00 (IGNORE-GUARD-SELECTOR): matchesDomSelector & isInsideSelectorList support native, fallback, & edge inputs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0215', () => {
  const host = createTestHost({ locale: 'en' });
  const convWrap = attachFakeParentProps(host.doc.createElement('section'));
  convWrap.setAttribute('data-testid', 'chat-tab-conversation');
  const childSpan = attachFakeParentProps(host.doc.createElement('span'));
  convWrap.appendChild(childSpan);

  // Fallback selector checks without el.matches
  assert.equal(matchesDomSelector(null, 'div'), false);
  assert.equal(matchesDomSelector(convWrap, '   '), false);
  assert.equal(matchesDomSelector(convWrap, 'div[data-testid="chat-tab-conversation"]'), false);
  assert.equal(matchesDomSelector(convWrap, 'section[data-testid="chat-tab-conversation"]'), true);
  assert.equal(matchesDomSelector(convWrap, '[data-testid$="-tab-conversation"]'), true);
  assert.equal(matchesDomSelector(convWrap, '[data-testid]'), true);
  assert.equal(matchesDomSelector(convWrap, '[data-missing]'), false);
  assert.equal(matchesDomSelector(convWrap, 'section'), true);
  assert.equal(matchesDomSelector(convWrap, 'article'), false);

  // Custom getAttr + non-element text node traversal
  assert.equal(
    matchesDomSelector(convWrap, '[data-testid$="-tab-conversation"]', (el, name) => el.getAttribute(name)),
    true
  );
  const textNode = { nodeType: 3, parentNode: childSpan };
  assert.equal(isInsideSelectorList(textNode, ['[data-testid$="-tab-conversation"]']), true);
  assert.equal(isInsideSelectorList(childSpan, []), false);
  assert.equal(isInsideSelectorList(null, ['div']), false);

  // Native .matches() branch (including selector error fallback)
  const nativeEl = {
    nodeType: 1,
    tagName: 'DIV',
    matches(sel) {
      if (sel === 'throw:bad') throw new Error('BAD_SEL');
      return sel === '[data-testid="conversation-view"]';
    },
    getAttribute(name) {
      return name === 'data-x' ? 'ok' : null;
    },
  };
  assert.equal(matchesDomSelector(nativeEl, '[data-testid="conversation-view"]'), true);
  assert.equal(matchesDomSelector(nativeEl, 'throw:bad'), false);
  assert.equal(matchesDomSelector(nativeEl, 'bad[invalid'), false);
}));

test('TC-V393-03 (REMOTE-OBSERVER-ISOLATION): bootRemoteWebHost ignores conversation mutations & syncs external settings chrome', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0216', async (t) => {
  const baseHost = createTestHost({ locale: 'en' });
  const fakeDoc = baseHost.doc;
  attachFakeParentProps(fakeDoc.documentElement);
  attachFakeParentProps(fakeDoc.body);

  let qsaOnSidebar = 0;
  const origDocQsa = fakeDoc.querySelector.bind(fakeDoc);
  fakeDoc.querySelector = (sel) => {
    if (sel === ANTIGRAVITY_REMOTE_WEB_PROFILE.settingsUi.sidebarSelector) {
      qsaOnSidebar += 1;
    }
    return origDocQsa(sel);
  };

  const { observers, win: fakeWin } = createObserverTrackerWin({
    location: { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' },
    innerWidth: 1280,
    innerHeight: 800,
    document: fakeDoc,
  });

  const browserProfile = {
    ...toBrowserRemoteWebProfile(ANTIGRAVITY_REMOTE_WEB_PROFILE),
    uiAnchors: {
      ...(ANTIGRAVITY_REMOTE_WEB_PROFILE.uiAnchors || {}),
      'conversation-view': [
        ...(ANTIGRAVITY_REMOTE_WEB_PROFILE.uiAnchors['conversation-view'] || []),
        'article',
        '[data-conv-marker]',
      ],
    },
    drawersDefaultClosed: true,
  };
  const remote = await bootRemoteWebHost({
    doc: fakeDoc,
    win: fakeWin,
    kernel: createRendererKernel(),
    mountDrawer: true,
    profile: browserProfile,
    remoteTransport: {
      isConnected: () => false,
      getStatus: () => ({ connected: false, configured: false, activePlugins: [] }),
    },
    packedAddons: [],
  });
  assert.equal(remote.ok, true);
  t.after(() => remote.controller.dispose());

  const drawerObserver = observers.find((o) => o.target === fakeDoc.body || o.target === fakeDoc.documentElement);
  assert.ok(drawerObserver);

  const convRoot = attachFakeParentProps(fakeDoc.createElement('div'));
  convRoot.setAttribute('data-testid', 'conversation-view');
  const convLeaf = attachFakeParentProps(fakeDoc.createElement('span'));
  convRoot.appendChild(convLeaf);
  fakeDoc.body.appendChild(convRoot);

  const tabConvRoot = attachFakeParentProps(fakeDoc.createElement('div'));
  tabConvRoot.setAttribute('data-testid', 'mobile-tab-conversation');
  const articleConv = attachFakeParentProps(fakeDoc.createElement('article'));
  const markerConv = attachFakeParentProps(fakeDoc.createElement('div'));
  markerConv.setAttribute('data-conv-marker', '');
  const nativeMatchesConv = attachFakeParentProps(fakeDoc.createElement('div'));
  nativeMatchesConv.matches = (sel) => {
    if (sel === 'article') throw new Error('BAD');
    return sel === '[data-testid="conversation-view"]';
  };
  fakeDoc.body.appendChild(tabConvRoot);
  fakeDoc.body.appendChild(articleConv);
  fakeDoc.body.appendChild(markerConv);
  fakeDoc.body.appendChild(nativeMatchesConv);

  const callsBeforeConvMutation = qsaOnSidebar;
  drawerObserver.trigger([
    { target: convLeaf, addedNodes: [] },
    { target: { nodeType: 3, parentNode: tabConvRoot }, addedNodes: [] },
    { target: articleConv, addedNodes: [] },
    { target: markerConv, addedNodes: [] },
    { target: nativeMatchesConv, addedNodes: [] },
  ]);
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(qsaOnSidebar, callsBeforeConvMutation, 'conversation-view mutation must NOT schedule DOM chrome sync');

  // External settings sidebar mutation MUST schedule DOM chrome sync
  const settingsSidebar = attachFakeParentProps(fakeDoc.createElement('div'));
  settingsSidebar.setAttribute('data-testid', 'settings-sidebar');
  const nativeItem = attachFakeParentProps(fakeDoc.createElement('button'));
  nativeItem.setAttribute('data-testid', 'settings-nav-item-General');
  nativeItem.textContent = 'General';
  settingsSidebar.appendChild(nativeItem);
  fakeDoc.body.appendChild(settingsSidebar);

  drawerObserver.trigger([{ target: fakeDoc.body, addedNodes: [settingsSidebar] }]);
  await new Promise((r) => setTimeout(r, 110));
  assert.equal(qsaOnSidebar > callsBeforeConvMutation, true);
  assert.ok(settingsSidebar.querySelector('[data-rah-settings-nav="1"]'));
}));
