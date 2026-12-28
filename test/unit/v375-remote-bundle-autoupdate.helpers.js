'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const http = require('node:http');

const {
  createRemoteBridgeServer,
  readRemoteBridgeConfigFile,
  resolveRemoteBundleDescriptor,
  rewriteUserscriptForAutoUpdate,
} = require('../../src/runtime/main/remote-bridge-server');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const { createTestHost } = require('../../packages/sdk/src');

const { createHostSettingsUi } = require('../../src/runtime/renderer/host-settings-ui');

function httpRequestRaw(urlStr, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(urlStr);
    const req = http.request(
      {
        hostname: parsed.hostname,
        port: parsed.port,
        path: parsed.pathname + parsed.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

function makeFakeBundleDir(rootDir, { version = '3.7.4', body = 'console.log("REMOTE_BODY_V1");\n' } = {}) {
  fs.mkdirSync(rootDir, { recursive: true });
  const userscriptFile = 'sample-remote.user.js';
  const metaFile = 'sample-remote.meta.js';
  const userscriptPath = path.join(rootDir, userscriptFile);
  const metaPath = path.join(rootDir, metaFile);
  const metaHeader = [
    '// ==UserScript==',
    '// @name         Sample Remote Bundle',
    '// @namespace    https://example.invalid/ns',
    `// @version      ${version}`,
    '// @description  Bundle test fixture',
    '// @match        https://example.invalid/*',
    '// ==/UserScript==',
    '',
  ].join('\n');
  fs.writeFileSync(metaPath, metaHeader, 'utf8');
  fs.writeFileSync(userscriptPath, `${metaHeader}\n${body}`, 'utf8');
  fs.writeFileSync(
    path.join(rootDir, 'build-manifest.json'),
    JSON.stringify({
      schemaVersion: 1,
      mode: 'packed',
      buildSha8: 'cafebabe',
      buildSha256: 'cafebabe'.repeat(8),
      userscript: {
        file: userscriptFile,
        metaFile,
      },
      files: {
        [userscriptFile]: '111',
        [metaFile]: '222',
      },
    }),
    'utf8'
  );
  return { userscriptFile, metaFile, userscriptPath, metaPath };
}

function findByAttr(rootEl, attr, val) {
  const queue = [rootEl];
  while (queue.length > 0) {
    const n = queue.shift();
    if (n && typeof n.getAttribute === 'function' && n.getAttribute(attr) === val) return n;
    for (const c of (n && n.children) || []) queue.push(c);
  }
  return null;
}

module.exports = {
  assert,
  fs,
  os,
  path,
  http,
  createRemoteBridgeServer,
  readRemoteBridgeConfigFile,
  resolveRemoteBundleDescriptor,
  rewriteUserscriptForAutoUpdate,
  createHostAdminService,
  createTestHost,
  createHostSettingsUi,
  httpRequestRaw,
  makeFakeBundleDir,
  findByAttr,
};
