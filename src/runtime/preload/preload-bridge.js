'use strict';

/**
 * Self-contained Electron sandboxed Preload Bridge (Document-Generation Single-Claim).
 *
 * STRICT INVARIANTS (enforced by scripts/build-runtime.js acorn AST gate):
 * - ZERO relative requires (`./`, `../`) and ZERO Node.js built-in imports.
 * - ONLY `require('electron')` (`contextBridge`, `ipcRenderer`) is allowed so
 *   this script works cleanly under Electron 20+ default `sandbox: true`.
 * - Top guard: `if (!process.isMainFrame || !process.contextIsolated) return;`
 * - Exposes ONLY a single-claim `claim(nonce)` bootstrap in isolated World 998.
 * - ZERO globals exposed on Page World 0.
 */

const { contextBridge, ipcRenderer } = require('electron');

if (!process.isMainFrame || !process.contextIsolated) {
  return;
}

const ISOLATED_WORLD_ID = 998;
const BOOTSTRAP_GLOBAL_NAME = '__addonHostBootstrap';
const IPC_VERIFY_FRAME = 'addon-host:v2:verify-frame';
const IPC_CLAIM_NONCE = 'addon-host:v2:claim-nonce';
const IPC_PORTAL_CLAIM = 'addon-host:v2:portal-claim';
const IPC_SAVE_SETTINGS = 'addon-host:v2:save-settings';
const IPC_CONFIG_READ = 'addon-host:v2:config-read';
const IPC_CONFIG_WRITE = 'addon-host:v2:config-write';
const IPC_CONFIG_REFRESH = 'addon-host:v2:config-refresh';
const IPC_CONFIG_ACTION = 'addon-host:v2:config-action';
const IPC_CONFIG_LIST_BACKUPS = 'addon-host:v3:config-list-backups';
const IPC_CONFIG_RESTORE_BACKUP = 'addon-host:v3:config-restore-backup';
const IPC_HOST_ADMIN_STATE = 'addon-host:v2:host-admin-state';
const IPC_HOST_ADMIN_SET_REMOTE_PREF = 'addon-host:v2:host-admin-set-remote-pref';
const IPC_HOST_ADMIN_SET_HOST_LOCALE = 'addon-host:v3:host-admin-set-host-locale';
const IPC_HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE = 'addon-host:v3:host-admin-configure-remote-bridge';
const IPC_HOST_ADMIN_ROTATE_REMOTE_TOKEN = 'addon-host:v3:host-admin-rotate-remote-token';
const IPC_HOST_ADMIN_COPY_REMOTE_PAIRING_CODE = 'addon-host:v3:host-admin-copy-remote-pairing-code';
const IPC_HOST_ADMIN_COPY_REMOTE_BUNDLE_URL = 'addon-host:v3:host-admin-copy-remote-bundle-url';
const IPC_HOST_ADMIN_REBUILD_REMOTE_BUNDLE = 'addon-host:v3:host-admin-rebuild-remote-bundle';
const IPC_HOST_ADMIN_APPROVE_ADDON = 'addon-host:v3:host-admin-approve-addon';
const IPC_HOST_ADMIN_REVOKE_ADDON = 'addon-host:v3:host-admin-revoke-addon';
const IPC_HOST_ADMIN_INSTALL_GITHUB = 'addon-host:v3:host-admin-install-github';
const IPC_HOST_ADMIN_CHECK_UPDATES = 'addon-host:v3:host-admin-check-updates';
const IPC_HOST_ADMIN_APPLY_HOST_UPDATE = 'addon-host:v3:host-admin-apply-host-update';
const IPC_HOST_ADMIN_APPLY_PLUGIN_UPDATE = 'addon-host:v3:host-admin-apply-plugin-update';
const IPC_HOST_ADMIN_BIND_PLUGIN_SOURCE = 'addon-host:v3:host-admin-bind-plugin-source';
const IPC_HOST_ADMIN_UPDATE_TRUSTED_SOURCES = 'addon-host:v3:host-admin-update-trusted-sources';
const IPC_PLUGIN_UPDATES_STATUS = 'addon-host:v3:plugin-updates-status';
const IPC_PLUGIN_UPDATES_CHECK = 'addon-host:v3:plugin-updates-check';
const IPC_PLUGIN_UPDATES_REQUEST = 'addon-host:v3:plugin-updates-request';
const IPC_NET_FETCH = 'addon-host:v3:net-fetch';
const IPC_NET_FETCH_ABORT = 'addon-host:v3:net-fetch-abort';
const IPC_NET_PORT_RESOLVE = 'addon-host:v3:net-port-resolve';
const IPC_NET_PORT_ALLOCATE = 'addon-host:v3:net-port-allocate';
const IPC_NET_PORT_RELEASE = 'addon-host:v3:net-port-release';
const IPC_NET_PORT_LIST = 'addon-host:v3:net-port-list';
const IPC_CLIPBOARD_WRITE = 'addon-host:v3:clipboard-write';
const IPC_OPEN_EXTERNAL = 'addon-host:v3:open-external';
const IPC_SECRETS_SET = 'addon-host:v3:secrets-set';
const IPC_SECRETS_GET = 'addon-host:v3:secrets-get';
const IPC_SECRETS_HAS = 'addon-host:v3:secrets-has';
const IPC_SECRETS_DELETE = 'addon-host:v3:secrets-delete';
const IPC_SECRETS_LIST = 'addon-host:v3:secrets-list';
const IPC_STORAGE_READ = 'addon-host:v3:storage-read';
const IPC_STORAGE_WRITE = 'addon-host:v3:storage-write';
const IPC_REPORT_ERROR = 'addon-host:v2:report-error';
const IPC_PING = 'addon-host:v2:ping';

