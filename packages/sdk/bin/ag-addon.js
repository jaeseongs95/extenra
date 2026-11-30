#!/usr/bin/env node
'use strict';

/**
 * `@extenra/sdk` Developer CLI (`extenra-addon` / `ag-addon init|check|dev|build|pack`) — v3.3.13.
 * Zero external runtime dependencies (uses Node built-ins + host manifest validator / acorn when present).
 */

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const FORBIDDEN_DOM_PROPS = new Set([
  'innerHTML',
  'outerHTML',
  'insertAdjacentHTML',
  'srcdoc',
  'setHTMLUnsafe',
  'parseHTMLUnsafe',
  'createContextualFragment',
]);
const FORBIDDEN_DOC_METHODS = new Set(['write', 'writeln']);
const FORBIDDEN_CALL_NAMES = new Set(['eval', 'Function']);
const TIMER_CALL_NAMES = new Set(['setTimeout', 'setInterval']);
const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'new',
  'yield',
  'await',
]);
const NON_REGEX_PREV_PUNCT = new Set([')', ']', '}']);

function lstatOrNull(filePath) {
  try {
    return fs.lstatSync(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null;
    throw err;
  }
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function isInsideDir(parentReal, childPath) {
  const normParent = parentReal.endsWith(path.sep) ? parentReal : parentReal + path.sep;
  if (process.platform === 'win32') {
    return childPath.toLowerCase().startsWith(normParent.toLowerCase());
  }
  return childPath.startsWith(normParent);
}

/**
 * SEC-04: Self-contained relative path jail + symlink rejection (zero external dependencies).
 * Rejects absolute paths, drive prefixes, backslashes, null bytes, `.`/`..` segments, and symlinks.
 */
function resolveContainedRelativePath(rootDir, rawRelPath, { mustExist = true, label = 'entry' } = {}) {
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    return { ok: false, error: `Invalid ${label} path: empty` };
  }
  const rel = rawRelPath.trim();
  if (
    rel.includes('\0') ||
    rel.includes('\\') ||
    /^[a-zA-Z]:/.test(rel) ||
    path.isAbsolute(rel)
  ) {
    return { ok: false, error: `Forbidden ${label} path (must be relative POSIX path inside addon root): ${rel}` };
  }
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..')) {
    return { ok: false, error: `Path traversal segment forbidden in ${label}: ${rel}` };
  }
  let rootReal;
  try {
    const rootStat = fs.lstatSync(rootDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      return { ok: false, error: `Root directory for ${label} must be a non-symlink directory` };
    }
    rootReal = fs.realpathSync(rootDir);
  } catch (err) {
    return { ok: false, error: `Cannot inspect root directory for ${label}: ${err.message}` };
  }

  let cursor = rootReal;
  for (let i = 0; i < segments.length; i += 1) {
    cursor = path.join(cursor, segments[i]);
    if (!isInsideDir(rootReal, cursor)) {
      return { ok: false, error: `Resolved ${label} escapes root directory: ${rel}` };
    }
    const st = lstatOrNull(cursor);
    if (st) {
      if (st.isSymbolicLink()) {
        return { ok: false, error: `Symlink forbidden in ${label} path: ${rel}` };
      }
      if (i < segments.length - 1 && !st.isDirectory()) {
        return { ok: false, error: `Non-directory ancestor in ${label} path: ${rel}` };
      }
    }
  }

  if (mustExist) {
    const targetStat = lstatOrNull(cursor);
    if (!targetStat) {
      return { ok: false, error: `Missing ${label}: ${rel}` };
    }
    if (targetStat.isSymbolicLink() || !targetStat.isFile()) {
      return { ok: false, error: `${label} must be a regular non-symlink file: ${rel}` };
    }
    const targetReal = fs.realpathSync(cursor);
    if (!isInsideDir(rootReal, targetReal)) {
      return { ok: false, error: `Realpath of ${label} escapes root directory: ${rel}` };
    }
    return { ok: true, resolvedPath: targetReal, normalizedRel: segments.join('/') };
  }
  return { ok: true, resolvedPath: cursor, normalizedRel: segments.join('/') };
}

