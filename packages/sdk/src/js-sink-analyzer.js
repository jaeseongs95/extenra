'use strict';

/**
 * Unified ES2023+ ESTree static sink analyzer for `@extenra/sdk`.
 * Consumes ESTree ASTs produced by either Acorn or `js-fallback-parser.js` so both
 * verification modes execute the exact same scope, fixed-point, folding, and sink logic.
 */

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
const OBJECT_SPECIAL_METHODS = new Set([
  'defineProperty',
  'defineProperties',
  'getOwnPropertyDescriptor',
  'getOwnPropertyDescriptors',
  'assign',
  'fromEntries',
  'create',
]);
const DOM_CALL_METHODS = new Set(['createElement', 'createElementNS', 'setAttribute', 'setAttributeNS']);
const STRING_SPECIAL_METHODS = new Set(['fromCharCode', 'fromCodePoint', 'raw']);
const GLOBAL_OBJ_NAMES = new Set(['globalThis', 'window', 'self', 'global', 'frames', 'top', 'parent']);
const DOCUMENT_CTOR_NAMES = new Set(['Document', 'HTMLDocument']);
const GLOBAL_DECODER_NAMES = new Set(['atob', 'decodeURIComponent', 'decodeURI', 'unescape']);
const STR_PROTO_METHODS = new Set([
  'concat',
  'slice',
  'substring',
  'substr',
  'replace',
  'replaceAll',
  'toLowerCase',
  'toLocaleLowerCase',
  'toUpperCase',
  'toLocaleUpperCase',
  'trim',
  'trimStart',
  'trimLeft',
  'trimEnd',
  'trimRight',
  'repeat',
  'padStart',
  'padEnd',
  'charAt',
  'at',
  'toString',
  'valueOf',
  'normalize',
  'split',
]);
const ARR_PROTO_METHODS = new Set([
  'join',
  'reverse',
  'toReversed',
  'slice',
  'concat',
  'flat',
  'toSpliced',
  'with',
  'at',
  'pop',
  'shift',
  'toString',
]);

const MAX_CONST_CANDIDATES = 16;
const MAX_NUM_CANDIDATES = 4;
const MAX_OBJ_KEYS = 24;
const MAX_ARR_ITEMS = 32;
const MAX_ARR_CANDIDATES = 8;
const MAX_BOUND_CALLS = 8;
const MAX_REGEX_VALS = 4;
const MAX_FN_NODES = 4;
const MAX_FIXED_POINT_ROUNDS = 16;
const MAX_FOLD_STRING_LEN = 256;
const MAX_SAFE_REGEX_LEN = 64;
const MAX_SAFE_QUANT_REPEAT = 32;

const AST_FUNCTION_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);
const AST_BLOCK_SCOPE_TYPES = new Set([
  'BlockStatement',
  'SwitchStatement',
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'StaticBlock',
]);
const AST_LOOP_TYPES = new Set([
  'ForStatement',
  'ForInStatement',
  'ForOfStatement',
  'WhileStatement',
  'DoWhileStatement',
]);
const TRACKED_ASSIGN_OPS = new Set(['=', '+=', '||=', '??=', '&&=']);
const NON_VALUE_SKIP_KEYS = new Set(['start', 'end', 'loc', 'type']);

// ============================================================================
// 1. Abstract Value Lattice & Binding State
// ============================================================================

function isForbiddenSinkName(name) {
  return (
    FORBIDDEN_CALL_NAMES.has(name) ||
    FORBIDDEN_WORKER_NAMES.has(name) ||
    FORBIDDEN_DOM_PROPS.has(name) ||
    FORBIDDEN_DOC_METHODS.has(name) ||
    TIMER_CALL_NAMES.has(name) ||
    DOM_CALL_METHODS.has(name) ||
    name === 'constructor'
  );
}

function isDangerousDescriptorProp(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return isForbiddenSinkName(trimmed) || trimmed.toLowerCase() === 'srcdoc' || /^on[a-z]+$/.test(trimmed);
}

function createEmptyRec() {
  return {
    constVals: new Set(),
    numVals: new Set(),
    flags: new Set(),
    specialTags: new Set(),
    boundCalls: [],
    regexVals: [],
    fnNodes: [],
    boundFnNodes: [],
    objProps: new Map(),
    arrItems: [],
  };
}

function makeStringRec(str) {
  const rec = createEmptyRec();
  if (typeof str === 'string' && str.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(str);
  return rec;
}

function isRecEmpty(rec) {
  return (
    !rec ||
    (rec.constVals.size === 0 &&
      rec.numVals.size === 0 &&
      rec.flags.size === 0 &&
      rec.specialTags.size === 0 &&
      rec.boundCalls.length === 0 &&
      rec.regexVals.length === 0 &&
      rec.fnNodes.length === 0 &&
      rec.boundFnNodes.length === 0 &&
      rec.objProps.size === 0 &&
      rec.arrItems.length === 0)
  );
}

function cloneBoundCall(bc, depth) {
  return {
    tag: bc.tag,
    thisArg: bc.thisArg ? cloneRec(bc.thisArg, depth + 1) : null,
    args: bc.args.map((a) => cloneRec(a, depth + 1)),
  };
}

function cloneRecMetaCollections(rec, out, depth) {
  for (let i = 0; i < rec.boundCalls.length && i < MAX_BOUND_CALLS; i += 1) {
    out.boundCalls.push(cloneBoundCall(rec.boundCalls[i], depth));
  }
  for (let i = 0; i < rec.regexVals.length && i < MAX_REGEX_VALS; i += 1) {
    out.regexVals.push({ pattern: rec.regexVals[i].pattern, flags: rec.regexVals[i].flags });
  }
  for (let i = 0; i < rec.fnNodes.length && i < MAX_FN_NODES; i += 1) out.fnNodes.push(rec.fnNodes[i]);
  for (let i = 0; i < rec.boundFnNodes.length && i < MAX_FN_NODES; i += 1) {
    out.boundFnNodes.push({
      fnNode: rec.boundFnNodes[i].fnNode,
      args: rec.boundFnNodes[i].args.map((a) => cloneRec(a, depth + 1)),
    });
  }
}

function cloneRec(rec, depth = 0) {
  const out = createEmptyRec();
  if (!rec || depth > 4) return out;
  for (const s of rec.constVals) out.constVals.add(s);
  for (const n of rec.numVals) out.numVals.add(n);
  for (const f of rec.flags) out.flags.add(f);
  for (const t of rec.specialTags) out.specialTags.add(t);
  cloneRecMetaCollections(rec, out, depth);
  if (depth < 4) {
    for (const [k, v] of rec.objProps.entries()) out.objProps.set(k, cloneRec(v, depth + 1));
    for (let i = 0; i < rec.arrItems.length && i < MAX_ARR_ITEMS; i += 1) {
      out.arrItems.push(cloneRec(rec.arrItems[i], depth + 1));
    }
  }
  return out;
}

function isDangerousConstString(val) {
  if (typeof val !== 'string' || !val || val.length > 32) return false;
  return isDangerousDescriptorProp(val) || FORBIDDEN_CREATE_TAGS.has(val.trim().toLowerCase());
}

function addSetItems(target, source, limit) {
  let changed = false;
  for (const item of source) {
    if (target.size >= limit) break;
    if (!target.has(item)) {
      target.add(item);
      changed = true;
    }
  }
  return changed;
}

function addConstValItems(target, source, limit) {
  let changed = false;
  for (const item of source) {
    if (target.has(item)) continue;
    if (target.size >= limit && !(isDangerousConstString(item) && target.size < limit * 2)) continue;
    target.add(item);
    changed = true;
  }
  return changed;
}

function recFlatSig(a) {
  if (!a) return '';
  return `${Array.from(a.constVals).join('|')}:${Array.from(a.numVals).join('|')}:${Array.from(a.flags).join('|')}:${Array.from(a.specialTags).join('|')}:${a.arrItems.length}:${a.objProps.size}`;
}

function boundCallSignature(bc) {
  const thisSig = bc.thisArg ? recFlatSig(bc.thisArg) : '';
  const argSig = bc.args.map(recFlatSig).join(',');
  return `${bc.tag}@${thisSig}(${argSig})`;
}

function mergeBoundCalls(target, source, depth) {
  if (source.length === 0 || target.length >= MAX_BOUND_CALLS) return false;
  const seen = new Set(target.map(boundCallSignature));
  let changed = false;
  for (let i = 0; i < source.length && target.length < MAX_BOUND_CALLS; i += 1) {
    const sig = boundCallSignature(source[i]);
    if (!seen.has(sig)) {
      seen.add(sig);
      target.push(cloneBoundCall(source[i], depth));
      changed = true;
    }
  }
  return changed;
}

function mergeRegexVals(target, source) {
  if (source.length === 0 || target.length >= MAX_REGEX_VALS) return false;
  const seen = new Set(target.map((r) => `${r.pattern}/${r.flags}`));
  let changed = false;
  for (let i = 0; i < source.length && target.length < MAX_REGEX_VALS; i += 1) {
    const key = `${source[i].pattern}/${source[i].flags}`;
    if (!seen.has(key)) {
      seen.add(key);
      target.push({ pattern: source[i].pattern, flags: source[i].flags });
      changed = true;
    }
  }
  return changed;
}

function mergeFnNodes(target, source) {
  if (source.length === 0 || target.length >= MAX_FN_NODES) return false;
  let changed = false;
  for (let i = 0; i < source.length && target.length < MAX_FN_NODES; i += 1) {
    if (!target.includes(source[i])) {
      target.push(source[i]);
      changed = true;
    }
  }
  return changed;
}

function boundFnSig(bf, idxMap) {
  if (!idxMap.has(bf.fnNode)) idxMap.set(bf.fnNode, idxMap.size);
  return `${idxMap.get(bf.fnNode)}(${bf.args.map(recFlatSig).join(',')})`;
}

function mergeBoundFnNodes(target, source, depth) {
  if (source.length === 0 || target.length >= MAX_FN_NODES) return false;
  const idxMap = new Map();
  const seen = new Set(target.map((bf) => boundFnSig(bf, idxMap)));
  let changed = false;
  for (let i = 0; i < source.length && target.length < MAX_FN_NODES; i += 1) {
    const sig = boundFnSig(source[i], idxMap);
    if (!seen.has(sig)) {
      seen.add(sig);
      target.push({ fnNode: source[i].fnNode, args: source[i].args.map((a) => cloneRec(a, depth + 1)) });
      changed = true;
    }
  }
  return changed;
}

function mergeRecStructChildren(target, source, depth) {
  let changed = false;
  for (const [k, v] of source.objProps.entries()) {
    if (!target.objProps.has(k)) {
      if (target.objProps.size >= MAX_OBJ_KEYS && !isDangerousDescriptorProp(k)) continue;
      target.objProps.set(k, cloneRec(v, depth + 1));
      changed = true;
    } else if (mergeRecInto(target.objProps.get(k), v, depth + 1)) {
      changed = true;
    }
  }
  const maxLen = Math.min(source.arrItems.length, MAX_ARR_ITEMS);
  for (let i = 0; i < maxLen; i += 1) {
    if (i >= target.arrItems.length) {
      target.arrItems.push(cloneRec(source.arrItems[i], depth + 1));
      changed = true;
    } else if (mergeRecInto(target.arrItems[i], source.arrItems[i], depth + 1)) {
      changed = true;
    }
  }
  return changed;
}

function mergeRecInto(target, source, depth = 0) {
  if (!target || !source || depth > 4) return false;
  let changed = false;
  if (addConstValItems(target.constVals, source.constVals, MAX_CONST_CANDIDATES)) changed = true;
  if (addSetItems(target.numVals, source.numVals, MAX_NUM_CANDIDATES)) changed = true;
  if (addSetItems(target.flags, source.flags, 12)) changed = true;
  if (addSetItems(target.specialTags, source.specialTags, MAX_CONST_CANDIDATES)) changed = true;
  if (mergeBoundCalls(target.boundCalls, source.boundCalls, depth)) changed = true;
  if (mergeRegexVals(target.regexVals, source.regexVals)) changed = true;
  if (mergeFnNodes(target.fnNodes, source.fnNodes)) changed = true;
  if (mergeBoundFnNodes(target.boundFnNodes, source.boundFnNodes, depth)) changed = true;
  if (depth < 4 && mergeRecStructChildren(target, source, depth)) changed = true;
  return changed;
}

function mergeRecIntoMap(map, name, rec) {
  if (!name || isRecEmpty(rec)) return false;
  let existing = map.get(name);
  if (!existing) {
    existing = createEmptyRec();
    map.set(name, existing);
  }
  return mergeRecInto(existing, rec, 0);
}

function isSetSubset(sub, sup) {
  return sub.isSubsetOf(sup);
}

function isBoundCallListSubset(subList, supList) {
  if (subList.length === 0) return true;
  if (subList.length > supList.length) return false;
  const supSigs = new Set(supList.map(boundCallSignature));
  return subList.every((bc) => supSigs.has(boundCallSignature(bc)));
}

function isRegexListSubset(subList, supList) {
  if (subList.length === 0) return true;
  if (subList.length > supList.length) return false;
  const supKeys = new Set(supList.map((r) => `${r.pattern}/${r.flags}`));
  return subList.every((r) => supKeys.has(`${r.pattern}/${r.flags}`));
}

function isRecChildrenSubset(sub, sup, depth) {
  for (const [k, v] of sub.objProps.entries()) {
    if (!sup.objProps.has(k) || !isRecSubset(v, sup.objProps.get(k), depth + 1)) return false;
  }
  if (sub.arrItems.length > sup.arrItems.length) return false;
  for (let i = 0; i < sub.arrItems.length; i += 1) {
    if (!isRecSubset(sub.arrItems[i], sup.arrItems[i], depth + 1)) return false;
  }
  return true;
}

function isRecSubset(sub, sup, depth = 0) {
  if (!sub || sub === sup || depth > 4) return true;
  if (!sup) return isRecEmpty(sub);
  if (
    !isSetSubset(sub.constVals, sup.constVals) ||
    !isSetSubset(sub.numVals, sup.numVals) ||
    !isSetSubset(sub.flags, sup.flags) ||
    !isSetSubset(sub.specialTags, sup.specialTags)
  ) {
    return false;
  }
  if (!isBoundCallListSubset(sub.boundCalls, sup.boundCalls)) return false;
  if (!isRegexListSubset(sub.regexVals, sup.regexVals)) return false;
  if (!sub.fnNodes.every((fn) => sup.fnNodes.includes(fn))) return false;
  if (sub.boundFnNodes.length > sup.boundFnNodes.length) return false;
  return depth < 4 ? isRecChildrenSubset(sub, sup, depth) : true;
}

function seedBuiltinBinding(bindings, name, { flag = null, tag = null } = {}) {
  const rec = bindings.get(name) || createEmptyRec();
  if (flag) rec.flags.add(flag);
  if (tag) rec.specialTags.add(tag);
  bindings.set(name, rec);
}

function createScannerState() {
  const bindings = new Map();
  for (const g of GLOBAL_OBJ_NAMES) seedBuiltinBinding(bindings, g, { flag: 'Global' });
  for (const dc of DOCUMENT_CTOR_NAMES) seedBuiltinBinding(bindings, dc, { flag: 'DocumentCtor' });
  for (const dec of GLOBAL_DECODER_NAMES) seedBuiltinBinding(bindings, dec, { tag: `Global.${dec}` });
  seedBuiltinBinding(bindings, 'Reflect', { flag: 'Reflect' });
  seedBuiltinBinding(bindings, 'String', { flag: 'String' });
  seedBuiltinBinding(bindings, 'Array', { flag: 'Array' });
  seedBuiltinBinding(bindings, 'Object', { flag: 'Object' });
  seedBuiltinBinding(bindings, 'JSON', { flag: 'JSON' });
  seedBuiltinBinding(bindings, 'document', { flag: 'Document' });
  seedBuiltinBinding(bindings, 'setTimeout', { tag: 'Timer.setTimeout' });
  seedBuiltinBinding(bindings, 'setInterval', { tag: 'Timer.setInterval' });
  seedBuiltinBinding(bindings, 'eval', { tag: 'Global.eval' });
  seedBuiltinBinding(bindings, 'Function', { flag: 'Function', tag: 'Global.Function' });
  seedBuiltinBinding(bindings, 'Worker', { tag: 'Global.Worker' });
  seedBuiltinBinding(bindings, 'SharedWorker', { tag: 'Global.SharedWorker' });
  return { bindings };
}

function getBindingRec(state, name) {
  return state && state.bindings && typeof name === 'string' ? state.bindings.get(name) || null : null;
}

function applyBindingRec(name, rec, state, preserveExisting = false) {
  if (!name || !state || !state.bindings) return;
  if (preserveExisting) {
    if (isRecEmpty(rec)) return;
    const prev = state.bindings.get(name);
    if (!prev) {
      state.bindings.set(name, rec);
      return;
    }
    if (prev === rec) return;
    const merged = cloneRec(prev);
    mergeRecInto(merged, rec, 0);
    state.bindings.set(name, merged);
    return;
  }
  if (isRecEmpty(rec)) state.bindings.delete(name);
  else state.bindings.set(name, rec);
}

function dedupeStrings(arr, limit = MAX_CONST_CANDIDATES) {
  const out = [];
  const seen = new Set();
  const hardLimit = limit * 2;
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v !== 'string' || v.length > MAX_FOLD_STRING_LEN || seen.has(v)) continue;
    if (out.length >= limit && !isDangerousConstString(v)) continue;
    seen.add(v);
    out.push(v);
    if (out.length >= hardLimit) break;
  }
  return out;
}

function dedupeNumbers(arr, limit = MAX_NUM_CANDIDATES) {
  const out = [];
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v === 'number' && Number.isFinite(v) && !seen.has(v)) {
      seen.add(v);
      out.push(v);
      if (out.length >= limit) break;
    }
  }
  return out;
}

function combineCandidateLists(leftList, rightList, limit = MAX_CONST_CANDIDATES) {
  if (!leftList.length || !rightList.length) return [];
  const out = [];
  const seen = new Set();
  const hardLimit = limit * 2;
  for (let i = 0; i < leftList.length; i += 1) {
    for (let j = 0; j < rightList.length; j += 1) {
      const val = leftList[i] + rightList[j];
      if (val.length > MAX_FOLD_STRING_LEN || seen.has(val)) continue;
      if (out.length >= limit && !isDangerousConstString(val)) continue;
      seen.add(val);
      out.push(val);
      if (out.length >= hardLimit) return out;
    }
  }
  return out;
}

