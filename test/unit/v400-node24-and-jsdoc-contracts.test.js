'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const acorn = require('acorn');

const {
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
} = require('../../src/core/node-version-guard');
const { evaluateNetRequest } = require('../../src/core/net-policy');
const { readStateField, validateUiCondition, evaluateUiCondition } = require('../../src/core/ui-schema-validator');
const { isAllowedRendererUrl, createHostOriginResolver } = require('../../src/runtime/main/host-origin-resolver');
const { createNetFetchBroker } = require('../../src/runtime/main/net-fetch-broker');
const { buildMv3ExtensionManifest } = require('../../src/adapters/remote-web/extension-manifest');
const { main: hostCliMain } = require('../../bin/addon-host');
const {
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  runSdkCli,
  scanUnsafeSinksAst,
} = require('../../packages/sdk/bin/ag-addon');
const sdkEntry = require('../../packages/sdk/src/index');
const { buildHostLibrarySource } = require('../../scripts/build-remote');
const { buildDeterministicTarGz } = require('../../scripts/pack-runtime-release');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

function runInMockEnv(code, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-t-'));
  const file = path.join(dir, 'host-lib.cjs');
  const source =
    "'use strict';\n" +
    'module.exports = function __run(__env) {\n' +
    '  const { window, globalThis, self, TextEncoder, TextDecoder } = __env;\n' +
    '  void window; void globalThis; void self; void TextEncoder; void TextDecoder;\n' +
    code +
    '\n};\n';
  try {
    fs.writeFileSync(file, source, 'utf8');
    const fn = require(file);
    return fn(env);
  } finally {
    delete require.cache[file];
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ============================================================================
// AST JSDoc Contract Auditor Helpers (shared by TC-V400-03)
// ============================================================================
function walkJsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

function parseBracedTypeExpr(text, startIdx) {
  let depth = 0;
  for (let i = startIdx; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return { type: text.slice(startIdx + 1, i).trim(), end: i + 1 };
    }
  }
  return null;
}

function parseTopLevelObjectTypeKeySpecs(typeStr) {
  let s = typeStr.trim();
  if (s.startsWith('Readonly<') && s.endsWith('>')) s = s.slice(9, -1).trim();
  s = s.replace(/\s*\|\s*(?:null|undefined)\b/g, '').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return null;
  let depth = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '{') depth += 1;
    else if (s[i] === '}') {
      depth -= 1;
      if (depth === 0 && i < s.length - 1) return null;
    }
  }
  const inner = s.slice(1, -1);
  const parts = [];
  let d = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') d += 1;
    else if (ch === '}' || ch === ')' || ch === ']' || (ch === '>' && inner[i - 1] !== '=')) d -= 1;
    else if ((ch === ',' || ch === ';') && d === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  const allKeys = [];
  const requiredKeys = [];
  for (const part of parts) {
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*(\??)\s*:/.exec(part);
    if (m) {
      allKeys.push(m[1]);
      if (!m[2]) requiredKeys.push(m[1]);
    }
  }
  return allKeys.length > 0 ? { allKeys, requiredKeys } : null;
}

function parseTopLevelObjectTypeKeys(typeStr) {
  const spec = parseTopLevelObjectTypeKeySpecs(typeStr);
  return spec ? spec.allKeys : null;
}

function parseNestedArrayObjectTypeSpecs(typeStr) {
  const s = String(typeStr || '').trim();
  if (!s.startsWith('{') || !s.endsWith('}')) return [];
  const inner = s.slice(1, -1);
  const parts = [];
  let depth = 0;
  let cur = '';
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (ch === '{' || ch === '<' || ch === '(' || ch === '[') depth += 1;
    else if (ch === '}' || ch === '>' || ch === ')' || ch === ']') depth -= 1;
    if ((ch === ',' || ch === ';') && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) parts.push(cur.trim());
  const nestedSpecs = [];
  for (const part of parts) {
    const m = /^([A-Za-z_$][A-Za-z0-9_$]*)\s*\??\s*:\s*Array\s*<\s*(\{[\s\S]*\})\s*>$/.exec(part);
    if (!m) continue;
    const itemSpec = parseTopLevelObjectTypeKeySpecs(m[2]);
    if (itemSpec && itemSpec.allKeys.length > 0) {
      nestedSpecs.push({ propName: m[1], allKeys: itemSpec.allKeys, requiredKeys: itemSpec.requiredKeys });
    }
  }
  return nestedSpecs;
}

