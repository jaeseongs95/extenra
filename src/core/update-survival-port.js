'use strict';

/**
 * Vendor- and runtime-neutral Update Survival Port & Eligibility State Machine (SOLID #0).
 *
 * Enforces:
 * - Auto-repatch ONLY when `status === 'UPDATED_UNPATCHED'` and `rolledBackAt == null`
 *   (never overrides an intentional `--rollback`).
 * - Per-`asarSha256` circuit breaker (max 1 persistent failure per target build hash).
 * - macOS (`darwin`) detect-only guardrail until code-signing/updater verification passes.
 */

const { ASAR_STATUSES } = require('./domain-enums');

const RECONCILE_STATUSES = Object.freeze({
  UPDATED_UNPATCHED: ASAR_STATUSES.UPDATED_UNPATCHED,
  DIAG_MISSING: 'DIAG_MISSING',
  NO_TARGET: ASAR_STATUSES.NO_ASAR,
  INTENTIONAL_ROLLBACK_PRESERVED: 'INTENTIONAL_ROLLBACK_PRESERVED',
  ALREADY_PATCHED: 'ALREADY_PATCHED',
  NOT_UPDATED_UNPATCHED: 'NOT_UPDATED_UNPATCHED',
  MACOS_DETECT_ONLY: 'MACOS_DETECT_ONLY',
  CIRCUIT_BREAKER_TRIPPED: 'CIRCUIT_BREAKER_TRIPPED',
  ELIGIBLE_UPDATED_UNPATCHED: 'ELIGIBLE_UPDATED_UNPATCHED',
});

const DEFAULT_CIRCUIT_BREAKER_MAX_FAILURES = 1;
const DEFAULT_ACK_TIMEOUT_MS = 250;
const DEFAULT_WAIT_TIMEOUT_MS = 45000;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

const ALLOWED_PLATFORMS = Object.freeze(['win32', 'darwin', 'linux']);
const TRANSIENT_LOCK_REASONS = new Set([
  ASAR_STATUSES.ERR_TARGET_LOCKED_APP_RUNNING,
  'ERR_LOCK_TIMEOUT',
  'ERR_LOCK_FAILED',
]);

/**
 * Validates update-survival reconciliation configuration parameters, returning `null` when omitted.
 *
 * @param {Record<string, unknown> | null | undefined} cfg
 * @returns {{ updaterModule: string, method: string, platforms: readonly string[], ackTimeoutMs: number, waitTimeoutMs: number } | null}
 */
function assertValidUpdateSurvivalConfig(cfg) {
  if (cfg === null || cfg === undefined) return null;
  if (typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error('ERR_UPDATE_SURVIVAL_CONFIG_INVALID');
  }
  const updaterModule = typeof cfg.updaterModule === 'string' ? cfg.updaterModule.trim() : '';
  const method = typeof cfg.method === 'string' ? cfg.method.trim() : '';
  if (!updaterModule || /[\r\n\0]/.test(updaterModule)) {
    throw new Error('ERR_UPDATE_SURVIVAL_INVALID_UPDATER_MODULE');
  }
  if (!method || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(method)) {
    throw new Error('ERR_UPDATE_SURVIVAL_INVALID_METHOD');
  }
  const rawPlatforms = Array.isArray(cfg.platforms) ? cfg.platforms : ['win32'];
  const platforms = [];
  for (let i = 0; i < rawPlatforms.length; i += 1) {
    const p = String(rawPlatforms[i] || '').trim();
    if (!ALLOWED_PLATFORMS.includes(p)) {
      throw new Error(`ERR_UPDATE_SURVIVAL_INVALID_PLATFORM:${p}`);
    }
    if (!platforms.includes(p)) platforms.push(p);
  }
  const ackTimeoutMs =
    Number.isInteger(cfg.ackTimeoutMs) && cfg.ackTimeoutMs >= 20 && cfg.ackTimeoutMs <= 5000
      ? cfg.ackTimeoutMs
      : DEFAULT_ACK_TIMEOUT_MS;
  const waitTimeoutMs =
    Number.isInteger(cfg.waitTimeoutMs) && cfg.waitTimeoutMs >= 1000 && cfg.waitTimeoutMs <= 180000
      ? cfg.waitTimeoutMs
      : DEFAULT_WAIT_TIMEOUT_MS;

  return Object.freeze({
    updaterModule,
    method,
    platforms: Object.freeze(platforms),
    ackTimeoutMs,
    waitTimeoutMs,
  });
}