function tryLoadAcorn() {
  const candidates = [
    'acorn',
    path.resolve(__dirname, '..', '..', '..', 'node_modules', 'acorn'),
  ];
  for (let i = 0; i < candidates.length; i += 1) {
    try {
      return require(candidates[i]);
    } catch (_err) {}
  }
  return null;
}

function evalStaticStringNode(node) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0 && node.quasis.length === 1) {
    return node.quasis[0].value.cooked;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticStringNode(node.left);
    const right = evalStaticStringNode(node.right);
    if (typeof left === 'string' && typeof right === 'string') return left + right;
  }
  return null;
}

function extractMemberPropertyName(node) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property && node.property.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed) {
    return evalStaticStringNode(node.property);
  }
  return null;
}

function isDocumentNode(node) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier' && node.name === 'document') return true;
  if (node.type === 'MemberExpression') {
    return extractMemberPropertyName(node) === 'document';
  }
  return false;
}

function isFunctionLikeNode(node) {
  if (!node || typeof node !== 'object') return false;
  return (
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression' ||
    node.type === 'ClassExpression' ||
    node.type === 'FunctionDeclaration' ||
    node.type === 'ClassDeclaration'
  );
}

function checkAstMemberNode(node, violations) {
  const prop = extractMemberPropertyName(node);
  if (!prop) return;
  if (FORBIDDEN_DOM_PROPS.has(prop)) {
    violations.push(`Forbidden DOM HTML sink: ${prop}`);
  }
  if (FORBIDDEN_DOC_METHODS.has(prop) && isDocumentNode(node.object)) {
    violations.push(`Forbidden document.${prop} sink`);
  }
  if (prop === 'eval' || prop === 'Function') {
    violations.push(`Forbidden dynamic code sink member: ${prop}`);
  }
  if (prop === 'constructor') {
    const obj = node.object;
    if (obj && obj.type === 'MemberExpression' && extractMemberPropertyName(obj) === 'constructor') {
      violations.push('Forbidden constructor.constructor escape sink');
    } else if (isFunctionLikeNode(obj)) {
      violations.push('Forbidden function.constructor escape sink');
    }
  }
}

function getTimerCallName(callee) {
  if (!callee) return null;
  if (callee.type === 'Identifier' && TIMER_CALL_NAMES.has(callee.name)) return callee.name;
  if (callee.type === 'MemberExpression') {
    const prop = extractMemberPropertyName(callee);
    if (prop && TIMER_CALL_NAMES.has(prop)) return prop;
  }
  return null;
}

function checkAstCallNode(node, violations) {
  const rawCallee = node.callee;
  const callee = rawCallee && rawCallee.type === 'ChainExpression' ? rawCallee.expression : rawCallee;
  if (!callee) return;
  if (callee.type === 'Identifier' && FORBIDDEN_CALL_NAMES.has(callee.name)) {
    violations.push(`Forbidden dynamic code sink: ${callee.name}`);
  } else if (callee.type === 'SequenceExpression' && Array.isArray(callee.expressions)) {
    const last = callee.expressions[callee.expressions.length - 1];
    if (last && last.type === 'Identifier' && FORBIDDEN_CALL_NAMES.has(last.name)) {
      violations.push(`Forbidden indirect dynamic code sink: ${last.name}`);
    }
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyName(callee) === 'constructor') {
    violations.push('Forbidden constructor() dynamic code sink');
  }
  const timerName = getTimerCallName(callee);
  if (timerName && Array.isArray(node.arguments) && node.arguments.length > 0) {
    const firstArg = node.arguments[0];
    if (evalStaticStringNode(firstArg) !== null || (firstArg && firstArg.type === 'TemplateLiteral')) {
      violations.push(`Forbidden string timer sink: ${timerName}`);
    }
  }
}

function scanWithAcornAst(acorn, source) {
  let ast;
  try {
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
  } catch (scriptErr) {
    try {
      ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
    } catch (_modErr) {
      return { ok: false, violations: [`Syntax error: ${scriptErr.message}`] };
    }
  }
  const violations = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) visit(node[i]);
      return;
    }
    if (node.type === 'MemberExpression') {
      checkAstMemberNode(node, violations);
    } else if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      checkAstCallNode(node, violations);
    } else if (node.type === 'ImportExpression') {
      violations.push('Forbidden dynamic import() sink');
    }
    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      visit(node[key]);
    }
  };
  visit(ast);
  return { ok: violations.length === 0, violations };
}

