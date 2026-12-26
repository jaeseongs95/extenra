'use strict';

/**
 * Extenra Static Analyzer Policy Contract v1 (`AnalyzerPolicyV1`).
 *
 * Single source of truth shared by `packages/sdk/bin/ag-addon.js` and `scripts/build-remote.js`.
 * Zero external dependencies and zero Node built-ins.
 */

const POLICY_VERSION = 1;
const POLICY_REVISION = '1.0';
const SUPPORTED_POLICY_VERSIONS = Object.freeze([POLICY_VERSION]);

const RULE_TIERS = Object.freeze(
  Object.assign(Object.create(null), {
    CONFIRMED_SINK: 'CONFIRMED_SINK',
    DYNAMIC_TARGET: 'DYNAMIC_TARGET',
    ANALYZER_LIMIT: 'ANALYZER_LIMIT',
  })
);

const DIAGNOSTIC_SEVERITY = Object.freeze(
  Object.assign(Object.create(null), {
    ERROR: 'error',
    WARN: 'warn',
  })
);

const SAFE_EXPORT_MIME_TYPES = Object.freeze([
  'application/json',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/yaml',
  'application/x-yaml',
  'text/yaml',
  'application/toml',
]);

const SAFE_NON_EXECUTABLE_MEDIA_MIMES = Object.freeze([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/bmp',
  'image/avif',
  'audio/mpeg',
  'audio/mp4',
  'audio/ogg',
  'audio/wav',
  'audio/webm',
  'audio/flac',
  'audio/aac',
  'video/mp4',
  'video/ogg',
  'video/webm',
  'font/woff',
  'font/woff2',
  'font/ttf',
  'font/otf',
]);

const SAFE_NON_EXECUTABLE_BLOB_MIME_TYPES = Object.freeze([
  ...SAFE_EXPORT_MIME_TYPES,
  ...SAFE_NON_EXECUTABLE_MEDIA_MIMES,
]);

const SAFE_NON_EXECUTABLE_BLOB_MIME_RE =
  /^(?:text\/(?:plain|markdown|csv)|application\/(?:json|yaml|x-yaml|toml)|text\/yaml|image\/(?:png|jpeg|webp|gif|bmp|avif)|audio\/(?:mpeg|mp4|ogg|wav|webm|flac|aac)|video\/(?:mp4|ogg|webm)|font\/(?:woff2?|ttf|otf))(?:\s*;\s*charset=utf-8)?$/i;
const PRINTABLE_ASCII_ONLY_RE = /^[\x20-\x7e]+$/;

function isSafeNonExecutableBlobMime(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || !PRINTABLE_ASCII_ONLY_RE.test(trimmed)) return false;
  return SAFE_NON_EXECUTABLE_BLOB_MIME_RE.test(trimmed);
}

function makeRule(ruleId, tier, title, remediation, securityCritical) {
  return Object.freeze(
    Object.assign(Object.create(null), {
      ruleId,
      tier,
      defaultSeverity: DIAGNOSTIC_SEVERITY.ERROR,
      title,
      remediation,
      securityCritical: Boolean(securityCritical),
    })
  );
}

const RULE_CATALOG_LIST = Object.freeze([
  makeRule(
    'EXA-EVAL-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Dynamic code execution sink',
    'Remove dynamic code execution, string timers, constructor escapes, and dynamic import().',
    true
  ),
  makeRule(
    'EXA-DOM-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Unsafe DOM element or attribute sink',
    'Use declarative h() elements, textContent, and static non-event attribute names.',
    true
  ),
  makeRule(
    'EXA-URI-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Dangerous URI scheme sink',
    'Allow only validated https: or safe relative URLs; reject scriptable schemes.',
    true
  ),
  makeRule(
    'EXA-BLOB-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Unverified or executable Blob/File URL sink',
    'Prefer ctx.files.exportText({ filename, content, mimeType }) with an allowlisted MIME type.',
    true
  ),
  makeRule(
    'EXA-MOD-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Disallowed module or JSON structure',
    'Use static relative CommonJS require() calls and safe JSON keys only.',
    true
  ),
  makeRule(
    'EXA-PARSE-001',
    RULE_TIERS.CONFIRMED_SINK,
    'Source parse or encoding error',
    'Ensure all bundled JavaScript and JSON modules are valid UTF-8 and standard ECMAScript.',
    true
  ),
  makeRule(
    'EXA-DYN-DOM-001',
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic DOM sink target',
    'Pass static string literals to element creation, attribute, and handler APIs.',
    false
  ),
  makeRule(
    'EXA-DYN-URI-001',
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic URI target',
    'Validate and normalize URL values through a static helper before assigning URI properties.',
    false
  ),
  makeRule(
    'EXA-DYN-CALL-001',
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic privileged call or property access',
    'Replace dynamic bracket dispatch with a Map/Set lookup or an explicit allowlisted switch.',
    false
  ),
  makeRule(
    'EXA-LIMIT-FOLD-001',
    RULE_TIERS.ANALYZER_LIMIT,
    'Static analysis limit reached on expression',
    'Simplify the expression using Map/Set, Object.hasOwn lookup helpers, or smaller literal sets.',
    false
  ),
  makeRule(
    'EXA-LIMIT-CALL-001',
    RULE_TIERS.ANALYZER_LIMIT,
    'Static analysis limit reached on call target',
    'Invoke functions directly or dispatch through an explicit allowlisted Map or switch.',
    false
  ),
  makeRule(
    'EXA-LIMIT-BUDGET-001',
    RULE_TIERS.ANALYZER_LIMIT,
    'Bundle static analysis budget exceeded',
    'Reduce circular shared state or split large generated data into static JSON modules.',
    false
  ),
  makeRule(
    'EXA-POLICY-001',
    RULE_TIERS.ANALYZER_LIMIT,
    'Policy violation',
    'Review the reported location and use static declarative host APIs.',
    false
  ),
]);