/**
 * Normalizes a persisted update-survival reconciliation state object with safe defaults.
 *
 * @param {Record<string, unknown> | null} raw
 * @returns {Record<string, unknown>}
 */
function normalizeReconcileState(raw) {
  const base = {
    schemaVersion: 1,
    failedBySha256: {},
    lastSuccess: null,
    lastRunAt: null,
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return base;
  }
  if (raw.failedBySha256 && typeof raw.failedBySha256 === 'object' && !Array.isArray(raw.failedBySha256)) {
    for (const [sha, entry] of Object.entries(raw.failedBySha256)) {
      if (!SHA256_HEX_RE.test(sha)) continue;
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const count = Number.isInteger(entry.count) && entry.count > 0 ? entry.count : 0;
      if (count <= 0) continue;
      base.failedBySha256[sha.toLowerCase()] = {
        count,
        reason: typeof entry.reason === 'string' ? entry.reason : 'UNKNOWN',
        appVersion: typeof entry.appVersion === 'string' ? entry.appVersion : null,
        lastAttemptAt: typeof entry.lastAttemptAt === 'string' ? entry.lastAttemptAt : null,
      };
    }
  }
  if (raw.lastSuccess && typeof raw.lastSuccess === 'object' && !Array.isArray(raw.lastSuccess)) {
    base.lastSuccess = {
      asarSha256: typeof raw.lastSuccess.asarSha256 === 'string' ? raw.lastSuccess.asarSha256 : null,
      appVersion: typeof raw.lastSuccess.appVersion === 'string' ? raw.lastSuccess.appVersion : null,
      at: typeof raw.lastSuccess.at === 'string' ? raw.lastSuccess.at : null,
    };
  }
  if (typeof raw.lastRunAt === 'string') {
    base.lastRunAt = raw.lastRunAt;
  }
  return base;
}

/**
 * Evaluates whether automatic post-update ASAR reconciliation is eligible to run right now.
 *
 * @param {{ diag?: Record<string, unknown> | null, state?: Record<string, unknown> | null, platform?: string, forceMacAutoRepatch?: boolean, maxFailuresPerSha?: number }} [params]
 * @returns {{ eligible: boolean, reason: string, asarSha256: string | null, status?: string | null, rolledBackAt?: string, appVersion?: string | null, priorFailure?: Record<string, unknown> }}
 */
