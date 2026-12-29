'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const {
  isValidGitHubOwner,
  parseRepoSlug,
  parseEd25519PublicKey,
  createDefaultTrustedSourcesPolicy,
  normalizeTrustedSourcesPolicy,
  loadTrustedSourcesPolicy,
  saveTrustedSourcesPolicyAtomic,
  updateTrustedSourcesPolicy,
  evaluateTrustedSource,
  verifyGitHubReleaseMetadata,
  isChecksumAssetName,
  parseSha256SumsText,
  verifyEd25519Signature,
  findChecksumAndSigAssets,
  checkGitHubAssetDigest,
  verifyReleaseChecksumsAndSignature,
  verifyDownloadedAssetIntegrity,
} = require('../../src/runtime/main/trusted-asset-verifier');

const {
  parseGitHubRepoUrl,
  requestGitHubUrl,
  createGitHubFetchers,
  extractTarGzSafe,
  installAddonFromGitHub,
  assertPathTreeNoSymlink,
  writeAtomicUtf8File,
  removePathWithRetries,
  syncPluginDirectoryPreservingData,
  detectManifestPermissionExpansion,
} = require('../../src/runtime/main/github-addon-installer');

const {
  normalizeTagToSemver,
  checkHostUpdate,
  verifyDistRuntimeTreeIntegrity,
  patchLoaderShimVersionAndRuntime,
  applyHostUpdate,
} = require('../../src/runtime/main/host-self-updater');

const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const LINK_TYPE_DIR = process.platform === 'win32' ? 'junction' : 'dir';
const DESKTOP_PROFILE = {
  id: 'antigravity-desktop',
  compatibleHostProfiles: ['antigravity-desktop'],
  supportedCapabilities: ['renderer', 'mainHook'],
};

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function generateEd25519Pair() {
  return crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
}

function signEd25519Raw(contentBufOrStr, privateKeyPem) {
  const buf = Buffer.isBuffer(contentBufOrStr) ? contentBufOrStr : Buffer.from(contentBufOrStr, 'utf8');
  return crypto.sign(null, buf, crypto.createPrivateKey(privateKeyPem));
}

function signEd25519Base64(contentStr, privateKeyPem) {
  const sig = signEd25519Raw(contentStr, privateKeyPem);
  return Buffer.from(sig.toString('base64') + '\n', 'utf8');
}

function makeTarHeader({ name, size = 0, typeflag = '0', rawSizeField = null }) {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(name.slice(0, 100), 0, 'utf8');
  hdr.write('0000644\0', 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  if (rawSizeField) {
    rawSizeField.copy(hdr, 124);
  } else {
    hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  }
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return hdr;
}

function buildCustomTarGz(entries) {
  const chunks = [];
  for (const ent of entries) {
    const data = ent.content !== undefined
      ? (Buffer.isBuffer(ent.content) ? ent.content : Buffer.from(ent.content, 'utf8'))
      : Buffer.alloc(0);
    chunks.push(
      makeTarHeader({
        name: ent.name,
        size: ent.size !== undefined ? ent.size : (ent.typeflag === '5' ? 0 : data.length),
        typeflag: ent.typeflag || '0',
        rawSizeField: ent.rawSizeField || null,
      })
    );
    if (ent.typeflag !== '5' && data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function createFakeHttps(responderFn) {
  return {
    request(options, cb) {
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = (err) => {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit('error', err));
      };
      req.end = () => {
        queueMicrotask(() => responderFn(options, req, cb));
      };
      return req;
    },
  };
}

function emitHttpsResponse(cb, { statusCode = 200, headers = {}, chunks = [], emitResError = false }) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  res.resume = () => {};
  cb(res);
  queueMicrotask(() => {
    for (const c of chunks) res.emit('data', c);
    if (emitResError) {
      res.emit('error', new Error('simulated stream error'));
    } else {
      res.emit('end');
    }
  });
}

function makeRestrictedManifest(pluginId, version = '1.0.0', extra = {}) {
  return {
    schemaVersion: 4,
    pluginId,
    displayName: `Plugin ${pluginId}`,
    version,
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    ...extra,
  };
}

function makePluginTarGz(manifest, { rendererCode = 'module.exports = () => 1;\n', extraFiles = [], omitRenderer = false } = {}) {
  const files = [
    { name: `${manifest.pluginId}-v${manifest.version}/addon-manifest.json`, content: JSON.stringify(manifest) },
  ];
  if (!omitRenderer) {
    files.push({ name: `${manifest.pluginId}-v${manifest.version}/src/index.js`, content: rendererCode });
  }
  for (const ef of extraFiles) {
    files.push({ name: `${manifest.pluginId}-v${manifest.version}/${ef.rel}`, content: ef.content });
  }
  return buildDeterministicTarGz(files);
}

function buildFakeRuntimeArchive({ version = '3.8.0', overrideInitMain = null, includePackageJson = true, pkgVersion = null, prefix = 'dist/runtime' } = {}) {
  const files = {
    'main/init-main.js': overrideInitMain || `'use strict'; module.exports = { version: '${version}' };\n`,
    'preload/preload-bridge.cjs': "'use strict';\n",
    'renderer/kernel-bundle.cjs': "globalThis.__addonHostKernel = { boot() {} };\n",
    'tools/build-remote-cli.cjs': "'use strict';\n",
  };
  const manifestFiles = {};
  const hasher = crypto.createHash('sha256');
  const keys = Object.keys(files).sort();
  for (const rel of keys) {
    const hex = sha256(files[rel]);
    manifestFiles[rel] = hex;
    hasher.update(`${rel}\0${hex}\n`, 'utf8');
  }
  const buildSha256 = hasher.digest('hex');
  const buildSha8 = buildSha256.slice(0, 8);
  const buildManifest = {
    schemaVersion: 1,
    buildSha8,
    buildSha256,
    fileCount: keys.length,
    files: manifestFiles,
  };

  const tarEntries = [];
  if (includePackageJson) {
    tarEntries.push({
      name: `extenra-v${version}/package.json`,
      content: JSON.stringify({ name: 'extenra', version: pkgVersion || version }),
    });
  }
  const pfx = prefix ? `extenra-v${version}/${prefix}/` : `extenra-v${version}/`;
  tarEntries.push({ name: `${pfx}build-manifest.json`, content: JSON.stringify(buildManifest, null, 2) });
  for (const rel of keys) {
    tarEntries.push({ name: `${pfx}${rel}`, content: files[rel] });
  }
  const tarBuf = buildDeterministicTarGz(tarEntries);
  return { tarBuf, buildSha8, buildSha256, buildManifest };
}

function writeValidLoaderShim(hostDataDir, { hostVersion = '3.7.0', buildSha8 = '11223344' } = {}) {
  const loaderPath = path.join(hostDataDir, 'addon-host-loader.js');
  const shim = buildHostLoaderScriptSource(
    {
      HOST_DATA_DIR: hostDataDir,
      LOADER_SCRIPT_PATH: loaderPath,
      ADDONS_DIR: path.join(hostDataDir, 'addons.d'),
      PLUGINS_ROOT_DIR: path.join(hostDataDir, 'plugins'),
      CONFIG_JSON_PATH: path.join(hostDataDir, 'mcp_config.json'),
    },
    ANTIGRAVITY_HOST_PROFILE,
    {
      hostVersion,
      buildSha8,
      runtimeEntryDir: path.join(hostDataDir, 'runtime', buildSha8),
    }
  );
  fs.mkdirSync(hostDataDir, { recursive: true });
  fs.writeFileSync(loaderPath, shim, 'utf8');
  return loaderPath;
}

// =============================================================================
// 1. detectManifestPermissionExpansion Security Tests
// =============================================================================
test('TC-V372-PERM-01: detectManifestPermissionExpansion detects every AddonManifest.v3 expansion vector and allows identical/shrinking manifests', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0059', () => {
  const base = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'perm-test',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    compatibility: { hostProfiles: ['antigravity-desktop'] },
    entry: { rendererScript: 'renderer.js' },
    permissions: {
      net: {
        userApprovedHttps: false,
        httpsHosts: ['api.example.com'],
        localLoopback: [8080],
      },
      secrets: {
        maxKeys: 8,
        maxBytes: 4096,
        allowRead: false,
      },
      services: {
        provide: [{ name: 'perm-test.svc', allowedCallers: ['caller-a'] }],
        consume: ['other.svc'],
      },
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:scope-ro', access: 'ro', maxBytes: 8192 },
          { scopeId: 'antigravity:scope-rw', access: 'rw', maxBytes: 16384 },
        ],
      },
    },
    settingsBridge: { fileName: 'my-settings.json', maxBytes: 8192, rejectSecrets: true },
  };

  // Identical, empty, and shrinking manifests must NOT report expansion
  assert.deepEqual(detectManifestPermissionExpansion(null, null), { expanded: false, details: [] });
  assert.deepEqual(detectManifestPermissionExpansion(base, JSON.parse(JSON.stringify(base))), { expanded: false, details: [] });

  const shrunk = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId: 'perm-test',
    version: '1.1.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    compatibility: { hostProfile: 'antigravity-desktop' },
    entry: { rendererScript: 'renderer.js' },
    permissions: {
      net: { httpsHosts: [] },
      secrets: { maxKeys: 4, maxBytes: 2048, allowRead: false },
      services: { provide: [], consume: [] },
      configBridge: { scopes: [{ scopeId: 'antigravity:scope-rw', access: 'ro', maxBytes: 4096 }] },
    },
    settingsBridge: { fileName: 'my-settings.json', maxBytes: 4096, rejectSecrets: true },
  };
  assert.deepEqual(detectManifestPermissionExpansion(base, shrunk), { expanded: false, details: [] });

  // Downgrading trusted -> restricted and removing mainHookScript is NOT expansion
  const trustedBase = { ...base, trustLevel: 'trusted', entry: { rendererScript: 'renderer.js', mainHookScript: 'main.js' } };
  assert.deepEqual(detectManifestPermissionExpansion(trustedBase, base), { expanded: false, details: [] });

  // 1. trustLevel upgrade
  const rTrust = detectManifestPermissionExpansion(base, { ...base, trustLevel: 'trusted' });
  assert.equal(rTrust.expanded, true);
  assert.deepEqual(rTrust.details, ['trustLevel:trusted']);

  // 2. new entry.mainHookScript
  const rMain = detectManifestPermissionExpansion(base, {
    ...base,
    entry: { ...base.entry, mainHookScript: 'main.js' },
  });
  assert.equal(rMain.expanded, true);
  assert.deepEqual(rMain.details, ['entry.mainHookScript']);

  // 3. new capabilities
  const rCap = detectManifestPermissionExpansion(base, { ...base, capabilities: ['renderer', 'mainHook'] });
  assert.equal(rCap.expanded, true);
  assert.deepEqual(rCap.details, ['capability:mainHook']);

  // 4. new hostProfiles (both array and singular hostProfile)
  const rProf = detectManifestPermissionExpansion(base, {
    ...base,
    compatibility: { hostProfiles: ['antigravity-desktop', 'remote-web'] },
  });
  assert.equal(rProf.expanded, true);
  assert.deepEqual(rProf.details, ['hostProfile:remote-web']);

  const rProfSingular = detectManifestPermissionExpansion(
    { compatibility: { hostProfile: 'antigravity-desktop' } },
    { compatibility: { hostProfile: 'other-host' } }
  );
  assert.equal(rProfSingular.expanded, true);
  assert.deepEqual(rProfSingular.details, ['hostProfile:other-host']);

  // 5. permissions.net expansions
  const rNet = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ...base.permissions,
      net: {
        userApprovedHttps: true,
        httpsHosts: ['api.example.com', 'evil.example.net'],
        localLoopback: [8080, 9090, 'local-b'],
      },
    },
  });
  assert.equal(rNet.expanded, true);
  assert.deepEqual(rNet.details, [
    'net.userApprovedHttps',
    'net.httpsHosts:evil.example.net',
    'net.localLoopback:9090',
    'net.localLoopback:local-b',
  ]);

  // 6. settingsBridge new/changed fileName, maxBytes increase, and rejectSecrets:false relaxation
  const rSbFile = detectManifestPermissionExpansion(base, {
    ...base,
    settingsBridge: { fileName: 'other.json', maxBytes: 8192, rejectSecrets: true },
  });
  assert.equal(rSbFile.expanded, true);
  assert.deepEqual(rSbFile.details, ['settingsBridge:other.json']);

  const rSbRelax = detectManifestPermissionExpansion(base, {
    ...base,
    settingsBridge: { fileName: 'my-settings.json', maxBytes: 16384, rejectSecrets: false },
  });
  assert.equal(rSbRelax.expanded, true);
  assert.deepEqual(rSbRelax.details, ['settingsBridge.rejectSecrets:false', 'settingsBridge.maxBytes']);

  // 7. configBridge: new scope, ro -> rw upgrade, maxBytes increase
  const rCb = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ...base.permissions,
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:scope-ro', access: 'rw', maxBytes: 16384 },
          { scopeId: 'antigravity:scope-rw', access: 'rw', maxBytes: 16384 },
          { scopeId: 'antigravity:scope-new', access: 'ro', maxBytes: 8192 },
        ],
      },
    },
  });
  assert.equal(rCb.expanded, true);
  assert.deepEqual(rCb.details, [
    'configBridge.scopeRw:antigravity:scope-ro',
    'configBridge.scopeMaxBytes:antigravity:scope-ro',
    'configBridge.scope:antigravity:scope-new',
  ]);

  // 8. permissions.secrets expansions
  const rSec = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ...base.permissions,
      secrets: { maxKeys: 16, maxBytes: 8192, allowRead: true },
    },
  });
  assert.equal(rSec.expanded, true);
  assert.deepEqual(rSec.details, ['secrets.allowRead', 'secrets.maxKeys', 'secrets.maxBytes']);

  // 9. permissions.services expansions
  const rBus = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ...base.permissions,
      services: {
        provide: [
          { name: 'perm-test.svc', allowedCallers: ['caller-a', 'caller-b'] },
          { name: 'perm-test.extra', allowedCallers: ['*'] },
        ],
        consume: ['other.svc', 'third.svc'],
      },
    },
  });
  assert.equal(rBus.expanded, true);
  assert.deepEqual(rBus.details, [
    'services.provide.caller:perm-test.svc:caller-b',
    'services.provide:perm-test.extra',
    'services.consume:third.svc',
  ]);
}));

