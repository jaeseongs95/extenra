'use strict';

/**
 * Host-Owned Dynamic Loopback Port Allocation Layer (v3.9.0 — SOLID #0).
 *
 * Centralizes loopback port allocation inside Main Process so trusted plugins and their
 * sidecars NEVER fail on occupied hardcoded ports or widen firewall/broker allowlists:
 * - Probes `127.0.0.1` via exclusive OS sockets (`net.createServer`), trying preferred
 *   `profile.namedLoopbackTargets[target]` first and falling back cleanly to OS-assigned
 *   ephemeral ports (`port: 0`) excluding `DEFAULT_RESERVED_DENY_PORTS`, active bridge ports,
 *   and sibling leases.
 * - Serializes all mutations via an internal async queue (`opChain`) and atomic writes via
 *   `fs-safety.js` (`writeAtomicUtf8FileSafe` with full ancestor + UNC/junction checks).
 * - Confines CSPRNG per-lease `leaseToken` strictly to Main Process & `port-leases/<pluginId>.json`;
 *   public views (`sanitizePublicLeaseView` and `port-allocations.json`) omit `leaseToken`.
 */

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  DEFAULT_MAX_LEASES_PER_PLUGIN,
  DEFAULT_MAX_GLOBAL_LEASES,
  DEFAULT_ROTATE_COOLDOWN_MS,
  DEFAULT_RESERVED_DENY_PORTS,
  PORT_ALLOCATIONS_FILENAME,
  PORT_LEASES_DIRNAME,
  isValidPortNumber,
  isValidPortPluginId,
  isValidPortTargetName,
  isPortDenied,
  authorizePluginPortTarget,
  sanitizePublicLeaseView,
} = require('../../core/port-allocation-policy');
const { evaluateTrustDecision } = require('../../core/trust-policy-port');
const {
  TRUST_LEVELS,
  CAPABILITIES,
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
} = require('../../core/domain-enums');
const {
  readVerifiedRendererBundleAsync,
  snapshotPluginBundleInMemoryAsync,
} = require('./trust-verifier');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  readFileBoundedNoFollowAsync,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
} = require('./fs-safety');

const MAX_EPHEMERAL_PROBE_ATTEMPTS = 16;

function makeLeaseKey(pluginId, target) {
  return `${pluginId}\0${target}`;
}

/**
 * Provides the default implementation for probe loopback port.
 *
 * @param {number} [port]
 * @returns {Promise<Record<string, unknown>>}
 */
function defaultProbeLoopbackPort(port = 0) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    let finished = false;
    const finish = (result) => {
      if (finished) return;
      finished = true;
      resolve(result);
    };
    if (typeof srv.unref === 'function') {
      srv.unref();
    }
    srv.once('error', (err) => {
      finish({ ok: false, code: (err && err.code) || 'EPROBE' });
    });
    srv.once('listening', () => {
      const addr = typeof srv.address === 'function' ? srv.address() : null;
      const boundPort = addr && typeof addr.port === 'number' ? addr.port : 0;
      try {
        srv.close(() => {
          if (isValidPortNumber(boundPort)) {
            finish({ ok: true, port: boundPort });
          } else {
            finish({ ok: false, code: 'ERR_INVALID_BOUND_PORT' });
          }
        });
      } catch (_closeErr) {
        finish({ ok: false, code: 'ERR_PROBE_CLOSE_FAILED' });
      }
    });
    try {
      srv.listen({ host: '127.0.0.1', port, exclusive: true });
    } catch (listenErr) {
      finish({ ok: false, code: (listenErr && listenErr.code) || 'EPROBE' });
    }
  });
}

/**
 * Acquires free port.
 *
 * @param {{ preferredPort?: unknown | null, deniedPorts?: Set<unknown>, probePortFn?: unknown, recordDiag?: unknown }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function acquireFreePort({ preferredPort = null, deniedPorts = new Set(), probePortFn = defaultProbeLoopbackPort, recordDiag = null } = {}) {
  if (isValidPortNumber(preferredPort) && !isPortDenied(preferredPort, deniedPorts)) {
    try {
      const prefRes = await probePortFn(preferredPort);
      if (prefRes && prefRes.ok && isValidPortNumber(prefRes.port) && !isPortDenied(prefRes.port, deniedPorts)) {
        return {
          ok: true,
          port: prefRes.port,
          preferredPort,
          fallbackUsed: false,
        };
      }
    } catch (err) {
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_PROBE_PREFERRED_ERR', err && err.code ? String(err.code) : 'ERR_PORT_PROBE_FAILED');
      }
    }
  }

  for (let attempt = 0; attempt < MAX_EPHEMERAL_PROBE_ATTEMPTS; attempt += 1) {
    try {
      const res = await probePortFn(0);
      if (res && res.ok && isValidPortNumber(res.port) && !isPortDenied(res.port, deniedPorts)) {
        return {
          ok: true,
          port: res.port,
          preferredPort: isValidPortNumber(preferredPort) ? preferredPort : null,
          fallbackUsed: isValidPortNumber(preferredPort),
        };
      }
    } catch (err) {
      if (typeof recordDiag === 'function') {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_PROBE_EPHEMERAL_ERR', err && err.code ? String(err.code) : 'ERR_PORT_PROBE_FAILED');
      }
    }
  }

  return { ok: false, reason: 'ERR_PORT_ALLOCATION_EXHAUSTED' };
}

/**
 * Creates the host-owned dynamic loopback port allocator with transactional lease persistence,
 * `127.0.0.1` binding isolation, and per-plugin `leaseToken` custody.
 *
 * @param {Record<string, unknown>} options
 * @returns {Record<string, Function>}
 */
