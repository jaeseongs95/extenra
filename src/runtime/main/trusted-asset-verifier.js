'use strict';

/**
 * Trusted Asset Policy & Cryptographic Verification Engine (Extenra v3.7.0).
 *
 * - Zero external dependencies (Node built-ins only; passes dist/runtime AST gate).
 * - Enforces fail-closed trusted source allowlists (`trusted-sources.json`) for BOTH
 *   new GitHub addon installs and host/plugin auto-updates.
 * - Verifies immutable GitHub Releases (rejects drafts, unapproved prereleases, and
 *   mutable branch tarballs by default), GitHub asset SHA-256 digests, `SHA256SUMS.txt`
 *   manifests, and optional detached Ed25519 signatures.
 * - Windows FS safety: `lstatSafeNoFollow` everywhere, rejects symlinks/junctions,
 *   uses atomic `writeFileSync(0o600)` + `renameSync`.
 */

const path = require('node:path');
const crypto = require('node:crypto');
const { parseSafeJson } = require('../shared/safe-json');
const {
  isUnsafePlatformPath,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
} = require('./fs-safety');
const { withExclusiveFileLockSync, withExclusiveFileLockAsync } = require('../../adapters/fs-lock-atomic');
const { sha256Hex } = require('./trust-verifier');
const { validatePluginId } = require('../../core/manifest-validator');
const { validateRawUrlSyntax } = require('../../core/net-policy');
const { normalizeSafeReasonCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  ASSET_VERIFICATION_TIERS,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  TRUST_VERIFICATION_MODES,
  LOCK_ERROR_CODES,
} = require('../../core/domain-enums');

const DEFAULT_TRUSTED_SOURCES_FILENAME = 'trusted-sources.json';
const DEFAULT_HOST_UPDATE_OWNER = 'jaeseongs95';
const DEFAULT_HOST_UPDATE_REPO = 'extenra';
const DEFAULT_TRUSTED_OWNERS = Object.freeze(['jaeseongs95']);

const MAX_TRUSTED_SOURCES_BYTES = 256 * 1024;
const MAX_CHECKSUM_ASSET_BYTES = 512 * 1024;
const MAX_SIG_ASSET_BYTES = 16 * 1024;
const GITHUB_OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)(?:\.|$)/i;

