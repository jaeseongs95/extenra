'use strict';

const assert = require('node:assert/strict');

const { ALLOWED_UI_NODE_TYPES, validateUiTree } = require('../../src/core/ui-schema-validator');

const { createSchemaUiController } = require('../../src/runtime/renderer/ui-schema-renderer');

const { createThemeAndI18n, HOST_LOCALE_STORAGE_KEY } = require('../../src/runtime/renderer/theme-i18n');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { createSectionActionRegistry } = require('../../src/runtime/renderer/section-action-registry');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { ANTIGRAVITY_REMOTE_WEB_PROFILE, toBrowserRemoteWebProfile } = require('../../src/profiles/antigravity-remote-web');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { createTestHost } = require('../../packages/sdk');

module.exports = {
  assert,
  ALLOWED_UI_NODE_TYPES,
  validateUiTree,
  createSchemaUiController,
  createThemeAndI18n,
  HOST_LOCALE_STORAGE_KEY,
  createHostSettingsUi,
  createRendererKernel,
  createSectionActionRegistry,
  bootRemoteWebHost,
  ANTIGRAVITY_HOST_PROFILE,
  ANTIGRAVITY_REMOTE_WEB_PROFILE,
  toBrowserRemoteWebProfile,
  buildHostLoaderScriptSource,
  createTestHost,
};
