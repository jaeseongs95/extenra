'use strict';

/**
 * Pure vendor- & runtime-neutral Tier-2 Declarative UI Schema Validator &
 * Static JSON Predicate Evaluator (v3.0.0 — SOLID #0).
 *
 * - Closed set of 17 semantic UI primitives (zero raw HTML, zero script tags, zero eval).
 * - Static JSON `visibleWhen` / `disabledWhen` predicates (`{ field, eq | neq | in | truthy }`
 *   plus bounded `{ all }` / `{ any }` combinators).
 * - Enforces max tree depth (12) and max node count (256) to prevent DoS.
 */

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
const _StringSplit = Function.prototype.call.bind(String.prototype.split);
const _StringTrim = Function.prototype.call.bind(String.prototype.trim);
const _RegExpExec = Function.prototype.call.bind(RegExp.prototype.exec);

function pushErrorSafe(errors, msg) {
  const desc = _ObjectCreate(null);
  desc.value = msg;
  desc.enumerable = true;
  desc.writable = true;
  desc.configurable = true;
  _ObjectDefineProperty(errors, errors.length, desc);
}

const ALLOWED_UI_NODE_TYPES = _ObjectFreeze([
  'stack',
  'row',
  'section',
  'heading',
  'text',
  'badge',
  'divider',
  'alert',
  'button',
  'toggle',
  'input',
  'textarea',
  'select',
  'segmented',
  'tabs',
  'slider',
  'progress',
  'list',
]);

const ALLOWED_UI_NODE_TYPE_SET = new _Set(ALLOWED_UI_NODE_TYPES);
const CONTAINER_NODE_TYPES = new _Set(['stack', 'row', 'section']);
const MAX_TREE_DEPTH = 12;
const MAX_TREE_NODES = 256;
const MAX_CONDITION_DEPTH = 4;
const SAFE_NODE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,63}$/;
const FORBIDDEN_STATE_KEYS = new _Set(['__proto__', 'constructor', 'prototype']);

