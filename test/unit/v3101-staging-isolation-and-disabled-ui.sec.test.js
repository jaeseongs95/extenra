'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  os,
  path,
  PLUGIN_SYNC_WORK_DIR,
  resolvePluginSyncTempRoot,
  syncPluginDirectoryPreservingData,
  LINK_TYPE_DIR,
} = require('./v3101-staging-isolation-and-disabled-ui.helpers');
veridgerKind('SEC');

test('TC-V3101-02: resolvePluginSyncTempRoot enforces symlink/junction/UNC/lock-release and cross-device/read-only/shared-tmp boundaries', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0018', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-v3101-temproot-'));
  try {
    const configDir = path.join(root, 'cfg');
    const pluginsDir = path.join(configDir, 'plugins');
    fs.mkdirSync(pluginsDir, { recursive: true });

    const stagedSrc = path.join(root, 'staged');
    fs.mkdirSync(stagedSrc, { recursive: true });
    fs.writeFileSync(path.join(stagedSrc, 'index.js'), 'ok\n', 'utf8');

    // 1. Explicit tempRootDir works when safe, rejects mixed-slash UNC & NTFS junction without leaking sync lock
    const customTemp = path.join(root, 'custom-sync-work');
    const resolvedExplicit = resolvePluginSyncTempRoot(pluginsDir, { tempRootDir: customTemp });
    assert.equal(resolvedExplicit, path.resolve(customTemp));

    assert.throws(
      () => resolvePluginSyncTempRoot('\\/evil.example/share/plugins'),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    assert.throws(
      () => resolvePluginSyncTempRoot(pluginsDir, { tempRootDir: '\\/evil.example/share/sync' }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    const outsideDir = path.join(root, 'outside');
    fs.mkdirSync(outsideDir, { recursive: true });
    const juncWorkDir = path.join(configDir, PLUGIN_SYNC_WORK_DIR);
    fs.symlinkSync(outsideDir, juncWorkDir, LINK_TYPE_DIR);

    await assert.rejects(
      () => syncPluginDirectoryPreservingData(stagedSrc, path.join(pluginsDir, 'plug-a')),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    // Sync lock must NOT leak when tempRootDir validation fails
    assert.deepEqual(fs.readdirSync(pluginsDir), []);
    fs.rmSync(juncWorkDir, { recursive: true, force: true });

    // 2. Regular file planted at .extenra-plugin-sync also fails closed
    fs.writeFileSync(juncWorkDir, 'not-a-dir', 'utf8');
    assert.throws(
      () => resolvePluginSyncTempRoot(pluginsDir),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    fs.unlinkSync(juncWorkDir);

    // 3. Post-mkdir TOCTOU symlink replacement fails closed
    let lstatCalls = 0;
    assert.throws(
      () =>
        resolvePluginSyncTempRoot(pluginsDir, {
          fsSync: {
            ...fs,
            mkdirSync() {},
            lstatSync(p) {
              if (path.resolve(p) === path.resolve(juncWorkDir)) {
                lstatCalls += 1;
                if (lstatCalls === 1) {
                  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
                }
                return { isSymbolicLink: () => true, isDirectory: () => false };
              }
              return fs.lstatSync(p);
            },
          },
        }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );

    // 4. EACCES / EROFS on grandParent falls back cleanly to parentDir
    const roFallback = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        mkdirSync(p, o) {
          if (path.resolve(p) === path.resolve(juncWorkDir)) {
            throw Object.assign(new Error('EROFS'), { code: 'EROFS' });
          }
          return fs.mkdirSync(p, o);
        },
      },
    });
    assert.equal(roFallback, path.resolve(pluginsDir));

    // 5. Cross-filesystem mountpoint (different non-zero st.dev) cleans candidateRoot & falls back to parentDir
    const xdevFallback = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        lstatSync(p) {
          const st = fs.lstatSync(p);
          const resolved = path.resolve(p);
          if (resolved === path.resolve(pluginsDir)) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 101 });
          }
          if (resolved === path.resolve(juncWorkDir)) {
            return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 202 });
          }
          return st;
        },
      },
    });
    assert.equal(xdevFallback, path.resolve(pluginsDir));
    assert.equal(fs.existsSync(juncWorkDir), false);

    // 6. Direct child of os.tmpdir() avoids creating shared .extenra-plugin-sync in os.tmpdir();
    //    dev=0 stat & unresolvable realpathSync(os.tmpdir()) preserve sibling staging safely
    assert.equal(resolvePluginSyncTempRoot(root), path.resolve(root));
    const devZeroResolved = resolvePluginSyncTempRoot(pluginsDir, {
      fsSync: {
        ...fs,
        realpathSync() {
          throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
        },
        lstatSync(p) {
          const st = fs.lstatSync(p);
          return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { dev: 0 });
        },
      },
    });
    assert.equal(devZeroResolved, path.resolve(juncWorkDir));
    fs.rmdirSync(juncWorkDir);

    // 7. Unsafe stagedDir & post-mkdirSync ancestor junction race in syncPluginDirectoryPreservingData fail closed
    await assert.rejects(
      () => syncPluginDirectoryPreservingData('\\/evil.example/share/staged', path.join(pluginsDir, 'plug-u')),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
    const raceParent = path.join(root, 'race-parent');
    await assert.rejects(
      () =>
        syncPluginDirectoryPreservingData(stagedSrc, path.join(raceParent, 'plug-r'), {
          fsSync: {
            ...fs,
            mkdirSync(p, o) {
              if (path.resolve(p) === path.resolve(raceParent)) {
                fs.symlinkSync(outsideDir, raceParent, LINK_TYPE_DIR);
                return;
              }
              return fs.mkdirSync(p, o);
            },
          },
        }),
      /ERR_PLUGIN_DIR_NON_REGULAR_OR_SYMLINK/
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 40 });
  }
}));
