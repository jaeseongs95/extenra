'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const acorn = require('../../packages/sdk/dist/acorn.cjs');
const policy = require('../../packages/sdk/src/analyzer-policy');
const { analyzeEstreeProgram, analyzeModuleGraph } = require('../../packages/sdk/src/js-sink-analyzer');
const { runSdkCli } = require('../../packages/sdk/bin/ag-addon');
const { verifyAddonRendererAst } = require('../../scripts/build-remote');
const { scanPublicHygiene } = require('../../scripts/build-runtime');

function veridgerKind() {}
function veridgerCase(id, fn) { return typeof id === 'function' ? id : fn; }
veridgerKind('SEC');

function analyzeCode(code) {
  const ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script', locations: true });
  return analyzeEstreeProgram(ast);
}

test('AnalyzerPolicyV1 SSOT matches bundled runtime copy and CLI / build-remote outputs', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0198', () => {
  assert.equal(policy.POLICY_VERSION, 1);
  assert.equal(policy.POLICY_REVISION, '1.0');
  assert.ok(Array.isArray(policy.SAFE_EXPORT_MIME_TYPES));
  assert.equal(policy.SAFE_EXPORT_MIME_TYPES.includes('application/octet-stream'), false);

  const runtimePolicyPath = path.resolve(__dirname, '..', '..', 'dist', 'runtime', 'packages', 'sdk', 'src', 'analyzer-policy.js');
  assert.equal(fs.existsSync(runtimePolicyPath), true, 'dist/runtime must ship analyzer-policy.js beside js-sink-analyzer.js');
  const runtimePolicy = require(runtimePolicyPath);
  assert.equal(runtimePolicy.POLICY_VERSION, policy.POLICY_VERSION);
  assert.equal(runtimePolicy.POLICY_REVISION, policy.POLICY_REVISION);

  const domainEnums = require('../../src/core/domain-enums');
  assert.equal(Object.getPrototypeOf(domainEnums.SAFE_EXPORT_MIME_TYPES), null);
  assert.equal(Object.isFrozen(domainEnums.SAFE_EXPORT_MIME_TYPES), true);
  assert.deepStrictEqual(policy.SAFE_EXPORT_MIME_TYPES, Object.values(domainEnums.SAFE_EXPORT_MIME_TYPES));
  const browserIoSrc = fs.readFileSync(path.resolve(__dirname, '..', '..', 'src', 'runtime', 'renderer', 'browser-io.js'), 'utf8');
  assert.match(browserIoSrc, /SAFE_EXPORT_MIME_TYPES/);
  assert.match(browserIoSrc, /makeFrozenLookupMap\(SAFE_EXPORT_MIME_TYPES\)/);
  assert.equal(browserIoSrc.includes("'application/json'"), false, 'browser-io.js must consume SAFE_EXPORT_MIME_TYPES SSOT');

  const badCode = `eval('1 + 1');`;
  const buildRemoteRes = verifyAddonRendererAst(badCode, 'sample-addon');
  assert.equal(buildRemoteRes.ok, false);
  assert.equal(buildRemoteRes.policyVersion, policy.POLICY_VERSION);
  assert.equal(buildRemoteRes.policyRevision, policy.POLICY_REVISION);
  assert.ok(Array.isArray(buildRemoteRes.diagnostics) && buildRemoteRes.diagnostics.length >= 1);
  assert.equal(buildRemoteRes.diagnostics[0].ruleId, 'EXA-EVAL-001');
  assert.equal(buildRemoteRes.diagnostics[0].line, 1);
}));

test('AnalyzerPolicyV1 positive corpus allows safe patterns including numeric string indexing and allowlisted Blob MIME', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0199', () => {
  const safeCases = [
    ['map-and-set', `const m = new Map(); m.set('k', 'v'); const s = new Set(['a']); console.log(m.get('k'), s.has('a'));`],
    ['numeric-loop-string-index', `function f(text) { let out = ''; let i = 0; while (i < text.length) { out += text[i]; i += 1; let j = i + 1; if (j > 3) i = j + 2; } return out; }`],
    ['safe-csv-blob-download', `function dl(a) { const u = URL.createObjectURL(new Blob(['a,b'], { type: 'text/csv;charset=utf-8' })); a.href = u; }`],
    ['safe-md-blob-download', `function dl(a) { const u = URL.createObjectURL(new Blob(['# hi'], { type: 'text/markdown' })); a.href = u; }`],
    ['safe-yaml-blob-download', `function dl(a) { const u = URL.createObjectURL(new Blob(['a: 1'], { type: 'application/yaml' })); a.href = u; }`],
    ['safe-assign-https-href', `const a = {}; Object.assign(a, { href: 'https://example.com' });`],
    ['safe-defprop-https-href', `const a = {}; Object.defineProperty(a, 'href', { enumerable: true, get() { return 'https://example.com'; } });`],
    ['nullable-non-privileged-lookup', `function lookup(doc, originalName = null, name = 'srv') { const key = originalName || name; return Object.hasOwn(doc, key) ? doc[key] : null; }`],
    ['dynamic-string-non-privileged-lookup', `function readKey(map, raw) { const k = String(raw).trim(); return map[k]; }`],
  ];
  for (const [label, code] of safeCases) {
    const res = analyzeCode(code);
    assert.equal(res.ok, true, `${label} should pass: ${JSON.stringify(res.violations)}`);
    assert.equal(res.policyVersion, 1);
    assert.deepEqual(res.diagnostics, []);
  }
}));