// =============================================================================
// 2. installAddonFromGitHub Security Regressions & Truthful verifiedTier
// =============================================================================
test('TC-V372-INST-SECURITY: installAddonFromGitHub enforces anti-hijack, anti-downgrade, permission guard, symlink safety, checksum completeness, and truthful verifiedTier', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0060', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-inst-sec-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const { publicKey, privateKey } = generateEd25519Pair();
    const m1 = makeRestrictedManifest('sec-plug', '2.0.0');
    const tar1 = makePluginTarGz(m1, { rendererCode: 'export default () => "v2";\n' });

    // 1. Fresh install succeeds (trusted-release-tag via codeload when no digest/checksums)
    const firstInstall = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sec-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tar1 }),
    });
    assert.equal(firstInstall.ok, true);
    assert.equal(firstInstall.verifiedTier, 'trusted-release-tag');
    assert.equal(firstInstall.signatureVerified, false);

    // 2. ERR_PLUGIN_ALREADY_INSTALLED when pluginId exists and expectedPluginId is omitted
    const dupInstall = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sec-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v2.1.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sec-plug', '2.1.0')) }),
    });
    assert.equal(dupInstall.ok, false);
    assert.equal(dupInstall.reason, 'ERR_PLUGIN_ALREADY_INSTALLED');
    assert.equal(dupInstall.existingVersion, '2.0.0');
    // Existing manifest remains untouched at 2.0.0
    assert.equal(JSON.parse(fs.readFileSync(path.join(addonsDir, 'sec-plug.json'), 'utf8')).version, '2.0.0');

    // 3. ERR_PLUGIN_ALREADY_INSTALLED when only plugin dir exists (orphan dir without manifest)
    const orphanDir = path.join(pluginsRootDir, 'orphan-plug');
    fs.mkdirSync(orphanDir, { recursive: true });
    const orphanRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/orphan-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('orphan-plug', '1.0.0')) }),
    });
    assert.equal(orphanRes.ok, false);
    assert.equal(orphanRes.reason, 'ERR_PLUGIN_ALREADY_INSTALLED');
    assert.equal(orphanRes.existingVersion, null);

    // 4. ERR_PLUGIN_SOURCE_CONFLICT when existingPluginSources maps pluginId to another owner/repo
    const conflictRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/hijack-repo',
      expectedPluginId: 'sec-plug',
      existingPluginSources: { 'sec-plug': { owner: 'jaeseongs95', repo: 'sec-plug' } },
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sec-plug', '3.0.0')) }),
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.reason, 'ERR_PLUGIN_SOURCE_CONFLICT');
    assert.equal(conflictRes.existingSource, 'jaeseongs95/sec-plug');

    // 5. Anti-downgrade using existing manifest version (even without minVersionExclusive)
    const downRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sec-plug',
      expectedPluginId: 'sec-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.5.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sec-plug', '1.5.0')) }),
    });
    assert.equal(downRes.ok, false);
    assert.equal(downRes.reason, 'ERR_UPDATE_DOWNGRADE_BLOCKED');
    assert.equal(downRes.currentVersion, '2.0.0');
    assert.equal(downRes.candidateVersion, '1.5.0');

    // allowDowngrade: true permits installing 1.5.0
    const downAllow = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sec-plug',
      expectedPluginId: 'sec-plug',
      allowDowngrade: true,
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.5.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sec-plug', '1.5.0')) }),
    });
    assert.equal(downAllow.ok, true);
    assert.equal(downAllow.version, '1.5.0');

    // 6. ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER when disallowPermissionExpansionFrom detects expansion
    const expandedManifest = makeRestrictedManifest('sec-plug', '2.5.0', {
      trustLevel: 'trusted',
      permissions: { net: { httpsHosts: ['exfil.example.com'] } },
    });
    const expRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sec-plug',
      expectedPluginId: 'sec-plug',
      disallowPermissionExpansionFrom: makeRestrictedManifest('sec-plug', '1.5.0'),
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v2.5.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(expandedManifest) }),
    });
    assert.equal(expRes.ok, false);
    assert.equal(expRes.reason, 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER');
    assert.equal(expRes.requiresHostApproval, true);
    assert.ok(expRes.expandedPermissions.includes('trustLevel:trusted'));
    assert.ok(expRes.expandedPermissions.includes('net.httpsHosts:exfil.example.com'));
    assert.equal(JSON.parse(fs.readFileSync(path.join(addonsDir, 'sec-plug.json'), 'utf8')).version, '1.5.0');

    // 7. ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK for regular file AND junction/symlink
    const fileDestPath = path.join(pluginsRootDir, 'file-target-plug');
    fs.writeFileSync(fileDestPath, 'not a dir', 'utf8');
    const fileDestRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/file-target-plug',
      expectedPluginId: 'file-target-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('file-target-plug', '1.0.0')) }),
    });
    assert.equal(fileDestRes.ok, false);
    assert.equal(fileDestRes.reason, 'ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');

    const outsideDir = path.join(root, 'outside-secret');
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.symlinkSync(outsideDir, path.join(pluginsRootDir, 'junc-target-plug'), LINK_TYPE_DIR);
    const juncDestRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/junc-target-plug',
      expectedPluginId: 'junc-target-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('junc-target-plug', '1.0.0')) }),
    });
    assert.equal(juncDestRes.ok, false);
    assert.equal(juncDestRes.reason, 'ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK');

    // 8. ERR_ASSET_CHECKSUM_MISSING when SHA256SUMS.txt exists but omits:
    // (a) selected archive asset
    const mCs = makeRestrictedManifest('cs-plug', '1.0.0');
    const tarCs = makePluginTarGz(mCs);
    const unrelatedSums = Buffer.from(`${'a'.repeat(64)}  some-other-file.tar.gz\n`, 'utf8');
    const missingArchiveCs = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/cs-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'cs-plug-v1.0.0.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/cs-plug-v1.0.0.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? unrelatedSums : tarCs }),
    });
    assert.equal(missingArchiveCs.ok, false);
    assert.equal(missingArchiveCs.reason, 'ERR_ASSET_CHECKSUM_MISSING');

    // (b) codeload tarball missing from SHA256SUMS.txt
    const missingCodeloadCs = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/cs-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? unrelatedSums : tarCs }),
    });
    assert.equal(missingCodeloadCs.ok, false);
    assert.equal(missingCodeloadCs.reason, 'ERR_ASSET_CHECKSUM_MISSING');

    // (c) v6.0.0 removed single-file renderer.js release-asset fallback: archive omitting rendererBundle directory fails closed
    const tarNoRenderer = makePluginTarGz(makeRestrictedManifest('fb-cs-plug', '1.0.0'), { omitRenderer: true });
    const fbRendererBuf = Buffer.from('module.exports = () => "fb";\n', 'utf8');
    const sumsOnlyCodeload = Buffer.from(`${sha256(tarNoRenderer)}  fb-cs-plug-v1.0.0.tar.gz\n`, 'utf8');
    const missingFallbackRendererCs = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/fb-cs-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '6.0.0',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'renderer.js', browser_download_url: 'https://release-assets.githubusercontent.com/renderer.js' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => {
        if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: sumsOnlyCodeload };
        if (u.endsWith('renderer.js')) return { ok: true, status: 200, buffer: fbRendererBuf };
        return { ok: true, status: 200, buffer: tarNoRenderer };
      },
    });
    assert.equal(missingFallbackRendererCs.ok, false);
    assert.equal(missingFallbackRendererCs.reason, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');

    // 9. Codeload tarball mismatch against SHA256SUMS.txt returns ERR_ASSET_CHECKSUM_MISMATCH
    const badCodeloadSums = Buffer.from(`${'b'.repeat(64)}  v1.0.0.tar.gz\n`, 'utf8');
    const badCodeloadRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/cs-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' }],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? badCodeloadSums : tarCs }),
    });
    assert.equal(badCodeloadRes.ok, false);
    assert.equal(badCodeloadRes.reason, 'ERR_ASSET_CHECKSUM_MISMATCH');

    // 10. Truthful verifiedTier matrix across ALL 5 tiers
    // Tier A: 'ed25519-signed' (via codeload tarball listed in signed SHA256SUMS.txt)
    const tarTierSigned = makePluginTarGz(makeRestrictedManifest('tier-signed', '1.0.0'));
    const signedSumsText = `${sha256(tarTierSigned)}  v1.0.0.tar.gz\n`;
    const signedSigBuf = signEd25519Base64(signedSumsText, privateKey);
    const tierSignedRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/tier-signed',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      trustedSourcesPolicy: {
        ...createDefaultTrustedSourcesPolicy(),
        trustedRepos: [{ repo: 'jaeseongs95/tier-signed', publicKeyPem: publicKey, requireSignature: true }],
      },
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
            { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig' },
          ],
        },
      }),
      fetchBuffer: async (u) => {
        if (u.endsWith('.sig')) return { ok: true, status: 200, buffer: signedSigBuf };
        if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: Buffer.from(signedSumsText, 'utf8') };
        return { ok: true, status: 200, buffer: tarTierSigned };
      },
    });
    assert.equal(tierSignedRes.ok, true);
    assert.equal(tierSignedRes.verifiedTier, 'ed25519-signed');
    assert.equal(tierSignedRes.signatureVerified, true);

    // Tier B: 'release-checksum-verified' (archive asset in SHA256SUMS.txt, no sig)
    const tarTierCs = makePluginTarGz(makeRestrictedManifest('tier-checksum', '1.0.0'));
    const tierCsSums = Buffer.from(`${sha256(tarTierCs)}  tier-checksum-v1.0.0.tar.gz\n`, 'utf8');
    const tierCsRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/tier-checksum',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            { name: 'tier-checksum-v1.0.0.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/tier-checksum-v1.0.0.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? tierCsSums : tarTierCs }),
    });
    assert.equal(tierCsRes.ok, true);
    assert.equal(tierCsRes.verifiedTier, 'release-checksum-verified');
    assert.equal(tierCsRes.signatureVerified, false);

    // Tier C: 'release-digest-verified' (archive asset with matching GitHub digest, no SHA256SUMS.txt)
    const tarTierDigest = makePluginTarGz(makeRestrictedManifest('tier-digest', '1.0.0'));
    const tierDigestRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/tier-digest',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            {
              name: 'tier-digest-v1.0.0.tar.gz',
              browser_download_url: 'https://release-assets.githubusercontent.com/tier-digest-v1.0.0.tar.gz',
              digest: `sha256:${sha256(tarTierDigest)}`,
            },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarTierDigest }),
    });
    assert.equal(tierDigestRes.ok, true);
    assert.equal(tierDigestRes.verifiedTier, 'release-digest-verified');
    assert.equal(tierDigestRes.signatureVerified, false);

    // Tier C2: single-file renderer.js release asset CANNOT substitute for a missing rendererBundle directory in v6.0.0
    const tarTierFbDigest = makePluginTarGz(makeRestrictedManifest('tier-fb-digest', '1.0.0'), { omitRenderer: true });
    const fbCode = Buffer.from('module.exports = () => "digested";\n', 'utf8');
    const tierFbDigestRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/tier-fb-digest',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '6.0.0',
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          assets: [
            {
              name: 'renderer.js',
              browser_download_url: 'https://release-assets.githubusercontent.com/renderer.js',
              digest: `sha256:${sha256(fbCode)}`,
            },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('renderer.js') ? fbCode : tarTierFbDigest }),
    });
    assert.equal(tierFbDigestRes.ok, false);
    assert.equal(tierFbDigestRes.reason, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');

    // Tier D: 'branch-tarball' (explicit branch ref with permissive branch policy)
    const tarTierBranch = makePluginTarGz(makeRestrictedManifest('tier-branch', '1.0.0'));
    const tierBranchRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/tier-branch@main',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        requireImmutableRelease: false,
        allowUnverifiedBranchTarball: true,
      },
      fetchJson: async () => ({ ok: false, status: 404, data: null }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarTierBranch }),
    });
    assert.equal(tierBranchRes.ok, true);
    assert.equal(tierBranchRes.verifiedTier, 'branch-tarball');
    assert.equal(tierBranchRes.releaseTag, null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

// =============================================================================
// 3. github-addon-installer.js Boundary, Extraction, Fetcher & FS Edge Cases
// =============================================================================
test('TC-V372-INST-EDGE-01: github-addon-installer URL/HTTP/tar/manifest/integrity/slot/FS error paths fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0061', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-inst-edge-'));
  try {
    // 1. parseGitHubRepoUrl edge cases
    assert.equal(parseGitHubRepoUrl('org/repo@').ok, false);
    assert.equal(parseGitHubRepoUrl('org/repo/extra').ok, false);
    assert.equal(parseGitHubRepoUrl('https://github.com/only-owner').ok, false);
    assert.equal(parseGitHubRepoUrl('https://[::1').ok, false);
    assert.equal(parseGitHubRepoUrl('https://github.com:8443/org/repo').ok, false);
    assert.equal(parseGitHubRepoUrl('org/re\x07po').ok, false);

    // 2. requestGitHubUrl & createGitHubFetchers HTTP error, stream error, bad JSON, redirect success
    const publicLookupFn = async () => [{ address: '140.82.121.6', family: 4 }];
    const http500 = createFakeHttps((_o, _req, cb) => emitHttpsResponse(cb, { statusCode: 500 }));
    assert.equal((await requestGitHubUrl('https://api.github.com/repos/a/b', { httpsModule: http500, lookupFn: publicLookupFn })).reason, 'ERR_GITHUB_HTTP_500');

    const http404 = createFakeHttps((_o, _req, cb) => emitHttpsResponse(cb, { statusCode: 404 }));
    assert.equal((await requestGitHubUrl('https://api.github.com/repos/a/b', { httpsModule: http404, lookupFn: publicLookupFn })).reason, 'ERR_GITHUB_REPO_NOT_FOUND');

    const resErrHttps = createFakeHttps((_o, _req, cb) =>
      emitHttpsResponse(cb, { statusCode: 200, chunks: [Buffer.from('part')], emitResError: true })
    );
    assert.equal((await requestGitHubUrl('https://api.github.com/repos/a/b', { httpsModule: resErrHttps, lookupFn: publicLookupFn })).reason, 'ERR_GITHUB_NETWORK_FAILED');

    const badLocHttps = createFakeHttps((_o, _req, cb) =>
      emitHttpsResponse(cb, { statusCode: 302, headers: { location: 'http://[::1' } })
    );
    assert.equal((await requestGitHubUrl('https://api.github.com/repos/a/b', { httpsModule: badLocHttps, lookupFn: publicLookupFn })).reason, 'ERR_GITHUB_UNSAFE_URL');

    const badJsonHttps = createFakeHttps((_o, _req, cb) =>
      emitHttpsResponse(cb, { statusCode: 200, chunks: [Buffer.from('{not valid json')] })
    );
    const { fetchJsonFn: badFetchJson, fetchBufferFn: goodFetchBuf } = createGitHubFetchers({ httpsModule: badJsonHttps, lookupFn: publicLookupFn });
    const badJsonRes = await badFetchJson('https://api.github.com/repos/a/b');
    assert.equal(badJsonRes.ok, false);
    assert.equal(badJsonRes.reason, 'ERR_GITHUB_INVALID_JSON');

    const okBufRes = await goodFetchBuf('https://objects.githubusercontent.com/file.bin');
    assert.equal(okBufRes.ok, true);
    assert.equal(okBufRes.buffer.toString('utf8'), '{not valid json');

    const okJsonHttps = createFakeHttps((_o, _req, cb) =>
      emitHttpsResponse(cb, { statusCode: 200, chunks: [Buffer.from('{"tag_name":"v1.0.0"}')] })
    );
    const { fetchJsonFn: okFetchJson } = createGitHubFetchers({ httpsModule: okJsonHttps, lookupFn: publicLookupFn });
    assert.equal((await okFetchJson('https://api.github.com/repos/a/b')).data.tag_name, 'v1.0.0');

    // 3. extractTarGzSafe edge cases (global PAX 'g', control chars, invalid binary/non-octal entry size)
    const tarWithGlobalPax = buildCustomTarGz([
      { name: 'pax_global_header', typeflag: 'g', content: '20 comment=ignore\n' },
      { name: 'repo/ok.txt', typeflag: '0', content: 'ok' },
    ]);
    const gOut = path.join(root, 'tar-g');
    assert.equal(extractTarGzSafe(tarWithGlobalPax, gOut).fileCount, 1);
    assert.equal(fs.readFileSync(path.join(gOut, 'ok.txt'), 'utf8'), 'ok');

    const tarCtrlChar = buildCustomTarGz([{ name: 'repo/bad\x07name.txt', content: 'x' }]);
    assert.throws(() => extractTarGzSafe(tarCtrlChar, path.join(root, 'tar-ctrl')), /ERR_ARCHIVE_UNSAFE_PATH/);

    const binSizeField = Buffer.alloc(12, 0);
    binSizeField[0] = 0x80; // GNU binary size prefix -> rejected as NaN
    const tarBadSize = buildCustomTarGz([{ name: 'repo/f.txt', rawSizeField: binSizeField }]);
    assert.throws(() => extractTarGzSafe(tarBadSize, path.join(root, 'tar-size')), /ERR_ARCHIVE_INVALID_ENTRY_SIZE/);

    // assertPathTreeNoSymlink catches base escape and symlink traversal
    const baseDir = path.join(root, 'base');
    const extDir = path.join(root, 'ext');
    fs.mkdirSync(baseDir, { recursive: true });
    fs.mkdirSync(extDir, { recursive: true });
    assert.throws(() => assertPathTreeNoSymlink(baseDir, path.join(extDir, 'escape.txt')), /ERR_PATH_ESCAPES_BASE_DIR/);
    fs.symlinkSync(extDir, path.join(baseDir, 'sub-link'), LINK_TYPE_DIR);
    assert.throws(() => assertPathTreeNoSymlink(baseDir, path.join(baseDir, 'sub-link', 'file.txt')), /ERR_SYMLINK_NOT_ALLOWED/);

    // 4. installAddonFromGitHub validation, integrity, mainHook, slot conflict & duplicate manifest cleanup
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    assert.equal((await installAddonFromGitHub({ repoUrl: 'bad-url' })).reason, 'ERR_INVALID_GITHUB_URL');
    assert.equal((await installAddonFromGitHub({ repoUrl: 'jaeseongs95/x' })).reason, 'ERR_HOST_PATHS_UNCONFIGURED');
    assert.equal(
      (await installAddonFromGitHub({ repoUrl: 'jaeseongs95/x', addonsDir, pluginsRootDir, trustedSourcesPolicy: [] })).reason,
      'ERR_TRUSTED_SOURCES_CORRUPTED'
    );

    // Non-404 API error on /releases/latest propagates
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/api-500',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: false, status: 500, reason: 'ERR_GITHUB_HTTP_500' }),
      })).reason,
      'ERR_GITHUB_HTTP_500'
    );

    // Branch fallback repo metadata 404 returns ERR_GITHUB_REPO_NOT_FOUND
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/no-repo',
        addonsDir,
        pluginsRootDir,
        trustedSourcesPolicy: { trustedOwners: ['jaeseongs95'], requireImmutableRelease: false, allowUnverifiedBranchTarball: true },
        fetchJson: async () => ({ ok: false, status: 404, reason: 'ERR_GITHUB_REPO_NOT_FOUND', data: null }),
      })).reason,
      'ERR_GITHUB_REPO_NOT_FOUND'
    );

    // Invalid Ed25519 signature on release SHA256SUMS.txt.sig rejects install end-to-end
    const { publicKey: badSigPub } = generateEd25519Pair();
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/bad-sig-plug',
        addonsDir,
        pluginsRootDir,
        trustedSourcesPolicy: {
          ...createDefaultTrustedSourcesPolicy(),
          trustedRepos: [{ repo: 'jaeseongs95/bad-sig-plug', publicKeyPem: badSigPub, requireSignature: true }],
        },
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v1.0.0',
            assets: [
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
              { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig' },
            ],
          },
        }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: u.endsWith('.sig') ? Buffer.alloc(64, 0x11) : Buffer.from(`${'a'.repeat(64)}  v1.0.0.tar.gz\n`),
        }),
      })).reason,
      'ERR_ASSET_SIGNATURE_INVALID'
    );

    // Incompatible minHostVersion fails preCheck before staging
    const incompatTar = makePluginTarGz(
      makeRestrictedManifest('incompat-plug', '1.0.0', { compatibility: { minHostVersion: '99.0.0' } })
    );
    const incompatRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/incompat-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: incompatTar }),
    });
    assert.equal(incompatRes.ok, false);
    assert.ok(incompatRes.reason);

    // Existing plugin with symlinked data/ fails install with ERR_SYMLINK_NOT_ALLOWED
    const symDataPlugDir = path.join(pluginsRootDir, 'sym-data-plug');
    fs.mkdirSync(symDataPlugDir, { recursive: true });
    fs.symlinkSync(extDir, path.join(symDataPlugDir, 'data'), LINK_TYPE_DIR);
    const symDataRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sym-data-plug',
      expectedPluginId: 'sym-data-plug',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sym-data-plug', '1.0.0')) }),
    });
    assert.equal(symDataRes.ok, false);
    assert.equal(symDataRes.reason, 'ERR_SYMLINK_NOT_ALLOWED');

    // Draft release on /releases/latest rejected
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/draft-rel',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', draft: true, assets: [] } }),
      })).reason,
      'ERR_UNTRUSTED_DRAFT_RELEASE'
    );

    // Invalid ref in release tag rejected
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/bad-tag',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: '../evil-tag', assets: [] } }),
      })).reason,
      'ERR_INVALID_GITHUB_REF'
    );

    // Download failure & corrupt gzip archive
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/dl-fail',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: false, status: 502, reason: 'ERR_GITHUB_HTTP_502', buffer: null }),
      })).reason,
      'ERR_GITHUB_HTTP_502'
    );
    const badGzRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/bad-gz',
      addonsDir,
      pluginsRootDir,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: Buffer.from('not-a-gzip') }),
    });
    assert.equal(badGzRes.ok, false);

    // Invalid JSON manifest & invalid pluginId
    const badJsonTar = buildDeterministicTarGz([{ name: 'r/addon-manifest.json', content: '{invalid' }]);
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/bad-json',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: badJsonTar }),
      })).reason,
      'ERR_MANIFEST_INVALID_JSON'
    );

    const badIdTar = buildDeterministicTarGz([{ name: 'r/addon-manifest.json', content: JSON.stringify({ pluginId: '../bad!' }) }]);
    assert.equal(
      (await installAddonFromGitHub({
        repoUrl: 'jaeseongs95/bad-id',
        addonsDir,
        pluginsRootDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: badIdTar }),
      })).reason,
      'ERR_GITHUB_NOT_EXTENRA_PLUGIN'
    );

    // allowedPluginIds enforcement in scopedEval
    const allowedRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/scoped-repo',
      addonsDir,
      pluginsRootDir,
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [{ repo: 'jaeseongs95/scoped-repo', allowedPluginIds: ['only-this-id'] }],
      },
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('different-id', '1.0.0')) }),
    });
    assert.equal(allowedRes.reason, 'ERR_TRUSTED_SOURCE_PLUGIN_ID_MISMATCH');

    // Missing mainHookScript & mainHookBundleSha256 mismatch + match
    const mainHookMissingManifest = {
      schemaVersion: 4,
      pluginId: 'mh-missing',
      displayName: 'MH Missing',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer', 'mainHook'],
      entry: {
        rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
        mainHookScript: 'main.js',
      },
    };
    const mhMissRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/mh-missing',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(mainHookMissingManifest) }),
    });
    assert.equal(mhMissRes.reason, 'ERR_PLUGIN_PREBUILT_BUNDLE_MISSING');
    assert.equal(mhMissRes.missingEntry, 'main.js');

    const mhBadShaManifest = {
      ...mainHookMissingManifest,
      pluginId: 'mh-bad-sha',
      integrity: { mainHookBundleSha256: '0'.repeat(64) },
    };
    const mhBadShaRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/mh-bad-sha',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({
        ok: true,
        status: 200,
        buffer: makePluginTarGz(mhBadShaManifest, { extraFiles: [{ rel: 'main.js', content: 'module.exports = {};\n' }] }),
      }),
    });
    assert.equal(mhBadShaRes.reason, 'ERR_MANIFEST_INTEGRITY_MISMATCH');

    // Compute exact expected mainHookBundleSha256 and verify success + mainHookBundleSha256 returned
    const mhOkBaseManifest = { ...mainHookMissingManifest, pluginId: 'mh-ok' };
    const snapProbeDir = path.join(root, 'snap-probe');
    fs.mkdirSync(snapProbeDir, { recursive: true });
    // Note: addon-manifest.json is inside extractDir when snapshot runs, so we test without integrity first and verify live snapshot
    const mhOkRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/mh-ok',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({
        ok: true,
        status: 200,
        buffer: makePluginTarGz(mhOkBaseManifest, { extraFiles: [{ rel: 'main.js', content: 'module.exports = { init() {} };\n' }] }),
      }),
    });
    assert.equal(mhOkRes.ok, true);
    assert.equal(mhOkRes.mainHookBundleSha256, snapshotPluginBundleInMemory(mhOkRes.pluginDir).bundleSha256);

    // Slot / isolation namespace conflict blocks install
    const slotManifestA = makeRestrictedManifest('slot-a', '1.0.0', {
      isolation: { storageNamespace: 'shared-ns' },
    });
    fs.writeFileSync(path.join(addonsDir, 'slot-a.json'), JSON.stringify(slotManifestA), 'utf8');
    const slotManifestB = makeRestrictedManifest('slot-b', '1.0.0', {
      isolation: { storageNamespace: 'shared-ns' },
    });
    const slotConflictRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/slot-b',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(slotManifestB) }),
    });
    assert.equal(slotConflictRes.ok, false);
    assert.equal(slotConflictRes.reason, 'ERR_NAMESPACE_CONFLICT');
    assert.ok(Array.isArray(slotConflictRes.conflicts) && slotConflictRes.conflicts.length > 0);

    // Duplicate manifest file with different filename is cleaned up on upgrade
    const dupLegacyPath = path.join(addonsDir, 'legacy-alias.json');
    fs.writeFileSync(dupLegacyPath, JSON.stringify(makeRestrictedManifest('dup-clean', '1.0.0')), 'utf8');
    const dupCleanRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/dup-clean',
      expectedPluginId: 'dup-clean',
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.1.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('dup-clean', '1.1.0')) }),
    });
    assert.equal(dupCleanRes.ok, true);
    assert.equal(fs.existsSync(dupLegacyPath), false);
    assert.equal(fs.existsSync(path.join(addonsDir, 'dup-clean.json')), true);

    // pluginsRootDir as symlink is rejected with ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK
    const symPluginsRoot = path.join(root, 'sym-plugins-root');
    fs.symlinkSync(extDir, symPluginsRoot, LINK_TYPE_DIR);
    const symRootRes = await installAddonFromGitHub({
      repoUrl: 'jaeseongs95/sym-root-plug',
      addonsDir,
      pluginsRootDir: symPluginsRoot,
      profile: DESKTOP_PROFILE,
      hostVersion: '3.7.2',
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v1.0.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz(makeRestrictedManifest('sym-root-plug', '1.0.0')) }),
    });
    assert.equal(symRootRes.reason, 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK');

    // 5. writeAtomicUtf8File & syncPluginDirectoryPreservingData error branches
    const dirAsFile = path.join(root, 'dir-as-file');
    fs.mkdirSync(dirAsFile, { recursive: true });
    assert.throws(() => writeAtomicUtf8File(dirAsFile, 'x'), /ERR_MANIFEST_NON_REGULAR_OR_SYMLINK/);

    const failWritePath = path.join(root, 'fail-write.json');
    assert.throws(
      () =>
        writeAtomicUtf8File(failWritePath, 'content', {
          fsSync: {
            ...fs,
            renameSync: () => {
              throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
            },
          },
        }),
      /EXDEV/
    );
    // Temp files must be cleaned up on error
    assert.equal(fs.readdirSync(root).some((n) => n.startsWith('.gh-manifest.')), false);

    // syncPluginDirectoryPreservingData: data as regular file preserved & fresh-atomic rename failure cleans up stage
    const stageSrc = path.join(root, 'stage-src');
    fs.mkdirSync(stageSrc, { recursive: true });
    fs.writeFileSync(path.join(stageSrc, 'index.js'), 'v2', 'utf8');
    const fileDataPlug = path.join(root, 'file-data-plug');
    fs.mkdirSync(fileDataPlug, { recursive: true });
    fs.writeFileSync(path.join(fileDataPlug, 'data'), 'flat-data-file', 'utf8');
    const fileDataSync = await syncPluginDirectoryPreservingData(stageSrc, fileDataPlug);
    assert.equal(fileDataSync.mode, 'atomic-swap');
    assert.equal(fs.readFileSync(path.join(fileDataPlug, 'data'), 'utf8'), 'flat-data-file');

    const freshFailTarget = path.join(root, 'fresh-fail-plug');
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(stageSrc, freshFailTarget, {
          fsPromises: {
            ...fs.promises,
            rename: async () => {
              throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
            },
          },
        }),
      /EXDEV/
    );
    assert.equal(fs.readdirSync(root).some((n) => n.includes('.fresh-fail-plug.extenra-stage.')), false);

    // removePathWithRetries on missing path is a safe no-op
    await removePathWithRetries(path.join(root, 'does-not-exist'));
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