// ============================================================================
// 2. Linear-Time Safe Regex Validator (ReDoS Prevention)
// ============================================================================

function parseBraceQuantifier(pattern, pos) {
  const close = pattern.indexOf('}', pos + 1);
  if (close === -1) return null;
  const body = pattern.slice(pos + 1, close);
  const m = /^(\d+)(?:,(\d*))?$/.exec(body);
  if (!m) return null;
  const min = Number.parseInt(m[1], 10);
  const hasComma = m[2] !== undefined;
  const max = !hasComma ? min : m[2] === '' ? Number.POSITIVE_INFINITY : Number.parseInt(m[2], 10);
  const tooLarge = min > MAX_SAFE_QUANT_REPEAT || (Number.isFinite(max) && max > MAX_SAFE_QUANT_REPEAT);
  return { end: close + 1, repeating: max > 1, tooLarge };
}

function readRegexQuantifier(pattern, pos) {
  const ch = pattern[pos];
  if (ch === '*' || ch === '+' || ch === '?') {
    const next = pattern[pos + 1] === '?' ? pos + 2 : pos + 1;
    return { end: next, repeating: ch !== '?', tooLarge: false };
  }
  if (ch === '{') {
    const parsed = parseBraceQuantifier(pattern, pos);
    if (!parsed) return null;
    const end = pattern[parsed.end] === '?' ? parsed.end + 1 : parsed.end;
    return { end, repeating: parsed.repeating, tooLarge: parsed.tooLarge };
  }
  return null;
}

function skipRegexCharClass(pattern, start) {
  let i = start + 1;
  while (i < pattern.length) {
    if (pattern[i] === '\\' && i + 1 < pattern.length) {
      i += 2;
      continue;
    }
    if (pattern[i] === ']') return i + 1;
    i += 1;
  }
  return -1;
}

function isDangerousRegexEscape(pattern, idx) {
  const next = pattern[idx + 1];
  if (!next) return true;
  if (next >= '1' && next <= '9') return true;
  return next === 'k' && pattern[idx + 2] === '<';
}

function isLookaroundGroupStart(pattern, idx) {
  if (pattern[idx + 1] !== '?') return false;
  const c2 = pattern[idx + 2];
  return c2 === '=' || c2 === '!' || c2 === '<';
}

function applyQuantifierToFrame(frame, quant) {
  if (quant.tooLarge) return false;
  frame.hasQuant = true;
  if (quant.repeating) {
    frame.branchRepeats += 1;
    if (frame.branchRepeats > 1) return false;
  }
  return true;
}

function handleRegexCloseParen(pattern, idx, stack) {
  if (stack.length <= 1) return -1;
  const closed = stack.pop();
  const parent = stack[stack.length - 1];
  const q = readRegexQuantifier(pattern, idx + 1);
  if (q) {
    if (closed.hasQuant || closed.hasAlt || !applyQuantifierToFrame(parent, q)) return -1;
    return q.end;
  }
  if (closed.hasQuant) parent.hasQuant = true;
  return idx + 1;
}

function stepRegexSafetyToken(pattern, i, stack) {
  const ch = pattern[i];
  const frame = stack[stack.length - 1];
  if (ch === '\\') return isDangerousRegexEscape(pattern, i) ? -1 : i + 2;
  if (ch === '[') return skipRegexCharClass(pattern, i);
  if (ch === '(') {
    if (isLookaroundGroupStart(pattern, i)) return -1;
    stack.push({ hasQuant: false, hasAlt: false, branchRepeats: 0 });
    return pattern[i + 1] === '?' && pattern[i + 2] === ':' ? i + 3 : i + 1;
  }
  if (ch === ')') return handleRegexCloseParen(pattern, i, stack);
  if (ch === '|') {
    frame.hasAlt = true;
    frame.branchRepeats = 0;
    return i + 1;
  }
  const q = readRegexQuantifier(pattern, i);
  if (q) return applyQuantifierToFrame(frame, q) ? q.end : -1;
  return i + 1;
}

/**
 * Verifies that a regular expression pattern and flags are restricted to linear-time constructs
 * (rejecting nested quantifiers, overlapping alternation repeats, backreferences, lookarounds, and excessive bounds).
 *
 * @param {string} pattern
 * @param {string} flags
 * @returns {boolean}
 */
function isLinearTimeSafeRegex(pattern, flags) {
  if (typeof pattern !== 'string' || pattern.length === 0 || pattern.length > MAX_SAFE_REGEX_LEN) return false;
  if (typeof flags !== 'string' || !/^[gimsuy]*$/.test(flags)) return false;
  const stack = [{ hasQuant: false, hasAlt: false, branchRepeats: 0 }];
  let i = 0;
  while (i < pattern.length) {
    i = stepRegexSafetyToken(pattern, i, stack);
    if (i < 0) return false;
  }
  return stack.length === 1;
}

// ============================================================================
// 3. Candidate Expansion, Identity Resolution, and Pure Built-in Folding
// ============================================================================

function expandAssignmentCandidates(node, depth) {
  if (node.operator === '=') return expandAstCandidates(node.right, depth + 1);
  if (node.operator === '||=' || node.operator === '??=' || node.operator === '&&=') {
    return [...expandAstCandidates(node.left, depth + 1), ...expandAstCandidates(node.right, depth + 1)].slice(
      0,
      MAX_CONST_CANDIDATES
    );
  }
  return [node];
}

function expandAstCandidates(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  if (node.type === 'ChainExpression' && node.expression) return expandAstCandidates(node.expression, depth + 1);
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return expandAstCandidates(node.expressions[node.expressions.length - 1], depth + 1);
  }
  if (node.type === 'ConditionalExpression') {
    return [...expandAstCandidates(node.consequent, depth + 1), ...expandAstCandidates(node.alternate, depth + 1)].slice(
      0,
      MAX_CONST_CANDIDATES
    );
  }
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '&&' || node.operator === '??')) {
    return [...expandAstCandidates(node.left, depth + 1), ...expandAstCandidates(node.right, depth + 1)].slice(
      0,
      MAX_CONST_CANDIDATES
    );
  }
  if (node.type === 'AssignmentExpression' && node.right) return expandAssignmentCandidates(node, depth);
  return [node];
}

const IN_PLACE_ARR_MUTATION_METHODS = new Set(['reverse', 'push', 'unshift', 'splice', 'fill']);
const DIRECT_ARR_STR_METHODS = new Set(['join', 'toString', 'at', 'pop', 'shift']);
const DIRECT_ARR_TRANSFORM_METHODS = new Set(['reverse', 'toReversed', 'slice', 'concat', 'flat', 'toSpliced', 'with']);

function addBuiltinPropFlags(prop, out) {
  if (GLOBAL_OBJ_NAMES.has(prop)) out.add('Global');
  else if (prop === 'Reflect') out.add('Reflect');
  else if (prop === 'String') out.add('String');
  else if (prop === 'Array') out.add('Array');
  else if (prop === 'Object') out.add('Object');
  else if (prop === 'JSON') out.add('JSON');
  else if (DOCUMENT_CTOR_NAMES.has(prop)) out.add('DocumentCtor');
  else if (prop === 'document') out.add('Document');
  else if (prop === 'Function') out.add('Function');
}

function addProtoFlagsFromBase(baseFlags, out) {
  if (baseFlags.has('DocumentCtor')) out.add('Document');
  if (baseFlags.has('String')) out.add('StringProto');
  if (baseFlags.has('Array')) out.add('ArrayProto');
  if (baseFlags.has('Function')) out.add('FunctionProto');
}

function collectMemberObjectFlags(memberNode, state, out, depth) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  for (const p of props) addBuiltinPropFlags(p, out);
  if (props.includes('prototype')) {
    addProtoFlagsFromBase(collectObjectFlags(memberNode.object, state, depth + 1), out);
  }
  const subRec = evalMemberAccessRec(memberNode, state, depth + 1);
  if (subRec) {
    for (const f of subRec.flags) out.add(f);
  }
}

function collectObjectFlags(node, state, depth = 0) {
  const out = new Set();
  if (!node || typeof node !== 'object' || depth > 6) return out;
  for (const c of expandAstCandidates(node)) {
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) {
        for (const f of rec.flags) out.add(f);
      }
    } else if (c.type === 'MemberExpression') {
      collectMemberObjectFlags(c, state, out, depth);
    }
  }
  return out;
}

function isStringCtorNode(node, state) {
  return collectObjectFlags(node, state).has('String');
}
function isDocumentNode(node, state) {
  return collectObjectFlags(node, state).has('Document');
}

function collectProtoMemberTag(prop, objFlags, isLitStrProto, isLitArrProto, out) {
  if ((objFlags.has('StringProto') || isLitStrProto) && STR_PROTO_METHODS.has(prop)) out.push(`StrProto.${prop}`);
  if ((objFlags.has('ArrayProto') || isLitArrProto) && ARR_PROTO_METHODS.has(prop)) out.push(`ArrProto.${prop}`);
  if (objFlags.has('FunctionProto') && META_CALL_NAMES.has(prop)) out.push(`Meta.${prop}`);
}

function collectMemberTagForProp(prop, objFlags, isLitStrProto, isLitArrProto, out) {
  if (objFlags.has('String') && STRING_SPECIAL_METHODS.has(prop)) out.push(`String.${prop}`);
  if (objFlags.has('Reflect') && REFLECT_DANGEROUS_METHODS.has(prop)) out.push(`Reflect.${prop}`);
  if (objFlags.has('Object') && OBJECT_SPECIAL_METHODS.has(prop)) out.push(`Object.${prop}`);
  if (objFlags.has('JSON') && prop === 'parse') out.push('JSON.parse');
  if (objFlags.has('Document') && FORBIDDEN_DOC_METHODS.has(prop)) out.push(`Document.${prop}`);
  if (DOM_CALL_METHODS.has(prop)) out.push(`DOM.${prop}`);
  if (TIMER_CALL_NAMES.has(prop)) out.push(`Timer.${prop}`);
  if (objFlags.has('Global') && (GLOBAL_DECODER_NAMES.has(prop) || FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop))) {
    out.push(`Global.${prop}`);
  }
  collectProtoMemberTag(prop, objFlags, isLitStrProto, isLitArrProto, out);
}

function resolveMemberSpecialTags(memberNode, state) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  const obj = memberNode.object;
  const out = [];
  if (props.length > 0) {
    const objFlags = collectObjectFlags(obj, state, 0);
    const isLitStrProto = obj.type === 'Literal' && typeof obj.value === 'string';
    const isLitArrProto = obj.type === 'ArrayExpression';
    for (const prop of props) collectMemberTagForProp(prop, objFlags, isLitStrProto, isLitArrProto, out);
  }
  const subRec = evalMemberAccessRec(memberNode, state, 0);
  if (subRec) out.push(...subRec.specialTags);
  return dedupeStrings(out);
}

function resolveAstSpecialFnTags(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return [];
  const out = [];
  for (const c of expandAstCandidates(node)) {
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.specialTags);
    } else if (c.type === 'MemberExpression') {
      out.push(...resolveMemberSpecialTags(c, state));
    }
  }
  return dedupeStrings(out);
}

function collectBindCallFromCallExpr(callNode, state, depth, out) {
  const rawArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const thisArgRec = rawArgs[0] ? extractAstRhsRec(rawArgs[0], state, depth + 1) : null;
  const bindArgRecs = expandCallArgRecs(rawArgs.slice(1), state, depth + 1) || [];
  for (const cc of expandAstCandidates(callNode.callee)) {
    if (cc.type !== 'MemberExpression' || !extractMemberPropertyCandidates(cc, state).includes('bind')) continue;
    for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
      out.push({ tag, thisArg: thisArgRec, args: bindArgRecs });
    }
    for (const nb of resolveAstBoundCalls(cc.object, state, depth + 1)) {
      out.push({ tag: nb.tag, thisArg: nb.thisArg || thisArgRec, args: nb.args.concat(bindArgRecs) });
    }
  }
}

function resolveAstBoundCalls(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  const out = [];
  for (const c of expandAstCandidates(node)) {
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.boundCalls);
    } else if (c.type === 'CallExpression') {
      collectBindCallFromCallExpr(c, state, depth, out);
    } else if (c.type === 'MemberExpression') {
      const subRec = evalMemberAccessRec(c, state, depth + 1);
      if (subRec) out.push(...subRec.boundCalls);
    }
  }
  return out.slice(0, MAX_BOUND_CALLS);
}

function evalBinaryNumberOp(op, a, b) {
  switch (op) {
    case '+':
      return a + b;
    case '-':
      return a - b;
    case '*':
      return a * b;
    case '/':
      return b !== 0 ? a / b : Number.NaN;
    case '%':
      return b !== 0 ? a % b : Number.NaN;
    case '|':
      return a | b;
    case '&':
      return a & b;
    case '^':
      return a ^ b;
    case '<<':
      return a << b;
    case '>>':
      return a >> b;
    case '>>>':
      return a >>> b;
    case '**':
      return a ** b;
    default:
      return Number.NaN;
  }
}

function evalUnaryNumberCandidate(unaryNode, state, depth) {
  const sub = evalStaticNumberCandidates(unaryNode.argument, state, depth + 1);
  if (unaryNode.operator === '+') return sub.map((n) => +n);
  if (unaryNode.operator === '-') return sub.map((n) => -n);
  if (unaryNode.operator === '~') return sub.map((n) => ~n);
  return [];
}

function evalBinaryNumberCandidate(binNode, state, depth) {
  const left = evalStaticNumberCandidates(binNode.left, state, depth + 1);
  const right = evalStaticNumberCandidates(binNode.right, state, depth + 1);
  const out = [];
  for (const l of left) {
    for (const r of right) out.push(evalBinaryNumberOp(binNode.operator, l, r));
  }
  return out;
}

function evalStaticNumberCandidates(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return [];
  const out = [];
  for (const c of expandAstCandidates(node)) {
    if (c.type === 'Literal' && typeof c.value === 'number' && Number.isFinite(c.value)) out.push(c.value);
    else if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.numVals);
    } else if (c.type === 'UnaryExpression') out.push(...evalUnaryNumberCandidate(c, state, depth));
    else if (c.type === 'BinaryExpression') out.push(...evalBinaryNumberCandidate(c, state, depth));
    else if (c.type === 'MemberExpression') {
      const subRec = evalMemberAccessRec(c, state, depth + 1);
      if (subRec) out.push(...subRec.numVals);
    }
  }
  return dedupeNumbers(out);
}

function toUint16(n) {
  return ((Math.trunc(n) % 0x10000) + 0x10000) % 0x10000;
}

function decodeNumericCharCandidates(argRec, isCharCode) {
  const nums = [];
  for (const n of argRec.numVals) nums.push(n);
  for (const s of argRec.constVals) {
    const trimmed = s.trim();
    const coerced = trimmed === '' ? 0 : Number(trimmed);
    if (Number.isFinite(coerced)) nums.push(coerced);
  }
  const chars = [];
  for (const n of nums) {
    if (!Number.isFinite(n)) continue;
    if (isCharCode) chars.push(String.fromCharCode(toUint16(n)));
    else if (Number.isInteger(n) && n >= 0 && n <= 0x10ffff) chars.push(String.fromCodePoint(n));
  }
  return dedupeStrings(chars);
}

function foldCharCodesFromRecs(argRecs, isCharCode) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [];
  let acc = [''];
  for (const argRec of argRecs) {
    const chars = decodeNumericCharCandidates(argRec, isCharCode);
    if (chars.length === 0) return [];
    acc = combineCandidateLists(acc, chars);
  }
  return acc;
}

function recToCoercibleStrings(rec) {
  if (!rec) return [];
  const out = Array.from(rec.constVals);
  for (const n of rec.numVals) out.push(String(n));
  if (rec.arrItems.length > 0) {
    out.push(...joinStaticPartCandidateLists(rec.arrItems.map(recToCoercibleStrings), [',']));
  }
  return dedupeStrings(out);
}

function foldStringRawCall(argRecs) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [];
  const rawProp = argRecs[0].objProps.get('raw');
  if (!rawProp) return [];
  let rawParts = null;
  if (rawProp.arrItems.length > 0) {
    rawParts = rawProp.arrItems.map(recToCoercibleStrings);
  } else if (rawProp.constVals.size > 0) {
    const firstRaw = Array.from(rawProp.constVals)[0];
    rawParts = Array.from(firstRaw.slice(0, MAX_ARR_ITEMS), (ch) => [ch]);
  }
  if (!rawParts || rawParts.length === 0) return [];
  let acc = [''];
  for (let i = 0; i < rawParts.length; i += 1) {
    if (rawParts[i].length === 0) return [];
    acc = combineCandidateLists(acc, rawParts[i]);
    if (i < rawParts.length - 1 && i + 1 < argRecs.length) {
      const subParts = recToCoercibleStrings(argRecs[i + 1]);
      if (subParts.length === 0) return [];
      acc = combineCandidateLists(acc, subParts);
    }
  }
  return acc;
}

function expandCallArgRecs(rawArgs, state, depth) {
  const out = [];
  for (let i = 0; i < rawArgs.length && out.length < MAX_ARR_ITEMS; i += 1) {
    const arg = rawArgs[i];
    if (!arg) continue;
    if (arg.type === 'SpreadElement') {
      const items = evalStaticArrayItemRecs(arg.argument, state, depth + 1);
      if (!items) return null;
      for (let j = 0; j < items.length && out.length < MAX_ARR_ITEMS; j += 1) out.push(items[j]);
    } else {
      out.push(extractAstRhsRec(arg, state, depth + 1));
    }
  }
  return out;
}

function expandCallArgRecsBestEffort(rawArgs, state, depth) {
  return expandCallArgRecs(rawArgs, state, depth) || rawArgs.map((a) => extractAstRhsRec(a, state, depth + 1));
}

function decodeBase64Latin1(rawStr) {
  const cleaned = rawStr.replace(/[\t\n\f\r ]+/g, '');
  if (!cleaned || cleaned.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) return null;
  try {
    const decoded = Buffer.from(cleaned, 'base64').toString('latin1');
    return decoded.length <= MAX_FOLD_STRING_LEN ? decoded : null;
  } catch (_err) {
    return null;
  }
}

function safeDecodeUri(rawStr, isComponent) {
  try {
    const decoded = isComponent ? decodeURIComponent(rawStr) : decodeURI(rawStr);
    return decoded.length <= MAX_FOLD_STRING_LEN ? decoded : null;
  } catch (_err) {
    return null;
  }
}

