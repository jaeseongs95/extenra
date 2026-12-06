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
  'parseFromString',
]);
const FORBIDDEN_DOC_METHODS = new Set(['write', 'writeln']);
const FORBIDDEN_CALL_NAMES = new Set(['eval', 'Function']);
const FORBIDDEN_WORKER_NAMES = new Set(['Worker', 'SharedWorker']);
const FORBIDDEN_CREATE_TAGS = new Set(['script', 'iframe', 'object', 'embed']);
const TIMER_CALL_NAMES = new Set(['setTimeout', 'setInterval']);
const META_CALL_NAMES = new Set(['call', 'apply', 'bind']);
const REFLECT_DANGEROUS_METHODS = new Set([
  'get',
  'set',
  'apply',
  'construct',
  'getOwnPropertyDescriptor',
  'defineProperty',
]);
const DESCRIPTOR_CALL_NAMES = new Set(['getOwnPropertyDescriptor', 'defineProperty']);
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
const WIN_RESERVED_ENTRY_BASE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function isReservedWinEntrySegment(rawSeg) {
  let end = rawSeg.length;
  while (end > 0 && (rawSeg[end - 1] === '.' || rawSeg[end - 1] === ' ')) end -= 1;
  const dotPos = rawSeg.slice(0, end).indexOf('.');
  let baseEnd = dotPos === -1 ? end : dotPos;
  while (baseEnd > 0 && (rawSeg[baseEnd - 1] === '.' || rawSeg[baseEnd - 1] === ' ')) baseEnd -= 1;
  return WIN_RESERVED_ENTRY_BASE_RE.test(rawSeg.slice(0, baseEnd));
}

function resolveContainedRelativePath(rootDir, rawRelPath, { mustExist = true, label = 'entry' } = {}) {
  if (typeof rawRelPath !== 'string' || !rawRelPath.trim()) {
    return { ok: false, error: `Invalid ${label} path: empty` };
  }
  const rel = rawRelPath.trim();
  if (
    rel.includes('\0') ||
    rel.includes(':') ||
    rel.includes('\\') ||
    path.isAbsolute(rel)
  ) {
    return { ok: false, error: `Forbidden ${label} path (must be relative POSIX path inside addon root): ${rel}` };
  }
  const segments = rel.split('/');
  if (segments.some((seg) => !seg || seg === '.' || seg === '..' || isReservedWinEntrySegment(seg))) {
    return { ok: false, error: `Path traversal segment or reserved name forbidden in ${label}: ${rel}` };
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

function isDangerousDescriptorProp(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return isForbiddenSinkName(trimmed) || lower === 'srcdoc' || lower.startsWith('on');
}

const MAX_CONST_CANDIDATES_PER_VAR = 16;
const GLOBAL_OBJ_NAMES = new Set(['globalThis', 'window', 'self', 'global']);
const STRING_SPECIAL_METHODS = new Set(['fromCharCode', 'fromCodePoint', 'raw']);

function createScannerState() {
  return {
    constMap: new Map(),
    reflectAliases: new Set(['Reflect']),
    stringCtorAliases: new Set(['String']),
    specialFnAliases: new Map(),
  };
}

function asScannerState(stateOrMap) {
  if (!stateOrMap) return null;
  if (stateOrMap instanceof Map) {
    return {
      constMap: stateOrMap,
      reflectAliases: new Set(['Reflect']),
      stringCtorAliases: new Set(['String']),
      specialFnAliases: new Map(),
    };
  }
  return stateOrMap;
}

function getConstCandidateList(stateOrMap, name) {
  const st = asScannerState(stateOrMap);
  const constMap = st && st.constMap;
  if (!constMap || typeof name !== 'string' || !constMap.has(name)) return [];
  const raw = constMap.get(name);
  if (raw instanceof Set) return Array.from(raw);
  if (typeof raw === 'string') return [raw];
  return [];
}

function getSpecialFnTagList(state, name) {
  const st = asScannerState(state);
  if (!st || !st.specialFnAliases || typeof name !== 'string' || !st.specialFnAliases.has(name)) return [];
  const raw = st.specialFnAliases.get(name);
  return raw instanceof Set ? Array.from(raw) : [];
}

function createEmptyBindingTuple() {
  return { constVals: [], isReflect: false, isStringCtor: false, specialTags: [] };
}

function mergeTupleIntoMap(map, name, tuple) {
  if (!name || !tuple) return;
  const hasConst = Array.isArray(tuple.constVals) && tuple.constVals.length > 0;
  const hasTags = Array.isArray(tuple.specialTags) && tuple.specialTags.length > 0;
  if (!hasConst && !tuple.isReflect && !tuple.isStringCtor && !hasTags) return;
  let rec = map.get(name);
  if (!rec) {
    rec = { constVals: new Set(), isReflect: false, isStringCtor: false, specialTags: new Set() };
    map.set(name, rec);
  }
  if (hasConst) {
    for (let i = 0; i < tuple.constVals.length && rec.constVals.size < MAX_CONST_CANDIDATES_PER_VAR; i += 1) {
      rec.constVals.add(tuple.constVals[i]);
    }
  }
  if (tuple.isReflect) rec.isReflect = true;
  if (tuple.isStringCtor) rec.isStringCtor = true;
  if (hasTags) {
    for (let i = 0; i < tuple.specialTags.length; i += 1) {
      rec.specialTags.add(tuple.specialTags[i]);
    }
  }
}

function storedRecToTuple(rec) {
  return {
    constVals: Array.from(rec.constVals),
    isReflect: Boolean(rec.isReflect),
    isStringCtor: Boolean(rec.isStringCtor),
    specialTags: Array.from(rec.specialTags),
  };
}

function combineCandidateLists(leftList, rightList, limit = MAX_CONST_CANDIDATES_PER_VAR) {
  if (!Array.isArray(leftList) || !Array.isArray(rightList) || leftList.length === 0 || rightList.length === 0) {
    return [];
  }
  const out = [];
  const seen = new Set();
  for (let i = 0; i < leftList.length; i += 1) {
    for (let j = 0; j < rightList.length; j += 1) {
      const val = leftList[i] + rightList[j];
      if (!seen.has(val)) {
        seen.add(val);
        out.push(val);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

function dedupeStrings(arr, limit = MAX_CONST_CANDIDATES_PER_VAR) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v === 'string' && !seen.has(v)) {
      seen.add(v);
      out.push(v);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function isGlobalObjectNode(node, state = null) {
  const obj = unwrapEffectiveCallee(node);
  if (!obj || typeof obj !== 'object') return false;
  if (obj.type === 'Identifier' && GLOBAL_OBJ_NAMES.has(obj.name)) return true;
  if (obj.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(obj, state).some((p) => GLOBAL_OBJ_NAMES.has(p));
  }
  return false;
}

function isStringCtorNode(node, state = null) {
  const st = asScannerState(state);
  const obj = unwrapEffectiveCallee(node);
  if (!obj || typeof obj !== 'object') return false;
  if (obj.type === 'Identifier') {
    return obj.name === 'String' || Boolean(st && st.stringCtorAliases && st.stringCtorAliases.has(obj.name));
  }
  if (obj.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(obj, st).includes('String');
  }
  return false;
}

function resolveAstSpecialFnTags(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  const st = asScannerState(state);
  const eff = unwrapEffectiveCallee(node);
  if (!eff || typeof eff !== 'object') return [];
  if (eff.type === 'Identifier') {
    return getSpecialFnTagList(st, eff.name);
  }
  if (eff.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(eff, st);
    const obj = unwrapEffectiveCallee(eff.object);
    const out = [];
    if (isStringCtorNode(obj, st)) {
      for (let i = 0; i < props.length; i += 1) {
        if (STRING_SPECIAL_METHODS.has(props[i])) out.push(`String.${props[i]}`);
      }
    }
    if (isReflectNode(obj, st)) {
      for (let i = 0; i < props.length; i += 1) {
        if (REFLECT_DANGEROUS_METHODS.has(props[i])) out.push(`Reflect.${props[i]}`);
      }
    }
    return dedupeStrings(out);
  }
  if (eff.type === 'ConditionalExpression') {
    return dedupeStrings([
      ...resolveAstSpecialFnTags(eff.consequent, st, depth + 1),
      ...resolveAstSpecialFnTags(eff.alternate, st, depth + 1),
    ]);
  }
  if (eff.type === 'LogicalExpression' && (eff.operator === '||' || eff.operator === '??' || eff.operator === '&&')) {
    return dedupeStrings([
      ...resolveAstSpecialFnTags(eff.left, st, depth + 1),
      ...resolveAstSpecialFnTags(eff.right, st, depth + 1),
    ]);
  }
  if (eff.type === 'AssignmentExpression' && eff.right) {
    return resolveAstSpecialFnTags(eff.right, st, depth + 1);
  }
  return [];
}

function extractAstNumericCodePoints(args, depth = 0) {
  if (!Array.isArray(args) || args.length === 0 || depth > 8) return null;
  const codes = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg || typeof arg !== 'object') return null;
    if (arg.type === 'SpreadElement') {
      const spreadArr = unwrapEffectiveCallee(arg.argument);
      if (!spreadArr || spreadArr.type !== 'ArrayExpression') return null;
      const nested = extractAstNumericCodePoints(extractAstArrayArgs(spreadArr), depth + 1);
      if (!nested) return null;
      for (let j = 0; j < nested.length; j += 1) codes.push(nested[j]);
      continue;
    }
    const target = arg.type === 'UnaryExpression' && arg.operator === '+' ? arg.argument : arg;
    if (!target || target.type !== 'Literal' || typeof target.value !== 'number' || !Number.isInteger(target.value)) {
      return null;
    }
    if (target.value < 0 || target.value > 0x10ffff) return null;
    codes.push(target.value);
  }
  return codes.length > 0 ? codes : null;
}

function evalAstTemplateQuasis(quasi, state, depth, useRaw = false) {
  if (!quasi || !Array.isArray(quasi.quasis)) return [];
  let acc = [''];
  for (let i = 0; i < quasi.quasis.length; i += 1) {
    const qVal = quasi.quasis[i].value || {};
    const seg = useRaw ? String(qVal.raw || '') : String(qVal.cooked || '');
    acc = combineCandidateLists(acc, [seg]);
    if (Array.isArray(quasi.expressions) && i < quasi.expressions.length) {
      const parts = evalStaticStringCandidates(quasi.expressions[i], state, depth + 1);
      if (parts.length === 0) return [];
      acc = combineCandidateLists(acc, parts);
    }
  }
  return acc;
}

function evalAstStringCallCandidates(node, state, depth) {
  const callee = unwrapEffectiveCallee(node.callee);
  if (!callee) return [];
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const calleeTags = resolveAstSpecialFnTags(callee, state, depth + 1);
  if (calleeTags.includes('String.fromCharCode') || calleeTags.includes('String.fromCodePoint')) {
    const codes = extractAstNumericCodePoints(safeArgs);
    return codes ? [String.fromCodePoint(...codes)] : [];
  }
  if (callee.type !== 'MemberExpression') return [];
  const props = extractMemberPropertyCandidates(callee, state);
  const obj = unwrapEffectiveCallee(callee.object);
  if (props.includes('join') && obj && obj.type === 'ArrayExpression' && Array.isArray(obj.elements)) {
    const seps = safeArgs.length > 0 ? evalStaticStringCandidates(safeArgs[0], state, depth + 1) : [','];
    if (seps.length === 0) return [];
    const elems = extractAstArrayArgs(obj);
    const out = [];
    for (let s = 0; s < seps.length; s += 1) {
      let sepAcc = [''];
      let ok = true;
      for (let i = 0; i < elems.length; i += 1) {
        const itemVals = evalStaticStringCandidates(elems[i], state, depth + 1);
        if (itemVals.length === 0) {
          ok = false;
          break;
        }
        if (i > 0) sepAcc = combineCandidateLists(sepAcc, [seps[s]]);
        sepAcc = combineCandidateLists(sepAcc, itemVals);
      }
      if (ok) {
        for (let k = 0; k < sepAcc.length; k += 1) out.push(sepAcc[k]);
      }
    }
    return dedupeStrings(out);
  }
  if (props.includes('call') || props.includes('apply')) {
    const objTags = resolveAstSpecialFnTags(obj, state, depth + 1);
    if (objTags.includes('String.fromCharCode') || objTags.includes('String.fromCodePoint')) {
      const forwarded = props.includes('apply') ? extractAstArrayArgs(safeArgs[1]) : safeArgs.slice(1);
      const codes = extractAstNumericCodePoints(forwarded);
      return codes ? [String.fromCodePoint(...codes)] : [];
    }
  }
  return [];
}

function evalStaticStringCandidates(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  const st = asScannerState(state);
  if (node.type === 'ChainExpression' && node.expression) {
    return evalStaticStringCandidates(node.expression, st, depth + 1);
  }
  if (node.type === 'Literal' && typeof node.value === 'string') return [node.value];
  if (node.type === 'Identifier') {
    return getConstCandidateList(st, node.name);
  }
  if (node.type === 'ConditionalExpression') {
    return dedupeStrings([
      ...evalStaticStringCandidates(node.consequent, st, depth + 1),
      ...evalStaticStringCandidates(node.alternate, st, depth + 1),
    ]);
  }
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '??' || node.operator === '&&')) {
    return dedupeStrings([
      ...evalStaticStringCandidates(node.left, st, depth + 1),
      ...evalStaticStringCandidates(node.right, st, depth + 1),
    ]);
  }
  if (node.type === 'AssignmentExpression' && node.right) {
    if (node.operator === '=') {
      return evalStaticStringCandidates(node.right, st, depth + 1);
    }
    if (node.operator === '+=' && node.left && node.left.type === 'Identifier') {
      return combineCandidateLists(
        getConstCandidateList(st, node.left.name),
        evalStaticStringCandidates(node.right, st, depth + 1)
      );
    }
    if (node.operator === '||=' || node.operator === '??=' || node.operator === '&&=') {
      const leftList = node.left && node.left.type === 'Identifier' ? getConstCandidateList(st, node.left.name) : [];
      return dedupeStrings([...leftList, ...evalStaticStringCandidates(node.right, st, depth + 1)]);
    }
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return evalStaticStringCandidates(node.expressions[node.expressions.length - 1], st, depth + 1);
  }
  if (node.type === 'TemplateLiteral') {
    return evalAstTemplateQuasis(node, st, depth, false);
  }
  if (node.type === 'TaggedTemplateExpression') {
    if (resolveAstSpecialFnTags(node.tag, st, depth + 1).includes('String.raw')) {
      return evalAstTemplateQuasis(node.quasi, st, depth, true);
    }
    return [];
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticStringCandidates(node.left, st, depth + 1);
    const right = evalStaticStringCandidates(node.right, st, depth + 1);
    return combineCandidateLists(left, right);
  }
  if (node.type === 'CallExpression') {
    return evalAstStringCallCandidates(node, st, depth);
  }
  return [];
}

function evalStaticStringNode(node, state = null) {
  const list = evalStaticStringCandidates(node, state);
  return list.length > 0 ? list[0] : null;
}

function extractMemberPropertyCandidates(node, state = null) {
  if (!node || node.type !== 'MemberExpression') return [];
  if (!node.computed && node.property && node.property.type === 'Identifier') {
    return [node.property.name];
  }
  if (node.computed) {
    return evalStaticStringCandidates(node.property, state);
  }
  return [];
}

function isDocumentNode(node, state = null) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier' && node.name === 'document') return true;
  if (node.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(node, state).includes('document');
  }
  return false;
}

function isReflectNode(node, state = null) {
  const st = asScannerState(state);
  const effective = unwrapEffectiveCallee(node);
  if (!effective || typeof effective !== 'object') return false;
  if (effective.type === 'Identifier') {
    return effective.name === 'Reflect' || Boolean(st && st.reflectAliases && st.reflectAliases.has(effective.name));
  }
  if (effective.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(effective, st).includes('Reflect');
  }
  return false;
}

function checkAstMemberNode(node, violations, state = null) {
  const props = extractMemberPropertyCandidates(node, state);
  for (let i = 0; i < props.length; i += 1) {
    const prop = props[i];
    if (FORBIDDEN_DOM_PROPS.has(prop)) {
      violations.push(`Forbidden DOM HTML sink: ${prop}`);
    }
    if (FORBIDDEN_DOC_METHODS.has(prop) && isDocumentNode(node.object, state)) {
      violations.push(`Forbidden document.${prop} sink`);
    }
    if (FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop)) {
      violations.push(`Forbidden dynamic code sink member: ${prop}`);
    }
    if (prop === 'constructor') {
      violations.push('Forbidden constructor escape sink');
    }
  }
}

function unwrapEffectiveCallee(node) {
  let cur = node;
  while (cur && typeof cur === 'object') {
    if (cur.type === 'ChainExpression') {
      cur = cur.expression;
    } else if (cur.type === 'SequenceExpression' && Array.isArray(cur.expressions) && cur.expressions.length > 0) {
      cur = cur.expressions[cur.expressions.length - 1];
    } else {
      break;
    }
  }
  return cur;
}

function getCalleeMethodCandidates(callee, constMap = null) {
  const effective = unwrapEffectiveCallee(callee);
  if (!effective) return [];
  if (effective.type === 'Identifier') return [effective.name];
  if (effective.type === 'MemberExpression') return extractMemberPropertyCandidates(effective, constMap);
  return [];
}

function checkAstDomCallArgs(methodName, args, violations, constMap = null) {
  if (!methodName || !Array.isArray(args) || args.length === 0) return;
  if (methodName === 'createElement' || methodName === 'createElementNS') {
    const tagArg = methodName === 'createElementNS' ? args[1] : args[0];
    const tagVals = evalStaticStringCandidates(tagArg, constMap);
    for (let i = 0; i < tagVals.length; i += 1) {
      const norm = tagVals[i].trim().toLowerCase();
      if (FORBIDDEN_CREATE_TAGS.has(norm)) {
        violations.push(`Forbidden DOM element creation sink: ${methodName}(${norm})`);
      }
    }
    return;
  }
  if (methodName === 'setAttribute' || methodName === 'setAttributeNS') {
    const attrArg = methodName === 'setAttributeNS' ? args[1] : args[0];
    const attrVals = evalStaticStringCandidates(attrArg, constMap);
    for (let i = 0; i < attrVals.length; i += 1) {
      const lower = attrVals[i].trim().toLowerCase();
      if (lower.startsWith('on') || lower === 'srcdoc') {
        violations.push(`Forbidden attribute sink: ${methodName}(${lower})`);
      }
    }
    return;
  }
  if (DESCRIPTOR_CALL_NAMES.has(methodName) && args.length >= 2) {
    const propVals = evalStaticStringCandidates(args[1], constMap);
    for (let i = 0; i < propVals.length; i += 1) {
      if (isDangerousDescriptorProp(propVals[i])) {
        violations.push(`Forbidden descriptor sink: ${methodName}(${propVals[i]})`);
      }
    }
  }
}

function checkIndirectTargetName(target, violations, labelPrefix = 'indirect') {
  if (!target) return;
  if (FORBIDDEN_CALL_NAMES.has(target) || FORBIDDEN_WORKER_NAMES.has(target)) {
    violations.push(`Forbidden ${labelPrefix} dynamic code sink: ${target}`);
  }
  if (FORBIDDEN_DOC_METHODS.has(target)) {
    violations.push(`Forbidden ${labelPrefix} document.${target} sink`);
  }
}

function extractAstArrayArgs(arrNode, depth = 0) {
  if (!arrNode || arrNode.type !== 'ArrayExpression' || !Array.isArray(arrNode.elements) || depth > 8) return [];
  const out = [];
  for (let i = 0; i < arrNode.elements.length; i += 1) {
    const el = arrNode.elements[i];
    if (el && el.type === 'SpreadElement' && el.argument && el.argument.type === 'ArrayExpression') {
      const spreadItems = extractAstArrayArgs(el.argument, depth + 1);
      for (let j = 0; j < spreadItems.length; j += 1) out.push(spreadItems[j]);
    } else {
      out.push(el);
    }
  }
  return out;
}

function checkAstResolvedCall(targetName, args, violations, labelPrefix = 'indirect', constMap = null) {
  if (!targetName) return;
  checkIndirectTargetName(targetName, violations, labelPrefix);
  checkAstTimerArgs(targetName, args, violations, constMap);
  checkAstDomCallArgs(targetName, args, violations, constMap);
}

function checkAstTimerArgs(methodName, args, violations, constMap = null) {
  if (!methodName || !TIMER_CALL_NAMES.has(methodName) || !Array.isArray(args) || args.length === 0) return;
  const firstArg = args[0];
  if (evalStaticStringCandidates(firstArg, constMap).length > 0 || (firstArg && firstArg.type === 'TemplateLiteral')) {
    violations.push(`Forbidden string timer sink: ${methodName}`);
  }
}

function checkAstChainedMetaCall(metaOp, targetNode, rawArgs, violations, labelPrefix, constMap = null) {
  if (!META_CALL_NAMES.has(metaOp)) return;
  const chainedTargets = getCalleeMethodCandidates(targetNode, constMap);
  const chainedArgs = metaOp === 'apply' ? extractAstArrayArgs(rawArgs[1]) : rawArgs.slice(1);
  for (let i = 0; i < chainedTargets.length; i += 1) {
    checkAstResolvedCall(chainedTargets[i], chainedArgs, violations, labelPrefix, constMap);
  }
}

