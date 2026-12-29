'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createSectionActionRegistry,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  createTestHost,
} = require('./v330-ui-i18n-section-actions.helpers');
veridgerKind('SEC');

test('TC-V330-SECURITY: ctx.ui.registerSectionAction mounts on Antigravity target, supports update/click/dispose and SDK parity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0025', async () => {
  assert.ok(
    ANTIGRAVITY_HOST_PROFILE.uiSectionTargets &&
      ANTIGRAVITY_HOST_PROFILE.uiSectionTargets['customizations.mcp-servers.header']
  );

  const host = createTestHost({
    surface: 'desktop',
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });

  // Build simulated Antigravity Customizations > MCP Servers header DOM
  const customView = host.doc.createElement('div');
  customView.setAttribute('data-testid', 'customizations-view');
  const headerRow = host.doc.createElement('div');
  const heading = host.doc.createElement('h2');
  heading.textContent = 'MCP Servers';
  const actionsWrap = host.doc.createElement('div');
  const nativeBtn = host.doc.createElement('button');
  nativeBtn.textContent = 'Manage MCP Servers';
  actionsWrap.appendChild(nativeBtn);
  headerRow.appendChild(heading);
  headerRow.appendChild(actionsWrap);
  customView.appendChild(headerRow);
  host.doc.body.appendChild(customView);

  const clicks = [];
  let handle = null;
  await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'antigravity-mcp-manager',
      displayName: 'MCP Manager',
      version: '1.0.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      permissions: { ui: { sectionActions: true } },
    },
    (ctx) => {
      handle = ctx.ui.registerSectionAction({
        id: 'manage-mcp',
        target: 'customizations.mcp-servers.header',
        label: 'MCP 관리',
        tooltip: 'Open MCP Manager',
        badge: '3',
        order: 10,
        onClick: (ev) => clicks.push(ev),
      });
    }
  );

  const actions = host.getSectionActions();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].id, 'manage-mcp');
  assert.equal(actions[0].mounted, true);

  // Inserted BEFORE native Manage MCP Servers button
  assert.equal(actionsWrap.childNodes[0].getAttribute('data-addon-host-section-actions'), 'customizations.mcp-servers.header');
  assert.equal(actionsWrap.childNodes[1], nativeBtn);

  const mountedBtn = actionsWrap.querySelector('[data-addon-host-section-action-btn="antigravity-mcp-manager:manage-mcp"]');
  assert.ok(mountedBtn);
  assert.equal(mountedBtn.getAttribute('data-addon-host-no-translate'), 'true');
  assert.equal(mountedBtn.textContent.includes('MCP 관리'), true);
  assert.equal(mountedBtn.textContent.includes('3'), true);

  // Untrusted click ignored, trusted click delivered
  mountedBtn.click({ isTrusted: false });
  assert.equal(clicks.length, 0);
  mountedBtn.click({ isTrusted: true, shiftKey: true });
  assert.equal(clicks.length, 1);
  assert.equal(clicks[0].actionId, 'manage-mcp');
  assert.equal(clicks[0].target, 'customizations.mcp-servers.header');
  assert.equal(clicks[0].shiftKey, true);

  // Update patch updates rendered label/badge in place
  handle.update({ label: 'MCP 설정', badge: '5' });
  const updatedBtn = actionsWrap.querySelector('[data-addon-host-section-action-btn="antigravity-mcp-manager:manage-mcp"]');
  assert.equal(updatedBtn.textContent.includes('MCP 설정'), true);
  assert.equal(updatedBtn.textContent.includes('5'), true);

  // Programmatic invoke via SDK TestHost
  const invRes = host.invokeSectionAction('antigravity-mcp-manager', 'manage-mcp', { altKey: true });
  assert.equal(invRes.ok, true);
  assert.equal(clicks.length, 2);
  assert.equal(clicks[1].altKey, true);

  // Dispose plugin cleans up button and wrapper group
  host.disposePlugin('antigravity-mcp-manager');
  assert.equal(host.getSectionActions().length, 0);
  assert.equal(actionsWrap.childNodes.length, 1);
  assert.equal(actionsWrap.childNodes[0], nativeBtn);

  // Permission denial when permissions.ui.sectionActions === false
  await assert.rejects(async () => {
    await host.mountPlugin(
      {
        schemaVersion: 3,
        pluginId: 'no-sec-action-plugin',
        displayName: 'No Section Actions',
        version: '1.0.0',
        capabilities: ['renderer'],
        entry: { rendererScript: 'renderer.js' },
        permissions: { ui: { sectionActions: false } },
      },
      (ctx) => {
        ctx.ui.registerSectionAction({
          id: 'denied',
          target: 'customizations.mcp-servers.header',
          label: 'Denied',
        });
      }
    );
  }, /ERR_UI_SECTION_ACTIONS_FORBIDDEN/);
}));

