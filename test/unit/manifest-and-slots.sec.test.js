'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  validateAddonManifest,
  createNodeFileSystemPort,
  STATUSBAR_MANIFEST,
} = require('./manifest-and-slots.helpers');
veridgerKind('SEC');

test('TC-004: path traversal, absolute paths, and <pluginsRoot>/<pluginId> symlink escape are rejected', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0001', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'addon-host-manifest-'));
  const nodeFsPort = createNodeFileSystemPort();
  try {
    const pluginsRoot = path.join(dir, 'plugins');
    const pluginDir = path.join(pluginsRoot, 'antigravity-statusbar');
    fs.mkdirSync(path.join(pluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(pluginDir, 'src', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'escape.js'), 'module.exports = function activate() {};\n', 'utf8');

    // P2: checkFilesExist:true without fsPort must fail closed explicitly
    const noPortRes = validateAddonManifest(STATUSBAR_MANIFEST, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
    });
    assert.equal(noPortRes.ok, false);
    assert.equal(noPortRes.reason, 'ERR_FS_PORT_REQUIRED');

    const okRes = validateAddonManifest(STATUSBAR_MANIFEST, {
      pluginsRootDir: pluginsRoot,
      checkFilesExist: true,
      fsPort: nodeFsPort,
    });
    assert.equal(okRes.ok, true);

    const traversal = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: 'src', entryFile: '../../escape.js', format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(traversal.ok, false);
    assert.equal(traversal.reason, 'ERR_RENDERER_BUNDLE_ENTRY_ESCAPE');

    const rootTraversal = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: '../../outside', entryFile: 'index.js', format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(rootTraversal.ok, false);
    assert.equal(rootTraversal.reason, 'ERR_BUNDLE_UNSAFE_PATH');

    const abs = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, entry: { rendererBundle: { rootDir: 'src', entryFile: path.join(dir, 'escape.js'), format: 'cjs' }, mainHookScript: null } },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(abs.ok, false);
    assert.equal(abs.reason, 'ERR_BUNDLE_UNSAFE_PATH');

    // symlinked <pluginsRoot>/<pluginId> pointing outside pluginsRoot must be rejected
    const outsidePluginDir = path.join(dir, 'outside-evil-plugin');
    fs.mkdirSync(path.join(outsidePluginDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(outsidePluginDir, 'src', 'index.js'), 'module.exports = function activate() {};\n', 'utf8');
    const symlinkDir = path.join(pluginsRoot, 'symlink-escape-plugin');
    fs.symlinkSync(outsidePluginDir, symlinkDir, 'junction');

    const symRes = validateAddonManifest(
      { ...STATUSBAR_MANIFEST, pluginId: 'symlink-escape-plugin' },
      { pluginsRootDir: pluginsRoot, checkFilesExist: true, fsPort: nodeFsPort }
    );
    assert.equal(symRes.ok, false);
    assert.equal(symRes.reason, 'ERR_BUNDLE_SYMLINK_ESCAPE');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}));
