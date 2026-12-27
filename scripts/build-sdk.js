'use strict';

/**
 * Deterministic Standalone `@extenra/sdk` Dist Builder & Sync Verifier (v6.0.0 — AddonManifest.v4 only).
 *
 * Syncs self-contained, zero-dependency CJS modules and the `AddonManifest.v4` schema into
 * `packages/sdk/dist/` so `@extenra/sdk` works cleanly when installed via `npm pack` / npm registry
 * without the parent monorepo `src/` tree or `node_modules/`:
 *   - `acorn.cjs`
 *   - `domain-enums.cjs`
 *   - `kernel-bundle.cjs`
 *   - `secrets-policy.cjs`
 *   - `diagnostic-normalizer.cjs`
 *   - `port-allocation-policy.cjs`
 *   - `manifest-validator.cjs`
 *   - `renderer-bundle-snapshot.cjs`
 *   - `plugin-module-emitter.cjs`
 *   - `schemas/addon-manifest.v4.schema.json`
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { buildRendererKernelBundleSource, scanPublicHygiene } = require('./build-runtime');

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (statErr) {
    if (!statErr || (statErr.code !== 'ENOENT' && statErr.code !== 'ENOTDIR')) throw statErr;
    return null;
  }
}

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_SDK_DIST_DIR = path.join(REPO_ROOT, 'packages', 'sdk', 'dist');

function toLf(text) {
  return String(text || '').replace(/\r\n/g, '\n');
}

function readLf(absPath) {
  return toLf(fs.readFileSync(absPath, 'utf8'));
}

function writeFileLf(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, toLf(content), 'utf8');
}

function buildSelfContainedCjsBundle(entryId, moduleDefs, banner, { allowedNodeBuiltins = [] } = {}) {
  const entries = moduleDefs.map((def) => {
    if (typeof def.aliasTarget === 'string') {
      return `  ${JSON.stringify(def.id)}: function(module, exports, require) {\n    module.exports = require(${JSON.stringify(def.aliasTarget)});\n  }`;
    }
    if (typeof def.inlineSource === 'string') {
      return `  ${JSON.stringify(def.id)}: function(module) {\n${def.inlineSource}\n  }`;
    }
    if (def.json) {
      const parsed = JSON.parse(readLf(def.abs));
      return `  ${JSON.stringify(def.id)}: function(module) {\n    module.exports = ${JSON.stringify(parsed)};\n  }`;
    }
    return `  ${JSON.stringify(def.id)}: function(module, exports, require) {\n${readLf(def.abs)}\n  }`;
  });
  const needsHostReq = allowedNodeBuiltins.length > 0 || moduleDefs.some((def) => typeof def.inlineSource === 'string');
  const builtinWhitelistLine = needsHostReq
    ? `  const __hostReq = require;\n${allowedNodeBuiltins.length > 0 ? `  const __allowedBuiltins = new Set(${JSON.stringify(allowedNodeBuiltins)});\n` : ''}`
    : '';
  const builtinBranchLine =
    allowedNodeBuiltins.length > 0
      ? `    if (__allowedBuiltins.has(id)) return __hostReq(id);\n`
      : '';
  return `'use strict';
// ${banner}
(function() {
${builtinWhitelistLine}  const __mods = {
${entries.join(',\n')}
  };
  const __cache = Object.create(null);
  function __req(id) {
${builtinBranchLine}    const key = id.endsWith('.js') || id.endsWith('.json') || id.endsWith('.cjs') ? id : id + '.js';
    if (__cache[key]) return __cache[key].exports;
    const fn = __mods[key];
    if (!fn) throw new Error('ERR_SDK_DIST_MISSING_MOD:' + key);
    const mod = { exports: {} };
    __cache[key] = mod;
    fn(mod, mod.exports, __req);
    return mod.exports;
  }
  module.exports = __req(${JSON.stringify(entryId)});
})();
`;
}

/**
 * Generates the deterministic file map (`relPath -> utf8 LF content`) for `packages/sdk/dist/`.
 *
 * @returns {Record<string, string>}
 */
