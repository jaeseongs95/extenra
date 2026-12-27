'use strict';

/**
 * Main Process Entry (`initMain(app, cfg)`) — v2.0.0 Runtime Orchestrator.
 *
 * - Guarded by `globalThis[MAIN_INIT_SYMBOL]` for 100% idempotency across
 *   repeated invocations or dual-transport safety.
 * - Zero writes inside `~/.gemini/config/plugins/` (read-only manifest & config inspection).
 * - Wires PortalArbiter (pre-whenReady), PreloadRegistrar (defaultSession post-whenReady),
 *   HostOriginResolver, MainHookRunner, and RendererInjector.
 */

const fs = require('node:fs');
const path = require('node:path');
const { HOST_VERSION, MAIN_INIT_SYMBOL, ISOLATED_WORLD_ID, IPC_CHANNELS } = require('../shared/constants');
const { TRUST_LEVELS, CONFIG_SNAPSHOT_STATUSES, UPDATE_TARGETS, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const { createPreloadRegistrar } = require('./preload-registrar');
const { createHostOriginResolver } = require('./host-origin-resolver');
const { createPortalArbiter } = require('./portal-arbiter');
const { loadTrustPolicyFile, loadTrustPolicyFileAsync } = require('./trust-verifier');
const { createMainHookRunner } = require('./main-hook-runner');
const { createSettingsBridge } = require('./settings-bridge');
const { createConfigBridge } = require('./config-bridge');
const { DEFAULT_HOST_PREFS_FILENAME, createHostAdminService } = require('./host-admin-service');
const { createRendererInjector } = require('./renderer-injector');
const { createUpdateSurvivalHook } = require('./update-survival-hook');
const { createNetFetchBroker } = require('./net-fetch-broker');
const { createLoopbackPortAllocator } = require('./loopback-port-allocator');
const {
  PORT_ALLOCATIONS_FILENAME,
  PORT_HEADER_TARGET,
  PORT_HEADER_LEASE_ID,
  PORT_HEADER_LEASE_TOKEN,
} = require('../../core/port-allocation-policy');
const { DEFAULT_SECRETS_VAULT_FILENAME, createSecretsVault } = require('./secrets-vault');
const { createPluginStorageStore } = require('./plugin-storage-store');
const { DEFAULT_REMOTE_BRIDGE_FILENAME, createRemoteBridgeServer } = require('./remote-bridge-server');
const { DEFAULT_TRUSTED_SOURCES_FILENAME } = require('./trusted-asset-verifier');
const {
  DEFAULT_PLUGIN_SOURCES_FILENAME,
  DEFAULT_UPDATE_STATE_FILENAME,
  createUpdateManager,
} = require('./update-manager');
const { planAddonExecution, planAddonExecutionAsync } = require('../../core/lifecycle-coordinator');
const { createNodeFileSystemPort } = require('../../adapters/node-fs-port');
const { isPluginEnabledInConfig, isPluginEnabledInConfigAsync } = require('../../adapters/config-reader');
const { loadRawManifestsFromDir, loadRawManifestsFromDirAsync } = require('../../adapters/manifest-loader');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  readFileBoundedNoFollowAsync,
} = require('./fs-safety');

/**
 * Creates the main-process host runtime controller managing addon planning, injection, IPC, bridges, and disposal.
 *
 * @param {Record<string, unknown>} cfg
 * @param {Record<string, unknown>} [deps={}]
 * @returns {Record<string, unknown>}
 */
