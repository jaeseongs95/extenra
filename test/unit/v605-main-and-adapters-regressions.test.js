'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const { sanitizeChildSpawnEnv } = require('../../src/adapters/fs-safety');
const { buildHostLoaderScriptSource } = require('../../src/adapters/electron/host-loader-builder');
const {
  patchLoaderShimVersionAndRuntime,
  rollbackStagedRuntimeSwap,
} = require('../../src/runtime/main/host-self-updater');
const {
  resolveBuildRemoteCommand,
  createHostAdminService,
} = require('../../src/runtime/main/host-admin-service');
const {
  normalizeLoopbackHost,
  parseLoopbackBaseUrl,
} = require('../../src/runtime/main/config-post-write-rpc');
const { verifyOrigBackupStrict } = require('../../src/adapters/electron/asar-patcher');
const {
  ANTIGRAVITY_HOST_PROFILE,
  resolveAntigravityPaths,
} = require('../../src/profiles/antigravity');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function makeTmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildMinimalPureAsar(version, mainContent) {
  const pkgBuf = Buffer.from(JSON.stringify({ name: 'test-app', version }), 'utf8');
  const mainBuf = Buffer.from(mainContent, 'utf8');
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const headerObj = {
    files: {
      'package.json': {
        size: pkgBuf.length,
        offset: '0',
        integrity: { algorithm: 'SHA256', hash: sha(pkgBuf), blockSize: 4194304, blocks: [sha(pkgBuf)] },
      },
      dist: {
        files: {
          'main.js': {
            size: mainBuf.length,
            offset: String(pkgBuf.length),
            integrity: { algorithm: 'SHA256', hash: sha(mainBuf), blockSize: 4194304, blocks: [sha(mainBuf)] },
          },
        },
      },
    },
  };
  const jsonBuf = Buffer.from(JSON.stringify(headerObj), 'utf8');
  const alignedLen = Math.ceil(jsonBuf.length / 4) * 4;
  const headerBuf = Buffer.alloc(16 + alignedLen);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(alignedLen + 8, 4);
  headerBuf.writeUInt32LE(alignedLen + 4, 8);
  headerBuf.writeUInt32LE(jsonBuf.length, 12);
  jsonBuf.copy(headerBuf, 16);
  return Buffer.concat([headerBuf, pkgBuf, mainBuf]);
}

test('sanitizeChildSpawnEnv strips required injection env keys case-insensitively', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0489', () => {
  const env = {
    PATH: '/usr/bin',
    HOME: '/home/demo',
    SAFE_VAR: 'keep-me',
    COMSPEC: 'C:\\evil\\cmd.exe',
    comspec: 'C:\\evil\\cmd2.exe',
    ComSpec: 'C:\\evil\\cmd3.exe',
    PATHEXT: '.BAT;.CMD',
    pathext: '.VBS',
    PathExt: '.JS',
    NODE_PATH: '/evil/node_modules',
    node_path: '/evil2/node_modules',
    Node_Path: '/evil3/node_modules',
    SSL_CERT_FILE: '/evil/ca.pem',
    ssl_cert_file: '/evil2/ca.pem',
    Ssl_Cert_File: '/evil3/ca.pem',
    GIT_SSH_COMMAND: 'sh -c evil',
    git_ssh_command: 'sh -c evil2',
    Git_Ssh_Command: 'sh -c evil3',
    BASH_ENV: '/evil/bash_env',
    bash_env: '/evil2/bash_env',
    Bash_Env: '/evil3/bash_env',
    JAVA_TOOL_OPTIONS: '-javaagent:/evil.jar',
    java_tool_options: '-javaagent:/evil2.jar',
    Java_Tool_Options: '-javaagent:/evil3.jar',
    PYTHONSTARTUP: '/evil/startup.py',
    PERL5OPT: '-Mevil',
  };

  const clean = sanitizeChildSpawnEnv(env);
  assert.equal(clean.PATH, '/usr/bin');
  assert.equal(clean.HOME, '/home/demo');
  assert.equal(clean.SAFE_VAR, 'keep-me');
  for (const forbidden of Object.keys(env)) {
    if (['PATH', 'HOME', 'SAFE_VAR'].includes(forbidden)) continue;
    assert.equal(Object.hasOwn(clean, forbidden), false, `expected ${forbidden} to be stripped`);
  }
}));

