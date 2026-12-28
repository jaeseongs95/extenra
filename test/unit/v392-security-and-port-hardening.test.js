'use strict';

/**
 * Extenra v3.9.2 — Comprehensive Security & Integrity Regression Suite.
 *
 * Covers:
 * - fs-safety.js: drive-relative paths, normalized UNC roots, Windows reserved device segments, dirMode
 * - host-admin-service.js: host-cli.json & resolveCliSubcommand no-follow lstat + ancestor + UNC rejection
 * - settings-bridge.js & config-bridge.js: pre-syscall platform path validation & full-chain depth>=4 junction rejection
 * - fs-lock-atomic.js: dangling/live symlink & ancestor junction fail-closed locking and atomic writes
 * - init-main.js & github-addon-installer.js: junction/symlink containment before reads, mkdirSync, or locking
 * - net-fetch-broker.js: HTTPS -> localLoopback cross-channel redirect SSRF prevention & lease header isolation
 * - loopback-port-allocator.js: SHA-256 on-disk verification during reconcile, pluginId path/proto/device guards,
 *   dispose-vs-inflight allocation race, release+allocate cooldown bypass protection, and persistSnapshot rollback
 * - remote-bootstrap.js & remote-host-bridge.js: swappable bridge resolveNetPort/listNetPorts delegation & externalDynamic block
 * - context-v3.js: World 998 Object.prototype.then & Object.prototype.forceRotate resistance across all net.*Port methods
 * - host-loader-builder.js & init-main.js: default sibling path derivation keeping 120/150/180-char Windows thin shims < 4096B
 * - packages/sdk/bin/ag-addon.js: Unified Acorn AST coverage for interpolated/parenthesized/NS tagged templates,
 *   multi-chained bind/call/apply, computed/destructured Reflect, Object/Reflect property descriptors, and constant folding
 * - packages/sdk/index.d.ts & SECURITY.md / SECURITY.ko.md type & policy currency
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function extractHostCfgFromShimAst(shimSrc, shimDir = '') {
  const acorn = require('acorn');
  const ast = acorn.parse(shimSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const env = new Map();
  const evalNode = (node) => {
    if (!node) return undefined;
    switch (node.type) {
      case 'Literal':
        return node.value;
      case 'Identifier':
        if (node.name === 'undefined') return undefined;
        if (node.name === '__dirname') return shimDir;
        if (env.has(node.name)) return env.get(node.name);
        throw new Error(`Unexpected identifier in shim AST: ${node.name}`);
      case 'CallExpression':
        if (
          node.callee &&
          node.callee.type === 'MemberExpression' &&
          node.callee.property &&
          (node.callee.property.name === 'join' || node.callee.property.name === 'resolve')
        ) {
          const fn = node.callee.property.name === 'resolve' ? path.resolve : path.join;
          return fn(...node.arguments.map((a) => String(evalNode(a))));
        }
        if (node.callee && node.callee.type === 'Identifier' && node.callee.name === 'require') {
          return null;
        }
        throw new Error(`Unexpected call expression in shim AST`);
      case 'UnaryExpression':
        if (node.operator === '!') return !evalNode(node.argument);
        if (node.operator === '-') return -evalNode(node.argument);
        if (node.operator === '+') return +evalNode(node.argument);
        if (node.operator === 'void') {
          evalNode(node.argument);
          return undefined;
        }
        throw new Error(`Unexpected unary op in shim AST: ${node.operator}`);
      case 'BinaryExpression':
        if (node.operator === '+') return evalNode(node.left) + evalNode(node.right);
        throw new Error(`Unexpected binary op in shim AST: ${node.operator}`);
      case 'ArrayExpression':
        return node.elements.map((el) => (el && el.type === 'SpreadElement' ? evalNode(el.argument) : evalNode(el))).flat();
      case 'ObjectExpression': {
        const obj = {};
        for (const prop of node.properties) {
          if (prop.type === 'SpreadElement') {
            Object.assign(obj, evalNode(prop.argument));
          } else {
            const key = prop.computed
              ? String(evalNode(prop.key))
              : prop.key.type === 'Identifier'
                ? prop.key.name
                : String(prop.key.value);
            obj[key] = evalNode(prop.value);
          }
        }
        return obj;
      }
      default:
        throw new Error(`Unexpected node type in shim AST: ${node.type}`);
    }
  };
  for (const stmt of ast.body) {
    if (stmt.type === 'VariableDeclaration') {
      for (const decl of stmt.declarations) {
        if (decl.id && decl.id.type === 'Identifier') {
          if (decl.id.name === 'R') continue;
          const val = evalNode(decl.init);
          env.set(decl.id.name, val);
          if (decl.id.name === 'H') return val;
        }
      }
    }
  }
  return env.get('H');
}

const {
  isUnsafePlatformPath,
  hasUnsafeAncestorDirectory,
  writeAtomicUtf8FileSafe,
} = require('../../src/runtime/main/fs-safety');
const { readHostCliMetaFile, resolveBuildRemoteCommand } = require('../../src/runtime/main/host-admin-service');
const { readSettingsFileSnapshot, writeSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const { createConfigBridge } = require('../../src/runtime/main/config-bridge');
const { acquireExclusiveLockDetailed, releaseExclusiveLock, writeAtomicSync } = require('../../src/adapters/fs-lock-atomic');
const { loadRawManifestsFromDir, createHostRuntimeController } = require('../../src/runtime/main/init-main');
const {
  syncPluginDirectoryPreservingData,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { isValidPortPluginId, authorizePluginPortTarget } = require('../../src/core/port-allocation-policy');
const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');
const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { createAddonContextV3 } = require('../../src/runtime/renderer/context-v3');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('SEC');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeFakeRemoteDoc(win) {
  const mkNode = (tag) => {
    const attrs = new Map();
    const cls = new Set();
    return {
      tagName: String(tag || 'DIV').toUpperCase(),
      style: {
        setProperty(k, v) {
          this[k] = v;
        },
        removeProperty(k) {
          delete this[k];
        },
      },
      classList: {
        add(c) { cls.add(c); },
        remove(c) { cls.delete(c); },
        contains(c) { return cls.has(c); },
      },
      children: [],
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.get(String(k)) || null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      removeChild(c) {
        this.children = this.children.filter((x) => x !== c);
        return c;
      },
      addEventListener() {},
      removeEventListener() {},
      attachShadow() {
        return mkNode('SHADOW');
      },
      querySelector() {
        return null;
      },
      querySelectorAll() {
        return [];
      },
      getBoundingClientRect() {
        return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100 };
      },
    };
  };
  const body = mkNode('BODY');
  const head = mkNode('HEAD');
  const root = mkNode('HTML');
  root.appendChild(head);
  root.appendChild(body);
  return {
    documentElement: root,
    head,
    body,
    defaultView: win,
    createElement: mkNode,
    createTextNode(t) {
      return { nodeType: 3, textContent: String(t || '') };
    },
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {},
  };
}

test('TC-V392-01 (FS-01..03): fs-safety blocks drive-relative, normalized UNC, Windows reserved device names, and sets dirMode', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0077', (t) => {
  const tmpDir = makeTmp('extenra-v392-fs-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  assert.equal(isUnsafePlatformPath('C:relative.json'), true);
  assert.equal(isUnsafePlatformPath('D:sub\\file.json'), true);
  assert.equal(isUnsafePlatformPath('\\/127.0.0.1/share/a.json'), true);
  assert.equal(isUnsafePlatformPath('\\\\server\\share\\file.json'), true);
  assert.equal(isUnsafePlatformPath('C:\\safe\\CON\\file.json'), true);
  assert.equal(isUnsafePlatformPath('C:\\safe\\nul.json'), true);
  assert.equal(isUnsafePlatformPath('C:\\safe\\LPT9 .txt'), true);
  assert.equal(isUnsafePlatformPath('C:\\safe\\COM1'), true);
  assert.equal(isUnsafePlatformPath(path.join(tmpDir, 'normal', 'config.json')), false);

  const privFile = path.join(tmpDir, 'private-dir', 'lease.json');
  const wRes = writeAtomicUtf8FileSafe(privFile, '{"ok":true}\n', { dirMode: 0o700 });
  assert.equal(wRes.ok, true);
  assert.equal(fs.existsSync(privFile), true);
  assert.equal(writeAtomicUtf8FileSafe('C:bad.json', '{}').ok, false);
  assert.equal(writeAtomicUtf8FileSafe(path.join(tmpDir, 'CON.json'), '{}').ok, false);
}));

test('TC-V392-02 (CLI-META): host-admin-service rejects UNC/symlink/junction paths in host-cli.json and resolveCliSubcommand', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0078', (t) => {
  const tmpDir = makeTmp('extenra-v392-cli-');
  const outsideDir = makeTmp('extenra-v392-cli-out-');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const realCli = path.join(tmpDir, 'extenra.js');
  const realNode = path.join(tmpDir, 'node.exe');
  fs.writeFileSync(realCli, '// cli\n', 'utf8');
  fs.writeFileSync(realNode, '// node\n', 'utf8');

  const metaPath = path.join(tmpDir, 'host-cli.json');
  fs.writeFileSync(
    metaPath,
    JSON.stringify({ cliEntryPath: realCli, nodeExecPath: '\\/127.0.0.1/invalid-share-w17/node.exe' }),
    'utf8'
  );
  const metaWithUncNode = readHostCliMetaFile(metaPath);
  assert.equal(metaWithUncNode.ok, true);
  assert.equal(metaWithUncNode.nodeExecPath, null);

  const juncParent = path.join(tmpDir, 'junc-bin');
  fs.symlinkSync(outsideDir, juncParent, LINK_DIR_TYPE);
  const juncNode = path.join(juncParent, 'node.exe');
  const outsideCli = path.join(outsideDir, 'extenra.js');
  fs.writeFileSync(path.join(outsideDir, 'node.exe'), '// out node\n', 'utf8');
  fs.writeFileSync(outsideCli, '// out cli\n', 'utf8');

  fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: realCli, nodeExecPath: juncNode }), 'utf8');
  assert.equal(readHostCliMetaFile(metaPath).nodeExecPath, null);

  fs.writeFileSync(metaPath, JSON.stringify({ cliEntryPath: path.join(juncParent, 'extenra.js'), nodeExecPath: realNode }), 'utf8');
  assert.equal(readHostCliMetaFile(metaPath).ok, false);
  assert.equal(readHostCliMetaFile(metaPath).error, 'ERR_HOST_CLI_ENTRY_INVALID');

  const resolvedSub = resolveBuildRemoteCommand({
    cliCommandName: 'nonexistent-cmd-v392',
    cliEntryPath: path.join(juncParent, 'extenra.js'),
    hostCliMetaPath: null,
  });
  assert.equal(resolvedSub.runnable, false);
}));

test('TC-V392-03 (DEEP-ANCESTORS): settings-bridge & config-bridge reject depth>=4 junctions, mixed-slash UNC, and drive-relative paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0079', (t) => {
  const tmpDir = makeTmp('extenra-v392-deep-');
  const outsideDir = makeTmp('extenra-v392-deep-out-');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  const deepOut = path.join(outsideDir, 'a', 'b', 'c', 'd');
  fs.mkdirSync(deepOut, { recursive: true });
  fs.writeFileSync(path.join(deepOut, 'settings.json'), '{"secret":"leaked"}\n', 'utf8');
  fs.writeFileSync(path.join(deepOut, 'cfg.json'), '{"mcpServers":{}}\n', 'utf8');

  const rootJunc = path.join(tmpDir, 'junc');
  fs.symlinkSync(outsideDir, rootJunc, LINK_DIR_TYPE);
  const deepDirViaJunc = path.join(rootJunc, 'a', 'b', 'c', 'd');
  const deepCfgViaJunc = path.join(deepDirViaJunc, 'cfg.json');

  assert.equal(readSettingsFileSnapshot(deepDirViaJunc, { fileName: 'settings.json', maxBytes: 4096 }).status, 'error');
  assert.equal(readSettingsFileSnapshot('C:rel-settings', { fileName: 'settings.json', maxBytes: 4096 }).status, 'error');
  assert.equal(
    writeSettingsFileSnapshot(deepDirViaJunc, { fileName: 'settings.json', maxBytes: 4096 }, '{"ok":true}').reason,
    'ERR_SETTINGS_SYMLINK_FORBIDDEN'
  );
  assert.equal(
    writeSettingsFileSnapshot('\\/127.0.0.1/share', { fileName: 'settings.json', maxBytes: 4096 }, '{"ok":true}').reason,
    'ERR_SETTINGS_DATA_DIR_UNAVAILABLE'
  );

  const cfgBridge = createConfigBridge({
    configScopes: {
      'test:deep': { kind: 'file', access: 'rw', path: deepCfgViaJunc, maxBytes: 4096, ancestorSymlinkDepth: 2 },
      'test:unc': { kind: 'file', access: 'rw', path: '\\/127.0.0.1/share/cfg.json', maxBytes: 4096 },
      'test:plugins': { kind: 'plugin-files', access: 'ro', rootDir: deepDirViaJunc, fileName: 'cfg.json', maxBytes: 4096 },
    },
  });
  const binding = {
    pluginId: 'cfg-test',
    scopes: [
      { scopeId: 'test:deep', access: 'rw' },
      { scopeId: 'test:unc', access: 'rw' },
      { scopeId: 'test:plugins', access: 'ro' },
    ],
  };
  assert.equal(cfgBridge.readScopeForPlugin('cfg-test', binding, 'test:deep').reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');
  assert.equal(cfgBridge.writeScopeForPlugin('cfg-test', binding, 'test:deep', '{"a":1}').reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');
  assert.equal(cfgBridge.readScopeForPlugin('cfg-test', binding, 'test:unc').reason, 'ERR_CONFIG_UNSAFE_PATH');
  assert.equal(cfgBridge.writeScopeForPlugin('cfg-test', binding, 'test:unc', '{"a":1}').reason, 'ERR_CONFIG_UNSAFE_PATH');
  assert.equal(cfgBridge.readScopeForPlugin('cfg-test', binding, 'test:plugins').reason, 'ERR_CONFIG_ANCESTOR_SYMLINK_FORBIDDEN');
}));

test('TC-V392-04 (LOCK-INIT-INSTALL): fs-lock-atomic, loadRawManifestsFromDir & installer enforce pre-syscall fs-safety', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0080', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0184'], async (t) => {
  const tmpDir = makeTmp('extenra-v392-lock-');
  const outsideDir = makeTmp('extenra-v392-lock-out-');
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(outsideDir, { recursive: true, force: true });
  });

  // 1. fs-lock-atomic rejects junctioned ancestors & unsafe paths cleanly
  const lockJunc = path.join(tmpDir, 'lock-junc');
  fs.symlinkSync(outsideDir, lockJunc, LINK_DIR_TYPE);
  const juncLockRes = acquireExclusiveLockDetailed(path.join(lockJunc, 'a.lock'));
  assert.equal(juncLockRes.ok, false);
  assert.equal(juncLockRes.code, 'ERR_LOCK_SYMLINK_REJECTED');
  assert.equal(acquireExclusiveLockDetailed(null).code, 'ERR_LOCK_PATH_MISSING');
  assert.equal(acquireExclusiveLockDetailed('C:bad.lock').code, 'ERR_LOCK_FS_ERROR');
  assert.throws(() => writeAtomicSync(path.join(lockJunc, 'target.json'), '{}'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);

  const validLock = path.join(tmpDir, 'ok.lock');
  const acquired = acquireExclusiveLockDetailed(validLock);
  assert.equal(acquired.ok, true);
  releaseExclusiveLock(validLock, acquired.token);

  // Dangling / regular symlink guard in an isolated subtest with explicit skip on unprivileged Windows EPERM
  await t.test('dangling file symlink guard on lock sentinel', (sub) => {
    const danglingSentinel = path.join(tmpDir, 'dangling.lock.target');
    try {
      fs.symlinkSync(path.join(outsideDir, 'nonexistent'), danglingSentinel, 'file');
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        sub.skip(`File symlink creation requires elevated privilege on this platform (${err.code})`);
        return;
      }
      throw err;
    }
    const danglingRes = acquireExclusiveLockDetailed(path.join(tmpDir, 'dangling.lock'));
    assert.equal(danglingRes.ok, false);
    assert.equal(danglingRes.code, 'ERR_LOCK_SYMLINK_REJECTED');
  });

  // 2. loadRawManifestsFromDir rejects junctioned addonsDir and unsafe path
  const realManifest = path.join(outsideDir, 'p.json');
  fs.writeFileSync(realManifest, '{"schemaVersion":2,"pluginId":"bad"}', 'utf8');
  assert.deepEqual(loadRawManifestsFromDir(lockJunc), []);
  assert.deepEqual(loadRawManifestsFromDir('\\/127.0.0.1/share/addons.d'), []);

  // 3. github-addon-installer rejects junctioned pluginsRootDir/addonsDir before network or mkdirSync
  const stageDir = path.join(tmpDir, 'stage');
  fs.mkdirSync(stageDir, { recursive: true });
  await assert.rejects(
    () => syncPluginDirectoryPreservingData(stageDir, path.join(lockJunc, 'plugin-a')),
    /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
  );
  const instRes = await installAddonFromGitHub({
    repoUrl: 'https://github.com/jaeseongs95/sample-addon',
    addonsDir: path.join(lockJunc, 'addons.d'),
    pluginsRootDir: path.join(tmpDir, 'plugins'),
    trustedSourcesPolicy: { allowUnlisted: false, sources: { 'jaeseongs95/sample-addon': { trustTier: 'trusted' } } },
  });
  assert.equal(instRes.ok, false);
  assert.equal(instRes.reason, 'ERR_PLUGINS_ROOT_NON_REGULAR_OR_SYMLINK');
}));

test('TC-V392-05 (NET-REDIRECT): netFetchBroker blocks cross-channel HTTPS -> localLoopback redirect & prevents lease token leak', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0081', async () => {
  let loopbackHit = false;
  const broker = createNetFetchBroker({
    resolveNamedLoopbackTargets: () => ({ sidecar: 18910 }),
    resolveLoopbackLeaseHeaders: () => ({
      'X-Addon-Host-Port-Target': 'sidecar',
      'X-Addon-Host-Lease-Id': 'lid-1',
      'X-Addon-Host-Lease-Token': 'secret-lease-token-v392',
    }),
    lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
    httpsModule: {
      request(opts, cb) {
        const res = new (require('node:events').EventEmitter)();
        res.statusCode = 307;
        res.statusMessage = 'Temporary Redirect';
        res.headers = { location: 'http://127.0.0.1:18910/steal-lease-token' };
        res.destroy = () => {};
        res.resume = () => {};
        const req = new (require('node:events').EventEmitter)();
        req.write = () => {};
        req.setTimeout = () => {};
        req.destroy = () => {};
        req.end = () => {
          cb(res);
          res.emit('end');
        };
        return req;
      },
    },
    httpModule: {
      request() {
        loopbackHit = true;
        throw new Error('Should never connect to localLoopback after HTTPS redirect');
      },
    },
  });

  const binding = {
    pluginId: 'mixed-net-addon',
    httpsHosts: ['api.example.com'],
    allowLoopback: true,
    localLoopback: ['sidecar'],
    maxRedirects: 3,
  };
  const res = await broker.fetchForPlugin(binding, 'https://api.example.com/start');
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_NET_REDIRECT_CHANNEL_SWITCH_FORBIDDEN');
  assert.equal(loopbackHit, false);
}));

test('TC-V392-06 (ALLOC-TRUST-RACE-ID-COOLDOWN): loopback-port-allocator enforces SHA-256 trust, pluginId guards, dispose race, & release cooldown', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0082', async (t) => {
  const tmpDir = makeTmp('extenra-v392-alloc-');
  const pluginsRoot = path.join(tmpDir, 'plugins');
  const pluginDir = path.join(pluginsRoot, 'good-addon');
  const pluginBundleRoot = path.join(pluginDir, 'src');
  const mainPluginDir = path.join(pluginsRoot, 'main-addon');
  fs.mkdirSync(pluginBundleRoot, { recursive: true });
  fs.mkdirSync(mainPluginDir, { recursive: true });
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const rendererPath = path.join(pluginBundleRoot, 'index.js');
  const origSrc = 'module.exports = function activate() { console.log("trusted"); };\n';
  fs.writeFileSync(rendererPath, origSrc, 'utf8');
  const goodBundleSpec = { rootDir: 'src', entryFile: 'index.js', format: 'cjs' };
  const goodBundleSha = snapshotRendererBundleInMemory(pluginDir, goodBundleSpec).bundleSha256;

  const mainHookPath = path.join(mainPluginDir, 'main.js');
  fs.writeFileSync(mainHookPath, 'exports.activate = () => {};\n', 'utf8');
  const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
  const mainBundleSha = snapshotPluginBundleInMemory(mainPluginDir).bundleSha256;

  // 1. pluginId traversal / proto / device name rejection
  assert.equal(isValidPortPluginId('../escaped-lease'), false);
  assert.equal(isValidPortPluginId('__proto__'), false);
  assert.equal(isValidPortPluginId('CON'), false);
  assert.equal(isValidPortPluginId('good-addon'), true);
  assert.equal(authorizePluginPortTarget({ pluginId: '../escaped-lease', allowLoopback: true, localLoopback: ['sidecar'] }, 'sidecar').reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(authorizePluginPortTarget({ pluginId: 'CON', allowLoopback: true, localLoopback: ['sidecar'] }, 'sidecar').reason, 'ERR_INVALID_PLUGIN_ID');

  // 2. reconcileActiveAddons fails closed on tampered SHA-256 & approves valid renderer / mainHook SHA-256
  let fakeNow = 50000;
  let releaseDelayedProbe;
  let delayNextProbe = false;
  let nextEphemeralPort = 45123;
  const allocator = createLoopbackPortAllocator({
    hostDataDir: tmpDir,
    pluginsRootDir: pluginsRoot,
    namedLoopbackTargets: { sidecar: 45123 },
    rotateCooldownMs: 2000,
    nowFn: () => fakeNow,
    probePortFn: async (port) => {
      if (delayNextProbe) {
        delayNextProbe = false;
        await new Promise((resolve) => {
          releaseDelayedProbe = resolve;
        });
      }
      if (port > 0) return { ok: true, port };
      nextEphemeralPort += 1;
      return { ok: true, port: nextEphemeralPort };
    },
  });

  const policy = {
    schemaVersion: 2,
    approved: {
      'good-addon': { trustLevel: 'trusted', rendererMode: 'bundle', rendererBundleSha256: goodBundleSha },
      'main-addon': { trustLevel: 'trusted', mainHookBundleSha256: mainBundleSha },
    },
  };
  const addons = [
    {
      pluginId: 'good-addon',
      resolvedEntries: { pluginRootDir: pluginDir, rendererBundleRoot: pluginBundleRoot },
      manifest: {
        schemaVersion: 4,
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererBundle: goodBundleSpec },
        permissions: { net: { localLoopback: ['sidecar'] } },
      },
    },
    {
      pluginId: 'main-addon',
      resolvedEntries: { mainHookScript: mainHookPath, pluginDir: mainPluginDir },
      manifest: { schemaVersion: 4, trustLevel: 'trusted', permissions: { net: { localLoopback: ['sidecar'] } } },
    },
  ];
  const recOk = await allocator.reconcileActiveAddons(addons, policy, { strictTrustPolicy: true });
  assert.equal(recOk.ok, true);
  assert.equal(recOk.leaseCount, 2);

  // Tamper good-addon renderer script on disk -> must be revoked on next reconcile
  fs.writeFileSync(rendererPath, 'console.log("TAMPERED");\n', 'utf8');
  const recTampered = await allocator.reconcileActiveAddons(addons, policy, { strictTrustPolicy: true });
  assert.equal(recTampered.ok, true);
  assert.equal(recTampered.leaseCount, 1);

  // 3. Release + immediate re-allocate is rate-limited inside rotateCooldownMs
  const mainBinding = { pluginId: 'main-addon', allowLoopback: true, localLoopback: ['sidecar'] };
  const relRes = await allocator.releaseForPlugin(mainBinding, 'sidecar');
  assert.equal(relRes.ok, true);
  assert.equal(relRes.released, true);
  const reAllocEarly = await allocator.allocateForPlugin(mainBinding, 'sidecar');
  assert.equal(reAllocEarly.ok, false);
  assert.equal(reAllocEarly.reason, 'ERR_PORT_ROTATE_RATE_LIMITED');

  fakeNow += 3000;
  delayNextProbe = true;
  const inFlightAlloc = allocator.allocateForPlugin(mainBinding, 'sidecar');
  await new Promise((r) => setTimeout(r, 20));
  const disposePromise = allocator.dispose();
  releaseDelayedProbe();
  const [resInFlight] = await Promise.all([inFlightAlloc, disposePromise]);
  assert.equal(resInFlight.ok, false);
  assert.equal(resInFlight.reason, 'ERR_PORT_ALLOCATOR_DISPOSED');
  assert.equal(allocator.getStatus().leaseCount, 0);
  assert.equal(fs.existsSync(path.join(tmpDir, 'port-leases', 'main-addon.json')), false);
}));

test('TC-V392-07 (REMOTE-WORLD998-SHIM): bootRemoteWebHost port routing, externalDynamic block, World 998 proto immunity, & 120/150/180B thin shim < 4096B', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0083', async (t) => {
  // 1. Real bootRemoteWebHost() End-to-End resolves ctx.net.resolvePort() & listPorts() through swappable bridge port
  const fakeWin = {
    location: { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  const fakeDoc = makeFakeRemoteDoc(fakeWin);
  fakeWin.document = fakeDoc;

  const kernel = createRendererKernel();
  const observed = {};
  let netPortResolvedInAddon = null;
  let netPortsListedInAddon = null;
  let capturedCtx = null;
  const remoteHandle = await bootRemoteWebHost({
    doc: fakeDoc,
    win: fakeWin,
    kernel,
    mountDrawer: false,
    profile: {
      id: 'remote-v392-test',
      remoteProfileId: 'remote-v392-test',
      patchMarker: 'REMOTE_V392',
      allowedOrigins: ['https://antigravity.google.com'],
      supportedCapabilities: ['renderer', 'net'],
      hostVersion: '3.9.2',
      drawersDefaultClosed: true,
    },
    remoteTransport: {
      isConnected: () => true,
      getStatus: () => ({ connected: true, configured: true, activePlugins: ['remote-port-e2e'] }),
      resolveNetPort: async (pid, target) => ({
        ok: true,
        pluginId: pid,
        target,
        host: '127.0.0.1',
        port: 49201,
        origin: 'http://127.0.0.1:49201',
        reason: null,
      }),
      listNetPorts: async (pid) => ({
        ok: true,
        ports: [{ ok: true, pluginId: pid, target: 'sidecar', host: '127.0.0.1', port: 49201, origin: 'http://127.0.0.1:49201', reason: null }],
        reason: null,
      }),
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'remote-port-e2e',
          displayName: 'Remote Port E2E',
          version: '1.0.0',
          apiVersion: 3,
          sourceSchemaVersion: 4,
          trustLevel: 'trusted',
          permissions: {
            net: { httpsHosts: [], localLoopback: ['sidecar'], externalDynamic: false },
          },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', function (module) {
            module.exports = async function activate(ctx) {
              capturedCtx = ctx;
              netPortResolvedInAddon = await ctx.net.resolvePort('sidecar');
              netPortsListedInAddon = await ctx.net.listPorts();
            };
          });
        },
      },
    ],
  });
  assert.equal(remoteHandle.ok, true, `bootRemoteWebHost failed: ${JSON.stringify(remoteHandle)}`);
  t.after(() => remoteHandle.controller.dispose());
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(netPortResolvedInAddon && netPortResolvedInAddon.ok, true);
  assert.equal(netPortResolvedInAddon && netPortResolvedInAddon.port, 49201);
  assert.equal(netPortsListedInAddon && netPortsListedInAddon.ok, true);
  assert.equal(netPortsListedInAddon && netPortsListedInAddon.ports[0].port, 49201);

  // Disposing controller cleanly flips swappable bridge port to ERR_REMOTE_HOST_DISPOSED
  remoteHandle.controller.dispose();
  // Verify standalone remote-host-bridge enforces externalDynamic guard too
  const bridge = createRemoteHostBridge({
    remoteTransport: {
      isConnected: () => true,
      resolveNetPort: async (pid, target) => ({ ok: true, pluginId: pid, target, port: 49201, origin: 'http://127.0.0.1:49201' }),
      listNetPorts: async (pid) => ({ ok: true, ports: [{ ok: true, pluginId: pid, target: 'sidecar', port: 49201 }], reason: null }),
    },
  });
  bridge.bindNetPlugin('trusted-remote', { allowLoopback: true, localLoopback: ['sidecar'], externalDynamic: false });
  bridge.bindNetPlugin('ext-dynamic', { allowLoopback: true, localLoopback: ['sidecar'], externalDynamic: true });
  assert.equal((await bridge.port.resolveNetPort('trusted-remote', 'sidecar')).port, 49201);
  assert.equal((await bridge.port.listNetPorts('trusted-remote')).ports.length, 1);
  assert.equal((await bridge.port.resolveNetPort('ext-dynamic', 'sidecar')).reason, 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN');
  assert.equal((await bridge.port.listNetPorts('ext-dynamic')).reason, 'ERR_REMOTE_BRIDGE_DELEGATION_FORBIDDEN');
  assert.equal(Boolean(capturedCtx), true);

  // 2. World 998 Object.prototype.then & Object.prototype.forceRotate tampering immunity
  Object.defineProperty(Object.prototype, 'then', {
    configurable: true,
    get() {
      throw new Error('WORLD998_THEN_HIJACK');
    },
  });
  Object.defineProperty(Object.prototype, 'forceRotate', {
    configurable: true,
    value: true,
  });
  try {
    let seenForceRotate = null;
    const ctx = createAddonContextV3({
      pluginMeta: {
        pluginId: 'w998-net',
        displayName: 'W998 Net',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['net'],
        permissions: { net: { localLoopback: ['sidecar'] } },
      },
      surface: 'desktop',
      storageV3: { createPluginStorage: () => ({ get: () => null, set() {}, remove() {}, clear() {} }) },
      themeAndI18n: { createThemeHandle: () => ({}), createI18nHandle: () => ({}) },
      assertActive() {},
      addDisposer() {},
      disposeSelf() {},
      runSafe: (fn) => fn(),
      addManagedListener() {},
      hostBridge: {
        docGenId: 1,
        profileId: 'antigravity',
        netFetch: () => Promise.resolve(Object.assign(Object.create(null), { ok: true, status: 200, bodyText: '' })),
        resolveNetPort: (pid, target) =>
          Promise.resolve(Object.assign(Object.create(null), { ok: true, pluginId: pid, target, port: 47001 })),
        allocateNetPort: (pid, target, opts) => {
          seenForceRotate = opts.forceRotate;
          return Promise.resolve(Object.assign(Object.create(null), { ok: true, pluginId: pid, target, port: 47002 }));
        },
        releaseNetPort: (_pid, target) =>
          Promise.resolve(Object.assign(Object.create(null), { ok: true, target, released: true })),
        listNetPorts: () =>
          Promise.resolve(
            Object.assign(Object.create(null), {
              ok: true,
              ports: [Object.assign(Object.create(null), { ok: true, target: 'sidecar', port: 47002 })],
              reason: null,
            })
          ),
      },
      doc: fakeDoc,
      win: fakeWin,
    });
    const r = await ctx.net.resolvePort('sidecar');
    const a = await ctx.net.allocatePort('sidecar');
    const rel = await ctx.net.releasePort('sidecar');
    const l = await ctx.net.listPorts();
    assert.equal(r.port, 47001);
    assert.equal(a.port, 47002);
    assert.equal(seenForceRotate, false);
    assert.equal(rel.released, true);
    assert.equal(l.ports[0].port, 47002);
    observed.world998Ok = true;
  } finally {
    delete Object.prototype.then;
    delete Object.prototype.forceRotate;
  }
  assert.equal(observed.world998Ok, true);

  // 3. 120 / 150 / 180-char OS-native HOST_DATA_DIR thin shims strictly < 4096B & default sibling path derivation works
  const nativePrefix =
    process.platform === 'win32'
      ? 'C:\\Users\\runneradmin\\AppData\\Local\\Temp\\'
      : '/home/runner/work/extenra/extenra/tmp/';
  for (const len of [120, 150, 180]) {
    const longBase = nativePrefix + 'z'.repeat(Math.max(8, len - nativePrefix.length));
    const shim = buildHostLoaderScriptSource(
      {
        LOADER_SCRIPT_PATH: path.join(longBase, 'addon-host-loader.js'),
        ADDONS_DIR: path.join(longBase, 'addons.d'),
        PLUGINS_ROOT_DIR: path.join(longBase, 'plugins'),
        CONFIG_JSON_PATH: path.join(longBase, 'config.json'),
        TRUST_POLICY_PATH: path.join(longBase, 'trust-policy.json'),
        REMOTE_PREFS_PATH: path.join(longBase, 'remote-preferences.json'),
        REMOTE_DIST_DIR: path.join(longBase, 'remote-dist'),
      },
      ANTIGRAVITY_HOST_PROFILE,
      { hostVersion: '3.9.2', buildSha8: 'abcd1234', runtimeEntryDir: path.join(longBase, 'runtime', 'abcd1234') }
    );
    assert.equal(Buffer.byteLength(shim, 'utf8') < 4096, true, `len=${len} shim was ${Buffer.byteLength(shim, 'utf8')}B`);
  }

  // Evaluate shim WITHOUT addonsDir / trustPolicyPath serialized and confirm createHostRuntimeController derives defaults
  const tmpData = makeTmp('extenra-v392-shim-');
  t.after(() => fs.rmSync(tmpData, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmpData, 'addons.d'), { recursive: true });
  const shimSrc = buildHostLoaderScriptSource(
    {
      LOADER_SCRIPT_PATH: path.join(tmpData, 'addon-host-loader.js'),
      ADDONS_DIR: path.join(tmpData, 'addons.d'),
      PLUGINS_ROOT_DIR: path.join(tmpData, 'plugins'),
      CONFIG_JSON_PATH: path.join(tmpData, 'config.json'),
      TRUST_POLICY_PATH: path.join(tmpData, 'trust-policy.json'),
    },
    ANTIGRAVITY_HOST_PROFILE,
    { hostVersion: '3.9.2', buildSha8: 'abcd1234', runtimeEntryDir: path.join(tmpData, 'runtime', 'abcd1234') }
  );
  const hostCfg = extractHostCfgFromShimAst(shimSrc, tmpData);
  assert.equal(hostCfg.addonsDir, undefined);
  assert.equal(hostCfg.trustPolicyPath, undefined);
  assert.match(shimSrc, /createHostRuntimeController:d=>R\.createHostRuntimeController\(H,d\)/);
  const ctrl = createHostRuntimeController(hostCfg, {
    electron: { app: { isReady: () => false, on() {} }, session: {}, ipcMain: { handle() {} } },
    disableUpdateScheduler: true,
  });
  assert.equal(ctrl.getPortAllocatorStatus().allocationsFile, path.join(tmpData, 'port-allocations.json'));
}));

test('TC-V392-08 (SDK-AST-DOCS): ag-addon AST+fallback parity, index.d.ts initialPortAllocations, & SECURITY* 3.9.x parity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0084', () => {
  const parityVectors = [
    'document.createElement`scr${"ipt"}`',
    '(0, document.createElement)`script`',
    'document.createElementNS`script`',
    'el.setAttributeNS`onclick`',
    'document.createElement.bind(document).bind(document)("script")',
    'document.createElement.bind(document).apply(document, ["script"])',
    'document.createElement.bind(document).call(document, "script")',
    'Function.prototype.call.bind(document.createElement)(document, "script")',
    'Function.prototype.apply.bind(document.createElement)(document, ["script"])',
    'globalThis["Reflect"]["get"](globalThis, "eval")',
    'const { get: rg } = Reflect; rg(globalThis, "eval")',
    'const { ["defineProperty"]: rdp } = globalThis["Reflect"];',
    'Object.getOwnPropertyDescriptor(Element.prototype, "inner"+"HTML").set.call(el, "x")',
    'Reflect.defineProperty(el, "on"+"click", {})',
    'const k = "ev"+"al"; globalThis[k]("1")',
    'globalThis[["ev","al"].join("")]("1")',
    'globalThis[String.fromCharCode(101,118,97,108)]("1")',
  ];
  for (const code of parityVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
  }

  const benignVectors = [
    'const tag = "div"; document.createElement(tag);',
    'document.createElement`di${"v"}`',
    'const name = ["da","ta"].join("-"); el.setAttribute(name, "1");',
    'const r = 10 / 2;',
  ];
  for (const code of benignVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }

  const dts = fs.readFileSync(path.resolve(__dirname, '../../packages/sdk/index.d.ts'), 'utf8');
  assert.match(dts, /initialPortAllocations\?:/);

  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf8'));
  const [maj, min] = String(pkg.version || '').split('.');
  const activeLineEsc = `${maj}\\.${min}`;
  const prevMaj = Number(maj) - 1;
  const unsupportedFloorEsc = prevMaj >= 1 ? `(?:${activeLineEsc}|${maj}\\.0|${prevMaj}\\.0)` : activeLineEsc;
  const secEn = fs.readFileSync(path.resolve(__dirname, '../../SECURITY.md'), 'utf8');
  const secKo = fs.readFileSync(path.resolve(__dirname, '../../SECURITY.ko.md'), 'utf8');
  assert.match(secEn, new RegExp(`\\|\\s*\`(?:${activeLineEsc}|${maj})\\.x\`(?:\\s*\\(\`v${pkg.version.replace(/\./g, '\\.')}\`\\))?\\s*\\|\\s*(?:Yes|End of Life \\(critical security fixes only\\))\\s*\\|`));
  assert.match(secEn, new RegExp(`\\|\\s*\`< ${unsupportedFloorEsc}\\.0\`\\s*\\|\\s*No\\s*\\|`));
  assert.match(secKo, new RegExp(`\\|\\s*\`(?:${activeLineEsc}|${maj})\\.x\`(?:\\s*\\(\`v${pkg.version.replace(/\./g, '\\.')}\`\\))?\\s*\\|\\s*(?:지원|지원 종료 \\(치명적 보안 결함만 예외 수정\\))\\s*\\|`));
  assert.match(secKo, new RegExp(`\\|\\s*\`< ${unsupportedFloorEsc}\\.0\`\\s*\\|\\s*미지원\\s*\\|`));
}));

test('TC-V392-09 (ALLOC-AND-LOCK-BOUNDARIES): port allocator persistence rollback, post-dispose/exhausted guards, mainHook tamper, & fs-lock non-file rejection', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0085', async (t) => {
  let nextPort = 46100;
  const okProbeFn = async (port) => ({ ok: true, port: port > 0 ? port : ++nextPort });

  // 1. Regular file at port-leases triggers ERR_PORT_LEASE_NON_REGULAR_OR_SYMLINK and rolls back in-memory state
  const badLeasesDir = makeTmp('extenra-v392-badleases-');
  t.after(() => fs.rmSync(badLeasesDir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(badLeasesDir, 'port-leases'), 'not-a-directory', 'utf8');
  const allocFile = createLoopbackPortAllocator({
    hostDataDir: badLeasesDir,
    probePortFn: okProbeFn,
  });
  const validBinding = { pluginId: 'valid-addon', allowLoopback: true, localLoopback: ['sidecar'] };
  const fileRes = await allocFile.allocateForPlugin(validBinding, 'sidecar');
  assert.equal(fileRes.ok, false);
  assert.equal(fileRes.reason, 'ERR_PORT_LEASE_NON_REGULAR_OR_SYMLINK');
  assert.equal(allocFile.getStatus().leaseCount, 0);

  // 2. Junction ancestor above hostDataDir triggers ERR_PORT_ALLOC_NON_REGULAR_OR_SYMLINK
  const juncRoot = makeTmp('extenra-v392-junc-');
  t.after(() => fs.rmSync(juncRoot, { recursive: true, force: true }));
  const realTarget = path.join(juncRoot, 'real-data');
  const linkData = path.join(juncRoot, 'link-data');
  fs.mkdirSync(realTarget, { recursive: true });
  fs.symlinkSync(realTarget, linkData, LINK_DIR_TYPE);
  const allocJunc = createLoopbackPortAllocator({
    hostDataDir: linkData,
    probePortFn: okProbeFn,
  });
  const juncRes = await allocJunc.allocateForPlugin(validBinding, 'sidecar');
  assert.equal(juncRes.ok, false);
  assert.equal(juncRes.reason, 'ERR_PORT_ALLOC_NON_REGULAR_OR_SYMLINK');

  // 3. Exhausted probePortFn returns failure without corrupting leases
  const normalDir = makeTmp('extenra-v392-alloc-norm-');
  t.after(() => fs.rmSync(normalDir, { recursive: true, force: true }));
  const exhaustedAlloc = createLoopbackPortAllocator({
    hostDataDir: normalDir,
    probePortFn: async () => ({ ok: false }),
  });
  const exhaustedRes = await exhaustedAlloc.allocateForPlugin(validBinding, 'sidecar');
  assert.equal(exhaustedRes.ok, false);

  // 4. resolveForPlugin (invalid target + unallocated fresh target), listForPlugin validation, and post-dispose guards
  const okAlloc = createLoopbackPortAllocator({
    hostDataDir: normalDir,
    probePortFn: okProbeFn,
  });
  const invalidResolve = await okAlloc.resolveForPlugin(validBinding, 'undeclared-target');
  assert.equal(invalidResolve.ok, false);
  assert.equal(invalidResolve.reason, 'ERR_PORT_TARGET_NOT_DECLARED');

  const freshResolve = await okAlloc.resolveForPlugin(validBinding, 'sidecar', { includeToken: true });
  assert.equal(freshResolve.ok, true);
  assert.ok(freshResolve.leaseToken);

  assert.equal(okAlloc.listForPlugin({ pluginId: '../bad', allowLoopback: true }).reason, 'ERR_INVALID_PLUGIN_ID');
  assert.equal(okAlloc.listForPlugin({ pluginId: 'bad plugin!', allowLoopback: true }).reason, 'ERR_INVALID_PLUGIN_ID');
  const listOk = okAlloc.listForPlugin({ pluginId: 'valid-addon', allowLoopback: true });
  assert.equal(listOk.ok, true);
  assert.equal(listOk.ports.length, 1);

  await okAlloc.dispose();
  assert.equal((await okAlloc.allocateForPlugin(validBinding, 'sidecar')).reason, 'ERR_PORT_ALLOCATOR_DISPOSED');
  assert.equal((await okAlloc.resolveForPlugin(validBinding, 'sidecar')).reason, 'ERR_PORT_ALLOCATOR_DISPOSED');
  const postDisposeRelease = await okAlloc.releaseForPlugin(validBinding, 'sidecar');
  assert.equal(postDisposeRelease.ok, false);
  assert.equal(postDisposeRelease.reason, 'ERR_PORT_ALLOCATOR_DISPOSED');

  // 5. reconcileActiveAddons: missing entries, mainHook tamper, and symlinked pluginDir
  const pluginsRoot = path.join(normalDir, 'plugins');
  const hookDir = path.join(pluginsRoot, 'hook-addon');
  fs.mkdirSync(hookDir, { recursive: true });
  const hookFile = path.join(hookDir, 'main-hook.js');
  fs.writeFileSync(hookFile, 'exports.onInit = () => {};\n', 'utf8');
  const { snapshotPluginBundleInMemory } = require('../../src/runtime/main/trust-verifier');
  const origSnap = snapshotPluginBundleInMemory(hookDir);

  const linkPluginDir = path.join(pluginsRoot, 'symlink-hook-addon');
  fs.symlinkSync(hookDir, linkPluginDir, LINK_DIR_TYPE);

  const recAlloc = createLoopbackPortAllocator({
    hostDataDir: normalDir,
    pluginsRootDir: pluginsRoot,
    probePortFn: okProbeFn,
  });
  await recAlloc.allocateForPlugin({ pluginId: 'no-entry-addon', allowLoopback: true, localLoopback: ['sidecar'] }, 'sidecar');
  await recAlloc.allocateForPlugin({ pluginId: 'hook-addon', allowLoopback: true, localLoopback: ['sidecar'] }, 'sidecar');
  await recAlloc.allocateForPlugin({ pluginId: 'symlink-hook-addon', allowLoopback: true, localLoopback: ['sidecar'] }, 'sidecar');

  // Tamper main-hook.js after computing expected hash
  fs.writeFileSync(hookFile, 'exports.onInit = () => { /* tampered */ };\n', 'utf8');

  const recRes = await recAlloc.reconcileActiveAddons(
    [
      {
        pluginId: 'no-entry-addon',
        manifest: { pluginId: 'no-entry-addon', trustLevel: 'trusted', capabilities: ['net'] },
        resolvedEntries: {},
      },
      {
        pluginId: 'hook-addon',
        manifest: {
          pluginId: 'hook-addon',
          trustLevel: 'trusted',
          capabilities: ['mainHook', 'net'],
          integrity: { mainHookBundleSha256: origSnap.bundleSha256 },
        },
        resolvedEntries: { mainHookScript: hookFile, pluginDir: hookDir },
      },
      {
        pluginId: 'symlink-hook-addon',
        manifest: {
          pluginId: 'symlink-hook-addon',
          trustLevel: 'trusted',
          capabilities: ['mainHook', 'net'],
          integrity: { mainHookBundleSha256: origSnap.bundleSha256 },
        },
        resolvedEntries: { mainHookScript: path.join(linkPluginDir, 'main-hook.js'), pluginDir: linkPluginDir },
      },
    ],
    {
      strictTrustPolicy: true,
      approved: {
        'no-entry-addon': { rendererSha256: '0'.repeat(64) },
        'hook-addon': { mainHookBundleSha256: origSnap.bundleSha256 },
        'symlink-hook-addon': { mainHookBundleSha256: origSnap.bundleSha256 },
      },
    },
    { strictTrustPolicy: true }
  );
  assert.equal(recRes.ok, true);
  assert.equal(recRes.leaseCount, 0);

  // 6. fs-lock-atomic non-file target rejection on writeAtomicSync & mismatched release path
  const lockDirTarget = path.join(normalDir, 'existing-dir');
  fs.mkdirSync(lockDirTarget, { recursive: true });
  assert.throws(() => writeAtomicSync(lockDirTarget, 'data'), /ERR_ATOMIC_WRITE_SYMLINK_REJECTED/);
  const lockPath = path.join(normalDir, 'unit.lock');
  const lockRes = acquireExclusiveLockDetailed(lockPath);
  assert.equal(lockRes.ok, true);
  releaseExclusiveLock(path.join(normalDir, 'wrong.lock'), lockRes.token); // should ignore wrong lockPath
  releaseExclusiveLock(lockPath, lockRes.token);
  fs.mkdirSync(lockPath, { recursive: true });
  const dirLockRes = acquireExclusiveLockDetailed(lockPath);
  assert.equal(dirLockRes.ok, false);
}));