/**
 * Zero-dependency JS lexer fallback when acorn is absent in standalone `@extenra/sdk` installs.
 * Strips comments, handles regex literals, decodes hex/unicode string escapes, and tokenizes
 * template literal `${...}` interpolations so obfuscated sinks are caught cleanly.
 */
function readBlockComment(source, start) {
  const closeIdx = source.indexOf('*/', start + 2);
  if (closeIdx === -1) return { nextIndex: source.length, error: 'Unterminated block comment' };
  return { nextIndex: closeIdx + 2, error: null };
}

function decodeEscape(source, backslashIdx) {
  const next = source[backslashIdx + 1];
  if (next === 'x' && /^[0-9a-fA-F]{2}/.test(source.slice(backslashIdx + 2, backslashIdx + 4))) {
    return { ch: String.fromCodePoint(Number.parseInt(source.slice(backslashIdx + 2, backslashIdx + 4), 16)), step: 4 };
  }
  if (next === 'u' && source[backslashIdx + 2] === '{') {
    const endBrace = source.indexOf('}', backslashIdx + 3);
    const hex = endBrace > backslashIdx + 3 ? source.slice(backslashIdx + 3, endBrace) : '';
    if (/^[0-9a-fA-F]+$/.test(hex)) {
      const cp = Number.parseInt(hex, 16);
      if (cp <= 0x10ffff) return { ch: String.fromCodePoint(cp), step: endBrace - backslashIdx + 1 };
    }
  }
  if (next === 'u' && /^[0-9a-fA-F]{4}/.test(source.slice(backslashIdx + 2, backslashIdx + 6))) {
    return { ch: String.fromCodePoint(Number.parseInt(source.slice(backslashIdx + 2, backslashIdx + 6), 16)), step: 6 };
  }
  const simple = { n: '\n', r: '\r', t: '\t', '0': '\0', '\\': '\\', "'": "'", '"': '"', '`': '`' };
  return { ch: simple[next] !== undefined ? simple[next] : next, step: 2 };
}

function readQuotedString(source, start) {
  const quote = source[start];
  const n = source.length;
  let i = start + 1;
  let val = '';
  while (i < n && source[i] !== quote) {
    if (source[i] === '\\' && i + 1 < n) {
      const esc = decodeEscape(source, i);
      val += esc.ch;
      i += esc.step;
    } else {
      val += source[i];
      i += 1;
    }
  }
  if (i >= n) return { nextIndex: n, value: val, error: 'Unterminated string literal' };
  return { nextIndex: i + 1, value: val, error: null };
}

function readTemplateSegment(source, start) {
  const n = source.length;
  let i = start;
  let val = '';
  while (i < n) {
    const ch = source[i];
    if (ch === '`') return { nextIndex: i + 1, value: val, hasExpr: false, error: null };
    if (ch === '$' && source[i + 1] === '{') return { nextIndex: i + 2, value: val, hasExpr: true, error: null };
    if (ch === '\\' && i + 1 < n) {
      const esc = decodeEscape(source, i);
      val += esc.ch;
      i += esc.step;
    } else {
      val += ch;
      i += 1;
    }
  }
  return { nextIndex: n, value: val, hasExpr: false, error: 'Unterminated template literal' };
}

function canStartRegex(prevTok) {
  if (!prevTok) return true;
  if (prevTok.type === 'punct') return !NON_REGEX_PREV_PUNCT.has(prevTok.value);
  if (prevTok.type === 'ident') return REGEX_PREFIX_KEYWORDS.has(prevTok.value);
  return false;
}

function readRegexLiteral(source, start) {
  const n = source.length;
  let i = start + 1;
  let inClass = false;
  while (i < n) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r') return { nextIndex: i, error: 'Unterminated regex literal' };
    if (ch === '\\' && i + 1 < n) {
      i += 2;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) {
      i += 1;
      while (i < n && /[a-z]/i.test(source[i])) i += 1;
      return { nextIndex: i, error: null };
    }
    i += 1;
  }
  return { nextIndex: n, error: 'Unterminated regex literal' };
}

