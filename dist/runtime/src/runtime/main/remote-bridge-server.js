'use strict';

/**
 * Native Host Authenticated Remote Bridge Server (v3.1.0 — SOLID #0, zero external deps).
 *
 * Centralizes Remote Web <-> Desktop Native Host communication inside the host framework
 * so individual plugins NEVER have to ship their own URL/token inputs or bespoke remote servers.
 *
 * Security invariants:
 * 1. Disabled by default (`enabled: false`); explicit user opt-in from Desktop Addon Manager.
 * 2. Persists config & CSPRNG 256-bit Bearer token in `remote-bridge.json` (0o600, symlink-rejected,
 *    atomic temp+rename write, reserved from plugin settingsBridge/configBridge access).
 * 3. Constant-time `crypto.timingSafeEqual` Bearer token verification on EVERY route (including `/v1/ping`).
 * 4. Strict exact `Origin` allowlist CORS (NEVER `*`); forbidden origins receive HTTP 403.
 * 5. Zero arbitrary proxy: every `/v1/*` call validates `pluginId` against live `planCurrentAddons()`
 *    + `readCurrentPolicy()` + `readVerifiedRendererBundle(...)` before delegating to the host's
 *    existing `settingsBridge`, `configBridge`, and `netFetchBroker`.
 * 6. Security response headers (`Cache-Control: no-store`, `X-Content-Type-Options: nosniff`,
 *    `Referrer-Policy: no-referrer`) and strict 512 KiB request body cap.
 */

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { parseSafeJson, isUnsafeProtoKeyError } = require('../shared/safe-json');
const { HOST_VERSION } = require('../shared/constants');
const { normalizeSafeReasonCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  TRUST_LEVELS,
  CONFIG_SNAPSHOT_STATUSES,
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
  LOCK_ERROR_CODES,
} = require('../../core/domain-enums');
const { validateRawUrlSyntax } = require('../../core/net-policy');
const { computeBundleStatVectorAsync } = require('../shared/renderer-bundle-snapshot');
const { readVerifiedRendererBundleAsync } = require('./trust-verifier');
const { withExclusiveFileLockSync, withExclusiveFileLockAsync } = require('../../adapters/fs-lock-atomic');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  toBigIntStatField,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
} = require('./fs-safety');

const DEFAULT_REMOTE_BRIDGE_FILENAME = 'remote-bridge.json';
const DEFAULT_REMOTE_BRIDGE_PORT = 19384;
const DEFAULT_REMOTE_BRIDGE_BIND_HOST = '127.0.0.1';
const ALLOWED_BIND_HOSTS = Object.freeze(['127.0.0.1', '0.0.0.0']);
const MAX_CONFIG_BYTES = 32768;
const MAX_BODY_BYTES = 512 * 1024;
const MAX_BUNDLE_MANIFEST_BYTES = 256 * 1024;
const MAX_BUNDLE_FILE_BYTES = 16 * 1024 * 1024;
const AUTH_FAILURE_WINDOW_MS = 60 * 1000;
const MAX_AUTH_FAILURES_PER_WINDOW = 20;
const LOOPBACK_HOSTNAMES = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
const PAIRING_CODE_PREFIX = 'ag-bridge-v1:';
const { validatePluginId } = require('../../core/manifest-validator');
const SAFE_BUNDLE_FILENAME_RE = /^[a-z0-9][a-z0-9._-]{0,120}\.(?:user|meta)\.js$/i;
const BUNDLE_ROUTE_RE = /^\/bundle\/([^\s/]{32,256})\/([a-z0-9][a-z0-9._-]{0,120}\.(?:user|meta)\.js)$/i;
const MAX_RATE_LIMIT_ENTRIES = 256;

function toSafeClosedErrCode(err, fallback) {
  const code = err && typeof err.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(err.code) ? err.code : '';
  return code || fallback;
}

function sanitizeRemoteConfigEntry(entry, fallbackScopeId, { forceRawTextNull = false } = {}) {
  if (!entry || typeof entry !== 'object') return entry;
  if (entry.status === CONFIG_SNAPSHOT_STATUSES.CORRUPT) {
    const corruptCode = 'ERR_CONFIG_CORRUPT_DESKTOP_RECOVERY_REQUIRED';
    return {
      ...entry,
      ok: false,
      ...(fallbackScopeId && !entry.scopeId ? { scopeId: fallbackScopeId } : {}),
      status: CONFIG_SNAPSHOT_STATUSES.ERROR,
      data: null,
      rawText: null,
      sha256: typeof entry.sha256 === 'string' ? entry.sha256 : null,
      reason: corruptCode,
      diagnostic: normalizeHostDiagnostic({ code: corruptCode }),
    };
  }
  const sanitized = { ...entry };
  if (forceRawTextNull || Object.hasOwn(sanitized, 'rawText')) {
    sanitized.rawText = null;
  }
  if (Array.isArray(sanitized.items)) {
    sanitized.items = sanitized.items.map((item) =>
      sanitizeRemoteConfigEntry(item, null, { forceRawTextNull: true })
    );
  }
  if (sanitized.snapshot && typeof sanitized.snapshot === 'object') {
    sanitized.snapshot = sanitizeRemoteConfigEntry(sanitized.snapshot, fallbackScopeId, { forceRawTextNull: true });
  }
  return sanitized;
}

/**
 * Generates bridge token.
 *
 * @returns {string}
 */
function generateBridgeToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Normalizes origin.
 *
 * @param {string} rawOrigin
 * @returns {string | null}
 */
function normalizeOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return null;
  const trimmed = rawOrigin.trim();
  if (!validateRawUrlSyntax(trimmed, { allowFragment: true, allowMatrixParams: true }).ok) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed) return null;
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === 'http:') {
    const h = String(parsed.hostname || '').toLowerCase();
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]') {
      return null;
    }
  }
  return parsed.origin;
}

/**
 * Normalizes public url.
 *
 * @param {string} rawUrl
 * @returns {Record<string, unknown>}
 */
function normalizePublicUrl(rawUrl) {
  if (rawUrl === null || rawUrl === undefined) return { ok: true, value: '' };
  if (typeof rawUrl !== 'string') return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL' };
  const trimmed = rawUrl.trim();
  if (!trimmed) return { ok: true, value: '' };
  if (!validateRawUrlSyntax(trimmed).ok) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL' };
  }
  const parsed = URL.parse(trimmed);
  if (!parsed) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_PUBLIC_URL' };
  }
  if (parsed.protocol === 'http:') {
    const h = String(parsed.hostname || '').toLowerCase();
    if (h !== '127.0.0.1' && h !== 'localhost' && h !== '::1' && h !== '[::1]') {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_PUBLIC_URL_MUST_BE_HTTPS' };
    }
  } else if (parsed.protocol !== 'https:') {
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_PUBLIC_URL_MUST_BE_HTTPS' };
  }
  return { ok: true, value: stripTrailingSlashes(parsed.href) };
}

function stripTrailingSlashes(str) {
  let end = str.length;
  while (end > 0 && str.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return end === str.length ? str : str.slice(0, end);
}

function normalizePort(rawPort, { allowZero = false } = {}) {
  const n = Number(rawPort);
  if (!Number.isInteger(n)) return null;
  if (allowZero && n === 0) return 0;
  if (n < 1024 || n > 65535) return null;
  return n;
}

function normalizeBindHost(rawHost) {
  if (typeof rawHost !== 'string') return null;
  const trimmed = rawHost.trim();
  return ALLOWED_BIND_HOSTS.includes(trimmed) ? trimmed : null;
}

function normalizeAllowedOrigins(rawList) {
  if (!Array.isArray(rawList)) return [];
  const out = [];
  const seen = new Set();
  for (let i = 0; i < rawList.length; i += 1) {
    const norm = normalizeOrigin(rawList[i]);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

/**
 * Encodes pairing code.
 *
 * @param {{ url?: unknown, token?: unknown }} options
 * @returns {string | null}
 */
function encodePairingCode({ url, token }) {
  if (typeof url !== 'string' || !url || typeof token !== 'string' || token.length < 32) {
    return null;
  }
  const payload = JSON.stringify({ v: 1, url: stripTrailingSlashes(url), token });
  return `${PAIRING_CODE_PREFIX}${Buffer.from(payload, 'utf8').toString('base64url')}`;
}

/**
 * Decodes pairing code.
 *
 * @param {string} rawCode
 * @param {{ recordDiag?: Function }} [decodeOptions]
 * @returns {Record<string, unknown>}
 */
function decodePairingCode(rawCode, decodeOptions = {}) {
  if (typeof rawCode !== 'string') return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  const trimmed = rawCode.trim();
  if (!trimmed.startsWith(PAIRING_CODE_PREFIX)) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  const encoded = trimmed.slice(PAIRING_CODE_PREFIX.length);
  if (!encoded || encoded.length > 4096) {
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
  try {
    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed = parseSafeJson(decoded);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.v !== 1) {
      return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
    }
    const urlCheck = normalizePublicUrl(parsed.url);
    if (!urlCheck.ok || !urlCheck.value) {
      return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE_URL' };
    }
    const token = typeof parsed.token === 'string' ? parsed.token.trim() : '';
    if (token.length < 32 || token.length > 256 || /\s/.test(token)) {
      return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE_TOKEN' };
    }
    return { ok: true, url: urlCheck.value, token };
  } catch (err) {
    if (typeof decodeOptions === 'object' && decodeOptions && typeof decodeOptions.recordDiag === 'function') {
      decodeOptions.recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_PAIRING_DECODE_ERR', toSafeClosedErrCode(err, 'ERR_INVALID_PAIRING_CODE'));
    }
    return { ok: false, reason: 'ERR_INVALID_PAIRING_CODE' };
  }
}

function constantTimeTokenMatch(expectedToken, providedToken) {
  if (typeof expectedToken !== 'string' || typeof providedToken !== 'string') return false;
  if (!expectedToken || !providedToken) return false;
  const a = Buffer.from(expectedToken, 'utf8');
  const b = Buffer.from(providedToken, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isValidBridgeTokenString(rawToken) {
  if (typeof rawToken !== 'string') return false;
  const trimmed = rawToken.trim();
  return trimmed.length >= 32 && trimmed.length <= 256 && !/\s/.test(trimmed);
}

function defaultBridgeConfig() {
  return {
    schemaVersion: 1,
    enabled: false,
    bindHost: DEFAULT_REMOTE_BRIDGE_BIND_HOST,
    port: DEFAULT_REMOTE_BRIDGE_PORT,
    publicUrl: '',
    token: generateBridgeToken(),
    bundleToken: generateBridgeToken(),
    allowedOrigins: [],
    updatedAt: null,
  };
}

function resolveBridgeConfigReadErrorCode(kind) {
  if (kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) return 'ERR_REMOTE_BRIDGE_CONFIG_HARDLINK_FORBIDDEN';
  if (kind === BOUNDED_READ_FAILURE_KINDS.TOO_LARGE) return 'ERR_REMOTE_BRIDGE_CONFIG_TOO_LARGE';
  if (
    kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK ||
    kind === BOUNDED_READ_FAILURE_KINDS.NOT_REGULAR ||
    kind === BOUNDED_READ_FAILURE_KINDS.UNSAFE_PATH
  ) {
    return 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE';
  }
  return 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED';
}

function buildBridgeConfigReadOptions(options) {
  const readOpts = {
    maxBytes: MAX_CONFIG_BYTES,
    encoding: 'utf8',
  };
  if (options && options.fsImpl) {
    readOpts.fsImpl = options.fsImpl;
  }
  return readOpts;
}

function buildParsedBridgeConfigResult(parsed) {
  const bindHost = normalizeBindHost(parsed.bindHost) || DEFAULT_REMOTE_BRIDGE_BIND_HOST;
  const port = normalizePort(parsed.port, { allowZero: true });
  const pubCheck = normalizePublicUrl(parsed.publicUrl);
  const hasSavedToken = isValidBridgeTokenString(parsed.token);
  const token = hasSavedToken ? parsed.token.trim() : generateBridgeToken();
  const hasSavedBundleToken = isValidBridgeTokenString(parsed.bundleToken);
  const bundleToken = hasSavedBundleToken ? parsed.bundleToken.trim() : generateBridgeToken();
  const allowedOrigins = normalizeAllowedOrigins(parsed.allowedOrigins);
  return {
    ok: true,
    exists: true,
    needsBundleTokenPersist: !hasSavedToken || !hasSavedBundleToken,
    config: {
      schemaVersion: 1,
      enabled: parsed.enabled === true,
      bindHost,
      port: port !== null ? port : DEFAULT_REMOTE_BRIDGE_PORT,
      publicUrl: pubCheck.ok ? pubCheck.value : '',
      token,
      bundleToken,
      allowedOrigins,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
    },
    error: null,
  };
}

function parseBridgeConfigReadResult(readRes, fallback) {
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.ENOENT) {
      return { ok: true, exists: false, config: fallback, needsBundleTokenPersist: false, error: null };
    }
    return {
      ok: false,
      exists: true,
      config: fallback,
      needsBundleTokenPersist: false,
      error: resolveBridgeConfigReadErrorCode(readRes.kind),
    };
  }
  const parsed = parseSafeJson(readRes.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return {
      ok: false,
      exists: true,
      config: fallback,
      needsBundleTokenPersist: false,
      error: 'ERR_REMOTE_BRIDGE_CONFIG_INVALID_ROOT',
    };
  }
  return buildParsedBridgeConfigResult(parsed);
}

/**
 * Reads remote bridge config file.
 *
 * @param {string} configPath
 * @param {{ fsImpl?: typeof fs, recordDiag?: Function }} [options]
 * @returns {Record<string, unknown>}
 */
function readRemoteBridgeConfigFile(configPath, options = {}) {
  const fallback = defaultBridgeConfig();
  if (!configPath || typeof configPath !== 'string') {
    return { ok: true, exists: false, config: fallback, needsBundleTokenPersist: false, error: null };
  }
  try {
    const readRes = readFileBoundedNoFollowSync(configPath, buildBridgeConfigReadOptions(options));
    return parseBridgeConfigReadResult(readRes, fallback);
  } catch (err) {
    if (typeof options.recordDiag === 'function') {
      options.recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CONFIG_READ_ERR', toSafeClosedErrCode(err, 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED'));
    }
    return {
      ok: false,
      exists: true,
      needsBundleTokenPersist: false,
      config: fallback,
      error: 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED',
    };
  }
}

async function readRemoteBridgeConfigFileAsync(configPath, options = {}) {
  const fallback = defaultBridgeConfig();
  if (!configPath || typeof configPath !== 'string') {
    return { ok: true, exists: false, config: fallback, needsBundleTokenPersist: false, error: null };
  }
  try {
    const readRes = await readFileBoundedNoFollowAsync(configPath, buildBridgeConfigReadOptions(options));
    return parseBridgeConfigReadResult(readRes, fallback);
  } catch (err) {
    if (typeof options.recordDiag === 'function') {
      options.recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CONFIG_READ_ERR', toSafeClosedErrCode(err, 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED'));
    }
    return {
      ok: false,
      exists: true,
      needsBundleTokenPersist: false,
      config: fallback,
      error: 'ERR_REMOTE_BRIDGE_CONFIG_READ_FAILED',
    };
  }
}

