'use strict';

/**
 * Deterministic Extenra Runtime Release Packager (v6.0.0).
 *
 * Produces release artifacts ready for trusted auto-update verification and 1-Click Hub parity:
 *   1. `extenra-runtime-v<version>.tar.gz` — deterministic USTAR archive containing
 *      `package.json` + verified `dist/runtime/` tree (zero external tar binary needed).
 *   2. `antigravity-remote-host.lib.js` — host-only remote library from `build-remote.js`.
 *   3. `antigravity-remote-host.user.js` & `.meta.js` — host-only Remote Web Userscript.
 *   4. `antigravity-curated-all-in-one.user.js` & `.meta.js` — Safari-compatible curated Userscript.
 *   5. `SHA256SUMS.txt` — canonical lowercase SHA-256 sums for all release assets.
 *   6. Optional `SHA256SUMS.txt.sig` — detached Ed25519 signature (base64) when
 *      `--sign-key <ed25519-private-pem>` is provided.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const {
  buildHostLibrarySource,
  buildUserscriptMetaHeader,
  buildUserscriptSource,
} = require('./build-remote');
const {
  buildCuratedAllInOneMetaHeader,
  buildCuratedAllInOneUserscript,
} = require('./build-hub');
const { verifyDistRuntimeTreeIntegrity } = require('../src/runtime/main/host-self-updater');
const {
  isUnsafePlatformPath,
  lstatSafeNoFollow,
  statNlinkExceedsOne,
  hasUnsafeAncestorDirectory,
  readFileBoundedNoFollowSync,
} = require('../src/adapters/fs-safety');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_RELEASE_BASE = 'https://github.com/jaeseongs95/extenra/releases/latest/download';
const WIN_RESERVED_TAR_SEG_RE = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|CLOCK\$|COM[1-9]|LPT[1-9])$/i;

function isReservedTarSegment(seg) {
  let end = seg.length;
  while (end > 0 && (seg[end - 1] === '.' || seg[end - 1] === ' ')) end -= 1;
  const dot = seg.slice(0, end).indexOf('.');
  let baseEnd = dot === -1 ? end : dot;
  while (baseEnd > 0 && (seg[baseEnd - 1] === '.' || seg[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WIN_RESERVED_TAR_SEG_RE.test(seg.slice(0, baseEnd));
}

function validateTarEntryName(rawName, seenNames) {
  if (typeof rawName !== 'string' || !rawName) {
    throw new Error('ERR_INVALID_TAR_ENTRY_NAME:empty');
  }
  if (rawName.includes('\0') || rawName.includes('\\') || rawName.startsWith('/') || rawName.endsWith('/')) {
    throw new Error(`ERR_INVALID_TAR_ENTRY_NAME:${rawName}`);
  }
  if (/^[a-zA-Z]:/.test(rawName)) {
    throw new Error(`ERR_INVALID_TAR_ENTRY_NAME:${rawName}`);
  }
  const segments = rawName.split('/');
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === '.' || seg === '..' || isReservedTarSegment(seg)) {
      throw new Error(`ERR_INVALID_TAR_ENTRY_NAME:${rawName}`);
    }
  }
  if (seenNames.has(rawName)) {
    throw new Error(`ERR_DUPLICATE_TAR_ENTRY:${rawName}`);
  }
  seenNames.add(rawName);
  return rawName;
}

function splitUstarPathUtf8(name) {
  const totalBytes = Buffer.byteLength(name, 'utf8');
  if (totalBytes <= 100) {
    return { tarPrefix: '', tarName: name };
  }
  let searchEnd = name.length - 1;
  while (searchEnd > 0) {
    const slash = name.lastIndexOf('/', searchEnd);
    if (slash <= 0) break;
    const prefix = name.slice(0, slash);
    const suffix = name.slice(slash + 1);
    const prefixBytes = Buffer.byteLength(prefix, 'utf8');
    const suffixBytes = Buffer.byteLength(suffix, 'utf8');
    if (prefixBytes > 0 && prefixBytes <= 155 && suffixBytes > 0 && suffixBytes <= 100) {
      return { tarPrefix: prefix, tarName: suffix };
    }
    searchEnd = slash - 1;
  }
  throw new Error(`ERR_TAR_PATH_TOO_LONG:${name}`);
}

function writeTarHeader({ name, size = 0, typeflag = '0', mode = '0000644' }) {
  const { tarPrefix, tarName } = splitUstarPathUtf8(name);
  const hdr = Buffer.alloc(512, 0);
  hdr.write(tarName, 0, 100, 'utf8');
  hdr.write(`${mode}\0`, 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  if (tarPrefix) hdr.write(tarPrefix, 345, 155, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return hdr;
}

/**
 * Builds a deterministic gzip-compressed USTAR archive buffer from in-memory `{ name, content }` entries.
 * Fails closed on traversal, absolute paths, backslashes, NUL bytes, reserved Windows names,
 * duplicate names, or UTF-8 paths that cannot fit within POSIX USTAR 155+100 byte bounds.
 *
 * @param {Array<{ name: string, content: Buffer | string }>} entries
 * @returns {Buffer}
 */