function toBufferView(input) {
  if (Buffer.isBuffer(input)) return input;
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

const CHECKSUM_ASSET_EXACT_NAMES = new Set([
  'sha256sums.txt',
  'sha256sums',
  'checksums.sha256',
  'checksums.txt',
]);

function writeAtomicUtf8(filePath, content, prefix = 'trusted-sources') {
  writeAtomicUtf8FileSafe(filePath, content, {
    tmpPrefix: prefix,
    errCodeSymlink: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
    retryCount: 1,
    throwOnError: true,
  });
}

/**
 * Checks whether valid git hub owner.
 *
 * @param {unknown} owner
 * @returns {boolean}
 */
function isValidGitHubOwner(owner) {
  return typeof owner === 'string' && GITHUB_OWNER_RE.test(owner.trim());
}

/**
 * Parses repo slug.
 *
 * @param {string} rawSlug
 * @returns {Record<string, unknown> | null}
 */
function parseRepoSlug(rawSlug) {
  if (typeof rawSlug !== 'string') return null;
  let trimmed = rawSlug.trim();
  if (trimmed.toLowerCase().startsWith('https://github.com/')) {
    trimmed = trimmed.slice('https://github.com/'.length);
  }
  while (trimmed.endsWith('/')) {
    trimmed = trimmed.slice(0, -1);
  }
  if (trimmed.toLowerCase().endsWith('.git')) {
    trimmed = trimmed.slice(0, -4);
  }
  const parts = trimmed.split('/');
  if (parts.length !== 2) return null;
  const [owner, repo] = parts;
  if (!isValidGitHubOwner(owner) || !GITHUB_REPO_RE.test(repo) || repo === '.' || repo === '..') {
    return null;
  }
  return { owner, repo, slug: `${owner}/${repo}` };
}

/**
 * Parses ed25519 public key.
 *
 * @param {unknown} pem
 * @returns {Record<string, unknown>}
 */
function parseEd25519PublicKey(pem) {
  if (pem === null || pem === undefined || pem === '') {
    return { ok: true, keyObj: null, normalizedPem: null };
  }
  if (typeof pem !== 'string' || pem.length > 4096) {
    return { ok: false, reason: 'ERR_INVALID_ED25519_PUBLIC_KEY' };
  }
  const normalizedPem = pem.replace(/\r\n/g, '\n').trim();
  try {
    const keyObj = crypto.createPublicKey(normalizedPem);
    if (!keyObj || keyObj.asymmetricKeyType !== 'ed25519') {
      return { ok: false, reason: 'ERR_INVALID_ED25519_PUBLIC_KEY' };
    }
    return { ok: true, keyObj, normalizedPem };
  } catch (err) {
    const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : 'ERR_KEY_PARSE_FAILED';
    return { ok: false, reason: 'ERR_INVALID_ED25519_PUBLIC_KEY', errorCode: code };
  }
}

function clampCheckIntervalHours(val) {
  const n = Number(val);
  if (!Number.isFinite(n) || n < 0) return 6;
  return Math.min(168, Math.round(n * 100) / 100);
}

/**
 * Returns the default trusted asset sources policy governing signed release checksum verification.
 *
 * @returns {Record<string, unknown>}
 */
function createDefaultTrustedSourcesPolicy() {
  return {
    schemaVersion: 1,
    mode: TRUST_VERIFICATION_MODES.STRICT,
    allowPrerelease: false,
    requireImmutableRelease: true,
    requireSignedRelease: false,
    allowUnverifiedBranchTarball: false,
    autoUpdate: {
      enabled: true,
      checkIntervalHours: 6,
      autoApplyHost: false,
      autoApplyRestrictedPlugins: false,
    },
    hostSource: {
      owner: DEFAULT_HOST_UPDATE_OWNER,
      repo: DEFAULT_HOST_UPDATE_REPO,
      publicKeyPem: null,
      requireSignature: false,
    },
    trustedOwners: DEFAULT_TRUSTED_OWNERS.slice(),
    trustedRepos: [],
  };
}

function ownProp(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function ownObj(obj, key) {
  const val = ownProp(obj, key);
  return val && typeof val === 'object' && !Array.isArray(val) ? val : null;
}

function normalizeTrustedRepoEntry(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const rawRepo = ownProp(raw, 'repo');
  const rawOwner = ownProp(raw, 'owner');
  const rawName = ownProp(raw, 'name');
  let parsed = null;
  if (typeof rawRepo === 'string') {
    parsed = parseRepoSlug(rawRepo);
  } else if (typeof rawOwner === 'string' && typeof rawName === 'string') {
    parsed = parseRepoSlug(`${rawOwner}/${rawName}`);
  }
  if (!parsed) return null;

  let publicKeyPem = null;
  const rawKey = ownProp(raw, 'publicKeyPem');
  if (rawKey !== undefined && rawKey !== null && rawKey !== '') {
    const keyCheck = parseEd25519PublicKey(rawKey);
    if (!keyCheck.ok) {
      throw new Error(keyCheck.reason);
    }
    publicKeyPem = keyCheck.normalizedPem;
  }

  const allowedPluginIds = [];
  const rawAllowedIds = ownProp(raw, 'allowedPluginIds');
  if (rawAllowedIds !== undefined && rawAllowedIds !== null) {
    if (!Array.isArray(rawAllowedIds)) {
      throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
    }
    const seenIds = new Set();
    for (let i = 0; i < rawAllowedIds.length; i += 1) {
      const rawId = rawAllowedIds[i];
      if (typeof rawId !== 'string') {
        throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
      }
      const id = rawId.trim();
      if (!id || !validatePluginId(id).ok) {
        throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
      }
      if (!seenIds.has(id)) {
        seenIds.add(id);
        allowedPluginIds.push(id);
      }
    }
  }

  return {
    repo: parsed.slug,
    owner: parsed.owner,
    name: parsed.repo,
    publicKeyPem,
    requireSignature: Boolean(ownProp(raw, 'requireSignature')),
    allowedPluginIds,
  };
}

/**
 * Normalizes trusted sources policy.
 *
 * @param {Record<string, unknown>} raw
 * @returns {Record<string, unknown>}
 */
function normalizeTrustedSourcesPolicy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
  }
  const defaults = createDefaultTrustedSourcesPolicy();
  const autoRaw = ownObj(raw, 'autoUpdate') || Object.create(null);
  const hostRaw = ownObj(raw, 'hostSource') || Object.create(null);

  let hostOwner = defaults.hostSource.owner;
  let hostRepo = defaults.hostSource.repo;
  const hostRawOwner = ownProp(hostRaw, 'owner');
  const hostRawRepo = ownProp(hostRaw, 'repo');
  if (typeof hostRawOwner === 'string' && typeof hostRawRepo === 'string') {
    const parsedHost = parseRepoSlug(`${hostRawOwner}/${hostRawRepo}`);
    if (!parsedHost) {
      throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
    }
    hostOwner = parsedHost.owner;
    hostRepo = parsedHost.repo;
  }

  let hostKeyPem = null;
  const hostRawPem = ownProp(hostRaw, 'publicKeyPem');
  if (hostRawPem !== undefined && hostRawPem !== null && hostRawPem !== '') {
    const keyRes = parseEd25519PublicKey(hostRawPem);
    if (!keyRes.ok) {
      throw new Error(keyRes.reason);
    }
    hostKeyPem = keyRes.normalizedPem;
  }

  const trustedOwners = [];
  const seenOwners = new Set();
  const rawOwners = ownProp(raw, 'trustedOwners');
  const ownersSrc = Array.isArray(rawOwners) ? rawOwners : defaults.trustedOwners;
  for (let i = 0; i < ownersSrc.length; i += 1) {
    const o = typeof ownersSrc[i] === 'string' ? ownersSrc[i].trim() : '';
    if (!o) continue;
    if (!isValidGitHubOwner(o)) {
      throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
    }
    const lower = o.toLowerCase();
    if (!seenOwners.has(lower)) {
      seenOwners.add(lower);
      trustedOwners.push(o);
    }
  }

  const trustedRepos = [];
  const seenRepos = new Set();
  const rawRepos = ownProp(raw, 'trustedRepos');
  if (Array.isArray(rawRepos)) {
    for (let i = 0; i < rawRepos.length; i += 1) {
      const normalized = normalizeTrustedRepoEntry(rawRepos[i]);
      if (!normalized) {
        throw new Error('ERR_TRUSTED_SOURCES_CORRUPTED');
      }
      const lowerSlug = normalized.repo.toLowerCase();
      if (!seenRepos.has(lowerSlug)) {
        seenRepos.add(lowerSlug);
        trustedRepos.push(normalized);
      }
    }
  }

  const rawInterval = ownProp(autoRaw, 'checkIntervalHours');
  return {
    schemaVersion: 1,
    mode:
      ownProp(raw, 'mode') === TRUST_VERIFICATION_MODES.PERMISSIVE
        ? TRUST_VERIFICATION_MODES.PERMISSIVE
        : TRUST_VERIFICATION_MODES.STRICT,
    allowPrerelease: Boolean(ownProp(raw, 'allowPrerelease')),
    requireImmutableRelease: ownProp(raw, 'requireImmutableRelease') !== false,
    requireSignedRelease: Boolean(ownProp(raw, 'requireSignedRelease')),
    allowUnverifiedBranchTarball: Boolean(ownProp(raw, 'allowUnverifiedBranchTarball')),
    autoUpdate: {
      enabled: ownProp(autoRaw, 'enabled') !== false,
      checkIntervalHours: clampCheckIntervalHours(
        rawInterval !== undefined ? rawInterval : defaults.autoUpdate.checkIntervalHours
      ),
      autoApplyHost: Boolean(ownProp(autoRaw, 'autoApplyHost')),
      autoApplyRestrictedPlugins: Boolean(ownProp(autoRaw, 'autoApplyRestrictedPlugins')),
    },
    hostSource: {
      owner: hostOwner,
      repo: hostRepo,
      publicKeyPem: hostKeyPem,
      requireSignature: Boolean(ownProp(hostRaw, 'requireSignature')),
    },
    trustedOwners,
    trustedRepos,
  };
}

