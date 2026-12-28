'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');

const addonHostPath = require.resolve('../../bin/addon-host');
const remoteLanServerPath = require.resolve('../../src/adapters/remote-web/remote-lan-server');
const { createRemoteWebHostLifecyclePort, main: addonHostMain } = require(addonHostPath);
const { buildHubFiles, buildHubToDir } = require('../../scripts/build-hub');
const { scanAstZeroDepFile } = require('../../scripts/build-runtime');
const { ANTIGRAVITY_HOST_PROFILE } = require('../../src/profiles/antigravity');
const { ASAR_STATUSES } = require('../../src/adapters/electron/asar-enums');
const {
  readBackupIndex,
  pruneBackups,
  readAsarArchive,
  isAsarHostInstalled,
  installAsarAddonHost,
  rollbackAsarAddonHost,
  diagnoseAsarState,
} = require('../../src/adapters/electron/asar-patcher');
const {
  readReconcileState,
  spawnAppDetached,
  spawnAppDetachedAsync,
  runDetachedHandoffReconcile,
} = require('../../src/adapters/electron/update-reconciler');
const {
  acquireExclusiveLockDetailed,
  acquireExclusiveLockDetailedAsync,
  releaseExclusiveLock,
  getLockDiagnostics,
} = require('../../src/adapters/fs-lock-atomic');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function withTempDir(prefix, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  let isPromise = false;
  try {
    const out = fn(dir);
    if (out && typeof out.then === 'function') {
      isPromise = true;
      return out.finally(() => {
        fs.rmSync(dir, { recursive: true, force: true });
      });
    }
    return out;
  } finally {
    if (!isPromise) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
}

function withPatchedProps(target, patches, fn) {
  const saved = [];
  for (const [key, replacement] of Object.entries(patches)) {
    const hadOwn = Object.hasOwn(target, key);
    const descriptor = hadOwn ? Object.getOwnPropertyDescriptor(target, key) : null;
    saved.push({ key, hadOwn, descriptor });
    Object.defineProperty(target, key, {
      value: replacement,
      writable: true,
      configurable: true,
      enumerable: descriptor ? descriptor.enumerable : true,
    });
  }
  let isPromise = false;
  const restore = () => {
    for (let i = saved.length - 1; i >= 0; i -= 1) {
      const { key, hadOwn, descriptor } = saved[i];
      if (hadOwn && descriptor) {
        Object.defineProperty(target, key, descriptor);
      } else {
        Reflect.deleteProperty(target, key);
      }
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === 'function') {
      isPromise = true;
      return out.finally(restore);
    }
    return out;
  } finally {
    if (!isPromise) restore();
  }
}

function makeFsError(code, message) {
  const err = new Error(message === undefined ? code : message);
  err.code = code;
  return err;
}

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function buildIntegrity(buf) {
  const hash = sha256Hex(buf);
  return {
    algorithm: 'SHA256',
    hash,
    blockSize: 4 * 1024 * 1024,
    blocks: [hash],
  };
}

function buildSyntheticAsarBuffer(entries, { transformHeader = null } = {}) {
  const header = { files: {} };
  const chunks = [];
  let offset = 0;

  for (const entry of entries) {
    const parts = entry.relPath.split('/');
    let cursor = header;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const seg = parts[i];
      if (!cursor.files[seg]) cursor.files[seg] = { files: {} };
      cursor = cursor.files[seg];
    }
    const leaf = parts[parts.length - 1];
    const data = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(String(entry.content), 'utf8');
    const fileEntry = {
      size: data.length,
      offset: entry.numericOffset ? offset : String(offset),
      integrity: entry.integrity !== undefined ? entry.integrity : buildIntegrity(data),
    };
    cursor.files[leaf] = fileEntry;
    chunks.push(data);
    offset += data.length;
  }

  if (typeof transformHeader === 'function') {
    transformHeader(header);
  }

  const headerStrBuf = Buffer.from(JSON.stringify(header), 'utf8');
  const alignedStrLen = Math.ceil(headerStrBuf.length / 4) * 4;
  const u8 = 4 + alignedStrLen;
  const u4 = 4 + u8;
  const headerBuf = Buffer.alloc(8 + u4, 0);
  headerBuf.writeUInt32LE(4, 0);
  headerBuf.writeUInt32LE(u4, 4);
  headerBuf.writeUInt32LE(u8, 8);
  headerBuf.writeUInt32LE(headerStrBuf.length, 12);
  headerStrBuf.copy(headerBuf, 16);
  return Buffer.concat([headerBuf, ...chunks]);
}

function buildDesktopPaths(rootDir) {
  return {
    HOST_DATA_DIR: path.join(rootDir, 'host-data'),
    ADDONS_DIR: path.join(rootDir, 'addons'),
    PLUGINS_ROOT_DIR: path.join(rootDir, 'plugins'),
    LOADER_SCRIPT_PATH: path.join(rootDir, 'host-data', 'addon-host-loader.js'),
    ASAR_PATH: path.join(rootDir, 'app', 'app.asar'),
    ASAR_LOCK_PATH: path.join(rootDir, 'host-data', 'asar.lock'),
    BACKUPS_DIR: path.join(rootDir, 'host-data', 'backups'),
  };
}

function findDeadPid() {
  for (const candidate of [999999, 888888, 777777, 654321]) {
    try {
      process.kill(candidate, 0);
    } catch (err) {
      if (err && err.code === 'ESRCH') return candidate;
    }
  }
  return 2147483000;
}

function backdateMtime(targetPath, ageMs = 120000) {
  const past = new Date(Date.now() - ageMs);
  fs.utimesSync(targetPath, past, past);
}

// --- 1. bin/addon-host.js ---

test('addon-host remote-web diagnoseHost rethrows non-ENOENT directory check errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0755', () => {
  return withTempDir('extenra-cov-host-', (dir) => {
    const port = createRemoteWebHostLifecyclePort();
    const ctx = port.resolveContext(undefined, process.env, {
      ADDONS_DIR: path.join(dir, 'addons'),
      PLUGINS_ROOT_DIR: path.join(dir, 'plugins'),
      REMOTE_DIST_DIR: path.join(dir, 'dist-remote'),
    });
    const origLstatSync = fs.lstatSync;
    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          if (path.resolve(String(target)) === path.resolve(ctx.paths.ADDONS_DIR)) {
            throw makeFsError('EACCES', 'Permission denied');
          }
          return origLstatSync.call(fs, target, opts);
        },
      },
      () => {
        assert.throws(
          () => port.diagnoseHost(ctx),
          (err) => Boolean(err && err.code === 'EACCES')
        );
      }
    );
  });
}));