function createHostRuntimeController(cfg, deps = {}) {
  let cachedElectron = deps.electron || null;
  const hasAllCoreDi = Boolean(deps.app && deps.session && deps.ipcMain);
  function getElectronModule() {
    if (!cachedElectron) {
      cachedElectron = require('electron');
    }
    return cachedElectron;
  }
  const app = deps.app || getElectronModule().app;
  const sessionModule = deps.session || getElectronModule().session;
  const ipcMain = deps.ipcMain || getElectronModule().ipcMain;
  const electron = cachedElectron || (hasAllCoreDi ? null : getElectronModule());
  const fsPort = deps.fsPort || createNodeFileSystemPort();

  const diagnostics = [];
  const lifecycleStates = new Map();

  function recordDiag(level, code, detail) {
    diagnostics.push({ ts: new Date().toISOString(), level, code, detail: String(detail || '') });
    if (diagnostics.length > 200) diagnostics.shift();
  }

  const ownProp = (obj, key) => (obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined);
  const profile = ownProp(cfg, 'profile') || {};
  const strictTrustPolicy = ownProp(cfg, 'strictTrustPolicy') !== false;
  const worldId =
    Number.isInteger(cfg.isolatedWorldId) && cfg.isolatedWorldId > 0 && cfg.isolatedWorldId !== 999
      ? cfg.isolatedWorldId
      : ISOLATED_WORLD_ID;

  function resolveDefaultAsset(relFromDistRoot, relFromSrcRuntimeMain) {
    const fromDist = path.resolve(__dirname, '..', '..', '..', relFromDistRoot);
    const st =
      !isUnsafePlatformPath(fromDist) && !hasUnsafeAncestorDirectory(fromDist)
        ? lstatSafeNoFollow(fromDist, fs, { bigint: true })
        : null;
    if (st && !st.isSymbolicLink() && st.isFile() && !statNlinkExceedsOne(st)) {
      return fromDist;
    }
    return path.resolve(__dirname, relFromSrcRuntimeMain);
  }

  const preloadPath =
    cfg.preloadBridgePath || resolveDefaultAsset('preload/preload-bridge.cjs', '../preload/preload-bridge.js');
  const kernelBundlePath =
    cfg.kernelBundlePath || resolveDefaultAsset('renderer/kernel-bundle.cjs', '../renderer/kernel-bundle.cjs');

  let cachedKernelSource = typeof cfg.kernelBundleSource === 'string' ? cfg.kernelBundleSource : null;
  async function readKernelSourceAsync() {
    if (cachedKernelSource !== null) return cachedKernelSource;
    const readRes = await readFileBoundedNoFollowAsync(kernelBundlePath, {
      maxBytes: 10 * 1024 * 1024,
      encoding: 'utf8',
    });
    if (readRes.ok && typeof readRes.text === 'string') {
      cachedKernelSource = readRes.text;
      return cachedKernelSource;
    }
    recordDiag(
      DIAGNOSTIC_LOG_LEVELS.WARN,
      'KERNEL_BUNDLE_READ_ERR',
      typeof readRes.kind === 'string' && readRes.kind ? readRes.kind : 'ERR_KERNEL_BUNDLE_READ_FAILED'
    );
    return '';
  }

  const settingsDataDir =
    cfg.settingsDataDir || (cfg.addonsDir ? path.dirname(path.resolve(cfg.addonsDir)) : null);
  const addonsDir = cfg.addonsDir || (settingsDataDir ? path.join(settingsDataDir, 'addons.d') : null);
  const trustPolicyPath = cfg.trustPolicyPath || (settingsDataDir ? path.join(settingsDataDir, 'trust-policy.json') : null);
  const remotePrefsPath = cfg.remotePrefsPath || (settingsDataDir ? path.join(settingsDataDir, 'remote-preferences.json') : null);
  const remoteDistDir = cfg.remoteDistDir || (settingsDataDir ? path.join(settingsDataDir, 'remote-dist') : null);

  function readCurrentPolicy() {
    const res = loadTrustPolicyFile(trustPolicyPath);
    if (!res.ok) recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, res.reason, res.error || '');
    return res.policy;
  }

  async function readCurrentPolicyAsync() {
    const res = await loadTrustPolicyFileAsync(trustPolicyPath);
    if (!res.ok) recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, res.reason, res.error || '');
    return res.policy;
  }

  function planCurrentAddons(providedEntries) {
    const rawEntries = Array.isArray(providedEntries) ? providedEntries : loadRawManifestsFromDir(addonsDir);
    return planAddonExecution(rawEntries, {
      pluginsRootDir: cfg.pluginsRootDir,
      checkFilesExist: true,
      hostProfileId: profile.id || null,
      hostSurface: profile.surface || null,
      compatibleHostProfiles: profile.compatibleHostProfiles || null,
      supportedCapabilities: profile.supportedCapabilities || null,
      hostVersion: cfg.hostVersion || HOST_VERSION,
      forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [],
      fsPort,
      isEnabled: (pluginId) => isPluginEnabledInConfig(cfg.configJsonPath, pluginId),
    });
  }

  async function planCurrentAddonsAsync(providedEntries) {
    const rawEntries = Array.isArray(providedEntries) ? providedEntries : await loadRawManifestsFromDirAsync(addonsDir);
    return planAddonExecutionAsync(rawEntries, {
      pluginsRootDir: cfg.pluginsRootDir,
      checkFilesExist: true,
      hostProfileId: profile.id || null,
      hostSurface: profile.surface || null,
      compatibleHostProfiles: profile.compatibleHostProfiles || null,
      supportedCapabilities: profile.supportedCapabilities || null,
      hostVersion: cfg.hostVersion || HOST_VERSION,
      forbiddenNetHosts: Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [],
      fsPort,
      isEnabled: (pluginId) => isPluginEnabledInConfigAsync(cfg.configJsonPath, pluginId),
    });
  }

  const portalArbiter = createPortalArbiter({
    ipcMain,
    portalBridge: profile.portalBridge || null,
    recordDiag,
  });

  const updateSurvivalHook = createUpdateSurvivalHook({
    updateSurvival: profile.updateSurvival || null,
    hostDataDir: settingsDataDir,
    platform: deps.platform,
    moduleApi: deps.moduleApi,
    spawnFn: deps.spawnFn,
    sleepSyncFn: deps.sleepSyncFn,
    recordDiag,
  });

  const preloadRegistrar = createPreloadRegistrar({
    app,
    sessionModule,
    preloadPath,
    recordDiag,
  });

  const originResolver = createHostOriginResolver({
    profile,
    getDefaultSession: () => (app && typeof app.isReady === 'function' && app.isReady() && sessionModule ? sessionModule.defaultSession : null),
    devUrl: cfg.devUrl || null,
    recordDiag,
  });

  let remoteBridgeServerRef = null;
  const portAllocator = createLoopbackPortAllocator({
    hostDataDir: settingsDataDir,
    pluginsRootDir: cfg.pluginsRootDir || null,
    namedLoopbackTargets:
      profile.namedLoopbackTargets && typeof profile.namedLoopbackTargets === 'object'
        ? profile.namedLoopbackTargets
        : {},
    getExtraDeniedPorts: () => {
      if (!remoteBridgeServerRef) return [];
      if (typeof remoteBridgeServerRef.getReservedPorts === 'function') {
        return remoteBridgeServerRef.getReservedPorts();
      }
      const extra = [];
      if (typeof remoteBridgeServerRef.getStatus === 'function') {
        const st = remoteBridgeServerRef.getStatus();
        if (st && Number.isInteger(st.port)) extra.push(st.port);
        if (st && Number.isInteger(st.listeningPort)) extra.push(st.listeningPort);
      }
      return extra;
    },
    probePortFn: deps.probeLoopbackPort,
    recordDiag,
  });

  const mainHookRunner = createMainHookRunner({
    pluginsRootDir: cfg.pluginsRootDir,
    strictTrustPolicy,
    mainHookTimeoutMs: cfg.mainHookTimeoutMs || 5000,
    recordDiag,
    lifecycleStates,
    portAllocator,
  });

  const remoteBridgeConfigPath =
    cfg.remoteBridgeConfigPath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_REMOTE_BRIDGE_FILENAME) : null);
  const secretsVaultPath =
    cfg.secretsVaultPath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_SECRETS_VAULT_FILENAME) : null);
  const hostPrefsPath =
    cfg.hostPrefsPath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_HOST_PREFS_FILENAME) : null);
  const trustedSourcesPath =
    cfg.trustedSourcesPath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_TRUSTED_SOURCES_FILENAME) : null);
  const pluginSourcesPath =
    cfg.pluginSourcesPath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_PLUGIN_SOURCES_FILENAME) : null);
  const updateStatePath =
    cfg.updateStatePath ||
    (settingsDataDir ? path.join(settingsDataDir, DEFAULT_UPDATE_STATE_FILENAME) : null);
  const reservedHostFiles = [
    trustPolicyPath,
    trustedSourcesPath,
    pluginSourcesPath,
    updateStatePath,
    cfg.configJsonPath,
    remoteBridgeConfigPath,
    secretsVaultPath,
    hostPrefsPath,
    remotePrefsPath,
    settingsDataDir ? path.join(settingsDataDir, 'host-cli.json') : null,
    settingsDataDir ? path.join(settingsDataDir, PORT_ALLOCATIONS_FILENAME) : null,
  ].filter(Boolean);

  const secretsVault = createSecretsVault({
    vaultPath: secretsVaultPath,
    safeStorage: deps.safeStorage || (electron && electron.safeStorage) || null,
    recordDiag,
  });

  const pluginStorageDir =
    cfg.pluginStorageDir || (settingsDataDir ? path.join(settingsDataDir, 'plugin-storage') : null);
  const pluginStorageStore = createPluginStorageStore({
    storageDir: pluginStorageDir,
    recordDiag,
  });

  let rendererInjectorRef = null;

  const triggerPolicyOrAddonsChanged = async (info = null) => {
    if (info && typeof info === 'object' && typeof info.revokedPluginId === 'string' && info.revokedPluginId) {
      const revokedId = info.revokedPluginId;
      try {
        if (typeof netFetchBroker.abortAllForPlugin === 'function') {
          netFetchBroker.abortAllForPlugin(revokedId);
        }
      } catch (abortErr) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_REVOKE_ABORT_ERR', abortErr && abortErr.code ? String(abortErr.code) : 'ERR_ABORT_FAILED');
      }
      if (rendererInjectorRef && typeof rendererInjectorRef.revokePluginImmediately === 'function') {
        try {
          rendererInjectorRef.revokePluginImmediately(revokedId);
        } catch (revErr) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_REVOKE_RENDERER_ERR', revErr && revErr.code ? String(revErr.code) : 'ERR_REVOKE_FAILED');
        }
      }
      if (typeof mainHookRunner.revokePluginImmediately === 'function') {
        try {
          mainHookRunner.revokePluginImmediately(revokedId);
        } catch (revErr) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_REVOKE_MAIN_HOOK_ERR', revErr && revErr.code ? String(revErr.code) : 'ERR_REVOKE_FAILED');
        }
      }
    }
    if (remoteBridgeServerRef && typeof remoteBridgeServerRef.invalidatePluginCache === 'function') {
      remoteBridgeServerRef.invalidatePluginCache();
    }
    try {
      await runMainHookReconcile();
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_RECONCILE_MAIN_HOOK_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_POLICY_RECONCILE_MAIN_HOOK_FAILED');
    }
    if (rendererInjectorRef && typeof rendererInjectorRef.reconcileAllWindows === 'function') {
      try {
        await rendererInjectorRef.reconcileAllWindows();
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'POLICY_RECONCILE_RENDERER_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_POLICY_RECONCILE_RENDERER_FAILED');
      }
    }
  };

  const updateManager = createUpdateManager({
    hostVersion: cfg.hostVersion || HOST_VERSION,
    buildSha8: cfg.buildSha8 || 'dev',
    hostDataDir: settingsDataDir,
    trustedSourcesPath,
    pluginSourcesPath,
    updateStatePath,
    loaderScriptPath: cfg.loaderScriptPath || (settingsDataDir ? path.join(settingsDataDir, 'addon-host-loader.js') : null),
    runtimeBaseDir: cfg.runtimeBaseDir || (settingsDataDir ? path.join(settingsDataDir, 'runtime') : null),
    addonsDir,
    pluginsRootDir: cfg.pluginsRootDir,
    profile,
    fsPort,
    loadRawManifests: loadRawManifestsFromDir,
    loadRawManifestsAsync: loadRawManifestsFromDirAsync,
    onPolicyOrAddonsChanged: triggerPolicyOrAddonsChanged,
    onUpdateAvailable: (payload) => {
      if (rendererInjectorRef && typeof rendererInjectorRef.pushUpdateStatus === 'function') {
        Promise.resolve(rendererInjectorRef.pushUpdateStatus(payload)).catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATUS_PUSH_ERR', err && err.code ? String(err.code) : 'ERR_UPDATE_STATUS_PUSH_FAILED');
        });
      }
    },
    trustedSourcesPolicy: deps.trustedSourcesPolicy || null,
    httpsModule: deps.httpsModule || null,
    lookupFn: deps.netLookupFn || null,
    fetchJson: deps.fetchJson || null,
    fetchBuffer: deps.fetchBuffer || null,
    recordDiag,
    disableScheduler: Boolean(deps.disableUpdateScheduler),
    initialDelayMs: typeof deps.updateSchedulerInitialDelayMs === 'number' ? deps.updateSchedulerInitialDelayMs : 15000,
    pluginCheckCooldownMs: typeof deps.pluginCheckCooldownMs === 'number' ? deps.pluginCheckCooldownMs : undefined,
  });

  const settingsBridge = createSettingsBridge({
    settingsDataDir,
    reservedFilePaths: reservedHostFiles,
    debounceMs: cfg.settingsWatchDebounceMs,
    onSnapshotChange: (pluginId, snapshot) => {
      if (rendererInjectorRef) {
        rendererInjectorRef.pushSettingsUpdate(pluginId, snapshot);
      }
    },
    recordDiag,
  });

  let openExternalUrl = null;
  if (typeof deps.openExternalUrl === 'function') {
    openExternalUrl = deps.openExternalUrl;
  } else if (electron && electron.shell && typeof electron.shell.openExternal === 'function') {
    openExternalUrl = (url) => electron.shell.openExternal(url);
  }

  const configBridge = createConfigBridge({
    configScopes: cfg.configScopes || {},
    reservedFilePaths: reservedHostFiles,
    ...(typeof deps.postWriteRpcRunner === 'function' ? { postWriteRpcRunner: deps.postWriteRpcRunner } : {}),
    ...(typeof deps.rpcJsonRunner === 'function' ? { rpcJsonRunner: deps.rpcJsonRunner } : {}),
    ...(openExternalUrl ? { openExternalUrl } : {}),
    recordDiag,
  });

  const forbiddenNetHosts = Array.isArray(profile.forbiddenNetHosts) ? profile.forbiddenNetHosts : [];
  let hostAdminServiceRef = null;
  const netFetchBroker = createNetFetchBroker({
    forbiddenHosts: forbiddenNetHosts,
    namedLoopbackTargets:
      profile.namedLoopbackTargets && typeof profile.namedLoopbackTargets === 'object'
        ? profile.namedLoopbackTargets
        : {},
    // Dynamic loopback ports and user-approved HTTPS hosts are read strictly
    // from host-owned host-preferences.json (never from plugin-writable settingsBridge).
    resolveNamedLoopbackTargets: (binding) => portAllocator.getNamedTargetPortMapForPlugin(binding),
    resolveLoopbackLeaseHeaders: (binding, port) => {
      const lease = portAllocator.resolveLeaseForPort(binding, port);
      if (!lease) return null;
      return {
        [PORT_HEADER_TARGET]: lease.target,
        [PORT_HEADER_LEASE_ID]: lease.leaseId,
        [PORT_HEADER_LEASE_TOKEN]: lease.leaseToken,
      };
    },
    resolveDynamicLoopbackPorts: async (binding) => {
      if (!binding || !binding.allowLoopback || typeof binding.pluginId !== 'string') return [];
      const declared = Array.isArray(binding.localLoopback) ? binding.localLoopback : [];
      if (!declared.some((entry) => typeof entry === 'string')) return [];
      if (!hostAdminServiceRef) return [];
      const approvals =
        typeof hostAdminServiceRef.getPluginNetApprovalsAsync === 'function'
          ? await hostAdminServiceRef.getPluginNetApprovalsAsync(binding.pluginId)
          : typeof hostAdminServiceRef.getPluginNetApprovals === 'function'
            ? hostAdminServiceRef.getPluginNetApprovals(binding.pluginId)
            : null;
      return Array.isArray(approvals && approvals.loopbackPorts) ? approvals.loopbackPorts : [];
    },
    resolveDynamicHttpsHosts: async (binding) => {
      if (!binding || !binding.userApprovedHttps || typeof binding.pluginId !== 'string') return [];
      if (!hostAdminServiceRef) return [];
      const approvals =
        typeof hostAdminServiceRef.getPluginNetApprovalsAsync === 'function'
          ? await hostAdminServiceRef.getPluginNetApprovalsAsync(binding.pluginId)
          : typeof hostAdminServiceRef.getPluginNetApprovals === 'function'
            ? hostAdminServiceRef.getPluginNetApprovals(binding.pluginId)
            : null;
      return Array.isArray(approvals && approvals.approvedHttpsHosts) ? approvals.approvedHttpsHosts : [];
    },
    resolvePluginSecret: (pluginId, secretKey, binding) => {
      if (!binding || !binding.secretsBinding) {
        return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
      }
      return typeof secretsVault.resolveSecretForHostAsync === 'function'
        ? secretsVault.resolveSecretForHostAsync(pluginId, binding.secretsBinding, secretKey)
        : secretsVault.resolveSecretForHost(pluginId, binding.secretsBinding, secretKey);
    },
    lookupFn: deps.netLookupFn || null,
    httpModule: deps.httpModule,
    httpsModule: deps.httpsModule,
    recordDiag,
  });

  const remoteBridgeServer = createRemoteBridgeServer({
    configPath: remoteBridgeConfigPath,
    hostVersion: cfg.hostVersion || HOST_VERSION,
    buildSha8: cfg.buildSha8 || 'dev',
    profileId: profile.id || null,
    remoteDistDir,
    addonsDir,
    trustPolicyPath,
    configJsonPath: cfg.configJsonPath || null,
    allowedOrigins: Array.isArray(ownProp(profile, 'remoteAllowedOrigins')) ? ownProp(profile, 'remoteAllowedOrigins') : [],
    allowLoopbackOrigin: Boolean(ownProp(cfg, 'allowLoopbackBridgeOrigin')),
    strictTrustPolicy,
    planCurrentAddons,
    planCurrentAddonsAsync,
    readCurrentPolicy,
    readCurrentPolicyAsync,
    settingsBridge,
    configBridge,
    netFetchBroker,
    portAllocator,
    secretsVault,
    httpModule: deps.bridgeHttpModule,
    recordDiag,
  });
  remoteBridgeServerRef = remoteBridgeServer;

  let writeClipboardText = null;
  if (typeof deps.writeClipboardText === 'function') {
    writeClipboardText = deps.writeClipboardText;
  } else if (electron && electron.clipboard && typeof electron.clipboard.writeText === 'function') {
    writeClipboardText = (text) => electron.clipboard.writeText(String(text));
  }

  const hostAdminService = createHostAdminService({
    hostVersion: cfg.hostVersion || HOST_VERSION,
    buildSha8: cfg.buildSha8 || 'dev',
    profile,
    addonsDir,
    pluginsRootDir: cfg.pluginsRootDir,
    trustPolicyPath,
    trustedSourcesPath,
    updateManager,
    remotePrefsPath,
    hostPrefsPath,
    remoteDistDir,
    strictTrustPolicy,
    fsPort,
    isEnabledInDesktopConfig: (pluginId) => isPluginEnabledInConfig(cfg.configJsonPath, pluginId),
    isEnabledInDesktopConfigAsync: (pluginId) => isPluginEnabledInConfigAsync(cfg.configJsonPath, pluginId),
    loadRawManifests: loadRawManifestsFromDir,
    loadRawManifestsAsync: loadRawManifestsFromDirAsync,
    planDesktopAddons: planCurrentAddons,
    planDesktopAddonsAsync: planCurrentAddonsAsync,
    readCurrentPolicy,
    readCurrentPolicyAsync,
    getLifecycleStates: () => Object.fromEntries(lifecycleStates.entries()),
    onPolicyOrAddonsChanged: triggerPolicyOrAddonsChanged,
    githubInstaller: deps.githubInstaller || null,
    httpsModule: deps.httpsModule || null,
    lookupFn: deps.netLookupFn || null,
    remoteBridgeServer,
    runBuildRemote: deps.runBuildRemote || null,
    writeClipboardText,
    recordDiag,
  });
  hostAdminServiceRef = hostAdminService;

  const rendererInjector = createRendererInjector({
    kernelBundleSource: readKernelSourceAsync,
    originResolver,
    profile,
    configScopes: cfg.configScopes || {},
    hostVersion: cfg.hostVersion || HOST_VERSION,
    worldId,
    strictTrustPolicy,
    rendererExecTimeoutMs: cfg.rendererExecTimeoutMs || 10000,
    planProvider: planCurrentAddonsAsync,
    policyProvider: readCurrentPolicyAsync,
    hostLocaleProvider: () =>
      typeof hostAdminService.getHostLocaleAsync === 'function'
        ? hostAdminService.getHostLocaleAsync()
        : hostAdminService.getHostLocale(),
    settingsBridge,
    pluginStorageStore,
    onPluginDeactivated: (pluginId) => {
      if (typeof netFetchBroker.abortAllForPlugin === 'function') {
        netFetchBroker.abortAllForPlugin(pluginId);
      }
    },
    recordDiag,
    lifecycleStates,
  });
  rendererInjectorRef = rendererInjector;

  let ipcRegistered = false;
  const registeredHandleChannels = [];
  const registeredSyncListeners = [];

  function registerSyncIpcListeners() {
    if (typeof ipcMain.on !== 'function') return;
    const registerOn = (channel, listener) => {
      ipcMain.on(channel, listener);
      registeredSyncListeners.push([channel, listener]);
    };
    registerOn(IPC_CHANNELS.VERIFY_FRAME, (ev) => {
      try {
        const decision = originResolver.verifyFrameEvent(ev);
        ev.returnValue = decision && decision.ok ? { ...decision, worldId } : decision;
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'VERIFY_FRAME_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_VERIFY_FRAME_INTERNAL');
        ev.returnValue = { ok: false, reason: 'ERR_VERIFY_FRAME_INTERNAL' };
      }
    });

    registerOn(IPC_CHANNELS.CLAIM_NONCE, (ev, nonce) => {
      try {
        ev.returnValue = originResolver.consumeClaimNonce(ev, nonce);
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CLAIM_NONCE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_CLAIM_NONCE_INTERNAL');
        ev.returnValue = { ok: false, reason: 'ERR_CLAIM_NONCE_INTERNAL' };
      }
    });

    registerOn(IPC_CHANNELS.REPORT_ERROR, (ev, payload) => {
      if (!payload || typeof payload !== 'object') return;
      const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
      if (!check.ok) return;
      rendererInjector.recordRendererError(payload.pluginId, payload.detail);
    });
  }

  function createIpcHelperContext() {
    const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
    const withFailDiag = (res, fallbackCode = 'ERR_INVALID_PAYLOAD') => {
      if (!res || typeof res !== 'object') return res;
      const needDiag = res.ok === false && !res.diagnostic;
      const needRefreshDiag =
        res.hostRefreshed === false &&
        typeof res.hostRefreshReason === 'string' &&
        res.hostRefreshReason.length > 0 &&
        !res.hostRefreshDiagnostic;
      if (!needDiag && !needRefreshDiag) return res;
      const next = { ...res };
      if (needDiag) {
        next.diagnostic = normalizeHostDiagnostic(res.reason || fallbackCode, { fallbackCode });
      }
      if (needRefreshDiag) {
        next.hostRefreshDiagnostic = normalizeHostDiagnostic(res.hostRefreshReason, { fallbackCode });
      }
      return next;
    };
    const handleIpcWithDiag = (channel, handler) => {
      ipcMain.handle(channel, (ev, payload) => {
        const res = handler(ev, payload);
        if (res && typeof res.then === 'function') {
          return res.then((resolved) => withFailDiag(resolved));
        }
        return withFailDiag(res);
      });
      registeredHandleChannels.push(channel);
    };
    const verifyClaimedIpcPayload = (ev, payload, extraFailure = {}) => {
      if (!payload || typeof payload !== 'object') {
        return { ok: false, error: { ok: false, reason: 'ERR_INVALID_PAYLOAD', ...extraFailure } };
      }
      const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
      if (!check.ok) {
        return { ok: false, error: { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', ...extraFailure } };
      }
      return { ok: true, check };
    };
    const resolveBoundPluginIpc = (ev, payload, lookupBinding, notBoundReason, extraFailure = {}) => {
      const verified = verifyClaimedIpcPayload(ev, payload, extraFailure);
      if (!verified.ok) return verified;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? lookupBinding(wcId, pluginId) : null;
      if (!binding) {
        return { ok: false, error: { ok: false, reason: notBoundReason, ...extraFailure } };
      }
      return { ok: true, wcId, pluginId, binding };
    };
    const resolveConfigIpcContext = (ev, payload) => {
      if (!payload || typeof payload !== 'object') {
        return { ok: false, scopeId: '', reason: 'ERR_INVALID_PAYLOAD' };
      }
      const scopeId = typeof payload.scopeId === 'string' ? payload.scopeId : '';
      const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
      if (!check.ok) {
        return { ok: false, scopeId, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
      }
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      if (!pluginId || !scopeId) {
        return { ok: false, scopeId, reason: 'ERR_INVALID_PAYLOAD' };
      }
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? rendererInjector.getTrustedConfigBinding(wcId, pluginId) : null;
      if (!binding) {
        return { ok: false, scopeId, reason: 'ERR_CONFIG_BRIDGE_NOT_BOUND' };
      }
      return { ok: true, scopeId, binding };
    };
    return { handleIpcWithDiag, verifyClaimedIpcPayload, resolveBoundPluginIpc, resolveConfigIpcContext };
  }

  function registerSettingsAndConfigIpcHandlers(ipcHelpers) {
    const { handleIpcWithDiag, verifyClaimedIpcPayload, resolveConfigIpcContext } = ipcHelpers;

    handleIpcWithDiag(IPC_CHANNELS.PORTAL_CLAIM, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload);
      if (!verified.ok) return verified.error;
      return portalArbiter.setPluginClaim(ev.sender, payload.claimId, Boolean(payload.active));
    });

    handleIpcWithDiag(IPC_CHANNELS.SAVE_SETTINGS, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload, { snapshot: null });
      if (!verified.ok) return verified.error;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      const rawJson = typeof payload.rawJson === 'string' ? payload.rawJson : null;
      if (!pluginId || rawJson === null) {
        return { ok: false, reason: 'ERR_INVALID_PAYLOAD', snapshot: null };
      }
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? rendererInjector.getTrustedSettingsBinding(wcId, pluginId) : null;
      if (!binding) {
        return { ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', snapshot: null };
      }
      const writeFn =
        typeof settingsBridge.writeSnapshotForPluginAsync === 'function'
          ? settingsBridge.writeSnapshotForPluginAsync
          : settingsBridge.writeSnapshotForPlugin;
      return writeFn(binding.pluginId, binding, rawJson);
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_READ, (ev, payload) => {
      const ctx = resolveConfigIpcContext(ev, payload);
      if (!ctx.ok) {
        return { ok: false, scopeId: ctx.scopeId, status: CONFIG_SNAPSHOT_STATUSES.ERROR, data: null, rawText: null, sha256: null, reason: ctx.reason };
      }
      const readFn =
        typeof configBridge.readScopeForPluginAsync === 'function'
          ? configBridge.readScopeForPluginAsync
          : configBridge.readScopeForPlugin;
      return readFn(ctx.binding.pluginId, ctx.binding, ctx.scopeId);
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_WRITE, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload, { currentSha256: null, snapshot: null });
      if (!verified.ok) return verified.error;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      const scopeId = typeof payload.scopeId === 'string' ? payload.scopeId : '';
      const rawJson = typeof payload.rawJson === 'string' ? payload.rawJson : null;
      if (!pluginId || !scopeId || rawJson === null) {
        return { ok: false, reason: 'ERR_INVALID_PAYLOAD', currentSha256: null, snapshot: null };
      }
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? rendererInjector.getTrustedConfigBinding(wcId, pluginId) : null;
      if (!binding) {
        return { ok: false, reason: 'ERR_CONFIG_BRIDGE_NOT_BOUND', currentSha256: null, snapshot: null };
      }
      const opts = {};
      if (Object.hasOwn(payload, 'expectedSha256') && payload.expectedSha256 !== undefined) {
        opts.expectedSha256 = payload.expectedSha256;
      }
      return configBridge.writeScopeForPluginWithRefresh(binding.pluginId, binding, scopeId, rawJson, opts);
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_REFRESH, (ev, payload) => {
      const ctx = resolveConfigIpcContext(ev, payload);
      if (!ctx.ok) {
        return { ok: false, scopeId: ctx.scopeId, hostRefreshed: false, hostRefreshReason: ctx.reason, reason: ctx.reason };
      }
      return configBridge.refreshScopeForPlugin(ctx.binding.pluginId, ctx.binding, ctx.scopeId);
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_ACTION, (ev, payload) => {
      const actionId = payload && typeof payload.actionId === 'string' ? payload.actionId : '';
      const ctx = resolveConfigIpcContext(ev, payload);
      if (!ctx.ok) {
        return { ok: false, scopeId: ctx.scopeId, actionId, reason: ctx.reason };
      }
      if (!actionId) {
        return { ok: false, scopeId: ctx.scopeId, actionId: '', reason: 'ERR_INVALID_PAYLOAD' };
      }
      const actionPayload = payload.payload && typeof payload.payload === 'object' ? payload.payload : {};
      return configBridge.invokeActionForPlugin(ctx.binding.pluginId, ctx.binding, ctx.scopeId, actionId, actionPayload, {
        allowOpenExternal: true,
      });
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_LIST_BACKUPS, (ev, payload) => {
      const ctx = resolveConfigIpcContext(ev, payload);
      if (!ctx.ok) {
        return { ok: false, scopeId: ctx.scopeId, backups: [], reason: ctx.reason };
      }
      const listFn =
        typeof configBridge.listBackupsForPluginAsync === 'function'
          ? configBridge.listBackupsForPluginAsync
          : configBridge.listBackupsForPlugin;
      return listFn(ctx.binding.pluginId, ctx.binding, ctx.scopeId);
    });

    handleIpcWithDiag(IPC_CHANNELS.CONFIG_RESTORE_BACKUP, (ev, payload) => {
      const ctx = resolveConfigIpcContext(ev, payload);
      if (!ctx.ok) {
        return { ok: false, reason: ctx.reason, currentSha256: null, snapshot: null };
      }
      const restoreOpts = {};
      if (typeof payload.backupFileName === 'string' && payload.backupFileName.trim()) {
        restoreOpts.backupFileName = payload.backupFileName.trim();
      }
      if (Object.hasOwn(payload, 'expectedSha256') && payload.expectedSha256 !== undefined) {
        restoreOpts.expectedSha256 = payload.expectedSha256;
      }
      return configBridge.restoreBackupForPlugin(ctx.binding.pluginId, ctx.binding, ctx.scopeId, restoreOpts);
    });
  }

  function registerHostAdminIpcHandlers(ipcHelpers) {
    const { handleIpcWithDiag, verifyClaimedIpcPayload } = ipcHelpers;
    const handleClaimed = (channel, fn, extraFailure = {}) => {
      handleIpcWithDiag(channel, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', ...extraFailure };
        return fn(ev, payload);
      });
    };
    const handleClaimedObj = (channel, fn, extraFailure = null) => {
      const failExtra = extraFailure || { state: null };
      handleIpcWithDiag(channel, (ev, payload) => {
        const verified = verifyClaimedIpcPayload(ev, payload, failExtra);
        if (!verified.ok) return verified.error;
        return fn(ev, payload);
      });
    };

    handleClaimed(IPC_CHANNELS.HOST_ADMIN_STATE, () => hostAdminService.getStateAsync());
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF, (_ev, payload) =>
      typeof hostAdminService.setRemoteAddonPreferenceAsync === 'function'
        ? hostAdminService.setRemoteAddonPreferenceAsync(payload.pluginId, Boolean(payload.enabled))
        : hostAdminService.setRemoteAddonPreference(payload.pluginId, Boolean(payload.enabled))
    );
    handleClaimedObj(
      IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE,
      async (ev, payload) => {
        const res =
          typeof hostAdminService.setHostLocaleAsync === 'function'
            ? await hostAdminService.setHostLocaleAsync(payload.locale)
            : hostAdminService.setHostLocale(payload.locale);
        if (res && res.ok && res.hostLocale) {
          const senderWcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
          void Promise.resolve(
            rendererInjector.pushHostLocaleUpdate(res.hostLocale, { excludeWcId: senderWcId })
          ).catch((err) => {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_LOCALE_PUSH_ERR', err && err.code ? String(err.code) : 'ERR_HOST_LOCALE_PUSH_FAILED');
          });
        }
        return res;
      },
      { hostLocale: null }
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE, (_ev, payload) =>
      hostAdminService.configureRemoteBridge(payload.patch || {})
    );
    handleClaimed(
      IPC_CHANNELS.HOST_ADMIN_ROTATE_REMOTE_TOKEN,
      () =>
        typeof hostAdminService.rotateRemoteBridgeTokenAsync === 'function'
          ? hostAdminService.rotateRemoteBridgeTokenAsync()
          : hostAdminService.rotateRemoteBridgeToken(),
      { state: null }
    );
    handleClaimed(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_PAIRING_CODE, () =>
      typeof hostAdminService.copyRemotePairingCodeAsync === 'function'
        ? hostAdminService.copyRemotePairingCodeAsync()
        : hostAdminService.copyRemotePairingCode()
    );
    handleClaimed(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_BUNDLE_URL, () =>
      typeof hostAdminService.copyRemoteBundleUpdateUrlAsync === 'function'
        ? hostAdminService.copyRemoteBundleUpdateUrlAsync()
        : hostAdminService.copyRemoteBundleUpdateUrl()
    );
    handleClaimed(IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE, () => hostAdminService.rebuildRemoteBundle(), { state: null });
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON, (_ev, payload) =>
      hostAdminService.approveAddonTrust(payload.pluginId, {
        expectedRendererBundleSha256:
          typeof payload.expectedRendererBundleSha256 === 'string' ? payload.expectedRendererBundleSha256 : undefined,
        expectedMainHookBundleSha256:
          typeof payload.expectedMainHookBundleSha256 === 'string' ? payload.expectedMainHookBundleSha256 : undefined,
        requireExpectedHashes: true,
      })
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON, (_ev, payload) =>
      hostAdminService.revokeAddonTrust(payload.pluginId)
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB, (_ev, payload) =>
      hostAdminService.installAddonFromGitHub(payload.repoUrl, {
        ref: typeof payload.ref === 'string' ? payload.ref : null,
      })
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES, (_ev, payload) =>
      hostAdminService.checkUpdates({
        target: typeof payload.target === 'string' ? payload.target : UPDATE_TARGETS.ALL,
        pluginId: typeof payload.pluginId === 'string' ? payload.pluginId : null,
      })
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE, (_ev, payload) =>
      hostAdminService.applyHostUpdate({ ref: typeof payload.ref === 'string' ? payload.ref : null })
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE, (_ev, payload) =>
      hostAdminService.applyPluginUpdate(payload.pluginId, {
        ref: typeof payload.ref === 'string' ? payload.ref : null,
      })
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE, (_ev, payload) =>
      typeof hostAdminService.bindPluginUpdateSourceAsync === 'function'
        ? hostAdminService.bindPluginUpdateSourceAsync(payload.pluginId, payload.repoUrl)
        : hostAdminService.bindPluginUpdateSource(payload.pluginId, payload.repoUrl)
    );
    handleClaimedObj(IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES, (_ev, payload) =>
      typeof hostAdminService.updateTrustedSourcesAsync === 'function'
        ? hostAdminService.updateTrustedSourcesAsync(payload.patch || {})
        : hostAdminService.updateTrustedSources(payload.patch || {})
    );
  }

  function registerPluginUpdateIpcHandlers(ipcHelpers) {
    const { handleIpcWithDiag, verifyClaimedIpcPayload } = ipcHelpers;
    const resolveActivePluginForUpdateIpcAsync = async (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload, { supported: true });
      if (!verified.ok) return verified;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId.trim() : '';
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      if (!pluginId || wcId === null || !rendererInjector.isPluginActiveInWindow(wcId, pluginId)) {
        return { ok: false, error: { ok: false, supported: true, reason: 'ERR_PLUGIN_UPDATES_NOT_BOUND' } };
      }
      let pendingTrustApproval;
      if (typeof hostAdminService.isPluginPendingTrustApprovalAsync === 'function') {
        pendingTrustApproval = Boolean(await hostAdminService.isPluginPendingTrustApprovalAsync(pluginId));
      } else if (typeof hostAdminService.isPluginPendingTrustApproval === 'function') {
        pendingTrustApproval = Boolean(hostAdminService.isPluginPendingTrustApproval(pluginId));
      } else {
        const adminState = await hostAdminService.getStateAsync();
        const addonRec = Array.isArray(adminState.addons) ? adminState.addons.find((a) => a.pluginId === pluginId) : null;
        pendingTrustApproval = Boolean(
          addonRec && addonRec.trustLevel === TRUST_LEVELS.TRUSTED && addonRec.trustApproved === false
        );
      }
      return { ok: true, pluginId, pendingTrustApproval };
    };

    handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_STATUS, async (ev, payload) => {
      const resolved = await resolveActivePluginForUpdateIpcAsync(ev, payload);
      if (!resolved.ok) return resolved.error;
      return typeof updateManager.getPluginSelfUpdateStatusAsync === 'function'
        ? updateManager.getPluginSelfUpdateStatusAsync(resolved.pluginId, {
            pendingTrustApproval: resolved.pendingTrustApproval,
          })
        : updateManager.getPluginSelfUpdateStatus(resolved.pluginId, {
            pendingTrustApproval: resolved.pendingTrustApproval,
          });
    });

    handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_CHECK, async (ev, payload) => {
      const resolved = await resolveActivePluginForUpdateIpcAsync(ev, payload);
      if (!resolved.ok) return resolved.error;
      return updateManager.checkPluginSelfUpdate(resolved.pluginId, {
        pendingTrustApproval: resolved.pendingTrustApproval,
      });
    });

    handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_REQUEST, async (ev, payload) => {
      const resolved = await resolveActivePluginForUpdateIpcAsync(ev, payload);
      if (!resolved.ok) return resolved.error;
      return updateManager.requestPluginSelfUpdate(resolved.pluginId);
    });
  }

  function registerNetAndUtilityIpcHandlers(ipcHelpers) {
    const { handleIpcWithDiag, verifyClaimedIpcPayload } = ipcHelpers;
    const { validateRawUrlSyntax } = require('../../core/net-policy');

    const resolveVerifiedLoopbackNetContext = (ev, payload, extraFailure = {}) => {
      const verified = verifyClaimedIpcPayload(ev, payload, extraFailure);
      if (!verified.ok) return verified;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      if (!pluginId) {
        return { ok: false, error: { ok: false, reason: 'ERR_INVALID_PAYLOAD', ...extraFailure } };
      }
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? rendererInjector.getPluginNetBinding(wcId, pluginId) : null;
      if (!binding) {
        return { ok: false, error: { ok: false, reason: 'ERR_NET_NOT_DECLARED', ...extraFailure } };
      }
      if (binding.allowLoopback !== true) {
        return { ok: false, error: { ok: false, reason: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED', ...extraFailure } };
      }
      return { ok: true, binding };
    };

    handleIpcWithDiag(IPC_CHANNELS.NET_FETCH, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload);
      if (!verified.ok) return verified.error;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      const url = typeof payload.url === 'string' ? payload.url : '';
      if (!pluginId || !url) return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const binding = wcId !== null ? rendererInjector.getPluginNetBinding(wcId, pluginId) : null;
      if (!binding) return { ok: false, reason: 'ERR_NET_NOT_DECLARED' };
      const secretsBinding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
      const rawReqId = typeof payload.requestId === 'string' && payload.requestId ? payload.requestId : null;
      if (rawReqId && rawReqId.length > 128) return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
      const scopedRequestId = wcId !== null && rawReqId ? `${wcId}:${binding.pluginId}:${rawReqId}` : rawReqId || undefined;
      return netFetchBroker.fetchForPlugin(
        { ...binding, secretsBinding },
        url,
        {
          method: payload.method,
          headers: payload.headers,
          secretHeaders: payload.secretHeaders,
          body: payload.body,
          timeoutMs: payload.timeoutMs,
          requestId: scopedRequestId,
        }
      );
    });

    handleIpcWithDiag(IPC_CHANNELS.NET_FETCH_ABORT, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload, { aborted: false });
      if (!verified.ok) return verified.error;
      const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
      const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
      const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
      if (wcId === null || !pluginId || !requestId || requestId.length > 128) {
        return { ok: false, aborted: false, reason: 'ERR_INVALID_PAYLOAD' };
      }
      const binding = rendererInjector.getPluginNetBinding(wcId, pluginId);
      if (!binding) return { ok: false, aborted: false, reason: 'ERR_NET_NOT_DECLARED' };
      return { ok: true, aborted: netFetchBroker.abortRequest(`${wcId}:${binding.pluginId}:${requestId}`) };
    });

    handleIpcWithDiag(IPC_CHANNELS.NET_PORT_RESOLVE, (ev, payload) => {
      const ctx = resolveVerifiedLoopbackNetContext(ev, payload);
      if (!ctx.ok) return ctx.error;
      return portAllocator.resolveForPlugin(ctx.binding, payload.target, { includeToken: false });
    });

    handleIpcWithDiag(IPC_CHANNELS.NET_PORT_ALLOCATE, (ev, payload) => {
      const ctx = resolveVerifiedLoopbackNetContext(ev, payload);
      if (!ctx.ok) return ctx.error;
      const opts = payload.options && typeof payload.options === 'object' ? payload.options : {};
      return portAllocator.allocateForPlugin(ctx.binding, payload.target, {
        forceRotate: Boolean(ownProp(payload, 'forceRotate') || ownProp(opts, 'forceRotate')),
        includeToken: false,
      });
    });

    handleIpcWithDiag(IPC_CHANNELS.NET_PORT_RELEASE, (ev, payload) => {
      const ctx = resolveVerifiedLoopbackNetContext(ev, payload, { released: false });
      if (!ctx.ok) return ctx.error;
      return portAllocator.releaseForPlugin(ctx.binding, payload.target);
    });

    handleIpcWithDiag(IPC_CHANNELS.NET_PORT_LIST, (ev, payload) => {
      const ctx = resolveVerifiedLoopbackNetContext(ev, payload, { ports: [] });
      if (!ctx.ok) return ctx.error;
      return portAllocator.listForPlugin(ctx.binding, { includeToken: false });
    });

    handleIpcWithDiag(IPC_CHANNELS.CLIPBOARD_WRITE, (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload);
      if (!verified.ok) return verified.error;
      if (typeof payload.text !== 'string' || Buffer.byteLength(payload.text, 'utf8') > 262144) {
        return { ok: false, reason: 'ERR_INVALID_CLIPBOARD_TEXT' };
      }
      if (typeof writeClipboardText !== 'function') {
        return { ok: false, reason: 'ERR_CLIPBOARD_UNAVAILABLE' };
      }
      try {
        writeClipboardText(payload.text);
        return { ok: true, reason: null };
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_CLIPBOARD_WRITE_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'CLIPBOARD_WRITE_ERR', code);
        return { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' };
      }
    });

    handleIpcWithDiag(IPC_CHANNELS.OPEN_EXTERNAL, async (ev, payload) => {
      const verified = verifyClaimedIpcPayload(ev, payload);
      if (!verified.ok) return verified.error;
      const syntax = validateRawUrlSyntax(typeof payload.url === 'string' ? payload.url : '');
      if (!syntax.ok) return { ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' };
      const parsed = URL.parse(syntax.url);
      if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
        return { ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' };
      }
      if (typeof openExternalUrl !== 'function') {
        return { ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' };
      }
      try {
        await Promise.resolve(openExternalUrl(`${parsed.origin}${parsed.pathname}${parsed.search}`));
        return { ok: true, reason: null };
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_OPEN_EXTERNAL_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'OPEN_EXTERNAL_ERR', code);
        return { ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' };
      }
    });

    handleIpcWithDiag(IPC_CHANNELS.PING, (ev, payload) => {
      const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
      if (!check.ok) return { ok: false, reason: check.reason };
      return { ok: true, docGenId: check.docGenId, worldId };
    });
  }

  function registerSecretsAndStorageIpcHandlers(ipcHelpers) {
    const { handleIpcWithDiag, resolveBoundPluginIpc } = ipcHelpers;
    const lookupSecrets = (wcId, pluginId) => rendererInjector.getTrustedSecretsBinding(wcId, pluginId);
    const lookupStorage = (wcId, pluginId) => rendererInjector.getPluginStorageBinding(wcId, pluginId);

    handleIpcWithDiag(IPC_CHANNELS.SECRETS_SET, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupSecrets, 'ERR_SECRETS_NOT_DECLARED');
      if (!ctx.ok) return ctx.error;
      const setFn =
        typeof secretsVault.setSecretAsync === 'function' ? secretsVault.setSecretAsync : secretsVault.setSecret;
      return setFn(ctx.binding.pluginId, ctx.binding, payload.key, payload.value);
    });

    handleIpcWithDiag(IPC_CHANNELS.SECRETS_GET, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupSecrets, 'ERR_SECRETS_NOT_DECLARED', {
        exists: false,
        value: undefined,
      });
      if (!ctx.ok) return ctx.error;
      const getFn =
        typeof secretsVault.getSecretAsync === 'function' ? secretsVault.getSecretAsync : secretsVault.getSecret;
      return getFn(ctx.binding.pluginId, ctx.binding, payload.key);
    });

    handleIpcWithDiag(IPC_CHANNELS.SECRETS_HAS, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupSecrets, 'ERR_SECRETS_NOT_DECLARED', { exists: false });
      if (!ctx.ok) return ctx.error;
      const hasFn =
        typeof secretsVault.hasSecretAsync === 'function' ? secretsVault.hasSecretAsync : secretsVault.hasSecret;
      return hasFn(ctx.binding.pluginId, ctx.binding, payload.key);
    });

    handleIpcWithDiag(IPC_CHANNELS.SECRETS_DELETE, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupSecrets, 'ERR_SECRETS_NOT_DECLARED', { deleted: false });
      if (!ctx.ok) return ctx.error;
      const delFn =
        typeof secretsVault.deleteSecretAsync === 'function'
          ? secretsVault.deleteSecretAsync
          : secretsVault.deleteSecret;
      return delFn(ctx.binding.pluginId, ctx.binding, payload.key);
    });

    handleIpcWithDiag(IPC_CHANNELS.SECRETS_LIST, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupSecrets, 'ERR_SECRETS_NOT_DECLARED', { keys: [] });
      if (!ctx.ok) return ctx.error;
      const listFn =
        typeof secretsVault.listSecretKeysAsync === 'function'
          ? secretsVault.listSecretKeysAsync
          : secretsVault.listSecretKeys;
      return listFn(ctx.binding.pluginId, ctx.binding);
    });

    handleIpcWithDiag(IPC_CHANNELS.STORAGE_READ, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupStorage, 'ERR_STORAGE_PLUGIN_NOT_BOUND', { data: null });
      if (!ctx.ok) return ctx.error;
      const readFn =
        typeof pluginStorageStore.readBucketAsync === 'function'
          ? pluginStorageStore.readBucketAsync
          : pluginStorageStore.readBucket;
      return readFn(ctx.binding.pluginId, { maxBytes: ctx.binding.maxBytes });
    });

    handleIpcWithDiag(IPC_CHANNELS.STORAGE_WRITE, (ev, payload) => {
      const ctx = resolveBoundPluginIpc(ev, payload, lookupStorage, 'ERR_STORAGE_PLUGIN_NOT_BOUND', {
        data: null,
        sha256: null,
      });
      if (!ctx.ok) return ctx.error;
      const writeFn =
        typeof pluginStorageStore.writeBucketAsync === 'function'
          ? pluginStorageStore.writeBucketAsync
          : pluginStorageStore.writeBucket;
      return writeFn(ctx.binding.pluginId, payload.rawJson, { maxBytes: ctx.binding.maxBytes });
    });
  }

  function registerIpcHandlers() {
    if (ipcRegistered || !ipcMain) return;
    ipcRegistered = true;
    registerSyncIpcListeners();
    if (typeof ipcMain.handle !== 'function') return;
    const ipcHelpers = createIpcHelperContext();
    registerSettingsAndConfigIpcHandlers(ipcHelpers);
    registerHostAdminIpcHandlers(ipcHelpers);
    registerPluginUpdateIpcHandlers(ipcHelpers);
    registerNetAndUtilityIpcHandlers(ipcHelpers);
    registerSecretsAndStorageIpcHandlers(ipcHelpers);
  }

  function attachWebContents(contents) {
    if (disposed || !contents) return;
    portalArbiter.attachWebContentsLifecycle(contents);
    rendererInjector.attachWebContents(contents);
  }

  let started = false;
  let disposed = false;
  let disposePromise = null;
  let initialMainHookReconcileScheduled = false;
  let onWebContentsCreated = null;
  let onWillQuit = null;

  let mainHookReconcileQueue = Promise.resolve();

  function runMainHookReconcile() {
    if (disposed) return Promise.resolve();
    initialMainHookReconcileScheduled = true;
    const run = mainHookReconcileQueue.then(async () => {
      if (disposed) return;
      const [plan, policy] = await Promise.all([planCurrentAddonsAsync(), readCurrentPolicyAsync()]);
      if (disposed) return;
      const active = plan.active;
      try {
        await portAllocator.reconcileActiveAddons(active, policy, { strictTrustPolicy });
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_RECONCILE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_PORT_ALLOC_RECONCILE_FAILED');
      }
      if (disposed) return;
      return mainHookRunner.reconcile(active, policy);
    });
    mainHookReconcileQueue = run.catch((err) => {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_QUEUE_ERR', err && err.code ? String(err.code) : 'ERR_MAIN_HOOK_QUEUE_FAILED');
    });
    return run;
  }

  function start() {
    if (started) return controller;
    started = true;

    // 1. Install PortalArbiter BEFORE app.whenReady() so we capture host's portal overlay channel
    portalArbiter.install();
    // 1b. Install Layer-1 fail-open update survival hook BEFORE updater module loads
    updateSurvivalHook.install();
    // 2. Register host v2 IPC endpoints
    registerIpcHandlers();
    // 3. Schedule defaultSession preload registration strictly AFTER app.whenReady()
    preloadRegistrar.ensureRegistered().catch((err) => {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'PRELOAD_SCHEDULE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_PRELOAD_SCHEDULE_FAILED');
    });
    // 4. Observe web-contents-created for eligible defaultSession webContents
    if (app && typeof app.on === 'function') {
      onWebContentsCreated = (_ev, contents) => {
        attachWebContents(contents);
      };
      onWillQuit = () => {
        Promise.resolve(controller.dispose()).catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'WILL_QUIT_DISPOSE_ERR', err && err.code ? String(err.code) : 'ERR_DISPOSE_FAILED');
        });
      };
      app.on('web-contents-created', onWebContentsCreated);
      app.whenReady().then(async () => {
        if (disposed) return;
        if (!initialMainHookReconcileScheduled) {
          try {
            await runMainHookReconcile();
          } catch (err) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_READY_RECONCILE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_MAIN_READY_RECONCILE_FAILED');
          }
        }
        if (disposed) return;
        remoteBridgeServer.startIfEnabled().catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_AUTOSTART_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_REMOTE_BRIDGE_AUTOSTART_FAILED');
        });
        updateManager.startScheduler();
      }).catch((readyErr) => {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.ERROR,
          'APP_WHEN_READY_ERR',
          readyErr && typeof readyErr.code === 'string' ? readyErr.code : 'ERR_APP_WHEN_READY_FAILED'
        );
      });
      app.on('will-quit', onWillQuit);
    }

    return controller;
  }

  const controller = Object.freeze({
    start,
    attachWebContents,
    reconcileMainHooks: () => runMainHookReconcile(),
    collectRendererErrors: () => rendererInjector.collectRendererErrors(),
    getDiagnostics: () => diagnostics.slice(),
    getAddonLifecycleStates: () => Object.fromEntries(lifecycleStates.entries()),
    getPortalArbiterStatus: () => portalArbiter.getStatus(),
    getUpdateSurvivalStatus: () => updateSurvivalHook.getStatus(),
    getPreloadStatus: () => preloadRegistrar.getStatus(),
    getSettingsBridgeStatus: () => settingsBridge.getStatus(),
    getConfigBridgeStatus: () => configBridge.getStatus(),
    getSecretsVaultStatus: () => secretsVault.getStatus(),
    getPluginStorageStatus: () => pluginStorageStore.getStatus(),
    getPortAllocatorStatus: () => portAllocator.getStatus(),
    getRemoteBridgeStatus: (opts) => remoteBridgeServer.getStatus(opts),
    configureRemoteBridge: (patch) => hostAdminService.configureRemoteBridge(patch),
    rotateRemoteBridgeToken: () => hostAdminService.rotateRemoteBridgeToken(),
    copyRemoteBundleUpdateUrl: () => hostAdminService.copyRemoteBundleUpdateUrl(),
    rebuildRemoteBundle: () => hostAdminService.rebuildRemoteBundle(),
    getHostAdminState: () => hostAdminService.getState(),
    getHostLocale: () => hostAdminService.getHostLocale(),
    setHostLocale: (locale) => hostAdminService.setHostLocale(locale),
    setRemoteAddonPreference: (pluginId, enabled) => hostAdminService.setRemoteAddonPreference(pluginId, enabled),
    approveAddonTrust: (pluginId, opts) => hostAdminService.approveAddonTrust(pluginId, opts),
    revokeAddonTrust: (pluginId) => hostAdminService.revokeAddonTrust(pluginId),
    installAddonFromGitHub: (repoUrl, opts) => hostAdminService.installAddonFromGitHub(repoUrl, opts),
    getUpdateStatus: () => updateManager.getCachedState(),
    checkUpdates: (opts) => hostAdminService.checkUpdates(opts),
    applyHostUpdate: (opts) => hostAdminService.applyHostUpdate(opts),
    applyPluginUpdate: (pluginId, opts) => hostAdminService.applyPluginUpdate(pluginId, opts),
    bindPluginUpdateSource: (pluginId, repoUrl) => hostAdminService.bindPluginUpdateSource(pluginId, repoUrl),
    updateTrustedSources: (patch) => hostAdminService.updateTrustedSources(patch),
    refreshSettingsBridge: () => settingsBridge.refreshNow(),
    dispose: () => {
      if (disposePromise) return disposePromise;
      disposed = true;
      const runSyncCleanup = (diagCode, fn) => {
        try {
          fn();
        } catch (err) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, diagCode, err && err.code ? String(err.code) : 'ERR_DISPOSE_FAILED');
        }
      };
      if (app && typeof app.removeListener === 'function') {
        if (onWebContentsCreated) {
          const listener = onWebContentsCreated;
          onWebContentsCreated = null;
          runSyncCleanup('APP_REMOVE_WC_LISTENER_ERR', () => app.removeListener('web-contents-created', listener));
        }
        if (onWillQuit) {
          const listener = onWillQuit;
          onWillQuit = null;
          runSyncCleanup('APP_REMOVE_QUIT_LISTENER_ERR', () => app.removeListener('will-quit', listener));
        }
      }
      if (ipcMain) {
        if (typeof ipcMain.removeHandler === 'function') {
          while (registeredHandleChannels.length > 0) {
            const ch = registeredHandleChannels.pop();
            runSyncCleanup('IPC_REMOVE_HANDLER_ERR', () => ipcMain.removeHandler(ch));
          }
        } else {
          registeredHandleChannels.length = 0;
        }
        if (typeof ipcMain.removeListener === 'function') {
          while (registeredSyncListeners.length > 0) {
            const [ch, listener] = registeredSyncListeners.pop();
            runSyncCleanup('IPC_REMOVE_LISTENER_ERR', () => ipcMain.removeListener(ch, listener));
          }
        } else {
          registeredSyncListeners.length = 0;
        }
      }
      ipcRegistered = false;
      runSyncCleanup('RENDERER_INJECTOR_DISPOSE_ERR', () => rendererInjector.dispose());
      runSyncCleanup('PRELOAD_UNREGISTER_ERR', () => preloadRegistrar.unregister());
      const updateDone = Promise.resolve()
        .then(() => updateManager.dispose())
        .catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_MANAGER_DISPOSE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_UPDATE_MANAGER_DISPOSE_FAILED');
        });
      const bridgeDone = Promise.resolve()
        .then(() => remoteBridgeServer.dispose())
        .catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_DISPOSE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_REMOTE_BRIDGE_DISPOSE_FAILED');
        });
      runSyncCleanup('UPDATE_SURVIVAL_DISPOSE_ERR', () => updateSurvivalHook.dispose());
      runSyncCleanup('SETTINGS_BRIDGE_DISPOSE_ERR', () => settingsBridge.dispose());
      runSyncCleanup('PORTAL_ARBITER_DISPOSE_ERR', () => portalArbiter.dispose());
      const hooksDone = Promise.resolve()
        .then(() => mainHookRunner.disposeAll())
        .catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_DISPOSE_ERR', err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : 'ERR_MAIN_HOOK_DISPOSE_FAILED');
        });
      disposePromise = Promise.all([updateDone, bridgeDone, hooksDone]).then(async ([, , hookResult]) => {
        try {
          await portAllocator.dispose();
        } catch (err) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_DISPOSE_ERR', err && err.code ? String(err.code) : 'ERR_PORT_ALLOC_DISPOSE_FAILED');
        }
        return hookResult;
      });
      return disposePromise;
    },
  });

  return controller;
}

/**
 * Bootstraps Extenra inside an Electron host `app` instance before `app.whenReady()`.
 *
 * @param {object} app - Electron `app` object.
 * @param {Record<string, unknown>} cfg
 * @param {Record<string, unknown>} [deps={}]
 * @returns {Record<string, unknown>}
 */
function initMain(app, cfg, deps = {}) {
  if (globalThis[MAIN_INIT_SYMBOL]) {
    return globalThis[MAIN_INIT_SYMBOL];
  }
  const controller = createHostRuntimeController(cfg, { ...deps, app });
  globalThis[MAIN_INIT_SYMBOL] = controller;
  controller.start();
  return controller;
}

module.exports = {
  loadRawManifestsFromDir,
  createHostRuntimeController,
  initMain,
};
