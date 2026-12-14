'use strict';

/**
 * Remote Web Adapter public barrel exports (v2.3.0).
 */

const originGuard = require('./origin-guard');
const trustedTypesGuard = require('./trusted-types-guard');
const domGuard = require('./dom-guard');
const remoteHostTransport = require('./remote-host-transport');
const remoteHostBridge = require('./remote-host-bridge');
const addonCollector = require('./addon-collector');
const remoteBootstrap = require('./remote-bootstrap');
const extensionManifest = require('./extension-manifest');
const qrAscii = require('./qr-ascii');
const remoteLanServer = require('./remote-lan-server');

const remoteWebExports = {};
for (const mod of [
  originGuard,
  trustedTypesGuard,
  domGuard,
  remoteHostTransport,
  remoteHostBridge,
  addonCollector,
  remoteBootstrap,
  extensionManifest,
  qrAscii,
  remoteLanServer,
]) {
  for (const key of Object.getOwnPropertyNames(mod)) {
    const desc = Object.getOwnPropertyDescriptor(mod, key);
    if (desc) {
      Object.defineProperty(remoteWebExports, key, desc);
    }
  }
}

module.exports = Object.freeze(remoteWebExports);
