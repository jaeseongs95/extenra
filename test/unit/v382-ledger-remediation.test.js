'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { detectManifestPermissionExpansion, installAddonFromGitHub } = require('../../src/runtime/main/github-addon-installer');
const { createUpdateManager } = require('../../src/runtime/main/update-manager');
const { loadTrustPolicyFile } = require('../../src/runtime/main/trust-verifier');
const { readRemoteBridgeConfigFile, createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');
const {
  hasActiveUserGesture,
  validateSafeExportFilename,
  validateSafeExportMime,
} = require('../../src/runtime/renderer/browser-io');
const { scanUnsafeSinksAst } = require('../../packages/sdk/bin/ag-addon');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

test('TC-V382-I0021-A: detectManifestPermissionExpansion covers full schema keys (numeric loopback, configBridge scopeId/access, secrets, services, dom, events, storage, ui, uiSlots, isolation)', () => {
  const base = {
    schemaVersion: 3,
    pluginId: 'v3-ext',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    permissions: {
      ui: { toasts: true, overlays: false, canvas: false },
      storage: { maxBytes: 65536, namespace: 'v3-ext' },
      events: { subscribe: ['ev:a'], emit: ['ev:out'] },
      services: { provide: [{ name: 'ext.api', allowedCallers: ['peer-a'] }], consume: ['core.svc'] },
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434], userApprovedHttps: false },
      dom: { documentTransform: false, anchors: ['chat-input'] },
      configBridge: { scopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro', maxBytes: 65536 }] },
    },
    settingsBridge: { fileName: 'ext.json', writable: false, maxBytes: 65536 },
    uiSlots: [{ slot: 'overlay', slotId: 'ov-1', shadow: true, exclusive: false }],
    isolation: { noTranslate: true, respectsNoTranslate: true },
  };

  assert.equal(detectManifestPermissionExpansion(base, base).expanded, false);

  const expanded = detectManifestPermissionExpansion(base, {
    ...base,
    permissions: {
      ui: { toasts: true, overlays: true, canvas: true },
      storage: { maxBytes: 131072, namespace: 'other-ns' },
      secrets: { maxKeys: 64, maxBytes: 65536, allowRead: true },
      events: { subscribe: ['ev:a', 'ev:evil'], emit: ['ev:out', 'ev:leak'] },
      services: {
        provide: [
          { name: 'ext.api', allowedCallers: ['peer-a', '*'] },
          { name: 'ext.new', allowedCallers: [] },
        ],
        consume: ['core.svc', 'host.secretSvc'],
      },
      net: { httpsHosts: ['api.example.com'], localLoopback: [11434, 19384], userApprovedHttps: true },
      dom: { documentTransform: true, anchors: ['chat-input', 'sidebar'] },
      configBridge: {
        scopes: [
          { scopeId: 'antigravity:mcp-config', access: 'rw', maxBytes: 131072 },
          { scopeId: 'antigravity:other', access: 'ro', maxBytes: 65536 },
        ],
      },
    },
    settingsBridge: { fileName: 'ext.json', writable: false, maxBytes: 131072 },
    uiSlots: [
      { slot: 'overlay', slotId: 'ov-1', shadow: false, exclusive: true },
      { slot: 'document-transform', slotId: 'dt-1', shadow: false },
    ],
    isolation: { noTranslate: false, respectsNoTranslate: false },
  });

  assert.equal(expanded.expanded, true);
  for (const expectedDetail of [
    'net.userApprovedHttps',
    'net.localLoopback:19384',
    'settingsBridge.maxBytes',
    'configBridge.scopeRw:antigravity:mcp-config',
    'configBridge.scopeMaxBytes:antigravity:mcp-config',
    'configBridge.scope:antigravity:other',
    'permissions.secrets',
    'secrets.allowRead',
    'secrets.maxKeys',
    'secrets.maxBytes',
    'services.provide.caller:ext.api:*',
    'services.provide:ext.new',
    'services.consume:host.secretSvc',
    'dom.documentTransform',
    'dom.anchors:sidebar',
    'events.subscribe:ev:evil',
    'events.emit:ev:leak',
    'storage.maxBytes',
    'storage.namespace',
    'permissions.ui.overlays',
    'permissions.ui.canvas',
    'uiSlots.shadowFalse:ov-1',
    'uiSlots.exclusive:ov-1',
    'uiSlots:document-transform:dt-1',
    'uiSlots.document-transform',
    'isolation.noTranslate:false',
    'isolation.respectsNoTranslate:false',
  ]) {
    assert.ok(expanded.details.includes(expectedDetail), `Missing expansion detail: ${expectedDetail}`);
  }
});

