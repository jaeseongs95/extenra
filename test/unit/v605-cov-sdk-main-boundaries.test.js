'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const {
  transpileSingleEsmModule,
  transpileEsmTreeToCjsDir,
} = require('../../packages/sdk/src/esm-cjs-transpiler');
const agAddonPath = require.resolve('../../packages/sdk/bin/ag-addon');
const {
  MAX_MANIFEST_JSON_BYTES,
  SDK_CLI_ERROR,
  readBoundedRegularFileNoFollow,
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  isUnsafeSdkPath,
  cmdCheck,
  cmdBuildOrPack,
} = require(agAddonPath);
const testHostPath = require.resolve('../../packages/sdk/src/test-host');
const { TEST_HOST_ERROR, TEST_HOST_SURFACE, createTestHost } = require(testHostPath);
const {
  parseGitHubRepoUrl,
  requestGitHubUrl,
  extractTarGzSafe,
  extractTarGzSafeAsync,
  acquirePluginSyncLock,
  syncPluginDirectoryPreservingData,
  detectManifestPermissionExpansion,
  installAddonFromGitHub,
} = require('../../src/runtime/main/github-addon-installer');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const trustVerifierPath = require.resolve('../../src/runtime/main/trust-verifier');
const mainHookRunnerPath = require.resolve('../../src/runtime/main/main-hook-runner');
const { snapshotPluginBundleInMemory } = require(trustVerifierPath);
const { createMainHookRunner } = require(mainHookRunnerPath);
const { LIFECYCLE_STATES } = require('../../src/runtime/shared/constants');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
veridgerKind('UNIT');

function withTempDir(prefix, fn) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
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

function buildTarHeader(name, size, typeFlag = '0') {
  const hdr = Buffer.alloc(512, 0);
  hdr.write(name, 0, Math.min(Buffer.byteLength(name, 'utf8'), 100), 'utf8');
  hdr.write('0000644\0', 100, 8, 'ascii');
  hdr.write('0000000\0', 108, 8, 'ascii');
  hdr.write('0000000\0', 116, 8, 'ascii');
  hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  hdr.write('00000000000\0', 136, 12, 'ascii');
  hdr.fill(0x20, 148, 156);
  hdr[156] = typeFlag.charCodeAt(0);
  hdr.write('ustar\0', 257, 6, 'ascii');
  hdr.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (let i = 0; i < 512; i += 1) sum += hdr[i];
  hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return hdr;
}

function buildTarGz(entries) {
  const parts = [];
  for (const entry of entries) {
    const data = entry.isDir ? Buffer.alloc(0) : Buffer.from(entry.content, 'utf8');
    parts.push(buildTarHeader(entry.name, data.length, entry.isDir ? '5' : '0'));
    if (data.length > 0) {
      parts.push(data);
      const rem = data.length % 512;
      if (rem !== 0) parts.push(Buffer.alloc(512 - rem, 0));
    }
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts));
}

function createMinimalV4Manifest(pluginId = 'cov-test-addon', extra = {}) {
  return {
    schemaVersion: 4,
    apiVersion: 3,
    pluginId,
    displayName: pluginId,
    description: 'Boundary test plugin',
    version: '1.0.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererBundle: {
        rootDir: 'src',
        entryFile: 'index.js',
        format: 'cjs',
      },
    },
    permissions: {
      ui: { toasts: true, overlays: true, statusItems: true, settingsPages: true },
      storage: { maxBytes: 4096 },
    },
    ...extra,
  };
}

function makeFakeStat(overrides = {}) {
  return {
    dev: 1n,
    ino: 100n,
    nlink: 1n,
    size: 10n,
    mtimeMs: 1000,
    isSymbolicLink: () => false,
    isFile: () => true,
    isDirectory: () => false,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. packages/sdk/src/esm-cjs-transpiler.js
// ---------------------------------------------------------------------------

test('esm-cjs-transpiler tracks switch-case lexical shadowing and rejects var/unshadowed import mutation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0715', () => {
  const inputFiles = new Map([
    ['entry.mjs', {}],
    ['dep.mjs', {}],
  ]);

  const shadowed = `
    import { x, f, C, obj } from './dep.mjs';
    export function run(n) {
      switch (n) {
        case 1:
          let x = 1;
          x = 2;
          return x;
        case 2:
          function f() { return 1; }
          f = () => 2;
          return f();
        case 3:
          class C {}
          C = class D {};
          return C;
        case 4:
          const { a } = obj;
          return a;
        case 5:
          var ignoredVar = 1;
          ignoredVar = 2;
          return ignoredVar;
        default:
          return 0;
      }
    }
  `;
  const okRes = transpileSingleEsmModule(shadowed, 'entry.mjs', inputFiles, acorn);
  assert.match(okRes.cjsSource, /exports\.run = run;/);
  assert.deepEqual(Array.from(okRes.deps), ['dep.mjs']);

  const unshadowedInSwitch = `
    import { x } from './dep.mjs';
    export function bad(n) {
      switch (n) {
        case 1:
          x = 2;
          break;
        default:
          break;
      }
    }
  `;
  assert.throws(
    () => transpileSingleEsmModule(unshadowedInSwitch, 'entry.mjs', inputFiles, acorn),
    /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:mutated-import-binding:x/
  );

  const mutatedDiscriminant = `
    import { x } from './dep.mjs';
    export function badDisc() {
      switch (x = 9) {
        default:
          return 0;
      }
    }
  `;
  assert.throws(
    () => transpileSingleEsmModule(mutatedDiscriminant, 'entry.mjs', inputFiles, acorn),
    /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:mutated-import-binding:x/
  );
}));

test('esm-cjs-transpiler normalizes excludeDirs and skips exact/nested excluded trees', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0716', () => {
  withTempDir('extenra-esm-excl-', (root) => {
    const src = path.join(root, 'esm');
    const out = path.join(root, 'out');
    fs.mkdirSync(path.join(src, 'ignored', 'sub', 'deep'), { recursive: true });
    fs.mkdirSync(path.join(src, 'ExactSkip', 'nested'), { recursive: true });
    fs.mkdirSync(path.join(src, 'keep'), { recursive: true });
    fs.writeFileSync(path.join(src, 'ignored', 'sub', 'bad.mjs'), 'export * from "./missing.mjs";\n', 'utf8');
    fs.writeFileSync(path.join(src, 'ignored', 'sub', 'deep', 'bad2.mjs'), 'export * from "./missing.mjs";\n', 'utf8');
    fs.writeFileSync(path.join(src, 'ExactSkip', 'nested', 'bad3.mjs'), 'import.meta.url;\n', 'utf8');
    fs.writeFileSync(path.join(src, 'keep', 'val.mjs'), 'export const value = 7;\n', 'utf8');
    fs.writeFileSync(path.join(src, 'keep', 'index.mjs'), 'import { value } from "./val.mjs";\nexport default value;\n', 'utf8');

    const res = transpileEsmTreeToCjsDir(src, out, {
      acorn,
      excludeDirs: [123, '', '.', './ignored\\sub/', 'exactskip'],
    });
    assert.deepEqual(Array.from(res.files.keys()).sort(), ['keep/index.js', 'keep/val.js']);
    assert.equal(fs.existsSync(path.join(out, 'ignored')), false);
    assert.equal(fs.existsSync(path.join(out, 'ExactSkip')), false);
    assert.match(fs.readFileSync(path.join(out, 'keep', 'index.js'), 'utf8'), /require\("\.\/val\.js"\)/);

    const outNonArray = path.join(root, 'out-non-array');
    assert.throws(
      () => transpileEsmTreeToCjsDir(src, outNonArray, { acorn, excludeDirs: 'ignored/sub' }),
      /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:import-meta-forbidden/
    );
  });
}));

test('esm-cjs-transpiler validates JSON syntax, nesting depth, arrays, and dangerous keys', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0717', () => {
  withTempDir('extenra-esm-json-', (root) => {
    const validSrc = path.join(root, 'valid');
    const validOut = path.join(root, 'valid-out');
    fs.mkdirSync(validSrc, { recursive: true });
    fs.writeFileSync(
      path.join(validSrc, 'data.json'),
      JSON.stringify({ nested: { arr: [1, 'ok', null, { inner: true }] } }),
      'utf8'
    );
    fs.writeFileSync(path.join(validSrc, 'prim.json'), '42', 'utf8');
    fs.writeFileSync(path.join(validSrc, 'index.mjs'), 'import d from "./data.json";\nexport default d;\n', 'utf8');
    const okRes = transpileEsmTreeToCjsDir(validSrc, validOut, { acorn });
    assert.equal(okRes.files.has('data.json'), true);
    assert.equal(okRes.files.has('prim.json'), true);

    const badCases = [
      ['invalid', '{broken', /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:invalid-json:bad\.json/],
      ['proto', '{"safe":{"__proto__":{"polluted":1}}}', /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:unsafe-json-key:bad\.json:__proto__/],
      ['arr-ctor', '{"list":[{"constructor":{}}]}', /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:unsafe-json-key:bad\.json:constructor/],
      ['depth-obj', '{"a":'.repeat(66) + '1' + '}'.repeat(66), /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:json-max-depth-exceeded:bad\.json/],
      ['depth-arr', '['.repeat(66) + '1' + ']'.repeat(66), /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:json-max-depth-exceeded:bad\.json/],
    ];
    for (const [label, content, pattern] of badCases) {
      const src = path.join(root, `bad-${label}`);
      const out = path.join(root, `out-${label}`);
      fs.mkdirSync(src, { recursive: true });
      fs.writeFileSync(path.join(src, 'bad.json'), content, 'utf8');
      assert.throws(() => transpileEsmTreeToCjsDir(src, out, { acorn }), pattern);
    }
  });
}));

