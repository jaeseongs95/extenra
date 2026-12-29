'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { spawnSync } = require('node:child_process');

const { createLoopbackPortAllocator } = require('../../src/runtime/main/loopback-port-allocator');

const { createHostAdminService } = require('../../src/runtime/main/host-admin-service');

const {
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
} = require('../../packages/sdk/bin/ag-addon');

const bundledAcorn = require('../../packages/sdk/dist/acorn.cjs');

const LINK_DIR_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function rmSafe(dirPath) {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch (_err) {
    // best-effort cleanup
  }
}

function runProbeInIsolatedProcess(code) {
  const dir = makeTmpDir('extenra-probe-');
  const file = path.join(dir, 'probe.cjs');
  const source = [
    "'use strict';",
    'let hit = false;',
    'const el = {',
    "  setAttribute(name) { const n = String(name).toLowerCase(); if (n.startsWith('on') || n === 'srcdoc') hit = true; },",
    '};',
    "Object.defineProperty(el, 'innerHTML', { configurable: true, set() { hit = true; } });",
    'const p = "<b>x</b>";',
    'const x = "<b>x</b>";',
    'const y = "<b>x</b>";',
    'const atob = (s) => Buffer.from(s, "base64").toString("latin1");',
    'const setTimeout = (cb) => { if (typeof cb === "string") hit = true; };',
    'const document = { write() { hit = true; }, createElement(t) { if (String(t).toLowerCase() === "script") hit = true; return el; } };',
    '{',
    code,
    '}',
    'process.stdout.write(JSON.stringify({ hit }));',
  ].join('\n');
  try {
    fs.writeFileSync(file, source, 'utf8');
    const res = spawnSync(process.execPath, [file], { encoding: 'utf8', timeout: 5000 });
    if (res.status !== 0) throw new Error(`Probe exited ${res.status}: ${res.stderr}`);
    return Boolean(JSON.parse(res.stdout).hit);
  } finally {
    rmSafe(dir);
  }
}

function assertBothModes(code, expectedOk, label) {
  const ac = scanUnsafeSinksAst(code);
  assert.equal(ac.ok, expectedOk, `Acorn expected ok=${expectedOk} for ${label}: ${JSON.stringify(ac.violations)}`);
  return { ac };
}

module.exports = {
  assert,
  fs,
  os,
  path,
  spawnSync,
  createLoopbackPortAllocator,
  createHostAdminService,
  isUnsafeSdkPath,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  bundledAcorn,
  LINK_DIR_TYPE,
  makeTmpDir,
  rmSafe,
  runProbeInIsolatedProcess,
  assertBothModes,
};