test('addon-host ignores flags after double dash and forwards post-double-dash args to build-remote', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0756', async () => {
  const stdoutChunks = [];
  const origStdoutWrite = process.stdout.write;
  await withPatchedProps(
    process.stdout,
    {
      write(chunk, encoding, cb) {
        const text = String(chunk);
        if (text.includes('--build-remote') || text.includes('Extenra')) {
          stdoutChunks.push(text);
          if (typeof encoding === 'function') encoding();
          else if (typeof cb === 'function') cb();
          return true;
        }
        return origStdoutWrite.call(process.stdout, chunk, encoding, cb);
      },
    },
    async () => {
      await assert.rejects(
        () => addonHostMain(['--help', '--', '--serve-remote']),
        { code: 'ERR_INVALID_CLI_OPTION' }
      );
      const helpRes = await addonHostMain(['--help']);
      assert.equal(helpRes.ok, true);
      assert.match(stdoutChunks.join(''), /--build-remote/);
    }
  );

  const savedCache = require.cache[addonHostPath];
  const origSpawnSync = childProcess.spawnSync;
  const captured = [];
  try {
    childProcess.spawnSync = (cmd, args, opts) => {
      captured.push({ cmd, args, opts });
      return { status: 0 };
    };
    delete require.cache[addonHostPath];
    const freshAddonHost = require(addonHostPath);
    const buildRes = await freshAddonHost.main(['--build-remote', '--', '--build-remote', '--check']);
    assert.deepEqual(buildRes, { ok: true, exitCode: 0, signal: null });
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0].args.slice(1), ['--', '--build-remote', '--check']);
    assert.equal(captured[0].opts.shell, false);
  } finally {
    childProcess.spawnSync = origSpawnSync;
    if (savedCache) require.cache[addonHostPath] = savedCache;
  }
}));

test('addon-host --serve-remote rejects invalid flag values, bounds, positional args, and unknown flags', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0757', async () => {
  const badArgLists = [
    { args: ['--serve-remote', '--out-dir'], match: /Missing value for --out-dir/ },
    { args: ['--serve-remote', '--bind', '--json'], match: /Invalid value for --bind/ },
    { args: ['--serve-remote', '--port', 'abc'], match: /Invalid integer for --port/ },
    { args: ['--serve-remote', '--port', '70000'], match: /Out-of-range value for --port/ },
    { args: ['--serve-remote', '--ttl', '4'], match: /Out-of-range value for --ttl/ },
    { args: ['--serve-remote', '--', 'extra'], match: /Unexpected positional argument/ },
    { args: ['--serve-remote', '--bogus'], match: /Unknown or invalid option/ },
  ];
  for (const item of badArgLists) {
    await assert.rejects(
      () => addonHostMain(item.args),
      (err) => err && err.code === 'ERR_INVALID_CLI_OPTION' && item.match.test(err.message)
    );
  }
}));

test('addon-host --serve-remote accepts bare trailing double dash and shuts down on signal', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0700', async () => {
  const remoteLanExports = require(remoteLanServerPath);
  const origStart = remoteLanExports.startRemoteLanServer;
  const origOnce = process.once;
  const capturedHandlers = new Map();
  let closeReason = null;
  let closed = false;
  const outChunks = [];
  const beforeSigint = process.listenerCount('SIGINT');
  const beforeSigterm = process.listenerCount('SIGTERM');

  try {
    remoteLanExports.startRemoteLanServer = async () => ({
      installUrl: 'http://127.0.0.1:43210/tok/install',
      userscriptUrl: 'http://127.0.0.1:43210/tok/host.user.js',
      metaUrl: 'http://127.0.0.1:43210/tok/host.meta.js',
      port: 43210,
      ttlSec: 300,
      once: false,
      buildSha8: '12345678',
      addonCount: 0,
      qrAscii: 'QR',
      isClosed: () => closed,
      getDownloadCount: () => 0,
      async close(reason) {
        closeReason = reason;
        closed = true;
        return { ok: true, reason };
      },
    });
    process.once = function patchedOnce(event, handler) {
      if (event === 'SIGINT' || event === 'SIGTERM') {
        capturedHandlers.set(event, handler);
      }
      return origOnce.call(process, event, handler);
    };

    const origStdoutWrite = process.stdout.write;
    await withPatchedProps(
      process.stdout,
      {
        write(chunk, encoding, cb) {
          const text = String(chunk);
          if (text.includes('installUrl') || text.includes('[serve-remote]')) {
            outChunks.push(text);
            if (typeof encoding === 'function') encoding();
            else if (typeof cb === 'function') cb();
            return true;
          }
          return origStdoutWrite.call(process.stdout, chunk, encoding, cb);
        },
      },
      async () => {
        const pending = addonHostMain(['--serve-remote', '--json', '--']);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(capturedHandlers.has('SIGINT'), true);
        assert.equal(capturedHandlers.has('SIGTERM'), true);
        capturedHandlers.get('SIGINT')();
        const res = await pending;
        assert.deepEqual(res, { ok: true, reason: 'signal' });
      }
    );

    assert.equal(closeReason, 'signal');
    assert.equal(closed, true);
    const jsonLine = outChunks
      .join('')
      .split(/\r?\n/)
      .find((line) => line.trim().startsWith('{"ok":'));
    assert.ok(jsonLine, 'expected JSON output line from --serve-remote --json');
    const parsed = JSON.parse(jsonLine);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.buildSha8, '12345678');
    assert.equal(process.listenerCount('SIGINT'), beforeSigint);
    assert.equal(process.listenerCount('SIGTERM'), beforeSigterm);
  } finally {
    remoteLanExports.startRemoteLanServer = origStart;
    process.once = origOnce;
  }
}));

// --- 2. scripts/build-hub.js ---