test('esm-cjs-transpiler enforces sibling extension collisions and total size limits', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0718', () => {
  withTempDir('extenra-esm-limits-', (root) => {
    const colSrc = path.join(root, 'collision');
    const colOut = path.join(root, 'collision-out');
    fs.mkdirSync(colSrc, { recursive: true });
    fs.writeFileSync(path.join(colSrc, 'mod.mjs'), 'export const a = 1;\n', 'utf8');
    fs.writeFileSync(path.join(colSrc, 'mod.js'), 'export const b = 2;\n', 'utf8');
    assert.throws(
      () => transpileEsmTreeToCjsDir(colSrc, colOut, { acorn }),
      /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:sibling-extension-collision/
    );

    const bigSrc = path.join(root, 'big');
    const bigOut = path.join(root, 'big-out');
    fs.mkdirSync(bigSrc, { recursive: true });
    const exactMaxChunk = Buffer.from(`{"s":"${'a'.repeat(512 * 1024 - 8)}"}`, 'utf8');
    assert.equal(exactMaxChunk.length, 512 * 1024);
    for (let i = 0; i < 16; i += 1) {
      fs.writeFileSync(path.join(bigSrc, `f${String(i).padStart(2, '0')}.json`), exactMaxChunk);
    }
    const extraPath = path.join(bigSrc, 'z-extra.json');
    fs.writeFileSync(extraPath, '{"a":1}', 'utf8');

    // First verify pre-read collect limit (> 8 MiB on disk).
    assert.throws(
      () => transpileEsmTreeToCjsDir(bigSrc, bigOut, { acorn }),
      /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:total-size-limit-exceeded/
    );

    // Then verify post-read total budget guard when a file grows after collect stat.
    const realLstat = fs.lstatSync;
    let extraLstatCalls = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          const st = realLstat(p, opts);
          if (path.resolve(p) === path.resolve(extraPath)) {
            extraLstatCalls += 1;
            if (extraLstatCalls === 1) {
              return new Proxy(st, {
                get(target, prop) {
                  if (prop === 'size') return 0n;
                  const val = Reflect.get(target, prop, target);
                  return typeof val === 'function' ? val.bind(target) : val;
                },
              });
            }
          }
          return st;
        },
      },
      () => {
        assert.throws(
          () => transpileEsmTreeToCjsDir(bigSrc, bigOut, { acorn }),
          /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:total-size-limit-exceeded/
        );
      }
    );
    assert.ok(extraLstatCalls >= 2);
  });
}));

test('esm-cjs-transpiler rejects TOCTOU file identity swaps, close failures, and unsafe atomic output swaps', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0719', () => {
  withTempDir('extenra-esm-toctou-', (root) => {
    const src = path.join(root, 'src');
    const out = path.join(root, 'out');
    fs.mkdirSync(src, { recursive: true });
    const entry = path.join(src, 'index.mjs');
    fs.writeFileSync(entry, 'export const ok = 1;\n', 'utf8');

    const realLstat = fs.lstatSync;
    const realFstat = fs.fstatSync;
    const realClose = fs.closeSync;
    const realWriteFile = fs.writeFileSync;

    // 1. Pre-open disappearance between collect and read.
    let entryLstatCount = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(entry)) {
            entryLstatCount += 1;
            if (entryLstatCount === 2) {
              throw Object.assign(new Error('missing'), { code: 'ENOENT' });
            }
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(
          () => transpileEsmTreeToCjsDir(src, out, { acorn }),
          /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:non-regular-or-hardlink:index\.mjs/
        );
      }
    );

    // 2. Post-open fstat dev/ino mismatch.
    for (const [label, patch] of [
      ['dev', (st) => ({ dev: st.dev + 99n })],
      ['ino', (st) => ({ ino: st.ino + 99n })],
    ]) {
      withPatchedProps(
        fs,
        {
          fstatSync(fd, opts) {
            const st = realFstat(fd, opts);
            const delta = patch(st);
            return new Proxy(st, {
              get(target, prop) {
                if (Object.hasOwn(delta, prop)) return delta[prop];
                const val = Reflect.get(target, prop, target);
                return typeof val === 'function' ? val.bind(target) : val;
              },
            });
          },
        },
        () => {
          assert.throws(
            () => transpileEsmTreeToCjsDir(src, out, { acorn }),
            /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:non-regular-or-hardlink:index\.mjs/,
            `expected ${label} mismatch to fail`
          );
        }
      );
    }

    // 3. closeSync failure on read path propagates when there is no primary error.
    let closeCalls = 0;
    withPatchedProps(
      fs,
      {
        closeSync(fd) {
          closeCalls += 1;
          realClose(fd);
          if (closeCalls === 1) {
            throw Object.assign(new Error('close-read-fail'), { code: 'EIO' });
          }
        },
      },
      () => {
        assert.throws(() => transpileEsmTreeToCjsDir(src, out, { acorn }), /close-read-fail/);
      }
    );

    // 4. Output replaced with symlink right before atomic rename.
    const destFile = path.join(out, 'index.js');
    let destChecks = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(destFile)) {
            destChecks += 1;
            if (destChecks === 2) {
              return makeFakeStat({ isSymbolicLink: () => true, isFile: () => false });
            }
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(
          () => transpileEsmTreeToCjsDir(src, out, { acorn }),
          /ERR_SDK_ESM_UNSUPPORTED_SYNTAX:unsafe-output-file:index\.js/
        );
      }
    );
    assert.deepEqual(fs.readdirSync(out), []);

    // 5. writeFileSync failure triggers closeSync + tmp unlink while preserving primary error.
    let writeFailed = false;
    let closedAfterWriteFail = false;
    withPatchedProps(
      fs,
      {
        writeFileSync(fdOrPath, data, opts) {
          if (typeof fdOrPath === 'number') {
            writeFailed = true;
            throw Object.assign(new Error('disk-full'), { code: 'ENOSPC' });
          }
          return realWriteFile(fdOrPath, data, opts);
        },
        closeSync(fd) {
          realClose(fd);
          if (writeFailed && !closedAfterWriteFail) {
            closedAfterWriteFail = true;
            throw Object.assign(new Error('secondary-close-err'), { code: 'EIO' });
          }
        },
      },
      () => {
        assert.throws(() => transpileEsmTreeToCjsDir(src, out, { acorn }), /disk-full/);
      }
    );
    assert.equal(closedAfterWriteFail, true);
    assert.deepEqual(fs.readdirSync(out), []);
  });
}));

// ---------------------------------------------------------------------------
// 2. packages/sdk/bin/ag-addon.js
// ---------------------------------------------------------------------------

test('ag-addon rejects unsafe monorepo module entry on load', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0720', () => {
  const savedAgAddon = require.cache[agAddonPath];
  const realLstat = fs.lstatSync;
  const domainEnumsPath = path.resolve(__dirname, '..', '..', 'src', 'core', 'domain-enums.js');
  try {
    Reflect.deleteProperty(require.cache, agAddonPath);
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === domainEnumsPath) {
            return makeFakeStat({ isSymbolicLink: () => true, isFile: () => false });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(() => require(agAddonPath), /Unsafe monorepo module entry/);
      }
    );
  } finally {
    if (savedAgAddon) {
      require.cache[agAddonPath] = savedAgAddon;
    } else {
      Reflect.deleteProperty(require.cache, agAddonPath);
    }
  }
}));

