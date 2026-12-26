'use strict';

/**
 * Zero-Dependency GitHub Addon Installer (Extenra v3.6.0).
 *
 * Installs any Extenra-compatible repository from a GitHub URL (with prebuilt
 * modular `rendererBundle` verification) using ONLY Node
 * built-ins and Extenra core validators:
 * - Strict GitHub HTTPS allowlist & redirect hopping cap (<= 3 hops, zero userinfo).
 * - Pure-JS `.tar.gz` parser (POSIX USTAR + PAX `x`/`g` + GNU LongName `L`),
 *   stripping symlinks/hardlinks/dev nodes, traversal, UNC, and Windows reserved names.
 * - Windows-safe symlink/junction confinement using `lstatSync` without `existsSync` precheck.
 * - Preserves `pluginDir/data` on upgrade, NEVER runs remote build scripts, and
 *   NEVER auto-approves `trusted` plugins in `trust-policy.json`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns');
const https = require('node:https');
const zlib = require('node:zlib');
const util = require('node:util');
const crypto = require('node:crypto');
const gunzipAsync = util.promisify(zlib.gunzip);
const { validateAddonManifest, validatePluginId, compareSemver } = require('../../core/manifest-validator');
const { detectSlotConflicts } = require('../../core/slot-registry');
const { isPrivateOrReservedIp, validateRawUrlSyntax } = require('../../core/net-policy');
const { isStrictDiagnosticCode, normalizeHostDiagnostic } = require('../../core/diagnostic-normalizer');
const {
  TRUST_LEVELS,
  HOST_SURFACES,
  UPDATE_CHANNELS,
  ASSET_VERIFICATION_TIERS,
  ACCESS_MODES,
  SLOT_KINDS,
  SLOT_SCOPES,
  CORE_ERROR_CODES,
  BOUNDED_READ_FAILURE_KINDS,
  DIAGNOSTIC_LOG_LEVELS,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const { createNodeFileSystemPort } = require('../../adapters/node-fs-port');
const { parseSafeJson } = require('../shared/safe-json');
const {
  snapshotRendererBundleInMemoryAsync,
  extractSnapshotErrorReason,
} = require('../shared/renderer-bundle-snapshot');
const { isTransientLockError } = require('./settings-bridge');
const { sha256Hex, snapshotPluginBundleInMemoryAsync } = require('./trust-verifier');
const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  lstatSafeNoFollow,
  lstatSafeNoFollowAsync,
  statNlinkExceedsOne,
  hasSameFileIdentity,
  hasUnsafeAncestorDirectory,
  hasUnsafeAncestorDirectoryAsync,
  readFileBoundedNoFollowSync,
  readFileBoundedNoFollowAsync,
  writeAtomicUtf8FileSafe,
  writeAtomicUtf8FileSafeAsync,
  unlinkTempNoFollowSafeAsync,
  renameWithTransientRetryAsync,
  isFilesystemCaseInsensitiveAtPath,
  isFilesystemCaseInsensitiveAtPathAsync,
} = require('./fs-safety');
const {
  loadTrustedSourcesPolicyAsync,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
  normalizeTrustedSourcesPolicy,
} = require('./trusted-asset-verifier');

async function readManifestsInDirAsync(addonsDir) {
  const out = [];
  if (!addonsDir || typeof addonsDir !== 'string' || isUnsafePlatformPath(addonsDir)) return out;
  if (await hasUnsafeAncestorDirectoryAsync(addonsDir)) return out;
  const dirStat = await lstatSafeNoFollowAsync(addonsDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return out;
  const rawNames = await fs.promises.readdir(addonsDir);
  const files = rawNames.filter((f) => f.endsWith('.json')).sort((a, b) => (a < b ? -1 : 1));
  for (let i = 0; i < files.length; i += 1) {
    const full = path.join(addonsDir, files[i]);
    const readRes = await readFileBoundedNoFollowAsync(full, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') continue;
    try {
      const manifest = parseSafeJson(readRes.text);
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        out.push({ source: full, manifest });
      }
    } catch (err) {
      process.stderr.write(`[github-addon-installer] skip invalid manifest: ${toSafeClosedErrorCode(err, 'ERR_MANIFEST_INVALID_JSON')}\n`);
    }
  }
  return out;
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9]|conin\$|conout\$|clock\$)\s*(?:\.|$)/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function toSafeClosedErrorCode(rawErr, fallbackCode) {
  const codeCand = extractSnapshotErrorReason(rawErr, '');
  return codeCand && isStrictDiagnosticCode(codeCand) ? codeCand : fallbackCode;
}

const ALLOWED_GITHUB_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const MANIFEST_DISCOVERY_ORDER = Object.freeze([
  'addon-manifest.v4.json',
  'addon-manifest.json',
]);

const DEV_SKIP_TOP_DIRS = new Set([
  '.git',
  '.github',
  '.scannerwork',
  'node_modules',
  'coverage',
  'test',
  'tests',
]);

const DEFAULT_FETCH_TIMEOUT_MS = 30000;
const DEFAULT_MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const DEFAULT_MAX_EXTRACT_BYTES = 50 * 1024 * 1024;
const DEFAULT_MAX_FILE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_FILES = 2000;
const MAX_REDIRECT_HOPS = 3;

function isValidGitRef(ref) {
  if (typeof ref !== 'string' || !ref) return false;
  if (!GITHUB_REF_RE.test(ref)) return false;
  if (ref.startsWith('-') || ref.startsWith('/') || ref.endsWith('/') || ref.endsWith('.') || ref.includes('..') || ref.includes('//')) {
    return false;
  }
  if (ref.split('/').some((seg) => !seg || seg === '.' || seg === '..')) return false;
  return !CONTROL_CHAR_RE.test(ref);
}

/**
 * Parses git hub repo url.
 *
 * @param {string} rawInput
 * @param {string | null} [explicitRef]
 * @returns {Record<string, unknown>}
 */
function parseGitHubRepoUrl(rawInput, explicitRef = null) {
  if (typeof rawInput !== 'string') {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
  }
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 512 || CONTROL_CHAR_RE.test(trimmed)) {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
  }
  if (/^[\\/]/.test(trimmed) || /^[A-Za-z]:/.test(trimmed) || trimmed.includes('\\')) {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
  }

  let owner = '';
  let repo = '';
  let parsedRef = null;

  if (!trimmed.includes('://')) {
    // Shorthand `<owner>/<repo>` or `<owner>/<repo>@<ref>`
    const atIdx = trimmed.indexOf('@');
    const slugPart = atIdx !== -1 ? trimmed.slice(0, atIdx) : trimmed;
    const atRef = atIdx !== -1 ? trimmed.slice(atIdx + 1) : '';
    if (atIdx !== -1 && !atRef) {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    const parts = slugPart.split('/');
    if (parts.length !== 2) {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    owner = parts[0];
    repo = parts[1].replace(/\.git$/i, '');
    if (atRef) parsedRef = atRef;
  } else {
    const urlObj = URL.parse(trimmed);
    if (!urlObj) {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    if (urlObj.protocol !== 'https:' || urlObj.hostname.toLowerCase() !== 'github.com') {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    if (urlObj.username || urlObj.password || urlObj.port || urlObj.search || urlObj.hash) {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    const segs = urlObj.pathname.split('/').filter(Boolean);
    if (segs.length < 2) {
      return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
    }
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
    if (segs.length > 2) {
      try {
        if (segs[2] === 'tree' && segs.length >= 4) {
          parsedRef = decodeURIComponent(segs.slice(3).join('/'));
        } else if (segs[2] === 'releases' && segs[3] === 'tag' && segs.length >= 5) {
          parsedRef = decodeURIComponent(segs.slice(4).join('/'));
        } else {
          return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
        }
      } catch (_decodeErr) {
        return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
      }
    }
  }

  if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo) || repo === '.' || repo === '..') {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
  }

  const finalRef = explicitRef !== null && explicitRef !== undefined && String(explicitRef).trim()
    ? String(explicitRef).trim()
    : parsedRef;
  if (finalRef !== null && !isValidGitRef(finalRef)) {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_URL' };
  }

  return {
    ok: true,
    reason: null,
    owner,
    repo,
    ref: finalRef,
    repoUrl: `https://github.com/${owner}/${repo}`,
  };
}

/**
 * Validates allowed git hub url.
 *
 * @param {string} rawUrl
 * @returns {Record<string, unknown>}
 */
function validateAllowedGitHubUrl(rawUrl) {
  const rawStr = String(rawUrl || '');
  if (!validateRawUrlSyntax(rawStr).ok) {
    return { ok: false, reason: 'ERR_GITHUB_UNSAFE_URL' };
  }
  const u = URL.parse(rawStr);
  if (!u) {
    return { ok: false, reason: 'ERR_GITHUB_UNSAFE_URL' };
  }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443')) {
    return { ok: false, reason: 'ERR_GITHUB_UNSAFE_URL' };
  }
  if (!ALLOWED_GITHUB_DOWNLOAD_HOSTS.has(u.hostname.toLowerCase())) {
    return { ok: false, reason: 'ERR_GITHUB_UNTRUSTED_HOST' };
  }
  return { ok: true, url: u };
}

async function resolveAndValidateGitHubHost(hostname, lookupFn) {
  const resolver =
    typeof lookupFn === 'function'
      ? lookupFn
      : (h) => dns.promises.lookup(h, { all: true, verbatim: true });
  let resolved;
  try {
    resolved = await resolver(hostname);
  } catch (_dnsErr) {
    return { ok: false, reason: 'ERR_GITHUB_DNS_LOOKUP_FAILED' };
  }
  let entries = [];
  if (Array.isArray(resolved)) {
    entries = resolved;
  } else if (resolved && typeof resolved === 'object' && typeof resolved.address === 'string') {
    entries = [resolved];
  }
  if (entries.length === 0) {
    return { ok: false, reason: 'ERR_GITHUB_DNS_LOOKUP_FAILED' };
  }
  let pinnedIp = null;
  let pinnedFamily = null;
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    const entryAddr = entry && typeof entry.address === 'string' ? entry.address : '';
    const addr = typeof entry === 'string' ? entry : entryAddr;
    if (!addr || isPrivateOrReservedIp(addr)) {
      return { ok: false, reason: 'ERR_GITHUB_PRIVATE_IP_BLOCKED' };
    }
    if (!pinnedIp) {
      pinnedIp = addr;
      const fam = entry && typeof entry === 'object' ? Number(entry.family) : 0;
      const inferredFamily = addr.includes(':') ? 6 : 4;
      pinnedFamily = fam === 4 || fam === 6 ? fam : inferredFamily;
    }
  }
  return { ok: true, ip: pinnedIp, family: pinnedFamily };
}

