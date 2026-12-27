'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { createTestHost } = require('../../packages/sdk/src');
const { REDACTED_MARKER, redactSensitiveText } = require('../../src/runtime/renderer/security-redactor');
const { sanitizeDownloadFilename, createBrowserIo } = require('../../src/runtime/renderer/browser-io');
const { createStorageV3 } = require('../../src/runtime/renderer/storage-v3');
const { createThemeAndI18n } = require('../../src/runtime/renderer/theme-i18n');
const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
const { createRegionObserver } = require('../../src/runtime/renderer/region-observer');
const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');
const { createSettingsPageCoordinator } = require('../../src/runtime/renderer/settings-page-coordinator');
const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');
const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');
const { createStatusItemRegistry } = require('../../src/runtime/renderer/status-item-registry');
const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');

function createFakeDom() {
  const th = createTestHost({ surface: 'desktop' });
  const win = th.win;
  const doc = th.doc;
  doc.hidden = false;
  doc.readyState = 'complete';
  if (!doc.documentElement) doc.documentElement = doc.body;
  return { doc, win, dispose: () => th.disposePlugin && th.disposePlugin('__none__') };
}

const FULL_PERMS_MANIFEST = Object.freeze({
  schemaVersion: 3,
  pluginId: 'v35-demo',
  displayName: 'v3.5 Demo',
  version: '3.5.0',
  trustLevel: 'trusted',
  capabilities: ['renderer', 'dom', 'storage', 'ui.overlay', 'ui.modal', 'ui.panel', 'ui.sectionActions'],
  entry: { rendererScript: 'index.js' },
  uiSlots: [{ slotId: 'active-composer', slot: 'active-composer', shadow: true }],
  permissions: {
    ui: { slots: ['status-bar'], overlay: true, modal: true, sectionActions: true, settingsPage: true },
    dom: { anchors: ['active-composer', 'conversation-view'], observe: true },
    storage: { namespace: 'v35-ns', maxBytes: 4096 },
    services: {
      provide: [
        { name: 'v35-demo.svc', allowedCallers: ['*'] },
        { name: 'v35-demo.hostonly', allowedCallers: [] },
      ],
      consume: ['v35-demo.svc', 'v35-peer.svc', 'v35-demo.hostonly'],
    },
    net: {
      httpsHosts: ['api.example.com'],
      localLoopback: [18910],
    },
    secrets: { maxKeys: 4, maxBytes: 1024, allowRead: true },
    configBridge: {
      scopes: [{ scopeId: 'demo:cfg', access: 'rw', maxBytes: 8192 }],
    },
  },
});

function makePeerManifest(pluginId) {
  return {
    ...FULL_PERMS_MANIFEST,
    pluginId,
    displayName: pluginId,
    permissions: {
      ...FULL_PERMS_MANIFEST.permissions,
      storage: { namespace: `${pluginId}-ns`, maxBytes: 4096 },
      services: {
        provide: [{ name: 'v35-peer.svc', allowedCallers: ['*'] }],
        consume: ['v35-demo.svc', 'v35-demo.hostonly'],
      },
    },
  };
}