test('ag-addon readBoundedRegularFileNoFollow blocks junction ancestors, stat mismatches, open/close/hardlink faults', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0721', () => {
  withTempDir('extenra-ag-read-', (root) => {
    const realSub = path.join(root, 'real');
    const junctionSub = path.join(root, 'junc');
    fs.mkdirSync(realSub, { recursive: true });
    const filePath = path.join(realSub, 'addon-manifest.json');
    fs.writeFileSync(filePath, '{"ok":true}', 'utf8');
    fs.symlinkSync(realSub, junctionSub, 'junction');

    // Ancestor junction rejected.
    assert.throws(
      () => readBoundedRegularFileNoFollow(path.join(junctionSub, 'addon-manifest.json'), 1024, 'manifest'),
      (err) => err && err.code === SDK_CLI_ERROR.INVALID_MANIFEST_PATH && /non-regular:manifest/.test(err.message)
    );

    // Non-regular directory rejected.
    assert.throws(
      () => readBoundedRegularFileNoFollow(realSub, 1024, 'dir-manifest'),
      (err) => err && err.code === SDK_CLI_ERROR.INVALID_MANIFEST_PATH && /non-regular:dir-manifest/.test(err.message)
    );

    const realLstat = fs.lstatSync;
    const realOpen = fs.openSync;
    const realFstat = fs.fstatSync;
    const realClose = fs.closeSync;

    // Unexpected lstat error wrapped as ERR_MANIFEST_READ_FAILED.
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(filePath)) {
            throw Object.assign(new Error('stat-io'), { code: 'EIO' });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(
          () => readBoundedRegularFileNoFollow(filePath, 1024, 'stat-fail'),
          (err) => err && err.code === 'ERR_MANIFEST_READ_FAILED' && /stat-io/.test(err.message)
        );
      }
    );

    // openSync failure wrapped as ERR_MANIFEST_READ_FAILED.
    withPatchedProps(
      fs,
      {
        openSync(p, flags, mode) {
          if (path.resolve(p) === path.resolve(filePath)) {
            throw Object.assign(new Error('open-denied'), { code: 'EACCES' });
          }
          return realOpen(p, flags, mode);
        },
      },
      () => {
        assert.throws(
          () => readBoundedRegularFileNoFollow(filePath, 1024, 'open-fail'),
          (err) => err && err.code === 'ERR_MANIFEST_READ_FAILED' && /open-denied/.test(err.message)
        );
      }
    );

    // fstat dev/ino mismatch and post-open hardlink rejection.
    for (const [label, delta, pattern] of [
      ['dev', { dev: 77777n }, /non-regular:fstat-dev/],
      ['ino', { ino: 88888n }, /non-regular:fstat-ino/],
      ['nlink', { nlink: 2n }, /hardlink:fstat-nlink/],
    ]) {
      withPatchedProps(
        fs,
        {
          fstatSync(fd, opts) {
            const st = realFstat(fd, opts);
            return new Proxy(st, {
              get(target, prop) {
                if (Object.hasOwn(delta, prop)) return delta[prop];
                const val = Reflect.get(target, prop, target);
                return typeof val === 'function' ? val.bind(target) : val;
              },
            });
          },
        },
        () => {
          assert.throws(
            () => readBoundedRegularFileNoFollow(filePath, 1024, `fstat-${label}`),
            (err) => err && err.code === SDK_CLI_ERROR.INVALID_MANIFEST_PATH && pattern.test(err.message)
          );
        }
      );
    }

    // closeSync error propagates when read itself succeeded.
    withPatchedProps(
      fs,
      {
        closeSync(fd) {
          realClose(fd);
          throw Object.assign(new Error('close-io'), { code: 'EIO' });
        },
      },
      () => {
        assert.throws(() => readBoundedRegularFileNoFollow(filePath, 1024, 'close-fail'), /close-io/);
      }
    );
  });
}));

test('ag-addon enforces path safety, case-sensitivity probe error propagation, acorn guard, and validator/build errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0722', () => {
  assert.equal(isUnsafeSdkPath('src/trailing.'), true);
  assert.equal(isUnsafeSdkPath('src/trailing '), true);
  assert.equal(isUnsafeSdkPath('src/ok.js'), false);

  withTempDir('extenra-ag-cli-', (root) => {
    const srcDir = path.join(root, 'src');
    const esmDir = path.join(root, 'esm');
    fs.mkdirSync(srcDir, { recursive: true });
    fs.mkdirSync(esmDir, { recursive: true });
    fs.writeFileSync(path.join(srcDir, 'index.js'), 'module.exports = function setup() {};\n', 'utf8');
    fs.writeFileSync(path.join(esmDir, 'index.mjs'), 'export default function setup() {}\n', 'utf8');
    const manifestPath = path.join(root, 'addon-manifest.json');
    fs.writeFileSync(manifestPath, JSON.stringify(createMinimalV4Manifest()), 'utf8');

    const realLstat = fs.lstatSync;
    const realReadlink = fs.readlinkSync;
    const acornBundlePath = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'dist', 'acorn.cjs');
    const nmAcornDir = path.resolve(__dirname, '..', '..', 'node_modules', 'acorn');

    // Case-sensitivity probe rethrows unexpected lstat errors (orig & flipped paths) after inspectSafeRootDir.
    const realRoot = fs.realpathSync(root);
    let origRootHits = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(realRoot)) {
            origRootHits += 1;
            if (origRootHits >= 2) {
              throw Object.assign(new Error('orig-probe-io'), { code: 'EIO' });
            }
          }
          return realLstat(p, opts);
        },
      },
      () => {
        const res = resolveContainedRelativePath(root, 'src/index.js', { mustExist: true });
        assert.equal(res.ok, false);
        assert.match(res.error, /orig-probe-io/);
      }
    );

    const flippedRoot = realRoot.toLowerCase() === realRoot ? realRoot.toUpperCase() : realRoot.toLowerCase();
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (p === flippedRoot && flippedRoot !== realRoot) {
            throw Object.assign(new Error('flip-probe-io'), { code: 'EIO' });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        const res = resolveContainedRelativePath(root, 'src/index.js', { mustExist: true });
        assert.equal(res.ok, false);
        assert.match(res.error, /flip-probe-io/);
      }
    );

    // Canonical darwin system symlink readlink error propagation.
    const realDirname = path.dirname;
    let fakeTmpChecked = false;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (p === '/tmp') {
            return makeFakeStat({ isSymbolicLink: () => true, isDirectory: () => false });
          }
          return realLstat(p, opts);
        },
        readlinkSync(p, opts) {
          if (p === '/tmp') {
            throw Object.assign(new Error('readlink-io'), { code: 'EIO' });
          }
          return realReadlink(p, opts);
        },
      },
      () => {
        withPatchedProps(
          path,
          {
            dirname(p) {
              if (!fakeTmpChecked && p === path.join('/tmp', 'sub', 'a.json')) {
                fakeTmpChecked = true;
                return '/tmp';
              }
              return realDirname(p);
            },
          },
          () => {
            assert.throws(
              () => readBoundedRegularFileNoFollow(path.join('/tmp', 'sub', 'a.json'), 1024, 'darwin-probe'),
              (err) => err && err.code === 'ERR_MANIFEST_READ_FAILED' && /readlink-io/.test(err.message)
            );
          }
        );
      }
    );
    assert.equal(fakeTmpChecked, true);

    // Unsafe acorn candidate throws.
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === acornBundlePath) {
            return makeFakeStat({ isSymbolicLink: () => true, isFile: () => false, isDirectory: () => false });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(() => scanUnsafeSinksAst('const a = 1;'), /Unsafe acorn candidate/);
      }
    );

    // Directory acorn candidate whose resolve throws MODULE_NOT_FOUND falls through cleanly.
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === acornBundlePath) return null;
          if (path.resolve(p) === nmAcornDir) {
            return makeFakeStat({ isSymbolicLink: () => false, isFile: () => false, isDirectory: () => true });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        const scanRes = scanUnsafeSinksAst('const ok = 1;');
        assert.equal(scanRes.ok, true);
      }
    );

    // Validator candidate is a directory (unsafe validator entry).
    const badValidatorDir = path.join(root, 'val-dir');
    fs.mkdirSync(badValidatorDir);
    const dirValRes = cmdCheck(root, { validatorCandidates: [badValidatorDir] });
    assert.equal(dirValRes.ok, false);
    assert.equal(dirValRes.reason, SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE);
    assert.match(dirValRes.errors.join(' '), /unsafe validator entry/);

    // Validator candidate lacks validateAddonManifest export.
    const emptyValFile = path.join(root, 'empty-validator.js');
    fs.writeFileSync(emptyValFile, 'module.exports = {};\n', 'utf8');
    const emptyValRes = cmdCheck(root, { validatorCandidates: [emptyValFile] });
    assert.equal(emptyValRes.ok, false);
    assert.equal(emptyValRes.reason, SDK_CLI_ERROR.MANIFEST_VALIDATOR_UNAVAILABLE);
    assert.match(emptyValRes.errors.join(' '), /missing validateAddonManifest export/);

    // Manifest overlapping rendererBundle.rootDir rejected before staging.
    const overlapManifest = path.join(srcDir, 'nested-manifest.json');
    fs.writeFileSync(overlapManifest, JSON.stringify(createMinimalV4Manifest('overlap-addon')), 'utf8');
    const overlapRes = cmdBuildOrPack(root, 'build', { manifest: 'src/nested-manifest.json' });
    assert.equal(overlapRes.ok, false);
    assert.equal(overlapRes.reason, SDK_CLI_ERROR.INVALID_MANIFEST_PATH);
    assert.match(overlapRes.errors.join(' '), /must not overlap rendererBundle\.rootDir/);

    // --from-esm rejects output manifest exceeding MAX_MANIFEST_JSON_BYTES after pretty-printing.
    const bigValFile = path.join(root, 'pass-validator.js');
    fs.writeFileSync(bigValFile, 'module.exports = { validateAddonManifest: (m) => ({ ok: true, manifest: m }) };\n', 'utf8');
    const bigManifest = createMinimalV4Manifest('big-manifest-addon', {
      padding: Array.from({ length: 130000 }, () => 1),
    });
    const minified = JSON.stringify(bigManifest);
    assert.ok(minified.length < MAX_MANIFEST_JSON_BYTES);
    assert.ok(JSON.stringify(bigManifest, null, 2).length > MAX_MANIFEST_JSON_BYTES);
    fs.writeFileSync(path.join(root, 'big-manifest.json'), minified, 'utf8');
    const bigBuildRes = cmdBuildOrPack(root, 'build', {
      manifest: 'big-manifest.json',
      fromEsm: 'esm',
      validatorCandidates: [bigValFile],
    });
    assert.equal(bigBuildRes.ok, false);
    assert.equal(bigBuildRes.reason, SDK_CLI_ERROR.INVALID_MANIFEST_PATH);
    assert.match(bigBuildRes.errors.join(' '), /manifest-too-large:big-manifest\.json/);
  });
}));