test('TC-V331-SECURITY: Desktop host-loader serializes uiSectionTargets and section-action-registry mounts on real Antigravity nested button/count DOM without false positives', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0026', async () => {
  // 1. Desktop addon-host-loader.js MUST serialize profile.uiSectionTargets
  const loaderSrc = buildHostLoaderScriptSource(
    ANTIGRAVITY_HOST_PROFILE.resolvePaths(process.env),
    ANTIGRAVITY_HOST_PROFILE,
    { hostVersion: '3.3.1', buildSha8: 'test3310' }
  );
  assert.equal(loaderSrc.includes('uiSectionTargets'), true);
  assert.equal(loaderSrc.includes('customizations.mcp-servers.header'), true);

  // 2. Real Antigravity v2.35.2 nested collapsible header DOM (no data-testid="customizations-view", no h2)
  const host = createTestHost({
    surface: 'desktop',
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });

  // False-positive decoy inside conversation-view MUST be ignored
  const convView = host.doc.createElement('div');
  convView.setAttribute('data-testid', 'conversation-view');
  const convRow = host.doc.createElement('div');
  const convLabel = host.doc.createElement('span');
  convLabel.textContent = 'MCP 서버';
  const convBtns = host.doc.createElement('div');
  const convCopy = host.doc.createElement('button');
  convCopy.textContent = 'Copy';
  convBtns.appendChild(convCopy);
  convRow.appendChild(convLabel);
  convRow.appendChild(convBtns);
  convView.appendChild(convRow);
  host.doc.body.appendChild(convView);

  // Real Customizations -> Installed -> MCP 서버 3 v header
  const page = host.doc.createElement('div');
  const headerRow = host.doc.createElement('div');
  headerRow.setAttribute('id', 'mcp-header-row');
  const leftWrap = host.doc.createElement('div');
  const toggleBtn = host.doc.createElement('button');
  const titleSpan = host.doc.createElement('span');
  titleSpan.textContent = 'MCP 서버';
  const countSpan = host.doc.createElement('span');
  countSpan.textContent = '3';
  const chevSvg = host.doc.createElement('svg');
  toggleBtn.appendChild(titleSpan);
  toggleBtn.appendChild(countSpan);
  toggleBtn.appendChild(chevSvg);
  leftWrap.appendChild(toggleBtn);

  const rightActions = host.doc.createElement('div');
  rightActions.setAttribute('id', 'mcp-right-actions');
  const cfgBtn = host.doc.createElement('button');
  cfgBtn.textContent = '설정';
  const addBtn = host.doc.createElement('button');
  addBtn.textContent = '+';
  rightActions.appendChild(cfgBtn);
  rightActions.appendChild(addBtn);
  headerRow.appendChild(leftWrap);
  headerRow.appendChild(rightActions);
  page.appendChild(headerRow);
  host.doc.body.appendChild(page);

  await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'antigravity-mcp-manager',
      displayName: 'MCP Manager',
      version: '4.3.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      permissions: { ui: { sectionActions: true } },
    },
    (ctx) => {
      ctx.ui.registerSectionAction({
        id: 'manage-mcp',
        target: 'customizations.mcp-servers.header',
        label: 'MCP 관리',
        badge: '3',
        onClick: () => {},
      });
    }
  );

  // Mounted inside rightActions BEFORE native buttons; ZERO mount inside conversation-view
  assert.equal(convBtns.childNodes.length, 1);
  assert.equal(rightActions.childNodes.length, 3);
  assert.equal(
    rightActions.childNodes[0].getAttribute('data-addon-host-section-actions'),
    'customizations.mcp-servers.header'
  );
  assert.equal(rightActions.childNodes[1], cfgBtn);
  assert.equal(host.getSectionActions()[0].mounted, true);
  host.disposePlugin('antigravity-mcp-manager');

  // 3. Direct button sibling header row (button('MCP Servers 3') + button(settings) + button(+))
  const host2 = createTestHost({
    surface: 'desktop',
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  const directRow = host2.doc.createElement('div');
  const collapseBtn = host2.doc.createElement('button');
  collapseBtn.textContent = 'MCP Servers 3';
  const settingsBtn = host2.doc.createElement('button');
  settingsBtn.textContent = 'Settings';
  directRow.appendChild(collapseBtn);
  directRow.appendChild(settingsBtn);
  host2.doc.body.appendChild(directRow);

  await host2.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'antigravity-mcp-manager',
      displayName: 'MCP Manager',
      version: '4.3.0',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
      permissions: { ui: { sectionActions: true } },
    },
    (ctx) => {
      ctx.ui.registerSectionAction({
        id: 'manage-mcp',
        target: 'customizations.mcp-servers.header',
        label: 'MCP 관리',
        onClick: () => {},
      });
    }
  );
  assert.equal(directRow.childNodes.length, 3);
  assert.equal(directRow.childNodes[0], collapseBtn);
  assert.equal(
    directRow.childNodes[1].getAttribute('data-addon-host-section-actions'),
    'customizations.mcp-servers.header'
  );
  assert.equal(directRow.childNodes[2], settingsBtn);
  host2.disposePlugin('antigravity-mcp-manager');
}));