function buildSdkDistFileMap() {
  const coreDir = path.join(REPO_ROOT, 'src', 'core');
  const adaptersDir = path.join(REPO_ROOT, 'src', 'adapters');
  const sharedDir = path.join(REPO_ROOT, 'src', 'runtime', 'shared');
  const schemasDir = path.join(REPO_ROOT, 'schemas');

  const domainEnumsBundle = buildSelfContainedCjsBundle(
    './domain-enums.js',
    [{ id: './domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') }],
    'Auto-generated @extenra/sdk standalone domain-enums bundle (zero external dependencies).'
  );

  const secretsPolicyBundle = buildSelfContainedCjsBundle(
    './secrets-policy.js',
    [
      { id: './domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
      { id: './secrets-policy.js', abs: path.join(coreDir, 'secrets-policy.js') },
    ],
    'Auto-generated @extenra/sdk standalone secrets-policy bundle (zero external dependencies).'
  );

  const diagnosticNormalizerBundle = buildSelfContainedCjsBundle(
    './diagnostic-normalizer.js',
    [
      { id: './domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
      { id: './diagnostic-code-allowlist.js', abs: path.join(coreDir, 'diagnostic-code-allowlist.js') },
      { id: './diagnostic-normalizer.js', abs: path.join(coreDir, 'diagnostic-normalizer.js') },
    ],
    'Auto-generated @extenra/sdk standalone diagnostic-normalizer bundle (zero external dependencies).'
  );

  const portPolicyBundle = buildSelfContainedCjsBundle(
    './port-allocation-policy.js',
    [
      { id: './domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
      { id: './net-policy.js', abs: path.join(coreDir, 'net-policy.js') },
      { id: './port-allocation-policy.js', abs: path.join(coreDir, 'port-allocation-policy.js') },
    ],
    'Auto-generated @extenra/sdk standalone port-allocation-policy bundle (zero external dependencies).'
  );

  const manifestValidatorBundle = buildSelfContainedCjsBundle(
    './manifest-validator.js',
    [
      { id: '../../schemas/addon-manifest.v4.schema.json', abs: path.join(schemasDir, 'addon-manifest.v4.schema.json'), json: true },
      { id: './domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
      { id: './json-schema-validator.js', abs: path.join(coreDir, 'json-schema-validator.js') },
      { id: './fs-port.js', abs: path.join(coreDir, 'fs-port.js') },
      { id: './manifest-normalizer.js', abs: path.join(coreDir, 'manifest-normalizer.js') },
      { id: './trust-policy-port.js', abs: path.join(coreDir, 'trust-policy-port.js') },
      { id: './net-policy.js', abs: path.join(coreDir, 'net-policy.js') },
      { id: './service-bus-policy.js', abs: path.join(coreDir, 'service-bus-policy.js') },
      { id: './secrets-policy.js', abs: path.join(coreDir, 'secrets-policy.js') },
      { id: './manifest-validator.js', abs: path.join(coreDir, 'manifest-validator.js') },
    ],
    'Auto-generated @extenra/sdk standalone manifest-validator bundle (zero external dependencies).'
  );

  const rendererBundleSnapshotBundle = buildSelfContainedCjsBundle(
    './renderer-bundle-snapshot.js',
    [
      { id: '../core/domain-enums.js', abs: path.join(coreDir, 'domain-enums.js') },
      { id: '../../core/domain-enums.js', aliasTarget: '../core/domain-enums.js' },
      { id: '../../adapters/fs-safety.js', abs: path.join(adaptersDir, 'fs-safety.js') },
      { id: './safe-json.js', abs: path.join(sharedDir, 'safe-json.js') },
      { id: './renderer-bundle-snapshot.js', abs: path.join(sharedDir, 'renderer-bundle-snapshot.js') },
    ],
    'Auto-generated @extenra/sdk standalone renderer-bundle-snapshot bundle (Node builtins only).',
    { allowedNodeBuiltins: ['node:fs', 'node:path', 'node:crypto'] }
  );

  const pluginModuleEmitterBundle = buildSelfContainedCjsBundle(
    './plugin-module-emitter.js',
    [
      { id: './safe-json.js', abs: path.join(sharedDir, 'safe-json.js') },
      { id: '../../../packages/sdk/dist/acorn.cjs', inlineSource: "    module.exports = __hostReq('./acorn.cjs');" },
      { id: './plugin-module-emitter.js', abs: path.join(sharedDir, 'plugin-module-emitter.js') },
    ],
    'Auto-generated @extenra/sdk standalone plugin-module-emitter bundle (Acorn parser via sibling ./acorn.cjs, zero Node builtins).'
  );

  const testHarnessBrowserBundle = `'use strict';
// Auto-generated @extenra/sdk browser TestHarnessV1 UMD/CJS+global bundle (zero Node dependencies).
(function(globalObj) {
  const __mod = { exports: {} };
  (function(module, exports) {
${readLf(path.join(REPO_ROOT, 'packages', 'sdk', 'src', 'test-harness-browser.js'))}
  })(__mod, __mod.exports);
  const __frozen = Object.freeze(__mod.exports);
  if (typeof module !== 'undefined' && module && module.exports) {
    module.exports = __frozen;
  }
  if (globalObj && typeof globalObj === 'object') {
    globalObj.ExtenraTestHarness = __frozen;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
`;

  const acornDistPath = require.resolve('acorn');
  const acornPkgDir = path.resolve(path.dirname(acornDistPath), '..');
  const acornPkg = JSON.parse(readLf(path.join(acornPkgDir, 'package.json')));
  let acornMaintainers = 'Acorn contributors';
  if (Array.isArray(acornPkg.maintainers)) {
    acornMaintainers = acornPkg.maintainers.map((m) => (m && m.name ? m.name : '')).filter(Boolean).join(', ');
  }
  const acornLicensePath = path.join(acornPkgDir, 'LICENSE');
  const acornLicenseLines = readLf(acornLicensePath)
    .trimEnd()
    .split('\n')
    .map((line) => (line ? ` * ${line}` : ' *'))
    .join('\n');
  const acornBanner = [
    '/*',
    ` * Bundled Acorn parser v${acornPkg.version || '8.19.0'} (MIT License)`,
    ` * Homepage: ${acornPkg.homepage || 'https://github.com/acornjs/acorn'}`,
    ` * Maintainers / Authors: ${acornMaintainers} and upstream contributors (https://github.com/acornjs/acorn/blob/master/acorn/AUTHORS)`,
    ' *',
    acornLicenseLines,
    ' */',
    '',
  ].join('\n');

  return {
    'acorn.cjs': acornBanner + readLf(acornDistPath),
    'domain-enums.cjs': domainEnumsBundle,
    'kernel-bundle.cjs': toLf(buildRendererKernelBundleSource({ includeHostSettingsUi: false })),
    'secrets-policy.cjs': secretsPolicyBundle,
    'diagnostic-normalizer.cjs': diagnosticNormalizerBundle,
    'port-allocation-policy.cjs': portPolicyBundle,
    'manifest-validator.cjs': manifestValidatorBundle,
    'renderer-bundle-snapshot.cjs': rendererBundleSnapshotBundle,
    'plugin-module-emitter.cjs': pluginModuleEmitterBundle,
    'test-harness-browser.js': testHarnessBrowserBundle,
    'schemas/addon-manifest.v4.schema.json': readLf(path.join(schemasDir, 'addon-manifest.v4.schema.json')),
  };
}

function listFilesRecursive(dir, relPrefix = '') {
  const rootStat = lstatOrNull(dir);
  if (!rootStat) return [];
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    return [relPrefix || '<root-symlink>'];
  }
  const out = [];
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
  for (let i = 0; i < entries.length; i += 1) {
    const ent = entries[i];
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
    const full = path.join(dir, ent.name);
    if (ent.isSymbolicLink()) {
      out.push(`${rel} (symlink)`);
    } else if (ent.isDirectory()) {
      out.push(...listFilesRecursive(full, rel));
    } else if (ent.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

/**
 * Writes the deterministic standalone SDK dist tree to `targetDir`.
 *
 * @param {string} [targetDir=DEFAULT_SDK_DIST_DIR]
 * @returns {{ ok: boolean, targetDir: string, files: string[] }}
 */
function buildSdkDist(targetDir = DEFAULT_SDK_DIST_DIR) {
  const fileMap = buildSdkDistFileMap();
  const hygieneViolations = [];
  for (const [rel, content] of Object.entries(fileMap)) {
    hygieneViolations.push(...scanPublicHygiene(content, rel));
  }
  if (hygieneViolations.length > 0) {
    throw new Error(`SDK_DIST_PUBLIC_HYGIENE_VIOLATIONS:${JSON.stringify(hygieneViolations)}`);
  }
  const resolvedTargetDir = path.resolve(targetDir);
  const parentDir = path.dirname(resolvedTargetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const suffix = `${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  const siblingStageDir = path.join(parentDir, `.sdk-dist-stage-${suffix}`);
  const backupDir = path.join(parentDir, `.sdk-dist-bak-${suffix}`);
  const files = Object.keys(fileMap).sort((a, b) => (a < b ? -1 : 1));
  const assertSafeSdkTargetDir = (st) => {
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new Error('ERR_SDK_DIST_UNSAFE_TARGET');
    }
  };
  let backedUp = false;
  try {
    fs.mkdirSync(siblingStageDir, { recursive: true });
    for (let i = 0; i < files.length; i += 1) {
      const rel = files[i];
      writeFileLf(path.join(siblingStageDir, ...rel.split('/')), fileMap[rel]);
    }
    const existingStat = lstatOrNull(resolvedTargetDir);
    if (existingStat) {
      assertSafeSdkTargetDir(existingStat);
      fs.renameSync(resolvedTargetDir, backupDir);
      backedUp = true;
    }
    fs.renameSync(siblingStageDir, resolvedTargetDir);
  } catch (swapErr) {
    if (backedUp && !lstatOrNull(resolvedTargetDir) && lstatOrNull(backupDir)) {
      try {
        fs.renameSync(backupDir, resolvedTargetDir);
      } catch (rbErr) {
        process.stderr.write(`[build-sdk] rollback warning: ${rbErr.message || String(rbErr)}\n`);
      }
    }
    try {
      fs.rmSync(siblingStageDir, { recursive: true, force: true });
    } catch (cleanStageErr) {
      if (cleanStageErr && cleanStageErr.code !== 'ENOENT') {
        process.stderr.write(`[build-sdk] stage cleanup warning: ${cleanStageErr.message || String(cleanStageErr)}\n`);
      }
    }
    throw swapErr;
  }
  if (backedUp) {
    try {
      fs.rmSync(backupDir, { recursive: true, force: true });
    } catch (rmBakErr) {
      if (rmBakErr && rmBakErr.code !== 'ENOENT') {
        process.stderr.write(`[build-sdk] backup cleanup warning: ${rmBakErr.message || String(rmBakErr)}\n`);
      }
    }
  }
  return { ok: true, targetDir, files };
}

/**
 * Verifies that `targetDir` matches the freshly generated deterministic SDK dist tree byte-for-byte.
 *
 * @param {string} [targetDir=DEFAULT_SDK_DIST_DIR]
 * @returns {{ ok: boolean, mismatches: string[], missing: string[], extra: string[], hygieneViolations: Array<{ label: string, line: number, match: string }> }}
 */
function checkSdkDist(targetDir = DEFAULT_SDK_DIST_DIR) {
  const expectedMap = buildSdkDistFileMap();
  const expectedFiles = Object.keys(expectedMap).sort((a, b) => (a < b ? -1 : 1));
  const actualFiles = listFilesRecursive(targetDir);
  const expectedSet = new Set(expectedFiles);
  const missing = [];
  const mismatches = [];
  const hygieneViolations = [];
  const extra = actualFiles.filter((rel) => !expectedSet.has(rel));

  for (let i = 0; i < expectedFiles.length; i += 1) {
    const rel = expectedFiles[i];
    hygieneViolations.push(...scanPublicHygiene(expectedMap[rel], rel));
    const abs = path.join(targetDir, ...rel.split('/'));
    const st = lstatOrNull(abs);
    if (!st || st.isSymbolicLink() || !st.isFile()) {
      missing.push(rel);
      continue;
    }
    const actual = readLf(abs);
    if (actual !== expectedMap[rel]) {
      mismatches.push(rel);
    }
  }
  return {
    ok: missing.length === 0 && mismatches.length === 0 && extra.length === 0 && hygieneViolations.length === 0,
    mismatches,
    missing,
    extra,
    hygieneViolations,
  };
}

if (require.main === module) {
  const cliArgs = process.argv.slice(2);
  let isCheck = false;
  for (const arg of cliArgs) {
    if (arg === '--check') isCheck = true;
    else throw new Error(`ERR_UNKNOWN_CLI_FLAG:${arg}`);
  }
  if (isCheck) {
    const res = checkSdkDist();
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
    if (!res.ok) process.exitCode = 1;
  } else {
    const res = buildSdkDist();
    process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  }
}

module.exports = {
  DEFAULT_SDK_DIST_DIR,
  buildSdkDistFileMap,
  buildSdkDist,
  checkSdkDist,
};