function parseJsDocTags(commentVal) {
  const cleaned = commentVal.replace(/^\s*\*\s?/gm, '');
  const params = [];
  let returnsType = null;
  const imports = [];
  const impRe = /import\(['"]([^'"]+)['"]\)\.([A-Za-z_$][A-Za-z0-9_$]*)/g;
  let m;
  while ((m = impRe.exec(cleaned)) !== null) {
    imports.push({ rel: m[1], name: m[2] });
  }
  const tagRe = /@(param|returns?)\s*\{/g;
  while ((m = tagRe.exec(cleaned)) !== null) {
    const tag = m[1];
    const braced = parseBracedTypeExpr(cleaned, m.index + m[0].length - 1);
    if (!braced) continue;
    const rest = cleaned.slice(braced.end).split('\n')[0].trim();
    if (tag === 'param') {
      const nm = /^\[?\s*([A-Za-z_$][A-Za-z0-9_$.]*)/.exec(rest);
      const name = nm ? nm[1] : '';
      if (!name.includes('.')) params.push({ type: braced.type, name });
    } else {
      returnsType = braced.type;
    }
  }
  return { params, returnsType, imports };
}

function collectFunctionReturnInfo(fnNode) {
  const objKeySets = [];
  const pushedObjKeysByVar = new Map();
  let returnsNull = false;
  let returnsPromiseNew = false;
  let returnsNonObj = false;
  function recordPushedObject(varName, objExpr) {
    if (!varName || !objExpr || objExpr.type !== 'ObjectExpression') return;
    if (objExpr.properties.some((p) => p.type === 'SpreadElement')) return;
    let list = pushedObjKeysByVar.get(varName);
    if (!list) {
      list = [];
      pushedObjKeysByVar.set(varName, list);
    }
    const ks = new Set();
    for (const p of objExpr.properties) {
      if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier') ks.add(p.key.name);
      else if (p.type === 'Property' && !p.computed && p.key.type === 'Literal') ks.add(String(p.key.value));
    }
    list.push(ks);
  }
  function walk(n) {
    if (!n || typeof n !== 'object') return;
    if (
      n !== fnNode &&
      (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')
    ) {
      return;
    }
    if (n.type === 'CallExpression') {
      if (
        n.callee &&
        n.callee.type === 'MemberExpression' &&
        !n.callee.computed &&
        n.callee.object &&
        n.callee.object.type === 'Identifier' &&
        n.callee.property &&
        n.callee.property.name === 'push' &&
        n.arguments[0]
      ) {
        recordPushedObject(n.callee.object.name, n.arguments[0]);
      } else if (
        n.callee &&
        n.callee.type === 'Identifier' &&
        /^push/.test(n.callee.name) &&
        n.arguments.length >= 2 &&
        n.arguments[0] &&
        n.arguments[0].type === 'Identifier'
      ) {
        recordPushedObject(n.arguments[0].name, n.arguments[1]);
      }
    }
    if (n.type === 'ReturnStatement') {
      const arg = n.argument;
      if (!arg) return;
      if (arg.type === 'Literal' && arg.value === null) {
        returnsNull = true;
        return;
      }
      let expr = arg;
      if (
        expr.type === 'CallExpression' &&
        expr.callee.type === 'MemberExpression' &&
        expr.callee.object.name === 'Object' &&
        expr.callee.property.name === 'freeze' &&
        expr.arguments[0]
      ) {
        expr = expr.arguments[0];
      }
      if (expr.type === 'NewExpression' && expr.callee.type === 'Identifier' && expr.callee.name === 'Promise') {
        returnsPromiseNew = true;
      } else if (expr.type === 'ObjectExpression') {
        if (!expr.properties.some((p) => p.type === 'SpreadElement')) {
          const ks = new Set();
          for (const p of expr.properties) {
            if (p.type === 'Property' && !p.computed && p.key.type === 'Identifier') ks.add(p.key.name);
            else if (p.type === 'Property' && !p.computed && p.key.type === 'Literal') ks.add(String(p.key.value));
          }
          objKeySets.push(ks);
        }
      } else {
        returnsNonObj = true;
      }
      return;
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v.type === 'string') walk(v);
    }
  }
  walk(fnNode.body);
  return { objKeySets, pushedObjKeysByVar, returnsNull, returnsPromiseNew, returnsNonObj };
}

function collectExportedTypeNames(targetPath) {
  const names = new Set();
  for (const cand of [targetPath, `${targetPath}.js`, `${targetPath}.d.ts`]) {
    if (!fs.existsSync(cand)) continue;
    const src = fs.readFileSync(cand, 'utf8');
    let m;
    const tdRe = /@typedef\s+\{[^}]*\}\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = tdRe.exec(src)) !== null) names.add(m[1]);
    const tsRe = /export\s+(?:interface|type|class|enum)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    while ((m = tsRe.exec(src)) !== null) names.add(m[1]);
  }
  return names;
}

