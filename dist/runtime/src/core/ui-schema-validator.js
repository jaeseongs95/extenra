'use strict';

/**
 * Pure vendor- & runtime-neutral Tier-2 Declarative UI Schema Validator &
 * Static JSON Predicate Evaluator (v3.0.0 — SOLID #0).
 *
 * - Closed set of 18 semantic UI primitives (zero raw HTML, zero script tags, zero eval).
 * - Static JSON `visibleWhen` / `disabledWhen` predicates (`{ field, eq | neq | in | truthy }`
 *   plus bounded `{ all }` / `{ any }` combinators).
 * - Enforces max tree depth (12) and max node count (256) to prevent DoS.
 */

const { UI_NODE_TYPE, CORE_ERROR_CODES } = require('./domain-enums');

// Capture JS primordials at module load so shared World 998 prototype tampering
// cannot leak Object.prototype properties or break declarative UI predicate evaluation.
const _ObjectCreate = Object.create;
const _ObjectDefineProperty = Object.defineProperty;
const _ObjectFreeze = Object.freeze;
const _ObjectHasOwn = Function.prototype.call.bind(Object.prototype.hasOwnProperty);
const _ArrayIsArray = Array.isArray;
const _NumberIsNaN = Number.isNaN;
const _Set = Set;
const _SetHas = Function.prototype.call.bind(Set.prototype.has);
const _SetAdd = Function.prototype.call.bind(Set.prototype.add);
const _String = String;
const _StringIndexOf = Function.prototype.call.bind(String.prototype.indexOf);
const _StringSlice = Function.prototype.call.bind(String.prototype.slice);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

const MAX_OPTIONS_PER_CONTROL = 500;

function pushErrorSafe(errors, msg) {
  const desc = _ObjectCreate(null);
  desc.value = msg;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(errors, errors.length, desc);
}

const ALLOWED_UI_NODE_TYPES = _ObjectFreeze([
  UI_NODE_TYPE.STACK,
  UI_NODE_TYPE.ROW,
  UI_NODE_TYPE.SECTION,
  UI_NODE_TYPE.HEADING,
  UI_NODE_TYPE.TEXT,
  UI_NODE_TYPE.BADGE,
  UI_NODE_TYPE.DIVIDER,
  UI_NODE_TYPE.ALERT,
  UI_NODE_TYPE.BUTTON,
  UI_NODE_TYPE.TOGGLE,
  UI_NODE_TYPE.INPUT,
  UI_NODE_TYPE.TEXTAREA,
  UI_NODE_TYPE.SELECT,
  UI_NODE_TYPE.SEGMENTED,
  UI_NODE_TYPE.TABS,
  UI_NODE_TYPE.SLIDER,
  UI_NODE_TYPE.PROGRESS,
  UI_NODE_TYPE.LIST,
]);

const ALLOWED_UI_NODE_TYPE_SET = new _Set(ALLOWED_UI_NODE_TYPES);
const CONTAINER_NODE_TYPE_LIST = _ObjectFreeze([UI_NODE_TYPE.STACK, UI_NODE_TYPE.ROW, UI_NODE_TYPE.SECTION]);
const CONTAINER_NODE_TYPES = new _Set(CONTAINER_NODE_TYPE_LIST);
const MAX_TREE_DEPTH = 12;
const MAX_TREE_NODES = 256;
const MAX_CONDITION_DEPTH = 4;
const MAX_CONDITION_NODES = 256;
const MAX_CONDITION_IN_ITEMS = 256;
const SAFE_NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const FORBIDDEN_STATE_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);

function ownProp(obj, key) {
  return _ObjectHasOwn(obj, key) ? obj[key] : undefined;
}

function arrayIncludesSafe(list, val) {
  if (list.length > MAX_CONDITION_IN_ITEMS) return false;
  for (let i = 0; i < list.length; i += 1) {
    if (!_ObjectHasOwn(list, i)) continue;
    const item = list[i];
    if (item === val || (_NumberIsNaN(item) && _NumberIsNaN(val))) return true;
  }
  return false;
}

/**
 * Safely reads a dot-separated field path from a declarative UI state object while blocking prototype keys.
 *
 * @param {Record<string, unknown>} state
 * @param {string} fieldPath
 * @returns {unknown}
 */