function pushTemplateTail(source, startIdx, tokens, braceKinds) {
  const res = readTemplateSegment(source, startIdx);
  if (res.error) return { nextIndex: startIdx, error: res.error };
  tokens.push({ type: 'string', value: res.value });
  if (res.hasExpr) {
    tokens.push({ type: 'punct', value: '{' });
    braceKinds.push('template');
  }
  return { nextIndex: res.nextIndex, error: null };
}

function readSlashToken(source, i, tokens) {
  if (source[i + 1] === '/') {
    const nl = source.indexOf('\n', i + 2);
    return { nextIndex: nl === -1 ? source.length : nl + 1, error: null };
  }
  if (source[i + 1] === '*') {
    return readBlockComment(source, i);
  }
  if (canStartRegex(tokens[tokens.length - 1])) {
    const res = readRegexLiteral(source, i);
    if (res.error) return res;
    tokens.push({ type: 'regex', value: source.slice(i, res.nextIndex) });
    return res;
  }
  tokens.push({ type: 'punct', value: '/' });
  return { nextIndex: i + 1, error: null };
}

function readNextFallbackToken(source, i, tokens, braceKinds) {
  const ch = source[i];
  if (/\s/.test(ch)) return { nextIndex: i + 1, error: null };
  if (ch === '/') return readSlashToken(source, i, tokens);
  if (ch === '\'' || ch === '"') {
    const res = readQuotedString(source, i);
    if (!res.error) tokens.push({ type: 'string', value: res.value });
    return res;
  }
  if (ch === '`') return pushTemplateTail(source, i + 1, tokens, braceKinds);
  if (ch === '}' && braceKinds[braceKinds.length - 1] === 'template') {
    braceKinds.pop();
    tokens.push({ type: 'punct', value: '}' });
    return pushTemplateTail(source, i + 1, tokens, braceKinds);
  }
  if (ch === '?' && source[i + 1] === '.' && !/[0-9]/.test(source[i + 2] || '')) {
    tokens.push({ type: 'punct', value: '?.' });
    return { nextIndex: i + 2, error: null };
  }
  if (/[A-Za-z_$]/.test(ch)) {
    let end = i + 1;
    while (end < source.length && /[A-Za-z0-9_$]/.test(source[end])) end += 1;
    tokens.push({ type: 'ident', value: source.slice(i, end) });
    return { nextIndex: end, error: null };
  }
  if (ch === '{') braceKinds.push('block');
  else if (ch === '}' && braceKinds.length > 0) braceKinds.pop();
  tokens.push({ type: 'punct', value: ch });
  return { nextIndex: i + 1, error: null };
}

function tokenizeJsFallback(source) {
  const tokens = [];
  const braceKinds = [];
  let i = 0;
  while (i < source.length) {
    const step = readNextFallbackToken(source, i, tokens, braceKinds);
    if (step.error) return { tokens, syntaxError: step.error };
    i = step.nextIndex;
  }
  return { tokens, syntaxError: null };
}

function checkDelimiterBalance(tokens) {
  const pairs = { '(': ')', '[': ']', '{': '}' };
  const closers = new Set([')', ']', '}']);
  const stack = [];
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type !== 'punct') continue;
    const ch = tokens[i].value;
    if (pairs[ch]) {
      stack.push(pairs[ch]);
    } else if (closers.has(ch)) {
      if (stack.length === 0 || stack.pop() !== ch) {
        return `Unexpected closing delimiter '${ch}'`;
      }
    }
  }
  return stack.length > 0 ? `Unclosed delimiter (expected '${stack[stack.length - 1]}')` : null;
}

function isDotPunct(tok) {
  return Boolean(tok && tok.type === 'punct' && (tok.value === '.' || tok.value === '?.'));
}

function getCallOpenIndex(tokens, idx) {
  const next = tokens[idx + 1];
  if (next && next.type === 'punct' && next.value === '(') return idx + 1;
  if (next && next.type === 'punct' && next.value === '?.' && tokens[idx + 2] && tokens[idx + 2].value === '(') {
    return idx + 2;
  }
  return -1;
}

