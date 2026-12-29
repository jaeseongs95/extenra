'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { spawn } = require('node:child_process');

const {
  createRemoteHostBridge,
  redactSecrets,
  parseSafeJsonObject,
  deterministicHexDigest,
} = require('../../src/adapters/remote-web/remote-host-bridge');

const {
  createRemoteHostTransport,
  parsePairingCode,
} = require('../../src/adapters/remote-web/remote-host-transport');

const { bootRemoteWebHost } = require('../../src/adapters/remote-web/remote-bootstrap');

const { createRendererKernel } = require('../../src/runtime/renderer/kernel');

const { runDetachedHandoffReconcile } = require('../../src/adapters/electron/update-reconciler');

const { createCliApp } = require('../../src/cli/main');

const { pickLanIpv4Address, startRemoteLanServer } = require('../../src/adapters/remote-web/remote-lan-server');

const agAddonCli = require('../../packages/sdk/bin/ag-addon');

const addonHostBin = require('../../bin/addon-host');

module.exports = {
  assert,
  fs,
  os,
  path,
  spawn,
  createRemoteHostBridge,
  redactSecrets,
  parseSafeJsonObject,
  deterministicHexDigest,
  createRemoteHostTransport,
  parsePairingCode,
  bootRemoteWebHost,
  createRendererKernel,
  runDetachedHandoffReconcile,
  createCliApp,
  pickLanIpv4Address,
  startRemoteLanServer,
  agAddonCli,
  addonHostBin,
};
