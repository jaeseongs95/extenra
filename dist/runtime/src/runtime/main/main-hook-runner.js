'use strict';

/**
 * Isolated MainHook Runner with least-privilege broker, timeout, async fault isolation,
 * and serialized disposal when plugins are disabled or unloaded.
 */

const path = require('node:path');
const { LIFECYCLE_STATES } = require('../shared/constants');
const { CAPABILITIES, TRUST_LEVELS, DIAGNOSTIC_LOG_LEVELS } = require('../../core/domain-enums');
const { evaluateTrustDecision } = require('../../core/trust-policy-port');
const { loadVerifiedMainHookModuleAsync, snapshotPluginBundleInMemoryAsync } = require('./trust-verifier');
const timeoutErrorSet = new WeakSet();
const compareCodePointStrings = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function withTimeout(promiseOrVal, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    // Keep timeout ref'd until promise settles (clearTimeout always runs on resolve/reject; unref breaks awaits on hanging promises)
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`ERR_MAIN_HOOK_TIMEOUT:${label}:${timeoutMs}ms`);
      err.code = 'ERR_MAIN_HOOK_TIMEOUT';
      timeoutErrorSet.add(err);
      reject(err);
    }, timeoutMs);

    Promise.resolve()
      .then(() => promiseOrVal)
      .then(
        (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(val);
        },
        (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          reject(err);
        }
      );
  });
}

