'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const crypto = require('node:crypto');

const childProcess = require('node:child_process');

const { EventEmitter } = require('node:events');

const {
  normalizeOrigin,
  normalizePublicUrl,
  encodePairingCode,
  decodePairingCode,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  createRemoteBridgeServer,
} = require('../../src/runtime/main/remote-bridge-server');

const {
  checkAncestorSymlinks,
  readFileScopeSnapshot,
  readPluginFilesScopeSnapshot,
  writeFileScopeSnapshot,
  createConfigBridge,
} = require('../../src/runtime/main/config-bridge');

const {
  MAX_VAULT_FILE_BYTES,
  createSecretsVault,
} = require('../../src/runtime/main/secrets-vault');

const {
  loadRawManifestsFromDir,
  createHostRuntimeController,
  initMain,
} = require('../../src/runtime/main/init-main');

const {
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');

const {
  readSettingsFileSnapshot,
  writeSettingsFileSnapshot,
  createSettingsBridge,
} = require('../../src/runtime/main/settings-bridge');

const {
  HOST_CLI_META_FILENAME,
  isValidExternalNodeBinary,
  waitForAckFileSync,
  createUpdateSurvivalHook,
} = require('../../src/runtime/main/update-survival-hook');

const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');

const { createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');

const {
  sha256Hex,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeInMemoryMainHookBundle,
  readVerifiedRendererBundle,
  loadVerifiedMainHookModule,
} = require('../../src/runtime/main/trust-verifier');

const { createMainHookRunner } = require('../../src/runtime/main/main-hook-runner');

const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');

const { createNodeFileSystemPort } = require('../../src/adapters/node-fs-port');

const { IPC_CHANNELS, MAIN_INIT_SYMBOL, LIFECYCLE_STATES } = require('../../src/runtime/shared/constants');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmDirSafe(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
}

function createFakeHttpServerModule() {
  let activeHandler = null;
  let lastServer = null;
  let nextListenBehavior = 'ok';
  let nextAddress = { port: 19401 };
  let closeThrows = false;
  let doubleCloseCallback = false;

  const httpModule = {
    createServer(handler) {
      activeHandler = handler;
      const srv = new EventEmitter();
      srv.listen = (_port, _host, cb) => {
        if (nextListenBehavior === 'error') {
          const err = new Error('EADDRINUSE_FAKE');
          queueMicrotask(() => srv.emit('error', err));
          return;
        }
        queueMicrotask(() => {
          if (typeof cb === 'function') cb();
        });
      };
      srv.address = () => nextAddress;
      srv.close = (cb) => {
        if (closeThrows) {
          throw new Error('CLOSE_THROW_FAKE');
        }
        if (typeof cb === 'function') {
          cb();
          if (doubleCloseCallback) cb();
        }
      };
      srv.closeIdleConnections = () => {};
      srv.closeAllConnections = () => {};
      srv.unref = () => {};
      lastServer = srv;
      return srv;
    },
  };

  function dispatch(reqOpts = {}) {
    return new Promise((resolve) => {
      const req = new EventEmitter();
      req.method = reqOpts.method;
      req.url = reqOpts.url;
      req.headers = reqOpts.headers || {};
      req.destroyed = false;
      req.destroy = () => {
        req.destroyed = true;
      };

      const res = {
        statusCode: 0,
        headers: {},
        headersSent: Boolean(reqOpts.preSentHeaders),
        body: '',
        writeHead(status, headers) {
          this.statusCode = status;
          this.headers = headers || {};
          this.headersSent = true;
        },
        end(chunk) {
          if (chunk !== undefined && chunk !== null) {
            this.body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
          }
          resolve(res);
        },
      };

      activeHandler(req, res);

      queueMicrotask(() => {
        if (reqOpts.emitError) {
          req.emit('error', new Error('FAKE_REQ_ERR'));
          return;
        }
        if (Array.isArray(reqOpts.chunks)) {
          for (const ch of reqOpts.chunks) {
            if (req.destroyed) break;
            req.emit('data', ch);
          }
        }
        if (!req.destroyed && reqOpts.skipEnd !== true) {
          req.emit('end');
        }
      });
    });
  }

  return {
    httpModule,
    dispatch,
    getLastServer: () => lastServer,
    setListenBehavior: (b) => {
      nextListenBehavior = b;
    },
    setNextAddress: (a) => {
      nextAddress = a;
    },
    setCloseThrows: (v) => {
      closeThrows = v;
    },
    setDoubleCloseCallback: (v) => {
      doubleCloseCallback = v;
    },
  };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  crypto,
  childProcess,
  EventEmitter,
  normalizeOrigin,
  normalizePublicUrl,
  encodePairingCode,
  decodePairingCode,
  readRemoteBridgeConfigFile,
  writeRemoteBridgeConfigFileAtomic,
  createRemoteBridgeServer,
  checkAncestorSymlinks,
  readFileScopeSnapshot,
  readPluginFilesScopeSnapshot,
  writeFileScopeSnapshot,
  createConfigBridge,
  MAX_VAULT_FILE_BYTES,
  createSecretsVault,
  loadRawManifestsFromDir,
  createHostRuntimeController,
  initMain,
  isCommandOnPath,
  normalizeHostLocaleValue,
  readHostCliMetaFile,
  resolveBuildRemoteCommand,
  resolveServeRemoteCommand,
  readRemotePreferencesFile,
  isAddonEnabledInRemotePreferences,
  writeRemotePreferencesFileAtomic,
  readHostPreferencesFile,
  writeHostPreferencesFileAtomic,
  readRemoteBundleStatus,
  createHostAdminService,
  readSettingsFileSnapshot,
  writeSettingsFileSnapshot,
  createSettingsBridge,
  HOST_CLI_META_FILENAME,
  isValidExternalNodeBinary,
  waitForAckFileSync,
  createUpdateSurvivalHook,
  createRendererInjector,
  createHostOriginResolver,
  sha256Hex,
  snapshotPluginBundleInMemory,
  snapshotRendererBundleInMemory,
  executeInMemoryMainHookBundle,
  readVerifiedRendererBundle,
  loadVerifiedMainHookModule,
  createMainHookRunner,
  createNetFetchBroker,
  createNodeFileSystemPort,
  IPC_CHANNELS,
  MAIN_INIT_SYMBOL,
  LIFECYCLE_STATES,
  makeTmpDir,
  rmDirSafe,
  createFakeHttpServerModule,
};