function isSafeBundleFilename(name) {
  return (
    typeof name === 'string' &&
    SAFE_BUNDLE_FILENAME_RE.test(name) &&
    !name.includes('..') &&
    !name.includes('/') &&
    !name.includes('\\')
  );
}

function isValidBundleRegularStat(st, maxBytes) {
  if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return false;
  const sizeBig = typeof st.size === 'bigint' ? st.size : BigInt(st.size);
  return sizeBig > 0n && sizeBig <= BigInt(maxBytes);
}

function parseRemoteBundleManifestRead(manRead) {
  if (!manRead.ok || typeof manRead.text !== 'string') {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID' };
  }
  const parsed = parseSafeJson(manRead.text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID' };
  }
  const fileKeys = parsed.files && typeof parsed.files === 'object' ? Object.keys(parsed.files) : [];
  const userscriptFile =
    parsed.userscript && typeof parsed.userscript.file === 'string'
      ? parsed.userscript.file
      : fileKeys.find((n) => typeof n === 'string' && n.endsWith('.user.js')) || null;
  const metaFile =
    parsed.userscript && typeof parsed.userscript.metaFile === 'string'
      ? parsed.userscript.metaFile
      : fileKeys.find((n) => typeof n === 'string' && n.endsWith('.meta.js')) || null;
  if (!isSafeBundleFilename(userscriptFile) || !isSafeBundleFilename(metaFile)) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_FILENAME_INVALID' };
  }
  return { ok: true, userscriptFile, metaFile };
}

function buildResolvedBundleDescriptor(userscriptFile, metaFile, userscriptPath, scriptStat) {
  const mtimeMs = Number.isFinite(Number(scriptStat.mtimeMs)) ? Number(scriptStat.mtimeMs) : 1000;
  return {
    ok: true,
    userscriptFile,
    metaFile,
    userscriptPath,
    mtimeSec: Math.max(1, Math.floor(mtimeMs / 1000)),
  };
}

/**
 * Resolves remote bundle descriptor.
 *
 * @param {string} remoteDistDir
 * @param {{ recordDiag?: Function }} [options]
 * @returns {Record<string, unknown>}
 */
function resolveRemoteBundleDescriptor(remoteDistDir, options = {}) {
  if (typeof remoteDistDir !== 'string' || !remoteDistDir.trim()) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_NOT_CONFIGURED' };
  }
  if (isUnsafePlatformPath(remoteDistDir)) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
  }
  try {
    if (hasUnsafeAncestorDirectory(remoteDistDir)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
    }
    const absDir = path.resolve(remoteDistDir);
    const dirStat = lstatSafeNoFollow(absDir);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
    }
    const manifestPath = path.join(absDir, 'build-manifest.json');
    if (!isValidBundleRegularStat(lstatSafeNoFollow(manifestPath, fs, { bigint: true }), MAX_BUNDLE_MANIFEST_BYTES)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID' };
    }
    const parsedMan = parseRemoteBundleManifestRead(
      readFileBoundedNoFollowSync(manifestPath, { maxBytes: MAX_BUNDLE_MANIFEST_BYTES, encoding: 'utf8' })
    );
    if (!parsedMan.ok) return parsedMan;
    const userscriptPath = path.join(absDir, parsedMan.userscriptFile);
    const scriptStat = lstatSafeNoFollow(userscriptPath, fs, { bigint: true });
    if (!isValidBundleRegularStat(scriptStat, MAX_BUNDLE_FILE_BYTES)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_FILE_INVALID' };
    }
    return buildResolvedBundleDescriptor(parsedMan.userscriptFile, parsedMan.metaFile, userscriptPath, scriptStat);
  } catch (err) {
    if (typeof options.recordDiag === 'function') {
      options.recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_BUNDLE_DESC_ERR', toSafeClosedErrCode(err, 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE'));
    }
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE' };
  }
}

/**
 * Asynchronously resolves and validates a Remote Web bundle descriptor directory.
 *
 * @param {string} remoteDistDir
 * @param {{ recordDiag?: Function }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function resolveRemoteBundleDescriptorAsync(remoteDistDir, options = {}) {
  if (typeof remoteDistDir !== 'string' || !remoteDistDir.trim()) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_NOT_CONFIGURED' };
  }
  if (isUnsafePlatformPath(remoteDistDir)) {
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
  }
  try {
    if (await hasUnsafeAncestorDirectoryAsync(remoteDistDir)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
    }
    const absDir = path.resolve(remoteDistDir);
    const dirStat = await lstatSafeNoFollowAsync(absDir);
    if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_UNSAFE_DIR' };
    }
    const manifestPath = path.join(absDir, 'build-manifest.json');
    if (!isValidBundleRegularStat(await lstatSafeNoFollowAsync(manifestPath, fs.promises, { bigint: true }), MAX_BUNDLE_MANIFEST_BYTES)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_MANIFEST_INVALID' };
    }
    const parsedMan = parseRemoteBundleManifestRead(
      await readFileBoundedNoFollowAsync(manifestPath, { maxBytes: MAX_BUNDLE_MANIFEST_BYTES, encoding: 'utf8' })
    );
    if (!parsedMan.ok) return parsedMan;
    const userscriptPath = path.join(absDir, parsedMan.userscriptFile);
    const scriptStat = await lstatSafeNoFollowAsync(userscriptPath, fs.promises, { bigint: true });
    if (!isValidBundleRegularStat(scriptStat, MAX_BUNDLE_FILE_BYTES)) {
      return { ok: false, reason: 'ERR_REMOTE_BUNDLE_FILE_INVALID' };
    }
    return buildResolvedBundleDescriptor(parsedMan.userscriptFile, parsedMan.metaFile, userscriptPath, scriptStat);
  } catch (err) {
    if (typeof options.recordDiag === 'function') {
      options.recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_BUNDLE_DESC_ERR', toSafeClosedErrCode(err, 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE'));
    }
    return { ok: false, reason: 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE' };
  }
}

function stripFourthNumericSegment(rawVer) {
  const clean = typeof rawVer === 'string' ? rawVer.trim() : '';
  if (!clean || /[\s\r\n]/.test(clean)) return '1.0.0';
  const parts = clean.split('.');
  if (parts.length >= 4 && /^\d+$/.test(parts[parts.length - 1])) {
    return parts.slice(0, -1).join('.') || '1.0.0';
  }
  return clean;
}

function parseUserscriptDirective(line) {
  if (typeof line !== 'string' || !line.startsWith('//')) return null;
  const rest = line.slice(2).trimStart();
  if (!rest.startsWith('@')) return null;
  let splitIdx = 1;
  while (splitIdx < rest.length && rest[splitIdx] !== ' ' && rest[splitIdx] !== '\t') {
    splitIdx += 1;
  }
  return {
    tag: rest.slice(1, splitIdx).toLowerCase(),
    value: rest.slice(splitIdx).trim(),
  };
}

/**
 * Rewrites userscript for auto update.
 *
 * @param {string} rawSource
 * @param {{ baseUrl?: unknown, bundleToken?: unknown, userscriptFile?: unknown, metaFile?: unknown, buildEpochSec?: unknown }} [options]
 * @returns {Record<string, unknown> | null}
 */
