'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  spawnSync,
  os,
  path,
  validateAddonManifest,
  isPrivateOrReservedIp,
  scanSolidZero,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
} = require('./v30-core-policies-and-manifest.helpers');
veridgerKind('UNIT');

test('TC-V30-01: AddonManifest.v4 validates permissions and enforces default-deny restricted boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0061', () => {
  const validRestricted = {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId: 'sample-v3',
    displayName: 'Sample V3',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: {
      ui: { toasts: true, overlays: true, statusItems: true, settingsPages: true },
      storage: { maxBytes: 32768 },
      services: {
        provide: [{ name: 'sample-v3.api', allowedCallers: ['peer-a'] }],
        consume: ['host.statusbar'],
      },
      net: {
        httpsHosts: ['api.example.com'],
      },
    },
  };
  const okRes = validateAddonManifest(validRestricted, {
    strictTrustPolicy: true,
    forbiddenNetHosts: ['antigravity.google.com', 'accounts.google.com'],
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.sourceSchemaVersion, 4);
  assert.equal(okRes.trustLevel, 'restricted');
  assert.equal(okRes.requiresTrustApproval, false);

  // Restricted plugin cannot declare localLoopback
  const badLoopback = {
    ...validRestricted,
    permissions: { net: { localLoopback: [11434] } },
  };
  const rLoop = validateAddonManifest(badLoopback, { strictTrustPolicy: true });
  assert.equal(rLoop.ok, false);
  assert.equal(rLoop.reason, 'ERR_RESTRICTED_LOCAL_LOOPBACK_FORBIDDEN');

  // Trusted plugin with localLoopback + named target passes static check with requiresTrustApproval=true
  const trustedLoopback = {
    ...badLoopback,
    trustLevel: 'trusted',
    permissions: { net: { httpsHosts: ['translate.googleapis.com'], localLoopback: [11434, 'antigravity-sidecar'] } },
  };
  const okTrusted = validateAddonManifest(trustedLoopback, { strictTrustPolicy: true });
  assert.equal(okTrusted.ok, true);
  assert.equal(okTrusted.requiresTrustApproval, true);
  assert.ok(okTrusted.privilegedCapabilities.includes('net.localLoopback'));

  // Forbidden auth origin rejected in httpsHosts
  const badAuthHost = {
    ...validRestricted,
    permissions: { net: { httpsHosts: ['sub.accounts.google.com'] } },
  };
  const rAuth = validateAddonManifest(badAuthHost, {
    strictTrustPolicy: true,
    forbiddenNetHosts: ['accounts.google.com'],
  });
  assert.equal(rAuth.ok, false);
  assert.equal(rAuth.reason, 'ERR_INVALID_NET_PERMISSIONS');

  // Service namespace mismatch rejected
  const badSvc = {
    ...validRestricted,
    permissions: { services: { provide: [{ name: 'other-plugin.hack' }] } },
  };
  const rSvc = validateAddonManifest(badSvc, { strictTrustPolicy: true });
  assert.equal(rSvc.ok, false);
  assert.equal(rSvc.reason, 'ERR_INVALID_SERVICE_PERMISSIONS');
}));

