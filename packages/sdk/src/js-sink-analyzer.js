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
]);
const DOM_CALL_METHODS = new Set(['createElement', 'createElementNS', 'setAttribute', 'setAttributeNS']);
const STRING_SPECIAL_METHODS = new Set(['fromCharCode', 'fromCodePoint', 'raw']);
const GLOBAL_OBJ_NAMES = new Set(['globalThis', 'window', 'self', 'global']);

const MAX_CONST_CANDIDATES = 16;
const MAX_NUM_CANDIDATES = 4;
const MAX_OBJ_KEYS = 24;
const MAX_ARR_ITEMS = 32;
const MAX_BOUND_CALLS = 8;
const MAX_FIXED_POINT_ROUNDS = 16;
const MAX_FOLD_STRING_LEN = 256;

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
    objProps: new Map(),
    arrItems: [],
  };
}

function makeStringRec(str) {
  const rec = createEmptyRec();
  rec.constVals.add(str);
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
      rec.objProps.size === 0 &&
      rec.arrItems.length === 0)
  );
}

function cloneRec(rec, depth = 0) {
  const out = createEmptyRec();
  if (!rec || depth > 4) return out;
  for (const s of rec.constVals) out.constVals.add(s);
  for (const n of rec.numVals) out.numVals.add(n);
  for (const f of rec.flags) out.flags.add(f);
  for (const t of rec.specialTags) out.specialTags.add(t);
  for (let i = 0; i < rec.boundCalls.length && i < MAX_BOUND_CALLS; i += 1) {
    out.boundCalls.push({ tag: rec.boundCalls[i].tag, args: rec.boundCalls[i].args.map((a) => cloneRec(a, depth + 1)) });
  }
  if (depth < 4) {
    for (const [k, v] of rec.objProps.entries()) out.objProps.set(k, cloneRec(v, depth + 1));
    for (let i = 0; i < rec.arrItems.length && i < MAX_ARR_ITEMS; i += 1) {
      out.arrItems.push(cloneRec(rec.arrItems[i], depth + 1));
    }
  }
  return out;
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

function boundCallSignature(bc) {
  const argSig = bc.args
    .map((a) => `${Array.from(a.constVals).join('|')}:${Array.from(a.numVals).join('|')}:${Array.from(a.flags).join('|')}`)
    .join(',');
  return `${bc.tag}(${argSig})`;
}

function mergeBoundCalls(target, source, depth) {
  if (source.length === 0 || target.length >= MAX_BOUND_CALLS) return false;
  const seen = new Set(target.map(boundCallSignature));
  let changed = false;
  for (let i = 0; i < source.length && target.length < MAX_BOUND_CALLS; i += 1) {
    const sig = boundCallSignature(source[i]);
    if (!seen.has(sig)) {
      seen.add(sig);
      target.push({ tag: source[i].tag, args: source[i].args.map((a) => cloneRec(a, depth + 1)) });
      changed = true;
    }
  }
  return changed;
}

function mergeRecStructChildren(target, source, depth) {
  let changed = false;
  for (const [k, v] of source.objProps.entries()) {
    if (!target.objProps.has(k)) {
      if (target.objProps.size >= MAX_OBJ_KEYS) break;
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
  if (addSetItems(target.constVals, source.constVals, MAX_CONST_CANDIDATES)) changed = true;
  if (addSetItems(target.numVals, source.numVals, MAX_NUM_CANDIDATES)) changed = true;
  if (addSetItems(target.flags, source.flags, 8)) changed = true;
  if (addSetItems(target.specialTags, source.specialTags, MAX_CONST_CANDIDATES)) changed = true;
  if (mergeBoundCalls(target.boundCalls, source.boundCalls, depth)) changed = true;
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
  for (const item of sub) {
    if (!sup.has(item)) return false;
  }
  return true;
}

function isRecSubset(sub, sup) {
  if (!sub || sub === sup) return true;
  if (!sup) return isRecEmpty(sub);
  return (
    isSetSubset(sub.constVals, sup.constVals) &&
    isSetSubset(sub.numVals, sup.numVals) &&
    isSetSubset(sub.flags, sup.flags) &&
    isSetSubset(sub.specialTags, sup.specialTags) &&
    sub.boundCalls.length <= sup.boundCalls.length &&
    sub.objProps.size <= sup.objProps.size &&
    isSetSubset(sub.objProps.keys(), sup.objProps) &&
    sub.arrItems.length <= sup.arrItems.length
  );
}

function seedBuiltinBinding(bindings, name, { flag = null, tag = null } = {}) {
  const rec = createEmptyRec();
  if (flag) rec.flags.add(flag);
  if (tag) rec.specialTags.add(tag);
  bindings.set(name, rec);
}

function createScannerState() {
  const bindings = new Map();
  for (const g of GLOBAL_OBJ_NAMES) seedBuiltinBinding(bindings, g, { flag: 'Global' });
  seedBuiltinBinding(bindings, 'Reflect', { flag: 'Reflect' });
  seedBuiltinBinding(bindings, 'String', { flag: 'String' });
  seedBuiltinBinding(bindings, 'Object', { flag: 'Object' });
  seedBuiltinBinding(bindings, 'document', { flag: 'Document' });
  seedBuiltinBinding(bindings, 'atob', { tag: 'Global.atob' });
  seedBuiltinBinding(bindings, 'setTimeout', { tag: 'Timer.setTimeout' });
  seedBuiltinBinding(bindings, 'setInterval', { tag: 'Timer.setInterval' });
  seedBuiltinBinding(bindings, 'eval', { tag: 'Global.eval' });
  seedBuiltinBinding(bindings, 'Function', { tag: 'Global.Function' });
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
  for (let i = 0; i < leftList.length; i += 1) {
    for (let j = 0; j < rightList.length; j += 1) {
      const val = leftList[i] + rightList[j];
      if (val.length <= MAX_FOLD_STRING_LEN && !seen.has(val)) {
        seen.add(val);
        out.push(val);
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}

// ============================================================================
// 2. Candidate Expansion, Identity Resolution, and Pure Built-in Folding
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

function memberCandidateHasFlag(memberNode, flagName, memberPropNames, state) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  if (props.some((p) => memberPropNames.includes(p))) return true;
  if (flagName === 'Document' && props.includes('prototype')) {
    if (expandAstCandidates(memberNode.object).some((b) => b.type === 'Identifier' && b.name === 'Document')) return true;
  }
  if (props.length === 0 || memberNode.object.type !== 'Identifier') return false;
  const parentRec = getBindingRec(state, memberNode.object.name);
  return Boolean(parentRec && props.some((p) => parentRec.objProps.has(p) && parentRec.objProps.get(p).flags.has(flagName)));
}

function hasObjectFlag(node, flagName, memberPropNames, state) {
  if (!node) return false;
  const cands = expandAstCandidates(node);
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec && rec.flags.has(flagName)) return true;
    } else if (c.type === 'MemberExpression' && memberCandidateHasFlag(c, flagName, memberPropNames, state)) {
      return true;
    }
  }
  return false;
}

function isGlobalObjectNode(node, state) {
  return hasObjectFlag(node, 'Global', Array.from(GLOBAL_OBJ_NAMES), state);
}
function isReflectNode(node, state) {
  return hasObjectFlag(node, 'Reflect', ['Reflect'], state);
}
function isStringCtorNode(node, state) {
  return hasObjectFlag(node, 'String', ['String'], state);
}
function isObjectCtorNode(node, state) {
  return hasObjectFlag(node, 'Object', ['Object'], state);
}
function isDocumentNode(node, state) {
  return hasObjectFlag(node, 'Document', ['document'], state);
}

function collectMemberTagForProp(prop, flags, out) {
  if (flags.isStr && STRING_SPECIAL_METHODS.has(prop)) out.push(`String.${prop}`);
  if (flags.isRef && REFLECT_DANGEROUS_METHODS.has(prop)) out.push(`Reflect.${prop}`);
  if (flags.isObj && OBJECT_SPECIAL_METHODS.has(prop)) out.push(`Object.${prop}`);
  if (flags.isDoc && FORBIDDEN_DOC_METHODS.has(prop)) out.push(`Document.${prop}`);
  if (DOM_CALL_METHODS.has(prop)) out.push(`DOM.${prop}`);
  if (TIMER_CALL_NAMES.has(prop)) out.push(`Timer.${prop}`);
  if (flags.isGlob && prop === 'atob') out.push('Global.atob');
  if (flags.isGlob && (FORBIDDEN_CALL_NAMES.has(prop) || FORBIDDEN_WORKER_NAMES.has(prop))) out.push(`Global.${prop}`);
}

function collectParentObjPropTags(objNode, props, state, out) {
  if (objNode.type !== 'Identifier') return;
  const parentRec = getBindingRec(state, objNode.name);
  if (!parentRec) return;
  for (let i = 0; i < props.length; i += 1) {
    const sub = parentRec.objProps.get(props[i]);
    if (sub) out.push(...sub.specialTags);
  }
}

function resolveMemberSpecialTags(memberNode, state) {
  const props = extractMemberPropertyCandidates(memberNode, state);
  if (props.length === 0) return [];
  const obj = memberNode.object;
  const flags = {
    isStr: isStringCtorNode(obj, state),
    isRef: isReflectNode(obj, state),
    isObj: isObjectCtorNode(obj, state),
    isDoc: isDocumentNode(obj, state),
    isGlob: isGlobalObjectNode(obj, state),
  };
  const out = [];
  for (let i = 0; i < props.length; i += 1) collectMemberTagForProp(props[i], flags, out);
  collectParentObjPropTags(obj, props, state, out);
  return dedupeStrings(out);
}

function resolveAstSpecialFnTags(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  const cands = expandAstCandidates(node);
  const out = [];
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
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
  const calleeCands = expandAstCandidates(callNode.callee);
  const bindArgRecs = (Array.isArray(callNode.arguments) ? callNode.arguments.slice(1) : []).map((a) =>
    extractAstRhsRec(a, state, depth + 1)
  );
  for (let j = 0; j < calleeCands.length; j += 1) {
    const cc = calleeCands[j];
    if (cc.type !== 'MemberExpression' || !extractMemberPropertyCandidates(cc, state).includes('bind')) continue;
    for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) {
      out.push({ tag, args: bindArgRecs });
    }
    for (const nb of resolveAstBoundCalls(cc.object, state, depth + 1)) {
      out.push({ tag: nb.tag, args: nb.args.concat(bindArgRecs) });
    }
  }
}

function resolveAstBoundCalls(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 8) return [];
  const cands = expandAstCandidates(node);
  const out = [];
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.boundCalls);
    } else if (c.type === 'CallExpression') {
      collectBindCallFromCallExpr(c, state, depth, out);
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
  for (let a = 0; a < left.length; a += 1) {
    for (let b = 0; b < right.length; b += 1) {
      out.push(evalBinaryNumberOp(binNode.operator, left[a], right[b]));
    }
  }
  return out;
}