function decodeLegacyUnescape(rawStr) {
  let out = '';
  let i = 0;
  while (i < rawStr.length && out.length <= MAX_FOLD_STRING_LEN) {
    if (rawStr[i] === '%') {
      if (rawStr[i + 1] === 'u' && /^[0-9a-fA-F]{4}$/.test(rawStr.slice(i + 2, i + 6))) {
        out += String.fromCharCode(Number.parseInt(rawStr.slice(i + 2, i + 6), 16));
        i += 6;
        continue;
      }
      if (/^[0-9a-fA-F]{2}$/.test(rawStr.slice(i + 1, i + 3))) {
        out += String.fromCharCode(Number.parseInt(rawStr.slice(i + 1, i + 3), 16));
        i += 3;
        continue;
      }
    }
    out += rawStr[i];
    i += 1;
  }
  return out.length <= MAX_FOLD_STRING_LEN ? out : null;
}

function jsonValueToRec(val, depth = 0) {
  const rec = createEmptyRec();
  if (depth > 4 || val === null || val === undefined) return rec;
  if (typeof val === 'string' && val.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(val);
  else if (typeof val === 'number' && Number.isFinite(val)) rec.numVals.add(val);
  else if (Array.isArray(val)) {
    for (let i = 0; i < val.length && i < MAX_ARR_ITEMS; i += 1) rec.arrItems.push(jsonValueToRec(val[i], depth + 1));
  } else if (typeof val === 'object') {
    for (const k of Object.keys(val)) {
      if (rec.objProps.size < MAX_OBJ_KEYS || isDangerousDescriptorProp(k)) {
        rec.objProps.set(k, jsonValueToRec(val[k], depth + 1));
      }
    }
  }
  return rec;
}

function evalJsonParseRec(argRecs) {
  const out = createEmptyRec();
  if (!Array.isArray(argRecs) || argRecs.length === 0) return out;
  for (const s of argRecs[0].constVals) {
    try {
      mergeRecInto(out, jsonValueToRec(JSON.parse(s), 0), 0);
    } catch (_err) {
      // ignore invalid JSON literal
    }
  }
  return out;
}

function applyStringZeroArgMethod(prop, str) {
  switch (prop) {
    case 'toLowerCase':
    case 'toLocaleLowerCase':
      return str.toLowerCase();
    case 'toUpperCase':
    case 'toLocaleUpperCase':
      return str.toUpperCase();
    case 'trim':
      return str.trim();
    case 'trimStart':
    case 'trimLeft':
      return str.trimStart();
    case 'trimEnd':
    case 'trimRight':
      return str.trimEnd();
    case 'toString':
    case 'valueOf':
      return str;
    case 'normalize':
      return str.normalize('NFC');
    default:
      return null;
  }
}

function applySliceOp(prop, str, s, e) {
  if (prop === 'slice') return str.slice(s, e);
  if (prop === 'substring') return str.substring(s, e);
  return str.substr(s, e);
}

function evalStringSliceLikeFromRecs(prop, baseVals, argRecs) {
  const starts = argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals) : [0];
  const ends = argRecs[1] && argRecs[1].numVals.size > 0 ? Array.from(argRecs[1].numVals) : [undefined];
  const out = [];
  for (const base of baseVals) {
    for (const s of starts) {
      for (const e of ends) out.push(applySliceOp(prop, base, s, e));
    }
  }
  return dedupeStrings(out);
}

function applyReplaceAcrossBases(prop, baseVals, pat, repls, out) {
  for (const base of baseVals) {
    if (base.length > MAX_FOLD_STRING_LEN) continue;
    for (const r of repls) {
      const res = prop === 'replaceAll' ? base.replaceAll(pat, r) : base.replace(pat, r);
      if (res.length <= MAX_FOLD_STRING_LEN) out.push(res);
    }
  }
}

function evalStringReplaceLikeFromRecs(prop, baseVals, argRecs) {
  if (argRecs.length < 2) return [];
  const repls = recToCoercibleStrings(argRecs[1]);
  if (repls.length === 0) return [];
  const out = [];
  for (const rx of argRecs[0].regexVals) {
    if (!isLinearTimeSafeRegex(rx.pattern, rx.flags)) continue;
    try {
      const re = new RegExp(rx.pattern, rx.flags);
      if (prop !== 'replaceAll' || re.global) applyReplaceAcrossBases(prop, baseVals, re, repls, out);
    } catch (_err) {
      // ignore invalid regex
    }
  }
  for (const pat of recToCoercibleStrings(argRecs[0])) {
    applyReplaceAcrossBases(prop, baseVals, pat, repls, out);
  }
  return dedupeStrings(out);
}

function evalStringCharOrRepeat(prop, baseVals, nums) {
  const out = [];
  for (const base of baseVals) {
    for (const n of nums) {
      if (prop === 'charAt') out.push(base.charAt(n));
      else if (prop === 'at') {
        const ch = base.at(n);
        if (typeof ch === 'string') out.push(ch);
      } else if (Number.isInteger(n) && n >= 0 && n <= 64 && base.length * n <= MAX_FOLD_STRING_LEN) {
        out.push(base.repeat(n));
      }
    }
  }
  return dedupeStrings(out);
}

function evalStringPadMethod(prop, baseVals, nums, fills) {
  const out = [];
  for (const base of baseVals) {
    for (const n of nums) {
      if (!Number.isInteger(n) || n < 0 || n > MAX_FOLD_STRING_LEN) continue;
      for (const f of fills) out.push(prop === 'padStart' ? base.padStart(n, f) : base.padEnd(n, f));
    }
  }
  return dedupeStrings(out);
}

function evalStringNormalizeMethod(baseVals, argRecs) {
  const forms = argRecs[0] && argRecs[0].constVals.size > 0 ? Array.from(argRecs[0].constVals) : ['NFC'];
  const validForms = new Set(['NFC', 'NFD', 'NFKC', 'NFKD']);
  const out = [];
  for (const base of baseVals) {
    for (const f of forms) {
      if (validForms.has(f)) out.push(base.normalize(f));
    }
  }
  return dedupeStrings(out);
}

function evalStringPrototypeMethodFromRecs(prop, baseVals, argRecs) {
  if (baseVals.length === 0) return [];
  switch (prop) {
    case 'concat': {
      let acc = baseVals;
      for (const aRec of argRecs) {
        const part = recToCoercibleStrings(aRec);
        if (part.length === 0) return [];
        acc = combineCandidateLists(acc, part);
      }
      return acc;
    }
    case 'slice':
    case 'substring':
    case 'substr':
      return evalStringSliceLikeFromRecs(prop, baseVals, argRecs);
    case 'replace':
    case 'replaceAll':
      return evalStringReplaceLikeFromRecs(prop, baseVals, argRecs);
    case 'charAt':
    case 'at':
    case 'repeat': {
      const nums = argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals) : [0];
      return evalStringCharOrRepeat(prop, baseVals, nums);
    }
    case 'padStart':
    case 'padEnd': {
      const nums = argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals) : [0];
      const fills = argRecs[1] ? recToCoercibleStrings(argRecs[1]) : [' '];
      return evalStringPadMethod(prop, baseVals, nums, fills.length > 0 ? fills : [' ']);
    }
    case 'normalize':
      return evalStringNormalizeMethod(baseVals, argRecs);
    default:
      return dedupeStrings(baseVals.map((s) => applyStringZeroArgMethod(prop, s)).filter((v) => v !== null));
  }
}

function concatArrayCandidatePairs(accArrays, subArrays) {
  const next = [];
  for (const a of accArrays) {
    for (const s of subArrays) {
      next.push(a.concat(s).slice(0, MAX_ARR_ITEMS));
      if (next.length >= MAX_ARR_CANDIDATES) return next;
    }
  }
  return next;
}

function evalArrayConcatTransform(baseItems, safeArgs, state, depth) {
  let accArrays = [baseItems.slice()];
  for (const arg of safeArgs) {
    const subArrays = evalStaticArrayCandidates(arg, state, depth + 1);
    if (subArrays.length > 0) {
      accArrays = concatArrayCandidatePairs(accArrays, subArrays);
    } else {
      const itemRec = extractAstRhsRec(arg, state, depth + 1);
      accArrays = accArrays.map((a) => a.concat([itemRec]).slice(0, MAX_ARR_ITEMS));
    }
  }
  return accArrays;
}

function evalArrayFlatTransform(baseItems) {
  const flat = [];
  for (const item of baseItems) {
    if (item.arrItems.length > 0) flat.push(...item.arrItems);
    else flat.push(item);
  }
  return flat.slice(0, MAX_ARR_ITEMS);
}

function evalArraySpliceCopy(baseItems, argRecs) {
  if (argRecs.length === 0) return baseItems.slice(0, MAX_ARR_ITEMS);
  const start = argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals)[0] : 0;
  let delCount = 0;
  if (argRecs.length === 1) delCount = baseItems.length;
  else if (argRecs[1] && argRecs[1].numVals.size > 0) delCount = Array.from(argRecs[1].numVals)[0];
  const copy = baseItems.slice();
  copy.splice(start, delCount, ...argRecs.slice(2));
  return copy.slice(0, MAX_ARR_ITEMS);
}

function evalArrayWithCopy(baseItems, argRecs) {
  const idx = argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals)[0] : null;
  if (idx === null || !Number.isInteger(idx) || !argRecs[1]) return null;
  const norm = idx < 0 ? baseItems.length + idx : idx;
  if (norm < 0 || norm >= baseItems.length) return null;
  const copy = baseItems.slice();
  copy[norm] = argRecs[1];
  return copy;
}

function evalArrayMethodTransformSingle(props, baseItems, safeArgs, state, depth) {
  if (props.includes('reverse') || props.includes('toReversed')) return [baseItems.toReversed()];
  if (props.includes('slice')) {
    const s = safeArgs[0] ? evalStaticNumberCandidates(safeArgs[0], state, depth + 1)[0] : 0;
    const e = safeArgs[1] ? evalStaticNumberCandidates(safeArgs[1], state, depth + 1)[0] : undefined;
    return [baseItems.slice(s, e)];
  }
  if (props.includes('concat')) return evalArrayConcatTransform(baseItems, safeArgs, state, depth);
  if (props.includes('flat')) return [evalArrayFlatTransform(baseItems)];
  if (props.includes('toSpliced')) {
    return [evalArraySpliceCopy(baseItems, expandCallArgRecsBestEffort(safeArgs, state, depth + 1))];
  }
  if (props.includes('with')) {
    const res = evalArrayWithCopy(baseItems, expandCallArgRecsBestEffort(safeArgs, state, depth + 1));
    return res ? [res] : [];
  }
  return [];
}

function evalStringSplitToArrays(baseVals, seps) {
  const out = [];
  for (const base of baseVals) {
    for (const sep of seps) {
      const parts = sep === undefined ? [base] : base.split(sep);
      out.push(parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec));
      if (out.length >= MAX_ARR_CANDIDATES) return out;
    }
  }
  return out;
}

function applyArrProtoMetaTag(method, baseArrays, fwdRecs, out) {
  for (const ba of baseArrays) {
    if (method === 'reverse' || method === 'toReversed') out.push(ba.toReversed());
    else if (method === 'flat') out.push(evalArrayFlatTransform(ba));
    else if (method === 'slice' && fwdRecs) {
      const s = fwdRecs[0] && fwdRecs[0].numVals.size > 0 ? Array.from(fwdRecs[0].numVals)[0] : 0;
      const e = fwdRecs[1] && fwdRecs[1].numVals.size > 0 ? Array.from(fwdRecs[1].numVals)[0] : undefined;
      out.push(ba.slice(s, e));
    }
  }
}

function evalArrayMetaCallCandidates(cc, props, safeArgs, state, depth, out) {
  if (!props.includes('call') && !props.includes('apply')) return;
  const thisArgNode = safeArgs[0];
  const fwdRecs = props.includes('apply')
    ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
    : expandCallArgRecs(safeArgs.slice(1), state, depth + 1);
  for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
    if (tag === 'StrProto.split') {
      const bases = evalStaticStringCandidates(thisArgNode, state, depth + 1);
      const seps = fwdRecs && fwdRecs[0] ? recToCoercibleStrings(fwdRecs[0]) : [undefined];
      out.push(...evalStringSplitToArrays(bases, seps));
    } else if (tag.startsWith('ArrProto.')) {
      applyArrProtoMetaTag(tag.slice(9), evalStaticArrayCandidates(thisArgNode, state, depth + 1), fwdRecs, out);
    }
  }
}

function evalArrayMemberCallCand(cc, safeArgs, state, depth, out) {
  const props = extractMemberPropertyCandidates(cc, state);
  if (props.includes('split')) {
    const bases = evalStaticStringCandidates(cc.object, state, depth + 1);
    if (bases.length > 0) {
      const seps = safeArgs[0] ? evalStaticStringCandidates(safeArgs[0], state, depth + 1) : [undefined];
      out.push(...evalStringSplitToArrays(bases, seps));
    }
  }
  if (props.includes('call') || props.includes('apply')) {
    evalArrayMetaCallCandidates(cc, props, safeArgs, state, depth, out);
  }
  if (props.some((p) => DIRECT_ARR_TRANSFORM_METHODS.has(p))) {
    for (const baseItems of evalStaticArrayCandidates(cc.object, state, depth + 1)) {
      out.push(...evalArrayMethodTransformSingle(props, baseItems, safeArgs, state, depth));
    }
  }
}

function evalArrayCallCandidates(callNode, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const out = [];
  if (
    safeArgs.length > 0 &&
    isPotentialJsonParseCallee(callNode.callee, state) &&
    resolveAstSpecialFnTags(callNode.callee, state, depth + 1).includes('JSON.parse')
  ) {
    const parsed = evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1));
    if (parsed.arrItems.length > 0) out.push(parsed.arrItems);
  }
  for (const cc of expandAstCandidates(callNode.callee)) {
    if (cc.type === 'MemberExpression') evalArrayMemberCallCand(cc, safeArgs, state, depth, out);
  }
  return out.slice(0, MAX_ARR_CANDIDATES);
}

function evalSpreadIterableItemRecs(argNode, state, depth) {
  const arr = evalStaticArrayItemRecs(argNode, state, depth + 1);
  if (arr) return arr;
  const strs = evalStaticStringCandidates(argNode, state, depth + 1);
  return strs.length > 0 ? Array.from(strs[0].slice(0, MAX_ARR_ITEMS), makeStringRec) : [];
}

function evalArrayExprElements(arrNode, state, depth) {
  const out = [];
  for (let j = 0; j < arrNode.elements.length && out.length < MAX_ARR_ITEMS; j += 1) {
    const el = arrNode.elements[j];
    if (!el) out.push(createEmptyRec());
    else if (el.type === 'SpreadElement') {
      const spread = evalSpreadIterableItemRecs(el.argument, state, depth);
      for (let s = 0; s < spread.length && out.length < MAX_ARR_ITEMS; s += 1) out.push(spread[s]);
    } else {
      out.push(extractAstRhsRec(el, state, depth + 1));
    }
  }
  return out;
}

function collectSingleArrayCand(c, state, depth, out) {
  if (c.type === 'ArrayExpression' && Array.isArray(c.elements)) {
    out.push(evalArrayExprElements(c, state, depth));
  } else if (c.type === 'Identifier') {
    const rec = getBindingRec(state, c.name);
    if (rec && rec.arrItems.length > 0) out.push(rec.arrItems);
  } else if (c.type === 'MemberExpression') {
    const subRec = evalMemberAccessRec(c, state, depth + 1);
    if (subRec && subRec.arrItems.length > 0) out.push(subRec.arrItems);
  } else if (c.type === 'CallExpression') {
    out.push(...evalArrayCallCandidates(c, state, depth));
  }
}

function evalStaticArrayCandidates(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  const out = [];
  for (const c of expandAstCandidates(node)) {
    collectSingleArrayCand(c, state, depth, out);
    if (out.length >= MAX_ARR_CANDIDATES) break;
  }
  return out.slice(0, MAX_ARR_CANDIDATES);
}

function mergeArrayCandidatesToRecs(arrays) {
  if (!arrays || arrays.length === 0) return null;
  if (arrays.length === 1) return arrays[0];
  let maxLen = 0;
  for (const arr of arrays) maxLen = Math.max(maxLen, arr.length);
  const merged = [];
  for (let i = 0; i < maxLen && i < MAX_ARR_ITEMS; i += 1) {
    const slot = createEmptyRec();
    for (const arr of arrays) {
      if (i < arr.length) mergeRecInto(slot, arr[i], 0);
    }
    merged.push(slot);
  }
  return merged;
}

function evalStaticArrayItemRecs(node, state, depth = 0) {
  return mergeArrayCandidatesToRecs(evalStaticArrayCandidates(node, state, depth));
}

function mergeArrayAtIndices(arr, idxs, out) {
  for (const idx of idxs) {
    if (!Number.isInteger(idx)) continue;
    const norm = idx < 0 ? arr.length + idx : idx;
    if (norm >= 0 && norm < arr.length) mergeRecInto(out, arr[norm], 0);
  }
}

function evalArrayElementSelectRec(prop, baseArrays, argRecs) {
  const out = createEmptyRec();
  const idxs = prop === 'at' && argRecs[0] && argRecs[0].numVals.size > 0 ? Array.from(argRecs[0].numVals) : [0];
  for (const arr of baseArrays) {
    if (arr.length === 0) continue;
    if (prop === 'pop') mergeRecInto(out, arr[arr.length - 1], 0);
    else if (prop === 'shift') mergeRecInto(out, arr[0], 0);
    else if (prop === 'at') mergeArrayAtIndices(arr, idxs, out);
  }
  return out;
}

function evalArrayProtoStringMethod(prop, baseArrays, argRecs) {
  if (baseArrays.length === 0) return [];
  const out = [];
  if (prop === 'join' || prop === 'toString') {
    const seps = prop === 'join' && argRecs.length > 0 ? recToCoercibleStrings(argRecs[0]) : [','];
    for (const arr of baseArrays) {
      out.push(...joinStaticPartCandidateLists(arr.map(recToCoercibleStrings), seps.length > 0 ? seps : [',']));
    }
    return dedupeStrings(out);
  }
  if (prop === 'at' || prop === 'pop' || prop === 'shift') {
    return Array.from(evalArrayElementSelectRec(prop, baseArrays, argRecs).constVals);
  }
  return [];
}

