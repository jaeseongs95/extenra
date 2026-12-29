'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  loadTrustPolicyFile,
  readRemoteBridgeConfigFile,
  createRemoteBridgeServer,
} = require('./v382-ledger-remediation.helpers');
veridgerKind('SEC');

test('TC-V382-04: remote-bridge config & trust-policy reject non-regular files, NTFS junctions, dangling symlinks, and oversized policy files', veridgerCase(['ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0070', 'ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0183'], async (t) => {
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
}));
