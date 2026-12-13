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
const { TRUST_LEVELS, CONFIG_SNAPSHOT_STATUSES } = require('../../core/domain-enums');
const { parseSafeJson } = require('../shared/safe-json');
const { createPreloadRegistrar } = require('./preload-registrar');
const { createHostOriginResolver } = require('./host-origin-resolver');
const { createPortalArbiter } = require('./portal-arbiter');
const { loadTrustPolicyFile } = require('./trust-verifier');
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
const { planAddonExecution } = require('../../core/lifecycle-coordinator');
const { createNodeFileSystemPort } = require('../../adapters/node-fs-port');
const { isPluginEnabledInConfig } = require('../../adapters/electron/config-reader');
const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  lstatSafeNoFollow,
  readFileBoundedNoFollowSync,
} = require('./fs-safety');

/**
 * Loads raw manifests from dir.
 *
 * @param {string} addonsDir
 * @returns {Record<string, unknown>}
 */
function loadRawManifestsFromDir(addonsDir) {
  const entries = [];
  if (!addonsDir || typeof addonsDir !== 'string' || isUnsafePlatformPath(addonsDir)) {
    return entries;
  }
  try {
    if (hasUnsafeAncestorDirectory(addonsDir)) return entries;
    const dirStat = lstatSafeNoFollow(addonsDir);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return entries;
  } catch (_dirErr) {
    return entries;
  }
  let names = [];
  try {
    names = fs.readdirSync(addonsDir).sort((a, b) => (a < b ? -1 : Number(a > b)));
  } catch (_err) {
    return entries;
  }
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const full = path.join(addonsDir, name);
    try {
      const readRes = readFileBoundedNoFollowSync(full, { maxBytes: 512 * 1024, encoding: 'utf8' });
      if (!readRes.ok) continue;
      const manifest = parseSafeJson(readRes.text || '');
      entries.push({ source: full, manifest });
    } catch (err) {
      entries.push({
        source: full,
        manifest: null,
        parseError: err && err.message ? err.message : String(err),
      });
    }
  }
  return entries;
}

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

  const profile = cfg.profile || {};
  const strictTrustPolicy = cfg.strictTrustPolicy !== false;
  const worldId =
    Number.isInteger(cfg.isolatedWorldId) && cfg.isolatedWorldId > 0 && cfg.isolatedWorldId !== 999
      ? cfg.isolatedWorldId
      : ISOLATED_WORLD_ID;

  function resolveDefaultAsset(relFromDistRoot, relFromSrcRuntimeMain) {
    const fromDist = path.resolve(__dirname, '..', '..', '..', relFromDistRoot);
    const st = !isUnsafePlatformPath(fromDist) && !hasUnsafeAncestorDirectory(fromDist) ? lstatSafeNoFollow(fromDist) : null;
    if (st && !st.isSymbolicLink() && st.isFile() && !(typeof st.nlink === 'number' && st.nlink > 1)) {
      return fromDist;
    }
    return path.resolve(__dirname, relFromSrcRuntimeMain);
  }

  const preloadPath =
    cfg.preloadBridgePath || resolveDefaultAsset('preload/preload-bridge.cjs', '../preload/preload-bridge.js');
  const kernelBundlePath =
    cfg.kernelBundlePath || resolveDefaultAsset('renderer/kernel-bundle.cjs', '../renderer/kernel-bundle.cjs');

  let cachedKernelSource = typeof cfg.kernelBundleSource === 'string' ? cfg.kernelBundleSource : null;
  function readKernelSource() {
    if (cachedKernelSource !== null) return cachedKernelSource;
    const readRes = readFileBoundedNoFollowSync(kernelBundlePath, {
      maxBytes: 10 * 1024 * 1024,
      encoding: 'utf8',
    });
    if (readRes.ok && typeof readRes.text === 'string') {
      cachedKernelSource = readRes.text;
      return cachedKernelSource;
    }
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
    if (!res.ok) recordDiag('warn', res.reason, res.error || '');
    return res.policy;
  }

  function planCurrentAddons() {
    const rawEntries = loadRawManifestsFromDir(addonsDir);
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

  const portalArbiter = createPortalArbiter({
    ipcMain,
    portalBridge: profile.portalBridge || null,
    recordDiag,
  });

  const updateSurvivalHook = createUpdateSurvivalHook({
    updateSurvival: profile.updateSurvival || null,
    hostDataDir: settingsDataDir,
    platform: deps.platform || process.platform,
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
  });

  let rendererInjectorRef = null;

  const triggerPolicyOrAddonsChanged = async () => {
    if (remoteBridgeServerRef && typeof remoteBridgeServerRef.invalidatePluginCache === 'function') {
      remoteBridgeServerRef.invalidatePluginCache();
    }
    try {
      await runMainHookReconcile();
    } catch (err) {
      recordDiag('warn', 'POLICY_RECONCILE_MAIN_HOOK_ERR', err && err.message ? err.message : String(err));
    }
    if (rendererInjectorRef && typeof rendererInjectorRef.reconcileAllWindows === 'function') {
      try {
        await rendererInjectorRef.reconcileAllWindows();
      } catch (err) {
        recordDiag('warn', 'POLICY_RECONCILE_RENDERER_ERR', err && err.message ? err.message : String(err));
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
    onPolicyOrAddonsChanged: triggerPolicyOrAddonsChanged,
    onUpdateAvailable: (payload) => {
      if (rendererInjectorRef && typeof rendererInjectorRef.pushUpdateStatus === 'function') {
        Promise.resolve(rendererInjectorRef.pushUpdateStatus(payload)).catch(() => {});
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
    resolveDynamicLoopbackPorts: (binding) => {
      if (!binding || !binding.allowLoopback || typeof binding.pluginId !== 'string') return [];
      const declared = Array.isArray(binding.localLoopback) ? binding.localLoopback : [];
      if (!declared.some((entry) => typeof entry === 'string')) return [];
      if (!hostAdminServiceRef || typeof hostAdminServiceRef.getPluginNetApprovals !== 'function') return [];
      const approvals = hostAdminServiceRef.getPluginNetApprovals(binding.pluginId);
      return Array.isArray(approvals && approvals.loopbackPorts) ? approvals.loopbackPorts : [];
    },
    resolveDynamicHttpsHosts: (binding) => {
      if (!binding || !binding.userApprovedHttps || typeof binding.pluginId !== 'string') return [];
      if (!hostAdminServiceRef || typeof hostAdminServiceRef.getPluginNetApprovals !== 'function') return [];
      const approvals = hostAdminServiceRef.getPluginNetApprovals(binding.pluginId);
      return Array.isArray(approvals && approvals.approvedHttpsHosts) ? approvals.approvedHttpsHosts : [];
    },
    resolvePluginSecret: (pluginId, secretKey, binding) => {
      if (!binding || !binding.secretsBinding) {
        return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
      }
      return secretsVault.resolveSecretForHost(pluginId, binding.secretsBinding, secretKey);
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
    allowedOrigins: Array.isArray(profile.remoteAllowedOrigins) ? profile.remoteAllowedOrigins : [],
    allowLoopbackOrigin: Boolean(cfg.allowLoopbackBridgeOrigin),
    strictTrustPolicy,
    planCurrentAddons,
    readCurrentPolicy,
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
    loadRawManifests: loadRawManifestsFromDir,
    planDesktopAddons: planCurrentAddons,
    readCurrentPolicy,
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
    kernelBundleSource: readKernelSource,
    originResolver,
    profile,
    configScopes: cfg.configScopes || {},
    hostVersion: cfg.hostVersion || HOST_VERSION,
    worldId,
    strictTrustPolicy,
    rendererExecTimeoutMs: cfg.rendererExecTimeoutMs || 10000,
    planProvider: planCurrentAddons,
    policyProvider: readCurrentPolicy,
    hostLocaleProvider: () => hostAdminService.getHostLocale(),
    settingsBridge,
    pluginStorageStore,
    recordDiag,
    lifecycleStates,
  });
  rendererInjectorRef = rendererInjector;

  let ipcRegistered = false;
  function registerIpcHandlers() {
    if (ipcRegistered || !ipcMain) return;
    ipcRegistered = true;

    if (typeof ipcMain.on === 'function') {
      ipcMain.on(IPC_CHANNELS.VERIFY_FRAME, (ev) => {
        try {
          const decision = originResolver.verifyFrameEvent(ev);
          ev.returnValue = decision && decision.ok ? { ...decision, worldId } : decision;
        } catch (err) {
          recordDiag('warn', 'VERIFY_FRAME_ERR', err && err.message ? err.message : String(err));
          ev.returnValue = { ok: false, reason: 'ERR_VERIFY_FRAME_INTERNAL' };
        }
      });

      ipcMain.on(IPC_CHANNELS.CLAIM_NONCE, (ev, nonce) => {
        try {
          ev.returnValue = originResolver.consumeClaimNonce(ev, nonce);
        } catch (err) {
          recordDiag('warn', 'CLAIM_NONCE_ERR', err && err.message ? err.message : String(err));
          ev.returnValue = { ok: false, reason: 'ERR_CLAIM_NONCE_INTERNAL' };
        }
      });

      ipcMain.on(IPC_CHANNELS.REPORT_ERROR, (ev, payload) => {
        if (!payload || typeof payload !== 'object') return;
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) return;
        rendererInjector.recordRendererError(payload.pluginId, payload.detail);
      });
    }

    if (typeof ipcMain.handle === 'function') {
      const { normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
      const { validateRawUrlSyntax } = require('../../core/net-policy');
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
      };

      handleIpcWithDiag(IPC_CHANNELS.PORTAL_CLAIM, (ev, payload) => {
        if (!payload || typeof payload !== 'object') return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        return portalArbiter.setPluginClaim(ev.sender, payload.claimId, Boolean(payload.active));
      });

      handleIpcWithDiag(IPC_CHANNELS.SAVE_SETTINGS, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', snapshot: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', snapshot: null };
        }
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
        if (!payload || typeof payload !== 'object') {
          return { ok: false, scopeId: '', status: CONFIG_SNAPSHOT_STATUSES.ERROR, data: null, rawText: null, sha256: null, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return {
            ok: false,
            scopeId: typeof payload.scopeId === 'string' ? payload.scopeId : '',
            status: CONFIG_SNAPSHOT_STATUSES.ERROR,
            data: null,
            rawText: null,
            sha256: null,
            reason: check.reason || 'ERR_INVALID_PAYLOAD',
          };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const scopeId = typeof payload.scopeId === 'string' ? payload.scopeId : '';
        if (!pluginId || !scopeId) {
          return { ok: false, scopeId, status: CONFIG_SNAPSHOT_STATUSES.ERROR, data: null, rawText: null, sha256: null, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedConfigBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, scopeId, status: CONFIG_SNAPSHOT_STATUSES.ERROR, data: null, rawText: null, sha256: null, reason: 'ERR_CONFIG_BRIDGE_NOT_BOUND' };
        }
        return configBridge.readScopeForPlugin(binding.pluginId, binding, scopeId);
      });

      handleIpcWithDiag(IPC_CHANNELS.CONFIG_WRITE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', currentSha256: null, snapshot: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', currentSha256: null, snapshot: null };
        }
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

      function resolveConfigIpcContext(ev, payload) {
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
      }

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
        return configBridge.listBackupsForPlugin(ctx.binding.pluginId, ctx.binding, ctx.scopeId);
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

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_STATE, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        return hostAdminService.getState();
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_SET_REMOTE_PREF, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.setRemoteAddonPreference(payload.pluginId, Boolean(payload.enabled));
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_SET_HOST_LOCALE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', hostLocale: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', hostLocale: null };
        }
        const res = hostAdminService.setHostLocale(payload.locale);
        if (res && res.ok && res.hostLocale) {
          const senderWcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
          Promise.resolve(
            rendererInjector.pushHostLocaleUpdate(res.hostLocale, { excludeWcId: senderWcId })
          ).catch(() => {});
        }
        return res;
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_CONFIGURE_REMOTE_BRIDGE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.configureRemoteBridge(payload.patch || {});
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_ROTATE_REMOTE_TOKEN, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.rotateRemoteBridgeToken();
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_PAIRING_CODE, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        return hostAdminService.copyRemotePairingCode();
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_COPY_REMOTE_BUNDLE_URL, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        return hostAdminService.copyRemoteBundleUpdateUrl();
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_REBUILD_REMOTE_BUNDLE, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.rebuildRemoteBundle();
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_APPROVE_ADDON, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.approveAddonTrust(payload.pluginId, {
          expectedRendererSha256:
            typeof payload.expectedRendererSha256 === 'string' ? payload.expectedRendererSha256 : undefined,
          expectedMainHookBundleSha256:
            typeof payload.expectedMainHookBundleSha256 === 'string'
              ? payload.expectedMainHookBundleSha256
              : undefined,
          requireExpectedHashes: true,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_REVOKE_ADDON, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.revokeAddonTrust(payload.pluginId);
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_INSTALL_GITHUB, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.installAddonFromGitHub(payload.repoUrl, {
          ref: typeof payload.ref === 'string' ? payload.ref : null,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_CHECK_UPDATES, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.checkUpdates({
          target: typeof payload.target === 'string' ? payload.target : 'all',
          pluginId: typeof payload.pluginId === 'string' ? payload.pluginId : null,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_APPLY_HOST_UPDATE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.applyHostUpdate({
          ref: typeof payload.ref === 'string' ? payload.ref : null,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_APPLY_PLUGIN_UPDATE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.applyPluginUpdate(payload.pluginId, {
          ref: typeof payload.ref === 'string' ? payload.ref : null,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_BIND_PLUGIN_SOURCE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.bindPluginUpdateSource(payload.pluginId, payload.repoUrl);
      });

      handleIpcWithDiag(IPC_CHANNELS.HOST_ADMIN_UPDATE_TRUSTED_SOURCES, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD', state: null };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', state: null };
        }
        return hostAdminService.updateTrustedSources(payload.patch || {});
      });

      function resolveActivePluginForUpdateIpc(ev, payload) {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, error: { ok: false, supported: true, reason: 'ERR_INVALID_PAYLOAD' } };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, error: { ok: false, supported: true, reason: check.reason || 'ERR_INVALID_PAYLOAD' } };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId.trim() : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        if (!pluginId || wcId === null || !rendererInjector.isPluginActiveInWindow(wcId, pluginId)) {
          return { ok: false, error: { ok: false, supported: true, reason: 'ERR_PLUGIN_UPDATES_NOT_BOUND' } };
        }
        let pendingTrustApproval = false;
        if (typeof hostAdminService.isPluginPendingTrustApproval === 'function') {
          pendingTrustApproval = Boolean(hostAdminService.isPluginPendingTrustApproval(pluginId));
        } else {
          const adminState = hostAdminService.getState();
          const addonRec = Array.isArray(adminState.addons) ? adminState.addons.find((a) => a.pluginId === pluginId) : null;
          pendingTrustApproval = Boolean(
            addonRec && addonRec.trustLevel === TRUST_LEVELS.TRUSTED && addonRec.trustApproved === false
          );
        }
        return { ok: true, pluginId, pendingTrustApproval };
      }

      handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_STATUS, (ev, payload) => {
        const resolved = resolveActivePluginForUpdateIpc(ev, payload);
        if (!resolved.ok) return resolved.error;
        return updateManager.getPluginSelfUpdateStatus(resolved.pluginId, {
          pendingTrustApproval: resolved.pendingTrustApproval,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_CHECK, (ev, payload) => {
        const resolved = resolveActivePluginForUpdateIpc(ev, payload);
        if (!resolved.ok) return resolved.error;
        return updateManager.checkPluginSelfUpdate(resolved.pluginId, {
          pendingTrustApproval: resolved.pendingTrustApproval,
        });
      });

      handleIpcWithDiag(IPC_CHANNELS.PLUGIN_UPDATES_REQUEST, (ev, payload) => {
        const resolved = resolveActivePluginForUpdateIpc(ev, payload);
        if (!resolved.ok) return resolved.error;
        return updateManager.requestPluginSelfUpdate(resolved.pluginId);
      });

      handleIpcWithDiag(IPC_CHANNELS.NET_FETCH, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const url = typeof payload.url === 'string' ? payload.url : '';
        if (!pluginId || !url) {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getPluginNetBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, reason: 'ERR_NET_NOT_DECLARED' };
        }
        const secretsBinding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        const rawReqId = typeof payload.requestId === 'string' && payload.requestId ? payload.requestId : null;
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

      function verifyClaimedIpcPayload(ev, payload, extraFailure = {}) {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, error: { ok: false, reason: 'ERR_INVALID_PAYLOAD', ...extraFailure } };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, error: { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD', ...extraFailure } };
        }
        return { ok: true, check };
      }

      handleIpcWithDiag(IPC_CHANNELS.NET_FETCH_ABORT, (ev, payload) => {
        const verified = verifyClaimedIpcPayload(ev, payload, { aborted: false });
        if (!verified.ok) return verified.error;
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const requestId = typeof payload.requestId === 'string' ? payload.requestId : '';
        if (wcId === null || !pluginId || !requestId) {
          return { ok: false, aborted: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const binding = rendererInjector.getPluginNetBinding(wcId, pluginId);
        if (!binding) {
          return { ok: false, aborted: false, reason: 'ERR_NET_NOT_DECLARED' };
        }
        return { ok: true, aborted: netFetchBroker.abortRequest(`${wcId}:${binding.pluginId}:${requestId}`) };
      });

      function resolveVerifiedLoopbackNetContext(ev, payload, extraFailure = {}) {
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
      }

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
          forceRotate: Boolean(payload.forceRotate || opts.forceRotate),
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
        } catch (_err) {
          return { ok: false, reason: 'ERR_CLIPBOARD_WRITE_FAILED' };
        }
      });

      handleIpcWithDiag(IPC_CHANNELS.OPEN_EXTERNAL, async (ev, payload) => {
        const verified = verifyClaimedIpcPayload(ev, payload);
        if (!verified.ok) return verified.error;
        const syntax = validateRawUrlSyntax(typeof payload.url === 'string' ? payload.url : '');
        if (!syntax.ok) {
          return { ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' };
        }
        const parsed = URL.parse(syntax.url);
        if (!parsed) {
          return { ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' };
        }
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
          return { ok: false, reason: 'ERR_INVALID_EXTERNAL_URL' };
        }
        if (typeof openExternalUrl !== 'function') {
          return { ok: false, reason: 'ERR_OPEN_EXTERNAL_UNAVAILABLE' };
        }
        try {
          await Promise.resolve(openExternalUrl(`${parsed.origin}${parsed.pathname}${parsed.search}`));
          return { ok: true, reason: null };
        } catch (_err) {
          return { ok: false, reason: 'ERR_OPEN_EXTERNAL_FAILED' };
        }
      });

      handleIpcWithDiag(IPC_CHANNELS.SECRETS_SET, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
        }
        const setFn =
          typeof secretsVault.setSecretAsync === 'function' ? secretsVault.setSecretAsync : secretsVault.setSecret;
        return setFn(binding.pluginId, binding, payload.key, payload.value);
      });

      handleIpcWithDiag(IPC_CHANNELS.SECRETS_GET, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, exists: false, value: undefined, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, exists: false, value: undefined, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, exists: false, value: undefined, reason: 'ERR_SECRETS_NOT_DECLARED' };
        }
        return secretsVault.getSecret(binding.pluginId, binding, payload.key);
      });

      handleIpcWithDiag(IPC_CHANNELS.SECRETS_HAS, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, exists: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, exists: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, exists: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
        }
        return secretsVault.hasSecret(binding.pluginId, binding, payload.key);
      });

      handleIpcWithDiag(IPC_CHANNELS.SECRETS_DELETE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, deleted: false, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, deleted: false, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, deleted: false, reason: 'ERR_SECRETS_NOT_DECLARED' };
        }
        const delFn =
          typeof secretsVault.deleteSecretAsync === 'function'
            ? secretsVault.deleteSecretAsync
            : secretsVault.deleteSecret;
        return delFn(binding.pluginId, binding, payload.key);
      });

      handleIpcWithDiag(IPC_CHANNELS.SECRETS_LIST, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, keys: [], reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, keys: [], reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getTrustedSecretsBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, keys: [], reason: 'ERR_SECRETS_NOT_DECLARED' };
        }
        return secretsVault.listSecretKeys(binding.pluginId, binding);
      });

      handleIpcWithDiag(IPC_CHANNELS.STORAGE_READ, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, data: null, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, data: null, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getPluginStorageBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, data: null, reason: 'ERR_STORAGE_PLUGIN_NOT_BOUND' };
        }
        return pluginStorageStore.readBucket(binding.pluginId, { maxBytes: binding.maxBytes });
      });

      handleIpcWithDiag(IPC_CHANNELS.STORAGE_WRITE, (ev, payload) => {
        if (!payload || typeof payload !== 'object') {
          return { ok: false, data: null, sha256: null, reason: 'ERR_INVALID_PAYLOAD' };
        }
        const check = originResolver.verifyClaimedEvent(ev, payload.docGenId);
        if (!check.ok) {
          return { ok: false, data: null, sha256: null, reason: check.reason || 'ERR_INVALID_PAYLOAD' };
        }
        const pluginId = typeof payload.pluginId === 'string' ? payload.pluginId : '';
        const wcId = ev && ev.sender && typeof ev.sender.id === 'number' ? ev.sender.id : null;
        const binding = wcId !== null ? rendererInjector.getPluginStorageBinding(wcId, pluginId) : null;
        if (!binding) {
          return { ok: false, data: null, sha256: null, reason: 'ERR_STORAGE_PLUGIN_NOT_BOUND' };
        }
        return pluginStorageStore.writeBucket(binding.pluginId, payload.rawJson, { maxBytes: binding.maxBytes });
      });

      handleIpcWithDiag(IPC_CHANNELS.PING, (ev, payload) => {
        const check = originResolver.verifyClaimedEvent(ev, payload && payload.docGenId);
        if (!check.ok) return { ok: false, reason: check.reason };
        return { ok: true, docGenId: check.docGenId, worldId };
      });
    }
  }

  function attachWebContents(contents) {
    if (!contents) return;
    portalArbiter.attachWebContentsLifecycle(contents);
    rendererInjector.attachWebContents(contents);
  }

  let started = false;
  let disposed = false;
  let initialMainHookReconcileScheduled = false;

  async function runMainHookReconcile() {
    initialMainHookReconcileScheduled = true;
    const active = planCurrentAddons().active;
    const policy = readCurrentPolicy();
    try {
      await portAllocator.reconcileActiveAddons(active, policy, { strictTrustPolicy });
    } catch (err) {
      recordDiag('warn', 'PORT_ALLOC_RECONCILE_ERR', err && err.message ? err.message : String(err));
    }
    return mainHookRunner.reconcile(active, policy);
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
      recordDiag('error', 'PRELOAD_SCHEDULE_ERR', err && err.message ? err.message : String(err));
    });
    // 4. Observe web-contents-created for eligible defaultSession webContents
    if (app && typeof app.on === 'function') {
      app.on('web-contents-created', (_ev, contents) => {
        attachWebContents(contents);
      });
      app.whenReady().then(async () => {
        if (disposed) return;
        if (!initialMainHookReconcileScheduled) {
          try {
            await runMainHookReconcile();
          } catch (err) {
            recordDiag('error', 'MAIN_READY_RECONCILE_ERR', err && err.message ? err.message : String(err));
          }
        }
        if (disposed) return;
        remoteBridgeServer.startIfEnabled().catch((err) => {
          recordDiag('warn', 'REMOTE_BRIDGE_AUTOSTART_ERR', err && err.message ? err.message : String(err));
        });
        updateManager.startScheduler();
      });
      app.on('will-quit', () => {
        disposed = true;
        Promise.resolve(updateManager.dispose()).catch((err) => {
          recordDiag('warn', 'UPDATE_MANAGER_DISPOSE_ERR', err && err.message ? err.message : String(err));
        });
        Promise.resolve(remoteBridgeServer.dispose()).catch((err) => {
          recordDiag('warn', 'REMOTE_BRIDGE_DISPOSE_ERR', err && err.message ? err.message : String(err));
        });
        updateSurvivalHook.dispose();
        settingsBridge.dispose();
        portalArbiter.dispose();
        Promise.resolve(mainHookRunner.disposeAll())
          .catch((err) => {
            recordDiag('warn', 'MAIN_HOOK_DISPOSE_ERR', err && err.message ? err.message : String(err));
          })
          .finally(() =>
            Promise.resolve(portAllocator.dispose()).catch((err) => {
              recordDiag('warn', 'PORT_ALLOC_DISPOSE_ERR', err && err.message ? err.message : String(err));
            })
          );
      });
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
      disposed = true;
      const updateDone = Promise.resolve(updateManager.dispose()).catch((err) => {
        recordDiag('warn', 'UPDATE_MANAGER_DISPOSE_ERR', err && err.message ? err.message : String(err));
      });
      const bridgeDone = Promise.resolve(remoteBridgeServer.dispose()).catch((err) => {
        recordDiag('warn', 'REMOTE_BRIDGE_DISPOSE_ERR', err && err.message ? err.message : String(err));
      });
      updateSurvivalHook.dispose();
      settingsBridge.dispose();
      portalArbiter.dispose();
      const hooksDone = Promise.resolve(mainHookRunner.disposeAll());
      return Promise.all([updateDone, bridgeDone, hooksDone]).then(async ([, , hookResult]) => {
        await portAllocator.dispose();
        return hookResult;
      });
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