function mergeObjPropKeyPreserving(merged, key, valRec) {
  if (!merged.has(key)) {
    if (merged.size < MAX_OBJ_KEYS || isDangerousDescriptorProp(key)) merged.set(key, cloneRec(valRec, 0));
  } else {
    mergeRecInto(merged.get(key), valRec, 0);
  }
}

function collectSingleObjectExprProp(p, merged, state, depth) {
  if (!p) return;
  if (p.type === 'SpreadElement') {
    const spreadMap = evalStaticObjPropMap(p.argument, state, depth + 1);
    if (spreadMap) {
      for (const [sk, sv] of spreadMap.entries()) mergeObjPropKeyPreserving(merged, sk, sv);
    }
    return;
  }
  if (p.type !== 'Property') return;
  const keys = extractPatternPropKeys(p, state);
  const underCap = merged.size < MAX_OBJ_KEYS;
  const keepKeys = underCap ? keys : keys.filter((k) => merged.has(k) || isDangerousDescriptorProp(k));
  if (keepKeys.length === 0) return;
  const valRec = underCap ? extractAstRhsRec(p.value, state, depth + 1) : createEmptyRec();
  for (const k of keepKeys) merged.set(k, cloneRec(valRec, 0));
}

function evalObjectFromEntriesCall(entriesArgRec, merged) {
  if (!entriesArgRec || entriesArgRec.arrItems.length === 0) return false;
  let found = false;
  for (const pairRec of entriesArgRec.arrItems) {
    if (pairRec.arrItems.length < 1) continue;
    const keyRec = pairRec.arrItems[0];
    const valRec = pairRec.arrItems[1] || createEmptyRec();
    for (const k of recToCoercibleStrings(keyRec)) {
      mergeObjPropKeyPreserving(merged, k, valRec);
      found = true;
    }
  }
  return found;
}

function mergeRecObjPropsIntoMap(srcRec, merged) {
  let found = false;
  for (const [k, v] of srcRec.objProps.entries()) {
    mergeObjPropKeyPreserving(merged, k, v);
    found = true;
  }
  return found;
}

function evalObjectMetaFromEntriesCall(callNode, safeArgs, merged, state, depth) {
  let found = false;
  for (const cc of expandAstCandidates(callNode.callee)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (!props.includes('call') && !props.includes('apply')) continue;
    if (!resolveAstSpecialFnTags(cc.object, state, depth + 1).includes('Object.fromEntries')) continue;
    const fwdRecs = props.includes('apply')
      ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
      : expandCallArgRecsBestEffort(safeArgs.slice(1), state, depth + 1);
    if (fwdRecs && evalObjectFromEntriesCall(fwdRecs[0], merged)) found = true;
  }
  return found;
}

function evalObjectCallPropMap(callNode, merged, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const tags = resolveAstSpecialFnTags(callNode.callee, state, depth + 1);
  const bcs = resolveAstBoundCalls(callNode.callee, state, depth + 1);
  const hasTag = (t) => tags.includes(t) || bcs.some((bc) => bc.tag === t);
  let found = false;
  if (hasTag('Object.fromEntries')) {
    const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
    const boundEntries = bcs.find((bc) => bc.tag === 'Object.fromEntries');
    const entriesRec = argRecs[0] || (boundEntries ? boundEntries.args[0] : null);
    if (evalObjectFromEntriesCall(entriesRec, merged)) found = true;
  }
  if (hasTag('Object.assign')) {
    for (const aRec of expandCallArgRecsBestEffort(safeArgs, state, depth + 1)) {
      if (mergeRecObjPropsIntoMap(aRec, merged)) found = true;
    }
  }
  if (hasTag('JSON.parse')) {
    if (mergeRecObjPropsIntoMap(evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1)), merged)) found = true;
  }
  return evalObjectMetaFromEntriesCall(callNode, safeArgs, merged, state, depth) || found;
}

function collectObjPropMapCandidate(c, merged, state, depth) {
  if (c.type === 'ObjectExpression' && Array.isArray(c.properties)) {
    for (const p of c.properties) collectSingleObjectExprProp(p, merged, state, depth);
    return true;
  }
  if (c.type === 'Identifier') {
    const rec = getBindingRec(state, c.name);
    return Boolean(rec && rec.objProps.size > 0 && mergeRecObjPropsIntoMap(rec, merged));
  }
  if (c.type === 'MemberExpression') {
    const subRec = evalMemberAccessRec(c, state, depth + 1);
    return Boolean(subRec && subRec.objProps.size > 0 && mergeRecObjPropsIntoMap(subRec, merged));
  }
  return c.type === 'CallExpression' && evalObjectCallPropMap(c, merged, state, depth);
}

function evalStaticObjPropMap(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  const merged = new Map();
  let foundAny = false;
  for (const c of expandAstCandidates(node)) {
    if (collectObjPropMapCandidate(c, merged, state, depth)) foundAny = true;
  }
  return foundAny ? merged : null;
}

function collectNumericIndexCandidates(propNode, state, depth) {
  const nums = evalStaticNumberCandidates(propNode, state, depth + 1);
  for (const s of evalStaticStringCandidates(propNode, state, depth + 1)) {
    if (/^\d+$/.test(s)) nums.push(Number.parseInt(s, 10));
  }
  return dedupeNumbers(nums, MAX_CONST_CANDIDATES);
}

function mergeComputedIndexIntoRec(obj, idxs, state, depth, out) {
  for (const arr of evalStaticArrayCandidates(obj, state, depth + 1)) {
    for (const idx of idxs) {
      if (Number.isInteger(idx) && idx >= 0 && idx < arr.length) mergeRecInto(out, arr[idx], 0);
    }
  }
  for (const str of evalStaticStringCandidates(obj, state, depth + 1)) {
    for (const idx of idxs) {
      if (Number.isInteger(idx) && idx >= 0 && idx < str.length) out.constVals.add(str[idx]);
    }
  }
}

function evalMemberAccessRec(memberNode, state, depth = 0) {
  if (!memberNode || memberNode.type !== 'MemberExpression' || depth > 12) return null;
  const obj = memberNode.object;
  if (!memberNode.computed && obj.type === 'Identifier' && memberNode.property && memberNode.property.type === 'Identifier') {
    const parentRec = getBindingRec(state, obj.name);
    return parentRec && parentRec.objProps.size > 0 ? parentRec.objProps.get(memberNode.property.name) || null : null;
  }
  const out = createEmptyRec();
  const parentObj = evalStaticObjPropMap(obj, state, depth + 1);
  if (parentObj) {
    for (const prop of extractMemberPropertyCandidates(memberNode, state)) {
      const sub = parentObj.get(prop);
      if (sub) mergeRecInto(out, sub, 0);
    }
  }
  if (memberNode.computed) {
    const idxs = collectNumericIndexCandidates(memberNode.property, state, depth);
    if (idxs.length > 0) mergeComputedIndexIntoRec(obj, idxs, state, depth, out);
  }
  return isRecEmpty(out) ? null : out;
}

function evalAstTemplateQuasis(quasi, state, depth, useRaw = false) {
  if (!quasi || !Array.isArray(quasi.quasis)) return [];
  let acc = [''];
  for (let i = 0; i < quasi.quasis.length; i += 1) {
    const qVal = quasi.quasis[i].value || {};
    acc = combineCandidateLists(acc, [useRaw ? String(qVal.raw || '') : String(qVal.cooked || '')]);
    if (Array.isArray(quasi.expressions) && i < quasi.expressions.length) {
      const parts = evalCoercibleStringCandidates(quasi.expressions[i], state, depth + 1, { includeNumbers: true });
      if (parts.length === 0) return [];
      acc = combineCandidateLists(acc, parts);
    }
  }
  return acc;
}

function joinStaticPartCandidateLists(partLists, seps) {
  if (!Array.isArray(seps) || seps.length === 0) return [];
  const out = [];
  for (const sep of seps) {
    let sepAcc = [''];
    let ok = true;
    for (let i = 0; i < partLists.length; i += 1) {
      if (!Array.isArray(partLists[i]) || partLists[i].length === 0) {
        ok = false;
        break;
      }
      if (i > 0) sepAcc = combineCandidateLists(sepAcc, [sep]);
      sepAcc = combineCandidateLists(sepAcc, partLists[i]);
    }
    if (ok) out.push(...sepAcc);
  }
  return dedupeStrings(out);
}

function evalDecoderStringTag(tag, argRecs) {
  if (argRecs.length === 0) return [];
  const inputs = recToCoercibleStrings(argRecs[0]);
  if (tag === 'Global.atob') return dedupeStrings(inputs.map(decodeBase64Latin1).filter((v) => v !== null));
  if (tag === 'Global.decodeURIComponent') return dedupeStrings(inputs.map((s) => safeDecodeUri(s, true)).filter((v) => v !== null));
  if (tag === 'Global.decodeURI') return dedupeStrings(inputs.map((s) => safeDecodeUri(s, false)).filter((v) => v !== null));
  if (tag === 'Global.unescape') return dedupeStrings(inputs.map(decodeLegacyUnescape).filter((v) => v !== null));
  return [];
}

function evalReflectApplyStringCall(argRecs, depth) {
  if (argRecs.length < 3) return [];
  const out = [];
  const fwdRecs = argRecs[2].arrItems;
  for (const innerTag of argRecs[0].specialTags) {
    out.push(...evalTaggedStringCall(innerTag, fwdRecs, argRecs[1], depth + 1));
  }
  for (const bc of argRecs[0].boundCalls) {
    out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(fwdRecs), bc.thisArg || argRecs[1], depth + 1));
  }
  return dedupeStrings(out);
}

function evalTaggedStringCall(tag, argRecs, thisArgRec = null, depth = 0) {
  if (depth > 4) return [];
  if (tag === 'String.fromCharCode') return foldCharCodesFromRecs(argRecs, true);
  if (tag === 'String.fromCodePoint') return foldCharCodesFromRecs(argRecs, false);
  if (tag === 'String.raw') return foldStringRawCall(argRecs);
  if (tag.startsWith('Global.')) return evalDecoderStringTag(tag, argRecs);
  if (tag === 'JSON.parse') return Array.from(evalJsonParseRec(argRecs).constVals);
  if (tag === 'Reflect.apply') return evalReflectApplyStringCall(argRecs, depth);
  if (tag.startsWith('StrProto.') && thisArgRec) {
    return evalStringPrototypeMethodFromRecs(tag.slice(9), recToCoercibleStrings(thisArgRec), argRecs);
  }
  if (tag.startsWith('ArrProto.') && thisArgRec && thisArgRec.arrItems.length > 0) {
    return evalArrayProtoStringMethod(tag.slice(9), [thisArgRec.arrItems], argRecs);
  }
  return [];
}

function evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out) {
  if (!props.includes('call') && !props.includes('apply')) return;
  const thisArgRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, depth + 1) : null;
  const fwdRecs = props.includes('apply')
    ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
    : expandCallArgRecs(safeArgs.slice(1), state, depth + 1);
  if (!fwdRecs) return;
  for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
    out.push(...evalTaggedStringCall(tag, fwdRecs, thisArgRec));
  }
  for (const bc of resolveAstBoundCalls(cc.object, state, depth + 1)) {
    out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(fwdRecs), bc.thisArg || thisArgRec));
  }
}

function evalMemberStringCall(cc, safeArgs, state, depth, out) {
  const props = extractMemberPropertyCandidates(cc, state);
  const hasMeta = props.includes('call') || props.includes('apply');
  const hasArrStr = props.some((p) => DIRECT_ARR_STR_METHODS.has(p));
  const hasStrProto = props.some((p) => STR_PROTO_METHODS.has(p));
  if (!hasMeta && !hasArrStr && !hasStrProto) return;
  if (hasMeta) evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out);
  let argRecs = null;
  if (hasArrStr) {
    const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
    if (baseArrays.length > 0) {
      argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
      for (const prop of props) out.push(...evalArrayProtoStringMethod(prop, baseArrays, argRecs));
    }
  }
  if (hasStrProto) {
    const baseStrings = evalStaticStringCandidates(cc.object, state, depth + 1);
    if (baseStrings.length > 0) {
      argRecs = argRecs || expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
      for (const prop of props) out.push(...evalStringPrototypeMethodFromRecs(prop, baseStrings, argRecs));
    }
  }
}

function evalAstStringCallCandidates(node, state, depth) {
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const out = [];
  if (isStringCtorNode(node.callee, state)) {
    if (safeArgs.length === 0) out.push('');
    else out.push(...evalCoercibleStringCandidates(safeArgs[0], state, depth + 1, { includeNumbers: true }));
  }
  const directTags = resolveAstSpecialFnTags(node.callee, state, depth + 1);
  const boundCalls = resolveAstBoundCalls(node.callee, state, depth + 1);
  if (directTags.length > 0 || boundCalls.length > 0) {
    const argRecs = expandCallArgRecs(safeArgs, state, depth + 1);
    if (argRecs) {
      for (const tag of directTags) out.push(...evalTaggedStringCall(tag, argRecs));
      for (const bc of boundCalls) out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(argRecs), bc.thisArg));
    }
  }
  for (const cc of expandAstCandidates(node.callee)) {
    if (cc.type === 'MemberExpression') evalMemberStringCall(cc, safeArgs, state, depth, out);
  }
  return dedupeStrings(out);
}

function evalBinaryAddStrings(binNode, state, depth) {
  const lStr = evalStaticStringCandidates(binNode.left, state, depth + 1);
  const rStr = evalStaticStringCandidates(binNode.right, state, depth + 1);
  const lArr = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(binNode.left, state, depth + 1), []);
  const rArr = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(binNode.right, state, depth + 1), []);
  if (lStr.length === 0 && rStr.length === 0 && lArr.length === 0 && rArr.length === 0) return [];
  const lNum = evalStaticNumberCandidates(binNode.left, state, depth + 1).map(String);
  const rNum = evalStaticNumberCandidates(binNode.right, state, depth + 1).map(String);
  return combineCandidateLists(dedupeStrings([...lStr, ...lArr, ...lNum]), dedupeStrings([...rStr, ...rArr, ...rNum]));
}

function evalCoercibleStringCandidates(node, state, depth, { includeNumbers = false } = {}) {
  const out = evalStaticStringCandidates(node, state, depth);
  const arrStrs = evalArrayProtoStringMethod('toString', evalStaticArrayCandidates(node, state, depth), []);
  out.push(...arrStrs);
  if (includeNumbers) {
    for (const n of evalStaticNumberCandidates(node, state, depth)) out.push(String(n));
  }
  return dedupeStrings(out);
}

function evalSingleStringCandidate(c, state, depth, out) {
  if (c.type === 'Literal' && typeof c.value === 'string') out.push(c.value);
  else if (c.type === 'Identifier') {
    const rec = getBindingRec(state, c.name);
    if (rec) out.push(...rec.constVals);
  } else if (c.type === 'TemplateLiteral') out.push(...evalAstTemplateQuasis(c, state, depth + 1, false));
  else if (c.type === 'TaggedTemplateExpression' && resolveAstSpecialFnTags(c.tag, state, depth + 1).includes('String.raw')) {
    out.push(...evalAstTemplateQuasis(c.quasi, state, depth + 1, true));
  } else if (c.type === 'BinaryExpression' && c.operator === '+') {
    out.push(...evalBinaryAddStrings(c, state, depth));
  } else if (c.type === 'CallExpression') out.push(...evalAstStringCallCandidates(c, state, depth + 1));
  else if (c.type === 'MemberExpression') {
    const subRec = evalMemberAccessRec(c, state, depth + 1);
    if (subRec) out.push(...subRec.constVals);
  }
}

function evalStaticStringCandidates(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  if (node.type === 'AssignmentExpression' && node.operator === '+=' && node.left && node.left.type === 'Identifier') {
    const rec = getBindingRec(state, node.left.name);
    return combineCandidateLists(rec ? Array.from(rec.constVals) : [], evalCoercibleStringCandidates(node.right, state, depth + 1, { includeNumbers: true }));
  }
  const out = [];
  for (const c of expandAstCandidates(node)) evalSingleStringCandidate(c, state, depth, out);
  return dedupeStrings(out);
}

function extractMemberPropertyCandidates(node, state = null) {
  if (!node || node.type !== 'MemberExpression') return [];
  if (!node.computed && node.property && node.property.type === 'Identifier') return [node.property.name];
  return node.computed ? evalCoercibleStringCandidates(node.property, state, 0) : [];
}

function extractPatternPropKeys(prop, state = null) {
  if (!prop || prop.type !== 'Property') return [];
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') return [prop.key.name];
  return prop.key ? evalCoercibleStringCandidates(prop.key, state, 0) : [];
}

function populateRecObjectFlags(rec, rhsNode, state) {
  for (const f of collectObjectFlags(rhsNode, state)) rec.flags.add(f);
}

function collectBoundUserFnCalls(rhsNode, state, depth, out) {
  if (rhsNode.type !== 'CallExpression') return;
  const rawArgs = Array.isArray(rhsNode.arguments) ? rhsNode.arguments : [];
  for (const cc of expandAstCandidates(rhsNode.callee)) {
    if (cc.type !== 'MemberExpression' || !extractMemberPropertyCandidates(cc, state).includes('bind')) continue;
    const baseRec = extractAstRhsRec(cc.object, state, depth + 1);
    if (baseRec.fnNodes.length === 0 && baseRec.boundFnNodes.length === 0) continue;
    const bindArgRecs = expandCallArgRecsBestEffort(rawArgs.slice(1), state, depth + 1);
    for (const fnNode of baseRec.fnNodes) out.push({ fnNode, args: bindArgRecs });
    for (const bf of baseRec.boundFnNodes) out.push({ fnNode: bf.fnNode, args: bf.args.concat(bindArgRecs) });
  }
}

function isPotentialJsonParseCallee(callee, state) {
  if (!callee) return false;
  if (callee.type === 'Identifier') {
    const r = getBindingRec(state, callee.name);
    return Boolean(r && r.specialTags.has('JSON.parse'));
  }
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property && callee.property.type === 'Identifier') {
    return callee.property.name === 'parse';
  }
  return true;
}