// =============================================================================
// 4. update-manager.js Security Regressions (Per-Plugin Lock, Rate Limit, Policy, Scheduler)
// =============================================================================
test('TC-V372-UPDMGR-01: update-manager isolates per-plugin busy locks, enforces self-update policies/cooldown/expansion guards, and honors scheduler policy', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0062', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-mgr-sec-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const mA = makeRestrictedManifest('plug-a', '1.0.0', { update: { github: 'jaeseongs95/plug-a' } });
    const mB = makeRestrictedManifest('plug-b', '1.0.0', { update: { github: 'jaeseongs95/plug-b' } });
    const mExp = makeRestrictedManifest('plug-exp', '1.0.0', { update: { github: 'jaeseongs95/plug-exp' } });
    const mTrust = {
      ...makeRestrictedManifest('plug-trust', '1.0.0', { update: { github: 'jaeseongs95/plug-trust' } }),
      trustLevel: 'trusted',
    };

    for (const m of [mA, mB, mExp, mTrust]) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
      fs.mkdirSync(path.join(pluginsRootDir, m.pluginId, 'src'), { recursive: true });
      fs.writeFileSync(path.join(pluginsRootDir, m.pluginId, 'src', 'index.js'), 'module.exports = () => 1;\n', 'utf8');
    }

    const tarA2 = makePluginTarGz({ ...mA, version: '2.0.0' }, { rendererCode: 'export default () => 2;\n' });
    const tarB2 = makePluginTarGz({ ...mB, version: '2.0.0' }, { rendererCode: 'export default () => 2;\n' });
    const tarExp2 = makePluginTarGz(
      { ...mExp, version: '2.0.0', permissions: { net: { httpsHosts: ['evil.example.com'] } } },
      { rendererCode: 'export default () => 2;\n' }
    );
    const tarTrust2 = makePluginTarGz({ ...mTrust, version: '2.0.0' }, { rendererCode: 'export default () => 2;\n' });

    // Controlled gate to hold plug-a update in-flight while verifying concurrent plug-a vs plug-b
    let releasePlugA;
    let plugAEntered;
    const plugAEnteredPromise = new Promise((resolve) => { plugAEntered = resolve; });
    const plugAGate = new Promise((resolve) => { releasePlugA = resolve; });

    const mgr = createUpdateManager({
      hostVersion: '3.7.2',
      buildSha8: 'b3720001',
      hostDataDir: root,
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      pluginRequestCooldownMs: 60000,
      disableScheduler: true,
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        autoUpdate: { enabled: true, checkIntervalHours: 6, autoApplyHost: false, autoApplyRestrictedPlugins: true },
      },
      fetchJson: async (url) => {
        if (url.includes('/plug-a/')) {
          plugAEntered();
          await plugAGate;
        }
        return { ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } };
      },
      fetchBuffer: async (url) => {
        if (url.includes('/plug-a/')) return { ok: true, status: 200, buffer: tarA2 };
        if (url.includes('/plug-b/')) return { ok: true, status: 200, buffer: tarB2 };
        if (url.includes('/plug-exp/')) return { ok: true, status: 200, buffer: tarExp2 };
        return { ok: true, status: 200, buffer: tarTrust2 };
      },
    });

    // 1. Per-plugin busy lock: plug-a in-flight blocks plug-a, does NOT block plug-b
    const pAPromise = mgr.applyPluginUpdate('plug-a');
    await plugAEnteredPromise;
    assert.equal(mgr.getCachedState().pluginUpdateBusy, true);

    const dupA = await mgr.applyPluginUpdate('plug-a');
    assert.equal(dupA.ok, false);
    assert.equal(dupA.reason, 'ERR_PLUGIN_UPDATE_BUSY');

    const selfBusyA = await mgr.requestPluginSelfUpdate('plug-a');
    assert.equal(selfBusyA.ok, false);
    assert.equal(selfBusyA.reason, 'ERR_PLUGIN_UPDATE_BUSY');

    // Concurrent plug-b update must succeed while plug-a is still busy!
    const resB = await mgr.applyPluginUpdate('plug-b');
    assert.equal(resB.ok, true);
    assert.equal(resB.version, '2.0.0');

    releasePlugA();
    const resA = await pAPromise;
    assert.equal(resA.ok, true);
    assert.equal(resA.version, '2.0.0');
    assert.equal(mgr.getCachedState().pluginUpdateBusy, false);

    // 2. requestPluginSelfUpdate security guards
    assert.equal((await mgr.requestPluginSelfUpdate('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
    assert.equal((await mgr.requestPluginSelfUpdate('not-installed')).reason, 'ERR_MANIFEST_NOT_REGISTERED');

    // Permission-expanding update blocked for self-update request
    const expReq = await mgr.requestPluginSelfUpdate('plug-exp');
    assert.equal(expReq.ok, false);
    assert.equal(expReq.applied, false);
    assert.equal(expReq.reason, 'ERR_UPDATE_PERMISSION_EXPANSION_REQUIRES_USER');
    assert.equal(expReq.requiresHostApproval, true);
    assert.deepEqual(expReq.expandedPermissions, ['net.httpsHosts:evil.example.com']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(addonsDir, 'plug-exp.json'), 'utf8')).version, '1.0.0');

    // Second request for plug-exp within cooldown returns ERR_UPDATE_REQUEST_RATE_LIMITED
    const rateLimitedReq = await mgr.requestPluginSelfUpdate('plug-exp');
    assert.equal(rateLimitedReq.ok, false);
    assert.equal(rateLimitedReq.applied, false);
    assert.equal(rateLimitedReq.reason, 'ERR_UPDATE_REQUEST_RATE_LIMITED');

    // Policy: autoApplyRestrictedPlugins === false blocks restricted plugin self-update
    assert.equal(
      mgr.updateTrustedSources({ autoUpdate: { enabled: true, autoApplyRestrictedPlugins: false } }).ok,
      true
    );
    const restrPolicyBlocked = await mgr.requestPluginSelfUpdate('plug-b');
    assert.equal(restrPolicyBlocked.ok, false);
    assert.equal(restrPolicyBlocked.requiresHostApproval, true);
    assert.equal(restrPolicyBlocked.reason, 'ERR_SELF_UPDATE_POLICY_DISABLED');

    // Policy: autoUpdate.enabled === false blocks ALL self-updates
    assert.equal(
      mgr.updateTrustedSources({ autoUpdate: { enabled: false } }).ok,
      true
    );
    const autoDisabled = await mgr.requestPluginSelfUpdate('plug-trust');
    assert.equal(autoDisabled.ok, false);
    assert.equal(autoDisabled.requiresHostApproval, true);
    assert.equal(autoDisabled.reason, 'ERR_AUTO_UPDATE_DISABLED_BY_POLICY');

    mgr.dispose();

    // 3. Scheduled tick respects policy, blocks permission expansion, skips trusted plugins, and auto-applies host when enabled
    const schedRoot = path.join(root, 'sched-root');
    const sAddons = path.join(schedRoot, 'addons.d');
    const sPlugins = path.join(schedRoot, 'plugins');
    fs.mkdirSync(sAddons, { recursive: true });
    fs.mkdirSync(sPlugins, { recursive: true });
    const sLoaderPath = writeValidLoaderShim(schedRoot, { hostVersion: '3.7.0', buildSha8: '11223344' });

    const sSafe = makeRestrictedManifest('s-safe', '1.0.0', { update: { github: 'jaeseongs95/s-safe' } });
    const sExp = makeRestrictedManifest('s-exp', '1.0.0', { update: { github: 'jaeseongs95/s-exp' } });
    const sTrust = { ...makeRestrictedManifest('s-trust', '1.0.0', { update: { github: 'jaeseongs95/s-trust' } }), trustLevel: 'trusted' };
    for (const m of [sSafe, sExp, sTrust]) {
      fs.writeFileSync(path.join(sAddons, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
      fs.mkdirSync(path.join(sPlugins, m.pluginId, 'src'), { recursive: true });
      fs.writeFileSync(path.join(sPlugins, m.pluginId, 'src', 'index.js'), 'module.exports = () => 1;\n', 'utf8');
    }

    const { tarBuf: hostTar, buildSha8: nextHostSha8 } = buildFakeRuntimeArchive({ version: '3.8.0' });
    const sSafeTar2 = makePluginTarGz({ ...sSafe, version: '1.1.0' });
    const sExpTar2 = makePluginTarGz({ ...sExp, version: '1.1.0', trustLevel: 'trusted' });
    const sTrustTar2 = makePluginTarGz({ ...sTrust, version: '1.1.0' });

    const schedMgr = createUpdateManager({
      hostVersion: '3.7.0',
      buildSha8: '11223344',
      hostDataDir: schedRoot,
      loaderScriptPath: sLoaderPath,
      runtimeBaseDir: path.join(schedRoot, 'runtime'),
      addonsDir: sAddons,
      pluginsRootDir: sPlugins,
      profile: DESKTOP_PROFILE,
      initialDelayMs: 5,
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        autoUpdate: { enabled: true, checkIntervalHours: 1, autoApplyHost: true, autoApplyRestrictedPlugins: true },
      },
      fetchJson: async (url) => {
        if (url.includes('/extenra/')) {
          return {
            ok: true,
            status: 200,
            data: {
              tag_name: 'v3.8.0',
              assets: [
                {
                  name: 'extenra-runtime-v3.8.0.tar.gz',
                  browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.8.0.tar.gz',
                  digest: `sha256:${sha256(hostTar)}`,
                },
              ],
            },
          };
        }
        return { ok: true, status: 200, data: { tag_name: 'v1.1.0', assets: [] } };
      },
      fetchBuffer: async (url) => {
        if (url.includes('extenra-runtime-v3.8.0.tar.gz')) return { ok: true, status: 200, buffer: hostTar };
        if (url.includes('/s-safe/')) return { ok: true, status: 200, buffer: sSafeTar2 };
        if (url.includes('/s-exp/')) return { ok: true, status: 200, buffer: sExpTar2 };
        return { ok: true, status: 200, buffer: sTrustTar2 };
      },
    });

    schedMgr.startScheduler();
    // Wait deterministically until s-safe is updated and host is staged (bounded deadline)
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const st = schedMgr.getCachedState();
      if (st.host.restartRequired && st.plugins['s-safe'] && st.plugins['s-safe'].currentVersion === '1.1.0') {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    schedMgr.dispose();

    // Verify invariants: safe restricted plugin updated, expanding plugin blocked, trusted plugin untouched, host staged
    assert.equal(JSON.parse(fs.readFileSync(path.join(sAddons, 's-safe.json'), 'utf8')).version, '1.1.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(sAddons, 's-exp.json'), 'utf8')).version, '1.0.0');
    assert.equal(JSON.parse(fs.readFileSync(path.join(sAddons, 's-trust.json'), 'utf8')).version, '1.0.0');
    assert.equal(schedMgr.getCachedState().host.restartRequired, true);
    assert.equal(schedMgr.getCachedState().host.stagedBuildSha8, nextHostSha8);

    // Scheduler disabled when checkIntervalHours === 0 or enabled === false
    let fetchCalled = false;
    const disabledSchedMgr = createUpdateManager({
      hostVersion: '3.7.0',
      hostDataDir: path.join(root, 'disabled-sched'),
      trustedSourcesPolicy: {
        trustedOwners: ['jaeseongs95'],
        autoUpdate: { enabled: false, checkIntervalHours: 0 },
      },
      fetchJson: async () => {
        fetchCalled = true;
        return { ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } };
      },
      initialDelayMs: 5,
    });
    disabledSchedMgr.startScheduler();
    await new Promise((r) => setTimeout(r, 30));
    disabledSchedMgr.dispose();
    assert.equal(fetchCalled, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

// =============================================================================
// 5. update-manager.js Boundary & Error-Path Coverage
// =============================================================================
test('TC-V372-UPDMGR-02: update-manager handles corrupted stores, untrusted/failing plugin checks, host busy lock, callback errors, and deduplicated checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0063', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-mgr-edge-'));
  try {
    // 1. Unconfigured hostDataDir with in-memory policy
    const memMgr = createUpdateManager({
      hostVersion: '3.7.2',
      trustedSourcesPolicy: { trustedOwners: ['jaeseongs95'] },
      disableScheduler: true,
    });
    assert.equal(memMgr.getTrustedSources().ok, true);
    assert.equal(memMgr.updateTrustedSources({ addOwner: 'o2' }).reason, 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED');
    assert.equal(memMgr.recordPluginSource('p1', { source: { owner: 'jaeseongs95', repo: 'p1' } }).reason, 'ERR_PLUGIN_SOURCES_PATH_UNCONFIGURED');
    memMgr.dispose();

    // 2. Corrupted JSON stores (array / invalid syntax / oversized)
    const badStoreDir = path.join(root, 'bad-stores');
    fs.mkdirSync(badStoreDir, { recursive: true });
    fs.writeFileSync(path.join(badStoreDir, 'plugin-sources.json'), '[]', 'utf8');
    fs.writeFileSync(path.join(badStoreDir, 'update-state.json'), '{corrupt', 'utf8');
    const badStoreMgr = createUpdateManager({ hostDataDir: badStoreDir, disableScheduler: true });
    assert.equal(badStoreMgr.getPluginSources().reason, 'ERR_STORE_CORRUPTED');
    assert.equal(badStoreMgr.getCachedState().lastCheckedAt, null);

    fs.writeFileSync(path.join(badStoreDir, 'plugin-sources.json'), 'x'.repeat(2100 * 1024), 'utf8');
    assert.equal(badStoreMgr.getPluginSources().reason, 'ERR_STORE_NON_REGULAR_OR_TOO_LARGE');

    // Corrupted trusted-sources.json fails closed across all mutating/checking operations
    fs.writeFileSync(path.join(badStoreDir, 'trusted-sources.json'), '{bad', 'utf8');
    const badAddons = path.join(badStoreDir, 'addons.d');
    fs.mkdirSync(badAddons, { recursive: true });
    fs.writeFileSync(
      path.join(badAddons, 'p1.json'),
      JSON.stringify(makeRestrictedManifest('p1', '1.0.0', { update: { github: 'jaeseongs95/p1' } })),
      'utf8'
    );
    const badStoreMgrWithAddons = createUpdateManager({
      hostDataDir: badStoreDir,
      addonsDir: badAddons,
      pluginsRootDir: path.join(badStoreDir, 'plugins'),
      disableScheduler: true,
    });
    assert.equal(badStoreMgrWithAddons.bindPluginSource('p1', 'jaeseongs95/p1').reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    assert.equal((await badStoreMgrWithAddons.checkAllUpdates()).reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    assert.equal((await badStoreMgrWithAddons.applyHostUpdate()).reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    assert.equal((await badStoreMgrWithAddons.applyPluginUpdate('p1')).reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    assert.equal((await badStoreMgrWithAddons.requestPluginSelfUpdate('p1')).reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');
    badStoreMgrWithAddons.dispose();
    badStoreMgr.dispose();

    // Unexpected throw from fetchJson during checkAllUpdates is caught and reported cleanly
    const throwDiags = [];
    const throwMgr = createUpdateManager({
      hostVersion: '3.7.2',
      trustedSourcesPolicy: { trustedOwners: ['jaeseongs95'] },
      disableScheduler: true,
      recordDiag: (lvl, code, msg) => throwDiags.push({ lvl, code, msg }),
      fetchJson: async () => {
        throw new Error('ERR_UNEXPECTED_NETWORK_CRASH');
      },
    });
    const throwChk = await throwMgr.checkAllUpdates({ target: 'host' });
    assert.equal(throwChk.ok, false);
    assert.equal(throwChk.reason, 'ERR_UPDATE_CHECK_FAILED');
    assert.ok(throwDiags.some((d) => d.code === 'UPDATE_CHECK_ERR'));
    throwMgr.dispose();

    // 3. checkAllUpdates error matrix, concurrent dedup, stale plugin pruning, host busy lock, callback resilience
    const workDir = path.join(root, 'work');
    const addonsDir = path.join(workDir, 'addons.d');
    const pluginsRootDir = path.join(workDir, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    const loaderPath = writeValidLoaderShim(workDir, { hostVersion: '3.7.0', buildSha8: '11223344' });

    const pUntrusted = makeRestrictedManifest('p-untrusted', '1.0.0', { update: { github: 'evil-org/repo' } });
    const pApiFail = makeRestrictedManifest('p-apifail', '1.0.0', { update: { github: 'jaeseongs95/api-fail' } });
    const pDraft = makeRestrictedManifest('p-draft', '1.0.0', { update: { github: 'jaeseongs95/draft-repo' } });
    const pBadTag = makeRestrictedManifest('p-badtag', '1.0.0', { update: { github: 'jaeseongs95/badtag-repo' } });
    const pGood = makeRestrictedManifest('p-good', '1.0.0', { update: { github: 'jaeseongs95/good-repo' } });

    for (const m of [pUntrusted, pApiFail, pDraft, pBadTag, pGood]) {
      fs.writeFileSync(path.join(addonsDir, `${m.pluginId}.json`), JSON.stringify(m), 'utf8');
      fs.mkdirSync(path.join(pluginsRootDir, m.pluginId, 'src'), { recursive: true });
      fs.writeFileSync(path.join(pluginsRootDir, m.pluginId, 'src', 'index.js'), 'module.exports = () => 1;\n', 'utf8');
    }

    const diags = [];
    let fetchCount = 0;
    let releaseHostFetch;
    let hostFetchEntered;
    const hostFetchEnteredP = new Promise((r) => { hostFetchEntered = r; });
    const hostFetchGate = new Promise((r) => { releaseHostFetch = r; });
    let holdHostFetch = false;

    const mgr = createUpdateManager({
      hostVersion: '3.7.0',
      buildSha8: '11223344',
      hostDataDir: workDir,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(workDir, 'runtime'),
      addonsDir,
      pluginsRootDir,
      profile: DESKTOP_PROFILE,
      pluginCheckCooldownMs: 0,
      disableScheduler: true,
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
      onUpdateAvailable: () => {
        throw new Error('notify-boom');
      },
      onPolicyOrAddonsChanged: async () => {
        throw new Error('reconcile-boom');
      },
      fetchJson: async (url) => {
        fetchCount += 1;
        if (holdHostFetch && url.includes('/extenra/')) {
          hostFetchEntered();
          await hostFetchGate;
          return { ok: false, status: 500, reason: 'ERR_GITHUB_HTTP_500' };
        }
        if (url.includes('/extenra/')) return { ok: true, status: 200, data: { tag_name: 'v3.8.0', assets: [] } };
        if (url.includes('/api-fail/')) return { ok: false, status: 500, reason: 'ERR_GITHUB_HTTP_500' };
        if (url.includes('/draft-repo/')) return { ok: true, status: 200, data: { tag_name: 'v2.0.0', draft: true, assets: [] } };
        if (url.includes('/badtag-repo/')) return { ok: true, status: 200, data: { tag_name: 'non-semver', assets: [] } };
        return { ok: true, status: 200, data: { tag_name: 'v2.0.0', assets: [] } };
      },
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: makePluginTarGz({ ...pGood, version: '2.0.0' }) }),
    });

    // Deduplicated concurrent checkAllUpdates returns identical result
    const [c1, c2] = await Promise.all([
      mgr.checkAllUpdates({ target: 'all' }),
      mgr.checkAllUpdates({ target: 'all' }),
    ]);
    assert.equal(c1.ok, true);
    assert.equal(c2.ok, true);
    assert.equal(c1.plugins['p-untrusted'].reason, 'ERR_UNTRUSTED_ASSET_SOURCE');
    assert.equal(c1.plugins['p-apifail'].reason, 'ERR_GITHUB_HTTP_500');
    assert.equal(c1.plugins['p-draft'].reason, 'ERR_UNTRUSTED_DRAFT_RELEASE');
    assert.equal(c1.plugins['p-badtag'].reason, 'ERR_PLUGIN_RELEASE_INVALID_VERSION');
    assert.equal(c1.plugins['p-good'].updateAvailable, true);
    assert.ok(diags.some((d) => d.code === 'UPDATE_NOTIFY_CALLBACK_ERR'));

    // Uncached checkPluginSelfUpdate triggers a targeted refresh
    const callsBefore = fetchCount;
    const selfChk = await mgr.checkPluginSelfUpdate('p-good');
    assert.equal(selfChk.updateAvailable, true);
    assert.ok(fetchCount > callsBefore);

    // Removing a plugin manifest prunes stale entry on next full check
    fs.unlinkSync(path.join(addonsDir, 'p-badtag.json'));
    const afterPrune = await mgr.checkAllUpdates({ target: 'plugins' });
    assert.equal(afterPrune.plugins['p-badtag'], undefined);

    // applyPluginUpdate catches reconcile callback error without failing update
    assert.equal((await mgr.applyPluginUpdate('bad id!')).reason, 'ERR_INVALID_PLUGIN_ID');
    const updGood = await mgr.applyPluginUpdate('p-good');
    assert.equal(updGood.ok, true);
    assert.equal(updGood.applied, true);
    assert.ok(diags.some((d) => d.code === 'PLUGIN_UPDATE_RECONCILE_ERR'));

    // applyPluginUpdate propagates installer failure cleanly
    const updFail = await mgr.applyPluginUpdate('p-apifail');
    assert.equal(updFail.ok, false);
    assert.equal(updFail.reason, 'ERR_GITHUB_HTTP_500');
    assert.ok(updFail.state);

    // applyHostUpdate enforces ERR_HOST_UPDATE_BUSY when concurrent
    holdHostFetch = true;
    const h1Promise = mgr.applyHostUpdate();
    await hostFetchEnteredP;
    const h2 = await mgr.applyHostUpdate();
    assert.equal(h2.ok, false);
    assert.equal(h2.reason, 'ERR_HOST_UPDATE_BUSY');
    releaseHostFetch();
    const h1 = await h1Promise;
    assert.equal(h1.ok, false);
    assert.equal(h1.reason, 'ERR_GITHUB_HTTP_500');

    mgr.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

// =============================================================================
// 6. host-self-updater.js Security Regressions, Truthful Tiers & Error Paths
// =============================================================================
test('TC-V372-HOST-01: host-self-updater enforces checksum completeness, truthful verifiedTier, runtime integrity, shim patching, and rollback guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0064', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-host-'));
  try {
    assert.equal(normalizeTagToSemver(null), null);
    assert.equal(normalizeTagToSemver('v'), null);
    assert.equal(normalizeTagToSemver('v3.8.0-rc.1'), '3.8.0-rc.1');

    // 1. checkHostUpdate error branches
    assert.equal((await checkHostUpdate({ currentHostVersion: '3.7.0', trustedSourcesPolicy: [] })).reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
    assert.equal(
      (await checkHostUpdate({
        currentHostVersion: '3.7.0',
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.8.0', draft: true, assets: [] } }),
      })).reason,
      'ERR_UNTRUSTED_DRAFT_RELEASE'
    );
    assert.equal(
      (await checkHostUpdate({
        currentHostVersion: 'not-semver',
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.8.0', assets: [] } }),
      })).reason,
      'ERR_INVALID_HOST_VERSION'
    );

    // 2. verifyDistRuntimeTreeIntegrity edge branches
    const badRtDir = path.join(root, 'bad-rt');
    fs.mkdirSync(path.join(badRtDir, 'main'), { recursive: true });
    fs.mkdirSync(path.join(badRtDir, 'preload'), { recursive: true });
    fs.mkdirSync(path.join(badRtDir, 'renderer'), { recursive: true });
    fs.mkdirSync(path.join(badRtDir, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(badRtDir, 'main', 'init-main.js'), 'a', 'utf8');
    fs.writeFileSync(path.join(badRtDir, 'preload', 'preload-bridge.cjs'), 'b', 'utf8');
    fs.writeFileSync(path.join(badRtDir, 'renderer', 'kernel-bundle.cjs'), 'c', 'utf8');
    fs.writeFileSync(path.join(badRtDir, 'tools', 'build-remote-cli.cjs'), 'd', 'utf8');

    // Invalid schema (non-hex buildSha8)
    fs.writeFileSync(path.join(badRtDir, 'build-manifest.json'), JSON.stringify({ buildSha8: 'BAD', buildSha256: '0'.repeat(64), files: {} }), 'utf8');
    assert.equal(verifyDistRuntimeTreeIntegrity(badRtDir).reason, 'ERR_RUNTIME_BUILD_MANIFEST_INVALID');

    // Missing required file entry in files map -> ERR_RUNTIME_FILE_UNLISTED
    fs.writeFileSync(
      path.join(badRtDir, 'build-manifest.json'),
      JSON.stringify({ buildSha8: '11223344', buildSha256: 'a'.repeat(64), files: { 'main/init-main.js': sha256('a') } }),
      'utf8'
    );
    assert.equal(verifyDistRuntimeTreeIntegrity(badRtDir).reason, 'ERR_RUNTIME_FILE_UNLISTED:preload/preload-bridge.cjs');

    // fileCount mismatch -> ERR_RUNTIME_INTEGRITY_MISMATCH
    fs.writeFileSync(
      path.join(badRtDir, 'build-manifest.json'),
      JSON.stringify({
        buildSha8: '11223344',
        buildSha256: 'a'.repeat(64),
        fileCount: 99,
        files: {
          'main/init-main.js': sha256('a'),
          'preload/preload-bridge.cjs': sha256('b'),
          'renderer/kernel-bundle.cjs': sha256('c'),
          'tools/build-remote-cli.cjs': sha256('d'),
        },
      }),
      'utf8'
    );
    assert.equal(verifyDistRuntimeTreeIntegrity(badRtDir).reason, 'ERR_RUNTIME_INTEGRITY_MISMATCH');

    // Traversal entry inside files -> ERR_RUNTIME_BUILD_MANIFEST_INVALID
    fs.writeFileSync(
      path.join(badRtDir, 'build-manifest.json'),
      JSON.stringify({
        buildSha8: '11223344',
        buildSha256: 'a'.repeat(64),
        files: {
          'main/init-main.js': sha256('a'),
          'preload/preload-bridge.cjs': sha256('b'),
          'renderer/kernel-bundle.cjs': sha256('c'),
          'tools/build-remote-cli.cjs': sha256('d'),
          '../escape.js': sha256('x'),
        },
      }),
      'utf8'
    );
    assert.equal(verifyDistRuntimeTreeIntegrity(badRtDir).reason, 'ERR_RUNTIME_BUILD_MANIFEST_INVALID');

    // Missing extra file listed in manifest -> ERR_RUNTIME_INTEGRITY_MISMATCH
    fs.writeFileSync(
      path.join(badRtDir, 'build-manifest.json'),
      JSON.stringify({
        buildSha8: '11223344',
        buildSha256: 'a'.repeat(64),
        files: {
          'main/init-main.js': sha256('a'),
          'preload/preload-bridge.cjs': sha256('b'),
          'renderer/kernel-bundle.cjs': sha256('c'),
          'tools/build-remote-cli.cjs': sha256('d'),
          'main/missing.js': sha256('x'),
        },
      }),
      'utf8'
    );
    assert.equal(verifyDistRuntimeTreeIntegrity(badRtDir).reason, 'ERR_RUNTIME_INTEGRITY_MISMATCH');

    // 3. patchLoaderShimVersionAndRuntime: missing module.exports= & Windows backslash path replacement
    assert.equal(
      patchLoaderShimVersionAndRuntime('const hostVersion="3.7.0"; const buildSha8="11223344";', {
        nextVersion: '3.8.0',
        nextBuildSha8: 'aabbccdd',
      }).reason,
      'ERR_LOADER_SHIM_PATCH_FAILED'
    );
    const winShim = [
      '// Auto-generated thin v3.7.0 entry shim.',
      'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\dev";',
      'const H = { hostVersion:"3.7.0", buildSha8:"dev" };',
      'module.exports={H, RUNTIME_DIR};',
    ].join('\n');
    const patchedWin = patchLoaderShimVersionAndRuntime(winShim, { nextVersion: '3.8.0', nextBuildSha8: 'deadbeef' });
    assert.equal(patchedWin.ok, true);
    assert.ok(patchedWin.source.includes('runtime\\\\deadbeef'));
    assert.ok(patchedWin.source.includes('3.8.0'));

    // 4. applyHostUpdate security regressions: ERR_ASSET_CHECKSUM_MISSING + all 4 truthful verifiedTiers
    const hostDir = path.join(root, 'host');
    const loaderPath = writeValidLoaderShim(hostDir, { hostVersion: '3.7.0', buildSha8: '11223344' });
    const { publicKey, privateKey } = generateEd25519Pair();
    const { tarBuf: rtTar380, buildSha8: sha8_380 } = buildFakeRuntimeArchive({ version: '3.8.0' });

    // (a) ERR_ASSET_CHECKSUM_MISSING when SHA256SUMS.txt exists and archive asset is omitted
    const unrelatedSums = Buffer.from(`${'a'.repeat(64)}  unrelated.tar.gz\n`, 'utf8');
    const missingAssetCs = await applyHostUpdate({
      currentHostVersion: '3.7.0',
      hostDataDir: hostDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.8.0',
          assets: [
            { name: 'extenra-runtime-v3.8.0.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.8.0.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? unrelatedSums : rtTar380 }),
    });
    assert.equal(missingAssetCs.ok, false);
    assert.equal(missingAssetCs.reason, 'ERR_ASSET_CHECKSUM_MISSING');

    // (b) ERR_ASSET_CHECKSUM_MISSING when SHA256SUMS.txt exists and codeload fallback is attempted
    const missingCodeloadCs = await applyHostUpdate({
      currentHostVersion: '3.7.0',
      hostDataDir: hostDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.8.0',
          assets: [
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? unrelatedSums : rtTar380 }),
    });
    assert.equal(missingCodeloadCs.ok, false);
    assert.equal(missingCodeloadCs.reason, 'ERR_ASSET_CHECKSUM_MISSING');

    // (c) Truthful verifiedTier 1: 'ed25519-signed'
    const hostSumsText = `${sha256(rtTar380)}  extenra-runtime-v3.8.0.tar.gz\n`;
    const hostSigBuf = signEd25519Base64(hostSumsText, privateKey);
    const tierSigned = await applyHostUpdate({
      currentHostVersion: '3.7.0',
      hostDataDir: hostDir,
      ref: 'v3.8.0',
      trustedSourcesPolicy: {
        ...createDefaultTrustedSourcesPolicy(),
        hostSource: { owner: 'jaeseongs95', repo: 'extenra', publicKeyPem: publicKey, requireSignature: true },
      },
      fetchJson: async (u) => {
        assert.ok(u.endsWith('/releases/tags/v3.8.0'));
        return {
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.8.0',
            assets: [
              { name: 'extenra-runtime-v3.8.0.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.8.0.tar.gz' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
              { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig' },
            ],
          },
        };
      },
      fetchBuffer: async (u) => {
        if (u.endsWith('.sig')) return { ok: true, status: 200, buffer: hostSigBuf };
        if (u.endsWith('SHA256SUMS.txt')) return { ok: true, status: 200, buffer: Buffer.from(hostSumsText, 'utf8') };
        return { ok: true, status: 200, buffer: rtTar380 };
      },
    });
    assert.equal(tierSigned.ok, true);
    assert.equal(tierSigned.verifiedTier, 'ed25519-signed');
    assert.equal(tierSigned.signatureVerified, true);
    assert.equal(tierSigned.buildSha8, sha8_380);

    // (d) Truthful verifiedTier 2: 'release-checksum-verified'
    const { tarBuf: rtTar381 } = buildFakeRuntimeArchive({ version: '3.8.1' });
    const sums381 = Buffer.from(`${sha256(rtTar381)}  extenra-runtime-v3.8.1.tar.gz\n`, 'utf8');
    const tierChecksum = await applyHostUpdate({
      currentHostVersion: '3.8.0',
      hostDataDir: hostDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.8.1',
          assets: [
            { name: 'extenra-runtime-v3.8.1.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.8.1.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({ ok: true, status: 200, buffer: u.endsWith('SHA256SUMS.txt') ? sums381 : rtTar381 }),
    });
    assert.equal(tierChecksum.ok, true);
    assert.equal(tierChecksum.verifiedTier, 'release-checksum-verified');
    assert.equal(tierChecksum.signatureVerified, false);

    // (e) Truthful verifiedTier 3: 'release-digest-verified' (asset.digest only, no SHA256SUMS.txt)
    const { tarBuf: rtTar382 } = buildFakeRuntimeArchive({ version: '3.8.2' });
    const tierDigest = await applyHostUpdate({
      currentHostVersion: '3.8.1',
      hostDataDir: hostDir,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.8.2',
          assets: [
            {
              name: 'extenra-runtime-v3.8.2.tar.gz',
              browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.8.2.tar.gz',
              digest: `sha256:${sha256(rtTar382)}`,
            },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar382 }),
    });
    assert.equal(tierDigest.ok, true);
    assert.equal(tierDigest.verifiedTier, 'release-digest-verified');
    assert.equal(tierDigest.signatureVerified, false);

    // (f) Truthful verifiedTier 4: 'trusted-release-tag' (codeload fallback without checksums/digest)
    const { tarBuf: rtTar383 } = buildFakeRuntimeArchive({ version: '3.8.3' });
    const tierTag = await applyHostUpdate({
      currentHostVersion: '3.8.2',
      hostDataDir: hostDir,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.8.3', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar383 }),
    });
    assert.equal(tierTag.ok, true);
    assert.equal(tierTag.verifiedTier, 'trusted-release-tag');

    // 5. applyHostUpdate error & rollback branches
    assert.equal((await applyHostUpdate({ currentHostVersion: '3.7.0', hostDataDir: hostDir, trustedSourcesPolicy: [] })).reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: false, status: 500, reason: 'ERR_GITHUB_HTTP_500' }),
      })).reason,
      'ERR_GITHUB_HTTP_500'
    );
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', draft: true, assets: [] } }),
      })).reason,
      'ERR_UNTRUSTED_DRAFT_RELEASE'
    );
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'bad-ver', assets: [] } }),
      })).reason,
      'ERR_HOST_RELEASE_INVALID_VERSION'
    );
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.9.0',
            assets: [{ name: 'extenra-runtime.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime.tar.gz' }],
          },
        }),
        fetchBuffer: async () => ({ ok: false, status: 502, reason: 'ERR_GITHUB_HTTP_502', buffer: null }),
      })).reason,
      'ERR_GITHUB_HTTP_502'
    );
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: false, status: 503, reason: 'ERR_GITHUB_HTTP_503', buffer: null }),
      })).reason,
      'ERR_GITHUB_HTTP_503'
    );
    // Corrupt tar.gz -> extract failure
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: Buffer.from('corrupt') }),
      })).ok,
      false
    );
    // Malformed package.json -> ERR_HOST_PACKAGE_VERSION_MISMATCH
    const badPkgTar = buildDeterministicTarGz([{ name: 'r/package.json', content: '{bad' }]);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: badPkgTar }),
      })).reason,
      'ERR_HOST_PACKAGE_VERSION_MISMATCH'
    );
    // Archive without package.json -> ERR_HOST_PACKAGE_VERSION_MISMATCH
    const noPkgTar = buildDeterministicTarGz([{ name: 'r/README.md', content: 'hi' }]);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: noPkgTar }),
      })).reason,
      'ERR_HOST_PACKAGE_VERSION_MISMATCH'
    );
    // Archive without build-manifest.json -> ERR_RUNTIME_DIR_MISSING
    const noManifestTar = buildDeterministicTarGz([
      { name: 'r/package.json', content: JSON.stringify({ name: '@extenra/host', version: '3.9.0' }) },
      { name: 'r/README.md', content: 'hi' },
    ]);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.7.0',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: noManifestTar }),
      })).reason,
      'ERR_RUNTIME_DIR_MISSING'
    );

    // Invalid Ed25519 signature in host release rejects before extraction
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.8.3',
        hostDataDir: hostDir,
        trustedSourcesPolicy: {
          ...createDefaultTrustedSourcesPolicy(),
          hostSource: { owner: 'jaeseongs95', repo: 'extenra', publicKeyPem: publicKey, requireSignature: true },
        },
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.9.0',
            assets: [
              { name: 'extenra-runtime-v3.9.0.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.0.tar.gz' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
              { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt.sig' },
            ],
          },
        }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: u.endsWith('.sig') ? Buffer.alloc(64, 0x33) : Buffer.from(`${'a'.repeat(64)}  extenra-runtime-v3.9.0.tar.gz\n`),
        }),
      })).reason,
      'ERR_ASSET_SIGNATURE_INVALID'
    );

    // Tampered file inside host runtime archive fails verifyDistRuntimeTreeIntegrity
    const tamperedRtTar = buildDeterministicTarGz([
      {
        name: 'extenra/package.json',
        content: JSON.stringify({ name: '@extenra/host', version: '3.9.0' }),
      },
      {
        name: 'extenra/dist/runtime/build-manifest.json',
        content: JSON.stringify({
          schemaVersion: 1,
          buildSha8: '11223344',
          buildSha256: 'a'.repeat(64),
          fileCount: 4,
          files: {
            'main/init-main.js': sha256('expected'),
            'preload/preload-bridge.cjs': sha256('b'),
            'renderer/kernel-bundle.cjs': sha256('c'),
            'tools/build-remote-cli.cjs': sha256('d'),
          },
        }),
      },
      { name: 'extenra/dist/runtime/main/init-main.js', content: 'TAMPERED' },
      { name: 'extenra/dist/runtime/preload/preload-bridge.cjs', content: 'b' },
      { name: 'extenra/dist/runtime/renderer/kernel-bundle.cjs', content: 'c' },
      { name: 'extenra/dist/runtime/tools/build-remote-cli.cjs', content: 'd' },
    ]);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.8.3',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: tamperedRtTar }),
      })).reason,
      'ERR_RUNTIME_INTEGRITY_MISMATCH'
    );

    // Symlinked runtimeBaseDir -> ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK
    const extTarget = path.join(root, 'ext-rt');
    fs.mkdirSync(extTarget, { recursive: true });
    const symRtBase = path.join(root, 'sym-rt-base');
    fs.symlinkSync(extTarget, symRtBase, LINK_TYPE_DIR);
    const { tarBuf: rtTar390, buildSha8: sha8_390 } = buildFakeRuntimeArchive({ version: '3.9.0' });
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.8.3',
        hostDataDir: hostDir,
        loaderScriptPath: loaderPath,
        runtimeBaseDir: symRtBase,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar390 }),
      })).reason,
      'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK'
    );

    // Symlinked targetRuntimeDir -> ERR_SYMLINK_NOT_ALLOWED
    const symTargetRtDir = path.join(hostDir, 'runtime', sha8_390);
    fs.symlinkSync(extTarget, symTargetRtDir, LINK_TYPE_DIR);
    assert.equal(
      (await applyHostUpdate({
        currentHostVersion: '3.8.3',
        hostDataDir: hostDir,
        fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
        fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar390 }),
      })).reason,
      'ERR_SYMLINK_NOT_ALLOWED'
    );
    fs.unlinkSync(symTargetRtDir);

    // Corrupted pre-existing targetRuntimeDir is replaced cleanly, and unpatchable loader rolls back staged dir
    const badLoaderHostDir = path.join(root, 'bad-loader-host');
    fs.mkdirSync(path.join(badLoaderHostDir, 'runtime', sha8_390), { recursive: true });
    fs.writeFileSync(path.join(badLoaderHostDir, 'runtime', sha8_390, 'stale.txt'), 'corrupt', 'utf8');
    fs.writeFileSync(path.join(badLoaderHostDir, 'addon-host-loader.js'), '// unpatchable shim without exports\n', 'utf8');
    const patchFailRes = await applyHostUpdate({
      currentHostVersion: '3.8.3',
      hostDataDir: badLoaderHostDir,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar390 }),
    });
    assert.equal(patchFailRes.ok, false);
    assert.equal(patchFailRes.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
    // Pre-existing runtime dir must be restored intact via atomic rollback (no .stage/.bak leaks)
    assert.equal(fs.readFileSync(path.join(badLoaderHostDir, 'runtime', sha8_390, 'stale.txt'), 'utf8'), 'corrupt');
    const badEntries = fs.readdirSync(path.join(badLoaderHostDir, 'runtime'));
    assert.equal(badEntries.some((n) => n.startsWith('.stage.') || n.startsWith('.bak.')), false);

    // Fresh runtime dir (non-existent before update) is removed on loader patch rollback
    const freshBadLoaderHostDir = path.join(root, 'fresh-bad-loader-host');
    fs.mkdirSync(path.join(freshBadLoaderHostDir, 'runtime'), { recursive: true });
    fs.writeFileSync(path.join(freshBadLoaderHostDir, 'addon-host-loader.js'), '// unpatchable shim\n', 'utf8');
    const freshPatchFail = await applyHostUpdate({
      currentHostVersion: '3.8.3',
      hostDataDir: freshBadLoaderHostDir,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar390 }),
    });
    assert.equal(freshPatchFail.ok, false);
    assert.equal(freshPatchFail.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
    assert.equal(fs.existsSync(path.join(freshBadLoaderHostDir, 'runtime', sha8_390)), false);

    // Backup write failure (addon-host-loader.prev.js is a directory) triggers catch rollback & removes staged runtime
    const rbHostDir = path.join(root, 'rb-host');
    writeValidLoaderShim(rbHostDir, { hostVersion: '3.8.3', buildSha8: '11223344' });
    fs.mkdirSync(path.join(rbHostDir, 'addon-host-loader.prev.js'), { recursive: true });
    const rbRes = await applyHostUpdate({
      currentHostVersion: '3.8.3',
      hostDataDir: rbHostDir,
      fetchJson: async () => ({ ok: true, status: 200, data: { tag_name: 'v3.9.0', assets: [] } }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: rtTar390 }),
    });
    assert.equal(rbRes.ok, false);
    assert.equal(rbRes.reason, 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK');
    assert.equal(fs.existsSync(path.join(rbHostDir, 'runtime', sha8_390)), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));