test('buildHubFiles rejects non-string version and insecure releaseBaseUrl', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0701', () => {
  assert.throws(
    () => buildHubFiles({ version: 123, hostLibSha256: 'a'.repeat(64) }),
    /ERR_INVALID_HOST_PACKAGE_VERSION/
  );
  assert.throws(
    () => buildHubFiles({ version: '6.0.5', releaseBaseUrl: '   ', hostLibSha256: 'a'.repeat(64) }),
    /ERR_INVALID_HUB_RELEASE_BASE_URL/
  );
  assert.throws(
    () => buildHubFiles({ version: '6.0.5', releaseBaseUrl: 'http://example.com/releases', hostLibSha256: 'a'.repeat(64) }),
    /ERR_UPDATE_BASE_URL_MUST_BE_HTTPS/
  );
  assert.throws(
    () => buildHubFiles({ version: '6.0.5', releaseBaseUrl: 'javascript:void(0)', hostLibSha256: 'a'.repeat(64) }),
    /ERR_UPDATE_BASE_URL_MUST_BE_HTTPS/
  );
}));

test('buildHubToDir rejects unsafe output targets and propagates non-ENOENT lstat errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0702', () => {
  return withTempDir('extenra-cov-hub-target-', (dir) => {
    const dirTarget = path.join(dir, 'dir-hub');
    fs.mkdirSync(path.join(dirTarget, 'index.html'), { recursive: true });
    assert.throws(
      () => buildHubToDir(dirTarget, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
      /ERR_UNSAFE_HUB_OUTPUT_PATH/
    );

    const linkHub = path.join(dir, 'link-hub');
    fs.mkdirSync(linkHub, { recursive: true });
    const indexTarget = path.join(linkHub, 'index.html');
    fs.writeFileSync(indexTarget, 'orig', 'utf8');
    fs.linkSync(indexTarget, path.join(linkHub, 'index-hardlink.html'));
    assert.throws(
      () => buildHubToDir(linkHub, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
      /ERR_UNSAFE_HUB_OUTPUT_PATH/
    );

    const origLstatSync = fs.lstatSync;
    const errHub = path.join(dir, 'err-hub');
    fs.mkdirSync(errHub, { recursive: true });
    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          if (path.resolve(String(target)) === path.resolve(errHub, 'index.html')) {
            throw makeFsError('EACCES', 'stat denied');
          }
          return origLstatSync.call(fs, target, opts);
        },
      },
      () => {
        assert.throws(
          () => buildHubToDir(errHub, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
          (err) => Boolean(err && err.code === 'EACCES')
        );
      }
    );

    const notDirBase = path.join(dir, 'file-parent');
    fs.writeFileSync(notDirBase, 'not-a-dir', 'utf8');
    assert.throws(
      () => buildHubToDir(path.join(notDirBase, 'sub'), { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
      (err) => Boolean(err && (err.code === 'EEXIST' || err.code === 'ENOTDIR' || err.message === 'ERR_UNSAFE_HUB_OUTPUT_PATH'))
    );
  });
}));

test('buildHubToDir closes fd, cleans temp files, and emits warnings on cleanup failures', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0703', () => {
  return withTempDir('extenra-cov-hub-cleanup-', (dir) => {
    const origWriteFileSync = fs.writeFileSync;
    const origCloseSync = fs.closeSync;
    const origUnlinkSync = fs.unlinkSync;
    const origRenameSync = fs.renameSync;

    // Case 1: write fails while fd open -> close & unlink run cleanly, no tmp files left
    const cleanHub = path.join(dir, 'clean');
    let closedFd = false;
    let unlinkedTmp = false;
    withPatchedProps(
      fs,
      {
        writeFileSync(fileOrFd, data, enc) {
          if (typeof fileOrFd === 'number') throw new Error('WRITE_FAIL_OPEN_FD');
          return origWriteFileSync.call(fs, fileOrFd, data, enc);
        },
        closeSync(fd) {
          closedFd = true;
          return origCloseSync.call(fs, fd);
        },
        unlinkSync(p) {
          if (String(p).includes('.index.html.tmp.')) unlinkedTmp = true;
          return origUnlinkSync.call(fs, p);
        },
      },
      () => {
        assert.throws(
          () => buildHubToDir(cleanHub, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
          /WRITE_FAIL_OPEN_FD/
        );
      }
    );
    assert.equal(closedFd, true);
    assert.equal(unlinkedTmp, true);
    assert.deepEqual(fs.readdirSync(cleanHub), []);

    // Case 2: write fails AND closeSync throws EIO AND unlinkSync throws EACCES -> stderr warnings emitted
    const warnHub = path.join(dir, 'warn');
    const stderrChunks = [];
    const leakedTmps = [];
    try {
      withPatchedProps(
        process.stderr,
        {
          write(chunk) {
            stderrChunks.push(String(chunk));
            return true;
          },
        },
        () => {
          withPatchedProps(
            fs,
            {
              writeFileSync(fileOrFd, data, enc) {
                if (typeof fileOrFd === 'number') throw new Error('WRITE_FAIL_CLEANUP_ERR');
                return origWriteFileSync.call(fs, fileOrFd, data, enc);
              },
              closeSync(fd) {
                origCloseSync.call(fs, fd);
                throw makeFsError('EIO', 'close failed');
              },
              unlinkSync(p) {
                leakedTmps.push(String(p));
                throw makeFsError('EACCES', 'unlink denied');
              },
            },
            () => {
              assert.throws(
                () => buildHubToDir(warnHub, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
                /WRITE_FAIL_CLEANUP_ERR/
              );
            }
          );
        }
      );
      const stderrText = stderrChunks.join('');
      assert.match(stderrText, /cleanup closeSync warning: close failed/);
      assert.match(stderrText, /cleanup unlinkSync warning: unlink denied/);
    } finally {
      for (const p of leakedTmps) {
        if (fs.existsSync(p)) origUnlinkSync.call(fs, p);
      }
    }

    // Case 3: rename fails after fd already closed (fd === null) and unlink sees ENOENT -> no warnings
    const renameHub = path.join(dir, 'rename');
    const renameStderr = [];
    let realTmpToDelete = null;
    try {
      withPatchedProps(
        process.stderr,
        {
          write(chunk) {
            renameStderr.push(String(chunk));
            return true;
          },
        },
        () => {
          withPatchedProps(
            fs,
            {
              renameSync(src) {
                realTmpToDelete = String(src);
                throw new Error('RENAME_FAIL');
              },
              unlinkSync() {
                throw makeFsError('ENOENT', 'already gone');
              },
            },
            () => {
              assert.throws(
                () => buildHubToDir(renameHub, { version: '6.0.5', hostLibSha256: 'a'.repeat(64) }),
                /RENAME_FAIL/
              );
            }
          );
        }
      );
      assert.equal(renameStderr.join(''), '');
    } finally {
      if (realTmpToDelete && fs.existsSync(realTmpToDelete)) origUnlinkSync.call(fs, realTmpToDelete);
      void origRenameSync;
    }
  });
}));

// --- 3. scripts/build-runtime.js ---

test('scanAstZeroDepFile folds array join, sequence exprs, computed keys, aliases, eval/getBuiltinModule, and class keys', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0704', () => {
  return withTempDir('extenra-cov-runtime-ast-', (dir) => {
    const scanFixture = (name, code) => {
      const fp = path.join(dir, name);
      fs.writeFileSync(fp, code, 'utf8');
      return scanAstZeroDepFile(fp);
    };

    const joinHits = scanFixture(
      'array-join.js',
      [
        "const joined = ['create', 'Require'].join('');",
        'globalThis[joined];',
        "const defSep = ['a', 'b'].join();",
        'const holeJoin = [, "a"].join("");',
        'const spreadJoin = ["a", ...items].join("");',
        'const dynEl = ["a", dyn].join("");',
        'const dynSep = ["a", "b"].join(sep);',
        `const overLen = [${JSON.stringify('x'.repeat(160))}, ${JSON.stringify('y'.repeat(160))}].join('');`,
        `const tooLongLit = ${JSON.stringify('z'.repeat(300))};`,
        'const combo = (flag ? "a" : "b") + (flag ? "1" : "2") + (flag ? "x" : "y") + (flag ? "p" : "q");',
        'globalThis[combo];',
        'void [defSep, holeJoin, spreadJoin, dynEl, dynSep, overLen, tooLongLit];',
      ].join('\n')
    );
    assert.deepEqual(joinHits, ['FORBIDDEN_MEMBER:createRequire']);

    const seqHits = scanFixture(
      'sequence.js',
      "const seqKey = (0, 'createRequire');\nglobalThis[seqKey];\n"
    );
    assert.deepEqual(seqHits, ['FORBIDDEN_MEMBER:createRequire']);

    const computedMemberHits = scanFixture(
      'computed-member.js',
      [
        "Function['proto' + 'type'];",
        "Function[flag ? 'prototype' : 'call'];",
        'const { ["create" + "Require"]: cr } = mod;',
        'void cr;',
      ].join('\n')
    );
    assert.deepEqual(computedMemberHits, [
      'FORBIDDEN_DYNAMIC_EVAL:Function',
      'FORBIDDEN_DYNAMIC_EVAL:Function',
      'FORBIDDEN_DESTRUCTURE:createRequire',
    ]);

    const aliasHits = scanFixture(
      'aliases.js',
      [
        'const R = Reflect;',
        'const O = Object;',
        'const rg = R.get;',
        'const od = O.getOwnPropertyDescriptor;',
        'const { get: rg2 } = R;',
        'const { getOwnPropertyDescriptors: od2 } = O;',
        "rg(mod, 'createRequire');",
        "od(mod, 'dlopen');",
        'void [rg2, od2];',
      ].join('\n')
    );
    assert.deepEqual(aliasHits, [
      'FORBIDDEN_PRIVILEGED_ESCAPE:Reflect',
      'FORBIDDEN_REFLECTIVE_EXTRACTOR_ESCAPE',
      'FORBIDDEN_REFLECTIVE_EXTRACTOR_ESCAPE',
      'FORBIDDEN_DESTRUCTURE:getOwnPropertyDescriptors',
      'FORBIDDEN_REFLECTIVE_ACCESS:createRequire',
      'FORBIDDEN_REFLECTIVE_ACCESS:dlopen',
    ]);

    const evalAndBuiltinHits = scanFixture(
      'eval-builtin.js',
      [
        'const evalRef = eval;',
        "getBuiltinModule('node:fs');",
        'class NonRefKeys { eval = 1; Function() { return 2; } }',
        'void [evalRef, NonRefKeys];',
      ].join('\n')
    );
    assert.deepEqual(evalAndBuiltinHits, [
      'FORBIDDEN_DYNAMIC_EVAL:eval',
      'FORBIDDEN_CALL:getBuiltinModule',
    ]);
  });
}));