// ---------------------------------------------------------------------------
// 3. packages/sdk/src/test-host.js
// ---------------------------------------------------------------------------

test('test-host rejects unsafe monorepo module entry on load', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0723', () => {
  const savedTestHost = require.cache[testHostPath];
  const realLstat = fs.lstatSync;
  const domainEnumsPath = path.resolve(__dirname, '..', '..', 'src', 'core', 'domain-enums.js');
  try {
    Reflect.deleteProperty(require.cache, testHostPath);
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === domainEnumsPath) {
            return makeFakeStat({ isSymbolicLink: () => true, isFile: () => false });
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(() => require(testHostPath), /Unsafe monorepo module entry/);
      }
    );
  } finally {
    if (savedTestHost) {
      require.cache[testHostPath] = savedTestHost;
    } else {
      Reflect.deleteProperty(require.cache, testHostPath);
    }
  }
}));

test('test-host validates configBridge conflicts, reserved IDs, writeConfigScope edge states, and mountPluginDir guards', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0724', async () => {
  const host = createTestHost({
    configScopes: {
      'scope-null': null,
    },
  });

  // Conflicting configBridge and permissions.configBridge rejected after canonicalization.
  await assert.rejects(
    () =>
      host.mountPlugin(
        {
          pluginId: 'conflict-cb',
          trustLevel: 'trusted',
          configBridge: {
            scopes: [
              { scopeId: 'b-scope', access: 'rw', maxBytes: 4096 },
              { scopeId: 'a-scope', access: 'ro', maxBytes: 12 },
              null,
            ],
          },
          permissions: {
            configBridge: {
              scopes: [{ scopeId: 'a-scope', access: 'rw', maxBytes: 8192 }],
            },
          },
        },
        () => {}
      ),
    /Conflicting configBridge and permissions\.configBridge/
  );

  // Missing scope in host store vs null scope entry in host store.
  const ctx = await host.mountPlugin(
    {
      pluginId: 'cb-edge-addon',
      trustLevel: 'trusted',
      configBridge: {
        scopes: [
          { scopeId: 'missing-scope', access: 'rw', maxBytes: 4096 },
          { scopeId: 'scope-null', access: 'rw', maxBytes: 4096 },
        ],
      },
    },
    () => {}
  );
  const missingRes = await ctx.configBridge.write('missing-scope', { x: 1 });
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.reason, TEST_HOST_ERROR.CONFIG_SCOPE_NOT_FOUND);
  const nullScopeRes = await ctx.configBridge.write('scope-null', { x: 2 });
  assert.equal(nullScopeRes.ok, true);
  assert.deepEqual(nullScopeRes.snapshot.data, { x: 2 });

  // Windows reserved pluginId mounts factory-map bundle cleanly without temp files.
  const reservedMount = await host.mountPlugin(
    createMinimalV4Manifest('CON'),
    {
      modules: {
        'index.js': (mod) => {
          mod.exports = function setup() {};
        },
      },
      entryKey: 'index.js',
    }
  );
  assert.equal(reservedMount.ok, true);
  assert.equal(reservedMount.pluginId, 'CON');

  // Non-string pluginDir rejected.
  await assert.rejects(() => host.mountPluginDir(null), /ERR_INVALID_MANIFEST_PATH:unsafe-plugin-dir/);

  // Hardlinked manifest file rejected and unexpected lstat error rethrown.
  await withTempDir('extenra-th-dir-', async (dir) => {
    const manifestPath = path.join(dir, 'addon-manifest.json');
    const twinPath = path.join(dir, 'manifest-hardlink.json');
    fs.writeFileSync(manifestPath, JSON.stringify(createMinimalV4Manifest('hl-addon')), 'utf8');
    fs.linkSync(manifestPath, twinPath);
    await assert.rejects(
      () => host.mountPluginDir(dir),
      /ERR_INVALID_MANIFEST_PATH:Hardlinked file entry forbidden in addon-manifest\.json path: addon-manifest\.json/
    );
    fs.unlinkSync(twinPath);

    // TOCTOU hardlink appearing after resolveContainedRelativePath passes hits post-probe check.
    const realLstat = fs.lstatSync;
    let manifestProbeCount = 0;
    await withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(manifestPath)) {
            manifestProbeCount += 1;
            if (manifestProbeCount === 2) {
              return makeFakeStat({ nlink: 2n });
            }
          }
          return realLstat(p, opts);
        },
      },
      async () => {
        await assert.rejects(
          () => host.mountPluginDir(dir),
          /ERR_INVALID_MANIFEST_PATH:invalid-manifest-entry:addon-manifest\.json/
        );
      }
    );

    await withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(path.join(dir, 'addon-manifest.v4.json'))) {
            throw Object.assign(new Error('th-lstat-io'), { code: 'EIO' });
          }
          return realLstat(p, opts);
        },
      },
      async () => {
        await assert.rejects(() => host.mountPluginDir(dir), /th-lstat-io/);
      }
    );
  });

  // Raw JS source strings are forbidden; mountPluginDir cleans require.cache on failure; dispose() rejects post-dispose mounts and aggregates cleanup errors.
  const sampleManifest = createMinimalV4Manifest('temp-fault-addon');
  await assert.rejects(
    () => host.mountPlugin(sampleManifest, { files: { 'index.js': 'module.exports = function setup() {};\n' }, entryKey: 'index.js' }),
    new RegExp(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN)
  );
  await assert.rejects(
    () => host.mountPlugin(sampleManifest, 'module.exports = function setup() {};\n'),
    new RegExp(TEST_HOST_ERROR.DYNAMIC_SOURCE_EXECUTION_FORBIDDEN)
  );

  await withTempDir('extenra-th-cache-', async (dir) => {
    const entryPath = path.join(dir, 'src', 'index.js');
    fs.mkdirSync(path.dirname(entryPath), { recursive: true });
    fs.writeFileSync(path.join(dir, 'addon-manifest.json'), JSON.stringify(createMinimalV4Manifest('cache-fail-addon')), 'utf8');
    fs.writeFileSync(entryPath, 'module.exports = function setup() { throw new Error("dir-setup-boom"); };\n', 'utf8');
    await assert.rejects(() => host.mountPluginDir(dir), /dir-setup-boom/);
    assert.equal(Object.hasOwn(require.cache, fs.realpathSync(entryPath)), false);
  });

  const disposableHost = createTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });
  const dCtx = await disposableHost.mountPlugin(createMinimalV4Manifest('disp-addon'), (c) => {
    c.ui.showToast({ message: 'hi' });
  });
  assert.ok(dCtx);
  disposableHost.dispose();
  assert.equal(disposableHost.doc.querySelector('[data-addon-host-toast-root="1"]'), null);
  assert.throws(() => disposableHost.getToasts(), /ERR_FORBIDDEN_HOST_TOKEN/);
  await assert.rejects(
    () => disposableHost.mountPlugin(createMinimalV4Manifest('post-disp'), () => {}),
    new RegExp(TEST_HOST_ERROR.HOST_DISPOSED)
  );
  await assert.rejects(
    () => disposableHost.mountPluginDir(process.cwd()),
    new RegExp(TEST_HOST_ERROR.HOST_DISPOSED)
  );

  const errKernelPath = require.resolve('../../src/runtime/renderer/kernel.js');
  const origKernelCache = require.cache[errKernelPath];
  const origTestHostCache = require.cache[testHostPath];
  const realCreateRendererKernel = origKernelCache
    ? origKernelCache.exports.createRendererKernel
    : require(errKernelPath).createRendererKernel;
  try {
    require.cache[errKernelPath] = {
      id: errKernelPath,
      filename: errKernelPath,
      loaded: true,
      exports: {
        createRendererKernel(doc, win) {
          const real = realCreateRendererKernel(doc, win);
          return Object.freeze({
            ...real,
            disposePlugin() {
              throw new Error('dispose-plugin-boom');
            },
          });
        },
      },
    };
    delete require.cache[testHostPath];
    const { createTestHost: createFaultyTestHost } = require(testHostPath);
    const errHost = createFaultyTestHost({ surface: TEST_HOST_SURFACE.DESKTOP });
    await errHost.mountPlugin(createMinimalV4Manifest('err-disp'), (c) => {
      c.events.on('x', () => {});
    });
    assert.throws(
      () => errHost.dispose(),
      (err) => err instanceof AggregateError && /dispose-plugin-boom/.test(String(err.errors[0] && err.errors[0].message))
    );
    assert.doesNotThrow(() => errHost.dispose());
  } finally {
    if (origKernelCache) require.cache[errKernelPath] = origKernelCache;
    else delete require.cache[errKernelPath];
    if (origTestHostCache) require.cache[testHostPath] = origTestHostCache;
    else delete require.cache[testHostPath];
  }
}));

