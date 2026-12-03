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

function getConstCandidateList(constMap, name) {
  if (!constMap || typeof name !== 'string' || !constMap.has(name)) return [];
  const raw = constMap.get(name);
  if (raw instanceof Set) return Array.from(raw);
  if (typeof raw === 'string') return [raw];
  return [];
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

function isStringCtorNode(node, constMap = null) {
  const obj = unwrapEffectiveCallee(node);
  if (!obj || typeof obj !== 'object') return false;
  if (obj.type === 'Identifier' && obj.name === 'String') return true;
  if (obj.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(obj, constMap).includes('String');
  }
  return false;
}

function evalStaticStringCandidates(node, constMap = null, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 12) return [];
  if (node.type === 'ChainExpression' && node.expression) {
    return evalStaticStringCandidates(node.expression, constMap, depth + 1);
  }
  if (node.type === 'Literal' && typeof node.value === 'string') return [node.value];
  if (node.type === 'Identifier') {
    return getConstCandidateList(constMap, node.name);
  }
  if (node.type === 'ConditionalExpression') {
    return dedupeStrings([
      ...evalStaticStringCandidates(node.consequent, constMap, depth + 1),
      ...evalStaticStringCandidates(node.alternate, constMap, depth + 1),
    ]);
  }
  if (node.type === 'LogicalExpression' && (node.operator === '||' || node.operator === '??' || node.operator === '&&')) {
    return dedupeStrings([
      ...evalStaticStringCandidates(node.left, constMap, depth + 1),
      ...evalStaticStringCandidates(node.right, constMap, depth + 1),
    ]);
  }
  if (node.type === 'AssignmentExpression' && node.right) {
    if (node.operator === '=') {
      return evalStaticStringCandidates(node.right, constMap, depth + 1);
    }
    if (node.operator === '+=' && node.left && node.left.type === 'Identifier') {
      return combineCandidateLists(
        getConstCandidateList(constMap, node.left.name),
        evalStaticStringCandidates(node.right, constMap, depth + 1)
      );
    }
    if (node.operator === '||=' || node.operator === '??=' || node.operator === '&&=') {
      const leftList = node.left && node.left.type === 'Identifier' ? getConstCandidateList(constMap, node.left.name) : [];
      return dedupeStrings([...leftList, ...evalStaticStringCandidates(node.right, constMap, depth + 1)]);
    }
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return evalStaticStringCandidates(node.expressions[node.expressions.length - 1], constMap, depth + 1);
  }
  if (node.type === 'TemplateLiteral' && Array.isArray(node.quasis)) {
    let acc = [''];
    for (let i = 0; i < node.quasis.length; i += 1) {
      const cooked = node.quasis[i].value.cooked || '';
      acc = combineCandidateLists(acc, [cooked]);
      if (i < node.expressions.length) {
        const parts = evalStaticStringCandidates(node.expressions[i], constMap, depth + 1);
        if (parts.length === 0) return [];
        acc = combineCandidateLists(acc, parts);
      }
    }
    return acc;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticStringCandidates(node.left, constMap, depth + 1);
    const right = evalStaticStringCandidates(node.right, constMap, depth + 1);
    return combineCandidateLists(left, right);
  }
  if (node.type === 'CallExpression') {
    const callee = unwrapEffectiveCallee(node.callee);
    if (callee && callee.type === 'MemberExpression') {
      const props = extractMemberPropertyCandidates(callee, constMap);
      const obj = unwrapEffectiveCallee(callee.object);
      if (props.includes('join') && obj && obj.type === 'ArrayExpression' && Array.isArray(obj.elements)) {
        const seps =
          Array.isArray(node.arguments) && node.arguments.length > 0
            ? evalStaticStringCandidates(node.arguments[0], constMap, depth + 1)
            : [','];
        if (seps.length === 0) return [];
        const out = [];
        for (let s = 0; s < seps.length; s += 1) {
          let sepAcc = [''];
          let ok = true;
          for (let i = 0; i < obj.elements.length; i += 1) {
            const itemVals = evalStaticStringCandidates(obj.elements[i], constMap, depth + 1);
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
      if (
        (props.includes('fromCharCode') || props.includes('fromCodePoint')) &&
        isStringCtorNode(obj, constMap) &&
        Array.isArray(node.arguments) &&
        node.arguments.length > 0
      ) {
        const codes = [];
        for (let i = 0; i < node.arguments.length; i += 1) {
          const arg = node.arguments[i];
          if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'number' || !Number.isInteger(arg.value)) {
            return [];
          }
          if (arg.value < 0 || arg.value > 0x10ffff) return [];
          codes.push(arg.value);
        }
        return [String.fromCodePoint(...codes)];
      }
    }
  }
  return [];
}

function evalStaticStringNode(node, constMap = null) {
  const list = evalStaticStringCandidates(node, constMap);
  return list.length > 0 ? list[0] : null;
}

function extractMemberPropertyCandidates(node, constMap = null) {
  if (!node || node.type !== 'MemberExpression') return [];
  if (!node.computed && node.property && node.property.type === 'Identifier') {
    return [node.property.name];
  }
  if (node.computed) {
    return evalStaticStringCandidates(node.property, constMap);
  }
  return [];
}

function isDocumentNode(node, constMap = null) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier' && node.name === 'document') return true;
  if (node.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(node, constMap).includes('document');
  }
  return false;
}

function isReflectNode(node, constMap = null, reflectAliases = null) {
  const effective = unwrapEffectiveCallee(node);
  if (!effective || typeof effective !== 'object') return false;
  if (effective.type === 'Identifier') {
    return effective.name === 'Reflect' || Boolean(reflectAliases && reflectAliases.has(effective.name));
  }
  if (effective.type === 'MemberExpression') {
    return extractMemberPropertyCandidates(effective, constMap).includes('Reflect');
  }
  return false;
}

function checkAstMemberNode(node, violations, constMap = null) {
  const props = extractMemberPropertyCandidates(node, constMap);
  for (let i = 0; i < props.length; i += 1) {
    const prop = props[i];
    if (FORBIDDEN_DOM_PROPS.has(prop)) {
      violations.push(`Forbidden DOM HTML sink: ${prop}`);
    }
    if (FORBIDDEN_DOC_METHODS.has(prop) && isDocumentNode(node.object, constMap)) {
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

function checkAstIndirectCall(callee, args, violations, constMap = null, reflectAliases = null) {
  const effective = unwrapEffectiveCallee(callee);
  if (!effective || effective.type !== 'MemberExpression') return;
  const props = extractMemberPropertyCandidates(effective, constMap);
  const obj = unwrapEffectiveCallee(effective.object);
  const safeArgs = Array.isArray(args) ? args : [];
  if (isReflectNode(obj, constMap, reflectAliases)) {
    let handled = false;
    for (let i = 0; i < props.length; i += 1) {
      if (checkAstReflectCall(props[i], safeArgs, violations, constMap)) {
        handled = true;
      }
    }
    if (handled) return;
  }
  const metaProp = props.find((p) => META_CALL_NAMES.has(p));
  if (!metaProp) return;
  const targets = getCalleeMethodCandidates(effective.object, constMap);
  const forwardedArgs = metaProp === 'apply' ? extractAstArrayArgs(safeArgs[1]) : safeArgs.slice(1);
  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i];
    if (META_CALL_NAMES.has(target)) {
      checkAstChainedMetaCall(target, safeArgs[0], forwardedArgs, violations, 'chained indirect', constMap);
    } else {
      checkAstResolvedCall(target, forwardedArgs, violations, 'indirect', constMap);
    }
  }
}

function checkAstCallNode(node, violations, constMap = null, reflectAliases = null) {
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
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyCandidates(callee, constMap).includes('constructor')) {
    violations.push('Forbidden constructor() dynamic code sink');
  } else if (
    callee.type === 'CallExpression' ||
    (callee.type === 'MemberExpression' &&
      extractMemberPropertyCandidates(callee, constMap).some((p) => META_CALL_NAMES.has(p)) &&
      unwrapEffectiveCallee(callee.object) &&
      unwrapEffectiveCallee(callee.object).type === 'CallExpression')
  ) {
    checkAstBindChain(node, violations, constMap);
  }
  const methodNames = getCalleeMethodCandidates(callee, constMap);
  for (let i = 0; i < methodNames.length; i += 1) {
    checkAstTimerArgs(methodNames[i], node.arguments, violations, constMap);
    checkAstDomCallArgs(methodNames[i], node.arguments, violations, constMap);
  }
  checkAstIndirectCall(callee, node.arguments, violations, constMap, reflectAliases);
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

function checkAstObjectPattern(node, violations, { isReflectTarget = false, constMap = null } = {}) {
  if (!Array.isArray(node.properties)) return;
  for (let i = 0; i < node.properties.length; i += 1) {
    const prop = node.properties[i];
    if (!prop || prop.type !== 'Property') continue;
    const keyNames = extractPatternPropKeys(prop, constMap);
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

function checkAstTaggedTemplate(node, violations, constMap = null) {
  const tag = unwrapEffectiveCallee(node.tag);
  const tagNames = getCalleeMethodCandidates(tag, constMap);
  if (tag && tag.type === 'MemberExpression' && extractMemberPropertyCandidates(tag, constMap).includes('constructor')) {
    violations.push('Forbidden tagged template constructor sink');
    return;
  }
  if (tagNames.length === 0) return;
  const quasi = node.quasi;
  const rawFirst =
    quasi && Array.isArray(quasi.quasis) && quasi.quasis[0] && quasi.quasis[0].value
      ? String(quasi.quasis[0].value.cooked || quasi.quasis[0].value.raw || '')
      : '';
  const staticFull = quasi ? evalStaticStringNode(quasi, constMap) : null;
  const argStr = staticFull !== null ? staticFull : rawFirst;
  for (let i = 0; i < tagNames.length; i += 1) {
    const tagName = tagNames[i];
    checkIndirectTargetName(tagName, violations, 'tagged template');
    if (TIMER_CALL_NAMES.has(tagName)) {
      violations.push(`Forbidden string timer sink: ${tagName}`);
    }
    if (argStr) {
      const synthNode = { type: 'Literal', value: argStr };
      checkAstDomCallArgs(tagName, [synthNode, synthNode], violations, constMap);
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

function extractPatternPropKeys(prop, constMap = null) {
  if (!prop || prop.type !== 'Property') return [];
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
    return [prop.key.name];
  }
  if (prop.key) {
    return evalStaticStringCandidates(prop.key, constMap);
  }
  return [];
}

function markReflectPatterns(lhs, rhs, constMap, reflectPatterns, reflectAliases = null, depth = 0) {
  if (!lhs || !rhs || depth > 16) return;
  const effRhs = unwrapEffectiveCallee(rhs);
  if (isReflectNode(effRhs, constMap, reflectAliases)) {
    markAllNestedObjectPatterns(lhs, reflectPatterns, depth);
    return;
  }
  if (lhs.type === 'AssignmentPattern') {
    markReflectPatterns(lhs.left, effRhs, constMap, reflectPatterns, reflectAliases, depth + 1);
    return;
  }
  if (lhs.type === 'ObjectPattern' && effRhs && effRhs.type === 'ObjectExpression' && Array.isArray(lhs.properties) && Array.isArray(effRhs.properties)) {
    for (let i = 0; i < lhs.properties.length; i += 1) {
      const lp = lhs.properties[i];
      const lKeys = extractPatternPropKeys(lp, constMap);
      if (lKeys.length === 0) continue;
      for (let j = effRhs.properties.length - 1; j >= 0; j -= 1) {
        const rp = effRhs.properties[j];
        const rKeys = extractPatternPropKeys(rp, constMap);
        if (rKeys.some((rk) => lKeys.includes(rk))) {
          markReflectPatterns(lp.value, rp.value, constMap, reflectPatterns, reflectAliases, depth + 1);
          break;
        }
      }
    }
  } else if (lhs.type === 'ArrayPattern' && effRhs && effRhs.type === 'ArrayExpression' && Array.isArray(lhs.elements) && Array.isArray(effRhs.elements)) {
    const len = Math.min(lhs.elements.length, effRhs.elements.length);
    for (let i = 0; i < len; i += 1) {
      markReflectPatterns(lhs.elements[i], effRhs.elements[i], constMap, reflectPatterns, reflectAliases, depth + 1);
    }
  }
}

function applyFlowBindingUpdate(name, staticList, isReflectRhs, constMap, reflectAliases, preserveExisting = false) {
  const cleanStatic = Array.isArray(staticList) ? dedupeStrings(staticList) : [];
  if (preserveExisting) {
    if (cleanStatic.length > 0) {
      const merged = dedupeStrings([...getConstCandidateList(constMap, name), ...cleanStatic]);
      constMap.set(name, new Set(merged));
    }
    if (isReflectRhs) {
      reflectAliases.add(name);
    }
    return;
  }
  if (cleanStatic.length > 0) {
    constMap.set(name, cleanStatic.length === 1 ? cleanStatic[0] : new Set(cleanStatic));
  } else {
    constMap.delete(name);
  }
  if (isReflectRhs) {
    reflectAliases.add(name);
  } else if (name !== 'Reflect') {
    reflectAliases.delete(name);
  }
}

function createFunctionScopeFrame(constMap, reflectAliases) {
  const preExisting = new Set(constMap.keys());
  for (const r of reflectAliases) {
    preExisting.add(r);
  }
  return {
    locals: new Set(),
    preExisting,
    savedConst: new Map(),
    savedReflect: new Map(),
  };
}

function declareLocalInFrame(frame, name, constMap, reflectAliases, { clearNow = false } = {}) {
  if (!frame || typeof name !== 'string' || !name) return;
  if (!frame.savedConst.has(name)) {
    if (constMap.has(name)) {
      const raw = constMap.get(name);
      frame.savedConst.set(name, { had: true, value: raw instanceof Set ? new Set(raw) : raw });
    } else {
      frame.savedConst.set(name, { had: false, value: undefined });
    }
  }
  if (!frame.savedReflect.has(name)) {
    frame.savedReflect.set(name, reflectAliases.has(name));
  }
  frame.locals.add(name);
  if (clearNow) {
    constMap.delete(name);
    if (name !== 'Reflect') reflectAliases.delete(name);
  }
}

function restoreFunctionScopeFrame(frame, constMap, reflectAliases) {
  if (!frame) return;
  for (const [name, snap] of frame.savedConst.entries()) {
    if (snap.had) {
      constMap.set(name, snap.value);
    } else {
      constMap.delete(name);
    }
  }
  for (const [name, had] of frame.savedReflect.entries()) {
    if (had) {
      reflectAliases.add(name);
    } else if (name !== 'Reflect') {
      reflectAliases.delete(name);
    }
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

function shouldPreserveInFrame(frame, name, isBranch, isLocalDecl) {
  if (isBranch) return true;
  if (!frame) return false;
  if (isLocalDecl || frame.locals.has(name)) return false;
  return frame.preExisting.has(name) || !frame.locals.has(name);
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

function updateFlowBindings(lhsName, rhsNode, constMap, reflectAliases, preserveExisting = false, operator = '=') {
  if (operator === '+=') {
    const prevList = getConstCandidateList(constMap, lhsName);
    const rightVals = rhsNode ? evalStaticStringCandidates(rhsNode, constMap) : [];
    const combined = combineCandidateLists(prevList, rightVals);
    applyFlowBindingUpdate(lhsName, combined, false, constMap, reflectAliases, preserveExisting);
    return;
  }
  if (operator === '||=' || operator === '??=' || operator === '&&=') {
    const vals = rhsNode ? evalStaticStringCandidates(rhsNode, constMap) : [];
    const isRef = Boolean(rhsNode && isReflectNode(rhsNode, constMap, reflectAliases));
    applyFlowBindingUpdate(lhsName, vals, isRef, constMap, reflectAliases, true);
    return;
  }
  const vals = rhsNode ? evalStaticStringCandidates(rhsNode, constMap) : [];
  const isRef = Boolean(rhsNode && isReflectNode(rhsNode, constMap, reflectAliases));
  applyFlowBindingUpdate(lhsName, vals, isRef, constMap, reflectAliases, preserveExisting);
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
  const constMap = new Map();
  const reflectAliases = new Set(['Reflect']);
  const violations = [];
  const reflectPatterns = new Set();
  const fnStack = [];
  let branchDepth = 0;

  const visit = (node, parent, parentKey) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) visit(node[i], parent, parentKey);
      return;
    }
    let pushedFrame = false;
    let pushedCatchFrame = false;
    const savedBranchDepth = branchDepth;
    if (isAstFunctionNode(node)) {
      pushedFrame = true;
      const frame = createFunctionScopeFrame(constMap, reflectAliases);
      fnStack.push(frame);
      branchDepth = 0;
      if (node.id && node.id.type === 'Identifier') {
        declareLocalInFrame(frame, node.id.name, constMap, reflectAliases, { clearNow: true });
      }
      if (Array.isArray(node.params)) {
        const paramNames = [];
        for (let p = 0; p < node.params.length; p += 1) {
          collectPatternBindingNames(node.params[p], paramNames);
        }
        for (let p = 0; p < paramNames.length; p += 1) {
          declareLocalInFrame(frame, paramNames[p], constMap, reflectAliases, { clearNow: true });
        }
      }
    } else if (node.type === 'CatchClause' && node.param) {
      pushedCatchFrame = true;
      const cFrame = createFunctionScopeFrame(constMap, reflectAliases);
      fnStack.push(cFrame);
      const catchNames = collectPatternBindingNames(node.param);
      for (let c = 0; c < catchNames.length; c += 1) {
        declareLocalInFrame(cFrame, catchNames[c], constMap, reflectAliases, { clearNow: true });
      }
    }
    const topFrame = fnStack.length > 0 ? fnStack[fnStack.length - 1] : null;
    if (node.type === 'VariableDeclarator' && node.id && topFrame) {
      const declNames = collectPatternBindingNames(node.id);
      const clearNow = node.id.type !== 'Identifier';
      for (let d = 0; d < declNames.length; d += 1) {
        declareLocalInFrame(topFrame, declNames[d], constMap, reflectAliases, { clearNow });
      }
    }
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      markReflectPatterns(node.id, node.init, constMap, reflectPatterns, reflectAliases);
    } else if (node.type === 'AssignmentExpression' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, constMap, reflectPatterns, reflectAliases);
    } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, constMap, reflectPatterns, reflectAliases);
    }
    if (node.type === 'ObjectPattern') {
      checkAstObjectPattern(node, violations, { isReflectTarget: reflectPatterns.has(node), constMap });
    } else if (node.type === 'Identifier' && !isNonValueIdentPosition(parent, parentKey)) {
      if (FORBIDDEN_CALL_NAMES.has(node.name) || FORBIDDEN_WORKER_NAMES.has(node.name)) {
        violations.push(`Forbidden dynamic code reference: ${node.name}`);
      }
    } else if (node.type === 'MemberExpression') {
      checkAstMemberNode(node, violations, constMap);
    } else if (node.type === 'CallExpression' || node.type === 'NewExpression') {
      checkAstCallNode(node, violations, constMap, reflectAliases);
    } else if (node.type === 'TaggedTemplateExpression') {
      checkAstTaggedTemplate(node, violations, constMap);
    } else if (node.type === 'ImportExpression') {
      violations.push('Forbidden dynamic import() sink');
    }
    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      const conditionalChild = isAstConditionalChild(node, key);
      if (conditionalChild) branchDepth += 1;
      visit(node[key], node, key);
      if (conditionalChild) branchDepth -= 1;
    }
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier') {
      const preserve = shouldPreserveInFrame(topFrame, node.id.name, branchDepth > 0, true);
      updateFlowBindings(node.id.name, node.init || null, constMap, reflectAliases, preserve, '=');
    } else if (
      node.type === 'AssignmentExpression' &&
      node.left &&
      node.left.type === 'Identifier' &&
      (node.operator === '=' ||
        node.operator === '+=' ||
        node.operator === '||=' ||
        node.operator === '??=' ||
        node.operator === '&&=')
    ) {
      const preserve = shouldPreserveInFrame(topFrame, node.left.name, branchDepth > 0, false);
      updateFlowBindings(node.left.name, node.right || null, constMap, reflectAliases, preserve, node.operator);
    } else if (node.type === 'AssignmentPattern' && node.left && node.left.type === 'Identifier') {
      if (topFrame) {
        declareLocalInFrame(topFrame, node.left.name, constMap, reflectAliases);
      }
      updateFlowBindings(node.left.name, node.right || null, constMap, reflectAliases, true, '=');
    }
    if (pushedFrame || pushedCatchFrame) {
      const popped = fnStack.pop();
      restoreFunctionScopeFrame(popped, constMap, reflectAliases);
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
  tokens.push({ type: 'string', value: res.value, templatePart: true });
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

function findMatchingClose(tokens, openIdx, openVal, closeVal) {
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

function resolveFallbackStringCtorEnd(tokens, startIdx, endIdx, constMap) {
  const t = tokens[startIdx];
  if (!t || t.type !== 'ident') return -1;
  if (t.value === 'String') return startIdx;
  if (t.value !== 'globalThis' && t.value !== 'window' && t.value !== 'self' && t.value !== 'global') {
    return -1;
  }
  let cur = startIdx;
  for (let hop = 0; hop < 4 && cur < endIdx; hop += 1) {
    const mem = extractFallbackMemberMethods(tokens, cur, constMap);
    if (!mem || mem.endIdx >= endIdx) return -1;
    if (mem.methods.includes('String')) return mem.endIdx;
    if (mem.methods.some((m) => m === 'globalThis' || m === 'window' || m === 'self' || m === 'global')) {
      cur = mem.endIdx;
      continue;
    }
    return -1;
  }
  return -1;
}

function evalFallbackStaticCandidates(tokens, startIdx, endIdx, constMap = null, depth = 0) {
  if (depth > 8 || startIdx >= endIdx) return [];
  const ternary = splitFallbackTopLevelTernary(tokens, startIdx, endIdx);
  if (ternary) {
    return dedupeStrings([
      ...evalFallbackStaticCandidates(tokens, ternary.qIdx + 1, ternary.colonIdx, constMap, depth + 1),
      ...evalFallbackStaticCandidates(tokens, ternary.colonIdx + 1, endIdx, constMap, depth + 1),
    ]);
  }
  const logical = splitFallbackTopLevelLogical(tokens, startIdx, endIdx);
  if (logical) {
    return dedupeStrings([
      ...evalFallbackStaticCandidates(tokens, startIdx, logical.opStart, constMap, depth + 1),
      ...evalFallbackStaticCandidates(tokens, logical.opEnd, endIdx, constMap, depth + 1),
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
      const rhsCands = evalFallbackStaticCandidates(tokens, inlineAssign.rhsStart, endIdx, constMap, depth + 1);
      if (inlineAssign.op === '=') {
        return rhsCands;
      }
      if (inlineAssign.op === '+=') {
        return combineCandidateLists(getConstCandidateList(constMap, t.value), rhsCands);
      }
      return dedupeStrings([...getConstCandidateList(constMap, t.value), ...rhsCands]);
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
      const innerCands = evalFallbackStaticCandidates(tokens, i + 1, closeIdx, constMap, depth + 1);
      if (innerCands.length === 0) return [];
      acc = combineCandidateLists(acc, innerCands);
      hasStr = true;
      i = closeIdx + 1;
    } else if (t.type === 'ident' && resolveFallbackStringCtorEnd(tokens, i, endIdx, constMap) !== -1) {
      const strEndIdx = resolveFallbackStringCtorEnd(tokens, i, endIdx, constMap);
      const mem = extractFallbackMemberMethods(tokens, strEndIdx, constMap);
      const callOpenIdx =
        mem && mem.endIdx < endIdx && mem.methods.some((m) => m === 'fromCharCode' || m === 'fromCodePoint')
          ? getCallOpenIndex(tokens, mem.endIdx)
          : -1;
      if (callOpenIdx === -1 || callOpenIdx >= endIdx) return [];
      const closeIdx = findMatchingClose(tokens, callOpenIdx, '(', ')');
      if (closeIdx === -1 || closeIdx >= endIdx) return [];
      const argRanges = extractCallArgRanges(tokens, callOpenIdx);
      if (argRanges.length === 0) return [];
      const codes = [];
      for (let a = 0; a < argRanges.length; a += 1) {
        const [as, ae] = argRanges[a];
        if (ae - as !== 1 || !tokens[as] || tokens[as].type !== 'number' || !Number.isInteger(tokens[as].value)) {
          return [];
        }
        const cp = tokens[as].value;
        if (cp < 0 || cp > 0x10ffff) return [];
        codes.push(cp);
      }
      acc = combineCandidateLists(acc, [String.fromCodePoint(...codes)]);
      hasStr = true;
      i = closeIdx + 1;
    } else if (
      t.type === 'ident' &&
      constMap &&
      getConstCandidateList(constMap, t.value).length > 0 &&
      (i + 1 >= endIdx ||
        (tokens[i + 1].type === 'punct' &&
          (tokens[i + 1].value === '+' || tokens[i + 1].value === ',' || tokens[i + 1].value === '}')))
    ) {
      acc = combineCandidateLists(acc, getConstCandidateList(constMap, t.value));
      hasStr = true;
      i += 1;
    } else if (t.type === 'punct' && t.value === '[') {
      const arrClose = findMatchingClose(tokens, i, '[', ']');
      const joinMem = arrClose !== -1 && arrClose < endIdx ? extractFallbackMemberMethods(tokens, arrClose, constMap) : null;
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
            ? evalFallbackStaticCandidates(tokens, joinArgs[0][0], joinArgs[0][1], constMap, depth + 1)
            : [','];
        if (seps.length === 0) return [];
        const joinedOut = [];
        for (let s = 0; s < seps.length; s += 1) {
          let sepAcc = [''];
          let okParts = true;
          for (let p = 0; p < arrRanges.length; p += 1) {
            const vals = evalFallbackStaticCandidates(tokens, arrRanges[p][0], arrRanges[p][1], constMap, depth + 1);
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

function evalFallbackStaticRange(tokens, startIdx, endIdx, constMap = null, depth = 0) {
  const cands = evalFallbackStaticCandidates(tokens, startIdx, endIdx, constMap, depth);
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

function isFallbackReflectDestructuring(tokens, idx, constMap = null, reflectAliases = null) {
  const openBrace = findEnclosingOpenDelimiter(tokens, idx, '{', '}');
  if (openBrace === -1) return false;
  let box = { openIdx: openBrace, openCh: '{', closeCh: '}' };
  for (let hop = 0; hop < 8; hop += 1) {
    const closeIdx = findMatchingClose(tokens, box.openIdx, box.openCh, box.closeCh);
    if (closeIdx === -1) return false;
    const eqTok = tokens[closeIdx + 1];
    if (eqTok && eqTok.type === 'punct' && eqTok.value === '=') {
      let rhsEnd = closeIdx + 2;
      let depth = 0;
      while (rhsEnd < tokens.length) {
        if (depth === 0 && rhsEnd > closeIdx + 2 && isFallbackAsiBreak(tokens, rhsEnd)) break;
        const rt = tokens[rhsEnd];
        if (rt.type === 'punct') {
          if (rt.value === '(' || rt.value === '[' || rt.value === '{' || rt.value === '${') depth += 1;
          else if (depth > 0 && (rt.value === ')' || rt.value === ']' || rt.value === '}')) depth -= 1;
          else if (depth === 0 && (rt.value === ';' || rt.value === ',' || rt.value === ')')) break;
        }
        rhsEnd += 1;
      }
      const targetNames = extractFallbackTargetNames(tokens, [closeIdx + 2, rhsEnd], constMap);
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

function checkFallbackReflectMember(tokens, reflectEndIdx, violations, constMap = null) {
  const reflectMember = extractFallbackMemberMethods(tokens, reflectEndIdx, constMap);
  const rOpen = reflectMember ? getCallOpenIndex(tokens, reflectMember.endIdx) : -1;
  if (!reflectMember || rOpen === -1) return;
  const argRanges = extractCallArgRanges(tokens, rOpen);
  const methods = reflectMember.methods || [reflectMember.method];
  for (let m = 0; m < methods.length; m += 1) {
    const method = methods[m];
    if (method === 'apply') {
      const targetNames = extractFallbackTargetNames(tokens, argRanges[0], constMap);
      const forwarded = extractFallbackArrayArgRanges(tokens, argRanges[2]);
      for (let ti = 0; ti < targetNames.length; ti += 1) {
        const targetName = targetNames[ti];
        if (META_CALL_NAMES.has(targetName)) {
          const directTarget = extractFallbackTargetName(tokens, argRanges[1], constMap);
          if (directTarget) {
            checkFallbackChainedMetaCall(targetName, argRanges[1], forwarded, tokens, violations, 'Reflect.apply', constMap);
          } else {
            const innerTargets = extractFallbackTargetNames(tokens, forwarded[0], constMap);
            const innerArgs =
              targetName === 'apply' ? extractFallbackArrayArgRanges(tokens, forwarded[2]) : forwarded.slice(2);
            for (let ii = 0; ii < innerTargets.length; ii += 1) {
              checkFallbackResolvedArgs(innerTargets[ii], tokens, innerArgs, violations, 'Reflect.apply', constMap);
            }
          }
        } else {
          checkFallbackResolvedArgs(targetName, tokens, forwarded, violations, 'Reflect.apply', constMap);
        }
      }
    } else if (method === 'construct') {
      const ctorNames = argRanges[0] ? extractFallbackTargetNames(tokens, argRanges[0], constMap) : [];
      for (let ci = 0; ci < ctorNames.length; ci += 1) {
        const ctorName = ctorNames[ci];
        checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
        if (ctorName === 'constructor') {
          violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
        }
      }
    } else if (method === 'get' || method === 'set') {
      const keyNames = argRanges[1] ? evalFallbackStaticCandidates(tokens, argRanges[1][0], argRanges[1][1], constMap) : [];
      for (let ki = 0; ki < keyNames.length; ki += 1) {
        if (isForbiddenSinkName(keyNames[ki])) {
          violations.push(`Forbidden Reflect.${method} dynamic code sink: ${keyNames[ki]}`);
        }
      }
    } else if (DESCRIPTOR_CALL_NAMES.has(method)) {
      const keyNames = argRanges[1] ? evalFallbackStaticCandidates(tokens, argRanges[1][0], argRanges[1][1], constMap) : [];
      for (let ki = 0; ki < keyNames.length; ki += 1) {
        if (isDangerousDescriptorProp(keyNames[ki])) {
          violations.push(`Forbidden Reflect.${method} descriptor sink: ${keyNames[ki]}`);
        }
      }
    }
  }
}

function findEnclosingOpenDelimiter(tokens, startIdx, openCh, closeCh) {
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
  const afterParen = tokens[closeParen + 1];
  if (
    afterParen &&
    (afterParen.value === '{' ||
      afterParen.value === '=>' ||
      (afterParen.value === '=' && tokens[closeParen + 2] && tokens[closeParen + 2].value === '>'))
  ) {
    return true;
  }
  const beforeParen = openParen > 0 ? tokens[openParen - 1] : null;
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
    if (nextAfterClose && nextAfterClose.value === '=') return true;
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

function checkFallbackIdent(tokens, i, violations, constMap = null, reflectAliases = null) {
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
    } else if (REFLECT_DANGEROUS_METHODS.has(tok.value) && isFallbackReflectDestructuring(tokens, i, constMap, reflectAliases)) {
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
  checkFallbackTimerCall(tok.value, tokens, callOpenIdx, violations, constMap);
  if (callOpenIdx !== -1) {
    checkFallbackDomCall(tok.value, tokens, callOpenIdx, violations, constMap);
  }
  checkFallbackTaggedTemplate(tok.value, tokens, i, violations, constMap);
  checkFallbackIndirectCall(tok.value, tokens, i, violations, constMap);
  if (tok.value === 'Reflect' || (reflectAliases && reflectAliases.has(tok.value))) {
    checkFallbackReflectMember(tokens, i, violations, constMap);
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

function checkFallbackComputed(tokens, i, violations, constMap = null, reflectAliases = null) {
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
  const combinedList = evalFallbackStaticCandidates(tokens, i + 1, closeIdx, constMap);
  if (combinedList.length === 0) return;
  const callOpenIdx = getCallOpenIndex(tokens, closeIdx);
  for (let c = 0; c < combinedList.length; c += 1) {
    const combined = combinedList[c];
    if (isDestructPattern) {
      if (isForbiddenSinkName(combined)) {
        violations.push(`Forbidden destructuring dynamic code sink: ${combined}`);
      } else if (
        REFLECT_DANGEROUS_METHODS.has(combined) &&
        isFallbackReflectDestructuring(tokens, i, constMap, reflectAliases)
      ) {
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
        checkFallbackReflectMember(tokens, closeIdx, violations, constMap);
      }
      if (callOpenIdx !== -1) {
        checkFallbackTimerCall(combined, tokens, callOpenIdx, violations, constMap);
        checkFallbackDomCall(combined, tokens, callOpenIdx, violations, constMap);
      }
      checkFallbackTaggedTemplate(combined, tokens, closeIdx, violations, constMap);
      checkFallbackIndirectCall(combined, tokens, closeIdx, violations, constMap);
    }
  }
}

function checkFallbackStringDestructKey(tokens, i, violations, constMap = null, reflectAliases = null) {
  const prev = i > 0 ? tokens[i - 1] : null;
  const next = i + 1 < tokens.length ? tokens[i + 1] : null;
  if (!prev || (prev.value !== '{' && prev.value !== ',') || !next || next.value !== ':') return;
  const tok = tokens[i];
  if (isInDestructuringObjectPattern(tokens, i)) {
    if (isForbiddenSinkName(tok.value)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${tok.value}`);
    } else if (
      REFLECT_DANGEROUS_METHODS.has(tok.value) &&
      isFallbackReflectDestructuring(tokens, i, constMap, reflectAliases)
    ) {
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

function collectFallbackFunctionBoundaries(tokens) {
  const boundariesByStart = new Map(); // startIdx -> [{ endIdx, paramNames }]
  const declParamRanges = new Uint8Array(tokens.length);
  const addBoundary = (startIdx, endIdx, paramStart, paramEnd) => {
    if (startIdx < 0 || endIdx < startIdx) return;
    const paramNames = paramStart <= paramEnd ? collectFallbackParamIdents(tokens, paramStart, paramEnd) : [];
    const list = boundariesByStart.get(startIdx) || [];
    list.push({ endIdx, paramNames });
    boundariesByStart.set(startIdx, list);
  };
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type === 'ident' && t.value === 'function' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      let cur = i + 1;
      if (tokens[cur] && tokens[cur].type === 'punct' && tokens[cur].value === '*') cur += 1;
      if (tokens[cur] && tokens[cur].type === 'ident') cur += 1;
      if (tokens[cur] && tokens[cur].type === 'punct' && tokens[cur].value === '(') {
        const closeP = findMatchingClose(tokens, cur, '(', ')');
        if (closeP !== -1) {
          for (let p = cur; p <= closeP; p += 1) declParamRanges[p] = 1;
          const openB = tokens[closeP + 1];
          if (openB && openB.type === 'punct' && openB.value === '{') {
            const closeB = findMatchingClose(tokens, closeP + 1, '{', '}');
            if (closeB !== -1) {
              addBoundary(cur, closeB, cur + 1, closeP - 1);
            }
          }
        }
      }
    } else if (t.type === 'punct' && t.value === ')' && tokens[i + 1] && tokens[i + 1].value === '=' && tokens[i + 2] && tokens[i + 2].value === '>') {
      const openP = findEnclosingOpenDelimiter(tokens, i, '(', ')');
      if (openP !== -1) {
        for (let p = openP; p <= i; p += 1) declParamRanges[p] = 1;
        if (tokens[i + 3] && tokens[i + 3].value === '{') {
          const closeB = findMatchingClose(tokens, i + 3, '{', '}');
          if (closeB !== -1) {
            addBoundary(openP, closeB, openP + 1, i - 1);
          }
        } else if (i + 3 < tokens.length) {
          const exprEnd = Math.max(i + 3, findFallbackSliceEnd(tokens, i + 3, { stopOnComma: true }) - 1);
          addBoundary(openP, exprEnd, openP + 1, i - 1);
        }
      }
    } else if (t.type === 'ident' && tokens[i + 1] && tokens[i + 1].value === '=' && tokens[i + 2] && tokens[i + 2].value === '>') {
      declParamRanges[i] = 1;
      if (tokens[i + 3] && tokens[i + 3].value === '{') {
        const closeB = findMatchingClose(tokens, i + 3, '{', '}');
        if (closeB !== -1) {
          addBoundary(i, closeB, i, i);
        }
      } else if (i + 3 < tokens.length) {
        const exprEnd = Math.max(i + 3, findFallbackSliceEnd(tokens, i + 3, { stopOnComma: true }) - 1);
        addBoundary(i, exprEnd, i, i);
      }
    } else if (t.type === 'ident' && t.value === 'catch' && !isPropertyKeyOrMemberIdent(tokens, i)) {
      if (tokens[i + 1] && tokens[i + 1].type === 'punct' && tokens[i + 1].value === '(') {
        const closeP = findMatchingClose(tokens, i + 1, '(', ')');
        if (closeP !== -1 && tokens[closeP + 1] && tokens[closeP + 1].value === '{') {
          const closeB = findMatchingClose(tokens, closeP + 1, '{', '}');
          if (closeB !== -1) {
            for (let p = i + 1; p <= closeP; p += 1) declParamRanges[p] = 1;
            addBoundary(i + 1, closeB, i + 2, closeP - 1);
          }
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
            for (let p = i + 1; p <= closeP; p += 1) declParamRanges[p] = 1;
            addBoundary(i + 1, closeB, i + 2, closeP - 1);
          }
        }
      }
    }
  }
  return { boundariesByStart, declParamRanges };
}

function isFallbackLocalDeclarationAssign(tokens, i, declParamRanges) {
  if (declParamRanges[i]) return true;
  if (i > 0 && tokens[i - 1].type === 'ident' && (tokens[i - 1].value === 'const' || tokens[i - 1].value === 'let' || tokens[i - 1].value === 'var')) {
    return true;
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
      if (tk.value === 'const' || tk.value === 'let' || tk.value === 'var') return true;
    }
  }
  return false;
}

function updateFallbackFlowBindings(tokens, i, constMap, reflectAliases, isBranch = false, fnStack = null, declParamRanges = null) {
  const assignInfo = getFallbackAssignInfo(tokens, i);
  if (!assignInfo) return;
  const name = tokens[i].value;
  const topFrame = fnStack && fnStack.length > 0 ? fnStack[fnStack.length - 1] : null;
  const isParamDefault = Boolean(declParamRanges && declParamRanges[i]);
  const isLocalDecl = isParamDefault || isFallbackLocalDeclarationAssign(tokens, i, declParamRanges || []);
  if (isLocalDecl && topFrame) {
    declareLocalInFrame(topFrame, name, constMap, reflectAliases);
  }
  const preserveExisting = isParamDefault || shouldPreserveInFrame(topFrame, name, isBranch, isLocalDecl);
  const exprEnd = findFallbackAssignExprEnd(tokens, assignInfo.rhsStart);
  const rhsVals = evalFallbackStaticCandidates(tokens, assignInfo.rhsStart, exprEnd, constMap);
  const isRef = isFallbackDirectReflectExpr(tokens, assignInfo.rhsStart, exprEnd, constMap, reflectAliases);
  if (assignInfo.op === '+=') {
    const combined = combineCandidateLists(getConstCandidateList(constMap, name), rhsVals);
    applyFlowBindingUpdate(name, combined, false, constMap, reflectAliases, preserveExisting);
    return;
  }
  if (assignInfo.op === '||=' || assignInfo.op === '??=' || assignInfo.op === '&&=') {
    applyFlowBindingUpdate(name, rhsVals, isRef, constMap, reflectAliases, true);
    return;
  }
  applyFlowBindingUpdate(name, rhsVals, isRef, constMap, reflectAliases, preserveExisting);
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
  const { boundariesByStart, declParamRanges } = collectFallbackFunctionBoundaries(tokens);
  const constMap = new Map();
  const reflectAliases = new Set(['Reflect']);
  const violations = [];
  const fnStack = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const startBoundaries = boundariesByStart.get(i);
    if (startBoundaries) {
      for (let b = 0; b < startBoundaries.length; b += 1) {
        const bnd = startBoundaries[b];
        const frame = createFunctionScopeFrame(constMap, reflectAliases);
        for (let p = 0; p < bnd.paramNames.length; p += 1) {
          declareLocalInFrame(frame, bnd.paramNames[p], constMap, reflectAliases, { clearNow: true });
        }
        fnStack.push({ frame, endIdx: bnd.endIdx });
      }
    }
    const tok = tokens[i];
    const activeFrames = fnStack.map((item) => item.frame);
    if (tok.type === 'ident') {
      checkFallbackIdent(tokens, i, violations, constMap, reflectAliases);
      if (
        fnStack.length > 0 &&
        i > 0 &&
        tokens[i - 1].type === 'ident' &&
        (tokens[i - 1].value === 'const' || tokens[i - 1].value === 'let' || tokens[i - 1].value === 'var') &&
        getFallbackAssignInfo(tokens, i) === null
      ) {
        declareLocalInFrame(fnStack[fnStack.length - 1].frame, tok.value, constMap, reflectAliases, { clearNow: true });
      }
      updateFallbackFlowBindings(tokens, i, constMap, reflectAliases, branchMask[i] === 1, activeFrames, declParamRanges);
    } else if (tok.type === 'string' && !tok.templatePart) {
      checkFallbackStringDestructKey(tokens, i, violations, constMap, reflectAliases);
    } else if (tok.type === 'punct' && tok.value === '[') {
      checkFallbackComputed(tokens, i, violations, constMap, reflectAliases);
    }
    while (fnStack.length > 0 && fnStack[fnStack.length - 1].endIdx <= i) {
      const popped = fnStack.pop();
      restoreFunctionScopeFrame(popped.frame, constMap, reflectAliases);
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