// --- 4. src/adapters/electron/asar-patcher.js ---

test('asar-patcher ring-buffer diagnostics and regular file/dir error catches fail closed', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0705', () => {
  return withTempDir('extenra-cov-asar-diag-', (dir) => {
    const asarPath = path.join(dir, 'app.asar');
    const origLstatSync = fs.lstatSync;
    let callCount = 0;

    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          if (path.resolve(String(target)) === path.resolve(asarPath)) {
            callCount += 1;
            if (callCount === 1) throw {};
            if (callCount === 2) throw 'plain-string-error';
            throw makeFsError('EACCES', 'stat denied');
          }
          return origLstatSync.call(fs, target, opts);
        },
      },
      () => {
        for (let i = 0; i < 36; i += 1) {
          assert.equal(isAsarHostInstalled(asarPath, ANTIGRAVITY_HOST_PROFILE), false);
        }
      }
    );

    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          if (path.resolve(String(target)) === path.resolve(dir)) {
            throw makeFsError('EACCES', 'dir stat denied');
          }
          return origLstatSync.call(fs, target, opts);
        },
      },
      () => {
        assert.doesNotThrow(() => pruneBackups(dir, { schemaVersion: 1, pinnedShas: [] }, 1));
      }
    );
  });
}));

test('readBackupIndex rejects invalid schemaVersion, bad nullable strings, oversized files, and empty error messages', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0706', () => {
  return withTempDir('extenra-cov-asar-idx-', (dir) => {
    const idxPath = path.join(dir, 'index.json');

    fs.writeFileSync(idxPath, JSON.stringify({ schemaVersion: 2 }), 'utf8');
    const badVer = readBackupIndex(dir);
    assert.equal(badVer.corrupted, true);
    assert.equal(badVer.error, 'ERR_BACKUP_INDEX_SCHEMA_INVALID');

    fs.writeFileSync(idxPath, JSON.stringify({ schemaVersion: 1, activeOrigSha256: 123 }), 'utf8');
    const badField = readBackupIndex(dir);
    assert.equal(badField.corrupted, true);
    assert.equal(badField.error, 'ERR_BACKUP_INDEX_SCHEMA_INVALID');

    fs.writeFileSync(idxPath, 'x'.repeat(2 * 1024 * 1024 + 16), 'utf8');
    const oversized = readBackupIndex(dir);
    assert.equal(oversized.corrupted, true);
    assert.match(oversized.error, /^ERR_BACKUP_INDEX_/);

    const origLstatSync = fs.lstatSync;
    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          if (path.resolve(String(target)) === path.resolve(idxPath)) {
            throw new Error('');
          }
          return origLstatSync.call(fs, target, opts);
        },
      },
      () => {
        const emptyMsg = readBackupIndex(dir);
        assert.equal(emptyMsg.corrupted, true);
        assert.equal(emptyMsg.error, 'ERR_BACKUP_INDEX_CORRUPTED');
      }
    );
  });
}));