// ---------------------------------------------------------------------------
// 4. src/runtime/main/github-addon-installer.js
// ---------------------------------------------------------------------------

test('github-addon-installer validates dot-segment refs, incomplete/early-close HTTP responses, and archive target checks', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0725', async () => {
  // Dot segment in git ref rejected by isValidGitRef.
  assert.deepEqual(parseGitHubRepoUrl('owner/repo', 'v1/./patch'), {
    ok: false,
    reason: 'ERR_INVALID_GITHUB_URL',
  });
  assert.deepEqual(parseGitHubRepoUrl('owner/repo', '.'), {
    ok: false,
    reason: 'ERR_INVALID_GITHUB_URL',
  });

  // Incomplete 'end' and early 'close' responses fail closed.
  for (const mode of ['incomplete-end', 'early-close']) {
    const fakeHttps = {
      request(_opts, cb) {
        const req = new EventEmitter();
        req.destroy = () => {};
        req.end = () => {
          const res = new EventEmitter();
          res.statusCode = 200;
          res.headers = {};
          res.complete = false;
          res.resume = () => {};
          cb(res);
          queueMicrotask(() => {
            if (mode === 'incomplete-end') {
              res.emit('end');
            } else {
              res.emit('close');
            }
          });
        };
        return req;
      },
    };
    const r = await requestGitHubUrl('https://github.com/owner/repo/archive/refs/tags/v1.0.0.tar.gz', {
      httpsModule: fakeHttps,
      lookupFn: async () => [{ address: '140.82.121.3', family: 4 }],
    });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'ERR_GITHUB_NETWORK_FAILED');
  }

  // extractTarGzSafe / extractTarGzSafeAsync reject non-directory pre/post targets.
  await withTempDir('extenra-tar-target-', async (root) => {
    const gz = buildTarGz([{ name: 'pkg/index.js', content: 'module.exports = 1;\n' }]);
    const regularTarget = path.join(root, 'not-a-dir.txt');
    fs.writeFileSync(regularTarget, 'file', 'utf8');

    assert.throws(() => extractTarGzSafe(gz, regularTarget), /ERR_ARCHIVE_UNSAFE_PATH/);
    await assert.rejects(() => extractTarGzSafeAsync(gz, regularTarget), /ERR_ARCHIVE_UNSAFE_PATH/);

    // Post-mkdir sync stat flipping to non-directory.
    const syncOut = path.join(root, 'sync-out');
    const realLstat = fs.lstatSync;
    let syncChecks = 0;
    withPatchedProps(
      fs,
      {
        lstatSync(p, opts) {
          if (path.resolve(p) === path.resolve(syncOut)) {
            syncChecks += 1;
            if (syncChecks === 2) {
              return makeFakeStat({ isDirectory: () => false, isFile: () => true });
            }
          }
          return realLstat(p, opts);
        },
      },
      () => {
        assert.throws(() => extractTarGzSafe(gz, syncOut), /ERR_ARCHIVE_UNSAFE_PATH/);
      }
    );

    // Post-mkdir async stat flipping to non-directory.
    const asyncOut = path.join(root, 'async-out');
    let asyncChecks = 0;
    const mockFsPromises = {
      lstat: async (p, opts) => {
        if (path.resolve(p) === path.resolve(asyncOut)) {
          asyncChecks += 1;
          if (asyncChecks === 2) {
            return makeFakeStat({ isDirectory: () => false, isFile: () => true });
          }
        }
        return fs.promises.lstat(p, opts);
      },
      mkdir: (...args) => fs.promises.mkdir(...args),
      realpath: (...args) => fs.promises.realpath(...args),
      writeFile: (...args) => fs.promises.writeFile(...args),
    };
    await assert.rejects(
      () => extractTarGzSafeAsync(gz, asyncOut, { fsPromises: mockFsPromises }),
      /ERR_ARCHIVE_UNSAFE_PATH/
    );
  });
}));

test('github-addon-installer rejects mutating stale sync lock snapshots and detects configBridge action expansions', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0726', () => {
  const parentDir = path.join(os.tmpdir(), 'extenra-lock-snap-test');
  for (const [label, mutateSecond] of [
    ['non-file', () => ({ stat: makeFakeStat({ isFile: () => false }), text: null })],
    ['token-changed', () => ({ stat: makeFakeStat({ ino: 55n }), text: JSON.stringify({ pid: 999999, token: 'tok2', acquiredAt: 100 }) })],
    ['pid-changed', () => ({ stat: makeFakeStat({ ino: 55n }), text: JSON.stringify({ pid: 888888, token: 'tok1', acquiredAt: 100 }) })],
    ['acquired-changed', () => ({ stat: makeFakeStat({ ino: 55n }), text: JSON.stringify({ pid: 999999, token: 'tok1', acquiredAt: 200 }) })],
  ]) {
    let readCount = 0;
    let statCount = 0;
    const baseText = JSON.stringify({ pid: 999999, token: 'tok1', acquiredAt: 100 });
    const fakeFsSync = {
      mkdirSync() {},
      lstatSync(p) {
        if (!String(p).endsWith('.extenra-sync.lock')) {
          return makeFakeStat({ isDirectory: () => true, isFile: () => false });
        }
        statCount += 1;
        // Calls: preStat (1), first EEXIST st (2), recheckStat (3).
        if (statCount === 1) return null;
        if (statCount === 3) return mutateSecond().stat;
        return makeFakeStat({ ino: 55n });
      },
      writeFileSync() {
        throw Object.assign(new Error('exists'), { code: 'EEXIST' });
      },
      readFileSync() {
        readCount += 1;
        return readCount >= 2 ? mutateSecond().text : baseText;
      },
      unlinkSync() {
        throw new Error(`must not unlink mutated lock (${label})`);
      },
    };
    assert.throws(
      () =>
        acquirePluginSyncLock(parentDir, 'demo-plugin', {
          fsSync: fakeFsSync,
          staleMs: 1000,
          isPidAliveFn: () => false,
          nowFn: () => 50000,
        }),
      /ERR_PLUGIN_SYNC_LOCK_BUSY/
    );
  }

  // configBridge action addition and scope reassignment trigger permission expansion.
  const prev = {
    schemaVersion: 4,
    permissions: {},
    configBridge: {
      scopes: [{ scopeId: 's1', access: 'ro' }],
      actions: [{ id: 'a1', scopeId: 's1' }, null],
    },
  };
  const next = {
    schemaVersion: 4,
    permissions: {},
    configBridge: {
      scopes: [{ scopeId: 's1', access: 'ro' }],
      actions: [null, { id: 'a1', scopeId: 's2' }, { id: 'a2', scopeId: 's1' }],
    },
  };
  const exp = detectManifestPermissionExpansion(prev, next);
  assert.equal(exp.expanded, true);
  assert.equal(exp.details.includes('configBridge.actionScope:a1'), true);
  assert.equal(exp.details.includes('configBridge.action:a2'), true);
}));