test('AnalyzerPolicyV1 negative corpus blocks sinks, MIME bypass variants, proto mutations, and key-cap truncation', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0200', () => {
  const blockedCases = [
    ['eval', `eval('1');`, 'EXA-EVAL-001'],
    ['dynamic-import', `import('./x.js');`, 'EXA-EVAL-001'],
    ['string-timer', `setTimeout('alert(1)', 0);`, 'EXA-EVAL-001'],
    ['dangerous-uri', `location.href = 'javascript:alert(1)';`, 'EXA-URI-001'],
    ['blob-suffix-injection', `const u = URL.createObjectURL(new Blob(['x'], { type: 'text/plain;text/html' })); a.href = u;`, 'EXA-BLOB-001'],
    ['blob-octet-stream', `const u = URL.createObjectURL(new Blob(['x'], { type: 'application/octet-stream' })); a.href = u;`, 'EXA-BLOB-001'],
    ['blob-nul-byte', `const u = URL.createObjectURL(new Blob(['x'], { type: 'text/plain\\x00' })); a.href = u;`, 'EXA-BLOB-001'],
    ['blob-unlisted-audio', `const u = URL.createObjectURL(new Blob(['x'], { type: 'audio/x-evil' })); a.href = u;`, 'EXA-BLOB-001'],
    ['proto-defineProperty-concat', `const o = {}; Object.defineProperty(o, '__pro' + 'to__', { value: { poll: 1 } });`, 'EXA-EVAL-001'],
    ['proto-defineProperties-noninline', `const o = Object.create(null); const d = { evil: { value: 'ev' + 'al' } }; Object.defineProperties(o, d); window[o.evil]('1');`, 'EXA-'],
    ['proto-defineProperties-dyn-key', `const o = Object.create(null); const k = '__pro' + 'to__'; const d = { [k]: { value: { poll: 1 } } }; Object.defineProperties(o, d);`, 'EXA-'],
    ['numeric-plus-unresolved-string', `function f(x) { let i = 0; while (i < 10) { i = i + x; } return document[i]; }`, 'EXA-DYN-CALL-001'],
    ['win-blob-polluted', `function dl(win, a, text) { const B = win?.Blob || Blob; const u = URL.createObjectURL(new B([text], { type: 'application/json' })); a.href = u; }`, 'EXA-BLOB-001'],
    ['win-blob-direct-new', `function dl(win, a, text) { const u = URL.createObjectURL(new (win?.Blob)([text], { type: 'application/json' })); a.href = u; }`, 'EXA-BLOB-001'],
    ['local-reassigned-blob-fn', `function dl(a, cond) { let Blob = globalThis.Blob; if (cond) Blob = function Fake() {}; const u = URL.createObjectURL(new Blob(['x'], { type: 'text/plain' })); a.href = u; }`, 'EXA-BLOB-001'],
    ['local-shadowed-blob-fn', `function dl(a) { const Blob = function FakeBlob() {}; const u = URL.createObjectURL(new Blob(['x'], { type: 'text/plain' })); a.href = u; }`, 'EXA-BLOB-001'],
    ['local-shadowed-blob-let', `function dl(a) { let Blob; const u = URL.createObjectURL(new Blob(['x'], { type: 'text/plain' })); a.href = u; }`, 'EXA-BLOB-001'],
    ['strict-numeric-bool-array-index', `function f(cond) { const idx = cond ? true : 0; const arr = ['safe', 'eval']; return window[arr[idx]]('1'); }`, 'EXA-EVAL-001'],
    ['strict-numeric-bool-plus-index', `function f(cond) { const idx = (cond ? true : 0) + 0; const arr = ['safe', 'eval']; return window[arr[idx]]('1'); }`, 'EXA-EVAL-001'],
    ['key-cap-49-proto-href', (() => {
      const pairs = [];
      for (let i = 0; i < 52; i += 1) pairs.push(`k${i}: ${i}`);
      pairs.push(`href: 'javascript:alert(1)'`);
      return `const o = { ${pairs.join(', ')} }; Object.assign({}, o);`;
    })(), 'EXA-URI-001'],
  ];
  for (const [label, code, expectedRulePrefix] of blockedCases) {
    const res = analyzeCode(code);
    assert.equal(res.ok, false, `${label} must be blocked`);
    assert.ok(Array.isArray(res.diagnostics) && res.diagnostics.length >= 1, `${label} must return diagnostics`);
    assert.ok(
      res.diagnostics.some((d) => d.ruleId.startsWith(expectedRulePrefix)),
      `${label} expected rule prefix ${expectedRulePrefix}, got ${JSON.stringify(res.diagnostics.map((d) => d.ruleId))}`
    );
  }
}));

