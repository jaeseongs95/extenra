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

const RULE_IDS = Object.freeze(
  Object.assign(Object.create(null), {
    EVAL: 'EXA-EVAL-001',
    DOM: 'EXA-DOM-001',
    URI: 'EXA-URI-001',
    BLOB: 'EXA-BLOB-001',
    MOD: 'EXA-MOD-001',
    PARSE: 'EXA-PARSE-001',
    DYN_DOM: 'EXA-DYN-DOM-001',
    DYN_URI: 'EXA-DYN-URI-001',
    DYN_CALL: 'EXA-DYN-CALL-001',
    LIMIT_FOLD: 'EXA-LIMIT-FOLD-001',
    LIMIT_CALL: 'EXA-LIMIT-CALL-001',
    LIMIT_BUDGET: 'EXA-LIMIT-BUDGET-001',
    POLICY: 'EXA-POLICY-001',
  })
);

const POLICY_ERROR_CODES = Object.freeze(
  Object.assign(Object.create(null), {
    UNSUPPORTED_POLICY_VERSION: 'ERR_SDK_UNSUPPORTED_POLICY_VERSION',
  })
);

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

function toSafeExportMimeArray(raw) {
  if (Array.isArray(raw)) return Object.freeze(raw.slice());
  if (raw && typeof raw === 'object') return Object.freeze(Object.values(raw));
  return Object.freeze([]);
}

function loadSafeExportMimeTypes() {
  try {
    const enums = require('../../../src/core/domain-enums');
    if (enums && enums.SAFE_EXPORT_MIME_TYPES) return toSafeExportMimeArray(enums.SAFE_EXPORT_MIME_TYPES);
  } catch (err) {
    if (!err || err.code !== 'MODULE_NOT_FOUND') throw err;
  }
  return toSafeExportMimeArray(require('../dist/domain-enums.cjs').SAFE_EXPORT_MIME_TYPES);
}

const SAFE_EXPORT_MIME_TYPES = loadSafeExportMimeTypes();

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
  if (!raw || !PRINTABLE_ASCII_ONLY_RE.test(raw)) return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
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
    RULE_IDS.EVAL,
    RULE_TIERS.CONFIRMED_SINK,
    'Dynamic code execution sink',
    'Remove dynamic code execution, string timers, constructor escapes, and dynamic import().',
    true
  ),
  makeRule(
    RULE_IDS.DOM,
    RULE_TIERS.CONFIRMED_SINK,
    'Unsafe DOM element or attribute sink',
    'Use declarative h() elements, textContent, and static non-event attribute names.',
    true
  ),
  makeRule(
    RULE_IDS.URI,
    RULE_TIERS.CONFIRMED_SINK,
    'Dangerous URI scheme sink',
    'Allow only validated https: or safe relative URLs; reject scriptable schemes.',
    true
  ),
  makeRule(
    RULE_IDS.BLOB,
    RULE_TIERS.CONFIRMED_SINK,
    'Unverified or executable Blob/File URL sink',
    'Prefer ctx.files.exportText({ filename, content, mimeType }) with an allowlisted MIME type.',
    true
  ),
  makeRule(
    RULE_IDS.MOD,
    RULE_TIERS.CONFIRMED_SINK,
    'Disallowed module or JSON structure',
    'Use static relative CommonJS require() calls and safe JSON keys only.',
    true
  ),
  makeRule(
    RULE_IDS.PARSE,
    RULE_TIERS.CONFIRMED_SINK,
    'Source parse or encoding error',
    'Ensure all bundled JavaScript and JSON modules are valid UTF-8 and standard ECMAScript.',
    true
  ),
  makeRule(
    RULE_IDS.DYN_DOM,
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic DOM sink target',
    'Pass static string literals to element creation, attribute, and handler APIs.',
    false
  ),
  makeRule(
    RULE_IDS.DYN_URI,
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic URI target',
    'Validate and normalize URL values through a static helper before assigning URI properties.',
    false
  ),
  makeRule(
    RULE_IDS.DYN_CALL,
    RULE_TIERS.DYNAMIC_TARGET,
    'Unresolved dynamic privileged call or property access',
    'Replace dynamic bracket dispatch with a Map/Set lookup or an explicit allowlisted switch.',
    false
  ),
  makeRule(
    RULE_IDS.LIMIT_FOLD,
    RULE_TIERS.ANALYZER_LIMIT,
    'Static analysis limit reached on expression',
    'Simplify the expression using Map/Set, Object.hasOwn lookup helpers, or smaller literal sets.',
    false
  ),
  makeRule(
    RULE_IDS.LIMIT_CALL,
    RULE_TIERS.ANALYZER_LIMIT,
    'Static analysis limit reached on call target',
    'Invoke functions directly or dispatch through an explicit allowlisted Map or switch.',
    false
  ),
  makeRule(
    RULE_IDS.LIMIT_BUDGET,
    RULE_TIERS.ANALYZER_LIMIT,
    'Bundle static analysis budget exceeded',
    'Reduce circular shared state or split large generated data into static JSON modules.',
    false
  ),
  makeRule(
    RULE_IDS.POLICY,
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
  return safePrimitiveString(raw).replace(INTERNAL_TOKEN_SCRUB_RE, 'restricted').trim();
}