let frameDecision = null;
try {
  // Never pass renderer-supplied origin; Main inspects ev.sender & ev.senderFrame directly.
  frameDecision = ipcRenderer.sendSync(IPC_VERIFY_FRAME);
} catch (_err) {
  return;
}

if (!frameDecision || frameDecision.ok !== true) {
  return;
}

const targetWorldId =
  Number.isInteger(frameDecision.worldId) && frameDecision.worldId > 0 && frameDecision.worldId !== 999
    ? frameDecision.worldId
    : ISOLATED_WORLD_ID;

let claimed = false;

try {
  contextBridge.exposeInIsolatedWorld(targetWorldId, BOOTSTRAP_GLOBAL_NAME, {
    claim(nonce) {
      if (claimed) {
        throw new Error('ERR_BRIDGE_ALREADY_CLAIMED');
      }
      if (typeof nonce !== 'string' || nonce.length < 16) {
        throw new Error('ERR_INVALID_CLAIM_NONCE');
      }
      const res = ipcRenderer.sendSync(IPC_CLAIM_NONCE, nonce);
      if (!res || res.ok !== true) {
        throw new Error(res && res.reason ? String(res.reason) : 'ERR_CLAIM_NONCE_REJECTED');
      }
      claimed = true;
      const docGenId = Number(res.docGenId) || 0;
      return Object.freeze({
        docGenId,
        setPortalClaim(claimId, active) {
          return ipcRenderer.invoke(IPC_PORTAL_CLAIM, {
            docGenId,
            claimId: String(claimId || ''),
            active: Boolean(active),
          });
        },
        saveSettings(pluginId, rawJson) {
          return ipcRenderer.invoke(IPC_SAVE_SETTINGS, {
            docGenId,
            pluginId: String(pluginId || ''),
            rawJson: typeof rawJson === 'string' ? rawJson : '',
          });
        },
        readConfigScope(pluginId, scopeId) {
          return ipcRenderer.invoke(IPC_CONFIG_READ, {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
          });
        },
        writeConfigScope(pluginId, scopeId, rawJson, opts) {
          const hasExpected =
            opts && typeof opts === 'object' && Object.hasOwn(opts, 'expectedSha256');
          const payload = {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
            rawJson: typeof rawJson === 'string' ? rawJson : '',
          };
          if (hasExpected) {
            payload.expectedSha256 = opts.expectedSha256;
          }
          return ipcRenderer.invoke(IPC_CONFIG_WRITE, payload);
        },
        refreshConfigScope(pluginId, scopeId) {
          return ipcRenderer.invoke(IPC_CONFIG_REFRESH, {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
          });
        },
        invokeConfigAction(pluginId, scopeId, actionId, actionPayload) {
          return ipcRenderer.invoke(IPC_CONFIG_ACTION, {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
            actionId: String(actionId || ''),
            payload: actionPayload && typeof actionPayload === 'object' ? actionPayload : {},
          });
        },
        listConfigBackups(pluginId, scopeId) {
          return ipcRenderer.invoke(IPC_CONFIG_LIST_BACKUPS, {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
          });
        },
        restoreConfigBackup(pluginId, scopeId, opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = {
            docGenId,
            pluginId: String(pluginId || ''),
            scopeId: String(scopeId || ''),
          };
          if (typeof safeOpts.backupFileName === 'string' && safeOpts.backupFileName) {
            payload.backupFileName = safeOpts.backupFileName;
          }
          if (Object.hasOwn(safeOpts, 'expectedSha256') && safeOpts.expectedSha256 !== undefined) {
            payload.expectedSha256 = safeOpts.expectedSha256;
          }
          return ipcRenderer.invoke(IPC_CONFIG_RESTORE_BACKUP, payload);
        },
        getHostAdminState() {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_STATE, { docGenId });
        },
        setRemoteAddonPreference(pluginId, enabled) {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_SET_REMOTE_PREF, {
            docGenId,
            pluginId: String(pluginId || ''),
            enabled: Boolean(enabled),
          });
        },
        setHostLocale(locale) {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_SET_HOST_LOCALE, {
            docGenId,
            locale: String(locale || ''),
          });
        },
        configureRemoteBridge(patch) {
          const safePatch = patch && typeof patch === 'object' ? patch : {};
          return ipcRenderer.invoke(IPC_HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE, {
            docGenId,
            patch: safePatch,
          });
        },
        rotateRemoteBridgeToken() {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_ROTATE_REMOTE_TOKEN, { docGenId });
        },
        copyRemotePairingCode() {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_COPY_REMOTE_PAIRING_CODE, { docGenId });
        },
        copyRemoteBundleUpdateUrl() {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_COPY_REMOTE_BUNDLE_URL, { docGenId });
        },
        rebuildRemoteBundle() {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_REBUILD_REMOTE_BUNDLE, { docGenId });
        },
        approveAddonTrust(pluginId, opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = {
            docGenId,
            pluginId: String(pluginId || ''),
          };
          if (typeof safeOpts.expectedRendererBundleSha256 === 'string' && safeOpts.expectedRendererBundleSha256) {
            payload.expectedRendererBundleSha256 = safeOpts.expectedRendererBundleSha256;
          }
          if (typeof safeOpts.expectedMainHookBundleSha256 === 'string' && safeOpts.expectedMainHookBundleSha256) {
            payload.expectedMainHookBundleSha256 = safeOpts.expectedMainHookBundleSha256;
          }
          return ipcRenderer.invoke(IPC_HOST_ADMIN_APPROVE_ADDON, payload);
        },
        revokeAddonTrust(pluginId) {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_REVOKE_ADDON, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        installAddonFromGitHub(repoUrl, opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = {
            docGenId,
            repoUrl: String(repoUrl || ''),
          };
          if (typeof safeOpts.ref === 'string' && safeOpts.ref) {
            payload.ref = safeOpts.ref;
          }
          return ipcRenderer.invoke(IPC_HOST_ADMIN_INSTALL_GITHUB, payload);
        },
        checkHostUpdates(opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = { docGenId };
          if (typeof safeOpts.target === 'string' && safeOpts.target) payload.target = safeOpts.target;
          if (typeof safeOpts.pluginId === 'string' && safeOpts.pluginId) payload.pluginId = safeOpts.pluginId;
          return ipcRenderer.invoke(IPC_HOST_ADMIN_CHECK_UPDATES, payload);
        },
        applyHostUpdate(opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = { docGenId };
          if (typeof safeOpts.ref === 'string' && safeOpts.ref) payload.ref = safeOpts.ref;
          return ipcRenderer.invoke(IPC_HOST_ADMIN_APPLY_HOST_UPDATE, payload);
        },
        applyPluginUpdate(pluginId, opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          const payload = {
            docGenId,
            pluginId: String(pluginId || ''),
          };
          if (typeof safeOpts.ref === 'string' && safeOpts.ref) payload.ref = safeOpts.ref;
          return ipcRenderer.invoke(IPC_HOST_ADMIN_APPLY_PLUGIN_UPDATE, payload);
        },
        bindPluginUpdateSource(pluginId, repoUrl) {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_BIND_PLUGIN_SOURCE, {
            docGenId,
            pluginId: String(pluginId || ''),
            repoUrl: String(repoUrl || ''),
          });
        },
        updateTrustedSources(patch) {
          return ipcRenderer.invoke(IPC_HOST_ADMIN_UPDATE_TRUSTED_SOURCES, {
            docGenId,
            patch: patch && typeof patch === 'object' ? patch : {},
          });
        },
        getPluginUpdateStatus(pluginId) {
          return ipcRenderer.invoke(IPC_PLUGIN_UPDATES_STATUS, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        checkPluginUpdate(pluginId) {
          return ipcRenderer.invoke(IPC_PLUGIN_UPDATES_CHECK, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        requestPluginUpdate(pluginId) {
          return ipcRenderer.invoke(IPC_PLUGIN_UPDATES_REQUEST, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        netFetch(pluginId, url, init) {
          const safeInit = init && typeof init === 'object' ? init : {};
          const payload = {
            docGenId,
            pluginId: String(pluginId || ''),
            url: String(url || ''),
            method: typeof safeInit.method === 'string' ? safeInit.method : 'GET',
            headers: safeInit.headers && typeof safeInit.headers === 'object' ? safeInit.headers : {},
            body: typeof safeInit.body === 'string' ? safeInit.body : null,
            timeoutMs: Number.isFinite(Number(safeInit.timeoutMs)) ? Number(safeInit.timeoutMs) : undefined,
          };
          if (typeof safeInit.requestId === 'string' && safeInit.requestId) {
            payload.requestId = safeInit.requestId;
          }
          if (safeInit.secretHeaders && typeof safeInit.secretHeaders === 'object' && !Array.isArray(safeInit.secretHeaders)) {
            payload.secretHeaders = safeInit.secretHeaders;
          }
          return ipcRenderer.invoke(IPC_NET_FETCH, payload);
        },
        abortNetFetch(requestId, pluginId) {
          const payload = {
            docGenId,
            requestId: String(requestId || ''),
          };
          if (typeof pluginId === 'string' && pluginId) {
            payload.pluginId = pluginId;
          }
          return ipcRenderer.invoke(IPC_NET_FETCH_ABORT, payload);
        },
        resolveNetPort(pluginId, target) {
          return ipcRenderer.invoke(IPC_NET_PORT_RESOLVE, {
            docGenId,
            pluginId: String(pluginId || ''),
            target: String(target || ''),
          });
        },
        allocateNetPort(pluginId, target, opts) {
          const safeOpts = opts && typeof opts === 'object' ? opts : {};
          return ipcRenderer.invoke(IPC_NET_PORT_ALLOCATE, {
            docGenId,
            pluginId: String(pluginId || ''),
            target: String(target || ''),
            forceRotate: Boolean(safeOpts.forceRotate),
          });
        },
        releaseNetPort(pluginId, target) {
          return ipcRenderer.invoke(IPC_NET_PORT_RELEASE, {
            docGenId,
            pluginId: String(pluginId || ''),
            target: String(target || ''),
          });
        },
        listNetPorts(pluginId) {
          return ipcRenderer.invoke(IPC_NET_PORT_LIST, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        writeClipboardText(text) {
          return ipcRenderer.invoke(IPC_CLIPBOARD_WRITE, {
            docGenId,
            text: typeof text === 'string' ? text : String(text || ''),
          });
        },
        openExternal(url) {
          return ipcRenderer.invoke(IPC_OPEN_EXTERNAL, {
            docGenId,
            url: String(url || ''),
          });
        },
        secretsSet(pluginId, key, value) {
          return ipcRenderer.invoke(IPC_SECRETS_SET, {
            docGenId,
            pluginId: String(pluginId || ''),
            key: String(key || ''),
            value: typeof value === 'string' ? value : '',
          });
        },
        secretsGet(pluginId, key) {
          return ipcRenderer.invoke(IPC_SECRETS_GET, {
            docGenId,
            pluginId: String(pluginId || ''),
            key: String(key || ''),
          });
        },
        secretsHas(pluginId, key) {
          return ipcRenderer.invoke(IPC_SECRETS_HAS, {
            docGenId,
            pluginId: String(pluginId || ''),
            key: String(key || ''),
          });
        },
        secretsDelete(pluginId, key) {
          return ipcRenderer.invoke(IPC_SECRETS_DELETE, {
            docGenId,
            pluginId: String(pluginId || ''),
            key: String(key || ''),
          });
        },
        secretsList(pluginId) {
          return ipcRenderer.invoke(IPC_SECRETS_LIST, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        readPluginStorage(pluginId) {
          return ipcRenderer.invoke(IPC_STORAGE_READ, {
            docGenId,
            pluginId: String(pluginId || ''),
          });
        },
        writePluginStorage(pluginId, rawJson) {
          return ipcRenderer.invoke(IPC_STORAGE_WRITE, {
            docGenId,
            pluginId: String(pluginId || ''),
            rawJson: typeof rawJson === 'string' ? rawJson : '',
          });
        },
        reportError(pluginId, detail) {
          try {
            ipcRenderer.send(IPC_REPORT_ERROR, {
              docGenId,
              pluginId: String(pluginId || ''),
              detail: String(detail || ''),
            });
          } catch (reportErr) {
            if (typeof console !== 'undefined' && typeof console.warn === 'function') {
              console.warn('[extenra-preload] reportError IPC failed:', reportErr && reportErr.message ? reportErr.message : String(reportErr));
            }
          }
        },
        ping() {
          return ipcRenderer.invoke(IPC_PING, { docGenId });
        },
      });
    },
  });
} catch (exposeErr) {
  // Fail-open: never crash host renderer preload if isolated world exposure fails, but emit warning diagnostics.
  if (typeof console !== 'undefined' && typeof console.warn === 'function') {
    console.warn('[extenra-preload] isolated world bridge exposure failed:', exposeErr && exposeErr.message ? exposeErr.message : String(exposeErr));
  }
}