function parseTrustedSourcesPolicyReadRes(policyPath, readRes) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return {
        ok: true,
        missing: true,
        path: policyPath,
        reason: null,
        error: null,
        policy: createDefaultTrustedSourcesPolicy(),
      };
    }
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) {
      return {
        ok: false,
        missing: false,
        path: policyPath,
        reason: 'ERR_TRUSTED_SOURCES_CORRUPTED',
        error: 'ERR_TRUSTED_SOURCES_TOO_LARGE',
        policy: null,
      };
    }
    if (
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
      readRes.kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
    ) {
      return {
        ok: false,
        missing: false,
        path: policyPath,
        reason: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
        error: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
        policy: null,
      };
    }
    const readErr = readRes.err;
    const rawReadErrCode = readErr && typeof readErr.code === 'string'
      ? readErr.code
      : String(readRes.kind || BOUNDED_READ_FAILURE_KINDS.READ_FAILED);
    return {
      ok: false,
      missing: false,
      path: policyPath,
      reason: 'ERR_TRUSTED_SOURCES_READ_FAILED',
      error: normalizeSafeReasonCode(rawReadErrCode, 'ERR_TRUSTED_SOURCES_READ_FAILED'),
      policy: null,
    };
  }
  try {
    const parsed = parseSafeJson(readRes.text);
    const normalized = normalizeTrustedSourcesPolicy(parsed);
    return {
      ok: true,
      missing: false,
      path: policyPath,
      reason: null,
      error: null,
      policy: normalized,
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    const normalizedCode = normalizeSafeReasonCode(msg, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    const reason =
      normalizedCode === 'ERR_INVALID_ED25519_PUBLIC_KEY' || normalizedCode === 'ERR_TRUSTED_SOURCES_CORRUPTED'
        ? normalizedCode
        : 'ERR_TRUSTED_SOURCES_READ_FAILED';
    return {
      ok: false,
      missing: false,
      path: policyPath,
      reason,
      error: reason,
      policy: null,
    };
  }
}

/**
 * Asynchronously loads and normalizes the host `trusted-sources.json` verification policy file.
 *
 * @param {string | null} policyPath
 * @returns {Promise<Record<string, unknown>>}
 */
async function loadTrustedSourcesPolicyAsync(policyPath) {
  if (!policyPath || typeof policyPath !== 'string') {
    return {
      ok: true,
      missing: true,
      path: null,
      reason: null,
      error: null,
      policy: createDefaultTrustedSourcesPolicy(),
    };
  }
  if (isUnsafePlatformPath(policyPath)) {
    return {
      ok: false,
      missing: false,
      path: policyPath,
      reason: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
      error: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
      policy: null,
    };
  }
  const readRes = await readFileBoundedNoFollowAsync(policyPath, {
    maxBytes: MAX_TRUSTED_SOURCES_BYTES,
    encoding: 'utf8',
  });
  return parseTrustedSourcesPolicyReadRes(policyPath, readRes);
}

/**
 * Loads trusted sources policy.
 *
 * @param {string} policyPath
 * @returns {Record<string, unknown>}
 */
function loadTrustedSourcesPolicy(policyPath) {
  if (!policyPath || typeof policyPath !== 'string') {
    return {
      ok: true,
      missing: true,
      path: null,
      reason: null,
      error: null,
      policy: createDefaultTrustedSourcesPolicy(),
    };
  }
  if (isUnsafePlatformPath(policyPath)) {
    return {
      ok: false,
      missing: false,
      path: policyPath,
      reason: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
      error: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
      policy: null,
    };
  }
  const readRes = readFileBoundedNoFollowSync(policyPath, {
    maxBytes: MAX_TRUSTED_SOURCES_BYTES,
    encoding: 'utf8',
  });
  return parseTrustedSourcesPolicyReadRes(policyPath, readRes);
}

function prepareTrustedSourcesSave(policyPath, policy) {
  if (!policyPath || typeof policyPath !== 'string') {
    return { ok: false, result: { ok: false, reason: 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED', policy: null } };
  }
  try {
    const normalized = normalizeTrustedSourcesPolicy(policy);
    return { ok: true, normalized, jsonText: JSON.stringify(normalized, null, 2) + '\n' };
  } catch (err) {
    const rawMsg = err && typeof err.message === 'string' ? err.message.trim() : '';
    const reason = normalizeSafeReasonCode(rawMsg, 'ERR_TRUSTED_SOURCES_CORRUPTED');
    return {
      ok: false,
      result: { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }), policy: null },
    };
  }
}

function buildTrustedSourcesWriteFailure(err) {
  const rawMsg = err && typeof err.message === 'string' ? err.message.trim() : '';
  const reason = normalizeSafeReasonCode(rawMsg, 'ERR_TRUSTED_SOURCES_WRITE_FAILED');
  return {
    ok: false,
    reason,
    diagnostic: normalizeHostDiagnostic({ code: reason }),
    policy: null,
  };
}

function mapTrustedSourcesLockError(lockRes) {
  let reason = 'ERR_TRUSTED_SOURCES_WRITE_FAILED';
  if (lockRes && lockRes.code === LOCK_ERROR_CODES.SYMLINK_REJECTED) {
    reason = 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK';
  } else if (lockRes && lockRes.code === LOCK_ERROR_CODES.LOCK_BUSY) {
    reason = 'ERR_TRUSTED_SOURCES_LOCK_BUSY';
  }
  return { ok: false, reason, diagnostic: normalizeHostDiagnostic({ code: reason }), policy: null };
}

function preparePolicyPatchOnLoaded(loaded, patch) {
  if (!loaded.ok || !loaded.policy) {
    return { ok: false, result: { ok: false, reason: loaded.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED', policy: null } };
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return { ok: false, result: { ok: false, reason: 'ERR_INVALID_PAYLOAD', policy: loaded.policy } };
  }
  const next = JSON.parse(JSON.stringify(loaded.policy));
  const patched = applyPolicyPatchFields(next, patch);
  if (!patched.ok) {
    return { ok: false, result: { ok: false, reason: patched.reason, policy: loaded.policy } };
  }
  return { ok: true, next };
}

function validatePolicyPathForUpdate(policyPath) {
  if (!policyPath || typeof policyPath !== 'string') {
    return { ok: false, reason: 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED', policy: null };
  }
  if (isUnsafePlatformPath(policyPath)) {
    return { ok: false, reason: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK', policy: null };
  }
  return null;
}

/**
 * Persists trusted sources policy atomic.
 *
 * @param {string} policyPath
 * @param {Record<string, unknown>} policy
 * @returns {Record<string, unknown>}
 */
function saveTrustedSourcesPolicyAtomic(policyPath, policy) {
  const prep = prepareTrustedSourcesSave(policyPath, policy);
  if (!prep.ok) return prep.result;
  try {
    writeAtomicUtf8(policyPath, prep.jsonText, 'trusted-sources');
    return { ok: true, reason: null, policy: prep.normalized };
  } catch (err) {
    return buildTrustedSourcesWriteFailure(err);
  }
}

/**
 * Asynchronously persists the host `trusted-sources.json` verification policy atomically.
 *
 * @param {string} policyPath
 * @param {Record<string, unknown>} policy
 * @returns {Promise<Record<string, unknown>>}
 */
async function saveTrustedSourcesPolicyAtomicAsync(policyPath, policy) {
  const prep = prepareTrustedSourcesSave(policyPath, policy);
  if (!prep.ok) return prep.result;
  try {
    await writeAtomicUtf8FileSafeAsync(policyPath, prep.jsonText, {
      tmpPrefix: 'trusted-sources',
      errCodeSymlink: 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK',
      retryCount: 4,
      throwOnError: true,
    });
    return { ok: true, reason: null, policy: prep.normalized };
  } catch (err) {
    return buildTrustedSourcesWriteFailure(err);
  }
}

function applyPolicyPatchFields(next, patch) {
  const addOwner = ownProp(patch, 'addOwner');
  if (typeof addOwner === 'string' && addOwner.trim()) {
    const owner = addOwner.trim();
    if (!isValidGitHubOwner(owner)) return { ok: false, reason: 'ERR_INVALID_GITHUB_OWNER' };
    if (!next.trustedOwners.some((o) => o.toLowerCase() === owner.toLowerCase())) {
      next.trustedOwners.push(owner);
    }
  }
  const removeOwner = ownProp(patch, 'removeOwner');
  if (typeof removeOwner === 'string' && removeOwner.trim()) {
    const target = removeOwner.trim().toLowerCase();
    next.trustedOwners = next.trustedOwners.filter((o) => o.toLowerCase() !== target);
  }
  const addRepo = ownProp(patch, 'addRepo');
  if (addRepo) {
    const entry = typeof addRepo === 'string' ? { repo: addRepo } : addRepo;
    let normalized;
    try {
      normalized = normalizeTrustedRepoEntry(entry);
    } catch (err) {
      return { ok: false, reason: normalizeSafeReasonCode((err && err.message) || '', 'ERR_INVALID_ED25519_PUBLIC_KEY') };
    }
    if (!normalized) return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    next.trustedRepos = next.trustedRepos.filter((r) => r.repo.toLowerCase() !== normalized.repo.toLowerCase());
    next.trustedRepos.push(normalized);
  }
  const removeRepo = ownProp(patch, 'removeRepo');
  if (typeof removeRepo === 'string' && removeRepo.trim()) {
    const parsed = parseRepoSlug(removeRepo);
    const target = (parsed ? parsed.slug : removeRepo.trim()).toLowerCase();
    next.trustedRepos = next.trustedRepos.filter((r) => r.repo.toLowerCase() !== target);
  }
  const au = ownObj(patch, 'autoUpdate');
  if (au) {
    const auEnabled = ownProp(au, 'enabled');
    if (auEnabled !== undefined) next.autoUpdate.enabled = Boolean(auEnabled);
    const auInterval = ownProp(au, 'checkIntervalHours');
    if (auInterval !== undefined) next.autoUpdate.checkIntervalHours = clampCheckIntervalHours(auInterval);
    const auHost = ownProp(au, 'autoApplyHost');
    if (auHost !== undefined) next.autoUpdate.autoApplyHost = Boolean(auHost);
    const auRestricted = ownProp(au, 'autoApplyRestrictedPlugins');
    if (auRestricted !== undefined) {
      next.autoUpdate.autoApplyRestrictedPlugins = Boolean(auRestricted);
    }
  }
  const allowPrerelease = ownProp(patch, 'allowPrerelease');
  if (allowPrerelease !== undefined) next.allowPrerelease = Boolean(allowPrerelease);
  const requireImmutableRelease = ownProp(patch, 'requireImmutableRelease');
  if (requireImmutableRelease !== undefined) next.requireImmutableRelease = Boolean(requireImmutableRelease);
  const requireSignedRelease = ownProp(patch, 'requireSignedRelease');
  if (requireSignedRelease !== undefined) next.requireSignedRelease = Boolean(requireSignedRelease);
  const allowUnverifiedBranchTarball = ownProp(patch, 'allowUnverifiedBranchTarball');
  if (allowUnverifiedBranchTarball !== undefined) {
    next.allowUnverifiedBranchTarball = Boolean(allowUnverifiedBranchTarball);
  }
  const hs = ownObj(patch, 'hostSource');
  if (hs) {
    const hsKey = ownProp(hs, 'publicKeyPem');
    if (hsKey !== undefined) {
      const keyCheck = parseEd25519PublicKey(hsKey);
      if (!keyCheck.ok) return { ok: false, reason: keyCheck.reason };
      next.hostSource.publicKeyPem = keyCheck.normalizedPem;
    }
    const hsRequireSig = ownProp(hs, 'requireSignature');
    if (hsRequireSig !== undefined) {
      next.hostSource.requireSignature = Boolean(hsRequireSig);
    }
  }
  return { ok: true, reason: null };
}

/**
 * Updates trusted sources policy.
 *
 * @param {string} policyPath
 * @param {Record<string, unknown>} [patch]
 * @returns {Record<string, unknown>}
 */
function updateTrustedSourcesPolicy(policyPath, patch = {}) {
  const pathErr = validatePolicyPathForUpdate(policyPath);
  if (pathErr) return pathErr;
  return withExclusiveFileLockSync(
    `${path.resolve(policyPath)}.lock`,
    () => {
      const prep = preparePolicyPatchOnLoaded(loadTrustedSourcesPolicy(policyPath), patch);
      if (!prep.ok) return prep.result;
      return saveTrustedSourcesPolicyAtomic(policyPath, prep.next);
    },
    { onLockError: mapTrustedSourcesLockError }
  );
}

/**
 * Asynchronously updates `trusted-sources.json` under an exclusive cross-process file lock.
 *
 * @param {string} policyPath
 * @param {Record<string, unknown>} [patch]
 * @returns {Promise<Record<string, unknown>>}
 */
async function updateTrustedSourcesPolicyAsync(policyPath, patch = {}) {
  const pathErr = validatePolicyPathForUpdate(policyPath);
  if (pathErr) return pathErr;
  return withExclusiveFileLockAsync(
    `${path.resolve(policyPath)}.lock`,
    async () => {
      const prep = preparePolicyPatchOnLoaded(await loadTrustedSourcesPolicyAsync(policyPath), patch);
      if (!prep.ok) return prep.result;
      return saveTrustedSourcesPolicyAtomicAsync(policyPath, prep.next);
    },
    { onLockError: mapTrustedSourcesLockError }
  );
}

/**
 * Evaluates trusted source.
 *
 * @param {{ owner?: unknown, repo?: unknown, pluginId?: unknown | null, isHost?: boolean }} [options]
 * @param {Record<string, unknown> | null} [policy]
 * @returns {Record<string, unknown>}
 */
function evaluateTrustedSource(options = null, policy = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const owner = ownProp(opts, 'owner');
  const repo = ownProp(opts, 'repo');
  const rawPluginId = ownProp(opts, 'pluginId');
  const pluginId = rawPluginId === undefined ? null : rawPluginId;
  const isHost = Boolean(ownProp(opts, 'isHost'));
  if (!policy || typeof policy !== 'object') {
    return { ok: false, reason: 'ERR_TRUSTED_SOURCES_UNCONFIGURED' };
  }
  const cleanOwner = typeof owner === 'string' ? owner.trim() : '';
  const cleanRepo = typeof repo === 'string' ? repo.trim() : '';
  if (!cleanOwner || !cleanRepo) {
    return { ok: false, reason: 'ERR_UNTRUSTED_ASSET_SOURCE' };
  }
  const lowerOwner = cleanOwner.toLowerCase();
  const lowerSlug = `${lowerOwner}/${cleanRepo.toLowerCase()}`;
  const requireSignedRelease = Boolean(ownProp(policy, 'requireSignedRelease'));

  if (isHost) {
    const hs = ownObj(policy, 'hostSource') || Object.create(null);
    const hsOwner = ownProp(hs, 'owner');
    const hsRepo = ownProp(hs, 'repo');
    const hsPem = ownProp(hs, 'publicKeyPem') || null;
    const expectedSlug = `${String(hsOwner || '').toLowerCase()}/${String(hsRepo || '').toLowerCase()}`;
    if (lowerSlug !== expectedSlug) {
      return { ok: false, reason: 'ERR_UNTRUSTED_HOST_SOURCE' };
    }
    return {
      ok: true,
      reason: null,
      ruleKind: 'hostSource',
      matchedRule: hs,
      publicKeyPem: hsPem,
      requireSignature: Boolean(requireSignedRelease || ownProp(hs, 'requireSignature') || hsPem),
    };
  }

  const rawRepos = ownProp(policy, 'trustedRepos');
  const repos = Array.isArray(rawRepos) ? rawRepos : [];
  for (let i = 0; i < repos.length; i += 1) {
    const rec = repos[i];
    const recRepo = ownProp(rec, 'repo');
    if (rec && typeof recRepo === 'string' && recRepo.toLowerCase() === lowerSlug) {
      const recAllowed = ownProp(rec, 'allowedPluginIds');
      if (
        pluginId &&
        Array.isArray(recAllowed) &&
        recAllowed.length > 0 &&
        !recAllowed.includes(pluginId)
      ) {
        return { ok: false, reason: 'ERR_TRUSTED_SOURCE_PLUGIN_ID_MISMATCH' };
      }
      const recPem = ownProp(rec, 'publicKeyPem') || null;
      return {
        ok: true,
        reason: null,
        ruleKind: 'trustedRepo',
        matchedRule: rec,
        publicKeyPem: recPem,
        requireSignature: Boolean(requireSignedRelease || ownProp(rec, 'requireSignature') || recPem),
      };
    }
  }

  const rawOwners = ownProp(policy, 'trustedOwners');
  const owners = Array.isArray(rawOwners) ? rawOwners : [];
  if (owners.some((o) => typeof o === 'string' && o.toLowerCase() === lowerOwner)) {
    return {
      ok: true,
      reason: null,
      ruleKind: 'trustedOwner',
      matchedRule: { owner: cleanOwner },
      publicKeyPem: null,
      requireSignature: requireSignedRelease,
    };
  }

  return { ok: false, reason: 'ERR_UNTRUSTED_ASSET_SOURCE' };
}

function sanitizeGitHubReleaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const syntax = validateRawUrlSyntax(rawUrl);
  if (!syntax.ok) return null;
  const parsed = URL.parse(syntax.url);
  if (!parsed || parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') {
    return null;
  }
  if (!parsed.pathname || parsed.pathname === '/' || parsed.username || parsed.password) {
    return null;
  }
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

/**
 * Verifies git hub release metadata.
 *
 * @param {Record<string, unknown>} releaseData
 * @param {Record<string, unknown>} [policy]
 * @returns {Record<string, unknown>}
 */
function verifyGitHubReleaseMetadata(releaseData, policy = {}) {
  const rawTag = ownProp(releaseData, 'tag_name');
  if (!releaseData || typeof releaseData !== 'object' || typeof rawTag !== 'string' || !rawTag.trim()) {
    return { ok: false, reason: 'ERR_UNTRUSTED_NO_RELEASE' };
  }
  if (ownProp(releaseData, 'draft') === true) {
    return { ok: false, reason: 'ERR_UNTRUSTED_DRAFT_RELEASE' };
  }
  const isPrereleaseFlag = Boolean(ownProp(releaseData, 'prerelease'));
  if (isPrereleaseFlag && !ownProp(policy, 'allowPrerelease')) {
    return { ok: false, reason: 'ERR_UNTRUSTED_PRERELEASE' };
  }
  const rawPublished = ownProp(releaseData, 'published_at');
  const rawAssets = ownProp(releaseData, 'assets');
  return {
    ok: true,
    reason: null,
    tagName: rawTag.trim(),
    prerelease: isPrereleaseFlag,
    releaseUrl: sanitizeGitHubReleaseUrl(ownProp(releaseData, 'html_url')),
    publishedAt: typeof rawPublished === 'string' ? rawPublished : null,
    assets: Array.isArray(rawAssets) ? rawAssets : [],
  };
}

/**
 * Checks whether checksum asset name.
 *
 * @param {string} name
 * @returns {boolean}
 */
function isChecksumAssetName(name) {
  if (typeof name !== 'string') return false;
  const lower = name.trim().toLowerCase();
  if (CHECKSUM_ASSET_EXACT_NAMES.has(lower)) return true;
  return lower.endsWith('.sha256.txt') || lower.endsWith('-sha256.txt');
}

/**
 * Parses sha256 sums text.
 *
 * @param {string} text
 * @returns {{ map: Map<string, string>, conflictedCount: number }}
 */
function parseSha256SumsTextDetailed(text) {
  const map = new Map();
  const lowerToName = new Map();
  const conflicted = new Set();
  if (typeof text !== 'string' || !text.trim()) {
    return { map, conflictedCount: 0 };
  }
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line || line.startsWith('#') || line.length <= 65) continue;
    const hex = line.slice(0, 64).toLowerCase();
    if (!SHA256_HEX_RE.test(hex)) continue;
    const sepChar = line[64];
    if (sepChar !== ' ' && sepChar !== '\t') continue;
    let rawName = line.slice(64).trimStart();
    if (rawName.startsWith('*')) rawName = rawName.slice(1).trimStart();
    rawName = rawName.trim();
    if (!rawName || /[\x00-\x1f\x7f]/.test(rawName) || rawName.includes('..') || rawName.includes('\\') || rawName.startsWith('/')) continue;
    const cleanName = rawName.startsWith('./') ? rawName.slice(2) : rawName;
    if (!cleanName || cleanName.includes('/')) {
      continue;
    }
    const lowerName = cleanName.toLowerCase();
    if (WINDOWS_RESERVED_NAME_RE.test(cleanName)) {
      continue;
    }
    if (conflicted.has(lowerName)) {
      continue;
    }
    if (lowerToName.has(lowerName)) {
      const existingName = lowerToName.get(lowerName);
      if (map.get(existingName) !== hex || existingName !== cleanName) {
        map.delete(existingName);
        lowerToName.delete(lowerName);
        conflicted.add(lowerName);
      }
    } else {
      lowerToName.set(lowerName, cleanName);
      map.set(cleanName, hex);
    }
  }
  return { map, conflictedCount: conflicted.size };
}

/**
 * Parses a `SHA256SUMS.txt` payload into a filename-to-digest map.
 *
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseSha256SumsText(text) {
  return parseSha256SumsTextDetailed(text).map;
}

/**
 * Verifies ed25519 signature.
 *
 * @param {Buffer | Uint8Array} payloadBuf
 * @param {Buffer | Uint8Array} signatureBuf
 * @param {string | Record<string, unknown>} publicKeyPem
 * @param {((level: string, event: string, message: string) => void) | null} [recordDiag]
 * @returns {boolean}
 */
function verifyEd25519Signature(payloadBuf, signatureBuf, publicKeyPem, recordDiag = null) {
  const isPayloadView = Buffer.isBuffer(payloadBuf) || ArrayBuffer.isView(payloadBuf);
  const isSigView = Buffer.isBuffer(signatureBuf) || ArrayBuffer.isView(signatureBuf);
  if (!isPayloadView || !isSigView || !publicKeyPem) {
    return false;
  }
  const payloadBytes = Buffer.isBuffer(payloadBuf)
    ? payloadBuf
    : Buffer.from(payloadBuf.buffer, payloadBuf.byteOffset, payloadBuf.byteLength);
  const sigInputBytes = Buffer.isBuffer(signatureBuf)
    ? signatureBuf
    : Buffer.from(signatureBuf.buffer, signatureBuf.byteOffset, signatureBuf.byteLength);
  const keyCheck = parseEd25519PublicKey(publicKeyPem);
  if (!keyCheck.ok || !keyCheck.keyObj) return false;

  let sigBytes = sigInputBytes;
  if (sigInputBytes.length !== 64) {
    const asText = sigInputBytes.toString('utf8').trim();
    if (!/^[A-Za-z0-9+/=]+$/.test(asText)) return false;
    sigBytes = Buffer.from(asText, 'base64');
  }
  if (sigBytes.length !== 64) return false;

  try {
    return crypto.verify(null, payloadBytes, keyCheck.keyObj, sigBytes);
  } catch (err) {
    if (typeof recordDiag === 'function') {
      const code = normalizeSafeReasonCode(
        err && typeof err.code === 'string' ? err.code : '',
        'ERR_SIG_VERIFY_FAILED'
      );
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'ASSET_SIG_VERIFY_ERR', code);
    }
    return false;
  }
}

/**
 * Finds checksum and sig assets.
 *
 * @param {Array<Record<string, unknown>>} releaseAssets
 * @param {string | null} [preferredChecksumName]
 * @returns {{ checksumAsset: Record<string, unknown> | null, sigAsset: Record<string, unknown> | null }}
 */
function findChecksumAndSigAssets(releaseAssets, preferredChecksumName = null) {
  const list = Array.isArray(releaseAssets) ? releaseAssets : [];
  let checksumAsset = null;
  if (preferredChecksumName) {
    checksumAsset = list.find(
      (a) => ownProp(a, 'name') === preferredChecksumName && typeof ownProp(a, 'browser_download_url') === 'string'
    ) || null;
  }
  if (!checksumAsset) {
    checksumAsset = list.find(
      (a) => typeof ownProp(a, 'name') === 'string' && isChecksumAssetName(ownProp(a, 'name')) && typeof ownProp(a, 'browser_download_url') === 'string'
    ) || null;
  }
  if (!checksumAsset) {
    return { checksumAsset: null, sigAsset: null };
  }
  const exactSig = `${ownProp(checksumAsset, 'name')}.sig`;
  const sigAsset =
    list.find((a) => ownProp(a, 'name') === exactSig && typeof ownProp(a, 'browser_download_url') === 'string') ||
    list.find(
      (a) => {
        const aName = ownProp(a, 'name');
        return (
          typeof aName === 'string' &&
          (aName.toLowerCase() === 'sha256sums.sig' || aName.toLowerCase() === 'sha256sums.txt.sig') &&
          typeof ownProp(a, 'browser_download_url') === 'string'
        );
      }
    ) ||
    null;
  return { checksumAsset, sigAsset };
}

/**
 * Checks git hub asset digest.
 *
 * @param {Buffer | Uint8Array} buffer
 * @param {unknown} releaseAsset
 * @returns {Record<string, unknown>}
 */
function checkGitHubAssetDigest(buffer, releaseAsset) {
  const actualSha256 = sha256Hex(buffer);
  const rawDigestProp = ownProp(releaseAsset, 'digest');
  const rawDigest = typeof rawDigestProp === 'string' ? rawDigestProp.trim().toLowerCase() : '';
  if (!rawDigest) {
    return { ok: true, checked: false, sha256: actualSha256 };
  }
  if (!rawDigest.startsWith('sha256:')) {
    return { ok: false, reason: 'ERR_UNSUPPORTED_ASSET_DIGEST_ALGORITHM', sha256: actualSha256 };
  }
  const expected = rawDigest.slice('sha256:'.length);
  if (!SHA256_HEX_RE.test(expected) || expected !== actualSha256) {
    return { ok: false, reason: 'ERR_ASSET_DIGEST_MISMATCH', sha256: actualSha256, expectedSha256: expected };
  }
  return { ok: true, checked: true, sha256: actualSha256 };
}

/**
 * Verifies release checksums and signature.
 *
 * @param {{ releaseAssets?: unknown[], sourceRule?: Record<string, unknown>, policy?: Record<string, unknown>, preferredChecksumName?: unknown | null, fetchBufferFn?: unknown, recordDiag?: ((level: string, event: string, message: string) => void) | null }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function verifyReleaseChecksumsAndSignature(options = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const rawAssets = ownProp(opts, 'releaseAssets');
  const releaseAssets = Array.isArray(rawAssets) ? rawAssets : [];
  const sourceRule = ownObj(opts, 'sourceRule') || Object.create(null);
  const policy = ownObj(opts, 'policy') || Object.create(null);
  const rawPreferred = ownProp(opts, 'preferredChecksumName');
  const preferredChecksumName = typeof rawPreferred === 'string' ? rawPreferred : null;
  const fetchBufferFn = ownProp(opts, 'fetchBufferFn');
  const rawRecordDiag = ownProp(opts, 'recordDiag');
  const recordDiag = typeof rawRecordDiag === 'function' ? rawRecordDiag : null;

  const sourcePublicKeyPem = ownProp(sourceRule, 'publicKeyPem');
  const needsSignature = Boolean(
    ownProp(policy, 'requireSignedRelease') ||
    ownProp(sourceRule, 'requireSignature') ||
    sourcePublicKeyPem
  );
  const { checksumAsset, sigAsset } = findChecksumAndSigAssets(releaseAssets, preferredChecksumName);

  if (needsSignature) {
    if (!sourcePublicKeyPem) {
      return { ok: false, reason: 'ERR_TRUSTED_PUBLIC_KEY_MISSING' };
    }
    if (!checksumAsset || !sigAsset) {
      return { ok: false, reason: 'ERR_ASSET_SIGNATURE_MISSING' };
    }
  }

  if (!checksumAsset) {
    return {
      ok: true,
      checksumsMap: null,
      checksumAssetName: null,
      signatureVerified: false,
      verifiedTier: ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG,
    };
  }

  const csRes = await fetchBufferFn(ownProp(checksumAsset, 'browser_download_url'));
  const csBuf = ownProp(csRes, 'ok') ? toBufferView(ownProp(csRes, 'buffer')) : null;
  if (!csBuf || csBuf.length > MAX_CHECKSUM_ASSET_BYTES) {
    return { ok: false, reason: ownProp(csRes, 'reason') || 'ERR_ASSET_CHECKSUM_MISSING' };
  }

  const csDigestCheck = checkGitHubAssetDigest(csBuf, checksumAsset);
  if (!csDigestCheck.ok) {
    return { ok: false, reason: csDigestCheck.reason };
  }

  const checksumsParsed = parseSha256SumsTextDetailed(csBuf.toString('utf8'));
  if (checksumsParsed.conflictedCount > 0 || checksumsParsed.map.size === 0) {
    return { ok: false, reason: 'ERR_ASSET_CHECKSUM_INVALID' };
  }
  const checksumsMap = checksumsParsed.map;
  let signatureVerified = false;
  if (sigAsset && sourcePublicKeyPem) {
    const sigRes = await fetchBufferFn(ownProp(sigAsset, 'browser_download_url'));
    const sigBuf = ownProp(sigRes, 'ok') ? toBufferView(ownProp(sigRes, 'buffer')) : null;
    if (!sigBuf || sigBuf.length > MAX_SIG_ASSET_BYTES) {
      return { ok: false, reason: 'ERR_ASSET_SIGNATURE_MISSING' };
    }
    if (!verifyEd25519Signature(csBuf, sigBuf, sourcePublicKeyPem, recordDiag)) {
      return { ok: false, reason: 'ERR_ASSET_SIGNATURE_INVALID' };
    }
    signatureVerified = true;
  } else if (needsSignature) {
    return { ok: false, reason: 'ERR_ASSET_SIGNATURE_MISSING' };
  }

  let verifiedTier =
    checksumsMap.size > 0
      ? ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED
      : ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG;
  if (signatureVerified) {
    verifiedTier = ASSET_VERIFICATION_TIERS.ED25519_SIGNED;
  }

  return {
    ok: true,
    checksumsMap,
    checksumAssetName: ownProp(checksumAsset, 'name'),
    signatureVerified,
    verifiedTier,
  };
}

/**
 * Verifies downloaded asset integrity.
 *
 * @param {{ assetName?: unknown, buffer?: unknown, releaseAsset?: unknown | null, checksumsMap?: unknown | null, requireInChecksums?: boolean }} [options]
 * @returns {Record<string, unknown>}
 */
function verifyDownloadedAssetIntegrity(options = null) {
  const opts = options && typeof options === 'object' ? options : Object.create(null);
  const assetName = ownProp(opts, 'assetName');
  const buffer = ownProp(opts, 'buffer');
  const rawReleaseAsset = ownProp(opts, 'releaseAsset');
  const releaseAsset = rawReleaseAsset === undefined ? null : rawReleaseAsset;
  const rawChecksumsMap = ownProp(opts, 'checksumsMap');
  const checksumsMap = rawChecksumsMap === undefined ? null : rawChecksumsMap;
  const requireInChecksums = Boolean(ownProp(opts, 'requireInChecksums'));
  const assetBuf = toBufferView(buffer);
  if (!assetBuf) {
    return { ok: false, reason: 'ERR_ASSET_EMPTY' };
  }
  const digestRes = checkGitHubAssetDigest(assetBuf, releaseAsset);
  if (!digestRes.ok) {
    return digestRes;
  }
  let verifiedByChecksums = false;
  if (checksumsMap && checksumsMap.size > 0) {
    if (checksumsMap.has(assetName)) {
      const expected = checksumsMap.get(assetName);
      if (expected !== digestRes.sha256) {
        return {
          ok: false,
          reason: 'ERR_ASSET_CHECKSUM_MISMATCH',
          sha256: digestRes.sha256,
          expectedSha256: expected,
        };
      }
      verifiedByChecksums = true;
    } else if (requireInChecksums) {
      return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING', sha256: digestRes.sha256 };
    }
  } else if (requireInChecksums) {
    return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING', sha256: digestRes.sha256 };
  }

  return {
    ok: true,
    reason: null,
    sha256: digestRes.sha256,
    verifiedByDigest: digestRes.checked,
    verifiedByChecksums,
  };
}

module.exports = {
  DEFAULT_TRUSTED_SOURCES_FILENAME,
  DEFAULT_HOST_UPDATE_OWNER,
  DEFAULT_HOST_UPDATE_REPO,
  DEFAULT_TRUSTED_OWNERS,
  isValidGitHubOwner,
  parseRepoSlug,
  parseEd25519PublicKey,
  createDefaultTrustedSourcesPolicy,
  normalizeTrustedSourcesPolicy,
  loadTrustedSourcesPolicy,
  loadTrustedSourcesPolicyAsync,
  saveTrustedSourcesPolicyAtomic,
  saveTrustedSourcesPolicyAtomicAsync,
  updateTrustedSourcesPolicy,
  updateTrustedSourcesPolicyAsync,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  isChecksumAssetName,
  parseSha256SumsText,
  verifyEd25519Signature,
  findChecksumAndSigAssets,
  checkGitHubAssetDigest,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
};