function checkAstReflectCall(prop, safeArgs, violations, constMap = null) {
  if (prop === 'apply') {
    const targets = safeArgs[0] ? getCalleeMethodCandidates(safeArgs[0], constMap) : [];
    const arrArgs = extractAstArrayArgs(safeArgs[2]);
    for (let i = 0; i < targets.length; i += 1) {
      const target = targets[i];
      if (META_CALL_NAMES.has(target)) {
        const directTargets = safeArgs[1] ? getCalleeMethodCandidates(safeArgs[1], constMap) : [];
        if (directTargets.length > 0) {
          checkAstChainedMetaCall(target, safeArgs[1], arrArgs, violations, 'Reflect.apply', constMap);
        } else {
          const innerTargets = getCalleeMethodCandidates(arrArgs[0], constMap);
          const innerArgs = target === 'apply' ? extractAstArrayArgs(arrArgs[2]) : arrArgs.slice(2);
          for (let j = 0; j < innerTargets.length; j += 1) {
            checkAstResolvedCall(innerTargets[j], innerArgs, violations, 'Reflect.apply', constMap);
          }
        }
      } else {
        checkAstResolvedCall(target, arrArgs, violations, 'Reflect.apply', constMap);
      }
    }
    return true;
  }
  if (prop === 'construct') {
    const ctorNames = safeArgs[0] ? getCalleeMethodCandidates(safeArgs[0], constMap) : [];
    for (let i = 0; i < ctorNames.length; i += 1) {
      const ctorName = ctorNames[i];
      checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
      if (ctorName === 'constructor') {
        violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
      }
    }
    return true;
  }
  if (prop === 'get' || prop === 'set') {
    const keyNames = evalStaticStringCandidates(safeArgs[1], constMap);
    for (let i = 0; i < keyNames.length; i += 1) {
      if (isForbiddenSinkName(keyNames[i])) {
        violations.push(`Forbidden Reflect.${prop} dynamic code sink: ${keyNames[i]}`);
      }
    }
    return true;
  }
  if (DESCRIPTOR_CALL_NAMES.has(prop)) {
    const keyNames = evalStaticStringCandidates(safeArgs[1], constMap);
    for (let i = 0; i < keyNames.length; i += 1) {
      if (isDangerousDescriptorProp(keyNames[i])) {
        violations.push(`Forbidden Reflect.${prop} descriptor sink: ${keyNames[i]}`);
      }
    }
    return true;
  }
  return false;
}

function checkAstBindChain(outerNode, violations, constMap = null) {
  const outerCallee = unwrapEffectiveCallee(outerNode.callee);
  const outerIsMetaMember =
    outerCallee &&
    outerCallee.type === 'MemberExpression' &&
    extractMemberPropertyCandidates(outerCallee, constMap).some((p) => META_CALL_NAMES.has(p));
  const layers = [];
  let cur = outerIsMetaMember ? outerNode : outerCallee;
  let hops = 0;
  while (cur && cur.type === 'CallExpression' && hops < 16) {
    const innerCallee = unwrapEffectiveCallee(cur.callee);
    if (!innerCallee || innerCallee.type !== 'MemberExpression') break;
    const ops = extractMemberPropertyCandidates(innerCallee, constMap);
    const op = ops.find((p) => META_CALL_NAMES.has(p));
    if (!op) break;
    layers.push({ op, args: Array.isArray(cur.arguments) ? cur.arguments : [], baseObj: innerCallee.object });
    cur = unwrapEffectiveCallee(innerCallee.object);
    hops += 1;
  }
  if (layers.length === 0) return;
  layers.reverse();

  let rootTargets = getCalleeMethodCandidates(layers[0].baseObj, constMap);
  let metaMode = null;
  let needsThisArg = false;
  let accumArgs = [];
  for (let i = 0; i < layers.length; i += 1) {
    const { op, args } = layers[i];
    const metaRoot = rootTargets.find((rt) => META_CALL_NAMES.has(rt));
    if (metaRoot && (op === 'bind' || op === 'call' || op === 'apply')) {
      metaMode = metaRoot;
      const opArgs = op === 'apply' ? extractAstArrayArgs(args[1]) : op === 'call' ? args.slice(1) : args;
      rootTargets = opArgs[0] ? getCalleeMethodCandidates(opArgs[0], constMap) : [];
      if (opArgs.length >= 2) {
        accumArgs = accumArgs.concat(opArgs.slice(2));
        needsThisArg = false;
      } else {
        needsThisArg = metaMode === 'call' || metaMode === 'apply';
      }
      continue;
    }
    if (op === 'bind') {
      accumArgs = accumArgs.concat(args.slice(1));
    } else if (op === 'call') {
      for (let t = 0; t < rootTargets.length; t += 1) {
        checkAstResolvedCall(rootTargets[t], accumArgs.concat(args.slice(1)), violations, 'chained indirect', constMap);
      }
      rootTargets = [];
    } else if (op === 'apply') {
      for (let t = 0; t < rootTargets.length; t += 1) {
        checkAstResolvedCall(rootTargets[t], accumArgs.concat(extractAstArrayArgs(args[1])), violations, 'chained indirect', constMap);
      }
      rootTargets = [];
    }
  }
  if (rootTargets.length === 0 || outerIsMetaMember) return;
  const outerArgs = Array.isArray(outerNode.arguments) ? outerNode.arguments : [];
  let forwarded = outerArgs;
  if (metaMode === 'apply') {
    const arrNode = needsThisArg ? outerArgs[1] : outerArgs[0];
    forwarded = extractAstArrayArgs(arrNode);
  } else if (metaMode === 'call') {
    forwarded = needsThisArg ? outerArgs.slice(1) : outerArgs;
  }
  for (let t = 0; t < rootTargets.length; t += 1) {
    checkAstResolvedCall(rootTargets[t], accumArgs.concat(forwarded), violations, 'delayed bind', constMap);
  }
}

function checkAstIndirectCall(callee, args, violations, state = null) {
  const st = asScannerState(state);
  const effective = unwrapEffectiveCallee(callee);
  if (!effective) return;
  const safeArgs = Array.isArray(args) ? args : [];
  const directTags = resolveAstSpecialFnTags(effective, st);
  let handledDirect = false;
  for (let i = 0; i < directTags.length; i += 1) {
    if (directTags[i].startsWith('Reflect.')) {
      if (checkAstReflectCall(directTags[i].slice('Reflect.'.length), safeArgs, violations, st)) {
        handledDirect = true;
      }
    }
  }
  if (handledDirect || effective.type !== 'MemberExpression') return;
  const props = extractMemberPropertyCandidates(effective, st);
  const obj = unwrapEffectiveCallee(effective.object);
  if (isReflectNode(obj, st)) {
    let handled = false;
    for (let i = 0; i < props.length; i += 1) {
      if (checkAstReflectCall(props[i], safeArgs, violations, st)) {
        handled = true;
      }
    }
    if (handled) return;
  }
  const metaProp = props.find((p) => META_CALL_NAMES.has(p));
  if (!metaProp) return;
  const forwardedArgs = metaProp === 'apply' ? extractAstArrayArgs(safeArgs[1]) : safeArgs.slice(1);
  const objTags = resolveAstSpecialFnTags(obj, st);
  for (let i = 0; i < objTags.length; i += 1) {
    if (objTags[i].startsWith('Reflect.')) {
      checkAstReflectCall(objTags[i].slice('Reflect.'.length), forwardedArgs, violations, st);
    }
  }
  const targets = getCalleeMethodCandidates(effective.object, st);
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    if (META_CALL_NAMES.has(target)) {
      checkAstChainedMetaCall(target, safeArgs[0], forwardedArgs, violations, 'chained indirect', st);
    } else {
      checkAstResolvedCall(target, forwardedArgs, violations, 'indirect', st);
    }
  }
}

function checkAstCallNode(node, violations, state = null) {
  const st = asScannerState(state);
  const rawCallee = node.callee;
  const callee = unwrapEffectiveCallee(rawCallee);
  if (!callee) return;
  const wasSequence = Boolean(
    rawCallee &&
    (rawCallee.type === 'SequenceExpression' ||
      (rawCallee.type === 'ChainExpression' && rawCallee.expression && rawCallee.expression.type === 'SequenceExpression'))
  );
  if (callee.type === 'Identifier' && (FORBIDDEN_CALL_NAMES.has(callee.name) || FORBIDDEN_WORKER_NAMES.has(callee.name))) {
    violations.push(wasSequence ? `Forbidden indirect dynamic code sink: ${callee.name}` : `Forbidden dynamic code sink: ${callee.name}`);
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callee, st).includes('constructor')) {
    violations.push('Forbidden constructor() dynamic code sink');
  } else if (
    callee.type === 'CallExpression' ||
    (callee.type === 'MemberExpression' &&
      extractMemberPropertyCandidates(callee, st).some((p) => META_CALL_NAMES.has(p)) &&
      unwrapEffectiveCallee(callee.object) &&
      unwrapEffectiveCallee(callee.object).type === 'CallExpression')
  ) {
    checkAstBindChain(node, violations, st);
  }
  const methodNames = getCalleeMethodCandidates(callee, st);
  for (let i = 0; i < methodNames.length; i += 1) {
    checkAstTimerArgs(methodNames[i], node.arguments, violations, st);
    checkAstDomCallArgs(methodNames[i], node.arguments, violations, st);
  }
  checkAstIndirectCall(callee, node.arguments, violations, st);
}

function isNonValueIdentPosition(parent, parentKey) {
  if (!parent) return false;
  if (parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) return true;
  if (parent.type === 'Property' && parentKey === 'key' && !parent.computed && !parent.shorthand) return true;
  if (parent.type === 'MethodDefinition' && parentKey === 'key' && !parent.computed) return true;
  if (parent.type === 'LabeledStatement' && parentKey === 'label') return true;
  return false;
}

function isForbiddenSinkName(name) {
  return (
    FORBIDDEN_CALL_NAMES.has(name) ||
    FORBIDDEN_WORKER_NAMES.has(name) ||
    FORBIDDEN_DOM_PROPS.has(name) ||
    FORBIDDEN_DOC_METHODS.has(name) ||
    TIMER_CALL_NAMES.has(name) ||
    name === 'createElement' ||
    name === 'createElementNS' ||
    name === 'setAttribute' ||
    name === 'setAttributeNS' ||
    name === 'constructor'
  );
}

function checkAstObjectPattern(node, violations, { isReflectTarget = false, state = null } = {}) {
  if (!Array.isArray(node.properties)) return;
  for (let i = 0; i < node.properties.length; i += 1) {
    const prop = node.properties[i];
    if (!prop || prop.type !== 'Property') continue;
    const keyNames = extractPatternPropKeys(prop, state);
    for (let j = 0; j < keyNames.length; j += 1) {
      const keyName = keyNames[j];
      if (isForbiddenSinkName(keyName)) {
        violations.push(`Forbidden destructuring dynamic code sink: ${keyName}`);
      } else if (isReflectTarget && REFLECT_DANGEROUS_METHODS.has(keyName)) {
        violations.push(`Forbidden Reflect destructuring sink: ${keyName}`);
      }
    }
  }
}

function checkAstTaggedTemplate(node, violations, state = null) {
  const tag = unwrapEffectiveCallee(node.tag);
  const tagNames = getCalleeMethodCandidates(tag, state);
  if (tag && tag.type === 'MemberExpression' && extractMemberPropertyCandidates(tag, state).includes('constructor')) {
    violations.push('Forbidden tagged template constructor sink');
    return;
  }
  if (tagNames.length === 0) return;
  const quasi = node.quasi;
  const rawFirst =
    quasi && Array.isArray(quasi.quasis) && quasi.quasis[0] && quasi.quasis[0].value
      ? String(quasi.quasis[0].value.cooked || quasi.quasis[0].value.raw || '')
      : '';
  const staticFull = quasi ? evalStaticStringNode(quasi, state) : null;
  const argStr = staticFull !== null ? staticFull : rawFirst;
  for (let i = 0; i < tagNames.length; i += 1) {
    const tagName = tagNames[i];
    checkIndirectTargetName(tagName, violations, 'tagged template');
    if (TIMER_CALL_NAMES.has(tagName)) {
      violations.push(`Forbidden string timer sink: ${tagName}`);
    }
    if (argStr) {
      const synthNode = { type: 'Literal', value: argStr };
      checkAstDomCallArgs(tagName, [synthNode, synthNode], violations, state);
    }
  }
}

function markAllNestedObjectPatterns(pattern, reflectPatterns, depth = 0) {
  if (!pattern || typeof pattern !== 'object' || depth > 16) return;
  if (pattern.type === 'ObjectPattern') {
    reflectPatterns.add(pattern);
    if (Array.isArray(pattern.properties)) {
      for (let i = 0; i < pattern.properties.length; i += 1) {
        const prop = pattern.properties[i];
        if (prop && prop.type === 'Property') {
          markAllNestedObjectPatterns(prop.value, reflectPatterns, depth + 1);
        }
      }
    }
  } else if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
    for (let i = 0; i < pattern.elements.length; i += 1) {
      markAllNestedObjectPatterns(pattern.elements[i], reflectPatterns, depth + 1);
    }
  } else if (pattern.type === 'AssignmentPattern') {
    markAllNestedObjectPatterns(pattern.left, reflectPatterns, depth + 1);
  }
}

function extractPatternPropKeys(prop, state = null) {
  if (!prop || prop.type !== 'Property') return [];
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
    return [prop.key.name];
  }
  if (prop.key) {
    return evalStaticStringCandidates(prop.key, state);
  }
  return [];
}

function markReflectPatterns(lhs, rhs, state, reflectPatterns, depth = 0) {
  if (!lhs || !rhs || depth > 16) return;
  const effRhs = unwrapEffectiveCallee(rhs);
  if (isReflectNode(effRhs, state)) {
    markAllNestedObjectPatterns(lhs, reflectPatterns, depth);
    return;
  }
  if (lhs.type === 'AssignmentPattern') {
    markReflectPatterns(lhs.left, effRhs, state, reflectPatterns, depth + 1);
    return;
  }
  if (lhs.type === 'ObjectPattern' && isGlobalObjectNode(effRhs, state) && Array.isArray(lhs.properties)) {
    for (let i = 0; i < lhs.properties.length; i += 1) {
      const lp = lhs.properties[i];
      if (extractPatternPropKeys(lp, state).includes('Reflect')) {
        markAllNestedObjectPatterns(lp.value, reflectPatterns, depth + 1);
      }
    }
    return;
  }
  if (lhs.type === 'ObjectPattern' && effRhs && effRhs.type === 'ObjectExpression' && Array.isArray(lhs.properties) && Array.isArray(effRhs.properties)) {
    for (let i = 0; i < lhs.properties.length; i += 1) {
      const lp = lhs.properties[i];
      const lKeys = extractPatternPropKeys(lp, state);
      if (lKeys.length === 0) continue;
      for (let j = effRhs.properties.length - 1; j >= 0; j -= 1) {
        const rp = effRhs.properties[j];
        const rKeys = extractPatternPropKeys(rp, state);
        if (rKeys.some((rk) => lKeys.includes(rk))) {
          markReflectPatterns(lp.value, rp.value, state, reflectPatterns, depth + 1);
          break;
        }
      }
    }
  } else if (lhs.type === 'ArrayPattern' && effRhs && effRhs.type === 'ArrayExpression' && Array.isArray(lhs.elements) && Array.isArray(effRhs.elements)) {
    const items = extractAstArrayArgs(effRhs);
    const len = Math.min(lhs.elements.length, items.length);
    for (let i = 0; i < len; i += 1) {
      markReflectPatterns(lhs.elements[i], items[i], state, reflectPatterns, depth + 1);
    }
  }
}

function applyBindingTuple(name, tuple, state, preserveExisting = false) {
  if (!name || !state) return;
  const cleanStatic = tuple && Array.isArray(tuple.constVals) ? dedupeStrings(tuple.constVals) : [];
  const cleanTags = tuple && Array.isArray(tuple.specialTags) ? dedupeStrings(tuple.specialTags) : [];
  const isRef = Boolean(tuple && tuple.isReflect);
  const isStr = Boolean(tuple && tuple.isStringCtor);
  if (preserveExisting) {
    if (cleanStatic.length > 0) {
      const merged = dedupeStrings([...getConstCandidateList(state, name), ...cleanStatic]);
      state.constMap.set(name, new Set(merged));
    }
    if (isRef) state.reflectAliases.add(name);
    if (isStr) state.stringCtorAliases.add(name);
    if (cleanTags.length > 0) {
      const mergedTags = dedupeStrings([...getSpecialFnTagList(state, name), ...cleanTags]);
      state.specialFnAliases.set(name, new Set(mergedTags));
    }
    return;
  }
  if (cleanStatic.length > 0) {
    state.constMap.set(name, cleanStatic.length === 1 ? cleanStatic[0] : new Set(cleanStatic));
  } else {
    state.constMap.delete(name);
  }
  if (isRef) state.reflectAliases.add(name);
  else if (name !== 'Reflect') state.reflectAliases.delete(name);
  if (isStr) state.stringCtorAliases.add(name);
  else if (name !== 'String') state.stringCtorAliases.delete(name);
  if (cleanTags.length > 0) {
    state.specialFnAliases.set(name, new Set(cleanTags));
  } else {
    state.specialFnAliases.delete(name);
  }
}

function createScopeFrame(state, kind = 'function') {
  return {
    kind,
    locals: new Set(),
    savedConst: new Map(),
    savedReflect: new Map(),
    savedStringCtor: new Map(),
    savedSpecialFn: new Map(),
  };
}

function snapshotNameInFrame(frame, name, state) {
  if (!frame || typeof name !== 'string' || !name) return;
  if (!frame.savedConst.has(name)) {
    if (state.constMap.has(name)) {
      const raw = state.constMap.get(name);
      frame.savedConst.set(name, { had: true, value: raw instanceof Set ? new Set(raw) : raw });
    } else {
      frame.savedConst.set(name, { had: false, value: undefined });
    }
  }
  if (!frame.savedReflect.has(name)) {
    frame.savedReflect.set(name, state.reflectAliases.has(name));
  }
  if (!frame.savedStringCtor.has(name)) {
    frame.savedStringCtor.set(name, state.stringCtorAliases.has(name));
  }
  if (!frame.savedSpecialFn.has(name)) {
    if (state.specialFnAliases.has(name)) {
      frame.savedSpecialFn.set(name, { had: true, value: new Set(state.specialFnAliases.get(name)) });
    } else {
      frame.savedSpecialFn.set(name, { had: false, value: undefined });
    }
  }
}

function declareLocalInFrame(frame, name, state, { clearNow = false } = {}) {
  if (!frame || typeof name !== 'string' || !name) return;
  snapshotNameInFrame(frame, name, state);
  frame.locals.add(name);
  if (clearNow) {
    state.constMap.delete(name);
    if (name !== 'Reflect') state.reflectAliases.delete(name);
    if (name !== 'String') state.stringCtorAliases.delete(name);
    state.specialFnAliases.delete(name);
  }
}

function injectHoistedBindingInFrame(frame, name, tuple, state) {
  if (!frame || typeof name !== 'string' || !name || !tuple) return;
  snapshotNameInFrame(frame, name, state);
  applyBindingTuple(name, tuple, state, true);
}

function restoreScopeFrame(frame, state) {
  if (!frame) return;
  for (const [name, snap] of frame.savedConst.entries()) {
    if (snap.had) state.constMap.set(name, snap.value);
    else state.constMap.delete(name);
  }
  for (const [name, had] of frame.savedReflect.entries()) {
    if (had) state.reflectAliases.add(name);
    else if (name !== 'Reflect') state.reflectAliases.delete(name);
  }
  for (const [name, had] of frame.savedStringCtor.entries()) {
    if (had) state.stringCtorAliases.add(name);
    else if (name !== 'String') state.stringCtorAliases.delete(name);
  }
  for (const [name, snap] of frame.savedSpecialFn.entries()) {
    if (snap.had) state.specialFnAliases.set(name, snap.value);
    else state.specialFnAliases.delete(name);
  }
}

function findNearestFunctionFrame(scopeStack) {
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (scopeStack[i].kind === 'function') return scopeStack[i];
  }
  return null;
}

function resolveDeclTargetFrame(scopeStack, declKind) {
  if (!scopeStack || scopeStack.length === 0) return null;
  if (declKind === 'var') return findNearestFunctionFrame(scopeStack);
  return scopeStack[scopeStack.length - 1];
}

function shouldPreserveInScopeStack(scopeStack, name, isBranch, isLocalDecl) {
  if (isBranch) return true;
  if (isLocalDecl) return false;
  let fnIdx = -1;
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (scopeStack[i].kind === 'function') {
      fnIdx = i;
      break;
    }
  }
  if (fnIdx === -1) return false;
  for (let i = scopeStack.length - 1; i >= fnIdx; i -= 1) {
    if (scopeStack[i].locals.has(name)) return false;
  }
  return true;
}

function injectOuterLexicalBindings(fnFrame, curScopeInfo, state) {
  if (!fnFrame || !curScopeInfo) return;
  const shadowed = new Set(curScopeInfo.declared);
  let ancestor = curScopeInfo.parent;
  while (ancestor) {
    for (const [name, rec] of ancestor.bindings.entries()) {
      if (!shadowed.has(name)) {
        injectHoistedBindingInFrame(fnFrame, name, storedRecToTuple(rec), state);
      }
    }
    for (const declName of ancestor.declared) {
      shadowed.add(declName);
    }
    ancestor = ancestor.parent;
  }
}

function collectPatternBindingNames(pattern, out = [], depth = 0) {
  if (!pattern || typeof pattern !== 'object' || depth > 16) return out;
  if (pattern.type === 'Identifier') {
    out.push(pattern.name);
  } else if (pattern.type === 'AssignmentPattern') {
    collectPatternBindingNames(pattern.left, out, depth + 1);
  } else if (pattern.type === 'RestElement') {
    collectPatternBindingNames(pattern.argument, out, depth + 1);
  } else if (pattern.type === 'ObjectPattern' && Array.isArray(pattern.properties)) {
    for (let i = 0; i < pattern.properties.length; i += 1) {
      const prop = pattern.properties[i];
      if (!prop) continue;
      collectPatternBindingNames(prop.type === 'Property' ? prop.value : prop, out, depth + 1);
    }
  } else if (pattern.type === 'ArrayPattern' && Array.isArray(pattern.elements)) {
    for (let i = 0; i < pattern.elements.length; i += 1) {
      collectPatternBindingNames(pattern.elements[i], out, depth + 1);
    }
  }
  return out;
}

function isAstConditionalChild(node, key) {
  if (!node) return false;
  switch (node.type) {
    case 'IfStatement':
    case 'ConditionalExpression':
      return key === 'consequent' || key === 'alternate';
    case 'LogicalExpression':
      return key === 'right';
    case 'SwitchCase':
      return key === 'consequent';
    case 'WhileStatement':
    case 'DoWhileStatement':
      return key === 'body' || key === 'test';
    case 'ForStatement':
      return key === 'test' || key === 'update' || key === 'body';
    case 'ForInStatement':
    case 'ForOfStatement':
    case 'CatchClause':
      return key === 'body';
    case 'TryStatement':
      return key === 'block';
    case 'AssignmentPattern':
      return key === 'right';
    default:
      return false;
  }
}

