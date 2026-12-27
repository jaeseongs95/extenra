'use strict';

/**
 * SOLID #0 Zero-Vendor-Literal CI Gate (v6.0.0).
 *
 * Scans `src/core/`, `src/runtime/`, `src/cli/`, and `src/adapters/remote-web/`
 * (excluding generated files) to ensure ZERO host-vendor-specific literals,
 * vendor URLs, vendor DOM test-ids, or hardcoded Tailwind layout selectors
 * leak into vendor-neutral framework layers.
 */

const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');

const SCAN_REL_DIRS = Object.freeze([
  ['src', 'core'],
  ['src', 'runtime'],
  ['src', 'cli'],
  ['src', 'adapters', 'remote-web'],
  ['packages', 'sdk', 'src'],
  ['packages', 'sdk', 'bin'],
]);

const FORBIDDEN_PATTERNS = [
  { id: 'VENDOR_DOMAIN', re: /antigravity\.google\.com/i },
  { id: 'VENDOR_AUTH_ORIGIN', re: /accounts\.google\.com|oauth2\.googleapis\.com|myaccount\.google\.com/i },
  { id: 'VENDOR_DATA_ATTR', re: /data-agy-no-translate/i },
  { id: 'VENDOR_PORTAL_CHANNEL', re: /wcv:set-portal-overlay-open/i },
  { id: 'VENDOR_TAILWIND_GRID', re: /div\.grid\b/ },
  { id: 'VENDOR_EXE_NAME', re: /Antigravity\.exe/i },
  { id: 'VENDOR_APP_BUNDLE', re: /Antigravity\.app/i },
  { id: 'VENDOR_PROFILE_ID', re: /['"]antigravity-desktop['"]|['"]antigravity-remote-web['"]/ },
  { id: 'VENDOR_MCP_SCOPE', re: /antigravity:mcp-config/i },
];

/**
 * Scans vendor-neutral framework directories to guarantee zero leaked host-vendor literals.
 *
 * @param {string} [rootDir=REPO_ROOT]
 * @returns {{ ok: boolean, checkedFiles: number, violations: Array<{ file: string, line: number, rule: string, snippet: string }> }}
 */
function scanSolidZero(rootDir = REPO_ROOT) {
  const violations = [];
  let checkedFiles = 0;

  function scanSingleFile(full) {
    const rel = path.relative(rootDir, full).replace(/\\/g, '/');
    checkedFiles += 1;
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (let p = 0; p < FORBIDDEN_PATTERNS.length; p += 1) {
        const pat = FORBIDDEN_PATTERNS[p];
        if (pat.re.test(line)) {
          violations.push({
            file: rel,
            line: i + 1,
            rule: pat.id,
            snippet: line.trim().slice(0, 120),
          });
        }
      }
    }
  }

  function walk(dir, { recurse = true } = {}) {
    if (!fs.existsSync(dir)) return;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!recurse || ent.name === 'generated') continue;
        walk(full);
      } else if (ent.isFile() && (ent.name.endsWith('.js') || ent.name.endsWith('.cjs'))) {
        scanSingleFile(full);
      }
    }
  }

  const scanDirs = SCAN_REL_DIRS.map((segs) => path.join(rootDir, ...segs));
  for (const dir of scanDirs) {
    walk(dir);
  }
  walk(path.join(rootDir, 'src', 'adapters'), { recurse: false });

  return {
    ok: violations.length === 0,
    checkedFiles,
    violations,
  };
}

if (require.main === module) {
  const cliArgs = process.argv.slice(2);
  for (let i = 0; i < cliArgs.length; i += 1) {
    throw new Error(`ERR_UNKNOWN_CLI_FLAG:${cliArgs[i]}`);
  }
  const res = scanSolidZero();
  if (!res.ok) {
    process.stderr.write(`SOLID_ZERO_VIOLATIONS (${res.violations.length}):\n`);
    for (const v of res.violations) {
      process.stderr.write(`  - ${v.file}:${v.line} [${v.rule}] ${v.snippet}\n`);
    }
    process.exitCode = 1;
  } else {
    process.stdout.write(JSON.stringify({ ok: true, checkedFiles: res.checkedFiles, violations: 0 }) + '\n');
  }
}

module.exports = {
  FORBIDDEN_PATTERNS,
  scanSolidZero,
};
