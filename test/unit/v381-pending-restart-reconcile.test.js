'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { packRuntimeRelease } = require('../../scripts/pack-runtime-release');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { createDefaultTrustedSourcesPolicy } = require('../../src/runtime/main/trusted-asset-verifier');
const { createUpdateManager, isPendingHostRestartSatisfied } = require('../../src/runtime/main/update-manager');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

test('TC-V381-01: isPendingHostRestartSatisfied covers null, malformed, buildSha8 match, semver comparison, dev fallback, and allowDowngrade rules', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0195', () => {
  assert.equal(isPendingHostRestartSatisfied(null, '3.8.0', 'abcd1234'), false);
  assert.equal(isPendingHostRestartSatisfied('bad', '3.8.0', 'abcd1234'), false);
  assert.equal(isPendingHostRestartSatisfied({}, '3.8.0', 'abcd1234'), true);

  // Exact concrete buildSha8 match clears pending restart regardless of semver
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.8.1', buildSha8: 'e89aaa67' }, '3.8.1', 'e89aaa67'),
    true
  );

  // Older version still waiting for staged upgrade
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.7.4', buildSha8: 'e8f8e8a3' }, '3.7.3', 'a1111111'),
    false
  );

  // Strictly newer running version (e.g. CLI --upgrade to 3.8.0 after staged 3.7.4) satisfies stale restart
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.7.4', buildSha8: 'e8f8e8a3' }, '3.8.0', 'e89aaa67'),
    true
  );

  // Same version with distinct concrete buildSha8 stays pending until app restarts into target buildSha8
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.8.0', buildSha8: 'target88' }, '3.8.0', 'oldsha11'),
    false
  );

  // Same version with 'dev' buildSha8 or missing staged buildSha8 clears conservatively
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.8.0', buildSha8: 'target88' }, '3.8.0', 'dev'),
    true
  );
  assert.equal(
    isPendingHostRestartSatisfied({ version: '3.8.0' }, '3.8.0', 'oldsha11'),
    true
  );

  // allowDowngrade=true rules
  assert.equal(
    isPendingHostRestartSatisfied(
      { version: '3.7.0', buildSha8: 'down3700', allowDowngrade: true, fromVersion: '3.8.0', fromBuildSha8: 'cur38000' },
      '3.8.0',
      'cur38000'
    ),
    false
  );
  assert.equal(
    isPendingHostRestartSatisfied(
      { version: '3.7.0', buildSha8: 'down3700', allowDowngrade: true, fromVersion: '3.8.0', fromBuildSha8: 'cur38000' },
      '3.7.0',
      'down3700'
    ),
    true
  );
  assert.equal(
    isPendingHostRestartSatisfied(
      { version: '3.7.0', buildSha8: 'down3700', allowDowngrade: true, fromVersion: '3.8.0', fromBuildSha8: 'cur38000' },
      '3.8.1',
      'new38100'
    ),
    true
  );
  assert.equal(
    isPendingHostRestartSatisfied(
      { version: '3.7.0', buildSha8: 'down3700', allowDowngrade: true, fromVersion: '3.8.0' },
      '3.8.0',
      'cur38000'
    ),
    false
  );
  assert.equal(
    isPendingHostRestartSatisfied(
      { version: '3.7.0', buildSha8: 'down3700', allowDowngrade: true, fromVersion: '3.8.0' },
      '3.8.1',
      'cur38100'
    ),
    true
  );
}));