function isAstFunctionNode(node) {
  return Boolean(
    node &&
      (node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression')
  );
}

function isAstBlockScopeNode(node) {
  return Boolean(
    node &&
      (node.type === 'BlockStatement' ||
        node.type === 'SwitchStatement' ||
        node.type === 'ForStatement' ||
        node.type === 'ForInStatement' ||
        node.type === 'ForOfStatement')
  );
}

function isAstLoopNode(node) {
  return Boolean(
    node &&
      (node.type === 'ForStatement' ||
        node.type === 'ForInStatement' ||
        node.type === 'ForOfStatement' ||
        node.type === 'WhileStatement' ||
        node.type === 'DoWhileStatement')
  );
}

function extractAstRhsTuple(rhsNode, state) {
  if (!rhsNode) return createEmptyBindingTuple();
  return {
    constVals: evalStaticStringCandidates(rhsNode, state),
    isReflect: isReflectNode(rhsNode, state),
    isStringCtor: isStringCtorNode(rhsNode, state),
    specialTags: resolveAstSpecialFnTags(rhsNode, state),
  };
}

function computeAstIdentTuple(lhsName, rhsNode, state, operator = '=') {
  if (operator === '+=') {
    const prevList = getConstCandidateList(state, lhsName);
    const rightVals = rhsNode ? evalStaticStringCandidates(rhsNode, state) : [];
    return {
      constVals: combineCandidateLists(prevList, rightVals),
      isReflect: false,
      isStringCtor: false,
      specialTags: [],
    };
  }
  return extractAstRhsTuple(rhsNode, state);
}

function applyAstDestructSpecialProp(lp, lKeys, effRhs, state, emitFn, depth) {
  if (isGlobalObjectNode(effRhs, state)) {
    if (lKeys.includes('Reflect')) {
      if (lp.value && lp.value.type === 'ObjectPattern') {
        applyAstPatternBindings(lp.value, { type: 'Identifier', name: 'Reflect' }, state, emitFn, { depth: depth + 1 });
      } else {
        applyAstPatternFromTuple(lp.value, { constVals: [], isReflect: true, isStringCtor: false, specialTags: [] }, emitFn, depth + 1);
      }
      return true;
    }
    if (lKeys.includes('String')) {
      if (lp.value && lp.value.type === 'ObjectPattern') {
        applyAstPatternBindings(lp.value, { type: 'Identifier', name: 'String' }, state, emitFn, { depth: depth + 1 });
      } else {
        applyAstPatternFromTuple(lp.value, { constVals: [], isReflect: false, isStringCtor: true, specialTags: [] }, emitFn, depth + 1);
      }
      return true;
    }
  }
  if (isStringCtorNode(effRhs, state)) {
    const tags = lKeys.filter((k) => STRING_SPECIAL_METHODS.has(k)).map((k) => `String.${k}`);
    if (tags.length > 0) {
      applyAstPatternFromTuple(lp.value, { constVals: [], isReflect: false, isStringCtor: false, specialTags: tags }, emitFn, depth + 1);
      return true;
    }
  }
  if (isReflectNode(effRhs, state)) {
    const tags = lKeys.filter((k) => REFLECT_DANGEROUS_METHODS.has(k)).map((k) => `Reflect.${k}`);
    if (tags.length > 0) {
      applyAstPatternFromTuple(lp.value, { constVals: [], isReflect: false, isStringCtor: false, specialTags: tags }, emitFn, depth + 1);
      return true;
    }
  }
  return false;
}

function applyAstPatternFromTuple(lhs, tuple, emitFn, depth = 0) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  if (lhs.type === 'Identifier') {
    emitFn(lhs.name, tuple, false);
  } else if (lhs.type === 'AssignmentPattern') {
    applyAstPatternFromTuple(lhs.left, tuple, emitFn, depth + 1);
  } else {
    const names = collectPatternBindingNames(lhs);
    for (let i = 0; i < names.length; i += 1) {
      emitFn(names[i], createEmptyBindingTuple(), false);
    }
  }
}

function applyAstPatternBindings(lhs, rhsNode, state, emitFn, { operator = '=', depth = 0 } = {}) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  if (lhs.type === 'Identifier') {
    const forcePreserve = operator === '||=' || operator === '??=' || operator === '&&=';
    emitFn(lhs.name, computeAstIdentTuple(lhs.name, rhsNode, state, operator), forcePreserve);
    return;
  }
  if (lhs.type === 'AssignmentPattern') {
    applyAstPatternBindings(lhs.left, rhsNode, state, emitFn, { operator: '=', depth: depth + 1 });
    if (lhs.right) {
      applyAstPatternBindings(lhs.left, lhs.right, state, (n, t) => emitFn(n, t, true), { operator: '=', depth: depth + 1 });
    }
    return;
  }
  const effRhs = unwrapEffectiveCallee(rhsNode);
  if (lhs.type === 'ArrayPattern' && Array.isArray(lhs.elements)) {
    if (effRhs && effRhs.type === 'ArrayExpression') {
      const items = extractAstArrayArgs(effRhs);
      for (let i = 0; i < lhs.elements.length; i += 1) {
        const el = lhs.elements[i];
        if (!el) continue;
        if (el.type === 'RestElement') {
          applyAstPatternFromTuple(el.argument, createEmptyBindingTuple(), emitFn, depth + 1);
        } else {
          applyAstPatternBindings(el, i < items.length ? items[i] : null, state, emitFn, { operator: '=', depth: depth + 1 });
        }
      }
      return;
    }
    applyAstPatternFromTuple(lhs, createEmptyBindingTuple(), emitFn, depth + 1);
    return;
  }
  if (lhs.type === 'ObjectPattern' && Array.isArray(lhs.properties)) {
    const isObjExpr = Boolean(effRhs && effRhs.type === 'ObjectExpression' && Array.isArray(effRhs.properties));
    for (let i = 0; i < lhs.properties.length; i += 1) {
      const lp = lhs.properties[i];
      if (!lp) continue;
      if (lp.type !== 'Property') {
        applyAstPatternFromTuple(lp, createEmptyBindingTuple(), emitFn, depth + 1);
        continue;
      }
      const lKeys = extractPatternPropKeys(lp, state);
      if (effRhs && applyAstDestructSpecialProp(lp, lKeys, effRhs, state, emitFn, depth)) {
        continue;
      }
      let matched = null;
      if (isObjExpr && lKeys.length > 0) {
        for (let j = effRhs.properties.length - 1; j >= 0; j -= 1) {
          const rp = effRhs.properties[j];
          const rKeys = extractPatternPropKeys(rp, state);
          if (rKeys.some((rk) => lKeys.includes(rk))) {
            matched = rp.value;
            break;
          }
        }
      }
      applyAstPatternBindings(lp.value, matched, state, emitFn, { operator: '=', depth: depth + 1 });
    }
  }
}

function extractAstForIterSourceNodes(forNode, state) {
  const effRight = unwrapEffectiveCallee(forNode.right);
  if (!effRight) return [];
  if (forNode.type === 'ForOfStatement' && effRight.type === 'ArrayExpression') {
    return extractAstArrayArgs(effRight);
  }
  if (forNode.type === 'ForInStatement' && effRight.type === 'ObjectExpression' && Array.isArray(effRight.properties)) {
    const keys = [];
    for (let i = 0; i < effRight.properties.length; i += 1) {
      const prop = effRight.properties[i];
      const pKeys = extractPatternPropKeys(prop, state);
      for (let j = 0; j < pKeys.length; j += 1) {
        keys.push({ type: 'Literal', value: pKeys[j] });
      }
    }
    return keys;
  }
  return [];
}

function getAstForIterTargetPattern(forNode) {
  if (!forNode || !forNode.left) return null;
  if (forNode.left.type === 'VariableDeclaration') {
    const first = Array.isArray(forNode.left.declarations) ? forNode.left.declarations[0] : null;
    return first ? first.id : null;
  }
  return forNode.left;
}

function findOwnerScopeInfo(curScope, name, programScope) {
  let s = curScope;
  while (s) {
    if (s.declared.has(name)) return s;
    s = s.parent;
  }
  return programScope;
}

function isStrictDescendantScope(candidate, ancestor) {
  let s = candidate ? candidate.parent : null;
  while (s) {
    if (s === ancestor) return true;
    s = s.parent;
  }
  return false;
}

function findNearestFnOrProgramScope(curScope, programScope) {
  let s = curScope;
  while (s) {
    if (s.kind === 'function' || s.kind === 'program') return s;
    s = s.parent;
  }
  return programScope;
}

function createAstScopeInfo(node, parent, kind) {
  return {
    node,
    parent,
    kind,
    declared: new Set(),
    bindings: new Map(),
    loopAssigned: new Map(),
  };
}

function buildAstScopeSummary(ast) {
  const scopeByNode = new Map();
  const programScope = createAstScopeInfo(ast, null, 'program');
  scopeByNode.set(ast, programScope);

  const collectDecls = (node, curScope) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) collectDecls(node[i], curScope);
      return;
    }
    let nextScope = curScope;
    if (isAstFunctionNode(node)) {
      if (node.type === 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
        curScope.declared.add(node.id.name);
      }
      nextScope = createAstScopeInfo(node, curScope, 'function');
      scopeByNode.set(node, nextScope);
      if (node.type !== 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
        nextScope.declared.add(node.id.name);
      }
      if (Array.isArray(node.params)) {
        const pNames = [];
        for (let p = 0; p < node.params.length; p += 1) collectPatternBindingNames(node.params[p], pNames);
        for (let p = 0; p < pNames.length; p += 1) nextScope.declared.add(pNames[p]);
      }
    } else if (node.type === 'CatchClause') {
      nextScope = createAstScopeInfo(node, curScope, 'catch');
      scopeByNode.set(node, nextScope);
      if (node.param) {
        const cNames = collectPatternBindingNames(node.param);
        for (let c = 0; c < cNames.length; c += 1) nextScope.declared.add(cNames[c]);
      }
    } else if (isAstBlockScopeNode(node)) {
      nextScope = createAstScopeInfo(node, curScope, 'block');
      scopeByNode.set(node, nextScope);
    } else if (node.type === 'WhileStatement' || node.type === 'DoWhileStatement') {
      nextScope = createAstScopeInfo(node, curScope, 'loop');
      scopeByNode.set(node, nextScope);
    }

    if (node.type === 'VariableDeclaration' && Array.isArray(node.declarations)) {
      const targetScope = node.kind === 'var' ? findNearestFnOrProgramScope(nextScope, programScope) : nextScope;
      for (let i = 0; i < node.declarations.length; i += 1) {
        const d = node.declarations[i];
        if (d && d.id) {
          const names = collectPatternBindingNames(d.id);
          for (let n = 0; n < names.length; n += 1) targetScope.declared.add(names[n]);
        }
      }
    } else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
      nextScope.declared.add(node.id.name);
    }

    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      collectDecls(node[key], nextScope);
    }
  };
  collectDecls(ast, programScope);

  for (let round = 0; round < 2; round += 1) {
    const passState = createScannerState();
    const passStack = [];
    const loopStack = [];

    const recordBinding = (curScope, name, tuple) => {
      const owner = findOwnerScopeInfo(curScope, name, programScope);
      mergeTupleIntoMap(owner.bindings, name, tuple);
      applyBindingTuple(name, tuple, passState, true);
      for (let li = 0; li < loopStack.length; li += 1) {
        const loopInfo = loopStack[li];
        if (!isStrictDescendantScope(owner, loopInfo)) {
          mergeTupleIntoMap(loopInfo.loopAssigned, name, tuple);
        }
      }
    };

    const collectPass = (node, curScope) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (let i = 0; i < node.length; i += 1) collectPass(node[i], curScope);
        return;
      }
      const ownScope = node !== ast ? scopeByNode.get(node) : null;
      let pushedFrame = false;
      let activeScope = curScope;
      if (ownScope) {
        activeScope = ownScope;
        const frame = createScopeFrame(passState, ownScope.kind === 'function' ? 'function' : 'block');
        passStack.push(frame);
        pushedFrame = true;
        if (ownScope.kind === 'function') {
          injectOuterLexicalBindings(frame, ownScope, passState);
        }
        for (const declName of ownScope.declared) {
          declareLocalInFrame(frame, declName, passState, { clearNow: true });
        }
        for (const [bName, bRec] of ownScope.bindings.entries()) {
          applyBindingTuple(bName, storedRecToTuple(bRec), passState, true);
        }
      } else if (node === ast) {
        for (const [bName, bRec] of programScope.bindings.entries()) {
          applyBindingTuple(bName, storedRecToTuple(bRec), passState, true);
        }
      }
      const pushedLoop = Boolean(ownScope && isAstLoopNode(node));
      if (pushedLoop) loopStack.push(ownScope);

      if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
        collectPass(node.right, activeScope);
        const iterPattern = getAstForIterTargetPattern(node);
        const srcNodes = extractAstForIterSourceNodes(node, passState);
        if (iterPattern && srcNodes.length > 0) {
          for (let s = 0; s < srcNodes.length; s += 1) {
            applyAstPatternBindings(iterPattern, srcNodes[s], passState, (n, t) => recordBinding(activeScope, n, t));
          }
        }
        collectPass(node.left, activeScope);
        collectPass(node.body, activeScope);
      } else {
        for (const key of Object.keys(node)) {
          if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
          collectPass(node[key], activeScope);
        }
      }

      if (node.type === 'VariableDeclarator' && node.id && node.init) {
        applyAstPatternBindings(node.id, node.init, passState, (n, t) => recordBinding(activeScope, n, t));
      } else if (
        node.type === 'AssignmentExpression' &&
        node.left &&
        node.right &&
        (node.operator === '=' ||
          node.operator === '+=' ||
          node.operator === '||=' ||
          node.operator === '??=' ||
          node.operator === '&&=')
      ) {
        applyAstPatternBindings(node.left, node.right, passState, (n, t) => recordBinding(activeScope, n, t), {
          operator: node.operator,
        });
      } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
        applyAstPatternBindings(node.left, node.right, passState, (n, t) => recordBinding(activeScope, n, t));
      }

      if (pushedLoop) loopStack.pop();
      if (pushedFrame) {
        restoreScopeFrame(passStack.pop(), passState);
      }
    };
    collectPass(ast, programScope);
  }
  return { scopeByNode, programScope };
}

function seedLoopAssignedBindings(loopInfo, state) {
  if (!loopInfo || !loopInfo.loopAssigned || loopInfo.loopAssigned.size === 0) return;
  for (const [name, rec] of loopInfo.loopAssigned.entries()) {
    applyBindingTuple(name, storedRecToTuple(rec), state, true);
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
  const { scopeByNode } = buildAstScopeSummary(ast);
  const state = createScannerState();
  const violations = [];
  const reflectPatterns = new Set();
  const scopeStack = [];
  const declKindStack = [];
  let branchDepth = 0;

  const visit = (node, parent, parentKey) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) visit(node[i], parent, parentKey);
      return;
    }
    const ownScopeInfo = node !== ast ? scopeByNode.get(node) : null;
    let pushedFrame = false;
    const savedBranchDepth = branchDepth;
    if (isAstFunctionNode(node)) {
      pushedFrame = true;
      const frame = createScopeFrame(state, 'function');
      scopeStack.push(frame);
      branchDepth = 0;
      injectOuterLexicalBindings(frame, ownScopeInfo, state);
      if (node.id && node.id.type === 'Identifier') {
        declareLocalInFrame(frame, node.id.name, state, { clearNow: true });
      }
      if (Array.isArray(node.params)) {
        const paramNames = [];
        for (let p = 0; p < node.params.length; p += 1) {
          collectPatternBindingNames(node.params[p], paramNames);
        }
        for (let p = 0; p < paramNames.length; p += 1) {
          declareLocalInFrame(frame, paramNames[p], state, { clearNow: true });
        }
      }
    } else if (node.type === 'CatchClause') {
      pushedFrame = true;
      const cFrame = createScopeFrame(state, 'catch');
      scopeStack.push(cFrame);
      if (node.param) {
        const catchNames = collectPatternBindingNames(node.param);
        for (let c = 0; c < catchNames.length; c += 1) {
          declareLocalInFrame(cFrame, catchNames[c], state, { clearNow: true });
        }
      }
    } else if (isAstBlockScopeNode(node)) {
      pushedFrame = true;
      scopeStack.push(createScopeFrame(state, 'block'));
    }

    const pushedDeclKind = node.type === 'VariableDeclaration';
    if (pushedDeclKind) declKindStack.push(node.kind || 'var');
    const curDeclKind = declKindStack.length > 0 ? declKindStack[declKindStack.length - 1] : null;
    const declTargetFrame = resolveDeclTargetFrame(scopeStack, curDeclKind);

    if (node.type === 'VariableDeclarator' && node.id && declTargetFrame) {
      const declNames = collectPatternBindingNames(node.id);
      const clearNow = node.id.type !== 'Identifier' || !node.init;
      for (let d = 0; d < declNames.length; d += 1) {
        declareLocalInFrame(declTargetFrame, declNames[d], state, { clearNow });
      }
    } else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
      const blkFrame = resolveDeclTargetFrame(scopeStack, 'let');
      if (blkFrame) declareLocalInFrame(blkFrame, node.id.name, state, { clearNow: true });
    }

    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      markReflectPatterns(node.id, node.init, state, reflectPatterns);
    } else if (node.type === 'AssignmentExpression' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, state, reflectPatterns);
    } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, state, reflectPatterns);
    }

    if (node.type === 'ObjectPattern') {
      checkAstObjectPattern(node, violations, { isReflectTarget: reflectPatterns.has(node), state });
    } else if (node.type === 'Identifier' && !isNonValueIdentPosition(parent, parentKey)) {
      if (FORBIDDEN_CALL_NAMES.has(node.name) || FORBIDDEN_WORKER_NAMES.has(node.name)) {
        violations.push(`Forbidden dynamic code reference: ${node.name}`);
      }
    } else if (node.type === 'MemberExpression') {
      checkAstMemberNode(node, violations, state);
    } else if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      checkAstCallNode(node, violations, state);
    } else if (node.type === 'TaggedTemplateExpression') {
      checkAstTaggedTemplate(node, violations, state);
    } else if (node.type === 'ImportExpression') {
      violations.push('Forbidden dynamic import() sink');
    }

    if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
      visit(node.right, node, 'right');
      const iterPattern = getAstForIterTargetPattern(node);
      const isIterDecl = Boolean(node.left && node.left.type === 'VariableDeclaration');
      const iterDeclKind = isIterDecl ? node.left.kind || 'var' : null;
      const iterFrame = isIterDecl ? resolveDeclTargetFrame(scopeStack, iterDeclKind) : null;
      visit(node.left, node, 'left');
      if (iterPattern && iterFrame) {
        const iterNames = collectPatternBindingNames(iterPattern);
        for (let i = 0; i < iterNames.length; i += 1) {
          declareLocalInFrame(iterFrame, iterNames[i], state, { clearNow: true });
        }
      }
      const srcNodes = extractAstForIterSourceNodes(node, state);
      if (iterPattern) {
        for (let s = 0; s < srcNodes.length; s += 1) {
          applyAstPatternBindings(iterPattern, srcNodes[s], state, (name, tuple) => {
            applyBindingTuple(name, tuple, state, true);
          });
        }
      }
      seedLoopAssignedBindings(ownScopeInfo, state);
      branchDepth += 1;
      visit(node.body, node, 'body');
      branchDepth -= 1;
    } else if (node.type === 'ForStatement') {
      visit(node.init, node, 'init');
      seedLoopAssignedBindings(ownScopeInfo, state);
      branchDepth += 1;
      visit(node.test, node, 'test');
      visit(node.update, node, 'update');
      visit(node.body, node, 'body');
      branchDepth -= 1;
    } else {
      if (node.type === 'WhileStatement' || node.type === 'DoWhileStatement') {
        seedLoopAssignedBindings(ownScopeInfo, state);
      }
      for (const key of Object.keys(node)) {
        if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
        const conditionalChild = isAstConditionalChild(node, key);
        if (conditionalChild) branchDepth += 1;
        visit(node[key], node, key);
        if (conditionalChild) branchDepth -= 1;
      }
    }

    if (node.type === 'VariableDeclarator' && node.id && !(parent && (parent.type === 'ForOfStatement' || parent.type === 'ForInStatement'))) {
      const isForIterDeclarator =
        parent && parent.type === 'VariableDeclaration' && !node.init && curDeclKind !== null &&
        scopeStack.length > 0 && scopeStack[scopeStack.length - 1].kind === 'block';
      if (!isForIterDeclarator || node.init) {
        applyAstPatternBindings(node.id, node.init || null, state, (name, tuple, forcePreserve) => {
          const preserve = forcePreserve || shouldPreserveInScopeStack(scopeStack, name, branchDepth > 0, true);
          applyBindingTuple(name, tuple, state, preserve);
        });
      }
    } else if (
      node.type === 'AssignmentExpression' &&
      node.left &&
      (node.operator === '=' ||
        node.operator === '+=' ||
        node.operator === '||=' ||
        node.operator === '??=' ||
        node.operator === '&&=')
    ) {
      applyAstPatternBindings(
        node.left,
        node.right || null,
        state,
        (name, tuple, forcePreserve) => {
          const preserve = forcePreserve || shouldPreserveInScopeStack(scopeStack, name, branchDepth > 0, false);
          applyBindingTuple(name, tuple, state, preserve);
        },
        { operator: node.operator }
      );
    } else if (node.type === 'AssignmentPattern' && node.left) {
      const topFrame = scopeStack.length > 0 ? scopeStack[scopeStack.length - 1] : null;
      if (topFrame && node.left.type === 'Identifier') {
        declareLocalInFrame(topFrame, node.left.name, state);
      }
      applyAstPatternBindings(node.left, node.right || null, state, (name, tuple) => {
        applyBindingTuple(name, tuple, state, true);
      });
    }

    if (pushedDeclKind) declKindStack.pop();
    if (pushedFrame) {
      restoreScopeFrame(scopeStack.pop(), state);
      branchDepth = savedBranchDepth;
    }
  };
  visit(ast, null, null);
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
  let rawVal = '';
  while (i < n) {
    const ch = source[i];
    if (ch === '`') return { nextIndex: i + 1, value: val, rawValue: rawVal, hasExpr: false, error: null };
    if (ch === '$' && source[i + 1] === '{') return { nextIndex: i + 2, value: val, rawValue: rawVal, hasExpr: true, error: null };
    if (ch === '\\' && i + 1 < n) {
      const esc = decodeEscape(source, i);
      val += esc.ch;
      rawVal += source.slice(i, i + esc.step);
      i += esc.step;
    } else {
      val += ch;
      rawVal += ch;
      i += 1;
    }
  }
  return { nextIndex: n, value: val, rawValue: rawVal, hasExpr: false, error: 'Unterminated template literal' };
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

