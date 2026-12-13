'use strict';

/**
 * Zero-Dependency GitHub Addon Installer (Extenra v3.6.0).
 *
 * Installs any Extenra-compatible repository from a GitHub URL (with optional
 * release asset fallback for prebuilt `rendererScript` bundles) using ONLY Node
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
const crypto = require('node:crypto');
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
  DIAGNOSTIC_LOG_LEVELS,
} = require('../../core/domain-enums');
const { HOST_VERSION } = require('../shared/constants');
const { createNodeFileSystemPort } = require('../../adapters/node-fs-port');
const { parseSafeJson } = require('../shared/safe-json');
const { isTransientLockError } = require('./settings-bridge');
const { sha256Hex, snapshotPluginBundleInMemory } = require('./trust-verifier');
const {
  isUnsafePlatformPath,
  hasTrailingDotOrSpaceSegment,
  lstatSafeNoFollow,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
  writeAtomicUtf8FileSafe,
} = require('./fs-safety');
const {
  loadTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
  normalizeTrustedSourcesPolicy,
} = require('./trusted-asset-verifier');

function readManifestsInDir(addonsDir) {
  const out = [];
  if (!addonsDir || typeof addonsDir !== 'string' || isUnsafePlatformPath(addonsDir)) return out;
  if (hasUnsafeAncestorDirectory(addonsDir)) return out;
  const dirStat = lstatSafeNoFollow(addonsDir);
  if (!dirStat || dirStat.isSymbolicLink() || !dirStat.isDirectory()) return out;
  const files = fs.readdirSync(addonsDir).filter((f) => f.endsWith('.json')).sort((a, b) => (a < b ? -1 : 1));
  for (let i = 0; i < files.length; i += 1) {
    const full = path.join(addonsDir, files[i]);
    const readRes = readFileBoundedNoFollowSync(full, { maxBytes: 512 * 1024, encoding: 'utf8' });
    if (!readRes.ok || typeof readRes.text !== 'string') continue;
    try {
      const manifest = parseSafeJson(readRes.text);
      if (manifest && typeof manifest === 'object' && !Array.isArray(manifest)) {
        out.push({ source: full, manifest });
      }
    } catch (_err) {}
  }
  return out;
}

const GITHUB_OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_REF_RE = /^[A-Za-z0-9._/-]{1,128}$/;
const WINDOWS_RESERVED_NAME_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\s*(?:\.|$))/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

function toSafeClosedErrorCode(rawErr, fallbackCode) {
  const msg = rawErr && typeof rawErr.message === 'string' ? rawErr.message : '';
  return isStrictDiagnosticCode(msg) ? msg : fallbackCode;
}

const ALLOWED_GITHUB_DOWNLOAD_HOSTS = new Set([
  'api.github.com',
  'github.com',
  'codeload.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);

const MANIFEST_DISCOVERY_ORDER = Object.freeze([
  'addon-manifest.v3.json',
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
  if (ref.startsWith('-') || ref.startsWith('/') || ref.endsWith('/') || ref.includes('..') || ref.includes('//')) {
    return false;
  }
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
  if (u.protocol !== 'https:' || u.username || u.password) {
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

    const req = activeHttps.request(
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
        const status = Number(res && res.statusCode) || 0;
        const location = res && res.headers && res.headers.location;
        if ([301, 302, 303, 307, 308].includes(status) && location) {
          if (typeof res.resume === 'function') res.resume();
          if (hops >= MAX_REDIRECT_HOPS) {
            done({ ok: false, status, reason: 'ERR_GITHUB_REDIRECT_LIMIT', buffer: null });
            return;
          }
          const nextUrlObj = URL.parse(String(location), u);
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
          done({ ok: true, status, reason: null, buffer: Buffer.concat(chunks) });
        });
        res.on('error', () => {
          done({ ok: false, status, reason: 'ERR_GITHUB_NETWORK_FAILED', buffer: null });
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('ERR_GITHUB_TIMEOUT'));
      done({ ok: false, status: 0, reason: 'ERR_GITHUB_TIMEOUT', buffer: null });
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
  if ((buf[start] & 0x80) !== 0) {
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

function detectCommonRootPrefix(entries) {
  let firstTop = null;
  for (let i = 0; i < entries.length; i += 1) {
    const raw = normalizeSlashesTrimEnd(entries[i].rawName || '');
    if (!raw || raw === '.' || raw === './.') continue;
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
  if (!Buffer.isBuffer(gzBuffer) || gzBuffer.length === 0) {
    throw new Error('ERR_ARCHIVE_EMPTY');
  }
  if (typeof targetDir !== 'string' || !targetDir.trim() || isUnsafePlatformPath(targetDir)) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const resolvedTargetDir = path.resolve(targetDir);
  if (hasUnsafeAncestorDirectory(resolvedTargetDir)) {
    throw new Error('ERR_ARCHIVE_UNSAFE_PATH');
  }
  const tarBuf = zlib.gunzipSync(gzBuffer, { maxOutputLength: maxTotalBytes + 1024 * 1024 });
  fs.mkdirSync(resolvedTargetDir, { recursive: true });
  const realTarget = fs.realpathSync(resolvedTargetDir);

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

    // Skip non-regular links/devices silently (symlinks, hardlinks, FIFOs, etc.)
    if (typeFlag === '1' || typeFlag === '2' || (typeFlag !== '0' && typeFlag !== '5')) {
      continue;
    }

    parsedEntries.push({
      rawName,
      isDir: typeFlag === '5' || rawName.endsWith('/'),
      data: typeFlag === '0' ? dataBuf : null,
    });
  }

  const rootPrefix = detectCommonRootPrefix(parsedEntries);
  let writtenFiles = 0;
  let totalWrittenBytes = 0;

  for (let i = 0; i < parsedEntries.length; i += 1) {
    const ent = parsedEntries[i];
    const check = normalizeAndValidateTarEntryPath(ent.rawName, rootPrefix);
    if (check.skip || !check.relPath) continue;

    const destPath = path.join(realTarget, ...check.segments);
    assertPathTreeNoSymlink(realTarget, destPath);

    if (ent.isDir) {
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

function discoverManifestFile(rootDir) {
  for (let i = 0; i < MANIFEST_DISCOVERY_ORDER.length; i += 1) {
    const fileName = MANIFEST_DISCOVERY_ORDER[i];
    const candidate = path.join(rootDir, fileName);
    const st = lstatSafeNoFollow(candidate);
    if (st && st.isFile() && !st.isSymbolicLink()) {
      return { fileName, filePath: candidate };
    }
  }
  return null;
}

function resolveContainedRelativeFile(rootDir, relPath) {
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
  if (
    segs.some(
      (s) => !s || s === '.' || s === '..' || /[. ]$/.test(s) || WINDOWS_RESERVED_NAME_RE.test(s)
    )
  ) {
    return null;
  }
  const realRoot = fs.realpathSync(rootDir);
  const full = path.join(realRoot, ...segs);
  const rel = path.relative(realRoot, full);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return full;
}

const EXTRA_TRANSIENT_FS_CODES = new Set(['ENOTEMPTY', 'EMFILE', 'ENFILE']);
const DEFAULT_SYNC_RENAME_RETRY_DELAYS_MS = Object.freeze([30, 60, 120, 240]);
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
  if (preStat && (preStat.isSymbolicLink() || !preStat.isFile() || (typeof preStat.nlink === 'number' && preStat.nlink > 1))) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const token = crypto.randomBytes(8).toString('hex');

  for (let attempt = 0; attempt < 2; attempt += 1) {
    const payload = JSON.stringify({ pid: process.pid, token, acquiredAt: nowFn() });
    try {
      let ownIno = null;
      fsSync.writeFileSync(lockPath, payload, { flag: 'wx', encoding: 'utf8', mode: 0o600 });
      const createdStat = lstatWithFsSync(fsSync, lockPath);
      if (createdStat && typeof createdStat.ino === 'number' && createdStat.ino !== 0) {
        ownIno = createdStat.ino;
      }
      const ownInoExact = readBigIntInoSafe(fsSync, lockPath);
      return { lockPath, token, ownIno, ownInoExact, fsSync };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
      const st = lstatWithFsSync(fsSync, lockPath);
      if (!st) continue;
      if (st.isSymbolicLink() || !st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) {
        throw new Error('ERR_SYMLINK_NOT_ALLOWED');
      }
      let lockPid = null;
      let acquiredAt = Number(st.mtimeMs) || 0;
      try {
        const lockText =
          typeof fsSync.openSync === 'function'
            ? readFileBoundedNoFollowSync(lockPath, { maxBytes: 16 * 1024, encoding: 'utf8', fsImpl: fsSync }).text
            : fsSync.readFileSync(lockPath, 'utf8');
        const parsed = typeof lockText === 'string' ? parseSafeJson(lockText) : null;
        if (parsed && typeof parsed === 'object') {
          if (Number.isInteger(parsed.pid)) lockPid = parsed.pid;
          if (typeof parsed.acquiredAt === 'number' && Number.isFinite(parsed.acquiredAt)) {
            acquiredAt = parsed.acquiredAt;
          }
        }
      } catch (_readErr) {}
      const pidDead = Number.isInteger(lockPid) && lockPid > 0 ? !isPidAliveFn(lockPid) : false;
      const expired = nowFn() - acquiredAt > staleMs;
      if (!pidDead && !expired) {
        throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY');
      }
      if (attempt === 0) {
        try {
          if (typeof fsSync.renameSync === 'function') {
            const staleTmp = `${lockPath}.stale.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
            fsSync.renameSync(lockPath, staleTmp);
            try {
              fsSync.unlinkSync(staleTmp);
            } catch (_rmStaleErr) {}
          } else {
            fsSync.unlinkSync(lockPath);
          }
        } catch (_reclaimErr) {}
        continue;
      }
      throw new Error('ERR_PLUGIN_SYNC_LOCK_BUSY');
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
  } catch (_err) {}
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
  if (!verifiedStat || typeof verifiedStat.ino !== 'number' || verifiedStat.ino === 0) return true;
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
  const fsSync = handle.fsSync || fs;
  try {
    if (isUnsafePlatformPath(handle.lockPath) || hasUnsafeAncestorDirectory(handle.lockPath, { fsImpl: fsSync })) return;
    const st = lstatWithFsSync(fsSync, handle.lockPath);
    if (!st || st.isSymbolicLink() || !st.isFile() || (typeof st.nlink === 'number' && st.nlink > 1)) return;
    const loaded = readLockTextForRelease(fsSync, handle.lockPath, st);
    if (loaded && matchesLockOwnership(handle, loaded.text, loaded.stat, loaded.exactIno)) {
      fsSync.unlinkSync(handle.lockPath);
    }
  } catch (_err) {}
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

function retrySyncOnTransientLock(fn, retryDelaysMs = DEFAULT_SYNC_RENAME_RETRY_DELAYS_MS) {
  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (isTransientFsLockError(err) && attempt < retryDelaysMs.length) {
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function lstatSafeAsync(fsPromises, targetPath) {
  try {
    return await fsPromises.lstat(targetPath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

async function unlinkEntryWithRetries(fsPromises, targetPath, stat, retryDelaysMs) {
  if (stat && stat.isFile() && !stat.isSymbolicLink() && typeof fsPromises.chmod === 'function') {
    try {
      await fsPromises.chmod(targetPath, 0o600);
    } catch (_chmodErr) {}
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
  return lstatSafeNoFollow(targetPath, fsSync);
}

function copyDirectoryContentsNoSymlink(srcDir, dstDir, fsSync = fs, skipNames = null) {
  const existingDst = lstatWithFsSync(fsSync, dstDir);
  if (existingDst) {
    if (existingDst.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    if (!existingDst.isDirectory()) {
      retrySyncOnTransientLock(() => fsSync.unlinkSync(dstDir));
    }
  }
  fsSync.mkdirSync(dstDir, { recursive: true });
  const entries = fsSync.readdirSync(srcDir, { withFileTypes: true });
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    if (skipNames && skipNames.has(ent.name)) continue;
    const sPath = path.join(srcDir, ent.name);
    const dPath = path.join(dstDir, ent.name);
    const sStat = lstatWithFsSync(fsSync, sPath);
    if (!sStat || sStat.isSymbolicLink()) continue;
    const dStat = lstatWithFsSync(fsSync, dPath);
    if (dStat && dStat.isSymbolicLink()) {
      throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    }
    if (sStat.isDirectory()) {
      copyDirectoryContentsNoSymlink(sPath, dPath, fsSync, null);
    } else if (sStat.isFile()) {
      if (dStat) {
        if (dStat.isDirectory()) {
          fsSync.rmSync(dPath, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
        } else if (typeof fsSync.chmodSync === 'function') {
          try {
            fsSync.chmodSync(dPath, 0o600);
          } catch (_chmodErr) {}
        }
      }
      retrySyncOnTransientLock(() => fsSync.copyFileSync(sPath, dPath));
    }
  }
}

function copyDataSubtreeToStage(targetPluginDir, stageDir, fsSync = fs) {
  const oldDataPath = path.join(targetPluginDir, 'data');
  const oldDataStat = lstatWithFsSync(fsSync, oldDataPath);
  if (!oldDataStat) return;
  if (oldDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  const stageDataPath = path.join(stageDir, 'data');
  const stageDataStat = lstatWithFsSync(fsSync, stageDataPath);
  if (stageDataStat) {
    if (stageDataStat.isSymbolicLink()) throw new Error('ERR_SYMLINK_NOT_ALLOWED');
    fsSync.rmSync(stageDataPath, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
  if (oldDataStat.isDirectory()) {
    copyDirectoryContentsNoSymlink(oldDataPath, stageDataPath, fsSync);
  } else if (oldDataStat.isFile()) {
    retrySyncOnTransientLock(() => fsSync.copyFileSync(oldDataPath, stageDataPath));
  }
}

async function pruneStaleEntriesNoSymlink(stagedDir, targetDir, { fsPromises = fs.promises, fsSync = fs, skipNames = null } = {}) {
  const stagedNames = new Set(fsSync.readdirSync(stagedDir));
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
    const sStat = lstatWithFsSync(fsSync, sPath);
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
  const existingDataStat = lstatWithFsSync(fsSync, path.join(targetPluginDir, 'data'));
  if (existingDataStat && existingDataStat.isSymbolicLink()) {
    throw new Error('ERR_SYMLINK_NOT_ALLOWED');
  }
  // Copy new files before pruning stale entries so an interrupted prune cannot leave the plugin empty.
  copyDirectoryContentsNoSymlink(stagedDir, targetPluginDir, fsSync, existingDataStat ? new Set(['data']) : null);
  await pruneStaleEntriesNoSymlink(stagedDir, targetPluginDir, {
    fsPromises,
    fsSync,
    skipNames: new Set(['data']),
  });
}

async function neutralizeBackupManifests(backupDir, fsPromises = fs.promises) {
  const manifestCandidates = [...MANIFEST_DISCOVERY_ORDER, 'plugin.json'];
  for (let i = 0; i < manifestCandidates.length; i += 1) {
    const full = path.join(backupDir, manifestCandidates[i]);
    try {
      const st = await lstatSafeAsync(fsPromises, full);
      if (st && st.isFile() && !st.isSymbolicLink()) {
        await unlinkEntryWithRetries(fsPromises, full, st, [25, 50]);
      }
    } catch (_neutralizeErr) {}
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
    } catch (_sweepErr) {}
  }
}

function normalizeComparableDirPath(dirPath) {
  const resolved = path.resolve(dirPath);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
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

function isSameFilesystemDevice(statA, statB) {
  if (!statA || !statB) return true;
  if (typeof statA.dev !== 'number' || typeof statB.dev !== 'number' || statA.dev === 0 || statB.dev === 0) {
    return true;
  }
  return statA.dev === statB.dev;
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
      } catch (_rmErr) {}
    }
    return resolvedParent;
  }
  return candidateRoot;
}

function cleanupEmptySyncTempRoot(tempRootDir, parentDir, fsSync) {
  if (!tempRootDir || tempRootDir === parentDir || typeof fsSync.rmdirSync !== 'function') return;
  try {
    fsSync.rmdirSync(tempRootDir);
  } catch (_rmErr) {}
}

async function tryRemovePathQuietly(targetPath, fsPromises) {
  try {
    await removePathWithRetries(targetPath, { fsPromises });
  } catch (_cleanupErr) {}
}

async function tryRenamePathQuietly(srcPath, dstPath, fsPromises) {
  try {
    await renamePathWithRetries(srcPath, dstPath, { fsPromises });
  } catch (_rollbackErr) {}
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

async function executeFreshPluginSync(stagedDir, stageDir, targetPluginDir, { fsPromises, fsSync }) {
  try {
    copyDirectoryContentsNoSymlink(stagedDir, stageDir, fsSync);
    await renamePathWithRetries(stageDir, targetPluginDir, { fsPromises });
    return { mode: 'fresh-atomic', backupCleaned: true };
  } catch (err) {
    await tryRemovePathQuietly(stageDir, fsPromises);
    throw err;
  }
}

async function executeExistingPluginSync(stagedDir, targetPluginDir, stageDir, backupDir, { fsPromises, fsSync }) {
  try {
    copyDirectoryContentsNoSymlink(stagedDir, stageDir, fsSync);
  } catch (copyErr) {
    await tryRemovePathQuietly(stageDir, fsPromises);
    throw copyErr;
  }

  try {
    copyDataSubtreeToStage(targetPluginDir, stageDir, fsSync);
    await renamePathWithRetries(targetPluginDir, backupDir, { fsPromises, retryDelaysMs: [40, 80, 120, 200] });
  } catch (err) {
    await tryRemovePathQuietly(stageDir, fsPromises);
    if (isTransientFsLockError(err)) {
      await syncInPlacePreservingData(stagedDir, targetPluginDir, { fsPromises, fsSync });
      return { mode: 'in-place-fallback', backupCleaned: true };
    }
    throw err;
  }

  try {
    await renamePathWithRetries(stageDir, targetPluginDir, { fsPromises });
  } catch (swapErr) {
    await tryRenamePathQuietly(backupDir, targetPluginDir, fsPromises);
    await tryRemovePathQuietly(stageDir, fsPromises);
    throw swapErr;
  }

  let backupCleaned = true;
  try {
    await removePathWithRetries(backupDir, { fsPromises });
  } catch (_backupErr) {
    backupCleaned = false;
    await neutralizeBackupManifests(backupDir, fsPromises);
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
  const existingTargetStat = assertValidSyncPluginTarget(stagedDir, targetPluginDir, fsSync);

  const parentDir = path.dirname(path.resolve(targetPluginDir));
  const baseName = path.basename(path.resolve(targetPluginDir));
  fsSync.mkdirSync(parentDir, { recursive: true });
  if (hasUnsafeAncestorDirectory(targetPluginDir, { fsImpl: fsSync })) {
    throw new Error('ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');
  }
  const lockHandle = opts.lockHeld ? null : acquirePluginSyncLock(parentDir, baseName, { fsSync });
  let tempRootDir = parentDir;
  let stageDir = null;
  let backupDir = null;

  try {
    tempRootDir = resolvePluginSyncTempRoot(parentDir, { fsSync, tempRootDir: opts.tempRootDir });
    const token = `${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    stageDir = path.join(tempRootDir, `.${baseName}${STAGE_TEMP_MARKER}${token}`);
    backupDir = path.join(tempRootDir, `.${baseName}${BACKUP_TEMP_MARKER}${token}`);
    activeSyncTempPaths.add(stageDir);
    activeSyncTempPaths.add(backupDir);

    await sweepStalePluginTempDirs(parentDir, baseName, { fsPromises, lockHeld: true });
    if (tempRootDir !== parentDir) {
      await sweepStalePluginTempDirs(tempRootDir, baseName, { fsPromises, lockHeld: true });
    }

    if (!existingTargetStat) {
      return await executeFreshPluginSync(stagedDir, stageDir, targetPluginDir, { fsPromises, fsSync });
    }
    return await executeExistingPluginSync(stagedDir, targetPluginDir, stageDir, backupDir, { fsPromises, fsSync });
  } finally {
    if (stageDir) activeSyncTempPaths.delete(stageDir);
    if (backupDir) activeSyncTempPaths.delete(backupDir);
    cleanupEmptySyncTempRoot(tempRootDir, parentDir, fsSync);
    releasePluginSyncLock(lockHandle);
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
  const prevActionIds = new Set(
    (prevCb && Array.isArray(prevCb.actions) ? prevCb.actions : []).map((a) => (a && typeof a.id === 'string' ? a.id : '')).filter(Boolean)
  );
  const nextActions = nextCb && Array.isArray(nextCb.actions) ? nextCb.actions : [];
  for (const a of nextActions) {
    if (a && typeof a.id === 'string' && !prevActionIds.has(a.id)) {
      details.push(`configBridge.action:${a.id}`);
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
  const curRenderer = cur.entry && typeof cur.entry.rendererScript === 'string' ? cur.entry.rendererScript.trim() : '';
  const nextRenderer = next.entry && typeof next.entry.rendererScript === 'string' ? next.entry.rendererScript.trim() : '';
  if (!curRenderer && nextRenderer) details.push('entry.rendererScript');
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

/**
 * Installs addon from git hub.
 *
 * @param {{ repoUrl?: unknown, ref?: unknown | null, addonsDir?: unknown, pluginsRootDir?: unknown, profile?: Record<string, unknown>, hostVersion?: unknown, trustedSourcesPath?: unknown | null, trustedSourcesPolicy?: unknown | null, expectedPluginId?: unknown | null, minVersionExclusive?: unknown | null, allowDowngrade?: boolean, existingPluginSources?: unknown | null, disallowPermissionExpansionFrom?: unknown | null, fsPort?: unknown | null, httpsModule?: unknown | null, lookupFn?: unknown | null, fetchJson?: unknown | null, fetchBuffer?: unknown | null, loadRawManifests?: unknown | null, recordDiag?: unknown }} [options]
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
  recordDiag = () => {},
} = {}) {
  const parsed = parseGitHubRepoUrl(repoUrl, ref);
  if (!parsed.ok) {
    return { ok: false, reason: parsed.reason };
  }
  if (!addonsDir || !pluginsRootDir) {
    return { ok: false, reason: 'ERR_HOST_PATHS_UNCONFIGURED' };
  }
  if (
    isUnsafePlatformPath(addonsDir) ||
    isUnsafePlatformPath(pluginsRootDir) ||
    hasUnsafeAncestorDirectory(addonsDir) ||
    hasUnsafeAncestorDirectory(pluginsRootDir)
  ) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }
  const preRootStat = lstatSafeNoFollow(pluginsRootDir);
  if (preRootStat && (preRootStat.isSymbolicLink() || !preRootStat.isDirectory())) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }
  const preAddonsStat = lstatSafeNoFollow(addonsDir);
  if (preAddonsStat && (preAddonsStat.isSymbolicLink() || !preAddonsStat.isDirectory())) {
    return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK' };
  }

  let activePolicy;
  if (trustedSourcesPolicy) {
    try {
      activePolicy = normalizeTrustedSourcesPolicy(trustedSourcesPolicy);
    } catch (err) {
      const code = toSafeClosedErrorCode(err, 'ERR_TRUSTED_SOURCES_CORRUPTED');
      return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
    }
  } else {
    const loadedPolicy = loadTrustedSourcesPolicy(trustedSourcesPath);
    if (!loadedPolicy.ok || !loadedPolicy.policy) {
      const code = loadedPolicy.reason || 'ERR_TRUSTED_SOURCES_READ_FAILED';
      return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
    }
    activePolicy = loadedPolicy.policy;
  }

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

  const activeFsPort = fsPort || createNodeFileSystemPort();
  const { fetchJsonFn, fetchBufferFn } = createGitHubFetchers({ httpsModule, lookupFn, hostVersion, fetchJson, fetchBuffer });

  const resolvedRefInfo = await resolveGitHubSourceRefAndAssets(parsed, {
    fetchJsonFn,
    policy: activePolicy,
  });
  if (!resolvedRefInfo.ok) {
    return { ok: false, reason: resolvedRefInfo.reason };
  }

  const resolvedRef = resolvedRefInfo.ref;
  if (!isValidGitRef(resolvedRef)) {
    return { ok: false, reason: 'ERR_INVALID_GITHUB_REF' };
  }

  const releaseVerify = await verifyReleaseChecksumsAndSignature({
    releaseAssets: resolvedRefInfo.releaseAssets,
    sourceRule: sourceEval,
    policy: activePolicy,
    fetchBufferFn,
  });
  if (!releaseVerify.ok) {
    return { ok: false, reason: releaseVerify.reason };
  }

  const archiveAsset = findMatchingArchiveAsset(parsed, resolvedRefInfo.releaseAssets, resolvedRef);
  const hasPublishedChecksums = Boolean(releaseVerify.checksumsMap && releaseVerify.checksumsMap.size > 0);
  let archiveBuffer = null;
  let archiveSha256 = null;
  let verifiedTier = resolvedRefInfo.isRelease
    ? ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG
    : ASSET_VERIFICATION_TIERS.BRANCH_TARBALL;

  if (archiveAsset) {
    const assetArchiveRes = await fetchBufferFn(archiveAsset.browser_download_url);
    if (!assetArchiveRes || !assetArchiveRes.ok || !assetArchiveRes.buffer) {
      return { ok: false, reason: (assetArchiveRes && assetArchiveRes.reason) || 'ERR_GITHUB_DOWNLOAD_FAILED' };
    }
    const integrityRes = verifyDownloadedAssetIntegrity({
      assetName: archiveAsset.name,
      buffer: assetArchiveRes.buffer,
      releaseAsset: archiveAsset,
      checksumsMap: releaseVerify.checksumsMap,
      requireInChecksums: Boolean(sourceEval.requireSignature || hasPublishedChecksums),
    });
    if (!integrityRes.ok) {
      return { ok: false, reason: integrityRes.reason };
    }
    archiveBuffer = assetArchiveRes.buffer;
    archiveSha256 = integrityRes.sha256;
    if (integrityRes.verifiedByChecksums) {
      verifiedTier = releaseVerify.signatureVerified
        ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
        : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
    } else if (integrityRes.verifiedByDigest) {
      verifiedTier = ASSET_VERIFICATION_TIERS.RELEASE_DIGEST_VERIFIED;
    }
  } else {
    const codeloadCandidates = [`${parsed.repo}-${resolvedRef}.tar.gz`, `${resolvedRef}.tar.gz`];
    const matchedName = codeloadCandidates.find((name) => releaseVerify.checksumsMap && releaseVerify.checksumsMap.has(name));
    if ((sourceEval.requireSignature || hasPublishedChecksums) && !matchedName) {
      return { ok: false, reason: 'ERR_ASSET_CHECKSUM_MISSING' };
    }
    const tarballUrl = `https://codeload.github.com/${parsed.owner}/${parsed.repo}/tar.gz/${resolvedRef.split('/').map(encodeURIComponent).join('/')}`;
    const archiveRes = await fetchBufferFn(tarballUrl);
    if (!archiveRes || !archiveRes.ok || !archiveRes.buffer) {
      return { ok: false, reason: (archiveRes && archiveRes.reason) || 'ERR_GITHUB_DOWNLOAD_FAILED' };
    }
    if (matchedName) {
      const integrityRes = verifyDownloadedAssetIntegrity({
        assetName: matchedName,
        buffer: archiveRes.buffer,
        releaseAsset: null,
        checksumsMap: releaseVerify.checksumsMap,
        requireInChecksums: true,
      });
      if (!integrityRes.ok) {
        return { ok: false, reason: integrityRes.reason };
      }
      archiveSha256 = integrityRes.sha256;
      verifiedTier = releaseVerify.signatureVerified
        ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
        : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
    } else {
      archiveSha256 = sha256Hex(archiveRes.buffer);
    }
    archiveBuffer = archiveRes.buffer;
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-gh-'));
  try {
    const extractDir = path.join(tmpRoot, 'extracted');
    try {
      extractTarGzSafe(archiveBuffer, extractDir);
    } catch (err) {
      const code = toSafeClosedErrorCode(err, 'ERR_ARCHIVE_EXTRACT_FAILED');
      return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }) };
    }

    const foundManifest = discoverManifestFile(extractDir);
    if (!foundManifest) {
      return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN' };
    }

    let manifest;
    try {
      const mRead = readFileBoundedNoFollowSync(foundManifest.filePath, { maxBytes: 512 * 1024, encoding: 'utf8' });
      if (!mRead.ok || typeof mRead.text !== 'string') {
        return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON' };
      }
      manifest = parseSafeJson(mRead.text);
    } catch (_err) {
      return { ok: false, reason: 'ERR_MANIFEST_INVALID_JSON' };
    }

    const idCheck = validatePluginId(manifest && manifest.pluginId);
    if (!idCheck.ok) {
      return { ok: false, reason: 'ERR_GITHUB_NOT_EXTENRA_PLUGIN', detail: idCheck.reason };
    }
    const pluginId = manifest.pluginId.trim();

    if (expectedPluginId && pluginId !== expectedPluginId) {
      return { ok: false, reason: 'ERR_UPDATE_PLUGIN_ID_MISMATCH', pluginId, expectedPluginId };
    }
    const scopedEval = evaluateTrustedSource({ owner: parsed.owner, repo: parsed.repo, pluginId }, activePolicy);
    if (!scopedEval.ok) {
      return { ok: false, reason: scopedEval.reason, pluginId };
    }

    const preCheck = validateAddonManifest(manifest, {
      pluginsRootDir: path.join(tmpRoot, 'plugins'),
      checkFilesExist: false,
      hostProfileId: profile.id,
      hostSurface: profile.surface || null,
      compatibleHostProfiles: profile.compatibleHostProfiles,
      supportedCapabilities: profile.supportedCapabilities,
      forbiddenNetHosts: profile.forbiddenNetHosts,
      hostVersion,
      fsPort: activeFsPort,
    });
    if (!preCheck.ok) {
      return { ok: false, reason: preCheck.reason, pluginId, errors: preCheck.errors };
    }

    const checkInstallCollisionAndDowngrade = (entries) => {
      const existingManifestEntry = entries.find(
        (e) => e && e.manifest && typeof e.manifest.pluginId === 'string' && e.manifest.pluginId.trim() === pluginId
      );
      let sourcesMap = null;
      if (existingPluginSources && typeof existingPluginSources === 'object') {
        sourcesMap =
          existingPluginSources.plugins && typeof existingPluginSources.plugins === 'object'
            ? existingPluginSources.plugins
            : existingPluginSources;
      }
      const boundSource =
        sourcesMap && Object.hasOwn(sourcesMap, pluginId)
          ? sourcesMap[pluginId] || null
          : null;
      if (boundSource && boundSource.owner && boundSource.repo) {
        const expectedSlug = `${boundSource.owner}/${boundSource.repo}`.toLowerCase();
        const incomingSlug = `${parsed.owner}/${parsed.repo}`.toLowerCase();
        if (expectedSlug !== incomingSlug) {
          return {
            ok: false,
            reason: 'ERR_PLUGIN_SOURCE_CONFLICT',
            pluginId,
            existingSource: `${boundSource.owner}/${boundSource.repo}`,
          };
        }
      }
      const existingDirStat = lstatSafeNoFollow(path.join(pluginsRootDir, pluginId));
      if (existingDirStat && (existingDirStat.isSymbolicLink() || !existingDirStat.isDirectory())) {
        return { ok: false, reason: 'ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK', pluginId };
      }
      if (!expectedPluginId && (existingManifestEntry || existingDirStat)) {
        return {
          ok: false,
          reason: 'ERR_PLUGIN_ALREADY_INSTALLED',
          pluginId,
          existingVersion: (existingManifestEntry && existingManifestEntry.manifest && existingManifestEntry.manifest.version) || null,
        };
      }
      const effectiveMinVersion =
        minVersionExclusive ||
        (expectedPluginId && existingManifestEntry && existingManifestEntry.manifest && existingManifestEntry.manifest.version
          ? existingManifestEntry.manifest.version
          : null);
      if (effectiveMinVersion && !allowDowngrade) {
        const cmp = compareSemver(preCheck.manifest.version, effectiveMinVersion);
        if (cmp === null || cmp <= 0) {
          return {
            ok: false,
            reason: 'ERR_UPDATE_DOWNGRADE_BLOCKED',
            pluginId,
            currentVersion: effectiveMinVersion,
            candidateVersion: preCheck.manifest.version,
          };
        }
      }
      return null;
    };

    const readManifests = typeof loadRawManifests === 'function' ? loadRawManifests : readManifestsInDir;
    const existingEntries = readManifests(addonsDir);
    const preCollisionErr = checkInstallCollisionAndDowngrade(existingEntries);
    if (preCollisionErr) return preCollisionErr;

    if (disallowPermissionExpansionFrom) {
      const permCheck = detectManifestPermissionExpansion(disallowPermissionExpansionFrom, preCheck.manifest);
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

    const entry = preCheck.manifest.entry || {};
    if (entry.rendererScript) {
      const targetRendererPath = resolveContainedRelativeFile(extractDir, entry.rendererScript);
      if (!targetRendererPath) {
        return { ok: false, reason: 'ERR_UNSAFE_ENTRY_PATH', pluginId };
      }
      const existingRenderer = lstatSafeNoFollow(targetRendererPath);
      if (!existingRenderer || !existingRenderer.isFile()) {
        const expectedBase = path.basename(targetRendererPath);
        const preferredName =
          preCheck.manifest.update && preCheck.manifest.update.assetName
            ? preCheck.manifest.update.assetName
            : expectedBase;
        const matchingAsset =
          (resolvedRefInfo.releaseAssets || []).find(
            (a) => a && a.name === preferredName && typeof a.browser_download_url === 'string'
          ) ||
          (resolvedRefInfo.releaseAssets || []).find(
            (a) => a && a.name === expectedBase && typeof a.browser_download_url === 'string'
          );
        if (matchingAsset) {
          const assetRes = await fetchBufferFn(matchingAsset.browser_download_url);
          if (assetRes && assetRes.ok && assetRes.buffer && assetRes.buffer.length > 0) {
            const rendererAssetIntegrity = verifyDownloadedAssetIntegrity({
              assetName: matchingAsset.name,
              buffer: assetRes.buffer,
              releaseAsset: matchingAsset,
              checksumsMap: releaseVerify.checksumsMap,
              requireInChecksums: Boolean(sourceEval.requireSignature || hasPublishedChecksums),
            });
            if (!rendererAssetIntegrity.ok) {
              return { ok: false, reason: rendererAssetIntegrity.reason, pluginId };
            }
            if (
              rendererAssetIntegrity.verifiedByDigest &&
              verifiedTier === ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG
            ) {
              verifiedTier = ASSET_VERIFICATION_TIERS.RELEASE_DIGEST_VERIFIED;
            } else if (
              rendererAssetIntegrity.verifiedByChecksums &&
              verifiedTier === ASSET_VERIFICATION_TIERS.TRUSTED_RELEASE_TAG
            ) {
              verifiedTier = releaseVerify.signatureVerified
                ? ASSET_VERIFICATION_TIERS.ED25519_SIGNED
                : ASSET_VERIFICATION_TIERS.RELEASE_CHECKSUM_VERIFIED;
            }
            fs.mkdirSync(path.dirname(targetRendererPath), { recursive: true });
            assertPathTreeNoSymlink(extractDir, targetRendererPath);
            fs.writeFileSync(targetRendererPath, assetRes.buffer, { flag: 'wx' });
          }
        }
        const afterAssetStat = lstatSafeNoFollow(targetRendererPath);
        if (!afterAssetStat || !afterAssetStat.isFile()) {
          return {
            ok: false,
            reason: 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING',
            pluginId,
            missingEntry: entry.rendererScript,
          };
        }
      }
    }

    if (entry.mainHookScript) {
      const targetMainPath = resolveContainedRelativeFile(extractDir, entry.mainHookScript);
      const mainStat = targetMainPath ? lstatSafeNoFollow(targetMainPath) : null;
      if (!mainStat || !mainStat.isFile()) {
        return {
          ok: false,
          reason: 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING',
          pluginId,
          missingEntry: entry.mainHookScript,
        };
      }
    }

    const declaredRendererSha =
      preCheck.manifest.integrity && typeof preCheck.manifest.integrity.rendererSha256 === 'string'
        ? preCheck.manifest.integrity.rendererSha256
        : null;
    if (declaredRendererSha && entry.rendererScript) {
      const rPath = resolveContainedRelativeFile(extractDir, entry.rendererScript);
      const rRead = rPath ? readFileBoundedNoFollowSync(rPath, { maxBytes: 16 * 1024 * 1024 }) : null;
      const actualRSha = rRead && rRead.ok && rRead.buffer ? sha256Hex(rRead.buffer) : null;
      if (actualRSha !== declaredRendererSha) {
        return { ok: false, reason: 'ERR_MANIFEST_INTEGRITY_MISMATCH', pluginId };
      }
    }
    const declaredMainSha =
      preCheck.manifest.integrity && typeof preCheck.manifest.integrity.mainHookBundleSha256 === 'string'
        ? preCheck.manifest.integrity.mainHookBundleSha256
        : null;
    if (declaredMainSha && entry.mainHookScript) {
      const actualMSha = snapshotPluginBundleInMemory(extractDir).bundleSha256;
      if (actualMSha !== declaredMainSha) {
        return { ok: false, reason: 'ERR_MANIFEST_INTEGRITY_MISMATCH', pluginId };
      }
    }

    const stagedPluginsRoot = path.join(tmpRoot, 'plugins');
    const stagedPluginDir = path.join(stagedPluginsRoot, pluginId);
    fs.mkdirSync(stagedPluginsRoot, { recursive: true });
    await renamePathWithRetries(extractDir, stagedPluginDir);

    const fullCheck = validateAddonManifest(manifest, {
      pluginsRootDir: stagedPluginsRoot,
      checkFilesExist: true,
      hostProfileId: profile.id,
      hostSurface: profile.surface || null,
      compatibleHostProfiles: profile.compatibleHostProfiles,
      supportedCapabilities: profile.supportedCapabilities,
      forbiddenNetHosts: profile.forbiddenNetHosts,
      hostVersion,
      fsPort: activeFsPort,
    });
    if (!fullCheck.ok) {
      return { ok: false, reason: fullCheck.reason, pluginId, errors: fullCheck.errors };
    }

    const otherManifests = existingEntries
      .map((e) => e && e.manifest)
      .filter((m) => m && typeof m.pluginId === 'string' && m.pluginId !== pluginId);
    const slotCheck = detectSlotConflicts([...otherManifests, fullCheck.manifest]);
    if (!slotCheck.ok) {
      return {
        ok: false,
        reason: slotCheck.conflicts[0].code,
        pluginId,
        conflicts: slotCheck.conflicts,
      };
    }

    if (isUnsafePlatformPath(pluginsRootDir) || hasUnsafeAncestorDirectory(pluginsRootDir)) {
      return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
    }
    fs.mkdirSync(pluginsRootDir, { recursive: true, mode: 0o700 });
    const pluginsRootStat = lstatSafeNoFollow(pluginsRootDir);
    if (!pluginsRootStat || pluginsRootStat.isSymbolicLink() || !pluginsRootStat.isDirectory() || hasUnsafeAncestorDirectory(pluginsRootDir)) {
      return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
    }

    const targetPluginDir = path.join(pluginsRootDir, pluginId);
    let syncLock = null;
    try {
      syncLock = acquirePluginSyncLock(pluginsRootDir, pluginId);
    } catch (lockErr) {
      const code = toSafeClosedErrorCode(lockErr, 'ERR_PLUGIN_SYNC_LOCK_BUSY');
      return {
        ok: false,
        reason: code,
        diagnostic: normalizeHostDiagnostic({ code }),
        pluginId,
      };
    }

    try {
      const lockedEntries = readManifests(addonsDir);
      const lockedCollisionErr = checkInstallCollisionAndDowngrade(lockedEntries);
      if (lockedCollisionErr) return lockedCollisionErr;
      try {
        await syncPluginDirectoryPreservingData(stagedPluginDir, targetPluginDir, { lockHeld: true });
        assertPathTreeNoSymlink(pluginsRootDir, targetPluginDir);
      } catch (err) {
        const code = toSafeClosedErrorCode(err, 'ERR_PLUGIN_INSTALL_COPY_FAILED');
        return { ok: false, reason: code, diagnostic: normalizeHostDiagnostic({ code }), pluginId };
      }

      if (isUnsafePlatformPath(addonsDir) || hasUnsafeAncestorDirectory(addonsDir)) {
        return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
      }
      fs.mkdirSync(addonsDir, { recursive: true, mode: 0o700 });
      const addonsDirStat = lstatSafeNoFollow(addonsDir);
      if (!addonsDirStat || addonsDirStat.isSymbolicLink() || !addonsDirStat.isDirectory() || hasUnsafeAncestorDirectory(addonsDir)) {
        return { ok: false, reason: 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK', pluginId };
      }
      const targetManifestPath = path.join(addonsDir, `${pluginId}.json`);
      const targetManifestRel = path.relative(path.resolve(addonsDir), path.resolve(targetManifestPath));
      if (!targetManifestRel || targetManifestRel.startsWith('..') || path.isAbsolute(targetManifestRel) || targetManifestRel.includes(path.sep)) {
        return { ok: false, reason: CORE_ERROR_CODES.INVALID_PLUGIN_ID, pluginId };
      }

      for (let i = 0; i < lockedEntries.length; i += 1) {
        const existing = lockedEntries[i];
        if (
          existing &&
          existing.manifest &&
          existing.manifest.pluginId === pluginId &&
          path.resolve(existing.source) !== path.resolve(targetManifestPath)
        ) {
          const dupRel = path.relative(path.resolve(addonsDir), path.resolve(existing.source));
          if (dupRel && !dupRel.startsWith('..') && !path.isAbsolute(dupRel) && !dupRel.includes(path.sep)) {
            try {
              if (lstatSafeNoFollow(existing.source)) fs.unlinkSync(existing.source);
            } catch (_rmErr) {}
          }
        }
      }

      writeAtomicUtf8File(targetManifestPath, JSON.stringify(manifest, null, 2) + '\n');
    } finally {
      releasePluginSyncLock(syncLock);
    }

    let liveRendererSha256 = null;
    if (entry.rendererScript) {
      const liveRendererPath = resolveContainedRelativeFile(targetPluginDir, entry.rendererScript);
      if (liveRendererPath) {
        const liveRead = readFileBoundedNoFollowSync(liveRendererPath, { maxBytes: 16 * 1024 * 1024 });
        if (liveRead.ok && liveRead.buffer) {
          liveRendererSha256 = sha256Hex(liveRead.buffer);
        }
      }
    }

    let mainHookBundleSha256 = null;
    if (entry.mainHookScript) {
      try {
        mainHookBundleSha256 = snapshotPluginBundleInMemory(targetPluginDir).bundleSha256;
      } catch (_snapErr) {
        mainHookBundleSha256 = null;
      }
    }

    recordDiag(DIAGNOSTIC_LOG_LEVELS.INFO, 'GITHUB_ADDON_INSTALLED', `${pluginId}@${fullCheck.manifest.version} from ${parsed.owner}/${parsed.repo}@${resolvedRef} (${verifiedTier})`);

    return {
      ok: true,
      reason: null,
      pluginId,
      displayName: fullCheck.manifest.displayName || pluginId,
      version: fullCheck.manifest.version || '0.0.0',
      trustLevel: fullCheck.trustLevel,
      requiresTrustApproval: Boolean(fullCheck.requiresTrustApproval),
      liveRendererSha256,
      mainHookBundleSha256,
      manifestFileName: foundManifest.fileName,
      manifestPath: path.join(addonsDir, `${pluginId}.json`),
      pluginDir: targetPluginDir,
      verifiedTier,
      signatureVerified: Boolean(releaseVerify.signatureVerified),
      assetSha256: archiveSha256,
      releaseTag: resolvedRefInfo.isRelease ? resolvedRef : null,
      releaseUrl: resolvedRefInfo.releaseUrl || null,
      source: {
        owner: parsed.owner,
        repo: parsed.repo,
        ref: resolvedRef,
        url: parsed.repoUrl,
      },
    };
  } finally {
    try {
      await removePathWithRetries(tmpRoot, { maxRetries: 6, retryDelayMs: 50, bottomUpDelaysMs: [25, 50, 100] });
    } catch (_cleanupErr) {}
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