function populateCallResultRec(rec, callNode, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  if (
    safeArgs.length > 0 &&
    isPotentialJsonParseCallee(callNode.callee, state) &&
    resolveAstSpecialFnTags(callNode.callee, state, depth + 1).includes('JSON.parse')
  ) {
    mergeRecInto(rec, evalJsonParseRec(expandCallArgRecsBestEffort(safeArgs, state, depth + 1)), 0);
  }
  for (const cc of expandAstCandidates(callNode.callee)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (props.some((p) => p === 'at' || p === 'pop' || p === 'shift')) {
      const baseArrays = evalStaticArrayCandidates(cc.object, state, depth + 1);
      const argRecs = expandCallArgRecsBestEffort(safeArgs, state, depth + 1);
      for (const prop of props) {
        if (prop === 'at' || prop === 'pop' || prop === 'shift') {
          mergeRecInto(rec, evalArrayElementSelectRec(prop, baseArrays, argRecs), 0);
        }
      }
    }
  }
  collectBoundUserFnCalls(callNode, state, depth, rec.boundFnNodes);
}

function populateNewRegExpRec(rec, newNode, state, depth) {
  const cands = expandAstCandidates(newNode.callee);
  const isRegExp = cands.some(
    (c) =>
      (c.type === 'Identifier' && c.name === 'RegExp') ||
      (c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('RegExp'))
  );
  if (!isRegExp) return;
  const safeArgs = Array.isArray(newNode.arguments) ? newNode.arguments : [];
  if (safeArgs.length === 0) return;
  const pats = evalStaticStringCandidates(safeArgs[0], state, depth + 1);
  const flagsList = safeArgs[1] ? evalStaticStringCandidates(safeArgs[1], state, depth + 1) : [''];
  for (const pattern of pats) {
    for (const flags of flagsList.length > 0 ? flagsList : ['']) {
      if (rec.regexVals.length < MAX_REGEX_VALS) rec.regexVals.push({ pattern, flags });
    }
  }
}

function populateComplexCandidate(rec, c, state, depth) {
  if (c.type === 'Literal' && c.regex && rec.regexVals.length < MAX_REGEX_VALS) {
    rec.regexVals.push({ pattern: c.regex.pattern, flags: c.regex.flags });
  } else if (c.type === 'NewExpression') {
    populateNewRegExpRec(rec, c, state, depth);
  } else if (AST_FUNCTION_TYPES.has(c.type) && rec.fnNodes.length < MAX_FN_NODES) {
    rec.fnNodes.push(c);
  } else if (c.type === 'Identifier') {
    const r = getBindingRec(state, c.name);
    if (r) {
      mergeRegexVals(rec.regexVals, r.regexVals);
      mergeFnNodes(rec.fnNodes, r.fnNodes);
      mergeBoundFnNodes(rec.boundFnNodes, r.boundFnNodes, 0);
    }
  } else if (c.type === 'MemberExpression') {
    const subRec = evalMemberAccessRec(c, state, depth + 1);
    if (subRec) mergeRecInto(rec, subRec, 0);
  } else if (c.type === 'CallExpression') {
    populateCallResultRec(rec, c, state, depth);
  }
}

function populateComplexRecFields(rec, rhsNode, state, depth) {
  populateRecObjectFlags(rec, rhsNode, state);
  for (const t of resolveAstSpecialFnTags(rhsNode, state, depth + 1)) rec.specialTags.add(t);
  for (const bc of resolveAstBoundCalls(rhsNode, state, depth + 1)) {
    if (rec.boundCalls.length < MAX_BOUND_CALLS) rec.boundCalls.push(bc);
  }
  for (const c of expandAstCandidates(rhsNode)) populateComplexCandidate(rec, c, state, depth);
  const objMap = evalStaticObjPropMap(rhsNode, state, depth + 1);
  if (objMap) {
    for (const [k, v] of objMap.entries()) mergeObjPropKeyPreserving(rec.objProps, k, v);
  }
  const arrItems = evalStaticArrayItemRecs(rhsNode, state, depth + 1);
  if (arrItems) rec.arrItems.push(...arrItems.slice(0, MAX_ARR_ITEMS));
}

function extractAstRhsRec(rhsNode, state, depth = 0) {
  if (!rhsNode || depth > 8) return createEmptyRec();
  if (rhsNode.type === 'Literal') {
    const rec = createEmptyRec();
    if (typeof rhsNode.value === 'string' && rhsNode.value.length <= MAX_FOLD_STRING_LEN) rec.constVals.add(rhsNode.value);
    else if (typeof rhsNode.value === 'number' && Number.isFinite(rhsNode.value)) rec.numVals.add(rhsNode.value);
    else if (rhsNode.regex) rec.regexVals.push({ pattern: rhsNode.regex.pattern, flags: rhsNode.regex.flags });
    return rec;
  }
  if (rhsNode.type === 'Identifier') return getBindingRec(state, rhsNode.name) || createEmptyRec();
  if (rhsNode.type === 'FunctionExpression' || rhsNode.type === 'ArrowFunctionExpression') {
    const rec = createEmptyRec();
    rec.fnNodes.push(rhsNode);
    return rec;
  }
  if (rhsNode.type === 'ClassExpression' || rhsNode.type === 'ThisExpression') return createEmptyRec();
  const rec = createEmptyRec();
  for (const s of evalStaticStringCandidates(rhsNode, state, depth + 1)) rec.constVals.add(s);
  for (const n of evalStaticNumberCandidates(rhsNode, state, depth + 1)) rec.numVals.add(n);
  populateComplexRecFields(rec, rhsNode, state, depth);
  return rec;
}

// ============================================================================
// 4. Pattern Destructuring, Member/Container Mutations & Scope Helpers
// ============================================================================

function collectPatternChildNodes(pattern) {
  if (pattern.type === 'AssignmentPattern') return [pattern.left];
  if (pattern.type === 'RestElement') return [pattern.argument];
  if (pattern.type === 'ObjectPattern') {
    return (pattern.properties || []).filter(Boolean).map((p) => (p.type === 'Property' ? p.value : p));
  }
  return pattern.type === 'ArrayPattern' ? pattern.elements || [] : [];
}

function collectPatternBindingNames(pattern, out = [], depth = 0) {
  if (!pattern || typeof pattern !== 'object' || depth > 16) return out;
  if (pattern.type === 'Identifier') {
    out.push(pattern.name);
    return out;
  }
  for (const child of collectPatternChildNodes(pattern)) collectPatternBindingNames(child, out, depth + 1);
  return out;
}

function populateGlobalDestructKey(key, out) {
  if (key === 'Reflect') out.flags.add('Reflect');
  else if (key === 'String') out.flags.add('String');
  else if (key === 'Array') out.flags.add('Array');
  else if (key === 'Object') out.flags.add('Object');
  else if (key === 'JSON') out.flags.add('JSON');
  else if (DOCUMENT_CTOR_NAMES.has(key)) out.flags.add('DocumentCtor');
  else if (key === 'document') out.flags.add('Document');
  else if (GLOBAL_DECODER_NAMES.has(key)) out.specialTags.add(`Global.${key}`);
  else if (TIMER_CALL_NAMES.has(key)) out.specialTags.add(`Timer.${key}`);
  else if (FORBIDDEN_CALL_NAMES.has(key) || FORBIDDEN_WORKER_NAMES.has(key)) out.specialTags.add(`Global.${key}`);
}

function populateProtoDestructKey(key, flags, out) {
  if (flags.has('DocumentCtor') && key === 'prototype') out.flags.add('Document');
  if (flags.has('String') && key === 'prototype') out.flags.add('StringProto');
  if (flags.has('Array') && key === 'prototype') out.flags.add('ArrayProto');
  if (flags.has('StringProto') && STR_PROTO_METHODS.has(key)) out.specialTags.add(`StrProto.${key}`);
  if (flags.has('ArrayProto') && ARR_PROTO_METHODS.has(key)) out.specialTags.add(`ArrProto.${key}`);
}

function populateNamespaceDestructKey(key, flags, out) {
  if (flags.has('Global')) populateGlobalDestructKey(key, out);
  if (flags.has('String') && STRING_SPECIAL_METHODS.has(key)) out.specialTags.add(`String.${key}`);
  if (flags.has('Reflect') && REFLECT_DANGEROUS_METHODS.has(key)) out.specialTags.add(`Reflect.${key}`);
  if (flags.has('Object') && OBJECT_SPECIAL_METHODS.has(key)) out.specialTags.add(`Object.${key}`);
  if (flags.has('JSON') && key === 'parse') out.specialTags.add('JSON.parse');
  if (flags.has('Document') && FORBIDDEN_DOC_METHODS.has(key)) out.specialTags.add(`Document.${key}`);
  if (flags.has('Document') && DOM_CALL_METHODS.has(key)) out.specialTags.add(`DOM.${key}`);
  populateProtoDestructKey(key, flags, out);
}

function buildSpecialDestructRec(keys, rhsRec) {
  const out = createEmptyRec();
  if (!rhsRec) return out;
  for (const k of keys) {
    populateNamespaceDestructKey(k, rhsRec.flags, out);
    const propRec = rhsRec.objProps.get(k);
    if (propRec) mergeRecInto(out, propRec, 0);
  }
  return out;
}

function applyArrayPatternFromRec(lhs, safeRec, state, emitFn, depth) {
  for (let i = 0; i < lhs.elements.length; i += 1) {
    const el = lhs.elements[i];
    if (!el) continue;
    if (el.type === 'RestElement') {
      const restRec = createEmptyRec();
      restRec.arrItems = safeRec.arrItems.slice(i, MAX_ARR_ITEMS).map((item) => cloneRec(item));
      applyPatternFromRec(el.argument, restRec, state, emitFn, depth + 1);
    } else {
      applyPatternFromRec(el, i < safeRec.arrItems.length ? safeRec.arrItems[i] : createEmptyRec(), state, emitFn, depth + 1);
    }
  }
}

function applyObjectPatternFromRec(lhs, safeRec, state, emitFn, depth) {
  const usedKeys = new Set();
  for (const lp of lhs.properties) {
    if (!lp) continue;
    if (lp.type === 'RestElement') {
      const restRec = createEmptyRec();
      for (const [k, v] of safeRec.objProps.entries()) {
        if (!usedKeys.has(k)) restRec.objProps.set(k, cloneRec(v));
      }
      applyPatternFromRec(lp.argument, restRec, state, emitFn, depth + 1);
      continue;
    }
    const lKeys = extractPatternPropKeys(lp, state);
    for (const k of lKeys) usedKeys.add(k);
    applyPatternFromRec(lp.value, buildSpecialDestructRec(lKeys, safeRec), state, emitFn, depth + 1);
  }
}

function applyPatternFromRec(lhs, rec, state, emitFn, depth = 0) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  const safeRec = rec || createEmptyRec();
  if (lhs.type === 'Identifier') {
    emitFn(lhs.name, safeRec, false);
  } else if (lhs.type === 'AssignmentPattern') {
    applyPatternFromRec(lhs.left, safeRec, state, emitFn, depth + 1);
    if (lhs.right) {
      applyPatternFromRec(lhs.left, extractAstRhsRec(lhs.right, state, depth + 1), state, (n, r) => emitFn(n, r, true), depth + 1);
    }
  } else if (lhs.type === 'ArrayPattern' && Array.isArray(lhs.elements)) {
    applyArrayPatternFromRec(lhs, safeRec, state, emitFn, depth);
  } else if (lhs.type === 'ObjectPattern' && Array.isArray(lhs.properties)) {
    applyObjectPatternFromRec(lhs, safeRec, state, emitFn, depth);
  }
}

function buildMemberPlusAssignRec(prevPropRec, rhsRec) {
  const combined = createEmptyRec();
  for (const s of combineCandidateLists(Array.from(prevPropRec.constVals), recToCoercibleStrings(rhsRec))) {
    combined.constVals.add(s);
  }
  return combined;
}

function applyMemberIndexWrite(targetRec, propNode, rhsRec, state) {
  let mutated = false;
  for (const idx of collectNumericIndexCandidates(propNode, state, 1)) {
    if (!Number.isInteger(idx) || idx < 0 || idx >= MAX_ARR_ITEMS) continue;
    while (targetRec.arrItems.length <= idx) targetRec.arrItems.push(createEmptyRec());
    mergeRecInto(targetRec.arrItems[idx], rhsRec, 0);
    mutated = true;
  }
  return mutated;
}

function applyMemberWriteToRec(targetRec, memberNode, rhsRec, state, operator) {
  let mutated = false;
  for (const prop of extractMemberPropertyCandidates(memberNode, state)) {
    const valToSet =
      operator === '+=' && targetRec.objProps.has(prop)
        ? buildMemberPlusAssignRec(targetRec.objProps.get(prop), rhsRec)
        : rhsRec;
    mergeObjPropKeyPreserving(targetRec.objProps, prop, valToSet);
    mutated = true;
  }
  if (memberNode.computed && applyMemberIndexWrite(targetRec, memberNode.property, rhsRec, state)) {
    mutated = true;
  }
  return mutated;
}

function applyNestedMemberAssignment(lhs, rhsRec, state, emitFn, operator) {
  const rootName = lhs.object.object.name;
  const prevRoot = getBindingRec(state, rootName);
  const nextRoot = prevRoot ? cloneRec(prevRoot) : createEmptyRec();
  let mutated = false;
  for (const mp of extractMemberPropertyCandidates(lhs.object, state)) {
    const midRec = nextRoot.objProps.has(mp) ? cloneRec(nextRoot.objProps.get(mp)) : createEmptyRec();
    if (applyMemberWriteToRec(midRec, lhs, rhsRec, state, operator)) {
      mergeObjPropKeyPreserving(nextRoot.objProps, mp, midRec);
      mutated = true;
    }
  }
  if (mutated) emitFn(rootName, nextRoot, true);
}

function applyMemberAssignment(lhs, rhsNode, state, emitFn, operator, depth) {
  if (!lhs || lhs.type !== 'MemberExpression' || depth > 4 || !lhs.object) return;
  const rhsRec = extractAstRhsRec(rhsNode, state, depth + 1);
  if (lhs.object.type === 'Identifier') {
    const prev = getBindingRec(state, lhs.object.name);
    const nextRec = prev ? cloneRec(prev) : createEmptyRec();
    if (applyMemberWriteToRec(nextRec, lhs, rhsRec, state, operator)) emitFn(lhs.object.name, nextRec, true);
    return;
  }
  if (lhs.object.type === 'MemberExpression' && lhs.object.object && lhs.object.object.type === 'Identifier') {
    applyNestedMemberAssignment(lhs, rhsRec, state, emitFn, operator);
  }
}

function applyAstPatternBindings(lhs, rhsNode, state, emitFn, { operator = '=', depth = 0 } = {}) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  if (lhs.type === 'MemberExpression') {
    applyMemberAssignment(lhs, rhsNode, state, emitFn, operator, depth);
    return;
  }
  if (lhs.type !== 'Identifier') {
    applyPatternFromRec(lhs, extractAstRhsRec(rhsNode, state, depth + 1), state, emitFn, depth);
    return;
  }
  if (operator === '+=') {
    const prevRec = getBindingRec(state, lhs.name);
    const nextRec = createEmptyRec();
    const combined = combineCandidateLists(
      prevRec ? Array.from(prevRec.constVals) : [],
      rhsNode ? evalCoercibleStringCandidates(rhsNode, state, 0, { includeNumbers: true }) : []
    );
    for (const s of combined) nextRec.constVals.add(s);
    emitFn(lhs.name, nextRec, false);
    return;
  }
  const forcePreserve = operator === '||=' || operator === '??=' || operator === '&&=';
  emitFn(lhs.name, extractAstRhsRec(rhsNode, state, depth + 1), forcePreserve);
}

function getInPlaceArrayMutation(callee, props, safeArgs, state) {
  if (callee.object.type !== 'Identifier') return null;
  if (!props.some((p) => IN_PLACE_ARR_MUTATION_METHODS.has(p))) return null;
  const targetName = callee.object.name;
  const prev = getBindingRec(state, targetName);
  const next = prev ? cloneRec(prev) : createEmptyRec();
  if (props.includes('reverse') && prev && prev.arrItems.length > 0) {
    next.arrItems = prev.arrItems.toReversed().map((r) => cloneRec(r));
    return { name: targetName, rec: next };
  }
  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, 1);
  if (props.includes('push') && argRecs.length > 0) {
    next.arrItems = next.arrItems.concat(argRecs.map((r) => cloneRec(r))).slice(0, MAX_ARR_ITEMS);
    return { name: targetName, rec: next };
  }
  if (props.includes('unshift') && argRecs.length > 0) {
    next.arrItems = argRecs.map((r) => cloneRec(r)).concat(next.arrItems).slice(0, MAX_ARR_ITEMS);
    return { name: targetName, rec: next };
  }
  if (props.includes('splice')) {
    next.arrItems = evalArraySpliceCopy(next.arrItems, argRecs);
    return { name: targetName, rec: next };
  }
  if (props.includes('fill') && argRecs.length > 0 && next.arrItems.length > 0) {
    for (let i = 0; i < next.arrItems.length; i += 1) mergeRecInto(next.arrItems[i], argRecs[0], 0);
    return { name: targetName, rec: next };
  }
  return null;
}

function getInPlaceObjectAssignMutation(callNode, safeArgs, state) {
  if (safeArgs.length < 2 || !safeArgs[0] || safeArgs[0].type !== 'Identifier') return null;
  const callee = callNode.callee;
  const maybeAssign =
    callee &&
    (callee.type !== 'MemberExpression' || callee.computed || (callee.property && callee.property.name === 'assign'));
  if (!maybeAssign || !resolveAstSpecialFnTags(callee, state).includes('Object.assign')) return null;
  const prev = getBindingRec(state, safeArgs[0].name);
  const next = prev ? cloneRec(prev) : createEmptyRec();
  let mutated = false;
  for (const srcRec of expandCallArgRecsBestEffort(safeArgs.slice(1), state, 1)) {
    if (mergeRecObjPropsIntoMap(srcRec, next.objProps)) mutated = true;
  }
  return mutated ? { name: safeArgs[0].name, rec: next } : null;
}

function getInPlaceContainerMutation(callNode, state) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  const objMut = getInPlaceObjectAssignMutation(callNode, safeArgs, state);
  if (objMut) return objMut;
  const callee = expandAstCandidates(callNode.callee)[0];
  if (!callee || callee.type !== 'MemberExpression') return null;
  return getInPlaceArrayMutation(callee, extractMemberPropertyCandidates(callee, state), safeArgs, state);
}

