'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const { spawnSync } = require('node:child_process');

const {
  validatePostWriteRpcSpec,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');

const {
  patchLoaderShimVersionAndRuntime,
} = require('../../src/runtime/main/host-self-updater');

const {
  resolveBuildRemoteCommand,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { HOST_VERSION } = require('../../src/runtime/shared/constants');

const { readPackageVersion } = require('../../scripts/build-remote');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(s, d);
    else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  spawnSync,
  validatePostWriteRpcSpec,
  invokePostWriteRpc,
  patchLoaderShimVersionAndRuntime,
  resolveBuildRemoteCommand,
  createHostAdminService,
  buildHostLoaderScriptSource,
  ANTIGRAVITY_HOST_PROFILE,
  HOST_VERSION,
  readPackageVersion,
  makeTmpDir,
  copyTree,
};