test('TC-V381-02: createUpdateManager clears stale pendingHostRestart and updateAvailable on boot & checkAllUpdates, and handles allowDowngrade lifecycle', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0196', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v381-reconcile-'));
  try {
    const addonsDir = path.join(root, 'addons');
    const pluginsRootDir = path.join(root, 'plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(pluginsRootDir, { recursive: true });
    const loaderPath = path.join(root, 'addon-host-loader.js');
    fs.writeFileSync(
      loaderPath,
      buildHostLoaderScriptSource(
        {
          HOST_DATA_DIR: root,
          LOADER_SCRIPT_PATH: loaderPath,
          ADDONS_DIR: addonsDir,
          PLUGINS_ROOT_DIR: pluginsRootDir,
          CONFIG_JSON_PATH: path.join(root, 'mcp_config.json'),
        },
        ANTIGRAVITY_HOST_PROFILE,
        {
          hostVersion: '99.0.0',
          buildSha8: '01d99000',
          runtimeEntryDir: path.join(root, 'runtime', '01d99000'),
        }
      ),
      'utf8'
    );

    const updateStatePath = path.join(root, 'update-state.json');
    fs.writeFileSync(
      updateStatePath,
      JSON.stringify({
        schemaVersion: 1,
        lastCheckedAt: '2026-12-01T12:00:00.000Z',
        host: {
          ok: true,
          currentVersion: '3.7.3',
          latestVersion: '3.7.4',
          updateAvailable: true,
          restartRequired: true,
          stagedVersion: '3.7.4',
          stagedBuildSha8: 'e8f8e8a3',
          source: 'jaeseongs95/extenra',
        },
        plugins: {},
        pendingHostRestart: {
          version: '3.7.4',
          buildSha8: 'e8f8e8a3',
          stagedAt: '2026-12-01T11:56:41.437Z',
        },
      }),
      'utf8'
    );

    fs.writeFileSync(
      path.join(root, 'trusted-sources.json'),
      JSON.stringify({
        ...createDefaultTrustedSourcesPolicy(),
        autoUpdate: { enabled: true, autoApplyHost: true, checkIntervalMs: 3600000 },
      }),
      'utf8'
    );

    // Boot on newer version (3.8.0) -> clears stale v3.7.4 pendingHostRestart + stale host flags immediately on disk
    const mgr = createUpdateManager({
      hostVersion: '3.8.0',
      buildSha8: 'e89aaa67',
      hostDataDir: root,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(root, 'runtime'),
      addonsDir,
      pluginsRootDir,
      disableScheduler: true,
    });
    const st = mgr.getCachedState();
    assert.equal(st.pendingHostRestart, null);
    assert.equal(st.host.restartRequired, false);
    assert.equal(st.host.stagedVersion, null);
    assert.equal(st.host.stagedBuildSha8, null);
    assert.equal(st.host.updateAvailable, false);
    assert.equal(st.host.currentVersion, '3.8.0');

    const persistedOnDisk = JSON.parse(fs.readFileSync(updateStatePath, 'utf8'));
    assert.equal(persistedOnDisk.pendingHostRestart, null);
    assert.equal(persistedOnDisk.host.updateAvailable, false);
    mgr.dispose();

    // Case 2: Stage host update with allowDowngrade=true, verify preserved in-session, then cleared after restart into target buildSha8
    const packedDir = path.join(root, 'packed-host');
    const hostPack = packRuntimeRelease({ outDir: packedDir });
    const fakeRelease = {
      tag_name: `v${hostPack.version}`,
      draft: false,
      prerelease: false,
      html_url: `https://github.com/jaeseongs95/extenra/releases/tag/v${hostPack.version}`,
      published_at: '2026-12-02T00:00:00Z',
      assets: [
        {
          name: hostPack.tarballName,
          browser_download_url: `https://release-assets.githubusercontent.com/${hostPack.tarballName}`,
          digest: `sha256:${hostPack.tarballSha256}`,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt',
        },
      ],
    };

    const mgrPreRestart = createUpdateManager({
      hostVersion: '99.0.0',
      buildSha8: '01d99000',
      hostDataDir: root,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(root, 'runtime'),
      addonsDir,
      pluginsRootDir,
      fetchJson: async () => ({ ok: true, status: 200, data: fakeRelease }),
      fetchBuffer: async (u) => ({
        ok: true,
        status: 200,
        buffer: fs.readFileSync(u.endsWith('SHA256SUMS.txt') ? hostPack.checksumPath : hostPack.tarballPath),
      }),
      disableScheduler: true,
    });

    const applied = await mgrPreRestart.applyHostUpdate({ allowDowngrade: true });
    assert.equal(applied.ok, true, `applyHostUpdate failed: ${applied.reason}`);
    assert.equal(applied.applied, true);
    assert.equal(applied.state.pendingHostRestart.allowDowngrade, true);
    assert.equal(applied.state.pendingHostRestart.fromBuildSha8, '01d99000');
    assert.equal(applied.state.host.restartRequired, true);
    mgrPreRestart.dispose();

    // Restarting on old buildSha8 STILL keeps pendingHostRestart
    const mgrStillOld = createUpdateManager({
      hostVersion: '99.0.0',
      buildSha8: '01d99000',
      hostDataDir: root,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(root, 'runtime'),
      addonsDir,
      pluginsRootDir,
      disableScheduler: true,
    });
    assert.equal(mgrStillOld.getCachedState().host.restartRequired, true);
    mgrStillOld.dispose();

    // Restarting into target buildSha8 clears pendingHostRestart & unblocks checkAllUpdates
    let latestCalls = 0;
    const mgrPostRestart = createUpdateManager({
      hostVersion: hostPack.version,
      buildSha8: hostPack.buildSha8,
      hostDataDir: root,
      loaderScriptPath: loaderPath,
      runtimeBaseDir: path.join(root, 'runtime'),
      addonsDir,
      pluginsRootDir,
      fetchJson: async () => {
        latestCalls += 1;
        return { ok: true, status: 200, data: fakeRelease };
      },
      disableScheduler: true,
    });
    assert.equal(mgrPostRestart.getCachedState().pendingHostRestart, null);
    assert.equal(mgrPostRestart.getCachedState().host.restartRequired, false);
    const chk = await mgrPostRestart.checkAllUpdates({ target: 'host' });
    assert.equal(chk.ok, true);
    assert.equal(latestCalls, 1);
    assert.equal(chk.pendingHostRestart, null);
    assert.equal(chk.host.updateAvailable, false);
    mgrPostRestart.dispose();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}));