function evaluateReconcileEligibility({
  diag,
  state,
  platform = process.platform,
  forceMacAutoRepatch = false,
  maxFailuresPerSha = DEFAULT_CIRCUIT_BREAKER_MAX_FAILURES,
} = {}) {
  const normalized = normalizeReconcileState(state);
  const hostDiag = diag && diag.host ? diag.host : diag;

  if (!hostDiag || typeof hostDiag !== 'object') {
    return { eligible: false, reason: RECONCILE_STATUSES.DIAG_MISSING, asarSha256: null };
  }
  const hasTarget = Object.hasOwn(hostDiag, 'targetExists') ? Boolean(hostDiag.targetExists) : Boolean(hostDiag.asarExists);
  if (!hasTarget) {
    return { eligible: false, reason: RECONCILE_STATUSES.NO_TARGET, asarSha256: null };
  }
  const rawShaCandidate =
    typeof hostDiag.targetSha256 === 'string' && hostDiag.targetSha256
      ? hostDiag.targetSha256
      : typeof hostDiag.asarSha256 === 'string' && hostDiag.asarSha256
        ? hostDiag.asarSha256
        : null;
  const asarSha256 = rawShaCandidate && SHA256_HEX_RE.test(rawShaCandidate) ? rawShaCandidate.toLowerCase() : null;

  if (hostDiag.rolledBackAt) {
    return {
      eligible: false,
      reason: RECONCILE_STATUSES.INTENTIONAL_ROLLBACK_PRESERVED,
      asarSha256,
      rolledBackAt: hostDiag.rolledBackAt,
    };
  }

  if (hostDiag.status !== RECONCILE_STATUSES.UPDATED_UNPATCHED || !hostDiag.updatedUnpatched) {
    return {
      eligible: false,
      reason: hostDiag.hostInstalled ? RECONCILE_STATUSES.ALREADY_PATCHED : RECONCILE_STATUSES.NOT_UPDATED_UNPATCHED,
      status: hostDiag.status || null,
      asarSha256,
    };
  }

  if (platform === 'darwin' && !forceMacAutoRepatch) {
    return {
      eligible: false,
      reason: RECONCILE_STATUSES.MACOS_DETECT_ONLY,
      asarSha256,
      appVersion: hostDiag.appVersion || null,
    };
  }

  const limit = Number.isInteger(maxFailuresPerSha) && maxFailuresPerSha >= 1
    ? maxFailuresPerSha
    : DEFAULT_CIRCUIT_BREAKER_MAX_FAILURES;

  const priorFailure =
    asarSha256 && Object.hasOwn(normalized.failedBySha256, asarSha256)
      ? normalized.failedBySha256[asarSha256]
      : null;
  if (priorFailure && priorFailure.count >= limit) {
    return {
      eligible: false,
      reason: RECONCILE_STATUSES.CIRCUIT_BREAKER_TRIPPED,
      asarSha256,
      priorFailure,
    };
  }

  return {
    eligible: true,
    reason: RECONCILE_STATUSES.ELIGIBLE_UPDATED_UNPATCHED,
    asarSha256,
    appVersion: hostDiag.appVersion || null,
  };
}

/**
 * Produces an immutable next reconciliation state after recording an attempt outcome.
 *
 * @param {Record<string, unknown> | null} state
 * @param {{ asarSha256?: string | null, ok?: boolean, reason?: string | null, appVersion?: string | null, nowIso?: string }} [event]
 * @returns {Record<string, unknown>}
 */
function recordReconcileOutcome(
  state,
  { asarSha256 = null, ok = false, reason = null, appVersion = null, nowIso = new Date().toISOString() } = {}
) {
  const next = normalizeReconcileState(state);
  next.lastRunAt = nowIso;
  const sha = typeof asarSha256 === 'string' && SHA256_HEX_RE.test(asarSha256) ? asarSha256.toLowerCase() : null;

  if (ok) {
    if (sha && Object.hasOwn(next.failedBySha256, sha)) {
      delete next.failedBySha256[sha];
    }
    next.lastSuccess = {
      asarSha256: sha,
      appVersion: appVersion || null,
      at: nowIso,
    };
    return next;
  }

  const errCode = typeof reason === 'string' && reason ? reason : 'ERR_RECONCILE_FAILED';
  // Transient Windows file locks do not permanently trip the per-SHA256 anchor circuit breaker.
  if (sha && !TRANSIENT_LOCK_REASONS.has(errCode)) {
    const prev = Object.hasOwn(next.failedBySha256, sha) ? next.failedBySha256[sha] : null;
    next.failedBySha256[sha] = {
      count: prev ? prev.count + 1 : 1,
      reason: errCode,
      appVersion: appVersion || null,
      lastAttemptAt: nowIso,
    };
  }
  return next;
}

const updateSurvivalPortExports = {
  DEFAULT_CIRCUIT_BREAKER_MAX_FAILURES,
  DEFAULT_ACK_TIMEOUT_MS,
  DEFAULT_WAIT_TIMEOUT_MS,
  ALLOWED_PLATFORMS,
  assertValidUpdateSurvivalConfig,
  normalizeReconcileState,
  evaluateReconcileEligibility,
  recordReconcileOutcome,
};

Object.defineProperty(updateSurvivalPortExports, 'TRANSIENT_LOCK_REASONS', {
  enumerable: true,
  get() {
    return new Set(TRANSIENT_LOCK_REASONS);
  },
});

module.exports = updateSurvivalPortExports;
