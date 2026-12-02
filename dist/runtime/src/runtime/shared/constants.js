'use strict';

/**
 * Shared v2.0.0 runtime constants (zero external dependencies).
 * NOTE: preload-bridge.js is built as a single self-contained file by scripts/build-runtime.js
 * and inlines these IPC names so it has ZERO relative requires under `sandbox: true`.
 */

const ISOLATED_WORLD_ID = 998;
const MAIN_INIT_SYMBOL = Symbol.for('antigravity.addonHost.v2.mainInitialized');
const PRELOAD_SCRIPT_ID = 'antigravity-addon-host-v2-preload';
const BOOTSTRAP_GLOBAL_NAME = '__addonHostBootstrap';
const BOOKMARKLET_MAX_RUNNABLE_CHARS = 65536;

const IPC_CHANNELS = Object.freeze({
  VERIFY_FRAME: 'addon-host:v2:verify-frame',
  CLAIM_NONCE: 'addon-host:v2:claim-nonce',
  PORTAL_CLAIM: 'addon-host:v2:portal-claim',
  SAVE_SETTINGS: 'addon-host:v2:save-settings',
  CONFIG_READ: 'addon-host:v2:config-read',
  CONFIG_WRITE: 'addon-host:v2:config-write',
  CONFIG_REFRESH: 'addon-host:v2:config-refresh',
  CONFIG_ACTION: 'addon-host:v2:config-action',
  CONFIG_LIST_BACKUPS: 'addon-host:v3:config-list-backups',
  CONFIG_RESTORE_BACKUP: 'addon-host:v3:config-restore-backup',
  HOST_ADMIN_STATE: 'addon-host:v2:host-admin-state',
  HOST_ADMIN_SET_REMOTE_PREF: 'addon-host:v2:host-admin-set-remote-pref',
  HOST_ADMIN_SET_HOST_LOCALE: 'addon-host:v3:host-admin-set-host-locale',
  HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE: 'addon-host:v3:host-admin-configure-remote-bridge',
  HOST_ADMIN_ROTATE_REMOTE_TOKEN: 'addon-host:v3:host-admin-rotate-remote-token',
  HOST_ADMIN_COPY_REMOTE_PAIRING_CODE: 'addon-host:v3:host-admin-copy-remote-pairing-code',
  HOST_ADMIN_COPY_REMOTE_BUNDLE_URL: 'addon-host:v3:host-admin-copy-remote-bundle-url',
  HOST_ADMIN_REBUILD_REMOTE_BUNDLE: 'addon-host:v3:host-admin-rebuild-remote-bundle',
  HOST_ADMIN_APPROVE_ADDON: 'addon-host:v3:host-admin-approve-addon',
  HOST_ADMIN_REVOKE_ADDON: 'addon-host:v3:host-admin-revoke-addon',
  HOST_ADMIN_INSTALL_GITHUB: 'addon-host:v3:host-admin-install-github',
  HOST_ADMIN_CHECK_UPDATES: 'addon-host:v3:host-admin-check-updates',
  HOST_ADMIN_APPLY_HOST_UPDATE: 'addon-host:v3:host-admin-apply-host-update',
  HOST_ADMIN_APPLY_PLUGIN_UPDATE: 'addon-host:v3:host-admin-apply-plugin-update',
  HOST_ADMIN_BIND_PLUGIN_SOURCE: 'addon-host:v3:host-admin-bind-plugin-source',
  HOST_ADMIN_UPDATE_TRUSTED_SOURCES: 'addon-host:v3:host-admin-update-trusted-sources',
  PLUGIN_UPDATES_STATUS: 'addon-host:v3:plugin-updates-status',
  PLUGIN_UPDATES_CHECK: 'addon-host:v3:plugin-updates-check',
  PLUGIN_UPDATES_REQUEST: 'addon-host:v3:plugin-updates-request',
  NET_FETCH: 'addon-host:v3:net-fetch',
  NET_FETCH_ABORT: 'addon-host:v3:net-fetch-abort',
  NET_PORT_RESOLVE: 'addon-host:v3:net-port-resolve',
  NET_PORT_ALLOCATE: 'addon-host:v3:net-port-allocate',
  NET_PORT_RELEASE: 'addon-host:v3:net-port-release',
  NET_PORT_LIST: 'addon-host:v3:net-port-list',
  CLIPBOARD_WRITE: 'addon-host:v3:clipboard-write',
  OPEN_EXTERNAL: 'addon-host:v3:open-external',
  SECRETS_SET: 'addon-host:v3:secrets-set',
  SECRETS_GET: 'addon-host:v3:secrets-get',
  SECRETS_HAS: 'addon-host:v3:secrets-has',
  SECRETS_DELETE: 'addon-host:v3:secrets-delete',
  SECRETS_LIST: 'addon-host:v3:secrets-list',
  STORAGE_READ: 'addon-host:v3:storage-read',
  STORAGE_WRITE: 'addon-host:v3:storage-write',
  REPORT_ERROR: 'addon-host:v2:report-error',
  PING: 'addon-host:v2:ping',
});

const LIFECYCLE_STATES = Object.freeze({
  PENDING: 'PENDING',
  ACTIVATING: 'ACTIVATING',
  ACTIVE: 'ACTIVE',
  FAILED: 'FAILED',
  DISPOSING: 'DISPOSING',
  DISPOSED: 'DISPOSED',
});

module.exports = {
  ISOLATED_WORLD_ID,
  MAIN_INIT_SYMBOL,
  PRELOAD_SCRIPT_ID,
  BOOTSTRAP_GLOBAL_NAME,
  BOOKMARKLET_MAX_RUNNABLE_CHARS,
  IPC_CHANNELS,
  LIFECYCLE_STATES,
};
