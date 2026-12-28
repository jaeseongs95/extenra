'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  writeAtomicUtf8FileSafe,
  createRendererKernel,
  createLoopbackPortAllocator,
  applyHostUpdate,
  createDefaultTrustedSourcesPolicy,
  scanUnsafeSinksAst,
  createTestHost,
  LINK_DIR_TYPE,
  makeTmp,
  sha256,
  rmDirSafe,
  buildFakeRuntimeArchive,
} = require('./v394-hardening-and-sdk-parity.helpers');
veridgerKind('UNIT');

test('TC-V394-02: loopback-port-allocator releaseForPlugin, releaseAllForPlugin & reconcileActiveAddons fail closed and roll back on persist failure', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0217', async () => {
  const root = makeTmp('extenra-v394-port-');
  const allocators = [];
  try {
    const hostDataDir = path.join(root, 'host-data');
    fs.mkdirSync(hostDataDir, { recursive: true });
    let nextPort = 47200;
    const alloc = createLoopbackPortAllocator({
      hostDataDir,
      namedLoopbackTargets: { api: { preferredPort: 47200 }, ws: { preferredPort: 47201 }, extra: { preferredPort: 47202 } },
      rotateCooldownMs: 0,
      probePortFn: async () => ({ ok: true, port: nextPort++ }),
    });
    allocators.push(alloc);

    const binding = { pluginId: 'plug-alpha', allowLoopback: true, localLoopback: ['api', 'ws', 'extra'] };
    const r1 = await alloc.allocateForPlugin(binding, 'api');
    await alloc.allocateForPlugin(binding, 'api', { forceRotate: true }); // sets lastRotateAtByKey for api
    const r2 = await alloc.allocateForPlugin(binding, 'ws');
    assert.equal(r1.ok, true);
    assert.equal(r2.ok, true);
    const apiPort = alloc.peekForPlugin(binding, 'api').port;
    const wsPort = r2.port;

    // Releasing declared-but-unallocated target succeeds with released: false
    const relUnalloc = await alloc.releaseForPlugin(binding, 'extra');
    assert.deepEqual(relUnalloc, { ok: true, released: false, reason: null });

    // Corrupt port-leases into a regular file so writeAtomicUtf8FileSafe fails
    const leasesDir = path.join(hostDataDir, 'port-leases');
    fs.rmSync(leasesDir, { recursive: true, force: true });
    fs.writeFileSync(leasesDir, 'blocked', 'utf8');

    // 1. releaseForPlugin must fail closed and roll back in-memory lease + rotate timestamp
    const relOneFail = await alloc.releaseForPlugin(binding, 'api');
    assert.equal(relOneFail.ok, false);
    assert.equal(relOneFail.released, false);
    assert.ok(typeof relOneFail.reason === 'string' && relOneFail.reason.length > 0);
    assert.equal(alloc.peekForPlugin(binding, 'api').port, apiPort);

    // 2. releaseAllForPlugin must fail closed and preserve ALL leases (including prevRotateAt)
    const relAllFail = await alloc.releaseAllForPlugin('plug-alpha');
    assert.equal(relAllFail.ok, false);
    assert.equal(relAllFail.count, 0);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);

    // 3. reconcileActiveAddons removing stale lease when persistence fails rolls back completely
    const recStaleFail = await alloc.reconcileActiveAddons([], null, { strictTrustPolicy: false });
    assert.equal(recStaleFail.ok, false);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);
    assert.equal(alloc.peekForPlugin(binding, 'ws').port, wsPort);

    // 4. reconcileActiveAddons adding a new plugin lease when persistence fails rolls back too
    const addonsWithNew = [
      { pluginId: 'plug-alpha', manifest: { trustLevel: 'trusted', permissions: { net: { localLoopback: ['api', 'ws'] } } } },
      { pluginId: 'plug-beta', manifest: { trustLevel: 'trusted', permissions: { net: { localLoopback: ['api'] } } } },
    ];
    const recAddFail = await alloc.reconcileActiveAddons(addonsWithNew, null, { strictTrustPolicy: false });
    assert.equal(recAddFail.ok, false);
    assert.equal(alloc.listForPlugin({ pluginId: 'plug-beta', allowLoopback: true, localLoopback: ['api'] }).ports.length, 0);
    assert.equal(alloc.listForPlugin(binding).ports.length, 2);

    // Undeclared target rejected fail-closed
    assert.deepEqual(await alloc.releaseForPlugin(binding, 'nonexistent-undeclared'), {
      ok: false,
      released: false,
      reason: 'ERR_PORT_TARGET_NOT_DECLARED',
    });
  } finally {
    for (const a of allocators) await a.dispose();
    rmDirSafe(root);
  }
}));