function extractForOfSourceRecs(rightNode, state) {
  const arrays = evalStaticArrayCandidates(rightNode, state);
  if (arrays.length > 0) {
    const out = [];
    for (const arr of arrays) {
      for (const item of arr) {
        out.push(item);
        if (out.length >= MAX_ARR_ITEMS) return out;
      }
    }
    return out;
  }
  const strs = evalStaticStringCandidates(rightNode, state);
  return strs.length > 0 ? Array.from(strs[0].slice(0, MAX_ARR_ITEMS), makeStringRec) : [];
}

function extractAstForIterSourceRecs(forNode, state) {
  if (!forNode || !forNode.right) return [];
  if (forNode.type === 'ForOfStatement') return extractForOfSourceRecs(forNode.right, state);
  if (forNode.type === 'ForInStatement') {
    const objMap = evalStaticObjPropMap(forNode.right, state);
    return objMap ? Array.from(objMap.keys(), makeStringRec) : [];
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

function createScopeFrame(kind = 'function') {
  return { kind, locals: new Set(), saved: new Map() };
}

function snapshotNameInFrame(frame, name, state) {
  if (!frame || typeof name !== 'string' || !name || frame.saved.has(name)) return;
  frame.saved.set(
    name,
    state.bindings.has(name) ? { had: true, rec: state.bindings.get(name) } : { had: false, rec: null }
  );
}

function declareLocalInFrame(frame, name, state, { clearNow = false } = {}) {
  if (!frame || typeof name !== 'string' || !name) return;
  snapshotNameInFrame(frame, name, state);
  frame.locals.add(name);
  if (clearNow) state.bindings.delete(name);
}

function restoreScopeFrame(frame, state) {
  if (!frame) return;
  for (const [name, snap] of frame.saved.entries()) {
    if (snap.had) state.bindings.set(name, snap.rec);
    else state.bindings.delete(name);
  }
}

function isVarBoundaryKind(kind) {
  return kind === 'function' || kind === 'static-block' || kind === 'program';
}

function findNearestVarFrame(scopeStack) {
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (isVarBoundaryKind(scopeStack[i].kind)) return scopeStack[i];
  }
  return null;
}

function resolveDeclTargetFrame(scopeStack, declKind) {
  if (!scopeStack || scopeStack.length === 0) return null;
  return declKind === 'var' ? findNearestVarFrame(scopeStack) : scopeStack[scopeStack.length - 1];
}

function shouldPreserveInScopeStack(scopeStack, name, isBranch, isLocalDecl) {
  if (isBranch) return true;
  if (isLocalDecl) return false;
  let fnIdx = -1;
  for (let i = scopeStack.length - 1; i >= 0; i -= 1) {
    if (scopeStack[i].kind === 'function' || scopeStack[i].kind === 'deferred') {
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
      if (!shadowed.has(name) && !isRecSubset(rec, state.bindings.get(name), 0)) {
        snapshotNameInFrame(fnFrame, name, state);
        applyBindingRec(name, rec, state, true);
      }
    }
    for (const declName of ancestor.declared) shadowed.add(declName);
    ancestor = ancestor.parent;
  }
}

// ============================================================================
// 5. Sink Checkers
// ============================================================================

function checkIndirectTargetName(target, violations, labelPrefix = 'indirect') {
  if (!target) return;
  if (FORBIDDEN_CALL_NAMES.has(target) || FORBIDDEN_WORKER_NAMES.has(target)) {
    violations.push(`Forbidden ${labelPrefix} dynamic code sink: ${target}`);
  }
  if (FORBIDDEN_DOC_METHODS.has(target)) {
    violations.push(`Forbidden ${labelPrefix} document.${target} sink`);
  }
}

function checkAstTimerArgRecs(methodName, argRecs, rawFirstArg, violations) {
  if (!TIMER_CALL_NAMES.has(methodName)) return;
  const hasStaticStr = Boolean(argRecs && argRecs[0] && argRecs[0].constVals.size > 0);
  if (hasStaticStr || (rawFirstArg && rawFirstArg.type === 'TemplateLiteral')) {
    violations.push(`Forbidden string timer sink: ${methodName}`);
  }
}

function checkCreateTagArgs(methodName, tagRec, violations) {
  if (!tagRec) return;
  for (const v of tagRec.constVals) {
    const norm = v.trim().toLowerCase();
    if (FORBIDDEN_CREATE_TAGS.has(norm)) violations.push(`Forbidden DOM element creation sink: ${methodName}(${norm})`);
  }
}

function checkSetAttrArgs(methodName, attrRec, violations) {
  if (!attrRec) return;
  for (const v of attrRec.constVals) {
    const lower = v.trim().toLowerCase();
    if (lower.startsWith('on') || lower === 'srcdoc') violations.push(`Forbidden attribute sink: ${methodName}(${lower})`);
  }
}

function checkCreateOrAttrArgs(methodName, argRecs, violations) {
  if (methodName === 'createElement' || methodName === 'createElementNS') {
    checkCreateTagArgs(methodName, methodName === 'createElementNS' ? argRecs[1] : argRecs[0], violations);
    return true;
  }
  if (methodName === 'setAttribute' || methodName === 'setAttributeNS') {
    checkSetAttrArgs(methodName, methodName === 'setAttributeNS' ? argRecs[1] : argRecs[0], violations);
    return true;
  }
  return false;
}

function isPlainSafeObjectExpr(cand, state) {
  if (!cand || cand.type !== 'ObjectExpression' || !Array.isArray(cand.properties)) return false;
  for (const p of cand.properties) {
    if (!p || p.type !== 'Property') return false;
    const keys = extractPatternPropKeys(p, state);
    if (keys.length === 0 || keys.some(isDangerousDescriptorProp)) return false;
  }
  return true;
}

function checkGetOwnPropertyDescriptorsArg(argRec, rawArg, violations, state) {
  const rawCands = rawArg ? expandAstCandidates(rawArg) : [];
  const isPlainSafe =
    rawCands.length > 0 &&
    rawCands.every((cand) => isPlainSafeObjectExpr(cand, state)) &&
    (!argRec || Array.from(argRec.objProps.keys()).every((k) => !isDangerousDescriptorProp(k)));
  if (!isPlainSafe) violations.push('Forbidden descriptor sink: getOwnPropertyDescriptors');
}

function checkObjectAssignSources(argRecs, violations) {
  for (let i = 1; i < argRecs.length; i += 1) {
    for (const k of argRecs[i].objProps.keys()) {
      if (isDangerousDescriptorProp(k)) violations.push(`Forbidden Object.assign sink: ${k}`);
    }
  }
}

function checkSinglePropDescriptorSink(methodName, keyIterable, violations) {
  for (const k of keyIterable) {
    if (isDangerousDescriptorProp(k)) violations.push(`Forbidden descriptor sink: ${methodName}(${k})`);
  }
}

function checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations, state) {
  if (DESCRIPTOR_CALL_NAMES.has(methodName) && argRecs.length >= 2) {
    checkSinglePropDescriptorSink(methodName, argRecs[1].constVals, violations);
  } else if ((methodName === 'defineProperties' || methodName === 'create') && argRecs.length >= 2) {
    checkSinglePropDescriptorSink(methodName, argRecs[1].objProps.keys(), violations);
  } else if (methodName === 'getOwnPropertyDescriptors') {
    checkGetOwnPropertyDescriptorsArg(argRecs[0], rawArgs && rawArgs[0], violations, state);
  } else if (methodName === 'assign' && argRecs.length >= 2) {
    checkObjectAssignSources(argRecs, violations);
  }
}

function checkAstDomOrObjArgRecs(methodName, argRecs, rawArgs, violations, state) {
  if (!methodName || !Array.isArray(argRecs) || argRecs.length === 0) return;
  if (!checkCreateOrAttrArgs(methodName, argRecs, violations)) {
    checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations, state);
  }
}

function getCalleeMethodCandidates(callee, state) {
  const out = [];
  for (const c of expandAstCandidates(callee)) {
    if (c.type === 'Identifier') out.push(c.name);
    else if (c.type === 'MemberExpression') out.push(...extractMemberPropertyCandidates(c, state));
  }
  return dedupeStrings(out);
}

function checkMetaTagCall(op, argRecs, violations, labelPrefix, state, depth) {
  if ((op !== 'call' && op !== 'apply') || !argRecs || argRecs.length === 0) return;
  const targetRec = argRecs[0];
  const fwdRecs = op === 'apply' ? (argRecs[2] ? argRecs[2].arrItems : []) : argRecs.slice(2);
  for (const t of targetRec.specialTags) checkSpecialTagCall(t, fwdRecs, null, violations, labelPrefix, state, depth + 1);
  for (const bc of targetRec.boundCalls) {
    checkSpecialTagCall(bc.tag, bc.args.concat(fwdRecs), null, violations, labelPrefix, state, depth + 1);
  }
}

function checkSpecialTagCall(tag, argRecs, rawArgs, violations, labelPrefix, state, depth = 0) {
  if (depth > 6) return false;
  if (tag.startsWith('Reflect.')) return checkAstReflectCall(tag.slice(8), argRecs, rawArgs, violations, state, depth);
  if (tag.startsWith('Meta.')) {
    checkMetaTagCall(tag.slice(5), argRecs, violations, labelPrefix, state, depth);
    return true;
  }
  if (tag.startsWith('Timer.')) {
    checkAstTimerArgRecs(tag.slice(6), argRecs, rawArgs ? rawArgs[0] : null, violations);
    return true;
  }
  if (tag.startsWith('DOM.')) {
    checkAstDomOrObjArgRecs(tag.slice(4), argRecs, rawArgs, violations, state);
    return true;
  }
  if (tag.startsWith('Object.')) {
    checkAstDomOrObjArgRecs(tag.slice(7), argRecs, rawArgs, violations, state);
    return true;
  }
  if (tag.startsWith('Document.')) {
    violations.push(`Forbidden ${labelPrefix} document.${tag.slice(9)} sink`);
    return true;
  }
  if (tag.startsWith('Global.')) {
    const name = tag.slice(7);
    if (!GLOBAL_DECODER_NAMES.has(name)) checkIndirectTargetName(name, violations, labelPrefix);
    return true;
  }
  return false;
}

function checkAstResolvedCall(targetName, argRecs, rawArgs, violations, labelPrefix, state) {
  if (!targetName) return;
  checkIndirectTargetName(targetName, violations, labelPrefix);
  checkAstTimerArgRecs(targetName, argRecs, rawArgs ? rawArgs[0] : null, violations);
  checkAstDomOrObjArgRecs(targetName, argRecs, rawArgs, violations, state);
}

function extractMetaForwardedRecs(metaOp, fwdRecs, offset) {
  if (metaOp === 'apply') return fwdRecs[offset] ? fwdRecs[offset].arrItems : [];
  return fwdRecs.slice(offset);
}

function checkReflectApplyDirectTarget(target, innerRecs, directTags, directBounds, directTargets, violations, state, depth) {
  for (const tag of directTags) checkSpecialTagCall(tag, innerRecs, null, violations, 'Reflect.apply', state, depth + 1);
  for (const bc of directBounds) {
    checkSpecialTagCall(bc.tag, bc.args.concat(innerRecs), null, violations, 'Reflect.apply bound', state, depth + 1);
  }
  for (const d of directTargets) checkAstResolvedCall(d, innerRecs, null, violations, 'Reflect.apply', state);
}

function checkReflectApplyMetaTarget(target, thisRaw, thisRec, arrRaw, fwdRecs, violations, state, depth) {
  const directTags = dedupeStrings([
    ...(thisRaw ? resolveAstSpecialFnTags(thisRaw, state) : []),
    ...(thisRec ? Array.from(thisRec.specialTags) : []),
  ]);
  const directBounds = [
    ...(thisRaw ? resolveAstBoundCalls(thisRaw, state) : []),
    ...(thisRec ? thisRec.boundCalls : []),
  ];
  const directTargets = thisRaw ? getCalleeMethodCandidates(thisRaw, state) : [];
  if (directTags.length > 0 || directBounds.length > 0 || directTargets.length > 0) {
    checkReflectApplyDirectTarget(target, extractMetaForwardedRecs(target, fwdRecs, 1), directTags, directBounds, directTargets, violations, state, depth);
    return;
  }
  if (arrRaw && arrRaw.type === 'ArrayExpression' && arrRaw.elements[0]) {
    const innerRecs = extractMetaForwardedRecs(target, fwdRecs, 2);
    for (const t of getCalleeMethodCandidates(arrRaw.elements[0], state)) {
      checkAstResolvedCall(t, innerRecs, null, violations, 'Reflect.apply', state);
    }
  }
}

function checkReflectApplyTagList(allTags, ctx, violations, state, depth) {
  for (const tag of allTags) {
    if (tag.startsWith('Meta.')) {
      checkReflectApplyMetaTarget(tag.slice(5), ctx.thisRaw, ctx.thisRec, ctx.arrRaw, ctx.fwdRecs, violations, state, depth);
    } else {
      checkSpecialTagCall(tag, ctx.fwdRecs, null, violations, 'Reflect.apply', state, depth + 1);
    }
  }
}

function checkAstReflectApply(argRecs, rawArgs, violations, state, depth = 0) {
  if (depth > 6) return;
  const fnRaw = rawArgs && rawArgs[0];
  const fnRec = argRecs && argRecs[0] ? argRecs[0] : null;
  const ctx = {
    thisRaw: rawArgs && rawArgs[1],
    thisRec: argRecs && argRecs[1] ? argRecs[1] : null,
    arrRaw: rawArgs && rawArgs[2],
    fwdRecs:
      (rawArgs && rawArgs[2] ? evalStaticArrayItemRecs(rawArgs[2], state) : null) ||
      (argRecs && argRecs[2] ? argRecs[2].arrItems : []),
  };
  const allTags = dedupeStrings([
    ...(fnRaw ? resolveAstSpecialFnTags(fnRaw, state) : []),
    ...(fnRec ? Array.from(fnRec.specialTags) : []),
  ]);
  checkReflectApplyTagList(allTags, ctx, violations, state, depth);
  const allBounds = [...(fnRaw ? resolveAstBoundCalls(fnRaw, state) : []), ...(fnRec ? fnRec.boundCalls : [])];
  for (const bc of allBounds) {
    checkSpecialTagCall(bc.tag, bc.args.concat(ctx.fwdRecs), null, violations, 'Reflect.apply bound', state, depth + 1);
  }
  for (const target of fnRaw ? getCalleeMethodCandidates(fnRaw, state) : []) {
    if (META_CALL_NAMES.has(target)) {
      checkReflectApplyMetaTarget(target, ctx.thisRaw, ctx.thisRec, ctx.arrRaw, ctx.fwdRecs, violations, state, depth);
    } else {
      checkAstResolvedCall(target, ctx.fwdRecs, null, violations, 'Reflect.apply', state);
    }
  }
}

function checkReflectKeyProp(prop, keyRec, violations) {
  if (!keyRec) return;
  for (const k of keyRec.constVals) {
    if ((prop === 'get' || prop === 'set') && isForbiddenSinkName(k)) {
      violations.push(`Forbidden Reflect.${prop} dynamic code sink: ${k}`);
    } else if (DESCRIPTOR_CALL_NAMES.has(prop) && isDangerousDescriptorProp(k)) {
      violations.push(`Forbidden Reflect.${prop} descriptor sink: ${k}`);
    }
  }
}

function checkReflectConstructCall(argRecs, rawArgs, violations, state) {
  for (const ctorName of rawArgs && rawArgs[0] ? getCalleeMethodCandidates(rawArgs[0], state) : []) {
    checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
    if (ctorName === 'constructor') violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
  }
  const ctorRec = argRecs && argRecs[0] ? argRecs[0] : null;
  if (!ctorRec) return;
  for (const tag of ctorRec.specialTags) {
    if (tag.startsWith('Global.')) checkIndirectTargetName(tag.slice(7), violations, 'Reflect.construct');
  }
}

function checkAstReflectCall(prop, argRecs, rawArgs, violations, state, depth = 0) {
  if (prop === 'apply') {
    checkAstReflectApply(argRecs, rawArgs, violations, state, depth);
    return true;
  }
  if (prop === 'construct') {
    checkReflectConstructCall(argRecs, rawArgs, violations, state);
    return true;
  }
  if (prop === 'get' || prop === 'set' || DESCRIPTOR_CALL_NAMES.has(prop)) {
    checkReflectKeyProp(prop, argRecs && argRecs[1], violations);
    return true;
  }
  return false;
}

function collectBindChainLayers(startNode, state) {
  const layers = [];
  let cur = startNode;
  for (let hops = 0; cur && cur.type === 'CallExpression' && hops < 16; hops += 1) {
    const innerCallee = expandAstCandidates(cur.callee)[0];
    if (!innerCallee || innerCallee.type !== 'MemberExpression') break;
    const op = extractMemberPropertyCandidates(innerCallee, state).find((p) => META_CALL_NAMES.has(p));
    if (!op) break;
    layers.push({ op, args: Array.isArray(cur.arguments) ? cur.arguments : [], baseObj: innerCallee.object });
    cur = expandAstCandidates(innerCallee.object)[0];
  }
  layers.reverse();
  return layers;
}

function stepMetaRootBindLayer(ctx, op, args, metaRoot, state) {
  ctx.metaMode = metaRoot;
  let opArgs = args;
  if (op === 'apply') opArgs = args[1] && args[1].type === 'ArrayExpression' ? args[1].elements : [];
  else if (op === 'call') opArgs = args.slice(1);
  ctx.rootTargets = opArgs[0] ? getCalleeMethodCandidates(opArgs[0], state) : [];
  ctx.rootTags = opArgs[0] ? resolveAstSpecialFnTags(opArgs[0], state) : [];
  if (opArgs.length >= 2) {
    ctx.accumRecs = ctx.accumRecs.concat(expandCallArgRecsBestEffort(opArgs.slice(2), state, 1));
    ctx.needsThisArg = false;
  } else {
    ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
  }
}

function resolveFinalBindArgs(outerArgs, metaMode, needsThisArg, state) {
  if (metaMode === 'apply') return evalStaticArrayItemRecs(needsThisArg ? outerArgs[1] : outerArgs[0], state) || [];
  const slice = metaMode === 'call' && needsThisArg ? outerArgs.slice(1) : outerArgs;
  return expandCallArgRecsBestEffort(slice, state, 1);
}