function checkFallbackIdent(tokens, i, violations) {
  const tok = tokens[i];
  const prev = i > 0 ? tokens[i - 1] : null;
  const next = i + 1 < tokens.length ? tokens[i + 1] : null;
  const callOpenIdx = getCallOpenIndex(tokens, i);
  if (FORBIDDEN_DOM_PROPS.has(tok.value) && isDotPunct(prev)) {
    violations.push(`Forbidden DOM HTML sink: ${tok.value}`);
  }
  if (tok.value === 'document' && isDotPunct(next)) {
    const member = tokens[i + 2];
    if (member && member.type === 'ident' && FORBIDDEN_DOC_METHODS.has(member.value)) {
      violations.push(`Forbidden document.${member.value} sink`);
    }
  }
  if (FORBIDDEN_CALL_NAMES.has(tok.value) && (callOpenIdx !== -1 || (next && next.value === ')') || isDotPunct(prev))) {
    violations.push(`Forbidden dynamic code sink: ${tok.value}`);
  }
  if (tok.value === 'import' && callOpenIdx !== -1) {
    violations.push('Forbidden dynamic import() sink');
  }
  if (TIMER_CALL_NAMES.has(tok.value) && callOpenIdx !== -1) {
    const firstArg = tokens[callOpenIdx + 1];
    if (firstArg && firstArg.type === 'string') {
      violations.push(`Forbidden string timer sink: ${tok.value}`);
    }
  }
  if (tok.value === 'constructor') {
    const chainedCtor = isDotPunct(next) && tokens[i + 2] && tokens[i + 2].value === 'constructor';
    if (chainedCtor || callOpenIdx !== -1) {
      violations.push('Forbidden constructor escape sink');
    }
  }
}

function checkFallbackComputed(tokens, i, violations) {
  const prev = i > 0 ? tokens[i - 1] : null;
  const owner = prev && prev.value === '?.' && i > 1 ? tokens[i - 2] : prev;
  let j = i + 1;
  let combined = '';
  let isStaticStr = false;
  while (j < tokens.length && tokens[j].value !== ']') {
    if (tokens[j].type === 'string') {
      combined += tokens[j].value;
      isStaticStr = true;
    } else if (tokens[j].value !== '+') {
      isStaticStr = false;
      break;
    }
    j += 1;
  }
  if (!isStaticStr || !tokens[j] || tokens[j].value !== ']') return;
  if (FORBIDDEN_DOM_PROPS.has(combined)) {
    violations.push(`Forbidden computed DOM HTML sink: ${combined}`);
  } else if (FORBIDDEN_CALL_NAMES.has(combined)) {
    violations.push(`Forbidden computed dynamic code sink: ${combined}`);
  } else if (FORBIDDEN_DOC_METHODS.has(combined) && owner && owner.value === 'document') {
    violations.push(`Forbidden computed document.${combined} sink`);
  } else if (combined === 'constructor' && getCallOpenIndex(tokens, j) !== -1) {
    violations.push('Forbidden computed constructor escape sink');
  }
}

function scanWithTokenFallback(source) {
  const { tokens, syntaxError } = tokenizeJsFallback(source);
  if (syntaxError) {
    return { ok: false, violations: [`Syntax error: ${syntaxError}`] };
  }
  const balanceErr = checkDelimiterBalance(tokens);
  if (balanceErr) {
    return { ok: false, violations: [`Syntax error: ${balanceErr}`] };
  }
  const violations = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'ident') {
      checkFallbackIdent(tokens, i, violations);
    } else if (tok.type === 'punct' && tok.value === '[') {
      checkFallbackComputed(tokens, i, violations);
    }
  }
  return { ok: violations.length === 0, violations };
}

function scanUnsafeSinksAst(source, { forceFallback = false } = {}) {
  const acorn = forceFallback ? null : tryLoadAcorn();
  if (acorn) return scanWithAcornAst(acorn, source);
  return scanWithTokenFallback(source);
}