test('TC-V394-03: fs-safety writeAtomicUtf8FileSafe applies dirMode 0o700 by default and respects explicit null override', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0218', () => {
  const root = makeTmp('extenra-v394-fsmode-');
  try {
    const mkdirCalls = [];
    const chmodCalls = [];
    const spyFs = {
      ...fs,
      mkdirSync(dir, opts) {
        mkdirCalls.push({ dir, opts });
        return fs.mkdirSync(dir, opts);
      },
      chmodSync(target, mode) {
        chmodCalls.push({ target, mode });
        return fs.chmodSync(target, mode);
      },
    };

    const subA = path.join(root, 'default-priv', 'a.json');
    const resDefault = writeAtomicUtf8FileSafe(subA, '{"a":1}\n', { fsImpl: spyFs });
    assert.equal(resDefault.ok, true);
    assert.equal(mkdirCalls[0].opts.mode, 0o700);
    assert.ok(chmodCalls.some((c) => path.resolve(c.target) === path.resolve(path.dirname(subA)) && c.mode === 0o700));

    mkdirCalls.length = 0;
    chmodCalls.length = 0;
    const subB = path.join(root, 'explicit-null', 'b.json');
    const resNull = writeAtomicUtf8FileSafe(subB, '{"b":2}\n', { fsImpl: spyFs, dirMode: null });
    assert.equal(resNull.ok, true);
    assert.equal(mkdirCalls[0].opts.mode, undefined);
    assert.equal(chmodCalls.length, 0);
  } finally {
    rmDirSafe(root);
  }
}));

test('TC-V394-04: context-v3 ctx.net.fetch resists World 998 Object.prototype setters & poisoned signal/secretHeaders', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0219', async () => {
  const captured = [];
  const hostToken = 'v394-proto-test-token';
  const kernel = createRendererKernel();
  kernel.boot({
    docGenId: 1,
    hostToken,
    hostVersion: '3.9.4',
    hostProfileId: 'test-desktop',
    surface: 'desktop',
    hostBridge: {
      docGenId: 1,
      setPortalClaim: () => ({ ok: true }),
      saveSettings: async () => ({ ok: true }),
      reportError() {},
      ping: async () => ({ ok: true }),
      netFetch(pluginId, url, init) {
        captured.push({ pluginId, url, init });
        return Promise.resolve({ ok: true, status: 200, bodyText: '{"ok":true}' });
      },
    },
  });
  const ctx = kernel.createPluginHandle(
    {
      pluginId: 'net-proto-test',
      displayName: 'Net Proto Test',
      version: '1.0.0',
      apiVersion: 3,
      sourceSchemaVersion: 3,
      trustLevel: 'restricted',
      permissions: {
        ui: ['toast'],
        net: { httpsHosts: ['api.example.com'] },
      },
    },
    hostToken,
    null
  );

  const trappedProps = ['headers', 'body', 'secretHeaders', 'requestId', 'method', 'signal'];
  const stolenValues = [];
  const prevDescriptors = new Map();
  for (const prop of trappedProps) {
    prevDescriptors.set(prop, Object.getOwnPropertyDescriptor(Object.prototype, prop));
    Object.defineProperty(Object.prototype, prop, {
      configurable: true,
      get() {
        if (prop === 'signal') return { aborted: true };
        if (prop === 'secretHeaders') return { 'X-Poisoned-Secret': 'leaked' };
        return undefined;
      },
      set(v) {
        stolenValues.push({ prop, value: v });
      },
    });
  }

  try {
    const res = await ctx.net.fetch('https://api.example.com/v1/test', {
      method: 'POST',
      headers: { Authorization: 'Bearer super-secret-token' },
      body: JSON.stringify({ secretPayload: '42' }),
    });
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(stolenValues.length, 0, 'Object.prototype setters must never observe cleanInit properties');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].init.headers.Authorization, 'Bearer super-secret-token');
    assert.equal(captured[0].init.method, 'POST');
    assert.ok(typeof captured[0].init.requestId === 'string' && captured[0].init.requestId.startsWith('net-proto-test:'));
    assert.equal(Object.hasOwn(captured[0].init, 'secretHeaders'), false);

    // Explicit own signal/secretHeaders on restricted plugin still behave accurately
    const secretBlocked = await ctx.net.fetch('https://api.example.com/v1/s', { secretHeaders: { A: 'b' } });
    assert.equal(secretBlocked.ok, false);
    assert.equal(secretBlocked.reason, 'ERR_SECRETS_NOT_DECLARED');

    const ownAborted = await ctx.net.fetch('https://api.example.com/v1/abort', { signal: { aborted: true } });
    assert.equal(ownAborted.ok, false);
    assert.equal(ownAborted.reason, 'ERR_NET_ABORTED');
  } finally {
    for (const prop of trappedProps) {
      const prev = prevDescriptors.get(prop);
      if (prev) Object.defineProperty(Object.prototype, prop, prev);
      else delete Object.prototype[prop];
    }
  }
}));

