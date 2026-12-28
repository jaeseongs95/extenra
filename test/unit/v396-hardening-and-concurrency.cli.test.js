'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { assert, fs, path, REPO_ROOT } = require('./v396-hardening-and-concurrency.helpers');
veridgerKind('CLI');

test('TC-V396-08: addon-release.yml rejects empty string addon-dir, pins Node 24 upload-artifact, and uses lockfile-installed SDK CLI', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-CLI-0040', () => {
  const wf = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'templates', 'addon-release.yml'), 'utf8');
  assert.ok(wf.includes('""|-*|/*|..|../*|*/..|*/../*'));
  assert.ok(wf.includes('timeout-minutes:'));
  assert.ok(wf.includes('npm ci'));
  assert.ok(wf.includes('npm exec --no -- extenra-addon check -- "$ADDON_DIR"'));
  assert.ok(wf.includes('npm exec --no -- extenra-addon pack -- "$ADDON_DIR"'));
  assert.ok(wf.includes('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9'));
  assert.equal(wf.includes('npx --yes @extenra/sdk'), false);
}));
