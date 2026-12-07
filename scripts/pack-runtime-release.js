'use strict';

/**
 * Deterministic Extenra Runtime Release Packager (v3.7.0).
 *
 * Produces release artifacts ready for trusted auto-update verification:
 *   1. `extenra-runtime-v<version>.tar.gz` — deterministic USTAR archive containing
 *      `package.json` + verified `dist/runtime/` tree (zero external tar binary needed).
 *   2. `antigravity-remote-host.lib.js` — host-only remote bundle from `build-remote.js`.
 *   3. `SHA256SUMS.txt` — canonical lowercase SHA-256 sums for all release assets.
 *   4. Optional `SHA256SUMS.txt.sig` — detached Ed25519 signature (base64) when
 *      `--sign-key <ed25519-private-pem>` is provided.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { buildHostLibrarySource } = require('./build-remote');
const { verifyDistRuntimeTreeIntegrity } = require('../src/runtime/main/host-self-updater');

const REPO_ROOT = path.resolve(__dirname, '..');

function writeTarHeader({ name, size = 0, typeflag = '0', mode = '0000644' }) {
  let tarName = name;
  let tarPrefix = '';
  if (Buffer.byteLength(tarName, 'utf8') > 100) {
    const slash = tarName.lastIndexOf('/');
    if (slash > 0 && slash <= 155 && Buffer.byteLength(tarName.slice(slash + 1), 'utf8') <= 100) {
      tarPrefix = tarName.slice(0, slash);
      tarName = tarName.slice(slash + 1);
    }
  }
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
 *
 * @param {Array<{ name: string, content: Buffer | string }>} entries
 * @returns {Buffer}
 */
function buildDeterministicTarGz(entries) {
  const chunks = [];
  const sorted = entries.toSorted((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (let i = 0; i < sorted.length; i += 1) {
    const ent = sorted[i];
    const data = ent.content ? (Buffer.isBuffer(ent.content) ? ent.content : Buffer.from(ent.content, 'utf8')) : Buffer.alloc(0);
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

function collectRuntimeEntries(distRuntimeDir, prefix) {
  const out = [];
  function walk(dir) {
    const items = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (let i = 0; i < items.length; i += 1) {
      const ent = items[i];
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile()) {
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
 * Verifies `dist/runtime/` integrity and emits release tarball, host-only remote library, `SHA256SUMS.txt`, and optional signature.
 *
 * @param {{ repoRoot?: string, outDir: string, privateKeyPem?: string | null }} [options]
 * @returns {{ ok: boolean, version: string, buildSha8: string, buildSha256: string, outDir: string, tarballName: string, tarballPath: string, tarballSha256: string, remoteLibName: string, remoteLibPath: string, remoteLibSha256: string, checksumPath: string, sigPath: string | null }}
 */
function packRuntimeRelease({
  repoRoot = REPO_ROOT,
  outDir,
  privateKeyPem = null,
} = {}) {
  if (!outDir) {
    throw new Error('ERR_MISSING_OUT_DIR');
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const version = String(pkg.version || '').trim();
  const distRuntimeDir = path.join(repoRoot, 'dist', 'runtime');

  const integrity = verifyDistRuntimeTreeIntegrity(distRuntimeDir);
  if (!integrity.ok) {
    throw new Error(`ERR_DIST_RUNTIME_INTEGRITY:${integrity.reason}`);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const rootPrefix = `extenra-runtime-v${version}`;
  const entries = [
    {
      name: `${rootPrefix}/package.json`,
      content: Buffer.from(JSON.stringify({ name: pkg.name, version }, null, 2) + '\n', 'utf8'),
    },
    ...collectRuntimeEntries(distRuntimeDir, rootPrefix),
  ];

  const tarballName = `extenra-runtime-v${version}.tar.gz`;
  const tarballPath = path.join(outDir, tarballName);
  const tarGzBuf = buildDeterministicTarGz(entries);
  fs.writeFileSync(tarballPath, tarGzBuf);

  const remoteLibName = 'antigravity-remote-host.lib.js';
  const remoteLibPath = path.join(outDir, remoteLibName);
  const remoteLibSrc = buildHostLibrarySource();
  fs.writeFileSync(remoteLibPath, remoteLibSrc, 'utf8');

  const shaTar = crypto.hash('sha256', tarGzBuf, 'hex');
  const shaRemote = crypto.hash('sha256', remoteLibSrc, 'hex');

  const checksumLines = [
    `${shaRemote}  ${remoteLibName}`,
    `${shaTar}  ${tarballName}`,
  ].join('\n') + '\n';

  const checksumPath = path.join(outDir, 'SHA256SUMS.txt');
  fs.writeFileSync(checksumPath, checksumLines, 'utf8');

  let sigPath = null;
  if (privateKeyPem) {
    const keyObj = crypto.createPrivateKey(privateKeyPem);
    const sig = crypto.sign(null, Buffer.from(checksumLines, 'utf8'), keyObj);
    sigPath = path.join(outDir, 'SHA256SUMS.txt.sig');
    fs.writeFileSync(sigPath, sig.toString('base64') + '\n', 'utf8');
  }

  return {
    ok: true,
    version,
    buildSha8: integrity.buildSha8,
    buildSha256: integrity.buildSha256,
    outDir,
    tarballName,
    tarballPath,
    tarballSha256: shaTar,
    remoteLibName,
    remoteLibPath,
    remoteLibSha256: shaRemote,
    checksumPath,
    sigPath,
  };
}

function main() {
  const args = process.argv.slice(2);
  let outDir = path.join(REPO_ROOT, 'dist', 'release');
  let signKeyPath = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--out-dir' && args[i + 1]) outDir = path.resolve(args[++i]);
    else if (args[i] === '--sign-key' && args[i + 1]) signKeyPath = path.resolve(args[++i]);
  }
  const privateKeyPem = signKeyPath ? fs.readFileSync(signKeyPath, 'utf8') : null;
  const res = packRuntimeRelease({ outDir, privateKeyPem });
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
}

if (require.main === module) {
  main();
}

module.exports = {
  buildDeterministicTarGz,
  packRuntimeRelease,
};
