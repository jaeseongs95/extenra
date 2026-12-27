'use strict';

/**
 * Renderer Injector (Document-Generation Single-Claim).
 *
 * - Separates ONCE-per-document-generation kernel injection & `claim(nonce)` from
 *   idempotent plugin reconciliation (`did-finish-load`, `did-navigate-in-page`).
 * - Single-snapshot SHA-256 read-then-execute via `readVerifiedRendererBundle`.
 * - Serializes per-`webContents` execution via `injectQueue` with `rendererExecTimeoutMs`.
 * - Preserves diagnostic/error inspection helpers (`collectRendererErrors`, `getDiagnostics`,
 *   `getAddonLifecycleStates`).
 */

const crypto = require('node:crypto');
const { HOST_VERSION, ISOLATED_WORLD_ID, LIFECYCLE_STATES } = require('../shared/constants');
const { serializeSafeInlineJson } = require('../shared/safe-json');
const { EMITTER_SURFACES, emitRegisterModulesFunctionSource } = require('../shared/plugin-module-emitter');
const { readVerifiedRendererBundleAsync } = require('./trust-verifier');
const { deriveScopeDisplayPath, deriveScopeDisplayPathAsync } = require('./config-bridge');
const { redactSensitiveText } = require('../../core/text-redactor');
const { TRUST_LEVELS, ACCESS_MODES, CORE_ERROR_CODES, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');

function withExecTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let done = false;
    // Keep timeout ref'd until promise settles (clearTimeout always runs on resolve/reject; unref breaks awaits on hanging promises)
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      const err = new Error(`ERR_RENDERER_EXEC_TIMEOUT:${label}:${timeoutMs}ms`);
      err.code = 'ERR_RENDERER_EXEC_TIMEOUT';
      reject(err);
    }, timeoutMs);
    Promise.resolve(promise).then(
      (v) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        if (done) return;
        done = true;
        clearTimeout(t);
        reject(e);
      }
    );
  });
}

