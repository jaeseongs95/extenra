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

function withTimeout(promiseOrVal, timeoutMs, label) {
  return new Promise((resolve, reject) => {
    let settled = false;
    // Keep timeout ref'd until promise settles (clearTimeout always runs on resolve/reject; unref breaks awaits on hanging promises)
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const err = new Error(`ERR_MAIN_HOOK_TIMEOUT:${label}:${timeoutMs}ms`);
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
function createMainHookRunner({
  pluginsRootDir,
  strictTrustPolicy = true,
  mainHookTimeoutMs = 5000,
  portAllocator = null,
  recordDiag = () => {},
  lifecycleStates = new Map(),
} = {}) {
  const activeHooks = new Map(); // pluginId -> { dispose, disposers, disposed, state }
  let opChain = Promise.resolve();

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
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_DISPOSE_ERR', `${pluginId}: ${err && err.message ? err.message : err}`);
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

  async function activatePluginHook(addon, policy) {
    const pluginId = addon.pluginId;
    if (activeHooks.has(pluginId)) return { ok: true, alreadyActive: true };
    const entryPath = addon.resolvedEntries && addon.resolvedEntries.mainHookScript;
    if (!entryPath) return { ok: true, skipped: true };

    lifecycleStates.set(pluginId, LIFECYCLE_STATES.ACTIVATING);
    const pluginRoot = pluginsRootDir ? path.join(pluginsRootDir, pluginId) : path.dirname(entryPath);
    const loaded = await loadVerifiedMainHookModuleAsync(entryPath, pluginRoot, addon.manifest, policy, {
      strictTrustPolicy,
    });
    if (!loaded.ok) {
      lifecycleStates.set(pluginId, LIFECYCLE_STATES.FAILED);
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'MAIN_HOOK_TRUST_REJECTED', `${pluginId}: ${loaded.reason}`);
      return { ok: false, reason: loaded.reason };
    }

    const initialNetPerm =
      addon.manifest &&
      addon.manifest.permissions &&
      typeof addon.manifest.permissions === 'object' &&
      addon.manifest.permissions.net &&
      typeof addon.manifest.permissions.net === 'object'
        ? addon.manifest.permissions.net
        : null;
    const initialLoopbackList = initialNetPerm && Array.isArray(initialNetPerm.localLoopback)
      ? Array.from(new Set(initialNetPerm.localLoopback.map(String))).sort()
      : [];
    const expectedManifestIntegrity =
      addon.manifest &&
      addon.manifest.integrity &&
      typeof addon.manifest.integrity === 'object' &&
      typeof addon.manifest.integrity.mainHookBundleSha256 === 'string'
        ? addon.manifest.integrity.mainHookBundleSha256
        : null;
    const record = {
      dispose: null,
      disposers: [],
      disposing: false,
      disposed: false,
      bundleSha256: loaded.bundleSha256 || null,
      mainHookBundleSha256: expectedManifestIntegrity,
      localLoopbackSnapshot: initialLoopbackList.join('\0'),
      cleanup: typeof loaded.cleanup === 'function' ? loaded.cleanup : null,
    };
    let hookFn = null;
    try {
      const netPerm =
        addon.manifest &&
        addon.manifest.permissions &&
        typeof addon.manifest.permissions === 'object' &&
        addon.manifest.permissions.net &&
        typeof addon.manifest.permissions.net === 'object'
          ? addon.manifest.permissions.net
          : null;
      const localLoopback = netPerm && Array.isArray(netPerm.localLoopback) ? netPerm.localLoopback.slice() : [];
      const isTrusted = loaded.effectiveTrustLevel
        ? loaded.effectiveTrustLevel === TRUST_LEVELS.TRUSTED
        : Boolean(addon.manifest && addon.manifest.trustLevel === TRUST_LEVELS.TRUSTED);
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
      recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_ACTIVATE_FAILED', `${pluginId}: ${initErr && initErr.message ? initErr.message : initErr}`);
      return { ok: false, reason: 'ERR_MAIN_HOOK_ACTIVATE_FAILED', error: initErr && initErr.message ? initErr.message : String(initErr) };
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
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_ACTIVATE_FAILED', `${pluginId}: ${err && err.message ? err.message : err}`);
        await disposePluginHook(pluginId);
        lifecycleStates.set(pluginId, LIFECYCLE_STATES.FAILED);
        return { ok: false, reason: 'ERR_MAIN_HOOK_ACTIVATE_FAILED', error: err && err.message ? err.message : String(err) };
      }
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
      const manifestIntegrity =
        addon.manifest &&
        addon.manifest.integrity &&
        typeof addon.manifest.integrity === 'object' &&
        typeof addon.manifest.integrity.mainHookBundleSha256 === 'string'
          ? addon.manifest.integrity.mainHookBundleSha256
          : null;
      if (manifestIntegrity && manifestIntegrity !== snap.bundleSha256) {
        return false;
      }
      if (manifestIntegrity !== activeRec.mainHookBundleSha256) {
        return false;
      }
      const netPerm =
        addon.manifest &&
        addon.manifest.permissions &&
        typeof addon.manifest.permissions === 'object' &&
        addon.manifest.permissions.net &&
        typeof addon.manifest.permissions.net === 'object'
          ? addon.manifest.permissions.net
          : null;
      const curLoopbackSnap = (netPerm && Array.isArray(netPerm.localLoopback)
        ? Array.from(new Set(netPerm.localLoopback.map(String))).sort()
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
    } catch (_err) {
      return false;
    }
  }

  function reconcile(activeAddons, policy) {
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
            await activatePluginHook(addon, policy);
          }
        }
      })
      .catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_RECONCILE_ERR', err && err.message ? err.message : String(err));
      });
    return opChain;
  }

  function disposeAll() {
    opChain = opChain
      .then(async () => {
        for (const id of Array.from(activeHooks.keys())) {
          await disposePluginHook(id);
        }
      })
      .catch((err) => {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.ERROR, 'MAIN_HOOK_DISPOSE_ERR', err && err.message ? err.message : String(err));
      });
    return opChain;
  }

  return Object.freeze({
    reconcile,
    disposeAll,
    getActivePluginIds: () => Array.from(activeHooks.keys()),
  });
}

module.exports = {
  createMainHookRunner,
};