function cmdInit(targetDir, pluginId = 'my-addon') {
  const dir = path.resolve(targetDir || '.');
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
  const manifest = {
    schemaVersion: 3,
    apiVersion: 3,
    pluginId,
    displayName: pluginId,
    description: 'Antigravity AddonManifest.v3 plugin',
    version: '0.1.0',
    trustLevel: 'restricted',
    capabilities: ['renderer'],
    entry: {
      rendererScript: 'src/index.js',
    },
    permissions: {
      ui: { toasts: true, overlays: true, statusItems: true, settingsPages: true },
      storage: { maxBytes: 65536 },
    },
  };
  fs.writeFileSync(path.join(dir, 'addon-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  const entryCode = `'use strict';

// AddonManifest.v3 renderer entry receives frozen AddonContextV3 as \`addonHost\`.
(function setup(ctx) {
  ctx.ui.registerStatusItem({
    id: 'main',
    label: ctx.meta.displayName,
    onClick: ({ anchorEl }) => {
      ctx.ui.openPopup({
        title: ctx.meta.displayName,
        placement: { zone: 'anchor', anchorEl, prefer: 'top-end' },
        tree: {
          type: 'stack',
          children: [
            { type: 'text', text: 'Hello from ' + ctx.meta.displayName + ' (' + ctx.env.surface + ')' },
            { type: 'button', id: 'toast-btn', label: 'Say Hi', variant: 'primary', actionId: 'hi' },
          ],
        },
        onAction: ({ actionId }) => {
          if (actionId === 'hi') {
            ctx.ui.showToast({ message: 'Hello from v3 API!', variant: 'success' });
          }
        },
      });
    },
  });
})(addonHost);
`;
  fs.writeFileSync(path.join(dir, 'src', 'index.js'), entryCode, 'utf8');
  return { ok: true, command: 'init', dir, pluginId };
}

function cmdCheck(targetDir) {
  const dir = path.resolve(targetDir || '.');
  const manifestPath = path.join(dir, 'addon-manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return { ok: false, command: 'check', errors: [`Missing ${manifestPath}`] };
  }
  const manifestCheck = resolveContainedRelativePath(dir, 'addon-manifest.json', {
    mustExist: true,
    label: 'addon-manifest.json',
  });
  if (!manifestCheck.ok) {
    return { ok: false, command: 'check', errors: [manifestCheck.error] };
  }
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestCheck.resolvedPath, 'utf8'));
  } catch (err) {
    return { ok: false, command: 'check', errors: [`Invalid JSON: ${err.message}`] };
  }

  const errors = [];
  if (manifest.schemaVersion !== 3) {
    errors.push(`Expected schemaVersion: 3 (got ${String(manifest.schemaVersion)})`);
  }
  if (typeof manifest.pluginId !== 'string' || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(manifest.pluginId)) {
    errors.push(`Invalid pluginId: ${String(manifest.pluginId)}`);
  }

  // Optional deep schema check using parent workspace validator when available
  try {
    const validatorPath = path.resolve(__dirname, '..', '..', '..', 'src', 'core', 'manifest-validator.js');
    if (fs.existsSync(validatorPath)) {
      const { validateAddonManifest } = require(validatorPath);
      const res = validateAddonManifest(manifest, { checkFilesExist: false, strictTrustPolicy: true });
      if (!res.ok) {
        errors.push(...(res.errors || [res.reason]));
      }
    }
  } catch (_e) {}

  const rendererRel = manifest.entry && manifest.entry.rendererScript;
  let rendererSha256 = null;
  if (rendererRel) {
    const pathCheck = resolveContainedRelativePath(dir, rendererRel, {
      mustExist: true,
      label: 'rendererScript',
    });
    if (!pathCheck.ok) {
      errors.push(pathCheck.error);
    } else {
      const src = fs.readFileSync(pathCheck.resolvedPath, 'utf8');
      const astRes = scanUnsafeSinksAst(src);
      if (!astRes.ok) {
        errors.push(`Unsafe DOM/eval sink detected in ${rendererRel}: ${astRes.violations.join('; ')}`);
      }
      rendererSha256 = sha256File(pathCheck.resolvedPath);
    }
  }

  const mainHookRel = manifest.entry && manifest.entry.mainHookScript;
  if (mainHookRel) {
    const hookCheck = resolveContainedRelativePath(dir, mainHookRel, {
      mustExist: true,
      label: 'mainHookScript',
    });
    if (!hookCheck.ok) {
      errors.push(hookCheck.error);
    }
  }

  return {
    ok: errors.length === 0,
    command: 'check',
    pluginId: manifest.pluginId || null,
    schemaVersion: manifest.schemaVersion || null,
    rendererSha256,
    errors,
  };
}

function cmdBuildOrPack(targetDir, mode = 'build') {
  const check = cmdCheck(targetDir);
  if (!check.ok) return { ...check, command: mode };
  const dir = path.resolve(targetDir || '.');
  const distDir = path.join(dir, 'dist');
  const distStat = lstatOrNull(distDir);
  if (distStat) {
    if (distStat.isSymbolicLink() || !distStat.isDirectory()) {
      return { ok: false, command: mode, errors: ['dist directory must be a non-symlink directory'] };
    }
  } else {
    fs.mkdirSync(distDir, { recursive: true });
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'addon-manifest.json'), 'utf8'));
  const rendererRel = manifest.entry && manifest.entry.rendererScript;
  const outManifest = {
    ...manifest,
    integrity: {
      ...(manifest.integrity || {}),
      rendererSha256: check.rendererSha256,
    },
  };
  const outManifestCheck = resolveContainedRelativePath(distDir, 'addon-manifest.json', {
    mustExist: false,
    label: 'dist addon-manifest.json',
  });
  if (!outManifestCheck.ok) {
    return { ok: false, command: mode, errors: [outManifestCheck.error] };
  }
  fs.writeFileSync(outManifestCheck.resolvedPath, JSON.stringify(outManifest, null, 2) + '\n', 'utf8');
  if (rendererRel) {
    const srcCheck = resolveContainedRelativePath(dir, rendererRel, {
      mustExist: true,
      label: 'rendererScript',
    });
    const dstCheck = resolveContainedRelativePath(distDir, rendererRel, {
      mustExist: false,
      label: 'dist rendererScript',
    });
    if (!srcCheck.ok || !dstCheck.ok) {
      return {
        ok: false,
        command: mode,
        errors: [srcCheck.error || dstCheck.error],
      };
    }
    fs.mkdirSync(path.dirname(dstCheck.resolvedPath), { recursive: true });
    fs.copyFileSync(srcCheck.resolvedPath, dstCheck.resolvedPath);
  }
  const shaCheck = resolveContainedRelativePath(distDir, 'SHA256SUMS.txt', {
    mustExist: false,
    label: 'dist SHA256SUMS.txt',
  });
  if (!shaCheck.ok) {
    return { ok: false, command: mode, errors: [shaCheck.error] };
  }
  const shaPath = shaCheck.resolvedPath;
  const lines = [];
  if (check.rendererSha256 && rendererRel) {
    lines.push(`${check.rendererSha256}  ${rendererRel}`);
  }
  lines.push(`${sha256File(path.join(distDir, 'addon-manifest.json'))}  addon-manifest.json`);
  fs.writeFileSync(shaPath, lines.join('\n') + '\n', 'utf8');
  return {
    ok: true,
    command: mode,
    distDir,
    pluginId: manifest.pluginId,
    rendererSha256: check.rendererSha256,
  };
}

function runSdkCli(argv = process.argv.slice(2)) {
  const [cmd, arg1, arg2] = argv;
  if (!cmd || cmd === '--help' || cmd === '-h') {
    return {
      ok: true,
      usage: 'ag-addon <init|check|dev|build|pack> [dir] [pluginId]',
    };
  }
  if (cmd === 'init') return cmdInit(arg1 || '.', arg2 || 'my-addon');
  if (cmd === 'check') return cmdCheck(arg1 || '.');
  if (cmd === 'dev') return { ...cmdCheck(arg1 || '.'), command: 'dev', watchReady: true };
  if (cmd === 'build' || cmd === 'pack') return cmdBuildOrPack(arg1 || '.', cmd);
  return { ok: false, errors: [`Unknown command: ${cmd}`] };
}

if (require.main === module) {
  const res = runSdkCli(process.argv.slice(2));
  process.stdout.write(JSON.stringify(res, null, 2) + '\n');
  if (!res.ok) process.exitCode = 1;
}

module.exports = {
  resolveContainedRelativePath,
  scanUnsafeSinksAst,
  cmdInit,
  cmdCheck,
  cmdBuildOrPack,
  runSdkCli,
};