function createLoopbackPortAllocator({
  hostDataDir = null,
  pluginsRootDir = null,
  namedLoopbackTargets = {},
  getExtraDeniedPorts = () => [],
  maxLeasesPerPlugin = DEFAULT_MAX_LEASES_PER_PLUGIN,
  maxGlobalLeases = DEFAULT_MAX_GLOBAL_LEASES,
  rotateCooldownMs = DEFAULT_ROTATE_COOLDOWN_MS,
  probePortFn = defaultProbeLoopbackPort,
  nowFn = () => Date.now(),
  hostPid = process.pid,
  recordDiag = () => {},
} = {}) {
  const effectiveMaxPerPlugin =
    Number.isInteger(maxLeasesPerPlugin) && maxLeasesPerPlugin >= 1 ? maxLeasesPerPlugin : DEFAULT_MAX_LEASES_PER_PLUGIN;
  const effectiveMaxGlobal =
    Number.isInteger(maxGlobalLeases) && maxGlobalLeases >= 1 ? maxGlobalLeases : DEFAULT_MAX_GLOBAL_LEASES;
  const effectiveRotateCooldown =
    typeof rotateCooldownMs === 'number' && Number.isFinite(rotateCooldownMs) && rotateCooldownMs >= 0
      ? rotateCooldownMs
      : DEFAULT_ROTATE_COOLDOWN_MS;
  const effectiveNamedMap =
    namedLoopbackTargets && typeof namedLoopbackTargets === 'object' ? namedLoopbackTargets : {};

  const hostInstanceId = crypto.randomBytes(12).toString('hex');
  const leasesByKey = new Map();
  const lastRotateAtByKey = new Map();
  let opChain = Promise.resolve();
  let inFlightOps = 0;
  let disposed = false;

  const cleanHostDataDir =
    typeof hostDataDir === 'string' && hostDataDir.trim() && !isUnsafePlatformPath(hostDataDir)
      ? path.resolve(hostDataDir.trim())
      : null;
  const cleanPluginsRootDir =
    typeof pluginsRootDir === 'string' && pluginsRootDir.trim() && !isUnsafePlatformPath(pluginsRootDir)
      ? path.resolve(pluginsRootDir.trim())
      : null;
  const allocationsFilePath = cleanHostDataDir ? path.join(cleanHostDataDir, PORT_ALLOCATIONS_FILENAME) : null;
  const portLeasesDir = cleanHostDataDir ? path.join(cleanHostDataDir, PORT_LEASES_DIRNAME) : null;

  function serializeTask(fn) {
    inFlightOps += 1;
    const run = opChain.then(fn, fn).finally(() => {
      inFlightOps -= 1;
    });
    opChain = run.catch((err) => {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_TASK_ERR', err && err.code ? String(err.code) : 'ERR_PORT_ALLOC_TASK_FAILED');
    });
    return run;
  }

  function buildDeniedPortSet(extraExcludePort = null, activeLeases = leasesByKey) {
    const denied = new Set(DEFAULT_RESERVED_DENY_PORTS);
    try {
      const extras = typeof getExtraDeniedPorts === 'function' ? getExtraDeniedPorts() : [];
      if (extras && typeof extras[Symbol.iterator] === 'function') {
        for (const p of extras) {
          if (isValidPortNumber(p)) denied.add(p);
        }
      }
    } catch (err) {
      const errCode = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_EXTRA_DENIED_PORTS_FAILED';
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'ERR_EXTRA_DENIED_PORTS_FAILED', errCode);
    }
    const sourceLeases = activeLeases && typeof activeLeases.values === 'function' ? activeLeases : leasesByKey;
    for (const lease of sourceLeases.values()) {
      if (isValidPortNumber(lease.port)) denied.add(lease.port);
    }
    if (isValidPortNumber(extraExcludePort)) {
      denied.add(extraExcludePort);
    }
    return denied;
  }

  function formatLeaseResult(lease, { includeToken = false } = {}) {
    if (!lease) {
      return Object.freeze({ ok: false, reason: 'ERR_PORT_LEASE_UNAVAILABLE' });
    }
    if (includeToken) {
      return Object.freeze({
        ...sanitizePublicLeaseView(lease),
        leaseToken: lease.leaseToken,
      });
    }
    return sanitizePublicLeaseView(lease);
  }

  function getPreferredPortForTarget(target) {
    if (!Object.hasOwn(effectiveNamedMap, target)) return null;
    const raw = Number(effectiveNamedMap[target]);
    return isValidPortNumber(raw) ? raw : null;
  }

  function formatLeaseRemoveError(err) {
    const code = err && typeof err.code === 'string' && err.code ? `:${err.code}` : '';
    return `ERR_PORT_LEASE_REMOVE_FAILED${code}`;
  }

  function classifyBoundedReadResult(readRes, errPrefix) {
    if (readRes.ok) {
      return { ok: true, exists: true, raw: readRes.text, reason: null };
    }
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return { ok: true, exists: false, raw: null, reason: null };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE
    ) {
      return { ok: false, exists: null, raw: null, reason: `${errPrefix}_NON_REGULAR_OR_SYMLINK` };
    }
    const err = readRes.err;
    const detail = err && err.code ? `${errPrefix}_READ_FAILED:${err.code}` : `${errPrefix}_READ_FAILED`;
    return { ok: false, exists: null, raw: null, reason: detail };
  }

  async function readExistingRegularUtf8Async(filePath, errPrefix = 'ERR_PORT_ALLOC') {
    const readRes = await readFileBoundedNoFollowAsync(filePath, {
      maxBytes: 1024 * 1024,
      encoding: 'utf8',
    });
    return classifyBoundedReadResult(readRes, errPrefix);
  }

  async function restorePersistedFileBestEffortAsync(filePath, prevSnap, atomicOpts) {
    try {
      if (!prevSnap || prevSnap.ok !== true) return;
      if (isUnsafePlatformPath(filePath) || (await hasUnsafeAncestorDirectoryAsync(filePath))) return;
      if (prevSnap.exists === true && typeof prevSnap.raw === 'string') {
        await writeAtomicUtf8FileSafeAsync(filePath, prevSnap.raw, atomicOpts);
      } else if (prevSnap.exists === false) {
        const curStat = await lstatSafeNoFollowAsync(filePath);
        if (curStat && !curStat.isSymbolicLink() && curStat.isFile()) {
          await fs.promises.unlink(filePath);
        }
      }
    } catch (rollbackErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'PORT_ALLOC_ROLLBACK_ERR',
        rollbackErr && rollbackErr.code ? String(rollbackErr.code) : 'ERR_PORT_ALLOC_ROLLBACK_FAILED'
      );
    }
  }

  async function restoreRemovedLeaseSnapshotsAsync(removedSnapshots, atomicOpts) {
    for (let i = removedSnapshots.length - 1; i >= 0; i -= 1) {
      const entry = removedSnapshots[i];
      await restorePersistedFileBestEffortAsync(entry.filePath, entry.prevSnap, atomicOpts);
    }
  }

  async function readStaleLeaseDirEntriesAsync() {
    try {
      if (isUnsafePlatformPath(portLeasesDir) || (await hasUnsafeAncestorDirectoryAsync(portLeasesDir))) {
        return { ok: false, names: null, reason: 'ERR_PORT_LEASE_REMOVE_NON_REGULAR_OR_SYMLINK' };
      }
      const dirStat = await lstatSafeNoFollowAsync(portLeasesDir);
      if (!dirStat) return { ok: true, names: [], reason: null };
      if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
        return { ok: false, names: null, reason: 'ERR_PORT_LEASE_REMOVE_NON_REGULAR_OR_SYMLINK' };
      }
      return { ok: true, names: await fs.promises.readdir(portLeasesDir), reason: null };
    } catch (err) {
      return { ok: false, names: null, reason: formatLeaseRemoveError(err) };
    }
  }

  async function unlinkSingleStaleLeaseFileAsync(filePath, removedSnapshots) {
    const prevSnap = await readExistingRegularUtf8Async(filePath, 'ERR_PORT_LEASE_REMOVE');
    if (!prevSnap || !prevSnap.ok) {
      return { ok: false, reason: (prevSnap && prevSnap.reason) || 'ERR_PORT_LEASE_REMOVE_FAILED' };
    }
    if (!prevSnap.exists) return { ok: true, reason: null };
    try {
      await fs.promises.unlink(filePath);
      removedSnapshots.push({ filePath, prevSnap });
      return { ok: true, reason: null };
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code === 'ENOENT') return { ok: true, reason: null };
      return { ok: false, reason: formatLeaseRemoveError(unlinkErr) };
    }
  }

  async function removeStaleLeaseFilesAsync(activePluginsSet, atomicOpts) {
    if (!portLeasesDir) return { ok: true, reason: null };
    const dirRes = await readStaleLeaseDirEntriesAsync();
    if (!dirRes.ok) return { ok: false, reason: dirRes.reason };
    const removedSnapshots = [];
    for (let i = 0; i < dirRes.names.length; i += 1) {
      const name = dirRes.names[i];
      if (!name.endsWith('.json') || activePluginsSet.has(name.slice(0, -5))) continue;
      const unlinkRes = await unlinkSingleStaleLeaseFileAsync(path.join(portLeasesDir, name), removedSnapshots);
      if (!unlinkRes.ok) {
        await restoreRemovedLeaseSnapshotsAsync(removedSnapshots, atomicOpts);
        return { ok: false, reason: unlinkRes.reason };
      }
    }
    return { ok: true, reason: null };
  }

  function buildSnapshotPayloads(clearAll, sourceLeases = leasesByKey) {
    const updatedAt = new Date(nowFn()).toISOString();
    const publicAllocations = Object.create(null);
    const pluginBuckets = new Map();
    if (!clearAll) {
      const sortedEntries = Array.from(sourceLeases.values()).sort((a, b) => {
        if (a.pluginId !== b.pluginId) return a.pluginId < b.pluginId ? -1 : 1;
        return a.target < b.target ? -1 : Number(a.target > b.target);
      });
      for (let i = 0; i < sortedEntries.length; i += 1) {
        const lease = sortedEntries[i];
        if (!isValidPortPluginId(lease.pluginId)) continue;
        if (!Object.hasOwn(publicAllocations, lease.pluginId)) {
          publicAllocations[lease.pluginId] = Object.create(null);
        }
        publicAllocations[lease.pluginId][lease.target] = {
          host: '127.0.0.1',
          port: lease.port,
          origin: `http://127.0.0.1:${lease.port}`,
          leaseId: lease.leaseId,
          preferredPort: lease.preferredPort,
          fallbackUsed: lease.fallbackUsed,
          allocatedAt: lease.allocatedAt,
        };
        let bucket = pluginBuckets.get(lease.pluginId);
        if (!bucket) {
          bucket = Object.create(null);
          pluginBuckets.set(lease.pluginId, bucket);
        }
        bucket[lease.target] = {
          host: '127.0.0.1',
          port: lease.port,
          origin: `http://127.0.0.1:${lease.port}`,
          leaseId: lease.leaseId,
          leaseToken: lease.leaseToken,
          preferredPort: lease.preferredPort,
          fallbackUsed: lease.fallbackUsed,
          allocatedAt: lease.allocatedAt,
        };
      }
    }
    return {
      updatedAt,
      pluginBuckets,
      publicJson: JSON.stringify({ schemaVersion: 1, hostPid, hostInstanceId, updatedAt, allocations: publicAllocations }, null, 2) + '\n',
      allocWriteOpts: { maxBytes: 256 * 1024, tmpPrefix: 'port-alloc', errPrefix: 'ERR_PORT_ALLOC', chmodAfterRename: true },
      leaseWriteOpts: { maxBytes: 64 * 1024, dirMode: 0o700, tmpPrefix: 'port-lease', errPrefix: 'ERR_PORT_LEASE', chmodAfterRename: true },
    };
  }

  function validatePluginLeaseFilePath(pluginId) {
    if (!isValidPortPluginId(pluginId)) return null;
    const pluginFilePath = path.join(portLeasesDir, `${pluginId}.json`);
    return path.dirname(path.resolve(pluginFilePath)) === path.resolve(portLeasesDir) ? pluginFilePath : null;
  }

  function clearPersistedStateSync() {
    if (!cleanHostDataDir || !allocationsFilePath || !portLeasesDir) return;
    if (isUnsafePlatformPath(cleanHostDataDir) || hasUnsafeAncestorDirectory(cleanHostDataDir)) return;
    const hostDirStat = lstatSafeNoFollow(cleanHostDataDir);
    if (!hostDirStat || hostDirStat.isSymbolicLink() || !hostDirStat.isDirectory()) return;
    const allocStat = lstatSafeNoFollow(allocationsFilePath);
    if (allocStat || leasesByKey.size > 0) {
      const { publicJson, allocWriteOpts } = buildSnapshotPayloads(true);
      writeAtomicUtf8FileSafe(allocationsFilePath, publicJson, allocWriteOpts);
    }
    const leasesDirStat = lstatSafeNoFollow(portLeasesDir);
    if (!leasesDirStat || leasesDirStat.isSymbolicLink() || !leasesDirStat.isDirectory()) return;
    for (const name of fs.readdirSync(portLeasesDir)) {
      if (!name.endsWith('.json')) continue;
      const full = path.join(portLeasesDir, name);
      const st = lstatSafeNoFollow(full);
      if (st && !st.isSymbolicLink() && st.isFile()) {
        try {
          fs.unlinkSync(full);
        } catch (rmErr) {
          if (!rmErr || rmErr.code !== 'ENOENT') {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_CLEANUP_ERR', rmErr && rmErr.code ? String(rmErr.code) : 'ERR_PORT_ALLOC_UNLINK_FAILED');
          }
        }
      }
    }
  }

  async function validatePersistDirsAsync() {
    try {
      if (isUnsafePlatformPath(allocationsFilePath) || (await hasUnsafeAncestorDirectoryAsync(allocationsFilePath))) {
        return { ok: false, reason: 'ERR_PORT_ALLOC_NON_REGULAR_OR_SYMLINK' };
      }
      if (isUnsafePlatformPath(portLeasesDir) || (await hasUnsafeAncestorDirectoryAsync(portLeasesDir))) {
        return { ok: false, reason: 'ERR_PORT_LEASE_NON_REGULAR_OR_SYMLINK' };
      }
      const leasesDirStat = await lstatSafeNoFollowAsync(portLeasesDir);
      if (leasesDirStat && (leasesDirStat.isSymbolicLink() || !leasesDirStat.isDirectory())) {
        return { ok: false, reason: 'ERR_PORT_LEASE_NON_REGULAR_OR_SYMLINK' };
      }
      return { ok: true, reason: null };
    } catch (dirStatErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'PORT_ALLOC_DIR_STAT_ERR',
        dirStatErr && dirStatErr.code ? String(dirStatErr.code) : 'ERR_PORT_ALLOC_STAT_FAILED'
      );
      return { ok: false, reason: 'ERR_PORT_ALLOC_STAT_FAILED' };
    }
  }

  function recordRotateCooldown(key, ts) {
    lastRotateAtByKey.delete(key);
    lastRotateAtByKey.set(key, ts);
    if (lastRotateAtByKey.size > 1024) {
      const cutoff = ts - Math.max(rotateCooldownMs, 60000);
      for (const [k, v] of lastRotateAtByKey.entries()) {
        if (v < cutoff && !leasesByKey.has(k)) lastRotateAtByKey.delete(k);
        if (lastRotateAtByKey.size <= 512) break;
      }
      while (lastRotateAtByKey.size > 1024) {
        const oldest = lastRotateAtByKey.keys().next().value;
        if (oldest === undefined) break;
        lastRotateAtByKey.delete(oldest);
      }
    }
  }

  async function persistSnapshotAsync(sourceLeases = leasesByKey) {
    if (!cleanHostDataDir || !allocationsFilePath || !portLeasesDir) return { ok: true, reason: null };
    const dirCheck = await validatePersistDirsAsync();
    if (!dirCheck.ok) return { ok: false, reason: dirCheck.reason };

    const { updatedAt, pluginBuckets, publicJson, allocWriteOpts, leaseWriteOpts } = buildSnapshotPayloads(false, sourceLeases);
    const prevAllocSnap = await readExistingRegularUtf8Async(allocationsFilePath, 'ERR_PORT_ALLOC');
    if (!prevAllocSnap.ok) {
      return { ok: false, reason: prevAllocSnap.reason || 'ERR_PORT_ALLOC_READ_FAILED' };
    }
    const allocWrite = await writeAtomicUtf8FileSafeAsync(allocationsFilePath, publicJson, allocWriteOpts);
    if (!allocWrite.ok) {
      return { ok: false, reason: allocWrite.reason || 'ERR_PORT_ALLOC_WRITE_FAILED' };
    }

    const writtenLeases = [];
    const failWithCompensationAsync = async (reason) => {
      for (let i = writtenLeases.length - 1; i >= 0; i -= 1) {
        await restorePersistedFileBestEffortAsync(writtenLeases[i].filePath, writtenLeases[i].prevSnap, leaseWriteOpts);
      }
      await restorePersistedFileBestEffortAsync(allocationsFilePath, prevAllocSnap, allocWriteOpts);
      return { ok: false, reason };
    };

    for (const [pluginId, targets] of pluginBuckets.entries()) {
      const pluginFilePath = validatePluginLeaseFilePath(pluginId);
      if (!pluginFilePath) return failWithCompensationAsync(CORE_ERROR_CODES.INVALID_PLUGIN_ID);
      const prevLeaseSnap = await readExistingRegularUtf8Async(pluginFilePath, 'ERR_PORT_LEASE');
      if (!prevLeaseSnap.ok) {
        return failWithCompensationAsync(prevLeaseSnap.reason || 'ERR_PORT_LEASE_READ_FAILED');
      }
      const leaseJson = JSON.stringify({ schemaVersion: 1, hostPid, hostInstanceId, pluginId, updatedAt, targets }, null, 2) + '\n';
      const leaseWrite = await writeAtomicUtf8FileSafeAsync(pluginFilePath, leaseJson, leaseWriteOpts);
      if (!leaseWrite.ok) {
        return failWithCompensationAsync(leaseWrite.reason || 'ERR_PORT_LEASE_WRITE_FAILED');
      }
      writtenLeases.push({ filePath: pluginFilePath, prevSnap: prevLeaseSnap });
    }
    const purgeRes = await removeStaleLeaseFilesAsync(new Set(pluginBuckets.keys()), leaseWriteOpts);
    return purgeRes.ok ? { ok: true, reason: null } : failWithCompensationAsync(purgeRes.reason || 'ERR_PORT_LEASE_REMOVE_FAILED');
  }

  async function allocateUnsafe(
    pluginBinding,
    targetName,
    { forceRotate = false, includeToken = false, deferPersist = false, stagedLeases = null, stagedRotates = null } = {}
  ) {
    if (disposed) {
      return { ok: false, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
    }
    const auth = authorizePluginPortTarget(pluginBinding, targetName);
    if (!auth.ok) {
      return { ok: false, reason: auth.reason };
    }
    const { pluginId, target } = auth;
    const key = makeLeaseKey(pluginId, target);
    const activeLeases = stagedLeases || leasesByKey;
    const activeRotates = stagedRotates || lastRotateAtByKey;
    const existing = activeLeases.get(key) || null;

    if (existing && !forceRotate) {
      return formatLeaseResult(existing, { includeToken });
    }

    const nowMs = nowFn();
    if (effectiveRotateCooldown > 0 && activeRotates.has(key)) {
      const lastRotate = activeRotates.get(key);
      if (nowMs - lastRotate < effectiveRotateCooldown) {
        return { ok: false, reason: 'ERR_PORT_ROTATE_RATE_LIMITED' };
      }
    }

    if (!existing) {
      let pluginCount = 0;
      for (const l of activeLeases.values()) {
        if (l && l.pluginId === pluginId) pluginCount += 1;
      }
      if (pluginCount >= effectiveMaxPerPlugin) {
        return { ok: false, reason: 'ERR_PORT_PLUGIN_QUOTA_EXCEEDED' };
      }
      if (activeLeases.size >= effectiveMaxGlobal) {
        return { ok: false, reason: 'ERR_PORT_GLOBAL_QUOTA_EXCEEDED' };
      }
    }

    const preferredPort = existing && forceRotate ? null : getPreferredPortForTarget(target);
    const deniedPorts = buildDeniedPortSet(
      existing && forceRotate && isValidPortNumber(existing.port) ? existing.port : null,
      activeLeases
    );
    const acquired = await acquireFreePort({ preferredPort, deniedPorts, probePortFn, recordDiag });
    if (disposed) {
      return { ok: false, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
    }
    if (!acquired.ok) {
      return { ok: false, reason: acquired.reason };
    }

    const lease = {
      pluginId,
      target,
      port: acquired.port,
      preferredPort: acquired.preferredPort,
      fallbackUsed: acquired.fallbackUsed,
      leaseId: crypto.randomBytes(16).toString('hex'),
      leaseToken: crypto.randomBytes(32).toString('hex'),
      allocatedAt: new Date(nowMs).toISOString(),
      hostPid,
    };
    if (!deferPersist) {
      const nextLeases = new Map(activeLeases);
      nextLeases.set(key, lease);
      const persisted = await persistSnapshotAsync(nextLeases);
      if (!persisted || !persisted.ok) {
        return { ok: false, reason: (persisted && persisted.reason) || 'ERR_PORT_ALLOC_WRITE_FAILED' };
      }
    }
    activeLeases.set(key, lease);
    if (existing && forceRotate) {
      if (stagedRotates) {
        stagedRotates.set(key, nowMs);
      } else {
        recordRotateCooldown(key, nowMs);
      }
    }
    recordDiag(
      DIAGNOSTIC_LOG_LEVELS.INFO,
      'LOOPBACK_PORT_ALLOCATED',
      `${pluginId}:${target} -> 127.0.0.1:${lease.port}${lease.fallbackUsed ? ` (fallback from ${lease.preferredPort})` : ''}`
    );
    return formatLeaseResult(lease, { includeToken });
  }

  function allocateForPlugin(pluginBinding, targetName, opts = {}) {
    return serializeTask(() => allocateUnsafe(pluginBinding, targetName, opts));
  }

  function resolveForPlugin(pluginBinding, targetName, { includeToken = false } = {}) {
    return serializeTask(async () => {
      if (disposed) {
        return { ok: false, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
      }
      const auth = authorizePluginPortTarget(pluginBinding, targetName);
      if (!auth.ok) {
        return { ok: false, reason: auth.reason };
      }
      const existing = leasesByKey.get(makeLeaseKey(auth.pluginId, auth.target));
      if (existing) {
        return formatLeaseResult(existing, { includeToken });
      }
      return allocateUnsafe(pluginBinding, auth.target, { forceRotate: false, includeToken });
    });
  }

  function peekForPlugin(pluginBinding, targetName, { includeToken = false } = {}) {
    const auth = authorizePluginPortTarget(pluginBinding, targetName);
    if (!auth.ok) {
      return { ok: false, reason: auth.reason };
    }
    const existing = leasesByKey.get(makeLeaseKey(auth.pluginId, auth.target));
    if (!existing) {
      return { ok: false, reason: 'ERR_PORT_NOT_ALLOCATED' };
    }
    return formatLeaseResult(existing, { includeToken });
  }

  function releaseForPlugin(pluginBinding, targetName) {
    return serializeTask(async () => {
      if (disposed) {
        return { ok: false, released: false, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
      }
      const auth = authorizePluginPortTarget(pluginBinding, targetName);
      if (!auth.ok) {
        return { ok: false, released: false, reason: auth.reason };
      }
      const key = makeLeaseKey(auth.pluginId, auth.target);
      const prevLease = leasesByKey.get(key) || null;
      if (!prevLease) {
        return { ok: true, released: false, reason: null };
      }
      const stagedLeases = new Map(leasesByKey);
      stagedLeases.delete(key);
      const persisted = await persistSnapshotAsync(stagedLeases);
      if (!persisted || !persisted.ok) {
        return { ok: false, released: false, reason: (persisted && persisted.reason) || 'ERR_PORT_ALLOC_WRITE_FAILED' };
      }
      leasesByKey.delete(key);
      recordRotateCooldown(key, nowFn());
      return { ok: true, released: true, reason: null };
    });
  }

  function releaseAllForPlugin(pluginId) {
    return serializeTask(async () => {
      if (disposed) {
        return { ok: false, count: 0, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
      }
      if (typeof pluginId !== 'string' || !pluginId.trim()) return { ok: true, count: 0 };
      const cleanId = pluginId.trim();
      if (!isValidPortPluginId(cleanId)) return { ok: false, count: 0, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
      const releaseTs = nowFn();
      const removed = [];
      for (const [k, lease] of leasesByKey.entries()) {
        if (lease.pluginId === cleanId) {
          removed.push({
            key: k,
            lease,
            hadPrevRotate: lastRotateAtByKey.has(k),
            prevRotateAt: lastRotateAtByKey.has(k) ? lastRotateAtByKey.get(k) : null,
          });
        }
      }
      if (removed.length === 0) {
        return { ok: true, count: 0 };
      }
      const stagedLeases = new Map(leasesByKey);
      for (let i = 0; i < removed.length; i += 1) {
        stagedLeases.delete(removed[i].key);
      }
      const persisted = await persistSnapshotAsync(stagedLeases);
      if (!persisted || !persisted.ok) {
        return { ok: false, count: 0, reason: (persisted && persisted.reason) || 'ERR_PORT_ALLOC_WRITE_FAILED' };
      }
      for (let i = 0; i < removed.length; i += 1) {
        leasesByKey.delete(removed[i].key);
        recordRotateCooldown(removed[i].key, releaseTs);
      }
      return { ok: true, count: removed.length };
    });
  }

  function listForPlugin(pluginBinding, { includeToken = false } = {}) {
    if (!pluginBinding || typeof pluginBinding !== 'object' || typeof pluginBinding.pluginId !== 'string' || !pluginBinding.pluginId.trim()) {
      return Object.freeze({ ok: false, ports: Object.freeze([]), reason: 'ERR_PORT_ALLOC_NOT_DECLARED' });
    }
    const cleanId = pluginBinding.pluginId.trim();
    if (cleanId.includes('..') || cleanId.includes('/') || cleanId.includes('\\') || cleanId === '__proto__' || cleanId === 'constructor' || cleanId === 'prototype') {
      return Object.freeze({ ok: false, ports: Object.freeze([]), reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    if (!Object.hasOwn(pluginBinding, 'allowLoopback') || pluginBinding.allowLoopback !== true) {
      return Object.freeze({ ok: false, ports: Object.freeze([]), reason: 'ERR_PORT_ALLOC_TRUSTED_REQUIRED' });
    }
    if (!isValidPortPluginId(cleanId)) {
      return Object.freeze({ ok: false, ports: Object.freeze([]), reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID });
    }
    const out = [];
    for (const lease of leasesByKey.values()) {
      if (lease.pluginId === cleanId) {
        out.push(formatLeaseResult(lease, { includeToken }));
      }
    }
    out.sort((a, b) => (a.target < b.target ? -1 : Number(a.target > b.target)));
    return Object.freeze({ ok: true, ports: Object.freeze(out), reason: null });
  }

  async function isTrustedAddonEligibleAsync(addon, policy, strictTrustPolicy) {
    const own = (o, k) => (o && typeof o === 'object' && Object.hasOwn(o, k) ? o[k] : undefined);
    const manifest = own(addon, 'manifest');
    const addonPluginId = own(addon, 'pluginId');
    if (!manifest || own(manifest, 'trustLevel') !== TRUST_LEVELS.TRUSTED) return false;
    if (!isValidPortPluginId(addonPluginId)) return false;
    if (!strictTrustPolicy) return true;
    const approved = own(policy, 'approved');
    const approvedMap = approved && typeof approved === 'object' ? approved : null;
    const rec = approvedMap && Object.hasOwn(approvedMap, addonPluginId) ? approvedMap[addonPluginId] : null;
    if (!rec || typeof rec !== 'object') return false;

    const rawEntries = own(addon, 'resolvedEntries');
    const entries = rawEntries && typeof rawEntries === 'object' ? rawEntries : null;
    const rawRendererRoot = own(entries, 'rendererBundleRoot');
    const rendererBundleRoot = typeof rawRendererRoot === 'string' && rawRendererRoot ? rawRendererRoot : null;
    const rawMainHook = own(entries, 'mainHookScript');
    const mainHookScript = typeof rawMainHook === 'string' && rawMainHook ? rawMainHook : null;
    if (!rendererBundleRoot && !mainHookScript) return false;

    const rawPluginRootDir = own(entries, 'pluginRootDir');
    const rawPluginDir = own(entries, 'pluginDir');
    const resolvedPluginDir =
      (typeof rawPluginRootDir === 'string' && rawPluginRootDir) ||
      (typeof rawPluginDir === 'string' && rawPluginDir) ||
      (cleanPluginsRootDir ? path.join(cleanPluginsRootDir, addonPluginId) : null);

    if (rendererBundleRoot) {
      const manifestEntry = own(manifest, 'entry');
      if (!resolvedPluginDir || !manifestEntry || !own(manifestEntry, 'rendererBundle')) return false;
      const checkManifest = { ...manifest, pluginId: addonPluginId };
      const rCheck = await readVerifiedRendererBundleAsync(resolvedPluginDir, checkManifest, policy, {
        strictTrustPolicy: true,
        mainHookScript,
      });
      if (!rCheck || !rCheck.ok || rCheck.bundleSha256 !== own(rec, 'rendererBundleSha256')) return false;
    }
    if (mainHookScript) {
      const pluginDir = resolvedPluginDir || path.dirname(mainHookScript);
      if (!pluginDir || isUnsafePlatformPath(pluginDir)) {
        return false;
      }
      try {
        if (await hasUnsafeAncestorDirectoryAsync(pluginDir)) {
          return false;
        }
        const snap = await snapshotPluginBundleInMemoryAsync(pluginDir);
        if (
          manifest.integrity &&
          manifest.integrity.mainHookBundleSha256 &&
          manifest.integrity.mainHookBundleSha256 !== snap.bundleSha256
        ) {
          return false;
        }
        const caps = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
        const checkMainManifest = {
          ...manifest,
          pluginId: addon.pluginId,
          capabilities: caps.includes(CAPABILITIES.MAIN_HOOK) ? caps : [...caps, CAPABILITIES.MAIN_HOOK],
        };
        const dec = evaluateTrustDecision(checkMainManifest, { mainHookBundleSha256: snap.bundleSha256 }, policy, {
          strictTrustPolicy: true,
          checkTarget: CAPABILITIES.MAIN_HOOK,
        });
        if (!dec || !dec.ok || snap.bundleSha256 !== rec.mainHookBundleSha256) return false;
      } catch (err) {
        const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code)
          ? err.code
          : 'ERR_MAIN_HOOK_VERIFY_FAILED';
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_TRUST_CHECK_ERR', `${addon.pluginId}: ${code}`);
        return false;
      }
    }
    return true;
  }

  function reconcileActiveAddons(activeAddons, policy, { strictTrustPolicy = true } = {}) {
    return serializeTask(async () => {
      if (disposed) return { ok: false, reason: 'ERR_PORT_ALLOCATOR_DISPOSED' };
      const wantedBindings = [];
      const wantedKeys = new Set();

      for (const addon of activeAddons || []) {
        if (!addon || typeof addon.pluginId !== 'string') continue;
        if (!(await isTrustedAddonEligibleAsync(addon, policy, strictTrustPolicy))) continue;
        const netPerm =
          addon.manifest &&
          addon.manifest.permissions &&
          typeof addon.manifest.permissions === 'object' &&
          Object.hasOwn(addon.manifest.permissions, 'net') &&
          addon.manifest.permissions.net &&
          typeof addon.manifest.permissions.net === 'object'
            ? addon.manifest.permissions.net
            : null;
        const declaredLoopback =
          netPerm && Object.hasOwn(netPerm, 'localLoopback') && Array.isArray(netPerm.localLoopback)
            ? netPerm.localLoopback
            : [];
        const namedTargets = declaredLoopback.filter((entry) => isValidPortTargetName(entry));
        if (namedTargets.length === 0) continue;

        const binding = {
          pluginId: addon.pluginId,
          allowLoopback: true,
          localLoopback: namedTargets,
        };
        for (const target of namedTargets) {
          const key = makeLeaseKey(addon.pluginId, target);
          if (!wantedKeys.has(key)) {
            wantedKeys.add(key);
            wantedBindings.push({ binding, target });
          }
        }
      }

      const stagedLeases = new Map(leasesByKey);
      const stagedRotates = new Map(lastRotateAtByKey);

      let changed = false;
      for (const k of Array.from(stagedLeases.keys())) {
        if (!wantedKeys.has(k)) {
          stagedLeases.delete(k);
          changed = true;
        }
      }

      for (const item of wantedBindings) {
        const key = makeLeaseKey(item.binding.pluginId, item.target);
        if (!stagedLeases.has(key)) {
          const allocRes = await allocateUnsafe(item.binding, item.target, {
            forceRotate: false,
            includeToken: false,
            deferPersist: true,
            stagedLeases,
            stagedRotates,
          });
          if (!allocRes || !allocRes.ok) {
            const failReason =
              (allocRes && allocRes.reason) ||
              (disposed ? 'ERR_PORT_ALLOCATOR_DISPOSED' : 'ERR_PORT_ALLOC_FAILED');
            if (failReason === 'ERR_PORT_ROTATE_RATE_LIMITED') {
              recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'LOOPBACK_PORT_RECONCILE_COOLDOWN', `${item.binding.pluginId}:${item.target}`);
              continue;
            }
            if (!disposed) {
              recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'LOOPBACK_PORT_RECONCILE_ERR', `${item.binding.pluginId}:${item.target}: ${failReason}`);
            }
            return {
              ok: false,
              leaseCount: leasesByKey.size,
              reason: failReason,
            };
          }
          changed = true;
        }
      }

      let needsClearPersist = false;
      if (!changed && wantedBindings.length === 0 && allocationsFilePath) {
        try {
          needsClearPersist = Boolean(await lstatSafeNoFollowAsync(allocationsFilePath, fs.promises, { bigint: true }));
        } catch (statErr) {
          recordDiag(
            DIAGNOSTIC_LOG_LEVELS.WARN,
            'PORT_ALLOC_STAT_ERR',
            statErr && statErr.code ? String(statErr.code) : 'ERR_PORT_ALLOC_STAT_FAILED'
          );
          return {
            ok: false,
            leaseCount: leasesByKey.size,
            reason: 'ERR_PORT_ALLOC_STAT_FAILED',
          };
        }
      }
      if (changed || needsClearPersist) {
        const persisted = await persistSnapshotAsync(stagedLeases);
        if (!persisted || !persisted.ok) {
          return {
            ok: false,
            leaseCount: leasesByKey.size,
            reason: (persisted && persisted.reason) || 'ERR_PORT_ALLOC_WRITE_FAILED',
          };
        }
        if (disposed) {
          return {
            ok: false,
            leaseCount: leasesByKey.size,
            reason: 'ERR_PORT_ALLOCATOR_DISPOSED',
          };
        }
        leasesByKey.clear();
        for (const [sk, sv] of stagedLeases.entries()) {
          leasesByKey.set(sk, sv);
        }
        lastRotateAtByKey.clear();
        for (const [rk, rv] of stagedRotates.entries()) {
          lastRotateAtByKey.set(rk, rv);
        }
      }
      return { ok: true, leaseCount: leasesByKey.size };
    });
  }

  function getNamedTargetPortMapForPlugin(pluginBinding) {
    if (
      !pluginBinding ||
      typeof pluginBinding !== 'object' ||
      !Object.hasOwn(pluginBinding, 'allowLoopback') ||
      pluginBinding.allowLoopback !== true ||
      !Object.hasOwn(pluginBinding, 'pluginId') ||
      typeof pluginBinding.pluginId !== 'string'
    ) {
      return {};
    }
    const cleanId = pluginBinding.pluginId;
    if (!isValidPortPluginId(cleanId)) return {};
    const declared =
      Object.hasOwn(pluginBinding, 'localLoopback') && Array.isArray(pluginBinding.localLoopback)
        ? pluginBinding.localLoopback
        : [];
    const out = {};
    for (let i = 0; i < declared.length; i += 1) {
      const entry = declared[i];
      if (!isValidPortTargetName(entry)) continue;
      const lease = leasesByKey.get(makeLeaseKey(cleanId, entry));
      if (lease && isValidPortNumber(lease.port)) {
        out[entry] = lease.port;
      }
    }
    return out;
  }

  function resolveLeaseForPort(pluginBinding, port) {
    if (
      !pluginBinding ||
      typeof pluginBinding !== 'object' ||
      !Object.hasOwn(pluginBinding, 'allowLoopback') ||
      pluginBinding.allowLoopback !== true ||
      !Object.hasOwn(pluginBinding, 'pluginId') ||
      typeof pluginBinding.pluginId !== 'string'
    ) {
      return null;
    }
    if (!isValidPortNumber(port)) return null;
    const cleanId = pluginBinding.pluginId.trim();
    if (!isValidPortPluginId(cleanId)) return null;
    const declared =
      Object.hasOwn(pluginBinding, 'localLoopback') && Array.isArray(pluginBinding.localLoopback)
        ? pluginBinding.localLoopback
        : [];
    const declaredSet = new Set(declared.filter((e) => typeof e === 'string'));
    for (const lease of leasesByKey.values()) {
      if (lease.pluginId === cleanId && lease.port === port && declaredSet.has(lease.target)) {
        return {
          target: lease.target,
          leaseId: lease.leaseId,
          leaseToken: lease.leaseToken,
          port: lease.port,
        };
      }
    }
    return null;
  }

  function getStatus() {
    const plugins = Object.create(null);
    for (const lease of leasesByKey.values()) {
      if (!isValidPortPluginId(lease.pluginId)) continue;
      if (!Object.hasOwn(plugins, lease.pluginId)) {
        plugins[lease.pluginId] = Object.create(null);
      }
      plugins[lease.pluginId][lease.target] = sanitizePublicLeaseView(lease);
    }
    return Object.freeze({
      hostPid,
      hostInstanceId,
      leaseCount: leasesByKey.size,
      allocationsFile: allocationsFilePath,
      portLeasesDir,
      plugins,
    });
  }

  function clearDisposedState() {
    leasesByKey.clear();
    lastRotateAtByKey.clear();
    try {
      clearPersistedStateSync();
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_DISPOSE_ERR', err && err.code ? String(err.code) : 'ERR_PORT_ALLOC_DISPOSE_FAILED');
    }
  }

  function dispose() {
    disposed = true;
    clearDisposedState();
    if (inFlightOps > 0) {
      opChain = opChain.then(clearDisposedState, clearDisposedState);
    }
    return opChain;
  }

  function revokePluginLeasesSync(pluginId) {
    if (typeof pluginId !== 'string' || !pluginId) return 0;
    let removed = 0;
    for (const [k, lease] of Array.from(leasesByKey.entries())) {
      if (lease && lease.pluginId === pluginId) {
        leasesByKey.delete(k);
        lastRotateAtByKey.delete(k);
        removed += 1;
      }
    }
    if (removed > 0) {
      opChain = opChain
        .then(() => persistSnapshotAsync())
        .catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'PORT_ALLOC_REVOKE_ERR', err && err.code ? String(err.code) : 'ERR_PORT_ALLOC_PERSIST_FAILED');
        });
    }
    return removed;
  }

  return Object.freeze({
    allocateForPlugin,
    resolveForPlugin,
    peekForPlugin,
    releaseForPlugin,
    releaseAllForPlugin,
    revokePluginLeasesSync,
    listForPlugin,
    reconcileActiveAddons,
    getNamedTargetPortMapForPlugin,
    resolveLeaseForPort,
    getStatus,
    dispose,
  });
}

module.exports = {
  MAX_EPHEMERAL_PROBE_ATTEMPTS,
  defaultProbeLoopbackPort,
  acquireFreePort,
  createLoopbackPortAllocator,
};