function classifyRuleId(msg) {
  const lower = safePrimitiveString(msg).toLowerCase();
  if (lower.includes('budget exceeded')) return RULE_IDS.LIMIT_BUDGET;
  if (
    lower.includes('syntax error') ||
    lower.includes('err_bundle_syntax_invalid') ||
    lower.includes('parse_error') ||
    lower.includes('parse-error') ||
    lower.includes('invalid-json') ||
    lower.includes('invalid-utf8') ||
    lower.includes('in json') ||
    lower.includes('not valid json') ||
    lower.includes('end of json') ||
    lower.includes('json input') ||
    lower.includes('json at position') ||
    lower.includes('expected property name') ||
    lower.includes('expected double-quoted')
  ) {
    return RULE_IDS.PARSE;
  }
  if (lower.includes('blob url') || lower.includes('executable blob')) return RULE_IDS.BLOB;
  if (
    lower.includes('require') ||
    lower.includes('unsafe_json_proto_key') ||
    lower.includes('err_json_max_depth_exceeded') ||
    lower.includes('module_not_found') ||
    lower.includes('module-level arguments') ||
    lower.includes('static import declaration') ||
    lower.includes('static module re-export')
  ) {
    return RULE_IDS.MOD;
  }
  if (lower.includes('truncated callable') || lower.includes('truncated constructor') || lower.includes('callable target')) {
    return RULE_IDS.LIMIT_CALL;
  }
  if (lower.includes('truncated ')) return RULE_IDS.LIMIT_FOLD;
  if (/\buri\b/.test(lower) || /\bscheme\b/.test(lower)) {
    return lower.includes('dynamic') || lower.includes('unresolved') ? RULE_IDS.DYN_URI : RULE_IDS.URI;
  }
  if (
    lower.includes('eval') ||
    lower.includes('timer') ||
    lower.includes('dynamic import') ||
    lower.includes('dynamic code') ||
    lower.includes('constructor sink') ||
    lower.includes('constructor escape') ||
    lower.includes('setprototypeof') ||
    lower.includes('with statement')
  ) {
    return RULE_IDS.EVAL;
  }
  if (lower.includes('dynamic dom') || lower.includes('dynamic attribute') || lower.includes('unresolved dom')) {
    return RULE_IDS.DYN_DOM;
  }
  if (
    lower.includes('dom ') ||
    lower.includes('document.write') ||
    lower.includes('document.writeln') ||
    lower.includes('document.open') ||
    lower.includes('attribute node sink') ||
    lower.includes('serviceworker.register') ||
    lower.includes('attribute sink') ||
    lower.includes('execcommand') ||
    lower.includes('srcdoc')
  ) {
    return RULE_IDS.DOM;
  }
  const isNonConfirmed = lower.includes('truncated ') || lower.includes('unresolved ') || lower.includes('dynamic ');
  if (
    !isNonConfirmed &&
    (lower.includes('forbidden object.assign sink:') ||
      lower.includes('forbidden descriptor sink:') ||
      /forbidden reflect\.[a-z0-9_$]+ descriptor sink:/.test(lower) ||
      lower.includes('forbidden reflect destructuring sink:'))
  ) {
    return /\b(?:eval|function|constructor|__proto__|prototype|getownpropertydescriptors)\b|reflect destructuring/.test(lower)
      ? RULE_IDS.EVAL
      : RULE_IDS.DOM;
  }
  if (lower.includes('dynamic ') || lower.includes('unresolved ') || lower.includes('computed property') || lower.includes('destructuring') || lower.includes('descriptor') || lower.includes('object.assign')) {
    return RULE_IDS.DYN_CALL;
  }
  return RULE_IDS.POLICY;
}