/**
 * Performs a request for git hub url.
 *
 * @param {string} rawUrl
 * @param {{ httpsModule?: unknown, lookupFn?: unknown | null, hostVersion?: unknown, accept?: string, maxBytes?: unknown, timeoutMs?: unknown, hops?: number }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function requestGitHubUrl(
  rawUrl,
  {
    httpsModule = https,
    lookupFn = null,
    hostVersion = HOST_VERSION,
    accept = '*/*',
    maxBytes = DEFAULT_MAX_DOWNLOAD_BYTES,
    timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
    hops = 0,
  } = {}
) {
  const urlCheck = validateAllowedGitHubUrl(rawUrl);
  if (!urlCheck.ok) {
    return {
      ok: false,
      status: 0,
      reason: urlCheck.reason,
      buffer: null,
      diagnostic: normalizeHostDiagnostic({ code: urlCheck.reason }),
    };
  }
  const u = urlCheck.url;
  const dnsCheck = await resolveAndValidateGitHubHost(u.hostname, lookupFn);
  if (!dnsCheck.ok) {
    return {
      ok: false,
      status: 0,
      reason: dnsCheck.reason,
      buffer: null,
      diagnostic: normalizeHostDiagnostic({ code: dnsCheck.reason }),
    };
  }
  const activeHttps = httpsModule || https;
  const port = u.port ? Number(u.port) : 443;
  const hostHeader = port !== 443 ? `${u.hostname}:${port}` : u.hostname;

  return new Promise((resolve) => {
    let settled = false;
    let gotResponse = false;
    const done = (res) => {
      if (settled) return;
      settled = true;
      if (res && res.ok === false && !res.diagnostic) {
        resolve({
          ...res,
          diagnostic: normalizeHostDiagnostic({
            code: res.reason,
            httpStatus: typeof res.status === 'number' && res.status >= 100 && res.status <= 599 ? res.status : null,
          }),
        });
        return;
      }
      resolve(res);
    };

    let req;
    try {
      req = activeHttps.request(
      {
        protocol: 'https:',
        host: dnsCheck.ip,
        port,
        path: `${u.pathname}${u.search}`,
        method: 'GET',
        servername: u.hostname,
        ...(dnsCheck.family ? { family: dnsCheck.family } : {}),
        headers: {
          Host: hostHeader,
          'User-Agent': `Extenra/${String(hostVersion || HOST_VERSION)}`,
          Accept: accept,
        },
        timeout: timeoutMs,
      },
      (res) => {
        gotResponse = true;
        const status = Number(res && res.statusCode) || 0;
        const location = res && res.headers && res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location !== undefined && location !== null && location !== '') {
          if (typeof location !== 'string') {
            if (typeof res.resume === 'function') res.resume();
            done({ ok: false, status, reason: 'ERR_GITHUB_UNSAFE_URL', buffer: null });
            return;
          }
          if (typeof res.resume === 'function') res.resume();
          if (hops >= MAX_REDIRECT_HOPS) {
            done({ ok: false, status, reason: 'ERR_GITHUB_REDIRECT_LIMIT', buffer: null });
            return;
          }
          const nextUrlObj = URL.parse(location, u);
          if (!nextUrlObj) {
            done({ ok: false, status, reason: 'ERR_GITHUB_UNSAFE_URL', buffer: null });
            return;
          }
          const nextUrl = nextUrlObj.toString();
          void requestGitHubUrl(nextUrl, {
            httpsModule: activeHttps,
            lookupFn,
            hostVersion,
            accept,
            maxBytes,
            timeoutMs,
            hops: hops + 1,
          }).then(done, () => done({ ok: false, status: 0, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null }));
          return;
        }

        if (status < 200 || status >= 300) {
          if (typeof res.resume === 'function') res.resume();
          done({
            ok: false,
            status,
            reason: status === 404 ? 'ERR_GITHUB_REPO_NOT_FOUND' : `ERR_GITHUB_HTTP_${status || 'ERR'}`,
            buffer: null,
          });
          return;
        }

        const chunks = [];
        let total = 0;
        let responseEnded = false;
        res.on('data', (chunk) => {
          const bufChunk = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += bufChunk.length;
          if (total > maxBytes) {
            req.destroy(new Error('ERR_GITHUB_DOWNLOAD_TOO_LARGE'));
            done({ ok: false, status, reason: 'ERR_GITHUB_DOWNLOAD_TOO_LARGE', buffer: null });
            return;
          }
          chunks.push(bufChunk);
        });
        res.on('end', () => {
          responseEnded = true;
          if (res.complete === false || res.aborted === true) {
            done({ ok: false, status, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
            return;
          }
          done({ ok: true, status, reason: null, buffer: Buffer.concat(chunks) });
        });
        res.on('close', () => {
          if (!responseEnded || res.complete === false || res.aborted === true) {
            done({ ok: false, status, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
          }
        });
        res.on('error', () => {
          done({ ok: false, status, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
        });
      }
    );
    } catch (_reqErr) {
      done({ ok: false, status: 0, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
      return;
    }

    req.on('timeout', () => {
      req.destroy(new Error('ERR_GITHUB_TIMEOUT'));
      done({ ok: false, status: 0, reason: 'ERR_GITHUB_TIMEOUT', buffer: null });
    });
    req.on('close', () => {
      if (!gotResponse && !settled) {
        done({ ok: false, status: 0, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
      }
    });
    req.on('error', () => {
      done({ ok: false, status: 0, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
    });
    req.end();
  });
}

function readTarString(buf, start, len) {
  let end = start;
  const max = start + len;
  while (end < max && buf[end] !== 0) end += 1;
  return buf.toString('utf8', start, end);
}

function readTarOctal(buf, start, len) {
  const raw = readTarString(buf, start, len).trim();
  if (!raw) return 0;
  if ((buf[start] & 0x80) !== 0 || !/^[0-7]+$/.test(raw)) {
    return Number.NaN;
  }
  const n = Number.parseInt(raw, 8);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
}

function normalizeSlashesTrimEnd(raw) {
  let s = String(raw || '').replaceAll('\\', '/');
  while (s.endsWith('/')) s = s.slice(0, -1);
  return s;
}

function parsePaxPathAttribute(payloadBuf) {
  if (!Buffer.isBuffer(payloadBuf) || payloadBuf.length === 0) return null;
  let offset = 0;
  let paxPath = null;
  while (offset < payloadBuf.length) {
    const sp = payloadBuf.indexOf(0x20, offset);
    if (sp === -1) break;
    const lenText = payloadBuf.toString('ascii', offset, sp);
    if (!/^\d+$/.test(lenText)) break;
    const recLen = Number.parseInt(lenText, 10);
    if (!Number.isFinite(recLen) || recLen <= sp - offset + 1 || offset + recLen > payloadBuf.length) break;
    let recEnd = offset + recLen;
    if (recEnd > sp + 1 && payloadBuf[recEnd - 1] === 0x0a) {
      recEnd -= 1;
    }
    const recBuf = payloadBuf.subarray(sp + 1, recEnd);
    const eq = recBuf.indexOf(0x3d);
    if (eq !== -1 && recBuf.toString('ascii', 0, eq) === 'path') {
      paxPath = recBuf.toString('utf8', eq + 1);
    }
    offset += recLen;
  }
  return paxPath;
}

function normalizeAndValidateTarEntryPath(rawEntryPath, stripPrefix) {
  if (typeof rawEntryPath !== 'string' || !rawEntryPath) {
    return { skip: true, relPath: null };
  }
  if (CONTROL_CHAR_RE.test(rawEntryPath) || rawEntryPath.includes('\0')) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  if (
    rawEntryPath.startsWith('/') ||
    rawEntryPath.startsWith('\\') ||
    rawEntryPath.includes(':') ||
    /^[\\/]/.test(rawEntryPath) ||
    /^[A-Za-z]:/.test(rawEntryPath) ||
    isUnsafePlatformPath(rawEntryPath) ||
    hasTrailingDotOrSpaceSegment(rawEntryPath)
  ) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const clean = normalizeSlashesTrimEnd(rawEntryPath);
  if (!clean) return { skip: true, relPath: null };

  let rel = clean;
  if (stripPrefix) {
    if (rel === stripPrefix) return { skip: true, relPath: null };
    if (rel.startsWith(stripPrefix + '/')) {
      rel = rel.slice(stripPrefix.length + 1);
    }
  }
  if (!rel) return { skip: true, relPath: null };

  const segments = rel.split('/');
  if (
    segments.some(
      (s) => !s || s === '.' || s === '..' || /[. ]$/.test(s) || WINDOWS_RESERVED_NAME_RE.test(s)
    )
  ) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  if (DEV_SKIP_TOP_DIRS.has(segments[0].toLowerCase())) {
    return { skip: true, relPath: null };
  }
  return { skip: false, relPath: rel, segments };
}

/**
 * Asserts that path tree no symlink.
 *
 * @param {string} baseDir
 * @param {string} candidatePath
 * @returns {Record<string, unknown>}
 */
function assertPathTreeNoSymlink(baseDir, candidatePath) {
  const resolvedBase = path.resolve(baseDir);
  const realBase = fs.realpathSync(resolvedBase);
  const resolved = path.resolve(candidatePath);
  let rel = path.relative(realBase, resolved);
  if ((!rel || rel.startsWith('..') || path.isAbsolute(rel)) && resolvedBase !== realBase) {
    rel = path.relative(resolvedBase, resolved);
  }
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('ERR_PATH_ESCAPES_BASE_DIR');
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = realBase;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = lstatSafeNoFollow(cur);
    if (st && st.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
  }
  return { realBase, resolved: cur };
}

async function assertPathTreeNoSymlinkAsync(baseDir, candidatePath, fsPromises = fs.promises) {
  const resolvedBase = path.resolve(baseDir);
  const realBase = await fsPromises.realpath(resolvedBase);
  const resolved = path.resolve(candidatePath);
  let rel = path.relative(realBase, resolved);
  if ((!rel || rel.startsWith('..') || path.isAbsolute(rel)) && resolvedBase !== realBase) {
    rel = path.relative(resolvedBase, resolved);
  }
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('ERR_PATH_ESCAPES_BASE_DIR');
  }
  const parts = rel.split(path.sep).filter(Boolean);
  let cur = realBase;
  for (let i = 0; i < parts.length; i += 1) {
    cur = path.join(cur, parts[i]);
    const st = await lstatSafeNoFollowAsync(cur, fsPromises);
    if (st && st.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
  }
  return { realBase, resolved: cur };
}

function parseTarEntriesFromBuffer(tarBuf, maxFileBytes) {
  const parsedEntries = [];
  let offset = 0;
  let nextPaxPath = null;
  let nextLongName = null;

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) {
      break;
    }
    const storedChecksum = readTarOctal(header, 148, 8);
    if (!Number.isFinite(storedChecksum)) {
      throw new Error('ERR_ARCHIVE_INVALID_HEADER_CHECKSUM');
    }
    let unsignedSum = 0;
    let signedSum = 0;
    for (let i = 0; i < 512; i += 1) {
      const byte = i >= 148 && i < 156 ? 0x20 : header[i];
      unsignedSum += byte;
      signedSum += byte > 127 ? byte - 256 : byte;
    }
    if (storedChecksum !== unsignedSum && storedChecksum !== signedSum) {
      throw new Error('ERR_ARCHIVE_INVALID_HEADER_CHECKSUM');
    }
    const nameField = readTarString(header, 0, 100);
    const prefixField = readTarString(header, 345, 155);
    const typeFlagByte = header[156];
    const typeFlag = typeFlagByte === 0 ? '0' : String.fromCharCode(typeFlagByte);
    const size = readTarOctal(header, 124, 12);
    if (!Number.isFinite(size) || size > maxFileBytes || offset + size > tarBuf.length) {
      throw new Error('ERR_ARCHIVE_INVALID_ENTRY_SIZE');
    }
    const dataBuf = tarBuf.subarray(offset, offset + size);
    const paddedSize = Math.ceil(size / 512) * 512;
    offset += paddedSize;

    if (typeFlag === 'x') {
      nextPaxPath = parsePaxPathAttribute(dataBuf);
      continue;
    }
    if (typeFlag === 'g') {
      continue;
    }
    if (typeFlag === 'L') {
      const rawLong = dataBuf.toString('utf8');
      const nulIdx = rawLong.indexOf('\0');
      nextLongName = nulIdx === -1 ? rawLong : rawLong.slice(0, nulIdx);
      continue;
    }

    const baseName = prefixField ? `${prefixField}/${nameField}` : nameField;
    const rawName = (nextPaxPath || nextLongName || baseName).replace(/^\.\//, '');
    nextPaxPath = null;
    nextLongName = null;

    if (typeFlag === '1' || typeFlag === '2' || (typeFlag !== '0' && typeFlag !== '5')) {
      continue;
    }

    parsedEntries.push({
      rawName,
      isDir: typeFlag === '5' || rawName.endsWith('/'),
      data: typeFlag === '0' ? dataBuf : null,
    });
  }
  return parsedEntries;
}

/**
 * Asynchronously extracts a gzip-compressed POSIX/PAX tar archive into `targetDir` with
 * path confinement, symlink rejection, and byte/file count caps.
 *
 * @param {Buffer | Uint8Array} gzBuffer
 * @param {string} targetDir
 * @param {{ maxTotalBytes?: number, maxFileBytes?: number, maxFiles?: number, fsPromises?: typeof fs.promises }} [options]
 * @returns {Promise<{ fileCount: number, totalBytes: number }>}
 */
async function extractTarGzSafeAsync(
  gzBuffer,
  targetDir,
  {
    maxTotalBytes = DEFAULT_MAX_EXTRACT_BYTES,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    maxFiles = DEFAULT_MAX_FILES,
    fsPromises = fs.promises,
  } = {}
) {
  const gzBuf = Buffer.isBuffer(gzBuffer)
    ? gzBuffer
    : gzBuffer instanceof Uint8Array
      ? Buffer.from(gzBuffer.buffer, gzBuffer.byteOffset, gzBuffer.byteLength)
      : null;
  if (!gzBuf || gzBuf.length === 0) {
    throw new Error('ERR_ARCHIVE_EMPTY');
  }
  if (typeof targetDir !== 'string' || !targetDir.trim() || isUnsafePlatformPath(targetDir)) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const resolvedTargetDir = path.resolve(targetDir);
  if (await hasUnsafeAncestorDirectoryAsync(resolvedTargetDir, { fsPromises })) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const preTargetStat = await lstatSafeNoFollowAsync(resolvedTargetDir, fsPromises);
  if (preTargetStat && (preTargetStat.isSymbolicLink() || !preTargetStat.isDirectory())) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const tarBuf = await gunzipAsync(gzBuf, { maxOutputLength: maxTotalBytes + 1024 * 1024 });
  await fsPromises.mkdir(resolvedTargetDir, { recursive: true });
  const postTargetStat = await lstatSafeNoFollowAsync(resolvedTargetDir, fsPromises);
  if (
    !postTargetStat ||
    postTargetStat.isSymbolicLink() ||
    !postTargetStat.isDirectory() ||
    (await hasUnsafeAncestorDirectoryAsync(resolvedTargetDir, { fsPromises }))
  ) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const realTarget = await fsPromises.realpath(resolvedTargetDir);

  const parsedEntries = parseTarEntriesFromBuffer(tarBuf, maxFileBytes);
  const rootPrefix = detectCommonRootPrefix(parsedEntries);
  let writtenFiles = 0;
  let createdDirs = 0;
  let totalWrittenBytes = 0;

  for (let i = 0; i < parsedEntries.length; i += 1) {
    const ent = parsedEntries[i];
    const check = normalizeAndValidateTarEntryPath(ent.rawName, rootPrefix);
    if (check.skip || !check.relPath) continue;

    const destPath = path.join(realTarget, ...check.segments);
    await assertPathTreeNoSymlinkAsync(realTarget, destPath, fsPromises);

    if (ent.isDir) {
      createdDirs += 1;
      if (createdDirs > maxFiles) {
        throw new Error('ERR_ARCHIVE_FILE_LIMIT_EXCEEDED');
      }
      await fsPromises.mkdir(destPath, { recursive: true });
      continue;
    }

    writtenFiles += 1;
    if (writtenFiles > maxFiles) {
      throw new Error('ERR_ARCHIVE_FILE_LIMIT_EXCEEDED');
    }
    const fileBuf = ent.data || Buffer.alloc(0);
    totalWrittenBytes += fileBuf.length;
    if (totalWrittenBytes > maxTotalBytes) {
      throw new Error('ERR_ARCHIVE_SIZE_LIMIT_EXCEEDED');
    }

    await fsPromises.mkdir(path.dirname(destPath), { recursive: true });
    await assertPathTreeNoSymlinkAsync(realTarget, destPath, fsPromises);
    await fsPromises.writeFile(destPath, fileBuf, { flag: 'wx' });
  }

  return { fileCount: writtenFiles, totalBytes: totalWrittenBytes };
}

function detectCommonRootPrefix(entries) {
  let firstTop = null;
  for (let i = 0; i < entries.length; i += 1) {
    const raw = normalizeSlashesTrimEnd(entries[i].rawName || '');
    if (!raw || raw === '.' || raw === './.') continue;
    if (!entries[i].isDir && !raw.includes('/')) return '';
    const top = raw.split('/')[0];
    if (!top || top === '.' || top === '..') return '';
    if (firstTop === null) {
      firstTop = top;
    } else if (firstTop !== top) {
      return '';
    }
  }
  return firstTop || '';
}

/**
 * Extracts tar gz safe.
 *
 * @param {Buffer | Uint8Array} gzBuffer
 * @param {string} targetDir
 * @param {{ maxTotalBytes?: unknown, maxFileBytes?: unknown, maxFiles?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
function extractTarGzSafe(
  gzBuffer,
  targetDir,
  {
    maxTotalBytes = DEFAULT_MAX_EXTRACT_BYTES,
    maxFileBytes = DEFAULT_MAX_FILE_BYTES,
    maxFiles = DEFAULT_MAX_FILES,
  } = {}
) {
  const gzBuf = Buffer.isBuffer(gzBuffer)
    ? gzBuffer
    : gzBuffer instanceof Uint8Array
      ? Buffer.from(gzBuffer.buffer, gzBuffer.byteOffset, gzBuffer.byteLength)
      : null;
  if (!gzBuf || gzBuf.length === 0) {
    throw new Error('ERR_ARCHIVE_EMPTY');
  }
  if (typeof targetDir !== 'string' || !targetDir.trim() || isUnsafePlatformPath(targetDir)) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const resolvedTargetDir = path.resolve(targetDir);
  if (hasUnsafeAncestorDirectory(resolvedTargetDir)) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const preTargetStat = lstatSafeNoFollow(resolvedTargetDir);
  if (preTargetStat && (preTargetStat.isSymbolicLink() || !preTargetStat.isDirectory())) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const tarBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: maxTotalBytes + 1024 * 1024 });
  fs.mkdirSync(resolvedTargetDir, { recursive: true });
  const postTargetStat = lstatSafeNoFollow(resolvedTargetDir);
  if (
    !postTargetStat ||
    postTargetStat.isSymbolicLink() ||
    !postTargetStat.isDirectory() ||
    hasUnsafeAncestorDirectory(resolvedTargetDir)
  ) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const realTarget = fs.realpathSync(resolvedTargetDir);

  const parsedEntries = parseTarEntriesFromBuffer(tarBuf, maxFileBytes);
  const rootPrefix = detectCommonRootPrefix(parsedEntries);
  let writtenFiles = 0;
  let createdDirs = 0;
  let totalWrittenBytes = 0;

  for (let i = 0; i < parsedEntries.length; i += 1) {
    const ent = parsedEntries[i];
    const check = normalizeAndValidateTarEntryPath(ent.rawName, rootPrefix);
    if (check.skip || !check.relPath) continue;

    const destPath = path.join(realTarget, ...check.segments);
    assertPathTreeNoSymlink(realTarget, destPath);

    if (ent.isDir) {
      createdDirs += 1;
      if (createdDirs > maxFiles) {
        throw new Error('ERR_ARCHIVE_FILE_LIMIT_EXCEEDED');
      }
      fs.mkdirSync(destPath, { recursive: true });
      continue;
    }

    writtenFiles += 1;
    if (writtenFiles > maxFiles) {
      throw new Error('ERR_ARCHIVE_FILE_LIMIT_EXCEEDED');
    }
    const fileBuf = ent.data || Buffer.alloc(0);
    totalWrittenBytes += fileBuf.length;
    if (totalWrittenBytes > maxTotalBytes) {
      throw new Error('ERR_ARCHIVE_SIZE_LIMIT_EXCEEDED');
    }

    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    assertPathTreeNoSymlink(realTarget, destPath);
    fs.writeFileSync(destPath, fileBuf, { flag: 'wx' });
  }

  return { fileCount: writtenFiles, totalBytes: totalWrittenBytes };
}

async function discoverManifestFileAsync(rootDir, fsPromises = fs.promises) {
  for (let i = 0; i < MANIFEST_DISCOVERY_ORDER.length; i += 1) {
    const fileName = MANIFEST_DISCOVERY_ORDER[i];
    const candidate = path.join(rootDir, fileName);
    const st = await lstatSafeNoFollowAsync(candidate, fsPromises);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      return { fileName, filePath: candidate };
    }
  }
  return null;
}

function parseSafeContainedRelativeSegments(relPath) {
  if (typeof relPath !== 'string' || !relPath.trim()) return null;
  if (
    relPath.includes('\0') ||
    relPath.includes('\\') ||
    relPath.includes(':') ||
    path.isAbsolute(relPath) ||
    isUnsafePlatformPath(relPath) ||
    hasTrailingDotOrSpaceSegment(relPath)
  ) {
    return null;
  }
  const clean = relPath.replace(/^\.\//, '');
  const segs = clean.split('/');
  if (segs.some((s) => !s || s === '.' || s === '..' || /[. ]$/.test(s) || WINDOWS_RESERVED_NAME_RE.test(s))) {
    return null;
  }
  return segs;
}

async function resolveContainedRelativeFileAsync(rootDir, relPath) {
  const segs = parseSafeContainedRelativeSegments(relPath);
  if (!segs) return null;
  const realRoot = await fs.promises.realpath(rootDir);
  const full = path.join(realRoot, ...segs);
  const rel = path.relative(realRoot, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

function collectStagedManifestInspectPaths(stagedPluginsRoot, pluginId, manifest) {
  const resolvedRoot = path.resolve(stagedPluginsRoot);
  const pluginDir = path.resolve(resolvedRoot, pluginId);
  const targets = new Set([resolvedRoot, pluginDir]);
  const addWithAncestors = (absPath) => {
    let cur = path.resolve(absPath);
    while (!targets.has(cur)) {
      targets.add(cur);
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  };
  const entry = manifest.entry || {};
  if (typeof entry.mainHookScript === 'string' && entry.mainHookScript.trim()) {
    addWithAncestors(path.resolve(pluginDir, entry.mainHookScript.trim()));
  }
  const bundle = entry.rendererBundle;
  if (bundle && typeof bundle.rootDir === 'string' && bundle.rootDir.trim()) {
    const bundleRoot = path.resolve(pluginDir, bundle.rootDir.trim());
    addWithAncestors(bundleRoot);
    if (typeof bundle.entryFile === 'string' && bundle.entryFile.trim()) {
      addWithAncestors(path.resolve(bundleRoot, bundle.entryFile.trim()));
    }
  }
  return targets;
}

async function buildStagedPluginMemoryFsPortAsync(stagedPluginsRoot, pluginId, manifest) {
  const statMap = new Map();
  const realMap = new Map();
  for (const candidate of collectStagedManifestInspectPaths(stagedPluginsRoot, pluginId, manifest)) {
    const key = path.resolve(candidate);
    const st = await lstatSafeNoFollowAsync(key);
    statMap.set(key, st);
    if (st) realMap.set(key, await fs.promises.realpath(key));
  }
  const lookup = (targetPath) => statMap.get(path.resolve(targetPath)) || null;
  return Object.freeze({
    sep: path.sep,
    existsSync: (targetPath) => Boolean(lookup(targetPath)),
    isFileSync: (targetPath) => {
      const st = lookup(targetPath);
      return Boolean(st && !st.isSymbolicLink() && st.isFile());
    },
    isDirectorySync: (targetPath) => {
      const st = lookup(targetPath);
      return Boolean(st && !st.isSymbolicLink() && st.isDirectory());
    },
    isSymbolicLinkSync: (targetPath) => {
      const st = lookup(targetPath);
      return Boolean(st && st.isSymbolicLink());
    },
    realpathSync: (targetPath) => {
      const rp = realMap.get(path.resolve(targetPath));
      if (typeof rp === 'string') return rp;
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    },
    resolve: (...parts) => path.resolve(...parts),
    normalize: (p) => path.normalize(p),
    relative: (from, to) => path.relative(from, to),
    isAbsolute: (p) => path.isAbsolute(p),
    join: (...parts) => path.join(...parts),
  });
}

const EXTRA_TRANSIENT_FS_CODES = new Set(['ENOTEMPTY', 'EMFILE', 'ENFILE']);
const DEFAULT_RENAME_RETRY_DELAYS_MS = Object.freeze([40, 80, 150, 250, 400]);
const DEFAULT_BOTTOM_UP_RETRY_DELAYS_MS = Object.freeze([40, 80, 140, 220, 320]);
const STAGE_TEMP_MARKER = '.extenra-stage.';
const BACKUP_TEMP_MARKER = '.extenra-bak.';
const SYNC_LOCK_MARKER = '.extenra-sync.lock';
const PLUGIN_SYNC_WORK_DIR = '.extenra-plugin-sync';
const DEFAULT_SYNC_LOCK_STALE_MS = 60000;
const DEFAULT_TEMP_DIR_STALE_AGE_MS = 5 * 60 * 1000;
const activeSyncTempPaths = new Set();

/**
 * Checks whether pid alive.
 *
 * @param {number} pid
 * @returns {boolean}
 */
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

/**
 * Acquires plugin sync lock.
 *
 * @param {string} parentDir
 * @param {string} baseName
 * @param {{ fsSync?: unknown, staleMs?: unknown, isPidAliveFn?: unknown, nowFn?: unknown }} [options]
 * @returns {Record<string, unknown>}
 */
const activePluginSyncLockTokens = new Set();

function parseSyncLockMeta(lockText, fallbackMtimeMs) {
  let lockPid = null;
  let lockToken = null;
  let acquiredAt = Number(fallbackMtimeMs) || 0;
  if (typeof lockText === 'string' && lockText) {
    try {
      const parsed = parseSafeJson(lockText);
      if (parsed && typeof parsed === 'object') {
        if (Number.isInteger(parsed.pid)) lockPid = parsed.pid;
        if (typeof parsed.token === 'string') lockToken = parsed.token;
        if (typeof parsed.acquiredAt === 'number' && Number.isFinite(parsed.acquiredAt)) {
          acquiredAt = parsed.acquiredAt;
        }
      }
    } catch (parseErr) {
      process.stderr.write(`[github-addon-installer] lock metadata parse warning: ${toSafeClosedErrorCode(parseErr, 'ERR_LOCK_PARSE')}\n`);
    }
  }
  return { lockPid, lockToken, acquiredAt };
}

function isSyncLockMetaReclaimable(meta, staleMs, isPidAliveFn, nowFn) {
  if (meta.lockToken && activePluginSyncLockTokens.has(meta.lockToken)) return false;
  const pidDead = Number.isInteger(meta.lockPid) && meta.lockPid > 0 ? !isPidAliveFn(meta.lockPid) : false;
  const expired = nowFn() - meta.acquiredAt > staleMs;
  return pidDead || expired;
}

function isSameSyncLockSnapshot(initialStat, initialMeta, currentStat, currentMeta, staleMs, isPidAliveFn, nowFn) {
  if (!currentStat || currentStat.isSymbolicLink() || !currentStat.isFile() || statNlinkExceedsOne(currentStat)) {
    return false;
  }
  if (!hasSameFileIdentity(initialStat, currentStat)) return false;
  if (initialMeta.lockToken !== currentMeta.lockToken) return false;
  if (initialMeta.lockPid !== currentMeta.lockPid) return false;
  if (initialMeta.acquiredAt !== currentMeta.acquiredAt) return false;
  return isSyncLockMetaReclaimable(currentMeta, staleMs, isPidAliveFn, nowFn);
}

/**
 * Acquires an exclusive advisory sync lock file for plugin upgrades/installs.
 *
 * @param {string} parentDir
 * @param {string} baseName
 * @param {{ fsSync?: typeof fs, staleMs?: number, isPidAliveFn?: (pid: number) => boolean, nowFn?: () => number }} [options]
 * @returns {object}
 */
function acquirePluginSyncLock(
  parentDir,
  baseName,
  { fsSync = fs, staleMs = DEFAULT_SYNC_LOCK_STALE_MS, isPidAliveFn = isPidAlive, nowFn = Date.now } = {}
) {
  const resolvedParent = path.resolve(parentDir);
  const lockPath = path.join(resolvedParent, `.${baseName}${SYNC_LOCK_MARKER}`);
  if (
    isUnsafePlatformPath(resolvedParent) ||
    isUnsafePlatformPath(lockPath) ||
    hasUnsafeAncestorDirectory(resolvedParent, { fsImpl: fsSync }) ||
    hasUnsafeAncestorDirectory(lockPath, { fsImpl: fsSync })
  ) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  fsSync.mkdirSync(resolvedParent, { recursive: true });
  if (hasUnsafeAncestorDirectory(lockPath, { fsImpl: fsSync })) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const preStat = lstatWithFsSync(fsSync, lockPath);
  if (preStat && (preStat.isSymbolicLink() || !preStat.isFile() || statNlinkExceedsOne(preStat))) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const token = crypto.randomBytes(8).toString('hex');

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const payload = JSON.stringify({ pid: process.pid, token, acquiredAt: nowFn() });
    try {
      let ownIno = null;
      fsSync.writeFileSync(lockPath, payload, { flag: 'wx', encoding: 'utf8', mode: 0o600 });
      const createdStat = lstatWithFsSync(fsSync, lockPath);
      if (createdStat) {
        if (typeof createdStat.ino === 'bigint' && createdStat.ino !== 0n) {
          ownIno = Number(createdStat.ino);
        } else if (typeof createdStat.ino === 'number' && createdStat.ino !== 0) {
          ownIno = createdStat.ino;
        }
      }
      const ownInoExact = readBigIntInoSafe(fsSync, lockPath);
      activePluginSyncLockTokens.add(token);
      return { lockPath, token, ownIno, ownInoExact, fsSync };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const st = lstatWithFsSync(fsSync, lockPath);
      if (!st) continue;
      if (st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
        throw new Error('ERR_SYMLINK_NOT_ALLOWED', { cause: err });
      }
      let lockText = null;
      try {
        lockText =
          typeof fsSync.openSync === 'function'
            ? readFileBoundedNoFollowSync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsImpl: fsSync }).text
            : fsSync.readFileSync(lockPath, 'utf8');
      } catch (readErr) {
        if (readErr && readErr.code !== 'ENOENT') {
          process.stderr.write(`[github-addon-installer] lock inspect warning: ${toSafeClosedErrorCode(readErr, 'ERR_LOCK_INSPECT')}\n`);
        }
      }
      const meta = parseSyncLockMeta(lockText, st.mtimeMs);
      if (!isSyncLockMetaReclaimable(meta, staleMs, isPidAliveFn, nowFn)) {
        throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
      }
      if (attempt === 0) {
        const recheckStat = lstatWithFsSync(fsSync, lockPath);
        let recheckText = null;
        if (recheckStat) {
          try {
            recheckText =
              typeof fsSync.openSync === 'function'
                ? readFileBoundedNoFollowSync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsImpl: fsSync }).text
                : fsSync.readFileSync(lockPath, 'utf8');
          } catch (readErr) {
            if (readErr && readErr.code !== 'ENOENT') {
              process.stderr.write(`[github-addon-installer] lock recheck warning: ${toSafeClosedErrorCode(readErr, 'ERR_LOCK_INSPECT')}\n`);
            }
          }
        }
        const recheckMeta = parseSyncLockMeta(recheckText, recheckStat ? recheckStat.mtimeMs : 0);
        if (!isSameSyncLockSnapshot(st, meta, recheckStat, recheckMeta, staleMs, isPidAliveFn, nowFn)) {
          throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
        }
        try {
          if (typeof fsSync.renameSync === 'function') {
            const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
            fsSync.renameSync(lockPath, staleTmp);
            let restoreNeeded = false;
            try {
              const movedStat = lstatWithFsSync(fsSync, staleTmp);
              const movedText =
                movedStat && typeof fsSync.openSync === 'function'
                  ? readFileBoundedNoFollowSync(staleTmp, { maxBytes: 16 * 1024, encoding: 'utf8', fsImpl: fsSync }).text
                  : (movedStat ? fsSync.readFileSync(staleTmp, 'utf8') : null);
              const movedMeta = parseSyncLockMeta(movedText, movedStat ? movedStat.mtimeMs : 0);
              restoreNeeded = !isSameSyncLockSnapshot(st, meta, movedStat, movedMeta, staleMs, isPidAliveFn, nowFn);
            } catch (verifyErr) {
              process.stderr.write(`[github-addon-installer] stale lock verify warning: ${toSafeClosedErrorCode(verifyErr, 'ERR_LOCK_INSPECT')}\n`);
              restoreNeeded = true;
            }
            if (restoreNeeded) {
              let restored = false;
              try {
                if (!lstatWithFsSync(fsSync, lockPath)) {
                  fsSync.renameSync(staleTmp, lockPath);
                  restored = true;
                }
              } catch (restoreErr) {
                process.stderr.write(`[github-addon-installer] stale lock restore warning: ${toSafeClosedErrorCode(restoreErr, 'ERR_LOCK_RESTORE')}\n`);
              }
              if (!restored) {
                try {
                  fsSync.unlinkSync(staleTmp);
                } catch (rmRestoredErr) {
                  if (rmRestoredErr && rmRestoredErr.code !== 'ENOENT') {
                    process.stderr.write(`[github-addon-installer] stale lock cleanup warning: ${toSafeClosedErrorCode(rmRestoredErr, 'ERR_STALE_UNLINK')}\n`);
                  }
                }
              }
              throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
            }
            try {
              fsSync.unlinkSync(staleTmp);
            } catch (rmStaleErr) {
              if (rmStaleErr && rmStaleErr.code !== 'ENOENT') {
                process.stderr.write(`[github-addon-installer] stale lock cleanup warning: ${toSafeClosedErrorCode(rmStaleErr, 'ERR_STALE_UNLINK')}\n`);
              }
            }
          } else {
            fsSync.unlinkSync(lockPath);
          }
        } catch (reclaimErr) {
          if (reclaimErr && reclaimErr.message === 'ERR_PLUGIN_SYNC_LOCK_BUSY') throw reclaimErr;
          if (reclaimErr && reclaimErr.code !== 'ENOENT') {
            process.stderr.write(`[github-addon-installer] stale lock reclaim warning: ${toSafeClosedErrorCode(reclaimErr, 'ERR_LOCK_RECLAIM')}\n`);
          }
        }
        continue;
      }
      throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
    }
  }
  throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY');
}

function readBigIntInoSafe(fsSync, lockPath) {
  try {
    if (fsSync && typeof fsSync.lstatSync === 'function') {
      const bst = fsSync.lstatSync(lockPath, { bigint: true });
      if (bst && typeof bst.ino === 'bigint' && bst.ino !== 0n) return bst.ino;
    }
  } catch (_err) {
    return null;
  }
  return null;
}

function readLockTextForRelease(fsSync, lockPath, st) {
  const exactIno = readBigIntInoSafe(fsSync, lockPath);
  if (typeof fsSync.openSync !== 'function') {
    return { text: fsSync.readFileSync(lockPath, 'utf8'), stat: st, exactIno };
  }
  const readRes = readFileBoundedNoFollowSync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsImpl: fsSync });
  if (!readRes.ok || typeof readRes.text !== 'string') return null;
  return { text: readRes.text, stat: readRes.stat || st, exactIno };
}

function matchesLockOwnership(handle, lockText, verifiedStat, verifiedExactIno = null) {
  const parsed = typeof lockText === 'string' ? parseSafeJson(lockText) : null;
  if (!parsed || parsed.token !== handle.token) return false;
  if (typeof handle.ownInoExact === 'bigint' && typeof verifiedExactIno === 'bigint') {
    return verifiedExactIno === handle.ownInoExact;
  }
  if (handle.ownIno === null || handle.ownIno === undefined) return true;
  if (!verifiedStat) return true;
  if (typeof verifiedStat.ino === 'bigint') {
    if (verifiedStat.ino === 0n) return true;
    return typeof handle.ownIno === 'bigint'
      ? verifiedStat.ino === handle.ownIno
      : Number(verifiedStat.ino) === handle.ownIno;
  }
  if (typeof verifiedStat.ino !== 'number' || verifiedStat.ino === 0) return true;
  return verifiedStat.ino === handle.ownIno;
}

/**
 * Releases plugin sync lock.
 *
 * @param {Record<string, unknown>} handle
 * @returns {void}
 */
function releasePluginSyncLock(handle) {
  if (!handle || !handle.lockPath) return;
  if (handle.token) activePluginSyncLockTokens.delete(handle.token);
  const fsSync = handle.fsSync || fs;
  try {
    if (isUnsafePlatformPath(handle.lockPath) || hasUnsafeAncestorDirectory(handle.lockPath, { fsImpl: fsSync })) return;
    const st = lstatWithFsSync(fsSync, handle.lockPath);
    if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return;
    const loaded = readLockTextForRelease(fsSync, handle.lockPath, st);
    if (loaded && matchesLockOwnership(handle, loaded.text, loaded.stat, loaded.exactIno)) {
      fsSync.unlinkSync(handle.lockPath);
    }
  } catch (err) {
    if ((!err || err.code !== 'ENOENT') && typeof handle.onReleaseError === 'function') {
      handle.onReleaseError(err);
    }
  }
}

async function acquirePluginSyncLockAsync(
  parentDir,
  baseName,
  { fsPromises = fs.promises, fsSync = fs, staleMs = DEFAULT_SYNC_LOCK_STALE_MS, isPidAliveFn = isPidAlive, nowFn = Date.now } = {}
) {
  if (fsSync !== fs) {
    return acquirePluginSyncLock(parentDir, baseName, { fsSync, staleMs, isPidAliveFn, nowFn });
  }
  const resolvedParent = path.resolve(parentDir);
  const lockPath = path.join(resolvedParent, `.${baseName}${SYNC_LOCK_MARKER}`);
  if (
    isUnsafePlatformPath(resolvedParent) ||
    isUnsafePlatformPath(lockPath) ||
    (await hasUnsafeAncestorDirectoryAsync(resolvedParent, { fsPromises })) ||
    (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises }))
  ) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  await fsPromises.mkdir(resolvedParent, { recursive: true });
  if (await hasUnsafeAncestorDirectoryAsync(lockPath, { fsPromises })) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const preStat = await lstatSafeNoFollowAsync(lockPath, fsPromises, { bigint: true });
  if (preStat && (preStat.isSymbolicLink() || !preStat.isFile() || statNlinkExceedsOne(preStat))) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const token = crypto.randomBytes(8).toString('hex');

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const payload = JSON.stringify({ pid: process.pid, token, acquiredAt: nowFn() });
    try {
      await fsPromises.writeFile(lockPath, payload, { flag: 'wx', encoding: 'utf8', mode: 0o600 });
      const createdStat = await lstatSafeNoFollowAsync(lockPath, fsPromises, { bigint: true });
      let ownIno = null;
      let ownInoExact = null;
      if (createdStat && typeof createdStat.ino === 'bigint' && createdStat.ino !== 0n) {
        ownIno = Number(createdStat.ino);
        ownInoExact = createdStat.ino;
      } else if (createdStat && typeof createdStat.ino === 'number' && createdStat.ino !== 0) {
        ownIno = createdStat.ino;
      }
      activePluginSyncLockTokens.add(token);
      return { lockPath, token, ownIno, ownInoExact, fsSync, fsPromises };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const st = await lstatSafeNoFollowAsync(lockPath, fsPromises, { bigint: true });
      if (!st) continue;
      if (st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) {
        throw new Error('ERR_SYMLINK_NOT_ALLOWED', { cause: err });
      }
      let lockText = null;
      try {
        const readRes = await readFileBoundedNoFollowAsync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsPromises });
        if (readRes.ok && typeof readRes.text === 'string') lockText = readRes.text;
      } catch (readErr) {
        if (readErr && readErr.code !== 'ENOENT') {
          process.stderr.write(`[github-addon-installer] lock inspect warning: ${toSafeClosedErrorCode(readErr, 'ERR_LOCK_INSPECT')}\n`);
        }
      }
      const meta = parseSyncLockMeta(lockText, st.mtimeMs);
      if (!isSyncLockMetaReclaimable(meta, staleMs, isPidAliveFn, nowFn)) {
        throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
      }
      if (attempt === 0) {
        const recheckStat = await lstatSafeNoFollowAsync(lockPath, fsPromises, { bigint: true });
        let recheckText = null;
        if (recheckStat) {
          try {
            const readRes = await readFileBoundedNoFollowAsync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsPromises });
            if (readRes.ok && typeof readRes.text === 'string') recheckText = readRes.text;
          } catch (readErr) {
            if (readErr && readErr.code !== 'ENOENT') {
              process.stderr.write(`[github-addon-installer] lock recheck warning: ${toSafeClosedErrorCode(readErr, 'ERR_LOCK_INSPECT')}\n`);
            }
          }
        }
        const recheckMeta = parseSyncLockMeta(recheckText, recheckStat ? recheckStat.mtimeMs : 0);
        if (!isSameSyncLockSnapshot(st, meta, recheckStat, recheckMeta, staleMs, isPidAliveFn, nowFn)) {
          throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
        }
        try {
          const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
          await fsPromises.rename(lockPath, staleTmp);
          let restoreNeeded = false;
          try {
            const movedStat = await lstatSafeNoFollowAsync(staleTmp, fsPromises, { bigint: true });
            const movedRead = movedStat
              ? await readFileBoundedNoFollowAsync(staleTmp, { maxBytes: 16 * 1024, encoding: 'utf8', fsPromises })
              : null;
            const movedText = movedRead && movedRead.ok && typeof movedRead.text === 'string' ? movedRead.text : null;
            const movedMeta = parseSyncLockMeta(movedText, movedStat ? movedStat.mtimeMs : 0);
            restoreNeeded = !isSameSyncLockSnapshot(st, meta, movedStat, movedMeta, staleMs, isPidAliveFn, nowFn);
          } catch (verifyErr) {
            process.stderr.write(`[github-addon-installer] stale lock verify warning: ${toSafeClosedErrorCode(verifyErr, 'ERR_LOCK_INSPECT')}\n`);
            restoreNeeded = true;
          }
          if (restoreNeeded) {
            let restored = false;
            try {
              if (!(await lstatSafeNoFollowAsync(lockPath, fsPromises, { bigint: true }))) {
                await fsPromises.rename(staleTmp, lockPath);
                restored = true;
              }
            } catch (restoreErr) {
              process.stderr.write(`[github-addon-installer] stale lock restore warning: ${toSafeClosedErrorCode(restoreErr, 'ERR_LOCK_RESTORE')}\n`);
            }
            if (!restored) {
              try {
                await fsPromises.unlink(staleTmp);
              } catch (rmRestoredErr) {
                if (rmRestoredErr && rmRestoredErr.code !== 'ENOENT') {
                  process.stderr.write(`[github-addon-installer] stale lock cleanup warning: ${toSafeClosedErrorCode(rmRestoredErr, 'ERR_STALE_UNLINK')}\n`);
                }
              }
            }
            throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
          }
          try {
            await fsPromises.unlink(staleTmp);
          } catch (rmStaleErr) {
            if (rmStaleErr && rmStaleErr.code !== 'ENOENT') {
              process.stderr.write(`[github-addon-installer] stale lock cleanup warning: ${toSafeClosedErrorCode(rmStaleErr, 'ERR_STALE_UNLINK')}\n`);
            }
          }
        } catch (reclaimErr) {
          if (reclaimErr && reclaimErr.message === 'ERR_PLUGIN_SYNC_LOCK_BUSY') throw reclaimErr;
          if (reclaimErr && reclaimErr.code !== 'ENOENT') {
            process.stderr.write(`[github-addon-installer] stale lock reclaim warning: ${toSafeClosedErrorCode(reclaimErr, 'ERR_LOCK_RECLAIM')}\n`);
          }
        }
        continue;
      }
      throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY', { cause: err });
    }
  }
  throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY');
}