function applyBindChainLayer(ctx, op, args, violations, state) {
  const metaRoot = ctx.rootTargets.find((rt) => META_CALL_NAMES.has(rt));
  if (metaRoot && META_CALL_NAMES.has(op)) {
    stepMetaRootBindLayer(ctx, op, args, metaRoot, state);
    return;
  }
  const layerRecs = op === 'apply' ? evalStaticArrayItemRecs(args[1], state) || [] : expandCallArgRecsBestEffort(args.slice(1), state, 1);
  if (op === 'bind') {
    ctx.accumRecs = ctx.accumRecs.concat(layerRecs);
    return;
  }
  const merged = ctx.accumRecs.concat(layerRecs);
  for (const rt of ctx.rootTags) checkSpecialTagCall(rt, merged, null, violations, 'chained indirect', state);
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, merged, null, violations, 'chained indirect', state);
  ctx.rootTargets = [];
  ctx.rootTags = [];
}

function evaluateBindChainLayers(layers, outerNode, outerIsMetaMember, violations, state) {
  const ctx = {
    rootTargets: getCalleeMethodCandidates(layers[0].baseObj, state),
    rootTags: resolveAstSpecialFnTags(layers[0].baseObj, state),
    metaMode: null,
    needsThisArg: false,
    accumRecs: [],
  };
  for (const { op, args } of layers) applyBindChainLayer(ctx, op, args, violations, state);
  if ((ctx.rootTargets.length === 0 && ctx.rootTags.length === 0) || outerIsMetaMember) return;
  const finalRecs = ctx.accumRecs.concat(
    resolveFinalBindArgs(Array.isArray(outerNode.arguments) ? outerNode.arguments : [], ctx.metaMode, ctx.needsThisArg, state)
  );
  for (const rt of ctx.rootTags) checkSpecialTagCall(rt, finalRecs, null, violations, 'delayed bind', state);
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, finalRecs, null, violations, 'delayed bind', state);
}

function checkAstBindChain(outerNode, violations, state) {
  for (const outerCallee of expandAstCandidates(outerNode.callee)) {
    const outerIsMetaMember =
      outerCallee.type === 'MemberExpression' &&
      extractMemberPropertyCandidates(outerCallee, state).some((p) => META_CALL_NAMES.has(p));
    const layers = collectBindChainLayers(outerIsMetaMember ? outerNode : outerCallee, state);
    if (layers.length > 0) evaluateBindChainLayers(layers, outerNode, outerIsMetaMember, violations, state);
  }
}

function checkAstMemberNode(node, violations, state) {
  for (const prop of extractMemberPropertyCandidates(node, state)) {
    if (FORBIDDEN_DOM_PROPS.has(prop)) violations.push(`Forbidden DOM HTML sink: ${prop}`);
    if (FORBIDDEN_DOC_METHODS.has(prop) && isDocumentNode(node.object, state)) violations.push(`Forbidden document.${prop} sink`);
    if (FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop)) {
      violations.push(`Forbidden dynamic code sink member: ${prop}`);
    }
    if (prop === 'constructor') violations.push('Forbidden constructor escape sink');
  }
}

function checkMetaTargetList(targets, safeArgs, fwdRecs, rawFwdArgs, violations, state) {
  for (const target of targets) {
    if (META_CALL_NAMES.has(target)) {
      const chainedRecs = extractMetaForwardedRecs(target, fwdRecs, 1);
      for (const ct of getCalleeMethodCandidates(safeArgs[0], state)) {
        checkAstResolvedCall(ct, chainedRecs, null, violations, 'chained indirect', state);
      }
      for (const tag of resolveAstSpecialFnTags(safeArgs[0], state)) {
        checkSpecialTagCall(tag, chainedRecs, null, violations, 'chained indirect', state);
      }
      for (const bc of resolveAstBoundCalls(safeArgs[0], state)) {
        checkSpecialTagCall(bc.tag, bc.args.concat(chainedRecs), null, violations, 'chained bound', state);
      }
    } else {
      checkAstResolvedCall(target, fwdRecs, rawFwdArgs, violations, 'indirect', state);
    }
  }
}

function checkAstMetaMemberCall(calleeCand, safeArgs, violations, state) {
  const metaProp = extractMemberPropertyCandidates(calleeCand, state).find((p) => META_CALL_NAMES.has(p));
  if (!metaProp) return;
  const fwdRecs =
    metaProp === 'apply'
      ? evalStaticArrayItemRecs(safeArgs[1], state) || []
      : expandCallArgRecsBestEffort(safeArgs.slice(1), state, 1);
  const rawFwdArgs = metaProp === 'apply' ? null : safeArgs.slice(1);
  const thisArgRec = safeArgs[0] ? extractAstRhsRec(safeArgs[0], state, 1) : createEmptyRec();
  for (const tag of resolveAstSpecialFnTags(calleeCand.object, state)) {
    const tagArgs = tag.startsWith('Meta.') ? [thisArgRec, ...fwdRecs] : fwdRecs;
    checkSpecialTagCall(tag, tagArgs, rawFwdArgs, violations, 'indirect', state);
  }
  if (metaProp === 'call' || metaProp === 'apply') {
    for (const bc of resolveAstBoundCalls(calleeCand.object, state)) {
      checkSpecialTagCall(bc.tag, bc.args.concat(fwdRecs), null, violations, 'bound indirect', state);
    }
  }
  checkMetaTargetList(getCalleeMethodCandidates(calleeCand.object, state), safeArgs, fwdRecs, rawFwdArgs, violations, state);
}

function isPotentialSinkMethodName(name) {
  return TIMER_CALL_NAMES.has(name) || DOM_CALL_METHODS.has(name) || OBJECT_SPECIAL_METHODS.has(name);
}

function checkCallCalleeCandidate(callee, node, safeArgs, wasSequence, violations, state) {
  if (callee.type === 'Identifier' && (FORBIDDEN_CALL_NAMES.has(callee.name) || FORBIDDEN_WORKER_NAMES.has(callee.name))) {
    violations.push(wasSequence ? `Forbidden indirect dynamic code sink: ${callee.name}` : `Forbidden dynamic code sink: ${callee.name}`);
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callee, state).includes('constructor')) {
    violations.push('Forbidden constructor() dynamic code sink');
  } else if (callee.type === 'CallExpression') {
    checkAstBindChain(node, violations, state);
  } else if (callee.type === 'MemberExpression') {
    const props = extractMemberPropertyCandidates(callee, state);
    if (props.some((p) => META_CALL_NAMES.has(p)) && expandAstCandidates(callee.object).some((o) => o.type === 'CallExpression')) {
      checkAstBindChain(node, violations, state);
    }
    checkAstMetaMemberCall(callee, safeArgs, violations, state);
  }
}

function checkAstCallNode(node, violations, state) {
  const rawCallee = node.callee;
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const wasSequence = Boolean(
    rawCallee &&
      (rawCallee.type === 'SequenceExpression' ||
        (rawCallee.type === 'ChainExpression' && rawCallee.expression && rawCallee.expression.type === 'SequenceExpression'))
  );
  for (const callee of expandAstCandidates(rawCallee)) {
    checkCallCalleeCandidate(callee, node, safeArgs, wasSequence, violations, state);
  }
  const directTags = resolveAstSpecialFnTags(rawCallee, state);
  const boundCalls = resolveAstBoundCalls(rawCallee, state);
  const methodNames = getCalleeMethodCandidates(rawCallee, state).filter(isPotentialSinkMethodName);
  if (directTags.length === 0 && boundCalls.length === 0 && methodNames.length === 0) return;

  const argRecs = expandCallArgRecsBestEffort(safeArgs, state, 0);
  for (const tag of directTags) checkSpecialTagCall(tag, argRecs, safeArgs, violations, 'indirect', state);
  for (const bc of boundCalls) checkSpecialTagCall(bc.tag, bc.args.concat(argRecs), null, violations, 'bound indirect', state);
  for (const name of methodNames) {
    checkAstTimerArgRecs(name, argRecs, safeArgs[0] || null, violations);
    checkAstDomOrObjArgRecs(name, argRecs, safeArgs, violations, state);
  }
}

function buildTaggedTemplateArgRecs(quasi, state) {
  const firstRec = createEmptyRec();
  const staticVals = evalStaticStringCandidates(quasi, state);
  for (const s of staticVals) firstRec.constVals.add(s);
  if (quasi && Array.isArray(quasi.quasis)) {
    const cookedList = quasi.quasis.map((q) => String((q.value && (q.value.cooked || q.value.raw)) || ''));
    for (const s of cookedList) firstRec.arrItems.push(makeStringRec(s));
    if (firstRec.constVals.size === 0 && cookedList.length > 0 && cookedList[0]) {
      firstRec.constVals.add(cookedList.join(','));
    }
  }
  const exprRecs =
    quasi && Array.isArray(quasi.expressions) ? quasi.expressions.map((e) => extractAstRhsRec(e, state)) : [];
  return [firstRec, ...exprRecs];
}

function checkTaggedTemplateTag(tag, argRecs, violations, labelPrefix, state) {
  if (tag.startsWith('Timer.')) {
    violations.push(`Forbidden string timer sink: ${tag.slice(6)}`);
    return;
  }
  checkSpecialTagCall(tag, argRecs, null, violations, labelPrefix, state);
}

function checkAstTaggedTemplate(node, violations, state) {
  for (const c of expandAstCandidates(node.tag)) {
    if (c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('constructor')) {
      violations.push('Forbidden tagged template constructor sink');
      return;
    }
  }
  const synthArgRecs = buildTaggedTemplateArgRecs(node.quasi, state);
  for (const tag of resolveAstSpecialFnTags(node.tag, state)) {
    checkTaggedTemplateTag(tag, synthArgRecs, violations, 'tagged template', state);
  }
  for (const bc of resolveAstBoundCalls(node.tag, state)) {
    checkTaggedTemplateTag(bc.tag, bc.args.concat(synthArgRecs), violations, 'bound tagged template', state);
  }
  const firstRec = synthArgRecs[0];
  const hasStr = firstRec.constVals.size > 0;
  for (const tagName of getCalleeMethodCandidates(node.tag, state)) {
    checkIndirectTargetName(tagName, violations, 'tagged template');
    if (TIMER_CALL_NAMES.has(tagName)) violations.push(`Forbidden string timer sink: ${tagName}`);
    if (hasStr) checkAstDomOrObjArgRecs(tagName, [firstRec, firstRec], null, violations, state);
  }
}

function checkAstObjectPattern(node, violations, { isReflectTarget = false, state = null } = {}) {
  for (const prop of node.properties || []) {
    if (!prop || prop.type !== 'Property') continue;
    for (const keyName of extractPatternPropKeys(prop, state)) {
      if (isForbiddenSinkName(keyName)) violations.push(`Forbidden destructuring dynamic code sink: ${keyName}`);
      else if (isReflectTarget && REFLECT_DANGEROUS_METHODS.has(keyName)) {
        violations.push(`Forbidden Reflect destructuring sink: ${keyName}`);
      }
    }
  }
}

function markAllNestedObjectPatterns(pattern, reflectPatterns, depth = 0) {
  if (!pattern || typeof pattern !== 'object' || depth > 16) return;
  if (pattern.type === 'ObjectPattern') {
    reflectPatterns.add(pattern);
    for (const prop of pattern.properties || []) {
      if (prop && prop.type === 'Property') markAllNestedObjectPatterns(prop.value, reflectPatterns, depth + 1);
    }
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of pattern.elements || []) markAllNestedObjectPatterns(el, reflectPatterns, depth + 1);
  } else if (pattern.type === 'AssignmentPattern') {
    markAllNestedObjectPatterns(pattern.left, reflectPatterns, depth + 1);
  }
}

function markReflectObjectPattern(lhs, rhsRec, state, reflectPatterns, depth) {
  for (const lp of lhs.properties || []) {
    if (lp && lp.type === 'Property') {
      markReflectPatternsFromRec(lp.value, buildSpecialDestructRec(extractPatternPropKeys(lp, state), rhsRec), state, reflectPatterns, depth + 1);
    }
  }
}

function markReflectPatternsFromRec(lhs, rhsRec, state, reflectPatterns, depth = 0) {
  if (!lhs || !rhsRec || depth > 16) return;
  if (rhsRec.flags.has('Reflect')) {
    markAllNestedObjectPatterns(lhs, reflectPatterns, depth);
  } else if (lhs.type === 'AssignmentPattern') {
    markReflectPatternsFromRec(lhs.left, rhsRec, state, reflectPatterns, depth + 1);
  } else if (lhs.type === 'ObjectPattern') {
    markReflectObjectPattern(lhs, rhsRec, state, reflectPatterns, depth);
  } else if (lhs.type === 'ArrayPattern') {
    const len = Math.min((lhs.elements || []).length, rhsRec.arrItems.length);
    for (let i = 0; i < len; i += 1) markReflectPatternsFromRec(lhs.elements[i], rhsRec.arrItems[i], state, reflectPatterns, depth + 1);
  }
}

// ============================================================================
// 6. Fixed-Point Scope Summary Builder & Unified Sink Analyzer
// ============================================================================

function isNonValueIdentPosition(parent, parentKey) {
  if (!parent) return false;
  if (parent.type === 'MemberExpression' && parentKey === 'property' && !parent.computed) return true;
  if (parent.type === 'Property' && parentKey === 'key' && !parent.computed && !parent.shorthand) return true;
  if ((parent.type === 'MethodDefinition' || parent.type === 'PropertyDefinition') && parentKey === 'key' && !parent.computed) {
    return true;
  }
  return parent.type === 'LabeledStatement' && parentKey === 'label';
}

function isAstConditionalChild(node, key) {
  if (!node) return false;
  switch (node.type) {
    case 'IfStatement':
    case 'ConditionalExpression':
      return key === 'consequent' || key === 'alternate';
    case 'LogicalExpression':
    case 'AssignmentPattern':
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
    case 'LabeledStatement':
      return key === 'body';
    case 'TryStatement':
      return key === 'block';
    default:
      return false;
  }
}