test('TC-V35-01: security-redactor and browser-io cover redaction, clipboard, external links, exportText, and importText', async () => {
  assert.equal(REDACTED_MARKER, '[REDACTED]');
  assert.equal(redactSensitiveText(null), '');
  assert.equal(redactSensitiveText(undefined), '');

  const redactionCases = [
    ['Bearer secretToken_1234', /Bearer \[REDACTED\]/],
    ['Basic dXNlcjpwYXNz', /Basic \[REDACTED\]/],
    ['Authorization: tok_abc\nx-api-key: key_xyz', /Authorization: \[REDACTED\][\s\S]*x-api-key: \[REDACTED\]/i],
    ['https://alice:hunter2@api.example.com/v1?api_key=k1&ok=1', /https:\/\/\[REDACTED\]:\[REDACTED\]@api\.example\.com\/v1\?api_key=\[REDACTED\]&ok=1/],
    ['https://example.com/cb%3Faccess_token%3Dtok999%26x=1', /access_token=\[REDACTED\]/],
    ['jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig_123456', /jwt=\[REDACTED\]/],
    ['keys sk-1234567890abcdef AIzaSyDummyKey123456789012 ghp_12345678901234567890 xoxb-123456-abcdef', /^keys \[REDACTED\] \[REDACTED\] \[REDACTED\] \[REDACTED\]$/],
  ];
  for (const [input, pattern] of redactionCases) {
    assert.match(redactSensitiveText(input), pattern);
  }
  assert.equal(redactSensitiveText('a'.repeat(70000)).length, 65536);

  assert.equal(sanitizeDownloadFilename('  ../my:file?.json  '), '_my_file_.json');
  assert.equal(sanitizeDownloadFilename(''), 'export.json');

  // Direct browser-io fallback/error coverage
  const fake = createFakeDom();
  const { doc, win } = fake;
  try {
    const openedUrls = [];
  win.open = (u) => {
    openedUrls.push(u);
  };
  let clipData = null;
  let clipThrow = false;
  win.navigator = {
    clipboard: {
      writeText: async (t) => {
        if (clipThrow) throw new Error('CLIP_ERR');
        clipData = t;
      },
    },
  };
  const revoked = [];
  win.Blob = class FakeBlob {
    constructor(parts, opts) {
      this.parts = parts;
      this.type = opts && opts.type;
    }
  };
  win.URL = {
    createObjectURL: () => 'blob:mock-1',
    revokeObjectURL: (u) => revoked.push(u),
  };

  const bioFallback = createBrowserIo(doc, win);
  assert.equal((await bioFallback.writeClipboardText(123)).reason, 'ERR_INVALID_CLIPBOARD_TEXT');
  assert.equal((await bioFallback.writeClipboardText('a'.repeat(300000))).reason, 'ERR_CLIPBOARD_TEXT_TOO_LARGE');
  assert.equal((await bioFallback.writeClipboardText('hello')).ok, true);
  assert.equal(clipData, 'hello');
  clipThrow = true;
  assert.equal((await bioFallback.writeClipboardText('fail')).reason, 'ERR_CLIPBOARD_WRITE_FAILED');

  assert.equal((await bioFallback.openExternal('not-a-url')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('http://example.com')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('https://user:pass@example.com')).reason, 'ERR_INVALID_EXTERNAL_URL');
  assert.equal((await bioFallback.openExternal('https://example.com/docs')).ok, true);
  assert.deepEqual(openedUrls, ['https://example.com/docs']);

  assert.equal((await bioFallback.exportText({ content: 42 })).reason, 'ERR_INVALID_FILE_CONTENT');
  assert.equal((await bioFallback.exportText({ content: 'x'.repeat(2100000) })).reason, 'ERR_FILE_TOO_LARGE');
  const expOk = await bioFallback.exportText({ filename: 'cfg.json', content: '{"a":1}' });
  assert.equal(expOk.ok, true);
  assert.equal(expOk.filename, 'cfg.json');
  assert.deepEqual(revoked, []);
  const revokeDeadline = Date.now() + 2500;
  while (revoked.length === 0 && Date.now() < revokeDeadline) {
    await new Promise((r) => setTimeout(r, 25));
  }
  assert.deepEqual(revoked, ['blob:mock-1']);

  // importText cancel, oversize, FileReader fallback, file.text(), read error
  const origCreateEl = doc.createElement.bind(doc);
  let nextInputBehavior = 'cancel';
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (tag === 'input') {
      el.click = () => {
        if (nextInputBehavior === 'cancel') {
          el.dispatchEvent({ type: 'cancel' });
        } else if (nextInputBehavior === 'empty') {
          el.files = [];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'big') {
          el.files = [{ name: 'big.json', size: 4096 }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'text-ok') {
          el.files = [{ name: 'good.json', size: 7, text: async () => '{"k":1}' }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'reader-ok') {
          el.files = [{ name: 'reader.txt', size: 4 }];
          el.dispatchEvent({ type: 'change' });
        } else if (nextInputBehavior === 'reader-err') {
          el.files = [{ name: 'err.txt', size: 4 }];
          el.dispatchEvent({ type: 'change' });
        }
      };
    }
    return el;
  };
  win.FileReader = class FakeReader {
    readAsText() {
      if (nextInputBehavior === 'reader-err') {
        this.onerror && this.onerror();
      } else {
        this.result = 'abcd';
        this.onload && this.onload();
      }
    }
  };

  for (const [mode, expectedOk, expectedReason] of [
    ['cancel', false, 'ERR_FILE_IMPORT_CANCELLED'],
    ['empty', false, 'ERR_FILE_IMPORT_CANCELLED'],
    ['big', false, 'ERR_FILE_TOO_LARGE'],
    ['text-ok', true, null],
    ['reader-ok', true, null],
    ['reader-err', false, 'ERR_FILE_READ_FAILED'],
  ]) {
    nextInputBehavior = mode;
    const res = await bioFallback.importText({ maxBytes: 1024 });
    assert.equal(res.ok, expectedOk, `mode=${mode}`);
    assert.equal(res.reason, expectedReason, `mode=${mode}`);
  }

  // hostBridge routing + exportText throw + importText missing FileReader / post-read oversize
  let hbThrow = false;
  const bioHost = createBrowserIo(doc, win, {
    hostBridge: {
      writeClipboardText: async (t) => {
        if (hbThrow) throw new Error('HB_CLIP');
        return { ok: true, len: t.length };
      },
      openExternal: async (u) => {
        if (hbThrow) throw new Error('HB_OPEN');
        return { ok: true, u };
      },
    },
  });
  assert.equal((await bioHost.writeClipboardText('hb')).ok, true);
  assert.equal((await bioHost.openExternal('https://example.com')).ok, true);
  hbThrow = true;
  assert.equal((await bioHost.writeClipboardText('hb')).reason, 'ERR_CLIPBOARD_WRITE_FAILED');
  assert.equal((await bioHost.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');

  win.FileReader = null;
  nextInputBehavior = 'reader-ok';
  assert.equal((await bioFallback.importText()).reason, 'ERR_FILE_READ_FAILED');

  // exportText anchor click throw, openExternal win.open throw, importText post-read UTF-8 limit & unavailable click
  win.open = () => {
    throw new Error('OPEN_THROW');
  };
  assert.equal((await bioFallback.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_FAILED');
  doc.createElement = (tag) => {
    const el = origCreateEl(tag);
    if (tag === 'a') {
      el.click = () => {
        throw new Error('CLICK_THROW');
      };
    } else if (tag === 'input') {
      el.click =
        nextInputBehavior === 'no-click'
          ? null
          : () => {
              el.files = [{ name: 'utf8big.txt', size: 100, text: async () => '한'.repeat(600) }];
              el.dispatchEvent({ type: 'change' });
            };
    }
    return el;
  };
  assert.equal((await bioFallback.exportText({ content: 'ok' })).reason, 'ERR_FILE_EXPORT_FAILED');
  nextInputBehavior = 'utf8-over';
  assert.equal((await bioFallback.importText({ maxBytes: 1024 })).reason, 'ERR_FILE_TOO_LARGE');
  nextInputBehavior = 'no-click';
  assert.equal((await bioFallback.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');

  // Unavailable branches
  const bioNoDom = createBrowserIo(null, {});
  assert.equal((await bioNoDom.writeClipboardText('x')).reason, 'ERR_CLIPBOARD_UNAVAILABLE');
  assert.equal((await bioNoDom.openExternal('https://example.com')).reason, 'ERR_OPEN_EXTERNAL_UNAVAILABLE');
  assert.equal((await bioNoDom.exportText({ content: '{}' })).reason, 'ERR_FILE_EXPORT_UNAVAILABLE');
  assert.equal((await bioNoDom.importText()).reason, 'ERR_FILE_IMPORT_UNAVAILABLE');
  } finally {
    fake.dispose();
  }
});

test('TC-V35-02: storage-v3 compareAndSet/has/getQuota, theme-i18n tokens/createTranslator, service-bus host-only/whenReady/onDidChange, regionObserver', async () => {
  // 1. storage-v3
  const f1 = createFakeDom();
  const f2 = createFakeDom();
  try {
  const { win } = f1;
  const s3 = createStorageV3(win, { storageKeyPrefix: 'test:v35:' });
  const store = s3.createPluginStorage('p1', { maxBytes: 256 });
  assert.equal(await store.has('k1'), false);
  const cas1 = await store.compareAndSet('k1', undefined, { v: 1 });
  assert.equal(cas1, true);
  assert.equal((await store.get('k1')).v, 1);
  assert.equal(await store.has('k1'), true);

  await assert.rejects(() => store.compareAndSet('k1', { v: 999 }, { v: 2 }), /ERR_STORAGE_CONFLICT/);

  const cas2 = await store.compareAndSet('k1', { v: 1 }, { v: 2 });
  assert.equal(cas2, true);
  assert.equal((await store.get('k1')).v, 2);

  await assert.rejects(() => store.compareAndSet('', undefined, 1), /ERR_INVALID_STORAGE_KEY/);

  const quota = await store.getQuota();
  assert.equal(quota.maxBytes, 256);
  assert.equal(quota.keyCount, 1);
  assert.ok(quota.usedBytes > 0 && quota.remainingBytes < 256);

  // 2. theme-i18n new tokens & createTranslator
  const { doc, win: tWin } = f2;
  const ti = createThemeAndI18n(doc, tWin, { initialLocale: 'en', initialTheme: 'dark' });
  const disposers = [];
  const themeH = ti.createThemeHandle((d) => disposers.push(d));
  const tokensCss = themeH.getTokenCss();
  for (const tok of ['--ag-surface-alt:', '--ag-hover-bg:', '--ag-accent-subtle:', '--ag-danger-subtle:', '--ag-success-subtle:', '--ag-warning-subtle:']) {
    assert.ok(tokensCss.includes(tok), `Missing theme token ${tok}`);
  }
  const i18n = ti.createI18nHandle((d) => disposers.push(d));
  assert.equal(i18n.getLanguage(), 'en');
  const t = i18n.createTranslator({
    en: { greet: 'Hello {{name}}', onlyEn: 'English' },
    ko: { greet: '안녕하세요 {{name}}' },
  });
  assert.equal(t('greet', { name: 'AGY' }), 'Hello AGY');
  assert.equal(t('missing.key'), 'missing.key');
  assert.equal(i18n.setLocale('ko'), 'ko');
  assert.equal(i18n.getLanguage(), 'ko');
  assert.equal(t('greet', { name: 'AGY' }), '안녕하세요 AGY');
  assert.equal(t('onlyEn'), 'English');
  for (const d of disposers) d();

  // 3. service-bus host-only + onDidChange + whenReady
  const sb = createServiceBus();
  const events = [];
  const unsub = sb.onDidChange('consumer', 'provider.svc', (ev) => events.push(ev));
  assert.equal(await sb.whenReady('consumer', 'provider.missing', { timeoutMs: 25 }), false);

  const waitPromise = sb.whenReady('consumer', 'provider.svc', { timeoutMs: 500 });
  const h = sb.provide({ pluginId: 'provider', permissions: { services: { provide: [{ name: 'provider.svc', allowedCallers: ['*'] }] } } }, 'provider.svc', { ping: () => 'pong' });
  assert.equal(await waitPromise, true);
  assert.equal(await sb.whenReady('consumer', 'provider.svc', { timeoutMs: 50 }), true);

  // host-only visibility
  sb.provide(
    { pluginId: 'hostp', permissions: { services: { provide: [{ name: 'hostp.svc', allowedCallers: ['*'] }] } } },
    'hostp.svc',
    { info: () => 'secret-host' },
    { visibility: 'host-only' }
  );
  assert.equal(sb.has('other-plugin', 'hostp.svc'), false);
  assert.equal(sb.list('other-plugin').some((s) => s.name === 'hostp.svc'), false);
  assert.equal(sb.getInternalService('hostp.svc').impl.info(), 'secret-host');

  h.dispose();
  unsub();
  assert.equal(events.length, 2);
  assert.equal(events[0].available, true);
  assert.equal(events[1].available, false);

  // service-bus whenReady abort signal & validation guards & disposePlugin listener cleanup
  assert.throws(() => sb.onDidChange('consumer', '', () => {}), /ERR_INVALID_SERVICE_NAME/);
  assert.throws(() => sb.onDidChange('consumer', 'a.b', null), /ERR_INVALID_SERVICE_LISTENER/);
  assert.throws(() => sb.whenReady('consumer', ''), /ERR_INVALID_SERVICE_NAME/);
  const preSigAc = new AbortController();
  preSigAc.abort();
  assert.equal(await sb.whenReady('consumer', 'provider.never', { signal: preSigAc.signal }), false);
  const midSigAc = new AbortController();
  const midWaitP = sb.whenReady('consumer', 'provider.never2', { signal: midSigAc.signal, timeoutMs: 2000 });
  midSigAc.abort();
  assert.equal(await midWaitP, false);
  sb.onDidChange('leaked-consumer', 'provider.topic', () => {});
  sb.disposePlugin('leaked-consumer');

  // 4. region-observer observeMutations
  const target = doc.createElement('div');
  target.setAttribute('data-ro-target', '1');
  const ignoredEl = doc.createElement('div');
  ignoredEl.setAttribute('data-addon-host-no-translate', 'true');
  target.appendChild(ignoredEl);
  doc.body.appendChild(target);

  let fakeMoInstance = null;
  tWin.MutationObserver = class MockMO {
    constructor(cb) {
      this._cb = cb;
      fakeMoInstance = this;
    }
    observe() {}
    takeRecords() {
      return [{ type: 'childList', target: doc.body }];
    }
    disconnect() {
      this.disconnected = true;
    }
    emit(records) {
      this._cb(records);
    }
  };
  const ro = createRegionObserver(doc, tWin);
  const batches = [];
  const obsHandle = ro.observeMutations(
    'p1',
    target,
    (recs) => batches.push(recs),
    { debounceMs: 0, ignoreHostOwned: true }
  );
  fakeMoInstance.emit([{ target: ignoredEl }, { target }]);
  assert.equal(batches.length, 1);
  assert.equal(batches[0].length, 1);
  assert.equal(obsHandle.takeRecords().length, 1);

  obsHandle.pauseWhile(() => {
    fakeMoInstance.emit([{ target }]);
  });
  assert.equal(batches.length, 1);

  // Selector string + debounced timer + ignoreHostOwned: false + pauseWhile(null) + disconnect cancels debounce + no MutationObserver
  const debouncedBatches = [];
  const selHandle = ro.observeMutations('p2', '[data-ro-target="1"]', (recs) => debouncedBatches.push(recs), {
    debounceMs: 10,
    ignoreHostOwned: false,
  });
  assert.equal(selHandle.pauseWhile(null), undefined);
  fakeMoInstance.emit([{ target: ignoredEl }]);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(debouncedBatches.length, 1);

  const cancelHandle = ro.observeMutations('p2', target, (recs) => debouncedBatches.push(recs), { debounceMs: 50 });
  fakeMoInstance.emit([{ target }]);
  cancelHandle.disconnect();
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(debouncedBatches.length, 1);

  ro.observeMutations('p2', null, () => {});
  ro.disposePluginObservers('p1');
  ro.disposePluginObservers('p2');

  const SavedMO = globalThis.MutationObserver;
  globalThis.MutationObserver = undefined;
  try {
    const noMoRo = createRegionObserver(doc, {});
    const noMoH = noMoRo.observeMutations('p3', target, () => {});
    assert.deepEqual(noMoH.takeRecords(), []);
    noMoRo.disposePluginObservers('p3');
  } finally {
    globalThis.MutationObserver = SavedMO;
  }
  } finally {
    f1.dispose();
    f2.dispose();
  }
});

test('TC-V35-03: createTestHost exercises all v3.5.0 AddonContextV3 APIs (Tier-2 schema, surfaces, getLabel, net.canFetch/signal, lifecycle, secrets, host-settings-ui)', async () => {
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
});