test('github-addon-installer deferred backup finalize/rollback covers idempotency, failure paths, and install rollback', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0727', async () => {
  await withTempDir('extenra-gh-sync-', async (root) => {
    const pluginsRoot = path.join(root, 'plugins');
    const targetDir = path.join(pluginsRoot, 'demo');
    const stagedDir = path.join(root, 'staged');
    fs.mkdirSync(path.join(targetDir, 'data'), { recursive: true });
    fs.writeFileSync(path.join(targetDir, 'addon-manifest.json'), '{"version":"1.0.0"}', 'utf8');
    fs.writeFileSync(path.join(targetDir, 'data', 'state.json'), '{"keep":true}', 'utf8');
    fs.mkdirSync(stagedDir, { recursive: true });
    fs.writeFileSync(path.join(stagedDir, 'addon-manifest.json'), '{"version":"2.0.0"}', 'utf8');

    // 1. finalize() failure -> neutralization failure -> idempotent second finalize + rollback-after-finalize.
    const diags = [];
    const failingFinalizePromises = {
      ...fs.promises,
      rm: async (p, opts) => {
        if (String(p).includes('.extenra-bak.')) {
          throw Object.assign(new Error('rm-denied'), { code: 'EACCES' });
        }
        return fs.promises.rm(p, opts);
      },
      rmdir: async (p, opts) => {
        if (String(p).includes('.extenra-bak.')) {
          throw Object.assign(new Error('rmdir-denied'), { code: 'EACCES' });
        }
        return fs.promises.rmdir(p, opts);
      },
      unlink: async (p) => {
        if (String(p).includes('.extenra-bak.')) {
          throw Object.assign(new Error('unlink-denied'), { code: 'EACCES' });
        }
        return fs.promises.unlink(p);
      },
      readdir: async (p, opts) => {
        if (String(p).includes('.extenra-bak.')) {
          throw Object.assign(new Error('readdir-denied'), { code: 'EACCES' });
        }
        return fs.promises.readdir(p, opts);
      },
    };
    const swap1 = await syncPluginDirectoryPreservingData(stagedDir, targetDir, {
      lockHeld: true,
      deferBackupCleanup: true,
      fsPromises: failingFinalizePromises,
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
    });
    assert.equal(swap1.mode, 'atomic-swap');
    const fin1 = await swap1.finalize();
    assert.equal(fin1.backupCleaned, false);
    const fin2 = await swap1.finalize();
    assert.equal(fin2.backupCleaned, true);
    const rbAfterFin = await swap1.rollback();
    assert.deepEqual(rbAfterFin, { ok: false, rollbackErrorCode: 'ERR_PLUGIN_ROLLBACK_ALREADY_FINALIZED' });
    assert.equal(diags.some((d) => d.code === 'PLUGIN_SYNC_BACKUP_CLEANUP_ERR'), true);
    assert.equal(diags.some((d) => d.code === 'PLUGIN_SYNC_NEUTRALIZE_ERR'), true);

    // 2. rollback() move target -> failedTmp failure.
    const staged2 = path.join(root, 'staged2');
    fs.mkdirSync(staged2, { recursive: true });
    fs.writeFileSync(path.join(staged2, 'addon-manifest.json'), '{"version":"2.1.0"}', 'utf8');
    const failFirstRename = {
      ...fs.promises,
      rename: async (from, to) => {
        if (String(to).endsWith('.failed')) {
          throw Object.assign(new Error('move-failed'), { code: 'EACCES' });
        }
        return fs.promises.rename(from, to);
      },
    };
    const swap2 = await syncPluginDirectoryPreservingData(staged2, targetDir, {
      lockHeld: true,
      deferBackupCleanup: true,
      fsPromises: failFirstRename,
    });
    const rbFail1 = await swap2.rollback();
    assert.equal(rbFail1.ok, false);
    assert.equal(rbFail1.rollbackErrorCode, 'ERR_PLUGIN_ROLLBACK_FAILED');

    // 3. rollback() restore backup -> target failure.
    const staged3 = path.join(root, 'staged3');
    fs.mkdirSync(staged3, { recursive: true });
    fs.writeFileSync(path.join(staged3, 'addon-manifest.json'), '{"version":"2.2.0"}', 'utf8');
    const failSecondRename = {
      ...fs.promises,
      rename: async (from, to) => {
        if (String(from).includes('.extenra-bak.') && path.resolve(to) === path.resolve(targetDir)) {
          throw Object.assign(new Error('restore-failed'), { code: 'EACCES' });
        }
        return fs.promises.rename(from, to);
      },
    };
    const swap3 = await syncPluginDirectoryPreservingData(staged3, targetDir, {
      lockHeld: true,
      deferBackupCleanup: true,
      fsPromises: failSecondRename,
    });
    const rbFail2 = await swap3.rollback();
    assert.equal(rbFail2.ok, false);
    assert.equal(rbFail2.rollbackErrorCode, 'ERR_PLUGIN_ROLLBACK_FAILED');

    // 4. rollback() success restores previous version and preserves data.
    const target4 = path.join(pluginsRoot, 'demo4');
    const staged4 = path.join(root, 'staged4');
    fs.mkdirSync(path.join(target4, 'data'), { recursive: true });
    fs.writeFileSync(path.join(target4, 'addon-manifest.json'), '{"version":"1.0.0"}', 'utf8');
    fs.writeFileSync(path.join(target4, 'data', 'state.json'), '{"v":1}', 'utf8');
    fs.mkdirSync(staged4, { recursive: true });
    fs.writeFileSync(path.join(staged4, 'addon-manifest.json'), '{"version":"3.0.0"}', 'utf8');
    const swap4 = await syncPluginDirectoryPreservingData(staged4, target4, {
      lockHeld: true,
      deferBackupCleanup: true,
    });
    const rbOk = await swap4.rollback();
    assert.deepEqual(rbOk, { ok: true, rollbackErrorCode: null });
    assert.equal(fs.readFileSync(path.join(target4, 'addon-manifest.json'), 'utf8'), '{"version":"1.0.0"}');
    assert.equal(fs.readFileSync(path.join(target4, 'data', 'state.json'), 'utf8'), '{"v":1}');

    // 5. Full installAddonFromGitHub upgrade rollback when manifest path becomes a hardlink.
    const addonsDir = path.join(root, 'addons');
    const ghPlugins = path.join(root, 'gh-plugins');
    fs.mkdirSync(addonsDir, { recursive: true });
    fs.mkdirSync(ghPlugins, { recursive: true });
    const makeArchive = (version) => {
      const manifest = createMinimalV4Manifest('rb-gh-addon', { version });
      return buildTarGz([
        { name: 'repo-pkg/addon-manifest.json', content: JSON.stringify(manifest) },
        { name: 'repo-pkg/src/index.js', content: `module.exports = function setup() { return "${version}"; };\n` },
      ]);
    };
    const makePolicy = () => ({
      schemaVersion: 1,
      mode: 'strict',
      allowPrerelease: false,
      requireImmutableRelease: true,
      requireSignedRelease: false,
      allowUnverifiedBranchTarball: false,
      trustedOwners: ['example-owner'],
      trustedRepos: [{ repo: 'example-owner/rb-gh-addon', allowUnverifiedBranchTarball: false }],
    });
    const makeFetchers = (version, archiveBuf) => {
      const sha = crypto.hash('sha256', archiveBuf, 'hex');
      const sums = Buffer.from(`${sha}  rb-gh-addon-v${version}.tar.gz\n`, 'utf8');
      const release = {
        tag_name: `v${version}`,
        draft: false,
        prerelease: false,
        html_url: `https://github.com/example-owner/rb-gh-addon/releases/tag/v${version}`,
        assets: [
          {
            name: `rb-gh-addon-v${version}.tar.gz`,
            browser_download_url: `https://github.com/example-owner/rb-gh-addon/releases/download/v${version}/rb-gh-addon-v${version}.tar.gz`,
            digest: `sha256:${sha}`,
          },
          {
            name: 'SHA256SUMS.txt',
            browser_download_url: `https://github.com/example-owner/rb-gh-addon/releases/download/v${version}/SHA256SUMS.txt`,
          },
        ],
      };
      return {
        fetchJson: async () => ({ ok: true, status: 200, data: release }),
        fetchBuffer: async (url) => ({
          ok: true,
          status: 200,
          buffer: url.endsWith('SHA256SUMS.txt') ? sums : archiveBuf,
        }),
      };
    };

    const v1Archive = makeArchive('1.0.0');
    const inst1 = await installAddonFromGitHub({
      repoUrl: 'https://github.com/example-owner/rb-gh-addon',
      addonsDir,
      pluginsRootDir: ghPlugins,
      trustedSourcesPolicy: makePolicy(),
      profile: { id: 'test-desktop', surface: 'desktop', supportedCapabilities: ['renderer'] },
      ...makeFetchers('1.0.0', v1Archive),
    });
    assert.equal(inst1.ok, true, JSON.stringify(inst1));

    const hlTwin = path.join(addonsDir, 'manifest-twin.tmp');
    fs.linkSync(path.join(addonsDir, 'rb-gh-addon.json'), hlTwin);
    const v2Archive = makeArchive('2.0.0');
    const inst2 = await installAddonFromGitHub({
      repoUrl: 'https://github.com/example-owner/rb-gh-addon',
      addonsDir,
      pluginsRootDir: ghPlugins,
      expectedPluginId: 'rb-gh-addon',
      existingPluginSources: { 'rb-gh-addon': 'https://github.com/example-owner/rb-gh-addon' },
      trustedSourcesPolicy: makePolicy(),
      profile: { id: 'test-desktop', surface: 'desktop', supportedCapabilities: ['renderer'] },
      ...makeFetchers('2.0.0', v2Archive),
    });
    assert.equal(inst2.ok, false);
    assert.equal(inst2.reason, 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK');
    assert.match(fs.readFileSync(path.join(ghPlugins, 'rb-gh-addon', 'src', 'index.js'), 'utf8'), /1\.0\.0/);

    // 6. Fresh install rollback logs warning when target cleanup fails.
    const freshManifest = createMinimalV4Manifest('fresh-rb-addon', { version: '1.0.0' });
    const freshArchive = buildTarGz([
      { name: 'repo-pkg/addon-manifest.json', content: JSON.stringify(freshManifest) },
      { name: 'repo-pkg/src/index.js', content: 'module.exports = function setup() {};\n' },
    ]);
    const freshJson = path.join(addonsDir, 'fresh-rb-addon.json');
    const freshTwin = path.join(addonsDir, 'fresh-rb-twin.tmp');
    fs.writeFileSync(freshJson, '{"stale":true}', 'utf8');
    fs.linkSync(freshJson, freshTwin);
    const freshSha = crypto.hash('sha256', freshArchive, 'hex');
    const freshSums = Buffer.from(`${freshSha}  fresh-rb-addon-v1.0.0.tar.gz\n`, 'utf8');
    const freshRelease = {
      tag_name: 'v1.0.0',
      draft: false,
      prerelease: false,
      html_url: 'https://github.com/example-owner/fresh-rb-addon/releases/tag/v1.0.0',
      assets: [
        {
          name: 'fresh-rb-addon-v1.0.0.tar.gz',
          browser_download_url: 'https://github.com/example-owner/fresh-rb-addon/releases/download/v1.0.0/fresh-rb-addon-v1.0.0.tar.gz',
          digest: `sha256:${freshSha}`,
        },
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://github.com/example-owner/fresh-rb-addon/releases/download/v1.0.0/SHA256SUMS.txt',
        },
      ],
    };
    const realRm = fs.promises.rm;
    await withPatchedProps(
      fs.promises,
      {
        rm: async (p, opts) => {
          if (path.resolve(p) === path.resolve(path.join(ghPlugins, 'fresh-rb-addon'))) {
            throw Object.assign(new Error('fresh-rm-denied'), { code: 'EACCES' });
          }
          return realRm(p, opts);
        },
      },
      async () => {
        const freshRes = await installAddonFromGitHub({
          repoUrl: 'https://github.com/example-owner/fresh-rb-addon',
          addonsDir,
          pluginsRootDir: ghPlugins,
          trustedSourcesPolicy: {
            schemaVersion: 1,
            mode: 'strict',
            allowPrerelease: false,
            requireImmutableRelease: true,
            requireSignedRelease: false,
            allowUnverifiedBranchTarball: false,
            trustedOwners: ['example-owner'],
            trustedRepos: [],
          },
          profile: { id: 'test-desktop', surface: 'desktop', supportedCapabilities: ['renderer'] },
          fetchJson: async () => ({ ok: true, status: 200, data: freshRelease }),
          fetchBuffer: async (url) => ({
            ok: true,
            status: 200,
            buffer: url.endsWith('SHA256SUMS.txt') ? freshSums : freshArchive,
          }),
        });
        assert.equal(freshRes.ok, false);
        assert.equal(freshRes.reason, 'ERR_MANIFEST_NON_REGULAR_OR_SYMLINK');
      }
    );
  });
}));