async function releasePluginSyncLockAsync(handle) {
  if (!handle || !handle.lockPath) return;
  if (handle.token) activePluginSyncLockTokens.delete(handle.token);
  if (handle.fsSync && handle.fsSync !== fs) {
    releasePluginSyncLock(handle);
    return;
  }
  const fsPromises = handle.fsPromises || fs.promises;
  try {
    if (isUnsafePlatformPath(handle.lockPath) || (await hasUnsafeAncestorDirectoryAsync(handle.lockPath, { fsPromises }))) return;
    const st = await lstatSafeNoFollowAsync(handle.lockPath, fsPromises, { bigint: true });
    if (!st || st.isSymbolicLink() || !st.isFile() || statNlinkExceedsOne(st)) return;
    const exactIno = typeof st.ino === 'bigint' && st.ino !== 0n ? st.ino : null;
    const readRes = await readFileBoundedNoFollowAsync(handle.lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsPromises });
    if (readRes.ok && typeof readRes.text === 'string' && matchesLockOwnership(handle, readRes.text, readRes.stat || st, exactIno)) {
      await fsPromises.unlink(handle.lockPath);
    }
  } catch (err) {
    if (err && err.code !== 'ENOENT') {
      process.stderr.write(`[github-addon-installer] lock release warning: ${toSafeClosedErrorCode(err, 'ERR_LOCK_RELEASE_FAILED')}\n`);
    }
  }
}