const RULE_CATALOG = Object.freeze(
  RULE_CATALOG_LIST.reduce((acc, entry) => {
    acc[entry.ruleId] = entry;
    return acc;
  }, Object.create(null))
);

const INTERNAL_TOKEN_SCRUB_RE =
  /\b(?:FoldOverflow|CallableOverflow|NonExactString|HasUnresolvedValue|DangerousBlobUrl|ExecutableBlob|SEC-\d+|I-\d{3,}|S-\d{3,}|T-\d{3,}|Wave\s*\d+)\b/gi;

function scrubPublicMessage(raw) {
  return String(raw || '').replace(INTERNAL_TOKEN_SCRUB_RE, 'restricted').trim();
}

function classifyRuleId(msg) {
  const lower = String(msg || '').toLowerCase();
  if (lower.includes('budget exceeded')) return 'EXA-LIMIT-BUDGET-001';
  if (lower.includes('syntax error') || lower.includes('err_bundle_syntax_invalid') || lower.includes('parse_error') || lower.includes('invalid-utf8')) {
    return 'EXA-PARSE-001';
  }
  if (lower.includes('blob url') || lower.includes('executable blob')) return 'EXA-BLOB-001';
  if (lower.includes('require') || lower.includes('unsafe_json_proto_key') || lower.includes('module_not_found') || lower.includes('module-level arguments')) {
    return 'EXA-MOD-001';
  }
  if (lower.includes('truncated callable') || lower.includes('truncated constructor') || lower.includes('callable target')) {
    return 'EXA-LIMIT-CALL-001';
  }
  if (lower.includes('truncated ')) return 'EXA-LIMIT-FOLD-001';
  if (/\buri\b/.test(lower) || /\bscheme\b/.test(lower)) {
    return lower.includes('dynamic') || lower.includes('unresolved') ? 'EXA-DYN-URI-001' : 'EXA-URI-001';
  }
  if (lower.includes('eval') || lower.includes('timer') || lower.includes('dynamic import') || lower.includes('dynamic code') || lower.includes('constructor sink')) {
    return 'EXA-EVAL-001';
  }
  if (lower.includes('dynamic dom') || lower.includes('dynamic attribute') || lower.includes('unresolved dom')) {
    return 'EXA-DYN-DOM-001';
  }
  if (lower.includes('dom ') || lower.includes('attribute sink') || lower.includes('execcommand') || lower.includes('srcdoc')) {
    return 'EXA-DOM-001';
  }
  if (lower.includes('dynamic ') || lower.includes('unresolved ') || lower.includes('computed property') || lower.includes('destructuring') || lower.includes('descriptor') || lower.includes('object.assign')) {
    return 'EXA-DYN-CALL-001';
  }
  return 'EXA-POLICY-001';
}

const LEADING_MODULE_TAG_RE = /^\[([^\]]+)\]\s*(.*)$/;

function classifyViolationMessage(rawMsg, fallbackFile = null) {
  const text = String(rawMsg || '');
  const m = LEADING_MODULE_TAG_RE.exec(text);
  const file = m ? m[1] : fallbackFile || null;
  const body = m ? m[2] : text;
  const ruleId = classifyRuleId(body);
  const rule = RULE_CATALOG[ruleId] || RULE_CATALOG['EXA-POLICY-001'];
  return Object.freeze({
    ruleId: rule.ruleId,
    tier: rule.tier,
    severity: rule.defaultSeverity,
    file,
    line: null,
    column: null,
    message: scrubPublicMessage(body),
    remediation: rule.remediation,
  });
}