function readUnicodeIdentEscape(source, i) {
  if (source[i] !== '\\' || source[i + 1] !== 'u') return null;
  const esc = decodeEscape(source, i);
  if (esc.step <= 2) return null;
  return esc;
}

function readFallbackIdent(source, start) {
  let i = start;
  let val = '';
  while (i < source.length) {
    const ch = source[i];
    if ((i === start && /[A-Za-z_$]/.test(ch)) || (i > start && /[A-Za-z0-9_$]/.test(ch))) {
      val += ch;
      i += 1;
      continue;
    }
    const uEsc = readUnicodeIdentEscape(source, i);
    if (uEsc) {
      val += uEsc.ch;
      i += uEsc.step;
      continue;
    }
    break;
  }
  return { value: val, nextIndex: i };
}

function pushTemplateTail(source, startIdx, tokens, braceKinds) {
  const res = readTemplateSegment(source, startIdx);
  if (res.error) return { nextIndex: startIdx, error: res.error };
  tokens.push({ type: 'string', value: res.value, rawValue: res.rawValue, templatePart: true });
  if (res.hasExpr) {
    tokens.push({ type: 'punct', value: '${' });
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
  if (/[0-9]/.test(ch)) {
    const rest = source.slice(i);
    const numMatch = rest.match(/^(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|[0-9]+)/);
    if (numMatch) {
      tokens.push({ type: 'number', value: Number(numMatch[0]) });
      return { nextIndex: i + numMatch[0].length, error: null };
    }
  }
  if (/[A-Za-z_$]/.test(ch) || (ch === '\\' && source[i + 1] === 'u')) {
    const id = readFallbackIdent(source, i);
    if (id.nextIndex > i && id.value) {
      tokens.push({ type: 'ident', value: id.value });
      return { nextIndex: id.nextIndex, error: null };
    }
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
  let pendingNewline = false;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\n' || ch === '\r' || ch === '\u2028' || ch === '\u2029') {
      pendingNewline = true;
      i += 1;
      continue;
    }
    const prevLen = tokens.length;
    const step = readNextFallbackToken(source, i, tokens, braceKinds);
    if (step.error) return { tokens, syntaxError: step.error };
    if (tokens.length > prevLen) {
      tokens[prevLen].lineBefore = pendingNewline;
      pendingNewline = false;
    } else if (source.slice(i, step.nextIndex).search(/[\r\n\u2028\u2029]/) !== -1) {
      pendingNewline = true;
    }
    i = step.nextIndex;
  }
  return { tokens, syntaxError: null };
}

function checkDelimiterBalance(tokens) {
  const pairs = { '(': ')', '[': ']', '{': '}', '${': '}' };
  const closers = new Set([')', ']', '}']);
  const stack = [];
  const pairIndex = new Int32Array(tokens.length).fill(-1);
  const enclosingOpen = new Int32Array(tokens.length).fill(-1);
  for (let i = 0; i < tokens.length; i += 1) {
    enclosingOpen[i] = stack.length > 0 ? stack[stack.length - 1].idx : -1;
    if (tokens[i].type !== 'punct') continue;
    const ch = tokens[i].value;
    if (pairs[ch]) {
      stack.push({ idx: i, close: pairs[ch] });
    } else if (closers.has(ch)) {
      if (stack.length === 0 || stack[stack.length - 1].close !== ch) {
        return `Unexpected closing delimiter '${ch}'`;
      }
      const top = stack.pop();
      pairIndex[top.idx] = i;
      pairIndex[i] = top.idx;
      enclosingOpen[i] = stack.length > 0 ? stack[stack.length - 1].idx : -1;
    }
  }
  if (stack.length > 0) {
    return `Unclosed delimiter (expected '${stack[stack.length - 1].close}')`;
  }
  tokens._pairIndex = pairIndex;
  tokens._enclosingOpen = enclosingOpen;
  return null;
}

function isDotPunct(tok) {
  return Boolean(tok && tok.type === 'punct' && (tok.value === '.' || tok.value === '?.'));
}

function findMatchingClose(tokens, openIdx, openVal, closeVal) {
  if (
    tokens._pairIndex &&
    openIdx >= 0 &&
    openIdx < tokens._pairIndex.length &&
    tokens[openIdx] &&
    tokens[openIdx].type === 'punct' &&
    tokens[openIdx].value === openVal
  ) {
    return tokens._pairIndex[openIdx];
  }
  let depth = 1;
  for (let j = openIdx + 1; j < tokens.length; j += 1) {
    if (tokens[j].type !== 'punct') continue;
    if (tokens[j].value === openVal || (openVal === '${' && tokens[j].value === '{')) depth += 1;
    else if (tokens[j].value === closeVal) {
      depth -= 1;
      if (depth === 0) return j;
    }
  }
  return -1;
}

const FALLBACK_ASI_STMT_START_KW = new Set([
  'const',
  'let',
  'var',
  'function',
  'class',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'try',
  'catch',
  'finally',
  'return',
  'throw',
  'break',
  'continue',
  'export',
  'import',
]);

const FALLBACK_LINE_CONT_PREV_PUNCT = new Set([
  '+',
  '-',
  '*',
  '/',
  '%',
  '.',
  '?.',
  '?',
  ':',
  ',',
  '=',
  '(',
  '[',
  '{',
  '${',
  '&',
  '|',
  '^',
  '!',
  '~',
  '<',
  '>',
]);

const FALLBACK_LINE_CONT_PREV_KW = new Set([
  'const',
  'let',
  'var',
  'typeof',
  'void',
  'delete',
  'new',
  'in',
  'of',
  'await',
  'yield',
  'else',
  'do',
  'try',
]);

const FALLBACK_LINE_CONT_CUR_PUNCT = new Set(['.', '?.', '+', '?', ':', '&', '|', ')', ']', '}', ';', ',']);

function isFallbackAsiBreak(tokens, curIdx) {
  if (curIdx <= 0 || curIdx >= tokens.length) return false;
  const cur = tokens[curIdx];
  if (!cur || !cur.lineBefore) return false;
  const prev = tokens[curIdx - 1];
  if (!prev) return false;
  if (prev.type === 'punct' && FALLBACK_LINE_CONT_PREV_PUNCT.has(prev.value)) return false;
  if (prev.type === 'ident' && FALLBACK_LINE_CONT_PREV_KW.has(prev.value)) return false;
  if (cur.type === 'ident' && FALLBACK_ASI_STMT_START_KW.has(cur.value)) return true;
  if (cur.type === 'punct' && FALLBACK_LINE_CONT_CUR_PUNCT.has(cur.value)) return false;
  return cur.type === 'ident' || (cur.type === 'punct' && cur.value === '{');
}

function splitFallbackTopLevelTernary(tokens, startIdx, endIdx) {
  let depth = 0;
  let qIdx = -1;
  let nestedTernary = 0;
  for (let k = startIdx; k < endIdx; k += 1) {
    const t = tokens[k];
    if (t.type !== 'punct') continue;
    const v = t.value;
    if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
    else if (v === ')' || v === ']' || v === '}') depth -= 1;
    else if (depth === 0) {
      if (v === '?') {
        const next = tokens[k + 1];
        if (next && next.type === 'punct' && next.value === '?') {
          k += 1;
          continue;
        }
        if (qIdx === -1) qIdx = k;
        else nestedTernary += 1;
      } else if (v === ':' && qIdx !== -1) {
        if (nestedTernary === 0) return { qIdx, colonIdx: k };
        nestedTernary -= 1;
      }
    }
  }
  return null;
}

function splitFallbackTopLevelLogical(tokens, startIdx, endIdx) {
  let depth = 0;
  for (let k = startIdx; k + 1 < endIdx; k += 1) {
    const t = tokens[k];
    if (t.type !== 'punct') continue;
    const v = t.value;
    if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
    else if (v === ')' || v === ']' || v === '}') depth -= 1;
    else if (depth === 0) {
      const next = tokens[k + 1];
      const after = tokens[k + 2];
      if (
        next &&
        next.type === 'punct' &&
        ((v === '|' && next.value === '|') || (v === '&' && next.value === '&') || (v === '?' && next.value === '?')) &&
        !(after && after.type === 'punct' && after.value === '=')
      ) {
        return { opStart: k, opEnd: k + 2 };
      }
    }
  }
  return null;
}

function unwrapFallbackParensRange(tokens, startIdx, endIdx) {
  let s = startIdx;
  let e = endIdx;
  while (s < e && tokens[s] && tokens[s].type === 'punct' && tokens[s].value === '(') {
    const closeIdx = findMatchingClose(tokens, s, '(', ')');
    if (closeIdx === e - 1) {
      s += 1;
      e -= 1;
    } else {
      break;
    }
  }
  return [s, e];
}

function resolveFallbackGlobalObjEnd(tokens, startIdx, endIdx, state) {
  const t = tokens[startIdx];
  if (!t || t.type !== 'ident' || !GLOBAL_OBJ_NAMES.has(t.value)) return -1;
  let cur = startIdx;
  for (let hop = 0; hop < 4 && cur + 1 < endIdx; hop += 1) {
    const mem = extractFallbackMemberMethods(tokens, cur, state);
    if (!mem || mem.endIdx >= endIdx) break;
    if (mem.methods.some((m) => GLOBAL_OBJ_NAMES.has(m))) {
      cur = mem.endIdx;
      continue;
    }
    break;
  }
  return cur;
}

function resolveFallbackStringCtorEnd(tokens, startIdx, endIdx, state) {
  const st = asScannerState(state);
  const t = tokens[startIdx];
  if (!t || t.type !== 'ident') return -1;
  if (t.value === 'String' || Boolean(st && st.stringCtorAliases && st.stringCtorAliases.has(t.value))) return startIdx;
  if (!GLOBAL_OBJ_NAMES.has(t.value)) return -1;
  let cur = startIdx;
  for (let hop = 0; hop < 4 && cur < endIdx; hop += 1) {
    const mem = extractFallbackMemberMethods(tokens, cur, st);
    if (!mem || mem.endIdx >= endIdx) return -1;
    if (mem.methods.includes('String')) return mem.endIdx;
    if (mem.methods.some((m) => GLOBAL_OBJ_NAMES.has(m))) {
      cur = mem.endIdx;
      continue;
    }
    return -1;
  }
  return -1;
}

function resolveFallbackReflectEnd(tokens, startIdx, endIdx, state) {
  const st = asScannerState(state);
  const t = tokens[startIdx];
  if (!t || t.type !== 'ident') return -1;
  if (t.value === 'Reflect' || Boolean(st && st.reflectAliases && st.reflectAliases.has(t.value))) return startIdx;
  if (!GLOBAL_OBJ_NAMES.has(t.value)) return -1;
  let cur = startIdx;
  for (let hop = 0; hop < 4 && cur < endIdx; hop += 1) {
    const mem = extractFallbackMemberMethods(tokens, cur, st);
    if (!mem || mem.endIdx >= endIdx) return -1;
    if (mem.methods.includes('Reflect')) return mem.endIdx;
    if (mem.methods.some((m) => GLOBAL_OBJ_NAMES.has(m))) {
      cur = mem.endIdx;
      continue;
    }
    return -1;
  }
  return -1;
}

function resolveFallbackSpecialFnAt(tokens, startIdx, endIdx, state) {
  const st = asScannerState(state);
  const t = tokens[startIdx];
  if (!t || t.type !== 'ident') return null;
  const directTags = getSpecialFnTagList(st, t.value);
  if (directTags.length > 0) {
    return { tags: directTags, endIdx: startIdx };
  }
  const strEnd = resolveFallbackStringCtorEnd(tokens, startIdx, endIdx, st);
  if (strEnd !== -1) {
    const mem = extractFallbackMemberMethods(tokens, strEnd, st);
    if (mem && mem.endIdx < endIdx) {
      const tags = mem.methods.filter((m) => STRING_SPECIAL_METHODS.has(m)).map((m) => `String.${m}`);
      if (tags.length > 0) return { tags: dedupeStrings(tags), endIdx: mem.endIdx };
    }
  }
  const refEnd = resolveFallbackReflectEnd(tokens, startIdx, endIdx, st);
  if (refEnd !== -1) {
    const mem = extractFallbackMemberMethods(tokens, refEnd, st);
    if (mem && mem.endIdx < endIdx) {
      const tags = mem.methods.filter((m) => REFLECT_DANGEROUS_METHODS.has(m)).map((m) => `Reflect.${m}`);
      if (tags.length > 0) return { tags: dedupeStrings(tags), endIdx: mem.endIdx };
    }
  }
  return null;
}

function resolveFallbackSpecialFnRange(tokens, startIdx, endIdx, state, depth = 0) {
  if (depth > 6 || startIdx >= endIdx) return [];
  const [s, e] = unwrapFallbackParensRange(tokens, startIdx, endIdx);
  if (s >= e) return [];
  const ternary = splitFallbackTopLevelTernary(tokens, s, e);
  if (ternary) {
    return dedupeStrings([
      ...resolveFallbackSpecialFnRange(tokens, ternary.qIdx + 1, ternary.colonIdx, state, depth + 1),
      ...resolveFallbackSpecialFnRange(tokens, ternary.colonIdx + 1, e, state, depth + 1),
    ]);
  }
  const logical = splitFallbackTopLevelLogical(tokens, s, e);
  if (logical) {
    return dedupeStrings([
      ...resolveFallbackSpecialFnRange(tokens, s, logical.opStart, state, depth + 1),
      ...resolveFallbackSpecialFnRange(tokens, logical.opEnd, e, state, depth + 1),
    ]);
  }
  const hit = resolveFallbackSpecialFnAt(tokens, s, e, state);
  return hit && hit.endIdx === e - 1 ? hit.tags : [];
}

function extractFallbackNumericCodePoints(tokens, argRanges, depth = 0) {
  if (!Array.isArray(argRanges) || argRanges.length === 0 || depth > 8) return null;
  const codes = [];
  for (let a = 0; a < argRanges.length; a += 1) {
    const [rawS, rawE] = argRanges[a];
    if (
      rawS + 3 < rawE &&
      tokens[rawS] &&
      tokens[rawS].value === '.' &&
      tokens[rawS + 1] &&
      tokens[rawS + 1].value === '.' &&
      tokens[rawS + 2] &&
      tokens[rawS + 2].value === '.'
    ) {
      const spreadRanges = extractFallbackArrayArgRanges(tokens, [rawS + 3, rawE], depth + 1);
      if (spreadRanges.length === 0) return null;
      const nested = extractFallbackNumericCodePoints(tokens, spreadRanges, depth + 1);
      if (!nested) return null;
      for (let j = 0; j < nested.length; j += 1) codes.push(nested[j]);
      continue;
    }
    const [as, ae] = unwrapFallbackParensRange(tokens, rawS, rawE);
    const numIdx = ae - as === 2 && tokens[as] && tokens[as].type === 'punct' && tokens[as].value === '+' ? as + 1 : as;
    if (ae - numIdx !== 1 || !tokens[numIdx] || tokens[numIdx].type !== 'number' || !Number.isInteger(tokens[numIdx].value)) {
      return null;
    }
    const cp = tokens[numIdx].value;
    if (cp < 0 || cp > 0x10ffff) return null;
    codes.push(cp);
  }
  return codes.length > 0 ? codes : null;
}

function evalFallbackTemplateLiteral(tokens, startIdx, endIdx, state, depth, useRaw = false) {
  let acc = [''];
  let i = startIdx;
  while (i < endIdx) {
    const t = tokens[i];
    if (t.type === 'string' && t.templatePart) {
      const seg = useRaw && typeof t.rawValue === 'string' ? t.rawValue : t.value;
      acc = combineCandidateLists(acc, [seg]);
      i += 1;
    } else if (t.type === 'punct' && t.value === '${') {
      const closeIdx = findMatchingClose(tokens, i, '${', '}');
      if (closeIdx === -1 || closeIdx >= endIdx) return [];
      const inner = evalFallbackStaticCandidates(tokens, i + 1, closeIdx, state, depth + 1);
      if (inner.length === 0) return [];
      acc = combineCandidateLists(acc, inner);
      i = closeIdx + 1;
    } else {
      break;
    }
  }
  return acc;
}

function tryEvalFallbackSpecialStringExpr(tokens, i, endIdx, state, depth) {
  const hit = resolveFallbackSpecialFnAt(tokens, i, endIdx, state);
  if (!hit) return null;
  if (hit.tags.includes('String.raw')) {
    const nextIdx = hit.endIdx + 1;
    if (nextIdx < endIdx && tokens[nextIdx] && tokens[nextIdx].type === 'string' && tokens[nextIdx].templatePart) {
      const tplEnd = findTemplateRangeEnd(tokens, nextIdx);
      if (tplEnd < endIdx) {
        const vals = evalFallbackTemplateLiteral(tokens, nextIdx, tplEnd + 1, state, depth + 1, true);
        if (vals.length > 0) return { vals, nextIdx: tplEnd + 1 };
      }
    }
  }
  const isCodePointFn = hit.tags.includes('String.fromCharCode') || hit.tags.includes('String.fromCodePoint');
  if (!isCodePointFn) return null;
  const directOpen = getCallOpenIndex(tokens, hit.endIdx);
  if (directOpen !== -1 && directOpen < endIdx) {
    const closeIdx = findMatchingClose(tokens, directOpen, '(', ')');
    if (closeIdx !== -1 && closeIdx < endIdx) {
      const codes = extractFallbackNumericCodePoints(tokens, extractCallArgRanges(tokens, directOpen));
      if (codes) return { vals: [String.fromCodePoint(...codes)], nextIdx: closeIdx + 1 };
    }
  }
  const metaMem = extractFallbackMemberMethods(tokens, hit.endIdx, state);
  if (metaMem && metaMem.endIdx < endIdx && (metaMem.methods.includes('call') || metaMem.methods.includes('apply'))) {
    const metaOpen = getCallOpenIndex(tokens, metaMem.endIdx);
    if (metaOpen !== -1 && metaOpen < endIdx) {
      const closeIdx = findMatchingClose(tokens, metaOpen, '(', ')');
      if (closeIdx !== -1 && closeIdx < endIdx) {
        const argRanges = extractCallArgRanges(tokens, metaOpen);
        const forwarded = metaMem.methods.includes('apply')
          ? extractFallbackArrayArgRanges(tokens, argRanges[1])
          : argRanges.slice(1);
        const codes = extractFallbackNumericCodePoints(tokens, forwarded);
        if (codes) return { vals: [String.fromCodePoint(...codes)], nextIdx: closeIdx + 1 };
      }
    }
  }
  return null;
}

