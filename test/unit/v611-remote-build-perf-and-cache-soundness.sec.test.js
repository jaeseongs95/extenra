'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const childProcess = require('node:child_process');
const acorn = require('../../packages/sdk/dist/acorn.cjs');
const { veridgerKind, veridgerCase } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const { analyzeEstreeProgram, analyzeModuleGraph, POLICY_VERSION, POLICY_REVISION } = require('../../packages/sdk/src/js-sink-analyzer');
const {
  buildHostLibrarySource,
  verifyRemoteBundleAst,
  loadVerifiedHostModuleShaSet,
  tryLoadVerifiedHostHashesFromRoot,
} = require('../../scripts/build-remote');

veridgerKind('SEC');

function sha256Hex(buf) {
  return crypto.hash('sha256', buf, 'hex');
}

function parseScript(code) {
  return acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
}

test(
  'pre-verified host AST hash seal enforces 5-way integrity and fails closed on tampering or --check bypass',
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0215', () => {
    const repoRoot = path.resolve(__dirname, '..', '..');
    const distRuntimeDir = path.join(repoRoot, 'dist', 'runtime');
    const analyzerPath = path.join(repoRoot, 'packages', 'sdk', 'src', 'js-sink-analyzer.js');
    const actualAnalyzerSha = sha256Hex(fs.readFileSync(analyzerPath));

    // 1. Sealed dist/runtime yields a non-empty verified host module hash set
    const sealedSet = loadVerifiedHostModuleShaSet({ forceReload: true });
    assert.ok(sealedSet instanceof Set && sealedSet.size >= 30, 'sealed host AST hash set must be loaded');

    // 2. Tampering 1 host module in hostLibSource misses the hash set and triggers full AST sink blocking
    const realHostLib = buildHostLibrarySource();
    const tamperedHostLib = realHostLib.replace(
      "  \"./origin-guard.js\": function(module, exports, require) {\n",
      "  \"./origin-guard.js\": function(module, exports, require) {\n    document.body.innerHTML = '<b>tampered</b>';\n"
    );
    assert.notEqual(tamperedHostLib, realHostLib, 'tamper injection point must exist');
    const tamperedRes = verifyRemoteBundleAst(tamperedHostLib, { isHostBundle: true });
    assert.equal(tamperedRes.ok, false, 'tampered host module must be blocked despite sealed cache');
    assert.ok(
      tamperedRes.violations.some((v) => v.includes('innerHTML')),
      `expected innerHTML violation, got: ${JSON.stringify(tamperedRes.violations)}`
    );

    // 3. Real host bundle passes with bypassPreverifiedHostCache: false and with real staged CLI build
    const sealedVerify = verifyRemoteBundleAst(realHostLib, { isHostBundle: true });
    assert.equal(sealedVerify.ok, true, `real host lib must pass sealed verification: ${JSON.stringify(sealedVerify.violations)}`);

    const tmpOut = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-sec0215-out-'));
    const tmpStage = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-sec0215-stage-'));
    try {
      const cliOut = childProcess.execFileSync(
        process.execPath,
        [path.join(distRuntimeDir, 'tools', 'build-remote-cli.cjs'), '--build-remote', '--no-addons', '--out-dir', tmpOut],
        { encoding: 'utf8', windowsHide: true }
      );
      const cliJson = JSON.parse(cliOut);
      assert.equal(cliJson.ok, true);
      assert.equal(cliJson.astViolations, 0);

      // 4. Tampered build-manifest.json, analyzerSha256, or policyRevision must fail closed (return null)
      const validHashes = {
        schemaVersion: 1,
        policyVersion: POLICY_VERSION,
        policyRevision: POLICY_REVISION,
        analyzerSha256: actualAnalyzerSha,
        moduleSha256s: [sha256Hex(Buffer.from('mod-a'))],
      };
      const hashesRelDir = path.join(tmpStage, 'renderer');
      fs.mkdirSync(hashesRelDir, { recursive: true });
      const hashesFile = path.join(hashesRelDir, 'host-ast-verified-hashes.json');
      const hashesBuf = Buffer.from(JSON.stringify(validHashes, null, 2) + '\n', 'utf8');
      fs.writeFileSync(hashesFile, hashesBuf);

      const writeManifest = (filesObj, overrideBuildSha256 = null) => {
        const sortedKeys = Object.keys(filesObj).sort((a, b) => (a < b ? -1 : Number(a > b)));
        const hasher = crypto.createHash('sha256');
        for (const k of sortedKeys) hasher.update(`${k}\0${filesObj[k]}\n`, 'utf8');
        const buildSha256 = overrideBuildSha256 || hasher.digest('hex');
        fs.writeFileSync(
          path.join(tmpStage, 'build-manifest.json'),
          JSON.stringify(
            { schemaVersion: 1, buildSha8: buildSha256.slice(0, 8), buildSha256, fileCount: sortedKeys.length, files: filesObj },
            null,
            2
          ) + '\n',
          'utf8'
        );
      };

      // Valid manifest passes
      writeManifest({
        'packages/sdk/src/js-sink-analyzer.js': actualAnalyzerSha,
        'renderer/host-ast-verified-hashes.json': sha256Hex(hashesBuf),
      });
      const okLoaded = tryLoadVerifiedHostHashesFromRoot(tmpStage, actualAnalyzerSha);
      assert.ok(okLoaded instanceof Set && okLoaded.size === 1);

      // Tampered manifest buildSha256 without recomputing root digest -> null
      writeManifest(
        {
          'packages/sdk/src/js-sink-analyzer.js': actualAnalyzerSha,
          'renderer/host-ast-verified-hashes.json': sha256Hex(hashesBuf),
        },
        'f'.repeat(64)
      );
      assert.equal(tryLoadVerifiedHostHashesFromRoot(tmpStage, actualAnalyzerSha), null);

      // Restore valid manifest before next tamper check
      writeManifest({
        'packages/sdk/src/js-sink-analyzer.js': actualAnalyzerSha,
        'renderer/host-ast-verified-hashes.json': sha256Hex(hashesBuf),
      });

      // Tampered hashes file without manifest update -> null
      fs.writeFileSync(hashesFile, JSON.stringify({ ...validHashes, moduleSha256s: [sha256Hex(Buffer.from('evil'))] }));
      assert.equal(tryLoadVerifiedHostHashesFromRoot(tmpStage, actualAnalyzerSha), null);

      // Analyzer SHA mismatch -> null
      fs.writeFileSync(hashesFile, hashesBuf);
      writeManifest({
        'packages/sdk/src/js-sink-analyzer.js': '0'.repeat(64),
        'renderer/host-ast-verified-hashes.json': sha256Hex(hashesBuf),
      });
      assert.equal(tryLoadVerifiedHostHashesFromRoot(tmpStage, actualAnalyzerSha), null);

      // Policy revision mismatch -> null
      const stalePolicyBuf = Buffer.from(JSON.stringify({ ...validHashes, policyRevision: 'stale-rev' }), 'utf8');
      fs.writeFileSync(hashesFile, stalePolicyBuf);
      writeManifest({
        'packages/sdk/src/js-sink-analyzer.js': actualAnalyzerSha,
        'renderer/host-ast-verified-hashes.json': sha256Hex(stalePolicyBuf),
      });
      assert.equal(tryLoadVerifiedHostHashesFromRoot(tmpStage, actualAnalyzerSha), null);
    } finally {
      fs.rmSync(tmpOut, { recursive: true, force: true });
      fs.rmSync(tmpStage, { recursive: true, force: true });
    }
  })
);