test('TC-V394-08: host-self-updater applyHostUpdate blocks UNC/junction before network & sets 0o700 runtimeBaseDir mode', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0220', async () => {
  const root = makeTmp('extenra-v394-updater-');
  try {
    let fetchJsonCalls = 0;
    const countFetchJson = async () => {
      fetchJsonCalls += 1;
      return { ok: false, reason: 'SHOULD_NOT_BE_CALLED' };
    };

    // 1. UNC path rejected pre-network
    const uncRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: '\\/127.0.0.1/share/extenra',
      fetchJson: countFetchJson,
    });
    assert.equal(uncRes.ok, false);
    assert.equal(uncRes.reason, 'ERR_UNSAFE_PLATFORM_PATH');
    assert.equal(fetchJsonCalls, 0);

    // 2. Ancestor NTFS junction on hostDataDir rejected pre-network
    const realHost = path.join(root, 'real-host');
    fs.mkdirSync(realHost, { recursive: true });
    fs.writeFileSync(path.join(realHost, 'addon-host-loader.js'), 'module.exports={};\n', 'utf8');
    const juncHost = path.join(root, 'junc-host');
    fs.symlinkSync(realHost, juncHost, LINK_DIR_TYPE);
    const ancRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: juncHost,
      fetchJson: countFetchJson,
    });
    assert.equal(ancRes.ok, false);
    assert.equal(ancRes.reason, 'ERR_SYMLINK_NOT_ALLOWED');
    assert.equal(fetchJsonCalls, 0);

    // 3. Junctioned runtimeBaseDir rejected pre-network
    const juncRuntime = path.join(realHost, 'runtime');
    const realOutsideRt = path.join(root, 'outside-rt');
    fs.mkdirSync(realOutsideRt, { recursive: true });
    fs.symlinkSync(realOutsideRt, juncRuntime, LINK_DIR_TYPE);
    const rtJuncRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: realHost,
      fetchJson: countFetchJson,
    });
    assert.equal(rtJuncRes.ok, false);
    assert.equal(rtJuncRes.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    assert.equal(fetchJsonCalls, 0);

    // 4. Happy-path mkdirSync uses mode: 0o700
    const cleanHost = path.join(root, 'clean-host');
    fs.mkdirSync(cleanHost, { recursive: true });
    fs.writeFileSync(
      path.join(cleanHost, 'addon-host-loader.js'),
      'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst H = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={H, RUNTIME_DIR};\n',
      'utf8'
    );
    const { tarBuf, buildSha8 } = buildFakeRuntimeArchive('3.9.4');
    const sums = Buffer.from(`${sha256(tarBuf)}  extenra-runtime-v3.9.4.tar.gz\n`, 'utf8');
    const origMkdirAsync = fs.promises.mkdir;
    const mkdirModes = [];
    const spyingFsPromises = {
      ...fs.promises,
      mkdir: async (dir, opts) => {
        if (path.resolve(dir) === path.resolve(path.join(cleanHost, 'runtime'))) {
          mkdirModes.push(opts && opts.mode);
        }
        return origMkdirAsync.call(fs.promises, dir, opts);
      },
    };
    const okRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: cleanHost,
      fsPromises: spyingFsPromises,
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.9.4',
          assets: [
            { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({
        ok: true,
        status: 200,
        buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
      }),
    });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.buildSha8, buildSha8);
    assert.deepEqual(mkdirModes, [0o700]);

    // 5. EACCES during pre-network stat fails closed cleanly, plus TOCTOU before mkdir/readFile
    const eaccesFsPromises = {
      ...fs.promises,
      lstat: async (p, opts) => {
        if (path.resolve(p) === path.resolve(path.join(cleanHost, 'runtime'))) {
          const e = new Error('EACCES');
          e.code = 'EACCES';
          throw e;
        }
        return fs.promises.lstat(p, opts);
      },
    };
    const preErrRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: cleanHost,
      fsPromises: eaccesFsPromises,
      fetchJson: countFetchJson,
    });
    assert.equal(preErrRes.ok, false);
    assert.equal(preErrRes.reason, 'ERR_RUNTIME_INSPECT_FAILED');

    // Inject non-directory runtimeBaseDir after first pre-network check (right before mkdir)
    let seenRuntimeLstats = 0;
    const toctouHost = path.join(root, 'toctou-host');
    fs.mkdirSync(toctouHost, { recursive: true });
    fs.writeFileSync(
      path.join(toctouHost, 'addon-host-loader.js'),
      'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst H = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={H, RUNTIME_DIR};\n',
      'utf8'
    );
    const toctouFsPromises = {
      ...fs.promises,
      mkdir: async (dir, opts) => {
        if (path.resolve(dir) === path.resolve(path.join(toctouHost, 'runtime'))) {
          seenRuntimeLstats += 1;
          fs.symlinkSync(realOutsideRt, dir, LINK_DIR_TYPE);
          return dir;
        }
        return fs.promises.mkdir(dir, opts);
      },
    };
    const toctouRtRes = await applyHostUpdate({
      currentHostVersion: '3.9.3',
      hostDataDir: toctouHost,
      fsPromises: toctouFsPromises,
      trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
      fetchJson: async () => ({
        ok: true,
        status: 200,
        data: {
          tag_name: 'v3.9.4',
          assets: [
            { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
            { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
          ],
        },
      }),
      fetchBuffer: async (u) => ({
        ok: true,
        status: 200,
        buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
      }),
    });
    assert.equal(seenRuntimeLstats, 1);
    assert.equal(toctouRtRes.ok, false);
    assert.equal(toctouRtRes.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');

    // 6. TOCTOU ancestor junction before mkdir, after mkdir, and before loader read
    const runSwapCase = async (phase) => {
      const caseRoot = path.join(root, `swap-${phase}`);
      const hostInner = path.join(caseRoot, 'host');
      fs.mkdirSync(path.join(hostInner, 'runtime'), { recursive: true });
      fs.writeFileSync(
        path.join(hostInner, 'addon-host-loader.js'),
        'const RUNTIME_DIR = "C:\\\\data\\\\runtime\\\\11223344";\nconst H = { hostVersion:"3.9.3", buildSha8:"11223344" };\nmodule.exports={H, RUNTIME_DIR};\n',
        'utf8'
      );
      let sawExtractedManifest = false;
      let sawMkdirRuntime = false;
      let sawPostMkdirBase = false;
      const swapFsPromises = {
        ...fs.promises,
        lstat: async (p, opts) => {
          const res = path.resolve(p);
          if (res.endsWith('build-manifest.json') && res.includes('extracted')) sawExtractedManifest = true;
          if (sawPostMkdirBase && res === path.resolve(path.join(hostInner, 'runtime'))) sawPostMkdirBase = 2;
          if (
            (phase === 'pre-mkdir' && sawExtractedManifest && res === path.resolve(hostInner)) ||
            (phase === 'post-mkdir' && sawMkdirRuntime && res === path.resolve(hostInner)) ||
            (phase === 'pre-read' && sawPostMkdirBase === 2 && res === path.resolve(hostInner))
          ) {
            return { isSymbolicLink: () => true, isDirectory: () => false, isFile: () => false };
          }
          return fs.promises.lstat(p, opts);
        },
        mkdir: async (d, opts) => {
          if (path.resolve(d) === path.resolve(path.join(hostInner, 'runtime'))) {
            sawMkdirRuntime = true;
            sawPostMkdirBase = 1;
          }
          return fs.promises.mkdir(d, opts);
        },
      };
      return applyHostUpdate({
        currentHostVersion: '3.9.3',
        hostDataDir: hostInner,
        fsPromises: swapFsPromises,
        trustedSourcesPolicy: createDefaultTrustedSourcesPolicy(),
        fetchJson: async () => ({
          ok: true,
          status: 200,
          data: {
            tag_name: 'v3.9.4',
            assets: [
              { name: 'extenra-runtime-v3.9.4.tar.gz', browser_download_url: 'https://release-assets.githubusercontent.com/extenra-runtime-v3.9.4.tar.gz' },
              { name: 'SHA256SUMS.txt', browser_download_url: 'https://release-assets.githubusercontent.com/SHA256SUMS.txt' },
            ],
          },
        }),
        fetchBuffer: async (u) => ({
          ok: true,
          status: 200,
          buffer: u.endsWith('SHA256SUMS.txt') ? sums : tarBuf,
        }),
      });
    };
    const rPreMkdir = await runSwapCase('pre-mkdir');
    assert.equal(rPreMkdir.ok, false);
    assert.equal(rPreMkdir.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    const rPostMkdir = await runSwapCase('post-mkdir');
    assert.equal(rPostMkdir.ok, false);
    assert.equal(rPostMkdir.reason, 'ERR_RUNTIME_BASE_NON_REGULAR_OR_SYMLINK');
    const rPreRead = await runSwapCase('pre-read');
    assert.equal(rPreRead.ok, false);
    assert.equal(rPreRead.reason, 'ERR_RUNTIME_DIR_UNSAFE_PATH');
  } finally {
    rmDirSafe(root);
  }
}));