/**
 * Checks whether transient fs lock error.
 *
 * @param {unknown} err
 * @returns {boolean}
 */
function isTransientFsLockError(err) {
  return isTransientLockError(err) || Boolean(err && typeof err.code === 'string' && EXTRA_TRANSIENT_FS_CODES.has(err.code));
}

function delayMs(ms) {
  const wait = Math.max(0, Math.floor(Number(ms) || 0));
  if (wait <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, wait));
}

async function lstatSafeAsync(fsPromises, targetPath) {
  try {
    return await fsPromises.lstat(targetPath, { bigint: true });
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null;
    throw err;
  }
}

async function unlinkEntryWithRetries(fsPromises, targetPath, stat, retryDelaysMs) {
  if (stat && stat.isFile() && !stat.isSymbolicLink() && typeof fsPromises.chmod === 'function') {
    try {
      await fsPromises.chmod(targetPath, 0o600);
    } catch (chmodErr) {
      if (chmodErr && chmodErr.code !== 'ENOENT' && chmodErr.code !== 'EPERM' && chmodErr.code !== 'ENOTSUP') {
        process.stderr.write(`[github-addon-installer] chmod before unlink warning: ${toSafeClosedErrorCode(chmodErr, 'ERR_CHMOD_FAILED')}\n`);
      }
    }
  }
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      await fsPromises.unlink(targetPath);
      return;
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      if (isTransientFsLockError(err) && attempt < retryDelaysMs.length) {
        await delayMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
}

async function removeTreeBottomUpWithRetries(
  targetPath,
  { fsPromises = fs.promises, retryDelaysMs = DEFAULT_BOTTOM_UP_RETRY_DELAYS_MS } = {}
) {
  const st = await lstatSafeAsync(fsPromises, targetPath);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await unlinkEntryWithRetries(fsPromises, targetPath, st, retryDelaysMs);
    return;
  }

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    let children;
    try {
      children = await fsPromises.readdir(targetPath);
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      throw err;
    }
    for (let i = 0; i < children.length; i += 1) {
      await removeTreeBottomUpWithRetries(path.join(targetPath, children[i]), { fsPromises, retryDelaysMs });
    }
    try {
      await fsPromises.rmdir(targetPath);
      return;
    } catch (err) {
      if (err && err.code === 'ENOENT') return;
      if (isTransientFsLockError(err) && attempt < retryDelaysMs.length) {
        await delayMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
}

/**
 * Removes path with retries.
 *
 * @param {string} targetPath
 * @param {{ fsPromises?: unknown, maxRetries?: number, retryDelayMs?: number, bottomUpDelaysMs?: unknown }} [options]
 * @returns {Promise<void>}
 */
async function removePathWithRetries(
  targetPath,
  { fsPromises = fs.promises, maxRetries = 10, retryDelayMs = 80, bottomUpDelaysMs = DEFAULT_BOTTOM_UP_RETRY_DELAYS_MS } = {}
) {
  const st = await lstatSafeAsync(fsPromises, targetPath);
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    await unlinkEntryWithRetries(fsPromises, targetPath, st, bottomUpDelaysMs);
    return;
  }
  try {
    await fsPromises.rm(targetPath, { recursive: true, force: true, maxRetries, retryDelay: retryDelayMs });
  } catch (err) {
    if (!isTransientFsLockError(err)) throw err;
    await removeTreeBottomUpWithRetries(targetPath, { fsPromises, retryDelaysMs: bottomUpDelaysMs });
  }
}

/**
 * Renames path with retries.
 *
 * @param {string} srcPath
 * @param {string} dstPath
 * @param {{ fsPromises?: unknown, retryDelaysMs?: unknown }} [options]
 * @returns {Promise<void>}
 */
async function renamePathWithRetries(
  srcPath,
  dstPath,
  { fsPromises = fs.promises, retryDelaysMs = DEFAULT_RENAME_RETRY_DELAYS_MS } = {}
) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      await fsPromises.rename(srcPath, dstPath);
      return;
    } catch (err) {
      lastErr = err;
      if (isTransientFsLockError(err) && attempt < retryDelaysMs.length) {
        await delayMs(retryDelaysMs[attempt]);
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

function lstatWithFsSync(fsSync, targetPath) {
  return lstatSafeNoFollow(targetPath, fsSync, { bigint: true });
}

async function prepareAtomicCopyDestinationAsync(dstPath, fsPromises) {
  const dStat = await lstatSafeAsync(fsPromises, dstPath);
  if (!dStat) return;
  if (dStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  if (dStat.isDirectory()) {
    await fsPromises.rm(dstPath, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
    return;
  }
  if (!dStat.isFile()) throw new Error('ERR_NON_REGULAR_TARGET_NOT_ALLOWED');
  if (statNlinkExceedsOne(dStat)) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
  if (typeof fsPromises.chmod === 'function') {
    try {
      await fsPromises.chmod(dstPath, 0o600);
    } catch (chmodErr) {
      if (chmodErr && chmodErr.code !== 'ENOENT' && chmodErr.code !== 'EPERM' && chmodErr.code !== 'ENOTSUP') {
        process.stderr.write(`[github-addon-installer] chmod before replace warning: ${toSafeClosedErrorCode(chmodErr, 'ERR_CHMOD_FAILED')}\n`);
      }
    }
  }
}

async function copyRegularFileNoHardlinkAtomicAsync(srcPath, dstPath, { fsPromises = fs.promises, fsSync = fs, maxBytes = 64 * 1024 * 1024 } = {}) {
  const sStat = await lstatSafeAsync(fsPromises, srcPath);
  if (!sStat || sStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  if (!sStat.isFile()) throw new Error('ERR_NON_REGULAR_SOURCE_NOT_ALLOWED');
  if (statNlinkExceedsOne(sStat)) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
  await prepareAtomicCopyDestinationAsync(dstPath, fsPromises);

  const readRes =
    fsSync === fs
      ? await readFileBoundedNoFollowAsync(srcPath, { maxBytes, fsPromises })
      : readFileBoundedNoFollowSync(srcPath, { maxBytes, fsImpl: fsSync });
  if (!readRes.ok) {
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.HARDLINK) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
    if (readRes.kind === BOUNDED_READ_FAILURE_KINDS.SYMLINK) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    throw new Error(`ERR_INSTALL_COPY_READ_FAILED:${readRes.kind || 'UNKNOWN'}`);
  }
  const tmpName = `.${path.basename(dstPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(path.dirname(dstPath), tmpName);
  try {
    if (fsSync === fs) {
      await fsPromises.writeFile(tmpPath, readRes.buffer, { mode: 0o600, flag: 'wx' });
    } else {
      fsSync.writeFileSync(tmpPath, readRes.buffer, { mode: 0o600, flag: 'wx' });
    }
    await renameWithTransientRetryAsync(tmpPath, dstPath, { fsImpl: fsSync });
  } finally {
    await unlinkTempNoFollowSafeAsync(tmpPath, fsSync);
  }
}

async function copyDirectoryContentsNoSymlinkAsync(srcDir, dstDir, { fsPromises = fs.promises, fsSync = fs, skipNames = null } = {}) {
  const existingDst = await lstatSafeAsync(fsPromises, dstDir);
  if (existingDst) {
    if (existingDst.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    if (!existingDst.isDirectory()) {
      if (statNlinkExceedsOne(existingDst)) throw new Error('ERR_HARDLINK_NOT_ALLOWED');
      await unlinkEntryWithRetries(fsPromises, dstDir, existingDst, [25, 50, 100]);
    }
  }
  await fsPromises.mkdir(dstDir, { recursive: true });
  const entries = await fsPromises.readdir(srcDir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    if (skipNames && skipNames.has(ent.name)) continue;
    const sPath = path.join(srcDir, ent.name);
    const dPath = path.join(dstDir, ent.name);
    const sStat = await lstatSafeAsync(fsPromises, sPath);
    if (!sStat || sStat.isSymbolicLink()) continue;
    if (sStat.isFile() && statNlinkExceedsOne(sStat)) {
      throw new Error('ERR_HARDLINK_NOT_ALLOWED');
    }
    const dStat = await lstatSafeAsync(fsPromises, dPath);
    if (dStat && dStat.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
    if (dStat && dStat.isFile() && statNlinkExceedsOne(dStat)) {
      throw new Error('ERR_HARDLINK_NOT_ALLOWED');
    }
    if (sStat.isDirectory()) {
      await copyDirectoryContentsNoSymlinkAsync(sPath, dPath, { fsPromises, fsSync, skipNames: null });
    } else if (sStat.isFile()) {
      await copyRegularFileNoHardlinkAtomicAsync(sPath, dPath, { fsPromises, fsSync });
    }
  }
}

async function copyDataSubtreeToStageAsync(targetPluginDir, stageDir, { fsPromises = fs.promises, fsSync = fs } = {}) {
  const oldDataPath = path.join(targetPluginDir, 'data');
  const oldDataStat = await lstatSafeAsync(fsPromises, oldDataPath);
  if (!oldDataStat) return;
  if (oldDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  if (oldDataStat.isFile() && statNlinkExceedsOne(oldDataStat)) {
    throw new Error('ERR_HARDLINK_NOT_ALLOWED');
  }
  const stageDataPath = path.join(stageDir, 'data');
  const stageDataStat = await lstatSafeAsync(fsPromises, stageDataPath);
  if (stageDataStat) {
    if (stageDataStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    if (stageDataStat.isFile() && statNlinkExceedsOne(stageDataStat)) {
      throw new Error('ERR_HARDLINK_NOT_ALLOWED');
    }
    await fsPromises.rm(stageDataPath, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
  if (oldDataStat.isDirectory()) {
    await copyDirectoryContentsNoSymlinkAsync(oldDataPath, stageDataPath, { fsPromises, fsSync });
  } else if (oldDataStat.isFile()) {
    await copyRegularFileNoHardlinkAtomicAsync(oldDataPath, stageDataPath, { fsPromises, fsSync });
  }
}

async function pruneStaleEntriesNoSymlink(stagedDir, targetDir, { fsPromises = fs.promises, fsSync = fs, skipNames = null } = {}) {
  const stagedNames = new Set(await fsPromises.readdir(stagedDir));
  const targetEntries = await fsPromises.readdir(targetDir);
  for (let i = 0; i < targetEntries.length; i += 1) {
    const name = targetEntries[i];
    if (skipNames && skipNames.has(name)) continue;
    const tPath = path.join(targetDir, name);
    const tStat = await lstatSafeAsync(fsPromises, tPath);
    if (!tStat) continue;
    if (tStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    if (!stagedNames.has(name)) {
      await removePathWithRetries(tPath, { fsPromises });
      continue;
    }
    const sPath = path.join(stagedDir, name);
    const sStat = await lstatSafeAsync(fsPromises, sPath);
    if (sStat && sStat.isDirectory() && tStat.isDirectory()) {
      await pruneStaleEntriesNoSymlink(sPath, tPath, { fsPromises, fsSync, skipNames: null });
    }
  }
}

/**
 * Synchronizes in place preserving data.
 *
 * @param {string} stagedDir
 * @param {string} targetPluginDir
 * @param {{ fsPromises?: unknown, fsSync?: unknown }} [options]
 * @returns {Promise<void>}
 */
async function syncInPlacePreservingData(stagedDir, targetPluginDir, { fsPromises = fs.promises, fsSync = fs } = {}) {
  const existingDataStat = await lstatSafeAsync(fsPromises, path.join(targetPluginDir, 'data'));
  if (existingDataStat && existingDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  // Copy new files before pruning stale entries so an interrupted prune cannot leave the plugin empty.
  await copyDirectoryContentsNoSymlinkAsync(stagedDir, targetPluginDir, {
    fsPromises,
    fsSync,
    skipNames: existingDataStat ? new Set(['data']) : null,
  });
  await pruneStaleEntriesNoSymlink(stagedDir, targetPluginDir, {
    fsPromises,
    fsSync,
    skipNames: new Set(['data']),
  });
}

async function neutralizeBackupManifests(backupDir, fsPromises = fs.promises, onError = null) {
  const manifestCandidates = [...MANIFEST_DISCOVERY_ORDER, 'plugin.json'];
  for (let i = 0; i < manifestCandidates.length; i += 1) {
    const full = path.join(backupDir, manifestCandidates[i]);
    try {
      const st = await lstatSafeAsync(fsPromises, full);
      if (st && st.isFile() && !st.isSymbolicLink()) {
        await unlinkEntryWithRetries(fsPromises, full, st, [25, 50]);
      }
    } catch (neutralizeErr) {
      if ((!neutralizeErr || neutralizeErr.code !== 'ENOENT') && typeof onError === 'function') {
        onError(neutralizeErr);
      }
    }
  }
}

/**
 * Sweeps and cleans up stale plugin temp dirs.
 *
 * @param {string} parentDir
 * @param {string} baseName
 * @param {Record<string, unknown>} [options]
 * @returns {Promise<void>}
 */
async function sweepStalePluginTempDirs(parentDir, baseName, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const fsPromises = opts.fsPromises || fs.promises;
  const lockHeld = Boolean(opts.lockHeld);
  const staleAgeMs = Number.isFinite(Number(opts.staleAgeMs)) ? Number(opts.staleAgeMs) : DEFAULT_TEMP_DIR_STALE_AGE_MS;
  const isPidAliveFn = typeof opts.isPidAliveFn === 'function' ? opts.isPidAliveFn : isPidAlive;
  const nowFn = typeof opts.nowFn === 'function' ? opts.nowFn : Date.now;
  const onError = typeof opts.recordDiag === 'function' ? opts.recordDiag : null;

  const resolvedParent = path.resolve(parentDir);
  const stagePrefix = `.${baseName}${STAGE_TEMP_MARKER}`;
  const backupPrefix = `.${baseName}${BACKUP_TEMP_MARKER}`;
  let siblings;
  try {
    siblings = await fsPromises.readdir(resolvedParent);
  } catch (_readErr) {
    return;
  }
  for (let i = 0; i < siblings.length; i += 1) {
    const name = siblings[i];
    let prefix = null;
    if (name.startsWith(stagePrefix)) prefix = stagePrefix;
    else if (name.startsWith(backupPrefix)) prefix = backupPrefix;
    if (!prefix) continue;

    const fullPath = path.join(resolvedParent, name);
    if (activeSyncTempPaths.has(fullPath)) continue;
    try {
      const st = await lstatSafeAsync(fsPromises, fullPath);
      if (!st) continue;
      const suffix = name.slice(prefix.length);
      const pidMatch = /^(\d+)\./.exec(suffix);
      if (pidMatch) {
        const ownerPid = Number(pidMatch[1]);
        if (ownerPid > 0 && isPidAliveFn(ownerPid)) continue;
      } else {
        const ageMs = Math.max(0, nowFn() - (Number(st.mtimeMs) || 0));
        if (!lockHeld && ageMs < staleAgeMs) continue;
      }
      await removePathWithRetries(fullPath, {
        fsPromises,
        maxRetries: 3,
        retryDelayMs: 30,
        bottomUpDelaysMs: [25, 50],
      });
    } catch (sweepErr) {
      if ((!sweepErr || sweepErr.code !== 'ENOENT') && onError) {
        onError('WARN', 'PLUGIN_TEMP_SWEEP_ERR', sweepErr && sweepErr.code ? String(sweepErr.code) : 'ERR_TEMP_SWEEP_FAILED');
      }
    }
  }
}

function normalizeComparableDirPath(dirPath) {
  const resolved = path.resolve(dirPath);
  return isFilesystemCaseInsensitiveAtPath(resolved) ? resolved.toLowerCase() : resolved;
}

function isSharedOsTempRoot(dirPath, fsSync = fs) {
  const normCandidate = normalizeComparableDirPath(dirPath);
  const rawTmp = os.tmpdir();
  if (normCandidate === normalizeComparableDirPath(rawTmp)) return true;
  try {
    const realpathFn = fsSync && typeof fsSync.realpathSync === 'function' ? fsSync.realpathSync : fs.realpathSync;
    return normCandidate === normalizeComparableDirPath(realpathFn(rawTmp));
  } catch (_err) {
    return false;
  }
}

function ensureSafeSyncWorkDir(candidateDir, fsSync) {
  if (isUnsafePlatformPath(candidateDir) || hasUnsafeAncestorDirectory(candidateDir, { fsImpl: fsSync })) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const preStat = lstatWithFsSync(fsSync, candidateDir);
  if (preStat && (preStat.isSymbolicLink() || !preStat.isDirectory())) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  fsSync.mkdirSync(candidateDir, { recursive: true, mode: 0o700 });
  const postStat = lstatWithFsSync(fsSync, candidateDir);
  if (
    !postStat ||
    postStat.isSymbolicLink() ||
    !postStat.isDirectory() ||
    hasUnsafeAncestorDirectory(candidateDir, { fsImpl: fsSync })
  ) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  return postStat;
}

function toDeviceBigInt(st) {
  if (!st || st.dev === undefined || st.dev === null) return null;
  if (typeof st.dev === 'bigint') return st.dev === 0n ? null : st.dev;
  if (typeof st.dev === 'number' && Number.isFinite(st.dev) && st.dev !== 0) return BigInt(Math.trunc(st.dev));
  return null;
}

function isSameFilesystemDevice(statA, statB) {
  const devA = toDeviceBigInt(statA);
  const devB = toDeviceBigInt(statB);
  if (devA === null || devB === null) return true;
  return devA === devB;
}

/**
 * Resolves plugin sync temp root.
 *
 * @param {string} parentDir
 * @param {{ fsSync?: typeof fs, tempRootDir?: string | null }} [options]
 * @returns {string}
 */
function resolvePluginSyncTempRoot(parentDir, { fsSync = fs, tempRootDir = null } = {}) {
  if (isUnsafePlatformPath(parentDir)) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const resolvedParent = path.resolve(parentDir);
  if (typeof tempRootDir === 'string' && tempRootDir.trim()) {
    if (isUnsafePlatformPath(tempRootDir)) {
      throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
    }
    const explicitRoot = path.resolve(tempRootDir.trim());
    ensureSafeSyncWorkDir(explicitRoot, fsSync);
    return explicitRoot;
  }
  const grandParent = path.dirname(resolvedParent);
  if (!grandParent || grandParent === resolvedParent || isSharedOsTempRoot(grandParent, fsSync)) {
    return resolvedParent;
  }
  const candidateRoot = path.join(grandParent, PLUGIN_SYNC_WORK_DIR);
  let workStat;
  try {
    workStat = ensureSafeSyncWorkDir(candidateRoot, fsSync);
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS')) {
      return resolvedParent;
    }
    throw err;
  }
  const parentStat = lstatWithFsSync(fsSync, resolvedParent);
  if (!isSameFilesystemDevice(parentStat, workStat)) {
    if (typeof fsSync.rmdirSync === 'function') {
      try {
        fsSync.rmdirSync(candidateRoot);
      } catch (rmErr) {
        if (rmErr && rmErr.code !== 'ENOENT' && rmErr.code !== 'ENOTEMPTY') {
          process.stderr.write(`[github-addon-installer] work root cleanup warning: ${toSafeClosedErrorCode(rmErr, 'ERR_RMDIR_FAILED')}\n`);
        }
      }
    }
    return resolvedParent;
  }
  return candidateRoot;
}

function cleanupEmptySyncTempRoot(tempRootDir, parentDir, fsSync) {
  if (!tempRootDir || tempRootDir === parentDir || typeof fsSync.rmdirSync !== 'function') return;
  try {
    fsSync.rmdirSync(tempRootDir);
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT' && rmErr.code !== 'ENOTEMPTY') {
      process.stderr.write(`[github-addon-installer] staging root cleanup warning: ${toSafeClosedErrorCode(rmErr, 'ERR_RMDIR_FAILED')}\n`);
    }
  }
}

async function normalizeComparableDirPathAsync(dirPath, fsSync = fs) {
  const resolved = path.resolve(dirPath);
  return (await isFilesystemCaseInsensitiveAtPathAsync(resolved, fsSync)) ? resolved.toLowerCase() : resolved;
}

async function isSharedOsTempRootAsync(dirPath, fsPromises = fs.promises, fsSync = fs) {
  const normCandidate = await normalizeComparableDirPathAsync(dirPath, fsSync);
  const rawTmp = os.tmpdir();
  if (normCandidate === (await normalizeComparableDirPathAsync(rawTmp, fsSync))) return true;
  try {
    return normCandidate === (await normalizeComparableDirPathAsync(await fsPromises.realpath(rawTmp), fsSync));
  } catch (_err) {
    return false;
  }
}

async function ensureSafeSyncWorkDirAsync(candidateDir, fsPromises = fs.promises) {
  if (isUnsafePlatformPath(candidateDir) || (await hasUnsafeAncestorDirectoryAsync(candidateDir, { fsPromises }))) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const preStat = await lstatSafeNoFollowAsync(candidateDir, fsPromises, { bigint: true });
  if (preStat && (preStat.isSymbolicLink() || !preStat.isDirectory())) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  await fsPromises.mkdir(candidateDir, { recursive: true, mode: 0o700 });
  const postStat = await lstatSafeNoFollowAsync(candidateDir, fsPromises, { bigint: true });
  if (
    !postStat ||
    postStat.isSymbolicLink() ||
    !postStat.isDirectory() ||
    (await hasUnsafeAncestorDirectoryAsync(candidateDir, { fsPromises }))
  ) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  return postStat;
}

async function resolvePluginSyncTempRootAsync(parentDir, { fsPromises = fs.promises, fsSync = fs, tempRootDir = null } = {}) {
  if (fsSync !== fs) {
    return resolvePluginSyncTempRoot(parentDir, { fsSync, tempRootDir });
  }
  if (isUnsafePlatformPath(parentDir)) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const resolvedParent = path.resolve(parentDir);
  if (typeof tempRootDir === 'string' && tempRootDir.trim()) {
    if (isUnsafePlatformPath(tempRootDir)) {
      throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
    }
    const explicitRoot = path.resolve(tempRootDir.trim());
    await ensureSafeSyncWorkDirAsync(explicitRoot, fsPromises);
    return explicitRoot;
  }
  const grandParent = path.dirname(resolvedParent);
  if (!grandParent || grandParent === resolvedParent || (await isSharedOsTempRootAsync(grandParent, fsPromises, fsSync))) {
    return resolvedParent;
  }
  const candidateRoot = path.join(grandParent, PLUGIN_SYNC_WORK_DIR);
  let workStat;
  try {
    workStat = await ensureSafeSyncWorkDirAsync(candidateRoot, fsPromises);
  } catch (err) {
    if (err && (err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'EROFS')) {
      return resolvedParent;
    }
    throw err;
  }
  const parentStat = await lstatSafeNoFollowAsync(resolvedParent, fsPromises, { bigint: true });
  if (!isSameFilesystemDevice(parentStat, workStat)) {
    try {
      await fsPromises.rmdir(candidateRoot);
    } catch (rmErr) {
      if (rmErr && rmErr.code !== 'ENOENT' && rmErr.code !== 'ENOTEMPTY') {
        process.stderr.write(`[github-addon-installer] work root cleanup warning: ${toSafeClosedErrorCode(rmErr, 'ERR_RMDIR_FAILED')}\n`);
      }
    }
    return resolvedParent;
  }
  return candidateRoot;
}

async function cleanupEmptySyncTempRootAsync(tempRootDir, parentDir, { fsPromises = fs.promises, fsSync = fs } = {}) {
  if (!tempRootDir || tempRootDir === parentDir) return;
  if (fsSync !== fs) {
    cleanupEmptySyncTempRoot(tempRootDir, parentDir, fsSync);
    return;
  }
  try {
    await fsPromises.rmdir(tempRootDir);
  } catch (rmErr) {
    if (rmErr && rmErr.code !== 'ENOENT' && rmErr.code !== 'ENOTEMPTY') {
      process.stderr.write(`[github-addon-installer] staging root cleanup warning: ${toSafeClosedErrorCode(rmErr, 'ERR_RMDIR_FAILED')}\n`);
    }
  }
}

async function assertValidSyncPluginTargetAsync(stagedDir, targetPluginDir, { fsPromises = fs.promises, fsSync = fs } = {}) {
  if (fsSync !== fs) {
    return assertValidSyncPluginTarget(stagedDir, targetPluginDir, fsSync);
  }
  if (
    isUnsafePlatformPath(stagedDir) ||
    isUnsafePlatformPath(targetPluginDir) ||
    (await hasUnsafeAncestorDirectoryAsync(targetPluginDir, { fsPromises }))
  ) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const existingTargetStat = await lstatSafeNoFollowAsync(targetPluginDir, fsPromises, { bigint: true });
  if (!existingTargetStat) return null;
  if (existingTargetStat.isSymbolicLink() || !existingTargetStat.isDirectory()) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const existingDataStat = await lstatSafeNoFollowAsync(path.join(targetPluginDir, 'data'), fsPromises, { bigint: true });
  if (existingDataStat && existingDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  return existingTargetStat;
}

async function tryRemovePathQuietly(targetPath, fsPromises, onError = null) {
  try {
    await removePathWithRetries(targetPath, { fsPromises });
  } catch (cleanupErr) {
    if ((!cleanupErr || cleanupErr.code !== 'ENOENT') && typeof onError === 'function') {
      onError(cleanupErr);
    }
  }
}

async function tryRenamePathQuietly(srcPath, dstPath, fsPromises, onError = null) {
  try {
    await renamePathWithRetries(srcPath, dstPath, { fsPromises });
  } catch (rollbackErr) {
    if (typeof onError === 'function') {
      onError(rollbackErr);
    }
  }
}

function assertValidSyncPluginTarget(stagedDir, targetPluginDir, fsSync) {
  if (
    isUnsafePlatformPath(stagedDir) ||
    isUnsafePlatformPath(targetPluginDir) ||
    hasUnsafeAncestorDirectory(targetPluginDir, { fsImpl: fsSync })
  ) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const existingTargetStat = lstatWithFsSync(fsSync, targetPluginDir);
  if (!existingTargetStat) return null;
  if (existingTargetStat.isSymbolicLink() || !existingTargetStat.isDirectory()) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const existingDataStat = lstatWithFsSync(fsSync, path.join(targetPluginDir, 'data'));
  if (existingDataStat && existingDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  return existingTargetStat;
}

async function executeFreshPluginSync(stagedDir, stageDir, targetPluginDir, { fsPromises, fsSync, recordDiag = null }) {
  try {
    await copyDirectoryContentsNoSymlinkAsync(stagedDir, stageDir, { fsPromises, fsSync });
    await renamePathWithRetries(stageDir, targetPluginDir, { fsPromises });
    return { mode: 'fresh-atomic', backupCleaned: true };
  } catch (err) {
    await tryRemovePathQuietly(stageDir, fsPromises, (cleanupErr) => {
      const code = toSafeClosedErrorCode(cleanupErr, 'ERR_STAGE_CLEANUP_FAILED');
      if (typeof recordDiag === 'function') recordDiag('warn', 'PLUGIN_SYNC_CLEANUP_ERR', code);
    });
    throw err;
  }
}

async function executeExistingPluginSync(
  stagedDir,
  targetPluginDir,
  stageDir,
  backupDir,
  { fsPromises, fsSync, recordDiag = null, deferBackupCleanup = false }
) {
  const logCleanupErr = (tag) => (cleanupErr) => {
    const code = toSafeClosedErrorCode(cleanupErr, 'ERR_CLEANUP_FAILED');
    if (typeof recordDiag === 'function') recordDiag('warn', tag, code);
    else process.stderr.write(`[github-addon-installer] ${tag}: ${code}\n`);
  };
  try {
    await copyDirectoryContentsNoSymlinkAsync(stagedDir, stageDir, { fsPromises, fsSync });
  } catch (copyErr) {
    await tryRemovePathQuietly(stageDir, fsPromises, logCleanupErr('PLUGIN_SYNC_CLEANUP_ERR'));
    throw copyErr;
  }

  try {
    await copyDataSubtreeToStageAsync(targetPluginDir, stageDir, { fsPromises, fsSync });
    await renamePathWithRetries(targetPluginDir, backupDir, { fsPromises, retryDelaysMs: [40, 80, 120, 200] });
  } catch (err) {
    await tryRemovePathQuietly(stageDir, fsPromises, logCleanupErr('PLUGIN_SYNC_CLEANUP_ERR'));
    if (isTransientFsLockError(err)) {
      await syncInPlacePreservingData(stagedDir, targetPluginDir, { fsPromises, fsSync });
      return { mode: 'in-place-fallback', backupCleaned: true };
    }
    throw err;
  }

  try {
    await renamePathWithRetries(stageDir, targetPluginDir, { fsPromises });
  } catch (swapErr) {
    let rollbackErr = null;
    await tryRenamePathQuietly(backupDir, targetPluginDir, fsPromises, (rbErr) => {
      rollbackErr = rbErr;
      logCleanupErr('PLUGIN_SYNC_ROLLBACK_ERR')(rbErr);
    });
    await tryRemovePathQuietly(stageDir, fsPromises, logCleanupErr('PLUGIN_SYNC_CLEANUP_ERR'));
    if (rollbackErr) {
      const rbCode = toSafeClosedErrorCode(rollbackErr, 'ERR_PLUGIN_ROLLBACK_FAILED');
      swapErr.rollbackFailed = true;
      swapErr.rollbackErrorCode = rbCode;
    }
    throw swapErr;
  }

  if (deferBackupCleanup) {
    let finalized = false;
    const finalize = async () => {
      if (finalized) return { backupCleaned: true };
      finalized = true;
      let backupCleaned = true;
      try {
        await removePathWithRetries(backupDir, { fsPromises });
      } catch (backupErr) {
        backupCleaned = false;
        logCleanupErr('PLUGIN_SYNC_BACKUP_CLEANUP_ERR')(backupErr);
        try {
          await neutralizeBackupManifests(backupDir, fsPromises, logCleanupErr('PLUGIN_SYNC_NEUTRALIZE_ERR'));
        } catch (neutErr) {
          logCleanupErr('PLUGIN_SYNC_NEUTRALIZE_ERR')(neutErr);
        }
      }
      if (backupCleaned) {
        await cleanupEmptySyncTempRootAsync(path.dirname(backupDir), path.dirname(targetPluginDir), { fsPromises, fsSync });
      }
      return { backupCleaned };
    };
    const rollback = async () => {
      if (finalized) return { ok: false, rollbackErrorCode: 'ERR_PLUGIN_ROLLBACK_ALREADY_FINALIZED' };
      finalized = true;
      const failedTmp = `${stageDir}.failed`;
      try {
        await renamePathWithRetries(targetPluginDir, failedTmp, { fsPromises });
      } catch (moveErr) {
        const rbCode = toSafeClosedErrorCode(moveErr, 'ERR_PLUGIN_ROLLBACK_FAILED');
        logCleanupErr('PLUGIN_SYNC_ROLLBACK_ERR')(moveErr);
        return { ok: false, rollbackErrorCode: rbCode };
      }
      try {
        await renamePathWithRetries(backupDir, targetPluginDir, { fsPromises });
      } catch (restoreErr) {
        const rbCode = toSafeClosedErrorCode(restoreErr, 'ERR_PLUGIN_ROLLBACK_FAILED');
        logCleanupErr('PLUGIN_SYNC_ROLLBACK_ERR')(restoreErr);
        return { ok: false, rollbackErrorCode: rbCode };
      }
      await tryRemovePathQuietly(failedTmp, fsPromises, logCleanupErr('PLUGIN_SYNC_CLEANUP_ERR'));
      await cleanupEmptySyncTempRootAsync(path.dirname(backupDir), path.dirname(targetPluginDir), { fsPromises, fsSync });
      return { ok: true, rollbackErrorCode: null };
    };
    return { mode: 'atomic-swap', backupCleaned: false, backupDir, finalize, rollback };
  }

  let backupCleaned = true;
  try {
    await removePathWithRetries(backupDir, { fsPromises });
  } catch (backupErr) {
    backupCleaned = false;
    logCleanupErr('PLUGIN_SYNC_BACKUP_CLEANUP_ERR')(backupErr);
    try {
      await neutralizeBackupManifests(backupDir, fsPromises, logCleanupErr('PLUGIN_SYNC_NEUTRALIZE_ERR'));
    } catch (neutErr) {
      logCleanupErr('PLUGIN_SYNC_NEUTRALIZE_ERR')(neutErr);
    }
  }
  return { mode: 'atomic-swap', backupCleaned };
}

/**
 * Synchronizes plugin directory preserving data.
 *
 * @param {string} stagedDir
 * @param {string} targetPluginDir
 * @param {Record<string, unknown>} [opts]
 * @returns {Promise<Record<string, unknown>>}
 */
async function syncPluginDirectoryPreservingData(stagedDir, targetPluginDir, opts = {}) {
  const fsPromises = opts.fsPromises || fs.promises;
  const fsSync = opts.fsSync || fs;
  const existingTargetStat = await assertValidSyncPluginTargetAsync(stagedDir, targetPluginDir, { fsPromises, fsSync });

  const parentDir = path.dirname(path.resolve(targetPluginDir));
  const baseName = path.basename(path.resolve(targetPluginDir));
  if (fsSync === fs) {
    await fsPromises.mkdir(parentDir, { recursive: true });
    if (await hasUnsafeAncestorDirectoryAsync(targetPluginDir, { fsPromises })) {
      throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
    }
  } else {
    fsSync.mkdirSync(parentDir, { recursive: true });
    if (hasUnsafeAncestorDirectory(targetPluginDir, { fsImpl: fsSync })) {
      throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
    }
  }
  const lockHandle = opts.lockHeld ? null : await acquirePluginSyncLockAsync(parentDir, baseName, { fsPromises, fsSync });
  let tempRootDir = parentDir;
  let stageDir = null;
  let backupDir = null;

  try {
    tempRootDir = await resolvePluginSyncTempRootAsync(parentDir, { fsPromises, fsSync, tempRootDir: opts.tempRootDir });
    const token = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    stageDir = path.join(tempRootDir, `.${baseName}${STAGE_TEMP_MARKER}${token}`);
    backupDir = path.join(tempRootDir, `.${baseName}${BACKUP_TEMP_MARKER}${token}`);
    activeSyncTempPaths.add(stageDir);
    activeSyncTempPaths.add(backupDir);

    await sweepStalePluginTempDirs(parentDir, baseName, { fsPromises, lockHeld: true });
    if (tempRootDir !== parentDir) {
      await sweepStalePluginTempDirs(tempRootDir, baseName, { fsPromises, lockHeld: true });
    }

    const recordDiag = typeof opts.recordDiag === 'function' ? opts.recordDiag : null;
    if (!existingTargetStat) {
      return await executeFreshPluginSync(stagedDir, stageDir, targetPluginDir, { fsPromises, fsSync, recordDiag });
    }
    return await executeExistingPluginSync(stagedDir, targetPluginDir, stageDir, backupDir, {
      fsPromises,
      fsSync,
      recordDiag,
      deferBackupCleanup: Boolean(opts.deferBackupCleanup),
    });
  } finally {
    if (stageDir) activeSyncTempPaths.delete(stageDir);
    if (backupDir) activeSyncTempPaths.delete(backupDir);
    await cleanupEmptySyncTempRootAsync(tempRootDir, parentDir, { fsPromises, fsSync });
    await releasePluginSyncLockAsync(lockHandle);
  }
}

/**
 * Writes atomic utf8 file.
 *
 * @param {string} filePath
 * @param {unknown} content
 * @param {Record<string, unknown>} [opts]
 * @returns {void}
 */
function writeAtomicUtf8File(filePath, content, opts = {}) {
  const fsSync = (opts && opts.fsSync) || fs;
  writeAtomicUtf8FileSafe(filePath, content, {
    fsImpl: fsSync,
    tmpPrefix: 'gh-manifest',
    errCodeSymlink: 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK',
    retryCount: 4,
    throwOnError: true,
  });
}

/**
 * Creates HTTPS JSON/buffer fetchers pinned to allowed GitHub API/release hosts with redirect validation.
 *
 * @param {{ httpsModule?: object | null, lookupFn?: Function | null, hostVersion?: string, fetchJson?: Function | null, fetchBuffer?: Function | null }} [options]
 * @returns {{ activeHttps: object, fetchJsonFn: Function, fetchBufferFn: Function }}
 */
function createGitHubFetchers({ httpsModule = null, lookupFn = null, hostVersion = HOST_VERSION, fetchJson = null, fetchBuffer = null } = {}) {
  const activeHttps = httpsModule || https;
  const fetchJsonFn =
    typeof fetchJson === 'function'
      ? fetchJson
      : async (url) => {
          const r = await requestGitHubUrl(url, {
            httpsModule: activeHttps,
            lookupFn,
            hostVersion,
            accept: 'application/vnd.github+json',
            maxBytes: 2 * 1024 * 1024,
          });
          if (!r.ok || !r.buffer) return { ok: false, status: r.status, reason: r.reason, data: null, diagnostic: r.diagnostic };
          try {
            return { ok: true, status: r.status, reason: null, data: parseSafeJson(r.buffer.toString('utf8')) };
          } catch (_err) {
            return {
              ok: false,
              status: r.status,
              reason: 'ERR_GITHUB_INVALID_JSON',
              data: null,
              diagnostic: normalizeHostDiagnostic({ code: 'ERR_GITHUB_INVALID_JSON' }),
            };
          }
        };

  const fetchBufferFn =
    typeof fetchBuffer === 'function'
      ? fetchBuffer
      : async (url) =>
          requestGitHubUrl(url, {
            httpsModule: activeHttps,
            lookupFn,
            hostVersion,
            accept: 'application/octet-stream',
            maxBytes: DEFAULT_MAX_DOWNLOAD_BYTES,
          });

  return { activeHttps, fetchJsonFn, fetchBufferFn };
}

function findMatchingArchiveAsset(parsed, releaseAssets, tagName, preferredAssetName = null) {
  const list = Array.isArray(releaseAssets) ? releaseAssets : [];
  if (preferredAssetName) {
    const exact = list.find(
      (a) => a && a.name === preferredAssetName && typeof a.browser_download_url === 'string' && a.name.endsWith('.tar.gz')
    );
    if (exact) return exact;
  }
  const cleanTag = String(tagName || '');
  const preferredNames = [
    `${parsed.repo}-${cleanTag}.tar.gz`,
    `${parsed.repo}.tar.gz`,
    `${parsed.repo}-${cleanTag.replace(/^v/i, '')}.tar.gz`,
  ];
  for (let i = 0; i < preferredNames.length; i += 1) {
    const hit = list.find(
      (a) => a && a.name === preferredNames[i] && typeof a.browser_download_url === 'string'
    );
    if (hit) return hit;
  }
  return null;
}

async function resolveGitHubSourceRefAndAssets(parsed, { fetchJsonFn, policy = {} }) {
  const requireRelease = policy.requireImmutableRelease !== false && !policy.allowUnverifiedBranchTarball;

  if (parsed.ref) {
    const tagApiUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/releases/tags/${encodeURIComponent(parsed.ref)}`;
    const tagRes = await fetchJsonFn(tagApiUrl);
    if (tagRes && tagRes.ok && tagRes.data) {
      const metaCheck = verifyGitHubReleaseMetadata(tagRes.data, policy);
      if (!metaCheck.ok) {
        return { ok: false, reason: metaCheck.reason };
      }
      return {
        ok: true,
        ref: metaCheck.tagName,
        isRelease: true,
        releaseData: tagRes.data,
        releaseUrl: metaCheck.releaseUrl,
        publishedAt: metaCheck.publishedAt,
        releaseAssets: metaCheck.assets,
      };
    }
    if (requireRelease) {
      if (tagRes && !tagRes.ok && tagRes.status && tagRes.status !== 404) {
        return { ok: false, reason: tagRes.reason || 'ERR_GITHUB_API_FAILED' };
      }
      return { ok: false, reason: 'ERR_UNTRUSTED_NO_RELEASE' };
    }
    return { ok: true, ref: parsed.ref, isRelease: false, releaseData: null, releaseUrl: null, publishedAt: null, releaseAssets: [] };
  }

  const latestUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}/releases/latest`;
  const latestRes = await fetchJsonFn(latestUrl);
  if (latestRes && latestRes.ok && latestRes.data) {
    const metaCheck = verifyGitHubReleaseMetadata(latestRes.data, policy);
    if (!metaCheck.ok) {
      return { ok: false, reason: metaCheck.reason };
    }
    return {
      ok: true,
      ref: metaCheck.tagName,
      isRelease: true,
      releaseData: latestRes.data,
      releaseUrl: metaCheck.releaseUrl,
      publishedAt: metaCheck.publishedAt,
      releaseAssets: metaCheck.assets,
    };
  }
  if (latestRes && !latestRes.ok && latestRes.status && latestRes.status !== 404) {
    return { ok: false, reason: latestRes.reason || 'ERR_GITHUB_API_FAILED' };
  }
  if (requireRelease) {
    return { ok: false, reason: 'ERR_UNTRUSTED_NO_RELEASE' };
  }

  const repoMetaUrl = `https://api.github.com/repos/${parsed.owner}/${parsed.repo}`;
  const repoRes = await fetchJsonFn(repoMetaUrl);
  if (!repoRes || !repoRes.ok || !repoRes.data) {
    return { ok: false, reason: (repoRes && repoRes.reason) || 'ERR_GITHUB_REPO_NOT_FOUND' };
  }
  const branch = typeof repoRes.data.default_branch === 'string' && repoRes.data.default_branch.trim()
    ? repoRes.data.default_branch.trim()
    : 'main';
  return { ok: true, ref: branch, isRelease: false, releaseData: null, releaseUrl: null, publishedAt: null, releaseAssets: [] };
}

function toNormalizedEntrySet(arr, { lowerCase = false } = {}) {
  const out = new Set();
  if (!Array.isArray(arr)) return out;
  for (let i = 0; i < arr.length; i += 1) {
    const raw = arr[i];
    let val = '';
    if (typeof raw === 'string') val = raw.trim();
    else if (typeof raw === 'number' && Number.isFinite(raw)) val = String(raw);
    if (val) out.add(lowerCase ? val.toLowerCase() : val);
  }
  return out;
}

function collectAddedEntries(prevArr, nextArr, prefix, details, opts = {}) {
  const prev = toNormalizedEntrySet(prevArr, opts);
  const next = toNormalizedEntrySet(nextArr, opts);
  for (const val of next) {
    if (!prev.has(val)) {
      details.push(`${prefix}:${val}`);
    }
  }
}

function collectConfigBridgeExpansions(prevCb, nextCb, details) {
  const prevScopes = new Map();
  if (prevCb && Array.isArray(prevCb.scopes)) {
    for (const s of prevCb.scopes) {
      if (!s || typeof s !== 'object') continue;
      const fallbackScopeId = typeof s.id === 'string' ? s.id : '';
      const scopeKey = typeof s.scopeId === 'string' ? s.scopeId : fallbackScopeId;
      if (!scopeKey) continue;
      const isRw = s.access === ACCESS_MODES.READ_WRITE || s.mode === ACCESS_MODES.READ_WRITE;
      const maxBytes = Number.isInteger(s.maxBytes) ? s.maxBytes : 262144;
      prevScopes.set(scopeKey, { mode: isRw ? ACCESS_MODES.READ_WRITE : ACCESS_MODES.READ_ONLY, maxBytes });
    }
  }
  if (nextCb && Array.isArray(nextCb.scopes)) {
    for (const s of nextCb.scopes) {
      if (!s || typeof s !== 'object') continue;
      const fallbackScopeId = typeof s.id === 'string' ? s.id : '';
      const scopeKey = typeof s.scopeId === 'string' ? s.scopeId : fallbackScopeId;
      if (!scopeKey) continue;
      const prev = prevScopes.get(scopeKey);
      const isRw = s.access === ACCESS_MODES.READ_WRITE || s.mode === ACCESS_MODES.READ_WRITE;
      const nextMaxBytes = Number.isInteger(s.maxBytes) ? s.maxBytes : 262144;
      if (!prev) {
        details.push(`configBridge.scope:${scopeKey}`);
      } else {
        if (prev.mode !== ACCESS_MODES.READ_WRITE && isRw) details.push(`configBridge.scopeRw:${scopeKey}`);
        if (nextMaxBytes > prev.maxBytes) details.push(`configBridge.scopeMaxBytes:${scopeKey}`);
      }
    }
  }
  const prevActions = new Map();
  for (const a of prevCb && Array.isArray(prevCb.actions) ? prevCb.actions : []) {
    if (a && typeof a.id === 'string' && a.id) {
      prevActions.set(a.id, typeof a.scopeId === 'string' ? a.scopeId : '');
    }
  }
  const nextActions = nextCb && Array.isArray(nextCb.actions) ? nextCb.actions : [];
  for (const a of nextActions) {
    if (!a || typeof a.id !== 'string' || !a.id) continue;
    const nextScopeId = typeof a.scopeId === 'string' ? a.scopeId : '';
    if (!prevActions.has(a.id)) {
      details.push(`configBridge.action:${a.id}`);
    } else if (prevActions.get(a.id) !== nextScopeId) {
      details.push(`configBridge.actionScope:${a.id}`);
    }
  }
}

function collectServiceExpansions(curPerms, nextPerms, details) {
  const curSvc = curPerms.services && typeof curPerms.services === 'object' ? curPerms.services : {};
  const nextSvc = nextPerms.services && typeof nextPerms.services === 'object' ? nextPerms.services : {};
  const curProvides = Array.isArray(curSvc.provide) ? curSvc.provide : [];
  const nextProvides = Array.isArray(nextSvc.provide) ? nextSvc.provide : [];
  const prevProvideMap = new Map();
  for (const p of curProvides) {
    if (p && typeof p === 'object' && typeof p.name === 'string' && p.name.trim()) {
      prevProvideMap.set(p.name.trim(), toNormalizedEntrySet(p.allowedCallers));
    }
  }
  for (const p of nextProvides) {
    const pName = p && typeof p === 'object' && typeof p.name === 'string' ? p.name.trim() : '';
    if (!pName) continue;
    if (!prevProvideMap.has(pName)) {
      details.push(`services.provide:${pName}`);
    } else {
      const prevCallers = prevProvideMap.get(pName);
      for (const caller of toNormalizedEntrySet(p.allowedCallers)) {
        if (!prevCallers.has(caller)) details.push(`services.provide.caller:${pName}:${caller}`);
      }
    }
  }
  collectAddedEntries(curSvc.consume, nextSvc.consume, 'services.consume', details);
}

function collectUiAndSlotExpansions(curPerms, nextPerms, cur, next, details) {
  const curUi = curPerms.ui && typeof curPerms.ui === 'object' ? curPerms.ui : {};
  const nextUi = nextPerms.ui && typeof nextPerms.ui === 'object' ? nextPerms.ui : {};
  for (const flag of ['toasts', 'dialogs', 'overlays', 'commands', 'statusItems', 'sectionActions', 'settingsPages', 'canvas']) {
    if (curUi[flag] === false && nextUi[flag] !== false) details.push(`permissions.ui.${flag}`);
  }
  const curSlots = Array.isArray(cur.uiSlots) ? cur.uiSlots : [];
  const nextSlots = Array.isArray(next.uiSlots) ? next.uiSlots : [];
  const prevSlotMap = new Map();
  for (const s of curSlots) {
    if (s && typeof s === 'object' && typeof s.slotId === 'string') {
      prevSlotMap.set(`${s.slot || ''}:${s.slotId}`, s);
    }
  }
  for (const s of nextSlots) {
    if (!s || typeof s !== 'object' || typeof s.slotId !== 'string') continue;
    const key = `${s.slot || ''}:${s.slotId}`;
    const prevSlot = prevSlotMap.get(key);
    if (!prevSlot) {
      details.push(`uiSlots:${key}`);
      if (s.slot === SLOT_KINDS.DOCUMENT_TRANSFORM) details.push('uiSlots.document-transform');
    } else {
      if (prevSlot.shadow !== false && s.shadow === false) details.push(`uiSlots.shadowFalse:${s.slotId}`);
      if (!prevSlot.exclusive && s.exclusive === true) details.push(`uiSlots.exclusive:${s.slotId}`);
      if ((prevSlot.scope || SLOT_SCOPES.ADDON_OWNED) !== (s.scope || SLOT_SCOPES.ADDON_OWNED)) {
        details.push(`uiSlots.scope:${s.slotId}:${s.scope || SLOT_SCOPES.ADDON_OWNED}`);
      }
      if ((prevSlot.anchor || '') !== (s.anchor || '')) {
        details.push(`uiSlots.anchor:${s.slotId}:${s.anchor || ''}`);
      }
    }
  }
  const curIso = cur.isolation && typeof cur.isolation === 'object' ? cur.isolation : {};
  const nextIso = next.isolation && typeof next.isolation === 'object' ? next.isolation : {};
  if (curIso.noTranslate !== false && nextIso.noTranslate === false) details.push('isolation.noTranslate:false');
  if (curIso.respectsNoTranslate !== false && nextIso.respectsNoTranslate === false) details.push('isolation.respectsNoTranslate:false');
  const curIsoNs = typeof curIso.storageNamespace === 'string' ? curIso.storageNamespace.trim() : '';
  const nextIsoNs = typeof nextIso.storageNamespace === 'string' ? nextIso.storageNamespace.trim() : '';
  if (curIsoNs !== nextIsoNs && nextIsoNs) details.push(`isolation.storageNamespace:${nextIsoNs}`);
  const curIpc = typeof curIso.ipcChannelPrefix === 'string' ? curIso.ipcChannelPrefix.trim() : '';
  const nextIpc = typeof nextIso.ipcChannelPrefix === 'string' ? nextIso.ipcChannelPrefix.trim() : '';
  if (curIpc !== nextIpc && (nextIpc || curIpc)) details.push(`isolation.ipcChannelPrefix:${nextIpc}`);
}

function collectBridgeAndSecretsExpansions(curPerms, nextPerms, cur, next, details) {
  const curSb = cur.settingsBridge || null;
  const nextSb = next.settingsBridge || null;
  if (nextSb && nextSb.fileName && (!curSb || curSb.fileName !== nextSb.fileName)) details.push(`settingsBridge:${nextSb.fileName}`);
  if (nextSb && nextSb.rejectSecrets === false && (!curSb || curSb.rejectSecrets !== false)) {
    details.push('settingsBridge.rejectSecrets:false');
  }
  const curSbBytes = curSb && Number.isInteger(curSb.maxBytes) ? curSb.maxBytes : 65536;
  const nextSbBytes = nextSb && Number.isInteger(nextSb.maxBytes) ? nextSb.maxBytes : 65536;
  if (nextSb && nextSbBytes > curSbBytes) details.push('settingsBridge.maxBytes');

  const curCb = cur.configBridge || curPerms.configBridge || null;
  const nextCb = next.configBridge || nextPerms.configBridge || null;
  collectConfigBridgeExpansions(curCb, nextCb, details);

  const curSec = curPerms.secrets || null;
  const nextSec = nextPerms.secrets || null;
  if (!curSec && nextSec && typeof nextSec === 'object' && !Array.isArray(nextSec)) details.push('permissions.secrets');
  if (nextSec && typeof nextSec === 'object') {
    const cs = curSec || {};
    if (nextSec.allowRead === true && cs.allowRead !== true) details.push('secrets.allowRead');
    const cKeys = Number.isInteger(cs.maxKeys) ? cs.maxKeys : 32;
    const nKeys = Number.isInteger(nextSec.maxKeys) ? nextSec.maxKeys : 32;
    if (nKeys > cKeys) details.push('secrets.maxKeys');
    const cBytes = Number.isInteger(cs.maxBytes) ? cs.maxBytes : 32768;
    const nBytes = Number.isInteger(nextSec.maxBytes) ? nextSec.maxBytes : 32768;
    if (nBytes > cBytes) details.push('secrets.maxBytes');
  }
}

function collectRuntimeCapabilityExpansions(curPerms, nextPerms, cur, next, details) {
  const curDom = curPerms.dom && typeof curPerms.dom === 'object' ? curPerms.dom : {};
  const nextDom = nextPerms.dom && typeof nextPerms.dom === 'object' ? nextPerms.dom : {};
  if (!curDom.documentTransform && nextDom.documentTransform === true) details.push('dom.documentTransform');
  collectAddedEntries(curDom.anchors, nextDom.anchors, 'dom.anchors', details);

  const curEv = curPerms.events && typeof curPerms.events === 'object' ? curPerms.events : {};
  const nextEv = nextPerms.events && typeof nextPerms.events === 'object' ? nextPerms.events : {};
  collectAddedEntries(curEv.subscribe, nextEv.subscribe, 'events.subscribe', details);
  collectAddedEntries(curEv.emit, nextEv.emit, 'events.emit', details);

  const curSt = curPerms.storage && typeof curPerms.storage === 'object' ? curPerms.storage : {};
  const nextSt = nextPerms.storage && typeof nextPerms.storage === 'object' ? nextPerms.storage : {};
  const cStBytes = Number.isInteger(curSt.maxBytes) ? curSt.maxBytes : 65536;
  const nStBytes = Number.isInteger(nextSt.maxBytes) ? nextSt.maxBytes : 65536;
  if (nStBytes > cStBytes) details.push('storage.maxBytes');
  const curIso = cur.isolation && typeof cur.isolation === 'object' ? cur.isolation : {};
  const nextIso = next.isolation && typeof next.isolation === 'object' ? next.isolation : {};
  const cNs =
    (typeof curSt.namespace === 'string' && curSt.namespace) ||
    (typeof curIso.storageNamespace === 'string' && curIso.storageNamespace) ||
    cur.pluginId ||
    '';
  const nNs =
    (typeof nextSt.namespace === 'string' && nextSt.namespace) ||
    (typeof nextIso.storageNamespace === 'string' && nextIso.storageNamespace) ||
    next.pluginId ||
    '';
  if (nNs !== cNs) details.push('storage.namespace');
}

/**
 * Detects manifest permission expansion.
 *
 * @param {Record<string, unknown>} currentManifest
 * @param {Record<string, unknown>} nextManifest
 * @returns {Record<string, unknown>}
 */
function detectManifestPermissionExpansion(currentManifest, nextManifest) {
  const cur = currentManifest && typeof currentManifest === 'object' ? currentManifest : {};
  const next = nextManifest && typeof nextManifest === 'object' ? nextManifest : {};
  const curPerms = cur.permissions && typeof cur.permissions === 'object' ? cur.permissions : {};
  const nextPerms = next.permissions && typeof next.permissions === 'object' ? next.permissions : {};
  const details = [];

  if (cur.trustLevel !== TRUST_LEVELS.TRUSTED && next.trustLevel === TRUST_LEVELS.TRUSTED) {
    details.push('trustLevel:trusted');
  }
  const curRenderer = Boolean(cur.entry && cur.entry.rendererBundle && typeof cur.entry.rendererBundle === 'object');
  const nextRenderer = Boolean(next.entry && next.entry.rendererBundle && typeof next.entry.rendererBundle === 'object');
  if (!curRenderer && nextRenderer) details.push('entry.rendererBundle');
  const curMain = cur.entry && typeof cur.entry.mainHookScript === 'string' ? cur.entry.mainHookScript.trim() : '';
  const nextMain = next.entry && typeof next.entry.mainHookScript === 'string' ? next.entry.mainHookScript.trim() : '';
  if (!curMain && nextMain) details.push('entry.mainHookScript');

  collectAddedEntries(cur.capabilities, next.capabilities, 'capability', details);
  const curCompat = cur.compatibility && typeof cur.compatibility === 'object' ? cur.compatibility : {};
  const nextCompat = next.compatibility && typeof next.compatibility === 'object' ? next.compatibility : {};
  const curProfiles = curCompat.hostProfiles || (curCompat.hostProfile ? [curCompat.hostProfile] : []);
  const nextProfiles = nextCompat.hostProfiles || (nextCompat.hostProfile ? [nextCompat.hostProfile] : []);
  collectAddedEntries(curProfiles, nextProfiles, 'hostProfile', details);
  if (Array.isArray(curProfiles) && curProfiles.length > 0 && (!Array.isArray(nextProfiles) || nextProfiles.length === 0)) {
    details.push('compatibility.hostProfiles:unrestricted');
  }
  const ALL_SURFACES = [HOST_SURFACES.DESKTOP, HOST_SURFACES.REMOTE_WEB];
  const curSurfaces = Array.isArray(curCompat.surfaces) && curCompat.surfaces.length > 0 ? curCompat.surfaces : ALL_SURFACES;
  const nextSurfaces = Array.isArray(nextCompat.surfaces) && nextCompat.surfaces.length > 0 ? nextCompat.surfaces : ALL_SURFACES;
  collectAddedEntries(curSurfaces, nextSurfaces, 'compatibility.surfaces', details);
  const curExcl = toNormalizedEntrySet(curCompat.excludeHostProfiles);
  const nextExcl = toNormalizedEntrySet(nextCompat.excludeHostProfiles);
  for (const excluded of curExcl) {
    if (!nextExcl.has(excluded)) details.push(`compatibility.excludeHostProfiles.removed:${excluded}`);
  }

  const curNet = curPerms.net || {};
  const nextNet = nextPerms.net || {};
  if (curNet.userApprovedHttps !== true && nextNet.userApprovedHttps === true) {
    details.push('net.userApprovedHttps');
  }
  collectAddedEntries(curNet.httpsHosts, nextNet.httpsHosts, 'net.httpsHosts', details, { lowerCase: true });
  collectAddedEntries(curNet.localLoopback, nextNet.localLoopback, 'net.localLoopback', details);

  const curUpdate = cur.update && typeof cur.update === 'object' ? cur.update : {};
  const nextUpdate = next.update && typeof next.update === 'object' ? next.update : {};
  const curChannel =
    curUpdate.channel === UPDATE_CHANNELS.PRERELEASE ? UPDATE_CHANNELS.PRERELEASE : UPDATE_CHANNELS.STABLE;
  const nextChannel =
    nextUpdate.channel === UPDATE_CHANNELS.PRERELEASE ? UPDATE_CHANNELS.PRERELEASE : UPDATE_CHANNELS.STABLE;
  if (curChannel !== UPDATE_CHANNELS.PRERELEASE && nextChannel === UPDATE_CHANNELS.PRERELEASE) {
    details.push('update.channel:prerelease');
  }

  collectBridgeAndSecretsExpansions(curPerms, nextPerms, cur, next, details);
  collectServiceExpansions(curPerms, nextPerms, details);
  collectRuntimeCapabilityExpansions(curPerms, nextPerms, cur, next, details);
  collectUiAndSlotExpansions(curPerms, nextPerms, cur, next, details);
  return { expanded: details.length > 0, details };
}

async function validateInstallTargetDirsAsync(addonsDir, pluginsRootDir) {
  if (!addonsDir || !pluginsRootDir) return { ok: false, reason: 'ERR_HOST_PATHS_UNCONFIGURED' };
  if (
    isUnsafePlatformPath(addonsDir) ||
    isUnsafePlatformPath(pluginsRootDir) ||
    (await hasUnsafeAncestorDirectoryAsync(addonsDir)) ||
    (await hasUnsafeAncestorDirectoryAsync(pluginsRootDir))
  ) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }
  const preRootStat = await lstatSafeNoFollowAsync(pluginsRootDir, fs.promises, { bigint: true });
  if (preRootStat && (preRootStat.isSymbolicLink() || !preRootStat.isDirectory())) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }
  const preAddonsStat = await lstatSafeNoFollowAsync(addonsDir, fs.promises, { bigint: true });
  if (preAddonsStat && (preAddonsStat.isSymbolicLink() || !preAddonsStat.isDirectory())) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }
  return { ok: true };
}

