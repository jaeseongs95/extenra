'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const zlib = require('node:zlib');

const crypto = require('node:crypto');

const { EventEmitter } = require('node:events');

const {
  ALLOWED_GITHUB_DOWNLOAD_HOSTS,
  parseGitHubRepoUrl,
  validateAllowedGitHubUrl,
  requestGitHubUrl,
  extractTarGzSafe,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { initMain } = require('../../src/runtime/main/init-main');

const { createRendererInjector } = require('../../src/runtime/main/renderer-injector');

const { wrapHostBridgePort } = require('../../src/runtime/renderer/host-bridge-port');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

const { IPC_CHANNELS } = require('../../src/runtime/shared/constants');

const { createCliApp } = require('../../src/cli/main');

const { createElectronAddonStorePort } = require('../../src/adapters/electron/electron-addon-store-port');

const { createElectronHostLifecyclePort } = require('../../src/adapters/electron/electron-host-lifecycle-port');

const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');

const { createTestHost } = require('../../packages/sdk/src');

function sha256(bufOrStr) {
  return crypto.createHash('sha256').update(bufOrStr).digest('hex');
}

function makeTarHeader({ name, size = 0, typeflag = '0', prefix = '' }) {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(name.slice(0, 100), 0, 'utf8');
  hdr.write('0000644\0', 100, 'ascii');
  hdr.write('0000000\0', 108, 'ascii');
  hdr.write('0000000\0', 116, 'ascii');
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'ascii');
  hdr.write('00000000000\0', 136, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr.write(typeflag, 156, 'ascii');
  hdr.write('ustar\0', 257, 'ascii');
  hdr.write('00', 263, 'ascii');
  if (prefix) hdr.write(prefix.slice(0, 155), 345, 'utf8');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'ascii');
  return hdr;
}

function buildTarGz(entries) {
  const chunks = [];
  for (const ent of entries) {
    const data = ent.content !== undefined ? (Buffer.isBuffer(ent.content) ? ent.content : Buffer.from(ent.content, 'utf8')) : Buffer.alloc(0);
    chunks.push(
      makeTarHeader({
        name: ent.name,
        size: ent.typeflag === '5' ? 0 : data.length,
        typeflag: ent.typeflag || '0',
        prefix: ent.prefix || '',
      })
    );
    if (ent.typeflag !== '5' && data.length > 0) {
      chunks.push(data);
      const rem = data.length % 512;
      if (rem !== 0) chunks.push(Buffer.alloc(512 - rem, 0));
    }
  }
  chunks.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(chunks));
}

function buildPaxRecord(key, value) {
  const body = ` ${key}=${value}\n`;
  let totalLen = body.length + String(body.length).length;
  while (`${totalLen}${body}`.length !== totalLen) {
    totalLen = `${totalLen}${body}`.length;
  }
  return Buffer.from(`${totalLen}${body}`, 'utf8');
}

function createFakeHttps(responderFn) {
  return {
    request(options, cb) {
      const req = new EventEmitter();
      req.destroyed = false;
      req.destroy = (err) => {
        req.destroyed = true;
        if (err) queueMicrotask(() => req.emit('error', err));
      };
      req.end = () => {
        queueMicrotask(() => {
          responderFn(options, req, cb);
        });
      };
      return req;
    },
  };
}

function emitHttpsResponse(cb, { statusCode = 200, headers = {}, chunks = [] }) {
  const res = new EventEmitter();
  res.statusCode = statusCode;
  res.headers = headers;
  res.resume = () => {};
  cb(res);
  queueMicrotask(() => {
    for (const c of chunks) res.emit('data', c);
    res.emit('end');
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  zlib,
  crypto,
  EventEmitter,
  ALLOWED_GITHUB_DOWNLOAD_HOSTS,
  parseGitHubRepoUrl,
  validateAllowedGitHubUrl,
  requestGitHubUrl,
  extractTarGzSafe,
  installAddonFromGitHub,
  createHostAdminService,
  initMain,
  createRendererInjector,
  wrapHostBridgePort,
  createHostSettingsUi,
  IPC_CHANNELS,
  createCliApp,
  createElectronAddonStorePort,
  createElectronHostLifecyclePort,
  ANTIGRAVITY_HOST_PROFILE,
  createTestHost,
  sha256,
  makeTarHeader,
  buildTarGz,
  buildPaxRecord,
  createFakeHttps,
  emitHttpsResponse,
};