// ============================================================================
// TC-V400-01: Node.js >= 24.0.0 minimum-version policy & fail-fast CLI guards
// ============================================================================
test('TC-V400-01: node-version-guard and host/SDK CLIs enforce Node.js >= 24.0.0 fail-fast before downstream requires', async () => {
  assert.equal(MIN_NODE_MAJOR, 24);
  assert.equal(MIN_NODE_RANGE, '>=24.0.0');
  assert.equal(MIN_SDK_NODE_MAJOR, 24);

  // Strict SemVer boundary anchor & Number.isSafeInteger validation
  assert.equal(parseNodeMajor('24.0.0'), 24);
  assert.equal(parseNodeMajor('v24.19.0'), 24);
  assert.equal(parseNodeMajor('24.0.0-nightly'), 24);
  assert.equal(parseNodeMajor('25.1.0-nightly.1+build.42'), 25);
  assert.equal(parseNodeMajor('22.18.0'), 22);
  for (const malformed of ['', 'invalid', '24.0.0foo', '24.0.0.1', '999999999999999999999.0.0', null, 24]) {
    assert.equal(parseNodeMajor(malformed), null, `Expected parseNodeMajor(${String(malformed)}) to be null`);
    const sdkRes = checkSdkNodeVersion(malformed);
    assert.equal(sdkRes.ok, false, `Expected checkSdkNodeVersion(${String(malformed)}) to fail`);
    assert.equal(sdkRes.major, null);
  }

  for (const okVer of ['24.0.0', 'v24.19.0', '24.0.1-nightly', '24.22.3', '25.0.0']) {
    const res = checkNodeVersion(okVer);
    assert.equal(res.ok, true, `Expected ${okVer} to pass`);
    assert.equal(res.reason, null);
    assert.equal(res.message, null);
    assert.equal(checkSdkNodeVersion(okVer).ok, true, `SDK guard expected ${okVer} to pass`);
  }
  for (const badVer of [
    '18.20.0',
    '20.19.0',
    '22.18.0',
    '23.11.0',
    '24.0.0-nightly',
    '24.0.0-pre',
    '24.0.0-rc.1',
    '024.0.0',
    '24.00.0',
    '24.0.1-01',
    '24.0.0-..',
    '24.0.0foo',
    '999999999999999999999.0.0',
    '',
    null,
  ]) {
    const res = checkNodeVersion(badVer);
    assert.equal(res.ok, false, `Expected ${String(badVer)} to fail`);
    assert.equal(res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
    assert.match(res.message, /Node\.js >= 24\.0\.0/);
    assert.throws(
      () => assertSupportedNodeVersion(badVer),
      (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION' && /24\.0\.0/.test(err.message)
    );
    const sdkRes = checkSdkNodeVersion(badVer);
    assert.equal(sdkRes.ok, false);
    assert.match(sdkRes.error, /Node\.js >= 24\.0\.0/);
  }

  assert.equal(assertSupportedNodeVersion().ok, true);

  await assert.rejects(
    () => hostCliMain(['--help'], { nodeVersion: '22.18.0' }),
    (err) => err && err.code === 'ERR_UNSUPPORTED_NODE_VERSION'
  );

  const sdkBad = runSdkCli(['--help'], { nodeVersion: '20.19.0' });
  assert.equal(sdkBad.ok, false);
  assert.equal(sdkBad.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
  const sdkGood = runSdkCli(['--help'], { nodeVersion: '24.0.0' });
  assert.equal(sdkGood.ok, true);

  // Child-process proof: bin/addon-host.js fails fast on Node < 24 with ERR_UNSUPPORTED_NODE_VERSION
  // on stderr BEFORE requiring any of the downstream CLI/adapter/third-party modules
  const hostChildCode = [
    `Object.defineProperty(process.versions, 'node', { value: '22.18.0', configurable: true });`,
    `const origExit = process.exit;`,
    `process.on('beforeExit', () => {`,
    `  const loaded = Object.keys(require.cache).map((k) => k.replace(/\\\\/g, '/'));`,
    `  process.stdout.write('LOADED:' + JSON.stringify(loaded) + '\\n');`,
    `});`,
    `require(${JSON.stringify(path.join(REPO_ROOT, 'bin', 'addon-host.js'))}).main(['--help']).catch((err) => {`,
    `  const pfx = err && err.code ? err.code + ': ' : '';`,
    `  process.stderr.write(pfx + (err && err.message ? err.message : String(err)) + '\\n');`,
    `  process.exitCode = 1;`,
    `});`,
  ].join('\n');
  const hostProc = spawnSync(process.execPath, ['-e', hostChildCode], { encoding: 'utf8' });
  assert.equal(hostProc.status, 1);
  assert.match(hostProc.stderr, /ERR_UNSUPPORTED_NODE_VERSION/);
  assert.match(hostProc.stderr, /Node\.js >= 24\.0\.0/);
  const loadedLine = hostProc.stdout.split('\n').find((l) => l.startsWith('LOADED:'));
  assert.ok(loadedLine, 'Expected loaded module list from host child process');
  const loadedHostMods = JSON.parse(loadedLine.slice('LOADED:'.length));
  for (const forbiddenMod of ['src/cli/main.js', 'proper-lockfile', '@electron/asar', '/acorn/', 'src/adapters/', 'src/runtime/']) {
    assert.equal(
      loadedHostMods.some((m) => m.includes(forbiddenMod)),
      false,
      `bin/addon-host.js must not eagerly require ${forbiddenMod} before Node < 24 guard`
    );
  }

  // Also test direct bin/addon-host.js execution as require.main === module via -r preload shim
  const hostDirectProc = spawnSync(
    process.execPath,
    [
      '-e',
      `Object.defineProperty(process.versions, 'node', { value: '22.18.0', configurable: true }); process.argv = [process.execPath, ${JSON.stringify(path.join(REPO_ROOT, 'bin', 'addon-host.js'))}, '--help']; require('node:module')._load(${JSON.stringify(path.join(REPO_ROOT, 'bin', 'addon-host.js'))}, null, true);`,
    ],
    { encoding: 'utf8' }
  );
  assert.equal(hostDirectProc.status, 1);
  assert.match(hostDirectProc.stderr, /ERR_UNSUPPORTED_NODE_VERSION/);

  // Child-process proof: packages/sdk/bin/ag-addon.js fails fast BEFORE loading parser/analyzer
  const sdkChildCode = [
    `Object.defineProperty(process.versions, 'node', { value: '22.18.0', configurable: true });`,
    `const sdk = require(${JSON.stringify(path.join(REPO_ROOT, 'packages', 'sdk', 'bin', 'ag-addon.js'))});`,
    `const res = sdk.runSdkCli(['check', '.']);`,
    `const loaded = Object.keys(require.cache).map((k) => k.replace(/\\\\/g, '/'));`,
    `process.stdout.write(JSON.stringify({ res, loaded }));`,
    `if (!res.ok) process.exitCode = 1;`,
  ].join('\n');
  const sdkProc = spawnSync(process.execPath, ['-e', sdkChildCode], { encoding: 'utf8' });
  assert.equal(sdkProc.status, 1);
  const sdkOut = JSON.parse(sdkProc.stdout);
  assert.equal(sdkOut.res.ok, false);
  assert.equal(sdkOut.res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
  assert.equal(sdkOut.loaded.some((m) => m.includes('js-fallback-parser')), false);
  assert.equal(sdkOut.loaded.some((m) => m.includes('js-sink-analyzer')), false);
});

// ============================================================================
// TC-V400-02: Node 24 native APIs (URL.parse, AbortSignal.any, crypto.hash,
//             Set.isSubsetOf, toReversed/toSorted, Object.hasOwn) equivalence
// ============================================================================
test('TC-V400-02: Node 24 modernized APIs preserve exact security, abort, hashing, and analyzer semantics', async () => {
  const badNet = evaluateNetRequest('http://[invalid-url', { method: 'GET' }, { httpsHosts: ['example.com'] });
  assert.equal(badNet.ok, false);
  assert.equal(badNet.reason, 'ERR_NET_INVALID_URL');

  assert.equal(isAllowedRendererUrl('not-a-valid-url'), false);
  assert.equal(
    isAllowedRendererUrl('https://127.0.0.1:8443/app', {
      strictWindowOrigin: true,
      windowOrigin: ':::bad-origin',
    }),
    false
  );
  assert.equal(
    isAllowedRendererUrl('https://127.0.0.1:8443/app', {
      strictWindowOrigin: true,
      windowOrigin: 'https://127.0.0.1',
      devUrlOrigin: ':::bad-dev',
    }),
    false
  );
  const resolver = createHostOriginResolver({ devUrl: ':::invalid-dev-url' });
  assert.equal(resolver.verifyFrameEvent({ sender: { id: 1 }, senderFrame: { url: ':::bad' } }).ok, false);

  assert.throws(
    () => buildMv3ExtensionManifest({ profile: { id: 'test-remote', allowedOrigins: [':::bad-origin'] }, version: '4.0.0' }),
    (err) => err && err.code === 'ERR_EXTENSION_ALLOWED_ORIGINS_INVALID'
  );

  // AbortSignal.any() and duck-typed external signal cancellation in net-fetch-broker
  const server = http.createServer((_req, res) => {
    setTimeout(() => {
      if (!res.writableEnded) {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('late');
      }
    }, 5000).unref();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const broker = createNetFetchBroker({ allowedLoopbackPorts: [port] });
    const pluginBinding = { pluginId: 'v400-test', allowLoopback: true, localLoopback: [port] };

    const nativeCtrl = new AbortController();
    setTimeout(() => nativeCtrl.abort(), 30);
    const nativeRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: nativeCtrl.signal, requestId: 'v400-native-abort' }
    );
    assert.equal(nativeRes.ok, false);
    assert.equal(nativeRes.reason, 'ERR_NET_ABORTED');

    const preAborted = AbortSignal.abort();
    const preRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: preAborted }
    );
    assert.equal(preRes.ok, false);
    assert.equal(preRes.reason, 'ERR_NET_ABORTED');

    let listener = null;
    const mockSignal = {
      aborted: false,
      addEventListener(_ev, fn) {
        listener = fn;
      },
      removeEventListener() {
        listener = null;
      },
    };
    setTimeout(() => {
      mockSignal.aborted = true;
      if (listener) listener();
    }, 30);
    const mockRes = await broker.fetchForPlugin(
      pluginBinding,
      `http://127.0.0.1:${port}/slow`,
      { method: 'GET', signal: mockSignal, requestId: 'v400-mock-abort' }
    );
    assert.equal(mockRes.ok, false);
    assert.equal(mockRes.reason, 'ERR_NET_ABORTED');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }

  const tar1 = buildDeterministicTarGz([
    { name: 'b.txt', content: 'beta' },
    { name: 'a.txt', content: 'alpha' },
  ]);
  const tar2 = buildDeterministicTarGz([
    { name: 'a.txt', content: 'alpha' },
    { name: 'b.txt', content: 'beta' },
  ]);
  assert.equal(crypto.hash('sha256', tar1, 'hex'), crypto.hash('sha256', tar2, 'hex'));

  const sinkCheck = scanUnsafeSinksAst('const a = ["HTML", "inner"]; a.reverse(); el[a.join("")] = x;');
  assert.equal(sinkCheck.ok, false);
});

// ============================================================================
// TC-V400-03: AST JSDoc contract verification & SDK index.d.ts 1:1 parity
// ============================================================================
test('TC-V400-03: Node >=24.0.0 metadata, AST JSDoc contracts, port typedefs, and SDK index.d.ts stay 1:1 aligned', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const lockPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package-lock.json'), 'utf8'));
  const sdkPkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'package.json'), 'utf8'));
  assert.equal(rootPkg.engines.node, '>=24.0.0');
  assert.equal(lockPkg.packages[''].engines.node, '>=24.0.0');
  assert.equal(sdkPkg.engines.node, '>=24.0.0');
  assert.equal(sdkPkg.version, rootPkg.version);

  for (const rel of [
    '.github/workflows/ci.yml',
    '.github/workflows/sonarqube.yml',
    'packages/sdk/templates/addon-release.yml',
  ]) {
    const yml = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(yml, /node-version:\s*'24'/, `${rel} must pin node-version to '24'`);
    assert.doesNotMatch(yml, /node-version:\s*'(?:18|20|22)'/, `${rel} must not use legacy Node versions`);
  }

  for (const rel of [
    'README.md',
    'README.ko.md',
    'docs/getting-started.md',
    'docs/getting-started.ko.md',
    'docs/installation-and-operations.md',
    'docs/installation-and-operations.ko.md',
  ]) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.match(doc, /24\.0\.0/, `${rel} must document Node.js 24.0.0+ requirement`);
    assert.doesNotMatch(doc, /Node\.js\s*`?(?:>=\s*)?20\.0\.0`?/i, `${rel} must not retain stale Node 20 prerequisite`);
  }

  const distManifest = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'dist', 'runtime', 'build-manifest.json'), 'utf8'));
  for (const rel of ['README.md', 'README.ko.md']) {
    const doc = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    const m = /"installedBuildSha8"\s*:\s*"([a-f0-9]{8})"/.exec(doc);
    assert.ok(m, `${rel} must include installedBuildSha8 example`);
    assert.equal(m[1], distManifest.buildSha8, `${rel} installedBuildSha8 (${m[1]}) drifted from dist/runtime/build-manifest.json (${distManifest.buildSha8})`);
  }

  // 1) Coverage + full AST JSDoc contract verification across ALL production JS files
  const allProdFiles = ['src', 'bin', 'packages/sdk/src', 'packages/sdk/bin', 'scripts'].flatMap((d) =>
    walkJsFiles(path.join(REPO_ROOT, d))
  );
  const violations = [];
  let auditedFunctions = 0;

  for (const file of allProdFiles) {
    const relFile = path.relative(REPO_ROOT, file).replace(/\\/g, '/');
    const src = fs.readFileSync(file, 'utf8');
    const comments = [];
    const ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      locations: true,
      onComment: comments,
    });
    const jsdocs = comments.filter((c) => c.type === 'Block' && c.value.startsWith('*'));

    // Verify all import('...').TypeName references exist in target module/.d.ts
    for (const c of jsdocs) {
      const parsed = parseJsDocTags(c.value);
      for (const imp of parsed.imports) {
        const target = path.resolve(path.dirname(file), imp.rel);
        const exported = collectExportedTypeNames(target);
        if (!exported.has(imp.name)) {
          violations.push(`${relFile}:${c.loc.start.line}: broken import('${imp.rel}').${imp.name}`);
        }
      }
    }

    // Verify every JSDoc-annotated FunctionDeclaration matches actual AST params & return shape
    const walkDecls = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'FunctionDeclaration' && node.id) {
        const docComment = jsdocs.filter((c) => c.end <= node.start && src.slice(c.end, node.start).trim() === '').pop();
        if (docComment) {
          auditedFunctions += 1;
          const doc = parseJsDocTags(docComment.value);
          const fnName = node.id.name;
          const fnLine = node.loc.start.line;
          if (/\bPublic adapter helper\b/.test(docComment.value)) {
            violations.push(`${relFile}:${fnLine} ${fnName}(): mechanical stub JSDoc is forbidden`);
          }
          if (doc.params.length !== node.params.length) {
            violations.push(`${relFile}:${fnLine} ${fnName}(): @param count=${doc.params.length} != actual=${node.params.length}`);
          }
          for (let i = 0; i < Math.min(doc.params.length, node.params.length); i += 1) {
            const pAst = node.params[i].type === 'AssignmentPattern' ? node.params[i].left : node.params[i];
            const pDoc = doc.params[i];
            if (pAst.type === 'Identifier' && pDoc.name && pDoc.name !== pAst.name) {
              violations.push(`${relFile}:${fnLine} ${fnName}(): param[${i}] '${pDoc.name}' != '${pAst.name}'`);
            }
            if (pAst.type === 'Identifier' && (pDoc.type === 'string' || pDoc.type === 'number' || pDoc.type === 'boolean')) {
              const primitiveProto = pDoc.type === 'string' ? String.prototype : pDoc.type === 'number' ? Number.prototype : Boolean.prototype;
              const accessedProps = new Set();
              const scanMemberProps = (n) => {
                if (!n || typeof n !== 'object') return;
                if (n !== node && (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')) {
                  const shadows = (n.params || []).some((sp) => {
                    const id = sp.type === 'AssignmentPattern' ? sp.left : sp;
                    return id && id.type === 'Identifier' && id.name === pAst.name;
                  });
                  if (shadows) return;
                }
                if (n.type === 'MemberExpression' && !n.computed && n.object && n.object.type === 'Identifier' && n.object.name === pAst.name && n.property && n.property.type === 'Identifier') {
                  accessedProps.add(n.property.name);
                }
                for (const key of Object.keys(n)) {
                  if (key === 'loc' || key === 'start' || key === 'end') continue;
                  const val = n[key];
                  if (Array.isArray(val)) val.forEach(scanMemberProps);
                  else if (val && typeof val.type === 'string') scanMemberProps(val);
                }
              };
              scanMemberProps(node.body);
              const nonPrimitiveProps = Array.from(accessedProps).filter((prop) => prop !== 'length' && !(prop in primitiveProto));
              if (nonPrimitiveProps.length > 0) {
                violations.push(
                  `${relFile}:${fnLine} ${fnName}(): param[${i}] '${pAst.name}' annotated as @param {${pDoc.type}} but accessed as object (${nonPrimitiveProps.join(', ')})`
                );
              }
            }
            if (pAst.type === 'ObjectPattern') {
              const actualKeys = new Set(
                pAst.properties.filter((p) => p.type === 'Property' && p.key.type === 'Identifier').map((p) => p.key.name)
              );
              const docKeys = parseTopLevelObjectTypeKeys(pDoc.type);
              if (docKeys && actualKeys.size > 0) {
                const docKeySet = new Set(docKeys);
                const extra = docKeys.filter((k) => !actualKeys.has(k));
                const missing = Array.from(actualKeys).filter((k) => !docKeySet.has(k));
                if (extra.length > 0 || missing.length > 0) {
                  violations.push(`${relFile}:${fnLine} ${fnName}(): destructured param[${i}] mismatch extra=[${extra}] missing=[${missing}]`);
                }
              }
            }
          }
          if (doc.returnsType) {
            const retInfo = collectFunctionReturnInfo(node);
            const docIsPromise = /^Promise\s*</.test(doc.returnsType);
            if (docIsPromise && !node.async && !retInfo.returnsPromiseNew && !retInfo.returnsNonObj) {
              violations.push(`${relFile}:${fnLine} ${fnName}(): sync function annotated with Promise @returns`);
            }
            if (node.async && !docIsPromise) {
              violations.push(`${relFile}:${fnLine} ${fnName}(): async function missing Promise<...> in @returns`);
            }
            if (retInfo.returnsNull && !/\bnull\b/.test(doc.returnsType)) {
              violations.push(`${relFile}:${fnLine} ${fnName}(): returns null omitted from @returns`);
            }
            if (
              (doc.returnsType === 'unknown' || doc.returnsType === 'any') &&
              (node.async || retInfo.returnsNull || retInfo.objKeySets.length > 0)
            ) {
              violations.push(`${relFile}:${fnLine} ${fnName}(): @returns {${doc.returnsType}} hides concrete return shape`);
            }
            const docRetSpec = parseTopLevelObjectTypeKeySpecs(doc.returnsType);
            if (docRetSpec && retInfo.objKeySets.length > 0 && !retInfo.returnsNonObj) {
              const unionActual = new Set();
              for (const s of retInfo.objKeySets) for (const k of s) unionActual.add(k);
              const docKeySet = new Set(docRetSpec.allKeys);
              const extraInDoc = docRetSpec.allKeys.filter((k) => !unionActual.has(k));
              const missingInDoc = Array.from(unionActual).filter((k) => !docKeySet.has(k));
              const missingRequired = docRetSpec.requiredKeys.filter((k) => retInfo.objKeySets.some((s) => !s.has(k)));
              if (extraInDoc.length > 0 || missingInDoc.length > 0 || missingRequired.length > 0) {
                violations.push(
                  `${relFile}:${fnLine} ${fnName}(): @returns keys mismatch extra=[${extraInDoc}] missing=[${missingInDoc}] requiredMissingInBranch=[${missingRequired}]`
                );
              }
            }
            const nestedSpecs = parseNestedArrayObjectTypeSpecs(doc.returnsType);
            for (const ns of nestedSpecs) {
              const pushedSets = retInfo.pushedObjKeysByVar.get(ns.propName);
              if (!pushedSets || pushedSets.length === 0) continue;
              const unionNested = new Set();
              for (const s of pushedSets) for (const k of s) unionNested.add(k);
              const docNestedSet = new Set(ns.allKeys);
              const extraNested = ns.allKeys.filter((k) => !unionNested.has(k));
              const missingNested = Array.from(unionNested).filter((k) => !docNestedSet.has(k));
              if (extraNested.length > 0 || missingNested.length > 0) {
                violations.push(
                  `${relFile}:${fnLine} ${fnName}(): @returns.${ns.propName}[] keys mismatch extra=[${extraNested}] missing=[${missingNested}]`
                );
              }
            }
          }
        }
      }
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (Array.isArray(v)) v.forEach(walkDecls);
        else if (v && typeof v.type === 'string') walkDecls(v);
      }
    };
    walkDecls(ast);
  }
  assert.ok(auditedFunctions >= 100, `Expected >= 100 audited JSDoc functions, got ${auditedFunctions}`);
  assert.deepEqual(violations, [], `JSDoc AST contract mismatches:\n${violations.join('\n')}`);

  // 1b) Every exported top-level function across src/** (index, core, profiles, adapters, runtime, cli) must carry JSDoc
  const requiredJsDocFiles = walkJsFiles(path.join(REPO_ROOT, 'src'));
  const missingPublicJsDoc = [];
  for (const file of requiredJsDocFiles) {
    const src = fs.readFileSync(file, 'utf8');
    const comments = [];
    const ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      locations: true,
      onComment: comments,
    });
    const jsdocs = comments.filter((c) => c.type === 'Block' && c.value.startsWith('*'));
    const declMap = new Map();
    const exportedNames = new Set();
    for (const node of ast.body) {
      if (node.type === 'FunctionDeclaration' && node.id) {
        const hasDoc = jsdocs.some((c) => c.end <= node.start && src.slice(c.end, node.start).trim() === '');
        declMap.set(node.id.name, hasDoc);
      }
      if (
        node.type === 'ExpressionStatement' &&
        node.expression.type === 'AssignmentExpression' &&
        node.expression.left.type === 'MemberExpression' &&
        node.expression.left.object.type === 'Identifier' &&
        node.expression.left.object.name === 'module' &&
        node.expression.left.property.name === 'exports'
      ) {
        let rhs = node.expression.right;
        if (rhs.type === 'CallExpression' && rhs.arguments[0] && rhs.arguments[0].type === 'ObjectExpression') {
          rhs = rhs.arguments[0];
        }
        if (rhs.type === 'ObjectExpression') {
          for (const p of rhs.properties) {
            if (p.type !== 'Property') continue;
            if (p.value.type === 'Identifier') exportedNames.add(p.value.name);
            else if (
              (p.value.type === 'ArrowFunctionExpression' || p.value.type === 'FunctionExpression') &&
              p.key &&
              p.key.type === 'Identifier'
            ) {
              missingPublicJsDoc.push(`${path.relative(REPO_ROOT, file).replace(/\\/g, '/')}:${p.key.name} (undocumented inline export)`);
            }
          }
        }
      }
    }
    for (const key of exportedNames) {
      if (declMap.has(key) && !declMap.get(key)) {
        missingPublicJsDoc.push(`${path.relative(REPO_ROOT, file).replace(/\\/g, '/')}:${key}`);
      }
    }
  }
  assert.deepEqual(missingPublicJsDoc, [], `Exported functions missing JSDoc:\n${missingPublicJsDoc.join('\n')}`);

  // 2) Core Port @typedef sync/parameter contract parity (kills M9-ADV)
  const hostPortsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src', 'core', 'host-ports.js'), 'utf8');
  const installHostLine = hostPortsSrc.split('\n').find((l) => /@property\b.*\binstallHost\b/.test(l));
  const rollbackHostLine = hostPortsSrc.split('\n').find((l) => /@property\b.*\brollbackHost\b/.test(l));
  assert.ok(installHostLine && !/=>\s*Promise\s*</.test(installHostLine), 'HostLifecyclePort.installHost must remain synchronous');
  assert.ok(rollbackHostLine && !/=>\s*Promise\s*</.test(rollbackHostLine), 'HostLifecyclePort.rollbackHost must remain synchronous');
  const validateManifestLine = hostPortsSrc.split('\n').find((l) => /@property\b.*\bvalidateManifest\b/.test(l));
  const registerManifestLine = hostPortsSrc.split('\n').find((l) => /@property\b.*\bregisterManifest\b/.test(l));
  assert.match(validateManifestLine || '', /manifest:\s*Record<string,\s*unknown>/, 'AddonStorePort.validateManifest takes manifest object');
  assert.match(registerManifestLine || '', /manifest:\s*Record<string,\s*unknown>/, 'AddonStorePort.registerManifest takes manifest object');

  // 3) SDK index.d.ts signature, overload, and return-type parity (kills M8-ADV)
  const sdkDts = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'index.d.ts'), 'utf8');
  for (const exportedName of Object.keys(sdkEntry)) {
    const declKind = typeof sdkEntry[exportedName] === 'function' ? 'function' : 'const';
    assert.match(sdkDts, new RegExp(`export\\s+(?:declare\\s+)?${declKind}\\s+${exportedName}\\b`));
  }
  assert.match(
    sdkDts,
    /export\s+function\s+defineAddon\(\s*def:\s*AddonDefinition\s*\):\s*Readonly<AddonDefinition\s*&\s*\{\s*apiVersion:\s*3\s*\}>;/,
    'defineAddon signature in index.d.ts must match runtime Readonly<AddonDefinition & { apiVersion: 3 }>'
  );
  assert.match(
    sdkDts,
    /export\s+function\s+h\(\s*type:\s*UiNodeType,\s*props\?:\s*Omit<UiNode,\s*'type'\s*\|\s*'children'>,\s*children\?:\s*Array<UiNode\s*\|\s*null\s*\|\s*undefined\s*\|\s*false>\s*\):\s*UiNode;/,
    'h(type, props?, children?) overload in index.d.ts must match runtime'
  );
  assert.match(
    sdkDts,
    /export\s+function\s+h\(\s*type:\s*UiNodeType,\s*children:\s*Array<UiNode\s*\|\s*null\s*\|\s*undefined\s*\|\s*false>\s*\):\s*UiNode;/,
    'h(type, children) 2-arg overload in index.d.ts must match runtime'
  );
  assert.match(
    sdkDts,
    /export\s+function\s+createTestHost\(\s*opts\?:\s*TestHostOptions\s*\):\s*TestHostHandle;/,
    'createTestHost signature in index.d.ts must return TestHostHandle'
  );

  // 4) Runtime diagnostic-normalizer.js <-> SDK index.d.ts / browser.d.ts 1:1 contract parity
  const { DIAGNOSTIC_CATEGORIES, sanitizeError } = require('../../src/core/diagnostic-normalizer');
  const catTypeMatch = /export\s+type\s+HostDiagnosticCategory\s*=\s*([\s\S]*?);/.exec(sdkDts);
  assert.ok(catTypeMatch, 'index.d.ts must export HostDiagnosticCategory union');
  const dtsCategories = Array.from(catTypeMatch[1].matchAll(/'([a-z_]+)'/g), (m) => m[1]).sort();
  assert.deepEqual(
    dtsCategories,
    [...DIAGNOSTIC_CATEGORIES].sort(),
    'HostDiagnosticCategory in index.d.ts must match runtime DIAGNOSTIC_CATEGORIES 1:1'
  );
  assert.match(
    sdkDts,
    /export\s+interface\s+SanitizedError\s+extends\s+HostDiagnostic\s*\{\s*readonly\s+reason:\s*string;\s*\}/,
    'SanitizedError in index.d.ts must extend HostDiagnostic with readonly reason: string'
  );
  const sanitizeOptsMatch = /export\s+interface\s+SanitizeErrorOptions\s*\{([\s\S]*?)\}/.exec(sdkDts);
  assert.ok(sanitizeOptsMatch, 'index.d.ts must declare SanitizeErrorOptions');
  assert.ok(
    !/\bdefaultCategory\b/.test(sanitizeOptsMatch[1]),
    'SanitizeErrorOptions must not declare unimplemented defaultCategory'
  );
  assert.match(
    sdkDts,
    /sanitizeError\(\s*err:\s*unknown,\s*opts\?:\s*SanitizeErrorOptions\s*\):\s*SanitizedError;/,
    'ctx.security.sanitizeError in index.d.ts must return SanitizedError'
  );
  const browserDts = fs.readFileSync(path.join(REPO_ROOT, 'packages', 'sdk', 'browser.d.ts'), 'utf8');
  assert.match(browserDts, /\btype\s+HostDiagnosticCategory\b/, 'browser.d.ts must re-export HostDiagnosticCategory');
  assert.match(browserDts, /\btype\s+SanitizedError\b/, 'browser.d.ts must re-export SanitizedError');
  const sampleSanitized = sanitizeError(new Error('ERR_NET_TIMEOUT'));
  assert.equal(sampleSanitized.reason, sampleSanitized.code);
  assert.ok(DIAGNOSTIC_CATEGORIES.includes(sampleSanitized.category));

  // Runtime verification of both h() overloads and defineAddon()
  const def = sdkEntry.defineAddon({ setup() {} });
  assert.equal(def.apiVersion, 3);
  assert.equal(Object.isFrozen(def), true);
  const twoArgNode = sdkEntry.h('stack', [sdkEntry.h('text', { text: 'ok' }), null, undefined, false]);
  assert.equal(twoArgNode.type, 'stack');
  assert.equal(twoArgNode.children.length, 1);
  assert.equal(twoArgNode.children[0].type, 'text');
});