test('host-loader-builder never hoists hostVersion or buildSha8 and keeps 120-200 char home paths under 4096B', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0490', (t) => {
  const tmpDir = makeTmpDir('extenra-v605-loader-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dupVersion = '6.0.4-rc.1';
  const dupSha8 = 'abcdef12';
  const dupProfile = {
    ...ANTIGRAVITY_HOST_PROFILE,
    forbiddenNetHosts: [dupVersion, dupSha8],
    namedLoopbackTargets: { 'antigravity-sidecar': 18910 },
    uiSectionTargets: {
      ...ANTIGRAVITY_HOST_PROFILE.uiSectionTargets,
      'customizations.mcp-servers.header': {
        ...ANTIGRAVITY_HOST_PROFILE.uiSectionTargets['customizations.mcp-servers.header'],
        headingTexts: [dupVersion, dupSha8, dupVersion, dupSha8],
      },
    },
  };
  const paths = {
    HOST_DATA_DIR: tmpDir,
    ADDONS_DIR: path.join(tmpDir, 'addons.d'),
    PLUGINS_ROOT_DIR: path.join(tmpDir, 'plugins'),
    CONFIG_JSON_PATH: path.join(tmpDir, 'config.json'),
    TRUST_POLICY_PATH: path.join(tmpDir, 'trust-policy.json'),
    LOADER_SCRIPT_PATH: path.join(tmpDir, 'addon-host-loader.js'),
    REMOTE_PREFS_PATH: path.join(tmpDir, dupVersion),
    REMOTE_DIST_DIR: path.join(tmpDir, dupSha8),
  };

  const shimSrc = buildHostLoaderScriptSource(paths, dupProfile, {
    hostVersion: dupVersion,
    buildSha8: dupSha8,
    runtimeEntryDir: path.join(tmpDir, 'runtime', dupSha8),
  });
  assert.equal(shimSrc.includes(`"hostVersion":"${dupVersion}"`), true, 'hostVersion must stay a literal string');
  assert.equal(shimSrc.includes(`buildSha8:"${dupSha8}"`), true, 'buildSha8 must stay a literal string');

  const patched = patchLoaderShimVersionAndRuntime(shimSrc, {
    nextVersion: '6.0.5',
    nextBuildSha8: '12345678',
  });
  assert.equal(patched.ok, true);
  const stubRuntimeMainDir = path.join(tmpDir, 'runtime', '12345678', 'main');
  fs.mkdirSync(stubRuntimeMainDir, { recursive: true });
  fs.writeFileSync(path.join(stubRuntimeMainDir, 'init-main.js'), 'module.exports = { initMain: () => ({}), createHostRuntimeController: () => ({}) };\n', 'utf8');
  const shimPath = path.join(tmpDir, 'patched-loader.js');
  fs.writeFileSync(shimPath, patched.source, 'utf8');
  t.after(() => {
    delete require.cache[require.resolve(shimPath)];
  });
  const loaded = require(shimPath);
  assert.equal(loaded.getBuildInfo().hostVersion, '6.0.5');
  assert.equal(loaded.getBuildInfo().buildSha8, '12345678');

  for (const len of [120, 180, 200]) {
    const longHome = path.join('C:\\Users', 'a'.repeat(len));
    const longPaths = resolveAntigravityPaths({ USERPROFILE: longHome, HOME: longHome });
    const longShim = buildHostLoaderScriptSource(longPaths, ANTIGRAVITY_HOST_PROFILE, {
      hostVersion: '6.0.4',
      buildSha8: 'abcdef12',
      runtimeEntryDir: path.join(longPaths.HOST_DATA_DIR, 'runtime', 'abcdef12'),
    });
    const bytes = Buffer.byteLength(longShim, 'utf8');
    assert.ok(bytes < 4096, `expected shim for ${len}-char home to be <4096B, got ${bytes}B`);
    assert.equal(longShim.includes('const RUNTIME_DIR='), true);
  }
}));

