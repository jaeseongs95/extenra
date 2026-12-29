'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, reconcilePluginUpdateRecord } = require('./v602-loopback-rpc-and-update-cache.helpers');
veridgerKind('MIG');

test('TC-V602-04: reconcilePluginUpdateRecord enforces SemVer monotonicity across stale downgrade, equal, upgrade, and invalid caches', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-MIG-0002', () => {
  // 1. Stale downgrade cache (installed 6.0.0 vs cached latest 5.0.1) -> cleared completely
  const downgraded = reconcilePluginUpdateRecord(
    {
      ok: true,
      pluginId: 'antigravity-statusbar',
      currentVersion: '5.0.0',
      latestVersion: '5.0.1',
      updateAvailable: true,
      releaseTag: 'v5.0.1',
      releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v5.0.1',
      publishedAt: '2026-12-10T00:00:00Z',
    },
    '6.0.0'
  );
  assert.equal(downgraded.changed, true);
  assert.equal(downgraded.record.updateAvailable, false);
  assert.equal(downgraded.record.currentVersion, '6.0.0');
  assert.equal(downgraded.record.latestVersion, '6.0.0');
  assert.equal(downgraded.record.releaseTag, null);
  assert.equal(downgraded.record.releaseUrl, null);
  assert.equal(downgraded.record.publishedAt, null);

  // 2. Installed now equals cached latest -> updateAvailable cleared, release metadata preserved
  const equalRes = reconcilePluginUpdateRecord(
    {
      currentVersion: '5.0.0',
      latestVersion: '6.0.0',
      updateAvailable: true,
      releaseTag: 'v6.0.0',
      releaseUrl: 'https://github.com/jaeseongs95/antigravity-statusbar/releases/tag/v6.0.0',
    },
    '6.0.0'
  );
  assert.equal(equalRes.changed, true);
  assert.equal(equalRes.record.updateAvailable, false);
  assert.equal(equalRes.record.currentVersion, '6.0.0');
  assert.equal(equalRes.record.latestVersion, '6.0.0');
  assert.equal(equalRes.record.releaseTag, 'v6.0.0');

  // 3. Already reconciled equal record -> changed: false
  const alreadyClean = reconcilePluginUpdateRecord(equalRes.record, '6.0.0');
  assert.equal(alreadyClean.changed, false);

  // 4. Genuine newer version available -> preserves updateAvailable: true and syncs currentVersion
  const upgradeRes = reconcilePluginUpdateRecord(
    { currentVersion: '5.0.0', latestVersion: '6.1.0', updateAvailable: true, releaseTag: 'v6.1.0' },
    '6.0.0'
  );
  assert.equal(upgradeRes.changed, true);
  assert.equal(upgradeRes.record.updateAvailable, true);
  assert.equal(upgradeRes.record.currentVersion, '6.0.0');
  assert.equal(upgradeRes.record.latestVersion, '6.1.0');
  assert.equal(reconcilePluginUpdateRecord(upgradeRes.record, '6.0.0').changed, false);

  // 5. Invalid/unparseable cached latestVersion -> fail-closed updateAvailable: false
  const badSemver = reconcilePluginUpdateRecord(
    { currentVersion: '5.0.0', latestVersion: 'not-semver', updateAvailable: true },
    '6.0.0'
  );
  assert.equal(badSemver.changed, true);
  assert.equal(badSemver.record.updateAvailable, false);

  // 6. Null / non-object / empty installedVersion guards
  assert.deepEqual(reconcilePluginUpdateRecord(null, '6.0.0'), { record: null, changed: false });
  assert.deepEqual(reconcilePluginUpdateRecord([], '6.0.0'), { record: null, changed: false });
  const rawRec = { currentVersion: '5.0.0', latestVersion: '5.0.1', updateAvailable: true };
  assert.deepEqual(reconcilePluginUpdateRecord(rawRec, ''), { record: rawRec, changed: false });
}));