function evalFallbackStaticCandidates(tokens, startIdx, endIdx, state = null, depth = 0) {
  if (depth > 8 || startIdx >= endIdx) return [];
  const st = asScannerState(state);
  const ternary = splitFallbackTopLevelTernary(tokens, startIdx, endIdx);
  if (ternary) {
    return dedupeStrings([
      ...evalFallbackStaticCandidates(tokens, ternary.qIdx + 1, ternary.colonIdx, st, depth + 1),
      ...evalFallbackStaticCandidates(tokens, ternary.colonIdx + 1, endIdx, st, depth + 1),
    ]);
  }
  const logical = splitFallbackTopLevelLogical(tokens, startIdx, endIdx);
  if (logical) {
    return dedupeStrings([
      ...evalFallbackStaticCandidates(tokens, startIdx, logical.opStart, st, depth + 1),
      ...evalFallbackStaticCandidates(tokens, logical.opEnd, endIdx, st, depth + 1),
    ]);
  }
  let acc = [''];
  let hasStr = false;
  let i = startIdx;
  while (i < endIdx) {
    const t = tokens[i];
    const inlineAssign =
      t.type === 'ident' &&
      !FALLBACK_NON_ASSIGN_PREFIX_KW.has(t.value) &&
      (i === startIdx ||
        (tokens[i - 1].type === 'punct' &&
          (tokens[i - 1].value === '=' ||
            tokens[i - 1].value === ',' ||
            tokens[i - 1].value === '(' ||
            tokens[i - 1].value === '${')))
        ? getFallbackAssignInfo(tokens, i)
        : null;
    if (inlineAssign && inlineAssign.rhsStart < endIdx) {
      const rhsCands = evalFallbackStaticCandidates(tokens, inlineAssign.rhsStart, endIdx, st, depth + 1);
      if (inlineAssign.op === '=') {
        return rhsCands;
      }
      if (inlineAssign.op === '+=') {
        return combineCandidateLists(getConstCandidateList(st, t.value), rhsCands);
      }
      return dedupeStrings([...getConstCandidateList(st, t.value), ...rhsCands]);
    }
    if (t.type === 'string') {
      acc = combineCandidateLists(acc, [t.value]);
      hasStr = true;
      i += 1;
    } else if (t.type === 'punct' && t.value === '+') {
      i += 1;
    } else if (t.type === 'punct' && t.value === ',') {
      acc = [''];
      hasStr = false;
      i += 1;
    } else if (t.type === 'punct' && (t.value === '(' || t.value === '${')) {
      const closeVal = t.value === '(' ? ')' : '}';
      const closeIdx = findMatchingClose(tokens, i, t.value, closeVal);
      if (closeIdx === -1 || closeIdx >= endIdx) return [];
      const innerCands = evalFallbackStaticCandidates(tokens, i + 1, closeIdx, st, depth + 1);
      if (innerCands.length === 0) return [];
      acc = combineCandidateLists(acc, innerCands);
      hasStr = true;
      i = closeIdx + 1;
    } else if (t.type === 'ident') {
      const specialEval = tryEvalFallbackSpecialStringExpr(tokens, i, endIdx, st, depth);
      if (specialEval) {
        acc = combineCandidateLists(acc, specialEval.vals);
        hasStr = true;
        i = specialEval.nextIdx;
      } else if (
        st &&
        getConstCandidateList(st, t.value).length > 0 &&
        (i + 1 >= endIdx ||
          (tokens[i + 1].type === 'punct' &&
            (tokens[i + 1].value === '+' || tokens[i + 1].value === ',' || tokens[i + 1].value === '}')))
      ) {
        acc = combineCandidateLists(acc, getConstCandidateList(st, t.value));
        hasStr = true;
        i += 1;
      } else {
        let nextComma = -1;
        let braceD = 0;
        for (let k = i; k < endIdx; k += 1) {
          if (tokens[k].type === 'punct') {
            const v = tokens[k].value;
            if (v === '(' || v === '[' || v === '{' || v === '${') braceD += 1;
            else if (v === ')' || v === ']' || v === '}') braceD -= 1;
            else if (v === ',' && braceD === 0) {
              nextComma = k;
              break;
            }
          }
        }
        if (nextComma !== -1) {
          acc = [''];
          hasStr = false;
          i = nextComma + 1;
        } else {
          return [];
        }
      }
    } else if (t.type === 'punct' && t.value === '[') {
      const arrClose = findMatchingClose(tokens, i, '[', ']');
      const joinMem = arrClose !== -1 && arrClose < endIdx ? extractFallbackMemberMethods(tokens, arrClose, st) : null;
      const joinOpen =
        joinMem && joinMem.endIdx < endIdx && joinMem.methods.includes('join')
          ? getCallOpenIndex(tokens, joinMem.endIdx)
          : -1;
      const callClose = joinOpen !== -1 && joinOpen < endIdx ? findMatchingClose(tokens, joinOpen, '(', ')') : -1;
      if (callClose !== -1 && callClose < endIdx) {
        const arrRanges = extractFallbackArrayArgRanges(tokens, [i, arrClose + 1]);
        const joinArgs = extractCallArgRanges(tokens, joinOpen);
        const seps =
          joinArgs.length > 0
            ? evalFallbackStaticCandidates(tokens, joinArgs[0][0], joinArgs[0][1], st, depth + 1)
            : [','];
        if (seps.length === 0) return [];
        const joinedOut = [];
        for (let s = 0; s < seps.length; s += 1) {
          let sepAcc = [''];
          let okParts = true;
          for (let p = 0; p < arrRanges.length; p += 1) {
            const vals = evalFallbackStaticCandidates(tokens, arrRanges[p][0], arrRanges[p][1], st, depth + 1);
            if (vals.length === 0) {
              okParts = false;
              break;
            }
            if (p > 0) sepAcc = combineCandidateLists(sepAcc, [seps[s]]);
            sepAcc = combineCandidateLists(sepAcc, vals);
          }
          if (okParts) {
            for (let q = 0; q < sepAcc.length; q += 1) joinedOut.push(sepAcc[q]);
          }
        }
        if (joinedOut.length > 0) {
          acc = combineCandidateLists(acc, dedupeStrings(joinedOut));
          hasStr = true;
          i = callClose + 1;
          continue;
        }
      }
      return [];
    } else {
      let nextComma = -1;
      let braceD = 0;
      for (let k = i; k < endIdx; k += 1) {
        if (tokens[k].type === 'punct') {
          const v = tokens[k].value;
          if (v === '(' || v === '[' || v === '{' || v === '${') braceD += 1;
          else if (v === ')' || v === ']' || v === '}') braceD -= 1;
          else if (v === ',' && braceD === 0) {
            nextComma = k;
            break;
          }
        }
      }
      if (nextComma !== -1) {
        acc = [''];
        hasStr = false;
        i = nextComma + 1;
      } else {
        return [];
      }
    }
  }
  return hasStr ? dedupeStrings(acc) : [];
}

function evalFallbackStaticRange(tokens, startIdx, endIdx, state = null, depth = 0) {
  const cands = evalFallbackStaticCandidates(tokens, startIdx, endIdx, state, depth);
  return cands.length > 0 ? cands[0] : null;
}

const FALLBACK_NON_ASSIGN_PREFIX_KW = new Set([
  'const',
  'let',
  'var',
  'return',
  'throw',
  'case',
  'yield',
  'await',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'new',
]);

function findFallbackAssignExprEnd(tokens, startIdx) {
  let exprEnd = startIdx;
  let depth = 0;
  while (exprEnd < tokens.length) {
    if (depth === 0 && exprEnd > startIdx && isFallbackAsiBreak(tokens, exprEnd)) {
      break;
    }
    const et = tokens[exprEnd];
    if (et.type === 'punct') {
      if (et.value === '(' || et.value === '[' || et.value === '{' || et.value === '${') depth += 1;
      else if (et.value === ')' || et.value === ']' || et.value === '}') {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && (et.value === ';' || et.value === ',')) {
        break;
      }
    }
    exprEnd += 1;
  }
  return exprEnd;
}

function getFallbackAssignInfo(tokens, i) {
  const t = tokens[i];
  if (!t || t.type !== 'ident' || FALLBACK_NON_ASSIGN_PREFIX_KW.has(t.value)) return null;
  const prevTok = i > 0 ? tokens[i - 1] : null;
  if (
    prevTok &&
    prevTok.type === 'punct' &&
    (prevTok.value === '.' ||
      prevTok.value === '?.' ||
      prevTok.value === '=' ||
      prevTok.value === '!' ||
      prevTok.value === '<' ||
      prevTok.value === '>')
  ) {
    return null;
  }
  const t1 = tokens[i + 1];
  const t2 = tokens[i + 2];
  const t3 = tokens[i + 3];
  if (!t1 || t1.type !== 'punct') return null;
  if (t1.value === '=') {
    if (t2 && t2.type === 'punct' && (t2.value === '=' || t2.value === '>')) return null;
    return { op: '=', rhsStart: i + 2 };
  }
  if (t1.value === '+' && t2 && t2.type === 'punct' && t2.value === '=') {
    return { op: '+=', rhsStart: i + 3 };
  }
  if (
    t2 &&
    t2.type === 'punct' &&
    t3 &&
    t3.type === 'punct' &&
    t3.value === '=' &&
    ((t1.value === '|' && t2.value === '|') ||
      (t1.value === '&' && t2.value === '&') ||
      (t1.value === '?' && t2.value === '?'))
  ) {
    return { op: `${t1.value}${t2.value}=`, rhsStart: i + 4 };
  }
  return null;
}

function isSimpleAssignTarget(tokens, i) {
  return getFallbackAssignInfo(tokens, i) !== null;
}

function isFallbackDirectReflectExpr(tokens, startIdx, endIdx, constMap, aliases) {
  if (startIdx >= endIdx) return false;
  for (let k = startIdx; k < endIdx; k += 1) {
    const t = tokens[k];
    if (t && t.type === 'punct' && t.value === '{') {
      return false;
    }
  }
  const names = extractFallbackTargetNames(tokens, [startIdx, endIdx], constMap);
  return names.some((n) => aliases.has(n));
}

function extractCallArgRanges(tokens, openParenIdx) {
  const closeIdx = findMatchingClose(tokens, openParenIdx, '(', ')');
  if (closeIdx === -1) return [];
  const ranges = [];
  let start = openParenIdx + 1;
  let depth = 0;
  for (let k = openParenIdx + 1; k < closeIdx; k += 1) {
    if (tokens[k].type === 'punct') {
      const v = tokens[k].value;
      if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
      else if (v === ')' || v === ']' || v === '}') depth -= 1;
      else if (v === ',' && depth === 0) {
        ranges.push([start, k]);
        start = k + 1;
      }
    }
  }
  if (start < closeIdx) ranges.push([start, closeIdx]);
  return ranges;
}

function getCallOpenIndex(tokens, idx) {
  let cur = idx + 1;
  while (cur < tokens.length && tokens[cur].type === 'punct' && tokens[cur].value === ')') {
    cur += 1;
  }
  const next = tokens[cur];
  if (next && next.type === 'punct' && next.value === '(') return cur;
  if (next && next.type === 'punct' && next.value === '?.' && tokens[cur + 1] && tokens[cur + 1].value === '(') {
    return cur + 1;
  }
  return -1;
}

function checkFallbackDomArgRanges(name, tokens, args, violations, constMap = null) {
  if (!args || args.length === 0) return;
  if (name === 'createElement' || name === 'createElementNS') {
    const r = name === 'createElementNS' ? args[1] : args[0];
    const vals = r ? evalFallbackStaticCandidates(tokens, r[0], r[1], constMap) : [];
    for (let i = 0; i < vals.length; i += 1) {
      const norm = vals[i].trim().toLowerCase();
      if (FORBIDDEN_CREATE_TAGS.has(norm)) {
        violations.push(`Forbidden DOM element creation sink: ${name}(${norm})`);
      }
    }
  } else if (name === 'setAttribute' || name === 'setAttributeNS') {
    const r = name === 'setAttributeNS' ? args[1] : args[0];
    const vals = r ? evalFallbackStaticCandidates(tokens, r[0], r[1], constMap) : [];
    for (let i = 0; i < vals.length; i += 1) {
      const lower = vals[i].trim().toLowerCase();
      if (lower.startsWith('on') || lower === 'srcdoc') {
        violations.push(`Forbidden attribute sink: ${name}(${lower})`);
      }
    }
  } else if (DESCRIPTOR_CALL_NAMES.has(name) && args.length >= 2 && args[1]) {
    const propVals = evalFallbackStaticCandidates(tokens, args[1][0], args[1][1], constMap);
    for (let i = 0; i < propVals.length; i += 1) {
      if (isDangerousDescriptorProp(propVals[i])) {
        violations.push(`Forbidden descriptor sink: ${name}(${propVals[i]})`);
      }
    }
  }
}

function checkFallbackDomCall(name, tokens, callOpenIdx, violations, constMap = null) {
  checkFallbackDomArgRanges(name, tokens, extractCallArgRanges(tokens, callOpenIdx), violations, constMap);
}

function checkFallbackTimerArgRanges(name, tokens, argRanges, violations, constMap = null) {
  if (!TIMER_CALL_NAMES.has(name) || !argRanges || argRanges.length === 0) return;
  const [aStart, aEnd] = argRanges[0];
  const staticCands = evalFallbackStaticCandidates(tokens, aStart, aEnd, constMap);
  const hasTemplatePart = tokens.slice(aStart, aEnd).some((t) => t && t.type === 'string' && t.templatePart);
  if (staticCands.length > 0 || hasTemplatePart) {
    violations.push(`Forbidden string timer sink: ${name}`);
  }
}

function checkFallbackTimerCall(name, tokens, callOpenIdx, violations, constMap = null) {
  if (!TIMER_CALL_NAMES.has(name) || callOpenIdx === -1) return;
  checkFallbackTimerArgRanges(name, tokens, extractCallArgRanges(tokens, callOpenIdx), violations, constMap);
}

function extractFallbackArrayArgRanges(tokens, range, depth = 0) {
  if (!range || range[0] >= range[1] || depth > 8) return [];
  let start = range[0];
  while (start < range[1] && tokens[start] && tokens[start].type === 'punct' && tokens[start].value === '(') {
    start += 1;
  }
  const openTok = tokens[start];
  if (!openTok || openTok.type !== 'punct' || openTok.value !== '[') return [];
  const closeIdx = findMatchingClose(tokens, start, '[', ']');
  if (closeIdx === -1 || closeIdx >= range[1]) return [];
  const rawItems = [];
  let itemStart = start + 1;
  let braceDepth = 0;
  for (let k = start + 1; k < closeIdx; k += 1) {
    if (tokens[k].type === 'punct') {
      const v = tokens[k].value;
      if (v === '(' || v === '[' || v === '{' || v === '${') braceDepth += 1;
      else if (v === ')' || v === ']' || v === '}') braceDepth -= 1;
      else if (v === ',' && braceDepth === 0) {
        rawItems.push([itemStart, k]);
        itemStart = k + 1;
      }
    }
  }
  if (itemStart < closeIdx) rawItems.push([itemStart, closeIdx]);
  const out = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const [rStart, rEnd] = rawItems[i];
    if (
      rStart + 3 < rEnd &&
      tokens[rStart].value === '.' &&
      tokens[rStart + 1].value === '.' &&
      tokens[rStart + 2].value === '.' &&
      tokens[rStart + 3].value === '['
    ) {
      const nested = extractFallbackArrayArgRanges(tokens, [rStart + 3, rEnd], depth + 1);
      for (let j = 0; j < nested.length; j += 1) out.push(nested[j]);
    } else {
      out.push([rStart, rEnd]);
    }
  }
  return out;
}

function extractFallbackTargetNames(tokens, range, constMap = null) {
  if (!range || range[0] >= range[1]) return [];
  for (let k = range[1] - 1; k >= range[0]; k -= 1) {
    const tok = tokens[k];
    if (!tok) continue;
    if (tok.type === 'punct' && tok.value === ']') {
      const openIdx = findEnclosingOpenDelimiter(tokens, k, '[', ']');
      if (openIdx >= range[0]) {
        return evalFallbackStaticCandidates(tokens, openIdx + 1, k, constMap);
      }
    }
    if (tok.type === 'ident') {
      return [tok.value];
    }
  }
  return [];
}

function extractFallbackTargetName(tokens, range, constMap = null) {
  const cands = extractFallbackTargetNames(tokens, range, constMap);
  return cands.length > 0 ? cands[0] : null;
}

function extractFallbackMemberMethods(tokens, idx, constMap = null) {
  let cur = idx + 1;
  while (cur < tokens.length && tokens[cur].type === 'punct' && tokens[cur].value === ')') {
    cur += 1;
  }
  const tok = tokens[cur];
  if (!tok || tok.type !== 'punct') return null;
  if ((tok.value === '.' || tok.value === '?.') && tokens[cur + 1] && tokens[cur + 1].type === 'ident') {
    return { methods: [tokens[cur + 1].value], method: tokens[cur + 1].value, endIdx: cur + 1 };
  }
  const bracketIdx =
    tok.value === '?.' && tokens[cur + 1] && tokens[cur + 1].value === '[' ? cur + 1 : tok.value === '[' ? cur : -1;
  if (bracketIdx !== -1) {
    const closeIdx = findMatchingClose(tokens, bracketIdx, '[', ']');
    if (closeIdx !== -1) {
      const methods = evalFallbackStaticCandidates(tokens, bracketIdx + 1, closeIdx, constMap);
      if (methods.length > 0) return { methods, method: methods[0], endIdx: closeIdx };
    }
  }
  return null;
}

function extractFallbackMemberMethod(tokens, idx, constMap = null) {
  return extractFallbackMemberMethods(tokens, idx, constMap);
}

function checkFallbackResolvedArgs(targetName, tokens, args, violations, labelPrefix = 'indirect', constMap = null) {
  if (!targetName) return;
  checkIndirectTargetName(targetName, violations, labelPrefix);
  checkFallbackTimerArgRanges(targetName, tokens, args, violations, constMap);
  checkFallbackDomArgRanges(targetName, tokens, args, violations, constMap);
}

function checkFallbackChainedMetaCall(metaOp, targetRange, forwardedRanges, tokens, violations, labelPrefix, constMap = null) {
  if (!META_CALL_NAMES.has(metaOp)) return;
  const chainedTarget = extractFallbackTargetName(tokens, targetRange, constMap);
  const chainedArgs =
    metaOp === 'apply' ? extractFallbackArrayArgRanges(tokens, forwardedRanges[1]) : forwardedRanges.slice(1);
  checkFallbackResolvedArgs(chainedTarget, tokens, chainedArgs, violations, labelPrefix, constMap);
}

function checkFallbackIndirectCall(targetName, tokens, idx, violations, constMap = null) {
  const member = extractFallbackMemberMethod(tokens, idx, constMap);
  if (!member || !META_CALL_NAMES.has(member.method)) return;
  let curName = targetName;
  let curEndIdx = member.endIdx;
  let curOp = member.method;
  let metaMode = null;
  let needsThisArg = false;
  let accumRanges = [];
  for (let hop = 0; hop < 16; hop += 1) {
    const openIdx = getCallOpenIndex(tokens, curEndIdx);
    if (openIdx === -1) break;
    const closeIdx = findMatchingClose(tokens, openIdx, '(', ')');
    if (closeIdx === -1) break;
    const argRanges = extractCallArgRanges(tokens, openIdx);
    if (META_CALL_NAMES.has(curName) && curOp) {
      metaMode = curName;
      const opArgs =
        curOp === 'apply'
          ? extractFallbackArrayArgRanges(tokens, argRanges[1])
          : curOp === 'call'
            ? argRanges.slice(1)
            : argRanges;
      curName = extractFallbackTargetName(tokens, opArgs[0], constMap);
      if (opArgs.length >= 2) {
        accumRanges = accumRanges.concat(opArgs.slice(2));
        needsThisArg = false;
      } else {
        needsThisArg = metaMode === 'call' || metaMode === 'apply';
      }
    } else if (curOp === 'bind') {
      accumRanges = accumRanges.concat(argRanges.slice(1));
    } else if (curOp === 'apply') {
      const appArgs = extractFallbackArrayArgRanges(tokens, argRanges[1]);
      checkFallbackResolvedArgs(curName, tokens, accumRanges.concat(appArgs), violations, 'chained indirect', constMap);
      curName = null;
    } else if (curOp === 'call') {
      checkFallbackResolvedArgs(curName, tokens, accumRanges.concat(argRanges.slice(1)), violations, 'chained indirect', constMap);
      curName = null;
    } else {
      let outerForwarded = argRanges;
      if (metaMode === 'apply') {
        outerForwarded = extractFallbackArrayArgRanges(tokens, needsThisArg ? argRanges[1] : argRanges[0]);
      } else if (metaMode === 'call') {
        outerForwarded = needsThisArg ? argRanges.slice(1) : argRanges;
      }
      checkFallbackResolvedArgs(curName, tokens, accumRanges.concat(outerForwarded), violations, 'delayed bind', constMap);
      curName = null;
    }
    if (!curName) break;
    const nextMember = extractFallbackMemberMethod(tokens, closeIdx, constMap);
    if (nextMember && META_CALL_NAMES.has(nextMember.method)) {
      curOp = nextMember.method;
      curEndIdx = nextMember.endIdx;
    } else {
      curOp = null;
      curEndIdx = closeIdx;
      if (getCallOpenIndex(tokens, curEndIdx) === -1) break;
    }
  }
}

function findTemplateRangeEnd(tokens, startIdx) {
  let depth = 0;
  for (let k = startIdx; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.type === 'punct') {
      if (t.value === '${' || t.value === '(' || t.value === '[' || t.value === '{') depth += 1;
      else if ((t.value === ')' || t.value === ']' || t.value === '}') && depth > 0) depth -= 1;
      continue;
    }
    if (t.type === 'string' && t.templatePart && depth === 0) {
      const nextTok = tokens[k + 1];
      if (!nextTok || nextTok.type !== 'punct' || nextTok.value !== '${') {
        return k;
      }
    }
  }
  return startIdx;
}

function checkFallbackTaggedTemplate(targetName, tokens, endIdx, violations, constMap = null) {
  if (!targetName) return;
  let cur = endIdx + 1;
  while (cur < tokens.length && tokens[cur].type === 'punct' && tokens[cur].value === ')') {
    cur += 1;
  }
  const nextTok = tokens[cur];
  if (!nextTok || nextTok.type !== 'string' || !nextTok.templatePart) return;
  checkIndirectTargetName(targetName, violations, 'tagged template');
  if (TIMER_CALL_NAMES.has(targetName)) {
    violations.push(`Forbidden string timer sink: ${targetName}`);
  }
  const tplEnd = findTemplateRangeEnd(tokens, cur);
  const fullStatic = evalFallbackStaticRange(tokens, cur, tplEnd + 1, constMap);
  const effectiveRange = fullStatic !== null ? [cur, tplEnd + 1] : [cur, cur + 1];
  checkFallbackDomArgRanges(targetName, tokens, [effectiveRange, effectiveRange], violations, constMap);
}

function isFallbackReflectDestructuring(tokens, idx, state = null) {
  const st = asScannerState(state);
  const reflectAliases = st ? st.reflectAliases : null;
  const openBrace = findEnclosingOpenDelimiter(tokens, idx, '{', '}');
  if (openBrace === -1) return false;
  let box = { openIdx: openBrace, openCh: '{', closeCh: '}' };
  for (let hop = 0; hop < 8; hop += 1) {
    const closeIdx = findMatchingClose(tokens, box.openIdx, box.openCh, box.closeCh);
    if (closeIdx === -1) return false;
    const eqTok = tokens[closeIdx + 1];
    if (eqTok && eqTok.type === 'punct' && eqTok.value === '=') {
      const rhsEnd = findFallbackAssignExprEnd(tokens, closeIdx + 2);
      if (resolveFallbackReflectEnd(tokens, closeIdx + 2, rhsEnd, st) !== -1) {
        return true;
      }
      const targetNames = extractFallbackTargetNames(tokens, [closeIdx + 2, rhsEnd], st);
      if (targetNames.some((n) => n === 'Reflect' || Boolean(reflectAliases && reflectAliases.has(n)))) {
        return true;
      }
      for (let k = closeIdx + 2; k < rhsEnd; k += 1) {
        const rt = tokens[k];
        if (
          rt &&
          rt.type === 'ident' &&
          (rt.value === 'Reflect' || Boolean(reflectAliases && reflectAliases.has(rt.value))) &&
          !(tokens[k + 1] && tokens[k + 1].value === ':')
        ) {
          return true;
        }
      }
      return false;
    }
    const parentBox = findEnclosingContainer(tokens, box.openIdx);
    if (!parentBox || (parentBox.openCh !== '{' && parentBox.openCh !== '[')) break;
    box = parentBox;
  }
  return false;
}