function arrayIncludesSafe(list, val) {
  for (let i = 0; i < list.length; i += 1) {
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
  const parts = _StringSplit(fieldPath, '.');
  let cur = state;
  for (let i = 0; i < parts.length; i += 1) {
    const key = parts[i];
    if (!key || _SetHas(FORBIDDEN_STATE_KEYS, key)) return undefined;
    if (cur === null || typeof cur !== 'object' || !_ObjectHasOwn(cur, key)) {
      return undefined;
    }
    cur = cur[key];
  }
  return cur;
}

/**
 * Validates a declarative UI visibility/disabled condition AST node.
 *
 * @param {Record<string, unknown>} cond
 * @param {number} [depth=0]
 * @returns {{ ok: boolean, reason?: string }}
 */
function validateUiCondition(cond, depth = 0) {
  if (cond === undefined || cond === null) return { ok: true };
  if (typeof cond !== 'object' || _ArrayIsArray(cond)) {
    return { ok: false, reason: 'ERR_UI_CONDITION_INVALID' };
  }
  if (depth > MAX_CONDITION_DEPTH) {
    return { ok: false, reason: 'ERR_UI_CONDITION_TOO_DEEP' };
  }
  if (_ArrayIsArray(cond.all)) {
    for (let i = 0; i < cond.all.length; i += 1) {
      const r = validateUiCondition(cond.all[i], depth + 1);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  if (_ArrayIsArray(cond.any)) {
    for (let i = 0; i < cond.any.length; i += 1) {
      const r = validateUiCondition(cond.any[i], depth + 1);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  if (typeof cond.field !== 'string' || !_StringTrim(cond.field)) {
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
  if (hasIn && !_ArrayIsArray(cond.in)) {
    return { ok: false, reason: 'ERR_UI_CONDITION_IN_MUST_BE_ARRAY' };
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
 * @returns {boolean}
 */
function evaluateUiCondition(cond, state, depth = 0) {
  if (cond === undefined || cond === null) return true;
  if (typeof cond !== 'object' || _ArrayIsArray(cond) || depth > MAX_CONDITION_DEPTH) return false;
  if (_ArrayIsArray(cond.all)) {
    for (let i = 0; i < cond.all.length; i += 1) {
      if (!evaluateUiCondition(cond.all[i], state, depth + 1)) return false;
    }
    return true;
  }
  if (_ArrayIsArray(cond.any)) {
    for (let i = 0; i < cond.any.length; i += 1) {
      if (evaluateUiCondition(cond.any[i], state, depth + 1)) return true;
    }
    return false;
  }
  const val = readStateField(state, cond.field);
  if (_ObjectHasOwn(cond, 'eq')) return val === cond.eq;
  if (_ObjectHasOwn(cond, 'neq')) return val !== cond.neq;
  if (_ObjectHasOwn(cond, 'in')) {
    return _ArrayIsArray(cond.in) && arrayIncludesSafe(cond.in, val);
  }
  if (_ObjectHasOwn(cond, 'truthy')) {
    return !!val === cond.truthy;
  }
  return false;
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
    if (!node || typeof node !== 'object' || _ArrayIsArray(node)) {
      pushErrorSafe(errors, `${pathLabel}: node must be an object`);
      return;
    }
    nodeCount += 1;
    if (nodeCount > MAX_TREE_NODES) {
      pushErrorSafe(errors, `ERR_UI_TREE_MAX_NODES_EXCEEDED (${MAX_TREE_NODES})`);
      return;
    }
    if (depth > MAX_TREE_DEPTH) {
      pushErrorSafe(errors, `${pathLabel}: ERR_UI_TREE_MAX_DEPTH_EXCEEDED (${MAX_TREE_DEPTH})`);
      return;
    }
    if (typeof node.type !== 'string' || !_SetHas(ALLOWED_UI_NODE_TYPE_SET, node.type)) {
      pushErrorSafe(errors, `${pathLabel}: unsupported node type "${_String(node.type)}"`);
      return;
    }
    if (node.id !== undefined) {
      if (typeof node.id !== 'string' || !_RegExpExec(SAFE_NODE_ID_RE, node.id)) {
        pushErrorSafe(errors, `${pathLabel}: invalid node id "${_String(node.id)}"`);
      } else if (_SetHas(seenIds, node.id)) {
        pushErrorSafe(errors, `${pathLabel}: duplicate node id "${node.id}"`);
      } else {
        _SetAdd(seenIds, node.id);
      }
    }
    if (node.visibleWhen !== undefined) {
      const r = validateUiCondition(node.visibleWhen);
      if (!r.ok) pushErrorSafe(errors, `${pathLabel}.visibleWhen: ${r.reason}`);
    }
    if (node.disabledWhen !== undefined) {
      const r = validateUiCondition(node.disabledWhen);
      if (!r.ok) pushErrorSafe(errors, `${pathLabel}.disabledWhen: ${r.reason}`);
    }
    if (node.tooltip !== undefined && typeof node.tooltip !== 'string') {
      pushErrorSafe(errors, `${pathLabel}.tooltip: must be a string`);
    }
    if (node.error !== undefined && node.error !== null && typeof node.error !== 'string') {
      pushErrorSafe(errors, `${pathLabel}.error: must be a string or null`);
    }
    if (node.type === 'select' || node.type === 'segmented' || node.type === 'tabs') {
      if (!_ArrayIsArray(node.options)) {
        pushErrorSafe(errors, `${pathLabel}: ${node.type} node requires options array`);
      }
    }
    if (node.type === 'list') {
      if (node.items !== undefined && !_ArrayIsArray(node.items)) {
        pushErrorSafe(errors, `${pathLabel}: list node items must be an array`);
      }
    }
    if (node.children !== undefined) {
      if (!_SetHas(CONTAINER_NODE_TYPES, node.type)) {
        pushErrorSafe(errors, `${pathLabel}: non-container node "${node.type}" cannot have children`);
      } else if (!_ArrayIsArray(node.children)) {
        pushErrorSafe(errors, `${pathLabel}: children must be an array`);
      } else {
        for (let i = 0; i < node.children.length; i += 1) {
          walk(node.children[i], depth + 1, `${pathLabel}.children[${i}]`);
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

module.exports = {
  ALLOWED_UI_NODE_TYPES,
  CONTAINER_NODE_TYPES,
  MAX_TREE_DEPTH,
  MAX_TREE_NODES,
  readStateField,
  validateUiCondition,
  evaluateUiCondition,
  validateUiTree,
};
