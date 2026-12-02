'use strict';

/**
 * Extenra v3.9.3 — Conversation DOM Isolation Regression Suite.
 *
 * Covers:
 * - ignore-guard.js: shared matchesDomSelector (native matches & fallback tag/[attr]/[attr="v"]/[attr$="v"])
 *   and isInsideSelectorList across parentElement/parentNode chains
 * - host-settings-ui.js: conversation-view & -tab-conversation ancestor exclusion preventing
 *   false-positive sidebar injection and synchronous subtree scanning on message loading
 * - section-action-registry.js & kernel.js: propagating uiAnchors['conversation-view'] to
 *   defaultExcludeAncestorSelectors, skipping conversation mutations, & supporting $= selectors
 * - remote-bootstrap.js: ignoring conversation-view mutations in domObserver without blocking Settings chrome sync
 */

const test = require('node:test');
const assert = require('node:assert/strict');

const { matchesDomSelector, isInsideSelectorList } = require('../../src/runtime/renderer/ignore-guard');
const { createHostSettingsUi, NAV_ATTR } = require('../../src/runtime/renderer/host-settings-ui');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE, toBrowserRemoteWebProfile } = require('../../src/profiles/antigravity-remote-web');
const { createTestHost } = require('../../packages/sdk');

function createObserverTrackerWin(baseWin = {}) {
  const observers = [];
  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.disconnected = true;
    }
    takeRecords() {
      return [];
    }
    trigger(mutations) {
      if (!this.disconnected) this.cb(mutations);
    }
  }
  return {
    observers,
    win: {
      ...baseWin,
      MutationObserver: FakeMutationObserver,
      setTimeout,
      clearTimeout,
      addEventListener() {},
      removeEventListener() {},
    },
  };
}

function attachFakeParentProps(el) {
  el.isConnected = true;
  if (!el.style) {
    el.style = {
      setProperty(k, v) {
        this[k] = v;
      },
      removeProperty(k) {
        delete this[k];
      },
    };
  }
  if (!el.classList) {
    const cls = new Set();
    el.classList = {
      add(c) { cls.add(c); },
      remove(c) { cls.delete(c); },
      contains(c) { return cls.has(c); },
    };
  }
  if (!Object.prototype.hasOwnProperty.call(el, 'parentElement')) {
    Object.defineProperty(el, 'parentElement', {
      configurable: true,
      get() {
        return el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode : null;
      },
    });
  }
  const origAppend = el.appendChild.bind(el);
  el.appendChild = (child) => {
    const ret = origAppend(child);
    if (child && typeof child === 'object') attachFakeParentProps(child);
    return ret;
  };
  return el;
}

test('TC-V393-00 (IGNORE-GUARD-SELECTOR): matchesDomSelector & isInsideSelectorList support native, fallback, & edge inputs', () => {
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
});

test('TC-V393-01 (SETTINGS-UI-ISOLATION): host-settings-ui skips conversation-view DOM scans and blocks false-positive injection', async () => {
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
});

test('TC-V393-02 (KERNEL-AND-SECTION-ACTION-ISOLATION): kernel propagates uiAnchors[conversation-view] & ignores -tab-conversation mutations', async () => {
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
});

test('TC-V393-03 (REMOTE-OBSERVER-ISOLATION): bootRemoteWebHost ignores conversation mutations & syncs external settings chrome', async (t) => {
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
});