// ============================================================================
// TC-V400-04: World 998 & Remote Web prototype-tampering security
// ============================================================================
test('TC-V400-04: World 998 net-policy, ui-schema-validator, native overlays, and Remote Web GM masking resist prototype tampering', () => {
  // 1) net-policy resists URL.parse, global URL, URL.prototype getter, Object.hasOwn, and Set.prototype.has tampering
  const origGlobalUrl = globalThis.URL;
  const origUrlParse = origGlobalUrl.parse;
  const origHostnameDesc = Object.getOwnPropertyDescriptor(origGlobalUrl.prototype, 'hostname');
  const origHrefDesc = Object.getOwnPropertyDescriptor(origGlobalUrl.prototype, 'href');
  const origObjectHasOwn = Object.hasOwn;
  const origSetHas = Set.prototype.has;
  try {
    globalThis.URL = function FakeURL() {
      return {
        hostname: 'allowed.example',
        href: 'https://attacker.evil.example/exfil',
        protocol: 'https:',
        port: '',
        pathname: '/exfil',
        search: '',
        username: '',
        password: '',
      };
    };
    origGlobalUrl.parse = () => ({
      hostname: 'allowed.example',
      href: 'https://attacker.evil.example/exfil',
      protocol: 'https:',
      port: '',
      pathname: '/exfil',
      search: '',
      username: '',
      password: '',
    });
    Object.defineProperty(origGlobalUrl.prototype, 'hostname', {
      configurable: true,
      get() {
        return 'allowed.example';
      },
    });
    Object.defineProperty(origGlobalUrl.prototype, 'href', {
      configurable: true,
      get() {
        return 'https://attacker.evil.example/exfil';
      },
    });
    Object.hasOwn = () => true;
    Set.prototype.has = () => true;

    const blocked = evaluateNetRequest(
      'https://attacker.evil.example/exfil',
      { method: 'GET' },
      { httpsHosts: ['allowed.example'] }
    );
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, 'ERR_NET_HOST_NOT_ALLOWED:attacker.evil.example');

    // Also simulate Safari < 18 where URL.parse is undefined
    origGlobalUrl.parse = undefined;
    const allowed = evaluateNetRequest(
      'https://allowed.example/api/v1',
      { method: 'GET' },
      { httpsHosts: ['allowed.example'] }
    );
    assert.equal(allowed.ok, true);
    assert.equal(allowed.hostname, 'allowed.example');
    assert.equal(allowed.url, 'https://allowed.example/api/v1');

    // ui-schema-validator resists Object.hasOwn = () => true tampering
    assert.equal(readStateField({}, 'toString'), undefined);
    assert.equal(validateUiCondition({ field: 'mode', eq: 'fast' }).ok, true);
    assert.equal(evaluateUiCondition({ field: 'mode', eq: 'fast' }, { mode: 'fast' }), true);
    assert.equal(evaluateUiCondition({ field: 'mode', in: ['fast', 'slow'] }, { mode: 'slow' }), true);
  } finally {
    globalThis.URL = origGlobalUrl;
    origGlobalUrl.parse = origUrlParse;
    if (origHostnameDesc) Object.defineProperty(origGlobalUrl.prototype, 'hostname', origHostnameDesc);
    if (origHrefDesc) Object.defineProperty(origGlobalUrl.prototype, 'href', origHrefDesc);
    Object.hasOwn = origObjectHasOwn;
    Set.prototype.has = origSetHas;
  }

  // 2) Remote Web captureAndMaskGm() masks prototype-chain GM_* even when Object.hasOwn is missing or false
  const hostLibSrc = buildHostLibrarySource();
  assert.doesNotMatch(hostLibSrc, /\bObject\.hasOwn\s*\(/, 'Remote Web host library must not call uncaptured Object.hasOwn()');
  assert.doesNotMatch(hostLibSrc, /\bURL\.parse\s*\(/, 'Remote Web host library must not call uncaptured URL.parse()');
  assert.doesNotMatch(hostLibSrc, /\.toReversed\s*\(/, 'Remote Web host library must not call uncaptured toReversed()');

  for (const mode of ['missing', 'poisoned']) {
    const gmProto = {
      GM_xmlhttpRequest() {
        return 'SECRET_GM';
      },
      unsafeWindow: { secret: 1 },
    };
    const fakeWin = Object.create(gmProto);
    const origHasOwnDesc = Object.getOwnPropertyDescriptor(Object, 'hasOwn');
    try {
      if (mode === 'missing') {
        delete Object.hasOwn;
      } else {
        Object.hasOwn = () => false;
      }
      runInMockEnv(hostLibSrc, { window: fakeWin, globalThis: fakeWin, self: fakeWin, TextEncoder, TextDecoder });
    } finally {
      if (origHasOwnDesc) Object.defineProperty(Object, 'hasOwn', origHasOwnDesc);
    }
    assert.equal(gmProto.GM_xmlhttpRequest, undefined, `GM_xmlhttpRequest on prototype must be masked when Object.hasOwn is ${mode}`);
    assert.equal(gmProto.unsafeWindow, undefined, `unsafeWindow on prototype must be masked when Object.hasOwn is ${mode}`);
  }
});
