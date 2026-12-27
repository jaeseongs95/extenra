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

  // Assert @electron/asar is never loaded into require.cache on --help/-h/--version fast paths
  const probePath = path.join(dir, 'assert-no-asar.cjs');
  fs.writeFileSync(
    probePath,
    `'use strict';\nprocess.on('exit', () => {\n  for (const key of Object.keys(require.cache)) {\n    if (key.includes('@electron/asar') || key.includes('@electron\\\\asar')) {\n      process.stderr.write('ASAR_MUST_NOT_LOAD:' + key + '\\n');\n      process.exitCode = 99;\n    }\n  }\n});\n`,
    'utf8'
  );

  const helpOut = execFileSync(process.execPath, ['--require', probePath, BIN_PATH, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /Usage: extenra/);
  assert.match(helpOut, /--help, -h/);

  const hOut = execFileSync(process.execPath, ['--require', probePath, BIN_PATH, '-h'], { encoding: 'utf8' });
  assert.match(hOut, /Usage: extenra/);

  const verOut = execFileSync(process.execPath, ['--require', probePath, BIN_PATH, '--version'], { encoding: 'utf8' });
  assert.equal(verOut.trim(), require('../../package.json').version);

  for (const badArgs of [['--help', '--unknown'], ['--help', '--help'], ['--version', '--extra']]) {
    const res = spawnSync(process.execPath, [BIN_PATH, ...badArgs], { encoding: 'utf8' });
    assert.notEqual(res.status, 0, `expected non-zero exit for ${badArgs.join(' ')}`);
  }

  const fakeApp = {
    isReady: () => false,
    whenReady: () => new Promise(() => {}),
    on() {},
    removeListener() {},
  };
  const fakeSession = {
    defaultSession: {
      registerPreloadScript() {},
      unregisterPreloadScript() {},
      getPreloads: () => [],
      setPreloads() {},
    },
  };
  const fakeIpcMain = {
    handle() {},
    removeHandler() {},
    on() {},
    removeListener() {},
  };
  const ctrl = createHostRuntimeController(
    {
      profile: { id: 'test-profile' },
      addonsDir: path.join(dir, 'addons'),
      pluginsRootDir: path.join(dir, 'plugins'),
      trustPolicyPath: path.join(dir, 'trust-policy.json'),
    },
    { app: fakeApp, session: fakeSession, ipcMain: fakeIpcMain }
  );
  assert.equal(typeof ctrl.dispose, 'function');
  ctrl.dispose();
}));
