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
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ReflectApply = Reflect.apply;

function defineSafeDataProp(target, key, value) {
  const desc = _ObjectCreate(null);
  desc.value = value;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(target, key, desc);
}

function getOwnFunction(obj, key) {
  if (!_ObjectHasOwn(obj, key)) return null;
  const val = obj[key];
  return typeof val === 'function' ? val : null;
}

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

/**
 * Checks whether `candidate` implements the required `HostBridgePort` methods as own properties.
 *
 * @param {unknown} candidate
 * @returns {boolean}
 */
function isValidHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    if (!getOwnFunction(candidate, HOST_BRIDGE_PORT_REQUIRED_METHODS[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Wraps a host bridge candidate into a frozen null-prototype proxy whose own methods are
 * defined via `Object.defineProperty` and resolved strictly via own properties (`Object.hasOwn`).
 *
 * @param {Record<string, unknown>} candidate
 * @returns {Readonly<Record<string, unknown>>}
 */
function wrapHostBridgePort(candidate) {
  if (!candidate || typeof candidate !== 'object') {
    throw new _Error('ERR_INVALID_HOST_BRIDGE_PORT');
  }
  for (let i = 0; i < HOST_BRIDGE_PORT_REQUIRED_METHODS.length; i += 1) {
    const name = HOST_BRIDGE_PORT_REQUIRED_METHODS[i];
    if (!getOwnFunction(candidate, name)) {
      throw new _Error(`ERR_HOST_BRIDGE_PORT_MISSING_METHOD:${name}`);
    }
  }

  const rawDocGenId = _ObjectHasOwn(candidate, 'docGenId') ? candidate.docGenId : 0;
  const docGenId = _Number(rawDocGenId) || 0;
  const rawProfileId = _ObjectHasOwn(candidate, 'profileId') ? candidate.profileId : null;
  const profileId = typeof rawProfileId === 'string' && rawProfileId ? rawProfileId : null;
  const fnSetPortalClaim = getOwnFunction(candidate, 'setPortalClaim');
  const fnSaveSettings = getOwnFunction(candidate, 'saveSettings');
  const fnReportError = getOwnFunction(candidate, 'reportError');
  const fnPing = getOwnFunction(candidate, 'ping');

  const wrapped = _ObjectCreate(null);
  defineSafeDataProp(wrapped, 'docGenId', docGenId);
  defineSafeDataProp(wrapped, 'profileId', profileId);
  defineSafeDataProp(wrapped, 'setPortalClaim', function setPortalClaim(claimId, active) {
    return _ReflectApply(fnSetPortalClaim, candidate, [claimId, active]);
  });
  defineSafeDataProp(wrapped, 'saveSettings', function saveSettings(pluginId, rawJson) {
    return _ReflectApply(fnSaveSettings, candidate, [pluginId, rawJson]);
  });
  defineSafeDataProp(wrapped, 'reportError', function reportError(pluginId, detail) {
    return _ReflectApply(fnReportError, candidate, [pluginId, detail]);
  });
  defineSafeDataProp(wrapped, 'ping', function ping() {
    return _ReflectApply(fnPing, candidate, []);
  });

  for (let i = 0; i < HOST_BRIDGE_PORT_OPTIONAL_METHODS.length; i += 1) {
    const methodName = HOST_BRIDGE_PORT_OPTIONAL_METHODS[i];
    const fn = getOwnFunction(candidate, methodName);
    if (!fn) continue;
    if (methodName === 'abortNetFetch') {
      defineSafeDataProp(wrapped, methodName, function abortNetFetch(requestId, pluginId) {
        return pluginId !== undefined
          ? _ReflectApply(fn, candidate, [requestId, pluginId])
          : _ReflectApply(fn, candidate, [requestId]);
      });
    } else {
      defineSafeDataProp(wrapped, methodName, function invokeOptionalBridgeMethod(...args) {
        return _ReflectApply(fn, candidate, args);
      });
    }
  }

  return _ObjectFreeze(wrapped);
}

module.exports = {
  HOST_BRIDGE_PORT_REQUIRED_METHODS,
  HOST_BRIDGE_PORT_OPTIONAL_METHODS,
  isValidHostBridgePort,
  wrapHostBridgePort,
};