function readStateField(state, fieldPath) {
  if (!state || typeof state !== 'object' || typeof fieldPath !== 'string' || !fieldPath) {
    return undefined;
  }
  let cur = state;
  let start = 0;
  const len = fieldPath.length;
  while (start <= len) {
    const dotIdx = _StringIndexOf(fieldPath, '.', start);
    const end = dotIdx === -1 ? len : dotIdx;
    const key = _StringSlice(fieldPath, start, end);
    if (!key || _SetHas(FORBIDDEN_STATE_KEYS, key)) return undefined;
    if (cur === null || typeof cur !== 'object' || !_ObjectHasOwn(cur, key)) {
      return undefined;
    }
    cur = cur[key];
    if (dotIdx === -1) break;
    start = dotIdx + 1;
  }
  return cur;
}

/**
 * Validates a declarative UI visibility/disabled condition AST node.
 *
 * @param {Record<string, unknown>} cond
 * @param {number} [depth=0]
 * @param {{ count: number }} [budget]
 * @returns {{ ok: boolean, reason?: string }}
 */
function validateUiCondition(cond, depth, budget) {
  if (cond === undefined || cond === null) return { ok: true };
  if (typeof cond !== 'object' || _ArrayIsArray(cond)) {
    return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
  }
  const currentDepth = typeof depth === 'number' ? depth : 0;
  if (currentDepth > MAX_CONDITION_DEPTH) {
    return { ok: false, reason: 'ERR_UI_CONDITION_TOO_DEEP' };
  }
  const activeBudget = budget || { count: 0 };
  activeBudget.count += 1;
  if (activeBudget.count > MAX_CONDITION_NODES) {
    return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_TOO_COMPLEX };
  }
  const hasAll = _ObjectHasOwn(cond, 'all');
  const hasAny = _ObjectHasOwn(cond, 'any');
  const hasLeafKey =
    _ObjectHasOwn(cond, 'field') ||
    _ObjectHasOwn(cond, 'eq') ||
    _ObjectHasOwn(cond, 'neq') ||
    _ObjectHasOwn(cond, 'in') ||
    _ObjectHasOwn(cond, 'truthy');
  if ((hasAll && hasAny) || ((hasAll || hasAny) && hasLeafKey)) {
    return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
  }
  const allList = hasAll ? cond.all : undefined;
  if (hasAll) {
    if (!_ArrayIsArray(allList)) {
      return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
    }
    if (allList.length > MAX_CONDITION_NODES - activeBudget.count) {
      return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_TOO_COMPLEX };
    }
    for (let i = 0; i < allList.length; i += 1) {
      if (!_ObjectHasOwn(allList, i)) {
        return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
      }
      const r = validateUiCondition(allList[i], currentDepth + 1, activeBudget);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  const anyList = hasAny ? cond.any : undefined;
  if (hasAny) {
    if (!_ArrayIsArray(anyList)) {
      return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
    }
    if (anyList.length > MAX_CONDITION_NODES - activeBudget.count) {
      return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_TOO_COMPLEX };
    }
    for (let i = 0; i < anyList.length; i += 1) {
      if (!_ObjectHasOwn(anyList, i)) {
        return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
      }
      const r = validateUiCondition(anyList[i], currentDepth + 1, activeBudget);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  const field = ownProp(cond, 'field');
  if (typeof field !== 'string' || !_StringTrim(field)) {
    return { ok: false, reason: 'ERR_UI_CONDITION_FIELD_REQUIRED' };
  }
  const hasEq = _ObjectHasOwn(cond, 'eq');
  const hasNeq = _ObjectHasOwn(cond, 'neq');
  const hasIn = _ObjectHasOwn(cond, 'in');
  const hasTruthy = _ObjectHasOwn(cond, 'truthy');
  const opsCount = (hasEq ? 1 : 0) + (hasNeq ? 1 : 0) + (hasIn ? 1 : 0) + (hasTruthy ? 1 : 0);
  if (opsCount !== 1) {
    return { ok: false, reason: 'ERR_UI_CONDITION_SINGLE_OPERATOR_REQUIRED' };
  }
  if (hasIn) {
    if (!_ArrayIsArray(cond.in)) {
      return { ok: false, reason: 'ERR_UI_CONDITION_IN_MUST_BE_ARRAY' };
    }
    if (cond.in.length > MAX_CONDITION_IN_ITEMS) {
      return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_TOO_COMPLEX };
    }
    for (let i = 0; i < cond.in.length; i += 1) {
      if (!_ObjectHasOwn(cond.in, i)) {
        return { ok: false, reason: CORE_ERROR_CODES.UI_CONDITION_INVALID };
      }
    }
  }
  if (hasTruthy && typeof cond.truthy !== 'boolean') {
    return { ok: false, reason: 'ERR_UI_CONDITION_TRUTHY_MUST_BE_BOOLEAN' };
  }
  return { ok: true };
}

