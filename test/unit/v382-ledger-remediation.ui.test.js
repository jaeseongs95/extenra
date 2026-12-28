'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, detectManifestPermissionExpansion, validateSafeExportFilename, validateSafeExportMime } = require('./v382-ledger-remediation.helpers');
veridgerKind('UI');

test('TC-V382-01A: detectManifestPermissionExpansion covers full schema keys (numeric loopback, configBridge scopeId/access, secrets, services, dom, events, storage, ui, uiSlots, isolation)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0087', () => {
  const base = {
    schemaVersion: 3,
    pluginId: 'v3-ext',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    permissions: {
      ui: { toasts: true, overlays: false, canvas: false },
      storage: { maxBytes: 65536, namespace: 'v3-ext' },
      events: { subscribe: ['ev:a'], emit: ['ev:out'] },
      services: { provide: [{ name: 'ext.api', allowedCallers: ['peer-a'] }], consume: ['core.svc'] },
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434], userApprovedHttps: false },
      dom: { documentTransform: false, anchors: ['chat-input'] },
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 65536 }] },
    },
    settingsBridge: { fileName: 'ext.json', writable: false, maxBytes: 65536 },
    uiSlots: [{ slot: 'overlay', slotId: 'ov-1', shadow: true, exclusive: false }],
    isolation: { noTranslate: true, respectsNoTranslate: true },
  };

  assert.equal(detectManifestPermissionExpansion(base, base).expanded, false);

  const expanded = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ui: { toasts: true, overlays: true, canvas: true },
      storage: { maxBytes: 131072, namespace: 'other-ns' },
      secrets: { maxKeys: 64, maxBytes: 65536, allowRead: true },
      events: { subscribe: ['ev:a', 'ev:evil'], emit: ['ev:out', 'ev:leak'] },
      services: {
        provide: [
          { name: 'ext.api', allowedCallers: ['peer-a', '*'] },
          { name: 'ext.new', allowedCallers: [] },
        ],
        consume: ['core.svc', 'host.secretSvc'],
      },
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434, 19384], userApprovedHttps: true },
      dom: { documentTransform: true, anchors: ['chat-input', 'sidebar'] },
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 131072 },
          { scopeId: 'antigravity:other', access: 'ro', maxBytes: 65536 },
        ],
      },
    },
    settingsBridge: { fileName: 'ext.json', writable: false, maxBytes: 131072 },
    uiSlots: [
      { slot: 'overlay', slotId: 'ov-1', shadow: false, exclusive: true },
      { slot: 'document-transform', slotId: 'dt-1', shadow: false },
    ],
    isolation: { noTranslate: false, respectsNoTranslate: false },
  });

  assert.equal(expanded.expanded, true);
  for (const expectedDetail of [
    'net.userApprovedHttps',
    'net.localLoopback:19384',
    'settingsBridge.maxBytes',
    'configBridge.scopeRw:antigravity:mcp-config',
    'configBridge.scopeMaxBytes:antigravity:mcp-config',
    'configBridge.scope:antigravity:other',
    'permissions.secrets',
    'secrets.allowRead',
    'secrets.maxKeys',
    'secrets.maxBytes',
    'services.provide.caller:ext.api:*',
    'services.provide:ext.new',
    'services.consume:host.secretSvc',
    'dom.documentTransform',
    'dom.anchors:sidebar',
    'events.subscribe:ev:evil',
    'events.emit:ev:leak',
    'storage.maxBytes',
    'storage.namespace',
    'permissions.ui.overlays',
    'permissions.ui.canvas',
    'uiSlots.shadowFalse:ov-1',
    'uiSlots.exclusive:ov-1',
    'uiSlots:document-transform:dt-1',
    'uiSlots.document-transform',
    'isolation.noTranslate:false',
    'isolation.respectsNoTranslate:false',
  ]) {
    assert.ok(expanded.details.includes(expectedDetail), `Missing expansion detail: ${expectedDetail}`);
  }
}));

test('TC-V382-02: browser-io export allowlists & Windows reserved checks remain immune to Set.prototype, RegExp.prototype, and String.prototype pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UI-0088', () => {
  const origSetHas = Set.prototype.has;
  const origRegTest = RegExp.prototype.test;
  const origStrReplace = String.prototype.replace;
  try {
    Set.prototype.has = () => true;
    RegExp.prototype.test = () => false;
    String.prototype.replace = function () {
      return 'clean.txt';
    };

    assert.deepEqual(validateSafeExportFilename('pwn.hta'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('payload.svg'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('CON.txt'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('LPT1.json'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportMime('text/html'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' });
    assert.deepEqual(validateSafeExportMime('image/svg+xml'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' });

    assert.equal(validateSafeExportFilename('  report/2026..json  ').ok, true);
    assert.deepEqual(validateSafeExportFilename('notes'), { ok: true, filename: 'notes.txt' });
    assert.deepEqual(validateSafeExportMime('application/json; charset=utf-8'), {
      ok: true,
      mimeType: 'application/json;charset=utf-8',
    });
  } finally {
    Set.prototype.has = origSetHas;
    RegExp.prototype.test = origRegTest;
    String.prototype.replace = origStrReplace;
  }
}));