test('TC-V335-SECURITY: section-action-registry avoids 30ms MutationObserver self-recreation loop, preserves button identity/clicks across updates & reordering, and remounts after SPA teardown', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0027', async () => {
  const host = createTestHost({
    surface: 'desktop',
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  const { doc, win } = host;

  const observers = [];
  let observerDeliveries = 0;
  function notifyObservers(target, addedNodes, removedNodes) {
    const rec = { type: 'childList', target, addedNodes, removedNodes };
    for (const obs of observers) {
      if (!obs.active) continue;
      if (obs.root === target || (typeof obs.root.contains === 'function' && obs.root.contains(target))) {
        obs.queue.push(rec);
        if (!obs.scheduled) {
          obs.scheduled = true;
          queueMicrotask(() => {
            obs.scheduled = false;
            if (!obs.active || obs.queue.length === 0) return;
            const batch = obs.queue.splice(0, obs.queue.length);
            observerDeliveries += 1;
            obs.cb(batch, obs);
          });
        }
      }
    }
  }
  const origCreate = doc.createElement.bind(doc);
  let buttonCreateCount = 0;
  function instrumentNode(node) {
    if (node.__instrumented) return node;
    node.__instrumented = true;
    const origAppend = node.appendChild.bind(node);
    const origRemove = node.removeChild.bind(node);
    const origInsert = node.insertBefore.bind(node);
    node.appendChild = (child) => {
      const r = origAppend(child);
      notifyObservers(node, [child], []);
      return r;
    };
    node.removeChild = (child) => {
      const r = origRemove(child);
      notifyObservers(node, [], [child]);
      return r;
    };
    node.insertBefore = (child, ref) => {
      const r = origInsert(child, ref);
      notifyObservers(node, [child], []);
      return r;
    };
    return node;
  }
  instrumentNode(doc.body);
  instrumentNode(doc.head);
  doc.createElement = (tag) => {
    const el = instrumentNode(origCreate(tag));
    if (String(tag).toLowerCase() === 'button') buttonCreateCount += 1;
    return el;
  };
  win.MutationObserver = class RealLikeMO {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.root = null;
      this.queue = [];
      this.scheduled = false;
      observers.push(this);
    }
    observe(root) {
      this.root = root;
      this.active = true;
    }
    disconnect() {
      this.active = false;
      this.queue.length = 0;
    }
    takeRecords() {
      return this.queue.splice(0, this.queue.length);
    }
  };

  function buildMcpHeader() {
    const page = doc.createElement('div');
    const headerRow = doc.createElement('div');
    const heading = doc.createElement('h2');
    heading.textContent = 'MCP 서버';
    const rightActions = doc.createElement('div');
    const nativeBtn = doc.createElement('button');
    nativeBtn.textContent = '설정';
    rightActions.appendChild(nativeBtn);
    headerRow.appendChild(heading);
    headerRow.appendChild(rightActions);
    page.appendChild(headerRow);
    doc.body.appendChild(page);
    return { page, rightActions };
  }

  const firstView = buildMcpHeader();
  buttonCreateCount = 0;
  let clickCount = 0;

  const reg = createSectionActionRegistry(doc, win, {
    uiSectionTargets: ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
  });
  const handle1 = reg.registerSectionAction('antigravity-mcp-manager', {
    id: 'manage-mcp',
    target: 'customizations.mcp-servers.header',
    label: 'MCP 매니저',
    onClick: () => {
      clickCount += 1;
    },
  });

  const initialBtn = firstView.rightActions.querySelector(
    '[data-addon-host-section-action-btn="antigravity-mcp-manager:manage-mcp"]'
  );
  assert.ok(initialBtn);
  assert.equal(buttonCreateCount, 1);

  // Trigger 1 unrelated external DOM mutation and verify button survives mousedown->50ms->mouseup without loop
  const unrelated = doc.createElement('span');
  doc.body.appendChild(unrelated);

  await new Promise((r) => setTimeout(r, 50));
  assert.equal(Boolean(initialBtn.parentNode), true);
  initialBtn.click({ isTrusted: true });
  assert.equal(clickCount, 1);

  await new Promise((r) => setTimeout(r, 100));
  const afterWaitBtn = firstView.rightActions.querySelector(
    '[data-addon-host-section-action-btn="antigravity-mcp-manager:manage-mcp"]'
  );
  assert.equal(afterWaitBtn, initialBtn);
  assert.equal(buttonCreateCount, 1);
  assert.equal(observerDeliveries, 1);

  // Self-owned mutation records (inside grp or styleEl) must be ignored without scheduling a sync
  const grpEl = firstView.rightActions.querySelector('[data-addon-host-section-actions="customizations.mcp-servers.header"]');
  const styleEl = doc.head.querySelector('style[data-addon-host-section-action-style="1"]');
  assert.ok(grpEl);
  assert.ok(styleEl);
  observers[0].cb([{ type: 'childList', target: grpEl }, { type: 'childList', target: styleEl }], observers[0]);
  observers[0].cb([null], observers[0]);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(buttonCreateCount, 1);

  // In-place update (add/change/remove icon, tooltip, badge, label) must keep the exact same button element
  const findSpan = (btn, cls) => Array.from(btn.childNodes).find((c) => c.className === cls) || null;
  handle1.update({ icon: '⚙', tooltip: 'Open MCP', badge: '3', label: 'MCP 관리' });
  assert.equal(initialBtn.getAttribute('title'), 'Open MCP');
  assert.equal(findSpan(initialBtn, 'ag-sec-act-icon').textContent, '⚙');
  assert.equal(findSpan(initialBtn, 'ag-sec-act-label').textContent, 'MCP 관리');
  assert.equal(findSpan(initialBtn, 'ag-sec-act-badge').textContent, '3');
  assert.equal(buttonCreateCount, 1);

  handle1.update({ icon: '★', tooltip: 'Manage MCP', badge: '5', label: 'MCP 관리' });
  assert.equal(initialBtn.getAttribute('title'), 'Manage MCP');
  assert.equal(findSpan(initialBtn, 'ag-sec-act-icon').textContent, '★');
  assert.equal(findSpan(initialBtn, 'ag-sec-act-badge').textContent, '5');

  handle1.update({ icon: '', tooltip: '', badge: null });
  assert.equal(initialBtn.getAttribute('title'), null);
  assert.equal(findSpan(initialBtn, 'ag-sec-act-icon'), null);
  assert.equal(findSpan(initialBtn, 'ag-sec-act-badge'), null);
  assert.equal(buttonCreateCount, 1);

  // Adding, reordering, and removing a second button must keep surviving button node intact
  const handle2 = reg.registerSectionAction('antigravity-mcp-manager', {
    id: 'refresh-mcp',
    target: 'customizations.mcp-servers.header',
    label: '새로고침',
    order: 200,
    onClick: () => {},
  });
  assert.equal(buttonCreateCount, 2);
  assert.equal(grpEl.childNodes.length, 2);
  assert.equal(grpEl.childNodes[0], initialBtn);
  const secondBtn = grpEl.childNodes[1];

  handle2.update({ order: 1 });
  assert.equal(grpEl.childNodes[0], secondBtn);
  assert.equal(grpEl.childNodes[1], initialBtn);
  assert.equal(buttonCreateCount, 2);

  handle2.dispose();
  assert.equal(grpEl.childNodes.length, 1);
  assert.equal(grpEl.childNodes[0], initialBtn);

  // SPA teardown -> mounted becomes false; SPA re-render -> observer re-mounts same button and clicks keep working
  doc.body.removeChild(firstView.page);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(reg.listSectionActions()[0].mounted, false);

  const secondView = buildMcpHeader();
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(reg.listSectionActions()[0].mounted, true);
  const remountedBtn = secondView.rightActions.querySelector(
    '[data-addon-host-section-action-btn="antigravity-mcp-manager:manage-mcp"]'
  );
  assert.equal(remountedBtn, initialBtn);
  remountedBtn.click({ isTrusted: true });
  assert.equal(clickCount, 2);

  reg.dispose();
}));
