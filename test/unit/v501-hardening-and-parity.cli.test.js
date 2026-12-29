'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { cmdInit, cmdCheck } = require('../../packages/sdk/bin/ag-addon');
veridgerKind('CLI');

test(
  'TC-CLI-0054: ag-addon cmdCheck rejects hardlinked rendererScript',
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0054', (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v501-cli-hl-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
    const hlDir = path.join(tmpDir, 'hl-addon');
    assert.equal(cmdInit(hlDir, 'hl-addon').ok, true);
    const alias = path.join(hlDir, 'src', 'alias.js');
    try {
      fs.linkSync(path.join(hlDir, 'src', 'index.js'), alias);
    } catch (err) {
      if (err && (err.code === 'EPERM' || err.code === 'EACCES')) {
        t.skip('Hardlink creation requires permission on this filesystem');
        return;
      }
      throw err;
    }
    const res = cmdCheck(hlDir);
    assert.equal(res.ok, false);
  })
);