function buildDeterministicTarGz(entries) {
  if (!Array.isArray(entries)) {
    throw new Error('ERR_INVALID_TAR_ENTRIES');
  }
  const seenNames = new Set();
  const validated = [];
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    if (!ent || typeof ent !== 'object') {
      throw new Error('ERR_INVALID_TAR_ENTRY');
    }
    const safeName = validateTarEntryName(ent.name, seenNames);
    validated.push({ name: safeName, content: ent.content });
  }
  const chunks = [];
  const sorted = validated.toSorted((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  for (let i = 0; i < sorted.length; i += 1) {
    const ent = sorted[i];
    let data = Buffer.alloc(0);
    if (ent.content) {
      data = Buffer.isBuffer(ent.content) ? ent.content : Buffer.from(ent.content, 'utf8');
    }
    chunks.push(writeTarHeader({ name: ent.name, size: data.length, typeflag: '0' }));
    if (data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  const gz = zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
  if (gz.length >= 10) {
    gz[4] = 0x00;
    gz[5] = 0x00;
    gz[6] = 0x00;
    gz[7] = 0x00;
    gz[9] = 0x03;
  }
  return gz;
}

function writeReleaseFileSafe(filePath, data) {
  if (isUnsafePlatformPath(filePath)) {
    throw new Error(`ERR_UNSAFE_RELEASE_OUTPUT_PATH:${String(filePath)}`);
  }
  const resolved = path.resolve(filePath);
  if (hasUnsafeAncestorDirectory(resolved)) {
    throw new Error(`ERR_UNSAFE_RELEASE_OUTPUT_PATH:SYMLINK_ANCESTOR`);
  }
  const existing = lstatSafeNoFollow(resolved, fs, { bigint: true });
  if (existing && (existing.isSymbolicLink() || !existing.isFile() || statNlinkExceedsOne(existing))) {
    throw new Error(`ERR_UNSAFE_RELEASE_OUTPUT_PATH:SYMLINK_OR_HARDLINK`);
  }
  const tmpPath = `${resolved}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  let fd = null;
  let closed = false;
  try {
    fd = fs.openSync(tmpPath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600);
    fs.writeFileSync(fd, data);
    closed = true;
    fs.closeSync(fd);
    fs.renameSync(tmpPath, resolved);
  } catch (err) {
    if (fd !== null && !closed) {
      try {
        fs.closeSync(fd);
      } catch (closeErr) {
        if (closeErr && closeErr.code !== 'EBADF') {
          process.stderr.write(`[pack-runtime-release] cleanup closeSync warning: ${closeErr.message || String(closeErr)}\n`);
        }
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch (unlinkErr) {
      if (unlinkErr && unlinkErr.code !== 'ENOENT') {
        process.stderr.write(`[pack-runtime-release] cleanup unlinkSync warning: ${unlinkErr.message || String(unlinkErr)}\n`);
      }
    }
    throw err;
  }
}

function collectRuntimeEntries(distRuntimeDir, prefix) {
  const out = [];
  function walk(dir) {
    const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (let i = 0; i < items.length; i += 1) {
      const ent = items[i];
      const full = path.join(dir, ent.name);
      const st = lstatSafeNoFollow(full, fs, { bigint: true });
      if (!st || st.isSymbolicLink()) {
        throw new Error(`ERR_UNSAFE_RUNTIME_ENTRY:SYMLINK:${ent.name}`);
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (st.isFile()) {
        if (statNlinkExceedsOne(st)) {
          throw new Error(`ERR_UNSAFE_RUNTIME_ENTRY:HARDLINK:${ent.name}`);
        }
        const rel = path.relative(distRuntimeDir, full).replace(/\\/g, '/');
        out.push({
          name: `${prefix}/dist/runtime/${rel}`,
          content: fs.readFileSync(full),
        });
      }
    }
  }
  walk(distRuntimeDir);
  return out;
}

/**
 * Verifies `dist/runtime/` integrity and emits release tarball, host-only remote library & userscript,
 * curated all-in-one userscript, `SHA256SUMS.txt`, and optional Ed25519 signature.
 *
 * @param {{ repoRoot?: string, outDir: string, privateKeyPem?: string | null, releaseBaseUrl?: string }} [options]
 * @returns {Record<string, unknown>}
 */
function packRuntimeRelease({
  repoRoot = REPO_ROOT,
  outDir,
  privateKeyPem = null,
  releaseBaseUrl = DEFAULT_RELEASE_BASE,
} = {}) {
  if (!outDir || typeof outDir !== 'string' || !outDir.trim()) {
    throw new Error('ERR_MISSING_OUT_DIR');
  }
  if (isUnsafePlatformPath(outDir) || isUnsafePlatformPath(repoRoot)) {
    throw new Error('ERR_UNSAFE_RELEASE_PATH');
  }
  const resolvedOutDir = path.resolve(outDir);
  const resolvedRepoRoot = path.resolve(repoRoot);
  if (hasUnsafeAncestorDirectory(resolvedOutDir) || hasUnsafeAncestorDirectory(resolvedRepoRoot)) {
    throw new Error('ERR_UNSAFE_RELEASE_PATH:SYMLINK_ANCESTOR');
  }
  const pkgRead = readFileBoundedNoFollowSync(path.join(resolvedRepoRoot, 'package.json'), {
    maxBytes: 1024 * 1024,
    encoding: 'utf8',
  });
  if (!pkgRead.ok || typeof pkgRead.text !== 'string') {
    throw new Error(`ERR_PACKAGE_JSON_READ_FAILED:${pkgRead.kind || 'UNREADABLE'}`);
  }
  const pkg = JSON.parse(pkgRead.text);
  const version = typeof pkg?.version === 'string' ? pkg.version.trim() : '';
  if (!version) {
    throw new Error('ERR_INVALID_PACKAGE_VERSION');
  }
  const distRuntimeDir = path.join(resolvedRepoRoot, 'dist', 'runtime');

  const integrity = verifyDistRuntimeTreeIntegrity(distRuntimeDir);
  if (!integrity.ok) {
    throw new Error(`ERR_DIST_RUNTIME_INTEGRITY:${integrity.reason}`);
  }
  if (resolvedRepoRoot !== REPO_ROOT) {
    throw new Error('ERR_PACK_REPO_ROOT_MISMATCH');
  }

  const outStat = lstatSafeNoFollow(resolvedOutDir);
  if (outStat && (outStat.isSymbolicLink() || !outStat.isDirectory())) {
    throw new Error('ERR_UNSAFE_RELEASE_PATH:OUT_DIR_INVALID');
  }
  fs.mkdirSync(resolvedOutDir, { recursive: true });

  const rootPrefix = `extenra-runtime-v${version}`;
  const entries = [
    {
      name: `${rootPrefix}/package.json`,
      content: Buffer.from(JSON.stringify({ name: pkg.name, version }, null, 2) + '\n', 'utf8'),
    },
    ...collectRuntimeEntries(distRuntimeDir, rootPrefix),
  ];

  const tarballName = `extenra-runtime-v${version}.tar.gz`;
  const tarballPath = path.join(resolvedOutDir, tarballName);
  const tarGzBuf = buildDeterministicTarGz(entries);
  writeReleaseFileSafe(tarballPath, tarGzBuf);

  const remoteLibName = 'antigravity-remote-host.lib.js';
  const remoteLibPath = path.join(resolvedOutDir, remoteLibName);
  const remoteLibSrc = buildHostLibrarySource();
  writeReleaseFileSafe(remoteLibPath, Buffer.from(remoteLibSrc, 'utf8'));

  const hostOnlyUserscriptName = 'antigravity-remote-host.user.js';
  const hostOnlyUserscriptPath = path.join(resolvedOutDir, hostOnlyUserscriptName);
  const hostOnlyMetaName = 'antigravity-remote-host.meta.js';
  const hostOnlyMetaPath = path.join(resolvedOutDir, hostOnlyMetaName);
  const hostOnlyMetaSrc = buildUserscriptMetaHeader({
    version,
    updateBaseUrl: releaseBaseUrl,
    userscriptFileName: hostOnlyUserscriptName,
    metaFileName: hostOnlyMetaName,
  });
  const hostOnlyUserscriptSrc = buildUserscriptSource(remoteLibSrc, {
    version,
    updateBaseUrl: releaseBaseUrl,
    userscriptFileName: hostOnlyUserscriptName,
    metaFileName: hostOnlyMetaName,
  });
  writeReleaseFileSafe(hostOnlyUserscriptPath, Buffer.from(hostOnlyUserscriptSrc, 'utf8'));
  writeReleaseFileSafe(hostOnlyMetaPath, Buffer.from(hostOnlyMetaSrc, 'utf8'));

  const curatedUserscriptName = 'antigravity-curated-all-in-one.user.js';
  const curatedUserscriptPath = path.join(resolvedOutDir, curatedUserscriptName);
  const curatedMetaName = 'antigravity-curated-all-in-one.meta.js';
  const curatedMetaPath = path.join(resolvedOutDir, curatedMetaName);
  const curatedMetaSrc = buildCuratedAllInOneMetaHeader({
    version,
    updateBaseUrl: releaseBaseUrl,
  });
  const curatedUserscriptSrc = buildCuratedAllInOneUserscript({
    version,
    updateBaseUrl: releaseBaseUrl,
  });
  writeReleaseFileSafe(curatedUserscriptPath, Buffer.from(curatedUserscriptSrc, 'utf8'));
  writeReleaseFileSafe(curatedMetaPath, Buffer.from(curatedMetaSrc, 'utf8'));

  const shaTar = crypto.hash('sha256', tarGzBuf, 'hex');
  const shaRemote = crypto.hash('sha256', remoteLibSrc, 'hex');
  const shaHostOnlyUser = crypto.hash('sha256', hostOnlyUserscriptSrc, 'hex');
  const shaHostOnlyMeta = crypto.hash('sha256', hostOnlyMetaSrc, 'hex');
  const shaCuratedUser = crypto.hash('sha256', curatedUserscriptSrc, 'hex');
  const shaCuratedMeta = crypto.hash('sha256', curatedMetaSrc, 'hex');

  const assetShas = [
    { name: curatedMetaName, sha256: shaCuratedMeta },
    { name: curatedUserscriptName, sha256: shaCuratedUser },
    { name: remoteLibName, sha256: shaRemote },
    { name: hostOnlyMetaName, sha256: shaHostOnlyMeta },
    { name: hostOnlyUserscriptName, sha256: shaHostOnlyUser },
    { name: tarballName, sha256: shaTar },
  ].sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));

  const checksumLines = assetShas.map((a) => `${a.sha256}  ${a.name}`).join('\n') + '\n';
  const checksumPath = path.join(resolvedOutDir, 'SHA256SUMS.txt');
  writeReleaseFileSafe(checksumPath, Buffer.from(checksumLines, 'utf8'));

  let sigPath = null;
  if (privateKeyPem) {
    const keyObj = crypto.createPrivateKey(privateKeyPem);
    const sig = crypto.sign(null, Buffer.from(checksumLines, 'utf8'), keyObj);
    sigPath = path.join(resolvedOutDir, 'SHA256SUMS.txt.sig');
    writeReleaseFileSafe(sigPath, Buffer.from(sig.toString('base64') + '\n', 'utf8'));
  }

  return {
    ok: true,
    version,
    buildSha8: integrity.buildSha8,
    buildSha256: integrity.buildSha256,
    outDir: resolvedOutDir,
    tarballName,
    tarballPath,
    tarballSha256: shaTar,
    remoteLibName,
    remoteLibPath,
    remoteLibSha256: shaRemote,
    hostOnlyUserscriptName,
    hostOnlyUserscriptPath,
    hostOnlyUserscriptSha256: shaHostOnlyUser,
    hostOnlyMetaName,
    hostOnlyMetaPath,
    hostOnlyMetaSha256: shaHostOnlyMeta,
    curatedUserscriptName,
    curatedUserscriptPath,
    curatedUserscriptSha256: shaCuratedUser,
    curatedMetaName,
    curatedMetaPath,
    curatedMetaSha256: shaCuratedMeta,
    assets: assetShas,
    checksumPath,
    sigPath,
  };
}

function parseCliArgs(argv) {
  let outDir = path.join(REPO_ROOT, 'dist', 'release');
  let signKeyPath = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir' || arg === '--sign-key') {
      const nextVal = argv[i + 1];
      if (typeof nextVal !== 'string' || !nextVal || nextVal.startsWith('-')) {
        const err = new Error(`ERR_MISSING_CLI_FLAG_VALUE:${arg}`);
        err.code = 'ERR_MISSING_CLI_FLAG_VALUE';
        throw err;
      }
      if (arg === '--out-dir') outDir = nextVal;
      else signKeyPath = nextVal;
      i += 1;
    } else {
      const err = new Error(`ERR_UNKNOWN_CLI_FLAG:${String(arg)}`);
      err.code = 'ERR_UNKNOWN_CLI_FLAG';
      throw err;
    }
  }
  return { outDir, signKeyPath };
}

function main() {
  const { outDir, signKeyPath } = parseCliArgs(process.argv.slice(2));
  let privateKeyPem = null;
  if (signKeyPath) {
    if (isUnsafePlatformPath(signKeyPath)) {
      throw new Error('ERR_UNSAFE_SIGN_KEY_PATH');
    }
    const resolvedKey = path.resolve(signKeyPath);
    if (hasUnsafeAncestorDirectory(resolvedKey)) {
      throw new Error('ERR_UNSAFE_SIGN_KEY_PATH:SYMLINK_ANCESTOR');
    }
    const keyRead = readFileBoundedNoFollowSync(resolvedKey, { maxBytes: 64 * 1024, encoding: 'utf8' });
    if (!keyRead.ok || typeof keyRead.text !== 'string') {
      throw new Error(`ERR_SIGN_KEY_READ_FAILED:${keyRead.kind || 'UNREADABLE'}`);
    }
    privateKeyPem = keyRead.text;
  }
  const res = packRuntimeRelease({ outDir, privateKeyPem });
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
}

if (require.main === module) {
  main();
}

module.exports = {
  buildDeterministicTarGz,
  packRuntimeRelease,
  parseCliArgs,
};