test(
  'analyzer summary cache, zero-copy RHS, and short-circuit guards preserve zero false negatives across bypasses',
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0216', () => {
    // 1. Same helper called with safe arg ('div') then dangerous arg ('script') must NOT hit stale cache
    const argIsolationCode = `
      function makeTag(t) { return t; }
      const safeTag = makeTag('div');
      document.createElement(safeTag);
      const evilTag = makeTag('script');
      document.createElement(evilTag);
    `;
    const r1 = analyzeEstreeProgram(parseScript(argIsolationCode));
    assert.equal(r1.ok, false, 'dangerous call after safe call to same helper must be blocked');

    // 2. Zero-arg factory helper whose enclosing factory scope var changes from 'div' to 'script' must invalidate cache
    const scopeInvalidationCode = `
      function createFactory() {
        let tag = 'div';
        function getTag() { return tag; }
        function run() {
          const a = getTag();
          document.createElement(a);
          tag = 'script';
          const b = getTag();
          document.createElement(b);
        }
        run();
      }
      createFactory();
    `;
    const r2 = analyzeEstreeProgram(parseScript(scopeInvalidationCode));
    assert.equal(r2.ok, false, 'mutating enclosing factory binding must invalidate zero-arg helper cache');

    // 3. Deferred Promise executor resolve('script') must still be caught with settler sequence guard
    const deferredCode = `
      const p = new Promise((resolve) => { resolve('script'); });
      p.then((t) => { document.createElement(t); });
    `;
    const r3 = analyzeEstreeProgram(parseScript(deferredCode));
    assert.equal(r3.ok, false, 'Promise executor settler propagation must remain active');

    // 4. Getter throw -> catch(e) -> createElement(e) must still be caught with trap sequence guard
    const getterThrowCode = `
      const trap = {
        get evil() { throw 'script'; }
      };
      try {
        const x = trap.evil;
      } catch (e) {
        document.createElement(e);
      }
    `;
    const r4 = analyzeEstreeProgram(parseScript(getterThrowCode));
    assert.equal(r4.ok, false, 'getter throw propagation to catch must remain active');

    // 5. Void-return function executing a dangerous side-effect sink must still be blocked
    const voidSideEffectCode = `
      function render(el, payload) {
        el.innerHTML = payload;
      }
      render(document.body, '<b>x</b>');
    `;
    const r5 = analyzeEstreeProgram(parseScript(voidSideEffectCode));
    assert.equal(r5.ok, false, 'void function side-effect sink must remain blocked');

    // 6. Cross-module graph export mutation + consumer cache invalidation
    const files = new Map([
      ['tag.js', "let v = 'div'; exports.get = () => v; exports.flip = () => { v = 'script'; };"],
      ['index.js', "const m = require('./tag.js'); document.createElement(m.get()); m.flip(); document.createElement(m.get());"],
    ]);
    const r6 = analyzeModuleGraph(files, 'index.js', { acorn });
    assert.equal(r6.ok, false, 'cross-module closure mutation must invalidate cached helper return');
  })
);