// ---------------------------------------------------------------------------
// 5. src/runtime/main/net-fetch-broker.js
// ---------------------------------------------------------------------------

test('net-fetch-broker handles tuple/Headers inputs, option validation, forbidden secret headers, and abort/throw paths', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0728', async () => {
  const receivedHeaders = [];
  const server = http.createServer((req, res) => {
    receivedHeaders.push({ url: req.url, headers: req.headers });
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  try {
    const diags = [];
    const broker = createNetFetchBroker({
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
    });
    const binding = { pluginId: 'net-cov', httpsHosts: [], localLoopback: [port], allowLoopback: true };

    // Tuple headers (including invalid/blank entries).
    const rTuple = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/tuple`, {
      headers: [['X-Tuple', 'yes'], ['  ', 'skip'], ['short'], [42, 'skip']],
    });
    assert.equal(rTuple.ok, true);
    assert.equal(receivedHeaders[0].headers['x-tuple'], 'yes');

    // Headers instance input.
    const rHeadersObj = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/hdrs`, {
      headers: new Headers({ 'X-From-Headers': 'hdr-val' }),
    });
    assert.equal(rHeadersObj.ok, true);
    assert.equal(receivedHeaders[1].headers['x-from-headers'], 'hdr-val');

    // Non-object init, invalid method, invalid/overlong requestId, and forbidden secret header.
    const rNullInit = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/null-init`, null);
    assert.equal(rNullInit.ok, true);

    const rBadMethod = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/m`, { method: 123 });
    assert.equal(rBadMethod.ok, false);
    assert.equal(rBadMethod.reason, 'ERR_NET_INVALID_METHOD');

    const rBadReqId = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/id`, { requestId: 123 });
    assert.equal(rBadReqId.ok, false);
    assert.equal(rBadReqId.reason, 'ERR_INVALID_PAYLOAD');

    const rLongReqId = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/id2`, {
      requestId: 'r'.repeat(513),
    });
    assert.equal(rLongReqId.ok, false);
    assert.equal(rLongReqId.reason, 'ERR_INVALID_PAYLOAD');

    const rForbiddenSecret = await broker.fetchForPlugin(binding, `http://127.0.0.1:${port}/sec`, {
      secretHeaders: { Host: 'api_key' },
    });
    assert.equal(rForbiddenSecret.ok, false);
    assert.equal(rForbiddenSecret.reason, 'ERR_NET_FORBIDDEN_HEADER');

    // External signal-like object throwing in removeEventListener hits DNS & external detach diagnostics.
    const httpsBroker = createNetFetchBroker({
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: {
        request(_opts, cb) {
          const req = new EventEmitter();
          req.setTimeout = () => {};
          req.destroy = () => {};
          req.write = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.statusMessage = 'OK';
            res.headers = {};
            res.complete = true;
            res.resume = () => {};
            cb(res);
            queueMicrotask(() => res.emit('end'));
          };
          return req;
        },
      },
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
    });
    const throwingSignal = {
      aborted: false,
      addEventListener() {},
      removeEventListener() {
        throw Object.assign(new Error('detach-boom'), { code: 'ERR_DETACH' });
      },
    };
    const rSignal = await httpsBroker.fetchForPlugin(
      { pluginId: 'sig-cov', httpsHosts: ['example.com'], localLoopback: [], allowLoopback: false },
      'https://example.com/ok',
      { signal: throwingSignal }
    );
    assert.equal(rSignal.ok, true);
    assert.equal(diags.some((d) => d.code === 'NET_ABORT_DETACH_ERR' && d.msg === 'ERR_DETACH'), true);

    // AbortSignal.prototype.removeEventListener throwing covers DNS and hop abort detach guards.
    const detachDiags = [];
    const detachBroker = createNetFetchBroker({
      lookupFn: async () => [{ address: '93.184.216.34', family: 4 }],
      httpsModule: {
        request(_opts, cb) {
          const req = new EventEmitter();
          req.setTimeout = () => {};
          req.destroy = () => {};
          req.write = () => {};
          req.end = () => {
            const res = new EventEmitter();
            res.statusCode = 200;
            res.statusMessage = 'OK';
            res.headers = {};
            res.complete = true;
            res.resume = () => {};
            cb(res);
            queueMicrotask(() => res.emit('end'));
          };
          return req;
        },
      },
      recordDiag: (lvl, code, msg) => detachDiags.push({ lvl, code, msg }),
    });
    await withPatchedProps(
      AbortSignal.prototype,
      {
        removeEventListener() {
          throw Object.assign(new Error('proto-detach-boom'), { code: 'ERR_PROTO_DETACH' });
        },
      },
      async () => {
        const res = await detachBroker.fetchForPlugin(
          { pluginId: 'sig-proto', httpsHosts: ['example.com'], localLoopback: [], allowLoopback: false },
          'https://example.com/proto'
        );
        assert.equal(res.ok, true);
      }
    );
    assert.ok(detachDiags.filter((d) => d.code === 'NET_ABORT_DETACH_ERR' && d.msg === 'ERR_PROTO_DETACH').length >= 2);

    // Incomplete 'end' and premature 'close' responses fail closed.
    for (const mode of ['incomplete-end', 'early-close']) {
      const badRespBroker = createNetFetchBroker({
        httpModule: {
          request(_opts, cb) {
            const req = new EventEmitter();
            req.setTimeout = () => {};
            req.destroy = () => {};
            req.write = () => {};
            req.end = () => {
              const res = new EventEmitter();
              res.statusCode = 200;
              res.headers = {};
              res.complete = false;
              res.resume = () => {};
              cb(res);
              queueMicrotask(() => {
                if (mode === 'incomplete-end') res.emit('end');
                else res.emit('close');
              });
            };
            return req;
          },
        },
      });
      const res = await badRespBroker.fetchForPlugin(binding, `http://127.0.0.1:${port}/${mode}`);
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_NET_RESPONSE_ERROR');
    }

    // Synchronous transport.request / req.end throw with destroy failure logs sanitized codes.
    const throwDiags = [];
    for (const thrown of [
      Object.assign(new Error('conn-reset'), { code: 'ECONNRESET' }),
      Object.assign(new Error('weird-code'), { code: 'bad-lowercase' }),
    ]) {
      const throwBroker = createNetFetchBroker({
        httpModule: {
          request() {
            const req = new EventEmitter();
            req.setTimeout = () => {};
            req.destroy = () => {
              throw Object.assign(new Error('destroy-boom'), { code: 'ERR_DESTROY' });
            };
            req.end = () => {
              throw thrown;
            };
            return req;
          },
        },
        recordDiag: (lvl, code, msg) => throwDiags.push({ lvl, code, msg }),
      });
      const res = await throwBroker.fetchForPlugin(binding, `http://127.0.0.1:${port}/throw`);
      assert.equal(res.ok, false);
      assert.equal(res.reason, 'ERR_NET_REQUEST_FAILED');
    }
    assert.equal(throwDiags.some((d) => d.code === 'NET_REQUEST_THROW_ERR' && d.msg === 'ECONNRESET'), true);
    assert.equal(throwDiags.some((d) => d.code === 'NET_REQUEST_THROW_ERR' && d.msg === 'ERR_NET_REQUEST_FAILED'), true);
    assert.equal(throwDiags.some((d) => d.code === 'NET_ABORT_DESTROY_ERR' && d.msg === 'ERR_DESTROY'), true);

    // abortRequest tolerates AbortController.abort() throwing a non-standard error code.
    const abortDiags = [];
    let releaseSlow = null;
    const slowBroker = createNetFetchBroker({
      httpModule: {
        request() {
          const req = new EventEmitter();
          req.setTimeout = () => {};
          req.destroy = () => {
            if (releaseSlow) releaseSlow();
          };
          req.end = () => {};
          return req;
        },
      },
      recordDiag: (lvl, code, msg) => abortDiags.push({ lvl, code, msg }),
    });
    const slowPromise = slowBroker.fetchForPlugin(binding, `http://127.0.0.1:${port}/slow`, {
      requestId: 'req-abort-throw',
    });
    await new Promise((resolve) => setImmediate(resolve));
    const realAbort = AbortController.prototype.abort;
    withPatchedProps(
      AbortController.prototype,
      {
        abort() {
          throw new Error('abort-throw-no-code');
        },
      },
      () => {
        const aborted = slowBroker.abortRequest('req-abort-throw');
        assert.equal(aborted, false);
      }
    );
    assert.equal(abortDiags.some((d) => d.code === 'NET_ABORT_CTRL_ERR' && d.msg === 'ERR_NET_ABORT_CTRL_FAILED'), true);
    assert.equal(realAbort, AbortController.prototype.abort);
    releaseSlow = () => {};
    const slowRes = await Promise.race([
      slowPromise,
      new Promise((resolve) => setTimeout(() => resolve({ ok: false, timedOutByTest: true }), 600)),
    ]);
    assert.equal(slowRes.ok, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}));

