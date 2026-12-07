'use strict';

/**
 * Renderer Injector (T-A Option A1 + D-R4-2 Document-Generation Single-Claim).
 *
 * - Separates ONCE-per-document-generation kernel injection & `claim(nonce)` from
 *   idempotent plugin reconciliation (`did-finish-load`, `did-navigate-in-page`).
 * - Single-Buffer SHA-256 read-then-execute via `readVerifiedRendererScript`.
 * - Serializes per-`webContents` execution via `injectQueue` with `rendererExecTimeoutMs`.
 * - Preserves diagnostic/error inspection helpers (`collectRendererErrors`, `getDiagnostics`,
 *   `getAddonLifecycleStates`).
 */

const fs = require('node:fs');
const crypto = require('node:crypto');
const { ISOLATED_WORLD_ID, LIFECYCLE_STATES } = require('../shared/constants');
const { serializeSafeInlineJson } = require('../shared/safe-json');
const { readVerifiedRendererScript } = require('./trust-verifier');
const { deriveScopeDisplayPath } = require('./config-bridge');

function withExecTimeout(promise, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let done = false;
    // Keep timeout ref'd until promise settles (clearTimeout always runs on resolve/reject; unref breaks awaits on hanging promises)
    const t = setTimeout(() => {
      if (done) return;
      done = true;
      reject(new Error(`ERR_RENDERER_EXEC_TIMEOUT:${label}:${timeoutMs}ms`));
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
function createRendererInjector({
  kernelBundleSource,
  originResolver,
  profile = {},
  configScopes: hostConfigScopes = {},
  hostVersion = '3.5.0',
  worldId = ISOLATED_WORLD_ID,
  strictTrustPolicy = true,
  rendererExecTimeoutMs = 10000,
  planProvider,
  policyProvider,
  hostLocaleProvider = null,
  settingsBridge = null,
  pluginStorageStore = null,
  recordDiag = () => {},
  lifecycleStates = new Map(),
} = {}) {
  const queuesByWcId = new Map();
  const webContentsByWcId = new Map();
  const kernelGenByWcId = new Map(); // wcId -> claimed docGenId
  const hostTokensByWcId = new Map(); // wcId -> per-document-generation CSPRNG kernel auth token (SEC-02)
  const injectedPluginsByWcId = new Map(); // wcId -> Set<pluginId>
  const trustedSettingsByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, fileName, maxBytes }>
  const trustedConfigByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, scopes }>
  const trustedSecretsByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, maxKeys, maxBytes, allowRead }>
  const pluginNetByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, httpsHosts, userApprovedHttps, localLoopback, allowLoopback }>
  const pluginStorageByWcId = new Map(); // wcId -> Map<pluginId, { pluginId, maxBytes }>
  const deliveredSettingsKeyByWcId = new Map(); // wcId -> Map<pluginId, string> (I1: per-window delivery dedup)
  const lifecycleStatesByWcId = new Map(); // wcId -> Map<pluginId, state> (I10: multi-window state isolation)
  const navAttemptSeqByWcId = new Map(); // wcId -> incremented on did-start-navigation to abort in-flight loops without bricking live doc (R-1)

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

  function syncSettingsBridgeBindings() {
    if (!settingsBridge || typeof settingsBridge.syncPlugins !== 'function') return;
    const union = new Map();
    for (const map of trustedSettingsByWcId.values()) {
      for (const [pluginId, spec] of map.entries()) {
        if (!union.has(pluginId)) union.set(pluginId, spec);
      }
    }
    settingsBridge.syncPlugins(Array.from(union.values()));
  }

  function recordRendererError(pluginId, detail) {
    const { redactSensitiveText } = require('../renderer/security-redactor');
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
      recordDiag('error', 'RENDERER_INJECT_QUEUE_ERR', err && err.message ? err.message : String(err));
    });
    queuesByWcId.set(wcId, next);
    return next;
  }

  async function execInWorld(contents, code, label) {
    if (!contents || (typeof contents.isDestroyed === 'function' && contents.isDestroyed())) {
      throw new Error('ERR_CONTENTS_DESTROYED');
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
    const kernelSrc = getKernelSource();
    if (!kernelSrc) {
      return { ok: false, reason: 'ERR_KERNEL_SOURCE_MISSING' };
    }

    const hostToken = crypto.randomBytes(24).toString('hex');
    let persistedHostLocale = null;
    if (typeof hostLocaleProvider === 'function') {
      try {
        const rawLocale = hostLocaleProvider();
        if (typeof rawLocale === 'string' && rawLocale.trim()) {
          persistedHostLocale = rawLocale.trim();
        }
      } catch (_localeErr) {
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
      const __CFG = ${JSON.stringify(kernelConfig)};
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
      recordDiag('warn', 'KERNEL_BOOT_NO_BRIDGE', `wcId=${wcId}: preload bridge absent at kernel boot`);
    }
    kernelGenByWcId.set(wcId, state.docGenId);
    hostTokensByWcId.set(wcId, hostToken);
    injectedPluginsByWcId.set(wcId, new Set());
    return { ok: true, alreadyBooted: false, hasBridge: Boolean(res.hasBridge) };
  }

  async function reconcilePluginsInDocument(contents, expectedGenId, expectedNavSeq) {
    const wcId = contents.id;
    const startNavSeq = expectedNavSeq !== undefined ? expectedNavSeq : navAttemptSeqByWcId.get(wcId) || 0;
    const isStillCurrent = () => {
      if ((navAttemptSeqByWcId.get(wcId) || 0) !== startNavSeq) return false;
      const latest = originResolver.getState(wcId);
      if (!latest || latest.docGenId !== expectedGenId) return false;
      const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
      return originResolver.isAllowedUrl(curUrl);
    };
    if (!isStillCurrent()) return;

    const plan = planProvider();
    const policy = policyProvider();
    const activeRendererAddons = (plan.active || []).filter(
      (a) => a && a.resolvedEntries && a.resolvedEntries.rendererScript
    );
    const activeIds = new Set(activeRendererAddons.map((a) => a.pluginId));
    const injectedSet = injectedPluginsByWcId.get(wcId) || new Set();
    let trustedSettingsMap = trustedSettingsByWcId.get(wcId);
    if (!trustedSettingsMap) {
      trustedSettingsMap = new Map();
      trustedSettingsByWcId.set(wcId, trustedSettingsMap);
    }
    let trustedConfigMap = trustedConfigByWcId.get(wcId);
    if (!trustedConfigMap) {
      trustedConfigMap = new Map();
      trustedConfigByWcId.set(wcId, trustedConfigMap);
    }
    let trustedSecretsMap = trustedSecretsByWcId.get(wcId);
    if (!trustedSecretsMap) {
      trustedSecretsMap = new Map();
      trustedSecretsByWcId.set(wcId, trustedSecretsMap);
    }
    let pluginNetMap = pluginNetByWcId.get(wcId);
    if (!pluginNetMap) {
      pluginNetMap = new Map();
      pluginNetByWcId.set(wcId, pluginNetMap);
    }
    let pluginStorageMap = pluginStorageByWcId.get(wcId);
    if (!pluginStorageMap) {
      pluginStorageMap = new Map();
      pluginStorageByWcId.set(wcId, pluginStorageMap);
    }

    // Dispose any previously injected plugins that are now disabled/unregistered
    const hostToken = hostTokensByWcId.get(wcId) || null;
    try {
      for (const oldId of Array.from(injectedSet)) {
        if (!isStillCurrent()) return;
        if (!activeIds.has(oldId)) {
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && globalThis.__addonHostKernel.disposePlugin(${JSON.stringify(oldId)}, ${JSON.stringify(hostToken)})`,
              `dispose:${oldId}`
            );
            injectedSet.delete(oldId);
            trustedSettingsMap.delete(oldId);
            trustedConfigMap.delete(oldId);
            trustedSecretsMap.delete(oldId);
            pluginNetMap.delete(oldId);
            pluginStorageMap.delete(oldId);
            const delivMap = deliveredSettingsKeyByWcId.get(wcId);
            if (delivMap) delivMap.delete(oldId);
            setWindowLifecycleState(wcId, oldId, LIFECYCLE_STATES.DISPOSED);
          } catch (err) {
            if (!isStillCurrent()) return;
            recordRendererError(oldId, err && err.message ? err.message : String(err));
          }
        }
      }

      // Inject active plugins in deterministic loadOrder (Single-Buffer Read-Then-Execute + S-1 CSP-safe two-phase staged handle)
      for (const addon of activeRendererAddons) {
        if (!isStillCurrent()) return;
        if (injectedSet.has(addon.pluginId)) continue;

        const scriptPath = addon.resolvedEntries.rendererScript;
        if (!scriptPath) {
          recordDiag('warn', 'RENDERER_SCRIPT_MISSING', addon.pluginId);
          continue;
        }

        const verified = readVerifiedRendererScript(scriptPath, addon.manifest, policy, {
          strictTrustPolicy,
        });
        if (!verified.ok) {
          setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
          if (verified.reason === 'ERR_RENDERER_SCRIPT_READ_FAILED' && verified.error === 'ENOENT') {
            recordDiag('warn', 'RENDERER_SCRIPT_MISSING', addon.pluginId);
          } else {
            recordDiag('warn', 'RENDERER_TRUST_REJECTED', `${addon.pluginId}: ${verified.reason}`);
          }
          continue;
        }

        const settingsSpec =
          addon.manifest.settingsBridge &&
          typeof addon.manifest.settingsBridge === 'object' &&
          typeof addon.manifest.settingsBridge.fileName === 'string' &&
          addon.manifest.settingsBridge.fileName.length > 0
            ? addon.manifest.settingsBridge
            : null;
        const hasSettingsBridge = Boolean(settingsSpec && verified.effectiveTrustLevel === 'trusted');
        const initialSettingsSnapshot =
          hasSettingsBridge && settingsBridge && typeof settingsBridge.readSnapshotForPlugin === 'function'
            ? settingsBridge.readSnapshotForPlugin(addon.pluginId, settingsSpec)
            : null;

        const configSpec =
          addon.manifest.configBridge &&
          typeof addon.manifest.configBridge === 'object' &&
          Array.isArray(addon.manifest.configBridge.scopes) &&
          addon.manifest.configBridge.scopes.length > 0
            ? addon.manifest.configBridge
            : null;
        const hasConfigBridge = Boolean(configSpec && verified.effectiveTrustLevel === 'trusted');
        const configScopes = hasConfigBridge
          ? configSpec.scopes.map((s) => {
              const hostSpec =
                hostConfigScopes &&
                typeof hostConfigScopes === 'object' &&
                Object.hasOwn(hostConfigScopes, s.scopeId)
                  ? hostConfigScopes[s.scopeId]
                  : null;
              return {
                scopeId: s.scopeId,
                access: s.access,
                maxBytes: s.maxBytes,
                displayPath: hostSpec ? deriveScopeDisplayPath(hostSpec) : null,
                supportsRefresh: Boolean(hostSpec && hostSpec.postWriteRpc),
                supportsBackups: Boolean(hostSpec && hostSpec.backupDir && hostSpec.access === 'rw' && s.access === 'rw'),
                actions:
                  hostSpec && hostSpec.scopeActions && typeof hostSpec.scopeActions === 'object'
                    ? Object.keys(hostSpec.scopeActions)
                    : [],
              };
            })
          : [];

        const netSpec =
          addon.manifest.permissions &&
          addon.manifest.permissions.net &&
          typeof addon.manifest.permissions.net === 'object'
            ? addon.manifest.permissions.net
            : null;
        const httpsHosts = netSpec && Array.isArray(netSpec.httpsHosts) ? netSpec.httpsHosts.slice() : [];
        const userApprovedHttps = Boolean(netSpec && netSpec.userApprovedHttps === true && verified.effectiveTrustLevel === 'trusted');
        const allowLoopback = verified.effectiveTrustLevel === 'trusted';
        const localLoopback =
          allowLoopback && netSpec && Array.isArray(netSpec.localLoopback) ? netSpec.localLoopback.slice() : [];
        const hasNetBinding = httpsHosts.length > 0 || userApprovedHttps || localLoopback.length > 0;

        const secretsSpec =
          verified.effectiveTrustLevel === 'trusted' &&
          addon.manifest.permissions &&
          addon.manifest.permissions.secrets &&
          typeof addon.manifest.permissions.secrets === 'object'
            ? {
                maxKeys: addon.manifest.permissions.secrets.maxKeys,
                maxBytes: addon.manifest.permissions.secrets.maxBytes,
                allowRead: addon.manifest.permissions.secrets.allowRead === true,
              }
            : null;
        const hasSecrets = Boolean(secretsSpec);

        const pluginMeta = {
          pluginId: addon.pluginId,
          displayName: addon.manifest.displayName || addon.pluginId,
          version: addon.manifest.version,
          apiVersion: addon.manifest.apiVersion || (addon.manifest.sourceSchemaVersion === 3 ? 3 : 2),
          sourceSchemaVersion: addon.manifest.sourceSchemaVersion || 2,
          trustLevel: verified.effectiveTrustLevel,
          hasDocumentTransformSlot: Boolean(addon.hasDocumentTransformSlot),
          hasSettingsBridge,
          hasConfigBridge,
          hasSecrets,
          configScopes,
          permissions: addon.manifest.permissions || null,
          uiSlots: addon.manifest.uiSlots || [],
          isolation: addon.manifest.isolation || {},
        };

        const rawStorageMaxBytes =
          addon.manifest.permissions &&
          addon.manifest.permissions.storage &&
          typeof addon.manifest.permissions.storage === 'object'
            ? Number(addon.manifest.permissions.storage.maxBytes)
            : 65536;
        const storageMaxBytes = Number.isFinite(rawStorageMaxBytes) && rawStorageMaxBytes > 0 ? rawStorageMaxBytes : 65536;
        const initialStorageRead =
          pluginStorageStore && typeof pluginStorageStore.readBucket === 'function'
            ? pluginStorageStore.readBucket(addon.pluginId, { maxBytes: storageMaxBytes })
            : null;
        const initialStorageSnapshot =
          initialStorageRead && initialStorageRead.ok && initialStorageRead.data ? initialStorageRead.data : null;

        // Phase 1 (Host-only): authenticate with hostToken and stage handle behind a single-use runNonce
        let stageRes;
        try {
          stageRes = await execInWorld(
            contents,
            `(() => {
              if (!globalThis.__addonHostKernel) {
                return Object.defineProperty({ ok: false, reason: 'NO_KERNEL' }, 'then', { value: undefined, configurable: true, writable: true });
              }
              return globalThis.__addonHostKernel.stagePluginHandle(${serializeSafeInlineJson(pluginMeta)}, ${JSON.stringify(hostToken)}, ${serializeSafeInlineJson(initialSettingsSnapshot)}, ${serializeSafeInlineJson(initialStorageSnapshot)});
            })()`,
            `stage:${addon.pluginId}`
          );
        } catch (stageErr) {
          if (!isStillCurrent()) return;
          injectedSet.add(addon.pluginId);
          setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
          recordRendererError(addon.pluginId, stageErr && stageErr.message ? stageErr.message : String(stageErr));
          continue;
        }

        if (!isStillCurrent()) {
          if (stageRes && stageRes.ok && stageRes.runNonce) {
            try {
              await execInWorld(
                contents,
                `globalThis.__addonHostKernel && globalThis.__addonHostKernel.clearStagedHandle(${JSON.stringify(stageRes.runNonce)}, ${JSON.stringify(hostToken)})`,
                `clear-staged-abort:${addon.pluginId}`
              );
            } catch (_c) {}
          }
          return;
        }

        if (!stageRes || !stageRes.ok || typeof stageRes.runNonce !== 'string') {
          injectedSet.add(addon.pluginId);
          setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
          recordRendererError(addon.pluginId, (stageRes && stageRes.reason) || 'ERR_STAGE_HANDLE_FAILED');
          continue;
        }

        const runNonce = stageRes.runNonce;

        // Phase 2 (Plugin-only, ZERO hostToken in script text, strict mode, CSP-safe without new Function/eval,
        // hardened outer promise + primordial-captured kernel.runStagedPlugin immune to Promise.prototype & Object.prototype.then pollution)
        const runCode = `(() => {
          'use strict';
          if (!globalThis.__addonHostKernel || typeof globalThis.__addonHostKernel.runStagedPlugin !== 'function') {
            return Object.defineProperty({ ok: false, reason: 'NO_KERNEL' }, 'then', { value: undefined, configurable: true, writable: true });
          }
          const __p = (async () => {
            const __fn = (function(addonHost) {
              'use strict';
${verified.source}
            });
            return globalThis.__addonHostKernel.runStagedPlugin(${JSON.stringify(runNonce)}, __fn);
          })();
          return typeof globalThis.__addonHostKernel.hardenPromise === 'function'
            ? globalThis.__addonHostKernel.hardenPromise(__p)
            : __p;
        })()`;

        pluginStorageMap.set(addon.pluginId, {
          pluginId: addon.pluginId,
          maxBytes: storageMaxBytes,
        });
        if (hasConfigBridge) {
          // Bind before Phase 2 execution so verified trusted plugins can call readConfigScope during async startup.
          trustedConfigMap.set(addon.pluginId, {
            pluginId: addon.pluginId,
            scopes: configScopes,
          });
        }
        if (hasSecrets && secretsSpec) {
          trustedSecretsMap.set(addon.pluginId, {
            pluginId: addon.pluginId,
            maxKeys: secretsSpec.maxKeys,
            maxBytes: secretsSpec.maxBytes,
            allowRead: secretsSpec.allowRead === true,
          });
        }
        if (hasNetBinding) {
          pluginNetMap.set(addon.pluginId, {
            pluginId: addon.pluginId,
            httpsHosts,
            userApprovedHttps,
            localLoopback,
            allowLoopback,
          });
        }

        try {
          const execRes = await execInWorld(contents, runCode, `plugin:${addon.pluginId}`);
          if (!isStillCurrent()) {
            trustedConfigMap.delete(addon.pluginId);
            trustedSecretsMap.delete(addon.pluginId);
            pluginNetMap.delete(addon.pluginId);
            return;
          }
          if (execRes && execRes.ok) {
            injectedSet.add(addon.pluginId);
            if (hasSettingsBridge && settingsSpec) {
              trustedSettingsMap.set(addon.pluginId, {
                pluginId: addon.pluginId,
                fileName: settingsSpec.fileName,
                maxBytes: settingsSpec.maxBytes,
                rejectSecrets: settingsSpec.rejectSecrets === true,
              });
              setDeliveredSettingsKey(wcId, addon.pluginId, initialSettingsSnapshot);
              // F1: Reconcile any settings file edit that arrived while async plugin startup ran
              if (settingsBridge && typeof settingsBridge.readSnapshotForPlugin === 'function') {
                const postSnap = settingsBridge.readSnapshotForPlugin(addon.pluginId, settingsSpec);
                if (
                  postSnap &&
                  settingsDeliveryKey(postSnap) !== settingsDeliveryKey(initialSettingsSnapshot)
                ) {
                  await execInWorld(
                    contents,
                    `globalThis.__addonHostKernel && globalThis.__addonHostKernel.pushPluginSettings(${JSON.stringify(addon.pluginId)}, ${serializeSafeInlineJson(postSnap)}, ${JSON.stringify(hostToken)})`,
                    `settings-catchup:${addon.pluginId}`
                  );
                  setDeliveredSettingsKey(wcId, addon.pluginId, postSnap);
                }
              }
            }
            setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.ACTIVE);
          } else {
            injectedSet.add(addon.pluginId);
            trustedSettingsMap.delete(addon.pluginId);
            trustedConfigMap.delete(addon.pluginId);
            trustedSecretsMap.delete(addon.pluginId);
            pluginNetMap.delete(addon.pluginId);
            setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
            recordRendererError(addon.pluginId, (execRes && execRes.error) || 'ERR_PLUGIN_EXEC');
            try {
              await execInWorld(
                contents,
                `globalThis.__addonHostKernel && (globalThis.__addonHostKernel.clearStagedHandle(${JSON.stringify(runNonce)}, ${JSON.stringify(hostToken)}), globalThis.__addonHostKernel.disposePlugin(${JSON.stringify(addon.pluginId)}, ${JSON.stringify(hostToken)}))`,
                `dispose-after-fail:${addon.pluginId}`
              );
            } catch (_disposeErr) {}
          }
        } catch (err) {
          trustedConfigMap.delete(addon.pluginId);
          trustedSecretsMap.delete(addon.pluginId);
          pluginNetMap.delete(addon.pluginId);
          if (!isStillCurrent()) return;
          injectedSet.add(addon.pluginId);
          trustedSettingsMap.delete(addon.pluginId);
          setWindowLifecycleState(wcId, addon.pluginId, LIFECYCLE_STATES.FAILED);
          recordRendererError(addon.pluginId, err && err.message ? err.message : String(err));
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && (globalThis.__addonHostKernel.clearStagedHandle(${JSON.stringify(runNonce)}, ${JSON.stringify(hostToken)}), globalThis.__addonHostKernel.disposePlugin(${JSON.stringify(addon.pluginId)}, ${JSON.stringify(hostToken)}))`,
              `dispose-after-err:${addon.pluginId}`
            );
          } catch (_disposeErr) {}
        }
      }

      injectedPluginsByWcId.set(wcId, injectedSet);
    } finally {
      syncSettingsBridgeBindings();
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
          const latest = originResolver.getState(wcId);
          if (!genId || !hostToken || !latest || latest.docGenId !== genId) return;
          const curUrl = typeof contents.getURL === 'function' ? contents.getURL() : latest.pinnedUrl;
          if (!originResolver.isAllowedUrl(curUrl)) return;
          try {
            await execInWorld(
              contents,
              `globalThis.__addonHostKernel && globalThis.__addonHostKernel.pushPluginSettings(${JSON.stringify(pluginId)}, ${serializeSafeInlineJson(snapshot)}, ${JSON.stringify(hostToken)})`,
              `settings-push:${pluginId}`
            );
            setDeliveredSettingsKey(wcId, pluginId, snapshot);
          } catch (err) {
            recordDiag('warn', 'SETTINGS_PUSH_ERR', `${pluginId}@wc${wcId}: ${err && err.message ? err.message : String(err)}`);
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
            recordDiag('warn', 'HOST_LOCALE_PUSH_ERR', `wc${wcId}: ${err && err.message ? err.message : String(err)}`);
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
            recordDiag('warn', 'UPDATE_STATUS_PUSH_ERR', `wc${wcId}: ${err && err.message ? err.message : String(err)}`);
          }
        })
      );
    }
    return Promise.allSettled(tasks);
  }

  function isPluginActiveInWindow(wcId, pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return false;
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
        recordDiag('warn', 'KERNEL_BOOT_SKIPPED', `wcId=${wcId}: ${boot.reason}`);
        return;
      }
      await reconcilePluginsInDocument(contents, targetGenId, startNavSeq);
    });
  }

  function attachWebContents(contents) {
    if (!contents || typeof contents.on !== 'function') return;
    if (!originResolver.isSessionAllowed(contents)) return;
    const wcId = contents.id;
    webContentsByWcId.set(wcId, contents);

    contents.on('did-start-navigation', (_ev, _url, isInPlace, isMainFrame) => {
      if (isMainFrame && !isInPlace) {
        // R-1: Abort in-flight injection loops without destroying the live document's bridge/kernel before commit
        navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      }
    });

    contents.on('did-navigate', (_ev, url) => {
      // R-1: Unconditionally rotate on committed navigation (including same-URL reload())
      navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      kernelGenByWcId.delete(wcId);
      hostTokensByWcId.delete(wcId);
      injectedPluginsByWcId.delete(wcId);
      trustedSettingsByWcId.delete(wcId);
      trustedConfigByWcId.delete(wcId);
      trustedSecretsByWcId.delete(wcId);
      pluginNetByWcId.delete(wcId);
      pluginStorageByWcId.delete(wcId);
      deliveredSettingsKeyByWcId.delete(wcId);
      clearWindowLifecycleStates(wcId);
      syncSettingsBridgeBindings();
      originResolver.rotateGeneration(wcId, url);
    });

    contents.on('render-process-gone', () => {
      navAttemptSeqByWcId.set(wcId, (navAttemptSeqByWcId.get(wcId) || 0) + 1);
      kernelGenByWcId.delete(wcId);
      hostTokensByWcId.delete(wcId);
      injectedPluginsByWcId.delete(wcId);
      trustedSettingsByWcId.delete(wcId);
      trustedConfigByWcId.delete(wcId);
      trustedSecretsByWcId.delete(wcId);
      pluginNetByWcId.delete(wcId);
      pluginStorageByWcId.delete(wcId);
      deliveredSettingsKeyByWcId.delete(wcId);
      clearWindowLifecycleStates(wcId);
      syncSettingsBridgeBindings();
      originResolver.rotateGeneration(wcId, '');
    });

    contents.on('dom-ready', () => {
      scheduleSync(contents);
    });

    contents.on('did-finish-load', () => {
      scheduleSync(contents);
    });

    contents.on('did-navigate-in-page', () => {
      // Idempotent plugin reconcile ONLY (never rotates docGenId or re-claims bridge)
      scheduleSync(contents);
    });

    contents.once('destroyed', () => {
      queuesByWcId.delete(wcId);
      webContentsByWcId.delete(wcId);
      kernelGenByWcId.delete(wcId);
      hostTokensByWcId.delete(wcId);
      injectedPluginsByWcId.delete(wcId);
      trustedSettingsByWcId.delete(wcId);
      trustedConfigByWcId.delete(wcId);
      trustedSecretsByWcId.delete(wcId);
      pluginNetByWcId.delete(wcId);
      pluginStorageByWcId.delete(wcId);
      deliveredSettingsKeyByWcId.delete(wcId);
      clearWindowLifecycleStates(wcId);
      navAttemptSeqByWcId.delete(wcId);
      syncSettingsBridgeBindings();
      originResolver.clearWebContents(wcId);
    });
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
      rejectSecrets: binding.rejectSecrets === true,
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
  });
}

module.exports = {
  createRendererInjector,
};