function buildDiagnosticsFromEntries(rawViolations, locEntries = null) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(locEntries) && locEntries.length > 0) {
    for (let i = 0; i < locEntries.length; i += 1) {
      const entry = locEntries[i];
      if (!entry || typeof entry.rawMessage !== 'string') continue;
      const base = classifyViolationMessage(entry.rawMessage, entry.file || null);
      const line = typeof entry.line === 'number' && entry.line >= 1 ? entry.line : null;
      const column = typeof entry.column === 'number' && entry.column >= 0 ? entry.column : null;
      const key = `${base.ruleId}|${base.file || ''}|${line === null ? '' : line}|${column === null ? '' : column}|${line === null ? base.message : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(
        Object.freeze({
          ruleId: base.ruleId,
          tier: base.tier,
          severity: base.severity,
          file: base.file,
          line,
          column,
          message: base.message,
          remediation: base.remediation,
        })
      );
    }
    return out;
  }
  const list = Array.isArray(rawViolations) ? rawViolations : [];
  for (let i = 0; i < list.length; i += 1) {
    const diag = classifyViolationMessage(list[i]);
    const key = `${diag.ruleId}|${diag.file || ''}|${diag.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(diag);
  }
  return out;
}

function validatePolicyVersion(raw) {
  if (raw === undefined || raw === null || raw === '') {
    return { ok: true, policyVersion: POLICY_VERSION, policyRevision: POLICY_REVISION };
  }
  const str = String(raw).trim();
  if (!/^\d+$/.test(str)) {
    return {
      ok: false,
      reason: 'ERR_SDK_UNSUPPORTED_POLICY_VERSION',
      error: `Unsupported analyzer policy version: ${str}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
    };
  }
  const num = Number(str);
  if (!SUPPORTED_POLICY_VERSIONS.includes(num)) {
    return {
      ok: false,
      reason: 'ERR_SDK_UNSUPPORTED_POLICY_VERSION',
      error: `Unsupported analyzer policy version: ${str}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
    };
  }
  return { ok: true, policyVersion: num, policyRevision: POLICY_REVISION };
}

function formatDiagnosticsText(result) {
  const lines = [];
  const revRaw = result && typeof result.policyRevision === 'string' && result.policyRevision ? result.policyRevision : POLICY_REVISION;
  const verNum = result && result.policyVersion ? result.policyVersion : POLICY_VERSION;
  const minor = revRaw.includes('.') ? revRaw.split('.')[1] : '0';
  const header = `Extenra Analyzer Policy v${verNum}.${minor} (ok=${Boolean(result && result.ok)})`;
  lines.push(header);
  const diags = result && Array.isArray(result.diagnostics) ? result.diagnostics : [];
  for (let i = 0; i < diags.length; i += 1) {
    const d = diags[i];
    const loc =
      d.file
        ? `${d.file}${d.line !== null ? `:${d.line}${d.column !== null ? `:${d.column}` : ''}` : ''}`
        : '<bundle>';
    lines.push(`  [${d.severity.toUpperCase()}] ${d.ruleId} (${d.tier}) ${loc} - ${d.message}`);
    if (d.remediation) lines.push(`    fix: ${d.remediation}`);
  }
  const errs = result && Array.isArray(result.errors) ? result.errors : [];
  if (diags.length === 0 && errs.length > 0) {
    for (let i = 0; i < errs.length; i += 1) {
      lines.push(`  [ERROR] ${scrubPublicMessage(errs[i])}`);
    }
  }
  if (result && result.reason && !result.ok && errs.length === 0 && diags.length === 0) {
    lines.push(`  [ERROR] ${String(result.reason)}`);
  }
  return lines.join('\n');
}

module.exports = Object.freeze({
  POLICY_VERSION,
  POLICY_REVISION,
  SUPPORTED_POLICY_VERSIONS,
  RULE_TIERS,
  DIAGNOSTIC_SEVERITY,
  SAFE_EXPORT_MIME_TYPES,
  SAFE_NON_EXECUTABLE_MEDIA_MIMES,
  SAFE_NON_EXECUTABLE_BLOB_MIME_TYPES,
  SAFE_NON_EXECUTABLE_BLOB_MIME_RE,
  RULE_CATALOG_LIST,
  RULE_CATALOG,
  isSafeNonExecutableBlobMime,
  scrubPublicMessage,
  classifyViolationMessage,
  buildDiagnosticsFromEntries,
  validatePolicyVersion,
  formatDiagnosticsText,
});