function checkFallbackReflectMethodCall(method, tokens, argRanges, violations, state = null) {
  if (method === 'apply') {
    const targetNames = extractFallbackTargetNames(tokens, argRanges[0], state);
    const forwarded = extractFallbackArrayArgRanges(tokens, argRanges[2]);
    for (let ti = 0; ti < targetNames.length; ti += 1) {
      const targetName = targetNames[ti];
      if (META_CALL_NAMES.has(targetName)) {
        const directTarget = extractFallbackTargetName(tokens, argRanges[1], state);
        if (directTarget) {
          checkFallbackChainedMetaCall(targetName, argRanges[1], forwarded, tokens, violations, 'Reflect.apply', state);
        } else {
          const innerTargets = extractFallbackTargetNames(tokens, forwarded[0], state);
          const innerArgs =
            targetName === 'apply' ? extractFallbackArrayArgRanges(tokens, forwarded[2]) : forwarded.slice(2);
          for (let ii = 0; ii < innerTargets.length; ii += 1) {
            checkFallbackResolvedArgs(innerTargets[ii], tokens, innerArgs, violations, 'Reflect.apply', state);
          }
        }
      } else {
        checkFallbackResolvedArgs(targetName, tokens, forwarded, violations, 'Reflect.apply', state);
      }
    }
  } else if (method === 'construct') {
    const ctorNames = argRanges[0] ? extractFallbackTargetNames(tokens, argRanges[0], state) : [];
    for (let ci = 0; ci < ctorNames.length; ci += 1) {
      const ctorName = ctorNames[ci];
      checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
      if (ctorName === 'constructor') {
        violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
      }
    }
  } else if (method === 'get' || method === 'set') {
    const keyNames = argRanges[1] ? evalFallbackStaticCandidates(tokens, argRanges[1][0], argRanges[1][1], state) : [];
    for (let ki = 0; ki < keyNames.length; ki += 1) {
      if (isForbiddenSinkName(keyNames[ki])) {
        violations.push(`Forbidden Reflect.${method} dynamic code sink: ${keyNames[ki]}`);
      }
    }
  } else if (DESCRIPTOR_CALL_NAMES.has(method)) {
    const keyNames = argRanges[1] ? evalFallbackStaticCandidates(tokens, argRanges[1][0], argRanges[1][1], state) : [];
    for (let ki = 0; ki < keyNames.length; ki += 1) {
      if (isDangerousDescriptorProp(keyNames[ki])) {
        violations.push(`Forbidden Reflect.${method} descriptor sink: ${keyNames[ki]}`);
      }
    }
  }
}

function checkFallbackReflectMember(tokens, reflectEndIdx, violations, state = null) {
  const reflectMember = extractFallbackMemberMethods(tokens, reflectEndIdx, state);
  if (!reflectMember) return;
  const methods = reflectMember.methods || [reflectMember.method];
  const rOpen = getCallOpenIndex(tokens, reflectMember.endIdx);
  if (rOpen !== -1) {
    const argRanges = extractCallArgRanges(tokens, rOpen);
    for (let m = 0; m < methods.length; m += 1) {
      checkFallbackReflectMethodCall(methods[m], tokens, argRanges, violations, state);
    }
    return;
  }
  const metaMem = extractFallbackMemberMethods(tokens, reflectMember.endIdx, state);
  if (metaMem && (metaMem.methods.includes('call') || metaMem.methods.includes('apply'))) {
    const metaOpen = getCallOpenIndex(tokens, metaMem.endIdx);
    if (metaOpen !== -1) {
      const argRanges = extractCallArgRanges(tokens, metaOpen);
      const forwarded = metaMem.methods.includes('apply')
        ? extractFallbackArrayArgRanges(tokens, argRanges[1])
        : argRanges.slice(1);
      for (let m = 0; m < methods.length; m += 1) {
        checkFallbackReflectMethodCall(methods[m], tokens, forwarded, violations, state);
      }
    }
  }
}

function findEnclosingOpenDelimiter(tokens, startIdx, openCh, closeCh) {
  if (tokens._enclosingOpen && startIdx >= 0 && startIdx < tokens._enclosingOpen.length) {
    if (
      tokens._pairIndex &&
      tokens[startIdx] &&
      tokens[startIdx].type === 'punct' &&
      tokens[startIdx].value === closeCh
    ) {
      const paired = tokens._pairIndex[startIdx];
      if (paired !== -1 && tokens[paired] && tokens[paired].value === openCh) return paired;
    }
    let cur = tokens._enclosingOpen[startIdx];
    while (cur !== -1) {
      if (tokens[cur] && tokens[cur].type === 'punct' && tokens[cur].value === openCh) return cur;
      cur = tokens._enclosingOpen[cur];
    }
    return -1;
  }
  let depth = 0;
  for (let k = startIdx - 1; k >= 0; k -= 1) {
    const t = tokens[k];
    if (!t || t.type !== 'punct') continue;
    if (t.value === closeCh) depth += 1;
    else if (t.value === openCh) {
      if (depth === 0) return k;
      depth -= 1;
    }
  }
  return -1;
}

function findEnclosingContainer(tokens, startIdx) {
  if (tokens._enclosingOpen && startIdx >= 0 && startIdx < tokens._enclosingOpen.length) {
    let cur = tokens._enclosingOpen[startIdx];
    while (cur !== -1) {
      const t = tokens[cur];
      if (t && t.type === 'punct') {
        if (t.value === '{') return { openIdx: cur, openCh: '{', closeCh: '}' };
        if (t.value === '[') return { openIdx: cur, openCh: '[', closeCh: ']' };
      }
      cur = tokens._enclosingOpen[cur];
    }
    return null;
  }
  let braceDepth = 0;
  let bracketDepth = 0;
  for (let k = startIdx - 1; k >= 0; k -= 1) {
    const t = tokens[k];
    if (!t || t.type !== 'punct') continue;
    if (t.value === '}') braceDepth += 1;
    else if (t.value === '{') {
      if (braceDepth === 0) return { openIdx: k, openCh: '{', closeCh: '}' };
      braceDepth -= 1;
    } else if (t.value === ']') bracketDepth += 1;
    else if (t.value === '[') {
      if (bracketDepth === 0) return { openIdx: k, openCh: '[', closeCh: ']' };
      bracketDepth -= 1;
    }
  }
  return null;
}

function isInFunctionParamList(tokens, openBraceIdx) {
  const openParen = findEnclosingOpenDelimiter(tokens, openBraceIdx, '(', ')');
  if (openParen === -1) return false;
  const closeParen = findMatchingClose(tokens, openParen, '(', ')');
  if (closeParen === -1) return false;
  const beforeParen = openParen > 0 ? tokens[openParen - 1] : null;
  if (beforeParen && beforeParen.type === 'ident' && FALLBACK_METHOD_EXCLUDE_KW.has(beforeParen.value) && beforeParen.value !== 'function') {
    return false;
  }
  const afterParen = tokens[closeParen + 1];
  if (
    afterParen &&
    (afterParen.value === '{' ||
      afterParen.value === '=>' ||
      (afterParen.value === '=' && tokens[closeParen + 2] && tokens[closeParen + 2].value === '>'))
  ) {
    return true;
  }
  if (beforeParen && beforeParen.type === 'ident' && beforeParen.value === 'function') return true;
  const beforeBefore = openParen > 1 ? tokens[openParen - 2] : null;
  return Boolean(beforeBefore && beforeBefore.type === 'ident' && beforeBefore.value === 'function');
}

function isInDestructuringObjectPattern(tokens, idx) {
  let cur = idx;
  for (let hop = 0; hop < 128; hop += 1) {
    const box =
      hop === 0
        ? (() => {
            const openIdx = findEnclosingOpenDelimiter(tokens, cur, '{', '}');
            return openIdx === -1 ? null : { openIdx, openCh: '{', closeCh: '}' };
          })()
        : findEnclosingContainer(tokens, cur);
    if (!box) return false;
    const { openIdx, openCh, closeCh } = box;
    const closeIdx = findMatchingClose(tokens, openIdx, openCh, closeCh);
    const nextAfterClose = closeIdx !== -1 ? tokens[closeIdx + 1] : null;
    if (
      nextAfterClose &&
      nextAfterClose.value === '=' &&
      !(tokens[closeIdx + 2] && (tokens[closeIdx + 2].value === '=' || tokens[closeIdx + 2].value === '>'))
    ) {
      return true;
    }
    if (nextAfterClose && nextAfterClose.type === 'ident' && (nextAfterClose.value === 'of' || nextAfterClose.value === 'in')) {
      return true;
    }
    const prevOpen = openIdx > 0 ? tokens[openIdx - 1] : null;
    if (prevOpen && prevOpen.type === 'ident' && (prevOpen.value === 'const' || prevOpen.value === 'let' || prevOpen.value === 'var')) {
      return true;
    }
    if (isInFunctionParamList(tokens, openIdx)) return true;
    cur = openIdx;
  }
  return false;
}

function checkFallbackIdent(tokens, i, violations, state = null) {
  const st = asScannerState(state);
  const reflectAliases = st ? st.reflectAliases : null;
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
  const inDestructPattern = isInDestructuringObjectPattern(tokens, i);
  const isDestructKey =
    inDestructPattern &&
    Boolean(prev && (prev.value === '{' || prev.value === ',')) &&
    Boolean(!next || next.value === ':' || next.value === ',' || next.value === '}' || next.value === '=');
  if (isDestructKey) {
    if (isForbiddenSinkName(tok.value)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${tok.value}`);
    } else if (REFLECT_DANGEROUS_METHODS.has(tok.value) && isFallbackReflectDestructuring(tokens, i, st)) {
      violations.push(`Forbidden Reflect destructuring sink: ${tok.value}`);
    }
  }
  const isObjDefKey =
    Boolean(next && next.value === ':' && prev && (prev.value === '{' || prev.value === ',')) &&
    !inDestructPattern;
  if ((FORBIDDEN_CALL_NAMES.has(tok.value) || FORBIDDEN_WORKER_NAMES.has(tok.value)) && !isObjDefKey && !isDestructKey) {
    violations.push(`Forbidden dynamic code sink: ${tok.value}`);
  }
  if (tok.value === 'import' && callOpenIdx !== -1) {
    violations.push('Forbidden dynamic import() sink');
  }
  checkFallbackTimerCall(tok.value, tokens, callOpenIdx, violations, st);
  if (callOpenIdx !== -1) {
    checkFallbackDomCall(tok.value, tokens, callOpenIdx, violations, st);
  }
  checkFallbackTaggedTemplate(tok.value, tokens, i, violations, st);
  checkFallbackIndirectCall(tok.value, tokens, i, violations, st);
  if (tok.value === 'Reflect' || (reflectAliases && reflectAliases.has(tok.value))) {
    checkFallbackReflectMember(tokens, i, violations, st);
  }
  const specialTags = !isDotPunct(prev) ? getSpecialFnTagList(st, tok.value) : [];
  if (specialTags.length > 0) {
    const reflectMethods = specialTags.filter((tag) => tag.startsWith('Reflect.')).map((tag) => tag.slice('Reflect.'.length));
    if (reflectMethods.length > 0) {
      if (callOpenIdx !== -1) {
        const argRanges = extractCallArgRanges(tokens, callOpenIdx);
        for (let m = 0; m < reflectMethods.length; m += 1) {
          checkFallbackReflectMethodCall(reflectMethods[m], tokens, argRanges, violations, st);
        }
      } else {
        const metaMem = extractFallbackMemberMethods(tokens, i, st);
        if (metaMem && (metaMem.methods.includes('call') || metaMem.methods.includes('apply'))) {
          const metaOpen = getCallOpenIndex(tokens, metaMem.endIdx);
          if (metaOpen !== -1) {
            const argRanges = extractCallArgRanges(tokens, metaOpen);
            const forwarded = metaMem.methods.includes('apply')
              ? extractFallbackArrayArgRanges(tokens, argRanges[1])
              : argRanges.slice(1);
            for (let m = 0; m < reflectMethods.length; m += 1) {
              checkFallbackReflectMethodCall(reflectMethods[m], tokens, forwarded, violations, st);
            }
          }
        }
      }
    }
  }
  if (tok.value === 'constructor') {
    const chainedCtor = isDotPunct(next) && tokens[i + 2] && tokens[i + 2].value === 'constructor';
    const taggedCtor = Boolean(next && next.type === 'string' && next.templatePart);
    let isClassMethodDef = false;
    if (callOpenIdx !== -1 && !isDotPunct(prev)) {
      const closeCallIdx = findMatchingClose(tokens, callOpenIdx, '(', ')');
      if (closeCallIdx !== -1 && tokens[closeCallIdx + 1] && tokens[closeCallIdx + 1].value === '{') {
        isClassMethodDef = true;
      }
    }
    if (isDotPunct(prev) || chainedCtor || (callOpenIdx !== -1 && !isClassMethodDef) || taggedCtor) {
      violations.push('Forbidden constructor escape sink');
    }
  }
}

function isComputedMemberBracket(tokens, bracketIdx) {
  const prev = bracketIdx > 0 ? tokens[bracketIdx - 1] : null;
  if (!prev) return false;
  if (prev.type === 'punct') {
    return prev.value === ')' || prev.value === ']' || prev.value === '?.';
  }
  if (prev.type === 'ident') {
    return !FALLBACK_NON_ASSIGN_PREFIX_KW.has(prev.value) && !FALLBACK_ASI_STMT_START_KW.has(prev.value);
  }
  return prev.type === 'string';
}

function checkFallbackComputed(tokens, i, violations, state = null) {
  const st = asScannerState(state);
  const prev = i > 0 ? tokens[i - 1] : null;
  const owner = prev && prev.value === '?.' && i > 1 ? tokens[i - 2] : prev;
  const closeIdx = findMatchingClose(tokens, i, '[', ']');
  if (closeIdx === -1) return;
  const afterClose = tokens[closeIdx + 1];
  const isDestructPattern = Boolean(
    prev &&
      (prev.value === '{' || prev.value === ',') &&
      afterClose &&
      afterClose.value === ':' &&
      isInDestructuringObjectPattern(tokens, i)
  );
  const isComputedObjKey = Boolean(
    prev && (prev.value === '{' || prev.value === ',') && afterClose && afterClose.value === ':'
  );
  if (!isDestructPattern && !isComputedObjKey && !isComputedMemberBracket(tokens, i)) {
    return;
  }
  const combinedList = evalFallbackStaticCandidates(tokens, i + 1, closeIdx, st);
  if (combinedList.length === 0) return;
  const callOpenIdx = getCallOpenIndex(tokens, closeIdx);
  for (let c = 0; c < combinedList.length; c += 1) {
    const combined = combinedList[c];
    if (isDestructPattern) {
      if (isForbiddenSinkName(combined)) {
        violations.push(`Forbidden destructuring dynamic code sink: ${combined}`);
      } else if (REFLECT_DANGEROUS_METHODS.has(combined) && isFallbackReflectDestructuring(tokens, i, st)) {
        violations.push(`Forbidden Reflect destructuring sink: ${combined}`);
      }
    }
    if (FORBIDDEN_DOM_PROPS.has(combined)) {
      violations.push(`Forbidden computed DOM HTML sink: ${combined}`);
    } else if (FORBIDDEN_CALL_NAMES.has(combined) || FORBIDDEN_WORKER_NAMES.has(combined)) {
      violations.push(`Forbidden computed dynamic code sink: ${combined}`);
    } else if (FORBIDDEN_DOC_METHODS.has(combined) && owner && owner.value === 'document') {
      violations.push(`Forbidden computed document.${combined} sink`);
    } else if (combined === 'constructor') {
      violations.push('Forbidden computed constructor escape sink');
    } else {
      if (combined === 'Reflect') {
        checkFallbackReflectMember(tokens, closeIdx, violations, st);
      }
      if (callOpenIdx !== -1) {
        checkFallbackTimerCall(combined, tokens, callOpenIdx, violations, st);
        checkFallbackDomCall(combined, tokens, callOpenIdx, violations, st);
      }
      checkFallbackTaggedTemplate(combined, tokens, closeIdx, violations, st);
      checkFallbackIndirectCall(combined, tokens, closeIdx, violations, st);
    }
  }
}

function checkFallbackStringDestructKey(tokens, i, violations, state = null) {
  const prev = i > 0 ? tokens[i - 1] : null;
  const next = i + 1 < tokens.length ? tokens[i + 1] : null;
  if (!prev || (prev.value !== '{' && prev.value !== ',') || !next || next.value !== ':') return;
  const tok = tokens[i];
  if (isInDestructuringObjectPattern(tokens, i)) {
    if (isForbiddenSinkName(tok.value)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${tok.value}`);
    } else if (REFLECT_DANGEROUS_METHODS.has(tok.value) && isFallbackReflectDestructuring(tokens, i, state)) {
      violations.push(`Forbidden Reflect destructuring sink: ${tok.value}`);
    }
  }
}

function findFallbackSliceEnd(tokens, startIdx, { stopOnComma = false, stopOnElse = false } = {}) {
  let depth = 0;
  for (let k = startIdx; k < tokens.length; k += 1) {
    if (depth === 0 && k > startIdx && isFallbackAsiBreak(tokens, k)) {
      return k;
    }
    const t = tokens[k];
    if (t.type === 'punct') {
      if (t.value === '(' || t.value === '[' || t.value === '{' || t.value === '${') depth += 1;
      else if (t.value === ')' || t.value === ']' || t.value === '}') {
        if (depth === 0) return k;
        depth -= 1;
      } else if (depth === 0 && (t.value === ';' || (stopOnComma && t.value === ','))) {
        return stopOnComma ? k : k + 1;
      }
    } else if (stopOnElse && depth === 0 && t.type === 'ident' && t.value === 'else' && k > startIdx) {
      return k;
    }
  }
  return tokens.length;
}

function markRangeDelta(delta, start, end) {
  if (start >= 0 && end > start && end <= delta.length - 1) {
    delta[start] += 1;
    delta[end] -= 1;
  }
}

function markFallbackStmtOrBlock(tokens, delta, bodyStart) {
  if (bodyStart >= tokens.length) return;
  if (tokens[bodyStart].type === 'punct' && tokens[bodyStart].value === '{') {
    const bodyClose = findMatchingClose(tokens, bodyStart, '{', '}');
    if (bodyClose !== -1) markRangeDelta(delta, bodyStart, bodyClose + 1);
    return;
  }
  const stmtEnd = findFallbackSliceEnd(tokens, bodyStart, { stopOnElse: true });
  markRangeDelta(delta, bodyStart, stmtEnd);
}

function isPropertyKeyOrMemberIdent(tokens, i) {
  const prev = i > 0 ? tokens[i - 1] : null;
  if (isDotPunct(prev)) return true;
  const next = i + 1 < tokens.length ? tokens[i + 1] : null;
  return Boolean(prev && (prev.value === '{' || prev.value === ',') && next && next.value === ':');
}

function computeFallbackBranchMask(tokens) {
  const delta = new Int32Array(tokens.length + 1);
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === 'ident' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      if (t.value === 'if' || t.value === 'while' || t.value === 'for' || t.value === 'catch' || t.value === 'switch' || t.value === 'with') {
        const openParen = tokens[i + 1] && tokens[i + 1].value === '(' ? i + 1 : -1;
        const closeParen = openParen !== -1 ? findMatchingClose(tokens, openParen, '(', ')') : -1;
        if (closeParen !== -1) {
          if (t.value === 'while') {
            markRangeDelta(delta, openParen, closeParen + 1);
          } else if (t.value === 'for') {
            let d = 0;
            for (let k = openParen + 1; k < closeParen; k += 1) {
              if (tokens[k].type === 'punct') {
                if (tokens[k].value === '(' || tokens[k].value === '[' || tokens[k].value === '{') d += 1;
                else if (tokens[k].value === ')' || tokens[k].value === ']' || tokens[k].value === '}') d -= 1;
                else if (d === 0 && tokens[k].value === ';') {
                  markRangeDelta(delta, k + 1, closeParen);
                  break;
                }
              }
            }
          }
          markFallbackStmtOrBlock(tokens, delta, closeParen + 1);
        }
      } else if (t.value === 'else') {
        const nextTok = tokens[i + 1];
        if (nextTok && !(nextTok.type === 'ident' && nextTok.value === 'if')) {
          markFallbackStmtOrBlock(tokens, delta, i + 1);
        }
      } else if (t.value === 'do' && tokens[i + 1] && tokens[i + 1].value === '{') {
        markFallbackStmtOrBlock(tokens, delta, i + 1);
      } else if (t.value === 'try' && tokens[i + 1] && tokens[i + 1].value === '{') {
        markFallbackStmtOrBlock(tokens, delta, i + 1);
      }
      continue;
    }
    if (t.type === 'punct') {
      const next = tokens[i + 1];
      if ((t.value === '&' && next && next.value === '&') || (t.value === '|' && next && next.value === '|') || (t.value === '?' && next && next.value === '?')) {
        markRangeDelta(delta, i + 2, findFallbackSliceEnd(tokens, i + 2, { stopOnComma: true }));
        i += 1;
      } else if (t.value === '?') {
        markRangeDelta(delta, i + 1, findFallbackSliceEnd(tokens, i + 1, { stopOnComma: true }));
      }
    }
  }
  const mask = new Uint8Array(tokens.length);
  let running = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    running += delta[i];
    mask[i] = running > 0 ? 1 : 0;
  }
  return mask;
}

const FALLBACK_METHOD_EXCLUDE_KW = new Set([
  'if',
  'while',
  'for',
  'catch',
  'switch',
  'with',
  'function',
  'return',
  'throw',
  'else',
  'do',
  'try',
  'new',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'case',
]);

function splitFallbackTopLevelItems(tokens, startIdx, endIdx) {
  const items = [];
  let itemStart = startIdx;
  let depth = 0;
  for (let k = startIdx; k < endIdx; k += 1) {
    const t = tokens[k];
    if (t && t.type === 'punct') {
      const v = t.value;
      if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
      else if (v === ')' || v === ']' || v === '}') depth -= 1;
      else if (v === ',' && depth === 0) {
        if (itemStart < k) items.push([itemStart, k]);
        itemStart = k + 1;
      }
    }
  }
  if (itemStart < endIdx) items.push([itemStart, endIdx]);
  return items;
}

function findFallbackTopLevelPunct(tokens, startIdx, endIdx, punctVal, { notFollowedBy = null } = {}) {
  let depth = 0;
  for (let k = startIdx; k < endIdx; k += 1) {
    const t = tokens[k];
    if (!t || t.type !== 'punct') continue;
    const v = t.value;
    if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
    else if (v === ')' || v === ']' || v === '}') depth -= 1;
    else if (depth === 0 && v === punctVal) {
      const next = tokens[k + 1];
      if (notFollowedBy && next && next.type === 'punct' && notFollowedBy.includes(next.value)) {
        continue;
      }
      return k;
    }
  }
  return -1;
}