test('pruneBackups skips corrupted index and protects entries whose metadata stat fails', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0707', () => {
  return withTempDir('extenra-cov-asar-prune-', (dir) => {
    const origFiles = [];
    for (let i = 0; i < 4; i += 1) {
      const origPath = path.join(dir, `app.asar.v1.0.0.${String(i).repeat(8)}.orig`);
      fs.writeFileSync(origPath, `orig-${i}`, 'utf8');
      fs.writeFileSync(
        `${origPath}.json`,
        JSON.stringify({ sha256: String(i).repeat(64), bytes: 6, appVersion: '1.0.0' }),
        'utf8'
      );
      backdateMtime(origPath, 10000 * (i + 1));
      origFiles.push(origPath);
    }

    pruneBackups(dir, { corrupted: true, pinnedShas: [] }, 1);
    for (const f of origFiles) assert.equal(fs.existsSync(f), true);

    const protectedOrigPath = origFiles[3];
    const origLstatSync = fs.lstatSync;
    let unsafeDirChecksRemaining = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(target, opts) {
          const resolved = path.resolve(String(target));
          if (unsafeDirChecksRemaining > 0 && resolved === path.resolve(dir)) {
            unsafeDirChecksRemaining -= 1;
            return {
              isSymbolicLink: () => true,
              isDirectory: () => false,
              isFile: () => false,
            };
          }
          const st = origLstatSync.call(fs, target, opts);
          if (resolved === path.resolve(protectedOrigPath) && (!opts || !opts.bigint)) {
            unsafeDirChecksRemaining = 2;
          }
          return st;
        },
      },
      () => {
        pruneBackups(dir, { schemaVersion: 1, pinnedShas: [] }, 1);
      }
    );
    assert.equal(fs.existsSync(origFiles[3]), true);
    assert.equal(fs.existsSync(origFiles[2]), false);
    assert.equal(fs.existsSync(origFiles[1]), false);
    assert.equal(fs.existsSync(origFiles[0]), false);
  });
}));

test('readAsarArchive supports numeric offsets and rejects malformed offsets, entries, and sizes', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0708', () => {
  return withTempDir('extenra-cov-asar-bounds-', (dir) => {
    const pkgJson = JSON.stringify({ version: '1.2.3' });
    const numericPath = path.join(dir, 'numeric.asar');
    fs.writeFileSync(
      numericPath,
      buildSyntheticAsarBuffer([{ relPath: 'package.json', content: pkgJson, numericOffset: true }])
    );
    const parsedNumeric = readAsarArchive(numericPath);
    assert.equal(parsedNumeric.appVersion, '1.2.3');

    const invalidCases = [
      {
        name: 'non-digit-offset.asar',
        mutate(h) {
          h.files['package.json'].offset = 'abc';
        },
      },
      {
        name: 'unsafe-int-offset.asar',
        mutate(h) {
          h.files['package.json'].offset = '99999999999999999999';
        },
      },
      {
        name: 'negative-num-offset.asar',
        mutate(h) {
          h.files['package.json'].offset = -1;
        },
      },
      {
        name: 'null-entry.asar',
        mutate(h) {
          h.files.bad = null;
        },
      },
      {
        name: 'array-files.asar',
        mutate(h) {
          h.files.dir = { files: [] };
        },
      },
      {
        name: 'negative-size.asar',
        mutate(h) {
          h.files['package.json'].size = -1;
        },
      },
    ];

    for (const tc of invalidCases) {
      const fp = path.join(dir, tc.name);
      fs.writeFileSync(
        fp,
        buildSyntheticAsarBuffer([{ relPath: 'package.json', content: pkgJson }], { transformHeader: tc.mutate })
      );
      assert.throws(() => readAsarArchive(fp), /ERR_ASAR_INVALID_ENTRY_BOUNDS/, tc.name);
    }
  });
}));

test('install/rollback/diagnose reject corrupted backup index, unsafe ADDONS_DIR, and skip invalid candidate meta', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0709', () => {
  return withTempDir('extenra-cov-asar-lifecycle-', (dir) => {
    const paths = buildDesktopPaths(dir);
    fs.mkdirSync(path.dirname(paths.ASAR_PATH), { recursive: true });
    fs.mkdirSync(paths.BACKUPS_DIR, { recursive: true });
    fs.mkdirSync(paths.ADDONS_DIR, { recursive: true });

    const pureAsar = buildSyntheticAsarBuffer([
      { relPath: 'package.json', content: JSON.stringify({ version: '1.0.0' }) },
      { relPath: ANTIGRAVITY_HOST_PROFILE.mainEntry, content: `${ANTIGRAVITY_HOST_PROFILE.mainAnchorTarget}\n` },
    ]);
    const patchedAsar = buildSyntheticAsarBuffer([
      { relPath: 'package.json', content: JSON.stringify({ version: '1.0.0' }) },
      { relPath: ANTIGRAVITY_HOST_PROFILE.mainEntry, content: `/*${ANTIGRAVITY_HOST_PROFILE.patchMarker}*/\n` },
    ]);

    fs.writeFileSync(paths.ASAR_PATH, pureAsar);
    fs.writeFileSync(path.join(paths.BACKUPS_DIR, 'index.json'), '{not-json', 'utf8');

    const diagCorrupt = diagnoseAsarState(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(diagCorrupt.backupIndexCorrupted, true);
    assert.equal(installAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE).status, ASAR_STATUSES.ERR_ORIG_META_CORRUPTED);

    fs.writeFileSync(paths.ASAR_PATH, patchedAsar);
    assert.equal(rollbackAsarAddonHost(paths, ANTIGRAVITY_HOST_PROFILE).status, ASAR_STATUSES.ERR_ORIG_META_CORRUPTED);

    const unsafePaths = { ...paths, ADDONS_DIR: `${paths.ADDONS_DIR}\0bad` };
    assert.equal(
      rollbackAsarAddonHost(unsafePaths, ANTIGRAVITY_HOST_PROFILE).status,
      ASAR_STATUSES.ERR_ASAR_SYMLINK_FORBIDDEN
    );

    // Invalid candidate meta ('null') is skipped and valid second candidate matching pureAsar sha256 is chosen
    fs.writeFileSync(paths.ASAR_PATH, pureAsar);
    const pureSha = sha256Hex(pureAsar);
    fs.writeFileSync(path.join(paths.BACKUPS_DIR, 'index.json'), JSON.stringify({ schemaVersion: 1, pinnedShas: [] }), 'utf8');
    const badCand = path.join(paths.BACKUPS_DIR, 'app.asar.v1.0.0.00000000.orig');
    fs.writeFileSync(badCand, pureAsar);
    fs.writeFileSync(`${badCand}.json`, 'null', 'utf8');
    const goodCand = path.join(paths.BACKUPS_DIR, `app.asar.v1.0.0.${pureSha.slice(0, 8)}.orig`);
    fs.writeFileSync(goodCand, pureAsar);
    fs.writeFileSync(
      `${goodCand}.json`,
      JSON.stringify({ appVersion: '1.0.0', bytes: pureAsar.length, sha256: pureSha }),
      'utf8'
    );

    const diagValid = diagnoseAsarState(paths, ANTIGRAVITY_HOST_PROFILE);
    assert.equal(diagValid.origBackupValid, true);
    assert.equal(path.resolve(diagValid.origBackupPath), path.resolve(goodCand));
  });
}));

