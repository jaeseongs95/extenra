'use strict';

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

module.exports = {
  assert,
  createTestHost,
  REDACTED_MARKER,
  redactSensitiveText,
  sanitizeDownloadFilename,
  createBrowserIo,
  createStorageV3,
  createThemeAndI18n,
  createServiceBus,
  createRegionObserver,
  createHostSettingsUi,
  createSettingsPageCoordinator,
  createSchemaUiController,
  wrapHostBridgePort,
  createStatusItemRegistry,
  createSectionActionRegistry,
  createFakeDom,
  FULL_PERMS_MANIFEST,
  makePeerManifest,
};