function extractFallbackRhsTuple(tokens, startIdx, endIdx, state) {
  const [s, e] = unwrapFallbackParensRange(tokens, startIdx, endIdx);
  if (s >= e) return createEmptyBindingTuple();
  const constVals = evalFallbackStaticCandidates(tokens, s, e, state);
  const refEnd = resolveFallbackReflectEnd(tokens, s, e, state);
  const strEnd = resolveFallbackStringCtorEnd(tokens, s, e, state);
  const isReflect = refEnd === e - 1;
  const isStringCtor = strEnd === e - 1;
  const specialTags = resolveFallbackSpecialFnRange(tokens, s, e, state);
  return { constVals, isReflect, isStringCtor, specialTags };
}

function parseFallbackObjPropEntry(tokens, startIdx, endIdx, state) {
  if (startIdx >= endIdx) return null;
  if (
    startIdx + 2 < endIdx &&
    tokens[startIdx].value === '.' &&
    tokens[startIdx + 1].value === '.' &&
    tokens[startIdx + 2].value === '.'
  ) {
    return null;
  }
  const colonIdx = findFallbackTopLevelPunct(tokens, startIdx, endIdx, ':');
  if (colonIdx !== -1) {
    let keys = [];
    const kTok = tokens[startIdx];
    if (colonIdx === startIdx + 1 && kTok) {
      if (kTok.type === 'ident' || kTok.type === 'string') keys = [kTok.value];
    } else if (kTok && kTok.type === 'punct' && kTok.value === '[') {
      const closeB = findMatchingClose(tokens, startIdx, '[', ']');
      if (closeB !== -1 && closeB < colonIdx) {
        keys = evalFallbackStaticCandidates(tokens, startIdx + 1, closeB, state);
      }
    }
    return { keys, valStart: colonIdx + 1, valEnd: endIdx };
  }
  const eqIdx = findFallbackTopLevelPunct(tokens, startIdx, endIdx, '=', { notFollowedBy: ['=', '>'] });
  const keyTok = tokens[startIdx];
  if (keyTok && keyTok.type === 'ident') {
    if (eqIdx === startIdx + 1 || startIdx + 1 === endIdx) {
      return { keys: [keyTok.value], valStart: startIdx, valEnd: endIdx };
    }
  }
  return null;
}

function collectFallbackPatternIdentsRange(tokens, startIdx, endIdx, out = []) {
  const [s, e] = unwrapFallbackParensRange(tokens, startIdx, endIdx);
  if (s >= e) return out;
  const eqIdx = findFallbackTopLevelPunct(tokens, s, e, '=', { notFollowedBy: ['=', '>'] });
  const patEnd = eqIdx !== -1 ? eqIdx : e;
  const [ps, pe] = unwrapFallbackParensRange(tokens, s, patEnd);
  if (ps >= pe) return out;
  if (pe - ps === 1 && tokens[ps] && tokens[ps].type === 'ident') {
    out.push(tokens[ps].value);
    return out;
  }
  if (
    ps + 3 < pe &&
    tokens[ps].value === '.' &&
    tokens[ps + 1].value === '.' &&
    tokens[ps + 2].value === '.'
  ) {
    return collectFallbackPatternIdentsRange(tokens, ps + 3, pe, out);
  }
  const first = tokens[ps];
  if (first && first.type === 'punct' && first.value === '[') {
    const closeB = findMatchingClose(tokens, ps, '[', ']');
    if (closeB !== -1 && closeB < pe) {
      const items = splitFallbackTopLevelItems(tokens, ps + 1, closeB);
      for (let i = 0; i < items.length; i += 1) {
        collectFallbackPatternIdentsRange(tokens, items[i][0], items[i][1], out);
      }
    }
    return out;
  }
  if (first && first.type === 'punct' && first.value === '{') {
    const closeB = findMatchingClose(tokens, ps, '{', '}');
    if (closeB !== -1 && closeB < pe) {
      const items = splitFallbackTopLevelItems(tokens, ps + 1, closeB);
      for (let i = 0; i < items.length; i += 1) {
        const colonIdx = findFallbackTopLevelPunct(tokens, items[i][0], items[i][1], ':');
        if (colonIdx !== -1) {
          collectFallbackPatternIdentsRange(tokens, colonIdx + 1, items[i][1], out);
        } else {
          collectFallbackPatternIdentsRange(tokens, items[i][0], items[i][1], out);
        }
      }
    }
  }
  return out;
}

function applyFallbackPatternFromTuple(tokens, lhsStart, lhsEnd, tuple, emitFn, depth = 0) {
  if (depth > 10 || lhsStart >= lhsEnd) return;
  const [s, e] = unwrapFallbackParensRange(tokens, lhsStart, lhsEnd);
  const eqIdx = findFallbackTopLevelPunct(tokens, s, e, '=', { notFollowedBy: ['=', '>'] });
  const [ps, pe] = unwrapFallbackParensRange(tokens, s, eqIdx !== -1 ? eqIdx : e);
  if (pe - ps === 1 && tokens[ps] && tokens[ps].type === 'ident') {
    emitFn(tokens[ps].value, tuple, false);
    return;
  }
  const names = collectFallbackPatternIdentsRange(tokens, ps, pe);
  for (let i = 0; i < names.length; i += 1) {
    emitFn(names[i], createEmptyBindingTuple(), false);
  }
}

function applyFallbackNestedSpecialObjPattern(tokens, patStart, patEnd, specialKind, state, emitFn, depth) {
  const [ps, pe] = unwrapFallbackParensRange(tokens, patStart, patEnd);
  if (ps >= pe || !tokens[ps] || tokens[ps].type !== 'punct' || tokens[ps].value !== '{') return false;
  const closeB = findMatchingClose(tokens, ps, '{', '}');
  if (closeB === -1 || closeB >= pe) return false;
  const items = splitFallbackTopLevelItems(tokens, ps + 1, closeB);
  const allowedSet = specialKind === 'String' ? STRING_SPECIAL_METHODS : REFLECT_DANGEROUS_METHODS;
  for (let i = 0; i < items.length; i += 1) {
    const entry = parseFallbackObjPropEntry(tokens, items[i][0], items[i][1], state);
    if (!entry) continue;
    const tags = entry.keys.filter((k) => allowedSet.has(k)).map((k) => `${specialKind}.${k}`);
    if (tags.length > 0) {
      applyFallbackPatternFromTuple(tokens, entry.valStart, entry.valEnd, { constVals: [], isReflect: false, isStringCtor: false, specialTags: tags }, emitFn, depth + 1);
    }
  }
  return true;
}

function applyFallbackObjSpecialProp(tokens, lEntry, rs, re, state, emitFn, depth) {
  if (resolveFallbackGlobalObjEnd(tokens, rs, re, state) === re - 1) {
    if (lEntry.keys.includes('Reflect')) {
      if (!applyFallbackNestedSpecialObjPattern(tokens, lEntry.valStart, lEntry.valEnd, 'Reflect', state, emitFn, depth)) {
        applyFallbackPatternFromTuple(tokens, lEntry.valStart, lEntry.valEnd, { constVals: [], isReflect: true, isStringCtor: false, specialTags: [] }, emitFn, depth + 1);
      }
      return true;
    }
    if (lEntry.keys.includes('String')) {
      if (!applyFallbackNestedSpecialObjPattern(tokens, lEntry.valStart, lEntry.valEnd, 'String', state, emitFn, depth)) {
        applyFallbackPatternFromTuple(tokens, lEntry.valStart, lEntry.valEnd, { constVals: [], isReflect: false, isStringCtor: true, specialTags: [] }, emitFn, depth + 1);
      }
      return true;
    }
  }
  if (resolveFallbackStringCtorEnd(tokens, rs, re, state) === re - 1) {
    const tags = lEntry.keys.filter((k) => STRING_SPECIAL_METHODS.has(k)).map((k) => `String.${k}`);
    if (tags.length > 0) {
      applyFallbackPatternFromTuple(tokens, lEntry.valStart, lEntry.valEnd, { constVals: [], isReflect: false, isStringCtor: false, specialTags: tags }, emitFn, depth + 1);
      return true;
    }
  }
  if (resolveFallbackReflectEnd(tokens, rs, re, state) === re - 1) {
    const tags = lEntry.keys.filter((k) => REFLECT_DANGEROUS_METHODS.has(k)).map((k) => `Reflect.${k}`);
    if (tags.length > 0) {
      applyFallbackPatternFromTuple(tokens, lEntry.valStart, lEntry.valEnd, { constVals: [], isReflect: false, isStringCtor: false, specialTags: tags }, emitFn, depth + 1);
      return true;
    }
  }
  return false;
}

function applyFallbackPatternBindings(tokens, lhsStart, lhsEnd, rhsStart, rhsEnd, state, emitFn, { op = '=', depth = 0 } = {}) {
  if (depth > 10 || lhsStart >= lhsEnd) return;
  const [ls, le] = unwrapFallbackParensRange(tokens, lhsStart, lhsEnd);
  if (ls >= le) return;
  const defEqIdx = findFallbackTopLevelPunct(tokens, ls, le, '=', { notFollowedBy: ['=', '>'] });
  if (defEqIdx !== -1) {
    applyFallbackPatternBindings(tokens, ls, defEqIdx, rhsStart, rhsEnd, state, emitFn, { op: '=', depth: depth + 1 });
    applyFallbackPatternBindings(tokens, ls, defEqIdx, defEqIdx + 1, le, state, (n, t) => emitFn(n, t, true), {
      op: '=',
      depth: depth + 1,
    });
    return;
  }
  if (le - ls === 1 && tokens[ls] && tokens[ls].type === 'ident') {
    const name = tokens[ls].value;
    if (op === '+=') {
      const rightVals = rhsStart < rhsEnd ? evalFallbackStaticCandidates(tokens, rhsStart, rhsEnd, state) : [];
      const combined = combineCandidateLists(getConstCandidateList(state, name), rightVals);
      emitFn(name, { constVals: combined, isReflect: false, isStringCtor: false, specialTags: [] }, false);
      return;
    }
    const tuple = rhsStart < rhsEnd ? extractFallbackRhsTuple(tokens, rhsStart, rhsEnd, state) : createEmptyBindingTuple();
    const forcePreserve = op === '||=' || op === '??=' || op === '&&=';
    emitFn(name, tuple, forcePreserve);
    return;
  }
  const [rs, re] = rhsStart < rhsEnd ? unwrapFallbackParensRange(tokens, rhsStart, rhsEnd) : [rhsStart, rhsStart];
  const lFirst = tokens[ls];
  if (lFirst && lFirst.type === 'punct' && lFirst.value === '[') {
    const lClose = findMatchingClose(tokens, ls, '[', ']');
    if (lClose === -1 || lClose >= le) return;
    const lhsItems = splitFallbackTopLevelItems(tokens, ls + 1, lClose);
    const rhsItems = rs < re && tokens[rs] && tokens[rs].value === '[' ? extractFallbackArrayArgRanges(tokens, [rs, re]) : null;
    for (let i = 0; i < lhsItems.length; i += 1) {
      const [is, ie] = lhsItems[i];
      if (is + 2 < ie && tokens[is].value === '.' && tokens[is + 1].value === '.' && tokens[is + 2].value === '.') {
        applyFallbackPatternFromTuple(tokens, is + 3, ie, createEmptyBindingTuple(), emitFn, depth + 1);
      } else if (rhsItems && i < rhsItems.length) {
        applyFallbackPatternBindings(tokens, is, ie, rhsItems[i][0], rhsItems[i][1], state, emitFn, { depth: depth + 1 });
      } else {
        applyFallbackPatternBindings(tokens, is, ie, 0, 0, state, emitFn, { depth: depth + 1 });
      }
    }
    return;
  }
  if (lFirst && lFirst.type === 'punct' && lFirst.value === '{') {
    const lClose = findMatchingClose(tokens, ls, '{', '}');
    if (lClose === -1 || lClose >= le) return;
    const lhsItems = splitFallbackTopLevelItems(tokens, ls + 1, lClose);
    const rhsIsObj = Boolean(rs < re && tokens[rs] && tokens[rs].type === 'punct' && tokens[rs].value === '{' && findMatchingClose(tokens, rs, '{', '}') === re - 1);
    const rhsEntries = rhsIsObj
      ? splitFallbackTopLevelItems(tokens, rs + 1, re - 1)
          .map(([a, b]) => parseFallbackObjPropEntry(tokens, a, b, state))
          .filter(Boolean)
      : [];
    for (let i = 0; i < lhsItems.length; i += 1) {
      const lEntry = parseFallbackObjPropEntry(tokens, lhsItems[i][0], lhsItems[i][1], state);
      if (!lEntry) continue;
      if (rs < re && applyFallbackObjSpecialProp(tokens, lEntry, rs, re, state, emitFn, depth)) {
        continue;
      }
      let matched = null;
      if (rhsIsObj && lEntry.keys.length > 0) {
        for (let j = rhsEntries.length - 1; j >= 0; j -= 1) {
          if (rhsEntries[j].keys.some((rk) => lEntry.keys.includes(rk))) {
            matched = rhsEntries[j];
            break;
          }
        }
      }
      if (matched) {
        applyFallbackPatternBindings(tokens, lEntry.valStart, lEntry.valEnd, matched.valStart, matched.valEnd, state, emitFn, { depth: depth + 1 });
      } else {
        applyFallbackPatternBindings(tokens, lEntry.valStart, lEntry.valEnd, 0, 0, state, emitFn, { depth: depth + 1 });
      }
    }
  }
}

function parseFallbackForIterHeader(tokens, openParenIdx, closeParenIdx) {
  let depth = 0;
  let kwIdx = -1;
  let kwType = null;
  for (let k = openParenIdx + 1; k < closeParenIdx; k += 1) {
    const t = tokens[k];
    if (t.type === 'punct') {
      const v = t.value;
      if (v === '(' || v === '[' || v === '{' || v === '${') depth += 1;
      else if (v === ')' || v === ']' || v === '}') depth -= 1;
      else if (depth === 0 && v === ';') return null;
    } else if (depth === 0 && t.type === 'ident' && (t.value === 'of' || t.value === 'in')) {
      kwIdx = k;
      kwType = t.value;
      break;
    }
  }
  if (kwIdx === -1) return null;
  let lhsStart = openParenIdx + 1;
  let declKind = null;
  if (
    tokens[lhsStart] &&
    tokens[lhsStart].type === 'ident' &&
    (tokens[lhsStart].value === 'const' || tokens[lhsStart].value === 'let' || tokens[lhsStart].value === 'var')
  ) {
    declKind = tokens[lhsStart].value;
    lhsStart += 1;
  }
  return { kind: kwType, declKind, lhsStart, lhsEnd: kwIdx, rhsStart: kwIdx + 1, rhsEnd: closeParenIdx };
}

function applyFallbackForIterBindings(tokens, forIter, state, emitFn) {
  const [rs, re] = unwrapFallbackParensRange(tokens, forIter.rhsStart, forIter.rhsEnd);
  if (rs >= re) return;
  if (forIter.kind === 'of') {
    if (tokens[rs] && tokens[rs].type === 'punct' && tokens[rs].value === '[') {
      const elems = extractFallbackArrayArgRanges(tokens, [rs, re]);
      for (let i = 0; i < elems.length; i += 1) {
        applyFallbackPatternBindings(tokens, forIter.lhsStart, forIter.lhsEnd, elems[i][0], elems[i][1], state, (n, t) => emitFn(n, t, true));
      }
    }
  } else if (forIter.kind === 'in') {
    if (tokens[rs] && tokens[rs].type === 'punct' && tokens[rs].value === '{') {
      const closeB = findMatchingClose(tokens, rs, '{', '}');
      if (closeB === re - 1) {
        const entries = splitFallbackTopLevelItems(tokens, rs + 1, closeB);
        for (let i = 0; i < entries.length; i += 1) {
          const entry = parseFallbackObjPropEntry(tokens, entries[i][0], entries[i][1], state);
          if (!entry) continue;
          for (let ki = 0; ki < entry.keys.length; ki += 1) {
            applyFallbackPatternFromTuple(
              tokens,
              forIter.lhsStart,
              forIter.lhsEnd,
              { constVals: [entry.keys[ki]], isReflect: false, isStringCtor: false, specialTags: [] },
              (n, t) => emitFn(n, t, true)
            );
          }
        }
      }
    }
  }
}

function collectFallbackParamIdents(tokens, startIdx, endIdx) {
  const names = [];
  let assignDepth = 0;
  let inDefaultExpr = false;
  for (let p = startIdx; p <= endIdx && p < tokens.length; p += 1) {
    const pt = tokens[p];
    if (!pt) continue;
    if (pt.type === 'punct') {
      if (pt.value === '=' && assignDepth === 0 && !(tokens[p + 1] && tokens[p + 1].value === '>')) {
        inDefaultExpr = true;
      } else if (inDefaultExpr) {
        if (pt.value === '(' || pt.value === '[' || pt.value === '{' || pt.value === '${') assignDepth += 1;
        else if (pt.value === ')' || pt.value === ']' || pt.value === '}') {
          if (assignDepth > 0) assignDepth -= 1;
          else inDefaultExpr = false;
        } else if (pt.value === ',' && assignDepth === 0) {
          inDefaultExpr = false;
        }
      }
      continue;
    }
    if (!inDefaultExpr && pt.type === 'ident') {
      const next = tokens[p + 1];
      if (next && next.type === 'punct' && next.value === ':') continue;
      names.push(pt.value);
    }
  }
  return names;
}

function isFallbackBlockOpenBrace(tokens, i, braceKindByIdx) {
  if (i === 0) return true;
  const prev = tokens[i - 1];
  if (!prev) return true;
  if (prev.type === 'punct') {
    if (prev.value === ';' || prev.value === '}') return true;
    if (prev.value === '{') {
      return braceKindByIdx.get(i - 1) === 'block';
    }
    if (prev.value === '>') {
      return i >= 2 && tokens[i - 2].type === 'punct' && tokens[i - 2].value === '=';
    }
    if (prev.value === ':') {
      const enc = findEnclosingOpenDelimiter(tokens, i, '{', '}');
      return enc === -1 || braceKindByIdx.get(enc) === 'block';
    }
    if (prev.value === ')') {
      const openP = findMatchingClose(tokens, i - 1, ')', '(') !== -1
        ? tokens._pairIndex[i - 1]
        : findEnclosingOpenDelimiter(tokens, i - 1, '(', ')');
      if (openP <= 0) return false;
      const before = tokens[openP - 1];
      if (!before || before.type !== 'ident') return false;
      if (before.value === 'if' || before.value === 'while' || before.value === 'for' || before.value === 'with' || before.value === 'catch' || before.value === 'switch' || before.value === 'function') {
        return true;
      }
      if (openP >= 2 && tokens[openP - 2] && tokens[openP - 2].type === 'ident' && tokens[openP - 2].value === 'function') {
        return true;
      }
      const prevMethod = openP >= 2 ? tokens[openP - 2] : null;
      if (
        prevMethod &&
        ((prevMethod.type === 'punct' && (prevMethod.value === '{' || prevMethod.value === ',' || prevMethod.value === ';' || prevMethod.value === '}')) ||
          (prevMethod.type === 'ident' && (prevMethod.value === 'async' || prevMethod.value === 'static' || prevMethod.value === 'get' || prevMethod.value === 'set')) ||
          (prevMethod.type === 'punct' && prevMethod.value === '*'))
      ) {
        return true;
      }
      return false;
    }
    return false;
  }
  if (prev.type === 'ident') {
    return prev.value === 'else' || prev.value === 'try' || prev.value === 'finally' || prev.value === 'do';
  }
  return false;
}

function getFallbackLoopBodyEnd(tokens, bodyStart) {
  if (bodyStart >= tokens.length) return tokens.length - 1;
  if (tokens[bodyStart].type === 'punct' && tokens[bodyStart].value === '{') {
    const closeB = findMatchingClose(tokens, bodyStart, '{', '}');
    return closeB !== -1 ? closeB : tokens.length - 1;
  }
  return Math.max(bodyStart, findFallbackSliceEnd(tokens, bodyStart, { stopOnElse: true }) - 1);
}