async function resolveInstallTrustedSourcesPolicyAsync(trustedSourcesPath, trustedSourcesPolicy) {
  if (trustedSourcesPolicy) {
    try {
      return { ok: true, policy: normalizeTrustedSourcesPolicy(trustedSourcesPolicy) };
    } catch (err) {
      const code = toSafeClosedErrorCode(err, 'ERR_TRUSTED_SOURCES_CORRUPTED');
      return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
    }
  }
  const loadedPolicy = await loadTrustedSourcesPolicyAsync(trustedSourcesPath);
  if (!loadedPolicy.ok || !loadedPolicy.policy) {
    const code = loadedPolicy.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED';
    return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
  }
  return { ok: true, policy: loadedPolicy.policy };
}

async function downloadMatchedAddonReleaseAsset(archiveAsset, releaseVerify, sourceEval, hasPublishedChecksums, baseTier, fetchBufferFn) {
  const assetArchiveRes = await fetchBufferFn(archiveAsset.browser_download_url);
  if (!assetArchiveRes || !assetArchiveRes.ok || !assetArchiveRes.buffer) {
    return { ok: false, reason: assetArchiveRes?.reason || 'ERR_GITHUB_DOWNLOAD_FAILED' };
  }
  const integrityRes = verifyDownloadedAssetIntegrity({
    assetName: archiveAsset.name,
    buffer: assetArchiveRes.buffer,
    releaseAsset: archiveAsset,
    checksumsMap: releaseVerify.checksumsMap,
    requireInChecksums: Boolean(sourceEval.requireSignature || hasPublishedChecksums),
  });
  if (!integrityRes.ok) return { ok: false, reason: integrityRes.reason };
  let verifiedTier = baseTier;
  if (integrityRes.verifiedByChecksums) {
    verifiedTier = releaseVerify.signatureVerified
      ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
      : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
  } else if (integrityRes.verifiedByDigest) {
    verifiedTier = ASSET_VERIFICATION_TIERS.RELEASE_DIGEST_VERIFIED;
  }
  return { ok: true, archiveBuffer: assetArchiveRes.buffer, archiveSha256: integrityRes.sha256, verifiedTier, hasPublishedChecksums };
}

