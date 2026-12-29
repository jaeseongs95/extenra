'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { spawnSync } = require('node:child_process');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { defineAddon, h, createTestHost } = require('../../packages/sdk/src');

const { cmdInit, cmdCheck, cmdBuildOrPack } = require('../../packages/sdk/bin/ag-addon');

const { buildCuratedAllInOneUserscript, buildHubFiles } = require('../../scripts/build-hub');

function runIsolatedNodeScript(source, timeout = 10000) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-child-'));
  const file = path.join(dir, 'run.cjs');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout });
    if (res.status !== 0) {
      throw new Error(`Isolated child exited ${res.status}: ${res.stderr || res.stdout}`);
    }
    return res.stdout;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  spawnSync,
  createNetFetchBroker,
  createRemoteHostBridge,
  defineAddon,
  h,
  createTestHost,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  buildCuratedAllInOneUserscript,
  buildHubFiles,
  runIsolatedNodeScript,
};