/**
 * Evaluates a validated declarative UI condition against a state snapshot.
 *
 * @param {Record<string, unknown>} cond
 * @param {Record<string, unknown>} state
 * @param {number} [depth=0]
 * @param {{ count: number }} [budget]
 * @returns {boolean}
 */
function evaluateUiCondition(cond, state, depth, budget) {
  if (cond === undefined || cond === null) return true;
  const currentDepth = typeof depth === 'number' ? depth : 0;
  if (typeof cond !== 'object' || _ArrayIsArray(cond) || currentDepth > MAX_CONDITION_DEPTH) return false;
  const activeBudget = budget || { count: 0 };
  activeBudget.count += 1;
  if (activeBudget.count > MAX_CONDITION_NODES) return false;
  const hasAll = _ObjectHasOwn(cond, 'all');
  const hasAny = _ObjectHasOwn(cond, 'any');
  const hasLeafKey =
    _ObjectHasOwn(cond, 'field') ||
    _ObjectHasOwn(cond, 'eq') ||
    _ObjectHasOwn(cond, 'neq') ||
    _ObjectHasOwn(cond, 'in') ||
    _ObjectHasOwn(cond, 'truthy');
  if ((hasAll && hasAny) || ((hasAll || hasAny) && hasLeafKey)) return false;
  const allList = hasAll ? cond.all : undefined;
  if (hasAll) {
    if (!_ArrayIsArray(allList) || allList.length > MAX_CONDITION_NODES - activeBudget.count) return false;
    for (let i = 0; i < allList.length; i += 1) {
      if (!_ObjectHasOwn(allList, i) || !evaluateUiCondition(allList[i], state, currentDepth + 1, activeBudget)) return false;
    }
    return true;
  }
  const anyList = hasAny ? cond.any : undefined;
  if (hasAny) {
    if (!_ArrayIsArray(anyList) || anyList.length > MAX_CONDITION_NODES - activeBudget.count) return false;
    for (let i = 0; i < anyList.length; i += 1) {
      if (_ObjectHasOwn(anyList, i) && evaluateUiCondition(anyList[i], state, currentDepth + 1, activeBudget)) return true;
    }
    return false;
  }
  const field = ownProp(cond, 'field');
  const val = readStateField(state, field);
  if (_ObjectHasOwn(cond, 'eq')) return val === cond.eq;
  if (_ObjectHasOwn(cond, 'neq')) return val !== cond.neq;
  if (_ObjectHasOwn(cond, 'in')) {
    const inList = cond.in;
    return _ArrayIsArray(inList) && arrayIncludesSafe(inList, val);
  }
  if (_ObjectHasOwn(cond, 'truthy')) {
    return !!val === cond.truthy;
  }
  return false;
}

function safeDiagString(val) {
  if (typeof val === 'string') return val;
  if (val === null) return 'null';
  if (val === undefined) return 'undefined';
  if (typeof val === 'number' || typeof val === 'boolean' || typeof val === 'bigint') return _String(val);
  try {
    return _String(val);
  } catch (_err) {
    return '[object Object]';
  }
}

/**
 * Validates an entire declarative `UiNode` tree against node count, depth, and schema rules.
 *
 * @param {Record<string, unknown>} tree
 * @returns {{ ok: boolean, reason?: string, errors?: string[], nodeCount?: number }}
 */