/**
 * Creates the Isolated World 998 renderer kernel and addon script injector with per-`webContents` serialization.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createRendererInjector(options = null) {
  function ownProp(obj, key) {
    return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
  }

  function ownObj(obj, key) {
    const val = ownProp(obj, key);
    return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
  }

  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const kernelBundleSource = ownProp(opts, 'kernelBundleSource');
  const originResolver = ownProp(opts, 'originResolver');
  const rawProfile = ownProp(opts, 'profile');
  const profile = rawProfile !== undefined ? rawProfile : {};
  const rawConfigScopes = ownProp(opts, 'configScopes');
  const hostConfigScopes = rawConfigScopes !== undefined ? rawConfigScopes : {};
  const rawHostVersion = ownProp(opts, 'hostVersion');
  const hostVersion = rawHostVersion !== undefined ? rawHostVersion : HOST_VERSION;
  const rawWorldId = ownProp(opts, 'worldId');
  const worldId = rawWorldId !== undefined ? rawWorldId : ISOLATED_WORLD_ID;
  const rawStrictTrust = ownProp(opts, 'strictTrustPolicy');
  const strictTrustPolicy = rawStrictTrust !== undefined ? rawStrictTrust : true;
  const rawExecTimeout = ownProp(opts, 'rendererExecTimeoutMs');
  const rendererExecTimeoutMs = rawExecTimeout !== undefined ? rawExecTimeout : 10000;
  const planProvider = ownProp(opts, 'planProvider');
  const policyProvider = ownProp(opts, 'policyProvider');
  const rawHostLocaleProvider = ownProp(opts, 'hostLocaleProvider');
  const hostLocaleProvider = rawHostLocaleProvider !== undefined ? rawHostLocaleProvider : null;
  const rawSettingsBridge = ownProp(opts, 'settingsBridge');
  const settingsBridge = rawSettingsBridge !== undefined ? rawSettingsBridge : null;
  const rawPluginStorageStore = ownProp(opts, 'pluginStorageStore');
  const pluginStorageStore = rawPluginStorageStore !== undefined ? rawPluginStorageStore : null;
  const rawOnDeactivated = ownProp(opts, 'onPluginDeactivated');
  const onPluginDeactivated = typeof rawOnDeactivated === 'function' ? rawOnDeactivated : () => {};
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : () => {};
  const rawLifecycleStates = ownProp(opts, 'lifecycleStates');
  const lifecycleStates = rawLifecycleStates !== undefined ? rawLifecycleStates : new Map();

  const queuesByWcId = new Map();
  const webContentsByWcId = new Map();
  const lifecycleCleanupsByWcId = new Map();
  const kernelGenByWcId = new Map(); // wcId -> claimed docGenId
  const hostTokensByWcId = new Map(); // wcId -> per-document-generation CSPRNG kernel auth token
  const injectedPluginsByWcId = new Map(); // wcId -> Set<pluginId>
  const injectedBundleShaByWcId = new Map(); // wcId -> Map<pluginId, string>
  const trustedSettingsByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, fileName, maxBytes }>
  const trustedConfigByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, scopes }>
  const trustedSecretsByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, maxKeys, maxBytes, allowRead }>
  const pluginNetByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, httpsHosts, userApprovedHttps, localLoopback, allowLoopback }>
  const pluginStorageByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, maxBytes }>
  const deliveredSettingsKeyByWcId = new Map(); // wcId -> Map<pluginId, string> (per-window delivery dedup)
  const lifecycleStatesByWcId = new Map(); // wcId -> Map<pluginId, state> (multi-window state isolation)
  const navAttemptSeqByWcId = new Map(); // wcId -> incremented on did-start-navigation to abort in-flight loops without bricking live doc
  const pendingRevokedPluginsByWcId = new Map(); // wcId -> Set<pluginId> synchronously revoked plugins awaiting World 998 dispose
  const revocationSeqByPlugin = new Map(); // per-plugin monotonic revocation counter to abort in-flight injections

  function toClosedRendererDiagCode(err, fallback) {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : '';
    return code || fallback;
  }

  function settingsDeliveryKey(snap) {
    if (!snap || typeof snap !== 'object') return 'null';
    return `${snap.revision || 0}:${snap.status || ''}:${snap.sha256 || ''}:${snap.reason || ''}`;
  }

  function setDeliveredSettingsKey(wcId, pluginId, snap) {
    let map = deliveredSettingsKeyByWcId.get(wcId);
    if (!map) {
      map = new Map();
      deliveredSettingsKeyByWcId.set(wcId, map);
    }
    map.set(pluginId, settingsDeliveryKey(snap));
  }

  function reaggregatePluginLifecycle(pluginId, fallbackState = null) {
    let aggregated = null;
    for (const m of lifecycleStatesByWcId.values()) {
      const s = m.get(pluginId);
      if (!s) continue;
      if (s === LIFECYCLE_STATES.ACTIVE) {
        aggregated = LIFECYCLE_STATES.ACTIVE;
        break;
      }
      if (s === LIFECYCLE_STATES.FAILED && aggregated !== LIFECYCLE_STATES.ACTIVE) {
        aggregated = LIFECYCLE_STATES.FAILED;
      } else if (aggregated === null) {
        aggregated = s;
      }
    }
    if (aggregated !== null) {
      lifecycleStates.set(pluginId, aggregated);
    } else if (fallbackState !== null) {
      lifecycleStates.set(pluginId, fallbackState);
    }
  }

  function setWindowLifecycleState(wcId, pluginId, state) {
    let wcMap = lifecycleStatesByWcId.get(wcId);
    if (!wcMap) {
      wcMap = new Map();
      lifecycleStatesByWcId.set(wcId, wcMap);
    }
    wcMap.set(pluginId, state);
    reaggregatePluginLifecycle(pluginId, state);
  }

  function clearWindowLifecycleStates(wcId) {
    const removed = lifecycleStatesByWcId.get(wcId);
    if (!removed) return;
    lifecycleStatesByWcId.delete(wcId);
    for (const pluginId of removed.keys()) {
      reaggregatePluginLifecycle(pluginId, null);
    }
  }
  const rendererErrors = [];

  function collectActiveSettingsBridgeBindings() {
    const union = new Map();
    for (const map of trustedSettingsByWcId.values()) {
      for (const [pluginId, spec] of map.entries()) {
        if (!union.has(pluginId)) union.set(pluginId, spec);
      }
    }
    return Array.from(union.values());
  }

  function syncSettingsBridgeBindings() {
    if (!settingsBridge || typeof settingsBridge.syncPlugins !== 'function') return;
    settingsBridge.syncPlugins(collectActiveSettingsBridgeBindings());
  }

  async function syncSettingsBridgeBindingsAsync() {
    if (!settingsBridge) return;
    const list = collectActiveSettingsBridgeBindings();
    if (typeof settingsBridge.syncPluginsAsync === 'function') {
      await settingsBridge.syncPluginsAsync(list);
    } else if (typeof settingsBridge.syncPlugins === 'function') {
      settingsBridge.syncPlugins(list);
    }
  }

  function recordRendererError(pluginId, detail) {
    rendererErrors.push({
      ts: new Date().toISOString(),
      pluginId: String(pluginId || 'unknown').slice(0, 128),
      detail: redactSensitiveText(String(detail || '').slice(0, 2048)).slice(0, 2048),
    });
    if (rendererErrors.length > 200) rendererErrors.shift();
  }

  function enqueue(wcId, task) {
    const prev = queuesByWcId.get(wcId) || Promise.resolve();
    const next = prev.then(task, task).catch((err) => {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'RENDERER_INJECT_QUEUE_ERR', toClosedRendererDiagCode(err, 'ERR_RENDERER_INJECT_QUEUE_FAILED'));
    }).finally(() => {
      if (queuesByWcId.get(wcId) === next) {
        queuesByWcId.delete(wcId);
      }
    });
    queuesByWcId.set(wcId, next);
    return next;
  }

  async function execInWorld(contents, code, label) {
    if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) {
      const err = new Error('ERR_CONTENTS_DESTROYED');
      err.code = 'ERR_CONTENTS_DESTROYED';
      throw err;
    }
    return withExecTimeout(
      contents.executeJavaScriptInIsolatedWorld(worldId, [{ code }]),
      rendererExecTimeoutMs,
      label
    );
  }

  function getKernelSource() {
    if (typeof kernelBundleSource === 'function') return kernelBundleSource();
    if (typeof kernelBundleSource === 'string') return kernelBundleSource;
    return '';
  }

  async function ensureKernelForGeneration(contents, state) {
    const wcId = contents.id;
    if (kernelGenByWcId.get(wcId) === state.docGenId) {
      return { ok: true, alreadyBooted: true };
    }
    const nonce = state.activeNonce;
    const kernelSrc = await getKernelSource();
    if (!kernelSrc) {
      return { ok: false, reason: 'ERR_KERNEL_SOURCE_MISSING' };
    }

    const hostToken = crypto.randomBytes(24).toString('hex');
    let persistedHostLocale = null;
    if (typeof hostLocaleProvider === 'function') {
      try {
        const rawLocale = await hostLocaleProvider();
        if (typeof rawLocale === 'string' && rawLocale.trim()) {
          persistedHostLocale = rawLocale.trim();
        }
      } catch (localeErr) {
        const code = localeErr && typeof localeErr.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(localeErr.code)
          ? localeErr.code
          : 'ERR_HOST_LOCALE_READ_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_LOCALE_READ_ERR', code);
        persistedHostLocale = null;
      }
    }
    const kernelConfig = {
      docGenId: state.docGenId,
      hostProfileId: profile.id || null,
      hostVersion,
      claimNonce: nonce || null,
      hostToken,
      hostLocale: persistedHostLocale,
      extraNoTranslateAttributes: Array.isArray(profile.extraNoTranslateAttributes) ? profile.extraNoTranslateAttributes : [],
      uiAnchors: profile.uiAnchors || {},
      uiSurfaces: profile.uiSurfaces || {},
      uiGridMerges: Array.isArray(profile.uiGridMerges) ? profile.uiGridMerges : [],
      uiSectionTargets: profile.uiSectionTargets || {},
      settingsUi: profile.settingsUi || null,
      worldId,
    };

    const bootCode = `(() => {
      const __CFG = ${serializeSafeInlineJson(kernelConfig)};
      ${kernelSrc}
      return globalThis.__addonHostKernel && globalThis.__addonHostKernel.boot(__CFG);
    })()`;

    const res = await execInWorld(contents, bootCode, `kernel:gen${state.docGenId}`);
    // Confirm document generation did not rotate mid-execution
    const latest = originResolver.getState(wcId);
    if (!latest || latest.docGenId !== state.docGenId) {
      return { ok: false, reason: 'ERR_NAVIGATION_ROTATED_MID_KERNEL_BOOT' };
    }
    if (!res || res.ok !== true) {
      return { ok: false, reason: (res && res.reason) || 'ERR_KERNEL_BOOT_FAILED' };
    }
    if (res.hasBridge === false) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'KERNEL_BOOT_NO_BRIDGE', `wcId=${wcId}: preload bridge absent at kernel boot`);
    }
    kernelGenByWcId.set(wcId, state.docGenId);
    hostTokensByWcId.set(wcId, hostToken);
    injectedPluginsByWcId.set(wcId, new Set());
    return { ok: true, alreadyBooted: false, hasBridge: Boolean(res.hasBridge) };
  }

  function getOrCreateWcMap(store, wcId) {
    let map = store.get(wcId);
    if (!map) {
      map = new Map();
      store.set(wcId, map);
    }
    return map;
  }

  function ensureWcBindingMaps(wcId) {
    const trustedSettingsMap = getOrCreateWcMap(trustedSettingsByWcId, wcId);
    const trustedConfigMap = getOrCreateWcMap(trustedConfigByWcId, wcId);
    const trustedSecretsMap = getOrCreateWcMap(trustedSecretsByWcId, wcId);
    const pluginNetMap = getOrCreateWcMap(pluginNetByWcId, wcId);
    const pluginStorageMap = getOrCreateWcMap(pluginStorageByWcId, wcId);
    const clearPluginBindings = (targetPluginId) => {
      trustedSettingsMap.delete(targetPluginId);
      trustedConfigMap.delete(targetPluginId);
      trustedSecretsMap.delete(targetPluginId);
      pluginNetMap.delete(targetPluginId);
      pluginStorageMap.delete(targetPluginId);
      const delivMap = deliveredSettingsKeyByWcId.get(wcId);
      if (delivMap) delivMap.delete(targetPluginId);
    };
    return {
      trustedSettingsMap,
      trustedConfigMap,
      trustedSecretsMap,
      pluginNetMap,
      pluginStorageMap,
      clearPluginBindings,
    };
  }

  async function buildConfigScopesForAddonAsync(configSpec) {
    return Promise.all(
      configSpec.scopes.map(async (s) => {
        const hostSpec =
          hostConfigScopes &&
          typeof hostConfigScopes === 'object' &&
          Object.hasOwn(hostConfigScopes, s.scopeId)
            ? hostConfigScopes[s.scopeId]
            : null;
        const displayPath = hostSpec
          ? typeof deriveScopeDisplayPathAsync === 'function'
            ? await deriveScopeDisplayPathAsync(hostSpec)
            : deriveScopeDisplayPath(hostSpec)
          : null;
        return {
          scopeId: s.scopeId,
          access: s.access,
          maxBytes: s.maxBytes,
          displayPath,
          supportsRefresh: Boolean(hostSpec && hostSpec.postWriteRpc),
          supportsBackups: Boolean(
            hostSpec &&
              hostSpec.backupDir &&
              hostSpec.access === ACCESS_MODES.READ_WRITE &&
              s.access === ACCESS_MODES.READ_WRITE
          ),
          actions:
            hostSpec && hostSpec.scopeActions && typeof hostSpec.scopeActions === 'object'
              ? Object.keys(hostSpec.scopeActions)
              : [],
        };
      })
    );
  }

  function extractAddonNetAndSecrets(manifest, effectiveTrustLevel, pluginId) {
    const perms = ownObj(manifest, 'permissions');
    const netSpec = ownObj(perms, 'net');
    const rawHttpsHosts = ownProp(netSpec, 'httpsHosts');
    const httpsHosts = Array.isArray(rawHttpsHosts) ? rawHttpsHosts.slice() : [];
    const userApprovedHttps = Boolean(
      netSpec && ownProp(netSpec, 'userApprovedHttps') === true && effectiveTrustLevel === TRUST_LEVELS.TRUSTED
    );
    const allowLoopback = effectiveTrustLevel === TRUST_LEVELS.TRUSTED;
    const rawLoopback = ownProp(netSpec, 'localLoopback');
    const localLoopback =
      allowLoopback && Array.isArray(rawLoopback) ? rawLoopback.slice() : [];
    const netBinding =
      httpsHosts.length > 0 || userApprovedHttps || localLoopback.length > 0
        ? { pluginId, httpsHosts, userApprovedHttps, localLoopback, allowLoopback }
        : null;

    const rawSecrets =
      effectiveTrustLevel === TRUST_LEVELS.TRUSTED ? ownObj(perms, 'secrets') : null;
    const secretsSpec = rawSecrets
      ? {
          maxKeys: ownProp(rawSecrets, 'maxKeys'),
          maxBytes: ownProp(rawSecrets, 'maxBytes'),
          allowRead: ownProp(rawSecrets, 'allowRead') === true,
        }
      : null;
    return { netBinding, secretsSpec };
  }

  async function readSettingsSnapshotForAddonAsync(pluginId, settingsSpec) {
    if (!settingsBridge) return null;
    if (typeof settingsBridge.readSnapshotForPluginAsync === 'function') {
      return settingsBridge.readSnapshotForPluginAsync(pluginId, settingsSpec);
    }
    if (typeof settingsBridge.readSnapshotForPlugin === 'function') {
      return settingsBridge.readSnapshotForPlugin(pluginId, settingsSpec);
    }
    return null;
  }

  async function extractAddonBridgeSpecsAsync(manifest, isTrusted, pluginId) {
    const rawSettings = ownObj(manifest, 'settingsBridge');
    const rawFileName = ownProp(rawSettings, 'fileName');
    const settingsSpec =
      rawSettings && typeof rawFileName === 'string' && rawFileName.length > 0
        ? {
            fileName: rawFileName,
            maxBytes: ownProp(rawSettings, 'maxBytes'),
            rejectSecrets: ownProp(rawSettings, 'rejectSecrets') !== false,
          }
        : null;
    const hasSettingsBridge = Boolean(settingsSpec && isTrusted);
    const initialSettingsSnapshot = hasSettingsBridge
      ? await readSettingsSnapshotForAddonAsync(pluginId, settingsSpec)
      : null;

    const rawConfig = ownObj(manifest, 'configBridge');
    const rawScopes = ownProp(rawConfig, 'scopes');
    const configSpec =
      rawConfig && Array.isArray(rawScopes) && rawScopes.length > 0
        ? { scopes: rawScopes }
        : null;
    const hasConfigBridge = Boolean(configSpec && isTrusted);
    const configScopes = hasConfigBridge ? await buildConfigScopesForAddonAsync(configSpec) : [];
    return { settingsSpec, hasSettingsBridge, initialSettingsSnapshot, hasConfigBridge, configScopes };
  }

  async function extractAddonStorageSnapshotAsync(manifest, pluginId) {
    const perms = ownObj(manifest, 'permissions');
    const storagePerm = ownObj(perms, 'storage');
    const rawMax = storagePerm ? Number(ownProp(storagePerm, 'maxBytes')) : 65536;
    const storageMaxBytes = Number.isFinite(rawMax) && rawMax > 0 ? rawMax : 65536;
    let initialStorageRead = null;
    if (pluginStorageStore) {
      if (typeof pluginStorageStore.readBucketAsync === 'function') {
        initialStorageRead = await pluginStorageStore.readBucketAsync(pluginId, { maxBytes: storageMaxBytes });
      } else if (typeof pluginStorageStore.readBucket === 'function') {
        initialStorageRead = pluginStorageStore.readBucket(pluginId, { maxBytes: storageMaxBytes });
      }
    }
    const initialStorageSnapshot =
      initialStorageRead && initialStorageRead.ok && initialStorageRead.data ? initialStorageRead.data : null;
    return { storageMaxBytes, initialStorageSnapshot };
  }

  async function buildAddonInjectionSpecAsync(addon, verified) {
    const manifest = addon.manifest;
    const isTrusted = verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED;
    const [bridgeSpecs, storageInfo] = await Promise.all([
      extractAddonBridgeSpecsAsync(manifest, isTrusted, addon.pluginId),
      extractAddonStorageSnapshotAsync(manifest, addon.pluginId),
    ]);
    const { netBinding, secretsSpec } = extractAddonNetAndSecrets(manifest, verified.effectiveTrustLevel, addon.pluginId);
    const { storageMaxBytes, initialStorageSnapshot } = storageInfo;

    const pluginMeta = {
      pluginId: addon.pluginId,
      displayName: manifest.displayName || addon.pluginId,
      version: manifest.version,
      apiVersion: 3,
      sourceSchemaVersion: 4,
      trustLevel: verified.effectiveTrustLevel,
      hasDocumentTransformSlot: Boolean(addon.hasDocumentTransformSlot),
      hasSettingsBridge: bridgeSpecs.hasSettingsBridge,
      hasConfigBridge: bridgeSpecs.hasConfigBridge,
      hasSecrets: Boolean(secretsSpec),
      configScopes: bridgeSpecs.configScopes,
      permissions: manifest.permissions || null,
      uiSlots: manifest.uiSlots || [],
      isolation: manifest.isolation || {},
    };
    return { ...bridgeSpecs, netBinding, secretsSpec, storageMaxBytes, initialStorageSnapshot, pluginMeta };
  }

  function buildPluginPhase2Code(registerModulesSource, entryKey, runNonce) {
    // Phase 2 (Plugin-only, ZERO hostToken in script text, strict mode, CSP-safe without new Function/eval,
    // hardened outer promise + primordial-captured kernel.runStagedModuleBundle immune to prototype pollution)
    return `(() => {
          'use strict';
          if (!globalThis.__addonHostKernel || typeof globalThis.__addonHostKernel.runStagedModuleBundle !== 'function') {
            return Object.defineProperty({ ok: false, reason: 'NO_KERNEL' }, 'then', { value: undefined, configurable: true, writable: true });
          }
          const __p = (async () => {
            const __reg = (${registerModulesSource});
            return globalThis.__addonHostKernel.runStagedModuleBundle(${JSON.stringify(runNonce)}, __reg, ${JSON.stringify(entryKey)});
          })();
          return typeof globalThis.__addonHostKernel.hardenPromise === 'function'
            ? globalThis.__addonHostKernel.hardenPromise(__p)
            : __p;
        })()`;
  }

  async function clearAndDisposeAfterFailure(contents, pluginId, runNonce, hostToken, tag) {
    try {
      await execInWorld(
        contents,
        `globalThis.__addonHostKernel && (globalThis.__addonHostKernel.clearStagedHandle(${JSON.stringify(runNonce)}, ${JSON.stringify(hostToken)}), globalThis.__addonHostKernel.disposePlugin(${JSON.stringify(pluginId)}, ${JSON.stringify(hostToken)}))`,
        `${tag}:${pluginId}`
      );
    } catch (disposeErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'RENDERER_FAIL_DISPOSE_ERR',
        `${pluginId}: ${disposeErr && disposeErr.code ? String(disposeErr.code) : 'ERR_DISPOSE_FAILED'}`
      );
    }
  }

  function bindPreExecCapabilities(maps, pluginId, spec) {
    maps.pluginStorageMap.set(pluginId, { pluginId, maxBytes: spec.storageMaxBytes });
    if (spec.hasConfigBridge) {
      // Bind before Phase 2 execution so verified trusted plugins can call readConfigScope during async startup.
      maps.trustedConfigMap.set(pluginId, { pluginId, scopes: spec.configScopes });
    }
    if (spec.secretsSpec) {
      maps.trustedSecretsMap.set(pluginId, {
        pluginId,
        maxKeys: spec.secretsSpec.maxKeys,
        maxBytes: spec.secretsSpec.maxBytes,
        allowRead: spec.secretsSpec.allowRead === true,
      });
    }
    if (spec.netBinding) {
      maps.pluginNetMap.set(pluginId, spec.netBinding);
    }
  }

  async function finalizeAddonSettingsBinding(contents, wcId, pluginId, spec, hostToken, trustedSettingsMap, isStillCurrent) {
    if (!spec.hasSettingsBridge || !spec.settingsSpec) return true;
    trustedSettingsMap.set(pluginId, {
      pluginId,
      fileName: spec.settingsSpec.fileName,
      maxBytes: spec.settingsSpec.maxBytes,
      rejectSecrets: spec.settingsSpec.rejectSecrets !== false,
    });
    setDeliveredSettingsKey(wcId, pluginId, spec.initialSettingsSnapshot);
    const postSnap = await readSettingsSnapshotForAddonAsync(pluginId, spec.settingsSpec);
    if (typeof isStillCurrent === 'function' && !isStillCurrent()) return false;
    if (postSnap && settingsDeliveryKey(postSnap) !== settingsDeliveryKey(spec.initialSettingsSnapshot)) {
      await execInWorld(
        contents,
        `globalThis.__addonHostKernel && globalThis.__addonHostKernel.pushPluginSettings(${JSON.stringify(pluginId)}, ${serializeSafeInlineJson(postSnap)}, ${JSON.stringify(hostToken)})`,
        `settings-catchup:${pluginId}`
      );
      if (typeof isStillCurrent === 'function' && !isStillCurrent()) return false;
      setDeliveredSettingsKey(wcId, pluginId, postSnap);
    }
    return true;
  }

  async function disposeInactivePlugins(contents, wcId, injectedSet, activeIds, hostToken, isStillCurrent, isSameDocumentGen, clearPluginBindings) {
    const shaMap = injectedBundleShaByWcId.get(wcId);
    let revokedAny = false;
    for (const oldId of Array.from(injectedSet)) {
      if (activeIds.has(oldId)) continue;
      // Synchronously revoke host-side bindings & abort in-flight requests BEFORE calling renderer onDispose
      clearPluginBindings(oldId);
      injectedSet.delete(oldId);
      if (shaMap) shaMap.delete(oldId);
      setWindowLifecycleState(wcId, oldId, LIFECYCLE_STATES.DISPOSED);
      revokedAny = true;
      try {
        onPluginDeactivated(oldId);
      } catch (deactErr) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'PLUGIN_DEACTIVATE_CALLBACK_ERR',
          `${oldId}: ${deactErr && deactErr.code ? String(deactErr.code) : 'ERR_DEACTIVATE_FAILED'}`
        );
      }
      if (!isSameDocumentGen()) continue;
      try {
        await execInWorld(
          contents,
          `globalThis.__addonHostKernel && globalThis.__addonHostKernel.disposePlugin(${JSON.stringify(oldId)}, ${JSON.stringify(hostToken)})`,
          `dispose:${oldId}`
        );
      } catch (err) {
        if (isSameDocumentGen()) {
          recordRendererError(oldId, err && err.message ? err.message : String(err));
        }
      }
    }
    if (revokedAny) {
      syncSettingsBridgeBindings();
    }
    return isStillCurrent();
  }

  async function clearStagedHandleOnAbort(contents, pluginId, stageRes, hostToken) {
    if (!stageRes || !stageRes.ok || !stageRes.runNonce) return;
    try {
      await execInWorld(
        contents,
        `globalThis.__addonHostKernel && globalThis.__addonHostKernel.clearStagedHandle(${JSON.stringify(stageRes.runNonce)}, ${JSON.stringify(hostToken)})`,
        `clear-staged-abort:${pluginId}`
      );
    } catch (cErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'RENDERER_CLEAR_STAGED_ERR',
        `${pluginId}: ${cErr && cErr.code ? String(cErr.code) : 'ERR_CLEAR_STAGED_FAILED'}`
      );
    }
  }

  function markAddonStageFailed(wcId, pluginId, injectedSet, reason) {
    injectedSet.add(pluginId);
    setWindowLifecycleState(wcId, pluginId, LIFECYCLE_STATES.FAILED);
    recordRendererError(pluginId, reason);
  }

  async function stagePluginInWorld(contents, wcId, addon, spec, hostToken, injectedSet, isStillCurrent) {
    let stageRes;
    try {
      stageRes = await execInWorld(
        contents,
        `(() => {
              if (!globalThis.__addonHostKernel) {
                return Object.defineProperty({ ok: false, reason: 'NO_KERNEL' }, 'then', { value: undefined, configurable: true, writable: true });
              }
              return globalThis.__addonHostKernel.stagePluginHandle(${serializeSafeInlineJson(spec.pluginMeta)}, ${JSON.stringify(hostToken)}, ${serializeSafeInlineJson(spec.initialSettingsSnapshot)}, ${serializeSafeInlineJson(spec.initialStorageSnapshot)});
            })()`,
        `stage:${addon.pluginId}`
      );
    } catch (stageErr) {
      if (!isStillCurrent()) return { aborted: true };
      markAddonStageFailed(wcId, addon.pluginId, injectedSet, stageErr && stageErr.message ? stageErr.message : String(stageErr));
      return { aborted: false, runNonce: null };
    }
    if (!isStillCurrent()) {
      await clearStagedHandleOnAbort(contents, addon.pluginId, stageRes, hostToken);
      return { aborted: true };
    }
    if (!stageRes || !stageRes.ok || typeof stageRes.runNonce !== 'string') {
      markAddonStageFailed(wcId, addon.pluginId, injectedSet, (stageRes && stageRes.reason) || 'ERR_STAGE_HANDLE_FAILED');
      return { aborted: false, runNonce: null };
    }
    return { aborted: false, runNonce: stageRes.runNonce };
  }

  async function executeStagedPluginInWorld(worldCtx, addon, spec, runNonce, emittedBundle, startRevSeq) {
    const { contents, wcId, hostToken, injectedSet, maps, isStillCurrent } = worldCtx;
    const isPluginStillValid = () =>
      isStillCurrent() && (revocationSeqByPlugin.get(addon.pluginId) || 0) === startRevSeq;
    if (!isPluginStillValid()) {
      if (isStillCurrent()) {
        await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-revoke');
      }
      return isStillCurrent();
    }
    const runCode = buildPluginPhase2Code(emittedBundle.registerModulesSource, emittedBundle.entryKey, runNonce);
    bindPreExecCapabilities(maps, addon.pluginId, spec);
    try {
      const execRes = await execInWorld(contents, runCode, `plugin:${addon.pluginId}`);
      if (!isPluginStillValid()) {
        maps.clearPluginBindings(addon.pluginId);
        injectedSet.delete(addon.pluginId);
        const revShaMap = injectedBundleShaByWcId.get(wcId);
        if (revShaMap) revShaMap.delete(addon.pluginId);
        if (isStillCurrent()) {
          await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-revoke');
        }
        return isStillCurrent();
      }
      injectedSet.add(addon.pluginId);
      if (execRes && execRes.ok) {
        let shaMap = injectedBundleShaByWcId.get(wcId);
        if (!shaMap) {
          shaMap = new Map();
          injectedBundleShaByWcId.set(wcId, shaMap);
        }
        if (emittedBundle.bundleSha256) shaMap.set(addon.pluginId, emittedBundle.bundleSha256);
        const stillValid = await finalizeAddonSettingsBinding(
          contents,
          wcId,
          addon.pluginId,
          spec,
          hostToken,
          maps.trustedSettingsMap,
          isPluginStillValid
        );
        if (!stillValid || !isPluginStillValid()) {
          maps.clearPluginBindings(addon.pluginId);
          injectedSet.delete(addon.pluginId);
          shaMap.delete(addon.pluginId);
          if (isStillCurrent()) {
            await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-revoke');
          }
          return isStillCurrent();
        }
        setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.ACTIVE);
        return true;
      }
      maps.clearPluginBindings(addon.pluginId);
      setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
      recordRendererError(addon.pluginId, (execRes && execRes.error) || 'ERR_PLUGIN_EXEC');
      await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-fail');
    } catch (err) {
      maps.clearPluginBindings(addon.pluginId);
      if (!isPluginStillValid()) {
        injectedSet.delete(addon.pluginId);
        const failShaMap = injectedBundleShaByWcId.get(wcId);
        if (failShaMap) failShaMap.delete(addon.pluginId);
        if (isStillCurrent()) {
          await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-revoke');
        }
        return isStillCurrent();
      }
      markAddonStageFailed(wcId, addon.pluginId, injectedSet, err && err.message ? err.message : String(err));
      await clearAndDisposeAfterFailure(contents, addon.pluginId, runNonce, hostToken, 'dispose-after-err');
    }
    return true;
  }

  async function injectSingleAddon(worldCtx, addon, policy) {
    const { contents, wcId, hostToken, injectedSet, isStillCurrent } = worldCtx;
    const startRevSeq = revocationSeqByPlugin.get(addon.pluginId) || 0;
    const isPluginStillValid = () =>
      isStillCurrent() && (revocationSeqByPlugin.get(addon.pluginId) || 0) === startRevSeq;
    const pluginRootDir = addon.resolvedEntries && addon.resolvedEntries.pluginRootDir;
    const bundleRoot = addon.resolvedEntries && addon.resolvedEntries.rendererBundleRoot;
    if (!pluginRootDir || !bundleRoot) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'RENDERER_BUNDLE_MISSING', addon.pluginId);
      return true;
    }
    const verified = await readVerifiedRendererBundleAsync(pluginRootDir, addon.manifest, policy, {
      strictTrustPolicy,
    });
    if (!isStillCurrent()) return false;
    if (!isPluginStillValid()) return true;
    if (!verified.ok) {
      setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
      const isMissing =
        verified.reason === CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND ||
        verified.reason === CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND;
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        isMissing ? 'RENDERER_BUNDLE_MISSING' : 'RENDERER_TRUST_REJECTED',
        isMissing ? addon.pluginId : `${addon.pluginId}: ${verified.reason}`
      );
      return true;
    }
    let registerModulesSource;
    try {
      registerModulesSource = emitRegisterModulesFunctionSource(verified.snapshot, {
        surface: EMITTER_SURFACES.DESKTOP,
      });
    } catch (emitErr) {
      const diagCode = toClosedRendererDiagCode(emitErr, 'ERR_RENDERER_BUNDLE_EMIT_FAILED');
      setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
      recordRendererError(addon.pluginId, diagCode);
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'RENDERER_BUNDLE_EMIT_FAILED', `${addon.pluginId}: ${diagCode}`);
      return true;
    }
    const spec = await buildAddonInjectionSpecAsync(addon, verified);
    if (!isStillCurrent()) return false;
    if (!isPluginStillValid()) return true;
    const staged = await stagePluginInWorld(contents, wcId, addon, spec, hostToken, injectedSet, isPluginStillValid);
    if (staged.aborted) return isStillCurrent();
    if (!staged.runNonce) return true;
    return executeStagedPluginInWorld(
      worldCtx,
      addon,
      spec,
      staged.runNonce,
      { registerModulesSource, entryKey: verified.snapshot.entryKey, bundleSha256: verified.bundleSha256 || verified.snapshot.bundleSha256 || null },
      startRevSeq
    );
  }

  function createDocumentCurrencyChecker(contents, wcId, expectedGenId, startNavSeq) {
    return () => {
      if ((navAttemptSeqByWcId.get(wcId) || 0) !== startNavSeq) return false;
      const latest = originResolver.getState(wcId);
      if (!latest || latest.docGenId !== expectedGenId) return false;
      const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
      return originResolver.isAllowedUrl(curUrl);
    };
  }

  function createSameDocGenChecker(contents, wcId, expectedGenId) {
    return () => {
      const latest = originResolver.getState(wcId);
      if (!latest || latest.docGenId !== expectedGenId) return false;
      const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
      return originResolver.isAllowedUrl(curUrl);
    };
  }

  async function reconcilePluginsInDocument(contents, expectedGenId, expectedNavSeq) {
    const wcId = contents.id;
    const startNavSeq = expectedNavSeq !== undefined ? expectedNavSeq : navAttemptSeqByWcId.get(wcId) || 0;
    const isStillCurrent = createDocumentCurrencyChecker(contents, wcId, expectedGenId, startNavSeq);
    const isSameDocumentGen = createSameDocGenChecker(contents, wcId, expectedGenId);
    if (!isSameDocumentGen()) return;

    const revSeqAtPlan = new Map(revocationSeqByPlugin);
    const plan = await planProvider();
    if (!isSameDocumentGen()) return;
    const policy = await policyProvider();
    if (!isSameDocumentGen()) return;
    const activeRendererAddons = (plan.active || []).filter((a) => Boolean(a?.resolvedEntries?.rendererBundleRoot));
    const injectedSet = injectedPluginsByWcId.get(wcId) || new Set();
    const shaMap = injectedBundleShaByWcId.get(wcId) || new Map();
    const maps = ensureWcBindingMaps(wcId);
    const hostToken = hostTokensByWcId.get(wcId) || null;
    const activeIds = new Set();

    for (const addon of activeRendererAddons) {
      if (!isSameDocumentGen()) return;
      if ((revocationSeqByPlugin.get(addon.pluginId) || 0) !== (revSeqAtPlan.get(addon.pluginId) || 0)) {
        continue;
      }
      if (!injectedSet.has(addon.pluginId)) {
        activeIds.add(addon.pluginId);
        continue;
      }
      const pluginRootDir = addon.resolvedEntries && addon.resolvedEntries.pluginRootDir;
      if (!pluginRootDir) continue;
      const checkRes = await readVerifiedRendererBundleAsync(pluginRootDir, addon.manifest, policy, {
        strictTrustPolicy,
      });
      if (!isSameDocumentGen()) return;
      if ((revocationSeqByPlugin.get(addon.pluginId) || 0) !== (revSeqAtPlan.get(addon.pluginId) || 0)) {
        continue;
      }
      const curSha = checkRes && checkRes.ok ? checkRes.bundleSha256 || checkRes.snapshot?.bundleSha256 || null : null;
      const prevSha = shaMap.get(addon.pluginId) || null;
      if (checkRes && checkRes.ok && (!prevSha || curSha === prevSha)) {
        activeIds.add(addon.pluginId);
      }
    }

    try {
      const keepGoing = await disposeInactivePlugins(
        contents,
        wcId,
        injectedSet,
        activeIds,
        hostToken,
        isStillCurrent,
        isSameDocumentGen,
        maps.clearPluginBindings
      );
      if (!keepGoing) return;

      const pendingForWc = pendingRevokedPluginsByWcId.get(wcId);
      if (pendingForWc) {
        for (const revId of Array.from(pendingForWc)) {
          if ((revocationSeqByPlugin.get(revId) || 0) !== (revSeqAtPlan.get(revId) || 0)) continue;
          if (!injectedSet.has(revId) || activeIds.has(revId)) {
            pendingForWc.delete(revId);
          }
        }
        if (pendingForWc.size === 0) {
          pendingRevokedPluginsByWcId.delete(wcId);
        }
      }

      const worldCtx = { contents, wcId, hostToken, injectedSet, maps, isStillCurrent };
      for (const addon of activeRendererAddons) {
        if (!isStillCurrent()) return;
        if ((revocationSeqByPlugin.get(addon.pluginId) || 0) !== (revSeqAtPlan.get(addon.pluginId) || 0)) continue;
        if (injectedSet.has(addon.pluginId)) continue;
        const ok = await injectSingleAddon(worldCtx, addon, policy);
        if (!ok) return;
      }

      injectedPluginsByWcId.set(wcId, injectedSet);
    } finally {
      await syncSettingsBridgeBindingsAsync();
    }
  }

  function pushSettingsUpdate(pluginId, snapshot) {
    const nextKey = settingsDeliveryKey(snapshot);
    const tasks = [];
    for (const [wcId, map] of trustedSettingsByWcId.entries()) {
      if (!map || !map.has(pluginId)) continue;
      const contents = webContentsByWcId.get(wcId);
      if (!contents) continue;
      tasks.push(
        enqueue(wcId, async () => {
          if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
          const activeMap = trustedSettingsByWcId.get(wcId);
          if (!activeMap || !activeMap.has(pluginId)) return;
          const delivMap = deliveredSettingsKeyByWcId.get(wcId);
          if (delivMap && delivMap.get(pluginId) === nextKey) return;
          const genId = kernelGenByWcId.get(wcId);
          const hostToken = hostTokensByWcId.get(wcId);
          const startNavSeq = navAttemptSeqByWcId.get(wcId) || 0;
          const latest = originResolver.getState(wcId);
          if (!genId || !hostToken || !latest || latest.docGenId !== genId) return;
          const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
          if (!originResolver.isAllowedUrl(curUrl)) return;
          const isStillCurrent = createDocumentCurrencyChecker(contents, wcId, genId, startNavSeq);
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && globalThis.__addonHostKernel.pushPluginSettings(${JSON.stringify(pluginId)}, ${serializeSafeInlineJson(snapshot)}, ${JSON.stringify(hostToken)})`,
              `settings-push:${pluginId}`
            );
            if (!isStillCurrent()) return;
            setDeliveredSettingsKey(wcId, pluginId, snapshot);
          } catch (err) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'SETTINGS_PUSH_ERR', `${pluginId}@wc${wcId}: ${toClosedRendererDiagCode(err, 'ERR_SETTINGS_PUSH_FAILED')}`);
          }
        })
      );
    }
    return Promise.allSettled(tasks);
  }

  function pushHostLocaleUpdate(locale, { excludeWcId = null } = {}) {
    if (typeof locale !== 'string' || !locale.trim()) return Promise.resolve([]);
    const cleanLocale = locale.trim();
    const tasks = [];
    for (const [wcId, contents] of webContentsByWcId.entries()) {
      if (excludeWcId !== null && wcId === excludeWcId) continue;
      if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) continue;
      if (!kernelGenByWcId.has(wcId)) continue;
      tasks.push(
        enqueue(wcId, async () => {
          if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
          const genId = kernelGenByWcId.get(wcId);
          const hostToken = hostTokensByWcId.get(wcId);
          const latest = originResolver.getState(wcId);
          if (!genId || !hostToken || !latest || latest.docGenId !== genId) return;
          const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
          if (!originResolver.isAllowedUrl(curUrl)) return;
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && globalThis.__addonHostKernel.setHostLocale(${JSON.stringify(cleanLocale)}, ${JSON.stringify(hostToken)}, { persist: false })`,
              `host-locale-push:${cleanLocale}`
            );
          } catch (err) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'HOST_LOCALE_PUSH_ERR', `wc${wcId}: ${toClosedRendererDiagCode(err, 'ERR_HOST_LOCALE_PUSH_FAILED')}`);
          }
        })
      );
    }
    return Promise.allSettled(tasks);
  }

  function pushUpdateStatus(payload) {
    if (!payload || typeof payload !== 'object') return Promise.resolve([]);
    const tasks = [];
    for (const [wcId, contents] of webContentsByWcId.entries()) {
      if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) continue;
      if (!kernelGenByWcId.has(wcId)) continue;
      tasks.push(
        enqueue(wcId, async () => {
          if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
          const genId = kernelGenByWcId.get(wcId);
          const hostToken = hostTokensByWcId.get(wcId);
          const latest = originResolver.getState(wcId);
          if (!genId || !hostToken || !latest || latest.docGenId !== genId) return;
          const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
          if (!originResolver.isAllowedUrl(curUrl)) return;
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && globalThis.__addonHostKernel.pushUpdateStatus && globalThis.__addonHostKernel.pushUpdateStatus(${serializeSafeInlineJson(payload)}, ${JSON.stringify(hostToken)})`,
              'update-status-push'
            );
          } catch (err) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'UPDATE_STATUS_PUSH_ERR', `wc${wcId}: ${toClosedRendererDiagCode(err, 'ERR_UPDATE_STATUS_PUSH_FAILED')}`);
          }
        })
      );
    }
    return Promise.allSettled(tasks);
  }

  function isPluginActiveInWindow(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return false;
    const pendingForWc = pendingRevokedPluginsByWcId.get(wcId);
    if (pendingForWc && pendingForWc.has(pluginId)) return false;
    const set = injectedPluginsByWcId.get(wcId);
    return Boolean(set && set.has(pluginId));
  }

  function scheduleSync(contents) {
    if (!contents || typeof contents.id !== 'number') return Promise.resolve();
    if (!originResolver.isSessionAllowed(contents)) return Promise.resolve();
    const wcId = contents.id;
    return enqueue(wcId, async () => {
      if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) return;
      const url = typeof contents.getURL === 'function' ? contents.getURL() : '';
      if (!originResolver.isAllowedUrl(url)) return;

      const startNavSeq = navAttemptSeqByWcId.get(wcId) || 0;
      let state = originResolver.getState(wcId);
      if (!state || state.docGenId === 0) {
        state = originResolver.rotateGeneration(wcId, url);
      }
      const targetGenId = state.docGenId;
      const boot = await ensureKernelForGeneration(contents, state);
      if (!boot.ok) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'KERNEL_BOOT_SKIPPED', `wcId=${wcId}: ${boot.reason}`);
        return;
      }
      await reconcilePluginsInDocument(contents, targetGenId, startNavSeq);
    });
  }

  function detachWebContents(wcId) {
    const cleanup = lifecycleCleanupsByWcId.get(wcId);
    if (cleanup) {
      lifecycleCleanupsByWcId.delete(wcId);
      cleanup();
    }
  }

  function clearWebContentsState(wcId) {
    queuesByWcId.delete(wcId);
    webContentsByWcId.delete(wcId);
    kernelGenByWcId.delete(wcId);
    hostTokensByWcId.delete(wcId);
    injectedPluginsByWcId.delete(wcId);
    injectedBundleShaByWcId.delete(wcId);
    trustedSettingsByWcId.delete(wcId);
    trustedConfigByWcId.delete(wcId);
    trustedSecretsByWcId.delete(wcId);
    pluginNetByWcId.delete(wcId);
    pluginStorageByWcId.delete(wcId);
    deliveredSettingsKeyByWcId.delete(wcId);
    clearWindowLifecycleStates(wcId);
    navAttemptSeqByWcId.delete(wcId);
    pendingRevokedPluginsByWcId.delete(wcId);
  }

  function attachWebContents(contents) {
    if (!contents || typeof contents.on !== 'function') return;
    if (!originResolver.isSessionAllowed(contents)) return;
    const wcId = contents.id;
    if (lifecycleCleanupsByWcId.has(wcId) && webContentsByWcId.get(wcId) === contents) {
      return;
    }
    if (lifecycleCleanupsByWcId.has(wcId)) {
      detachWebContents(wcId);
      clearWebContentsState(wcId);
      if (originResolver && typeof originResolver.clearWebContents === 'function') {
        originResolver.clearWebContents(wcId);
      }
      syncSettingsBridgeBindings();
    }
    webContentsByWcId.set(wcId, contents);

    const onDidStartNav = (_ev, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        // Abort in-flight injection loops without destroying the live document's bridge/kernel before commit
        navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      }
    };

    const onDidNavigate = (_ev, url) => {
      // Unconditionally rotate on committed navigation (including same-URL reload())
      navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      kernelGenByWcId.delete(wcId);
      hostTokensByWcId.delete(wcId);
      injectedPluginsByWcId.delete(wcId);
      injectedBundleShaByWcId.delete(wcId);
      trustedSettingsByWcId.delete(wcId);
      trustedConfigByWcId.delete(wcId);
      trustedSecretsByWcId.delete(wcId);
      pluginNetByWcId.delete(wcId);
      pluginStorageByWcId.delete(wcId);
      deliveredSettingsKeyByWcId.delete(wcId);
      pendingRevokedPluginsByWcId.delete(wcId);
      clearWindowLifecycleStates(wcId);
      syncSettingsBridgeBindings();
      originResolver.rotateGeneration(wcId, url);
    };

    const onRenderGone = () => {
      navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      kernelGenByWcId.delete(wcId);
      hostTokensByWcId.delete(wcId);
      injectedPluginsByWcId.delete(wcId);
      injectedBundleShaByWcId.delete(wcId);
      trustedSettingsByWcId.delete(wcId);
      trustedConfigByWcId.delete(wcId);
      trustedSecretsByWcId.delete(wcId);
      pluginNetByWcId.delete(wcId);
      pluginStorageByWcId.delete(wcId);
      deliveredSettingsKeyByWcId.delete(wcId);
      pendingRevokedPluginsByWcId.delete(wcId);
      clearWindowLifecycleStates(wcId);
      syncSettingsBridgeBindings();
      originResolver.rotateGeneration(wcId, '');
    };

    const onDomReady = () => {
      scheduleSync(contents);
    };

    const onDidFinishLoad = () => {
      scheduleSync(contents);
    };

    const onDidNavigateInPage = () => {
      // Idempotent plugin reconcile ONLY (never rotates docGenId or re-claims bridge)
      scheduleSync(contents);
    };

    const onDestroyed = () => {
      detachWebContents(wcId);
      clearWebContentsState(wcId);
      syncSettingsBridgeBindings();
      originResolver.clearWebContents(wcId);
    };

    contents.on('did-start-navigation', onDidStartNav);
    contents.on('did-navigate', onDidNavigate);
    contents.on('render-process-gone', onRenderGone);
    contents.on('dom-ready', onDomReady);
    contents.on('did-finish-load', onDidFinishLoad);
    contents.on('did-navigate-in-page', onDidNavigateInPage);
    if (typeof contents.once === 'function') {
      contents.once('destroyed', onDestroyed);
    } else {
      contents.on('destroyed', onDestroyed);
    }

    lifecycleCleanupsByWcId.set(wcId, () => {
      if (typeof contents.removeListener === 'function') {
        contents.removeListener('did-start-navigation', onDidStartNav);
        contents.removeListener('did-navigate', onDidNavigate);
        contents.removeListener('render-process-gone', onRenderGone);
        contents.removeListener('dom-ready', onDomReady);
        contents.removeListener('did-finish-load', onDidFinishLoad);
        contents.removeListener('did-navigate-in-page', onDidNavigateInPage);
        contents.removeListener('destroyed', onDestroyed);
      }
    });
  }

  function dispose() {
    for (const wcId of Array.from(lifecycleCleanupsByWcId.keys())) {
      detachWebContents(wcId);
      clearWebContentsState(wcId);
      originResolver.clearWebContents(wcId);
    }
    for (const wcId of Array.from(webContentsByWcId.keys())) {
      clearWebContentsState(wcId);
      originResolver.clearWebContents(wcId);
    }
    queuesByWcId.clear();
    syncSettingsBridgeBindings();
  }

  function collectRendererErrors() {
    return rendererErrors.slice();
  }

  function getTrustedSettingsBinding(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return null;
    const map = trustedSettingsByWcId.get(wcId);
    if (!map) return null;
    const binding = map.get(pluginId);
    if (!binding) return null;
    return {
      pluginId: binding.pluginId,
      fileName: binding.fileName,
      maxBytes: binding.maxBytes,
      rejectSecrets: binding.rejectSecrets !== false,
    };
  }

  function getTrustedConfigBinding(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return null;
    const map = trustedConfigByWcId.get(wcId);
    if (!map) return null;
    const binding = map.get(pluginId);
    if (!binding) return null;
    return {
      pluginId: binding.pluginId,
      scopes: Array.isArray(binding.scopes)
        ? binding.scopes.map((s) => ({
            scopeId: s.scopeId,
            access: s.access,
            maxBytes: s.maxBytes,
          }))
        : [],
    };
  }

  function getTrustedSecretsBinding(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return null;
    const map = trustedSecretsByWcId.get(wcId);
    if (!map) return null;
    const binding = map.get(pluginId);
    if (!binding) return null;
    return {
      pluginId: binding.pluginId,
      maxKeys: binding.maxKeys,
      maxBytes: binding.maxBytes,
      allowRead: Boolean(binding.allowRead),
    };
  }

  function getPluginNetBinding(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return null;
    const map = pluginNetByWcId.get(wcId);
    if (!map) return null;
    const binding = map.get(pluginId);
    if (!binding) return null;
    return {
      pluginId: binding.pluginId,
      httpsHosts: binding.httpsHosts.slice(),
      userApprovedHttps: Boolean(binding.userApprovedHttps),
      localLoopback: binding.localLoopback.slice(),
      allowLoopback: Boolean(binding.allowLoopback),
    };
  }

  function getPluginStorageBinding(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return null;
    const map = pluginStorageByWcId.get(wcId);
    if (!map) return null;
    const binding = map.get(pluginId);
    if (!binding) return null;
    return {
      pluginId: binding.pluginId,
      maxBytes: binding.maxBytes,
    };
  }

  function revokePluginImmediately(pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return;
    revocationSeqByPlugin.set(pluginId, (revocationSeqByPlugin.get(pluginId) || 0) + 1);
    const knownWcIds = new Set([
      ...webContentsByWcId.keys(),
      ...injectedPluginsByWcId.keys(),
      ...trustedSettingsByWcId.keys(),
      ...trustedConfigByWcId.keys(),
      ...trustedSecretsByWcId.keys(),
      ...pluginNetByWcId.keys(),
      ...pluginStorageByWcId.keys(),
    ]);
    // Clear host-side privileged bindings & abort in-flight requests synchronously,
    // while keeping injectedPluginsByWcId/injectedBundleShaByWcId intact so the
    // follow-up reconcileAllWindows() still invokes execInWorld(disposePlugin) to tear down World 998 UI.
    for (const wcId of knownWcIds) {
      let pendingForWc = pendingRevokedPluginsByWcId.get(wcId);
      if (!pendingForWc) {
        pendingForWc = new Set();
        pendingRevokedPluginsByWcId.set(wcId, pendingForWc);
      }
      pendingForWc.add(pluginId);
      const maps = ensureWcBindingMaps(wcId);
      maps.clearPluginBindings(pluginId);
    }
    try {
      onPluginDeactivated(pluginId);
    } catch (deactErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'PLUGIN_DEACTIVATE_CALLBACK_ERR',
        `${pluginId}: ${deactErr && deactErr.code ? String(deactErr.code) : 'ERR_DEACTIVATE_FAILED'}`
      );
    }
    syncSettingsBridgeBindings();
  }

  function reconcileAllWindows() {
    const tasks = [];
    for (const contents of webContentsByWcId.values()) {
      if (!contents) continue;
      if (typeof contents.isDestroyed === 'function' && contents.isDestroyed()) continue;
      tasks.push(scheduleSync(contents));
    }
    return Promise.allSettled(tasks);
  }

  return Object.freeze({
    attachWebContents,
    scheduleSync,
    reconcileAllWindows,
    revokePluginImmediately,
    pushSettingsUpdate,
    pushHostLocaleUpdate,
    pushUpdateStatus,
    isPluginActiveInWindow,
    getTrustedSettingsBinding,
    getTrustedConfigBinding,
    getTrustedSecretsBinding,
    getPluginNetBinding,
    getPluginStorageBinding,
    recordRendererError,
    collectRendererErrors,
    dispose,
  });
}

module.exports = {
  createRendererInjector,
};