test('AnalyzerPolicyV1 maps wrapper + shebang line offsets accurately and deduplicates by (ruleId, file, line, column)', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0201', () => {
  const files = {
    'index.js': '#!/usr/bin/env node\nconst ok = 1;\neval("a");\neval("b");\n',
  };
  const res = analyzeModuleGraph(files, 'index.js', { acorn });
  assert.equal(res.ok, false);
  const evalDiags = res.diagnostics.filter((d) => d.ruleId === 'EXA-EVAL-001' && d.file === 'index.js');
  assert.equal(evalDiags.length, 2, `expected 2 distinct line diagnostics, got ${JSON.stringify(res.diagnostics)}`);
  assert.equal(evalDiags[0].line, 3);
  assert.equal(evalDiags[1].line, 4);

  const noShebangRes = analyzeModuleGraph({ 'index.js': 'const x = 1;\neval("a");\n' }, 'index.js', { acorn });
  const diag = noShebangRes.diagnostics.find((d) => d.ruleId === 'EXA-EVAL-001');
  assert.ok(diag);
  assert.equal(diag.line, 2);
  assert.equal(diag.column, 0);
}));

test('AnalyzerPolicyV1 diagnostics, rule catalog, and CLI --policy / --format text satisfy public hygiene', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-SEC-0202', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'extenra-policy-cli-'));
  try {
    const initRes = runSdkCli(['init', tmpDir, 'policy-demo']);
    assert.equal(initRes.ok, true);

    const unsupported = runSdkCli(['check', '--policy', '99', tmpDir]);
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.reason, 'ERR_SDK_UNSUPPORTED_POLICY_VERSION');

    const badFormat = runSdkCli(['check', '--format', 'yaml', tmpDir]);
    assert.equal(badFormat.ok, false);
    assert.equal(badFormat.reason, 'ERR_INVALID_CLI_OPTION');

    const okJson = runSdkCli(['check', '--policy', '1', '--format', 'json', tmpDir]);
    assert.equal(okJson.ok, true);
    assert.equal(okJson.policyVersion, 1);
    assert.equal(okJson.policyRevision, '1.0');
    assert.deepEqual(okJson.diagnostics, []);

    const cliBin = path.resolve(__dirname, '..', '..', 'packages', 'sdk', 'bin', 'ag-addon.js');
    const textOut = execFileSync(process.execPath, [cliBin, 'check', '--policy', '1', '--format', 'text', tmpDir], {
      encoding: 'utf8',
    });
    assert.match(textOut, /Extenra Analyzer Policy v1\.0 \(ok=true\)/);

    const revText = policy.formatDiagnosticsText({ ok: false, policyVersion: 1, policyRevision: '1.2', diagnostics: [] });
    assert.match(revText, /Extenra Analyzer Policy v1\.2 \(ok=false\)/);

    const secDiag = policy.classifyViolationMessage('Security check failure during validation');
    assert.notEqual(secDiag.ruleId, 'EXA-URI-001', 'substring "uri" inside "security"/"during" must not trigger EXA-URI-001');

    const badInitRes = spawnSync(
      process.execPath,
      [cliBin, 'init', '--format', 'text', tmpDir],
      { encoding: 'utf8' }
    );
    assert.equal(badInitRes.status !== 0, true);
    assert.equal(JSON.parse(badInitRes.stdout).ok, false, 'init --format text must return JSON error, not text formatter output');

    for (const rule of policy.RULE_CATALOG_LIST) {
      assert.deepEqual(scanPublicHygiene(rule.title, rule.ruleId), []);
      assert.deepEqual(scanPublicHygiene(rule.remediation, rule.ruleId), []);
    }
    const scrubbed = policy.scrubPublicMessage('Internal FoldOverflow and SEC-123 I-0999');
    assert.equal(/FoldOverflow|SEC-123|I-0999/i.test(scrubbed), false);
    assert.deepEqual(scanPublicHygiene(scrubbed, 'scrubbed'), []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}));