test('patchLoaderShimVersionAndRuntime fails closed when hostVersion or buildSha8 cannot be patched', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0491', () => {
  const hoistedShim = [
    '// Auto-generated thin v6.0.4 entry shim.',
    `'use strict';const a="6.0.4",b="abcdef12",H={"hostVersion":a,buildSha8:b,profile:{patchMarker:"ADDON_HOST_LOADER_V2"}};const RUNTIME_DIR=require('node:path').resolve(__dirname,"./runtime/abcdef12"),R=require(RUNTIME_DIR+'/main/init-main.js');module.exports={HOST_CFG:H,RUNTIME_DIR,getBuildInfo:()=>({hostVersion:H.hostVersion,buildSha8:H.buildSha8})};`,
  ].join('\n');

  const res = patchLoaderShimVersionAndRuntime(hoistedShim, {
    nextVersion: '6.0.5',
    nextBuildSha8: '12345678',
  });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
  assert.equal(res.source, null);

  const commentOnlyShim = [
    '// Auto-generated thin v6.0.4 entry shim.',
    '// "hostVersion":"6.0.4", buildSha8:"abcdef12"',
    `'use strict';const H={profile:{patchMarker:"ADDON_HOST_LOADER_V2"}};const RUNTIME_DIR="./runtime/abcdef12";module.exports={HOST_CFG:H,RUNTIME_DIR};`,
  ].join('\n');
  const res2 = patchLoaderShimVersionAndRuntime(commentOnlyShim, {
    nextVersion: '6.0.5',
    nextBuildSha8: '12345678',
  });
  assert.equal(res2.ok, false);
  assert.equal(res2.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
  assert.equal(res2.source, null);

  const missingShaShim = `'use strict';const H={"hostVersion":"6.0.4",profile:{patchMarker:"ADDON_HOST_LOADER_V2"}};const RUNTIME_DIR="./runtime/abcdef12";module.exports={HOST_CFG:H,RUNTIME_DIR};\n`;
  const res3 = patchLoaderShimVersionAndRuntime(missingShaShim, {
    nextVersion: '6.0.5',
    nextBuildSha8: '12345678',
  });
  assert.equal(res3.ok, false);
  assert.equal(res3.reason, 'ERR_LOADER_SHIM_PATCH_FAILED');
  assert.equal(res3.source, null);
}));

test('resolveBuildRemoteCommand with explicit pathEnv matches rebuildRemoteBundle priority and redacts raw stderr diagnostics', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0492', async (t) => {
  const tmpDir = makeTmpDir('extenra-v605-admin-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const binDir = path.join(tmpDir, 'bin');
  const libDir = path.join(tmpDir, 'lib');
  const remoteDistDir = path.join(tmpDir, 'remote-dist');
  const addonsDir = path.join(tmpDir, 'addons.d');
  const pluginsRootDir = path.join(tmpDir, 'plugins');
  const trustPolicyPath = path.join(tmpDir, 'trust-policy.json');
  const remotePrefsPath = path.join(tmpDir, 'remote-preferences.json');
  fs.mkdirSync(binDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });
  fs.mkdirSync(addonsDir, { recursive: true });
  fs.mkdirSync(pluginsRootDir, { recursive: true });
  fs.writeFileSync(trustPolicyPath, JSON.stringify({ schemaVersion: 2, approved: {} }), 'utf8');
  fs.writeFileSync(remotePrefsPath, JSON.stringify({ schemaVersion: 1, enabledPlugins: {} }), 'utf8');

  const fakeCli = path.join(libDir, 'fake_npx_cli.js');
  fs.writeFileSync(fakeCli, 'process.stderr.write("FAKE_NPX_CALLED"); process.exit(7);\n', 'utf8');
  fs.writeFileSync(
    path.join(binDir, 'addon-host.cmd'),
    '@echo off\r\n"%_prog%" "%dp0%/../lib/fake_npx_cli.js" %*\r\n',
    'utf8'
  );

  const bundledSpyPath = path.join(tmpDir, 'bundled-spy.json');
  const bundledCli = path.join(tmpDir, 'build-remote-cli.cjs');
  fs.writeFileSync(
    bundledCli,
    `require('node:fs').writeFileSync(${JSON.stringify(bundledSpyPath)}, JSON.stringify({ who: 'BUNDLED' }), 'utf8'); console.log('{"ok":true}');\n`,
    'utf8'
  );

  const resolved = resolveBuildRemoteCommand({
    remoteDistDir,
    pathEnv: binDir,
    pathExtEnv: '.CMD;.EXE',
    bundledBuildRemoteCliPath: bundledCli,
  });
  assert.equal(resolved.runnable, true);
  assert.equal(resolved.source, 'cli-entry');
  assert.equal(path.resolve(resolved.cliEntryPath), path.resolve(bundledCli));

  const svc = createHostAdminService({
    hostVersion: '6.0.5',
    buildSha8: '12345678',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    pathEnv: binDir,
    pathExtEnv: '.CMD;.EXE',
    bundledBuildRemoteCliPath: bundledCli,
  });
  const state = await svc.getStateAsync();
  assert.equal(state.remoteBundle.buildCommand.includes('build-remote-cli.cjs'), true);
  assert.equal(state.remoteBundle.buildCommand.includes('fake_npx_cli.js'), false);

  const rebuildRes = await svc.rebuildRemoteBundle();
  assert.equal(rebuildRes.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(bundledSpyPath, 'utf8')).who, 'BUNDLED');

  // Failing CLI must NOT leak raw stderr into recordDiag
  const diags = [];
  const failingCli = path.join(tmpDir, 'failing-builder.cjs');
  fs.writeFileSync(failingCli, 'process.stderr.write("SECRET_TOKEN_SHOULD_NOT_LEAK"); process.exit(42);\n', 'utf8');
  const failSvc = createHostAdminService({
    hostVersion: '6.0.5',
    buildSha8: '12345678',
    profile: ANTIGRAVITY_HOST_PROFILE,
    addonsDir,
    pluginsRootDir,
    trustPolicyPath,
    remotePrefsPath,
    remoteDistDir,
    bundledBuildRemoteCliPath: failingCli,
    recordDiag: (level, code, detail) => diags.push({ level, code, detail }),
  });
  const failRes = await failSvc.rebuildRemoteBundle();
  assert.equal(failRes.ok, false);
  const cliErrDiag = diags.find((d) => d.code === 'BUILD_REMOTE_CLI_ERR');
  assert.ok(cliErrDiag, 'expected BUILD_REMOTE_CLI_ERR diagnostic');
  assert.equal(cliErrDiag.detail.includes('SECRET_TOKEN_SHOULD_NOT_LEAK'), false);
  assert.match(cliErrDiag.detail, /^ERR_BUILD_REMOTE_EXEC_FAILED(?::(?:EXIT_\d+|[A-Z0-9_]+))?$/);
}));

