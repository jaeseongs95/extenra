'use strict';

/**
 * Extenra v5.0.0 Major Breaking Cleanup & Preserved Ecosystem Boundary Regression Suite
 *
 * Covers:
 *  - TC-V500-01: AddonManifest.v3 sole contract (v1/v2 rejected fail-closed; v1/v2 schemas & normalizeManifestToV2 removed)
 *  - TC-V500-02: sanitizeNetHeaders() returns null-prototype map immune to Object.prototype pollution
 *  - TC-V500-03: settingsBridge.rejectSecrets default-deny (true) across manifest, Desktop, Remote Web, SDK test-host & permission expansion detector
 *  - TC-V500-04: Unconditional service-bus manifest permissions.services.provide enforcement
 *  - TC-V500-05: Canonical servers[name].diagnostic without legacy .error, redactErrorText retired, no hostBridge diagnostic synthesis
 *  - TC-V500-06: Standalone bundled packages/sdk/dist/acorn.cjs AST verification + fail-closed ERR_SDK_ACORN_UNAVAILABLE
 *  - TC-V500-07: Retired surfaces removed + preserved ecosystem boundaries & v3 popup-inside-modal inertness guard
 *  - TC-V500-08: SDK createTestHost v5.0.0 canonical diagnostic & port/config/update failure boundaries
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

function withInterceptedRequire(modulePath, interceptFn, runFn, { hideBundledAcornFile = false } = {}) {
  const resolved = require.resolve(modulePath);
  const sinkAnalyzerResolved = require.resolve(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'js-sink-analyzer.js'));
  const bundledAcornPath = path.resolve(REPO_ROOT, 'packages', 'sdk', 'dist', 'acorn.cjs');
  const savedCache = new Map();
  for (const key of [resolved, sinkAnalyzerResolved, bundledAcornPath]) {
    if (require.cache[key]) savedCache.set(key, require.cache[key]);
    delete require.cache[key];
  }
  const origLoad = Module._load;
  const origLstat = fs.lstatSync;
  const origResolveFilename = Module._resolveFilename;
  Module._load = function patchedLoad(request, parent, isMain) {
    const handled = interceptFn(request, parent, isMain);
    if (handled && handled.override) return handled.value;
    return origLoad.call(this, request, parent, isMain);
  };
  if (hideBundledAcornFile) {
    Reflect.set(fs, 'lstatSync', function patchedLstat(p, opts) {
      if (typeof p === 'string' && path.resolve(p).toLowerCase().includes('acorn')) {
        const err = new Error(`ENOENT: ${p}`);
        err.code = 'ENOENT';
        throw err;
      }
      return origLstat.call(this, p, opts);
    });
    Module._resolveFilename = function patchedResolve(request, parent, isMain, options) {
      if (String(request).toLowerCase().includes('acorn')) {
        const err = new Error(`Cannot find module '${request}'`);
        err.code = 'MODULE_NOT_FOUND';
        throw err;
      }
      return origResolveFilename.call(this, request, parent, isMain, options);
    };
  }
  try {
    const modExports = require(resolved);
    return runFn(modExports);
  } finally {
    Module._load = origLoad;
    Reflect.set(fs, 'lstatSync', origLstat);
    Module._resolveFilename = origResolveFilename;
    for (const key of [resolved, sinkAnalyzerResolved, bundledAcornPath]) {
      if (savedCache.has(key)) require.cache[key] = savedCache.get(key);
      else delete require.cache[key];
    }
  }
}

const manifestNormalizer = require('../../src/core/manifest-normalizer');
const { validateAddonManifest } = require('../../src/core/manifest-validator');
const { sanitizeNetHeaders } = require('../../src/core/net-policy');
const diagnosticNormalizer = require('../../src/core/diagnostic-normalizer');
const { detectManifestPermissionExpansion } = require('../../src/runtime/main/github-addon-installer');
const { writeSettingsFileSnapshot } = require('../../src/runtime/main/settings-bridge');
const configScopeActions = require('../../src/runtime/main/config-scope-actions');
const { projectStateMap } = configScopeActions;
const { createHostRuntimeController } = require('../../src/runtime/main/init-main');
const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');
const hostLoaderBuilder = require('../../src/adapters/electron/host-loader-builder');
const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');
const { registerAddon } = require('../../src/adapters/remote-web/remote-bootstrap');
const { createServiceBus } = require('../../src/runtime/renderer/service-bus');
const { createRendererKernel } = require('../../src/runtime/renderer/kernel');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ANTIGRAVITY_REMOTE_WEB_PROFILE } = require('../../src/profiles/antigravity-remote-web');
const { createTestHost } = require('../../packages/sdk/src/test-host');
const agAddon = require('../../packages/sdk/bin/ag-addon');
const buildRemote = require('../../scripts/build-remote');
const buildRuntime = require('../../scripts/build-runtime');
const srcIndex = require('../../src/index');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function makeValidV4Manifest(overrides = {}) {
  return {
    schemaVersion: 4,
    pluginId: 'v500-sample-addon',
    displayName: 'v5.0.0 Sample Addon',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    isolation: { noTranslate: true, i18nSelfManaged: true },
    ...overrides,
  };
}

test('TC-V500-01: AddonManifest.v4 is the sole contract; v1/v2/v3 rejected fail-closed and retired schemas/aliases absent', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0237', () => {
  assert.equal('normalizeManifestToV2' in manifestNormalizer, false, 'normalizeManifestToV2 legacy export must be removed');
  assert.equal(typeof manifestNormalizer.normalizeManifest, 'function');

  for (const badVer of [1, 2, 3, 0, 5, '4', null, undefined]) {
    const raw = makeValidV4Manifest({ schemaVersion: badVer });
    assert.throws(
      () => manifestNormalizer.normalizeManifest(raw),
      /ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION/,
      `normalizeManifest must reject schemaVersion=${String(badVer)}`
    );
    const val = validateAddonManifest(raw, { hostProfileId: 'antigravity-desktop', hostVersion: '6.0.0' });
    assert.equal(val.ok, false, `validateAddonManifest must reject schemaVersion=${String(badVer)}`);
    assert.equal(val.reason, 'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION');
  }

  const normalized = manifestNormalizer.normalizeManifest(makeValidV4Manifest());
  assert.equal(normalized.schemaVersion, 4);
  assert.equal(normalized.sourceSchemaVersion, 4);

  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'schemas', 'addon-manifest.v1.schema.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'schemas', 'addon-manifest.v2.schema.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'schemas', 'addon-manifest.v3.schema.json')), false);
  assert.equal(fs.existsSync(path.join(REPO_ROOT, 'schemas', 'addon-manifest.v4.schema.json')), true);
}));

test('TC-V500-02: sanitizeNetHeaders() returns a null-prototype object immune to Object.prototype pollution', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0238', () => {
  const pollutedKey = 'x-v500-proto-probe';
  let getterHits = 0;
  let setterHits = 0;
  Object.defineProperty(Object.prototype, pollutedKey, {
    configurable: true,
    get() {
      getterHits += 1;
      return 'POISONED';
    },
    set() {
      setterHits += 1;
    },
  });
  try {
    const out = sanitizeNetHeaders({
      'X-Custom-Header': 'value-1',
      [pollutedKey]: 'safe-own-value',
      Host: 'evil.example',
      Cookie: 'sid=123',
      'X-Addon-Host-Token': 'forged',
    });
    assert.equal(Object.getPrototypeOf(out), null, 'sanitizeNetHeaders must return Object.create(null)');
    assert.equal(out['X-Custom-Header'], 'value-1');
    assert.equal(out[pollutedKey], 'safe-own-value');
    assert.equal(out.Host, undefined);
    assert.equal(out.Cookie, undefined);
    assert.equal(out['X-Addon-Host-Token'], undefined);
    assert.equal(out.toString, undefined, 'null-prototype map must not inherit Object.prototype methods');
    assert.equal(getterHits, 0);
    assert.equal(setterHits, 0);

    const emptyOut = sanitizeNetHeaders(null);
    assert.equal(Object.getPrototypeOf(emptyOut), null);
    assert.deepEqual(Object.keys(emptyOut), []);
  } finally {
    delete Object.prototype[pollutedKey];
  }
}));

test('TC-V500-03: settingsBridge.rejectSecrets defaults to true across manifest, Desktop, Remote Web, SDK test-host, and update expansion detector', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0239', async () => {
  // 1. Manifest normalization default-deny
  const normDefault = manifestNormalizer.normalizeManifest(
    makeValidV4Manifest({ settingsBridge: { fileName: 'sample.json' } })
  );
  assert.equal(normDefault.settingsBridge.rejectSecrets, true);

  const normOptOut = manifestNormalizer.normalizeManifest(
    makeValidV4Manifest({ settingsBridge: { fileName: 'sample.json', rejectSecrets: false } })
  );
  assert.equal(normOptOut.settingsBridge.rejectSecrets, false);

  // 2. Desktop settings-bridge.js default-deny vs explicit opt-out
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v500-sb-'));
  try {
    const secretPayload = JSON.stringify({ apiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456' });
    const deniedDefault = writeSettingsFileSnapshot(
      tmpDir,
      { fileName: 'prefs.json', maxBytes: 4096 },
      secretPayload
    );
    assert.equal(deniedDefault.ok, false);
    assert.equal(deniedDefault.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');
    assert.equal(fs.existsSync(path.join(tmpDir, 'prefs.json')), false, 'Rejected secret write must not touch disk');

    const allowedOptOut = writeSettingsFileSnapshot(
      tmpDir,
      { fileName: 'prefs.json', maxBytes: 4096, rejectSecrets: false },
      secretPayload
    );
    assert.equal(allowedOptOut.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // 3. Remote Web bridge default-deny vs explicit opt-out
  const rwBridge = createRemoteHostBridge({
    win: {},
    profileId: 'antigravity-remote-web',
    storageNamespace: 'v500-sb-test',
  });
  rwBridge.bindSettingsPlugin('p-default', { fileName: 'a.json', maxBytes: 4096 });
  rwBridge.bindSettingsPlugin('p-optout', { fileName: 'b.json', maxBytes: 4096, rejectSecrets: false });

  const rwSecret = JSON.stringify({ openaiApiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456' });
  const rwDenied = await rwBridge.port.saveSettings('p-default', rwSecret);
  assert.equal(rwDenied.ok, false);
  assert.equal(rwDenied.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

  const rwAllowed = await rwBridge.port.saveSettings('p-optout', rwSecret);
  assert.equal(rwAllowed.ok, true);
  // Re-binding without explicit rejectSecrets preserves prior opt-out setting
  rwBridge.bindSettingsPlugin('p-optout', {});
  const rwStillAllowed = await rwBridge.port.saveSettings('p-optout', rwSecret);
  assert.equal(rwStillAllowed.ok, true);

  // 4. SDK createTestHost default-deny
  const hostDefault = createTestHost();
  const ctxDefault = await hostDefault.mountPlugin(
    makeValidV4Manifest({ pluginId: 'sdk-default', settingsBridge: { fileName: 'sdk.json' } })
  );
  const sdkDenied = await ctxDefault.settingsBridge.saveSettings({
    apiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456',
  });
  assert.equal(sdkDenied.ok, false);
  assert.equal(sdkDenied.reason, 'ERR_SETTINGS_PLAINTEXT_SECRET_FORBIDDEN');

  const ctxOptOut = await hostDefault.mountPlugin(
    makeValidV4Manifest({ pluginId: 'sdk-optout', settingsBridge: { fileName: 'sdk-optout.json', rejectSecrets: false } })
  );
  const sdkAllowed = await ctxOptOut.settingsBridge.saveSettings({
    apiKey: 'sk-proj-abcdefghijklmnopqrstuvwxyz123456',
  });
  assert.equal(sdkAllowed.ok, true);

  // 5. Update permission expansion detector flags disabling rejectSecrets (true/omitted -> false)
  const curManifest = makeValidV4Manifest({ settingsBridge: { fileName: 'cfg.json' } });
  const nextManifest = makeValidV4Manifest({ settingsBridge: { fileName: 'cfg.json', rejectSecrets: false } });
  const exp = detectManifestPermissionExpansion(curManifest, nextManifest);
  assert.equal(exp.expanded, true);
  assert.ok(
    exp.details.some((r) => String(r).includes('settingsBridge.rejectSecrets:false')),
    `Expected settingsBridge.rejectSecrets:false expansion detail, got ${JSON.stringify(exp.details)}`
  );
}));

test('TC-V500-04: service-bus unconditionally enforces manifest permissions.services.provide without v2 bypass', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0240', async () => {
  const bus = createServiceBus();

  // Omitting permissions.services.provide MUST throw ERR_SERVICE_NOT_DECLARED even for own-prefix service
  assert.throws(
    () => bus.provide({ pluginId: 'demo-addon', trustLevel: 'restricted' }, 'demo-addon.calc', { add: (a, b) => a + b }),
    /ERR_SERVICE_NOT_DECLARED:demo-addon\.calc/
  );
  assert.throws(
    () =>
      bus.provide(
        { pluginId: 'demo-addon', trustLevel: 'trusted', permissions: { services: { provide: [] } } },
        'demo-addon.calc',
        { add: (a, b) => a + b }
      ),
    /ERR_SERVICE_NOT_DECLARED:demo-addon\.calc/
  );

  // Explicitly declared service in manifest succeeds and obeys callers allowlist
  const declaredMeta = {
    pluginId: 'demo-addon',
    trustLevel: 'restricted',
    permissions: {
      services: {
        provide: [{ name: 'demo-addon.calc', allowedCallers: ['peer-addon'] }],
      },
    },
  };
  const reg = bus.provide(declaredMeta, 'demo-addon.calc', { add: (a, b) => a + b });
  assert.equal(typeof reg.dispose, 'function');
  assert.equal(bus.has('peer-addon', 'demo-addon.calc'), true);
  assert.equal(await bus.call('peer-addon', 'demo-addon.calc', 'add', 2, 3), 5);
  assert.equal(bus.has('stranger-addon', 'demo-addon.calc'), false);
  assert.throws(() => bus.call('stranger-addon', 'demo-addon.calc', 'add', 2, 3), /ERR_SERVICE_CALLER_FORBIDDEN/);
  reg.dispose();
}));

test('TC-V500-05: canonical servers[name].diagnostic has no legacy .error duplicate, redactErrorText retired, IPC CONFIG_REFRESH emits hostRefreshDiagnostic, and context-v3 does not synthesize missing hostBridge diagnostics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0241', async () => {
  // 1. redactErrorText alias retired from config-scope-actions (and absent from diagnostic-normalizer)
  assert.equal('redactErrorText' in configScopeActions, false, 'redactErrorText must be removed from config-scope-actions.js');
  assert.equal('redactErrorText' in diagnosticNormalizer, false, 'redactErrorText must not exist on diagnostic-normalizer.js');

  // 2. Desktop IPC CONFIG_REFRESH failure emits BOTH diagnostic and hostRefreshDiagnostic directly
  const tmpIpcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v500-ipc-'));
  try {
    const ipcHandlers = new Map();
    const ipcMain = {
      on() {},
      handle(ch, fn) {
        ipcHandlers.set(ch, fn);
      },
      removeHandler(ch) {
        ipcHandlers.delete(ch);
      },
    };
    const defaultSession = { id: 'default', getPreloadScripts: () => [], registerPreloadScript: () => 'p1' };
    const app = { isReady: () => true, whenReady: () => Promise.resolve(), on() {}, removeListener() {} };
    const ctrl = createHostRuntimeController(
      {
        profile: ANTIGRAVITY_HOST_PROFILE,
        addonsDir: path.join(tmpIpcDir, 'addons.d'),
        pluginsRootDir: path.join(tmpIpcDir, 'plugins'),
        configJsonPath: path.join(tmpIpcDir, 'config.json'),
        trustPolicyPath: path.join(tmpIpcDir, 'trust-policy.json'),
      },
      { app, session: { defaultSession }, ipcMain }
    );
    ctrl.start();
    try {
      const refreshHandler = ipcHandlers.get(IPC_CHANNELS.CONFIG_REFRESH);
      assert.equal(typeof refreshHandler, 'function');
      const failRefresh = await refreshHandler(
        { sender: { id: 999, session: defaultSession }, senderFrame: { parent: null, url: 'http://127.0.0.1:4173/' } },
        { docGenId: 1, pluginId: 'unbound-plugin', scopeId: 'antigravity:mcp-config' }
      );
      assert.equal(failRefresh.ok, false);
      assert.equal(failRefresh.hostRefreshed, false);
      assert.ok(failRefresh.diagnostic && typeof failRefresh.diagnostic.code === 'string');
      assert.ok(
        failRefresh.hostRefreshDiagnostic && failRefresh.hostRefreshDiagnostic.code === failRefresh.hostRefreshReason,
        'Desktop IPC CONFIG_REFRESH failure must emit canonical hostRefreshDiagnostic'
      );
    } finally {
      await ctrl.dispose();
    }
  } finally {
    fs.rmSync(tmpIpcDir, { recursive: true, force: true });
  }

  // 2. config-scope-actions projectStateMap emits canonical diagnostic only (NO duplicate .error property)
  const projected = projectStateMap({
    states: [
      {
        spec: { serverName: 'brokenLocal' },
        status: 'MCP_SERVER_STATUS_ERROR',
        error: 'ECONNREFUSED 127.0.0.1:9999',
      },
    ],
  });
  const srv = projected && projected.servers && projected.servers.brokenLocal;
  assert.ok(srv, 'Expected brokenLocal server entry');
  assert.equal(srv.status, 'MCP_SERVER_STATUS_ERROR');
  assert.ok(srv.diagnostic && typeof srv.diagnostic.code === 'string', 'Canonical diagnostic must be present');
  assert.equal('error' in srv, false, 'Retired duplicate servers[name].error field must be absent in v5.0.0');

  // 3. context-v3 does NOT synthesize diagnostic for legacy bridge responses lacking diagnostic,
  //    while still attaching canonical diagnostic to locally-constructed failures.
  const mockDoc = {
    head: { appendChild() {} },
    body: { appendChild() {} },
    documentElement: { appendChild() {} },
    createElement: () => ({ setAttribute() {}, style: {}, addEventListener() {}, removeEventListener() {} }),
  };
  const kernel = createRendererKernel(mockDoc, { navigator: { userActivation: { isActive: false } } });
  const hostToken = '0123456789abcdef0123456789abcdef';
  const legacyBridge = {
    docGenId: 1,
    profileId: 'antigravity-desktop',
    setPortalClaim: () => Promise.resolve({ ok: true }),
    saveSettings: () => Promise.resolve({ ok: true, snapshot: {} }),
    reportError: () => {},
    ping: () => Promise.resolve({ ok: true }),
    readConfigScope: () => Promise.resolve({ ok: false, reason: 'ERR_CONFIG_NOT_FOUND' }),
  };
  assert.equal(
    kernel.boot({ docGenId: 1, hostToken, hostProfileId: 'antigravity-desktop', surface: 'desktop', hostBridge: legacyBridge }).ok,
    true
  );
  const ctx = kernel.createPluginHandle(
    {
      pluginId: 'diag-check',
      version: '1.0.0',
      trustLevel: 'trusted',
      hasConfigBridge: true,
      configScopes: [{ scopeId: 'antigravity:mcp-config', access: 'ro' }],
      permissions: { updates: true },
    },
    hostToken
  );

  // Bridge omitted diagnostic -> context-v3 does NOT synthesize one
  const readRes = await ctx.configBridge.read('antigravity:mcp-config');
  assert.equal(readRes.ok, false);
  assert.equal(readRes.reason, 'ERR_CONFIG_NOT_FOUND');
  assert.equal(readRes.diagnostic, undefined, 'v5.0.0 must not synthesize legacy hostBridge diagnostics');

  // Locally constructed failure (update without user gesture) DOES emit canonical diagnostic
  const updRes = await ctx.updates.requestUpdate();
  assert.equal(updRes.ok, false);
  assert.equal(updRes.reason, 'ERR_UPDATE_USER_GESTURE_REQUIRED');
  assert.equal(updRes.diagnostic && updRes.diagnostic.code, 'ERR_UPDATE_USER_GESTURE_REQUIRED');
}));

test('TC-V500-06: SDK bundles Acorn AST parser with zero fallback parser and fails closed if Acorn is unavailable', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0242', () => {
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'js-fallback-parser.js')),
    false,
    'js-fallback-parser.js must be deleted in v5.0.0'
  );
  const bundledAcornPath = path.join(REPO_ROOT, 'packages', 'sdk', 'dist', 'acorn.cjs');
  assert.equal(fs.existsSync(bundledAcornPath), true, 'packages/sdk/dist/acorn.cjs must be bundled');
  const bundledAcornSrc = fs.readFileSync(bundledAcornPath, 'utf8');
  assert.ok(
    bundledAcornSrc.includes('MIT License') && bundledAcornSrc.includes('Copyright'),
    'Bundled packages/sdk/dist/acorn.cjs must preserve MIT license & copyright notice'
  );

  // Bundled dist/acorn.cjs MUST be preferred over an ambient/broken 'acorn' package in node_modules
  const agAddonFile = path.join(REPO_ROOT, 'packages', 'sdk', 'bin', 'ag-addon.js');
  let ambientAcornRequested = false;
  const preferRes = withInterceptedRequire(
    agAddonFile,
    (spec) => {
      if (spec === 'acorn') {
        ambientAcornRequested = true;
        return { override: true, value: { parse() { throw new Error('AMBIENT_ACORN_MUST_NOT_WIN'); } } };
      }
      return null;
    },
    (exp) => exp.scanUnsafeSinksAst('const ok = 1;')
  );
  assert.equal(preferRes.ok, true);
  assert.equal(ambientAcornRequested, false, 'tryLoadAcorn must prefer bundled dist/acorn.cjs over ambient acorn');

  // Direct Acorn AST verification catches unsafe sinks & syntax errors cleanly
  assert.equal(agAddon.scanUnsafeSinksAst('const x = 1 + 2;').ok, true);
  assert.equal(agAddon.scanUnsafeSinksAst('el.innerHTML = "<b>x</b>";').ok, false);
  assert.equal(agAddon.scanUnsafeSinksAst('eval("1+1");').ok, false);
  const syntaxBad = agAddon.scanUnsafeSinksAst('function ( {');
  assert.equal(syntaxBad.ok, false);
  assert.ok(syntaxBad.violations.some((v) => v.includes('Syntax error')));

  // Fail-closed ERR_SDK_ACORN_UNAVAILABLE when neither dist/acorn.cjs nor acorn package can be resolved
  const noAcornRes = withInterceptedRequire(
    agAddonFile,
    (spec) => {
      if (String(spec).toLowerCase().includes('acorn')) {
        const err = new Error(`Cannot find module '${spec}'`);
        err.code = 'MODULE_NOT_FOUND';
        throw err;
      }
      return null;
    },
    (exp) => exp.scanUnsafeSinksAst('const ok = 1;'),
    { hideBundledAcornFile: true }
  );
  assert.equal(noAcornRes.ok, false);
  assert.deepEqual(noAcornRes.violations, ['ERR_SDK_ACORN_UNAVAILABLE']);
}));

test('TC-V500-07: retired modules/exports/flags removed while preserved ecosystem boundaries and popup-in-modal guard hold', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0243', () => {
  // 1. Deleted legacy files
  for (const rel of [
    'src/runtime/renderer/v2-compat-adapter.js',
    'src/runtime/renderer/modal-portal.js',
    'packages/sdk/src/js-fallback-parser.js',
    'docs/SPEC_ADDON_MANIFEST_V1.md',
    'docs/SPEC_ADDON_MANIFEST_V1.ko.md',
  ]) {
    assert.equal(fs.existsSync(path.join(REPO_ROOT, rel)), false, `${rel} must be deleted in v5.0.0`);
  }

  // 2. Retired exports & CLI bins
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  assert.match(rootPkg.version, /^6\.\d+\.\d+$/);
  assert.equal('antigravity-addons' in rootPkg.bin, false, 'antigravity-addons bin alias must be removed');
  assert.equal(rootPkg.bin.extenra, 'bin/addon-host.js');
  assert.equal(rootPkg.bin['addon-host'], 'bin/addon-host.js');

  const sdkPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'package.json'), 'utf8'));
  assert.equal(sdkPkg.version, rootPkg.version);
  assert.equal(sdkPkg.bin['extenra-addon'], 'bin/ag-addon.js');
  assert.equal(sdkPkg.bin['ag-addon'], 'bin/ag-addon.js');

  assert.equal('buildBookmarkletText' in buildRemote, false);
  assert.equal('BOOKMARKLET_MAX_RUNNABLE_CHARS' in buildRemote, false);
  assert.equal('isAllowedHubUrl' in hostLoaderBuilder, false);
  assert.equal('normalizeManifestToV2' in srcIndex, false);
  assert.equal('buildGeneratedValidators' in buildRuntime, false);

  // Dynamic Remote Web registerAddon rejects explicit v1/v2/v3 schemaVersion fail-closed
  const dynWin = {};
  for (const legacyVer of [1, 2, 3]) {
    assert.equal(
      registerAddon(
        {
          pluginMeta: { schemaVersion: legacyVer, pluginId: `legacy-dyn-${legacyVer}` },
          entryKey: 'index.js',
          registerModules(defineJs) {
            defineJs('index.js', function (module) {
              module.exports = function () {};
            });
          },
        },
        { win: dynWin }
      ).reason,
      'ERR_UNSUPPORTED_MANIFEST_SCHEMA_VERSION'
    );
  }

  // 3. Preserved ecosystem boundaries
  assert.equal(ANTIGRAVITY_HOST_PROFILE.id, 'antigravity-desktop');
  assert.equal(ANTIGRAVITY_HOST_PROFILE.patchMarker, 'ADDON_HOST_LOADER_V2');
  assert.equal(ANTIGRAVITY_REMOTE_WEB_PROFILE.id, 'antigravity-remote-web');
  assert.equal(ANTIGRAVITY_REMOTE_WEB_PROFILE.storageNamespace, 'agy-remote-addon-host:v2');

  // 4. Trusted host modal stack in context-v3.js:
  //    - ignores spoofed Page-World <dialog data-addon-host-modal-dialog="1" open>
  //    - mounts same-plugin popup inside host modal; keeps openPanel & cross-plugin popup on body
  //    - cascade-closes nested popups on modal close (fires onClose, releases PortalArbiter & Escape stack)
  //    - mounts popup opened during child onClose onto body (not dying modal)
  const children = [];
  const winListeners = new Map();
  const makeEl = (tag) => {
    const attrs = new Map();
    const el = {
      nodeType: 1,
      tagName: String(tag).toUpperCase(),
      style: {},
      isConnected: true,
      open: false,
      setAttribute(k, v) {
        attrs.set(String(k), String(v));
      },
      getAttribute(k) {
        return attrs.has(String(k)) ? attrs.get(String(k)) : null;
      },
      removeAttribute(k) {
        attrs.delete(String(k));
      },
      hasAttribute(k) {
        return attrs.has(String(k));
      },
      addEventListener() {},
      removeEventListener() {},
      focus() {},
      showModal() {
        this.open = true;
      },
      close() {
        this.open = false;
      },
      showPopover() {},
      hidePopover() {},
      remove() {
        if (this.parentNode && Array.isArray(this.parentNode.children)) {
          const i = this.parentNode.children.indexOf(this);
          if (i >= 0) this.parentNode.children.splice(i, 1);
          this.parentNode = null;
        }
      },
      attachShadow() {
        const sr = makeEl('#shadow-root');
        sr.host = this;
        this.shadowRoot = sr;
        return sr;
      },
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        return c;
      },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
        c.parentNode = null;
        return c;
      },
    };
    Object.defineProperties(el, {
      children: { value: [], writable: true, configurable: true, enumerable: false },
      parentNode: { value: null, writable: true, configurable: true, enumerable: false },
      shadowRoot: { value: null, writable: true, configurable: true, enumerable: false },
      host: { value: null, writable: true, configurable: true, enumerable: false },
    });
    return el;
  };
  const body = makeEl('body');
  body.children = children;
  // Inject a malicious Page-World spoofed <dialog data-addon-host-modal-dialog="1" open>
  const spoofedDialog = makeEl('dialog');
  spoofedDialog.setAttribute('data-addon-host-modal-dialog', '1');
  spoofedDialog.setAttribute('open', '');
  body.appendChild(spoofedDialog);

  const mockDoc = {
    body,
    head: makeEl('head'),
    documentElement: body,
    createElement: makeEl,
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    querySelectorAll() {
      return [spoofedDialog];
    },
    addEventListener() {},
    removeEventListener() {},
  };
  const mockWin = {
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (winListeners.has(type)) winListeners.get(type).delete(fn);
    },
  };
  const activePortalClaims = new Set();
  const kernel = createRendererKernel(mockDoc, mockWin);
  const hostToken = 'fedcba9876543210fedcba9876543210';
  assert.equal(
    kernel.boot({
      docGenId: 1,
      hostToken,
      hostBridge: {
        docGenId: 1,
        profileId: 'antigravity-desktop',
        setPortalClaim(claimId, active) {
          if (active) activePortalClaims.add(claimId);
          else activePortalClaims.delete(claimId);
          return Promise.resolve({ ok: true });
        },
        saveSettings: () => Promise.resolve({ ok: true, snapshot: {} }),
        reportError() {},
        ping: () => Promise.resolve({ ok: true }),
      },
    }).ok,
    true
  );
  const ctxA = kernel.createPluginHandle({ pluginId: 'r2-ui-a', version: '1.0.0', trustLevel: 'restricted' }, hostToken);
  const ctxB = kernel.createPluginHandle({ pluginId: 'r2-ui-b', version: '1.0.0', trustLevel: 'restricted' }, hostToken);

  // Helper to locate mounted overlay nodes without relying on restricted handle.element
  const findOverlays = (root, kind, owner) =>
    root.children.filter(
      (c) =>
        c &&
        c.getAttribute &&
        c.getAttribute('data-addon-host-v3-overlay') === kind &&
        (!owner || c.getAttribute('data-addon-host-owner') === owner)
    );

  // Spoofed DOM dialog MUST NEVER hijack popups
  const standalonePopup = ctxA.ui.openPopup({ title: 'Standalone Popup', tree: { type: 'text', text: 'Standalone' } });
  assert.equal(standalonePopup.element, null, 'Restricted popup must keep handle.element null');
  const standalonePopupEl = findOverlays(body, 'popup', 'r2-ui-a')[0];
  assert.equal(Boolean(standalonePopupEl && standalonePopupEl.parentNode === body), true, 'Spoofed <dialog> must not hijack popup');
  standalonePopup.close();

  // Host-owned modal of ctxA accepts same-plugin popup, rejects cross-plugin popup and persistent panel
  const modal = ctxA.ui.openModal({ title: 'Outer Modal', tree: { type: 'text', text: 'Outer' } });
  assert.equal(modal.element, null, 'Restricted modal must keep handle.element null');
  const modalEl = findOverlays(body, 'modal', 'r2-ui-a')[0];
  assert.ok(modalEl, 'Mounted modal dialog must exist in body');
  let childPopClosed = 0;
  let spawnedDuringTeardown = null;
  const childPopup = ctxA.ui.openPopup({
    title: 'Inner Popup',
    tree: { type: 'text', text: 'Inner' },
    onClose() {
      childPopClosed += 1;
      spawnedDuringTeardown = ctxA.ui.openPopup({ title: 'Post-Teardown Popup', tree: { type: 'text', text: 'Post' } });
    },
  });
  const persistentPanel = ctxA.ui.openPanel({ title: 'Side Panel', tree: { type: 'text', text: 'Panel' } });
  const peerPopup = ctxB.ui.openPopup({ title: 'Peer Popup', tree: { type: 'text', text: 'Peer' } });

  assert.equal(childPopup.element, null);
  assert.equal(persistentPanel.element, null);
  assert.equal(peerPopup.element, null);
  const childPopupEl = findOverlays(modalEl, 'popup', 'r2-ui-a')[0];
  const persistentPanelEl = findOverlays(body, 'panel', 'r2-ui-a')[0];
  const peerPopupEl = findOverlays(body, 'popup', 'r2-ui-b')[0];
  assert.equal(Boolean(childPopupEl && childPopupEl.parentNode === modalEl), true, 'Same-plugin popup mounts inside active host modal');
  assert.equal(Boolean(persistentPanelEl && persistentPanelEl.parentNode === body), true, 'Persistent panel must mount on body, not transient modal');
  assert.equal(Boolean(peerPopupEl && peerPopupEl.parentNode === body), true, 'Cross-plugin popup must mount on body, not another plugin modal');

  // Closing parent modal cascade-closes childPopup, fires onClose, and mounts post-teardown popup onto body
  modal.close();
  assert.equal(childPopClosed, 1, 'Parent modal close must cascade-close nested child popup');
  assert.ok(spawnedDuringTeardown, 'Popup opened during child onClose must succeed');
  const spawnedEl = findOverlays(body, 'popup', 'r2-ui-a')[0];
  assert.equal(Boolean(spawnedEl && spawnedEl.parentNode === body), true, 'Popup opened during teardown must mount on body');

  spawnedDuringTeardown.close();
  persistentPanel.close();
  peerPopup.close();

  // Out-of-order stacked modals: closing bottom modal preserves top modal in trusted active modal stack
  const m1 = ctxA.ui.openModal({ title: 'Modal 1', tree: { type: 'text', text: 'M1' } });
  const m2 = ctxA.ui.openModal({ title: 'Modal 2', tree: { type: 'text', text: 'M2' } });
  const m2El = findOverlays(body, 'modal', 'r2-ui-a')[1];
  assert.ok(m2El);
  m1.close();
  const topModalPopup = ctxA.ui.openPopup({ title: 'Popup on Remaining Modal 2', tree: { type: 'text', text: 'Top' } });
  const topModalPopupEl = findOverlays(m2El, 'popup', 'r2-ui-a')[0];
  assert.equal(Boolean(topModalPopupEl && topModalPopupEl.parentNode === m2El), true, 'Remaining top modal must still host same-plugin popup after bottom modal closes');
  m2.close();
  assert.equal(topModalPopupEl.parentNode === null, true, 'Closing remaining modal must cascade-close its child popup');
  assert.equal(topModalPopup.close(), false);

  assert.equal(activePortalClaims.size, 0, 'All PortalArbiter claims must be released cleanly with zero leaks');
  assert.equal((winListeners.get('keydown') || new Set()).size, 0, 'All keydown Escape listeners must be detached');
}));

test('TC-V500-08: SDK createTestHost v5.0.0 canonical diagnostic & port/config/update failure boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0244', async () => {
  // 1. Desktop test host: config backup/refresh/action errors, blank/undeclared port targets, update failure diagnostic
  const desktopHost = createTestHost({
    surface: 'desktop',
    configScopes: {
      'mcp-config': {
        data: { mcpServers: {} },
        supportsRefresh: true,
        supportsBackups: true,
        actions: ['get-states', 'refresh-server', 'unknown-action'],
        hostRefreshed: false,
        hostRefreshReason: 'ERR_HOST_REFRESH_REQUEST_FAILED',
      },
    },
    onPluginUpdateRequest: async () => ({ ok: false, applied: false, reason: 'ERR_UPDATE_CHECK_FAILED' }),
  });

  const manifest = {
    schemaVersion: 4,
    pluginId: 'v500-parity-diag',
    displayName: 'V500 Parity Diag',
    version: '1.0.0',
    trustLevel: 'trusted',
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: {
      configBridge: {
        scopes: [{ scopeId: 'mcp-config', access: 'rw', actions: ['get-states', 'refresh-server', 'unknown-action'] }],
      },
      net: {
        localLoopback: [{ target: 'local-api', host: '127.0.0.1', portRange: [41000, 41010] }],
      },
    },
  };

  const ctx = await desktopHost.mountPlugin(manifest);

  // Restore before any backup exists -> ERR_CONFIG_NO_BACKUPS_AVAILABLE + canonical diagnostic
  const noBak = await ctx.configBridge.restoreBackup('mcp-config');
  assert.equal(noBak.ok, false);
  assert.equal(noBak.reason, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');
  assert.equal(noBak.diagnostic.code, 'ERR_CONFIG_NO_BACKUPS_AVAILABLE');

  // Write with pre-seeded hostRefreshed: false propagates hostRefreshDiagnostic & creates a backup
  const wr = await ctx.configBridge.write('mcp-config', JSON.stringify({ mcpServers: { a: { command: 'node' } } }));
  assert.equal(wr.ok, true);
  assert.equal(wr.hostRefreshed, false);
  assert.equal(wr.hostRefreshReason, 'ERR_HOST_REFRESH_REQUEST_FAILED');
  assert.equal(wr.hostRefreshDiagnostic.code, 'ERR_HOST_REFRESH_REQUEST_FAILED');

  // Restore missing backup file name -> ERR_CONFIG_BACKUP_NOT_FOUND + canonical diagnostic
  const missingBak = await ctx.configBridge.restoreBackup('mcp-config', { backupFileName: 'does-not-exist.bak' });
  assert.equal(missingBak.ok, false);
  assert.equal(missingBak.reason, 'ERR_CONFIG_BACKUP_NOT_FOUND');
  assert.equal(missingBak.diagnostic.code, 'ERR_CONFIG_BACKUP_NOT_FOUND');

  // Refresh with pre-seeded hostRefreshed: false returns canonical diagnostic
  const refRes = await ctx.configBridge.refresh('mcp-config');
  assert.equal(refRes.ok, false);
  assert.equal(refRes.hostRefreshed, false);
  assert.equal(refRes.diagnostic.code, 'ERR_HOST_REFRESH_REQUEST_FAILED');

  // Unsupported default action returns ERR_CONFIG_ACTION_NOT_SUPPORTED + canonical diagnostic
  const badAction = await ctx.configBridge.invokeAction('mcp-config', 'unknown-action', {});
  assert.equal(badAction.ok, false);
  assert.equal(badAction.reason, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');
  assert.equal(badAction.diagnostic.code, 'ERR_CONFIG_ACTION_NOT_SUPPORTED');

  // Blank target rejected locally by context-v3 with canonical diagnostic
  const emptyPort = await ctx.net.resolvePort('   ');
  assert.equal(emptyPort.ok, false);
  assert.equal(emptyPort.reason, 'ERR_PORT_TARGET_INVALID');
  assert.equal(emptyPort.diagnostic.code, 'ERR_PORT_TARGET_INVALID');

  // Undeclared targets rejected across resolve/allocate/release with canonical diagnostic
  for (const fn of [
    () => ctx.net.resolvePort('undeclared-svc'),
    () => ctx.net.allocatePort('undeclared-svc'),
    () => ctx.net.releasePort('undeclared-svc'),
  ]) {
    const res = await fn();
    assert.equal(res.ok, false);
    assert.equal(typeof res.diagnostic.code, 'string');
  }

  // Custom update request failure carries canonical diagnostic
  const updRes = await ctx.updates.requestUpdate();
  assert.equal(updRes.ok, false);
  assert.equal(updRes.reason, 'ERR_UPDATE_CHECK_FAILED');
  assert.equal(updRes.diagnostic.code, 'ERR_UPDATE_CHECK_FAILED');

  // 2. Desktop test host with non-object callbacks (onConfigScopeAction / onClipboardWrite / onPluginUpdateRequest)
  const nullActionHost = createTestHost({
    surface: 'desktop',
    configScopes: { 'mcp-config': { data: {}, actions: ['custom-op'] } },
    onConfigScopeAction: async () => null,
    onClipboardWrite: () => null,
    onPluginUpdateRequest: async () => null,
  });
  const nullCtx = await nullActionHost.mountPlugin({
    ...manifest,
    pluginId: 'v500-null-action',
    permissions: {
      configBridge: { scopes: [{ scopeId: 'mcp-config', access: 'rw', actions: ['custom-op'] }] },
    },
  });
  const nullActionRes = await nullCtx.configBridge.invokeAction('mcp-config', 'custom-op', {});
  assert.equal(nullActionRes.ok, false);
  assert.equal(nullActionRes.reason, 'ERR_CONFIG_ACTION_FAILED');
  assert.equal(nullActionRes.diagnostic.code, 'ERR_CONFIG_ACTION_FAILED');
  const nullUpdRes = await nullCtx.updates.requestUpdate();
  assert.equal(nullUpdRes.ok, true);
  assert.equal(nullUpdRes.applied, false);
  const clipRes = await nullCtx.clipboard.writeText('probe-null-clipboard');
  assert.equal(clipRes.ok, false);
  assert.equal(clipRes.reason, 'ERR_CLIPBOARD_WRITE_FAILED');
  assert.equal(clipRes.diagnostic.code, 'ERR_CLIPBOARD_WRITE_FAILED');

  // 3. Remote Web connected test host blocks desktop-only port mutations with canonical diagnostic
  const remoteHost = createTestHost({
    surface: 'remote-web',
    remoteBridgeConnected: true,
  });
  const remoteCtx = await remoteHost.mountPlugin({
    ...manifest,
    pluginId: 'v500-remote-ports',
  });
  const remAlloc = await remoteCtx.net.allocatePort('local-api');
  assert.equal(remAlloc.ok, false);
  assert.equal(remAlloc.reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
  assert.equal(remAlloc.diagnostic.code, 'ERR_PORT_MUTATION_DESKTOP_ONLY');

  const remRel = await remoteCtx.net.releasePort('local-api');
  assert.equal(remRel.ok, false);
  assert.equal(remRel.reason, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
  assert.equal(remRel.diagnostic.code, 'ERR_PORT_MUTATION_DESKTOP_ONLY');
}));
