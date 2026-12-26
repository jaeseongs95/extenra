'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const { createHostRuntimeController } = require('../../src/runtime/main/init-main');

function veridgerKind() {}
function veridgerCase(id, fn) { return typeof id === 'function' ? id : fn; }
veridgerKind('CLI');

const BIN_PATH = path.resolve(__dirname, '..', '..', 'bin', 'addon-host.js');

test('host CLI serves --help and --version without loading @electron/asar, rejects duplicate/extra flags, and init-main disposes cleanly', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0056', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-cli-0dep-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));

  // Block @electron/asar loading inside child Node process to prove zero-dep fast path
  const blockerPath = path.join(dir, 'block-asar.cjs');
  fs.writeFileSync(
    blockerPath,
    `'use strict';\nconst Module = require('node:module');\nconst orig = Module._resolveFilename;\nModule._resolveFilename = function (req, parent, isMain, opts) { if (req === '@electron/asar') throw new Error('ASAR_MUST_NOT_LOAD'); return orig.call(this, req, parent, isMain, opts); };\n`,
    'utf8'
  );

  const helpOut = execFileSync(process.execPath, ['--require', blockerPath, BIN_PATH, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /Usage: extenra/);
  assert.match(helpOut, /--help, -h/);

  const hOut = execFileSync(process.execPath, ['--require', blockerPath, BIN_PATH, '-h'], { encoding: 'utf8' });
  assert.match(hOut, /Usage: extenra/);

  const verOut = execFileSync(process.execPath, ['--require', blockerPath, BIN_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(verOut.trim(), require('../../package.json').version);

  for (const badArgs of [['--help', '--unknown'], ['--help', '--help'], ['--version', '--extra']]) {
    const res = spawnSync(process.execPath, [BIN_PATH, ...badArgs], { encoding: 'utf8' });
    assert.notEqual(res.status, 0, `expected non-zero exit for ${badArgs.join(' ')}`);
  }

  const ctrl = createHostRuntimeController({
    profile: { id: 'test-profile' },
    pluginsDir: path.join(dir, 'plugins'),
    stateDir: path.join(dir, 'state'),
  });
  assert.equal(typeof ctrl.dispose, 'function');
  ctrl.dispose();
}));
