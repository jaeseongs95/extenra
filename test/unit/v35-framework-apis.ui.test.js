'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  createTestHost,
  createHostSettingsUi,
  createSettingsPageCoordinator,
  createSchemaUiController,
  wrapHostBridgePort,
  createStatusItemRegistry,
  FULL_PERMS_MANIFEST,
  makePeerManifest,
} = require('./v35-framework-apis.helpers');
veridgerKind('UI');

test('TC-V35-03: createTestHost exercises all v3.5.0 AddonContextV3 APIs (Tier-2 schema, surfaces, getLabel, net.canFetch/signal, lifecycle, secrets, host-settings-ui)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0062', async () => {
  let clipWritten = null;
  let extOpened = null;
  let hostDialogOpened = 0;
  let bridgeState = { configured: true, connected: false, baseUrl: null, hostVersion: '3.5.0', buildSha8: 't1', activePlugins: [], lastCheckedAt: null, lastError: null };

  const host = createTestHost({
    surface: 'desktop',
    hostVersion: '3.5.0',
    locale: 'en',
    themeMode: 'dark',
    remoteBridgeConnected: false,
    uiAnchors: {
      'active-composer': ['[data-testid="agent-input-box"]'],
      'conversation-view': ['[data-testid="conversation-view"]'],
    },
    uiSectionTargets: {
      'customizations.mcp-servers.header': { headingTexts: ['MCP Servers'] },
    },
    onOpenHostBridgeDialog: () => {
      hostDialogOpened += 1;
      return { ok: true, opened: true };
    },
    onClipboardWrite: (t) => {
      clipWritten = t;
      return { ok: true, reason: null };
    },
    onOpenExternal: (u) => {
      extOpened = u;
      return { ok: true, reason: null };
    },
    netHandler: async (_pid, targetUrl) => {
      const target = String(targetUrl || '');
      if (target.endsWith('/slow')) {
        await new Promise((r) => setTimeout(r, 80));
      }
      if (target.endsWith('/badjson')) {
        return { ok: true, status: 200, bodyText: '{not-json' };
      }
      return { ok: true, status: 200, bodyText: '{"hello":"world"}' };
    },
  });

  try {
    const composer = host.doc.createElement('div');
    composer.setAttribute('data-testid', 'agent-input-box');
    host.doc.body.appendChild(composer);

    const h2 = host.doc.createElement('h2');
    h2.textContent = 'MCP Servers';
    const secRow = host.doc.createElement('div');
    secRow.appendChild(h2);
    host.doc.body.appendChild(secRow);

    const ctx = await host.mountPlugin(FULL_PERMS_MANIFEST);
    const peerCtx = await host.mountPlugin(makePeerManifest('v35-peer'));

    // env & bridge & io & security
    assert.equal(ctx.env.hostVersion, '3.5.0');
    assert.equal(ctx.env.capabilities.hasConfigBackups, true);
    assert.equal(ctx.env.getRemoteBridgeState().connected, false);
    const bridgeEvents = [];
    const unsubBridge = ctx.env.onRemoteBridgeChange((st) => bridgeEvents.push(st));
    assert.equal(typeof unsubBridge, 'function');
    assert.deepEqual(ctx.ui.openHostBridgeDialog(), { ok: true, reason: null });
    assert.equal(hostDialogOpened, 1);

    assert.equal((await ctx.clipboard.writeText('copied')).ok, true);
    assert.equal(clipWritten, 'copied');
    assert.equal((await ctx.env.openExternal('https://example.com')).ok, true);
    assert.equal(extOpened, 'https://example.com/');
    assert.equal(ctx.security.redactText('Bearer token_abcdef'), 'Bearer [REDACTED]');

    // dom anchors & no-translate
    assert.ok(ctx.dom.getNoTranslateSelector().includes('[data-addon-host-ignore]'));
    assert.equal(ctx.dom.queryAnchor('active-composer'), composer);
    assert.equal(ctx.dom.queryAnchor('missing'), null);
    assert.ok(ctx.dom.listAnchors().includes('active-composer'));
    assert.equal(ctx.ui.hasSectionTarget('customizations.mcp-servers.header'), true);
    assert.equal(ctx.ui.hasSectionTarget('unknown.target'), false);

    // registerStatusItem & registerSectionAction: surfaces filter & getLabel locale auto-refresh
    const sbItem = ctx.ui.registerStatusItem({
      id: 'st-1',
      surfaces: ['desktop'],
      getLabel: () => (ctx.i18n.getLanguage() === 'ko' ? '상태: 한글' : 'Status: EN'),
    });
    const skippedItem = ctx.ui.registerStatusItem({
      id: 'st-remote-only',
      surfaces: ['remote-web'],
      label: 'Remote Only',
    });
    assert.equal(skippedItem.id, 'st-remote-only');
    assert.ok(host.getStatusItems().some((i) => i.id === 'st-1'));

    const secHandle = ctx.ui.registerSectionAction({
      id: 'sec-act',
      target: 'customizations.mcp-servers.header',
      surfaces: ['desktop'],
      getLabel: () => (ctx.i18n.getLanguage() === 'ko' ? '새로고침' : 'Refresh'),
    });
    const secRemote = ctx.ui.registerSectionAction({
      id: 'sec-remote',
      target: 'customizations.mcp-servers.header',
      surfaces: ['remote-web'],
      label: 'Remote',
    });
    assert.equal(secRemote.id, 'sec-remote');
    ctx.i18n.setLocale('ko');
    assert.ok(host.getStatusItems().some((i) => i.id === 'st-1' && i.label === '상태: 한글'));
    sbItem.update({ badge: '3' });
    secHandle.update({ tooltip: 'Updated' });

    // registerCommand with getLabel, shortcut, update + shortcut dispatch
    let cmdRan = 0;
    const cmdH = ctx.ui.registerCommand('v35-cmd', {
      getLabel: () => 'Cmd V35',
      shortcut: 'Ctrl+Shift+K',
      run: () => {
        cmdRan += 1;
        return 'ran';
      },
    });
    assert.equal(typeof cmdH.update, 'function');
    assert.equal(ctx.ui.listCommands().some((c) => c.actionId === 'v35-cmd' && c.label === 'Cmd V35'), true);
    host.win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, shiftKey: true, isTrusted: false, target: host.doc.body, preventDefault() {}, stopPropagation() {} });
    assert.equal(cmdRan, 0);
    host.win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, shiftKey: true, isTrusted: true, target: host.doc.body, preventDefault() {}, stopPropagation() {} });
    assert.equal(cmdRan, 1);
    host.win.dispatchEvent({ type: 'keydown', key: 'k', ctrlKey: true, shiftKey: true, isTrusted: true, isComposing: true, target: host.doc.body });
    assert.equal(cmdRan, 1);
    cmdH.update({ label: 'Cmd Renamed', getLabel: null });
    assert.equal(ctx.ui.listCommands().some((c) => c.actionId === 'v35-cmd' && c.label === 'Cmd Renamed'), true);

    // Tier-2 schema + tabs + rich list + update no-op signature
    const modal = ctx.ui.openPopup({
      title: 'T2 Test',
      anchorRect: { left: 100, top: 200, width: 40, height: 24 },
      tree: {
        type: 'stack',
        id: 'root',
        children: [
          { type: 'tabs', id: 'tabs1', field: 'tab', options: [{ value: 'a', label: 'Tab A' }, { value: 'b', label: 'Tab B' }] },
          { type: 'input', id: 'in1', field: 'val', tooltip: 'Tip here', inputMode: 'numeric', error: 'Bad number' },
          { type: 'progress', id: 'prog1', value: 50, max: 100, variant: 'warning' },
          {
            type: 'list',
            id: 'lst1',
            items: [{ id: 'i1', label: 'Item 1', subtitle: 'Sub', badges: ['v1', { text: 'OK', variant: 'success' }], actions: [{ id: 'del', label: 'Del' }] }],
          },
        ],
      },
      state: { tab: 'a', val: '123' },
    });
    assert.equal(modal.surfaceMode, 'popup');
    const escHandled = [];
    const popEsc = modal.pushEscapeHandler(() => {
      escHandled.push(true);
      return true;
    });
    assert.equal(typeof popEsc, 'function');
    // IME composition should NOT trigger escape handler
    host.win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: true, isTrusted: true, target: host.doc.body });
    assert.equal(escHandled.length, 0);
    // Untrusted Escape should NOT trigger escape handler
    host.win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, isTrusted: false, target: host.doc.body });
    assert.equal(escHandled.length, 0);
    host.win.dispatchEvent({ type: 'keydown', key: 'Escape', isComposing: false, keyCode: 27, isTrusted: true, target: host.doc.body });
    assert.equal(escHandled.length, 1);

    // Same update twice hits canonical no-op fast path cleanly
    const nextTree = { type: 'stack', id: 'root', children: [{ type: 'text', id: 't2', text: 'Updated' }] };
    modal.update(nextTree, { tab: 'b', val: '456' });
    modal.update(nextTree, { tab: 'b', val: '456' });
    modal.close();

    // Direct ui-schema-renderer update no-op & tabs coverage
    const mountHost = host.doc.createElement('div');
    const tTree = { type: 'tabs', id: 't-only', field: 'mode', options: ['x', 'y'] };
    const sch = createSchemaUiController(host.doc, mountHost, {
      tree: tTree,
      state: { mode: 'x' },
      onChange: () => {},
      onAction: () => {},
    });
    sch.update(tTree, { mode: 'x' });

    // mountCanvas idempotency: repeated calls on same slot do not duplicate <style data-addon-host-tokens="1">
    const canvasSlot1 = ctx.ui.mountCanvas('active-composer');
    const canvasSlot2 = ctx.ui.mountCanvas('active-composer');
    const cRoot = canvasSlot2.shadowRoot || (typeof canvasSlot2.getRootNode === 'function' ? canvasSlot2.getRootNode() : null);
    assert.ok(cRoot);
    const tokenStyles = (cRoot.children || []).filter((el) => el.getAttribute && el.getAttribute('data-addon-host-tokens') === '1');
    assert.equal(tokenStyles.length, 1);
    assert.ok(canvasSlot1);
    assert.ok(typeof tokenStyles[0].textContent === 'string' && tokenStyles[0].textContent.includes('--ag-'));
    // Theme media change updates that single token style cleanly
    const lightMql = host.win.matchMedia?.('(prefers-color-scheme: light)');
    if (lightMql && typeof lightMql._trigger === 'function') {
      lightMql._trigger(true);
      assert.equal((cRoot.children || []).filter((el) => el.getAttribute && el.getAttribute('data-addon-host-tokens') === '1').length, 1);
    }

    // toast confirm with details, codeBlock, variant via ctx.ui.confirm
    const closedShadowRoots = new WeakMap();
    const origCreateElForDialog = host.doc.createElement.bind(host.doc);
    host.doc.createElement = (tag) => {
      const el = origCreateElForDialog(tag);
      if (el && typeof el.attachShadow === 'function') {
        const origAttachShadow = el.attachShadow.bind(el);
        el.attachShadow = (init) => {
          const sr = origAttachShadow(init);
          closedShadowRoots.set(el, sr);
          return sr;
        };
      }
      return el;
    };
    const confirmP = ctx.ui.confirm({
      title: 'Danger',
      message: 'Proceed?',
      details: ['Detail 1', 'Detail 2'],
      codeBlock: 'DELETE /scope',
      variant: 'danger',
    });
    host.doc.createElement = origCreateElForDialog;
    const dialogs = host.doc.body.querySelectorAll('dialog');
    const lastDlg = dialogs[dialogs.length - 1];
    assert.equal(lastDlg.firstChild.shadowRoot, null, 'Confirm dialog shadowRoot must be closed');
    const sr = closedShadowRoots.get(lastDlg.firstChild) || lastDlg.shadowRoot || lastDlg;
    const okBtn = sr.querySelector('[data-ag-dialog-confirm="1"]');
    assert.equal(okBtn.getAttribute('data-variant'), 'danger');
    okBtn.dispatchEvent({ type: 'click', isTrusted: true, stopPropagation() {} });
    assert.equal(await confirmP, true);

    // secrets.onDidChange
    const secChanges = [];
    const unsubSec = ctx.secrets.onDidChange((ev) => secChanges.push(ev));
    await ctx.secrets.set('tok', 'val');
    await ctx.secrets.delete('tok');
    unsubSec();
    assert.equal(secChanges.length, 2);
    assert.equal(secChanges[0].action, 'set');
    assert.equal(secChanges[1].action, 'delete');

    // net.canFetch + fetch(signal) + non-enumerable .text() / .json()
    assert.equal(ctx.net.canFetch('https://api.example.com/data').allowed, true);
    assert.equal(ctx.net.canFetch('http://127.0.0.1:18910/rpc').channel, 'localLoopback');
    assert.equal(ctx.net.canFetch('https://evil.example.com/').allowed, false);

    const netOk = await ctx.net.fetch('https://api.example.com/data');
    assert.equal(Object.keys(netOk).includes('json'), false);
    assert.equal(await netOk.text(), '{"hello":"world"}');
    assert.deepEqual(await netOk.json(), { hello: 'world' });

    const preAborted = new AbortController();
    preAborted.abort();
    assert.equal((await ctx.net.fetch('https://api.example.com/data', { signal: preAborted.signal })).reason, 'ERR_NET_ABORTED');

    const inflightAc = new AbortController();
    const slowP = ctx.net.fetch('https://api.example.com/slow', { signal: inflightAc.signal });
    inflightAc.abort();
    assert.equal((await slowP).reason, 'ERR_NET_ABORTED');

    // lifecycle visibility, whenDomReady, timers, disposable store
    assert.equal(ctx.lifecycle.isVisible, true);
    const visEvents = [];
    const unsubVis = ctx.lifecycle.onVisibilityChange((ev) => visEvents.push(ev));
    host.win.dispatchEvent({ type: 'blur' });
    unsubVis();
    assert.equal(visEvents.length, 1);
    assert.equal(await ctx.lifecycle.whenDomReady(), true);

    const storeDisp = ctx.lifecycle.createDisposableStore();
    let dCount = 0;
    storeDisp.add(() => { dCount += 1; });
    storeDisp.add({ dispose: () => { dCount += 1; } });
    storeDisp.add({ unregister: () => { dCount += 1; } });
    storeDisp.dispose();
    assert.equal(storeDisp.isDisposed, true);
    assert.equal(dCount, 3);
    storeDisp.add(() => { dCount += 10; });
    assert.equal(dCount, 13);

    let firedTimeout = 0;
    const tidFast = ctx.lifecycle.setTimeout(() => { firedTimeout += 1; }, 5);
    assert.ok(tidFast !== null);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(firedTimeout, 1);
    let tid = ctx.lifecycle.setTimeout(() => {}, 5000);
    ctx.lifecycle.clearTimeout(tid);
    let iid = ctx.lifecycle.setInterval(() => {}, 5000);
    ctx.lifecycle.clearInterval(iid);

    // configBridge backup guards on kernel ctx
    await assert.rejects(() => ctx.configBridge.listBackups(''), /ERR_INVALID_CONFIG_SCOPE_ID/);
    await assert.rejects(() => ctx.configBridge.listBackups('undeclared'), /ERR_CONFIG_SCOPE_NOT_DECLARED/);
    await assert.rejects(() => ctx.configBridge.restoreBackup('demo:cfg', { expectedSha256: 123 }), /ERR_INVALID_EXPECTED_SHA256/);

    // whenDomReady while readyState === 'loading' + DOMContentLoaded & canvas live theme change
    host.doc.readyState = 'loading';
    const readyWaitP = ctx.lifecycle.whenDomReady();
    host.doc.dispatchEvent({ type: 'DOMContentLoaded' });
    assert.equal(await readyWaitP, true);
    const canvas = ctx.ui.mountCanvas('active-composer');
    assert.ok(canvas);
    host.win.dispatchEvent({ type: 'storage', key: '__none__' });
    const badJsonNet = await ctx.net.fetch('https://api.example.com/badjson');
    if (badJsonNet && typeof badJsonNet.json === 'function') {
      await assert.rejects(() => badJsonNet.json());
    }

    // peer services visibility check
    ctx.services.provide('v35-demo.svc', { hi: () => 1 });
    ctx.services.provide('v35-demo.hostonly', { sec: () => 2 }, { visibility: 'host-only' });
    assert.equal(peerCtx.services.has('v35-demo.svc'), true);
    assert.equal(peerCtx.services.has('v35-demo.hostonly'), false);

    // host-settings-ui inline-settings mode attribute & openHostBridgeSection check
    const sModal = host.doc.createElement('div');
    sModal.className = 'settings-modal-container';
    const sAside = host.doc.createElement('aside');
    const sTitle = host.doc.createElement('div');
    sTitle.textContent = 'Settings';
    const sNav = host.doc.createElement('nav');
    const sGen = host.doc.createElement('button');
    sGen.textContent = '일반';
    const sGen2 = host.doc.createElement('button');
    sGen2.textContent = '브라우저';
    sNav.appendChild(sGen);
    sNav.appendChild(sGen2);
    sAside.appendChild(sTitle);
    sAside.appendChild(sNav);
    const sMain = host.doc.createElement('main');
    const sClose = host.doc.createElement('button');
    sClose.setAttribute('aria-label', 'Close');
    sMain.appendChild(sClose);
    sModal.appendChild(sAside);
    sModal.appendChild(sMain);
    sModal.setMockRect({ left: 0, top: 0, width: 800, height: 600, right: 800, bottom: 600 });
    sAside.setMockRect({ left: 0, top: 0, width: 180, height: 600, right: 180, bottom: 600 });
    sNav.setMockRect({ left: 0, top: 0, width: 180, height: 600, right: 180, bottom: 600 });
    sMain.setMockRect({ left: 200, top: 0, width: 600, height: 600, right: 800, bottom: 600 });
    host.doc.body.appendChild(sModal);

    let inlineHandle = null;
    const spc = createSettingsPageCoordinator();
    spc.registerSettingsPage(
      { pluginId: 'v35-demo', displayName: 'v3.5 Demo', trustLevel: 'trusted' },
      {
        id: 'v35-inline',
        title: 'V35 Inline',
        render: (_el, h) => {
          inlineHandle = h;
        },
      }
    );
    const hs = createHostSettingsUi(host.doc, host.win, {
      settingsUi: { navId: 'addon-manager', navLabel: { en: 'Addon Manager', ko: '애드온 관리' } },
      settingsPageCoordinator: spc,
      hostBridge: {
        getHostAdminState: async () => ({ ok: true, host: { version: '3.5.0' }, summary: {}, addons: [], remoteBridge: { enabled: true, port: 19384 } }),
      },
    });
    assert.equal(hs.start(), true);
    const pluginNav = sNav.children.find((b) => String(b.textContent).includes('V35 Inline'));
    assert.ok(pluginNav);
    pluginNav.dispatchEvent({ type: 'click', isTrusted: true, preventDefault() {}, stopPropagation() {} });
    assert.equal(inlineHandle.surfaceMode, 'inline-settings');
    assert.equal(inlineHandle.element, null);
    const inlineHostEl = sMain.children.find(
      (c) => typeof c.getAttribute === 'function' && c.getAttribute('data-ag-surface-mode') === 'inline-settings'
    );
    assert.ok(inlineHostEl, 'Host inline-settings container must carry data-ag-surface-mode="inline-settings"');
    assert.equal(hs.openHostBridgeSection(), true);
    inlineHandle.close();
    hs.dispose();
    assert.equal(bridgeState.configured, true);

    // Remote Web connected bridge state + missing openHostBridgeDialog opener
    const remHost = createTestHost({ surface: 'remote-web', remoteBridgeConnected: true });
    const remCtx = await remHost.mountPlugin({
      schemaVersion: 3,
      pluginId: 'rem-only',
      displayName: 'Rem',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'r.js' },
    });
    assert.equal(remCtx.env.getRemoteBridgeState().connected, true);
    assert.equal(remCtx.ui.openHostBridgeDialog().reason, 'ERR_HOST_BRIDGE_DIALOG_UNAVAILABLE');
    remHost.disposePlugin('rem-only');

    // host-bridge-port wrapping of v3.5.0 optional methods (present & absent)
    const calledPort = [];
    const wrappedFull = wrapHostBridgePort({
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError: () => {},
      ping: async () => ({ ok: true }),
      listConfigBackups: async (p, s) => { calledPort.push(['list', p, s]); return { ok: true, backups: [] }; },
      restoreConfigBackup: async (p, s, o) => { calledPort.push(['rest', p, s, o]); return { ok: true }; },
      writeClipboardText: async (t) => { calledPort.push(['clip', t]); return { ok: true }; },
      openExternal: async (u) => { calledPort.push(['ext', u]); return { ok: true }; },
      abortNetFetch: async (r) => { calledPort.push(['abort', r]); return { ok: true }; },
    });
    await wrappedFull.listConfigBackups('p1', 's1');
    await wrappedFull.restoreConfigBackup('p1', 's1', { backupFileName: 'b.bak' });
    await wrappedFull.writeClipboardText('hi');
    await wrappedFull.openExternal('https://example.com');
    await wrappedFull.abortNetFetch('req-1');
    assert.equal(calledPort.length, 5);
    const wrappedMin = wrapHostBridgePort({ setPortalClaim: () => {}, saveSettings: () => {}, reportError: () => {}, ping: () => {} });
    assert.equal(wrappedMin.listConfigBackups, undefined);

    // status-item-registry 4-arg delegated handle.update(patch) & services.onDidChange / whenReady on ctx
    const delUpdates = [];
    const regHost = createTestHost({ surface: 'desktop' });
    const regCtx = await regHost.mountPlugin({
      schemaVersion: 3,
      pluginId: 'v35-reg',
      displayName: 'Reg',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'i.js' },
      permissions: { services: { provide: [{ name: 'v35-reg.live', allowedCallers: ['*'] }], consume: ['v35-reg.live'] } },
    });
    const svcEvs = [];
    const unsubCtxSvc = regCtx.services.onDidChange('v35-reg.live', (ev) => svcEvs.push(ev));
    const waitCtxSvc = regCtx.services.whenReady('v35-reg.live', { timeoutMs: 200 });
    const svcH = regCtx.services.provide('v35-reg.live', { ping: () => 1 });
    assert.equal(await waitCtxSvc, true);
    svcH.dispose();
    unsubCtxSvc();
    assert.equal(svcEvs.length, 2);

    const sir = createStatusItemRegistry(host.doc, host.win, {
      surface: 'desktop',
      serviceBus: {
        getInternalService: () => ({
          impl: {
            registerItem: () => ({
              update: (patch) => delUpdates.push(patch),
              dispose: () => {},
            }),
          },
        }),
      },
    });
    const sItem = sir.registerStatusItem('v35-reg', { id: 'i1', label: 'Init' });
    sItem.update({ badge: '9' });
    assert.equal(delUpdates.some((p) => p.badge === '9'), true);
    sir.disposePlugin('v35-reg');

    // overlay pushEscapeHandler returning false falls through to close, and loading whenDomReady aborts on dispose
    const escFallHost = createTestHost({ surface: 'desktop' });
    escFallHost.doc.readyState = 'loading';
    const escFallCtx = await escFallHost.mountPlugin({
      schemaVersion: 3,
      pluginId: 'v35-esc',
      displayName: 'Esc',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer', 'ui.overlay'],
      entry: { rendererScript: 'e.js' },
      permissions: { ui: { overlay: true } },
    });
    let fallClosed = 0;
    const fallPop = escFallCtx.ui.openPopup({ title: 'Fall', tree: { type: 'text', id: 'ft', text: 'x' }, onClose: () => { fallClosed += 1; } });
    fallPop.pushEscapeHandler(() => false);
    escFallHost.win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: false, target: escFallHost.doc.body, preventDefault() {} });
    assert.equal(fallClosed, 0);
    escFallHost.win.dispatchEvent({ type: 'keydown', key: 'Escape', isTrusted: true, target: escFallHost.doc.body, preventDefault() {} });
    assert.equal(fallClosed, 1);
    const abortDomP = escFallCtx.lifecycle.whenDomReady();
    escFallHost.disposePlugin('v35-esc');
    assert.equal(await abortDomP, false);
    assert.throws(() => host.kernel.setHostBridgeDialogOpener(() => {}, 'wrong-token'), /ERR_FORBIDDEN_HOST_TOKEN/);
  } finally {
    host.disposePlugin('v35-demo');
    host.disposePlugin('v35-peer');
  }
}));
