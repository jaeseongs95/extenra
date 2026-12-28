'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const {
  compareSemver,
  createManifestValidator,
  validateAddonManifest,
} = require('../../src/core/manifest-validator');

const { detectSlotConflicts } = require('../../src/core/slot-registry');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const KO_TRANSLATOR_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'ko-thought-translator',
  displayName: 'Antigravity Korean Translator',
  version: '2.0.0',
  compatibility: { hostProfile: 'antigravity-desktop', minHostVersion: '1.0.0' },
  capabilities: ['renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
  uiSlots: [{ slot: 'document-transform', slotId: 'ko-translator.native-app', scope: 'native-host-only' }],
  isolation: {
    noTranslate: false,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'ko-thought-translator',
  },
  loadOrder: 20,
};

const STATUSBAR_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'antigravity-statusbar',
  displayName: 'Antigravity Statusbar',
  version: '3.1.0',
  capabilities: ['renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null },
  uiSlots: [{ slot: 'status-bar', slotId: 'antigravity-statusbar.root', exclusive: true }],
  isolation: {
    noTranslate: true,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'antigravity-statusbar',
  },
  loadOrder: 50,
};

const MCP_MANAGER_MANIFEST = {
  schemaVersion: 4,
  pluginId: 'antigravity-mcp-manager',
  displayName: 'Antigravity MCP Manager',
  version: '2.1.0',
  capabilities: ['mainHook', 'renderer'],
  entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' }, mainHookScript: 'scripts/electron-hook.cjs' },
  uiSlots: [{ slot: 'settings-pane', slotId: 'antigravity-mcp-manager.pane', exclusive: false }],
  isolation: {
    noTranslate: true,
    i18nSelfManaged: true,
    respectsNoTranslate: true,
    storageNamespace: 'antigravity-mcp-manager',
    ipcChannelPrefix: 'mcp-manager:',
  },
  loadOrder: 60,
};

module.exports = {
  assert,
  fs,
  os,
  path,
  compareSemver,
  createManifestValidator,
  validateAddonManifest,
  detectSlotConflicts,
  createNodeFileSystemPort,
  KO_TRANSLATOR_MANIFEST,
  STATUSBAR_MANIFEST,
  MCP_MANAGER_MANIFEST,
};