function evalStaticNumberCandidates(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 10) return [];
  const cands = expandAstCandidates(node);
  const out = [];
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    if (c.type === 'Literal' && typeof c.value === 'number' && Number.isFinite(c.value)) out.push(c.value);
    else if (c.type === 'Identifier') {
      const rec = getBindingRec(state, c.name);
      if (rec) out.push(...rec.numVals);
    } else if (c.type === 'UnaryExpression') out.push(...evalUnaryNumberCandidate(c, state, depth));
    else if (c.type === 'BinaryExpression') out.push(...evalBinaryNumberCandidate(c, state, depth));
  }
  return dedupeNumbers(out);
}

function toUint16(n) {
  return ((Math.trunc(n) % 0x10000) + 0x10000) % 0x10000;
}

function decodeNumericCharCandidates(numSet, isCharCode) {
  const chars = [];
  for (const n of numSet) {
    if (!Number.isFinite(n)) continue;
    if (isCharCode) chars.push(String.fromCharCode(toUint16(n)));
    else if (Number.isInteger(n) && n >= 0 && n <= 0x10ffff) chars.push(String.fromCodePoint(n));
  }
  return chars;
}

function foldCharCodesFromRecs(argRecs, isCharCode) {
  if (!Array.isArray(argRecs) || argRecs.length === 0) return [];
  let acc = [''];
  for (let i = 0; i < argRecs.length; i += 1) {
    const chars = decodeNumericCharCandidates(argRecs[i].numVals, isCharCode);
    if (chars.length === 0) return [];
    acc = combineCandidateLists(acc, chars);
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
    default:
      return null;
  }
}