function collectFallbackScopeTree(tokens) {
  const rawScopes = [];
  const declParamRanges = new Uint8Array(tokens.length);
  const forIterByForIdx = new Map();
  const forIterLhsMask = new Uint8Array(tokens.length);
  const claimedBraces = new Set();
  const braceKindByIdx = new Map();

  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i].type === 'punct' && tokens[i].value === '{') {
      braceKindByIdx.set(i, isFallbackBlockOpenBrace(tokens, i, braceKindByIdx) ? 'block' : 'obj');
    }
  }

  const addScope = (kind, startIdx, endIdx, opts = {}) => {
    if (startIdx < 0 || endIdx < startIdx) return;
    rawScopes.push({
      kind,
      startIdx,
      endIdx,
      paramNames: opts.paramNames || [],
      fnName: opts.fnName || null,
      isLoop: Boolean(opts.isLoop),
      loopSeedAt: typeof opts.loopSeedAt === 'number' ? opts.loopSeedAt : startIdx,
      parent: null,
      declared: new Set(),
      bindings: new Map(),
      loopAssigned: new Map(),
    });
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === 'ident' && t.value === 'function' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      let cur = i + 1;
      if (tokens[cur] && tokens[cur].type === 'punct' && tokens[cur].value === '*') cur += 1;
      let fnName = null;
      if (tokens[cur] && tokens[cur].type === 'ident') {
        fnName = tokens[cur].value;
        cur += 1;
      }
      if (tokens[cur] && tokens[cur].type === 'punct' && tokens[cur].value === '(') {
        const closeP = findMatchingClose(tokens, cur, '(', ')');
        if (closeP !== -1) {
          for (let p = cur; p <= closeP; p += 1) declParamRanges[p] = 1;
          if (tokens[closeP + 1] && tokens[closeP + 1].value === '{') {
            const closeB = findMatchingClose(tokens, closeP + 1, '{', '}');
            if (closeB !== -1) {
              claimedBraces.add(closeP + 1);
              addScope('function', cur, closeB, {
                paramNames: collectFallbackParamIdents(tokens, cur + 1, closeP - 1),
                fnName,
              });
            }
          }
        }
      }
    } else if (t.type === 'punct' && t.value === ')' && tokens[i + 1] && tokens[i + 1].value === '=' && tokens[i + 2] && tokens[i + 2].value === '>') {
      const openP = tokens._pairIndex ? tokens._pairIndex[i] : findEnclosingOpenDelimiter(tokens, i, '(', ')');
      if (openP !== -1) {
        for (let p = openP; p <= i; p += 1) declParamRanges[p] = 1;
        if (tokens[i + 3] && tokens[i + 3].value === '{') {
          const closeB = findMatchingClose(tokens, i + 3, '{', '}');
          if (closeB !== -1) {
            claimedBraces.add(i + 3);
            addScope('function', openP, closeB, { paramNames: collectFallbackParamIdents(tokens, openP + 1, i - 1) });
          }
        } else if (i + 3 < tokens.length) {
          const exprEnd = Math.max(i + 3, findFallbackSliceEnd(tokens, i + 3, { stopOnComma: true }) - 1);
          addScope('function', openP, exprEnd, { paramNames: collectFallbackParamIdents(tokens, openP + 1, i - 1) });
        }
      }
    } else if (t.type === 'ident' && tokens[i + 1] && tokens[i + 1].value === '=' && tokens[i + 2] && tokens[i + 2].value === '>') {
      declParamRanges[i] = 1;
      if (tokens[i + 3] && tokens[i + 3].value === '{') {
        const closeB = findMatchingClose(tokens, i + 3, '{', '}');
        if (closeB !== -1) {
          claimedBraces.add(i + 3);
          addScope('function', i, closeB, { paramNames: [t.value] });
        }
      } else if (i + 3 < tokens.length) {
        const exprEnd = Math.max(i + 3, findFallbackSliceEnd(tokens, i + 3, { stopOnComma: true }) - 1);
        addScope('function', i, exprEnd, { paramNames: [t.value] });
      }
    } else if (t.type === 'ident' && t.value === 'catch' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      if (tokens[i + 1] && tokens[i + 1].value === '(') {
        const closeP = findMatchingClose(tokens, i + 1, '(', ')');
        if (closeP !== -1 && tokens[closeP + 1] && tokens[closeP + 1].value === '{') {
          const closeB = findMatchingClose(tokens, closeP + 1, '{', '}');
          if (closeB !== -1) {
            claimedBraces.add(closeP + 1);
            for (let p = i + 1; p <= closeP; p += 1) declParamRanges[p] = 1;
            addScope('catch', i + 1, closeB, { paramNames: collectFallbackParamIdents(tokens, i + 2, closeP - 1) });
          }
        }
      }
    } else if (t.type === 'ident' && t.value === 'for' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      let openP = i + 1;
      if (tokens[openP] && tokens[openP].type === 'ident' && tokens[openP].value === 'await') openP += 1;
      if (tokens[openP] && tokens[openP].value === '(') {
        const closeP = findMatchingClose(tokens, openP, '(', ')');
        if (closeP !== -1) {
          const bodyEnd = getFallbackLoopBodyEnd(tokens, closeP + 1);
          const forIter = parseFallbackForIterHeader(tokens, openP, closeP);
          let loopSeedAt = closeP + 1;
          if (forIter) {
            forIterByForIdx.set(i, forIter);
            for (let p = forIter.lhsStart; p < forIter.lhsEnd; p += 1) forIterLhsMask[p] = 1;
          } else {
            const firstSemi = findFallbackTopLevelPunct(tokens, openP + 1, closeP, ';');
            if (firstSemi !== -1) loopSeedAt = firstSemi + 1;
          }
          addScope('block', i, bodyEnd, { isLoop: true, loopSeedAt });
        }
      }
    } else if (t.type === 'ident' && t.value === 'while' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      if (tokens[i + 1] && tokens[i + 1].value === '(') {
        const closeP = findMatchingClose(tokens, i + 1, '(', ')');
        const prev = i > 0 ? tokens[i - 1] : null;
        const isDoWhileTail = Boolean(prev && prev.type === 'punct' && prev.value === '}');
        if (closeP !== -1 && !isDoWhileTail) {
          const bodyEnd = getFallbackLoopBodyEnd(tokens, closeP + 1);
          addScope('loop', i, bodyEnd, { isLoop: true, loopSeedAt: i });
        }
      }
    } else if (t.type === 'ident' && t.value === 'do' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      if (tokens[i + 1] && tokens[i + 1].value === '{') {
        const closeB = findMatchingClose(tokens, i + 1, '{', '}');
        if (closeB !== -1) {
          addScope('loop', i, closeB, { isLoop: true, loopSeedAt: i });
        }
      }
    } else if (
      t.type === 'ident' &&
      !FALLBACK_METHOD_EXCLUDE_KW.has(t.value) &&
      !isPropertyKeyOrMemberIdent(tokens, i) &&
      tokens[i + 1] &&
      tokens[i + 1].type === 'punct' &&
      tokens[i + 1].value === '('
    ) {
      const prev = i > 0 ? tokens[i - 1] : null;
      const isMethodStart =
        prev &&
        ((prev.type === 'punct' && (prev.value === '{' || prev.value === ',' || prev.value === ';' || prev.value === '}')) ||
          (prev.type === 'ident' && (prev.value === 'async' || prev.value === 'static' || prev.value === 'get' || prev.value === 'set')) ||
          (prev.type === 'punct' && prev.value === '*'));
      if (isMethodStart) {
        const closeP = findMatchingClose(tokens, i + 1, '(', ')');
        if (closeP !== -1 && tokens[closeP + 1] && tokens[closeP + 1].value === '{') {
          const closeB = findMatchingClose(tokens, closeP + 1, '{', '}');
          if (closeB !== -1) {
            claimedBraces.add(closeP + 1);
            for (let p = i + 1; p <= closeP; p += 1) declParamRanges[p] = 1;
            addScope('function', i + 1, closeB, { paramNames: collectFallbackParamIdents(tokens, i + 2, closeP - 1) });
          }
        }
      }
    } else if (t.type === 'punct' && t.value === '{' && braceKindByIdx.get(i) === 'block' && !claimedBraces.has(i)) {
      const closeB = findMatchingClose(tokens, i, '{', '}');
      if (closeB !== -1) {
        addScope('block', i, closeB);
      }
    }
  }

  const programScope = {
    kind: 'program',
    startIdx: 0,
    endIdx: Math.max(0, tokens.length - 1),
    paramNames: [],
    fnName: null,
    isLoop: false,
    loopSeedAt: -1,
    parent: null,
    declared: new Set(),
    bindings: new Map(),
    loopAssigned: new Map(),
  };

  rawScopes.sort((a, b) => a.startIdx - b.startIdx || b.endIdx - a.endIdx);
  const boundariesByStart = new Map();
  const loopSeedByIdx = new Map();
  const stack = [programScope];
  for (let s = 0; s < rawScopes.length; s += 1) {
    const sc = rawScopes[s];
    while (stack.length > 1 && stack[stack.length - 1].endIdx < sc.startIdx) {
      stack.pop();
    }
    sc.parent = stack[stack.length - 1];
    stack.push(sc);
    const list = boundariesByStart.get(sc.startIdx) || [];
    list.push(sc);
    boundariesByStart.set(sc.startIdx, list);
    if (sc.isLoop) {
      const seedList = loopSeedByIdx.get(sc.loopSeedAt) || [];
      seedList.push(sc);
      loopSeedByIdx.set(sc.loopSeedAt, seedList);
    }
  }

  return { programScope, rawScopes, boundariesByStart, loopSeedByIdx, declParamRanges, forIterByForIdx, forIterLhsMask };
}

function findFallbackDeclKindBefore(tokens, i, declParamRanges) {
  if (declParamRanges && declParamRanges[i]) return 'param';
  if (i > 0 && tokens[i - 1].type === 'ident') {
    const pv = tokens[i - 1].value;
    if (pv === 'const' || pv === 'let' || pv === 'var') return pv;
  }
  let depth = 0;
  for (let k = i - 1; k >= 0; k -= 1) {
    if (depth === 0 && isFallbackAsiBreak(tokens, k + 1)) break;
    const tk = tokens[k];
    if (tk.type === 'punct') {
      if (tk.value === ')' || tk.value === ']' || tk.value === '}') depth += 1;
      else if (tk.value === '(' || tk.value === '[' || tk.value === '{' || tk.value === '${') {
        if (depth === 0) break;
        depth -= 1;
      } else if (depth === 0 && tk.value === ';') {
        break;
      }
    } else if (depth === 0 && tk.type === 'ident') {
      if (tk.value === 'const' || tk.value === 'let' || tk.value === 'var') return tk.value;
    }
  }
  return null;
}

function getFallbackDestructAssign(tokens, i) {
  const t = tokens[i];
  if (!t || t.type !== 'punct' || (t.value !== '[' && t.value !== '{')) return null;
  const closeIdx = findMatchingClose(tokens, i, t.value, t.value === '[' ? ']' : '}');
  if (closeIdx === -1) return null;
  const next = tokens[closeIdx + 1];
  if (!next || next.type !== 'punct' || next.value !== '=') return null;
  const after = tokens[closeIdx + 2];
  if (after && after.type === 'punct' && (after.value === '=' || after.value === '>')) return null;
  // Ignore nested patterns inside another pattern whose outer '=' will process them
  const enc = findEnclosingContainer(tokens, i);
  if (enc) {
    const encClose = findMatchingClose(tokens, enc.openIdx, enc.openCh, enc.closeCh);
    const encNext = encClose !== -1 ? tokens[encClose + 1] : null;
    if (encNext && encNext.type === 'punct' && encNext.value === '=') return null;
  }
  const rhsEnd = findFallbackAssignExprEnd(tokens, closeIdx + 2);
  return { lhsStart: i, lhsEnd: closeIdx + 1, rhsStart: closeIdx + 2, rhsEnd };
}

function buildFallbackScopeSummary(tokens, tree) {
  const { programScope, boundariesByStart, declParamRanges, forIterByForIdx, forIterLhsMask } = tree;

  // Sub-pass 1A: populate declared names per scope
  const declStack = [programScope];
  for (let i = 0; i < tokens.length; i += 1) {
    const starts = boundariesByStart.get(i);
    if (starts) {
      for (let b = 0; b < starts.length; b += 1) {
        const sc = starts[b];
        if (sc.fnName) {
          sc.declared.add(sc.fnName);
        }
        for (let p = 0; p < sc.paramNames.length; p += 1) sc.declared.add(sc.paramNames[p]);
        declStack.push(sc);
      }
    }
    const curScope = declStack[declStack.length - 1];
    const tok = tokens[i];
    if (tok.type === 'ident') {
      if (tok.value === 'for' && forIterByForIdx.has(i)) {
        const fi = forIterByForIdx.get(i);
        if (fi.declKind) {
          const targetSc = fi.declKind === 'var' ? findNearestFnOrProgramScope(curScope, programScope) : curScope;
          const names = collectFallbackPatternIdentsRange(tokens, fi.lhsStart, fi.lhsEnd);
          for (let n = 0; n < names.length; n += 1) targetSc.declared.add(names[n]);
        }
      } else if (tok.value === 'class' && !isPropertyKeyOrMemberIdent(tokens, i) && tokens[i + 1] && tokens[i + 1].type === 'ident') {
        curScope.declared.add(tokens[i + 1].value);
      } else if (!forIterLhsMask[i]) {
        const assignInfo = getFallbackAssignInfo(tokens, i);
        const declKind = findFallbackDeclKindBefore(tokens, i, declParamRanges);
        if (declKind && declKind !== 'param') {
          const targetSc = declKind === 'var' ? findNearestFnOrProgramScope(curScope, programScope) : curScope;
          if (assignInfo || (i > 0 && tokens[i - 1].type === 'ident' && (tokens[i - 1].value === 'const' || tokens[i - 1].value === 'let' || tokens[i - 1].value === 'var'))) {
            targetSc.declared.add(tok.value);
          }
        }
      }
    } else if (tok.type === 'punct' && (tok.value === '[' || tok.value === '{') && !forIterLhsMask[i]) {
      const dAssign = getFallbackDestructAssign(tokens, i);
      if (dAssign) {
        const declKind = findFallbackDeclKindBefore(tokens, i, declParamRanges);
        if (declKind && declKind !== 'param') {
          const targetSc = declKind === 'var' ? findNearestFnOrProgramScope(curScope, programScope) : curScope;
          const names = collectFallbackPatternIdentsRange(tokens, dAssign.lhsStart, dAssign.lhsEnd);
          for (let n = 0; n < names.length; n += 1) targetSc.declared.add(names[n]);
        }
      }
    }
    while (declStack.length > 1 && declStack[declStack.length - 1].endIdx <= i) {
      declStack.pop();
    }
  }

  // Sub-pass 1B: 2-round fixed-point binding & loop-assigned collection
  for (let round = 0; round < 2; round += 1) {
    const passState = createScannerState();
    for (const [bName, bRec] of programScope.bindings.entries()) {
      applyBindingTuple(bName, storedRecToTuple(bRec), passState, true);
    }
    const scStack = [{ scope: programScope, frame: null }];
    const loopStack = [];

    const recordBinding = (curScope, name, tuple) => {
      const owner = findOwnerScopeInfo(curScope, name, programScope);
      mergeTupleIntoMap(owner.bindings, name, tuple);
      applyBindingTuple(name, tuple, passState, true);
      for (let li = 0; li < loopStack.length; li += 1) {
        const loopInfo = loopStack[li];
        if (!isStrictDescendantScope(owner, loopInfo)) {
          mergeTupleIntoMap(loopInfo.loopAssigned, name, tuple);
        }
      }
    };

    for (let i = 0; i < tokens.length; i += 1) {
      const starts = boundariesByStart.get(i);
      if (starts) {
        for (let b = 0; b < starts.length; b += 1) {
          const sc = starts[b];
          const frame = createScopeFrame(passState, sc.kind === 'function' ? 'function' : 'block');
          if (sc.kind === 'function') {
            injectOuterLexicalBindings(frame, sc, passState);
          }
          for (const dn of sc.declared) {
            declareLocalInFrame(frame, dn, passState, { clearNow: true });
          }
          for (const [bName, bRec] of sc.bindings.entries()) {
            applyBindingTuple(bName, storedRecToTuple(bRec), passState, true);
          }
          scStack.push({ scope: sc, frame });
          if (sc.isLoop) loopStack.push(sc);
        }
      }
      const curScope = scStack[scStack.length - 1].scope;
      const tok = tokens[i];
      if (tok.type === 'ident') {
        if (tok.value === 'for' && forIterByForIdx.has(i)) {
          const fi = forIterByForIdx.get(i);
          applyFallbackForIterBindings(tokens, fi, passState, (n, t) => recordBinding(curScope, n, t));
        } else if (!forIterLhsMask[i]) {
          const assignInfo = getFallbackAssignInfo(tokens, i);
          if (assignInfo) {
            const exprEnd = findFallbackAssignExprEnd(tokens, assignInfo.rhsStart);
            applyFallbackPatternBindings(
              tokens,
              i,
              i + 1,
              assignInfo.rhsStart,
              exprEnd,
              passState,
              (n, t) => recordBinding(curScope, n, t),
              { op: assignInfo.op }
            );
          }
        }
      } else if (tok.type === 'punct' && (tok.value === '[' || tok.value === '{') && !forIterLhsMask[i]) {
        const dAssign = getFallbackDestructAssign(tokens, i);
        if (dAssign) {
          applyFallbackPatternBindings(
            tokens,
            dAssign.lhsStart,
            dAssign.lhsEnd,
            dAssign.rhsStart,
            dAssign.rhsEnd,
            passState,
            (n, t) => recordBinding(curScope, n, t)
          );
        }
      }
      while (scStack.length > 1 && scStack[scStack.length - 1].scope.endIdx <= i) {
        const popped = scStack.pop();
        if (popped.scope.isLoop && loopStack[loopStack.length - 1] === popped.scope) {
          loopStack.pop();
        }
        restoreScopeFrame(popped.frame, passState);
      }
    }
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
  const branchMask = computeFallbackBranchMask(tokens);
  const tree = collectFallbackScopeTree(tokens);
  buildFallbackScopeSummary(tokens, tree);
  const { boundariesByStart, loopSeedByIdx, declParamRanges, forIterByForIdx, forIterLhsMask } = tree;
  const state = createScannerState();
  const violations = [];
  const scopeEntries = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const startBoundaries = boundariesByStart.get(i);
    if (startBoundaries) {
      for (let b = 0; b < startBoundaries.length; b += 1) {
        const sc = startBoundaries[b];
        const frameKind = sc.kind === 'function' ? 'function' : sc.kind === 'catch' ? 'catch' : 'block';
        const frame = createScopeFrame(state, frameKind);
        if (sc.kind === 'function') {
          injectOuterLexicalBindings(frame, sc, state);
          if (sc.fnName) declareLocalInFrame(frame, sc.fnName, state, { clearNow: true });
        }
        for (let p = 0; p < sc.paramNames.length; p += 1) {
          declareLocalInFrame(frame, sc.paramNames[p], state, { clearNow: true });
        }
        scopeEntries.push({ scope: sc, frame, endIdx: sc.endIdx });
      }
    }
    const seedLoops = loopSeedByIdx.get(i);
    if (seedLoops) {
      for (let s = 0; s < seedLoops.length; s += 1) {
        seedLoopAssignedBindings(seedLoops[s], state);
      }
    }
    const tok = tokens[i];
    const activeFrames = scopeEntries.map((item) => item.frame);
    if (tok.type === 'ident') {
      checkFallbackIdent(tokens, i, violations, state);
      if (tok.value === 'for' && forIterByForIdx.has(i)) {
        const fi = forIterByForIdx.get(i);
        if (fi.declKind) {
          const targetFrame = resolveDeclTargetFrame(activeFrames, fi.declKind);
          if (targetFrame) {
            const names = collectFallbackPatternIdentsRange(tokens, fi.lhsStart, fi.lhsEnd);
            for (let n = 0; n < names.length; n += 1) {
              declareLocalInFrame(targetFrame, names[n], state, { clearNow: true });
            }
          }
        }
        applyFallbackForIterBindings(tokens, fi, state, (name, tuple) => {
          applyBindingTuple(name, tuple, state, true);
        });
      } else if (tok.value === 'class' && !isPropertyKeyOrMemberIdent(tokens, i) && tokens[i + 1] && tokens[i + 1].type === 'ident') {
        const blkFrame = resolveDeclTargetFrame(activeFrames, 'let');
        if (blkFrame) declareLocalInFrame(blkFrame, tokens[i + 1].value, state, { clearNow: true });
      } else if (!forIterLhsMask[i]) {
        const assignInfo = getFallbackAssignInfo(tokens, i);
        if (assignInfo) {
          const isParamDefault = Boolean(declParamRanges[i]);
          const declKind = findFallbackDeclKindBefore(tokens, i, declParamRanges);
          const isLocalDecl = isParamDefault || Boolean(declKind);
          const declFrame = isLocalDecl ? resolveDeclTargetFrame(activeFrames, declKind === 'var' ? 'var' : 'let') : null;
          if (declFrame) {
            declareLocalInFrame(declFrame, tok.value, state);
          }
          const exprEnd = findFallbackAssignExprEnd(tokens, assignInfo.rhsStart);
          applyFallbackPatternBindings(
            tokens,
            i,
            i + 1,
            assignInfo.rhsStart,
            exprEnd,
            state,
            (name, tuple, forcePreserve) => {
              const preserve = isParamDefault || forcePreserve || shouldPreserveInScopeStack(activeFrames, name, branchMask[i] === 1, isLocalDecl);
              applyBindingTuple(name, tuple, state, preserve);
            },
            { op: assignInfo.op }
          );
        } else if (
          i > 0 &&
          tokens[i - 1].type === 'ident' &&
          (tokens[i - 1].value === 'const' || tokens[i - 1].value === 'let' || tokens[i - 1].value === 'var')
        ) {
          const declFrame = resolveDeclTargetFrame(activeFrames, tokens[i - 1].value);
          if (declFrame) declareLocalInFrame(declFrame, tok.value, state, { clearNow: true });
        }
      }
    } else if (tok.type === 'string' && !tok.templatePart) {
      checkFallbackStringDestructKey(tokens, i, violations, state);
    } else if (tok.type === 'punct' && (tok.value === '[' || tok.value === '{')) {
      if (tok.value === '[') {
        checkFallbackComputed(tokens, i, violations, state);
      }
      if (!forIterLhsMask[i]) {
        const dAssign = getFallbackDestructAssign(tokens, i);
        if (dAssign) {
          const declKind = findFallbackDeclKindBefore(tokens, i, declParamRanges);
          const isLocalDecl = Boolean(declKind);
          const declFrame = isLocalDecl ? resolveDeclTargetFrame(activeFrames, declKind === 'var' ? 'var' : 'let') : null;
          if (declFrame) {
            const names = collectFallbackPatternIdentsRange(tokens, dAssign.lhsStart, dAssign.lhsEnd);
            for (let n = 0; n < names.length; n += 1) {
              declareLocalInFrame(declFrame, names[n], state, { clearNow: true });
            }
          }
          applyFallbackPatternBindings(
            tokens,
            dAssign.lhsStart,
            dAssign.lhsEnd,
            dAssign.rhsStart,
            dAssign.rhsEnd,
            state,
            (name, tuple, forcePreserve) => {
              const preserve = forcePreserve || shouldPreserveInScopeStack(activeFrames, name, branchMask[i] === 1, isLocalDecl);
              applyBindingTuple(name, tuple, state, preserve);
            }
          );
        }
      }
    }
    while (scopeEntries.length > 0 && scopeEntries[scopeEntries.length - 1].endIdx <= i) {
      const popped = scopeEntries.pop();
      restoreScopeFrame(popped.frame, state);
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
  const [cmd, ...rest] = argv;
  const positional = rest[0] === '--' ? rest.slice(1) : rest;
  const arg1 = positional[0];
  const arg2 = positional[1];
  if (!cmd || cmd === '--help' || cmd === '-h') {
    return {
      ok: true,
      usage: 'ag-addon <init|check|dev|build|pack> [dir] [pluginId]',
    };
  }
  if (typeof arg1 === 'string' && arg1.startsWith('-')) {
    return { ok: false, errors: [`Unsafe option-like directory argument: ${arg1}`] };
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