test(
  'coercion-method objects fail closed past depth 8, computed empty getter avoids read-only mutation crash, and .bind sinks stay blocked',
  veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0217', () => {
    // 1. Object WITH custom toString()/Symbol.toPrimitive() passing through deep wrapper calls (> depth 8)
    //    must still fail closed when used as a computed property sink on a privileged object.
    const deepCoerceCode = `
      function w1(x) { return w2(x); }
      function w2(x) { return w3(x); }
      function w3(x) { return w4(x); }
      function w4(x) { return w5(x); }
      function w5(x) { return w6(x); }
      function w6(x) { return w7(x); }
      function w7(x) { return w8(x); }
      function w8(x) { return w9(x); }
      function w9(x) { return x; }
      const evilKey = w1({ toString() { return 'innerHTML'; } });
      document.body[evilKey] = '<b>x</b>';
    `;
    const rCoerce = analyzeEstreeProgram(parseScript(deepCoerceCode));
    assert.equal(rCoerce.ok, false, 'deep custom toString() object reaching DOM computed property must be blocked');

    // 2. Dynamic computed getter whose function body returns nothing (triggers EMPTY_REC_READONLY)
    //    must not throw TypeError on read-only singleton mutation and must still fail closed on sink access.
    const emptyDynGetterCode = `
      function build(dynKey) {
        const obj = {
          get [dynKey]() {}
        };
        return obj;
      }
      const x = build(Math.random() > 0.5 ? 'a' : 'b');
      document.body[x.a] = '1';
    `;
    const rGetter = analyzeEstreeProgram(parseScript(emptyDynGetterCode));
    assert.equal(rGetter.ok, false, 'empty dynamic computed getter must fail closed without crashing on EMPTY_REC_READONLY');

    // 3. Genuine .bind() sink forwarding must stay blocked after lazy expandMetaOpArgs guard
    const boundSinkCode = `
      const makeScript = document.createElement.bind(document, 'script');
      makeScript();
    `;
    const rBind = analyzeEstreeProgram(parseScript(boundSinkCode));
    assert.equal(rBind.ok, false, 'bound createElement(script) sink must remain blocked');
  })
);