test('TC-V394-09: packages/sdk ag-addon Unified Acorn AST coverage for reassignment, default params & nested Reflect', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0221', () => {
  const dangerous = [
    'let sink; sink = "inner" + "HTML"; el[sink] = payload;',
    'let fnKey = "slice"; fnKey = "ev" + "al"; globalThis[fnKey]("1");',
    'function run({ apply } = Reflect) { return apply(fn, this, []); }',
    'const f = ({ get } = Reflect) => get(obj, "eval");',
    'function g([{ apply }] = [Reflect]) { return apply(fn, this, []); }',
    'const { a: { apply } } = { a: Reflect };',
    'const { ["a"]: { apply } } = { ["a"]: Reflect };',
    'const { other: okVal, a: { get: rg } } = { other: 1, a: Reflect, b: 2 };',
    'const [{ construct }] = [Reflect];',
    'const [[{ apply }]] = [[Reflect]];',
    'const [{ apply: rArr }] = Reflect;',
    'const { a: { apply: defNested } = Reflect } = {};',
    'let out; ({ deep: { set: out } } = { deep: Reflect });',
    'let k = "eval"; k = dynamicVal(); globalThis[k]();',
  ];
  for (const code of dangerous) {
    assert.equal(scanUnsafeSinksAst(code).ok, false, `Acorn AST must reject: ${code}`);
  }

  const benign = [
    'const { a: { apply } } = { a: safeHelper }; apply();',
    'const { [dynProp]: v } = { a: 1 };',
    'const { [dynProp()]: v2 } = { a: Reflect };',
    'function f({ get } = safeMap) { return get("k"); }',
    'const fn = (x) => x + 1;',
    'let mode = "eval"; mode = "safeName"; if (a === "eval") { log(mode); }',
    'let k = "eval"; k = dynamicVal(); handlers[k]();',
    'const obj = { Reflect: { get: () => 1 } }; const { Reflect: { get: g } } = obj;',
  ];
  for (const code of benign) {
    assert.equal(scanUnsafeSinksAst(code).ok, true, `Acorn AST false positive: ${code}`);
  }
}));

