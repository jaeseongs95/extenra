'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  sha256Hex,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  isAsarHostInstalled,
  pruneBackups,
  ANTIGRAVITY_HOST_PROFILE,
  createElectronHostLifecyclePort,
  buildSyntheticAsar,
} = require('./v2-runtime-and-trust.helpers');
veridgerKind('MIG');

test('TC-V2-004: AsarPatcher handles V1->V2 idempotent upgrade, BACKUPS_DIR N=3 retention pruning, UPDATED_UNPATCHED vs rolledBackAt, and EBUSY classification', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-MIG-0001', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-v2-asar-'));
  try {
    const asarPath = path.join(dir, 'app.asar');
    const backupsDir = path.join(dir, 'backups');
    const paths = {
      ASAR_PATH: asarPath,
      ASAR_LOCK_PATH: path.join(dir, 'asar.lock'),
      BACKUPS_DIR: backupsDir,
      RUNTIME_DIR: path.join(dir, 'runtime'),
      ADDONS_DIR: path.join(dir, 'addons.d'),
      ADDONS_LOCK_PATH: path.join(dir, 'addons.lock'),
      PLUGINS_ROOT_DIR: path.join(dir, 'plugins'),
      CONFIG_JSON_PATH: path.join(dir, 'config.json'),
      TRUST_POLICY_PATH: path.join(dir, 'trust-policy.json'),
      LOADER_SCRIPT_PATH: path.join(dir, 'addon-host-loader.js'),
    };

    // 1) V1->V2 upgrade: simulate an already V1-patched app.asar with a pure V1 .orig backup in BACKUPS_DIR
    const pureOrigBuf = buildSyntheticAsar(asarPath, { version: '2.34.0' });
    const pureSha = sha256Hex(pureOrigBuf);
    fs.mkdirSync(backupsDir, { recursive: true });
    const origBackupPath = path.join(backupsDir, 'app.asar.v2.34.0.orig');
    fs.writeFileSync(origBackupPath, pureOrigBuf);
    fs.writeFileSync(
      `${origBackupPath}.json`,
      JSON.stringify({ appVersion: '2.34.0', sha256: pureSha, bytes: pureOrigBuf.length }),
      'utf8'
    );
    // Overwrite live app.asar with V1 marker
    const v1Anchor = `/*ADDON_HOST_LOADER_V1*/${ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget}`;
    buildSyntheticAsar(asarPath, { version: '2.34.0', anchorReplacement: v1Anchor });

    // Running installAsarAddonHost must automatically upgrade V1 -> V2 from pure .orig!
    const upgraded = installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(upgraded.status, 'UPGRADED');
    assert.equal(isAsarHostInstalled(asarPath, ANTIGRAVITY_HOST_PROFILE), true);
    assert.equal(fs.statSync(asarPath).size, pureOrigBuf.length);

    // 2) Rollback records rolledBackAt -> status reports ROLLED_BACK (NOT UPDATED_UNPATCHED)
    const rb = rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(rb.status, 'ROLLED_BACK');
    const metaAfterRb = JSON.parse(fs.readFileSync(`${upgraded.backupPath}.json`, 'utf8'));
    assert.equal(typeof metaAfterRb.rolledBackAt, 'string');

    const lifecycle = createElectronHostLifecyclePort();
    const ctx = { hostProfileId: ANTIGRAVITY_HOST_PROFILE.id, activeProfile: ANTIGRAVITY_HOST_PROFILE, paths };
    const diagAfterRb = lifecycle.diagnoseHost(ctx);
    assert.equal(diagAfterRb.updatedUnpatched, false, 'Intentional rollback (rolledBackAt) must NOT report updatedUnpatched');

    // 3) Re-install on 2.34.0 (active host), then vendor auto-updates app.asar to 2.35.0 -> updatedUnpatched: true!
    const reinst = installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(reinst.status, 'INSTALLED');
    buildSyntheticAsar(asarPath, { version: '2.35.0' });
    const diagAfterUpdate = lifecycle.diagnoseHost(ctx);
    assert.equal(diagAfterUpdate.updatedUnpatched, true, 'Vendor app.asar update over active host must report updatedUnpatched: true');
    assert.equal(diagAfterUpdate.healthy, false);

    // 4) BACKUPS_DIR N=3 retention pruning removes oldest version backups beyond maxKeep=3 while protecting activeOrigSha256
    const pruneDir = path.join(dir, 'prune-test');
    fs.mkdirSync(pruneDir, { recursive: true });
    for (let i = 1; i <= 5; i++) {
      const f = path.join(pruneDir, `app.asar.v2.3${i}.0.orig`);
      fs.writeFileSync(f, `v${i}`, 'utf8');
      fs.writeFileSync(`${f}.json`, JSON.stringify({ appVersion: `2.3${i}.0`, sha256: `${i}`.repeat(64) }), 'utf8');
      const t = new Date(Date.now() - (10 - i) * 10000);
      fs.utimesSync(f, t, t);
    }
    pruneBackups(pruneDir, { activeOrigSha256: '1'.repeat(64), pinnedShas: [] }, 3);
    const remainingOrigs = fs.readdirSync(pruneDir).filter((n) => n.endsWith('.orig')).sort();
    assert.equal(remainingOrigs.length, 3);
    assert.ok(remainingOrigs.includes('app.asar.v2.31.0.orig'), 'Protected activeOrigSha256 must NEVER be pruned');

    // 5) EBUSY / EPERM write error returns ERR_TARGET_LOCKED_APP_RUNNING fail-fast
    const lockedAsar = path.join(dir, 'locked.asar');
    buildSyntheticAsar(lockedAsar, { version: '2.36.0' });
    const origRenameSync = fs.renameSync;
    fs.renameSync = (src, dst) => {
      if (path.resolve(dst) === path.resolve(lockedAsar)) {
        const e = new Error('EBUSY: resource busy or locked');
        e.code = 'EBUSY';
        throw e;
      }
      return origRenameSync(src, dst);
    };
    try {
      const lockedRes = installAsarAddonHost(
        {
          ...paths,
          ASAR_PATH: lockedAsar,
          ASAR_LOCK_PATH: path.join(dir, 'locked.lock'),
          BACKUPS_DIR: path.join(dir, 'locked-backups'),
        },
        ANTIGRAVITY_HOST_PROFILE
      );
      assert.equal(lockedRes.status, 'ERR_TARGET_LOCKED_APP_RUNNING');
    } finally {
      fs.renameSync = origRenameSync;
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