async function downloadAddonCodeloadTarball(parsed, resolvedRef, releaseVerify, sourceEval, hasPublishedChecksums, baseTier, fetchBufferFn) {
  const codeloadCandidates = [`${parsed.repo}-${resolvedRef}.tar.gz`, `${resolvedRef}.tar.gz`];
  const matchedName = codeloadCandidates.find((name) => releaseVerify.checksumsMap && releaseVerify.checksumsMap.has(name));
  if ((sourceEval.requireSignature || hasPublishedChecksums) && !matchedName) {
    return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING' };
  }
  const tarballUrl = `https://codeload.github.com/${parsed.owner}/${parsed.repo}/tar.gz/${resolvedRef.split('/').map(encodeURIComponent).join('/')}`;
  const archiveRes = await fetchBufferFn(tarballUrl);
  if (!archiveRes || !archiveRes.ok || !archiveRes.buffer) {
    return { ok: false, reason: archiveRes?.reason || 'ERR_GITHUB_DOWNLOAD_FAILED' };
  }
  if (!matchedName) {
    return { ok: true, archiveBuffer: archiveRes.buffer, archiveSha256: sha256Hex(archiveRes.buffer), verifiedTier: baseTier, hasPublishedChecksums };
  }
  const integrityRes = verifyDownloadedAssetIntegrity({
    assetName: matchedName,
    buffer: archiveRes.buffer,
    releaseAsset: null,
    checksumsMap: releaseVerify.checksumsMap,
    requireInChecksums: true,
  });
  if (!integrityRes.ok) return { ok: false, reason: integrityRes.reason };
  const verifiedTier = releaseVerify.signatureVerified
    ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
    : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
  return { ok: true, archiveBuffer: archiveRes.buffer, archiveSha256: integrityRes.sha256, verifiedTier, hasPublishedChecksums };
}