function rewriteUserscriptForAutoUpdate(
  rawSource,
  { baseUrl, bundleToken, userscriptFile, metaFile, buildEpochSec } = {}
) {
  if (typeof rawSource !== 'string' || !rawSource) return null;
  const urlCheck = normalizePublicUrl(baseUrl);
  if (!urlCheck.ok || !urlCheck.value) return null;
  if (!isValidBridgeTokenString(bundleToken)) return null;
  if (!isSafeBundleFilename(userscriptFile) || !isSafeBundleFilename(metaFile)) return null;

  const cleanBaseUrl = urlCheck.value;
  const cleanToken = bundleToken.trim();
  if (cleanBaseUrl.includes('\n') || cleanBaseUrl.includes('\r') || cleanToken.includes('\n') || cleanToken.includes('\r')) {
    return null;
  }

  const normalized = rawSource.replaceAll('\r\n', '\n');
  const startMarker = '// ==UserScript==\n';
  const endMarker = '\n// ==/UserScript==';
  const startIdx = normalized.indexOf(startMarker);
  if (startIdx !== 0) return null;
  const endIdx = normalized.indexOf(endMarker, startIdx + startMarker.length);
  if (endIdx === -1) return null;

  const headerBody = normalized.slice(startMarker.length, endIdx);
  const bodyAfterHeader = normalized.slice(endIdx + endMarker.length);
  const epoch = Math.max(1, Math.floor(Number.isFinite(Number(buildEpochSec)) ? Number(buildEpochSec) : 1));
  const rawLines = headerBody.split('\n');
  let nextVersion = null;
  const filteredLines = [];

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const directive = parseUserscriptDirective(line);
    if (directive && directive.tag === 'version') {
      const baseVer = stripFourthNumericSegment(directive.value);
      nextVersion = `${baseVer}.${epoch}`;
      filteredLines.push(`// @version      ${nextVersion}`);
      continue;
    }
    if (directive && (directive.tag === 'updateurl' || directive.tag === 'downloadurl')) {
      continue;
    }
    filteredLines.push(line);
  }

  if (!nextVersion) {
    nextVersion = `1.0.0.${epoch}`;
    filteredLines.push(`// @version      ${nextVersion}`);
  }
  filteredLines.push(`// @updateURL    ${cleanBaseUrl}/bundle/${cleanToken}/${metaFile}`);
  filteredLines.push(`// @downloadURL  ${cleanBaseUrl}/bundle/${cleanToken}/${userscriptFile}`);

  const headerText = `${startMarker}${filteredLines.join('\n')}${endMarker}`;
  return {
    version: nextVersion,
    metaSource: `${headerText}\n`,
    userscriptSource: `${headerText}${bodyAfterHeader}`,
  };
}

/**
 * Writes remote bridge config file atomic.
 *
 * @param {string} configPath
 * @param {Record<string, unknown>} data
 * @returns {Record<string, unknown>}
 */
function writeRemoteBridgeConfigFileAtomic(configPath, data) {
  return writeAtomicUtf8FileSafe(configPath, JSON.stringify(data, null, 2) + '\n', {
    maxBytes: MAX_CONFIG_BYTES,
    tmpPrefix: 'remote-bridge',
    chmodAfterRename: true,
    errCodePathMissing: 'ERR_REMOTE_BRIDGE_CONFIG_PATH_MISSING',
    errCodeSymlink: 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE',
    errCodeTooLarge: 'ERR_REMOTE_BRIDGE_CONFIG_TOO_LARGE',
    errCodeWriteFailed: 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED',
  });
}

async function writeRemoteBridgeConfigFileAtomicAsync(configPath, data) {
  return writeAtomicUtf8FileSafeAsync(configPath, JSON.stringify(data, null, 2) + '\n', {
    maxBytes: MAX_CONFIG_BYTES,
    tmpPrefix: 'remote-bridge',
    chmodAfterRename: true,
    errCodePathMissing: 'ERR_REMOTE_BRIDGE_CONFIG_PATH_MISSING',
    errCodeSymlink: 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE',
    errCodeTooLarge: 'ERR_REMOTE_BRIDGE_CONFIG_TOO_LARGE',
    errCodeWriteFailed: 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED',
  });
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const rawCl = req && req.headers ? req.headers['content-length'] : undefined;
  if (typeof rawCl === 'string' && /^\d+$/.test(rawCl.trim())) {
    const parsedCl = Number(rawCl.trim());
    if (Number.isSafeInteger(parsedCl) && parsedCl > maxBytes) {
      return Promise.resolve({ ok: false, status: 413, reason: 'ERR_REMOTE_BRIDGE_BODY_TOO_LARGE' });
    }
  }
  return new Promise((resolve) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        chunks.length = 0;
        finish({ ok: false, status: 413, reason: 'ERR_REMOTE_BRIDGE_BODY_TOO_LARGE' });
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      if (total === 0) {
        finish({ ok: true, body: {} });
        return;
      }
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        const parsed = parseSafeJson(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish({ ok: false, status: 400, reason: 'ERR_REMOTE_BRIDGE_INVALID_JSON' });
          return;
        }
        finish({ ok: true, body: parsed });
      } catch (err) {
        const reason = isUnsafeProtoKeyError(err)
          ? 'ERR_REMOTE_BRIDGE_UNSAFE_PROTO_KEY'
          : 'ERR_REMOTE_BRIDGE_INVALID_JSON';
        finish({ ok: false, status: 400, reason });
      }
    });
    req.on('aborted', () => {
      finish({ ok: false, status: 400, reason: 'ERR_REMOTE_BRIDGE_READ_ABORTED' });
    });
    req.on('close', () => {
      if (!req.complete) {
        finish({ ok: false, status: 400, reason: 'ERR_REMOTE_BRIDGE_READ_ABORTED' });
      }
    });
    req.on('error', () => {
      finish({ ok: false, status: 400, reason: 'ERR_REMOTE_BRIDGE_READ_FAILED' });
    });
  });
}

/**
 * Creates the loopback HTTP Remote Bridge Server connecting Remote Web clients to Desktop host APIs.
 *
 * @param {Record<string, unknown>} [options]
 * @returns {Record<string, Function>}
 */