// --- 5. src/adapters/electron/update-reconciler.js ---

test('readReconcileState rejects invalid schema variants', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0710', () => {
  return withTempDir('extenra-cov-reconcile-schema-', (dir) => {
    const sha64 = 'a'.repeat(64);
    const payloads = [
      { schemaVersion: 2 },
      { failedBySha256: 'nope' },
      { failedBySha256: { short: { count: 1 } } },
      { failedBySha256: { [sha64]: null } },
      { failedBySha256: { [sha64]: { count: 0 } } },
      { failedBySha256: { [sha64]: { count: 1, reason: 123 } } },
      { lastSuccess: 'nope' },
      { lastSuccess: { asarSha256: 123 } },
      { lastRunAt: 123 },
    ];
    for (let i = 0; i < payloads.length; i += 1) {
      const fp = path.join(dir, `state-${i}.json`);
      fs.writeFileSync(fp, JSON.stringify(payloads[i]), 'utf8');
      const res = readReconcileState(fp);
      assert.equal(res.corrupted, true, `case ${i}`);
      assert.equal(res.error, 'ERR_RECONCILE_STATE_SCHEMA_INVALID', `case ${i}`);
    }
  });
}));

test('spawnAppDetached and spawnAppDetachedAsync reject directory and hardlink targets', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0711', async () => {
  await withTempDir('extenra-cov-spawn-validate-', async (dir) => {
    const subDir = path.join(dir, 'app-dir');
    fs.mkdirSync(subDir, { recursive: true });
    assert.equal(spawnAppDetached(subDir).reason, 'ERR_APP_EXECUTABLE_NOT_FILE');
    assert.equal((await spawnAppDetachedAsync(subDir)).reason, 'ERR_APP_EXECUTABLE_NOT_FILE');

    const exeFile = path.join(dir, 'fake-app.exe');
    fs.writeFileSync(exeFile, 'bin', 'utf8');
    fs.linkSync(exeFile, path.join(dir, 'fake-app-link.exe'));
    assert.equal(spawnAppDetached(exeFile).reason, 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN');
    assert.equal((await spawnAppDetachedAsync(exeFile)).reason, 'ERR_APP_EXECUTABLE_HARDLINK_FORBIDDEN');
  });
}));

test('runDetachedHandoffReconcile cancels after ACK and records signal cleanup warnings', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0712', async () => {
  await withTempDir('extenra-cov-handoff-cancel-', async (dir) => {
    const ackPath = path.join(dir, 'handoff.ack');
    const cancelPath = `${ackPath}.cancel`;
    const origRename = fs.promises.rename;
    const origLstat = fs.promises.lstat;
    let cancelInjected = false;
    let cancelCheckSeenAfterAck = false;

    try {
      const res = await withPatchedProps(
        fs.promises,
        {
          async rename(src, dst) {
            await origRename.call(fs.promises, src, dst);
            if (!cancelInjected && path.resolve(String(dst)) === path.resolve(ackPath)) {
              cancelInjected = true;
              fs.writeFileSync(cancelPath, 'CANCEL', 'utf8');
            }
          },
          async lstat(target, opts) {
            const resolved = path.resolve(String(target));
            if (cancelInjected && resolved === path.resolve(cancelPath) && !cancelCheckSeenAfterAck) {
              cancelCheckSeenAfterAck = true;
              return origLstat.call(fs.promises, target, opts);
            }
            if (cancelCheckSeenAfterAck && resolved === path.resolve(ackPath)) {
              throw makeFsError('EACCES', 'ack lstat denied');
            }
            if (cancelCheckSeenAfterAck && resolved === path.resolve(cancelPath)) {
              throw {};
            }
            return origLstat.call(fs.promises, target, opts);
          },
        },
        () =>
          runDetachedHandoffReconcile(
            { paths: { APP_EXECUTABLE_PATH: null, ASAR_PATH: null } },
            { diagnoseHost: () => ({ status: 'UNPATCHED' }) },
            { ackFilePath: ackPath, relaunch: true }
          )
      );

      assert.equal(cancelInjected, true);
      assert.equal(res.ok, false);
      assert.equal(res.handoff, true);
      assert.equal(res.cancelled, true);
      assert.equal(res.reconcile, null);
      assert.equal(res.relaunch, null);
      assert.deepEqual(res.cleanupWarnings, ['EACCES', 'ERR_SIGNAL_CLEANUP_FAILED']);
    } finally {
      for (const p of [ackPath, cancelPath]) {
        if (fs.existsSync(p)) fs.unlinkSync(p);
      }
    }
  });
}));

// --- 6. src/adapters/fs-lock-atomic.js ---

