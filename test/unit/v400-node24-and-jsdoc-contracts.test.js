'use strict';

const test = require('node:test');
const { veridgerCase, veridgerKind } = require('@jaeseongs95/veridger-test-adapter/veridger-sdk.js');
const {
  assert,
  fs,
  path,
  acorn,
  MIN_NODE_MAJOR,
  MIN_NODE_RANGE,
  parseNodeMajor,
  checkNodeVersion,
  assertSupportedNodeVersion,
  hostCliMain,
  MIN_SDK_NODE_MAJOR,
  checkSdkNodeVersion,
  runSdkCli,
  sdkEntry,
  REPO_ROOT,
  runInIsolatedNodeChild,
  walkJsFiles,
  parseTopLevelObjectTypeKeySpecs,
  parseTopLevelObjectTypeKeys,
  parseNestedArrayObjectTypeSpecs,
  parseJsDocTags,
  collectFunctionReturnInfo,
  collectExportedTypeNames,
} = require('./v400-node24-and-jsdoc-contracts.helpers');
veridgerKind('UNIT');

test('TC-V400-01: node-version-guard and host/SDK CLIs enforce Node.js >= 24.0.0 fail-fast before downstream requires', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0230', async () => {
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
  const hostProc = runInIsolatedNodeChild(hostChildCode);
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

  // Also test direct bin/addon-host.js execution as require.main === module via isolated child script
  const hostDirectCode =
    `Object.defineProperty(process.versions, 'node', { value: '22.18.0', configurable: true });\n` +
    `process.argv = [process.execPath, ${JSON.stringify(path.join(REPO_ROOT, 'bin', 'addon-host.js'))}, '--help'];\n` +
    `require('node:module')._load(${JSON.stringify(path.join(REPO_ROOT, 'bin', 'addon-host.js'))}, null, true);\n`;
  const hostDirectProc = runInIsolatedNodeChild(hostDirectCode);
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
  const sdkProc = runInIsolatedNodeChild(sdkChildCode);
  assert.equal(sdkProc.status, 1);
  const sdkOut = JSON.parse(sdkProc.stdout);
  assert.equal(sdkOut.res.ok, false);
  assert.equal(sdkOut.res.reason, 'ERR_UNSUPPORTED_NODE_VERSION');
  assert.equal(sdkOut.loaded.some((m) => m.includes('js-fallback-parser')), false);
  assert.equal(sdkOut.loaded.some((m) => m.includes('js-sink-analyzer')), false);
}));

test('TC-V400-03: Node >=24.0.0 metadata, AST JSDoc contracts, port typedefs, and SDK index.d.ts stay 1:1 aligned', veridgerCase('ANTIGRAVITY_NATIVE_ADDON_HOST-TC-UNIT-0231', () => {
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
}));