function createRemoteBridgeServer(options = null) {
  const safeOpts =
    options && typeof options === 'object' ? Object.assign(Object.create(null), options) : Object.create(null);
  const {
    configPath = null,
    hostVersion = HOST_VERSION,
    buildSha8 = 'dev',
    profileId = null,
    remoteDistDir = null,
    addonsDir = null,
    trustPolicyPath = null,
    configJsonPath = null,
    allowedOrigins = [],
    allowLoopbackOrigin = false,
    strictTrustPolicy = true,
    planCurrentAddons = () => ({ active: [], disabled: [], rejected: [] }),
    planCurrentAddonsAsync = null,
    readCurrentPolicy = () => ({ schemaVersion: 2, approved: {} }),
    readCurrentPolicyAsync = null,
    settingsBridge = null,
    configBridge = null,
    netFetchBroker = null,
    portAllocator = null,
    secretsVault = null,
    httpModule = http,
    recordDiag = () => {},
  } = safeOpts;
  const baseAllowedOrigins = normalizeAllowedOrigins(allowedOrigins);
  const initialLoaded = readRemoteBridgeConfigFile(configPath, { recordDiag });
  if (!initialLoaded.ok) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CONFIG_READ_ERR', initialLoaded.error || '');
  }
  let config = initialLoaded.config;
  let tokenEpoch = 0;
  let latestTokens = {
    token: config.token,
    bundleToken: config.bundleToken,
    epoch: 0,
  };
  let configLockDepth = 0;
  let needsBundleTokenPersist = Boolean(initialLoaded.needsBundleTokenPersist && configPath);
  let server = null;
  let startPromise = null;
  let pendingStartServer = null;
  let pendingStartAbort = null;
  let startPersistDepth = 0;
  let lifecycleSeq = 0;
  let listeningPort = null;
  let listeningHost = null;
  let lastError = null;
  let disposed = false;
  const verifiedPluginCache = new Map();
  const apiAuthFailuresByClient = new Map();
  const bundleAuthFailuresByClient = new Map();

  function getRateLimitMap(bucket) {
    return bucket === 'bundle' ? bundleAuthFailuresByClient : apiAuthFailuresByClient;
  }

  function getClientRateLimitKey(req) {
    const rawAddr = req && req.socket && typeof req.socket.remoteAddress === 'string' ? req.socket.remoteAddress.trim() : '';
    if (!rawAddr) return 'local';
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(rawAddr);
    return mapped ? mapped[1] : rawAddr;
  }

  function isClientRateLimited(req, bucket = 'api') {
    const failureMap = getRateLimitMap(bucket);
    const key = getClientRateLimitKey(req);
    const rec = failureMap.get(key);
    if (!rec) return false;
    const now = Date.now();
    if (now - rec.windowStart > AUTH_FAILURE_WINDOW_MS) {
      failureMap.delete(key);
      return false;
    }
    return rec.count >= MAX_AUTH_FAILURES_PER_WINDOW;
  }

  function recordAuthFailure(req, bucket = 'api') {
    const failureMap = getRateLimitMap(bucket);
    const key = getClientRateLimitKey(req);
    const now = Date.now();
    const rec = failureMap.get(key);
    if (!rec || now - rec.windowStart > AUTH_FAILURE_WINDOW_MS) {
      if (rec) failureMap.delete(key);
      if (failureMap.size >= MAX_RATE_LIMIT_ENTRIES) {
        for (const [entryKey, entryVal] of failureMap) {
          if (now - entryVal.windowStart > AUTH_FAILURE_WINDOW_MS) {
            failureMap.delete(entryKey);
          }
        }
      }
      while (failureMap.size >= MAX_RATE_LIMIT_ENTRIES) {
        let evictKey;
        for (const [entryKey, entryVal] of failureMap) {
          if (entryVal.count < MAX_AUTH_FAILURES_PER_WINDOW) {
            evictKey = entryKey;
            break;
          }
        }
        if (evictKey === undefined) {
          // Preserve active lockout entries rather than letting floods evict blocked clients.
          return;
        }
        failureMap.delete(evictKey);
      }
      failureMap.set(key, { count: 1, windowStart: now });
      return;
    }
    rec.count += 1;
    failureMap.delete(key);
    failureMap.set(key, rec);
  }

  function clearAuthFailures(req, bucket = 'api') {
    getRateLimitMap(bucket).delete(getClientRateLimitKey(req));
  }

  function isHostHeaderAllowed(req) {
    const rawHost = req && req.headers && typeof req.headers.host === 'string' ? req.headers.host.trim() : '';
    if (!rawHost) return false;
    if (/[\s\r\n\0/\\@?#%]/.test(rawHost)) return false;
    const parsedHost = URL.parse(`http://${rawHost}`);
    if (!parsedHost || !parsedHost.hostname) return false;
    const hostname = String(parsedHost.hostname).toLowerCase();
    if (LOOPBACK_HOSTNAMES.has(hostname)) return true;
    if (config.publicUrl) {
      const pubParsed = URL.parse(config.publicUrl);
      if (pubParsed && String(pubParsed.hostname || '').toLowerCase() === hostname) {
        const pubScheme = pubParsed.protocol === 'https:' ? 'https:' : 'http:';
        const parsedForPub = URL.parse(`${pubScheme}//${rawHost}`);
        if (!parsedForPub || String(parsedForPub.hostname || '').toLowerCase() !== hostname) return false;
        const defaultPort = pubScheme === 'https:' ? '443' : '80';
        const pubPort = pubParsed.port || defaultPort;
        const reqPort = parsedForPub.port || defaultPort;
        if (reqPort !== pubPort) return false;
        return true;
      }
    }
    return false;
  }

  async function statSignatureAsync(filePath) {
    if (!filePath || typeof filePath !== 'string') return 'NONE';
    if (isUnsafePlatformPath(filePath)) return null;
    try {
      if (await hasUnsafeAncestorDirectoryAsync(filePath)) return null;
      const st = await lstatSafeNoFollowAsync(filePath, fs.promises, { bigint: true });
      if (!st) return BOUNDED_READ_FAILURE_KINDS.ENOENT;
      if (st.isSymbolicLink()) return null;
      if (st.isFile() && statNlinkExceedsOne(st)) return null;
      const dev = toBigIntStatField(st.dev);
      const ino = toBigIntStatField(st.ino);
      const size = toBigIntStatField(st.size);
      const nlink = toBigIntStatField(st.nlink);
      const mtime = typeof st.mtimeNs === 'bigint' ? st.mtimeNs.toString() : String(st.mtimeMs);
      const ctime = typeof st.ctimeNs === 'bigint' ? st.ctimeNs.toString() : String(st.ctimeMs);
      return `${dev}:${ino}:${nlink}:${size}:${mtime}:${ctime}`;
    } catch (err) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_STAT_ERR', toSafeClosedErrCode(err, 'ERR_STAT_FAILED'));
      return null;
    }
  }

  async function resolveCurrentPlanAsync() {
    if (typeof planCurrentAddonsAsync === 'function') {
      return await planCurrentAddonsAsync();
    }
    return await planCurrentAddons();
  }

  async function resolveCurrentPolicyAsync() {
    if (typeof readCurrentPolicyAsync === 'function') {
      return await readCurrentPolicyAsync();
    }
    return await readCurrentPolicy();
  }

  function invalidatePluginCache() {
    verifiedPluginCache.clear();
  }

  function getEffectiveAllowedOrigins() {
    const merged = new Set(baseAllowedOrigins);
    for (let i = 0; i < config.allowedOrigins.length; i += 1) {
      merged.add(config.allowedOrigins[i]);
    }
    return Array.from(merged);
  }

  function isOriginAllowed(rawOrigin) {
    if (!rawOrigin || typeof rawOrigin !== 'string') return true; // Non-CORS / same-origin or server-to-server requests with valid Bearer token
    const norm = normalizeOrigin(rawOrigin);
    if (!norm) return false;
    const allowed = getEffectiveAllowedOrigins();
    if (allowed.includes(norm)) return true;
    if (allowLoopbackOrigin) {
      const u = URL.parse(norm);
      if (u) {
        const h = String(u.hostname || '').toLowerCase();
        if ((u.protocol === 'http:' || u.protocol === 'https:') && LOOPBACK_HOSTNAMES.has(h)) {
          return true;
        }
      }
    }
    return false;
  }

  function writeJsonResponse(res, statusCode, payload, corsOrigin = null, { closeConnection = false, req = null } = {}) {
    let outPayload = payload;
    if (outPayload && typeof outPayload === 'object' && !Array.isArray(outPayload)) {
      const httpStatus = statusCode >= 400 ? statusCode : null;
      const needDiag = outPayload.ok === false && !outPayload.diagnostic;
      const needRefreshDiag =
        outPayload.hostRefreshed === false &&
        typeof outPayload.hostRefreshReason === 'string' &&
        outPayload.hostRefreshReason.length > 0 &&
        !outPayload.hostRefreshDiagnostic;
      if (needDiag || needRefreshDiag) {
        outPayload = { ...outPayload };
        if (needDiag) {
          outPayload.diagnostic = normalizeHostDiagnostic({
            code: outPayload.reason || outPayload.hostRefreshReason,
            httpStatus,
          });
        }
        if (needRefreshDiag) {
          outPayload.hostRefreshDiagnostic = normalizeHostDiagnostic({
            code: outPayload.hostRefreshReason,
            httpStatus,
          });
        }
      }
    }
    const body = JSON.stringify(outPayload);
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    };
    if (corsOrigin) {
      headers['Access-Control-Allow-Origin'] = corsOrigin;
      headers['Vary'] = 'Origin';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Max-Age'] = '600';
    }
    if (closeConnection) {
      headers.Connection = 'close';
      res.shouldKeepAlive = false;
      if (req && typeof req.resume === 'function') {
        req.resume();
      }
      let responseSent = false;
      let detachReqListeners = () => {};
      const closeTimer = setTimeout(() => sendAndClose(true), 2000);
      if (typeof closeTimer.unref === 'function') closeTimer.unref();
      const clearDrainTimer = () => {
        clearTimeout(closeTimer);
        detachReqListeners();
      };
      const sendAndClose = (forceDestroyAfter) => {
        if (responseSent) return;
        responseSent = true;
        clearDrainTimer();
        if (res.writableEnded || res.destroyed) return;
        res.writeHead(statusCode, headers);
        res.end(body, () => {
          if (forceDestroyAfter) {
            if (req && !req.destroyed && typeof req.destroy === 'function') req.destroy();
            else if (res.socket && !res.socket.destroyed && typeof res.socket.destroy === 'function') res.socket.destroy();
          } else if (res.socket && !res.socket.destroyed && typeof res.socket.end === 'function') {
            res.socket.end();
          }
        });
      };
      if (res.socket && typeof res.socket.once === 'function') res.socket.once('close', clearDrainTimer);
      else if (typeof res.once === 'function') res.once('close', clearDrainTimer);
      const alreadyDrained =
        !req ||
        req.destroyed === true ||
        req.readableEnded === true ||
        req.complete === true ||
        typeof req.once !== 'function';
      if (alreadyDrained) {
        sendAndClose(false);
      } else {
        let drainedBytes = 0;
        const MAX_DRAIN_BYTES = 8 * 1024 * 1024;
        const onDrained = () => sendAndClose(false);
        const onDrainData = (chunk) => {
          drainedBytes += chunk ? chunk.length : 0;
          if (drainedBytes > MAX_DRAIN_BYTES) {
            sendAndClose(true);
          }
        };
        req.once('end', onDrained);
        req.once('close', onDrained);
        req.once('aborted', onDrained);
        if (typeof req.on === 'function') req.on('data', onDrainData);
        detachReqListeners = () => {
          if (typeof req.removeListener !== 'function') return;
          req.removeListener('end', onDrained);
          req.removeListener('close', onDrained);
          req.removeListener('aborted', onDrained);
          req.removeListener('data', onDrainData);
        };
      }
      return;
    }
    res.writeHead(statusCode, headers);
    res.end(body);
  }

  async function resolveVerifiedPluginAsync(pluginId) {
    if (typeof pluginId !== 'string' || !validatePluginId(pluginId).ok) {
      return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID };
    }
    const cleanId = pluginId;
    const canUseCache = Boolean(addonsDir && trustPolicyPath);
    if (canUseCache) {
      const cached = verifiedPluginCache.get(cleanId);
      if (cached) {
        const [curAddonsDirSig, curManifestSig, curConfigSig, curPolicySig, curBundleVec] = await Promise.all([
          statSignatureAsync(addonsDir),
          statSignatureAsync(cached.manifestPath),
          statSignatureAsync(configJsonPath),
          statSignatureAsync(trustPolicyPath),
          computeBundleStatVectorAsync(cached.pluginRootDir, cached.bundleSpec, {
            mainHookScript: cached.mainHookScript || null,
          }),
        ]);
        const curBundleCacheKey = curBundleVec ? curBundleVec.cacheKey : null;
        if (
          curAddonsDirSig &&
          curManifestSig &&
          curConfigSig &&
          curPolicySig &&
          curBundleCacheKey &&
          curAddonsDirSig === cached.addonDirSig &&
          curManifestSig === cached.manifestSig &&
          curConfigSig === cached.configSig &&
          curPolicySig === cached.policySig &&
          curBundleCacheKey === cached.bundleCacheKey
        ) {
          return cached.result;
        }
        verifiedPluginCache.delete(cleanId);
      }
    }

    const plan = await resolveCurrentPlanAsync();
    const activeList = Array.isArray(plan && plan.active) ? plan.active : [];
    const addon = activeList.find((a) => a && a.pluginId === cleanId) || null;
    if (!addon) {
      verifiedPluginCache.delete(cleanId);
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_PLUGIN_NOT_ACTIVE' };
    }
    const manifest = addon.manifest || {};
    const pluginRootDir = addon.resolvedEntries ? addon.resolvedEntries.pluginRootDir : null;
    const bundleSpec = manifest.entry && manifest.entry.rendererBundle ? manifest.entry.rendererBundle : null;
    const rendererBundleRoot = addon.resolvedEntries ? addon.resolvedEntries.rendererBundleRoot : null;
    if (!pluginRootDir || !bundleSpec || !rendererBundleRoot) {
      verifiedPluginCache.delete(cleanId);
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_RENDERER_MISSING' };
    }
    const policy = await resolveCurrentPolicyAsync();
    const verified = await readVerifiedRendererBundleAsync(pluginRootDir, manifest, policy, {
      strictTrustPolicy,
    });
    if (!verified.ok) {
      verifiedPluginCache.delete(cleanId);
      const isMissing =
        verified.reason === CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND ||
        verified.reason === CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND;
      return {
        ok: false,
        reason: isMissing ? 'ERR_REMOTE_BRIDGE_RENDERER_MISSING' : verified.reason || 'ERR_TRUST_POLICY_NOT_APPROVED',
      };
    }
    const isTrusted = verified.effectiveTrustLevel === TRUST_LEVELS.TRUSTED;
    const rawSettingsBridge = Object.hasOwn(manifest, 'settingsBridge') ? manifest.settingsBridge : null;
    const settingsSpec =
      isTrusted &&
      rawSettingsBridge &&
      typeof rawSettingsBridge === 'object' &&
      Object.hasOwn(rawSettingsBridge, 'fileName') &&
      typeof rawSettingsBridge.fileName === 'string' &&
      rawSettingsBridge.fileName.trim()
        ? {
            pluginId: cleanId,
            fileName: rawSettingsBridge.fileName.trim(),
            maxBytes: Object.hasOwn(rawSettingsBridge, 'maxBytes') ? rawSettingsBridge.maxBytes : undefined,
            rejectSecrets: !(Object.hasOwn(rawSettingsBridge, 'rejectSecrets') && rawSettingsBridge.rejectSecrets === false),
          }
        : null;
    const rawConfigBridge = Object.hasOwn(manifest, 'configBridge') ? manifest.configBridge : null;
    const rawConfigScopes = rawConfigBridge && typeof rawConfigBridge === 'object' && Object.hasOwn(rawConfigBridge, 'scopes') ? rawConfigBridge.scopes : null;
    const configScopes =
      isTrusted &&
      Array.isArray(rawConfigScopes) &&
      rawConfigScopes.length > 0
        ? rawConfigScopes
        : null;
    const configBinding = configScopes
      ? {
          pluginId: cleanId,
          scopes: configScopes,
        }
      : null;
    const rawPermissions = Object.hasOwn(manifest, 'permissions') && manifest.permissions && typeof manifest.permissions === 'object' ? manifest.permissions : null;
    const secretsPerm =
      isTrusted &&
      rawPermissions &&
      Object.hasOwn(rawPermissions, 'secrets') &&
      rawPermissions.secrets &&
      typeof rawPermissions.secrets === 'object'
        ? rawPermissions.secrets
        : null;
    const secretsBinding = secretsPerm
      ? {
          pluginId: cleanId,
          maxKeys: Object.hasOwn(secretsPerm, 'maxKeys') ? secretsPerm.maxKeys : undefined,
          maxBytes: Object.hasOwn(secretsPerm, 'maxBytes') ? secretsPerm.maxBytes : undefined,
          allowRead: Object.hasOwn(secretsPerm, 'allowRead') && secretsPerm.allowRead === true,
        }
      : null;
    const netPerm =
      rawPermissions &&
      Object.hasOwn(rawPermissions, 'net') &&
      Object.hasOwn(manifest.permissions, 'net') &&
      manifest.permissions.net &&
      typeof manifest.permissions.net === 'object'
        ? manifest.permissions.net
        : null;
    let netBinding = null;
    if (netPerm) {
      const ownHttpsHosts = Object.hasOwn(netPerm, 'httpsHosts') && Array.isArray(netPerm.httpsHosts) ? netPerm.httpsHosts.slice() : [];
      const ownLocalLoopback = isTrusted && Object.hasOwn(netPerm, 'localLoopback') && Array.isArray(netPerm.localLoopback) ? netPerm.localLoopback.slice() : [];
      netBinding = {
        pluginId: cleanId,
        httpsHosts: ownHttpsHosts,
        userApprovedHttps: isTrusted && Object.hasOwn(netPerm, 'userApprovedHttps') && netPerm.userApprovedHttps === true,
        localLoopback: ownLocalLoopback,
        allowLoopback: isTrusted && ownLocalLoopback.length > 0,
        secretsBinding,
      };
    }

    const verifiedResult = {
      ok: true,
      pluginId: cleanId,
      trustLevel: verified.effectiveTrustLevel,
      settingsSpec,
      configBinding,
      secretsBinding,
      netBinding,
    };
    if (canUseCache) {
      const manifestPath = addon.source || path.join(addonsDir, `${cleanId}.json`);
      const mainHookScript = manifest.entry && typeof manifest.entry.mainHookScript === 'string' ? manifest.entry.mainHookScript : null;
      const [addonDirSig, manifestSig, configSig, policySig, bundleVec] = await Promise.all([
        statSignatureAsync(addonsDir),
        statSignatureAsync(manifestPath),
        statSignatureAsync(configJsonPath),
        statSignatureAsync(trustPolicyPath),
        computeBundleStatVectorAsync(pluginRootDir, bundleSpec, { mainHookScript }),
      ]);
      const bundleCacheKey = bundleVec ? bundleVec.cacheKey : null;
      if (addonDirSig && manifestSig && configSig && policySig && bundleCacheKey) {
        verifiedPluginCache.set(cleanId, {
          addonDirSig,
          manifestPath,
          manifestSig,
          configSig,
          policySig,
          pluginRootDir,
          bundleSpec,
          mainHookScript,
          bundleCacheKey,
          result: verifiedResult,
        });
      }
    }
    return verifiedResult;
  }

  async function verifyConfigBridgeRouteAsync(res, payload, methodName, allowedCorsOrigin, failShape) {
    if (!configBridge || typeof configBridge[methodName] !== 'function') {
      writeJsonResponse(res, 503, failShape('ERR_CONFIG_BRIDGE_UNAVAILABLE'), allowedCorsOrigin);
      return null;
    }
    const verified = await resolveVerifiedPluginAsync(payload.pluginId);
    if (!verified.ok) {
      writeJsonResponse(res, 403, failShape(verified.reason), allowedCorsOrigin);
      return null;
    }
    if (!verified.configBinding) {
      writeJsonResponse(res, 403, failShape('ERR_CONFIG_BRIDGE_NOT_BOUND'), allowedCorsOrigin);
      return null;
    }
    const scopeId = typeof payload.scopeId === 'string' ? payload.scopeId : '';
    if (!scopeId) {
      writeJsonResponse(res, 400, failShape('ERR_INVALID_PAYLOAD'), allowedCorsOrigin);
      return null;
    }
    return { verified, scopeId };
  }

  async function handleConfigRefreshRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'refreshScopeForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      hostRefreshed: false,
      hostRefreshReason: reason,
      reason,
    }));
    if (!checked) return;
    const result = await configBridge.refreshScopeForPlugin(checked.verified.pluginId, checked.verified.configBinding, checked.scopeId);
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  async function handleConfigActionRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'invokeActionForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      reason,
    }));
    if (!checked) return;
    const actionId = typeof payload.actionId === 'string' ? payload.actionId : '';
    if (!actionId) {
      writeJsonResponse(res, 400, { ok: false, scopeId: checked.scopeId, actionId: '', reason: 'ERR_INVALID_PAYLOAD' }, allowedCorsOrigin);
      return;
    }
    const actionPayload = payload.payload && typeof payload.payload === 'object' ? payload.payload : {};
    const result = await configBridge.invokeActionForPlugin(
      checked.verified.pluginId,
      checked.verified.configBinding,
      checked.scopeId,
      actionId,
      actionPayload,
      { allowOpenExternal: false }
    );
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  function resolveBundleCorsOrigin(rawOrigin) {
    if (typeof rawOrigin !== 'string') return null;
    const trimmed = rawOrigin.trim();
    if (!trimmed) return null;
    if (isOriginAllowed(trimmed)) return normalizeOrigin(trimmed);
    return null;
  }

  function applyBundleCorsHeaders(headers, bundleCorsOrigin, req, { preflight = false } = {}) {
    if (!bundleCorsOrigin) return;
    headers['Access-Control-Allow-Origin'] = bundleCorsOrigin;
    headers.Vary = 'Origin, Access-Control-Request-Private-Network';
    if (!preflight) return;
    headers['Access-Control-Allow-Methods'] = 'GET, HEAD, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Accept, Cache-Control, Pragma, If-Modified-Since, If-None-Match';
    headers['Access-Control-Max-Age'] = '600';
    const reqPna = req && req.headers ? req.headers['access-control-request-private-network'] : null;
    if (typeof reqPna === 'string' && reqPna.trim().toLowerCase() === 'true') {
      headers['Access-Control-Allow-Private-Network'] = 'true';
    }
  }

  async function handleBundleRequest(req, res, pathname, method, hasOriginHeader, rawOrigin) {
    const bundleCorsOrigin = hasOriginHeader ? resolveBundleCorsOrigin(rawOrigin) : null;
    if (hasOriginHeader && !bundleCorsOrigin) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_REMOTE_BRIDGE_ORIGIN_FORBIDDEN' });
      return;
    }
    if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
      writeJsonResponse(res, 405, { ok: false, reason: 'ERR_REMOTE_BRIDGE_METHOD_NOT_ALLOWED' });
      return;
    }
    const routeMatch = pathname.match(BUNDLE_ROUTE_RE);
    if (isClientRateLimited(req, 'bundle')) {
      writeJsonResponse(res, 429, { ok: false, reason: 'ERR_REMOTE_BRIDGE_RATE_LIMITED' });
      return;
    }
    if (!routeMatch || !constantTimeTokenMatch(config.bundleToken, routeMatch[1])) {
      recordAuthFailure(req, 'bundle');
      writeJsonResponse(res, 404, { ok: false, reason: 'ERR_REMOTE_BRIDGE_NOT_FOUND' });
      return;
    }
    clearAuthFailures(req, 'bundle');
    const requestedFile = routeMatch[2];
    const desc = await resolveRemoteBundleDescriptorAsync(remoteDistDir, { recordDiag });
    if (!desc.ok || (requestedFile !== desc.userscriptFile && requestedFile !== desc.metaFile)) {
      writeJsonResponse(res, 404, { ok: false, reason: 'ERR_REMOTE_BUNDLE_NOT_AVAILABLE' });
      return;
    }
    if (method === 'OPTIONS') {
      const optHeaders = {
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "frame-ancestors 'none'",
      };
      applyBundleCorsHeaders(optHeaders, bundleCorsOrigin, req, { preflight: true });
      res.writeHead(204, optHeaders);
      res.end();
      return;
    }
    const activePort = listeningPort !== null ? listeningPort : config.port;
    const baseUrl = config.publicUrl || (activePort ? `http://127.0.0.1:${activePort}` : '');
    let rewritten = null;
    try {
      const bundleRead = await readFileBoundedNoFollowAsync(desc.userscriptPath, {
        maxBytes: MAX_BUNDLE_FILE_BYTES,
        encoding: 'utf8',
      });
      if (bundleRead.ok && typeof bundleRead.text === 'string' && bundleRead.text.length > 0) {
        rewritten = rewriteUserscriptForAutoUpdate(bundleRead.text, {
          baseUrl,
          bundleToken: config.bundleToken,
          userscriptFile: desc.userscriptFile,
          metaFile: desc.metaFile,
          buildEpochSec: desc.mtimeSec,
        });
      }
    } catch (readErr) {
      recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_BUNDLE_READ_ERR', toSafeClosedErrCode(readErr, 'ERR_BUNDLE_READ_FAILED'));
      rewritten = null;
    }
    if (!rewritten) {
      writeJsonResponse(res, 500, { ok: false, reason: 'ERR_REMOTE_BUNDLE_INVALID' });
      return;
    }
    const body = requestedFile === desc.metaFile ? rewritten.metaSource : rewritten.userscriptSource;
    const okHeaders = {
      'Content-Type': 'text/javascript; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body, 'utf8')),
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    };
    applyBundleCorsHeaders(okHeaders, bundleCorsOrigin, req, { preflight: false });
    res.writeHead(200, okHeaders);
    res.end(method === 'HEAD' ? undefined : body);
  }

  function writeCorsPreflightResponse(req, res, allowedCorsOrigin) {
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': "frame-ancestors 'none'",
    };
    if (allowedCorsOrigin) {
      headers['Access-Control-Allow-Origin'] = allowedCorsOrigin;
      headers['Vary'] = 'Origin, Access-Control-Request-Private-Network';
      headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
      headers['Access-Control-Max-Age'] = '600';
      const reqPna = req && req.headers ? req.headers['access-control-request-private-network'] : null;
      if (typeof reqPna === 'string' && reqPna.trim().toLowerCase() === 'true') {
        headers['Access-Control-Allow-Private-Network'] = 'true';
      }
    }
    res.writeHead(204, headers);
    res.end();
  }

  function authenticateBridgeRequest(req, res, allowedCorsOrigin) {
    if (isClientRateLimited(req, 'api')) {
      writeJsonResponse(res, 429, { ok: false, reason: 'ERR_REMOTE_BRIDGE_RATE_LIMITED' }, allowedCorsOrigin);
      return false;
    }
    const authHeader =
      req && req.headers && typeof req.headers.authorization === 'string' ? req.headers.authorization.trim() : '';
    const bearerPrefix = 'Bearer ';
    const providedToken = authHeader.startsWith(bearerPrefix) ? authHeader.slice(bearerPrefix.length).trim() : '';
    if (!constantTimeTokenMatch(config.token, providedToken)) {
      recordAuthFailure(req, 'api');
      writeJsonResponse(res, 401, { ok: false, reason: 'ERR_REMOTE_BRIDGE_UNAUTHORIZED' }, allowedCorsOrigin);
      return false;
    }
    clearAuthFailures(req, 'api');
    return true;
  }

  async function verifySettingsRouteAsync(res, payload, methodName, allowedCorsOrigin) {
    if (!settingsBridge || typeof settingsBridge[methodName] !== 'function') {
      writeJsonResponse(res, 503, { ok: false, reason: 'ERR_SETTINGS_BRIDGE_UNAVAILABLE', snapshot: null }, allowedCorsOrigin);
      return null;
    }
    const verified = await resolveVerifiedPluginAsync(payload.pluginId);
    if (!verified.ok) {
      writeJsonResponse(res, 403, { ok: false, reason: verified.reason, snapshot: null }, allowedCorsOrigin);
      return null;
    }
    if (!verified.settingsSpec) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_SETTINGS_BRIDGE_NOT_BOUND', snapshot: null }, allowedCorsOrigin);
      return null;
    }
    return verified;
  }

  async function handleSettingsReadRoute(res, payload, allowedCorsOrigin) {
    const verified = await verifySettingsRouteAsync(res, payload, 'readSnapshotForPlugin', allowedCorsOrigin);
    if (!verified) return;
    const readFn =
      typeof settingsBridge.readSnapshotForPluginAsync === 'function'
        ? settingsBridge.readSnapshotForPluginAsync
        : settingsBridge.readSnapshotForPlugin;
    const snapshot = await readFn(verified.pluginId, verified.settingsSpec);
    writeJsonResponse(res, 200, { ok: true, reason: null, snapshot }, allowedCorsOrigin);
  }

  async function handleSettingsSaveRoute(res, payload, allowedCorsOrigin) {
    const verified = await verifySettingsRouteAsync(res, payload, 'writeSnapshotForPlugin', allowedCorsOrigin);
    if (!verified) return;
    const rawJson = typeof payload.rawJson === 'string' ? payload.rawJson : null;
    if (rawJson === null) {
      writeJsonResponse(res, 400, { ok: false, reason: 'ERR_INVALID_PAYLOAD', snapshot: null }, allowedCorsOrigin);
      return;
    }
    const writeFn =
      typeof settingsBridge.writeSnapshotForPluginAsync === 'function'
        ? settingsBridge.writeSnapshotForPluginAsync
        : settingsBridge.writeSnapshotForPlugin;
    const result = await writeFn(verified.pluginId, verified.settingsSpec, rawJson);
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  async function handleConfigReadRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'readScopeForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      reason,
    }));
    if (!checked) return;
    const readFn =
      typeof configBridge.readScopeForPluginAsync === 'function'
        ? configBridge.readScopeForPluginAsync
        : configBridge.readScopeForPlugin;
    const result = await readFn(checked.verified.pluginId, checked.verified.configBinding, checked.scopeId);
    writeJsonResponse(
      res,
      200,
      sanitizeRemoteConfigEntry(result, checked.scopeId, { forceRawTextNull: true }),
      allowedCorsOrigin
    );
  }

  async function handleConfigWriteRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'writeScopeForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      reason,
    }));
    if (!checked) return;
    const rawJson = typeof payload.rawJson === 'string' ? payload.rawJson : null;
    if (rawJson === null) {
      writeJsonResponse(res, 400, { ok: false, reason: 'ERR_INVALID_PAYLOAD' }, allowedCorsOrigin);
      return;
    }
    const opts = {};
    if (Object.hasOwn(payload, 'expectedSha256') && payload.expectedSha256 !== undefined) {
      opts.expectedSha256 = payload.expectedSha256;
    }
    const writeFn =
      typeof configBridge.writeScopeForPluginWithRefresh === 'function'
        ? configBridge.writeScopeForPluginWithRefresh
        : configBridge.writeScopeForPlugin;
    const result = await writeFn(checked.verified.pluginId, checked.verified.configBinding, checked.scopeId, rawJson, opts);
    writeJsonResponse(res, 200, sanitizeRemoteConfigEntry(result, checked.scopeId), allowedCorsOrigin);
  }

  async function handleConfigBackupsRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'listBackupsForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      scopeId: typeof payload.scopeId === 'string' ? payload.scopeId : '',
      backups: [],
      reason,
    }));
    if (!checked) return;
    const listFn =
      typeof configBridge.listBackupsForPluginAsync === 'function'
        ? configBridge.listBackupsForPluginAsync
        : configBridge.listBackupsForPlugin;
    const result = await listFn(checked.verified.pluginId, checked.verified.configBinding, checked.scopeId);
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  async function handleConfigRestoreRoute(res, payload, allowedCorsOrigin) {
    const checked = await verifyConfigBridgeRouteAsync(res, payload, 'restoreBackupForPlugin', allowedCorsOrigin, (reason) => ({
      ok: false,
      reason,
      currentSha256: null,
      snapshot: null,
    }));
    if (!checked) return;
    const restoreOpts = {};
    if (typeof payload.backupFileName === 'string' && payload.backupFileName.trim()) {
      restoreOpts.backupFileName = payload.backupFileName.trim();
    }
    if (Object.hasOwn(payload, 'expectedSha256') && payload.expectedSha256 !== undefined) {
      restoreOpts.expectedSha256 = payload.expectedSha256;
    }
    const result = await configBridge.restoreBackupForPlugin(
      checked.verified.pluginId,
      checked.verified.configBinding,
      checked.scopeId,
      restoreOpts
    );
    writeJsonResponse(res, 200, sanitizeRemoteConfigEntry(result, checked.scopeId), allowedCorsOrigin);
  }

  async function handleNetFetchRoute(res, payload, allowedCorsOrigin) {
    if (!netFetchBroker || typeof netFetchBroker.fetchForPlugin !== 'function') {
      writeJsonResponse(res, 503, { ok: false, reason: 'ERR_NET_BROKER_UNAVAILABLE' }, allowedCorsOrigin);
      return;
    }
    const verified = await resolveVerifiedPluginAsync(payload.pluginId);
    if (!verified.ok) {
      writeJsonResponse(res, 403, { ok: false, reason: verified.reason }, allowedCorsOrigin);
      return;
    }
    if (!verified.netBinding) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_NET_NOT_DECLARED' }, allowedCorsOrigin);
      return;
    }
    const url = typeof payload.url === 'string' ? payload.url : '';
    if (!url) {
      writeJsonResponse(res, 400, { ok: false, reason: 'ERR_INVALID_PAYLOAD' }, allowedCorsOrigin);
      return;
    }
    if (verified.settingsSpec && settingsBridge && typeof settingsBridge.readSnapshotForPlugin === 'function') {
      try {
        const readSnap =
          typeof settingsBridge.readSnapshotForPluginAsync === 'function'
            ? settingsBridge.readSnapshotForPluginAsync
            : settingsBridge.readSnapshotForPlugin;
        await readSnap(verified.pluginId, verified.settingsSpec);
      } catch (snapErr) {
        recordDiag(
          DIAGNOSTIC_LOG_LEVELS.WARN,
          'REMOTE_BRIDGE_SETTINGS_SNAPSHOT_ERR',
          `${verified.pluginId}: ${toSafeClosedErrCode(snapErr, 'ERR_SETTINGS_SNAPSHOT_FAILED')}`
        );
      }
    }
    const result = await netFetchBroker.fetchForPlugin(verified.netBinding, url, {
      method: payload.method,
      headers: payload.headers,
      secretHeaders: payload.secretHeaders,
      body: payload.body,
      timeoutMs: payload.timeoutMs,
    });
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  async function handleNetPortRoute(res, pathname, payload, allowedCorsOrigin) {
    if (!portAllocator) {
      writeJsonResponse(res, 503, { ok: false, reason: 'ERR_PORT_ALLOCATOR_UNAVAILABLE' }, allowedCorsOrigin);
      return;
    }
    const verified = await resolveVerifiedPluginAsync(payload.pluginId);
    if (!verified.ok) {
      writeJsonResponse(res, 403, { ok: false, reason: verified.reason }, allowedCorsOrigin);
      return;
    }
    if (!verified.netBinding || verified.netBinding.allowLoopback !== true) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_PORT_ALLOC_NOT_DECLARED' }, allowedCorsOrigin);
      return;
    }
    if (pathname === '/v1/net/port-list') {
      const result = await portAllocator.listForPlugin(verified.netBinding, { includeToken: false });
      writeJsonResponse(res, 200, result, allowedCorsOrigin);
      return;
    }
    const target = typeof payload.target === 'string' ? payload.target.trim() : '';
    if (!target) {
      writeJsonResponse(res, 400, { ok: false, reason: 'ERR_PORT_TARGET_INVALID' }, allowedCorsOrigin);
      return;
    }
    const result = await portAllocator.resolveForPlugin(verified.netBinding, target, { includeToken: false });
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  async function handleSecretsRoute(res, pathname, payload, allowedCorsOrigin) {
    if (!secretsVault) {
      writeJsonResponse(res, 503, { ok: false, reason: 'ERR_SECRETS_VAULT_UNAVAILABLE' }, allowedCorsOrigin);
      return;
    }
    const verified = await resolveVerifiedPluginAsync(payload.pluginId);
    if (!verified.ok) {
      writeJsonResponse(res, 403, { ok: false, reason: verified.reason }, allowedCorsOrigin);
      return;
    }
    if (!verified.secretsBinding) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_SECRETS_NOT_DECLARED' }, allowedCorsOrigin);
      return;
    }
    const secretHandlers = {
      '/v1/secrets/set': () => {
        const setFn =
          typeof secretsVault.setSecretAsync === 'function' ? secretsVault.setSecretAsync : secretsVault.setSecret;
        return setFn(verified.pluginId, verified.secretsBinding, payload.key, payload.value);
      },
      '/v1/secrets/get': () => {
        const getFn =
          typeof secretsVault.getSecretAsync === 'function' ? secretsVault.getSecretAsync : secretsVault.getSecret;
        return getFn(verified.pluginId, verified.secretsBinding, payload.key);
      },
      '/v1/secrets/has': () => {
        const hasFn =
          typeof secretsVault.hasSecretAsync === 'function' ? secretsVault.hasSecretAsync : secretsVault.hasSecret;
        return hasFn(verified.pluginId, verified.secretsBinding, payload.key);
      },
      '/v1/secrets/delete': () => {
        const delFn =
          typeof secretsVault.deleteSecretAsync === 'function'
            ? secretsVault.deleteSecretAsync
            : secretsVault.deleteSecret;
        return delFn(verified.pluginId, verified.secretsBinding, payload.key);
      },
      '/v1/secrets/list': () => {
        const listFn =
          typeof secretsVault.listSecretKeysAsync === 'function'
            ? secretsVault.listSecretKeysAsync
            : secretsVault.listSecretKeys;
        return listFn(verified.pluginId, verified.secretsBinding);
      },
    };
    const result = await secretHandlers[pathname]();
    writeJsonResponse(res, 200, result, allowedCorsOrigin);
  }

  const postRouteHandlers = Object.assign(Object.create(null), {
    '/v1/settings/read': (res, payload, cors) => handleSettingsReadRoute(res, payload, cors),
    '/v1/settings/save': (res, payload, cors) => handleSettingsSaveRoute(res, payload, cors),
    '/v1/config/read': (res, payload, cors) => handleConfigReadRoute(res, payload, cors),
    '/v1/config/write': (res, payload, cors) => handleConfigWriteRoute(res, payload, cors),
    '/v1/config/refresh': (res, payload, cors) => handleConfigRefreshRoute(res, payload, cors),
    '/v1/config/action': (res, payload, cors) => handleConfigActionRoute(res, payload, cors),
    '/v1/config/backups': (res, payload, cors) => handleConfigBackupsRoute(res, payload, cors),
    '/v1/config/restore': (res, payload, cors) => handleConfigRestoreRoute(res, payload, cors),
    '/v1/net/fetch': (res, payload, cors) => handleNetFetchRoute(res, payload, cors),
    '/v1/net/port-resolve': (res, payload, cors) => handleNetPortRoute(res, '/v1/net/port-resolve', payload, cors),
    '/v1/net/port-list': (res, payload, cors) => handleNetPortRoute(res, '/v1/net/port-list', payload, cors),
    '/v1/secrets/set': (res, payload, cors) => handleSecretsRoute(res, '/v1/secrets/set', payload, cors),
    '/v1/secrets/get': (res, payload, cors) => handleSecretsRoute(res, '/v1/secrets/get', payload, cors),
    '/v1/secrets/has': (res, payload, cors) => handleSecretsRoute(res, '/v1/secrets/has', payload, cors),
    '/v1/secrets/delete': (res, payload, cors) => handleSecretsRoute(res, '/v1/secrets/delete', payload, cors),
    '/v1/secrets/list': (res, payload, cors) => handleSecretsRoute(res, '/v1/secrets/list', payload, cors),
  });

  async function dispatchAuthenticatedRequest(req, res, method, pathname, allowedCorsOrigin) {
    if (method === 'GET' && pathname === '/v1/ping') {
      const plan = await resolveCurrentPlanAsync();
      const activePlugins = Array.isArray(plan?.active) ? plan.active.map((a) => a.pluginId) : [];
      writeJsonResponse(
        res,
        200,
        { ok: true, bridgeVersion: 1, hostVersion, buildSha8, profileId, activePlugins },
        allowedCorsOrigin
      );
      return;
    }
    if (method !== 'POST') {
      writeJsonResponse(res, 405, { ok: false, reason: 'ERR_REMOTE_BRIDGE_METHOD_NOT_ALLOWED' }, allowedCorsOrigin);
      return;
    }
    const bodyRes = await readJsonBody(req, MAX_BODY_BYTES);
    if (!bodyRes.ok) {
      writeJsonResponse(
        res,
        bodyRes.status || 400,
        { ok: false, reason: bodyRes.reason },
        allowedCorsOrigin,
        { closeConnection: bodyRes.status === 413, req }
      );
      return;
    }
    const handler = postRouteHandlers[pathname];
    if (typeof handler === 'function') {
      await handler(res, bodyRes.body || {}, allowedCorsOrigin);
      return;
    }
    writeJsonResponse(res, 404, { ok: false, reason: 'ERR_REMOTE_BRIDGE_NOT_FOUND' }, allowedCorsOrigin);
  }

  async function handleRequest(req, res) {
    if (!isHostHeaderAllowed(req)) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_REMOTE_BRIDGE_HOST_FORBIDDEN' });
      return;
    }
    const rawOrigin = req?.headers?.origin ?? null;
    const hasOriginHeader = typeof rawOrigin === 'string' && rawOrigin.trim().length > 0;
    const method = String(req?.method || 'GET').toUpperCase();
    const parsedUrl = URL.parse(String(req?.url || '/'), 'http://127.0.0.1');
    if (!parsedUrl) {
      writeJsonResponse(res, 400, { ok: false, reason: 'ERR_REMOTE_BRIDGE_BAD_URL' });
      return;
    }
    const pathname = parsedUrl.pathname;
    if (pathname.startsWith('/bundle/')) {
      await handleBundleRequest(req, res, pathname, method, hasOriginHeader, rawOrigin);
      return;
    }
    const allowedCorsOrigin = hasOriginHeader && isOriginAllowed(rawOrigin) ? normalizeOrigin(rawOrigin) : null;
    if (hasOriginHeader && !allowedCorsOrigin) {
      writeJsonResponse(res, 403, { ok: false, reason: 'ERR_REMOTE_BRIDGE_ORIGIN_FORBIDDEN' });
      return;
    }
    if (method === 'OPTIONS') {
      writeCorsPreflightResponse(req, res, allowedCorsOrigin);
      return;
    }
    if (!authenticateBridgeRequest(req, res, allowedCorsOrigin)) return;
    await dispatchAuthenticatedRequest(req, res, method, pathname, allowedCorsOrigin);
  }

  function stop() {
    lifecycleSeq += 1;
    const pendingStart = startPromise;
    const pendingSrv = pendingStartServer;
    const pendingAbort = pendingStartAbort;
    startPromise = null;
    pendingStartServer = null;
    pendingStartAbort = null;
    const current = server;
    server = null;
    listeningPort = null;
    listeningHost = null;
    const closeServerTarget = (target) =>
      new Promise((resolve) => {
        if (!target) {
          resolve({ ok: true });
          return;
        }
        let finished = false;
        const done = () => {
          if (finished) return;
          finished = true;
          resolve({ ok: true });
        };
        try {
          target.close(() => done());
          if (typeof target.closeIdleConnections === 'function') {
            target.closeIdleConnections();
          }
          if (typeof target.closeAllConnections === 'function') {
            target.closeAllConnections();
          }
        } catch (err) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CLOSE_ERR', toSafeClosedErrCode(err, 'ERR_CLOSE_FAILED'));
          done();
        }
      });
    const closeCurrent = () => closeServerTarget(current);
    if (pendingStart && pendingSrv && startPersistDepth === 0) {
      // Close the pending listening socket immediately so stop/dispose cannot hang on a stalled listen() callback,
      // while the startup callback still checks lifecycleSeq/disposed and closes cleanly if it fires later.
      try {
        pendingSrv.close();
        if (typeof pendingSrv.closeIdleConnections === 'function') {
          pendingSrv.closeIdleConnections();
        }
        if (typeof pendingSrv.closeAllConnections === 'function') {
          pendingSrv.closeAllConnections();
        }
      } catch (err) {
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CLOSE_ERR', toSafeClosedErrCode(err, 'ERR_CLOSE_FAILED'));
      }
      if (typeof pendingAbort === 'function') {
        pendingAbort();
      }
      return closeCurrent();
    }
    return closeCurrent();
  }

  function start() {
    if (disposed) {
      return Promise.resolve({ ok: false, reason: 'ERR_REMOTE_BRIDGE_DISPOSED' });
    }
    if (startPromise) {
      return startPromise;
    }
    if (server && listeningPort !== null) {
      return Promise.resolve({ ok: true, port: listeningPort, bindHost: listeningHost });
    }
    const mySeq = (lifecycleSeq += 1);
    let createdPromise = null;
    createdPromise = new Promise((resolve) => {
      let settled = false;
      let onCloseBeforeListening = null;
      const finishStart = (result) => {
        if (settled) return;
        settled = true;
        if (onCloseBeforeListening) {
          nextServer.removeListener('close', onCloseBeforeListening);
        }
        if (createdPromise && startPromise === createdPromise) {
          startPromise = null;
          pendingStartServer = null;
          pendingStartAbort = null;
        }
        resolve(result);
      };
      const nextServer = httpModule.createServer((req, res) => {
        Promise.resolve(handleRequest(req, res)).catch((err) => {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_REQ_ERR', toSafeClosedErrCode(err, 'ERR_REMOTE_BRIDGE_INTERNAL'));
          try {
            if (!res.headersSent) {
              writeJsonResponse(res, 500, { ok: false, reason: 'ERR_REMOTE_BRIDGE_INTERNAL' });
            } else {
              res.end();
            }
          } catch (endErr) {
            recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_RES_END_ERR', endErr && endErr.code ? String(endErr.code) : 'ERR_RES_END_FAILED');
          }
        });
      });

      const closeNextServerSafely = () => {
        try {
          nextServer.close();
          if (typeof nextServer.closeIdleConnections === 'function') {
            nextServer.closeIdleConnections();
          }
          if (typeof nextServer.closeAllConnections === 'function') {
            nextServer.closeAllConnections();
          }
        } catch (closeErr) {
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CLOSE_ERR', toSafeClosedErrCode(closeErr, 'ERR_CLOSE_FAILED'));
        }
      };

      const onStartupError = (err) => {
        const safeReason = normalizeSafeReasonCode(
          err && typeof err.message === 'string' ? err.message : '',
          'ERR_REMOTE_BRIDGE_LISTEN_FAILED'
        );
        lastError = safeReason;
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_LISTEN_ERR', toSafeClosedErrCode(err, safeReason));
        closeNextServerSafely();
        finishStart({
          ok: false,
          reason: safeReason,
          diagnostic: normalizeHostDiagnostic({ code: safeReason }),
        });
      };

      const onClosedServerError = (err) => {
        const safeReason = normalizeSafeReasonCode(
          err && typeof err.message === 'string' ? err.message : '',
          'ERR_REMOTE_BRIDGE_SERVER_ERROR'
        );
        lastError = safeReason;
        recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_CLOSED_ERR', toSafeClosedErrCode(err, safeReason));
      };

      onCloseBeforeListening = () => {
        nextServer.on('error', onClosedServerError);
        nextServer.removeListener('error', onStartupError);
        const abortReason = disposed ? 'ERR_REMOTE_BRIDGE_DISPOSED' : 'ERR_REMOTE_BRIDGE_STOPPED';
        finishStart({
          ok: false,
          reason: abortReason,
          diagnostic: normalizeHostDiagnostic({ code: abortReason }),
        });
      };
      pendingStartServer = nextServer;
      pendingStartAbort = onCloseBeforeListening;
      nextServer.once('error', onStartupError);
      nextServer.once('close', onCloseBeforeListening);
      nextServer.listen(config.port, config.bindHost, async () => {
        nextServer.removeListener('error', onStartupError);
        if (onCloseBeforeListening) {
          nextServer.removeListener('close', onCloseBeforeListening);
        }
        if (disposed || mySeq !== lifecycleSeq) {
          closeNextServerSafely();
          const abortReason = disposed ? 'ERR_REMOTE_BRIDGE_DISPOSED' : 'ERR_REMOTE_BRIDGE_STOPPED';
          finishStart({
            ok: false,
            reason: abortReason,
            diagnostic: normalizeHostDiagnostic({ code: abortReason }),
          });
          return;
        }
        nextServer.on('error', (err) => {
          const safeReason = normalizeSafeReasonCode(
            err && typeof err.message === 'string' ? err.message : '',
            'ERR_REMOTE_BRIDGE_SERVER_ERROR'
          );
          lastError = safeReason;
          recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'REMOTE_BRIDGE_SERVER_ERR', toSafeClosedErrCode(err, safeReason));
        });
        const addr = nextServer.address();
        server = nextServer;
        listeningPort = addr && typeof addr === 'object' ? addr.port : config.port;
        listeningHost = config.bindHost;
        lastError = null;
        if (typeof nextServer.unref === 'function') {
          nextServer.unref();
        }
        if (needsBundleTokenPersist) {
          needsBundleTokenPersist = false;
          startPersistDepth += 1;
          try {
            const persistRes = await persistConfigLockedAsync((baseCfg, activeTokens) => ({
              ...baseCfg,
              token: (activeTokens && activeTokens.token) || baseCfg.token || config.token || generateBridgeToken(),
              bundleToken:
                (activeTokens && activeTokens.bundleToken) || baseCfg.bundleToken || config.bundleToken || generateBridgeToken(),
              updatedAt: new Date().toISOString(),
            }));
            if (!persistRes || !persistRes.ok) {
              if (!disposed) needsBundleTokenPersist = true;
              recordDiag(
                DIAGNOSTIC_LOG_LEVELS.WARN,
                'REMOTE_BRIDGE_TOKEN_PERSIST_ERR',
                persistRes && persistRes.reason ? String(persistRes.reason) : 'ERR_TOKEN_PERSIST_FAILED'
              );
            }
          } catch (persistErr) {
            if (!disposed) needsBundleTokenPersist = true;
            recordDiag(
              DIAGNOSTIC_LOG_LEVELS.WARN,
              'REMOTE_BRIDGE_TOKEN_PERSIST_ERR',
              toSafeClosedErrCode(persistErr, 'ERR_TOKEN_PERSIST_FAILED')
            );
          } finally {
            startPersistDepth -= 1;
          }
        }
        if (disposed || mySeq !== lifecycleSeq) {
          if (server === nextServer) {
            server = null;
            listeningPort = null;
            listeningHost = null;
          }
          closeNextServerSafely();
          const abortReason = disposed ? 'ERR_REMOTE_BRIDGE_DISPOSED' : 'ERR_REMOTE_BRIDGE_STOPPED';
          finishStart({
            ok: false,
            reason: abortReason,
            diagnostic: normalizeHostDiagnostic({ code: abortReason }),
          });
          return;
        }
        finishStart({ ok: true, port: listeningPort, bindHost: listeningHost });
      });
    });
    startPromise = createdPromise;
    return createdPromise;
  }

  function startIfEnabled() {
    if (!config.enabled) {
      return Promise.resolve({ ok: true, skipped: true });
    }
    return start();
  }

  let configOpQueue = Promise.resolve();

  function enqueueConfigOp(task) {
    const next = configOpQueue.then(task, task);
    configOpQueue = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  function mapBridgeLockError(lockRes) {
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.SYMLINK_REJECTED) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE' };
    }
    if (lockRes && lockRes.code === LOCK_ERROR_CODES.LOCK_BUSY) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY' };
    }
    return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_WRITE_FAILED' };
  }

  async function persistConfigLockedAsync(buildNextCfg) {
    if (!configPath) {
      const nextCfg = buildNextCfg(config, tokenEpoch > 0 ? latestTokens : null);
      config = nextCfg;
      latestTokens = { token: nextCfg.token, bundleToken: nextCfg.bundleToken, epoch: tokenEpoch };
      return { ok: true, reason: null };
    }
    if (isUnsafePlatformPath(configPath)) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE' };
    }
    const lockPath = `${path.resolve(configPath)}.lock`;
    return withExclusiveFileLockAsync(
      lockPath,
      async () => {
        configLockDepth += 1;
        try {
          for (let attempt = 0; attempt < 16; attempt += 1) {
            const attemptEpoch = tokenEpoch;
            const diskLoaded = await readRemoteBridgeConfigFileAsync(configPath, { recordDiag });
            const baseCfg = diskLoaded.ok && diskLoaded.exists ? diskLoaded.config : config;
            const nextCfg = buildNextCfg(baseCfg, attemptEpoch > 0 ? latestTokens : null);
            const writeRes = await writeRemoteBridgeConfigFileAtomicAsync(configPath, nextCfg);
            if (!writeRes.ok) {
              return writeRes;
            }
            if (tokenEpoch === attemptEpoch) {
              config = nextCfg;
              latestTokens = { token: nextCfg.token, bundleToken: nextCfg.bundleToken, epoch: tokenEpoch };
              return { ok: true, reason: null };
            }
          }
          return { ok: false, reason: 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY' };
        } finally {
          configLockDepth -= 1;
        }
      },
      { onLockError: mapBridgeLockError }
    );
  }

  async function configure(patch = {}) {
    return enqueueConfigOp(async () => {
      if (disposed) {
        return { ok: false, reason: 'ERR_REMOTE_BRIDGE_DISPOSED', status: await getStatusAsync({ includeSecrets: true }) };
      }
      if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
        return { ok: false, reason: 'ERR_INVALID_PAYLOAD', status: await getStatusAsync({ includeSecrets: true }) };
      }
      const nextEnabled =
        Object.hasOwn(patch, 'enabled') ? Boolean(patch.enabled) : config.enabled;
      const nextBindHost = Object.hasOwn(patch, 'bindHost')
        ? normalizeBindHost(patch.bindHost)
        : config.bindHost;
      if (!nextBindHost) {
        return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_BIND_HOST', status: await getStatusAsync({ includeSecrets: true }) };
      }
      const nextPort = Object.hasOwn(patch, 'port')
        ? normalizePort(patch.port, { allowZero: true })
        : config.port;
      if (nextPort === null) {
        return { ok: false, reason: 'ERR_REMOTE_BRIDGE_INVALID_PORT', status: await getStatusAsync({ includeSecrets: true }) };
      }
      const pubCheck = Object.hasOwn(patch, 'publicUrl')
        ? normalizePublicUrl(patch.publicUrl)
        : { ok: true, value: config.publicUrl };
      if (!pubCheck.ok) {
        return { ok: false, reason: pubCheck.reason, status: await getStatusAsync({ includeSecrets: true }) };
      }
      const nextAllowedOrigins = Object.hasOwn(patch, 'allowedOrigins')
        ? normalizeAllowedOrigins(patch.allowedOrigins)
        : config.allowedOrigins;

      const needsRestart =
        server !== null &&
        (nextBindHost !== listeningHost || (nextPort !== 0 && nextPort !== listeningPort));

      const saveRes = await persistConfigLockedAsync((baseCfg, activeTokens) => ({
        schemaVersion: 1,
        enabled: nextEnabled,
        bindHost: nextBindHost,
        port: nextPort,
        publicUrl: pubCheck.value,
        token: (activeTokens && activeTokens.token) || baseCfg.token || config.token || generateBridgeToken(),
        bundleToken:
          (activeTokens && activeTokens.bundleToken) || baseCfg.bundleToken || config.bundleToken || generateBridgeToken(),
        allowedOrigins: nextAllowedOrigins,
        updatedAt: new Date().toISOString(),
      }));
      if (!saveRes.ok) {
        return { ok: false, reason: saveRes.reason, status: await getStatusAsync({ includeSecrets: true }) };
      }

      if (!nextEnabled) {
        await stop();
        lastError = null;
        return { ok: true, reason: null, status: await getStatusAsync({ includeSecrets: true }) };
      }

      if (needsRestart) {
        await stop();
      }
      const startRes = await start();
      if (!startRes.ok) {
        return {
          ok: false,
          reason: startRes.reason,
          diagnostic: startRes.diagnostic || normalizeHostDiagnostic({ code: startRes.reason }),
          status: await getStatusAsync({ includeSecrets: true }),
        };
      }
      return { ok: true, reason: null, status: await getStatusAsync({ includeSecrets: true }) };
    });
  }

  function rotateToken() {
    if (disposed) {
      return { ok: false, reason: 'ERR_REMOTE_BRIDGE_DISPOSED', status: getStatus({ includeSecrets: true }) };
    }
    const nextToken = generateBridgeToken();
    const nextBundleToken = generateBridgeToken();
    const nowIso = new Date().toISOString();

    if (!configPath) {
      tokenEpoch += 1;
      latestTokens = { token: nextToken, bundleToken: nextBundleToken, epoch: tokenEpoch };
      config = {
        ...config,
        token: nextToken,
        bundleToken: nextBundleToken,
        updatedAt: nowIso,
      };
      needsBundleTokenPersist = false;
      return { ok: true, reason: null, status: getStatus({ includeSecrets: true }) };
    }
    if (configLockDepth > 0) {
      return {
        ok: false,
        reason: 'ERR_REMOTE_BRIDGE_CONFIG_LOCK_BUSY',
        status: getStatus({ includeSecrets: true }),
      };
    }

    if (isUnsafePlatformPath(configPath)) {
      return {
        ok: false,
        reason: 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE',
        status: getStatus({ includeSecrets: true }),
      };
    }

    const saveRes = withExclusiveFileLockSync(
      `${path.resolve(configPath)}.lock`,
      () => {
        const diskLoaded = readRemoteBridgeConfigFile(configPath, { recordDiag });
        const baseCfg = diskLoaded.ok && diskLoaded.exists ? diskLoaded.config : config;
        const nextCfg = {
          ...baseCfg,
          token: nextToken,
          bundleToken: nextBundleToken,
          updatedAt: nowIso,
        };
        const writeRes = writeRemoteBridgeConfigFileAtomic(configPath, nextCfg);
        if (!writeRes.ok) return writeRes;
        tokenEpoch += 1;
        latestTokens = { token: nextToken, bundleToken: nextBundleToken, epoch: tokenEpoch };
        config = nextCfg;
        needsBundleTokenPersist = false;
        return { ok: true, reason: null };
      },
      { onLockError: mapBridgeLockError }
    );
    if (!saveRes.ok) {
      return { ok: false, reason: saveRes.reason, status: getStatus({ includeSecrets: true }) };
    }
    return { ok: true, reason: null, status: getStatus({ includeSecrets: true }) };
  }

  async function rotateTokenAsync() {
    const startEpoch = tokenEpoch;
    return enqueueConfigOp(async () => {
      if (disposed) {
        return { ok: false, reason: 'ERR_REMOTE_BRIDGE_DISPOSED', status: await getStatusAsync({ includeSecrets: true }) };
      }
      const nextToken = generateBridgeToken();
      const nextBundleToken = generateBridgeToken();
      const saveRes = await persistConfigLockedAsync((baseCfg, activeTokens) => {
        if (activeTokens && activeTokens.epoch > startEpoch) {
          return {
            ...baseCfg,
            token: activeTokens.token,
            bundleToken: activeTokens.bundleToken,
            updatedAt: new Date().toISOString(),
          };
        }
        return {
          ...baseCfg,
          token: nextToken,
          bundleToken: nextBundleToken,
          updatedAt: new Date().toISOString(),
        };
      });
      if (!saveRes.ok) {
        return { ok: false, reason: saveRes.reason, status: await getStatusAsync({ includeSecrets: true }) };
      }
      if (tokenEpoch === startEpoch) {
        tokenEpoch += 1;
        latestTokens = { token: config.token, bundleToken: config.bundleToken, epoch: tokenEpoch };
      }
      needsBundleTokenPersist = false;
      return { ok: true, reason: null, status: await getStatusAsync({ includeSecrets: true }) };
    });
  }

  function formatTokenHint(rawTok) {
    return typeof rawTok === 'string' && rawTok.length >= 12 ? `${rawTok.slice(0, 6)}...${rawTok.slice(-4)}` : null;
  }

  function assembleBridgeStatus(bundleDesc, includeSecrets) {
    const activePort = listeningPort !== null ? listeningPort : config.port;
    const localUrl = activePort ? `http://127.0.0.1:${activePort}` : null;
    const connectUrl = config.publicUrl || localUrl || '';
    const tokenHint = formatTokenHint(config.token);
    const bundleTokenHint = formatTokenHint(config.bundleToken);
    const hasBundleToken = isValidBridgeTokenString(config.bundleToken);
    const hasBundleUpdateUrl = Boolean(connectUrl && bundleDesc.ok && hasBundleToken);
    const base = {
      enabled: Boolean(config.enabled),
      running: Boolean(server && listeningPort !== null),
      bindHost: config.bindHost,
      port: config.port,
      listeningPort,
      localUrl,
      publicUrl: config.publicUrl || '',
      connectUrl,
      allowedOrigins: getEffectiveAllowedOrigins(),
      tokenHint,
      bundleAvailable: Boolean(bundleDesc.ok),
      bundleFileName: bundleDesc.ok ? bundleDesc.userscriptFile : null,
      bundleTokenHint,
      hasBundleUpdateUrl,
      hasPairingCode: Boolean(connectUrl && typeof config.token === 'string' && config.token.length >= 32),
      updatedAt: config.updatedAt,
      error: lastError,
    };
    if (includeSecrets) {
      return {
        ...base,
        token: config.token,
        bundleToken: config.bundleToken,
        bundleUpdateUrl: hasBundleUpdateUrl
          ? `${connectUrl}/bundle/${config.bundleToken}/${bundleDesc.userscriptFile}`
          : null,
        bundleMetaUrl: hasBundleUpdateUrl
          ? `${connectUrl}/bundle/${config.bundleToken}/${bundleDesc.metaFile}`
          : null,
        pairingCode: connectUrl ? encodePairingCode({ url: connectUrl, token: config.token }) : null,
      };
    }
    return base;
  }

  function getStatus(options = null) {
    const includeSecrets = Boolean(
      options && typeof options === 'object' && Object.hasOwn(options, 'includeSecrets') && options.includeSecrets
    );
    return assembleBridgeStatus(resolveRemoteBundleDescriptor(remoteDistDir, { recordDiag }), includeSecrets);
  }

  async function getStatusAsync(options = null) {
    const includeSecrets = Boolean(
      options && typeof options === 'object' && Object.hasOwn(options, 'includeSecrets') && options.includeSecrets
    );
    return assembleBridgeStatus(await resolveRemoteBundleDescriptorAsync(remoteDistDir, { recordDiag }), includeSecrets);
  }

  function getReservedPorts() {
    const out = [];
    if (Number.isInteger(config.port)) out.push(config.port);
    if (Number.isInteger(listeningPort) && !out.includes(listeningPort)) out.push(listeningPort);
    return out;
  }

  function dispose() {
    disposed = true;
    verifiedPluginCache.clear();
    return stop();
  }

  return Object.freeze({
    start,
    startIfEnabled,
    stop,
    configure,
    rotateToken,
    rotateTokenAsync,
    getStatus,
    getStatusAsync,
    getReservedPorts,
    invalidatePluginCache,
    dispose,
  });
}

module.exports = {
  DEFAULT_REMOTE_BRIDGE_FILENAME,
  DEFAULT_REMOTE_BRIDGE_PORT,
  DEFAULT_REMOTE_BRIDGE_BIND_HOST,
  PAIRING_CODE_PREFIX,
  generateBridgeToken,
  normalizeOrigin,
  normalizePublicUrl,
  encodePairingCode,
  decodePairingCode,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  resolveRemoteBundleDescriptor,
  resolveRemoteBundleDescriptorAsync,
  rewriteUserscriptForAutoUpdate,
  createRemoteBridgeServer,
};