test('fs-lock-atomic sync release path matching, vanish retry, movedDir vanish, and orphan stale cleanup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0713', () => {
  return withTempDir('extenra-cov-lock-sync-', (dir) => {
    // 1. Release via empty lockPath and canonical-equivalent dot segment path
    const lockA = path.join(dir, 'lock-a');
    const tokEmpty = acquireExclusiveLockDetailed(lockA, 2000);
    assert.equal(tokEmpty.ok, true);
    releaseExclusiveLock('', tokEmpty.token);
    assert.equal(fs.existsSync(lockA), false);

    const tokCanon = acquireExclusiveLockDetailed(lockA, 2000);
    assert.equal(tokCanon.ok, true);
    releaseExclusiveLock(path.join(dir, '.', 'lock-a'), tokCanon.token);
    assert.equal(fs.existsSync(lockA), false);

    const deadPid = findDeadPid();
    const origLstatSync = fs.lstatSync;
    const origRenameSync = fs.renameSync;
    const origRmSync = fs.rmSync;

    // 2. recheckDir vanishes right before recheck -> returns RETRY and next mkdir succeeds
    const lockVanish = path.join(dir, 'lock-vanish');
    fs.mkdirSync(lockVanish, { recursive: true });
    fs.writeFileSync(path.join(lockVanish, 'owner.json'), JSON.stringify({ pid: deadPid, token: 'dead1' }), 'utf8');
    backdateMtime(path.join(lockVanish, 'owner.json'));
    backdateMtime(lockVanish);
    const vanishBackup = path.join(dir, 'lock-vanish-moved');
    let vanishTriggered = false;
    try {
      const vanishRes = withPatchedProps(
        fs,
        {
          lstatSync(target, opts) {
            const st = origLstatSync.call(fs, target, opts);
            if (!vanishTriggered && path.resolve(String(target)) === path.resolve(lockVanish, 'owner.json')) {
              vanishTriggered = true;
              origRenameSync.call(fs, lockVanish, vanishBackup);
            }
            return st;
          },
        },
        () => acquireExclusiveLockDetailed(lockVanish, 2000, { retryDelaysMs: [] })
      );
      assert.equal(vanishTriggered, true);
      assert.equal(vanishRes.ok, true);
      releaseExclusiveLock(lockVanish, vanishRes.token);
    } finally {
      if (fs.existsSync(vanishBackup)) origRmSync.call(fs, vanishBackup, { recursive: true, force: true });
    }

    // 3. movedDir disappears immediately after renameSync -> BUSY without throw
    const lockMovedGone = path.join(dir, 'lock-moved-gone');
    fs.mkdirSync(lockMovedGone, { recursive: true });
    backdateMtime(lockMovedGone);
    let goneTriggered = false;
    const goneRes = withPatchedProps(
      fs,
      {
        renameSync(src, dst) {
          origRenameSync.call(fs, src, dst);
          if (!goneTriggered && path.resolve(String(src)) === path.resolve(lockMovedGone) && String(dst).includes('.stale.')) {
            goneTriggered = true;
            origRmSync.call(fs, dst, { recursive: true, force: true });
          }
        },
      },
      () => acquireExclusiveLockDetailed(lockMovedGone, 2000, { retryDelaysMs: [] })
    );
    assert.equal(goneTriggered, true);
    assert.equal(goneRes.ok, false);
    assert.equal(goneRes.code, 'LOCK_BUSY');

    // 4. Orphan stale dir cleanup succeeds when winner recreates lockPath and movedOwner becomes live
    const lockOrphan = path.join(dir, 'lock-orphan');
    fs.mkdirSync(lockOrphan, { recursive: true });
    backdateMtime(lockOrphan);
    let orphanTmp = null;
    try {
      const orphanRes = withPatchedProps(
        fs,
        {
          renameSync(src, dst) {
            origRenameSync.call(fs, src, dst);
            if (path.resolve(String(src)) === path.resolve(lockOrphan) && String(dst).includes('.stale.')) {
              orphanTmp = String(dst);
              fs.writeFileSync(path.join(orphanTmp, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }), 'utf8');
              fs.mkdirSync(lockOrphan, { recursive: true });
            }
          },
        },
        () => acquireExclusiveLockDetailed(lockOrphan, 2000, { retryDelaysMs: [] })
      );
      assert.equal(orphanRes.ok, false);
      assert.equal(orphanRes.code, 'LOCK_BUSY');
      assert.ok(orphanTmp);
      assert.equal(fs.existsSync(orphanTmp), false);
      assert.equal(fs.existsSync(lockOrphan), true);
    } finally {
      if (orphanTmp && fs.existsSync(orphanTmp)) origRmSync.call(fs, orphanTmp, { recursive: true, force: true });
      if (fs.existsSync(lockOrphan)) origRmSync.call(fs, lockOrphan, { recursive: true, force: true });
    }

    // 5. Orphan stale dir cleanup records RECLAIM_RM_FAILED when rmSync fails without message
    const lockOrphanErr = path.join(dir, 'lock-orphan-err');
    fs.mkdirSync(lockOrphanErr, { recursive: true });
    backdateMtime(lockOrphanErr);
    let orphanErrTmp = null;
    const beforeDiagCount = getLockDiagnostics().length;
    try {
      const orphanErrRes = withPatchedProps(
        fs,
        {
          renameSync(src, dst) {
            origRenameSync.call(fs, src, dst);
            if (path.resolve(String(src)) === path.resolve(lockOrphanErr) && String(dst).includes('.stale.')) {
              orphanErrTmp = String(dst);
              fs.writeFileSync(path.join(orphanErrTmp, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }), 'utf8');
              fs.mkdirSync(lockOrphanErr, { recursive: true });
            }
          },
          rmSync(target, opts) {
            if (orphanErrTmp && path.resolve(String(target)) === path.resolve(orphanErrTmp)) {
              const noMsgErr = { code: 'EACCES' };
              throw noMsgErr;
            }
            return origRmSync.call(fs, target, opts);
          },
        },
        () => acquireExclusiveLockDetailed(lockOrphanErr, 2000, { retryDelaysMs: [] })
      );
      assert.equal(orphanErrRes.ok, false);
      assert.equal(orphanErrRes.code, 'LOCK_BUSY');
      const diags = getLockDiagnostics();
      assert.ok(diags.length >= beforeDiagCount);
      assert.ok(diags.some((d) => d.op === 'RECLAIM_RM_FAILED' && d.code === 'EACCES'));
    } finally {
      if (orphanErrTmp && fs.existsSync(orphanErrTmp)) origRmSync.call(fs, orphanErrTmp, { recursive: true, force: true });
      if (fs.existsSync(lockOrphanErr)) origRmSync.call(fs, lockOrphanErr, { recursive: true, force: true });
    }
  });
}));

