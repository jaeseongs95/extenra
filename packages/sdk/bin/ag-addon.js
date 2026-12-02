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

function isDangerousDescriptorProp(name) {
  if (typeof name !== 'string' || !name) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  return isForbiddenSinkName(trimmed) || lower === 'srcdoc' || lower.startsWith('on');
}

function evalStaticStringNode(node, constMap = null) {
  if (!node || typeof node !== 'object') return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'Identifier' && constMap && constMap.has(node.name)) {
    return constMap.get(node.name);
  }
  if (node.type === 'SequenceExpression' && Array.isArray(node.expressions) && node.expressions.length > 0) {
    return evalStaticStringNode(node.expressions[node.expressions.length - 1], constMap);
  }
  if (node.type === 'TemplateLiteral' && Array.isArray(node.quasis)) {
    let out = '';
    for (let i = 0; i < node.quasis.length; i += 1) {
      out += node.quasis[i].value.cooked || '';
      if (i < node.expressions.length) {
        const part = evalStaticStringNode(node.expressions[i], constMap);
        if (typeof part !== 'string') return null;
        out += part;
      }
    }
    return out;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = evalStaticStringNode(node.left, constMap);
    const right = evalStaticStringNode(node.right, constMap);
    if (typeof left === 'string' && typeof right === 'string') return left + right;
  }
  if (node.type === 'CallExpression') {
    const callee = unwrapEffectiveCallee(node.callee);
    if (callee && callee.type === 'MemberExpression') {
      const prop = extractMemberPropertyName(callee, constMap);
      const obj = unwrapEffectiveCallee(callee.object);
      if (prop === 'join' && obj && obj.type === 'ArrayExpression' && Array.isArray(obj.elements)) {
        const parts = [];
        for (let i = 0; i < obj.elements.length; i += 1) {
          const itemVal = evalStaticStringNode(obj.elements[i], constMap);
          if (typeof itemVal !== 'string') return null;
          parts.push(itemVal);
        }
        const sep =
          Array.isArray(node.arguments) && node.arguments.length > 0
            ? evalStaticStringNode(node.arguments[0], constMap)
            : ',';
        return typeof sep === 'string' ? parts.join(sep) : null;
      }
      if (
        prop === 'fromCharCode' &&
        obj &&
        obj.type === 'Identifier' &&
        obj.name === 'String' &&
        Array.isArray(node.arguments) &&
        node.arguments.length > 0
      ) {
        const codes = [];
        for (let i = 0; i < node.arguments.length; i += 1) {
          const arg = node.arguments[i];
          if (!arg || arg.type !== 'Literal' || typeof arg.value !== 'number' || !Number.isInteger(arg.value)) {
            return null;
          }
          if (arg.value < 0 || arg.value > 0x10ffff) return null;
          codes.push(arg.value);
        }
        return String.fromCodePoint(...codes);
      }
    }
  }
  return null;
}

function extractMemberPropertyName(node, constMap = null) {
  if (!node || node.type !== 'MemberExpression') return null;
  if (!node.computed && node.property && node.property.type === 'Identifier') {
    return node.property.name;
  }
  if (node.computed) {
    return evalStaticStringNode(node.property, constMap);
  }
  return null;
}

function isDocumentNode(node, constMap = null) {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'Identifier' && node.name === 'document') return true;
  if (node.type === 'MemberExpression') {
    return extractMemberPropertyName(node, constMap) === 'document';
  }
  return false;
}

function isReflectNode(node, constMap = null) {
  const effective = unwrapEffectiveCallee(node);
  if (!effective || typeof effective !== 'object') return false;
  if (effective.type === 'Identifier' && effective.name === 'Reflect') return true;
  if (effective.type === 'MemberExpression') {
    return extractMemberPropertyName(effective, constMap) === 'Reflect';
  }
  return false;
}