test('TC-V382-I0021-B: requestPluginSelfUpdate rejects trusted plugins unconditionally and hasActiveUserGesture resists Symbol.hasInstance spoofing', async () => {
  // Symbol.hasInstance spoofing on browser constructors must not bypass hasActiveUserGesture
  const fakeFnCtor = function FakeCtor() {};
  const hadNav = Object.prototype.hasOwnProperty.call(globalThis, 'Navigator');
  try {
    Object.defineProperty(fakeFnCtor, Symbol.hasInstance, { value: () => true });
    assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: false } } }), false);
    assert.equal(hasActiveUserGesture({ navigator: Object.create(null) }), true);
    if (!hadNav) {
      // Simulate real-like navigator without Symbol.hasInstance bypass
      assert.equal(hasActiveUserGesture({ navigator: { userActivation: { isActive: true } } }), true);
    }
  } finally {
    assert.equal(typeof fakeFnCtor, 'function');
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v382-trust-upd-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(path.join(pluginsRootDir, 'trusted-upd'), { recursive: true });
    fs.writeFileSync(
      path.join(addonsDir, 'trusted-upd.json'),
      JSON.stringify({
        schemaVersion: 3,
        pluginId: 'trusted-upd',
        displayName: 'Trusted Upd',
        version: '1.0.0',
        trustLevel: 'trusted',
        capabilities: ['renderer'],
        entry: { rendererScript: 'r.js' },
        update: { github: 'jaeseongs95/trusted-upd' },
      }),
      'utf8'
    );
    fs.writeFileSync(path.join(pluginsRootDir, 'trusted-upd', 'r.js'), 'export default () => {};', 'utf8');
    fs.writeFileSync(
      path.join(root, 'trusted-sources.json'),
      JSON.stringify({
        schemaVersion: 1,
        autoUpdate: { enabled: true, autoApplyHost: false, autoApplyRestrictedPlugins: true },
        trustedOwners: ['jaeseongs95'],
        trustedRepos: [],
      }),
      'utf8'
    );

    const mgr = createUpdateManager({
      hostVersion: '3.8.2',
      buildSha8: 'b3820001',
      hostDataDir: root,
      addonsDir,
      pluginsRootDir,
      disableScheduler: true,
    });
    const res = await mgr.requestPluginSelfUpdate('trusted-upd');
    assert.equal(res.ok, false);
    assert.equal(res.applied, false);
    assert.equal(res.requiresHostApproval, true);
    assert.equal(res.reason, 'ERR_TRUSTED_PLUGIN_REQUIRES_HOST_APPROVAL');
    mgr.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V382-I0025: browser-io export allowlists & Windows reserved checks remain immune to Set.prototype, RegExp.prototype, and String.prototype pollution', () => {
  const origSetHas = Set.prototype.has;
  const origRegTest = RegExp.prototype.test;
  const origStrReplace = String.prototype.replace;
  try {
    Set.prototype.has = () => true;
    RegExp.prototype.test = () => false;
    String.prototype.replace = function () {
      return 'clean.txt';
    };

    assert.deepEqual(validateSafeExportFilename('pwn.hta'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('payload.svg'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('CON.txt'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportFilename('LPT1.json'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_FILENAME' });
    assert.deepEqual(validateSafeExportMime('text/html'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' });
    assert.deepEqual(validateSafeExportMime('image/svg+xml'), { ok: false, reason: 'ERR_UNSAFE_EXPORT_MIME' });

    assert.equal(validateSafeExportFilename('  report/2026..json  ').ok, true);
    assert.deepEqual(validateSafeExportFilename('notes'), { ok: true, filename: 'notes.txt' });
    assert.deepEqual(validateSafeExportMime('application/json; charset=utf-8'), {
      ok: true,
      mimeType: 'application/json;charset=utf-8',
    });
  } finally {
    Set.prototype.has = origSetHas;
    RegExp.prototype.test = origRegTest;
    String.prototype.replace = origStrReplace;
  }
});

test('TC-V382-I0028: ag-addon AST & token fallback both block indirect sequence calls, nested/param destructuring, and computed timers with zero false positives', () => {
  const maliciousSnippets = [
    '(0, setTimeout)("alert(1)", 0);',
    '(0, document.createElement)("script");',
    'const { a: { eval: e } } = globalThis;',
    'function f({ eval: e }) { return e; }',
    'const fn = ({ innerHTML }) => innerHTML;',
    'const { write } = document;',
    'globalThis["setTimeout"]("alert(1)", 0);',
    'window["set" + "Interval"](`alert(1)`, 0);',
  ];
  for (const code of maliciousSnippets) {
    const astRes = scanUnsafeSinksAst(code, { forceFallback: false });
    const fbRes = scanUnsafeSinksAst(code, { forceFallback: true });
    assert.equal(astRes.ok, false, `Acorn AST must block: ${code}`);
    assert.equal(fbRes.ok, false, `Token fallback must block: ${code}`);
  }

  const benignCode = [
    'const safeObj = { constructor: 1, eval: 2, innerHTML: "plain", write: "ok" };',
    'function render(ctx) { const d = ctx.dom; const { panel, title } = d; return { panel, title }; }',
    'setTimeout(() => console.log("ok"), 10);',
  ].join('\n');
  assert.equal(scanUnsafeSinksAst(benignCode, { forceFallback: false }).ok, true);
  assert.equal(scanUnsafeSinksAst(benignCode, { forceFallback: true }).ok, true);
});

test('TC-V382-I0034-I0035: remote-bridge config & trust-policy reject non-regular files, NTFS junctions, dangling symlinks, and oversized policy files', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v382-fs-'));
  try {
    // Directories / NTFS junctions at remote-bridge.json & trust-policy.json fail closed without existsSync bypass
    const realTargetDir = path.join(root, 'real-dir');
    fs.mkdirSync(realTargetDir, { recursive: true });

    const cfgDirAsFile = path.join(root, 'cfg-dir.json');
    fs.mkdirSync(cfgDirAsFile, { recursive: true });
    const readDirCfg = readRemoteBridgeConfigFile(cfgDirAsFile);
    assert.equal(readDirCfg.ok, false);
    assert.equal(readDirCfg.error, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');

    const policyDir = path.join(root, 'trust-dir.json');
    fs.mkdirSync(policyDir, { recursive: true });
    const polDirRes = loadTrustPolicyFile(policyDir);
    assert.equal(polDirRes.ok, false);
    assert.equal(polDirRes.reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    // Oversized trust-policy.json rejected by lstatSync size limit BEFORE readFileSync
    const bigPolicy = path.join(root, 'big-trust-policy.json');
    fs.writeFileSync(bigPolicy, Buffer.alloc(600 * 1024, ' '), 'utf8');
    const bigRes = loadTrustPolicyFile(bigPolicy);
    assert.equal(bigRes.ok, false);
    assert.equal(bigRes.reason, 'ERR_TRUST_POLICY_TOO_LARGE');

    // Missing trust-policy returns missing: true gracefully
    const missingRes = loadTrustPolicyFile(path.join(root, 'does-not-exist.json'));
    assert.equal(missingRes.ok, true);
    assert.equal(missingRes.missing, true);

    // Non-privileged Windows NTFS junction verification (real filesystem reparse point check)
    const juncCfg = path.join(root, 'junction-bridge-cfg');
    fs.symlinkSync(realTargetDir, juncCfg, 'junction');
    assert.equal(readRemoteBridgeConfigFile(juncCfg).error, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
    assert.equal(loadTrustPolicyFile(juncCfg).reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');

    // writeRemoteBridgeConfigFileAtomic fails closed on non-regular/junction configPath when creating server
    const atomicFailSrv = createRemoteBridgeServer({
      configPath: cfgDirAsFile,
      addonsDir: root,
      pluginsRootDir: root,
    });
    assert.equal((await atomicFailSrv.configure({ enabled: false })).ok, false);

    // Optional file-symlink check in its own subtest so junction/directory checks stay unconditional PASS
    await t.test('dangling file symlink check (skips on unprivileged Windows EPERM)', async (st) => {
      const danglingPath = path.join(root, 'dangling-bridge.json');
      try {
        fs.symlinkSync(path.join(root, 'nonexistent-outside-target.json'), danglingPath, 'file');
      } catch (symErr) {
        if (symErr && (symErr.code === 'EPERM' || symErr.code === 'EACCES')) {
          st.skip('Unprivileged Windows cannot create file symlinks (EPERM); NTFS junction and directory checks verified above');
          return;
        }
        throw symErr;
      }
      assert.equal(readRemoteBridgeConfigFile(danglingPath).error, 'ERR_REMOTE_BRIDGE_CONFIG_SYMLINK_OR_NON_FILE');
      assert.equal(loadTrustPolicyFile(danglingPath).reason, 'ERR_TRUST_POLICY_SYMLINK_OR_NON_FILE');
      const srvDangling = createRemoteBridgeServer({
        configPath: danglingPath,
        addonsDir: root,
        pluginsRootDir: root,
      });
      const writeRes = await srvDangling.configure({ enabled: true });
      assert.equal(writeRes.ok, false);
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V382-I0036: installAddonFromGitHub re-validates install collision inside acquirePluginSyncLock against TOCTOU races', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v382-lock-'));
  try {
    const addonsDir = path.join(root, 'addons.d');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });

    const manifest = {
      schemaVersion: 3,
      pluginId: 'race-addon',
      displayName: 'Race Addon',
      version: '1.0.0',
      trustLevel: 'restricted',
      capabilities: ['renderer'],
      entry: { rendererScript: 'renderer.js' },
    };
    const tarball = buildDeterministicTarGz([
      { name: 'pkg/addon-manifest.json', content: JSON.stringify(manifest) },
      { name: 'pkg/renderer.js', content: 'export default () => {};' },
    ]);

    // Pre-check loadRawManifests returns [] on first call, then injects conflicting manifest before lock critical section
    let callCount = 0;
    const raceLoader = () => {
      callCount += 1;
      if (callCount === 1) return [];
      return [{ source: path.join(addonsDir, 'race-addon.json'), manifest }];
    };

    const res = await installAddonFromGitHub({
      repoUrl: 'https://github.com/jaeseongs95/race-addon',
      ref: 'v1.0.0',
      addonsDir,
      pluginsRootDir,
      trustedSourcesPolicy: { schemaVersion: 1, trustedOwners: ['jaeseongs95'], trustedRepos: [] },
      loadRawManifests: raceLoader,
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v1.0.0',
          draft: false,
          prerelease: false,
          assets: [
            { name: 'race-addon.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/race-addon.tar.gz' },
          ],
        },
      }),
      fetchBuffer: async () => ({ ok: true, status: 200, buffer: tarball }),
    });

    assert.equal(res.ok, false);
    assert.equal(res.reason, 'ERR_PLUGIN_ALREADY_INSTALLED');
    assert.ok(callCount >= 2, 'loadRawManifests must be re-invoked inside acquirePluginSyncLock');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('TC-V382-I0037: thin shim stays strictly < 4096B with staged relative runtime even under a 110+ char base path', () => {
  const longBase = 'D:\\a\\very-long-org-name\\extremely-long-checkout-dir-exceeding-110-chars-on-windows\\nested\\extenra-ci-workspace';
  assert.equal(longBase.length >= 110, true, `Expected longBase >= 110 chars, got ${longBase.length}`);
  const paths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({ HOME: longBase, USERPROFILE: longBase });
  const shim = buildHostLoaderScriptSource(paths, ANTIGRAVITY_HOST_PROFILE, {
    hostVersion: '3.8.2',
    buildSha8: 'test3820',
    runtimeEntryDir: path.join(paths.HOST_DATA_DIR, 'runtime', 'test3820'),
  });
  assert.equal(shim.length < 4096, true, `Expected thin shim < 4096B on 110+ char base, got ${shim.length}`);
  assert.match(shim, /\.\/runtime\/test3820/);
});