async function downloadAndVerifyAddonArchive(parsed, resolvedRefInfo, releaseVerify, sourceEval, fetchBufferFn) {
  const resolvedRef = resolvedRefInfo.ref;
  const archiveAsset = findMatchingArchiveAsset(parsed, resolvedRefInfo.releaseAssets, resolvedRef);
  const hasPublishedChecksums = Boolean(releaseVerify.checksumAssetName || (releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0));
  const baseTier = resolvedRefInfo.isRelease
    ? ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG
    : ASSET_VERIFICATION_TIERS.BRANCH_TARBALL;
  if (archiveAsset) {
    return downloadMatchedAddonReleaseAsset(archiveAsset, releaseVerify, sourceEval, hasPublishedChecksums, baseTier, fetchBufferFn);
  }
  return downloadAddonCodeloadTarball(parsed, resolvedRef, releaseVerify, sourceEval, hasPublishedChecksums, baseTier, fetchBufferFn);
}

function checkBoundPluginSourceConflict(existingPluginSources, pluginId, parsed) {
  if (!existingPluginSources || typeof existingPluginSources !== 'object') return null;
  const sourcesMap =
    existingPluginSources.plugins && typeof existingPluginSources.plugins === 'object'
      ? existingPluginSources.plugins
      : existingPluginSources;
  const boundSource = Object.hasOwn(sourcesMap, pluginId) ? sourcesMap[pluginId] || null : null;
  if (!boundSource || !boundSource.owner || !boundSource.repo) return null;
  if (`${boundSource.owner}/${boundSource.repo}`.toLowerCase() !== `${parsed.owner}/${parsed.repo}`.toLowerCase()) {
    return { ok: false, reason: 'ERR_PLUGIN_SOURCE_CONFLICT', pluginId, existingSource: `${boundSource.owner}/${boundSource.repo}` };
  }
  return null;
}

function checkInstallVersionDowngrade(minVersionExclusive, expectedPluginId, existingManifestEntry, allowDowngrade, candidateVersion, pluginId) {
  const existingVer = expectedPluginId ? existingManifestEntry?.manifest?.version || null : null;
  const effectiveMinVersion = minVersionExclusive || existingVer;
  if (!effectiveMinVersion || allowDowngrade) return null;
  const cmp = compareSemver(candidateVersion, effectiveMinVersion);
  if (cmp !== null && cmp > 0) return null;
  return { ok: false, reason: 'ERR_UPDATE_DOWNGRADE_BLOCKED', pluginId, currentVersion: effectiveMinVersion, candidateVersion };
}

async function checkAddonInstallCollisionAsync(entries, { pluginId, parsed, pluginsRootDir, expectedPluginId, minVersionExclusive, allowDowngrade, existingPluginSources, candidateVersion }) {
  const sourceConflict = checkBoundPluginSourceConflict(existingPluginSources, pluginId, parsed);
  if (sourceConflict) return sourceConflict;
  const existingManifestEntry = entries.find((e) => typeof e?.manifest?.pluginId === 'string' && e.manifest.pluginId.trim() === pluginId);
  const existingDirStat = await lstatSafeNoFollowAsync(path.join(pluginsRootDir, pluginId));
  if (existingDirStat && (existingDirStat.isSymbolicLink() || !existingDirStat.isDirectory())) {
    return { ok: false, reason: 'ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK', pluginId };
  }
  if (!expectedPluginId && (existingManifestEntry || existingDirStat)) {
    return {
      ok: false,
      reason: 'ERR_PLUGIN_ALREADY_INSTALLED',
      pluginId,
      existingVersion: existingManifestEntry?.manifest?.version || null,
    };
  }
  return checkInstallVersionDowngrade(minVersionExclusive, expectedPluginId, existingManifestEntry, allowDowngrade, candidateVersion, pluginId);
}

async function ensureExtractedPrebuiltEntries(extractDir, preCheck, pluginId, ctx) {
  const entry = preCheck.manifest.entry || {};
  if (entry.rendererBundle) {
    try {
      await snapshotRendererBundleInMemoryAsync(extractDir, entry.rendererBundle, {
        mainHookScript: entry.mainHookScript || null,
      });
    } catch (snapErr) {
      const code = extractSnapshotErrorReason(snapErr, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');
      const isMissing =
        code === CORE_ERROR_CODES.BUNDLE_ROOT_NOT_FOUND ||
        code === CORE_ERROR_CODES.BUNDLE_MODULE_NOT_FOUND;
      const reason = isMissing
        ? 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING'
        : toSafeClosedErrorCode(snapErr, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');
      return {
        ok: false,
        reason,
        pluginId,
        missingEntry: entry.rendererBundle.rootDir,
      };
    }
  }
  if (entry.mainHookScript) {
    const targetMainPath = await resolveContainedRelativeFileAsync(extractDir, entry.mainHookScript);
    const mainStat = targetMainPath ? await lstatSafeNoFollowAsync(targetMainPath, fs.promises, { bigint: true }) : null;
    if (!mainStat || !mainStat.isFile()) {
      return { ok: false, reason: 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING', pluginId, missingEntry: entry.mainHookScript };
    }
  }
  return { ok: true, verifiedTier: ctx.verifiedTier };
}

async function verifyDeclaredManifestIntegrityAsync(extractDir, preCheck, pluginId) {
  const entry = preCheck.manifest.entry || {};
  const integrity = preCheck.manifest.integrity || {};
  const declaredBundleSha = typeof integrity.rendererBundleSha256 === 'string' ? integrity.rendererBundleSha256 : null;
  if (declaredBundleSha && entry.rendererBundle) {
    try {
      const snap = await snapshotRendererBundleInMemoryAsync(extractDir, entry.rendererBundle, {
        mainHookScript: entry.mainHookScript || null,
      });
      if (snap.bundleSha256 !== declaredBundleSha) {
        return { ok: false, reason: 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH', pluginId };
      }
    } catch (snapErr) {
      const reason = toSafeClosedErrorCode(snapErr, 'ERR_MANIFEST_BUNDLE_INTEGRITY_MISMATCH');
      return { ok: false, reason, pluginId };
    }
  }
  const declaredMainSha = typeof integrity.mainHookBundleSha256 === 'string' ? integrity.mainHookBundleSha256 : null;
  if (declaredMainSha && entry.mainHookScript) {
    try {
      const mainSnap = await snapshotPluginBundleInMemoryAsync(extractDir);
      if (mainSnap.bundleSha256 !== declaredMainSha) {
        return { ok: false, reason: 'ERR_MANIFEST_INTEGRITY_MISMATCH', pluginId };
      }
    } catch (snapErr) {
      const reason = toSafeClosedErrorCode(snapErr, 'ERR_MANIFEST_INTEGRITY_MISMATCH');
      return { ok: false, reason, pluginId };
    }
  }
  return { ok: true };
}

async function ensureSafeInstallDirAsync(dirPath, pluginId) {
  if (isUnsafePlatformPath(dirPath) || (await hasUnsafeAncestorDirectoryAsync(dirPath))) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
  }
  await fs.promises.mkdir(dirPath, { recursive: true, mode: 0o700 });
  const stat = await lstatSafeNoFollowAsync(dirPath);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory() || (await hasUnsafeAncestorDirectoryAsync(dirPath))) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
  }
  return { ok: true };
}

async function pruneDuplicateManifestFilesAsync(addonsDir, lockedEntries, pluginId, targetManifestPath) {
  const resolvedAddons = path.resolve(addonsDir);
  const resolvedTarget = path.resolve(targetManifestPath);
  for (let i = 0; i < lockedEntries.length; i += 1) {
    const existing = lockedEntries[i];
    if (!existing || !existing.manifest || existing.manifest.pluginId !== pluginId) continue;
    if (path.resolve(existing.source) === resolvedTarget) continue;
    const dupRel = path.relative(resolvedAddons, path.resolve(existing.source));
    if (dupRel && !dupRel.startsWith('..') && !path.isAbsolute(dupRel) && !dupRel.includes(path.sep)) {
      try {
        const dupStat = await lstatSafeNoFollowAsync(existing.source);
        if (dupStat && !dupStat.isSymbolicLink() && dupStat.isFile()) await fs.promises.unlink(existing.source);
      } catch (rmErr) {
        if (rmErr && rmErr.code !== 'ENOENT') {
          process.stderr.write(`[github-addon-installer] duplicate manifest cleanup warning: ${toSafeClosedErrorCode(rmErr, 'ERR_MANIFEST_PRUNE_FAILED')}\n`);
        }
      }
    }
  }
}

async function commitPluginUnderSyncLock({ stagedPluginDir, targetPluginDir, manifest, pluginId, addonsDir, pluginsRootDir, readManifests, collisionOpts, recordDiag = null }) {
  let syncLock = null;
  try {
    syncLock = await acquirePluginSyncLockAsync(pluginsRootDir, pluginId);
  } catch (lockErr) {
    const code = toSafeClosedErrorCode(lockErr, 'ERR_PLUGIN_SYNC_LOCK_BUSY');
    return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }), pluginId };
  }
  try {
    const lockedEntries = (await Promise.resolve(readManifests(addonsDir))) || [];
    const lockedCollisionErr = await checkAddonInstallCollisionAsync(lockedEntries, collisionOpts);
    if (lockedCollisionErr) return lockedCollisionErr;
    const preTargetStat = await lstatSafeNoFollowAsync(targetPluginDir, fs.promises, { bigint: true });
    const wasFreshInstall = !preTargetStat;
    let syncRes = null;
    try {
      syncRes = await syncPluginDirectoryPreservingData(stagedPluginDir, targetPluginDir, {
        lockHeld: true,
        recordDiag,
        deferBackupCleanup: !wasFreshInstall,
      });
      await assertPathTreeNoSymlinkAsync(pluginsRootDir, targetPluginDir);
    } catch (err) {
      let rollbackFailed = Boolean(err && err.rollbackFailed);
      let rollbackErrorCode = err && err.rollbackErrorCode ? err.rollbackErrorCode : null;
      if (syncRes) {
        if (wasFreshInstall) {
          await tryRemovePathQuietly(targetPluginDir, fs.promises, (rmErr) => {
            rollbackFailed = true;
            rollbackErrorCode = toSafeClosedErrorCode(rmErr, 'ERR_ROLLBACK_FAILED');
          });
        } else if (typeof syncRes.rollback === 'function') {
          try {
            const rbRes = await syncRes.rollback();
            if (rbRes && rbRes.ok === false) {
              rollbackFailed = true;
              rollbackErrorCode = rbRes.rollbackErrorCode || 'ERR_PLUGIN_ROLLBACK_FAILED';
            }
          } catch (rbErr) {
            rollbackFailed = true;
            rollbackErrorCode = toSafeClosedErrorCode(rbErr, 'ERR_PLUGIN_ROLLBACK_FAILED');
          }
        }
      }
      const code = toSafeClosedErrorCode(err, 'ERR_PLUGIN_INSTALL_COPY_FAILED');
      return {
        ok: false,
        reason: code,
        diagnostic: normalizeHostDiagnostic({ code }),
        pluginId,
        ...(rollbackFailed ? { rollbackFailed: true, rollbackErrorCode } : {}),
      };
    }
    const rollbackCommittedPlugin = async () => {
      if (wasFreshInstall) {
        await tryRemovePathQuietly(targetPluginDir, fs.promises, (rmErr) => {
          process.stderr.write(`[github-addon-installer] fresh install rollback warning: ${toSafeClosedErrorCode(rmErr, 'ERR_ROLLBACK_FAILED')}\n`);
        });
        return { ok: true, rollbackErrorCode: null };
      }
      if (syncRes && typeof syncRes.rollback === 'function') {
        return await syncRes.rollback();
      }
      return { ok: false, rollbackErrorCode: 'ERR_PLUGIN_ROLLBACK_UNAVAILABLE' };
    };
    const addonsDirCheck = await ensureSafeInstallDirAsync(addonsDir, pluginId);
    if (!addonsDirCheck.ok) {
      const rb = await rollbackCommittedPlugin();
      return rb.ok ? addonsDirCheck : { ...addonsDirCheck, rollbackFailed: true, rollbackErrorCode: rb.rollbackErrorCode };
    }
    const targetManifestPath = path.join(addonsDir, `${pluginId}.json`);
    const targetManifestRel = path.relative(path.resolve(addonsDir), path.resolve(targetManifestPath));
    if (!targetManifestRel || targetManifestRel.startsWith('..') || path.isAbsolute(targetManifestRel) || targetManifestRel.includes(path.sep)) {
      const rb = await rollbackCommittedPlugin();
      return {
        ok: false,
        reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID,
        pluginId,
        ...(rb.ok ? {} : { rollbackFailed: true, rollbackErrorCode: rb.rollbackErrorCode }),
      };
    }
    try {
      await writeAtomicUtf8FileSafeAsync(targetManifestPath, JSON.stringify(manifest, null, 2) + '\n', {
        tmpPrefix: 'gh-manifest',
        errCodeSymlink: 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK',
        throwOnError: true,
      });
    } catch (manifestErr) {
      const rb = await rollbackCommittedPlugin();
      const code = toSafeClosedErrorCode(manifestErr, 'ERR_MANIFEST_WRITE_FAILED');
      return {
        ok: false,
        reason: code,
        diagnostic: normalizeHostDiagnostic({ code }),
        pluginId,
        ...(rb.ok ? {} : { rollbackFailed: true, rollbackErrorCode: rb.rollbackErrorCode }),
      };
    }
    if (syncRes && typeof syncRes.finalize === 'function') {
      await syncRes.finalize();
    }
    await pruneDuplicateManifestFilesAsync(addonsDir, lockedEntries, pluginId, targetManifestPath);
    return { ok: true, targetManifestPath };
  } finally {
    await releasePluginSyncLockAsync(syncLock);
  }
}