test('fs-lock-atomic async vanish retry, movedDir vanish, and orphan stale cleanup', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0714', async () => {
  await withTempDir('extenra-cov-lock-async-', async (dir) => {
    const deadPid = findDeadPid();
    const fspBase = fs.promises;

    // 1. Async recheckDir vanish -> returns RETRY and next mkdir acquires lock
    const lockVanish = path.join(dir, 'lock-async-vanish');
    fs.mkdirSync(lockVanish, { recursive: true });
    fs.writeFileSync(path.join(lockVanish, 'owner.json'), JSON.stringify({ pid: deadPid, token: 'dead-a' }), 'utf8');
    backdateMtime(path.join(lockVanish, 'owner.json'));
    backdateMtime(lockVanish);
    const vanishBackup = path.join(dir, 'lock-async-vanish-bak');
    let vanishTriggered = false;
    const vanishFsp = Object.assign(Object.create(fspBase), {
      async lstat(target, opts) {
        const st = await fspBase.lstat(target, opts);
        if (!vanishTriggered && path.resolve(String(target)) === path.resolve(lockVanish, 'owner.json')) {
          vanishTriggered = true;
          await fspBase.rename(lockVanish, vanishBackup);
        }
        return st;
      },
    });
    try {
      const vanishRes = await acquireExclusiveLockDetailedAsync(lockVanish, 2000, {
        fsPromises: vanishFsp,
        retryDelaysMs: [],
      });
      assert.equal(vanishTriggered, true);
      assert.equal(vanishRes.ok, true);
      releaseExclusiveLock(lockVanish, vanishRes.token);
    } finally {
      if (fs.existsSync(vanishBackup)) fs.rmSync(vanishBackup, { recursive: true, force: true });
    }

    // 2. Async movedDir vanish immediately after rename -> BUSY
    const lockGone = path.join(dir, 'lock-async-gone');
    fs.mkdirSync(lockGone, { recursive: true });
    backdateMtime(lockGone);
    let goneTriggered = false;
    const goneFsp = Object.assign(Object.create(fspBase), {
      async rename(src, dst) {
        await fspBase.rename(src, dst);
        if (!goneTriggered && path.resolve(String(src)) === path.resolve(lockGone) && String(dst).includes('.stale.')) {
          goneTriggered = true;
          await fspBase.rm(dst, { recursive: true, force: true });
        }
      },
    });
    const goneRes = await acquireExclusiveLockDetailedAsync(lockGone, 2000, {
      fsPromises: goneFsp,
      retryDelaysMs: [],
    });
    assert.equal(goneTriggered, true);
    assert.equal(goneRes.ok, false);
    assert.equal(goneRes.code, 'LOCK_BUSY');

    // 3. Async orphan stale cleanup removes staleTmp and preserves winner lockPath
    const lockOrphan = path.join(dir, 'lock-async-orphan');
    fs.mkdirSync(lockOrphan, { recursive: true });
    backdateMtime(lockOrphan);
    let orphanTmp = null;
    const orphanFsp = Object.assign(Object.create(fspBase), {
      async rename(src, dst) {
        await fspBase.rename(src, dst);
        if (path.resolve(String(src)) === path.resolve(lockOrphan) && String(dst).includes('.stale.')) {
          orphanTmp = String(dst);
          fs.writeFileSync(path.join(orphanTmp, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }), 'utf8');
          fs.mkdirSync(lockOrphan, { recursive: true });
        }
      },
    });
    try {
      const orphanRes = await acquireExclusiveLockDetailedAsync(lockOrphan, 2000, {
        fsPromises: orphanFsp,
        retryDelaysMs: [],
      });
      assert.equal(orphanRes.ok, false);
      assert.equal(orphanRes.code, 'LOCK_BUSY');
      assert.ok(orphanTmp);
      assert.equal(fs.existsSync(orphanTmp), false);
      assert.equal(fs.existsSync(lockOrphan), true);
    } finally {
      if (orphanTmp && fs.existsSync(orphanTmp)) fs.rmSync(orphanTmp, { recursive: true, force: true });
      if (fs.existsSync(lockOrphan)) fs.rmSync(lockOrphan, { recursive: true, force: true });
    }

    // 4. Async orphan stale cleanup records RECLAIM_RM_FAILED when fsp.rm throws EACCES
    const lockOrphanErr = path.join(dir, 'lock-async-orphan-err');
    fs.mkdirSync(lockOrphanErr, { recursive: true });
    backdateMtime(lockOrphanErr);
    let orphanErrTmp = null;
    const orphanErrFsp = Object.assign(Object.create(fspBase), {
      async rename(src, dst) {
        await fspBase.rename(src, dst);
        if (path.resolve(String(src)) === path.resolve(lockOrphanErr) && String(dst).includes('.stale.')) {
          orphanErrTmp = String(dst);
          fs.writeFileSync(path.join(orphanErrTmp, 'owner.json'), JSON.stringify({ pid: process.pid, token: 'live' }), 'utf8');
          fs.mkdirSync(lockOrphanErr, { recursive: true });
        }
      },
      async rm(target, opts) {
        if (orphanErrTmp && path.resolve(String(target)) === path.resolve(orphanErrTmp)) {
          throw makeFsError('EACCES', 'async rm denied');
        }
        return fspBase.rm(target, opts);
      },
    });
    try {
      const errRes = await acquireExclusiveLockDetailedAsync(lockOrphanErr, 2000, {
        fsPromises: orphanErrFsp,
        retryDelaysMs: [],
      });
      assert.equal(errRes.ok, false);
      assert.equal(errRes.code, 'LOCK_BUSY');
      assert.ok(getLockDiagnostics().some((d) => d.op === 'RECLAIM_RM_FAILED' && d.message === 'async rm denied'));
    } finally {
      if (orphanErrTmp && fs.existsSync(orphanErrTmp)) fs.rmSync(orphanErrTmp, { recursive: true, force: true });
      if (fs.existsSync(lockOrphanErr)) fs.rmSync(lockOrphanErr, { recursive: true, force: true });
    }
  });
}));