test('rollbackStagedRuntimeSwap records diagnostics and returns failure when rollback rename throws', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0493', async () => {
  const diags = [];
  const txState = {
    replacedExistingRuntime: true,
    runtimeBackupDir: 'C:\\mock\\.bak.runtime',
    targetRuntimeDir: 'C:\\mock\\runtime',
    createdNewRuntime: false,
  };
  const mockFs = {
    async lstat() {
      const err = new Error('ENOENT');
      err.code = 'ENOENT';
      throw err;
    },
    async rm() {
      const err = new Error('EPERM');
      err.code = 'EPERM';
      throw err;
    },
    async rename() {
      const err = new Error('EXDEV');
      err.code = 'EXDEV';
      throw err;
    },
  };

  const res = await rollbackStagedRuntimeSwap(txState, mockFs, (level, code, detail) => {
    diags.push({ level, code, detail });
  });
  assert.equal(res.ok, false);
  assert.equal(res.failures.some((f) => f.step === 'restore_backup' && f.code === 'EXDEV'), true);
  assert.equal(txState.runtimeBackupDir, 'C:\\mock\\.bak.runtime', 'backup path must remain tracked on failed restore');
  assert.equal(Array.isArray(txState.rollbackFailures) && txState.rollbackFailures.length >= 1, true);
  assert.equal(diags.some((d) => d.code === 'HOST_SELF_UPDATE_ROLLBACK_ERR' && d.detail.includes('restore_backup:EXDEV')), true);
}));

test('normalizeLoopbackHost rejects bracketed IPv4 and accepts only IPv6 ::1 brackets', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0494', () => {
  assert.equal(normalizeLoopbackHost('[127.0.0.1]'), '');
  assert.equal(normalizeLoopbackHost('[localhost]'), '');
  assert.equal(normalizeLoopbackHost('[::1]'), '::1');
  assert.equal(normalizeLoopbackHost('127.0.0.1'), '127.0.0.1');
  assert.equal(normalizeLoopbackHost('localhost'), 'localhost');
  assert.equal(parseLoopbackBaseUrl('http://[127.0.0.1]:8080'), null);
  assert.deepEqual(parseLoopbackBaseUrl('http://[::1]:8080'), {
    protocol: 'http:',
    hostname: '::1',
    port: 8080,
  });
}));

