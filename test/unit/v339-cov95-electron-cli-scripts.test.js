'use strict';

/**
 * High-coverage unit tests for Electron adapters, Core validators/net-policy,
 * CLI composition & factory, SDK test-host, and runtime/hub build scripts.
 *
 * Strictly isolated: uses `os.tmpdir()` with `finally` cleanup; zero writes to
 * live Antigravity `app.asar`, `~/.gemini`, or committed `dist/` / `docs/` trees.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

const netPolicy = require('../../src/core/net-policy');
const manifestValidator = require('../../src/core/manifest-validator');
const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');
const {
  acquireExclusiveLockDetailed,
  releaseExclusiveLock,
} = require('../../src/adapters/fs-lock-atomic');
const { createCliApp } = require('../../src/cli/main');
const addonHostBin = require('../../bin/addon-host');
const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');
const {
  resolveTrustPolicyPaths,
  createElectronTrustPolicyPort,
} = require('../../src/adapters/electron/trust-policy-store');
const hostLoaderBuilder = require('../../src/adapters/electron/host-loader-builder');
const asarPatcher = require('../../src/adapters/electron/asar-patcher');
const lifecyclePortMod = require('../../src/adapters/electron/electron-host-lifecycle-port');
const updateReconciler = require('../../src/adapters/electron/update-reconciler');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const buildRuntime = require('../../scripts/build-runtime');
const buildHub = require('../../scripts/build-hub');

function makeTmpDir(prefix = 'extenra-v339-cov-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function isNodeTestProtocolChunk(s) {
  return /^(?:TAP version |# Subtest:|ok \d+|not ok \d+|\d+\.\.\d+|  ---|\.\.\.|# tests |# suites |# pass |# fail |# cancelled |# skipped |# todo |# duration_ms )/.test(s);
}

function captureStdout(fn) {
  const chunks = [];
  const origWrite = process.stdout.write;
  process.stdout.write = function wrappedStdoutWrite(chunk, encoding, cb) {
    const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
    if (isNodeTestProtocolChunk(s)) {
      return origWrite.call(process.stdout, chunk, encoding, cb);
    }
    chunks.push(s);
    if (typeof encoding === 'function') encoding();
    else if (typeof cb === 'function') cb();
    return true;
  };
  let result;
  try {
    result = fn();
  } catch (err) {
    process.stdout.write = origWrite;
    throw err;
  }
  if (result && typeof result.then === 'function') {
    return result.finally(() => {
      process.stdout.write = origWrite;
    }).then((value) => ({ value, output: chunks.join('') }));
  }
  process.stdout.write = origWrite;
  return { value: result, output: chunks.join('') };
}

function createTempAsar(dir, filesObj, asarFilename = 'app.asar') {
  const rootFiles = {};
  const chunks = [];
  let offset = 0;
  for (const [rel, content] of Object.entries(filesObj)) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8');
    const hash = crypto.createHash('sha256').update(buf).digest('hex');
    const entry = {
      size: buf.length,
      offset: String(offset),
      integrity: {
        algorithm: 'SHA256',
        hash,
        blockSize: 4 * 1024 * 1024,
        blocks: [hash],
      },
    };
    const parts = rel.split('/');
    let node = rootFiles;
    for (let i = 0; i < parts.length - 1; i += 1) {
      if (!node[parts[i]]) node[parts[i]] = { files: {} };
      node = node[parts[i]].files;
    }
    node[parts[parts.length - 1]] = entry;
    chunks.push(buf);
    offset += buf.length;
  }
  const headerStrBuf = Buffer.from(JSON.stringify({ files: rootFiles }), 'utf8');
  const aligned = Math.ceil(headerStrBuf.length / 4) * 4;
  const u8 = 4 + aligned;
  const u4 = 4 + u8;
  const hdr = Buffer.alloc(8 + u4, 0);
  hdr.writeUInt32LE(4, 0);
  hdr.writeUInt32LE(u4, 4);
  hdr.writeUInt32LE(u8, 8);
  hdr.writeUInt32LE(headerStrBuf.length, 12);
  headerStrBuf.copy(hdr, 16);
  const asarPath = path.join(dir, asarFilename);
  fs.mkdirSync(path.dirname(asarPath), { recursive: true });
  fs.writeFileSync(asarPath, Buffer.concat([hdr, ...chunks]));
  return asarPath;
}

function makeTestProfile(overrides = {}) {
  return Object.freeze({
    ...ANTIGRAVITY_HOST_PROFILE,
    ...overrides,
  });
}

function makeIsolatedPaths(rootDir, overrides = {}) {
  const hostDataDir = path.join(rootDir, 'host-data');
  const pluginsRoot = path.join(rootDir, 'plugins');
  const addonsDir = path.join(hostDataDir, 'addons.d');
  const backupsDir = path.join(hostDataDir, 'backups');
  const runtimeDir = path.join(hostDataDir, 'runtime');
  const resDir = path.join(rootDir, 'app', 'resources');
  fs.mkdirSync(hostDataDir, { recursive: true });
  fs.mkdirSync(pluginsRoot, { recursive: true });
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(resDir, { recursive: true });
  return {
    HOME_DIR: rootDir,
    HOST_DATA_DIR: hostDataDir,
    PLUGINS_ROOT_DIR: pluginsRoot,
    CONFIG_JSON_PATH: path.join(rootDir, 'config.json'),
    ADDONS_DIR: addonsDir,
    ADDONS_LOCK_PATH: path.join(hostDataDir, 'addon-host-addons.lock'),
    LOADER_SCRIPT_PATH: path.join(hostDataDir, 'addon-host-loader.js'),
    ASAR_PATH: path.join(resDir, 'app.asar'),
    ASAR_LOCK_PATH: path.join(hostDataDir, 'addon-host-asar.lock'),
    BACKUPS_DIR: backupsDir,
    TRUST_POLICY_PATH: path.join(hostDataDir, 'trust-policy.json'),
    RECONCILE_STATE_PATH: path.join(hostDataDir, 'reconcile-state.json'),
    RUNTIME_DIR: runtimeDir,
    APP_EXECUTABLE_PATH: path.join(rootDir, 'app', 'Antigravity.exe'),
    ...overrides,
  };
}

function makePureMainJs() {
  return [
    '"use strict";',
    '// Header comment line 1 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 2 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 3 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 4 with plenty of ASCII padding for exact size headroom calculation',
    '// Header comment line 5 with plenty of ASCII padding for exact size headroom calculation',
    `const electron_1 = { app: { on: function() {} } };`,
    ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget,
    '  return _event || contents;',
    '});',
    '',
  ].join('\n');
}

function makeValidV3Manifest(pluginId = 'demo-plugin', overrides = {}) {
  return {
    schemaVersion: 4,
    pluginId,
    displayName: 'Demo Plugin',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    ...overrides,
  };
}

function httpGetText(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { body += c; });
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
  });
}

// ============================================================================
// 1. src/core/net-policy.js
// ============================================================================
test('net-policy: covers IPv4/IPv6 special ranges, invalid encodings, FQDN & evaluateNetRequest edges', () => {
  // normalizeHostName edges
  assert.equal(netPolicy.normalizeHostName(null), '');
  assert.equal(netPolicy.normalizeHostName(12345), '');
  assert.equal(netPolicy.normalizeHostName('  API.Example.COM.  '), 'api.example.com');

  // isPublicFqdnHost & isForbiddenHostMatch edges
  assert.equal(netPolicy.isPublicFqdnHost(''), false);
  assert.equal(netPolicy.isPublicFqdnHost('localhost'), false);
  assert.equal(netPolicy.isPublicFqdnHost('sub.local'), false);
  assert.equal(netPolicy.isPublicFqdnHost('api.example.com', { forbiddenHosts: ['', '  ', 'example.com'] }), false);
  assert.equal(netPolicy.isPublicFqdnHost('api.example.com.', { forbiddenHosts: ['other.org'] }), true);

  // isPrivateOrReservedIp: non-string / empty / invalid IPv4 octets
  assert.equal(netPolicy.isPrivateOrReservedIp(null), true);
  assert.equal(netPolicy.isPrivateOrReservedIp(123), true);
  assert.equal(netPolicy.isPrivateOrReservedIp('   '), true);
  assert.equal(netPolicy.isPrivateOrReservedIp('01.2.3.4'), true);
  assert.equal(netPolicy.isPrivateOrReservedIp('256.1.1.1'), true);
  assert.equal(netPolicy.isPrivateOrReservedIp('1.2.3.-1'), true);

  // Special IPv4 ranges (true and adjacent false branches)
  for (const privIp of [
    '0.0.0.1',
    '10.0.0.1',
    '127.0.0.1',
    '100.64.0.1',
    '169.254.169.254',
    '172.16.0.1',
    '192.168.1.1',
    '192.0.0.1',
    '192.0.2.1',
    '198.18.0.1',
    '198.19.255.254',
    '198.51.100.1',
    '203.0.113.1',
    '224.0.0.1',
    '240.0.0.1',
    '255.255.255.255',
  ]) {
    assert.equal(netPolicy.isPrivateOrReservedIp(privIp), true, `expected private/reserved: ${privIp}`);
  }
  for (const pubIp of ['8.8.8.8', '192.0.1.1', '192.1.0.1', '198.20.0.1', '198.51.101.1', '203.0.114.1', '223.255.255.254']) {
    assert.equal(netPolicy.isPrivateOrReservedIp(pubIp), false, `expected public: ${pubIp}`);
  }

  // IPv6 expansion & special ranges
  for (const privV6 of [
    '[::1]',
    '::',
    'fe80::1%eth0',
    'not-an-ip-at-all',
    '::ffff:999.0.0.1',
    '2001::1::2',
    '1:2:3',
    '1:2:3:4:5:6:7:8:9',
    '1:2:3:4:5:6:7:8::1',
    '2001:db8::zzzz',
    '::127.0.0.1',
    '::ffff:127.0.0.1',
    '::ffff:0:127.0.0.1',
    '64:ff9b::127.0.0.1',
    '64:ff9b:1::1',
    '100::1',
    '2002::1',
    '2001:0::1',
    'fc00::1',
    'fd12::1',
    'fe80::1',
    'fec0::1',
    'ff02::1',
    '2001:db8::1',
    // v4.1.0: IPv4-embedded / IPv4-mapped / IPv4-translated / NAT64 / IANA 0000::/8 IPv6 are unconditionally blocked
    '::8.8.8.8',
    '::ffff:8.8.8.8',
    '::ffff:0:8.8.8.8',
    '64:ff9b::8.8.8.8',
    '0:0:0:0:0:1:0:1',
    '0:0:0:0:ffff:1:0:1',
    '64:ff9b:0:0:0:1:0:1',
  ]) {
    assert.equal(netPolicy.isPrivateOrReservedIp(privV6), true, `expected private/invalid v6: ${privV6}`);
  }
  for (const pubV6 of [
    '2606:4700:4700::1111',
    '2001:4860:4860:0:0:0:0:8888',
    '2a00:1450:4001:81f::200e',
    '2400:cb00:2048:1::c629:d7a2',
  ]) {
    assert.equal(netPolicy.isPrivateOrReservedIp(pubV6), false, `expected public v6: ${pubV6}`);
  }

  // evaluateNetRequest with omitted / non-array httpsHosts and empty entries
  const denied = netPolicy.evaluateNetRequest('https://api.example.com/v1', {}, { httpsHosts: null });
  assert.equal(denied.ok, false);
  assert.equal(denied.reason, 'ERR_NET_HOST_NOT_ALLOWED:api.example.com');

  const allowed = netPolicy.evaluateNetRequest('https://api.example.com/v1', {}, { httpsHosts: ['', 'API.Example.com.'] });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.hostname, 'api.example.com');
});

// ============================================================================
// 2. src/core/manifest-validator.js
// ============================================================================
test('manifest-validator: covers SemVer prerelease edges, confined path fsPort edges, custom validators & v3 dom transform', () => {
  // compareSemver prerelease edges
  assert.equal(manifestValidator.compareSemver('1.0.0-01', '1.0.0'), null);
  assert.equal(manifestValidator.compareSemver('1.0.0', '1.0.0-01'), null);
  assert.equal(manifestValidator.compareSemver('1.0.0', '1.0.0-alpha'), 1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha.1', '1.0.0-alpha'), 1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha.1', '1.0.0-alpha.1'), 0);
  assert.ok(manifestValidator.compareSemver('1.0.0-1', '1.0.0-2') < 0);
  assert.equal(manifestValidator.compareSemver('1.0.0-1', '1.0.0-alpha'), -1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha', '1.0.0-1'), 1);
  assert.equal(manifestValidator.compareSemver('1.0.0-alpha', '1.0.0-beta'), -1);
  assert.equal(manifestValidator.compareSemver('1.0.0-beta', '1.0.0-alpha'), 1);

  // resolveConfinedScriptPath without fsPort rejects backslashes/traversal and normalizes valid relative paths
  const portBad = manifestValidator.resolveConfinedScriptPath('./sub\\.\\nested/../index.js', 'plugins/demo///', {
    checkExists: false,
  });
  assert.equal(portBad.ok, false);
  const portOk = manifestValidator.resolveConfinedScriptPath('./sub/nested/index.js', 'plugins/demo///', {
    checkExists: false,
  });
  assert.equal(portOk.ok, true);
  assert.equal(portOk.resolvedPath, 'plugins/demo/sub/nested/index.js');

  const portEmptyBase = manifestValidator.resolveConfinedScriptPath('a//index.js', '', { checkExists: false });
  assert.equal(portEmptyBase.ok, true);
  assert.equal(portEmptyBase.resolvedPath, 'a/index.js');

  const portEsc = manifestValidator.resolveConfinedScriptPath('sub/../../escape.js', 'plugins/demo', { checkExists: false });
  assert.equal(portEsc.ok, false);
  assert.equal(portEsc.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

  // Default fallback validators when validators object is empty
  const fallbackVal = manifestValidator.createManifestValidator({ validators: {} });
  assert.equal(fallbackVal.validate(makeValidV3Manifest('fb-ok')).ok, true);

  // resolveConfinedScriptPath with fsPort edges
  const realFsPort = createNodeFileSystemPort();
  const tmpDir = makeTmpDir('extenra-mv-');
  try {
    const pluginsRoot = path.join(tmpDir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'p1');
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'entry.js'), '// ok\n', 'utf8');

    // io.isAbsolute returns true on custom fsPort
    const absFsPort = { ...realFsPort, isAbsolute: (p) => p === 'pseudo-abs' || realFsPort.isAbsolute(p) };
    const rAbs = manifestValidator.resolveConfinedScriptPath('pseudo-abs', pluginDir, {
      checkExists: false,
      fsPort: absFsPort,
    });
    assert.equal(rAbs.ok, false);
    assert.equal(rAbs.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // relScript === '.' resolves to pluginDir itself -> rel === '' -> escapes
    const rDot = manifestValidator.resolveConfinedScriptPath('.', pluginDir, {
      checkExists: false,
      fsPort: realFsPort,
    });
    assert.equal(rDot.ok, false);
    assert.equal(rDot.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // pluginDir escapes pluginsRootDir
    const rRootEsc = manifestValidator.resolveConfinedScriptPath('entry.js', tmpDir, {
      pluginsRootDir: pluginsRoot,
      checkExists: false,
      fsPort: realFsPort,
    });
    assert.equal(rRootEsc.ok, false);
    assert.equal(rRootEsc.reason, 'ERR_PLUGIN_DIR_ESCAPES_ROOT');

    // realpathSync returns target outside realBase -> ERR_ENTRY_ESCAPES_PLUGIN_DIR
    const escapeRealPort = {
      ...realFsPort,
      realpathSync: (p) => (p.endsWith('entry.js') ? path.join(tmpDir, 'outside.js') : realFsPort.realpathSync(p)),
    };
    const rSymEsc = manifestValidator.resolveConfinedScriptPath('entry.js', pluginDir, {
      pluginsRootDir: pluginsRoot,
      checkExists: true,
      fsPort: escapeRealPort,
    });
    assert.equal(rSymEsc.ok, false);
    assert.equal(rSymEsc.reason, 'ERR_ENTRY_ESCAPES_PLUGIN_DIR');

    // realpathSync throws -> ERR_ENTRY_REALPATH_FAILED
    const throwRealPort = {
      ...realFsPort,
      realpathSync: () => {
        throw new Error('EIO');
      },
    };
    const rRealFail = manifestValidator.resolveConfinedScriptPath('entry.js', pluginDir, {
      pluginsRootDir: pluginsRoot,
      checkExists: true,
      fsPort: throwRealPort,
    });
    assert.equal(rRealFail.ok, false);
    assert.equal(rRealFail.reason, 'ERR_ENTRY_REALPATH_FAILED');
  } finally {
    rmSafe(tmpDir);
  }

  // createManifestValidator with custom permissive validators to reach defensive post-schema checks
  const passAll = () => true;
  const customVal = manifestValidator.createManifestValidator({
    validators: { 4: passAll },
  });

  // Forbidden pluginId
  const forb = customVal.validate({ schemaVersion: 4, pluginId: 'constructor' });
  assert.equal(forb.ok, false);
  assert.equal(forb.reason, 'ERR_FORBIDDEN_PLUGIN_ID');

  // Invalid SemVer minHostVersion (e.g. leading zero in prerelease)
  const badVer = customVal.validate({
    schemaVersion: 4,
    pluginId: 'p1',
    compatibility: { minHostVersion: '2.0.0-01' },
  });
  assert.equal(badVer.ok, false);
  assert.equal(badVer.reason, 'ERR_MANIFEST_SCHEMA_INVALID');

  // Missing mainHookScript when mainHook capability declared
  const missMain = customVal.validate({
    schemaVersion: 4,
    pluginId: 'p1',
    capabilities: ['mainHook'],
    entry: {},
  });
  assert.equal(missMain.ok, false);
  assert.equal(missMain.reason, 'ERR_MISSING_MAIN_HOOK_ENTRY');

  // Undeclared renderer capability when rendererBundle provided
  const undRenderer = customVal.validate({
    schemaVersion: 4,
    pluginId: 'p1',
    capabilities: [],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
  });
  assert.equal(undRenderer.ok, false);
  assert.equal(undRenderer.reason, 'ERR_UNDECLARED_RENDERER_CAPABILITY');

  // Undeclared mainHook capability when mainHookScript provided
  const undMain = customVal.validate({
    schemaVersion: 4,
    pluginId: 'p1',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' },
      mainHookScript: 'm.js',
    },
  });
  assert.equal(undMain.ok, false);
  assert.equal(undMain.reason, 'ERR_UNDECLARED_MAIN_HOOK_CAPABILITY');

  // Missing capabilities and entry fallback to empty
  const emptyCaps = customVal.validate({
    schemaVersion: 4,
    pluginId: 'p-empty',
    version: '1.0.0',
  });
  assert.equal(emptyCaps.ok, true);

  // v3 permissions.dom.documentTransform with respectsNoTranslate: false
  const noTransRes = manifestValidator.validateAddonManifest(
    makeValidV3Manifest('doc-xform', {
      trustLevel: 'trusted',
      permissions: { dom: { documentTransform: true } },
      isolation: { respectsNoTranslate: false },
    })
  );
  assert.equal(noTransRes.ok, false);
  assert.equal(noTransRes.reason, 'ERR_DOCUMENT_TRANSFORM_MUST_RESPECT_NO_TRANSLATE');

  // v3 permissions.dom.documentTransform with trusted + respectsNoTranslate: true
  const validXform = manifestValidator.validateAddonManifest(
    makeValidV3Manifest('doc-xform', {
      trustLevel: 'trusted',
      permissions: { dom: { documentTransform: true } },
      isolation: { respectsNoTranslate: true },
    })
  );
  assert.equal(validXform.ok, true);
  assert.equal(validXform.hasDocumentTransformSlot, true);
});

// ============================================================================
// 3. packages/sdk/src/test-host.js
// ============================================================================
test('sdk/test-host: covers mock DOM edges, secrets gating, configScopes missing & legacy configBridge', async () => {
  const host = createTestHost({
    surface: 'desktop',
    configScopes: null,
    initialSettings: null,
    netHandler: (_pid, url, init) => ({ ok: true, status: 200, url, headers: init.headers || {} }),
  });

  // Mock DOM edge cases
  const defaultEl = host.doc.createElement('');
  assert.equal(defaultEl.tagName, 'DIV');
  assert.equal(host.doc.createElement(null).nodeName, 'DIV');

  defaultEl.textContent = null;
  assert.equal(defaultEl.textContent, '');
  defaultEl.textContent = undefined;
  assert.equal(defaultEl.textContent, '');

  assert.equal(defaultEl.appendChild(null), null);
  assert.equal(defaultEl.insertBefore(null, null), null);

  const c1 = host.doc.createElement('span');
  const c2 = host.doc.createElement('button');
  c2.setAttribute('data-role', 'ok');
  const textNode = host.doc.createTextNode(null);
  assert.equal(textNode.textContent, '');

  defaultEl.insertBefore(c1, null);
  defaultEl.appendChild(c2);
  defaultEl.appendChild(textNode);
  // Reparent c2 before c1
  defaultEl.insertBefore(c2, c1);
  assert.equal(defaultEl.firstChild, c2);
  assert.equal(defaultEl.contains(defaultEl), true);
  assert.equal(defaultEl.contains(c1), true);
  assert.equal(defaultEl.contains(host.doc.createElement('p')), false);

  const openSr = defaultEl.attachShadow();
  assert.equal(openSr.mode, 'open');
  assert.equal(defaultEl.shadowRoot, openSr);

  const closedHost = host.doc.createElement('section');
  const closedSr = closedHost.attachShadow({ mode: 'closed' });
  assert.equal(closedSr.mode, 'closed');
  assert.equal(closedHost.shadowRoot, null);

  // querySelectorAll edge cases
  assert.deepEqual(defaultEl.querySelectorAll(null), []);
  assert.equal(defaultEl.querySelectorAll('div[data-role="ok"]').length, 0);
  assert.equal(defaultEl.querySelectorAll('button[data-role="ok"]').length, 1);
  assert.equal(defaultEl.querySelectorAll('[data-role]').length, 1);
  assert.equal(defaultEl.querySelectorAll('span').length, 1);
  // insertBefore with unknown refNode appends at end; appendChild reparents existing child
  const c3 = host.doc.createElement('em');
  defaultEl.insertBefore(c3, host.doc.createElement('div'));
  c1.appendChild(c3);
  assert.equal(defaultEl.contains(c3), true);
  defaultEl.textContent = 'reset';
  assert.equal(defaultEl.textContent, 'reset');

  // Mount v2 plugin without schemaVersion to exercise schemaVersion fallback
  const ctxV2 = await host.mountPlugin({
    pluginId: 'v2-fallback-plugin',
    trustLevel: 'restricted',
  });
  assert.ok(ctxV2 && typeof ctxV2 === 'object');

  // Mount trusted v3 plugin with allowRead: false secrets + legacy top-level configBridge
  const ctxTrusted = await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'trusted-no-read',
      trustLevel: 'trusted',
      configBridge: { scopes: [{ scopeId: 'missing-scope', access: 'ro' }] },
      permissions: {
        net: { httpsHosts: ['api.example.com'] },
        secrets: { maxKeys: 1, allowRead: false },
      },
    },
    async (c) => {
      assert.equal(c.meta.pluginId, 'trusted-no-read');
    }
  );

  // readConfigScope missing scope
  const missingScope = await ctxTrusted.configBridge.read('missing-scope');
  assert.equal(missingScope.ok, false);
  assert.equal(missingScope.status, 'missing');

  // secrets.keys() before any key is set (empty bucket -> [])
  const listEmpty = await ctxTrusted.secrets.keys();
  assert.deepEqual(listEmpty, []);

  // secrets.get is omitted when allowRead === false
  assert.equal(ctxTrusted.secrets.get, undefined);
  await ctxTrusted.secrets.set('api_key', 'super-secret-value');
  // Exceed maxKeys = 1
  const maxExceed = await ctxTrusted.secrets.set('second_key', 'v2');
  assert.equal(maxExceed.ok, false);
  assert.equal(maxExceed.reason, 'ERR_SECRETS_MAX_KEYS_EXCEEDED');
  // Update existing key is allowed
  const updateOk = await ctxTrusted.secrets.set('api_key', 'updated-secret');
  assert.equal(updateOk.ok, true);
  assert.equal(await ctxTrusted.secrets.has('api_key'), true);
  assert.deepEqual(await ctxTrusted.secrets.keys(), ['api_key']);
  assert.equal(await ctxTrusted.secrets.delete('api_key'), true);
  assert.equal(await ctxTrusted.secrets.has('api_key'), false);

  // Mount trusted plugin with allowRead: true, default maxKeys/maxBytes & secretHeaders resolution
  const ctxReadSecrets = await host.mountPlugin({
    schemaVersion: 3,
    pluginId: 'trusted-read-secrets',
    trustLevel: 'trusted',
    permissions: {
      net: { httpsHosts: ['api.example.com'] },
      secrets: { allowRead: true },
    },
  });
  assert.equal(await ctxReadSecrets.secrets.get('absent_key'), undefined);
  const missSecFetch = await ctxReadSecrets.net.fetch('https://api.example.com/sec', {
    secretHeaders: { Authorization: { secretKey: 'tok', prefix: 'Bearer ' } },
  });
  assert.equal(missSecFetch.ok, false);
  assert.equal(missSecFetch.reason, 'ERR_SECRET_NOT_FOUND:tok');
  await ctxReadSecrets.secrets.set('tok', 'val123');
  assert.equal(await ctxReadSecrets.secrets.get('tok'), 'val123');
  const okSecFetch = await ctxReadSecrets.net.fetch('https://api.example.com/sec', {
    secretHeaders: { Authorization: { secretKey: 'tok', prefix: 'Bearer ' } },
  });
  assert.equal(okSecFetch.ok, true);
  assert.equal(okSecFetch.headers.Authorization, 'Bearer val123');

  // TestHost with populated configScopes (without sha256) & without netHandler
  const host2 = createTestHost({
    surface: 'remote-web',
    remoteBridgeConnected: true,
    configScopes: { 'scope-a': { data: { hello: 'world' } } },
    initialSettings: { 'p-cfg': { status: 'ok', data: { x: 1 } } },
  });
  const ctxCfg = await host2.mountPlugin({
    schemaVersion: 3,
    pluginId: 'p-cfg',
    trustLevel: 'trusted',
    permissions: {
      net: { httpsHosts: ['api.example.com'] },
      configBridge: { scopes: [{ scopeId: 'scope-a', access: 'rw' }] },
    },
  });
  const readOk = await ctxCfg.configBridge.read('scope-a');
  assert.equal(readOk.ok, true);
  assert.equal(readOk.sha256, 'mock-sha');
  const noNetHandlerRes = await ctxCfg.net.fetch('https://api.example.com/x', {});
  assert.equal(noNetHandlerRes.ok, false);
  assert.equal(noNetHandlerRes.reason, 'ERR_TEST_HOST_NET_HANDLER_NOT_CONFIGURED');

  // netFetch with init = null
  const netRes = await ctxTrusted.net.fetch('https://api.example.com/ping', null);
  assert.equal(netRes.ok, true);

  // Mount plugin WITHOUT secrets permission and exercise secretHeaders error
  const ctxNoSecrets = await host.mountPlugin({
    schemaVersion: 3,
    pluginId: 'no-secrets-plugin',
    trustLevel: 'restricted',
    permissions: { net: { httpsHosts: ['api.example.com'] } },
  });
  const badSecretFetch = await ctxNoSecrets.net.fetch('https://api.example.com/x', {
    secretHeaders: { Authorization: 'Bearer {{secret:tok}}' },
  });
  assert.equal(badSecretFetch.ok, false);
  assert.equal(badSecretFetch.reason, 'ERR_SECRETS_NOT_DECLARED');
});

// ============================================================================
// 4. src/cli/main.js
// ============================================================================
test('cli/main: covers context profileId fallbacks, profile loaders, invalid JSON, trust errors & reconcile flags', async () => {
  const tmpDir = makeTmpDir('extenra-cli-');
  const prevExitCode = process.exitCode;
  try {
    let customCtx = { activeProfile: { id: 'from-active-profile' } };
    let lastReconcileOpts = null;
    const mockLifecycle = {
      validateProfile: (p) => p,
      resolveContext: (_prof, _env, _ov) => customCtx,
      getHostStatus: () => ({ installed: true }),
      diagnoseHost: () => ({ healthy: true }),
      installHost: () => ({ ok: true }),
      rollbackHost: () => ({ ok: true }),
      reconcileHost: async (_ctx, opts) => {
        lastReconcileOpts = opts;
        return { ok: true, action: 'SKIPPED' };
      },
    };
    const mockStore = {
      planAddons: () => ({ active: [], disabled: [], rejected: [], slots: {} }),
      validateManifest: (_ctx, m) => ({ ok: true, pluginId: m.pluginId }),
      registerManifest: () => ({ ok: true }),
      unregisterManifest: () => ({ ok: true }),
    };
    const mockTrust = {
      loadPolicy: () => ({ ok: true, policy: { approved: {} } }),
      verifyPluginTrust: () => ({ ok: true }),
      approvePlugin: () => ({ ok: true }),
      revokePlugin: () => ({ ok: true }),
      listApproved: () => ({ ok: false, reason: 'ERR_TRUST_CORRUPT', approved: [] }),
    };

    const appNoTrust = createCliApp({
      hostLifecycle: mockLifecycle,
      addonStore: mockStore,
      trustPolicy: null,
      defaultProfile: { id: 'default-prof' },
    });

    // getProfileIdFromContext: activeProfile.id -> fallbackProfile.id -> 'unknown'
    assert.equal(appNoTrust.buildStatusReport().hostProfileId, 'from-active-profile');
    customCtx = {};
    assert.equal(appNoTrust.buildStatusReport(null, { id: 'fallback-prof' }).hostProfileId, 'fallback-prof');
    assert.equal(appNoTrust.buildStatusReport(null, {}).hostProfileId, 'unknown');
    assert.deepEqual(appNoTrust.resolveContext(null, null), {});

    // loadHostProfileFromFile with default export & direct module.exports
    const defProfFile = path.join(tmpDir, 'prof-default.js');
    fs.writeFileSync(defProfFile, 'module.exports = { default: { id: "default-export-prof" } };\n', 'utf8');
    assert.equal(appNoTrust.loadHostProfileFromFile(defProfFile).id, 'default-export-prof');

    const rawProfFile = path.join(tmpDir, 'prof-raw.js');
    fs.writeFileSync(rawProfFile, 'module.exports = { id: "raw-export-prof" };\n', 'utf8');
    assert.equal(appNoTrust.loadHostProfileFromFile(rawProfFile).id, 'raw-export-prof');

    const namedProfFile = path.join(tmpDir, 'prof-named.js');
    fs.writeFileSync(namedProfFile, 'module.exports = { HOST_PROFILE: { id: "named-export-prof" } };\n', 'utf8');
    assert.equal(appNoTrust.loadHostProfileFromFile(namedProfFile).id, 'named-export-prof');

    // validateAddonManifestFile direct API: invalid JSON, missing file, valid JSON
    const badJsonFile = path.join(tmpDir, 'bad.json');
    fs.writeFileSync(badJsonFile, '{not valid json', 'utf8');
    assert.equal(appNoTrust.validateAddonManifestFile(badJsonFile).reason, 'ERR_MANIFEST_INVALID_JSON');
    assert.equal(appNoTrust.validateAddonManifestFile(path.join(tmpDir, 'missing.json')).reason, 'ERR_MANIFEST_FILE_NOT_FOUND');

    const goodJsonFile = path.join(tmpDir, 'good.json');
    fs.writeFileSync(goodJsonFile, JSON.stringify({ pluginId: 'ok-p' }), 'utf8');
    assert.equal(appNoTrust.validateAddonManifestFile(goodJsonFile).ok, true);

    // runCli(null) and runCli(['--status'], null, null)
    const { value: statusNullArgv } = await captureStdout(() => appNoTrust.runCli(null));
    assert.equal(statusNullArgv.hostInstalled, true);
    const { value: statusNullProf } = await captureStdout(() => appNoTrust.runCli(['--status'], null, null));
    assert.equal(statusNullProf.hostProfileId, 'default-prof');

    // --profile missing path / starts with '-'
    await assert.rejects(() => appNoTrust.runCli(['--profile']), /ERR_MISSING_PROFILE_PATH/);
    await assert.rejects(() => appNoTrust.runCli(['--profile', '--status']), /ERR_MISSING_PROFILE_PATH/);

    // trust without trustPolicy configured
    process.exitCode = 0;
    const { value: noTrustRes } = await captureStdout(() => appNoTrust.runCli(['trust', 'list']));
    assert.equal(noTrustRes.ok, false);
    assert.equal(noTrustRes.reason, 'ERR_TRUST_POLICY_PORT_NOT_CONFIGURED');
    assert.equal(process.exitCode, 1);

    // trust with trustPolicy configured: unsupported subcommand & failed list
    const appWithTrust = createCliApp({
      hostLifecycle: mockLifecycle,
      addonStore: mockStore,
      trustPolicy: mockTrust,
      defaultProfile: { id: 'default-prof' },
    });
    await assert.rejects(() => appWithTrust.runCli(['trust', 'unknown-cmd']), /Unsupported trust subcommand/);
    await assert.rejects(() => appWithTrust.runCli(['trust']), /Unsupported trust subcommand/);
    process.exitCode = 0;
    const { value: failList } = await captureStdout(() => appWithTrust.runCli(['trust', 'list']));
    assert.equal(failList.ok, false);
    assert.equal(process.exitCode, 1);

    // --reconcile rejects missing flag value before another '--flag', and accepts valid flag values
    process.exitCode = 0;
    await assert.rejects(
      () => appWithTrust.runCli(['--reconcile', '--parent-pid', '--handoff']),
      /ERR_INVALID_CLI_OPTION/
    );
    await captureStdout(() => appWithTrust.runCli(['--reconcile', '--parent-pid', '1234', '--handoff']));
    assert.equal(lastReconcileOpts.handoff, true);
    assert.equal(lastReconcileOpts.parentPid, 1234);
    await assert.rejects(
      () =>
        appWithTrust.runCli([
          '--reconcile',
          '--parent-pid',
          '1234',
          '--wait-timeout',
          '2000',
          '--prev-bundle-sha',
          'abc',
          '--ack-file',
        ]),
      /ERR_INVALID_CLI_OPTION:missing value for --ack-file/
    );
    const ackPath = path.join(tmpDir, 'reconcile.ack');
    await captureStdout(() =>
      appWithTrust.runCli([
        '--reconcile',
        '--parent-pid',
        '1234',
        '--wait-timeout',
        '2000',
        '--prev-bundle-sha',
        'abc',
        '--ack-file',
        ackPath,
      ])
    );
    assert.equal(lastReconcileOpts.parentPid, 1234);
    assert.equal(lastReconcileOpts.waitTimeoutMs, 2000);
    assert.equal(lastReconcileOpts.prevBundleSha, 'abc');
    assert.equal(lastReconcileOpts.ackFilePath, ackPath);
  } finally {
    process.exitCode = prevExitCode || 0;
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 5. src/adapters/electron/electron-addon-store-port.js
// ============================================================================
test('electron-addon-store-port: covers lock contention, validation fail, slot conflict, non-canonical cleanup & missing unregister', () => {
  const tmpDir = makeTmpDir('extenra-store-');
  try {
    const paths = makeIsolatedPaths(tmpDir);
    const ctx = { activeProfile: ANTIGRAVITY_HOST_PROFILE, paths };
    const store = createElectronAddonStorePort();

    // Create plugin files
    const p1Dir = path.join(paths.PLUGINS_ROOT_DIR, 'plugin-one', 'src');
    const p2Dir = path.join(paths.PLUGINS_ROOT_DIR, 'plugin-two', 'src');
    fs.mkdirSync(p1Dir, { recursive: true });
    fs.mkdirSync(p2Dir, { recursive: true });
    fs.writeFileSync(path.join(p1Dir, 'index.js'), 'module.exports = function () {};\n', 'utf8');
    fs.writeFileSync(path.join(p2Dir, 'index.js'), 'module.exports = function () {};\n', 'utf8');

    const m1 = makeValidV3Manifest('plugin-one', {
      uiSlots: [{ slotId: 'shared.slot', slot: 'status-bar' }],
    });
    const m2Conflict = makeValidV3Manifest('plugin-two', {
      uiSlots: [{ slotId: 'shared.slot', slot: 'status-bar' }],
    });

    // Lock busy on registerManifest
    const heldLock = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
    assert.equal(heldLock.ok, true);
    try {
      const regBusy = store.registerManifest(ctx, m1);
      assert.equal(regBusy.ok, false);
      assert.equal(regBusy.reason, 'LOCK_BUSY');

      const unregBusy = store.unregisterManifest(ctx, 'plugin-one');
      assert.equal(unregBusy.ok, false);
      assert.equal(unregBusy.reason, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, heldLock.token);
    }

    // Invalid manifest rejected
    const badRes = store.registerManifest(ctx, { schemaVersion: 4, pluginId: 'BAD ID!' });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.reason, 'ERR_MANIFEST_SCHEMA_INVALID');

    // Duplicate non-canonical manifest file cleanup on registerManifest
    const aliasPath = path.join(paths.ADDONS_DIR, 'legacy-alias.json');
    fs.writeFileSync(aliasPath, JSON.stringify(m1, null, 2), 'utf8');
    const regOk = store.registerManifest(ctx, m1);
    assert.equal(regOk.ok, true);
    assert.equal(fs.existsSync(aliasPath), false, 'duplicate non-canonical manifest must be removed');
    assert.equal(fs.existsSync(path.join(paths.ADDONS_DIR, 'plugin-one.json')), true);

    // Slot conflict rejection
    const conflictRes = store.registerManifest(ctx, m2Conflict);
    assert.equal(conflictRes.ok, false);
    assert.ok(Array.isArray(conflictRes.conflicts) && conflictRes.conflicts.length > 0);

    // Unregister missing pluginId
    const missingUnreg = store.unregisterManifest(ctx, 'not-registered-plugin');
    assert.equal(missingUnreg.ok, true);
    assert.equal(missingUnreg.removed, false);

    // Unregister existing pluginId
    const okUnreg = store.unregisterManifest(ctx, 'plugin-one');
    assert.equal(okUnreg.ok, true);
    assert.equal(okUnreg.removed, true);
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 6. src/adapters/electron/trust-policy-store.js
// ============================================================================
test('trust-policy-store: covers path fallbacks, loadPolicy, escape guard, snapshot failure, lock busy & corrupt list', () => {
  const tmpDir = makeTmpDir('extenra-trust-');
  try {
    // resolveTrustPolicyPaths fallbacks
    const fromLoader = resolveTrustPolicyPaths({
      paths: { LOADER_SCRIPT_PATH: path.join(tmpDir, 'd1', 'addon-host-loader.js') },
    });
    assert.equal(fromLoader.trustPolicyPath, path.join(tmpDir, 'd1', 'trust-policy.json'));
    const fromAddons = resolveTrustPolicyPaths({
      paths: { ADDONS_DIR: path.join(tmpDir, 'd2', 'addons.d') },
    });
    assert.equal(fromAddons.trustPolicyPath, path.join(tmpDir, 'd2', 'trust-policy.json'));

    const paths = makeIsolatedPaths(tmpDir);
    const ctx = { paths };
    const trustPort = createElectronTrustPolicyPort();

    // loadPolicy when missing
    const loadedMissing = trustPort.loadPolicy(ctx);
    assert.equal(loadedMissing.ok, true);
    assert.equal(loadedMissing.missing, true);

    // approvePlugin with rendererBundle escaping plugin root via '../outside'
    const outsideJs = path.join(paths.PLUGINS_ROOT_DIR, 'outside.js');
    fs.writeFileSync(outsideJs, '// outside\n', 'utf8');
    const escDir = path.join(paths.PLUGINS_ROOT_DIR, 'esc-plugin');
    fs.mkdirSync(escDir, { recursive: true });
    const escRes = trustPort.approvePlugin(ctx, 'esc-plugin', {
      pluginId: 'esc-plugin',
      entry: { rendererBundle: { rootDir: '../outside', entryFile: 'index.js', format: 'cjs' } },
    });
    assert.equal(escRes.ok, false);
    assert.equal(escRes.reason, 'ERR_BUNDLE_UNSAFE_PATH');

    // approvePlugin with mainHookScript triggering snapshotPluginBundleInMemory error (>256 files)
    const bigDir = path.join(paths.PLUGINS_ROOT_DIR, 'too-many-files');
    fs.mkdirSync(bigDir, { recursive: true });
    for (let i = 0; i < 258; i += 1) {
      fs.writeFileSync(path.join(bigDir, `f${i}.js`), '0', 'utf8');
    }
    const snapFail = trustPort.approvePlugin(ctx, 'too-many-files', {
      pluginId: 'too-many-files',
      entry: { mainHookScript: 'f0.js' },
    });
    assert.equal(snapFail.ok, false);
    assert.equal(snapFail.reason, 'ERR_MAIN_HOOK_SNAPSHOT_FAILED');
    assert.match(snapFail.error, /ERR_BUNDLE_FILE_LIMIT_EXCEEDED/);

    // approvePlugin without entry & without version, plus lock busy on approve & revoke
    const minDir = path.join(paths.PLUGINS_ROOT_DIR, 'min-plugin');
    fs.mkdirSync(minDir, { recursive: true });
    const held = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
    assert.equal(held.ok, true);
    try {
      const appBusy = trustPort.approvePlugin(ctx, 'min-plugin', { pluginId: 'min-plugin' });
      assert.equal(appBusy.ok, false);
      assert.equal(appBusy.reason, 'LOCK_BUSY');

      const revBusy = trustPort.revokePlugin(ctx, 'min-plugin');
      assert.equal(revBusy.ok, false);
      assert.equal(revBusy.reason, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, held.token);
    }

    // Revoke when policy file missing
    const revMissing = trustPort.revokePlugin(ctx, 'min-plugin');
    assert.equal(revMissing.ok, true);
    assert.equal(revMissing.revoked, false);

    // Approve minimal plugin (version fallback '0.0.0') & approve plugin with valid mainHookScript
    const appOk = trustPort.approvePlugin(ctx, 'min-plugin', { pluginId: 'min-plugin' });
    assert.equal(appOk.ok, true);
    assert.equal(appOk.record.version, '0.0.0');

    const mhDir = path.join(paths.PLUGINS_ROOT_DIR, 'mh-plugin');
    fs.mkdirSync(mhDir, { recursive: true });
    fs.writeFileSync(path.join(mhDir, 'hook.js'), 'module.exports = () => {};\n', 'utf8');
    const mhOk = trustPort.approvePlugin(ctx, 'mh-plugin', {
      pluginId: 'mh-plugin',
      version: '1.2.3',
      entry: { mainHookScript: 'hook.js' },
    });
    assert.equal(mhOk.ok, true);
    assert.ok(typeof mhOk.record.mainHookBundleSha256 === 'string');

    // listApproved & revokePlugin on existing valid policy
    const listOk = trustPort.listApproved(ctx);
    assert.equal(listOk.ok, true);
    assert.equal(listOk.approved.length, 2);
    const revOk = trustPort.revokePlugin(ctx, 'mh-plugin');
    assert.equal(revOk.ok, true);
    assert.equal(revOk.revoked, true);

    // loadPolicy when valid
    const loadedOk = trustPort.loadPolicy(ctx);
    assert.equal(loadedOk.ok, true);
    assert.ok(loadedOk.policy.approved['min-plugin']);

    // Corrupt trust-policy.json -> listApproved returns ok: false, approved: []
    fs.writeFileSync(paths.TRUST_POLICY_PATH, '{bad-json', 'utf8');
    const listCorrupt = trustPort.listApproved(ctx);
    assert.equal(listCorrupt.ok, false);
    assert.deepEqual(listCorrupt.approved, []);
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 7. src/adapters/electron/host-loader-builder.js
// ============================================================================
test('host-loader-builder: covers directory/corrupt manifest entries, compactUiSurfaces & all shim options', () => {
  const tmpDir = makeTmpDir('extenra-loader-');
  try {
    const addonsDir = path.join(tmpDir, 'addons.d');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.writeFileSync(path.join(addonsDir, 'z.json'), JSON.stringify({ pluginId: 'z' }), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'a.json'), JSON.stringify({ pluginId: 'a' }), 'utf8');
    fs.writeFileSync(path.join(addonsDir, 'm.json'), '{invalid-json', 'utf8');
    fs.mkdirSync(path.join(addonsDir, 'subdir.json'));

    const raw = hostLoaderBuilder.loadRawManifestsFromDir(addonsDir);
    assert.equal(raw.length, 3);
    assert.equal(path.basename(raw[0].source), 'a.json');
    assert.equal(raw[1].manifest, null);
    assert.ok(typeof raw[1].parseError === 'string' && raw[1].parseError.length > 0);
    assert.equal(path.basename(raw[2].source), 'z.json');

    // Minimal profile (triggers cfgDefs.length === 0, null paths, custom timeouts/worldId, strictWindowOrigin, etc.)
    const minimalProfile = makeTestProfile({
      compatibleHostProfiles: ['alt-host'],
      isolatedWorldId: 500,
      strictWindowOrigin: true,
      defaultSessionOnly: false,
      uiAnchors: {},
      uiSurfaces: {
        main: {
          priority: 10,
          selectors: ['.main-view'],
          excludeTopSelectors: ['.top-bar'],
          excludeLeftSelectors: ['.left-bar-selector-long-one', '.left-bar-selector-long-two'],
          excludeRightSelectors: ['.right-bar-selector-long-one', '.right-bar-selector-long-two'],
          excludeBottomSelectors: ['.bottom-bar-selector-long-one', '.bottom-bar-selector-long-two'],
          safeInsets: { top: 20, right: 0 },
        },
      },
      uiGridMerges: [],
      uiSectionTargets: {},
      settingsUi: null,
      portalBridge: null,
      updateSurvival: null,
      forbiddenNetHosts: [],
      namedLoopbackTargets: {},
      resolveConfigScopes: () => ['not-an-object-map'],
    });

    const shimSrc = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        ADDONS_DIR: addonsDir,
        PLUGINS_ROOT_DIR: path.join(tmpDir, 'plugins'),
        CONFIG_JSON_PATH: null,
        TRUST_POLICY_PATH: null,
        LOADER_SCRIPT_PATH: null,
        HOST_DATA_DIR: null,
      },
      minimalProfile,
      {
        strictTrustPolicy: false,
        mainHookTimeoutMs: 7500,
        rendererExecTimeoutMs: 15000,
        runtimeEntryDir: path.join(tmpDir, 'rt'),
        buildSha8: '12345678',
      }
    );
    acorn.parse(shimSrc, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.match(shimSrc, /strictTrustPolicy:(?:false|!1)/);
    assert.ok(shimSrc.includes('mainHookTimeoutMs:7500'));
    assert.ok(shimSrc.includes('rendererExecTimeoutMs:15000'));
    assert.ok(shimSrc.includes('isolatedWorldId:500'));
    assert.ok(shimSrc.includes('excludeTopSelectors'));
    assert.match(shimSrc, /strictWindowOrigin:(?:true|!0)/);
    assert.match(shimSrc, /defaultSessionOnly:(?:false|!1)/);

    // Also test invalid timeouts & default worldId=998 fallback and zero-def minimal profile
    const bareProfile = makeTestProfile({
      isolatedWorldId: undefined,
      uiAnchors: {},
      uiSurfaces: {},
      uiGridMerges: [],
      uiSectionTargets: {},
      settingsUi: null,
      portalBridge: null,
      updateSurvival: null,
      forbiddenNetHosts: [],
      namedLoopbackTargets: {},
      allowedUrlProtocols: ['https:'],
      allowedUrlHosts: ['127.0.0.1'],
      excludedUrlProtocols: undefined,
      extraNoTranslateAttributes: [],
      remoteProfileId: '',
      remoteSupportedCapabilities: undefined,
      remoteAllowedOrigins: [],
      compatibleHostProfiles: undefined,
      supportedCapabilities: undefined,
      resolveConfigScopes: undefined,
    });
    const bareShim = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        ADDONS_DIR: '/a',
        PLUGINS_ROOT_DIR: '/p',
        HOST_DATA_DIR: '/d',
      },
      bareProfile,
      {
        mainHookTimeoutMs: 10,
        rendererExecTimeoutMs: 10,
        runtimeEntryDir: '/r',
      }
    );
    acorn.parse(bareShim, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.ok(!bareShim.includes('isolatedWorldId:999'));

    // Full ANTIGRAVITY_HOST_PROFILE with repeated long paths & repeated suffixes -> exercises all dedup passes (_A, _C, _B, _B1, _S, _P, _X)
    const longBase = path.join(tmpDir, 'very-long-workspace-root-directory', 'nested-data-folder');
    const richShim = hostLoaderBuilder.buildHostLoaderScriptSource(
      {
        HOME_DIR: longBase,
        HOST_DATA_DIR: path.join(longBase, 'host-data'),
        ADDONS_DIR: path.join(longBase, 'host-data', 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(longBase, 'config-area', 'plugins'),
        CONFIG_JSON_PATH: path.join(longBase, 'config-area', 'config.json'),
        TRUST_POLICY_PATH: path.join(longBase, 'host-data', 'trust-policy.json'),
        LOADER_SCRIPT_PATH: path.join(longBase, 'host-data', 'addon-host-loader.js'),
        REMOTE_PREFS_PATH: path.join(longBase, 'host-data', 'remote-prefs.json'),
        REMOTE_DIST_DIR: path.join(longBase, 'host-data', 'remote-dist'),
      },
      ANTIGRAVITY_HOST_PROFILE,
      {
        runtimeEntryDir: path.join(longBase, 'host-data', 'runtime', 'deadbeef'),
        buildSha8: 'deadbeef',
      }
    );
    acorn.parse(richShim, { ecmaVersion: 'latest', sourceType: 'script' });
    assert.ok(richShim.includes('HOST_CFG'));
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 8. src/adapters/electron/asar-patcher.js
// ============================================================================
test('asar-patcher: covers backup index/pruning, exact-size errors, strict orig checks, install & rollback edges', async () => {
  const tmpDir = makeTmpDir('extenra-asar-');
  try {
    // sanitizeVersionForFilename edges
    assert.equal(asarPatcher.sanitizeVersionForFilename(''), 'unknown');
    assert.equal(asarPatcher.sanitizeVersionForFilename('...'), 'unknown');
    assert.equal(asarPatcher.sanitizeVersionForFilename(null), 'unknown');

    // resolveBackupsDir fallbacks
    assert.equal(
      asarPatcher.resolveBackupsDir({ ASAR_LOCK_PATH: path.join(tmpDir, 'lk', 'a.lock'), ASAR_PATH: path.join(tmpDir, 'x', 'app.asar') }),
      path.join(tmpDir, 'lk', 'backups')
    );
    assert.equal(
      asarPatcher.resolveBackupsDir({ ASAR_PATH: path.join(tmpDir, 'x', 'app.asar') }),
      path.join(tmpDir, 'x', 'backups')
    );

    // readBackupIndex corrupt JSON & partial JSON
    const bDir = path.join(tmpDir, 'b-idx');
    fs.mkdirSync(bDir, { recursive: true });
    fs.writeFileSync(path.join(bDir, 'index.json'), '{corrupt', 'utf8');
    assert.deepEqual(asarPatcher.readBackupIndex(bDir).pinnedShas, []);

    fs.writeFileSync(path.join(bDir, 'index.json'), JSON.stringify({ pinnedShas: 'not-array' }), 'utf8');
    const partialIdx = asarPatcher.readBackupIndex(bDir);
    assert.equal(partialIdx.activeOrigSha256, null);
    assert.deepEqual(partialIdx.pinnedShas, []);

    // pruneBackups: missing dir + corrupt meta + retention pruning
    asarPatcher.pruneBackups(path.join(tmpDir, 'no-such-dir'), {});
    const pruneDir = path.join(tmpDir, 'prune');
    fs.mkdirSync(pruneDir, { recursive: true });
    for (let i = 0; i < 4; i += 1) {
      const f = path.join(pruneDir, `app.asar.v1.0.0.0000000${i}.orig`);
      fs.writeFileSync(f, `data-${i}`, 'utf8');
      if (i === 0) fs.writeFileSync(`${f}.json`, '{corrupt-meta', 'utf8');
      else fs.writeFileSync(`${f}.json`, JSON.stringify({ sha256: `${i}`.repeat(64) }), 'utf8');
    }
    asarPatcher.pruneBackups(pruneDir, { activeOrigSha256: '1'.repeat(64) }, 2);
    const remainingOrig = fs.readdirSync(pruneDir).filter((n) => n.endsWith('.orig'));
    assert.equal(remainingOrig.length, 2);

    // findSafeStandaloneCommentRanges & transformExactSize edges
    const sampleJs = [
      'const a = 1; // inline trailing comment',
      '// KEEP_MARKER_HERE standalone',
      '// 한글 non-ascii standalone comment',
      '// pure ascii standalone comment',
      'const b = 2;\r\n// crlf comment\r\n// eof comment',
    ].join('\n');
    const ranges = asarPatcher.findSafeStandaloneCommentRanges(sampleJs);
    assert.ok(ranges.length >= 4);

    assert.throws(
      () => asarPatcher.transformExactSize(Buffer.from('ANCHOR; ANCHOR;', 'utf8'), 'ANCHOR', 'REPL', 'M'),
      /ANCHOR_NOT_UNIQUE/
    );
    assert.throws(
      () =>
        asarPatcher.transformExactSize(
          Buffer.from('// KEEP_MARKER\n// 한글주석\nconst x = ANCHOR;\n', 'utf8'),
          'ANCHOR',
          'VERY_LONG_REPLACEMENT_STRING_THAT_EXCEEDS_AVAILABLE_HEADROOM_BY_A_LOT',
          'KEEP_MARKER'
        ),
      /INSUFFICIENT_BYTE_HEADROOM/
    );

    // isAsarHostInstalled edges (null, missing path, corrupt file)
    assert.equal(asarPatcher.isAsarHostInstalled(null, ANTIGRAVITY_HOST_PROFILE), false);
    assert.equal(asarPatcher.isAsarHostInstalled(path.join(tmpDir, 'does-not-exist.asar'), ANTIGRAVITY_HOST_PROFILE), false);
    const corruptAsar = path.join(tmpDir, 'corrupt.asar');
    fs.writeFileSync(corruptAsar, 'not-an-asar-file', 'utf8');
    assert.equal(asarPatcher.isAsarHostInstalled(corruptAsar, ANTIGRAVITY_HOST_PROFILE), false);

    // verifyOrigBackupStrict with null backupPath
    assert.equal(asarPatcher.verifyOrigBackupStrict(null, null, '1.0.0', ANTIGRAVITY_HOST_PROFILE).status, 'ERR_ORIG_MISSING');

    // Build real ASARs: empty file + corrupt package.json + missing mainEntry
    const noMainAsar = await createTempAsar(tmpDir, {
      'package.json': '{bad-json',
      'empty.txt': '',
    }, 'no-main.asar');
    const noMainArchive = asarPatcher.readAsarArchive(noMainAsar);
    assert.equal(noMainArchive.appVersion, 'unknown');
    assert.equal(asarPatcher.verifyAllAsarIntegrity(noMainArchive), true);
    const noMainMarkers = asarPatcher.detectArchiveMarkers(noMainArchive, makeTestProfile({ legacyPatchMarkers: undefined }));
    assert.equal(noMainMarkers.mainPresent, false);
    assert.equal(asarPatcher.isPureUnpatchedArchive(noMainArchive, ANTIGRAVITY_HOST_PROFILE), false);

    // verifyOrigBackupStrict error codes
    assert.equal(
      asarPatcher.verifyOrigBackupStrict(path.join(tmpDir, 'missing.orig'), null, '1.0.0', ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_MISSING'
    );
    assert.equal(
      asarPatcher.verifyOrigBackupStrict(corruptAsar, null, '1.0.0', ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_CORRUPTED'
    );

    const pureAsarV1 = await createTempAsar(tmpDir, {
      'package.json': JSON.stringify({ name: 'test-app', version: '1.0.0' }),
      'dist/main.js': makePureMainJs(),
    }, 'pure-v1.asar');
    assert.equal(
      asarPatcher.verifyOrigBackupStrict(pureAsarV1, null, '2.0.0', ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_VERSION_MISMATCH'
    );

    // Non-pure archive check
    const patchedRawAsar = await createTempAsar(tmpDir, {
      'package.json': JSON.stringify({ name: 'test-app', version: '1.0.0' }),
      'dist/main.js': `/*${ANTIGRAVITY_HOST_PROFILE.patchMarker}*/\n${makePureMainJs()}`,
    }, 'non-pure.asar');
    assert.equal(
      asarPatcher.verifyOrigBackupStrict(patchedRawAsar, null, '1.0.0', ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_NOT_PURE'
    );

    // Integrity mismatch check (flip 1 byte inside dist/main.js comment so package.json stays intact)
    const tamperedAsar = path.join(tmpDir, 'tampered.asar');
    const rawBuf = Buffer.from(fs.readFileSync(pureAsarV1));
    const commentOffset = rawBuf.indexOf(Buffer.from('Header comment line 1', 'utf8'));
    assert.ok(commentOffset > 0);
    rawBuf[commentOffset] = 0x58; // 'X'
    fs.writeFileSync(tamperedAsar, rawBuf);
    assert.equal(
      asarPatcher.verifyOrigBackupStrict(tamperedAsar, null, '1.0.0', ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_INTEGRITY_MISMATCH'
    );

    // Full install + ALREADY_INSTALLED + rollback error branches
    const paths = makeIsolatedPaths(tmpDir);
    fs.copyFileSync(pureAsarV1, paths.ASAR_PATH);

    // install lock busy
    const asarLock = acquireExclusiveLockDetailed(paths.ASAR_LOCK_PATH, 30000);
    assert.equal(asarLock.ok, true);
    try {
      const busyInst = asarPatcher.installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
      assert.equal(busyInst.status, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(paths.ASAR_LOCK_PATH, asarLock.token);
    }

    // Rollback on already unpatched ASAR
    const alreadyUnpatched = asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(alreadyUnpatched.status, 'ALREADY_UNPATCHED');

    // Install succeeds, second install returns ALREADY_INSTALLED
    const inst1 = asarPatcher.installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(inst1.status, 'INSTALLED');
    const inst2 = asarPatcher.installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(inst2.status, 'ALREADY_INSTALLED');

    // Rollback lock contention on ADDONS_LOCK_PATH and ASAR_LOCK_PATH
    const addonsLock = acquireExclusiveLockDetailed(paths.ADDONS_LOCK_PATH, 30000);
    try {
      assert.equal(asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE).status, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(paths.ADDONS_LOCK_PATH, addonsLock.token);
    }
    const asarLock2 = acquireExclusiveLockDetailed(paths.ASAR_LOCK_PATH, 30000);
    try {
      assert.equal(asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE).status, 'LOCK_BUSY');
    } finally {
      releaseExclusiveLock(paths.ASAR_LOCK_PATH, asarLock2.token);
    }

    // Rollback blocked when addon manifest remains (force: false -> blocked; then force: true -> allowed)
    const dummyManifest = path.join(paths.ADDONS_DIR, 'stay.json');
    fs.writeFileSync(dummyManifest, '{}', 'utf8');
    const blockedRb = asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE, { force: false });
    assert.equal(blockedRb.status, 'BLOCKED_REGISTERED_ADDONS_REMAIN');

    // detectArchiveMarkers with legacyPatchMarkers undefined on a real archive with mainEntry
    const pureArc = asarPatcher.readAsarArchive(pureAsarV1);
    const noLegacyInfo = asarPatcher.detectArchiveMarkers(pureArc, makeTestProfile({ legacyPatchMarkers: undefined }));
    assert.equal(noLegacyInfo.mainPresent, true);
    assert.deepEqual(noLegacyInfo.legacyMarkers, []);

    // diagnoseAsarState when archive contains BOTH priorHostMarkers[0] AND patchMarker (needsUpgrade === false)
    const bothMarkersAsar = createTempAsar(tmpDir, {
      'package.json': JSON.stringify({ name: 'test-app', version: '1.0.0' }),
      'dist/main.js': `/*${ANTIGRAVITY_HOST_PROFILE.priorHostMarkers[0]}*//*${ANTIGRAVITY_HOST_PROFILE.patchMarker}*/\n${makePureMainJs()}`,
    }, 'both-markers.asar');
    const diagBoth = asarPatcher.diagnoseAsarState({ ...paths, ASAR_PATH: bothMarkersAsar }, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(diagBoth.hostInstalled, true);
    assert.equal(diagBoth.needsUpgrade, false);

    // Also test rollback with force: true while manifest remains, then re-install
    const forceRb = asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE, { force: true });
    assert.equal(forceRb.status, 'ROLLED_BACK');
    fs.unlinkSync(dummyManifest);
    assert.equal(asarPatcher.installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE).status, 'INSTALLED');

    // Rollback when no backup exists -> ERR_ORIG_MISSING
    const savedBackupPath = inst1.backupPath;
    const savedBackupBuf = fs.readFileSync(savedBackupPath);
    const savedMetaBuf = fs.readFileSync(`${savedBackupPath}.json`);
    fs.rmSync(paths.BACKUPS_DIR, { recursive: true, force: true });
    const noOrigRb = asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(noOrigRb.status, 'ERR_ORIG_MISSING');

    // Restore backup into BACKUPS_DIR, test ALLOW_REFRESH_ORIG archiving previous orig on new build hash
    const paths2 = makeIsolatedPaths(path.join(tmpDir, 'refresh-case'));
    const pureAsarV1b = await createTempAsar(path.join(tmpDir, 'refresh-case'), {
      'package.json': JSON.stringify({ name: 'test-app', version: '1.0.0' }),
      'dist/main.js': makePureMainJs() + '// build-2\n',
    }, 'pure-v1b.asar');
    fs.copyFileSync(pureAsarV1, paths2.ASAR_PATH);
    assert.equal(asarPatcher.installAsarAddonHost(paths2, ANTIGRAVITY_HOST_PROFILE).status, 'INSTALLED');
    // Simulate vendor same-version update with a different build hash
    fs.copyFileSync(pureAsarV1b, paths2.ASAR_PATH);
    const refreshRes = asarPatcher.installAsarAddonHost(
      { ...paths2, ALLOW_REFRESH_ORIG: true },
      ANTIGRAVITY_HOST_PROFILE
    );
    assert.equal(refreshRes.status, 'INSTALLED');
    // Previous orig was archived into BACKUPS_DIR
    const archivedFiles = fs.readdirSync(paths2.BACKUPS_DIR).filter((n) => n.endsWith('.orig'));
    assert.equal(archivedFiles.length, 2);

    // Existing candidate failing strict verify (corrupt backup in BACKUPS_DIR, missing meta)
    const paths3 = makeIsolatedPaths(path.join(tmpDir, 'bad-cand'));
    fs.copyFileSync(pureAsarV1, paths3.ASAR_PATH);
    fs.mkdirSync(paths3.BACKUPS_DIR, { recursive: true });
    fs.writeFileSync(path.join(paths3.BACKUPS_DIR, 'app.asar.v1.0.0.aaaaaaaa.orig'), savedBackupBuf);
    fs.writeFileSync(path.join(paths3.BACKUPS_DIR, 'app.asar.v1.0.0.bbbbbbbb.orig'), savedBackupBuf);
    fs.writeFileSync(path.join(paths3.BACKUPS_DIR, 'app.asar.v1.0.0.bbbbbbbb.orig.json'), '{bad', 'utf8');
    const candFail = asarPatcher.installAsarAddonHost(paths3, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(candFail.status, 'ERR_ORIG_META_MISSING');

    // Archive missing mainEntry during install -> ERR_MAIN_MISSING
    const paths4 = makeIsolatedPaths(path.join(tmpDir, 'no-main-inst'));
    fs.copyFileSync(noMainAsar, paths4.ASAR_PATH);
    // Note: isPureUnpatchedArchive is false when mainEntry missing, so returns ERR_ORIG_MISSING_FOR_PATCHED_ASAR
    assert.equal(
      asarPatcher.installAsarAddonHost(paths4, ANTIGRAVITY_HOST_PROFILE).status,
      'ERR_ORIG_MISSING_FOR_PATCHED_ASAR'
    );

    // Restore saved backup with stripped patchedSha256 + verify rollback succeeds with force=false when known host marker
    fs.mkdirSync(paths.BACKUPS_DIR, { recursive: true });
    fs.writeFileSync(savedBackupPath, savedBackupBuf);
    const strippedMeta = JSON.parse(savedMetaBuf.toString('utf8'));
    delete strippedMeta.patchedSha256;
    fs.writeFileSync(`${savedBackupPath}.json`, JSON.stringify(strippedMeta, null, 2), 'utf8');
    const rbStripped = asarPatcher.rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(rbStripped.status, 'ROLLED_BACK');
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 9. src/adapters/electron/electron-host-lifecycle-port.js
// ============================================================================
test('electron-host-lifecycle-port: covers dist runtime errors, loader unreadable, stage failures, SKIPPED_NO_ASAR, reconcile & launch', async () => {
  const tmpDir = makeTmpDir('extenra-life-');
  try {
    // readDistRuntimeBuildInfo: invalid JSON & invalid buildSha8
    const badDist = path.join(tmpDir, 'bad-dist');
    fs.mkdirSync(badDist, { recursive: true });
    fs.writeFileSync(path.join(badDist, 'build-manifest.json'), '{bad', 'utf8');
    assert.equal(lifecyclePortMod.readDistRuntimeBuildInfo(badDist), null);
    fs.writeFileSync(path.join(badDist, 'build-manifest.json'), JSON.stringify({ buildSha8: 'NOT_HEX!' }), 'utf8');
    assert.equal(lifecyclePortMod.readDistRuntimeBuildInfo(badDist), null);

    // resolveElectronPaths: profile returning null + explicit ADDONS_LOCK_PATH override
    const paths = makeIsolatedPaths(tmpDir);
    const customLock = path.join(tmpDir, 'custom.lock');
    const resolved = lifecyclePortMod.resolveElectronPaths(
      makeTestProfile({ resolvePaths: () => null }),
      {},
      { ...paths, ADDONS_LOCK_PATH: customLock }
    );
    assert.equal(resolved.paths.ADDONS_LOCK_PATH, customLock);

    // Create a valid minimal dist/runtime bundle in tmpDir
    const goodDist = path.join(tmpDir, 'good-dist');
    const cryptoMod = require('node:crypto');
    fs.mkdirSync(path.join(goodDist, 'main'), { recursive: true });
    fs.mkdirSync(path.join(goodDist, 'preload'), { recursive: true });
    fs.mkdirSync(path.join(goodDist, 'renderer'), { recursive: true });
    fs.mkdirSync(path.join(goodDist, 'tools'), { recursive: true });
    const goodFiles = {
      'main/init-main.js': 'module.exports = {};\n',
      'preload/preload-bridge.cjs': 'module.exports = {};\n',
      'renderer/kernel-bundle.cjs': 'module.exports = {};\n',
      'tools/build-remote-cli.cjs': "'use strict';\n",
    };
    const goodHashes = {};
    const goodHasher = cryptoMod.createHash('sha256');
    for (const rel of Object.keys(goodFiles).sort()) {
      const abs = path.join(goodDist, ...rel.split('/'));
      fs.writeFileSync(abs, goodFiles[rel], 'utf8');
      const h = cryptoMod.createHash('sha256').update(goodFiles[rel], 'utf8').digest('hex');
      goodHashes[rel] = h;
      goodHasher.update(`${rel}\0${h}\n`, 'utf8');
    }
    const goodSha256 = goodHasher.digest('hex');
    const sha8 = goodSha256.slice(0, 8);
    fs.writeFileSync(
      path.join(goodDist, 'build-manifest.json'),
      JSON.stringify({ schemaVersion: 4, buildSha8: sha8, buildSha256: goodSha256, files: goodHashes }),
      'utf8'
    );

    const mockTransport = {
      id: 'mock-asar',
      isInstalled: () => false,
      diagnose: () => ({
        asarExists: false,
        hostInstalled: false,
        hasLegacyConflict: false,
        needsUpgrade: false,
        origBackupValid: false,
        origBuildMismatch: false,
        patchedShaMismatch: false,
        updatedUnpatched: false,
      }),
      install: () => ({ status: 'SKIPPED_NO_ASAR' }),
      upgrade: () => ({ status: 'UPGRADED' }),
      rollback: () => ({ status: 'SKIPPED_NO_ASAR' }),
    };

    // Missing distRuntimeDir -> getHostStatus & diagnoseHost null buildSha8
    const portNoDist = lifecyclePortMod.createElectronHostLifecyclePort({
      transport: mockTransport,
      distRuntimeDir: path.join(tmpDir, 'nonexistent-dist'),
      cliEntryPath: path.join(tmpDir, 'missing-cli.js'),
    });
    const ctx = { activeProfile: ANTIGRAVITY_HOST_PROFILE, paths };
    assert.equal(portNoDist.getHostStatus(ctx).packageBuildSha8, null);
    assert.equal(portNoDist.diagnoseHost(ctx).packageBuildSha8, null);

    // Loader script is a DIRECTORY -> ERR_LOADER_SCRIPT_UNREADABLE
    const dirLoaderPaths = makeIsolatedPaths(path.join(tmpDir, 'dir-loader'));
    fs.mkdirSync(dirLoaderPaths.LOADER_SCRIPT_PATH, { recursive: true });
    const diagDirLoader = portNoDist.diagnoseHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: dirLoaderPaths });
    assert.equal(diagDirLoader.stagedRuntimeReason, 'ERR_LOADER_SCRIPT_UNREADABLE');

    // Staged runtime integrity: SHA mismatch & required file is a directory
    const shaMisPaths = makeIsolatedPaths(path.join(tmpDir, 'sha-mis'));
    const wrongRtDir = path.join(shaMisPaths.RUNTIME_DIR, sha8);
    fs.mkdirSync(path.join(wrongRtDir, 'main'), { recursive: true });
    fs.writeFileSync(path.join(wrongRtDir, 'build-manifest.json'), JSON.stringify({ buildSha8: 'deadbeef' }), 'utf8');
    fs.writeFileSync(
      shaMisPaths.LOADER_SCRIPT_PATH,
      `// (v3, build ${sha8})\nconst RUNTIME_DIR = path.resolve(__dirname, "./runtime/${sha8}");\n`,
      'utf8'
    );
    const diagShaMis = portNoDist.diagnoseHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: shaMisPaths });
    assert.equal(diagShaMis.stagedRuntimeReason, 'ERR_STAGED_RUNTIME_SHA_MISMATCH');

    // Now match sha8, make main/init-main.js a DIRECTORY (manifest without valid files map fails closed as invalid)
    fs.writeFileSync(path.join(wrongRtDir, 'build-manifest.json'), JSON.stringify({ buildSha8: sha8 }), 'utf8');
    fs.mkdirSync(path.join(wrongRtDir, 'main', 'init-main.js'), { recursive: true });
    const diagDirReq = portNoDist.diagnoseHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: shaMisPaths });
    assert.equal(diagDirReq.stagedRuntimeReason, 'ERR_STAGED_RUNTIME_MANIFEST_INVALID');

    // installHost: RUNTIME_STAGE_FAILED when paths.RUNTIME_DIR is a regular file
    const rtFailPaths = makeIsolatedPaths(path.join(tmpDir, 'rt-fail'));
    fs.writeFileSync(rtFailPaths.RUNTIME_DIR, 'i-am-a-file', 'utf8');
    const portGood = lifecyclePortMod.createElectronHostLifecyclePort({
      transport: mockTransport,
      distRuntimeDir: goodDist,
      cliEntryPath: path.join(tmpDir, 'missing-cli.js'),
    });
    const rtFailRes = portGood.installHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: rtFailPaths });
    assert.equal(rtFailRes.ok, false);
    assert.equal(rtFailRes.phase, 'RUNTIME_STAGE_FAILED');

    // installHost: LOADER_STAGE_FAILED when LOADER_SCRIPT_PATH parent is a regular file
    const blockerFile = path.join(tmpDir, 'blocker-file');
    fs.writeFileSync(blockerFile, 'not-a-dir', 'utf8');
    const loaderFailPaths = makeIsolatedPaths(path.join(tmpDir, 'loader-fail'), {
      LOADER_SCRIPT_PATH: path.join(blockerFile, 'addon-host-loader.js'),
    });
    const loaderFailRes = portGood.installHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: loaderFailPaths });
    assert.equal(loaderFailRes.ok, false);
    assert.equal(loaderFailRes.phase, 'LOADER_STAGE_FAILED');

    // installHost: SKIPPED_NO_ASAR with missing cliEntryPath (hits writeHostCliMetaIfAvailable missing CLI branch)
    const missingCliPaths = makeIsolatedPaths(path.join(tmpDir, 'missing-cli-case'));
    const skipMissingCli = portGood.installHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: missingCliPaths });
    assert.equal(skipMissingCli.ok, true);
    assert.equal(skipMissingCli.status, 'SKIPPED_NO_ASAR');
    // Verify getHostStatus & diagnoseHost with valid installed loader & distRuntime
    assert.equal(portGood.getHostStatus({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: missingCliPaths }).installedBuildSha8, sha8);
    assert.equal(portGood.diagnoseHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: missingCliPaths }).installedBuildSha8, sha8);

    // installHost: SKIPPED_NO_ASAR + host-cli.json is a directory (safely skipped by writeHostCliMetaIfAvailable)
    const skipPaths = makeIsolatedPaths(path.join(tmpDir, 'skip-case'));
    fs.mkdirSync(path.join(skipPaths.HOST_DATA_DIR, 'host-cli.json'), { recursive: true });
    const realCliFile = path.join(tmpDir, 'fake-cli.js');
    fs.writeFileSync(realCliFile, '// cli\n', 'utf8');
    const portWithCli = lifecyclePortMod.createElectronHostLifecyclePort({
      transport: mockTransport,
      distRuntimeDir: goodDist,
      cliEntryPath: realCliFile,
    });
    const skipRes = portWithCli.installHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: skipPaths });
    assert.equal(skipRes.ok, true);
    assert.equal(skipRes.status, 'SKIPPED_NO_ASAR');

    // Second install when host-cli.json is a regular file & without RECONCILE_STATE_PATH / ASAR_PATH
    fs.rmSync(path.join(skipPaths.HOST_DATA_DIR, 'host-cli.json'), { recursive: true, force: true });
    fs.writeFileSync(path.join(skipPaths.HOST_DATA_DIR, 'host-cli.json'), '{}', 'utf8');
    const skipRes2 = portWithCli.installHost({
      activeProfile: ANTIGRAVITY_HOST_PROFILE,
      paths: { ...skipPaths, ASAR_PATH: null, RECONCILE_STATE_PATH: null },
    });
    assert.equal(skipRes2.ok, true);

    // reconcileHost (sync & handoff) and launchHost
    const recSync = portWithCli.reconcileHost({ activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: skipPaths });
    assert.equal(recSync.ok, true);
    assert.equal(recSync.action, 'SKIPPED');

    const recHandoff = await portWithCli.reconcileHost(
      { activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: { ...skipPaths, ASAR_PATH: null } },
      { handoff: true, waitTimeoutMs: 50, pollIntervalMs: 5, reconcileFn: () => ({ ok: true, action: 'SKIPPED' }) }
    );
    assert.equal(recHandoff.ok, true);
    assert.equal(recHandoff.handoff, true);

    const launchRes = portWithCli.launchHost(
      { activeProfile: ANTIGRAVITY_HOST_PROFILE, paths: skipPaths },
      {
        spawnFn: () => ({ pid: 4242, on: () => {}, unref: () => {} }),
      }
    );
    assert.equal(launchRes.ok, true);
    assert.equal(launchRes.launch.pid, 4242);
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 10. src/adapters/electron/update-reconciler.js
// ============================================================================
test('update-reconciler: covers external node resolution, state paths, failure extraction, ASAR readiness, handoff & launch edges', async () => {
  const tmpDir = makeTmpDir('extenra-rec-');
  try {
    // Path & binary basename helpers (win32 & linux)
    assert.equal(updateReconciler.isPathInsideDir('', tmpDir), false);
    assert.equal(updateReconciler.isPathInsideDir(tmpDir, ''), false);
    assert.equal(updateReconciler.isPathInsideDir('/opt/app/bin', '/opt/app', 'linux'), true);

    assert.equal(updateReconciler.isNodeBinaryBasename(null, 'linux'), false);
    assert.equal(updateReconciler.isNodeBinaryBasename('/usr/bin/node', 'linux'), true);
    assert.equal(updateReconciler.isNodeBinaryBasename('/usr/bin/electron', 'linux'), false);

    // isAllowedExternalNodePath edges (null, whitespace, relative, dir vs file)
    assert.equal(updateReconciler.isAllowedExternalNodePath(null), false);
    assert.equal(updateReconciler.isAllowedExternalNodePath('   '), false);
    assert.equal(updateReconciler.isAllowedExternalNodePath('relative/node.exe'), false);
    const dirNamedNode = path.join(tmpDir, 'node.exe');
    fs.mkdirSync(dirNamedNode, { recursive: true });
    assert.equal(updateReconciler.isAllowedExternalNodePath(dirNamedNode, { platform: 'win32', checkExists: true }), false);
    assert.equal(updateReconciler.isAllowedExternalNodePath(dirNamedNode, { platform: 'win32', checkExists: false }), true);

    // resolveExternalNodeExecutable default args + win32 + linux PATH separator + preferred linux node + no external node
    const defaultExtNode = updateReconciler.resolveExternalNodeExecutable();
    assert.equal(defaultExtNode.ok, true);
    assert.equal(typeof defaultExtNode.nodePath, 'string');
    const defaultEnvExtNode = updateReconciler.resolveExternalNodeExecutable({ envPath: undefined });
    assert.equal(defaultEnvExtNode.ok, true);
    assert.equal(typeof defaultEnvExtNode.nodePath, 'string');
    const linuxBinDir = path.join(tmpDir, 'lbin');
    fs.mkdirSync(linuxBinDir, { recursive: true });
    const fakeLinuxNode = path.join(linuxBinDir, 'node');
    fs.writeFileSync(fakeLinuxNode, '#!/bin/sh\n', 'utf8');
    const linuxFound = updateReconciler.resolveExternalNodeExecutable({
      platform: 'linux',
      preferredNodePath: fakeLinuxNode,
      currentExecPath: '/forbidden/electron',
      envPath: '/nonexistent-a:/nonexistent-b',
    });
    assert.equal(linuxFound.ok, true);
    assert.equal(linuxFound.source, 'preferred');

    const noneFound = updateReconciler.resolveExternalNodeExecutable({
      platform: 'linux',
      currentExecPath: '',
      envPath: '/nonexistent-a:/nonexistent-b',
      hostDataDir: '',
      preferredNodePath: '',
    });
    assert.equal(noneFound.ok, false);
    assert.equal(noneFound.reason, 'ERR_NO_EXTERNAL_NODE_OUTSIDE_INSTDIR');

    // resolveReconcileStatePath, readReconcileState corrupt JSON, writeReconcileState null
    assert.equal(updateReconciler.resolveReconcileStatePath({ HOST_DATA_DIR: tmpDir }), path.join(tmpDir, 'reconcile-state.json'));
    assert.equal(
      updateReconciler.resolveReconcileStatePath({ LOADER_SCRIPT_PATH: path.join(tmpDir, 'loader.js') }),
      path.join(tmpDir, 'reconcile-state.json')
    );
    assert.equal(
      updateReconciler.resolveReconcileStatePath({ ADDONS_DIR: path.join(tmpDir, 'addons.d') }),
      path.join(tmpDir, 'reconcile-state.json')
    );
    assert.equal(updateReconciler.resolveReconcileStatePath(null), null);

    const corruptStatePath = path.join(tmpDir, 'bad-state.json');
    fs.writeFileSync(corruptStatePath, '{bad', 'utf8');
    assert.equal(updateReconciler.readReconcileState(corruptStatePath).schemaVersion, 1);
    updateReconciler.writeReconcileState(null, {});

    // reconcileElectronHost: extractFailureReason variants + installHost throws Error / string + ok variants
    const shaA = 'a'.repeat(64);
    const eligibleDiag = {
      asarExists: true,
      asarSha256: shaA,
      appVersion: '2.0.0',
      status: 'UPDATED_UNPATCHED',
      updatedUnpatched: true,
      rolledBackAt: null,
    };

    const failureCases = [
      { ret: null, expectReason: 'ERR_RECONCILE_INSTALL_FAILED' },
      { ret: { ok: false, asar: { status: 'ERR_ASAR_FAIL' } }, expectReason: 'ERR_ASAR_FAIL' },
      { ret: { ok: false, reason: 'ERR_CUSTOM_REASON' }, expectReason: 'ERR_CUSTOM_REASON' },
      { ret: { ok: false, phase: 'STAGE_FAIL' }, expectReason: 'STAGE_FAIL' },
      { ret: { ok: false, error: 'ERR_STRING' }, expectReason: 'ERR_STRING' },
      { ret: { ok: false }, expectReason: 'ERR_RECONCILE_INSTALL_FAILED' },
      { throwVal: new Error('thrown-err'), expectReason: 'thrown-err' },
      { throwVal: 'raw-thrown-str', expectReason: 'raw-thrown-str' },
    ];
    for (let i = 0; i < failureCases.length; i += 1) {
      const fc = failureCases[i];
      const stFile = path.join(tmpDir, `rec-state-${i}.json`);
      const res = updateReconciler.reconcileElectronHost(
        { paths: { RECONCILE_STATE_PATH: stFile } },
        {
          diagnoseHost: () => eligibleDiag,
          installHost: () => {
            if ('throwVal' in fc) throw fc.throwVal;
            return fc.ret;
          },
        },
        { hostVersion: '3.3.9', platform: 'win32' }
      );
      assert.equal(res.ok, false);
      assert.equal(res.action, 'FAILED');
      assert.equal(res.reason, fc.expectReason);
    }

    // Skipped with null asarSha256 / appVersion
    const skipRes = updateReconciler.reconcileElectronHost(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) }
    );
    assert.equal(skipRes.action, 'SKIPPED');
    assert.equal(skipRes.asarSha256, null);
    assert.equal(skipRes.appVersion, null);

    // Success without explicit status -> 'INSTALLED'
    const okRes = updateReconciler.reconcileElectronHost(
      { paths: { RECONCILE_STATE_PATH: path.join(tmpDir, 'ok-state.json') } },
      { diagnoseHost: () => eligibleDiag, installHost: () => ({ ok: true }) },
      { platform: 'win32' }
    );
    assert.equal(okRes.ok, true);
    assert.equal(okRes.reason, 'INSTALLED');

    // verifyAsarReadyForPatch all branches
    assert.equal(
      updateReconciler.verifyAsarReadyForPatch(path.join(tmpDir, 'missing.asar')).reason,
      'WAITING_FOR_ASAR_READABLE'
    );
    const validAsar = await createTempAsar(tmpDir, {
      'package.json': JSON.stringify({ version: '1.2.3' }),
      'dist/main.js': makePureMainJs(),
    }, 'ready.asar');
    const validSha = asarPatcher.sha256Hex(fs.readFileSync(validAsar));
    assert.equal(
      updateReconciler.verifyAsarReadyForPatch(validAsar, validSha).reason,
      'WAITING_FOR_ASAR_CHANGE'
    );
    assert.equal(
      updateReconciler.verifyAsarReadyForPatch(validAsar, null, {
        ctx: {},
        lifecyclePort: { diagnoseHost: () => ({ hostInstalled: true }) },
      }).reason,
      'WAITING_FOR_UNPATCHED_ASAR'
    );
    assert.equal(
      updateReconciler.verifyAsarReadyForPatch(validAsar, null, {
        ctx: {},
        lifecyclePort: {
          diagnoseHost: () => {
            throw new Error('diag-boom');
          },
        },
      }).reason,
      'WAITING_FOR_ASAR_DIAG'
    );
    const readyOk = updateReconciler.verifyAsarReadyForPatch(validAsar, null, {
      ctx: {},
      lifecyclePort: { diagnoseHost: () => ({ hostInstalled: false }) },
    });
    assert.equal(readyOk.ok, true);
    assert.equal(readyOk.appVersion, '1.2.3');

    // Integrity corrupted asar (flip 1 byte inside dist/main.js comment)
    const badIntAsar = path.join(tmpDir, 'bad-int.asar');
    const bBuf = Buffer.from(fs.readFileSync(validAsar));
    const bCommentOff = bBuf.indexOf(Buffer.from('Header comment line 1', 'utf8'));
    assert.ok(bCommentOff > 0);
    bBuf[bCommentOff] = 0x58;
    fs.writeFileSync(badIntAsar, bBuf);
    assert.equal(updateReconciler.verifyAsarReadyForPatch(badIntAsar).reason, 'WAITING_FOR_ASAR_INTEGRITY');

    // spawnAppDetached edges (Error & string error + child with pid & unref)
    assert.equal(updateReconciler.spawnAppDetached(null).reason, 'ERR_APP_EXECUTABLE_MISSING');
    const syncErrSpawn = updateReconciler.spawnAppDetached('C:\\app.exe', () => ({
      on(ev, cb) {
        if (ev === 'error') cb(new Error('spawn-enoent'));
      },
    }));
    assert.equal(syncErrSpawn.launched, false);
    assert.equal(syncErrSpawn.error, 'spawn-enoent');
    assert.equal(syncErrSpawn.pid, null);
    const syncStrErrSpawn = updateReconciler.spawnAppDetached('C:\\app.exe', () => ({
      on(ev, cb) {
        if (ev === 'error') cb('raw-spawn-ev-err');
      },
    }));
    assert.equal(syncStrErrSpawn.error, 'raw-spawn-ev-err');
    const okSpawn = updateReconciler.spawnAppDetached('C:\\app.exe', () => ({ pid: 9001, on: () => {}, unref: () => {} }));
    assert.equal(okSpawn.launched, true);
    assert.equal(okSpawn.pid, 9001);

    // runDetachedHandoffReconcile: unwritable ackFilePath (catch at line 398), verifyAsarFn returning WAITING_FOR_ASAR_CHANGE,
    // deadline expiry during lock retry (line 499), Error throws in reconcileFn & spawnFn, and launchHostWithReconcile Error throw
    const blockerAckParent = path.join(tmpDir, 'ack-blocker-file');
    fs.writeFileSync(blockerAckParent, 'not-a-dir', 'utf8');
    const unwritableAckRes = await updateReconciler.runDetachedHandoffReconcile(
      null,
      { diagnoseHost: () => ({ asarExists: false }) },
      {
        ackFilePath: path.join(blockerAckParent, 'ack.txt'),
        prevAsarSha: 'deadbeef',
        waitTimeoutMs: 5,
        pollIntervalMs: 5,
        reconcileFn: () => {
          const end = Date.now() + 8;
          while (Date.now() < end) {}
          return { ok: false, reason: 'ERR_TARGET_LOCKED_APP_RUNNING' };
        },
      }
    );
    assert.equal(unwritableAckRes.ok, false);

    // verifyAsarFn returning WAITING_FOR_ASAR_CHANGE then ok
    let verifyCalls = 0;
    await updateReconciler.runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: validAsar } },
      { diagnoseHost: () => ({ asarExists: false }) },
      {
        waitTimeoutMs: 50,
        pollIntervalMs: 5,
        sleepFn: async () => {},
        verifyAsarFn: () => {
          verifyCalls += 1;
          return verifyCalls === 1 ? { ok: false, reason: 'WAITING_FOR_ASAR_CHANGE' } : { ok: true };
        },
      }
    );

    // Error objects thrown in reconcileFn & spawnFn
    const errObjHandoff = await updateReconciler.runDetachedHandoffReconcile(
      { paths: { APP_EXECUTABLE_PATH: 'C:\\app.exe' } },
      {},
      {
        relaunch: true,
        reconcileFn: () => {
          throw new Error('handoff-err-obj');
        },
        spawnFn: () => {
          throw new Error('spawn-err-obj');
        },
      }
    );
    assert.equal(errObjHandoff.error, 'handoff-err-obj');
    assert.equal(errObjHandoff.relaunch.reason, 'ERR_APP_SPAWN_FAILED');
    assert.equal(errObjHandoff.relaunch.error, 'spawn-err-obj');

    const launchErrObj = updateReconciler.launchHostWithReconcile(
      { paths: {} },
      {
        diagnoseHost: () => {
          throw new Error('launch-diag-err');
        },
      }
    );
    assert.equal(launchErrObj.reconcile.reason, 'launch-diag-err');

    // runDetachedHandoffReconcile: real isPidAlive + real sleepMs + EPERM stub
    const deadPidRes = await updateReconciler.runDetachedHandoffReconcile(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) },
      { parentPid: 99999999, waitTimeoutMs: 50, pollIntervalMs: 5 }
    );
    assert.equal(deadPidRes.ok, true);
    assert.equal(deadPidRes.reconcile.action, 'SKIPPED');

    // Real alive PID (process.pid) + real sleepMs until short deadline
    const alivePidRes = await updateReconciler.runDetachedHandoffReconcile(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) },
      { parentPid: process.pid, waitTimeoutMs: 18, pollIntervalMs: 5 }
    );
    assert.equal(alivePidRes.ok, true);

    // Stub process.kill -> EPERM inside try/finally
    const origKill = process.kill;
    process.kill = () => {
      const e = new Error('EPERM');
      e.code = 'EPERM';
      throw e;
    };
    try {
      const epermRes = await updateReconciler.runDetachedHandoffReconcile(
        { paths: {} },
        { diagnoseHost: () => ({ asarExists: false }) },
        { parentPid: 12345, waitTimeoutMs: 12, pollIntervalMs: 5 }
      );
      assert.equal(epermRes.ok, true);
    } finally {
      process.kill = origKill;
    }

    // probeAsarReady missing & empty file
    const emptyAsar = path.join(tmpDir, 'empty.asar');
    fs.writeFileSync(emptyAsar, '', 'utf8');
    await updateReconciler.runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: path.join(tmpDir, 'does-not-exist.asar') } },
      { diagnoseHost: () => ({ asarExists: false }) },
      { waitTimeoutMs: 15, pollIntervalMs: 5 }
    );
    await updateReconciler.runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: emptyAsar } },
      { diagnoseHost: () => ({ asarExists: false }) },
      { waitTimeoutMs: 15, pollIntervalMs: 5 }
    );

    // Cancel right after parentPid loop (line 431)
    const ack1 = path.join(tmpDir, 'ack1.txt');
    const c1 = await updateReconciler.runDetachedHandoffReconcile(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) },
      {
        parentPid: 1234,
        ackFilePath: ack1,
        isPidAliveFn: () => {
          fs.writeFileSync(`${ack1}.cancel`, '1', 'utf8');
          return false;
        },
      }
    );
    assert.equal(c1.cancelled, true);

    // Cancel right after ASAR verify loop (line 474)
    const ack2 = path.join(tmpDir, 'ack2.txt');
    const c2 = await updateReconciler.runDetachedHandoffReconcile(
      { paths: { ASAR_PATH: validAsar } },
      { diagnoseHost: () => ({ asarExists: false }) },
      {
        ackFilePath: ack2,
        sleepFn: async () => {},
        verifyAsarFn: () => {
          fs.writeFileSync(`${ack2}.cancel`, '1', 'utf8');
          return { ok: true };
        },
      }
    );
    assert.equal(c2.cancelled, true);

    // Cancel during lock retry loop (line 491)
    const ack3 = path.join(tmpDir, 'ack3.txt');
    const c3 = await updateReconciler.runDetachedHandoffReconcile(
      { paths: {} },
      { diagnoseHost: () => ({ asarExists: false }) },
      {
        ackFilePath: ack3,
        reconcileFn: () => ({ ok: false, reason: 'ERR_TARGET_LOCKED_APP_RUNNING' }),
        sleepFn: async () => {
          fs.writeFileSync(`${ack3}.cancel`, '1', 'utf8');
        },
      }
    );
    assert.equal(c3.cancelled, true);

    // reconcileFn throws non-Error string + relaunch spawnFn throws string
    const throwHandoff = await updateReconciler.runDetachedHandoffReconcile(
      { paths: { APP_EXECUTABLE_PATH: 'C:\\app.exe' } },
      {},
      {
        relaunch: true,
        waitTimeoutMs: -5,
        pollIntervalMs: 1,
        reconcileFn: () => {
          throw 'raw-handoff-fail';
        },
        spawnFn: () => {
          throw 'raw-spawn-fail';
        },
      }
    );
    assert.equal(throwHandoff.ok, false);
    assert.equal(throwHandoff.error, 'raw-handoff-fail');
    assert.equal(throwHandoff.relaunch.launched, false);
    assert.equal(throwHandoff.relaunch.reason, 'ERR_APP_SPAWN_FAILED');
    assert.equal(throwHandoff.relaunch.error, 'raw-spawn-fail');

    // launchHostWithReconcile when reconcile throws string and ctx is null
    const launchThrow = updateReconciler.launchHostWithReconcile(
      null,
      {
        diagnoseHost: () => {
          throw 'launch-diag-boom';
        },
      }
    );
    assert.equal(launchThrow.ok, false);
    assert.equal(launchThrow.reconcile.reason, 'launch-diag-boom');
    assert.equal(launchThrow.launch.reason, 'ERR_APP_EXECUTABLE_MISSING');
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 11. scripts/build-runtime.js
// ============================================================================
test('scripts/build-runtime: covers AST 0-dep violations, preloadStrict, kernel bundle variants & isolated build', () => {
  const tmpDir = makeTmpDir('extenra-brt-');
  try {
    // AST violations
    const badDir = path.join(tmpDir, 'ast-bad');
    fs.mkdirSync(path.join(badDir, 'preload'), { recursive: true });
    const fViol = path.join(badDir, 'viol.js');
    fs.writeFileSync(
      fViol,
      [
        'async function f() { return import("node:fs"); }',
        'const a = module.createRequire; const b = process.dlopen;',
        'const modName = "fs"; require(modName);',
        'require("lodash");',
        'require("./local");',
        'require("node:path");',
      ].join('\n'),
      'utf8'
    );
    const viols = buildRuntime.scanAstZeroDepFile(fViol, { preloadStrict: false });
    assert.ok(viols.includes('FORBIDDEN_DYNAMIC_IMPORT'));
    assert.ok(viols.includes('FORBIDDEN_MEMBER:createRequire'));
    assert.ok(viols.includes('FORBIDDEN_MEMBER:dlopen'));
    assert.ok(viols.includes('FORBIDDEN_DYNAMIC_REQUIRE'));
    assert.ok(viols.includes('FORBIDDEN_BUILTIN_MODULE:lodash'));

    // preloadStrict check
    const fPreload = path.join(badDir, 'preload', 'preload-bridge.cjs');
    fs.writeFileSync(fPreload, 'const e = require("electron"); const f = require("node:fs");\n', 'utf8');
    const pViols = buildRuntime.scanAstZeroDepFile(fPreload, { preloadStrict: true });
    assert.deepEqual(pViols, ['FORBIDDEN_PRELOAD_REQUIRE:node:fs']);

    // verifyZeroDepTree: missing dir & dir with violations
    assert.deepEqual(buildRuntime.verifyZeroDepTree(path.join(tmpDir, 'no-dir')), {
      ok: true,
      checkedCount: 0,
      errors: [],
    });
    const badTree = buildRuntime.verifyZeroDepTree(badDir);
    assert.equal(badTree.ok, false);
    assert.equal(badTree.checkedCount, 2);
    assert.equal(badTree.errors.length, 2);

    // buildRendererKernelBundleSource({ includeHostSettingsUi: false })
    const slimKernel = buildRuntime.buildRendererKernelBundleSource({ includeHostSettingsUi: false });
    assert.ok(slimKernel.includes('exports.createHostSettingsUi = null;'));

    // Isolated buildDistRuntime in tmpDir
    const tmpDist = path.join(tmpDir, 'dist');
    const manifest = buildRuntime.buildDistRuntime(tmpDist);
    assert.match(manifest.buildSha8, /^[a-f0-9]{8}$/);
    assert.equal(buildRuntime.verifyZeroDepTree(tmpDist).ok, true);

    // Read-only --check CLI verification
    const checkRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-runtime.js'), '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(checkRun.status, 0, checkRun.stderr);
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 12. scripts/build-hub.js
// ============================================================================
test('scripts/build-hub: covers curated userscript edges, AST violation guard, hub files/dir & --check', () => {
  const tmpDir = makeTmpDir('extenra-hub-');
  try {
    // buildCuratedAllInOneUserscript with packedAddons: null, empty rendererSource, connectHosts, missing allowedOrigins
    const bareCurated = buildHub.buildCuratedAllInOneUserscript({
      profile: { ...ANTIGRAVITY_REMOTE_WEB_PROFILE, allowedOrigins: [] },
      packedAddons: null,
      connectHosts: ['api.example.com'],
      version: '3.9.0',
    });
    assert.ok(bareCurated.includes('// @grant        GM_xmlhttpRequest'));
    assert.ok(bareCurated.includes('// @connect      api.example.com'));

    // Addon with minimal rendererBundle snapshot
    const makeInlineBundleSnapshot = (code) => {
      const buf = Buffer.from(code, 'utf8');
      const sha = crypto.createHash('sha256').update(buf).digest('hex');
      return {
        entryKey: 'index.js',
        format: 'cjs',
        files: new Map([['index.js', { buf, sha256: sha, realPath: 'index.js' }]]),
        bundleSha256: sha,
      };
    };
    const emptyAddonCurated = buildHub.buildCuratedAllInOneUserscript({
      packedAddons: [
        {
          pluginMeta: { schemaVersion: 4, pluginId: 'empty-p', version: '1.0.0', trustLevel: 'restricted' },
          bundleSnapshot: makeInlineBundleSnapshot('module.exports = function () {};\n'),
        },
      ],
    });
    assert.ok(emptyAddonCurated.includes('GM_xmlhttpRequest'));

    // AST violation throws PACKED_ADDON_AST_VIOLATIONS / CURATED_BUNDLE_AST_VIOLATIONS
    assert.throws(
      () =>
        buildHub.buildCuratedAllInOneUserscript({
          packedAddons: [
            {
              pluginMeta: { schemaVersion: 4, pluginId: 'evil-p', version: '1.0.0', trustLevel: 'restricted' },
              bundleSnapshot: makeInlineBundleSnapshot('eval("alert(1)");'),
            },
          ],
        }),
      /PACKED_ADDON_AST_VIOLATIONS|CURATED_BUNDLE_AST_VIOLATIONS/
    );

    // buildHubFiles rejects non-64-hex hostLibSha256 and accepts valid 64-hex + buildHubToDir
    assert.throws(() => buildHub.buildHubFiles({ hostLibSha256: '0123456789abcdef', version: '3.9.9' }), /ERR_INVALID_HUB_HOST_LIB_SHA256/);
    const validSha64 = '0123456789abcdef'.repeat(4);
    const filesWithSha = buildHub.buildHubFiles({ hostLibSha256: validSha64, version: '3.9.9' });
    assert.ok(filesWithSha['index.html'].includes(`#sha256=${validSha64}`));
    const written = buildHub.buildHubToDir(tmpDir, { version: '3.9.9' });
    assert.equal(written.ok, true);
    assert.deepEqual(written.files, ['hub-manifest.json', 'hub.js', 'index.html']);

    // Read-only --check CLI verification
    const checkRun = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts', 'build-hub.js'), '--check'], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(checkRun.status, 0, checkRun.stderr);
  } finally {
    rmSafe(tmpDir);
  }
});

// ============================================================================
// 13. bin/addon-host.js
// ============================================================================
test('bin/addon-host: covers remote-web lifecycle port edges, build-remote error exit, and serve-remote LAN delivery', async () => {
  const tmpDir = makeTmpDir('extenra-bin-');
  const prevExitCode = process.exitCode;
  try {
    const rwPort = addonHostBin.createRemoteWebHostLifecyclePort();

    // resolveContext default args, null profile, overrides
    const ctxDef = rwPort.resolveContext();
    assert.equal(ctxDef.hostProfileId, ANTIGRAVITY_REMOTE_WEB_PROFILE.id);
    const ctxOv = rwPort.resolveContext(null, null, { REMOTE_DIST_DIR: tmpDir });
    assert.equal(ctxOv.paths.REMOTE_DIST_DIR, tmpDir);

    // installHost / upgradeHost / rollbackHost
    assert.equal(rwPort.installHost().reason, 'ERR_REMOTE_WEB_USES_BUILD_REMOTE');
    assert.equal(rwPort.upgradeHost().reason, 'ERR_REMOTE_WEB_USES_BUILD_REMOTE');
    assert.equal(rwPort.rollbackHost().reason, 'ERR_REMOTE_WEB_USES_BUILD_REMOTE');

    // getHostStatus with missing REMOTE_DIST_DIR & minimal profile arrays
    const minProf = { id: 'min-rw' };
    const noDistStatus = rwPort.getHostStatus({ activeProfile: minProf, paths: {} });
    assert.equal(noDistStatus.installed, false);
    assert.deepEqual(noDistStatus.supportedCapabilities, ['renderer']);

    // getHostStatus with corrupt/invalid build-manifest.json shapes: array, null, empty buildSha8, invalid JSON
    const distDir = path.join(tmpDir, 'remote-dist');
    fs.mkdirSync(distDir, { recursive: true });
    const mfPath = path.join(distDir, 'build-manifest.json');
    for (const badBody of ['[]', 'null', JSON.stringify({ buildSha8: '' }), JSON.stringify({ buildSha8: 123 }), '{bad']) {
      fs.writeFileSync(mfPath, badBody, 'utf8');
      const st = rwPort.getHostStatus({ activeProfile: ANTIGRAVITY_REMOTE_WEB_PROFILE, paths: { REMOTE_DIST_DIR: distDir } });
      assert.equal(st.manifestCorrupt, true);
      assert.equal(st.installed, false);
      const diag = rwPort.diagnoseHost({ activeProfile: ANTIGRAVITY_REMOTE_WEB_PROFILE, paths: { REMOTE_DIST_DIR: distDir } });
      assert.equal(diag.healthy, false);
    }

    // Valid build-manifest.json -> installed: true, diagnoseHost healthy: true even without ADDONS_DIR
    fs.writeFileSync(mfPath, JSON.stringify({ buildSha8: 'abcd1234', mode: 'host-only', addonCount: 0 }), 'utf8');
    const validSt = rwPort.getHostStatus({ activeProfile: ANTIGRAVITY_REMOTE_WEB_PROFILE, paths: { REMOTE_DIST_DIR: distDir } });
    assert.equal(validSt.installed, true);
    assert.equal(validSt.buildSha8, 'abcd1234');
    const validDiag = rwPort.diagnoseHost({
      activeProfile: ANTIGRAVITY_REMOTE_WEB_PROFILE,
      paths: { REMOTE_DIST_DIR: distDir, ADDONS_DIR: path.join(tmpDir, 'no-a'), PLUGINS_ROOT_DIR: path.join(tmpDir, 'no-p') },
    });
    assert.equal(validDiag.healthy, true);

    // bin main: --profile aliases (remote-web, antigravity-remote-web, desktop, antigravity-desktop)
    const { output: helpOut } = await captureStdout(() => addonHostBin.main(['--profile', 'remote-web', '--help']));
    assert.ok(helpOut.includes('--serve-remote'));
    const { value: verOut } = await captureStdout(() => addonHostBin.main(['--profile', 'desktop', '--version']));
    assert.equal(verOut.ok, true);
    const { value: verOut2 } = await captureStdout(() => addonHostBin.main(['--profile', 'antigravity-desktop', '--version']));
    assert.equal(verOut2.ok, true);

    // bin main(null) with isolated temp HOME/USERPROFILE so zero reads from real ~/.gemini
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const prevLocalAppData = process.env.LOCALAPPDATA;
    process.env.HOME = tmpDir;
    process.env.USERPROFILE = tmpDir;
    process.env.LOCALAPPDATA = tmpDir;
    try {
      const { value: nullArgvRes } = await captureStdout(() => addonHostBin.main(null));
      assert.equal(nullArgvRes.hostInstalled, false);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
      if (prevLocalAppData === undefined) delete process.env.LOCALAPPDATA;
      else process.env.LOCALAPPDATA = prevLocalAppData;
    }

    // bin main: --build-addon-userscript with missing --manifest returns non-zero exitCode
    process.exitCode = 0;
    const buildFail = await addonHostBin.main(['--build-addon-userscript']);
    assert.equal(buildFail.ok, false);
    assert.notEqual(buildFail.exitCode, 0);
    process.exitCode = 0;

    // bin main: --serve-remote (--once + real HTTP download auto-closes cleanly for both text & --json modes!)
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.user.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');
    fs.writeFileSync(path.join(distDir, 'antigravity-remote.meta.js'), '// ==UserScript==\n// ==/UserScript==\n', 'utf8');

    for (const jsonMode of [false, true]) {
      let capturedUrl = null;
      const chunks = [];
      let pendingFetch = null;
      const origWrite = process.stdout.write;
      process.stdout.write = function wrappedServeStdout(chunk, encoding, cb) {
        const s = typeof chunk === 'string' ? chunk : chunk.toString('utf8');
        chunks.push(s);
        if (!capturedUrl) {
          const all = chunks.join('');
          if (jsonMode) {
            const line = all.split('\n').find((l) => l.trim().startsWith('{'));
            if (line) {
              try {
                capturedUrl = JSON.parse(line).userscriptUrl;
                pendingFetch = httpGetText(capturedUrl);
              } catch (_e) {
                capturedUrl = null;
              }
            }
          } else {
            const m = all.match(/Direct Userscript URL\s*:\s*(http:\/\/\S+)/);
            if (m) {
              capturedUrl = m[1];
              pendingFetch = httpGetText(capturedUrl);
            }
          }
        }
        return origWrite.call(process.stdout, chunk, encoding, cb);
      };
      const keepAlive = setInterval(() => {}, 50);
      try {
        const args = [
          '--serve-remote',
          '--out-dir',
          distDir,
          '--bind',
          '127.0.0.1',
          '--host',
          '127.0.0.1',
          '--port',
          '0',
          '--ttl',
          '5',
          '--once',
          ...(jsonMode ? ['--json'] : []),
        ];
        const serveRes = await addonHostBin.main(args);
        assert.equal(serveRes.ok, true);
        assert.equal(serveRes.downloads, 1);
        assert.ok(pendingFetch, 'Expected captured userscript URL to trigger HTTP fetch');
        const fetchedRes = await pendingFetch;
        assert.equal(fetchedRes.statusCode, 200);
      } finally {
        clearInterval(keepAlive);
        process.stdout.write = origWrite;
      }
    }
  } finally {
    process.exitCode = prevExitCode || 0;
    rmSafe(tmpDir);
  }
});