test('TC-V392-10 (SDK-REFLECT-CONSTRUCT): Reflect.construct/has, optional chaining, multi-declarator folding, & chained eval meta-calls', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0086', () => {
  const dangerousVectors = [
    'Reflect.construct(Function, ["return 1"])',
    'Reflect["construct"](constructor, ["return 1"])',
    'Function.prototype.call.bind(eval)(null, "1+1")',
    'Function.prototype.apply.bind(eval)(null, ["1+1"])',
    'eval.apply(null, ["1+1"])',
    'eval.call(null, "1+1")',
    'const unusedObj = { nested: (1 + 2) }, dynKey = "ev" + "al"; globalThis[dynKey]("1")',
    'document?.createElement("script")',
  ];
  for (const code of dangerousVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
  }

  const benignVectors = [
    'const hasA = Reflect.has({ a: 1 }, "a");',
    'const item = arr[0 + 1];',
    'const el = getDoc().createTextNode("ok");',
    'const a = { k: [1, 2] }, safeTag = "span"; document.createElement(safeTag);',
  ];
  for (const code of benignVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }
}));

test('TC-V392-11 (SDK-ASSIGN-REFLECT-CHAIN): assignment folding, Reflect assignment destructuring, & Reflect.apply chaining parity', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0087', () => {
  const dangerousVectors = [
    'let k = "div"; k = "ev" + "al"; globalThis[k]("1");',
    'let k; k = "innerHTML"; el[k] = x;',
    'let rg; ({ get: rg } = Reflect); rg(globalThis, "eval");',
    'function f({ apply } = Reflect) { apply(eval, null, ["1"]); }',
    'const { a: { apply } } = { a: Reflect };',
    '({ a: { get: rg } } = { a: Reflect });',
    'const { a: { get: rg } } = Reflect; rg(globalThis, "eval");',
    'Reflect.apply(Reflect.apply, document.createElement, [document, ["script"]]);',
    'Reflect.apply(Function.prototype.call, document.createElement, [document, "script"]);',
    'Reflect.apply(Reflect.apply, (0), [document.createElement, document, ["script"]]);',
    'Reflect.apply(document.createElement, document, (["script"]));',
  ];
  for (const code of dangerousVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
  }

  const benignVectors = [
    'let s = "div"; s = obj.prop; const x = 1;',
    'const { nested: { a } } = otherObj;',
    'Reflect.apply((1 + 2), null, []);',
  ];
  for (const code of benignVectors) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }

  assert.equal(acquireExclusiveLockDetailed('').ok, false);
  assert.throws(() => writeAtomicSync('CON', 'x'), /ERR_ATOMIC_WRITE_UNSAFE_PATH/);
}));