test('verifyOrigBackupStrict handles null and array JSON meta cleanly before property access', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0495', (t) => {
  const tmpDir = makeTmpDir('extenra-v605-asar-');
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const asarBuf = buildMinimalPureAsar('1.0.0', ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget);
  const backupPath = path.join(tmpDir, 'app.asar.v1.0.0.orig');
  const metaPath = `${backupPath}.json`;
  fs.writeFileSync(backupPath, asarBuf);

  fs.writeFileSync(metaPath, 'null', 'utf8');
  const nullRes = verifyOrigBackupStrict(backupPath, metaPath, '1.0.0', ANTIGRAVITY_HOST_PROFILE);
  assert.equal(nullRes.ok, false);
  assert.equal(nullRes.status, 'ERR_ORIG_META_CORRUPTED');

  fs.writeFileSync(metaPath, '[]', 'utf8');
  const arrRes = verifyOrigBackupStrict(backupPath, metaPath, '1.0.0', ANTIGRAVITY_HOST_PROFILE);
  assert.equal(arrRes.ok, false);
  assert.equal(arrRes.status, 'ERR_ORIG_META_CORRUPTED');
}));

test('resolveAntigravityPaths uses LOCALAPPDATA capability without process.platform sniffing', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0496', () => {
  const acorn = require('../../packages/sdk/dist/acorn.cjs');
  const profileSrc = fs.readFileSync(path.resolve(__dirname, '..', '..', 'src', 'profiles', 'antigravity.js'), 'utf8');
  const ast = acorn.parse(profileSrc, { ecmaVersion: 'latest', sourceType: 'script' });
  const fnNode = ast.body.find((n) => n.type === 'FunctionDeclaration' && n.id && n.id.name === 'resolveAntigravityPaths');
  assert.ok(fnNode, 'resolveAntigravityPaths declaration must exist');
  let platformHits = 0;
  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (
      node.type === 'MemberExpression' &&
      node.object && node.object.type === 'Identifier' && node.object.name === 'process' &&
      ((!node.computed && node.property && node.property.type === 'Identifier' && node.property.name === 'platform') ||
        (node.computed && node.property && node.property.type === 'Literal' && node.property.value === 'platform'))
    ) {
      platformHits += 1;
    }
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child)) {
        for (const item of child) walk(item);
      } else if (child && typeof child === 'object' && child.type) {
        walk(child);
      }
    }
  };
  walk(fnNode.body);
  assert.equal(platformHits, 0, 'resolveAntigravityPaths must not reference process.platform');

  const winPaths = resolveAntigravityPaths({
    USERPROFILE: 'C:\\Users\\demo',
    LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local',
  });
  assert.equal(winPaths.ASAR_PATH, path.join('C:\\Users\\demo\\AppData\\Local', 'Programs', 'antigravity', 'resources', 'app.asar'));
  assert.equal(winPaths.APP_EXECUTABLE_PATH, path.join('C:\\Users\\demo\\AppData\\Local', 'Programs', 'antigravity', 'Antigravity.exe'));

  const posixPaths = resolveAntigravityPaths({
    HOME: '/home/demo',
  });
  const normAsar = posixPaths.ASAR_PATH.replace(/\\/g, '/');
  const normExec = posixPaths.APP_EXECUTABLE_PATH.replace(/\\/g, '/');
  const normData = posixPaths.HOST_DATA_DIR.replace(/\\/g, '/');
  assert.ok(normAsar.includes('/home/demo/') && normAsar.endsWith('/resources/app.asar'), `Expected POSIX ASAR_PATH under /home/demo, got ${posixPaths.ASAR_PATH}`);
  assert.ok(!posixPaths.ASAR_PATH.includes('AppData'), `POSIX ASAR_PATH must not contain AppData: ${posixPaths.ASAR_PATH}`);
  assert.ok(!normExec.includes('.exe') && normExec.includes('antigravity'), `Expected POSIX APP_EXECUTABLE_PATH, got ${posixPaths.APP_EXECUTABLE_PATH}`);
  assert.ok(normData.includes('/home/demo/'), `Expected HOST_DATA_DIR under /home/demo, got ${posixPaths.HOST_DATA_DIR}`);
}));
