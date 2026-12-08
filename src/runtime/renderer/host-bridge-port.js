'use strict';

/**
 * Renderer-side HostBridgePort contract (v2.3.0 — DIP / LSP / ISP).
 *
 * Unifies the transport boundary between the shared renderer `kernel.js` and
 * host-specific bridge implementations:
 * - Desktop Electron: `preload-bridge.js` (`window.__addonHostBootstrap.claim(nonce)`)
 * - Remote Web: `src/adapters/remote-web/*` (injected via `kernel.boot({ hostBridge })`
 *   or `window.__addonHostBootstrap.claim(nonce)`)
 *
 * Uses captured primordials to remain immune to shared-world prototype tampering (I4).
 */

const _Error = Error;
const _Number = Number;
const _ObjectFreeze = Object.freeze;
const _ReflectApply = Reflect.apply;

const HOST_BRIDGE_PORT_REQUIRED_METHODS = _ObjectFreeze([
  'setPortalClaim',
  'saveSettings',
  'reportError',
  'ping',
]);

const HOST_BRIDGE_PORT_OPTIONAL_METHODS = _ObjectFreeze([
  'readConfigScope',
  'writeConfigScope',
  'refreshConfigScope',
  'invokeConfigAction',
  'listConfigBackups',
  'restoreConfigBackup',
  'getHostAdminState',
  'setRemoteAddonPreference',
  'setHostLocale',
  'configureRemoteBridge',
  'rotateRemoteBridgeToken',
  'copyRemotePairingCode',
  'copyRemoteBundleUpdateUrl',
  'rebuildRemoteBundle',
  'approveAddonTrust',
  'revokeAddonTrust',
  'installAddonFromGitHub',
  'checkHostUpdates',
  'applyHostUpdate',
  'applyPluginUpdate',
  'bindPluginUpdateSource',
  'updateTrustedSources',
  'getPluginUpdateStatus',
  'checkPluginUpdate',
  'requestPluginUpdate',
  'getRemoteBridgeStatus',
  'netFetch',
  'abortNetFetch',
  'resolveNetPort',
  'allocateNetPort',
  'releaseNetPort',
  'listNetPorts',
  'writeClipboardText',
  'openExternal',
  'secretsSet',
  'secretsGet',
  'secretsHas',
  'secretsDelete',
  'secretsList',
  'readPluginStorage',
  'writePluginStorage',
  'getStoragePersistenceMode',
]);

function isValidHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    if (typeof candidate[HOST_BRIDGE_PORT_REQUIRED_METHODS[i]] !== 'function') {
      return false;
    }
  }
  return true;
}

function wrapHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new _Error('ERR_INVALID_HOST_BRIDGE_PORT');
  }
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    const name = HOST_BRIDGE_PORT_REQUIRED_METHODS[i];
    if (typeof candidate[name] !== 'function') {
      throw new _Error(`ERR_HOST_BRIDGE_PORT_MISSING_METHOD:${name}`);
    }
  }

  const docGenId = _Number(candidate.docGenId) || 0;
  const profileId = typeof candidate.profileId === 'string' && candidate.profileId ? candidate.profileId : null;
  const fnSetPortalClaim = candidate.setPortalClaim;
  const fnSaveSettings = candidate.saveSettings;
  const fnReportError = candidate.reportError;
  const fnPing = candidate.ping;
  const fnReadConfigScope = typeof candidate.readConfigScope === 'function' ? candidate.readConfigScope : null;
  const fnWriteConfigScope = typeof candidate.writeConfigScope === 'function' ? candidate.writeConfigScope : null;
  const fnRefreshConfigScope = typeof candidate.refreshConfigScope === 'function' ? candidate.refreshConfigScope : null;
  const fnInvokeConfigAction = typeof candidate.invokeConfigAction === 'function' ? candidate.invokeConfigAction : null;
  const fnListConfigBackups = typeof candidate.listConfigBackups === 'function' ? candidate.listConfigBackups : null;
  const fnRestoreConfigBackup = typeof candidate.restoreConfigBackup === 'function' ? candidate.restoreConfigBackup : null;
  const fnGetHostAdminState = typeof candidate.getHostAdminState === 'function' ? candidate.getHostAdminState : null;
  const fnSetRemoteAddonPreference =
    typeof candidate.setRemoteAddonPreference === 'function' ? candidate.setRemoteAddonPreference : null;
  const fnSetHostLocale = typeof candidate.setHostLocale === 'function' ? candidate.setHostLocale : null;
  const fnConfigureRemoteBridge =
    typeof candidate.configureRemoteBridge === 'function' ? candidate.configureRemoteBridge : null;
  const fnRotateRemoteBridgeToken =
    typeof candidate.rotateRemoteBridgeToken === 'function' ? candidate.rotateRemoteBridgeToken : null;
  const fnCopyRemotePairingCode =
    typeof candidate.copyRemotePairingCode === 'function' ? candidate.copyRemotePairingCode : null;
  const fnCopyRemoteBundleUpdateUrl =
    typeof candidate.copyRemoteBundleUpdateUrl === 'function' ? candidate.copyRemoteBundleUpdateUrl : null;
  const fnRebuildRemoteBundle =
    typeof candidate.rebuildRemoteBundle === 'function' ? candidate.rebuildRemoteBundle : null;
  const fnApproveAddonTrust =
    typeof candidate.approveAddonTrust === 'function' ? candidate.approveAddonTrust : null;
  const fnRevokeAddonTrust =
    typeof candidate.revokeAddonTrust === 'function' ? candidate.revokeAddonTrust : null;
  const fnInstallAddonFromGitHub =
    typeof candidate.installAddonFromGitHub === 'function' ? candidate.installAddonFromGitHub : null;
  const fnCheckHostUpdates =
    typeof candidate.checkHostUpdates === 'function' ? candidate.checkHostUpdates : null;
  const fnApplyHostUpdate =
    typeof candidate.applyHostUpdate === 'function' ? candidate.applyHostUpdate : null;
  const fnApplyPluginUpdate =
    typeof candidate.applyPluginUpdate === 'function' ? candidate.applyPluginUpdate : null;
  const fnBindPluginUpdateSource =
    typeof candidate.bindPluginUpdateSource === 'function' ? candidate.bindPluginUpdateSource : null;
  const fnUpdateTrustedSources =
    typeof candidate.updateTrustedSources === 'function' ? candidate.updateTrustedSources : null;
  const fnGetPluginUpdateStatus =
    typeof candidate.getPluginUpdateStatus === 'function' ? candidate.getPluginUpdateStatus : null;
  const fnCheckPluginUpdate =
    typeof candidate.checkPluginUpdate === 'function' ? candidate.checkPluginUpdate : null;
  const fnRequestPluginUpdate =
    typeof candidate.requestPluginUpdate === 'function' ? candidate.requestPluginUpdate : null;
  const fnGetRemoteBridgeStatus =
    typeof candidate.getRemoteBridgeStatus === 'function' ? candidate.getRemoteBridgeStatus : null;
  const fnNetFetch = typeof candidate.netFetch === 'function' ? candidate.netFetch : null;
  const fnAbortNetFetch = typeof candidate.abortNetFetch === 'function' ? candidate.abortNetFetch : null;
  const fnResolveNetPort = typeof candidate.resolveNetPort === 'function' ? candidate.resolveNetPort : null;
  const fnAllocateNetPort = typeof candidate.allocateNetPort === 'function' ? candidate.allocateNetPort : null;
  const fnReleaseNetPort = typeof candidate.releaseNetPort === 'function' ? candidate.releaseNetPort : null;
  const fnListNetPorts = typeof candidate.listNetPorts === 'function' ? candidate.listNetPorts : null;
  const fnWriteClipboardText = typeof candidate.writeClipboardText === 'function' ? candidate.writeClipboardText : null;
  const fnOpenExternal = typeof candidate.openExternal === 'function' ? candidate.openExternal : null;
  const fnSecretsSet = typeof candidate.secretsSet === 'function' ? candidate.secretsSet : null;
  const fnSecretsGet = typeof candidate.secretsGet === 'function' ? candidate.secretsGet : null;
  const fnSecretsHas = typeof candidate.secretsHas === 'function' ? candidate.secretsHas : null;
  const fnSecretsDelete = typeof candidate.secretsDelete === 'function' ? candidate.secretsDelete : null;
  const fnSecretsList = typeof candidate.secretsList === 'function' ? candidate.secretsList : null;
  const fnReadPluginStorage = typeof candidate.readPluginStorage === 'function' ? candidate.readPluginStorage : null;
  const fnWritePluginStorage = typeof candidate.writePluginStorage === 'function' ? candidate.writePluginStorage : null;
  const fnGetStoragePersistenceMode =
    typeof candidate.getStoragePersistenceMode === 'function' ? candidate.getStoragePersistenceMode : null;

  const wrapped = {
    docGenId,
    profileId,
    setPortalClaim(claimId, active) {
      return _ReflectApply(fnSetPortalClaim, candidate, [claimId, active]);
    },
    saveSettings(pluginId, rawJson) {
      return _ReflectApply(fnSaveSettings, candidate, [pluginId, rawJson]);
    },
    reportError(pluginId, detail) {
      return _ReflectApply(fnReportError, candidate, [pluginId, detail]);
    },
    ping() {
      return _ReflectApply(fnPing, candidate, []);
    },
  };

  if (fnReadConfigScope) {
    wrapped.readConfigScope = function readConfigScope(pluginId, scopeId) {
      return _ReflectApply(fnReadConfigScope, candidate, [pluginId, scopeId]);
    };
  }
  if (fnWriteConfigScope) {
    wrapped.writeConfigScope = function writeConfigScope(pluginId, scopeId, rawJson, opts) {
      return _ReflectApply(fnWriteConfigScope, candidate, [pluginId, scopeId, rawJson, opts]);
    };
  }
  if (fnRefreshConfigScope) {
    wrapped.refreshConfigScope = function refreshConfigScope(pluginId, scopeId) {
      return _ReflectApply(fnRefreshConfigScope, candidate, [pluginId, scopeId]);
    };
  }
  if (fnInvokeConfigAction) {
    wrapped.invokeConfigAction = function invokeConfigAction(pluginId, scopeId, actionId, payload) {
      return _ReflectApply(fnInvokeConfigAction, candidate, [pluginId, scopeId, actionId, payload]);
    };
  }
  if (fnListConfigBackups) {
    wrapped.listConfigBackups = function listConfigBackups(pluginId, scopeId) {
      return _ReflectApply(fnListConfigBackups, candidate, [pluginId, scopeId]);
    };
  }
  if (fnRestoreConfigBackup) {
    wrapped.restoreConfigBackup = function restoreConfigBackup(pluginId, scopeId, opts) {
      return _ReflectApply(fnRestoreConfigBackup, candidate, [pluginId, scopeId, opts]);
    };
  }
  if (fnGetHostAdminState) {
    wrapped.getHostAdminState = function getHostAdminState() {
      return _ReflectApply(fnGetHostAdminState, candidate, []);
    };
  }
  if (fnSetRemoteAddonPreference) {
    wrapped.setRemoteAddonPreference = function setRemoteAddonPreference(pluginId, enabled) {
      return _ReflectApply(fnSetRemoteAddonPreference, candidate, [pluginId, enabled]);
    };
  }
  if (fnSetHostLocale) {
    wrapped.setHostLocale = function setHostLocale(locale) {
      return _ReflectApply(fnSetHostLocale, candidate, [locale]);
    };
  }
  if (fnConfigureRemoteBridge) {
    wrapped.configureRemoteBridge = function configureRemoteBridge(patch) {
      return _ReflectApply(fnConfigureRemoteBridge, candidate, [patch]);
    };
  }
  if (fnRotateRemoteBridgeToken) {
    wrapped.rotateRemoteBridgeToken = function rotateRemoteBridgeToken() {
      return _ReflectApply(fnRotateRemoteBridgeToken, candidate, []);
    };
  }
  if (fnCopyRemotePairingCode) {
    wrapped.copyRemotePairingCode = function copyRemotePairingCode() {
      return _ReflectApply(fnCopyRemotePairingCode, candidate, []);
    };
  }
  if (fnCopyRemoteBundleUpdateUrl) {
    wrapped.copyRemoteBundleUpdateUrl = function copyRemoteBundleUpdateUrl() {
      return _ReflectApply(fnCopyRemoteBundleUpdateUrl, candidate, []);
    };
  }
  if (fnRebuildRemoteBundle) {
    wrapped.rebuildRemoteBundle = function rebuildRemoteBundle() {
      return _ReflectApply(fnRebuildRemoteBundle, candidate, []);
    };
  }
  if (fnApproveAddonTrust) {
    wrapped.approveAddonTrust = function approveAddonTrust(pluginId, opts) {
      return _ReflectApply(fnApproveAddonTrust, candidate, [pluginId, opts]);
    };
  }
  if (fnRevokeAddonTrust) {
    wrapped.revokeAddonTrust = function revokeAddonTrust(pluginId) {
      return _ReflectApply(fnRevokeAddonTrust, candidate, [pluginId]);
    };
  }
  if (fnInstallAddonFromGitHub) {
    wrapped.installAddonFromGitHub = function installAddonFromGitHub(repoUrl, opts) {
      return _ReflectApply(fnInstallAddonFromGitHub, candidate, [repoUrl, opts]);
    };
  }
  if (fnCheckHostUpdates) {
    wrapped.checkHostUpdates = function checkHostUpdates(opts) {
      return _ReflectApply(fnCheckHostUpdates, candidate, [opts]);
    };
  }
  if (fnApplyHostUpdate) {
    wrapped.applyHostUpdate = function applyHostUpdate(opts) {
      return _ReflectApply(fnApplyHostUpdate, candidate, [opts]);
    };
  }
  if (fnApplyPluginUpdate) {
    wrapped.applyPluginUpdate = function applyPluginUpdate(pluginId, opts) {
      return _ReflectApply(fnApplyPluginUpdate, candidate, [pluginId, opts]);
    };
  }
  if (fnBindPluginUpdateSource) {
    wrapped.bindPluginUpdateSource = function bindPluginUpdateSource(pluginId, repoUrl) {
      return _ReflectApply(fnBindPluginUpdateSource, candidate, [pluginId, repoUrl]);
    };
  }
  if (fnUpdateTrustedSources) {
    wrapped.updateTrustedSources = function updateTrustedSources(patch) {
      return _ReflectApply(fnUpdateTrustedSources, candidate, [patch]);
    };
  }
  if (fnGetPluginUpdateStatus) {
    wrapped.getPluginUpdateStatus = function getPluginUpdateStatus(pluginId) {
      return _ReflectApply(fnGetPluginUpdateStatus, candidate, [pluginId]);
    };
  }
  if (fnCheckPluginUpdate) {
    wrapped.checkPluginUpdate = function checkPluginUpdate(pluginId) {
      return _ReflectApply(fnCheckPluginUpdate, candidate, [pluginId]);
    };
  }
  if (fnRequestPluginUpdate) {
    wrapped.requestPluginUpdate = function requestPluginUpdate(pluginId) {
      return _ReflectApply(fnRequestPluginUpdate, candidate, [pluginId]);
    };
  }
  if (fnGetRemoteBridgeStatus) {
    wrapped.getRemoteBridgeStatus = function getRemoteBridgeStatus() {
      return _ReflectApply(fnGetRemoteBridgeStatus, candidate, []);
    };
  }
  if (fnNetFetch) {
    wrapped.netFetch = function netFetch(pluginId, url, init) {
      return _ReflectApply(fnNetFetch, candidate, [pluginId, url, init]);
    };
  }
  if (fnAbortNetFetch) {
    wrapped.abortNetFetch = function abortNetFetch(requestId, pluginId) {
      return pluginId !== undefined
        ? _ReflectApply(fnAbortNetFetch, candidate, [requestId, pluginId])
        : _ReflectApply(fnAbortNetFetch, candidate, [requestId]);
    };
  }
  if (fnResolveNetPort) {
    wrapped.resolveNetPort = function resolveNetPort(pluginId, target) {
      return _ReflectApply(fnResolveNetPort, candidate, [pluginId, target]);
    };
  }
  if (fnAllocateNetPort) {
    wrapped.allocateNetPort = function allocateNetPort(pluginId, target, opts) {
      return _ReflectApply(fnAllocateNetPort, candidate, [pluginId, target, opts]);
    };
  }
  if (fnReleaseNetPort) {
    wrapped.releaseNetPort = function releaseNetPort(pluginId, target) {
      return _ReflectApply(fnReleaseNetPort, candidate, [pluginId, target]);
    };
  }
  if (fnListNetPorts) {
    wrapped.listNetPorts = function listNetPorts(pluginId) {
      return _ReflectApply(fnListNetPorts, candidate, [pluginId]);
    };
  }
  if (fnWriteClipboardText) {
    wrapped.writeClipboardText = function writeClipboardText(text) {
      return _ReflectApply(fnWriteClipboardText, candidate, [text]);
    };
  }
  if (fnOpenExternal) {
    wrapped.openExternal = function openExternal(url) {
      return _ReflectApply(fnOpenExternal, candidate, [url]);
    };
  }
  if (fnSecretsSet) {
    wrapped.secretsSet = function secretsSet(pluginId, key, value) {
      return _ReflectApply(fnSecretsSet, candidate, [pluginId, key, value]);
    };
  }
  if (fnSecretsGet) {
    wrapped.secretsGet = function secretsGet(pluginId, key) {
      return _ReflectApply(fnSecretsGet, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsHas) {
    wrapped.secretsHas = function secretsHas(pluginId, key) {
      return _ReflectApply(fnSecretsHas, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsDelete) {
    wrapped.secretsDelete = function secretsDelete(pluginId, key) {
      return _ReflectApply(fnSecretsDelete, candidate, [pluginId, key]);
    };
  }
  if (fnSecretsList) {
    wrapped.secretsList = function secretsList(pluginId) {
      return _ReflectApply(fnSecretsList, candidate, [pluginId]);
    };
  }
  if (fnReadPluginStorage) {
    wrapped.readPluginStorage = function readPluginStorage(pluginId) {
      return _ReflectApply(fnReadPluginStorage, candidate, [pluginId]);
    };
  }
  if (fnWritePluginStorage) {
    wrapped.writePluginStorage = function writePluginStorage(pluginId, rawJson) {
      return _ReflectApply(fnWritePluginStorage, candidate, [pluginId, rawJson]);
    };
  }
  if (fnGetStoragePersistenceMode) {
    wrapped.getStoragePersistenceMode = function getStoragePersistenceMode() {
      return _ReflectApply(fnGetStoragePersistenceMode, candidate, []);
    };
  }

  return _ObjectFreeze(wrapped);
}

module.exports = {
  HOST_BRIDGE_PORT_REQUIRED_METHODS,
  HOST_BRIDGE_PORT_OPTIONAL_METHODS,
  isValidHostBridgePort,
  wrapHostBridgePort,
};
