'use strict';

/**
 * `@extenra/sdk` Entry (v6.0.0 — Zero external npm dependencies).
 *
 * Exports:
 * - `defineAddon(def)`: ergonomic plugin definition wrapper with runtime contract check.
 * - `h(type, props?, children?)`: typed declarative Tier-2 UI tree builder.
 * - `createTestHost(opts?)`: real-kernel Desktop / Remote Web parity test harness.
 */

const { defineAddon, h } = require('./browser');
const { TEST_HARNESS_VERSION, createKernelTestHarness } = require('./test-harness-browser');

function freezePublicEnum(entries) {
  const out = Object.create(null);
  for (const key of Object.keys(entries)) out[key] = entries[key];
  return Object.freeze(out);
}

const TEST_HOST_SURFACE = freezePublicEnum({
  DESKTOP: 'desktop',
  REMOTE_WEB: 'remote-web',
});

const TEST_HOST_ERROR = freezePublicEnum({
  CONFIG_SCOPE_READ_ONLY: 'ERR_CONFIG_SCOPE_READ_ONLY',
  CONFIG_ACTION_NOT_SUPPORTED: 'ERR_CONFIG_ACTION_NOT_SUPPORTED',
  CONFIG_ACTION_FAILED: 'ERR_CONFIG_ACTION_FAILED',
  CONFIG_SCOPE_NOT_FOUND: 'ERR_CONFIG_SCOPE_NOT_FOUND',
  CONFIG_INVALID_JSON: 'ERR_CONFIG_INVALID_JSON',
  CONFIG_MUST_BE_OBJECT: 'ERR_CONFIG_MUST_BE_OBJECT',
  CONFIG_UNSAFE_PROTO_KEY: 'ERR_CONFIG_UNSAFE_PROTO_KEY',
  CONFIG_CAS_CONFLICT: 'ERR_CONFIG_CAS_CONFLICT',
  CONFIG_NO_BACKUPS_AVAILABLE: 'ERR_CONFIG_NO_BACKUPS_AVAILABLE',
  CONFIG_BACKUP_NOT_FOUND: 'ERR_CONFIG_BACKUP_NOT_FOUND',
  INVALID_SERVER_NAME: 'ERR_INVALID_SERVER_NAME',
  HOST_REFRESH_REQUEST_FAILED: 'ERR_HOST_REFRESH_REQUEST_FAILED',
  SETTINGS_INVALID_JSON: 'ERR_SETTINGS_INVALID_JSON',
  SETTINGS_MUST_BE_OBJECT: 'ERR_SETTINGS_MUST_BE_OBJECT',
  SETTINGS_PLAINTEXT_SECRET_FORBIDDEN: 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN',
  SECRETS_NOT_DECLARED: 'ERR_SECRETS_NOT_DECLARED',
  SECRETS_MAX_KEYS_EXCEEDED: 'ERR_SECRETS_MAX_KEYS_EXCEEDED',
  SECRETS_QUOTA_EXCEEDED: 'ERR_SECRETS_QUOTA_EXCEEDED',
  SECRETS_READ_NOT_ALLOWED: 'ERR_SECRETS_READ_NOT_ALLOWED',
  TEST_HOST_NET_HANDLER_NOT_CONFIGURED: 'ERR_TEST_HOST_NET_HANDLER_NOT_CONFIGURED',
  REMOTE_HOST_NOT_CONNECTED: 'ERR_REMOTE_HOST_NOT_CONNECTED',
  PORT_LEASE_NOT_FOUND: 'ERR_PORT_LEASE_NOT_FOUND',
  PORT_MUTATION_DESKTOP_ONLY: 'ERR_PORT_MUTATION_DESKTOP_ONLY',
  PORT_ALLOC_TRUSTED_REQUIRED: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED',
  ALREADY_UP_TO_DATE: 'ERR_ALREADY_UP_TO_DATE',
  UPDATE_CHECK_FAILED: 'ERR_UPDATE_CHECK_FAILED',
  STAGE_HANDLE_FAILED: 'ERR_STAGE_HANDLE_FAILED',
  PLUGIN_EXEC: 'ERR_PLUGIN_EXEC',
  AMBIGUOUS_MANIFEST: 'ERR_AMBIGUOUS_MANIFEST',
  MANIFEST_FILE_NOT_FOUND: 'ERR_MANIFEST_FILE_NOT_FOUND',
  MANIFEST_SCHEMA_INVALID: 'ERR_MANIFEST_SCHEMA_INVALID',
  MISSING_RENDERER_ENTRY: 'ERR_MISSING_RENDERER_ENTRY',
  INVALID_MANIFEST_PATH: 'ERR_INVALID_MANIFEST_PATH',
});

/**
 * Creates a real-kernel Desktop/Remote Web parity test host (lazily loaded so browser bundlers
 * resolving `@extenra/sdk` do not pull Node-only test host modules).
 *
 * @param {import('../index').TestHostOptions} [opts]
 * @returns {import('../index').TestHostHandle}
 */
function createTestHost(opts) {
  return require('./test-host').createTestHost(opts);
}

module.exports = {
  defineAddon,
  h,
  createTestHost,
  createKernelTestHarness,
  TEST_HARNESS_VERSION,
  TEST_HOST_SURFACE,
  TEST_HOST_ERROR,
};