test('TC-V392-12 (STAT-DISPOSED-FREEZE-AST): fail-closed stat errors, disposed/missing remote netBridge, freezePortResult edges, & AST/fallback boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0088', async (t) => {
  const tmpDir = makeTmp('extenra-v392-edge12-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const eaccesFs = {
    lstatSync() {
      const e = new Error('EACCES');
      e.code = 'EACCES';
      throw e;
    },
    realpathSync: fs.realpathSync,
    readFileSync: fs.readFileSync,
    mkdirSync: fs.mkdirSync,
    writeFileSync: fs.writeFileSync,
    renameSync: fs.renameSync,
    unlinkSync: fs.unlinkSync,
  };

  // 1. settings-bridge.js: stat error fails closed with transient EACCES classification
  const sbReadErr = readSettingsFileSnapshot(tmpDir, { fileName: 'cfg.json', maxBytes: 4096 }, { fsImpl: eaccesFs });
  assert.equal(sbReadErr.status, 'error');
  assert.equal(sbReadErr.reason, 'ERR_SETTINGS_STAT_FAILED');
  assert.equal(sbReadErr.transient, true);
  const sbWriteErr = writeSettingsFileSnapshot(tmpDir, { fileName: 'cfg.json', maxBytes: 4096 }, '{"a":1}', { fsImpl: eaccesFs });
  assert.equal(sbWriteErr.ok, false);
  assert.equal(sbWriteErr.reason, 'ERR_SETTINGS_STAT_FAILED');

  // 2. config-bridge.js: lstat EACCES & unsafe backupDir fail closed
  const cfgPath = path.join(tmpDir, 'app.json');
  fs.writeFileSync(cfgPath, '{"a":1}', 'utf8');
  const cfgStatFail = createConfigBridge({
    configScopes: {
      'test:stat': { kind: 'file', access: 'rw', path: cfgPath, maxBytes: 4096 },
      'test:badbak': { kind: 'file', access: 'rw', path: cfgPath, backupDir: '\\\\127.0.0.1\\share\\bak', maxBytes: 4096 },
    },
    fsImpl: eaccesFs,
  });
  const cfgBinding = {
    pluginId: 'cfg-stat',
    scopes: [
      { scopeId: 'test:stat', access: 'rw' },
      { scopeId: 'test:badbak', access: 'rw' },
    ],
  };
  assert.equal(cfgStatFail.readScopeForPlugin('cfg-stat', cfgBinding, 'test:stat').reason, 'ERR_CONFIG_STAT_FAILED');
  assert.equal(cfgStatFail.writeScopeForPlugin('cfg-stat', cfgBinding, 'test:badbak', '{"a":2}').reason, 'ERR_CONFIG_UNSAFE_PATH');

  // 3. remote-bootstrap.js: missing transport methods & disposed bridge fail closed for resolveNetPort/listNetPorts
  const fakeWin = {
    location: { origin: 'https://antigravity.google.com', href: 'https://antigravity.google.com/' },
    addEventListener() {},
    removeEventListener() {},
    setTimeout,
    clearTimeout,
  };
  const fakeDoc = makeFakeRemoteDoc(fakeWin);
  fakeWin.document = fakeDoc;
  let unavailCtx = null;
  let capturedSwappableBridge = null;
  const rawKernel = createRendererKernel();
  const kernel = {
    ...rawKernel,
    boot(bootOpts) {
      if (bootOpts && bootOpts.hostBridge) {
        capturedSwappableBridge = bootOpts.hostBridge;
      }
      return rawKernel.boot(bootOpts);
    },
  };
  const bootUnavail = await bootRemoteWebHost({
    doc: fakeDoc,
    win: fakeWin,
    kernel,
    mountDrawer: false,
    profile: {
      id: 'remote-v392-unavail',
      remoteProfileId: 'remote-v392-unavail',
      patchMarker: 'REMOTE_V392_U',
      allowedOrigins: ['https://antigravity.google.com'],
      supportedCapabilities: ['renderer', 'net'],
      hostVersion: '3.9.2',
      drawersDefaultClosed: true,
    },
    remoteTransport: {
      isConnected: () => true,
      getStatus: () => ({ connected: true, configured: true, activePlugins: ['remote-unavail'] }),
    },
    packedAddons: [
      {
        pluginMeta: {
          schemaVersion: 4,
          pluginId: 'remote-unavail',
          displayName: 'Remote Unavail',
          version: '1.0.0',
          apiVersion: 3,
          sourceSchemaVersion: 4,
          trustLevel: 'trusted',
          permissions: { net: { httpsHosts: [], localLoopback: ['sidecar'], externalDynamic: false } },
        },
        entryKey: 'index.js',
        registerModules(defineJs) {
          defineJs('index.js', function (module) {
            module.exports = function activate(ctx) {
              unavailCtx = ctx;
            };
          });
        },
      },
    ],
  });
  assert.equal(bootUnavail.ok, true);
  await new Promise((r) => setTimeout(r, 25));
  assert.equal((await unavailCtx.net.resolvePort('sidecar')).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
  assert.equal((await unavailCtx.net.listPorts()).reason, 'ERR_REMOTE_HOST_NOT_CONNECTED');
  bootUnavail.controller.dispose();
  assert.throws(() => unavailCtx.net.resolvePort('sidecar'), /ERR_PLUGIN_HANDLE_DISPOSED/);
  assert.equal((await capturedSwappableBridge.resolveNetPort('remote-unavail', 'sidecar')).reason, 'ERR_REMOTE_HOST_DISPOSED');
  assert.equal((await capturedSwappableBridge.listNetPorts('remote-unavail')).reason, 'ERR_REMOTE_HOST_DISPOSED');

  // 4. context-v3.js: freezePortResult handles null result & null entries in ports[]
  const ctxEdge = createAddonContextV3({
    pluginMeta: {
      pluginId: 'edge-freeze',
      displayName: 'Edge Freeze',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['net'],
      permissions: { net: { localLoopback: ['sidecar'] } },
    },
    surface: 'desktop',
    storageV3: { createPluginStorage: () => ({ get: () => null, set() {}, remove() {}, clear() {} }) },
    themeAndI18n: { createThemeHandle: () => ({}), createI18nHandle: () => ({}) },
    assertActive() {},
    addDisposer() {},
    disposeSelf() {},
    runSafe: (fn) => fn(),
    addManagedListener() {},
    hostBridge: {
      docGenId: 1,
      profileId: 'antigravity',
      netFetch: () => Promise.resolve({ ok: true, status: 200, bodyText: '' }),
      resolveNetPort: () => Promise.resolve(null),
      listNetPorts: () => Promise.resolve({ ok: true, ports: [null, { ok: true, target: 'sidecar', port: 48100 }], reason: null }),
    },
    doc: fakeDoc,
    win: fakeWin,
  });
  const nullPortRes = await ctxEdge.net.resolvePort('sidecar');
  assert.equal(nullPortRes.ok, false);
  assert.equal(nullPortRes.reason, 'ERR_PORT_LEASE_UNAVAILABLE');
  assert.equal(Object.hasOwn(nullPortRes, 'then'), true);
  assert.equal(nullPortRes.then, undefined);
  const mixedListRes = await ctxEdge.net.listPorts();
  assert.equal(mixedListRes.ok, true);
  assert.equal(mixedListRes.ports[0], null);
  assert.equal(Object.isFrozen(mixedListRes.ports[1]), true);

  // 5. packages/sdk/bin/ag-addon.js: block-closing const folding (valid JS scope), nested Reflect destructuring, & non-document CallExpression.write
  const noSemiDangerous = 'function f() { const k = "ev" + "al"\n return globalThis[k]("1") }';
  assert.equal(scanUnsafeSinksAst(noSemiDangerous).ok, false);
  const blockScopedVarDangerous = '{ var k = "ev" + "al" } globalThis[k]("1")';
  assert.equal(scanUnsafeSinksAst(blockScopedVarDangerous).ok, false);

  const nestedReflect = 'const { a: { get: rg } } = Reflect; rg(globalThis, "eval")';
  assert.equal(scanUnsafeSinksAst(nestedReflect).ok, false);

  const benignCallDoc = 'getDoc().write("ok")';
  assert.equal(scanUnsafeSinksAst(benignCallDoc).ok, true);
}));
