'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const crypto = require('node:crypto');

const { EventEmitter } = require('node:events');

const {
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  invokePostWriteRpc,
} = require('../../src/runtime/main/config-post-write-rpc');

const { createConfigBridge } = require('../../src/runtime/main/config-bridge');

const { createRemoteBridgeServer } = require('../../src/runtime/main/remote-bridge-server');

const { createRemoteHostTransport } = require('../../src/adapters/remote-web/remote-host-transport');

const { createRemoteHostBridge } = require('../../src/adapters/remote-web/remote-host-bridge');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');

const { createTestHost } = require('../../packages/sdk/src/test-host');

const { snapshotRendererBundleInMemory } = require('../../src/runtime/shared/renderer-bundle-snapshot');

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startMockRpcServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  crypto,
  EventEmitter,
  validatePostWriteRpcSpec,
  resolveCachedHostModule,
  invokePostWriteRpc,
  createConfigBridge,
  createRemoteBridgeServer,
  createRemoteHostTransport,
  createRemoteHostBridge,
  createHostRuntimeController,
  IPC_CHANNELS,
  ANTIGRAVITY_HOST_PROFILE,
  buildHostLoaderScriptSource,
  createTestHost,
  snapshotRendererBundleInMemory,
  makeTempDir,
  startMockRpcServer,
};