// ---------------------------------------------------------------------------
// 6. src/runtime/main/main-hook-runner.js
// ---------------------------------------------------------------------------

test('main-hook-runner isolates port release errors and late async disposer rejections after timeout', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0729', async () => {
  await withTempDir('extenra-mh-real-', async (pluginsRoot) => {
    const pluginId = 'mh-timeout-addon';
    const pluginDir = path.join(pluginsRoot, pluginId);
    fs.mkdirSync(pluginDir, { recursive: true });
    const hookFile = path.join(pluginDir, 'main-hook.js');
    fs.writeFileSync(
      hookFile,
      [
        "'use strict';",
        'module.exports = function activate() {',
        '  return new Promise((resolve) => {',
        '    setTimeout(() => {',
        '      resolve(async () => {',
        '        const err = new Error("late-async-fail");',
        '        err.code = "ERR_LATE_ASYNC";',
        '        throw err;',
        '      });',
        '    }, 80);',
        '  });',
        '};',
        '',
      ].join('\n'),
      'utf8'
    );
    const snap = snapshotPluginBundleInMemory(pluginDir);
    const manifest = {
      schemaVersion: 4,
      apiVersion: 3,
      pluginId,
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['mainHook'],
      entry: { mainHookScript: 'main-hook.js' },
      permissions: {},
    };
    const policy = {
      approved: {
        [pluginId]: { trustLevel: 'trusted', mainHookBundleSha256: snap.bundleSha256 },
      },
    };
    const diags = [];
    const lifecycleStates = new Map();
    const runner = createMainHookRunner({
      pluginsRootDir: pluginsRoot,
      strictTrustPolicy: true,
      mainHookTimeoutMs: 25,
      portAllocator: {
        releaseAllForPlugin: async () => {
          throw new Error('release-no-code');
        },
      },
      recordDiag: (lvl, code, msg) => diags.push({ lvl, code, msg }),
      lifecycleStates,
    });

    await runner.reconcile([{ pluginId, manifest, resolvedEntries: { mainHookScript: hookFile } }], policy);
    assert.equal(lifecycleStates.get(pluginId), LIFECYCLE_STATES.FAILED);
    assert.equal(diags.some((d) => d.code === 'MAIN_HOOK_PORT_RELEASE_ERR' && d.msg.includes('ERR_PORT_RELEASE_FAILED')), true);

    await new Promise((resolve) => setTimeout(resolve, 140));
    assert.equal(diags.some((d) => d.code === 'MAIN_HOOK_LATE_DISPOSE_ERR' && d.msg.includes('ERR_LATE_ASYNC')), true);
    await runner.disposeAll();
  });
}));

test('main-hook-runner handles cleanup failures during init/dispose and disposeAll errors', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0730', async () => {
  const savedTv = require.cache[trustVerifierPath];
  const savedRunner = require.cache[mainHookRunnerPath];
  let stubResult = null;
  try {
    require.cache[trustVerifierPath] = {
      id: trustVerifierPath,
      filename: trustVerifierPath,
      loaded: true,
      exports: {
        ...savedTv.exports,
        loadVerifiedMainHookModuleAsync: async () => stubResult,
      },
    };
    Reflect.deleteProperty(require.cache, mainHookRunnerPath);
    const { createMainHookRunner: createStubbedRunner } = require(mainHookRunnerPath);

    // 1. Cleanup throws on dispose (no cleanup code fallback) and absent effectiveTrustLevel uses manifest trust.
    const diags1 = [];
    const states1 = new Map();
    stubResult = {
      ok: true,
      bundleSha256: 'a'.repeat(64),
      exports: () => {},
      cleanup: () => {
        throw new Error('dispose-cleanup-boom');
      },
    };
    const runner1 = createStubbedRunner({
      recordDiag: (lvl, code, msg) => diags1.push({ lvl, code, msg }),
      lifecycleStates: states1,
    });
    const addon1 = {
      pluginId: 'clean-dispose',
      manifest: { trustLevel: 'trusted', permissions: {} },
      resolvedEntries: { mainHookScript: '/fake/main.js' },
    };
    await runner1.reconcile([addon1], null);
    assert.deepEqual(runner1.getActivePluginIds(), ['clean-dispose']);
    await runner1.disposeAll();
    assert.equal(states1.get('clean-dispose'), LIFECYCLE_STATES.DISPOSED);
    assert.equal(diags1.some((d) => d.code === 'MAIN_HOOK_CLEANUP_ERR' && d.msg.includes('ERR_CLEANUP_FAILED')), true);

    // 2. Init error triggers cleanup error guard and records FAILED state.
    const diags2 = [];
    const states2 = new Map();
    stubResult = {
      ok: true,
      bundleSha256: 'b'.repeat(64),
      exports: () => {},
      cleanup: () => {
        throw Object.assign(new Error('init-cleanup-boom'), { code: 'ERR_INIT_CLEAN' });
      },
    };
    const throwingManifest = {
      trustLevel: 'trusted',
      permissions: {
        get net() {
          throw new Error('net-getter-boom');
        },
      },
    };
    const runner2 = createStubbedRunner({
      recordDiag: (lvl, code, msg) => diags2.push({ lvl, code, msg }),
      lifecycleStates: states2,
    });
    await runner2.reconcile(
      [{ pluginId: 'init-fail', manifest: throwingManifest, resolvedEntries: { mainHookScript: '/fake/main.js' } }],
      null
    );
    assert.equal(states2.get('init-fail'), LIFECYCLE_STATES.FAILED);
    assert.equal(diags2.some((d) => d.code === 'MAIN_HOOK_CLEANUP_ERR' && d.msg.includes('ERR_INIT_CLEAN')), true);
    assert.equal(diags2.some((d) => d.code === 'MAIN_HOOK_ACTIVATE_FAILED' && d.msg.includes('ERR_MAIN_HOOK_ACTIVATE_FAILED')), true);
    assert.equal(diags2.some((d) => d.msg.includes('net-getter-boom')), false);

    // 3. Missing cleanup and lifecycleStates throwing during disposeAll hit disposeAll catch.
    const diags3 = [];
    let throwOnDisposing = false;
    const states3 = {
      set(_k, v) {
        if (throwOnDisposing && v === LIFECYCLE_STATES.DISPOSING) {
          throw new Error('state-set-boom');
        }
      },
    };
    stubResult = {
      ok: true,
      bundleSha256: 'c'.repeat(64),
      exports: () => {},
    };
    const runner3 = createStubbedRunner({
      recordDiag: (lvl, code, msg) => diags3.push({ lvl, code, msg }),
      lifecycleStates: states3,
    });
    await runner3.reconcile(
      [{ pluginId: 'dispose-catch', manifest: { trustLevel: 'restricted' }, resolvedEntries: { mainHookScript: '/fake/main.js' } }],
      null
    );
    throwOnDisposing = true;
    await runner3.disposeAll();
    assert.equal(diags3.some((d) => d.code === 'MAIN_HOOK_DISPOSE_ERR' && d.msg.includes('ERR_MAIN_HOOK_DISPOSE_FAILED')), true);
    assert.equal(diags3.some((d) => d.msg.includes('state-set-boom')), false);
  } finally {
    require.cache[trustVerifierPath] = savedTv;
    if (savedRunner) {
      require.cache[mainHookRunnerPath] = savedRunner;
    } else {
      Reflect.deleteProperty(require.cache, mainHookRunnerPath);
    }
  }
}));
