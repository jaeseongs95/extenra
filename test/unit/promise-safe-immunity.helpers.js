'use strict';

const assert = require('node:assert/strict');

const fs = require('node:fs');

const os = require('node:os');

const path = require('node:path');

const { execFile } = require('node:child_process');

const PROMISE_SAFE_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'promise-safe.js');

const PRIMORDIALS_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'primordials.js');

const KERNEL_BUNDLE_PATH = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'renderer', 'kernel-bundle.cjs');

const EVENT_BUS_PATH = path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'event-bus.js');

const SERVICE_BUS_POLICY_PATH = path.resolve(__dirname, '..', '..', 'src', 'core', 'service-bus-policy.js');

function runIsolatedNodeCjs(scriptSource, payload = {}) {
  return new Promise((resolve, reject) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
    const scriptPath = path.join(tmpDir, 'run.cjs');
    const payloadPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(payloadPath, JSON.stringify(payload), 'utf8');
    fs.writeFileSync(scriptPath, scriptSource, 'utf8');
    execFile(
      process.execPath,
      [scriptPath, payloadPath],
      { encoding: 'utf8', shell: false, timeout: 30000, maxBuffer: 8 * 1024 * 1024 },
      (err, stdout, stderr) => {
        try {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        } catch (rmErr) { if (rmErr && !['ENOENT', 'EBUSY', 'EPERM'].includes(rmErr.code)) throw rmErr; }
        if (err) {
          err.stdout = stdout;
          err.stderr = stderr;
          reject(err);
          return;
        }
        const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
        try {
          resolve(JSON.parse(lines[lines.length - 1] || '{}'));
        } catch (parseErr) {
          reject(new Error(`Failed to parse isolated output: ${parseErr.message}\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`));
        }
      }
    );
  });
}

module.exports = {
  assert,
  fs,
  os,
  path,
  execFile,
  PROMISE_SAFE_PATH,
  PRIMORDIALS_PATH,
  KERNEL_BUNDLE_PATH,
  EVENT_BUS_PATH,
  SERVICE_BUS_POLICY_PATH,
  runIsolatedNodeCjs,
};