function applySliceOp(prop, str, s, e) {
  if (prop === 'slice') return str.slice(s, e);
  if (prop === 'substring') return str.substring(s, e);
  return str.substr(s, e);
}

function evalStringSliceLike(prop, baseVals, args, state, depth) {
  const starts = args[0] ? evalStaticNumberCandidates(args[0], state, depth + 1) : [0];
  const ends = args[1] ? evalStaticNumberCandidates(args[1], state, depth + 1) : [undefined];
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
    for (const r of repls) {
      out.push(prop === 'replaceAll' ? base.replaceAll(pat, r) : base.replace(pat, r));
    }
  }
}

function evalStringReplaceLike(prop, baseVals, args, state, depth) {
  if (args.length < 2) return [];
  const repls = evalStaticStringCandidates(args[1], state, depth + 1);
  if (repls.length === 0) return [];
  const patNode = expandAstCandidates(args[0])[0];
  const out = [];
  if (patNode && patNode.type === 'Literal' && patNode.regex && patNode.regex.pattern.length <= 128) {
    try {
      const re = new RegExp(patNode.regex.pattern, patNode.regex.flags);
      if (prop !== 'replaceAll' || re.global) applyReplaceAcrossBases(prop, baseVals, re, repls, out);
    } catch (_err) {
      return [];
    }
    return dedupeStrings(out);
  }
  for (const pat of evalStaticStringCandidates(args[0], state, depth + 1)) {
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

function evalStringConcat(baseVals, args, state, depth) {
  let acc = baseVals;
  for (const arg of args) {
    const part = evalStaticStringCandidates(arg, state, depth + 1);
    if (part.length === 0) return [];
    acc = combineCandidateLists(acc, part);
  }
  return acc;
}

function evalStringPrototypeMethod(prop, baseVals, args, state, depth) {
  if (baseVals.length === 0) return [];
  switch (prop) {
    case 'concat':
      return evalStringConcat(baseVals, args, state, depth);
    case 'slice':
    case 'substring':
    case 'substr':
      return evalStringSliceLike(prop, baseVals, args, state, depth);
    case 'replace':
    case 'replaceAll':
      return evalStringReplaceLike(prop, baseVals, args, state, depth);
    case 'charAt':
    case 'at':
    case 'repeat':
      return evalStringCharOrRepeat(prop, baseVals, args[0] ? evalStaticNumberCandidates(args[0], state, depth + 1) : [0]);
    case 'padStart':
    case 'padEnd': {
      const nums = args[0] ? evalStaticNumberCandidates(args[0], state, depth + 1) : [0];
      const fills = args[1] ? evalStaticStringCandidates(args[1], state, depth + 1) : [' '];
      return evalStringPadMethod(prop, baseVals, nums, fills);
    }
    default:
      return dedupeStrings(baseVals.map((s) => applyStringZeroArgMethod(prop, s)).filter((v) => v !== null));
  }
}

function evalArrayConcatTransform(baseItems, safeArgs, state, depth) {
  const merged = baseItems.slice();
  for (const arg of safeArgs) {
    const sub = evalStaticArrayItemRecs(arg, state, depth + 1);
    if (sub) merged.push(...sub);
    else merged.push(extractAstRhsRec(arg, state, depth + 1));
  }
  return merged.slice(0, MAX_ARR_ITEMS);
}

function evalArrayFlatTransform(baseItems) {
  const flat = [];
  for (const item of baseItems) {
    if (item.arrItems.length > 0) flat.push(...item.arrItems);
    else flat.push(item);
  }
  return flat.slice(0, MAX_ARR_ITEMS);
}

function evalArrayMethodTransform(props, baseItems, safeArgs, state, depth) {
  if (props.includes('reverse')) return baseItems.slice().reverse();
  if (props.includes('slice')) {
    const s = safeArgs[0] ? evalStaticNumberCandidates(safeArgs[0], state, depth + 1)[0] : 0;
    const e = safeArgs[1] ? evalStaticNumberCandidates(safeArgs[1], state, depth + 1)[0] : undefined;
    return baseItems.slice(s, e);
  }
  if (props.includes('concat')) return evalArrayConcatTransform(baseItems, safeArgs, state, depth);
  if (props.includes('flat')) return evalArrayFlatTransform(baseItems);
  return null;
}

function evalStringSplitToRecs(objNode, safeArgs, state, depth) {
  const bases = evalStaticStringCandidates(objNode, state, depth + 1);
  const seps = safeArgs[0] ? evalStaticStringCandidates(safeArgs[0], state, depth + 1) : [undefined];
  if (bases.length === 0 || seps.length === 0) return null;
  const parts = seps[0] === undefined ? [bases[0]] : bases[0].split(seps[0]);
  return parts.slice(0, MAX_ARR_ITEMS).map(makeStringRec);
}

function evalArrayCallItemRecs(callNode, state, depth) {
  const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
  for (const cc of expandAstCandidates(callNode.callee)) {
    if (cc.type !== 'MemberExpression') continue;
    const props = extractMemberPropertyCandidates(cc, state);
    if (props.includes('split')) {
      const splitRes = evalStringSplitToRecs(cc.object, safeArgs, state, depth);
      if (splitRes) return splitRes;
    }
    const baseItems = evalStaticArrayItemRecs(cc.object, state, depth + 1);
    const transformed = baseItems ? evalArrayMethodTransform(props, baseItems, safeArgs, state, depth) : null;
    if (transformed) return transformed;
  }
  return null;
}

function evalArrayExprElements(arrNode, state, depth) {
  const out = [];
  for (let j = 0; j < arrNode.elements.length && out.length < MAX_ARR_ITEMS; j += 1) {
    const el = arrNode.elements[j];
    if (!el) out.push(createEmptyRec());
    else if (el.type === 'SpreadElement') {
      const spread = evalStaticArrayItemRecs(el.argument, state, depth + 1) || [];
      for (let s = 0; s < spread.length && out.length < MAX_ARR_ITEMS; s += 1) out.push(spread[s]);
    } else {
      out.push(extractAstRhsRec(el, state, depth + 1));
    }
  }
  return out;
}

function evalStaticArrayCandidate(c, state, depth) {
  if (c.type === 'ArrayExpression' && Array.isArray(c.elements)) return evalArrayExprElements(c, state, depth);
  if (c.type === 'Identifier') {
    const rec = getBindingRec(state, c.name);
    return rec && rec.arrItems.length > 0 ? rec.arrItems : null;
  }
  return c.type === 'CallExpression' ? evalArrayCallItemRecs(c, state, depth) : null;
}

function evalStaticArrayItemRecs(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return null;
  for (const c of expandAstCandidates(node)) {
    const res = evalStaticArrayCandidate(c, state, depth);
    if (res) return res;
  }
  return null;
}

function mergeObjPropKeyPreserving(merged, key, valRec, depth) {
  if (!merged.has(key)) {
    if (merged.size < MAX_OBJ_KEYS) merged.set(key, cloneRec(valRec, depth));
  } else {
    mergeRecInto(merged.get(key), valRec, depth);
  }
}

function collectSingleObjectExprProp(p, merged, state, depth) {
  if (!p) return;
  if (p.type === 'SpreadElement') {
    const spreadMap = evalStaticObjPropMap(p.argument, state, depth + 1);
    if (spreadMap) {
      for (const [sk, sv] of spreadMap.entries()) mergeObjPropKeyPreserving(merged, sk, sv, depth + 1);
    }
    return;
  }
  if (p.type !== 'Property') return;
  const keys = extractPatternPropKeys(p, state);
  const underCap = merged.size < MAX_OBJ_KEYS;
  const keepKeys = underCap ? keys : keys.filter((k) => merged.has(k) || isDangerousDescriptorProp(k));
  if (keepKeys.length === 0) return;
  const valRec = underCap ? extractAstRhsRec(p.value, state, depth + 1) : createEmptyRec();
  for (const k of keepKeys) merged.set(k, cloneRec(valRec, depth + 1));
}

function collectObjectExprProps(objExpr, merged, state, depth) {
  for (const p of objExpr.properties) collectSingleObjectExprProp(p, merged, state, depth);
}

function mergeIdentObjProps(name, merged, state, depth) {
  const rec = getBindingRec(state, name);
  if (!rec || rec.objProps.size === 0) return false;
  for (const [k, v] of rec.objProps.entries()) mergeObjPropKeyPreserving(merged, k, v, depth + 1);
  return true;
}

function evalStaticObjPropMap(node, state, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return null;
  const merged = new Map();
  let foundAny = false;
  for (const c of expandAstCandidates(node)) {
    if (c.type === 'ObjectExpression' && Array.isArray(c.properties)) {
      foundAny = true;
      collectObjectExprProps(c, merged, state, depth);
    } else if (c.type === 'Identifier' && mergeIdentObjProps(c.name, merged, state, depth)) {
      foundAny = true;
    }
  }
  return foundAny ? merged : null;
}

function evalAstTemplateQuasis(quasi, state, depth, useRaw = false) {
  if (!quasi || !Array.isArray(quasi.quasis)) return [];
  let acc = [''];
  for (let i = 0; i < quasi.quasis.length; i += 1) {
    const qVal = quasi.quasis[i].value || {};
    acc = combineCandidateLists(acc, [useRaw ? String(qVal.raw || '') : String(qVal.cooked || '')]);
    if (Array.isArray(quasi.expressions) && i < quasi.expressions.length) {
      const parts = evalStaticStringCandidates(quasi.expressions[i], state, depth + 1);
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

function evalTaggedStringCall(tag, argRecs) {
  if (tag === 'String.fromCharCode') return foldCharCodesFromRecs(argRecs, true);
  if (tag === 'String.fromCodePoint') return foldCharCodesFromRecs(argRecs, false);
  if (tag === 'Global.atob' && argRecs.length > 0) {
    return dedupeStrings(Array.from(argRecs[0].constVals).map(decodeBase64Latin1).filter((v) => v !== null));
  }
  return [];
}

function evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out) {
  if (!props.includes('call') && !props.includes('apply')) return;
  const fwdRecs = props.includes('apply')
    ? evalStaticArrayItemRecs(safeArgs[1], state, depth + 1)
    : expandCallArgRecs(safeArgs.slice(1), state, depth + 1);
  if (!fwdRecs) return;
  for (const tag of resolveAstSpecialFnTags(cc.object, state, depth + 1)) out.push(...evalTaggedStringCall(tag, fwdRecs));
}

function evalMemberStringCall(cc, safeArgs, state, depth, out) {
  const props = extractMemberPropertyCandidates(cc, state);
  if (props.includes('join')) {
    const arrItems = evalStaticArrayItemRecs(cc.object, state, depth + 1);
    if (arrItems) {
      const seps = safeArgs.length > 0 ? evalStaticStringCandidates(safeArgs[0], state, depth + 1) : [','];
      out.push(...joinStaticPartCandidateLists(arrItems.map((it) => Array.from(it.constVals)), seps));
    }
  }
  evalMemberMetaStringCall(cc, props, safeArgs, state, depth, out);
  const baseStrings = evalStaticStringCandidates(cc.object, state, depth + 1);
  if (baseStrings.length > 0) {
    for (const prop of props) out.push(...evalStringPrototypeMethod(prop, baseStrings, safeArgs, state, depth + 1));
  }
}

function evalAstStringCallCandidates(node, state, depth) {
  const safeArgs = Array.isArray(node.arguments) ? node.arguments : [];
  const argRecs = expandCallArgRecs(safeArgs, state, depth + 1);
  const out = [];
  if (argRecs) {
    for (const tag of resolveAstSpecialFnTags(node.callee, state, depth + 1)) out.push(...evalTaggedStringCall(tag, argRecs));
    for (const bc of resolveAstBoundCalls(node.callee, state, depth + 1)) {
      out.push(...evalTaggedStringCall(bc.tag, bc.args.concat(argRecs)));
    }
  }
  for (const cc of expandAstCandidates(node.callee)) {
    if (cc.type === 'MemberExpression') evalMemberStringCall(cc, safeArgs, state, depth, out);
  }
  return dedupeStrings(out);
}

function evalMemberObjStringCandidate(c, state, depth, out) {
  const parentObj = evalStaticObjPropMap(c.object, state, depth + 1);
  if (!parentObj) return;
  for (const prop of extractMemberPropertyCandidates(c, state)) {
    const sub = parentObj.get(prop);
    if (sub) out.push(...sub.constVals);
  }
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
    out.push(
      ...combineCandidateLists(
        evalStaticStringCandidates(c.left, state, depth + 1),
        evalStaticStringCandidates(c.right, state, depth + 1)
      )
    );
  } else if (c.type === 'CallExpression') out.push(...evalAstStringCallCandidates(c, state, depth + 1));
  else if (c.type === 'MemberExpression') evalMemberObjStringCandidate(c, state, depth, out);
}

function evalStaticStringCandidates(node, state = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  if (node.type === 'AssignmentExpression' && node.operator === '+=' && node.left && node.left.type === 'Identifier') {
    const rec = getBindingRec(state, node.left.name);
    return combineCandidateLists(rec ? Array.from(rec.constVals) : [], evalStaticStringCandidates(node.right, state, depth + 1));
  }
  const out = [];
  for (const c of expandAstCandidates(node)) evalSingleStringCandidate(c, state, depth, out);
  return dedupeStrings(out);
}

function extractMemberPropertyCandidates(node, state = null) {
  if (!node || node.type !== 'MemberExpression') return [];
  if (!node.computed && node.property && node.property.type === 'Identifier') return [node.property.name];
  return node.computed ? evalStaticStringCandidates(node.property, state) : [];
}

function extractPatternPropKeys(prop, state = null) {
  if (!prop || prop.type !== 'Property') return [];
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') return [prop.key.name];
  return prop.key ? evalStaticStringCandidates(prop.key, state) : [];
}

function populateRecObjectFlags(rec, rhsNode, state) {
  if (isGlobalObjectNode(rhsNode, state)) rec.flags.add('Global');
  if (isReflectNode(rhsNode, state)) rec.flags.add('Reflect');
  if (isStringCtorNode(rhsNode, state)) rec.flags.add('String');
  if (isObjectCtorNode(rhsNode, state)) rec.flags.add('Object');
  if (isDocumentNode(rhsNode, state)) rec.flags.add('Document');
}

function populateComplexRecFields(rec, rhsNode, state, depth) {
  populateRecObjectFlags(rec, rhsNode, state);
  for (const t of resolveAstSpecialFnTags(rhsNode, state, depth + 1)) rec.specialTags.add(t);
  for (const bc of resolveAstBoundCalls(rhsNode, state, depth + 1)) {
    if (rec.boundCalls.length < MAX_BOUND_CALLS) rec.boundCalls.push(bc);
  }
  const objMap = evalStaticObjPropMap(rhsNode, state, depth + 1);
  if (objMap) {
    for (const [k, v] of objMap.entries()) rec.objProps.set(k, v);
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
    return rec;
  }
  if (rhsNode.type === 'Identifier') return getBindingRec(state, rhsNode.name) || createEmptyRec();
  if (
    rhsNode.type === 'FunctionExpression' ||
    rhsNode.type === 'ArrowFunctionExpression' ||
    rhsNode.type === 'ClassExpression' ||
    rhsNode.type === 'ThisExpression'
  ) {
    return createEmptyRec();
  }
  const rec = createEmptyRec();
  for (const s of evalStaticStringCandidates(rhsNode, state, depth + 1)) rec.constVals.add(s);
  for (const n of evalStaticNumberCandidates(rhsNode, state, depth + 1)) rec.numVals.add(n);
  populateComplexRecFields(rec, rhsNode, state, depth);
  return rec;
}

// ============================================================================
// 3. Pattern Destructuring & Scope Helpers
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
  else if (key === 'Object') out.flags.add('Object');
  else if (key === 'document') out.flags.add('Document');
  else if (key === 'atob') out.specialTags.add('Global.atob');
  else if (TIMER_CALL_NAMES.has(key)) out.specialTags.add(`Timer.${key}`);
  else if (FORBIDDEN_CALL_NAMES.has(key) || FORBIDDEN_WORKER_NAMES.has(key)) out.specialTags.add(`Global.${key}`);
}

function populateNamespaceDestructKey(key, flags, out) {
  if (flags.has('Global')) populateGlobalDestructKey(key, out);
  if (flags.has('String') && STRING_SPECIAL_METHODS.has(key)) out.specialTags.add(`String.${key}`);
  if (flags.has('Reflect') && REFLECT_DANGEROUS_METHODS.has(key)) out.specialTags.add(`Reflect.${key}`);
  if (flags.has('Object') && OBJECT_SPECIAL_METHODS.has(key)) out.specialTags.add(`Object.${key}`);
  if (flags.has('Document') && FORBIDDEN_DOC_METHODS.has(key)) out.specialTags.add(`Document.${key}`);
  if (flags.has('Document') && DOM_CALL_METHODS.has(key)) out.specialTags.add(`DOM.${key}`);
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

function applyAstPatternBindings(lhs, rhsNode, state, emitFn, { operator = '=', depth = 0 } = {}) {
  if (!lhs || typeof lhs !== 'object' || depth > 12) return;
  if (lhs.type !== 'Identifier') {
    applyPatternFromRec(lhs, extractAstRhsRec(rhsNode, state, depth + 1), state, emitFn, depth);
    return;
  }
  if (operator === '+=') {
    const prevRec = getBindingRec(state, lhs.name);
    const nextRec = createEmptyRec();
    const combined = combineCandidateLists(
      prevRec ? Array.from(prevRec.constVals) : [],
      rhsNode ? evalStaticStringCandidates(rhsNode, state) : []
    );
    for (const s of combined) nextRec.constVals.add(s);
    emitFn(lhs.name, nextRec, false);
    return;
  }
  const forcePreserve = operator === '||=' || operator === '??=' || operator === '&&=';
  emitFn(lhs.name, extractAstRhsRec(rhsNode, state, depth + 1), forcePreserve);
}

function extractAstForIterSourceRecs(forNode, state) {
  if (!forNode || !forNode.right) return [];
  if (forNode.type === 'ForOfStatement') {
    const items = evalStaticArrayItemRecs(forNode.right, state);
    if (items) return items;
    const strs = evalStaticStringCandidates(forNode.right, state);
    return strs.length > 0 ? Array.from(strs[0].slice(0, MAX_ARR_ITEMS), makeStringRec) : [];
  }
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
      if (!shadowed.has(name) && !isRecSubset(rec, state.bindings.get(name))) {
        snapshotNameInFrame(fnFrame, name, state);
        applyBindingRec(name, rec, state, true);
      }
    }
    for (const declName of ancestor.declared) shadowed.add(declName);
    ancestor = ancestor.parent;
  }
}

// ============================================================================
// 4. Sink Checkers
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

function checkGetOwnPropertyDescriptorsArg(argRec, rawArg, violations) {
  const firstRaw = rawArg ? expandAstCandidates(rawArg)[0] : null;
  const isPlainSafe =
    Boolean(firstRaw && firstRaw.type === 'ObjectExpression' && Array.isArray(firstRaw.properties)) &&
    firstRaw.properties.every((p) => p && p.type === 'Property') &&
    Array.from(argRec.objProps.keys()).every((k) => !isDangerousDescriptorProp(k));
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

function checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations) {
  if (DESCRIPTOR_CALL_NAMES.has(methodName) && argRecs.length >= 2) {
    checkSinglePropDescriptorSink(methodName, argRecs[1].constVals, violations);
  } else if (methodName === 'defineProperties' && argRecs.length >= 2) {
    checkSinglePropDescriptorSink('defineProperties', argRecs[1].objProps.keys(), violations);
  } else if (methodName === 'getOwnPropertyDescriptors') {
    checkGetOwnPropertyDescriptorsArg(argRecs[0], rawArgs && rawArgs[0], violations);
  } else if (methodName === 'assign' && argRecs.length >= 2) {
    checkObjectAssignSources(argRecs, violations);
  }
}

function checkAstDomOrObjArgRecs(methodName, argRecs, rawArgs, violations) {
  if (!methodName || !Array.isArray(argRecs) || argRecs.length === 0) return;
  if (!checkCreateOrAttrArgs(methodName, argRecs, violations)) {
    checkObjectDescriptorOrAssignArgs(methodName, argRecs, rawArgs, violations);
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

function checkSpecialTagCall(tag, argRecs, rawArgs, violations, labelPrefix, state) {
  if (tag.startsWith('Reflect.')) return checkAstReflectCall(tag.slice(8), argRecs, rawArgs, violations, state);
  if (tag.startsWith('Timer.')) {
    checkAstTimerArgRecs(tag.slice(6), argRecs, rawArgs ? rawArgs[0] : null, violations);
    return true;
  }
  if (tag.startsWith('DOM.')) {
    checkAstDomOrObjArgRecs(tag.slice(4), argRecs, rawArgs, violations);
    return true;
  }
  if (tag.startsWith('Object.')) {
    checkAstDomOrObjArgRecs(tag.slice(7), argRecs, rawArgs, violations);
    return true;
  }
  if (tag.startsWith('Document.')) {
    violations.push(`Forbidden ${labelPrefix} document.${tag.slice(9)} sink`);
    return true;
  }
  if (tag.startsWith('Global.')) {
    const name = tag.slice(7);
    if (name !== 'atob') checkIndirectTargetName(name, violations, labelPrefix);
    return true;
  }
  return false;
}

function checkAstResolvedCall(targetName, argRecs, rawArgs, violations, labelPrefix) {
  if (!targetName) return;
  checkIndirectTargetName(targetName, violations, labelPrefix);
  checkAstTimerArgRecs(targetName, argRecs, rawArgs ? rawArgs[0] : null, violations);
  checkAstDomOrObjArgRecs(targetName, argRecs, rawArgs, violations);
}

function extractMetaForwardedRecs(metaOp, fwdRecs, offset) {
  if (metaOp === 'apply') return fwdRecs[offset] ? fwdRecs[offset].arrItems : [];
  return fwdRecs.slice(offset);
}

function checkReflectApplyMetaTarget(target, thisRaw, arrRaw, fwdRecs, violations, state) {
  const directTargets = thisRaw ? getCalleeMethodCandidates(thisRaw, state) : [];
  if (directTargets.length > 0) {
    const innerRecs = extractMetaForwardedRecs(target, fwdRecs, 1);
    for (const d of directTargets) checkAstResolvedCall(d, innerRecs, null, violations, 'Reflect.apply');
    return;
  }
  if (arrRaw && arrRaw.type === 'ArrayExpression' && arrRaw.elements[0]) {
    const innerRecs = extractMetaForwardedRecs(target, fwdRecs, 2);
    for (const t of getCalleeMethodCandidates(arrRaw.elements[0], state)) {
      checkAstResolvedCall(t, innerRecs, null, violations, 'Reflect.apply');
    }
  }
}

function checkAstReflectApply(argRecs, rawArgs, violations, state) {
  const fnRaw = rawArgs && rawArgs[0];
  const thisRaw = rawArgs && rawArgs[1];
  const arrRaw = rawArgs && rawArgs[2];
  const fwdRecs = (arrRaw ? evalStaticArrayItemRecs(arrRaw, state) : null) || (argRecs[2] ? argRecs[2].arrItems : []);
  for (const tag of fnRaw ? resolveAstSpecialFnTags(fnRaw, state) : []) {
    checkSpecialTagCall(tag, fwdRecs, null, violations, 'Reflect.apply', state);
  }
  for (const target of fnRaw ? getCalleeMethodCandidates(fnRaw, state) : []) {
    if (META_CALL_NAMES.has(target)) checkReflectApplyMetaTarget(target, thisRaw, arrRaw, fwdRecs, violations, state);
    else checkAstResolvedCall(target, fwdRecs, null, violations, 'Reflect.apply');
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

function checkAstReflectCall(prop, argRecs, rawArgs, violations, state) {
  if (prop === 'apply') {
    checkAstReflectApply(argRecs, rawArgs, violations, state);
    return true;
  }
  if (prop === 'construct') {
    for (const ctorName of rawArgs && rawArgs[0] ? getCalleeMethodCandidates(rawArgs[0], state) : []) {
      checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
      if (ctorName === 'constructor') violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
    }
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
    ctx.accumRecs = ctx.accumRecs.concat(opArgs.slice(2).map((a) => extractAstRhsRec(a, state)));
    ctx.needsThisArg = false;
  } else {
    ctx.needsThisArg = metaRoot === 'call' || metaRoot === 'apply';
  }
}

function resolveFinalBindArgs(outerArgs, metaMode, needsThisArg, state) {
  if (metaMode === 'apply') return evalStaticArrayItemRecs(needsThisArg ? outerArgs[1] : outerArgs[0], state) || [];
  const slice = metaMode === 'call' && needsThisArg ? outerArgs.slice(1) : outerArgs;
  return slice.map((a) => extractAstRhsRec(a, state));
}

function applyBindChainLayer(ctx, op, args, violations, state) {
  const metaRoot = ctx.rootTargets.find((rt) => META_CALL_NAMES.has(rt));
  if (metaRoot && META_CALL_NAMES.has(op)) {
    stepMetaRootBindLayer(ctx, op, args, metaRoot, state);
    return;
  }
  const layerRecs = op === 'apply' ? evalStaticArrayItemRecs(args[1], state) || [] : args.slice(1).map((a) => extractAstRhsRec(a, state));
  if (op === 'bind') {
    ctx.accumRecs = ctx.accumRecs.concat(layerRecs);
    return;
  }
  const merged = ctx.accumRecs.concat(layerRecs);
  for (const rt of ctx.rootTags) checkSpecialTagCall(rt, merged, null, violations, 'chained indirect', state);
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, merged, null, violations, 'chained indirect');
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
  for (const rn of ctx.rootTargets) checkAstResolvedCall(rn, finalRecs, null, violations, 'delayed bind');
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
        checkAstResolvedCall(ct, chainedRecs, null, violations, 'chained indirect');
      }
    } else {
      checkAstResolvedCall(target, fwdRecs, rawFwdArgs, violations, 'indirect');
    }
  }
}

function checkAstMetaMemberCall(calleeCand, safeArgs, violations, state) {
  const metaProp = extractMemberPropertyCandidates(calleeCand, state).find((p) => META_CALL_NAMES.has(p));
  if (!metaProp) return;
  const fwdRecs =
    metaProp === 'apply'
      ? evalStaticArrayItemRecs(safeArgs[1], state) || []
      : safeArgs.slice(1).map((a) => extractAstRhsRec(a, state));
  const rawFwdArgs = metaProp === 'apply' ? null : safeArgs.slice(1);
  for (const tag of resolveAstSpecialFnTags(calleeCand.object, state)) {
    checkSpecialTagCall(tag, fwdRecs, rawFwdArgs, violations, 'indirect', state);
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

  const argRecs = safeArgs.map((a) => extractAstRhsRec(a, state));
  for (const tag of directTags) checkSpecialTagCall(tag, argRecs, safeArgs, violations, 'indirect', state);
  for (const bc of boundCalls) checkSpecialTagCall(bc.tag, bc.args.concat(argRecs), null, violations, 'bound indirect', state);
  for (const name of methodNames) {
    checkAstTimerArgRecs(name, argRecs, safeArgs[0] || null, violations);
    checkAstDomOrObjArgRecs(name, argRecs, safeArgs, violations);
  }
}

function extractTaggedTemplateArgStr(quasi, state) {
  if (!quasi) return '';
  const staticVals = evalStaticStringCandidates(quasi, state);
  if (staticVals.length > 0) return staticVals[0];
  const firstVal = Array.isArray(quasi.quasis) && quasi.quasis[0] && quasi.quasis[0].value;
  return firstVal ? String(firstVal.cooked || firstVal.raw || '') : '';
}

function checkAstTaggedTemplate(node, violations, state) {
  for (const c of expandAstCandidates(node.tag)) {
    if (c.type === 'MemberExpression' && extractMemberPropertyCandidates(c, state).includes('constructor')) {
      violations.push('Forbidden tagged template constructor sink');
      return;
    }
  }
  const tagNames = getCalleeMethodCandidates(node.tag, state);
  if (tagNames.length === 0) return;
  const argStr = extractTaggedTemplateArgStr(node.quasi, state);
  const synthRec = argStr ? makeStringRec(argStr) : createEmptyRec();
  for (const tagName of tagNames) {
    checkIndirectTargetName(tagName, violations, 'tagged template');
    if (TIMER_CALL_NAMES.has(tagName)) violations.push(`Forbidden string timer sink: ${tagName}`);
    if (argStr) checkAstDomOrObjArgRecs(tagName, [synthRec, synthRec], null, violations);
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
// 5. Fixed-Point Scope Summary Builder & Unified Sink Analyzer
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

function getArrayReverseTargetIdent(callNode, state) {
  const callee = expandAstCandidates(callNode.callee)[0];
  if (!callee || callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier') return null;
  if (!extractMemberPropertyCandidates(callee, state).includes('reverse')) return null;
  const rec = getBindingRec(state, callee.object.name);
  if (!rec || rec.arrItems.length === 0) return null;
  const reversedRec = cloneRec(rec);
  reversedRec.arrItems = rec.arrItems.slice().reverse().map((r) => cloneRec(r));
  return { name: callee.object.name, rec: reversedRec };
}

class AstScopeSummaryBuilder {
  constructor(ast) {
    this.ast = ast;
    this.scopeByNode = new Map();
    this.programScope = createAstScopeInfo(ast, null, 'program');
    this.scopeByNode.set(ast, this.programScope);
    this.roundMutated = false;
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
      if (!isStrictDescendantScope(owner, loopInfo) && mergeRecIntoMap(loopInfo.loopAssigned, name, rec)) {
        this.roundMutated = true;
      }
    }
  }

  bindFnParamArgs(fnNode, argRecs, passState) {
    const fnScope = this.scopeByNode.get(fnNode);
    if (!fnScope || !Array.isArray(fnNode.params)) return;
    const emit = (name, rec) => {
      if (mergeRecIntoMap(fnScope.paramArgs, name, rec)) this.roundMutated = true;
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

  propagateCallArgs(callNode, curScope, passState) {
    const safeArgs = Array.isArray(callNode.arguments) ? callNode.arguments : [];
    if (safeArgs.length === 0) return;
    const fnNodes = [];
    for (const c of expandAstCandidates(callNode.callee)) {
      if (AST_FUNCTION_TYPES.has(c.type)) fnNodes.push(c);
      else if (c.type === 'Identifier') fnNodes.push(...lookupVisibleFnNodes(curScope, c.name));
    }
    if (fnNodes.length === 0) return;
    const argRecs = safeArgs.map((a) => extractAstRhsRec(a, passState));
    for (const fnNode of fnNodes) this.bindFnParamArgs(fnNode, argRecs, passState);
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
      const revTarget = getArrayReverseTargetIdent(node, passState);
      if (revTarget) this.recordBinding(activeScope, revTarget.name, revTarget.rec, passState, loopStack);
    }
  }

  build() {
    this.collectDecls(this.ast, this.programScope);
    for (let round = 0; round < MAX_FIXED_POINT_ROUNDS; round += 1) {
      this.roundMutated = false;
      this.collectPass(this.ast, this.programScope, createScannerState(), [], []);
      if (!this.roundMutated) break;
    }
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
      const revTarget = getArrayReverseTargetIdent(node, this.state);
      if (revTarget) applyBindingRec(revTarget.name, revTarget.rec, this.state, true);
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

function analyzeEstreeProgram(ast) {
  const { scopeByNode } = new AstScopeSummaryBuilder(ast).build();
  return new AstSinkAnalyzer(ast, scopeByNode).run();
}

module.exports = {
  analyzeEstreeProgram,
};