function createAstScopeInfo(node, parent, kind) {
  return {
    node,
    parent,
    kind,
    declared: new Set(),
    bindings: new Map(),
    loopAssigned: new Map(),
    loopAssignedOwners: new Map(),
    paramArgs: new Map(),
    fnNodesByName: new Map(),
  };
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

function findNearestVarScope(curScope, programScope) {
  let s = curScope;
  while (s) {
    if (isVarBoundaryKind(s.kind)) return s;
    s = s.parent;
  }
  return programScope;
}

function lookupVisibleFnNodes(curScope, name) {
  let s = curScope;
  while (s) {
    if (s.fnNodesByName.has(name)) return s.fnNodesByName.get(name);
    if (s.declared.has(name)) return [];
    s = s.parent;
  }
  return [];
}

class AstScopeSummaryBuilder {
  constructor(ast) {
    this.ast = ast;
    this.scopeByNode = new Map();
    this.programScope = createAstScopeInfo(ast, null, 'program');
    this.scopeByNode.set(ast, this.programScope);
    this.roundMutated = false;
    this.mutatedLoops = new Set();
    this.mutatedFnScopes = new Set();
  }

  registerFnName(scope, name, fnNode) {
    if (!scope || !name || !fnNode) return;
    let list = scope.fnNodesByName.get(name);
    if (!list) {
      list = [];
      scope.fnNodesByName.set(name, list);
    }
    if (!list.includes(fnNode) && list.length < 8) list.push(fnNode);
  }

  createFunctionScope(node, curScope) {
    if (node.type === 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
      curScope.declared.add(node.id.name);
      this.registerFnName(curScope, node.id.name, node);
      const fnRec = createEmptyRec();
      fnRec.fnNodes.push(node);
      mergeRecIntoMap(curScope.bindings, node.id.name, fnRec);
    }
    const fnScope = createAstScopeInfo(node, curScope, 'function');
    this.scopeByNode.set(node, fnScope);
    if (node.type !== 'FunctionDeclaration' && node.id && node.id.type === 'Identifier') {
      fnScope.declared.add(node.id.name);
    }
    for (const param of node.params || []) {
      for (const name of collectPatternBindingNames(param)) fnScope.declared.add(name);
    }
    return fnScope;
  }

  createChildScopeIfNeeded(node, curScope) {
    if (AST_FUNCTION_TYPES.has(node.type)) return this.createFunctionScope(node, curScope);
    if (node.type === 'CatchClause') {
      const catchScope = createAstScopeInfo(node, curScope, 'catch');
      this.scopeByNode.set(node, catchScope);
      if (node.param) {
        for (const name of collectPatternBindingNames(node.param)) catchScope.declared.add(name);
      }
      return catchScope;
    }
    if (node.type === 'StaticBlock' || AST_BLOCK_SCOPE_TYPES.has(node.type)) {
      const scope = createAstScopeInfo(node, curScope, node.type === 'StaticBlock' ? 'static-block' : 'block');
      this.scopeByNode.set(node, scope);
      return scope;
    }
    if (node.type === 'WhileStatement' || node.type === 'DoWhileStatement') {
      const lpScope = createAstScopeInfo(node, curScope, 'loop');
      this.scopeByNode.set(node, lpScope);
      return lpScope;
    }
    return curScope;
  }

  registerDeclaratorFnInit(targetScope, declarator) {
    if (declarator.id.type !== 'Identifier' || !declarator.init) return;
    for (const fnCand of expandAstCandidates(declarator.init)) {
      if (AST_FUNCTION_TYPES.has(fnCand.type)) this.registerFnName(targetScope, declarator.id.name, fnCand);
    }
  }

  registerVarDeclNames(node, nextScope) {
    const targetScope = node.kind === 'var' ? findNearestVarScope(nextScope, this.programScope) : nextScope;
    for (const d of node.declarations || []) {
      if (!d || !d.id) continue;
      for (const name of collectPatternBindingNames(d.id)) targetScope.declared.add(name);
      this.registerDeclaratorFnInit(targetScope, d);
    }
  }

  collectDecls(node, curScope) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.collectDecls(item, curScope);
      return;
    }
    if (node.type === 'PropertyDefinition' && !node.static && node.value) {
      this.collectDecls(node.key, curScope);
      const fieldScope = createAstScopeInfo(node.value, curScope, 'deferred');
      this.scopeByNode.set(node.value, fieldScope);
      this.collectDecls(node.value, fieldScope);
      return;
    }
    const nextScope = this.createChildScopeIfNeeded(node, curScope);
    if (node.type === 'VariableDeclaration') this.registerVarDeclNames(node, nextScope);
    else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') nextScope.declared.add(node.id.name);
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) this.collectDecls(node[key], nextScope);
    }
  }

  enterPassScope(scopeInfo, passState) {
    const frame = createScopeFrame(scopeInfo.kind);
    if (scopeInfo.kind === 'function' || scopeInfo.kind === 'deferred') {
      injectOuterLexicalBindings(frame, scopeInfo, passState);
    }
    for (const declName of scopeInfo.declared) declareLocalInFrame(frame, declName, passState, { clearNow: true });
    for (const [pName, pRec] of scopeInfo.paramArgs.entries()) applyBindingRec(pName, pRec, passState, true);
    for (const [bName, bRec] of scopeInfo.bindings.entries()) applyBindingRec(bName, bRec, passState, true);
    return frame;
  }

  recordBinding(curScope, name, rec, passState, loopStack) {
    const owner = findOwnerScopeInfo(curScope, name, this.programScope);
    if (mergeRecIntoMap(owner.bindings, name, rec)) this.roundMutated = true;
    applyBindingRec(name, rec, passState, true);
    for (const loopInfo of loopStack) {
      if (!isStrictDescendantScope(owner, loopInfo)) {
        loopInfo.loopAssignedOwners.set(name, owner);
        if (mergeRecIntoMap(loopInfo.loopAssigned, name, rec)) {
          this.roundMutated = true;
          this.mutatedLoops.add(loopInfo);
        }
      }
    }
  }

  bindFnParamArgs(fnNode, argRecs, passState) {
    const fnScope = this.scopeByNode.get(fnNode);
    if (!fnScope || !Array.isArray(fnNode.params)) return;
    const emit = (name, rec) => {
      if (mergeRecIntoMap(fnScope.paramArgs, name, rec)) {
        this.roundMutated = true;
        this.mutatedFnScopes.add(fnScope);
      }
    };
    for (let p = 0; p < fnNode.params.length; p += 1) {
      const param = fnNode.params[p];
      if (!param) continue;
      if (param.type === 'RestElement') {
        const restRec = createEmptyRec();
        restRec.arrItems = argRecs.slice(p, MAX_ARR_ITEMS).map((r) => cloneRec(r));
        applyPatternFromRec(param.argument, restRec, passState, emit);
        break;
      }
      if (p < argRecs.length) applyPatternFromRec(param, argRecs[p], passState, emit);
    }
  }

  resolveCallableFnTargets(expr, curScope, passState) {
    const fnNodes = [];
    const boundFns = [];
    for (const c of expandAstCandidates(expr)) {
      if (AST_FUNCTION_TYPES.has(c.type)) fnNodes.push(c);
      else if (c.type === 'Identifier') {
        fnNodes.push(...lookupVisibleFnNodes(curScope, c.name));
        const r = getBindingRec(passState, c.name);
        if (r) {
          fnNodes.push(...r.fnNodes);
          boundFns.push(...r.boundFnNodes);
        }
      } else if (c.type === 'MemberExpression') {
        const subRec = evalMemberAccessRec(c, passState, 1);
        if (subRec) {
          fnNodes.push(...subRec.fnNodes);
          boundFns.push(...subRec.boundFnNodes);
        }
      } else if (c.type === 'CallExpression') {
        collectBoundUserFnCalls(c, passState, 1, boundFns);
      }
    }
    return { fnNodes, boundFns };
  }

  propagateMetaCallArgs(callee, safeArgs, curScope, passState) {
    if (callee.type !== 'MemberExpression') return;
    const props = extractMemberPropertyCandidates(callee, passState);
    const metaProp = props.find((p) => p === 'call' || p === 'apply');
    if (!metaProp) return;
    const fwdRecs =
      metaProp === 'apply'
        ? evalStaticArrayItemRecs(safeArgs[1], passState) || []
        : expandCallArgRecsBestEffort(safeArgs.slice(1), passState, 0);
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(callee.object, curScope, passState);
    if (fwdRecs.length > 0) {
      for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, fwdRecs, passState);
    }
    for (const bf of boundFns) {
      const merged = bf.args.concat(fwdRecs);
      if (merged.length > 0) this.bindFnParamArgs(bf.fnNode, merged, passState);
    }
  }

  propagateCallArgs(callNode, curScope, passState) {
    const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
    for (const c of expandAstCandidates(callNode.callee)) {
      this.propagateMetaCallArgs(c, safeArgs, curScope, passState);
    }
    const { fnNodes, boundFns } = this.resolveCallableFnTargets(callNode.callee, curScope, passState);
    if (fnNodes.length === 0 && boundFns.length === 0) return;
    const argRecs = expandCallArgRecsBestEffort(safeArgs, passState, 0);
    for (const fnNode of fnNodes) {
      if (argRecs.length > 0) this.bindFnParamArgs(fnNode, argRecs, passState);
    }
    for (const bf of boundFns) {
      const merged = bf.args.concat(argRecs);
      if (merged.length > 0) this.bindFnParamArgs(bf.fnNode, merged, passState);
    }
  }

  collectForIterPass(node, activeScope, passState, passStack, loopStack) {
    this.collectPass(node.right, activeScope, passState, passStack, loopStack);
    const iterPattern = getAstForIterTargetPattern(node);
    if (iterPattern) {
      for (const srcRec of extractAstForIterSourceRecs(node, passState)) {
        applyPatternFromRec(iterPattern, srcRec, passState, (n, r) => this.recordBinding(activeScope, n, r, passState, loopStack));
      }
    }
    this.collectPass(node.left, activeScope, passState, passStack, loopStack);
    this.collectPass(node.body, activeScope, passState, passStack, loopStack);
  }

  seedProgramBindings(passState) {
    for (const [bName, bRec] of this.programScope.bindings.entries()) applyBindingRec(bName, bRec, passState, true);
  }

  collectNodeChildren(node, activeScope, passState, passStack, loopStack) {
    if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
      this.collectForIterPass(node, activeScope, passState, passStack, loopStack);
      return;
    }
    for (const key of Object.keys(node)) {
      if (!NON_VALUE_SKIP_KEYS.has(key)) this.collectPass(node[key], activeScope, passState, passStack, loopStack);
    }
  }

  collectPass(node, curScope, passState, passStack, loopStack) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.collectPass(item, curScope, passState, passStack, loopStack);
      return;
    }
    const ownScope = node !== this.ast ? this.scopeByNode.get(node) : null;
    const activeScope = ownScope || curScope;
    if (ownScope) passStack.push(this.enterPassScope(ownScope, passState));
    else if (node === this.ast) this.seedProgramBindings(passState);
    const pushedLoop = Boolean(ownScope && AST_LOOP_TYPES.has(node.type));
    if (pushedLoop) loopStack.push(ownScope);

    this.collectNodeChildren(node, activeScope, passState, passStack, loopStack);
    this.recordPassNodeEffects(node, activeScope, passState, loopStack);
    if (pushedLoop) loopStack.pop();
    if (ownScope) restoreScopeFrame(passStack.pop(), passState);
  }

  recordPassNodeEffects(node, activeScope, passState, loopStack) {
    const emit = (n, r) => this.recordBinding(activeScope, n, r, passState, loopStack);
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      applyAstPatternBindings(node.id, node.init, passState, emit);
    } else if (node.type === 'AssignmentExpression' && node.left && node.right && TRACKED_ASSIGN_OPS.has(node.operator)) {
      applyAstPatternBindings(node.left, node.right, passState, emit, { operator: node.operator });
    } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
      applyAstPatternBindings(node.left, node.right, passState, emit);
    } else if (node.type === 'CallExpression') {
      this.propagateCallArgs(node, activeScope, passState);
      const mut = getInPlaceContainerMutation(node, passState);
      if (mut) this.recordBinding(activeScope, mut.name, mut.rec, passState, loopStack);
    }
  }

  widenUnconvergedScopes() {
    for (const loopInfo of this.mutatedLoops) {
      const unionRec = createEmptyRec();
      for (const rec of loopInfo.loopAssigned.values()) mergeRecInto(unionRec, rec, 0);
      for (const name of loopInfo.loopAssigned.keys()) {
        mergeRecIntoMap(loopInfo.loopAssigned, name, unionRec);
        const owner = loopInfo.loopAssignedOwners.get(name) || this.programScope;
        mergeRecIntoMap(owner.bindings, name, unionRec);
      }
    }
    for (const fnScope of this.mutatedFnScopes) {
      const unionRec = createEmptyRec();
      for (const rec of fnScope.paramArgs.values()) mergeRecInto(unionRec, rec, 0);
      for (const name of fnScope.paramArgs.keys()) mergeRecIntoMap(fnScope.paramArgs, name, unionRec);
    }
  }

  build() {
    this.collectDecls(this.ast, this.programScope);
    for (let round = 0; round < MAX_FIXED_POINT_ROUNDS; round += 1) {
      this.roundMutated = false;
      this.mutatedLoops.clear();
      this.mutatedFnScopes.clear();
      this.collectPass(this.ast, this.programScope, createScannerState(), [], []);
      if (!this.roundMutated) break;
    }
    if (this.roundMutated) this.widenUnconvergedScopes();
    return { scopeByNode: this.scopeByNode, programScope: this.programScope };
  }
}

class AstSinkAnalyzer {
  constructor(ast, scopeByNode) {
    this.ast = ast;
    this.scopeByNode = scopeByNode;
    this.state = createScannerState();
    this.violations = [];
    this.reflectPatterns = new Set();
    this.scopeStack = [];
    this.declKindStack = [];
    this.branchDepth = 0;
  }

  seedLoopAssigned(loopInfo) {
    if (!loopInfo || loopInfo.loopAssigned.size === 0) return;
    for (const [name, rec] of loopInfo.loopAssigned.entries()) applyBindingRec(name, rec, this.state, true);
  }

  enterFunctionScope(node, ownScopeInfo) {
    const frame = createScopeFrame('function');
    this.scopeStack.push(frame);
    this.branchDepth = 0;
    injectOuterLexicalBindings(frame, ownScopeInfo, this.state);
    if (node.id && node.id.type === 'Identifier') declareLocalInFrame(frame, node.id.name, this.state, { clearNow: true });
    for (const param of node.params || []) {
      for (const name of collectPatternBindingNames(param)) declareLocalInFrame(frame, name, this.state, { clearNow: true });
    }
    if (ownScopeInfo) {
      for (const [pName, pRec] of ownScopeInfo.paramArgs.entries()) applyBindingRec(pName, pRec, this.state, true);
    }
  }

  enterVisitScope(node, ownScopeInfo) {
    if (AST_FUNCTION_TYPES.has(node.type)) {
      this.enterFunctionScope(node, ownScopeInfo);
      return true;
    }
    if (ownScopeInfo && ownScopeInfo.kind === 'deferred') {
      const frame = createScopeFrame('deferred');
      this.scopeStack.push(frame);
      this.branchDepth = 0;
      injectOuterLexicalBindings(frame, ownScopeInfo, this.state);
      return true;
    }
    if (node.type === 'CatchClause') {
      const cFrame = createScopeFrame('catch');
      this.scopeStack.push(cFrame);
      if (node.param) {
        for (const name of collectPatternBindingNames(node.param)) declareLocalInFrame(cFrame, name, this.state, { clearNow: true });
      }
      return true;
    }
    if (node.type === 'StaticBlock' || AST_BLOCK_SCOPE_TYPES.has(node.type)) {
      this.scopeStack.push(createScopeFrame(node.type === 'StaticBlock' ? 'static-block' : 'block'));
      return true;
    }
    return false;
  }

  checkCurrentNodeSinks(node, parent, parentKey) {
    if (node.type === 'WithStatement') {
      this.violations.push('Forbidden with statement sink');
    } else if (node.type === 'ObjectPattern') {
      checkAstObjectPattern(node, this.violations, { isReflectTarget: this.reflectPatterns.has(node), state: this.state });
    } else if (node.type === 'Identifier' && !isNonValueIdentPosition(parent, parentKey)) {
      if (FORBIDDEN_CALL_NAMES.has(node.name) || FORBIDDEN_WORKER_NAMES.has(node.name)) {
        this.violations.push(`Forbidden dynamic code reference: ${node.name}`);
      }
    } else if (node.type === 'MemberExpression') {
      checkAstMemberNode(node, this.violations, this.state);
    } else if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      checkAstCallNode(node, this.violations, this.state);
    } else if (node.type === 'TaggedTemplateExpression') {
      checkAstTaggedTemplate(node, this.violations, this.state);
    } else if (node.type === 'ImportExpression') {
      this.violations.push('Forbidden dynamic import() sink');
    }
  }

  visitForIter(node, ownScopeInfo) {
    this.visit(node.right, node, 'right');
    const iterPattern = getAstForIterTargetPattern(node);
    const isIterDecl = Boolean(node.left && node.left.type === 'VariableDeclaration');
    const iterFrame = isIterDecl ? resolveDeclTargetFrame(this.scopeStack, node.left.kind || 'var') : null;
    this.visit(node.left, node, 'left');
    if (iterPattern && iterFrame) {
      for (const name of collectPatternBindingNames(iterPattern)) declareLocalInFrame(iterFrame, name, this.state, { clearNow: true });
    }
    if (iterPattern) {
      for (const srcRec of extractAstForIterSourceRecs(node, this.state)) {
        applyPatternFromRec(iterPattern, srcRec, this.state, (name, rec) => applyBindingRec(name, rec, this.state, true));
      }
    }
    this.seedLoopAssigned(ownScopeInfo);
    this.branchDepth += 1;
    this.visit(node.body, node, 'body');
    this.branchDepth -= 1;
  }

  visitChildren(node, ownScopeInfo) {
    if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') {
      this.visitForIter(node, ownScopeInfo);
      return;
    }
    if (node.type === 'ForStatement') {
      this.visit(node.init, node, 'init');
      this.seedLoopAssigned(ownScopeInfo);
      this.branchDepth += 1;
      this.visit(node.test, node, 'test');
      this.visit(node.update, node, 'update');
      this.visit(node.body, node, 'body');
      this.branchDepth -= 1;
      return;
    }
    if (node.type === 'WhileStatement' || node.type === 'DoWhileStatement') this.seedLoopAssigned(ownScopeInfo);
    for (const key of Object.keys(node)) {
      if (NON_VALUE_SKIP_KEYS.has(key)) continue;
      const cond = isAstConditionalChild(node, key);
      if (cond) this.branchDepth += 1;
      this.visit(node[key], node, key);
      if (cond) this.branchDepth -= 1;
    }
  }

  applyPostVisitAssign(node) {
    applyAstPatternBindings(
      node.left,
      node.right || null,
      this.state,
      (name, rec, forcePreserve) => {
        const preserve = forcePreserve || shouldPreserveInScopeStack(this.scopeStack, name, this.branchDepth > 0, false);
        applyBindingRec(name, rec, this.state, preserve);
      },
      { operator: node.operator }
    );
  }

  applyPostVisitAssignPattern(node) {
    const topFrame = this.scopeStack.length > 0 ? this.scopeStack[this.scopeStack.length - 1] : null;
    if (topFrame && node.left.type === 'Identifier') declareLocalInFrame(topFrame, node.left.name, this.state);
    applyAstPatternBindings(node.left, node.right || null, this.state, (name, rec) => applyBindingRec(name, rec, this.state, true));
  }

  applyPostVisitBindings(node) {
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      applyAstPatternBindings(node.id, node.init, this.state, (name, rec, forcePreserve) => {
        applyBindingRec(name, rec, this.state, forcePreserve || this.branchDepth > 0);
      });
    } else if (node.type === 'AssignmentExpression' && node.left && TRACKED_ASSIGN_OPS.has(node.operator)) {
      this.applyPostVisitAssign(node);
    } else if (node.type === 'AssignmentPattern' && node.left) {
      this.applyPostVisitAssignPattern(node);
    } else if (node.type === 'CallExpression') {
      const mut = getInPlaceContainerMutation(node, this.state);
      if (mut) applyBindingRec(mut.name, mut.rec, this.state, true);
    }
  }

  prepareNodeDeclsAndReflect(node) {
    const curDeclKind = this.declKindStack.length > 0 ? this.declKindStack[this.declKindStack.length - 1] : null;
    const declTargetFrame = resolveDeclTargetFrame(this.scopeStack, curDeclKind);
    if (node.type === 'VariableDeclarator' && node.id && declTargetFrame) {
      const clearNow = node.id.type !== 'Identifier' || !node.init;
      for (const name of collectPatternBindingNames(node.id)) declareLocalInFrame(declTargetFrame, name, this.state, { clearNow });
    } else if (node.type === 'ClassDeclaration' && node.id && node.id.type === 'Identifier') {
      const blkFrame = resolveDeclTargetFrame(this.scopeStack, 'let');
      if (blkFrame) declareLocalInFrame(blkFrame, node.id.name, this.state, { clearNow: true });
    }
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      markReflectPatternsFromRec(node.id, extractAstRhsRec(node.init, this.state), this.state, this.reflectPatterns);
    } else if ((node.type === 'AssignmentExpression' || node.type === 'AssignmentPattern') && node.left && node.right) {
      markReflectPatternsFromRec(node.left, extractAstRhsRec(node.right, this.state), this.state, this.reflectPatterns);
    }
  }

  visit(node, parent, parentKey) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) this.visit(item, parent, parentKey);
      return;
    }
    const ownScopeInfo = node !== this.ast ? this.scopeByNode.get(node) : null;
    const savedBranchDepth = this.branchDepth;
    const pushedFrame = this.enterVisitScope(node, ownScopeInfo);
    const pushedDeclKind = node.type === 'VariableDeclaration';
    if (pushedDeclKind) this.declKindStack.push(node.kind || 'var');

    this.prepareNodeDeclsAndReflect(node);
    this.checkCurrentNodeSinks(node, parent, parentKey);
    this.visitChildren(node, ownScopeInfo);
    this.applyPostVisitBindings(node);

    if (pushedDeclKind) this.declKindStack.pop();
    if (pushedFrame) {
      restoreScopeFrame(this.scopeStack.pop(), this.state);
      this.branchDepth = savedBranchDepth;
    }
  }

  run() {
    this.visit(this.ast, null, null);
    return { ok: this.violations.length === 0, violations: this.violations };
  }
}

/**
 * Runs fixed-point scope summary construction and static sink analysis over an ESTree `Program` AST.
 *
 * @param {Record<string, unknown>} ast
 * @returns {string[]} List of violation descriptions (empty when clean).
 */
function analyzeEstreeProgram(ast) {
  const { scopeByNode } = new AstScopeSummaryBuilder(ast).build();
  return new AstSinkAnalyzer(ast, scopeByNode).run();
}

module.exports = {
  analyzeEstreeProgram,
  isLinearTimeSafeRegex,
};