test('TC-V30-04: SOLID #0 zero-vendor-literal CI gate passes & thin shim stays strictly < 4096 B', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0062', () => {
  const solid = scanSolidZero();
  assert.equal(solid.ok, true, `SOLID #0 violations: ${JSON.stringify(solid.violations)}`);
  assert.ok(solid.checkedFiles >= 20);

  const winPaths = ANTIGRAVITY_HOST_PROFILE.resolvePaths({
    USERPROFILE: path.join('C:', 'Users', 'ExampleUser'),
    LOCALAPPDATA: path.join('C:', 'Users', 'ExampleUser', 'AppData', 'Local'),
  });
  const shim = buildHostLoaderScriptSource(winPaths, ANTIGRAVITY_HOST_PROFILE, {
    hostVersion: '3.0.0',
    buildSha8: '12345678',
    runtimeEntryDir: path.join(winPaths.RUNTIME_DIR, '12345678'),
  });
  const bytes = Buffer.byteLength(shim, 'utf8');
  assert.ok(bytes < 4096, `Thin shim must stay < 4096 bytes (got ${bytes})`);

  // Linux-style slash paths (e.g. Ubuntu CI) must also trigger _B dedup and stay < 4096 B
  const linuxStylePaths = {
    ADDONS_DIR: 'C:/Users/ExampleUser/.gemini/antigravity/addons.d',
    PLUGINS_ROOT_DIR: 'C:/Users/ExampleUser/.gemini/config/plugins',
    CONFIG_JSON_PATH: 'C:/Users/ExampleUser/.gemini/config/config.json',
    TRUST_POLICY_PATH: 'C:/Users/ExampleUser/.gemini/antigravity/trust-policy.json',
    HOST_DATA_DIR: 'C:/Users/ExampleUser/.gemini/antigravity',
    LOADER_SCRIPT_PATH: 'C:/Users/ExampleUser/.gemini/antigravity/addon-host-loader.js',
  };
  const linuxShim = buildHostLoaderScriptSource(linuxStylePaths, ANTIGRAVITY_HOST_PROFILE, {
    hostVersion: '3.0.0',
    buildSha8: '12345678',
    runtimeEntryDir: 'C:/Users/ExampleUser/.gemini/antigravity/runtime/12345678',
  });
  assert.ok(Buffer.byteLength(linuxShim, 'utf8') < 4096, `Linux-style thin shim exceeded 4096B: ${Buffer.byteLength(linuxShim, 'utf8')}`);

  // REG: Token-aware dedup must NEVER corrupt object keys matching deduplicated string values or prefixes
  const acorn = require('acorn');
  const collisionProfile = {
    ...ANTIGRAVITY_HOST_PROFILE,
    namedLoopbackTargets: {
      'antigravity-sidecar': 18910,
      'antigravity.google.com': 18911,
      '[data-testid="sidebar"]': 18912,
    },
    forbiddenNetHosts: [
      'antigravity.google.com',
      'accounts.google.com',
      'oauth2.googleapis.com',
      'myaccount.google.com',
      'antigravity-sidecar',
      'antigravity-sidecar',
    ],
  };
  const collisionShim = buildHostLoaderScriptSource(winPaths, collisionProfile, {
    hostVersion: '3.0.0',
    buildSha8: '12345678',
    runtimeEntryDir: path.join(winPaths.RUNTIME_DIR, '12345678'),
  });
  assert.doesNotThrow(() => acorn.parse(collisionShim, { ecmaVersion: 'latest' }), 'Deduped shim must parse cleanly');
  const tmpShimDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-shim-')));
  const shimFile = path.join(tmpShimDir, 'addon-host-loader.cjs');
  const runnerFile = path.join(tmpShimDir, 'run-shim.cjs');
  let targets;
  try {
    fs.writeFileSync(shimFile, collisionShim, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    fs.writeFileSync(
      runnerFile,
      [
        "'use strict';",
        "const Module = require('node:module');",
        "const path = require('node:path');",
        "const shimFile = path.resolve(__dirname, 'addon-host-loader.cjs');",
        'const origLoad = Module._load;',
        'Module._load = function stubbedLoad(request, parent, isMain) {',
        "  if (parent && parent.filename === shimFile && request !== 'node:path') {",
        '    return { initMain() {}, createHostRuntimeController() {} };',
        '  }',
        '  return origLoad.call(this, request, parent, isMain);',
        '};',
        'const mod = require(shimFile);',
        'process.stdout.write(JSON.stringify(mod.HOST_CFG.profile.namedLoopbackTargets));',
      ].join('\n'),
      { encoding: 'utf8', flag: 'wx', mode: 0o600 }
    );
    const child = spawnSync(process.execPath, [runnerFile], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    targets = JSON.parse(child.stdout);
  } finally {
    fs.rmSync(tmpShimDir, { recursive: true, force: true });
  }
  assert.equal(targets['antigravity-sidecar'], 18910);
  assert.equal(targets['antigravity.google.com'], 18911);
  assert.equal(targets['[data-testid="sidebar"]'], 18912);

  // REG: Restricted plugin cannot declare well-known host.statusbar service in manifest
  const badHostSvc = validateAddonManifest({
    schemaVersion: 4,
    pluginId: 'evil-bar',
    displayName: 'Evil Bar',
    version: '1.0.0',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: { services: { provide: [{ name: 'host.statusbar', allowedCallers: ['*'] }] } },
  });
  assert.equal(badHostSvc.ok, false);
  assert.equal(badHostSvc.reason, 'ERR_RESTRICTED_HOST_SERVICE_FORBIDDEN');

  const trustedHostSvc = validateAddonManifest({
    schemaVersion: 4,
    pluginId: 'good-bar',
    displayName: 'Good Bar',
    version: '1.0.0',
    trustLevel: 'trusted',
    capabilities: ['renderer'],
    entry: { rendererBundle: { rootDir: 'src', entryFile: 'index.js', format: 'cjs' } },
    permissions: { services: { provide: [{ name: 'host.statusbar', allowedCallers: ['*'] }] } },
  });
  assert.equal(trustedHostSvc.ok, true);
  assert.equal(trustedHostSvc.requiresTrustApproval, true);

  // REG: verifyRemoteBundleAst blocks require() traversal bypasses
  const { verifyRemoteBundleAst } = require('../../scripts/build-remote');
  assert.equal(verifyRemoteBundleAst("require('./../../../etc/passwd');", { isHostBundle: true }).ok, false);
  assert.equal(verifyRemoteBundleAst("require('../../../../core/..');", { isHostBundle: true }).ok, false);
  assert.equal(verifyRemoteBundleAst("require('../../core/net-policy');", { isHostBundle: true }).ok, true);

  // REG: Special-use IPv6 blocks (RFC 8215, 6to4, Teredo, Discard)
  assert.equal(isPrivateOrReservedIp('64:ff9b:1::1'), true);
  assert.equal(isPrivateOrReservedIp('2002:0a00:0001::1'), true);
  assert.equal(isPrivateOrReservedIp('2001:0000:4136:e378::1'), true);
  assert.equal(isPrivateOrReservedIp('100::1'), true);
}));