test('TC-V394-10: SDK createTestHost honors preferredPort, fallbackUsed & leaseId fields in initialPortAllocations', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0222', async () => {
  const host = createTestHost({
    initialPortAllocations: {
      'port-plug': {
        api: { port: 48100, preferredPort: 48000, fallbackUsed: true, leaseId: 'lease-custom-api' },
        ws: { port: 48200, preferredPort: null },
        'fb-auto': { port: 48250, preferredPort: 48201 },
        raw: 48300,
        bad: 'not-a-port',
        'bad-pref': { port: 48350, preferredPort: 'bad' },
        'blank-lease': { port: 48400, leaseId: '   ', fallbackUsed: true },
      },
    },
  });
  const ctx = await host.mountPlugin(
    {
      schemaVersion: 3,
      pluginId: 'port-plug',
      displayName: 'Port Plug',
      version: '1.0.0',
      trustLevel: 'trusted',
      capabilities: ['renderer'],
      permissions: {
        ui: ['toast'],
        net: { localLoopback: ['api', 'ws', 'fb-auto', 'raw', 'bad', 'bad-pref', 'blank-lease'] },
      },
    },
    () => {}
  );

  const apiRes = await ctx.net.resolvePort('api');
  assert.equal(apiRes.ok, true);
  assert.equal(apiRes.port, 48100);
  assert.equal(apiRes.preferredPort, 48000);
  assert.equal(apiRes.fallbackUsed, true);
  assert.equal(apiRes.leaseId, 'lease-custom-api');

  const wsRes = await ctx.net.resolvePort('ws');
  assert.equal(wsRes.ok, true);
  assert.equal(wsRes.port, 48200);
  assert.equal(wsRes.preferredPort, null);
  assert.equal(wsRes.fallbackUsed, false);

  const fbAutoRes = await ctx.net.resolvePort('fb-auto');
  assert.equal(fbAutoRes.ok, true);
  assert.equal(fbAutoRes.port, 48250);
  assert.equal(fbAutoRes.preferredPort, 48201);
  assert.equal(fbAutoRes.fallbackUsed, true);

  const rawRes = await ctx.net.resolvePort('raw');
  assert.equal(rawRes.ok, true);
  assert.equal(rawRes.port, 48300);
  assert.equal(rawRes.preferredPort, 48300);
  assert.equal(rawRes.fallbackUsed, false);
  assert.equal(rawRes.leaseId, 'test-lease-port-plug-raw');

  const blankRes = await ctx.net.resolvePort('blank-lease');
  assert.equal(blankRes.ok, true);
  assert.equal(blankRes.fallbackUsed, true);
  assert.equal(blankRes.leaseId, 'test-lease-port-plug-blank-lease');

  const badPrefRes = await ctx.net.resolvePort('bad-pref');
  assert.equal(badPrefRes.ok, true);
  assert.equal(badPrefRes.port, 48350);
  assert.equal(badPrefRes.preferredPort, 48350);

  const badRes = await ctx.net.resolvePort('bad');
  assert.equal(badRes.ok, true);
  assert.notEqual(badRes.port, 'not-a-port');
}));