function validateUiTree(tree) {
  if (!tree || typeof tree !== 'object' || _ArrayIsArray(tree)) {
    return { ok: false, reason: 'ERR_UI_TREE_INVALID', errors: ['UI tree root must be an object'] };
  }
  const errors = [];
  let nodeCount = 0;
  const seenIds = new _Set();

  function walk(node, depth, pathLabel) {
    nodeCount += 1;
    if (nodeCount > MAX_TREE_NODES) {
      pushErrorSafe(errors, `ERR_UI_TREE_MAX_NODES_EXCEEDED (${MAX_TREE_NODES})`);
      return;
    }
    if (!node || typeof node !== 'object' || _ArrayIsArray(node)) {
      pushErrorSafe(errors, `${pathLabel}: node must be an object`);
      return;
    }
    if (depth > MAX_TREE_DEPTH) {
      pushErrorSafe(errors, `${pathLabel}: ERR_UI_TREE_MAX_DEPTH_EXCEEDED (${MAX_TREE_DEPTH})`);
      return;
    }
    const nodeType = ownProp(node, 'type');
    if (typeof nodeType !== 'string' || !_SetHas(ALLOWED_UI_NODE_TYPE_SET, nodeType)) {
      pushErrorSafe(errors, `${pathLabel}: unsupported node type "${safeDiagString(nodeType)}"`);
      return;
    }
    const nodeId = ownProp(node, 'id');
    if (nodeId !== undefined) {
      if (typeof nodeId !== 'string' || !_RegExpExec(SAFE_NODE_ID_RE, nodeId)) {
        pushErrorSafe(errors, `${pathLabel}: invalid node id "${safeDiagString(nodeId)}"`);
      } else if (_SetHas(seenIds, nodeId)) {
        pushErrorSafe(errors, `${pathLabel}: duplicate node id "${nodeId}"`);
      } else {
        _SetAdd(seenIds, nodeId);
      }
    }
    const visibleWhen = ownProp(node, 'visibleWhen');
    if (visibleWhen !== undefined) {
      const r = validateUiCondition(visibleWhen);
      if (!r.ok) pushErrorSafe(errors, `${pathLabel}.visibleWhen: ${r.reason}`);
    }
    const disabledWhen = ownProp(node, 'disabledWhen');
    if (disabledWhen !== undefined) {
      const r = validateUiCondition(disabledWhen);
      if (!r.ok) pushErrorSafe(errors, `${pathLabel}.disabledWhen: ${r.reason}`);
    }
    const tooltip = ownProp(node, 'tooltip');
    if (tooltip !== undefined && typeof tooltip !== 'string') {
      pushErrorSafe(errors, `${pathLabel}.tooltip: must be a string`);
    }
    const errorVal = ownProp(node, 'error');
    if (errorVal !== undefined && errorVal !== null && typeof errorVal !== 'string') {
      pushErrorSafe(errors, `${pathLabel}.error: must be a string or null`);
    }
    if (
      nodeType === UI_NODE_TYPE.SELECT ||
      nodeType === UI_NODE_TYPE.SEGMENTED ||
      nodeType === UI_NODE_TYPE.TABS
    ) {
      const optionsVal = ownProp(node, 'options');
      if (!_ArrayIsArray(optionsVal)) {
        pushErrorSafe(errors, `${pathLabel}: ${nodeType} node requires options array`);
      } else if (optionsVal.length > MAX_OPTIONS_PER_CONTROL) {
        pushErrorSafe(errors, `${pathLabel}: ${nodeType} options exceeds maximum length (${MAX_OPTIONS_PER_CONTROL})`);
      }
    }
    if (nodeType === UI_NODE_TYPE.LIST) {
      const itemsVal = ownProp(node, 'items');
      if (itemsVal !== undefined && !_ArrayIsArray(itemsVal)) {
        pushErrorSafe(errors, `${pathLabel}: list node items must be an array`);
      }
    }
    const childrenVal = ownProp(node, 'children');
    if (childrenVal !== undefined) {
      if (!_SetHas(CONTAINER_NODE_TYPES, nodeType)) {
        pushErrorSafe(errors, `${pathLabel}: non-container node "${nodeType}" cannot have children`);
      } else if (!_ArrayIsArray(childrenVal)) {
        pushErrorSafe(errors, `${pathLabel}: children must be an array`);
      } else if (childrenVal.length > MAX_TREE_NODES - nodeCount) {
        nodeCount = MAX_TREE_NODES + 1;
        pushErrorSafe(errors, `ERR_UI_TREE_MAX_NODES_EXCEEDED (${MAX_TREE_NODES})`);
      } else {
        for (let i = 0; i < childrenVal.length; i += 1) {
          if (nodeCount > MAX_TREE_NODES) break;
          walk(ownProp(childrenVal, i), depth + 1, `${pathLabel}.children[${i}]`);
        }
      }
    }
  }

  walk(tree, 0, 'root');
  if (errors.length > 0) {
    return { ok: false, reason: 'ERR_UI_SCHEMA_INVALID', errors };
  }
  return { ok: true, nodeCount };
}

const uiSchemaValidatorExports = {
  ALLOWED_UI_NODE_TYPES,
  MAX_TREE_DEPTH,
  MAX_TREE_NODES,
  MAX_CONDITION_IN_ITEMS,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  validateUiTree,
};

const containerGetterDesc = _ObjectCreate(null);
containerGetterDesc.enumerable = true;
containerGetterDesc.get = function getContainerNodeTypes() {
  const copy = new _Set();
  for (let i = 0; i < CONTAINER_NODE_TYPE_LIST.length; i += 1) {
    _SetAdd(copy, CONTAINER_NODE_TYPE_LIST[i]);
  }
  return copy;
};
_ObjectDefineProperty(uiSchemaValidatorExports, 'CONTAINER_NODE_TYPES', containerGetterDesc);

module.exports = uiSchemaValidatorExports;