async function computeInstalledAddonEntryHashesAsync(targetPluginDir, entry) {
  let liveRendererBundleSha256 = null;
  if (entry.rendererBundle) {
    try {
      liveRendererBundleSha256 = (
        await snapshotRendererBundleInMemoryAsync(targetPluginDir, entry.rendererBundle, {
          mainHookScript: entry.mainHookScript || null,
        })
      ).bundleSha256;
    } catch (snapErr) {
      process.stderr.write(`[github-addon-installer] renderer hash warning: ${toSafeClosedErrorCode(snapErr, 'ERR_BUNDLE_HASH_FAILED')}\n`);
      liveRendererBundleSha256 = null;
    }
  }
  let mainHookBundleSha256 = null;
  if (entry.mainHookScript) {
    try {
      mainHookBundleSha256 = (await snapshotPluginBundleInMemoryAsync(targetPluginDir)).bundleSha256;
    } catch (snapErr) {
      process.stderr.write(`[github-addon-installer] mainHook hash warning: ${toSafeClosedErrorCode(snapErr, 'ERR_BUNDLE_HASH_FAILED')}\n`);
      mainHookBundleSha256 = null;
    }
  }
  return { liveRendererBundleSha256, mainHookBundleSha256 };
}

async function extractAndReadExtractedManifestAsync(archiveBuffer, extractDir) {
  try {
    await extractTarGzSafeAsync(archiveBuffer, extractDir);
  } catch (err) {
    const code = toSafeClosedErrorCode(err, 'ERR_ARCHIVE_EXTRACT_FAILED');
    return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
  }
  const foundManifest = await discoverManifestFileAsync(extractDir);
  if (!foundManifest) return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN' };
  try {
    const mRead = await readFileBoundedNoFollowAsync(foundManifest.filePath, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (!mRead.ok || typeof mRead.text !== 'string') return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON' };
    const manifest = parseSafeJson(mRead.text);
    const idCheck = validatePluginId(manifest && manifest.pluginId);
    if (!idCheck.ok) return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN', detail: idCheck.reason };
    return { ok: true, foundManifest, manifest, pluginId: manifest.pluginId.trim() };
  } catch (_err) {
    return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON' };
  }
}

async function fetchAndVerifyGitHubAddonSource({ parsed, activePolicy, httpsModule, lookupFn, hostVersion, fetchJson, fetchBuffer, recordDiag }) {
  const sourceEval = evaluateTrustedSource({ owner: parsed.owner, repo: parsed.repo }, activePolicy);
  if (!sourceEval.ok) {
    recordDiag(DIAGNOSTIC_LOG_LEVELS.WARN, 'GITHUB_UNTRUSTED_SOURCE_BLOCKED', `${parsed.owner}/${parsed.repo}: ${sourceEval.reason}`);
    return {
      ok: false,
      reason: sourceEval.reason,
      diagnostic: normalizeHostDiagnostic({ code: sourceEval.reason }),
      source: { owner: parsed.owner, repo: parsed.repo, url: parsed.repoUrl },
    };
  }
  const { fetchJsonFn, fetchBufferFn } = createGitHubFetchers({ httpsModule, lookupFn, hostVersion, fetchJson, fetchBuffer });
  const resolvedRefInfo = await resolveGitHubSourceRefAndAssets(parsed, { fetchJsonFn, policy: activePolicy });
  if (!resolvedRefInfo.ok) return { ok: false, reason: resolvedRefInfo.reason };
  if (!isValidGitRef(resolvedRefInfo.ref)) return { ok: false, reason: 'ERR_INVALID_GITHUB_REF' };

  const releaseVerify = await verifyReleaseChecksumsAndSignature({
    releaseAssets: resolvedRefInfo.releaseAssets,
    sourceRule: sourceEval,
    policy: activePolicy,
    fetchBufferFn,
  });
  if (!releaseVerify.ok) return { ok: false, reason: releaseVerify.reason };
  const dl = await downloadAndVerifyAddonArchive(parsed, resolvedRefInfo, releaseVerify, sourceEval, fetchBufferFn);
  if (!dl.ok) return dl;
  return { ok: true, sourceEval, fetchBufferFn, resolvedRefInfo, releaseVerify, dl };
}

async function prepareAndValidateStagedAddon(tmpRoot, fetched, ctx) {
  const extractDir = path.join(tmpRoot, 'extracted');
  const extracted = await extractAndReadExtractedManifestAsync(fetched.dl.archiveBuffer, extractDir);
  if (!extracted.ok) return extracted;
  const { foundManifest, manifest, pluginId } = extracted;

  if (ctx.expectedPluginId && pluginId !== ctx.expectedPluginId) {
    return { ok: false, reason: 'ERR_UPDATE_PLUGIN_ID_MISMATCH', pluginId, expectedPluginId: ctx.expectedPluginId };
  }
  const scopedEval = evaluateTrustedSource({ owner: ctx.parsed.owner, repo: ctx.parsed.repo, pluginId }, ctx.activePolicy);
  if (!scopedEval.ok) return { ok: false, reason: scopedEval.reason, pluginId };

  const preCheck = validateAddonManifest(manifest, {
    ...ctx.validateOptsBase,
    pluginsRootDir: path.join(tmpRoot, 'plugins'),
    checkFilesExist: false,
  });
  if (!preCheck.ok) return { ok: false, reason: preCheck.reason, pluginId, errors: preCheck.errors };

  const existingEntries = (await Promise.resolve(ctx.readManifests(ctx.addonsDir))) || [];
  const collisionOpts = {
    pluginId,
    parsed: ctx.parsed,
    pluginsRootDir: ctx.pluginsRootDir,
    expectedPluginId: ctx.expectedPluginId,
    minVersionExclusive: ctx.minVersionExclusive,
    allowDowngrade: ctx.allowDowngrade,
    existingPluginSources: ctx.existingPluginSources,
    candidateVersion: preCheck.manifest.version,
  };
  const preCollisionErr = await checkAddonInstallCollisionAsync(existingEntries, collisionOpts);
  if (preCollisionErr) return preCollisionErr;

  if (ctx.disallowPermissionExpansionFrom) {
    const permCheck = detectManifestPermissionExpansion(ctx.disallowPermissionExpansionFrom, preCheck.manifest);
    if (permCheck.expanded) {
      return {
        ok: false,
        reason: 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER',
        requiresHostApproval: true,
        pluginId,
        expandedPermissions: permCheck.details,
      };
    }
  }
  const entriesRes = await ensureExtractedPrebuiltEntries(extractDir, preCheck, pluginId, {
    resolvedRefInfo: fetched.resolvedRefInfo,
    releaseVerify: fetched.releaseVerify,
    sourceEval: fetched.sourceEval,
    hasPublishedChecksums: fetched.dl.hasPublishedChecksums,
    fetchBufferFn: fetched.fetchBufferFn,
    verifiedTier: fetched.dl.verifiedTier,
  });
  if (!entriesRes.ok) return entriesRes;
  const integrityCheck = await verifyDeclaredManifestIntegrityAsync(extractDir, preCheck, pluginId);
  if (!integrityCheck.ok) return integrityCheck;

  const stagedPluginsRoot = path.join(tmpRoot, 'plugins');
  const stagedPluginDir = path.join(stagedPluginsRoot, pluginId);
  await fs.promises.mkdir(stagedPluginsRoot, { recursive: true });
  await renamePathWithRetries(extractDir, stagedPluginDir);

  const effectiveFullFsPort =
    ctx.explicitFsPort || (await buildStagedPluginMemoryFsPortAsync(stagedPluginsRoot, pluginId, manifest));
  const fullCheck = validateAddonManifest(manifest, {
    ...ctx.validateOptsBase,
    fsPort: effectiveFullFsPort,
    pluginsRootDir: stagedPluginsRoot,
    checkFilesExist: true,
  });
  if (!fullCheck.ok) return { ok: false, reason: fullCheck.reason, pluginId, errors: fullCheck.errors };

  const otherManifests = existingEntries
    .map((e) => e?.manifest)
    .filter((m) => m && typeof m.pluginId === 'string' && m.pluginId !== pluginId);
  const slotCheck = detectSlotConflicts([...otherManifests, fullCheck.manifest]);
  if (!slotCheck.ok) return { ok: false, reason: slotCheck.conflicts[0].code, pluginId, conflicts: slotCheck.conflicts };

  return {
    ok: true,
    foundManifest,
    manifest,
    pluginId,
    preCheck,
    fullCheck,
    stagedPluginDir,
    collisionOpts,
    verifiedTier: entriesRes.verifiedTier,
  };
}

async function buildGitHubInstallSuccessResultAsync({ parsed, fetched, prepared, targetPluginDir, commitRes, recordDiag }) {
  const { liveRendererBundleSha256, mainHookBundleSha256 } = await computeInstalledAddonEntryHashesAsync(
    targetPluginDir,
    prepared.preCheck.manifest.entry || {}
  );
  const resolvedRef = fetched.resolvedRefInfo.ref;
  recordDiag(
    DIAGNOSTIC_LOG_LEVELS.INFO,
    'GITHUB_ADDON_INSTALLED',
    `${prepared.pluginId}@${prepared.fullCheck.manifest.version} from ${parsed.owner}/${parsed.repo}@${resolvedRef} (${prepared.verifiedTier})`
  );
  return {
    ok: true,
    reason: null,
    pluginId: prepared.pluginId,
    displayName: prepared.fullCheck.manifest.displayName || prepared.pluginId,
    version: prepared.fullCheck.manifest.version || '0.0.0',
    trustLevel: prepared.fullCheck.trustLevel,
    requiresTrustApproval: Boolean(prepared.fullCheck.requiresTrustApproval),
    liveRendererBundleSha256,
    mainHookBundleSha256,
    manifestFileName: prepared.foundManifest.fileName,
    manifestPath: commitRes.targetManifestPath,
    pluginDir: targetPluginDir,
    verifiedTier: prepared.verifiedTier,
    signatureVerified: Boolean(fetched.releaseVerify.signatureVerified),
    assetSha256: fetched.dl.archiveSha256,
    releaseTag: fetched.resolvedRefInfo.isRelease ? resolvedRef : null,
    releaseUrl: fetched.resolvedRefInfo.releaseUrl || null,
    source: { owner: parsed.owner, repo: parsed.repo, ref: resolvedRef, url: parsed.repoUrl },
  };
}

/**
 * Installs addon from git hub.
 *
 * @param {{ repoUrl?: unknown, ref?: unknown | null, addonsDir?: unknown, pluginsRootDir?: unknown, profile?: Record<string, unknown>, hostVersion?: unknown, trustedSourcesPath?: unknown | null, trustedSourcesPolicy?: unknown | null, expectedPluginId?: unknown | null, minVersionExclusive?: unknown | null, allowDowngrade?: boolean, existingPluginSources?: unknown | null, disallowPermissionExpansionFrom?: unknown | null, fsPort?: unknown | null, httpsModule?: unknown | null, lookupFn?: unknown | null, fetchJson?: unknown | null, fetchBuffer?: unknown | null, loadRawManifests?: unknown | null, loadRawManifestsAsync?: unknown | null, recordDiag?: unknown }} [options]
 * @returns {Promise<Record<string, unknown>>}
 */
async function installAddonFromGitHub({
  repoUrl,
  ref = null,
  addonsDir,
  pluginsRootDir,
  profile = {},
  hostVersion = HOST_VERSION,
  trustedSourcesPath = null,
  trustedSourcesPolicy = null,
  expectedPluginId = null,
  minVersionExclusive = null,
  allowDowngrade = false,
  existingPluginSources = null,
  disallowPermissionExpansionFrom = null,
  fsPort = null,
  httpsModule = null,
  lookupFn = null,
  fetchJson = null,
  fetchBuffer = null,
  loadRawManifests = null,
  loadRawManifestsAsync = null,
  recordDiag = () => {},
} = {}) {
  const parsed = parseGitHubRepoUrl(repoUrl, ref);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  const dirCheck = await validateInstallTargetDirsAsync(addonsDir, pluginsRootDir);
  if (!dirCheck.ok) return dirCheck;

  const policyRes = await resolveInstallTrustedSourcesPolicyAsync(trustedSourcesPath, trustedSourcesPolicy);
  if (!policyRes.ok) return policyRes;
  const fetched = await fetchAndVerifyGitHubAddonSource({
    parsed,
    activePolicy: policyRes.policy,
    httpsModule,
    lookupFn,
    hostVersion,
    fetchJson,
    fetchBuffer,
    recordDiag,
  });
  if (!fetched.ok) return fetched;

  const tmpRoot = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'extenra-gh-'));
  try {
    const readManifests =
      typeof loadRawManifestsAsync === 'function'
        ? loadRawManifestsAsync
        : typeof loadRawManifests === 'function'
          ? loadRawManifests
          : readManifestsInDirAsync;
    const prepared = await prepareAndValidateStagedAddon(tmpRoot, fetched, {
      parsed,
      activePolicy: policyRes.policy,
      addonsDir,
      pluginsRootDir,
      expectedPluginId,
      minVersionExclusive,
      allowDowngrade,
      existingPluginSources,
      disallowPermissionExpansionFrom,
      readManifests,
      explicitFsPort: fsPort || null,
      validateOptsBase: {
        hostProfileId: profile.id,
        hostSurface: profile.surface || null,
        compatibleHostProfiles: profile.compatibleHostProfiles,
        supportedCapabilities: profile.supportedCapabilities,
        forbiddenNetHosts: profile.forbiddenNetHosts,
        hostVersion,
        fsPort: fsPort || createNodeFileSystemPort(),
      },
    });
    if (!prepared.ok) return prepared;

    const rootDirCheck = await ensureSafeInstallDirAsync(pluginsRootDir, prepared.pluginId);
    if (!rootDirCheck.ok) return rootDirCheck;

    const targetPluginDir = path.join(pluginsRootDir, prepared.pluginId);
    const commitRes = await commitPluginUnderSyncLock({
      stagedPluginDir: prepared.stagedPluginDir,
      targetPluginDir,
      manifest: prepared.manifest,
      pluginId: prepared.pluginId,
      addonsDir,
      pluginsRootDir,
      readManifests,
      collisionOpts: prepared.collisionOpts,
      recordDiag,
    });
    if (!commitRes.ok) return commitRes;

    return await buildGitHubInstallSuccessResultAsync({ parsed, fetched, prepared, targetPluginDir, commitRes, recordDiag });
  } finally {
    try {
      await removePathWithRetries(tmpRoot, { maxRetries: 6, retryDelayMs: 50, bottomUpDelaysMs: [25, 50, 100] });
    } catch (cleanupErr) {
      recordDiag(
        DIAGNOSTIC_LOG_LEVELS.WARN,
        'GITHUB_INSTALL_TMP_CLEANUP_ERR',
        cleanupErr && cleanupErr.message ? cleanupErr.message : String(cleanupErr)
      );
    }
  }
}

module.exports = {
  ALLOWED_GITHUB_DOWNLOAD_HOSTS,
  MANIFEST_DISCOVERY_ORDER,
  parseGitHubRepoUrl,
  validateAllowedGitHubUrl,
  requestGitHubUrl,
  createGitHubFetchers,
  extractTarGzSafe,
  extractTarGzSafeAsync,
  installAddonFromGitHub,
  lstatSafeNoFollow,
  assertPathTreeNoSymlink,
  writeAtomicUtf8File,
  isTransientFsLockError,
  removePathWithRetries,
  renamePathWithRetries,
  syncPluginDirectoryPreservingData,
  resolvePluginSyncTempRoot,
  PLUGIN_SYNC_WORK_DIR,
  syncInPlacePreservingData,
  sweepStalePluginTempDirs,
  isPidAlive,
  acquirePluginSyncLock,
  releasePluginSyncLock,
  detectManifestPermissionExpansion,
};