/**
 * Creates the isolated trusted `mainHook` lifecycle runner with least-privilege broker and timeout guards.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createMainHookRunner(options = null) {
  function ownProp(obj, key) {
    return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
  }

  function ownObj(obj, key) {
    const val = ownProp(obj, key);
    return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
  }

  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const pluginsRootDir = ownProp(opts, 'pluginsRootDir');
  const rawStrict = ownProp(opts, 'strictTrustPolicy');
  const strictTrustPolicy = rawStrict !== undefined ? rawStrict : true;
  const rawTimeout = ownProp(opts, 'mainHookTimeoutMs');
  const mainHookTimeoutMs = rawTimeout !== undefined ? rawTimeout : 5000;
  const rawPortAlloc = ownProp(opts, 'portAllocator');
  const portAllocator = rawPortAlloc !== undefined ? rawPortAlloc : null;
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : () => {};
  const rawLifecycleStates = ownProp(opts, 'lifecycleStates');
  const lifecycleStates = rawLifecycleStates !== undefined ? rawLifecycleStates : new Map();

  const activeHooks = new Map(); // pluginId -> { dispose, disposers, disposed, state }
  const revocationEpochByPlugin = new Map(); // monotonic counter incremented on revokePluginImmediately
  let opChain = Promise.resolve();

  function toClosedHookDiagCode(err, fallback) {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,48}$/.test(err.code) ? err.code : '';
    return code || fallback;
  }

  function createLeastPrivilegeBroker(pluginId, record, netBinding = null) {
    const assertNotDisposed = () => {
      if (record.disposing || record.disposed) {
        throw new Error(`ERR_MAIN_HOOK_BROKER_DISPOSED:${pluginId}`);
      }
    };
    const assertActiveForRegistration = () => {
      if (record.disposing || record.disposed) {
        throw new Error(`ERR_MAIN_HOOK_BROKER_DISPOSED:${pluginId}`);
      }
    };
    const brokerObj = {
      pluginId,
      log(level, message) {
        assertNotDisposed();
        recordDiag(String(level || DIAGNOSTIC_LOG_LEVELS.INFO), `MAIN_HOOK:${pluginId}`, String(message || ''));
      },
      onDispose(fn) {
        assertActiveForRegistration();
        if (typeof fn === 'function') record.disposers.push(fn);
      },
      isDisposed() {
        return Boolean(record.disposed || record.disposing);
      },
    };
    if (portAllocator && netBinding) {
      brokerObj.ports = Object.freeze({
        allocate(target, opts) {
          assertActiveForRegistration();
          return portAllocator.allocateForPlugin(netBinding, target, {
            ...(opts && typeof opts === 'object' ? opts : {}),
            includeToken: true,
          });
        },
        resolve(target) {
          assertActiveForRegistration();
          return portAllocator.resolveForPlugin(netBinding, target, { includeToken: true });
        },
        release(target) {
          assertActiveForRegistration();
          return portAllocator.releaseForPlugin(netBinding, target);
        },
        list() {
          assertActiveForRegistration();
          return portAllocator.listForPlugin(netBinding, { includeToken: true });
        },
      });
    }
    return Object.freeze(brokerObj);
  }

  async function disposePluginHook(pluginId) {
    const rec = activeHooks.get(pluginId);
    if (!rec) return;
    lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSING);
    rec.disposing = true;
    const tasks = [];
    if (typeof rec.dispose === 'function') tasks.push(rec.dispose);
    while (rec.disposers.length > 0) {
      tasks.push(rec.disposers.pop());
    }
    for (const fn of tasks) {
      try {
        await withTimeout(fn(), mainHookTimeoutMs, `${pluginId}:dispose`);
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_DISPOSE_ERR', `${pluginId}: ${toClosedHookDiagCode(err, 'ERR_MAIN_HOOK_DISPOSE_FAILED')}`);
      }
    }
    rec.disposed = true;
    activeHooks.delete(pluginId);
    if (portAllocator && typeof portAllocator.releaseAllForPlugin === 'function') {
      try {
        await portAllocator.releaseAllForPlugin(pluginId);
      } catch (relErr) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'MAIN_HOOK_PORT_RELEASE_ERR',
          `${pluginId}: ${relErr && relErr.code ? relErr.code : 'ERR_PORT_RELEASE_FAILED'}`
        );
      }
    }
    if (typeof rec.cleanup === 'function') {
      try {
        rec.cleanup();
      } catch (cleanErr) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'MAIN_HOOK_CLEANUP_ERR',
          `${pluginId}: ${cleanErr && cleanErr.code ? cleanErr.code : 'ERR_CLEANUP_FAILED'}`
        );
      }
      rec.cleanup = null;
    }
    lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSED);
  }

  async function activatePluginHook(addon, policy, expectedRevEpoch = null) {
    const pluginId = addon.pluginId;
    if (activeHooks.has(pluginId)) return { ok: true, alreadyActive: true };
    const currentRevEpoch = revocationEpochByPlugin.get(pluginId) || 0;
    const startRevEpoch = typeof expectedRevEpoch === 'number' ? expectedRevEpoch : currentRevEpoch;
    if (currentRevEpoch !== startRevEpoch) {
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSED);
      return { ok: false, reason: 'ERR_MAIN_HOOK_REVOKED' };
    }
    const entryPath = addon.resolvedEntries && addon.resolvedEntries.mainHookScript;
    if (!entryPath) return { ok: true, skipped: true };

    lifecycleStates.set(pluginId, LIFECYCLE_STATES.ACTIVATING);
    const pluginRoot = pluginsRootDir ? path.join(pluginsRootDir, pluginId) : path.dirname(entryPath);
    const loaded = await loadVerifiedMainHookModuleAsync(entryPath, pluginRoot, addon.manifest, policy, {
      strictTrustPolicy,
    });
    if ((revocationEpochByPlugin.get(pluginId) || 0) !== startRevEpoch) {
      if (loaded && typeof loaded.cleanup === 'function') {
        try {
          loaded.cleanup();
        } catch (cleanErr) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_CLEANUP_ERR', `${pluginId}: ${toClosedHookDiagCode(cleanErr, 'ERR_CLEANUP_FAILED')}`);
        }
      }
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSED);
      return { ok: false, reason: 'ERR_MAIN_HOOK_REVOKED' };
    }
    if (!loaded.ok) {
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.FAILED);
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_TRUST_REJECTED', `${pluginId}: ${loaded.reason}`);
      return { ok: false, reason: loaded.reason };
    }

    const record = {
      dispose: null,
      disposers: [],
      disposing: false,
      disposed: false,
      bundleSha256: loaded.bundleSha256 || null,
      mainHookBundleSha256: null,
      localLoopbackSnapshot: '',
      cleanup: typeof loaded.cleanup === 'function' ? loaded.cleanup : null,
    };
    let hookFn = null;
    try {
      const manifest = addon && typeof addon === 'object' ? ownObj(addon, 'manifest') : null;
      const perms = ownObj(manifest, 'permissions');
      const netPerm = ownObj(perms, 'net');
      const rawLoopback = ownProp(netPerm, 'localLoopback');
      const localLoopback = Array.isArray(rawLoopback) ? rawLoopback.slice() : [];
      record.localLoopbackSnapshot = Array.from(new Set(localLoopback.map(String))).sort(compareCodePointStrings).join('\0');
      const integrity = ownObj(manifest, 'integrity');
      const rawMainSha = ownProp(integrity, 'mainHookBundleSha256');
      record.mainHookBundleSha256 = typeof rawMainSha === 'string' ? rawMainSha : null;
      const isTrusted = loaded.effectiveTrustLevel
        ? loaded.effectiveTrustLevel === TRUST_LEVELS.TRUSTED
        : ownProp(manifest, 'trustLevel') === TRUST_LEVELS.TRUSTED;
      const netBinding = {
        pluginId,
        allowLoopback: Boolean(isTrusted && localLoopback.length > 0),
        localLoopback,
      };
      const broker = createLeastPrivilegeBroker(pluginId, record, netBinding);
      const exp = loaded.exports;
      if (typeof exp === 'function') {
        hookFn = exp;
      } else if (exp && typeof exp.onMainReady === 'function') {
        hookFn = exp.onMainReady;
      } else if (exp && typeof exp.activate === 'function') {
        hookFn = exp.activate;
      }
      if (exp && typeof exp.dispose === 'function') {
        record.dispose = () => exp.dispose(broker);
      }
      if ((revocationEpochByPlugin.get(pluginId) || 0) !== startRevEpoch) {
        record.disposing = true;
        record.disposed = true;
        if (typeof record.cleanup === 'function') {
          try {
            record.cleanup();
          } catch (cleanErr) {
            recordDiag(
              DIAGNOSTIC_LOG_LEVELS.WARN,
              'MAIN_HOOK_CLEANUP_ERR',
              `${pluginId}: ${toClosedHookDiagCode(cleanErr, 'ERR_CLEANUP_FAILED')}`
            );
          }
          record.cleanup = null;
        }
        lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSED);
        return { ok: false, reason: 'ERR_MAIN_HOOK_REVOKED' };
      }
      activeHooks.set(pluginId, record);
      record.broker = broker;
    } catch (initErr) {
      if (typeof record.cleanup === 'function') {
        try {
          record.cleanup();
        } catch (cleanErr) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'MAIN_HOOK_CLEANUP_ERR',
            `${pluginId}: ${cleanErr && cleanErr.code ? cleanErr.code : 'ERR_CLEANUP_FAILED'}`
          );
        }
        record.cleanup = null;
      }
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.FAILED);
      const errCode = toClosedHookDiagCode(initErr, 'ERR_MAIN_HOOK_ACTIVATE_FAILED');
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_ACTIVATE_FAILED', `${pluginId}: ${errCode}`);
      return { ok: false, reason: 'ERR_MAIN_HOOK_ACTIVATE_FAILED', error: errCode };
    }
    const broker = record.broker;
    delete record.broker;
    if (hookFn) {
      let timedOut = false;
      let rawCallPromise = null;
      try {
        const activeHookFn = hookFn;
        rawCallPromise = Promise.resolve().then(() => activeHookFn(broker));
        const ret = await withTimeout(rawCallPromise, mainHookTimeoutMs, `${pluginId}:activate`);
        if (typeof ret === 'function') {
          record.disposers.push(ret);
        } else if (ret && typeof ret.dispose === 'function') {
          record.disposers.push(() => ret.dispose());
        }
        if (
          (revocationEpochByPlugin.get(pluginId) || 0) !== startRevEpoch ||
          record.disposing ||
          record.disposed
        ) {
          await disposePluginHook(pluginId);
          return { ok: false, reason: 'ERR_MAIN_HOOK_REVOKED' };
        }
      } catch (err) {
        timedOut = Boolean(err && typeof err === 'object' && timeoutErrorSet.has(err));
        if (timedOut && rawCallPromise !== null) {
          rawCallPromise.then(
            (lateRet) => {
              try {
                let lateOutcome = null;
                if (typeof lateRet === 'function') lateOutcome = lateRet();
                else if (lateRet && typeof lateRet.dispose === 'function') lateOutcome = lateRet.dispose();
                if (lateOutcome && typeof lateOutcome.then === 'function') {
                  Promise.resolve(lateOutcome).catch((lateAsyncErr) => {
                    recordDiag(
                      DIAGNOSTIC_LOG_LEVELS.WARN,
                      'MAIN_HOOK_LATE_DISPOSE_ERR',
                      `${pluginId}: ${lateAsyncErr && lateAsyncErr.code ? lateAsyncErr.code : 'ERR_LATE_DISPOSE'}`
                    );
                  });
                }
              } catch (lateErr) {
                recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_LATE_DISPOSE_ERR', `${pluginId}: ${lateErr && lateErr.code ? lateErr.code : 'ERR_LATE_DISPOSE'}`);
              }
            },
            (lateRej) => {
              recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_LATE_REJECT_ERR', `${pluginId}: ${lateRej && lateRej.code ? lateRej.code : 'ERR_LATE_REJECT'}`);
            }
          );
        }
        const errCode = toClosedHookDiagCode(err, 'ERR_MAIN_HOOK_ACTIVATE_FAILED');
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_ACTIVATE_FAILED', `${pluginId}: ${errCode}`);
        await disposePluginHook(pluginId);
        lifecycleStates.set(pluginId, LIFECYCLE_STATES.FAILED);
        return { ok: false, reason: 'ERR_MAIN_HOOK_ACTIVATE_FAILED', error: errCode };
      }
    }

    if (
      (revocationEpochByPlugin.get(pluginId) || 0) !== startRevEpoch ||
      record.disposing ||
      record.disposed
    ) {
      await disposePluginHook(pluginId);
      return { ok: false, reason: 'ERR_MAIN_HOOK_REVOKED' };
    }
    lifecycleStates.set(pluginId, LIFECYCLE_STATES.ACTIVE);
    return { ok: true, bundleSha256: loaded.bundleSha256 };
  }

  async function isActiveHookStillTrusted(addon, activeRec, policy) {
    if (!addon || !activeRec) return false;
    const entryPath = addon.resolvedEntries && addon.resolvedEntries.mainHookScript;
    if (!entryPath) return false;
    const pluginRoot = pluginsRootDir ? path.join(pluginsRootDir, addon.pluginId) : path.dirname(entryPath);
    try {
      const snap = await snapshotPluginBundleInMemoryAsync(pluginRoot);
      if (!snap || !snap.bundleSha256 || (activeRec.bundleSha256 && snap.bundleSha256 !== activeRec.bundleSha256)) {
        return false;
      }
      const manifest = ownObj(addon, 'manifest');
      const integrity = ownObj(manifest, 'integrity');
      const rawMainSha = ownProp(integrity, 'mainHookBundleSha256');
      const manifestIntegrity = typeof rawMainSha === 'string' ? rawMainSha : null;
      if (manifestIntegrity && manifestIntegrity !== snap.bundleSha256) {
        return false;
      }
      if (manifestIntegrity !== activeRec.mainHookBundleSha256) {
        return false;
      }
      const perms = ownObj(manifest, 'permissions');
      const netPerm = ownObj(perms, 'net');
      const rawLoopback = ownProp(netPerm, 'localLoopback');
      const curLoopbackSnap = (Array.isArray(rawLoopback)
        ? Array.from(new Set(rawLoopback.map(String))).sort(compareCodePointStrings)
        : []
      ).join('\0');
      if (curLoopbackSnap !== activeRec.localLoopbackSnapshot) {
        return false;
      }
      const decision = evaluateTrustDecision(
        addon.manifest,
        { mainHookBundleSha256: snap.bundleSha256 },
        policy,
        { strictTrustPolicy, checkTarget: CAPABILITIES.MAIN_HOOK }
      );
      return Boolean(decision && decision.ok);
    } catch (err) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'MAIN_HOOK_TRUST_CHECK_ERR',
        `${addon.pluginId}: ${toClosedHookDiagCode(err, 'ERR_MAIN_HOOK_TRUST_CHECK_FAILED')}`
      );
      return false;
    }
  }

  function reconcile(activeAddons, policy) {
    const revEpochSnapshot = new Map();
    for (const addon of activeAddons || []) {
      try {
        if (addon && typeof addon.pluginId === 'string') {
          revEpochSnapshot.set(addon.pluginId, revocationEpochByPlugin.get(addon.pluginId) || 0);
        }
      } catch (_epochReadErr) {
        // Defer invalid/throwing addon entry handling to serialized opChain try/catch below.
      }
    }
    opChain = opChain
      .then(async () => {
        const wantedById = new Map();
        for (const addon of activeAddons || []) {
          if (addon && addon.resolvedEntries && addon.resolvedEntries.mainHookScript) {
            wantedById.set(addon.pluginId, addon);
          }
        }
        for (const existingId of Array.from(activeHooks.keys())) {
          const addon = wantedById.get(existingId);
          if (!addon) {
            await disposePluginHook(existingId);
            continue;
          }
          const stillTrusted = await isActiveHookStillTrusted(addon, activeHooks.get(existingId), policy);
          if (!stillTrusted) {
            await disposePluginHook(existingId);
          }
        }
        for (const addon of activeAddons || []) {
          if (addon && addon.resolvedEntries && addon.resolvedEntries.mainHookScript) {
            const expectedEpoch = revEpochSnapshot.has(addon.pluginId)
              ? revEpochSnapshot.get(addon.pluginId)
              : (revocationEpochByPlugin.get(addon.pluginId) || 0);
            await activatePluginHook(addon, policy, expectedEpoch);
          }
        }
      })
      .catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_RECONCILE_ERR', toClosedHookDiagCode(err, 'ERR_MAIN_HOOK_RECONCILE_FAILED'));
      });
    return opChain;
  }

  function revokePluginImmediately(pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return;
    revocationEpochByPlugin.set(pluginId, (revocationEpochByPlugin.get(pluginId) || 0) + 1);
    const rec = activeHooks.get(pluginId);
    if (rec) {
      rec.disposing = true;
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.DISPOSING);
    }
    if (portAllocator && typeof portAllocator.revokePluginLeasesSync === 'function') {
      try {
        portAllocator.revokePluginLeasesSync(pluginId);
      } catch (relErr) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_PORT_REVOKE_ERR', `${pluginId}: ${toClosedHookDiagCode(relErr, 'ERR_PORT_RELEASE_FAILED')}`);
      }
    }
  }

  function disposeAll() {
    opChain = opChain
      .then(async () => {
        for (const id of Array.from(activeHooks.keys())) {
          await disposePluginHook(id);
        }
      })
      .catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_DISPOSE_ERR', toClosedHookDiagCode(err, 'ERR_MAIN_HOOK_DISPOSE_FAILED'));
      });
    return opChain;
  }

  return Object.freeze({
    reconcile,
    revokePluginImmediately,
    disposeAll,
    getActivePluginIds: () =>
      Array.from(activeHooks.entries())
        .filter(([, rec]) => rec && !rec.disposing)
        .map(([id]) => id),
  });
}

module.exports = {
  createMainHookRunner,
};