// =============================================================================
// 7. trusted-asset-verifier.js Boundary & Cryptographic Edge Cases
// =============================================================================
test('TC-V372-TRUST-01: trusted-asset-verifier handles malformed inputs, key types, signature formats, checksum parsing, and policy mutations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0065', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v372-trust-'));
  try {
    // 1. Owner & repo slug parsing
    assert.equal(isValidGitHubOwner('valid-owner1'), true);
    assert.equal(isValidGitHubOwner('-leading-dash'), false);
    assert.equal(isValidGitHubOwner(null), false);

    assert.deepEqual(parseRepoSlug('https://github.com/Org-A/My.Repo.git///'), {
      owner: 'Org-A',
      repo: 'My.Repo',
      slug: 'Org-A/My.Repo',
    });
    assert.equal(parseRepoSlug(123), null);
    assert.equal(parseRepoSlug('only-one'), null);
    assert.equal(parseRepoSlug('org/..'), null);
    assert.equal(parseRepoSlug('-bad/repo'), null);

    // 2. Ed25519 key parsing: null, >4096 bytes, RSA key rejected
    assert.deepEqual(parseEd25519PublicKey(''), { ok: true, keyObj: null, normalizedPem: null });
    assert.equal(parseEd25519PublicKey('x'.repeat(5000)).reason, 'ERR_INVALID_ED25519_PUBLIC_KEY');
    const rsaPair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    assert.equal(parseEd25519PublicKey(rsaPair.publicKey).reason, 'ERR_INVALID_ED25519_PUBLIC_KEY');

    // 3. normalizeTrustedSourcesPolicy edge cases
    const normPerm = normalizeTrustedSourcesPolicy({
      mode: 'permissive',
      autoUpdate: { enabled: false, checkIntervalHours: 999 },
      trustedOwners: ['OwnerA', 'ownera', ''],
      trustedRepos: [{ owner: 'org-x', name: 'repo-y', allowedPluginIds: ['p-1', 'p-1'] }],
    });
    assert.equal(normPerm.mode, 'permissive');
    assert.equal(normPerm.autoUpdate.checkIntervalHours, 168);
    assert.deepEqual(normPerm.trustedOwners, ['OwnerA']);
    assert.equal(normPerm.trustedRepos[0].repo, 'org-x/repo-y');
    assert.deepEqual(normPerm.trustedRepos[0].allowedPluginIds, ['p-1']);
    assert.throws(
      () => normalizeTrustedSourcesPolicy({ trustedRepos: [{ owner: 'org-x', name: 'repo-y', allowedPluginIds: ['p-1', 'bad id!'] }] }),
      /ERR_TRUSTED_SOURCES_CORRUPTED/
    );
    assert.equal(normalizeTrustedSourcesPolicy({ autoUpdate: { checkIntervalHours: -5 } }).autoUpdate.checkIntervalHours, 6);

    assert.throws(() => normalizeTrustedSourcesPolicy({ hostSource: { owner: '-bad', repo: 'x' } }), /ERR_TRUSTED_SOURCES_CORRUPTED/);
    assert.throws(() => normalizeTrustedSourcesPolicy({ hostSource: { publicKeyPem: 'BAD' } }), /ERR_INVALID_ED25519_PUBLIC_KEY/);
    assert.throws(() => normalizeTrustedSourcesPolicy({ trustedOwners: ['-bad'] }), /ERR_TRUSTED_SOURCES_CORRUPTED/);
    assert.throws(() => normalizeTrustedSourcesPolicy({ trustedRepos: [{ repo: 'invalid' }] }), /ERR_TRUSTED_SOURCES_CORRUPTED/);

    // 4. saveTrustedSourcesPolicyAtomic & updateTrustedSourcesPolicy error branches
    assert.equal(saveTrustedSourcesPolicyAtomic(null, createDefaultTrustedSourcesPolicy()).reason, 'ERR_TRUSTED_SOURCES_PATH_UNCONFIGURED');
    assert.equal(saveTrustedSourcesPolicyAtomic(path.join(root, 'bad.json'), []).reason, 'ERR_TRUSTED_SOURCES_CORRUPTED');
    const dirTarget = path.join(root, 'policy-is-dir');
    fs.mkdirSync(dirTarget, { recursive: true });
    assert.equal(saveTrustedSourcesPolicyAtomic(dirTarget, createDefaultTrustedSourcesPolicy()).reason, 'ERR_TRUSTED_SOURCES_NON_REGULAR_OR_SYMLINK');

    const tsPath = path.join(root, 'trusted-sources.json');
    assert.equal(updateTrustedSourcesPolicy(tsPath, { addOwner: '-bad-owner' }).reason, 'ERR_INVALID_GITHUB_OWNER');
    assert.equal(updateTrustedSourcesPolicy(tsPath, { addRepo: 'not-a-slug' }).reason, 'ERR_INVALID_GITHUB_URL');
    assert.equal(updateTrustedSourcesPolicy(tsPath, { hostSource: { publicKeyPem: 'BAD_KEY' } }).reason, 'ERR_INVALID_ED25519_PUBLIC_KEY');
    // String addRepo shorthand works
    const strRepoRes = updateTrustedSourcesPolicy(tsPath, { addRepo: 'partner/repo-a' });
    assert.equal(strRepoRes.ok, true);
    assert.equal(strRepoRes.policy.trustedRepos[0].repo, 'partner/repo-a');

    // Corrupted policy file causes updateTrustedSourcesPolicy to fail closed
    const corrTs = path.join(root, 'corrupt-ts.json');
    fs.writeFileSync(corrTs, '{bad', 'utf8');
    assert.equal(updateTrustedSourcesPolicy(corrTs, { addOwner: 'ok-owner' }).reason, 'ERR_TRUSTED_SOURCES_READ_FAILED');

    // 5. evaluateTrustedSource edge cases
    assert.equal(evaluateTrustedSource({ owner: 'a', repo: 'b' }, null).reason, 'ERR_TRUSTED_SOURCES_UNCONFIGURED');
    assert.equal(evaluateTrustedSource({ owner: '', repo: 'b' }, createDefaultTrustedSourcesPolicy()).reason, 'ERR_UNTRUSTED_ASSET_SOURCE');
    const ownerReqSig = evaluateTrustedSource(
      { owner: 'JAESEONGS95', repo: 'any-repo' },
      { ...createDefaultTrustedSourcesPolicy(), requireSignedRelease: true }
    );
    assert.equal(ownerReqSig.ok, true);
    assert.equal(ownerReqSig.ruleKind, 'trustedOwner');
    assert.equal(ownerReqSig.requireSignature, true);

    // 6. Checksum asset names, discovery & parsing
    assert.equal(isChecksumAssetName(null), false);
    assert.equal(isChecksumAssetName('SHA256SUMS.txt'), true);
    assert.equal(isChecksumAssetName('checksums.sha256'), true);
    assert.equal(isChecksumAssetName('pkg.sha256.txt'), true);
    assert.equal(isChecksumAssetName('pkg-sha256.txt'), true);
    assert.equal(isChecksumAssetName('readme.md'), false);

    const foundPref = findChecksumAndSigAssets(
      [
        { name: 'custom.sums', browser_download_url: 'https://objects.githubusercontent.com/custom.sums' },
        { name: 'SHA256SUMS.sig', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.sig' },
      ],
      'custom.sums'
    );
    assert.equal(foundPref.checksumAsset.name, 'custom.sums');
    assert.equal(foundPref.sigAsset.name, 'SHA256SUMS.sig');

    const hexA = 'a'.repeat(64);
    const hexB = 'b'.repeat(64);
    const parsedSums = parseSha256SumsText([
      '',
      '# header comment',
      'too-short',
      `${'z'.repeat(64)}  non-hex.tar.gz`,
      `${hexA}:no-space-sep.tar.gz`,
      `${hexA}  ../traversal.tar.gz`,
      `${hexA}  /abs/path.tar.gz`,
      `${hexA}  win\\path.tar.gz`,
      `${hexA}  CON.txt`,
      `${hexA} *binary-mode.tar.gz`,
      `${hexB}\t./tab-file.tar.gz`,
      `${hexB}\t./nested/dir/ignored.tar.gz`,
    ].join('\n'));
    assert.equal(parsedSums.size, 2);
    assert.equal(parsedSums.get('binary-mode.tar.gz'), hexA);
    assert.equal(parsedSums.get('tab-file.tar.gz'), hexB);
    assert.equal(parsedSums.has('ignored.tar.gz'), false);
    assert.equal(parseSha256SumsText(null).size, 0);

    // 7. verifyEd25519Signature: raw 64-byte sig, invalid inputs, bad base64, wrong length
    const { publicKey, privateKey } = generateEd25519Pair();
    const payload = Buffer.from('signed-payload', 'utf8');
    const rawSig = signEd25519Raw(payload, privateKey);
    assert.equal(rawSig.length, 64);
    assert.equal(verifyEd25519Signature(payload, rawSig, publicKey), true);
    assert.equal(verifyEd25519Signature('not-buf', rawSig, publicKey), false);
    assert.equal(verifyEd25519Signature(payload, Buffer.from('!!!not-base64!!!'), publicKey), false);
    assert.equal(verifyEd25519Signature(payload, Buffer.from('AAAA'), publicKey), false);
    assert.equal(verifyEd25519Signature(payload, rawSig, 'INVALID_PEM'), false);

    // 8. verifyReleaseChecksumsAndSignature error branches
    const noKeyRes = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [],
      sourceRule: { requireSignature: true, publicKeyPem: null },
      policy: {},
      fetchBufferFn: async () => ({ ok: true, buffer: Buffer.alloc(0) }),
    });
    assert.equal(noKeyRes.reason, 'ERR_TRUSTED_PUBLIC_KEY_MISSING');

    const csDownloadFail = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt' }],
      sourceRule: {},
      policy: {},
      fetchBufferFn: async () => ({ ok: false, reason: 'ERR_GITHUB_HTTP_500' }),
    });
    assert.equal(csDownloadFail.reason, 'ERR_GITHUB_HTTP_500');

    const csOversize = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt' }],
      sourceRule: {},
      policy: {},
      fetchBufferFn: async () => ({ ok: true, buffer: Buffer.alloc(600 * 1024, 0x20) }),
    });
    assert.equal(csOversize.reason, 'ERR_ASSET_CHECKSUM_MISSING');

    const csDigestFail = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [{
        name: 'SHA256SUMS.txt',
        browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt',
        digest: `sha256:${'0'.repeat(64)}`,
      }],
      sourceRule: {},
      policy: {},
      fetchBufferFn: async () => ({ ok: true, buffer: Buffer.from(`${hexA}  a.tar.gz\n`) }),
    });
    assert.equal(csDigestFail.reason, 'ERR_ASSET_DIGEST_MISMATCH');

    const sigDownloadFail = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt' },
        { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt.sig' },
      ],
      sourceRule: { publicKeyPem: publicKey, requireSignature: true },
      policy: {},
      fetchBufferFn: async (u) => u.endsWith('.sig')
        ? { ok: false, reason: 'ERR_NOT_FOUND' }
        : { ok: true, buffer: Buffer.from(`${hexA}  a.tar.gz\n`) },
    });
    assert.equal(sigDownloadFail.reason, 'ERR_ASSET_SIGNATURE_MISSING');

    const sigInvalid = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [
        { name: 'SHA256SUMS.txt', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt' },
        { name: 'SHA256SUMS.txt.sig', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt.sig' },
      ],
      sourceRule: { publicKeyPem: publicKey, requireSignature: true },
      policy: {},
      fetchBufferFn: async (u) => u.endsWith('.sig')
        ? { ok: true, buffer: Buffer.alloc(64, 0x42) }
        : { ok: true, buffer: Buffer.from(`${hexA}  a.tar.gz\n`) },
    });
    assert.equal(sigInvalid.reason, 'ERR_ASSET_SIGNATURE_INVALID');

    // Empty checksums file fails closed when SHA256SUMS.txt asset is published
    const emptySumsRes = await verifyReleaseChecksumsAndSignature({
      releaseAssets: [{ name: 'SHA256SUMS.txt', browser_download_url: 'https://objects.githubusercontent.com/SHA256SUMS.txt' }],
      sourceRule: {},
      policy: {},
      fetchBufferFn: async () => ({ ok: true, buffer: Buffer.from('# only comments\n') }),
    });
    assert.equal(emptySumsRes.ok, false);
    assert.equal(emptySumsRes.reason, 'ERR_ASSET_CHECKSUM_INVALID');

    // 9. checkGitHubAssetDigest & verifyDownloadedAssetIntegrity edge branches
    assert.equal(checkGitHubAssetDigest(Buffer.from('abc'), { digest: 'md5:1234' }).ok, false);
    assert.equal(checkGitHubAssetDigest(Buffer.from('abc'), { digest: 'md5:1234' }).reason, 'ERR_UNSUPPORTED_ASSET_DIGEST_ALGORITHM');
    assert.equal(checkGitHubAssetDigest(Buffer.from('abc'), { digest: 'sha256:not-hex' }).reason, 'ERR_ASSET_DIGEST_MISMATCH');
    assert.equal(verifyDownloadedAssetIntegrity({ assetName: 'a', buffer: null }).reason, 'ERR_ASSET_EMPTY');
    assert.equal(
      verifyDownloadedAssetIntegrity({ assetName: 'a', buffer: Buffer.from('abc'), checksumsMap: null, requireInChecksums: true }).reason,
      'ERR_ASSET_CHECKSUM_MISSING'
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));