function parseLeadingModuleTag(text) {
  if (!text.startsWith('[')) return null;
  const closeIdx = text.indexOf(']');
  if (closeIdx <= 1) return null;
  return {
    file: text.slice(1, closeIdx),
    body: text.slice(closeIdx + 1).trimStart(),
  };
}

function classifyViolationMessage(rawMsg, fallbackFile = null) {
  const text = safePrimitiveString(rawMsg);
  const parsed = parseLeadingModuleTag(text);
  const file = parsed ? parsed.file : fallbackFile || null;
  const body = parsed ? parsed.body : text;
  const ruleId = classifyRuleId(body);
  const rule = RULE_CATALOG[ruleId] || RULE_CATALOG[RULE_IDS.POLICY];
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

function readOwnValue(obj, key) {
  return obj && typeof obj === 'object' && Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function buildDiagnosticsFromEntries(rawViolations, locEntries = null) {
  const out = [];
  const seen = new Set();
  if (Array.isArray(locEntries) && locEntries.length > 0) {
    const coveredRaw = new Set();
    for (let i = 0; i < locEntries.length; i += 1) {
      const entry = locEntries[i];
      if (!entry || typeof entry !== 'object') continue;
      const rawMessage = readOwnValue(entry, 'rawMessage');
      if (typeof rawMessage !== 'string') continue;
      const entryFile = readOwnValue(entry, 'file');
      coveredRaw.add(rawMessage);
      if (typeof entryFile === 'string' && entryFile) {
        coveredRaw.add(`[${entryFile}] ${rawMessage}`);
      }
      const entryRuleId = readOwnValue(entry, 'ruleId');
      const base = classifyViolationMessage(rawMessage, typeof entryFile === 'string' && entryFile ? entryFile : null);
      const overrideRule =
        typeof entryRuleId === 'string' && Object.hasOwn(RULE_CATALOG, entryRuleId) ? RULE_CATALOG[entryRuleId] : null;
      const ruleId = overrideRule ? overrideRule.ruleId : base.ruleId;
      const tier = overrideRule ? overrideRule.tier : base.tier;
      const severity = overrideRule ? overrideRule.defaultSeverity : base.severity;
      const remediation = overrideRule ? overrideRule.remediation : base.remediation;
      const rawLine = readOwnValue(entry, 'line');
      const rawCol = readOwnValue(entry, 'column');
      const line = typeof rawLine === 'number' && Number.isFinite(rawLine) && rawLine >= 1 ? rawLine : null;
      const column = typeof rawCol === 'number' && Number.isFinite(rawCol) && rawCol >= 0 ? rawCol : null;
      const key = `${ruleId}|${base.file || ''}|${line === null ? '' : line}|${column === null ? '' : column}|${line === null ? base.message : ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(
        Object.freeze({
          ruleId,
          tier,
          severity,
          file: base.file,
          line,
          column,
          message: base.message,
          remediation,
        })
      );
    }
    const list = Array.isArray(rawViolations) ? rawViolations : [];
    for (let i = 0; i < list.length; i += 1) {
      const raw = list[i];
      if (typeof raw !== 'string' || coveredRaw.has(raw)) continue;
      const diag = classifyViolationMessage(raw);
      const key = `${diag.ruleId}|${diag.file || ''}|${diag.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(diag);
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

function safePrimitiveString(val, fallback = '<invalid>') {
  if (typeof val === 'string') return val;
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return String(val);
  if (val === null || val === undefined) return String(val);
  return fallback;
}

function validatePolicyVersion(raw) {
  if (raw === undefined || raw === null) {
    return { ok: true, policyVersion: POLICY_VERSION, policyRevision: POLICY_REVISION };
  }
  if (typeof raw === 'number') {
    if (!Number.isInteger(raw) || !SUPPORTED_POLICY_VERSIONS.includes(raw)) {
      return {
        ok: false,
        reason: POLICY_ERROR_CODES.UNSUPPORTED_POLICY_VERSION,
        error: `Unsupported analyzer policy version: ${safePrimitiveString(raw)}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
      };
    }
    return { ok: true, policyVersion: raw, policyRevision: POLICY_REVISION };
  }
  if (typeof raw !== 'string') {
    return {
      ok: false,
      reason: POLICY_ERROR_CODES.UNSUPPORTED_POLICY_VERSION,
      error: `Unsupported analyzer policy version: ${safePrimitiveString(raw)}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
    };
  }
  if (!raw || raw !== raw.trim() || /[\r\n]/.test(raw) || !/^[1-9]\d*$/.test(raw)) {
    return {
      ok: false,
      reason: POLICY_ERROR_CODES.UNSUPPORTED_POLICY_VERSION,
      error: `Unsupported analyzer policy version: ${raw.trim()}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
    };
  }
  const num = Number(raw);
  if (!SUPPORTED_POLICY_VERSIONS.includes(num)) {
    return {
      ok: false,
      reason: POLICY_ERROR_CODES.UNSUPPORTED_POLICY_VERSION,
      error: `Unsupported analyzer policy version: ${raw}. Supported versions: ${SUPPORTED_POLICY_VERSIONS.join(', ')}`,
    };
  }
  return { ok: true, policyVersion: num, policyRevision: POLICY_REVISION };
}

function formatDiagnosticsText(result) {
  const lines = [];
  const rawRev = readOwnValue(result, 'policyRevision');
  const revRaw = typeof rawRev === 'string' && rawRev ? rawRev : POLICY_REVISION;
  const rawVer = readOwnValue(result, 'policyVersion');
  const verNum = typeof rawVer === 'number' && Number.isInteger(rawVer) && rawVer > 0 ? rawVer : POLICY_VERSION;
  const rawOk = Boolean(readOwnValue(result, 'ok'));
  const minor = revRaw.includes('.') ? revRaw.split('.')[1] : '0';
  const header = `Extenra Analyzer Policy v${verNum}.${minor} (ok=${rawOk})`;
  lines.push(header);
  const rawDiags = readOwnValue(result, 'diagnostics');
  const diags = Array.isArray(rawDiags) ? rawDiags : [];
  for (let i = 0; i < diags.length; i += 1) {
    const d = diags[i];
    if (!d || typeof d !== 'object') continue;
    const rawSev = readOwnValue(d, 'severity');
    const severity = typeof rawSev === 'string' && rawSev ? rawSev.toUpperCase() : DIAGNOSTIC_SEVERITY.ERROR.toUpperCase();
    const rawRuleId = readOwnValue(d, 'ruleId');
    const ruleId = typeof rawRuleId === 'string' && rawRuleId ? rawRuleId : RULE_IDS.POLICY;
    const rawTier = readOwnValue(d, 'tier');
    const tier = typeof rawTier === 'string' && rawTier ? rawTier : RULE_TIERS.ANALYZER_LIMIT;
    const rawFile = readOwnValue(d, 'file');
    const file = typeof rawFile === 'string' && rawFile ? rawFile : null;
    const rawLine = readOwnValue(d, 'line');
    const line = typeof rawLine === 'number' && Number.isFinite(rawLine) ? rawLine : null;
    const rawCol = readOwnValue(d, 'column');
    const column = typeof rawCol === 'number' && Number.isFinite(rawCol) ? rawCol : null;
    const rawMessage = readOwnValue(d, 'message');
    const message = typeof rawMessage === 'string' ? rawMessage : '';
    const rawRemediation = readOwnValue(d, 'remediation');
    const remediation = typeof rawRemediation === 'string' ? rawRemediation : '';
    const loc =
      file
        ? `${file}${line !== null ? `:${line}${column !== null ? `:${column}` : ''}` : ''}`
        : '<bundle>';
    lines.push(`  [${severity}] ${ruleId} (${tier}) ${loc} - ${message}`);
    if (remediation) lines.push(`    fix: ${remediation}`);
  }
  const rawErrs = readOwnValue(result, 'errors');
  const errs = Array.isArray(rawErrs) ? rawErrs : [];
  if (diags.length === 0 && errs.length > 0) {
    for (let i = 0; i < errs.length; i += 1) {
      lines.push(`  [ERROR] ${scrubPublicMessage(errs[i])}`);
    }
  }
  const rawReason = readOwnValue(result, 'reason');
  if (rawReason && !rawOk && errs.length === 0 && diags.length === 0) {
    lines.push(`  [ERROR] ${safePrimitiveString(rawReason)}`);
  }
  return lines.join('\n');
}

module.exports = Object.freeze({
  POLICY_VERSION,
  POLICY_REVISION,
  SUPPORTED_POLICY_VERSIONS,
  RULE_IDS,
  POLICY_ERROR_CODES,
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
