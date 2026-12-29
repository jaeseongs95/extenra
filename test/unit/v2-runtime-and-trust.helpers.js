'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { execFileSync } = require('node:child_process');

const { normalizeManifest } = require('../../src/core/manifest-normalizer');

const { validateAddonManifest } = require('../../src/core/manifest-validator');

const {
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeVerifiedMainHookBundle,
  loadVerifiedMainHookModule,
  readVerifiedRendererBundle,
  sha256Hex,
} = require('../../src/runtime/main/trust-verifier');

const { createPortalArbiter } = require('../../src/runtime/main/portal-arbiter');

const {
  installAsarAddonHost,
  rollbackAsarAddonHost,
  isAsarHostInstalled,
  pruneBackups,
} = require('../../src/adapters/electron/asar-patcher');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');

const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');

const {
  buildNodeOptionsWithRequire,
  scrubOwnRequireFromNodeOptions,
  buildUnpackagedBootstrapSource,
  createEnvLauncherTransport,
} = require('../../src/adapters/electron/env-launcher-transport');

const { createElectronTrustPolicyPort } = require('../../src/adapters/electron/trust-policy-store');

const BIN_PATH = path.resolve(__dirname, '..', '..', 'bin', 'addon-host.js');

function buildSyntheticAsar(asarPath, { version = '2.34.0', extraLines = [], anchorReplacement = null } = {}) {
  const pkgJsonBuf = Buffer.from(JSON.stringify({ name: 'antigravity', version }), 'utf8');
  const lines = [
    '// synthetic header padding 01 ----------------------------------------------------------',
    '// synthetic header padding 02 ----------------------------------------------------------',
    '// synthetic header padding 03 ----------------------------------------------------------',
    '// synthetic header padding 04 ----------------------------------------------------------',
    '// synthetic header padding 05 ----------------------------------------------------------',
    '// synthetic header padding 06 ----------------------------------------------------------',
    '// synthetic header padding 07 ----------------------------------------------------------',
    '// synthetic header padding 08 ----------------------------------------------------------',
    '// synthetic header padding 09 ----------------------------------------------------------',
    '// synthetic header padding 10 ----------------------------------------------------------',
    '// synthetic header padding 11 ----------------------------------------------------------',
    '// synthetic header padding 12 ----------------------------------------------------------',
    ...extraLines,
    anchorReplacement || ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget,
    '  void contents;',
    '});',
    'electron_1.app.whenReady().then(() => {});',
  ];
  const mainBuf = Buffer.from(lines.join('\n') + '\n', 'utf8');
  const headerObj = {
    files: {
      'package.json': { size: pkgJsonBuf.length, offset: '0' },
      dist: {
        files: {
          'main.js': { size: mainBuf.length, offset: String(pkgJsonBuf.length) },
        },
      },
    },
  };
  const headerJsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const pad = (4 - (headerJsonBuf.length % 4)) % 4;
  const paddedHeaderLen = headerJsonBuf.length + pad;
  const headerBuf = Buffer.concat([headerJsonBuf, Buffer.alloc(pad)]);

  const preamble = Buffer.alloc(16);
  preamble.writeUInt32LE(4, 0);
  preamble.writeUInt32LE(paddedHeaderLen + 8, 4);
  preamble.writeUInt32LE(paddedHeaderLen + 4, 8);
  preamble.writeUInt32LE(headerJsonBuf.length, 12);

  const out = Buffer.concat([preamble, headerBuf, pkgJsonBuf, mainBuf]);
  fs.writeFileSync(asarPath, out);
  return out;
}

module.exports = {
  assert,
  fs,
  os,
  path,
  execFileSync,
  normalizeManifest,
  validateAddonManifest,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeVerifiedMainHookBundle,
  loadVerifiedMainHookModule,
  readVerifiedRendererBundle,
  sha256Hex,
  createPortalArbiter,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  isAsarHostInstalled,
  pruneBackups,
  ANTIGRAVITY_HOST_PROFILE,
  createElectronHostLifecyclePort,
  createElectronAddonStorePort,
  buildNodeOptionsWithRequire,
  scrubOwnRequireFromNodeOptions,
  buildUnpackagedBootstrapSource,
  createEnvLauncherTransport,
  createElectronTrustPolicyPort,
  BIN_PATH,
  buildSyntheticAsar,
};