function checkAstMemberNode(node, violations, constMap = null) {
  const prop = extractMemberPropertyName(node, constMap);
  if (!prop) return;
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

function getCalleeMethodName(callee, constMap = null) {
  const effective = unwrapEffectiveCallee(callee);
  if (!effective) return null;
  if (effective.type === 'Identifier') return effective.name;
  if (effective.type === 'MemberExpression') return extractMemberPropertyName(effective, constMap);
  return null;
}

function checkAstDomCallArgs(methodName, args, violations, constMap = null) {
  if (!methodName || !Array.isArray(args) || args.length === 0) return;
  if (methodName === 'createElement' || methodName === 'createElementNS') {
    const tagArg = methodName === 'createElementNS' ? args[1] : args[0];
    const tagVal = evalStaticStringNode(tagArg, constMap);
    if (typeof tagVal === 'string' && FORBIDDEN_CREATE_TAGS.has(tagVal.trim().toLowerCase())) {
      violations.push(`Forbidden DOM element creation sink: ${methodName}(${tagVal.trim().toLowerCase()})`);
    }
    return;
  }
  if (methodName === 'setAttribute' || methodName === 'setAttributeNS') {
    const attrArg = methodName === 'setAttributeNS' ? args[1] : args[0];
    const attrVal = evalStaticStringNode(attrArg, constMap);
    if (typeof attrVal === 'string') {
      const lower = attrVal.trim().toLowerCase();
      if (lower.startsWith('on') || lower === 'srcdoc') {
        violations.push(`Forbidden attribute sink: ${methodName}(${lower})`);
      }
    }
    return;
  }
  if (DESCRIPTOR_CALL_NAMES.has(methodName) && args.length >= 2) {
    const propVal = evalStaticStringNode(args[1], constMap);
    if (isDangerousDescriptorProp(propVal)) {
      violations.push(`Forbidden descriptor sink: ${methodName}(${propVal})`);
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
  if (evalStaticStringNode(firstArg, constMap) !== null || (firstArg && firstArg.type === 'TemplateLiteral')) {
    violations.push(`Forbidden string timer sink: ${methodName}`);
  }
}

function checkAstChainedMetaCall(metaOp, targetNode, rawArgs, violations, labelPrefix, constMap = null) {
  if (!META_CALL_NAMES.has(metaOp)) return;
  const chainedTarget = getCalleeMethodName(targetNode, constMap);
  const chainedArgs = metaOp === 'apply' ? extractAstArrayArgs(rawArgs[1]) : rawArgs.slice(1);
  checkAstResolvedCall(chainedTarget, chainedArgs, violations, labelPrefix, constMap);
}

function checkAstReflectCall(prop, safeArgs, violations, constMap = null) {
  if (prop === 'apply') {
    const target = safeArgs[0] ? getCalleeMethodName(safeArgs[0], constMap) : null;
    const arrArgs = extractAstArrayArgs(safeArgs[2]);
    if (META_CALL_NAMES.has(target)) {
      const directTarget = safeArgs[1] ? getCalleeMethodName(safeArgs[1], constMap) : null;
      if (directTarget) {
        checkAstChainedMetaCall(target, safeArgs[1], arrArgs, violations, 'Reflect.apply', constMap);
      } else {
        const innerTarget = getCalleeMethodName(arrArgs[0], constMap);
        const innerArgs = target === 'apply' ? extractAstArrayArgs(arrArgs[2]) : arrArgs.slice(2);
        checkAstResolvedCall(innerTarget, innerArgs, violations, 'Reflect.apply', constMap);
      }
    } else {
      checkAstResolvedCall(target, arrArgs, violations, 'Reflect.apply', constMap);
    }
    return true;
  }
  if (prop === 'construct') {
    const ctorName = safeArgs[0] ? getCalleeMethodName(safeArgs[0], constMap) : null;
    if (ctorName) {
      checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
      if (ctorName === 'constructor') {
        violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
      }
    }
    return true;
  }
  if (prop === 'get' || prop === 'set') {
    const keyName = evalStaticStringNode(safeArgs[1], constMap);
    if (keyName && isForbiddenSinkName(keyName)) {
      violations.push(`Forbidden Reflect.${prop} dynamic code sink: ${keyName}`);
    }
    return true;
  }
  if (DESCRIPTOR_CALL_NAMES.has(prop)) {
    const keyName = evalStaticStringNode(safeArgs[1], constMap);
    if (isDangerousDescriptorProp(keyName)) {
      violations.push(`Forbidden Reflect.${prop} descriptor sink: ${keyName}`);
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
    META_CALL_NAMES.has(extractMemberPropertyName(outerCallee, constMap));
  const layers = [];
  let cur = outerIsMetaMember ? outerNode : outerCallee;
  let hops = 0;
  while (cur && cur.type === 'CallExpression' && hops < 16) {
    const innerCallee = unwrapEffectiveCallee(cur.callee);
    if (!innerCallee || innerCallee.type !== 'MemberExpression') break;
    const op = extractMemberPropertyName(innerCallee, constMap);
    if (!META_CALL_NAMES.has(op)) break;
    layers.push({ op, args: Array.isArray(cur.arguments) ? cur.arguments : [], baseObj: innerCallee.object });
    cur = unwrapEffectiveCallee(innerCallee.object);
    hops += 1;
  }
  if (layers.length === 0) return;
  layers.reverse();

  let rootTarget = getCalleeMethodName(layers[0].baseObj, constMap);
  let metaMode = null;
  let needsThisArg = false;
  let accumArgs = [];
  for (let i = 0; i < layers.length; i += 1) {
    const { op, args } = layers[i];
    if (META_CALL_NAMES.has(rootTarget) && (op === 'bind' || op === 'call' || op === 'apply')) {
      metaMode = rootTarget;
      const opArgs = op === 'apply' ? extractAstArrayArgs(args[1]) : op === 'call' ? args.slice(1) : args;
      rootTarget = opArgs[0] ? getCalleeMethodName(opArgs[0], constMap) : null;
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
      checkAstResolvedCall(rootTarget, accumArgs.concat(args.slice(1)), violations, 'chained indirect', constMap);
      rootTarget = null;
    } else if (op === 'apply') {
      checkAstResolvedCall(rootTarget, accumArgs.concat(extractAstArrayArgs(args[1])), violations, 'chained indirect', constMap);
      rootTarget = null;
    }
  }
  if (!rootTarget || outerIsMetaMember) return;
  const outerArgs = Array.isArray(outerNode.arguments) ? outerNode.arguments : [];
  let forwarded = outerArgs;
  if (metaMode === 'apply') {
    const arrNode = needsThisArg ? outerArgs[1] : outerArgs[0];
    forwarded = extractAstArrayArgs(arrNode);
  } else if (metaMode === 'call') {
    forwarded = needsThisArg ? outerArgs.slice(1) : outerArgs;
  }
  checkAstResolvedCall(rootTarget, accumArgs.concat(forwarded), violations, 'delayed bind', constMap);
}

function checkAstIndirectCall(callee, args, violations, constMap = null) {
  const effective = unwrapEffectiveCallee(callee);
  if (!effective || effective.type !== 'MemberExpression') return;
  const prop = extractMemberPropertyName(effective, constMap);
  const obj = unwrapEffectiveCallee(effective.object);
  const safeArgs = Array.isArray(args) ? args : [];
  if (isReflectNode(obj, constMap)) {
    if (checkAstReflectCall(prop, safeArgs, violations, constMap)) {
      return;
    }
  }
  if (!META_CALL_NAMES.has(prop)) return;
  const target = getCalleeMethodName(effective.object, constMap);
  const forwardedArgs = prop === 'apply' ? extractAstArrayArgs(safeArgs[1]) : safeArgs.slice(1);
  if (META_CALL_NAMES.has(target)) {
    checkAstChainedMetaCall(target, safeArgs[0], forwardedArgs, violations, 'chained indirect', constMap);
    return;
  }
  checkAstResolvedCall(target, forwardedArgs, violations, 'indirect', constMap);
}

function checkAstCallNode(node, violations, constMap = null) {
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
  } else if (callee.type === 'MemberExpression' && extractMemberPropertyName(callee, constMap) === 'constructor') {
    violations.push('Forbidden constructor() dynamic code sink');
  } else if (
    callee.type === 'CallExpression' ||
    (callee.type === 'MemberExpression' &&
      META_CALL_NAMES.has(extractMemberPropertyName(callee, constMap)) &&
      unwrapEffectiveCallee(callee.object) &&
      unwrapEffectiveCallee(callee.object).type === 'CallExpression')
  ) {
    checkAstBindChain(node, violations, constMap);
  }
  const methodName = getCalleeMethodName(callee, constMap);
  checkAstTimerArgs(methodName, node.arguments, violations, constMap);
  checkAstDomCallArgs(methodName, node.arguments, violations, constMap);
  checkAstIndirectCall(callee, node.arguments, violations, constMap);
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
    let keyName = null;
    if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
      keyName = prop.key.name;
    } else if (prop.key) {
      keyName = evalStaticStringNode(prop.key, constMap);
    }
    if (!keyName) continue;
    if (isForbiddenSinkName(keyName)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${keyName}`);
    } else if (isReflectTarget && REFLECT_DANGEROUS_METHODS.has(keyName)) {
      violations.push(`Forbidden Reflect destructuring sink: ${keyName}`);
    }
  }
}

function checkAstTaggedTemplate(node, violations, constMap = null) {
  const tag = unwrapEffectiveCallee(node.tag);
  const tagName = getCalleeMethodName(tag, constMap);
  if (tag && tag.type === 'MemberExpression' && extractMemberPropertyName(tag, constMap) === 'constructor') {
    violations.push('Forbidden tagged template constructor sink');
    return;
  }
  if (!tagName) return;
  checkIndirectTargetName(tagName, violations, 'tagged template');
  if (TIMER_CALL_NAMES.has(tagName)) {
    violations.push(`Forbidden string timer sink: ${tagName}`);
  }
  const quasi = node.quasi;
  const rawFirst =
    quasi && Array.isArray(quasi.quasis) && quasi.quasis[0] && quasi.quasis[0].value
      ? String(quasi.quasis[0].value.cooked || quasi.quasis[0].value.raw || '')
      : '';
  const staticFull = quasi ? evalStaticStringNode(quasi, constMap) : null;
  const argStr = staticFull !== null ? staticFull : rawFirst;
  if (argStr) {
    const synthNode = { type: 'Literal', value: argStr };
    checkAstDomCallArgs(tagName, [synthNode, synthNode], violations, constMap);
  }
}

function collectAstConstStrings(ast) {
  const constMap = new Map();
  const walkConsts = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) walkConsts(node[i]);
      return;
    }
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier') {
      const val = node.init ? evalStaticStringNode(node.init, constMap) : null;
      if (typeof val === 'string') constMap.set(node.id.name, val);
      else constMap.delete(node.id.name);
    } else if (node.type === 'AssignmentExpression' && node.left && node.left.type === 'Identifier' && node.operator === '=') {
      const val = evalStaticStringNode(node.right, constMap);
      if (typeof val === 'string') constMap.set(node.left.name, val);
      else constMap.delete(node.left.name);
    }
    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      walkConsts(node[key]);
    }
  };
  walkConsts(ast);
  return constMap;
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

function extractPatternPropKey(prop, constMap = null) {
  if (!prop || prop.type !== 'Property') return null;
  if (!prop.computed && prop.key && prop.key.type === 'Identifier') {
    return prop.key.name;
  }
  if (prop.key) {
    return evalStaticStringNode(prop.key, constMap);
  }
  return null;
}

function markReflectPatterns(lhs, rhs, constMap, reflectPatterns, depth = 0) {
  if (!lhs || !rhs || depth > 16) return;
  const effRhs = unwrapEffectiveCallee(rhs);
  if (isReflectNode(effRhs, constMap)) {
    markAllNestedObjectPatterns(lhs, reflectPatterns, depth);
    return;
  }
  if (lhs.type === 'AssignmentPattern') {
    markReflectPatterns(lhs.left, effRhs, constMap, reflectPatterns, depth + 1);
    return;
  }
  if (lhs.type === 'ObjectPattern' && effRhs && effRhs.type === 'ObjectExpression' && Array.isArray(lhs.properties) && Array.isArray(effRhs.properties)) {
    for (let i = 0; i < lhs.properties.length; i += 1) {
      const lp = lhs.properties[i];
      const lKey = extractPatternPropKey(lp, constMap);
      if (!lKey) continue;
      for (let j = effRhs.properties.length - 1; j >= 0; j -= 1) {
        const rp = effRhs.properties[j];
        const rKey = extractPatternPropKey(rp, constMap);
        if (rKey === lKey) {
          markReflectPatterns(lp.value, rp.value, constMap, reflectPatterns, depth + 1);
          break;
        }
      }
    }
  } else if (lhs.type === 'ArrayPattern' && effRhs && effRhs.type === 'ArrayExpression' && Array.isArray(lhs.elements) && Array.isArray(effRhs.elements)) {
    const len = Math.min(lhs.elements.length, effRhs.elements.length);
    for (let i = 0; i < len; i += 1) {
      markReflectPatterns(lhs.elements[i], effRhs.elements[i], constMap, reflectPatterns, depth + 1);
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
  const constMap = collectAstConstStrings(ast);
  const violations = [];
  const reflectPatterns = new Set();
  const visit = (node, parent, parentKey) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) visit(node[i], parent, parentKey);
      return;
    }
    if (node.type === 'VariableDeclarator' && node.id && node.init) {
      markReflectPatterns(node.id, node.init, constMap, reflectPatterns);
    } else if (node.type === 'AssignmentExpression' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, constMap, reflectPatterns);
    } else if (node.type === 'AssignmentPattern' && node.left && node.right) {
      markReflectPatterns(node.left, node.right, constMap, reflectPatterns);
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
      checkAstCallNode(node, violations, constMap);
    } else if (node.type === 'TaggedTemplateExpression') {
      checkAstTaggedTemplate(node, violations, constMap);
    } else if (node.type === 'ImportExpression') {
      violations.push('Forbidden dynamic import() sink');
    }
    for (const key of Object.keys(node)) {
      if (key === 'start' || key === 'end' || key === 'loc' || key === 'type') continue;
      visit(node[key], node, key);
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
  while (i < source.length) {
    const step = readNextFallbackToken(source, i, tokens, braceKinds);
    if (step.error) return { tokens, syntaxError: step.error };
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

function evalFallbackStaticRange(tokens, startIdx, endIdx, constMap = null, depth = 0) {
  if (depth > 8) return null;
  let cur = '';
  let hasStr = false;
  let i = startIdx;
  while (i < endIdx) {
    const t = tokens[i];
    if (t.type === 'string') {
      cur += t.value;
      hasStr = true;
      i += 1;
    } else if (t.type === 'punct' && t.value === '+') {
      i += 1;
    } else if (t.type === 'punct' && t.value === ',') {
      // SequenceExpression: keep only the final item after comma
      cur = '';
      hasStr = false;
      i += 1;
    } else if (t.type === 'punct' && (t.value === '(' || t.value === '${')) {
      const closeVal = t.value === '(' ? ')' : '}';
      const closeIdx = findMatchingClose(tokens, i, t.value, closeVal);
      if (closeIdx === -1 || closeIdx >= endIdx) return null;
      const inner = evalFallbackStaticRange(tokens, i + 1, closeIdx, constMap, depth + 1);
      if (typeof inner !== 'string') return null;
      cur += inner;
      hasStr = true;
      i = closeIdx + 1;
    } else if (
      t.type === 'ident' &&
      t.value === 'String' &&
      i + 1 < endIdx &&
      isDotPunct(tokens[i + 1]) &&
      tokens[i + 2] &&
      tokens[i + 2].type === 'ident' &&
      tokens[i + 2].value === 'fromCharCode' &&
      tokens[i + 3] &&
      tokens[i + 3].value === '('
    ) {
      const closeIdx = findMatchingClose(tokens, i + 3, '(', ')');
      if (closeIdx === -1 || closeIdx >= endIdx) return null;
      const argRanges = extractCallArgRanges(tokens, i + 3);
      if (argRanges.length === 0) return null;
      const codes = [];
      for (let a = 0; a < argRanges.length; a += 1) {
        const [as, ae] = argRanges[a];
        if (ae - as !== 1 || !tokens[as] || tokens[as].type !== 'number' || !Number.isInteger(tokens[as].value)) {
          return null;
        }
        const cp = tokens[as].value;
        if (cp < 0 || cp > 0x10ffff) return null;
        codes.push(cp);
      }
      cur += String.fromCodePoint(...codes);
      hasStr = true;
      i = closeIdx + 1;
    } else if (
      t.type === 'ident' &&
      constMap &&
      constMap.has(t.value) &&
      (i + 1 >= endIdx ||
        (tokens[i + 1].type === 'punct' &&
          (tokens[i + 1].value === '+' || tokens[i + 1].value === ',' || tokens[i + 1].value === '}')))
    ) {
      cur += constMap.get(t.value);
      hasStr = true;
      i += 1;
    } else if (t.type === 'punct' && t.value === '[') {
      const arrClose = findMatchingClose(tokens, i, '[', ']');
      const joinOpen =
        arrClose !== -1 &&
        arrClose + 3 < endIdx &&
        isDotPunct(tokens[arrClose + 1]) &&
        tokens[arrClose + 2] &&
        tokens[arrClose + 2].type === 'ident' &&
        tokens[arrClose + 2].value === 'join' &&
        tokens[arrClose + 3] &&
        tokens[arrClose + 3].value === '('
          ? arrClose + 3
          : -1;
      const callClose = joinOpen !== -1 ? findMatchingClose(tokens, joinOpen, '(', ')') : -1;
      if (callClose !== -1 && callClose < endIdx) {
        const arrRanges = extractFallbackArrayArgRanges(tokens, [i, arrClose + 1]);
        const parts = [];
        let okParts = true;
        for (let p = 0; p < arrRanges.length; p += 1) {
          const val = evalFallbackStaticRange(tokens, arrRanges[p][0], arrRanges[p][1], constMap, depth + 1);
          if (typeof val !== 'string') {
            okParts = false;
            break;
          }
          parts.push(val);
        }
        const joinArgs = extractCallArgRanges(tokens, joinOpen);
        const sep =
          joinArgs.length > 0
            ? evalFallbackStaticRange(tokens, joinArgs[0][0], joinArgs[0][1], constMap, depth + 1)
            : ',';
        if (okParts && typeof sep === 'string') {
          cur += parts.join(sep);
          hasStr = true;
          i = callClose + 1;
          continue;
        }
      }
      return null;
    } else {
      // Non-string token before a comma in SequenceExpression (e.g. (0, "innerHTML"))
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
        cur = '';
        hasStr = false;
        i = nextComma + 1;
      } else {
        return null;
      }
    }
  }
  return hasStr ? cur : null;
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

function collectFallbackConstStrings(tokens) {
  const constMap = new Map();
  for (let i = 0; i + 2 < tokens.length; i += 1) {
    const t = tokens[i];
    if (t.type !== 'ident' || FALLBACK_NON_ASSIGN_PREFIX_KW.has(t.value)) continue;
    const eqTok = tokens[i + 1];
    if (!eqTok || eqTok.type !== 'punct' || eqTok.value !== '=') continue;
    const rhsFirst = tokens[i + 2];
    if (rhsFirst && rhsFirst.type === 'punct' && (rhsFirst.value === '=' || rhsFirst.value === '>')) continue;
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
      continue;
    }
    const exprEnd = findFallbackAssignExprEnd(tokens, i + 2);
    const val = evalFallbackStaticRange(tokens, i + 2, exprEnd, constMap);
    if (typeof val === 'string') {
      constMap.set(t.value, val);
    } else {
      constMap.delete(t.value);
    }
  }
  return constMap;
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
    const val = r ? evalFallbackStaticRange(tokens, r[0], r[1], constMap) : null;
    if (typeof val === 'string' && FORBIDDEN_CREATE_TAGS.has(val.trim().toLowerCase())) {
      violations.push(`Forbidden DOM element creation sink: ${name}(${val.trim().toLowerCase()})`);
    }
  } else if (name === 'setAttribute' || name === 'setAttributeNS') {
    const r = name === 'setAttributeNS' ? args[1] : args[0];
    const val = r ? evalFallbackStaticRange(tokens, r[0], r[1], constMap) : null;
    if (typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower.startsWith('on') || lower === 'srcdoc') {
        violations.push(`Forbidden attribute sink: ${name}(${lower})`);
      }
    }
  } else if (DESCRIPTOR_CALL_NAMES.has(name) && args.length >= 2 && args[1]) {
    const propVal = evalFallbackStaticRange(tokens, args[1][0], args[1][1], constMap);
    if (isDangerousDescriptorProp(propVal)) {
      violations.push(`Forbidden descriptor sink: ${name}(${propVal})`);
    }
  }
}

function checkFallbackDomCall(name, tokens, callOpenIdx, violations, constMap = null) {
  checkFallbackDomArgRanges(name, tokens, extractCallArgRanges(tokens, callOpenIdx), violations, constMap);
}

function checkFallbackTimerArgRanges(name, tokens, argRanges, violations, constMap = null) {
  if (!TIMER_CALL_NAMES.has(name) || !argRanges || argRanges.length === 0) return;
  const [aStart, aEnd] = argRanges[0];
  const staticFirst = evalFallbackStaticRange(tokens, aStart, aEnd, constMap);
  const hasTemplatePart = tokens.slice(aStart, aEnd).some((t) => t && t.type === 'string' && t.templatePart);
  if (staticFirst !== null || hasTemplatePart) {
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

function extractFallbackTargetName(tokens, range, constMap = null) {
  if (!range || range[0] >= range[1]) return null;
  for (let k = range[1] - 1; k >= range[0]; k -= 1) {
    const tok = tokens[k];
    if (!tok) continue;
    if (tok.type === 'punct' && tok.value === ']') {
      const openIdx = findEnclosingOpenDelimiter(tokens, k, '[', ']');
      if (openIdx >= range[0]) {
        return evalFallbackStaticRange(tokens, openIdx + 1, k, constMap);
      }
    }
    if (tok.type === 'ident') {
      return tok.value;
    }
  }
  return null;
}

function extractFallbackMemberMethod(tokens, idx, constMap = null) {
  let cur = idx + 1;
  while (cur < tokens.length && tokens[cur].type === 'punct' && tokens[cur].value === ')') {
    cur += 1;
  }
  const tok = tokens[cur];
  if (!tok || tok.type !== 'punct') return null;
  if ((tok.value === '.' || tok.value === '?.') && tokens[cur + 1] && tokens[cur + 1].type === 'ident') {
    return { method: tokens[cur + 1].value, endIdx: cur + 1 };
  }
  const bracketIdx =
    tok.value === '?.' && tokens[cur + 1] && tokens[cur + 1].value === '[' ? cur + 1 : tok.value === '[' ? cur : -1;
  if (bracketIdx !== -1) {
    const closeIdx = findMatchingClose(tokens, bracketIdx, '[', ']');
    if (closeIdx !== -1) {
      const method = evalFallbackStaticRange(tokens, bracketIdx + 1, closeIdx, constMap);
      if (method) return { method, endIdx: closeIdx };
    }
  }
  return null;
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

function isFallbackReflectDestructuring(tokens, idx, constMap = null) {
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
        const rt = tokens[rhsEnd];
        if (rt.type === 'punct') {
          if (rt.value === '(' || rt.value === '[' || rt.value === '{' || rt.value === '${') depth += 1;
          else if (depth > 0 && (rt.value === ')' || rt.value === ']' || rt.value === '}')) depth -= 1;
          else if (depth === 0 && (rt.value === ';' || rt.value === ',' || rt.value === ')')) break;
        }
        rhsEnd += 1;
      }
      if (extractFallbackTargetName(tokens, [closeIdx + 2, rhsEnd], constMap) === 'Reflect') {
        return true;
      }
      for (let k = closeIdx + 2; k < rhsEnd; k += 1) {
        const rt = tokens[k];
        if (rt && rt.type === 'ident' && rt.value === 'Reflect' && !(tokens[k + 1] && tokens[k + 1].value === ':')) {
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
  const reflectMethod = extractFallbackMemberMethod(tokens, reflectEndIdx, constMap);
  const rOpen = reflectMethod ? getCallOpenIndex(tokens, reflectMethod.endIdx) : -1;
  if (!reflectMethod || rOpen === -1) return;
  const argRanges = extractCallArgRanges(tokens, rOpen);
  if (reflectMethod.method === 'apply') {
    const targetName = extractFallbackTargetName(tokens, argRanges[0], constMap);
    const forwarded = extractFallbackArrayArgRanges(tokens, argRanges[2]);
    if (META_CALL_NAMES.has(targetName)) {
      const directTarget = extractFallbackTargetName(tokens, argRanges[1], constMap);
      if (directTarget) {
        checkFallbackChainedMetaCall(targetName, argRanges[1], forwarded, tokens, violations, 'Reflect.apply', constMap);
      } else {
        const innerTarget = extractFallbackTargetName(tokens, forwarded[0], constMap);
        const innerArgs =
          targetName === 'apply' ? extractFallbackArrayArgRanges(tokens, forwarded[2]) : forwarded.slice(2);
        checkFallbackResolvedArgs(innerTarget, tokens, innerArgs, violations, 'Reflect.apply', constMap);
      }
    } else {
      checkFallbackResolvedArgs(targetName, tokens, forwarded, violations, 'Reflect.apply', constMap);
    }
  } else if (reflectMethod.method === 'construct') {
    const ctorName = argRanges[0] ? extractFallbackTargetName(tokens, argRanges[0], constMap) : null;
    if (ctorName) {
      checkIndirectTargetName(ctorName, violations, 'Reflect.construct');
      if (ctorName === 'constructor') {
        violations.push('Forbidden Reflect.construct dynamic code sink: constructor');
      }
    }
  } else if (reflectMethod.method === 'get' || reflectMethod.method === 'set') {
    const keyName = argRanges[1] ? evalFallbackStaticRange(tokens, argRanges[1][0], argRanges[1][1], constMap) : null;
    if (keyName && isForbiddenSinkName(keyName)) {
      violations.push(`Forbidden Reflect.${reflectMethod.method} dynamic code sink: ${keyName}`);
    }
  } else if (DESCRIPTOR_CALL_NAMES.has(reflectMethod.method)) {
    const keyName = argRanges[1] ? evalFallbackStaticRange(tokens, argRanges[1][0], argRanges[1][1], constMap) : null;
    if (isDangerousDescriptorProp(keyName)) {
      violations.push(`Forbidden Reflect.${reflectMethod.method} descriptor sink: ${keyName}`);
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

function checkFallbackIdent(tokens, i, violations, constMap = null) {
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
    } else if (REFLECT_DANGEROUS_METHODS.has(tok.value) && isFallbackReflectDestructuring(tokens, i, constMap)) {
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
  if (tok.value === 'Reflect') {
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

function checkFallbackComputed(tokens, i, violations, constMap = null) {
  const prev = i > 0 ? tokens[i - 1] : null;
  const owner = prev && prev.value === '?.' && i > 1 ? tokens[i - 2] : prev;
  const closeIdx = findMatchingClose(tokens, i, '[', ']');
  if (closeIdx === -1) return;
  const combined = evalFallbackStaticRange(tokens, i + 1, closeIdx, constMap);
  if (typeof combined !== 'string') return;
  const afterClose = tokens[closeIdx + 1];
  if (
    prev &&
    (prev.value === '{' || prev.value === ',') &&
    afterClose &&
    afterClose.value === ':' &&
    isInDestructuringObjectPattern(tokens, i)
  ) {
    if (isForbiddenSinkName(combined)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${combined}`);
    } else if (REFLECT_DANGEROUS_METHODS.has(combined) && isFallbackReflectDestructuring(tokens, i)) {
      violations.push(`Forbidden Reflect destructuring sink: ${combined}`);
    }
  }
  const callOpenIdx = getCallOpenIndex(tokens, closeIdx);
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

function checkFallbackStringDestructKey(tokens, i, violations) {
  const prev = i > 0 ? tokens[i - 1] : null;
  const next = i + 1 < tokens.length ? tokens[i + 1] : null;
  if (!prev || (prev.value !== '{' && prev.value !== ',') || !next || next.value !== ':') return;
  const tok = tokens[i];
  if (isInDestructuringObjectPattern(tokens, i)) {
    if (isForbiddenSinkName(tok.value)) {
      violations.push(`Forbidden destructuring dynamic code sink: ${tok.value}`);
    } else if (REFLECT_DANGEROUS_METHODS.has(tok.value) && isFallbackReflectDestructuring(tokens, i, constMap)) {
      violations.push(`Forbidden Reflect destructuring sink: ${tok.value}`);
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
  const constMap = collectFallbackConstStrings(tokens);
  const violations = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const tok = tokens[i];
    if (tok.type === 'ident') {
      checkFallbackIdent(tokens, i, violations, constMap);
    } else if (tok.type === 'string' && !tok.templatePart) {
      checkFallbackStringDestructKey(tokens, i, violations);
    } else if (tok.type === 'punct' && tok.value === '[') {
      checkFallbackComputed(tokens, i, violations, constMap);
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
